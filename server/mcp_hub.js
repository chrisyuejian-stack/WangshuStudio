/**
 * 望舒 WangShu Creative OS v4.6 — 全云端 Streamable HTTP MCP Server & OpenAPI 3.1 协同网关
 *
 * 设计亮点：
 *  1. 100% 无状态 Cloudflare Pages Functions 原生运行（无需任何成员安装本地仓库或接入 GitHub）
 *  2. 兼容 MCP Streamable HTTP 全版本协议 (2024-11-05 / 2025-03-26 / 2025-06-18 / 2025-11-25 / 2026-07-28)
 *  3. 按成员 API Key 权限 (scopes) 动态裁剪可见 Tools，并在执行层严格执行 Scope + SKU 白名单 + 每日美元预算 + 人工锁保护
 *  4. 同时输出标准 OpenAPI 3.1 JSON (/api/openapi.json)，一键接入 ChatGPT Custom GPT Actions / Dify / Coze
 */

import {
  verifyAuth,
  hasScope,
  canAccessSku,
  getMcpCorsHeaders,
  jsonResp,
  ALL_API_SCOPES,
  ROLE_PRESET_META,
} from "./auth.js";
import {
  KNOWLEDGE_CATEGORIES,
  listBrandKnowledge,
  getBrandKnowledgeById,
  getBrandKnowledgeRevisions,
  upsertBrandKnowledge,
  reviewBrandKnowledgeProposal,
  rollbackBrandKnowledge,
  compileBrandBibleBundle,
  evaluateDynamicBrandCi,
  checkApiKeyDailyBudget,
  getApiKeyTodaySpendUsd,
  recordApiAccessLog,
} from "./brand_knowledge.js";
import { compileCreativePrompt, rewriteSafePrompt } from "./guardrails.js";
import { queryAssetsDam } from "./r2_explorer.js";
import { estimateJobCostUsd, getProvidersCatalog } from "./providers/registry.js";

const SUPPORTED_MCP_VERSIONS = new Set([
  "2024-11-05",
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
  "2026-07-28",
]);

/**
 * 声明式 REST 路由级 Scope 权限矩阵（防止持有低权限 ws_live_ Key 绕过 MCP 直调 REST 写接口）
 */
export async function enforceApiKeyRouteGuard({ request, route, user, env, url, corsHeaders }) {
  if (!user || user.authMethod !== "api_key") return null;

  const method = request.method.toUpperCase();
  let requiredScope = "admin:manage"; // 默认最小权限 Fail-Closed
  let metered = false;

  if (method === "GET" || method === "HEAD") {
    if (
      route === "/auth/me" ||
      route === "/cloud/status" ||
      route === "/providers/catalog" ||
      route === "/presets" ||
      route === "/brand/bible" ||
      route === "/knowledge" ||
      /^\/knowledge\/[^/]+\/revisions$/.test(route) ||
      route === "/mcp/info" ||
      route === "/openapi.json"
    ) {
      requiredScope = "brand:read";
    } else if (
      route === "/assets/overview" ||
      route === "/assets/query" ||
      route === "/assets/detail" ||
      route === "/assets/collections" ||
      route === "/assets/views" ||
      route === "/r2/browse"
    ) {
      requiredScope = "assets:read";
    } else if (
      route === "/bootstrap" ||
      route === "/export-fcpxml" ||
      /^\/projects\/[^/]+\/(review-summary|activity|graph)$/.test(route)
    ) {
      requiredScope = "projects:read";
    } else if (route === "/keys" || route.startsWith("/keys/")) {
      requiredScope = "admin:manage";
    }
  } else {
    // 写接口或动作型接口
    if (route === "/assist/plan") {
      requiredScope = "brand:read";
    } else if (route === "/ci/run") {
      try {
        const peek = await request.clone().json();
        requiredScope = peek?.mode === "notion" ? "projects:write" : "brand:read";
      } catch {
        requiredScope = "brand:read";
      }
    } else if (route === "/jobs/poll") {
      requiredScope = "projects:read";
    } else if (route === "/knowledge/upsert" || route === "/presets") {
      requiredScope = "knowledge:write";
    } else if (route === "/knowledge" && method === "DELETE") {
      // 允许贡献者归档自己写的 operational 笔记（核心条目在 archiveBrandKnowledge 内二次拦截）
      requiredScope = "knowledge:write";
    } else if (route === "/knowledge/review" || route === "/knowledge/rollback") {
      requiredScope = "admin:manage";
    } else if (
      route === "/comments" ||
      route === "/assets/semantic-tag" ||
      route === "/assets/batch" ||
      route === "/assets/undo" ||
      route === "/assets/claim-batch" ||
      route === "/assets/rules/apply" ||
      route === "/assets/backfill" ||
      route === "/assets/collections" ||
      route === "/assets/views" ||
      route === "/r2/claim" ||
      route === "/r2/reindex" ||
      route === "/r2/upload"
    ) {
      requiredScope = "assets:write";
    } else if (
      route === "/projects/upsert" ||
      /^\/projects\/[^/]+\/(elements|graph)$/.test(route) ||
      route === "/shots/mode" ||
      route === "/shots/live-upload-token" ||
      route === "/shots/upsert" ||
      route === "/shots/reorder" ||
      route === "/shots/delete" ||
      route === "/shots/lock-video" ||
      route === "/variants/status" ||
      route === "/variants/from-frame" ||
      route === "/storyboards/publish" ||
      route === "/jobs/take-role" ||
      route === "/jobs/trim" ||
      route === "/jobs/audio-offset" ||
      route === "/footage/upload" ||
      route === "/images/upload-composited" ||
      route === "/projects/upload-sheet" ||
      route === "/masks/upload" ||
      route === "/notion/sync" ||
      route === "/ingest"
    ) {
      requiredScope = "projects:write";
    } else if (
      route === "/generate" ||
      route === "/tweak" ||
      route === "/shots/derive-end-frame" ||
      route === "/images/inpaint-sku" ||
      route === "/video" ||
      route === "/projects/batch-generate" ||
      route === "/jobs/upgrade-hero" ||
      route === "/jobs/upscale"
    ) {
      requiredScope = "generation:run";
      metered = true;
    } else if (
      route === "/skus/upsert" ||
      route === "/skus/assets" ||
      /^\/projects\/[^/]+\/ai-pause$/.test(route) ||
      route === "/keys" ||
      route.startsWith("/keys/")
    ) {
      requiredScope = "admin:manage";
    }
  }

  if (!hasScope(user, requiredScope, env)) {
    await recordApiAccessLog(env, {
      user,
      channel: "rest",
      actionName: `${method} /api${route}`,
      statusCode: 403,
      summary: `权限拦截：缺少 Scope ${requiredScope}`,
    });
    return jsonResp(
      {
        ok: false,
        code: "INSUFFICIENT_SCOPE",
        required_scope: requiredScope,
        current_scopes: user.scopes || [],
        error: `当前 API Key (${user.keyPrefix}) 缺少权限「${requiredScope}」，无法访问 ${method} /api${route}`,
      },
      403,
      corsHeaders
    );
  }

  const qSku = url?.searchParams?.get("sku_id") || "";
  if (qSku && !canAccessSku(user, qSku)) {
    return jsonResp(
      {
        ok: false,
        code: "SKU_FORBIDDEN",
        error: `当前 API Key 仅授权访问指定 SKU (${(user.allowedSkuIds || []).join(", ")})，无权访问 ${qSku}`,
      },
      403,
      corsHeaders
    );
  }

  if (metered) {
    const budgetCheck = await checkApiKeyDailyBudget(env, user, 0.01);
    if (!budgetCheck.allowed) {
      await recordApiAccessLog(env, {
        user,
        channel: "rest",
        actionName: `${method} /api${route}`,
        statusCode: 402,
        summary: budgetCheck.error,
      });
      return jsonResp(
        {
          ok: false,
          code: "DAILY_BUDGET_EXCEEDED",
          spent_today_usd: budgetCheck.spentTodayUsd,
          daily_budget_usd: budgetCheck.limitUsd,
          error: budgetCheck.error,
        },
        402,
        corsHeaders
      );
    }
  }

  return null;
}

/* ==================== 20 大望舒 MCP Tools 定义 ==================== */

export const MCP_TOOLS = [
  // ---- 1. 品牌宪章、知识检索与合规预检 (brand:read) ----
  {
    name: "get_brand_bible",
    title: "获取望舒最新活体品牌宪章与规范全景",
    requiredScope: "brand:read",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description:
      "读取望舒 (WangShu) 实时聚合的品牌定位、标准色板 (#151210/#F4EBDE/#DEBA76/#9E1B24)、绝对禁词红线、官方透明金标/朱红印章 VI 直链、在役签约模特、SKU 物理规格以及团队已生效的全部品牌设计标准。建议任何 AI 开始创作前先调用本工具对齐上下文。",
    inputSchema: {
      type: "object",
      properties: {
        sku_id: {
          type: "string",
          description: "可选：按具体 SKU 过滤（如 'WS-LIP-001'），留空返回全品牌及全部在售 SKU。",
        },
        format: {
          type: "string",
          enum: ["markdown", "json"],
          description: "返回格式：'markdown' 适合大模型快速阅读上下文（默认），'json' 返回完整结构化字段与 R2 URL。",
        },
      },
    },
  },
  {
    name: "search_brand_knowledge",
    title: "检索团队沉淀的品牌设计标准、产品知识与避坑库",
    requiredScope: "brand:read",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description:
      "按分类、SKU、关键词或审批状态检索望舒活体知识库（涵盖品牌红线、VI 标准、SKU 物理规格、模特眼神策略、产品核心卖点、3200K 光影 Prompt 配方、AI 翻车避坑复盘、俄语市场文案规范与实拍 SOP）。",
    inputSchema: {
      type: "object",
      properties: {
        category: {
          type: "string",
          enum: ["all", ...KNOWLEDGE_CATEGORIES.map((c) => c.id)],
          description: "知识分类过滤（默认 'all'）。",
        },
        sku_id: {
          type: "string",
          description: "SKU 编号（如 'WS-LIP-001' 或 'GLOBAL'，留空查全部）。",
        },
        keyword: {
          type: "string",
          description: "搜索关键词（如 '倒影'、'俄语'、'3200K'、'抽拉'、'微距'）。",
        },
        status: {
          type: "string",
          enum: ["active", "proposed", "all"],
          description: "状态过滤：默认 'active'（仅已生效标准），传 'proposed' 可查看待主理人审批的提案。",
        },
      },
    },
  },
  {
    name: "list_skus_and_specs",
    title: "查询望舒 SKU 数字孪生目录、物理规格与官方参考图",
    requiredScope: "brand:read",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description:
      "获取望舒产品 SKU 的毫米级包材尺寸、色号 Hex、俄语品名、标准英文物理锚点 (prompt_anchor)、白底棚拍图 (packshot) 与生活手持比例参考图 (lifestyle) 的 R2 直链，以及全局透明 VI 落款图。",
    inputSchema: {
      type: "object",
      properties: {
        sku_id: {
          type: "string",
          description: "可选：指定单个 SKU ID（如 'WS-LIP-001'），留空返回全部。",
        },
      },
    },
  },
  {
    name: "list_signed_models",
    title: "查询在役签约数字模特与多视角锁脸/眼神参考图",
    requiredScope: "brand:read",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description:
      "返回望舒仅允许使用的 3 位签约数字模特（EU-03 Mila / EU-01 Alina / AS-03 Yue）及其多视角锁脸基准 R2 URL，自动标注每个视角属于 'off_camera'（非直视电影叙事推荐）还是 'direct'（直视定场），并附带 EU-03 无沟圆润下巴硬性护栏。",
    inputSchema: {
      type: "object",
      properties: {
        model_code: {
          type: "string",
          description: "可选：指定模特代号（'EU-03' | 'EU-01' | 'AS-03'）。",
        },
        gaze_filter: {
          type: "string",
          enum: ["all", "off_camera", "direct"],
          description: "可选：仅筛选 'off_camera' 非直视电影感母版或 'direct' 直视镜头母版。",
        },
      },
    },
  },
  {
    name: "check_brand_compliance",
    title: "品牌红线合规 CI 预检与高定 Prompt 安全编译",
    requiredScope: "brand:read",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description:
      "对广告文案、俄语字幕、分镜剧本或生图/生视频 Prompt 执行望舒品牌红线检测（含基线 10 大禁词 + 知识库动态新增禁词 + 否定语境豁免 + 淘汰模特拦截），并可选一键输出注入了 SKU 物理锚点、EU-03 锁脸护栏与防安全过滤黑帧洗词的生产级 Prompt。",
    inputSchema: {
      type: "object",
      required: ["text"],
      properties: {
        title: { type: "string", description: "文案或镜头标题（可选）。" },
        text: { type: "string", description: "待检测的文案、脚本或原始 Prompt。" },
        sku_id: { type: "string", description: "关联 SKU（默认 'WS-LIP-001'）。" },
        model_code: { type: "string", description: "出镜签约模特（默认 'EU-03'）。" },
        compile_prompt: {
          type: "boolean",
          description: "设为 true 时，同时返回注入了望舒物理规格与锁脸护栏的编译后英文生产 Prompt。",
        },
        include_product: {
          type: "boolean",
          description: "编译生图 Prompt 时是否包含产品入镜（若为 C 轨第 1 步先拍戏请传 false）。",
        },
        safe_rewrite: {
          type: "boolean",
          description: "是否对 100mm 唇部特写等敏感词执行防黑帧高定洗词。",
        },
      },
    },
  },
  {
    name: "list_prompt_presets",
    title: "读取团队共享的高频摄影光影与运镜预设词库",
    requiredScope: "brand:read",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "获取工作台共享的望舒高频 Prompt 预设词（按光影场景、镜头构图、SKU规格、唇妆质感、电影运镜分类）。",
    inputSchema: {
      type: "object",
      properties: {
        scope: {
          type: "string",
          enum: ["all", "global", "image", "video"],
          description: "适用范围过滤（默认 'all'）。",
        },
      },
    },
  },

  // ---- 2. 全域数字资产与项目审片检索 (assets:read / projects:read) ----
  {
    name: "search_digital_assets",
    title: "检索 R2 全域数字资产库（图片/视频/实拍底片/VI/音频）",
    requiredScope: "assets:read",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description:
      "在望舒类 Notion R2 数字资产管理台 (DAM) 中按 SKU、项目、媒体类型、资产类别、审核状态或关键词分页检索物料，返回可直接引用的高清 R2 URL、分辨率/时长与像素质检状态。",
    inputSchema: {
      type: "object",
      properties: {
        sku_id: { type: "string", description: "按 SKU 过滤（如 'WS-LIP-001'）。" },
        project_id: { type: "string", description: "按企划项目过滤（如 'B02-B2_v3'）。" },
        media_type: {
          type: "string",
          enum: ["", "image", "video", "audio"],
          description: "媒体格式过滤。",
        },
        asset_kind: {
          type: "string",
          description: "资产角色过滤（如 'packshot' | 'handheld_ref' | 'brand_vi' | 'master_frame' | 'video_take' | 'scene_master'）。",
        },
        review_status: {
          type: "string",
          description: "筛选状态（如 '已入选' | '已通过' | '待筛选'）。",
        },
        search: { type: "string", description: "文件名、标题或备注关键词。" },
        limit: { type: "number", description: "返回条数上限（默认 20，最大 60）。" },
      },
    },
  },
  {
    name: "list_campaigns_and_projects",
    title: "列出平面广告与商业视频企划项目列表",
    requiredScope: "projects:read",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "查询望舒 Studio 中所有平面广告 (image) 与商业视频 (video) 企划项目、所属 SKU、主模特、分镜数量及人工接管状态。",
    inputSchema: {
      type: "object",
      properties: {
        sku_id: { type: "string", description: "可选：按 SKU ID 过滤。" },
        campaign_type: {
          type: "string",
          enum: ["all", "video", "image"],
          description: "企划类型过滤（默认 'all'）。",
        },
      },
    },
  },
  {
    name: "get_project_workspace",
    title: "获取单个视频/平面项目的完整分镜、锁定母板、视频 Take 与批注摘要",
    requiredScope: "projects:read",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description:
      "深度读取指定项目（如 'B02-B2_v3'）的审片与制作进度全景：包含每镜 A/B/C 轨道模式、锁定的首尾帧 R2 直链、待微调版本、主理人金色锁 (manual_override) 标记、视频主 Take/试演集、全部团队审片批注与累计费用。",
    inputSchema: {
      type: "object",
      required: ["project_id"],
      properties: {
        project_id: { type: "string", description: "项目编号（例如 'B02-B2_v3' 或 'IMG-WS001-KV1'）。" },
      },
    },
  },

  // ---- 3. 持续沉淀品牌标准、产品信息与物料标注 (knowledge:write / assets:write) ----
  {
    name: "contribute_brand_knowledge",
    title: "向望舒品牌数字知识库沉淀或更新设计标准、产品信息与实战经验",
    requiredScope: "knowledge:write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description:
      "将工作中新总结的品牌规范、产品卖点、3200K 光影配方、AI 避坑经验或俄语市场文案沉淀到全团队共享知识库。支持双层防污染治理：提交到 product_selling_point / prompt_recipe / pitfall_lesson / market_copy_ru / shoot_sop 立即全员生效；提交到 brand_redline / vi_standard / sku_physical_spec / model_policy 核心层时，非主理人会自动进入『待主理人审批』队列，绝不破坏现行线上红线。",
    inputSchema: {
      type: "object",
      required: ["category", "title", "content_md"],
      properties: {
        id: {
          type: "string",
          description: "可选：传入已有条目 ID 表示迭代更新（将自动递增版本号并保存历史快照）；留空则新建条目。",
        },
        category: {
          type: "string",
          enum: KNOWLEDGE_CATEGORIES.map((c) => c.id),
          description: "知识分类。",
        },
        sku_id: {
          type: "string",
          description: "适用 SKU（传 'GLOBAL' 表示全品牌通用，或传具体如 'WS-LIP-001'）。",
        },
        title: { type: "string", description: "简明规范标题（至少 3 字）。" },
        summary: { type: "string", description: "一句话核心结论摘要（供列表快速扫读）。" },
        content_md: {
          type: "string",
          description: "结构化 Markdown 详细正文（可含参数表格、色值 Hex、正反例 Prompt、R2 参考图说明）。",
        },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "检索标签数组（如 ['C轨换物', '倒影', 'WS-LIP-001']）。",
        },
        structured: {
          type: "object",
          description:
            "可选机器可读扩展对象：例如 brand_redline 可传 { extra_forbidden_words: ['某禁词'] }（审批生效后自动接入全局 CI 拦截）；sku_physical_spec 可传 { prompt_injection: '...' }。",
        },
        change_note: { type: "string", description: "本次沉淀或修订的原因说明。" },
      },
    },
  },
  {
    name: "get_knowledge_history",
    title: "查看某条品牌知识的完整历史修订记录",
    requiredScope: "brand:read",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "读取指定 brand_knowledge 条目的全部历史版本、编辑者与变更备注，便于审计溯源或回滚。",
    inputSchema: {
      type: "object",
      required: ["knowledge_id"],
      properties: {
        knowledge_id: { type: "string", description: "知识条目 ID（如 'bk_core_vi_palette_v1'）。" },
      },
    },
  },
  {
    name: "save_prompt_preset",
    title: "新增全团队共享的望舒高频 Prompt 预设词",
    requiredScope: "knowledge:write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: "将验证好用的光影、焦段、唇妆或运镜片段存入 Studio 预设词下拉库，工作台所有成员均可一键插入。",
    inputSchema: {
      type: "object",
      required: ["category", "title", "prompt_text"],
      properties: {
        category: {
          type: "string",
          description: "预设分类（如 '光影场景' | '镜头构图' | 'SKU规格' | '唇妆质感' | '电影运镜'）。",
        },
        title: { type: "string", description: "预设名称。" },
        scope: {
          type: "string",
          enum: ["global", "image", "video"],
          description: "适用工坊范围（默认 'global'）。",
        },
        prompt_text: { type: "string", description: "预设提示词文本。" },
      },
    },
  },
  {
    name: "curate_digital_asset",
    title: "整理数字资产标签、审核状态与产品视角语义",
    requiredScope: "assets:write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description:
      "为 R2 全域数字资产台中的图片或视频批量/单条更新显示标题、审核状态（待筛选 / 已入选 / 已通过 / 淘汰）、自由标签或产品视角标签（packshot / lifestyle / live_plate），所有修改自动记录可撤销审计日志。",
    inputSchema: {
      type: "object",
      required: ["r2_keys"],
      properties: {
        r2_keys: {
          type: "array",
          items: { type: "string" },
          description: "待更新的 R2 对象 Key 数组（可从 search_digital_assets 结果的 r2_key 获取）。",
        },
        review_status: {
          type: "string",
          enum: ["待筛选", "已入选", "已通过", "淘汰"],
          description: "可选：更新审核状态。",
        },
        display_title: { type: "string", description: "可选：更新资产中文标题（单条时推荐）。" },
        sku_id: { type: "string", description: "可选：归属 SKU ID。" },
        project_id: { type: "string", description: "可选：归属企划项目 ID。" },
        notes: { type: "string", description: "可选：资产使用说明备注。" },
        add_tags: {
          type: "array",
          items: { type: "string" },
          description: "可选：追加标签名称数组（如 ['手持比例', '3200K精选']）。",
        },
      },
    },
  },
  {
    name: "add_review_comment",
    title: "在分镜候选母板上发表团队审片批注",
    requiredScope: "assets:write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: "向指定分镜图片变体 (variant_id) 写入审片意见或微调建议，主理人与编导在 Studio 检视抽屉中可实时看到。",
    inputSchema: {
      type: "object",
      required: ["variant_id", "body"],
      properties: {
        variant_id: { type: "string", description: "目标母板变体 ID。" },
        body: { type: "string", description: "审片意见或修改指令正文（简体中文）。" },
      },
    },
  },

  // ---- 4. 分镜编排与付费 AI 生图/换物/生视频生产 (projects:write / generation:run) ----
  {
    name: "publish_storyboard",
    title: "发布或更新三轨混合视频/平面分镜企划包",
    requiredScope: "projects:write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description:
      "一次性将结构化广告剧本与 N 个镜头推送到望舒 Studio（自动落库 D1 + 存档 R2 + 可选同步 Notion 脚本库）。支持为每镜指定 v4.5 三轨模式（ai_story 纯剧情 | live_relight 真品实拍融合 | hybrid_inpaint 先拍戏后换物）与眼神模式（off_camera 非直视 | direct 直视）。若主理人开启了人工接管暂停 AI，将返回 409 提示等待。",
    inputSchema: {
      type: "object",
      required: ["project_id", "title", "shots"],
      properties: {
        project_id: { type: "string", description: "企划唯一编号（英文数字下划线，如 'WS001-WINTER-V1'）。" },
        title: { type: "string", description: "企划中文标题。" },
        sku_id: { type: "string", description: "绑定 SKU（默认 'WS-LIP-001'）。" },
        model_id: { type: "string", enum: ["EU-03", "EU-01", "AS-03"], description: "签约主角模特（默认 'EU-03'）。" },
        campaign_type: { type: "string", enum: ["video", "image"], description: "企划类型（默认 'video'）。" },
        aspect_ratio: { type: "string", enum: ["9:16", "16:9", "3:4", "1:1", "4:5"], description: "画幅比例（默认 '9:16'）。" },
        script_body: { type: "string", description: "完整导演阐述或脚本文案。" },
        shots: {
          type: "array",
          description: "有序分镜数组。",
          items: {
            type: "object",
            required: ["code", "title", "prompt"],
            properties: {
              code: { type: "string", description: "镜号（如 'S01', 'S02'）。" },
              title: { type: "string", description: "本镜简短标题。" },
              shot_mode: {
                type: "string",
                enum: ["ai_story", "live_relight", "hybrid_inpaint"],
                description: "生产轨道：A轨 ai_story | B轨 live_relight | C轨 hybrid_inpaint。",
              },
              gaze_mode: {
                type: "string",
                enum: ["off_camera", "direct"],
                description: "模特视线：默认 'off_camera' 非直视电影感。",
              },
              prompt: { type: "string", description: "本镜画面构图与光影英文/中文 Prompt。" },
              motion_prompt: { type: "string", description: "视频阶段的摄影机运镜与人物微动作描述。" },
              lip_state: { type: "string", description: "唇妆状态（如 'bare' 或 '#01 经典缎光正红'）。" },
              ru_subtitle: { type: "string", description: "可选俄语字幕草稿。" },
              include_product: { type: "boolean", description: "首帧生图是否直接带入产品（C轨第1步建议 false）。" },
            },
          },
        },
      },
    },
  },
  {
    name: "submit_image_generation",
    title: "提交分镜首尾帧或平面 KV 异步生图任务",
    requiredScope: "generation:run",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description:
      "调用 Flux Pro Kontext / Kontext Max Multi / FLUX.2 Pro Edit 为指定分镜生成高质量图片（后台 Webhook 自动收割归档 R2，并扣减当前 API Key 的每日美元预算）。若该镜已被主理人手动锁定 (manual_override=1)，新图将安全作为 candidate 候选追加，绝不覆盖主理人定稿。",
    inputSchema: {
      type: "object",
      required: ["project_id", "shot_id", "prompt"],
      properties: {
        project_id: { type: "string", description: "项目 ID。" },
        shot_id: { type: "string", description: "分镜 ID（可从 get_project_workspace 获取）。" },
        frame_role: { type: "string", enum: ["start", "end"], description: "首帧 'start'（默认）或尾帧 'end'。" },
        provider_id: {
          type: "string",
          enum: ["fal:flux-kontext", "fal:flux-kontext-multi", "fal:flux-2-pro-edit"],
          description: "生图引擎（单图锁脸用 fal:flux-kontext，多图人货同框用 fal:flux-kontext-multi 或 fal:flux-2-pro-edit）。",
        },
        prompt: { type: "string", description: "画面生成提示词（服务端自动补齐 EU-03 锁脸与品牌护栏）。" },
        ref_urls: {
          type: "array",
          items: { type: "string" },
          description: "可选：显式传入参考图 R2 URL 数组（如非直视模特角度图 + 生活比例 SKU 图）。",
        },
        count: { type: "number", enum: [1, 2, 4], description: "并发抽卡张数（默认 1）。" },
        seed: { type: "number", description: "可选固定随机种子。" },
      },
    },
  },
  {
    name: "submit_sku_inpaint",
    title: "提交 C 轨真品 SKU 参考换物或缩比倒影精修",
    requiredScope: "generation:run",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description:
      "针对已有分镜底图 (base_variant_id)，同时喂入真实望舒 SKU 参考图调用 GPT Image 2.6 Edit 或 FLUX.2 Pro Edit 进行精准真品换物、印刷字标还原或产品等比缩小+桌面倒影重算。",
    inputSchema: {
      type: "object",
      required: ["base_variant_id", "sku_ref_url", "prompt"],
      properties: {
        project_id: { type: "string", description: "可选项目 ID。" },
        shot_id: { type: "string", description: "可选分镜 ID。" },
        base_variant_id: { type: "string", description: "作为底图的已有母板变体 ID。" },
        sku_ref_url: {
          type: "string",
          description: "真实 SKU 参考图 R2 URL（强烈建议从 list_skus_and_specs 选 view_tag='lifestyle' 的生活手持比例图）。",
        },
        provider_id: {
          type: "string",
          enum: ["fal:gpt-image-2.6-edit", "fal:flux-2-pro-edit", "fal:flux-kontext-multi"],
          description: "推荐默认 'fal:gpt-image-2.6-edit'（文字/印章还原最强），整体缩比改倒影可选 'fal:flux-2-pro-edit'。",
        },
        prompt: {
          type: "string",
          description: "中文或英文精修指令（如：将图1手持口红替换为图2望舒真品 WS-LIP-001，保持五官手部与3200K光影不变）。",
        },
        auto_lock: { type: "boolean", description: "成图后是否自动设为锁定帧（默认 false，交由团队审阅）。" },
      },
    },
  },
  {
    name: "submit_video_generation",
    title: "提交多引擎商业视频生成任务（I2V / 首尾帧 FLF / B 轨实拍换景）",
    requiredScope: "generation:run",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description:
      "将锁定的分镜首尾帧或 B 轨真品实拍底片提交至 Runway Gen-4.5 / Gen-4 Turbo / Aleph 2.0 / Kling O3 Pro / Seedance 2.5 / Veo 3.1 生成商业视频片段，受单日美元预算与人工接管锁保护。",
    inputSchema: {
      type: "object",
      required: ["prompt"],
      properties: {
        project_id: { type: "string", description: "项目 ID。" },
        shot_id: { type: "string", description: "分镜 ID。" },
        variant_id: { type: "string", description: "首帧母板变体 ID（A/C 轨图生视频必填）。" },
        end_variant_id: { type: "string", description: "可选：尾帧母板变体 ID（传入后自动启用 FLF 首尾帧平滑过渡）。" },
        source_video_url: { type: "string", description: "可选：B 轨真品实拍底片 R2 URL（配合 provider_id='runway:aleph2'）。" },
        style_ref_url: { type: "string", description: "可选：B 轨 Aleph 2.0 目标场景参考图 R2 URL（如 SCN-01 暖洞石场景）。" },
        relight_strength: {
          type: "string",
          enum: ["subtle", "scene_swap"],
          description: "B 轨 Aleph 2.0 融合档位：'subtle' 轻度重打光 | 'scene_swap' 深度换景。",
        },
        provider_id: {
          type: "string",
          description:
            "视频引擎 ID（如 'runway:gen4_turbo' 低价试拍、'runway:gen4.5'、'fal:kling-o3-pro'、'fal:seedance-2.5-fast'、'fal:seedance-2.5'、'fal:veo3.1-flf'、'runway:aleph2'）。",
        },
        duration: { type: "number", enum: [5, 6, 8, 10], description: "视频时长秒数（默认 5）。" },
        camera_preset: {
          type: "string",
          enum: ["static_micro", "slow_push", "gentle_pan", "tracking", "orbit"],
          description: "标准电影运镜预设。",
        },
        prompt: { type: "string", description: "画面动态与运镜提示词。" },
      },
    },
  },
  {
    name: "get_job_status",
    title: "查询异步生图/生视频任务进度并触发云端收割",
    requiredScope: "projects:read",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description: "查询指定 job_id 或项目下近期生成队列状态（同时自动轮询一次上游队列将已完成成片归档至 R2）。",
    inputSchema: {
      type: "object",
      properties: {
        job_id: { type: "string", description: "可选：精确查询单个任务 ID（如 'job_a1b2c3d4'）。" },
        project_id: { type: "string", description: "可选：按项目 ID 列出最新任务。" },
        poll_upstream: { type: "boolean", description: "是否顺带触发一次上游队列轮询推进（默认 true）。" },
      },
    },
  },

  // ---- 5. 主理人治理专属工具 (admin:manage) ----
  {
    name: "review_knowledge_proposal",
    title: "主理人审批核心品牌标准提案或回滚历史版本",
    requiredScope: "admin:manage",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description:
      "仅限主理人 (admin:manage)：批准 ('approve') 或驳回 ('reject') 团队 AI 提交的待审核心品牌标准（红线/VI/物理尺寸/模特策略），或将指定条目回滚 ('rollback') 到历史版本号。",
    inputSchema: {
      type: "object",
      required: ["knowledge_id", "action"],
      properties: {
        knowledge_id: { type: "string", description: "目标知识条目 ID。" },
        action: {
          type: "string",
          enum: ["approve", "reject", "rollback"],
          description: "治理动作。",
        },
        target_version: {
          type: "number",
          description: "当 action='rollback' 时必填：要恢复的目标历史版本号。",
        },
        note: { type: "string", description: "审批评语或回滚原因。" },
      },
    },
  },
  {
    name: "upsert_sku_profile",
    title: "主理人新建或更新望舒 SKU 产品数字孪生主档案",
    requiredScope: "admin:manage",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "仅限主理人 (admin:manage)：创建新产品 SKU 或更新物理规格、色号 JSON、核心卖点与英文 Prompt Anchor。",
    inputSchema: {
      type: "object",
      required: ["id", "name_zh"],
      properties: {
        id: { type: "string", description: "SKU 编码（如 'WS-LIP-002'）。" },
        name_zh: { type: "string", description: "中文标准品名。" },
        name_ru: { type: "string", description: "俄语品名。" },
        category: { type: "string", description: "品类（如 '唇部彩妆' / '底妆气垫'）。" },
        hero_shade: { type: "string", description: "主打色号名称。" },
        specs: { type: "object", description: "物理尺寸与工艺键值对对象。" },
        shades: { type: "array", items: { type: "object" }, description: "色号列表 [{ code, name, hex, prompt }]。" },
        prompt_anchor: { type: "string", description: "生图自动注入的标准英文物理锚点描述。" },
        selling_points: { type: "string", description: "核心商业买点与合规红线备注。" },
        cover_r2_url: { type: "string", description: "可选封面母版 R2 URL。" },
      },
    },
  },
];

const MCP_TOOL_MAP = new Map(MCP_TOOLS.map((t) => [t.name, t]));

/* ==================== MCP Resources & Prompts ==================== */

const MCP_STATIC_RESOURCES = [
  {
    uri: "wangshu://brand/bible",
    name: "望舒活体品牌数字宪章 (Live Brand Bible)",
    description: "实时聚合望舒品牌色板、绝对禁词、官方透明 VI、SKU 物理规格与已生效设计标准全景 Markdown。",
    mimeType: "text/markdown",
  },
  {
    uri: "wangshu://brand/vi-registry",
    name: "望舒官方透明鎏金字标与朱红印章 R2 清单",
    description: "海报合成与视频片尾唯一指定使用的 R2 透明 PNG 品牌标识直链列表。",
    mimeType: "application/json",
  },
  {
    uri: "wangshu://skus/catalog",
    name: "望舒全量 SKU 数字孪生目录与参考资产",
    description: "包含 WS-LIP-001 等产品的毫米级几何规格、色号、卖点与棚拍/生活比例 R2 直链。",
    mimeType: "application/json",
  },
  {
    uri: "wangshu://models/signed",
    name: "望舒签约数字模特白名单与多视角眼神标签图集",
    description: "EU-03 Mila / EU-01 Alina / AS-03 Yue 锁脸基准图及 off_camera / direct 眼神分流标签。",
    mimeType: "application/json",
  },
  {
    uri: "wangshu://knowledge/active",
    name: "团队持续积累的品牌标准、避坑复盘与市场文案库",
    description: "所有已生效的 core 核心标准与 operational 实战经验条目合集。",
    mimeType: "application/json",
  },
];

const MCP_RESOURCE_TEMPLATES = [
  {
    uriTemplate: "wangshu://skus/{sku_id}",
    name: "单款 SKU 深度档案与专属知识包",
    description: "按 SKU ID（如 WS-LIP-001）读取该产品的完整规格、全部参考图与关联知识库条目。",
    mimeType: "application/json",
  },
  {
    uriTemplate: "wangshu://projects/{project_id}",
    name: "单个广告/微电影项目的审片与制作全景",
    description: "按项目 ID（如 B02-B2_v3）读取分镜、三轨模式、锁定母板、视频 Take 与批注。",
    mimeType: "application/json",
  },
];

const MCP_PROMPTS = [
  {
    name: "wangshu_storyboard_director",
    title: "望舒三轨混合电影分镜策划导演",
    description: "自动加载指定 SKU 物理规格、签约模特非直视眼神准则与 A/B/C 三轨选轨规范，生成可直接 publish_storyboard 的高定脚本。",
    arguments: [
      { name: "sku_id", description: "目标 SKU ID（默认 WS-LIP-001）", required: false },
      { name: "brief", description: "创意主题或投放场景简述（如：莫斯科冬夜剧院登场前 15 秒微电影）", required: true },
      { name: "model_code", description: "签约模特代号（EU-03 / EU-01 / AS-03，默认 EU-03）", required: false },
    ],
  },
  {
    name: "wangshu_visual_prompt_engineer",
    title: "望舒 3200K 高定画面与真品换物 Prompt 精修师",
    description: "注入望舒色板、EU-03 无沟锁脸、防安全过滤黑帧洗词与 C 轨换物避坑经验，精修生图/生视频提示词。",
    arguments: [
      { name: "scene_idea", description: "想要生成的镜头画面想法", required: true },
      { name: "sku_id", description: "关联 SKU ID（默认 WS-LIP-001）", required: false },
      { name: "track_mode", description: "所属轨道（ai_story / live_relight / hybrid_inpaint）", required: false },
    ],
  },
  {
    name: "wangshu_copy_compliance_ru",
    title: "俄罗斯/中亚市场高定美妆文案与合规审校官",
    description: "结合望舒俄语字幕美学（Georgia 衬线克制独白）与最新动态禁词红线，创作或审校中俄双语广告文案。",
    arguments: [
      { name: "draft_or_topic", description: "待审校文案草稿或文案主题", required: true },
      { name: "sku_id", description: "关联 SKU ID（默认 WS-LIP-001）", required: false },
    ],
  },
  {
    name: "wangshu_knowledge_curator",
    title: "工作复盘与品牌数字资产沉淀助手",
    description: "在一次创作、修图或审片结束后，提炼可复用的设计标准、Prompt 配方或避坑经验，自动调用 contribute_brand_knowledge 共享给全团队。",
    arguments: [
      { name: "session_notes", description: "本次工作发现的有效做法或踩坑记录", required: true },
      { name: "sku_id", description: "适用 SKU（GLOBAL 或具体 SKU ID）", required: false },
    ],
  },
];

/* ==================== MCP Tool 执行分发器 ==================== */

async function executeMcpTool(toolName, rawArgs, { env, user, internalApiCall }) {
  const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};

  switch (toolName) {
    case "get_brand_bible": {
      const skuId = String(args.sku_id || "").trim();
      if (skuId && !canAccessSku(user, skuId)) {
        throw new Error(`当前密钥无权访问 SKU ${skuId}`);
      }
      const bundle = await compileBrandBibleBundle(env, { skuId, user });
      if (args.format === "json") return bundle;
      return {
        format: "markdown",
        generated_at: bundle.generated_at,
        sku_count: bundle.skus.length,
        knowledge_count: bundle.knowledge_entries.length,
        vi_assets_count: bundle.vi_assets.length,
        markdown: bundle.markdown,
      };
    }

    case "search_brand_knowledge": {
      const items = await listBrandKnowledge(env, {
        category: args.category || "all",
        skuId: args.sku_id || "ALL",
        status: args.status || "active",
        q: args.keyword || "",
        user,
      });
      return {
        ok: true,
        count: items.length,
        categories_available: KNOWLEDGE_CATEGORIES,
        items: items.map((it) => ({
          id: it.id,
          category: it.category,
          category_label: it.category_label,
          governance_tier: it.governance_tier,
          sku_id: it.sku_id,
          title: it.title,
          summary: it.summary,
          content_md: it.content_md,
          structured: it.structured,
          tags: it.tags,
          status: it.status,
          has_pending_proposal: it.has_pending_proposal,
          version: it.version,
          updated_by: it.updated_by,
          updated_at: it.updated_at,
        })),
      };
    }

    case "list_skus_and_specs": {
      const skuId = String(args.sku_id || "").trim();
      if (skuId && !canAccessSku(user, skuId)) {
        throw new Error(`当前密钥无权访问 SKU ${skuId}`);
      }
      const bundle = await compileBrandBibleBundle(env, { skuId, user });
      return {
        ok: true,
        skus: bundle.skus,
        brand_vi_assets: bundle.vi_assets,
      };
    }

    case "list_signed_models": {
      const bundle = await compileBrandBibleBundle(env, { user });
      const codeFilter = String(args.model_code || "").trim().toUpperCase();
      const gazeFilter = String(args.gaze_filter || "all").trim();
      let models = bundle.signed_models;
      if (codeFilter) {
        models = models.filter((m) => String(m.code).toUpperCase() === codeFilter);
      }
      if (gazeFilter === "off_camera" || gazeFilter === "direct") {
        models = models.map((m) => ({
          ...m,
          angles: (m.angles || []).filter((a) => a.gaze_tag === gazeFilter),
        }));
      }
      return {
        ok: true,
        active_models: bundle.brand.active_models,
        eliminated_models_forbidden: bundle.brand.eliminated_models,
        eu03_mandatory_chin_guard: bundle.brand.eu03_chin_guard,
        models,
      };
    }

    case "check_brand_compliance": {
      const text = String(args.text || "").trim();
      if (!text) throw new Error("请提供待检测的文本 (text)");
      const skuId = String(args.sku_id || "WS-LIP-001").trim();
      const modelCode = String(args.model_code || "EU-03").trim().toUpperCase();
      const ci = await evaluateDynamicBrandCi(env, {
        title: args.title || "MCP 合规预检",
        text,
        skuId,
        checkLength: false,
      });

      const out = {
        ok: true,
        passed: ci.passed,
        issues: ci.issues,
        summary: ci.passed
          ? "✅ 合规通过：符合望舒品牌视觉红线、动态知识库禁词与签约模特白名单"
          : `❌ 命中望舒品牌红线：${ci.issues.join("；")}`,
      };

      if (args.compile_prompt || args.safe_rewrite) {
        const skuRow = env?.DB
          ? await env.DB.prepare("SELECT * FROM skus WHERE id = ?").bind(skuId).first().catch(() => null)
          : null;
        const basePrompt = args.safe_rewrite ? rewriteSafePrompt(text, modelCode) : text;
        out.compiled_prompt = compileCreativePrompt({
          rawPrompt: basePrompt,
          modelCode,
          skuRow,
          includeProduct: Boolean(args.include_product),
          shadeText: "",
        });
      }
      return out;
    }

    case "list_prompt_presets": {
      const scope = String(args.scope || "all").trim();
      const rows = env?.DB
        ? await env.DB.prepare("SELECT * FROM prompt_presets ORDER BY category ASC, created_at ASC")
            .all()
            .then((r) => r.results || [])
            .catch(() => [])
        : [];
      const filtered = scope && scope !== "all" ? rows.filter((r) => r.scope === scope || r.scope === "global") : rows;
      return { ok: true, count: filtered.length, presets: filtered };
    }

    case "search_digital_assets": {
      const skuId = String(args.sku_id || "").trim();
      if (skuId && !canAccessSku(user, skuId)) {
        throw new Error(`当前密钥无权检索 SKU ${skuId} 的资产`);
      }
      const limit = Math.max(1, Math.min(60, Number(args.limit) || 20));
      const dam = await queryAssetsDam(env, {
        skuId,
        projectId: String(args.project_id || "").trim(),
        mediaType: String(args.media_type || "").trim(),
        assetKind: String(args.asset_kind || "").trim(),
        reviewStatus: String(args.review_status || "").trim(),
        search: String(args.search || "").trim(),
        limit,
        offset: 0,
      });
      const items = (dam.items || [])
        .filter((it) => !it.sku_id || canAccessSku(user, it.sku_id))
        .map((it) => ({
          r2_key: it.r2_key,
          r2_url: it.r2_url,
          display_title: it.display_title || it.r2_key,
          media_type: it.media_type,
          asset_kind: it.asset_kind,
          view_tag: it.view_tag || "",
          gaze_tag: it.gaze_tag || "",
          sku_id: it.sku_id || "",
          project_id: it.project_id || "",
          shot_code: it.shot_code || "",
          review_status: it.review_status || "",
          qc_status: it.qc_status || "ok",
          width: it.width || 0,
          height: it.height || 0,
          duration_sec: it.duration_sec || 0,
          tags: it.tags || [],
          notes: it.notes || "",
        }));
      return {
        ok: true,
        total: dam.total || items.length,
        returned: items.length,
        items,
      };
    }

    case "list_campaigns_and_projects": {
      const skuFilter = String(args.sku_id || "").trim();
      const typeFilter = String(args.campaign_type || "all").trim();
      const projects = env?.DB
        ? await env.DB.prepare("SELECT * FROM projects ORDER BY updated_at DESC")
            .all()
            .then((r) => r.results || [])
            .catch(() => [])
        : [];
      const shotsCounts = env?.DB
        ? await env.DB.prepare("SELECT project_id, COUNT(*) AS cnt FROM shots GROUP BY project_id")
            .all()
            .then((r) => new Map((r.results || []).map((x) => [x.project_id, Number(x.cnt || 0)])))
            .catch(() => new Map())
        : new Map();

      const filtered = projects
        .filter((p) => canAccessSku(user, p.sku_id))
        .filter((p) => !skuFilter || p.sku_id === skuFilter)
        .filter((p) => typeFilter === "all" || (p.campaign_type || "video") === typeFilter)
        .map((p) => ({
          id: p.id,
          title: p.title,
          sku_id: p.sku_id || "WS-LIP-001",
          campaign_type: p.campaign_type || "video",
          model_id: p.model_id || "EU-03",
          aspect_ratio: p.aspect_ratio || "9:16",
          status: p.status || "",
          ai_paused: Number(p.ai_paused || 0) === 1,
          shot_count: shotsCounts.get(p.id) || 0,
          updated_at: p.updated_at || "",
        }));
      return { ok: true, count: filtered.length, projects: filtered };
    }

    case "get_project_workspace": {
      const pid = String(args.project_id || "").trim();
      if (!pid) throw new Error("请提供 project_id");
      const res = await internalApiCall(`/projects/${encodeURIComponent(pid)}/review-summary`, "GET");
      if (res?.project?.sku_id && !canAccessSku(user, res.project.sku_id)) {
        throw new Error(`当前密钥无权访问属于 SKU ${res.project.sku_id} 的项目`);
      }
      return res;
    }

    case "contribute_brand_knowledge": {
      const result = await upsertBrandKnowledge(env, user, args);
      return {
        ok: true,
        ...result,
      };
    }

    case "get_knowledge_history": {
      const kid = String(args.knowledge_id || "").trim();
      if (!kid) throw new Error("请提供 knowledge_id");
      const item = await getBrandKnowledgeById(env, kid);
      if (!item) throw new Error(`未找到知识条目：${kid}`);
      if (!canAccessSku(user, item.sku_id)) throw new Error(`当前密钥无权访问该 SKU 知识条目`);
      const revisions = await getBrandKnowledgeRevisions(env, kid);
      return { ok: true, item, revisions };
    }

    case "save_prompt_preset": {
      return internalApiCall("/presets", "POST", {
        category: args.category,
        title: args.title,
        scope: args.scope || "global",
        prompt_text: args.prompt_text,
      });
    }

    case "curate_digital_asset": {
      const r2Keys = Array.isArray(args.r2_keys) ? args.r2_keys.filter(Boolean) : [];
      if (r2Keys.length === 0) throw new Error("请提供至少 1 个 r2_key");
      const patch = {};
      if (args.review_status) patch.review_status = args.review_status;
      if (args.display_title) patch.display_title = args.display_title;
      if (args.sku_id) patch.sku_id = args.sku_id;
      if (args.project_id) patch.project_id = args.project_id;
      if (args.notes !== undefined) patch.notes = args.notes;
      return internalApiCall("/assets/batch", "PATCH", {
        keys: r2Keys,
        patch,
        add_tags: Array.isArray(args.add_tags) ? args.add_tags : [],
      });
    }

    case "add_review_comment": {
      return internalApiCall("/comments", "POST", {
        variant_id: args.variant_id,
        body: args.body,
      });
    }

    case "publish_storyboard": {
      const skuId = String(args.sku_id || "WS-LIP-001").trim();
      if (!canAccessSku(user, skuId)) {
        throw new Error(`当前密钥无权在 SKU ${skuId} 下发布企划`);
      }
      return internalApiCall("/storyboards/publish", "POST", {
        project_id: args.project_id,
        title: args.title,
        sku_id: skuId,
        model_id: args.model_id || "EU-03",
        campaign_type: args.campaign_type || "video",
        aspect_ratio: args.aspect_ratio || "9:16",
        script_body: args.script_body || "",
        shots: args.shots || [],
      });
    }

    case "submit_image_generation": {
      const providerId = args.provider_id || "fal:flux-kontext";
      const count = Math.max(1, Math.min(4, Number(args.count) || 1));
      const estUsd = estimateJobCostUsd(providerId, { count });
      const budget = await checkApiKeyDailyBudget(env, user, estUsd);
      if (!budget.allowed) throw new Error(budget.error);

      return internalApiCall("/generate", "POST", {
        project_id: args.project_id,
        shot_id: args.shot_id,
        frame_role: args.frame_role === "end" ? "end" : "start",
        provider_id: providerId,
        prompt: args.prompt,
        ref_urls: Array.isArray(args.ref_urls) ? args.ref_urls : [],
        count,
        seed: args.seed ?? null,
      });
    }

    case "submit_sku_inpaint": {
      const providerId = args.provider_id || "fal:gpt-image-2.6-edit";
      const estUsd = estimateJobCostUsd(providerId, { count: 1 });
      const budget = await checkApiKeyDailyBudget(env, user, estUsd);
      if (!budget.allowed) throw new Error(budget.error);

      return internalApiCall("/images/inpaint-sku", "POST", {
        project_id: args.project_id || "",
        shot_id: args.shot_id || "",
        base_variant_id: args.base_variant_id,
        sku_ref_url: args.sku_ref_url,
        provider_id: providerId,
        prompt: args.prompt,
        auto_lock: Boolean(args.auto_lock),
      });
    }

    case "submit_video_generation": {
      const providerId = args.provider_id || (args.source_video_url ? "runway:aleph2" : "runway:gen4_turbo");
      const duration = Number(args.duration) || 5;
      const estUsd = estimateJobCostUsd(providerId, { duration, count: 1 });
      const budget = await checkApiKeyDailyBudget(env, user, estUsd);
      if (!budget.allowed) throw new Error(budget.error);

      return internalApiCall("/video", "POST", {
        project_id: args.project_id || "",
        shot_id: args.shot_id || "",
        variant_id: args.variant_id || "",
        end_variant_id: args.end_variant_id || "",
        source_video_url: args.source_video_url || "",
        style_ref_url: args.style_ref_url || "",
        relight_strength: args.relight_strength || "scene_swap",
        provider_id: providerId,
        duration,
        camera_control: args.camera_preset ? { preset: args.camera_preset } : undefined,
        prompt: args.prompt,
      });
    }

    case "get_job_status": {
      if (args.poll_upstream !== false) {
        await internalApiCall("/jobs/poll", "POST", {
          job_id: args.job_id || undefined,
          project_id: args.project_id || undefined,
        }).catch(() => {});
      }
      if (!env?.DB) return { ok: true, jobs: [] };
      if (args.job_id) {
        const j = await env.DB.prepare("SELECT * FROM jobs WHERE id = ?")
          .bind(String(args.job_id).trim())
          .first();
        return { ok: true, job: j || null };
      }
      const pid = String(args.project_id || "").trim();
      const rows = pid
        ? await env.DB.prepare("SELECT * FROM jobs WHERE project_id = ? ORDER BY created_at DESC LIMIT 25")
            .bind(pid)
            .all()
            .then((r) => r.results || [])
        : await env.DB.prepare("SELECT * FROM jobs ORDER BY created_at DESC LIMIT 20")
            .all()
            .then((r) => r.results || []);
      return { ok: true, count: rows.length, jobs: rows };
    }

    case "review_knowledge_proposal": {
      const act = String(args.action || "").trim().toLowerCase();
      if (act === "rollback") {
        const item = await rollbackBrandKnowledge(env, user, {
          id: args.knowledge_id,
          target_version: args.target_version,
          change_note: args.note || "",
        });
        return { ok: true, action: "rollback", item };
      }
      const item = await reviewBrandKnowledgeProposal(env, user, {
        id: args.knowledge_id,
        decision: act,
        review_note: args.note || "",
      });
      return { ok: true, action: act, item };
    }

    case "upsert_sku_profile": {
      return internalApiCall("/skus/upsert", "POST", {
        id: args.id,
        code: args.id,
        name_zh: args.name_zh,
        name_ru: args.name_ru || "",
        category: args.category || "唇部彩妆",
        hero_shade: args.hero_shade || "",
        specs_json: args.specs ? JSON.stringify(args.specs) : undefined,
        shades_json: args.shades ? JSON.stringify(args.shades) : undefined,
        prompt_anchor: args.prompt_anchor || "",
        selling_points: args.selling_points || "",
        cover_r2_url: args.cover_r2_url || "",
      });
    }

    default:
      throw new Error(`未知的望舒 MCP 工具：${toolName}`);
  }
}

/* ==================== MCP Resources & Prompts 读取器 ==================== */

async function readMcpResource(uriStr, { env, user, internalApiCall }) {
  const uri = String(uriStr || "").trim();
  if (uri === "wangshu://brand/bible") {
    const bundle = await compileBrandBibleBundle(env, { user });
    return [{ uri, mimeType: "text/markdown", text: bundle.markdown }];
  }
  if (uri === "wangshu://brand/vi-registry") {
    const bundle = await compileBrandBibleBundle(env, { user });
    return [{ uri, mimeType: "application/json", text: JSON.stringify(bundle.vi_assets, null, 2) }];
  }
  if (uri === "wangshu://skus/catalog") {
    const bundle = await compileBrandBibleBundle(env, { user });
    return [{ uri, mimeType: "application/json", text: JSON.stringify(bundle.skus, null, 2) }];
  }
  if (uri === "wangshu://models/signed") {
    const bundle = await compileBrandBibleBundle(env, { user });
    return [{ uri, mimeType: "application/json", text: JSON.stringify(bundle.signed_models, null, 2) }];
  }
  if (uri === "wangshu://knowledge/active") {
    const items = await listBrandKnowledge(env, { status: "active", limit: 150, user });
    return [{ uri, mimeType: "application/json", text: JSON.stringify(items, null, 2) }];
  }

  const skuMatch = /^wangshu:\/\/skus\/([^/]+)$/.exec(uri);
  if (skuMatch) {
    const skuId = decodeURIComponent(skuMatch[1]);
    if (!canAccessSku(user, skuId)) throw new Error(`无权访问 SKU ${skuId}`);
    const bundle = await compileBrandBibleBundle(env, { skuId, user });
    return [
      {
        uri,
        mimeType: "application/json",
        text: JSON.stringify(
          {
            sku: bundle.skus[0] || null,
            knowledge_entries: bundle.knowledge_entries,
            vi_assets: bundle.vi_assets,
          },
          null,
          2
        ),
      },
    ];
  }

  const projMatch = /^wangshu:\/\/projects\/([^/]+)$/.exec(uri);
  if (projMatch) {
    if (!hasScope(user, "projects:read", env)) {
      throw new Error("读取项目详情需要 projects:read 权限");
    }
    const pid = decodeURIComponent(projMatch[1]);
    const summary = await internalApiCall(`/projects/${encodeURIComponent(pid)}/review-summary`, "GET");
    return [{ uri, mimeType: "application/json", text: JSON.stringify(summary, null, 2) }];
  }

  throw new Error(`未找到 MCP 资源 URI：${uri}`);
}

async function buildMcpPromptResult(promptName, promptArgs = {}, { env, user }) {
  const skuId = String(promptArgs.sku_id || "WS-LIP-001").trim();
  const bundle = await compileBrandBibleBundle(env, { skuId, user });
  const sku = bundle.skus[0] || null;

  if (promptName === "wangshu_storyboard_director") {
    const modelCode = String(promptArgs.model_code || "EU-03").trim().toUpperCase();
    return {
      description: `望舒三轨混合电影分镜策划（SKU: ${skuId} · 主角: ${modelCode}）`,
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `你是望舒 (WangShu) 品牌首席商业视频导演。请严格基于以下【最新活体品牌宪章与三轨工作流标准】完成分镜企划：\n\n${bundle.markdown}\n\n---\n【本次策划命题】\n- 目标 SKU：${skuId} (${sku?.name_zh || ""})\n- 出镜签约模特：${modelCode}\n- 创意 Brief：${promptArgs.brief || "15秒高定登场前夕微电影"}\n\n请输出 4–6 镜结构化方案，为每一镜明确选择 A轨(ai_story) / B轨(live_relight 真品实拍+Aleph2.0) / C轨(hybrid_inpaint 先拍戏后换物) 及眼神模式 (默认 off_camera)，先调用 check_brand_compliance 自检无禁词后，如用户确认即可调用 publish_storyboard 直推工作台。`,
          },
        },
      ],
    };
  }

  if (promptName === "wangshu_visual_prompt_engineer") {
    return {
      description: `望舒 3200K 高定画面与真品换物 Prompt 精修（${skuId}）`,
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `请作为望舒高定视觉摄影指导，依据以下品牌规范与避坑经验精修画面提示词：\n\n${bundle.markdown}\n\n---\n【待精修镜头想法】：${promptArgs.scene_idea || ""}\n【目标轨道】：${promptArgs.track_mode || "ai_story"}\n\n请给出编译后的英文 Prompt、推荐引擎 ID、推荐参考图视角（off_camera 非直视模特图 / lifestyle 生活比例产品图），并调用 check_brand_compliance 校验通过。`,
          },
        },
      ],
    };
  }

  if (promptName === "wangshu_copy_compliance_ru") {
    return {
      description: "俄罗斯与中亚市场高定美妆文案创作与红线审校",
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `你是望舒俄罗斯与中亚市场高定文案总监。请参考以下品牌红线、产品卖点与俄语字幕规范：\n\n${bundle.markdown}\n\n---\n【文案草稿或主题】：${promptArgs.draft_or_topic || ""}\n\n请输出中俄双语精修版本（每行字幕简洁克制适配 Georgia 衬线体），并调用 check_brand_compliance 验证零违规宣称。`,
          },
        },
      ],
    };
  }

  if (promptName === "wangshu_knowledge_curator") {
    return {
      description: "提炼实战经验并沉淀至望舒品牌数字知识库",
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `请复盘以下本次工作笔记，将其结构化整理为望舒共享品牌知识条目（选择合适的 category：若为核心红线/VI/物理规格将自动进入待主理人审批；若为避坑复盘/Prompt配方/卖点/俄语文案/实拍SOP将直接全员共享），并调用 contribute_brand_knowledge 入库：\n\n【适用 SKU】：${promptArgs.sku_id || "GLOBAL"}\n【工作复盘记录】：\n${promptArgs.session_notes || ""}`,
          },
        },
      ],
    };
  }

  throw new Error(`未找到 MCP Prompt 模板：${promptName}`);
}

/* ==================== JSON-RPC 2.0 单条请求处理器 ==================== */

async function handleSingleJsonRpcMessage(msg, ctx) {
  const { env, user } = ctx;
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return {
      jsonrpc: "2.0",
      id: msg?.id ?? null,
      error: { code: -32600, message: "Invalid JSON-RPC 2.0 Request" },
    };
  }

  const isNotification = msg.id === undefined;
  const method = msg.method.trim();
  const params = msg.params && typeof msg.params === "object" ? msg.params : {};

  // 通知类消息无需响应体
  if (isNotification || method.startsWith("notifications/")) {
    return null;
  }

  try {
    if (method === "initialize") {
      const clientVer = String(params.protocolVersion || "").trim();
      const negotiatedVersion = SUPPORTED_MCP_VERSIONS.has(clientVer) ? clientVer : "2025-06-18";
      const permittedTools = MCP_TOOLS.filter((t) => hasScope(user, t.requiredScope, env));
      const spentToday = user.authMethod === "api_key" ? await getApiKeyTodaySpendUsd(env, user.apiKeyId) : 0;
      const budgetDesc =
        user.dailyBudgetUsd < 0
          ? "无上限"
          : `$${spentToday.toFixed(2)} / $${Number(user.dailyBudgetUsd || 0).toFixed(2)} 今日额度`;

      await recordApiAccessLog(env, {
        user,
        channel: "mcp",
        actionName: "mcp:initialize",
        statusCode: 200,
        summary: `MCP 握手成功 (${negotiatedVersion}, 可用工具 ${permittedTools.length} 个)`,
      });

      return {
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          protocolVersion: negotiatedVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
            prompts: { listChanged: false },
            logging: {},
          },
          serverInfo: {
            name: "wangshu-brand-hub-mcp",
            title: "望舒 (WangShu) 品牌数字资产库与三轨混合影棚 MCP 中枢",
            version: "4.6.0",
          },
          instructions: [
            `已连接望舒 (WangShu) 全云端品牌数字资产与协同制作中枢。`,
            `当前调用身份：${user.displayName || user.username}（成员: ${user.username} · 角色: ${user.role} · 预算: ${budgetDesc}）。`,
            `已授权 Scopes：${(user.scopes || []).join(", ")}。`,
            `推荐工作流：1) 先调 get_brand_bible 或 search_brand_knowledge 对齐望舒 3200K 东方高定标准与 SKU 物理规格；2) 写文案/Prompt 后调 check_brand_compliance 过品牌红线；3) 工作中有新发现或新标准时调 contribute_brand_knowledge 沉淀回团队共享库。`,
          ].join(" "),
        },
      };
    }

    if (method === "ping" || method === "logging/setLevel") {
      return { jsonrpc: "2.0", id: msg.id, result: {} };
    }

    if (method === "tools/list") {
      const visibleTools = MCP_TOOLS.filter((t) => hasScope(user, t.requiredScope, env)).map((t) => ({
        name: t.name,
        title: t.title,
        description: `[权限: ${t.requiredScope}] ${t.description}`,
        inputSchema: t.inputSchema,
        annotations: t.annotations,
      }));
      return { jsonrpc: "2.0", id: msg.id, result: { tools: visibleTools } };
    }

    if (method === "tools/call") {
      const toolName = String(params.name || "").trim();
      const toolDef = MCP_TOOL_MAP.get(toolName);
      if (!toolDef) {
        return {
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32602, message: `未注册的望舒 MCP 工具：${toolName}` },
        };
      }
      if (!hasScope(user, toolDef.requiredScope, env)) {
        await recordApiAccessLog(env, {
          user,
          channel: "mcp",
          actionName: `tool:${toolName}`,
          statusCode: 403,
          summary: `缺少权限 ${toolDef.requiredScope}`,
        });
        return {
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            isError: true,
            content: [
              {
                type: "text",
                text: `权限不足：工具「${toolName}」需要 Scope「${toolDef.requiredScope}」，当前密钥仅具备 [${(user.scopes || []).join(", ")}]。请联系主理人升级密钥角色。`,
              },
            ],
          },
        };
      }

      try {
        const toolOut = await executeMcpTool(toolName, params.arguments || {}, ctx);
        const estCost = Number(toolOut?.estimated_cost_usd || toolOut?.total_estimated_cost_usd || 0);
        await recordApiAccessLog(env, {
          user,
          channel: "mcp",
          actionName: `tool:${toolName}`,
          skuId: String(params.arguments?.sku_id || ""),
          projectId: String(params.arguments?.project_id || ""),
          estimatedCostUsd: estCost,
          statusCode: 200,
          summary: `成功执行 ${toolName}`,
        });

        const textPayload =
          toolName === "get_brand_bible" && toolOut?.format === "markdown" && toolOut?.markdown
            ? toolOut.markdown
            : JSON.stringify(toolOut, null, 2);

        return {
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            isError: false,
            content: [{ type: "text", text: textPayload }],
            structuredContent: typeof toolOut === "object" && toolOut !== null ? toolOut : { value: toolOut },
          },
        };
      } catch (toolErr) {
        await recordApiAccessLog(env, {
          user,
          channel: "mcp",
          actionName: `tool:${toolName}`,
          statusCode: 400,
          summary: `执行失败：${toolErr.message || String(toolErr)}`,
        });
        return {
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            isError: true,
            content: [{ type: "text", text: `工具 ${toolName} 执行报错：${toolErr.message || String(toolErr)}` }],
          },
        };
      }
    }

    if (method === "resources/list") {
      if (!hasScope(user, "brand:read", env)) {
        return { jsonrpc: "2.0", id: msg.id, result: { resources: [] } };
      }
      return { jsonrpc: "2.0", id: msg.id, result: { resources: MCP_STATIC_RESOURCES } };
    }

    if (method === "resources/templates/list") {
      if (!hasScope(user, "brand:read", env)) {
        return { jsonrpc: "2.0", id: msg.id, result: { resourceTemplates: [] } };
      }
      return { jsonrpc: "2.0", id: msg.id, result: { resourceTemplates: MCP_RESOURCE_TEMPLATES } };
    }

    if (method === "resources/read") {
      if (!hasScope(user, "brand:read", env)) {
        throw new Error("读取品牌资源需要 brand:read 权限");
      }
      const contents = await readMcpResource(params.uri, ctx);
      await recordApiAccessLog(env, {
        user,
        channel: "mcp",
        actionName: `resource:${params.uri}`,
        statusCode: 200,
        summary: `读取资源 ${params.uri}`,
      });
      return { jsonrpc: "2.0", id: msg.id, result: { contents } };
    }

    if (method === "prompts/list") {
      return { jsonrpc: "2.0", id: msg.id, result: { prompts: MCP_PROMPTS } };
    }

    if (method === "prompts/get") {
      const promptRes = await buildMcpPromptResult(params.name, params.arguments || {}, ctx);
      return { jsonrpc: "2.0", id: msg.id, result: promptRes };
    }

    return {
      jsonrpc: "2.0",
      id: msg.id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  } catch (err) {
    return {
      jsonrpc: "2.0",
      id: msg.id,
      error: { code: -32603, message: err.message || "Internal MCP execution error" },
    };
  }
}

/**
 * MCP Streamable HTTP 统一入口（绑定于 /api/mcp 与 /mcp）
 */
export async function handleMcpHttpRequest(context, { internalApiCall }) {
  const { request, env } = context;
  const mcpCors = getMcpCorsHeaders(request);

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: mcpCors });
  }

  // 根据 MCP Streamable HTTP 规范：无状态端点不支持独立 GET/DELETE 长连接流时，必须返回 405 Method Not Allowed
  if (request.method === "GET" || request.method === "DELETE") {
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        error: {
          code: -32600,
          message:
            "WangShu Brand Hub MCP uses stateless Streamable HTTP (POST JSON-RPC 2.0). For human-readable endpoint discovery, call GET /api/mcp/info with your Bearer API Key.",
        },
      }),
      {
        status: 405,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          Allow: "POST, OPTIONS",
          ...mcpCors,
        },
      }
    );
  }

  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { Allow: "POST, OPTIONS", ...mcpCors } });
  }

  const user = await verifyAuth(request, env);
  if (!user) {
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32001,
          message:
            "未授权或密钥已吊销：请在请求头携带有效的望舒团队密钥 (Authorization: Bearer ws_live_... 或 X-API-Key: ws_live_...)",
        },
      }),
      {
        status: 401,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "WWW-Authenticate": 'Bearer realm="WangShu Brand Hub MCP"',
          ...mcpCors,
        },
      }
    );
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error: 请求体不是合法的 JSON" },
      }),
      {
        status: 400,
        headers: { "Content-Type": "application/json; charset=utf-8", ...mcpCors },
      }
    );
  }

  const ctx = { env, user, request, internalApiCall };

  if (Array.isArray(payload)) {
    if (payload.length === 0) {
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Empty batch" } }),
        { status: 400, headers: { "Content-Type": "application/json; charset=utf-8", ...mcpCors } }
      );
    }
    const responses = [];
    for (const item of payload) {
      const r = await handleSingleJsonRpcMessage(item, ctx);
      if (r !== null) responses.push(r);
    }
    if (responses.length === 0) {
      return new Response(null, { status: 202, headers: mcpCors });
    }
    return new Response(JSON.stringify(responses), {
      status: 200,
      headers: { "Content-Type": "application/json; charset=utf-8", ...mcpCors },
    });
  }

  const singleResp = await handleSingleJsonRpcMessage(payload, ctx);
  if (singleResp === null) {
    return new Response(null, { status: 202, headers: mcpCors });
  }

  const protoHdr = request.headers.get("MCP-Protocol-Version") || "";
  const extraHdrs = {};
  if (protoHdr && SUPPORTED_MCP_VERSIONS.has(protoHdr)) {
    extraHdrs["MCP-Protocol-Version"] = protoHdr;
  }

  return new Response(JSON.stringify(singleResp), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...mcpCors,
      ...extraHdrs,
    },
  });
}

/**
 * 构建当前调用方的 MCP 自检与权限摘要 (/api/mcp/info)
 */
export async function buildMcpCallerInfo(env, user, origin) {
  const permittedTools = MCP_TOOLS.filter((t) => hasScope(user, t.requiredScope, env)).map((t) => ({
    name: t.name,
    title: t.title,
    required_scope: t.requiredScope,
    read_only: Boolean(t.annotations?.readOnlyHint),
  }));
  const spentToday = user.authMethod === "api_key" ? await getApiKeyTodaySpendUsd(env, user.apiKeyId) : 0;

  return {
    ok: true,
    server: {
      name: "wangshu-brand-hub-mcp",
      version: "4.6.0",
      transport: "Streamable HTTP (JSON-RPC 2.0)",
      mcp_endpoint: `${origin}/api/mcp`,
      mcp_alias_endpoint: `${origin}/mcp`,
      openapi_spec_url: `${origin}/api/openapi.json`,
    },
    caller: {
      username: user.username,
      display_name: user.displayName || user.username,
      role: user.role,
      role_preset: user.rolePreset || "viewer",
      auth_method: user.authMethod || "session",
      key_prefix: user.keyPrefix || "",
      scopes: user.scopes || [],
      allowed_sku_ids: user.allowedSkuIds || [],
      daily_budget_usd: user.dailyBudgetUsd,
      spent_today_usd: spentToday,
    },
    permitted_tools_count: permittedTools.length,
    permitted_tools: permittedTools,
    resources: MCP_STATIC_RESOURCES,
    prompts: MCP_PROMPTS,
    providers_ready_count: getProvidersCatalog(env).filter((p) => p.ready).length,
    roles_reference: ROLE_PRESET_META,
    scopes_reference: ALL_API_SCOPES,
  };
}

/**
 * 构建 OpenAPI 3.1.0 标准 Schema (/api/openapi.json)
 * 供 ChatGPT Custom GPT Actions / Dify / Coze / 飞书机器人直接导入 URL 接入
 */
export function buildOpenApiSpec(origin = "https://wangshu-continuity-studio.pages.dev") {
  return {
    openapi: "3.1.0",
    info: {
      title: "望舒 (WangShu) 品牌数字资产库与三轨混合影棚 OpenAPI",
      version: "4.6.0",
      description:
        "面向团队全员 AI 助手（ChatGPT Custom GPT / Dify / Coze / 自动化脚本）开放的品牌设计标准库、SKU 数字孪生、R2 全域物料检索与三轨视频/平面协同接口。认证方式：Bearer Token (`ws_live_...`)。",
    },
    servers: [{ url: `${origin}/api`, description: "望舒云端生产网关 (Cloudflare Pages Functions)" }],
    security: [{ BearerApiKey: [] }],
    components: {
      securitySchemes: {
        BearerApiKey: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "ws_live_<hex>",
          description: "由主理人在望舒工作台「品牌知识 & MCP」签发的成员专属密钥",
        },
      },
    },
    paths: {
      "/mcp/info": {
        get: {
          operationId: "getCallerIdentityAndCapabilities",
          summary: "查询当前 API Key 的成员身份、权限 Scope、今日剩余预算与可用工具",
          responses: { "200": { description: "身份与能力清单" } },
        },
      },
      "/brand/bible": {
        get: {
          operationId: "getWangshuBrandBible",
          summary: "获取最新活体品牌宪章、色彩红线、官方透明 VI、签约模特与 SKU 物理规格全集",
          parameters: [
            {
              name: "sku_id",
              in: "query",
              required: false,
              schema: { type: "string" },
              description: "可选：按 SKU ID 过滤（如 WS-LIP-001）",
            },
          ],
          responses: { "200": { description: "活体品牌宪章 JSON + Markdown" } },
        },
      },
      "/knowledge": {
        get: {
          operationId: "searchBrandKnowledge",
          summary: "检索团队沉淀的品牌设计标准、产品买点、光影配方、避坑复盘与俄语文案库",
          parameters: [
            {
              name: "category",
              in: "query",
              schema: { type: "string", enum: ["all", ...KNOWLEDGE_CATEGORIES.map((c) => c.id)] },
            },
            { name: "sku_id", in: "query", schema: { type: "string" } },
            { name: "status", in: "query", schema: { type: "string", enum: ["active", "proposed", "all"] } },
            { name: "q", in: "query", schema: { type: "string" }, description: "关键词检索" },
          ],
          responses: { "200": { description: "知识库条目数组" } },
        },
      },
      "/knowledge/upsert": {
        post: {
          operationId: "contributeBrandKnowledge",
          summary: "向共享知识库新增或迭代品牌标准/实战经验（核心红线自动走待审批，实战经验即时共享）",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["category", "title", "content_md"],
                  properties: {
                    id: { type: "string" },
                    category: { type: "string", enum: KNOWLEDGE_CATEGORIES.map((c) => c.id) },
                    sku_id: { type: "string", default: "GLOBAL" },
                    title: { type: "string" },
                    summary: { type: "string" },
                    content_md: { type: "string" },
                    tags: { type: "array", items: { type: "string" } },
                    structured: { type: "object" },
                    change_note: { type: "string" },
                  },
                },
              },
            },
          },
          responses: { "200": { description: "入库或进入待审队列结果" } },
        },
      },
      "/ci/run": {
        post: {
          operationId: "checkBrandCompliance",
          summary: "对文案、脚本或生图 Prompt 执行望舒品牌禁词（含动态禁词）与淘汰模特合规检测",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["text"],
                  properties: {
                    mode: { type: "string", default: "text" },
                    title: { type: "string" },
                    text: { type: "string" },
                    sku_id: { type: "string", default: "WS-LIP-001" },
                  },
                },
              },
            },
          },
          responses: { "200": { description: "CI 检测结果" } },
        },
      },
      "/assets/query": {
        get: {
          operationId: "searchDigitalAssets",
          summary: "检索 R2 全域数字资产台中的图片、视频 Take、实拍底片与透明 VI",
          parameters: [
            { name: "sku_id", in: "query", schema: { type: "string" } },
            { name: "project_id", in: "query", schema: { type: "string" } },
            { name: "media_type", in: "query", schema: { type: "string", enum: ["image", "video", "audio"] } },
            { name: "asset_kind", in: "query", schema: { type: "string" } },
            { name: "review_status", in: "query", schema: { type: "string" } },
            { name: "search", in: "query", schema: { type: "string" } },
            { name: "limit", in: "query", schema: { type: "integer", default: 20 } },
          ],
          responses: { "200": { description: "分页数字资产列表" } },
        },
      },
      "/projects/{projectId}/review-summary": {
        get: {
          operationId: "getProjectWorkspaceSummary",
          summary: "读取指定广告/微电影项目的剧本、分镜、锁定首尾帧、视频 Take 与审片批注",
          parameters: [{ name: "projectId", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "项目审片摘要" } },
        },
      },
      "/storyboards/publish": {
        post: {
          operationId: "publishStoryboard",
          summary: "推送或更新三轨混合视频/平面分镜包（需 projects:write 权限）",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["project_id", "title", "shots"],
                  properties: {
                    project_id: { type: "string" },
                    title: { type: "string" },
                    sku_id: { type: "string", default: "WS-LIP-001" },
                    model_id: { type: "string", enum: ["EU-03", "EU-01", "AS-03"] },
                    campaign_type: { type: "string", enum: ["video", "image"] },
                    script_body: { type: "string" },
                    shots: { type: "array", items: { type: "object" } },
                  },
                },
              },
            },
          },
          responses: { "200": { description: "发布成功" } },
        },
      },
      "/comments": {
        post: {
          operationId: "addVariantReviewComment",
          summary: "为指定候选母板添加审片批注（需 assets:write 权限）",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["variant_id", "body"],
                  properties: {
                    variant_id: { type: "string" },
                    body: { type: "string" },
                  },
                },
              },
            },
          },
          responses: { "200": { description: "批注成功" } },
        },
      },
      "/generate": {
        post: {
          operationId: "submitImageGeneration",
          summary: "提交分镜帧或平面海报生图任务（需 generation:run 权限与每日预算）",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["project_id", "shot_id", "prompt"],
                  properties: {
                    project_id: { type: "string" },
                    shot_id: { type: "string" },
                    frame_role: { type: "string", enum: ["start", "end"] },
                    provider_id: { type: "string", default: "fal:flux-kontext" },
                    prompt: { type: "string" },
                    ref_urls: { type: "array", items: { type: "string" } },
                    count: { type: "integer", default: 1 },
                  },
                },
              },
            },
          },
          responses: { "200": { description: "队列已提交" } },
        },
      },
      "/images/inpaint-sku": {
        post: {
          operationId: "submitSkuInpaintSwap",
          summary: "提交 C 轨真品 SKU 参考换物或缩比倒影精修（默认 GPT Image 2.6 Edit）",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["base_variant_id", "sku_ref_url", "prompt"],
                  properties: {
                    base_variant_id: { type: "string" },
                    sku_ref_url: { type: "string" },
                    provider_id: { type: "string", default: "fal:gpt-image-2.6-edit" },
                    prompt: { type: "string" },
                  },
                },
              },
            },
          },
          responses: { "200": { description: "真品换物队列已提交" } },
        },
      },
      "/video": {
        post: {
          operationId: "submitVideoGeneration",
          summary: "提交多引擎商业视频生成或 B 轨 Aleph 2.0 实拍换景任务（需 generation:run 权限）",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["prompt"],
                  properties: {
                    project_id: { type: "string" },
                    shot_id: { type: "string" },
                    variant_id: { type: "string" },
                    end_variant_id: { type: "string" },
                    source_video_url: { type: "string" },
                    style_ref_url: { type: "string" },
                    provider_id: { type: "string" },
                    duration: { type: "integer", default: 5 },
                    prompt: { type: "string" },
                  },
                },
              },
            },
          },
          responses: { "200": { description: "视频队列已提交" } },
        },
      },
    },
  };
}

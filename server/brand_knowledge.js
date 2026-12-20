/**
 * 望舒 WangShu Creative OS v4.6 — 活体品牌数字知识库、双层防污染治理与团队 AI 密钥/额度管理引擎
 * 纯 Web 标准 ES Modules（零 Node 专属依赖，完全兼容 Cloudflare Pages Functions / Workers）
 */

import {
  ALL_API_SCOPES,
  ROLE_PRESET_META,
  normalizeScopesList,
  generateTeamApiKey,
  isStudioAdmin,
  canAccessSku,
} from "./auth.js";
import {
  FORBIDDEN_WORDS,
  ACTIVE_MODELS,
  ELIMINATED_MODELS,
  EU03_CHIN_GUARD,
  hasUnnegatedTerm,
  evaluateBrandCi,
  findEliminatedModelInUrls,
  inferModelGazeTag,
  inferSkuViewTag,
} from "./guardrails.js";

export const KNOWLEDGE_CATEGORIES = [
  {
    id: "brand_redline",
    label: "品牌红线与合规禁区",
    tier: "core",
    desc: "绝对禁词、禁用视觉元素、功效宣称红线（核心受控，主理人审批生效）",
  },
  {
    id: "vi_standard",
    label: "视觉 VI 与色彩标准",
    tier: "core",
    desc: "标准色值 Hex、字体排版、鎏金字标与朱红印章规范（核心受控，主理人审批生效）",
  },
  {
    id: "sku_physical_spec",
    label: "SKU 物理尺寸与结构",
    tier: "core",
    desc: "包材毫米级几何参数、开合机构、工艺细节与物理锚点（核心受控，主理人审批生效）",
  },
  {
    id: "model_policy",
    label: "签约模特与眼神准则",
    tier: "core",
    desc: "在役模特白名单、锁脸护栏与非直视/直视镜头分流规范（核心受控，主理人审批生效）",
  },
  {
    id: "product_selling_point",
    label: "产品核心买点与话术",
    tier: "operational",
    desc: "消费者痛点、礼赠心智、色号质地卖点与达人种草 Brief（共创即享，带版本回滚）",
  },
  {
    id: "prompt_recipe",
    label: "高定光影与运镜配方",
    tier: "operational",
    desc: "经过实战验证的 3200K 光影、摄影机焦段、运镜与负面禁词模板（共创即享，带版本回滚）",
  },
  {
    id: "pitfall_lesson",
    label: "AI 翻车避坑与质检复盘",
    tier: "operational",
    desc: "安全过滤黑帧规避、换物引擎选型、比例失真修复等实战复盘（共创即享，带版本回滚）",
  },
  {
    id: "market_copy_ru",
    label: "俄语与中亚市场文案规范",
    tier: "operational",
    desc: "RU/CIS 电影字幕语感、本地化表达、节庆礼赠禁忌与排版（共创即享，带版本回滚）",
  },
  {
    id: "shoot_sop",
    label: "三轨混合制作与实拍 SOP",
    tier: "operational",
    desc: "A/B/C 选轨指南、手机真品底片采集 SOP 与混剪颗粒统一经验（共创即享，带版本回滚）",
  },
];

const CATEGORY_MAP = new Map(KNOWLEDGE_CATEGORIES.map((c) => [c.id, c]));

export const STATIC_BRAND_VI_FALLBACK = [
  {
    key: "01_wangshu_wordmark_gold",
    title: "WANGSHU 英文鎏金主字标（横版衬线）",
    usage: "视频片尾定版主标、海报横版主 Logo、管身英文标准字",
    r2_url:
      "https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/brand/vi/20261214_223757_01_wangshu_wordmark_gold_transparent.png",
  },
  {
    key: "02_wangshu_seal_gold_single",
    title: "「望舒」单框鎏金印章（竖版）",
    usage: "与 WS-LIP-001 管身一致，适合浅色/暖瓷背景与高定片尾落款",
    r2_url:
      "https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/brand/vi/20261214_223758_02_wangshu_seal_gold_single_transparent.png",
  },
  {
    key: "03_wangshu_seal_gold_double",
    title: "「望舒」双框鎏金印章（竖版）",
    usage: "更具仪式感的双线边框版，适合礼盒/品牌大片角落印记",
    r2_url:
      "https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/brand/vi/20261214_223757_03_wangshu_seal_gold_double_transparent.png",
  },
  {
    key: "04_wangshu_seal_red_single",
    title: "「望舒」单框朱红印章（阳文·细框）",
    usage: "极简现代东方点睛红印，适合纯白/暖象牙瓷大片角标",
    r2_url:
      "https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/brand/vi/20261214_223758_04_wangshu_seal_red_single_transparent.png",
  },
  {
    key: "06_wangshu_seal_red_inverse",
    title: "「望舒」朱红底白字印章（阴文·印泥质感）",
    usage: "高辨识度满底红印，适合纯白极简背景强聚焦点睛",
    r2_url:
      "https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/brand/vi/20261214_223759_06_wangshu_seal_red_inverse_transparent.png",
  },
];

function safeJson(raw, fallback = {}) {
  if (!raw) return fallback;
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return fallback;
  }
}

function normalizeTags(rawTags) {
  let list = [];
  if (Array.isArray(rawTags)) list = rawTags;
  else if (typeof rawTags === "string" && rawTags.trim()) {
    const t = rawTags.trim();
    if (t.startsWith("[")) {
      const p = safeJson(t, []);
      if (Array.isArray(p)) list = p;
    } else {
      list = t.split(/[,，;；\s]+/);
    }
  }
  return Array.from(
    new Set(
      list
        .map((x) => String(x || "").trim().slice(0, 32))
        .filter(Boolean)
    )
  ).slice(0, 12);
}

export function resolveGovernanceTier(category) {
  const hit = CATEGORY_MAP.get(String(category || "").trim());
  return hit ? hit.tier : "operational";
}

export function formatKnowledgeRow(row) {
  if (!row) return null;
  const catMeta = CATEGORY_MAP.get(row.category) || {
    id: row.category,
    label: row.category,
    tier: row.governance_tier || "operational",
  };
  const pendingProposal = row.pending_proposal_json ? safeJson(row.pending_proposal_json, null) : null;
  return {
    ...row,
    category_label: catMeta.label,
    governance_tier: row.governance_tier || catMeta.tier,
    structured: safeJson(row.structured_json, {}),
    tags: safeJson(row.tags_json, []),
    has_pending_proposal: Boolean(pendingProposal && typeof pendingProposal === "object" && pendingProposal.content_md),
    pending_proposal: pendingProposal,
  };
}

/**
 * 查询活体品牌知识库
 */
export async function listBrandKnowledge(
  env,
  {
    category = "",
    skuId = "",
    status = "",
    governanceTier = "",
    q = "",
    pendingOnly = false,
    includeArchived = false,
    limit = 100,
    user = null,
  } = {}
) {
  if (!env?.DB) return [];
  const clauses = [];
  const binds = [];

  if (category && category !== "all") {
    clauses.push("category = ?");
    binds.push(String(category).trim());
  }
  if (governanceTier && governanceTier !== "all") {
    clauses.push("governance_tier = ?");
    binds.push(String(governanceTier).trim());
  }
  if (skuId && skuId !== "ALL" && skuId !== "all") {
    // 指定具体 SKU 时，默认同时返回 GLOBAL 通用规范 + 该 SKU 专属规范
    if (skuId === "GLOBAL") {
      clauses.push("sku_id = 'GLOBAL'");
    } else {
      clauses.push("(sku_id = 'GLOBAL' OR sku_id = ?)");
      binds.push(String(skuId).trim());
    }
  }
  if (pendingOnly) {
    clauses.push("(status = 'proposed' OR COALESCE(pending_proposal_json, '') != '')");
  } else if (status && status !== "all") {
    clauses.push("status = ?");
    binds.push(String(status).trim());
  } else if (!includeArchived) {
    clauses.push("status != 'archived'");
  }

  const kw = String(q || "").trim();
  if (kw) {
    const like = `%${kw}%`;
    clauses.push("(title LIKE ? OR summary LIKE ? OR content_md LIKE ? OR tags_json LIKE ?)");
    binds.push(like, like, like, like);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const cap = Math.max(1, Math.min(200, Number(limit) || 100));
  const sql = `SELECT * FROM brand_knowledge ${whereSql} ORDER BY is_pinned DESC, updated_at DESC LIMIT ${cap}`;

  try {
    const res = await env.DB.prepare(sql)
      .bind(...binds)
      .all();
    const rows = (res.results || []).map(formatKnowledgeRow);
    if (user && Array.isArray(user.allowedSkuIds) && user.allowedSkuIds.length > 0) {
      return rows.filter((r) => canAccessSku(user, r.sku_id));
    }
    return rows;
  } catch {
    return [];
  }
}

export async function getBrandKnowledgeById(env, id) {
  if (!env?.DB || !id) return null;
  const row = await env.DB.prepare("SELECT * FROM brand_knowledge WHERE id = ?")
    .bind(String(id).trim())
    .first()
    .catch(() => null);
  return formatKnowledgeRow(row);
}

export async function getBrandKnowledgeRevisions(env, knowledgeId) {
  if (!env?.DB || !knowledgeId) return [];
  const res = await env.DB.prepare(
    "SELECT * FROM brand_knowledge_revisions WHERE knowledge_id = ? ORDER BY version DESC, created_at DESC LIMIT 50"
  )
    .bind(String(knowledgeId).trim())
    .all()
    .catch(() => ({ results: [] }));
  return (res.results || []).map((r) => ({
    ...r,
    structured: safeJson(r.structured_json, {}),
    tags: safeJson(r.tags_json, []),
  }));
}

/**
 * 新增或更新品牌知识条目（自动执行双层治理 + 不可变修订快照）
 */
export async function upsertBrandKnowledge(env, user, payload = {}) {
  if (!env?.DB) throw new Error("当前环境未绑定 D1 数据库");

  const rawCategory = String(payload.category || "pitfall_lesson").trim();
  const catMeta = CATEGORY_MAP.get(rawCategory);
  if (!catMeta) {
    throw new Error(
      `不支持的知识分类「${rawCategory}」，可选值：${KNOWLEDGE_CATEGORIES.map((c) => c.id).join(", ")}`
    );
  }

  const title = String(payload.title || "").trim();
  const summary = String(payload.summary || "").trim();
  const contentMd = String(payload.content_md ?? payload.content ?? "").trim();
  const skuId = String(payload.sku_id || "GLOBAL").trim() || "GLOBAL";
  const changeNote = String(payload.change_note || "").trim();

  if (!title || title.length < 3) {
    throw new Error("知识条目标题至少需要 3 个字符");
  }
  if (!contentMd || contentMd.length < 10) {
    throw new Error("知识条目正文 (content_md) 至少需要 10 个字符");
  }
  if (!canAccessSku(user, skuId)) {
    throw new Error(`当前密钥无权写入 SKU「${skuId}」的知识条目`);
  }

  let structuredObj = {};
  if (payload.structured_json && typeof payload.structured_json === "string") {
    structuredObj = safeJson(payload.structured_json, {});
  } else if (payload.structured && typeof payload.structured === "object" && !Array.isArray(payload.structured)) {
    structuredObj = payload.structured;
  } else if (
    payload.structured_json &&
    typeof payload.structured_json === "object" &&
    !Array.isArray(payload.structured_json)
  ) {
    structuredObj = payload.structured_json;
  }

  // 检查关联参考 URL 是否混入淘汰模特
  const refUrls = Array.isArray(structuredObj.reference_r2_urls) ? structuredObj.reference_r2_urls : [];
  const elimHits = findEliminatedModelInUrls([contentMd, ...refUrls]);
  if (elimHits.length > 0 && rawCategory !== "brand_redline" && rawCategory !== "model_policy") {
    throw new Error(`内容包含已淘汰禁用模特编号 (${elimHits.join(", ")})，已被望舒品牌护栏拦截`);
  }

  // 非红线/避坑文档仍需遵守品牌禁词红线（避免把违规话术当成标准卖点沉淀入库）
  if (rawCategory !== "brand_redline" && rawCategory !== "pitfall_lesson") {
    const ciIssues = evaluateBrandCi(title, `${summary}\n${contentMd}`, false);
    if (ciIssues.length > 0) {
      throw new Error(`提交内容触发望舒品牌红线拦截：${ciIssues.join("；")}`);
    }
  }

  const tags = normalizeTags(payload.tags ?? payload.tags_json);
  const structuredJsonStr = JSON.stringify(structuredObj);
  const tagsJsonStr = JSON.stringify(tags);
  const tier = catMeta.tier;
  const isAdmin = isStudioAdmin(user, env);
  const editor = user?.authMethod === "api_key" ? `ai-mcp:${user.username}` : user?.username || "chris";
  const now = new Date().toISOString();

  const existingId = String(payload.id || "").trim();
  const existing = existingId
    ? await env.DB.prepare("SELECT * FROM brand_knowledge WHERE id = ?").bind(existingId).first()
    : null;

  // Case A: 更新已有条目
  if (existing) {
    const targetTier = existing.governance_tier || resolveGovernanceTier(existing.category);
    const isPinned =
      isAdmin && payload.is_pinned !== undefined ? (payload.is_pinned ? 1 : 0) : Number(existing.is_pinned || 0);

    // 若为 core 受控标准且当前调用方非主理人，且线上当前已是 active：写入 pending_proposal_json 待审，绝不直接覆盖现行红线！
    if (targetTier === "core" && !isAdmin && existing.status === "active") {
      const proposalObj = {
        category: rawCategory,
        sku_id: skuId,
        title,
        summary,
        content_md: contentMd,
        structured_json: structuredJsonStr,
        tags_json: tagsJsonStr,
        proposed_by: editor,
        proposed_at: now,
        change_note: changeNote || "团队 AI 提交核心标准修订提案",
      };
      await env.DB.prepare(
        "UPDATE brand_knowledge SET pending_proposal_json = ?, updated_at = ? WHERE id = ?"
      )
        .bind(JSON.stringify(proposalObj), now, existing.id)
        .run();

      await env.DB.prepare(
        `INSERT INTO brand_knowledge_revisions (
           id, knowledge_id, version, action, title, summary, content_md, structured_json, tags_json, status_after, editor, change_note, created_at
         ) VALUES (?, ?, ?, 'propose', ?, ?, ?, ?, ?, 'proposed', ?, ?, ?)`
      )
        .bind(
          `bkr_${crypto.randomUUID().slice(0, 12)}`,
          existing.id,
          Number(existing.version || 1),
          title,
          summary,
          contentMd,
          structuredJsonStr,
          tagsJsonStr,
          editor,
          proposalObj.change_note,
          now
        )
        .run();

      const updated = await getBrandKnowledgeById(env, existing.id);
      return {
        mode: "pending_proposal",
        requires_approval: true,
        message: "核心品牌标准修订已存入「待主理人审批」队列，审批通过前现行线上标准保持稳定不受影响",
        item: updated,
      };
    }

    // 否则（operational 实战经验层，或主理人直接修订，或尚未转正的 proposed 草稿继续修改）
    const nextVersion = Number(existing.version || 1) + 1;
    const nextStatus = targetTier === "core" && !isAdmin ? "proposed" : "active";
    const approvedBy = isAdmin && targetTier === "core" ? user?.username || "chris" : existing.approved_by || "";

    await env.DB.prepare(
      `UPDATE brand_knowledge
       SET category = ?, governance_tier = ?, sku_id = ?, title = ?, summary = ?, content_md = ?,
           structured_json = ?, tags_json = ?, status = ?, pending_proposal_json = '',
           version = ?, is_pinned = ?, updated_by = ?, approved_by = ?, updated_at = ?
       WHERE id = ?`
    )
      .bind(
        rawCategory,
        targetTier,
        skuId,
        title,
        summary,
        contentMd,
        structuredJsonStr,
        tagsJsonStr,
        nextStatus,
        nextVersion,
        isPinned,
        editor,
        approvedBy,
        now,
        existing.id
      )
      .run();

    await env.DB.prepare(
      `INSERT INTO brand_knowledge_revisions (
         id, knowledge_id, version, action, title, summary, content_md, structured_json, tags_json, status_after, editor, change_note, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        `bkr_${crypto.randomUUID().slice(0, 12)}`,
        existing.id,
        nextVersion,
        nextStatus === "proposed" ? "propose" : "update",
        title,
        summary,
        contentMd,
        structuredJsonStr,
        tagsJsonStr,
        nextStatus,
        editor,
        changeNote || (nextStatus === "proposed" ? "更新待审核心标准草稿" : "更新共享知识条目"),
        now
      )
      .run();

    const updated = await getBrandKnowledgeById(env, existing.id);
    return {
      mode: nextStatus === "proposed" ? "proposed_new" : "published",
      requires_approval: nextStatus === "proposed",
      message:
        nextStatus === "proposed"
          ? "核心标准草稿已更新，等待主理人审批生效"
          : `知识条目已升级至 v${nextVersion} 并全团队实时生效`,
      item: updated,
    };
  }

  // Case B: 新建知识条目
  const newId =
    existingId && /^[a-zA-Z0-9_-]{4,48}$/.test(existingId)
      ? existingId
      : `bk_${rawCategory.slice(0, 8)}_${crypto.randomUUID().slice(0, 8)}`;
  const initialStatus = tier === "core" && !isAdmin ? "proposed" : "active";
  const approvedBy = isAdmin && tier === "core" ? user?.username || "chris" : "";
  const isPinned = isAdmin && payload.is_pinned ? 1 : 0;

  await env.DB.prepare(
    `INSERT INTO brand_knowledge (
       id, category, governance_tier, sku_id, title, summary, content_md, structured_json, tags_json,
       status, pending_proposal_json, version, is_pinned, created_by, updated_by, approved_by, review_note, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 1, ?, ?, ?, ?, '', ?, ?)`
  )
    .bind(
      newId,
      rawCategory,
      tier,
      skuId,
      title,
      summary,
      contentMd,
      structuredJsonStr,
      tagsJsonStr,
      initialStatus,
      isPinned,
      editor,
      editor,
      approvedBy,
      now,
      now
    )
    .run();

  await env.DB.prepare(
    `INSERT INTO brand_knowledge_revisions (
       id, knowledge_id, version, action, title, summary, content_md, structured_json, tags_json, status_after, editor, change_note, created_at
     ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      `bkr_${crypto.randomUUID().slice(0, 12)}`,
      newId,
      initialStatus === "proposed" ? "propose" : "create",
      title,
      summary,
      contentMd,
      structuredJsonStr,
      tagsJsonStr,
      initialStatus,
      editor,
      changeNote || (initialStatus === "proposed" ? "新建核心标准提案（待主理人审批）" : "新建团队共享知识"),
      now
    )
    .run();

  const created = await getBrandKnowledgeById(env, newId);
  return {
    mode: initialStatus === "proposed" ? "proposed_new" : "published",
    requires_approval: initialStatus === "proposed",
    message:
      initialStatus === "proposed"
        ? "核心品牌标准已提交至「待主理人审批」队列，主理人确认后将对全团队 AI 生效"
        : "实战知识已成功沉淀入库，全团队成员 AI 即刻可检索复用",
    item: created,
  };
}

/**
 * 主理人审批核心标准提案（approve / reject）
 */
export async function reviewBrandKnowledgeProposal(env, user, { id, decision, review_note = "" } = {}) {
  if (!isStudioAdmin(user, env)) {
    throw new Error("仅主理人 (admin:manage) 有权审批核心品牌设计标准");
  }
  const row = await env.DB.prepare("SELECT * FROM brand_knowledge WHERE id = ?")
    .bind(String(id || "").trim())
    .first();
  if (!row) throw new Error(`未找到知识条目：${id}`);

  const act = String(decision || "").trim().toLowerCase();
  if (act !== "approve" && act !== "reject") {
    throw new Error("decision 参数仅支持 'approve' 或 'reject'");
  }

  const now = new Date().toISOString();
  const reviewer = user?.username || "chris";
  const cleanNote = String(review_note || "").trim();
  const pending = row.pending_proposal_json ? safeJson(row.pending_proposal_json, null) : null;

  if (act === "approve") {
    if (pending && pending.content_md) {
      const nextVer = Number(row.version || 1) + 1;
      const nextCat = CATEGORY_MAP.has(pending.category) ? pending.category : row.category;
      const nextTier = resolveGovernanceTier(nextCat);
      await env.DB.prepare(
        `UPDATE brand_knowledge
         SET category = ?, governance_tier = ?, sku_id = ?, title = ?, summary = ?, content_md = ?,
             structured_json = ?, tags_json = ?, status = 'active', pending_proposal_json = '',
             version = ?, updated_by = ?, approved_by = ?, review_note = ?, updated_at = ?
         WHERE id = ?`
      )
        .bind(
          nextCat,
          nextTier,
          pending.sku_id || row.sku_id || "GLOBAL",
          pending.title || row.title,
          pending.summary ?? row.summary ?? "",
          pending.content_md,
          pending.structured_json || row.structured_json || "{}",
          pending.tags_json || row.tags_json || "[]",
          nextVer,
          pending.proposed_by || reviewer,
          reviewer,
          cleanNote || "主理人已批准修订生效",
          now,
          row.id
        )
        .run();

      await env.DB.prepare(
        `INSERT INTO brand_knowledge_revisions (
           id, knowledge_id, version, action, title, summary, content_md, structured_json, tags_json, status_after, editor, change_note, created_at
         ) VALUES (?, ?, ?, 'approve', ?, ?, ?, ?, ?, 'active', ?, ?, ?)`
      )
        .bind(
          `bkr_${crypto.randomUUID().slice(0, 12)}`,
          row.id,
          nextVer,
          pending.title || row.title,
          pending.summary ?? row.summary ?? "",
          pending.content_md,
          pending.structured_json || row.structured_json || "{}",
          pending.tags_json || row.tags_json || "[]",
          reviewer,
          cleanNote || `批准 ${pending.proposed_by || "成员"} 的修订提案转正`,
          now
        )
        .run();
    } else {
      const nextVer = Number(row.version || 1);
      await env.DB.prepare(
        `UPDATE brand_knowledge
         SET status = 'active', pending_proposal_json = '', approved_by = ?, review_note = ?, updated_at = ?
         WHERE id = ?`
      )
        .bind(reviewer, cleanNote || "主理人已批准新标准转正生效", now, row.id)
        .run();

      await env.DB.prepare(
        `INSERT INTO brand_knowledge_revisions (
           id, knowledge_id, version, action, title, summary, content_md, structured_json, tags_json, status_after, editor, change_note, created_at
         ) VALUES (?, ?, ?, 'approve', ?, ?, ?, ?, ?, 'active', ?, ?, ?)`
      )
        .bind(
          `bkr_${crypto.randomUUID().slice(0, 12)}`,
          row.id,
          nextVer,
          row.title,
          row.summary || "",
          row.content_md,
          row.structured_json || "{}",
          row.tags_json || "[]",
          reviewer,
          cleanNote || "批准核心标准全员生效",
          now
        )
        .run();
    }
  } else {
    // reject
    if (pending && pending.content_md) {
      await env.DB.prepare(
        "UPDATE brand_knowledge SET pending_proposal_json = '', review_note = ?, updated_at = ? WHERE id = ?"
      )
        .bind(cleanNote || "修订提案已驳回，保留原线上标准", now, row.id)
        .run();

      await env.DB.prepare(
        `INSERT INTO brand_knowledge_revisions (
           id, knowledge_id, version, action, title, summary, content_md, structured_json, tags_json, status_after, editor, change_note, created_at
         ) VALUES (?, ?, ?, 'reject', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          `bkr_${crypto.randomUUID().slice(0, 12)}`,
          row.id,
          Number(row.version || 1),
          pending.title || row.title,
          pending.summary || "",
          pending.content_md,
          pending.structured_json || "{}",
          pending.tags_json || "[]",
          row.status,
          reviewer,
          cleanNote || "驳回修订提案",
          now
        )
        .run();
    } else {
      await env.DB.prepare(
        "UPDATE brand_knowledge SET status = 'rejected', review_note = ?, updated_at = ? WHERE id = ?"
      )
        .bind(cleanNote || "提案未获主理人通过", now, row.id)
        .run();

      await env.DB.prepare(
        `INSERT INTO brand_knowledge_revisions (
           id, knowledge_id, version, action, title, summary, content_md, structured_json, tags_json, status_after, editor, change_note, created_at
         ) VALUES (?, ?, ?, 'reject', ?, ?, ?, ?, ?, 'rejected', ?, ?, ?)`
      )
        .bind(
          `bkr_${crypto.randomUUID().slice(0, 12)}`,
          row.id,
          Number(row.version || 1),
          row.title,
          row.summary || "",
          row.content_md,
          row.structured_json || "{}",
          row.tags_json || "[]",
          reviewer,
          cleanNote || "驳回新建标准提案",
          now
        )
        .run();
    }
  }

  return getBrandKnowledgeById(env, row.id);
}

/**
 * 将任意知识条目一键回滚到指定历史版本
 */
export async function rollbackBrandKnowledge(env, user, { id, target_version, change_note = "" } = {}) {
  const row = await env.DB.prepare("SELECT * FROM brand_knowledge WHERE id = ?")
    .bind(String(id || "").trim())
    .first();
  if (!row) throw new Error(`未找到知识条目：${id}`);

  const isAdmin = isStudioAdmin(user, env);
  const callerTag = user?.authMethod === "api_key" ? `ai-mcp:${user.username}` : user?.username || "";
  if (!isAdmin && (row.governance_tier === "core" || row.created_by !== callerTag)) {
    throw new Error("核心标准回滚或回滚他人创建的条目需主理人 (admin:manage) 权限");
  }

  const ver = Number(target_version);
  if (!Number.isInteger(ver) || ver < 1) {
    throw new Error("请提供有效的目标版本号 (target_version >= 1)");
  }

  const targetRev = await env.DB.prepare(
    "SELECT * FROM brand_knowledge_revisions WHERE knowledge_id = ? AND version = ? ORDER BY created_at DESC LIMIT 1"
  )
    .bind(row.id, ver)
    .first();
  if (!targetRev) {
    throw new Error(`未找到版本 v${ver} 的历史快照`);
  }

  const nextVer = Number(row.version || 1) + 1;
  const now = new Date().toISOString();
  const editor = callerTag || "chris";

  await env.DB.prepare(
    `UPDATE brand_knowledge
     SET title = ?, summary = ?, content_md = ?, structured_json = ?, tags_json = ?,
         status = 'active', pending_proposal_json = '', version = ?, updated_by = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(
      targetRev.title,
      targetRev.summary || "",
      targetRev.content_md,
      targetRev.structured_json || "{}",
      targetRev.tags_json || "[]",
      nextVer,
      editor,
      now,
      row.id
    )
    .run();

  await env.DB.prepare(
    `INSERT INTO brand_knowledge_revisions (
       id, knowledge_id, version, action, title, summary, content_md, structured_json, tags_json, status_after, editor, change_note, created_at
     ) VALUES (?, ?, ?, 'rollback', ?, ?, ?, ?, ?, 'active', ?, ?, ?)`
  )
    .bind(
      `bkr_${crypto.randomUUID().slice(0, 12)}`,
      row.id,
      nextVer,
      targetRev.title,
      targetRev.summary || "",
      targetRev.content_md,
      targetRev.structured_json || "{}",
      targetRev.tags_json || "[]",
      editor,
      change_note || `回滚恢复至历史版本 v${ver}`,
      now
    )
    .run();

  return getBrandKnowledgeById(env, row.id);
}

/**
 * 归档（软删除）知识条目
 */
export async function archiveBrandKnowledge(env, user, { id, reason = "" } = {}) {
  const row = await env.DB.prepare("SELECT * FROM brand_knowledge WHERE id = ?")
    .bind(String(id || "").trim())
    .first();
  if (!row) throw new Error(`未找到知识条目：${id}`);

  const isAdmin = isStudioAdmin(user, env);
  const callerTag = user?.authMethod === "api_key" ? `ai-mcp:${user.username}` : user?.username || "";
  if (!isAdmin && (row.governance_tier === "core" || row.created_by !== callerTag)) {
    throw new Error("归档核心标准或他人条目需要主理人 (admin:manage) 权限");
  }

  const now = new Date().toISOString();
  const nextVer = Number(row.version || 1) + 1;
  await env.DB.prepare(
    "UPDATE brand_knowledge SET status = 'archived', pending_proposal_json = '', version = ?, updated_by = ?, updated_at = ? WHERE id = ?"
  )
    .bind(nextVer, callerTag || "chris", now, row.id)
    .run();

  await env.DB.prepare(
    `INSERT INTO brand_knowledge_revisions (
       id, knowledge_id, version, action, title, summary, content_md, structured_json, tags_json, status_after, editor, change_note, created_at
     ) VALUES (?, ?, ?, 'archive', ?, ?, ?, ?, ?, 'archived', ?, ?, ?)`
  )
    .bind(
      `bkr_${crypto.randomUUID().slice(0, 12)}`,
      row.id,
      nextVer,
      row.title,
      row.summary || "",
      row.content_md,
      row.structured_json || "{}",
      row.tags_json || "[]",
      callerTag || "chris",
      reason || "手动归档下线",
      now
    )
    .run();

  return { ok: true, id: row.id, status: "archived" };
}

/**
 * 动态读取已生效 (status='active') 的品牌扩展禁词与 Prompt 注入规则
 */
export async function loadDynamicBrandRules(env, skuId = "GLOBAL") {
  const out = {
    extraForbiddenWords: [],
    promptInjections: [],
    activeCoreEntries: [],
  };
  if (!env?.DB) return out;
  try {
    const targetSku = String(skuId || "GLOBAL").trim() || "GLOBAL";
    const res = await env.DB.prepare(
      `SELECT id, category, sku_id, title, summary, content_md, structured_json
       FROM brand_knowledge
       WHERE status = 'active' AND governance_tier = 'core' AND (sku_id = 'GLOBAL' OR sku_id = ?)
       ORDER BY is_pinned DESC, updated_at DESC`
    )
      .bind(targetSku)
      .all();

    for (const row of res.results || []) {
      const st = safeJson(row.structured_json, {});
      out.activeCoreEntries.push({
        id: row.id,
        category: row.category,
        sku_id: row.sku_id,
        title: row.title,
        summary: row.summary || "",
      });
      if (Array.isArray(st.extra_forbidden_words)) {
        for (const w of st.extra_forbidden_words) {
          const clean = String(w || "").trim();
          if (clean && !FORBIDDEN_WORDS.includes(clean) && !out.extraForbiddenWords.includes(clean)) {
            out.extraForbiddenWords.push(clean);
          }
        }
      }
      if (typeof st.prompt_injection === "string" && st.prompt_injection.trim()) {
        out.promptInjections.push(st.prompt_injection.trim());
      }
    }
  } catch {}
  return out;
}

/**
 * 结合基线 guardrails + 活体知识库动态红线的品牌合规 CI 检查
 */
export async function evaluateDynamicBrandCi(
  env,
  { title = "", text = "", skuId = "GLOBAL", checkLength = false } = {}
) {
  const issues = evaluateBrandCi(title, text, checkLength);
  const dyn = await loadDynamicBrandRules(env, skuId);
  const combined = `${title || ""}\n${text || ""}`;
  for (const extraWord of dyn.extraForbiddenWords) {
    if (hasUnnegatedTerm(combined, extraWord)) {
      issues.push(`命中知识库动态品牌禁词「${extraWord}」`);
    }
  }
  return {
    passed: issues.length === 0,
    issues,
    all_forbidden_words: [...FORBIDDEN_WORDS, ...dyn.extraForbiddenWords],
    active_models: ACTIVE_MODELS,
    eliminated_models: ELIMINATED_MODELS,
  };
}

/**
 * 编译全量「望舒活体品牌宪章与数字资产总览包」（供 MCP Resources / get_brand_bible / OpenAPI 直接读取）
 */
export async function compileBrandBibleBundle(env, { skuId = "", user = null } = {}) {
  const [skusRes, skuAssetsRes, modelsRes, presetsRes, knowledgeItems, dynRules] = await Promise.all([
    env?.DB
      ? env.DB.prepare("SELECT * FROM skus ORDER BY updated_at DESC")
          .all()
          .then((r) => r.results || [])
          .catch(() => [])
      : Promise.resolve([]),
    env?.DB
      ? env.DB.prepare("SELECT * FROM sku_assets ORDER BY sort_order ASC, created_at ASC")
          .all()
          .then((r) => r.results || [])
          .catch(() => [])
      : Promise.resolve([]),
    env?.DB
      ? env.DB.prepare("SELECT * FROM signed_models ORDER BY code ASC")
          .all()
          .then((r) => r.results || [])
          .catch(() => [])
      : Promise.resolve([]),
    env?.DB
      ? env.DB.prepare("SELECT * FROM prompt_presets ORDER BY category ASC, created_at ASC")
          .all()
          .then((r) => r.results || [])
          .catch(() => [])
      : Promise.resolve([]),
    listBrandKnowledge(env, { skuId: skuId || "ALL", status: "active", limit: 120, user }),
    loadDynamicBrandRules(env, skuId || "GLOBAL"),
  ]);

  const filteredSkus = skusRes
    .filter((s) => !skuId || skuId === "ALL" || s.id === skuId)
    .filter((s) => !user || canAccessSku(user, s.id))
    .map((s) => {
      const assets = skuAssetsRes
        .filter((a) => a.sku_id === s.id)
        .map((a) => ({
          id: a.id,
          role: a.asset_role,
          view_tag: a.view_tag || inferSkuViewTag(a),
          title: a.title,
          usage_note: a.usage_note || "",
          r2_url: a.r2_url,
        }));
      return {
        id: s.id,
        code: s.code,
        name_zh: s.name_zh,
        name_ru: s.name_ru || "",
        category: s.category || "",
        hero_shade: s.hero_shade || "",
        shades: safeJson(s.shades_json, []),
        specs: safeJson(s.specs_json, {}),
        prompt_anchor: s.prompt_anchor || "",
        selling_points: s.selling_points || "",
        cover_r2_url: s.cover_r2_url || "",
        status: s.status || "在售主力",
        reference_assets: assets,
      };
    });

  const dbViAssets = skuAssetsRes
    .filter((a) => a.sku_id === "GLOBAL_VI" || a.asset_role === "brand_vi")
    .map((a) => ({
      key: a.sub_key || a.id,
      title: a.title,
      usage: a.usage_note || "",
      r2_url: a.r2_url,
    }));
  const viAssets = dbViAssets.length > 0 ? dbViAssets : STATIC_BRAND_VI_FALLBACK;

  const signedModels = modelsRes
    .filter((m) => ACTIVE_MODELS.includes(String(m.code || "").toUpperCase()))
    .map((m) => {
      const angles = safeJson(m.angles_json, {});
      const explicitGaze = safeJson(m.gaze_tags_json, {});
      const angleList = Object.entries(angles).map(([angleKey, url]) => ({
        angle_key: angleKey,
        gaze_tag: explicitGaze[angleKey] || inferModelGazeTag(angleKey, url),
        r2_url: url,
      }));
      return {
        code: m.code,
        name: m.name,
        archetype: m.archetype || "",
        skin_note: m.skin_note || "",
        continuity_lock:
          String(m.code).toUpperCase() === "EU-03"
            ? EU03_CHIN_GUARD
            : m.continuity_note || "",
        cover_r2_url: m.cover_r2_url || "",
        angles: angleList,
      };
    });

  const allForbidden = [...FORBIDDEN_WORDS, ...dynRules.extraForbiddenWords];

  const mdLines = [
    "# 望舒 (WangShu) 活体品牌数字资产与设计宪章 (Live Brand Hub v4.6)",
    "",
    "## 1. 品牌视觉色板与核心红线",
    "- **品牌定位**：面向俄罗斯与中亚市场的中高档现代东方奢侈彩妆（3200K 暖洞石电影影调）。",
    "- **官方色彩体系**：暖黑底 `#151210` / `#1A1613` · 暖象牙瓷白 `#F4EBDE` · 香槟亮金 `#DEBA76` · 经典缎光正红 `#9E1B24`。",
    `- **绝对禁词（共 ${allForbidden.length} 项）**：${allForbidden.map((w) => `\`${w}\``).join("、")}（同一分句明确否定语境自动豁免）。`,
    `- **在役签约数字模特**：${ACTIVE_MODELS.map((c) => `\`${c}\``).join(" / ")}（严禁使用已淘汰模特 ${ELIMINATED_MODELS.map((c) => `\`${c}\``).join(" / ")}）。`,
    `- **EU-03 Mila 硬性锁脸约束**：\`${EU03_CHIN_GUARD}\``,
    "",
    `## 2. 在售/筹备 SKU 数字孪生档案 (${filteredSkus.length})`,
    ...filteredSkus.map(
      (s) =>
        `### ${s.code} · ${s.name_zh} (${s.name_ru})\n- **主打色号**：${s.hero_shade}\n- **物理规格**：\`${JSON.stringify(s.specs)}\`\n- **标准英文物理锚点**：\`${s.prompt_anchor}\`\n- **核心卖点**：${s.selling_points}\n- **已归档参考图**：${s.reference_assets.length} 张（含棚拍正视 packshot 与手持生活比例 lifestyle）`
    ),
    "",
    `## 3. 团队持续沉淀的品牌标准与实战经验 (${knowledgeItems.length} 条已生效)`,
    ...knowledgeItems.map(
      (k) =>
        `### [${k.category_label} · ${k.sku_id} · v${k.version}] ${k.title}\n${k.summary ? `> ${k.summary}\n\n` : ""}${k.content_md}`
    ),
  ];

  return {
    generated_at: new Date().toISOString(),
    brand: {
      name: "WangShu (望舒)",
      positioning: "面向俄罗斯与中亚市场的中高档现代东方奢侈彩妆",
      palette: {
        warm_black: "#151210",
        surface_dark: "#1A1613",
        ivory_porcelain: "#F4EBDE",
        champagne_gold: "#DEBA76",
        classic_red: "#9E1B24",
      },
      forbidden_words: allForbidden,
      active_models: ACTIVE_MODELS,
      eliminated_models: ELIMINATED_MODELS,
      eu03_chin_guard: EU03_CHIN_GUARD,
    },
    vi_assets: viAssets,
    skus: filteredSkus,
    signed_models: signedModels,
    prompt_presets: presetsRes,
    knowledge_entries: knowledgeItems,
    markdown: mdLines.join("\n\n"),
  };
}

/* ==================== 团队 API Key 管理与单日美元预算风控 ==================== */

export async function getApiKeyTodaySpendUsd(env, keyId) {
  if (!env?.DB || !keyId) return 0;
  const todayPrefix = new Date().toISOString().slice(0, 10);
  try {
    const row = await env.DB.prepare(
      "SELECT COALESCE(SUM(estimated_cost_usd), 0) AS c FROM jobs WHERE api_key_id = ? AND created_at >= ?"
    )
      .bind(String(keyId), todayPrefix)
      .first();
    return Number(Number(row?.c || 0).toFixed(4));
  } catch {
    return 0;
  }
}

export async function checkApiKeyDailyBudget(env, user, nextEstimatedUsd = 0) {
  if (!user || user.authMethod !== "api_key") {
    return { allowed: true, spentTodayUsd: 0, limitUsd: -1 };
  }
  const limitUsd = Number(user.dailyBudgetUsd ?? 0);
  const addUsd = Math.max(0, Number(nextEstimatedUsd || 0));

  if (limitUsd < 0) {
    const spent = await getApiKeyTodaySpendUsd(env, user.apiKeyId);
    return { allowed: true, spentTodayUsd: spent, limitUsd: -1 };
  }
  if (limitUsd === 0) {
    return {
      allowed: false,
      spentTodayUsd: 0,
      limitUsd: 0,
      error: `当前 API Key (${user.keyPrefix}) 的每日生成预算为 $0.00，禁止调用付费 AI 生图/生视频引擎。如需开通请联系主理人调整额度。`,
    };
  }
  const spent = await getApiKeyTodaySpendUsd(env, user.apiKeyId);
  if (spent + addUsd > limitUsd + 0.0001) {
    return {
      allowed: false,
      spentTodayUsd: spent,
      limitUsd,
      error: `当前 API Key (${user.keyPrefix}) 今日已消耗 $${spent.toFixed(2)}，本次预估 $${addUsd.toFixed(2)} 将超出每日限额 $${limitUsd.toFixed(2)}，请联系主理人提额或明日再试。`,
    };
  }
  return { allowed: true, spentTodayUsd: spent, limitUsd };
}

export async function recordApiAccessLog(
  env,
  {
    user,
    channel = "mcp",
    actionName = "",
    skuId = "",
    projectId = "",
    estimatedCostUsd = 0,
    statusCode = 200,
    summary = "",
  } = {}
) {
  if (!env?.DB || !user) return;
  const keyId = user.apiKeyId || (user.authMethod === "static_ai_token" ? "ai-static" : `session:${user.username}`);
  const memberName = user.username || "unknown";
  const now = new Date().toISOString();
  try {
    const stmts = [
      env.DB.prepare(
        `INSERT INTO api_access_logs (
           id, key_id, member_name, channel, action_name, target_sku_id, target_project_id, estimated_cost_usd, status_code, summary, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        `alog_${crypto.randomUUID().slice(0, 12)}`,
        keyId,
        memberName,
        channel,
        String(actionName || "").slice(0, 120),
        String(skuId || ""),
        String(projectId || ""),
        Number(estimatedCostUsd || 0),
        Number(statusCode || 200),
        String(summary || "").slice(0, 400),
        now
      ),
    ];
    if (user.authMethod === "api_key" && user.apiKeyId) {
      stmts.push(
        env.DB.prepare(
          "UPDATE api_keys SET last_used_at = ?, usage_count = COALESCE(usage_count, 0) + 1 WHERE id = ?"
        ).bind(now, user.apiKeyId)
      );
    }
    if (typeof env.DB.batch === "function") {
      await env.DB.batch(stmts);
    } else {
      for (const s of stmts) await s.run();
    }
  } catch {}
}

export async function listTeamApiKeys(env, { includeLogs = true } = {}) {
  if (!env?.DB) {
    return { keys: [], recent_logs: [], role_presets: ROLE_PRESET_META, scopes_catalog: ALL_API_SCOPES };
  }
  const todayPrefix = new Date().toISOString().slice(0, 10);
  const [keysRes, spendRes, logsRes] = await Promise.all([
    env.DB.prepare(
      `SELECT id, name, member_name, client_type, role_preset, scopes_json, key_prefix,
              allowed_sku_ids_json, daily_budget_usd, status, expires_at, last_used_at,
              usage_count, notes, created_by, created_at, revoked_at
       FROM api_keys ORDER BY status ASC, created_at DESC`
    )
      .all()
      .then((r) => r.results || [])
      .catch(() => []),
    env.DB.prepare(
      `SELECT api_key_id, COALESCE(SUM(estimated_cost_usd), 0) AS spent
       FROM jobs
       WHERE COALESCE(api_key_id, '') != '' AND created_at >= ?
       GROUP BY api_key_id`
    )
      .bind(todayPrefix)
      .all()
      .then((r) => r.results || [])
      .catch(() => []),
    includeLogs
      ? env.DB.prepare("SELECT * FROM api_access_logs ORDER BY created_at DESC LIMIT 80")
          .all()
          .then((r) => r.results || [])
          .catch(() => [])
      : Promise.resolve([]),
  ]);

  const spendMap = new Map((spendRes || []).map((r) => [r.api_key_id, Number(Number(r.spent || 0).toFixed(4))]));

  const keys = keysRes.map((k) => ({
    ...k,
    scopes: safeJson(k.scopes_json, []),
    allowed_sku_ids: safeJson(k.allowed_sku_ids_json, []),
    spent_today_usd: spendMap.get(k.id) || 0,
  }));

  return {
    keys,
    recent_logs: logsRes,
    role_presets: ROLE_PRESET_META,
    scopes_catalog: ALL_API_SCOPES,
  };
}

export async function createTeamApiKey(env, adminUser, payload = {}) {
  if (!isStudioAdmin(adminUser, env)) {
    throw new Error("仅主理人 (admin:manage) 有权签发团队成员 AI 接入密钥");
  }
  if (!env?.DB) throw new Error("当前环境未绑定 D1 数据库");

  const name = String(payload.name || "").trim();
  const memberName = String(payload.member_name || "")
    .trim()
    .replace(/[^a-zA-Z0-9_\u4e00-\u9fa5.-]/g, "_");
  const clientType = String(payload.client_type || "cursor").trim().toLowerCase();
  const rolePreset = ROLE_PRESET_META[payload.role_preset] ? payload.role_preset : "viewer";

  if (!name || !memberName) {
    throw new Error("请填写密钥用途名称 (name) 与团队成员标识 (member_name)");
  }

  const scopes = normalizeScopesList(payload.scopes, rolePreset);
  const presetDefaultBudget = ROLE_PRESET_META[rolePreset].defaultBudgetUsd;
  const dailyBudgetUsd =
    payload.daily_budget_usd !== undefined && payload.daily_budget_usd !== ""
      ? Number(payload.daily_budget_usd)
      : presetDefaultBudget;
  if (!Number.isFinite(dailyBudgetUsd) || (dailyBudgetUsd < 0 && dailyBudgetUsd !== -1)) {
    throw new Error("每日预算限额 (daily_budget_usd) 必须为 >= 0 的数字（或 -1 表示不限额）");
  }

  let allowedSkuIds = [];
  if (Array.isArray(payload.allowed_sku_ids)) {
    allowedSkuIds = payload.allowed_sku_ids.map((s) => String(s || "").trim()).filter(Boolean);
  } else if (typeof payload.allowed_sku_ids === "string" && payload.allowed_sku_ids.trim()) {
    allowedSkuIds = payload.allowed_sku_ids
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  let expiresAt = "";
  if (payload.expires_in_days && Number(payload.expires_in_days) > 0) {
    expiresAt = new Date(Date.now() + Number(payload.expires_in_days) * 86400 * 1000).toISOString();
  } else if (payload.expires_at && String(payload.expires_at).trim()) {
    const ms = Date.parse(String(payload.expires_at).trim());
    if (!Number.isFinite(ms)) throw new Error("无效的过期时间格式 (expires_at)");
    expiresAt = new Date(ms).toISOString();
  }

  const { rawKey, keyPrefix, keyHash } = await generateTeamApiKey();
  const id = `key_${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  const notes = String(payload.notes || "").trim();

  await env.DB.prepare(
    `INSERT INTO api_keys (
       id, name, member_name, client_type, role_preset, scopes_json, key_prefix, key_hash,
       allowed_sku_ids_json, daily_budget_usd, status, expires_at, last_used_at, usage_count,
       notes, created_by, created_at, revoked_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, '', 0, ?, ?, ?, '')`
  )
    .bind(
      id,
      name,
      memberName,
      clientType,
      rolePreset,
      JSON.stringify(scopes),
      keyPrefix,
      keyHash,
      JSON.stringify(allowedSkuIds),
      dailyBudgetUsd,
      expiresAt,
      notes,
      adminUser.username || "chris",
      now
    )
    .run();

  return {
    id,
    api_key: rawKey, // 仅在创建瞬间返回一次明文，服务端仅存 SHA-256
    key_prefix: keyPrefix,
    name,
    member_name: memberName,
    client_type: clientType,
    role_preset: rolePreset,
    scopes,
    allowed_sku_ids: allowedSkuIds,
    daily_budget_usd: dailyBudgetUsd,
    expires_at: expiresAt,
    status: "active",
    created_at: now,
  };
}

export async function updateTeamApiKey(env, adminUser, keyId, patch = {}) {
  if (!isStudioAdmin(adminUser, env)) {
    throw new Error("仅主理人 (admin:manage) 有权修改团队密钥权限");
  }
  const existing = await env.DB.prepare("SELECT * FROM api_keys WHERE id = ?")
    .bind(String(keyId || "").trim())
    .first();
  if (!existing) throw new Error(`未找到 API Key：${keyId}`);

  const rolePreset =
    patch.role_preset && ROLE_PRESET_META[patch.role_preset] ? patch.role_preset : existing.role_preset;
  const scopes =
    patch.scopes !== undefined
      ? normalizeScopesList(patch.scopes, rolePreset)
      : safeJson(existing.scopes_json, ROLE_PRESET_META[rolePreset]?.scopes || []);
  const dailyBudgetUsd =
    patch.daily_budget_usd !== undefined ? Number(patch.daily_budget_usd) : Number(existing.daily_budget_usd || 0);
  const name = patch.name !== undefined ? String(patch.name).trim() || existing.name : existing.name;
  const notes = patch.notes !== undefined ? String(patch.notes).trim() : existing.notes || "";
  const allowedSkus =
    patch.allowed_sku_ids !== undefined
      ? Array.isArray(patch.allowed_sku_ids)
        ? patch.allowed_sku_ids.map((s) => String(s || "").trim()).filter(Boolean)
        : String(patch.allowed_sku_ids || "")
            .split(/[,，\s]+/)
            .map((s) => s.trim())
            .filter(Boolean)
      : safeJson(existing.allowed_sku_ids_json, []);

  await env.DB.prepare(
    `UPDATE api_keys
     SET name = ?, role_preset = ?, scopes_json = ?, allowed_sku_ids_json = ?, daily_budget_usd = ?, notes = ?
     WHERE id = ?`
  )
    .bind(
      name,
      rolePreset,
      JSON.stringify(scopes),
      JSON.stringify(allowedSkus),
      dailyBudgetUsd,
      notes,
      existing.id
    )
    .run();

  return {
    id: existing.id,
    name,
    member_name: existing.member_name,
    key_prefix: existing.key_prefix,
    role_preset: rolePreset,
    scopes,
    allowed_sku_ids: allowedSkus,
    daily_budget_usd: dailyBudgetUsd,
    status: existing.status,
    notes,
  };
}

export async function revokeTeamApiKey(env, adminUser, keyId) {
  if (!isStudioAdmin(adminUser, env)) {
    throw new Error("仅主理人 (admin:manage) 有权吊销团队密钥");
  }
  const id = String(keyId || "").trim();
  const now = new Date().toISOString();
  const res = await env.DB.prepare("UPDATE api_keys SET status = 'revoked', revoked_at = ? WHERE id = ?")
    .bind(now, id)
    .run();
  if (Number(res?.meta?.changes || 0) === 0) {
    throw new Error(`未找到待吊销的 API Key：${id}`);
  }
  return { ok: true, id, status: "revoked", revoked_at: now };
}

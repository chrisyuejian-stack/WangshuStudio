/**
 * 望舒 WangShu Creative OS v4.6 — 工作区 6：活体品牌数字知识库 & 团队 AI (MCP / OpenAPI) 权限接入中枢
 *
 * 三大分区：
 *  1. 活体品牌标准与知识库（双层防污染治理：core 核心红线主理人审批生效 + operational 实战经验共创即享 + 版本历史一键回滚）
 *  2. 团队成员 AI 密钥与一键接入配置（四级角色预设 + 8 项细粒度 Scope + 单日美元预算上限 + Cursor/Claude/ChatGPT/Dify 零代码配置生成）
 *  3. MCP 在线 JSON-RPC 联调沙盒 & 团队 AI 调用审计流
 */

import {
  state,
  escHtml,
  formatUsd,
  apiCall,
  showToast,
  refreshWorkspace,
  saveLocalDemoStore,
  openStudioConfirm,
} from "../state.js";

const DEFAULT_CATEGORIES = [
  { id: "brand_redline", label: "品牌红线与禁区", tier: "core" },
  { id: "vi_standard", label: "视觉 VI 与色彩", tier: "core" },
  { id: "sku_physical_spec", label: "SKU 物理尺寸结构", tier: "core" },
  { id: "model_policy", label: "签约模特与眼神", tier: "core" },
  { id: "product_selling_point", label: "产品买点与话术", tier: "operational" },
  { id: "prompt_recipe", label: "3200K 光影配方", tier: "operational" },
  { id: "pitfall_lesson", label: "AI 翻车避坑复盘", tier: "operational" },
  { id: "market_copy_ru", label: "俄语/中亚文案规范", tier: "operational" },
  { id: "shoot_sop", label: "三轨制作与实拍 SOP", tier: "operational" },
];

const DEFAULT_SCOPES = [
  { id: "brand:read", label: "品牌与产品知识读取", desc: "读品牌宪章、红线、VI、SKU 规格、模特与知识库" },
  { id: "assets:read", label: "数字资产库检索", desc: "检索 R2 全域图片/视频/实拍底片与 Notion 镜像库" },
  { id: "projects:read", label: "企划与审片读取", desc: "读取平面/视频项目、分镜表、母板与审片进度" },
  { id: "knowledge:write", label: "品牌知识与预设共创", desc: "沉淀实战经验与配方（核心红线修改自动转入待审）" },
  { id: "assets:write", label: "资产整理与审片批注", desc: "资产打标签、改筛选状态、标眼神/视角与写审片批注" },
  { id: "projects:write", label: "剧本与分镜编排", desc: "创建企划、发布三轨分镜包（受主理人人工锁保护）" },
  { id: "generation:run", label: "付费 AI 生图/生视频", desc: "调用生图/换物/视频引擎（严格受单日美元预算限制）" },
  { id: "admin:manage", label: "主理人治理与密钥管理", desc: "签发/吊销密钥、审批核心品牌标准与新建 SKU 主档案" },
];

const DEFAULT_ROLE_PRESETS = {
  viewer: {
    id: "viewer",
    label: "只读检索员 (Viewer)",
    defaultBudgetUsd: 0,
    scopes: ["brand:read", "assets:read", "projects:read"],
    desc: "适合文案/运营/外部协作 AI：可查全套品牌规范、SKU 规格与 R2 物料，不可改动数据或产生费用。",
  },
  contributor: {
    id: "contributor",
    label: "知识与物料共创 (Contributor)",
    defaultBudgetUsd: 0,
    scopes: ["brand:read", "assets:read", "projects:read", "knowledge:write", "assets:write"],
    desc: "适合设计师/策划/俄语运营 AI：可沉淀实战经验、提议新标准、整理资产标签与写审片批注，零生成花销。",
  },
  producer: {
    id: "producer",
    label: "AI 制作编导 (Producer)",
    defaultBudgetUsd: 10,
    scopes: [
      "brand:read",
      "assets:read",
      "projects:read",
      "knowledge:write",
      "assets:write",
      "projects:write",
      "generation:run",
    ],
    desc: "适合核心编导/视觉设计师 AI：可发布分镜、调用生图/换物/生视频引擎，受单日额度与人工锁双重保护。",
  },
  admin: {
    id: "admin",
    label: "主理人全权 (Admin)",
    defaultBudgetUsd: 50,
    scopes: DEFAULT_SCOPES.map((s) => s.id),
    desc: "主理人专属全权：可审批定版核心品牌红线、维护 SKU 主档案并管理团队密钥。",
  },
};

function isCurrentUserAdmin() {
  if (!state.user) return false;
  if (state.user.isAdmin) return true;
  const u = String(state.user.username || "").toLowerCase();
  const r = String(state.user.role || "");
  return u === "chris" || u === "admin" || /(主理人|管理员|创始人|总监|admin|owner)/i.test(r);
}

function getHubState() {
  if (!state.mcpHub) {
    state.mcpHub = {
      subTab: "knowledge", // knowledge | keys | playground
      catFilter: "all",
      statusFilter: "all", // all | active | proposed
      search: "",
      clientGuideTab: "cursor", // cursor | claude_code | claude_desktop | chatgpt | curl
      keysLoaded: false,
      keysLoading: false,
      keys: [],
      accessLogs: [],
      lastMintedSecret: null, // { api_key, name, member_name, role_preset }
      playgroundTool: "get_brand_bible",
      playgroundArgsText: JSON.stringify({ sku_id: "WS-LIP-001", format: "markdown" }, null, 2),
      playgroundTestKey: "",
      playgroundOutput: "",
      playgroundLoading: false,
    };
  }
  return state.mcpHub;
}

function buildClientSnippet(clientTab, origin, rawKeyPlaceholder = "ws_live_替换为签发的成员专属密钥") {
  const mcpUrl = `${origin}/api/mcp`;
  const openApiUrl = `${origin}/api/openapi.json`;

  if (clientTab === "cursor") {
    return `// 保存到 ~/.cursor/mcp.json 或项目 .cursor/mcp.json（零本地代码、零 GitHub 权限）
{
  "mcpServers": {
    "wangshu-brand-hub": {
      "url": "${mcpUrl}",
      "headers": {
        "Authorization": "Bearer ${rawKeyPlaceholder}"
      }
    }
  }
}`;
  }

  if (clientTab === "claude_code") {
    return `# 在终端一键执行即可接入 Claude Code（无需克隆代码仓库）：
claude mcp add --transport http --scope user wangshu-brand-hub "${mcpUrl}" \\
  --header "Authorization: Bearer ${rawKeyPlaceholder}"`;
  }

  if (clientTab === "claude_desktop") {
    return `// 方式 A：支持 Streamable HTTP URL 的客户端（Windsurf / Cherry Studio / Antigravity / 新版 Claude Connector）
// URL 填：${mcpUrl}
// Header 填：Authorization: Bearer ${rawKeyPlaceholder}

// 方式 B：旧版仅支持本地 command 的 Claude Desktop (claude_desktop_config.json)：
{
  "mcpServers": {
    "wangshu-brand-hub": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "${mcpUrl}",
        "--header",
        "Authorization: Bearer ${rawKeyPlaceholder}"
      ]
    }
  }
}`;
  }

  if (clientTab === "chatgpt") {
    return `# ChatGPT Custom GPT (Actions) / Dify 自定义工具 / Coze 插件一键导入步骤：
1. Schema 导入 URL（点击 Import from URL）：
   ${openApiUrl}

2. Authentication 认证方式选择：
   Authentication Type: API Key
   Auth Type: Bearer
   API Key: ${rawKeyPlaceholder}

3. 推荐写入 GPT / Agent System Prompt 的工作指令：
   "开始任何望舒品牌策划、文案、平面或视频分镜前，先调用 getWangshuBrandBible 读取最新活体品牌标准与 SKU 物理规格；输出文案或 Prompt 前调用 checkBrandCompliance 校验红线；工作结束后将新总结的经验调用 contributeBrandKnowledge 沉淀回团队资产库。"`;
  }

  return `# 1. 验证密钥身份、已授权 Scope 与今日剩余额度：
curl -sS "${origin}/api/mcp/info" \\
  -H "Authorization: Bearer ${rawKeyPlaceholder}" | jq .

# 2. 直接通过 MCP JSON-RPC 2.0 读取望舒活体品牌宪章：
curl -sS -X POST "${mcpUrl}" \\
  -H "Authorization: Bearer ${rawKeyPlaceholder}" \\
  -H "Content-Type: application/json" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_brand_bible","arguments":{"sku_id":"WS-LIP-001"}}}'`;
}

async function copyTextSafe(text, okMsg = "已复制到剪贴板") {
  try {
    await navigator.clipboard.writeText(text);
    showToast(okMsg, "success");
  } catch {
    showToast("浏览器限制自动复制，请手动全选复制文本框内容", "info");
  }
}

export async function loadTeamKeysAndLogs(force = false) {
  const hs = getHubState();
  if (hs.keysLoading || (hs.keysLoaded && !force)) return;
  if (!state.cloudMode) {
    hs.keysLoaded = true;
    if (!hs.keys || hs.keys.length === 0) {
      hs.keys = [
        {
          id: "key_demo_designer",
          name: "视觉设计师小林 · Cursor",
          member_name: "lin_design",
          client_type: "cursor",
          role_preset: "producer",
          scopes: DEFAULT_ROLE_PRESETS.producer.scopes,
          key_prefix: "ws_live_9a4d...7e12",
          allowed_sku_ids: [],
          daily_budget_usd: 10,
          spent_today_usd: 0.24,
          usage_count: 18,
          last_used_at: new Date().toISOString(),
          status: "active",
          created_by: "chris",
          created_at: "2026-12-20T01:00:00Z",
        },
        {
          id: "key_demo_ru_copy",
          name: "俄语本地化运营 Anna · Claude",
          member_name: "anna_ru",
          client_type: "claude",
          role_preset: "contributor",
          scopes: DEFAULT_ROLE_PRESETS.contributor.scopes,
          key_prefix: "ws_live_3c8b...2f09",
          allowed_sku_ids: ["WS-LIP-001"],
          daily_budget_usd: 0,
          spent_today_usd: 0,
          usage_count: 31,
          last_used_at: new Date().toISOString(),
          status: "active",
          created_by: "chris",
          created_at: "2026-12-20T01:10:00Z",
        },
      ];
    }
    return;
  }

  hs.keysLoading = true;
  try {
    const res = await apiCall("/keys");
    hs.keys = res.keys || [];
    hs.accessLogs = res.recent_logs || [];
    hs.keysLoaded = true;
  } catch (err) {
    showToast(err.message || "读取密钥列表失败", "error");
  } finally {
    hs.keysLoading = false;
  }
}

export function renderMcpHub() {
  const host = document.getElementById("viewMcpHub");
  if (!host) return;

  const hs = getHubState();
  const isAdmin = isCurrentUserAdmin();
  const origin = window.location.origin;
  const categories = state.knowledgeCategories?.length ? state.knowledgeCategories : DEFAULT_CATEGORIES;
  const catMap = new Map(categories.map((c) => [c.id, c]));

  const allKnowledge = Array.isArray(state.brandKnowledge) ? state.brandKnowledge : [];
  const pendingItems = allKnowledge.filter((k) => k.status === "proposed" || k.has_pending_proposal);

  const filteredKnowledge = allKnowledge.filter((k) => {
    if (state.activeSkuId !== "ALL" && k.sku_id !== "GLOBAL" && k.sku_id !== state.activeSkuId) {
      return false;
    }
    if (hs.catFilter !== "all" && k.category !== hs.catFilter) return false;
    if (hs.statusFilter === "proposed") {
      if (k.status !== "proposed" && !k.has_pending_proposal) return false;
    } else if (hs.statusFilter === "active") {
      if (k.status !== "active") return false;
    }
    if (hs.search.trim()) {
      const kw = hs.search.trim().toLowerCase();
      const hay = `${k.title || ""} ${k.summary || ""} ${k.content_md || ""} ${(k.tags || []).join(" ")}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });

  if ((hs.subTab === "keys" || hs.subTab === "playground") && !hs.keysLoaded && !hs.keysLoading) {
    loadTeamKeysAndLogs().then(() => renderMcpHub());
  }

  host.innerHTML = `
    <div class="stack-lg">
      <!-- 顶部总览横幅 -->
      <div class="ws-panel stack-md">
        <div class="flex-row justify-between flex-wrap" style="gap:12px;">
          <div>
            <div class="flex-row flex-wrap" style="gap:8px;">
              <span class="ws-badge ws-badge-gold">BRAND HUB &amp; MCP v4.6</span>
              <span class="ws-badge ws-badge-ok">● Streamable HTTP + OpenAPI 3.1 就绪</span>
              ${
                pendingItems.length > 0
                  ? `<span class="ws-badge ws-badge-warn">待主理人审批提案 ${pendingItems.length} 条</span>`
                  : ""
              }
            </div>
            <h2 style="font-size:20px;margin-top:6px;">望舒活体品牌数字资产库 &amp; 团队全员 AI 接入中枢</h2>
            <p class="text-xs text-muted" style="margin-top:3px;">
              团队成员无需访问 GitHub 或下载代码库，仅凭分权密钥即可将各自的 Cursor / Claude / ChatGPT / Dify 接入望舒数据库协同创作，并在工作中持续沉淀品牌标准、产品卖点与避坑经验。
            </p>
          </div>
          <div class="flex-row flex-wrap" style="gap:8px;">
            <button type="button" class="ws-btn ws-btn-sm ${hs.subTab === "knowledge" ? "ws-btn-gold" : "ws-btn-surface"}" data-hub-tab="knowledge">
              ① 品牌标准与知识库 (${allKnowledge.filter((k) => k.status === "active").length})
            </button>
            <button type="button" class="ws-btn ws-btn-sm ${hs.subTab === "keys" ? "ws-btn-gold" : "ws-btn-surface"}" data-hub-tab="keys">
              ② 团队 AI 密钥与接入配置 ${hs.keys.length ? `(${hs.keys.filter((k) => k.status === "active").length})` : ""}
            </button>
            <button type="button" class="ws-btn ws-btn-sm ${hs.subTab === "playground" ? "ws-btn-gold" : "ws-btn-surface"}" data-hub-tab="playground">
              ③ MCP 在线联调 &amp; 审计流
            </button>
          </div>
        </div>
      </div>

      ${hs.subTab === "knowledge" ? renderKnowledgeSubView({ hs, isAdmin, categories, catMap, pendingItems, filteredKnowledge }) : ""}
      ${hs.subTab === "keys" ? renderKeysSubView({ hs, isAdmin, origin }) : ""}
      ${hs.subTab === "playground" ? renderPlaygroundSubView({ hs, origin }) : ""}
    </div>
  `;

  bindMcpHubEvents(host);
}

function renderKnowledgeSubView({ hs, isAdmin, categories, catMap, pendingItems, filteredKnowledge }) {
  return `
    <div class="stack-md">
      ${
        pendingItems.length > 0
          ? `
        <div class="ws-panel stack-sm" style="border-color:rgba(222,186,118,0.55);background:linear-gradient(135deg,rgba(222,186,118,0.1),rgba(26,22,19,0.96));">
          <div class="flex-row justify-between flex-wrap" style="gap:8px;">
            <div class="flex-row flex-wrap" style="gap:8px;">
              <span class="ws-badge ws-badge-warn">🛡 核心标准防污染待审队列 (${pendingItems.length})</span>
              <span class="text-xs text-ivory">团队 AI 提交了涉及「品牌红线 / VI 规范 / SKU 物理尺寸 / 模特策略」的提案，批准前不会覆盖现行线上标准。</span>
            </div>
            <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" id="hubFilterPendingBtn">
              ${hs.statusFilter === "proposed" ? "显示全部标准" : "仅看待审提案"}
            </button>
          </div>
          <div class="stack-sm">
            ${pendingItems
              .map((p) => {
                const prop = p.has_pending_proposal ? p.pending_proposal : p;
                const proposer = prop?.proposed_by || p.updated_by || p.created_by || "team-ai";
                return `
                  <div class="ws-panel-subtle flex-row justify-between flex-wrap" style="gap:10px;padding:10px 12px;">
                    <div style="flex:1;min-width:240px;">
                      <div class="flex-row flex-wrap" style="gap:6px;">
                        <span class="ws-badge ws-badge-gold">${escHtml(catMap.get(p.category)?.label || p.category)}</span>
                        <span class="ws-badge">${escHtml(p.sku_id || "GLOBAL")}</span>
                        <strong class="text-xs text-ivory">${escHtml(prop?.title || p.title)}</strong>
                        <span class="text-xxs text-muted">${p.has_pending_proposal ? `对现行 v${p.version} 发起修订` : "新建核心标准提案"} · 提交者: ${escHtml(proposer)}</span>
                      </div>
                      <div class="text-xxs text-muted" style="margin-top:4px;">${escHtml(prop?.change_note || prop?.summary || "")}</div>
                    </div>
                    <div class="flex-row" style="gap:6px;">
                      <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" data-inspect-proposal="${escHtml(p.id)}">查看对比详情</button>
                      ${
                        isAdmin
                          ? `
                        <button type="button" class="ws-btn ws-btn-sm ws-btn-gold" data-approve-knowledge="${escHtml(p.id)}">✓ 批准生效</button>
                        <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" style="color:var(--ws-rose);" data-reject-knowledge="${escHtml(p.id)}">✕ 驳回</button>
                      `
                          : `<span class="text-xxs text-muted">等待主理人审批</span>`
                      }
                    </div>
                  </div>
                `;
              })
              .join("")}
          </div>
        </div>`
          : ""
      }

      <!-- 检索与新建工具栏 -->
      <div class="ws-panel stack-md">
        <div class="flex-row justify-between flex-wrap" style="gap:10px;">
          <div class="flex-row flex-wrap" style="gap:8px;flex:1;">
            <input id="hubKnowledgeSearch" type="search" class="ws-input" style="max-width:280px;" value="${escHtml(hs.search)}" placeholder="搜索色值、物理尺寸、俄语文案、避坑词..." />
            <select id="hubKnowledgeStatusSelect" class="ws-select" style="width:auto;">
              <option value="all" ${hs.statusFilter === "all" ? "selected" : ""}>全部状态</option>
              <option value="active" ${hs.statusFilter === "active" ? "selected" : ""}>仅已生效 (Active)</option>
              <option value="proposed" ${hs.statusFilter === "proposed" ? "selected" : ""}>待主理人审批 (Proposed)</option>
            </select>
          </div>
          <div class="flex-row" style="gap:8px;">
            <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" id="hubPreviewBibleBtn">📖 预览完整编译品牌宪章</button>
            <button type="button" class="ws-btn ws-btn-sm ws-btn-gold" id="hubNewKnowledgeBtn">+ 沉淀新品牌标准 / 实战经验</button>
          </div>
        </div>

        <!-- 分类胶囊导航 -->
        <div class="flex-row flex-wrap" style="gap:6px;">
          <button type="button" class="ws-btn ws-btn-sm ${hs.catFilter === "all" ? "ws-btn-gold" : "ws-btn-ghost"}" data-hub-cat="all">全部 (${(state.brandKnowledge || []).length})</button>
          ${categories
            .map((c) => {
              const cnt = (state.brandKnowledge || []).filter((k) => k.category === c.id).length;
              const icon = c.tier === "core" ? "🛡" : "✦";
              return `<button type="button" class="ws-btn ws-btn-sm ${hs.catFilter === c.id ? "ws-btn-gold" : "ws-btn-surface"}" data-hub-cat="${escHtml(c.id)}">${icon} ${escHtml(c.label)} (${cnt})</button>`;
            })
            .join("")}
        </div>

        <!-- 知识卡片双列网格 -->
        ${
          filteredKnowledge.length === 0
            ? `<div class="ws-panel-subtle text-xs text-muted" style="text-align:center;padding:32px;">当前筛选条件下暂无品牌知识条目，可点击右上角「+ 沉淀新品牌标准 / 实战经验」或让团队 AI 调用 <code class="text-gold">contribute_brand_knowledge</code> 自动写入。</div>`
            : `<div class="ws-grid-2">
                ${filteredKnowledge
                  .map((item) => {
                    const isCore = item.governance_tier === "core";
                    const stBadge =
                      item.status === "active"
                        ? `<span class="ws-badge ws-badge-ok">● 已生效 v${item.version || 1}</span>`
                        : item.status === "proposed"
                          ? `<span class="ws-badge ws-badge-warn">⏳ 待审批 v${item.version || 1}</span>`
                          : `<span class="ws-badge ws-badge-err">${escHtml(item.status)}</span>`;
                    return `
                      <article class="ws-panel-subtle stack-sm" style="display:flex;flex-direction:column;justify-content:space-between;">
                        <div class="stack-sm">
                          <div class="flex-row justify-between flex-wrap" style="gap:6px;">
                            <div class="flex-row flex-wrap" style="gap:6px;">
                              <span class="ws-badge ${isCore ? "ws-badge-gold" : ""}">${isCore ? "🛡 核心标准" : "✦ 实战共创"} · ${escHtml(catMap.get(item.category)?.label || item.category)}</span>
                              <span class="ws-badge">${escHtml(item.sku_id || "GLOBAL")}</span>
                              ${item.is_pinned ? `<span class="ws-badge ws-badge-crimson">置顶基线</span>` : ""}
                            </div>
                            <div class="flex-row" style="gap:4px;">
                              ${item.has_pending_proposal ? `<span class="ws-badge ws-badge-warn">含待审修订</span>` : ""}
                              ${stBadge}
                            </div>
                          </div>

                          <h3 style="font-size:15px;line-height:1.4;" class="text-ivory">${escHtml(item.title)}</h3>
                          ${item.summary ? `<p class="text-xs text-gold" style="opacity:0.92;">${escHtml(item.summary)}</p>` : ""}

                          <div class="ws-knowledge-md mono text-xxs text-ivory" style="background:rgba(15,12,10,0.65);border:1px solid var(--ws-border);border-radius:8px;padding:10px 12px;max-height:190px;overflow-y:auto;white-space:pre-wrap;line-height:1.55;">${escHtml(item.content_md)}</div>

                          ${
                            Array.isArray(item.tags) && item.tags.length > 0
                              ? `<div class="flex-row flex-wrap" style="gap:4px;">
                                  ${item.tags.map((t) => `<span class="ws-badge" style="font-size:10.5px;">#${escHtml(t)}</span>`).join("")}
                                </div>`
                              : ""
                          }
                        </div>

                        <div class="flex-row justify-between flex-wrap text-xxs text-muted" style="border-top:1px solid var(--ws-border);padding-top:8px;margin-top:6px;gap:6px;">
                          <span>维护者: <strong class="text-ivory">${escHtml(item.updated_by || item.created_by || "chris")}</strong> · ${escHtml((item.updated_at || "").slice(0, 16).replace("T", " "))}</span>
                          <div class="flex-row" style="gap:6px;">
                            <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-edit-knowledge="${escHtml(item.id)}">${isCore && !isAdmin ? "提议修订" : "编辑"}</button>
                            <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-history-knowledge="${escHtml(item.id)}">历史/回滚</button>
                            ${
                              isAdmin
                                ? `<button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" style="color:var(--ws-rose);" data-archive-knowledge="${escHtml(item.id)}">归档</button>`
                                : ""
                            }
                          </div>
                        </div>
                      </article>
                    `;
                  })
                  .join("")}
              </div>`
        }
      </div>
    </div>
  `;
}

function renderKeysSubView({ hs, isAdmin, origin }) {
  const snippetKey = hs.lastMintedSecret?.api_key || "ws_live_替换为下方签发的成员专属密钥";
  const snippetText = buildClientSnippet(hs.clientGuideTab, origin, snippetKey);

  return `
    <div class="stack-md">
      ${
        hs.lastMintedSecret
          ? `
        <div class="ws-panel stack-sm" style="border-color:rgba(147,230,190,0.65);background:linear-gradient(135deg,rgba(35,88,62,0.28),rgba(21,18,16,0.96));">
          <div class="flex-row justify-between flex-wrap" style="gap:8px;">
            <div>
              <span class="ws-badge ws-badge-ok">✓ 新密钥已签发（仅此一次显示明文，服务端仅存 SHA-256 哈希）</span>
              <h3 style="font-size:16px;margin-top:6px;" class="text-gold">${escHtml(hs.lastMintedSecret.name)}（成员: ${escHtml(hs.lastMintedSecret.member_name)}）</h3>
            </div>
            <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" id="hubDismissSecretBtn">我已保存，隐藏明文 ✕</button>
          </div>
          <div class="flex-row flex-wrap" style="gap:8px;">
            <input type="text" readonly class="ws-input mono text-gold" style="flex:1;min-width:280px;font-size:13px;" value="${escHtml(hs.lastMintedSecret.api_key)}" id="hubMintedKeyInput" />
            <button type="button" class="ws-btn ws-btn-sm ws-btn-gold" id="hubCopyMintedKeyBtn">复制专属 API Key</button>
            <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" id="hubCopyMintedSnippetBtn">复制下方已填好密钥的接入配置</button>
          </div>
        </div>`
          : ""
      }

      <!-- 零代码多 AI 客户端一键接入向导 -->
      <div class="ws-panel stack-md">
        <div class="flex-row justify-between flex-wrap" style="gap:10px;">
          <div>
            <h3 style="font-size:16px;" class="text-gold">零 GitHub · 全平台 AI 客户端一键接入配置</h3>
            <p class="text-xxs text-muted">
              MCP 端点：<code class="text-ivory">${escHtml(origin)}/api/mcp</code>（兼容别名 <code class="text-ivory">${escHtml(origin)}/mcp</code>） · OpenAPI 3.1：<code class="text-ivory">${escHtml(origin)}/api/openapi.json</code>
            </p>
          </div>
          <div class="flex-row flex-wrap" style="gap:6px;">
            <button type="button" class="ws-btn ws-btn-sm ${hs.clientGuideTab === "cursor" ? "ws-btn-gold" : "ws-btn-surface"}" data-guide-tab="cursor">Cursor</button>
            <button type="button" class="ws-btn ws-btn-sm ${hs.clientGuideTab === "claude_code" ? "ws-btn-gold" : "ws-btn-surface"}" data-guide-tab="claude_code">Claude Code CLI</button>
            <button type="button" class="ws-btn ws-btn-sm ${hs.clientGuideTab === "claude_desktop" ? "ws-btn-gold" : "ws-btn-surface"}" data-guide-tab="claude_desktop">Claude Desktop / Windsurf</button>
            <button type="button" class="ws-btn ws-btn-sm ${hs.clientGuideTab === "chatgpt" ? "ws-btn-gold" : "ws-btn-surface"}" data-guide-tab="chatgpt">ChatGPT / Dify / Coze</button>
            <button type="button" class="ws-btn ws-btn-sm ${hs.clientGuideTab === "curl" ? "ws-btn-gold" : "ws-btn-surface"}" data-guide-tab="curl">cURL / 脚本直调</button>
          </div>
        </div>

        <div style="position:relative;">
          <pre class="mono text-xs text-ivory" style="background:#0E0C0A;border:1px solid var(--ws-border);border-radius:10px;padding:14px;overflow-x:auto;white-space:pre-wrap;line-height:1.55;">${escHtml(snippetText)}</pre>
          <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" id="hubCopyGuideSnippetBtn" style="position:absolute;top:10px;right:10px;">复制配置代码</button>
        </div>
      </div>

      <!-- 团队成员 API Key 权限与预算管理台 -->
      <div class="ws-panel stack-md">
        <div class="flex-row justify-between flex-wrap" style="gap:10px;">
          <div>
            <h3 style="font-size:16px;" class="text-gold">团队成员 AI 接入密钥与权限矩阵 (${hs.keys.length})</h3>
            <p class="text-xxs text-muted">所有密钥采用 WebCrypto SHA-256 单向哈希存储，支持按成员单独设定 Scope 权限边界、SKU 可见范围与每日生图/生视频美元上限。</p>
          </div>
          <div class="flex-row" style="gap:8px;">
            <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" id="hubRefreshKeysBtn">↻ 刷新消耗统计</button>
            ${
              isAdmin
                ? `<button type="button" class="ws-btn ws-btn-sm ws-btn-gold" id="hubOpenMintKeyModalBtn">+ 签发成员专属 AI 密钥</button>`
                : `<span class="ws-badge">当前账号非主理人，如需新密钥请联系主理人签发</span>`
            }
          </div>
        </div>

        ${
          !isAdmin
            ? `<div class="ws-panel-subtle text-xs text-muted" style="padding:18px;">为保障密钥安全，仅主理人账号可查看全团队密钥列表与签发/吊销权限；你可使用主理人分配给你的 <code class="text-gold">ws_live_...</code> 密钥按上方指引接入自己的 AI 工具。</div>`
            : hs.keys.length === 0
              ? `<div class="ws-panel-subtle text-xs text-muted" style="text-align:center;padding:28px;">尚未签发任何团队 AI 密钥。点击右上角「+ 签发成员专属 AI 密钥」，30 秒即可让设计师、编导或文案的 AI 安全接入望舒品牌库。</div>`
              : `<div class="stack-sm">
                  ${hs.keys
                    .map((k) => {
                      const active = k.status === "active";
                      const presetMeta = DEFAULT_ROLE_PRESETS[k.role_preset] || { label: k.role_preset };
                      const budgetTxt =
                        Number(k.daily_budget_usd) < 0
                          ? `今日 ${formatUsd(k.spent_today_usd)} / 不限额`
                          : Number(k.daily_budget_usd) === 0
                            ? `零花销保护 ($0.00/日)`
                            : `今日 ${formatUsd(k.spent_today_usd)} / 限额 ${formatUsd(k.daily_budget_usd)}`;
                      return `
                        <div class="ws-panel-subtle flex-row justify-between flex-wrap" style="gap:12px;padding:12px 14px;opacity:${active ? "1" : "0.58"};">
                          <div class="stack-xs" style="flex:1;min-width:260px;">
                            <div class="flex-row flex-wrap" style="gap:6px;">
                              <span class="ws-badge ${active ? "ws-badge-ok" : "ws-badge-err"}">${active ? "● 有效" : "✕ 已吊销"}</span>
                              <strong class="text-sm text-ivory">${escHtml(k.name)}</strong>
                              <span class="ws-badge ws-badge-gold">${escHtml(presetMeta.label)}</span>
                              <span class="text-xxs mono text-muted">${escHtml(k.key_prefix)}</span>
                            </div>
                            <div class="flex-row flex-wrap" style="gap:5px;margin-top:4px;">
                              <span class="text-xxs text-muted">成员标识: <code class="text-ivory">${escHtml(k.member_name)}</code> ·</span>
                              ${(k.scopes || []).map((sc) => `<span class="ws-badge" style="font-size:10.5px;">${escHtml(sc)}</span>`).join("")}
                              ${
                                Array.isArray(k.allowed_sku_ids) && k.allowed_sku_ids.length > 0
                                  ? `<span class="ws-badge ws-badge-crimson" style="font-size:10.5px;">限定 SKU: ${escHtml(k.allowed_sku_ids.join(","))}</span>`
                                  : `<span class="text-xxs text-muted">全部 SKU</span>`
                              }
                            </div>
                            <div class="text-xxs text-muted" style="margin-top:3px;">
                              预算风控：<span class="text-gold mono">${escHtml(budgetTxt)}</span> · 累计调用 <strong class="text-ivory">${Number(k.usage_count || 0)}</strong> 次
                              ${k.last_used_at ? ` · 最近活跃 ${escHtml(k.last_used_at.slice(0, 16).replace("T", " "))}` : " · 尚未首次调用"}
                              ${k.expires_at ? ` · 到期 ${escHtml(k.expires_at.slice(0, 10))}` : ""}
                            </div>
                          </div>
                          ${
                            active
                              ? `<div class="flex-row" style="gap:6px;">
                                  <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" data-edit-key="${escHtml(k.id)}">调整额度/权限</button>
                                  <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" style="color:var(--ws-rose);" data-revoke-key="${escHtml(k.id)}">吊销密钥</button>
                                </div>`
                              : `<span class="text-xxs text-muted">已于 ${escHtml((k.revoked_at || "").slice(0, 16).replace("T", " "))} 吊销</span>`
                          }
                        </div>
                      `;
                    })
                    .join("")}
                </div>`
        }
      </div>
    </div>
  `;
}

function renderPlaygroundSubView({ hs, origin }) {
  const sampleTools = [
    { value: "tools/list", label: "列出当前密钥可见的全部 MCP Tools (tools/list)" },
    { value: "get_brand_bible", label: "读取望舒活体品牌宪章 (get_brand_bible)" },
    { value: "search_brand_knowledge", label: "检索共享知识库与避坑经验 (search_brand_knowledge)" },
    { value: "check_brand_compliance", label: "品牌红线 CI 检测与 Prompt 安全编译 (check_brand_compliance)" },
    { value: "list_skus_and_specs", label: "读取 SKU 物理规格与棚拍/生活参考图 (list_skus_and_specs)" },
    { value: "list_signed_models", label: "查询签约模特与非直视眼神母版 (list_signed_models)" },
    { value: "search_digital_assets", label: "检索 R2 全域数字资产 (search_digital_assets)" },
    { value: "list_campaigns_and_projects", label: "列出广告与微电影企划项目 (list_campaigns_and_projects)" },
    { value: "contribute_brand_knowledge", label: "测试向知识库沉淀新经验/提案 (contribute_brand_knowledge)" },
  ];

  return `
    <div class="ws-grid-2">
      <!-- 左：在线 MCP JSON-RPC 实测沙盒 -->
      <div class="ws-panel stack-md">
        <div>
          <h3 style="font-size:16px;" class="text-gold">MCP Streamable HTTP 在线联调沙盒</h3>
          <p class="text-xxs text-muted">直接向 <code class="text-ivory">${escHtml(origin)}/api/mcp</code> 发送真实 JSON-RPC 2.0 请求，可粘贴某位成员的 <code class="text-gold">ws_live_...</code> 密钥实测其权限边界。</p>
        </div>

        <div>
          <label class="ws-label" for="hubPgKeyInput">测试凭据（留空默认使用当前登录身份，粘贴 ws_live_... 可模拟对应成员 AI）</label>
          <input id="hubPgKeyInput" type="password" class="ws-input mono" value="${escHtml(hs.playgroundTestKey)}" placeholder="可选：粘贴 ws_live_... 测试该成员的 Scope 隔离" />
        </div>

        <div>
          <label class="ws-label" for="hubPgToolSelect">选择 MCP 方法 / 工具</label>
          <select id="hubPgToolSelect" class="ws-select">
            ${sampleTools
              .map(
                (t) =>
                  `<option value="${escHtml(t.value)}" ${hs.playgroundTool === t.value ? "selected" : ""}>${escHtml(t.label)}</option>`
              )
              .join("")}
          </select>
        </div>

        <div>
          <label class="ws-label" for="hubPgArgsInput">工具参数 JSON (arguments)</label>
          <textarea id="hubPgArgsInput" rows="6" class="ws-textarea mono" style="font-size:12px;">${escHtml(hs.playgroundArgsText)}</textarea>
        </div>

        <div class="flex-row justify-between">
          <a href="/api/openapi.json" target="_blank" rel="noopener" class="text-xs text-gold">查看 OpenAPI 3.1 JSON ↗</a>
          <button type="button" class="ws-btn ws-btn-gold ws-btn-sm" id="hubRunMcpTestBtn" ${hs.playgroundLoading ? "disabled" : ""}>
            ${hs.playgroundLoading ? "请求执行中…" : "▶ 发送 MCP JSON-RPC 请求"}
          </button>
        </div>

        <div>
          <label class="ws-label">MCP 响应结果</label>
          <pre class="mono text-xxs text-ivory" style="background:#0E0C0A;border:1px solid var(--ws-border);border-radius:8px;padding:12px;max-height:340px;overflow:auto;white-space:pre-wrap;">${escHtml(hs.playgroundOutput || "// 点击上方「▶ 发送 MCP JSON-RPC 请求」查看实时返回")}</pre>
        </div>
      </div>

      <!-- 右：团队 AI 调用与费用审计日志 -->
      <div class="ws-panel stack-md">
        <div class="flex-row justify-between flex-wrap">
          <div>
            <h3 style="font-size:16px;" class="text-gold">团队 AI 实时调用与消耗审计流 (${(hs.accessLogs || []).length})</h3>
            <p class="text-xxs text-muted">记录每一次 MCP 工具与 REST API Key 调用的成员身份、动作、状态码与预估消耗。</p>
          </div>
          <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" id="hubRefreshLogsBtn">↻ 刷新日志</button>
        </div>

        <div class="stack-sm" style="max-height:620px;overflow-y:auto;">
          ${
            !hs.accessLogs || hs.accessLogs.length === 0
              ? `<div class="ws-panel-subtle text-xs text-muted" style="text-align:center;padding:30px;">暂无团队 AI 外部调用记录。在左侧沙盒或 Cursor / Claude 中调用一次即可在此实时追踪。</div>`
              : hs.accessLogs
                  .map((lg) => {
                    const ok = Number(lg.status_code || 200) < 400;
                    return `
                      <div class="ws-panel-subtle flex-row justify-between flex-wrap text-xs" style="gap:8px;padding:9px 11px;">
                        <div style="flex:1;min-width:200px;">
                          <div class="flex-row flex-wrap" style="gap:6px;">
                            <span class="ws-badge ${lg.channel === "mcp" ? "ws-badge-gold" : ""}">${escHtml((lg.channel || "mcp").toUpperCase())}</span>
                            <strong class="text-ivory mono">${escHtml(lg.action_name)}</strong>
                            <span class="ws-badge ${ok ? "ws-badge-ok" : "ws-badge-err"}">HTTP ${Number(lg.status_code || 200)}</span>
                            ${Number(lg.estimated_cost_usd || 0) > 0 ? `<span class="text-xxs text-gold mono">${formatUsd(lg.estimated_cost_usd)}</span>` : ""}
                          </div>
                          <div class="text-xxs text-muted" style="margin-top:3px;">
                            成员: <strong class="text-ivory">${escHtml(lg.member_name)}</strong> · ${escHtml(lg.summary || "")}
                          </div>
                        </div>
                        <span class="text-xxs text-muted mono">${escHtml((lg.created_at || "").slice(5, 19).replace("T", " "))}</span>
                      </div>
                    `;
                  })
                  .join("")
          }
        </div>
      </div>
    </div>
  `;
}

/* ==================== 弹窗：新建/编辑品牌知识、提案对比、版本回滚、签发密钥 ==================== */

function openCustomHubModal({ title, subtitle = "", bodyHtml, onMount }) {
  document.getElementById("wsHubModalOverlay")?.remove();
  const overlay = document.createElement("div");
  overlay.id = "wsHubModalOverlay";
  overlay.className = "backdrop-overlay";
  overlay.style.zIndex = "1100";
  overlay.innerHTML = `
    <div class="ws-panel stack-md" role="dialog" aria-modal="true" style="width:min(760px,94vw);max-height:88vh;overflow-y:auto;margin:auto;box-shadow:0 24px 64px rgba(0,0,0,0.72);">
      <div class="flex-row justify-between" style="border-bottom:1px solid var(--ws-border);padding-bottom:10px;">
        <div>
          <h3 style="font-size:17px;" class="text-gold">${escHtml(title)}</h3>
          ${subtitle ? `<p class="text-xxs text-muted" style="margin-top:3px;">${escHtml(subtitle)}</p>` : ""}
        </div>
        <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-close-hub-modal>关闭 ✕</button>
      </div>
      <div id="wsHubModalBody" class="stack-md">${bodyHtml}</div>
    </div>
  `;
  document.body.appendChild(overlay);
  const close = () => overlay.remove();
  overlay.querySelectorAll("[data-close-hub-modal]").forEach((b) => b.addEventListener("click", close));
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });
  if (typeof onMount === "function") onMount(overlay, close);
}

function openKnowledgeEditorModal(existingItem = null) {
  const isAdmin = isCurrentUserAdmin();
  const categories = state.knowledgeCategories?.length ? state.knowledgeCategories : DEFAULT_CATEGORIES;
  const skuOptions = [
    { id: "GLOBAL", label: "GLOBAL · 全品牌通用标准" },
    ...(state.skus || []).map((s) => ({ id: s.id, label: `${s.code} · ${s.name_zh}` })),
  ];

  const initCat = existingItem?.category || "pitfall_lesson";
  const initSku = existingItem?.sku_id || (state.activeSkuId !== "ALL" ? state.activeSkuId : "GLOBAL");
  const initTitle = existingItem?.has_pending_proposal
    ? existingItem.pending_proposal.title
    : existingItem?.title || "";
  const initSummary = existingItem?.has_pending_proposal
    ? existingItem.pending_proposal.summary
    : existingItem?.summary || "";
  const initMd = existingItem?.has_pending_proposal
    ? existingItem.pending_proposal.content_md
    : existingItem?.content_md || "";
  const initTags = Array.isArray(existingItem?.tags) ? existingItem.tags.join(", ") : "";
  const initExtraForbidden = Array.isArray(existingItem?.structured?.extra_forbidden_words)
    ? existingItem.structured.extra_forbidden_words.join(", ")
    : "";

  openCustomHubModal({
    title: existingItem ? `编辑知识标准 · ${existingItem.title}` : "沉淀新品牌设计标准 / 产品信息 / 实战经验",
    subtitle:
      "核心层（品牌红线/VI/物理尺寸/模特策略）非主理人提交将进入待审批队列；实战层（买点/光影配方/避坑/俄语文案/SOP）保存后立即全团队共享。",
    bodyHtml: `
      <form id="wsKnowledgeForm" class="stack-md">
        <div class="ws-grid-2" style="gap:10px;">
          <div>
            <label class="ws-label">知识分类</label>
            <select name="category" id="wsKnowCatSelect" class="ws-select" required>
              ${categories
                .map(
                  (c) =>
                    `<option value="${escHtml(c.id)}" ${c.id === initCat ? "selected" : ""}>${c.tier === "core" ? "🛡 [核心受控]" : "✦ [共创即享]"} ${escHtml(c.label)}</option>`
                )
                .join("")}
            </select>
          </div>
          <div>
            <label class="ws-label">适用产品范围 (SKU)</label>
            <select name="sku_id" class="ws-select">
              ${skuOptions
                .map(
                  (s) =>
                    `<option value="${escHtml(s.id)}" ${s.id === initSku ? "selected" : ""}>${escHtml(s.label)}</option>`
                )
                .join("")}
            </select>
          </div>
        </div>

        <div id="wsKnowGovHint" class="ws-badge ws-badge-gold" style="padding:8px 10px;border-radius:8px;white-space:normal;line-height:1.45;"></div>

        <div>
          <label class="ws-label">规范或经验标题</label>
          <input name="title" type="text" class="ws-input" required value="${escHtml(initTitle)}" placeholder="例如：WS-LIP-001 冬季俄罗斯礼赠海报留白与金标比例规范" />
        </div>

        <div>
          <label class="ws-label">一句话核心摘要（供列表与 AI 快速检索）</label>
          <input name="summary" type="text" class="ws-input" value="${escHtml(initSummary)}" placeholder="简明概括本条标准解决什么问题或硬性结论..." />
        </div>

        <div>
          <label class="ws-label">详细规范正文 (支持 Markdown、色值 Hex、Prompt 正反例)</label>
          <textarea name="content_md" rows="8" class="ws-textarea mono" required placeholder="输入结构化规范正文...">${escHtml(initMd)}</textarea>
        </div>

        <div class="ws-grid-2" style="gap:10px;">
          <div>
            <label class="ws-label">检索标签（逗号分隔）</label>
            <input name="tags" type="text" class="ws-input" value="${escHtml(initTags)}" placeholder="例如：3200K, 俄语字幕, 避坑" />
          </div>
          <div>
            <label class="ws-label">动态新增 CI 拦截禁词（仅品牌红线分类选填，逗号分隔）</label>
            <input name="extra_forbidden" type="text" class="ws-input" value="${escHtml(initExtraForbidden)}" placeholder="审批生效后自动加入全站 CI 禁词拦截" />
          </div>
        </div>

        <div>
          <label class="ws-label">本次修订说明</label>
          <input name="change_note" type="text" class="ws-input" placeholder="简述新增或修改背景（记入不可变版本历史）" />
        </div>

        <div class="flex-row" style="justify-content:flex-end;gap:8px;">
          <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-close-hub-modal>取消</button>
          <button type="submit" class="ws-btn ws-btn-sm ws-btn-gold" id="wsKnowSubmitBtn">保存入库</button>
        </div>
      </form>
    `,
    onMount(overlay, close) {
      const catSel = overlay.querySelector("#wsKnowCatSelect");
      const hintEl = overlay.querySelector("#wsKnowGovHint");
      const updateHint = () => {
        const c = categories.find((x) => x.id === catSel.value);
        if (c?.tier === "core" && !isAdmin) {
          hintEl.className = "ws-badge ws-badge-warn";
          hintEl.textContent =
            "🛡 当前为「核心受控标准」：提交后将进入待主理人审批队列，审批通过前不会影响线上现行红线。";
        } else if (c?.tier === "core") {
          hintEl.className = "ws-badge ws-badge-gold";
          hintEl.textContent = "🛡 主理人直接编辑核心受控标准：保存后将立即升级版本并对全团队 AI 实时生效。";
        } else {
          hintEl.className = "ws-badge ws-badge-ok";
          hintEl.textContent = "✦ 当前为「实战共创经验」：保存后立即全员共享生效，并自动留存历史版本可随时回滚。";
        }
      };
      catSel.addEventListener("change", updateHint);
      updateHint();

      overlay.querySelector("#wsKnowledgeForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const extraWords = String(fd.get("extra_forbidden") || "")
          .split(/[,，;；]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        const prevStructured = existingItem?.structured && typeof existingItem.structured === "object"
          ? { ...existingItem.structured }
          : {};
        if (extraWords.length > 0 || fd.get("category") === "brand_redline") {
          prevStructured.extra_forbidden_words = extraWords;
        }

        const payload = {
          id: existingItem?.id || "",
          category: String(fd.get("category") || "pitfall_lesson"),
          sku_id: String(fd.get("sku_id") || "GLOBAL"),
          title: String(fd.get("title") || "").trim(),
          summary: String(fd.get("summary") || "").trim(),
          content_md: String(fd.get("content_md") || "").trim(),
          tags: String(fd.get("tags") || "")
            .split(/[,，;；]+/)
            .map((s) => s.trim())
            .filter(Boolean),
          structured: prevStructured,
          change_note: String(fd.get("change_note") || "").trim(),
        };

        const btn = overlay.querySelector("#wsKnowSubmitBtn");
        btn.disabled = true;
        btn.textContent = "保存中…";

        try {
          if (state.cloudMode) {
            const res = await apiCall("/knowledge/upsert", "POST", payload);
            showToast(res.message || "已保存品牌知识条目", "success");
            close();
            await refreshWorkspace();
          } else {
            const now = new Date().toISOString();
            if (existingItem) {
              Object.assign(existingItem, {
                ...payload,
                version: Number(existingItem.version || 1) + 1,
                updated_by: state.user?.username || "chris",
                updated_at: now,
              });
            } else {
              state.brandKnowledge.unshift({
                ...payload,
                id: `bk_local_${Date.now()}`,
                governance_tier: categories.find((x) => x.id === payload.category)?.tier || "operational",
                status: "active",
                version: 1,
                created_by: state.user?.username || "chris",
                updated_by: state.user?.username || "chris",
                created_at: now,
                updated_at: now,
              });
            }
            saveLocalDemoStore();
            close();
            showToast("演示模式：知识条目已更新", "success");
            renderMcpHub();
          }
        } catch (err) {
          btn.disabled = false;
          btn.textContent = "保存入库";
          showToast(err.message || "保存失败", "error");
        }
      });
    },
  });
}

async function openKnowledgeHistoryModal(itemId) {
  if (!state.cloudMode) {
    showToast("历史版本回滚需在云端 D1 模式下查看", "info");
    return;
  }
  try {
    const res = await apiCall(`/knowledge/${encodeURIComponent(itemId)}/revisions`);
    const item = res.item;
    const revs = res.revisions || [];
    const isAdmin = isCurrentUserAdmin();

    openCustomHubModal({
      title: `版本历史与回滚 · ${item.title}`,
      subtitle: `当前线上版本：v${item.version}（共 ${revs.length} 条不可变修订快照）`,
      bodyHtml: `
        <div class="stack-sm">
          ${revs
            .map(
              (r) => `
              <div class="ws-panel-subtle stack-xs" style="padding:10px 12px;">
                <div class="flex-row justify-between flex-wrap" style="gap:8px;">
                  <div class="flex-row flex-wrap" style="gap:6px;">
                    <span class="ws-badge ws-badge-gold">v${r.version}</span>
                    <span class="ws-badge">${escHtml(r.action)}</span>
                    <strong class="text-xs text-ivory">${escHtml(r.title)}</strong>
                    <span class="text-xxs text-muted">编辑者: ${escHtml(r.editor)} · ${escHtml((r.created_at || "").slice(0, 16).replace("T", " "))}</span>
                  </div>
                  ${
                    isAdmin && Number(r.version) !== Number(item.version)
                      ? `<button type="button" class="ws-btn ws-btn-sm ws-btn-surface" data-rollback-ver="${r.version}">↩ 回滚至 v${r.version}</button>`
                      : Number(r.version) === Number(item.version)
                        ? `<span class="ws-badge ws-badge-ok">当前版本</span>`
                        : ""
                  }
                </div>
                ${r.change_note ? `<div class="text-xxs text-gold">修订说明：${escHtml(r.change_note)}</div>` : ""}
                <pre class="mono text-xxs text-muted" style="white-space:pre-wrap;max-height:130px;overflow-y:auto;margin-top:4px;">${escHtml(r.content_md)}</pre>
              </div>
            `
            )
            .join("")}
        </div>
      `,
      onMount(overlay, close) {
        overlay.querySelectorAll("[data-rollback-ver]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const ver = Number(btn.dataset.rollbackVer);
            btn.disabled = true;
            btn.textContent = "回滚中…";
            try {
              await apiCall("/knowledge/rollback", "POST", {
                id: item.id,
                target_version: ver,
                change_note: `主理人手动回滚恢复至 v${ver}`,
              });
              showToast(`已成功回滚恢复至 v${ver} 内容`, "success");
              close();
              await refreshWorkspace();
            } catch (err) {
              btn.disabled = false;
              btn.textContent = `↩ 回滚至 v${ver}`;
              showToast(err.message || "回滚失败", "error");
            }
          });
        });
      },
    });
  } catch (err) {
    showToast(err.message || "读取历史版本失败", "error");
  }
}

function openProposalCompareModal(item) {
  const isAdmin = isCurrentUserAdmin();
  const prop = item.has_pending_proposal ? item.pending_proposal : null;

  openCustomHubModal({
    title: `核心标准提案审阅 · ${prop?.title || item.title}`,
    subtitle: prop
      ? `由 ${prop.proposed_by || "成员 AI"} 提交的修订提案（批准前线上现行 v${item.version} 保持不变）`
      : `由 ${item.created_by} 提交的新建核心标准提案`,
    bodyHtml: `
      ${
        prop
          ? `<div class="ws-grid-2" style="gap:10px;">
              <div class="ws-panel-subtle stack-xs">
                <span class="ws-badge ws-badge-ok">当前线上现行标准 (v${item.version})</span>
                <strong class="text-xs">${escHtml(item.title)}</strong>
                <pre class="mono text-xxs text-muted" style="white-space:pre-wrap;max-height:280px;overflow-y:auto;">${escHtml(item.content_md)}</pre>
              </div>
              <div class="ws-panel-subtle stack-xs" style="border-color:rgba(222,186,118,0.5);">
                <span class="ws-badge ws-badge-warn">待审修订提案 (${escHtml(prop.proposed_by || "")})</span>
                <strong class="text-xs text-gold">${escHtml(prop.title || item.title)}</strong>
                <pre class="mono text-xxs text-ivory" style="white-space:pre-wrap;max-height:280px;overflow-y:auto;">${escHtml(prop.content_md)}</pre>
              </div>
            </div>`
          : `<div class="ws-panel-subtle stack-xs">
              <span class="ws-badge ws-badge-warn">待审新建核心标准正文</span>
              <pre class="mono text-xs text-ivory" style="white-space:pre-wrap;max-height:320px;overflow-y:auto;">${escHtml(item.content_md)}</pre>
            </div>`
      }
      ${
        isAdmin
          ? `<div class="stack-sm">
              <input id="wsReviewNoteInput" type="text" class="ws-input" placeholder="可选：填写审批评语或驳回修改意见..." />
              <div class="flex-row" style="justify-content:flex-end;gap:8px;">
                <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" style="color:var(--ws-rose);" id="wsModalRejectBtn">✕ 驳回提案</button>
                <button type="button" class="ws-btn ws-btn-sm ws-btn-gold" id="wsModalApproveBtn">✓ 批准并全团队生效</button>
              </div>
            </div>`
          : ""
      }
    `,
    onMount(overlay, close) {
      const handleDecision = async (decision) => {
        const note = overlay.querySelector("#wsReviewNoteInput")?.value || "";
        try {
          await apiCall("/knowledge/review", "POST", { id: item.id, decision, review_note: note });
          showToast(decision === "approve" ? "已批准提案，新品牌标准现已全员生效" : "已驳回该提案", "success");
          close();
          await refreshWorkspace();
        } catch (err) {
          showToast(err.message || "审批失败", "error");
        }
      };
      overlay.querySelector("#wsModalApproveBtn")?.addEventListener("click", () => handleDecision("approve"));
      overlay.querySelector("#wsModalRejectBtn")?.addEventListener("click", () => handleDecision("reject"));
    },
  });
}

function openMintOrEditKeyModal(existingKey = null) {
  const initPreset = existingKey?.role_preset || "contributor";
  const initScopes = new Set(existingKey?.scopes || DEFAULT_ROLE_PRESETS[initPreset].scopes);
  const initBudget =
    existingKey !== null ? existingKey.daily_budget_usd : DEFAULT_ROLE_PRESETS[initPreset].defaultBudgetUsd;
  const initSkus = Array.isArray(existingKey?.allowed_sku_ids) ? existingKey.allowed_sku_ids.join(", ") : "";

  openCustomHubModal({
    title: existingKey ? `调整密钥权限与每日额度 · ${existingKey.name}` : "签发团队成员专属 AI 接入密钥 (MCP / OpenAPI)",
    subtitle: existingKey
      ? `成员标识：${existingKey.member_name} · 前缀：${existingKey.key_prefix}`
      : "每位成员独立密钥、独立留痕与独立预算上限，离职或外包结束可一键秒级吊销。",
    bodyHtml: `
      <form id="wsMintKeyForm" class="stack-md">
        <div class="ws-grid-2" style="gap:10px;">
          <div>
            <label class="ws-label">密钥名称（成员 + AI 工具）</label>
            <input name="name" type="text" class="ws-input" required value="${escHtml(existingKey?.name || "")}" placeholder="例如：视觉设计师小林 - Cursor" />
          </div>
          <div>
            <label class="ws-label">成员唯一标识（用于审计与署名）</label>
            <input name="member_name" type="text" class="ws-input mono" ${existingKey ? "readonly" : "required"} value="${escHtml(existingKey?.member_name || "")}" placeholder="例如：lin_design 或 anna_ru" />
          </div>
        </div>

        <div>
          <label class="ws-label">1. 选择四级角色预设（点击自动勾选下方 Scope 与推荐额度）</label>
          <div class="ws-grid-2" style="gap:8px;">
            ${Object.values(DEFAULT_ROLE_PRESETS)
              .map(
                (rp) => `
                <label class="ws-panel-subtle stack-xs" style="cursor:pointer;padding:9px 11px;">
                  <div class="flex-row" style="gap:6px;">
                    <input type="radio" name="role_preset" value="${escHtml(rp.id)}" ${rp.id === initPreset ? "checked" : ""} />
                    <strong class="text-xs text-gold">${escHtml(rp.label)}</strong>
                  </div>
                  <span class="text-xxs text-muted">${escHtml(rp.desc)}</span>
                </label>
              `
              )
              .join("")}
          </div>
        </div>

        <div>
          <label class="ws-label">2. 细粒度权限 Scope 勾选（可按需增减）</label>
          <div class="ws-grid-2" style="gap:6px;">
            ${DEFAULT_SCOPES.map(
              (sc) => `
              <label class="ws-panel-subtle flex-row" style="cursor:pointer;padding:7px 10px;gap:8px;align-items:flex-start;">
                <input type="checkbox" name="scope_chk" value="${escHtml(sc.id)}" ${initScopes.has(sc.id) ? "checked" : ""} style="margin-top:3px;" />
                <div>
                  <div class="text-xs text-ivory mono">${escHtml(sc.id)} <span class="text-gold">· ${escHtml(sc.label)}</span></div>
                  <div class="text-xxs text-muted">${escHtml(sc.desc)}</div>
                </div>
              </label>
            `
            ).join("")}
          </div>
        </div>

        <div class="ws-grid-3" style="gap:10px;">
          <div>
            <label class="ws-label">每日生图/视频消耗上限 (USD)</label>
            <input name="daily_budget_usd" id="wsKeyBudgetInput" type="number" step="0.5" min="-1" class="ws-input mono" value="${escHtml(initBudget)}" />
            <span class="text-xxs text-muted">0=禁止产生费用；-1=不限额</span>
          </div>
          <div>
            <label class="ws-label">限定可见 SKU（留空=全部）</label>
            <input name="allowed_sku_ids" type="text" class="ws-input mono" value="${escHtml(initSkus)}" placeholder="如 WS-LIP-001" />
          </div>
          <div>
            <label class="ws-label">有效天数（留空=长期有效）</label>
            <input name="expires_in_days" type="number" min="1" max="3650" class="ws-input mono" ${existingKey ? "disabled" : ""} placeholder="例如 90" />
          </div>
        </div>

        <div class="flex-row" style="justify-content:flex-end;gap:8px;">
          <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-close-hub-modal>取消</button>
          <button type="submit" class="ws-btn ws-btn-sm ws-btn-gold" id="wsMintKeySubmitBtn">
            ${existingKey ? "保存权限与额度修改" : "✦ 立即签发专属 API Key"}
          </button>
        </div>
      </form>
    `,
    onMount(overlay, close) {
      const budgetInput = overlay.querySelector("#wsKeyBudgetInput");
      overlay.querySelectorAll('input[name="role_preset"]').forEach((radio) => {
        radio.addEventListener("change", () => {
          const preset = DEFAULT_ROLE_PRESETS[radio.value];
          if (!preset) return;
          const set = new Set(preset.scopes);
          overlay.querySelectorAll('input[name="scope_chk"]').forEach((chk) => {
            chk.checked = set.has(chk.value);
          });
          budgetInput.value = String(preset.defaultBudgetUsd);
        });
      });

      overlay.querySelector("#wsMintKeyForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const scopes = Array.from(overlay.querySelectorAll('input[name="scope_chk"]:checked')).map((c) => c.value);
        if (scopes.length === 0) {
          showToast("请至少勾选 1 项权限 Scope", "error");
          return;
        }
        const payload = {
          name: String(fd.get("name") || "").trim(),
          member_name: String(fd.get("member_name") || "").trim(),
          role_preset: String(fd.get("role_preset") || "viewer"),
          scopes,
          daily_budget_usd: Number(fd.get("daily_budget_usd") || 0),
          allowed_sku_ids: String(fd.get("allowed_sku_ids") || "").trim(),
          expires_in_days: fd.get("expires_in_days") ? Number(fd.get("expires_in_days")) : undefined,
        };

        const btn = overlay.querySelector("#wsMintKeySubmitBtn");
        btn.disabled = true;
        btn.textContent = "处理中…";

        try {
          const hs = getHubState();
          if (state.cloudMode) {
            if (existingKey) {
              await apiCall(`/keys/${encodeURIComponent(existingKey.id)}`, "PATCH", payload);
              showToast("已更新该密钥的权限与预算限额", "success");
            } else {
              const res = await apiCall("/keys", "POST", payload);
              hs.lastMintedSecret = res.key;
              showToast("专属 API Key 签发成功，请复制并发送给对应团队成员", "success");
            }
            close();
            await loadTeamKeysAndLogs(true);
            renderMcpHub();
          } else {
            const fakeRaw = `ws_live_demo_${Math.random().toString(36).slice(2, 14)}${Math.random().toString(36).slice(2, 14)}`;
            hs.lastMintedSecret = {
              api_key: fakeRaw,
              name: payload.name,
              member_name: payload.member_name,
              role_preset: payload.role_preset,
            };
            hs.keys.unshift({
              id: `key_demo_${Date.now()}`,
              ...payload,
              allowed_sku_ids: payload.allowed_sku_ids ? [payload.allowed_sku_ids] : [],
              key_prefix: `${fakeRaw.slice(0, 12)}...${fakeRaw.slice(-4)}`,
              spent_today_usd: 0,
              usage_count: 0,
              status: "active",
              created_at: new Date().toISOString(),
            });
            close();
            renderMcpHub();
          }
        } catch (err) {
          btn.disabled = false;
          btn.textContent = existingKey ? "保存权限与额度修改" : "✦ 立即签发专属 API Key";
          showToast(err.message || "操作失败", "error");
        }
      });
    },
  });
}

/* ==================== 事件绑定 ==================== */

function bindMcpHubEvents(host) {
  const hs = getHubState();
  const origin = window.location.origin;

  host.querySelectorAll("[data-hub-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      hs.subTab = btn.dataset.hubTab;
      renderMcpHub();
    });
  });

  // --- 分区 1：知识库事件 ---
  host.querySelectorAll("[data-hub-cat]").forEach((btn) => {
    btn.addEventListener("click", () => {
      hs.catFilter = btn.dataset.hubCat;
      renderMcpHub();
    });
  });

  host.querySelector("#hubKnowledgeStatusSelect")?.addEventListener("change", (e) => {
    hs.statusFilter = e.target.value;
    renderMcpHub();
  });

  host.querySelector("#hubFilterPendingBtn")?.addEventListener("click", () => {
    hs.statusFilter = hs.statusFilter === "proposed" ? "all" : "proposed";
    renderMcpHub();
  });

  const searchEl = host.querySelector("#hubKnowledgeSearch");
  if (searchEl) {
    searchEl.addEventListener("input", (e) => {
      hs.search = e.target.value;
      renderMcpHub();
      const nextInput = document.getElementById("hubKnowledgeSearch");
      if (nextInput) {
        nextInput.focus();
        const len = nextInput.value.length;
        nextInput.setSelectionRange(len, len);
      }
    });
  }

  host.querySelector("#hubNewKnowledgeBtn")?.addEventListener("click", () => openKnowledgeEditorModal(null));

  host.querySelector("#hubPreviewBibleBtn")?.addEventListener("click", async () => {
    try {
      const skuParam = state.activeSkuId && state.activeSkuId !== "ALL" ? `?sku_id=${encodeURIComponent(state.activeSkuId)}` : "";
      const md = state.cloudMode
        ? (await apiCall(`/brand/bible${skuParam}`)).markdown
        : (state.brandKnowledge || []).map((k) => `## ${k.title}\n\n${k.content_md}`).join("\n\n---\n\n");
      openCustomHubModal({
        title: "望舒活体品牌数字宪章（AI 实时读取视图）",
        subtitle: "任何团队成员的 AI 调用 get_brand_bible 或读取 wangshu://brand/bible 时即获得此实时聚合上下文",
        bodyHtml: `
          <pre class="mono text-xs text-ivory" style="background:#0E0C0A;border:1px solid var(--ws-border);border-radius:10px;padding:14px;max-height:58vh;overflow-y:auto;white-space:pre-wrap;line-height:1.6;">${escHtml(md)}</pre>
          <div class="flex-row" style="justify-content:flex-end;">
            <button type="button" class="ws-btn ws-btn-sm ws-btn-gold" id="wsCopyBibleMdBtn">复制完整品牌宪章 Markdown</button>
          </div>
        `,
        onMount(ov) {
          ov.querySelector("#wsCopyBibleMdBtn")?.addEventListener("click", () =>
            copyTextSafe(md, "已复制完整望舒品牌宪章 Markdown")
          );
        },
      });
    } catch (err) {
      showToast(err.message || "生成品牌宪章预览失败", "error");
    }
  });

  host.querySelectorAll("[data-edit-knowledge]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const item = (state.brandKnowledge || []).find((k) => k.id === btn.dataset.editKnowledge);
      if (item) openKnowledgeEditorModal(item);
    });
  });

  host.querySelectorAll("[data-history-knowledge]").forEach((btn) => {
    btn.addEventListener("click", () => openKnowledgeHistoryModal(btn.dataset.historyKnowledge));
  });

  host.querySelectorAll("[data-inspect-proposal]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const item = (state.brandKnowledge || []).find((k) => k.id === btn.dataset.inspectProposal);
      if (item) openProposalCompareModal(item);
    });
  });

  host.querySelectorAll("[data-approve-knowledge]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.approveKnowledge;
      btn.disabled = true;
      try {
        await apiCall("/knowledge/review", "POST", { id, decision: "approve" });
        showToast("已批准该核心品牌标准全员生效", "success");
        await refreshWorkspace();
      } catch (err) {
        btn.disabled = false;
        showToast(err.message || "批准失败", "error");
      }
    });
  });

  host.querySelectorAll("[data-reject-knowledge]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.rejectKnowledge;
      const ok = await openStudioConfirm({
        title: "确认驳回核心标准提案",
        message: "驳回后线上现行品牌标准将保持原样不变，该提案记录保留在修订历史中。",
        confirmText: "确认驳回",
        tone: "crimson",
      });
      if (!ok) return;
      try {
        await apiCall("/knowledge/review", "POST", { id, decision: "reject" });
        showToast("已驳回该核心标准提案", "info");
        await refreshWorkspace();
      } catch (err) {
        showToast(err.message || "驳回失败", "error");
      }
    });
  });

  host.querySelectorAll("[data-archive-knowledge]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.archiveKnowledge;
      const item = (state.brandKnowledge || []).find((k) => k.id === id);
      const ok = await openStudioConfirm({
        title: "确认归档下线知识条目",
        message: `确定归档「${item?.title || id}」吗？归档后不再注入 AI 活跃宪章，历史快照仍完整保留。`,
        confirmText: "确认归档",
        tone: "crimson",
      });
      if (!ok) return;
      try {
        if (state.cloudMode) {
          await apiCall(`/knowledge?id=${encodeURIComponent(id)}`, "DELETE");
          await refreshWorkspace();
        } else {
          state.brandKnowledge = (state.brandKnowledge || []).filter((k) => k.id !== id);
          saveLocalDemoStore();
          renderMcpHub();
        }
        showToast("已归档该知识条目", "info");
      } catch (err) {
        showToast(err.message || "归档失败", "error");
      }
    });
  });

  // --- 分区 2：密钥管理与接入向导事件 ---
  host.querySelectorAll("[data-guide-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      hs.clientGuideTab = btn.dataset.guideTab;
      renderMcpHub();
    });
  });

  host.querySelector("#hubCopyGuideSnippetBtn")?.addEventListener("click", () => {
    const key = hs.lastMintedSecret?.api_key || "ws_live_替换为下方签发的成员专属密钥";
    copyTextSafe(buildClientSnippet(hs.clientGuideTab, origin, key), "已复制客户端接入配置");
  });

  host.querySelector("#hubCopyMintedKeyBtn")?.addEventListener("click", () => {
    if (hs.lastMintedSecret?.api_key) {
      copyTextSafe(hs.lastMintedSecret.api_key, "已复制成员专属 API Key");
    }
  });

  host.querySelector("#hubCopyMintedSnippetBtn")?.addEventListener("click", () => {
    if (hs.lastMintedSecret?.api_key) {
      copyTextSafe(
        buildClientSnippet(hs.clientGuideTab, origin, hs.lastMintedSecret.api_key),
        "已复制填好专属密钥的完整接入配置"
      );
    }
  });

  host.querySelector("#hubDismissSecretBtn")?.addEventListener("click", () => {
    hs.lastMintedSecret = null;
    renderMcpHub();
  });

  host.querySelector("#hubOpenMintKeyModalBtn")?.addEventListener("click", () => openMintOrEditKeyModal(null));

  host.querySelector("#hubRefreshKeysBtn")?.addEventListener("click", async () => {
    await loadTeamKeysAndLogs(true);
    renderMcpHub();
    showToast("已同步最新密钥消耗与状态", "success");
  });

  host.querySelectorAll("[data-edit-key]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const k = hs.keys.find((x) => x.id === btn.dataset.editKey);
      if (k) openMintOrEditKeyModal(k);
    });
  });

  host.querySelectorAll("[data-revoke-key]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const k = hs.keys.find((x) => x.id === btn.dataset.revokeKey);
      const ok = await openStudioConfirm({
        title: "确认立即吊销成员 AI 密钥",
        message: `吊销「${k?.name || btn.dataset.revokeKey}」后，该成员的 Cursor / Claude / ChatGPT 将立即失去访问权限（不可恢复，需重新签发）。`,
        confirmText: "立即吊销",
        tone: "crimson",
      });
      if (!ok) return;
      try {
        if (state.cloudMode) {
          await apiCall(`/keys/${encodeURIComponent(btn.dataset.revokeKey)}/revoke`, "POST", {});
          await loadTeamKeysAndLogs(true);
        } else if (k) {
          k.status = "revoked";
          k.revoked_at = new Date().toISOString();
        }
        renderMcpHub();
        showToast("该 API 密钥已永久吊销", "info");
      } catch (err) {
        showToast(err.message || "吊销失败", "error");
      }
    });
  });

  // --- 分区 3：MCP 在线沙盒事件 ---
  const toolSel = host.querySelector("#hubPgToolSelect");
  if (toolSel) {
    const defaultArgsByTool = {
      "tools/list": "{}",
      get_brand_bible: JSON.stringify({ sku_id: "WS-LIP-001", format: "markdown" }, null, 2),
      search_brand_knowledge: JSON.stringify({ category: "all", keyword: "3200K" }, null, 2),
      check_brand_compliance: JSON.stringify(
        {
          text: "Warm 3200K travertine vestibule portrait of EU-03 Mila holding WS-LIP-001 lipstick, calm off-camera gaze.",
          sku_id: "WS-LIP-001",
          model_code: "EU-03",
          compile_prompt: true,
          include_product: true,
        },
        null,
        2
      ),
      list_skus_and_specs: JSON.stringify({ sku_id: "WS-LIP-001" }, null, 2),
      list_signed_models: JSON.stringify({ model_code: "EU-03", gaze_filter: "off_camera" }, null, 2),
      search_digital_assets: JSON.stringify({ sku_id: "WS-LIP-001", limit: 10 }, null, 2),
      list_campaigns_and_projects: JSON.stringify({ campaign_type: "all" }, null, 2),
      contribute_brand_knowledge: JSON.stringify(
        {
          category: "prompt_recipe",
          sku_id: "WS-LIP-001",
          title: "冬夜胡桃木门缝 3200K 侧逆光唇部高光配方",
          summary: "让 #01 经典缎光正红在暗场呈现丝绒光泽而不油腻的布光描述",
          content_md: "使用 `3200K tungsten rim light grazing at 35-degree angle across satin true-red lips (#9E1B24)`，避免正面平光闪光灯。",
          tags: ["3200K", "唇妆布光"],
        },
        null,
        2
      ),
    };
    toolSel.addEventListener("change", () => {
      hs.playgroundTool = toolSel.value;
      hs.playgroundArgsText = defaultArgsByTool[toolSel.value] || "{}";
      renderMcpHub();
    });
  }

  host.querySelector("#hubRefreshLogsBtn")?.addEventListener("click", async () => {
    await loadTeamKeysAndLogs(true);
    renderMcpHub();
  });

  host.querySelector("#hubRunMcpTestBtn")?.addEventListener("click", async () => {
    hs.playgroundTestKey = host.querySelector("#hubPgKeyInput")?.value.trim() || "";
    hs.playgroundArgsText = host.querySelector("#hubPgArgsInput")?.value || "{}";

    let parsedArgs = {};
    try {
      parsedArgs = JSON.parse(hs.playgroundArgsText || "{}");
    } catch (e) {
      showToast(`参数 JSON 格式有误：${e.message}`, "error");
      return;
    }

    if (!state.cloudMode) {
      hs.playgroundOutput = JSON.stringify(
        {
          demo_mode: true,
          note: "当前为本地演示模式，部署到 Cloudflare Pages 后将真实请求 /api/mcp Streamable HTTP 端点",
          tool: hs.playgroundTool,
          arguments: parsedArgs,
        },
        null,
        2
      );
      renderMcpHub();
      return;
    }

    hs.playgroundLoading = true;
    renderMcpHub();

    const rpcBody =
      hs.playgroundTool === "tools/list"
        ? { jsonrpc: "2.0", id: Date.now(), method: "tools/list", params: {} }
        : {
            jsonrpc: "2.0",
            id: Date.now(),
            method: "tools/call",
            params: { name: hs.playgroundTool, arguments: parsedArgs },
          };

    try {
      const authToken = hs.playgroundTestKey || state.token;
      const resp = await fetch(`${origin}/api/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        },
        body: JSON.stringify(rpcBody),
      });
      const json = await resp.json().catch(() => ({}));
      hs.playgroundOutput = JSON.stringify({ http_status: resp.status, ...json }, null, 2);
      await loadTeamKeysAndLogs(true);
    } catch (err) {
      hs.playgroundOutput = `请求异常：${err.message}`;
    } finally {
      hs.playgroundLoading = false;
      renderMcpHub();
    }
  });
}

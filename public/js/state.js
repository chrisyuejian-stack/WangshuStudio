/**
 * 望舒 WangShu Creative OS v4.0 — 全局状态仓库与云端 API 客户端
 * 支持 v4.0 四阶段影棚工作流（筹备/分镜/片场/精剪交付）、节点画布状态、Prompt 预设库、成本估算与同源 R2 代理
 */

import { INITIAL_SEED } from "./demo_seed.js";

export const state = {
  cloudMode: false,
  apiDetected: false,
  token: "",
  user: null,
  activeTab: "sku", // sku | image | video | assets | engines
  videoStage: "storyboard", // prep | storyboard | shoot | finish
  shootSubView: "graph", // graph | takes
  lutPreviewEnabled: true,
  videoViewMode: "cards", // 兼容字段：shoot+graph => "graph", 其余 => "cards"
  imageViewMode: "cards", // cards | compact
  activeSkuId: "WS-LIP-001",
  activeImageProjectId: "IMG-WS001-KV1",
  activeVideoProjectId: "B02-B2_v3",
  activeProjectId: "B02-B2_v3",
  statusFilter: "all",

  // 主工作台核心数据
  skus: [],
  skuAssets: [],
  sceneAssets: [],
  projects: [],
  shots: [],
  variants: [],
  comments: [],
  jobs: [],
  models: [],
  ciReports: [],
  providers: [],
  presets: [],
  brandKnowledge: [],
  knowledgeCategories: [],
  mcpHub: null,
  costSummary: { project_cost_usd: 0, today_team_cost_usd: 0, total_cost_usd: 0 },
  cloudStatus: null,
  counts: { notionAssets: 0, r2Objects: 0, knowledgeActive: 0, knowledgePending: 0 },

  // 视频节点画布状态（按项目缓存）
  graphState: null,
  graphRevision: 1,
  remoteGraphNotice: "",

  // v3.3+ 界面持久化偏好与交互护栏
  uiPrefs: {
    batchGenOpen: false,
    scriptPanelOpen: false,
    pendingLiveUpdate: false,
    pendingLiveSummary: "",
    drawerSubTab: "tweak", // tweak | video | comments
    graphInspectorOpen: false,
    graphSaveStatus: "saved", // saved | saving | error
    graphSaveError: "",
  },

  // 平面工坊交互状态
  selectedRefUrls: [],
  compositorBaseUrl: "",
  compositorViKey: "01_wangshu_wordmark_gold",

  // 视频工坊 AB 对比 & 粗剪连播状态 & 批量提示词草稿缓存
  compareIds: [],
  showComparePanel: false,
  selectedAudioJobId: "",
  batchDraftPrompts: {},
  prepScriptDraftMap: {},

  // Live 实时导演监视器 & 人工介入优先权状态
  liveMonitorEnabled: true,
  liveLastSeq: 0,
  liveLastSyncedAt: "",
  liveSyncing: false,
  activityLogs: [],
  showActivityDrawer: false,
  activityFilter: "all", // all | ai | human
  spotlightTargetId: "",
  livePulseNodeIds: [],
  liveTimer: null,

  // 全域资产总览 (Notion × R2) 缓存与过滤条件
  assetsOverview: null,
  assetSubView: "r2", // r2 | notion
  notionSubTab: "skus",
  r2Filters: {
    prefix: "",
    mediaType: "",
    linkStatus: "",
    search: "",
  },
  damState: {
    viewType: "gallery", // gallery | table | board
    activeCollectionId: "col_all",
    boardGroupBy: "review_status", // review_status | sku_id | asset_kind
    selectedKeys: [],
    peekKey: "",
    sort: "uploaded_at_desc",
    offset: 0,
    limit: 24,
    lastAuditId: "",
    assetKind: "",
    reviewStatus: "",
    qcStatus: "",
    tagId: "",
  },

  // 抽屉与定时器
  drawerVariantId: null,
  pollTimer: null,
  renderCallback: null,
};

export function safeGetStorage(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
export function safeSetStorage(key, val) {
  try { localStorage.setItem(key, val); } catch {}
}
export function safeRemoveStorage(key) {
  try { localStorage.removeItem(key); } catch {}
}

export function escHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function formatBytes(bytes = 0) {
  const n = Number(bytes || 0);
  if (n <= 0) return "云端直链";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatUsd(amount = 0) {
  return `$${Number(amount || 0).toFixed(2)}`;
}

export function estimateClientCostUsd(providerId, { duration = 5, count = 1, generateAudio = false } = {}) {
  const p = state.providers.find((x) => x.id === providerId);
  if (!p || !p.pricing) return 0;
  const n = Math.max(1, Number(count) || 1);
  let unitCost = Number(p.pricing.usd || 0);
  if (p.pricing.unit === "second") {
    const dur = Math.max(1, Number(duration) || 5);
    if (generateAudio && providerId.startsWith("fal:veo3.1")) unitCost *= 1.5;
    return Math.round(unitCost * dur * n * 1000) / 1000;
  }
  return Math.round(unitCost * n * 1000) / 1000;
}

export function showToast(msg, type = "info") {
  const host = document.getElementById("toastHost");
  if (!host) return;
  const el = document.createElement("div");
  el.className = `toast-item ${type === "error" ? "error" : type === "success" ? "success" : ""}`;
  el.textContent = msg;
  host.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

export function statusMeta(status) {
  switch (status) {
    case "locked":
      return { label: "✓ 已定稿", cls: "ws-badge-ok" };
    case "needs_tweak":
      return { label: "✎ 待微调", cls: "ws-badge-warn" };
    case "rejected":
      return { label: "✕ 已淘汰", cls: "ws-badge-err" };
    default:
      return { label: "候选版本", cls: "ws-badge" };
  }
}

export function takeRoleMeta(role) {
  switch (role) {
    case "primary":
      return { label: "★ 主选片段", cls: "ws-badge-ok" };
    case "audition":
      return { label: "◎ 试演片段", cls: "ws-badge-gold" };
    default:
      return { label: "候选片段", cls: "ws-badge" };
  }
}

export const SHOT_MODE_META = {
  ai_story: { id: "ai_story", shortLabel: "AI", label: "A 纯AI剧情", badgeCls: "ws-badge-gold" },
  live_relight: { id: "live_relight", shortLabel: "实拍融合", label: "B 实拍融合", badgeCls: "ws-badge-crimson" },
  hybrid_inpaint: { id: "hybrid_inpaint", shortLabel: "局部换物", label: "C 局部换物", badgeCls: "ws-badge-ok" },
};

export function getShotMode(shot) {
  const raw = String(shot?.shot_mode || "").trim();
  if (raw === "live_relight" || raw === "hybrid_inpaint" || raw === "ai_story") return raw;
  return "ai_story";
}

export function getShotGazeMode(shot) {
  const raw = String(shot?.gaze_mode || "").trim();
  return raw === "direct" ? "direct" : "off_camera";
}

export function getModelAngleGazeTag(modelObj, angleKey = "", url = "") {
  const tags = modelObj?.gaze_tags;
  if (tags && typeof tags === "object") {
    const byKey = angleKey ? tags[angleKey] : "";
    const byUrl = url ? tags[url] : "";
    const found = byKey || byUrl;
    if (found === "direct" || found === "off_camera") return found;
  }
  const probe = `${angleKey || ""} ${url || ""}`.toLowerCase();
  if (/(08_gaze_down|09_gaze_mirror_side|10_profile_candid|11_eyes_closed|gaze_down|mirror_side|profile_candid|eyes_closed|off_camera|look_away|candid|非直视|侧眸|垂眸|闭眼)/.test(probe)) {
    return "off_camera";
  }
  if (/(01_front|02_3quarter|03_profile|04_halfbody|direct_gaze|front_face|eye_contact|stare|直视|正面凝视)/.test(probe)) {
    return "direct";
  }
  return "off_camera";
}

export async function probeApiBackend() {
  if (window.location.protocol !== "http:" && window.location.protocol !== "https:") {
    state.apiDetected = false;
    return false;
  }
  try {
    const resp = await fetch(`${window.location.origin}/api/health`, { method: "GET" });
    if (!resp.ok) {
      state.apiDetected = false;
      return false;
    }
    const data = await resp.json();
    state.apiDetected = Boolean(data && data.ok);
    return state.apiDetected;
  } catch {
    state.apiDetected = false;
    return false;
  }
}

export async function apiCall(path, method = "GET", bodyObj = null) {
  const headers = { "Content-Type": "application/json" };
  if (state.token) headers["Authorization"] = `Bearer ${state.token}`;
  const resp = await fetch(`${window.location.origin}/api${path}`, {
    method,
    headers,
    body: bodyObj ? JSON.stringify(bodyObj) : undefined,
  });
  let data = {};
  try {
    data = await resp.json();
  } catch {
    data = {};
  }
  if (!resp.ok || data.ok === false) {
    const err = new Error(data.error || `请求失败 (HTTP ${resp.status})`);
    err.status = resp.status;
    err.data = data;
    throw err;
  }
  return data;
}

export function syncVideoViewMode() {
  const stg = ["prep", "storyboard", "shoot", "finish"].includes(state.videoStage)
    ? state.videoStage
    : "storyboard";
  state.videoStage = stg;
  const sub = ["graph", "takes"].includes(state.shootSubView) ? state.shootSubView : "graph";
  state.shootSubView = sub;
  state.videoViewMode = stg === "shoot" && sub === "graph" ? "graph" : "cards";
  return state.videoViewMode;
}

export function loadLocalDemoStore() {
  const raw = safeGetStorage("ws_creative_os_demo_v40");
  const src = raw ? (() => { try { return JSON.parse(raw); } catch { return null; } })() : null;
  const base = src || JSON.parse(JSON.stringify(INITIAL_SEED));

  state.skus = base.skus || INITIAL_SEED.skus;
  state.skuAssets = base.skuAssets || INITIAL_SEED.skuAssets;
  state.sceneAssets = base.sceneAssets || INITIAL_SEED.sceneAssets || [];
  state.projects = base.projects || INITIAL_SEED.projects;
  state.shots = base.shots || INITIAL_SEED.shots;
  state.variants = base.variants || INITIAL_SEED.variants;
  state.comments = base.comments || INITIAL_SEED.comments;
  state.jobs = base.jobs || [];
  state.models = base.models || INITIAL_SEED.models;
  state.presets = base.presets || INITIAL_SEED.presets;
  state.brandKnowledge = base.brandKnowledge || INITIAL_SEED.brandKnowledge || [];
  state.costSummary = base.costSummary || INITIAL_SEED.costSummary;
  state.activityLogs = Array.isArray(base.activityLogs) && base.activityLogs.length > 0 ? base.activityLogs : INITIAL_SEED.activityLogs || [];
  state.providers = INITIAL_SEED.providers;
}

export function saveLocalDemoStore() {
  if (state.cloudMode) return;
  safeSetStorage("ws_creative_os_demo_v40", JSON.stringify({
    skus: state.skus,
    skuAssets: state.skuAssets,
    sceneAssets: state.sceneAssets,
    projects: state.projects,
    shots: state.shots,
    variants: state.variants,
    comments: state.comments,
    jobs: state.jobs,
    models: state.models,
    presets: state.presets,
    brandKnowledge: state.brandKnowledge,
    costSummary: state.costSummary,
    activityLogs: state.activityLogs,
  }));
}

export function appendLocalActivity({ projectId, actor, actionType, targetType = "", targetId = "", summary, detail = {} }) {
  if (state.cloudMode) return;
  const item = {
    id: `act_local_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    project_id: projectId || state.activeProjectId,
    actor: actor || state.user?.username || "chris",
    action_type: actionType || "human_override",
    target_type: targetType,
    target_id: targetId,
    summary: summary || "",
    detail_json: typeof detail === "string" ? detail : JSON.stringify(detail || {}),
    created_at: new Date().toISOString(),
  };
  state.activityLogs = [item, ...(state.activityLogs || [])].slice(0, 80);
  saveLocalDemoStore();
}

export function getActiveSku() {
  if (state.activeSkuId === "ALL") return state.skus[0] || null;
  return state.skus.find((s) => s.id === state.activeSkuId) || state.skus[0] || null;
}

export function getSkuProjects(campaignType = "") {
  return state.projects.filter((p) => {
    const matchSku = state.activeSkuId === "ALL" || (p.sku_id || "WS-LIP-001") === state.activeSkuId;
    const matchType = !campaignType || (p.campaign_type || "video") === campaignType;
    return matchSku && matchType;
  });
}

export async function refreshWorkspace(targetProjectId = "") {
  const prevPid = state.activeProjectId;
  if (targetProjectId) state.activeProjectId = targetProjectId;
  if (state.cloudMode) {
    const qs = new URLSearchParams({
      sku_id: state.activeSkuId || "WS-LIP-001",
      project_id: state.activeProjectId || "",
    });
    const data = await apiCall(`/bootstrap?${qs.toString()}`);
    if (data.user) state.user = data.user;
    state.skus = data.skus || [];
    state.skuAssets = data.skuAssets || [];
    state.sceneAssets = data.sceneAssets || [];
    state.projects = data.projects || [];
    state.activeProjectId = data.activeProjectId;
    state.shots = data.shots || [];
    state.variants = data.variants || [];
    state.comments = data.comments || [];
    state.jobs = data.jobs || [];
    state.models = data.models || [];
    state.ciReports = data.ciReports || [];
    state.providers = data.providers || [];
    state.presets = data.presets || INITIAL_SEED.presets;
    state.brandKnowledge = data.brandKnowledge || [];
    state.knowledgeCategories = data.knowledgeCategories || [];
    state.costSummary = data.costSummary || { project_cost_usd: 0, today_team_cost_usd: 0, total_cost_usd: 0 };
    state.activityLogs = data.activityLogs || [];
    state.cloudStatus = data.cloudStatus || null;
    state.counts = data.counts || { notionAssets: 0, r2Objects: 0, knowledgeActive: 0, knowledgePending: 0 };

    if (prevPid !== state.activeProjectId) {
      state.graphState = null;
      state.remoteGraphNotice = "";
      state.liveLastSeq = 0;
      state.liveLastSyncedAt = "";
    }

    if (typeof data.latestActivitySeq === "number" && Number.isFinite(data.latestActivitySeq)) {
      state.liveLastSeq = data.latestActivitySeq;
    }
    if (data.server_time || data.serverTime) {
      state.liveLastSyncedAt = data.server_time || data.serverTime;
    }

    const activeProj = state.projects.find((p) => p.id === state.activeProjectId);
    state.graphRevision = Number(activeProj?.graph_revision || 1);
    if (activeProj) {
      if (activeProj.campaign_type === "image") state.activeImageProjectId = activeProj.id;
      else state.activeVideoProjectId = activeProj.id;
    }
  } else {
    loadLocalDemoStore();
  }
  if (state.renderCallback) state.renderCallback();
}

export async function loadAssetsOverview() {
  if (state.cloudMode) {
    const qs = new URLSearchParams({
      sku_id: state.activeSkuId || "",
      prefix: state.r2Filters.prefix || "",
      media_type: state.r2Filters.mediaType || "",
      link_status: state.r2Filters.linkStatus || "",
      q: state.r2Filters.search || "",
    });
    state.assetsOverview = await apiCall(`/assets/overview?${qs.toString()}`);
  } else {
    const allObjects = [
      ...state.skuAssets.map((a) => ({
        r2_key: a.r2_url.split(".r2.dev/")[1] || a.id,
        r2_url: a.r2_url,
        category: a.sku_id === "GLOBAL_VI" ? "brand_vi" : "sku",
        media_type: "image",
        size_bytes: 0,
        sku_id: a.sku_id === "GLOBAL_VI" ? "" : a.sku_id,
        project_id: "",
        link_status: a.sku_id === "GLOBAL_VI" ? "cataloged" : "linked",
        notes: a.title,
      })),
      ...state.variants.map((v) => ({
        r2_key: v.r2_url.split(".r2.dev/")[1] || v.id,
        r2_url: v.r2_url,
        category: "continuity_masters",
        media_type: "image",
        size_bytes: 0,
        sku_id: v.sku_id || "WS-LIP-001",
        project_id: v.project_id,
        link_status: "linked",
        notes: `${v.project_id} · ${v.shot_code} v${v.version}`,
      })),
    ];
    state.assetsOverview = {
      r2: {
        stats: { total: allObjects.length, linked: allObjects.length, cataloged: 4, orphan: 0, image: allObjects.length, video: 0, audio: 0, totalBytes: 0 },
        folders: [{ folder: "sku/", count: 6 }, { folder: "brand/vi/", count: 4 }, { folder: "drafts/", count: 4 }],
        objects: allObjects,
      },
      notion: {
        skus: state.skus,
        projects: state.projects,
        models: state.models,
        assets: [],
        references: [],
        worklogs: [],
        docs: [],
      },
    };
  }
  if (state.renderCallback) state.renderCallback();
}

export function toCanvasSafeUrl(url) {
  if (!url || !url.startsWith("http")) return url;
  if (state.cloudMode || state.apiDetected) {
    return `${window.location.origin}/api/r2/proxy?url=${encodeURIComponent(url)}`;
  }
  return url;
}

/**
 * 缩略图 URL 转换器：
 * 当 R2 公网域名使用自定义域（非 *.r2.dev）时，自动改写为 Cloudflare Image Transformations
 * /cdn-cgi/image/width=480,quality=80,format=auto/... 以显著压缩列表首屏体积；
 * 仍使用 *.r2.dev 或本地地址时原样返回，确保零破图。
 */
export function toThumbUrl(rawUrl, width = 480) {
  const src = String(rawUrl || "").trim();
  if (!src || !src.startsWith("http")) return src;
  if (src.includes("/cdn-cgi/image/") || src.includes("/api/r2/proxy")) return src;
  try {
    const u = new URL(src);
    const host = (u.hostname || "").toLowerCase();
    const isDefaultR2Dev = host.endsWith(".r2.dev") || host === "localhost" || host === "127.0.0.1";
    if (isDefaultR2Dev) return src;
    const cleanPath = u.pathname.startsWith("/") ? u.pathname : `/${u.pathname}`;
    const w = Math.max(80, Math.min(1920, Number(width) || 480));
    return `${u.origin}/cdn-cgi/image/width=${w},quality=80,format=auto${cleanPath}${u.search}`;
  } catch {
    return src;
  }
}

/**
 * 统一可播放视频流 URL（云端模式走 /api/r2/proxy 以获得 Range 206 + 正确 MIME + Edge Cache）
 */
export function toPlayableVideoUrl(rawUrl) {
  return toCanvasSafeUrl(rawUrl);
}

/**
 * Canvas 绘图与无污染像素读取专用同源 R2 代理 URL
 */
export function toProxyMediaUrl(r2Url) {
  const src = String(r2Url || "").trim();
  if (!src) return "";
  if (src.startsWith("data:") || src.startsWith("blob:") || src.startsWith("/api/r2/proxy")) return src;
  return toCanvasSafeUrl(src);
}

// ==================== v3.3 站内通用确认 / 表单弹窗（全面替代原生 prompt/confirm） ====================

let activeDialogResolver = null;
let activeDialogCleanup = null;

export function closeStudioDialog(result = null) {
  const modal = document.getElementById("studioDialogModal");
  if (modal) modal.classList.add("hidden");
  if (activeDialogCleanup) {
    activeDialogCleanup();
    activeDialogCleanup = null;
  }
  if (activeDialogResolver) {
    const fn = activeDialogResolver;
    activeDialogResolver = null;
    fn(result);
  }
}

/**
 * 站内确认弹窗，返回 Promise<boolean>（取消永远返回 false，不产生任何副作用）
 */
export function openStudioConfirm({
  title = "请确认操作",
  message = "",
  confirmText = "确认",
  cancelText = "取消",
  tone = "gold", // gold | crimson | surface
} = {}) {
  return new Promise((resolve) => {
    const modal = document.getElementById("studioDialogModal");
    if (!modal) return resolve(false);

    if (activeDialogResolver) closeStudioDialog(false);

    const titleEl = document.getElementById("studioDialogTitle");
    const descEl = document.getElementById("studioDialogDesc");
    const fieldsEl = document.getElementById("studioDialogFields");
    const errEl = document.getElementById("studioDialogError");
    const formEl = document.getElementById("studioDialogForm");
    const cancelBtn = document.getElementById("studioDialogCancelBtn");
    const closeBtn = document.getElementById("studioDialogCloseBtn");
    const submitBtn = document.getElementById("studioDialogSubmitBtn");

    titleEl.textContent = title;
    descEl.innerHTML = escHtml(message).replace(/\n/g, "<br/>");
    descEl.classList.toggle("hidden", !message);
    fieldsEl.innerHTML = "";
    errEl.classList.add("hidden");
    cancelBtn.textContent = cancelText;
    submitBtn.textContent = confirmText;
    submitBtn.className = `ws-btn ws-btn-sm ${tone === "crimson" ? "ws-btn-crimson" : tone === "surface" ? "ws-btn-surface" : "ws-btn-gold"}`;

    const onSubmit = (e) => {
      e.preventDefault();
      closeStudioDialog(true);
    };
    const onCancel = () => closeStudioDialog(false);
    const onBackdrop = (e) => {
      if (e.target === modal) closeStudioDialog(false);
    };

    formEl.addEventListener("submit", onSubmit);
    cancelBtn.addEventListener("click", onCancel);
    closeBtn.addEventListener("click", onCancel);
    modal.addEventListener("click", onBackdrop);

    activeDialogResolver = resolve;
    activeDialogCleanup = () => {
      formEl.removeEventListener("submit", onSubmit);
      cancelBtn.removeEventListener("click", onCancel);
      closeBtn.removeEventListener("click", onCancel);
      modal.removeEventListener("click", onBackdrop);
    };

    modal.classList.remove("hidden");
    submitBtn.focus();
  });
}

/**
 * 站内结构化表单弹窗，返回 Promise<Record<string, any> | null>（取消返回 null）
 * fields: [{ name, label, type: 'text'|'textarea'|'number'|'select'|'checkbox', value, placeholder, required, options: [{value,label}], min, max, step, rows }]
 */
export function openStudioForm({
  title = "填写信息",
  description = "",
  fields = [],
  submitText = "确定保存",
  cancelText = "取消",
  tone = "gold",
} = {}) {
  return new Promise((resolve) => {
    const modal = document.getElementById("studioDialogModal");
    if (!modal) return resolve(null);

    if (activeDialogResolver) closeStudioDialog(null);

    const titleEl = document.getElementById("studioDialogTitle");
    const descEl = document.getElementById("studioDialogDesc");
    const fieldsEl = document.getElementById("studioDialogFields");
    const errEl = document.getElementById("studioDialogError");
    const formEl = document.getElementById("studioDialogForm");
    const cancelBtn = document.getElementById("studioDialogCancelBtn");
    const closeBtn = document.getElementById("studioDialogCloseBtn");
    const submitBtn = document.getElementById("studioDialogSubmitBtn");

    titleEl.textContent = title;
    descEl.innerHTML = escHtml(description).replace(/\n/g, "<br/>");
    descEl.classList.toggle("hidden", !description);
    errEl.classList.add("hidden");
    cancelBtn.textContent = cancelText;
    submitBtn.textContent = submitText;
    submitBtn.className = `ws-btn ws-btn-sm ${tone === "crimson" ? "ws-btn-crimson" : tone === "surface" ? "ws-btn-surface" : "ws-btn-gold"}`;

    fieldsEl.innerHTML = fields
      .map((f, idx) => {
        const fid = `wsDlgField_${idx}`;
        const reqAttr = f.required ? "required" : "";
        if (f.type === "checkbox") {
          return `
            <label class="flex-row text-xs text-ivory" style="cursor:pointer;padding:6px 10px;border:1px solid var(--ws-border);border-radius:8px;background:var(--ws-bg-deep);">
              <input id="${fid}" name="${escHtml(f.name)}" type="checkbox" ${f.value ? "checked" : ""} />
              <span>${escHtml(f.label)}</span>
            </label>
          `;
        }
        if (f.type === "textarea") {
          return `
            <div>
              <label for="${fid}" class="ws-label">${escHtml(f.label)}${f.required ? " *" : ""}</label>
              <textarea id="${fid}" name="${escHtml(f.name)}" rows="${Number(f.rows || 3)}" class="ws-textarea" ${reqAttr} placeholder="${escHtml(f.placeholder || "")}">${escHtml(f.value ?? "")}</textarea>
            </div>
          `;
        }
        if (f.type === "select") {
          const opts = (f.options || [])
            .map((o) => {
              const val = typeof o === "object" ? o.value : o;
              const lbl = typeof o === "object" ? o.label : o;
              return `<option value="${escHtml(val)}" ${String(val) === String(f.value ?? "") ? "selected" : ""}>${escHtml(lbl)}</option>`;
            })
            .join("");
          return `
            <div>
              <label for="${fid}" class="ws-label">${escHtml(f.label)}${f.required ? " *" : ""}</label>
              <select id="${fid}" name="${escHtml(f.name)}" class="ws-select" ${reqAttr}>${opts}</select>
            </div>
          `;
        }
        const typeAttr = f.type === "number" ? "number" : "text";
        const numAttrs =
          typeAttr === "number"
            ? `${f.min !== undefined ? `min="${f.min}"` : ""} ${f.max !== undefined ? `max="${f.max}"` : ""} ${f.step !== undefined ? `step="${f.step}"` : ""}`
            : "";
        return `
          <div>
            <label for="${fid}" class="ws-label">${escHtml(f.label)}${f.required ? " *" : ""}</label>
            <input id="${fid}" name="${escHtml(f.name)}" type="${typeAttr}" class="ws-input" value="${escHtml(f.value ?? "")}" ${reqAttr} ${numAttrs} placeholder="${escHtml(f.placeholder || "")}" />
          </div>
        `;
      })
      .join("");

    const onSubmit = (e) => {
      e.preventDefault();
      errEl.classList.add("hidden");
      const out = {};
      for (let i = 0; i < fields.length; i++) {
        const f = fields[i];
        const el = document.getElementById(`wsDlgField_${i}`);
        if (!el) continue;
        if (f.type === "checkbox") {
          out[f.name] = Boolean(el.checked);
        } else if (f.type === "number") {
          const raw = el.value.trim();
          if (f.required && raw === "") {
            errEl.textContent = `请填写「${f.label}」`;
            errEl.classList.remove("hidden");
            el.focus();
            return;
          }
          out[f.name] = raw === "" ? null : Number(raw);
        } else {
          const val = el.value.trim();
          if (f.required && !val) {
            errEl.textContent = `请填写「${f.label}」`;
            errEl.classList.remove("hidden");
            el.focus();
            return;
          }
          out[f.name] = val;
        }
      }
      closeStudioDialog(out);
    };
    const onCancel = () => closeStudioDialog(null);
    const onBackdrop = (e) => {
      if (e.target === modal) closeStudioDialog(null);
    };

    formEl.addEventListener("submit", onSubmit);
    cancelBtn.addEventListener("click", onCancel);
    closeBtn.addEventListener("click", onCancel);
    modal.addEventListener("click", onBackdrop);

    activeDialogResolver = resolve;
    activeDialogCleanup = () => {
      formEl.removeEventListener("submit", onSubmit);
      cancelBtn.removeEventListener("click", onCancel);
      closeBtn.removeEventListener("click", onCancel);
      modal.removeEventListener("click", onBackdrop);
    };

    modal.classList.remove("hidden");
    const firstInput = fieldsEl.querySelector("input, textarea, select");
    if (firstInput) firstInput.focus();
    else submitBtn.focus();
  });
}

// ==================== v3.3 实时同步编辑态保护判定 ====================

export function isUserEditingOrModalOpen() {
  const modalIds = [
    "drawerBackdrop",
    "skuModal",
    "campaignModal",
    "jsonModal",
    "taskCenterModal",
    "studioDialogModal",
    "wsInpaintModal",
    "wsQrModal",
  ];
  for (const id of modalIds) {
    const el = document.getElementById(id);
    if (el && !el.classList.contains("hidden")) return true;
  }
  const active = document.activeElement;
  if (active && (active.tagName === "TEXTAREA" || active.tagName === "INPUT" || active.tagName === "SELECT")) {
    if (!active.closest(".topbar")) return true;
  }
  if (state.uiPrefs.batchGenOpen || state.uiPrefs.scriptPanelOpen) return true;
  if (
    state.uiPrefs?.graphInspectorOpen &&
    (state.graphState?.unsaved || (state.graphState?.dirtyNodeIds?.size || 0) > 0)
  ) {
    return true;
  }
  if (Object.keys(state.prepScriptDraftMap || {}).length > 0) return true;
  const hasDraft = Object.values(state.batchDraftPrompts || {}).some((v) => String(v || "").trim().length > 0);
  if (hasDraft) return true;
  return false;
}

// ==================== v3.3 前端图片可用性与纯黑图哨兵检测 ====================

export const mediaHealthCache = new Map(); // url -> 'ok' | 'broken' | 'black'

export function isMediaUrlKnownInvalid(url) {
  const key = String(url || "").trim();
  if (!key) return true;
  const st = mediaHealthCache.get(key);
  return st === "broken" || st === "black";
}

function analyzeImageElementPixels(imgEl) {
  try {
    const w = imgEl.naturalWidth || 0;
    const h = imgEl.naturalHeight || 0;
    if (w < 8 || h < 8) return "broken";
    const c = document.createElement("canvas");
    c.width = 16;
    c.height = 16;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(imgEl, 0, 0, 16, 16);
    const data = ctx.getImageData(0, 0, 16, 16).data;
    let sumLum = 0;
    let maxChan = 0;
    let opaqueCount = 0;
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a < 10) continue;
      opaqueCount++;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      sumLum += lum;
      if (r > maxChan) maxChan = r;
      if (g > maxChan) maxChan = g;
      if (b > maxChan) maxChan = b;
    }
    if (opaqueCount === 0) return "ok";
    const avgLum = sumLum / opaqueCount;
    if (avgLum < 3.5 && maxChan < 14) return "black";
    return "ok";
  } catch {
    return null; // 跨域 canvas tainted，无法直接采样
  }
}

function markInvalidMediaCard(imgEl, reason) {
  const rawUrl = imgEl.dataset.healthProbe || imgEl.getAttribute("src") || "";
  if (rawUrl) mediaHealthCache.set(rawUrl, reason);

  const card = imgEl.closest(".ref-pick-card, .media-card, .dam-gallery-card, .dam-board-card");
  if (card) {
    card.classList.add("is-invalid-media");
    card.dataset.mediaInvalid = reason;
    if (card.classList.contains("ref-pick-card")) {
      card.classList.remove("selected");
      card.setAttribute("aria-disabled", "true");
    }
    card.querySelectorAll("[data-block-when-invalid]").forEach((btn) => {
      btn.disabled = true;
      btn.title = reason === "black" ? "该素材疑似纯黑废图，禁止直接用作生成参考" : "该素材加载失败，请先核查原图";
    });
  }

  const host = imgEl.closest(".media-thumb-wrap, .ref-pick-card, .dam-gallery-thumb") || imgEl.parentElement;
  if (host && !host.querySelector(".ws-invalid-media-mask")) {
    const mask = document.createElement("div");
    mask.className = "ws-invalid-media-mask";
    mask.innerHTML = `<span class="ws-badge ws-badge-err">${reason === "black" ? "⚠ 素材无效 · 纯黑图" : "⚠ 素材无效 · 无法加载"}</span>`;
    host.appendChild(mask);
  }
}

/**
 * 为容器内带 [data-health-probe] 的 <img> 挂载破图与纯黑图检测哨兵
 */
export function attachMediaHealthProbes(rootEl) {
  if (!rootEl) return;
  rootEl.querySelectorAll("img[data-health-probe]").forEach((img) => {
    const rawUrl = img.dataset.healthProbe || img.getAttribute("src") || "";
    if (!rawUrl) return;

    const cached = mediaHealthCache.get(rawUrl);
    if (cached === "broken" || cached === "black") {
      markInvalidMediaCard(img, cached);
      return;
    }

    const inspectLoaded = () => {
      if (!img.naturalWidth) {
        markInvalidMediaCard(img, "broken");
        return;
      }
      const res = analyzeImageElementPixels(img);
      if (res === "black" || res === "broken") {
        markInvalidMediaCard(img, res);
      } else if (res === "ok") {
        mediaHealthCache.set(rawUrl, "ok");
      } else if ((state.cloudMode || state.apiDetected) && img.dataset.deepBlackProbe === "1") {
        // 对参考图选择器执行一次轻量同源代理像素采样，精准识别 R2 跨域纯黑废图
        const probeImg = new Image();
        probeImg.crossOrigin = "anonymous";
        probeImg.onload = () => {
          const r2Res = analyzeImageElementPixels(probeImg);
          if (r2Res === "black" || r2Res === "broken") {
            markInvalidMediaCard(img, r2Res);
            // 若该无效图已被误选进参考图列表，自动剔除
            if (state.selectedRefUrls.includes(rawUrl)) {
              state.selectedRefUrls = state.selectedRefUrls.filter((u) => u !== rawUrl);
            }
          } else {
            mediaHealthCache.set(rawUrl, "ok");
          }
        };
        probeImg.onerror = () => {};
        probeImg.src = toCanvasSafeUrl(rawUrl);
      }
    };

    img.addEventListener("error", () => markInvalidMediaCard(img, "broken"), { once: true });
    if (img.complete) {
      inspectLoaded();
    } else {
      img.addEventListener("load", inspectLoaded, { once: true });
    }
  });
}



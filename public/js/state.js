/**
 * 望舒 WangShu Creative OS v3.1 — 全局状态仓库与云端 API 客户端
 * 支持 v3.1 节点画布状态、Prompt 预设库、单片与团队成本估算、同源 R2 CORS 代理
 */

import { INITIAL_SEED } from "./demo_seed.js";

export const state = {
  cloudMode: false,
  apiDetected: false,
  token: "",
  user: null,
  activeTab: "sku", // sku | image | video | assets | engines
  videoViewMode: "cards", // cards | graph
  activeSkuId: "WS-LIP-001",
  activeImageProjectId: "IMG-WS001-KV1",
  activeVideoProjectId: "B02-B2_v3",
  activeProjectId: "B02-B2_v3",
  statusFilter: "all",

  // 主工作台核心数据
  skus: [],
  skuAssets: [],
  projects: [],
  shots: [],
  variants: [],
  comments: [],
  jobs: [],
  models: [],
  ciReports: [],
  providers: [],
  presets: [],
  costSummary: { project_cost_usd: 0, today_team_cost_usd: 0, total_cost_usd: 0 },
  cloudStatus: null,
  counts: { notionAssets: 0, r2Objects: 0 },

  // 视频节点画布状态（按项目缓存）
  graphState: null,
  graphRevision: 1,
  remoteGraphNotice: "",

  // 平面工坊交互状态
  selectedRefUrls: [],
  compositorBaseUrl: "",
  compositorViKey: "01_wangshu_wordmark_gold",

  // 视频工坊 AB 对比 & 粗剪连播状态 & 批量提示词草稿缓存
  compareIds: [],
  showComparePanel: false,
  selectedAudioJobId: "",
  batchDraftPrompts: {},

  // Live 实时导演监视器 & 人工介入优先权状态
  liveMonitorEnabled: true,
  liveLastSeq: 0,
  liveLastSyncedAt: "",
  liveSyncing: false,
  activityLogs: [],
  showActivityDrawer: true,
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
      return { label: "✓ 已锁定定稿", cls: "ws-badge-ok" };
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
      return { label: "★ 主 Take (FCP主轨)", cls: "ws-badge-ok" };
    case "audition":
      return { label: "◎ 试演集 (Audition)", cls: "ws-badge-gold" };
    default:
      return { label: "候选 Take", cls: "ws-badge" };
  }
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

export function loadLocalDemoStore() {
  const raw = safeGetStorage("ws_creative_os_demo_v31");
  const src = raw ? (() => { try { return JSON.parse(raw); } catch { return null; } })() : null;
  const base = src || JSON.parse(JSON.stringify(INITIAL_SEED));

  state.skus = base.skus || INITIAL_SEED.skus;
  state.skuAssets = base.skuAssets || INITIAL_SEED.skuAssets;
  state.projects = base.projects || INITIAL_SEED.projects;
  state.shots = base.shots || INITIAL_SEED.shots;
  state.variants = base.variants || INITIAL_SEED.variants;
  state.comments = base.comments || INITIAL_SEED.comments;
  state.jobs = base.jobs || [];
  state.models = base.models || INITIAL_SEED.models;
  state.presets = base.presets || INITIAL_SEED.presets;
  state.costSummary = base.costSummary || INITIAL_SEED.costSummary;
  state.activityLogs = Array.isArray(base.activityLogs) && base.activityLogs.length > 0 ? base.activityLogs : INITIAL_SEED.activityLogs || [];
  state.providers = INITIAL_SEED.providers;
}

export function saveLocalDemoStore() {
  if (state.cloudMode) return;
  safeSetStorage("ws_creative_os_demo_v31", JSON.stringify({
    skus: state.skus,
    skuAssets: state.skuAssets,
    projects: state.projects,
    shots: state.shots,
    variants: state.variants,
    comments: state.comments,
    jobs: state.jobs,
    models: state.models,
    presets: state.presets,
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
    state.skus = data.skus || [];
    state.skuAssets = data.skuAssets || [];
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
    state.costSummary = data.costSummary || { project_cost_usd: 0, today_team_cost_usd: 0, total_cost_usd: 0 };
    state.activityLogs = data.activityLogs || [];
    state.cloudStatus = data.cloudStatus || null;
    state.counts = data.counts || { notionAssets: 0, r2Objects: 0 };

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


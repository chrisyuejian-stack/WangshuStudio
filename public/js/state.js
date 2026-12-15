/**
 * 望舒 WangShu Creative OS v3.0 — 全局状态仓库与云端 API 客户端
 * 自动探测 /api/health：无论是线上 *.pages.dev、自定义域名，还是本地 wrangler pages dev，均自动接通真实 D1 + R2！
 */

import { INITIAL_SEED } from "./demo_seed.js";

export const state = {
  cloudMode: false,
  apiDetected: false,
  token: "",
  user: null,
  activeTab: "sku", // sku | image | video | assets | engines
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
  cloudStatus: null,
  counts: { notionAssets: 0, r2Objects: 0 },

  // 平面工坊交互状态
  selectedRefUrls: [],
  compositorBaseUrl: "",
  compositorViKey: "01_wangshu_wordmark_gold",

  // 视频工坊 AB 对比
  compareIds: [],
  showComparePanel: false,

  // 全域资产总览 (Notion × R2) 缓存与过滤条件
  assetsOverview: null,
  assetSubView: "r2", // r2 | notion
  notionSubTab: "skus", // skus | scripts | assets | models | refs | docs
  r2Filters: {
    prefix: "",
    mediaType: "",
    linkStatus: "",
    search: "",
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
  const data = await resp.json();
  if (!resp.ok || data.ok === false) {
    throw new Error(data.error || `请求失败 (HTTP ${resp.status})`);
  }
  return data;
}

export function loadLocalDemoStore() {
  const raw = safeGetStorage("ws_creative_os_demo_v3");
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
  state.providers = INITIAL_SEED.providers;
}

export function saveLocalDemoStore() {
  if (state.cloudMode) return;
  safeSetStorage("ws_creative_os_demo_v3", JSON.stringify({
    skus: state.skus,
    skuAssets: state.skuAssets,
    projects: state.projects,
    shots: state.shots,
    variants: state.variants,
    comments: state.comments,
    jobs: state.jobs,
    models: state.models,
  }));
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
    state.cloudStatus = data.cloudStatus || null;
    state.counts = data.counts || { notionAssets: 0, r2Objects: 0 };

    const activeProj = state.projects.find((p) => p.id === state.activeProjectId);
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
    // 离线回退拼装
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

export function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export function toCanvasSafeUrl(url) {
  if (!url || !url.startsWith("http")) return url;
  if (state.cloudMode || state.apiDetected) {
    return `${window.location.origin}/api/r2/proxy?url=${encodeURIComponent(url)}`;
  }
  return url;
}

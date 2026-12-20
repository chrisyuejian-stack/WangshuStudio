/**
 * 望舒 WangShu Creative OS v3.2 — 工作区 4：Notion-Style R2 × Notion 全域数字资产工作台
 * 功能矩阵：
 * - 智能业务集合（Smart Collections）+ 折叠 R2 物理目录树 + 自定义视图持久化
 * - 画廊 Gallery / 可编辑属性表 Table / 拖拽分栏看板 Board 三视图 + 全量分页（无 800 条上限）
 * - Notion 风格右侧属性抽屉（Side-Peek）：高定预览、行内属性编辑、QC 像素质检、上下游血缘跳转、Notion DB4 差异提示、导演过程流
 * - 底部悬浮批量操作条 + 规则先预览后执行弹窗 + 批量认领弹窗 + 一键撤销（零 window.prompt / window.confirm）
 * - 完整保留 Notion 6 大原生数据库透视子视图，云端 & 本地演示模式双轨无缝兼容
 */

import {
  state,
  escHtml,
  formatBytes,
  apiCall,
  showToast,
  loadAssetsOverview,
  refreshWorkspace,
  toThumbUrl,
  toPlayableVideoUrl,
  attachMediaHealthProbes,
} from "../state.js";

// ==================== 业务元数据与常量 ====================

const ASSET_KIND_OPTIONS = [
  { value: "packshot", label: "包装/白底 Packshot", short: "Packshot", cls: "ws-badge-gold" },
  { value: "handheld_ref", label: "手持比例基准", short: "手持基准", cls: "ws-badge-gold" },
  { value: "master", label: "母板 Master", short: "母板", cls: "ws-badge-ok" },
  { value: "video_take", label: "视频 Take", short: "视频Take", cls: "ws-badge-crimson" },
  { value: "frame", label: "关键帧 Frame", short: "关键帧", cls: "ws-badge" },
  { value: "vi", label: "透明品牌 VI", short: "品牌VI", cls: "ws-badge-gold" },
  { value: "audio", label: "音频 / 配音", short: "音频", cls: "ws-badge" },
  { value: "storyboard", label: "分镜 / 灵感", short: "分镜", cls: "ws-badge" },
  { value: "model_ref", label: "数字模特参考", short: "模特参考", cls: "ws-badge" },
];

const REVIEW_STATUS_OPTIONS = [
  { value: "待筛选", label: "待筛选", cls: "ws-badge", dot: "#988C7D" },
  { value: "方向对-待优化", label: "方向对-待优化", cls: "ws-badge-warn", dot: "#E5A93C" },
  { value: "已入选", label: "已入选", cls: "ws-badge-ok", dot: "#36B37E" },
  { value: "废弃", label: "废弃", cls: "ws-badge-err", dot: "#E25D66" },
];

const SORT_OPTIONS = [
  { value: "uploaded_desc", label: "按最新上传" },
  { value: "size_desc", label: "按体积降序" },
  { value: "version_desc", label: "按版本号降序" },
  { value: "key_asc", label: "按文件名 A→Z" },
];

const BUILTIN_COLLECTIONS = [
  {
    id: "builtin_all",
    title: "全部全域资产",
    icon: "✦",
    statKey: "total",
    filter: {},
  },
  {
    id: "builtin_black_frame",
    title: "黑帧 / 纯黑嫌疑",
    icon: "⚠",
    statKey: "black_frame",
    danger: true,
    filter: { qc_status: "black_frame" },
  },
  {
    id: "builtin_orphan",
    title: "孤儿待认领资产",
    icon: "◎",
    statKey: "orphan",
    warn: true,
    filter: { link_status: "orphan" },
  },
  {
    id: "builtin_handheld",
    title: "手持比例基准",
    icon: "✋",
    statKey: "handheld_ref",
    filter: { asset_kind: "handheld_ref" },
  },
  {
    id: "builtin_sku_vi",
    title: "SKU 基准包 & VI",
    icon: "▣",
    statKey: "sku_pack_vi",
    filter: { asset_kinds: "packshot,vi,handheld_ref" },
  },
  {
    id: "builtin_locked_master",
    title: "人工锁定母板",
    icon: "★",
    statKey: "manual_override",
    filter: { manual_override: "1" },
  },
  {
    id: "builtin_video_tree",
    title: "镜头版本树 & 视频",
    icon: "▶",
    statKey: "video_tree",
    filter: { asset_kinds: "video_take,frame,master" },
  },
  {
    id: "builtin_eliminated",
    title: "淘汰模特排查（只提示）",
    icon: "⚑",
    statKey: "eliminated_model_hit",
    danger: true,
    filter: { eliminated_model_hit: "1" },
  },
];

const RELATION_LABELS = {
  derived_from: "微调衍生自",
  reference_used: "引用参考图",
  frame_of: "首尾帧锚点",
  take_of: "视频 Take 来源",
  comp_of: "VI 合成自",
};

const DEFAULT_DEMO_TAGS = [
  { id: "tag_hero_kv", name: "主力 KV", color: "#DEBA76" },
  { id: "tag_handheld", name: "手持比例锁", color: "#36B37E" },
  { id: "tag_ru_campaign", name: "俄区投放", color: "#9E1B24" },
  { id: "tag_qc_check", name: "待质检复核", color: "#E5A93C" },
  { id: "tag_vi_gold", name: "香槟金 VI", color: "#C8A25B" },
];

let damKeyHandlerBound = false;
let overviewBackgroundFetched = false;

// ==================== 状态初始化与辅助函数 ====================

function emptyFilters() {
  return {
    prefix: "",
    asset_kind: "",
    asset_kinds: "",
    media_type: "",
    link_status: "",
    sku_id: "",
    project_id: "",
    review_status: "",
    qc_status: "",
    qc_status_not: "",
    manual_override: "",
    tag_id: "",
    eliminated_model_hit: "",
    include_drafts: false,
    q: "",
    sort: "uploaded_desc",
  };
}

function ensureDamState() {
  if (!state.damState || !state.damState.filters || !Array.isArray(state.damState.items)) {
    const prev = state.damState || {};
    state.damState = {
      initialized: false,
      loading: false,
      error: "",
      viewMode: prev.viewMode || prev.viewType || "gallery", // gallery | table | board
      boardGroupBy: prev.boardGroupBy || "review_status", // review_status | sku_id | asset_kind
      activeCollectionId: "builtin_all",
      activeViewId: "",
      filters: emptyFilters(),
      limit: Number(prev.limit || 24),
      offset: Number(prev.offset || 0),
      total: 0,
      items: [],
      stats: {},
      folders: [],
      collections: [],
      views: [],
      tags: [],
      rules: [],
      selectedKeys: Array.isArray(prev.selectedKeys) ? prev.selectedKeys : [],
      lastAuditId: prev.lastAuditId || "",
      lastAuditSummary: "",
      peekKey: prev.peekKey || "",
      peekLoading: false,
      peekDetail: null,
      peekDraftTags: null,
      modal: null,
      foldersExpanded: false,
      // 本地演示模式持久化缓存
      demoItems: null,
      demoTags: null,
      demoCollections: null,
      demoViews: null,
      demoHistory: [],
    };
  }
  return state.damState;
}

function safeColor(color) {
  const c = String(color || "").trim();
  return /^#[0-9a-fA-F]{3,8}$/.test(c) ? c : "#DEBA76";
}

function kindMeta(kind) {
  return ASSET_KIND_OPTIONS.find((x) => x.value === kind) || {
    value: kind || "",
    label: kind || "未分类",
    short: kind || "未分类",
    cls: "ws-badge",
  };
}

function reviewMeta(status) {
  return REVIEW_STATUS_OPTIONS.find((x) => x.value === status) || {
    value: status || "待筛选",
    label: status || "待筛选",
    cls: "ws-badge",
    dot: "#988C7D",
  };
}

function qcBadgeHtml(qcStatus) {
  if (qcStatus === "black_frame") {
    return `<span class="ws-badge ws-badge-err dam-qc-pill-black">⚠ 黑帧嫌疑</span>`;
  }
  if (qcStatus === "warning") {
    return `<span class="ws-badge ws-badge-warn">△ 画质异常</span>`;
  }
  if (qcStatus === "ok") {
    return `<span class="ws-badge ws-badge-ok">✓ QC 正常</span>`;
  }
  return `<span class="ws-badge">待质检</span>`;
}

function linkStatusBadge(st) {
  if (st === "linked") return `<span class="ws-badge ws-badge-ok">✓ 已关联</span>`;
  if (st === "cataloged") return `<span class="ws-badge ws-badge-gold">● 注册表/Notion</span>`;
  return `<span class="ws-badge ws-badge-warn">◎ 孤儿待认领</span>`;
}

// ==================== v4.5 语义标签辅助（眼神 / 视角） ====================

function isModelAssetItem(item) {
  if (!item) return false;
  const k = String(item.r2_key || "").toLowerCase();
  return item.category === "models" || item.asset_kind === "model_ref" || k.startsWith("models/");
}

function isProductOrPlateAssetItem(item) {
  if (!item) return false;
  const k = String(item.r2_key || "").toLowerCase();
  return (
    item.category === "sku" ||
    item.asset_kind === "packshot" ||
    item.asset_kind === "handheld_ref" ||
    k.startsWith("sku/") ||
    k.startsWith("live_plates/") ||
    k.startsWith("footage/")
  );
}

function inferDamGazeTag(item, ignoreExplicit = false) {
  if (!ignoreExplicit) {
    const explicit = String(item?.gaze_tag || "").trim();
    if (explicit === "off_camera" || explicit === "direct") return explicit;
  }
  const hay = [item?.r2_key, item?.display_title, item?.notes]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  if (
    /(off_camera|off-camera|08_gaze_down|09_gaze_mirror_side|09_gaze_mirror|10_profile_candid|11_eyes_closed|gaze_down|mirror_side|profile_candid|eyes_closed|05_profile|06_macro|07_macro|macro_|candid|looking_away|非直视)/.test(
      hay
    )
  ) {
    return "off_camera";
  }
  if (/(direct|01_front|02_3quarter|03_3quarter|04_halfbody_hand|04_halfbody|00_master|front|直视)/.test(hay)) {
    return "direct";
  }
  return "direct";
}

function inferDamViewTag(item, ignoreExplicit = false) {
  if (!ignoreExplicit) {
    const explicit = String(item?.view_tag || "").trim();
    if (explicit === "packshot" || explicit === "lifestyle" || explicit === "live_plate") return explicit;
  }
  const k = String(item?.r2_key || "").toLowerCase();
  const hay = [k, item?.asset_kind, item?.display_title, item?.category, item?.notes]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  if (k.startsWith("live_plates/") || k.startsWith("footage/") || /(live_plate|live-plate|footage|raw_plate|实拍底片)/.test(hay)) {
    return "live_plate";
  }
  if (item?.asset_kind === "handheld_ref" || /(handheld|lifestyle|scale-ref|scale_ref|手持|生活比例)/.test(hay)) {
    return "lifestyle";
  }
  return "packshot";
}

function damGazeLabel(tag) {
  return tag === "off_camera" ? "非直视" : "直视定场";
}

function damViewLabel(tag) {
  if (tag === "live_plate") return "实拍底片";
  if (tag === "lifestyle") return "生活比例";
  return "棚拍";
}

function semanticPillHtml(item) {
  if (!item) return "";
  if (isModelAssetItem(item)) {
    const g = inferDamGazeTag(item);
    const isOff = g === "off_camera";
    return `<span class="ws-badge ${isOff ? "ws-badge-ok" : ""}" title="v4.5 模特眼神语义标签">${escHtml(damGazeLabel(g))}</span>`;
  }
  if (isProductOrPlateAssetItem(item)) {
    const v = inferDamViewTag(item);
    const cls = v === "live_plate" ? "ws-badge-crimson" : v === "lifestyle" ? "ws-badge-ok" : "ws-badge-gold";
    return `<span class="ws-badge ${cls}" title="v4.5 产品/底片视角语义标签">${escHtml(damViewLabel(v))}</span>`;
  }
  if (item.gaze_tag === "off_camera" || item.gaze_tag === "direct") {
    const isOff = item.gaze_tag === "off_camera";
    return `<span class="ws-badge ${isOff ? "ws-badge-ok" : ""}" title="v4.5 眼神语义标签">${escHtml(damGazeLabel(item.gaze_tag))}</span>`;
  }
  if (item.view_tag === "packshot" || item.view_tag === "lifestyle" || item.view_tag === "live_plate") {
    const cls = item.view_tag === "live_plate" ? "ws-badge-crimson" : item.view_tag === "lifestyle" ? "ws-badge-ok" : "ws-badge-gold";
    return `<span class="ws-badge ${cls}" title="v4.5 视角语义标签">${escHtml(damViewLabel(item.view_tag))}</span>`;
  }
  return "";
}

async function saveR2ObjectSemanticTag(r2Key, fields) {
  const dam = ensureDamState();
  if (!r2Key) return;
  const payload = { target: "r2_object", r2_key: r2Key };
  if (Object.prototype.hasOwnProperty.call(fields, "gaze_tag")) {
    payload.gaze_tag = fields.gaze_tag;
  }
  if (Object.prototype.hasOwnProperty.call(fields, "view_tag")) {
    payload.view_tag = fields.view_tag;
  }

  try {
    if (state.cloudMode) {
      await apiCall("/assets/semantic-tag", "POST", payload);
    }
    const applyPatch = (obj) => {
      if (!obj) return;
      if (Object.prototype.hasOwnProperty.call(fields, "gaze_tag")) obj.gaze_tag = fields.gaze_tag;
      if (Object.prototype.hasOwnProperty.call(fields, "view_tag")) obj.view_tag = fields.view_tag;
    };
    applyPatch(dam.items.find((x) => x.r2_key === r2Key));
    if (dam.peekDetail?.asset?.r2_key === r2Key) applyPatch(dam.peekDetail.asset);
    if (Array.isArray(dam.demoItems)) applyPatch(dam.demoItems.find((x) => x.r2_key === r2Key));

    const descParts = [];
    if (Object.prototype.hasOwnProperty.call(fields, "gaze_tag")) {
      descParts.push(fields.gaze_tag ? `眼神：${damGazeLabel(fields.gaze_tag)}` : "眼神：恢复自动推断");
    }
    if (Object.prototype.hasOwnProperty.call(fields, "view_tag")) {
      descParts.push(fields.view_tag ? `视角：${damViewLabel(fields.view_tag)}` : "视角：恢复自动推断");
    }
    showToast(`已保存 v4.5 语义标签（${descParts.join(" · ") || "已更新"}）`, "success");
    renderAssetExplorer();
  } catch (err) {
    showToast(err.message || "保存语义标签失败", "error");
    renderAssetExplorer();
  }
}

function basenameOfKey(key) {
  const parts = String(key || "").split("/");
  return parts[parts.length - 1] || key || "未命名资产";
}

function isTransparentAsset(item) {
  const k = String(item?.r2_key || "").toLowerCase();
  return (
    item?.asset_kind === "vi" ||
    item?.category === "brand_vi" ||
    k.includes("transparent") ||
    k.includes("/vi/") ||
    k.includes("logo")
  );
}

function formatDuration(sec) {
  const n = Number(sec || 0);
  if (!n || Number.isNaN(n)) return "";
  return `${n.toFixed(1)}s`;
}

function parseJsonSafe(raw, fallback = {}) {
  if (!raw) return fallback;
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function formatTimeShort(ts) {
  if (!ts) return "-";
  return String(ts).slice(0, 16).replace("T", " ");
}

function hasActiveFilters(f) {
  return Boolean(
    f.prefix ||
      f.asset_kind ||
      f.asset_kinds ||
      f.media_type ||
      f.link_status ||
      f.sku_id ||
      f.project_id ||
      f.review_status ||
      f.qc_status ||
      f.qc_status_not ||
      f.manual_override ||
      f.tag_id ||
      f.eliminated_model_hit ||
      f.q
  );
}

// ==================== 本地演示模式数据合成与模拟后端 ====================

function ensureDemoDamData(dam) {
  if (dam.demoItems) return;

  dam.demoTags = DEFAULT_DEMO_TAGS.map((t) => ({ ...t }));
  dam.demoCollections = [];
  dam.demoViews = [];
  const items = [];
  const seenKeys = new Set();
  const nowIso = new Date().toISOString();

  const pushUnique = (item) => {
    if (!item.r2_key || seenKeys.has(item.r2_key)) return;
    seenKeys.add(item.r2_key);
    items.push(item);
  };

  // 1. SKU 官方资产与品牌透明 VI
  (state.skuAssets || []).forEach((a, idx) => {
    const key =
      (a.r2_url || "").includes(".r2.dev/")
        ? a.r2_url.split(".r2.dev/")[1]
        : `sku/${a.sku_id || "WS-LIP-001"}/${a.id || idx}.png`;
    const isVi = a.sku_id === "GLOBAL_VI" || String(a.role || "").includes("vi");
    const isHandheld =
      String(a.role || "").includes("handheld") ||
      String(a.title || "").includes("手持") ||
      key.toLowerCase().includes("handheld");
    const kind = isVi ? "vi" : isHandheld ? "handheld_ref" : "packshot";
    const itemTags = [];
    if (isVi) itemTags.push(dam.demoTags[4]);
    if (isHandheld) itemTags.push(dam.demoTags[1]);
    if (!isVi && idx === 0) itemTags.push(dam.demoTags[0]);

    pushUnique({
      r2_key: key,
      r2_url: a.r2_url,
      display_title: a.title || basenameOfKey(key),
      category: isVi ? "brand_vi" : "sku",
      asset_kind: kind,
      media_type: "image",
      size_bytes: 1240000 + idx * 185000,
      width: isVi ? 2048 : 1600,
      height: isVi ? 1024 : 2000,
      duration_sec: 0,
      sha256: `9f86d081884c7d659a2feaa0c55ad015${String(idx).padStart(4, "0")}`,
      sku_id: isVi ? "" : a.sku_id || "WS-LIP-001",
      project_id: "",
      shot_code: "",
      version: 1,
      model_code: "",
      review_status: "已入选",
      qc_status: "ok",
      qc_detail_json: JSON.stringify({ meanLuma: 142.4, stdLuma: 54.2, checkedAt: nowIso }),
      link_status: isVi ? "cataloged" : "linked",
      manual_override: isHandheld ? 1 : 0,
      is_missing: 0,
      notes: a.notes || a.title || "",
      uploaded_at: new Date(Date.now() - (idx + 2) * 3600 * 1000).toISOString(),
      notion_page_id: `demo-notion-sku-${idx}`,
      notion_url: "",
      notion_review_status: "已入选",
      tags: itemTags,
      relation_count: idx === 0 ? 2 : 0,
      eliminated_model_hit: 0,
    });
  });

  // 2. 分镜母板 Variants
  (state.variants || []).forEach((v, idx) => {
    const key =
      (v.r2_url || "").includes(".r2.dev/")
        ? v.r2_url.split(".r2.dev/")[1]
        : `masters/${v.project_id || "B02-B2_v3"}/${v.shot_code || "S01"}_v${v.version || 1}.png`;
    const revStatus =
      v.status === "locked"
        ? "已入选"
        : v.status === "needs_tweak"
        ? "方向对-待优化"
        : v.status === "rejected"
        ? "废弃"
        : "待筛选";
    const qcSt = v.qc_status || (idx === 2 ? "warning" : "ok");
    pushUnique({
      r2_key: key,
      r2_url: v.r2_url,
      display_title: `${v.project_id || "B02-B2_v3"} · ${v.shot_code || "S01"} v${v.version || 1}`,
      category: "continuity_masters",
      asset_kind: "master",
      media_type: "image",
      size_bytes: 1850000 + idx * 140000,
      width: 1080,
      height: 1920,
      duration_sec: 0,
      sha256: `a4b7c9e210948f2e8c0142a9d1e0742${String(idx).padStart(4, "0")}`,
      sku_id: v.sku_id || "WS-LIP-001",
      project_id: v.project_id || "B02-B2_v3",
      shot_code: v.shot_code || "S01",
      version: Number(v.version || 1),
      model_code: "EU-03",
      review_status: revStatus,
      qc_status: qcSt,
      qc_detail_json: JSON.stringify({
        meanLuma: qcSt === "warning" ? 21.8 : 118.5,
        stdLuma: qcSt === "warning" ? 11.2 : 47.9,
        engine: v.engine || "fal:flux-kontext-pro",
      }),
      link_status: "linked",
      manual_override: v.status === "locked" ? 1 : 0,
      is_missing: 0,
      notes: v.prompt ? String(v.prompt).slice(0, 120) : "",
      uploaded_at: v.created_at || new Date(Date.now() - idx * 1800 * 1000).toISOString(),
      notion_page_id: `demo-notion-var-${idx}`,
      notion_url: "",
      // 模拟第 1 条与 Notion 状态有差异以展示差异提示
      notion_review_status: idx === 1 ? "待筛选" : revStatus,
      tags: v.status === "locked" ? [dam.demoTags[0], dam.demoTags[2]] : [dam.demoTags[3]],
      relation_count: idx === 0 ? 1 : 0,
      eliminated_model_hit: 0,
    });
  });

  // 3. 视频/音频 Jobs
  (state.jobs || []).forEach((j, idx) => {
    if (!j.output_r2_url) return;
    const isAudio = j.output_r2_url.endsWith(".mp3") || j.output_r2_url.endsWith(".wav");
    const key = j.output_r2_url.includes(".r2.dev/")
      ? j.output_r2_url.split(".r2.dev/")[1]
      : `renders/${j.project_id || "B02-B2_v3"}/${j.shot_code || "S01"}_${idx}.${isAudio ? "mp3" : "mp4"}`;
    pushUnique({
      r2_key: key,
      r2_url: j.output_r2_url,
      display_title: `${j.project_id || "B02-B2_v3"} · ${j.shot_code || "S01"} (${j.engine || "Runway"})`,
      category: isAudio ? "audio" : "video_renders",
      asset_kind: isAudio ? "audio" : "video_take",
      media_type: isAudio ? "audio" : "video",
      size_bytes: isAudio ? 420000 : 8450000 + idx * 650000,
      width: isAudio ? 0 : 1080,
      height: isAudio ? 0 : 1920,
      duration_sec: isAudio ? 12.4 : 5.0,
      sha256: `d7e2f8a190bc34218a9f0c23e41b6a${String(idx).padStart(4, "0")}`,
      sku_id: "WS-LIP-001",
      project_id: j.project_id || "B02-B2_v3",
      shot_code: j.shot_code || "S01",
      version: 1,
      model_code: "EU-03",
      review_status: j.take_role === "primary" ? "已入选" : "待筛选",
      qc_status: "ok",
      qc_detail_json: JSON.stringify(
        isAudio ? { codec: "mp3", bitrateKbps: 192 } : { meanLuma: 109.4, stdLuma: 46.1, videoBps: 4850000 }
      ),
      link_status: "linked",
      manual_override: j.take_role === "primary" ? 1 : 0,
      is_missing: 0,
      notes: j.motion_prompt || "",
      uploaded_at: j.created_at || nowIso,
      notion_page_id: "",
      notion_url: "",
      notion_review_status: "",
      tags: [dam.demoTags[2]],
      relation_count: 1,
      eliminated_model_hit: 0,
    });
  });

  // 4. 在役签约数字模特参考（仅 EU-03 / EU-01 / AS-03）
  (state.models || []).forEach((m, idx) => {
    if (!m.primary_r2_url) return;
    const key = m.primary_r2_url.includes(".r2.dev/")
      ? m.primary_r2_url.split(".r2.dev/")[1]
      : `models/${m.code}/primary.png`;
    pushUnique({
      r2_key: key,
      r2_url: m.primary_r2_url,
      display_title: `${m.code} · ${m.title || "签约数字模特"}`,
      category: "models",
      asset_kind: "model_ref",
      media_type: "image",
      size_bytes: 2150000 + idx * 120000,
      width: 1536,
      height: 2048,
      duration_sec: 0,
      sha256: `e10adc3949ba59abbe56e057f20f88${String(idx).padStart(4, "0")}`,
      sku_id: "",
      project_id: "",
      shot_code: "",
      version: 1,
      model_code: m.code,
      review_status: "已入选",
      qc_status: "ok",
      qc_detail_json: JSON.stringify({ meanLuma: 136.0, stdLuma: 51.3 }),
      link_status: "cataloged",
      manual_override: 1,
      is_missing: 0,
      notes: m.code === "EU-03" ? "硬性锁脸：Smooth rounded natural chin with NO chin cleft" : m.title || "",
      uploaded_at: new Date(Date.now() - (idx + 8) * 3600 * 1000).toISOString(),
      notion_page_id: `demo-model-${m.code}`,
      notion_url: "",
      notion_review_status: "已入选",
      tags: [],
      relation_count: 0,
      eliminated_model_hit: 0,
    });
  });

  // 5. 演示样本：1 条孤儿未认领资产 + 1 条黑帧 QC 哨兵样本（用于完整演示 DAM 流程）
  const fallbackImg = items.find((i) => i.media_type === "image")?.r2_url || "";
  if (fallbackImg) {
    pushUnique({
      r2_key: "uploads/unclaimed/WS-LIP-001_handheld_draft_09.png",
      r2_url: fallbackImg,
      display_title: "WS-LIP-001 手持比例测试原图（待认领）",
      category: "uploads",
      asset_kind: "handheld_ref",
      media_type: "image",
      size_bytes: 1680400,
      width: 1440,
      height: 1800,
      duration_sec: 0,
      sha256: "7b34c91e02f1400aa192837465bcde01",
      sku_id: "",
      project_id: "",
      shot_code: "",
      version: 1,
      model_code: "",
      review_status: "待筛选",
      qc_status: "ok",
      qc_detail_json: JSON.stringify({ meanLuma: 129.2, stdLuma: 48.6 }),
      link_status: "orphan",
      manual_override: 0,
      is_missing: 0,
      notes: "从 R2 桶自动发现的孤儿对象，尚未归属 SKU",
      uploaded_at: new Date(Date.now() - 1200 * 1000).toISOString(),
      notion_page_id: "",
      notion_url: "",
      notion_review_status: "",
      tags: [dam.demoTags[1]],
      relation_count: 0,
      eliminated_model_hit: 0,
    });

    pushUnique({
      r2_key: "drafts/B02-B2_v3/S03_macro_v1_black_suspect.png",
      r2_url: fallbackImg,
      display_title: "B02-B2_v3 · S03 微距特写 v1（黑帧哨兵告警）",
      category: "continuity_masters",
      asset_kind: "master",
      media_type: "image",
      size_bytes: 18420,
      width: 1080,
      height: 1920,
      duration_sec: 0,
      sha256: "0000ff19a8c3420e9182736455aabbcc",
      sku_id: "WS-LIP-001",
      project_id: "B02-B2_v3",
      shot_code: "S03",
      version: 1,
      model_code: "EU-03",
      review_status: "待筛选",
      qc_status: "black_frame",
      qc_detail_json: JSON.stringify({
        meanLuma: 1.8,
        stdLuma: 0.9,
        reason: "Flux Kontext 安全过滤误杀疑似纯黑输出",
      }),
      link_status: "linked",
      manual_override: 0,
      is_missing: 0,
      notes: "疑似黑帧：建议改用 Luxury cosmetics editorial 100mm macro close-up portrait 安全词重绘",
      uploaded_at: new Date(Date.now() - 600 * 1000).toISOString(),
      notion_page_id: "",
      notion_url: "",
      notion_review_status: "",
      tags: [dam.demoTags[3]],
      relation_count: 0,
      eliminated_model_hit: 0,
    });
  }

  dam.demoItems = items;
}

function queryDemoDam(dam) {
  ensureDemoDamData(dam);
  const all = dam.demoItems || [];
  const f = dam.filters;

  const stats = {
    total: all.length,
    totalBytes: all.reduce((s, x) => s + Number(x.size_bytes || 0), 0),
    linked: all.filter((x) => x.link_status === "linked").length,
    cataloged: all.filter((x) => x.link_status === "cataloged").length,
    orphan: all.filter((x) => x.link_status === "orphan").length,
    black_frame: all.filter((x) => x.qc_status === "black_frame").length,
    qc_warning: all.filter((x) => x.qc_status === "warning").length,
    image: all.filter((x) => x.media_type === "image").length,
    video: all.filter((x) => x.media_type === "video").length,
    audio: all.filter((x) => x.media_type === "audio").length,
    handheld_ref: all.filter((x) => x.asset_kind === "handheld_ref").length,
    sku_pack_vi: all.filter((x) => ["packshot", "vi", "handheld_ref"].includes(x.asset_kind)).length,
    manual_override: all.filter((x) => Number(x.manual_override) === 1).length,
    video_tree: all.filter((x) => ["video_take", "frame", "master"].includes(x.asset_kind)).length,
    eliminated_model_hit: all.filter((x) => Number(x.eliminated_model_hit) === 1).length,
  };

  // 目录聚合
  const folderMap = new Map();
  all.forEach((x) => {
    const seg = String(x.r2_key || "").split("/")[0] || "root";
    const folder = `${seg}/`;
    folderMap.set(folder, (folderMap.get(folder) || 0) + 1);
  });
  const folders = Array.from(folderMap.entries())
    .map(([folder, count]) => ({ folder, count }))
    .sort((a, b) => b.count - a.count);

  const kindsSet = f.asset_kinds
    ? new Set(
        String(f.asset_kinds)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      )
    : null;

  let filtered = all.filter((item) => {
    const k = String(item.r2_key || "");
    const pfx = String(f.prefix || "");
    if (!f.include_drafts && !pfx.startsWith("drafts/") && !pfx.startsWith("archive/trash/")) {
      if (k.startsWith("drafts/") || k.startsWith("archive/trash/")) return false;
    }
    if (pfx && !k.startsWith(pfx)) return false;
    if (f.asset_kind && item.asset_kind !== f.asset_kind) return false;
    if (kindsSet && !kindsSet.has(item.asset_kind)) return false;
    if (f.media_type && item.media_type !== f.media_type) return false;
    if (f.link_status && item.link_status !== f.link_status) return false;
    if (f.sku_id && item.sku_id !== f.sku_id) return false;
    if (f.project_id && item.project_id !== f.project_id) return false;
    if (f.review_status && item.review_status !== f.review_status) return false;
    if (f.qc_status && item.qc_status !== f.qc_status) return false;
    if (f.qc_status_not && item.qc_status === f.qc_status_not) return false;
    if (f.manual_override === "1" && Number(item.manual_override) !== 1) return false;
    if (f.eliminated_model_hit === "1" && Number(item.eliminated_model_hit) !== 1) return false;
    if (f.tag_id && !(item.tags || []).some((t) => String(t.id) === String(f.tag_id))) return false;
    if (f.q) {
      const needle = f.q.toLowerCase();
      const hay = [
        item.r2_key,
        item.display_title,
        item.sku_id,
        item.project_id,
        item.shot_code,
        item.model_code,
        item.notes,
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });

  if (f.sort === "size_desc") {
    filtered.sort((a, b) => Number(b.size_bytes || 0) - Number(a.size_bytes || 0));
  } else if (f.sort === "version_desc") {
    filtered.sort((a, b) => Number(b.version || 0) - Number(a.version || 0));
  } else if (f.sort === "key_asc") {
    filtered.sort((a, b) => String(a.r2_key || "").localeCompare(String(b.r2_key || "")));
  } else {
    filtered.sort((a, b) => String(b.uploaded_at || "").localeCompare(String(a.uploaded_at || "")));
  }

  const total = filtered.length;
  const pageItems = filtered.slice(dam.offset, dam.offset + dam.limit);

  dam.total = total;
  dam.items = pageItems;
  dam.stats = stats;
  dam.folders = folders;
  dam.tags = dam.demoTags || [];
  dam.collections = dam.demoCollections || [];
  dam.views = dam.demoViews || [];
  dam.initialized = true;
  dam.loading = false;
  dam.error = "";
}

function buildDemoDetail(dam, r2Key) {
  ensureDemoDamData(dam);
  const all = dam.demoItems || [];
  const asset = all.find((x) => x.r2_key === r2Key) || dam.items.find((x) => x.r2_key === r2Key) || null;
  if (!asset) return null;

  const packshot = all.find((x) => x.asset_kind === "packshot" && x.r2_key !== r2Key);
  const master = all.find((x) => x.asset_kind === "master" && x.r2_key !== r2Key);
  const upstream =
    asset.asset_kind === "master" && packshot
      ? [{ r2_key: packshot.r2_key, r2_url: packshot.r2_url, display_title: packshot.display_title, relation_type: "reference_used" }]
      : [];
  const downstream =
    asset.asset_kind === "packshot" && master
      ? [{ r2_key: master.r2_key, r2_url: master.r2_url, display_title: master.display_title, relation_type: "derived_from" }]
      : [];

  return {
    ok: true,
    asset,
    tags: asset.tags || [],
    upstream,
    downstream,
    notionAsset: asset.notion_page_id
      ? {
          page_id: asset.notion_page_id,
          url: asset.notion_url || "",
          review_status: asset.notion_review_status || asset.review_status,
          title: asset.display_title,
        }
      : null,
    variant: null,
    job: null,
    activityLogs: (state.activityLogs || []).slice(0, 4),
  };
}

// ==================== 云端 & 本地统一 API 操作层 ====================

async function loadDamAssets({ resetOffset = false, silent = false } = {}) {
  const dam = ensureDamState();
  if (resetOffset) dam.offset = 0;

  if (!state.cloudMode) {
    queryDemoDam(dam);
    if (!state.assetsOverview) {
      await loadAssetsOverview();
    }
    renderAssetExplorer();
    return;
  }

  dam.loading = !silent;
  dam.error = "";
  if (!silent) renderAssetExplorer();

  try {
    const f = dam.filters;
    const qs = new URLSearchParams();
    const paramMap = {
      prefix: f.prefix,
      asset_kind: f.asset_kind,
      asset_kinds: f.asset_kinds,
      media_type: f.media_type,
      link_status: f.link_status,
      sku_id: f.sku_id,
      project_id: f.project_id,
      review_status: f.review_status,
      qc_status: f.qc_status,
      qc_status_not: f.qc_status_not,
      manual_override: f.manual_override,
      tag_id: f.tag_id,
      eliminated_model_hit: f.eliminated_model_hit,
      include_drafts: f.include_drafts ? "1" : "0",
      q: f.q,
      sort: f.sort,
      limit: String(dam.limit || 24),
      offset: String(dam.offset || 0),
    };
    Object.entries(paramMap).forEach(([k, v]) => {
      if (v !== undefined && v !== null && String(v) !== "") {
        qs.set(k, String(v));
      }
    });

    const res = await apiCall(`/assets/query?${qs.toString()}`);
    dam.total = Number(res.total || 0);
    dam.items = Array.isArray(res.items) ? res.items : [];
    dam.stats = res.stats || {};
    dam.folders = Array.isArray(res.folders) ? res.folders : [];
    dam.collections = Array.isArray(res.collections) ? res.collections : [];
    dam.views = Array.isArray(res.views) ? res.views : [];
    dam.tags = Array.isArray(res.tags) ? res.tags : [];
    dam.rules = Array.isArray(res.rules) ? res.rules : [];
    dam.offset = Number(res.offset ?? dam.offset ?? 0);
    dam.limit = Number(res.limit ?? dam.limit ?? 24);
    dam.initialized = true;
    dam.loading = false;

    // 同步清理已不在列表中的无效选中（保留跨页选中体验则不过度清理，仅确保是字符串数组）
    // 后台补拉一次 Notion 6 大库概览数据用于 KPI 汇总与 Notion 透视页签
    if (!state.assetsOverview && !overviewBackgroundFetched) {
      overviewBackgroundFetched = true;
      loadAssetsOverview().catch(() => {
        overviewBackgroundFetched = false;
      });
    }
  } catch (err) {
    dam.loading = false;
    dam.initialized = true;
    dam.error = err.message || "加载全域资产失败";
    showToast(dam.error, "error");
  }
  renderAssetExplorer();
}

async function openSidePeek(r2Key) {
  const dam = ensureDamState();
  if (!r2Key) return;
  dam.peekKey = r2Key;
  const cached = dam.items.find((x) => x.r2_key === r2Key) || null;
  dam.peekDetail = cached
    ? {
        asset: cached,
        tags: cached.tags || [],
        upstream: [],
        downstream: [],
        notionAsset: null,
        variant: null,
        job: null,
        activityLogs: [],
      }
    : null;
  dam.peekDraftTags = (cached?.tags || []).map((t) => String(t.id));
  dam.peekLoading = true;
  renderAssetExplorer();

  if (!state.cloudMode) {
    const detail = buildDemoDetail(dam, r2Key);
    dam.peekDetail = detail;
    dam.peekDraftTags = (detail?.tags || []).map((t) => String(t.id));
    dam.peekLoading = false;
    renderAssetExplorer();
    return;
  }

  try {
    const res = await apiCall(`/assets/detail?key=${encodeURIComponent(r2Key)}`);
    if (dam.peekKey !== r2Key) return;
    dam.peekDetail = res;
    const tagList = Array.isArray(res.tags) ? res.tags : res.asset?.tags || [];
    dam.peekDraftTags = tagList.map((t) => String(t.id));
    dam.peekLoading = false;
  } catch (err) {
    dam.peekLoading = false;
    showToast(`加载资产详情失败：${err.message}`, "error");
  }
  renderAssetExplorer();
}

function closeSidePeek() {
  const dam = ensureDamState();
  dam.peekKey = "";
  dam.peekDetail = null;
  dam.peekDraftTags = null;
  dam.peekLoading = false;
  renderAssetExplorer();
}

function stepSidePeek(delta) {
  const dam = ensureDamState();
  if (!dam.peekKey || !dam.items.length) return;
  const idx = dam.items.findIndex((x) => x.r2_key === dam.peekKey);
  if (idx < 0) return;
  const nextIdx = idx + delta;
  if (nextIdx < 0 || nextIdx >= dam.items.length) {
    showToast(delta < 0 ? "已是本页第 1 项资产" : "已是本页最后 1 项资产", "info");
    return;
  }
  openSidePeek(dam.items[nextIdx].r2_key);
}

async function executeBatchPatch(keys, patch, syncNotion = false, successLabel = "属性已更新") {
  const dam = ensureDamState();
  if (!Array.isArray(keys) || keys.length === 0) return;

  if (!state.cloudMode) {
    ensureDemoDamData(dam);
    const snapshot = [];
    const tagById = new Map((dam.demoTags || []).map((t) => [String(t.id), t]));
    keys.forEach((k) => {
      const item = dam.demoItems.find((x) => x.r2_key === k);
      if (!item) return;
      snapshot.push(JSON.parse(JSON.stringify(item)));
      if (patch.sku_id !== undefined) {
        item.sku_id = patch.sku_id;
        if (patch.sku_id) item.link_status = "linked";
      }
      if (patch.project_id !== undefined) item.project_id = patch.project_id;
      if (patch.asset_kind !== undefined) item.asset_kind = patch.asset_kind;
      if (patch.review_status !== undefined) {
        item.review_status = patch.review_status;
        if (syncNotion && item.notion_page_id) item.notion_review_status = patch.review_status;
      }
      if (patch.display_title !== undefined) item.display_title = patch.display_title;
      if (patch.notes !== undefined) item.notes = patch.notes;
      if (Array.isArray(patch.add_tags) && patch.add_tags.length) {
        const cur = new Map((item.tags || []).map((t) => [String(t.id), t]));
        patch.add_tags.forEach((tid) => {
          const found = tagById.get(String(tid));
          if (found) cur.set(String(tid), found);
        });
        item.tags = Array.from(cur.values());
      }
      if (Array.isArray(patch.remove_tags) && patch.remove_tags.length) {
        const rem = new Set(patch.remove_tags.map(String));
        item.tags = (item.tags || []).filter((t) => !rem.has(String(t.id)));
      }
    });
    const auditId = `demo_audit_${Date.now().toString(36)}`;
    dam.demoHistory.push({ audit_id: auditId, snapshot });
    dam.lastAuditId = auditId;
    dam.lastAuditSummary = `${successLabel}（${keys.length} 项）`;
    queryDemoDam(dam);
    if (dam.peekKey && keys.includes(dam.peekKey)) {
      dam.peekDetail = buildDemoDetail(dam, dam.peekKey);
      dam.peekDraftTags = (dam.peekDetail?.tags || []).map((t) => String(t.id));
    }
    showToast(`${successLabel}（已更新 ${keys.length} 项，支持一键撤销）`, "success");
    renderAssetExplorer();
    return;
  }

  try {
    const res = await apiCall("/assets/batch", "PATCH", {
      keys,
      patch,
      sync_notion: Boolean(syncNotion),
    });
    if (res.audit_id) {
      dam.lastAuditId = res.audit_id;
      dam.lastAuditSummary = `${successLabel}（${res.updated ?? keys.length} 项）`;
    }
    showToast(`${successLabel}：已更新 ${res.updated ?? keys.length} 项`, "success");
    await loadDamAssets({ silent: true });
    if (dam.peekKey && keys.includes(dam.peekKey)) {
      await openSidePeek(dam.peekKey);
    }
  } catch (err) {
    showToast(`批量更新失败：${err.message}`, "error");
  }
}

async function executeClaimBatch({ keys, sku_id, asset_kind, display_title, bind_as_sku_asset, sync_notion }) {
  const dam = ensureDamState();
  if (!keys.length || !sku_id) return;

  if (!state.cloudMode) {
    ensureDemoDamData(dam);
    const snapshot = [];
    keys.forEach((k) => {
      const item = dam.demoItems.find((x) => x.r2_key === k);
      if (!item) return;
      snapshot.push(JSON.parse(JSON.stringify(item)));
      item.sku_id = sku_id;
      item.link_status = "linked";
      if (asset_kind) item.asset_kind = asset_kind;
      if (display_title && keys.length === 1) item.display_title = display_title;
      if (sync_notion) {
        item.notion_page_id = item.notion_page_id || `demo-claimed-${Date.now()}`;
        item.notion_review_status = item.review_status;
      }
    });
    const auditId = `demo_claim_${Date.now().toString(36)}`;
    dam.demoHistory.push({ audit_id: auditId, snapshot });
    dam.lastAuditId = auditId;
    dam.lastAuditSummary = `批量认领至 ${sku_id}（${keys.length} 项）`;
    dam.selectedKeys = [];
    dam.modal = null;
    queryDemoDam(dam);
    showToast(`已成功认领 ${keys.length} 项资产归属至 ${sku_id}`, "success");
    renderAssetExplorer();
    return;
  }

  try {
    const res = await apiCall("/assets/claim-batch", "POST", {
      keys,
      sku_id,
      asset_kind,
      display_title: display_title || "",
      bind_as_sku_asset: Boolean(bind_as_sku_asset),
      sync_notion: Boolean(sync_notion),
    });
    if (res.audit_id) {
      dam.lastAuditId = res.audit_id;
      dam.lastAuditSummary = `批量认领至 ${sku_id}（${res.claimed ?? keys.length} 项）`;
    }
    dam.selectedKeys = [];
    dam.modal = null;
    const dupTip = res.skippedDuplicates ? `，跳过重复 ${res.skippedDuplicates} 项` : "";
    showToast(`批量认领完成：成功归属 ${res.claimed ?? keys.length} 项至 ${sku_id}${dupTip}`, "success");
    await refreshWorkspace();
    await loadDamAssets({ silent: true });
  } catch (err) {
    showToast(`批量认领失败：${err.message}`, "error");
  }
}

async function executeUndo() {
  const dam = ensureDamState();
  if (!dam.lastAuditId) return;

  if (!state.cloudMode) {
    const idx = dam.demoHistory.findIndex((h) => h.audit_id === dam.lastAuditId);
    if (idx >= 0) {
      const entry = dam.demoHistory.splice(idx, 1)[0];
      entry.snapshot.forEach((oldItem) => {
        const pos = dam.demoItems.findIndex((x) => x.r2_key === oldItem.r2_key);
        if (pos >= 0) dam.demoItems[pos] = oldItem;
      });
      dam.lastAuditId = "";
      dam.lastAuditSummary = "";
      queryDemoDam(dam);
      if (dam.peekKey) {
        dam.peekDetail = buildDemoDetail(dam, dam.peekKey);
        dam.peekDraftTags = (dam.peekDetail?.tags || []).map((t) => String(t.id));
      }
      showToast(`已撤销上次批量操作，恢复 ${entry.snapshot.length} 项资产状态`, "success");
      renderAssetExplorer();
    }
    return;
  }

  try {
    const res = await apiCall("/assets/undo", "POST", { audit_id: dam.lastAuditId });
    dam.lastAuditId = "";
    dam.lastAuditSummary = "";
    showToast(`撤销成功：已恢复 ${res.restored ?? 0} 项资产历史状态`, "success");
    await loadDamAssets({ silent: true });
    if (dam.peekKey) await openSidePeek(dam.peekKey);
  } catch (err) {
    showToast(`撤销操作失败：${err.message}`, "error");
  }
}

async function openRulesPreviewModal() {
  const dam = ensureDamState();
  dam.modal = { type: "rules", loading: true, data: null, executing: false };
  renderAssetExplorer();

  if (!state.cloudMode) {
    ensureDemoDamData(dam);
    const matched = dam.demoItems.filter((x) => x.link_status === "orphan" || x.qc_status === "black_frame");
    dam.modal = {
      type: "rules",
      loading: false,
      executing: false,
      data: {
        dry_run: true,
        matched_count: matched.length,
        applied_count: 0,
        preview: matched.map((m) => ({
          r2_key: m.r2_key,
          rule_name: m.qc_status === "black_frame" ? "黑帧自动标废提醒" : "路径 SKU 前缀自动归属",
          planned_patch:
            m.qc_status === "black_frame"
              ? { review_status: "废弃" }
              : { sku_id: "WS-LIP-001", asset_kind: "handheld_ref" },
        })),
      },
    };
    renderAssetExplorer();
    return;
  }

  try {
    const res = await apiCall("/assets/rules/apply", "POST", { dry_run: true });
    dam.modal = { type: "rules", loading: false, executing: false, data: res };
  } catch (err) {
    dam.modal = null;
    showToast(`规则预演失败：${err.message}`, "error");
  }
  renderAssetExplorer();
}

async function executeRulesApply() {
  const dam = ensureDamState();
  if (!dam.modal || dam.modal.type !== "rules") return;
  dam.modal.executing = true;
  renderAssetExplorer();

  if (!state.cloudMode) {
    const preview = dam.modal.data?.preview || [];
    const snapshot = [];
    preview.forEach((p) => {
      const item = dam.demoItems.find((x) => x.r2_key === p.r2_key);
      if (!item) return;
      snapshot.push(JSON.parse(JSON.stringify(item)));
      if (p.planned_patch?.sku_id) {
        item.sku_id = p.planned_patch.sku_id;
        item.link_status = "linked";
      }
      if (p.planned_patch?.asset_kind) item.asset_kind = p.planned_patch.asset_kind;
      if (p.planned_patch?.review_status) item.review_status = p.planned_patch.review_status;
    });
    const auditId = `demo_rules_${Date.now().toString(36)}`;
    dam.demoHistory.push({ audit_id: auditId, snapshot });
    dam.lastAuditId = auditId;
    dam.lastAuditSummary = `规则自动归类（${snapshot.length} 项）`;
    dam.modal = null;
    queryDemoDam(dam);
    showToast(`规则归类已执行：共更新 ${snapshot.length} 项（可一键撤销）`, "success");
    renderAssetExplorer();
    return;
  }

  try {
    const res = await apiCall("/assets/rules/apply", "POST", { dry_run: false });
    if (res.audit_id) {
      dam.lastAuditId = res.audit_id;
      dam.lastAuditSummary = `规则自动归类（${res.applied_count ?? 0} 项）`;
    }
    dam.modal = null;
    showToast(`规则自动归类完成：已更新 ${res.applied_count ?? 0} / ${res.matched_count ?? 0} 项`, "success");
    await loadDamAssets({ silent: true });
  } catch (err) {
    dam.modal.executing = false;
    showToast(`执行规则失败：${err.message}`, "error");
    renderAssetExplorer();
  }
}

async function executeBackfill(btn) {
  if (!state.cloudMode) {
    showToast("演示模式已模拟完成：血缘回填 2 条 · QC 抽检 6 项 · 黑帧嫌疑 1 项", "success");
    return;
  }
  const orig = btn.textContent;
  btn.disabled = true;
  btn.textContent = "正在回填血缘 & 质检...";
  try {
    const res = await apiCall("/assets/backfill", "POST", { run_qc_limit: 15 });
    showToast(
      `回填完成：血缘关系 ${res.relations_synced || 0} 条 · QC 抽检 ${res.qc_checked || 0} 项 · 黑帧告警 ${res.black_frames_found || 0} 项`,
      res.black_frames_found > 0 ? "info" : "success"
    );
    await loadDamAssets({ silent: true });
  } catch (err) {
    showToast(`回填与补跑 QC 失败：${err.message}`, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = orig;
  }
}

async function executeSaveCollection(title, icon) {
  const dam = ensureDamState();
  const cleanTitle = String(title || "").trim();
  if (!cleanTitle) return showToast("请输入智能集合名称", "error");
  const filterObj = {};
  Object.entries(dam.filters).forEach(([k, v]) => {
    if (k !== "sort" && v !== "" && v !== null && v !== undefined) filterObj[k] = v;
  });

  if (!state.cloudMode) {
    const id = `col_${Date.now().toString(36)}`;
    dam.demoCollections = [
      ...(dam.demoCollections || []),
      { id, title: cleanTitle, icon: icon || "✦", filter_json: JSON.stringify(filterObj) },
    ];
    dam.collections = dam.demoCollections;
    dam.activeCollectionId = id;
    dam.modal = null;
    showToast(`已保存智能集合「${cleanTitle}」`, "success");
    renderAssetExplorer();
    return;
  }

  try {
    await apiCall("/assets/collections", "POST", {
      title: cleanTitle,
      icon: icon || "✦",
      filter_json: filterObj,
    });
    dam.modal = null;
    showToast(`已保存智能集合「${cleanTitle}」`, "success");
    await loadDamAssets({ silent: true });
  } catch (err) {
    showToast(`保存集合失败：${err.message}`, "error");
  }
}

async function executeSaveView(title) {
  const dam = ensureDamState();
  const cleanTitle = String(title || "").trim();
  if (!cleanTitle) return showToast("请输入自定义视图名称", "error");
  const configObj = {
    view_type: dam.viewMode,
    boardGroupBy: dam.boardGroupBy,
    filters: { ...dam.filters },
  };

  if (!state.cloudMode) {
    const id = `view_${Date.now().toString(36)}`;
    dam.demoViews = [
      ...(dam.demoViews || []),
      { id, title: cleanTitle, view_type: dam.viewMode, config_json: JSON.stringify(configObj) },
    ];
    dam.views = dam.demoViews;
    dam.activeViewId = id;
    dam.modal = null;
    showToast(`已保存自定义视图「${cleanTitle}」`, "success");
    renderAssetExplorer();
    return;
  }

  try {
    await apiCall("/assets/views", "POST", {
      title: cleanTitle,
      view_type: dam.viewMode,
      config_json: configObj,
    });
    dam.modal = null;
    showToast(`已保存自定义视图「${cleanTitle}」`, "success");
    await loadDamAssets({ silent: true });
  } catch (err) {
    showToast(`保存视图失败：${err.message}`, "error");
  }
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("读取本地文件失败"));
    reader.readAsDataURL(file);
  });
}

async function executeLocalAssetUpload({ file, sku_id, folder, title, asset_role, sync_notion }) {
  const dam = ensureDamState();
  if (!file) {
    showToast("请先选择要上传的本地图片、视频或音频文件", "error");
    return;
  }
  const maxBytes = 20 * 1024 * 1024;
  if (file.size > maxBytes) {
    showToast("单个文件超过 20 MB 上限，请压缩后再通过网页直传", "error");
    return;
  }

  const cleanSku = sku_id && sku_id !== "ALL" ? sku_id : "";
  const cleanFolder =
    String(folder || "")
      .trim()
      .replace(/^\/+|\/+$/g, "") || (cleanSku ? `sku/${cleanSku}/refs` : "uploads/raw");
  const cleanTitle = String(title || "").trim() || file.name.replace(/\.[^.]+$/, "");

  const submitBtn = document.getElementById("modalUploadSubmitBtn");
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = "正在上传至 R2...";
  }

  try {
    const data_url = await readFileAsDataUrl(file);
    if (!state.cloudMode) {
      ensureDemoDamData(dam);
      const isVid = file.type.startsWith("video/");
      const isAud = file.type.startsWith("audio/");
      const r2Key = `${cleanFolder}/${Date.now()}_${file.name}`;
      dam.demoItems.unshift({
        r2_key: r2Key,
        r2_url: data_url,
        display_title: cleanTitle,
        category: cleanFolder.startsWith("brand/vi") ? "brand_vi" : "sku",
        asset_kind: asset_role || (isVid ? "video_take" : isAud ? "audio" : "packshot"),
        media_type: isVid ? "video" : isAud ? "audio" : "image",
        size_bytes: file.size,
        width: 0,
        height: 0,
        duration_sec: 0,
        sha256: "",
        sku_id: cleanSku,
        project_id: "",
        shot_code: "",
        version: 1,
        model_code: "",
        review_status: "待筛选",
        qc_status: "ok",
        qc_detail_json: "{}",
        link_status: cleanSku ? "linked" : "orphan",
        manual_override: 0,
        is_missing: 0,
        notes: cleanTitle,
        uploaded_at: new Date().toISOString(),
        notion_page_id: sync_notion ? `demo-upload-${Date.now()}` : "",
        notion_url: "",
        notion_review_status: sync_notion ? "待筛选" : "",
        tags: [],
        relation_count: 0,
        eliminated_model_hit: 0,
      });
      dam.modal = null;
      showToast(`演示模式：已将「${cleanTitle}」加入 R2 资产视图`, "success");
      await loadDamAssets({ resetOffset: true });
      return;
    }

    const res = await apiCall("/r2/upload", "POST", {
      data_url,
      filename: file.name,
      folder: cleanFolder,
      sku_id: cleanSku || "ALL",
      title: cleanTitle,
      asset_role: asset_role || "",
      sync_notion: Boolean(sync_notion),
    });

    dam.modal = null;
    if (res.qc_status === "black_frame") {
      showToast(`已上传至 R2，但 QC 哨兵检测到纯黑嫌疑：${res.qc_reason || "请核查原图"}`, "error");
    } else {
      showToast(`上传成功：${res.r2_key || cleanTitle} 已入库 R2${sync_notion ? " 并同步 Notion DB 4" : ""}`, "success");
    }
    await loadDamAssets({ resetOffset: true });
    if (asset_role) {
      await refreshWorkspace();
    }
  } catch (err) {
    showToast(`上传失败：${err.message}`, "error");
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = "↑ 立即上传至 R2";
    }
  }
}

function applySmartCollection(col) {
  const dam = ensureDamState();
  dam.activeCollectionId = col.id;
  dam.activeViewId = "";
  const parsed = col.filter || parseJsonSafe(col.filter_json, {});
  const keepSort = dam.filters.sort || "uploaded_desc";
  const needsDrafts =
    Boolean(parsed.include_drafts) ||
    col.id === "builtin_black" ||
    parsed.qc_status === "black_frame" ||
    String(parsed.prefix || "").startsWith("drafts/") ||
    String(parsed.prefix || "").startsWith("archive/trash/");
  dam.filters = {
    ...emptyFilters(),
    ...parsed,
    include_drafts: needsDrafts,
    sort: parsed.sort || keepSort,
  };
  loadDamAssets({ resetOffset: true });
}

function applySavedView(view) {
  const dam = ensureDamState();
  const cfg = parseJsonSafe(view.config_json, {});
  dam.activeViewId = view.id;
  dam.activeCollectionId = "";
  dam.viewMode = view.view_type || cfg.view_type || "gallery";
  if (cfg.boardGroupBy) dam.boardGroupBy = cfg.boardGroupBy;
  dam.filters = {
    ...emptyFilters(),
    ...(cfg.filters || {}),
  };
  loadDamAssets({ resetOffset: true });
}

// ==================== 主入口渲染 ====================

export function renderAssetExplorer() {
  const host = document.getElementById("viewAssetExplorer");
  if (!host) return;

  const dam = ensureDamState();
  ensureKeyboardShortcutBound();

  // 初次进入工作区时加载数据
  if (!dam.initialized && !dam.loading) {
    loadDamAssets({ resetOffset: false });
    if (state.cloudMode) {
      host.innerHTML = `<div class="ws-panel text-muted" style="padding:36px;text-align:center;">正在初始化 Notion × Cloudflare R2 全域数字资产工作台...</div>`;
      return;
    }
  }

  const notion = state.assetsOverview?.notion || {
    skus: state.skus || [],
    projects: state.projects || [],
    models: state.models || [],
    assets: [],
    references: [],
    worklogs: [],
    docs: [],
  };

  host.innerHTML = `
    <div class="stack-lg dam-workspace-root">
      ${renderTopKpiAndToolbar(dam, notion)}
      ${state.assetSubView === "notion" ? renderNotionDatabasesSection(notion) : renderDamWorkbench(dam)}
      ${renderBulkActionBar(dam)}
      ${dam.peekKey ? renderSidePeek(dam) : ""}
      ${dam.modal ? renderActiveModal(dam) : ""}
    </div>
  `;

  bindAssetExplorerEvents();
  attachMediaHealthProbes(host);
}

// ==================== 1. 顶部 KPI 与统一动作栏 ====================

function renderTopKpiAndToolbar(dam, notion) {
  const st = dam.stats || {};
  const totalCount = Number(st.total ?? dam.total ?? 0);
  const totalBytes = Number(st.totalBytes ?? st.total_bytes ?? 0);
  const linkedCount = Number(st.linked ?? 0);
  const catalogedCount = Number(st.cataloged ?? 0);
  const orphanCount = Number(st.orphan ?? 0);
  const blackCount = Number(st.black_frame ?? st.qc_black ?? 0);
  const warnCount = Number(st.qc_warning ?? st.warning ?? 0);

  return `
    <div class="ws-panel stack-md dam-header-panel">
      <div class="flex-row justify-between flex-wrap" style="gap:14px;">
        <div>
          <div class="flex-row flex-wrap" style="gap:8px;">
            <h2 style="font-size:20px;">Notion × Cloudflare R2 全域数字资产工作台</h2>
            <span class="ws-badge ws-badge-gold">DAM v3.2</span>
            ${dam.loading ? `<span class="ws-badge">同步刷新中...</span>` : ""}
          </div>
          <p class="text-xs text-muted" style="margin-top:4px;">
            类 Notion 多维资产中台：智能业务集合 · 画廊/表格/拖拽看板三视图 · 像素级黑帧 QC 哨兵 · 上下游血缘追溯 · 批量认领与一键撤销。
          </p>
        </div>
        <div class="flex-row flex-wrap" style="gap:8px;">
          <button type="button" class="ws-btn ws-btn-gold ws-btn-sm" id="openDamUploadModalBtn">↑ 上传本地素材</button>
          <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="reindexR2Btn">↻ 扫描 R2 全桶对账</button>
          <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="rulesApplyPreviewBtn">⚡ 规则自动归类（先预览）</button>
          <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="backfillQcBtn">🔍 血缘回填 &amp; 补跑 QC</button>
          <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="syncAllNotionBtn">⇄ 同步 Notion 6 大库</button>
        </div>
      </div>

      <div class="ws-grid-kpi">
        <div class="ws-panel-subtle dam-kpi-card" data-kpi-collection="builtin_all">
          <div class="text-xxs text-muted">R2 全域总资产</div>
          <div class="dam-kpi-val">${totalCount} <span class="text-xxs text-muted">${formatBytes(totalBytes)}</span></div>
          <div class="text-xxs text-muted">${st.image || 0} 图 · ${st.video || 0} 视 · ${st.audio || 0} 音</div>
        </div>
        <div class="ws-panel-subtle dam-kpi-card" data-kpi-link="linked">
          <div class="text-xxs text-muted">✓ 已关联 SKU / 企划</div>
          <div class="dam-kpi-val" style="color:#93E6BE;">${linkedCount}</div>
          <div class="text-xxs text-muted">含注册表/Notion 资产 ${catalogedCount} 项</div>
        </div>
        <div class="ws-panel-subtle dam-kpi-card" data-kpi-collection="builtin_orphan">
          <div class="text-xxs text-muted">◎ 孤儿待认领</div>
          <div class="dam-kpi-val" style="color:#F8D38A;">${orphanCount}</div>
          <div class="text-xxs text-muted">点击筛选并一键批量归属 SKU</div>
        </div>
        <div class="ws-panel-subtle dam-kpi-card ${blackCount > 0 ? "is-kpi-danger" : ""}" data-kpi-collection="builtin_black_frame">
          <div class="text-xxs text-muted">⚠ 黑帧 / 异常嫌疑</div>
          <div class="dam-kpi-val" style="color:${blackCount > 0 ? "#F5A3A9" : "#93E6BE"};">${blackCount}</div>
          <div class="text-xxs text-muted">画质警告 ${warnCount} 项 · 点击排查</div>
        </div>
        <div class="ws-panel-subtle dam-kpi-card" data-kpi-subview="notion">
          <div class="text-xxs text-muted">Notion 6 大库镜像汇总</div>
          <div class="text-xs text-gold" style="font-weight:700;margin-top:6px;">
            ${notion.skus.length} SKU · ${notion.projects.length} 企划 · ${notion.assets.length} 素材 · ${notion.models.length} 模特
          </div>
          <div class="text-xxs text-muted" style="margin-top:3px;">参考 ${notion.references.length} · 文档/日志 ${notion.docs.length + notion.worklogs.length}</div>
        </div>
      </div>

      <!-- 主视角切换：融合资产库 vs Notion 6 大原生数据库 -->
      <div class="flex-row justify-between flex-wrap" style="border-top:1px solid var(--ws-border);padding-top:12px;gap:10px;">
        <div class="flex-row flex-wrap">
          <button type="button" class="ws-btn ${state.assetSubView !== "notion" ? "ws-btn-gold" : "ws-btn-surface"}" data-asset-subview="r2">
            ▣ R2 × Notion 融合资产库（类 Notion 视图） (${totalCount})
          </button>
          <button type="button" class="ws-btn ${state.assetSubView === "notion" ? "ws-btn-gold" : "ws-btn-surface"}" data-asset-subview="notion">
            ⊞ Notion 6 大原生数据库透视
          </button>
        </div>

        ${
          dam.lastAuditId
            ? `<div class="flex-row flex-wrap dam-undo-chip">
                <span class="text-xxs text-gold">最近批量操作：${escHtml(dam.lastAuditSummary || "已记录审计快照")}</span>
                <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-dam-undo="1">↩ 撤销上次操作</button>
              </div>`
            : ""
        }
      </div>
    </div>
  `;
}

// ==================== 2. R2 × Notion 类 Notion 主工作台 ====================

function renderDamWorkbench(dam) {
  return `
    <div class="dam-layout">
      ${renderDamSidebar(dam)}
      <div class="stack-md" style="min-width:0;">
        ${renderDamToolbarAndFilters(dam)}
        ${
          dam.error
            ? `<div class="ws-panel text-xs" style="border-color:rgba(226,93,102,0.55);color:#F5A3A9;">⚠ ${escHtml(dam.error)}</div>`
            : ""
        }
        ${renderDamMainContent(dam)}
        ${renderDamPagination(dam)}
      </div>
    </div>
  `;
}

function renderDamSidebar(dam) {
  const st = dam.stats || {};
  const f = dam.filters;

  // 合并内置集合与后端自定义集合（避免同名重复）
  const builtinTitles = new Set(BUILTIN_COLLECTIONS.map((c) => c.title));
  const customCollections = (dam.collections || []).filter(
    (c) => !c.is_builtin && !builtinTitles.has(c.title)
  );

  const getColCount = (col) => {
    if (!col.statKey) return "";
    const v = st[col.statKey];
    return v !== undefined && v !== null ? String(v) : "";
  };

  return `
    <aside class="ws-panel stack-md dam-sidebar">
      <div class="stack-sm">
        <div class="flex-row justify-between">
          <span class="text-xs text-gold" style="font-weight:700;letter-spacing:0.04em;">SMART COLLECTIONS · 智能集合</span>
        </div>

        <div class="stack-sm" style="gap:4px;">
          ${BUILTIN_COLLECTIONS.map((col) => {
            const cnt = getColCount(col);
            const active = dam.activeCollectionId === col.id;
            const pillCls = col.danger && Number(cnt) > 0
              ? "dam-col-count is-danger"
              : col.warn && Number(cnt) > 0
              ? "dam-col-count is-warn"
              : "dam-col-count";
            return `
              <button type="button" class="dam-col-item ${active ? "active" : ""}" data-dam-collection="${escHtml(col.id)}">
                <span class="dam-col-label">
                  <span class="dam-col-icon">${escHtml(col.icon)}</span>
                  <span>${escHtml(col.title)}</span>
                </span>
                ${cnt !== "" ? `<span class="${pillCls}">${escHtml(cnt)}</span>` : ""}
              </button>`;
          }).join("")}
        </div>

        ${
          customCollections.length > 0
            ? `<div class="dam-sidebar-divider"></div>
               <div class="text-xxs text-muted" style="padding:0 6px;">我的自定义集合</div>
               <div class="stack-sm" style="gap:4px;">
                 ${customCollections
                   .map(
                     (col) => `
                     <button type="button" class="dam-col-item ${dam.activeCollectionId === String(col.id) ? "active" : ""}" data-dam-custom-col="${escHtml(col.id)}">
                       <span class="dam-col-label">
                         <span class="dam-col-icon">${escHtml(col.icon || "✦")}</span>
                         <span>${escHtml(col.title)}</span>
                       </span>
                     </button>`
                   )
                   .join("")}
               </div>`
            : ""
        }

        <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" id="openSaveCollectionBtn" style="width:100%;margin-top:4px;border-style:dashed;">
          + 保存当前筛选为集合
        </button>
      </div>

      ${
        (dam.views || []).length > 0
          ? `<div class="dam-sidebar-divider"></div>
             <div class="stack-sm" style="gap:4px;">
               <div class="text-xxs text-muted" style="padding:0 6px;">已保存视图 (Saved Views)</div>
               ${dam.views
                 .map(
                   (vw) => `
                   <button type="button" class="dam-col-item ${dam.activeViewId === String(vw.id) ? "active" : ""}" data-dam-saved-view="${escHtml(vw.id)}">
                     <span class="dam-col-label">
                       <span class="dam-col-icon">${vw.view_type === "table" ? "≡" : vw.view_type === "board" ? "▥" : "▣"}</span>
                       <span>${escHtml(vw.title)}</span>
                     </span>
                   </button>`
                 )
                 .join("")}
             </div>`
          : ""
      }

      <div class="dam-sidebar-divider"></div>

      <!-- 折叠的 R2 物理目录树（辅助入口） -->
      <details class="dam-folder-details" id="damFolderDetails" ${dam.foldersExpanded || f.prefix ? "open" : ""}>
        <summary class="dam-folder-summary">
          <span>R2 物理目录树（辅助入口）</span>
          <span class="text-xxs text-muted">${(dam.folders || []).length}</span>
        </summary>
        <div class="stack-sm" style="gap:3px;margin-top:8px;">
          <button type="button" class="folder-item ${!f.prefix ? "active" : ""}" data-r2-prefix="">
            <span>全部目录 (Root)</span>
            <span class="text-xxs">${st.total ?? dam.total ?? 0}</span>
          </button>
          ${(dam.folders || [])
            .map((fd) => {
              const folderPath = fd.folder || fd.prefix || "";
              return `
                <button type="button" class="folder-item ${f.prefix === folderPath ? "active" : ""}" data-r2-prefix="${escHtml(folderPath)}">
                  <span class="mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(folderPath)}</span>
                  <span class="text-xxs">${escHtml(fd.count ?? 0)}</span>
                </button>`;
            })
            .join("")}
        </div>
      </details>
    </aside>
  `;
}

function renderDamToolbarAndFilters(dam) {
  const f = dam.filters;
  const pageKeys = (dam.items || []).map((x) => x.r2_key);
  const allPageSelected = pageKeys.length > 0 && pageKeys.every((k) => dam.selectedKeys.includes(k));
  const showReset = hasActiveFilters(f);

  return `
    <div class="ws-panel stack-sm dam-toolbar-panel">
      <!-- 行 1：视图切换 + 分组 + 排序 + 保存视图 -->
      <div class="flex-row justify-between flex-wrap" style="gap:10px;">
        <div class="flex-row flex-wrap" style="gap:8px;">
          <div class="dam-view-tabs" role="tablist">
            <button type="button" class="dam-view-tab ${dam.viewMode === "gallery" ? "active" : ""}" data-dam-view="gallery">▣ 画廊 Gallery</button>
            <button type="button" class="dam-view-tab ${dam.viewMode === "table" ? "active" : ""}" data-dam-view="table">≡ 属性表格 Table</button>
            <button type="button" class="dam-view-tab ${dam.viewMode === "board" ? "active" : ""}" data-dam-view="board">▥ 看板分组 Board</button>
          </div>

          ${
            dam.viewMode === "board"
              ? `<select id="damBoardGroupBy" class="ws-select dam-compact-select" title="看板分组维度">
                  <option value="review_status" ${dam.boardGroupBy === "review_status" ? "selected" : ""}>分组：按审片状态</option>
                  <option value="sku_id" ${dam.boardGroupBy === "sku_id" ? "selected" : ""}>分组：按 SKU</option>
                  <option value="asset_kind" ${dam.boardGroupBy === "asset_kind" ? "selected" : ""}>分组：按资产类型</option>
                </select>`
              : ""
          }
        </div>

        <div class="flex-row flex-wrap" style="gap:8px;">
          <select id="damSortSelect" class="ws-select dam-compact-select" title="排序方式">
            ${SORT_OPTIONS.map(
              (o) => `<option value="${escHtml(o.value)}" ${f.sort === o.value ? "selected" : ""}>${escHtml(o.label)}</option>`
            ).join("")}
          </select>
          <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" id="openSaveViewBtn">☆ 保存视图</button>
        </div>
      </div>

      <!-- 行 2：多维度筛选栏 -->
      <div class="dam-filter-bar">
        <div class="dam-search-box">
          <input id="damSearchInput" type="text" class="ws-input" value="${escHtml(f.q)}" placeholder="搜索文件名、R2 路径、SKU、镜头号、备注..." />
          <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="damSearchBtn">筛选</button>
        </div>

        <select id="damFilterMedia" class="ws-select dam-compact-select">
          <option value="">全部媒体类型</option>
          <option value="image" ${f.media_type === "image" ? "selected" : ""}>图片 (Image)</option>
          <option value="video" ${f.media_type === "video" ? "selected" : ""}>视频 (Video)</option>
          <option value="audio" ${f.media_type === "audio" ? "selected" : ""}>音频 (Audio)</option>
        </select>

        <select id="damFilterKind" class="ws-select dam-compact-select">
          <option value="">全部资产类型</option>
          ${ASSET_KIND_OPTIONS.map(
            (o) => `<option value="${escHtml(o.value)}" ${f.asset_kind === o.value ? "selected" : ""}>${escHtml(o.label)}</option>`
          ).join("")}
        </select>

        <select id="damFilterReview" class="ws-select dam-compact-select">
          <option value="">全部审片状态</option>
          ${REVIEW_STATUS_OPTIONS.map(
            (o) => `<option value="${escHtml(o.value)}" ${f.review_status === o.value ? "selected" : ""}>${escHtml(o.label)}</option>`
          ).join("")}
        </select>

        <select id="damFilterQc" class="ws-select dam-compact-select">
          <option value="">全部 QC 状态</option>
          <option value="ok" ${f.qc_status === "ok" ? "selected" : ""}>✓ 像素正常 (ok)</option>
          <option value="black_frame" ${f.qc_status === "black_frame" ? "selected" : ""}>⚠ 黑帧嫌疑 (black_frame)</option>
          <option value="warning" ${f.qc_status === "warning" ? "selected" : ""}>△ 画质警告 (warning)</option>
        </select>

        <select id="damFilterSku" class="ws-select dam-compact-select">
          <option value="">全部 SKU</option>
          ${(state.skus || [])
            .map((s) => `<option value="${escHtml(s.id)}" ${f.sku_id === s.id ? "selected" : ""}>${escHtml(s.code || s.id)} · ${escHtml(s.name_zh || "")}</option>`)
            .join("")}
        </select>

        <select id="damFilterTag" class="ws-select dam-compact-select">
          <option value="">全部标签</option>
          ${(dam.tags || [])
            .map((t) => `<option value="${escHtml(t.id)}" ${String(f.tag_id) === String(t.id) ? "selected" : ""}># ${escHtml(t.name)}</option>`)
            .join("")}
        </select>

        <label class="dam-drafts-toggle" title="默认隐藏 drafts/ 草稿与 archive/trash/ 废图目录，勾选后按需显示">
          <input type="checkbox" class="dam-checkbox" id="damIncludeDraftsChk" ${f.include_drafts ? "checked" : ""} />
          <span>显示 drafts/ 与 archive/trash/</span>
        </label>

        ${
          showReset
            ? `<button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" id="damResetFiltersBtn">✕ 清空筛选</button>`
            : ""
        }
      </div>

      <!-- 行 3：本页全选与结果计数条 -->
      <div class="flex-row justify-between flex-wrap dam-result-meta">
        <label class="flex-row text-xs" style="cursor:pointer;user-select:none;">
          <input type="checkbox" class="dam-checkbox" id="damSelectAllPageChk" ${allPageSelected ? "checked" : ""} />
          <span>全选本页 (${dam.items.length} 项)</span>
        </label>
        <div class="flex-row flex-wrap text-xxs text-muted" style="gap:10px;">
          ${!f.include_drafts && !String(f.prefix || "").startsWith("drafts/") && !String(f.prefix || "").startsWith("archive/trash/") ? `<span class="ws-badge">已隐藏 drafts/ · archive/trash/</span>` : ""}
          ${f.prefix ? `<span class="ws-badge ws-badge-gold mono">目录: ${escHtml(f.prefix)}</span>` : ""}
          ${f.asset_kinds ? `<span class="ws-badge ws-badge-gold">组合类型: ${escHtml(f.asset_kinds)}</span>` : ""}
          ${f.eliminated_model_hit === "1" ? `<span class="ws-badge ws-badge-err">淘汰模特审计只读排查</span>` : ""}
          <span>共匹配 <strong class="text-ivory">${dam.total}</strong> 项 · 点击任意资产卡片打开右侧 Notion 属性抽屉</span>
        </div>
      </div>
    </div>
  `;
}

function renderDamMainContent(dam) {
  if (dam.loading && dam.items.length === 0) {
    return `<div class="ws-panel text-xs text-muted" style="text-align:center;padding:48px;">正在从云端索引库检索全域资产...</div>`;
  }

  if (!dam.items || dam.items.length === 0) {
    const isElimCheck = dam.filters.eliminated_model_hit === "1";
    return `
      <div class="ws-panel stack-sm" style="text-align:center;padding:48px 24px;">
        <div style="font-size:24px;">${isElimCheck ? "✓" : "◌"}</div>
        <div class="text-ivory" style="font-weight:600;">
          ${isElimCheck ? "合规通过：未检出任何已淘汰数字模特的残留资产" : "当前筛选条件下暂无匹配的资产"}
        </div>
        <div class="text-xs text-muted">
          ${
            isElimCheck
              ? "望舒当前全部在线资产均遵循在役模特白名单（EU-03 / EU-01 / AS-03）。"
              : "可尝试清空筛选条件、勾选「显示 drafts/ 与 archive/trash/」、切换左侧智能集合，或点击顶部「↻ 扫描 R2 全桶对账」。"
          }
        </div>
      </div>
    `;
  }

  if (dam.viewMode === "table") return renderDamTable(dam);
  if (dam.viewMode === "board") return renderDamBoard(dam);
  return renderDamGallery(dam);
}

// ==================== 3A. 画廊视图 Gallery ====================

function renderDamGallery(dam) {
  const selectedSet = new Set(dam.selectedKeys);

  return `
    <div class="dam-gallery-grid">
      ${dam.items
        .map((item) => {
          const isSelected = selectedSet.has(item.r2_key);
          const isPeek = dam.peekKey === item.r2_key;
          const isBlack = item.qc_status === "black_frame";
          const isAlpha = isTransparentAsset(item);
          const rev = reviewMeta(item.review_status);
          const kMeta = kindMeta(item.asset_kind);
          const title = item.display_title || item.notes || basenameOfKey(item.r2_key);
          const notionDiff =
            item.notion_review_status &&
            item.review_status &&
            item.notion_review_status !== item.review_status;

          return `
            <article class="dam-card dam-gallery-card ${isBlack ? "is-qc-black" : ""} ${isSelected ? "is-selected" : ""} ${isPeek ? "is-active-peek" : ""}" data-dam-open-peek="${escHtml(item.r2_key)}">
              <div class="dam-card-media dam-gallery-thumb ${item.media_type === "video" ? "aspect-9-16" : "aspect-4-5"} ${isAlpha ? "alpha-checker contain-mode" : ""}">
                ${
                  item.media_type === "video"
                    ? `<div class="ws-video-lazy-wrap">
                         <video data-src="${escHtml(toPlayableVideoUrl(item.r2_url))}" muted playsinline preload="none"></video>
                         <button type="button" class="ws-video-play-overlay" data-dam-lazy-play="1" data-stop-peek="1" title="点击加载并播放视频流">
                           <span class="ws-video-play-circle">▶</span>
                           <span class="ws-video-play-label">点击播放${item.duration_sec ? ` · ${escHtml(formatDuration(item.duration_sec))}` : ""}</span>
                         </button>
                       </div>`
                    : item.media_type === "audio"
                    ? `<div class="dam-audio-thumb">
                         <div class="dam-audio-icon">♪</div>
                         <span class="ws-badge ws-badge-gold">音频资产${item.duration_sec ? ` · ${escHtml(formatDuration(item.duration_sec))}` : ""}</span>
                       </div>`
                    : `<img src="${escHtml(toThumbUrl(item.r2_url, 480))}" alt="${escHtml(title)}" data-health-probe="${escHtml(item.r2_url)}" loading="lazy" decoding="async" />`
                }

                <div class="dam-card-overlay-top">
                  <label class="dam-card-check-wrap" data-stop-peek="1" title="勾选以批量操作">
                    <input type="checkbox" class="dam-checkbox" data-dam-select-key="${escHtml(item.r2_key)}" ${isSelected ? "checked" : ""} />
                  </label>
                  <div class="flex-row" style="gap:4px;flex-wrap:wrap;justify-content:flex-end;">
                    ${isBlack || item.qc_status === "warning" ? qcBadgeHtml(item.qc_status) : ""}
                    ${Number(item.manual_override) === 1 ? `<span class="ws-badge badge-human-override">★ 锁定</span>` : ""}
                  </div>
                </div>

                ${
                  item.sku_id || item.shot_code
                    ? `<div class="dam-card-overlay-bottom">
                         <span class="mono">${escHtml([item.sku_id, item.shot_code ? `${item.shot_code}${item.version ? ` v${item.version}` : ""}` : ""].filter(Boolean).join(" · "))}</span>
                         <span>${item.width && item.height ? `${escHtml(item.width)}×${escHtml(item.height)}` : escHtml(formatBytes(item.size_bytes))}</span>
                       </div>`
                    : ""
                }
              </div>

              <div class="dam-card-body">
                <div class="dam-card-title" title="${escHtml(title)}">${escHtml(title)}</div>
                <div class="text-xxs mono text-muted dam-card-key" title="${escHtml(item.r2_key)}">${escHtml(item.r2_key)}</div>

                <div class="flex-row flex-wrap" style="gap:5px;">
                  <span class="ws-badge ${rev.cls}">${escHtml(rev.label)}</span>
                  <span class="ws-badge ${kMeta.cls}">${escHtml(kMeta.short)}</span>
                  ${semanticPillHtml(item)}
                  ${item.link_status === "orphan" ? `<span class="ws-badge ws-badge-warn">孤儿</span>` : ""}
                  ${item.model_code ? `<span class="ws-badge">${escHtml(item.model_code)}</span>` : ""}
                </div>

                ${
                  (item.tags || []).length > 0
                    ? `<div class="flex-row flex-wrap" style="gap:4px;">
                         ${item.tags
                           .slice(0, 4)
                           .map(
                             (t) =>
                               `<span class="dam-tag-pill" style="--tag-c:${safeColor(t.color)};">${escHtml(t.name)}</span>`
                           )
                           .join("")}
                       </div>`
                    : ""
                }

                <div class="dam-card-footer">
                  <span class="text-xxs text-muted">${escHtml(formatBytes(item.size_bytes))}</span>
                  <div class="flex-row" style="gap:6px;">
                    ${Number(item.relation_count || 0) > 0 ? `<span class="text-xxs text-gold" title="上下游血缘关系数">☍ ${escHtml(item.relation_count)}</span>` : ""}
                    ${
                      notionDiff
                        ? `<span class="text-xxs" style="color:#F8D38A;" title="D1 审片状态与 Notion DB4 不一致">⚠ Notion差异</span>`
                        : item.notion_page_id
                        ? `<span class="text-xxs" style="color:#93E6BE;">Notion ✓</span>`
                        : `<span class="text-xxs text-muted">未入Notion</span>`
                    }
                  </div>
                </div>
              </div>
            </article>
          `;
        })
        .join("")}
    </div>
  `;
}

// ==================== 3B. 属性表格视图 Table ====================

function renderDamTable(dam) {
  const selectedSet = new Set(dam.selectedKeys);
  const pageKeys = dam.items.map((x) => x.r2_key);
  const allChecked = pageKeys.length > 0 && pageKeys.every((k) => selectedSet.has(k));

  return `
    <div class="ws-panel dam-table-wrap" style="padding:0;overflow-x:auto;">
      <table class="dam-table">
        <thead>
          <tr>
            <th style="width:38px;text-align:center;">
              <input type="checkbox" class="dam-checkbox" id="damTableSelectAll" ${allChecked ? "checked" : ""} />
            </th>
            <th style="min-width:260px;">资产名称与路径</th>
            <th style="min-width:140px;">所属 SKU</th>
            <th style="min-width:145px;">资产类型</th>
            <th style="min-width:145px;">审片状态</th>
            <th style="min-width:115px;">QC 质检</th>
            <th style="min-width:130px;">标签 &amp; 规格</th>
            <th style="min-width:110px;">Notion / 血缘</th>
            <th style="width:76px;">检视</th>
          </tr>
        </thead>
        <tbody>
          ${dam.items
            .map((item) => {
              const isSelected = selectedSet.has(item.r2_key);
              const isBlack = item.qc_status === "black_frame";
              const isAlpha = isTransparentAsset(item);
              const title = item.display_title || item.notes || basenameOfKey(item.r2_key);
              const notionDiff =
                item.notion_review_status &&
                item.review_status &&
                item.notion_review_status !== item.review_status;

              return `
                <tr class="dam-table-row ${isBlack ? "is-qc-black-row" : ""} ${isSelected ? "is-selected-row" : ""} ${dam.peekKey === item.r2_key ? "is-active-peek-row" : ""}">
                  <td style="text-align:center;">
                    <input type="checkbox" class="dam-checkbox" data-dam-select-key="${escHtml(item.r2_key)}" ${isSelected ? "checked" : ""} />
                  </td>
                  <td>
                    <div class="dam-table-asset-cell" data-dam-open-peek="${escHtml(item.r2_key)}">
                      <div class="dam-table-thumb ${isAlpha ? "alpha-checker" : ""}">
                        ${
                          item.media_type === "video"
                            ? `<span class="text-gold" title="点击打开侧栏播放视频">▶</span>`
                            : item.media_type === "audio"
                            ? `<span class="text-gold">♪</span>`
                            : `<img src="${escHtml(toThumbUrl(item.r2_url, 160))}" alt="${escHtml(title)}" loading="lazy" decoding="async" />`
                        }
                      </div>
                      <div style="min-width:0;">
                        <div class="text-xs text-ivory dam-table-title" title="${escHtml(title)}">${escHtml(title)}</div>
                        <div class="text-xxs mono text-muted dam-table-key" title="${escHtml(item.r2_key)}">${escHtml(item.r2_key)}</div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <select class="dam-inline-select" data-inline-key="${escHtml(item.r2_key)}" data-inline-field="sku_id">
                      <option value="">未归属 (孤儿)</option>
                      ${(state.skus || [])
                        .map(
                          (s) =>
                            `<option value="${escHtml(s.id)}" ${item.sku_id === s.id ? "selected" : ""}>${escHtml(s.code || s.id)}</option>`
                        )
                        .join("")}
                      ${
                        item.sku_id && !(state.skus || []).some((s) => s.id === item.sku_id)
                          ? `<option value="${escHtml(item.sku_id)}" selected>${escHtml(item.sku_id)}</option>`
                          : ""
                      }
                    </select>
                  </td>
                  <td>
                    <select class="dam-inline-select" data-inline-key="${escHtml(item.r2_key)}" data-inline-field="asset_kind">
                      <option value="">未分类</option>
                      ${ASSET_KIND_OPTIONS.map(
                        (o) =>
                          `<option value="${escHtml(o.value)}" ${item.asset_kind === o.value ? "selected" : ""}>${escHtml(o.short)}</option>`
                      ).join("")}
                    </select>
                  </td>
                  <td>
                    <select class="dam-inline-select dam-status-select" data-inline-key="${escHtml(item.r2_key)}" data-inline-field="review_status">
                      ${REVIEW_STATUS_OPTIONS.map(
                        (o) =>
                          `<option value="${escHtml(o.value)}" ${(item.review_status || "待筛选") === o.value ? "selected" : ""}>${escHtml(o.label)}</option>`
                      ).join("")}
                    </select>
                  </td>
                  <td>
                    <div class="stack-sm" style="gap:3px;">
                      <div>${qcBadgeHtml(item.qc_status)}</div>
                      <div class="text-xxs text-muted">${item.width && item.height ? `${escHtml(item.width)}×${escHtml(item.height)}` : item.duration_sec ? escHtml(formatDuration(item.duration_sec)) : "-"}</div>
                    </div>
                  </td>
                  <td>
                    <div class="stack-sm" style="gap:4px;">
                      <div class="flex-row flex-wrap" style="gap:3px;">
                        ${semanticPillHtml(item)}
                        ${(item.tags || [])
                          .slice(0, 3)
                          .map(
                            (t) =>
                              `<span class="dam-tag-pill" style="--tag-c:${safeColor(t.color)};">${escHtml(t.name)}</span>`
                          )
                          .join("")}
                      </div>
                      <div class="text-xxs text-muted">${escHtml(formatBytes(item.size_bytes))}</div>
                    </div>
                  </td>
                  <td>
                    <div class="stack-sm" style="gap:3px;">
                      ${
                        notionDiff
                          ? `<span class="ws-badge ws-badge-warn">⚠ 状态差异</span>`
                          : item.notion_page_id
                          ? `<span class="ws-badge ws-badge-ok">Notion ✓</span>`
                          : `<span class="text-xxs text-muted">未同步</span>`
                      }
                      ${Number(item.relation_count || 0) > 0 ? `<span class="text-xxs text-gold">☍ 血缘 ${escHtml(item.relation_count)}</span>` : ""}
                    </div>
                  </td>
                  <td>
                    <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-dam-open-peek="${escHtml(item.r2_key)}">抽屉 →</button>
                  </td>
                </tr>
              `;
            })
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

// ==================== 3C. 拖拽看板分组视图 Board ====================

function renderDamBoard(dam) {
  const groupBy = dam.boardGroupBy || "review_status";
  const selectedSet = new Set(dam.selectedKeys);

  let columns = [];
  if (groupBy === "review_status") {
    columns = REVIEW_STATUS_OPTIONS.map((o) => ({
      value: o.value,
      title: o.label,
      dot: o.dot,
      items: [],
    }));
  } else if (groupBy === "sku_id") {
    columns = [
      { value: "", title: "未归属 SKU (孤儿)", dot: "#E5A93C", items: [] },
      ...(state.skus || []).map((s) => ({
        value: s.id,
        title: `${s.code || s.id} · ${s.name_zh || ""}`,
        dot: "#DEBA76",
        items: [],
      })),
    ];
    const known = new Set(columns.map((c) => c.value));
    dam.items.forEach((it) => {
      const k = it.sku_id || "";
      if (!known.has(k)) {
        known.add(k);
        columns.push({ value: k, title: k, dot: "#988C7D", items: [] });
      }
    });
  } else {
    columns = [
      ...ASSET_KIND_OPTIONS.map((o) => ({
        value: o.value,
        title: o.label,
        dot: "#DEBA76",
        items: [],
      })),
      { value: "", title: "未分类", dot: "#988C7D", items: [] },
    ];
  }

  const colMap = new Map(columns.map((c) => [c.value, c]));
  dam.items.forEach((item) => {
    const rawVal =
      groupBy === "review_status"
        ? item.review_status || "待筛选"
        : groupBy === "sku_id"
        ? item.sku_id || ""
        : item.asset_kind || "";
    const targetCol = colMap.get(rawVal) || columns[0];
    if (targetCol) targetCol.items.push(item);
  });

  return `
    <div class="dam-board">
      ${columns
        .map(
          (col) => `
          <section class="dam-board-col" data-drop-group-field="${escHtml(groupBy)}" data-drop-group-value="${escHtml(col.value)}">
            <header class="dam-board-col-head">
              <div class="flex-row" style="gap:7px;min-width:0;">
                <span class="dam-col-dot" style="background:${safeColor(col.dot)};"></span>
                <span class="dam-board-col-title">${escHtml(col.title)}</span>
              </div>
              <span class="ws-badge">${col.items.length}</span>
            </header>
            <div class="dam-board-col-body">
              ${
                col.items.length === 0
                  ? `<div class="dam-board-empty">拖拽资产卡片到此列归类</div>`
                  : col.items
                      .map((item) => {
                        const isSelected = selectedSet.has(item.r2_key);
                        const isBlack = item.qc_status === "black_frame";
                        const isAlpha = isTransparentAsset(item);
                        const title = item.display_title || item.notes || basenameOfKey(item.r2_key);
                        const kMeta = kindMeta(item.asset_kind);

                        return `
                          <div class="dam-board-card ${isBlack ? "is-qc-black" : ""} ${isSelected ? "is-selected" : ""}"
                               draggable="true"
                               data-drag-key="${escHtml(item.r2_key)}"
                               data-dam-open-peek="${escHtml(item.r2_key)}">
                            <div class="dam-board-thumb ${isAlpha ? "alpha-checker contain-mode" : ""}">
                              ${
                                item.media_type === "video"
                                  ? `<div class="ws-video-lazy-wrap">
                                       <video data-src="${escHtml(toPlayableVideoUrl(item.r2_url))}" muted playsinline preload="none"></video>
                                       <button type="button" class="ws-video-play-overlay is-compact" data-dam-lazy-play="1" data-stop-peek="1" title="点击加载并播放视频流">
                                         <span class="ws-video-play-circle">▶</span>
                                         <span class="ws-video-play-label">点击播放</span>
                                       </button>
                                     </div>`
                                  : item.media_type === "audio"
                                  ? `<div class="dam-audio-thumb" style="height:100%;">♪ 音频</div>`
                                  : `<img src="${escHtml(toThumbUrl(item.r2_url, 480))}" alt="${escHtml(title)}" data-health-probe="${escHtml(item.r2_url)}" loading="lazy" decoding="async" />`
                              }
                              <label class="dam-card-check-wrap" data-stop-peek="1" style="position:absolute;top:6px;left:6px;z-index:6;">
                                <input type="checkbox" class="dam-checkbox" data-dam-select-key="${escHtml(item.r2_key)}" ${isSelected ? "checked" : ""} />
                              </label>
                              ${isBlack ? `<span class="ws-badge ws-badge-err" style="position:absolute;top:6px;right:6px;z-index:6;">⚠ 黑帧</span>` : ""}
                            </div>
                            <div class="dam-board-card-body">
                              <div class="text-xs text-ivory dam-board-card-title">${escHtml(title)}</div>
                              <div class="flex-row flex-wrap" style="gap:4px;">
                                ${item.sku_id ? `<span class="ws-badge ws-badge-crimson">${escHtml(item.sku_id)}</span>` : ""}
                                <span class="ws-badge ${kMeta.cls}">${escHtml(kMeta.short)}</span>
                                ${semanticPillHtml(item)}
                                ${Number(item.manual_override) === 1 ? `<span class="ws-badge badge-human-override">★</span>` : ""}
                              </div>
                            </div>
                          </div>
                        `;
                      })
                      .join("")
              }
            </div>
          </section>
        `
        )
        .join("")}
    </div>
  `;
}

// ==================== 3D. 分页控制栏 ====================

function renderDamPagination(dam) {
  const limit = Math.max(1, Number(dam.limit || 24));
  const total = Number(dam.total || 0);
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const curPage = Math.min(totalPages, Math.floor(Number(dam.offset || 0) / limit) + 1);
  const hasPrev = dam.offset > 0;
  const hasNext = dam.offset + limit < total;

  return `
    <div class="ws-panel flex-row justify-between flex-wrap dam-pagination-bar">
      <div class="text-xs text-muted">
        第 <strong class="text-ivory">${curPage}</strong> / ${totalPages} 页 · 共 <strong class="text-gold">${total}</strong> 条全域资产（每页 ${limit} 条）
      </div>
      <div class="flex-row" style="gap:8px;">
        <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="damPrevPageBtn" ${hasPrev ? "" : "disabled"}>← 上一页</button>
        <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="damNextPageBtn" ${hasNext ? "" : "disabled"}>下一页 →</button>
      </div>
    </div>
  `;
}

// ==================== 4. Notion Side-Peek 右侧属性抽屉 ====================

function renderSidePeek(dam) {
  const detail = dam.peekDetail || {};
  const asset = detail.asset || dam.items.find((x) => x.r2_key === dam.peekKey);
  if (!asset) return "";

  const idx = dam.items.findIndex((x) => x.r2_key === asset.r2_key);
  const isAlpha = isTransparentAsset(asset);
  const qcDetail = parseJsonSafe(asset.qc_detail_json, {});
  const upstream = Array.isArray(detail.upstream) ? detail.upstream : [];
  const downstream = Array.isArray(detail.downstream) ? detail.downstream : [];
  const activityLogs = Array.isArray(detail.activityLogs) ? detail.activityLogs : [];
  const notionAsset = detail.notionAsset || null;
  const notionUrl = asset.notion_url || notionAsset?.url || "";
  const notionRevStatus = asset.notion_review_status || notionAsset?.review_status || "";
  const notionDiff = notionRevStatus && asset.review_status && notionRevStatus !== asset.review_status;

  const activeTagIds = new Set(
    Array.isArray(dam.peekDraftTags)
      ? dam.peekDraftTags.map(String)
      : (detail.tags || asset.tags || []).map((t) => String(t.id))
  );
  const allTags = dam.tags || [];
  const title = asset.display_title || asset.notes || basenameOfKey(asset.r2_key);

  return `
    <div class="dam-peek-backdrop" id="damPeekBackdrop">
      <aside class="dam-side-peek" role="dialog" aria-label="资产属性抽屉">
        <!-- 顶部导航条 -->
        <div class="dam-peek-header">
          <div class="flex-row" style="gap:6px;">
            <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="damPeekPrevBtn" ${idx <= 0 ? "disabled" : ""} title="快捷键 ←">← 上一个</button>
            <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="damPeekNextBtn" ${idx < 0 || idx >= dam.items.length - 1 ? "disabled" : ""} title="快捷键 →">下一个 →</button>
            ${idx >= 0 ? `<span class="text-xxs text-muted">${idx + 1} / ${dam.items.length}</span>` : ""}
          </div>
          <div class="flex-row" style="gap:6px;">
            <a href="${escHtml(asset.r2_url)}" target="_blank" rel="noopener" class="ws-btn ws-btn-ghost ws-btn-sm">原件 ↗</a>
            <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="damPeekCloseBtn" title="Esc 关闭">✕ 关闭</button>
          </div>
        </div>

        <!-- 抽屉可滚动正文 -->
        <div class="dam-peek-scroll stack-md">
          ${dam.peekLoading ? `<div class="text-xxs text-gold">正在加载完整 QC 指标、上下游血缘与 Notion 关联记录...</div>` : ""}

          <!-- 高清媒体舞台 -->
          <div class="dam-peek-stage ${isAlpha ? "alpha-checker" : ""}">
            ${
              asset.media_type === "video"
                ? `<video src="${escHtml(toPlayableVideoUrl(asset.r2_url))}" controls playsinline preload="metadata" style="max-height:360px;width:100%;border-radius:10px;"></video>`
                : asset.media_type === "audio"
                ? `<div class="stack-sm" style="width:100%;padding:24px;align-items:center;">
                     <span class="ws-badge ws-badge-gold">♪ 望舒云端音频资产</span>
                     <audio src="${escHtml(toPlayableVideoUrl(asset.r2_url))}" controls preload="metadata" style="width:100%;"></audio>
                   </div>`
                : `<img src="${escHtml(asset.r2_url)}" alt="${escHtml(title)}" class="dam-peek-img" decoding="async" />`
            }
          </div>

          ${
            asset.qc_status === "black_frame"
              ? `<div class="dam-alert-box is-danger">
                   <strong>⚠ 像素哨兵黑帧告警：</strong>该资产疑似纯黑/安全过滤误杀输出（均亮度 ${escHtml(qcDetail.meanLuma ?? "-")}）。建议将其标为「废弃」，并在微调台改用安全美妆杂志描述词重绘。
                 </div>`
              : ""
          }

          ${
            Number(asset.eliminated_model_hit) === 1
              ? `<div class="dam-alert-box is-danger">
                   <strong>⚑ 淘汰模特合规模警：</strong>检测到历史淘汰模特编码，仅供存档审计，严禁用于任何投放与二创。
                 </div>`
              : ""
          }

          <!-- R2 Key & 状态徽章 -->
          <div class="stack-sm" style="gap:6px;">
            <div class="flex-row flex-wrap" style="gap:6px;">
              ${linkStatusBadge(asset.link_status)}
              ${qcBadgeHtml(asset.qc_status)}
              ${semanticPillHtml(asset)}
              ${Number(asset.manual_override) === 1 ? `<span class="ws-badge badge-human-override">★ 人工锁定保护</span>` : ""}
              ${asset.shot_code ? `<span class="ws-badge ws-badge-gold">${escHtml(asset.shot_code)}${asset.version ? ` v${escHtml(asset.version)}` : ""}</span>` : ""}
              ${asset.model_code ? `<span class="ws-badge">${escHtml(asset.model_code)}</span>` : ""}
            </div>
            <div class="text-xxs mono text-muted" style="word-break:break-all;">${escHtml(asset.r2_key)}</div>
          </div>

          <!-- Notion 风格属性表单 -->
          <div class="dam-detail-card stack-sm">
            <div class="dam-section-label">属性面板 · Properties</div>
            <div class="dam-prop-grid">
              <label class="dam-prop-label" for="peekDisplayTitle">显示标题</label>
              <input id="peekDisplayTitle" type="text" class="ws-input" value="${escHtml(asset.display_title || "")}" placeholder="${escHtml(basenameOfKey(asset.r2_key))}" />

              <label class="dam-prop-label" for="peekSkuId">所属 SKU</label>
              <select id="peekSkuId" class="ws-select">
                <option value="">未归属 (孤儿 / 全局)</option>
                ${(state.skus || [])
                  .map(
                    (s) =>
                      `<option value="${escHtml(s.id)}" ${asset.sku_id === s.id ? "selected" : ""}>${escHtml(s.code || s.id)} · ${escHtml(s.name_zh || "")}</option>`
                  )
                  .join("")}
                ${
                  asset.sku_id && !(state.skus || []).some((s) => s.id === asset.sku_id)
                    ? `<option value="${escHtml(asset.sku_id)}" selected>${escHtml(asset.sku_id)}</option>`
                    : ""
                }
              </select>

              <label class="dam-prop-label" for="peekProjectId">所属企划</label>
              <select id="peekProjectId" class="ws-select">
                <option value="">未绑定企划</option>
                ${(state.projects || [])
                  .map(
                    (p) =>
                      `<option value="${escHtml(p.id)}" ${asset.project_id === p.id ? "selected" : ""}>${escHtml(p.code || p.id)} · ${escHtml(p.title || "")}</option>`
                  )
                  .join("")}
                ${
                  asset.project_id && !(state.projects || []).some((p) => p.id === asset.project_id)
                    ? `<option value="${escHtml(asset.project_id)}" selected>${escHtml(asset.project_id)}</option>`
                    : ""
                }
              </select>

              <label class="dam-prop-label" for="peekAssetKind">资产类型</label>
              <select id="peekAssetKind" class="ws-select">
                <option value="">未分类</option>
                ${ASSET_KIND_OPTIONS.map(
                  (o) =>
                    `<option value="${escHtml(o.value)}" ${asset.asset_kind === o.value ? "selected" : ""}>${escHtml(o.label)}</option>`
                ).join("")}
              </select>

              <label class="dam-prop-label" for="peekReviewStatus">审片状态</label>
              <select id="peekReviewStatus" class="ws-select">
                ${REVIEW_STATUS_OPTIONS.map(
                  (o) =>
                    `<option value="${escHtml(o.value)}" ${(asset.review_status || "待筛选") === o.value ? "selected" : ""}>${escHtml(o.label)}</option>`
                ).join("")}
              </select>

              <span class="dam-prop-label">标签 Tags</span>
              <div class="flex-row flex-wrap" style="gap:6px;">
                ${
                  allTags.length === 0
                    ? `<span class="text-xxs text-muted">暂无预置标签</span>`
                    : allTags
                        .map((t) => {
                          const on = activeTagIds.has(String(t.id));
                          return `
                            <button type="button" class="dam-tag-toggle ${on ? "active" : ""}" style="--tag-c:${safeColor(t.color)};" data-peek-toggle-tag="${escHtml(t.id)}">
                              ${on ? "✓ " : "+ "}${escHtml(t.name)}
                            </button>`;
                        })
                        .join("")
                }
              </div>

              <label class="dam-prop-label" for="peekNotes">备注说明</label>
              <textarea id="peekNotes" class="ws-textarea" rows="3" placeholder="填写镜头用途、色号校正、返修意见等...">${escHtml(asset.notes || "")}</textarea>
            </div>

            <label class="flex-row text-xs text-ivory" style="margin-top:6px;cursor:pointer;">
              <input type="checkbox" class="dam-checkbox" id="peekSyncNotionChk" ${asset.notion_page_id ? "checked" : ""} />
              <span>保存时同步回写至 Notion 素材库 (DB 4)</span>
            </label>
          </div>

          <!-- v4.5 语义标签（眼神 / 视角） -->
          ${(() => {
            const isModel = isModelAssetItem(asset);
            const isProd = isProductOrPlateAssetItem(asset);
            const showGaze = isModel || !isProd;
            const showView = isProd || !isModel;
            const autoGaze = inferDamGazeTag(asset, true);
            const curGaze = String(asset.gaze_tag || "");
            const effGaze = inferDamGazeTag(asset);
            const autoView = inferDamViewTag(asset, true);
            const curView = String(asset.view_tag || "");
            const effView = inferDamViewTag(asset);
            return `
            <div class="dam-detail-card stack-sm">
              <div class="flex-row justify-between flex-wrap" style="gap:6px;">
                <span class="dam-section-label">v4.5 语义标签（眼神 / 视角）</span>
                ${semanticPillHtml(asset) || `<span class="text-xxs text-muted">按需标记 · 即选即存</span>`}
              </div>
              <div class="dam-prop-grid">
                ${
                  showGaze
                    ? `
                    <label class="dam-prop-label" for="peekSemanticGazeSelect">模特眼神</label>
                    <div class="stack-sm" style="gap:6px;">
                      <select id="peekSemanticGazeSelect" class="ws-select" data-semantic-r2-key="${escHtml(asset.r2_key)}">
                        <option value="" ${curGaze === "" ? "selected" : ""}>自动推断（${escHtml(damGazeLabel(autoGaze))}）</option>
                        <option value="off_camera" ${curGaze === "off_camera" ? "selected" : ""}>非直视 · 电影自然眼神 (off_camera)</option>
                        <option value="direct" ${curGaze === "direct" ? "selected" : ""}>直视定场 · 直视镜头 (direct)</option>
                      </select>
                      <div class="flex-row flex-wrap" style="gap:6px;">
                        <button type="button" class="ws-btn ws-btn-sm ${effGaze === "off_camera" ? "ws-btn-gold" : "ws-btn-surface"}" data-peek-semantic-field="gaze_tag" data-peek-semantic-val="off_camera" data-semantic-r2-key="${escHtml(asset.r2_key)}">✦ 设为非直视</button>
                        <button type="button" class="ws-btn ws-btn-sm ${effGaze === "direct" ? "ws-btn-gold" : "ws-btn-surface"}" data-peek-semantic-field="gaze_tag" data-peek-semantic-val="direct" data-semantic-r2-key="${escHtml(asset.r2_key)}">◎ 设为直视定场</button>
                      </div>
                    </div>`
                    : ""
                }
                ${
                  showView
                    ? `
                    <label class="dam-prop-label" for="peekSemanticViewSelect">产品 / 底片视角</label>
                    <div class="stack-sm" style="gap:6px;">
                      <select id="peekSemanticViewSelect" class="ws-select" data-semantic-r2-key="${escHtml(asset.r2_key)}">
                        <option value="" ${curView === "" ? "selected" : ""}>自动推断（${escHtml(damViewLabel(autoView))}）</option>
                        <option value="packshot" ${curView === "packshot" ? "selected" : ""}>棚拍 · 标准正视/白底 (packshot)</option>
                        <option value="lifestyle" ${curView === "lifestyle" ? "selected" : ""}>生活比例 · 手持/场景尺度 (lifestyle)</option>
                        <option value="live_plate" ${curView === "live_plate" ? "selected" : ""}>实拍底片 · 真景/实拍素材 (live_plate)</option>
                      </select>
                      <div class="flex-row flex-wrap" style="gap:6px;">
                        <button type="button" class="ws-btn ws-btn-sm ${effView === "packshot" ? "ws-btn-gold" : "ws-btn-surface"}" data-peek-semantic-field="view_tag" data-peek-semantic-val="packshot" data-semantic-r2-key="${escHtml(asset.r2_key)}">棚拍</button>
                        <button type="button" class="ws-btn ws-btn-sm ${effView === "lifestyle" ? "ws-btn-gold" : "ws-btn-surface"}" data-peek-semantic-field="view_tag" data-peek-semantic-val="lifestyle" data-semantic-r2-key="${escHtml(asset.r2_key)}">生活比例</button>
                        <button type="button" class="ws-btn ws-btn-sm ${effView === "live_plate" ? "ws-btn-crimson" : "ws-btn-surface"}" data-peek-semantic-field="view_tag" data-peek-semantic-val="live_plate" data-semantic-r2-key="${escHtml(asset.r2_key)}">实拍底片</button>
                      </div>
                    </div>`
                    : ""
                }
              </div>
            </div>`;
          })()}

          <!-- QC 像素质检详情卡 -->
          <div class="dam-detail-card stack-sm">
            <div class="flex-row justify-between">
              <span class="dam-section-label">QC 像素质检详情</span>
              ${qcBadgeHtml(asset.qc_status)}
            </div>
            <div class="dam-qc-metrics">
              <div class="dam-qc-metric">
                <span class="text-xxs text-muted">分辨率 / 体积</span>
                <strong>${asset.width && asset.height ? `${escHtml(asset.width)} × ${escHtml(asset.height)}` : "-"} · ${escHtml(formatBytes(asset.size_bytes))}</strong>
              </div>
              <div class="dam-qc-metric">
                <span class="text-xxs text-muted">时长 / 上传时间</span>
                <strong>${asset.duration_sec ? escHtml(formatDuration(asset.duration_sec)) : "静态图"} · ${escHtml(formatTimeShort(asset.uploaded_at))}</strong>
              </div>
              <div class="dam-qc-metric">
                <span class="text-xxs text-muted">SHA-256 指纹</span>
                <strong class="mono">${asset.sha256 ? escHtml(String(asset.sha256).slice(0, 14)) : "-"}</strong>
              </div>
              <div class="dam-qc-metric">
                <span class="text-xxs text-muted">亮度统计 / 码率</span>
                <strong class="mono">
                  ${
                    qcDetail.meanLuma !== undefined
                      ? `μ=${escHtml(qcDetail.meanLuma)} σ=${escHtml(qcDetail.stdLuma ?? "-")}`
                      : "-"
                  }${qcDetail.videoBps ? ` · ${escHtml(Math.round(Number(qcDetail.videoBps) / 1000))}kbps` : ""}
                </strong>
              </div>
            </div>
          </div>

          <!-- Notion DB 4 关联与差异提示 -->
          <div class="dam-detail-card stack-sm">
            <div class="flex-row justify-between">
              <span class="dam-section-label">Notion DB 4 镜像关联</span>
              ${notionUrl ? `<a href="${escHtml(notionUrl)}" target="_blank" rel="noopener" class="text-xs">打开 Notion 原页 ↗</a>` : `<span class="text-xxs text-muted">${asset.notion_page_id ? `Page: ${escHtml(String(asset.notion_page_id).slice(0, 10))}...` : "尚未建档"}</span>`}
            </div>
            <div class="flex-row justify-between text-xs">
              <span class="text-muted">Notion 侧审片状态</span>
              <strong>${escHtml(notionRevStatus || "未同步")}</strong>
            </div>
            ${
              notionDiff
                ? `<div class="dam-alert-box is-gold">
                     <strong>⚠ 状态差异提示：</strong>工作台 D1 状态为「${escHtml(asset.review_status)}」，而 Notion DB 4 仍为「${escHtml(notionRevStatus)}」。勾选上方“回写 Notion”并点击保存即可一键对齐。
                   </div>`
                : ""
            }
          </div>

          <!-- 上下游血缘关系区 (Lineage) -->
          <div class="dam-detail-card stack-sm">
            <div class="dam-section-label">上下游血缘关系 (Lineage)</div>
            <div class="stack-sm" style="gap:8px;">
              <div>
                <div class="text-xxs text-muted" style="margin-bottom:5px;">上游来源 / 引用参考 (${upstream.length})</div>
                ${
                  upstream.length === 0
                    ? `<div class="text-xxs text-muted">暂无上游关联记录（可点击顶部「🔍 血缘回填」自动建立）</div>`
                    : `<div class="flex-row flex-wrap" style="gap:6px;">
                         ${upstream
                           .map((rel) => {
                             const rk = rel.r2_key || rel.source_key || "";
                             const rl = RELATION_LABELS[rel.relation_type] || rel.relation_type || "上游";
                             return `
                               <button type="button" class="dam-lineage-chip" data-dam-open-peek="${escHtml(rk)}">
                                 <span class="text-gold">↖ ${escHtml(rl)}</span>
                                 <span>${escHtml(rel.display_title || basenameOfKey(rk))}</span>
                               </button>`;
                           })
                           .join("")}
                       </div>`
                }
              </div>
              <div>
                <div class="text-xxs text-muted" style="margin-bottom:5px;">下游衍生 / 成片 (${downstream.length})</div>
                ${
                  downstream.length === 0
                    ? `<div class="text-xxs text-muted">暂无下游衍生资产</div>`
                    : `<div class="flex-row flex-wrap" style="gap:6px;">
                         ${downstream
                           .map((rel) => {
                             const rk = rel.r2_key || rel.target_key || "";
                             const rl = RELATION_LABELS[rel.relation_type] || rel.relation_type || "下游";
                             return `
                               <button type="button" class="dam-lineage-chip" data-dam-open-peek="${escHtml(rk)}">
                                 <span class="text-gold">↘ ${escHtml(rl)}</span>
                                 <span>${escHtml(rel.display_title || basenameOfKey(rk))}</span>
                               </button>`;
                           })
                           .join("")}
                       </div>`
                }
              </div>
            </div>
          </div>

          <!-- 关联导演过程流记录 -->
          <div class="dam-detail-card stack-sm">
            <div class="dam-section-label">关联导演过程流 (${activityLogs.length})</div>
            ${
              activityLogs.length === 0
                ? `<div class="text-xxs text-muted">暂无关联的过程流操作日志。</div>`
                : `<div class="stack-sm" style="gap:6px;">
                     ${activityLogs
                       .slice(0, 8)
                       .map(
                         (log) => `
                         <div class="dam-activity-row">
                           <div class="flex-row justify-between text-xxs">
                             <span class="${log.actor === "ai-director" || String(log.actor || "").startsWith("ai-") ? "ws-badge badge-ai-actor" : "ws-badge badge-human-override"}">${escHtml(log.actor || "system")}</span>
                             <span class="text-muted">${escHtml(formatTimeShort(log.created_at))}</span>
                           </div>
                           <div class="text-xs text-ivory" style="margin-top:3px;">${escHtml(log.summary || log.action_type || "")}</div>
                         </div>`
                       )
                       .join("")}
                   </div>`
            }
          </div>
        </div>

        <!-- 底部快捷操作栏 -->
        <div class="dam-peek-footer">
          <div class="flex-row flex-wrap" style="gap:6px;">
            ${
              asset.media_type === "image"
                ? `<button type="button" class="ws-btn ws-btn-surface ws-btn-sm" data-use-ref-in-image="${escHtml(asset.r2_url)}">送入平面生图参考</button>`
                : ""
            }
            <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-copy-r2-url="${escHtml(asset.r2_url)}">复制 R2 直链</button>
          </div>
          <button type="button" class="ws-btn ws-btn-gold" id="damPeekSaveBtn">保存属性</button>
        </div>
      </aside>
    </div>
  `;
}

// ==================== 5. 悬浮批量操作条 & 零 prompt/confirm 弹窗 ====================

function renderBulkActionBar(dam) {
  const count = dam.selectedKeys.length;
  if (count === 0) return "";

  return `
    <div class="dam-bulk-bar" role="region" aria-label="批量操作栏">
      <div class="flex-row" style="gap:10px;">
        <span class="ws-badge ws-badge-gold" style="font-size:12px;padding:4px 10px;">已选 ${count} 项资产</span>
        <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" id="damClearSelectionBtn">取消选择</button>
      </div>
      <div class="flex-row flex-wrap" style="gap:8px;">
        <button type="button" class="ws-btn ws-btn-gold ws-btn-sm" id="damBulkClaimBtn">🏷 批量认领归属 SKU</button>
        <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="damBulkStatusBtn">✎ 批量改状态</button>
        <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="damBulkTagBtn">🔖 批量打标</button>
        <button type="button" class="ws-btn ws-btn-crimson ws-btn-sm" id="damBulkDiscardBtn">✕ 一键标记废弃</button>
        ${
          dam.lastAuditId
            ? `<button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-dam-undo="1">↩ 撤销上次批量操作</button>`
            : ""
        }
      </div>
    </div>
  `;
}

function renderActiveModal(dam) {
  const m = dam.modal;
  if (!m) return "";
  let inner = "";

  if (m.type === "claim") {
    const defSku = state.activeSkuId && state.activeSkuId !== "ALL" ? state.activeSkuId : state.skus?.[0]?.id || "WS-LIP-001";
    inner = `
      <div class="stack-md">
        <div class="flex-row justify-between">
          <h3>批量认领并归属 SKU (${dam.selectedKeys.length} 项)</h3>
          <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-dam-close-modal="1">✕</button>
        </div>
        <p class="text-xs text-muted">将所选 R2 对象统一归属到望舒 SKU 档案，并可选同步写入官方多图融合参考库与 Notion DB 4。</p>

        <div class="stack-sm">
          <div>
            <label class="ws-label" for="modalClaimSku">目标 SKU 编码</label>
            <select id="modalClaimSku" class="ws-select">
              ${(state.skus || [])
                .map(
                  (s) =>
                    `<option value="${escHtml(s.id)}" ${s.id === defSku ? "selected" : ""}>${escHtml(s.code || s.id)} · ${escHtml(s.name_zh || "")}</option>`
                )
                .join("")}
            </select>
          </div>
          <div>
            <label class="ws-label" for="modalClaimKind">统一资产类型 (asset_kind)</label>
            <select id="modalClaimKind" class="ws-select">
              ${ASSET_KIND_OPTIONS.map(
                (o) => `<option value="${escHtml(o.value)}" ${o.value === "packshot" ? "selected" : ""}>${escHtml(o.label)}</option>`
              ).join("")}
            </select>
          </div>
          <div>
            <label class="ws-label" for="modalClaimTitle">统一标题 / 备注前缀（可选）</label>
            <input id="modalClaimTitle" type="text" class="ws-input" placeholder="留空则保留各资产原始文件名/标题" />
          </div>
          <label class="flex-row text-xs" style="cursor:pointer;">
            <input type="checkbox" class="dam-checkbox" id="modalClaimBindSkuChk" checked />
            <span>同时加入该 SKU 的「官方参考锚点图库」（可供多图融合生图调用）</span>
          </label>
          <label class="flex-row text-xs" style="cursor:pointer;">
            <input type="checkbox" class="dam-checkbox" id="modalClaimSyncNotionChk" checked />
            <span>同步写入 / 更新至 Notion AI 素材库 (DB 4)</span>
          </label>
        </div>

        <div class="flex-row justify-between" style="justify-content:flex-end;gap:8px;">
          <button type="button" class="ws-btn ws-btn-surface" data-dam-close-modal="1">取消</button>
          <button type="button" class="ws-btn ws-btn-gold" id="modalClaimSubmitBtn">确认认领 (${dam.selectedKeys.length} 项)</button>
        </div>
      </div>
    `;
  } else if (m.type === "status") {
    inner = `
      <div class="stack-md">
        <div class="flex-row justify-between">
          <h3>批量修改审片状态 (${dam.selectedKeys.length} 项)</h3>
          <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-dam-close-modal="1">✕</button>
        </div>
        <div class="stack-sm">
          <div>
            <label class="ws-label" for="modalStatusSelect">目标审片状态</label>
            <select id="modalStatusSelect" class="ws-select">
              ${REVIEW_STATUS_OPTIONS.map((o) => `<option value="${escHtml(o.value)}">${escHtml(o.label)}</option>`).join("")}
            </select>
          </div>
          <label class="flex-row text-xs" style="cursor:pointer;">
            <input type="checkbox" class="dam-checkbox" id="modalStatusSyncNotionChk" checked />
            <span>同步更新 Notion 素材库 (DB 4) 对应状态</span>
          </label>
        </div>
        <div class="flex-row" style="justify-content:flex-end;gap:8px;">
          <button type="button" class="ws-btn ws-btn-surface" data-dam-close-modal="1">取消</button>
          <button type="button" class="ws-btn ws-btn-gold" id="modalStatusSubmitBtn">应用状态变更</button>
        </div>
      </div>
    `;
  } else if (m.type === "tags") {
    const tags = dam.tags || [];
    inner = `
      <div class="stack-md">
        <div class="flex-row justify-between">
          <h3>批量打标 / 移除标签 (${dam.selectedKeys.length} 项)</h3>
          <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-dam-close-modal="1">✕</button>
        </div>
        ${
          tags.length === 0
            ? `<div class="text-xs text-muted">当前暂无可用标签。</div>`
            : `<div class="stack-sm">
                 <div>
                   <div class="ws-label">勾选要追加的标签 (Add Tags)</div>
                   <div class="flex-row flex-wrap" style="gap:6px;">
                     ${tags
                       .map(
                         (t) => `
                         <label class="dam-tag-check-chip" style="--tag-c:${safeColor(t.color)};">
                           <input type="checkbox" class="dam-checkbox" data-modal-add-tag="${escHtml(t.id)}" />
                           <span>+ ${escHtml(t.name)}</span>
                         </label>`
                       )
                       .join("")}
                   </div>
                 </div>
                 <div>
                   <div class="ws-label">勾选要移除的标签 (Remove Tags)</div>
                   <div class="flex-row flex-wrap" style="gap:6px;">
                     ${tags
                       .map(
                         (t) => `
                         <label class="dam-tag-check-chip" style="--tag-c:${safeColor(t.color)};">
                           <input type="checkbox" class="dam-checkbox" data-modal-remove-tag="${escHtml(t.id)}" />
                           <span>− ${escHtml(t.name)}</span>
                         </label>`
                       )
                       .join("")}
                   </div>
                 </div>
               </div>`
        }
        <div class="flex-row" style="justify-content:flex-end;gap:8px;">
          <button type="button" class="ws-btn ws-btn-surface" data-dam-close-modal="1">取消</button>
          <button type="button" class="ws-btn ws-btn-gold" id="modalTagSubmitBtn">应用标签变更</button>
        </div>
      </div>
    `;
  } else if (m.type === "discard") {
    inner = `
      <div class="stack-md">
        <div class="flex-row justify-between">
          <h3>确认批量标记废弃</h3>
          <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-dam-close-modal="1">✕</button>
        </div>
        <p class="text-xs text-muted">
          即将把选中的 <strong class="text-ivory">${dam.selectedKeys.length}</strong> 项资产的审片状态设为「<strong style="color:#F5A3A9;">废弃</strong>」，并同步回写 Notion DB 4。该操作不会物理删除 R2 原文件，且支持事后一键撤销。
        </p>
        <div class="flex-row" style="justify-content:flex-end;gap:8px;">
          <button type="button" class="ws-btn ws-btn-surface" data-dam-close-modal="1">取消</button>
          <button type="button" class="ws-btn ws-btn-crimson" id="modalDiscardSubmitBtn">确认标记废弃 (${dam.selectedKeys.length} 项)</button>
        </div>
      </div>
    `;
  } else if (m.type === "rules") {
    const data = m.data || {};
    const preview = Array.isArray(data.preview) ? data.preview : [];
    inner = `
      <div class="stack-md">
        <div class="flex-row justify-between">
          <h3>⚡ 规则自动归类预览 (Dry Run)</h3>
          <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-dam-close-modal="1">✕</button>
        </div>
        ${
          m.loading
            ? `<div class="text-xs text-muted" style="padding:28px;text-align:center;">正在扫描待归类对象并计算规则命中方案...</div>`
            : `<div class="stack-sm">
                 <div class="ws-panel-subtle flex-row justify-between flex-wrap">
                   <span class="text-xs">命中待自动归类资产：<strong class="text-gold">${escHtml(data.matched_count ?? preview.length)} 项</strong></span>
                   <span class="text-xxs text-muted">仅修改元数据索引，人工锁定资产受保护，执行后支持一键撤销</span>
                 </div>
                 ${
                   preview.length === 0
                     ? `<div class="text-xs text-muted" style="padding:24px;text-align:center;">当前没有可由自动规则补充归类的资产，所有文件元数据已齐备。</div>`
                     : `<div class="dam-rules-preview-wrap">
                          <table class="dam-table">
                            <thead>
                              <tr>
                                <th>资产 R2 路径</th>
                                <th>命中规则</th>
                                <th>拟更新字段</th>
                              </tr>
                            </thead>
                            <tbody>
                              ${preview
                                .slice(0, 80)
                                .map((row) => {
                                  const patchObj = row.planned_patch || row.patch || row.changes || {};
                                  const patchDesc = Object.entries(patchObj)
                                    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(",") : v}`)
                                    .join(" · ");
                                  return `
                                    <tr>
                                      <td class="mono text-xxs" style="word-break:break-all;">${escHtml(row.r2_key || row.key || "")}</td>
                                      <td class="text-xs text-gold">${escHtml(row.rule_name || row.rule || "自动归类规则")}</td>
                                      <td class="text-xxs text-ivory">${escHtml(patchDesc || "-")}</td>
                                    </tr>`;
                                })
                                .join("")}
                            </tbody>
                          </table>
                        </div>`
                 }
               </div>
               <div class="flex-row" style="justify-content:flex-end;gap:8px;">
                 <button type="button" class="ws-btn ws-btn-surface" data-dam-close-modal="1">关闭</button>
                 ${
                   (data.matched_count ?? preview.length) > 0
                     ? `<button type="button" class="ws-btn ws-btn-gold" id="modalRulesExecuteBtn" ${m.executing ? "disabled" : ""}>
                          ${m.executing ? "正在执行归类..." : `确认执行归类 (${escHtml(data.matched_count ?? preview.length)} 项)`}
                        </button>`
                     : ""
                 }
               </div>`
        }
      </div>
    `;
  } else if (m.type === "save_collection") {
    const activeEntries = Object.entries(dam.filters).filter(([k, v]) => k !== "sort" && v !== "");
    const icons = ["✦", "▣", "⚠", "★", "▶", "✋", "⚑", "◈"];
    inner = `
      <div class="stack-md">
        <div class="flex-row justify-between">
          <h3>保存当前筛选为智能集合</h3>
          <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-dam-close-modal="1">✕</button>
        </div>
        <div class="stack-sm">
          <div>
            <label class="ws-label" for="modalColTitle">集合名称</label>
            <input id="modalColTitle" type="text" class="ws-input" placeholder="例如：WS-LIP-001 已入选高清母板" />
          </div>
          <div>
            <label class="ws-label" for="modalColIcon">集合图标</label>
            <select id="modalColIcon" class="ws-select">
              ${icons.map((ic) => `<option value="${escHtml(ic)}">${escHtml(ic)}</option>`).join("")}
            </select>
          </div>
          <div class="ws-panel-subtle">
            <div class="text-xxs text-muted" style="margin-bottom:4px;">将保存的筛选条件：</div>
            <div class="text-xxs mono text-gold">
              ${activeEntries.length ? escHtml(activeEntries.map(([k, v]) => `${k}=${v}`).join(" & ")) : "全部全域资产（无附加过滤）"}
            </div>
          </div>
        </div>
        <div class="flex-row" style="justify-content:flex-end;gap:8px;">
          <button type="button" class="ws-btn ws-btn-surface" data-dam-close-modal="1">取消</button>
          <button type="button" class="ws-btn ws-btn-gold" id="modalSaveColSubmitBtn">保存集合</button>
        </div>
      </div>
    `;
  } else if (m.type === "save_view") {
    inner = `
      <div class="stack-md">
        <div class="flex-row justify-between">
          <h3>保存当前自定义视图</h3>
          <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-dam-close-modal="1">✕</button>
        </div>
        <div class="stack-sm">
          <div>
            <label class="ws-label" for="modalViewTitle">视图名称</label>
            <input id="modalViewTitle" type="text" class="ws-input" placeholder="例如：审片看板 · 视频 Take" />
          </div>
          <div class="ws-panel-subtle text-xs text-muted">
            将记录当前视图模式（<strong class="text-gold">${escHtml(dam.viewMode)}</strong>）、分组方式（${escHtml(dam.boardGroupBy)}）、排序与全部筛选参数。
          </div>
        </div>
        <div class="flex-row" style="justify-content:flex-end;gap:8px;">
          <button type="button" class="ws-btn ws-btn-surface" data-dam-close-modal="1">取消</button>
          <button type="button" class="ws-btn ws-btn-gold" id="modalSaveViewSubmitBtn">保存视图</button>
        </div>
      </div>
    `;
  } else if (m.type === "upload") {
    const defSku = state.activeSkuId && state.activeSkuId !== "ALL" ? state.activeSkuId : state.skus?.[0]?.id || "WS-LIP-001";
    const defFolder = `sku/${defSku}/refs/`;
    inner = `
      <div class="stack-md">
        <div class="flex-row justify-between">
          <h3>↑ 上传本地素材至 Cloudflare R2</h3>
          <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-dam-close-modal="1">✕</button>
        </div>
        <p class="text-xs text-muted">支持 PNG / JPEG / WebP / GIF / MP4 / MOV / WebM / MP3 / WAV（单文件上限 20 MB），上传时自动执行像素 QC 哨兵检测并可选入库 SKU 参考图与 Notion DB 4。</p>

        <div class="stack-sm">
          <div>
            <label class="ws-label" for="modalUploadFile">选择本地图片 / 视频 / 音频文件 *</label>
            <input
              id="modalUploadFile"
              type="file"
              class="ws-input"
              accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/quicktime,video/webm,audio/mpeg,audio/wav,audio/ogg"
            />
            <div id="modalUploadFileMeta" class="text-xxs text-muted" style="margin-top:6px;">尚未选择文件</div>
          </div>

          <div class="ws-grid-2" style="gap:10px;">
            <div>
              <label class="ws-label" for="modalUploadSku">归属 SKU</label>
              <select id="modalUploadSku" class="ws-select">
                ${(state.skus || [])
                  .map(
                    (s) =>
                      `<option value="${escHtml(s.id)}" ${s.id === defSku ? "selected" : ""}>${escHtml(s.code || s.id)} · ${escHtml(s.name_zh || "")}</option>`
                  )
                  .join("")}
                <option value="ALL">通用 / 暂不绑定特定 SKU</option>
              </select>
            </div>
            <div>
              <label class="ws-label" for="modalUploadFolderPreset">常用 R2 目录预设</label>
              <select id="modalUploadFolderPreset" class="ws-select">
                <option value="sku/${escHtml(defSku)}/refs/" selected>SKU 参考图 (sku/${escHtml(defSku)}/refs/)</option>
                <option value="sku/${escHtml(defSku)}/uploads/">SKU 通用素材 (sku/${escHtml(defSku)}/uploads/)</option>
                <option value="brand/vi/">品牌透明 VI (brand/vi/)</option>
                <option value="campaigns/">广告企划素材 (campaigns/)</option>
                <option value="uploads/raw/">待分类上传 (uploads/raw/)</option>
              </select>
            </div>
          </div>

          <div>
            <label class="ws-label" for="modalUploadFolderInput">目标 R2 存储路径（可自定义）</label>
            <input id="modalUploadFolderInput" type="text" class="ws-input mono" value="${escHtml(defFolder)}" placeholder="例如：sku/WS-LIP-001/refs/" />
          </div>

          <div class="ws-grid-2" style="gap:10px;">
            <div>
              <label class="ws-label" for="modalUploadTitle">展示标题（可选，默认取文件名）</label>
              <input id="modalUploadTitle" type="text" class="ws-input" placeholder="例如：WS-LIP-001 手持真实比例参考图" />
            </div>
            <div>
              <label class="ws-label" for="modalUploadAssetRole">可选绑定 SKU 资产角色 (asset_role)</label>
              <select id="modalUploadAssetRole" class="ws-select">
                <option value="">仅存入 R2 资产库（不绑定角色）</option>
                <option value="packshot">SKU 官方母版白底图 (packshot)</option>
                <option value="handheld_ref">SKU 手持真实比例参考 (handheld_ref)</option>
                <option value="extra_ref">SKU 扩展参考锚点 (extra_ref)</option>
              </select>
            </div>
          </div>

          <label class="flex-row text-xs" style="cursor:pointer;">
            <input type="checkbox" class="dam-checkbox" id="modalUploadSyncNotion" checked />
            <span>同步写入 Notion AI 素材库 (DB 4)</span>
          </label>
        </div>

        <div class="flex-row" style="justify-content:flex-end;gap:8px;">
          <button type="button" class="ws-btn ws-btn-surface" data-dam-close-modal="1">取消</button>
          <button type="button" class="ws-btn ws-btn-gold" id="modalUploadSubmitBtn">↑ 立即上传至 R2</button>
        </div>
      </div>
    `;
  }

  return `
    <div class="backdrop-overlay dam-modal-backdrop" id="damModalBackdrop">
      <div class="modal-center dam-modal-card" role="dialog" aria-modal="true">
        ${inner}
      </div>
    </div>
  `;
}

// ==================== 6. 保留原有 Notion 6 大原生数据库透视 ====================

function renderNotionDatabasesSection(notion) {
  const cur = state.notionSubTab || "skus";
  const tabs = [
    ["skus", `① SKU 产品库 (${notion.skus.length})`],
    ["scripts", `② 脚本企划库 (${notion.projects.length})`],
    ["assets", `③ AI 素材库 DB4 (${notion.assets.length})`],
    ["models", `④ 签约数字模特库 DB7 (${notion.models.length})`],
    ["refs", `⑤ 参考与灵感库 (${notion.references.length})`],
    ["docs", `⑥ 工作日志 & SOP 总控文档 (${notion.docs.length + notion.worklogs.length})`],
  ];

  let bodyHtml = "";

  if (cur === "skus") {
    bodyHtml = `
      <div class="ws-grid-3">
        ${notion.skus
          .map(
            (s) => `
            <div class="ws-panel-subtle stack-sm">
              <div class="flex-row justify-between">
                <span class="ws-badge ws-badge-gold">${escHtml(s.code)}</span>
                <span class="ws-badge ws-badge-ok">${escHtml(s.status)}</span>
              </div>
              <div style="font-size:15px;font-weight:600;">${escHtml(s.name_zh)}</div>
              ${s.hero_shade ? `<div class="text-xs text-gold">主打色号：${escHtml(s.hero_shade)}</div>` : ""}
              <p class="text-xxs text-muted line-clamp-2">${escHtml(s.selling_points || s.prompt_anchor)}</p>
              <div class="flex-row justify-between">
                <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" data-switch-sku="${escHtml(s.id)}">进入该 SKU 指挥舱</button>
                ${s.notion_url ? `<a href="${escHtml(s.notion_url)}" target="_blank" rel="noopener" class="text-xxs">Notion ↗</a>` : ""}
              </div>
            </div>`
          )
          .join("")}
      </div>`;
  } else if (cur === "scripts") {
    bodyHtml = `
      <div class="stack-md">
        ${notion.projects
          .map(
            (p) => `
            <div class="ws-panel-subtle stack-sm">
              <div class="flex-row justify-between flex-wrap">
                <div class="flex-row flex-wrap">
                  <span class="ws-badge ${p.campaign_type === "image" ? "ws-badge-gold" : "ws-badge-crimson"}">
                    ${p.campaign_type === "image" ? "平面企划" : "视频脚本"}
                  </span>
                  <span class="ws-badge">${escHtml(p.sku_id || "WS-LIP-001")}</span>
                  <span class="ws-badge">${escHtml(p.code)}</span>
                  <span class="ws-badge">${escHtml(p.model_id)}</span>
                  <strong>${escHtml(p.title)}</strong>
                </div>
                <div class="flex-row">
                  <span class="ws-badge ws-badge-ok">${escHtml(p.status)}</span>
                  <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" data-jump-campaign="${escHtml(p.id)}" data-jump-type="${escHtml(p.campaign_type || "video")}">打开制作台 →</button>
                </div>
              </div>
              ${
                p.script_body
                  ? `<details class="text-xs text-muted">
                      <summary style="cursor:pointer;color:var(--ws-gold);">查看同步的脚本正文与分镜详情</summary>
                      <pre style="white-space:pre-wrap;font-family:inherit;margin:8px 0 0;color:var(--ws-ivory-muted);">${escHtml(p.script_body)}</pre>
                    </details>`
                  : `<div class="text-xxs text-muted">点击顶部「⇄ 同步 Notion 6 大库」即可拉取完整脚本正文分镜块。</div>`
              }
            </div>`
          )
          .join("")}
      </div>`;
  } else if (cur === "assets") {
    bodyHtml =
      notion.assets.length === 0
        ? `<div class="text-xs text-muted" style="padding:24px;text-align:center;">本地尚无 Notion AI 素材库 (DB 4) 历史镜像记录。在工作台锁定/生成任意成片将自动写入此表，配置 NOTION_TOKEN 后点击上方「同步 Notion 6 大库」即可拉取历史全量素材。</div>`
        : `<div class="ws-grid-4">
            ${notion.assets
              .map(
                (na) => `
                <div class="media-card">
                  <div class="media-thumb-wrap aspect-4-5">
                    ${
                      na.r2_url && /\.(mp4|mov|webm)(\?|$)/i.test(na.r2_url)
                        ? `<div class="ws-video-lazy-wrap">
                             <video data-src="${escHtml(toPlayableVideoUrl(na.r2_url))}" controls playsinline preload="none"></video>
                             <button type="button" class="ws-video-play-overlay" data-dam-lazy-play="1" data-stop-peek="1" title="点击加载并播放视频流">
                               <span class="ws-video-play-circle">▶</span>
                               <span class="ws-video-play-label">点击播放</span>
                             </button>
                           </div>`
                        : na.r2_url
                        ? `<img src="${escHtml(toThumbUrl(na.r2_url, 480))}" alt="${escHtml(na.title)}" loading="lazy" decoding="async" />`
                        : `<div style="height:100%;display:flex;align-items:center;justify-content:center;" class="text-xs text-muted">无外部媒体预览</div>`
                    }
                    <div class="media-overlay-top">
                      <span class="ws-badge ws-badge-gold">${escHtml(na.asset_type)}</span>
                      <span class="ws-badge ${na.review_status === "已入选" ? "ws-badge-ok" : "ws-badge"}">${escHtml(na.review_status)}</span>
                    </div>
                  </div>
                  <div class="media-card-body">
                    <div>
                      <div class="text-xs" style="font-weight:600;">${escHtml(na.title)}</div>
                      <div class="text-xxs text-muted" style="margin-top:3px;">模型：${escHtml(na.model_name || "-")}</div>
                    </div>
                    <div class="flex-row justify-between">
                      ${na.notion_url ? `<a href="${escHtml(na.notion_url)}" target="_blank" rel="noopener" class="text-xxs">Notion 原页 ↗</a>` : `<span></span>`}
                      ${na.r2_url ? `<a href="${escHtml(na.r2_url)}" target="_blank" rel="noopener" class="text-xxs">R2 原片 ↗</a>` : ""}
                    </div>
                  </div>
                </div>`
              )
              .join("")}
          </div>`;
  } else if (cur === "models") {
    bodyHtml = `
      <div class="stack-md">
        <div class="ws-panel-subtle flex-row justify-between flex-wrap">
          <span class="text-xs">在役签约数字模特白名单：<strong class="text-gold">EU-03 (Mila) · EU-01 (Alina) · AS-03 (Yue 月)</strong></span>
          <span class="ws-badge ws-badge-err">已自动拦截禁用淘汰模特</span>
        </div>
        ${notion.models
          .map((m) => {
            let angles = {};
            try {
              angles = JSON.parse(m.angles_json || "{}");
            } catch {}
            const entries = Object.entries(angles);
            return `
              <div class="ws-panel-subtle stack-md">
                <div class="flex-row justify-between flex-wrap">
                  <div>
                    <span class="ws-badge ws-badge-gold">${escHtml(m.code)}</span>
                    <strong style="margin-left:8px;font-size:15px;">${escHtml(m.title)}</strong>
                  </div>
                  ${m.code === "EU-03" ? `<span class="ws-badge ws-badge-crimson">硬性锁脸：Smooth rounded chin with NO chin cleft</span>` : ""}
                </div>
                <div class="ws-grid-5">
                  ${(entries.length ? entries : [["primary", m.primary_r2_url]])
                    .map(([ak, val]) => {
                      const u = typeof val === "string" ? val : val?.r2_url;
                      return `
                        <div class="media-card">
                          <div class="media-thumb-wrap aspect-4-5">
                            <img src="${escHtml(toThumbUrl(u, 480))}" alt="${escHtml(m.code)} ${escHtml(ak)}" loading="lazy" decoding="async" />
                          </div>
                          <div class="media-card-body" style="padding:8px;">
                            <div class="text-xxs mono text-gold">${escHtml(ak)}</div>
                            <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-use-ref-in-image="${escHtml(u)}">送入平面生图</button>
                          </div>
                        </div>`;
                    })
                    .join("")}
                </div>
              </div>`;
          })
          .join("")}
      </div>`;
  } else if (cur === "refs") {
    bodyHtml =
      notion.references.length === 0
        ? `<div class="text-xs text-muted" style="padding:24px;text-align:center;">同步 Notion 后将在此展示参考与灵感库（竞品拆解、光影 Moodboard、镜头构图参考）。</div>`
        : `<div class="ws-grid-4">
            ${notion.references
              .map(
                (rf) => `
                <div class="media-card">
                  ${rf.media_url ? `<div class="media-thumb-wrap aspect-4-5"><img src="${escHtml(toThumbUrl(rf.media_url, 480))}" alt="${escHtml(rf.title)}" loading="lazy" decoding="async" /></div>` : ""}
                  <div class="media-card-body">
                    <div>
                      <span class="ws-badge ws-badge-gold">${escHtml(rf.category)}</span>
                      <div class="text-xs" style="font-weight:600;margin-top:6px;">${escHtml(rf.title)}</div>
                      <p class="text-xxs text-muted line-clamp-2" style="margin-top:4px;">${escHtml(rf.notes)}</p>
                    </div>
                    <div class="flex-row justify-between">
                      ${rf.media_url ? `<button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-use-ref-in-image="${escHtml(rf.media_url)}">作光影参考</button>` : `<span></span>`}
                      ${rf.notion_url ? `<a href="${escHtml(rf.notion_url)}" target="_blank" rel="noopener" class="text-xxs">Notion ↗</a>` : ""}
                    </div>
                  </div>
                </div>`
              )
              .join("")}
          </div>`;
  } else {
    bodyHtml = `
      <div class="stack-md">
        <div class="ws-grid-3">
          ${notion.docs
            .map(
              (d) => `
              <div class="ws-panel-subtle stack-sm">
                <div class="flex-row justify-between">
                  <span class="ws-badge ws-badge-gold">${escHtml(d.doc_key)}</span>
                  ${d.notion_url ? `<a href="${escHtml(d.notion_url)}" target="_blank" rel="noopener" class="text-xxs">在 Notion 打开 ↗</a>` : ""}
                </div>
                <h4 style="font-size:14.5px;">${escHtml(d.title)}</h4>
                <p class="text-xs text-muted" style="white-space:pre-wrap;max-height:220px;overflow-y:auto;">${escHtml(d.content_text)}</p>
              </div>`
            )
            .join("")}
        </div>
        ${
          notion.worklogs.length > 0
            ? `<div class="ws-panel-subtle stack-sm">
                <div class="text-xs text-gold" style="font-weight:600;">Notion 工作日志记录 (${notion.worklogs.length})</div>
                ${notion.worklogs
                  .map(
                    (w) => `
                    <div class="flex-row justify-between text-xs" style="padding:6px 0;border-bottom:1px solid var(--ws-border);">
                      <span>[${escHtml(w.category)}] ${escHtml(w.title)} ${w.summary ? `— ${escHtml(w.summary)}` : ""}</span>
                      <span class="text-xxs text-muted">${escHtml(formatTimeShort(w.created_at))}</span>
                    </div>`
                  )
                  .join("")}
              </div>`
            : ""
        }
      </div>`;
  }

  return `
    <div class="ws-panel stack-md">
      <div class="flex-row flex-wrap">
        ${tabs
          .map(
            ([k, lbl]) => `
            <button type="button" class="ws-btn ws-btn-sm ${cur === k ? "ws-btn-gold" : "ws-btn-surface"}" data-notion-subtab="${k}">
              ${escHtml(lbl)}
            </button>`
          )
          .join("")}
      </div>
      ${bodyHtml}
    </div>
  `;
}

// ==================== 7. 全局键盘快捷键 & DOM 事件绑定 ====================

function ensureKeyboardShortcutBound() {
  if (damKeyHandlerBound) return;
  damKeyHandlerBound = true;
  window.addEventListener("keydown", (e) => {
    if (state.activeTab !== "assets") return;
    const dam = state.damState;
    if (!dam) return;

    const tag = (document.activeElement?.tagName || "").toUpperCase();
    const isTyping = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

    if (e.key === "Escape") {
      if (dam.modal) {
        dam.modal = null;
        renderAssetExplorer();
      } else if (dam.peekKey) {
        closeSidePeek();
      }
      return;
    }

    if (isTyping || dam.modal || !dam.peekKey) return;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      stepSidePeek(-1);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      stepSidePeek(1);
    }
  });
}

function toggleKeySelection(key, checked) {
  const dam = ensureDamState();
  const set = new Set(dam.selectedKeys);
  if (checked) set.add(key);
  else set.delete(key);
  dam.selectedKeys = Array.from(set);
  renderAssetExplorer();
}

function bindAssetExplorerEvents() {
  const host = document.getElementById("viewAssetExplorer");
  if (!host) return;
  const dam = ensureDamState();

  // 1. 顶部 KPI 快捷跳转
  host.querySelectorAll("[data-kpi-collection]").forEach((el) => {
    el.addEventListener("click", () => {
      state.assetSubView = "r2";
      state.syncUrlHash?.();
      const col = BUILTIN_COLLECTIONS.find((c) => c.id === el.dataset.kpiCollection);
      if (col) applySmartCollection(col);
    });
  });
  host.querySelectorAll("[data-kpi-link]").forEach((el) => {
    el.addEventListener("click", () => {
      state.assetSubView = "r2";
      state.syncUrlHash?.();
      dam.activeCollectionId = "";
      dam.filters = { ...emptyFilters(), link_status: el.dataset.kpiLink, sort: dam.filters.sort };
      loadDamAssets({ resetOffset: true });
    });
  });
  host.querySelectorAll("[data-kpi-subview]").forEach((el) => {
    el.addEventListener("click", () => {
      state.assetSubView = el.dataset.kpiSubview;
      state.syncUrlHash?.();
      if (state.assetSubView === "notion" && !state.assetsOverview) {
        loadAssetsOverview();
      } else {
        renderAssetExplorer();
      }
    });
  });

  // 2. 子视图切换（融合 DAM vs Notion 6 大库）
  host.querySelectorAll("[data-asset-subview]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.assetSubView = btn.dataset.assetSubview;
      state.syncUrlHash?.();
      if (state.assetSubView === "notion" && !state.assetsOverview) {
        loadAssetsOverview();
      } else {
        renderAssetExplorer();
      }
    });
  });

  host.querySelectorAll("[data-notion-subtab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.notionSubTab = btn.dataset.notionSubtab;
      renderAssetExplorer();
    });
  });

  // 3. 顶部全局运维按钮
  host.querySelector("#openDamUploadModalBtn")?.addEventListener("click", () => {
    dam.modal = { type: "upload" };
    renderAssetExplorer();
  });

  host.querySelector("#reindexR2Btn")?.addEventListener("click", async (e) => {
    if (!state.cloudMode) return showToast("请在云端模式下扫描 R2 存储桶", "error");
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = "正在遍历 R2 全桶...";
    try {
      const res = await apiCall("/r2/reindex", "POST", {});
      showToast(
        `R2 对账完成：扫描桶对象 ${res.scanReport?.bucketScanned ?? 0} 个，业务引用 ${res.scanReport?.dbIndexed ?? 0} 个`,
        "success"
      );
      await loadDamAssets({ silent: true });
      await loadAssetsOverview();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "↻ 扫描 R2 全桶对账";
    }
  });

  host.querySelector("#rulesApplyPreviewBtn")?.addEventListener("click", () => {
    openRulesPreviewModal();
  });

  host.querySelector("#backfillQcBtn")?.addEventListener("click", (e) => {
    executeBackfill(e.currentTarget);
  });

  host.querySelector("#syncAllNotionBtn")?.addEventListener("click", async (e) => {
    if (!state.cloudMode) return showToast("请在云端模式下执行 Notion 全量同步", "error");
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = "正在同步 Notion 6 大库...";
    try {
      const res = await apiCall("/notion/sync", "POST", {});
      const r = res.report || {};
      showToast(
        `同步成功：SKU ${r.skus || 0} · 脚本 ${r.scripts || 0} · 素材 ${r.assets || 0} · 模特 ${r.models || 0} · 参考 ${r.refs || 0} · 文档 ${r.docs || 0}`,
        "success"
      );
      await refreshWorkspace();
      await loadAssetsOverview();
      await loadDamAssets({ silent: true });
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "⇄ 同步 Notion 6 大库";
    }
  });

  // 4. 侧栏 Smart Collections / Saved Views / 目录树
  host.querySelectorAll("[data-dam-collection]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const col = BUILTIN_COLLECTIONS.find((c) => c.id === btn.dataset.damCollection);
      if (col) applySmartCollection(col);
    });
  });

  host.querySelectorAll("[data-dam-custom-col]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const col = (dam.collections || []).find((c) => String(c.id) === String(btn.dataset.damCustomCol));
      if (col) applySmartCollection(col);
    });
  });

  host.querySelectorAll("[data-dam-saved-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const vw = (dam.views || []).find((v) => String(v.id) === String(btn.dataset.damSavedView));
      if (vw) applySavedView(vw);
    });
  });

  host.querySelector("#damFolderDetails")?.addEventListener("toggle", (e) => {
    dam.foldersExpanded = e.currentTarget.open;
  });

  host.querySelectorAll("[data-r2-prefix]").forEach((btn) => {
    btn.addEventListener("click", () => {
      dam.activeCollectionId = "";
      const pfx = btn.dataset.r2Prefix || "";
      dam.filters.prefix = pfx;
      if (pfx.startsWith("drafts/") || pfx.startsWith("archive/trash/")) {
        dam.filters.include_drafts = true;
      }
      loadDamAssets({ resetOffset: true });
    });
  });

  host.querySelector("#openSaveCollectionBtn")?.addEventListener("click", () => {
    dam.modal = { type: "save_collection" };
    renderAssetExplorer();
  });

  host.querySelector("#openSaveViewBtn")?.addEventListener("click", () => {
    dam.modal = { type: "save_view" };
    renderAssetExplorer();
  });

  // 5. 视图切换、看板分组与多维筛选
  host.querySelectorAll("[data-dam-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      dam.viewMode = btn.dataset.damView;
      renderAssetExplorer();
    });
  });

  host.querySelector("#damBoardGroupBy")?.addEventListener("change", (e) => {
    dam.boardGroupBy = e.target.value;
    renderAssetExplorer();
  });

  host.querySelector("#damSortSelect")?.addEventListener("change", (e) => {
    dam.filters.sort = e.target.value;
    loadDamAssets({ resetOffset: true });
  });

  host.querySelector("#damIncludeDraftsChk")?.addEventListener("change", (e) => {
    dam.filters.include_drafts = Boolean(e.target.checked);
    loadDamAssets({ resetOffset: true });
  });

  const bindFilterSelect = (id, key) => {
    host.querySelector(`#${id}`)?.addEventListener("change", (e) => {
      dam.activeCollectionId = "";
      dam.filters[key] = e.target.value;
      if (key === "asset_kind") dam.filters.asset_kinds = "";
      loadDamAssets({ resetOffset: true });
    });
  };
  bindFilterSelect("damFilterMedia", "media_type");
  bindFilterSelect("damFilterKind", "asset_kind");
  bindFilterSelect("damFilterReview", "review_status");
  bindFilterSelect("damFilterQc", "qc_status");
  bindFilterSelect("damFilterSku", "sku_id");
  bindFilterSelect("damFilterTag", "tag_id");

  const runSearch = () => {
    dam.filters.q = host.querySelector("#damSearchInput")?.value?.trim() || "";
    loadDamAssets({ resetOffset: true });
  };
  host.querySelector("#damSearchBtn")?.addEventListener("click", runSearch);
  host.querySelector("#damSearchInput")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") runSearch();
  });

  host.querySelector("#damResetFiltersBtn")?.addEventListener("click", () => {
    dam.activeCollectionId = "builtin_all";
    dam.activeViewId = "";
    dam.filters = emptyFilters();
    loadDamAssets({ resetOffset: true });
  });

  // 6. 多选、视频点击播放覆盖层与全选
  host.querySelectorAll("[data-dam-lazy-play]").forEach((playBtn) => {
    playBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const wrap = playBtn.closest(".ws-video-lazy-wrap");
      const v = wrap?.querySelector("video");
      if (!v) return;
      if (!v.getAttribute("src") && v.dataset.src) {
        v.src = v.dataset.src;
        v.load();
      }
      v.controls = true;
      v.muted = false;
      playBtn.classList.add("is-hidden");
      v.play().catch(() => {
        v.muted = true;
        v.play().catch(() => {});
      });
    });
  });

  const toggleAllPage = (checked) => {
    const set = new Set(dam.selectedKeys);
    dam.items.forEach((it) => {
      if (checked) set.add(it.r2_key);
      else set.delete(it.r2_key);
    });
    dam.selectedKeys = Array.from(set);
    renderAssetExplorer();
  };
  host.querySelector("#damSelectAllPageChk")?.addEventListener("change", (e) => toggleAllPage(e.target.checked));
  host.querySelector("#damTableSelectAll")?.addEventListener("change", (e) => toggleAllPage(e.target.checked));

  host.querySelectorAll("[data-stop-peek]").forEach((el) => {
    el.addEventListener("click", (e) => e.stopPropagation());
  });

  host.querySelectorAll("[data-dam-select-key]").forEach((chk) => {
    chk.addEventListener("click", (e) => e.stopPropagation());
    chk.addEventListener("change", (e) => {
      toggleKeySelection(chk.dataset.damSelectKey, e.target.checked);
    });
  });

  // 7. 打开 Side-Peek（排除点击正在播放的视频控件）
  host.querySelectorAll("[data-dam-open-peek]").forEach((el) => {
    el.addEventListener("click", (e) => {
      if (e.target.closest("input, select, option, a, video[controls], button[data-stop-peek]")) return;
      openSidePeek(el.dataset.damOpenPeek);
    });
  });

  // 8. Table 行内 <select> 实时更新
  host.querySelectorAll("[data-inline-key]").forEach((sel) => {
    sel.addEventListener("click", (e) => e.stopPropagation());
    sel.addEventListener("change", (e) => {
      const key = sel.dataset.inlineKey;
      const field = sel.dataset.inlineField;
      const val = e.target.value;
      const syncNotion = field === "review_status" && (val === "已入选" || val === "废弃");
      executeBatchPatch([key], { [field]: val }, syncNotion, "表格行内属性已保存");
    });
  });

  // 9. Board 拖拽分栏
  host.querySelectorAll(".dam-board-card[draggable='true']").forEach((card) => {
    card.addEventListener("dragstart", (e) => {
      e.dataTransfer?.setData("text/plain", card.dataset.dragKey || "");
      card.classList.add("is-dragging");
    });
    card.addEventListener("dragend", () => {
      card.classList.remove("is-dragging");
      host.querySelectorAll(".dam-board-col.is-drag-over").forEach((c) => c.classList.remove("is-drag-over"));
    });
  });

  host.querySelectorAll(".dam-board-col[data-drop-group-field]").forEach((col) => {
    col.addEventListener("dragover", (e) => {
      e.preventDefault();
      col.classList.add("is-drag-over");
    });
    col.addEventListener("dragleave", (e) => {
      if (!col.contains(e.relatedTarget)) col.classList.remove("is-drag-over");
    });
    col.addEventListener("drop", (e) => {
      e.preventDefault();
      col.classList.remove("is-drag-over");
      const dragKey = e.dataTransfer?.getData("text/plain") || "";
      if (!dragKey) return;
      const field = col.dataset.dropGroupField;
      const newVal = col.dataset.dropGroupValue ?? "";
      const existing = dam.items.find((x) => x.r2_key === dragKey);
      if (!existing) return;
      const curVal =
        field === "review_status"
          ? existing.review_status || "待筛选"
          : field === "sku_id"
          ? existing.sku_id || ""
          : existing.asset_kind || "";
      if (curVal === newVal) return;

      const syncNotion = field === "review_status" && (newVal === "已入选" || newVal === "废弃");
      executeBatchPatch([dragKey], { [field]: newVal }, syncNotion, `看板拖拽归类为「${newVal || "未归属"}」`);
    });
  });

  // 10. 分页按钮
  host.querySelector("#damPrevPageBtn")?.addEventListener("click", () => {
    dam.offset = Math.max(0, dam.offset - dam.limit);
    loadDamAssets({ resetOffset: false });
  });
  host.querySelector("#damNextPageBtn")?.addEventListener("click", () => {
    if (dam.offset + dam.limit < dam.total) {
      dam.offset += dam.limit;
      loadDamAssets({ resetOffset: false });
    }
  });

  // 11. 悬浮批量操作栏 & Undo
  host.querySelector("#damClearSelectionBtn")?.addEventListener("click", () => {
    dam.selectedKeys = [];
    renderAssetExplorer();
  });
  host.querySelector("#damBulkClaimBtn")?.addEventListener("click", () => {
    dam.modal = { type: "claim" };
    renderAssetExplorer();
  });
  host.querySelector("#damBulkStatusBtn")?.addEventListener("click", () => {
    dam.modal = { type: "status" };
    renderAssetExplorer();
  });
  host.querySelector("#damBulkTagBtn")?.addEventListener("click", () => {
    dam.modal = { type: "tags" };
    renderAssetExplorer();
  });
  host.querySelector("#damBulkDiscardBtn")?.addEventListener("click", () => {
    dam.modal = { type: "discard" };
    renderAssetExplorer();
  });
  host.querySelectorAll("[data-dam-undo]").forEach((btn) => {
    btn.addEventListener("click", () => executeUndo());
  });

  // 12. Side-Peek 事件
  host.querySelector("#damPeekBackdrop")?.addEventListener("click", (e) => {
    if (e.target.id === "damPeekBackdrop") closeSidePeek();
  });
  host.querySelector("#damPeekCloseBtn")?.addEventListener("click", closeSidePeek);
  host.querySelector("#damPeekPrevBtn")?.addEventListener("click", () => stepSidePeek(-1));
  host.querySelector("#damPeekNextBtn")?.addEventListener("click", () => stepSidePeek(1));

  host.querySelectorAll("[data-peek-toggle-tag]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tid = String(btn.dataset.peekToggleTag);
      const set = new Set((dam.peekDraftTags || []).map(String));
      if (set.has(tid)) set.delete(tid);
      else set.add(tid);
      dam.peekDraftTags = Array.from(set);
      // 仅更新按钮状态，保留用户在输入框里的未保存草稿
      const active = set.has(tid);
      btn.classList.toggle("active", active);
      const tagName = (dam.tags || []).find((t) => String(t.id) === tid)?.name || tid;
      btn.textContent = `${active ? "✓ " : "+ "}${tagName}`;
    });
  });

  host.querySelectorAll("[data-copy-r2-url]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const url = btn.dataset.copyR2Url || "";
      try {
        await navigator.clipboard.writeText(url);
        showToast("已复制 R2 直链到剪贴板", "success");
      } catch {
        showToast("复制失败，请点击右上角「原件 ↗」获取链接", "error");
      }
    });
  });

  host.querySelector("#peekSemanticGazeSelect")?.addEventListener("change", (e) => {
    const sel = e.currentTarget;
    const key = sel.dataset.semanticR2Key || dam.peekKey;
    if (!key) return;
    sel.disabled = true;
    saveR2ObjectSemanticTag(key, { gaze_tag: sel.value });
  });

  host.querySelector("#peekSemanticViewSelect")?.addEventListener("change", (e) => {
    const sel = e.currentTarget;
    const key = sel.dataset.semanticR2Key || dam.peekKey;
    if (!key) return;
    sel.disabled = true;
    saveR2ObjectSemanticTag(key, { view_tag: sel.value });
  });

  host.querySelectorAll("[data-peek-semantic-field]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.semanticR2Key || dam.peekKey;
      const field = btn.dataset.peekSemanticField;
      const val = btn.dataset.peekSemanticVal;
      if (!key || !field) return;
      btn.disabled = true;
      saveR2ObjectSemanticTag(key, { [field]: val });
    });
  });

  host.querySelector("#damPeekSaveBtn")?.addEventListener("click", async () => {
    const key = dam.peekKey;
    if (!key) return;
    const origTagIds = new Set(
      ((dam.peekDetail?.tags || dam.peekDetail?.asset?.tags || [])).map((t) => String(t.id))
    );
    const nextTagIds = new Set((dam.peekDraftTags || []).map(String));
    const add_tags = Array.from(nextTagIds).filter((id) => !origTagIds.has(id));
    const remove_tags = Array.from(origTagIds).filter((id) => !nextTagIds.has(id));

    const patch = {
      display_title: host.querySelector("#peekDisplayTitle")?.value?.trim() ?? "",
      sku_id: host.querySelector("#peekSkuId")?.value ?? "",
      project_id: host.querySelector("#peekProjectId")?.value ?? "",
      asset_kind: host.querySelector("#peekAssetKind")?.value ?? "",
      review_status: host.querySelector("#peekReviewStatus")?.value ?? "待筛选",
      notes: host.querySelector("#peekNotes")?.value ?? "",
    };
    if (add_tags.length) patch.add_tags = add_tags;
    if (remove_tags.length) patch.remove_tags = remove_tags;

    const syncNotion = Boolean(host.querySelector("#peekSyncNotionChk")?.checked);
    await executeBatchPatch([key], patch, syncNotion, "资产属性已保存");
  });

  // 13. 模态框事件
  host.querySelector("#damModalBackdrop")?.addEventListener("click", (e) => {
    if (e.target.id === "damModalBackdrop") {
      dam.modal = null;
      renderAssetExplorer();
    }
  });
  host.querySelectorAll("[data-dam-close-modal]").forEach((btn) => {
    btn.addEventListener("click", () => {
      dam.modal = null;
      renderAssetExplorer();
    });
  });

  host.querySelector("#modalClaimSubmitBtn")?.addEventListener("click", () => {
    executeClaimBatch({
      keys: [...dam.selectedKeys],
      sku_id: host.querySelector("#modalClaimSku")?.value || "WS-LIP-001",
      asset_kind: host.querySelector("#modalClaimKind")?.value || "packshot",
      display_title: host.querySelector("#modalClaimTitle")?.value?.trim() || "",
      bind_as_sku_asset: Boolean(host.querySelector("#modalClaimBindSkuChk")?.checked),
      sync_notion: Boolean(host.querySelector("#modalClaimSyncNotionChk")?.checked),
    });
  });

  host.querySelector("#modalStatusSubmitBtn")?.addEventListener("click", async () => {
    const status = host.querySelector("#modalStatusSelect")?.value || "待筛选";
    const syncNotion = Boolean(host.querySelector("#modalStatusSyncNotionChk")?.checked);
    const keys = [...dam.selectedKeys];
    dam.modal = null;
    dam.selectedKeys = [];
    await executeBatchPatch(keys, { review_status: status }, syncNotion, `批量更新状态为「${status}」`);
  });

  host.querySelector("#modalTagSubmitBtn")?.addEventListener("click", async () => {
    const add_tags = Array.from(host.querySelectorAll("[data-modal-add-tag]:checked")).map(
      (el) => el.dataset.modalAddTag
    );
    const remove_tags = Array.from(host.querySelectorAll("[data-modal-remove-tag]:checked")).map(
      (el) => el.dataset.modalRemoveTag
    );
    if (!add_tags.length && !remove_tags.length) {
      return showToast("请至少选择一个要追加或移除的标签", "error");
    }
    const keys = [...dam.selectedKeys];
    dam.modal = null;
    dam.selectedKeys = [];
    await executeBatchPatch(keys, { add_tags, remove_tags }, false, "批量标签已更新");
  });

  host.querySelector("#modalDiscardSubmitBtn")?.addEventListener("click", async () => {
    const keys = [...dam.selectedKeys];
    dam.modal = null;
    dam.selectedKeys = [];
    await executeBatchPatch(keys, { review_status: "废弃" }, true, "已批量标记为废弃");
  });

  host.querySelector("#modalRulesExecuteBtn")?.addEventListener("click", () => {
    executeRulesApply();
  });

  host.querySelector("#modalSaveColSubmitBtn")?.addEventListener("click", () => {
    const title = host.querySelector("#modalColTitle")?.value || "";
    const icon = host.querySelector("#modalColIcon")?.value || "✦";
    executeSaveCollection(title, icon);
  });

  host.querySelector("#modalSaveViewSubmitBtn")?.addEventListener("click", () => {
    const title = host.querySelector("#modalViewTitle")?.value || "";
    executeSaveView(title);
  });

  // 本地素材上传模态框事件
  const uploadFileEl = host.querySelector("#modalUploadFile");
  const uploadSkuEl = host.querySelector("#modalUploadSku");
  const uploadPresetEl = host.querySelector("#modalUploadFolderPreset");
  const uploadFolderEl = host.querySelector("#modalUploadFolderInput");
  const uploadTitleEl = host.querySelector("#modalUploadTitle");
  const uploadMetaEl = host.querySelector("#modalUploadFileMeta");

  uploadFileEl?.addEventListener("change", () => {
    const f = uploadFileEl.files?.[0];
    if (!f) {
      if (uploadMetaEl) uploadMetaEl.textContent = "尚未选择文件";
      return;
    }
    if (uploadMetaEl) {
      uploadMetaEl.textContent = `已选文件：${f.name} · ${formatBytes(f.size)} · ${f.type || "未知类型"}`;
    }
    if (uploadTitleEl && !uploadTitleEl.value.trim()) {
      uploadTitleEl.value = f.name.replace(/\.[^.]+$/, "");
    }
  });

  uploadSkuEl?.addEventListener("change", () => {
    const chosenSku = uploadSkuEl.value;
    if (uploadPresetEl && chosenSku && chosenSku !== "ALL") {
      if (uploadPresetEl.options[0]) {
        uploadPresetEl.options[0].value = `sku/${chosenSku}/refs/`;
        uploadPresetEl.options[0].textContent = `SKU 参考图 (sku/${chosenSku}/refs/)`;
      }
      if (uploadPresetEl.options[1]) {
        uploadPresetEl.options[1].value = `sku/${chosenSku}/uploads/`;
        uploadPresetEl.options[1].textContent = `SKU 通用素材 (sku/${chosenSku}/uploads/)`;
      }
      if (uploadFolderEl && uploadFolderEl.value.startsWith("sku/")) {
        const suffix = uploadFolderEl.value.includes("/uploads") ? "uploads/" : "refs/";
        uploadFolderEl.value = `sku/${chosenSku}/${suffix}`;
      }
    }
  });

  uploadPresetEl?.addEventListener("change", () => {
    if (uploadFolderEl) uploadFolderEl.value = uploadPresetEl.value;
  });

  host.querySelector("#modalUploadSubmitBtn")?.addEventListener("click", () => {
    const file = uploadFileEl?.files?.[0] || null;
    executeLocalAssetUpload({
      file,
      sku_id: uploadSkuEl?.value || "WS-LIP-001",
      folder: uploadFolderEl?.value || "",
      title: uploadTitleEl?.value || "",
      asset_role: host.querySelector("#modalUploadAssetRole")?.value || "",
      sync_notion: Boolean(host.querySelector("#modalUploadSyncNotion")?.checked),
    });
  });
}

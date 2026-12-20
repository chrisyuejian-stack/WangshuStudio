/**
 * 望舒 WangShu Creative OS v3.1 — 交互式连续性与视频节点连线画布 (Video Continuity & Node-Wire Canvas)
 * 核心能力：
 *  1. 零手动 URL 输入：通过端口语义连线自动推断生成模式（单帧 I2V / 首尾帧 FLF / 尾帧续写 / Aleph 2.0 换物换场景）
 *  2. 节点拖拽实时刷新 SVG 贝塞尔连线、画布拖拽平移与滚轮/按钮缩放、一键左至右自动布局、D1 拓扑持久化
 *  3. 内置望舒 Prompt 预设词一键追加、Seed 复现、双模型并发盲测 (Shootout)、实时 USD 费用预估与二次确认
 *  4. 音频轨节点 (ElevenLabs 俄语旁白 / Foley 拟音)、母板黑帧 QC 安全化改写重绘、FCP 多轨工程直连导出
 */

import {
  state,
  escHtml,
  apiCall,
  showToast,
  refreshWorkspace,
  toThumbUrl,
  toPlayableVideoUrl,
  openStudioConfirm,
  attachMediaHealthProbes,
  saveLocalDemoStore,
  getShotMode,
} from "../state.js";
import { INITIAL_SEED } from "../demo_seed.js";
import {
  renderVideoQaAndTrimHtml,
  mountVideoQaAndTrim,
  getJobTrimBounds,
} from "../video_qa_strip.js";

const NODE_WIDTH = 236;
const FORBIDDEN_MODELS = new Set(["EU-02", "AS-01", "AS-02"]);
const EU03_CHIN_GUARDRAIL =
  "Smooth, gently rounded natural chin with NO chin cleft and NO chin dimple.";

// 品牌红线禁词（保留否定语境豁免）
const BRAND_FORBIDDEN_WORDS = [
  "古装",
  "汉服",
  "发冠",
  "花钿",
  "影楼",
  "红灯笼",
  "亚克力",
  "未定稿纸盒",
  "100%不掉色",
  "治疗唇炎",
];

// 离线/未加载 D1 时的望舒高定 Prompt 预设词兜底
const FALLBACK_PRESETS = [
  {
    id: "preset_ws_light_3200k",
    category: "光影场景",
    title: "3200K 暖洞石剧院光影",
    prompt_text:
      "Intimate dimly lit luxury European theater powder vestibule with warm honed travertine stone walls, minimalist frameless mirror catching warm 3200K golden tungsten wall-sconce light, heavy dark walnut door with golden foyer light seam, deep velvety shadows, subtle 35mm film grain.",
    scope: "global",
  },
  {
    id: "preset_ws_eu03_chin",
    category: "锁脸护栏",
    title: "EU-03 圆润无沟下巴兜底词",
    prompt_text:
      "EU-03 Mila, sleek honey-brown straight hair, calm blue-grey eyes. Smooth, gently rounded natural chin with NO chin cleft and NO chin dimple. Authentic candid European arthouse cinema expression with zero stiff commercial smile.",
    scope: "global",
  },
  {
    id: "preset_ws_lip001_spec",
    category: "SKU规格",
    title: "WS-LIP-001 细长方管物理规格",
    prompt_text:
      "WangShu WS-LIP-001 luxury lipstick: slender 3.93:1 warm ivory porcelain square outer case (#F4EBDE, 20.5x20.5x68.5mm) crowned with a 12mm mirror-gold dome knob finial (total 80.5mm), champagne-gold (#DEBA76) plum blossom, single-frame seal and WANGSHU serif wordmark; pull-out stepped mirror-gold cylindrical inner tube held at true 80.5mm finger scale.",
    scope: "global",
  },
  {
    id: "preset_ws_motion_mirror",
    category: "电影运镜",
    title: "50mm 镜前缓慢推近定场",
    prompt_text:
      "Subtle 50mm cinema push-in. She finishes pressing her luminous satin red lips together, lowers her hand smoothly out of frame, and lifts her calm poised gaze toward her mirror reflection as warm 3200K sconce light glints gently.",
    scope: "video",
  },
  {
    id: "preset_ws_motion_door",
    category: "电影运镜",
    title: "35mm 推门步入金色散景（衔接转场）",
    prompt_text:
      "Smooth 35mm tracking cinema shot. She pushes open the dark walnut vestibule door and glides forward into warm defocused golden chandelier bokeh of the theater foyer, a subtle draft stirring loose hair strands.",
    scope: "video",
  },
];

// 语义连线视觉样式
const EDGE_STYLE_META = {
  model_anchor: {
    label: "人物参考",
    color: "#DEBA76",
    dash: "",
  },
  product_ref: {
    label: "SKU参考",
    color: "#F4EBDE",
    dash: "7 5",
  },
  scene_ref: {
    label: "场景参考",
    color: "#7EC8B0",
    dash: "6 4",
  },
  shot_continuity: {
    label: "妆造继承",
    color: "#DEBA76",
    dash: "4 3",
  },
  anchor_derive: {
    label: "妆造继承",
    color: "#DEBA76",
    dash: "4 3",
  },
  first_frame: {
    label: "首帧",
    color: "#9E1B24",
    dash: "",
  },
  last_frame: {
    label: "尾帧",
    color: "#9E1B24",
    dash: "",
  },
  extend_from: {
    label: "源视频/换景",
    color: "#9E1B24",
    dash: "",
  },
  sequence_next: {
    label: "FCP主轨",
    color: "#9E1B24",
    dash: "",
  },
  audio_track: {
    label: "音频轨",
    color: "#B89C66",
    dash: "3 4",
  },
};

const NODE_TYPE_META = {
  model_ref: { tag: "模特母版", badgeCls: "ws-badge-gold", icon: "◈" },
  sku_ref: { tag: "SKU 母版", badgeCls: "ws-badge", icon: "❖" },
  scene_ref: { tag: "场景母版", badgeCls: "ws-badge-celadon", icon: "🏛" },
  master_image: { tag: "分镜帧", badgeCls: "ws-badge-gold", icon: "▣" },
  video_clip: { tag: "AI 视频", badgeCls: "ws-badge-crimson", icon: "▶" },
  live_footage: { tag: "实拍原片", badgeCls: "ws-badge-celadon", icon: "🎥" },
  audio_clip: { tag: "音轨素材", badgeCls: "ws-badge-warn", icon: "♪" },
  fcp_output: { tag: "FCP 导出", badgeCls: "ws-badge-ok", icon: "⌘" },
};

const NODE_PORTS = {
  model_ref: {
    inputs: [],
    outputs: [{ name: "out", label: "人物输出" }],
  },
  sku_ref: {
    inputs: [],
    outputs: [{ name: "out", label: "SKU 输出" }],
  },
  scene_ref: {
    inputs: [],
    outputs: [{ name: "out", label: "场景输出" }],
  },
  master_image: {
    inputs: [
      { name: "model", label: "人物" },
      { name: "sku", label: "产品" },
      { name: "scene", label: "场景" },
      { name: "anchor", label: "妆造继承" },
    ],
    outputs: [
      { name: "out", label: "首帧输出" },
      { name: "end_out", label: "尾帧输出" },
    ],
  },
  video_clip: {
    inputs: [
      { name: "first", label: "首帧" },
      { name: "last", label: "尾帧" },
      { name: "extend", label: "续写/实拍源" },
      { name: "ref", label: "SKU/场景参考" },
    ],
    outputs: [{ name: "out", label: "视频输出" }],
  },
  live_footage: {
    inputs: [],
    outputs: [{ name: "out", label: "视频输出" }],
  },
  audio_clip: {
    inputs: [],
    outputs: [{ name: "out", label: "音轨输出" }],
  },
  fcp_output: {
    inputs: [
      { name: "seq", label: "FCP主轨入列" },
      { name: "audio", label: "音轨入列" },
    ],
    outputs: [],
  },
};

const IMAGE_MODEL_CATALOG = {
  "fal:flux-kontext-multi": {
    name: "Flux Kontext Max Multi（多视角融合 · 最多 4 图）",
    flatCost: 0.08,
    maxRefImages: 4,
  },
  "fal:flux-kontext": {
    name: "Flux Pro Kontext（单图精细连续性微调 · 1 图）",
    flatCost: 0.04,
    maxRefImages: 1,
  },
};

const VIDEO_MODEL_CATALOG = {
  "fal:seedance-2.5": {
    name: "Seedance 2.5（物理/原生音画旗舰）",
    perSec: 0.16,
    durations: [5, 10, 15],
    maxRefImages: 6,
    supportsElements: true,
    supportsAudio: true,
  },
  "fal:seedance-2.5-fast": {
    name: "Seedance 2.5 Fast（低价极速试拍）",
    perSec: 0.05,
    durations: [5, 10],
    maxRefImages: 2,
    isDraftTier: true,
    heroTarget: "fal:seedance-2.5",
  },
  "fal:kling-o3-pro": {
    name: "Kling O3 Pro（@Element / 多镜连拍）",
    perSec: 0.22,
    durations: [5, 10, 15],
    maxRefImages: 4,
    supportsElements: true,
    supportsMultiPrompt: true,
    supportsAudio: true,
  },
  "fal:kling-motion-control": {
    name: "Kling v3 Motion Control（实拍动作迁移）",
    perSec: 0.18,
    durations: [5, 10],
    maxRefImages: 1,
    isPerformance: true,
  },
  "runway:act-two": {
    name: "Runway Act-Two（微表情/手势表演驱动）",
    perSec: 0.05,
    durations: [5, 10],
    maxRefImages: 1,
    isPerformance: true,
  },
  "runway:gen4.5": { name: "Runway Gen-4.5（旗舰电影 I2V）", perSec: 0.12, durations: [5, 10], maxRefImages: 2 },
  "runway:gen4_turbo": {
    name: "Runway Gen-4 Turbo（极速试拍）",
    perSec: 0.05,
    durations: [5, 10],
    maxRefImages: 2,
    isDraftTier: true,
    heroTarget: "runway:gen4.5",
  },
  "fal:kling-v3-pro": { name: "可灵 Kling 3.0 Pro（手部持管 / FLF）", perSec: 0.14, durations: [5, 10], maxRefImages: 2 },
  "fal:veo3.1-fast": {
    name: "Google Veo 3.1 Fast（自然物理光影）",
    perSec: 0.10,
    durations: [4, 6, 8],
    maxRefImages: 1,
    supportsAudio: true,
  },
  "fal:veo3.1-flf": {
    name: "Google Veo 3.1 FLF（首尾帧无缝衔接）",
    perSec: 0.10,
    durations: [4, 6, 8],
    maxRefImages: 2,
    supportsAudio: true,
  },
  "fal:flux3-extend": { name: "Flux 3 Extend 尾帧无缝续写", perSec: 0.12, durations: [5, 8], maxRefImages: 0 },
  "runway:aleph2": { name: "Runway Aleph 2.0（真品换产品/换场景）", perSec: 0.15, durations: [5], maxRefImages: 1 },
};

const SHOOT_MODE_DEFS = [
  {
    id: "i2v",
    label: "文字运镜",
    shortLabel: "文字运镜",
    badgeCls: "ws-badge-ok",
    defaultModel: "fal:seedance-2.5",
    engines: [
      "fal:seedance-2.5",
      "fal:seedance-2.5-fast",
      "fal:kling-o3-pro",
      "runway:gen4.5",
      "runway:gen4_turbo",
      "fal:kling-v3-pro",
      "fal:veo3.1-fast",
    ],
  },
  {
    id: "flf",
    label: "首尾帧 FLF",
    shortLabel: "首尾帧 FLF",
    badgeCls: "ws-badge-gold",
    defaultModel: "fal:veo3.1-flf",
    engines: [
      "fal:veo3.1-flf",
      "fal:seedance-2.5",
      "fal:kling-o3-pro",
      "fal:kling-v3-pro",
      "runway:gen4.5",
      "runway:gen4_turbo",
      "fal:seedance-2.5-fast",
    ],
  },
  {
    id: "performance",
    label: "实拍驱动",
    shortLabel: "实拍驱动",
    badgeCls: "ws-badge-celadon",
    defaultModel: "runway:act-two",
    engines: ["runway:act-two", "fal:kling-motion-control"],
  },
  {
    id: "aleph",
    label: "实拍换景(Aleph)",
    shortLabel: "实拍换景",
    badgeCls: "ws-badge-crimson",
    defaultModel: "runway:aleph2",
    engines: ["runway:aleph2"],
  },
];

const CAMERA_MOTION_PRESETS = [
  { id: "static_micro", label: "静止微动" },
  { id: "slow_push", label: "慢推" },
  { id: "gentle_pan", label: "缓移" },
  { id: "tracking", label: "跟随" },
  { id: "orbit", label: "环绕" },
];

const CAMERA_6_AXES = [
  { key: "pan", label: "横摇 Pan" },
  { key: "tilt", label: "俯仰 Tilt" },
  { key: "dolly", label: "推拉 Dolly" },
  { key: "zoom", label: "变焦 Zoom" },
  { key: "orbit", label: "环绕 Orbit" },
  { key: "roll", label: "滚转 Roll" },
];

const DEFAULT_NEGATIVE_PROMPT =
  "duck face, exaggerated pouting, extra fingers, deformed lipstick tube, telescoping cylinder, automatic door opening, face morphing";

const AUDIO_MODEL_CATALOG = {
  "elevenlabs:tts": { name: "ElevenLabs Multilingual v2（俄语高定旁白）", flatCost: 0.05 },
  "elevenlabs:sfx": { name: "ElevenLabs Foley（开盖磁吸 / 环境拟音）", flatCost: 0.05 },
};

function safeParseJson(raw, fallback = {}) {
  if (!raw) return fallback;
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function genId(prefix) {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

function isRenderableRefUrl(str) {
  const s = String(str || "");
  if (!s || !s.startsWith("http")) return false;
  if (!/\.(png|jpe?g|webp)(\?.*)?$/i.test(s)) return false;
  if (/_README|\/trash\/|\/drafts\//i.test(s)) return false;
  if (/(?:^|\/|_)(EU-02|AS-01|AS-02)(?:_|\/|\.|$)/i.test(s)) return false;
  return true;
}

function getProviderMaxRefImages(modelId, fallback = 1) {
  const prov = (state.providers || []).find((p) => p.id === modelId);
  if (prov && typeof prov.maxRefImages === "number") return prov.maxRefImages;
  if (IMAGE_MODEL_CATALOG[modelId]) return IMAGE_MODEL_CATALOG[modelId].maxRefImages;
  if (VIDEO_MODEL_CATALOG[modelId]) return VIDEO_MODEL_CATALOG[modelId].maxRefImages;
  return fallback;
}

function checkBrandGuardrails(text) {
  const txt = String(text || "");
  const hits = [];
  for (const word of BRAND_FORBIDDEN_WORDS) {
    let idx = txt.indexOf(word);
    while (idx !== -1) {
      const prev = txt.slice(Math.max(0, idx - 6), idx);
      const negated = /(不用|不使用|严禁|禁止|避免|不要|零|无|非|剔除)/.test(prev);
      if (!negated) {
        hits.push(word);
        break;
      }
      idx = txt.indexOf(word, idx + word.length);
    }
  }
  return hits;
}

function estimateModelCostUsd(modelId, durationSec = 5) {
  const dur = Math.max(1, Number(durationSec) || 5);
  const prov = (state.providers || []).find((p) => p.id === modelId);
  if (prov?.pricing?.usd != null) {
    if (prov.pricing.unit === "second") return +(Number(prov.pricing.usd) * dur).toFixed(2);
    return +Number(prov.pricing.usd).toFixed(2);
  }
  if (IMAGE_MODEL_CATALOG[modelId]) {
    return IMAGE_MODEL_CATALOG[modelId].flatCost;
  }
  if (AUDIO_MODEL_CATALOG[modelId]) {
    return AUDIO_MODEL_CATALOG[modelId].flatCost;
  }
  const meta = VIDEO_MODEL_CATALOG[modelId];
  if (meta) {
    return +(meta.perSec * dur).toFixed(2);
  }
  return +(0.09 * dur).toFixed(2);
}

function resolveSemanticEdgeType(sourceNode, sourcePort, targetNode, targetPort) {
  if (!sourceNode || !targetNode) return null;
  if (sourceNode.id === targetNode.id) return null;

  const st = sourceNode.node_type;
  const tt = targetNode.node_type;

  // 分镜槽位 4 语义输入口：model(人物) / sku(产品) / scene(场景) / anchor(跨镜妆造继承)
  if (st === "model_ref" && tt === "master_image" && targetPort === "model") {
    return "model_anchor";
  }
  if (st === "sku_ref" && tt === "master_image" && targetPort === "sku") {
    return "product_ref";
  }
  if (st === "scene_ref" && tt === "master_image" && targetPort === "scene") {
    return "scene_ref";
  }
  if (st === "master_image" && tt === "master_image" && (targetPort === "anchor" || targetPort === "prev")) {
    return "anchor_derive";
  }

  // 视频片段输入口（支持单帧 I2V、同镜/跨镜 FLF 首尾帧衔接、续写 & 实拍原片接入 Aleph 2.0 换景）
  if (st === "master_image" && tt === "video_clip" && targetPort === "first" && sourcePort !== "end_out") {
    return "first_frame";
  }
  if (st === "master_image" && tt === "video_clip" && targetPort === "last") {
    return "last_frame";
  }
  if ((st === "video_clip" || st === "live_footage") && tt === "video_clip" && targetPort === "extend") {
    return "extend_from";
  }
  if (st === "sku_ref" && tt === "video_clip" && targetPort === "ref") {
    return "product_ref";
  }
  if (st === "scene_ref" && tt === "video_clip" && targetPort === "ref") {
    return "scene_ref";
  }

  // FCP 导出汇流口（支持 AI 视频 & 实拍原片直连主轨）
  if ((st === "video_clip" || st === "live_footage") && tt === "fcp_output" && targetPort === "seq") {
    return "sequence_next";
  }
  if (st === "audio_clip" && tt === "fcp_output" && targetPort === "audio") {
    return "audio_track";
  }
  return null;
}

function edgeToPortNames(edge, byId = null) {
  const srcNode = byId?.get(edge.source_node_id) || null;
  const tgtNode = byId?.get(edge.target_node_id) || null;

  switch (edge.edge_type) {
    case "model_anchor":
      return { sourcePort: "out", targetPort: "model" };
    case "product_ref":
      return {
        sourcePort: "out",
        targetPort: tgtNode?.node_type === "master_image" ? "sku" : "ref",
      };
    case "scene_ref":
      return {
        sourcePort: "out",
        targetPort: tgtNode?.node_type === "master_image" ? "scene" : "ref",
      };
    case "shot_continuity":
      return { sourcePort: "out", targetPort: "anchor" };
    case "anchor_derive":
      return {
        sourcePort: "out",
        targetPort: srcNode?.node_type === "model_ref" ? "model" : "anchor",
      };
    case "first_frame":
      return { sourcePort: "out", targetPort: "first" };
    case "last_frame":
      return {
        sourcePort: edge.config?.source_port === "end_out" ? "end_out" : "out",
        targetPort: "last",
      };
    case "extend_from":
      return { sourcePort: "out", targetPort: "extend" };
    case "sequence_next":
      return { sourcePort: "out", targetPort: "seq" };
    case "audio_track":
      return { sourcePort: "out", targetPort: "audio" };
    default:
      return { sourcePort: "out", targetPort: "anchor" };
  }
}

function normalizeServerNode(raw, projectId) {
  const cfg = safeParseJson(raw.config ?? raw.config_json, {});
  return {
    id: raw.id,
    project_id: raw.project_id || projectId,
    node_type: raw.node_type,
    ref_id: raw.ref_id || "",
    label: raw.label || raw.node_type,
    pos_x: Number(raw.pos_x ?? 0),
    pos_y: Number(raw.pos_y ?? 0),
    config: cfg,
  };
}

function normalizeServerEdge(raw, projectId, idx = 0) {
  const cfg = safeParseJson(raw.config ?? raw.config_json, {});
  return {
    id: raw.id || genId("edge"),
    project_id: raw.project_id || projectId,
    source_node_id: raw.source_node_id,
    target_node_id: raw.target_node_id,
    edge_type: raw.edge_type,
    sort_order: Number(raw.sort_order ?? idx + 1),
    config: cfg,
  };
}

/**
 * 读取 model_ref / sku_ref / scene_ref 节点的完整多视角图集（兼容云端实时图集与离线演示种子）
 */
function getPortfolioForNode(node, gs, activeProj) {
  if (!node) return [];
  const cfg = node.config || {};
  const fromNode = Array.isArray(cfg.portfolio) ? cfg.portfolio.filter((it) => isRenderableRefUrl(it?.url)) : [];
  if (fromNode.length > 0) return fromNode;

  const pPacks = gs?.portfolios || {};
  if (node.node_type === "model_ref") {
    if (Array.isArray(pPacks.model) && pPacks.model.length > 0) return pPacks.model;
    const mCode = node.ref_id || activeProj?.model_id || "EU-03";
    if (mCode === "EU-03" && Array.isArray(INITIAL_SEED.demoPortfolios?.model_EU03)) {
      return INITIAL_SEED.demoPortfolios.model_EU03;
    }
    const m = (state.models || []).find((x) => x.code === mCode);
    const urls = [m?.primary_r2_url, cfg.thumb_url, cfg.r2_url, activeProj?.model_ref_url].filter(isRenderableRefUrl);
    return [...new Set(urls)].map((url, idx) => ({ url, code: `${mCode}_0${idx + 1}`, title: `${mCode} 视角 ${idx + 1}` }));
  }

  if (node.node_type === "sku_ref") {
    if (Array.isArray(pPacks.sku) && pPacks.sku.length > 0) return pPacks.sku;
    const skuId = cfg.sku_id || activeProj?.sku_id || "WS-LIP-001";
    if (skuId === "WS-LIP-001" && Array.isArray(INITIAL_SEED.demoPortfolios?.sku_WSLIP001)) {
      return INITIAL_SEED.demoPortfolios.sku_WSLIP001;
    }
    const assets = (state.skuAssets || []).filter((a) => a.sku_id === skuId && a.asset_role !== "lineart" && isRenderableRefUrl(a.r2_url));
    if (assets.length > 0) {
      return assets.map((a) => ({
        url: a.r2_url,
        code: a.sub_key || a.id,
        title: a.title || a.sub_key || skuId,
        role: a.asset_role || "packshot",
      }));
    }
    const fallback = [cfg.thumb_url, cfg.r2_url].filter(isRenderableRefUrl);
    return fallback.map((url, i) => ({ url, code: `${skuId}_${i + 1}`, title: `${skuId} 主图` }));
  }

  if (node.node_type === "scene_ref") {
    if (Array.isArray(pPacks.scene) && pPacks.scene.length > 0) return pPacks.scene;
    const scenes = (state.sceneAssets && state.sceneAssets.length > 0 ? state.sceneAssets : INITIAL_SEED.sceneAssets || [])
      .filter((s) => isRenderableRefUrl(s.r2_url));
    return scenes.map((s) => ({
      url: s.r2_url,
      code: s.title || s.id,
      title: s.title || s.scene_code || "场景母版",
      role: "scene_ref",
      scene_code: s.scene_code || "SCN-01",
    }));
  }

  return [];
}

/**
 * 解析一条参考连线实际生效的子图 URL 列表（优先级：边级 selected_urls > 源节点 selected_urls > 默认主图）
 */
function resolveEdgeSelectedUrls(edge, sourceNode, gs, activeProj, projShots = [], projVars = [], projJobs = []) {
  const edgePicked = Array.isArray(edge?.config?.selected_urls)
    ? edge.config.selected_urls.filter(isRenderableRefUrl)
    : [];
  if (edgePicked.length > 0) return [...new Set(edgePicked)];

  if (!sourceNode) return [];
  const nodePicked = Array.isArray(sourceNode.config?.selected_urls)
    ? sourceNode.config.selected_urls.filter(isRenderableRefUrl)
    : [];
  if (nodePicked.length > 0) return [...new Set(nodePicked)];

  if (["model_ref", "sku_ref", "scene_ref"].includes(sourceNode.node_type)) {
    const pack = getPortfolioForNode(sourceNode, gs, activeProj);
    return pack[0]?.url ? [pack[0].url] : [];
  }

  const live = resolveNodeLiveInfo(sourceNode, projShots, projVars, projJobs, gs, activeProj);
  return isRenderableRefUrl(live.r2Url) ? [live.r2Url] : [];
}

/**
 * 汇总连入 master_image 的 4 语义端口 (model + sku + scene + prev) 参考图，并按引擎 maxRefImages 截断
 */
function aggregateIncomingRefsForMaster(node, gs, activeProj, projShots, projVars, projJobs, maxRefs = 4) {
  const byId = new Map(gs.nodes.map((n) => [n.id, n]));
  const incoming = gs.edges.filter((e) => e.target_node_id === node.id);

  const slotOrder = [
    { port: "model", label: "人物", types: ["model_anchor"] },
    { port: "sku", label: "产品", types: ["product_ref"] },
    { port: "scene", label: "场景", types: ["scene_ref"] },
    { port: "anchor", label: "妆造继承", types: ["anchor_derive", "shot_continuity"] },
  ];

  const bySlot = [];
  const allRefs = [];
  const seenUrls = new Set();

  for (const slot of slotOrder) {
    const slotEdges = incoming.filter((e) => {
      const mapped = edgeToPortNames(e, byId);
      return mapped.targetPort === slot.port;
    });
    const items = [];
    for (const ed of slotEdges) {
      const src = byId.get(ed.source_node_id);
      if (!src) continue;
      const urls = resolveEdgeSelectedUrls(ed, src, gs, activeProj, projShots, projVars, projJobs);
      items.push({ edge: ed, sourceNode: src, urls });
      for (const u of urls) {
        if (!seenUrls.has(u)) {
          seenUrls.add(u);
          allRefs.push({ url: u, slotPort: slot.port, slotLabel: slot.label, sourceLabel: src.label, edgeId: ed.id });
        }
      }
    }
    bySlot.push({ ...slot, items });
  }

  const limit = Math.max(1, Number(maxRefs) || 1);
  const cappedRefs = allRefs.slice(0, limit);
  return {
    bySlot,
    allRefs,
    cappedRefs,
    truncatedCount: Math.max(0, allRefs.length - cappedRefs.length),
  };
}

function shotNeedsModelRef(shot) {
  const txt = `${shot?.code || ""} ${shot?.title || ""}`;
  if (/(水盘|尾帧|桌拍|静物|空镜|纯产品|抽拉露品|白瓷方管抽出)/i.test(txt)) return false;
  if (Number(shot?.include_product || 0) === 0) return true;
  return /(素唇|压唇|红唇|唇|脸|眼神|人像|模特|入场|推门|Mila|Alina|Yue)/i.test(txt);
}

function shotNeedsSceneRef(shot) {
  const txt = `${shot?.code || ""} ${shot?.title || ""}`;
  if (/(100mm|鼻下微距|水盘|静物)/i.test(txt)) return false;
  return true;
}

/**
 * 离线/空画布时自动从项目实况合成极简 3 层横向语义画布（一镜一槽位 + 按需挂载参考，不强行串线）：
 *   Track 1 (y = 40):  model_ref / sku_ref / scene_ref 多视角图集节点
 *   Track 2 (y = 320): 按 shots.sort_order 横向排列 1 镜 1 槽位分镜卡片 (x = 60 + idx * 340)
 *   Track 3 (y = 660): 各分镜下方横向排列 video_clip / live_footage，最右侧放置 fcp_output 汇流节点
 */
function synthesizeInitialGraph(activeProj, projShots, projVars, projJobs) {
  const pid = activeProj.id;
  const skuId = activeProj.sku_id || "WS-LIP-001";
  const nodes = [];
  const edges = [];

  // Track 1 (y = 40): 上方参考轨道 — model_ref, sku_ref, scene_ref
  const allowedModels = (state.models || []).filter((m) => !FORBIDDEN_MODELS.has(m.code));
  const modelObj =
    allowedModels.find((m) => m.code === activeProj.model_id) ||
    allowedModels.find((m) => m.code === "EU-03") ||
    allowedModels[0] ||
    null;

  let modelNodeId = null;
  const modelCode = modelObj?.code || activeProj.model_id || "EU-03";
  const modelPack =
    modelCode === "EU-03" && Array.isArray(INITIAL_SEED.demoPortfolios?.model_EU03)
      ? INITIAL_SEED.demoPortfolios.model_EU03
      : [modelObj?.primary_r2_url || activeProj.model_ref_url]
          .filter(isRenderableRefUrl)
          .map((u) => ({ url: u, code: `${modelCode}_01`, title: `${modelCode} 主基准` }));

  modelNodeId = `node_${pid}_model_${modelCode}`;
  nodes.push({
    id: modelNodeId,
    project_id: pid,
    node_type: "model_ref",
    ref_id: modelCode,
    label: modelObj ? `${modelObj.code} · ${modelObj.title?.split("·")[1]?.trim() || "签约模特"}` : `${modelCode} 签约模特`,
    pos_x: 60,
    pos_y: 40,
    config: {
      thumb_url: modelPack[0]?.url || modelObj?.primary_r2_url || activeProj.model_ref_url || "",
      model_code: modelCode,
      portfolio: modelPack,
      selected_urls: modelPack[0]?.url ? [modelPack[0].url] : [],
    },
  });

  const skuObj = (state.skus || []).find((s) => s.id === skuId);
  const skuPack =
    skuId === "WS-LIP-001" && Array.isArray(INITIAL_SEED.demoPortfolios?.sku_WSLIP001)
      ? INITIAL_SEED.demoPortfolios.sku_WSLIP001
      : (state.skuAssets || [])
          .filter((a) => a.sku_id === skuId && a.asset_role !== "lineart" && isRenderableRefUrl(a.r2_url))
          .map((a) => ({ url: a.r2_url, code: a.sub_key || a.id, title: a.title || skuId, role: a.asset_role || "packshot" }));

  const skuNodeId = `node_${pid}_sku_${skuId}`;
  if (skuPack.length > 0 || skuObj) {
    nodes.push({
      id: skuNodeId,
      project_id: pid,
      node_type: "sku_ref",
      ref_id: skuId,
      label: skuObj ? `${skuObj.code} · ${skuObj.name_zh}` : `${skuId} 产品图集`,
      pos_x: 400,
      pos_y: 40,
      config: {
        thumb_url: skuPack[0]?.url || skuObj?.cover_r2_url || "",
        sku_id: skuId,
        asset_role: "packshot",
        portfolio: skuPack,
        selected_urls: skuPack[0]?.url ? [skuPack[0].url] : [],
      },
    });
  }

  const rawScenes = (state.sceneAssets && state.sceneAssets.length > 0 ? state.sceneAssets : INITIAL_SEED.sceneAssets || [])
    .filter((s) => isRenderableRefUrl(s.r2_url));
  const scenePack = rawScenes.map((s) => ({
    url: s.r2_url,
    code: s.title || s.id,
    title: s.title || s.scene_code || "场景母版",
    role: "scene_ref",
    scene_code: s.scene_code || "SCN-01",
  }));
  const primarySceneCode = scenePack[0]?.scene_code || "SCN-01";
  const sceneNodeId = `node_${pid}_scene_${primarySceneCode}`;
  if (scenePack.length > 0) {
    nodes.push({
      id: sceneNodeId,
      project_id: pid,
      node_type: "scene_ref",
      ref_id: primarySceneCode,
      label: `${primarySceneCode} · 暖洞石剧院前厅场景集`,
      pos_x: 740,
      pos_y: 40,
      config: {
        thumb_url: scenePack[0]?.url || "",
        scene_code: primarySceneCode,
        portfolio: scenePack,
        selected_urls: scenePack[0]?.url ? [scenePack[0].url] : [],
      },
    });
  }

  // Track 2 (y = 320): 中间主分镜轨道 — 严格「一镜一槽位（首帧 + 可选尾帧双槽）」，历史候选收纳在卡片 N Takes 中
  const orderedShots = [...projShots].sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0));
  const masterNodesByVarId = new Map();
  const masterNodesByShotId = new Map();
  const shotIndexById = new Map();
  const masterNodes = [];

  orderedShots.forEach((shot, idx) => {
    shotIndexById.set(shot.id, idx);
    const shotVars = projVars.filter((v) => v.shot_id === shot.id && v.status !== "rejected");
    const startVars = shotVars
      .filter((v) => (v.frame_role || "start") !== "end")
      .sort((a, b) => Number(b.version || 0) - Number(a.version || 0));
    const endVars = shotVars
      .filter((v) => v.frame_role === "end")
      .sort((a, b) => Number(b.version || 0) - Number(a.version || 0));

    const chosenStart =
      (shot.locked_start_variant_id && startVars.find((v) => v.id === shot.locked_start_variant_id)) ||
      startVars.find((v) => v.status === "locked") ||
      startVars[0] ||
      null;
    const chosenEnd =
      (shot.locked_end_variant_id && endVars.find((v) => v.id === shot.locked_end_variant_id)) ||
      endVars.find((v) => v.status === "locked") ||
      endVars[0] ||
      null;
    const hasLockedPair = Boolean(chosenStart?.status === "locked" && chosenEnd?.status === "locked");

    const nid = `node_${pid}_shot_${shot.id}`;
    const node = {
      id: nid,
      project_id: pid,
      node_type: "master_image",
      ref_id: chosenStart ? chosenStart.id : "",
      label: chosenStart
        ? `${shot.code} v${chosenStart.version}${hasLockedPair ? " ★FLF" : chosenStart.status === "locked" ? " ★" : ""}`
        : `${shot.code} · 待生成分镜帧`,
      pos_x: 60 + idx * 340,
      pos_y: 320,
      config: {
        thumb_url: chosenStart?.r2_url || "",
        r2_url: chosenStart?.r2_url || "",
        shot_id: shot.id,
        shot_code: shot.code,
        shot_title: shot.title || "",
        sort_order: shot.sort_order ?? idx + 1,
        include_product: Number(shot.include_product || 0),
        takes_count: shotVars.length,
        version: chosenStart?.version ?? 0,
        status: chosenStart?.status || "draft",
        seed: chosenStart?.seed ?? null,
        qc_status: chosenStart?.qc_status || "ok",
        prompt: chosenStart?.prompt || shot.title || "",
        start_variant_id: chosenStart?.id || "",
        start_r2_url: chosenStart?.r2_url || "",
        start_version: chosenStart?.version ?? 0,
        start_status: chosenStart?.status || "draft",
        end_variant_id: chosenEnd?.id || "",
        end_r2_url: chosenEnd?.r2_url || "",
        end_version: chosenEnd?.version ?? 0,
        end_status: chosenEnd?.status || "",
        has_end_frame: Boolean(chosenEnd),
        has_locked_flf_pair: hasLockedPair,
      },
    };
    nodes.push(node);
    masterNodes.push({ node, variant: chosenStart, endVariant: chosenEnd, hasLockedPair, shot, idx });
    if (chosenStart) masterNodesByVarId.set(chosenStart.id, node);
    if (chosenEnd) masterNodesByVarId.set(chosenEnd.id, node);
    masterNodesByShotId.set(shot.id, node);
  });

  // 按需挂载资产母版参考图集（禁止强行把所有静态分镜串成一排到底，也不把模特/SKU 错连到无关镜头）
  masterNodes.forEach(({ node, shot }, idx) => {
    if (shotNeedsModelRef(shot)) {
      edges.push({
        id: genId(`edge_${pid}`),
        project_id: pid,
        source_node_id: modelNodeId,
        target_node_id: node.id,
        edge_type: "model_anchor",
        sort_order: idx + 1,
        config: { selected_urls: modelPack[0]?.url ? [modelPack[0].url] : [] },
      });
    }
    if ((skuPack.length > 0 || skuObj) && Number(shot.include_product || 0) === 1) {
      edges.push({
        id: genId(`edge_${pid}`),
        project_id: pid,
        source_node_id: skuNodeId,
        target_node_id: node.id,
        edge_type: "product_ref",
        sort_order: idx + 1,
        config: { selected_urls: skuPack[0]?.url ? [skuPack[0].url] : [] },
      });
    }
    if (scenePack.length > 0 && shotNeedsSceneRef(shot)) {
      edges.push({
        id: genId(`edge_${pid}`),
        project_id: pid,
        source_node_id: sceneNodeId,
        target_node_id: node.id,
        edge_type: "scene_ref",
        sort_order: idx + 1,
        config: { selected_urls: scenePack[0]?.url ? [scenePack[0].url] : [] },
      });
    }
  });

  // Track 3 (y = 660): 下方视频与实拍混合轨道 — 按分镜列对齐横向排列 video_clip / live_footage，最右侧放置 fcp_output
  const isLiveJob = (j) => j.engine === "live:camera" || j.job_type === "live_footage";
  const videoJobs = projJobs.filter(
    (j) =>
      isLiveJob(j) ||
      j.job_type?.startsWith("runway") ||
      j.job_type?.startsWith("video_") ||
      String(j.engine || "").startsWith("runway:") ||
      String(j.engine || "").includes("kling") ||
      String(j.engine || "").includes("veo") ||
      String(j.engine || "").includes("seedance") ||
      String(j.engine || "").includes("extend")
  );

  const videoNodeList = [];
  const colStack = new Map();
  const wiredFlfShots = new Set();

  if (videoJobs.length > 0) {
    videoJobs.forEach((job, idx) => {
      const pJson = safeParseJson(job.params_json, {});
      const shotIdx = shotIndexById.has(job.shot_id) ? shotIndexById.get(job.shot_id) : idx;
      const stackIdx = colStack.get(shotIdx) || 0;
      colStack.set(shotIdx, stackIdx + 1);
      const liveFlag = isLiveJob(job);
      const nid = liveFlag ? `node_${pid}_live_${job.id}` : `node_${pid}_video_${job.id}`;
      const node = {
        id: nid,
        project_id: pid,
        node_type: liveFlag ? "live_footage" : "video_clip",
        ref_id: job.id,
        label: liveFlag
          ? `实拍 · ${job.shot_code || job.prompt?.slice(0, 14) || "原片"}`
          : `${job.shot_code || `镜${idx + 1}`} · ${job.engine}`,
        pos_x: 60 + shotIdx * 340,
        pos_y: 660 + stackIdx * 280,
        config: {
          shot_id: job.shot_id || "",
          shot_code: job.shot_code || "",
          engine: job.engine || "runway:gen4.5",
          duration: Number(job.actual_duration_sec || pJson.duration) || 5,
          trim_in_sec: job.trim_in_sec != null ? Number(job.trim_in_sec) : Number(pJson.trim_in_sec ?? 0),
          trim_out_sec: job.trim_out_sec != null ? Number(job.trim_out_sec) : pJson.trim_out_sec != null ? Number(pJson.trim_out_sec) : null,
          prompt: job.prompt || "",
          seed: job.seed ?? null,
          status: job.status,
          output_r2_url: job.output_r2_url || "",
          job_ids: [job.id],
        },
      };
      nodes.push(node);
      videoNodeList.push({ node, job, params: pJson });

      if (liveFlag) return; // 实拍原片无上游分镜输入
      const srcMaster =
        masterNodesByVarId.get(job.source_variant_id) ||
        masterNodesByShotId.get(job.shot_id);
      if (srcMaster) {
        edges.push({
          id: genId(`edge_${pid}`),
          project_id: pid,
          source_node_id: srcMaster.id,
          target_node_id: nid,
          edge_type: "first_frame",
          sort_order: 1,
          config: {},
        });
      }
      if (pJson.end_image_url) {
        const sameShotEnd = masterNodes.find((m) => m.endVariant?.r2_url === pJson.end_image_url)?.node;
        const crossShotEnd = masterNodes.find((m) => m.variant?.r2_url === pJson.end_image_url)?.node;
        const endMaster = sameShotEnd || crossShotEnd;
        if (endMaster) {
          edges.push({
            id: genId(`edge_${pid}`),
            project_id: pid,
            source_node_id: endMaster.id,
            target_node_id: nid,
            edge_type: "last_frame",
            sort_order: 1,
            config: sameShotEnd ? { source_port: "end_out" } : {},
          });
          if (sameShotEnd && job.shot_id) wiredFlfShots.add(job.shot_id);
        }
      } else if (srcMaster && srcMaster.config?.has_locked_flf_pair) {
        // 本镜同时锁定了首帧+尾帧时，自动将 end_out 连入 video_clip.last
        edges.push({
          id: genId(`edge_${pid}`),
          project_id: pid,
          source_node_id: srcMaster.id,
          target_node_id: nid,
          edge_type: "last_frame",
          sort_order: 1,
          config: { source_port: "end_out" },
        });
        if (job.shot_id) wiredFlfShots.add(job.shot_id);
      }
    });
  } else if (masterNodes.length > 0) {
    // 预置横向对齐的视频草稿节点（镜1 I2V + 已配首尾帧的 FLF 草稿）
    const firstM = masterNodes[0];
    const draft1Id = `node_${pid}_video_draft_1`;
    nodes.push({
      id: draft1Id,
      project_id: pid,
      node_type: "video_clip",
      ref_id: "",
      label: firstM.hasLockedPair ? `${firstM.shot.code} · FLF 首尾帧草稿` : `${firstM.shot.code} 起势镜头 · I2V 草稿`,
      pos_x: 60,
      pos_y: 660,
      config: {
        shot_id: firstM.shot.id,
        shot_code: firstM.shot.code,
        engine: firstM.hasLockedPair ? "fal:veo3.1-flf" : "runway:gen4.5",
        duration: firstM.hasLockedPair ? 6 : 5,
        prompt:
          firstM.shot.default_motion_prompt ||
          "Subtle handheld 35mm cinema breathing motion in warm 3200K travertine vestibule.",
        seed: null,
        status: "DRAFT",
        job_ids: [],
      },
    });
    videoNodeList.push({ node: nodes[nodes.length - 1] });
    edges.push({
      id: genId(`edge_${pid}`),
      project_id: pid,
      source_node_id: firstM.node.id,
      target_node_id: draft1Id,
      edge_type: "first_frame",
      sort_order: 1,
      config: {},
    });
    if (firstM.hasLockedPair) {
      edges.push({
        id: genId(`edge_${pid}`),
        project_id: pid,
        source_node_id: firstM.node.id,
        target_node_id: draft1Id,
        edge_type: "last_frame",
        sort_order: 1,
        config: { source_port: "end_out" },
      });
      wiredFlfShots.add(firstM.shot.id);
    }

    // 对其他已锁定首+尾双帧的分镜自动生成 FLF 衔接节点并接入 out + end_out
    masterNodes.forEach((mItem) => {
      if (!mItem.hasLockedPair || wiredFlfShots.has(mItem.shot.id)) return;
      const flfId = `node_${pid}_video_flf_${mItem.shot.id}`;
      const flfNode = {
        id: flfId,
        project_id: pid,
        node_type: "video_clip",
        ref_id: "",
        label: `${mItem.shot.code} 首→尾 · FLF 衔接`,
        pos_x: 60 + mItem.idx * 340,
        pos_y: 660,
        config: {
          shot_id: mItem.shot.id,
          shot_code: mItem.shot.code,
          engine: "fal:veo3.1-flf",
          duration: 6,
          prompt:
            mItem.shot.default_motion_prompt ||
            "Smooth 50mm luxury editorial cinema transition between locked start frame and locked end frame.",
          seed: null,
          status: "DRAFT",
          job_ids: [],
        },
      };
      nodes.push(flfNode);
      videoNodeList.push({ node: flfNode });
      edges.push({
        id: genId(`edge_${pid}`),
        project_id: pid,
        source_node_id: mItem.node.id,
        target_node_id: flfId,
        edge_type: "first_frame",
        sort_order: 1,
        config: {},
      });
      edges.push({
        id: genId(`edge_${pid}`),
        project_id: pid,
        source_node_id: mItem.node.id,
        target_node_id: flfId,
        edge_type: "last_frame",
        sort_order: 1,
        config: { source_port: "end_out" },
      });
      wiredFlfShots.add(mItem.shot.id);
    });
  }

  // 若已有视频任务但某个已锁定首+尾双帧的分镜尚无视频节点，也自动生成 FLF 节点
  masterNodes.forEach((mItem) => {
    if (!mItem.hasLockedPair || wiredFlfShots.has(mItem.shot.id)) return;
    const existingVid = videoNodeList.find((v) => v.node.node_type === "video_clip" && v.node.config?.shot_id === mItem.shot.id);
    if (existingVid) return;
    const flfId = `node_${pid}_video_flf_${mItem.shot.id}`;
    const flfNode = {
      id: flfId,
      project_id: pid,
      node_type: "video_clip",
      ref_id: "",
      label: `${mItem.shot.code} 首→尾 · FLF 衔接`,
      pos_x: 60 + mItem.idx * 340,
      pos_y: 660,
      config: {
        shot_id: mItem.shot.id,
        shot_code: mItem.shot.code,
        engine: "fal:veo3.1-flf",
        duration: 6,
        prompt:
          mItem.shot.default_motion_prompt ||
          "Smooth 50mm luxury editorial cinema transition between locked start frame and locked end frame.",
        seed: null,
        status: "DRAFT",
        job_ids: [],
      },
    };
    nodes.push(flfNode);
    videoNodeList.push({ node: flfNode });
    edges.push({
      id: genId(`edge_${pid}`),
      project_id: pid,
      source_node_id: mItem.node.id,
      target_node_id: flfId,
      edge_type: "first_frame",
      sort_order: 1,
      config: {},
    });
    edges.push({
      id: genId(`edge_${pid}`),
      project_id: pid,
      source_node_id: mItem.node.id,
      target_node_id: flfId,
      edge_type: "last_frame",
      sort_order: 1,
      config: { source_port: "end_out" },
    });
    wiredFlfShots.add(mItem.shot.id);
  });

  // 音频轨节点放在下方辅轨 (y = 960)
  const audioJobs = projJobs.filter(
    (j) => j.job_type === "audio_gen" || String(j.engine || "").startsWith("elevenlabs:")
  );
  const audioNodeList = [];
  if (audioJobs.length > 0) {
    audioJobs.forEach((aj, idx) => {
      const nid = `node_${pid}_audio_${aj.id}`;
      const node = {
        id: nid,
        project_id: pid,
        node_type: "audio_clip",
        ref_id: aj.id,
        label: `${aj.engine === "elevenlabs:sfx" ? "Foley 拟音" : "俄语旁白"} #${idx + 1}`,
        pos_x: 60 + idx * 340,
        pos_y: 960,
        config: {
          engine: aj.engine || "elevenlabs:tts",
          prompt: aj.prompt || "",
          status: aj.status,
          output_r2_url: aj.output_r2_url || "",
          job_ids: [aj.id],
        },
      };
      nodes.push(node);
      audioNodeList.push(node);
    });
  } else {
    const firstRu = orderedShots.find((s) => s.ru_subtitle)?.ru_subtitle || "Тишина за секунду до выхода.";
    const draftAudio = {
      id: `node_${pid}_audio_draft_1`,
      project_id: pid,
      node_type: "audio_clip",
      ref_id: "",
      label: "俄语高定旁白 · 草稿",
      pos_x: 60,
      pos_y: 960,
      config: {
        engine: "elevenlabs:tts",
        prompt: firstRu,
        duration: 4,
        status: "DRAFT",
        job_ids: [],
      },
    };
    nodes.push(draftAudio);
    audioNodeList.push(draftAudio);
  }

  // FCP 汇流节点放在下方轨道最右侧
  const fcpCol = Math.max(masterNodes.length, 1);
  const fcpId = `node_${pid}_fcp`;
  nodes.push({
    id: fcpId,
    project_id: pid,
    node_type: "fcp_output",
    ref_id: "fcp",
    label: `FCP v1.10 多轨工程 · ${activeProj.code}`,
    pos_x: 60 + fcpCol * 340,
    pos_y: 660,
    config: {
      aspect_ratio: activeProj.aspect_ratio || "9:16",
    },
  });

  videoNodeList.forEach((item, idx) => {
    edges.push({
      id: genId(`edge_${pid}`),
      project_id: pid,
      source_node_id: item.node.id,
      target_node_id: fcpId,
      edge_type: "sequence_next",
      sort_order: idx + 1,
      config: {},
    });
  });

  audioNodeList.forEach((aNode, idx) => {
    edges.push({
      id: genId(`edge_${pid}`),
      project_id: pid,
      source_node_id: aNode.id,
      target_node_id: fcpId,
      edge_type: "audio_track",
      sort_order: idx + 1,
      config: {},
    });
  });

  return {
    nodes,
    edges,
    portfolios: { model: modelPack, sku: skuPack, scene: scenePack },
  };
}

/**
 * 读取节点的实时实体信息（缩略图、状态、R2 URL、多视角图集数量、QC、Seed 等）
 */
function resolveNodeLiveInfo(node, projShots, projVars, projJobs, gs = null, activeProj = null) {
  const cfg = node.config || {};
  if (node.node_type === "model_ref") {
    const m = (state.models || []).find((x) => x.code === node.ref_id);
    const portfolio = getPortfolioForNode(node, gs, activeProj);
    const selectedUrls = Array.isArray(cfg.selected_urls) ? cfg.selected_urls.filter(isRenderableRefUrl) : [];
    const primaryUrl = selectedUrls[0] || portfolio[0]?.url || m?.primary_r2_url || cfg.thumb_url || cfg.r2_url || "";
    return {
      thumbUrl: primaryUrl,
      mediaKind: "image",
      r2Url: primaryUrl,
      subtitle: m ? m.title : node.ref_id || "签约数字模特图集",
      status: "READY",
      portfolio,
      selectedUrls: selectedUrls.length > 0 ? selectedUrls : primaryUrl ? [primaryUrl] : [],
      entity: m || null,
    };
  }
  if (node.node_type === "sku_ref") {
    const a = (state.skuAssets || []).find((x) => x.id === node.ref_id);
    const portfolio = getPortfolioForNode(node, gs, activeProj);
    const selectedUrls = Array.isArray(cfg.selected_urls) ? cfg.selected_urls.filter(isRenderableRefUrl) : [];
    const primaryUrl = selectedUrls[0] || portfolio[0]?.url || a?.r2_url || cfg.thumb_url || cfg.r2_url || "";
    return {
      thumbUrl: primaryUrl,
      mediaKind: "image",
      containThumb: true,
      r2Url: primaryUrl,
      subtitle: a?.usage_note || cfg.sku_id || "SKU 官方多视角图集",
      status: "READY",
      portfolio,
      selectedUrls: selectedUrls.length > 0 ? selectedUrls : primaryUrl ? [primaryUrl] : [],
      entity: a || null,
    };
  }
  if (node.node_type === "scene_ref") {
    const portfolio = getPortfolioForNode(node, gs, activeProj);
    const selectedUrls = Array.isArray(cfg.selected_urls) ? cfg.selected_urls.filter(isRenderableRefUrl) : [];
    const primaryUrl = selectedUrls[0] || portfolio[0]?.url || cfg.thumb_url || cfg.r2_url || "";
    return {
      thumbUrl: primaryUrl,
      mediaKind: "image",
      r2Url: primaryUrl,
      subtitle: cfg.scene_code ? `${cfg.scene_code} · 场景空间母版` : "场景空间母版图集",
      status: "READY",
      portfolio,
      selectedUrls: selectedUrls.length > 0 ? selectedUrls : primaryUrl ? [primaryUrl] : [],
      entity: null,
    };
  }
  if (node.node_type === "master_image") {
    const v = projVars.find((x) => x.id === node.ref_id) || state.variants.find((x) => x.id === node.ref_id);
    const shot =
      (v ? projShots.find((s) => s.id === v.shot_id) : null) ||
      (cfg.shot_id ? projShots.find((s) => s.id === cfg.shot_id) : null);
    const shotId = shot?.id || cfg.shot_id || "";
    const shotVars = shotId
      ? projVars
          .filter((x) => x.shot_id === shotId && x.status !== "rejected")
          .sort((a, b) => Number(b.version || 0) - Number(a.version || 0))
      : v
      ? [v]
      : [];
    const startVars = shotVars.filter((x) => (x.frame_role || "start") !== "end");
    const endVars = shotVars.filter((x) => x.frame_role === "end");

    const activeStartVar =
      (cfg.start_variant_id && startVars.find((x) => x.id === cfg.start_variant_id)) ||
      (v && (v.frame_role || "start") !== "end" ? v : null) ||
      (shot?.locked_start_variant_id && startVars.find((x) => x.id === shot.locked_start_variant_id)) ||
      startVars.find((x) => x.status === "locked") ||
      startVars[0] ||
      null;
    const activeEndVar =
      (cfg.end_variant_id && endVars.find((x) => x.id === cfg.end_variant_id)) ||
      (shot?.locked_end_variant_id && endVars.find((x) => x.id === shot.locked_end_variant_id)) ||
      endVars.find((x) => x.status === "locked") ||
      endVars[0] ||
      null;

    const takesCount = Math.max(shotVars.length, Number(cfg.takes_count || 0), activeStartVar ? 1 : 0);
    const startUrl = activeStartVar?.r2_url || cfg.start_r2_url || cfg.thumb_url || cfg.r2_url || "";
    const endUrl = activeEndVar?.r2_url || cfg.end_r2_url || "";
    const startStatus = activeStartVar?.status || cfg.start_status || cfg.status || "candidate";
    const endStatus = activeEndVar?.status || cfg.end_status || "";
    const hasLockedFlfPair = Boolean(startStatus === "locked" && endStatus === "locked" && endUrl);
    const manualOverride = Boolean(
      Number(activeStartVar?.manual_override ?? activeEndVar?.manual_override ?? cfg.manual_override ?? 0)
    );
    const createdBy = activeStartVar?.created_by || cfg.created_by || "";
    const lockedBy = activeStartVar?.locked_by || cfg.locked_by || "";
    return {
      thumbUrl: startUrl,
      mediaKind: startUrl ? "image" : "none",
      r2Url: startUrl,
      subtitle: shot ? `${shot.code} · ${shot.lip_state || ""}` : cfg.shot_code || "分镜帧",
      status: startStatus,
      qcStatus: activeStartVar?.qc_status || cfg.qc_status || "ok",
      seed: activeStartVar?.seed ?? cfg.seed ?? null,
      costUsd: activeStartVar?.estimated_cost_usd ?? cfg.estimated_cost_usd ?? 0,
      takesCount,
      shotVars,
      startVars,
      endVars,
      endEntity: activeEndVar || null,
      endR2Url: endUrl,
      endThumbUrl: endUrl,
      endStatus,
      hasLockedFlfPair,
      manualOverride,
      createdBy,
      lockedBy,
      isRunning: false,
      entity: activeStartVar || null,
      shot,
    };
  }
  if (node.node_type === "live_footage") {
    const j = projJobs.find((x) => x.id === node.ref_id) || state.jobs.find((x) => x.id === node.ref_id);
    const outUrl = j?.output_r2_url || cfg.output_r2_url || "";
    const trimBounds = getJobTrimBounds(j || cfg);
    return {
      thumbUrl: outUrl,
      mediaKind: outUrl ? "video" : "none",
      r2Url: outUrl,
      subtitle: j?.prompt || cfg.prompt || "桌面实拍原片 (.mp4/.mov)",
      status: j?.status || "SUCCEEDED",
      qcStatus: "ok",
      seed: null,
      costUsd: 0,
      trimBounds,
      manualOverride: true,
      createdBy: j?.created_by || cfg.created_by || "chris",
      lockedBy: "",
      isRunning: false,
      entity: j || {
        id: node.ref_id || node.id,
        engine: "live:camera",
        output_r2_url: outUrl,
        prompt: node.label,
        actual_duration_sec: cfg.duration || 5,
        trim_in_sec: cfg.trim_in_sec ?? 0,
        trim_out_sec: cfg.trim_out_sec ?? null,
      },
    };
  }
  if (node.node_type === "video_clip") {
    const j = projJobs.find((x) => x.id === node.ref_id) || state.jobs.find((x) => x.id === node.ref_id);
    const outUrl = j?.output_r2_url || cfg.output_r2_url || "";
    const status = j?.status || cfg.status || "DRAFT";
    const manualOverride = Boolean(Number(j?.manual_override ?? cfg.manual_override ?? 0));
    const createdBy = j?.created_by || cfg.created_by || "";
    const trimBounds = j ? getJobTrimBounds(j) : getJobTrimBounds(cfg);
    return {
      thumbUrl: outUrl,
      mediaKind: outUrl && /\.(mp4|mov|webm)(\?.*)?$/i.test(outUrl) ? "video" : outUrl.startsWith("blob:") ? "video" : "none",
      r2Url: outUrl,
      subtitle: j ? `${j.engine} · ${j.status}` : `${cfg.engine || "待连线推断"} · 草稿`,
      status,
      qcStatus: j?.qc_status || cfg.qc_status || "ok",
      seed: j?.seed ?? cfg.seed ?? null,
      costUsd: j?.estimated_cost_usd ?? cfg.estimated_cost_usd ?? 0,
      trimBounds,
      manualOverride,
      createdBy,
      lockedBy: "",
      isRunning: status === "QUEUED" || status === "RUNNING" || status === "WAITING_ANCHOR",
      entity: j || null,
    };
  }
  if (node.node_type === "audio_clip") {
    const j = projJobs.find((x) => x.id === node.ref_id) || state.jobs.find((x) => x.id === node.ref_id);
    const outUrl = j?.output_r2_url || cfg.output_r2_url || "";
    const status = j?.status || cfg.status || "DRAFT";
    return {
      thumbUrl: "",
      mediaKind: outUrl ? "audio" : "none",
      r2Url: outUrl,
      subtitle: j ? `${j.engine} · ${j.status}` : `${cfg.engine || "elevenlabs:tts"} · 草稿`,
      status,
      costUsd: j?.estimated_cost_usd ?? cfg.estimated_cost_usd ?? 0,
      manualOverride: Boolean(Number(j?.manual_override ?? cfg.manual_override ?? 0)),
      createdBy: j?.created_by || cfg.created_by || "",
      lockedBy: "",
      isRunning: status === "QUEUED" || status === "RUNNING",
      entity: j || null,
    };
  }
  return {
    thumbUrl: "",
    mediaKind: "none",
    r2Url: "",
    subtitle: "Final Cut Pro v1.10 多轨总成",
    status: "OUTPUT",
    entity: null,
  };
}

/**
 * 当某分镜同时锁定首帧 + 尾帧时，自动将本镜 out -> video_clip.first、end_out -> video_clip.last，
 * 并高亮切换为 FLF 首尾帧衔接模式（若尚无视频节点则自动在下方轨道新建草稿节点并汇入 FCP）。
 */
function autoWireShotFlfIfReady(shotId, masterNode, gs, activeProj, projShots, projVars, projJobs) {
  if (!masterNode || !gs || !activeProj) return null;
  const live = resolveNodeLiveInfo(masterNode, projShots, projVars, projJobs, gs, activeProj);
  if (!live.hasLockedFlfPair) return null;

  const pid = activeProj.id;
  const shot = live.shot || projShots.find((s) => s.id === shotId);
  const shotCode = shot?.code || masterNode.config?.shot_code || "分镜";

  // 查找已连入或归属本分镜的 video_clip 节点
  let vidNode = gs.nodes.find(
    (n) =>
      n.node_type === "video_clip" &&
      (gs.edges.some((e) => e.source_node_id === masterNode.id && e.target_node_id === n.id && e.edge_type === "first_frame") ||
        (shotId && n.config?.shot_id === shotId))
  );

  if (!vidNode) {
    const flfId = `node_${pid}_video_flf_${shotId || masterNode.id}`;
    vidNode = {
      id: flfId,
      project_id: pid,
      node_type: "video_clip",
      ref_id: "",
      label: `${shotCode} 首→尾 · FLF 衔接`,
      pos_x: Math.round(masterNode.pos_x),
      pos_y: 660,
      config: {
        shot_id: shotId || "",
        shot_code: shotCode,
        engine: "fal:veo3.1-flf",
        duration: 6,
        prompt:
          shot?.default_motion_prompt ||
          "Smooth 50mm luxury editorial cinema transition between locked start frame and locked end frame.",
        seed: null,
        status: "DRAFT",
        job_ids: [],
      },
    };
    gs.nodes.push(vidNode);

    const fcpNode = gs.nodes.find((n) => n.node_type === "fcp_output");
    if (fcpNode) {
      const seqCnt = gs.edges.filter((e) => e.target_node_id === fcpNode.id && e.edge_type === "sequence_next").length;
      gs.edges.push({
        id: genId(`edge_${pid}`),
        project_id: pid,
        source_node_id: vidNode.id,
        target_node_id: fcpNode.id,
        edge_type: "sequence_next",
        sort_order: seqCnt + 1,
        config: {},
      });
    }
  }

  // 确保存在 first_frame (out -> first)
  const hasFirst = gs.edges.some(
    (e) => e.source_node_id === masterNode.id && e.target_node_id === vidNode.id && e.edge_type === "first_frame"
  );
  if (!hasFirst) {
    gs.edges = gs.edges.filter((e) => !(e.target_node_id === vidNode.id && e.edge_type === "first_frame"));
    gs.edges.push({
      id: genId(`edge_${pid}`),
      project_id: pid,
      source_node_id: masterNode.id,
      target_node_id: vidNode.id,
      edge_type: "first_frame",
      sort_order: 1,
      config: {},
    });
  }

  // 确保存在 last_frame (end_out -> last)
  const hasEndOutLast = gs.edges.some(
    (e) =>
      e.source_node_id === masterNode.id &&
      e.target_node_id === vidNode.id &&
      e.edge_type === "last_frame" &&
      e.config?.source_port === "end_out"
  );
  if (!hasEndOutLast) {
    gs.edges = gs.edges.filter((e) => !(e.target_node_id === vidNode.id && e.edge_type === "last_frame"));
    gs.edges.push({
      id: genId(`edge_${pid}`),
      project_id: pid,
      source_node_id: masterNode.id,
      target_node_id: vidNode.id,
      edge_type: "last_frame",
      sort_order: 1,
      config: { source_port: "end_out" },
    });
  }

  // 若视频节点尚未提交，自动切到 FLF 优先推荐引擎
  const flfEngines = [
    "fal:veo3.1-flf",
    "fal:seedance-2.5",
    "fal:kling-o3-pro",
    "fal:kling-v3-pro",
    "runway:gen4.5",
    "runway:gen4_turbo",
    "fal:seedance-2.5-fast",
  ];
  if (!vidNode.ref_id || vidNode.config?.status === "DRAFT") {
    if (!flfEngines.includes(vidNode.config?.engine)) {
      vidNode.config = { ...(vidNode.config || {}), engine: "fal:veo3.1-flf" };
    }
    if (!String(vidNode.label || "").includes("FLF")) {
      vidNode.label = `${shotCode} 首→尾 · FLF 衔接`;
    }
  }
  gs.unsaved = true;
  return vidNode;
}

/**
 * 依据进入某 video_clip 节点的语义连线，零 URL 自动推断生成模式与多视角参考输入源
 */
function inferVideoNodeSemantics(node, gs, projShots, projVars, projJobs, activeProj = null) {
  const incoming = gs.edges.filter((e) => e.target_node_id === node.id);
  const byId = new Map(gs.nodes.map((n) => [n.id, n]));

  const firstEdge = incoming.find((e) => e.edge_type === "first_frame");
  const lastEdge = incoming.find((e) => e.edge_type === "last_frame");
  const extendEdges = incoming.filter((e) => e.edge_type === "extend_from");
  const extendEdge = extendEdges[0] || null;
  const refEdges = incoming.filter((e) => e.edge_type === "product_ref" || e.edge_type === "scene_ref");

  const firstNode = firstEdge ? byId.get(firstEdge.source_node_id) : null;
  const lastNode = lastEdge ? byId.get(lastEdge.source_node_id) : null;
  const extendNodes = extendEdges.map((e) => byId.get(e.source_node_id)).filter(Boolean);
  const extendNode = extendNodes[0] || null;

  const firstInfo = firstNode ? resolveNodeLiveInfo(firstNode, projShots, projVars, projJobs, gs, activeProj) : null;
  let lastInfo = lastNode ? resolveNodeLiveInfo(lastNode, projShots, projVars, projJobs, gs, activeProj) : null;
  const isSameShotEndPort = Boolean(
    lastNode &&
      lastNode.node_type === "master_image" &&
      (lastEdge?.config?.source_port === "end_out" || (firstNode && lastNode.id === firstNode.id))
  );
  if (isSameShotEndPort && lastInfo) {
    const resolvedEndUrl = lastInfo.endR2Url || lastInfo.r2Url;
    lastInfo = {
      ...lastInfo,
      thumbUrl: lastInfo.endThumbUrl || lastInfo.thumbUrl,
      r2Url: resolvedEndUrl,
      mediaKind: resolvedEndUrl ? "image" : "none",
      entity: lastInfo.endEntity || lastInfo.entity,
      isEndFrameSlot: true,
    };
  }
  const extendInfo = extendNode ? resolveNodeLiveInfo(extendNode, projShots, projVars, projJobs, gs, activeProj) : null;

  const refInfos = refEdges
    .map((ed) => {
      const rn = byId.get(ed.source_node_id);
      if (!rn) return null;
      const info = resolveNodeLiveInfo(rn, projShots, projVars, projJobs, gs, activeProj);
      const selectedUrls = resolveEdgeSelectedUrls(ed, rn, gs, activeProj, projShots, projVars, projJobs);
      return { node: rn, edge: ed, info, selectedUrls };
    })
    .filter(Boolean);
  const refNodes = refInfos.map((r) => r.node);

  let mode = "unwired";
  let modeTitle = "待连线（请拖线接入左侧输入端口）";
  let badgeCls = "ws-badge-warn";
  let defaultModel = "fal:seedance-2.5";
  let allowedModels = [
    "fal:seedance-2.5",
    "fal:seedance-2.5-fast",
    "fal:kling-o3-pro",
    "runway:gen4.5",
    "runway:gen4_turbo",
    "fal:kling-v3-pro",
    "fal:veo3.1-fast",
  ];
  let lockedModel = false;

  const isFromLiveFootage = extendNode?.node_type === "live_footage";
  const hasSceneRef = refNodes.some((n) => n.node_type === "scene_ref");

  if (extendNodes.length > 0 && (refNodes.length > 0 || isFromLiveFootage)) {
    mode = "aleph";
    modeTitle = isFromLiveFootage
      ? hasSceneRef
        ? "Aleph 2.0 实拍换景/重打光（锁真品与手部）"
        : "Aleph 2.0 实拍重打光（建议挂载场景母版）"
      : "Aleph 2.0 真品换产品/换场景模式";
    badgeCls = "ws-badge-crimson";
    defaultModel = "runway:aleph2";
    allowedModels = ["runway:aleph2"];
  } else if (extendNodes.length > 0) {
    mode = "extend";
    modeTitle = "尾帧无缝续写模式";
    badgeCls = "ws-badge-crimson";
    defaultModel = "fal:flux3-extend";
    allowedModels = [
      "fal:flux3-extend",
      "fal:seedance-2.5",
      "fal:seedance-2.5-fast",
      "fal:kling-o3-pro",
      "runway:gen4.5",
      "runway:gen4_turbo",
      "fal:kling-v3-pro",
      "fal:veo3.1-fast",
    ];
    lockedModel = false;
  } else if (firstNode && lastNode) {
    mode = "flf";
    modeTitle = isSameShotEndPort
      ? "FLF 首尾帧衔接模式（同镜首→尾）"
      : refNodes.length > 0
      ? "FLF 首尾帧衔接模式 (+ 参考)"
      : "FLF 首尾帧衔接模式";
    badgeCls = "ws-badge-gold";
    defaultModel = "fal:veo3.1-flf";
    allowedModels = [
      "fal:veo3.1-flf",
      "fal:seedance-2.5",
      "fal:kling-o3-pro",
      "fal:kling-v3-pro",
      "runway:gen4.5",
      "runway:gen4_turbo",
      "fal:seedance-2.5-fast",
    ];
  } else if (firstNode) {
    mode = "i2v";
    modeTitle = refNodes.length > 0 ? "单帧 I2V 模式 (+ 参考)" : "单帧 I2V 模式";
    badgeCls = "ws-badge-ok";
    defaultModel = "fal:seedance-2.5";
    allowedModels = [
      "fal:seedance-2.5",
      "fal:seedance-2.5-fast",
      "fal:kling-o3-pro",
      "runway:gen4.5",
      "runway:gen4_turbo",
      "fal:kling-v3-pro",
      "fal:veo3.1-fast",
    ];
  }

  return {
    mode,
    modeTitle,
    badgeCls,
    defaultModel,
    allowedModels,
    lockedModel,
    isFromLiveFootage,
    isSameShotEndPort,
    firstEdge,
    lastEdge,
    extendEdge,
    refEdges,
    firstNode,
    lastNode,
    extendNode,
    extendNodes,
    refNodes,
    skuRefs: refNodes,
    firstInfo,
    lastInfo,
    extendInfo,
    refInfos,
  };
}

/**
 * 解析项目级 @Element 标签配置（过滤淘汰模特，确保安全合规）
 */
function parseProjectElements(activeProj) {
  const raw = safeParseJson(activeProj?.elements_json, []);
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.elements) ? raw.elements : [];
  return list
    .filter((item) => item && (item.tag || item.name))
    .map((item, idx) => {
      const rawTag = String(item.tag || item.name || `Element${idx + 1}`).trim();
      const tag = rawTag.startsWith("@") ? rawTag : `@${rawTag}`;
      const label = String(item.label || item.title || rawTag.replace(/^@/, "")).trim();
      const urls = (Array.isArray(item.urls) ? item.urls : item.url ? [item.url] : []).filter(isRenderableRefUrl);
      return { tag, label, urls };
    })
    .filter((el) => !/(EU-02|AS-01|AS-02)/i.test(`${el.tag} ${el.label}`));
}

/**
 * 解析视频节点当前生效的 4 模式之一（优先读取用户手动选择的 node.config.shoot_mode，否则按连线语义自动推断）
 */
function resolveEffectiveShootMode(node, sem, projShots = state.shots || []) {
  const manual = node?.config?.shoot_mode;
  if (manual && ["i2v", "flf", "performance", "aleph"].includes(manual)) {
    return manual;
  }
  const linkedShotId = node?.config?.shot_id || sem?.firstInfo?.shot?.id || "";
  const linkedShot = linkedShotId ? (projShots || []).find((s) => s.id === linkedShotId) : null;
  if (linkedShot && getShotMode(linkedShot) === "live_relight") {
    return "aleph";
  }
  const curEng = node?.config?.engine;
  if (curEng && VIDEO_MODEL_CATALOG[curEng]?.isPerformance) {
    return "performance";
  }
  if (sem?.mode === "aleph") return "aleph";
  if (sem?.mode === "flf") return "flf";
  return "i2v";
}

/**
 * 按 4 模式返回可选引擎列表（若已连入续写源视频，i2v 模式下自动附加 fal:flux3-extend）
 */
function getEnginesForShootMode(shootMode, sem) {
  const def = SHOOT_MODE_DEFS.find((m) => m.id === shootMode) || SHOOT_MODE_DEFS[0];
  const list = [...def.engines];
  if (shootMode === "i2v" && sem?.extendNodes?.length > 0 && !list.includes("fal:flux3-extend")) {
    list.push("fal:flux3-extend");
  }
  return list;
}

function normalizeCameraControl(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const clampAxis = (v) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0;
    return Math.max(-5, Math.min(5, Math.round(n)));
  };
  return {
    preset: typeof src.preset === "string" ? src.preset : "",
    pan: clampAxis(src.pan),
    tilt: clampAxis(src.tilt),
    dolly: clampAxis(src.dolly),
    zoom: clampAxis(src.zoom),
    orbit: clampAxis(src.orbit),
    roll: clampAxis(src.roll),
  };
}

/**
 * 汇总项目内全部 SKU 与场景子图，供 Aleph 参考帧钉入列表选用
 */
function getProjectSkuAndScenePortfolio(gs, activeProj) {
  const items = [];
  const seen = new Set();
  const pushItem = (url, prefix, title) => {
    if (!isRenderableRefUrl(url) || seen.has(url)) return;
    seen.add(url);
    items.push({ url, label: `[${prefix}] ${title || "参考图"}` });
  };

  for (const n of gs?.nodes || []) {
    if (n.node_type === "sku_ref") {
      for (const it of getPortfolioForNode(n, gs, activeProj)) {
        pushItem(it.url, "SKU", it.title || it.code);
      }
    } else if (n.node_type === "scene_ref") {
      for (const it of getPortfolioForNode(n, gs, activeProj)) {
        pushItem(it.url, "场景", it.title || it.code);
      }
    }
  }

  const skuId = activeProj?.sku_id || "WS-LIP-001";
  for (const a of state.skuAssets || []) {
    if (a.sku_id === skuId && a.asset_role !== "lineart") {
      pushItem(a.r2_url, "SKU", a.title || a.sub_key || skuId);
    }
  }
  const scenes =
    Array.isArray(state.sceneAssets) && state.sceneAssets.length > 0
      ? state.sceneAssets
      : INITIAL_SEED.sceneAssets || [];
  for (const s of scenes) {
    pushItem(s.r2_url, "场景", s.title || s.scene_code || "场景母版");
  }
  if (skuId === "WS-LIP-001" && Array.isArray(INITIAL_SEED.demoPortfolios?.sku_WSLIP001)) {
    for (const it of INITIAL_SEED.demoPortfolios.sku_WSLIP001) {
      pushItem(it.url, "SKU", it.title || it.code);
    }
  }
  return items;
}

/**
 * 汇总本项目内可用于实拍驱动 / Aleph 换景的实拍原片或视频任务
 */
function getProjectPerformanceVideos(activeProj, projJobs, gs) {
  const list = [];
  const seen = new Set();
  const pushVid = (url, title, job) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    list.push({ url, title, job });
  };

  for (const n of gs?.nodes || []) {
    if (n.node_type === "live_footage") {
      const live = resolveNodeLiveInfo(n, [], [], projJobs, gs, activeProj);
      if (live.r2Url) {
        pushVid(live.r2Url, `${n.label} (画布实拍)`, live.entity);
      }
    }
  }
  const allJobs = [...(projJobs || []), ...(state.jobs || []).filter((j) => j.project_id === activeProj?.id)];
  for (const j of allJobs) {
    const isLive = j.engine === "live:camera" || j.job_type === "live_footage";
    if (isLive && j.output_r2_url) {
      pushVid(j.output_r2_url, `🎥 ${j.prompt || j.shot_code || j.id} (实拍原片)`, j);
    }
  }
  for (const j of allJobs) {
    if (
      j.status === "SUCCEEDED" &&
      j.output_r2_url &&
      (/\.(mp4|mov|webm)(\?.*)?$/i.test(j.output_r2_url) || String(j.output_r2_url).startsWith("blob:"))
    ) {
      pushVid(j.output_r2_url, `▶ ${j.shot_code || "片段"} · ${j.engine || "视频"}`, j);
    }
  }
  return list;
}

/**
 * 为 Kling O3 Pro 多镜连拍自动组装相邻 2 镜 multi_prompt
 */
function buildMultiPromptForKlingO3(activeShotId, currentPrompt, totalDuration, projShots = []) {
  const ordered = [...projShots].sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0));
  const curIdx = ordered.findIndex((s) => s.id === activeShotId);
  const nextShot = curIdx >= 0 && curIdx + 1 < ordered.length ? ordered[curIdx + 1] : null;
  const dur = Math.max(4, Number(totalDuration) || 10);
  const seg1Dur = Math.max(2, Math.floor(dur / 2));
  const seg2Dur = Math.max(2, dur - seg1Dur);
  const nextPrompt =
    nextShot?.default_motion_prompt ||
    nextShot?.title ||
    "Smooth editorial continuation shot in the same warm 3200K travertine theater vestibule, matching lighting and wardrobe continuity.";
  return {
    nextShot,
    segments: [
      { prompt: String(currentPrompt || "").trim(), duration: String(seg1Dur) },
      { prompt: String(nextPrompt || "").trim(), duration: String(seg2Dur) },
    ],
  };
}

/**
 * 一键重排（极简 3 层横向紧凑语义排版，不强行串联静帧）：
 *   Track 1 (y = 40):  model_ref / sku_ref / scene_ref 横向排列
 *   Track 2 (y = 320): 分镜槽位按 shots.sort_order 从左到右横向排列 (x = 60 + idx * 340)
 *   Track 3 (y = 660): video_clip / live_footage 按对应分镜列横向排布，最右侧放置 fcp_output 汇流节点
 */
function computeAutoLayout(gs, projShots, projectId = "") {
  const orderedShots = [...projShots].sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0));
  const shotOrder = new Map(orderedShots.map((s, i) => [s.id, i]));
  const shotCodeOrder = new Map(orderedShots.map((s, i) => [s.code, i]));

  // Track 1 (y = 40): 上方参考轨道
  const refRank = { model_ref: 0, sku_ref: 1, scene_ref: 2 };
  const track1 = gs.nodes.filter((n) => n.node_type === "model_ref" || n.node_type === "sku_ref" || n.node_type === "scene_ref");
  track1.sort((a, b) => (refRank[a.node_type] ?? 9) - (refRank[b.node_type] ?? 9));
  track1.forEach((n, i) => {
    n.pos_x = 60 + i * 340;
    n.pos_y = 40;
  });

  // Track 2 (y = 320): 中间主分镜轨道
  const track2 = gs.nodes.filter((n) => n.node_type === "master_image");
  track2.sort((a, b) => {
    const sa = shotOrder.get(a.config?.shot_id) ?? shotCodeOrder.get(a.config?.shot_code) ?? 99;
    const sb = shotOrder.get(b.config?.shot_id) ?? shotCodeOrder.get(b.config?.shot_code) ?? 99;
    if (sa !== sb) return sa - sb;
    return Number(a.config?.version || 0) - Number(b.config?.version || 0);
  });

  const masterColByNodeId = new Map();
  const masterColByShotId = new Map();
  const shotStackCount = new Map();
  let nextUniqueCol = 0;

  track2.forEach((n) => {
    const sid = n.config?.shot_id || n.config?.shot_code || n.id;
    let colIdx;
    if (masterColByShotId.has(sid)) {
      colIdx = masterColByShotId.get(sid);
    } else {
      colIdx = nextUniqueCol++;
      masterColByShotId.set(sid, colIdx);
    }
    const stack = shotStackCount.get(sid) || 0;
    shotStackCount.set(sid, stack + 1);
    n.pos_x = 60 + colIdx * 340;
    n.pos_y = 320 + stack * 255;
    masterColByNodeId.set(n.id, colIdx);
  });

  // Track 3 (y = 660): 下方 AI 视频与实拍素材混合轨道
  const maxMasterStack = Math.max(1, ...Array.from(shotStackCount.values()));
  const videoBaseY = maxMasterStack > 1 ? 320 + maxMasterStack * 255 + 85 : 660;
  const videos = gs.nodes.filter((n) => n.node_type === "video_clip" || n.node_type === "live_footage");
  const vidStackByCol = new Map();
  let maxUsedCol = Math.max(nextUniqueCol - 1, 0);

  videos.forEach((n, idx) => {
    const firstIn = gs.edges.find((e) => e.target_node_id === n.id && e.edge_type === "first_frame");
    let colIdx =
      (firstIn && masterColByNodeId.has(firstIn.source_node_id) ? masterColByNodeId.get(firstIn.source_node_id) : null) ??
      (n.config?.shot_id && masterColByShotId.has(n.config.shot_id) ? masterColByShotId.get(n.config.shot_id) : null);
    if (colIdx === null || colIdx === undefined) colIdx = idx;
    const stack = vidStackByCol.get(colIdx) || 0;
    vidStackByCol.set(colIdx, stack + 1);
    n.pos_x = 60 + colIdx * 340;
    n.pos_y = videoBaseY + stack * 280;
    if (colIdx > maxUsedCol) maxUsedCol = colIdx;
  });

  // 音轨放在视频轨下方辅轨
  const maxVidStack = Math.max(1, ...Array.from(vidStackByCol.values()));
  const audioY = videoBaseY + maxVidStack * 280 + 20;
  const audios = gs.nodes.filter((n) => n.node_type === "audio_clip");
  audios.forEach((n, i) => {
    n.pos_x = 60 + i * 340;
    n.pos_y = audioY;
  });

  // FCP 导出汇流节点固定于下方轨道最右侧
  const fcpCol = Math.max(nextUniqueCol, maxUsedCol + 1, 1);
  const fcps = gs.nodes.filter((n) => n.node_type === "fcp_output");
  fcps.forEach((n, i) => {
    n.pos_x = 60 + fcpCol * 340;
    n.pos_y = videoBaseY + i * 240;
  });
}

function getSavePillMeta() {
  const st = state.uiPrefs?.graphSaveStatus || "saved";
  const err = state.uiPrefs?.graphSaveError || "";
  if (st === "saving") {
    return { cls: "is-saving", label: "↻ 保存中…", title: "正在保存画布拓扑至云端" };
  }
  if (st === "error") {
    return {
      cls: "is-error",
      label: "⚠ 保存失败 · 点击重试",
      title: err || "画布拓扑保存失败，点击重试保存",
    };
  }
  return { cls: "is-saved", label: "✓ 已保存", title: "画布拓扑已同步保存" };
}

function updateSaveStatusPillDom(hostEl) {
  const root = hostEl || document.getElementById("videoNodeGraphHost");
  const pill = root?.querySelector("#ngSaveStatusPill");
  if (!pill) return;
  const meta = getSavePillMeta();
  pill.className = `ng-save-pill ${meta.cls}`;
  pill.textContent = meta.label;
  pill.title = meta.title;
}

async function persistGraph(activeProj, gs, silent = true, hostEl = null) {
  state.uiPrefs.graphSaveStatus = "saving";
  state.uiPrefs.graphSaveError = "";
  updateSaveStatusPillDom(hostEl);

  if (!state.cloudMode) {
    gs.unsaved = false;
    gs.dirtyNodeIds?.clear();
    state.uiPrefs.graphSaveStatus = "saved";
    state.uiPrefs.graphSaveError = "";
    updateSaveStatusPillDom(hostEl);
    if (!silent) showToast("本地演示模式：画布拓扑与多视角勾选已保存在当前会话", "info");
    return true;
  }
  try {
    const res = await apiCall(`/projects/${encodeURIComponent(activeProj.id)}/graph`, "POST", {
      base_revision: Number(gs.revision || 1),
      nodes: gs.nodes.map((n) => ({
        id: n.id,
        project_id: activeProj.id,
        node_type: n.node_type,
        ref_id: n.ref_id || "",
        label: n.label,
        pos_x: Math.round(n.pos_x),
        pos_y: Math.round(n.pos_y),
        config: n.config || {},
        config_json: JSON.stringify(n.config || {}),
      })),
      edges: gs.edges.map((e, i) => ({
        id: e.id,
        project_id: activeProj.id,
        source_node_id: e.source_node_id,
        target_node_id: e.target_node_id,
        edge_type: e.edge_type,
        sort_order: e.sort_order || i + 1,
        config: e.config || {},
        config_json: JSON.stringify(e.config || {}),
      })),
    });
    const nextRev = Number(res?.graph_revision || (Number(gs.revision || 1) + 1));
    gs.revision = nextRev;
    state.graphRevision = nextRev;
    if (activeProj) activeProj.graph_revision = nextRev;
    gs.dirtyNodeIds?.clear();
    gs.unsaved = false;
    gs.remoteUpdatePending = false;
    state.remoteGraphNotice = "";
    state.uiPrefs.graphSaveStatus = "saved";
    state.uiPrefs.graphSaveError = "";
    updateSaveStatusPillDom(hostEl);
    if (!silent) showToast(`已保存视频节点画布拓扑至云端 (v${nextRev})`, "success");
    return true;
  } catch (err) {
    gs.unsaved = true;
    const conflictData = err?.data || {};
    const isConflict =
      err?.status === 409 ||
      conflictData.graph_revision != null ||
      Array.isArray(conflictData.latest_nodes) ||
      Array.isArray(conflictData.latest_edges);
    if (isConflict) {
      const srvRev = Number(conflictData.graph_revision || (Number(gs.revision || 1) + 1));
      gs.revision = srvRev;
      state.graphRevision = srvRev;
      if (activeProj) activeProj.graph_revision = srvRev;
      gs.remoteUpdatePending = true;
      const msg = `画布已被另一端更新（v${srvRev}），请刷新或点击保存覆盖`;
      state.remoteGraphNotice = msg;
      state.uiPrefs.graphSaveStatus = "error";
      state.uiPrefs.graphSaveError = msg;
      updateSaveStatusPillDom(hostEl);
      showToast(msg, "error");
    } else {
      const msg = `画布拓扑保存失败: ${err?.message || "网络异常"}`;
      state.uiPrefs.graphSaveStatus = "error";
      state.uiPrefs.graphSaveError = msg;
      updateSaveStatusPillDom(hostEl);
      showToast(msg, "error");
    }
    return false;
  }
}

function getOrInitGraphState(activeProj, projShots, projVars, projJobs) {
  const existing = state.graphState;
  if (existing && existing.projectId === activeProj.id) {
    if (!existing.dirtyNodeIds) existing.dirtyNodeIds = new Set();
    if (!existing.portfolios) existing.portfolios = { model: [], sku: [], scene: [] };
    return existing;
  }
  const initial = synthesizeInitialGraph(activeProj, projShots, projVars, projJobs);

  state.uiPrefs.graphInspectorOpen = false;
  state.uiPrefs.graphSaveStatus = "saved";
  state.uiPrefs.graphSaveError = "";

  state.graphState = {
    projectId: activeProj.id,
    nodes: initial.nodes,
    edges: initial.edges,
    portfolios: initial.portfolios || { model: [], sku: [], scene: [] },
    panX: 28,
    panY: 22,
    zoom: 0.82,
    selectedNodeId: null,
    selectedEdgeId: null,
    connectingFrom: null,
    loaded: !state.cloudMode,
    loading: false,
    hasFittedInitial: false,
    revision: Number(activeProj.graph_revision || state.graphRevision || 1),
    draggingNodeId: null,
    dirtyNodeIds: new Set(),
    unsaved: false,
    remoteUpdatePending: false,
  };
  return state.graphState;
}

/**
 * 主渲染入口：导出 renderVideoNodeGraph(hostEl, activeProj, projShots, projVars, projJobs)
 */
export function renderVideoNodeGraph(hostEl, activeProj, projShots, projVars, projJobs) {
  if (!hostEl || !activeProj) return;

  const gs = getOrInitGraphState(activeProj, projShots, projVars, projJobs);

  // 云端模式下首次进入此项目时拉取 D1 已持久化画布及多视角图集
  if (state.cloudMode && !gs.loaded && !gs.loading) {
    gs.loading = true;
    apiCall(`/projects/${encodeURIComponent(activeProj.id)}/graph`, "GET")
      .then((res) => {
        if (state.graphState?.projectId !== activeProj.id) return;
        const srvNodes = Array.isArray(res?.nodes) ? res.nodes : [];
        const srvEdges = Array.isArray(res?.edges) ? res.edges : [];
        if (res?.portfolios) {
          gs.portfolios = res.portfolios;
        }
        if (res?.graph_revision != null) {
          gs.revision = Number(res.graph_revision);
          state.graphRevision = gs.revision;
          if (activeProj) activeProj.graph_revision = gs.revision;
        }
        if (srvNodes.length > 0) {
          gs.nodes = srvNodes.map((n) => normalizeServerNode(n, activeProj.id));
          gs.edges = srvEdges.map((e, i) => normalizeServerEdge(e, activeProj.id, i));
          if (gs.selectedNodeId && !gs.nodes.some((n) => n.id === gs.selectedNodeId)) {
            gs.selectedNodeId = null;
          }
          if (gs.selectedEdgeId && !gs.edges.some((e) => e.id === gs.selectedEdgeId)) {
            gs.selectedEdgeId = null;
          }
          if (!gs.selectedNodeId && !gs.selectedEdgeId) {
            state.uiPrefs.graphInspectorOpen = false;
          }
        }
        gs.loaded = true;
        gs.loading = false;
        gs.hasFittedInitial = false;
        if (hostEl.isConnected) {
          renderVideoNodeGraph(hostEl, activeProj, projShots, projVars, projJobs);
        }
      })
      .catch(() => {
        if (state.graphState?.projectId !== activeProj.id) return;
        gs.loaded = true;
        gs.loading = false;
      });
  }

  const selectedNode = gs.nodes.find((n) => n.id === gs.selectedNodeId) || null;
  const selectedEdge = !selectedNode && gs.selectedEdgeId ? gs.edges.find((e) => e.id === gs.selectedEdgeId) || null : null;
  if (!selectedNode && !selectedEdge) {
    state.uiPrefs.graphInspectorOpen = false;
  }
  const isInspectorOpen = Boolean(state.uiPrefs.graphInspectorOpen && (selectedNode || selectedEdge));
  const zoomPct = Math.round(gs.zoom * 100);
  const savePill = getSavePillMeta();
  const byId = new Map(gs.nodes.map((n) => [n.id, n]));

  hostEl.innerHTML = `
    <div class="node-graph-wrap">
      <!-- 顶部画布工具栏 + 语义连线图例 -->
      <div class="node-graph-toolbar">
        <div class="flex-row flex-wrap" style="gap:8px;">
          <span class="ws-badge ws-badge-gold">✦ 极简语义节点画布 · v${Number(gs.revision || 1)}</span>
          <button type="button" class="ws-btn ws-btn-crimson ws-btn-sm" id="ngAddVideoBtn">+ 新建视频节点</button>
          <button type="button" class="ws-btn ws-btn-gold ws-btn-sm" id="ngAddLiveFootageBtn">+ 添加实拍素材</button>
          <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="ngAddSceneBtn">+ 场景母版</button>
          <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="ngAddAudioBtn">+ 音频节点</button>
          <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="ngAutoLayoutBtn">⊞ 一键重排（三层横向流）</button>
        </div>

        <div class="flex-row flex-wrap" style="gap:6px;">
          <div class="ng-zoom-group">
            <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" id="ngZoomOutBtn" title="缩小">−</button>
            <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm mono" id="ngZoomResetBtn" title="重置为 100%">${zoomPct}%</button>
            <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" id="ngZoomInBtn" title="放大">+</button>
            <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" id="ngFitViewBtn">适配视图</button>
          </div>
          <button type="button" id="ngSaveStatusPill" class="ng-save-pill ${savePill.cls}" title="${escHtml(savePill.title)}">${savePill.label}</button>
          <button type="button" class="ws-btn ws-btn-gold ws-btn-sm" id="ngSaveGraphBtn">💾 保存拓扑${gs.unsaved ? " *" : ""}</button>
        </div>

        ${
          state.remoteGraphNotice
            ? `<div class="ws-badge ws-badge-err" style="width:100%;padding:6px 10px;">⚠ ${escHtml(state.remoteGraphNotice)}</div>`
            : ""
        }

        <div class="ng-legend-strip">
          <span class="ng-legend-item">
            <i class="ng-legend-line" style="border-top:2px solid #DEBA76;"></i>
            <span>香槟金 = 人物 / 妆造继承</span>
          </span>
          <span class="ng-legend-item">
            <i class="ng-legend-line" style="border-top:2px dashed #F4EBDE;"></i>
            <span>象牙白虚线 = SKU 参考</span>
          </span>
          <span class="ng-legend-item">
            <i class="ng-legend-line" style="border-top:2px dashed #7EC8B0;"></i>
            <span>青瓷虚线 = 场景参考</span>
          </span>
          <span class="ng-legend-item">
            <i class="ng-legend-line" style="border-top:2px solid #9E1B24;"></i>
            <span>朱红实线 = 首尾帧 / 实拍换景 / FCP主轨</span>
          </span>
          <span class="ng-legend-item">
            <i class="ng-legend-line" style="border-top:2px dotted #B89C66;"></i>
            <span>淡金点线 = 音频轨</span>
          </span>
          <span class="text-xxs text-muted" style="margin-left:auto;">一镜一槽位 · 点分镜卡切换历史变体 · 点视频卡 5 帧 QA & Smart Trim</span>
        </div>
      </div>

      <!-- 主体：左侧无限节点画布 + 右侧可收起语义检视生成面板 -->
      <div class="node-graph-body ${isInspectorOpen ? "" : "inspector-collapsed"}">
        <div class="node-graph-stage" id="ngStage">
          <div class="node-graph-viewport" id="ngViewport" style="transform: translate(${gs.panX}px, ${gs.panY}px) scale(${gs.zoom});">
            <svg class="node-graph-svg" id="ngSvg"></svg>
            ${gs.nodes.map((node) => renderNodeCardHtml(node, gs, projShots, projVars, projJobs, activeProj, byId)).join("")}
          </div>
          ${
            gs.loading
              ? `<div class="ng-loading-pill">正在同步云端画布拓扑与多视角图集…</div>`
              : ""
          }
        </div>

        <aside class="graph-inspector node-graph-inspector" id="ngInspector">
          ${renderInspectorHtml(selectedNode, selectedEdge, gs, activeProj, projShots, projVars, projJobs)}
        </aside>
      </div>
    </div>
  `;

  // 首次渲染时自动适配视图（最小缩放不低于 0.72，保证卡片清晰可读）
  if (!gs.hasFittedInitial && gs.nodes.length > 0 && !gs.loading) {
    gs.hasFittedInitial = true;
    fitGraphToView(hostEl, gs);
    const vp = hostEl.querySelector("#ngViewport");
    if (vp) vp.style.transform = `translate(${gs.panX}px, ${gs.panY}px) scale(${gs.zoom})`;
    const zBtn = hostEl.querySelector("#ngZoomResetBtn");
    if (zBtn) zBtn.textContent = `${Math.round(gs.zoom * 100)}%`;
  }

  // 绘制精确对齐端口中心的 SVG 贝塞尔连线
  drawAllEdges(hostEl, gs);
  attachMediaHealthProbes(hostEl);

  // 绑定画布平移、缩放、节点拖拽、端口拖线、连线点选/删除与右侧属性面板事件
  bindGraphInteractions(hostEl, activeProj, projShots, projVars, projJobs, gs);
}

function renderNodeCardHtml(node, gs, projShots, projVars, projJobs, activeProj = null, byId = null) {
  const meta = NODE_TYPE_META[node.node_type] || NODE_TYPE_META.video_clip;
  const ports = NODE_PORTS[node.node_type] || { inputs: [], outputs: [] };
  const nodeMap = byId || new Map(gs.nodes.map((n) => [n.id, n]));
  const live = resolveNodeLiveInfo(node, projShots, projVars, projJobs, gs, activeProj);
  const isSelected = gs.selectedNodeId === node.id;
  const isBlackFrame = live.qcStatus === "black_frame";
  const isRunning = Boolean(live.isRunning);
  const isSpotlight = Boolean(
    state.spotlightTargetId &&
      (state.spotlightTargetId === node.id || (node.ref_id && state.spotlightTargetId === node.ref_id))
  );
  const isLiveFlash = Array.isArray(state.livePulseNodeIds) && state.livePulseNodeIds.includes(node.id);
  const isPortfolioNode =
    node.node_type === "model_ref" || node.node_type === "sku_ref" || node.node_type === "scene_ref";

  let semanticBadgeHtml = "";
  if (isPortfolioNode) {
    const packLen = Array.isArray(live.portfolio) ? live.portfolio.length : 0;
    const pickedLen = Array.isArray(live.selectedUrls) ? live.selectedUrls.length : 0;
    const unit = node.node_type === "model_ref" ? "视角" : node.node_type === "scene_ref" ? "场景" : "张";
    semanticBadgeHtml = `<span class="ws-badge ws-badge-gold" style="font-size:10px;padding:1px 7px;">${packLen} ${unit}</span>`;
    semanticBadgeHtml += `<span class="ws-badge" style="font-size:10px;padding:1px 7px;">默认选 ${pickedLen} 张</span>`;
  } else if (node.node_type === "live_footage") {
    semanticBadgeHtml = `<span class="ws-badge ws-badge-celadon" style="font-size:10px;padding:1px 7px;">实拍原片 · 零成本</span>`;
    if (live.trimBounds) {
      semanticBadgeHtml += `<span class="ws-badge mono" style="font-size:10px;padding:1px 6px;">✂ ${live.trimBounds.trimIn.toFixed(1)}-${live.trimBounds.trimOut.toFixed(1)}s</span>`;
    }
  } else if (node.node_type === "video_clip") {
    const sem = inferVideoNodeSemantics(node, gs, projShots, projVars, projJobs, activeProj);
    const effMode = resolveEffectiveShootMode(node, sem);
    const modeDef = SHOOT_MODE_DEFS.find((m) => m.id === effMode);
    const badgeText =
      node.config?.shoot_mode && modeDef
        ? modeDef.shortLabel
        : sem.mode === "unwired" && effMode === "performance"
        ? "实拍驱动"
        : sem.modeTitle.split("（")[0];
    const badgeCls = node.config?.shoot_mode && modeDef ? modeDef.badgeCls : sem.badgeCls;
    semanticBadgeHtml = `<span class="ws-badge ${badgeCls}" style="font-size:10px;padding:1px 7px;">${escHtml(badgeText)}</span>`;
    const curEng = live.entity?.engine || node.config?.engine || "";
    if (VIDEO_MODEL_CATALOG[curEng]?.isDraftTier) {
      semanticBadgeHtml += `<span class="ws-badge ws-badge-warn" style="font-size:10px;padding:1px 6px;" title="低价试拍档 · 可一键升档旗舰终版">试拍档</span>`;
    }
    if (live.entity?.upscaled_r2_url) {
      semanticBadgeHtml += `<span class="ws-badge ws-badge-gold mono" style="font-size:10px;padding:1px 6px;" title="已完成 4K 超分母带">4K</span>`;
    }
    if (live.trimBounds?.hasCustomTrim) {
      semanticBadgeHtml += `<span class="ws-badge mono" style="font-size:10px;padding:1px 6px;">✂ ${live.trimBounds.trimIn.toFixed(1)}-${live.trimBounds.trimOut.toFixed(1)}s</span>`;
    }
    if (isRunning) {
      semanticBadgeHtml += `<span class="ws-badge ws-badge-warn" style="font-size:10px;padding:1px 7px;">● 生成中…</span>`;
    }
  } else if (node.node_type === "master_image") {
    const takesNum = Number(live.takesCount || 0);
    if (isBlackFrame) {
      semanticBadgeHtml = `<span class="ws-badge ws-badge-err" style="font-size:10px;padding:1px 7px;">⚠ 黑帧拦截</span>`;
    } else if (live.hasLockedFlfPair) {
      semanticBadgeHtml = `<span class="ws-badge ws-badge-gold" style="font-size:10px;padding:1px 7px;">✦ FLF 双帧定稿</span>`;
    } else if (live.status === "locked") {
      semanticBadgeHtml = `<span class="ws-badge ws-badge-ok" style="font-size:10px;padding:1px 7px;">✓ 首帧定稿</span>`;
    } else if (!live.thumbUrl) {
      semanticBadgeHtml = `<span class="ws-badge ws-badge-warn" style="font-size:10px;padding:1px 7px;">待生成分镜帧</span>`;
    }
    if (live.endThumbUrl && !live.hasLockedFlfPair) {
      semanticBadgeHtml += `<span class="ws-badge" style="font-size:10px;padding:1px 6px;">尾帧候选</span>`;
    }
    semanticBadgeHtml += `<span class="ws-badge ws-badge-gold mono" style="font-size:10px;padding:1px 7px;" title="点击节点在右侧切换首帧/尾帧历史变体">${takesNum} Takes</span>`;
  } else if (node.node_type === "fcp_output") {
    const seqCount = gs.edges.filter((e) => e.target_node_id === node.id && e.edge_type === "sequence_next").length;
    const audCount = gs.edges.filter((e) => e.target_node_id === node.id && e.edge_type === "audio_track").length;
    semanticBadgeHtml = `<span class="ws-badge ws-badge-ok" style="font-size:10px;padding:1px 7px;">主轨 ${seqCount} · 音轨 ${audCount}</span>`;
  }

  // 区分视觉徽章：主理人已接管（锁定保护） vs AI 导演
  if (node.node_type === "master_image" || node.node_type === "video_clip") {
    if (live.manualOverride) {
      semanticBadgeHtml += `<span class="ws-badge badge-human-override" style="font-size:9.5px;padding:1px 6px;">✋ 主理人锁定</span>`;
    } else if (
      live.createdBy === "ai-director" ||
      live.createdBy === "ai-pipeline" ||
      String(live.createdBy || "").startsWith("ai-")
    ) {
      semanticBadgeHtml += `<span class="ws-badge badge-ai-actor" style="font-size:9.5px;padding:1px 6px;">🤖 AI 协同</span>`;
    }
  }

  let thumbHtml = "";
  if (node.node_type === "master_image") {
    const startSlotHtml = live.thumbUrl
      ? `<div class="ng-flf-slot ${live.status === "locked" ? "is-locked" : ""}">
           <img src="${escHtml(toThumbUrl(live.thumbUrl, 320))}" data-health-probe="${escHtml(live.thumbUrl)}" alt="首帧" draggable="false" loading="lazy" decoding="async" />
           <span class="ng-flf-tag">首帧${live.status === "locked" ? " ★" : ""}</span>
           ${isBlackFrame ? `<div class="ng-thumb-qc-mask">QC 黑帧</div>` : ""}
         </div>`
      : `<div class="ng-flf-slot ng-flf-slot-empty">
           <span class="text-xxs text-gold">首帧</span>
           <span style="font-size:9px;color:var(--ws-muted);">待生成</span>
         </div>`;
    const endSlotHtml = live.endThumbUrl
      ? `<div class="ng-flf-slot ${live.endStatus === "locked" ? "is-locked" : ""}">
           <img src="${escHtml(toThumbUrl(live.endThumbUrl, 320))}" data-health-probe="${escHtml(live.endThumbUrl)}" alt="尾帧" draggable="false" loading="lazy" decoding="async" />
           <span class="ng-flf-tag ng-flf-tag-end">尾帧${live.endStatus === "locked" ? " ★" : ""}</span>
         </div>`
      : `<div class="ng-flf-slot ng-flf-slot-empty">
           <span class="text-xxs text-muted">尾帧(可选)</span>
           <span style="font-size:9px;color:var(--ws-gold);">+ 衍生尾帧</span>
         </div>`;
    thumbHtml = `
      <div class="ng-flf-pair">
        ${startSlotHtml}
        <span class="ng-flf-arrow" title="首帧 → 尾帧 (FLF)">→</span>
        ${endSlotHtml}
      </div>`;
  } else if (live.mediaKind === "image" && live.thumbUrl) {
    thumbHtml = `
      <div class="graph-node-thumb ${live.containThumb ? "is-contain" : ""}">
        <img src="${escHtml(toThumbUrl(live.thumbUrl, 480))}" data-health-probe="${escHtml(live.thumbUrl)}" alt="${escHtml(node.label)}" draggable="false" loading="lazy" decoding="async" />
        ${isBlackFrame ? `<div class="ng-thumb-qc-mask">QC 黑帧告警</div>` : ""}
      </div>`;
  } else if (live.mediaKind === "video" && live.thumbUrl) {
    const playable = String(live.thumbUrl).startsWith("blob:") ? live.thumbUrl : toPlayableVideoUrl(live.thumbUrl);
    thumbHtml = `
      <div class="graph-node-thumb ng-thumb-placeholder">
        <video data-src="${escHtml(playable)}" muted playsinline preload="none" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;"></video>
        <div class="ng-thumb-play-pill">${node.node_type === "live_footage" ? "🎥 实拍原片 · 点此 5帧QA/裁切" : "▶ 点击检视 5帧QA/裁切"}</div>
      </div>`;
  } else if (node.node_type === "live_footage") {
    thumbHtml = `
      <div class="graph-node-thumb ng-thumb-placeholder">
        <span class="text-xs" style="color:#9EE6CE;">🎥 实拍原片</span>
        <span class="text-xxs text-muted">可直连 FCP 或 Aleph 2.0 换景</span>
      </div>`;
  } else if (node.node_type === "video_clip") {
    thumbHtml = `
      <div class="graph-node-thumb ng-thumb-placeholder">
        <span class="text-xs text-gold">🎬 ${escHtml(live.status === "DRAFT" ? "待语义生成" : live.status)}</span>
        <span class="text-xxs text-muted">${escHtml(node.config?.engine || "自动匹配引擎")}</span>
      </div>`;
  } else if (node.node_type === "audio_clip") {
    thumbHtml = `
      <div class="graph-node-thumb ng-thumb-placeholder ng-thumb-audio">
        <span class="text-xs text-gold">♪ ${node.config?.engine === "elevenlabs:sfx" ? "Foley 音效" : "俄语高定旁白"}</span>
        <span class="text-xxs text-muted line-clamp-2" style="padding:0 10px;text-align:center;">${escHtml(node.config?.prompt || "点击右侧输入台词或拟音描述")}</span>
      </div>`;
  }

  // 多视角图集节点内置 4 格缩略图预览带
  let portfolioStripHtml = "";
  if (isPortfolioNode && Array.isArray(live.portfolio) && live.portfolio.length > 1) {
    const pickedSet = new Set(live.selectedUrls || []);
    const showItems = live.portfolio.slice(0, live.portfolio.length > 4 ? 3 : 4);
    const remain = live.portfolio.length - showItems.length;
    portfolioStripHtml = `
      <div class="ng-portfolio-strip">
        ${showItems
          .map(
            (it) => `
            <div class="ng-portfolio-mini ${pickedSet.has(it.url) ? "is-picked" : ""}" title="${escHtml(it.title || it.code)}">
              <img src="${escHtml(toThumbUrl(it.url, 160))}" alt="" draggable="false" loading="lazy" decoding="async" />
            </div>`
          )
          .join("")}
        ${remain > 0 ? `<div class="ng-portfolio-mini ng-portfolio-more">+${remain}</div>` : ""}
      </div>
    `;
  }

  const maxRows = Math.max(ports.inputs.length, ports.outputs.length);
  const portRows = [];
  for (let i = 0; i < maxRows; i++) {
    const inp = ports.inputs[i];
    const out = ports.outputs[i];
    const inpConnected = inp
      ? gs.edges.some(
          (e) => e.target_node_id === node.id && edgeToPortNames(e, nodeMap).targetPort === inp.name
        )
      : false;
    const outConnected = out
      ? gs.edges.some(
          (e) => e.source_node_id === node.id && edgeToPortNames(e, nodeMap).sourcePort === out.name
        )
      : false;

    portRows.push(`
      <div class="ng-port-row">
        <div class="ng-port-slot-left">
          ${
            inp
              ? `<button type="button"
                   class="graph-port graph-port-in ${inpConnected ? "is-connected" : ""}"
                   data-port-node="${escHtml(node.id)}"
                   data-port-name="${escHtml(inp.name)}"
                   data-port-dir="in"
                   title="输入端口：${escHtml(inp.label)}">
                   <span class="ng-port-dot"></span>
                   <span class="ng-port-label">${escHtml(inp.label)}</span>
                 </button>`
              : ""
          }
        </div>
        <div class="ng-port-slot-right">
          ${
            out
              ? `<button type="button"
                   class="graph-port graph-port-out ${outConnected ? "is-connected" : ""}"
                   data-port-node="${escHtml(node.id)}"
                   data-port-name="${escHtml(out.name)}"
                   data-port-dir="out"
                   title="输出端口：${escHtml(out.label)}（按住拖至目标输入端口）">
                   <span class="ng-port-label">${escHtml(out.label)}</span>
                   <span class="ng-port-dot"></span>
                 </button>`
              : ""
          }
        </div>
      </div>
    `);
  }

  return `
    <div class="graph-node ${isSelected ? "selected" : ""} ${isBlackFrame ? "is-qc-alert" : ""} ${isRunning ? "is-running" : ""} ${isSpotlight ? "is-spotlight" : ""} ${isLiveFlash ? "is-live-flash" : ""}"
         data-node-id="${escHtml(node.id)}"
         data-node-type="${escHtml(node.node_type)}"
         style="left:${Math.round(node.pos_x)}px;top:${Math.round(node.pos_y)}px;width:${NODE_WIDTH}px;">
      <div class="graph-node-head" data-drag-handle="${escHtml(node.id)}">
        <div class="flex-row" style="gap:6px;min-width:0;">
          <span class="ng-node-icon">${meta.icon}</span>
          <span class="ng-node-title" title="${escHtml(node.label)}">${escHtml(node.label)}</span>
        </div>
        <span class="ws-badge ${meta.badgeCls}" style="font-size:10px;padding:1px 6px;flex-shrink:0;">${meta.tag}</span>
      </div>
      ${thumbHtml}
      ${portfolioStripHtml}
      <div class="ng-node-body">
        ${semanticBadgeHtml ? `<div class="flex-row flex-wrap" style="gap:4px;margin-bottom:6px;">${semanticBadgeHtml}</div>` : ""}
        <div class="ng-ports-stack">
          ${portRows.join("")}
        </div>
      </div>
    </div>
  `;
}

/**
 * 渲染多视角图集勾选网格（复用于「图集节点默认勾选」与「连线级精准子图勾选」）
 */
function renderPortfolioPickerGridHtml(portfolio, selectedUrls, dataAttrName) {
  const pickedSet = new Set(selectedUrls || []);
  if (!portfolio || portfolio.length === 0) {
    return `<div class="ws-panel-subtle text-xs text-muted">当前暂无已归档的多视角图集。请先上传资产至 R2 对应目录或刷新全域资产。</div>`;
  }
  return `
    <div class="ng-portfolio-grid">
      ${portfolio
        .map((it) => {
          const isSel = pickedSet.has(it.url);
          const cap = it.title && it.title !== it.code ? `${it.title} (${it.code})` : it.code || it.title || "视角图";
          return `
            <button type="button"
                    class="ng-portfolio-item ${isSel ? "is-selected" : ""}"
                    ${dataAttrName}="${escHtml(it.url)}"
                    aria-pressed="${isSel ? "true" : "false"}"
                    title="${escHtml(cap)}">
              <div class="ng-portfolio-item-thumb">
                <img src="${escHtml(toThumbUrl(it.url, 320))}" alt="${escHtml(cap)}" loading="lazy" decoding="async" />
                <span class="ng-portfolio-item-check">${isSel ? "✓" : ""}</span>
              </div>
              <div class="ng-portfolio-item-cap">${escHtml(it.title || it.code || "视角")}</div>
            </button>
          `;
        })
        .join("")}
    </div>
  `;
}

/**
 * 右侧零 URL 语义检视与直连生成面板（支持节点检视 + 连线级子图勾选）
 */
function renderInspectorHtml(node, edge, gs, activeProj, projShots, projVars, projJobs) {
  const closeBarHtml = `
    <div class="flex-row justify-between" style="padding-bottom:8px;border-bottom:1px solid var(--ws-border);">
      <span class="text-xs text-gold" style="font-weight:600;">${edge ? "连线子图精准选择器" : "节点参数与多图生成检视台"}</span>
      <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" id="ngCloseInspectorBtn" title="收起右侧检视面板，恢复全宽画布" style="padding:2px 8px;">关闭 ✕</button>
    </div>
  `;

  if (edge) {
    return `${closeBarHtml}${renderEdgeInspectorHtml(edge, gs, activeProj, projShots, projVars, projJobs)}`;
  }

  if (!node) {
    return `
      <div class="stack-md">
        ${closeBarHtml}
        <div class="flex-row justify-between">
          <h4 style="font-size:15px;" class="text-gold">节点语义检视台</h4>
          <span class="ws-badge">${gs.nodes.length} 节点 · ${gs.edges.length} 连线</span>
        </div>
        <div class="ws-panel-subtle stack-sm text-xs text-muted">
          <p class="text-ivory" style="font-weight:600;">横向分镜时间轴 & 多视角图集直连工作流</p>
          <p>1. 点击人物 / SKU / 场景图集节点，或点击连入某分镜的参考连线，可按镜头精准勾选具体视角子图。</p>
          <p>2. 拖拽端口建立语义连线：</p>
          <ul style="margin:4px 0 0 16px;padding:0;display:flex;flex-direction:column;gap:4px;">
            <li>模特 → 分镜「人物锚定」 / SKU → 「SKU参考」 / 场景 → 「场景参考」 / 上一镜 → 「上一镜锚定」</li>
            <li>分镜母板 → 视频「首帧 / 尾帧」：自动识别 <b>单帧 I2V / 首尾帧 FLF</b></li>
            <li>视频 → 视频「续写源视频」：自动锁定 <b>尾帧续写</b></li>
            <li>视频 / 音频 → FCP 导出节点：按序入列 <b>FCP 多轨工程</b></li>
          </ul>
        </div>
      </div>
    `;
  }

  const live = resolveNodeLiveInfo(node, projShots, projVars, projJobs, gs, activeProj);
  let inner = "";
  if (node.node_type === "video_clip") {
    inner = renderVideoInspectorHtml(node, live, gs, activeProj, projShots, projVars, projJobs);
  } else if (node.node_type === "live_footage") {
    inner = renderLiveFootageInspectorHtml(node, live, gs, activeProj, projShots, projVars, projJobs);
  } else if (node.node_type === "audio_clip") {
    inner = renderAudioInspectorHtml(node, live, gs);
  } else if (node.node_type === "master_image") {
    inner = renderMasterInspectorHtml(node, live, gs, activeProj, projShots, projVars, projJobs);
  } else if (node.node_type === "fcp_output") {
    inner = renderFcpInspectorHtml(node, gs, activeProj, projShots, projVars, projJobs);
  } else {
    inner = renderRefInspectorHtml(node, live, gs, activeProj);
  }

  return `${closeBarHtml}${inner}`;
}

function renderEdgeInspectorHtml(edge, gs, activeProj, projShots, projVars, projJobs) {
  const byId = new Map(gs.nodes.map((n) => [n.id, n]));
  const srcNode = byId.get(edge.source_node_id);
  const tgtNode = byId.get(edge.target_node_id);
  const meta = EDGE_STYLE_META[edge.edge_type] || EDGE_STYLE_META.anchor_derive;
  const isPortfolioSource =
    srcNode && ["model_ref", "sku_ref", "scene_ref"].includes(srcNode.node_type);
  const portfolio = isPortfolioSource ? getPortfolioForNode(srcNode, gs, activeProj) : [];
  const edgePicked = Array.isArray(edge.config?.selected_urls)
    ? edge.config.selected_urls.filter(isRenderableRefUrl)
    : [];
  const effectiveUrls = resolveEdgeSelectedUrls(edge, srcNode, gs, activeProj, projShots, projVars, projJobs);

  return `
    <div class="stack-md">
      <div class="ws-panel-subtle stack-sm">
        <div class="flex-row justify-between">
          <span class="ws-badge ws-badge-gold">${escHtml(meta.label)}</span>
          <span class="text-xxs text-muted">${edgePicked.length > 0 ? `已为本镜专选 ${edgePicked.length} 张` : `沿用源节点默认 (${effectiveUrls.length} 张)`}</span>
        </div>
        <div class="text-xs text-ivory" style="font-weight:600;">
          ${escHtml(srcNode?.label || edge.source_node_id)} → ${escHtml(tgtNode?.label || edge.target_node_id)}
        </div>
        <div class="flex-row flex-wrap" style="gap:6px;">
          ${tgtNode ? `<button type="button" class="ws-btn ws-btn-surface ws-btn-sm" data-ng-focus-node="${escHtml(tgtNode.id)}">返回目标节点「${escHtml(tgtNode.label)}」</button>` : ""}
          <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-ng-remove-edge="${escHtml(edge.id)}" style="color:var(--ws-rose);">断开连线 ×</button>
        </div>
      </div>

      ${
        isPortfolioSource
          ? `
            <div class="stack-sm">
              <div class="flex-row justify-between flex-wrap" style="gap:6px;">
                <span class="text-xs text-gold" style="font-weight:600;">为本镜头多选具体参考视角（共 ${portfolio.length} 张）</span>
                <div class="flex-row" style="gap:4px;">
                  <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" id="ngEdgePickFirstBtn">仅主图</button>
                  <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" id="ngEdgePickTop4Btn">前4张</button>
                  <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" id="ngEdgeResetDefaultBtn">沿用默认</button>
                </div>
              </div>
              <div class="text-xxs text-muted">勾选后将保存在此连线的专属配置中，仅作用于「${escHtml(tgtNode?.label || "目标镜头")}」，不影响其他镜头。</div>
              ${renderPortfolioPickerGridHtml(portfolio, effectiveUrls, "data-ng-edge-pick-url")}
            </div>
          `
          : `<div class="ws-panel-subtle text-xs text-muted">此语义连线直接传递上游母板/视频片段（无需选择多视角子图）。点击「断开连线 ×」可移除。</div>`
      }
    </div>
  `;
}

function renderVideoInspectorHtml(node, live, gs, activeProj, projShots, projVars, projJobs) {
  const sem = inferVideoNodeSemantics(node, gs, projShots, projVars, projJobs, activeProj);
  const cfg = node.config || {};
  const shootMode = resolveEffectiveShootMode(node, sem);
  const modeDef = SHOOT_MODE_DEFS.find((m) => m.id === shootMode) || SHOOT_MODE_DEFS[0];
  const modeEngines = getEnginesForShootMode(shootMode, sem);
  const isManualMode = Boolean(cfg.shoot_mode && ["i2v", "flf", "performance", "aleph"].includes(cfg.shoot_mode));

  let activeModel = cfg.engine;
  if (!modeEngines.includes(activeModel)) {
    activeModel =
      shootMode === "i2v" && sem.mode === "extend" && !isManualMode
        ? "fal:flux3-extend"
        : modeDef.defaultModel;
    cfg.engine = activeModel;
  }

  const modelMeta = VIDEO_MODEL_CATALOG[activeModel] || VIDEO_MODEL_CATALOG["fal:seedance-2.5"];
  const allowedDurs = modelMeta.durations || [5, 10];
  const activeDuration = allowedDurs.includes(Number(cfg.duration)) ? Number(cfg.duration) : allowedDurs[0];
  cfg.duration = activeDuration;

  const activeShotId = cfg.shot_id || sem.firstInfo?.shot?.id || projShots[0]?.id || "";
  const activeShot = projShots.find((s) => s.id === activeShotId);

  const defaultPrompt =
    cfg.prompt ||
    live.entity?.prompt ||
    activeShot?.default_motion_prompt ||
    "Subtle 50mm cinema push-in, warm 3200K travertine lighting, poised European arthouse atmosphere.";

  const camCtrl = normalizeCameraControl(cfg.camera_control);
  const cfgScale =
    cfg.cfg_scale != null && Number.isFinite(Number(cfg.cfg_scale))
      ? Math.max(0.1, Math.min(1.0, Number(cfg.cfg_scale)))
      : 0.5;
  const negPrompt =
    typeof cfg.negative_prompt === "string" ? cfg.negative_prompt : DEFAULT_NEGATIVE_PROMPT;
  const multiShotEnabled = activeModel === "fal:kling-o3-pro" && Boolean(cfg.multi_shot);
  const genAudioEnabled = Boolean(modelMeta.supportsAudio && cfg.generate_audio);

  const projectElements = parseProjectElements(activeProj);
  const perfVideos = getProjectPerformanceVideos(activeProj, projJobs, gs);

  // Performance 模式实拍视频源
  const wiredLiveUrl = sem.extendNode?.node_type === "live_footage" ? sem.extendInfo?.r2Url || "" : "";
  const perfVideoUrl = cfg.performance_video_url || wiredLiveUrl || perfVideos[0]?.url || "";
  if (shootMode === "performance" && perfVideoUrl && !cfg.performance_video_url) {
    cfg.performance_video_url = perfVideoUrl;
  }
  const playablePerfUrl = perfVideoUrl
    ? String(perfVideoUrl).startsWith("blob:")
      ? perfVideoUrl
      : toPlayableVideoUrl(perfVideoUrl)
    : "";

  // Aleph 模式源视频与钉入参考帧 (frame_images, 最多 5 帧) + v4.5 B 轨实拍融合参数
  const alephSrcUrl =
    sem.extendInfo?.r2Url ||
    cfg.aleph_source_video_url ||
    activeShot?.live_plate_r2_url ||
    perfVideos[0]?.url ||
    "";
  const alephSrcJob =
    sem.extendInfo?.entity ||
    perfVideos.find((pv) => pv.url === alephSrcUrl)?.job ||
    (alephSrcUrl
      ? {
          id: `${node.id}_aleph_src`,
          engine: "live:camera",
          output_r2_url: alephSrcUrl,
          actual_duration_sec: 5,
        }
      : null);
  const playableAlephSrcUrl = alephSrcUrl
    ? String(alephSrcUrl).startsWith("blob:")
      ? alephSrcUrl
      : toPlayableVideoUrl(alephSrcUrl)
    : "";
  const skuScenePortfolio = shootMode === "aleph" ? getProjectSkuAndScenePortfolio(gs, activeProj) : [];
  const alephSceneOptions =
    shootMode === "aleph"
      ? (state.sceneAssets && state.sceneAssets.length > 0 ? state.sceneAssets : INITIAL_SEED.sceneAssets || []).filter(
          (sc) => sc && sc.r2_url
        )
      : [];
  const alephStyleRefUrl = cfg.style_ref_url || alephSceneOptions[0]?.r2_url || "";
  const alephPreserveFg = cfg.preserve_foreground_product !== false;
  const alephBatchCompare = Boolean(cfg.batch_relight_compare ?? (activeShot && getShotMode(activeShot) === "live_relight"));
  const alephStrength = cfg.relight_strength === "scene_swap" ? "scene_swap" : "subtle";
  const frameImages = Array.isArray(cfg.frame_images)
    ? cfg.frame_images
        .filter((f) => f && Number.isFinite(Number(f.timestamp_sec)))
        .slice(0, 5)
    : [];
  const pinnedTimestamps = frameImages.map((f) => Number(f.timestamp_sec));

  const canShootout = modeEngines.length > 1 && shootMode !== "aleph";
  const shootoutEnabled = canShootout && Boolean(cfg.shootout);
  const shootoutCandidates = modeEngines.filter((k) => k !== activeModel);
  const shootoutModel =
    cfg.shootout_model && shootoutCandidates.includes(cfg.shootout_model)
      ? cfg.shootout_model
      : shootoutCandidates[0] || "fal:kling-v3-pro";

  const primaryCost = estimateModelCostUsd(activeModel, activeDuration);
  const secondaryCost = shootoutEnabled ? estimateModelCostUsd(shootoutModel, activeDuration) : 0;
  const totalCost = +(primaryCost + secondaryCost).toFixed(2);

  // 试拍档 → 旗舰终版升档判定
  const liveEntityEng = live.entity?.engine || "";
  const liveEntityMeta = VIDEO_MODEL_CATALOG[liveEntityEng];
  const canUpgradeHero = Boolean(
    live.entity &&
      live.entity.status === "SUCCEEDED" &&
      liveEntityMeta?.isDraftTier &&
      liveEntityMeta?.heroTarget
  );
  const heroTargetId = canUpgradeHero ? liveEntityMeta.heroTarget : "";
  const heroTargetName = heroTargetId ? VIDEO_MODEL_CATALOG[heroTargetId]?.name || heroTargetId : "";

  const allPresets = Array.isArray(state.presets) && state.presets.length > 0 ? state.presets : FALLBACK_PRESETS;
  const videoPresets = allPresets.filter((p) => p.scope === "video" || p.scope === "global");

  const renderSlotChip = (slotTitle, targetNode, info, edgeId, pickableCount = 0) => `
    <div class="ng-resolved-slot">
      ${
        info?.thumbUrl && info.mediaKind === "image"
          ? `<img src="${escHtml(toThumbUrl(info.thumbUrl, 160))}" class="ng-slot-thumb" alt="" />`
          : `<div class="ng-slot-thumb ng-slot-thumb-empty">${info?.mediaKind === "video" ? "▶" : "◈"}</div>`
      }
      <div style="flex:1;min-width:0;">
        <div class="text-xxs text-gold" style="font-weight:600;">${escHtml(slotTitle)}</div>
        <div class="text-xs text-ivory" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(targetNode.label)}</div>
      </div>
      ${
        pickableCount > 0
          ? `<button type="button" class="ws-btn ws-btn-surface ws-btn-sm" data-ng-select-edge="${escHtml(edgeId)}" title="选择该参考连线的具体视角子图">选图(${pickableCount})</button>`
          : ""
      }
      <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-ng-remove-edge="${escHtml(edgeId)}" title="断开此输入连线">×</button>
    </div>
  `;

  const videoJobForQa =
    live.entity ||
    (live.r2Url
      ? {
          id: node.ref_id || node.id,
          engine: activeModel,
          output_r2_url: live.r2Url,
          actual_duration_sec: activeDuration,
          trim_in_sec: cfg.trim_in_sec ?? 0,
          trim_out_sec: cfg.trim_out_sec ?? null,
        }
      : null);
  const playableVidUrl = live.r2Url
    ? String(live.r2Url).startsWith("blob:")
      ? live.r2Url
      : toPlayableVideoUrl(live.r2Url)
    : "";

  const canSubmit =
    shootMode === "performance"
      ? Boolean(perfVideoUrl)
      : shootMode === "aleph"
      ? Boolean(alephSrcUrl)
      : sem.mode !== "unwired";

  const multiShotPreview = multiShotEnabled
    ? buildMultiPromptForKlingO3(activeShotId, defaultPrompt, activeDuration, projShots)
    : null;

  const nonZeroAxesCount = CAMERA_6_AXES.filter((a) => Number(camCtrl[a.key] || 0) !== 0).length;

  return `
    <div class="stack-md">
      <div class="flex-row justify-between" style="gap:8px;">
        <div style="min-width:0;">
          <div class="text-xxs text-muted">视频衔接节点 · v4.0 导演参数台</div>
          <h4 style="font-size:15px;" class="text-ivory">${escHtml(node.label)}</h4>
        </div>
        <span class="cost-pill" id="ngLiveCostPill">预估费用: $${totalCost.toFixed(2)}</span>
      </div>

      <!-- 4 模式分段切换栏（文字运镜 ｜ 首尾帧 FLF ｜ 实拍驱动 ｜ 实拍换景(Aleph)） -->
      <div class="ws-panel-subtle" style="padding:5px;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;" role="tablist" aria-label="视频生成模式">
        ${SHOOT_MODE_DEFS.map((m) => {
          const isAct = m.id === shootMode;
          return `
            <button type="button"
                    role="tab"
                    aria-selected="${isAct ? "true" : "false"}"
                    data-ng-shoot-mode="${m.id}"
                    style="padding:6px 4px;border-radius:7px;font-size:11px;font-weight:${isAct ? "700" : "500"};cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:all 0.15s ease;border:1px solid ${
                      isAct ? "var(--ws-gold)" : "transparent"
                    };background:${isAct ? "rgba(222,186,118,0.18)" : "transparent"};color:${
                      isAct ? "var(--ws-gold)" : "var(--ws-ivory-muted)"
                    };"
                    title="切换至「${escHtml(m.label)}」模式">
              ${escHtml(m.label)}
            </button>`;
        }).join("")}
      </div>

      <!-- 连线语义摘要 -->
      <div class="ws-panel-subtle stack-sm">
        <div class="flex-row justify-between flex-wrap" style="gap:4px;">
          <span class="text-xxs text-muted">${isManualMode ? "当前拍摄模式（已手动切换）" : "自动推断生成模式"}</span>
          <span class="ws-badge ${isManualMode ? modeDef.badgeCls : sem.badgeCls}">${escHtml(
            isManualMode ? modeDef.label : sem.modeTitle
          )}</span>
        </div>

        ${
          sem.mode === "unwired"
            ? `<div class="text-xs text-muted">${
                shootMode === "performance"
                  ? "可选连入分镜帧作为主体肖像参考，并在下方选择或上传实拍表演视频。"
                  : shootMode === "aleph"
                  ? "可从实拍原片/视频节点拖线接入「续写/实拍源」端口，或在下方直接选取项目实拍视频。"
                  : "请从上方分镜帧、实拍素材、视频或资产母版节点的输出端口拖线至本节点的输入端口，系统将自动解析云端资产。"
              }</div>`
            : `<div class="stack-sm">
                ${sem.firstNode ? renderSlotChip("首帧 Start Frame", sem.firstNode, sem.firstInfo, sem.firstEdge.id) : ""}
                ${
                  sem.lastNode
                    ? renderSlotChip(
                        sem.isSameShotEndPort ? "尾帧 End Frame（本镜衍生）" : "尾帧 End Frame（跨镜衔接）",
                        sem.lastNode,
                        sem.lastInfo,
                        sem.lastEdge.id
                      )
                    : ""
                }
                ${
                  sem.extendNode
                    ? renderSlotChip(
                        sem.extendNode.node_type === "live_footage" ? "实拍原片源视频（锁真品与手部）" : "续写链路源视频",
                        sem.extendNode,
                        sem.extendInfo,
                        sem.extendEdge.id
                      )
                    : ""
                }
                ${sem.refInfos
                  .map((r) =>
                    renderSlotChip(
                      r.node.node_type === "scene_ref" ? "场景参考挂载" : "SKU 参考挂载",
                      r.node,
                      r.info,
                      r.edge.id,
                      r.selectedUrls.length
                    )
                  )
                  .join("")}
              </div>`
        }
      </div>

      ${
        live.mediaKind === "video" && playableVidUrl
          ? `<div class="ws-panel-subtle stack-sm">
              <div class="flex-row justify-between flex-wrap" style="gap:6px;">
                <div class="flex-row" style="gap:6px;min-width:0;">
                  <span class="text-xxs text-gold">已成片预览 (${escHtml(live.entity?.engine || activeModel)})</span>
                  ${live.entity?.upscaled_r2_url ? `<span class="ws-badge ws-badge-gold mono" style="font-size:10px;padding:1px 6px;">4K</span>` : ""}
                </div>
                <div class="flex-row" style="gap:4px;">
                  ${live.seed != null ? `<span class="ws-badge mono">Seed: ${escHtml(live.seed)}</span>` : ""}
                  ${
                    canUpgradeHero
                      ? `<button type="button" class="ws-btn ws-btn-gold ws-btn-sm" id="ngUpgradeHeroBtn" title="沿用当前构图与提示词升档至 ${escHtml(heroTargetName)}" style="padding:3px 9px;font-size:11px;font-weight:700;">↑ 升档旗舰终版</button>`
                      : ""
                  }
                </div>
              </div>
              <video id="ngInspectorVideoEl" src="${escHtml(playableVidUrl)}" crossorigin="anonymous" controls playsinline preload="metadata" style="width:100%;max-height:220px;border-radius:8px;background:#0A0807;"></video>
              ${
                videoJobForQa
                  ? renderVideoQaAndTrimHtml(videoJobForQa, {
                      targetVideoId: "ngInspectorVideoEl",
                      posterUrl: sem.firstInfo?.thumbUrl ? toThumbUrl(sem.firstInfo.thumbUrl, 240) : "",
                    })
                  : ""
              }
            </div>`
          : ""
      }

      <!-- 节点参数表单（零 URL 输入框） -->
      <div class="stack-sm">
        <div>
          <label class="ws-label">归属分镜</label>
          <select id="ngVidShotSelect" class="ws-select">
            ${projShots
              .map(
                (s) =>
                  `<option value="${escHtml(s.id)}" ${s.id === activeShotId ? "selected" : ""}>${escHtml(s.code)} · ${escHtml(s.title.slice(0, 26))}</option>`
              )
              .join("")}
          </select>
        </div>

        <div>
          <label class="ws-label">AI 视频引擎（${escHtml(modeDef.label)}）</label>
          <select id="ngVidModelSelect" class="ws-select" ${modeEngines.length <= 1 ? "disabled" : ""}>
            ${modeEngines
              .map((mid) => {
                const info = VIDEO_MODEL_CATALOG[mid] || { name: mid };
                return `<option value="${escHtml(mid)}" ${mid === activeModel ? "selected" : ""}>${escHtml(info.name)}</option>`;
              })
              .join("")}
          </select>
        </div>

        ${
          shootMode === "performance"
            ? `<!-- 实拍驱动模式：选择实拍表演视频或快捷上传 -->
               <div class="ws-panel-subtle stack-sm" style="border-color:rgba(126,200,176,0.35);">
                 <div class="flex-row justify-between flex-wrap" style="gap:6px;">
                   <span class="text-xs text-gold" style="font-weight:600;">🎭 实拍表演驱动源（微表情 / 手势迁移）</span>
                   <button type="button" class="ws-btn ws-btn-gold ws-btn-sm" id="ngPerfUploadBtn" style="padding:2px 8px;font-size:11px;">+ 上传实拍表演视频</button>
                 </div>
                 <select id="ngPerfVideoSelect" class="ws-select" style="font-size:12px;">
                   <option value="">选择本项目已上传实拍表演视频…</option>
                   ${perfVideos
                     .map(
                       (pv) =>
                         `<option value="${escHtml(pv.url)}" ${pv.url === perfVideoUrl ? "selected" : ""}>${escHtml(pv.title)}</option>`
                     )
                     .join("")}
                 </select>
                 ${
                   playablePerfUrl
                     ? `<video src="${escHtml(playablePerfUrl)}" crossorigin="anonymous" controls playsinline preload="metadata" style="width:100%;max-height:150px;border-radius:7px;background:#0A0807;"></video>`
                     : `<div class="text-xxs text-muted">尚未选择表演视频：点击右上角「+ 上传实拍表演视频」直传 R2，或将画布实拍原片接入「续写/实拍源」端口。</div>`
                 }
               </div>`
            : ""
        }

        ${
          shootMode === "aleph"
            ? `<!-- Aleph 实拍融合模式（v4.5 极简工作台 + 源视频 5 帧 QA 抽检钉图） -->
               <div class="ws-panel-subtle stack-sm" style="border-color:rgba(158,27,36,0.45);">
                 <div class="flex-row justify-between flex-wrap" style="gap:6px;">
                   <div class="flex-row" style="gap:6px;">
                     <span class="text-xs text-gold" style="font-weight:600;">🎬 Aleph 2.0 实拍融合台</span>
                     <span class="ws-badge ws-badge-gold" style="font-size:10px;padding:1px 6px;">✦ 3200K LUT 锁</span>
                   </div>
                   <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="ngAlephUploadBtn" style="padding:2px 8px;font-size:11px;">+ 上传实拍原片</button>
                 </div>
                 <div>
                   <label class="ws-label" style="margin-bottom:3px;">目标融合场景（style_ref_url）</label>
                   <select id="ngAlephStyleRefSelect" class="ws-select" style="font-size:12px;">
                     <option value="">不指定额外场景参考（仅按提示词重打光）</option>
                     ${alephSceneOptions
                       .map(
                         (sc) =>
                           `<option value="${escHtml(sc.r2_url)}" ${sc.r2_url === alephStyleRefUrl ? "selected" : ""}>${escHtml(sc.scene_code || "SCN-01")} · ${escHtml(sc.title || "暖洞石剧院")}</option>`
                       )
                       .join("")}
                   </select>
                 </div>
                 <label class="flex-row text-xs text-ivory" style="cursor:pointer;gap:7px;">
                   <input type="checkbox" id="ngAlephPreserveFgChk" ${alephPreserveFg ? "checked" : ""} />
                   <span>锁死前景产品与手部形态（preserve_foreground_product）</span>
                 </label>
                 <label class="flex-row text-xs text-gold" style="cursor:pointer;gap:7px;">
                   <input type="checkbox" id="ngAlephBatchCompareChk" ${alephBatchCompare ? "checked" : ""} />
                   <span>⚡ 并发双版融合对比（轻度重打光 + 深度换景）</span>
                 </label>
                 ${
                   !alephBatchCompare
                     ? `<select id="ngAlephStrengthSelect" class="ws-select" style="font-size:12px;">
                          <option value="subtle" ${alephStrength === "subtle" ? "selected" : ""}>融合强度：轻度重打光 (subtle · 最高真品保真)</option>
                          <option value="scene_swap" ${alephStrength === "scene_swap" ? "selected" : ""}>融合强度：深度换景 (scene_swap · 全景氛围重塑)</option>
                        </select>`
                     : ""
                 }
                 ${
                   !sem.extendInfo?.r2Url
                     ? `<select id="ngAlephSourceSelect" class="ws-select" style="font-size:12px;">
                          <option value="">选择实拍原片或已出片视频作为 Aleph 换景源…</option>
                          ${
                            activeShot?.live_plate_r2_url && !perfVideos.some((pv) => pv.url === activeShot.live_plate_r2_url)
                              ? `<option value="${escHtml(activeShot.live_plate_r2_url)}" ${activeShot.live_plate_r2_url === alephSrcUrl ? "selected" : ""}>★ 本镜实拍原片 (${escHtml(activeShot.code)})</option>`
                              : ""
                          }
                          ${perfVideos
                            .map(
                              (pv) =>
                                `<option value="${escHtml(pv.url)}" ${pv.url === alephSrcUrl ? "selected" : ""}>${escHtml(pv.title)}</option>`
                            )
                            .join("")}
                        </select>`
                     : ""
                 }
                 ${
                   playableAlephSrcUrl && alephSrcJob
                     ? `<video id="ngAlephSourceVideoEl" src="${escHtml(playableAlephSrcUrl)}" crossorigin="anonymous" controls playsinline preload="metadata" style="width:100%;max-height:150px;border-radius:7px;background:#0A0807;"></video>
                        <div id="ngAlephQaWrap">
                          ${renderVideoQaAndTrimHtml(alephSrcJob, {
                            compact: true,
                            targetVideoId: "ngAlephSourceVideoEl",
                            allowPinAleph: true,
                            pinnedTimestamps,
                            hideTrim: true,
                          })}
                        </div>`
                     : `<div class="text-xxs text-muted">请拖线接入实拍原片节点或在上方选择源视频，即可展开 5 帧抽检条并钉入时间点参考图。</div>`
                 }

                 <div class="stack-xs" style="border-top:1px dashed var(--ws-border);padding-top:6px;">
                   <div class="flex-row justify-between">
                     <span class="text-xxs text-ivory" style="font-weight:600;">已钉入参考帧 (frame_images · ${frameImages.length}/5)</span>
                     <span class="text-xxs text-muted">为各时间点绑定 SKU / 场景子图</span>
                   </div>
                   ${
                     frameImages.length === 0
                       ? `<div class="text-xxs text-muted">点击上方 5 帧 QA 抽检条中的「+ 钉入参考帧」，即可锁定指定秒数的换景 / 换品参考子图。</div>`
                       : frameImages
                           .map((fi, idx) => {
                             const tsLabel = `${Number(fi.timestamp_sec).toFixed(1)}s`;
                             const curUrl = fi.url || skuScenePortfolio[0]?.url || "";
                             return `
                               <div class="ng-resolved-slot" style="gap:6px;">
                                 <span class="ws-badge ws-badge-gold mono" style="font-size:10px;padding:2px 6px;flex-shrink:0;">${tsLabel}</span>
                                 ${
                                   curUrl
                                     ? `<img src="${escHtml(toThumbUrl(curUrl, 120))}" class="ng-slot-thumb" style="width:32px;height:32px;" alt="${tsLabel}" />`
                                     : `<div class="ng-slot-thumb ng-slot-thumb-empty" style="width:32px;height:32px;">◈</div>`
                                 }
                                 <select class="ws-select" data-ng-aleph-frame-url-idx="${idx}" style="flex:1;min-width:0;padding:4px 6px;font-size:11px;">
                                   ${
                                     skuScenePortfolio.length === 0
                                       ? `<option value="">暂无可用 SKU/场景子图</option>`
                                       : skuScenePortfolio
                                           .map(
                                             (it) =>
                                               `<option value="${escHtml(it.url)}" ${it.url === curUrl ? "selected" : ""}>${escHtml(it.label)}</option>`
                                           )
                                           .join("")
                                   }
                                 </select>
                                 <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-ng-aleph-frame-remove="${idx}" title="移除此钉入参考帧" style="padding:2px 6px;">×</button>
                               </div>`;
                           })
                           .join("")
                   }
                 </div>
               </div>`
            : ""
        }

        ${
          shootMode === "i2v" || shootMode === "flf"
            ? `<!-- 1 行 5 颗电影运镜胶囊 -->
               <div>
                 <div class="flex-row justify-between" style="margin-bottom:4px;">
                   <label class="ws-label" style="margin:0;">快捷运镜风格（单选可取消）</label>
                   ${camCtrl.preset ? `<span class="text-xxs text-gold mono">${escHtml(camCtrl.preset)}</span>` : ""}
                 </div>
                 <div style="display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:4px;">
                   ${CAMERA_MOTION_PRESETS.map((cp) => {
                     const isOn = camCtrl.preset === cp.id;
                     return `
                       <button type="button"
                               data-ng-cam-preset="${cp.id}"
                               style="padding:5px 3px;border-radius:999px;font-size:11px;font-weight:${isOn ? "700" : "500"};cursor:pointer;white-space:nowrap;transition:all 0.15s ease;border:1px solid ${
                                 isOn ? "var(--ws-gold)" : "var(--ws-border-strong)"
                               };background:${isOn ? "rgba(222,186,118,0.18)" : "var(--ws-surface-2)"};color:${
                                 isOn ? "var(--ws-gold)" : "var(--ws-ivory-muted)"
                               };">
                         ${escHtml(cp.label)}
                       </button>`;
                   }).join("")}
                 </div>
               </div>`
            : ""
        }

        ${
          (shootMode === "i2v" || shootMode === "flf") && projectElements.length > 0
            ? `<!-- @Element 标签快捷插入芯片 -->
               <div>
                 <label class="ws-label" style="margin-bottom:4px;">@Element 资产一致性标签（一键插入提示词）</label>
                 <div class="flex-row flex-wrap" style="gap:5px;">
                   ${projectElements
                     .map((el) => {
                       const inPrompt = String(defaultPrompt || "").includes(el.tag);
                       return `
                         <button type="button"
                                 class="ws-btn ${inPrompt ? "ws-btn-gold" : "ws-btn-surface"} ws-btn-sm"
                                 data-ng-insert-element="${escHtml(el.tag)}"
                                 style="padding:3px 8px;font-size:11px;border-radius:999px;"
                                 title="点击将 ${escHtml(el.tag)} 插入提示词并在提交时附带 ${el.urls.length} 张资产参考图">
                           ${inPrompt ? "✓" : "+"} ${escHtml(el.tag)} (${escHtml(el.label)})
                         </button>`;
                     })
                     .join("")}
                 </div>
               </div>`
            : ""
        }

        <!-- 望舒 Prompt 预设词一键追加栏 -->
        <div>
          <label class="ws-label">望舒 Prompt 预设词库（一键追加）</label>
          <div class="preset-bar">
            <select id="ngVidPresetSelect" class="ws-select" style="flex:1;min-width:150px;padding:6px 8px;font-size:12px;">
              <option value="">选择高定运镜 / 光影 / 护栏预设词…</option>
              ${videoPresets
                .map(
                  (p) =>
                    `<option value="${escHtml(p.prompt_text)}">[${escHtml(p.category)}] ${escHtml(p.title)}</option>`
                )
                .join("")}
            </select>
            <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="ngAppendPresetBtn">+ 追加</button>
          </div>
        </div>

        <div>
          <label class="ws-label">镜头运镜与画面动态提示词</label>
          <textarea id="ngVidPromptInput" class="ws-textarea" rows="4" placeholder="描述电影级运镜、眼神微动与 3200K 光影流动…">${escHtml(defaultPrompt)}</textarea>
        </div>

        <div class="ws-grid-2" style="gap:10px;">
          <div>
            <label class="ws-label">生成时长</label>
            <select id="ngVidDurSelect" class="ws-select">
              ${allowedDurs
                .map((d) => `<option value="${d}" ${d === activeDuration ? "selected" : ""}>${d} 秒</option>`)
                .join("")}
            </select>
          </div>
          <div>
            <label class="ws-label">随机种子 (Seed 可选)</label>
            <div class="flex-row" style="gap:4px;">
              <input id="ngVidSeedInput" type="number" class="ws-input mono" style="padding:8px 8px;" value="${cfg.seed != null && cfg.seed !== "" ? escHtml(cfg.seed) : ""}" placeholder="留空随机" />
              <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" id="ngReuseSeedBtn" title="沿用上一版 Seed">沿用上一版</button>
            </div>
          </div>
        </div>

        ${
          modelMeta.supportsAudio && (shootMode === "i2v" || shootMode === "flf")
            ? `<label class="ws-panel-subtle flex-row" style="cursor:pointer;padding:7px 10px;">
                 <input type="checkbox" id="ngGenAudioToggle" ${genAudioEnabled ? "checked" : ""} />
                 <span class="text-xs text-ivory" style="font-weight:500;">原生环境音画同步 <span class="text-xxs text-muted">(generate_audio)</span></span>
               </label>`
            : ""
        }

        ${
          activeModel === "fal:kling-o3-pro" && (shootMode === "i2v" || shootMode === "flf")
            ? `<div class="ws-panel-subtle stack-xs" style="border-color:rgba(222,186,118,0.34);">
                 <label class="flex-row" style="cursor:pointer;">
                   <input type="checkbox" id="ngMultiShotToggle" ${multiShotEnabled ? "checked" : ""} />
                   <span class="text-xs text-gold" style="font-weight:600;">多镜连拍 (自动合并相邻 2 镜提交 multi_prompt)</span>
                 </label>
                 ${
                   multiShotPreview
                     ? `<div class="text-xxs text-muted stack-xs" style="padding-left:20px;">
                          <div>镜 1（${multiShotPreview.segments[0].duration}s）：${escHtml(multiShotPreview.segments[0].prompt.slice(0, 68))}…</div>
                          <div>镜 2（${multiShotPreview.segments[1].duration}s${
                            multiShotPreview.nextShot ? ` · ${escHtml(multiShotPreview.nextShot.code)}` : ""
                          }）：${escHtml(multiShotPreview.segments[1].prompt.slice(0, 68))}…</div>
                        </div>`
                     : ""
                 }
               </div>`
            : ""
        }

        ${
          shootMode === "i2v" || shootMode === "flf"
            ? `<!-- 默认折叠的高级摄影参数（6 轴运镜 / CFG / 负向禁词） -->
               <details id="ngAdvPhotoDetails" class="ws-panel-subtle" style="padding:8px 10px;" ${cfg._advOpen ? "open" : ""}>
                 <summary class="text-xs text-gold" style="cursor:pointer;font-weight:600;list-style:none;display:flex;align-items:center;justify-content:space-between;gap:6px;">
                   <span>▸ 高级摄影参数（6 轴运镜 / CFG / 负向禁词）</span>
                   <span class="text-xxs text-muted mono">${nonZeroAxesCount > 0 ? `${nonZeroAxesCount} 轴已调 · ` : ""}CFG ${cfgScale.toFixed(2)}</span>
                 </summary>
                 <div class="stack-sm" style="margin-top:10px;padding-top:8px;border-top:1px dashed var(--ws-border);">
                   <div class="flex-row justify-between">
                     <span class="text-xxs text-ivory" style="font-weight:600;">6 轴电影摄影机运镜（-5 ~ +5）</span>
                     <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" id="ngResetCamAxesBtn" style="padding:1px 6px;font-size:10px;">重置归零</button>
                   </div>
                   <div class="ws-grid-2" style="gap:8px;">
                     ${CAMERA_6_AXES.map((ax) => {
                       const val = Number(camCtrl[ax.key] || 0);
                       return `
                         <label style="display:flex;flex-direction:column;gap:2px;">
                           <div class="flex-row justify-between text-xxs">
                             <span class="text-muted">${escHtml(ax.label)}</span>
                             <span class="mono text-gold" data-ng-cam-axis-val="${ax.key}">${val > 0 ? `+${val}` : val}</span>
                           </div>
                           <input type="range" min="-5" max="5" step="1" value="${val}" data-ng-cam-axis="${ax.key}" style="width:100%;accent-color:#DEBA76;cursor:pointer;" />
                         </label>`;
                     }).join("")}
                   </div>

                   <div>
                     <div class="flex-row justify-between text-xxs" style="margin-bottom:3px;">
                       <span class="text-ivory" style="font-weight:600;">提示词引导强度 (CFG Scale)</span>
                       <span class="mono text-gold" id="ngVidCfgVal">${cfgScale.toFixed(2)}</span>
                     </div>
                     <input type="range" id="ngVidCfgRange" min="0.1" max="1.0" step="0.05" value="${cfgScale.toFixed(2)}" style="width:100%;accent-color:#DEBA76;cursor:pointer;" />
                   </div>

                   <div>
                     <label class="ws-label" style="margin-bottom:3px;">负向禁词 (Negative Prompt · 望舒防畸变默认)</label>
                     <textarea id="ngVidNegPromptInput" class="ws-textarea mono" rows="2" style="font-size:11px;" placeholder="防变形、防多余手指、防口红管畸变…">${escHtml(negPrompt)}</textarea>
                   </div>
                 </div>
               </details>`
            : ""
        }

        ${
          canShootout
            ? `<!-- 双模型并发盲测 (Shootout) -->
               <div class="ws-panel-subtle stack-sm">
                 <label class="flex-row" style="cursor:pointer;">
                   <input type="checkbox" id="ngShootoutToggle" ${shootoutEnabled ? "checked" : ""} />
                   <span class="text-xs text-gold" style="font-weight:600;">双模型并发盲测</span>
                 </label>
                 ${
                   shootoutEnabled
                     ? `<div class="shootout-grid">
                         <div>
                           <div class="text-xxs text-muted">模型 A (主选)</div>
                           <div class="text-xs text-ivory" style="font-weight:600;margin-top:3px;">${escHtml(activeModel)}</div>
                           <div class="text-xxs text-gold">$${primaryCost.toFixed(2)}</div>
                         </div>
                         <div>
                           <div class="text-xxs text-muted">模型 B (盲测对照)</div>
                           <select id="ngShootoutModelSelect" class="ws-select" style="padding:5px 7px;font-size:11.5px;margin-top:2px;">
                             ${shootoutCandidates
                               .map((mid) => `<option value="${escHtml(mid)}" ${mid === shootoutModel ? "selected" : ""}>${escHtml(VIDEO_MODEL_CATALOG[mid]?.name || mid)}</option>`)
                               .join("")}
                           </select>
                           <div class="text-xxs text-gold" style="margin-top:2px;">$${secondaryCost.toFixed(2)}</div>
                         </div>
                       </div>`
                     : `<div class="text-xxs text-muted">勾选后将使用相同语义输入与运镜提示词，同时向两个视频引擎并发出片，方便盲测选定主选片段。</div>`
                 }
               </div>`
            : ""
        }

        <div class="flex-row justify-between" style="margin-top:4px;gap:8px;">
          <button type="button" class="ws-btn ws-btn-crimson" style="flex:1;" id="ngSubmitVideoBtn" ${!canSubmit ? "disabled" : ""}>
            ▶ 按「${escHtml(modeDef.shortLabel)}」提交生成
          </button>
          ${
            !node.ref_id
              ? `<button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" id="ngDeleteNodeBtn" title="删除此草稿节点">删除</button>`
              : ""
          }
        </div>
      </div>
    </div>
  `;
}

function renderAudioInspectorHtml(node, live) {
  const cfg = node.config || {};
  const engine = cfg.engine === "elevenlabs:sfx" ? "elevenlabs:sfx" : "elevenlabs:tts";
  const duration = Number(cfg.duration) || 4;
  const estCost = estimateModelCostUsd(engine, duration);

  return `
    <div class="stack-md">
      <div class="flex-row justify-between">
        <div>
          <div class="text-xxs text-muted">音轨节点 · ElevenLabs 云端直出</div>
          <h4 style="font-size:15px;" class="text-ivory">${escHtml(node.label)}</h4>
        </div>
        <span class="cost-pill" id="ngAudioCostPill">预估费用: $${estCost.toFixed(2)}</span>
      </div>

      ${
        live.r2Url
          ? `<div class="ws-panel-subtle stack-sm">
              <span class="text-xxs text-gold">已归档 R2 音轨试听</span>
              <audio src="${escHtml(live.r2Url)}" controls style="width:100%;"></audio>
            </div>`
          : ""
      }

      <div class="stack-sm">
        <div>
          <label class="ws-label">音频生成引擎</label>
          <select id="ngAudioEngineSelect" class="ws-select">
            <option value="elevenlabs:tts" ${engine === "elevenlabs:tts" ? "selected" : ""}>elevenlabs:tts · 俄语高定旁白 (Multilingual v2)</option>
            <option value="elevenlabs:sfx" ${engine === "elevenlabs:sfx" ? "selected" : ""}>elevenlabs:sfx · Foley 开盖磁吸 / 环境拟音</option>
          </select>
        </div>

        <div>
          <label class="ws-label">${engine === "elevenlabs:tts" ? "俄语旁白台词" : "Foley 音效英文描述"}</label>
          <textarea id="ngAudioTextInput" class="ws-textarea" rows="4" placeholder="${
            engine === "elevenlabs:tts"
              ? "输入克制清冷的俄语旁白，如：Тишина за секунду до выхода."
              : "输入英文拟音描述，如：Luxury porcelain lipstick cap soft magnetic click and subtle metal tube glide"
          }">${escHtml(cfg.prompt || live.entity?.prompt || "")}</textarea>
        </div>

        <div class="preset-bar">
          <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-ng-audio-sample="Тишина за секунду до выхода. Один штрих — и образ завершён.">俄语台词示例</button>
          <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-ng-audio-sample="Crisp luxury porcelain lipstick magnetic cap click, smooth brushed gold cylinder slide, warm quiet theater vestibule ambience">Foley 拟音示例</button>
        </div>

        ${
          engine === "elevenlabs:sfx"
            ? `<div>
                <label class="ws-label">拟音时长（秒）</label>
                <input id="ngAudioDurInput" type="number" min="1" max="12" class="ws-input" value="${duration}" />
              </div>`
            : ""
        }

        <div class="flex-row justify-between" style="gap:8px;">
          <button type="button" class="ws-btn ws-btn-gold" style="flex:1;" id="ngSubmitAudioBtn">♪ 生成音频并归档 R2</button>
          ${
            !node.ref_id
              ? `<button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" id="ngDeleteNodeBtn">删除</button>`
              : ""
          }
        </div>
      </div>
    </div>
  `;
}

function renderLiveFootageInspectorHtml(node, live, gs, activeProj, projShots) {
  const cfg = node.config || {};
  const playableUrl = live.r2Url
    ? String(live.r2Url).startsWith("blob:")
      ? live.r2Url
      : toPlayableVideoUrl(live.r2Url)
    : "";
  const activeShotId = cfg.shot_id || live.entity?.shot_id || "";
  const fcpNode = gs.nodes.find((n) => n.node_type === "fcp_output");
  const isLinkedFcp = fcpNode
    ? gs.edges.some((e) => e.source_node_id === node.id && e.target_node_id === fcpNode.id && e.edge_type === "sequence_next")
    : false;

  return `
    <div class="stack-md">
      <div class="flex-row justify-between" style="gap:8px;">
        <div style="min-width:0;">
          <div class="text-xxs text-muted">桌面实拍原片 · 实拍混合管线</div>
          <h4 style="font-size:15px;" class="text-ivory">${escHtml(node.label)}</h4>
        </div>
        <span class="ws-badge ws-badge-celadon">live:camera</span>
      </div>

      ${
        playableUrl
          ? `<div class="ws-panel-subtle stack-sm">
              <div class="flex-row justify-between">
                <span class="text-xxs text-gold">实拍原片预览（HTTP Range 秒开拖动）</span>
                <span class="ws-badge mono">$0.00</span>
              </div>
              <video id="ngLiveFootageVideoEl" src="${escHtml(playableUrl)}" crossorigin="anonymous" controls playsinline preload="metadata" style="width:100%;max-height:220px;border-radius:8px;background:#0A0807;"></video>
              ${renderVideoQaAndTrimHtml(live.entity, { targetVideoId: "ngLiveFootageVideoEl" })}
            </div>`
          : `<div class="ws-panel-subtle text-xs text-muted">暂无可播放实拍视频流。</div>`
      }

      <div class="ws-panel-subtle stack-sm">
        <div class="text-xs text-gold" style="font-weight:600;">实拍混合管线一键接入</div>
        <div class="text-xxs text-muted">
          实拍原片 100% 锁死真实产品比例与手部物理动作：可直接进入 FCP 主轨，或接入 <b>Runway Aleph 2.0</b> 仅替换背景为定稿 SCN-01 3200K 光感。
        </div>
        <div>
          <label class="ws-label">归属分镜（可选，用于 FCP 对齐）</label>
          <select id="ngLiveShotSelect" class="ws-select" style="font-size:12px;">
            <option value="">独立实拍插片（不绑定固定分镜）</option>
            ${projShots
              .map(
                (s) =>
                  `<option value="${escHtml(s.id)}" ${s.id === activeShotId ? "selected" : ""}>${escHtml(s.code)} · ${escHtml(s.title.slice(0, 26))}</option>`
              )
              .join("")}
          </select>
        </div>
        <div class="stack-sm">
          <button type="button" class="ws-btn ws-btn-gold ws-btn-sm" id="ngLiveToFcpBtn" ${isLinkedFcp ? "disabled" : ""}>
            ${isLinkedFcp ? "✓ 已接入 FCP 主轨时间轴" : "→ 直连 FCP 主轨（按 Smart Trim 导出）"}
          </button>
          <button type="button" class="ws-btn ws-btn-crimson ws-btn-sm" id="ngLiveToAlephBtn">
            ✦ 一键接入 Aleph 2.0 换景节点（自动挂载 SCN-01 场景）
          </button>
          <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" id="ngDeleteNodeBtn" style="color:var(--ws-rose);">
            移除此实拍节点
          </button>
        </div>
      </div>
    </div>
  `;
}

function renderMasterInspectorHtml(node, live, gs, activeProj, projShots, projVars, projJobs) {
  const v = live.entity;
  const endV = live.endEntity;
  const cfg = node.config || {};
  const isBlack = live.qcStatus === "black_frame";
  const isWarn = live.qcStatus === "warning";
  const startVars = Array.isArray(live.startVars) ? live.startVars : [];
  const endVars = Array.isArray(live.endVars) ? live.endVars : [];

  const previewAgg = aggregateIncomingRefsForMaster(node, gs, activeProj, projShots, projVars, projJobs, 4);
  const defaultEngine = previewAgg.allRefs.length >= 2 ? "fal:flux-kontext-multi" : "fal:flux-kontext";
  const imgEngine = IMAGE_MODEL_CATALOG[cfg.gen_engine] ? cfg.gen_engine : defaultEngine;
  const maxRefs = getProviderMaxRefImages(imgEngine, imgEngine === "fal:flux-kontext-multi" ? 4 : 1);
  const agg = aggregateIncomingRefsForMaster(node, gs, activeProj, projShots, projVars, projJobs, maxRefs);

  const shootoutEnabled = Boolean(cfg.img_shootout);
  const imgCount = Math.min(4, Math.max(1, Number(cfg.gen_count || 1)));
  const unitCost = estimateModelCostUsd(imgEngine, 1);
  const secondEngine = imgEngine === "fal:flux-kontext-multi" ? "fal:flux-kontext" : "fal:flux-kontext-multi";
  const totalCost = +((unitCost + (shootoutEnabled ? estimateModelCostUsd(secondEngine, 1) : 0)) * imgCount).toFixed(2);

  const allPresets = Array.isArray(state.presets) && state.presets.length > 0 ? state.presets : FALLBACK_PRESETS;
  const imgPresets = allPresets.filter((p) => p.scope === "image" || p.scope === "global");
  const promptVal = cfg.prompt || v?.prompt || live.shot?.title || "";
  const derivePoseVal = cfg.derive_end_pose || "";

  return `
    <div class="stack-md">
      <div class="flex-row justify-between" style="gap:8px;">
        <div style="min-width:0;">
          <div class="text-xxs text-muted">分镜帧双槽位 · 首帧 + 可选尾帧 (FLF)</div>
          <h4 style="font-size:15px;" class="text-ivory">${escHtml(node.label)}</h4>
        </div>
        <span class="cost-pill" id="ngMasterCostPill">预估 $${totalCost.toFixed(2)}</span>
      </div>

      ${
        isBlack || isWarn
          ? `<div class="qc-alert-banner">
              <div class="flex-row justify-between">
                <strong style="font-size:12.5px;">⚠ QC 废片哨兵告警：${isBlack ? "检测到疑似黑帧 / 安全过滤误杀" : "检测到画质异常警告"}</strong>
              </div>
              <div class="text-xxs" style="color:#FFE5E7;">点击下方一键替换为望舒高定安全摄影词重绘，并强制注入 EU-03 无下巴沟锁脸护栏。</div>
              <button type="button" class="ws-btn ws-btn-crimson ws-btn-sm" id="ngSafeRewriteBtn" data-variant-id="${escHtml(v?.id || node.ref_id)}">
                ✦ 一键安全化改写重绘
              </button>
            </div>`
          : ""
      }

      <!-- 首帧 ──→ 尾帧(可选) 双定稿槽位 -->
      <div class="ws-panel-subtle stack-sm">
        <div class="flex-row justify-between flex-wrap" style="gap:6px;">
          <span class="text-xs text-gold" style="font-weight:600;">首帧 Start ──→ 尾帧 End（可选）双定稿槽位</span>
          ${
            live.hasLockedFlfPair
              ? `<span class="ws-badge ws-badge-gold" style="font-size:10px;">✦ FLF 首尾帧就绪</span>`
              : `<span class="text-xxs text-muted">双帧均锁定后自动连线 FLF</span>`
          }
        </div>

        <div class="ng-flf-inspector-grid">
          <!-- 首帧槽位 -->
          <div class="ng-flf-inspector-slot ${live.status === "locked" ? "is-locked" : ""}">
            <div class="flex-row justify-between" style="gap:4px;">
              <span class="text-xxs text-gold" style="font-weight:600;">首帧 Start</span>
              ${
                v?.id && live.status !== "locked"
                  ? `<button type="button" class="ws-btn ws-btn-gold ws-btn-sm" data-ng-lock-var="${escHtml(v.id)}" data-frame-role="start" style="padding:1px 6px;font-size:10px;">★ 锁定首帧</button>`
                  : live.status === "locked"
                  ? `<span class="ws-badge ws-badge-ok" style="font-size:9.5px;padding:1px 5px;">★ 已锁</span>`
                  : `<span class="text-xxs text-muted">待生成</span>`
              }
            </div>
            ${
              live.thumbUrl
                ? `<div class="ng-flf-inspector-thumb"><img src="${escHtml(toThumbUrl(live.thumbUrl, 360))}" alt="首帧" /></div>`
                : `<div class="ng-flf-inspector-thumb ng-flf-slot-empty"><span class="text-xxs text-muted">尚无首帧</span></div>`
            }
            <div class="text-xxs text-muted">${v ? `v${v.version}` : "未生成"} · 候选 ${startVars.length}</div>
          </div>

          <div class="ng-flf-inspector-arrow">→</div>

          <!-- 尾帧槽位 -->
          <div class="ng-flf-inspector-slot ${live.endStatus === "locked" ? "is-locked" : ""}">
            <div class="flex-row justify-between" style="gap:4px;">
              <span class="text-xxs" style="color:#E7C37B;font-weight:600;">尾帧 End</span>
              ${
                endV?.id && live.endStatus !== "locked"
                  ? `<button type="button" class="ws-btn ws-btn-gold ws-btn-sm" data-ng-lock-var="${escHtml(endV.id)}" data-frame-role="end" style="padding:1px 6px;font-size:10px;">★ 锁定尾帧</button>`
                  : live.endStatus === "locked"
                  ? `<span class="ws-badge ws-badge-ok" style="font-size:9.5px;padding:1px 5px;">★ 已锁</span>`
                  : `<span class="text-xxs text-muted">可选</span>`
              }
            </div>
            ${
              live.endThumbUrl
                ? `<div class="ng-flf-inspector-thumb"><img src="${escHtml(toThumbUrl(live.endThumbUrl, 360))}" alt="尾帧" /></div>`
                : `<div class="ng-flf-inspector-thumb ng-flf-slot-empty"><span class="text-xxs text-muted">未配尾帧</span></div>`
            }
            <div class="text-xxs text-muted">${endV ? `v${endV.version}` : "未衍生"} · 候选 ${endVars.length}</div>
          </div>
        </div>

        <!-- 首帧历史候选 -->
        ${
          startVars.length > 0
            ? `<div class="stack-xs">
                <div class="text-xxs text-muted">首帧历史变体（${startVars.length}）</div>
                <div class="ng-takes-strip">
                  ${startVars
                    .map((sv) => {
                      const isCur = sv.id === (v?.id || node.ref_id);
                      return `
                        <button type="button"
                                class="ng-take-thumb ${isCur ? "is-active" : ""} ${sv.status === "locked" ? "is-locked" : ""}"
                                data-ng-switch-take="${escHtml(sv.id)}"
                                data-frame-role="start"
                                title="切换首帧至 v${sv.version}${sv.status === "locked" ? " (已定稿)" : ""}">
                          <img src="${escHtml(toThumbUrl(sv.r2_url, 180))}" alt="首帧 v${sv.version}" loading="lazy" />
                          <span class="ng-take-badge">首 v${sv.version}${sv.status === "locked" ? " ★" : ""}</span>
                        </button>`;
                    })
                    .join("")}
                </div>
              </div>`
            : ""
        }

        <!-- 尾帧历史候选 -->
        ${
          endVars.length > 0
            ? `<div class="stack-xs">
                <div class="text-xxs text-muted">尾帧历史变体（${endVars.length}）</div>
                <div class="ng-takes-strip">
                  ${endVars
                    .map((ev) => {
                      const isCur = ev.id === endV?.id;
                      return `
                        <button type="button"
                                class="ng-take-thumb ${isCur ? "is-active" : ""} ${ev.status === "locked" ? "is-locked" : ""}"
                                data-ng-switch-take="${escHtml(ev.id)}"
                                data-frame-role="end"
                                title="切换尾帧至 v${ev.version}${ev.status === "locked" ? " (已定稿)" : ""}">
                          <img src="${escHtml(toThumbUrl(ev.r2_url, 180))}" alt="尾帧 v${ev.version}" loading="lazy" />
                          <span class="ng-take-badge">尾 v${ev.version}${ev.status === "locked" ? " ★" : ""}</span>
                        </button>`;
                    })
                    .join("")}
                </div>
              </div>`
            : ""
        }
      </div>

      <!-- 基于本镜首帧一键衍生尾帧（Flux Kontext 锁脸/锁服装，仅改动作终点姿态） -->
      <div class="ws-panel-subtle stack-sm" style="border-color:rgba(222,186,118,0.34);">
        <div class="flex-row justify-between" style="gap:6px;">
          <span class="text-xs text-gold" style="font-weight:600;">✦ 基于本镜首帧一键衍生尾帧</span>
          <span class="ws-badge" style="font-size:10px;">fal:flux-kontext · $0.04</span>
        </div>
        <div class="text-xxs text-muted">
          自动锁定本镜首帧的模特面部、妆发、服装与 3200K 光影，仅改变动作终点姿态；生成并锁定尾帧后，视频节点自动切换为 <b>FLF 首尾帧衔接模式</b>。
        </div>
        <div class="flex-row flex-wrap" style="gap:4px;">
          <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-ng-endpose-preset="She has finished pressing her luminous satin red lips together, lowers her hand gracefully out of frame, and holds a calm composed gaze into the mirror.">抿唇定场收手</button>
          <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-ng-endpose-preset="She opens the heavy dark walnut vestibule door halfway and turns slightly to step out toward warm golden theater foyer chandelier bokeh.">推门步入金色散景</button>
          <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-ng-endpose-preset="Her fingers smoothly slide out the stepped mirror-gold inner lipstick cylinder from the slender ivory porcelain square outer case, revealing the sculpted satin true-red bullet.">抽出亮金内管露膏体</button>
        </div>
        <textarea id="ngDeriveEndPoseInput" class="ws-textarea" rows="2" placeholder="描述本镜动作终点姿态（例如：手从唇边收回，抬眼凝视镜中自己，嘴角保持克制高定神态）…">${escHtml(derivePoseVal)}</textarea>
        <button type="button" class="ws-btn ws-btn-gold ws-btn-sm" id="ngDeriveEndFrameBtn" ${!v?.id && !live.thumbUrl ? "disabled" : ""}>
          ✦ 基于首帧一键衍生尾帧（Flux Kontext）
        </button>
      </div>

      <!-- 4 语义输入槽位状态（人物 + SKU + 场景 + 妆造继承） -->
      <div class="ws-panel-subtle stack-sm">
        <div class="flex-row justify-between">
          <span class="text-xs text-gold" style="font-weight:600;">已接入资产母版参考端口</span>
          <span class="text-xxs text-muted">实传 ${agg.cappedRefs.length}/${maxRefs} 张</span>
        </div>
        ${agg.bySlot
          .map((slot) => {
            if (slot.items.length === 0) {
              return `<div class="flex-row justify-between text-xxs text-muted" style="padding:3px 2px;">
                <span>${escHtml(slot.label)}</span>
                <span style="opacity:0.65;">未连线（可拖线接入）</span>
              </div>`;
            }
            return slot.items
              .map(({ edge, sourceNode, urls }) => {
                const isPack = ["model_ref", "sku_ref", "scene_ref"].includes(sourceNode.node_type);
                return `
                  <div class="ng-resolved-slot">
                    ${
                      urls[0]
                        ? `<img src="${escHtml(toThumbUrl(urls[0], 140))}" class="ng-slot-thumb" alt="" />`
                        : `<div class="ng-slot-thumb ng-slot-thumb-empty">◈</div>`
                    }
                    <div style="flex:1;min-width:0;">
                      <div class="text-xxs text-gold" style="font-weight:600;">${escHtml(slot.label)}</div>
                      <div class="text-xs text-ivory" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(sourceNode.label)}</div>
                    </div>
                    ${
                      isPack
                        ? `<button type="button" class="ws-btn ws-btn-surface ws-btn-sm" data-ng-select-edge="${escHtml(edge.id)}" title="为本分镜精准勾选此资产母版图集的具体视角">选图(${urls.length})</button>`
                        : ""
                    }
                    <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-ng-remove-edge="${escHtml(edge.id)}" title="断开此参考连线">×</button>
                  </div>
                `;
              })
              .join("");
          })
          .join("")}

        ${
          agg.cappedRefs.length > 0
            ? `<div style="margin-top:4px;">
                <div class="text-xxs text-muted" style="margin-bottom:5px;">
                  本次生成将自动传入以下参考图${agg.truncatedCount > 0 ? `（按当前引擎上限 ${maxRefs} 张已自动截断超出 ${agg.truncatedCount} 张）` : ""}：
                </div>
                <div class="ng-agg-ref-strip">
                  ${agg.cappedRefs
                    .map(
                      (r) => `
                      <div class="ng-agg-ref-chip" title="${escHtml(r.slotLabel)} · ${escHtml(r.sourceLabel)}">
                        <img src="${escHtml(toThumbUrl(r.url, 140))}" alt="" />
                        <span class="ng-agg-ref-tag">${escHtml(r.slotLabel.slice(0, 3))}</span>
                      </div>`
                    )
                    .join("")}
                </div>
              </div>`
            : ""
        }
      </div>

      <!-- 直接在画布生成 / 重绘分镜首帧 -->
      <div class="ws-panel-subtle stack-sm">
        <div class="text-xs text-gold" style="font-weight:600;">按资产母版连线生成 / 重绘本镜首帧</div>
        <select id="ngMasterEngineSelect" class="ws-select" style="font-size:12px;">
          ${Object.entries(IMAGE_MODEL_CATALOG)
            .map(
              ([id, info]) =>
                `<option value="${escHtml(id)}" ${id === imgEngine ? "selected" : ""}>${escHtml(info.name)}</option>`
            )
            .join("")}
        </select>

        <div class="preset-bar">
          <select id="ngMasterPresetSelect" class="ws-select" style="flex:1;min-width:140px;padding:5px 8px;font-size:12px;">
            <option value="">+ 追加望舒分镜帧预设词…</option>
            ${imgPresets
              .map((p) => `<option value="${escHtml(p.prompt_text)}">[${escHtml(p.category)}] ${escHtml(p.title)}</option>`)
              .join("")}
          </select>
          <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="ngMasterAppendPresetBtn">+ 追加</button>
        </div>

        <textarea id="ngMasterPromptInput" class="ws-textarea" rows="3" placeholder="输入分镜首帧画面描述（自动注入 EU-03 无沟下巴与 SKU 物理比例约束）…">${escHtml(promptVal)}</textarea>

        <div class="flex-row justify-between flex-wrap" style="gap:6px;">
          <div class="flex-row" style="gap:6px;">
            <select id="ngMasterCountSelect" class="ws-select" style="width:auto;padding:5px 8px;font-size:12px;">
              <option value="1" ${imgCount === 1 ? "selected" : ""}>1 张</option>
              <option value="2" ${imgCount === 2 ? "selected" : ""}>2 张</option>
            </select>
            <input id="ngMasterSeedInput" type="number" class="ws-input mono" style="width:105px;padding:5px 8px;font-size:12px;" value="${cfg.seed != null && cfg.seed !== "" ? escHtml(cfg.seed) : ""}" placeholder="随机种子" />
          </div>
          <label class="flex-row text-xxs text-muted" style="cursor:pointer;">
            <input type="checkbox" id="ngMasterShootoutToggle" ${shootoutEnabled ? "checked" : ""} />
            <span>双模型盲测</span>
          </label>
        </div>

        <button type="button" class="ws-btn ws-btn-gold" id="ngSubmitMasterGenBtn">
          ✦ 按连线参考生成 / 重绘分镜首帧 ($${totalCost.toFixed(2)})
        </button>
      </div>

      ${
        v?.id
          ? `<button type="button" class="ws-btn ws-btn-surface ws-btn-sm" data-open-drawer="${escHtml(v.id)}">打开大图检视抽屉（版本对比 / 批注 / 定稿）</button>`
          : ""
      }
    </div>
  `;
}

function renderFcpInspectorHtml(node, gs, activeProj, projShots, projVars, projJobs) {
  const byId = new Map(gs.nodes.map((n) => [n.id, n]));
  const seqEdges = gs.edges
    .filter((e) => e.target_node_id === node.id && e.edge_type === "sequence_next")
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  const audioEdges = gs.edges
    .filter((e) => e.target_node_id === node.id && e.edge_type === "audio_track")
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));

  const totalSec = seqEdges.reduce((sum, e) => {
    const src = byId.get(e.source_node_id);
    const dur = Number(src?.config?.duration) || 5;
    return sum + dur;
  }, 0);

  return `
    <div class="stack-md">
      <div class="flex-row justify-between">
        <div>
          <div class="text-xxs text-muted">最终剪辑工程出口</div>
          <h4 style="font-size:15px;" class="text-gold">${escHtml(node.label)}</h4>
        </div>
        <span class="cost-pill">总轨约 ${totalSec}s</span>
      </div>

      <div class="ws-panel-subtle stack-sm">
        <div class="flex-row justify-between">
          <span class="text-xs text-gold" style="font-weight:600;">主轨视频序列（时间轴顺序 · ${seqEdges.length}）</span>
          <span class="text-xxs text-muted">按序入列</span>
        </div>
        ${
          seqEdges.length === 0
            ? `<div class="text-xxs text-muted">请从视频片段节点拖线至「FCP主轨入列」端口。</div>`
            : seqEdges
                .map((e, idx) => {
                  const src = byId.get(e.source_node_id);
                  if (!src) return "";
                  const info = resolveNodeLiveInfo(src, projShots, projVars, projJobs, gs, activeProj);
                  return `
                    <div class="ng-resolved-slot">
                      <span class="ws-badge ws-badge-crimson mono">#${idx + 1}</span>
                      <div style="flex:1;min-width:0;">
                        <div class="text-xs text-ivory" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(src.label)}</div>
                        <div class="text-xxs text-muted">${escHtml(info.status)} · ${Number(src.config?.duration) || 5}s</div>
                      </div>
                      <div class="flex-row" style="gap:3px;">
                        ${idx > 0 ? `<button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-ng-seq-move="${escHtml(e.id)}" data-dir="-1" title="前移">↑</button>` : ""}
                        ${idx < seqEdges.length - 1 ? `<button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-ng-seq-move="${escHtml(e.id)}" data-dir="1" title="后移">↓</button>` : ""}
                        <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-ng-remove-edge="${escHtml(e.id)}" title="移出主轨">×</button>
                      </div>
                    </div>`;
                })
                .join("")
        }
      </div>

      <div class="ws-panel-subtle stack-sm">
        <div class="flex-row justify-between">
          <span class="text-xs text-gold" style="font-weight:600;">音频轨挂载（${audioEdges.length}）</span>
          <span class="text-xxs text-muted">旁白 / Foley</span>
        </div>
        ${
          audioEdges.length === 0
            ? `<div class="text-xxs text-muted">暂无音轨接入，可将音频轨节点拖线至「音轨入列」。</div>`
            : audioEdges
                .map((e) => {
                  const src = byId.get(e.source_node_id);
                  if (!src) return "";
                  const info = resolveNodeLiveInfo(src, projShots, projVars, projJobs, gs, activeProj);
                  return `
                    <div class="ng-resolved-slot">
                      <span class="ws-badge ws-badge-warn">♪</span>
                      <div style="flex:1;min-width:0;">
                        <div class="text-xs text-ivory" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(src.label)}</div>
                        <div class="text-xxs text-muted">${escHtml(info.subtitle)}</div>
                      </div>
                      <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-ng-remove-edge="${escHtml(e.id)}" title="移除音轨">×</button>
                    </div>`;
                })
                .join("")
        }
      </div>

      <div class="stack-sm">
        <button type="button" class="ws-btn ws-btn-gold" id="ngExportFcpxmlBtn" data-open-fcp-export="1">导出 FCPXML</button>
        <button type="button" class="ws-btn ws-btn-crimson" id="ngExportFcpZipBtn" data-open-fcp-export="1">一键打包 FCP 离线 ZIP</button>
      </div>
    </div>
  `;
}

function renderRefInspectorHtml(node, live, gs, activeProj) {
  const downstream = gs.edges.filter((e) => e.source_node_id === node.id);
  const byId = new Map(gs.nodes.map((n) => [n.id, n]));
  const isEu03 = node.node_type === "model_ref" && node.ref_id === "EU-03";
  const isSku = node.node_type === "sku_ref";
  const isScene = node.node_type === "scene_ref";
  const portfolio = live.portfolio || getPortfolioForNode(node, gs, activeProj);
  const selectedUrls = live.selectedUrls || [];

  const typeSubtitle = isSku
    ? "SKU 多视角产品图集（官方白底 + 手持实拍）"
    : isScene
    ? "场景空间母版图集（R2 scenes/ × Notion DB 4）"
    : "签约数字模特多视角锁脸图集";

  return `
    <div class="stack-md">
      <div class="flex-row justify-between" style="gap:8px;">
        <div style="min-width:0;">
          <div class="text-xxs text-muted">${typeSubtitle}</div>
          <h4 style="font-size:15px;" class="text-gold">${escHtml(node.label)}</h4>
        </div>
        <span class="ws-badge ws-badge-gold">${portfolio.length} 视角</span>
      </div>

      <div class="stack-sm">
        <div class="flex-row justify-between flex-wrap" style="gap:6px;">
          <span class="text-xs text-ivory" style="font-weight:600;">默认输出子图（已选 ${selectedUrls.length} 张）</span>
          <div class="flex-row" style="gap:4px;">
            <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" id="ngRefPickFirstBtn">仅主图</button>
            <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" id="ngRefPickTop4Btn">前4张</button>
          </div>
        </div>
        <div class="text-xxs text-muted">点击多选本图集的默认参考子图；若要为某个分镜单独指定视角（如镜2选抽拉、镜3A选红膏体），点击对应连线即可覆盖。</div>
        ${renderPortfolioPickerGridHtml(portfolio, selectedUrls, "data-ng-node-pick-url")}
      </div>

      ${
        downstream.length > 0
          ? `<div class="ws-panel-subtle stack-sm">
              <div class="text-xs text-gold" style="font-weight:600;">已连入下游镜头（点击可为单镜精准选图）</div>
              ${downstream
                .map((ed) => {
                  const tgt = byId.get(ed.target_node_id);
                  const cnt = Array.isArray(ed.config?.selected_urls) && ed.config.selected_urls.length > 0
                    ? `专选 ${ed.config.selected_urls.length} 张`
                    : `沿用默认 ${selectedUrls.length} 张`;
                  return `
                    <div class="flex-row justify-between text-xs" style="padding:4px 0;border-bottom:1px dashed var(--ws-border);">
                      <span class="text-ivory">→ ${escHtml(tgt?.label || ed.target_node_id)}</span>
                      <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" data-ng-select-edge="${escHtml(ed.id)}">${cnt} · 选图</button>
                    </div>`;
                })
                .join("")}
            </div>`
          : `<div class="text-xs text-muted">尚未连入下游节点。可从右侧输出端口直接拖线至任意分镜母板的「${isSku ? "SKU参考" : isScene ? "场景参考" : "人物锚定"}」端口。</div>`
      }

      ${
        isEu03
          ? `<div class="ws-panel-subtle text-xs">
              <div class="text-gold" style="font-weight:600;margin-bottom:4px;">EU-03 Mila 硬性锁脸护栏</div>
              <div class="text-xxs text-ivory mono">${escHtml(EU03_CHIN_GUARDRAIL)}</div>
            </div>`
          : ""
      }

      ${
        isSku
          ? `<div class="ws-panel-subtle text-xs">
              <div class="text-gold" style="font-weight:600;margin-bottom:4px;">WS-LIP-001 物理尺寸锚点</div>
              <div class="text-xxs text-muted">20.5×20.5×68.5 mm 暖象牙瓷白 #F4EBDE 方管 + 12 mm 镜面亮金圆顶旋钮（总高 80.5 mm，3.93:1 细长比例）。</div>
            </div>`
          : ""
      }
    </div>
  `;
}

/**
 * 测量端口在 viewport 逻辑坐标系下的精确中心点
 */
function getPortCenterInViewport(hostEl, gs, nodeId, portName, portDir) {
  const vp = hostEl.querySelector("#ngViewport");
  const portBtn = hostEl.querySelector(
    `.graph-port[data-port-node="${CSS.escape(nodeId)}"][data-port-name="${CSS.escape(portName)}"][data-port-dir="${CSS.escape(portDir)}"]`
  );
  if (vp && portBtn) {
    const dot = portBtn.querySelector(".ng-port-dot") || portBtn;
    const vpRect = vp.getBoundingClientRect();
    const dotRect = dot.getBoundingClientRect();
    const z = gs.zoom || 1;
    return {
      x: (dotRect.left + dotRect.width / 2 - vpRect.left) / z,
      y: (dotRect.top + dotRect.height / 2 - vpRect.top) / z,
    };
  }
  const node = gs.nodes.find((n) => n.id === nodeId);
  if (!node) return { x: 0, y: 0 };
  return {
    x: portDir === "out" ? node.pos_x + NODE_WIDTH : node.pos_x,
    y: node.pos_y + 130,
  };
}

function buildBezierPath(x1, y1, x2, y2) {
  const dx = Math.max(54, Math.abs(x2 - x1) * 0.48);
  const cx1 = x1 + dx;
  const cy1 = y1;
  const cx2 = x2 - dx;
  const cy2 = y2;
  const d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${cx1.toFixed(1)} ${cy1.toFixed(1)}, ${cx2.toFixed(1)} ${cy2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
  // t = 0.5 贝塞尔中点坐标
  const mx = 0.125 * x1 + 0.375 * cx1 + 0.375 * cx2 + 0.125 * x2;
  const my = 0.125 * y1 + 0.375 * cy1 + 0.375 * cy2 + 0.125 * y2;
  return { d, mx, my };
}

function drawAllEdges(hostEl, gs) {
  const svg = hostEl.querySelector("#ngSvg");
  if (!svg) return;

  const byId = new Map(gs.nodes.map((n) => [n.id, n]));
  const parts = [];
  for (const edge of gs.edges) {
    const { sourcePort, targetPort } = edgeToPortNames(edge, byId);
    const p1 = getPortCenterInViewport(hostEl, gs, edge.source_node_id, sourcePort, "out");
    const p2 = getPortCenterInViewport(hostEl, gs, edge.target_node_id, targetPort, "in");
    const { d, mx, my } = buildBezierPath(p1.x, p1.y, p2.x, p2.y);
    const st = EDGE_STYLE_META[edge.edge_type] || EDGE_STYLE_META.anchor_derive;
    const isSelectedEdge = gs.selectedEdgeId === edge.id;
    const isSpotlightEdge = Boolean(
      state.spotlightTargetId &&
        (edge.id === state.spotlightTargetId ||
          edge.target_node_id === state.spotlightTargetId ||
          edge.source_node_id === state.spotlightTargetId)
    );
    const isHighlighted =
      isSelectedEdge ||
      isSpotlightEdge ||
      (gs.selectedNodeId &&
        (edge.source_node_id === gs.selectedNodeId || edge.target_node_id === gs.selectedNodeId));

    const customPickCount = Array.isArray(edge.config?.selected_urls)
      ? edge.config.selected_urls.filter(isRenderableRefUrl).length
      : 0;
    const pillLabel = customPickCount > 0 ? `${st.label}·${customPickCount}图` : st.label;
    const pillW = Math.max(76, pillLabel.length * 10 + 30);
    const halfW = pillW / 2;
    const delX = halfW - 12;
    const txtX = -8;

    const strokeW = isSpotlightEdge ? 3.8 : isSelectedEdge ? 3.6 : isHighlighted ? 3 : 2.2;
    const dashAttr = st.dash ? `stroke-dasharray="${st.dash}"` : "";

    parts.push(`
      <g class="graph-edge-group ${isHighlighted ? "is-active" : ""} ${isSelectedEdge ? "is-selected" : ""} ${isSpotlightEdge ? "is-spotlight" : ""}" data-edge-id="${escHtml(edge.id)}">
        <path d="${d}" fill="none" stroke="transparent" stroke-width="18" />
        <path d="${d}" fill="none" stroke="${st.color}" stroke-width="${strokeW}" ${dashAttr} stroke-linecap="round" opacity="${isHighlighted ? "1" : "0.86"}" />
        <circle cx="${p2.x.toFixed(1)}" cy="${p2.y.toFixed(1)}" r="${isSelectedEdge ? "4.6" : "3.6"}" fill="${st.color}" />
        <g class="graph-edge-mid" transform="translate(${mx.toFixed(1)}, ${my.toFixed(1)})">
          <rect x="${(-halfW).toFixed(1)}" y="-11" width="${pillW.toFixed(1)}" height="22" rx="11" fill="${isSelectedEdge ? "#261E16" : "#181411"}" stroke="${st.color}" stroke-width="${isSelectedEdge ? "1.6" : "1"}" opacity="0.96" />
          <text x="${txtX}" y="4" text-anchor="middle" fill="#F4EBDE" font-size="10" font-family="Inter, sans-serif">${escHtml(pillLabel)}</text>
          <g class="graph-edge-del-hit" data-edge-del="${escHtml(edge.id)}">
            <circle cx="${delX.toFixed(1)}" cy="0" r="9" fill="transparent" />
            <text x="${delX.toFixed(1)}" y="4" text-anchor="middle" fill="${st.color}" font-size="12" font-weight="700" font-family="Inter, sans-serif">×</text>
          </g>
        </g>
      </g>
    `);
  }

  parts.push(`<path id="ngTempWire" d="" fill="none" stroke="#DEBA76" stroke-width="2.5" stroke-dasharray="6 4" opacity="0.95" style="pointer-events:none;" />`);
  svg.innerHTML = parts.join("");
}

function fitGraphToView(hostEl, gs) {
  const stage = hostEl.querySelector("#ngStage");
  if (!stage || gs.nodes.length === 0) return;

  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const n of gs.nodes) {
    minX = Math.min(minX, n.pos_x);
    minY = Math.min(minY, n.pos_y);
    maxX = Math.max(maxX, n.pos_x + NODE_WIDTH);
    maxY = Math.max(maxY, n.pos_y + 220);
  }
  const pad = 44;
  const contentW = Math.max(200, maxX - minX);
  const contentH = Math.max(200, maxY - minY);
  const sw = stage.clientWidth || 960;
  const sh = stage.clientHeight || 640;
  const rawZ = Math.min((sw - pad * 2) / contentW, (sh - pad * 2) / contentH);
  // 最小缩放不低于 0.72，兼顾横向多镜总览与卡片可读性
  const z = Math.min(1.05, Math.max(0.72, rawZ));
  gs.zoom = +z.toFixed(2);

  if (contentW * gs.zoom <= sw - pad * 2) {
    gs.panX = Math.round((sw - contentW * gs.zoom) / 2 - minX * gs.zoom);
  } else {
    gs.panX = Math.round(pad - minX * gs.zoom);
  }

  if (contentH * gs.zoom <= sh - pad * 2) {
    gs.panY = Math.round((sh - contentH * gs.zoom) / 2 - minY * gs.zoom);
  } else {
    gs.panY = Math.round(pad - minY * gs.zoom);
  }
}

function getViewportCenterCoords(stage, gs, estHeight = 220) {
  const sw = stage?.clientWidth || 960;
  const sh = stage?.clientHeight || 640;
  const z = gs.zoom || 1;
  let cx = Math.round((sw / 2 - gs.panX) / z - NODE_WIDTH / 2);
  let cy = Math.round((sh / 2 - gs.panY) / z - estHeight / 2);
  let guard = 0;
  while (
    guard < 12 &&
    gs.nodes.some((n) => Math.abs(n.pos_x - cx) < 28 && Math.abs(n.pos_y - cy) < 28)
  ) {
    cx += 32;
    cy += 32;
    guard++;
  }
  return { x: cx, y: cy };
}

function bindGraphInteractions(hostEl, activeProj, projShots, projVars, projJobs, gs) {
  const stage = hostEl.querySelector("#ngStage");
  const viewport = hostEl.querySelector("#ngViewport");
  const rerender = () => renderVideoNodeGraph(hostEl, activeProj, projShots, projVars, projJobs);

  const applyViewportTransform = () => {
    if (viewport) {
      viewport.style.transform = `translate(${gs.panX}px, ${gs.panY}px) scale(${gs.zoom})`;
    }
    const zBtn = hostEl.querySelector("#ngZoomResetBtn");
    if (zBtn) zBtn.textContent = `${Math.round(gs.zoom * 100)}%`;
  };

  // ==================== 工具栏动作 ====================
  const createLiveFootageNode = async (jobObj, labelOverride = "") => {
    const existingLives = gs.nodes.filter((n) => n.node_type === "live_footage");
    const shotIdx = jobObj.shot_id
      ? projShots.findIndex((s) => s.id === jobObj.shot_id)
      : -1;
    const colX = shotIdx >= 0 ? 60 + shotIdx * 340 : 60 + existingLives.length * 340;
    const newId = `node_${activeProj.id}_live_${jobObj.id}`;
    const existing = gs.nodes.find((n) => n.id === newId || (jobObj.id && n.ref_id === jobObj.id));
    if (existing) {
      gs.selectedEdgeId = null;
      gs.selectedNodeId = existing.id;
      state.uiPrefs.graphInspectorOpen = true;
      rerender();
      return;
    }
    const newNode = {
      id: newId,
      project_id: activeProj.id,
      node_type: "live_footage",
      ref_id: jobObj.id,
      label: labelOverride || `实拍 · ${jobObj.shot_code || jobObj.prompt?.slice(0, 14) || "原片"}`,
      pos_x: colX,
      pos_y: 660,
      config: {
        shot_id: jobObj.shot_id || "",
        shot_code: jobObj.shot_code || "LIVE",
        engine: "live:camera",
        duration: Number(jobObj.actual_duration_sec || 5),
        trim_in_sec: Number(jobObj.trim_in_sec ?? 0),
        trim_out_sec: jobObj.trim_out_sec != null ? Number(jobObj.trim_out_sec) : Number(jobObj.actual_duration_sec || 5),
        output_r2_url: jobObj.output_r2_url || "",
        prompt: jobObj.prompt || labelOverride || "桌面实拍原片",
        status: "SUCCEEDED",
      },
    };
    gs.nodes.push(newNode);
    gs.selectedEdgeId = null;
    gs.selectedNodeId = newId;
    state.uiPrefs.graphInspectorOpen = true;
    gs.unsaved = true;
    rerender();
    await persistGraph(activeProj, gs, true, hostEl);
    rerender();
  };

  hostEl.querySelector("#ngAddLiveFootageBtn")?.addEventListener("click", () => {
    const existingLiveJobs = (state.jobs || []).filter(
      (j) => j.project_id === activeProj.id && (j.engine === "live:camera" || j.job_type === "live_footage")
    );
    document.getElementById("wsLiveFootageModal")?.remove();
    const modal = document.createElement("div");
    modal.id = "wsLiveFootageModal";
    modal.className = "drawer-backdrop";
    modal.style.zIndex = "85";
    modal.innerHTML = `
      <div class="modal-center stack-md" style="max-width:540px;">
        <div class="flex-row justify-between">
          <div>
            <div class="text-xxs text-gold">实拍混合管线 · live:camera → FCP / Aleph 2.0</div>
            <h3 style="font-size:16px;margin-top:2px;">添加桌面实拍原片（.mp4 / .mov）</h3>
          </div>
          <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" id="lfCloseBtn">✕</button>
        </div>

        <div class="ws-panel-subtle stack-sm">
          <div class="text-xs text-ivory" style="font-weight:600;">方式一：上传本地实拍视频直存 R2</div>
          <input type="file" id="lfFileInput" accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm" class="ws-input" style="padding:8px;" />
          <div class="ws-grid-2" style="gap:8px;">
            <div>
              <label class="ws-label">实拍片段标题</label>
              <input type="text" id="lfTitleInput" class="ws-input" placeholder="如：M-S2 真品抽拉桌面实拍" />
            </div>
            <div>
              <label class="ws-label">归属分镜（可选）</label>
              <select id="lfShotSelect" class="ws-select">
                <option value="">独立实拍插片</option>
                ${projShots
                  .map((s) => `<option value="${escHtml(s.id)}">${escHtml(s.code)} · ${escHtml(s.title.slice(0, 22))}</option>`)
                  .join("")}
              </select>
            </div>
          </div>
          <div class="flex-row justify-between" style="gap:8px;margin-top:4px;">
            <span class="text-xxs text-muted" id="lfUploadHint">支持手机/相机 .mp4 / .mov（最大 95MB），上传后自动支持 5 帧 QA、Smart Trim 与 Aleph 2.0 换景</span>
            <button type="button" class="ws-btn ws-btn-gold ws-btn-sm" id="lfUploadSubmitBtn">⬆ 上传并加入画布</button>
          </div>
        </div>

        ${
          existingLiveJobs.length > 0
            ? `<div class="ws-panel-subtle stack-sm">
                <div class="text-xs text-gold" style="font-weight:600;">方式二：从本项目已传实拍库快速加入（${existingLiveJobs.length}）</div>
                <div class="stack-sm" style="max-height:150px;overflow:auto;">
                  ${existingLiveJobs
                    .map(
                      (lj) => `
                      <div class="flex-row justify-between text-xs" style="padding:4px 0;border-bottom:1px dashed var(--ws-border);">
                        <span class="text-ivory">🎥 ${escHtml(lj.prompt || lj.id)} (${escHtml(lj.shot_code || "LIVE")})</span>
                        <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" data-lf-pick-job="${escHtml(lj.id)}">+ 加入画布</button>
                      </div>`
                    )
                    .join("")}
                </div>
              </div>`
            : ""
        }

        ${
          !state.cloudMode
            ? `<div class="flex-row justify-between text-xxs text-muted" style="border-top:1px solid var(--ws-border);padding-top:8px;">
                <span>当前为本地演示模式，也可一键创建演示实拍节点测试 Aleph 2.0 换景与 Smart Trim。</span>
                <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="lfCreateDemoBtn">+ 创建演示实拍节点</button>
              </div>`
            : ""
        }
      </div>
    `;
    document.body.appendChild(modal);

    const closeModal = () => modal.remove();
    modal.querySelector("#lfCloseBtn")?.addEventListener("click", closeModal);
    modal.addEventListener("click", (ev) => {
      if (ev.target === modal) closeModal();
    });

    modal.querySelectorAll("[data-lf-pick-job]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const jid = btn.dataset.lfPickJob;
        const jobObj = existingLiveJobs.find((x) => x.id === jid);
        if (!jobObj) return;
        closeModal();
        await createLiveFootageNode(jobObj);
        showToast("已将实拍素材加入画布，可直连 FCP 或接入 Aleph 2.0 换景", "success");
      });
    });

    modal.querySelector("#lfCreateDemoBtn")?.addEventListener("click", async () => {
      const shotId = modal.querySelector("#lfShotSelect")?.value || projShots[1]?.id || "";
      const shotObj = projShots.find((s) => s.id === shotId);
      const title = (modal.querySelector("#lfTitleInput")?.value || "").trim() || "M-S2 桌面真品抽拉实拍.mov";
      const demoJob = {
        id: genId("job_live"),
        project_id: activeProj.id,
        shot_id: shotId,
        shot_code: shotObj?.code || "M-S2",
        job_type: "live_footage",
        engine: "live:camera",
        prompt: title,
        status: "SUCCEEDED",
        qc_status: "ok",
        take_role: "candidate",
        output_r2_url: "https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/footage/WS-LIP-001/B02-B2_v3/demo_pullout.mp4",
        actual_duration_sec: 5.0,
        trim_in_sec: 0,
        trim_out_sec: 2.5,
        estimated_cost_usd: 0,
        manual_override: 1,
        created_by: state.user?.username || "chris",
        created_at: new Date().toISOString(),
      };
      state.jobs.push(demoJob);
      saveLocalDemoStore();
      closeModal();
      await createLiveFootageNode(demoJob, `实拍 · ${title}`);
      showToast("已创建演示实拍原片节点，可直接体验 5 帧 QA、Smart Trim 与 Aleph 2.0 换景", "success");
    });

    modal.querySelector("#lfUploadSubmitBtn")?.addEventListener("click", async () => {
      const fileInput = modal.querySelector("#lfFileInput");
      const file = fileInput?.files?.[0];
      if (!file) return showToast("请先选择一条 .mp4 / .mov 实拍视频文件", "error");

      const shotId = modal.querySelector("#lfShotSelect")?.value || "";
      const shotObj = projShots.find((s) => s.id === shotId);
      const title = (modal.querySelector("#lfTitleInput")?.value || "").trim() || file.name.replace(/\.[^.]+$/, "");
      const submitBtn = modal.querySelector("#lfUploadSubmitBtn");
      const hintEl = modal.querySelector("#lfUploadHint");

      // 本地探测视频真实时长
      let detectedDur = 5.0;
      const localObjUrl = URL.createObjectURL(file);
      try {
        detectedDur = await new Promise((resolve) => {
          const v = document.createElement("video");
          v.preload = "metadata";
          const t = setTimeout(() => resolve(5.0), 3000);
          v.onloadedmetadata = () => {
            clearTimeout(t);
            resolve(Number.isFinite(v.duration) && v.duration > 0.2 ? +v.duration.toFixed(2) : 5.0);
          };
          v.onerror = () => {
            clearTimeout(t);
            resolve(5.0);
          };
          v.src = localObjUrl;
        });
      } catch {}

      if (!state.cloudMode) {
        const localJob = {
          id: genId("job_live"),
          project_id: activeProj.id,
          shot_id: shotId,
          shot_code: shotObj?.code || "LIVE",
          job_type: "live_footage",
          engine: "live:camera",
          prompt: title,
          status: "SUCCEEDED",
          qc_status: "ok",
          take_role: "candidate",
          output_r2_url: localObjUrl,
          actual_duration_sec: detectedDur,
          trim_in_sec: 0,
          trim_out_sec: detectedDur,
          estimated_cost_usd: 0,
          manual_override: 1,
          created_by: state.user?.username || "chris",
          created_at: new Date().toISOString(),
        };
        state.jobs.push(localJob);
        closeModal();
        await createLiveFootageNode(localJob, `实拍 · ${title}`);
        showToast(`已在本地演示模式载入实拍原片「${title}」（${detectedDur}s）`, "success");
        return;
      }

      URL.revokeObjectURL(localObjUrl);
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = "正在上传至 R2…";
      }
      if (hintEl) hintEl.textContent = `正在上传 ${(file.size / 1024 / 1024).toFixed(2)} MB 实拍原片至望舒 R2 存储桶…`;

      try {
        const formData = new FormData();
        formData.append("file", file);
        formData.append("project_id", activeProj.id);
        formData.append("sku_id", activeProj.sku_id || "WS-LIP-001");
        if (shotId) formData.append("shot_id", shotId);
        formData.append("title", title);
        formData.append("duration_sec", String(detectedDur));

        const headers = {};
        if (state.token) headers["Authorization"] = `Bearer ${state.token}`;
        const resp = await fetch("/api/footage/upload", {
          method: "POST",
          headers,
          body: formData,
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || data.ok === false) {
          throw new Error(data.error || `上传失败 (${resp.status})`);
        }
        const createdJob = data.job || {
          id: data.job_id,
          project_id: activeProj.id,
          shot_id: shotId,
          shot_code: shotObj?.code || "LIVE",
          job_type: "live_footage",
          engine: "live:camera",
          prompt: title,
          status: "SUCCEEDED",
          qc_status: "ok",
          output_r2_url: data.r2_url,
          actual_duration_sec: detectedDur,
          trim_in_sec: 0,
          trim_out_sec: detectedDur,
        };
        state.jobs.push(createdJob);
        closeModal();
        await createLiveFootageNode(createdJob, `实拍 · ${title}`);
        showToast(`实拍原片「${title}」已归档 R2 并加入画布`, "success");
      } catch (err) {
        showToast(err.message || "实拍视频上传失败", "error");
        if (submitBtn && submitBtn.isConnected) {
          submitBtn.disabled = false;
          submitBtn.textContent = "⬆ 上传并加入画布";
        }
      }
    });
  });

  hostEl.querySelector("#ngAddSceneBtn")?.addEventListener("click", async () => {
    const existingScene = gs.nodes.find((n) => n.node_type === "scene_ref");
    if (existingScene) {
      gs.selectedEdgeId = null;
      gs.selectedNodeId = existingScene.id;
      state.uiPrefs.graphInspectorOpen = true;
      rerender();
      showToast("已定位至画布上的场景母版图集节点，可直接多选场景视角或拖线连入分镜", "info");
      return;
    }

    const tempScene = { node_type: "scene_ref", ref_id: "SCN-01", config: {} };
    const scenePack = getPortfolioForNode(tempScene, gs, activeProj);
    const track1Count = gs.nodes.filter((n) => ["model_ref", "sku_ref", "scene_ref"].includes(n.node_type)).length;
    const newId = `node_${activeProj.id}_scene_SCN01`;
    const newNode = {
      id: newId,
      project_id: activeProj.id,
      node_type: "scene_ref",
      ref_id: scenePack[0]?.scene_code || "SCN-01",
      label: `场景母版 · ${scenePack[0]?.scene_code || "SCN-01"}`,
      pos_x: 60 + Math.max(2, track1Count) * 340,
      pos_y: 40,
      config: {
        scene_code: scenePack[0]?.scene_code || "SCN-01",
        thumb_url: scenePack[0]?.url || "",
        portfolio: scenePack,
        selected_urls: scenePack[0]?.url ? [scenePack[0].url] : [],
      },
    };
    gs.nodes.push(newNode);
    gs.selectedEdgeId = null;
    gs.selectedNodeId = newId;
    state.uiPrefs.graphInspectorOpen = true;
    gs.unsaved = true;
    rerender();
    await persistGraph(activeProj, gs, true, hostEl);
    rerender();
    showToast(`已新增场景母版图集节点（含 ${scenePack.length} 张归档场景）`, "success");
  });

  hostEl.querySelector("#ngAddVideoBtn")?.addEventListener("click", async () => {
    const existingVids = gs.nodes.filter((n) => n.node_type === "video_clip");
    const newId = genId(`node_${activeProj.id}_vid`);
    const pos = getViewportCenterCoords(stage, gs, 240);
    const newNode = {
      id: newId,
      project_id: activeProj.id,
      node_type: "video_clip",
      ref_id: "",
      label: `视频衔接节点 #${existingVids.length + 1}`,
      pos_x: pos.x,
      pos_y: pos.y,
      config: {
        shot_id: projShots[0]?.id || "",
        engine: "runway:gen4.5",
        duration: 5,
        prompt: "",
        seed: null,
        status: "DRAFT",
        job_ids: [],
      },
    };
    gs.nodes.push(newNode);
    gs.selectedEdgeId = null;
    gs.selectedNodeId = newId;
    state.uiPrefs.graphInspectorOpen = true;
    gs.unsaved = true;
    rerender();
    await persistGraph(activeProj, gs, true, hostEl);
    rerender();
    showToast("已在当前视口中心新增视频节点，请从母板或视频端口拖线接入", "success");
  });

  hostEl.querySelector("#ngAddAudioBtn")?.addEventListener("click", async () => {
    const existingAud = gs.nodes.filter((n) => n.node_type === "audio_clip");
    const newId = genId(`node_${activeProj.id}_aud`);
    const pos = getViewportCenterCoords(stage, gs, 180);
    const newNode = {
      id: newId,
      project_id: activeProj.id,
      node_type: "audio_clip",
      ref_id: "",
      label: `音频轨节点 #${existingAud.length + 1}`,
      pos_x: pos.x,
      pos_y: pos.y,
      config: {
        engine: "elevenlabs:tts",
        prompt: "",
        duration: 4,
        status: "DRAFT",
        job_ids: [],
      },
    };
    gs.nodes.push(newNode);
    gs.selectedEdgeId = null;
    gs.selectedNodeId = newId;
    state.uiPrefs.graphInspectorOpen = true;
    gs.unsaved = true;
    rerender();
    await persistGraph(activeProj, gs, true, hostEl);
    rerender();
    showToast("已在当前视口中心新增音频轨节点（支持俄语旁白 / Foley 拟音）", "success");
  });

  hostEl.querySelector("#ngAutoLayoutBtn")?.addEventListener("click", async () => {
    computeAutoLayout(gs, projShots, activeProj.id);
    fitGraphToView(hostEl, gs);
    gs.unsaved = true;
    rerender();
    await persistGraph(activeProj, gs, false, hostEl);
    rerender();
    showToast("已按横向三轨分镜时间轴重新排版", "success");
  });

  hostEl.querySelector("#ngSaveGraphBtn")?.addEventListener("click", async () => {
    await persistGraph(activeProj, gs, false, hostEl);
    rerender();
  });

  hostEl.querySelector("#ngSaveStatusPill")?.addEventListener("click", async () => {
    if (state.uiPrefs.graphSaveStatus === "error" || gs.unsaved) {
      await persistGraph(activeProj, gs, false, hostEl);
      rerender();
    }
  });

  hostEl.querySelector("#ngZoomOutBtn")?.addEventListener("click", () => {
    gs.zoom = Math.max(0.5, +(gs.zoom - 0.12).toFixed(2));
    applyViewportTransform();
  });
  hostEl.querySelector("#ngZoomInBtn")?.addEventListener("click", () => {
    gs.zoom = Math.min(1.85, +(gs.zoom + 0.12).toFixed(2));
    applyViewportTransform();
  });
  hostEl.querySelector("#ngZoomResetBtn")?.addEventListener("click", () => {
    gs.zoom = 1;
    applyViewportTransform();
  });
  hostEl.querySelector("#ngFitViewBtn")?.addEventListener("click", () => {
    fitGraphToView(hostEl, gs);
    applyViewportTransform();
  });

  // ==================== 滚轮缩放 ====================
  stage?.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const rect = stage.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;
      const oldZoom = gs.zoom;
      const delta = e.deltaY < 0 ? 1.08 : 0.92;
      const newZoom = Math.min(1.85, Math.max(0.5, +(oldZoom * delta).toFixed(3)));
      gs.panX = mouseX - ((mouseX - gs.panX) / oldZoom) * newZoom;
      gs.panY = mouseY - ((mouseY - gs.panY) / oldZoom) * newZoom;
      gs.zoom = newZoom;
      applyViewportTransform();
    },
    { passive: false }
  );

  // ==================== 空白画布拖拽平移 ====================
  stage?.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    if (e.target.closest(".graph-node") || e.target.closest(".graph-edge-group")) return;

    stage.classList.add("is-panning");
    const startX = e.clientX;
    const startY = e.clientY;
    const origPanX = gs.panX;
    const origPanY = gs.panY;
    let moved = false;

    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
      gs.panX = origPanX + dx;
      gs.panY = origPanY + dy;
      applyViewportTransform();
    };
    const onUp = () => {
      stage.classList.remove("is-panning");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (!moved && (gs.selectedNodeId !== null || gs.selectedEdgeId !== null || state.uiPrefs.graphInspectorOpen)) {
        gs.selectedNodeId = null;
        gs.selectedEdgeId = null;
        state.uiPrefs.graphInspectorOpen = false;
        rerender();
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  });

  // ==================== 节点选中 & 标题栏拖拽重定位 ====================
  hostEl.querySelectorAll(".graph-node").forEach((nodeEl) => {
    const nodeId = nodeEl.dataset.nodeId;
    nodeEl.addEventListener("pointerdown", (e) => {
      if (e.target.closest(".graph-port")) return;
      if (gs.selectedNodeId !== nodeId || gs.selectedEdgeId !== null || !state.uiPrefs.graphInspectorOpen) {
        gs.selectedEdgeId = null;
        gs.selectedNodeId = nodeId;
        state.uiPrefs.graphInspectorOpen = true;
        // 若只是点击非标题栏立即刷新右侧面板；若拖拽标题栏则松手后刷新
        if (!e.target.closest("[data-drag-handle]")) {
          rerender();
          return;
        }
      }
    });
  });

  hostEl.querySelectorAll("[data-drag-handle]").forEach((handle) => {
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const nodeId = handle.dataset.dragHandle;
      const node = gs.nodes.find((n) => n.id === nodeId);
      const nodeEl = hostEl.querySelector(`.graph-node[data-node-id="${CSS.escape(nodeId)}"]`);
      if (!node || !nodeEl) return;

      gs.draggingNodeId = node.id;
      const startX = e.clientX;
      const startY = e.clientY;
      const origX = node.pos_x;
      const origY = node.pos_y;
      let moved = false;

      const onMove = (ev) => {
        const dx = (ev.clientX - startX) / (gs.zoom || 1);
        const dy = (ev.clientY - startY) / (gs.zoom || 1);
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
          moved = true;
          gs.dirtyNodeIds.add(node.id);
          gs.unsaved = true;
        }
        node.pos_x = Math.round(origX + dx);
        node.pos_y = Math.round(origY + dy);
        nodeEl.style.left = `${node.pos_x}px`;
        nodeEl.style.top = `${node.pos_y}px`;
        drawAllEdges(hostEl, gs);
      };

      const onUp = async () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        gs.draggingNodeId = null;
        gs.selectedEdgeId = null;
        gs.selectedNodeId = nodeId;
        state.uiPrefs.graphInspectorOpen = true;
        if (moved) {
          gs.dirtyNodeIds.add(node.id);
          gs.unsaved = true;
        }
        rerender();
        if (moved && state.cloudMode) {
          await persistGraph(activeProj, gs, true, hostEl);
          rerender();
        }
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });
  });

  // ==================== 端口拖线连结（支持输出→输入或输入→输出） ====================
  hostEl.querySelectorAll(".graph-port").forEach((portBtn) => {
    portBtn.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();

      const fromNodeId = portBtn.dataset.portNode;
      const fromPortName = portBtn.dataset.portName;
      const fromDir = portBtn.dataset.portDir; // 'out' | 'in'
      const fromNode = gs.nodes.find((n) => n.id === fromNodeId);
      if (!fromNode) return;

      gs.connectingFrom = { nodeId: fromNodeId, portName: fromPortName, portDir: fromDir };
      const startPt = getPortCenterInViewport(hostEl, gs, fromNodeId, fromPortName, fromDir);
      const tempWire = hostEl.querySelector("#ngTempWire");

      // 高亮兼容目标端口
      hostEl.querySelectorAll(".graph-port").forEach((cand) => {
        if (cand.dataset.portDir === fromDir || cand.dataset.portNode === fromNodeId) return;
        const candNode = gs.nodes.find((n) => n.id === cand.dataset.portNode);
        const edgeType =
          fromDir === "out"
            ? resolveSemanticEdgeType(fromNode, fromPortName, candNode, cand.dataset.portName)
            : resolveSemanticEdgeType(candNode, cand.dataset.portName, fromNode, fromPortName);
        if (edgeType) cand.classList.add("is-compatible");
      });

      const onMove = (ev) => {
        if (!tempWire || !viewport) return;
        const vpRect = viewport.getBoundingClientRect();
        const z = gs.zoom || 1;
        const curX = (ev.clientX - vpRect.left) / z;
        const curY = (ev.clientY - vpRect.top) / z;
        const { d } =
          fromDir === "out"
            ? buildBezierPath(startPt.x, startPt.y, curX, curY)
            : buildBezierPath(curX, curY, startPt.x, startPt.y);
        tempWire.setAttribute("d", d);
      };

      const onUp = async (ev) => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        gs.connectingFrom = null;
        if (tempWire) tempWire.setAttribute("d", "");
        hostEl.querySelectorAll(".graph-port.is-compatible").forEach((el) => el.classList.remove("is-compatible"));

        const hitEl = document.elementFromPoint(ev.clientX, ev.clientY)?.closest(".graph-port");
        if (!hitEl) return;
        const toNodeId = hitEl.dataset.portNode;
        const toPortName = hitEl.dataset.portName;
        const toDir = hitEl.dataset.portDir;
        if (toDir === fromDir || toNodeId === fromNodeId) return;

        const srcNode = fromDir === "out" ? fromNode : gs.nodes.find((n) => n.id === toNodeId);
        const srcPort = fromDir === "out" ? fromPortName : toPortName;
        const tgtNode = fromDir === "out" ? gs.nodes.find((n) => n.id === toNodeId) : fromNode;
        const tgtPort = fromDir === "out" ? toPortName : fromPortName;

        const edgeType = resolveSemanticEdgeType(srcNode, srcPort, tgtNode, tgtPort);
        if (!edgeType) {
          showToast("该端口组合无对应语义，请按高亮兼容端口拖线连接", "error");
          return;
        }

        // 单槽位端口覆盖已有同类型入线（首帧/尾帧/续写源/人物锚定/上一镜连贯）
        if (["first_frame", "last_frame", "extend_from", "model_anchor", "shot_continuity"].includes(edgeType)) {
          gs.edges = gs.edges.filter(
            (ed) => !(ed.target_node_id === tgtNode.id && ed.edge_type === edgeType)
          );
        }

        // 防重复
        const dup = gs.edges.some(
          (ed) =>
            ed.source_node_id === srcNode.id &&
            ed.target_node_id === tgtNode.id &&
            ed.edge_type === edgeType
        );
        if (dup) {
          showToast("该语义连线已存在", "info");
          return;
        }

        const sameTypeCount = gs.edges.filter(
          (ed) => ed.target_node_id === tgtNode.id && ed.edge_type === edgeType
        ).length;

        const edgeCfg = {};
        if (srcPort === "end_out") edgeCfg.source_port = "end_out";

        gs.edges.push({
          id: genId(`edge_${activeProj.id}`),
          project_id: activeProj.id,
          source_node_id: srcNode.id,
          target_node_id: tgtNode.id,
          edge_type: edgeType,
          sort_order: sameTypeCount + 1,
          config: edgeCfg,
        });

        // 选中目标节点并展开检视台，立即展示自动推断结果
        gs.selectedEdgeId = null;
        gs.selectedNodeId = tgtNode.id;
        state.uiPrefs.graphInspectorOpen = true;
        gs.unsaved = true;
        rerender();
        await persistGraph(activeProj, gs, true, hostEl);
        rerender();
        showToast(`已建立语义连线：${EDGE_STYLE_META[edgeType]?.label || edgeType}`, "success");
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });
  });

  // ==================== 连线交互：点击 × 断开；点击连线本体选中以勾选本镜子图 ====================
  hostEl.querySelector("#ngSvg")?.addEventListener("click", async (e) => {
    const delHit = e.target.closest("[data-edge-del]");
    if (delHit) {
      e.stopPropagation();
      const edgeId = delHit.dataset.edgeDel;
      const target = gs.edges.find((ed) => ed.id === edgeId);
      if (!target) return;
      gs.edges = gs.edges.filter((ed) => ed.id !== edgeId);
      if (gs.selectedEdgeId === edgeId) {
        gs.selectedEdgeId = null;
      }
      gs.unsaved = true;
      rerender();
      await persistGraph(activeProj, gs, true, hostEl);
      rerender();
      showToast(`已断开连线：${EDGE_STYLE_META[target.edge_type]?.label || target.edge_type}`, "info");
      return;
    }

    const g = e.target.closest(".graph-edge-group");
    if (!g) return;
    const edgeId = g.dataset.edgeId;
    if (!gs.edges.some((ed) => ed.id === edgeId)) return;
    gs.selectedEdgeId = edgeId;
    gs.selectedNodeId = null;
    state.uiPrefs.graphInspectorOpen = true;
    rerender();
  });

  // ==================== 右侧属性与直连生成面板事件 ====================
  bindInspectorEvents(hostEl, activeProj, projShots, projVars, projJobs, gs, rerender);
}

function bindInspectorEvents(hostEl, activeProj, projShots, projVars, projJobs, gs, rerender) {
  // 关闭检视器按钮（无论是否选中节点/连线均响应）
  hostEl.querySelector("#ngCloseInspectorBtn")?.addEventListener("click", () => {
    state.uiPrefs.graphInspectorOpen = false;
    gs.selectedNodeId = null;
    gs.selectedEdgeId = null;
    rerender();
  });

  // 通用：跳转选中指定连线（用于单镜精准选图）
  hostEl.querySelectorAll("[data-ng-select-edge]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const eid = btn.dataset.ngSelectEdge;
      if (!gs.edges.some((e) => e.id === eid)) return;
      gs.selectedEdgeId = eid;
      gs.selectedNodeId = null;
      state.uiPrefs.graphInspectorOpen = true;
      rerender();
    });
  });

  // 通用：跳转聚焦指定节点
  hostEl.querySelectorAll("[data-ng-focus-node]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nid = btn.dataset.ngFocusNode;
      if (!gs.nodes.some((n) => n.id === nid)) return;
      gs.selectedNodeId = nid;
      gs.selectedEdgeId = null;
      state.uiPrefs.graphInspectorOpen = true;
      rerender();
    });
  });

  // 通用：从检视器断开指定连线
  hostEl.querySelectorAll("[data-ng-remove-edge]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const eid = btn.dataset.ngRemoveEdge;
      const removed = gs.edges.find((e) => e.id === eid);
      gs.edges = gs.edges.filter((e) => e.id !== eid);
      if (gs.selectedEdgeId === eid) {
        gs.selectedEdgeId = null;
        if (removed?.target_node_id) gs.selectedNodeId = removed.target_node_id;
      }
      gs.unsaved = true;
      rerender();
      await persistGraph(activeProj, gs, true, hostEl);
      rerender();
      showToast("已断开输入连线", "info");
    });
  });

  // ==================== 连线级子图精准选择器事件 ====================
  if (gs.selectedEdgeId) {
    const edge = gs.edges.find((e) => e.id === gs.selectedEdgeId);
    if (!edge) return;
    if (!edge.config) edge.config = {};
    const srcNode = gs.nodes.find((n) => n.id === edge.source_node_id);
    const portfolio = srcNode ? getPortfolioForNode(srcNode, gs, activeProj) : [];

    const saveEdgeSelection = async (nextUrls, toastMsg) => {
      edge.config = { ...(edge.config || {}), selected_urls: nextUrls };
      gs.unsaved = true;
      rerender();
      await persistGraph(activeProj, gs, true, hostEl);
      rerender();
      if (toastMsg) showToast(toastMsg, "success");
    };

    hostEl.querySelectorAll("[data-ng-edge-pick-url]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const url = btn.dataset.ngEdgePickUrl;
        if (!url) return;
        const current = resolveEdgeSelectedUrls(edge, srcNode, gs, activeProj, projShots, projVars, projJobs);
        const set = new Set(current);
        if (set.has(url)) {
          if (set.size <= 1) {
            return showToast("该参考连线至少保留 1 张子图，或直接点击「断开连线 ×」", "info");
          }
          set.delete(url);
        } else {
          set.add(url);
        }
        await saveEdgeSelection([...set], `已为本镜连线勾选 ${set.size} 张参考子图`);
      });
    });

    hostEl.querySelector("#ngEdgePickFirstBtn")?.addEventListener("click", async () => {
      if (!portfolio[0]?.url) return;
      await saveEdgeSelection([portfolio[0].url], "已切换为仅传入本图集主图");
    });

    hostEl.querySelector("#ngEdgePickTop4Btn")?.addEventListener("click", async () => {
      const top4 = portfolio.slice(0, 4).map((p) => p.url).filter(Boolean);
      if (top4.length === 0) return;
      await saveEdgeSelection(top4, `已为本镜连线多选前 ${top4.length} 张参考视角`);
    });

    hostEl.querySelector("#ngEdgeResetDefaultBtn")?.addEventListener("click", async () => {
      await saveEdgeSelection([], "已恢复沿用源图集节点的默认子图");
    });

    return;
  }

  const node = gs.nodes.find((n) => n.id === gs.selectedNodeId);
  if (!node) return;
  if (!node.config) node.config = {};

  // 通用：删除草稿节点
  hostEl.querySelector("#ngDeleteNodeBtn")?.addEventListener("click", async () => {
    gs.nodes = gs.nodes.filter((n) => n.id !== node.id);
    gs.edges = gs.edges.filter((e) => e.source_node_id !== node.id && e.target_node_id !== node.id);
    gs.selectedNodeId = null;
    state.uiPrefs.graphInspectorOpen = false;
    gs.unsaved = true;
    rerender();
    await persistGraph(activeProj, gs, true, hostEl);
    rerender();
    showToast("已移除该草稿节点", "info");
  });

  // -------------------- 0. 多视角图集参考节点事件（模特 / SKU / 场景） --------------------
  if (["model_ref", "sku_ref", "scene_ref"].includes(node.node_type)) {
    const portfolio = getPortfolioForNode(node, gs, activeProj);
    const saveNodeSelection = async (nextUrls, toastMsg) => {
      node.config = {
        ...(node.config || {}),
        selected_urls: nextUrls,
        thumb_url: nextUrls[0] || node.config.thumb_url || "",
      };
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
      rerender();
      await persistGraph(activeProj, gs, true, hostEl);
      rerender();
      if (toastMsg) showToast(toastMsg, "success");
    };

    hostEl.querySelectorAll("[data-ng-node-pick-url]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const url = btn.dataset.ngNodePickUrl;
        if (!url) return;
        const current = Array.isArray(node.config.selected_urls) && node.config.selected_urls.length > 0
          ? node.config.selected_urls.filter(isRenderableRefUrl)
          : portfolio[0]?.url
          ? [portfolio[0].url]
          : [];
        const set = new Set(current);
        if (set.has(url)) {
          if (set.size <= 1) {
            return showToast("图集节点至少需保留 1 张默认主参考图", "info");
          }
          set.delete(url);
        } else {
          set.add(url);
        }
        await saveNodeSelection([...set], `已更新默认参考子图（共 ${set.size} 张）`);
      });
    });

    hostEl.querySelector("#ngRefPickFirstBtn")?.addEventListener("click", async () => {
      if (!portfolio[0]?.url) return;
      await saveNodeSelection([portfolio[0].url], "已重置为仅输出主图");
    });

    hostEl.querySelector("#ngRefPickTop4Btn")?.addEventListener("click", async () => {
      const top4 = portfolio.slice(0, 4).map((p) => p.url).filter(Boolean);
      if (top4.length === 0) return;
      await saveNodeSelection(top4, `已多选前 ${top4.length} 张视角作为默认输出`);
    });
  }

  // -------------------- 0B. 实拍原片节点事件 (live_footage) --------------------
  if (node.node_type === "live_footage") {
    const liveInfo = resolveNodeLiveInfo(node, projShots, projVars, projJobs, gs, activeProj);
    const qaRoot = hostEl.querySelector("#ngInspector [data-qa-trim-root]");
    if (qaRoot && liveInfo.entity) {
      mountVideoQaAndTrim(qaRoot, {
        job: liveInfo.entity,
        videoEl: hostEl.querySelector("#ngLiveFootageVideoEl"),
        autoExtract: true,
        onSaved: async ({ trimIn, trimOut }) => {
          node.config.trim_in_sec = trimIn;
          node.config.trim_out_sec = trimOut;
          gs.dirtyNodeIds.add(node.id);
          gs.unsaved = true;
          await persistGraph(activeProj, gs, true, hostEl);
          rerender();
        },
      });
    }

    hostEl.querySelector("#ngLiveShotSelect")?.addEventListener("change", async (e) => {
      const sid = e.target.value;
      const sh = projShots.find((s) => s.id === sid);
      node.config.shot_id = sid;
      node.config.shot_code = sh?.code || "LIVE";
      if (liveInfo.entity) {
        liveInfo.entity.shot_id = sid;
        liveInfo.entity.shot_code = sh?.code || "LIVE";
      }
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
      await persistGraph(activeProj, gs, true, hostEl);
      rerender();
    });

    hostEl.querySelector("#ngLiveToFcpBtn")?.addEventListener("click", async () => {
      const fcpNode = gs.nodes.find((n) => n.node_type === "fcp_output");
      if (!fcpNode) return showToast("当前画布缺少 FCP 导出节点", "error");
      const exists = gs.edges.some(
        (e) => e.source_node_id === node.id && e.target_node_id === fcpNode.id && e.edge_type === "sequence_next"
      );
      if (exists) return showToast("该实拍原片已连入 FCP 主轨", "info");
      const seqCount = gs.edges.filter((e) => e.target_node_id === fcpNode.id && e.edge_type === "sequence_next").length;
      gs.edges.push({
        id: genId(`edge_${activeProj.id}`),
        project_id: activeProj.id,
        source_node_id: node.id,
        target_node_id: fcpNode.id,
        edge_type: "sequence_next",
        sort_order: seqCount + 1,
        config: {},
      });
      gs.unsaved = true;
      rerender();
      await persistGraph(activeProj, gs, true, hostEl);
      rerender();
      showToast("已将实拍原片直连入 FCP 主轨，导出时将严格按 Smart Trim 区间裁切", "success");
    });

    hostEl.querySelector("#ngLiveToAlephBtn")?.addEventListener("click", async () => {
      const alephId = genId(`node_${activeProj.id}_aleph`);
      const sceneNode = gs.nodes.find((n) => n.node_type === "scene_ref");
      const alephNode = {
        id: alephId,
        project_id: activeProj.id,
        node_type: "video_clip",
        ref_id: "",
        label: `Aleph 2.0 实拍换景 · ${node.config?.shot_code || "LIVE"}`,
        pos_x: Math.round(node.pos_x + 320),
        pos_y: Math.round(node.pos_y),
        config: {
          shot_id: node.config?.shot_id || projShots[0]?.id || "",
          engine: "runway:aleph2",
          duration: 5,
          prompt:
            "Keep the exact real WangShu WS-LIP-001 lipstick geometry, porcelain square tube proportions, gold finial reflections, and natural hand motion 100% locked. Replace only the background environment with the honed warm travertine theater vestibule and 3200K golden wall-sconce cinematic lighting.",
          seed: null,
          status: "DRAFT",
          job_ids: [],
        },
      };
      gs.nodes.push(alephNode);
      gs.edges.push({
        id: genId(`edge_${activeProj.id}`),
        project_id: activeProj.id,
        source_node_id: node.id,
        target_node_id: alephId,
        edge_type: "extend_from",
        sort_order: 1,
        config: {},
      });
      if (sceneNode) {
        gs.edges.push({
          id: genId(`edge_${activeProj.id}`),
          project_id: activeProj.id,
          source_node_id: sceneNode.id,
          target_node_id: alephId,
          edge_type: "scene_ref",
          sort_order: 1,
          config: {},
        });
      }
      gs.selectedEdgeId = null;
      gs.selectedNodeId = alephId;
      state.uiPrefs.graphInspectorOpen = true;
      gs.unsaved = true;
      rerender();
      await persistGraph(activeProj, gs, true, hostEl);
      rerender();
      showToast(
        sceneNode
          ? "已创建 Aleph 2.0 换景节点并自动接通实拍原片 + SCN-01 场景母版"
          : "已创建 Aleph 2.0 节点，请从场景母版拖线接入「SKU/场景参考」端口",
        "success"
      );
    });
  }

  // -------------------- A. 视频衔接节点事件 --------------------
  if (node.node_type === "video_clip") {
    const liveVidInfo = resolveNodeLiveInfo(node, projShots, projVars, projJobs, gs, activeProj);
    const semInit = inferVideoNodeSemantics(node, gs, projShots, projVars, projJobs, activeProj);
    const curShootMode = resolveEffectiveShootMode(node, semInit);

    // 1. 已成片视频预览的 5 帧 QA & Smart Trim
    const vidQaRoot = hostEl.querySelector('#ngInspector [data-qa-trim-root][data-qa-video-id="ngInspectorVideoEl"]');
    if (vidQaRoot && (liveVidInfo.entity || liveVidInfo.r2Url)) {
      const qaJob = liveVidInfo.entity || {
        id: node.ref_id || node.id,
        engine: node.config.engine || "fal:seedance-2.5",
        output_r2_url: liveVidInfo.r2Url,
        actual_duration_sec: node.config.duration || 5,
        trim_in_sec: node.config.trim_in_sec ?? 0,
        trim_out_sec: node.config.trim_out_sec ?? null,
      };
      mountVideoQaAndTrim(vidQaRoot, {
        job: qaJob,
        videoEl: hostEl.querySelector("#ngInspectorVideoEl"),
        autoExtract: true,
        onSaved: async ({ trimIn, trimOut }) => {
          node.config.trim_in_sec = trimIn;
          node.config.trim_out_sec = trimOut;
          gs.dirtyNodeIds.add(node.id);
          gs.unsaved = true;
          await persistGraph(activeProj, gs, true, hostEl);
          rerender();
        },
      });
    }

    // 2. Aleph 模式源视频 5 帧 QA 抽检条（allowPinAleph: true）
    const alephQaRoot = hostEl.querySelector("#ngAlephQaWrap [data-qa-trim-root]");
    if (alephQaRoot && curShootMode === "aleph") {
      const perfVids = getProjectPerformanceVideos(activeProj, projJobs, gs);
      const alephSrcUrl = semInit.extendInfo?.r2Url || node.config.aleph_source_video_url || perfVids[0]?.url || "";
      const alephSrcJob =
        semInit.extendInfo?.entity ||
        perfVids.find((pv) => pv.url === alephSrcUrl)?.job ||
        (alephSrcUrl ? { id: `${node.id}_aleph_src`, output_r2_url: alephSrcUrl, actual_duration_sec: 5 } : null);
      const existingFrames = Array.isArray(node.config.frame_images) ? node.config.frame_images : [];
      if (alephSrcJob) {
        mountVideoQaAndTrim(alephQaRoot, {
          job: alephSrcJob,
          videoEl: hostEl.querySelector("#ngAlephSourceVideoEl"),
          autoExtract: true,
          pinnedTimestamps: existingFrames.map((f) => Number(f.timestamp_sec)),
          onPinAlephFrame: ({ timestampSec }) => {
            const curList = Array.isArray(node.config.frame_images) ? [...node.config.frame_images] : [];
            const already = curList.some((f) => Math.abs(Number(f.timestamp_sec) - Number(timestampSec)) <= 0.15);
            if (already) {
              return showToast(`时间点 ${Number(timestampSec).toFixed(1)}s 已钉入，可在下方列表切换参考子图`, "info");
            }
            if (curList.length >= 5) {
              return showToast("Aleph 最多支持钉入 5 个参考帧时间点，请先移除一个再添加", "error");
            }
            const portfolio = getProjectSkuAndScenePortfolio(gs, activeProj);
            const defaultUrl = portfolio[0]?.url || "";
            curList.push({ timestamp_sec: +Number(timestampSec).toFixed(2), url: defaultUrl });
            curList.sort((a, b) => Number(a.timestamp_sec) - Number(b.timestamp_sec));
            node.config.frame_images = curList;
            gs.dirtyNodeIds.add(node.id);
            gs.unsaved = true;
            showToast(`已将 ${Number(timestampSec).toFixed(1)}s 钉入 Aleph 参考帧列表`, "success");
            rerender();
          },
        });
      }
    }

    // 3. 4 模式分段切换栏（文字运镜 ｜ 首尾帧 FLF ｜ 实拍驱动 ｜ 实拍换景(Aleph)）
    hostEl.querySelectorAll("[data-ng-shoot-mode]").forEach((tabBtn) => {
      tabBtn.addEventListener("click", () => {
        const nextMode = tabBtn.dataset.ngShootMode;
        if (!nextMode || !["i2v", "flf", "performance", "aleph"].includes(nextMode)) return;
        const sem = inferVideoNodeSemantics(node, gs, projShots, projVars, projJobs, activeProj);
        const nextEngines = getEnginesForShootMode(nextMode, sem);
        const nextDef = SHOOT_MODE_DEFS.find((m) => m.id === nextMode) || SHOOT_MODE_DEFS[0];
        node.config.shoot_mode = nextMode;
        if (!nextEngines.includes(node.config.engine)) {
          node.config.engine =
            nextMode === "i2v" && sem.mode === "extend" ? "fal:flux3-extend" : nextDef.defaultModel;
        }
        if (nextMode === "aleph" || nextEngines.length <= 1) {
          node.config.shootout = false;
        }
        gs.dirtyNodeIds.add(node.id);
        gs.unsaved = true;
        rerender();
      });
    });

    // 4. 试拍档 → 旗舰终版升档（↑ 升档旗舰终版）
    hostEl.querySelector("#ngUpgradeHeroBtn")?.addEventListener("click", async () => {
      const entity = liveVidInfo.entity;
      if (!entity || entity.status !== "SUCCEEDED") return;
      const draftMeta = VIDEO_MODEL_CATALOG[entity.engine];
      const heroTarget = draftMeta?.heroTarget;
      if (!heroTarget) return;
      const heroMeta = VIDEO_MODEL_CATALOG[heroTarget] || { name: heroTarget };
      const dur = Number(entity.actual_duration_sec || node.config.duration || 5);
      const draftCost = estimateModelCostUsd(entity.engine, dur);
      const heroCost = estimateModelCostUsd(heroTarget, dur);

      const okHero = await openStudioConfirm({
        title: "确认升档至旗舰终版渲染",
        message: `当前试拍档：${draftMeta?.name || entity.engine}（$${draftCost.toFixed(2)}）\n旗舰目标档：${heroMeta.name}（$${heroCost.toFixed(2)}）\n时长：${dur}s${entity.seed != null ? ` ｜ 复用 Seed: ${entity.seed}` : ""}\n差价：+$${Math.max(0, heroCost - draftCost).toFixed(2)}（本次计费 $${heroCost.toFixed(2)}）`,
        confirmText: `确认升档旗舰 ($${heroCost.toFixed(2)})`,
        cancelText: "取消",
        tone: "gold",
      });
      if (!okHero) return;

      if (!state.cloudMode) {
        const heroJob = {
          ...entity,
          id: genId("job_hero"),
          engine: heroTarget,
          parent_job_id: entity.id,
          status: "SUCCEEDED",
          estimated_cost_usd: heroCost,
          created_by: state.user?.username || "chris",
          created_at: new Date().toISOString(),
        };
        state.jobs.push(heroJob);
        projJobs.push(heroJob);
        const prevIds = Array.isArray(node.config.job_ids) ? [...node.config.job_ids] : [];
        if (node.ref_id && !prevIds.includes(node.ref_id)) prevIds.push(node.ref_id);
        prevIds.push(heroJob.id);
        node.ref_id = heroJob.id;
        node.config = {
          ...node.config,
          engine: heroTarget,
          status: "SUCCEEDED",
          estimated_cost_usd: heroCost,
          job_ids: prevIds,
        };
        saveLocalDemoStore();
        showToast(`离线演示模式：已生成旗舰终版模拟任务 (${heroTarget} · $${heroCost.toFixed(2)})`, "success");
        rerender();
        return;
      }

      const upBtn = hostEl.querySelector("#ngUpgradeHeroBtn");
      if (upBtn) {
        upBtn.disabled = true;
        upBtn.textContent = "升档提交中…";
      }
      try {
        const res = await apiCall("/jobs/upgrade-hero", "POST", {
          job_id: entity.id,
          target_model: heroTarget,
        });
        const newJobId = res?.job_id || res?.job?.id || "";
        if (newJobId) {
          const prevIds = Array.isArray(node.config.job_ids) ? [...node.config.job_ids] : [];
          if (node.ref_id && !prevIds.includes(node.ref_id)) prevIds.push(node.ref_id);
          if (!prevIds.includes(newJobId)) prevIds.push(newJobId);
          node.ref_id = newJobId;
          node.config = {
            ...node.config,
            engine: heroTarget,
            status: "QUEUED",
            job_ids: prevIds,
          };
          await persistGraph(activeProj, gs, true, hostEl);
        }
        showToast(`已提交旗舰终版升档任务（${heroTarget}），正在后台渲染`, "success");
        await refreshWorkspace(activeProj.id);
      } catch (err) {
        showToast(err.message || "升档旗舰终版失败", "error");
      } finally {
        if (upBtn && upBtn.isConnected) {
          upBtn.disabled = false;
          upBtn.textContent = "↑ 升档旗舰终版";
        }
      }
    });

    // 5. Performance 模式（选择实拍表演视频 / 快捷上传）
    hostEl.querySelector("#ngPerfVideoSelect")?.addEventListener("change", (e) => {
      node.config.performance_video_url = e.target.value || "";
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
      rerender();
    });
    hostEl.querySelector("#ngPerfUploadBtn")?.addEventListener("click", () => {
      hostEl.querySelector("#ngAddLiveFootageBtn")?.click();
    });

    // 6. Aleph 模式（源视频选择 / 上传 / v4.5 场景与前景锁 / 修改或移除钉入参考帧）
    hostEl.querySelector("#ngAlephStyleRefSelect")?.addEventListener("change", (e) => {
      node.config.style_ref_url = e.target.value || "";
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
    });
    hostEl.querySelector("#ngAlephPreserveFgChk")?.addEventListener("change", (e) => {
      node.config.preserve_foreground_product = Boolean(e.target.checked);
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
    });
    hostEl.querySelector("#ngAlephBatchCompareChk")?.addEventListener("change", (e) => {
      node.config.batch_relight_compare = Boolean(e.target.checked);
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
      rerender();
    });
    hostEl.querySelector("#ngAlephStrengthSelect")?.addEventListener("change", (e) => {
      node.config.relight_strength = e.target.value === "scene_swap" ? "scene_swap" : "subtle";
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
    });
    hostEl.querySelector("#ngAlephSourceSelect")?.addEventListener("change", (e) => {
      node.config.aleph_source_video_url = e.target.value || "";
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
      rerender();
    });
    hostEl.querySelector("#ngAlephUploadBtn")?.addEventListener("click", () => {
      hostEl.querySelector("#ngAddLiveFootageBtn")?.click();
    });
    hostEl.querySelectorAll("[data-ng-aleph-frame-url-idx]").forEach((sel) => {
      sel.addEventListener("change", () => {
        const idx = Number(sel.dataset.ngAlephFrameUrlIdx);
        const list = Array.isArray(node.config.frame_images) ? [...node.config.frame_images] : [];
        if (list[idx]) {
          list[idx] = { ...list[idx], url: sel.value || "" };
          node.config.frame_images = list;
          gs.dirtyNodeIds.add(node.id);
          gs.unsaved = true;
          rerender();
        }
      });
    });
    hostEl.querySelectorAll("[data-ng-aleph-frame-remove]").forEach((rmBtn) => {
      rmBtn.addEventListener("click", () => {
        const idx = Number(rmBtn.dataset.ngAlephFrameRemove);
        const list = Array.isArray(node.config.frame_images) ? [...node.config.frame_images] : [];
        if (idx >= 0 && idx < list.length) {
          list.splice(idx, 1);
          node.config.frame_images = list;
          gs.dirtyNodeIds.add(node.id);
          gs.unsaved = true;
          rerender();
        }
      });
    });

    // 7. 5 颗运镜风格胶囊
    hostEl.querySelectorAll("[data-ng-cam-preset]").forEach((capBtn) => {
      capBtn.addEventListener("click", () => {
        const presetId = capBtn.dataset.ngCamPreset || "";
        const cam = normalizeCameraControl(node.config.camera_control);
        cam.preset = cam.preset === presetId ? "" : presetId;
        node.config.camera_control = cam;
        gs.dirtyNodeIds.add(node.id);
        gs.unsaved = true;
        rerender();
      });
    });

    // 8. @Element 资产一致性标签快捷插入芯片
    hostEl.querySelectorAll("[data-ng-insert-element]").forEach((elBtn) => {
      elBtn.addEventListener("click", () => {
        const tag = elBtn.dataset.ngInsertElement || "";
        const box = hostEl.querySelector("#ngVidPromptInput");
        if (!tag || !box) return;
        const cur = box.value.trim();
        box.value = cur ? `${cur} ${tag}` : tag;
        node.config.prompt = box.value;
        gs.dirtyNodeIds.add(node.id);
        gs.unsaved = true;
        showToast(`已插入 ${tag}，提交时将自动附带对应资产参考图集`, "success");
        rerender();
      });
    });

    // 9. 原生音频 / Kling O3 Pro 多镜连拍开关
    hostEl.querySelector("#ngGenAudioToggle")?.addEventListener("change", (e) => {
      node.config.generate_audio = Boolean(e.target.checked);
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
    });
    hostEl.querySelector("#ngMultiShotToggle")?.addEventListener("change", (e) => {
      node.config.multi_shot = Boolean(e.target.checked);
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
      rerender();
    });

    // 10. 默认折叠的高级摄影参数（6 轴运镜 / CFG / 负向禁词）
    hostEl.querySelector("#ngAdvPhotoDetails")?.addEventListener("toggle", (e) => {
      node.config._advOpen = Boolean(e.currentTarget.open);
    });
    hostEl.querySelectorAll("[data-ng-cam-axis]").forEach((slider) => {
      slider.addEventListener("input", () => {
        const axisKey = slider.dataset.ngCamAxis;
        const val = Math.max(-5, Math.min(5, Math.round(Number(slider.value) || 0)));
        const cam = normalizeCameraControl(node.config.camera_control);
        cam[axisKey] = val;
        node.config.camera_control = cam;
        const readout = hostEl.querySelector(`[data-ng-cam-axis-val="${axisKey}"]`);
        if (readout) readout.textContent = val > 0 ? `+${val}` : String(val);
        gs.dirtyNodeIds.add(node.id);
        gs.unsaved = true;
      });
    });
    hostEl.querySelector("#ngResetCamAxesBtn")?.addEventListener("click", () => {
      const cam = normalizeCameraControl(node.config.camera_control);
      CAMERA_6_AXES.forEach((ax) => {
        cam[ax.key] = 0;
        const slider = hostEl.querySelector(`[data-ng-cam-axis="${ax.key}"]`);
        if (slider) slider.value = "0";
        const readout = hostEl.querySelector(`[data-ng-cam-axis-val="${ax.key}"]`);
        if (readout) readout.textContent = "0";
      });
      node.config.camera_control = cam;
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
      showToast("已重置 6 轴运镜参数归零", "info");
    });
    hostEl.querySelector("#ngVidCfgRange")?.addEventListener("input", (e) => {
      const val = Math.max(0.1, Math.min(1.0, Number(e.target.value) || 0.5));
      node.config.cfg_scale = +val.toFixed(2);
      const readout = hostEl.querySelector("#ngVidCfgVal");
      if (readout) readout.textContent = val.toFixed(2);
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
    });
    hostEl.querySelector("#ngVidNegPromptInput")?.addEventListener("input", (e) => {
      node.config.negative_prompt = e.target.value;
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
    });

    const updateLiveCostUi = () => {
      const pill = hostEl.querySelector("#ngLiveCostPill");
      if (!pill) return;
      const dur = Number(node.config.duration) || 5;
      const c1 = estimateModelCostUsd(node.config.engine || "fal:seedance-2.5", dur);
      const c2 = node.config.shootout
        ? estimateModelCostUsd(node.config.shootout_model || "fal:kling-v3-pro", dur)
        : 0;
      pill.textContent = `预估费用: $${(c1 + c2).toFixed(2)}`;
    };

    hostEl.querySelector("#ngVidShotSelect")?.addEventListener("change", (e) => {
      node.config.shot_id = e.target.value;
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
      if (node.config.multi_shot) rerender();
    });

    hostEl.querySelector("#ngVidModelSelect")?.addEventListener("change", (e) => {
      node.config.engine = e.target.value;
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
      rerender();
    });

    hostEl.querySelector("#ngVidDurSelect")?.addEventListener("change", (e) => {
      node.config.duration = Number(e.target.value) || 5;
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
      updateLiveCostUi();
      if (node.config.shootout || node.config.multi_shot) rerender();
    });

    hostEl.querySelector("#ngVidPromptInput")?.addEventListener("input", (e) => {
      node.config.prompt = e.target.value;
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
    });

    hostEl.querySelector("#ngVidSeedInput")?.addEventListener("input", (e) => {
      const val = e.target.value.trim();
      node.config.seed = val === "" ? null : Number(val);
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
    });

    hostEl.querySelector("#ngAppendPresetBtn")?.addEventListener("click", () => {
      const sel = hostEl.querySelector("#ngVidPresetSelect");
      const box = hostEl.querySelector("#ngVidPromptInput");
      if (!sel || !box || !sel.value) return showToast("请先在下拉框选择一条望舒预设词", "info");
      box.value = box.value.trim() ? `${box.value.trim()} ${sel.value}` : sel.value;
      node.config.prompt = box.value;
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
      sel.value = "";
      showToast("已追加望舒预设词至运镜提示词", "success");
    });

    hostEl.querySelector("#ngReuseSeedBtn")?.addEventListener("click", () => {
      const sem = inferVideoNodeSemantics(node, gs, projShots, projVars, projJobs, activeProj);
      const latestJobWithSeed = [...projJobs].reverse().find((j) => j.seed != null);
      const foundSeed =
        sem.extendInfo?.seed ??
        sem.firstInfo?.seed ??
        latestJobWithSeed?.seed ??
        Math.floor(100000 + Math.random() * 899999);
      node.config.seed = Number(foundSeed);
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
      const inp = hostEl.querySelector("#ngVidSeedInput");
      if (inp) inp.value = String(foundSeed);
      showToast(`已填入可复现 Seed: ${foundSeed}`, "success");
    });

    hostEl.querySelector("#ngShootoutToggle")?.addEventListener("change", (e) => {
      node.config.shootout = Boolean(e.target.checked);
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
      rerender();
    });

    hostEl.querySelector("#ngShootoutModelSelect")?.addEventListener("change", (e) => {
      node.config.shootout_model = e.target.value;
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
      rerender();
    });

    hostEl.querySelector("#ngSubmitVideoBtn")?.addEventListener("click", async () => {
      const sem = inferVideoNodeSemantics(node, gs, projShots, projVars, projJobs, activeProj);
      const shootMode = resolveEffectiveShootMode(node, sem);
      const modeDef = SHOOT_MODE_DEFS.find((m) => m.id === shootMode) || SHOOT_MODE_DEFS[0];
      const modeEngines = getEnginesForShootMode(shootMode, sem);

      const perfVideos = getProjectPerformanceVideos(activeProj, projJobs, gs);
      const wiredLiveUrl = sem.extendNode?.node_type === "live_footage" ? sem.extendInfo?.r2Url || "" : "";
      const perfVideoUrl =
        shootMode === "performance"
          ? hostEl.querySelector("#ngPerfVideoSelect")?.value || node.config.performance_video_url || wiredLiveUrl || ""
          : "";
      const linkedShotForSubmit = projShots.find((s) => s.id === (hostEl.querySelector("#ngVidShotSelect")?.value || node.config.shot_id));
      const alephSrcUrl =
        shootMode === "aleph"
          ? sem.extendInfo?.r2Url ||
            hostEl.querySelector("#ngAlephSourceSelect")?.value ||
            node.config.aleph_source_video_url ||
            linkedShotForSubmit?.live_plate_r2_url ||
            perfVideos[0]?.url ||
            ""
          : "";

      if (shootMode === "performance") {
        if (!perfVideoUrl) {
          return showToast("请先选择或上传一条实拍表演视频作为动作驱动源", "error");
        }
      } else if (shootMode === "aleph") {
        if (!alephSrcUrl) {
          return showToast("请先连线接入实拍原片/源视频节点，或在面板中选择换景源视频", "error");
        }
      } else if (sem.mode === "unwired") {
        return showToast("请先将母板、视频或 SKU/场景参考节点连线至本节点左侧输入端口", "error");
      }

      const prompt = (hostEl.querySelector("#ngVidPromptInput")?.value || "").trim();
      if (!prompt) return showToast("请输入镜头运镜提示词", "error");

      const ciHits = checkBrandGuardrails(prompt);
      if (ciHits.length > 0) {
        return showToast(`提示词触发望舒品牌红线拦截：${ciHits.join("、")}`, "error");
      }

      const rawModel = hostEl.querySelector("#ngVidModelSelect")?.value || node.config.engine || modeDef.defaultModel;
      const model = modeEngines.includes(rawModel) ? rawModel : modeDef.defaultModel;
      const modelMeta = VIDEO_MODEL_CATALOG[model] || {};
      const duration = Number(hostEl.querySelector("#ngVidDurSelect")?.value) || 5;
      const shotId = hostEl.querySelector("#ngVidShotSelect")?.value || projShots[0]?.id || "";
      const seedRaw = (hostEl.querySelector("#ngVidSeedInput")?.value || "").trim();
      const seed = seedRaw !== "" ? Number(seedRaw) : undefined;
      const canShootout = modeEngines.length > 1 && shootMode !== "aleph";
      const shootout = canShootout && Boolean(hostEl.querySelector("#ngShootoutToggle")?.checked);
      const secondModel = shootout ? hostEl.querySelector("#ngShootoutModelSelect")?.value || "fal:kling-v3-pro" : "";

      if (model === "fal:flux3-extend" && !sem.extendInfo?.r2Url) {
        return showToast("尾帧续写源视频节点尚未产出 R2 MP4 成片，请先完成上游视频生成", "error");
      }

      // 采集 v4.0 扩展参数
      const negPromptRaw =
        hostEl.querySelector("#ngVidNegPromptInput")?.value ??
        (typeof node.config.negative_prompt === "string" ? node.config.negative_prompt : DEFAULT_NEGATIVE_PROMPT);
      const negativePrompt = String(negPromptRaw || "").trim() || undefined;

      const cfgScaleVal = Number(hostEl.querySelector("#ngVidCfgRange")?.value ?? node.config.cfg_scale ?? 0.5);
      const cfgScale = Number.isFinite(cfgScaleVal) ? +Math.max(0.1, Math.min(1.0, cfgScaleVal)).toFixed(2) : 0.5;

      const camCtrlNorm = normalizeCameraControl(node.config.camera_control);
      const hasCamCtrl =
        (shootMode === "i2v" || shootMode === "flf") &&
        (Boolean(camCtrlNorm.preset) || CAMERA_6_AXES.some((ax) => camCtrlNorm[ax.key] !== 0));
      const cameraControlPayload = hasCamCtrl ? camCtrlNorm : undefined;

      const allProjElements = parseProjectElements(activeProj);
      const matchedElements =
        shootMode === "i2v" || shootMode === "flf"
          ? allProjElements.filter((el) => prompt.includes(el.tag))
          : [];
      const mappedElements = matchedElements
        .map((el) => {
          const validUrls = (Array.isArray(el.urls) ? el.urls : []).filter(isRenderableRefUrl);
          if (validUrls.length === 0) return null;
          return {
            tag: el.tag,
            label: el.label,
            urls: validUrls,
            frontal_image_url: validUrls[0],
            reference_image_urls: validUrls.slice(1, 4),
          };
        })
        .filter(Boolean);
      const elementsPayload = mappedElements.length > 0 ? mappedElements : undefined;

      const isMultiShot =
        model === "fal:kling-o3-pro" &&
        (shootMode === "i2v" || shootMode === "flf") &&
        Boolean(hostEl.querySelector("#ngMultiShotToggle")?.checked ?? node.config.multi_shot);
      const multiPromptPayload = isMultiShot
        ? buildMultiPromptForKlingO3(shotId, prompt, duration, projShots).segments
        : undefined;

      const validFrameImages =
        shootMode === "aleph" && Array.isArray(node.config.frame_images)
          ? node.config.frame_images
              .filter((f) => f && Number.isFinite(Number(f.timestamp_sec)) && isRenderableRefUrl(f.url))
              .slice(0, 5)
              .map((f) => ({ timestamp_sec: +Number(f.timestamp_sec).toFixed(2), url: f.url }))
          : [];
      const frameImagesPayload = validFrameImages.length > 0 ? validFrameImages : undefined;

      const generateAudio = modelMeta.supportsAudio
        ? Boolean(hostEl.querySelector("#ngGenAudioToggle")?.checked ?? node.config.generate_audio)
        : undefined;

      const firstVarId = sem.firstInfo?.entity?.id || "";
      const firstUrl = sem.firstInfo?.r2Url || "";
      const lastUrl = shootMode === "flf" ? sem.lastInfo?.r2Url || "" : "";
      const srcVideoUrl = shootMode === "aleph" ? alephSrcUrl : sem.extendInfo?.r2Url || "";
      const rawRefUrls = sem.refInfos
        .flatMap((r) =>
          Array.isArray(r.selectedUrls) && r.selectedUrls.length > 0
            ? r.selectedUrls
            : r.info?.r2Url
            ? [r.info.r2Url]
            : []
        )
        .filter(isRenderableRefUrl);
      const maxRefs = getProviderMaxRefImages(model, 4);
      const skuRefUrls = [...new Set(rawRefUrls)];
      const imageUrls = [...new Set([firstUrl, ...skuRefUrls].filter(Boolean))].slice(0, maxRefs);

      const alephStyleRefUrl =
        shootMode === "aleph"
          ? hostEl.querySelector("#ngAlephStyleRefSelect")?.value ?? node.config.style_ref_url ?? ""
          : "";
      const alephPreserveFg =
        shootMode === "aleph"
          ? Boolean(hostEl.querySelector("#ngAlephPreserveFgChk")?.checked ?? node.config.preserve_foreground_product ?? true)
          : undefined;
      const alephBatchCompare =
        shootMode === "aleph"
          ? Boolean(hostEl.querySelector("#ngAlephBatchCompareChk")?.checked ?? node.config.batch_relight_compare ?? false)
          : undefined;
      const alephRelightStrength =
        shootMode === "aleph"
          ? hostEl.querySelector("#ngAlephStrengthSelect")?.value || node.config.relight_strength || "subtle"
          : undefined;

      if (
        (shootMode === "aleph" || model === "runway:aleph2") &&
        validFrameImages.length === 0 &&
        imageUrls.length === 0 &&
        !alephStyleRefUrl
      ) {
        const proceedWithoutKeyframes = await openStudioConfirm({
          title: "⚠ Runway Aleph 2.0 未绑定参考场景或关键帧",
          message:
            "Runway Aleph 2.0 建议绑定至少 1 张目标场景（style_ref_url）或钉入参考关键帧。\n当前未检测到参考场景或关键帧，是否仍要忽略提醒继续提交？",
          confirmText: "忽略提醒继续提交",
          cancelText: "取消并先选择场景",
          tone: "crimson",
        });
        if (!proceedWithoutKeyframes) return;
      }

      const cost1 = estimateModelCostUsd(model, duration) * (shootMode === "aleph" && alephBatchCompare ? 2 : 1);
      const cost2 = shootout ? estimateModelCostUsd(secondModel, duration) : 0;
      const totalCost = +(cost1 + cost2).toFixed(2);

      const extraNotes = [];
      if (skuRefUrls.length > 0) extraNotes.push(`挂载参考子图：${skuRefUrls.length} 张（实传 ${imageUrls.length} 张）`);
      if (cameraControlPayload) extraNotes.push(`运镜控制：${cameraControlPayload.preset || "6 轴自定义"}`);
      if (elementsPayload) extraNotes.push(`@Element 标签：${elementsPayload.map((e) => e.tag).join(" ")}`);
      if (multiPromptPayload) extraNotes.push(`Kling O3 多镜连拍：2 镜合并（${multiPromptPayload.map((s) => `${s.duration}s`).join(" + ")}）`);
      if (perfVideoUrl) extraNotes.push(`实拍表演驱动源：已绑定`);
      if (shootMode === "aleph") {
        extraNotes.push(`前景产品与手部保护：${alephPreserveFg ? "开启" : "关闭"}`);
        extraNotes.push(alephBatchCompare ? `融合策略：并发双版（轻度重打光 + 深度换景）` : `融合强度：${alephRelightStrength}`);
        if (alephStyleRefUrl) extraNotes.push(`目标融合场景：已绑定 style_ref_url`);
      }
      if (frameImagesPayload) extraNotes.push(`Aleph 钉入参考帧：${frameImagesPayload.length} 帧`);
      if (generateAudio) extraNotes.push(`原生音画同步：开启`);
      const extraBlock = extraNotes.length > 0 ? `\n${extraNotes.join("\n")}` : "";

      const confirmText = shootout
        ? `模式：${modeDef.label}\n模型 A：${model} ($${cost1.toFixed(2)})\n模型 B：${secondModel} ($${cost2.toFixed(2)})\n时长：${duration}s${seed != null ? ` ｜ Seed: ${seed}` : ""}${extraBlock}\n合计预估费用：$${totalCost.toFixed(2)}`
        : `模式：${modeDef.label}\n引擎：${model}\n时长：${duration}s${seed != null ? ` ｜ Seed: ${seed}` : ""}${extraBlock}\n预估费用：$${totalCost.toFixed(2)}`;

      const okVideo = await openStudioConfirm({
        title: shootout ? "确认发起双模型并发盲测" : `确认提交「${modeDef.label}」视频生成`,
        message: confirmText,
        confirmText: `确认提交 ($${totalCost.toFixed(2)})`,
        cancelText: "取消",
        tone: "crimson",
      });
      if (!okVideo) return;

      const savedV4Config = {
        shoot_mode: shootMode,
        engine: model,
        duration,
        prompt,
        seed: seed ?? null,
        shootout,
        shootout_model: secondModel || node.config?.shootout_model || "",
        negative_prompt: negPromptRaw,
        cfg_scale: cfgScale,
        camera_control: camCtrlNorm,
        performance_video_url: perfVideoUrl || node.config?.performance_video_url || "",
        aleph_source_video_url: alephSrcUrl || node.config?.aleph_source_video_url || "",
        style_ref_url: alephStyleRefUrl || node.config?.style_ref_url || "",
        preserve_foreground_product: alephPreserveFg ?? node.config?.preserve_foreground_product ?? true,
        batch_relight_compare: alephBatchCompare ?? node.config?.batch_relight_compare ?? false,
        relight_strength: alephRelightStrength || node.config?.relight_strength || "subtle",
        frame_images: Array.isArray(node.config.frame_images) ? node.config.frame_images : [],
        multi_shot: isMultiShot,
        generate_audio: Boolean(generateAudio),
      };

      if (!state.cloudMode) {
        node.config = { ...node.config, ...savedV4Config };
        gs.dirtyNodeIds.delete(node.id);
        if (gs.dirtyNodeIds.size === 0) gs.unsaved = false;
        saveLocalDemoStore();
        showToast(
          `静态演示模式：已按「${modeDef.label}」汇总参数（${model}），连接 Cloudflare Functions 后即可真实调用云端队列`,
          "info"
        );
        return;
      }

      const btn = hostEl.querySelector("#ngSubmitVideoBtn");
      if (btn) {
        btn.disabled = true;
        btn.textContent = "正在提交云端视频队列…";
      }

      try {
        const aspectRatio = activeProj.aspect_ratio || "9:16";
        const shootoutProviders = shootout && secondModel && secondModel !== model ? [model, secondModel] : undefined;
        const isAlephRelight = shootMode === "aleph" || model === "runway:aleph2";
        const mustUseGenerate =
          !isAlephRelight &&
          (model === "fal:flux3-extend" ||
            model === "fal:veo3.1-flf" ||
            secondModel === "fal:veo3.1-flf" ||
            shootMode === "performance" ||
            !firstVarId);

        const v4Fields = {
          negative_prompt: negativePrompt,
          cfg_scale: cfgScale,
          camera_control: cameraControlPayload,
          performance_video_url: perfVideoUrl || undefined,
          elements: elementsPayload,
          multi_prompt: multiPromptPayload,
          frame_images: frameImagesPayload,
          generate_audio: generateAudio,
          ...(isAlephRelight
            ? {
                preserve_foreground_product: alephPreserveFg,
                style_ref_url: alephStyleRefUrl || undefined,
                relight_strength: alephRelightStrength,
                batch_relight_compare: alephBatchCompare,
              }
            : {}),
        };

        const res = !mustUseGenerate
          ? await apiCall("/video", "POST", {
              variant_id: firstVarId || undefined,
              model,
              shootout_providers: shootoutProviders,
              motion_prompt: prompt,
              duration,
              ratio: aspectRatio,
              end_image_url: lastUrl,
              source_video_url: srcVideoUrl,
              seed,
              shot_id: shotId,
              project_id: activeProj.id,
              sku_ref_urls: skuRefUrls.slice(0, maxRefs),
              image_urls: imageUrls,
              ...v4Fields,
            })
          : await apiCall("/generate", "POST", {
              provider_id: model,
              shootout_providers: shootoutProviders,
              project_id: activeProj.id,
              sku_id: activeProj.sku_id || "WS-LIP-001",
              shot_id: shotId,
              source_variant_id: firstVarId || undefined,
              image_urls: imageUrls,
              end_image_url: lastUrl,
              source_video_url: srcVideoUrl,
              prompt,
              duration,
              aspect_ratio: aspectRatio,
              seed,
              ...v4Fields,
            });

        const newJobIds = [
          ...(Array.isArray(res?.job_ids) ? res.job_ids : []),
          ...(Array.isArray(res?.jobs) ? res.jobs.map((j) => j.jobId || j.id) : []),
          res?.job_id,
        ].filter((id, idx, arr) => Boolean(id) && arr.indexOf(id) === idx);

        const prevJobIds = Array.isArray(node.config?.job_ids) ? node.config.job_ids : [];
        const mergedJobIds = [...prevJobIds];
        if (node.ref_id && !mergedJobIds.includes(node.ref_id)) mergedJobIds.push(node.ref_id);
        for (const jid of newJobIds) {
          if (!mergedJobIds.includes(jid)) mergedJobIds.push(jid);
        }

        const primaryJobId = newJobIds[0] || "";
        if (primaryJobId) {
          node.ref_id = primaryJobId;
        }
        node.config = {
          ...node.config,
          shot_id: shotId,
          ...savedV4Config,
          status: "QUEUED",
          job_ids: mergedJobIds,
        };
        gs.dirtyNodeIds.delete(node.id);
        await persistGraph(activeProj, gs, true, hostEl);

        showToast(
          shootoutProviders
            ? `已并发提交双模型盲测（${model} vs ${secondModel}），正在后台出片`
            : `已按「${modeDef.label}」提交至 ${model} 队列（附 ${imageUrls.length} 张参考图）`,
          "success"
        );
        await refreshWorkspace(activeProj.id);
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        if (btn && btn.isConnected) {
          btn.disabled = false;
          btn.textContent = `▶ 按「${modeDef.shortLabel}」提交生成`;
        }
      }
    });
  }

  // -------------------- B. 音频轨节点事件 --------------------
  if (node.node_type === "audio_clip") {
    hostEl.querySelector("#ngAudioEngineSelect")?.addEventListener("change", (e) => {
      node.config.engine = e.target.value;
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
      rerender();
    });
    hostEl.querySelector("#ngAudioTextInput")?.addEventListener("input", (e) => {
      node.config.prompt = e.target.value;
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
    });
    hostEl.querySelector("#ngAudioDurInput")?.addEventListener("change", (e) => {
      node.config.duration = Number(e.target.value) || 4;
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
    });
    hostEl.querySelectorAll("[data-ng-audio-sample]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const box = hostEl.querySelector("#ngAudioTextInput");
        if (box) {
          box.value = btn.dataset.ngAudioSample;
          node.config.prompt = box.value;
          gs.dirtyNodeIds.add(node.id);
          gs.unsaved = true;
        }
      });
    });

    hostEl.querySelector("#ngSubmitAudioBtn")?.addEventListener("click", async () => {
      const providerId = hostEl.querySelector("#ngAudioEngineSelect")?.value || "elevenlabs:tts";
      const text = (hostEl.querySelector("#ngAudioTextInput")?.value || "").trim();
      const dur = Number(hostEl.querySelector("#ngAudioDurInput")?.value || node.config.duration || 4);
      if (!text) return showToast("请输入俄语台词或 Foley 拟音描述", "error");

      const ciHits = checkBrandGuardrails(text);
      if (ciHits.length > 0) {
        return showToast(`文本触发望舒品牌红线拦截：${ciHits.join("、")}`, "error");
      }

      const estCost = estimateModelCostUsd(providerId, dur);
      const okAudio = await openStudioConfirm({
        title: "确认提交音频生成",
        message: `引擎：${providerId}\n预估费用：$${estCost.toFixed(2)}\n内容：${text.slice(0, 80)}`,
        confirmText: `确认生成 ($${estCost.toFixed(2)})`,
        cancelText: "取消",
        tone: "gold",
      });
      if (!okAudio) return;

      if (!state.cloudMode) {
        gs.dirtyNodeIds.delete(node.id);
        if (gs.dirtyNodeIds.size === 0) gs.unsaved = false;
        return showToast("静态演示模式：连接 Cloudflare Functions 后可调用 ElevenLabs 直存 R2", "info");
      }

      const btn = hostEl.querySelector("#ngSubmitAudioBtn");
      if (btn) {
        btn.disabled = true;
        btn.textContent = "正在生成并归档 R2…";
      }
      try {
        const res = await apiCall("/generate", "POST", {
          provider_id: providerId,
          sku_id: activeProj.sku_id || "WS-LIP-001",
          project_id: activeProj.id,
          prompt: text,
          duration: dur,
        });
        const newJobIds = [
          ...(Array.isArray(res?.job_ids) ? res.job_ids : []),
          res?.job_id,
        ].filter((id, idx, arr) => Boolean(id) && arr.indexOf(id) === idx);
        const prevJobIds = Array.isArray(node.config?.job_ids) ? node.config.job_ids : [];
        const mergedJobIds = [...prevJobIds];
        if (node.ref_id && !mergedJobIds.includes(node.ref_id)) mergedJobIds.push(node.ref_id);
        for (const jid of newJobIds) {
          if (!mergedJobIds.includes(jid)) mergedJobIds.push(jid);
        }
        const jobId = newJobIds[0] || "";
        if (jobId) node.ref_id = jobId;
        node.config = {
          ...node.config,
          engine: providerId,
          prompt: text,
          duration: dur,
          status: "SUCCEEDED",
          job_ids: mergedJobIds,
        };
        gs.dirtyNodeIds.delete(node.id);
        await persistGraph(activeProj, gs, true, hostEl);
        showToast("音频已生成归档 R2，并挂载至 FCP 音轨", "success");
        await refreshWorkspace(activeProj.id);
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        if (btn && btn.isConnected) {
          btn.disabled = false;
          btn.textContent = "♪ 生成音频并归档 R2";
        }
      }
    });
  }

  // -------------------- C. 分镜帧节点：首帧/尾帧双槽切换、独立锁定自动 FLF 连线、一键衍生尾帧、多参考生成 --------------------
  if (node.node_type === "master_image") {
    hostEl.querySelectorAll("[data-ng-switch-take]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const vid = btn.dataset.ngSwitchTake;
        const role = btn.dataset.frameRole === "end" ? "end" : "start";
        const pickedVar = projVars.find((x) => x.id === vid) || state.variants.find((x) => x.id === vid);
        if (!pickedVar) return;
        const shotObj = projShots.find((s) => s.id === pickedVar.shot_id);
        const shotCode = shotObj?.code || node.config?.shot_code || "分镜";

        if (role === "end") {
          node.config = {
            ...(node.config || {}),
            end_variant_id: pickedVar.id,
            end_r2_url: pickedVar.r2_url || "",
            end_version: pickedVar.version,
            end_status: pickedVar.status || "candidate",
            has_end_frame: true,
          };
        } else {
          node.ref_id = pickedVar.id;
          node.label = `${shotCode} v${pickedVar.version}${
            pickedVar.status === "locked" && node.config?.end_status === "locked"
              ? " ★FLF"
              : pickedVar.status === "locked"
              ? " ★"
              : ""
          }`;
          node.config = {
            ...(node.config || {}),
            version: pickedVar.version,
            thumb_url: pickedVar.r2_url || "",
            r2_url: pickedVar.r2_url || "",
            status: pickedVar.status || "candidate",
            start_variant_id: pickedVar.id,
            start_r2_url: pickedVar.r2_url || "",
            start_version: pickedVar.version,
            start_status: pickedVar.status || "candidate",
            seed: pickedVar.seed ?? null,
            qc_status: pickedVar.qc_status || "ok",
            prompt: pickedVar.prompt || node.config?.prompt || "",
          };
        }
        gs.dirtyNodeIds.add(node.id);
        gs.unsaved = true;
        rerender();
        await persistGraph(activeProj, gs, true, hostEl);
        rerender();
        showToast(`已切换${role === "end" ? "尾帧" : "首帧"}至 v${pickedVar.version}`, "info");
      });
    });

    hostEl.querySelectorAll("[data-ng-lock-var]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const vid = btn.dataset.ngLockVar;
        const role = btn.dataset.frameRole === "end" ? "end" : "start";
        if (!vid) return;
        const targetVar = projVars.find((x) => x.id === vid) || state.variants.find((x) => x.id === vid);
        if (!targetVar) return;
        try {
          if (state.cloudMode) {
            await apiCall("/variants/status", "POST", { variant_id: vid, status: "locked", frame_role: role });
          }
          // 仅在同 (shot_id, frame_role) 范围内互斥锁定，首帧与尾帧互不覆盖
          state.variants.forEach((sv) => {
            const svRole = sv.frame_role === "end" ? "end" : "start";
            if (sv.shot_id === targetVar.shot_id && svRole === role) {
              if (sv.id === vid) {
                sv.status = "locked";
                sv.frame_role = role;
                sv.manual_override = 1;
                sv.locked_by = state.user?.username || "chris";
              } else if (sv.status === "locked") {
                sv.status = "candidate";
              }
            }
          });

          const shotObj = projShots.find((s) => s.id === targetVar.shot_id) || state.shots.find((s) => s.id === targetVar.shot_id);
          if (shotObj) {
            if (role === "end") shotObj.locked_end_variant_id = vid;
            else shotObj.locked_start_variant_id = vid;
          }

          if (role === "end") {
            node.config = {
              ...(node.config || {}),
              end_variant_id: vid,
              end_r2_url: targetVar.r2_url || "",
              end_version: targetVar.version,
              end_status: "locked",
              has_end_frame: true,
              manual_override: 1,
            };
          } else {
            node.ref_id = vid;
            node.config = {
              ...(node.config || {}),
              start_variant_id: vid,
              start_r2_url: targetVar.r2_url || "",
              start_version: targetVar.version,
              start_status: "locked",
              status: "locked",
              manual_override: 1,
            };
          }

          const updatedLive = resolveNodeLiveInfo(node, projShots, projVars, projJobs, gs, activeProj);
          const shotCode = shotObj?.code || node.config?.shot_code || "分镜";
          const startVer = updatedLive.entity?.version || targetVar.version || 1;
          node.config.has_locked_flf_pair = updatedLive.hasLockedFlfPair;
          node.label = `${shotCode} v${startVer}${updatedLive.hasLockedFlfPair ? " ★FLF" : " ★"}`;

          let autoWiredVid = null;
          if (updatedLive.hasLockedFlfPair) {
            autoWiredVid = autoWireShotFlfIfReady(targetVar.shot_id, node, gs, activeProj, projShots, projVars, projJobs);
          }

          if (!state.cloudMode) saveLocalDemoStore();
          await persistGraph(activeProj, gs, true, hostEl);
          showToast(
            autoWiredVid
              ? `已锁定${role === "end" ? "尾帧" : "首帧"}！本镜首+尾双帧定稿，已自动连线视频节点切换为 FLF 首尾帧衔接模式`
              : `已将 v${targetVar.version} 锁定为本镜定稿${role === "end" ? "尾帧" : "首帧"}`,
            "success"
          );
          rerender();
        } catch (err) {
          showToast(err.message || "定稿失败", "error");
        }
      });
    });

    // 基于本镜首帧一键衍生尾帧（Flux Kontext）
    hostEl.querySelectorAll("[data-ng-endpose-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const box = hostEl.querySelector("#ngDeriveEndPoseInput");
        if (box) {
          box.value = btn.dataset.ngEndposePreset || "";
          node.config.derive_end_pose = box.value;
          gs.dirtyNodeIds.add(node.id);
          gs.unsaved = true;
        }
      });
    });

    hostEl.querySelector("#ngDeriveEndPoseInput")?.addEventListener("input", (e) => {
      node.config.derive_end_pose = e.target.value;
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
    });

    hostEl.querySelector("#ngDeriveEndFrameBtn")?.addEventListener("click", async () => {
      const liveInfo = resolveNodeLiveInfo(node, projShots, projVars, projJobs, gs, activeProj);
      const startVar = liveInfo.entity;
      const shotId = node.config?.shot_id || liveInfo.shot?.id || startVar?.shot_id || "";
      if (!shotId || (!startVar?.id && !liveInfo.thumbUrl)) {
        return showToast("请先为本分镜生成或选中一张首帧，再基于首帧衍生尾帧", "error");
      }

      const endPose = (hostEl.querySelector("#ngDeriveEndPoseInput")?.value || "").trim();
      if (!endPose) {
        return showToast("请先输入或点选一个尾帧动作终点姿态描述", "error");
      }

      const ciHits = checkBrandGuardrails(endPose);
      if (ciHits.length > 0) {
        return showToast(`尾帧描述触发望舒品牌红线拦截：${ciHits.join("、")}`, "error");
      }

      const okDerive = await openStudioConfirm({
        title: "基于本镜首帧一键衍生尾帧（Flux Kontext）",
        message: `基准首帧：${node.label}\n引擎：fal:flux-kontext（自动锁脸/锁妆发/锁服装/锁 3200K 光影，仅改动作终点姿态）\n终点姿态：${endPose.slice(0, 120)}\n预估费用：$0.04`,
        confirmText: "确认衍生尾帧 ($0.04)",
        cancelText: "取消",
        tone: "gold",
      });
      if (!okDerive) return;

      if (!state.cloudMode) {
        // 本地演示模式：直接合成一条真实的 frame_role='end' 变体供即时预览与锁定测试
        const existingEnds = state.variants.filter((x) => x.shot_id === shotId && x.frame_role === "end");
        const nextVer = existingEnds.reduce((m, x) => Math.max(m, Number(x.version || 0)), 0) + 1;
        const shotIdx = Math.max(0, projShots.findIndex((s) => s.id === shotId));
        const nextShot = projShots[shotIdx + 1];
        const nextShotVar = nextShot ? projVars.find((x) => x.shot_id === nextShot.id && x.r2_url) : null;
        const demoEndUrl = nextShotVar?.r2_url || liveInfo.thumbUrl;
        const newEndVar = {
          id: genId("var_end"),
          shot_id: shotId,
          project_id: activeProj.id,
          parent_variant_id: startVar?.id || "",
          version: nextVer,
          frame_role: "end",
          status: "candidate",
          qc_status: "ok",
          r2_url: demoEndUrl,
          prompt: `END FRAME derived from Start Frame: ${endPose}`,
          tweak_note: `基于首帧衍生尾帧：${endPose.slice(0, 40)}`,
          engine: "fal:flux-kontext",
          estimated_cost_usd: 0.04,
          created_by: state.user?.username || "chris",
          created_at: new Date().toISOString(),
        };
        state.variants.push(newEndVar);
        projVars.push(newEndVar);
        node.config = {
          ...(node.config || {}),
          end_variant_id: newEndVar.id,
          end_r2_url: newEndVar.r2_url,
          end_version: newEndVar.version,
          end_status: "candidate",
          has_end_frame: true,
          derive_end_pose: endPose,
        };
        gs.dirtyNodeIds.delete(node.id);
        if (gs.dirtyNodeIds.size === 0) gs.unsaved = false;
        saveLocalDemoStore();
        showToast(`演示模式：已基于首帧衍生尾帧 v${nextVer}，点击「★ 锁定尾帧」即可自动连线 FLF！`, "success");
        rerender();
        return;
      }

      const btn = hostEl.querySelector("#ngDeriveEndFrameBtn");
      if (btn) {
        btn.disabled = true;
        btn.textContent = "正在调用 Flux Kontext 衍生尾帧…";
      }
      try {
        await apiCall("/shots/derive-end-frame", "POST", {
          shot_id: shotId,
          source_variant_id: startVar?.id || undefined,
          end_pose_instruction: endPose,
          count: 1,
        });
        node.config.derive_end_pose = endPose;
        gs.dirtyNodeIds.delete(node.id);
        await persistGraph(activeProj, gs, true, hostEl);
        showToast("已提交 Flux Kontext 尾帧衍生任务，出图后将自动填入本镜尾帧槽位", "success");
        await refreshWorkspace(activeProj.id);
      } catch (err) {
        showToast(err.message || "衍生尾帧失败", "error");
      } finally {
        if (btn && btn.isConnected) {
          btn.disabled = false;
          btn.textContent = "✦ 基于首帧一键衍生尾帧（Flux Kontext）";
        }
      }
    });

    hostEl.querySelector("#ngMasterEngineSelect")?.addEventListener("change", (e) => {
      node.config.gen_engine = e.target.value;
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
      rerender();
    });

    hostEl.querySelector("#ngMasterCountSelect")?.addEventListener("change", (e) => {
      node.config.gen_count = Number(e.target.value) || 1;
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
      rerender();
    });

    hostEl.querySelector("#ngMasterSeedInput")?.addEventListener("input", (e) => {
      const v = e.target.value.trim();
      node.config.seed = v === "" ? null : Number(v);
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
    });

    hostEl.querySelector("#ngMasterShootoutToggle")?.addEventListener("change", (e) => {
      node.config.img_shootout = Boolean(e.target.checked);
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
      rerender();
    });

    hostEl.querySelector("#ngMasterPromptInput")?.addEventListener("input", (e) => {
      node.config.prompt = e.target.value;
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
    });

    hostEl.querySelector("#ngMasterAppendPresetBtn")?.addEventListener("click", () => {
      const sel = hostEl.querySelector("#ngMasterPresetSelect");
      const box = hostEl.querySelector("#ngMasterPromptInput");
      if (!sel || !box || !sel.value) return showToast("请先选择一条望舒母板预设词", "info");
      box.value = box.value.trim() ? `${box.value.trim()} ${sel.value}` : sel.value;
      node.config.prompt = box.value;
      gs.dirtyNodeIds.add(node.id);
      gs.unsaved = true;
      sel.value = "";
      showToast("已追加望舒预设词", "success");
    });

    hostEl.querySelector("#ngSubmitMasterGenBtn")?.addEventListener("click", async () => {
      const prompt = (hostEl.querySelector("#ngMasterPromptInput")?.value || "").trim();
      if (!prompt) return showToast("请输入分镜画面描述提示词", "error");

      const ciHits = checkBrandGuardrails(prompt);
      if (ciHits.length > 0) {
        return showToast(`提示词触发望舒品牌红线拦截：${ciHits.join("、")}`, "error");
      }

      const imgEngine = hostEl.querySelector("#ngMasterEngineSelect")?.value || node.config.gen_engine || "fal:flux-kontext-multi";
      const maxRefs = getProviderMaxRefImages(imgEngine, imgEngine === "fal:flux-kontext-multi" ? 4 : 1);
      const agg = aggregateIncomingRefsForMaster(node, gs, activeProj, projShots, projVars, projJobs, maxRefs);
      const live = resolveNodeLiveInfo(node, projShots, projVars, projJobs, gs, activeProj);
      const imageUrls = agg.cappedRefs.map((r) => r.url);
      if (imageUrls.length === 0 && live.r2Url) {
        imageUrls.push(live.r2Url);
      }

      const imgCount = Math.min(4, Math.max(1, Number(hostEl.querySelector("#ngMasterCountSelect")?.value || 1)));
      const seedRaw = (hostEl.querySelector("#ngMasterSeedInput")?.value || "").trim();
      const seed = seedRaw !== "" ? Number(seedRaw) : undefined;
      const shootout = Boolean(hostEl.querySelector("#ngMasterShootoutToggle")?.checked);
      const secondEngine = imgEngine === "fal:flux-kontext-multi" ? "fal:flux-kontext" : "fal:flux-kontext-multi";
      const shootoutProviders = shootout ? [imgEngine, secondEngine] : undefined;

      const unitCost = estimateModelCostUsd(imgEngine, 1);
      const totalCost = +((unitCost + (shootout ? estimateModelCostUsd(secondEngine, 1) : 0)) * imgCount).toFixed(2);
      const slotBreakdown = agg.bySlot
        .filter((s) => s.items.length > 0)
        .map((s) => `${s.label}(${s.items.reduce((acc, it) => acc + it.urls.length, 0)})`)
        .join(" + ");

      const okGen = await openStudioConfirm({
        title: shootout ? "确认发起双模型母板并发盲测" : "确认按 4 语义连线参考生成分镜母板",
        message: `分镜：${node.label}\n引擎：${shootout ? `${imgEngine} vs ${secondEngine}` : imgEngine}\n汇聚参考图：${imageUrls.length} 张（上限 ${maxRefs} 张）${slotBreakdown ? `\n来源端口：${slotBreakdown}` : ""}\n张数：${imgCount} 张${seed != null ? ` ｜ Seed: ${seed}` : ""}\n预估费用：$${totalCost.toFixed(2)}`,
        confirmText: `确认生成 ($${totalCost.toFixed(2)})`,
        cancelText: "取消",
        tone: "gold",
      });
      if (!okGen) return;

      node.config = {
        ...node.config,
        gen_engine: imgEngine,
        gen_count: imgCount,
        prompt,
        seed: seed ?? null,
        img_shootout: shootout,
      };

      if (!state.cloudMode) {
        gs.dirtyNodeIds.delete(node.id);
        if (gs.dirtyNodeIds.size === 0) gs.unsaved = false;
        showToast(`静态演示模式：已按 ${imgEngine} 汇聚 ${imageUrls.length} 张参考图，连接云端后即可直出 R2`, "info");
        return;
      }

      const btn = hostEl.querySelector("#ngSubmitMasterGenBtn");
      if (btn) {
        btn.disabled = true;
        btn.textContent = "正在提交云端多参考生图…";
      }
      try {
        const hasSkuEdge = agg.bySlot.some((s) => s.port === "sku" && s.items.length > 0);
        await apiCall("/generate", "POST", {
          provider_id: imgEngine,
          shootout_providers: shootoutProviders,
          project_id: activeProj.id,
          sku_id: activeProj.sku_id || "WS-LIP-001",
          shot_id: node.config?.shot_id || live.shot?.id || undefined,
          source_variant_id: live.entity?.id || node.ref_id || undefined,
          image_urls: imageUrls,
          prompt,
          count: imgCount,
          seed,
          aspect_ratio: activeProj.aspect_ratio || "9:16",
          include_product: hasSkuEdge,
        });
        gs.dirtyNodeIds.delete(node.id);
        await persistGraph(activeProj, gs, true, hostEl);
        showToast(
          shootout
            ? `已并发提交双模型母板盲测（汇聚 ${imageUrls.length} 张参考图）`
            : `已提交 ${imgEngine} 分镜母板生成（汇聚 ${imageUrls.length} 张参考图）`,
          "success"
        );
        await refreshWorkspace(activeProj.id);
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        if (btn && btn.isConnected) {
          btn.disabled = false;
          btn.textContent = `✦ 按连线参考生成 / 重绘母板 ($${totalCost.toFixed(2)})`;
        }
      }
    });

    hostEl.querySelector("#ngSafeRewriteBtn")?.addEventListener("click", async (e) => {
      const variantId = e.currentTarget.dataset.variantId;
      if (!variantId) return;
      if (!state.cloudMode) {
        return showToast("静态演示模式：云端模式下将自动以安全高定摄影词重绘并替换黑帧", "info");
      }
      const okRedraw = await openStudioConfirm({
        title: "确认安全化改写重绘黑帧母板",
        message: "系统将自动避开 Flux 安全过滤敏感词，并强制注入 EU-03 无沟圆润下巴护栏。\n预估费用：$0.05",
        confirmText: "确认重绘 ($0.05)",
        cancelText: "取消",
        tone: "crimson",
      });
      if (!okRedraw) return;

      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = "正在提交安全重绘…";
      try {
        await apiCall("/tweak", "POST", {
          variant_id: variantId,
          instruction:
            "Luxury cosmetics editorial 100mm macro close-up portrait, clean high-fashion studio composition, warm 3200K travertine sconce light, natural skin texture, Smooth, gently rounded natural chin with NO chin cleft and NO chin dimple.",
          safe_rewrite: true,
          count: 1,
        });
        showToast("已提交安全化改写重绘任务，出图后将自动刷新母板", "success");
        await refreshWorkspace(activeProj.id);
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        if (btn && btn.isConnected) {
          btn.disabled = false;
          btn.textContent = "✦ 一键安全化改写重绘";
        }
      }
    });
  }

  // -------------------- D. FCP 导出节点事件 --------------------
  if (node.node_type === "fcp_output") {
    hostEl.querySelectorAll("[data-ng-seq-move]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const edgeId = btn.dataset.ngSeqMove;
        const dir = Number(btn.dataset.dir);
        const seqEdges = gs.edges
          .filter((e) => e.target_node_id === node.id && e.edge_type === "sequence_next")
          .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
        const idx = seqEdges.findIndex((e) => e.id === edgeId);
        const swapIdx = idx + dir;
        if (idx < 0 || swapIdx < 0 || swapIdx >= seqEdges.length) return;
        const tmp = seqEdges[idx].sort_order;
        seqEdges[idx].sort_order = seqEdges[swapIdx].sort_order || swapIdx + 1;
        seqEdges[swapIdx].sort_order = tmp || idx + 1;
        // 归一化顺序编号
        seqEdges
          .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
          .forEach((ed, i) => {
            ed.sort_order = i + 1;
          });
        rerender();
        await persistGraph(activeProj, gs, true, hostEl);
      });
    });
  }
}

let spotlightClearTimer = null;

/**
 * 从「实时制作过程流」点击日志项后，高亮定位画布上对应的节点或连线并平滑居中视口
 */
export function focusGraphTarget(targetId, detail = {}) {
  const gs = state.graphState;
  if (!gs || !Array.isArray(gs.nodes) || gs.nodes.length === 0) return false;

  const candidates = [
    detail?.node_id,
    detail?.target_node_id,
    targetId,
    detail?.variant_id,
    detail?.job_id,
    detail?.source_node_id,
    detail?.edge_id,
  ].filter(Boolean);

  let foundNode = null;
  for (const cid of candidates) {
    foundNode = gs.nodes.find(
      (n) =>
        n.id === cid ||
        n.ref_id === cid ||
        (Array.isArray(n.config?.job_ids) && n.config.job_ids.includes(cid)) ||
        (n.ref_id &&
          (cid === `node_var_${n.ref_id}` ||
            cid === `node_master_${n.ref_id}` ||
            cid === `node_job_${n.ref_id}` ||
            cid === `node_${gs.projectId}_master_${n.ref_id}` ||
            cid === `node_${gs.projectId}_video_${n.ref_id}`))
    );
    if (foundNode) break;
  }

  if (!foundNode && detail?.shot_id) {
    foundNode = gs.nodes.find((n) => n.config?.shot_id === detail.shot_id);
  }

  const foundEdge =
    !foundNode && detail?.edge_id
      ? gs.edges.find((e) => e.id === detail.edge_id)
      : detail?.source_node_id && detail?.target_node_id
      ? gs.edges.find((e) => e.source_node_id === detail.source_node_id && e.target_node_id === detail.target_node_id)
      : null;

  if (!foundNode && foundEdge) {
    foundNode = gs.nodes.find((n) => n.id === foundEdge.target_node_id) || gs.nodes.find((n) => n.id === foundEdge.source_node_id);
  }

  if (!foundNode) return false;

  gs.selectedEdgeId = null;
  gs.selectedNodeId = foundNode.id;
  state.uiPrefs.graphInspectorOpen = true;
  state.spotlightTargetId = foundEdge ? foundEdge.id : foundNode.id;

  // 计算将目标节点平滑居中到画布舞台的 panX / panY
  const stage = document.getElementById("ngStage");
  const sw = stage?.clientWidth || 760;
  const sh = stage?.clientHeight || 620;
  gs.panX = Math.round(sw / 2 - (foundNode.pos_x + NODE_WIDTH / 2) * gs.zoom);
  gs.panY = Math.round(sh / 2 - (foundNode.pos_y + 115) * gs.zoom);

  if (spotlightClearTimer) clearTimeout(spotlightClearTimer);
  spotlightClearTimer = setTimeout(() => {
    state.spotlightTargetId = "";
    const hostEl = document.getElementById("videoNodeGraphHost");
    if (hostEl && state.videoViewMode === "graph") {
      hostEl.querySelectorAll(".is-spotlight").forEach((el) => el.classList.remove("is-spotlight"));
    }
  }, 4200);

  return true;
}

/**
 * Live 实时同步增量合并后端最新节点与连线（保留当前视角缩放、平移、选中状态，
 * 并在拖拽期间跳过覆盖、对 dirtyNodeIds 严格保留本地位置与未保存 Prompt 草稿）
 */
export function applyLiveGraphSnapshot(activeProj, srvNodes, srvEdges, srvRevision) {
  if (!activeProj || !Array.isArray(srvNodes) || srvNodes.length === 0) return [];
  const gs = state.graphState;
  if (!gs || gs.projectId !== activeProj.id) return [];

  if (gs.draggingNodeId) {
    gs.remoteUpdatePending = true;
    return [];
  }

  const localById = new Map(gs.nodes.map((n) => [n.id, n]));
  const prevById = new Map(gs.nodes.map((n) => [n.id, JSON.stringify(n.config || {}) + "|" + n.label]));
  const dirtyIds = gs.dirtyNodeIds instanceof Set ? gs.dirtyNodeIds : new Set();

  const nextNodes = srvNodes.map((raw) => {
    const n = normalizeServerNode(raw, activeProj.id);
    const local = localById.get(n.id);
    // 保留客户端已加载的多视角图集（避免轮询精简快照丢掉 portfolio）
    if (local?.config?.portfolio && (!n.config?.portfolio || n.config.portfolio.length === 0)) {
      n.config = { ...(n.config || {}), portfolio: local.config.portfolio };
    }
    if (dirtyIds.has(n.id) && local) {
      n.pos_x = local.pos_x;
      n.pos_y = local.pos_y;
      if (local.config) {
        const preservedKeys = [
          "prompt",
          "selected_urls",
          "shoot_mode",
          "engine",
          "shot_id",
          "duration",
          "seed",
          "shootout",
          "shootout_model",
          "camera_control",
          "cfg_scale",
          "negative_prompt",
          "frame_images",
          "performance_video_url",
          "aleph_source_video_url",
          "multi_shot",
          "generate_audio",
          "derive_end_pose",
          "gen_engine",
          "gen_count",
          "img_shootout",
          "_advOpen",
        ];
        const mergedCfg = { ...(n.config || {}) };
        for (const k of preservedKeys) {
          if (Object.prototype.hasOwnProperty.call(local.config, k)) {
            mergedCfg[k] = local.config[k];
          }
        }
        n.config = mergedCfg;
      }
    }
    return n;
  });
  const nextEdges = (Array.isArray(srvEdges) ? srvEdges : []).map((e, i) => normalizeServerEdge(e, activeProj.id, i));

  const changedIds = [];
  for (const n of nextNodes) {
    const sig = JSON.stringify(n.config || {}) + "|" + n.label;
    if (!prevById.has(n.id) || prevById.get(n.id) !== sig) {
      changedIds.push(n.id);
    }
  }

  gs.nodes = nextNodes;
  gs.edges = nextEdges;
  gs.loaded = true;
  gs.remoteUpdatePending = false;
  if (srvRevision != null && Number.isFinite(Number(srvRevision))) {
    gs.revision = Math.max(Number(gs.revision || 1), Number(srvRevision));
    state.graphRevision = gs.revision;
    if (activeProj) activeProj.graph_revision = gs.revision;
  }
  if (gs.selectedNodeId && !gs.nodes.some((n) => n.id === gs.selectedNodeId)) {
    gs.selectedNodeId = null;
    if (!gs.selectedEdgeId) state.uiPrefs.graphInspectorOpen = false;
  }
  if (gs.selectedEdgeId && !gs.edges.some((e) => e.id === gs.selectedEdgeId)) {
    gs.selectedEdgeId = null;
    if (!gs.selectedNodeId) state.uiPrefs.graphInspectorOpen = false;
  }
  return changedIds;
}



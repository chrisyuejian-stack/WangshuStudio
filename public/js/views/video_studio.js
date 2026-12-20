/**
 * 望舒 WangShu Creative OS v4.0 — 工作区 3：四阶段影棚与精剪交付中心 (4-Stage Cinema Studio)
 * 四大精简阶段（降低 50%+ 界面噪点）：
 *   ① 筹备 (prep)      ：结构化脚本 + 分镜清单表 + 多视角 @Element1/@Element2/@Image1 元素绑定卡
 *   ② 分镜 (storyboard)：干净横向首尾帧 [Start → End] 卡片网格 + 收纳式 ⋯ 菜单 + 衍生尾帧 / FLF 入口
 *   ③ 片场 (shoot)     ：全宽交互式视频节点画布 ⇄ 试演卡片（含 5帧QA/Smart Trim + 草稿一键 ↑ 升档终版）
 *   ④ 精剪交付 (finish)：3200K LUT 电影预览 + SeedVR2 一键统一 4K 超分 + 三轨时间轴（视频/L-Cut旁白/底噪）+ FCP 导出
 */

import { INITIAL_SEED } from "../demo_seed.js";
import {
  state,
  escHtml,
  statusMeta,
  takeRoleMeta,
  formatUsd,
  estimateClientCostUsd,
  getActiveSku,
  getSkuProjects,
  apiCall,
  showToast,
  refreshWorkspace,
  saveLocalDemoStore,
  appendLocalActivity,
  toCanvasSafeUrl,
  toThumbUrl,
  toPlayableVideoUrl,
  openStudioConfirm,
  openStudioForm,
  isUserEditingOrModalOpen,
  attachMediaHealthProbes,
  syncVideoViewMode,
  SHOT_MODE_META,
  getShotMode,
  getShotGazeMode,
  toProxyMediaUrl,
} from "../state.js";
import { renderVideoNodeGraph, focusGraphTarget, applyLiveGraphSnapshot } from "./video_node_graph.js";
import {
  renderVideoQaAndTrimHtml,
  mountVideoQaAndTrim,
  getJobTrimBounds,
} from "../video_qa_strip.js";
import { renderQrSvg } from "../qr_svg.js";
import {
  openSkuInpaintModal,
  renderBeforeAfterCompareHtml,
  bindBeforeAfterSliders,
} from "../inpaint_modal.js";

const ACTION_TYPE_LABELS = {
  storyboard_publish: "发布分镜",
  edge_connect: "连线衔接",
  edge_disconnect: "断开连线",
  batch_submit: "批量生成",
  image_ready: "分镜帧就绪",
  tweak_submit: "微调分镜帧",
  end_frame_derive: "衍生分镜尾帧",
  video_submit: "提交视频",
  video_ready: "视频就绪",
  video_upgrade: "升档终版",
  video_upscale: "4K 超分",
  audio_ready: "音频就绪",
  audio_offset: "调整 L-Cut 偏移",
  elements_update: "保存 @Element 绑定",
  take_selected: "选定主片",
  take_role_update: "切换片段角色",
  variant_locked: "定稿分镜帧",
  variant_status: "更新审片状态",
  human_override: "人工接管",
  ai_paused: "暂停/恢复 AI",
  graph_update: "更新节点图",
  shot_upsert: "更新分镜",
  shot_delete: "删除分镜",
  frame_extract: "截帧回流分镜帧",
};

const DRAFT_TIER_ENGINES = new Set(["runway:gen4_turbo", "fal:seedance-2.5-fast"]);
const FLF_RECOMMENDED_ENGINES = [
  "fal:veo3.1-flf",
  "fal:kling-o3-pro",
  "fal:seedance-2.5",
  "fal:kling-v3-pro",
  "runway:gen4.5",
  "runway:gen4_turbo",
  "fal:seedance-2.5-fast",
];

// 本地暂存筹备阶段编辑中的元素绑定（按 project_id 缓存）
const prepElementsDraftMap = new Map();
// 精剪交付阶段当前展开 Smart Trim 的 job_id
let finishExpandedTrimJobId = "";

// v4.5 三轨混合影棚：B 轨实拍默认 SOP、目标场景选择暂存与 3 帧抽检缓存
const DEFAULT_LIVE_SHOOT_SOP = [
  "纯色浅哑光桌面，避开杂乱反光",
  "9:16 竖屏固定支架，4K 30fps",
  "侧暖光方向与目标场景 SCN-01 一致",
  "手部与抽拉动作放慢 1.5 倍，拍摄 4–5 秒",
];
const shotSceneSelectionMap = new Map(); // shot_id -> scene r2_url
const live3FrameCache = new Map(); // videoUrl -> [{ label, dataUrl }]

function parseLiveGuideList(shot) {
  const raw = shot?.live_shoot_guide_json;
  if (!raw) return DEFAULT_LIVE_SHOOT_SOP;
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed.map((x) => (typeof x === "string" ? x : x?.text || x?.label || "")).filter(Boolean);
    }
    if (parsed && Array.isArray(parsed.checklist) && parsed.checklist.length > 0) {
      return parsed.checklist.map((x) => (typeof x === "string" ? x : x?.text || x?.label || "")).filter(Boolean);
    }
  } catch {}
  return DEFAULT_LIVE_SHOOT_SOP;
}

function getProjectSceneList() {
  const list = state.sceneAssets && state.sceneAssets.length > 0 ? state.sceneAssets : INITIAL_SEED.sceneAssets || [];
  return list.filter((sc) => sc && sc.r2_url);
}

function isInpaintedVariant(v) {
  if (!v) return false;
  const eng = String(v.engine || "");
  if (eng === "fal:gpt-image-2.6-edit" || eng === "fal:flux-2-pro-edit" || eng === "fal:flux-pro-fill") return true;
  if (/换物|真品参考|inpaint/i.test(String(v.tweak_note || ""))) return true;
  if (String(v.ref_urls_json || "").includes("/masks/")) return true;
  return false;
}

function extractRelightStrengthTag(job) {
  const p = parseLogDetail(job?.params_json);
  const strength = String(p?.relight_strength || "").toLowerCase();
  if (strength === "subtle") return { id: "subtle", label: "轻度重打光", cls: "ws-badge-gold" };
  if (strength === "scene_swap") return { id: "scene_swap", label: "深度换景", cls: "ws-badge-crimson" };
  const txt = `${job?.prompt || ""} ${job?.tweak_note || ""}`.toLowerCase();
  if (/(subtle|轻度重打光|religh?t only)/.test(txt)) return { id: "subtle", label: "轻度重打光", cls: "ws-badge-gold" };
  if (/(scene_swap|深度换景|replace background|scene swap)/.test(txt)) {
    return { id: "scene_swap", label: "深度换景", cls: "ws-badge-crimson" };
  }
  return null;
}

function closeQrModal() {
  const existing = document.getElementById("wsQrModal");
  if (existing) {
    if (existing._timer) clearInterval(existing._timer);
    if (existing._onKey) window.removeEventListener("keydown", existing._onKey);
    existing.remove();
  }
}

async function openMobileQrUploadModal(activeProj, shot) {
  closeQrModal();
  let uploadUrl = "";
  let expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

  if (state.cloudMode) {
    try {
      const res = await apiCall("/shots/live-upload-token", "POST", {
        project_id: activeProj.id,
        shot_id: shot.id,
      });
      uploadUrl =
        res.upload_url ||
        `${window.location.origin}/mobile-upload.html?token=${encodeURIComponent(res.token || "")}`;
      if (res.expires_at) expiresAt = res.expires_at;
    } catch (err) {
      return showToast(`生成手机直传二维码失败：${err.message}`, "error");
    }
  } else {
    const demoTok = "demo_" + Date.now().toString(16) + "a1b2c3d4e5f6";
    uploadUrl = `${window.location.origin}/mobile-upload.html?token=${demoTok}`;
  }

  let svgHtml = "";
  try {
    svgHtml = renderQrSvg(uploadUrl, { size: 224, fg: "#151210", bg: "#F4EBDE", quietZone: 3 });
  } catch (err) {
    return showToast(`二维码生成失败：${err.message}`, "error");
  }

  const modal = document.createElement("div");
  modal.id = "wsQrModal";
  modal.className = "backdrop-overlay";
  modal.style.zIndex = "82";
  modal.innerHTML = `
    <div class="modal-center ws-qr-modal-box stack-md" role="dialog" aria-modal="true" aria-label="手机扫码直传实拍原片">
      <div class="flex-row justify-between">
        <div class="flex-row" style="gap:8px;">
          <span class="ws-badge ws-badge-crimson">B 实拍融合</span>
          <h3 style="font-size:16px;margin:0;" class="text-gold">${escHtml(shot.code)} · 手机扫码直传</h3>
        </div>
        <button type="button" id="wsQrCloseBtn" class="ws-btn ws-btn-sm ws-btn-ghost">关闭 ✕</button>
      </div>
      <div class="ws-qr-svg-frame">${svgHtml}</div>
      <div class="stack-xs" style="text-align:center;">
        <div class="text-xs text-ivory" style="font-weight:600;">使用手机相机扫码，即可免登录直传实拍 MP4/MOV</div>
        <div class="text-xxs text-muted">
          安全令牌 15 分钟内有效 · 剩余 <span id="wsQrCountdown" class="mono text-gold">15:00</span> · 上传后电脑端 5 秒内自动同步
        </div>
      </div>
      <div class="flex-row flex-wrap" style="gap:8px;justify-content:center;">
        <button type="button" id="wsQrCopyLinkBtn" class="ws-btn ws-btn-sm ws-btn-gold">📋 复制手机直传链接</button>
        <a href="${escHtml(uploadUrl)}" target="_blank" rel="noopener" class="ws-btn ws-btn-sm ws-btn-surface">↗ 新标签页预览</a>
      </div>
      ${!state.cloudMode ? `<div class="text-xxs text-muted" style="text-align:center;">演示模式提示：接入云端 D1/R2 后手机扫码即可真实上传。</div>` : ""}
    </div>
  `;
  document.body.appendChild(modal);

  const targetMs = Date.parse(expiresAt) || Date.now() + 15 * 60 * 1000;
  const tick = () => {
    const el = modal.querySelector("#wsQrCountdown");
    if (!el) return;
    const left = Math.max(0, Math.floor((targetMs - Date.now()) / 1000));
    const mm = String(Math.floor(left / 60)).padStart(2, "0");
    const ss = String(left % 60).padStart(2, "0");
    el.textContent = left > 0 ? `${mm}:${ss}` : "已过期";
  };
  tick();
  modal._timer = setInterval(tick, 1000);
  modal._onKey = (e) => {
    if (e.key === "Escape") closeQrModal();
  };
  window.addEventListener("keydown", modal._onKey);

  modal.querySelector("#wsQrCloseBtn")?.addEventListener("click", closeQrModal);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) closeQrModal();
  });
  modal.querySelector("#wsQrCopyLinkBtn")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(uploadUrl);
      showToast("已复制手机直传链接，可直接微信/AirDrop 发给拍摄手机", "success");
    } catch {
      const ta = document.createElement("textarea");
      ta.value = uploadUrl;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      showToast("已复制手机直传链接", "success");
    }
  });
}

function readLocalVideoDuration(file) {
  return new Promise((resolve) => {
    const objUrl = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.preload = "metadata";
    v.muted = true;
    const done = (dur) => {
      URL.revokeObjectURL(objUrl);
      resolve(Number.isFinite(dur) && dur > 0 ? Math.round(dur * 100) / 100 : 0);
    };
    v.onloadedmetadata = () => done(v.duration);
    v.onerror = () => done(0);
    setTimeout(() => done(0), 2500);
    v.src = objUrl;
  });
}

async function uploadDesktopLivePlate(activeProj, shot, file) {
  if (!file || !activeProj || !shot) return;
  if (!/^video\//i.test(file.type) && !/\.(mp4|mov|webm|m4v)$/i.test(file.name || "")) {
    return showToast("请选择 MP4 / MOV / WebM 格式的实拍视频文件", "error");
  }
  const durationSec = await readLocalVideoDuration(file);

  if (!state.cloudMode) {
    const localUrl = URL.createObjectURL(file);
    shot.live_plate_r2_url = localUrl;
    saveLocalDemoStore();
    showToast(`演示模式：已载入 ${shot.code} 实拍原片（${file.name}${durationSec ? ` · ${durationSec.toFixed(1)}s` : ""}）`, "success");
    rerenderPreservingScroll();
    return;
  }

  showToast(`正在上传 ${shot.code} 实拍原片（${file.name}）至云端 R2…`, "info");
  try {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("project_id", activeProj.id);
    fd.append("shot_id", shot.id);
    if (durationSec > 0) fd.append("duration_sec", String(durationSec));
    const headers = {};
    if (state.token) headers["Authorization"] = `Bearer ${state.token}`;
    const resp = await fetch(`${window.location.origin}/api/shots/upload-live-plate`, {
      method: "POST",
      headers,
      body: fd,
    });
    let data = {};
    try {
      data = await resp.json();
    } catch {
      data = {};
    }
    if (!resp.ok || data.ok === false) {
      throw new Error(data.error || `上传失败 (HTTP ${resp.status})`);
    }
    if (data.r2_url) shot.live_plate_r2_url = data.r2_url;
    state.graphState = null;
    showToast(`✓ ${shot.code} 实拍原片已上传归档 R2，已生成首/中/尾 3 帧透视核对条`, "success");
    await refreshWorkspace(activeProj.id);
  } catch (err) {
    showToast(`上传实拍原片失败：${err.message}`, "error");
  }
}

async function extractLivePlate3Frames(rawUrl) {
  if (!rawUrl) return [];
  if (live3FrameCache.has(rawUrl)) return live3FrameCache.get(rawUrl);

  return new Promise((resolve) => {
    const vid = document.createElement("video");
    vid.crossOrigin = "anonymous";
    vid.muted = true;
    vid.playsInline = true;
    vid.preload = "auto";
    const srcUrl = rawUrl.startsWith("blob:") ? rawUrl : toPlayableVideoUrl(rawUrl);
    const out = [];
    const labels = ["首帧", "中帧", "尾帧"];
    const ratios = [0.08, 0.5, 0.9];
    let finished = false;
    const cleanup = (frames) => {
      if (finished) return;
      finished = true;
      vid.src = "";
      vid.load?.();
      if (frames.length > 0) live3FrameCache.set(rawUrl, frames);
      resolve(frames);
    };
    const timer = setTimeout(() => cleanup(out), 9000);

    vid.onloadedmetadata = async () => {
      const dur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : 4;
      const vw = vid.videoWidth || 360;
      const vh = vid.videoHeight || 640;
      const cw = 144;
      const ch = Math.max(80, Math.round((cw * vh) / vw));
      const canvas = document.createElement("canvas");
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext("2d");

      const seekTo = (t) =>
        new Promise((res) => {
          const onSeeked = () => res(true);
          vid.addEventListener("seeked", onSeeked, { once: true });
          setTimeout(() => res(false), 1800);
          try {
            vid.currentTime = Math.max(0.05, Math.min(dur - 0.05, t));
          } catch {
            res(false);
          }
        });

      for (let i = 0; i < ratios.length; i++) {
        await seekTo(dur * ratios[i]);
        try {
          ctx.drawImage(vid, 0, 0, cw, ch);
          out.push({ label: labels[i], timeSec: +(dur * ratios[i]).toFixed(1), dataUrl: canvas.toDataURL("image/jpeg", 0.72) });
        } catch {
          // 跨域兜底跳过
        }
      }
      clearTimeout(timer);
      cleanup(out);
    };
    vid.onerror = () => {
      clearTimeout(timer);
      cleanup([]);
    };
    vid.src = srcUrl;
  });
}

function mountLivePlate3FrameStrips(rootEl) {
  if (!rootEl) return;
  rootEl.querySelectorAll("[data-live-3frame-url]").forEach((strip) => {
    const rawUrl = strip.dataset.live3frameUrl || "";
    if (!rawUrl || strip.dataset.framesLoaded === "1") return;
    strip.dataset.framesLoaded = "1";

    const renderFrames = (frames) => {
      if (!strip.isConnected) return;
      if (!frames || frames.length === 0) {
        strip.innerHTML = `<div class="text-xxs text-muted" style="grid-column:1/-1;text-align:center;padding:8px 4px;">点击上方视频播放即可核对实拍透视</div>`;
        return;
      }
      strip.innerHTML = frames
        .map(
          (f) => `
          <div class="ws-live-3frame-cell">
            <img src="${f.dataUrl}" alt="${escHtml(f.label)}" />
            <span>${escHtml(f.label)} · ${f.timeSec}s</span>
          </div>`
        )
        .join("");
    };

    if (live3FrameCache.has(rawUrl)) {
      renderFrames(live3FrameCache.get(rawUrl));
    } else {
      extractLivePlate3Frames(rawUrl).then(renderFrames).catch(() => {});
    }
  });
}

async function updateShotModeAndGaze(activeProj, shot, patch = {}) {
  if (!activeProj || !shot) return;
  const nextMode = patch.shot_mode || getShotMode(shot);
  const nextGaze = patch.gaze_mode || getShotGazeMode(shot);
  const prevMode = shot.shot_mode;
  const prevGaze = shot.gaze_mode;

  // 乐观更新
  shot.shot_mode = nextMode;
  shot.gaze_mode = nextGaze;
  const modeMeta = SHOT_MODE_META[nextMode] || SHOT_MODE_META.ai_story;
  const gazeLabel = nextGaze === "direct" ? "直视定场" : "非直视";

  if (!state.cloudMode) {
    saveLocalDemoStore();
    rerenderPreservingScroll();
    showToast(`已将 ${shot.code} 切换为「${modeMeta.label} · ${gazeLabel}」`, "success");
    return;
  }

  rerenderPreservingScroll();
  try {
    const res = await apiCall("/shots/mode", "POST", {
      shot_id: shot.id,
      project_id: activeProj.id,
      shot_mode: nextMode,
      gaze_mode: nextGaze,
      live_shoot_guide_json: patch.live_shoot_guide_json ?? shot.live_shoot_guide_json ?? null,
    });
    if (res?.shot) {
      Object.assign(shot, res.shot);
    }
    state.graphState = null;
    showToast(`已更新 ${shot.code}：${modeMeta.label} · ${gazeLabel}`, "success");
    rerenderPreservingScroll();
  } catch (err) {
    shot.shot_mode = prevMode;
    shot.gaze_mode = prevGaze;
    rerenderPreservingScroll();
    showToast(`更新分镜轨道模式失败：${err.message}`, "error");
  }
}

function parseLogDetail(raw) {
  if (!raw) return {};
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function formatClockTime(iso) {
  if (!iso) return "--:--:--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(11, 19) || "--:--:--";
  return d.toTimeString().slice(0, 8);
}

function formatActionTypeLabel(actionType) {
  const key = String(actionType || "").trim();
  return ACTION_TYPE_LABELS[key] || (key ? "协同动态" : "系统动态");
}

function isActiveJobStatus(status) {
  return status === "QUEUED" || status === "RUNNING" || status === "WAITING_ANCHOR";
}

function isUpscaleJob(job) {
  const jt = String(job?.job_type || "");
  const eng = String(job?.engine || "");
  return jt === "video_upscale" || eng === "fal:seedvr2-upscaler";
}

function isVideoJob(job) {
  if (isUpscaleJob(job)) return false;
  const jt = String(job?.job_type || "");
  const eng = String(job?.engine || "");
  return (
    jt === "live_footage" ||
    eng === "live:camera" ||
    jt.startsWith("runway") ||
    jt === "video_i2v" ||
    jt === "video_flf" ||
    jt === "video_extend" ||
    jt === "video_v2v" ||
    eng.startsWith("runway:") ||
    eng.includes("kling") ||
    eng.includes("veo") ||
    eng.includes("seedance") ||
    eng.includes("extend")
  );
}

function isAudioJob(job) {
  const jt = String(job?.job_type || "");
  const eng = String(job?.engine || "");
  const out = String(job?.output_r2_url || "");
  return jt === "audio_gen" || eng.startsWith("elevenlabs:") || /\.(mp3|wav|m4a)(\?|$)/i.test(out);
}

function isSucceededVideoTake(job) {
  if (isUpscaleJob(job)) return false;
  const u = String(job?.output_r2_url || "");
  return (
    job?.status === "SUCCEEDED" &&
    Boolean(u) &&
    (/\.(mp4|mov|webm)(\?|$)/i.test(u) || u.startsWith("blob:"))
  );
}

function isDraftTierJob(job) {
  const eng = String(job?.engine || "");
  if (DRAFT_TIER_ENGINES.has(eng)) return true;
  const p = (state.providers || []).find((x) => x.id === eng);
  return Boolean(p?.isDraftTier);
}

function jobStatusText(status) {
  switch (status) {
    case "QUEUED":
      return "排队中…";
    case "RUNNING":
      return "生成中…";
    case "WAITING_ANCHOR":
      return "等待首镜锚点…";
    case "SUCCEEDED":
      return "已完成";
    case "FAILED":
      return "生成失败";
    default:
      return String(status || "处理中…");
  }
}

function resolveHumanNodeLabel(rawId) {
  const id = String(rawId || "").trim();
  if (!id) return "";
  const nodes = state.graphState?.nodes || [];
  const matchedNode = nodes.find((n) => n.id === id || n.ref_id === id);
  if (matchedNode?.label) return matchedNode.label;

  const matchedVar = (state.variants || []).find(
    (v) => id === v.id || id.endsWith(`_${v.id}`) || id === `node_var_${v.id}` || id === `node_master_${v.id}`
  );
  if (matchedVar) return `${matchedVar.shot_code || "母板"} v${matchedVar.version}`;

  const matchedJob = (state.jobs || []).find(
    (j) => id === j.id || id.endsWith(`_${j.id}`) || id === `node_job_${j.id}`
  );
  if (matchedJob) return `${matchedJob.shot_code || "视频"} (${matchedJob.engine || "视频节点"})`;

  if (id.includes("_fcp")) return "FCP 导出节点";
  if (id.includes("_model_")) return `模特节点 (${id.split("_model_")[1] || "签约模特"})`;
  if (id.includes("_sku_")) return "产品参考节点";
  if (id.includes("_audio_")) return "音频轨节点";
  if (id.includes("_video_") || id.includes("_vid_")) return "视频衔接节点";
  if (id.includes("_master_")) return "视觉母板节点";
  if (id.startsWith("node_")) return "画布节点";
  return id;
}

function humanizeActivitySummary(summary) {
  const txt = String(summary || "");
  if (!txt) return "";
  return txt.replace(/\bnode_[A-Za-z0-9_-]+\b/g, (token) => `「${resolveHumanNodeLabel(token)}」`);
}

function rerenderPreservingScroll() {
  const y = window.scrollY || 0;
  renderVideoStudio();
  try {
    window.scrollTo({ top: y, behavior: "instant" });
  } catch {
    window.scrollTo(0, y);
  }
}

function renderLivePendingBannerHtml() {
  if (!state.uiPrefs?.pendingLiveUpdate) return "";
  const msg = state.uiPrefs.pendingLiveSummary || "远端有新进展 · 点击同步最新画面";
  return `
    <div class="ws-live-pending-banner" id="videoLivePendingBanner">
      <span>✦ ${escHtml(msg)}</span>
      <button type="button" class="ws-btn ws-btn-gold ws-btn-sm" id="applyPendingLiveBtn">同步最新画面</button>
    </div>
  `;
}

function mountLivePendingBannerInPlace() {
  const host = document.getElementById("videoLivePendingHost");
  if (!host) return;
  host.innerHTML = renderLivePendingBannerHtml();
  host.querySelector("#applyPendingLiveBtn")?.addEventListener("click", () => {
    state.uiPrefs.pendingLiveUpdate = false;
    state.uiPrefs.pendingLiveSummary = "";
    rerenderPreservingScroll();
  });
}

function renderGeneratingCardHtml(job) {
  const stTxt = jobStatusText(job.status);
  const kindLabel = isVideoJob(job) ? "🎬 视频生成中" : "✦ 分镜帧生成中";
  const promptSnippet = String(job.prompt || "云端正在渲染中，完成后自动入库并刷新画面…");
  return `
    <div class="ws-generating-card">
      <div class="flex-row justify-between flex-wrap" style="gap:6px;">
        <span class="ws-badge ws-badge-gold">${kindLabel}</span>
        <span class="ws-badge ws-badge-warn">${escHtml(stTxt)}</span>
      </div>
      <div class="text-xs text-ivory" style="font-weight:600;">引擎：${escHtml(job.engine || "云端 AI 引擎")}</div>
      <div class="ws-generating-bar"></div>
      <div class="text-xxs text-muted line-clamp-2">${escHtml(promptSnippet)}</div>
    </div>`;
}

function getShotFrameSlots(shot, allShotVars) {
  const startVars = allShotVars.filter((v) => (v.frame_role || "start") !== "end");
  const endVars = allShotVars.filter((v) => v.frame_role === "end");
  const lockedStart =
    (shot?.locked_start_variant_id && startVars.find((v) => v.id === shot.locked_start_variant_id)) ||
    startVars.find((v) => v.status === "locked") ||
    null;
  const activeStart =
    lockedStart || [...startVars].sort((a, b) => Number(b.version || 0) - Number(a.version || 0))[0] || null;
  const lockedEnd =
    (shot?.locked_end_variant_id && endVars.find((v) => v.id === shot.locked_end_variant_id)) ||
    endVars.find((v) => v.status === "locked") ||
    null;
  const activeEnd =
    lockedEnd || [...endVars].sort((a, b) => Number(b.version || 0) - Number(a.version || 0))[0] || null;
  const hasLockedFlfPair = Boolean(lockedStart && lockedEnd);
  return { startVars, endVars, lockedStart, activeStart, lockedEnd, activeEnd, hasLockedFlfPair };
}

/**
 * 解析项目级 @Element1 / @Element2 / @Image1 多视角元素绑定及候选图库
 */
function getElementCandidatePools(activeProj) {
  const modelCode = activeProj?.model_id || "EU-03";
  const skuId = activeProj?.sku_id || "WS-LIP-001";

  // 1. 模特候选视角
  const modelPool = [];
  const seenM = new Set();
  const pushM = (url, title) => {
    const u = String(url || "").trim();
    if (!u || seenM.has(u)) return;
    seenM.add(u);
    modelPool.push({ url: u, title: title || "模特视角" });
  };
  const modelObj = (state.models || []).find((m) => m.code === modelCode);
  if (modelObj?.angles_json) {
    try {
      const ang = typeof modelObj.angles_json === "string" ? JSON.parse(modelObj.angles_json) : modelObj.angles_json;
      Object.entries(ang || {}).forEach(([k, u]) => pushM(u, k));
    } catch {}
  }
  if (modelObj?.primary_r2_url) pushM(modelObj.primary_r2_url, `${modelCode} 主锚点`);
  if (modelCode === "EU-03" && Array.isArray(INITIAL_SEED.demoPortfolios?.model_EU03)) {
    INITIAL_SEED.demoPortfolios.model_EU03.forEach((item) => pushM(item.url, item.title || item.code));
  }

  // 2. SKU 候选参考图
  const skuPool = [];
  const seenS = new Set();
  const pushS = (url, title) => {
    const u = String(url || "").trim();
    if (!u || seenS.has(u)) return;
    seenS.add(u);
    skuPool.push({ url: u, title: title || "产品参考" });
  };
  (state.skuAssets || [])
    .filter((a) => a.sku_id === skuId)
    .forEach((a) => pushS(a.r2_url, a.title || a.sub_key));
  if (skuId === "WS-LIP-001" && Array.isArray(INITIAL_SEED.demoPortfolios?.sku_WSLIP001)) {
    INITIAL_SEED.demoPortfolios.sku_WSLIP001.forEach((item) => pushS(item.url, item.title || item.code));
  }

  // 3. 场景候选图
  const scenePool = [];
  const seenSc = new Set();
  const pushSc = (url, title) => {
    const u = String(url || "").trim();
    if (!u || seenSc.has(u)) return;
    seenSc.add(u);
    scenePool.push({ url: u, title: title || "场景参考" });
  };
  const scenes = (state.sceneAssets && state.sceneAssets.length > 0 ? state.sceneAssets : INITIAL_SEED.sceneAssets) || [];
  scenes.forEach((sc) => pushSc(sc.r2_url, sc.title || sc.scene_code));

  return { model: modelPool, sku: skuPool, scene: scenePool };
}

function getProjectElementsState(activeProj) {
  if (!activeProj) return [];
  if (prepElementsDraftMap.has(activeProj.id)) {
    return prepElementsDraftMap.get(activeProj.id);
  }
  const pools = getElementCandidatePools(activeProj);
  let parsed = [];
  if (activeProj.elements_json) {
    try {
      const raw =
        typeof activeProj.elements_json === "string"
          ? JSON.parse(activeProj.elements_json)
          : activeProj.elements_json;
      if (Array.isArray(raw)) parsed = raw;
    } catch {}
  }

  const defaults = [
    {
      tag: "@Element1",
      role: "model",
      label: `${activeProj.model_id || "EU-03"}（签约模特多视角）`,
      urls: pools.model.slice(0, 3).map((x) => x.url),
    },
    {
      tag: "@Element2",
      role: "sku",
      label: `${activeProj.sku_id || "WS-LIP-001"}（官方白底与手持尺度）`,
      urls: pools.sku.slice(0, 3).map((x) => x.url),
    },
    {
      tag: "@Image1",
      role: "scene",
      label: "SCN-01 暖洞石剧院前厅",
      urls: pools.scene.slice(0, 2).map((x) => x.url),
    },
  ];

  const merged =
    parsed.length > 0
      ? parsed.map((el, idx) => ({
          tag: String(el.tag || defaults[idx]?.tag || `@Element${idx + 1}`),
          role: String(el.role || defaults[idx]?.role || "scene"),
          label: String(el.label || defaults[idx]?.label || "参考元素"),
          urls: Array.isArray(el.urls) ? [...el.urls] : [],
        }))
      : defaults;

  prepElementsDraftMap.set(activeProj.id, merged);
  return merged;
}

// ==================== 右侧可折叠「实时制作过程流」抽屉（内含 Live 5s 自动同步开关） ====================

function renderDirectorActivityFeedHtml(activeProj) {
  const allLogs = (state.activityLogs || []).filter((l) => !l.project_id || l.project_id === activeProj.id);
  const filtered = allLogs.filter((l) => {
    const isAi = l.actor === "ai-director" || l.actor === "ai-pipeline" || String(l.actor || "").startsWith("ai-");
    if (state.activityFilter === "ai") return isAi;
    if (state.activityFilter === "human") return !isAi;
    return true;
  });

  return `
    <aside class="director-feed-drawer" id="directorActivityDrawer">
      <div class="director-feed-header">
        <div class="flex-row justify-between">
          <div class="flex-row" style="gap:7px;">
            <span class="live-dot" style="background:${state.liveMonitorEnabled ? "#4ADE80" : "#6E655E"};"></span>
            <h4 style="font-size:13.5px;color:var(--ws-gold);margin:0;">实时制作过程流</h4>
            <span class="ws-badge" style="font-size:10px;padding:1px 6px;">${filtered.length}</span>
          </div>
          <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" id="collapseActivityDrawerBtn" title="收起过程流抽屉" style="padding:2px 7px;">收起 ✕</button>
        </div>

        <div class="flex-row justify-between flex-wrap" style="gap:6px;">
          <button type="button" id="toggleLiveMonitorBtn" class="live-pill-btn ${state.liveMonitorEnabled ? "is-live" : ""}" style="padding:3px 9px;font-size:11px;" title="每 5 秒静默增量同步 AI 导演最新进展">
            <span class="live-dot"></span>
            <span>${state.liveMonitorEnabled ? "Live 5s 自动同步" : "Live 已暂停"}</span>
          </button>
          <span class="text-xxs text-muted">${state.liveLastSyncedAt ? `同步 ${formatClockTime(state.liveLastSyncedAt)}` : "每 5s 自动同步"}</span>
        </div>

        <div class="flex-row" style="gap:4px;">
          ${[
            ["all", "全部"],
            ["ai", "🤖 AI 导演"],
            ["human", "✋ 主理人"],
          ]
            .map(
              ([val, lbl]) => `
              <button type="button" data-feed-filter="${val}" class="ws-btn ws-btn-sm ${
                state.activityFilter === val ? "ws-btn-gold" : "ws-btn-ghost"
              }" style="padding:3px 8px;font-size:11px;">${lbl}</button>`
            )
            .join("")}
        </div>
      </div>

      <div class="director-feed-list" id="directorFeedList">
        ${
          filtered.length === 0
            ? `<div class="text-xs text-muted" style="text-align:center;padding:28px 12px;">
                暂无制作过程记录。<br/>当 AI 导演推送分镜、连线或主理人定稿/改词时，每一步将在此实时滚动呈现。
              </div>`
            : filtered
                .map((log) => {
                  const detail = parseLogDetail(log.detail_json);
                  const isAi =
                    log.actor === "ai-director" ||
                    log.actor === "ai-pipeline" ||
                    String(log.actor || "").startsWith("ai-");
                  const aiLabel = String(log.actor || "").startsWith("ai-mcp:")
                    ? `🤖 AI (${log.actor.slice(7)})`
                    : "🤖 AI 导演";
                  const isHumanOverride =
                    log.action_type === "human_override" ||
                    log.action_type === "ai_paused" ||
                    Number(detail.manual_override || 0) === 1;
                  const badgeHtml = isAi
                    ? `<span class="ws-badge badge-ai-actor" style="font-size:10px;padding:1px 6px;">${escHtml(aiLabel)}</span>`
                    : isHumanOverride
                    ? `<span class="ws-badge badge-human-override" style="font-size:10px;padding:1px 6px;">✋ 主理人接管</span>`
                    : `<span class="ws-badge ws-badge-gold" style="font-size:10px;padding:1px 6px;">👤 ${escHtml(log.actor || "主理人")}</span>`;

                  const canLocate = Boolean(
                    detail.node_id ||
                      detail.target_node_id ||
                      detail.variant_id ||
                      detail.job_id ||
                      detail.edge_id ||
                      (log.target_type && log.target_type !== "project" && log.target_id)
                  );
                  const actionLabel = formatActionTypeLabel(log.action_type);
                  const metaBits = [
                    actionLabel,
                    detail.model ? `模型: ${detail.model}` : "",
                    detail.seed !== undefined && detail.seed !== null ? `Seed: ${detail.seed}` : "",
                    detail.duration_sec ? `耗时: ${detail.duration_sec}s` : "",
                    detail.estimated_cost_usd ? `预估: ${formatUsd(detail.estimated_cost_usd)}` : "",
                  ].filter(Boolean);
                  const nodeRefs = [
                    detail.source_node_id ? `源节点: ${resolveHumanNodeLabel(detail.source_node_id)}` : "",
                    detail.target_node_id ? `目标节点: ${resolveHumanNodeLabel(detail.target_node_id)}` : "",
                    detail.node_id && detail.node_id !== detail.target_node_id
                      ? `节点: ${resolveHumanNodeLabel(detail.node_id)}`
                      : "",
                    detail.parent_variant_id ? `父版本: ${resolveHumanNodeLabel(detail.parent_variant_id)}` : "",
                  ].filter(Boolean);

                  const cleanSummary = humanizeActivitySummary(log.summary);

                  return `
                    <div class="feed-item-card ${isAi ? "is-ai" : isHumanOverride ? "is-human-override" : ""}">
                      <div class="flex-row justify-between flex-wrap" style="gap:4px;">
                        ${badgeHtml}
                        <span class="text-xxs text-muted mono">${formatClockTime(log.created_at)}</span>
                      </div>
                      <div class="feed-item-summary" data-locate-log="${escHtml(log.id)}" title="${canLocate ? "点击高亮定位画布对应节点/连线" : ""}">
                        ${escHtml(cleanSummary)}
                      </div>
                      <div class="flex-row justify-between flex-wrap" style="gap:4px;">
                        <span class="text-xxs text-muted">${escHtml(metaBits.slice(0, 2).join(" · "))}</span>
                        ${
                          canLocate
                            ? `<button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-locate-log="${escHtml(log.id)}" style="padding:2px 7px;font-size:10.5px;color:var(--ws-gold);">🎯 定位节点</button>`
                            : ""
                        }
                      </div>
                      ${
                        detail.prompt || metaBits.length > 1 || nodeRefs.length > 0
                          ? `<details class="feed-item-details">
                              <summary>展开提示词 / 种子 / 成本</summary>
                              ${
                                metaBits.length > 0
                                  ? `<div style="margin-top:5px;color:var(--ws-gold);">${escHtml(metaBits.join(" ｜ "))}</div>`
                                  : ""
                              }
                              ${
                                nodeRefs.length > 0
                                  ? `<div style="margin-top:4px;font-size:10.5px;color:var(--ws-ivory-muted);">${escHtml(nodeRefs.join(" · "))}</div>`
                                  : ""
                              }
                              ${
                                detail.prompt
                                  ? `<div class="feed-detail-prompt">${escHtml(detail.prompt)}</div>`
                                  : ""
                              }
                            </details>`
                          : ""
                      }
                    </div>`;
                })
                .join("")
        }
      </div>
    </aside>
  `;
}

// ==================== Stage ① 筹备（Prep）：结构化脚本 + 分镜清单表 + @Element 元素绑定卡 ====================

function renderPrepStageHtml(activeProj, projShots) {
  const elements = getProjectElementsState(activeProj);
  const pools = getElementCandidatePools(activeProj);
  const totalSec = projShots.reduce((acc, s) => acc + Number(s.edit_duration || 3.2), 0);
  const hasScriptDraft = Boolean(
    state.prepScriptDraftMap && Object.prototype.hasOwnProperty.call(state.prepScriptDraftMap, activeProj.id)
  );
  const prepScriptValue = hasScriptDraft
    ? state.prepScriptDraftMap[activeProj.id]
    : (activeProj.script_body ?? "");

  return `
    <div class="ws-prep-grid">
      <!-- 左栏：结构化脚本 + 紧凑分镜清单表 -->
      <div class="stack-md" style="min-width:0;">
        <div class="ws-panel stack-sm">
          <div class="flex-row justify-between flex-wrap" style="gap:8px;">
            <div>
              <h3 style="font-size:15px;margin:0;" class="text-gold">① 结构化拍摄脚本与美学基调</h3>
              <div class="flex-row flex-wrap text-xxs text-muted" style="margin-top:4px;gap:8px;">
                <span class="ws-badge ws-badge-crimson">SKU: ${escHtml(activeProj.sku_id || "WS-LIP-001")}</span>
                <span class="ws-badge">模特: ${escHtml(activeProj.model_id || "EU-03")}</span>
                <span class="ws-badge">${escHtml(activeProj.aspect_ratio || "9:16")}</span>
                <span class="ws-badge ws-badge-gold">共 ${projShots.length} 镜 · 约 ${totalSec.toFixed(1)}s</span>
              </div>
            </div>
            <div class="flex-row" style="gap:6px;">
              <span id="prepScriptDraftBadge" class="ws-badge ws-badge-warn ${hasScriptDraft ? "" : "hidden"}" style="font-size:10.5px;">未保存草稿</span>
              <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" id="savePrepScriptBtn">保存脚本正文</button>
            </div>
          </div>
          <textarea id="prepScriptTextarea" rows="4" class="ws-textarea" placeholder="输入望舒微电影/广告结构化脚本、光影色温（3200K 暖洞石）与镜号流转...">${escHtml(prepScriptValue)}</textarea>
        </div>

        <div class="ws-panel stack-sm">
          <div class="flex-row justify-between flex-wrap" style="gap:8px;">
            <div>
              <h3 style="font-size:15px;margin:0;" class="text-gold">分镜清单表（Shotlist）</h3>
              <p class="text-xxs text-muted" style="margin-top:2px;">统一规划镜号顺序、妆效/产品出镜标记、目标时长与俄语字幕</p>
            </div>
            <div class="flex-row" style="gap:6px;">
              <button type="button" class="ws-btn ws-btn-sm ws-btn-gold" id="addVideoShotBtn">+ 新增分镜</button>
              <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" data-vid-stage="storyboard">进入 ② 分镜 →</button>
            </div>
          </div>

          ${
            projShots.length === 0
              ? `<div class="ws-panel-subtle text-xs text-muted" style="text-align:center;padding:28px 16px;">暂无分镜，点击「+ 新增分镜」开始搭建本片镜号表。</div>`
              : `<div class="ws-prep-table-wrap">
                  <table class="ws-prep-table">
                    <thead>
                      <tr>
                        <th style="width:62px;">镜号</th>
                        <th>分镜标题与三轨制作路由</th>
                        <th style="width:52px;">时长</th>
                        <th style="width:128px;">俄语字幕</th>
                        <th style="width:108px;text-align:right;">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${projShots
                        .map((shot, idx) => {
                          const sMode = getShotMode(shot);
                          const gaze = getShotGazeMode(shot);
                          return `
                          <tr>
                            <td>
                              <span class="ws-badge ws-badge-gold">${escHtml(shot.code)}</span>
                              ${shot.live_plate_r2_url ? `<div class="text-xxs text-gold" style="margin-top:4px;font-size:9.5px;">🎥 已有实拍</div>` : ""}
                            </td>
                            <td>
                              <div class="text-xs text-ivory" style="font-weight:600;line-height:1.35;">${escHtml(shot.title)}</div>
                              <div class="flex-row justify-between flex-wrap" style="gap:6px;margin-top:6px;">
                                <div class="ws-track-seg" role="group" aria-label="切换 ${escHtml(shot.code)} 制作轨道">
                                  ${["ai_story", "live_relight", "hybrid_inpaint"]
                                    .map((modeId) => {
                                      const meta = SHOT_MODE_META[modeId];
                                      const isAct = sMode === modeId;
                                      return `
                                        <button type="button"
                                                class="ws-track-seg-btn ${isAct ? `active is-${modeId}` : ""}"
                                                data-set-shot-mode="${modeId}"
                                                data-shot-id="${escHtml(shot.id)}">
                                          ${escHtml(meta.label)}
                                        </button>`;
                                    })
                                    .join("")}
                                </div>
                                <button type="button"
                                        class="ws-gaze-pill ${gaze === "direct" ? "is-direct" : ""}"
                                        data-toggle-shot-gaze="${escHtml(shot.id)}"
                                        title="切换镜头视线规范（非直视电影感 ⇄ 直视定场）">
                                  ${gaze === "direct" ? "👁 直视定场" : "◎ 非直视"}
                                </button>
                              </div>
                            </td>
                            <td class="mono text-xs text-muted">${Number(shot.edit_duration || 3.2).toFixed(1)}s</td>
                            <td class="text-xxs text-ivory" style="opacity:0.85;">${shot.ru_subtitle ? escHtml(shot.ru_subtitle) : `<span class="text-muted">—</span>`}</td>
                            <td style="text-align:right;white-space:nowrap;">
                              ${idx > 0 ? `<button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-move-shot="${escHtml(shot.id)}" data-dir="-1" title="上移" style="padding:2px 5px;">↑</button>` : ""}
                              ${idx < projShots.length - 1 ? `<button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-move-shot="${escHtml(shot.id)}" data-dir="1" title="下移" style="padding:2px 5px;">↓</button>` : ""}
                              <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-edit-shot="${escHtml(shot.id)}" style="padding:2px 6px;font-size:11px;">编辑</button>
                              <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-delete-shot="${escHtml(shot.id)}" style="padding:2px 6px;font-size:11px;color:var(--ws-rose);">删</button>
                            </td>
                          </tr>`;
                        })
                        .join("")}
                    </tbody>
                  </table>
                </div>`
          }
        </div>
      </div>

      <!-- 右栏：多视角资产包与 @Element1 / @Element2 / @Image1 元素绑定卡 -->
      <div class="ws-panel stack-md" style="min-width:0;">
        <div class="flex-row justify-between flex-wrap" style="gap:8px;">
          <div>
            <h3 style="font-size:15px;margin:0;" class="text-gold">多视角元素绑定（@Element / @Image）</h3>
            <p class="text-xxs text-muted" style="margin-top:2px;">供 Kling O3 Pro / Seedance 2.5 等多参考视频模型一键锁脸、锁方管与锁场景</p>
          </div>
          <button type="button" class="ws-btn ws-btn-sm ws-btn-gold" id="saveElementsBtn">✦ 保存元素绑定</button>
        </div>

        <div class="stack-md">
          ${elements
            .map((el, elIdx) => {
              const pool = pools[el.role] || pools.scene || [];
              const selectedSet = new Set(el.urls || []);
              const roleBadge =
                el.role === "model" ? "签约模特包" : el.role === "sku" ? "SKU 物理尺度包" : "场景光影包";
              return `
                <div class="ws-element-card" data-element-idx="${elIdx}">
                  <div class="flex-row justify-between flex-wrap" style="gap:8px;">
                    <div class="flex-row flex-wrap" style="gap:6px;flex:1;min-width:180px;">
                      <input type="text" class="ws-input mono ws-element-tag-input" data-element-tag-idx="${elIdx}" value="${escHtml(el.tag)}" style="width:112px;padding:4px 8px;font-size:12px;color:var(--ws-gold);font-weight:700;" aria-label="元素标签" />
                      <span class="text-xs text-ivory" style="font-weight:600;">${escHtml(el.label)}</span>
                    </div>
                    <div class="flex-row" style="gap:6px;">
                      <span class="ws-badge">${roleBadge}</span>
                      <span class="ws-badge ws-badge-gold">已选 ${selectedSet.size} 张</span>
                    </div>
                  </div>
                  <div class="ws-element-thumbs">
                    ${
                      pool.length === 0
                        ? `<div class="text-xxs text-muted">暂无候选素材</div>`
                        : pool
                            .map((item) => {
                              const isSel = selectedSet.has(item.url);
                              return `
                                <button type="button"
                                        class="ws-element-thumb-btn ${isSel ? "is-selected" : ""}"
                                        data-toggle-element-url="${escHtml(item.url)}"
                                        data-element-idx="${elIdx}"
                                        title="${escHtml(item.title)}">
                                  <img src="${escHtml(toThumbUrl(item.url, 220))}" alt="${escHtml(item.title)}" loading="lazy" decoding="async" />
                                  <span class="ws-element-thumb-check">${isSel ? "✓" : ""}</span>
                                  <span class="ws-element-thumb-cap">${escHtml(item.title)}</span>
                                </button>`;
                            })
                            .join("")
                    }
                  </div>
                </div>`;
            })
            .join("")}
        </div>
      </div>
    </div>
  `;
}

// ==================== Stage ② 分镜（Storyboard）：按三轨严格降噪（A 纯AI / B 实拍采集 / C 局部换物） ====================

function renderBatchMastersDetailsHtml(activeProj, projShots, projVars, skuProductRefs) {
  const skippedLiveShots = projShots.filter((s) => getShotMode(s) === "live_relight");
  const eligibleShots = projShots.filter((s) => getShotMode(s) !== "live_relight");

  return `
    <details id="batchVidMastersDetails" class="ws-panel" ${state.uiPrefs.batchGenOpen ? "open" : ""}>
      <summary style="cursor:pointer;font-weight:600;color:var(--ws-gold);font-size:14px;">
        ✦ 云端批量连续性分镜帧生成器（自动跳过 B 轨实拍 / C 轨步骤 1 自动屏蔽棚拍图）
      </summary>
      <div class="stack-md" style="margin-top:14px;">
        ${
          skippedLiveShots.length > 0
            ? `<div class="ws-badge ws-badge-crimson" style="padding:6px 10px;border-radius:8px;white-space:normal;">
                🎥 已自动跳过 ${skippedLiveShots.length} 个 B 轨实拍镜头（${escHtml(skippedLiveShots.map((s) => s.code).join("、"))}）：B 轨实拍镜头无需 AI 生首帧，请直接在分镜卡上传/扫码实拍原片。
              </div>`
            : ""
        }
        <div class="ws-grid-4">
          <div>
            <label class="ws-label">签约数字模特（资产母版）</label>
            <select id="batchVidModelSelect" class="ws-select">
              ${state.models
                .map(
                  (m) =>
                    `<option value="${escHtml(m.code)}" ${m.code === activeProj.model_id ? "selected" : ""}>${escHtml(m.title)}</option>`
                )
                .join("")}
            </select>
          </div>
          <div>
            <label class="ws-label">连续性锚定策略</label>
            <select id="batchVidAnchorMode" class="ws-select">
              <option value="chained">树状锚定（先出第1镜，自动接力衍生后续分镜）</option>
              <option value="parallel">并发直出（全部分镜同时锚定模特母版）</option>
            </select>
          </div>
          <div>
            <label class="ws-label">每镜生成候选数</label>
            <select id="batchVidPerShot" class="ws-select">
              <option value="1">每镜 1 张</option>
              <option value="2">每镜 2 张</option>
              <option value="3">每镜 3 张</option>
            </select>
          </div>
          <div>
            <label class="ws-label">或复用已有定稿分镜帧作锚点</label>
            <select id="batchVidBaseVarSelect" class="ws-select">
              <option value="">自动使用签约模特资产母版</option>
              ${projVars
                .filter((v) => v.status === "locked" || v.shot_code === "M-A")
                .map((v) => `<option value="${escHtml(v.id)}">${escHtml(v.shot_code)} v${v.version} (${escHtml(statusMeta(v.status).label)})</option>`)
                .join("")}
            </select>
          </div>
        </div>

        <div class="ws-grid-2">
          ${
            eligibleShots.length === 0
              ? `<div class="ws-panel-subtle text-xs text-muted" style="grid-column:1/-1;text-align:center;padding:16px;">当前全部镜头均为 B 轨实拍融合，无需批量 AI 生成首帧。</div>`
              : eligibleShots
                  .map((s) => {
                    const sMode = getShotMode(s);
                    const isTrackC = sMode === "hybrid_inpaint";
                    const latest = [...projVars].filter((v) => v.shot_id === s.id).sort((a, b) => b.version - a.version)[0];
                    const defaultPrompt =
                      latest?.prompt ||
                      `9:16 luxury European cinema film still of ${activeProj.model_id}, ${s.title}, warm 3200K travertine lighting, subtle 35mm film grain`;
                    const draftPrompt = state.batchDraftPrompts?.[s.id] ?? defaultPrompt;
                    const incChecked = isTrackC ? false : Boolean(s.include_product);
                    return `
                      <div class="ws-panel-subtle stack-sm">
                        <div class="flex-row justify-between flex-wrap" style="gap:6px;">
                          <div class="flex-row" style="gap:6px;">
                            <span class="text-xs text-gold" style="font-weight:600;">${escHtml(s.code)} · ${escHtml(s.lip_state)}</span>
                            <span class="ws-badge ${SHOT_MODE_META[sMode].badgeCls}" style="font-size:10px;padding:1px 6px;">${escHtml(SHOT_MODE_META[sMode].label)}</span>
                          </div>
                          ${
                            isTrackC
                              ? `<label class="flex-row text-xxs text-muted" title="C 轨第 1 步屏蔽棚拍图，确保自然手势与姿态，出图后再局部涂抹换 SKU">
                                   <input type="checkbox" class="batch-inc-prod" data-shot-id="${escHtml(s.id)}" disabled />
                                   <span>C 轨步骤1屏蔽棚拍图</span>
                                 </label>`
                              : `<label class="flex-row text-xxs text-muted">
                                   <input type="checkbox" class="batch-inc-prod" data-shot-id="${escHtml(s.id)}" ${incChecked ? "checked" : ""} />
                                   <span>融合 ${escHtml(activeProj.sku_id)} 参考图</span>
                                 </label>`
                          }
                        </div>
                        <textarea class="ws-textarea batch-vid-prompt" rows="2"
                          data-shot-id="${escHtml(s.id)}"
                          data-shot-code="${escHtml(s.code)}"
                          data-shot-title="${escHtml(s.title)}"
                          data-lip="${escHtml(s.lip_state)}"
                          data-prod-ref="${escHtml(isTrackC ? "" : s.product_ref_url || skuProductRefs[0]?.r2_url || "")}">${escHtml(draftPrompt)}</textarea>
                      </div>`;
                  })
                  .join("")
          }
        </div>

        <div class="flex-row justify-between flex-wrap">
          <span class="text-xxs text-muted">提交前自动估算费用；云端出图后自动归档 R2 与工作台。</span>
          <button type="button" class="ws-btn ws-btn-crimson" id="submitBatchVidMastersBtn" ${eligibleShots.length === 0 ? "disabled" : ""}>立即在云端批量生成分镜帧</button>
        </div>
      </div>
    </details>
  `;
}

function renderTrackBStoryboardCardHtml(activeProj, shot, realIdx, projShotsLength) {
  const guideItems = parseLiveGuideList(shot);
  const scenes = getProjectSceneList();
  const selectedSceneUrl = shotSceneSelectionMap.get(shot.id) || scenes[0]?.r2_url || "";
  const selectedSceneObj = scenes.find((sc) => sc.r2_url === selectedSceneUrl) || scenes[0] || null;
  const hasPlate = Boolean(shot.live_plate_r2_url);
  const playableUrl = hasPlate
    ? String(shot.live_plate_r2_url).startsWith("blob:")
      ? shot.live_plate_r2_url
      : toPlayableVideoUrl(shot.live_plate_r2_url)
    : "";

  return `
    <article class="ws-sb-card ws-sb-card-track-b ${hasPlate ? "is-locked" : ""}" data-shot-card="${escHtml(shot.id)}">
      <div class="ws-sb-card-head">
        <div style="min-width:0;flex:1;">
          <div class="flex-row flex-wrap" style="gap:6px;">
            <span class="ws-badge ws-badge-gold">${escHtml(shot.code)}</span>
            <span class="ws-badge ws-badge-crimson">B 实拍融合</span>
            <span class="ws-badge ${hasPlate ? "ws-badge-ok" : "ws-badge-warn"}">${hasPlate ? "✓ 实拍原片就绪" : "待采集实拍"}</span>
            <span class="text-xxs text-muted mono">${Number(shot.edit_duration || 3.2).toFixed(1)}s</span>
          </div>
          <h3 class="ws-sb-title" title="${escHtml(shot.title)}">${escHtml(shot.title)}</h3>
        </div>

        <details class="ws-more-menu">
          <summary aria-label="更多操作" title="更多分镜操作">⋯</summary>
          <div class="ws-more-menu-pop">
            ${realIdx > 0 ? `<button type="button" data-move-shot="${escHtml(shot.id)}" data-dir="-1">↑ 上移分镜</button>` : ""}
            ${realIdx < projShotsLength - 1 ? `<button type="button" data-move-shot="${escHtml(shot.id)}" data-dir="1">↓ 下移分镜</button>` : ""}
            <button type="button" data-edit-shot="${escHtml(shot.id)}">✎ 编辑字幕/时长</button>
            <button type="button" data-set-shot-mode="ai_story" data-shot-id="${escHtml(shot.id)}">⇄ 改回 A 纯AI剧情</button>
            <button type="button" class="is-danger" data-delete-shot="${escHtml(shot.id)}">✕ 删除分镜</button>
          </div>
        </details>
      </div>

      <!-- 折叠式 4 点手机实拍 SOP 核对卡 -->
      <details class="ws-live-sop-details">
        <summary>📋 展开手机实拍 4 点 SOP 核对清单（9:16 固定支架 · 3200K 侧暖光）</summary>
        <ol class="ws-live-sop-list">
          ${guideItems.map((it) => `<li>${escHtml(it)}</li>`).join("")}
        </ol>
      </details>

      <input type="file" accept="video/mp4,video/quicktime,video/*" class="hidden" data-live-file-input="${escHtml(shot.id)}" />

      ${
        !hasPlate
          ? `<!-- 未上传：大拖放区 + 📱 手机扫码直传 -->
             <div class="ws-live-dropzone" data-live-dropzone="${escHtml(shot.id)}" role="button" tabindex="0">
               <div style="font-size:22px;line-height:1;">🎥</div>
               <div class="text-xs text-ivory" style="font-weight:600;">拖放或点击上传本镜实拍原片 (.MP4 / .MOV)</div>
               <div class="text-xxs text-muted">真品手部物理实拍，无需 AI 生首帧 · 直传云端 R2 进 Aleph 2.0 融合</div>
             </div>
             <div class="ws-sb-card-foot">
               <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" data-trigger-live-upload="${escHtml(shot.id)}">
                 📤 电脑上传实拍
               </button>
               <button type="button" class="ws-btn ws-btn-sm ws-btn-gold" data-open-mobile-qr="${escHtml(shot.id)}">
                 📱 手机扫码直传
               </button>
             </div>`
          : `<!-- 已上传：左 实拍懒加载视频 + 首/中/尾 3 帧透视核对条 | 右 目标场景 SCN-01 + 去片场 Aleph 融合 -->
             <div class="ws-live-side-grid">
               <div class="stack-xs" style="min-width:0;">
                 <div class="ws-sb-thumb ws-live-video-box">
                   <div class="ws-video-lazy-wrap">
                     <video id="sbLiveVid_${escHtml(shot.id)}" data-src="${escHtml(playableUrl)}" crossorigin="anonymous" controls playsinline muted preload="none"></video>
                     <button type="button" class="ws-video-play-overlay" data-lazy-play-video="sbLiveVid_${escHtml(shot.id)}" title="点击播放实拍原片">
                       <span class="ws-video-play-circle">▶</span>
                       <span class="ws-video-play-label">播放实拍原片</span>
                     </button>
                   </div>
                 </div>
                 <div class="ws-live-3frame-strip" data-live-3frame-url="${escHtml(shot.live_plate_r2_url)}">
                   <div class="text-xxs text-muted" style="grid-column:1/-1;text-align:center;padding:8px 4px;">自动提取首 / 中 / 尾 3 帧透视核对条…</div>
                 </div>
               </div>

               <div class="ws-live-scene-col">
                 <div class="text-xxs text-gold" style="font-weight:600;">目标融合场景</div>
                 <select class="ws-select" data-live-scene-select="${escHtml(shot.id)}" style="font-size:11.5px;padding:5px 7px;">
                   ${
                     scenes.length === 0
                       ? `<option value="">SCN-01 3200K 暖洞石剧院前厅</option>`
                       : scenes
                           .map(
                             (sc) =>
                               `<option value="${escHtml(sc.r2_url)}" ${sc.r2_url === selectedSceneUrl ? "selected" : ""}>${escHtml(sc.scene_code || "SCN-01")} · ${escHtml((sc.title || "场景").slice(0, 14))}</option>`
                           )
                           .join("")
                   }
                 </select>
                 ${
                   selectedSceneObj?.r2_url
                     ? `<div class="ws-live-scene-preview">
                          <img src="${escHtml(toThumbUrl(selectedSceneObj.r2_url, 320))}" alt="${escHtml(selectedSceneObj.title || "SCN-01")}" loading="lazy" />
                        </div>`
                     : ""
                 }
                 <div class="flex-row" style="gap:5px;margin-top:auto;">
                   <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" style="flex:1;padding:4px 6px;font-size:11px;" data-trigger-live-upload="${escHtml(shot.id)}">重传</button>
                   <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" style="flex:1;padding:4px 6px;font-size:11px;" data-open-mobile-qr="${escHtml(shot.id)}">📱 扫码</button>
                 </div>
               </div>
             </div>

             <button type="button" class="ws-btn ws-btn-sm ws-btn-crimson" style="width:100%;" data-go-aleph-bench="${escHtml(shot.id)}">
               🎬 去片场 Aleph 融合
             </button>`
      }
    </article>
  `;
}

function renderTrackCStoryboardCardHtml(activeProj, shot, realIdx, projShotsLength, allShotVars, slots, activeMasterJobs) {
  const startVars = slots.startVars || [];
  const inpaintVars = startVars.filter((v) => isInpaintedVariant(v)).sort((a, b) => Number(b.version || 0) - Number(a.version || 0));
  const latestInpaint = inpaintVars[0] || null;
  const baseForCompare = latestInpaint
    ? startVars.find((v) => v.id === latestInpaint.parent_variant_id) ||
      startVars.find((v) => !isInpaintedVariant(v) && v.id !== latestInpaint.id) ||
      null
    : null;
  const startVar = slots.activeStart;
  const hasStep1 = Boolean(startVar);
  const hasStep2 = Boolean(latestInpaint);
  const gaze = getShotGazeMode(shot);
  const inCmp = startVar ? state.compareIds.includes(startVar.id) : false;

  return `
    <article class="ws-sb-card ws-sb-card-track-c ${slots.lockedStart ? "is-locked" : ""}" data-shot-card="${escHtml(shot.id)}">
      <div class="ws-sb-card-head">
        <div style="min-width:0;flex:1;">
          <div class="flex-row flex-wrap" style="gap:6px;">
            <span class="ws-badge ws-badge-gold">${escHtml(shot.code)}</span>
            <span class="ws-badge ws-badge-ok">C 局部换物 · ${gaze === "direct" ? "直视定场" : "非直视"}</span>
            ${slots.lockedStart ? `<span class="ws-badge ws-badge-ok">✓ 首帧定稿</span>` : `<span class="ws-badge ws-badge-warn">待定稿</span>`}
            <span class="text-xxs text-muted mono">${Number(shot.edit_duration || 3.2).toFixed(1)}s</span>
          </div>
          <h3 class="ws-sb-title" title="${escHtml(shot.title)}">${escHtml(shot.title)}</h3>
        </div>

        <details class="ws-more-menu">
          <summary aria-label="更多操作" title="更多分镜操作">⋯</summary>
          <div class="ws-more-menu-pop">
            ${realIdx > 0 ? `<button type="button" data-move-shot="${escHtml(shot.id)}" data-dir="-1">↑ 上移分镜</button>` : ""}
            ${realIdx < projShotsLength - 1 ? `<button type="button" data-move-shot="${escHtml(shot.id)}" data-dir="1">↓ 下移分镜</button>` : ""}
            <button type="button" data-edit-shot="${escHtml(shot.id)}">✎ 编辑字幕/时长</button>
            ${startVar ? `<button type="button" data-open-drawer="${escHtml(startVar.id)}">🔍 打开检视抽屉</button>` : ""}
            ${startVar ? `<button type="button" data-toggle-compare="${escHtml(startVar.id)}">${inCmp ? "✕ 移出 AB 对比" : "⊞ 加入 AB 对比"}</button>` : ""}
            <button type="button" class="is-danger" data-delete-shot="${escHtml(shot.id)}">✕ 删除分镜</button>
          </div>
        </details>
      </div>

      <!-- C 轨 2 步进度条：① 先拍戏（无棚拍图） → ② 局部涂抹换 SKU -->
      <div class="ws-c-stepper">
        <div class="ws-c-step ${hasStep1 ? "is-done" : "is-active"}">
          <span class="ws-c-step-num">${hasStep1 ? "✓" : "1"}</span>
          <span>① 先拍戏（无棚拍图）</span>
        </div>
        <span class="ws-c-step-arrow">→</span>
        <div class="ws-c-step ${hasStep2 ? "is-done" : hasStep1 ? "is-active" : ""}">
          <span class="ws-c-step-num">${hasStep2 ? "✓" : "2"}</span>
          <span>② 局部涂抹换 SKU</span>
        </div>
      </div>

      ${
        latestInpaint && baseForCompare
          ? `<!-- 已有换物成图：卡片内直接展示 Before/After 拖动对比滑杆 + 一键设为锁定首帧 -->
             <div class="stack-xs">
               ${renderBeforeAfterCompareHtml(
                 baseForCompare.r2_url,
                 latestInpaint.r2_url,
                 `原图 v${baseForCompare.version}`,
                 `换物后 v${latestInpaint.version}`
               )}
               <div class="flex-row justify-between flex-wrap" style="gap:6px;">
                 <span class="text-xxs text-muted">左右拖动对比滑杆核对真品融合度</span>
                 ${
                   slots.lockedStart?.id !== latestInpaint.id
                     ? `<button type="button" class="ws-btn ws-btn-sm ws-btn-gold" data-quick-lock="${escHtml(latestInpaint.id)}" data-frame-role="start">★ 设为锁定首帧</button>`
                     : `<span class="ws-badge ws-badge-gold">★ 已锁定换物首帧</span>`
                 }
               </div>
             </div>`
          : `<div class="ws-c-single-preview">
               ${
                 startVar
                   ? `<div class="ws-sb-thumb" style="aspect-ratio:16/10;max-height:220px;" data-open-drawer="${escHtml(startVar.id)}" title="点击检视原图">
                        <img src="${escHtml(toThumbUrl(startVar.r2_url, 540))}" data-health-probe="${escHtml(startVar.r2_url)}" alt="${escHtml(shot.code)} 首帧" loading="lazy" decoding="async" />
                        <span class="ws-sb-frame-tag">步骤① 自然姿态 v${startVar.version}</span>
                        ${
                          !slots.lockedStart
                            ? `<button type="button" class="ws-sb-quick-lock" data-quick-lock="${escHtml(startVar.id)}" data-frame-role="start">锁首帧</button>`
                            : `<span class="ws-sb-locked-dot">★</span>`
                        }
                      </div>`
                   : `<div class="ws-sb-thumb is-empty" style="aspect-ratio:16/10;min-height:150px;">
                        <div style="text-align:center;padding:12px;">
                          <div class="text-xs text-ivory" style="font-weight:600;">${activeMasterJobs.length > 0 ? "✦ 正在生成自然姿态首帧…" : "第 ① 步：先拍自然人手与表情"}</div>
                          <div class="text-xxs text-muted" style="margin-top:4px;">不注入棚拍商品图，避免 AI 僵硬握管变形</div>
                        </div>
                      </div>`
               }
             </div>`
      }

      <div class="ws-sb-card-foot">
        ${
          !hasStep1
            ? `<button type="button" class="ws-btn ws-btn-sm ws-btn-gold" style="grid-column:1/-1;" data-track-c-step1="${escHtml(shot.id)}">
                 ✦ ① 先拍戏（生成自然姿态 · 无棚拍图）
               </button>`
            : `<button type="button"
                       class="ws-btn ws-btn-sm ws-btn-gold"
                       data-open-inpaint-shot="${escHtml(shot.id)}"
                       data-base-var-id="${escHtml((baseForCompare || startVar).id)}">
                 🖌 ${hasStep2 ? "重新涂抹换物" : "② 涂抹换物"}
               </button>
               <button type="button"
                       class="ws-btn ws-btn-sm ws-btn-crimson"
                       data-go-shoot-shot="${escHtml(shot.id)}">
                 🎬 去片场出片
               </button>`
        }
      </div>
    </article>
  `;
}

function renderStoryboardStageHtml(activeProj, projShots, projVars, projJobs, skuProductRefs) {
  const compareItems = state.compareIds.map((id) => projVars.find((v) => v.id === id)).filter(Boolean);

  const visibleShots = projShots.filter((shot) => {
    if (state.statusFilter === "all") return true;
    const sMode = getShotMode(shot);
    if (sMode === "live_relight") {
      return state.statusFilter === "locked" ? Boolean(shot.live_plate_r2_url) : !shot.live_plate_r2_url;
    }
    const sVars = projVars.filter((v) => v.shot_id === shot.id);
    if (state.statusFilter === "locked") return sVars.some((v) => v.status === "locked");
    if (state.statusFilter === "needs_tweak") {
      return sVars.some((v) => v.status === "needs_tweak") || !sVars.some((v) => v.status === "locked");
    }
    return true;
  });

  return `
    <div class="stack-md">
      <!-- 极简子顶栏：状态筛选胶囊 + 次级操作 -->
      <div class="ws-stage-subbar">
        <div class="flex-row flex-wrap" style="gap:6px;">
          ${[
            ["all", `全部 (${projShots.length})`],
            ["locked", "✓ 已定稿 / 就绪"],
            ["needs_tweak", "✎ 待微调 / 待采集"],
          ]
            .map(
              ([val, lbl]) => `
              <button type="button" data-vid-filter="${val}" class="ws-btn ws-btn-sm ${
                state.statusFilter === val ? "ws-btn-gold" : "ws-btn-ghost"
              }">${lbl}</button>`
            )
            .join("")}
        </div>

        <div class="flex-row flex-wrap" style="gap:6px;">
          <button type="button" class="ws-btn ws-btn-sm ${state.uiPrefs.batchGenOpen ? "ws-btn-gold" : "ws-btn-surface"}" id="toggleBatchGenPanelBtn">✦ 批量生成分镜帧</button>
          <button type="button" class="ws-btn ws-btn-sm ${state.showComparePanel ? "ws-btn-gold" : "ws-btn-surface"}" id="toggleCompareBarBtn">AB 对比 (${state.compareIds.length}/4)</button>
          <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" id="composeVideoSheetBtn">分镜总图</button>
          <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" id="addVideoShotBtn">+ 新增分镜</button>
        </div>
      </div>

      ${state.uiPrefs.batchGenOpen ? renderBatchMastersDetailsHtml(activeProj, projShots, projVars, skuProductRefs) : ""}

      ${
        state.showComparePanel
          ? `<div class="ws-panel stack-md" id="videoCompareSection">
              <div class="flex-row justify-between">
                <div>
                  <h3 style="font-size:14.5px;" class="text-gold">多版本同屏连续性比对台 (${compareItems.length}/4)</h3>
                  <p class="text-xxs text-muted">核对 EU-03 无沟圆润下巴、哑光黑丝绒领口、素唇→正红妆效与 3200K 光影统一性</p>
                </div>
                <div class="flex-row">
                  <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" id="clearCompareSlotsBtn">清空</button>
                  <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" id="hideCompareBarBtn">收起</button>
                </div>
              </div>
              ${
                compareItems.length === 0
                  ? `<div class="text-xs text-muted" style="padding:10px 0;">点击分镜卡片右上角 ⋯ → 「加入 AB 对比」即可同屏检视（最多 4 张）。</div>`
                  : `<div class="ws-grid-4">
                      ${compareItems
                        .map(
                          (v) => `
                          <div class="media-card">
                            <div class="flex-row justify-between" style="padding:7px 10px;border-bottom:1px solid var(--ws-border);">
                              <span class="text-xs text-gold" style="font-weight:600;">${escHtml(v.shot_code)} · v${v.version}</span>
                              <button type="button" class="text-xxs text-muted" style="background:none;border:none;cursor:pointer;" data-toggle-compare="${escHtml(v.id)}">移除 ✕</button>
                            </div>
                            <div class="media-thumb-wrap aspect-9-16" style="cursor:pointer;" data-open-drawer="${escHtml(v.id)}">
                              <img src="${escHtml(toThumbUrl(v.r2_url, 480))}" data-health-probe="${escHtml(v.r2_url)}" alt="${escHtml(v.shot_code)}" loading="lazy" decoding="async" />
                            </div>
                          </div>`
                        )
                        .join("")}
                    </div>`
              }
            </div>`
          : ""
      }

      <!-- 按轨道严格降噪的分镜卡网格（A 纯AI FLF ｜ B 实拍采集 ｜ C 先拍戏再换物） -->
      ${
        visibleShots.length === 0
          ? `<div class="ws-panel text-xs text-muted" style="text-align:center;padding:42px 20px;">
              当前筛选下暂无分镜，点击上方「+ 新增分镜」或切换筛选条件。
            </div>`
          : `<div class="ws-storyboard-grid">
              ${visibleShots
                .map((shot) => {
                  const realIdx = projShots.findIndex((s) => s.id === shot.id);
                  const sMode = getShotMode(shot);
                  const allShotVars = projVars.filter((v) => v.shot_id === shot.id).sort((a, b) => a.version - b.version);
                  const slots = getShotFrameSlots(shot, allShotVars);
                  const activeMasterJobs = projJobs.filter(
                    (j) => j.shot_id === shot.id && !isVideoJob(j) && !isAudioJob(j) && !isUpscaleJob(j) && isActiveJobStatus(j.status)
                  );

                  // B 轨（live_relight）：专属实拍采集卡（完全隐藏文生图 / FLF / 提示词）
                  if (sMode === "live_relight") {
                    return renderTrackBStoryboardCardHtml(activeProj, shot, realIdx, projShots.length);
                  }

                  // C 轨（hybrid_inpaint）：专属先拍戏再换物卡
                  if (sMode === "hybrid_inpaint") {
                    return renderTrackCStoryboardCardHtml(
                      activeProj,
                      shot,
                      realIdx,
                      projShots.length,
                      allShotVars,
                      slots,
                      activeMasterJobs
                    );
                  }

                  // A 轨（ai_story）：干净双槽 FLF 卡（隐藏棚拍产品检核，仅保留最核心 2 按钮）
                  const shotVideoJobs = projJobs.filter((j) => j.shot_id === shot.id && isVideoJob(j));
                  const startVar = slots.activeStart;
                  const endVar = slots.activeEnd;
                  const inCmp = startVar ? state.compareIds.includes(startVar.id) : false;
                  const totalTakesCount = allShotVars.length + shotVideoJobs.length;
                  const gaze = getShotGazeMode(shot);

                  const lockBadgeHtml = slots.hasLockedFlfPair
                    ? `<span class="ws-badge ws-badge-gold">✦ FLF 双帧定稿</span>`
                    : slots.lockedStart
                    ? `<span class="ws-badge ws-badge-ok">✓ 首帧定稿</span>`
                    : `<span class="ws-badge ws-badge-warn">待定稿</span>`;

                  return `
                    <article class="ws-sb-card ${slots.hasLockedFlfPair || slots.lockedStart ? "is-locked" : ""}" data-shot-card="${escHtml(shot.id)}">
                      <div class="ws-sb-card-head">
                        <div style="min-width:0;flex:1;">
                          <div class="flex-row flex-wrap" style="gap:6px;">
                            <span class="ws-badge ws-badge-gold">${escHtml(shot.code)}</span>
                            <span class="ws-badge" style="font-size:10px;padding:1px 6px;">A 纯AI剧情 · ${gaze === "direct" ? "直视定场" : "非直视"}</span>
                            ${lockBadgeHtml}
                            <span class="text-xxs text-muted mono">${Number(shot.edit_duration || 3.2).toFixed(1)}s</span>
                          </div>
                          <h3 class="ws-sb-title" title="${escHtml(shot.title)}">${escHtml(shot.title)}</h3>
                        </div>

                        <details class="ws-more-menu">
                          <summary aria-label="更多操作" title="更多分镜操作">⋯</summary>
                          <div class="ws-more-menu-pop">
                            ${realIdx > 0 ? `<button type="button" data-move-shot="${escHtml(shot.id)}" data-dir="-1">↑ 上移分镜</button>` : ""}
                            ${realIdx < projShots.length - 1 ? `<button type="button" data-move-shot="${escHtml(shot.id)}" data-dir="1">↓ 下移分镜</button>` : ""}
                            <button type="button" data-edit-shot="${escHtml(shot.id)}">✎ 编辑字幕/时长</button>
                            ${startVar ? `<button type="button" data-safe-redraw="${escHtml(startVar.id)}">🛡 安全化改写重绘</button>` : ""}
                            ${startVar ? `<button type="button" data-toggle-compare="${escHtml(startVar.id)}">${inCmp ? "✕ 移出 AB 对比" : "⊞ 加入 AB 对比"}</button>` : ""}
                            <button type="button" class="is-danger" data-delete-shot="${escHtml(shot.id)}">✕ 删除分镜</button>
                          </div>
                        </details>
                      </div>

                      <div class="ws-sb-flf-stage">
                        <div class="ws-sb-frame-box ${slots.lockedStart ? "is-locked" : ""}">
                          ${
                            startVar
                              ? `<div class="ws-sb-thumb" data-open-drawer="${escHtml(startVar.id)}" title="点击打开检视与微调抽屉">
                                   <img src="${escHtml(toThumbUrl(startVar.r2_url, 480))}" data-health-probe="${escHtml(startVar.r2_url)}" alt="${escHtml(shot.code)} 首帧" loading="lazy" decoding="async" />
                                   <span class="ws-sb-frame-tag">首帧 v${startVar.version}</span>
                                   ${
                                     !slots.lockedStart
                                       ? `<button type="button" class="ws-sb-quick-lock" data-quick-lock="${escHtml(startVar.id)}" data-frame-role="start" title="一键锁定首帧">锁首帧</button>`
                                       : `<span class="ws-sb-locked-dot" title="已锁定首帧">★</span>`
                                   }
                                 </div>`
                              : `<div class="ws-sb-thumb is-empty">
                                   <span class="text-xxs text-muted">${activeMasterJobs.length > 0 ? "生成中…" : "待生成首帧"}</span>
                                 </div>`
                          }
                        </div>

                        <div class="ws-sb-arrow-col">
                          <span class="ws-sb-arrow">→</span>
                          <button type="button" class="ws-sb-takes-pill" ${
                            startVar ? `data-open-drawer="${escHtml(startVar.id)}"` : ""
                          } title="查看该镜全部母板与视频版本">${totalTakesCount} Takes</button>
                        </div>

                        <div class="ws-sb-frame-box ${slots.lockedEnd ? "is-locked" : ""}">
                          ${
                            endVar
                              ? `<div class="ws-sb-thumb" data-open-drawer="${escHtml(endVar.id)}" title="点击检视尾帧">
                                   <img src="${escHtml(toThumbUrl(endVar.r2_url, 480))}" data-health-probe="${escHtml(endVar.r2_url)}" alt="${escHtml(shot.code)} 尾帧" loading="lazy" decoding="async" />
                                   <span class="ws-sb-frame-tag is-end">尾帧 v${endVar.version}</span>
                                   ${
                                     !slots.lockedEnd
                                       ? `<button type="button" class="ws-sb-quick-lock" data-quick-lock="${escHtml(endVar.id)}" data-frame-role="end" title="一键锁定尾帧解锁 FLF">锁尾帧</button>`
                                       : `<span class="ws-sb-locked-dot" title="已锁定尾帧">★</span>`
                                   }
                                 </div>`
                              : `<div class="ws-sb-thumb is-empty">
                                   <span class="text-xxs text-muted">尾帧 (可选)</span>
                                 </div>`
                          }
                        </div>
                      </div>

                      <div class="ws-sb-card-foot">
                        <button type="button"
                                class="ws-btn ws-btn-sm ws-btn-surface"
                                data-derive-end-shot="${escHtml(shot.id)}"
                                data-source-var="${escHtml(startVar?.id || "")}"
                                ${!startVar ? "disabled" : ""}>
                          ✦ 衍生尾帧
                        </button>
                        ${
                          slots.hasLockedFlfPair
                            ? `<button type="button"
                                       class="ws-btn ws-btn-sm ws-btn-gold"
                                       data-quick-shot-video="${escHtml(shot.id)}"
                                       data-start-var-id="${escHtml(slots.lockedStart.id)}"
                                       data-end-url="${escHtml(slots.lockedEnd.r2_url)}">
                                 🎬 一键 FLF 视频
                               </button>`
                            : `<button type="button"
                                       class="ws-btn ws-btn-sm ws-btn-crimson"
                                       data-go-shoot-shot="${escHtml(shot.id)}">
                                 🎬 去片场出片
                               </button>`
                        }
                      </div>
                    </article>`;
                })
                .join("")}
            </div>`
      }
    </div>
  `;
}

// ==================== Stage ③ 片场（Shoot）：节点画布 ⇄ 试演卡片（含 B 轨专属 Aleph 2.0 实拍融合台） ====================

function renderAlephRelightBenchHtml(activeProj, shot) {
  const scenes = getProjectSceneList();
  const selectedSceneUrl = shotSceneSelectionMap.get(shot.id) || scenes[0]?.r2_url || "";
  const selectedSceneObj = scenes.find((sc) => sc.r2_url === selectedSceneUrl) || scenes[0] || null;
  const hasPlate = Boolean(shot.live_plate_r2_url);
  const playablePlateUrl = hasPlate
    ? String(shot.live_plate_r2_url).startsWith("blob:")
      ? shot.live_plate_r2_url
      : toPlayableVideoUrl(shot.live_plate_r2_url)
    : "";

  return `
    <div class="ws-aleph-bench" data-aleph-bench="${escHtml(shot.id)}">
      <!-- 左：实拍原片预览 -->
      <div class="stack-xs" style="min-width:0;">
        <div class="flex-row justify-between">
          <span class="text-xs text-gold" style="font-weight:600;">🎥 实拍原片输入（真品物理轨迹）</span>
          ${hasPlate ? `<span class="ws-badge ws-badge-ok" style="font-size:10px;padding:1px 6px;">已就绪</span>` : `<span class="ws-badge ws-badge-warn" style="font-size:10px;padding:1px 6px;">待上传</span>`}
        </div>
        ${
          hasPlate
            ? `<div class="ws-sb-thumb ws-live-video-box" style="aspect-ratio:9/14;max-height:260px;">
                 <div class="ws-video-lazy-wrap">
                   <video id="benchLiveVid_${escHtml(shot.id)}" data-src="${escHtml(playablePlateUrl)}" crossorigin="anonymous" controls playsinline muted preload="none"></video>
                   <button type="button" class="ws-video-play-overlay" data-lazy-play-video="benchLiveVid_${escHtml(shot.id)}" title="点击播放实拍原片">
                     <span class="ws-video-play-circle">▶</span>
                     <span class="ws-video-play-label">播放实拍原片</span>
                   </button>
                 </div>
               </div>`
            : `<div class="ws-panel-subtle stack-sm" style="text-align:center;padding:24px 12px;">
                 <div class="text-xs text-ivory" style="font-weight:600;">本镜尚未上传实拍原片</div>
                 <div class="text-xxs text-muted">请前往「② 分镜」拖放上传或手机扫码直传实拍 MP4/MOV</div>
                 <div>
                   <button type="button" class="ws-btn ws-btn-sm ws-btn-gold" data-vid-stage="storyboard">← 前往 ② 分镜上传实拍</button>
                 </div>
               </div>`
        }
      </div>

      <!-- 右：Aleph 2.0 专属极简融合台（屏蔽无关纯 I2V 引擎） -->
      <div class="stack-sm" style="min-width:0;">
        <div class="flex-row justify-between flex-wrap" style="gap:6px;">
          <div class="flex-row" style="gap:6px;">
            <span class="ws-badge ws-badge-crimson">Runway Aleph 2.0</span>
            <span class="ws-badge ws-badge-gold">✦ 3200K LUT 锁</span>
          </div>
          <span class="text-xxs text-muted">专注前景保真与暖调重打光</span>
        </div>

        <div class="flex-row" style="gap:10px;align-items:center;">
          ${
            selectedSceneObj?.r2_url
              ? `<img src="${escHtml(toThumbUrl(selectedSceneObj.r2_url, 160))}" alt="SCN-01" style="width:52px;height:68px;object-fit:cover;border-radius:8px;border:1px solid var(--ws-border-strong);flex-shrink:0;" />`
              : ""
          }
          <div style="flex:1;min-width:0;">
            <label class="ws-label" style="margin-bottom:4px;">目标融合场景（style_ref_url）</label>
            <select class="ws-select" data-aleph-scene-select="${escHtml(shot.id)}" style="font-size:12px;">
              ${
                scenes.length === 0
                  ? `<option value="">SCN-01 3200K 暖洞石剧院前厅</option>`
                  : scenes
                      .map(
                        (sc) =>
                          `<option value="${escHtml(sc.r2_url)}" ${sc.r2_url === selectedSceneUrl ? "selected" : ""}>${escHtml(sc.scene_code || "SCN-01")} · ${escHtml(sc.title || "暖洞石剧院")}</option>`
                      )
                      .join("")
              }
            </select>
          </div>
        </div>

        <label class="flex-row text-xs text-ivory ws-panel-subtle" style="cursor:pointer;padding:8px 10px;gap:8px;">
          <input type="checkbox" data-aleph-preserve-fg="${escHtml(shot.id)}" checked />
          <span>锁死前景产品与手部形态（preserve_foreground_product）</span>
        </label>

        <div>
          <label class="ws-label" style="margin-bottom:4px;">融合氛围微调提示（可选）</label>
          <input type="text" class="ws-input" data-aleph-cue-input="${escHtml(shot.id)}"
                 placeholder="默认：融入 3200K 暖洞石剧院前厅柔和侧逆光，保持真品方管与手部零形变…"
                 value="${escHtml(shot.default_motion_prompt || "")}" style="font-size:12px;" />
        </div>

        <div class="stack-xs" style="margin-top:auto;">
          <button type="button"
                  class="ws-btn ws-btn-sm ws-btn-crimson"
                  style="width:100%;padding:9px 12px;"
                  data-aleph-submit-shot="${escHtml(shot.id)}"
                  data-aleph-mode="batch_compare"
                  ${!hasPlate ? "disabled" : ""}>
            ⚡ 并发融合（轻度重打光 + 深度换景 · 一次出 2 版对比）
          </button>
          <div class="ws-grid-2" style="gap:6px;">
            <button type="button"
                    class="ws-btn ws-btn-sm ws-btn-surface"
                    data-aleph-submit-shot="${escHtml(shot.id)}"
                    data-aleph-mode="subtle"
                    ${!hasPlate ? "disabled" : ""}>
              仅轻度重打光 (Subtle)
            </button>
            <button type="button"
                    class="ws-btn ws-btn-sm ws-btn-surface"
                    data-aleph-submit-shot="${escHtml(shot.id)}"
                    data-aleph-mode="scene_swap"
                    ${!hasPlate ? "disabled" : ""}>
              仅深度换景 (Scene Swap)
            </button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderShootTakesBodyHtml(activeProj, projShots, projVars, projJobs) {
  if (projShots.length === 0) {
    return `<div class="ws-panel text-xs text-muted" style="text-align:center;padding:40px 20px;">当前企划暂无分镜，请先在「① 筹备」添加分镜。</div>`;
  }

  return `
    <div class="stack-md">
      ${projShots
        .map((shot) => {
          const sMode = getShotMode(shot);
          const sModeMeta = SHOT_MODE_META[sMode] || SHOT_MODE_META.ai_story;
          const isTrackB = sMode === "live_relight";
          const allShotVars = projVars.filter((v) => v.shot_id === shot.id);
          const slots = getShotFrameSlots(shot, allShotVars);
          const shotVideoJobs = projJobs.filter((j) => j.shot_id === shot.id && isVideoJob(j));
          const activeVideoJobs = shotVideoJobs.filter((j) => isActiveJobStatus(j.status));
          const completedOrFailed = shotVideoJobs.filter((j) => !isActiveJobStatus(j.status));
          const succeededCount = completedOrFailed.filter((j) => isSucceededVideoTake(j)).length;

          return `
            <div class="ws-panel stack-sm" data-shot-takes-section="${escHtml(shot.id)}">
              <div class="flex-row justify-between flex-wrap" style="gap:8px;border-bottom:1px solid var(--ws-border);padding-bottom:10px;">
                <div class="flex-row flex-wrap" style="gap:8px;">
                  <span class="ws-badge ws-badge-gold">${escHtml(shot.code)}</span>
                  <span class="ws-badge ${sModeMeta.badgeCls}">${escHtml(sModeMeta.label)}</span>
                  <strong class="text-xs text-ivory">${escHtml(shot.title)}</strong>
                  <span class="text-xxs text-muted">${isTrackB ? "Aleph 融合" : "视频试拍"} ${shotVideoJobs.length} 条</span>
                </div>
                <div class="flex-row flex-wrap" style="gap:6px;">
                  ${
                    succeededCount >= 2
                      ? `<button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-shootout-sync-play="${escHtml(shot.id)}">⟳ 并排静音循环盲测</button>`
                      : ""
                  }
                  ${
                    !isTrackB && slots.activeStart
                      ? `<button type="button" class="ws-btn ws-btn-sm ws-btn-surface" data-open-drawer="${escHtml(slots.activeStart.id)}" data-drawer-tab="video">+ 生成本镜视频</button>`
                      : ""
                  }
                </div>
              </div>

              ${isTrackB ? renderAlephRelightBenchHtml(activeProj, shot) : ""}

              ${
                shotVideoJobs.length === 0
                  ? `<div class="text-xs text-muted" style="padding:10px 4px;">${
                      isTrackB
                        ? "点击上方「⚡ 并发融合（轻度重打光 + 深度换景）」即可一键对比保真度与换景深度。"
                        : "本镜尚未生成视频片段。可点击右上角「+ 生成本镜视频」或切至「节点画布」连线直出。"
                    }</div>`
                  : `<div class="shootout-grid" data-shot-takes-grid="${escHtml(shot.id)}">
                      ${activeVideoJobs.map((aj) => renderGeneratingCardHtml(aj)).join("")}
                      ${completedOrFailed
                        .map((vj) => {
                          const role = vj.take_role || (shot.locked_video_job_id === vj.id ? "primary" : "candidate");
                          const rMeta = takeRoleMeta(role);
                          const isMediaVideo = isSucceededVideoTake(vj);
                          const safeVideoSrc = isMediaVideo ? toPlayableVideoUrl(vj.output_r2_url) : "";
                          const srcVar = vj.source_variant_id
                            ? state.variants.find((x) => x.id === vj.source_variant_id)
                            : slots.activeStart;
                          const posterUrl = srcVar?.r2_url ? toThumbUrl(srcVar.r2_url, 480) : "";
                          const isDraft = isDraftTierJob(vj);
                          const has4k = Boolean(vj.upscaled_r2_url);
                          const tb = getJobTrimBounds(vj);
                          const relightTag = extractRelightStrengthTag(vj);

                          return `
                            <div class="media-card ${role === "primary" && isMediaVideo ? "is-locked" : ""}">
                              <div class="media-thumb-wrap aspect-9-16">
                                ${
                                  isMediaVideo
                                    ? `<div class="ws-video-lazy-wrap">
                                         <video id="takeVid_${escHtml(vj.id)}" data-src="${escHtml(safeVideoSrc)}" ${posterUrl ? `poster="${escHtml(posterUrl)}"` : ""} crossorigin="anonymous" controls playsinline preload="none"></video>
                                         <button type="button" class="ws-video-play-overlay" data-lazy-play-video="takeVid_${escHtml(vj.id)}" title="点击加载并播放视频流">
                                           <span class="ws-video-play-circle">▶</span>
                                           <span class="ws-video-play-label">点击播放</span>
                                         </button>
                                       </div>`
                                    : `<div style="height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:16px;text-align:center;" class="text-xs text-muted">
                                        <div class="ws-badge ${vj.status === "FAILED" ? "ws-badge-err" : "ws-badge-warn"}">${escHtml(jobStatusText(vj.status))}</div>
                                        <div style="margin-top:8px;">${escHtml(vj.engine)}</div>
                                        ${vj.error_msg ? `<div class="text-xxs" style="color:var(--ws-rose);margin-top:6px;">${escHtml(vj.error_msg)}</div>` : ""}
                                      </div>`
                                }
                                <div class="media-overlay-top">
                                  <div class="flex-row flex-wrap" style="gap:4px;">
                                    <span class="ws-badge ws-badge-crimson">${escHtml(vj.engine)}</span>
                                    ${relightTag ? `<span class="ws-badge ${relightTag.cls}">${escHtml(relightTag.label)}</span>` : ""}
                                    ${isDraft ? `<span class="ws-badge ws-badge-warn">试拍草稿</span>` : ""}
                                    ${has4k ? `<span class="ws-badge ws-badge-gold">4K</span>` : ""}
                                  </div>
                                  <span class="ws-badge ${rMeta.cls}">${rMeta.label}</span>
                                </div>
                              </div>

                              <div class="media-card-body">
                                <div class="flex-row justify-between text-xxs text-muted">
                                  <span>${vj.seed ? `Seed: ${vj.seed}` : "自动种子"}</span>
                                  <span class="text-gold mono">${vj.estimated_cost_usd ? formatUsd(vj.estimated_cost_usd) : ""}</span>
                                </div>
                                ${
                                  vj.qc_status === "black_frame"
                                    ? `<div class="qc-alert-banner"><span>⚠ 废片哨兵：疑似黑帧/异常过小</span></div>`
                                    : ""
                                }
                                <div class="text-xxs text-muted line-clamp-2">${escHtml(vj.prompt)}</div>

                                ${
                                  isMediaVideo
                                    ? `<div class="stack-sm">
                                        <div class="ws-grid-3" style="gap:4px;">
                                          <button type="button" class="ws-btn ws-btn-sm ${role === "primary" ? "ws-btn-gold" : "ws-btn-surface"}" data-set-take-role="primary" data-job-id="${escHtml(vj.id)}">★ 主选</button>
                                          <button type="button" class="ws-btn ws-btn-sm ${role === "audition" ? "ws-btn-gold" : "ws-btn-ghost"}" data-set-take-role="audition" data-job-id="${escHtml(vj.id)}">◎ 试演</button>
                                          <button type="button" class="ws-btn ws-btn-sm ${role === "candidate" ? "ws-btn-surface" : "ws-btn-ghost"}" data-set-take-role="candidate" data-job-id="${escHtml(vj.id)}">候选</button>
                                        </div>

                                        <div class="flex-row flex-wrap" style="gap:4px;">
                                          <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" style="flex:1;"
                                            data-toggle-take-qa="${escHtml(vj.id)}"
                                            data-qa-video-id="takeVid_${escHtml(vj.id)}">
                                            🎞 5帧QA与裁切${tb.hasCustomTrim ? ` (${tb.trimIn.toFixed(1)}-${tb.trimOut.toFixed(1)}s)` : ""}
                                          </button>
                                          <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost"
                                            data-extract-frame-job="${escHtml(vj.id)}"
                                            data-shot-id="${escHtml(shot.id)}"
                                            title="截取当前帧为新母板并直存 R2">
                                            📸 截帧
                                          </button>
                                          ${
                                            isDraft
                                              ? `<button type="button" class="ws-btn ws-btn-sm ws-btn-gold"
                                                  data-upgrade-hero-job="${escHtml(vj.id)}"
                                                  title="将低价试拍草稿沿用提示词与首尾帧一键升档至旗舰终版模型">
                                                  ↑ 升档终版
                                                </button>`
                                              : ""
                                          }
                                        </div>

                                        <div class="hidden" data-take-qa-panel="${escHtml(vj.id)}">
                                          ${renderVideoQaAndTrimHtml(vj, {
                                            compact: true,
                                            targetVideoId: `takeVid_${vj.id}`,
                                            posterUrl,
                                          })}
                                        </div>
                                      </div>`
                                    : ""
                                }
                              </div>
                            </div>`;
                        })
                        .join("")}
                    </div>`
              }
            </div>`;
        })
        .join("")}
    </div>
  `;
}

function renderShootStageHtml(activeProj, projShots, projVars, projJobs) {
  const shootSub = state.shootSubView === "takes" ? "takes" : "graph";
  const videoI2vProviders = (state.providers || []).filter(
    (p) => p.capability === "video.i2v" || p.capability === "video.flf"
  );

  return `
    <div class="stack-md">
      <!-- 片场精简子栏：节点画布 ⇄ 试演卡片 + 批量出片 -->
      <div class="ws-shoot-subbar">
        <div class="ng-mode-seg" role="tablist" aria-label="片场视图切换">
          <button type="button" data-shoot-sub="graph" class="ng-mode-seg-btn ${shootSub === "graph" ? "active" : ""}">
            节点画布
          </button>
          <button type="button" data-shoot-sub="takes" class="ng-mode-seg-btn ${shootSub === "takes" ? "active" : ""}">
            试演卡片
          </button>
        </div>

        <div class="flex-row flex-wrap" style="gap:6px;">
          <select id="batchVideoEngineSelect" class="ws-select" style="width:auto;padding:5px 8px;font-size:11.5px;">
            ${videoI2vProviders.map((p) => `<option value="${escHtml(p.id)}">${escHtml(p.name)}</option>`).join("")}
          </select>
          <label class="flex-row text-xxs text-muted" style="cursor:pointer;">
            <input type="checkbox" id="batchShootoutChk" />
            <span>双模型盲测</span>
          </label>
          <select id="batchSecondVideoEngineSelect" class="ws-select hidden" style="width:auto;padding:5px 8px;font-size:11.5px;">
            ${videoI2vProviders
              .map((p, idx) => `<option value="${escHtml(p.id)}" ${idx === 2 ? "selected" : ""}>对比: ${escHtml(p.name)}</option>`)
              .join("")}
          </select>
          <button type="button" class="ws-btn ws-btn-crimson ws-btn-sm" id="pushAllLockedVideoBtn">
            🎬 一键推 A/C 定稿分镜生视频
          </button>
        </div>
      </div>

      ${
        shootSub === "graph"
          ? `<div id="videoNodeGraphHost"></div>`
          : renderShootTakesBodyHtml(activeProj, projShots, projVars, projJobs)
      }
    </div>
  `;
}

// ==================== Stage ④ 精剪交付（Finish）：3200K + 胶片颗粒统一预览 + 4K SeedVR2 + 三轨时间轴 ====================

function renderFinishStageHtml(activeProj, projShots, projJobs, roughCutSequence) {
  const audioProviders = (state.providers || []).filter((p) => p.capability.startsWith("audio."));
  const audioJobs = projJobs.filter((j) => isAudioJob(j) && j.status === "SUCCEEDED");
  const sfxJobs = audioJobs.filter((j) => j.engine === "elevenlabs:sfx" || String(j.output_r2_url || "").includes("sfx"));
  const upscalingCount = projJobs.filter((j) => isUpscaleJob(j) && isActiveJobStatus(j.status)).length;
  const upscaledReadyCount = roughCutSequence.filter((x) => Boolean(x.job?.upscaled_r2_url)).length;
  const lutOn = Boolean(state.lutPreviewEnabled);
  const roomToneUrl = String(activeProj.room_tone_r2_url || "").trim();

  const expandedTrimItem = finishExpandedTrimJobId
    ? roughCutSequence.find((x) => x.job.id === finishExpandedTrimJobId)
    : null;

  return `
    <div class="stack-md">
      <!-- 顶部精剪与交付主操作栏 -->
      <div class="ws-panel flex-row justify-between flex-wrap" style="gap:10px;padding:12px 16px;">
        <div class="flex-row flex-wrap" style="gap:8px;">
          <h3 style="font-size:15px;margin:0;" class="text-gold">④ 精剪调色与母带交付</h3>
          <span class="ws-badge">${roughCutSequence.length} / ${projShots.length} 镜可连播</span>
          ${
            upscaledReadyCount > 0
              ? `<span class="ws-badge ws-badge-gold">✦ 4K 母带就绪 ${upscaledReadyCount}/${roughCutSequence.length}</span>`
              : ""
          }
          ${upscalingCount > 0 ? `<span class="ws-badge ws-badge-warn">SeedVR2 超分运行中 (${upscalingCount})</span>` : ""}
        </div>

        <div class="flex-row flex-wrap" style="gap:8px;">
          <button type="button" id="toggleLutPreviewBtn" class="ws-btn ws-btn-sm ${lutOn ? "ws-btn-gold" : "ws-btn-surface"}">
            ${lutOn ? "✦ 3200K + 胶片颗粒统一预览：开" : "3200K + 胶片颗粒统一预览：关"}
          </button>
          <button type="button" id="batchUpscale4kBtn" class="ws-btn ws-btn-sm ws-btn-surface" ${roughCutSequence.length === 0 ? "disabled" : ""}>
            ✦ 一键统一 4K 超分 (SeedVR2)
          </button>
          <button type="button" id="openFcpExportBtn" class="ws-btn ws-btn-sm ws-btn-crimson" data-open-fcp-export="1">
            📦 导出 FCPXML / 离线包
          </button>
        </div>
      </div>

      <!-- 预览监视器（包裹 .ws-lut-frame 支持 3200K 暖调 + 35mm SVG 胶片颗粒统一质感预览） -->
      <div class="ws-panel stack-md">
        <div class="flex-row justify-between flex-wrap" style="gap:10px;">
          <span id="roughCutNowPlaying" class="text-xs text-gold" style="font-weight:600;">
            ${
              roughCutSequence.length > 0
                ? `就绪：点击「▶ 全片连播」按 Smart Trim 区间无缝预览${roomToneUrl ? "（自动叠加 22% 剧院环境底噪）" : ""}`
                : "尚无已完成视频片段，请先前往「③ 片场」生成至少一段视频。"
            }
          </span>
          <div class="flex-row flex-wrap" style="gap:6px;">
            <button type="button" class="ws-btn ws-btn-crimson ws-btn-sm" id="playRoughCutBtn" ${roughCutSequence.length === 0 ? "disabled" : ""}>
              ▶ 全片连播 (${roughCutSequence.length} 镜)
            </button>
            <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="pauseRoughCutBtn" ${roughCutSequence.length === 0 ? "disabled" : ""}>
              ⏸ 暂停
            </button>
          </div>
        </div>

        ${
          roughCutSequence.length === 0
            ? `<div class="ws-panel-subtle text-xs text-muted" style="text-align:center;padding:34px 16px;">
                当前无成片可预览。前往「③ 片场」生成并选定各镜视频片段后，即可在此开启 3200K + 胶片颗粒统一预演、L-Cut 混音与 SeedVR2 4K 超分交付。
              </div>`
            : `<div class="ws-finish-monitor">
                <div class="ws-lut-frame ${lutOn ? "ws-lut-3200k is-lut-on" : ""}" id="finishLutFrame">
                  <video id="roughCutVideoEl" controls playsinline></video>
                  <div class="ws-lut-grain" aria-hidden="true"></div>
                  <span class="ws-lut-badge">${lutOn ? "WANGSHU 3200K + 35mm GRAIN · ON" : "REC.709 原色"}</span>
                </div>
                <audio id="roughCutAudioEl" class="hidden"></audio>
                <audio id="roughCutRoomToneEl" class="hidden" loop></audio>
              </div>`
        }
      </div>

      <!-- 极简三轨时间轴：Track 1 主视频轨 / Track 2 旁白 Foley (L-Cut) / Track 3 环境底噪 (Room Tone) -->
      <div class="ws-finish-tracks">
        <!-- Track 1 · 主视频轨 -->
        <div class="ws-track-row">
          <div class="ws-track-head">
            <span class="ws-badge ws-badge-gold">V1</span>
            <div>
              <div class="text-xs text-ivory" style="font-weight:600;">主视频轨</div>
              <div class="text-xxs text-muted">点击预览 · 支持行内裁切</div>
            </div>
          </div>
          <div class="ws-track-body">
            ${
              roughCutSequence.length === 0
                ? `<div class="text-xs text-muted" style="padding:8px 4px;">暂无已入轨视频片段</div>`
                : `<div class="rough-cut-timeline" id="roughCutTimeline">
                    ${roughCutSequence
                      .map((item, idx) => {
                        const tb = getJobTrimBounds(item.job);
                        const startS = tb.hasCustomTrim ? tb.trimIn : 0.45;
                        const endS = tb.hasCustomTrim
                          ? tb.trimOut
                          : Math.min(tb.duration, 0.45 + Number(item.shot.edit_duration || 3.2));
                        const has4k = Boolean(item.job.upscaled_r2_url);
                        const isTrimOpen = finishExpandedTrimJobId === item.job.id;
                        const tMode = getShotMode(item.shot);
                        const tMeta = SHOT_MODE_META[tMode] || SHOT_MODE_META.ai_story;
                        return `
                          <div class="rough-cut-seg" data-rough-idx="${idx}" role="button" tabindex="0">
                            <div class="flex-row justify-between" style="gap:4px;">
                              <div class="flex-row" style="gap:4px;">
                                <strong class="text-gold">${escHtml(item.shot.code)}</strong>
                                <span class="ws-badge ${tMeta.badgeCls}" style="font-size:9.5px;padding:1px 5px;">${escHtml(tMeta.shortLabel)}</span>
                              </div>
                              <span class="text-xxs text-muted mono">${startS.toFixed(1)}–${endS.toFixed(1)}s</span>
                            </div>
                            <div class="flex-row flex-wrap" style="gap:4px;margin-top:3px;">
                              ${
                                item.isPrimary
                                  ? `<span class="ws-badge ws-badge-ok" style="font-size:10px;padding:1px 5px;">★ 主选</span>`
                                  : `<span class="ws-badge ws-badge-warn" style="font-size:10px;padding:1px 5px;">◎ 暂用候选</span>`
                              }
                              ${has4k ? `<span class="ws-badge ws-badge-gold" style="font-size:10px;padding:1px 5px;">4K</span>` : ""}
                            </div>
                            <div class="flex-row justify-between" style="margin-top:5px;gap:4px;">
                              <span class="text-xxs text-muted" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(item.job.engine)}</span>
                              <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-finish-toggle-trim="${escHtml(item.job.id)}" style="padding:1px 6px;font-size:10px;color:var(--ws-gold);">
                                ${isTrimOpen ? "收起裁切" : "✂ 裁切"}
                              </button>
                            </div>
                          </div>`;
                      })
                      .join("")}
                  </div>`
            }
            ${
              expandedTrimItem
                ? `<div class="ws-finish-inline-trim" id="finishInlineTrimHost" data-trim-job-id="${escHtml(expandedTrimItem.job.id)}">
                    <div class="flex-row justify-between" style="margin-bottom:6px;">
                      <span class="text-xs text-gold" style="font-weight:600;">✂ 行内 Smart Trim · ${escHtml(expandedTrimItem.shot.code)} (${escHtml(expandedTrimItem.job.engine)})</span>
                      <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" id="closeFinishTrimBtn" style="padding:2px 7px;">关闭</button>
                    </div>
                    ${renderVideoQaAndTrimHtml(expandedTrimItem.job, {
                      compact: false,
                      targetVideoId: "roughCutVideoEl",
                      posterUrl: "",
                    })}
                  </div>`
                : ""
            }
          </div>
        </div>

        <!-- Track 2 · 旁白 / Foley 音效轨（支持 L-Cut 提前入声偏移） -->
        <div class="ws-track-row">
          <div class="ws-track-head">
            <span class="ws-badge ws-badge-crimson">A1</span>
            <div>
              <div class="text-xs text-ivory" style="font-weight:600;">旁白 / Foley</div>
              <div class="text-xxs text-muted">支持 L-Cut 提前入声</div>
            </div>
          </div>
          <div class="ws-track-body stack-sm">
            ${
              audioJobs.length === 0
                ? `<div class="text-xs text-muted">暂无旁白或拟音片段，可直接在下方调用 ElevenLabs 生成并入轨。</div>`
                : `<div class="stack-sm">
                    ${audioJobs
                      .map((aj) => {
                        const shotIdx = projShots.findIndex(
                          (s) => s.id === aj.shot_id || (aj.shot_code && s.code === aj.shot_code)
                        );
                        const isFirstShot = shotIdx === 0;
                        const curOffset = Number(aj.audio_offset_sec ?? 0);
                        const isSelectedPreview = state.selectedAudioJobId === aj.id;
                        return `
                          <div class="ws-lcut-row">
                            <div class="flex-row flex-wrap" style="gap:6px;flex:1;min-width:200px;">
                              <span class="ws-badge ws-badge-gold">${escHtml(aj.shot_code || "全片")}</span>
                              <span class="ws-badge">${escHtml(aj.engine || "elevenlabs")}</span>
                              <span class="text-xs text-ivory">${escHtml(aj.prompt || "已归档音频")}</span>
                              ${!aj.output_r2_url ? `<span class="text-xxs text-muted">(演示样例)</span>` : ""}
                            </div>
                            <div class="flex-row flex-wrap" style="gap:6px;">
                              <label class="flex-row text-xxs text-muted" style="gap:4px;">
                                <span>L-Cut 偏移(s):</span>
                                <input type="number"
                                       class="ws-input mono"
                                       data-audio-offset-input="${escHtml(aj.id)}"
                                       data-is-first-shot="${isFirstShot ? "1" : "0"}"
                                       value="${curOffset}"
                                       step="0.1"
                                       min="${isFirstShot ? "0" : "-3"}"
                                       max="5"
                                       style="width:74px;padding:3px 6px;font-size:11.5px;text-align:center;" />
                              </label>
                              <button type="button"
                                      class="ws-btn ws-btn-sm ws-btn-gold"
                                      data-save-audio-offset="${escHtml(aj.id)}"
                                      data-is-first-shot="${isFirstShot ? "1" : "0"}">
                                保存偏移
                              </button>
                              ${
                                aj.output_r2_url
                                  ? `<button type="button"
                                             class="ws-btn ws-btn-sm ${isSelectedPreview ? "ws-btn-crimson" : "ws-btn-surface"}"
                                             data-select-preview-audio="${escHtml(aj.id)}">
                                       ${isSelectedPreview ? "✓ 连播试听中" : "叠加试听"}
                                     </button>`
                                  : ""
                              }
                            </div>
                          </div>`;
                      })
                      .join("")}
                  </div>`
            }

            <!-- 精简行内 ElevenLabs 生成器 -->
            <div class="flex-row flex-wrap" style="gap:6px;padding-top:6px;border-top:1px dashed var(--ws-border);">
              <select id="quickAudioEngineSelect" class="ws-select" style="width:auto;font-size:12px;">
                ${audioProviders.map((ap) => `<option value="${escHtml(ap.id)}">${escHtml(ap.name)}</option>`).join("")}
              </select>
              <input id="quickAudioPromptInput" type="text" class="ws-input" style="flex:1;min-width:220px;font-size:12px;" placeholder="输入俄语旁白台词（如：Тишина за секунду до выхода.）或 Foley 拟音描述..." />
              <button type="button" class="ws-btn ws-btn-sm ws-btn-gold" id="submitQuickAudioBtn">✦ 生成音频并入轨</button>
            </div>
          </div>
        </div>

        <!-- Track 3 · 环境底噪 (Room Tone) 轨 -->
        <div class="ws-track-row">
          <div class="ws-track-head">
            <span class="ws-badge ws-badge-celadon">A2</span>
            <div>
              <div class="text-xs text-ivory" style="font-weight:600;">环境底噪</div>
              <div class="text-xxs text-muted">Room Tone · 22% 铺底</div>
            </div>
          </div>
          <div class="ws-track-body">
            <div class="flex-row justify-between flex-wrap" style="gap:8px;">
              <div class="flex-row flex-wrap" style="gap:6px;">
                ${
                  roomToneUrl
                    ? `<span class="ws-badge ws-badge-ok">✓ 已绑定环境底噪</span>
                       <span class="text-xxs text-muted mono">${escHtml(roomToneUrl.split("/").pop() || roomToneUrl)}</span>`
                    : `<span class="ws-badge">尚未绑定环境底噪（连播时仅播放主视频与旁白）</span>`
                }
              </div>

              <div class="flex-row flex-wrap" style="gap:6px;">
                <button type="button" class="ws-btn ws-btn-sm ws-btn-gold" id="genRoomToneBtn">
                  ✦ 生成 3200K 剧院环境底噪 (ElevenLabs SFX)
                </button>
                <select id="bindRoomToneSelect" class="ws-select" style="width:auto;min-width:170px;font-size:11.5px;">
                  <option value="">选择已有音效作为底噪...</option>
                  ${sfxJobs
                    .filter((x) => x.output_r2_url)
                    .map(
                      (sj) =>
                        `<option value="${escHtml(sj.output_r2_url)}" ${sj.output_r2_url === roomToneUrl ? "selected" : ""}>${escHtml((sj.prompt || "SFX 音效").slice(0, 26))}</option>`
                    )
                    .join("")}
                </select>
                <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" id="bindRoomToneBtn">绑定底噪</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

// ==================== 主渲染入口 ====================

export function renderVideoStudio() {
  const host = document.getElementById("viewVideoStudio");
  if (!host) return;

  const sku = getActiveSku();
  const vidProjects = getSkuProjects("video");
  const activeProj =
    vidProjects.find((p) => p.id === state.activeProjectId) ||
    vidProjects.find((p) => p.id === state.activeVideoProjectId) ||
    vidProjects[0] ||
    null;

  if (!activeProj) {
    host.innerHTML = `
      <div class="ws-panel stack-md" style="text-align:center;padding:48px 20px;">
        <h3 style="font-size:18px;">当前 SKU (${escHtml(sku?.code || "WS-LIP-001")}) 暂无视频广告企划</h3>
        <p class="text-xs text-muted">点击下方按钮创建商业短视频或单时空微电影企划，或通过 AI 导演接口自动推送结构化分镜包。</p>
        <div>
          <button type="button" class="ws-btn ws-btn-crimson" data-open-new-campaign="video">+ 新建视频广告企划</button>
        </div>
      </div>`;
    return;
  }

  if (state.cloudMode && state.activeProjectId !== activeProj.id) {
    refreshWorkspace(activeProj.id);
    return;
  }

  syncVideoViewMode();
  const stage = state.videoStage;
  const isAiPaused = Number(activeProj.ai_paused || 0) === 1;
  const projShots = state.shots
    .filter((s) => s.project_id === activeProj.id)
    .sort((a, b) => a.sort_order - b.sort_order);
  const projVars = state.variants.filter((v) => v.project_id === activeProj.id);
  const projJobs = state.jobs.filter((j) => j.project_id === activeProj.id);
  const skuProductRefs = state.skuAssets.filter((a) => a.sku_id === (activeProj.sku_id || "WS-LIP-001"));
  const activeJobsCount = projJobs.filter((j) => isActiveJobStatus(j.status)).length;
  const cost = state.costSummary || { project_cost_usd: 0, today_team_cost_usd: 0 };

  // 构造全片顺序连播序列（优先各镜主选片段，其次暂用候选视频）
  const roughCutSequence = projShots
    .map((shot) => {
      const shotVids = projJobs.filter((j) => j.shot_id === shot.id && isSucceededVideoTake(j));
      const primary = shotVids.find((j) => j.take_role === "primary" || j.id === shot.locked_video_job_id) || null;
      const chosen = primary || shotVids[0] || null;
      return {
        shot,
        job: chosen,
        isPrimary: Boolean(primary),
      };
    })
    .filter((x) => x.job);

  const hudDotCls = activeJobsCount > 0 ? "is-busy" : state.liveMonitorEnabled ? "is-live" : "is-idle";
  const hudStatusLabel =
    activeJobsCount > 0
      ? `AI 生成中 (${activeJobsCount}) · ${formatUsd(cost.project_cost_usd)}`
      : `AI 导演空闲 · ${formatUsd(cost.project_cost_usd)}`;

  let stageBodyHtml = "";
  if (stage === "prep") {
    stageBodyHtml = renderPrepStageHtml(activeProj, projShots);
  } else if (stage === "storyboard") {
    stageBodyHtml = renderStoryboardStageHtml(activeProj, projShots, projVars, projJobs, skuProductRefs);
  } else if (stage === "shoot") {
    stageBodyHtml = renderShootStageHtml(activeProj, projShots, projVars, projJobs);
  } else {
    stageBodyHtml = renderFinishStageHtml(activeProj, projShots, projJobs, roughCutSequence);
  }

  host.innerHTML = `
    <div class="stack-md">
      <!-- 1. 极简单行顶栏：项目切换 + 四阶段切换器 + 极简 Director HUD（仅 1 状态胶囊 + 1 接管按钮） -->
      <div class="ws-panel ws-cinema-topbar ${isAiPaused ? "is-human-override-bar" : ""}" id="videoMonitorTopBar">
        <div class="ws-cinema-topbar-left">
          <select id="vidCampaignSelect" class="ws-select ws-cinema-proj-select" aria-label="切换视频企划">
            ${vidProjects
              .map(
                (p) =>
                  `<option value="${escHtml(p.id)}" ${p.id === activeProj.id ? "selected" : ""}>${escHtml(p.code)} · ${escHtml(p.title)}</option>`
              )
              .join("")}
          </select>

          <nav class="ws-stage-nav" aria-label="四阶段电影制片流程">
            ${[
              ["prep", "① 筹备"],
              ["storyboard", "② 分镜"],
              ["shoot", "③ 片场"],
              ["finish", "④ 精剪交付"],
            ]
              .map(
                ([val, lbl]) => `
                <button type="button" data-vid-stage="${val}" class="ws-stage-btn ${stage === val ? "active" : ""}">
                  ${lbl}
                </button>`
              )
              .join("")}
          </nav>
        </div>

        <div class="ws-director-hud">
          <button type="button"
                  id="directorHudStatusBtn"
                  class="ws-hud-capsule ${state.showActivityDrawer ? "is-open" : ""}"
                  title="点击展开/收起「实时制作过程流」抽屉">
            <span class="ws-hud-dot ${hudDotCls}"></span>
            <span>${escHtml(hudStatusLabel)}</span>
          </button>

          <button type="button"
                  id="toggleAiPauseBtn"
                  class="ws-btn ws-btn-sm ${isAiPaused ? "ws-btn-gold" : "ws-btn-surface"}"
                  style="${isAiPaused ? "box-shadow:0 0 14px rgba(222,186,118,0.35);" : "border-color:rgba(222,186,118,0.52);color:var(--ws-gold);"}">
            ${isAiPaused ? "▶ 恢复 AI 协同" : "⏸ 暂停 AI 接管"}
          </button>
        </div>
      </div>

      ${
        isAiPaused
          ? `<div class="human-override-strip" id="humanOverrideStatusStrip">
              <span>✋ 人工接管保护已开启：AI 自动推进已暂停，你现在可以自由调整脚本、分镜连线与定稿选择，完成后点击「▶ 恢复 AI 协同」。</span>
            </div>`
          : ""
      }

      <!-- Live 柔和非打断同步提示条 -->
      <div id="videoLivePendingHost">${renderLivePendingBannerHtml()}</div>

      <!-- 2. 当前阶段主工作区 + 右侧可滑出「实时制作过程流」抽屉 -->
      <div class="video-studio-shell ${state.showActivityDrawer ? "with-feed-drawer" : ""}">
        <div class="stack-md" style="min-width:0;">
          ${stageBodyHtml}
        </div>
        ${state.showActivityDrawer ? renderDirectorActivityFeedHtml(activeProj) : ""}
      </div>
    </div>
  `;

  if (stage === "shoot" && state.shootSubView === "graph") {
    const graphHost = document.getElementById("videoNodeGraphHost");
    if (graphHost) renderVideoNodeGraph(graphHost, activeProj, projShots, projVars, projJobs);
  }

  attachMediaHealthProbes(host);
  bindBeforeAfterSliders(host);
  mountLivePlate3FrameStrips(host);
  bindVideoStudioEvents(activeProj, sku, projShots, projVars, projJobs, skuProductRefs, roughCutSequence);
  ensureLiveMonitorTimer(activeProj);
}

// ==================== 全量事件绑定 ====================

function bindVideoStudioEvents(activeProj, sku, projShots, projVars, projJobs, skuProductRefs, roughCutSequence) {
  // 1. 切换视频企划
  document.getElementById("vidCampaignSelect")?.addEventListener("change", (e) => {
    state.activeVideoProjectId = e.target.value;
    state.activeProjectId = e.target.value;
    state.graphState = null;
    state.liveLastSeq = 0;
    state.liveLastSyncedAt = "";
    state.remoteGraphNotice = "";
    state.uiPrefs.pendingLiveUpdate = false;
    state.uiPrefs.pendingLiveSummary = "";
    finishExpandedTrimJobId = "";
    state.syncUrlHash?.();
    refreshWorkspace(e.target.value);
  });

  // 2. 四阶段切换器
  document.querySelectorAll("[data-vid-stage]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextStage = btn.dataset.vidStage;
      if (!["prep", "storyboard", "shoot", "finish"].includes(nextStage)) return;
      state.videoStage = nextStage;
      if (nextStage === "shoot" && state.shootSubView === "graph") {
        state.showActivityDrawer = false;
      }
      syncVideoViewMode();
      state.syncUrlHash?.();
      renderVideoStudio();
    });
  });

  // 3. 极简 Director HUD：点击状态胶囊展开/收起「实时制作过程流」抽屉
  document.getElementById("directorHudStatusBtn")?.addEventListener("click", () => {
    state.showActivityDrawer = !state.showActivityDrawer;
    rerenderPreservingScroll();
  });
  document.getElementById("collapseActivityDrawerBtn")?.addEventListener("click", () => {
    state.showActivityDrawer = false;
    rerenderPreservingScroll();
  });

  // Live 5s 自动同步开关（收纳于过程流抽屉内）
  document.getElementById("toggleLiveMonitorBtn")?.addEventListener("click", () => {
    state.liveMonitorEnabled = !state.liveMonitorEnabled;
    showToast(
      state.liveMonitorEnabled
        ? "已开启 ● Live 实时同步（每 5 秒自动增量同步制作进度）"
        : "已暂停 Live 自动刷新，可随时点击恢复",
      "info"
    );
    rerenderPreservingScroll();
  });

  document.querySelectorAll("[data-feed-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activityFilter = btn.dataset.feedFilter;
      rerenderPreservingScroll();
    });
  });

  // 4. 一键「⏸ 暂停 AI 接管」⇄「▶ 恢复 AI 协同」
  document.getElementById("toggleAiPauseBtn")?.addEventListener("click", async () => {
    const nextPaused = Number(activeProj.ai_paused || 0) === 1 ? 0 : 1;
    if (state.cloudMode) {
      try {
        const res = await apiCall(`/projects/${encodeURIComponent(activeProj.id)}/ai-pause`, "POST", {
          paused: nextPaused === 1,
        });
        activeProj.ai_paused = Number(res.ai_paused || 0);
        if (res.activity) {
          state.activityLogs = [res.activity, ...(state.activityLogs || []).filter((x) => x.id !== res.activity.id)].slice(0, 80);
        }
        showToast(
          nextPaused
            ? "✋ 已开启人工接管：AI 自动推进已暂停，可安心调整连线、提示词与定稿"
            : "▶ 已恢复 AI 协同自动推进",
          "success"
        );
        rerenderPreservingScroll();
      } catch (err) {
        showToast(`切换人工接管状态失败: ${err.message}`, "error");
      }
    } else {
      activeProj.ai_paused = nextPaused;
      appendLocalActivity({
        projectId: activeProj.id,
        actor: state.user?.username || "chris",
        actionType: "ai_paused",
        targetType: "project",
        targetId: activeProj.id,
        summary: nextPaused
          ? `[${state.user?.username || "chris"}] 开启人工接管保护，AI 自动推进已暂停`
          : `[${state.user?.username || "chris"}] 解除人工接管，恢复 AI 实时协同`,
        detail: { ai_paused: nextPaused, manual_override: nextPaused },
      });
      saveLocalDemoStore();
      showToast(nextPaused ? "✋ 已开启人工接管" : "▶ 已恢复 AI 协同", "success");
      rerenderPreservingScroll();
    }
  });

  // 过程流点击定位节点 -> 自动切至「③ 片场 → 节点画布」并高亮
  document.querySelectorAll("[data-locate-log]").forEach((el) => {
    el.addEventListener("click", () => {
      const logId = el.dataset.locateLog;
      const log = (state.activityLogs || []).find((x) => x.id === logId);
      if (!log) return;
      const detail = parseLogDetail(log.detail_json);

      if (state.videoStage !== "shoot" || state.shootSubView !== "graph") {
        state.videoStage = "shoot";
        state.shootSubView = "graph";
        syncVideoViewMode();
        state.syncUrlHash?.();
        renderVideoStudio();
      }
      const ok = focusGraphTarget(log.target_id, detail);
      if (ok) {
        const graphHost = document.getElementById("videoNodeGraphHost");
        const pShots = state.shots.filter((s) => s.project_id === activeProj.id).sort((a, b) => a.sort_order - b.sort_order);
        const pVars = state.variants.filter((v) => v.project_id === activeProj.id);
        const pJobs = state.jobs.filter((j) => j.project_id === activeProj.id);
        if (graphHost) renderVideoNodeGraph(graphHost, activeProj, pShots, pVars, pJobs);
        graphHost?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        showToast("已高亮定位到片场画布对应节点/连线", "success");
      } else {
        showToast("该日志为项目级事件（未绑定具体画布节点）", "info");
      }
    });
  });

  // Live 延迟同步横幅一键应用
  document.getElementById("applyPendingLiveBtn")?.addEventListener("click", () => {
    state.uiPrefs.pendingLiveUpdate = false;
    state.uiPrefs.pendingLiveSummary = "";
    rerenderPreservingScroll();
  });

  // ==================== Stage ① 筹备事件 ====================

  document.getElementById("prepScriptTextarea")?.addEventListener("input", (e) => {
    if (!state.prepScriptDraftMap) state.prepScriptDraftMap = {};
    const val = e.target.value;
    if (val === (activeProj.script_body ?? "")) {
      delete state.prepScriptDraftMap[activeProj.id];
      document.getElementById("prepScriptDraftBadge")?.classList.add("hidden");
    } else {
      state.prepScriptDraftMap[activeProj.id] = val;
      document.getElementById("prepScriptDraftBadge")?.classList.remove("hidden");
    }
  });

  document.getElementById("savePrepScriptBtn")?.addEventListener("click", async () => {
    const nextScript = document.getElementById("prepScriptTextarea")?.value ?? "";
    activeProj.script_body = nextScript;
    if (state.cloudMode) {
      try {
        await apiCall("/projects/upsert", "POST", {
          ...activeProj,
          script_body: nextScript,
        });
        if (state.prepScriptDraftMap) delete state.prepScriptDraftMap[activeProj.id];
        document.getElementById("prepScriptDraftBadge")?.classList.add("hidden");
        showToast("已保存结构化脚本正文", "success");
      } catch (err) {
        showToast(`保存脚本失败: ${err.message}`, "error");
      }
    } else {
      saveLocalDemoStore();
      if (state.prepScriptDraftMap) delete state.prepScriptDraftMap[activeProj.id];
      document.getElementById("prepScriptDraftBadge")?.classList.add("hidden");
      showToast("已保存结构化脚本正文（本地演示模式）", "success");
    }
  });

  // 切换 @Element 候选角度图
  document.querySelectorAll("[data-toggle-element-url]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.elementIdx);
      const url = btn.dataset.toggleElementUrl;
      const list = getProjectElementsState(activeProj);
      const el = list[idx];
      if (!el || !url) return;
      if (el.urls.includes(url)) {
        el.urls = el.urls.filter((u) => u !== url);
      } else {
        el.urls = [...el.urls, url];
      }
      rerenderPreservingScroll();
    });
  });

  // 修改 @Element 标签名
  document.querySelectorAll("[data-element-tag-idx]").forEach((inp) => {
    inp.addEventListener("input", (e) => {
      const idx = Number(inp.dataset.elementTagIdx);
      const list = getProjectElementsState(activeProj);
      if (list[idx]) list[idx].tag = e.target.value.trim() || `@Element${idx + 1}`;
    });
  });

  // 保存 @Element 元素绑定 -> POST /api/projects/:id/elements
  document.getElementById("saveElementsBtn")?.addEventListener("click", async () => {
    const list = getProjectElementsState(activeProj);
    const elementsJson = JSON.stringify(list);
    const payload = {
      elements_json: elementsJson,
      room_tone_r2_url: activeProj.room_tone_r2_url || "",
      lut_preset: activeProj.lut_preset || "wangshu_3200k",
    };

    if (state.cloudMode) {
      try {
        await apiCall(`/projects/${encodeURIComponent(activeProj.id)}/elements`, "POST", payload);
        activeProj.elements_json = elementsJson;
        showToast("已保存项目 @Element / @Image 多视角元素绑定", "success");
        await refreshWorkspace(activeProj.id);
      } catch (err) {
        showToast(`保存元素绑定失败: ${err.message}`, "error");
      }
    } else {
      activeProj.elements_json = elementsJson;
      appendLocalActivity({
        projectId: activeProj.id,
        actor: state.user?.username || "chris",
        actionType: "elements_update",
        targetType: "project",
        targetId: activeProj.id,
        summary: `已更新 ${list.map((x) => `${x.tag}(${x.urls.length}图)`).join(" · ")} 多视角元素绑定`,
      });
      saveLocalDemoStore();
      showToast("已保存 @Element / @Image 多视角元素绑定（本地演示已持久化）", "success");
      rerenderPreservingScroll();
    }
  });

  // ==================== 通用分镜 CRUD（筹备 & 分镜共用） ====================

  const handleAddShot = async () => {
    const nextIdx = projShots.length + 1;
    const letter = String.fromCharCode(64 + Math.min(nextIdx, 26));
    const code = `M-${letter}${nextIdx > 26 ? nextIdx : ""}`;

    const form = await openStudioForm({
      title: `新增分镜 · ${code}`,
      description: `将在企划「${activeProj.code}」末尾添加新分镜，可立即用于生成连续性母板与视频。`,
      submitText: `创建分镜 ${code}`,
      tone: "gold",
      fields: [
        {
          name: "title",
          label: "分镜标题",
          type: "text",
          required: true,
          value: `镜${nextIdx} (${code}) · 产品质感补镜特写`,
          placeholder: "例如：手握 WS-LIP-001 抽拉内管微距",
        },
        {
          name: "lip_state",
          label: "妆效 / 唇部状态",
          type: "text",
          value: sku?.hero_shade || "经典缎光正红（涂后）",
        },
        {
          name: "edit_duration",
          label: "剪辑建议时长（秒）",
          type: "number",
          required: true,
          min: 0.5,
          max: 30,
          step: 0.1,
          value: 3.0,
        },
        {
          name: "ru_subtitle",
          label: "俄语字幕（可选）",
          type: "text",
          value: "",
          placeholder: "例如：Тишина за секунду до выхода.",
        },
        {
          name: "include_product",
          label: `标记「含 ${activeProj.sku_id || "WS-LIP-001"} 产品出镜」（自动注入 3.93:1 物理规格）`,
          type: "checkbox",
          value: true,
        },
      ],
    });
    if (!form) return;

    const incProd = Boolean(form.include_product);
    const editDur = Number(form.edit_duration) > 0 ? Number(form.edit_duration) : 3.0;

    if (state.cloudMode) {
      try {
        await apiCall("/shots/upsert", "POST", {
          project_id: activeProj.id,
          code,
          sort_order: nextIdx,
          title: form.title,
          lip_state: form.lip_state || sku?.hero_shade || "经典缎光正红（涂后）",
          edit_duration: editDur,
          include_product: incProd ? 1 : 0,
          product_ref_url: incProd ? skuProductRefs[0]?.r2_url || "" : "",
          ru_subtitle: form.ru_subtitle || "",
        });
        state.graphState = null;
        await refreshWorkspace(activeProj.id);
        showToast(`已新增分镜 ${code}`, "success");
      } catch (err) {
        showToast(`新增分镜失败: ${err.message}`, "error");
      }
    } else {
      state.shots.push({
        id: `${activeProj.id}_${code}`,
        project_id: activeProj.id,
        code,
        sort_order: nextIdx,
        title: form.title,
        lip_state: form.lip_state || "经典缎光正红",
        edit_duration: editDur,
        include_product: incProd ? 1 : 0,
        ru_subtitle: form.ru_subtitle || "",
      });
      saveLocalDemoStore();
      rerenderPreservingScroll();
      showToast(`已新增分镜 ${code}`, "success");
    }
  };

  document.getElementById("addVideoShotBtn")?.addEventListener("click", handleAddShot);

  // 分镜排序
  document.querySelectorAll("[data-move-shot]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const shotId = btn.dataset.moveShot;
      const dir = Number(btn.dataset.dir);
      const ids = projShots.map((s) => s.id);
      const idx = ids.indexOf(shotId);
      const swapIdx = idx + dir;
      if (idx < 0 || swapIdx < 0 || swapIdx >= ids.length) return;
      [ids[idx], ids[swapIdx]] = [ids[swapIdx], ids[idx]];

      if (state.cloudMode) {
        await apiCall("/shots/reorder", "POST", { project_id: activeProj.id, ordered_shot_ids: ids });
        await refreshWorkspace(activeProj.id);
      } else {
        ids.forEach((id, i) => {
          const s = state.shots.find((x) => x.id === id);
          if (s) s.sort_order = i + 1;
        });
        saveLocalDemoStore();
        rerenderPreservingScroll();
      }
    });
  });

  // 编辑单镜
  document.querySelectorAll("[data-edit-shot]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const shot = projShots.find((s) => s.id === btn.dataset.editShot);
      if (!shot) return;

      const form = await openStudioForm({
        title: `编辑分镜设置 · ${shot.code}`,
        description: "修改分镜标题、俄语字幕、剪辑时长及产品出镜标记。",
        submitText: "保存设置",
        tone: "gold",
        fields: [
          { name: "title", label: "分镜标题", type: "text", required: true, value: shot.title || "" },
          { name: "ru_subtitle", label: "俄语字幕（导出 FCP 自动生成字幕层）", type: "text", value: shot.ru_subtitle || "" },
          { name: "edit_duration", label: "剪辑建议时长（秒）", type: "number", required: true, min: 0.5, max: 30, step: 0.1, value: Number(shot.edit_duration || 3.2) },
          { name: "include_product", label: `标记「含 ${activeProj.sku_id || "WS-LIP-001"} 产品出镜」`, type: "checkbox", value: Boolean(Number(shot.include_product || 0)) },
        ],
      });
      if (!form) return;

      const nextDur = Number(form.edit_duration) > 0 ? Number(form.edit_duration) : shot.edit_duration || 3.2;
      const incProd = Boolean(form.include_product);

      if (state.cloudMode) {
        try {
          await apiCall("/shots/upsert", "POST", {
            ...shot,
            title: form.title || shot.title,
            ru_subtitle: form.ru_subtitle || "",
            edit_duration: nextDur,
            include_product: incProd ? 1 : 0,
            product_ref_url: incProd ? shot.product_ref_url || skuProductRefs[0]?.r2_url || "" : "",
          });
          await refreshWorkspace(activeProj.id);
          showToast(`已更新分镜 ${shot.code} 设置`, "success");
        } catch (err) {
          showToast(`更新分镜失败: ${err.message}`, "error");
        }
      } else {
        shot.title = form.title || shot.title;
        shot.ru_subtitle = form.ru_subtitle || "";
        shot.edit_duration = nextDur;
        shot.include_product = incProd ? 1 : 0;
        saveLocalDemoStore();
        rerenderPreservingScroll();
        showToast(`已更新分镜 ${shot.code} 设置`, "success");
      }
    });
  });

  // 删除分镜
  document.querySelectorAll("[data-delete-shot]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const shotId = btn.dataset.deleteShot;
      const shot = projShots.find((s) => s.id === shotId);
      if (!shot) return;
      const varCount = projVars.filter((v) => v.shot_id === shot.id).length;

      const confirmed = await openStudioConfirm({
        title: `确认删除分镜 ${shot.code}`,
        message: `分镜标题：${shot.title}\n该分镜当前包含 ${varCount} 个母板版本，删除后将从当前企划移除且无法恢复。`,
        confirmText: "确认删除分镜",
        cancelText: "取消",
        tone: "crimson",
      });
      if (!confirmed) return;

      if (state.cloudMode) {
        try {
          await apiCall("/shots/delete", "POST", { shot_id: shot.id });
          state.graphState = null;
          await refreshWorkspace(activeProj.id);
          showToast(`已删除分镜 ${shot.code}`, "success");
        } catch (err) {
          showToast(`删除分镜失败: ${err.message}`, "error");
        }
      } else {
        state.shots = state.shots.filter((s) => s.id !== shot.id);
        state.variants = state.variants.filter((v) => v.shot_id !== shot.id);
        state.compareIds = state.compareIds.filter((id) => state.variants.some((v) => v.id === id));
        saveLocalDemoStore();
        rerenderPreservingScroll();
        showToast(`已删除分镜 ${shot.code}`, "success");
      }
    });
  });

  // ==================== v4.5 三轨路由与视线模式切换（Stage ① / ② 通用） ====================
  document.querySelectorAll("[data-set-shot-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const shotId = btn.dataset.shotId;
      const nextMode = btn.dataset.setShotMode;
      const shot = projShots.find((s) => s.id === shotId);
      if (!shot || !nextMode) return;
      if (getShotMode(shot) === nextMode) return;
      updateShotModeAndGaze(activeProj, shot, { shot_mode: nextMode });
    });
  });

  document.querySelectorAll("[data-toggle-shot-gaze]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const shotId = btn.dataset.toggleShotGaze;
      const shot = projShots.find((s) => s.id === shotId);
      if (!shot) return;
      const nextGaze = getShotGazeMode(shot) === "direct" ? "off_camera" : "direct";
      updateShotModeAndGaze(activeProj, shot, { gaze_mode: nextGaze });
    });
  });

  // ==================== Stage ② 分镜事件 ====================

  // B 轨实拍原片上传（点击选择 + 拖拽上传 + 手机扫码直传 + 场景选择 + 跳转 Aleph 融合台）
  document.querySelectorAll("[data-trigger-live-upload]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sid = btn.dataset.triggerLiveUpload;
      const inp = document.querySelector(`[data-live-file-input="${CSS.escape(sid)}"]`);
      inp?.click();
    });
  });

  document.querySelectorAll("[data-live-file-input]").forEach((inp) => {
    inp.addEventListener("change", (e) => {
      const sid = inp.dataset.liveFileInput;
      const shot = projShots.find((s) => s.id === sid);
      const file = e.target.files?.[0];
      if (shot && file) uploadDesktopLivePlate(activeProj, shot, file);
      inp.value = "";
    });
  });

  document.querySelectorAll("[data-live-dropzone]").forEach((zone) => {
    const sid = zone.dataset.liveDropzone;
    const shot = projShots.find((s) => s.id === sid);
    zone.addEventListener("click", () => {
      const inp = document.querySelector(`[data-live-file-input="${CSS.escape(sid)}"]`);
      inp?.click();
    });
    zone.addEventListener("dragover", (e) => {
      e.preventDefault();
      zone.classList.add("is-dragover");
    });
    zone.addEventListener("dragleave", () => zone.classList.remove("is-dragover"));
    zone.addEventListener("drop", (e) => {
      e.preventDefault();
      zone.classList.remove("is-dragover");
      const file = e.dataTransfer?.files?.[0];
      if (shot && file) uploadDesktopLivePlate(activeProj, shot, file);
    });
  });

  document.querySelectorAll("[data-open-mobile-qr]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const shot = projShots.find((s) => s.id === btn.dataset.openMobileQr);
      if (shot) openMobileQrUploadModal(activeProj, shot);
    });
  });

  document.querySelectorAll("[data-live-scene-select]").forEach((sel) => {
    sel.addEventListener("change", (e) => {
      const sid = sel.dataset.liveSceneSelect;
      if (sid) {
        shotSceneSelectionMap.set(sid, e.target.value || "");
        rerenderPreservingScroll();
      }
    });
  });

  document.querySelectorAll("[data-go-aleph-bench]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sid = btn.dataset.goAlephBench;
      state.videoStage = "shoot";
      state.shootSubView = "takes";
      syncVideoViewMode();
      state.syncUrlHash?.();
      renderVideoStudio();
      setTimeout(() => {
        const sec = document.querySelector(`[data-shot-takes-section="${CSS.escape(sid)}"]`);
        sec?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 60);
      showToast("已进入 ③ 片场 · Aleph 2.0 实拍融合工作台", "info");
    });
  });

  // C 轨步骤 ①：先拍戏（自然姿态 · 显式 include_product: false，屏蔽棚拍图）
  document.querySelectorAll("[data-track-c-step1]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const shot = projShots.find((s) => s.id === btn.dataset.trackCStep1);
      if (!shot) return;
      const modelCode = activeProj.model_id || "EU-03";
      const modelObj = (state.models || []).find((m) => m.code === modelCode);
      const isEu03 = modelCode === "EU-03";
      const chinGuard = isEu03
        ? " Smooth, gently rounded natural chin with NO chin cleft and NO chin dimple."
        : "";
      const gazeNote =
        getShotGazeMode(shot) === "direct"
          ? "Poised calm direct gaze toward camera."
          : "Candid off-camera gaze looking slightly aside or toward mirror reflection, zero stiff stare.";

      const defaultStep1Prompt = `9:16 luxury European arthouse cinema film still of ${modelCode}, ${shot.title}, natural relaxed hand posture holding a slender matte placeholder stick naturally, warm 3200K travertine lighting, subtle 35mm film grain. ${gazeNote}${chinGuard}`;

      const form = await openStudioForm({
        title: `C 轨步骤 ① · 先拍戏（无棚拍图）· ${shot.code}`,
        description: "本步骤将自动屏蔽商品棚拍图（include_product: false），让 AI 专注于真实人物神态、自然抓握手势与 3200K 电影光影；出图后再点击「🖌 涂抹换物」精准替换真实 SKU。",
        submitText: "✦ 生成自然姿态首帧 ($0.04)",
        tone: "gold",
        fields: [
          {
            name: "prompt",
            label: "自然姿态拍摄提示词（已自动注入视线规范与锁脸护栏）",
            type: "textarea",
            rows: 4,
            required: true,
            value: defaultStep1Prompt,
          },
        ],
      });
      if (!form || !form.prompt) return;

      if (!state.cloudMode) {
        const demoUrl = modelObj?.primary_r2_url || projVars[0]?.r2_url || "";
        const nextVer =
          state.variants
            .filter((v) => v.shot_id === shot.id)
            .reduce((m, v) => Math.max(m, Number(v.version || 0)), 0) + 1;
        state.variants.push({
          id: `var_c1_${Date.now().toString(36)}`,
          project_id: activeProj.id,
          shot_id: shot.id,
          shot_code: shot.code,
          version: nextVer,
          frame_role: "start",
          status: "candidate",
          qc_status: "ok",
          r2_url: demoUrl,
          prompt: form.prompt,
          tweak_note: "C 轨步骤 1 自然姿态（无棚拍图）",
          engine: "fal:flux-kontext",
          estimated_cost_usd: 0.04,
          created_by: state.user?.username || "chris",
          created_at: new Date().toISOString(),
        });
        saveLocalDemoStore();
        rerenderPreservingScroll();
        showToast(`演示模式：已生成 ${shot.code} 步骤 ① 自然姿态首帧，现在可点击「🖌 ② 涂抹换物」`, "success");
        return;
      }

      const bestStep1Ref = (() => {
        if (modelObj) {
          let angles = {};
          try { angles = JSON.parse(modelObj.angles_json || "{}"); } catch {}
          const entries = Object.entries(angles).filter(([, u]) => Boolean(u));
          const shotGaze = getShotGazeMode(shot);
          if (shotGaze === "off_camera") {
            const offCam = entries.find(([k, u]) => getModelAngleGazeTag(modelObj, k, u) === "off_camera");
            if (offCam?.[1]) return offCam[1];
          }
          if (modelObj.primary_r2_url) return modelObj.primary_r2_url;
          if (entries[0]?.[1]) return entries[0][1];
        }
        return activeProj.model_ref_url || "";
      })();

      try {
        const res = await apiCall("/generate", "POST", {
          provider_id: "fal:flux-kontext",
          project_id: activeProj.id,
          sku_id: activeProj.sku_id || "WS-LIP-001",
          shot_id: shot.id,
          model_code: modelCode,
          aspect_ratio: activeProj.aspect_ratio || "9:16",
          include_product: false,
          image_urls: bestStep1Ref ? [bestStep1Ref] : [],
          prompt: form.prompt,
        });
        showToast(`已提交 ${shot.code} C 轨步骤 ① 自然姿态首帧生成，成图后可局部涂抹换 SKU`, "success");
        if (res?.gaze_warning) showToast(`👁 视线提示：${res.gaze_warning}`, "info");
        if (res?.hybrid_step1_filtered) showToast("✦ 已自动过滤棚拍图，确保自然手部与神态", "info");
        await refreshWorkspace(activeProj.id);
      } catch (err) {
        showToast(`提交步骤 ① 生图失败：${err.message}`, "error");
      }
    });
  });

  // C 轨步骤 ②：打开 Canvas 蒙版涂抹换物弹窗
  document.querySelectorAll("[data-open-inpaint-shot]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const shot = projShots.find((s) => s.id === btn.dataset.openInpaintShot);
      const baseVar = projVars.find((v) => v.id === btn.dataset.baseVarId);
      if (!shot || !baseVar) return showToast("请先完成步骤 ① 生成自然姿态首帧", "error");
      openSkuInpaintModal({
        project: activeProj,
        shot,
        baseVariant: baseVar,
        skuAssets: skuProductRefs.filter((a) => a.asset_role !== "lineart"),
        onSubmitted: async () => {
          if (state.cloudMode) await refreshWorkspace(activeProj.id);
          else rerenderPreservingScroll();
        },
      });
    });
  });

  document.querySelectorAll("[data-vid-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.statusFilter = btn.dataset.vidFilter;
      rerenderPreservingScroll();
    });
  });

  document.getElementById("toggleBatchGenPanelBtn")?.addEventListener("click", () => {
    state.uiPrefs.batchGenOpen = !state.uiPrefs.batchGenOpen;
    rerenderPreservingScroll();
  });

  document.getElementById("batchVidMastersDetails")?.addEventListener("toggle", (e) => {
    state.uiPrefs.batchGenOpen = Boolean(e.currentTarget.open);
  });

  document.querySelectorAll(".batch-vid-prompt").forEach((el) => {
    el.addEventListener("input", (e) => {
      const shotId = el.dataset.shotId;
      if (!shotId) return;
      if (!state.batchDraftPrompts) state.batchDraftPrompts = {};
      state.batchDraftPrompts[shotId] = e.target.value;
    });
  });

  document.getElementById("toggleCompareBarBtn")?.addEventListener("click", () => {
    state.showComparePanel = !state.showComparePanel;
    rerenderPreservingScroll();
  });
  document.getElementById("hideCompareBarBtn")?.addEventListener("click", () => {
    state.showComparePanel = false;
    rerenderPreservingScroll();
  });
  document.getElementById("clearCompareSlotsBtn")?.addEventListener("click", () => {
    state.compareIds = [];
    rerenderPreservingScroll();
  });

  document.getElementById("composeVideoSheetBtn")?.addEventListener("click", () =>
    composeAndUploadSheet(activeProj, projShots, projVars)
  );

  // 去片场出片（跳转 Stage ③ 片场）
  document.querySelectorAll("[data-go-shoot-shot]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.videoStage = "shoot";
      syncVideoViewMode();
      state.syncUrlHash?.();
      renderVideoStudio();
      showToast("已进入 ③ 片场，可直接连线生视频或切至试演卡片对比", "info");
    });
  });

  // 基于首帧衍生尾帧（Flux Kontext）
  document.querySelectorAll("[data-derive-end-shot]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const shotId = btn.dataset.deriveEndShot;
      const sourceVarId = btn.dataset.sourceVar;
      const shot = projShots.find((s) => s.id === shotId);
      const startVar = projVars.find((v) => v.id === sourceVarId);
      if (!shot || !startVar) return showToast("请先为该分镜生成首帧", "error");

      const form = await openStudioForm({
        title: `基于首帧衍生尾帧 · ${shot.code}`,
        description: `调用 Flux Kontext 锁定 ${shot.code} 首帧（v${startVar.version}）的人物面部、妆发、服装与 3200K 光影，仅改变动作终点姿态（$0.04）。锁定尾帧后视频生成自动切换为 FLF 首尾帧衔接模式。`,
        submitText: "✦ 提交衍生尾帧 ($0.04)",
        tone: "gold",
        fields: [
          {
            name: "end_pose_instruction",
            label: "动作终点姿态描述（支持英文或简体中文）",
            type: "textarea",
            rows: 3,
            required: true,
            value:
              "She has completed the motion smoothly, lowers her hand out of frame, and holds a calm poised gaze into the mirror under warm 3200K sconce light.",
          },
        ],
      });
      if (!form || !form.end_pose_instruction) return;

      if (!state.cloudMode) {
        const existingEnds = state.variants.filter((v) => v.shot_id === shot.id && v.frame_role === "end");
        const nextVer = existingEnds.reduce((m, v) => Math.max(m, Number(v.version || 0)), 0) + 1;
        const shotIdx = Math.max(0, projShots.findIndex((s) => s.id === shot.id));
        const nextShot = projShots[shotIdx + 1];
        const nextVar = nextShot ? projVars.find((x) => x.shot_id === nextShot.id && x.r2_url) : null;
        state.variants.push({
          id: `var_end_${Date.now().toString(36)}`,
          project_id: activeProj.id,
          shot_id: shot.id,
          shot_code: shot.code,
          parent_variant_id: startVar.id,
          version: nextVer,
          frame_role: "end",
          status: "candidate",
          qc_status: "ok",
          r2_url: nextVar?.r2_url || startVar.r2_url,
          prompt: `END FRAME derived from ${shot.code} Start Frame: ${form.end_pose_instruction}`,
          tweak_note: `基于首帧衍生尾帧：${form.end_pose_instruction.slice(0, 36)}`,
          engine: "fal:flux-kontext",
          estimated_cost_usd: 0.04,
          created_by: state.user?.username || "chris",
          created_at: new Date().toISOString(),
        });
        state.graphState = null;
        saveLocalDemoStore();
        showToast(`演示模式：已衍生 ${shot.code} 尾帧 v${nextVer}，点击「锁尾帧」即可解锁 FLF！`, "success");
        rerenderPreservingScroll();
        return;
      }

      try {
        await apiCall("/shots/derive-end-frame", "POST", {
          shot_id: shot.id,
          source_variant_id: startVar.id,
          end_pose_instruction: form.end_pose_instruction,
          count: 1,
        });
        showToast(`已提交 ${shot.code} 尾帧衍生任务（Flux Kontext），成图后自动填入尾帧槽位`, "success");
        await refreshWorkspace(activeProj.id);
      } catch (err) {
        showToast(err.message || "衍生尾帧失败", "error");
      }
    });
  });

  // 一键 FLF 首尾帧视频
  document.querySelectorAll("[data-quick-shot-video]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const shotId = btn.dataset.quickShotVideo;
      const startVarId = btn.dataset.startVarId;
      const endUrl = btn.dataset.endUrl || "";
      const shot = projShots.find((s) => s.id === shotId);
      if (!shot || !startVarId) return;

      const form = await openStudioForm({
        title: `FLF 首尾帧衔接出片 · ${shot.code}`,
        description: `已自动带入本镜已锁定的首帧 + 尾帧（end_image_url），支持 Seedance 2.5 / Kling O3 Pro / Veo 3.1 FLF / Runway Gen-4.5。`,
        submitText: "🎬 立即提交 FLF 视频队列",
        tone: "gold",
        fields: [
          {
            name: "model",
            label: "FLF 首尾帧视频引擎",
            type: "select",
            value: "fal:seedance-2.5",
            options: [
              { value: "fal:seedance-2.5", label: "即梦 Seedance 2.5（音画旗舰 · 推荐）" },
              { value: "fal:kling-o3-pro", label: "可灵 Kling O3 Pro（@Element 锁脸锁品 + FLF）" },
              { value: "fal:veo3.1-flf", label: "Google Veo 3.1 FLF（首尾帧无缝衔接）" },
              { value: "runway:gen4.5", label: "Runway Gen-4.5（旗舰电影级 first+last）" },
              { value: "fal:seedance-2.5-fast", label: "即梦 Seedance 2.5 Fast（极速低价试拍）" },
              { value: "runway:gen4_turbo", label: "Runway Gen-4 Turbo（极速低价试拍）" },
            ],
          },
          {
            name: "duration",
            label: "时长（秒）",
            type: "select",
            value: "5",
            options: [
              { value: "5", label: "5 秒 (Seedance / Kling / Runway)" },
              { value: "6", label: "6 秒 (Veo 3.1 FLF)" },
              { value: "8", label: "8 秒 (Veo 3.1 FLF)" },
              { value: "10", label: "10 秒 (Seedance / Kling / Runway)" },
            ],
          },
          {
            name: "motion_prompt",
            label: "首帧 → 尾帧过渡运镜描述",
            type: "textarea",
            rows: 3,
            required: true,
            value:
              shot.default_motion_prompt ||
              "Smooth 50mm luxury editorial cinema transition from start pose to end pose under warm 3200K lighting.",
          },
        ],
      });
      if (!form) return;

      if (!state.cloudMode) {
        return showToast(`静态演示模式：已按 ${form.model} 自动装配首+尾双帧 (FLF)，接入云端即可直接出片`, "info");
      }

      try {
        await apiCall("/video", "POST", {
          variant_id: startVarId,
          model: form.model || "fal:seedance-2.5",
          duration: Number(form.duration) || 5,
          ratio: activeProj.aspect_ratio || "9:16",
          end_image_url: endUrl,
          motion_prompt: form.motion_prompt,
        });
        showToast(`已提交 ${shot.code} FLF 首尾帧视频任务 (${form.model})，成片自动归档 R2`, "success");
        await refreshWorkspace(activeProj.id);
      } catch (err) {
        showToast(err.message || "提交 FLF 视频失败", "error");
      }
    });
  });

  // 安全化改写重绘
  document.querySelectorAll("[data-safe-redraw]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const vid = btn.dataset.safeRedraw;
      if (!state.cloudMode) return showToast("云端模式下可执行安全化改写重绘", "info");
      try {
        await apiCall("/tweak", "POST", {
          variant_id: vid,
          instruction: "Luxury cosmetics editorial clean macro close-up portrait, refined natural studio lighting",
          count: 1,
          safe_rewrite: true,
        });
        showToast("已自动执行安全词清洗并重新提交 Flux Kontext 生成", "success");
        await refreshWorkspace(activeProj.id);
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });

  // 批量连续性分镜帧生成
  document.getElementById("submitBatchVidMastersBtn")?.addEventListener("click", async () => {
    if (!state.cloudMode) return showToast("请在云端模式下发起批量连续性母板生成", "error");
    const promptEls = Array.from(document.querySelectorAll(".batch-vid-prompt"));
    const shotsPayload = promptEls
      .map((el) => {
        const sid = el.dataset.shotId;
        const chk = document.querySelector(`.batch-inc-prod[data-shot-id="${sid}"]`);
        return {
          shot_id: sid,
          code: el.dataset.shotCode,
          title: el.dataset.shotTitle,
          lip_state: el.dataset.lip,
          include_product: Boolean(chk?.checked),
          product_ref_url: chk?.checked ? el.dataset.prodRef : "",
          prompt: el.value.trim(),
        };
      })
      .filter((s) => s.prompt);

    if (!shotsPayload.length) return showToast("请至少填写一个分镜提示词", "error");

    const perShot = Number(document.getElementById("batchVidPerShot")?.value || 1);
    const totalImages = shotsPayload.length * perShot;
    const estCost = shotsPayload.reduce(
      (sum, sh) => sum + estimateClientCostUsd(sh.include_product ? "fal:flux-kontext-multi" : "fal:flux-kontext", { count: perShot }),
      0
    );

    const confirmed = await openStudioConfirm({
      title: "确认批量生成连续性母板",
      message: `本次将生成 ${shotsPayload.length} 个分镜 × ${perShot} 张 = ${totalImages} 张连续性母板。\n预估消耗：${formatUsd(estCost)}`,
      confirmText: `确认生成 (${formatUsd(estCost)})`,
      cancelText: "取消",
      tone: "crimson",
    });
    if (!confirmed) return;

    const btn = document.getElementById("submitBatchVidMastersBtn");
    btn.disabled = true;
    btn.textContent = "正在提交云端树状队列...";
    try {
      const res = await apiCall("/projects/batch-generate", "POST", {
        project_id: activeProj.id,
        sku_id: activeProj.sku_id || "WS-LIP-001",
        model_code: document.getElementById("batchVidModelSelect")?.value || activeProj.model_id,
        anchor_mode: document.getElementById("batchVidAnchorMode")?.value || "chained",
        variants_per_shot: perShot,
        base_variant_id: document.getElementById("batchVidBaseVarSelect")?.value || "",
        shots: shotsPayload,
      });
      state.batchDraftPrompts = {};
      state.uiPrefs.batchGenOpen = false;
      showToast(`已提交 ${res.submitted_count} 个任务（另有 ${res.waiting_anchor_count} 个等待首镜自动接力）`, "success");
      await refreshWorkspace(activeProj.id);
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      if (btn && btn.isConnected) {
        btn.disabled = false;
        btn.textContent = "立即在云端批量生成分镜帧";
      }
    }
  });

  // ==================== Stage ③ 片场事件 ====================

  document.querySelectorAll("[data-shoot-sub]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextSub = btn.dataset.shootSub;
      if (!["graph", "takes"].includes(nextSub)) return;
      state.shootSubView = nextSub;
      if (nextSub === "graph") state.showActivityDrawer = false;
      syncVideoViewMode();
      state.syncUrlHash?.();
      renderVideoStudio();
    });
  });

  document.getElementById("batchShootoutChk")?.addEventListener("change", (e) => {
    document.getElementById("batchSecondVideoEngineSelect")?.classList.toggle("hidden", !e.target.checked);
  });

  // B 轨片场 Aleph 2.0 实拍融合台事件
  document.querySelectorAll("[data-aleph-scene-select]").forEach((sel) => {
    sel.addEventListener("change", (e) => {
      const sid = sel.dataset.alephSceneSelect;
      if (sid) {
        shotSceneSelectionMap.set(sid, e.target.value || "");
        rerenderPreservingScroll();
      }
    });
  });

  document.querySelectorAll("[data-aleph-submit-shot]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const sid = btn.dataset.alephSubmitShot;
      const mode = btn.dataset.alephMode || "batch_compare"; // batch_compare | subtle | scene_swap
      const shot = projShots.find((s) => s.id === sid);
      if (!shot || !shot.live_plate_r2_url) {
        return showToast("请先前往「② 分镜」上传或手机扫码上传本镜实拍原片", "error");
      }

      const sceneSel = document.querySelector(`[data-aleph-scene-select="${CSS.escape(sid)}"]`);
      const preserveChk = document.querySelector(`[data-aleph-preserve-fg="${CSS.escape(sid)}"]`);
      const cueInput = document.querySelector(`[data-aleph-cue-input="${CSS.escape(sid)}"]`);

      const styleRefUrl = sceneSel?.value || shotSceneSelectionMap.get(sid) || getProjectSceneList()[0]?.r2_url || "";
      const preserveFg = preserveChk ? Boolean(preserveChk.checked) : true;
      const customCue = (cueInput?.value || "").trim();
      const motionPrompt =
        customCue ||
        "Relight and blend live studio hand footage seamlessly into warm 3200K European travertine theater lighting, preserving real product geometry and natural finger motion with zero distortion.";
      const isBatchCompare = mode === "batch_compare";
      const relightStrength = mode === "scene_swap" ? "scene_swap" : "subtle";
      const estCost = estimateClientCostUsd("runway:aleph2", { duration: 5, count: isBatchCompare ? 2 : 1 });

      const ok = await openStudioConfirm({
        title: isBatchCompare
          ? `确认并发 Aleph 2.0 融合对比 · ${shot.code}`
          : `确认提交 Aleph 2.0 ${relightStrength === "scene_swap" ? "深度换景" : "轻度重打光"} · ${shot.code}`,
        message: `${
          isBatchCompare
            ? "将同时提交 2 路 Runway Aleph 2.0 融合任务：「轻度重打光 (Subtle)」与「深度换景 (Scene Swap)」，方便你并排对比真品保真度与换景深度。"
            : `将提交 Runway Aleph 2.0（${relightStrength === "scene_swap" ? "深度换景" : "轻度重打光"}）实拍融合任务。`
        }\n前景产品与手部保护：${preserveFg ? "开启（锁死前景形态）" : "关闭"}\n预估消耗：${formatUsd(estCost)}`,
        confirmText: `确认融合 (${formatUsd(estCost)})`,
        cancelText: "取消",
        tone: "crimson",
      });
      if (!ok) return;

      if (!state.cloudMode) {
        const modesToAdd = isBatchCompare ? ["subtle", "scene_swap"] : [relightStrength];
        modesToAdd.forEach((st) => {
          state.jobs.unshift({
            id: `job_aleph_${Date.now().toString(36)}_${st}`,
            project_id: activeProj.id,
            shot_id: shot.id,
            shot_code: shot.code,
            job_type: "video_v2v",
            engine: "runway:aleph2",
            status: "SUCCEEDED",
            take_role: "candidate",
            output_r2_url: shot.live_plate_r2_url,
            prompt: `${st === "scene_swap" ? "[深度换景] " : "[轻度重打光] "}${motionPrompt}`,
            params_json: JSON.stringify({
              relight_strength: st,
              preserve_foreground_product: preserveFg,
              style_ref_url: styleRefUrl,
            }),
            estimated_cost_usd: 0.75,
            created_by: state.user?.username || "chris",
            created_at: new Date().toISOString(),
          });
        });
        saveLocalDemoStore();
        rerenderPreservingScroll();
        showToast(
          `演示模式：已生成 ${shot.code} Aleph 2.0 ${isBatchCompare ? "「轻度重打光 + 深度换景」双版对比" : "融合结果"}`,
          "success"
        );
        return;
      }

      btn.disabled = true;
      try {
        await apiCall("/video", "POST", {
          project_id: activeProj.id,
          shot_id: shot.id,
          model: "runway:aleph2",
          duration: 5,
          ratio: activeProj.aspect_ratio || "9:16",
          source_video_url: shot.live_plate_r2_url,
          style_ref_url: styleRefUrl,
          preserve_foreground_product: preserveFg,
          relight_strength: relightStrength,
          batch_relight_compare: isBatchCompare,
          motion_prompt: motionPrompt,
        });
        showToast(
          `已提交 ${shot.code} Runway Aleph 2.0 ${isBatchCompare ? "并发双版融合（轻度重打光 + 深度换景）" : "实拍融合"}队列`,
          "success"
        );
        await refreshWorkspace(activeProj.id);
      } catch (err) {
        showToast(`提交 Aleph 2.0 融合失败：${err.message}`, "error");
        btn.disabled = false;
      }
    });
  });

  // 一键推已定稿分镜生视频 (自动识 FLF，跳过 B 轨实拍融合镜头)
  document.getElementById("pushAllLockedVideoBtn")?.addEventListener("click", async () => {
    const engineId = document.getElementById("batchVideoEngineSelect")?.value || "fal:seedance-2.5";
    const isShootout = Boolean(document.getElementById("batchShootoutChk")?.checked);
    const secondEngineId = document.getElementById("batchSecondVideoEngineSelect")?.value || "fal:kling-o3-pro";
    const skippedLiveB = projShots.filter((s) => getShotMode(s) === "live_relight");
    const lockedItems = projShots
      .filter((s) => getShotMode(s) !== "live_relight")
      .map((s) => {
        const sVars = projVars.filter((v) => v.shot_id === s.id);
        const slots = getShotFrameSlots(s, sVars);
        return { shot: s, variant: slots.lockedStart, endVariant: slots.lockedEnd, isFlf: slots.hasLockedFlfPair };
      })
      .filter((x) => x.variant);

    if (lockedItems.length === 0) {
      return showToast(
        skippedLiveB.length > 0
          ? "暂无 A/C 轨「已定稿首帧」的分镜；B 轨实拍镜头请在试演卡片的 Aleph 2.0 融合台单独发起融合"
          : "当前视频企划尚无「已定稿首帧」的分镜，请先在 ② 分镜锁定至少一个首帧",
        "error"
      );
    }

    const flfCount = lockedItems.filter((x) => x.isFlf).length;
    const i2vCount = lockedItems.length - flfCount;
    const resolveShotEngine = (item) => {
      if (item.isFlf && !FLF_RECOMMENDED_ENGINES.includes(engineId)) {
        return "fal:veo3.1-flf";
      }
      return engineId;
    };

    const totalEst = lockedItems.reduce((sum, item) => {
      const m1 = resolveShotEngine(item);
      const list = isShootout && secondEngineId !== m1 ? [m1, secondEngineId] : [m1];
      return sum + list.reduce((acc, pid) => acc + estimateClientCostUsd(pid, { duration: 5, count: 1 }), 0);
    }, 0);

    const flfNote =
      flfCount > 0
        ? `\n✦ 自动识别到 ${flfCount} 个分镜已锁定首+尾双帧：将自动携带 end_image_url 走 FLF 首尾帧衔接${i2vCount > 0 ? `；其余 ${i2vCount} 镜走单帧 I2V` : ""}。`
        : "";
    const skipBNote =
      skippedLiveB.length > 0
        ? `\n🎥 已自动跳过 ${skippedLiveB.length} 个 B 轨实拍镜头（${skippedLiveB.map((s) => s.code).join("、")}），B 轨请使用 Aleph 2.0 专属融合台。`
        : "";

    const confirmed = await openStudioConfirm({
      title: "确认批量生成 A/C 轨视频片段",
      message: `本次将为 ${lockedItems.length} 个已定稿 A/C 轨分镜提交视频生成（基准引擎：${engineId}${isShootout ? ` + ${secondEngineId}` : ""}）。${flfNote}${skipBNote}\n本次预估消耗：${formatUsd(totalEst)}`,
      confirmText: `确认提交 (${formatUsd(totalEst)})`,
      cancelText: "取消",
      tone: "crimson",
    });
    if (!confirmed) return;

    if (!state.cloudMode) {
      return showToast(
        `静态演示模式：已识别 ${flfCount} 个 FLF 首尾帧分镜 + ${i2vCount} 个单帧 I2V 分镜，接入云端即可真实出片`,
        "info"
      );
    }

    try {
      for (const item of lockedItems) {
        const shotEngine = resolveShotEngine(item);
        const shotProviders =
          isShootout && secondEngineId !== shotEngine ? [shotEngine, secondEngineId] : undefined;
        await apiCall("/video", "POST", {
          variant_id: item.variant.id,
          model: shotEngine,
          shootout_providers: shotProviders,
          duration: shotEngine === "fal:veo3.1-flf" ? 6 : 5,
          ratio: activeProj.aspect_ratio || "9:16",
          end_image_url: item.endVariant?.r2_url || "",
          motion_prompt: item.shot.default_motion_prompt || "Subtle European cinema camera movement, warm 3200K lighting",
        });
      }
      showToast(
        `已批量提交 ${lockedItems.length} 镜视频队列${flfCount > 0 ? `（含 ${flfCount} 镜 FLF 首尾帧衔接）` : ""}，完成后自动归档 R2`,
        "success"
      );
      await refreshWorkspace(activeProj.id);
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  // 试演卡片：三态角色（主选 / 试演 / 候选）
  document.querySelectorAll("[data-set-take-role]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const role = btn.dataset.setTakeRole;
      const jobId = btn.dataset.jobId;
      const targetJob = state.jobs.find((x) => x.id === jobId);
      const payload = { job_id: jobId, take_role: role };

      if (role === "primary" && targetJob?.qc_status === "black_frame") {
        const form = await openStudioForm({
          title: "强制选用黑帧嫌疑视频片段",
          description: "该素材被质检哨兵判定为黑帧嫌疑。如已人工确认画面正常，请填写原因后设为主选片段。",
          submitText: "确认设为主选片段",
          tone: "crimson",
          fields: [
            { name: "reason", label: "强制选用原因", type: "textarea", rows: 2, required: true },
          ],
        });
        if (!form || !form.reason) return;
        payload.force_override = true;
        payload.override_reason = form.reason;
      }

      if (state.cloudMode) {
        try {
          await apiCall("/jobs/take-role", "POST", payload);
          await refreshWorkspace(activeProj.id);
          showToast(`已将该视频设为「${takeRoleMeta(role).label}」`, "success");
        } catch (err) {
          showToast(err.message, "error");
        }
      } else {
        if (targetJob) {
          if (role === "primary") {
            state.jobs.forEach((j) => {
              if (j.shot_id === targetJob.shot_id && j.take_role === "primary") j.take_role = "candidate";
            });
          }
          targetJob.take_role = role;
        }
        saveLocalDemoStore();
        rerenderPreservingScroll();
        showToast(`已将该视频设为「${takeRoleMeta(role).label}」`, "success");
      }
    });
  });

  // 试演卡片：↑ 升档终版（草稿 runway:gen4_turbo / fal:seedance-2.5-fast -> 旗舰终版）
  document.querySelectorAll("[data-upgrade-hero-job]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const jobId = btn.dataset.upgradeHeroJob;
      const draftJob = projJobs.find((j) => j.id === jobId) || state.jobs.find((j) => j.id === jobId);
      if (!draftJob) return;

      const defaultTarget =
        draftJob.engine === "fal:seedance-2.5-fast" ? "fal:seedance-2.5" : "runway:gen4.5";

      const form = await openStudioForm({
        title: `↑ 升档终版 · ${draftJob.shot_code || "镜头"}`,
        description: `将当前试拍草稿（${draftJob.engine}）沿用原首尾帧、运镜词与随机种子，一键升级至旗舰电影终版引擎。`,
        submitText: "↑ 确认提交旗舰终版渲染",
        tone: "gold",
        fields: [
          {
            name: "target_model",
            label: "选择旗舰终版引擎",
            type: "select",
            value: defaultTarget,
            options: [
              { value: "runway:gen4.5", label: "Runway Gen-4.5（旗舰电影级 · $0.12/s）" },
              { value: "fal:seedance-2.5", label: "即梦 Seedance 2.5（音画旗舰 · $0.12/s）" },
              { value: "fal:kling-o3-pro", label: "可灵 Kling O3 Pro（@Element 锁脸锁品 · $0.14/s）" },
            ],
          },
        ],
      });
      if (!form || !form.target_model) return;

      if (state.cloudMode) {
        try {
          await apiCall("/jobs/upgrade-hero", "POST", {
            job_id: draftJob.id,
            target_model: form.target_model,
          });
          showToast(`已提交 ${draftJob.shot_code || ""} 升档终版任务 (${form.target_model})，完成后自动入库`, "success");
          await refreshWorkspace(activeProj.id);
        } catch (err) {
          showToast(`升档终版失败: ${err.message}`, "error");
        }
      } else {
        const heroJob = {
          ...draftJob,
          id: `job_hero_${Date.now().toString(36)}`,
          engine: form.target_model,
          take_role: "primary",
          estimated_cost_usd: estimateClientCostUsd(form.target_model, { duration: 5, count: 1 }),
          created_at: new Date().toISOString(),
        };
        state.jobs.unshift(heroJob);
        appendLocalActivity({
          projectId: activeProj.id,
          actor: state.user?.username || "chris",
          actionType: "video_upgrade",
          targetType: "job",
          targetId: heroJob.id,
          summary: `将 ${draftJob.shot_code} 草稿 (${draftJob.engine}) 一键升档为终版 (${form.target_model})`,
          detail: { model: form.target_model, estimated_cost_usd: heroJob.estimated_cost_usd },
        });
        saveLocalDemoStore();
        showToast(`演示模式：已生成 ${draftJob.shot_code} 旗舰终版 (${form.target_model}) 并设为主选！`, "success");
        rerenderPreservingScroll();
      }
    });
  });

  // 懒加载播放覆盖层
  document.querySelectorAll("[data-lazy-play-video]").forEach((overlayBtn) => {
    overlayBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const vidId = overlayBtn.dataset.lazyPlayVideo;
      const v = document.getElementById(vidId);
      if (!v) return;
      if (!v.getAttribute("src") && v.dataset.src) {
        v.src = v.dataset.src;
        v.load();
      }
      overlayBtn.classList.add("is-hidden");
      v.play().catch(() => {});
    });
  });

  // 并排静音循环盲测
  document.querySelectorAll("[data-shootout-sync-play]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const grid = document.querySelector(`[data-shot-takes-grid="${btn.dataset.shootoutSyncPlay}"]`);
      if (!grid) return;
      grid.querySelectorAll("[data-lazy-play-video]").forEach((ov) => ov.classList.add("is-hidden"));
      const videos = Array.from(grid.querySelectorAll("video"));
      videos.forEach((v) => {
        if (!v.getAttribute("src") && v.dataset.src) {
          v.src = v.dataset.src;
          v.load();
        }
        v.muted = true;
        v.loop = true;
        const startPlay = () => {
          try {
            v.currentTime = 0.45;
          } catch {}
          v.play().catch(() => {});
        };
        if (v.readyState >= 1) startPlay();
        else v.addEventListener("loadedmetadata", startPlay, { once: true });
      });
      showToast(`已启动 ${videos.length} 路视频并排静音循环盲测`, "info");
    });
  });

  // 截帧回流母板
  document.querySelectorAll("[data-extract-frame-job]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const jobId = btn.dataset.extractFrameJob;
      const shotId = btn.dataset.shotId;
      const videoEl = document.getElementById(`takeVid_${jobId}`);
      if (!videoEl || !videoEl.videoWidth) {
        return showToast("请先点击播放视频加载出画面后再截取当前帧", "error");
      }
      try {
        const canvas = document.createElement("canvas");
        canvas.width = videoEl.videoWidth;
        canvas.height = videoEl.videoHeight;
        canvas.getContext("2d").drawImage(videoEl, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL("image/png");
        const ts = Number(videoEl.currentTime || 0).toFixed(2);

        if (!state.cloudMode) {
          return showToast(`已在本地抓取 ${ts}s 帧画面（云端模式下将直存 R2 并入节点画布）`, "info");
        }
        btn.disabled = true;
        btn.textContent = "截帧上传中…";
        const res = await apiCall("/variants/from-frame", "POST", {
          project_id: activeProj.id,
          shot_id: shotId,
          source_job_id: jobId,
          sku_id: activeProj.sku_id || "WS-LIP-001",
          data_url: dataUrl,
          timestamp_sec: Number(ts),
          note: `从视频片段 (${ts}s) 截取的无损母板帧`,
        });
        state.graphState = null;
        showToast(`已截取 ${ts}s 无损帧成为 v${res.version} 新母板并归档 R2！`, "success");
        await refreshWorkspace(activeProj.id);
      } catch (err) {
        showToast(`截帧失败: ${err.message}`, "error");
      } finally {
        btn.disabled = false;
        btn.textContent = "📸 截帧";
      }
    });
  });

  // 试演卡片 5 帧视觉 QA & Smart Trim 展开控制
  document.querySelectorAll("[data-toggle-take-qa]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const jid = btn.dataset.toggleTakeQa;
      const panel = document.querySelector(`[data-take-qa-panel="${CSS.escape(jid)}"]`);
      if (!panel) return;
      const opening = panel.classList.contains("hidden");
      panel.classList.toggle("hidden", !opening);
      if (opening && !panel.dataset.qaMounted) {
        panel.dataset.qaMounted = "1";
        const jobObj = projJobs.find((j) => j.id === jid) || state.jobs.find((j) => j.id === jid);
        const qaRoot = panel.querySelector("[data-qa-trim-root]");
        const vidEl = document.getElementById(btn.dataset.qaVideoId || `takeVid_${jid}`);
        if (jobObj && qaRoot) {
          mountVideoQaAndTrim(qaRoot, {
            job: jobObj,
            videoEl: vidEl,
            autoExtract: true,
            onSaved: ({ trimIn, trimOut }) => {
              btn.textContent = `🎞 5帧QA与裁切 (${trimIn.toFixed(1)}-${trimOut.toFixed(1)}s)`;
            },
          });
        }
      }
    });
  });

  // ==================== Stage ④ 精剪交付事件 ====================

  // 3200K + 胶片颗粒统一预览开关
  document.getElementById("toggleLutPreviewBtn")?.addEventListener("click", () => {
    state.lutPreviewEnabled = !state.lutPreviewEnabled;
    const frame = document.getElementById("finishLutFrame");
    if (frame) {
      frame.classList.toggle("ws-lut-3200k", state.lutPreviewEnabled);
      frame.classList.toggle("is-lut-on", state.lutPreviewEnabled);
      const badge = frame.querySelector(".ws-lut-badge");
      if (badge) {
        badge.textContent = state.lutPreviewEnabled ? "WANGSHU 3200K + 35mm GRAIN · ON" : "REC.709 原色";
      }
    }
    const btn = document.getElementById("toggleLutPreviewBtn");
    if (btn) {
      btn.textContent = state.lutPreviewEnabled ? "✦ 3200K + 胶片颗粒统一预览：开" : "3200K + 胶片颗粒统一预览：关";
      btn.className = `ws-btn ws-btn-sm ${state.lutPreviewEnabled ? "ws-btn-gold" : "ws-btn-surface"}`;
    }
  });

  // 一键统一 4K 超分 (SeedVR2) -> POST /api/jobs/upscale
  document.getElementById("batchUpscale4kBtn")?.addEventListener("click", async () => {
    const targetJobs = roughCutSequence.map((x) => x.job).filter(Boolean);
    if (targetJobs.length === 0) return showToast("当前暂无可超分的主选视频片段", "error");

    const estCost = estimateClientCostUsd("fal:seedvr2-upscaler", { count: targetJobs.length });
    const confirmed = await openStudioConfirm({
      title: "一键统一 4K 超分 (SeedVR2)",
      message: `本次将为全片 ${targetJobs.length} 段入轨主选视频批量提交 SeedVR2 2160p 超分母带队列。\n预估消耗：${formatUsd(estCost)}。完成后将在 FCP 导出弹窗解锁「4K 超分母带 + curl 极速同步脚本」。`,
      confirmText: `确认提交 4K 超分 (${formatUsd(estCost)})`,
      cancelText: "取消",
      tone: "gold",
    });
    if (!confirmed) return;

    if (state.cloudMode) {
      try {
        await apiCall("/jobs/upscale", "POST", {
          job_ids: targetJobs.map((j) => j.id),
          target_resolution: "2160p",
        });
        showToast(`已提交 ${targetJobs.length} 段视频至 SeedVR2 4K 超分队列`, "success");
        await refreshWorkspace(activeProj.id);
      } catch (err) {
        showToast(`提交 4K 超分失败: ${err.message}`, "error");
      }
    } else {
      targetJobs.forEach((j) => {
        j.upscaled_r2_url = j.output_r2_url;
      });
      appendLocalActivity({
        projectId: activeProj.id,
        actor: state.user?.username || "chris",
        actionType: "video_upscale",
        targetType: "project",
        targetId: activeProj.id,
        summary: `已完成 ${targetJobs.length} 段主选视频 SeedVR2 2160p 4K 超分母带（演示模式）`,
      });
      saveLocalDemoStore();
      showToast(`演示模式：已为 ${targetJobs.length} 段主选视频标记 4K 超分就绪，点击「导出 FCPXML」即可体验 4K 同步脚本！`, "success");
      rerenderPreservingScroll();
    }
  });

  // Track 1 行内 Smart Trim 展开/关闭与挂载
  document.querySelectorAll("[data-finish-toggle-trim]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const jid = btn.dataset.finishToggleTrim;
      finishExpandedTrimJobId = finishExpandedTrimJobId === jid ? "" : jid;
      rerenderPreservingScroll();
    });
  });
  document.getElementById("closeFinishTrimBtn")?.addEventListener("click", () => {
    finishExpandedTrimJobId = "";
    rerenderPreservingScroll();
  });
  const finishTrimHost = document.getElementById("finishInlineTrimHost");
  if (finishTrimHost) {
    const jid = finishTrimHost.dataset.trimJobId;
    const jobObj = projJobs.find((j) => j.id === jid) || state.jobs.find((j) => j.id === jid);
    const qaRoot = finishTrimHost.querySelector("[data-qa-trim-root]");
    const vidEl = document.getElementById("roughCutVideoEl");
    if (jobObj && qaRoot) {
      mountVideoQaAndTrim(qaRoot, {
        job: jobObj,
        videoEl: vidEl,
        autoExtract: true,
        onSaved: () => rerenderPreservingScroll(),
      });
    }
  }

  // Track 2 L-Cut 偏移保存 -> POST /api/jobs/audio-offset（首镜强制 >= 0，后续镜允许负 L-Cut）
  document.querySelectorAll("[data-save-audio-offset]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const jobId = btn.dataset.saveAudioOffset;
      const isFirstShot = btn.dataset.isFirstShot === "1";
      const inp = document.querySelector(`[data-audio-offset-input="${CSS.escape(jobId)}"]`);
      let offsetVal = Number(inp?.value ?? 0);
      if (!Number.isFinite(offsetVal)) offsetVal = 0;

      if (isFirstShot && offsetVal < 0) {
        offsetVal = 0;
        if (inp) inp.value = "0";
        showToast("第 1 镜不支持负值 L-Cut（不能早于时间轴 0.0s），已自动归零", "error");
        return;
      }

      if (state.cloudMode) {
        try {
          await apiCall("/jobs/audio-offset", "POST", {
            job_id: jobId,
            audio_offset_sec: offsetVal,
          });
          showToast(`已保存 L-Cut 偏移 (${offsetVal >= 0 ? `+${offsetVal}` : offsetVal}s)`, "success");
          await refreshWorkspace(activeProj.id);
        } catch (err) {
          showToast(`保存 L-Cut 偏移失败: ${err.message}`, "error");
        }
      } else {
        const jobObj = state.jobs.find((j) => j.id === jobId);
        if (jobObj) jobObj.audio_offset_sec = offsetVal;
        saveLocalDemoStore();
        showToast(`已保存 L-Cut 偏移 (${offsetVal >= 0 ? `+${offsetVal}` : offsetVal}s)`, "success");
        rerenderPreservingScroll();
      }
    });
  });

  // Track 2 叠加试听切换
  document.querySelectorAll("[data-select-preview-audio]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const jid = btn.dataset.selectPreviewAudio;
      state.selectedAudioJobId = state.selectedAudioJobId === jid ? "" : jid;
      rerenderPreservingScroll();
    });
  });

  // Track 2 ElevenLabs 俄语旁白 / Foley 快捷生成
  document.getElementById("submitQuickAudioBtn")?.addEventListener("click", async () => {
    const providerId = document.getElementById("quickAudioEngineSelect")?.value || "elevenlabs:tts";
    const text = document.getElementById("quickAudioPromptInput")?.value.trim();
    if (!text) return showToast("请输入俄语台词或音效英文描述", "error");
    if (!state.cloudMode) {
      state.jobs.push({
        id: `job_aud_demo_${Date.now().toString(36)}`,
        project_id: activeProj.id,
        shot_id: projShots[1]?.id || projShots[0]?.id || "",
        shot_code: projShots[1]?.code || projShots[0]?.code || "M-C",
        job_type: "audio_gen",
        engine: providerId,
        prompt: text,
        status: "SUCCEEDED",
        output_r2_url: "",
        audio_offset_sec: -0.3,
        estimated_cost_usd: 0.05,
        created_by: state.user?.username || "chris",
        created_at: new Date().toISOString(),
      });
      saveLocalDemoStore();
      showToast("演示模式：已添加至 Track 2 音频轨并默认开启 -0.3s L-Cut", "success");
      rerenderPreservingScroll();
      return;
    }
    try {
      await apiCall("/generate", "POST", {
        provider_id: providerId,
        sku_id: activeProj.sku_id || "WS-LIP-001",
        project_id: activeProj.id,
        prompt: text,
      });
      showToast("音频已生成归档 R2，已加入 Track 2 音轨并自动进入 FCP", "success");
      await refreshWorkspace(activeProj.id);
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  // Track 3：一键生成 3200K 剧院环境底噪 (ElevenLabs SFX)
  document.getElementById("genRoomToneBtn")?.addEventListener("click", async () => {
    const roomTonePrompt =
      "Subtle luxury European theater powder vestibule ambient room tone, warm quiet architectural silence, distant muffled velvet acoustic presence, seamless 10 seconds";
    if (!state.cloudMode) {
      activeProj.room_tone_r2_url = "demo://wangshu_3200k_theater_room_tone.mp3";
      saveLocalDemoStore();
      showToast("演示模式：已生成并绑定 3200K 剧院环境底噪 (22% 铺底)", "success");
      rerenderPreservingScroll();
      return;
    }
    try {
      const genRes = await apiCall("/generate", "POST", {
        provider_id: "elevenlabs:sfx",
        sku_id: activeProj.sku_id || "WS-LIP-001",
        project_id: activeProj.id,
        prompt: roomTonePrompt,
      });
      const r2Url = genRes.output_r2_url || genRes.job?.output_r2_url || "";
      if (r2Url) {
        await apiCall(`/projects/${encodeURIComponent(activeProj.id)}/elements`, "POST", {
          elements_json: activeProj.elements_json || JSON.stringify(getProjectElementsState(activeProj)),
          room_tone_r2_url: r2Url,
          lut_preset: activeProj.lut_preset || "wangshu_3200k",
        });
        activeProj.room_tone_r2_url = r2Url;
      }
      showToast("已生成 3200K 剧院环境底噪并绑定至 Track 3（连播自动 22% 铺底）", "success");
      await refreshWorkspace(activeProj.id);
    } catch (err) {
      showToast(`生成环境底噪失败: ${err.message}`, "error");
    }
  });

  // Track 3：从已有 SFX 绑定底噪 -> POST /api/projects/:id/elements
  document.getElementById("bindRoomToneBtn")?.addEventListener("click", async () => {
    const selUrl = document.getElementById("bindRoomToneSelect")?.value || "";
    if (!selUrl) return showToast("请先在下拉框中选择一条已归档的 SFX 音效", "error");
    if (state.cloudMode) {
      try {
        await apiCall(`/projects/${encodeURIComponent(activeProj.id)}/elements`, "POST", {
          elements_json: activeProj.elements_json || JSON.stringify(getProjectElementsState(activeProj)),
          room_tone_r2_url: selUrl,
          lut_preset: activeProj.lut_preset || "wangshu_3200k",
        });
        activeProj.room_tone_r2_url = selUrl;
        showToast("已绑定 Track 3 环境底噪（连播自动 22% 铺底）", "success");
        await refreshWorkspace(activeProj.id);
      } catch (err) {
        showToast(`绑定底噪失败: ${err.message}`, "error");
      }
    } else {
      activeProj.room_tone_r2_url = selUrl;
      saveLocalDemoStore();
      showToast("已绑定 Track 3 环境底噪", "success");
      rerenderPreservingScroll();
    }
  });

  // 精剪交付连播器（含 Smart Trim + 旁白叠加 + Room Tone 0.22 音量铺底）
  if (state.videoStage === "finish") {
    bindRoughCutPlayer(activeProj, projJobs, roughCutSequence);
  }
}

function bindRoughCutPlayer(activeProj, projJobs, sequence) {
  const vidEl = document.getElementById("roughCutVideoEl");
  const audEl = document.getElementById("roughCutAudioEl");
  const roomToneEl = document.getElementById("roughCutRoomToneEl");
  const statusEl = document.getElementById("roughCutNowPlaying");
  if (!vidEl || !sequence.length) return;

  let currentIdx = 0;
  let playingAll = false;

  const getClipBounds = (item) => {
    const b = getJobTrimBounds(item?.job || {});
    if (b.hasCustomTrim) {
      return { startSec: b.trimIn, endSec: b.trimOut, custom: true };
    }
    const editDur = Number(item?.shot?.edit_duration || 3.2);
    return { startSec: 0.45, endSec: Math.min(b.duration, 0.45 + editDur), custom: false };
  };

  const highlightSeg = (idx) => {
    document.querySelectorAll(".rough-cut-seg").forEach((el) => {
      el.classList.toggle("active", Number(el.dataset.roughIdx) === idx);
    });
  };

  const stopAuxAudio = () => {
    if (audEl) audEl.pause();
    if (roomToneEl) roomToneEl.pause();
  };

  const playSegment = (idx) => {
    if (idx >= sequence.length) {
      playingAll = false;
      stopAuxAudio();
      if (statusEl) statusEl.textContent = "✓ 全片串联精剪预览播放完毕";
      return;
    }
    currentIdx = idx;
    const item = sequence[idx];
    const bounds = getClipBounds(item);
    highlightSeg(idx);
    if (statusEl) {
      const srcTag = item.isPrimary ? "★ 主选片段" : "◎ 暂用候选";
      const rangeNote = bounds.custom
        ? `Smart Trim [${bounds.startSec.toFixed(1)}s → ${bounds.endSec.toFixed(1)}s]`
        : `自动跳过前 0.45s 解冻帧`;
      statusEl.textContent = `正在连播 [${idx + 1}/${sequence.length}] ${item.shot.code} · ${srcTag} (${item.job.engine}) · ${rangeNote}`;
    }
    const rawUrl = item.job.upscaled_r2_url || item.job.output_r2_url || "";
    vidEl.src = rawUrl.startsWith("blob:") ? rawUrl : toPlayableVideoUrl(rawUrl);
    vidEl.onloadedmetadata = () => {
      try {
        if (vidEl.duration > bounds.startSec + 0.1) vidEl.currentTime = bounds.startSec;
      } catch {}
      vidEl.play().catch(() => {});
    };
  };

  vidEl.ontimeupdate = () => {
    if (!playingAll) return;
    const item = sequence[currentIdx];
    const bounds = getClipBounds(item);
    if (vidEl.currentTime >= bounds.endSec) {
      playSegment(currentIdx + 1);
    }
  };

  vidEl.onended = () => {
    if (playingAll) playSegment(currentIdx + 1);
  };

  document.getElementById("playRoughCutBtn")?.addEventListener("click", () => {
    playingAll = true;
    // Track 2 旁白/SFX 叠加
    const selectedAud = projJobs.find((j) => j.id === state.selectedAudioJobId && j.output_r2_url);
    if (audEl && selectedAud?.output_r2_url) {
      audEl.src = toCanvasSafeUrl(selectedAud.output_r2_url);
      audEl.currentTime = 0;
      audEl.play().catch(() => {});
    }
    // Track 3 Room Tone 自动 22% 铺底
    const rtUrl = String(activeProj?.room_tone_r2_url || "").trim();
    if (roomToneEl && rtUrl && rtUrl.startsWith("http")) {
      roomToneEl.src = toCanvasSafeUrl(rtUrl);
      roomToneEl.volume = 0.22;
      roomToneEl.currentTime = 0;
      roomToneEl.play().catch(() => {});
    }
    playSegment(0);
  });

  document.getElementById("pauseRoughCutBtn")?.addEventListener("click", () => {
    playingAll = false;
    vidEl.pause();
    stopAuxAudio();
  });

  document.querySelectorAll(".rough-cut-seg").forEach((seg) => {
    seg.addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      playingAll = false;
      stopAuxAudio();
      playSegment(Number(seg.dataset.roughIdx));
    });
  });
}

async function composeAndUploadSheet(activeProj, projShots, projVars) {
  const picks = projShots
    .map((s) => {
      const vs = projVars.filter((v) => v.shot_id === s.id);
      const chosen = vs.find((v) => v.status === "locked") || [...vs].sort((a, b) => b.version - a.version)[0];
      return { shot: s, variant: chosen };
    })
    .filter((x) => x.variant);
  if (picks.length === 0) return showToast("暂无母板图像可供合成", "error");

  showToast("正在浏览器合成高清连续性审片总图并直传 R2...", "info");
  const cols = picks.length <= 4 ? 2 : 3;
  const rows = Math.ceil(picks.length / cols);
  const cw = 450,
    ch = 800,
    pad = 16,
    headerH = 58;
  const canvas = document.createElement("canvas");
  canvas.width = cw * cols + pad * (cols + 1);
  canvas.height = ch * rows + pad * (rows + 1) + headerH;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#151210";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#DEBA76";
  ctx.font = "bold 22px sans-serif";
  ctx.fillText(`[${activeProj.sku_id || "WS-LIP-001"}] ${activeProj.id} · 连续性视觉母板总图`, pad, 38);

  const loadImg = (u) =>
    new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = toCanvasSafeUrl(u);
    });

  try {
    for (let i = 0; i < picks.length; i++) {
      const { shot, variant } = picks[i];
      const col = i % cols,
        row = Math.floor(i / cols);
      const x = pad + col * (cw + pad);
      const y = headerH + pad + row * (ch + pad);
      const img = await loadImg(variant.r2_url);
      ctx.drawImage(img, x, y + 28, cw, ch - 28);
      ctx.fillStyle = "#F4EBDE";
      ctx.font = "bold 16px sans-serif";
      ctx.fillText(`${shot.code} v${variant.version} | ${shot.lip_state}`, x + 4, y + 20);
    }
    const dataUrl = canvas.toDataURL("image/jpeg", 0.9);
    if (state.cloudMode) {
      const res = await apiCall("/projects/upload-sheet", "POST", {
        project_id: activeProj.id,
        data_url: dataUrl,
        sync_notion: true,
      });
      showToast("审片总图已永久归档 R2 并同步 Notion DB 4", "success");
      window.open(res.sheet_r2_url, "_blank");
      await refreshWorkspace(activeProj.id);
    } else {
      showToast("离线模式下需连接云端以自动归档至 R2", "info");
    }
  } catch (err) {
    showToast(`总图合成失败: ${err.message}`, "error");
  }
}

let livePulseClearTimer = null;

/**
 * Live 实时导演监视器：每 5 秒静默增量轮询 /api/projects/:id/activity?since_seq=...
 */
function ensureLiveMonitorTimer(activeProj) {
  if (!activeProj) return;
  if (state.liveTimer) {
    clearInterval(state.liveTimer);
    state.liveTimer = null;
  }
  if (!state.liveMonitorEnabled || !state.cloudMode) return;

  const projectId = activeProj.id;
  state.liveTimer = setInterval(async () => {
    if (!state.cloudMode || !state.liveMonitorEnabled || state.activeTab !== "video" || state.liveSyncing) return;
    if (state.activeProjectId !== projectId && state.activeVideoProjectId !== projectId) return;

    if (
      state.graphState?.draggingNodeId ||
      state.graphState?.connectingFrom ||
      document.querySelector(".node-graph-stage.is-panning")
    ) {
      return;
    }

    state.liveSyncing = true;
    try {
      const seq = Number(state.liveLastSeq || 0);
      const data = await apiCall(`/projects/${encodeURIComponent(projectId)}/activity?since_seq=${seq}`, "GET");

      if (state.activeProjectId !== projectId && state.activeVideoProjectId !== projectId) return;

      state.liveLastSeq = Math.max(Number(state.liveLastSeq || 0), Number(data.latest_seq || 0));
      state.liveLastSyncedAt = data.server_time || state.liveLastSyncedAt;

      const projRef = state.projects.find((p) => p.id === projectId);
      const prevPaused = Number(projRef?.ai_paused || 0);
      const nextPaused = Number(data.ai_paused || 0);
      if (projRef) {
        projRef.ai_paused = nextPaused;
        if (data.graph_revision != null && Number.isFinite(Number(data.graph_revision))) {
          projRef.graph_revision = Number(data.graph_revision);
          state.graphRevision = Number(data.graph_revision);
        }
      }

      const incomingLogs = Array.isArray(data.logs) ? data.logs : [];
      if (incomingLogs.length > 0) {
        const seen = new Set();
        const merged = [];
        for (const item of [...incomingLogs, ...(state.activityLogs || [])]) {
          if (!item?.id || seen.has(item.id)) continue;
          seen.add(item.id);
          merged.push(item);
        }
        merged.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
        state.activityLogs = merged.slice(0, 80);
      }

      if (data.has_updates || prevPaused !== nextPaused) {
        if (Array.isArray(data.shots)) {
          state.shots = [...state.shots.filter((s) => s.project_id !== projectId), ...data.shots];
        }
        if (Array.isArray(data.variants)) {
          state.variants = [...state.variants.filter((v) => v.project_id !== projectId), ...data.variants];
        }
        if (Array.isArray(data.comments)) {
          state.comments = [...state.comments.filter((c) => c.project_id !== projectId), ...data.comments];
        }
        if (Array.isArray(data.jobs)) {
          state.jobs = [...data.jobs, ...state.jobs.filter((j) => j.project_id !== projectId)];
        }
        if (data.cost_summary) {
          state.costSummary = data.cost_summary;
        }

        const curProj = state.projects.find((p) => p.id === projectId) || activeProj;
        const changedIds = applyLiveGraphSnapshot(curProj, data.nodes, data.edges, data.graph_revision);
        if (changedIds.length > 0) {
          state.livePulseNodeIds = changedIds;
          if (livePulseClearTimer) clearTimeout(livePulseClearTimer);
          livePulseClearTimer = setTimeout(() => {
            state.livePulseNodeIds = [];
          }, 2400);
        }

        if (state.activeTab === "video") {
          const isEditingNow =
            isUserEditingOrModalOpen() ||
            Boolean(state.graphState?.draggingNodeId) ||
            Boolean(state.graphState?.connectingFrom);

          if (isEditingNow) {
            const latestLog = incomingLogs[0];
            const cleanSnippet = latestLog?.summary ? humanizeActivitySummary(latestLog.summary).slice(0, 44) : "";
            state.uiPrefs.pendingLiveUpdate = true;
            state.uiPrefs.pendingLiveSummary = cleanSnippet
              ? `远端有新进展（${cleanSnippet}）· 点击同步最新画面`
              : "远端有新进展 · 点击同步最新画面";
            mountLivePendingBannerInPlace();
          } else {
            state.uiPrefs.pendingLiveUpdate = false;
            state.uiPrefs.pendingLiveSummary = "";
            rerenderPreservingScroll();
          }
        }
      }
    } catch {
      // 静默容错
    } finally {
      state.liveSyncing = false;
    }
  }, 5000);
}

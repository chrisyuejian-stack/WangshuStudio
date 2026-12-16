/**
 * 望舒 WangShu Creative OS — 视频帧级 5-Frame QA 抽帧条 & 无损入点/出点裁切器 (Smart Trim)
 * 复用于：
 *   1. 视频广告工坊（video_studio.js）每条视频 Take 卡片展开区 + 粗剪连播区间读取
 *   2. 节点连线画布（video_node_graph.js）右侧 video_clip 与 live_footage 检视台
 */

import {
  state,
  escHtml,
  apiCall,
  showToast,
  toPlayableVideoUrl,
  saveLocalDemoStore,
} from "./state.js";

export const DEFAULT_QA_TIMESTAMPS = [0.5, 1.5, 2.5, 3.5, 4.5];

const qaFrameCache = new Map(); // playableUrl -> { duration, frames: [{ time, dataUrl }], failed?: boolean }
const qaInFlight = new Map();

function safeParseParams(raw) {
  if (!raw) return {};
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(raw) || {};
  } catch {
    return {};
  }
}

/**
 * 统一解析某条视频任务的有效总时长与无损裁切区间 [trimIn, trimOut]
 */
export function getJobTrimBounds(job = {}) {
  const params = safeParseParams(job.params_json);
  const fullDur = Math.max(
    0.5,
    Number(job.actual_duration_sec || job.duration || params.duration || 5.0)
  );
  const rawIn =
    job.trim_in_sec != null && job.trim_in_sec !== ""
      ? Number(job.trim_in_sec)
      : params.trim_in_sec != null && params.trim_in_sec !== ""
      ? Number(params.trim_in_sec)
      : 0;
  const trimIn = Number.isFinite(rawIn) ? Math.max(0, Math.min(fullDur - 0.1, rawIn)) : 0;

  const rawOut =
    job.trim_out_sec != null && job.trim_out_sec !== ""
      ? Number(job.trim_out_sec)
      : params.trim_out_sec != null && params.trim_out_sec !== ""
      ? Number(params.trim_out_sec)
      : null;
  const trimOut =
    rawOut != null && Number.isFinite(rawOut) && rawOut > trimIn
      ? Math.min(fullDur, rawOut)
      : fullDur;

  const hasCustomTrim =
    (job.trim_in_sec != null && Number(job.trim_in_sec) > 0) ||
    (job.trim_out_sec != null && Number(job.trim_out_sec) > 0) ||
    (params.trim_in_sec != null && Number(params.trim_in_sec) > 0) ||
    (params.trim_out_sec != null && Number(params.trim_out_sec) > 0);

  return {
    duration: +fullDur.toFixed(2),
    trimIn: +trimIn.toFixed(2),
    trimOut: +trimOut.toFixed(2),
    trimmedDur: +Math.max(0.1, trimOut - trimIn).toFixed(2),
    hasCustomTrim,
  };
}

/**
 * 利用浏览器隐藏 <video> + <canvas> 沿 HTTP Range 代理按 [0.5, 1.5, 2.5, 3.5, 4.5] 秒自动抽 5 帧
 */
export async function extractVideoQaFrames(rawUrl, timestamps = DEFAULT_QA_TIMESTAMPS, forceRefresh = false) {
  if (!rawUrl) return { duration: 5.0, frames: [], failed: true };
  const playableUrl = String(rawUrl).startsWith("blob:") ? rawUrl : toPlayableVideoUrl(rawUrl);
  if (!forceRefresh && qaFrameCache.has(playableUrl)) {
    return qaFrameCache.get(playableUrl);
  }
  if (!forceRefresh && qaInFlight.has(playableUrl)) {
    return qaInFlight.get(playableUrl);
  }

  const task = (async () => {
    const vid = document.createElement("video");
    vid.crossOrigin = "anonymous";
    vid.muted = true;
    vid.playsInline = true;
    vid.preload = "auto";

    const cleanup = () => {
      try {
        vid.pause();
        vid.removeAttribute("src");
        vid.load();
      } catch {}
    };

    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("视频元数据加载超时")), 12000);
        vid.onloadedmetadata = () => {
          clearTimeout(timer);
          resolve();
        };
        vid.onerror = () => {
          clearTimeout(timer);
          reject(new Error("视频流无法解码或跨域受限"));
        };
        vid.src = playableUrl;
      });

      const realDur = Number.isFinite(vid.duration) && vid.duration > 0.2 ? vid.duration : 5.0;
      const vw = vid.videoWidth || 360;
      const vh = vid.videoHeight || 640;
      const targetW = 144;
      const targetH = Math.max(80, Math.min(240, Math.round((targetW * vh) / Math.max(1, vw))));
      const canvas = document.createElement("canvas");
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext("2d");

      // 若视频总长小于 4.5s，按比例均匀分布 5 帧并保留精确时间戳
      const effectiveTimes = timestamps.map((t, idx) => {
        if (realDur >= 4.6) return +t.toFixed(2);
        const step = Math.max(0.1, (realDur - 0.16) / Math.max(1, timestamps.length - 1));
        return +Math.min(Math.max(0.05, realDur - 0.06), 0.08 + idx * step).toFixed(2);
      });

      const frames = [];
      for (const sec of effectiveTimes) {
        try {
          await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("seek timeout")), 5000);
            const onSeeked = () => {
              clearTimeout(timer);
              vid.removeEventListener("seeked", onSeeked);
              resolve();
            };
            vid.addEventListener("seeked", onSeeked, { once: true });
            vid.currentTime = Math.min(Math.max(0.02, sec), Math.max(0.05, realDur - 0.05));
          });
          ctx.drawImage(vid, 0, 0, targetW, targetH);
          const dataUrl = canvas.toDataURL("image/jpeg", 0.72);
          frames.push({ time: sec, dataUrl });
        } catch {
          frames.push({ time: sec, dataUrl: "" });
        }
      }

      const result = { duration: +realDur.toFixed(2), frames, failed: frames.every((f) => !f.dataUrl) };
      if (qaFrameCache.has(playableUrl)) {
        qaFrameCache.delete(playableUrl);
      } else if (qaFrameCache.size >= 40) {
        const oldestKey = qaFrameCache.keys().next().value;
        if (oldestKey !== undefined) qaFrameCache.delete(oldestKey);
      }
      qaFrameCache.set(playableUrl, result);
      return result;
    } catch {
      const fallback = {
        duration: 5.0,
        frames: timestamps.map((t) => ({ time: +t.toFixed(2), dataUrl: "" })),
        failed: true,
      };
      return fallback;
    } finally {
      cleanup();
      qaInFlight.delete(playableUrl);
    }
  })();

  qaInFlight.set(playableUrl, task);
  return task;
}

function isTimestampPinned(sec, pinnedTimestamps = []) {
  if (!Array.isArray(pinnedTimestamps) || pinnedTimestamps.length === 0) return false;
  const target = Number(sec);
  if (!Number.isFinite(target)) return false;
  return pinnedTimestamps.some((ts) => {
    const n = Number(ts);
    return Number.isFinite(n) && Math.abs(n - target) <= 0.15;
  });
}

/**
 * 渲染 5 帧视觉 QA 条 + 无损入点/出点 Smart Trim 控件 HTML
 */
export function renderVideoQaAndTrimHtml(
  job,
  {
    compact = false,
    targetVideoId = "",
    posterUrl = "",
    allowPinAleph = false,
    pinnedTimestamps = [],
    hideTrim = false,
  } = {}
) {
  if (!job) return "";
  const bounds = getJobTrimBounds(job);
  const rawUrl = job.output_r2_url || "";
  const playableUrl = rawUrl ? (rawUrl.startsWith("blob:") ? rawUrl : toPlayableVideoUrl(rawUrl)) : "";
  const cached = playableUrl ? qaFrameCache.get(playableUrl) : null;
  const displayDur = cached?.duration || bounds.duration;
  const safeOut = Math.min(displayDur, bounds.trimOut);
  const safeIn = Math.min(bounds.trimIn, Math.max(0, safeOut - 0.1));
  const netDur = Math.max(0.1, safeOut - safeIn);
  const pinnedList = Array.isArray(pinnedTimestamps) ? pinnedTimestamps : [];
  const frames =
    cached?.frames && cached.frames.length === 5
      ? cached.frames
      : DEFAULT_QA_TIMESTAMPS.map((t) => ({ time: t, dataUrl: "" }));

  return `
    <div class="ws-qa-trim-panel ${compact ? "is-compact" : ""}" data-qa-trim-root="${escHtml(job.id)}" data-qa-video-id="${escHtml(targetVideoId)}" data-qa-video-url="${escHtml(rawUrl)}" data-qa-allow-pin-aleph="${allowPinAleph ? "1" : "0"}" data-qa-pinned-ts="${escHtml(JSON.stringify(pinnedList))}">
      <div class="flex-row justify-between flex-wrap" style="gap:6px;">
        <span class="text-xxs text-gold" style="font-weight:600;">${
          allowPinAleph
            ? "🎞 5 帧视觉 QA 抽检条（点帧定位 / 钉入 Aleph 参考帧）"
            : "🎞 5 帧视觉 QA 抽检条（点帧定位）"
        }</span>
        <div class="flex-row" style="gap:4px;">
          ${
            !hideTrim
              ? `<span class="ws-badge mono" data-qa-range-badge style="font-size:10px;padding:1px 6px;">
                  ${safeIn.toFixed(1)}s → ${safeOut.toFixed(1)}s（${netDur.toFixed(1)}s）
                </span>`
              : `<span class="ws-badge ws-badge-gold mono" style="font-size:10px;padding:1px 6px;">已钉 ${pinnedList.length}/5</span>`
          }
          <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-qa-reextract style="padding:2px 6px;font-size:10.5px;" title="重新按 Range 拉取 5 帧缩略图">⟳ 抽帧</button>
        </div>
      </div>

      <div class="ws-qa-strip" data-qa-strip-grid>
        ${frames
          .map((fr, idx) => {
            const outOfTrim = !hideTrim && (fr.time < safeIn - 0.05 || fr.time > safeOut + 0.05);
            const isPinned = allowPinAleph && isTimestampPinned(fr.time, pinnedList);
            const frameBtnHtml = `
              <button type="button"
                      class="ws-qa-frame ${outOfTrim ? "is-trimmed-out" : ""} ${isPinned ? "is-pinned" : ""}"
                      data-qa-seek="${fr.time}"
                      data-qa-idx="${idx}"
                      style="${isPinned ? "border-color:var(--ws-gold);box-shadow:0 0 0 1.5px rgba(222,186,118,0.55);" : ""}"
                      title="点击跳转至 ${fr.time.toFixed(1)}s 检查画面崩坏 / 穿帮">
                ${
                  isPinned
                    ? `<span class="ws-qa-pin-badge" style="position:absolute;top:2px;right:2px;z-index:2;background:rgba(222,186,118,0.95);color:#151210;font-size:9px;font-weight:700;padding:1px 4px;border-radius:4px;line-height:1.2;">✓ 已钉</span>`
                    : ""
                }
                <div class="ws-qa-frame-thumb">
                  ${
                    fr.dataUrl
                      ? `<img src="${fr.dataUrl}" alt="${fr.time.toFixed(1)}s" />`
                      : posterUrl
                      ? `<img src="${escHtml(posterUrl)}" alt="${fr.time.toFixed(1)}s" style="opacity:0.45;" />`
                      : `<span class="ws-qa-loading">${cached?.failed ? "点播" : "…"}</span>`
                  }
                </div>
                <span class="ws-qa-time mono">${fr.time.toFixed(1)}s</span>
              </button>`;
            if (!allowPinAleph) return frameBtnHtml;
            return `
              <div class="ws-qa-slot" style="display:flex;flex-direction:column;gap:4px;min-width:0;">
                ${frameBtnHtml}
                <button type="button"
                        class="ws-btn ${isPinned ? "ws-btn-gold" : "ws-btn-surface"} ws-btn-sm ws-qa-pin-btn"
                        data-qa-pin-aleph="${fr.time}"
                        data-qa-pin-idx="${idx}"
                        title="${isPinned ? `已钉入 ${fr.time.toFixed(1)}s 参考帧` : `将 ${fr.time.toFixed(1)}s 钉入 Aleph 参考帧`}"
                        style="padding:2px 3px;font-size:9.5px;line-height:1.25;width:100%;justify-content:center;white-space:nowrap;${isPinned ? "font-weight:700;" : ""}">
                  ${isPinned ? "✓ 已钉" : "+ 钉入参考帧"}
                </button>
              </div>`;
          })
          .join("")}
      </div>

      ${
        hideTrim
          ? ""
          : `<div class="ws-trim-box stack-sm">
              <div class="flex-row justify-between flex-wrap" style="gap:4px;">
                <span class="text-xxs text-ivory" style="font-weight:600;">✂ Smart Trim 无损入点/出点裁切</span>
                <span class="text-xxs text-muted">直通粗剪连播 & FCPXML</span>
              </div>

              <div class="ws-trim-sliders">
                <label class="ws-trim-field">
                  <span class="text-xxs text-muted">入点 (s)</span>
                  <input type="range" class="ws-trim-range" data-trim-in-range min="0" max="${Math.max(0.5, displayDur - 0.2).toFixed(2)}" step="0.1" value="${safeIn.toFixed(1)}" />
                  <input type="number" class="ws-input mono ws-trim-num" data-trim-in-num min="0" max="${Math.max(0.5, displayDur - 0.1).toFixed(2)}" step="0.1" value="${safeIn.toFixed(1)}" />
                </label>
                <label class="ws-trim-field">
                  <span class="text-xxs text-muted">出点 (s)</span>
                  <input type="range" class="ws-trim-range" data-trim-out-range min="0.2" max="${displayDur.toFixed(2)}" step="0.1" value="${safeOut.toFixed(1)}" />
                  <input type="number" class="ws-input mono ws-trim-num" data-trim-out-num min="0.2" max="${displayDur.toFixed(2)}" step="0.1" value="${safeOut.toFixed(1)}" />
                </label>
              </div>

              <div class="flex-row flex-wrap" style="gap:4px;">
                <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-trim-preset="0,2.5" style="font-size:10.5px;padding:3px 7px;">只取前 2.5s</button>
                <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-trim-preset="0.45,${Math.min(displayDur, 3.65).toFixed(2)}" style="font-size:10.5px;padding:3px 7px;">跳 0.45s 解冻</button>
                <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-trim-preset="0,3.0" style="font-size:10.5px;padding:3px 7px;">前 3.0s</button>
                <button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-trim-preset="0,${displayDur.toFixed(2)}" style="font-size:10.5px;padding:3px 7px;">全长</button>
                <button type="button" class="ws-btn ws-btn-gold ws-btn-sm" data-trim-save style="margin-left:auto;font-size:11px;padding:3px 10px;">💾 保存裁切</button>
              </div>
            </div>`
      }
    </div>
  `;
}

/**
 * 绑定 5 帧 QA 抽帧条的自动抽帧、点击跳转播放、Aleph 参考帧钉入、以及 Smart Trim 滑块与持久化事件
 */
export function mountVideoQaAndTrim(
  rootEl,
  {
    job,
    videoEl = null,
    autoExtract = true,
    onSaved = null,
    onPinAlephFrame = null,
    pinnedTimestamps = null,
  } = {}
) {
  if (!rootEl || !job) return;
  const getVideoEl = () => {
    if (videoEl && videoEl.isConnected) return videoEl;
    const vidId = rootEl.dataset.qaVideoId;
    return vidId ? document.getElementById(vidId) : null;
  };

  const inRange = rootEl.querySelector("[data-trim-in-range]");
  const inNum = rootEl.querySelector("[data-trim-in-num]");
  const outRange = rootEl.querySelector("[data-trim-out-range]");
  const outNum = rootEl.querySelector("[data-trim-out-num]");
  const badge = rootEl.querySelector("[data-qa-range-badge]");
  const stripGrid = rootEl.querySelector("[data-qa-strip-grid]");
  const allowPinAleph = rootEl.dataset.qaAllowPinAleph === "1";
  const parsedPinned = Array.isArray(pinnedTimestamps)
    ? pinnedTimestamps
    : (() => {
        try {
          const arr = JSON.parse(rootEl.dataset.qaPinnedTs || "[]");
          return Array.isArray(arr) ? arr : [];
        } catch {
          return [];
        }
      })();

  const getMaxDur = () => Math.max(0.5, Number(outRange?.max || getJobTrimBounds(job).duration || 5.0));

  const syncTrimVisuals = (rawIn, rawOut) => {
    const maxD = getMaxDur();
    let vIn = Math.max(0, Math.min(maxD - 0.1, Number(rawIn || 0)));
    let vOut = Math.max(vIn + 0.1, Math.min(maxD, Number(rawOut || maxD)));
    vIn = +vIn.toFixed(2);
    vOut = +vOut.toFixed(2);

    if (inRange) inRange.value = String(vIn);
    if (inNum) inNum.value = vIn.toFixed(1);
    if (outRange) outRange.value = String(vOut);
    if (outNum) outNum.value = vOut.toFixed(1);
    if (badge) {
      badge.textContent = `${vIn.toFixed(1)}s → ${vOut.toFixed(1)}s（${Math.max(0.1, vOut - vIn).toFixed(1)}s）`;
    }
    if (inRange || outRange) {
      rootEl.querySelectorAll(".ws-qa-frame").forEach((btn) => {
        const t = Number(btn.dataset.qaSeek || 0);
        btn.classList.toggle("is-trimmed-out", t < vIn - 0.05 || t > vOut + 0.05);
      });
    }
    return { trimIn: vIn, trimOut: vOut };
  };

  const seekTargetVideo = (sec) => {
    const v = getVideoEl();
    if (!v) return;
    // 若视频仍是懒加载占位状态，先注入 src 并隐藏播放浮层
    if (!v.getAttribute("src") && v.dataset.src) {
      v.setAttribute("src", v.dataset.src);
      v.preload = "metadata";
      const overlay = v.parentElement?.querySelector(".ws-video-play-overlay");
      if (overlay) overlay.classList.add("is-hidden");
    }
    const doSeek = () => {
      try {
        v.currentTime = Math.min(Math.max(0, sec), Number.isFinite(v.duration) ? Math.max(0, v.duration - 0.05) : sec);
        v.pause();
      } catch {}
    };
    if (v.readyState >= 1) {
      doSeek();
    } else {
      v.addEventListener("loadedmetadata", doSeek, { once: true });
      v.load();
    }
  };

  const bindFrameClicks = () => {
    rootEl.querySelectorAll(".ws-qa-frame").forEach((btn) => {
      btn.onclick = () => {
        const sec = Number(btn.dataset.qaSeek || 0);
        rootEl.querySelectorAll(".ws-qa-frame.is-active").forEach((x) => x.classList.remove("is-active"));
        btn.classList.add("is-active");
        seekTargetVideo(sec);
      };
    });
    if (allowPinAleph) {
      rootEl.querySelectorAll("[data-qa-pin-aleph]").forEach((pinBtn) => {
        pinBtn.onclick = (e) => {
          e.stopPropagation();
          const sec = Number(pinBtn.dataset.qaPinAleph || 0);
          const idx = Number(pinBtn.dataset.qaPinIdx || 0);
          const frameBtn = rootEl.querySelector(`.ws-qa-frame[data-qa-idx="${idx}"]`);
          if (frameBtn) {
            rootEl.querySelectorAll(".ws-qa-frame.is-active").forEach((x) => x.classList.remove("is-active"));
            frameBtn.classList.add("is-active");
          }
          seekTargetVideo(sec);
          if (typeof onPinAlephFrame === "function") {
            onPinAlephFrame({ timestampSec: +sec.toFixed(2), frameIndex: idx });
          }
        };
      });
    }
  };
  bindFrameClicks();

  const runExtraction = async (force = false) => {
    const url = rootEl.dataset.qaVideoUrl || job.output_r2_url || "";
    if (!url || !stripGrid) return;
    const res = await extractVideoQaFrames(url, DEFAULT_QA_TIMESTAMPS, force);
    if (!rootEl.isConnected) return;

    if (res.duration > 0.5) {
      if (inRange) inRange.max = Math.max(0.5, res.duration - 0.2).toFixed(2);
      if (inNum) inNum.max = Math.max(0.5, res.duration - 0.1).toFixed(2);
      if (outRange) outRange.max = res.duration.toFixed(2);
      if (outNum) outNum.max = res.duration.toFixed(2);
    }

    const hasTrimControls = Boolean(inRange || outRange);
    const curIn = Number(inNum?.value || 0);
    const curOut = Number(outNum?.value || res.duration || 5);
    res.frames.forEach((fr, idx) => {
      const btn = stripGrid.querySelector(`.ws-qa-frame[data-qa-idx="${idx}"]`);
      if (!btn) return;
      btn.dataset.qaSeek = String(fr.time);
      btn.title = `点击跳转至 ${fr.time.toFixed(1)}s 检查画面崩坏 / 穿帮`;
      const timeEl = btn.querySelector(".ws-qa-time");
      if (timeEl) timeEl.textContent = `${fr.time.toFixed(1)}s`;
      const thumbEl = btn.querySelector(".ws-qa-frame-thumb");
      if (thumbEl && fr.dataUrl) {
        thumbEl.innerHTML = `<img src="${fr.dataUrl}" alt="${fr.time.toFixed(1)}s" />`;
      } else if (thumbEl && res.failed && !thumbEl.querySelector("img")) {
        thumbEl.innerHTML = `<span class="ws-qa-loading">${fr.time.toFixed(1)}s</span>`;
      }
      if (hasTrimControls) {
        btn.classList.toggle("is-trimmed-out", fr.time < curIn - 0.05 || fr.time > curOut + 0.05);
      }
      if (allowPinAleph) {
        const isPinned = isTimestampPinned(fr.time, parsedPinned);
        btn.classList.toggle("is-pinned", isPinned);
        btn.style.borderColor = isPinned ? "var(--ws-gold)" : "";
        btn.style.boxShadow = isPinned ? "0 0 0 1.5px rgba(222,186,118,0.55)" : "";
        const existingBadge = btn.querySelector(".ws-qa-pin-badge");
        if (isPinned && !existingBadge) {
          btn.insertAdjacentHTML(
            "afterbegin",
            `<span class="ws-qa-pin-badge" style="position:absolute;top:2px;right:2px;z-index:2;background:rgba(222,186,118,0.95);color:#151210;font-size:9px;font-weight:700;padding:1px 4px;border-radius:4px;line-height:1.2;">✓ 已钉</span>`
          );
        } else if (!isPinned && existingBadge) {
          existingBadge.remove();
        }
        const pinBtn = stripGrid.querySelector(`[data-qa-pin-aleph][data-qa-pin-idx="${idx}"]`);
        if (pinBtn) {
          pinBtn.dataset.qaPinAleph = String(fr.time);
          pinBtn.textContent = isPinned ? "✓ 已钉" : "+ 钉入参考帧";
          pinBtn.classList.toggle("ws-btn-gold", isPinned);
          pinBtn.classList.toggle("ws-btn-surface", !isPinned);
          pinBtn.title = isPinned
            ? `已钉入 ${fr.time.toFixed(1)}s 参考帧`
            : `将 ${fr.time.toFixed(1)}s 钉入 Aleph 参考帧`;
        }
      }
    });
    bindFrameClicks();
  };

  if (autoExtract) {
    runExtraction(false);
  }

  rootEl.querySelector("[data-qa-reextract]")?.addEventListener("click", () => {
    showToast("正在按 0.5s ~ 4.5s 重新抽取 5 帧 QA 缩略图…", "info");
    runExtraction(true);
  });

  inRange?.addEventListener("input", () => {
    const { trimIn } = syncTrimVisuals(inRange.value, outNum?.value);
    seekTargetVideo(trimIn);
  });
  inNum?.addEventListener("change", () => {
    const { trimIn } = syncTrimVisuals(inNum.value, outNum?.value);
    seekTargetVideo(trimIn);
  });
  outRange?.addEventListener("input", () => {
    const { trimOut } = syncTrimVisuals(inNum?.value, outRange.value);
    seekTargetVideo(trimOut);
  });
  outNum?.addEventListener("change", () => {
    const { trimOut } = syncTrimVisuals(inNum?.value, outNum.value);
    seekTargetVideo(trimOut);
  });

  rootEl.querySelectorAll("[data-trim-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [pIn, pOut] = String(btn.dataset.trimPreset || "0,2.5").split(",").map(Number);
      const { trimIn } = syncTrimVisuals(pIn, pOut);
      seekTargetVideo(trimIn);
    });
  });

  rootEl.querySelector("[data-trim-save]")?.addEventListener("click", async (e) => {
    const saveBtn = e.currentTarget;
    const { trimIn, trimOut } = syncTrimVisuals(inNum?.value, outNum?.value);
    saveBtn.disabled = true;
    const origText = saveBtn.textContent;
    saveBtn.textContent = "保存中…";
    try {
      if (state.cloudMode) {
        await apiCall("/jobs/trim", "POST", {
          job_id: job.id,
          trim_in_sec: trimIn,
          trim_out_sec: trimOut,
        });
      }
      // 同步回写本地 state.jobs，粗剪连播与画布立刻生效
      const targetJob = (state.jobs || []).find((j) => j.id === job.id) || job;
      targetJob.trim_in_sec = trimIn;
      targetJob.trim_out_sec = trimOut;
      const pObj = safeParseParams(targetJob.params_json);
      pObj.trim_in_sec = trimIn;
      pObj.trim_out_sec = trimOut;
      targetJob.params_json = JSON.stringify(pObj);
      if (!state.cloudMode) saveLocalDemoStore();

      showToast(`已保存无损裁切区间 [${trimIn.toFixed(1)}s → ${trimOut.toFixed(1)}s]，粗剪连播与 FCPXML 已同步生效`, "success");
      if (typeof onSaved === "function") onSaved({ trimIn, trimOut, job: targetJob });
    } catch (err) {
      showToast(err.message || "保存裁切区间失败", "error");
    } finally {
      if (saveBtn.isConnected) {
        saveBtn.disabled = false;
        saveBtn.textContent = origText;
      }
    }
  });
}

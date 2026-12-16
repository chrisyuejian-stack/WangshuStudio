/**
 * 望舒 WangShu Creative OS v4.5 — C 轨局部换物 Canvas 蒙版笔刷弹窗 & Before/After 对比滑杆
 * 特点：
 *  1. 通过同源 /api/r2/proxy 加载底图，避免跨域 Canvas 污染（zero CORS taint）
 *  2. 独立笔触历史栈（画笔 / 橡皮擦 / 撤销 / 清空），提交时合成纯黑底 (#000000) + 纯白笔迹 (#FFFFFF) PNG 蒙版
 *  3. 内置 SKU 生活比例 / 棚拍角标参考选择、Flux Pro Fill ⇄ Flux Kontext Max Multi 引擎切换、自动锁定首帧选项
 */

import {
  state,
  escHtml,
  apiCall,
  showToast,
  refreshWorkspace,
  saveLocalDemoStore,
  toProxyMediaUrl,
  toThumbUrl,
  formatUsd,
} from "./state.js";

const VIEW_TAG_META = {
  lifestyle: { label: "生活比例", cls: "ws-badge-gold" },
  packshot: { label: "棚拍", cls: "ws-badge" },
  live_plate: { label: "实拍", cls: "ws-badge-crimson" },
};

const INPAINT_ENGINE_META = {
  "fal:gpt-image-2.6-edit": {
    cost: 0.16,
    requiresMask: false,
    usesMask: true,
    usesSkuRef: true,
    hint: "✓ 同时读取「底图 + 右侧真实 SKU 参考图 + 涂抹蒙版」，原生支持中文修图指令与「望舒 / WANGSHU」精准文字。若需缩小产品尺寸，请连同桌面阴影/倒影一并涂抹（或不涂抹直接整图参考微调）。",
    hintCls: "ws-badge-ok",
  },
  "fal:flux-2-pro-edit": {
    cost: 0.05,
    requiresMask: false,
    usesMask: false,
    usesSkuRef: true,
    hint: "✓ 直接读取「底图 + 真实 SKU 参考图」做整图一致性精修（无需涂抹蒙版），最适合「缩小产品尺寸 + 自动重算桌面倒影与阴影」。",
    hintCls: "ws-badge-gold",
  },
  "fal:flux-kontext-multi": {
    cost: 0.08,
    requiresMask: false,
    usesMask: false,
    usesSkuRef: true,
    hint: "✓ 多图参考融合（无需涂抹蒙版），将底图与所选 SKU 图统一重绘为高定 3200K 光影画面。",
    hintCls: "ws-badge-gold",
  },
  "fal:flux-pro-fill": {
    cost: 0.05,
    requiresMask: true,
    usesMask: true,
    usesSkuRef: false,
    hint: "⚠ 注意：该模型不支持读取 SKU 参考图，仅靠文字描述重绘涂抹区，定制包材/Logo 易失真；仅建议用于消除背景杂物。",
    hintCls: "ws-badge-warn",
  },
};

function resolveSkuViewTag(asset) {
  const raw = String(asset?.view_tag || "").trim().toLowerCase();
  if (raw === "lifestyle" || raw === "packshot" || raw === "live_plate") return raw;
  const probe = `${asset?.asset_role || ""} ${asset?.title || ""} ${asset?.sub_key || ""}`.toLowerCase();
  if (/(lifestyle|hand|scale|手持|比例|生活|妆台)/.test(probe)) return "lifestyle";
  if (/(live|plate|实拍)/.test(probe)) return "live_plate";
  return "packshot";
}

function buildDefaultInpaintPrompt(project, shot) {
  const skuId = project?.sku_id || "WS-LIP-001";
  return `将图 1 中的口红替换为图 2 的望舒真品 ${skuId}（暖象牙瓷白细长方管、12mm 镜面亮金圆顶旋钮、香槟金梅花、单框「望舒」印章与 WANGSHU 衬线字标），自然匹配 ${shot?.code || "当前画面"} 的 3200K 暖洞石光影、接触阴影、桌面倒影与 35mm 胶片质感，其余画面保持不变。`;
}

export function closeSkuInpaintModal() {
  const existing = document.getElementById("wsInpaintModal");
  if (existing) {
    if (typeof existing._cleanup === "function") existing._cleanup();
    existing.remove();
  }
}

/**
 * 打开 C 轨 Canvas 局部涂抹换 SKU 弹窗
 */
export function openSkuInpaintModal({ project, shot, baseVariant, skuAssets = [], onSubmitted } = {}) {
  if (!project || !shot || !baseVariant?.r2_url) {
    showToast("请先为该 C 轨分镜生成第 ① 步自然姿态首帧，再进行局部涂抹换物", "error");
    return;
  }

  closeSkuInpaintModal();

  const skuId = project.sku_id || "WS-LIP-001";
  const candidateSkus = (
    skuAssets && skuAssets.length > 0
      ? skuAssets
      : (state.skuAssets || []).filter((a) => a.sku_id === skuId && a.asset_role !== "lineart")
  ).filter((a) => a?.r2_url);

  // 生活比例参考图优先排序
  const sortedSkus = [...candidateSkus].sort((a, b) => {
    const ta = resolveSkuViewTag(a) === "lifestyle" ? 0 : 1;
    const tb = resolveSkuViewTag(b) === "lifestyle" ? 0 : 1;
    return ta - tb;
  });

  let selectedSkuUrl = sortedSkus[0]?.r2_url || "";
  let currentTool = "pen"; // pen | eraser
  let brushSize = 34;
  let strokes = []; // [{ tool: 'pen'|'eraser', size: number, points: [{x, y}] }]
  let activeStroke = null;
  let imgNaturalW = 720;
  let imgNaturalH = 1280;
  let imageLoaded = false;

  const modal = document.createElement("div");
  modal.id = "wsInpaintModal";
  modal.className = "backdrop-overlay ws-inpaint-backdrop";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-label", "C 轨真品 SKU 换物精修台");

  const defaultProviderId = "fal:gpt-image-2.6-edit";
  const defaultMeta = INPAINT_ENGINE_META[defaultProviderId];

  modal.innerHTML = `
    <div class="ws-inpaint-modal">
      <div class="ws-inpaint-head">
        <div class="flex-row flex-wrap" style="gap:8px;">
          <span class="ws-badge ws-badge-ok">C 轨 · 真品 SKU 换物精修</span>
          <h3 style="font-size:16px;margin:0;" class="text-gold">${escHtml(shot.code)} · ${escHtml(shot.title || "真品换物")}</h3>
          <span class="text-xxs text-muted mono">底图 v${escHtml(baseVariant.version || 1)}</span>
        </div>
        <button type="button" id="wsInpaintCloseBtn" class="ws-btn ws-btn-sm ws-btn-ghost">关闭 ✕</button>
      </div>

      <div class="ws-inpaint-body">
        <!-- 左：画布与笔刷工具栏 -->
        <div class="ws-inpaint-stage-col">
          <div class="ws-inpaint-toolbar">
            <div class="flex-row flex-wrap" style="gap:6px;">
              <button type="button" class="ws-btn ws-btn-sm ws-btn-gold" data-inpaint-tool="pen">🖌 涂抹换物区</button>
              <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" data-inpaint-tool="eraser">⌫ 橡皮擦</button>
            </div>
            <label class="flex-row text-xxs text-ivory" style="gap:8px;">
              <span>笔刷大小</span>
              <input id="wsInpaintSizeRange" type="range" min="12" max="80" step="2" value="34" style="width:110px;accent-color:var(--ws-gold);" />
              <span id="wsInpaintSizeVal" class="mono text-gold" style="min-width:34px;">34px</span>
            </label>
            <div class="flex-row" style="gap:6px;">
              <button type="button" id="wsInpaintUndoBtn" class="ws-btn ws-btn-sm ws-btn-ghost" disabled>↩ 撤销</button>
              <button type="button" id="wsInpaintClearBtn" class="ws-btn ws-btn-sm ws-btn-ghost" disabled>✕ 清空</button>
            </div>
          </div>

          <div class="ws-inpaint-canvas-wrap" id="wsInpaintCanvasWrap">
            <div id="wsInpaintLoadingHint" class="ws-inpaint-loading">正在通过安全代理加载高清底图…</div>
            <div class="ws-inpaint-canvas-stack">
              <canvas id="wsInpaintBgCanvas"></canvas>
              <canvas id="wsInpaintStrokeCanvas"></canvas>
            </div>
          </div>

          <div class="flex-row justify-between text-xxs text-muted" style="padding:0 2px;">
            <span id="wsInpaintMaskCaption">可选涂抹：涂抹需精修的产品区（含阴影/倒影），留空则按真品图整图参考微调</span>
            <span id="wsInpaintStrokeStat" class="mono">0 笔</span>
          </div>
        </div>

        <!-- 右：SKU 参考、引擎与提示词配置 -->
        <div class="ws-inpaint-side">
          <div class="stack-sm">
            <div class="flex-row justify-between">
              <label class="ws-label" style="margin:0;">1. 选择真品 SKU 参考图（将直接喂给模型）</label>
              <span class="text-xxs text-muted">${sortedSkus.length} 张可选</span>
            </div>
            <div class="ws-inpaint-sku-grid" id="wsInpaintSkuGrid">
              ${
                sortedSkus.length === 0
                  ? `<div class="text-xxs text-muted" style="grid-column:1/-1;padding:10px;">当前 SKU 暂无参考图，将仅依据物理规格词生成。</div>`
                  : sortedSkus
                      .map((a) => {
                        const vt = resolveSkuViewTag(a);
                        const meta = VIEW_TAG_META[vt] || VIEW_TAG_META.packshot;
                        const isSel = a.r2_url === selectedSkuUrl;
                        return `
                          <button type="button"
                                  class="ws-inpaint-sku-card ${isSel ? "is-selected" : ""}"
                                  data-inpaint-sku-url="${escHtml(a.r2_url)}"
                                  title="${escHtml(a.title || a.sub_key || skuId)}">
                            <img src="${escHtml(toThumbUrl(a.r2_url, 240))}" alt="${escHtml(a.title || skuId)}" loading="lazy" />
                            <span class="ws-badge ${meta.cls} ws-inpaint-sku-tag">${meta.label}</span>
                            <span class="ws-inpaint-sku-cap">${escHtml(a.title || a.sub_key || skuId)}</span>
                          </button>`;
                      })
                      .join("")
              }
            </div>
          </div>

          <div class="stack-sm">
            <label for="wsInpaintProviderSelect" class="ws-label" style="margin:0;">2. 换物精修引擎</label>
            <select id="wsInpaintProviderSelect" class="ws-select">
              <option value="fal:gpt-image-2.6-edit" selected>GPT Image 2.6 Edit（看真品 SKU 图 + 涂抹蒙版 · 推荐 · $0.16）</option>
              <option value="fal:flux-2-pro-edit">FLUX.2 Pro Edit（看真品 SKU 图 · 适合缩比/重算倒影 · $0.05）</option>
              <option value="fal:flux-kontext-multi">Flux Kontext Max Multi（多图参考融合 · $0.08）</option>
              <option value="fal:flux-pro-fill">Flux Pro Fill（⚠ 仅纯文字补洞 · 不看 SKU 图 · $0.05）</option>
            </select>
            <div id="wsInpaintEngineHint" class="ws-badge ${defaultMeta.hintCls}" style="padding:7px 10px;border-radius:8px;white-space:normal;line-height:1.45;font-size:11px;text-align:left;">${escHtml(defaultMeta.hint)}</div>
          </div>

          <div class="stack-sm">
            <div class="flex-row justify-between flex-wrap" style="gap:6px;">
              <label for="wsInpaintPromptInput" class="ws-label" style="margin:0;">3. 换物与尺寸微调指令（支持中文）</label>
              <div class="flex-row flex-wrap" style="gap:4px;">
                <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" style="padding:3px 7px;font-size:11px;" data-inpaint-preset="swap">换真品 SKU</button>
                <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" style="padding:3px 7px;font-size:11px;" data-inpaint-preset="shrink">缩小 25% + 倒影</button>
                <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" style="padding:3px 7px;font-size:11px;" data-inpaint-preset="hand">对齐手持比例</button>
              </div>
            </div>
            <textarea id="wsInpaintPromptInput" rows="4" class="ws-textarea">${escHtml(buildDefaultInpaintPrompt(project, shot))}</textarea>
          </div>

          <label class="flex-row text-xs text-ivory ws-panel-subtle" style="cursor:pointer;padding:9px 11px;gap:8px;">
            <input type="checkbox" id="wsInpaintAutoLockChk" checked />
            <span>出图后自动设为本镜锁定首帧（★ 锁定并支持 Before/After 对比）</span>
          </label>

          <div id="wsInpaintErrorBox" class="hidden ws-badge ws-badge-err" style="padding:8px 10px;border-radius:8px;white-space:normal;line-height:1.45;"></div>

          <div class="flex-row justify-between flex-wrap" style="gap:8px;margin-top:auto;padding-top:6px;">
            <span id="wsInpaintCostEst" class="text-xxs text-gold mono">预估费用：${formatUsd(defaultMeta.cost)}</span>
            <div class="flex-row" style="gap:8px;">
              <button type="button" id="wsInpaintCancelBtn" class="ws-btn ws-btn-sm ws-btn-ghost">取消</button>
              <button type="button" id="wsInpaintSubmitBtn" class="ws-btn ws-btn-sm ws-btn-gold">✦ 提交真品换物精修</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  const bgCanvas = modal.querySelector("#wsInpaintBgCanvas");
  const strokeCanvas = modal.querySelector("#wsInpaintStrokeCanvas");
  const loadingHint = modal.querySelector("#wsInpaintLoadingHint");
  const undoBtn = modal.querySelector("#wsInpaintUndoBtn");
  const clearBtn = modal.querySelector("#wsInpaintClearBtn");
  const strokeStat = modal.querySelector("#wsInpaintStrokeStat");
  const sizeRange = modal.querySelector("#wsInpaintSizeRange");
  const sizeVal = modal.querySelector("#wsInpaintSizeVal");
  const errBox = modal.querySelector("#wsInpaintErrorBox");
  const providerSelect = modal.querySelector("#wsInpaintProviderSelect");
  const engineHintEl = modal.querySelector("#wsInpaintEngineHint");
  const costEstEl = modal.querySelector("#wsInpaintCostEst");
  const maskCaptionEl = modal.querySelector("#wsInpaintMaskCaption");
  const promptInput = modal.querySelector("#wsInpaintPromptInput");

  // 离屏合成画布：保留精确擦除后的蒙版形状
  const maskBuffer = document.createElement("canvas");

  function syncToolbarState() {
    undoBtn.disabled = strokes.length === 0;
    clearBtn.disabled = strokes.length === 0;
    strokeStat.textContent = `${strokes.length} 笔`;
    modal.querySelectorAll("[data-inpaint-tool]").forEach((btn) => {
      const isAct = btn.dataset.inpaintTool === currentTool;
      btn.classList.toggle("ws-btn-gold", isAct);
      btn.classList.toggle("ws-btn-surface", !isAct);
    });
  }

  function redrawStrokes() {
    if (!strokeCanvas.width || !strokeCanvas.height) return;
    const mCtx = maskBuffer.getContext("2d");
    mCtx.clearRect(0, 0, maskBuffer.width, maskBuffer.height);

    const drawStrokePath = (ctx, st) => {
      if (!st.points || st.points.length === 0) return;
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.lineWidth = st.size;
      if (st.tool === "eraser") {
        ctx.globalCompositeOperation = "destination-out";
        ctx.strokeStyle = "rgba(0,0,0,1)";
        ctx.fillStyle = "rgba(0,0,0,1)";
      } else {
        ctx.globalCompositeOperation = "source-over";
        ctx.strokeStyle = "#FFFFFF";
        ctx.fillStyle = "#FFFFFF";
      }
      if (st.points.length === 1) {
        ctx.beginPath();
        ctx.arc(st.points[0].x, st.points[0].y, st.size / 2, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.moveTo(st.points[0].x, st.points[0].y);
        for (let i = 1; i < st.points.length; i++) {
          ctx.lineTo(st.points[i].x, st.points[i].y);
        }
        ctx.stroke();
      }
      ctx.restore();
    };

    for (const st of strokes) drawStrokePath(mCtx, st);
    if (activeStroke) drawStrokePath(mCtx, activeStroke);

    // 将蒙版着色渲染到可见交互层（半透明香槟金 / 朱红混合高亮）
    const sCtx = strokeCanvas.getContext("2d");
    sCtx.clearRect(0, 0, strokeCanvas.width, strokeCanvas.height);
    sCtx.save();
    sCtx.drawImage(maskBuffer, 0, 0);
    sCtx.globalCompositeOperation = "source-in";
    const grad = sCtx.createLinearGradient(0, 0, strokeCanvas.width, strokeCanvas.height);
    grad.addColorStop(0, "rgba(222, 186, 118, 0.56)");
    grad.addColorStop(1, "rgba(180, 34, 46, 0.58)");
    sCtx.fillStyle = grad;
    sCtx.fillRect(0, 0, strokeCanvas.width, strokeCanvas.height);
    sCtx.restore();
  }

  function exportBinaryMaskDataUrl() {
    const targetW = rawNaturalW || maskBuffer.width || imgNaturalW;
    const targetH = rawNaturalH || maskBuffer.height || imgNaturalH;
    const out = document.createElement("canvas");
    out.width = targetW;
    out.height = targetH;
    const oCtx = out.getContext("2d", { willReadFrequently: true });
    // 将交互层笔迹精确缩放回底图原始像素宽高，再严格二值化为纯黑 (#000000) + 纯白 (#FFFFFF)
    oCtx.clearRect(0, 0, targetW, targetH);
    oCtx.imageSmoothingEnabled = false;
    oCtx.drawImage(maskBuffer, 0, 0, targetW, targetH);
    const imgData = oCtx.getImageData(0, 0, targetW, targetH);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
      const isPainted = d[i + 3] > 16;
      const v = isPainted ? 255 : 0;
      d[i] = v;
      d[i + 1] = v;
      d[i + 2] = v;
      d[i + 3] = 255;
    }
    oCtx.putImageData(imgData, 0, 0);
    return out.toDataURL("image/png");
  }

  function hasPaintedMaskPixels() {
    if (!maskBuffer.width || !maskBuffer.height) return false;
    const data = maskBuffer.getContext("2d", { willReadFrequently: true }).getImageData(
      0,
      0,
      maskBuffer.width,
      maskBuffer.height
    ).data;
    for (let i = 3; i < data.length; i += 16) {
      if (data[i] > 20) return true;
    }
    return false;
  }

  function getCanvasCoords(ev) {
    const rect = strokeCanvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return { x: 0, y: 0, scale: 1 };
    const scaleX = strokeCanvas.width / rect.width;
    const scaleY = strokeCanvas.height / rect.height;
    return {
      x: (ev.clientX - rect.left) * scaleX,
      y: (ev.clientY - rect.top) * scaleY,
      scale: (scaleX + scaleY) / 2,
    };
  }

  // 加载底图（走 /api/r2/proxy 同源代理，零 CORS 污染）
  let rawNaturalW = 0;
  let rawNaturalH = 0;
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
    const rawW = img.naturalWidth || 720;
    const rawH = img.naturalHeight || 1280;
    rawNaturalW = rawW;
    rawNaturalH = rawH;
    const maxDim = 1080;
    const ratio = Math.min(1, maxDim / Math.max(rawW, rawH));
    imgNaturalW = Math.max(64, Math.round(rawW * ratio));
    imgNaturalH = Math.max(64, Math.round(rawH * ratio));

    bgCanvas.width = imgNaturalW;
    bgCanvas.height = imgNaturalH;
    strokeCanvas.width = imgNaturalW;
    strokeCanvas.height = imgNaturalH;
    maskBuffer.width = imgNaturalW;
    maskBuffer.height = imgNaturalH;

    const bCtx = bgCanvas.getContext("2d");
    bCtx.drawImage(img, 0, 0, imgNaturalW, imgNaturalH);
    imageLoaded = true;
    loadingHint.classList.add("hidden");
  };
  img.onerror = () => {
    loadingHint.textContent = "⚠ 底图代理加载失败，请检查 R2 连接后重试";
    loadingHint.style.color = "var(--ws-rose)";
  };
  img.src = toProxyMediaUrl(baseVariant.r2_url);

  // Pointer 绘制交互
  const onPointerDown = (ev) => {
    if (!imageLoaded) return;
    ev.preventDefault();
    strokeCanvas.setPointerCapture?.(ev.pointerId);
    const pt = getCanvasCoords(ev);
    activeStroke = {
      tool: currentTool,
      size: Math.max(8, Math.round(brushSize * pt.scale)),
      points: [{ x: pt.x, y: pt.y }],
    };
    redrawStrokes();
  };

  const onPointerMove = (ev) => {
    if (!activeStroke) return;
    ev.preventDefault();
    const pt = getCanvasCoords(ev);
    const last = activeStroke.points[activeStroke.points.length - 1];
    if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 1.5) {
      activeStroke.points.push({ x: pt.x, y: pt.y });
      redrawStrokes();
    }
  };

  const finishStroke = () => {
    if (!activeStroke) return;
    strokes.push(activeStroke);
    activeStroke = null;
    redrawStrokes();
    syncToolbarState();
  };

  strokeCanvas.addEventListener("pointerdown", onPointerDown);
  strokeCanvas.addEventListener("pointermove", onPointerMove);
  strokeCanvas.addEventListener("pointerup", finishStroke);
  strokeCanvas.addEventListener("pointercancel", finishStroke);

  // 工具栏与侧边栏事件
  modal.querySelectorAll("[data-inpaint-tool]").forEach((btn) => {
    btn.addEventListener("click", () => {
      currentTool = btn.dataset.inpaintTool === "eraser" ? "eraser" : "pen";
      syncToolbarState();
    });
  });

  sizeRange.addEventListener("input", (e) => {
    brushSize = Number(e.target.value) || 34;
    sizeVal.textContent = `${brushSize}px`;
  });

  undoBtn.addEventListener("click", () => {
    if (strokes.length === 0) return;
    strokes.pop();
    redrawStrokes();
    syncToolbarState();
  });

  clearBtn.addEventListener("click", () => {
    strokes = [];
    activeStroke = null;
    redrawStrokes();
    syncToolbarState();
  });

  modal.querySelectorAll("[data-inpaint-sku-url]").forEach((cardBtn) => {
    cardBtn.addEventListener("click", () => {
      selectedSkuUrl = cardBtn.dataset.inpaintSkuUrl || "";
      modal.querySelectorAll("[data-inpaint-sku-url]").forEach((b) => {
        b.classList.toggle("is-selected", b === cardBtn);
      });
    });
  });

  function syncEngineUi() {
    const pid = providerSelect.value || "fal:gpt-image-2.6-edit";
    const meta = INPAINT_ENGINE_META[pid] || INPAINT_ENGINE_META["fal:gpt-image-2.6-edit"];
    engineHintEl.textContent = meta.hint;
    engineHintEl.className = `ws-badge ${meta.hintCls}`;
    costEstEl.textContent = `预估费用：${formatUsd(meta.cost)}`;
    if (meta.requiresMask) {
      maskCaptionEl.textContent = "必填涂抹：涂抹需要文字重绘的区域（香槟金红高亮处将生成纯白蒙版）";
    } else if (meta.usesMask) {
      maskCaptionEl.textContent = "可选涂抹：涂抹需精修的产品区（缩比请连同阴影/倒影涂抹），留空则按真品图整图参考微调";
    } else {
      maskCaptionEl.textContent = "无需涂抹蒙版：该引擎将直接对比底图与右侧真品 SKU 图做全局一致性精修与倒影重算";
    }
  }
  providerSelect.addEventListener("change", syncEngineUi);

  const INPAINT_PRESETS = {
    swap: () => buildDefaultInpaintPrompt(project, shot),
    shrink: () =>
      `保持图 1 场景构图、背景与 3200K 暖洞石光影不变，将画面中的望舒 ${skuId} 口红整体尺寸等比缩小约 25%，桌面阴影与镜面倒影同步缩小贴合；产品外观严格复刻图 2 真品的暖象牙瓷白细长方管、12mm 扁圆顶亮金旋钮、香槟金梅花、单框「望舒」印章与 WANGSHU 衬线字标。`,
    hand: () =>
      `保持图 1 人物五官、手部姿态与 3200K 光影不变，将手持口红精准替换为图 2 的望舒真品 ${skuId}（严格对齐 80.5mm 真实纤细手持比例、暖象牙瓷白方管、亮金扁圆顶与单框「望舒」/ WANGSHU 字标），补全自然手指接触阴影。`,
  };
  modal.querySelectorAll("[data-inpaint-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.inpaintPreset;
      if (INPAINT_PRESETS[key]) {
        promptInput.value = INPAINT_PRESETS[key]();
        promptInput.focus();
      }
    });
  });

  const onKeyDown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closeSkuInpaintModal();
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      if (document.activeElement?.tagName !== "TEXTAREA") {
        e.preventDefault();
        if (strokes.length > 0) {
          strokes.pop();
          redrawStrokes();
          syncToolbarState();
        }
      }
    }
  };
  window.addEventListener("keydown", onKeyDown);
  modal._cleanup = () => {
    window.removeEventListener("keydown", onKeyDown);
  };

  modal.querySelector("#wsInpaintCloseBtn").addEventListener("click", closeSkuInpaintModal);
  modal.querySelector("#wsInpaintCancelBtn").addEventListener("click", closeSkuInpaintModal);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) closeSkuInpaintModal();
  });

  // 提交局部换物请求
  modal.querySelector("#wsInpaintSubmitBtn").addEventListener("click", async () => {
    errBox.classList.add("hidden");
    const providerId = providerSelect.value || "fal:gpt-image-2.6-edit";
    const engineMeta = INPAINT_ENGINE_META[providerId] || INPAINT_ENGINE_META["fal:gpt-image-2.6-edit"];
    const hasMask = imageLoaded && hasPaintedMaskPixels();

    if (engineMeta.requiresMask) {
      if (!imageLoaded) {
        errBox.textContent = "底图尚未加载完成，请稍候再提交";
        errBox.classList.remove("hidden");
        return;
      }
      if (!hasMask) {
        errBox.textContent = "Flux Pro Fill 必须先在左侧画布上涂抹需要填充的区域";
        errBox.classList.remove("hidden");
        return;
      }
    }
    if (engineMeta.usesSkuRef && !selectedSkuUrl && sortedSkus.length > 0) {
      errBox.textContent = "请先在右侧选择 1 张真实 SKU 参考图";
      errBox.classList.remove("hidden");
      return;
    }

    const prompt = promptInput.value.trim();
    if (!prompt) {
      errBox.textContent = "请输入换物或尺寸微调提示词";
      errBox.classList.remove("hidden");
      return;
    }
    const autoLock = Boolean(modal.querySelector("#wsInpaintAutoLockChk").checked);
    const maskDataUrl = engineMeta.usesMask && hasMask ? exportBinaryMaskDataUrl() : "";

    const submitBtn = modal.querySelector("#wsInpaintSubmitBtn");
    submitBtn.disabled = true;
    submitBtn.textContent = "正在提交真品换物队列…";

    if (!state.cloudMode) {
      const nextVer =
        state.variants
          .filter((v) => v.shot_id === shot.id)
          .reduce((m, v) => Math.max(m, Number(v.version || 0)), 0) + 1;
      const demoId = `var_inpaint_${Date.now().toString(36)}`;
      if (autoLock) {
        state.variants.forEach((v) => {
          if (v.shot_id === shot.id && (v.frame_role || "start") !== "end" && v.status === "locked") {
            v.status = "candidate";
          }
        });
      }
      state.variants.push({
        id: demoId,
        project_id: project.id,
        shot_id: shot.id,
        shot_code: shot.code,
        parent_variant_id: baseVariant.id,
        version: nextVer,
        frame_role: "start",
        status: autoLock ? "locked" : "candidate",
        qc_status: "ok",
        r2_url: selectedSkuUrl || baseVariant.r2_url,
        ref_urls_json: JSON.stringify([baseVariant.r2_url, selectedSkuUrl].filter(Boolean)),
        prompt,
        tweak_note: maskDataUrl ? `C轨局部换物 (${providerId})` : `C轨真品参考精修 (${providerId})`,
        engine: providerId,
        estimated_cost_usd: engineMeta.cost,
        created_by: state.user?.username || "chris",
        locked_by: autoLock ? state.user?.username || "chris" : "",
        created_at: new Date().toISOString(),
      });
      if (autoLock) shot.locked_start_variant_id = demoId;
      saveLocalDemoStore();
      closeSkuInpaintModal();
      showToast(`演示模式：已生成 ${shot.code} 真品换物 v${nextVer}，可在卡片上拖动 Before/After 滑杆对比`, "success");
      if (typeof onSubmitted === "function") await onSubmitted({ ok: true, demo: true, variant_id: demoId });
      else state.renderCallback?.();
      return;
    }

    try {
      const res = await apiCall("/images/inpaint-sku", "POST", {
        project_id: project.id,
        shot_id: shot.id,
        base_variant_id: baseVariant.id,
        mask_data_url: maskDataUrl,
        sku_ref_url: selectedSkuUrl,
        prompt,
        provider_id: providerId,
        auto_lock: autoLock,
      });
      closeSkuInpaintModal();
      showToast(
        `已提交 ${shot.code} 真品换物任务 (${providerId}${res.estimated_cost_usd ? ` · 预估 ${formatUsd(res.estimated_cost_usd)}` : ""})，成图后自动归档`,
        "success"
      );
      if (res.gaze_warning) {
        showToast(`👁 视线提示：${res.gaze_warning}`, "info");
      }
      if (typeof onSubmitted === "function") {
        await onSubmitted(res);
      } else {
        await refreshWorkspace(project.id);
      }
    } catch (err) {
      errBox.textContent = `⚠ 提交失败：${err.message || "云端接口错误"}`;
      errBox.classList.remove("hidden");
      submitBtn.disabled = false;
      submitBtn.textContent = "✦ 提交真品换物精修";
    }
  });

  syncEngineUi();
  syncToolbarState();
}

/**
 * 渲染可拖拽 Before / After 前后对比组件 HTML（用于 C 轨卡片）
 */
export function renderBeforeAfterCompareHtml(beforeUrl, afterUrl, labelA = "原图", labelB = "换物后") {
  const bUrl = toThumbUrl(beforeUrl, 540);
  const aUrl = toThumbUrl(afterUrl, 540);
  return `
    <div class="ws-ba-wrap" data-ba-compare style="--ba-pos: 50%;">
      <img class="ws-ba-img ws-ba-after" src="${escHtml(aUrl)}" alt="${escHtml(labelB)}" loading="lazy" decoding="async" draggable="false" />
      <div class="ws-ba-before-clip">
        <img class="ws-ba-img ws-ba-before" src="${escHtml(bUrl)}" alt="${escHtml(labelA)}" loading="lazy" decoding="async" draggable="false" />
      </div>
      <span class="ws-ba-label is-left">${escHtml(labelA)}</span>
      <span class="ws-ba-label is-right">${escHtml(labelB)}</span>
      <div class="ws-ba-divider" aria-hidden="true">
        <span class="ws-ba-handle">⇄</span>
      </div>
      <input type="range" class="ws-ba-range" min="0" max="100" value="50" aria-label="拖动对比前后换物效果" />
    </div>
  `;
}

/**
 * 为容器内所有 [data-ba-compare] 挂载指针与滑块拖拽事件
 */
export function bindBeforeAfterSliders(rootEl) {
  if (!rootEl) return;
  rootEl.querySelectorAll("[data-ba-compare]").forEach((wrap) => {
    if (wrap.dataset.baBound === "1") return;
    wrap.dataset.baBound = "1";
    const range = wrap.querySelector(".ws-ba-range");
    const setPct = (pct) => {
      const clamped = Math.max(0, Math.min(100, Number(pct)));
      wrap.style.setProperty("--ba-pos", `${clamped}%`);
      if (range) range.value = String(Math.round(clamped));
    };

    range?.addEventListener("input", (e) => {
      setPct(e.target.value);
    });

    const updateFromClientX = (clientX) => {
      const rect = wrap.getBoundingClientRect();
      if (!rect.width) return;
      const pct = ((clientX - rect.left) / rect.width) * 100;
      setPct(pct);
    };

    let dragging = false;
    wrap.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button")) return;
      dragging = true;
      wrap.setPointerCapture?.(e.pointerId);
      updateFromClientX(e.clientX);
    });
    wrap.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      updateFromClientX(e.clientX);
    });
    const stopDrag = () => {
      dragging = false;
    };
    wrap.addEventListener("pointerup", stopDrag);
    wrap.addEventListener("pointercancel", stopDrag);
  });
}

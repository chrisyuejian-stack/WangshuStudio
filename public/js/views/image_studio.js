/**
 * 望舒 WangShu Creative OS v3.0 — 工作区 2：SKU 平面广告工坊 (Ad Image Studio & Brand VI Poster Compositor)
 * 核心能力：
 *  1. 按 SKU 管理平面广告企划与版位（KV 主视觉、人货同框大片、高定静物、电商详情图）
 *  2. 多参考图融合生图台：可视化勾选「签约模特多角度图 + SKU 白底/手持尺度图」调用 Flux Kontext Max Multi / 单图 / 抠图 / 4K 放大
 *  3. HTML5 Canvas 品牌透明 VI 落版合成器：在线叠加官方透明 WANGSHU 鎏金字标 / 印章 + 俄语标题，一键归档 R2 与 Notion DB 4
 */

import {
  state,
  escHtml,
  statusMeta,
  getActiveSku,
  getSkuProjects,
  apiCall,
  showToast,
  refreshWorkspace,
  saveLocalDemoStore,
  toCanvasSafeUrl,
  toThumbUrl,
  estimateClientCostUsd,
  formatUsd,
} from "../state.js";

function aspectClass(ar = "4:5") {
  if (ar === "1:1") return "aspect-1-1";
  if (ar === "16:9") return "aspect-16-9";
  if (ar === "9:16") return "aspect-9-16";
  return "aspect-4-5";
}

export function renderImageStudio() {
  const host = document.getElementById("viewImageStudio");
  if (!host) return;

  const sku = getActiveSku();
  const imgProjects = getSkuProjects("image");
  const activeProj =
    imgProjects.find((p) => p.id === state.activeProjectId) ||
    imgProjects.find((p) => p.id === state.activeImageProjectId) ||
    imgProjects[0] ||
    null;

  if (!activeProj) {
    host.innerHTML = `
      <div class="ws-panel stack-md" style="text-align:center;padding:48px 20px;">
        <h3 style="font-size:18px;">当前 SKU (${escHtml(sku?.code || "WS-LIP-001")}) 暂无平面广告企划</h3>
        <p class="text-xs text-muted">点击下方按钮创建平面海报或电商视觉组图企划，AI 导演将自动编排主视觉、静物与妆效特写版位。</p>
        <div>
          <button type="button" class="ws-btn ws-btn-gold" data-open-new-campaign="image">+ 新建平面广告企划</button>
        </div>
      </div>`;
    return;
  }

  // 若当前 bootstrap 加载的是另一个项目的 shots/variants，自动切过去拉取
  if (state.cloudMode && state.activeProjectId !== activeProj.id) {
    refreshWorkspace(activeProj.id);
    return;
  }

  const projShots = state.shots
    .filter((s) => s.project_id === activeProj.id)
    .sort((a, b) => a.sort_order - b.sort_order);
  const projVars = state.variants.filter((v) => v.project_id === activeProj.id);

  const imageProviders = state.providers.filter((p) => p.capability.startsWith("image."));
  const skuRefAssets = state.skuAssets.filter((a) => a.sku_id === (activeProj.sku_id || sku?.id || "WS-LIP-001"));
  const brandViList = state.skuAssets.filter((a) => a.sku_id === "GLOBAL_VI");

  // 收集可选参考图（签约模特各视角 + 当前 SKU 白底与手持参考）
  const refCandidates = [];
  state.models.forEach((m) => {
    refCandidates.push({ label: `模特 ${m.code} 主基准`, url: m.primary_r2_url });
    try {
      const angles = JSON.parse(m.angles_json || "{}");
      Object.entries(angles).forEach(([ak, u]) => {
        const urlStr = typeof u === "string" ? u : u?.r2_url;
        if (urlStr && !refCandidates.some((x) => x.url === urlStr)) {
          refCandidates.push({ label: `${m.code} · ${ak}`, url: urlStr });
        }
      });
    } catch {}
  });
  skuRefAssets.forEach((a) => {
    refCandidates.push({ label: `SKU · ${a.title.slice(0, 14)}`, url: a.r2_url });
  });

  if (state.selectedRefUrls.length === 0 && refCandidates[0]) {
    state.selectedRefUrls = [refCandidates[0].url];
    if (skuRefAssets[0]) state.selectedRefUrls.push(skuRefAssets[0].r2_url);
  }
  if (!state.compositorBaseUrl && projVars[0]) {
    state.compositorBaseUrl = (projVars.find((v) => v.status === "locked") || projVars[0]).r2_url;
  }

  host.innerHTML = `
    <div class="stack-lg">
      <!-- 顶部平面企划切换与操作栏 -->
      <div class="ws-panel flex-row justify-between flex-wrap">
        <div class="flex-row flex-wrap" style="gap:12px;">
          <span class="ws-badge ws-badge-gold">平面广告工坊 · ${escHtml(activeProj.sku_id || "WS-LIP-001")}</span>
          <select id="imgCampaignSelect" class="ws-select" style="width:auto;min-width:270px;font-weight:600;">
            ${imgProjects
              .map(
                (p) =>
                  `<option value="${escHtml(p.id)}" ${p.id === activeProj.id ? "selected" : ""}>${escHtml(p.code)} · ${escHtml(p.title)}</option>`
              )
              .join("")}
          </select>
          <span class="text-xs text-muted">模特：${escHtml(activeProj.model_id)} ｜ 默认画幅：${escHtml(activeProj.aspect_ratio || "4:5")}</span>
        </div>
        <div class="flex-row flex-wrap">
          <button type="button" class="ws-btn ws-btn-surface" id="addImageSlotBtn">+ 新增平面版位</button>
          <button type="button" class="ws-btn ws-btn-gold" data-open-new-campaign="image">+ 新建平面企划</button>
        </div>
      </div>

      <!-- 双栏创作台：左 多参考图 AI 融合生图台 | 右 品牌透明 VI 落版海报合成器 -->
      <div class="ws-grid-2">
        <!-- 左：人货同框多图融合生成器 -->
        <div class="ws-panel stack-md">
          <div>
            <h3 style="font-size:16px;" class="text-gold">① 多参考图融合 & 平面视觉生成器</h3>
            <p class="text-xs text-muted">点选下方 1~4 张参考图（如「模特锁脸图 + SKU 手持比例参考图」），一键调用 Flux Kontext Multi 融合生成高定大片，或执行抠透明底 / 4K 放大。</p>
          </div>

          <div class="ws-grid-3">
            <div>
              <label class="ws-label">目标版位</label>
              <select id="imgGenSlotSelect" class="ws-select">
                ${projShots
                  .map((s) => `<option value="${escHtml(s.id)}">${escHtml(s.code)} · ${escHtml(s.title.slice(0, 16))}</option>`)
                  .join("")}
              </select>
            </div>
            <div>
              <label class="ws-label">AI 图像引擎</label>
              <select id="imgGenProviderSelect" class="ws-select">
                ${imageProviders
                  .map(
                    (p) =>
                      `<option value="${escHtml(p.id)}" ${p.id === "fal:flux-kontext-multi" ? "selected" : ""}>${escHtml(p.name)}${state.cloudMode && !p.ready ? " [待配Key]" : ""}</option>`
                  )
                  .join("")}
              </select>
            </div>
            <div class="ws-grid-2" style="gap:8px;">
              <div>
                <label class="ws-label">画幅比例</label>
                <select id="imgGenRatioSelect" class="ws-select">
                  <option value="4:5" ${activeProj.aspect_ratio === "4:5" ? "selected" : ""}>4:5 海报</option>
                  <option value="9:16" ${activeProj.aspect_ratio === "9:16" ? "selected" : ""}>9:16 竖屏</option>
                  <option value="1:1" ${activeProj.aspect_ratio === "1:1" ? "selected" : ""}>1:1 电商主图</option>
                  <option value="16:9">16:9 横幅</option>
                </select>
              </div>
              <div>
                <label class="ws-label">张数</label>
                <select id="imgGenCountSelect" class="ws-select">
                  <option value="1">1 张</option>
                  <option value="2" selected>2 张</option>
                  <option value="4">4 张</option>
                </select>
              </div>
            </div>
          </div>

          <div>
            <div class="flex-row justify-between" style="margin-bottom:6px;">
              <span class="ws-label" style="margin:0;">点选参考锚点图（已选 ${state.selectedRefUrls.length} / 4 张）：</span>
              <button type="button" class="text-xxs text-gold" style="background:none;border:none;cursor:pointer;" id="clearSelectedRefsBtn">清空重选</button>
            </div>
            <div class="ws-grid-5" style="max-height:225px;overflow-y:auto;padding:2px;">
              ${refCandidates
                .map((rc) => {
                  const sel = state.selectedRefUrls.includes(rc.url);
                  return `
                    <div class="ref-pick-card ${sel ? "selected" : ""}" data-toggle-img-ref="${escHtml(rc.url)}">
                      <img src="${escHtml(toThumbUrl(rc.url, 480))}" alt="${escHtml(rc.label)}" loading="lazy" decoding="async" />
                      <div class="ref-caption">${sel ? "✓ " : ""}${escHtml(rc.label)}</div>
                    </div>`;
                })
                .join("")}
            </div>
          </div>

          <div>
            <div class="flex-row justify-between flex-wrap" style="margin-bottom:6px;">
              <label class="ws-label" style="margin:0;">摄影级视觉提示词（支持中/英，自动过望舒品牌禁词 CI）</label>
              <div class="flex-row flex-wrap">
                <select id="imgPresetSelect" class="ws-select" style="width:auto;padding:4px 8px;font-size:11.5px;">
                  <option value="">+ 插入望舒高频预设词...</option>
                  ${(state.presets || [])
                    .filter((pr) => pr.scope === "image" || pr.scope === "global")
                    .map((pr) => `<option value="${escHtml(pr.prompt_text)}">[${escHtml(pr.category)}] ${escHtml(pr.title)}</option>`)
                    .join("")}
                </select>
                <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" id="fillDirectorImgPromptBtn">✦ AI 导演自动写 Prompt</button>
              </div>
            </div>
            <textarea id="imgGenPromptInput" rows="3" class="ws-textarea" placeholder="描述构图、动作、光影与产品陈列方式，例如：Luxury cosmetics editorial 4:5 portrait of EU-03 Mila holding WangShu WS-LIP-001 porcelain lipstick near collarbone in warm 3200K travertine lighting..."></textarea>
          </div>

          <div class="flex-row justify-between flex-wrap">
            <div class="flex-row flex-wrap" style="gap:10px;">
              <label class="flex-row text-xs text-muted" style="cursor:pointer;">
                <input type="checkbox" id="imgIncludeSkuSpecChk" checked />
                <span>自动注入 ${escHtml(sku?.code || "WS-LIP-001")} 3.93:1 物理规格</span>
              </label>
              <input id="imgGenSeedInput" type="number" class="ws-input" style="width:125px;padding:5px 8px;font-size:11.5px;" placeholder="Seed (可选复现)" />
            </div>
            <button type="button" class="ws-btn ws-btn-crimson" id="submitImageGenBtn">立即提交 AI 图像生成</button>
          </div>
        </div>

        <!-- 右：品牌透明 VI 鎏金字标 & 俄语文案落版合成器 -->
        <div class="ws-panel stack-md">
          <div>
            <h3 style="font-size:16px;" class="text-gold">② 望舒透明 VI 金标 & 俄语海报落版合成台</h3>
            <p class="text-xs text-muted">选择任意底图，实时叠加 R2 官方透明 WANGSHU 鎏金主字标或朱红印章与俄语衬线文案，一键生成定稿海报直存 R2。</p>
          </div>

          <div style="display:grid;grid-template-columns:210px minmax(0,1fr);gap:16px;align-items:start;">
            <div class="ws-panel-subtle" style="padding:8px;text-align:center;">
              <canvas id="viPosterCanvas" width="720" height="900" style="width:100%;height:auto;border-radius:8px;background:#120F0D;display:block;"></canvas>
              <div class="text-xxs text-muted" style="margin-top:6px;">实时落版预览</div>
            </div>

            <div class="stack-sm">
              <div>
                <label class="ws-label">选择底图版本</label>
                <select id="compBaseImgSelect" class="ws-select">
                  ${projVars
                    .map(
                      (v) =>
                        `<option value="${escHtml(v.r2_url)}" data-shot-id="${escHtml(v.shot_id)}" data-vid="${escHtml(v.id)}" ${
                          v.r2_url === state.compositorBaseUrl ? "selected" : ""
                        }>${escHtml(v.shot_code)} v${v.version} (${escHtml(v.status)})</option>`
                    )
                    .join("")}
                </select>
              </div>
              <div class="ws-grid-2" style="gap:8px;">
                <div>
                  <label class="ws-label">透明品牌 VI 字标 / 印章</label>
                  <select id="compViSelect" class="ws-select">
                    ${brandViList
                      .map(
                        (vi) =>
                          `<option value="${escHtml(vi.sub_key)}" data-url="${escHtml(vi.r2_url)}" ${
                            vi.sub_key === state.compositorViKey ? "selected" : ""
                          }>${escHtml(vi.title)}</option>`
                      )
                      .join("")}
                  </select>
                </div>
                <div>
                  <label class="ws-label">VI 落款位置</label>
                  <select id="compViPosSelect" class="ws-select">
                    <option value="bottom_center">底部居中定版</option>
                    <option value="top_center">顶部居中主标</option>
                    <option value="bottom_right">右下角印章落款</option>
                    <option value="top_right">右上角点睛角标</option>
                  </select>
                </div>
              </div>
              <div>
                <label class="ws-label">俄语 / 中文海报主标题（Georgia 高定衬线体）</label>
                <input id="compHeadlineInput" type="text" class="ws-input" value="Шёлковый алый · Восточная роскошь" placeholder="输入俄语或中文广告语（留空则仅叠金标）" />
              </div>
              <div class="ws-grid-2" style="gap:8px;">
                <div>
                  <label class="ws-label">色号 / 副标题角注</label>
                  <input id="compSubInput" type="text" class="ws-input" value="${escHtml(sku?.code || "WS-LIP-001")} · ${escHtml(sku?.hero_shade || "#01")}" />
                </div>
                <div>
                  <label class="ws-label">金标缩放 (<span id="compScaleVal">34%</span>)</label>
                  <input id="compScaleRange" type="range" min="16" max="65" value="34" style="width:100%;margin-top:8px;" />
                </div>
              </div>
              <div class="flex-row justify-between flex-wrap" style="padding-top:6px;">
                <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="previewCompositorBtn">刷新预览</button>
                <button type="button" class="ws-btn ws-btn-gold ws-btn-sm" id="uploadPosterR2Btn">一键归档 R2 & 同步 Notion DB 4</button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 下方：各平面版位版本树画廊 -->
      <div class="stack-md">
        ${projShots
          .map((slot) => {
            const vars = projVars.filter((v) => v.shot_id === slot.id).sort((a, b) => b.version - a.version);
            const locked = vars.find((v) => v.status === "locked");
            return `
              <div class="ws-panel stack-md">
                <div class="flex-row justify-between flex-wrap" style="border-bottom:1px solid var(--ws-border);padding-bottom:10px;">
                  <div>
                    <div class="flex-row flex-wrap">
                      <span class="ws-badge ws-badge-gold">${escHtml(slot.code)}</span>
                      <span class="ws-badge">${escHtml(slot.aspect_ratio || activeProj.aspect_ratio || "4:5")}</span>
                      <span class="ws-badge">${escHtml(slot.lip_state)}</span>
                      ${slot.include_product ? `<span class="ws-badge ws-badge-crimson">含 ${escHtml(activeProj.sku_id)} 出镜</span>` : ""}
                      <h4 style="font-size:15px;">${escHtml(slot.title)}</h4>
                    </div>
                    ${slot.ru_subtitle ? `<div class="text-xxs text-muted" style="margin-top:4px;">海报俄语文案建议：${escHtml(slot.ru_subtitle)}</div>` : ""}
                  </div>
                  <div class="flex-row">
                    ${locked ? `<span class="ws-badge ws-badge-ok">已定稿 v${locked.version}</span>` : `<span class="ws-badge ws-badge-warn">待选定终稿</span>`}
                  </div>
                </div>

                ${
                  vars.length === 0
                    ? `<div class="text-xs text-muted" style="padding:18px 0;text-align:center;">该版位尚无生成记录，可在左上方选择「${escHtml(slot.code)}」提交多图融合生成。</div>`
                    : `<div class="ws-grid-4">
                        ${vars
                          .map((v) => {
                            const st = statusMeta(v.status);
                            const isAlpha = v.media_type === "transparent_png";
                            return `
                              <div class="media-card ${v.status === "locked" ? "is-locked" : ""}">
                                <div class="media-thumb-wrap ${aspectClass(v.aspect_ratio || slot.aspect_ratio)} ${isAlpha ? "alpha-checker contain-mode" : ""}" style="cursor:pointer;" data-open-drawer="${escHtml(v.id)}">
                                  <img src="${escHtml(toThumbUrl(v.r2_url, 480))}" alt="${escHtml(v.shot_code)}" loading="lazy" decoding="async" />
                                  <div class="media-overlay-top">
                                    <span class="ws-badge" style="background:rgba(0,0,0,0.75);color:#fff;">v${v.version}</span>
                                    <span class="ws-badge ${st.cls}">${st.label}</span>
                                  </div>
                                  <div class="media-overlay-bottom">
                                    <span>${escHtml(v.engine)}</span>
                                    <span>检视/微调</span>
                                  </div>
                                </div>
                                <div class="media-card-body">
                                  <div class="text-xs line-clamp-2" style="color:var(--ws-ivory-muted);">${escHtml(v.tweak_note || "平面候选稿")}</div>
                                  <div class="flex-row justify-between flex-wrap">
                                    <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" data-quick-lock="${escHtml(v.id)}">✓ 锁定</button>
                                    <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-send-to-compositor="${escHtml(v.r2_url)}">送去叠金标</button>
                                    <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-quick-util="fal:birefnet" data-vid="${escHtml(v.id)}">抠图</button>
                                  </div>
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
    </div>
  `;

  bindImageStudioEvents(activeProj, sku, projShots);
  drawViPosterPreview();
}

async function drawViPosterPreview() {
  const canvas = document.getElementById("viPosterCanvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const baseSel = document.getElementById("compBaseImgSelect");
  const viSel = document.getElementById("compViSelect");
  const pos = document.getElementById("compViPosSelect")?.value || "bottom_center";
  const headline = document.getElementById("compHeadlineInput")?.value || "";
  const subline = document.getElementById("compSubInput")?.value || "";
  const scalePct = Number(document.getElementById("compScaleRange")?.value || 34) / 100;

  const baseUrl = baseSel?.value || state.compositorBaseUrl;
  const viOpt = viSel?.selectedOptions?.[0];
  const viUrl = viOpt?.dataset?.url || "";

  ctx.fillStyle = "#151210";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const loadImg = (u) =>
    new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = () => {
        if (img.src !== u) {
          const retry = new Image();
          retry.crossOrigin = "anonymous";
          retry.onload = () => resolve(retry);
          retry.onerror = reject;
          retry.src = u;
        } else {
          reject(new Error("图片加载受限"));
        }
      };
      img.src = toCanvasSafeUrl(u);
    });

  if (baseUrl) {
    try {
      const baseImg = await loadImg(baseUrl);
      const scale = Math.max(canvas.width / baseImg.width, canvas.height / baseImg.height);
      const dw = baseImg.width * scale;
      const dh = baseImg.height * scale;
      ctx.drawImage(baseImg, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh);
    } catch {
      ctx.fillStyle = "#988C7D";
      ctx.font = "18px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("底图预览加载中（导出需 R2 CORS 允许）", canvas.width / 2, canvas.height / 2);
    }
  }

  // 渐变暗角提升金标与俄语文字可读性
  const grad = ctx.createLinearGradient(0, canvas.height * 0.62, 0, canvas.height);
  grad.addColorStop(0, "rgba(18, 15, 13, 0)");
  grad.addColorStop(1, "rgba(18, 15, 13, 0.78)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, canvas.height * 0.62, canvas.width, canvas.height * 0.38);

  if (headline.trim()) {
    ctx.fillStyle = "#F4EBDE";
    ctx.font = "600 28px Georgia, 'Noto Serif SC', serif";
    ctx.textAlign = "center";
    ctx.fillText(headline.trim(), canvas.width / 2, canvas.height - 132);
  }
  if (subline.trim()) {
    ctx.fillStyle = "#DEBA76";
    ctx.font = "500 17px 'Inter', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(subline.trim(), canvas.width / 2, canvas.height - 100);
  }

  if (viUrl) {
    try {
      const viImg = await loadImg(viUrl);
      const targetW = canvas.width * scalePct;
      const targetH = (viImg.height / viImg.width) * targetW;
      let x = (canvas.width - targetW) / 2;
      let y = canvas.height - targetH - 28;
      if (pos === "top_center") {
        y = 32;
      } else if (pos === "bottom_right") {
        x = canvas.width - targetW - 32;
        y = canvas.height - targetH - 30;
      } else if (pos === "top_right") {
        x = canvas.width - targetW - 32;
        y = 32;
      }
      ctx.drawImage(viImg, x, y, targetW, targetH);
    } catch {}
  }
}

function bindImageStudioEvents(activeProj, sku, projShots) {
  document.getElementById("imgCampaignSelect")?.addEventListener("change", (e) => {
    state.activeImageProjectId = e.target.value;
    refreshWorkspace(e.target.value);
  });

  document.getElementById("addImageSlotBtn")?.addEventListener("click", async () => {
    const nextIdx = projShots.length + 1;
    const title = window.prompt("输入新平面版位名称（例如：电商白底细节图 / 4:5 节日礼赠海报）：", `版位 ${nextIdx} · 高定补充视觉`);
    if (!title) return;
    if (state.cloudMode) {
      await apiCall("/shots/upsert", "POST", {
        project_id: activeProj.id,
        code: `KV-${nextIdx}`,
        title,
        lip_state: sku?.hero_shade || "经典缎光正红（涂后）",
        include_product: 1,
        aspect_ratio: activeProj.aspect_ratio || "4:5",
      });
      await refreshWorkspace(activeProj.id);
    } else {
      state.shots.push({
        id: `${activeProj.id}_KV-${nextIdx}`,
        project_id: activeProj.id,
        code: `KV-${nextIdx}`,
        sort_order: nextIdx,
        title,
        lip_state: "经典缎光正红",
        include_product: 1,
        aspect_ratio: "4:5",
      });
      saveLocalDemoStore();
      renderImageStudio();
    }
    showToast(`已新增版位 KV-${nextIdx}`, "success");
  });

  document.querySelectorAll("[data-toggle-img-ref]").forEach((card) => {
    card.addEventListener("click", () => {
      const u = card.dataset.toggleImgRef;
      if (state.selectedRefUrls.includes(u)) {
        state.selectedRefUrls = state.selectedRefUrls.filter((x) => x !== u);
      } else {
        if (state.selectedRefUrls.length >= 4) state.selectedRefUrls.shift();
        state.selectedRefUrls.push(u);
      }
      renderImageStudio();
    });
  });

  document.getElementById("clearSelectedRefsBtn")?.addEventListener("click", () => {
    state.selectedRefUrls = [];
    renderImageStudio();
  });

  document.getElementById("fillDirectorImgPromptBtn")?.addEventListener("click", async () => {
    const slotId = document.getElementById("imgGenSlotSelect")?.value;
    const slot = projShots.find((s) => s.id === slotId) || projShots[0];
    const ratio = document.getElementById("imgGenRatioSelect")?.value || "4:5";
    try {
      if (state.cloudMode) {
        const res = await apiCall("/assist/plan", "POST", {
          sku_id: activeProj.sku_id || "WS-LIP-001",
          model_code: activeProj.model_id || "EU-03",
          campaign_type: "image",
          theme: slot?.title || activeProj.title,
          slot_count: 1,
          aspect_ratio: ratio,
        });
        if (res.slots?.[0]?.prompt) {
          document.getElementById("imgGenPromptInput").value = res.slots[0].prompt;
          showToast("AI 导演已生成合规摄影级 Prompt", "success");
          return;
        }
      }
      document.getElementById("imgGenPromptInput").value =
        `${ratio} luxury Oriental haute couture cosmetics editorial portrait of ${activeProj.model_id} holding ${sku?.code || "WS-LIP-001"} slender 3.93:1 warm ivory porcelain lipstick (#F4EBDE) with 12mm gold dome finial in warm 3200K travertine lighting, classic satin true-red lips, ARRI 85mm prime, no text.`;
      showToast("已填入望舒高定摄影级 Prompt 模板", "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  document.getElementById("imgPresetSelect")?.addEventListener("change", (e) => {
    const val = e.target.value;
    if (!val) return;
    const ta = document.getElementById("imgGenPromptInput");
    ta.value = ta.value.trim() ? `${ta.value.trim()} ${val}` : val;
    e.target.value = "";
    showToast("已插入望舒高频预设词", "info");
  });

  document.getElementById("submitImageGenBtn")?.addEventListener("click", async () => {
    const slotId = document.getElementById("imgGenSlotSelect")?.value;
    const providerId = document.getElementById("imgGenProviderSelect")?.value || "fal:flux-kontext-multi";
    const aspectRatio = document.getElementById("imgGenRatioSelect")?.value || "4:5";
    const count = Number(document.getElementById("imgGenCountSelect")?.value || 1);
    const prompt = document.getElementById("imgGenPromptInput")?.value.trim();
    const includeProduct = document.getElementById("imgIncludeSkuSpecChk")?.checked;
    const seedVal = document.getElementById("imgGenSeedInput")?.value.trim();

    if (providerId !== "fal:birefnet" && !prompt) {
      return showToast("请先输入提示词，或点击「✦ AI 导演自动写 Prompt」", "error");
    }
    if (state.selectedRefUrls.length === 0) {
      return showToast("请至少点选 1 张模特或 SKU 参考图", "error");
    }
    if (!state.cloudMode) {
      return showToast("静态演示模式：连接 Cloudflare Functions 后即可提交真实多图融合队列", "info");
    }

    const estCost = estimateClientCostUsd(providerId, { count });
    if (count > 1 && !window.confirm(`本次批量提交 ${count} 张图像任务至 ${providerId}，预估消耗 ${formatUsd(estCost)}，确认执行？`)) {
      return;
    }

    const btn = document.getElementById("submitImageGenBtn");
    btn.disabled = true;
    btn.textContent = "正在提交云端队列...";
    try {
      await apiCall("/generate", "POST", {
        provider_id: providerId,
        sku_id: activeProj.sku_id || "WS-LIP-001",
        project_id: activeProj.id,
        shot_id: slotId,
        image_urls: state.selectedRefUrls,
        prompt,
        aspect_ratio: aspectRatio,
        count,
        seed: seedVal ? Number(seedVal) : null,
        include_product: includeProduct,
        tweak_note: `[${providerId.split(":")[1]}] ${prompt.slice(0, 72)}`,
      });
      showToast(`已提交 ${count} 张图像任务（预估 ${formatUsd(estCost)}），完成后 Webhook 自动归档 R2`, "success");
      await refreshWorkspace(activeProj.id);
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "立即提交 AI 图像生成";
    }
  });

  // 合成器事件
  ["compBaseImgSelect", "compViSelect", "compViPosSelect", "compHeadlineInput", "compSubInput"].forEach((id) => {
    document.getElementById(id)?.addEventListener("change", () => {
      if (id === "compBaseImgSelect") state.compositorBaseUrl = document.getElementById(id).value;
      if (id === "compViSelect") state.compositorViKey = document.getElementById(id).value;
      drawViPosterPreview();
    });
  });

  document.getElementById("compScaleRange")?.addEventListener("input", (e) => {
    const lbl = document.getElementById("compScaleVal");
    if (lbl) lbl.textContent = `${e.target.value}%`;
    drawViPosterPreview();
  });

  document.getElementById("previewCompositorBtn")?.addEventListener("click", drawViPosterPreview);

  document.getElementById("uploadPosterR2Btn")?.addEventListener("click", async () => {
    if (!state.cloudMode) return showToast("请在云端模式下归档合成海报至 R2", "error");
    try {
      const canvas = document.getElementById("viPosterCanvas");
      const dataUrl = canvas.toDataURL("image/jpeg", 0.94);
      const baseOpt = document.getElementById("compBaseImgSelect")?.selectedOptions?.[0];
      const shotId = baseOpt?.dataset?.shotId || projShots[0]?.id;
      const sourceVarId = baseOpt?.dataset?.vid || "";
      const headline = document.getElementById("compHeadlineInput")?.value || "";

      const res = await apiCall("/images/upload-composited", "POST", {
        project_id: activeProj.id,
        shot_id: shotId,
        sku_id: activeProj.sku_id || "WS-LIP-001",
        source_variant_id: sourceVarId,
        data_url: dataUrl,
        note: `品牌 VI 落版定稿海报 (${state.compositorViKey}) · ${headline}`,
        lock_now: true,
      });
      showToast("成品落版海报已归档 R2、锁定定稿并同步 Notion DB 4", "success");
      window.open(res.r2_url, "_blank");
      await refreshWorkspace(activeProj.id);
    } catch (err) {
      showToast(`落版归档失败: ${err.message}`, "error");
    }
  });

  document.querySelectorAll("[data-send-to-compositor]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.compositorBaseUrl = btn.dataset.sendToCompositor;
      renderImageStudio();
      showToast("已载入右侧 VI 落版合成台", "info");
    });
  });

  document.querySelectorAll("[data-quick-util]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!state.cloudMode) return showToast("云端模式下支持一键 BiRefNet 抠图", "info");
      const vid = btn.dataset.vid;
      const providerId = btn.dataset.quickUtil;
      try {
        await apiCall("/generate", "POST", {
          provider_id: providerId,
          sku_id: activeProj.sku_id || "WS-LIP-001",
          project_id: activeProj.id,
          source_variant_id: vid,
          prompt: "Remove background cleanly",
        });
        showToast("已提交 BiRefNet 透明抠图任务", "success");
        await refreshWorkspace(activeProj.id);
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });
}

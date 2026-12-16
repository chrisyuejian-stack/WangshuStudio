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
  openStudioConfirm,
  openStudioForm,
  attachMediaHealthProbes,
  isMediaUrlKnownInvalid,
} from "../state.js";

function aspectClass(ar = "4:5") {
  if (ar === "1:1") return "aspect-1-1";
  if (ar === "16:9") return "aspect-16-9";
  if (ar === "9:16") return "aspect-9-16";
  return "aspect-4-5";
}

const ELIMINATED_MODEL_CODES = new Set(["EU-02", "AS-01", "AS-02"]);

function parseModelGazeTags(model) {
  if (!model) return {};
  const raw = model.gaze_tags ?? model.gaze_tags_json ?? null;
  if (!raw) return {};
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(raw) || {};
  } catch {
    return {};
  }
}

function inferLocalGazeTag(angleKey, url = "", explicitTag = "") {
  const explicit = String(explicitTag || "").trim();
  if (explicit === "off_camera" || explicit === "direct") return explicit;
  const hay = `${angleKey || ""} ${url || ""}`.toLowerCase();
  if (
    /(off_camera|off-camera|08_gaze_down|09_gaze_mirror_side|09_gaze_mirror|10_profile_candid|11_eyes_closed|gaze_down|mirror_side|profile_candid|eyes_closed|05_profile|profile_left|profile_right|06_macro|07_macro|macro_|candid|looking_away|side_gaze|非直视)/.test(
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

function inferLocalViewTag(asset) {
  const explicit = String(asset?.view_tag || "").trim();
  if (explicit === "packshot" || explicit === "lifestyle" || explicit === "live_plate") return explicit;
  const hay = [
    asset?.asset_role,
    asset?.asset_kind,
    asset?.sub_key,
    asset?.r2_key,
    asset?.r2_url,
    asset?.title,
    asset?.usage_note,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  if (/(live_plate|live-plate|footage|raw_plate|实拍底片|底片)/.test(hay)) return "live_plate";
  if (/(handheld|lifestyle|scale-ref|scale_ref|手持|生活比例|生活)/.test(hay)) return "lifestyle";
  return "packshot";
}

function gazeTagLabel(tag) {
  return tag === "off_camera" ? "非直视" : "直视定场";
}

function viewTagShortLabel(tag) {
  if (tag === "live_plate") return "实拍底片";
  if (tag === "lifestyle") return "生活比例";
  return "棚拍";
}

function viewTagBadgeClass(tag) {
  if (tag === "live_plate") return "ws-badge-crimson";
  if (tag === "lifestyle") return "ws-badge-ok";
  return "ws-badge-gold";
}

function sortRefCandidatesForSlot(candidates, activeSlot) {
  const preferOffCamera = (activeSlot?.gaze_mode || "off_camera") !== "direct";
  const modelRefs = candidates.filter((rc) => !rc.isSku);
  const skuRefs = candidates.filter((rc) => rc.isSku);
  modelRefs.sort((a, b) => {
    const aScore = preferOffCamera
      ? (a.gazeTag === "off_camera" ? 0 : 1)
      : (a.gazeTag === "direct" ? 0 : 1);
    const bScore = preferOffCamera
      ? (b.gazeTag === "off_camera" ? 0 : 1)
      : (b.gazeTag === "direct" ? 0 : 1);
    return aScore - bScore;
  });
  return [...modelRefs, ...skuRefs];
}

function renderRefPickerCardsHtml(candidates) {
  return candidates
    .map((rc) => {
      const invalid = isRefCandidateInvalid(rc);
      const sel = !invalid && state.selectedRefUrls.includes(rc.url);
      const badgeHtml = rc.isSku
        ? `<span class="ws-badge ${viewTagBadgeClass(rc.viewTag)}" style="position:absolute;top:4px;left:4px;z-index:2;font-size:9.5px;padding:1px 5px;backdrop-filter:blur(4px);">${escHtml(viewTagShortLabel(rc.viewTag))}</span>`
        : `<span class="ws-badge ${rc.gazeTag === "off_camera" ? "ws-badge-ok" : ""}" style="position:absolute;top:4px;left:4px;z-index:2;font-size:9.5px;padding:1px 5px;backdrop-filter:blur(4px);${rc.gazeTag === "off_camera" ? "" : "background:rgba(21,18,16,0.78);color:var(--ws-ivory-muted);border-color:rgba(244,235,222,0.18);"}">${escHtml(gazeTagLabel(rc.gazeTag))}</span>`;
      return `
        <div
          class="ref-pick-card ${sel ? "selected" : ""} ${invalid ? "is-invalid-media" : ""}"
          role="button"
          tabindex="0"
          aria-pressed="${sel ? "true" : "false"}"
          ${invalid ? 'aria-disabled="true" data-media-invalid="black"' : ""}
          data-toggle-img-ref="${escHtml(rc.url)}"
        >
          ${badgeHtml}
          <img
            src="${escHtml(toThumbUrl(rc.url, 480))}"
            alt="${escHtml(rc.label)}"
            data-health-probe="${escHtml(rc.url)}"
            data-deep-black-probe="1"
            loading="lazy"
            decoding="async"
          />
          ${invalid ? `<div class="ws-invalid-media-mask"><span class="ws-badge ws-badge-err">⚠ 素材无效 · 纯黑图</span></div>` : ""}
          <div class="ref-caption">${sel ? "✓ " : ""}${escHtml(rc.label)}</div>
        </div>`;
    })
    .join("");
}

function isRefCandidateInvalid(rc) {
  if (!rc || !rc.url) return true;
  if (rc.qcStatus === "black_frame") return true;
  if (isMediaUrlKnownInvalid(rc.url)) return true;
  return false;
}

function pickDefaultRefUrls(activeProj, refCandidates, activeSlot = null) {
  const valid = refCandidates.filter((rc) => !isRefCandidateInvalid(rc));
  if (valid.length === 0) return [];

  const targetModel = String(activeProj?.model_id || "").trim().toUpperCase();
  const preferOffCamera = (activeSlot?.gaze_mode || "off_camera") !== "direct";
  const modelRefs = valid.filter((rc) => !rc.isSku);
  const skuRefs = valid.filter((rc) => rc.isSku);

  const matchModel = (rc) => {
    if (!targetModel) return false;
    if (String(rc.modelCode || "").toUpperCase() === targetModel) return true;
    const hay = `${rc.label || ""} ${rc.subKey || ""} ${rc.url || ""}`.toUpperCase();
    return hay.includes(targetModel);
  };

  let pickedModel =
    (preferOffCamera ? modelRefs.find((rc) => matchModel(rc) && rc.gazeTag === "off_camera") : null) ||
    modelRefs.find((rc) => matchModel(rc) && rc.isPrimary) ||
    modelRefs.find((rc) => matchModel(rc)) ||
    modelRefs[0] ||
    null;

  const pickedSku = skuRefs[0] || null;

  const defaults = [];
  if (pickedModel?.url) defaults.push(pickedModel.url);
  if (pickedSku?.url && !defaults.includes(pickedSku.url)) defaults.push(pickedSku.url);
  if (defaults.length === 0 && valid[0]?.url) defaults.push(valid[0].url);
  return defaults;
}

function renderImageGeneratingCardHtml(job, compact = false) {
  const stText = job.status === "RUNNING" ? "云端生成中..." : "排队等待执行...";
  return `
    <div class="ws-generating-card" style="${compact ? "flex:0 0 154px;min-height:175px;padding:10px;" : ""}">
      <div class="flex-row justify-between flex-wrap" style="gap:4px;">
        <span class="ws-badge ws-badge-gold">${escHtml(job.engine || "AI 生图")}</span>
        <span class="ws-badge ws-badge-warn">${stText}</span>
      </div>
      <div class="ws-generating-bar"></div>
      <div class="text-xxs text-muted line-clamp-2">${escHtml(job.prompt || "正在生成高定候选视觉，完成后自动落库 R2...")}</div>
      <div class="text-xxs text-gold mono">${escHtml(job.shot_code || "")} · 自动轮询中</div>
    </div>`;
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
  const projActiveJobs = state.jobs.filter(
    (j) => j.project_id === activeProj.id && (j.status === "QUEUED" || j.status === "RUNNING")
  );
  const activeSlot = projShots.find((s) => s.id === state._imgSelectedSlotId) || projShots[0] || null;
  if (activeSlot) state._imgSelectedSlotId = activeSlot.id;

  const imageProviders = state.providers.filter(
    (p) => p.capability.startsWith("image.") && p.capability !== "image.inpaint"
  );
  const skuRefAssets = state.skuAssets.filter((a) => a.sku_id === (activeProj.sku_id || sku?.id || "WS-LIP-001"));
  const brandViList = state.skuAssets.filter((a) => a.sku_id === "GLOBAL_VI");

  // 收集可选参考图（在役签约模特各视角 + 当前 SKU 白底与手持参考）
  const rawRefCandidates = [];
  (state.models || [])
    .filter((m) => m && !ELIMINATED_MODEL_CODES.has(String(m.code || "").trim().toUpperCase()))
    .forEach((m) => {
      const gazeMap = parseModelGazeTags(m);
      if (m.primary_r2_url) {
        const explicitPrimary = gazeMap["00_master"] || gazeMap["primary"] || gazeMap[m.primary_r2_url] || "";
        rawRefCandidates.push({
          label: `模特 ${m.code} 主基准`,
          url: m.primary_r2_url,
          modelCode: m.code,
          subKey: "primary",
          isPrimary: true,
          isSku: false,
          qcStatus: m.qc_status || "",
          gazeTag: inferLocalGazeTag("primary", m.primary_r2_url, explicitPrimary),
        });
      }
      try {
        const angles = typeof m.angles_json === "string" ? JSON.parse(m.angles_json || "{}") : m.angles_json || {};
        Object.entries(angles).forEach(([ak, u]) => {
          const urlStr = typeof u === "string" ? u : u?.r2_url;
          const qcStatus = typeof u === "object" && u ? u.qc_status || "" : "";
          const explicitAngle =
            gazeMap[ak] ||
            (urlStr ? gazeMap[urlStr] : "") ||
            (typeof u === "object" && u ? u.gaze_tag || "" : "");
          const gazeTag = inferLocalGazeTag(ak, urlStr, explicitAngle);
          if (!urlStr) return;
          const existing = rawRefCandidates.find((x) => x.url === urlStr);
          if (existing) {
            if (explicitAngle) existing.gazeTag = gazeTag;
            return;
          }
          rawRefCandidates.push({
            label: `${m.code} · ${ak}`,
            url: urlStr,
            modelCode: m.code,
            subKey: ak,
            isPrimary: false,
            isSku: false,
            qcStatus,
            gazeTag,
          });
        });
      } catch {}
    });
  skuRefAssets.forEach((a) => {
    if (a.r2_url && !rawRefCandidates.some((x) => x.url === a.r2_url)) {
      rawRefCandidates.push({
        label: `SKU · ${a.title.slice(0, 14)}`,
        url: a.r2_url,
        modelCode: "",
        subKey: a.sub_key || a.asset_role || "",
        isPrimary: false,
        isSku: true,
        qcStatus: a.qc_status || "",
        viewTag: inferLocalViewTag(a),
      });
    }
  });

  const refCandidates = sortRefCandidatesForSlot(rawRefCandidates, activeSlot);
  const preferOffCamera = (activeSlot?.gaze_mode || "off_camera") !== "direct";

  // 剔除已知无效/纯黑参考图；未选择时按 activeProj.model_id 精准匹配默认参考图
  state.selectedRefUrls = (state.selectedRefUrls || []).filter((u) => {
    if (isMediaUrlKnownInvalid(u)) return false;
    const hit = refCandidates.find((rc) => rc.url === u);
    return !hit || hit.qcStatus !== "black_frame";
  });
  if (state.selectedRefUrls.length === 0 && !state._imgRefsManuallyCleared) {
    state.selectedRefUrls = pickDefaultRefUrls(activeProj, refCandidates, activeSlot);
  }
  if (!state.compositorBaseUrl && projVars[0]) {
    state.compositorBaseUrl = (projVars.find((v) => v.status === "locked") || projVars[0]).r2_url;
  }

  // 4 步流程进度与动态主引导 CTA
  const totalSlots = projShots.length;
  const slotsWithVars = projShots.filter((s) => projVars.some((v) => v.shot_id === s.id)).length;
  const lockedSlots = projShots.filter((s) => projVars.some((v) => v.shot_id === s.id && v.status === "locked")).length;

  const step1Done = totalSlots > 0;
  const step2Done = totalSlots > 0 && slotsWithVars === totalSlots;
  const step3Done = totalSlots > 0 && lockedSlots === totalSlots;
  const step4Active = lockedSlots > 0;

  const firstEmptySlot = projShots.find((s) => !projVars.some((v) => v.shot_id === s.id)) || null;
  const firstUnlockedSlot = projShots.find((s) => {
    const sv = projVars.filter((v) => v.shot_id === s.id);
    return sv.length > 0 && !sv.some((v) => v.status === "locked");
  }) || null;
  const firstUnlockedVar = firstUnlockedSlot
    ? projVars.filter((v) => v.shot_id === firstUnlockedSlot.id).sort((a, b) => b.version - a.version)[0] || null
    : null;

  let stepperCtaLabel = "下一步：前往 VI 落版归档 →";
  let stepperCtaMode = "compositor";
  let stepperCtaTarget = "";
  if (totalSlots === 0) {
    stepperCtaLabel = "下一步：+ 新增首个平面版位";
    stepperCtaMode = "add_slot";
  } else if (firstEmptySlot) {
    stepperCtaLabel = `下一步：为 ${firstEmptySlot.code} 融合生图 →`;
    stepperCtaMode = "generate";
    stepperCtaTarget = firstEmptySlot.id;
  } else if (firstUnlockedVar) {
    stepperCtaLabel = `下一步：审片定稿 (${firstUnlockedSlot.code}) →`;
    stepperCtaMode = "review";
    stepperCtaTarget = firstUnlockedVar.id;
  }

  const isCompactMode = state.imageViewMode === "compact";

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

      <!-- 4 步引导流程条 + 动态主 CTA -->
      <div class="ws-workflow-stepper">
        <div class="ws-stepper-steps">
          <span class="ws-step-pill ${step1Done ? "is-done" : "is-active"}">${step1Done ? "✓ " : "1. "}版位规划 (${totalSlots})</span>
          <span class="ws-step-sep">→</span>
          <span class="ws-step-pill ${step2Done ? "is-done" : step1Done ? "is-active" : ""}">${step2Done ? "✓ " : "2. "}参考融合生图 (${slotsWithVars}/${totalSlots})</span>
          <span class="ws-step-sep">→</span>
          <span class="ws-step-pill ${step3Done ? "is-done" : step2Done || slotsWithVars > 0 ? "is-active" : ""}">${step3Done ? "✓ " : "3. "}审片定稿 (${lockedSlots}/${totalSlots})</span>
          <span class="ws-step-sep">→</span>
          <span class="ws-step-pill ${step4Active ? "is-active" : ""}">4. VI 落版归档</span>
        </div>
        <button
          type="button"
          class="ws-btn ws-btn-gold ws-btn-sm"
          id="imgStepperNextCta"
          data-cta-mode="${escHtml(stepperCtaMode)}"
          data-cta-target="${escHtml(stepperCtaTarget)}"
        >${escHtml(stepperCtaLabel)}</button>
      </div>

      <!-- 双栏创作台：左 多参考图 AI 融合生图台 | 右 品牌透明 VI 落版海报合成器 -->
      <div class="ws-grid-2">
        <!-- 左：人货同框多图融合生成器 -->
        <div class="ws-panel stack-md" id="imgMultiRefPanel">
          <div>
            <h3 style="font-size:16px;" class="text-gold">① 多参考图融合 & 平面视觉生成器</h3>
            <p class="text-xs text-muted">点选下方 1~4 张参考图（如「模特锁脸图 + SKU 手持比例参考图」），一键调用 Flux Kontext Multi 融合生成高定大片，或执行抠透明底 / 4K 放大。</p>
          </div>

          <div class="ws-grid-3">
            <div>
              <label class="ws-label">目标版位</label>
              <select id="imgGenSlotSelect" class="ws-select">
                ${projShots
                  .map(
                    (s) =>
                      `<option value="${escHtml(s.id)}" ${activeSlot && s.id === activeSlot.id ? "selected" : ""}>${escHtml(s.code)} · ${escHtml(s.title.slice(0, 16))}</option>`
                  )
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
            <div class="flex-row justify-between flex-wrap" style="margin-bottom:6px;gap:6px;">
              <div class="flex-row flex-wrap" style="gap:6px;">
                <span class="ws-label" style="margin:0;">点选参考锚点图（已选 ${state.selectedRefUrls.length} / 4 张 · 匹配模特 ${escHtml(activeProj.model_id || "EU-03")}）：</span>
                <span id="imgRefGazeHintBadge" class="ws-badge ${preferOffCamera ? "ws-badge-ok" : ""}" style="font-size:10px;padding:1px 6px;">${preferOffCamera ? "✦ 非直视优先排序" : "◎ 直视定场版位"}</span>
              </div>
              <button type="button" class="text-xxs text-gold" style="background:none;border:none;cursor:pointer;" id="clearSelectedRefsBtn">清空重选</button>
            </div>
            <div id="imgRefPickerGrid" class="ws-grid-5" style="max-height:225px;overflow-y:auto;padding:2px;">
              ${renderRefPickerCardsHtml(refCandidates)}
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
        <div class="ws-panel stack-md" id="imgViCompositorPanel">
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

      <!-- 下方：各平面版位版本树画廊（支持卡片视图 ⇄ 紧凑横排切换） -->
      <div class="stack-md">
        <div class="flex-row justify-between flex-wrap" style="gap:10px;">
          <div class="flex-row flex-wrap" style="gap:8px;">
            <h3 style="font-size:15.5px;margin:0;" class="text-gold">平面版位与候选版本画廊</h3>
            <span class="ws-badge">${projShots.length} 个版位 · ${projVars.length} 个版本</span>
            ${projActiveJobs.length > 0 ? `<span class="ws-badge ws-badge-warn">⚡ ${projActiveJobs.length} 个任务生成中</span>` : ""}
          </div>
          <div class="nav-tabs" style="padding:3px;">
            <button type="button" data-img-view-mode="cards" class="nav-tab-btn ${!isCompactMode ? "active" : ""}" style="padding:5px 11px;font-size:12px;">卡片视图</button>
            <button type="button" data-img-view-mode="compact" class="nav-tab-btn ${isCompactMode ? "active" : ""}" style="padding:5px 11px;font-size:12px;">紧凑横排</button>
          </div>
        </div>

        ${
          projShots.length === 0
            ? `<div class="ws-panel text-xs text-muted" style="text-align:center;padding:32px;">当前企划尚无平面版位，请点击右上角「+ 新增平面版位」开始规划。</div>`
            : projShots
                .map((slot) => {
                  const vars = projVars.filter((v) => v.shot_id === slot.id).sort((a, b) => b.version - a.version);
                  const locked = vars.find((v) => v.status === "locked");
                  const slotJobs = projActiveJobs.filter(
                    (j) => j.shot_id === slot.id || (!j.shot_id && j.shot_code === slot.code)
                  );

                  if (isCompactMode) {
                    return `
                      <div class="ws-filmstrip-row" data-image-slot-row="${escHtml(slot.id)}">
                        <div class="stack-sm">
                          <div class="flex-row flex-wrap" style="gap:5px;">
                            <span class="ws-badge ws-badge-gold">${escHtml(slot.code)}</span>
                            <span class="ws-badge">${escHtml(slot.aspect_ratio || activeProj.aspect_ratio || "4:5")}</span>
                            ${locked ? `<span class="ws-badge ws-badge-ok">✓ 已定稿 v${locked.version}</span>` : `<span class="ws-badge ws-badge-warn">待定稿</span>`}
                          </div>
                          <div style="font-weight:600;font-size:13.5px;">${escHtml(slot.title)}</div>
                          <div class="text-xxs text-muted">${escHtml(slot.lip_state || "")}${slot.include_product ? ` · 含 ${escHtml(activeProj.sku_id)}` : ""}</div>
                          <div class="flex-row flex-wrap" style="gap:6px;margin-top:4px;">
                            <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-delete-image-slot="${escHtml(slot.id)}" data-slot-code="${escHtml(slot.code)}" data-slot-title="${escHtml(slot.title)}" style="color:var(--ws-rose);padding:3px 8px;">删除版位</button>
                          </div>
                        </div>

                        <div class="ws-filmstrip-track">
                          ${slotJobs.map((j) => renderImageGeneratingCardHtml(j, true)).join("")}
                          ${
                            vars.length === 0 && slotJobs.length === 0
                              ? `<div class="text-xs text-muted" style="padding:20px 10px;">尚无生成版本，可在上方选择「${escHtml(slot.code)}」提交生图。</div>`
                              : vars
                                  .map((v) => {
                                    const st = statusMeta(v.status);
                                    const isAlpha = v.media_type === "transparent_png";
                                    return `
                                      <div class="ws-filmstrip-tile ${v.status === "locked" ? "is-locked" : ""}">
                                        <div class="ws-filmstrip-tile-thumb ${isAlpha ? "alpha-checker contain-mode" : ""}" style="cursor:pointer;" data-open-drawer="${escHtml(v.id)}">
                                          <img src="${escHtml(toThumbUrl(v.r2_url, 320))}" alt="${escHtml(v.shot_code)}" data-health-probe="${escHtml(v.r2_url)}" loading="lazy" decoding="async" />
                                          <div class="media-overlay-top" style="padding:4px;">
                                            <span class="ws-badge" style="background:rgba(0,0,0,0.75);color:#fff;font-size:10px;padding:1px 5px;">v${v.version}</span>
                                            <span class="ws-badge ${st.cls}" style="font-size:10px;padding:1px 5px;">${st.label}</span>
                                          </div>
                                        </div>
                                        <div style="padding:6px;display:flex;flex-direction:column;gap:5px;">
                                          <div class="flex-row justify-between" style="gap:4px;">
                                            <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" style="padding:2px 6px;font-size:10.5px;flex:1;" data-quick-lock="${escHtml(v.id)}">✓ 锁定</button>
                                            <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" style="padding:2px 6px;font-size:10.5px;" data-send-to-compositor="${escHtml(v.r2_url)}" title="送入 VI 落版台">VI</button>
                                          </div>
                                        </div>
                                      </div>`;
                                  })
                                  .join("")
                          }
                        </div>
                      </div>`;
                  }

                  return `
                    <div class="ws-panel stack-md" data-image-slot-row="${escHtml(slot.id)}">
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
                        <div class="flex-row flex-wrap" style="gap:8px;">
                          ${locked ? `<span class="ws-badge ws-badge-ok">✓ 已定稿 v${locked.version}</span>` : `<span class="ws-badge ws-badge-warn">待选定终稿</span>`}
                          <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-delete-image-slot="${escHtml(slot.id)}" data-slot-code="${escHtml(slot.code)}" data-slot-title="${escHtml(slot.title)}" style="color:var(--ws-rose);">删除版位</button>
                        </div>
                      </div>

                      ${
                        vars.length === 0 && slotJobs.length === 0
                          ? `<div class="text-xs text-muted" style="padding:18px 0;text-align:center;">该版位尚无生成记录，可在左上方选择「${escHtml(slot.code)}」提交多图融合生成。</div>`
                          : `<div class="ws-grid-4">
                              ${slotJobs.map((j) => renderImageGeneratingCardHtml(j, false)).join("")}
                              ${vars
                                .map((v) => {
                                  const st = statusMeta(v.status);
                                  const isAlpha = v.media_type === "transparent_png";
                                  return `
                                    <div class="media-card ${v.status === "locked" ? "is-locked" : ""}">
                                      <div class="media-thumb-wrap ${aspectClass(v.aspect_ratio || slot.aspect_ratio)} ${isAlpha ? "alpha-checker contain-mode" : ""}" style="cursor:pointer;" data-open-drawer="${escHtml(v.id)}">
                                        <img src="${escHtml(toThumbUrl(v.r2_url, 480))}" alt="${escHtml(v.shot_code)}" data-health-probe="${escHtml(v.r2_url)}" loading="lazy" decoding="async" />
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
                .join("")
        }
      </div>
    </div>
  `;

  bindImageStudioEvents(activeProj, sku, projShots, refCandidates);
  attachMediaHealthProbes(host);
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

function bindImageStudioEvents(activeProj, sku, projShots, refCandidates = []) {
  document.getElementById("imgCampaignSelect")?.addEventListener("change", async (e) => {
    state.activeImageProjectId = e.target.value;
    state._imgSelectedSlotId = "";
    state.selectedRefUrls = [];
    state._imgRefsManuallyCleared = false;
    state.compositorBaseUrl = "";
    await refreshWorkspace(e.target.value);
    state.syncUrlHash?.();
  });

  // 4 步流程动态主 CTA
  document.getElementById("imgStepperNextCta")?.addEventListener("click", (e) => {
    const btn = e.currentTarget;
    const mode = btn.dataset.ctaMode;
    const target = btn.dataset.ctaTarget;
    if (mode === "add_slot") {
      document.getElementById("addImageSlotBtn")?.click();
    } else if (mode === "generate") {
      const sel = document.getElementById("imgGenSlotSelect");
      if (sel && target) {
        sel.value = target;
        sel.dispatchEvent(new Event("change"));
      }
      document.getElementById("imgMultiRefPanel")?.scrollIntoView({ behavior: "smooth", block: "start" });
      setTimeout(() => document.getElementById("imgGenPromptInput")?.focus(), 250);
    } else if (mode === "review" && target) {
      const openEl = document.querySelector(`#viewImageStudio [data-open-drawer="${CSS.escape(target)}"]`);
      if (openEl) {
        openEl.click();
      } else {
        document.querySelector(`[data-image-slot-row]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    } else {
      document.getElementById("imgViCompositorPanel")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });

  // 卡片视图 ⇄ 紧凑横排切换
  document.querySelectorAll("[data-img-view-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.imgViewMode === "compact" ? "compact" : "cards";
      if (state.imageViewMode === mode) return;
      state.imageViewMode = mode;
      renderImageStudio();
    });
  });

  document.getElementById("addImageSlotBtn")?.addEventListener("click", async () => {
    const nextIdx = projShots.length + 1;
    const form = await openStudioForm({
      title: "新增平面广告版位",
      description: "规划新的平面 KV、电商主图或高定静物版位，创建后可直接融合生图并归档至 R2。",
      submitText: "创建版位",
      fields: [
        {
          name: "code",
          label: "版位编号",
          type: "text",
          value: `KV-${nextIdx}`,
          placeholder: `例如：KV-${nextIdx}`,
          required: true,
        },
        {
          name: "title",
          label: "版位名称",
          type: "text",
          value: `版位 ${nextIdx} · 高定补充视觉`,
          placeholder: "例如：电商白底细节图 / 4:5 节日礼赠海报",
          required: true,
        },
        {
          name: "aspect_ratio",
          label: "画幅比例",
          type: "select",
          value: activeProj.aspect_ratio || "4:5",
          options: [
            { value: "4:5", label: "4:5 竖版海报" },
            { value: "9:16", label: "9:16 竖屏全幅" },
            { value: "1:1", label: "1:1 电商方图" },
            { value: "16:9", label: "16:9 横幅 Banner" },
          ],
        },
        {
          name: "lip_state",
          label: "唇妆 / 质地状态",
          type: "text",
          value: sku?.hero_shade || "经典缎光正红（涂后）",
        },
        {
          name: "include_product",
          label: `含 ${sku?.code || activeProj.sku_id || "WS-LIP-001"} 产品出镜（自动注入 3.93:1 物理规格）`,
          type: "checkbox",
          value: true,
        },
      ],
    });
    if (!form) return;
    const slotCode = form.code || `KV-${nextIdx}`;
    try {
      if (state.cloudMode) {
        await apiCall("/shots/upsert", "POST", {
          project_id: activeProj.id,
          code: slotCode,
          title: form.title,
          lip_state: form.lip_state || sku?.hero_shade || "经典缎光正红（涂后）",
          include_product: form.include_product ? 1 : 0,
          aspect_ratio: form.aspect_ratio || activeProj.aspect_ratio || "4:5",
        });
        await refreshWorkspace(activeProj.id);
      } else {
        state.shots.push({
          id: `${activeProj.id}_${slotCode}_${Date.now().toString(36)}`,
          project_id: activeProj.id,
          code: slotCode,
          sort_order: nextIdx,
          title: form.title,
          lip_state: form.lip_state || "经典缎光正红",
          include_product: form.include_product ? 1 : 0,
          aspect_ratio: form.aspect_ratio || activeProj.aspect_ratio || "4:5",
        });
        saveLocalDemoStore();
        renderImageStudio();
      }
      showToast(`已新增版位 ${slotCode}`, "success");
    } catch (err) {
      showToast(err.message || "新增版位失败", "error");
    }
  });

  // 删除版位（站内确认弹窗 -> POST /api/shots/delete）
  document.querySelectorAll("[data-delete-image-slot]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const shotId = btn.dataset.deleteImageSlot;
      const code = btn.dataset.slotCode || "";
      const title = btn.dataset.slotTitle || "";
      const confirmed = await openStudioConfirm({
        title: "确认删除平面版位",
        message: `确定删除版位「${code}${title ? ` · ${title}` : ""}」及其关联的所有候选版本吗？此操作不可撤销。`,
        confirmText: "确认删除",
        tone: "crimson",
      });
      if (!confirmed) return;

      try {
        if (state.cloudMode) {
          await apiCall("/shots/delete", "POST", { shot_id: shotId });
          await refreshWorkspace(activeProj.id);
        } else {
          state.shots = state.shots.filter((s) => s.id !== shotId);
          state.variants = state.variants.filter((v) => v.shot_id !== shotId);
          saveLocalDemoStore();
          renderImageStudio();
        }
        showToast(`已删除版位 ${code || shotId}`, "info");
      } catch (err) {
        showToast(err.message || "删除版位失败", "error");
      }
    });
  });

  const handleToggleRefCard = (card) => {
    const u = card.dataset.toggleImgRef;
    const rc = refCandidates.find((x) => x.url === u);
    if (
      card.classList.contains("is-invalid-media") ||
      Boolean(card.dataset.mediaInvalid) ||
      isMediaUrlKnownInvalid(u) ||
      rc?.qcStatus === "black_frame"
    ) {
      showToast("该素材检测为无效/纯黑图，已禁止选作生成参考", "error");
      return;
    }
    state._imgRefsManuallyCleared = false;
    if (state.selectedRefUrls.includes(u)) {
      state.selectedRefUrls = state.selectedRefUrls.filter((x) => x !== u);
      if (state.selectedRefUrls.length === 0) state._imgRefsManuallyCleared = true;
    } else {
      if (state.selectedRefUrls.length >= 4) state.selectedRefUrls.shift();
      state.selectedRefUrls.push(u);
    }
    renderImageStudio();
  };

  const bindRefPickerCards = () => {
    document.querySelectorAll("#imgRefPickerGrid [data-toggle-img-ref]").forEach((card) => {
      card.addEventListener("click", () => handleToggleRefCard(card));
      card.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          handleToggleRefCard(card);
        }
      });
    });
  };
  bindRefPickerCards();

  document.getElementById("imgGenSlotSelect")?.addEventListener("change", (e) => {
    const slotId = e.target.value;
    state._imgSelectedSlotId = slotId;
    const slot = projShots.find((s) => s.id === slotId) || null;
    const sorted = sortRefCandidatesForSlot(refCandidates, slot);
    const preferOff = (slot?.gaze_mode || "off_camera") !== "direct";
    const grid = document.getElementById("imgRefPickerGrid");
    if (grid) {
      grid.innerHTML = renderRefPickerCardsHtml(sorted);
      bindRefPickerCards();
      attachMediaHealthProbes(grid);
    }
    const hint = document.getElementById("imgRefGazeHintBadge");
    if (hint) {
      hint.className = `ws-badge ${preferOff ? "ws-badge-ok" : ""}`;
      hint.textContent = preferOff ? "✦ 非直视优先排序" : "◎ 直视定场版位";
    }
  });

  document.getElementById("clearSelectedRefsBtn")?.addEventListener("click", () => {
    state.selectedRefUrls = [];
    state._imgRefsManuallyCleared = true;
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

    // 提交前二次校验并剔除任何无效/纯黑参考图
    const invalidDomUrls = new Set(
      Array.from(document.querySelectorAll("#viewImageStudio .ref-pick-card.is-invalid-media"))
        .map((el) => el.dataset.toggleImgRef)
        .filter(Boolean)
    );
    const beforeCount = state.selectedRefUrls.length;
    const validRefUrls = state.selectedRefUrls.filter((u) => {
      if (isMediaUrlKnownInvalid(u) || invalidDomUrls.has(u)) return false;
      const rc = refCandidates.find((x) => x.url === u);
      return !rc || rc.qcStatus !== "black_frame";
    });
    if (validRefUrls.length !== beforeCount) {
      state.selectedRefUrls = validRefUrls;
      showToast("已自动拦截并剔除无效/纯黑参考图，请确认剩余参考图后再提交", "error");
      renderImageStudio();
      return;
    }

    if (validRefUrls.length === 0) {
      return showToast("请至少点选 1 张有效的模特或 SKU 参考图", "error");
    }
    if (!state.cloudMode) {
      return showToast("静态演示模式：连接 Cloudflare Functions 后即可提交真实多图融合队列", "info");
    }

    const estCost = estimateClientCostUsd(providerId, { count });
    if (count > 1) {
      const ok = await openStudioConfirm({
        title: "批量图像生成费用确认",
        message: `本次批量提交 ${count} 张图像任务至 ${providerId}，预估消耗 ${formatUsd(estCost)}，确认执行？`,
        confirmText: "确认提交",
        tone: "crimson",
      });
      if (!ok) return;
    }

    const btn = document.getElementById("submitImageGenBtn");
    btn.disabled = true;
    btn.textContent = "正在提交云端队列...";
    try {
      const res = await apiCall("/generate", "POST", {
        provider_id: providerId,
        sku_id: activeProj.sku_id || "WS-LIP-001",
        project_id: activeProj.id,
        shot_id: slotId,
        image_urls: validRefUrls,
        prompt,
        aspect_ratio: aspectRatio,
        count,
        seed: seedVal ? Number(seedVal) : null,
        include_product: includeProduct,
        tweak_note: `[${providerId.split(":")[1]}] ${prompt.slice(0, 72)}`,
      });
      if (res && res.gaze_warning) {
        showToast(res.gaze_warning, "warn");
      }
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
        const res = await apiCall("/generate", "POST", {
          provider_id: providerId,
          sku_id: activeProj.sku_id || "WS-LIP-001",
          project_id: activeProj.id,
          source_variant_id: vid,
          prompt: "Remove background cleanly",
        });
        if (res && res.gaze_warning) {
          showToast(res.gaze_warning, "warn");
        }
        showToast("已提交 BiRefNet 透明抠图任务", "success");
        await refreshWorkspace(activeProj.id);
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });
}

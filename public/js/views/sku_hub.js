/**
 * 望舒 WangShu Creative OS v3.0 — 工作区 1：SKU 产品指挥舱 (SKU Digital Twin & Campaign Hub)
 */

import {
  state,
  escHtml,
  getActiveSku,
  getSkuProjects,
  toThumbUrl,
  attachMediaHealthProbes,
  isMediaUrlKnownInvalid,
  apiCall,
  showToast,
  saveLocalDemoStore,
} from "../state.js";

const ELIMINATED_MODEL_CODES = new Set(["EU-02", "AS-01", "AS-02"]);

function inferLocalViewTag(asset) {
  const explicit = String(asset?.view_tag || "").trim();
  if (explicit === "packshot" || explicit === "lifestyle" || explicit === "live_plate") {
    return explicit;
  }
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
  if (/(live_plate|live-plate|footage|raw_plate|实拍底片|底片)/.test(hay)) {
    return "live_plate";
  }
  if (/(handheld|lifestyle|scale-ref|scale_ref|手持|生活比例|生活)/.test(hay)) {
    return "lifestyle";
  }
  return "packshot";
}

function viewTagLabel(tag) {
  if (tag === "lifestyle") return "生活比例";
  if (tag === "live_plate") return "实拍底片";
  return "棚拍正视";
}

function viewTagBadgeClass(tag) {
  if (tag === "lifestyle") return "ws-badge-ok";
  if (tag === "live_plate") return "ws-badge-crimson";
  return "ws-badge-gold";
}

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
  if (explicit === "off_camera" || explicit === "direct") {
    return explicit;
  }
  const hay = `${angleKey || ""} ${url || ""}`.toLowerCase();
  if (
    /(off_camera|off-camera|08_gaze_down|09_gaze_mirror|10_profile_candid|11_eyes_closed|gaze_down|gaze_mirror|mirror_side|profile_candid|eyes_closed|05_profile|profile_left|profile_right|06_macro|07_macro|macro_|candid|looking_away|side_gaze|非直视)/.test(
      hay
    )
  ) {
    return "off_camera";
  }
  if (/(direct|01_front|02_3quarter|03_3quarter|04_halfbody|00_master|front|直视)/.test(hay)) {
    return "direct";
  }
  return "direct";
}

function gazeTagLabel(tag) {
  return tag === "off_camera" ? "非直视" : "直视定场";
}

function bindSkuHubV45Events(host) {
  if (!host || host.dataset.v45Bound) return;
  host.dataset.v45Bound = "1";

  host.addEventListener("change", async (e) => {
    const sel = e.target.closest("select[data-sku-view-tag]");
    if (!sel) return;
    const assetId = sel.dataset.skuViewTag;
    const viewTag = sel.value;
    if (!assetId || !["packshot", "lifestyle", "live_plate"].includes(viewTag)) return;

    sel.disabled = true;
    try {
      if (state.cloudMode) {
        await apiCall("/assets/semantic-tag", "POST", {
          target: "sku_asset",
          id: assetId,
          view_tag: viewTag,
        });
      }
      const targetAsset = (state.skuAssets || []).find((a) => String(a.id) === String(assetId));
      if (targetAsset) {
        targetAsset.view_tag = viewTag;
      }
      if (!state.cloudMode) saveLocalDemoStore();
      showToast(`已更新产品视角标签为「${viewTagLabel(viewTag)}」`, "success");
      renderSkuHub();
    } catch (err) {
      showToast(err.message || "更新产品视角标签失败", "error");
      renderSkuHub();
    }
  });

  host.addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-toggle-model-gaze]");
    if (!btn) return;
    const modelCode = btn.dataset.modelCode;
    const angleKey = btn.dataset.angleKey;
    const nextGaze = btn.dataset.nextGaze;
    if (!modelCode || !angleKey || !["off_camera", "direct"].includes(nextGaze)) return;

    btn.disabled = true;
    const prevText = btn.textContent;
    btn.textContent = "保存中...";
    try {
      if (state.cloudMode) {
        await apiCall("/assets/semantic-tag", "POST", {
          target: "model_angle",
          model_code: modelCode,
          angle_key: angleKey,
          gaze_tag: nextGaze,
        });
      }
      const model = (state.models || []).find(
        (m) => String(m.code || "").toUpperCase() === String(modelCode).toUpperCase()
      );
      if (model) {
        const nextMap = { ...parseModelGazeTags(model), [angleKey]: nextGaze };
        if (btn.dataset.angleUrl && nextMap[btn.dataset.angleUrl]) {
          nextMap[btn.dataset.angleUrl] = nextGaze;
        }
        model.gaze_tags = nextMap;
      }
      if (!state.cloudMode) saveLocalDemoStore();
      showToast(`${modelCode} · ${angleKey} 已标记为「${gazeTagLabel(nextGaze)}」`, "success");
      renderSkuHub();
    } catch (err) {
      btn.disabled = false;
      btn.textContent = prevText;
      showToast(err.message || "更新模特眼神标签失败", "error");
    }
  });
}

export function renderSkuHub() {
  const host = document.getElementById("viewSkuHub");
  if (!host) return;
  bindSkuHubV45Events(host);

  const sku = getActiveSku();
  if (!sku) {
    host.innerHTML = `<div class="ws-panel text-muted">尚未创建 SKU，请点击右上角「+ 新建 SKU」初始化产品档案。</div>`;
    return;
  }

  let specs = {};
  let shades = [];
  try { specs = JSON.parse(sku.specs_json || "{}"); } catch {}
  try { shades = JSON.parse(sku.shades_json || "[]"); } catch {}

  const packshots = state.skuAssets.filter((a) => a.sku_id === sku.id && a.asset_role === "packshot");
  const handhelds = state.skuAssets.filter((a) => a.sku_id === sku.id && a.asset_role === "handheld_ref");
  const extraAssets = state.skuAssets.filter((a) => a.sku_id === sku.id && !["packshot", "handheld_ref"].includes(a.asset_role));
  const brandVi = state.skuAssets.filter((a) => a.sku_id === "GLOBAL_VI");

  const imgCampaigns = getSkuProjects("image");
  const vidCampaigns = getSkuProjects("video");

  const specLabels = {
    shell_material: "外壳材质与色值",
    shell_size_mm: "管身尺寸",
    top_finial_mm: "顶部旋钮",
    total_height_mm: "闭合总高",
    slender_ratio: "建筑比例",
    inner_structure: "抽拉内管结构",
    front_craft: "正面丝印工艺",
  };

  const heroCoverUrl = sku.cover_r2_url || packshots[0]?.r2_url || "";

  host.innerHTML = `
    <div class="stack-lg">
      <!-- 1. SKU 数字孪生主档案卡 -->
      <div class="ws-panel">
        <div class="sku-hero-grid">
          <div class="media-card">
            <div class="media-thumb-wrap aspect-4-5 contain-mode alpha-checker">
              <img src="${escHtml(heroCoverUrl)}" alt="${escHtml(sku.code)}" ${heroCoverUrl ? `data-health-probe="${escHtml(heroCoverUrl)}"` : ""} />
              <div class="media-overlay-top">
                <span class="ws-badge ws-badge-gold">${escHtml(sku.code)}</span>
                <span class="ws-badge ws-badge-ok">${escHtml(sku.status || "在售主力")}</span>
              </div>
            </div>
          </div>

          <div class="stack-md">
            <div class="flex-row justify-between flex-wrap">
              <div>
                <div class="flex-row flex-wrap">
                  <span class="ws-badge ws-badge-gold">${escHtml(sku.category || "彩妆单品")}</span>
                  ${sku.hero_shade ? `<span class="ws-badge ws-badge-crimson">主打色号：${escHtml(sku.hero_shade)}</span>` : ""}
                  ${sku.notion_url ? `<a href="${escHtml(sku.notion_url)}" target="_blank" rel="noopener" class="text-xs">Notion 产品页 ↗</a>` : ""}
                </div>
                <h2 style="font-size:22px;margin-top:6px;">${escHtml(sku.name_zh)}</h2>
                ${sku.name_ru ? `<div class="text-xs text-muted" style="margin-top:2px;">RU: ${escHtml(sku.name_ru)}</div>` : ""}
              </div>

              <div class="flex-row flex-wrap">
                <button type="button" class="ws-btn ws-btn-surface" data-edit-sku="${escHtml(sku.id)}">✎ 编辑 SKU 规格 / 同步 Notion</button>
                <button type="button" class="ws-btn ws-btn-gold" data-open-new-campaign="image">+ 新建广告企划</button>
              </div>
            </div>

            <!-- 物理参数表 -->
            <div class="ws-grid-kpi">
              ${Object.entries(specs)
                .map(
                  ([k, v]) => `
                  <div class="ws-panel-subtle">
                    <div class="text-xxs text-muted">${escHtml(specLabels[k] || k)}</div>
                    <div class="text-xs" style="margin-top:3px;font-weight:600;color:var(--ws-ivory);">${escHtml(v)}</div>
                  </div>`
                )
                .join("")}
            </div>

            <!-- 色号与妆效状态锚点 -->
            ${
              shades.length
                ? `<div class="flex-row flex-wrap">
                    <span class="text-xs text-muted">色号 / 妆效对照锚点：</span>
                    ${shades
                      .map(
                        (sh) => `
                        <span class="ws-badge" style="padding:4px 10px;">
                          <span style="width:10px;height:10px;border-radius:999px;background:${escHtml(sh.hex || "#9E1B24")};display:inline-block;"></span>
                          <span>${escHtml(sh.code)} · ${escHtml(sh.name)}</span>
                        </span>`
                      )
                      .join("")}
                  </div>`
                : ""
            }

            <!-- AI 生成强制注入的物理 Prompt 锁 -->
            <div class="ws-panel-subtle">
              <div class="flex-row justify-between">
                <span class="text-xs text-gold" style="font-weight:600;">AI 物理结构与比例锚点词（勾选「含产品出镜」时自动注入所有生图引擎）</span>
                <span class="text-xxs text-muted">防口红变形 / 防廉价亚克力误绘</span>
              </div>
              <p class="text-xs mono text-muted" style="margin-top:6px;word-break:break-word;">${escHtml(sku.prompt_anchor || "尚未配置物理锚点词")}</p>
              ${sku.selling_points ? `<p class="text-xs" style="margin-top:8px;color:var(--ws-ivory-muted);">卖点与合规边界：${escHtml(sku.selling_points)}</p>` : ""}
            </div>
          </div>
        </div>
      </div>

      <!-- 2. 该 SKU 下的双轨广告企划总览（平面广告 + 视频广告） -->
      <div class="ws-grid-2">
        <div class="ws-panel stack-md">
          <div class="flex-row justify-between flex-wrap" style="gap:8px;">
            <div>
              <h3 style="font-size:16px;" class="text-gold">平面广告与电商视觉企划 (${imgCampaigns.length})</h3>
              <p class="text-xxs text-muted">KV 主视觉海报、模特持管大片、洞石静物、俄语落版海报</p>
            </div>
            <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" data-jump-tab="image">进入平面工坊 →</button>
          </div>
          ${
            imgCampaigns.length === 0
              ? `<div class="ws-panel-subtle text-xs text-muted">暂无平面广告企划，可点击上方「+ 新建广告企划」一键由 AI 导演编排 3~6 个海报版位。</div>`
              : `<div class="stack-sm">
                  ${imgCampaigns
                    .map(
                      (p) => `
                    <div class="ws-panel-subtle flex-row justify-between flex-wrap">
                      <div style="min-width:0;flex:1;">
                        <div class="flex-row flex-wrap">
                          <span class="ws-badge ws-badge-gold">${escHtml(p.code)}</span>
                          <span class="ws-badge">${escHtml(p.aspect_ratio || "4:5")}</span>
                          <span class="ws-badge">${escHtml(p.model_id)}</span>
                          <span class="text-xxs text-muted">${escHtml(p.status)}</span>
                        </div>
                        <div style="font-weight:600;margin-top:4px;">${escHtml(p.title)}</div>
                      </div>
                      <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" data-jump-campaign="${escHtml(p.id)}" data-jump-type="image">进入平面工坊 →</button>
                    </div>`
                    )
                    .join("")}
                </div>`
          }
        </div>

        <div class="ws-panel stack-md">
          <div class="flex-row justify-between flex-wrap" style="gap:8px;">
            <div>
              <h3 style="font-size:16px;" class="text-gold">商业短视频与微电影企划 (${vidCampaigns.length})</h3>
              <p class="text-xxs text-muted">SOP v3.1 连续性树状母板、Runway / Kling / Veo 视频试拍、FCPXML 多轨导出</p>
            </div>
            <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" data-jump-tab="video">进入视频工坊 →</button>
          </div>
          ${
            vidCampaigns.length === 0
              ? `<div class="ws-panel-subtle text-xs text-muted">暂无视频企划，可点击上方「+ 新建广告企划」新建商业视频脚本。</div>`
              : `<div class="stack-sm">
                  ${vidCampaigns
                    .map(
                      (p) => `
                    <div class="ws-panel-subtle flex-row justify-between flex-wrap">
                      <div style="min-width:0;flex:1;">
                        <div class="flex-row flex-wrap">
                          <span class="ws-badge ws-badge-crimson">${escHtml(p.code)}</span>
                          <span class="ws-badge">${escHtml(p.aspect_ratio || "9:16")}</span>
                          <span class="ws-badge">${escHtml(p.model_id)}</span>
                          <span class="text-xxs text-muted">${escHtml(p.status)}</span>
                        </div>
                        <div style="font-weight:600;margin-top:4px;">${escHtml(p.title)}</div>
                      </div>
                      <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" data-jump-campaign="${escHtml(p.id)}" data-jump-type="video">进入视频工坊 →</button>
                    </div>`
                    )
                    .join("")}
                </div>`
          }
        </div>
      </div>

      <!-- 3. SKU 标准参考锚点资产库（白底母版 + 手持真实尺度 + 品牌透明 VI） -->
      <div class="ws-panel stack-md">
        <div class="ws-section-head" style="margin-bottom:4px;">
          <div>
            <h3 style="font-size:16px;">${escHtml(sku.code)} 标准参考图锚点 & 品牌透明 VI 库</h3>
            <p class="text-xs text-muted">全云端自动索引 R2 与 Notion 官方资产（零手动上传），用于 Flux Kontext Multi 人货同框、BiRefNet 抠图及 FCPXML 金标合成</p>
          </div>
          <button type="button" class="ws-btn ws-btn-surface" data-jump-tab="assets">前往全域资产库认领 / 同步 ↗</button>
        </div>

        <div class="text-xs text-gold" style="font-weight:600;">A. 官方母版白底图 (${packshots.length}) & 扩展参考 (${extraAssets.length})</div>
        <div class="ws-grid-4">
          ${[...packshots, ...extraAssets]
            .map((a) => {
              const invalid = isMediaUrlKnownInvalid(a.r2_url) || a.qc_status === "black_frame";
              const vTag = inferLocalViewTag(a);
              return `
              <div class="media-card ${invalid ? "is-invalid-media" : ""}">
                <div class="media-thumb-wrap aspect-4-5 contain-mode alpha-checker">
                  <img src="${escHtml(toThumbUrl(a.r2_url, 480))}" alt="${escHtml(a.title)}" data-health-probe="${escHtml(a.r2_url)}" data-deep-black-probe="1" loading="lazy" decoding="async" />
                  <div class="media-overlay-top">
                    <span class="ws-badge ${viewTagBadgeClass(vTag)}" style="backdrop-filter:blur(4px);">${escHtml(viewTagLabel(vTag))}</span>
                  </div>
                  ${invalid ? `<div class="ws-invalid-media-mask"><span class="ws-badge ws-badge-err">⚠ 素材无效</span></div>` : ""}
                </div>
                <div class="media-card-body">
                  <div>
                    <div class="text-xs" style="font-weight:600;">${escHtml(a.title)}</div>
                    <div class="text-xxs text-muted" style="margin-top:2px;">${escHtml(a.usage_note || a.asset_role)}</div>
                  </div>
                  <div class="flex-row justify-between flex-wrap" style="gap:6px;padding-top:4px;border-top:1px solid rgba(222,186,118,0.12);">
                    <span class="text-xxs text-muted">视角语义</span>
                    <select class="ws-select" data-sku-view-tag="${escHtml(a.id)}" aria-label="产品视角语义标签" style="width:auto;min-width:96px;padding:3px 8px;font-size:11px;height:auto;">
                      <option value="packshot" ${vTag === "packshot" ? "selected" : ""}>棚拍正视</option>
                      <option value="lifestyle" ${vTag === "lifestyle" ? "selected" : ""}>生活比例</option>
                      <option value="live_plate" ${vTag === "live_plate" ? "selected" : ""}>实拍底片</option>
                    </select>
                  </div>
                  <div class="flex-row justify-between">
                    <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-use-ref-in-image="${escHtml(a.r2_url)}" data-block-when-invalid="1" ${invalid ? "disabled" : ""}>送入平面融合</button>
                    <a href="${escHtml(a.r2_url)}" target="_blank" rel="noopener" class="text-xxs">R2 原图 ↗</a>
                  </div>
                </div>
              </div>`;
            })
            .join("")}
        </div>

        <div class="text-xs text-gold" style="font-weight:600;margin-top:8px;">B. 手持真实比例参考 (${handhelds.length} · 锁定 80.5mm 指尖真实尺度)</div>
        <div class="ws-grid-4">
          ${handhelds
            .map((a) => {
              const invalid = isMediaUrlKnownInvalid(a.r2_url) || a.qc_status === "black_frame";
              const vTag = inferLocalViewTag(a);
              return `
              <div class="media-card ${invalid ? "is-invalid-media" : ""}">
                <div class="media-thumb-wrap aspect-4-5">
                  <img src="${escHtml(toThumbUrl(a.r2_url, 480))}" alt="${escHtml(a.title)}" data-health-probe="${escHtml(a.r2_url)}" data-deep-black-probe="1" loading="lazy" decoding="async" />
                  <div class="media-overlay-top">
                    <span class="ws-badge ${viewTagBadgeClass(vTag)}" style="backdrop-filter:blur(4px);">${escHtml(viewTagLabel(vTag))}</span>
                  </div>
                  ${invalid ? `<div class="ws-invalid-media-mask"><span class="ws-badge ws-badge-err">⚠ 素材无效</span></div>` : ""}
                </div>
                <div class="media-card-body">
                  <div>
                    <div class="text-xs" style="font-weight:600;">${escHtml(a.title)}</div>
                    <div class="text-xxs text-muted" style="margin-top:2px;">${escHtml(a.usage_note || "")}</div>
                  </div>
                  <div class="flex-row justify-between flex-wrap" style="gap:6px;padding-top:4px;border-top:1px solid rgba(222,186,118,0.12);">
                    <span class="text-xxs text-muted">视角语义</span>
                    <select class="ws-select" data-sku-view-tag="${escHtml(a.id)}" aria-label="产品视角语义标签" style="width:auto;min-width:96px;padding:3px 8px;font-size:11px;height:auto;">
                      <option value="packshot" ${vTag === "packshot" ? "selected" : ""}>棚拍正视</option>
                      <option value="lifestyle" ${vTag === "lifestyle" ? "selected" : ""}>生活比例</option>
                      <option value="live_plate" ${vTag === "live_plate" ? "selected" : ""}>实拍底片</option>
                    </select>
                  </div>
                  <div class="flex-row justify-between">
                    <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-use-ref-in-image="${escHtml(a.r2_url)}" data-block-when-invalid="1" ${invalid ? "disabled" : ""}>送入平面融合</button>
                    <a href="${escHtml(a.r2_url)}" target="_blank" rel="noopener" class="text-xxs">R2 原图 ↗</a>
                  </div>
                </div>
              </div>`;
            })
            .join("")}
        </div>

        <div class="text-xs text-gold" style="font-weight:600;margin-top:8px;">C. 望舒品牌透明 VI 鎏金字标与朱红印章 (${brandVi.length} · 棋盘格为 Alpha 透明通道)</div>
        <div class="ws-grid-4">
          ${brandVi
            .map(
              (a) => `
              <div class="media-card">
                <div class="media-thumb-wrap aspect-16-9 contain-mode alpha-checker">
                  <img src="${escHtml(toThumbUrl(a.r2_url, 480))}" alt="${escHtml(a.title)}" data-health-probe="${escHtml(a.r2_url)}" loading="lazy" decoding="async" />
                </div>
                <div class="media-card-body">
                  <div>
                    <div class="text-xs" style="font-weight:600;">${escHtml(a.title)}</div>
                    <div class="text-xxs text-muted" style="margin-top:2px;">${escHtml(a.usage_note || "")}</div>
                  </div>
                  <div class="flex-row justify-between">
                    <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-use-vi-overlay="${escHtml(a.sub_key)}">用于海报落版</button>
                    <a href="${escHtml(a.r2_url)}" target="_blank" rel="noopener" class="text-xxs">透明 PNG ↗</a>
                  </div>
                </div>
              </div>`
            )
            .join("")}
        </div>

        <!-- D. 签约模特眼神母版标签（非直视电影眼神 vs 直视定场） -->
        ${(() => {
          const signedModels = (state.models || []).filter(
            (m) => m && !ELIMINATED_MODEL_CODES.has(String(m.code || "").trim().toUpperCase())
          );
          return `
          <div style="margin-top:12px;padding-top:14px;border-top:1px solid var(--ws-border);" class="stack-md">
            <div class="flex-row justify-between flex-wrap" style="gap:8px;">
              <div>
                <div class="text-xs text-gold" style="font-weight:600;">D. 签约模特眼神母版标签（非直视电影眼神 vs 直视定场）</div>
                <p class="text-xxs text-muted" style="margin-top:2px;">一键标定签约模特各角度母版的眼神语义；电影叙事镜默认优先推荐「非直视」参考，避免生图时出现AI呆滞凝视镜头感</p>
              </div>
              <span class="ws-badge ws-badge-gold">在役签约模特 ${signedModels.length} 位</span>
            </div>
            ${
              signedModels.length === 0
                ? `<div class="ws-panel-subtle text-xs text-muted">暂无签约模特数据，请先同步 Notion 模特库或检查云端引导数据。</div>`
                : signedModels
                    .map((m) => {
                      const gazeMap = parseModelGazeTags(m);
                      let parsedAngles = {};
                      try {
                        parsedAngles =
                          typeof m.angles_json === "string"
                            ? JSON.parse(m.angles_json || "{}")
                            : m.angles_json || {};
                      } catch {
                        parsedAngles = {};
                      }
                      const angleEntries = Object.entries(parsedAngles)
                        .map(([ak, val]) => {
                          const url = typeof val === "string" ? val : val?.r2_url || "";
                          const qcStatus = typeof val === "object" && val ? val.qc_status || "" : "";
                          const explicit =
                            gazeMap[ak] ||
                            (url ? gazeMap[url] : "") ||
                            (typeof val === "object" && val ? val.gaze_tag || "" : "");
                          return { angleKey: ak, url, qcStatus, gaze: inferLocalGazeTag(ak, url, explicit) };
                        })
                        .filter((x) => Boolean(x.url));

                      if (angleEntries.length === 0 && m.primary_r2_url) {
                        const explicit = gazeMap["00_master"] || gazeMap[m.primary_r2_url] || "";
                        angleEntries.push({
                          angleKey: "00_master",
                          url: m.primary_r2_url,
                          qcStatus: m.qc_status || "",
                          gaze: inferLocalGazeTag("00_master", m.primary_r2_url, explicit),
                        });
                      }

                      const offCount = angleEntries.filter((x) => x.gaze === "off_camera").length;
                      const directCount = angleEntries.length - offCount;

                      return `
                      <div class="ws-panel-subtle stack-sm">
                        <div class="flex-row justify-between flex-wrap" style="gap:8px;">
                          <div class="flex-row flex-wrap" style="gap:8px;">
                            <span class="ws-badge ws-badge-gold">${escHtml(m.code)}</span>
                            <span class="text-xs" style="font-weight:600;color:var(--ws-ivory);">${escHtml(m.title || m.code)}</span>
                          </div>
                          <div class="flex-row flex-wrap" style="gap:6px;">
                            <span class="ws-badge ws-badge-ok">非直视 ${offCount}</span>
                            <span class="ws-badge">直视定场 ${directCount}</span>
                          </div>
                        </div>
                        <div class="ws-grid-4">
                          ${angleEntries
                            .map((ang) => {
                              const invalid = isMediaUrlKnownInvalid(ang.url) || ang.qcStatus === "black_frame";
                              const isOff = ang.gaze === "off_camera";
                              const nextGaze = isOff ? "direct" : "off_camera";
                              return `
                              <div class="media-card ${invalid ? "is-invalid-media" : ""}">
                                <div class="media-thumb-wrap aspect-4-5">
                                  <img src="${escHtml(toThumbUrl(ang.url, 360))}" alt="${escHtml(m.code)} ${escHtml(ang.angleKey)}" data-health-probe="${escHtml(ang.url)}" loading="lazy" decoding="async" />
                                  <div class="media-overlay-top">
                                    <span class="ws-badge ${isOff ? "ws-badge-ok" : ""}" style="backdrop-filter:blur(4px);${isOff ? "" : "background:rgba(21,18,16,0.78);color:var(--ws-ivory-muted);"}">${escHtml(gazeTagLabel(ang.gaze))}</span>
                                  </div>
                                  ${invalid ? `<div class="ws-invalid-media-mask"><span class="ws-badge ws-badge-err">⚠ 素材无效</span></div>` : ""}
                                </div>
                                <div class="media-card-body">
                                  <div class="text-xxs mono" style="color:var(--ws-ivory);word-break:break-all;">${escHtml(ang.angleKey)}</div>
                                  <div class="flex-row justify-between flex-wrap" style="gap:6px;">
                                    <button
                                      type="button"
                                      class="ws-btn ws-btn-sm ${isOff ? "ws-btn-surface" : "ws-btn-gold"}"
                                      style="flex:1;justify-content:center;"
                                      data-toggle-model-gaze="1"
                                      data-model-code="${escHtml(m.code)}"
                                      data-angle-key="${escHtml(ang.angleKey)}"
                                      data-angle-url="${escHtml(ang.url)}"
                                      data-next-gaze="${nextGaze}"
                                    >${isOff ? "切换为直视定场" : "设为非直视"}</button>
                                  </div>
                                </div>
                              </div>`;
                            })
                            .join("")}
                        </div>
                      </div>`;
                    })
                    .join("")
            }
          </div>`;
        })()}
      </div>
    </div>
  `;

  attachMediaHealthProbes(host);
}

/**
 * 望舒 WangShu Creative OS v3.1 — 前端主控制器
 * 连接五大工作区、视频节点画布、全局 SKU 选择器、统一微调/多引擎首尾帧与盲测抽屉、FCP 离线 ZIP 打包器
 */

import { DEMO_USERS } from "./demo_seed.js";
import {
  state,
  escHtml,
  statusMeta,
  formatUsd,
  estimateClientCostUsd,
  safeGetStorage,
  safeSetStorage,
  safeRemoveStorage,
  showToast,
  probeApiBackend,
  apiCall,
  loadLocalDemoStore,
  saveLocalDemoStore,
  getActiveSku,
  getSkuProjects,
  refreshWorkspace,
  loadAssetsOverview,
  toCanvasSafeUrl,
} from "./state.js";
import { renderSkuHub } from "./views/sku_hub.js";
import { renderImageStudio } from "./views/image_studio.js";
import { renderVideoStudio } from "./views/video_studio.js";
import { renderAssetExplorer } from "./views/asset_explorer.js";
import { renderEnginesAndCi } from "./views/engines_ci.js";

let latestFcpExportConfig = null;

function renderTopBar() {
  const skuSel = document.getElementById("globalSkuSelect");
  if (skuSel) {
    skuSel.innerHTML =
      state.skus
        .map(
          (s) =>
            `<option value="${escHtml(s.id)}" ${s.id === state.activeSkuId ? "selected" : ""}>SKU: ${escHtml(s.code)} · ${escHtml(s.name_zh)}</option>`
        )
        .join("") + `<option value="ALL" ${state.activeSkuId === "ALL" ? "selected" : ""}>全部 SKU 全局视图 (${state.skus.length})</option>`;
  }

  const badge = document.getElementById("backendModeBadge");
  if (badge) {
    if (state.cloudMode) {
      badge.textContent = "Cloudflare D1 + R2 云端实时协同";
      badge.className = "ws-badge ws-badge-ok";
    } else {
      badge.textContent = "本地演示模式（启动 Functions 后自动接通云端）";
      badge.className = "ws-badge ws-badge-gold";
    }
  }

  const uBadge = document.getElementById("currentUserBadge");
  if (uBadge && state.user) {
    uBadge.textContent = `${state.user.username} · ${state.user.role}`;
  }

  const imgCount = getSkuProjects("image").length;
  const vidCount = getSkuProjects("video").length;
  const activeJobs = state.jobs.filter((j) => j.status === "QUEUED" || j.status === "RUNNING" || j.status === "WAITING_ANCHOR").length;

  const setBadge = (id, txt) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(txt);
  };
  setBadge("navImgCount", imgCount);
  setBadge("navVidCount", vidCount);
  setBadge("navAssetCount", state.counts.r2Objects || state.skuAssets.length);
  setBadge("navJobCount", activeJobs || state.jobs.length);
}

export function switchWorkspaceTab(tabName) {
  state.activeTab = tabName;
  const views = {
    sku: "viewSkuHub",
    image: "viewImageStudio",
    video: "viewVideoStudio",
    assets: "viewAssetExplorer",
    engines: "viewEnginesCi",
  };
  Object.entries(views).forEach(([k, domId]) => {
    document.getElementById(domId)?.classList.toggle("hidden", k !== tabName);
  });
  document.querySelectorAll(".nav-tab-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  });

  renderAll();
  if (tabName === "assets" && !state.assetsOverview) {
    loadAssetsOverview().catch(() => {});
  }
}

export function renderAll() {
  renderTopBar();
  if (state.activeTab === "sku") renderSkuHub();
  else if (state.activeTab === "image") renderImageStudio();
  else if (state.activeTab === "video") renderVideoStudio();
  else if (state.activeTab === "assets") renderAssetExplorer();
  else if (state.activeTab === "engines") renderEnginesAndCi();

  if (state.drawerVariantId) populateDrawer(state.drawerVariantId);
}

state.renderCallback = renderAll;

// ==================== 登录与会话生命周期 ====================
async function handleLogin(username, password) {
  const errEl = document.getElementById("loginError");
  errEl.classList.add("hidden");
  const uTrim = String(username || "").trim();

  await probeApiBackend();

  if (state.apiDetected) {
    try {
      const res = await apiCall("/auth/login", "POST", { username: uTrim, password });
      state.cloudMode = true;
      state.token = res.token;
      state.user = res.user;
      safeSetStorage("ws_studio_token", res.token);
      safeSetStorage("ws_studio_user", JSON.stringify(res.user));
      await refreshWorkspace();
      enterStudio();
      return;
    } catch (err) {
      errEl.textContent = err.message || "登录验证失败";
      errEl.classList.remove("hidden");
      return;
    }
  }

  const matched = DEMO_USERS[uTrim];
  if (!matched || matched.pass !== password) {
    errEl.textContent = "用户名或密码错误，请核对账号凭据";
    errEl.classList.remove("hidden");
    return;
  }
  state.cloudMode = false;
  state.token = "local-demo-token";
  state.user = { username: uTrim, role: matched.role };
  safeSetStorage("ws_studio_user", JSON.stringify(state.user));
  loadLocalDemoStore();
  enterStudio();
}

function enterStudio() {
  document.getElementById("loginView").classList.add("hidden");
  document.getElementById("studioView").classList.remove("hidden");
  renderAll();

  if (state.pollTimer) clearInterval(state.pollTimer);
  state.pollTimer = setInterval(async () => {
    if (!state.cloudMode) return;
    const hasRunning = state.jobs.some((j) => j.status === "QUEUED" || j.status === "RUNNING");
    if (hasRunning) {
      try {
        await apiCall("/jobs/poll", "POST", {});
        await refreshWorkspace();
      } catch {}
    }
  }, 6500);
}

// ==================== 统一母板/广告图检视、微调 & 多引擎视频抽屉 ====================
function updateDrawerVideoControls() {
  const engineId = document.getElementById("drawerVideoEngineSelect")?.value || "runway:gen4.5";
  const dur = Number(document.getElementById("drawerVideoDurSelect")?.value || 5);
  const isShootout = Boolean(document.getElementById("drawerShootoutChk")?.checked);
  const secondEngineId = document.getElementById("drawerSecondVideoEngineSelect")?.value || "";
  const prov = state.providers.find((p) => p.id === engineId);

  const needsEndFrame = Boolean(prov?.supportsEndFrame);
  const needsSourceVideo = Boolean(prov?.supportsSourceVideo);

  document.getElementById("drawerEndFrameWrap")?.classList.toggle("hidden", !needsEndFrame);
  document.getElementById("drawerSourceVideoWrap")?.classList.toggle("hidden", !needsSourceVideo);
  document.getElementById("drawerSecondVideoEngineSelect")?.classList.toggle("hidden", !isShootout);

  let est = estimateClientCostUsd(engineId, { duration: dur, count: 1 });
  if (isShootout && secondEngineId && secondEngineId !== engineId) {
    est += estimateClientCostUsd(secondEngineId, { duration: dur, count: 1 });
  }
  const badge = document.getElementById("drawerVideoCostBadge");
  if (badge) badge.textContent = `预估 ${formatUsd(est)}${isShootout ? " (双模型)" : ""}`;
}

function openDrawer(variantId) {
  state.drawerVariantId = variantId;
  populateDrawer(variantId);
  document.getElementById("drawerBackdrop").classList.remove("hidden");
}

function closeDrawer() {
  state.drawerVariantId = null;
  document.getElementById("drawerBackdrop").classList.add("hidden");
}

function populateDrawer(variantId) {
  const v = state.variants.find((x) => x.id === variantId);
  if (!v) return;
  const shot = state.shots.find((s) => s.id === v.shot_id);
  const proj = state.projects.find((p) => p.id === v.project_id);
  const st = statusMeta(v.status);

  document.getElementById("drawerShotTag").textContent = `[${v.sku_id || proj?.sku_id || "WS-LIP-001"}] ${v.project_id} · ${v.shot_code} · v${v.version} (${st.label})`;
  document.getElementById("drawerTitle").textContent = shot ? shot.title : v.shot_code;
  document.getElementById("drawerImg").src = v.r2_url;
  document.getElementById("drawerR2Link").href = v.r2_url;
  document.getElementById("drawerVersionMeta").textContent =
    `引擎: ${v.engine}${v.seed ? ` · Seed:${v.seed}` : ""} · 创建: ${v.created_by}${v.locked_by ? ` · 锁定: ${v.locked_by}` : ""}`;
  document.getElementById("drawerPromptText").textContent = v.prompt;

  // 废片黑帧哨兵警示条
  const qcBanner = document.getElementById("drawerQcBanner");
  const isQcBad = v.qc_status === "black_frame" || v.qc_status === "warning";
  qcBanner?.classList.toggle("hidden", !isQcBad);
  if (isQcBad) {
    const qcMsg = document.getElementById("drawerQcMsg");
    if (qcMsg) qcMsg.textContent = v.qc_status === "black_frame" ? "⚠ 废片哨兵检测到疑似黑帧（安全过滤误杀），建议点击右侧一键安全化改写重绘" : "⚠ 画面体积偏小，建议复核或重新生成";
  }

  // 望舒高频 Prompt 预设词下拉（微调 + 视频运镜）
  const tweakPresetSel = document.getElementById("drawerTweakPresetSelect");
  if (tweakPresetSel) {
    tweakPresetSel.innerHTML =
      `<option value="">+ 插入望舒高频预设词...</option>` +
      (state.presets || [])
        .filter((pr) => pr.scope === "image" || pr.scope === "global")
        .map((pr) => `<option value="${escHtml(pr.prompt_text)}">[${escHtml(pr.category)}] ${escHtml(pr.title)}</option>`)
        .join("");
  }
  const vidPresetSel = document.getElementById("drawerVideoPresetSelect");
  if (vidPresetSel) {
    vidPresetSel.innerHTML =
      `<option value="">+ 插入望舒运镜预设...</option>` +
      (state.presets || [])
        .filter((pr) => pr.scope === "video" || pr.scope === "global")
        .map((pr) => `<option value="${escHtml(pr.prompt_text)}">[${escHtml(pr.category)}] ${escHtml(pr.title)}</option>`)
        .join("");
  }

  // SKU 参考图下拉
  const skuId = v.sku_id || proj?.sku_id || "WS-LIP-001";
  const skuRefs = state.skuAssets.filter((a) => a.sku_id === skuId);
  const refSel = document.getElementById("drawerExtraSkuRefSelect");
  if (refSel) {
    refSel.innerHTML =
      `<option value="">仅单图微调（不附加额外产品参考图）</option>` +
      skuRefs.map((a) => `<option value="${escHtml(a.r2_url)}">+ 融合 SKU 参考：${escHtml(a.title)}</option>`).join("");
  }

  // 视频引擎下拉（含 FLF 首尾帧与 Flux 3 Extend 续写）
  const vidProviders = state.providers.filter((p) => p.capability.startsWith("video."));
  const vidEngineSel = document.getElementById("drawerVideoEngineSelect");
  const secEngineSel = document.getElementById("drawerSecondVideoEngineSelect");
  if (vidEngineSel && vidEngineSel.dataset.loaded !== "1") {
    vidEngineSel.innerHTML = vidProviders.map((p) => `<option value="${escHtml(p.id)}">${escHtml(p.name)}</option>`).join("");
    vidEngineSel.dataset.loaded = "1";
  }
  if (secEngineSel && secEngineSel.dataset.loaded !== "1") {
    secEngineSel.innerHTML = vidProviders
      .filter((p) => p.capability === "video.i2v" || p.capability === "video.flf")
      .map((p, idx) => `<option value="${escHtml(p.id)}" ${idx === 2 ? "selected" : ""}>盲测对比模型: ${escHtml(p.name)}</option>`)
      .join("");
    secEngineSel.dataset.loaded = "1";
  }

  // 首尾帧尾帧母板选择器（零手动填 URL）
  const endFrameSel = document.getElementById("drawerEndFrameSelect");
  if (endFrameSel) {
    const otherVars = state.variants.filter((x) => x.project_id === v.project_id && x.id !== v.id);
    endFrameSel.innerHTML =
      `<option value="">不指定尾帧（单首帧 I2V）</option>` +
      otherVars.map((ov) => `<option value="${escHtml(ov.r2_url)}">尾帧衔接至 -> ${escHtml(ov.shot_code)} v${ov.version} (${escHtml(ov.status)})</option>`).join("");
  }

  // 已有 R2 视频源选择器（用于 Flux 3 Extend 尾帧续写 & Aleph 2.0 换物，零手动贴 URL）
  const srcVidSel = document.getElementById("drawerSourceVideoSelect");
  if (srcVidSel) {
    const existingVideos = state.jobs.filter((j) => j.status === "SUCCEEDED" && j.output_r2_url && j.output_r2_url.endsWith(".mp4"));
    srcVidSel.innerHTML =
      existingVideos.length === 0
        ? `<option value="">当前尚无已归档 R2 视频片段（请先生成任意一段 I2V 视频）</option>`
        : existingVideos
            .map((j) => `<option value="${escHtml(j.output_r2_url)}">${escHtml(j.project_id)} · ${escHtml(j.shot_code)} (${escHtml(j.engine)})</option>`)
            .join("");
  }

  const motionEl = document.getElementById("drawerMotionInput");
  if (motionEl && motionEl.dataset.boundVid !== v.id) {
    motionEl.value = shot?.default_motion_prompt || "Subtle European cinema camera motion, warm 3200K lighting";
    motionEl.dataset.boundVid = v.id;
  }

  // 批注列表
  const cList = document.getElementById("drawerCommentsList");
  const cmts = state.comments.filter((c) => c.variant_id === v.id);
  cList.innerHTML =
    cmts.length === 0
      ? `<div class="text-xxs text-muted">暂无团队审片批注。</div>`
      : cmts
          .map(
            (c) => `
            <div class="ws-panel-subtle" style="padding:8px 10px;">
              <div class="flex-row justify-between text-xxs text-muted">
                <span class="text-gold" style="font-weight:600;">${escHtml(c.author)} (${escHtml(c.role || "成员")})</span>
                <span>${escHtml((c.created_at || "").slice(0, 16).replace("T", " "))}</span>
              </div>
              <div class="text-xs" style="margin-top:3px;">${escHtml(c.body)}</div>
            </div>`
          )
          .join("");

  updateDrawerVideoControls();
}

async function setVariantStatus(variantId, status) {
  const target = state.variants.find((v) => v.id === variantId);
  if (!target) return;

  const payload = { variant_id: variantId, status };
  if (status === "locked" && target.qc_status === "black_frame") {
    const reason = window.prompt("⚠ 该素材被 QC 哨兵判定为黑帧嫌疑，若确认强制选用请输入原因：");
    if (!reason || !reason.trim()) {
      showToast("已取消锁定黑帧嫌疑素材（需填写强制选用原因）", "info");
      return;
    }
    payload.force_override = true;
    payload.override_reason = reason.trim();
  }

  if (state.cloudMode) {
    try {
      await apiCall("/variants/status", "POST", payload);
      await refreshWorkspace();
    } catch (err) {
      return showToast(err.message || "更新母板状态失败", "error");
    }
  } else {
    if (status === "locked") {
      state.variants.forEach((v) => {
        if (v.shot_id === target.shot_id && v.status === "locked") {
          v.status = "candidate";
          v.locked_by = "";
        }
      });
      target.status = "locked";
      target.locked_by = state.user.username;
    } else {
      target.status = status;
      target.locked_by = "";
    }
    saveLocalDemoStore();
    renderAll();
  }
  showToast(`已将 ${target.shot_code} v${target.version} 设为「${statusMeta(status).label}」`, "success");
}

// ==================== 弹窗控制（新建/编辑 SKU、新建企划、FCPXML + 离线 ZIP） ====================
function openSkuModal(editSkuId = "") {
  const existing = editSkuId ? state.skus.find((s) => s.id === editSkuId) : null;
  document.getElementById("skuModalTitle").textContent = existing ? `编辑 SKU 档案 · ${existing.code}` : "新建望舒 SKU 数字孪生档案";
  document.getElementById("skuCodeInput").value = existing?.code || "";
  document.getElementById("skuCodeInput").readOnly = Boolean(existing);
  document.getElementById("skuNameZhInput").value = existing?.name_zh || "";
  document.getElementById("skuNameRuInput").value = existing?.name_ru || "";
  document.getElementById("skuCategoryInput").value = existing?.category || "唇部彩妆";
  document.getElementById("skuHeroShadeInput").value = existing?.hero_shade || "";
  document.getElementById("skuPromptAnchorInput").value = existing?.prompt_anchor || "";
  document.getElementById("skuSellingPointsInput").value = existing?.selling_points || "";

  const coverSel = document.getElementById("skuCoverSelect");
  if (coverSel) {
    const r2Candidates = state.skuAssets.filter((a) => a.sku_id !== "GLOBAL_VI");
    coverSel.innerHTML =
      `<option value="">自动沿用 / 同步自 Notion SKU 库</option>` +
      r2Candidates
        .map(
          (a) =>
            `<option value="${escHtml(a.r2_url)}" ${a.r2_url === existing?.cover_r2_url ? "selected" : ""}>[${escHtml(a.sku_id)}] ${escHtml(a.title)}</option>`
        )
        .join("");
  }
  document.getElementById("skuModal").classList.remove("hidden");
}

function openCampaignModal(defaultType = "video") {
  const sku = getActiveSku();
  document.getElementById("campSkuSelect").innerHTML = state.skus
    .map((s) => `<option value="${escHtml(s.id)}" ${s.id === sku?.id ? "selected" : ""}>${escHtml(s.code)} · ${escHtml(s.name_zh)}</option>`)
    .join("");
  document.getElementById("campTypeSelect").value = defaultType;
  document.getElementById("campRatioSelect").value = defaultType === "image" ? "4:5" : "9:16";
  document.getElementById("campSlotCountInput").value = defaultType === "image" ? "3" : "4";
  document.getElementById("campCodeInput").value = `${defaultType === "image" ? "IMG" : "VID"}-${Date.now().toString().slice(-4)}`;
  document.getElementById("campTitleInput").value = "";
  document.getElementById("campThemeInput").value = "";
  document.getElementById("campaignModal").classList.remove("hidden");
}

async function openFcpxmlModal() {
  const pid = state.activeVideoProjectId || state.activeProjectId || "B02-B2_v3";
  let cfg = null;
  let manifest = [];
  if (state.cloudMode) {
    try {
      const res = await apiCall(`/export-fcpxml?project_id=${encodeURIComponent(pid)}`);
      cfg = res.config;
      manifest = res.media_manifest || [];
    } catch (err) {
      return showToast(err.message, "error");
    }
  } else {
    const proj = state.projects.find((p) => p.id === pid);
    const projShots = state.shots.filter((s) => s.project_id === pid).sort((a, b) => a.sort_order - b.sort_order);
    const viRow = state.skuAssets.find((a) => a.sku_id === "GLOBAL_VI" && a.sub_key === (proj?.vi_overlay_key || "01_wangshu_wordmark_gold"));
    cfg = {
      project_name: `${proj?.sku_id || "WS-LIP-001"}_${pid}_WangShu_FCP_Timeline`,
      sku_id: proj?.sku_id || "WS-LIP-001",
      fps: 24,
      vi_layers: viRow ? [{ key: viRow.sub_key, name: viRow.title, r2_url: viRow.r2_url, path: `media/${viRow.sub_key}.png`, scale: 0.36, pos_y: 30 }] : [],
      audio_clips: [],
      shots: projShots.map((s) => ({
        shot_code: s.code,
        title: s.title,
        ru_subtitle: s.ru_subtitle || "",
        edit_duration: s.edit_duration || 3.2,
        trim_in: 0.45,
        takes: [],
      })),
    };
    if (viRow) manifest = [{ filename: `${viRow.sub_key}.png`, media_path: `media/${viRow.sub_key}.png`, r2_url: viRow.r2_url, kind: "image" }];
  }

  latestFcpExportConfig = { pid, cfg, manifest };
  const totalTakes = (cfg.shots || []).reduce((s, sh) => s + (sh.takes?.length || 0), 0);
  const summaryEl = document.getElementById("fcpManifestSummary");
  if (summaryEl) {
    const demoWarnHtml = !state.cloudMode
      ? `<div style="margin-bottom:8px;"><span class="ws-badge ws-badge-warn">⚠ 演示占位模式：请接入云端后导出真实 FCPXML</span></div>`
      : "";
    summaryEl.innerHTML = `
      ${demoWarnHtml}
      <div class="flex-row flex-wrap" style="gap:12px;">
        <span class="ws-badge ws-badge-gold">分镜数：${(cfg.shots || []).length}</span>
        <span class="ws-badge ws-badge-ok">入选主 Take + 试演集：${totalTakes} 段</span>
        <span class="ws-badge">俄语旁白 / 音效：${(cfg.audio_clips || []).length} 条</span>
        <span class="ws-badge">透明 VI 金标层：${(cfg.vi_layers || []).length} 个</span>
        <span class="ws-badge ws-badge-crimson">离线 ZIP 待打包媒体：${manifest.length} 个文件</span>
      </div>
    `;
  }

  document.getElementById("jsonModalTitle").textContent = `导出 Final Cut Pro v1.10 多轨工程 (${pid})`;
  document.getElementById("jsonModalDesc").textContent =
    "自动将 primary Take 置主轨、audition 编入 <audition> 试演集，挂载 ElevenLabs 俄语配音/Foley 音效 (lane=-1/-2)、俄语 Basic Title 字幕 (lane=1) 及透明 WANGSHU 金标层 (lane=2)。";
  document.getElementById("jsonModalTextarea").value = JSON.stringify(cfg, null, 2);
  const progEl = document.getElementById("fcpZipProgress");
  if (progEl) {
    progEl.className = "hidden ws-badge ws-badge-gold";
    progEl.style.padding = "8px 12px";
    progEl.style.width = "100%";
  }
  document.getElementById("jsonModal").classList.remove("hidden");
}

function downloadFcpManifestLinks(pid, manifest) {
  const lines = [
    `# WangShu Creative OS — FCP 媒体直链清单 (${pid})`,
    `# 将以下文件下载至 media/ 目录即可与 ${pid}_WangShu_FCP.fcpxml 自动对齐`,
    "",
    ...manifest.map((item) => `${item.media_path || `media/${item.filename}`}\t${item.r2_url}`),
  ];
  const blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" });
  const dlUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = dlUrl;
  a.download = `${pid}_media_manifest_links.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(dlUrl);
}

async function downloadFcpOfflineZip() {
  if (!latestFcpExportConfig) return;
  if (!window.JSZip) {
    return showToast("JSZip 库尚未加载完成，请稍后重试", "error");
  }
  const { pid, manifest } = latestFcpExportConfig;
  const progEl = document.getElementById("fcpZipProgress");
  const btn = document.getElementById("downloadFcpZipBtn");
  const MAX_ZIP_BYTES = 200 * 1024 * 1024;
  btn.disabled = true;
  progEl.className = "ws-badge ws-badge-gold";
  progEl.style.display = "";
  progEl.style.flexDirection = "";
  progEl.style.alignItems = "";
  progEl.style.gap = "";
  progEl.style.padding = "8px 12px";
  progEl.style.width = "100%";

  try {
    const zip = new window.JSZip();
    progEl.textContent = "1/3 正在生成 Final Cut Pro v1.10 (.fcpxml) 时间轴文件...";

    let xmlText = "";
    if (state.cloudMode) {
      const resp = await fetch(`/api/export-fcpxml?project_id=${encodeURIComponent(pid)}&format=xml`, {
        headers: { Authorization: `Bearer ${state.token}` },
      });
      if (!resp.ok) throw new Error(`拉取 .fcpxml 失败 (HTTP ${resp.status})`);
      xmlText = await resp.text();
    } else {
      xmlText = `<?xml version="1.0" encoding="UTF-8"?>\n<!-- Offline preview FCPXML placeholder for ${pid} -->\n<fcpxml version="1.10"/>`;
    }

    const xmlFilename = `${pid}_WangShu_FCP.fcpxml`;
    zip.file(xmlFilename, xmlText);
    const mediaFolder = zip.folder("media");

    let fetchedCount = 0;
    let totalBytes = 0;
    let memoryLimitConfirmed = false;
    const failedFiles = [];
    for (let i = 0; i < manifest.length; i++) {
      const item = manifest[i];
      const mbStr = (totalBytes / (1024 * 1024)).toFixed(1);
      progEl.textContent = `2/3 正在通过同源 R2 代理拉取离线媒体 (${i + 1}/${manifest.length} · 已拉取 ${mbStr} MB): ${item.filename}`;
      try {
        const res = await fetch(toCanvasSafeUrl(item.r2_url));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        totalBytes += Number(blob.size || 0);

        if (totalBytes > MAX_ZIP_BYTES && !memoryLimitConfirmed) {
          const totalMb = (totalBytes / (1024 * 1024)).toFixed(1);
          const proceed = window.confirm(
            `⚠ 已下载媒体总体积达到 ${totalMb} MB，超过浏览器 200 MB 安全内存上限，继续在浏览器内打包 ZIP 可能导致页面崩溃。\n\n建议点击「取消」暂停打包，直接下载 .fcpxml 时间轴与 R2 媒体直链清单；若需强行继续请点击「确定」。`
          );
          if (!proceed) {
            progEl.className = "ws-badge ws-badge-warn";
            progEl.style.display = "flex";
            progEl.style.flexDirection = "column";
            progEl.style.alignItems = "flex-start";
            progEl.style.gap = "8px";
            progEl.innerHTML = `
              <div>⚠ 媒体总体积已达 ${escHtml(totalMb)} MB（超过 200 MB 浏览器内存保护阈值），已暂停 ZIP 打包。建议直接下载 .fcpxml 与媒体直链清单：</div>
              <div class="flex-row flex-wrap" style="gap:8px;">
                <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" id="fcpFallbackXmlBtn">直接下载 .fcpxml</button>
                <button type="button" class="ws-btn ws-btn-sm ws-btn-gold" id="fcpFallbackLinksBtn">下载媒体直链清单 (.txt)</button>
              </div>
            `;
            progEl.querySelector("#fcpFallbackXmlBtn")?.addEventListener("click", () => {
              document.getElementById("downloadFcpxmlBtn")?.click();
            });
            progEl.querySelector("#fcpFallbackLinksBtn")?.addEventListener("click", () => {
              downloadFcpManifestLinks(pid, manifest);
            });
            showToast("媒体体积超过 200 MB 浏览器内存上限，已暂停 ZIP 打包", "error");
            return;
          }
          memoryLimitConfirmed = true;
        }

        mediaFolder.file(item.filename, blob);
        fetchedCount++;
      } catch (e) {
        failedFiles.push(`${item.filename} (${e.message})`);
      }
    }

    if (failedFiles.length > 0) {
      progEl.className = "ws-badge ws-badge-err";
      progEl.style.display = "flex";
      progEl.style.flexDirection = "column";
      progEl.style.alignItems = "flex-start";
      progEl.style.gap = "8px";
      progEl.innerHTML = `
        <div>⚠ 部分媒资下载失败（${failedFiles.length}/${manifest.length}），工程包不完整：${escHtml(failedFiles.join("、"))}</div>
        <div class="flex-row flex-wrap" style="gap:8px;">
          <button type="button" class="ws-btn ws-btn-sm ws-btn-crimson" id="retryFcpZipBtn">重试打包</button>
          <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" id="fcpErrManifestBtn">下载媒体直链清单</button>
        </div>
      `;
      progEl.querySelector("#retryFcpZipBtn")?.addEventListener("click", () => downloadFcpOfflineZip());
      progEl.querySelector("#fcpErrManifestBtn")?.addEventListener("click", () => downloadFcpManifestLinks(pid, manifest));
      showToast("部分媒资下载失败，工程包不完整，请重试", "error");
      return;
    }

    zip.file(
      "README_FCP_IMPORT.txt",
      [
        `WangShu Creative OS v3.1 — Final Cut Pro 离线工程包`,
        `项目编号: ${pid}`,
        `打包时间: ${new Date().toISOString()}`,
        `使用方法: 解压后直接双击 ${xmlFilename} 导入 Final Cut Pro，media/ 目录相对路径已严格对齐，零路径重连。`,
        `\n全部 ${fetchedCount} 个媒体文件已完整打包。`,
      ].join("\n")
    );

    progEl.textContent = "3/3 正在压缩生成 .zip 离线工程包...";
    const zipBlob = await zip.generateAsync({ type: "blob", compression: "STORE" });
    const dlUrl = URL.createObjectURL(zipBlob);
    const a = document.createElement("a");
    a.href = dlUrl;
    a.download = `${pid}_WangShu_FCP_Package.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(dlUrl);

    progEl.className = "ws-badge ws-badge-ok";
    progEl.textContent = `✓ 已打包完成（含 .fcpxml + ${fetchedCount} 个离线媒体文件，共 ${(totalBytes / (1024 * 1024)).toFixed(1)} MB）`;
    showToast(`FCP 离线工程包 ZIP 已就绪（含 ${fetchedCount} 个媒体文件）`, "success");
  } catch (err) {
    progEl.className = "ws-badge ws-badge-err";
    progEl.textContent = `❌ 打包失败: ${err.message}`;
    showToast(`打包 ZIP 失败: ${err.message}`, "error");
  } finally {
    btn.disabled = false;
  }
}

// ==================== 全局事件绑定 ====================
window.addEventListener("DOMContentLoaded", async () => {
  if ("serviceWorker" in navigator && window.location.protocol === "https:") {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }

  document.getElementById("loginForm").addEventListener("submit", (e) => {
    e.preventDefault();
    handleLogin(document.getElementById("loginUser").value, document.getElementById("loginPass").value);
  });

  document.querySelectorAll(".quick-acct").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.getElementById("loginUser").value = btn.dataset.quickUser || "";
      const passEl = document.getElementById("loginPass");
      passEl.value = "";
      passEl.focus();
    });
  });

  document.getElementById("logoutBtn").addEventListener("click", () => {
    safeRemoveStorage("ws_studio_token");
    safeRemoveStorage("ws_studio_user");
    state.token = "";
    state.user = null;
    document.getElementById("studioView").classList.add("hidden");
    document.getElementById("loginView").classList.remove("hidden");
  });

  document.getElementById("globalSkuSelect").addEventListener("change", async (e) => {
    state.activeSkuId = e.target.value;
    state.assetsOverview = null;
    state.graphState = null;
    const skuProjs = getSkuProjects();
    if (skuProjs[0]) state.activeProjectId = skuProjs[0].id;
    await refreshWorkspace();
  });

  document.getElementById("openNewSkuModalBtn").addEventListener("click", () => openSkuModal(""));
  document.getElementById("globalRefreshBtn").addEventListener("click", async () => {
    state.graphState = null;
    await refreshWorkspace();
    if (state.activeTab === "assets") await loadAssetsOverview();
    showToast("已同步最新工作台数据", "success");
  });

  document.querySelectorAll(".nav-tab-btn").forEach((btn) => {
    if (btn.dataset.tab) {
      btn.addEventListener("click", () => switchWorkspaceTab(btn.dataset.tab));
    }
  });

  // 全局事件委托
  document.body.addEventListener("click", async (e) => {
    const openDrw = e.target.closest("[data-open-drawer]");
    if (openDrw) return openDrawer(openDrw.dataset.openDrawer);

    const quickLock = e.target.closest("[data-quick-lock]");
    if (quickLock) return setVariantStatus(quickLock.dataset.quickLock, "locked");

    const cmpToggle = e.target.closest("[data-toggle-compare]");
    if (cmpToggle) {
      const id = cmpToggle.dataset.toggleCompare;
      if (state.compareIds.includes(id)) {
        state.compareIds = state.compareIds.filter((x) => x !== id);
      } else {
        if (state.compareIds.length >= 4) state.compareIds.shift();
        state.compareIds.push(id);
        state.showComparePanel = true;
      }
      renderAll();
      return;
    }

    const editSkuBtn = e.target.closest("[data-edit-sku]");
    if (editSkuBtn) return openSkuModal(editSkuBtn.dataset.editSku);

    const newCampBtn = e.target.closest("[data-open-new-campaign]");
    if (newCampBtn) return openCampaignModal(newCampBtn.dataset.openNewCampaign);

    const jumpTabBtn = e.target.closest("[data-jump-tab]");
    if (jumpTabBtn) return switchWorkspaceTab(jumpTabBtn.dataset.jumpTab);

    const jumpCampBtn = e.target.closest("[data-jump-campaign]");
    if (jumpCampBtn) {
      const pid = jumpCampBtn.dataset.jumpCampaign;
      const ctype = jumpCampBtn.dataset.jumpType || "video";
      if (ctype === "image") state.activeImageProjectId = pid;
      else state.activeVideoProjectId = pid;
      state.graphState = null;
      await refreshWorkspace(pid);
      switchWorkspaceTab(ctype === "image" ? "image" : "video");
      return;
    }

    const switchSkuBtn = e.target.closest("[data-switch-sku]");
    if (switchSkuBtn) {
      state.activeSkuId = switchSkuBtn.dataset.switchSku;
      await refreshWorkspace();
      switchWorkspaceTab("sku");
      return;
    }

    const useRefBtn = e.target.closest("[data-use-ref-in-image]");
    if (useRefBtn) {
      const u = useRefBtn.dataset.useRefInImage;
      if (!state.selectedRefUrls.includes(u)) {
        if (state.selectedRefUrls.length >= 4) state.selectedRefUrls.shift();
        state.selectedRefUrls.push(u);
      }
      switchWorkspaceTab("image");
      showToast("已将该参考图加入平面广告多图融合工作台", "success");
      return;
    }

    const useViBtn = e.target.closest("[data-use-vi-overlay]");
    if (useViBtn) {
      state.compositorViKey = useViBtn.dataset.useViOverlay;
      switchWorkspaceTab("image");
      showToast("已将该透明品牌 VI 载入海报落版合成器", "success");
      return;
    }

    if (e.target.id === "openFcpExportBtn") return openFcpxmlModal();
  });

  // ==================== 抽屉内部事件 ====================
  document.getElementById("closeDrawerBtn").addEventListener("click", closeDrawer);
  document.getElementById("drawerBackdrop").addEventListener("click", (e) => {
    if (e.target.id === "drawerBackdrop") closeDrawer();
  });

  document.querySelectorAll(".drawer-status-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.drawerVariantId) setVariantStatus(state.drawerVariantId, btn.dataset.setStatus);
    });
  });

  document.getElementById("drawerTweakPresetSelect").addEventListener("change", (e) => {
    const val = e.target.value;
    if (!val) return;
    const box = document.getElementById("drawerTweakInput");
    box.value = box.value.trim() ? `${box.value.trim()} ${val}` : val;
    e.target.value = "";
  });

  document.getElementById("drawerVideoPresetSelect").addEventListener("change", (e) => {
    const val = e.target.value;
    if (!val) return;
    const box = document.getElementById("drawerMotionInput");
    box.value = box.value.trim() ? `${box.value.trim()} ${val}` : val;
    e.target.value = "";
  });

  document.getElementById("drawerReuseSeedBtn").addEventListener("click", () => {
    const v = state.variants.find((x) => x.id === state.drawerVariantId);
    if (v?.seed) {
      document.getElementById("drawerTweakSeedInput").value = String(v.seed);
      showToast(`已填入当前版本 Seed: ${v.seed}`, "info");
    } else {
      showToast("当前版本未记录固定 Seed（新生成版本将自动记录）", "info");
    }
  });

  document.getElementById("drawerSafeRedrawBtn").addEventListener("click", async () => {
    if (!state.drawerVariantId) return;
    if (!state.cloudMode) return showToast("云端模式下可执行一键安全化改写重绘", "info");
    try {
      await apiCall("/tweak", "POST", {
        variant_id: state.drawerVariantId,
        instruction: "Luxury cosmetics editorial clean macro close-up portrait, refined natural studio lighting",
        count: 1,
        safe_rewrite: true,
      });
      showToast("已执行安全词改写并重新提交生成", "success");
      await refreshWorkspace();
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  document.getElementById("drawerSubmitTweakBtn").addEventListener("click", async () => {
    const vid = state.drawerVariantId;
    const instruction = document.getElementById("drawerTweakInput").value.trim();
    const count = Number(document.getElementById("drawerTweakCount").value) || 1;
    const extraRef = document.getElementById("drawerExtraSkuRefSelect").value;
    const seedRaw = document.getElementById("drawerTweakSeedInput").value.trim();
    if (!instruction) return showToast("请输入微调指令或选择望舒高频预设词", "error");
    if (!state.cloudMode) return showToast("云端模式下可提交真实 Flux Kontext 微调队列", "info");

    const estCost = estimateClientCostUsd(extraRef ? "fal:flux-kontext-multi" : "fal:flux-kontext", { count });
    if (count > 1 && !window.confirm(`本次衍生 ${count} 张微调候选，预估消耗 ${formatUsd(estCost)}，确认提交？`)) {
      return;
    }

    try {
      await apiCall("/tweak", "POST", {
        variant_id: vid,
        instruction,
        count,
        seed: seedRaw ? Number(seedRaw) : null,
        extra_ref_urls: extraRef ? [extraRef] : [],
      });
      document.getElementById("drawerTweakInput").value = "";
      showToast(`已提交 ${count} 张微调任务（预估 ${formatUsd(estCost)}），Webhook 将自动归档`, "success");
      await refreshWorkspace();
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  ["drawerVideoEngineSelect", "drawerVideoDurSelect", "drawerShootoutChk", "drawerSecondVideoEngineSelect"].forEach((id) => {
    document.getElementById(id)?.addEventListener("change", updateDrawerVideoControls);
  });

  document.getElementById("drawerSubmitVideoBtn").addEventListener("click", async () => {
    const v = state.variants.find((x) => x.id === state.drawerVariantId);
    if (!v) return;
    const model = document.getElementById("drawerVideoEngineSelect").value;
    const duration = Number(document.getElementById("drawerVideoDurSelect").value) || 5;
    const motion = document.getElementById("drawerMotionInput").value.trim();
    const srcVid = document.getElementById("drawerSourceVideoSelect").value;
    const endFrame = document.getElementById("drawerEndFrameSelect").value;
    const seedRaw = document.getElementById("drawerVideoSeedInput").value.trim();
    const isShootout = document.getElementById("drawerShootoutChk").checked;
    const secondModel = document.getElementById("drawerSecondVideoEngineSelect").value;
    const prov = state.providers.find((p) => p.id === model);

    if (!motion) return showToast("请输入镜头运动提示词", "error");
    if (prov?.supportsSourceVideo && !srcVid) return showToast("该模式需先有一段已归档的 R2 视频片段作为源视频", "error");
    if (model === "fal:veo3.1-flf" && !endFrame) return showToast("Google Veo 3.1 首尾帧模式请选择尾帧母板", "error");
    if (!state.cloudMode) return showToast("云端模式下可调用多引擎视频生成", "info");

    const shootoutList = isShootout && secondModel && secondModel !== model ? [model, secondModel] : undefined;
    const estCost = (shootoutList || [model]).reduce((s, pid) => s + estimateClientCostUsd(pid, { duration, count: 1 }), 0);
    if (shootoutList && !window.confirm(`双模型并发盲测 (${shootoutList.join(" + ")}) ${duration}s，本次预估消耗 ${formatUsd(estCost)}，确认提交？`)) {
      return;
    }

    try {
      await apiCall("/video", "POST", {
        variant_id: v.id,
        model,
        shootout_providers: shootoutList,
        duration,
        seed: seedRaw ? Number(seedRaw) : null,
        motion_prompt: motion,
        source_video_url: srcVid,
        end_image_url: endFrame,
      });
      showToast(`已提交视频队列（预估 ${formatUsd(estCost)}），成片自动归档 R2`, "success");
      await refreshWorkspace();
      closeDrawer();
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  document.getElementById("drawerSubmitCommentBtn").addEventListener("click", async () => {
    const vid = state.drawerVariantId;
    const body = document.getElementById("drawerCommentInput").value.trim();
    if (!vid || !body) return;
    const v = state.variants.find((x) => x.id === vid);
    if (state.cloudMode) {
      await apiCall("/comments", "POST", { variant_id: vid, project_id: v.project_id, body });
      await refreshWorkspace();
    } else {
      state.comments.push({ id: `c_${Date.now()}`, variant_id: vid, project_id: v.project_id, author: state.user.username, role: state.user.role, body, created_at: new Date().toISOString() });
      saveLocalDemoStore();
      renderAll();
    }
    document.getElementById("drawerCommentInput").value = "";
    showToast("审片批注已保存", "success");
  });

  // ==================== SKU 保存表单 ====================
  document.getElementById("closeSkuModalBtn").addEventListener("click", () => document.getElementById("skuModal").classList.add("hidden"));
  document.getElementById("skuForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = {
      code: document.getElementById("skuCodeInput").value.trim().toUpperCase(),
      name_zh: document.getElementById("skuNameZhInput").value.trim(),
      name_ru: document.getElementById("skuNameRuInput").value.trim(),
      category: document.getElementById("skuCategoryInput").value.trim(),
      hero_shade: document.getElementById("skuHeroShadeInput").value.trim(),
      cover_r2_url: document.getElementById("skuCoverSelect").value || "",
      prompt_anchor: document.getElementById("skuPromptAnchorInput").value.trim(),
      selling_points: document.getElementById("skuSellingPointsInput").value.trim(),
      sync_notion: true,
    };
    try {
      if (state.cloudMode) {
        const res = await apiCall("/skus/upsert", "POST", payload);
        state.activeSkuId = res.sku.id;
        await refreshWorkspace();
      } else {
        state.skus.unshift({ id: payload.code, ...payload, specs_json: "{}", shades_json: "[]" });
        state.activeSkuId = payload.code;
        saveLocalDemoStore();
        renderAll();
      }
      document.getElementById("skuModal").classList.add("hidden");
      showToast(`SKU ${payload.code} 已保存`, "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  // ==================== 新建平面/视频企划表单 ====================
  document.getElementById("closeCampaignModalBtn").addEventListener("click", () => document.getElementById("campaignModal").classList.add("hidden"));
  document.getElementById("campTypeSelect").addEventListener("change", (e) => {
    const isImg = e.target.value === "image";
    document.getElementById("campRatioSelect").value = isImg ? "4:5" : "9:16";
    document.getElementById("campSlotCountInput").value = isImg ? "3" : "4";
    document.getElementById("campCodeInput").value = `${isImg ? "IMG" : "VID"}-${Date.now().toString().slice(-4)}`;
  });

  document.getElementById("campaignForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = {
      sku_id: document.getElementById("campSkuSelect").value,
      campaign_type: document.getElementById("campTypeSelect").value,
      code: document.getElementById("campCodeInput").value.trim(),
      title: document.getElementById("campTitleInput").value.trim(),
      model_id: document.getElementById("campModelSelect").value,
      aspect_ratio: document.getElementById("campRatioSelect").value,
      slot_count: Number(document.getElementById("campSlotCountInput").value) || 4,
      script_body: document.getElementById("campThemeInput").value.trim(),
      sync_notion: true,
    };
    try {
      if (state.cloudMode) {
        const res = await apiCall("/projects/upsert", "POST", payload);
        state.activeSkuId = res.project.sku_id;
        if (payload.campaign_type === "image") state.activeImageProjectId = res.project.id;
        else state.activeVideoProjectId = res.project.id;
        state.graphState = null;
        await refreshWorkspace(res.project.id);
      } else {
        state.projects.unshift({ id: payload.code, ...payload });
        saveLocalDemoStore();
      }
      document.getElementById("campaignModal").classList.add("hidden");
      switchWorkspaceTab(payload.campaign_type === "image" ? "image" : "video");
      showToast(`企划 ${payload.code} 已创建并由 AI 导演初始化分镜/版位`, "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  // ==================== FCPXML & 一键打包离线 ZIP 工程包弹窗 ====================
  document.getElementById("closeJsonModalBtn").addEventListener("click", () => document.getElementById("jsonModal").classList.add("hidden"));
  document.getElementById("downloadFcpZipBtn").addEventListener("click", downloadFcpOfflineZip);

  document.getElementById("downloadFcpxmlBtn").addEventListener("click", async () => {
    if (!state.cloudMode) return showToast("云端模式下支持直接下载原生 .fcpxml 文件", "error");
    try {
      const pid = state.activeVideoProjectId || state.activeProjectId || "B02-B2_v3";
      const resp = await fetch(`/api/export-fcpxml?project_id=${encodeURIComponent(pid)}&format=xml`, {
        headers: { Authorization: `Bearer ${state.token}` },
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const xmlText = await resp.text();
      const blob = new Blob([xmlText], { type: "application/xml;charset=utf-8" });
      const dlUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = dlUrl;
      a.download = `${pid}_WangShu_FCP.fcpxml`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(dlUrl);
      showToast("已下载 Final Cut Pro v1.10 (.fcpxml) 多轨工程文件", "success");
    } catch (err) {
      showToast(`下载失败: ${err.message}`, "error");
    }
  });

  // 自动恢复云端登录态
  const hasApi = await probeApiBackend();
  const savedToken = safeGetStorage("ws_studio_token");
  const savedUser = safeGetStorage("ws_studio_user");
  if (hasApi && savedToken && savedUser) {
    try {
      state.cloudMode = true;
      state.token = savedToken;
      state.user = JSON.parse(savedUser);
      await refreshWorkspace();
      enterStudio();
    } catch {
      safeRemoveStorage("ws_studio_token");
    }
  }
});

/**
 * 望舒 WangShu Creative OS v4.0 — 前端主控制器
 * 集成五大工作区、四阶段视频影棚 URL Hash 路由、全局任务中心、流程化检视抽屉与 FCP 1080p/4K 导出中心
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
  openStudioConfirm,
  openStudioForm,
  closeStudioDialog,
  syncVideoViewMode,
  SHOT_MODE_META,
  getShotMode,
  getShotGazeMode,
  getModelAngleGazeTag,
} from "./state.js";
import { openSkuInpaintModal } from "./inpaint_modal.js";
import { renderSkuHub } from "./views/sku_hub.js";
import { renderImageStudio } from "./views/image_studio.js";
import { renderVideoStudio } from "./views/video_studio.js";
import { renderAssetExplorer } from "./views/asset_explorer.js";
import { renderEnginesAndCi } from "./views/engines_ci.js";
import { renderMcpHub } from "./views/mcp_hub.js";

let latestFcpExportConfig = null;
let suppressHashSync = false;

export function syncUrlHash() {
  if (suppressHashSync) return;
  const tab = state.activeTab || "sku";
  let nextHash = `#/${tab}`;
  if (tab === "video") {
    syncVideoViewMode();
    const pid = state.activeVideoProjectId || state.activeProjectId || "";
    const stg = state.videoStage || "storyboard";
    nextHash = pid ? `#/video/${encodeURIComponent(pid)}/${encodeURIComponent(stg)}` : `#/video`;
  } else if (tab === "image") {
    const pid = state.activeImageProjectId || state.activeProjectId || "";
    nextHash = pid ? `#/image/${encodeURIComponent(pid)}` : `#/image`;
  } else if (tab === "assets") {
    const sub = state.assetSubView || "r2";
    nextHash = `#/assets/${encodeURIComponent(sub)}`;
  }
  if (window.location.hash !== nextHash) {
    try {
      window.history.replaceState(null, "", nextHash);
    } catch {
      window.location.hash = nextHash;
    }
  }
}

async function applyHashRoute(hashStr = window.location.hash) {
  const clean = String(hashStr || "").replace(/^#\/?/, "").trim();
  if (!clean) return;
  const parts = clean.split("/").map((p) => {
    try { return decodeURIComponent(p); } catch { return p; }
  });
  const validTabs = ["sku", "image", "video", "assets", "engines", "hub"];
  const tab = validTabs.includes(parts[0]) ? parts[0] : "sku";
  let targetPid = "";

  if (tab === "video") {
    if (parts[1]) {
      const matched = state.projects.find((p) => p.id === parts[1]);
      if (matched) {
        state.activeVideoProjectId = matched.id;
        state.activeProjectId = matched.id;
        targetPid = matched.id;
      }
    }
    const rawStage = parts[2] || "";
    if (["prep", "storyboard", "shoot", "finish"].includes(rawStage)) {
      state.videoStage = rawStage;
    } else if (rawStage === "cards" || rawStage === "filmstrip") {
      state.videoStage = "storyboard";
    } else if (rawStage === "graph") {
      state.videoStage = "shoot";
      state.shootSubView = "graph";
    }
    syncVideoViewMode();
  } else if (tab === "image" && parts[1]) {
    const matched = state.projects.find((p) => p.id === parts[1]);
    if (matched) {
      state.activeImageProjectId = matched.id;
      state.activeProjectId = matched.id;
      targetPid = matched.id;
    }
  } else if (tab === "assets" && parts[1] && ["r2", "notion"].includes(parts[1])) {
    state.assetSubView = parts[1];
  }

  suppressHashSync = true;
  try {
    if (targetPid && state.cloudMode && state.activeProjectId === targetPid) {
      await refreshWorkspace(targetPid);
    }
    switchWorkspaceTab(tab, { skipHash: true });
  } finally {
    suppressHashSync = false;
  }
}

function renderTopBar() {
  const skuSel = document.getElementById("globalSkuSelect");
  if (skuSel) {
    skuSel.innerHTML =
      state.skus
        .map(
          (s) =>
            `<option value="${escHtml(s.id)}" ${s.id === state.activeSkuId ? "selected" : ""}>${escHtml(s.code)} · ${escHtml(s.name_zh)}</option>`
        )
        .join("") + `<option value="ALL" ${state.activeSkuId === "ALL" ? "selected" : ""}>全部 SKU (${state.skus.length})</option>`;
  }

  const badge = document.getElementById("backendModeBadge");
  if (badge) {
    if (state.cloudMode) {
      badge.textContent = "云端实时";
      badge.title = "Cloudflare D1 + R2 云端实时协同已连接";
      badge.className = "ws-badge ws-badge-ok topbar-mode-badge";
    } else {
      badge.textContent = "演示模式";
      badge.title = "本地演示模式（启动 Cloudflare Functions 后自动接通云端）";
      badge.className = "ws-badge ws-badge-gold topbar-mode-badge";
    }
  }

  const uBadge = document.getElementById("currentUserBadge");
  if (uBadge && state.user) {
    uBadge.textContent = state.user.username;
    uBadge.title = `${state.user.username} · ${state.user.role}`;
  }

  const imgCount = getSkuProjects("image").length;
  const vidCount = getSkuProjects("video").length;
  const activeJobs = state.jobs.filter((j) => j.status === "QUEUED" || j.status === "RUNNING" || j.status === "WAITING_ANCHOR").length;
  const failedJobs = state.jobs.filter((j) => j.status === "FAILED").length;

  const setBadge = (id, txt) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(txt);
  };
  setBadge("navImgCount", imgCount);
  setBadge("navVidCount", vidCount);
  setBadge("navAssetCount", state.counts.r2Objects || state.skuAssets.length);
  setBadge("navJobCount", activeJobs || state.jobs.length);
  const kActive = state.counts?.knowledgeActive || (state.brandKnowledge || []).filter((k) => k.status === "active").length;
  const kPending =
    state.counts?.knowledgePending ||
    (state.brandKnowledge || []).filter((k) => k.status === "proposed" || k.has_pending_proposal).length;
  setBadge("navKnowledgeCount", kPending > 0 ? `${kActive} · ${kPending}待审` : kActive);

  const taskBtn = document.getElementById("openTaskCenterBtn");
  const taskBadge = document.getElementById("taskCenterBadge");
  if (taskBadge && taskBtn) {
    if (activeJobs > 0) {
      taskBadge.textContent = `${activeJobs} 运行`;
      taskBtn.classList.add("has-running");
      taskBtn.classList.remove("has-failed");
    } else if (failedJobs > 0) {
      taskBadge.textContent = `${failedJobs} 异常`;
      taskBtn.classList.add("has-failed");
      taskBtn.classList.remove("has-running");
    } else {
      taskBadge.textContent = String(state.jobs.length);
      taskBtn.classList.remove("has-running", "has-failed");
    }
  }
}

function renderTaskCenterModal() {
  const body = document.getElementById("taskCenterBody");
  const sub = document.getElementById("taskCenterSubtitle");
  if (!body) return;

  const jobs = [...(state.jobs || [])].sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
  const running = jobs.filter((j) => j.status === "QUEUED" || j.status === "RUNNING" || j.status === "WAITING_ANCHOR");
  const failed = jobs.filter((j) => j.status === "FAILED");
  const done = jobs.filter((j) => j.status === "SUCCEEDED");

  if (sub) {
    sub.textContent = `运行/排队中 ${running.length} · 失败异常 ${failed.length} · 已归档完成 ${done.length}`;
  }

  if (jobs.length === 0) {
    body.innerHTML = `<div class="ws-panel-subtle text-xs text-muted" style="text-align:center;padding:24px;">当前暂无 AI 生成任务。在平面工坊或视频工坊发起生图/视频生成后，这里会实时追踪全部进度与费用。</div>`;
    return;
  }

  const badgeOf = (st) => {
    if (st === "SUCCEEDED") return { cls: "ws-badge-ok", txt: "已完成" };
    if (st === "FAILED") return { cls: "ws-badge-err", txt: "生成失败" };
    if (st === "RUNNING") return { cls: "ws-badge-gold", txt: "生成中…" };
    if (st === "WAITING_ANCHOR") return { cls: "ws-badge-warn", txt: "等待锚点" };
    return { cls: "ws-badge-warn", txt: "排队中…" };
  };

  body.innerHTML = jobs
    .slice(0, 30)
    .map((j) => {
      const b = badgeOf(j.status);
      const proj = state.projects.find((p) => p.id === j.project_id);
      const ctype = proj?.campaign_type || "video";
      const costTxt = Number(j.estimated_cost_usd || 0) > 0 ? formatUsd(j.estimated_cost_usd) : "";
      return `
        <div class="ws-panel-subtle flex-row justify-between flex-wrap" style="gap:10px;padding:10px 12px;">
          <div style="min-width:220px;flex:1;">
            <div class="flex-row flex-wrap" style="gap:6px;">
              <span class="ws-badge ${b.cls}">${b.txt}</span>
              <span class="text-xs text-ivory" style="font-weight:600;">${escHtml(j.project_id || "-")} · ${escHtml(j.shot_code || j.job_type)}</span>
              <span class="ws-badge">${escHtml(j.engine || "-")}</span>
              ${costTxt ? `<span class="text-xxs text-gold mono">${costTxt}</span>` : ""}
            </div>
            <div class="text-xxs text-muted" style="margin-top:4px;">
              ${escHtml(j.error_msg || j.prompt || j.job_type || "").slice(0, 140)}
            </div>
            <div class="text-xxs text-muted" style="margin-top:2px;opacity:0.75;">
              提交人：${escHtml(j.created_by || "-")} · ${escHtml((j.created_at || "").slice(0, 16).replace("T", " "))}
            </div>
          </div>
          <div class="flex-row" style="gap:6px;">
            ${j.output_r2_url ? `<a href="${escHtml(j.output_r2_url)}" target="_blank" rel="noopener" class="ws-btn ws-btn-sm ws-btn-ghost">查看成片 ↗</a>` : ""}
            ${
              j.project_id
                ? `<button type="button" class="ws-btn ws-btn-sm ws-btn-surface" data-task-jump-project="${escHtml(j.project_id)}" data-task-jump-type="${escHtml(ctype)}">前往项目</button>`
                : ""
            }
          </div>
        </div>
      `;
    })
    .join("");
}

export function switchWorkspaceTab(tabName, { skipHash = false } = {}) {
  state.activeTab = tabName;
  if (tabName !== "video" && state.liveTimer) {
    clearInterval(state.liveTimer);
    state.liveTimer = null;
  }
  const views = {
    sku: "viewSkuHub",
    image: "viewImageStudio",
    video: "viewVideoStudio",
    assets: "viewAssetExplorer",
    engines: "viewEnginesCi",
    hub: "viewMcpHub",
  };
  Object.entries(views).forEach(([k, domId]) => {
    document.getElementById(domId)?.classList.toggle("hidden", k !== tabName);
  });
  document.querySelectorAll(".nav-tab-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  });

  if (!skipHash) syncUrlHash();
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
  else if (state.activeTab === "hub") renderMcpHub();

  if (state.drawerVariantId) populateDrawer(state.drawerVariantId);
  const taskModal = document.getElementById("taskCenterModal");
  if (taskModal && !taskModal.classList.contains("hidden")) renderTaskCenterModal();
}

state.renderCallback = renderAll;
state.syncUrlHash = syncUrlHash;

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
      await enterStudio();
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
  await enterStudio();
}

async function enterStudio() {
  document.getElementById("loginView").classList.add("hidden");
  document.getElementById("studioView").classList.remove("hidden");
  if (window.location.hash && window.location.hash.startsWith("#/")) {
    await applyHashRoute(window.location.hash);
  } else {
    syncUrlHash();
    renderAll();
  }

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

function setDrawerSubTab(tabKey = "tweak") {
  const valid = ["tweak", "video", "comments"].includes(tabKey) ? tabKey : "tweak";
  state.uiPrefs.drawerSubTab = valid;
  document.querySelectorAll(".ws-drawer-tab").forEach((btn) => {
    const isAct = btn.dataset.drawerTab === valid;
    btn.classList.toggle("active", isAct);
    btn.setAttribute("aria-selected", isAct ? "true" : "false");
  });
  document.getElementById("drawerTabTweak")?.classList.toggle("hidden", valid !== "tweak");
  document.getElementById("drawerTabVideo")?.classList.toggle("hidden", valid !== "video");
  document.getElementById("drawerTabComments")?.classList.toggle("hidden", valid !== "comments");
}

function getShotSiblingVariants(variantId) {
  const v = state.variants.find((x) => x.id === variantId);
  if (!v) return [];
  return state.variants
    .filter((x) => x.shot_id === v.shot_id)
    .sort((a, b) => Number(a.version || 0) - Number(b.version || 0));
}

function navigateDrawerVersion(delta) {
  if (!state.drawerVariantId) return;
  const siblings = getShotSiblingVariants(state.drawerVariantId);
  if (siblings.length <= 1) return;
  const curIdx = siblings.findIndex((x) => x.id === state.drawerVariantId);
  if (curIdx < 0) return;
  const nextIdx = (curIdx + delta + siblings.length) % siblings.length;
  state.drawerVariantId = siblings[nextIdx].id;
  populateDrawer(state.drawerVariantId);
}

function openDrawer(variantId, initialTab = "") {
  state.drawerVariantId = variantId;
  if (initialTab) setDrawerSubTab(initialTab);
  else setDrawerSubTab(state.uiPrefs.drawerSubTab || "tweak");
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

  // 同镜版本切换器
  const siblings = getShotSiblingVariants(variantId);
  const curIdx = Math.max(0, siblings.findIndex((x) => x.id === variantId));
  const prevBtn = document.getElementById("drawerPrevVerBtn");
  const nextBtn = document.getElementById("drawerNextVerBtn");
  const pagerEl = document.getElementById("drawerVerPager");
  if (pagerEl) pagerEl.textContent = `${curIdx + 1}/${Math.max(1, siblings.length)}`;
  if (prevBtn) prevBtn.disabled = siblings.length <= 1;
  if (nextBtn) nextBtn.disabled = siblings.length <= 1;

  const roleLabel = v.frame_role === "end" ? "尾帧" : "首帧";
  const shotMode = shot ? getShotMode(shot) : "ai_story";
  const shotModeMeta = SHOT_MODE_META[shotMode] || SHOT_MODE_META.ai_story;
  const gazeMode = shot ? getShotGazeMode(shot) : "off_camera";
  document.getElementById("drawerShotTag").textContent =
    `[${v.sku_id || proj?.sku_id || "WS-LIP-001"}] ${v.project_id} · ${v.shot_code} · ${roleLabel} v${v.version} (${st.label}) · ${shotModeMeta.label}`;
  document.getElementById("drawerTitle").textContent = shot ? shot.title : v.shot_code;
  document.getElementById("drawerImg").src = v.r2_url;
  document.getElementById("drawerR2Link").href = v.r2_url;
  document.getElementById("drawerVersionMeta").textContent =
    `槽位: ${roleLabel} · 引擎: ${v.engine}${v.seed ? ` · 随机种子:${v.seed}` : ""} · 创建: ${v.created_by}${v.locked_by ? ` · 定稿: ${v.locked_by}` : ""}`;
  document.getElementById("drawerPromptText").textContent = v.prompt;

  // C 轨（hybrid_inpaint）快捷「🖌 涂抹换 SKU」按钮
  const inpaintBtn = document.getElementById("drawerInpaintBtn");
  if (inpaintBtn) {
    inpaintBtn.classList.toggle("hidden", shotMode !== "hybrid_inpaint");
  }

  // 质检黑帧哨兵警示条
  const qcBanner = document.getElementById("drawerQcBanner");
  const isQcBad = v.qc_status === "black_frame" || v.qc_status === "warning";
  qcBanner?.classList.toggle("hidden", !isQcBad);
  if (isQcBad) {
    const qcMsg = document.getElementById("drawerQcMsg");
    if (qcMsg) qcMsg.textContent = v.qc_status === "black_frame" ? "⚠ 质检哨兵检测到疑似黑帧（安全过滤误杀），建议点击右侧一键安全化改写重绘" : "⚠ 画面体积偏小，建议复核或重新生成";
  }

  // 望舒高频提示词预设下拉（微调 + 视频运镜）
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

  // SKU 参考图下拉（标注生活比例 / 棚拍 / 实拍 view_tag）
  const skuId = v.sku_id || proj?.sku_id || "WS-LIP-001";
  const skuRefs = state.skuAssets.filter((a) => a.sku_id === skuId);
  const refSel = document.getElementById("drawerExtraSkuRefSelect");
  if (refSel) {
    const viewTagLabel = (a) => {
      const vt = String(a.view_tag || "").toLowerCase();
      if (vt === "lifestyle") return "[生活比例] ";
      if (vt === "live_plate") return "[实拍] ";
      if (vt === "packshot") return "[棚拍] ";
      return "";
    };
    refSel.innerHTML =
      `<option value="">仅单图微调（不附加额外产品参考图）</option>` +
      skuRefs.map((a) => `<option value="${escHtml(a.r2_url)}">+ 融合 SKU 参考：${viewTagLabel(a)}${escHtml(a.title)}</option>`).join("");
  }

  // 模特参考角度下拉（按 gaze_mode 优先展示「非直视」角度，选中「直视」角度时给琥珀提示）
  const modelWrap = document.getElementById("drawerModelAngleWrap");
  const modelSel = document.getElementById("drawerModelAngleRefSelect");
  const gazeCue = document.getElementById("drawerGazeCue");
  if (modelWrap && modelSel) {
    const modelCode = proj?.model_id || "EU-03";
    const modelObj = (state.models || []).find((m) => m.code === modelCode);
    const angleEntries = [];
    const seenUrls = new Set();
    const pushAngle = (key, url) => {
      const u = String(url || "").trim();
      if (!u || seenUrls.has(u)) return;
      seenUrls.add(u);
      const tag = getModelAngleGazeTag(modelObj, key, u);
      angleEntries.push({ key, url: u, tag });
    };
    if (modelObj?.angles_json) {
      try {
        const parsed = typeof modelObj.angles_json === "string" ? JSON.parse(modelObj.angles_json) : modelObj.angles_json;
        Object.entries(parsed || {}).forEach(([k, u]) => pushAngle(k, u));
      } catch {}
    }
    if (modelObj?.primary_r2_url) pushAngle("主基准", modelObj.primary_r2_url);

    if (angleEntries.length > 0) {
      if (gazeMode === "off_camera") {
        angleEntries.sort((a, b) => (a.tag === "off_camera" ? 0 : 1) - (b.tag === "off_camera" ? 0 : 1));
      }
      modelSel.innerHTML =
        `<option value="" data-gaze-tag="">可选：附加 ${escHtml(modelCode)} 模特参考角度（当前镜头：${gazeMode === "off_camera" ? "非直视优先" : "直视定场"}）</option>` +
        angleEntries
          .map((item) => {
            const gazeLbl = item.tag === "direct" ? "⚠ 直视" : "✓ 非直视";
            return `<option value="${escHtml(item.url)}" data-gaze-tag="${item.tag}">[${gazeLbl}] ${escHtml(modelCode)} · ${escHtml(item.key)}</option>`;
          })
          .join("");
      modelSel.dataset.shotGazeMode = gazeMode;
      modelWrap.classList.remove("hidden");
      gazeCue?.classList.add("hidden");
    } else {
      modelWrap.classList.add("hidden");
      gazeCue?.classList.add("hidden");
    }
  }

  // 视频引擎下拉（含首尾帧衔接与尾帧续写）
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
      .map((p, idx) => `<option value="${escHtml(p.id)}" ${idx === 2 ? "selected" : ""}>盲测对比引擎: ${escHtml(p.name)}</option>`)
      .join("");
    secEngineSel.dataset.loaded = "1";
  }

  // 首尾帧尾帧选择器（自动识别本镜已锁定尾帧，优先推荐 FLF 引擎）
  const sameShotEnds = state.variants.filter((x) => x.shot_id === v.shot_id && x.frame_role === "end" && x.id !== v.id);
  const lockedShotEnd =
    (shot?.locked_end_variant_id && sameShotEnds.find((x) => x.id === shot.locked_end_variant_id)) ||
    sameShotEnds.find((x) => x.status === "locked") ||
    null;

  const endFrameSel = document.getElementById("drawerEndFrameSelect");
  const flfHintEl = document.getElementById("drawerFlfAutoHint");
  if (endFrameSel) {
    const otherVars = state.variants.filter(
      (x) => x.project_id === v.project_id && x.id !== v.id && !sameShotEnds.some((e) => e.id === x.id)
    );
    endFrameSel.innerHTML =
      `<option value="">不指定尾帧（单首帧图生视频）</option>` +
      sameShotEnds
        .map(
          (ev) =>
            `<option value="${escHtml(ev.r2_url)}">★ 本镜尾帧 → ${escHtml(ev.shot_code)} 尾帧 v${ev.version} (${escHtml(statusMeta(ev.status).label)})</option>`
        )
        .join("") +
      otherVars
        .map(
          (ov) =>
            `<option value="${escHtml(ov.r2_url)}">跨镜尾帧 → ${escHtml(ov.shot_code)} ${ov.frame_role === "end" ? "尾帧" : "首帧"} v${ov.version} (${escHtml(statusMeta(ov.status).label)})</option>`
        )
        .join("");

    if (lockedShotEnd?.r2_url) {
      endFrameSel.value = lockedShotEnd.r2_url;
      if (vidEngineSel && vidEngineSel.dataset.flfAutoBoundVid !== v.id) {
        vidEngineSel.value = "fal:veo3.1-flf";
        vidEngineSel.dataset.flfAutoBoundVid = v.id;
      }
      if (flfHintEl) {
        flfHintEl.textContent = `✦ 已自动识别本镜已锁定尾帧 (v${lockedShotEnd.version}) 并切入 FLF 首尾帧衔接模式（优先推荐 Veo 3.1 FLF / Kling 3.0 Pro / Runway Gen-4.5）`;
        flfHintEl.classList.remove("hidden");
      }
    } else if (flfHintEl) {
      flfHintEl.classList.add("hidden");
    }
  }

  // 已有 R2 视频源选择器（用于续写与换产品，零手动贴 URL）
  const srcVidSel = document.getElementById("drawerSourceVideoSelect");
  if (srcVidSel) {
    const existingVideos = state.jobs.filter((j) => j.status === "SUCCEEDED" && j.output_r2_url && j.output_r2_url.endsWith(".mp4"));
    srcVidSel.innerHTML =
      existingVideos.length === 0
        ? `<option value="">当前尚无已归档 R2 视频片段（请先生成任意一段视频）</option>`
        : existingVideos
            .map((j) => `<option value="${escHtml(j.output_r2_url)}">${escHtml(j.project_id)} · ${escHtml(j.shot_code)} (${escHtml(j.engine)})</option>`)
            .join("");
  }

  const motionEl = document.getElementById("drawerMotionInput");
  if (motionEl && motionEl.dataset.boundVid !== v.id) {
    motionEl.value = shot?.default_motion_prompt || "Subtle European cinema camera motion, warm 3200K lighting";
    motionEl.dataset.boundVid = v.id;
  }

  // 批注列表与子标签计数
  const cList = document.getElementById("drawerCommentsList");
  const cmts = state.comments.filter((c) => c.variant_id === v.id);
  const cCountEl = document.getElementById("drawerCommentTabCount");
  if (cCountEl) cCountEl.textContent = String(cmts.length);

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

  setDrawerSubTab(state.uiPrefs.drawerSubTab || "tweak");
  updateDrawerVideoControls();
}

async function setVariantStatus(variantId, status, frameRoleOverride = "") {
  const target = state.variants.find((v) => v.id === variantId);
  if (!target) return;
  const role = frameRoleOverride === "end" ? "end" : frameRoleOverride === "start" ? "start" : target.frame_role === "end" ? "end" : "start";

  const payload = { variant_id: variantId, status, frame_role: role };
  if (status === "locked" && target.qc_status === "black_frame") {
    const form = await openStudioForm({
      title: "强制锁定质检黑帧嫌疑素材",
      description: "该素材被质检哨兵判定为黑帧嫌疑。若你已人工确认画面正常，请填写强制选用的原因后继续锁定。",
      submitText: "确认强制定稿",
      tone: "crimson",
      fields: [
        { name: "reason", label: "强制选用原因", type: "textarea", rows: 2, required: true, placeholder: "例如：暗调艺术光影构图，人工复核无黑屏" },
      ],
    });
    if (!form || !form.reason) {
      showToast("已取消锁定黑帧嫌疑素材", "info");
      return;
    }
    payload.force_override = true;
    payload.override_reason = form.reason;
  }

  if (state.cloudMode) {
    try {
      await apiCall("/variants/status", "POST", payload);
      state.graphState = null;
      await refreshWorkspace();
    } catch (err) {
      return showToast(err.message || "更新分镜帧状态失败", "error");
    }
  } else {
    const shotObj = state.shots.find((s) => s.id === target.shot_id);
    if (status === "locked") {
      state.variants.forEach((v) => {
        const vRole = v.frame_role === "end" ? "end" : "start";
        if (v.shot_id === target.shot_id && vRole === role && v.status === "locked") {
          v.status = "candidate";
          v.locked_by = "";
        }
      });
      target.status = "locked";
      target.frame_role = role;
      target.locked_by = state.user.username;
      if (shotObj) {
        if (role === "end") shotObj.locked_end_variant_id = target.id;
        else shotObj.locked_start_variant_id = target.id;
      }
      state.graphState = null;
    } else {
      target.status = status;
      target.locked_by = "";
      if (shotObj) {
        if (role === "end" && shotObj.locked_end_variant_id === target.id) shotObj.locked_end_variant_id = "";
        if (role === "start" && shotObj.locked_start_variant_id === target.id) shotObj.locked_start_variant_id = "";
      }
    }
    saveLocalDemoStore();
    renderAll();
  }
  showToast(`已将 ${target.shot_code} ${role === "end" ? "尾帧" : "首帧"} v${target.version} 设为「${statusMeta(status).label}」`, "success");
}

// ==================== 弹窗控制（新建/编辑 SKU、新建企划、FCPXML 导出前检视清单 + 离线 ZIP） ====================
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

function buildFallbackSyncScript(pid, manifest = [], preferUpscaled = false) {
  const safePid = String(pid || "WangShu").replace(/[^A-Za-z0-9_.-]/g, "_");
  const lines = [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    `# WangShu Creative OS v4.0 — FCP ${preferUpscaled ? "4K 超分母带" : "1080p 原片"} 极速媒体同步脚本 (${safePid})`,
    `mkdir -p "${safePid}_FCP/media"`,
    `cd "${safePid}_FCP"`,
    `echo ">>> 正在同步 ${manifest.length} 个媒体文件至 media/ ..."`,
    "",
  ];
  manifest.forEach((item) => {
    const fname = String(item.filename || "clip.mp4").replace(/[^A-Za-z0-9_.-]/g, "_");
    const url = String(item.r2_url || "").trim();
    if (!url) return;
    lines.push(`echo "  ↓ media/${fname}"`);
    lines.push(`curl -fSL --retry 3 "${url}" -o "media/${fname}"`);
  });
  lines.push(
    "",
    `echo "✓ 媒体已全部同步至 $(pwd)/media/，将 ${safePid}_WangShu_FCP.fcpxml 放入此目录后双击即可直进 Final Cut Pro！"`
  );
  return lines.join("\n") + "\n";
}

async function openFcpxmlModal(preferUpscaledOverride = null) {
  const pid = state.activeVideoProjectId || state.activeProjectId || "B02-B2_v3";
  const qualitySel = document.getElementById("fcpQualitySelect");
  const preferUpscaled =
    preferUpscaledOverride !== null
      ? Boolean(preferUpscaledOverride)
      : qualitySel
      ? qualitySel.value === "1"
      : false;

  let cfg = null;
  let manifest = [];
  let has4kUpscaled = false;
  let syncScriptSh = "";

  if (state.cloudMode) {
    try {
      const res = await apiCall(
        `/export-fcpxml?project_id=${encodeURIComponent(pid)}&prefer_upscaled=${preferUpscaled ? "1" : "0"}`
      );
      cfg = res.config;
      manifest = res.media_manifest || [];
      has4kUpscaled = Boolean(res.has_4k_upscaled);
      syncScriptSh = String(res.sync_script_sh || "");
    } catch (err) {
      return showToast(err.message, "error");
    }
  } else {
    const proj = state.projects.find((p) => p.id === pid);
    const projShots = state.shots.filter((s) => s.project_id === pid).sort((a, b) => a.sort_order - b.sort_order);
    const viRow = state.skuAssets.find((a) => a.sku_id === "GLOBAL_VI" && a.sub_key === (proj?.vi_overlay_key || "01_wangshu_wordmark_gold"));
    const demoManifest = [];
    if (viRow) {
      demoManifest.push({ filename: `${viRow.sub_key}.png`, media_path: `media/${viRow.sub_key}.png`, r2_url: viRow.r2_url, kind: "image" });
    }
    const audioJobs = state.jobs.filter(
      (j) => j.project_id === pid && j.status === "SUCCEEDED" && (j.job_type === "audio_gen" || String(j.engine || "").startsWith("elevenlabs:"))
    );
    cfg = {
      project_name: `${proj?.sku_id || "WS-LIP-001"}_${pid}_WangShu_FCP_Timeline`,
      sku_id: proj?.sku_id || "WS-LIP-001",
      fps: 24,
      resolution: preferUpscaled ? "2160p" : "1080p",
      lut_preset: proj?.lut_preset || "wangshu_3200k",
      room_tone_r2_url: proj?.room_tone_r2_url || "",
      vi_layers: viRow ? [{ key: viRow.sub_key, name: viRow.title, r2_url: viRow.r2_url, path: `media/${viRow.sub_key}.png`, scale: 0.36, pos_y: 30 }] : [],
      audio_clips: audioJobs.map((aj) => ({
        job_id: aj.id,
        shot_code: aj.shot_code || "",
        engine: aj.engine,
        prompt: aj.prompt || "",
        audio_offset_sec: Number(aj.audio_offset_sec || 0),
        r2_url: aj.output_r2_url || "",
      })),
      shots: projShots.map((s) => {
        const shotTakes = state.jobs.filter(
          (j) =>
            j.project_id === pid &&
            j.shot_code === s.code &&
            j.status === "SUCCEEDED" &&
            j.output_r2_url &&
            j.output_r2_url.endsWith(".mp4") &&
            j.qc_status !== "black_frame"
        );
        return {
          shot_code: s.code,
          title: s.title,
          ru_subtitle: s.ru_subtitle || "",
          edit_duration: s.edit_duration || 3.2,
          trim_in: 0.45,
          takes: shotTakes.map((t, idx) => {
            if (t.upscaled_r2_url) has4kUpscaled = true;
            const chosenUrl = preferUpscaled && t.upscaled_r2_url ? t.upscaled_r2_url : t.output_r2_url;
            const fname = `${s.code}_${idx + 1}_${preferUpscaled && t.upscaled_r2_url ? "4K" : "1080p"}.mp4`;
            demoManifest.push({ filename: fname, media_path: `media/${fname}`, r2_url: chosenUrl, kind: "video" });
            return {
              job_id: t.id,
              role: t.take_role || "candidate",
              r2_url: chosenUrl,
              upscaled: Boolean(preferUpscaled && t.upscaled_r2_url),
              engine: t.engine,
            };
          }),
        };
      }),
    };
    manifest = demoManifest;
  }

  if (!syncScriptSh) {
    syncScriptSh = buildFallbackSyncScript(pid, manifest, preferUpscaled);
  }

  const shotsList = cfg.shots || [];
  const totalTakes = shotsList.reduce((s, sh) => s + (sh.takes?.length || 0), 0);
  const readyShots = shotsList.filter((sh) => (sh.takes?.length || 0) > 0).length;
  latestFcpExportConfig = { pid, cfg, manifest, totalTakes, preferUpscaled, has4kUpscaled, syncScriptSh };

  if (qualitySel) {
    qualitySel.value = preferUpscaled ? "1" : "0";
  }
  const badge4k = document.getElementById("fcp4kAvailBadge");
  if (badge4k) {
    badge4k.textContent = has4kUpscaled ? "✦ 已有 4K 超分母带" : "当前仅 1080p 原片";
    badge4k.className = `ws-badge ${has4kUpscaled ? "ws-badge-ok" : "ws-badge-gold"}`;
  }
  const hint4k = document.getElementById("fcp4kZipHint");
  if (hint4k) {
    hint4k.classList.toggle("hidden", !preferUpscaled);
  }

  const summaryEl = document.getElementById("fcpManifestSummary");
  if (summaryEl) {
    const demoWarnHtml = !state.cloudMode
      ? `<div style="margin-bottom:8px;"><span class="ws-badge ws-badge-warn">⚠ 演示模式：请接入云端后导出真实多轨工程</span></div>`
      : "";
    summaryEl.innerHTML = `
      ${demoWarnHtml}
      <div class="flex-row flex-wrap" style="gap:10px;">
        <span class="ws-badge ws-badge-gold">就绪分镜：${readyShots}/${shotsList.length}</span>
        <span class="ws-badge ${totalTakes > 0 ? "ws-badge-ok" : "ws-badge-err"}">可打包视频片段：${totalTakes} 段</span>
        <span class="ws-badge">俄语旁白 / 音效：${(cfg.audio_clips || []).length} 条</span>
        <span class="ws-badge">透明金标层：${(cfg.vi_layers || []).length} 个</span>
        <span class="ws-badge ws-badge-crimson">待同步媒体：${manifest.length} 个文件 (${preferUpscaled ? "4K 优先" : "1080p"})</span>
      </div>
    `;
  }

  // 分镜级导出前检视清单
  const checklistHost = document.getElementById("fcpChecklistHost");
  if (checklistHost) {
    const blackFrameJobs = state.jobs.filter((j) => j.project_id === pid && j.qc_status === "black_frame");
    checklistHost.innerHTML = `
      <div class="ws-panel-subtle stack-sm" style="max-height:220px;overflow-y:auto;">
        <div class="flex-row justify-between">
          <span class="text-xs text-ivory" style="font-weight:600;">导出前逐镜检视清单</span>
          <span class="text-xxs text-muted">自动跳过前 0.45 秒解冻帧与黑帧异常片段</span>
        </div>
        ${
          shotsList.length === 0
            ? `<div class="text-xs text-muted">当前项目暂无分镜。</div>`
            : shotsList
                .map((sh) => {
                  const cnt = sh.takes?.length || 0;
                  const hasPrimary = (sh.takes || []).some((t) => t.role === "primary" || t.take_role === "primary");
                  const has4k = (sh.takes || []).some((t) => t.upscaled || t.upscaled_r2_url);
                  const badCnt = blackFrameJobs.filter((j) => j.shot_code === sh.shot_code).length;
                  return `
                    <div class="ws-fcp-check-row">
                      <div class="flex-row flex-wrap" style="gap:6px;">
                        <span class="ws-badge ${cnt > 0 ? "ws-badge-ok" : "ws-badge-err"}">${cnt > 0 ? (hasPrimary ? "✓ 主选就绪" : "◎ 暂用候选") : "✕ 缺视频"}</span>
                        <span class="text-xs text-ivory" style="font-weight:600;">${escHtml(sh.shot_code)} · ${escHtml(sh.title || "")}</span>
                        <span class="text-xxs text-muted mono">${Number(sh.edit_duration || 3.2).toFixed(1)}s</span>
                        ${has4k ? `<span class="ws-badge ws-badge-gold">4K</span>` : ""}
                        ${badCnt > 0 ? `<span class="ws-badge ws-badge-warn">已拦截 ${badCnt} 条黑帧</span>` : ""}
                      </div>
                      <div class="text-xxs text-muted">${cnt > 0 ? `${cnt} 段视频入轨` : "未生成视频，导出时将跳过"}${sh.ru_subtitle ? ` · 字幕: ${escHtml(sh.ru_subtitle)}` : ""}</div>
                    </div>
                  `;
                })
                .join("")
        }
      </div>
    `;
  }

  const zeroAlert = document.getElementById("fcpZeroTakesAlert");
  const zipBtn = document.getElementById("downloadFcpZipBtn");
  const hasPlayableTakes = totalTakes > 0;
  zeroAlert?.classList.toggle("hidden", hasPlayableTakes);
  if (zipBtn) {
    zipBtn.disabled = !hasPlayableTakes;
    zipBtn.title = hasPlayableTakes
      ? preferUpscaled
        ? "4K 媒体较大，建议优先使用上方 sync_media.sh 脚本；点击仍可尝试浏览器 ZIP 打包"
        : "一键打包 .fcpxml 与全部离线视频/音频/金标媒体"
      : "尚无已生成的视频片段，无法打包有效离线工程";
  }

  document.getElementById("jsonModalTitle").textContent = `导出 Final Cut Pro v1.10 多轨工程 (${pid})`;
  document.getElementById("jsonModalDesc").textContent =
    "自动将主选片段放入主轨、试演片段编入试演集，挂载 L-Cut 俄语旁白/底噪、俄语字幕及透明 WANGSHU 金标层。";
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
  if (!latestFcpExportConfig.totalTakes) {
    return showToast("当前项目尚无任何可打包的视频片段，请先生成视频后再导出 ZIP", "error");
  }
  if (!window.JSZip) {
    return showToast("JSZip 库尚未加载完成，请稍后重试", "error");
  }
  const { pid, manifest, preferUpscaled } = latestFcpExportConfig;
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
      const resp = await fetch(
        `/api/export-fcpxml?project_id=${encodeURIComponent(pid)}&format=xml&prefer_upscaled=${preferUpscaled ? "1" : "0"}`,
        {
          headers: { Authorization: `Bearer ${state.token}` },
        }
      );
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
          const proceed = await openStudioConfirm({
            title: "离线工程包体积超过浏览器安全上限",
            message: `已下载媒体总体积达到 ${totalMb} MB（超过 200 MB 浏览器内存保护阈值），继续打包可能导致页面卡顿。\n\n建议点击「暂停打包」改用 .fcpxml + 媒体直链清单；若需强行继续请点击「继续打包」。`,
            confirmText: "继续打包",
            cancelText: "暂停打包",
            tone: "crimson",
          });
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
        `WangShu Creative OS v3.3 — Final Cut Pro 离线工程包`,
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
    btn.disabled = !latestFcpExportConfig?.totalTakes;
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
    syncUrlHash();
  });

  document.getElementById("openNewSkuModalBtn").addEventListener("click", () => openSkuModal(""));
  document.getElementById("globalRefreshBtn").addEventListener("click", async () => {
    state.graphState = null;
    state.uiPrefs.pendingLiveUpdate = false;
    await refreshWorkspace();
    if (state.activeTab === "assets") await loadAssetsOverview();
    showToast("已同步最新工作台数据", "success");
  });

  // 全局任务中心
  document.getElementById("openTaskCenterBtn")?.addEventListener("click", () => {
    renderTaskCenterModal();
    document.getElementById("taskCenterModal")?.classList.remove("hidden");
  });
  document.getElementById("closeTaskCenterBtn")?.addEventListener("click", () => {
    document.getElementById("taskCenterModal")?.classList.add("hidden");
  });
  document.getElementById("taskCenterModal")?.addEventListener("click", (e) => {
    if (e.target.id === "taskCenterModal") document.getElementById("taskCenterModal")?.classList.add("hidden");
  });
  document.getElementById("taskCenterPollBtn")?.addEventListener("click", async () => {
    if (state.cloudMode) {
      try {
        await apiCall("/jobs/poll", "POST", {});
        await refreshWorkspace();
        renderTaskCenterModal();
        showToast("已刷新全部 AI 任务状态", "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    } else {
      renderTaskCenterModal();
      showToast("演示模式下已刷新本地任务列表", "info");
    }
  });

  document.querySelectorAll(".nav-tab-btn").forEach((btn) => {
    if (btn.dataset.tab) {
      btn.addEventListener("click", () => switchWorkspaceTab(btn.dataset.tab));
    }
  });

  // URL Hash 浏览器前进/后退响应
  window.addEventListener("hashchange", () => {
    if (!state.user) return;
    applyHashRoute(window.location.hash).catch(() => {});
  });

  // 全局键盘快捷键：Escape 关闭最上层弹窗 / 抽屉内支持 L、T、←、→
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      const dialogModal = document.getElementById("studioDialogModal");
      if (dialogModal && !dialogModal.classList.contains("hidden")) {
        e.preventDefault();
        closeStudioDialog(null);
        return;
      }
      const closeOrder = ["taskCenterModal", "jsonModal", "campaignModal", "skuModal"];
      for (const id of closeOrder) {
        const el = document.getElementById(id);
        if (el && !el.classList.contains("hidden")) {
          e.preventDefault();
          el.classList.add("hidden");
          return;
        }
      }
      if (state.drawerVariantId) {
        e.preventDefault();
        closeDrawer();
      }
      return;
    }

    // 审片抽屉快捷操作（输入框聚焦时不拦截）
    if (state.drawerVariantId) {
      const dialogOpen = !document.getElementById("studioDialogModal")?.classList.contains("hidden");
      if (dialogOpen) return;
      const tag = (document.activeElement?.tagName || "").toUpperCase();
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        navigateDrawerVersion(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        navigateDrawerVersion(1);
      } else if (e.key === "l" || e.key === "L") {
        e.preventDefault();
        setVariantStatus(state.drawerVariantId, "locked");
      } else if (e.key === "t" || e.key === "T") {
        e.preventDefault();
        setVariantStatus(state.drawerVariantId, "needs_tweak");
      }
    }
  });

  // 全局事件委托
  document.body.addEventListener("click", async (e) => {
    const quickLock = e.target.closest("[data-quick-lock]");
    if (quickLock) return setVariantStatus(quickLock.dataset.quickLock, "locked", quickLock.dataset.frameRole || "");

    const openDrw = e.target.closest("[data-open-drawer]");
    if (openDrw) return openDrawer(openDrw.dataset.openDrawer, openDrw.dataset.drawerTab || "");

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

    const taskJumpBtn = e.target.closest("[data-task-jump-project]");
    if (taskJumpBtn) {
      document.getElementById("taskCenterModal")?.classList.add("hidden");
      const pid = taskJumpBtn.dataset.taskJumpProject;
      const ctype = taskJumpBtn.dataset.taskJumpType || "video";
      if (ctype === "image") state.activeImageProjectId = pid;
      else state.activeVideoProjectId = pid;
      state.graphState = null;
      await refreshWorkspace(pid);
      switchWorkspaceTab(ctype === "image" ? "image" : "video");
      return;
    }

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
      if (useRefBtn.disabled) return;
      const u = useRefBtn.dataset.useRefInImage;
      if (!state.selectedRefUrls.includes(u)) {
        if (state.selectedRefUrls.length >= 4) state.selectedRefUrls.shift();
        state.selectedRefUrls.push(u);
      }
      switchWorkspaceTab("image");
      showToast("已将该参考图加入平面工坊多图融合面板", "success");
      return;
    }

    const useViBtn = e.target.closest("[data-use-vi-overlay]");
    if (useViBtn) {
      state.compositorViKey = useViBtn.dataset.useViOverlay;
      switchWorkspaceTab("image");
      showToast("已将该透明品牌 VI 载入海报落版合成器", "success");
      return;
    }

    if (e.target.id === "openFcpExportBtn" || e.target.closest("[data-open-fcp-export]")) {
      return openFcpxmlModal();
    }
  });

  // ==================== 抽屉内部事件 ====================
  document.getElementById("closeDrawerBtn").addEventListener("click", closeDrawer);
  document.getElementById("drawerPrevVerBtn")?.addEventListener("click", () => navigateDrawerVersion(-1));
  document.getElementById("drawerNextVerBtn")?.addEventListener("click", () => navigateDrawerVersion(1));
  document.getElementById("drawerBackdrop").addEventListener("click", (e) => {
    if (e.target.id === "drawerBackdrop") closeDrawer();
  });

  document.querySelectorAll(".ws-drawer-tab").forEach((btn) => {
    btn.addEventListener("click", () => setDrawerSubTab(btn.dataset.drawerTab));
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
      showToast(`已填入当前版本随机种子: ${v.seed}`, "info");
    } else {
      showToast("当前版本未记录固定随机种子（新生成版本将自动记录）", "info");
    }
  });

  document.getElementById("drawerInpaintBtn")?.addEventListener("click", () => {
    const v = state.variants.find((x) => x.id === state.drawerVariantId);
    if (!v) return;
    const shot = state.shots.find((s) => s.id === v.shot_id);
    const proj = state.projects.find((p) => p.id === v.project_id);
    const skuId = v.sku_id || proj?.sku_id || "WS-LIP-001";
    const skuRefs = state.skuAssets.filter((a) => a.sku_id === skuId && a.asset_role !== "lineart");
    openSkuInpaintModal({
      project: proj || { id: v.project_id, sku_id: skuId, model_id: "EU-03" },
      shot: shot || { id: v.shot_id, code: v.shot_code, title: v.shot_code },
      baseVariant: v,
      skuAssets: skuRefs,
      onSubmitted: async () => {
        closeDrawer();
        if (state.cloudMode) await refreshWorkspace(proj?.id || v.project_id);
        else renderAll();
      },
    });
  });

  document.getElementById("drawerModelAngleRefSelect")?.addEventListener("change", (e) => {
    const sel = e.currentTarget;
    const opt = sel.options[sel.selectedIndex];
    const gazeTag = opt?.dataset?.gazeTag || "";
    const shotGaze = sel.dataset.shotGazeMode || "off_camera";
    const cue = document.getElementById("drawerGazeCue");
    if (cue) {
      cue.classList.toggle("hidden", !(shotGaze === "off_camera" && gazeTag === "direct"));
    }
  });

  document.getElementById("drawerSafeRedrawBtn").addEventListener("click", async () => {
    if (!state.drawerVariantId) return;
    if (!state.cloudMode) return showToast("云端模式下可执行一键安全化改写重绘", "info");
    try {
      const res = await apiCall("/tweak", "POST", {
        variant_id: state.drawerVariantId,
        instruction: "Luxury cosmetics editorial clean macro close-up portrait, refined natural studio lighting",
        count: 1,
        safe_rewrite: true,
      });
      showToast("已执行安全词改写并重新提交生成", "success");
      if (res?.gaze_warning) showToast(`👁 视线提示：${res.gaze_warning}`, "info");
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
    const modelAngleRef = document.getElementById("drawerModelAngleRefSelect")?.value || "";
    const extraRefs = [extraRef, modelAngleRef].filter(Boolean);
    const seedRaw = document.getElementById("drawerTweakSeedInput").value.trim();
    if (!instruction) return showToast("请输入微调指令或选择望舒高频预设词", "error");
    if (!state.cloudMode) return showToast("云端模式下可提交真实 Flux Kontext 微调队列", "info");

    const estCost = estimateClientCostUsd(extraRefs.length > 0 ? "fal:flux-kontext-multi" : "fal:flux-kontext", { count });
    if (count > 1) {
      const ok = await openStudioConfirm({
        title: "确认提交多张微调衍生",
        message: `本次将衍生 ${count} 张微调候选图，预估消耗 ${formatUsd(estCost)}。\n成片完成后将自动归档至 R2 与当前分镜。`,
        confirmText: `确认提交 (${formatUsd(estCost)})`,
        tone: "gold",
      });
      if (!ok) return;
    }

    try {
      const res = await apiCall("/tweak", "POST", {
        variant_id: vid,
        instruction,
        count,
        seed: seedRaw ? Number(seedRaw) : null,
        extra_ref_urls: extraRefs,
      });
      document.getElementById("drawerTweakInput").value = "";
      showToast(`已提交 ${count} 张微调任务（预估 ${formatUsd(estCost)}），成片将自动归档`, "success");
      if (res?.gaze_warning) showToast(`👁 视线提示：${res.gaze_warning}`, "info");
      if (res?.hybrid_step1_filtered) showToast("✦ C 轨步骤 1 已自动过滤棚拍图，确保人物自然姿态", "info");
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
    if (shootoutList) {
      const ok = await openStudioConfirm({
        title: "确认提交双引擎盲测对比",
        message: `将并发调用 ${shootoutList.join(" + ")} 生成 ${duration} 秒视频片段进行盲测对比。\n本次预估消耗 ${formatUsd(estCost)}。`,
        confirmText: `确认并发生成 (${formatUsd(estCost)})`,
        tone: "crimson",
      });
      if (!ok) return;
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
  document.getElementById("skuModal").addEventListener("click", (e) => {
    if (e.target.id === "skuModal") document.getElementById("skuModal").classList.add("hidden");
  });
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
  document.getElementById("campaignModal").addEventListener("click", (e) => {
    if (e.target.id === "campaignModal") document.getElementById("campaignModal").classList.add("hidden");
  });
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

  // ==================== FCPXML & 一键打包离线 ZIP / 4K 极速同步脚本弹窗 ====================
  document.getElementById("closeJsonModalBtn").addEventListener("click", () => document.getElementById("jsonModal").classList.add("hidden"));
  document.getElementById("jsonModal").addEventListener("click", (e) => {
    if (e.target.id === "jsonModal") document.getElementById("jsonModal").classList.add("hidden");
  });
  document.getElementById("fcpQualitySelect")?.addEventListener("change", (e) => {
    openFcpxmlModal(e.target.value === "1");
  });
  document.getElementById("copyFcpSyncScriptBtn")?.addEventListener("click", async () => {
    const script = latestFcpExportConfig?.syncScriptSh || "";
    if (!script) return showToast("当前暂无可复制的同步脚本", "error");
    try {
      await navigator.clipboard.writeText(script);
      showToast("已复制 4K 极速同步脚本至剪贴板，在终端粘贴运行即可秒速同步 media/", "success");
    } catch {
      const ta = document.createElement("textarea");
      ta.value = script;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      showToast("已复制同步脚本至剪贴板", "success");
    }
  });
  document.getElementById("downloadFcpSyncScriptBtn")?.addEventListener("click", () => {
    const script = latestFcpExportConfig?.syncScriptSh || "";
    const pid = latestFcpExportConfig?.pid || state.activeVideoProjectId || "WangShu";
    if (!script) return showToast("当前暂无可下载的同步脚本", "error");
    const blob = new Blob([script], { type: "text/x-shellscript;charset=utf-8" });
    const dlUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = dlUrl;
    a.download = `${pid}_sync_media.sh`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(dlUrl);
    showToast(`已下载 ${pid}_sync_media.sh（运行 chmod +x 后执行即可拉齐媒体）`, "success");
  });
  document.getElementById("downloadFcpZipBtn").addEventListener("click", downloadFcpOfflineZip);

  document.getElementById("downloadFcpxmlBtn").addEventListener("click", async () => {
    if (!state.cloudMode) return showToast("云端模式下支持直接下载原生 .fcpxml 文件", "error");
    try {
      const pid = state.activeVideoProjectId || state.activeProjectId || "B02-B2_v3";
      const preferUpscaled = latestFcpExportConfig?.preferUpscaled ? "1" : "0";
      const resp = await fetch(
        `/api/export-fcpxml?project_id=${encodeURIComponent(pid)}&format=xml&prefer_upscaled=${preferUpscaled}`,
        {
          headers: { Authorization: `Bearer ${state.token}` },
        }
      );
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const xmlText = await resp.text();
      const blob = new Blob([xmlText], { type: "application/xml;charset=utf-8" });
      const dlUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = dlUrl;
      a.download = `${pid}_WangShu_FCP${preferUpscaled === "1" ? "_4K" : ""}.fcpxml`;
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
      await enterStudio();
    } catch {
      safeRemoveStorage("ws_studio_token");
    }
  }
});

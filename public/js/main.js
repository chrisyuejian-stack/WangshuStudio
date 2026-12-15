/**
 * 望舒 WangShu Creative OS v3.0 — 前端主控制器
 * 连接五大工作区、全局 SKU 选择器、统一微调/多引擎视频抽屉以及 SKU / 企划 / R2 上传 / FCPXML 弹窗
 */

import { DEMO_USERS } from "./demo_seed.js";
import {
  state,
  escHtml,
  statusMeta,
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
  fileToDataUrl,
} from "./state.js";
import { renderSkuHub } from "./views/sku_hub.js";
import { renderImageStudio } from "./views/image_studio.js";
import { renderVideoStudio } from "./views/video_studio.js";
import { renderAssetExplorer } from "./views/asset_explorer.js";
import { renderEnginesAndCi } from "./views/engines_ci.js";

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

  if (tabName === "assets" && !state.assetsOverview) {
    loadAssetsOverview();
  } else {
    renderAll();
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
    errEl.textContent = "用户名或密码错误（默认账号：chris / wangshu2026）";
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
  document.getElementById("drawerVersionMeta").textContent = `引擎: ${v.engine} · 创建: ${v.created_by}${v.locked_by ? ` · 锁定: ${v.locked_by}` : ""}`;
  document.getElementById("drawerPromptText").textContent = v.prompt;

  // 填充微调可选附加 SKU 参考图下拉框（实现微调时一键把口红参考图融进去）
  const skuId = v.sku_id || proj?.sku_id || "WS-LIP-001";
  const skuRefs = state.skuAssets.filter((a) => a.sku_id === skuId);
  const refSel = document.getElementById("drawerExtraSkuRefSelect");
  if (refSel) {
    refSel.innerHTML =
      `<option value="">仅单图微调（不附加额外产品参考图）</option>` +
      skuRefs.map((a) => `<option value="${escHtml(a.r2_url)}">+ 融合 SKU 参考：${escHtml(a.title)}</option>`).join("");
  }

  // 填充视频引擎下拉框（Runway Gen-4.5 / Turbo / Kling 3.0 Pro / Veo 3.1 / Aleph 2.0）
  const vidEngineSel = document.getElementById("drawerVideoEngineSelect");
  if (vidEngineSel && vidEngineSel.dataset.loaded !== "1") {
    const vidProviders = state.providers.filter((p) => p.capability.startsWith("video."));
    vidEngineSel.innerHTML = vidProviders
      .map((p) => `<option value="${escHtml(p.id)}">${escHtml(p.name)}</option>`)
      .join("");
    vidEngineSel.dataset.loaded = "1";
  }

  // 填充 Kling 首尾帧过渡可选尾帧下拉框
  const endFrameSel = document.getElementById("drawerEndFrameSelect");
  if (endFrameSel) {
    const otherVars = state.variants.filter((x) => x.project_id === v.project_id && x.id !== v.id);
    endFrameSel.innerHTML =
      `<option value="">不指定尾帧（标准单首帧生视频）</option>` +
      otherVars.map((ov) => `<option value="${escHtml(ov.r2_url)}">尾帧过渡至 -> ${escHtml(ov.shot_code)} v${ov.version}</option>`).join("");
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
}

async function setVariantStatus(variantId, status) {
  const target = state.variants.find((v) => v.id === variantId);
  if (!target) return;
  if (state.cloudMode) {
    await apiCall("/variants/status", "POST", { variant_id: variantId, status });
    await refreshWorkspace();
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

// ==================== 弹窗控制（新建/编辑 SKU、新建双轨企划、R2 上传、FCPXML 导出） ====================
function openSkuModal(editSkuId = "") {
  const existing = editSkuId ? state.skus.find((s) => s.id === editSkuId) : null;
  document.getElementById("skuModalTitle").textContent = existing ? `编辑 SKU 档案 · ${existing.code}` : "新建望舒 SKU 数字孪生档案";
  document.getElementById("skuCodeInput").value = existing?.code || "";
  document.getElementById("skuCodeInput").readOnly = Boolean(existing);
  document.getElementById("skuNameZhInput").value = existing?.name_zh || "";
  document.getElementById("skuNameRuInput").value = existing?.name_ru || "";
  document.getElementById("skuCategoryInput").value = existing?.category || "唇部彩妆";
  document.getElementById("skuHeroShadeInput").value = existing?.hero_shade || "";
  document.getElementById("skuCoverUrlInput").value = existing?.cover_r2_url || "";
  document.getElementById("skuPromptAnchorInput").value = existing?.prompt_anchor || "";
  document.getElementById("skuSellingPointsInput").value = existing?.selling_points || "";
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

function openR2UploadModal(defaultSkuId = "WS-LIP-001") {
  const skuId = defaultSkuId === "ALL" ? "WS-LIP-001" : defaultSkuId;
  document.getElementById("r2UpSkuSelect").innerHTML = state.skus
    .map((s) => `<option value="${escHtml(s.id)}" ${s.id === skuId ? "selected" : ""}>${escHtml(s.code)} · ${escHtml(s.name_zh)}</option>`)
    .join("") + `<option value="GLOBAL_VI">GLOBAL_VI · 品牌通用透明金标/印章</option>`;
  document.getElementById("r2UpFolderInput").value = `sku/${skuId}/refs`;
  document.getElementById("r2UpTitleInput").value = "";
  document.getElementById("r2UpFileInput").value = "";
  document.getElementById("r2UploadModal").classList.remove("hidden");
}

async function openFcpxmlModal() {
  const pid = state.activeVideoProjectId || state.activeProjectId || "B02-B2_v3";
  let cfg = null;
  if (state.cloudMode) {
    try {
      const res = await apiCall(`/export-fcpxml?project_id=${encodeURIComponent(pid)}`);
      cfg = res.config;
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
      vi_layers: viRow ? [{ key: viRow.sub_key, name: viRow.title, r2_url: viRow.r2_url, scale: 0.36, pos_y: 30 }] : [],
      shots: projShots.map((s) => ({
        shot_code: s.code,
        title: s.title,
        ru_subtitle: s.ru_subtitle || "",
        edit_duration: s.edit_duration || 3.2,
        trim_in: 0.45,
        takes: [],
      })),
    };
  }
  document.getElementById("jsonModalTitle").textContent = `导出 Final Cut Pro v1.10 多轨工程 (${pid})`;
  document.getElementById("jsonModalDesc").textContent = "已自动整合 24fps、前 0.45s 解冻帧裁剪、主选 Take 置顶 <audition>、俄语 Basic Title 字幕轨、透明 WANGSHU 鎏金主标层与配音轨。";
  document.getElementById("jsonModalTextarea").value = JSON.stringify(cfg, null, 2);
  document.getElementById("confirmImportJsonBtn").classList.add("hidden");
  document.getElementById("downloadFcpxmlBtn").classList.remove("hidden");
  document.getElementById("jsonModal").classList.remove("hidden");
}

// ==================== 全局事件绑定 ====================
window.addEventListener("DOMContentLoaded", async () => {
  if ("serviceWorker" in navigator && window.location.protocol === "https:") {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }

  // 登录表单
  document.getElementById("loginForm").addEventListener("submit", (e) => {
    e.preventDefault();
    handleLogin(document.getElementById("loginUser").value, document.getElementById("loginPass").value);
  });

  document.querySelectorAll(".quick-acct").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.getElementById("loginUser").value = btn.dataset.quickUser;
      document.getElementById("loginPass").value = btn.dataset.quickPass;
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

  // 顶栏 SKU 切换器 & 主导航
  document.getElementById("globalSkuSelect").addEventListener("change", async (e) => {
    state.activeSkuId = e.target.value;
    state.assetsOverview = null;
    const skuProjs = getSkuProjects();
    if (skuProjs[0]) state.activeProjectId = skuProjs[0].id;
    await refreshWorkspace();
  });

  document.getElementById("openNewSkuModalBtn").addEventListener("click", () => openSkuModal(""));
  document.getElementById("globalRefreshBtn").addEventListener("click", async () => {
    await refreshWorkspace();
    if (state.activeTab === "assets") await loadAssetsOverview();
    showToast("已同步最新工作台数据", "success");
  });

  document.querySelectorAll(".nav-tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchWorkspaceTab(btn.dataset.tab));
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

    const jumpCampBtn = e.target.closest("[data-jump-campaign]");
    if (jumpCampBtn) {
      const pid = jumpCampBtn.dataset.jumpCampaign;
      const ctype = jumpCampBtn.dataset.jumpType || "video";
      if (ctype === "image") state.activeImageProjectId = pid;
      else state.activeVideoProjectId = pid;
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

    const openUpBtn = e.target.closest("[data-open-r2-upload]");
    if (openUpBtn) return openR2UploadModal(openUpBtn.dataset.openR2Upload);

    if (e.target.id === "openFcpExportBtn") return openFcpxmlModal();
    if (e.target.id === "openImportJsonBtn") {
      document.getElementById("jsonModalTitle").textContent = "导入批量母板清单 JSON 并落库 D1";
      document.getElementById("jsonModalDesc").textContent = "粘贴包含 panels: [{ id, title, lip_state, r2_url, prompt }] 的 JSON 清单，一键写入云端版本树。";
      document.getElementById("jsonModalTextarea").value = "";
      document.getElementById("confirmImportJsonBtn").classList.remove("hidden");
      document.getElementById("downloadFcpxmlBtn").classList.add("hidden");
      document.getElementById("jsonModal").classList.remove("hidden");
    }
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

  document.querySelectorAll(".preset-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const box = document.getElementById("drawerTweakInput");
      box.value = box.value ? `${box.value}; ${chip.dataset.preset}` : chip.dataset.preset;
    });
  });

  document.getElementById("drawerSubmitTweakBtn").addEventListener("click", async () => {
    const vid = state.drawerVariantId;
    const instruction = document.getElementById("drawerTweakInput").value.trim();
    const count = Number(document.getElementById("drawerTweakCount").value) || 1;
    const extraRef = document.getElementById("drawerExtraSkuRefSelect").value;
    if (!instruction) return showToast("请输入微调指令或点选快捷预设", "error");
    if (!state.cloudMode) return showToast("云端模式下可提交真实 Flux Kontext 微调队列", "info");

    try {
      await apiCall("/tweak", "POST", {
        variant_id: vid,
        instruction,
        count,
        extra_ref_urls: extraRef ? [extraRef] : [],
      });
      document.getElementById("drawerTweakInput").value = "";
      showToast(`已提交 ${count} 张${extraRef ? "人货多图融合" : "连续性"}微调任务`, "success");
      await refreshWorkspace();
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  document.getElementById("drawerVideoEngineSelect").addEventListener("change", (e) => {
    const val = e.target.value;
    document.getElementById("drawerAlephVideoInput").classList.toggle("hidden", val !== "runway:aleph2");
    document.getElementById("drawerEndFrameWrap").classList.toggle("hidden", val !== "fal:kling-v3-pro");
  });

  document.getElementById("drawerSubmitVideoBtn").addEventListener("click", async () => {
    const v = state.variants.find((x) => x.id === state.drawerVariantId);
    if (!v) return;
    const model = document.getElementById("drawerVideoEngineSelect").value;
    const duration = Number(document.getElementById("drawerVideoDurSelect").value) || 5;
    const motion = document.getElementById("drawerMotionInput").value.trim();
    const srcVid = document.getElementById("drawerAlephVideoInput").value.trim();
    const endFrame = document.getElementById("drawerEndFrameSelect").value;

    if (!motion) return showToast("请输入镜头运动提示词", "error");
    if (model === "runway:aleph2" && !srcVid) return showToast("Aleph 2.0 需填写原实拍视频 R2 URL", "error");
    if (!state.cloudMode) return showToast("云端模式下可调用多引擎视频生成", "info");

    try {
      await apiCall("/video", "POST", {
        variant_id: v.id,
        model,
        duration,
        motion_prompt: motion,
        source_video_url: srcVid,
        end_image_url: endFrame,
      });
      showToast(`已推送 ${v.shot_code} v${v.version} 至 ${model} 视频队列`, "success");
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
      cover_r2_url: document.getElementById("skuCoverUrlInput").value.trim(),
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

  // ==================== 本地文件直传 R2 弹窗 ====================
  document.getElementById("closeR2UploadModalBtn").addEventListener("click", () => document.getElementById("r2UploadModal").classList.add("hidden"));
  document.getElementById("r2UpSkuSelect").addEventListener("change", (e) => {
    const v = e.target.value;
    document.getElementById("r2UpFolderInput").value = v === "GLOBAL_VI" ? "brand/vi" : `sku/${v}/refs`;
  });

  document.getElementById("r2UploadForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.cloudMode) return showToast("请在云端模式下直传文件至 R2", "error");
    const file = document.getElementById("r2UpFileInput").files?.[0];
    if (!file) return showToast("请选择本地图片、视频或音频文件", "error");

    const btn = document.getElementById("r2UploadSubmitBtn");
    btn.disabled = true;
    btn.textContent = "正在直传 Cloudflare R2...";
    try {
      const dataUrl = await fileToDataUrl(file);
      const skuId = document.getElementById("r2UpSkuSelect").value;
      const role = document.getElementById("r2UpRoleSelect").value;
      await apiCall("/r2/upload", "POST", {
        data_url: dataUrl,
        filename: file.name,
        folder: document.getElementById("r2UpFolderInput").value.trim(),
        sku_id: skuId,
        title: document.getElementById("r2UpTitleInput").value.trim() || file.name,
        asset_role: role,
        sync_notion: true,
      });
      document.getElementById("r2UploadModal").classList.add("hidden");
      showToast("文件已直传 R2 并完成索引绑定", "success");
      await refreshWorkspace();
      if (state.activeTab === "assets") await loadAssetsOverview();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "上传并归档至 R2";
    }
  });

  // ==================== JSON 导入落库 D1 & FCPXML 下载弹窗 ====================
  document.getElementById("closeJsonModalBtn").addEventListener("click", () => document.getElementById("jsonModal").classList.add("hidden"));
  document.getElementById("copyJsonBtn").addEventListener("click", () => {
    navigator.clipboard?.writeText(document.getElementById("jsonModalTextarea").value);
    showToast("已复制到剪贴板", "success");
  });

  document.getElementById("confirmImportJsonBtn").addEventListener("click", async () => {
    try {
      const parsed = JSON.parse(document.getElementById("jsonModalTextarea").value);
      const panels = parsed.panels || [];
      if (!panels.length) throw new Error("未检测到 panels 数组");
      const pid = state.activeProjectId || "B02-B2_v3";
      const shots = panels.map((p, i) => ({
        id: `${pid}_${p.id || `M-${i + 1}`}`,
        project_id: pid,
        code: p.id || `M-${i + 1}`,
        sort_order: p.order || i + 1,
        title: p.title || p.id,
        lip_state: p.lip_state || "",
        edit_duration: 3.2,
      }));
      const variants = panels.map((p, i) => ({
        project_id: pid,
        shot_id: `${pid}_${p.id || `M-${i + 1}`}`,
        shot_code: p.id || `M-${i + 1}`,
        version: 1,
        r2_url: p.r2_url,
        prompt: p.prompt || "",
        tweak_note: "JSON 清单导入",
        sku_id: state.activeSkuId === "ALL" ? "WS-LIP-001" : state.activeSkuId,
      }));

      if (state.cloudMode) {
        await apiCall("/ingest", "POST", { shots, variants });
        await refreshWorkspace(pid);
      } else {
        state.shots.push(...shots);
        state.variants.push(...variants);
        saveLocalDemoStore();
        renderAll();
      }
      document.getElementById("jsonModal").classList.add("hidden");
      showToast(`已成功导入 ${variants.length} 张母板至数据库`, "success");
    } catch (err) {
      showToast(`导入失败: ${err.message}`, "error");
    }
  });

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

  // 自动探测并恢复已登录会话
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

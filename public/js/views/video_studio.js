/**
 * 望舒 WangShu Creative OS v3.3 — 工作区 3：商业视频广告工坊 (Ad Video Studio)
 * 核心能力：
 *  1. 顶部 5 步制作流程条 + 动态「下一步」主引导按钮
 *  2. 「卡片视图」⇄「胶片横排」⇄「节点画布」三视图切换（节点画布自动隐藏卡片专属控件并收起过程流）
 *  3. Live 实时同步零打断护栏（编辑/弹窗/折叠面板展开时不强制重绘，顶部柔和提示条一键同步）
 *  4. 站内高定弹窗全面替代原生 prompt/confirm + 支持删除分镜 + 生成中动态占位卡片
 *  5. 人类可读中文导演过程流 + 粗剪连播主选/候选来源徽章 + 前端纯黑图/破图哨兵
 */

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
} from "../state.js";
import { renderVideoNodeGraph, focusGraphTarget, applyLiveGraphSnapshot } from "./video_node_graph.js";
import {
  renderVideoQaAndTrimHtml,
  mountVideoQaAndTrim,
  getJobTrimBounds,
} from "../video_qa_strip.js";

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
  audio_ready: "音频就绪",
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

function isVideoJob(job) {
  const jt = String(job?.job_type || "");
  const eng = String(job?.engine || "");
  return (
    jt === "live_footage" ||
    eng === "live:camera" ||
    jt.startsWith("runway") ||
    jt === "video_i2v" ||
    jt === "video_flf" ||
    jt === "video_extend" ||
    eng.startsWith("runway:") ||
    eng.includes("kling") ||
    eng.includes("veo") ||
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
  const u = String(job?.output_r2_url || "");
  return (
    job?.status === "SUCCEEDED" &&
    Boolean(u) &&
    (/\.(mp4|mov|webm)(\?|$)/i.test(u) || u.startsWith("blob:"))
  );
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

  // 兜底：从全局 variants / jobs / shots 反查可读标题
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

function renderGeneratingCardHtml(job, compact = false) {
  const stTxt = jobStatusText(job.status);
  const kindLabel = isVideoJob(job) ? "🎬 视频生成中" : "✦ 分镜帧生成中";
  const promptSnippet = String(job.prompt || "云端正在渲染中，完成后自动入库并刷新画面…");
  if (compact) {
    return `
      <div class="ws-generating-card" style="flex:0 0 156px;min-height:190px;padding:10px;">
        <div class="flex-row justify-between" style="gap:4px;">
          <span class="ws-badge ws-badge-gold" style="font-size:10px;padding:1px 6px;">${escHtml(stTxt)}</span>
        </div>
        <div class="text-xxs text-ivory" style="font-weight:600;">${kindLabel}</div>
        <div class="text-xxs text-muted mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(job.engine || "云端引擎")}</div>
        <div class="ws-generating-bar"></div>
        <div class="text-xxs text-muted line-clamp-2">${escHtml(promptSnippet)}</div>
      </div>`;
  }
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
  const activeStart = lockedStart || [...startVars].sort((a, b) => Number(b.version || 0) - Number(a.version || 0))[0] || null;
  const lockedEnd =
    (shot?.locked_end_variant_id && endVars.find((v) => v.id === shot.locked_end_variant_id)) ||
    endVars.find((v) => v.status === "locked") ||
    null;
  const activeEnd = lockedEnd || [...endVars].sort((a, b) => Number(b.version || 0) - Number(a.version || 0))[0] || null;
  const hasLockedFlfPair = Boolean(lockedStart && lockedEnd);
  return { startVars, endVars, lockedStart, activeStart, lockedEnd, activeEnd, hasLockedFlfPair };
}

function computeWorkflowProgress(projShots, projVars, projJobs) {
  const totalShots = projShots.length;
  const shotsWithVariants = projShots.filter((s) => projVars.some((v) => v.shot_id === s.id)).length;
  const lockedShots = projShots.filter((s) =>
    projVars.some((v) => v.shot_id === s.id && (v.frame_role || "start") !== "end" && v.status === "locked")
  ).length;
  const shotsWithVideo = projShots.filter((s) =>
    projJobs.some((j) => j.shot_id === s.id && isSucceededVideoTake(j))
  ).length;
  const readyPrimaryTakes = projShots.filter((s) =>
    projJobs.some(
      (j) =>
        j.shot_id === s.id &&
        isSucceededVideoTake(j) &&
        (j.take_role === "primary" || j.id === s.locked_video_job_id)
    )
  ).length;

  const steps = [
    {
      key: "script",
      title: "1. 分镜脚本",
      countText: `${totalShots} 镜`,
      done: totalShots > 0,
    },
    {
      key: "masters",
      title: "2. 分镜帧生成",
      countText: `${shotsWithVariants}/${totalShots}`,
      done: totalShots > 0 && shotsWithVariants >= totalShots,
    },
    {
      key: "review",
      title: "3. 分镜帧定稿",
      countText: `${lockedShots}/${totalShots}`,
      done: totalShots > 0 && lockedShots >= totalShots,
    },
    {
      key: "video",
      title: "4. 视频生成 (I2V/FLF)",
      countText: `${shotsWithVideo}/${totalShots}`,
      done: totalShots > 0 && shotsWithVideo >= totalShots,
    },
    {
      key: "export",
      title: "5. 粗剪与导出",
      countText: `${readyPrimaryTakes}/${totalShots}`,
      done: totalShots > 0 && readyPrimaryTakes >= totalShots,
    },
  ];

  let activeIdx = steps.findIndex((st) => !st.done);
  if (activeIdx < 0) activeIdx = steps.length - 1;

  let cta = { label: "下一步：导出 Final Cut Pro 工程", action: "export-fcp", isFcpExport: true };
  if (totalShots === 0) {
    cta = { label: "下一步：新增第 1 个分镜", action: "add-shot", isFcpExport: false };
  } else if (shotsWithVariants < totalShots) {
    cta = { label: "下一步：批量生成分镜帧", action: "batch-master", isFcpExport: false };
  } else if (lockedShots < totalShots) {
    cta = { label: "下一步：去定稿分镜首尾帧", action: "review-lock", isFcpExport: false };
  } else if (shotsWithVideo < totalShots) {
    cta = { label: "下一步：一键为已定稿分镜生成视频", action: "batch-video", isFcpExport: false };
  }

  return {
    totalShots,
    shotsWithVariants,
    lockedShots,
    shotsWithVideo,
    readyPrimaryTakes,
    steps,
    activeIdx,
    cta,
  };
}

function renderWorkflowStepperHtml(progress) {
  return `
    <div class="ws-workflow-stepper" id="videoWorkflowStepper">
      <div class="ws-stepper-steps">
        ${progress.steps
          .map((st, idx) => {
            const cls = st.done ? "is-done" : idx === progress.activeIdx ? "is-active" : "";
            const prefix = st.done ? "✓" : `${idx + 1}`;
            const sep = idx < progress.steps.length - 1 ? `<span class="ws-step-sep">→</span>` : "";
            return `
              <span class="ws-step-pill ${cls}">
                <span>${prefix}</span>
                <span>${escHtml(st.title.replace(/^\d+\.\s*/, ""))}</span>
                <span class="mono" style="opacity:0.85;">${escHtml(st.countText)}</span>
              </span>
              ${sep}`;
          })
          .join("")}
      </div>
      <div>
        ${
          progress.cta.isFcpExport
            ? `<button type="button" class="ws-btn ws-btn-gold ws-btn-sm" id="stepperPrimaryCtaBtn" data-open-fcp-export="1">${escHtml(progress.cta.label)}</button>`
            : `<button type="button" class="ws-btn ws-btn-gold ws-btn-sm" id="stepperPrimaryCtaBtn" data-stepper-action="${escHtml(progress.cta.action)}">${escHtml(progress.cta.label)}</button>`
        }
      </div>
    </div>
  `;
}

function renderDirectorActivityFeedHtml(activeProj) {
  const allLogs = (state.activityLogs || []).filter((l) => !l.project_id || l.project_id === activeProj.id);
  const filtered = allLogs.filter((l) => {
    const isAi = l.actor === "ai-director" || l.actor === "ai-pipeline";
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
          <span class="text-xxs text-muted">${state.liveLastSyncedAt ? `同步 ${formatClockTime(state.liveLastSyncedAt)}` : "每 5s 自动同步"}</span>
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
                  const isAi = log.actor === "ai-director" || log.actor === "ai-pipeline";
                  const isHumanOverride =
                    log.action_type === "human_override" ||
                    log.action_type === "ai_paused" ||
                    Number(detail.manual_override || 0) === 1;
                  const badgeHtml = isAi
                    ? `<span class="ws-badge badge-ai-actor" style="font-size:10px;padding:1px 6px;">🤖 AI 导演</span>`
                    : isHumanOverride
                    ? `<span class="ws-badge badge-human-override" style="font-size:10px;padding:1px 6px;">✋ 主理人已接管</span>`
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
                              <summary>展开完整提示词 / 随机种子 / 节点与成本</summary>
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

  const viewMode = ["cards", "filmstrip", "graph"].includes(state.videoViewMode) ? state.videoViewMode : "cards";
  state.videoViewMode = viewMode;

  const isAiPaused = Number(activeProj.ai_paused || 0) === 1;
  const projShots = state.shots
    .filter((s) => s.project_id === activeProj.id)
    .sort((a, b) => a.sort_order - b.sort_order);
  const projVars = state.variants.filter((v) => v.project_id === activeProj.id);
  const projJobs = state.jobs.filter((j) => j.project_id === activeProj.id);
  const projLogsCount = (state.activityLogs || []).filter((l) => !l.project_id || l.project_id === activeProj.id).length;

  const progress = computeWorkflowProgress(projShots, projVars, projJobs);

  const videoI2vProviders = state.providers.filter((p) => p.capability === "video.i2v" || p.capability === "video.flf");
  const audioProviders = state.providers.filter((p) => p.capability.startsWith("audio."));
  const skuProductRefs = state.skuAssets.filter((a) => a.sku_id === (activeProj.sku_id || "WS-LIP-001"));
  const succeededAudios = projJobs.filter((j) => j.status === "SUCCEEDED" && isAudioJob(j) && j.output_r2_url);

  const compareItems = state.compareIds.map((id) => projVars.find((v) => v.id === id)).filter(Boolean);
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

  const fallbackClipsCount = roughCutSequence.filter((x) => !x.isPrimary).length;

  host.innerHTML = `
    <div class="stack-lg">
      <!-- 1. 精简项目顶栏（项目切换 + 三视图切换 + Live/人工接管/过程流/费用） -->
      <div class="ws-panel stack-md ${isAiPaused ? "is-human-override-bar" : ""}" id="videoMonitorTopBar">
        <div class="flex-row justify-between flex-wrap" style="gap:10px;">
          <div class="flex-row flex-wrap" style="gap:10px;">
            <span class="ws-badge ws-badge-crimson">视频工坊 · ${escHtml(activeProj.sku_id || "WS-LIP-001")}</span>
            <select id="vidCampaignSelect" class="ws-select" style="width:auto;min-width:240px;font-weight:600;">
              ${vidProjects
                .map(
                  (p) =>
                    `<option value="${escHtml(p.id)}" ${p.id === activeProj.id ? "selected" : ""}>${escHtml(p.code)} · ${escHtml(p.title)}</option>`
                )
                .join("")}
            </select>
            <!-- 三视图一键切换 -->
            <div class="nav-tabs" style="padding:3px;">
              <button type="button" data-vid-view="cards" class="nav-tab-btn ${viewMode === "cards" ? "active" : ""}" style="padding:5px 11px;font-size:12px;">
                卡片视图
              </button>
              <button type="button" data-vid-view="filmstrip" class="nav-tab-btn ${viewMode === "filmstrip" ? "active" : ""}" style="padding:5px 11px;font-size:12px;">
                胶片横排
              </button>
              <button type="button" data-vid-view="graph" class="nav-tab-btn ${viewMode === "graph" ? "active" : ""}" style="padding:5px 11px;font-size:12px;">
                节点画布
              </button>
            </div>
          </div>

          <div class="flex-row flex-wrap" style="gap:8px;">
            <button type="button" id="toggleLiveMonitorBtn" class="live-pill-btn ${state.liveMonitorEnabled ? "is-live" : ""}" title="每 5 秒静默增量同步 AI 导演最新分镜、连线与成片进度">
              <span class="live-dot"></span>
              <span>${state.liveMonitorEnabled ? "Live 实时同步" : "Live 已暂停"}</span>
            </button>
            <button type="button" id="toggleAiPauseBtn" class="ws-btn ws-btn-sm ${isAiPaused ? "ws-btn-gold" : "ws-btn-surface"}" style="${isAiPaused ? "box-shadow:0 0 14px rgba(222,186,118,0.35);" : "border-color:rgba(222,186,118,0.55);color:var(--ws-gold);"}">
              ${isAiPaused ? "▶ 恢复 AI 协同" : "✋ 人工接管"}
            </button>
            <button type="button" id="toggleActivityFeedBtn" class="ws-btn ws-btn-sm ${state.showActivityDrawer ? "ws-btn-gold" : "ws-btn-ghost"}">
              ≡ 制作过程流 (${projLogsCount})
            </button>
            <span class="cost-pill" title="基于已提交任务按模型单价实时统计">
              本项目 <strong>${formatUsd(cost.project_cost_usd)}</strong> ｜ 今日 <strong>${formatUsd(cost.today_team_cost_usd)}</strong>
            </span>
          </div>
        </div>

        ${
          isAiPaused
            ? `<div class="human-override-strip" id="humanOverrideStatusStrip">
                <span>✋ 已开启人工接管：AI 自动推进已暂停，你现在可以自由调整连线、提示词与定稿选择，完成后点击「恢复 AI 协同」</span>
              </div>`
            : ""
        }
      </div>

      <!-- 2. 五步流程进度条 + 唯一动态主引导 CTA -->
      ${renderWorkflowStepperHtml(progress)}

      <!-- 3. Live 延迟刷新柔和非打断提示横幅（编辑态/弹窗展开时出现） -->
      <div id="videoLivePendingHost">${renderLivePendingBannerHtml()}</div>

      <!-- 4. 镜头列表专属工具栏（节点画布模式下完全隐藏） -->
      ${
        viewMode !== "graph"
          ? `<div class="ws-panel stack-sm" id="videoShotListToolbar" style="padding:12px 16px;">
              <div class="flex-row justify-between flex-wrap" style="gap:10px;">
                <div class="flex-row flex-wrap" style="gap:6px;">
                  <span class="text-xs text-muted">分镜帧筛选：</span>
                  ${[
                    ["all", "全部"],
                    ["locked", "✓ 已定稿"],
                    ["needs_tweak", "✎ 待微调"],
                    ["candidate", "候选"],
                    ["rejected", "已淘汰"],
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
                  <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="toggleCompareBarBtn">AB 对比 (${state.compareIds.length}/4)</button>
                  <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="composeVideoSheetBtn">分镜表总图</button>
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
                  <button type="button" class="ws-btn ws-btn-crimson ws-btn-sm" id="pushAllLockedVideoBtn">一键推已定稿分镜生视频 (自动识 FLF)</button>
                  <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="addVideoShotBtn">+ 新增分镜</button>
                </div>
              </div>

              ${
                activeProj.script_body
                  ? `<details id="videoScriptDetails" class="ws-panel-subtle text-xs" ${state.uiPrefs.scriptPanelOpen ? "open" : ""}>
                      <summary style="cursor:pointer;color:var(--ws-gold);font-weight:600;">展开查看脚本正文 & ElevenLabs 俄语旁白 / Foley 音效直连面板</summary>
                      <p style="margin-top:8px;white-space:pre-wrap;color:var(--ws-ivory-muted);">${escHtml(activeProj.script_body)}</p>
                      <div class="flex-row flex-wrap" style="margin-top:12px;padding-top:10px;border-top:1px solid var(--ws-border);">
                        <select id="quickAudioEngineSelect" class="ws-select" style="width:auto;">
                          ${audioProviders.map((ap) => `<option value="${escHtml(ap.id)}">${escHtml(ap.name)}</option>`).join("")}
                        </select>
                        <input id="quickAudioPromptInput" type="text" class="ws-input" style="flex:1;min-width:240px;" placeholder="输入俄语旁白台词（如：Тишина за секунду до выхода）或英文 Foley 拟音描述..." />
                        <button type="button" class="ws-btn ws-btn-sm ws-btn-gold" id="submitQuickAudioBtn">生成音频并自动入轨</button>
                      </div>
                    </details>`
                  : ""
              }
            </div>`
          : ""
      }

      <!-- 5. 可选展开：4 槽位 AB 同屏连续性对比台 -->
      ${
        viewMode !== "graph" && state.showComparePanel
          ? `<div class="ws-panel stack-md" id="videoCompareSection">
              <div class="flex-row justify-between">
                <div>
                  <h3 style="font-size:15px;" class="text-gold">多版本同屏连续性比对台 (${compareItems.length}/4)</h3>
                  <p class="text-xxs text-muted">同屏核对 EU-03 无沟圆润下巴、哑光黑丝绒领口、素唇→经典缎光正红妆效及 3200K 光影统一性</p>
                </div>
                <div class="flex-row">
                  <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" id="clearCompareSlotsBtn">清空对比槽</button>
                  <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" id="hideCompareBarBtn">收起</button>
                </div>
              </div>
              ${
                compareItems.length === 0
                  ? `<div class="text-xs text-muted" style="padding:14px 0;">请在下方母板卡片点击「+对比」加入同屏检视（最多 4 张）。</div>`
                  : `<div class="ws-grid-4">
                      ${compareItems
                        .map(
                          (v) => `
                          <div class="media-card">
                            <div class="flex-row justify-between" style="padding:8px 10px;border-bottom:1px solid var(--ws-border);">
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

      <!-- 6. 主工作区 + 右侧可折叠「实时制作过程流」抽屉 -->
      <div class="video-studio-shell ${state.showActivityDrawer ? "with-feed-drawer" : ""}">
        <div class="stack-lg" style="min-width:0;">
          ${
            viewMode === "graph"
              ? `<div id="videoNodeGraphHost"></div>`
              : viewMode === "filmstrip"
              ? renderFilmstripBodyHtml(activeProj, projShots, projVars, projJobs, skuProductRefs)
              : renderCardsBodyHtml(activeProj, sku, projShots, projVars, projJobs, skuProductRefs)
          }

          <!-- 7. 底部：全片顺序连播预览条（主选/候选来源明确标识 + 0.45s 自动跳过解冻帧） -->
          <div class="ws-panel rough-cut-bar stack-md">
            <div class="flex-row justify-between flex-wrap" style="gap:10px;">
              <div>
                <div class="flex-row flex-wrap" style="gap:8px;">
                  <h3 style="font-size:15.5px;" class="text-gold">▶ 全片串联粗剪连播预览条</h3>
                  ${
                    fallbackClipsCount > 0
                      ? `<span class="ws-badge ws-badge-warn">⚠ 有 ${fallbackClipsCount} 镜尚未指定主选片段（当前暂用候选预览）</span>`
                      : roughCutSequence.length > 0 && roughCutSequence.length === projShots.length
                      ? `<span class="ws-badge ws-badge-ok">✓ 全片主选片段已就绪</span>`
                      : ""
                  }
                </div>
                <p class="text-xxs text-muted" style="margin-top:4px;">
                  当前可连播：${roughCutSequence.length} / ${projShots.length} 镜（自动跳过前 0.45s 解冻帧）· 可叠加试听 ElevenLabs 俄语旁白/音效并一键导出 FCP 工程。
                </p>
              </div>
              <div class="flex-row flex-wrap">
                <select id="roughCutAudioSelect" class="ws-select" style="width:auto;min-width:200px;font-size:12px;">
                  <option value="">不叠加音轨（仅视频原声/静音）</option>
                  ${succeededAudios
                    .map(
                      (aj, idx) =>
                        `<option value="${escHtml(aj.output_r2_url)}" ${state.selectedAudioJobId === aj.id ? "selected" : ""}>音轨 #${idx + 1} · ${escHtml(aj.engine)} (${escHtml((aj.prompt || "").slice(0, 18))})</option>`
                    )
                    .join("")}
                </select>
                <button type="button" class="ws-btn ws-btn-crimson ws-btn-sm" id="playRoughCutBtn" ${roughCutSequence.length === 0 ? "disabled" : ""}>
                  ▶ 全片连播 (${roughCutSequence.length} 镜)
                </button>
                <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="pauseRoughCutBtn" ${roughCutSequence.length === 0 ? "disabled" : ""}>
                  ⏸ 暂停
                </button>
                <button type="button" class="ws-btn ws-btn-gold ws-btn-sm" id="openFcpExportBtn" data-open-fcp-export="1">
                  导出 FCP 工程
                </button>
              </div>
            </div>

            ${
              roughCutSequence.length === 0
                ? `<div class="ws-panel-subtle text-xs text-muted" style="text-align:center;padding:18px;">
                    尚无已完成的视频片段。可在「卡片视图」、「胶片横排」或「节点画布」提交 Runway / 可灵 Kling / Google Veo 3.1 视频任务，成片自动归档 R2 并加入此处连播！
                  </div>`
                : `<div class="rough-cut-player">
                    <div style="width:200px;flex-shrink:0;">
                      <div class="media-thumb-wrap aspect-9-16" style="border-radius:10px;border:1px solid var(--ws-border-strong);">
                        <video id="roughCutVideoEl" controls playsinline style="width:100%;height:100%;object-fit:cover;"></video>
                      </div>
                      <audio id="roughCutAudioEl" class="hidden"></audio>
                    </div>
                    <div style="flex:1;min-width:240px;" class="stack-sm">
                      <div class="flex-row justify-between text-xs">
                        <span id="roughCutNowPlaying" class="text-gold" style="font-weight:600;">就绪：点击「▶ 全片连播」自动从第 1 镜 0.45s 起无缝播放</span>
                        <span class="text-xxs text-muted">每镜按剪辑时长自动切下一镜</span>
                      </div>
                      <div class="rough-cut-timeline" id="roughCutTimeline">
                        ${roughCutSequence
                          .map(
                            (item, idx) => `
                            <button type="button" class="rough-cut-seg" data-rough-idx="${idx}">
                              <div class="flex-row justify-between" style="gap:4px;">
                                <strong class="text-gold">${escHtml(item.shot.code)}</strong>
                                <span class="text-xxs text-muted">${item.shot.edit_duration || 3.2}s</span>
                              </div>
                              <div style="margin-top:4px;text-align:left;">
                                ${
                                  item.isPrimary
                                    ? `<span class="ws-badge ws-badge-ok" style="font-size:10px;padding:1px 6px;">★ 主选片段</span>`
                                    : `<span class="ws-badge ws-badge-warn" style="font-size:10px;padding:1px 6px;">◎ 暂用候选</span>`
                                }
                              </div>
                              <div class="text-xxs text-muted line-clamp-2" style="margin-top:4px;text-align:left;">
                                ${escHtml(item.job.engine)} ${item.shot.ru_subtitle ? `· ${escHtml(item.shot.ru_subtitle)}` : ""}
                              </div>
                            </button>`
                          )
                          .join("")}
                      </div>
                    </div>
                  </div>`
            }
          </div>
        </div>

        ${state.showActivityDrawer ? renderDirectorActivityFeedHtml(activeProj) : ""}
      </div>
    </div>
  `;

  if (viewMode === "graph") {
    const graphHost = document.getElementById("videoNodeGraphHost");
    if (graphHost) renderVideoNodeGraph(graphHost, activeProj, projShots, projVars, projJobs);
  }

  attachMediaHealthProbes(host);
  bindVideoStudioEvents(activeProj, sku, projShots, projVars, projJobs, skuProductRefs, roughCutSequence);
  ensureLiveMonitorTimer(activeProj);
}

function renderBatchMastersDetailsHtml(activeProj, projShots, projVars, skuProductRefs) {
  return `
    <!-- 云端批量连续性分镜帧生成器（基于资产母版树状锚定接力 + SKU 人货融合） -->
    <details id="batchVidMastersDetails" class="ws-panel" ${state.uiPrefs.batchGenOpen ? "open" : ""}>
      <summary style="cursor:pointer;font-weight:600;color:var(--ws-gold);font-size:14.5px;">
        ✦ 云端批量连续性分镜帧生成器（基于资产母版衍生 M-A → 接力其余 N 镜首帧 / 支持融合 ${escHtml(activeProj.sku_id)} 参考图）
      </summary>
      <div class="stack-md" style="margin-top:14px;">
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
          ${projShots
            .map((s) => {
              const latest = [...projVars].filter((v) => v.shot_id === s.id).sort((a, b) => b.version - a.version)[0];
              const defaultPrompt =
                latest?.prompt ||
                `9:16 luxury European cinema film still of ${activeProj.model_id}, ${s.title}, warm 3200K travertine lighting, subtle 35mm film grain`;
              const draftPrompt = state.batchDraftPrompts?.[s.id] ?? defaultPrompt;
              return `
                <div class="ws-panel-subtle stack-sm">
                  <div class="flex-row justify-between">
                    <span class="text-xs text-gold" style="font-weight:600;">${escHtml(s.code)} · ${escHtml(s.lip_state)}</span>
                    <label class="flex-row text-xxs text-muted">
                      <input type="checkbox" class="batch-inc-prod" data-shot-id="${escHtml(s.id)}" ${s.include_product ? "checked" : ""} />
                      <span>融合 ${escHtml(activeProj.sku_id)} 参考图</span>
                    </label>
                  </div>
                  <textarea class="ws-textarea batch-vid-prompt" rows="2"
                    data-shot-id="${escHtml(s.id)}"
                    data-shot-code="${escHtml(s.code)}"
                    data-shot-title="${escHtml(s.title)}"
                    data-lip="${escHtml(s.lip_state)}"
                    data-prod-ref="${escHtml(s.product_ref_url || skuProductRefs[0]?.r2_url || "")}">${escHtml(draftPrompt)}</textarea>
                </div>`;
            })
            .join("")}
        </div>

        <div class="flex-row justify-between flex-wrap">
          <span class="text-xxs text-muted">提交前自动估算费用；云端出图后无需停留在网页亦自动归档 R2 与工作台。</span>
          <button type="button" class="ws-btn ws-btn-crimson" id="submitBatchVidMastersBtn">立即在云端批量生成分镜帧</button>
        </div>
      </div>
    </details>
  `;
}

function renderShotFlfDualBarHtml(shot, slots) {
  const { lockedStart, activeStart, lockedEnd, activeEnd, hasLockedFlfPair } = slots;
  const startThumb = activeStart?.r2_url
    ? `<img src="${escHtml(toThumbUrl(activeStart.r2_url, 220))}" alt="首帧" loading="lazy" decoding="async" />`
    : `<span class="text-xxs text-muted">待生成</span>`;
  const endThumb = activeEnd?.r2_url
    ? `<img src="${escHtml(toThumbUrl(activeEnd.r2_url, 220))}" alt="尾帧" loading="lazy" decoding="async" />`
    : `<span class="text-xxs text-muted">可选</span>`;

  return `
    <div class="vs-flf-bar ${hasLockedFlfPair ? "is-flf-ready" : ""}">
      <div class="vs-flf-slots">
        <div class="vs-flf-slot-box ${lockedStart ? "is-locked" : ""}" ${activeStart ? `data-open-drawer="${escHtml(activeStart.id)}" style="cursor:pointer;"` : ""}>
          <div class="vs-flf-thumb">${startThumb}</div>
          <div class="stack-xs" style="min-width:0;">
            <span class="text-xxs text-gold" style="font-weight:600;">首帧 Start Frame</span>
            <span class="text-xxs ${lockedStart ? "text-ivory" : "text-muted"}">
              ${lockedStart ? `★ 已锁 v${lockedStart.version}` : activeStart ? `候选 v${activeStart.version}` : "尚未生成"}
            </span>
          </div>
        </div>

        <span class="vs-flf-arrow" title="首帧 → 尾帧 (FLF)">──→</span>

        <div class="vs-flf-slot-box ${lockedEnd ? "is-locked" : ""}" ${activeEnd ? `data-open-drawer="${escHtml(activeEnd.id)}" style="cursor:pointer;"` : ""}>
          <div class="vs-flf-thumb">${endThumb}</div>
          <div class="stack-xs" style="min-width:0;">
            <span class="text-xxs" style="color:#E7C37B;font-weight:600;">尾帧 End Frame (可选)</span>
            <span class="text-xxs ${lockedEnd ? "text-ivory" : "text-muted"}">
              ${lockedEnd ? `★ 已锁 v${lockedEnd.version}` : activeEnd ? `候选 v${activeEnd.version}` : "未配尾帧 (单帧 I2V)"}
            </span>
          </div>
        </div>
      </div>

      <div class="flex-row flex-wrap" style="gap:6px;">
        <button type="button"
                class="ws-btn ws-btn-sm ws-btn-surface"
                data-derive-end-shot="${escHtml(shot.id)}"
                data-source-var="${escHtml(activeStart?.id || "")}"
                ${!activeStart ? "disabled" : ""}
                title="调用 Flux Kontext 锁脸/锁服装，基于本镜首帧衍生动作终点尾帧">
          ✦ 基于首帧衍生尾帧
        </button>
        ${
          hasLockedFlfPair
            ? `<button type="button"
                       class="ws-btn ws-btn-sm ws-btn-gold"
                       data-quick-shot-video="${escHtml(shot.id)}"
                       data-start-var-id="${escHtml(lockedStart.id)}"
                       data-end-url="${escHtml(lockedEnd.r2_url)}"
                       title="本镜已锁定首帧+尾帧，自动带入 end_image_url 并优先推荐 Veo 3.1 FLF / Kling 3.0 Pro / Gen-4.5">
                 🎬 一键 FLF 首尾帧视频
               </button>`
            : activeStart
            ? `<button type="button"
                       class="ws-btn ws-btn-sm ws-btn-crimson"
                       data-open-drawer="${escHtml(activeStart.id)}"
                       data-drawer-tab="video">
                 🎬 生成本镜视频
               </button>`
            : ""
        }
      </div>
    </div>
  `;
}

function renderFilmstripBodyHtml(activeProj, projShots, projVars, projJobs, skuProductRefs) {
  return `
    ${renderBatchMastersDetailsHtml(activeProj, projShots, projVars, skuProductRefs)}

    <div class="stack-md">
      ${
        projShots.length === 0
          ? `<div class="ws-panel text-xs text-muted" style="text-align:center;padding:36px 20px;">
              当前企划暂无分镜，点击上方「+ 新增分镜」或「下一步：新增第 1 个分镜」开始搭建。
            </div>`
          : projShots
              .map((shot, idx) => {
                const allShotVars = projVars.filter((v) => v.shot_id === shot.id).sort((a, b) => a.version - b.version);
                const visibleVars =
                  state.statusFilter === "all" ? allShotVars : allShotVars.filter((v) => v.status === state.statusFilter);
                const slots = getShotFrameSlots(shot, allShotVars);
                const activeJobs = projJobs.filter((j) => j.shot_id === shot.id && isActiveJobStatus(j.status));
                const shotVideoJobs = projJobs.filter((j) => j.shot_id === shot.id && isVideoJob(j));

                return `
                  <div class="ws-filmstrip-row" data-shot-card="${escHtml(shot.id)}">
                    <div class="stack-sm">
                      <div class="flex-row flex-wrap" style="gap:5px;">
                        <span class="ws-badge ws-badge-gold">${escHtml(shot.code)}</span>
                        <span class="ws-badge">${escHtml(shot.lip_state)}</span>
                        ${shot.include_product ? `<span class="ws-badge ws-badge-crimson">含产品</span>` : ""}
                      </div>
                      <div class="text-xs text-ivory" style="font-weight:600;line-height:1.4;">${escHtml(shot.title)}</div>
                      <div class="text-xxs text-muted">
                        时长 ${shot.edit_duration || 3.2}s · 分镜帧 ${allShotVars.length} · 视频 ${shotVideoJobs.length}
                      </div>
                      ${shot.ru_subtitle ? `<div class="text-xxs text-ivory line-clamp-2" style="opacity:0.85;">字幕：${escHtml(shot.ru_subtitle)}</div>` : ""}
                      <div class="flex-row flex-wrap" style="gap:4px;">
                        ${
                          slots.hasLockedFlfPair
                            ? `<span class="ws-badge ws-badge-gold">✦ FLF 首尾帧定稿</span>`
                            : slots.lockedStart
                            ? `<span class="ws-badge ws-badge-ok">✓ 首帧定稿 v${slots.lockedStart.version}</span>`
                            : `<span class="ws-badge ws-badge-warn">待定稿分镜帧</span>`
                        }
                      </div>
                      <div class="flex-row flex-wrap" style="gap:4px;margin-top:2px;">
                        ${idx > 0 ? `<button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-move-shot="${escHtml(shot.id)}" data-dir="-1" title="上移分镜" style="padding:2px 6px;">↑</button>` : ""}
                        ${idx < projShots.length - 1 ? `<button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-move-shot="${escHtml(shot.id)}" data-dir="1" title="下移分镜" style="padding:2px 6px;">↓</button>` : ""}
                        <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-edit-shot="${escHtml(shot.id)}" style="padding:2px 7px;font-size:11px;">编辑</button>
                        <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-delete-shot="${escHtml(shot.id)}" style="padding:2px 7px;font-size:11px;color:var(--ws-rose);">删除</button>
                      </div>
                    </div>

                    <div class="stack-sm" style="min-width:0;">
                      <div class="ws-filmstrip-track">
                        ${visibleVars
                          .map((v) => {
                            const st = statusMeta(v.status);
                            const role = v.frame_role === "end" ? "end" : "start";
                            const inCmp = state.compareIds.includes(v.id);
                            return `
                              <div class="ws-filmstrip-tile ${v.status === "locked" ? "is-locked" : ""}">
                                <div class="ws-filmstrip-tile-thumb" style="cursor:pointer;" data-open-drawer="${escHtml(v.id)}">
                                  <img src="${escHtml(toThumbUrl(v.r2_url, 480))}" data-health-probe="${escHtml(v.r2_url)}" alt="${escHtml(v.shot_code)} v${v.version}" loading="lazy" decoding="async" />
                                  <div class="media-overlay-top" style="padding:4px;">
                                    <span class="ws-badge ${role === "end" ? "ws-badge-crimson" : ""}" style="background:${role === "end" ? "rgba(158,27,36,0.88)" : "rgba(0,0,0,0.75)"};color:#fff;font-size:10px;padding:1px 5px;">${role === "end" ? "尾帧" : "首帧"} v${v.version}</span>
                                    <span class="ws-badge ${st.cls}" style="font-size:9.5px;padding:1px 5px;">${st.label}</span>
                                  </div>
                                </div>
                                <div class="flex-row justify-between" style="padding:5px 6px;gap:4px;">
                                  <button type="button" class="ws-btn ws-btn-sm ${v.status === "locked" ? "ws-btn-gold" : "ws-btn-surface"}" data-quick-lock="${escHtml(v.id)}" data-frame-role="${role}" style="padding:2px 6px;font-size:10.5px;flex:1;">${role === "end" ? "锁尾帧" : "锁首帧"}</button>
                                  <button type="button" class="ws-btn ws-btn-sm ${inCmp ? "ws-btn-gold" : "ws-btn-ghost"}" data-toggle-compare="${escHtml(v.id)}" style="padding:2px 6px;font-size:10.5px;">${inCmp ? "对比中" : "+对比"}</button>
                                </div>
                              </div>`;
                          })
                          .join("")}
                        ${activeJobs.map((aj) => renderGeneratingCardHtml(aj, true)).join("")}
                        ${
                          visibleVars.length === 0 && activeJobs.length === 0
                            ? `<div class="text-xs text-muted" style="padding:28px 12px;">当前筛选下暂无分镜帧版本</div>`
                            : ""
                        }
                      </div>

                      ${
                        shotVideoJobs.length > 0
                          ? `<div class="flex-row flex-wrap" style="gap:6px;padding-top:4px;border-top:1px dashed var(--ws-border);">
                              <span class="text-xxs text-gold" style="font-weight:600;">🎬 视频片段：</span>
                              ${shotVideoJobs
                                .map((vj) => {
                                  const role = vj.take_role || (shot.locked_video_job_id === vj.id ? "primary" : "candidate");
                                  const rMeta = takeRoleMeta(role);
                                  const isReady = isSucceededVideoTake(vj);
                                  return `
                                    <span class="ws-badge ${isReady ? rMeta.cls : vj.status === "FAILED" ? "ws-badge-err" : "ws-badge-warn"}" style="gap:6px;padding:3px 8px;">
                                      <span>${escHtml(vj.engine)} · ${isReady ? rMeta.label : jobStatusText(vj.status)}</span>
                                      ${
                                        isReady && role !== "primary"
                                          ? `<button type="button" data-set-take-role="primary" data-job-id="${escHtml(vj.id)}" style="background:none;border:none;color:var(--ws-gold);cursor:pointer;font-size:10.5px;padding:0 2px;font-weight:700;" title="设为主选片段">设为主选</button>`
                                          : ""
                                      }
                                    </span>`;
                                })
                                .join("")}
                            </div>`
                          : ""
                      }
                    </div>
                  </div>`;
              })
              .join("")
      }
    </div>
  `;
}

function renderCardsBodyHtml(activeProj, sku, projShots, projVars, projJobs, skuProductRefs) {
  return `
    ${renderBatchMastersDetailsHtml(activeProj, projShots, projVars, skuProductRefs)}

    <!-- 各分镜：首帧 + 尾帧(可选) 双定稿槽位 + 候选版本树 + 页内多片段试演台 -->
    <div class="stack-lg">
      ${
        projShots.length === 0
          ? `<div class="ws-panel text-xs text-muted" style="text-align:center;padding:36px 20px;">
              当前企划暂无分镜，点击上方「+ 新增分镜」或「下一步：新增第 1 个分镜」开始搭建。
            </div>`
          : projShots
              .map((shot, idx) => {
                const allShotVars = projVars.filter((v) => v.shot_id === shot.id).sort((a, b) => a.version - b.version);
                const visibleVars =
                  state.statusFilter === "all" ? allShotVars : allShotVars.filter((v) => v.status === state.statusFilter);
                const slots = getShotFrameSlots(shot, allShotVars);
                const lockedVar = slots.lockedStart;

                const shotVideoJobs = projJobs.filter((j) => j.shot_id === shot.id && isVideoJob(j));
                const activeMasterJobs = projJobs.filter(
                  (j) => j.shot_id === shot.id && !isVideoJob(j) && !isAudioJob(j) && isActiveJobStatus(j.status)
                );
                const activeVideoJobs = shotVideoJobs.filter((j) => isActiveJobStatus(j.status));
                const completedOrFailedVideoJobs = shotVideoJobs.filter((j) => !isActiveJobStatus(j.status));

                return `
                  <div class="ws-panel stack-md" data-shot-card="${escHtml(shot.id)}">
                    <div class="flex-row justify-between flex-wrap" style="border-bottom:1px solid var(--ws-border);padding-bottom:12px;">
                      <div style="flex:1;min-width:260px;">
                        <div class="flex-row flex-wrap">
                          <span class="ws-badge ws-badge-gold">${escHtml(shot.code)}</span>
                          <span class="ws-badge">${escHtml(shot.lip_state)}</span>
                          ${shot.include_product ? `<span class="ws-badge ws-badge-crimson">含 ${escHtml(activeProj.sku_id)} 出镜</span>` : ""}
                          <h3 style="font-size:15.5px;">${escHtml(shot.title)}</h3>
                        </div>
                        <div class="flex-row flex-wrap text-xxs text-muted" style="margin-top:5px;gap:14px;">
                          <span>剪辑时长：${shot.edit_duration}s（预留前后 Handles）</span>
                          ${shot.ru_subtitle ? `<span>俄语字幕：<em class="text-ivory">${escHtml(shot.ru_subtitle)}</em></span>` : ""}
                          <span>分镜帧：${allShotVars.length}（首 ${slots.startVars.length} / 尾 ${slots.endVars.length}） ｜ 视频片段：${shotVideoJobs.length}</span>
                        </div>
                      </div>

                      <div class="flex-row flex-wrap" style="gap:6px;">
                        ${idx > 0 ? `<button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-move-shot="${escHtml(shot.id)}" data-dir="-1" title="上移分镜">↑</button>` : ""}
                        ${idx < projShots.length - 1 ? `<button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-move-shot="${escHtml(shot.id)}" data-dir="1" title="下移分镜">↓</button>` : ""}
                        <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-edit-shot="${escHtml(shot.id)}">设置字幕/产品关联</button>
                        <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-delete-shot="${escHtml(shot.id)}" style="color:var(--ws-rose);">删除分镜</button>
                        ${
                          slots.hasLockedFlfPair
                            ? `<span class="ws-badge ws-badge-gold">✦ FLF 双帧定稿</span>`
                            : lockedVar
                            ? `<span class="ws-badge ws-badge-ok">✓ 首帧定稿 v${lockedVar.version} (${escHtml(lockedVar.locked_by || "主理人")})</span>`
                            : `<span class="ws-badge ws-badge-warn">待定稿分镜帧</span>`
                        }
                      </div>
                    </div>

                    <!-- A0. 首帧 Start ──→ 尾帧 End(可选) 双定稿槽位 + 衍生尾帧 / FLF 一键出片 -->
                    ${renderShotFlfDualBarHtml(shot, slots)}

                    <!-- A. 分镜帧候选卡片 + 生成中占位卡 -->
                    ${
                      visibleVars.length === 0 && activeMasterJobs.length === 0
                        ? `<div class="text-xs text-muted" style="padding:18px 0;text-align:center;">当前筛选下暂无分镜帧版本。</div>`
                        : `<div class="ws-grid-4">
                            ${visibleVars
                              .map((v) => {
                                const st = statusMeta(v.status);
                                const role = v.frame_role === "end" ? "end" : "start";
                                const cmtCount = state.comments.filter((c) => c.variant_id === v.id).length;
                                const inCmp = state.compareIds.includes(v.id);
                                const parentObj = state.variants.find((x) => x.id === v.parent_variant_id);
                                const parentTag = parentObj ? `衍生自 ${parentObj.shot_code} v${parentObj.version}` : "根锚点";
                                const isBadQc = v.qc_status === "black_frame" || v.qc_status === "warning";
                                return `
                                  <div class="media-card ${v.status === "locked" ? "is-locked" : ""}">
                                    <div class="media-thumb-wrap aspect-9-16" style="cursor:pointer;" data-open-drawer="${escHtml(v.id)}">
                                      <img src="${escHtml(toThumbUrl(v.r2_url, 480))}" data-health-probe="${escHtml(v.r2_url)}" alt="${escHtml(v.shot_code)} v${v.version}" loading="lazy" decoding="async" />
                                      <div class="media-overlay-top">
                                        <span class="ws-badge" style="background:${role === "end" ? "rgba(158,27,36,0.88)" : "rgba(0,0,0,0.75)"};color:#fff;">${role === "end" ? "尾帧" : "首帧"} v${v.version}</span>
                                        <span class="ws-badge ${st.cls}">${st.label}</span>
                                      </div>
                                      <div class="media-overlay-bottom">
                                        <span>${escHtml(parentTag)}</span>
                                        <span>${v.seed ? `Seed:${v.seed}` : `批注 ${cmtCount}`}</span>
                                      </div>
                                    </div>
                                    <div class="media-card-body">
                                      <div class="flex-row flex-wrap" style="gap:4px;">
                                        ${
                                          Number(v.manual_override || 0) === 1
                                            ? `<span class="ws-badge badge-human-override" style="font-size:10px;padding:1px 6px;">✋ 主理人已接管（锁定保护）</span>`
                                            : v.created_by === "ai-director" || v.created_by === "ai-pipeline"
                                            ? `<span class="ws-badge badge-ai-actor" style="font-size:10px;padding:1px 6px;">🤖 AI 导演</span>`
                                            : ""
                                        }
                                      </div>
                                      ${
                                        isBadQc
                                          ? `<div class="qc-alert-banner">
                                              <span>⚠ ${v.qc_status === "black_frame" ? "疑似黑帧废片" : "画面异常警告"}</span>
                                              <button type="button" class="ws-btn ws-btn-sm ws-btn-crimson" data-safe-redraw="${escHtml(v.id)}">一键安全化改写重绘</button>
                                            </div>`
                                          : ""
                                      }
                                      <div class="text-xs line-clamp-2" style="color:var(--ws-ivory-muted);">${escHtml(v.tweak_note || (role === "end" ? "动作终点候选尾帧" : "连续性候选首帧"))}</div>
                                      <div class="ws-grid-3" style="gap:6px;">
                                        <button type="button" class="ws-btn ws-btn-sm ${v.status === "locked" ? "ws-btn-gold" : "ws-btn-surface"}" data-quick-lock="${escHtml(v.id)}" data-frame-role="${role}">${role === "end" ? "锁尾帧" : "锁首帧"}</button>
                                        <button type="button" class="ws-btn ws-btn-sm ws-btn-surface text-gold" data-open-drawer="${escHtml(v.id)}">微调/视频</button>
                                        <button type="button" class="ws-btn ws-btn-sm ${inCmp ? "ws-btn-gold" : "ws-btn-ghost"}" data-toggle-compare="${escHtml(v.id)}">${inCmp ? "对比中" : "+对比"}</button>
                                      </div>
                                    </div>
                                  </div>`;
                              })
                              .join("")}
                            ${activeMasterJobs.map((aj) => renderGeneratingCardHtml(aj, false)).join("")}
                          </div>`
                    }

                    <!-- B. 多片段视频试演台（含运行中占位卡 + 并排盲测 + 截帧回流 + 主选/试演/候选切换） -->
                    ${
                      shotVideoJobs.length > 0
                        ? `<div class="ws-panel-subtle stack-sm">
                            <div class="flex-row justify-between flex-wrap">
                              <span class="text-xs text-gold" style="font-weight:600;">🎬 本镜多引擎视频片段试演台（主选片段进 FCP 主轨 · 试演片段进试演集 · 支持任意帧截回母板）</span>
                              <div class="flex-row">
                                ${
                                  shotVideoJobs.filter((j) => isSucceededVideoTake(j)).length >= 2
                                    ? `<button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-shootout-sync-play="${escHtml(shot.id)}">⟳ 并排静音循环盲测</button>`
                                    : ""
                                }
                                <span class="text-xxs text-muted">共 ${shotVideoJobs.length} 条</span>
                              </div>
                            </div>
                            <div class="shootout-grid" data-shot-takes-grid="${escHtml(shot.id)}">
                              ${activeVideoJobs.map((aj) => renderGeneratingCardHtml(aj, false)).join("")}
                              ${completedOrFailedVideoJobs
                                .map((vj) => {
                                  const role = vj.take_role || (shot.locked_video_job_id === vj.id ? "primary" : "candidate");
                                  const rMeta = takeRoleMeta(role);
                                  const isMediaVideo = isSucceededVideoTake(vj);
                                  const safeVideoSrc = isMediaVideo ? toPlayableVideoUrl(vj.output_r2_url) : "";
                                  const srcVar = vj.source_variant_id
                                    ? state.variants.find((x) => x.id === vj.source_variant_id)
                                    : lockedVar || visibleVars[0];
                                  const posterUrl = srcVar?.r2_url ? toThumbUrl(srcVar.r2_url, 480) : "";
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
                                          <span class="ws-badge ws-badge-crimson">${escHtml(vj.engine)}</span>
                                          <span class="ws-badge ${rMeta.cls}">${rMeta.label}</span>
                                        </div>
                                      </div>
                                      <div class="media-card-body">
                                        <div class="flex-row flex-wrap" style="gap:4px;">
                                          ${
                                            Number(vj.manual_override || 0) === 1
                                              ? `<span class="ws-badge badge-human-override" style="font-size:10px;padding:1px 6px;">✋ 主理人已接管（锁定保护）</span>`
                                              : vj.created_by === "ai-director" || vj.created_by === "ai-pipeline"
                                              ? `<span class="ws-badge badge-ai-actor" style="font-size:10px;padding:1px 6px;">🤖 AI 导演</span>`
                                              : ""
                                          }
                                        </div>
                                        ${
                                          vj.qc_status === "black_frame"
                                            ? `<div class="qc-alert-banner"><span>⚠ 废片哨兵：疑似黑帧/异常过小</span></div>`
                                            : ""
                                        }
                                        <div class="flex-row justify-between text-xxs text-muted">
                                          <span>${vj.seed ? `Seed: ${vj.seed}` : "自动种子"}</span>
                                          <span class="text-gold">${vj.estimated_cost_usd ? formatUsd(vj.estimated_cost_usd) : ""}</span>
                                        </div>
                                        <div class="text-xxs text-muted line-clamp-2">${escHtml(vj.prompt)}</div>
                                        ${
                                          isMediaVideo
                                            ? (() => {
                                                const tb = getJobTrimBounds(vj);
                                                return `<div class="stack-sm">
                                                <div class="ws-grid-3" style="gap:4px;">
                                                  <button type="button" class="ws-btn ws-btn-sm ${role === "primary" ? "ws-btn-gold" : "ws-btn-surface"}" data-set-take-role="primary" data-job-id="${escHtml(vj.id)}">★ 主选</button>
                                                  <button type="button" class="ws-btn ws-btn-sm ${role === "audition" ? "ws-btn-gold" : "ws-btn-ghost"}" data-set-take-role="audition" data-job-id="${escHtml(vj.id)}">◎ 试演</button>
                                                  <button type="button" class="ws-btn ws-btn-sm ${role === "candidate" ? "ws-btn-surface" : "ws-btn-ghost"}" data-set-take-role="candidate" data-job-id="${escHtml(vj.id)}">候选</button>
                                                </div>
                                                <div class="flex-row" style="gap:4px;">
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
                                                </div>
                                                <div class="hidden" data-take-qa-panel="${escHtml(vj.id)}">
                                                  ${renderVideoQaAndTrimHtml(vj, {
                                                    compact: true,
                                                    targetVideoId: `takeVid_${vj.id}`,
                                                    posterUrl,
                                                  })}
                                                </div>
                                              </div>`;
                                              })()
                                            : ""
                                        }
                                      </div>
                                    </div>`;
                                })
                                .join("")}
                            </div>
                          </div>`
                        : ""
                    }
                  </div>`;
              })
              .join("")
      }
    </div>
  `;
}

function bindVideoStudioEvents(activeProj, sku, projShots, projVars, projJobs, skuProductRefs, roughCutSequence) {
  // 复用的「新增分镜」处理函数（顶栏按钮与步骤条主引导按钮共用）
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
          value: `母板 ${letter} (镜${nextIdx}) · 产品质感补镜特写`,
          placeholder: "例如：手握 WS-LIP-001 抽拉内管微距",
        },
        {
          name: "lip_state",
          label: "妆效 / 唇部状态",
          type: "text",
          value: sku?.hero_shade || "经典缎光正红（涂后）",
          placeholder: "例如：素唇、轻抿补妆、经典缎光正红",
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
          label: "俄语字幕（可选，留空不生成字幕层）",
          type: "text",
          value: "",
          placeholder: "例如：Тишина за секунду до выхода",
        },
        {
          name: "include_product",
          label: `标记「含 ${activeProj.sku_id || "WS-LIP-001"} 产品出镜」（生图自动注入物理规格锚点）`,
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

  // 复用的「一键为已定稿分镜生成视频」处理函数（自动识别本镜已锁定尾帧，优先切 FLF 首尾帧模式）
  const FLF_RECOMMENDED_ENGINES = ["fal:veo3.1-flf", "fal:kling-v3-pro", "runway:gen4.5", "runway:gen4_turbo"];
  const handlePushAllLockedVideo = async () => {
    const engineId = document.getElementById("batchVideoEngineSelect")?.value || "runway:gen4.5";
    const isShootout = Boolean(document.getElementById("batchShootoutChk")?.checked);
    const secondEngineId = document.getElementById("batchSecondVideoEngineSelect")?.value || "fal:kling-v3-pro";
    const lockedItems = projShots
      .map((s) => {
        const sVars = projVars.filter((v) => v.shot_id === s.id);
        const slots = getShotFrameSlots(s, sVars);
        return { shot: s, variant: slots.lockedStart, endVariant: slots.lockedEnd, isFlf: slots.hasLockedFlfPair };
      })
      .filter((x) => x.variant);

    if (lockedItems.length === 0) {
      return showToast("当前视频企划尚无「已定稿首帧」的分镜，请先锁定至少一个分镜首帧", "error");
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
        ? `\n✦ 自动识别到 ${flfCount} 个分镜已锁定首+尾双帧：将自动携带 end_image_url 走 FLF 首尾帧衔接（优先 fal:veo3.1-flf / fal:kling-v3-pro / runway:gen4.5）${i2vCount > 0 ? `；其余 ${i2vCount} 镜走单帧 I2V` : ""}。`
        : "";

    const confirmed = await openStudioConfirm({
      title: "确认批量生成视频片段",
      message: `本次将为 ${lockedItems.length} 个已定稿分镜提交视频生成（基准引擎：${engineId}${isShootout ? ` + ${secondEngineId}` : ""}）。${flfNote}\n本次预估消耗：${formatUsd(totalEst)}`,
      confirmText: `确认提交 (${formatUsd(totalEst)})`,
      cancelText: "取消",
      tone: "crimson",
    });
    if (!confirmed) return;

    if (!state.cloudMode) {
      return showToast(
        flfCount > 0
          ? `静态演示模式：已识别 ${flfCount} 个 FLF 首尾帧分镜 + ${i2vCount} 个单帧 I2V 分镜，接入云端即可真实出片`
          : "静态演示模式：连接 Cloudflare Functions 后即可批量调用视频引擎",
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
  };

  // 单分镜卡片：✦ 基于本镜首帧一键衍生尾帧（Flux Kontext）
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
            placeholder: "例如：手从唇边收回，抬眼凝视镜中自己，嘴角保持克制高定神态",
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
        showToast(`演示模式：已基于 ${shot.code} 首帧衍生尾帧 v${nextVer}，点击「锁尾帧」即可解锁 FLF 首尾帧衔接！`, "success");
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

  // 单分镜卡片：🎬 一键 FLF 首尾帧视频（已自动识别锁定首帧 + 尾帧）
  document.querySelectorAll("[data-quick-shot-video]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const shotId = btn.dataset.quickShotVideo;
      const startVarId = btn.dataset.startVarId;
      const endUrl = btn.dataset.endUrl || "";
      const shot = projShots.find((s) => s.id === shotId);
      if (!shot || !startVarId) return;

      const form = await openStudioForm({
        title: `FLF 首尾帧衔接出片 · ${shot.code}`,
        description: `已自动锁定本镜「首帧 Start + 尾帧 End」双定稿并填入 end_image_url，优先推荐 Veo 3.1 FLF / Kling 3.0 Pro / Runway Gen-4.5。`,
        submitText: "🎬 立即提交 FLF 视频队列",
        tone: "gold",
        fields: [
          {
            name: "model",
            label: "FLF 首尾帧视频引擎（优先推荐）",
            type: "select",
            value: "fal:veo3.1-flf",
            options: [
              { value: "fal:veo3.1-flf", label: "Google Veo 3.1 FLF（首尾帧无缝衔接 · 推荐）" },
              { value: "fal:kling-v3-pro", label: "可灵 Kling 3.0 Pro（手部持管 + 首尾帧）" },
              { value: "runway:gen4.5", label: "Runway Gen-4.5（旗舰电影级 first+last）" },
              { value: "runway:gen4_turbo", label: "Runway Gen-4 Turbo（极速试拍 first+last）" },
            ],
          },
          {
            name: "duration",
            label: "时长（秒）",
            type: "select",
            value: "6",
            options: [
              { value: "5", label: "5 秒 (Runway / Kling)" },
              { value: "6", label: "6 秒 (Veo 3.1 FLF)" },
              { value: "8", label: "8 秒 (Veo 3.1 FLF)" },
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
          model: form.model || "fal:veo3.1-flf",
          duration: Number(form.duration) || 6,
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

  // 步骤条动态主引导按钮
  document.getElementById("stepperPrimaryCtaBtn")?.addEventListener("click", async (e) => {
    const action = e.currentTarget.dataset.stepperAction;
    if (!action) return; // data-open-fcp-export 由 main.js 统一处理

    if (action === "add-shot") {
      await handleAddShot();
      return;
    }

    if (action === "batch-master") {
      state.uiPrefs.batchGenOpen = true;
      if (state.videoViewMode === "graph") {
        state.videoViewMode = "cards";
        state.syncUrlHash?.();
        renderVideoStudio();
      }
      const det = document.getElementById("batchVidMastersDetails");
      if (det) {
        det.open = true;
        det.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      return;
    }

    if (action === "review-lock") {
      const firstUnlocked = projShots.find((s) => !projVars.some((v) => v.shot_id === s.id && v.status === "locked"));
      if (!firstUnlocked) return;
      if (state.videoViewMode === "graph") {
        state.videoViewMode = "cards";
        state.syncUrlHash?.();
        renderVideoStudio();
      }
      const shotEl = document.querySelector(`[data-shot-card="${CSS.escape(firstUnlocked.id)}"]`);
      shotEl?.scrollIntoView({ behavior: "smooth", block: "center" });
      const firstVar = projVars
        .filter((v) => v.shot_id === firstUnlocked.id)
        .sort((a, b) => a.version - b.version)[0];
      if (firstVar) {
        const trigger = document.querySelector(`[data-open-drawer="${CSS.escape(firstVar.id)}"]`);
        if (trigger) trigger.click();
      } else {
        showToast(`已定位至待定稿分镜 ${firstUnlocked.code}`, "info");
      }
      return;
    }

    if (action === "batch-video") {
      await handlePushAllLockedVideo();
    }
  });

  // Live 延迟同步横幅一键应用
  document.getElementById("applyPendingLiveBtn")?.addEventListener("click", () => {
    state.uiPrefs.pendingLiveUpdate = false;
    state.uiPrefs.pendingLiveSummary = "";
    rerenderPreservingScroll();
  });

  // 持久化 <details> 展开/收起状态
  document.getElementById("batchVidMastersDetails")?.addEventListener("toggle", (e) => {
    state.uiPrefs.batchGenOpen = Boolean(e.currentTarget.open);
  });
  document.getElementById("videoScriptDetails")?.addEventListener("toggle", (e) => {
    state.uiPrefs.scriptPanelOpen = Boolean(e.currentTarget.open);
  });

  // 切换视频企划
  document.getElementById("vidCampaignSelect")?.addEventListener("change", (e) => {
    state.activeVideoProjectId = e.target.value;
    state.activeProjectId = e.target.value;
    state.graphState = null;
    state.liveLastSeq = 0;
    state.liveLastSyncedAt = "";
    state.remoteGraphNotice = "";
    state.uiPrefs.pendingLiveUpdate = false;
    state.uiPrefs.pendingLiveSummary = "";
    state.syncUrlHash?.();
    refreshWorkspace(e.target.value);
  });

  // 批量连续性母板提示词草稿实时持久化
  document.querySelectorAll(".batch-vid-prompt").forEach((el) => {
    el.addEventListener("input", (e) => {
      const shotId = el.dataset.shotId;
      if (!shotId) return;
      if (!state.batchDraftPrompts) state.batchDraftPrompts = {};
      state.batchDraftPrompts[shotId] = e.target.value;
    });
  });

  // Live 实时同步开关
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

  // 一键「人工接管 / 暂停 AI」⇄「恢复 AI 协同」切换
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

  // 右侧「制作过程流」抽屉折叠/展开 & 筛选
  document.getElementById("toggleActivityFeedBtn")?.addEventListener("click", () => {
    state.showActivityDrawer = !state.showActivityDrawer;
    rerenderPreservingScroll();
  });
  document.getElementById("collapseActivityDrawerBtn")?.addEventListener("click", () => {
    state.showActivityDrawer = false;
    rerenderPreservingScroll();
  });
  document.querySelectorAll("[data-feed-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activityFilter = btn.dataset.feedFilter;
      rerenderPreservingScroll();
    });
  });

  // 点击过程流记录 -> 高亮定位到画布对应节点或连线
  document.querySelectorAll("[data-locate-log]").forEach((el) => {
    el.addEventListener("click", () => {
      const logId = el.dataset.locateLog;
      const log = (state.activityLogs || []).find((x) => x.id === logId);
      if (!log) return;
      const detail = parseLogDetail(log.detail_json);

      if (state.videoViewMode !== "graph") {
        state.videoViewMode = "graph";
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
        showToast("已高亮定位到画布对应节点/连线", "success");
      } else {
        showToast("该日志为项目级事件（未绑定具体画布节点）", "info");
      }
    });
  });

  // 三视图切换（切到节点画布时自动收起制作过程流抽屉，留出全宽画布）
  document.querySelectorAll("[data-vid-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextMode = btn.dataset.vidView;
      if (!["cards", "filmstrip", "graph"].includes(nextMode)) return;
      state.videoViewMode = nextMode;
      if (nextMode === "graph") {
        state.showActivityDrawer = false;
      }
      state.syncUrlHash?.();
      renderVideoStudio();
    });
  });

  document.querySelectorAll("[data-vid-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.statusFilter = btn.dataset.vidFilter;
      rerenderPreservingScroll();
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

  document.getElementById("batchShootoutChk")?.addEventListener("change", (e) => {
    document.getElementById("batchSecondVideoEngineSelect")?.classList.toggle("hidden", !e.target.checked);
  });

  // 新增自由分镜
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

  // 编辑单镜（统一表单弹窗：取消返回 null，绝对不篡改 include_product）
  document.querySelectorAll("[data-edit-shot]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const shot = projShots.find((s) => s.id === btn.dataset.editShot);
      if (!shot) return;

      const form = await openStudioForm({
        title: `编辑分镜设置 · ${shot.code}`,
        description: "修改分镜标题、俄语字幕、剪辑时长及产品出镜标记。点击取消不会更改任何设置。",
        submitText: "保存设置",
        tone: "gold",
        fields: [
          {
            name: "title",
            label: "分镜标题",
            type: "text",
            required: true,
            value: shot.title || "",
          },
          {
            name: "ru_subtitle",
            label: "俄语字幕（导出 FCP 时自动生成字幕层）",
            type: "text",
            value: shot.ru_subtitle || "",
            placeholder: "留空则不生成字幕",
          },
          {
            name: "edit_duration",
            label: "剪辑建议时长（秒）",
            type: "number",
            required: true,
            min: 0.5,
            max: 30,
            step: 0.1,
            value: Number(shot.edit_duration || 3.2),
          },
          {
            name: "include_product",
            label: `标记「含 ${activeProj.sku_id || "WS-LIP-001"} 产品出镜」（生图自动注入 3.93:1 物理规格锚点）`,
            type: "checkbox",
            value: Boolean(Number(shot.include_product || 0)),
          },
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

  // 删除分镜（站内二次确认弹窗）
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

  // 设定视频片段三态角色（主选 / 试演 / 候选）
  document.querySelectorAll("[data-set-take-role]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const role = btn.dataset.setTakeRole;
      const jobId = btn.dataset.jobId;
      const targetJob = state.jobs.find((x) => x.id === jobId);
      const payload = { job_id: jobId, take_role: role };

      if (role === "primary" && targetJob?.qc_status === "black_frame") {
        const form = await openStudioForm({
          title: "强制选用黑帧嫌疑视频片段",
          description: "该素材被质检哨兵判定为黑帧嫌疑。如已人工确认画面正常，请填写强制选用原因后继续设为主选片段。",
          submitText: "确认设为主选片段",
          tone: "crimson",
          fields: [
            {
              name: "reason",
              label: "强制选用原因",
              type: "textarea",
              rows: 2,
              required: true,
              placeholder: "例如：暗调艺术过场镜头，人工核验画面清晰可用",
            },
          ],
        });
        if (!form || !form.reason) {
          showToast("已取消将黑帧嫌疑视频设为主选片段", "info");
          return;
        }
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
        if (targetJob) targetJob.take_role = role;
        saveLocalDemoStore();
        rerenderPreservingScroll();
        showToast(`已将该视频设为「${takeRoleMeta(role).label}」`, "success");
      }
    });
  });

  // 点击播放覆盖层：按需挂载视频流 src 并播放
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

  // 双模型并排静音循环盲测播放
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
      showToast(`已启动 ${videos.length} 路视频并排静音循环盲测（自动跳过 0.45s 解冻帧）`, "info");
    });
  });

  // 视频任意帧截取回流为新母板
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
        const ctx = canvas.getContext("2d");
        ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL("image/png");
        const ts = Number(videoEl.currentTime || 0).toFixed(2);

        if (!state.cloudMode) {
          return showToast(`已在本地抓取 ${ts}s 帧画面（云端模式下将自动直存 R2 并入节点画布）`, "info");
        }
        btn.disabled = true;
        btn.textContent = "正在直传 R2 并写入母板树...";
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
        showToast(`已截取 ${ts}s 无损帧成为 v${res.version} 新母板并归档 R2 + 节点画布！`, "success");
        await refreshWorkspace(activeProj.id);
      } catch (err) {
        showToast(`截帧失败: ${err.message}`, "error");
      } finally {
        btn.disabled = false;
        btn.textContent = "📸 截取当前帧为新母板（直存 R2 & 入画布）";
      }
    });
  });

  // 废片黑帧一键安全化改写重绘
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

  // 批量推送已定稿母板生视频
  document.getElementById("pushAllLockedVideoBtn")?.addEventListener("click", handlePushAllLockedVideo);

  // 批量连续性母板生成（站内费用确认弹窗）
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
        btn.textContent = "立即在云端批量生成连续性母板";
      }
    }
  });

  // ElevenLabs 俄语旁白 / Foley 音效快捷生成
  document.getElementById("submitQuickAudioBtn")?.addEventListener("click", async () => {
    if (!state.cloudMode) return showToast("请在云端模式下生成配音/音效", "error");
    const providerId = document.getElementById("quickAudioEngineSelect")?.value || "elevenlabs:tts";
    const text = document.getElementById("quickAudioPromptInput")?.value.trim();
    if (!text) return showToast("请输入俄语台词或音效英文描述", "error");
    try {
      await apiCall("/generate", "POST", {
        provider_id: providerId,
        sku_id: activeProj.sku_id || "WS-LIP-001",
        project_id: activeProj.id,
        prompt: text,
      });
      showToast("音频已生成归档 R2，可在下方连播预览条试听并自动入 FCP 音轨", "success");
      await refreshWorkspace(activeProj.id);
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  // 合成审片总图直传 R2
  document.getElementById("composeVideoSheetBtn")?.addEventListener("click", () => composeAndUploadSheet(activeProj, projShots, projVars));

  // 5 帧视觉 QA 抽帧条 & Smart Trim 展开控制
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

  // 全片串联粗剪连播逻辑（严格按各 Take 的 Smart Trim [trim_in_sec, trim_out_sec] 起止）
  bindRoughCutPlayer(roughCutSequence);
}

function bindRoughCutPlayer(sequence) {
  const vidEl = document.getElementById("roughCutVideoEl");
  const audEl = document.getElementById("roughCutAudioEl");
  const audSel = document.getElementById("roughCutAudioSelect");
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

  const playSegment = (idx) => {
    if (idx >= sequence.length) {
      playingAll = false;
      if (audEl) audEl.pause();
      if (statusEl) statusEl.textContent = "✓ 全片串联粗剪预览播放完毕";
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
    const rawUrl = item.job.output_r2_url || "";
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
    const audUrl = audSel?.value || "";
    if (audEl && audUrl) {
      audEl.src = toCanvasSafeUrl(audUrl);
      audEl.currentTime = 0;
      audEl.play().catch(() => {});
    }
    playSegment(0);
  });

  document.getElementById("pauseRoughCutBtn")?.addEventListener("click", () => {
    playingAll = false;
    vidEl.pause();
    if (audEl) audEl.pause();
  });

  document.querySelectorAll(".rough-cut-seg").forEach((seg) => {
    seg.addEventListener("click", () => {
      playingAll = false;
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
 * 当用户处于编辑态/弹窗/折叠面板展开态时，绝不强制销毁重绘，改为在顶部柔和提示条中提示一键同步。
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

    // 拖拽节点、拖线或平移画布期间完全跳过本拍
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

      // 防止异步请求返回期间用户已切换至其它视频项目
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
      // 静默容错，等待下一个 5s 周期重试
    } finally {
      state.liveSyncing = false;
    }
  }, 5000);
}

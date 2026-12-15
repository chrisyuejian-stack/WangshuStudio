/**
 * 望舒 WangShu Creative OS v3.1 — 工作区 3：商业视频广告工坊 (Ad Video Studio)
 * 新增 v3.1 核心能力：
 *  1. 「镜头卡片视图」 ⇄ 「节点连线画布」双视图一键切换（共用同一份 D1 数据）
 *  2. 单片与团队预估成本仪表盘 + 批量提交费用确认弹窗
 *  3. 视频任意帧一键截取回流为新母板（零手动下载/上传，Canvas -> R2 -> D1 variants + 节点画布血缘连线）
 *  4. 双模型并发盲测 (Shootout) 并排静音循环对比 + 三态 Take 角色切换（主 Take / 试演集 / 候选）
 *  5. 自动废片哨兵黑帧标红 + 「一键安全化改写重绘」
 *  6. 底部「全片顺序连播预览条」（自动跳过 0.45s 解冻帧 + 叠加试听 ElevenLabs 俄语旁白/Foley 音效）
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
} from "../state.js";
import { renderVideoNodeGraph, focusGraphTarget, applyLiveGraphSnapshot } from "./video_node_graph.js";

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
                暂无制作过程记录。<br/>当 AI 导演推送分镜、连线或主理人锁片/改词时，每一步将在此实时滚动呈现。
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
                    ? `<span class="ws-badge badge-human-override" style="font-size:10px;padding:1px 6px;">✋ 主理人已接管（锁定保护）</span>`
                    : `<span class="ws-badge ws-badge-gold" style="font-size:10px;padding:1px 6px;">👤 ${escHtml(log.actor || "主理人")}</span>`;

                  const canLocate = Boolean(
                    detail.node_id || detail.target_node_id || detail.variant_id || detail.job_id || detail.edge_id || (log.target_type && log.target_type !== "project" && log.target_id)
                  );
                  const metaBits = [
                    detail.model ? `模型: ${detail.model}` : "",
                    detail.seed !== undefined && detail.seed !== null ? `Seed: ${detail.seed}` : "",
                    detail.duration_sec ? `耗时: ${detail.duration_sec}s` : "",
                    detail.estimated_cost_usd ? `预估: ${formatUsd(detail.estimated_cost_usd)}` : "",
                  ].filter(Boolean);
                  const nodeRefs = [
                    detail.source_node_id ? `源节点: ${detail.source_node_id}` : "",
                    detail.target_node_id ? `目标节点: ${detail.target_node_id}` : "",
                    detail.node_id && detail.node_id !== detail.target_node_id ? `节点: ${detail.node_id}` : "",
                    detail.parent_variant_id ? `父版本: ${detail.parent_variant_id}` : "",
                  ].filter(Boolean);

                  return `
                    <div class="feed-item-card ${isAi ? "is-ai" : isHumanOverride ? "is-human-override" : ""}">
                      <div class="flex-row justify-between flex-wrap" style="gap:4px;">
                        ${badgeHtml}
                        <span class="text-xxs text-muted mono">${formatClockTime(log.created_at)}</span>
                      </div>
                      <div class="feed-item-summary" data-locate-log="${escHtml(log.id)}" title="${canLocate ? "点击高亮定位画布对应节点/连线" : ""}">
                        ${escHtml(log.summary)}
                      </div>
                      <div class="flex-row justify-between flex-wrap" style="gap:4px;">
                        <span class="text-xxs text-muted">${escHtml(metaBits.slice(0, 2).join(" · ") || log.action_type)}</span>
                        ${
                          canLocate
                            ? `<button type="button" class="ws-btn ws-btn-ghost ws-btn-sm" data-locate-log="${escHtml(log.id)}" style="padding:2px 7px;font-size:10.5px;color:var(--ws-gold);">🎯 定位节点</button>`
                            : ""
                        }
                      </div>
                      ${
                        detail.prompt || metaBits.length > 0 || nodeRefs.length > 0
                          ? `<details class="feed-item-details">
                              <summary>展开完整 Prompt / Seed / 节点与成本</summary>
                              ${
                                metaBits.length > 0
                                  ? `<div style="margin-top:5px;color:var(--ws-gold);">${escHtml(metaBits.join(" ｜ "))}</div>`
                                  : ""
                              }
                              ${
                                nodeRefs.length > 0
                                  ? `<div class="mono" style="margin-top:4px;font-size:10px;color:var(--ws-ivory-muted);">${escHtml(nodeRefs.join(" · "))}</div>`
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

  const isAiPaused = Number(activeProj.ai_paused || 0) === 1;
  const projShots = state.shots
    .filter((s) => s.project_id === activeProj.id)
    .sort((a, b) => a.sort_order - b.sort_order);
  const projVars = state.variants.filter((v) => v.project_id === activeProj.id);
  const projJobs = state.jobs.filter((j) => j.project_id === activeProj.id);
  const lockedCount = projShots.filter((s) => projVars.some((v) => v.shot_id === s.id && v.status === "locked")).length;
  const projLogsCount = (state.activityLogs || []).filter((l) => !l.project_id || l.project_id === activeProj.id).length;

  const videoI2vProviders = state.providers.filter((p) => p.capability === "video.i2v" || p.capability === "video.flf");
  const audioProviders = state.providers.filter((p) => p.capability.startsWith("audio."));
  const skuProductRefs = state.skuAssets.filter((a) => a.sku_id === (activeProj.sku_id || "WS-LIP-001"));
  const succeededAudios = projJobs.filter((j) => j.status === "SUCCEEDED" && (j.job_type === "audio_gen" || (j.output_r2_url || "").endsWith(".mp3")));

  const compareItems = state.compareIds.map((id) => projVars.find((v) => v.id === id)).filter(Boolean);
  const cost = state.costSummary || { project_cost_usd: 0, today_team_cost_usd: 0 };

  // 构造全片顺序连播序列（优先各镜 primary Take，其次首个成功视频）
  const roughCutSequence = projShots
    .map((shot) => {
      const shotVids = projJobs.filter(
        (j) =>
          j.shot_id === shot.id &&
          j.status === "SUCCEEDED" &&
          j.output_r2_url &&
          j.output_r2_url.endsWith(".mp4")
      );
      const primary =
        shotVids.find((j) => j.take_role === "primary" || j.id === shot.locked_video_job_id) ||
        shotVids[0] ||
        null;
      return { shot, job: primary };
    })
    .filter((x) => x.job);

  host.innerHTML = `
    <div class="stack-lg">
      <!-- 1. 视频企划控制顶栏 + Live 实时导演监视器控件 + 人工接管开关 + 成本仪表盘 -->
      <div class="ws-panel stack-md ${isAiPaused ? "is-human-override-bar" : ""}" id="videoMonitorTopBar">
        <div class="flex-row justify-between flex-wrap">
          <div class="flex-row flex-wrap" style="gap:10px;">
            <span class="ws-badge ws-badge-crimson">视频广告工坊 · ${escHtml(activeProj.sku_id || "WS-LIP-001")}</span>
            <select id="vidCampaignSelect" class="ws-select" style="width:auto;min-width:255px;font-weight:600;">
              ${vidProjects
                .map(
                  (p) =>
                    `<option value="${escHtml(p.id)}" ${p.id === activeProj.id ? "selected" : ""}>${escHtml(p.code)} · ${escHtml(p.title)}</option>`
                )
                .join("")}
            </select>
            <!-- 双视图一键切换 -->
            <div class="nav-tabs" style="padding:3px;">
              <button type="button" data-vid-view="cards" class="nav-tab-btn ${state.videoViewMode === "cards" ? "active" : ""}" style="padding:5px 11px;font-size:12px;">
                镜头卡片视图
              </button>
              <button type="button" data-vid-view="graph" class="nav-tab-btn ${state.videoViewMode === "graph" ? "active" : ""}" style="padding:5px 11px;font-size:12px;">
                节点连线画布
              </button>
            </div>
            <span class="ws-badge ws-badge-gold">锁定 ${lockedCount}/${projShots.length} 镜</span>
          </div>

          <!-- Live 导演监视器两枚核心控件 + 过程流抽屉 + 成本仪表盘 -->
          <div class="flex-row flex-wrap" style="gap:8px;">
            <button type="button" id="toggleLiveMonitorBtn" class="live-pill-btn ${state.liveMonitorEnabled ? "is-live" : ""}" title="每 5 秒静默增量同步 AI 导演最新分镜、节点连线、Prompt 与 Take 状态">
              <span class="live-dot"></span>
              <span>${state.liveMonitorEnabled ? "Live 实时同步" : "Live 已暂停"}</span>
            </button>
            <button type="button" id="toggleAiPauseBtn" class="ws-btn ws-btn-sm ${isAiPaused ? "ws-btn-gold" : "ws-btn-surface"}" style="${isAiPaused ? "box-shadow:0 0 14px rgba(222,186,118,0.35);" : "border-color:rgba(222,186,118,0.55);color:var(--ws-gold);"}">
              ${isAiPaused ? "▶ 恢复 AI 协同（当前人工接管中）" : "✋ 人工接管 / 暂停 AI"}
            </button>
            <button type="button" id="toggleActivityFeedBtn" class="ws-btn ws-btn-sm ${state.showActivityDrawer ? "ws-btn-gold" : "ws-btn-ghost"}">
              ≡ 导演过程流 (${projLogsCount})
            </button>
            <span class="cost-pill" title="基于已提交任务按模型单价实时统计">
              本项目 <strong>${formatUsd(cost.project_cost_usd)}</strong> ｜ 今日团队 <strong>${formatUsd(cost.today_team_cost_usd)}</strong>
            </span>
            <button type="button" class="ws-btn ws-btn-gold ws-btn-sm" id="openFcpExportBtn">导出 FCPXML / 打包 ZIP</button>
          </div>
        </div>

        ${
          isAiPaused
            ? `<div class="human-override-strip" id="humanOverrideStatusStrip">
                <span>✋ 主理人人工接管中 · AI 自动推进已暂停（带 X-Actor: ai-director 的自动写入将返回 409 拦截保护）</span>
                <span class="text-xxs" style="color:var(--ws-ivory);">你可放心调整节点连线、改词、截帧或切换主 Take，完成后点击上方「恢复 AI 协同」</span>
              </div>`
            : ""
        }

        <!-- 第二行操作条：批量双模型推视频 / 审片总图 / AB 对比 / 新增分镜 -->
        <div class="flex-row justify-between flex-wrap" style="border-top:1px solid var(--ws-border);padding-top:10px;">
          <div class="flex-row flex-wrap">
            ${
              state.videoViewMode === "cards"
                ? `<span class="text-xs text-muted">母板筛选：</span>
                  ${[
                    ["all", "全部"],
                    ["locked", "✓ 已锁定"],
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
                    .join("")}`
                : `<span class="text-xs text-gold">拖线连接节点端口即自动切换单帧 I2V / 首尾帧 FLF / 尾帧续写 / Aleph 2.0 换物模式 · 点击右侧过程流可直达高亮节点</span>`
            }
          </div>

          <div class="flex-row flex-wrap">
            <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="toggleCompareBarBtn">AB 对比 (${state.compareIds.length}/4)</button>
            <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="composeVideoSheetBtn">合成审片总图传 R2</button>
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
            <button type="button" class="ws-btn ws-btn-crimson ws-btn-sm" id="pushAllLockedVideoBtn">一键推已锁定母板生视频</button>
            <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" id="addVideoShotBtn">+ 新增分镜</button>
          </div>
        </div>

        ${
          activeProj.script_body
            ? `<details class="ws-panel-subtle text-xs">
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
      </div>

      <!-- 2. 可选展开：4 槽位 AB 同屏连续性对比台 -->
      ${
        state.showComparePanel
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
                              <img src="${escHtml(toThumbUrl(v.r2_url, 480))}" alt="${escHtml(v.shot_code)}" loading="lazy" decoding="async" />
                            </div>
                          </div>`
                        )
                        .join("")}
                    </div>`
              }
            </div>`
          : ""
      }

      <!-- 3. 主工作区 + 右侧可折叠「实时制作过程流（Director Activity Feed）」抽屉 -->
      <div class="video-studio-shell ${state.showActivityDrawer ? "with-feed-drawer" : ""}">
        <div class="stack-lg" style="min-width:0;">
          ${
            state.videoViewMode === "graph"
              ? `<div id="videoNodeGraphHost"></div>`
              : renderCardsBodyHtml(activeProj, sku, projShots, projVars, projJobs, skuProductRefs)
          }

          <!-- 4. 底部：全片顺序连播预览条（串联粗剪 + 自动跳过 0.45s 解冻帧 + 俄语旁白/Foley 叠加试听） -->
          <div class="ws-panel rough-cut-bar stack-md">
            <div class="flex-row justify-between flex-wrap">
              <div>
                <h3 style="font-size:15.5px;" class="text-gold">▶ 全片串联粗剪连播预览条（按主 Take 顺序连播 · 自动跳过前 0.45s 解冻帧）</h3>
                <p class="text-xxs text-muted">
                  当前可连播主轨镜头：${roughCutSequence.length} / ${projShots.length} 镜 · 可叠加试听 ElevenLabs 俄语旁白 / 音效，满意后一键打包 FCP 离线工程 ZIP。
                </p>
              </div>
              <div class="flex-row flex-wrap">
                <select id="roughCutAudioSelect" class="ws-select" style="width:auto;min-width:210px;font-size:12px;">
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
              </div>
            </div>

            ${
              roughCutSequence.length === 0
                ? `<div class="ws-panel-subtle text-xs text-muted" style="text-align:center;padding:18px;">
                    尚无已完成的视频 Take。可在「镜头卡片视图」或「节点连线画布」提交 Runway / 可灵 Kling / Google Veo 3.1 视频任务，成片自动归档 R2 并加入此处连播！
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
                        <span class="text-xxs text-muted">每镜按 edit_duration 自动切下一镜</span>
                      </div>
                      <div class="rough-cut-timeline" id="roughCutTimeline">
                        ${roughCutSequence
                          .map(
                            (item, idx) => `
                            <button type="button" class="rough-cut-seg" data-rough-idx="${idx}">
                              <div class="flex-row justify-between">
                                <strong class="text-gold">${escHtml(item.shot.code)}</strong>
                                <span class="text-xxs text-muted">${item.shot.edit_duration || 3.2}s</span>
                              </div>
                              <div class="text-xxs text-muted line-clamp-2" style="margin-top:3px;text-align:left;">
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

  if (state.videoViewMode === "graph") {
    const graphHost = document.getElementById("videoNodeGraphHost");
    if (graphHost) renderVideoNodeGraph(graphHost, activeProj, projShots, projVars, projJobs);
  }

  bindVideoStudioEvents(activeProj, sku, projShots, projVars, skuProductRefs, roughCutSequence);
  ensureLiveMonitorTimer(activeProj);
}

function renderCardsBodyHtml(activeProj, sku, projShots, projVars, projJobs, skuProductRefs) {
  return `
    <!-- 云端批量连续性母板生成器（树状锚定自动接力 + SKU 人货融合 + Seed + 预设） -->
    <details class="ws-panel">
      <summary style="cursor:pointer;font-weight:600;color:var(--ws-gold);font-size:14.5px;">
        ✦ 云端批量连续性母板生成器（树状锚定 M-A 自动接力衍生其余 N 镜 / 支持自动融合 ${escHtml(activeProj.sku_id)} 参考图）
      </summary>
      <div class="stack-md" style="margin-top:14px;">
        <div class="ws-grid-4">
          <div>
            <label class="ws-label">签约数字模特</label>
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
              <option value="parallel">并发直出（全部分镜同时锚定模特基准图）</option>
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
            <label class="ws-label">或复用已有锁定母板作锚点</label>
            <select id="batchVidBaseVarSelect" class="ws-select">
              <option value="">自动使用签约模特基准图</option>
              ${projVars
                .filter((v) => v.status === "locked" || v.shot_code === "M-A")
                .map((v) => `<option value="${escHtml(v.id)}">${escHtml(v.shot_code)} v${v.version} (${escHtml(v.status)})</option>`)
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
          <span class="text-xxs text-muted">提交前自动估算费用；fal.ai Webhook 完成后无需停留在网页亦自动归档 R2 + D1 + Notion。</span>
          <button type="button" class="ws-btn ws-btn-crimson" id="submitBatchVidMastersBtn">立即在云端批量生成连续性母板</button>
        </div>
      </div>
    </details>

    <!-- 各分镜：母板版本树 + 页内内嵌 <video> 多 Take 试演台（支持截帧回流 + 并排盲测 + 三态 Take 角色） -->
    <div class="stack-lg">
      ${projShots
        .map((shot, idx) => {
          const allShotVars = projVars.filter((v) => v.shot_id === shot.id).sort((a, b) => a.version - b.version);
          const visibleVars =
            state.statusFilter === "all" ? allShotVars : allShotVars.filter((v) => v.status === state.statusFilter);
          const lockedVar = allShotVars.find((v) => v.status === "locked");

          const shotVideoJobs = projJobs.filter(
            (j) =>
              j.shot_id === shot.id &&
              (j.job_type.startsWith("runway") ||
                j.job_type === "video_i2v" ||
                j.job_type === "video_flf" ||
                j.job_type === "video_extend")
          );

          return `
            <div class="ws-panel stack-md">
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
                    <span>母板：${allShotVars.length} ｜ 视频 Take：${shotVideoJobs.length}</span>
                  </div>
                </div>

                <div class="flex-row flex-wrap">
                  ${idx > 0 ? `<button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-move-shot="${escHtml(shot.id)}" data-dir="-1" title="上移分镜">↑</button>` : ""}
                  ${idx < projShots.length - 1 ? `<button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-move-shot="${escHtml(shot.id)}" data-dir="1" title="下移分镜">↓</button>` : ""}
                  <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-edit-shot="${escHtml(shot.id)}">设置字幕/产品关联</button>
                  ${
                    lockedVar
                      ? `<span class="ws-badge ws-badge-ok">已锁定 v${lockedVar.version} (${escHtml(lockedVar.locked_by || "主理人")})</span>`
                      : `<span class="ws-badge ws-badge-warn">待锁定母板</span>`
                  }
                </div>
              </div>

              <!-- A. 母板版本卡片 -->
              ${
                visibleVars.length === 0
                  ? `<div class="text-xs text-muted" style="padding:18px 0;text-align:center;">当前筛选下暂无母板版本。</div>`
                  : `<div class="ws-grid-4">
                      ${visibleVars
                        .map((v) => {
                          const st = statusMeta(v.status);
                          const cmtCount = state.comments.filter((c) => c.variant_id === v.id).length;
                          const inCmp = state.compareIds.includes(v.id);
                          const parentObj = state.variants.find((x) => x.id === v.parent_variant_id);
                          const parentTag = parentObj ? `衍生自 ${parentObj.shot_code} v${parentObj.version}` : "根锚点";
                          const isBadQc = v.qc_status === "black_frame" || v.qc_status === "warning";
                          return `
                            <div class="media-card ${v.status === "locked" ? "is-locked" : ""}">
                              <div class="media-thumb-wrap aspect-9-16" style="cursor:pointer;" data-open-drawer="${escHtml(v.id)}">
                                <img src="${escHtml(toThumbUrl(v.r2_url, 480))}" alt="${escHtml(v.shot_code)} v${v.version}" loading="lazy" decoding="async" />
                                <div class="media-overlay-top">
                                  <span class="ws-badge" style="background:rgba(0,0,0,0.75);color:#fff;">v${v.version}</span>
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
                                  <div class="text-xs line-clamp-2" style="color:var(--ws-ivory-muted);">${escHtml(v.tweak_note || "连续性候选母板")}</div>
                                  <div class="ws-grid-3" style="gap:6px;">
                                    <button type="button" class="ws-btn ws-btn-sm ${v.status === "locked" ? "ws-btn-gold" : "ws-btn-surface"}" data-quick-lock="${escHtml(v.id)}">锁定</button>
                                    <button type="button" class="ws-btn ws-btn-sm ws-btn-surface text-gold" data-open-drawer="${escHtml(v.id)}">微调/视频</button>
                                    <button type="button" class="ws-btn ws-btn-sm ${inCmp ? "ws-btn-gold" : "ws-btn-ghost"}" data-toggle-compare="${escHtml(v.id)}">${inCmp ? "对比中" : "+对比"}</button>
                                  </div>
                                </div>
                              </div>`;
                          })
                          .join("")}
                      </div>`
              }

              <!-- B. 多 Take 视频试演台（支持并排静音盲测 + 截当前帧回流母板 + Primary/Audition/Candidate 角色切换） -->
              ${
                shotVideoJobs.length > 0
                  ? `<div class="ws-panel-subtle stack-sm">
                      <div class="flex-row justify-between flex-wrap">
                        <span class="text-xs text-gold" style="font-weight:600;">🎬 本镜多引擎视频 Take 试演台（主 Take 进 FCP 主轨 · 试演集进 &lt;audition&gt; · 支持任意帧截回母板）</span>
                        <div class="flex-row">
                          ${
                            shotVideoJobs.filter((j) => j.status === "SUCCEEDED").length >= 2
                              ? `<button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-shootout-sync-play="${escHtml(shot.id)}">⟳ 并排静音循环盲测</button>`
                              : ""
                          }
                          <span class="text-xxs text-muted">共 ${shotVideoJobs.length} 条</span>
                        </div>
                      </div>
                      <div class="shootout-grid" data-shot-takes-grid="${escHtml(shot.id)}">
                        ${shotVideoJobs
                          .map((vj) => {
                            const role = vj.take_role || (shot.locked_video_job_id === vj.id ? "primary" : "candidate");
                            const rMeta = takeRoleMeta(role);
                            const isMediaVideo = vj.output_r2_url && /\.(mp4|mov|webm)(\?|$)/i.test(vj.output_r2_url);
                            const safeVideoSrc = isMediaVideo ? toPlayableVideoUrl(vj.output_r2_url) : "";
                            const srcVar = vj.source_variant_id
                              ? state.variants.find((x) => x.id === vj.source_variant_id)
                              : lockedVar || visibleVars[0];
                            const posterUrl = srcVar?.r2_url ? toThumbUrl(srcVar.r2_url, 480) : "";
                            return `
                              <div class="media-card ${role === "primary" && vj.status === "SUCCEEDED" ? "is-locked" : ""}">
                                <div class="media-thumb-wrap aspect-9-16">
                                  ${
                                    vj.status === "SUCCEEDED" && isMediaVideo
                                      ? `<div class="ws-video-lazy-wrap">
                                           <video id="takeVid_${escHtml(vj.id)}" data-src="${escHtml(safeVideoSrc)}" ${posterUrl ? `poster="${escHtml(posterUrl)}"` : ""} crossorigin="anonymous" controls playsinline preload="none"></video>
                                           <button type="button" class="ws-video-play-overlay" data-lazy-play-video="takeVid_${escHtml(vj.id)}" title="点击加载并播放视频流">
                                             <span class="ws-video-play-circle">▶</span>
                                             <span class="ws-video-play-label">点击播放</span>
                                           </button>
                                         </div>`
                                      : `<div style="height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:16px;text-align:center;" class="text-xs text-muted">
                                          <div class="ws-badge ${vj.status === "FAILED" ? "ws-badge-err" : "ws-badge-warn"}">${escHtml(vj.status)}</div>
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
                                    vj.status === "SUCCEEDED" && isMediaVideo
                                      ? `<div class="stack-sm">
                                          <div class="ws-grid-3" style="gap:4px;">
                                            <button type="button" class="ws-btn ws-btn-sm ${role === "primary" ? "ws-btn-gold" : "ws-btn-surface"}" data-set-take-role="primary" data-job-id="${escHtml(vj.id)}">★ 主 Take</button>
                                            <button type="button" class="ws-btn ws-btn-sm ${role === "audition" ? "ws-btn-gold" : "ws-btn-ghost"}" data-set-take-role="audition" data-job-id="${escHtml(vj.id)}">◎ 试演集</button>
                                            <button type="button" class="ws-btn ws-btn-sm ${role === "candidate" ? "ws-btn-surface" : "ws-btn-ghost"}" data-set-take-role="candidate" data-job-id="${escHtml(vj.id)}">候选</button>
                                          </div>
                                          <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" style="width:100%;"
                                            data-extract-frame-job="${escHtml(vj.id)}"
                                            data-shot-id="${escHtml(shot.id)}">
                                            📸 截取当前帧为新母板（直存 R2 & 入画布）
                                          </button>
                                        </div>`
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
        .join("")}
    </div>
  `;
}

function bindVideoStudioEvents(activeProj, sku, projShots, projVars, skuProductRefs, roughCutSequence) {
  document.getElementById("vidCampaignSelect")?.addEventListener("change", (e) => {
    state.activeVideoProjectId = e.target.value;
    state.graphState = null;
    state.liveLastSeq = 0;
    state.liveLastSyncedAt = "";
    state.remoteGraphNotice = "";
    refreshWorkspace(e.target.value);
  });

  // 批量连续性母板提示词草稿实时持久化（避免 5s Live 刷新覆盖用户输入）
  document.querySelectorAll(".batch-vid-prompt").forEach((el) => {
    el.addEventListener("input", (e) => {
      const shotId = el.dataset.shotId;
      if (!shotId) return;
      if (!state.batchDraftPrompts) state.batchDraftPrompts = {};
      state.batchDraftPrompts[shotId] = e.target.value;
    });
  });

  // Live 实时同步开关（默认开启，5 秒静默增量刷新）
  document.getElementById("toggleLiveMonitorBtn")?.addEventListener("click", () => {
    state.liveMonitorEnabled = !state.liveMonitorEnabled;
    showToast(
      state.liveMonitorEnabled
        ? "已开启 ● Live 实时同步（每 5 秒自动增量同步 AI 导演进度）"
        : "已暂停 Live 自动刷新，可随时点击恢复",
      "info"
    );
    renderVideoStudio();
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
            ? "✋ 已进入「主理人人工接管中」状态：AI 自动推进已暂停，可安心改词/连线/换主 Take"
            : "▶ 已恢复 AI 导演实时协同自动推进",
          "success"
        );
        renderVideoStudio();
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
          ? `[${state.user?.username || "chris"}] 开启「人工接管 / 暂停 AI」保护，AI 自动推进已暂停`
          : `[${state.user?.username || "chris"}] 解除人工接管，恢复 AI 导演实时协同`,
        detail: { ai_paused: nextPaused, manual_override: nextPaused },
      });
      saveLocalDemoStore();
      showToast(nextPaused ? "✋ 已切换为「人工接管中」状态" : "▶ 已恢复 AI 协同", "success");
      renderVideoStudio();
    }
  });

  // 右侧「导演过程流」抽屉折叠/展开 & 筛选
  document.getElementById("toggleActivityFeedBtn")?.addEventListener("click", () => {
    state.showActivityDrawer = !state.showActivityDrawer;
    renderVideoStudio();
  });
  document.getElementById("collapseActivityDrawerBtn")?.addEventListener("click", () => {
    state.showActivityDrawer = false;
    renderVideoStudio();
  });
  document.querySelectorAll("[data-feed-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activityFilter = btn.dataset.feedFilter;
      renderVideoStudio();
    });
  });

  // 点击过程流记录 -> 高亮定位到画布对应节点或连线
  document.querySelectorAll("[data-locate-log]").forEach((el) => {
    el.addEventListener("click", () => {
      const logId = el.dataset.locateLog;
      const log = (state.activityLogs || []).find((x) => x.id === logId);
      if (!log) return;
      const detail = parseLogDetail(log.detail_json);

      // 若当前在卡片视图，自动切换到节点连线画布后再定位聚焦
      if (state.videoViewMode !== "graph") {
        state.videoViewMode = "graph";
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

  // 镜头卡片视图 ⇄ 节点连线画布切换
  document.querySelectorAll("[data-vid-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.videoViewMode = btn.dataset.vidView;
      renderVideoStudio();
    });
  });

  document.querySelectorAll("[data-vid-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.statusFilter = btn.dataset.vidFilter;
      renderVideoStudio();
    });
  });

  document.getElementById("toggleCompareBarBtn")?.addEventListener("click", () => {
    state.showComparePanel = !state.showComparePanel;
    renderVideoStudio();
  });
  document.getElementById("hideCompareBarBtn")?.addEventListener("click", () => {
    state.showComparePanel = false;
    renderVideoStudio();
  });
  document.getElementById("clearCompareSlotsBtn")?.addEventListener("click", () => {
    state.compareIds = [];
    renderVideoStudio();
  });

  document.getElementById("batchShootoutChk")?.addEventListener("change", (e) => {
    document.getElementById("batchSecondVideoEngineSelect")?.classList.toggle("hidden", !e.target.checked);
  });

  // 新增自由分镜
  document.getElementById("addVideoShotBtn")?.addEventListener("click", async () => {
    const nextIdx = projShots.length + 1;
    const letter = String.fromCharCode(64 + Math.min(nextIdx, 26));
    const code = `M-${letter}${nextIdx > 26 ? nextIdx : ""}`;
    const title = window.prompt("输入新增分镜标题（例如：手握 WS-LIP-001 抽拉内管微距）：", `母板 ${letter} (镜${nextIdx}) · 产品质感补镜特写`);
    if (!title) return;
    const ruSub = window.prompt("可选：输入该分镜对应的俄语字幕（可留空）：", "") || "";

    if (state.cloudMode) {
      await apiCall("/shots/upsert", "POST", {
        project_id: activeProj.id,
        code,
        sort_order: nextIdx,
        title,
        lip_state: sku?.hero_shade || "经典缎光正红（涂后）",
        edit_duration: 3.0,
        include_product: 1,
        product_ref_url: skuProductRefs[0]?.r2_url || "",
        ru_subtitle: ruSub,
      });
      state.graphState = null;
      await refreshWorkspace(activeProj.id);
    } else {
      state.shots.push({
        id: `${activeProj.id}_${code}`,
        project_id: activeProj.id,
        code,
        sort_order: nextIdx,
        title,
        lip_state: "经典缎光正红",
        edit_duration: 3.0,
        include_product: 1,
        ru_subtitle: ruSub,
      });
      saveLocalDemoStore();
      renderVideoStudio();
    }
    showToast(`已新增分镜 ${code}`, "success");
  });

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
        renderVideoStudio();
      }
    });
  });

  // 编辑单镜俄语字幕与产品关联
  document.querySelectorAll("[data-edit-shot]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const shot = projShots.find((s) => s.id === btn.dataset.editShot);
      if (!shot) return;
      const newSub = window.prompt(`设置 ${shot.code} 的俄语字幕（导出 FCPXML 时自动生成 Basic Title 字幕层）：`, shot.ru_subtitle || "");
      if (newSub === null) return;
      const newDur = window.prompt(`设置 ${shot.code} 的剪辑建议时长（秒）：`, String(shot.edit_duration || 3.2));
      const incProd = window.confirm(`是否在 ${shot.code} 中标记「含 ${activeProj.sku_id} 产品出镜」（生图时自动注入 3.93:1 物理规格锚点）？`);

      if (state.cloudMode) {
        await apiCall("/shots/upsert", "POST", {
          ...shot,
          ru_subtitle: newSub,
          edit_duration: Number(newDur) || shot.edit_duration,
          include_product: incProd ? 1 : 0,
          product_ref_url: incProd ? shot.product_ref_url || skuProductRefs[0]?.r2_url || "" : "",
        });
        await refreshWorkspace(activeProj.id);
      } else {
        shot.ru_subtitle = newSub;
        shot.edit_duration = Number(newDur) || shot.edit_duration;
        shot.include_product = incProd ? 1 : 0;
        saveLocalDemoStore();
        renderVideoStudio();
      }
      showToast(`已更新分镜 ${shot.code} 设置`, "success");
    });
  });

  // 设定 Take 三态角色（primary / audition / candidate）
  document.querySelectorAll("[data-set-take-role]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const role = btn.dataset.setTakeRole;
      const jobId = btn.dataset.jobId;
      const targetJob = state.jobs.find((x) => x.id === jobId);
      const payload = { job_id: jobId, take_role: role };

      if (role === "primary" && targetJob?.qc_status === "black_frame") {
        const reason = window.prompt("⚠ 该素材被 QC 哨兵判定为黑帧嫌疑，若确认强制选用请输入原因：");
        if (!reason || !reason.trim()) {
          showToast("已取消将黑帧嫌疑视频设为主 Take（需填写强制选用原因）", "info");
          return;
        }
        payload.force_override = true;
        payload.override_reason = reason.trim();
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
        renderVideoStudio();
      }
    });
  });

  // 点击播放覆盖层：按需挂载视频流 src 并播放，避免并发抢占连接池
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

  // 双模型并排静音循环盲测播放（自动按需激活 data-src）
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
          try { v.currentTime = 0.45; } catch {}
          v.play().catch(() => {});
        };
        if (v.readyState >= 1) startPlay();
        else v.addEventListener("loadedmetadata", startPlay, { once: true });
      });
      showToast(`已启动 ${videos.length} 路视频并排静音循环盲测（自动跳过 0.45s 解冻帧）`, "info");
    });
  });

  // 视频任意帧截取回流为新母板（零下载零上传 -> R2 + D1 variants + 节点画布血缘连线）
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
          note: `从视频 Take (${ts}s) 截取的无损母板帧`,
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

  // 批量推送已锁定母板生视频（支持双模型盲测 + 预估费用确认弹窗）
  document.getElementById("pushAllLockedVideoBtn")?.addEventListener("click", async () => {
    const engineId = document.getElementById("batchVideoEngineSelect")?.value || "runway:gen4.5";
    const isShootout = document.getElementById("batchShootoutChk")?.checked;
    const secondEngineId = document.getElementById("batchSecondVideoEngineSelect")?.value || "fal:kling-v3-pro";
    const lockedItems = projShots
      .map((s) => ({ shot: s, variant: projVars.find((v) => v.shot_id === s.id && v.status === "locked") }))
      .filter((x) => x.variant);

    if (lockedItems.length === 0) {
      return showToast("当前视频企划尚无「已锁定」母板，请先锁定至少一个分镜", "error");
    }
    if (!state.cloudMode) {
      return showToast("静态演示模式：连接 Cloudflare Functions 后即可批量调用视频引擎", "info");
    }

    const providersToRun = isShootout && secondEngineId !== engineId ? [engineId, secondEngineId] : [engineId];
    const totalEst = providersToRun.reduce(
      (sum, pid) => sum + estimateClientCostUsd(pid, { duration: 5, count: lockedItems.length }),
      0
    );
    if (
      !window.confirm(
        `本次将把 ${lockedItems.length} 个已锁定分镜推入 ${providersToRun.join(" + ")}（共 ${lockedItems.length * providersToRun.length} 条 5s 视频），本次预估消耗 ${formatUsd(totalEst)}，确认提交？`
      )
    ) {
      return;
    }

    try {
      for (const item of lockedItems) {
        await apiCall("/video", "POST", {
          variant_id: item.variant.id,
          model: engineId,
          shootout_providers: providersToRun.length > 1 ? providersToRun : undefined,
          duration: 5,
          ratio: activeProj.aspect_ratio || "9:16",
          motion_prompt: item.shot.default_motion_prompt || "Subtle European cinema camera movement, warm 3200K lighting",
        });
      }
      showToast(`已批量提交视频队列（预估 ${formatUsd(totalEst)}），完成后自动归档 R2`, "success");
      await refreshWorkspace(activeProj.id);
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  // 批量连续性母板生成（含预估费用确认弹窗）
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
    if (!window.confirm(`本次批量生成 ${shotsPayload.length} 个分镜 × ${perShot} 张 = ${totalImages} 张母板，预估消耗 ${formatUsd(estCost)}，确认提交？`)) {
      return;
    }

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
      showToast(`已提交 ${res.submitted_count} 个任务（另有 ${res.waiting_anchor_count} 个等待首镜自动接力）`, "success");
      await refreshWorkspace(activeProj.id);
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "立即在云端批量生成连续性母板";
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
      showToast("音频已生成归档 R2，可在下方连播预览条试听并自动入 FCPXML 音轨", "success");
      await refreshWorkspace(activeProj.id);
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  // 合成审片总图直传 R2
  document.getElementById("composeVideoSheetBtn")?.addEventListener("click", () => composeAndUploadSheet(activeProj, projShots, projVars));

  // 全片串联粗剪连播逻辑（自动跳过 0.45s 解冻帧 + 音轨同步试听）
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
    highlightSeg(idx);
    if (statusEl) {
      statusEl.textContent = `正在连播 [${idx + 1}/${sequence.length}] ${item.shot.code} (${item.job.engine}) · 已跳过前 0.45s 解冻帧`;
    }
    vidEl.src = toCanvasSafeUrl(item.job.output_r2_url);
    vidEl.onloadedmetadata = () => {
      try {
        if (vidEl.duration > 0.6) vidEl.currentTime = 0.45;
      } catch {}
      vidEl.play().catch(() => {});
    };
  };

  vidEl.ontimeupdate = () => {
    if (!playingAll) return;
    const item = sequence[currentIdx];
    const editDur = Number(item?.shot?.edit_duration || 3.2);
    if (vidEl.currentTime >= 0.45 + editDur) {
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
  const cw = 450, ch = 800, pad = 16, headerH = 58;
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
      const col = i % cols, row = Math.floor(i / cols);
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
 * 使用服务端单调递增 seq 游标，杜绝时钟漂移；并在请求返回后二次校验项目切换与拖拽态。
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

    // 若用户正在编辑输入框、拖拽节点或画布/连线，延后到下一拍避免打断操作
    const activeEl = document.activeElement;
    const isTyping =
      activeEl &&
      (activeEl.tagName === "TEXTAREA" || activeEl.tagName === "INPUT" || activeEl.tagName === "SELECT") &&
      document.getElementById("viewVideoStudio")?.contains(activeEl);
    if (
      isTyping ||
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

      // 防止异步请求返回期间用户已切换至其它视频项目，杜绝跨项目状态污染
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

        if (state.activeTab === "video" && !state.graphState?.draggingNodeId) {
          renderVideoStudio();
        }
      }
    } catch {
      // 静默容错，等待下一个 5s 周期重试
    } finally {
      state.liveSyncing = false;
    }
  }, 5000);
}


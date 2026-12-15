/**
 * 望舒 WangShu Creative OS v3.0 — 工作区 3：商业视频广告工坊 (Ad Video Studio)
 * 核心能力：
 *  1. 动态 N 镜分镜管理（增删、排序、设置剪辑时长、俄语字幕、勾选「含 SKU 产品出镜」）
 *  2. 4 槽位 AB 同屏连续性对比 + 云端树状锚定批量母板生成 + 2×2/多格审片总图合成直传 R2
 *  3. 多引擎视频化（Runway Gen-4.5 / Turbo / Aleph 2.0 / 可灵 Kling 3.0 Pro / Google Veo 3.1）+ 页内 <video> 多 Take 试演选片
 *  4. ElevenLabs 俄语旁白 / Foley 音效快捷生成 + Final Cut Pro v1.10 (.fcpxml) 多轨工程导出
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
} from "../state.js";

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
        <p class="text-xs text-muted">点击下方按钮创建商业短视频或单时空微电影企划，AI 导演将自动生成 SOP v3.1 树状连续性分镜与俄语字幕。</p>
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

  const projShots = state.shots
    .filter((s) => s.project_id === activeProj.id)
    .sort((a, b) => a.sort_order - b.sort_order);
  const projVars = state.variants.filter((v) => v.project_id === activeProj.id);
  const projJobs = state.jobs.filter((j) => j.project_id === activeProj.id);
  const lockedCount = projShots.filter((s) => projVars.some((v) => v.shot_id === s.id && v.status === "locked")).length;

  const videoI2vProviders = state.providers.filter((p) => p.capability === "video.i2v");
  const audioProviders = state.providers.filter((p) => p.capability.startsWith("audio."));
  const skuProductRefs = state.skuAssets.filter((a) => a.sku_id === (activeProj.sku_id || "WS-LIP-001"));

  const compareItems = state.compareIds.map((id) => projVars.find((v) => v.id === id)).filter(Boolean);

  host.innerHTML = `
    <div class="stack-lg">
      <!-- 1. 视频企划控制顶栏 -->
      <div class="ws-panel stack-md">
        <div class="flex-row justify-between flex-wrap">
          <div class="flex-row flex-wrap" style="gap:10px;">
            <span class="ws-badge ws-badge-crimson">视频广告工坊 · ${escHtml(activeProj.sku_id || "WS-LIP-001")}</span>
            <select id="vidCampaignSelect" class="ws-select" style="width:auto;min-width:290px;font-weight:600;">
              ${vidProjects
                .map(
                  (p) =>
                    `<option value="${escHtml(p.id)}" ${p.id === activeProj.id ? "selected" : ""}>${escHtml(p.code)} · ${escHtml(p.title)}</option>`
                )
                .join("")}
            </select>
            <span class="ws-badge ws-badge-gold">锁定进度：${lockedCount} / ${projShots.length} 镜</span>
            ${activeProj.sheet_r2_url ? `<a href="${escHtml(activeProj.sheet_r2_url)}" target="_blank" rel="noopener" class="text-xs">查看 2×2 审片总图 ↗</a>` : ""}
          </div>

          <div class="flex-row flex-wrap">
            <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="toggleCompareBarBtn">
              AB 同屏对比 (${state.compareIds.length}/4)
            </button>
            <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="composeVideoSheetBtn">合成审片总图传 R2</button>
            <select id="batchVideoEngineSelect" class="ws-select" style="width:auto;padding:6px 10px;font-size:12px;">
              ${videoI2vProviders
                .map((p) => `<option value="${escHtml(p.id)}">${escHtml(p.name)}</option>`)
                .join("")}
            </select>
            <button type="button" class="ws-btn ws-btn-crimson ws-btn-sm" id="pushAllLockedVideoBtn">一键推已锁定母板生视频</button>
            <button type="button" class="ws-btn ws-btn-gold ws-btn-sm" id="openFcpExportBtn">导出 FCPXML 多轨工程</button>
          </div>
        </div>

        <!-- 状态筛选 + 分镜增管 + 脚本折叠预览 -->
        <div class="flex-row justify-between flex-wrap" style="border-top:1px solid var(--ws-border);padding-top:10px;">
          <div class="flex-row flex-wrap">
            <span class="text-xs text-muted">母板状态筛选：</span>
            ${[
              ["all", "全部版本"],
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
              .join("")}
          </div>

          <div class="flex-row flex-wrap">
            <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" id="addVideoShotBtn">+ 新增分镜 (突破4镜限制)</button>
            <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" id="openImportJsonBtn">导入母板 JSON</button>
          </div>
        </div>

        ${
          activeProj.script_body
            ? `<details class="ws-panel-subtle text-xs">
                <summary style="cursor:pointer;color:var(--ws-gold);font-weight:600;">展开查看 Notion 同步脚本正文 & 俄语配音/音效生成面板</summary>
                <p style="margin-top:8px;white-space:pre-wrap;color:var(--ws-ivory-muted);">${escHtml(activeProj.script_body)}</p>
                <div class="flex-row flex-wrap" style="margin-top:12px;padding-top:10px;border-top:1px solid var(--ws-border);">
                  <select id="quickAudioEngineSelect" class="ws-select" style="width:auto;">
                    ${audioProviders.map((ap) => `<option value="${escHtml(ap.id)}">${escHtml(ap.name)}</option>`).join("")}
                  </select>
                  <input id="quickAudioPromptInput" type="text" class="ws-input" style="flex:1;min-width:240px;" placeholder="输入俄语旁白台词（如：Тишина за секунду до выхода）或英文 Foley 拟音描述..." />
                  <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" id="submitQuickAudioBtn">生成音频入轨</button>
                </div>
              </details>`
            : ""
        }
      </div>

      <!-- 2. 可选展开：4 槽位 AB 同屏连续性对比台 -->
      ${
        state.showComparePanel || compareItems.length > 0
          ? `<div class="ws-panel stack-md ${state.showComparePanel ? "" : "hidden"}" id="videoCompareSection">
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
                  ? `<div class="text-xs text-muted" style="padding:14px 0;">请在下方任意母板卡片点击「+对比」加入同屏检视（最多 4 张）。</div>`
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
                              <img src="${escHtml(v.r2_url)}" alt="${escHtml(v.shot_code)}" />
                            </div>
                          </div>`
                        )
                        .join("")}
                    </div>`
              }
            </div>`
          : ""
      }

      <!-- 3. 云端批量连续性母板生成器（树状锚定自动接力 + SKU 人货融合） -->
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
                      data-prod-ref="${escHtml(s.product_ref_url || skuProductRefs[0]?.r2_url || "")}">${escHtml(defaultPrompt)}</textarea>
                  </div>`;
              })
              .join("")}
          </div>

          <div class="flex-row justify-between flex-wrap">
            <span class="text-xxs text-muted">系统将自动为 EU-03 注入无下巴沟锁脸指令，并为勾选「融合参考图」的分镜调用 Flux Kontext Multi。</span>
            <button type="button" class="ws-btn ws-btn-crimson" id="submitBatchVidMastersBtn">立即在云端批量生成连续性母板</button>
          </div>
        </div>
      </details>

      <!-- 4. 各分镜：母板版本树 + 页内内嵌 <video> 多 Take 试演台 -->
      <div class="stack-lg">
        ${projShots
          .map((shot, idx) => {
            const allShotVars = projVars.filter((v) => v.shot_id === shot.id).sort((a, b) => a.version - b.version);
            const visibleVars =
              state.statusFilter === "all" ? allShotVars : allShotVars.filter((v) => v.status === state.statusFilter);
            const lockedVar = allShotVars.find((v) => v.status === "locked");

            // 该分镜下已生成的全部视频 Take
            const shotVideoJobs = projJobs.filter(
              (j) =>
                j.shot_id === shot.id &&
                (j.job_type.startsWith("runway") || j.job_type === "video_i2v")
            );

            return `
              <div class="ws-panel stack-md">
                <!-- 分镜标题与属性快捷编辑 -->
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
                      <span>母板数：${allShotVars.length} ｜ 视频 Take：${shotVideoJobs.length}</span>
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

                <!-- A. 母板图像版本卡片网格 -->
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
                            return `
                              <div class="media-card ${v.status === "locked" ? "is-locked" : ""}">
                                <div class="media-thumb-wrap aspect-9-16" style="cursor:pointer;" data-open-drawer="${escHtml(v.id)}">
                                  <img src="${escHtml(v.r2_url)}" alt="${escHtml(v.shot_code)} v${v.version}" loading="lazy" />
                                  <div class="media-overlay-top">
                                    <span class="ws-badge" style="background:rgba(0,0,0,0.75);color:#fff;">v${v.version}</span>
                                    <span class="ws-badge ${st.cls}">${st.label}</span>
                                  </div>
                                  <div class="media-overlay-bottom">
                                    <span>${escHtml(parentTag)}</span>
                                    <span>批注 ${cmtCount}</span>
                                  </div>
                                </div>
                                <div class="media-card-body">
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

                <!-- B. 该分镜下的内嵌 <video> 多引擎试演集 (Takes) -->
                ${
                  shotVideoJobs.length > 0
                    ? `<div class="ws-panel-subtle stack-sm">
                        <div class="flex-row justify-between">
                          <span class="text-xs text-gold" style="font-weight:600;">🎬 本镜视频化多 Take 试演台（选定主选 Take 将置顶进入 FCPXML &lt;audition&gt; 轨道）</span>
                          <span class="text-xxs text-muted">共 ${shotVideoJobs.length} 条</span>
                        </div>
                        <div class="ws-grid-4">
                          ${shotVideoJobs
                            .map((vj, tIdx) => {
                              const isPrimary = shot.locked_video_job_id
                                ? shot.locked_video_job_id === vj.id
                                : tIdx === 0;
                              const isMediaVideo = vj.output_r2_url && vj.output_r2_url.endsWith(".mp4");
                              return `
                                <div class="media-card ${isPrimary && vj.status === "SUCCEEDED" ? "is-locked" : ""}">
                                  <div class="media-thumb-wrap aspect-9-16">
                                    ${
                                      vj.status === "SUCCEEDED" && isMediaVideo
                                        ? `<video src="${escHtml(vj.output_r2_url)}" controls playsinline preload="metadata"></video>`
                                        : `<div style="height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:16px;text-align:center;" class="text-xs text-muted">
                                            <div class="ws-badge ${vj.status === "FAILED" ? "ws-badge-err" : "ws-badge-warn"}">${escHtml(vj.status)}</div>
                                            <div style="margin-top:8px;">${escHtml(vj.engine)}</div>
                                            ${vj.error_msg ? `<div class="text-xxs" style="color:var(--ws-rose);margin-top:6px;">${escHtml(vj.error_msg)}</div>` : ""}
                                          </div>`
                                    }
                                  </div>
                                  <div class="media-card-body">
                                    <div class="flex-row justify-between">
                                      <span class="ws-badge ws-badge-crimson">${escHtml(vj.engine)}</span>
                                      ${
                                        vj.status === "SUCCEEDED"
                                          ? `<button type="button" class="ws-btn ws-btn-sm ${isPrimary ? "ws-btn-gold" : "ws-btn-ghost"}" data-lock-video-take="${escHtml(vj.id)}" data-shot-id="${escHtml(shot.id)}">
                                              ${isPrimary ? "★ 主选 Take" : "设为主选"}
                                            </button>`
                                          : ""
                                      }
                                    </div>
                                    <div class="text-xxs text-muted line-clamp-2">${escHtml(vj.prompt)}</div>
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
    </div>
  `;

  bindVideoStudioEvents(activeProj, sku, projShots, projVars, skuProductRefs);
}

function bindVideoStudioEvents(activeProj, sku, projShots, projVars, skuProductRefs) {
  document.getElementById("vidCampaignSelect")?.addEventListener("change", (e) => {
    state.activeVideoProjectId = e.target.value;
    refreshWorkspace(e.target.value);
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

  // 分镜上下排序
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

  // 设定本镜主选视频 Take
  document.querySelectorAll("[data-lock-video-take]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const jobId = btn.dataset.lockVideoTake;
      const shotId = btn.dataset.shotId;
      if (state.cloudMode) {
        await apiCall("/shots/lock-video", "POST", { shot_id: shotId, job_id: jobId });
        await refreshWorkspace(activeProj.id);
      } else {
        const s = state.shots.find((x) => x.id === shotId);
        if (s) s.locked_video_job_id = jobId;
        saveLocalDemoStore();
        renderVideoStudio();
      }
      showToast("已设为本镜 FCPXML 主选剪辑 Take", "success");
    });
  });

  // 批量推送所有已锁定母板进入所选视频引擎
  document.getElementById("pushAllLockedVideoBtn")?.addEventListener("click", async () => {
    const engineId = document.getElementById("batchVideoEngineSelect")?.value || "runway:gen4.5";
    const lockedItems = projShots
      .map((s) => ({ shot: s, variant: projVars.find((v) => v.shot_id === s.id && v.status === "locked") }))
      .filter((x) => x.variant);

    if (lockedItems.length === 0) {
      return showToast("当前视频企划尚无「已锁定」母板，请先锁定至少一个分镜", "error");
    }
    if (!state.cloudMode) {
      return showToast("静态演示模式：连接 Cloudflare Functions 后即可批量调用视频引擎", "info");
    }

    try {
      for (const item of lockedItems) {
        await apiCall("/video", "POST", {
          variant_id: item.variant.id,
          model: engineId,
          duration: 5,
          ratio: activeProj.aspect_ratio || "9:16",
          motion_prompt: item.shot.default_motion_prompt || "Subtle European cinema camera movement, warm 3200K lighting",
        });
      }
      showToast(`已将 ${lockedItems.length} 个锁定分镜推入 ${engineId} 队列`, "success");
      await refreshWorkspace(activeProj.id);
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  // 批量连续性母板生成提交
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

    const btn = document.getElementById("submitBatchVidMastersBtn");
    btn.disabled = true;
    btn.textContent = "正在提交云端树状队列...";
    try {
      const res = await apiCall("/projects/batch-generate", "POST", {
        project_id: activeProj.id,
        sku_id: activeProj.sku_id || "WS-LIP-001",
        model_code: document.getElementById("batchVidModelSelect")?.value || activeProj.model_id,
        anchor_mode: document.getElementById("batchVidAnchorMode")?.value || "chained",
        variants_per_shot: Number(document.getElementById("batchVidPerShot")?.value || 1),
        base_variant_id: document.getElementById("batchVidBaseVarSelect")?.value || "",
        shots: shotsPayload,
      });
      showToast(`已提交 ${res.submitted_count} 个任务（另有 ${res.waiting_anchor_count} 个等待首镜锚点自动接力）`, "success");
      await refreshWorkspace(activeProj.id);
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "立即在云端批量生成连续性母板";
    }
  });

  // 快捷俄语旁白 / Foley 音效生成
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
      showToast("音频已生成归档 R2，导出 FCPXML 时将自动挂载进音轨", "success");
      await refreshWorkspace(activeProj.id);
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  // 合成 2x2 / 多格审片总图直传 R2
  document.getElementById("composeVideoSheetBtn")?.addEventListener("click", () => composeAndUploadSheet(activeProj, projShots, projVars));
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

  showToast("正在浏览器合成高清连续性审片总图...", "info");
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
      showToast("审片总图已上传 R2 并同步 Notion DB 4", "success");
      window.open(res.sheet_r2_url, "_blank");
      await refreshWorkspace(activeProj.id);
    } else {
      const a = document.createElement("a");
      a.href = dataUrl;
      a.download = `${activeProj.id}_continuity_sheet.jpg`;
      a.click();
    }
  } catch (err) {
    showToast(`总图合成失败（需 R2 允许跨域读取）: ${err.message}`, "error");
  }
}

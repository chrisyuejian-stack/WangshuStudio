/**
 * 望舒 WangShu Creative OS v3.1 — 工作区 5：可插拔 AI 引擎矩阵、成本仪表盘、Prompt 预设库 & 品牌合规 CI 中心
 */

import {
  state,
  escHtml,
  formatUsd,
  apiCall,
  showToast,
  refreshWorkspace,
  saveLocalDemoStore,
  openStudioConfirm,
  openStudioForm,
} from "../state.js";

export function renderEnginesAndCi() {
  const host = document.getElementById("viewEnginesCi");
  if (!host) return;

  const cs = state.cloudStatus || {
    hasD1: state.cloudMode,
    hasR2: state.cloudMode,
    hasNotionToken: false,
    hasFalKey: false,
    hasRunwayKey: false,
    hasElevenLabsKey: false,
    hasOpenAiKey: false,
  };

  const statusPills = [
    ["D1 数据库", cs.hasD1],
    ["R2 存储桶", cs.hasR2],
    ["NOTION_TOKEN (6库双向)", cs.hasNotionToken],
    ["FAL_KEY (Flux/Kling/Veo/FLF/Extend)", cs.hasFalKey],
    ["RUNWAYML_API_SECRET (Gen-4.5/FLF/Aleph2)", cs.hasRunwayKey],
    ["ELEVENLABS_API_KEY (俄语配音/拟音)", cs.hasElevenLabsKey],
  ];

  const filteredJobs = state.jobs.filter((j) => {
    if (state.activeSkuId === "ALL") return true;
    const proj = state.projects.find((p) => p.id === j.project_id);
    return !proj || (proj.sku_id || "WS-LIP-001") === state.activeSkuId;
  });

  const cost = state.costSummary || { project_cost_usd: 0, today_team_cost_usd: 0, total_cost_usd: 0 };

  host.innerHTML = `
    <div class="stack-lg">
      <!-- 1. 云端基础设施、团队成本仪表盘与 14 大可插拔引擎 -->
      <div class="ws-panel stack-md">
        <div class="flex-row justify-between flex-wrap">
          <div>
            <h2 style="font-size:19px;">可插拔多 AI 引擎网关 · 成本与 Webhook 自动收割中枢</h2>
            <p class="text-xs text-muted">v3.1 已全线支持 fal.ai Webhook 后台自动归档（关闭网页也能落库 R2 + D1 + Notion DB 4）、废片黑帧自动哨兵检测与单片成本追踪。</p>
          </div>
          <div class="flex-row flex-wrap">
            <span class="ws-badge ws-badge-gold">本项目预估已消耗 ${formatUsd(cost.project_cost_usd)}</span>
            <span class="ws-badge ws-badge-crimson">今日团队总消耗 ${formatUsd(cost.today_team_cost_usd)}</span>
            <span class="ws-badge">历史累计 ${formatUsd(cost.total_cost_usd)}</span>
          </div>
        </div>

        <div class="flex-row flex-wrap">
          ${statusPills
            .map(
              ([lbl, ok]) =>
                `<span class="ws-badge ${ok ? "ws-badge-ok" : "ws-badge-warn"}">${ok ? "●" : "○"} ${escHtml(lbl)}</span>`
            )
            .join("")}
        </div>

        <div class="ws-grid-3">
          ${state.providers
            .map((p) => {
              const priceTxt = p.pricing
                ? p.pricing.usd > 0
                  ? `$${p.pricing.usd}/${p.pricing.unit === "second" ? "秒" : p.pricing.unit === "image" ? "张" : "次"}`
                  : "免费内置"
                : "";
              return `
                <div class="ws-panel-subtle stack-sm">
                  <div class="flex-row justify-between">
                    <span class="ws-badge ws-badge-gold">${escHtml(p.vendor)} · ${escHtml(p.badge)}</span>
                    <div class="flex-row">
                      ${priceTxt ? `<span class="text-xxs text-gold mono">${escHtml(priceTxt)}</span>` : ""}
                      <span class="ws-badge ${p.ready ? "ws-badge-ok" : "ws-badge-warn"}">${p.ready ? "● 就绪" : "○ 待配"}</span>
                    </div>
                  </div>
                  <div style="font-weight:600;font-size:13.5px;">${escHtml(p.name)}</div>
                  <p class="text-xxs text-muted">${escHtml(p.description)}</p>
                  <div class="flex-row justify-between text-xxs text-muted" style="border-top:1px solid var(--ws-border);padding-top:6px;">
                    <span class="mono">${escHtml(p.id)}</span>
                    <span>密钥: <code class="text-gold">${escHtml(p.secretKey)}</code></span>
                  </div>
                </div>`;
            })
            .join("")}
        </div>
      </div>

      <!-- 2. 品牌合规 CI 巡检器 & 全局异步任务队列 -->
      <div class="ws-grid-2">
        <!-- 左：望舒品牌红线 CI 巡检台 + 高频 Prompt 预设库管理 -->
        <div class="stack-md">
          <div class="ws-panel stack-md">
            <div class="flex-row justify-between flex-wrap">
              <div>
                <h3 style="font-size:16px;" class="text-gold">望舒品牌合规 CI 巡检器</h3>
                <p class="text-xxs text-muted">拦截 10 大绝对禁词（支持否定语境前 12 字豁免）与淘汰模特（EU-02/AS-01/AS-02）。</p>
              </div>
              <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" id="runNotionPrCiBtn">巡检 Notion「PR待审」</button>
            </div>

            <textarea id="ciTestTextarea" rows="3" class="ws-textarea" placeholder="在此输入广告文案、脚本或生图 Prompt 进行即时合规预检..."></textarea>

            <div class="flex-row justify-between flex-wrap">
              <div id="ciTestResultBox" class="text-xs text-muted">等待检测...</div>
              <button type="button" class="ws-btn ws-btn-gold ws-btn-sm" id="runInstantCiBtn">即时合规预检</button>
            </div>

            <div class="stack-sm" style="max-height:170px;overflow-y:auto;">
              ${
                state.ciReports.length === 0
                  ? `<div class="text-xxs text-muted">暂无 Notion 云端 PR 巡检历史记录。</div>`
                  : state.ciReports
                      .map((r) => {
                        let issues = [];
                        try { issues = JSON.parse(r.issues_json || "[]"); } catch {}
                        const ok = r.status === "PASS";
                        return `
                          <div class="ws-panel-subtle flex-row justify-between text-xs">
                            <span>${ok ? "✅" : "❌"} ${escHtml(r.title)}${issues.length ? ` — ${escHtml(issues.join("；"))}` : ""}</span>
                            <span class="text-xxs text-muted">${escHtml((r.checked_at || "").slice(5, 16).replace("T", " "))}</span>
                          </div>`;
                      })
                      .join("")
              }
            </div>
          </div>

          <!-- 望舒高频 Prompt 预设词库管理 -->
          <div class="ws-panel stack-md">
            <div class="flex-row justify-between flex-wrap">
              <div>
                <h3 style="font-size:16px;" class="text-gold">望舒高频 Prompt 预设词库 (${(state.presets || []).length})</h3>
                <p class="text-xxs text-muted">微调面板、视频工坊与节点画布均可一键插入预设词，全团队云端共享。</p>
              </div>
              <button type="button" class="ws-btn ws-btn-sm ws-btn-gold" id="addPromptPresetBtn">+ 新增预设词</button>
            </div>

            <div class="stack-sm" style="max-height:240px;overflow-y:auto;">
              ${(state.presets || [])
                .map(
                  (pr) => `
                  <div class="ws-panel-subtle stack-sm" style="padding:10px;">
                    <div class="flex-row justify-between flex-wrap">
                      <div class="flex-row">
                        <span class="ws-badge ws-badge-gold">${escHtml(pr.category)}</span>
                        <strong class="text-xs">${escHtml(pr.title)}</strong>
                        <span class="ws-badge">${escHtml(pr.scope)}</span>
                      </div>
                      <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-del-preset="${escHtml(pr.id)}" style="color:var(--ws-rose);">删除</button>
                    </div>
                    <div class="text-xxs text-muted mono line-clamp-2">${escHtml(pr.prompt_text)}</div>
                  </div>`
                )
                .join("")}
            </div>
          </div>
        </div>

        <!-- 右：全局多引擎异步任务中心 -->
        <div class="ws-panel stack-md">
          <div class="flex-row justify-between flex-wrap">
            <div>
              <h3 style="font-size:16px;" class="text-gold">全局多引擎生成队列 (${filteredJobs.length})</h3>
              <p class="text-xxs text-muted">fal.ai 任务已启用 Webhook 后台自动归档，亦可手动立即轮询 Runway / fal 进度。</p>
            </div>
            <button type="button" class="ws-btn ws-btn-sm ws-btn-gold" id="pollAllJobsNowBtn">↻ 立即轮询队列进度</button>
          </div>

          <div class="stack-sm" style="max-height:600px;overflow-y:auto;">
            ${
              filteredJobs.length === 0
                ? `<div class="ws-panel-subtle text-xs text-muted" style="text-align:center;padding:30px;">当前 SKU 下暂无异步生成任务记录。</div>`
                : filteredJobs
                    .map((j) => {
                      const stCls =
                        j.status === "SUCCEEDED"
                          ? "ws-badge-ok"
                          : j.status === "FAILED"
                          ? "ws-badge-err"
                          : "ws-badge-warn";
                      const isVid = j.output_r2_url && j.output_r2_url.endsWith(".mp4");
                      const isAud = j.output_r2_url && j.output_r2_url.endsWith(".mp3");
                      return `
                        <div class="ws-panel-subtle stack-sm">
                          <div class="flex-row justify-between flex-wrap">
                            <div class="flex-row flex-wrap">
                              <span class="ws-badge ws-badge-gold">${escHtml(j.engine)}</span>
                              <span class="text-xs" style="font-weight:600;">${escHtml(j.project_id)} · ${escHtml(j.shot_code)}</span>
                              <span class="ws-badge ${stCls}">${escHtml(j.status)}</span>
                              ${j.qc_status === "black_frame" ? `<span class="ws-badge ws-badge-err">⚠ 黑帧废片</span>` : ""}
                              ${j.seed ? `<span class="text-xxs mono text-muted">Seed:${j.seed}</span>` : ""}
                              ${j.estimated_cost_usd ? `<span class="text-xxs text-gold">${formatUsd(j.estimated_cost_usd)}</span>` : ""}
                            </div>
                            <span class="text-xxs text-muted">${escHtml(j.created_by)} · ${escHtml((j.created_at || "").slice(5, 16).replace("T", " "))}</span>
                          </div>
                          <div class="text-xxs text-muted line-clamp-2">${escHtml(j.prompt)}</div>
                          ${j.error_msg ? `<div class="text-xxs" style="color:var(--ws-rose);">${escHtml(j.error_msg)}</div>` : ""}
                          ${
                            j.output_r2_url
                              ? isVid
                                ? `<video src="${escHtml(j.output_r2_url)}" controls playsinline preload="metadata" style="max-height:190px;border-radius:8px;background:#000;"></video>`
                                : isAud
                                ? `<audio src="${escHtml(j.output_r2_url)}" controls style="width:100%;"></audio>`
                                : `<div class="flex-row justify-between">
                                    <img src="${escHtml(j.output_r2_url)}" alt="output" style="height:68px;border-radius:6px;object-fit:cover;" />
                                    <a href="${escHtml(j.output_r2_url)}" target="_blank" rel="noopener" class="text-xs">打开 R2 原件 ↗</a>
                                  </div>`
                              : ""
                          }
                        </div>`;
                    })
                    .join("")
            }
          </div>
        </div>
      </div>
    </div>
  `;

  bindEnginesAndCiEvents();
}

function evaluateLocalBrandCi(text = "") {
  const forbidden = ["古装", "汉服", "发冠", "花钿", "影楼", "红灯笼", "亚克力", "未定稿纸盒", "100%不掉色", "治疗唇炎"];
  const negations = ["不使用", "不靠", "严禁", "无", "拒绝", "禁止", "非", "而非", "不要", "避免", "未出现"];
  const eliminated = ["EU-02", "AS-01", "AS-02"];
  const hasUnnegated = (src, term) => {
    let idx = 0;
    while (true) {
      const pos = src.indexOf(term, idx);
      if (pos === -1) return false;
      const ctx = src.slice(Math.max(0, pos - 12), pos);
      if (!negations.some((neg) => ctx.includes(neg))) return true;
      idx = pos + term.length;
    }
  };
  const issues = [];
  if (text.trim().length < 30) issues.push("正文或分镜描述不足30字");
  for (const w of forbidden) {
    if (hasUnnegated(text, w)) issues.push(`命中品牌禁词「${w}」`);
  }
  for (const em of eliminated) {
    if (hasUnnegated(text, em)) issues.push(`误用已淘汰模特「${em}」`);
  }
  return issues;
}

function bindEnginesAndCiEvents() {
  document.getElementById("runInstantCiBtn")?.addEventListener("click", async () => {
    const text = document.getElementById("ciTestTextarea")?.value || "";
    const out = document.getElementById("ciTestResultBox");
    if (!text.trim()) return showToast("请先输入待检测文本", "error");
    try {
      if (state.cloudMode) {
        const res = await apiCall("/ci/run", "POST", { mode: "text", title: "工作台即时草稿", text });
        out.textContent = res.summary;
        out.style.color = res.passed ? "#93E6BE" : "#F5A3A9";
      } else {
        const issues = evaluateLocalBrandCi(text);
        const passed = issues.length === 0;
        out.textContent = passed
          ? "✅ CI PASS · 符合望舒品牌视觉红线与模特白名单"
          : `❌ CI FAIL: ${issues.join("；")}`;
        out.style.color = passed ? "#93E6BE" : "#F5A3A9";
      }
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  document.getElementById("runNotionPrCiBtn")?.addEventListener("click", async () => {
    if (!state.cloudMode) return showToast("请在云端模式下巡检 Notion 脚本库", "error");
    const btn = document.getElementById("runNotionPrCiBtn");
    btn.disabled = true;
    btn.textContent = "巡检中...";
    try {
      const res = await apiCall("/ci/run", "POST", { mode: "notion" });
      showToast(`Notion PR 巡检完成，共检测 ${res.checked_count} 条待审脚本`, "success");
      await refreshWorkspace();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "巡检 Notion「PR待审」";
    }
  });

  document.getElementById("pollAllJobsNowBtn")?.addEventListener("click", async () => {
    if (!state.cloudMode) return showToast("预览模式下无远端队列任务", "info");
    try {
      const res = await apiCall("/jobs/poll", "POST", {});
      showToast(`已轮询推进 ${res.checked} 个云端异步任务`, "success");
      await refreshWorkspace();
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  document.getElementById("addPromptPresetBtn")?.addEventListener("click", async () => {
    const form = await openStudioForm({
      title: "新增望舒高频 Prompt 预设词",
      description: "保存后全团队云端共享，可在平面工坊、微调抽屉、视频工坊与节点画布一键插入。",
      submitText: "保存预设词",
      fields: [
        {
          name: "category",
          label: "预设分类",
          type: "select",
          value: "光影场景",
          required: true,
          options: [
            { value: "光影场景", label: "光影场景" },
            { value: "镜头构图", label: "镜头构图" },
            { value: "锁脸护栏", label: "锁脸护栏" },
            { value: "SKU规格", label: "SKU规格" },
            { value: "唇妆质感", label: "唇妆质感" },
            { value: "电影运镜", label: "电影运镜" },
          ],
        },
        {
          name: "title",
          label: "预设标题",
          type: "text",
          placeholder: "例如：暗胡桃木推门侧逆光",
          required: true,
        },
        {
          name: "scope",
          label: "适用范围",
          type: "select",
          value: "global",
          required: true,
          options: [
            { value: "global", label: "全局通用 (global)" },
            { value: "image", label: "平面工坊 (image)" },
            { value: "video", label: "视频工坊 (video)" },
          ],
        },
        {
          name: "prompt_text",
          label: "英文或中文高定提示词内容",
          type: "textarea",
          rows: 4,
          placeholder: "输入摄影级光影、构图、运镜或锁脸提示词...",
          required: true,
        },
      ],
    });
    if (!form) return;
    const { title, category, scope, prompt_text } = form;

    try {
      if (state.cloudMode) {
        await apiCall("/presets", "POST", { title, category, scope, prompt_text });
        await refreshWorkspace();
      } else {
        state.presets.unshift({ id: `preset_${Date.now()}`, title, category, scope, prompt_text });
        saveLocalDemoStore();
        renderEnginesAndCi();
      }
      showToast("已保存新望舒 Prompt 预设词", "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  document.querySelectorAll("[data-del-preset]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.delPreset;
      const target = (state.presets || []).find((p) => String(p.id) === String(id));
      const confirmed = await openStudioConfirm({
        title: "确认删除 Prompt 预设词",
        message: `确定删除预设词「${target?.title || id}」吗？删除后将无法在提示词下拉中一键插入。`,
        confirmText: "确认删除",
        tone: "crimson",
      });
      if (!confirmed) return;
      try {
        if (state.cloudMode) {
          await apiCall(`/presets?id=${encodeURIComponent(id)}`, "DELETE");
          await refreshWorkspace();
        } else {
          state.presets = state.presets.filter((p) => p.id !== id);
          saveLocalDemoStore();
          renderEnginesAndCi();
        }
        showToast("已删除预设词", "info");
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });
}

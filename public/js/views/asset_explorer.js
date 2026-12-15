/**
 * 望舒 WangShu Creative OS v3.0 — 工作区 4：全域资产总览 (Notion 6 大库 × Cloudflare R2 统一透视大盘)
 * 直接解决需求 1：一个平台直观呈现、检索、播放与双向归档 Notion 和 R2 的全部内容！
 */

import {
  state,
  escHtml,
  formatBytes,
  apiCall,
  showToast,
  loadAssetsOverview,
  refreshWorkspace,
} from "../state.js";

function linkStatusBadge(st) {
  if (st === "linked") return `<span class="ws-badge ws-badge-ok">✓ 已关联 SKU/企划</span>`;
  if (st === "cataloged") return `<span class="ws-badge ws-badge-gold">● 注册表/Notion 资产</span>`;
  return `<span class="ws-badge ws-badge-warn">⚠ R2 未归档孤儿资产</span>`;
}

export function renderAssetExplorer() {
  const host = document.getElementById("viewAssetExplorer");
  if (!host) return;

  if (!state.assetsOverview) {
    host.innerHTML = `<div class="ws-panel text-muted">正在加载 Notion 6 大数据源与 Cloudflare R2 全桶资产索引...</div>`;
    loadAssetsOverview();
    return;
  }

  const r2 = state.assetsOverview.r2 || { stats: {}, folders: [], objects: [] };
  const notion = state.assetsOverview.notion || { skus: [], projects: [], models: [], assets: [], references: [], worklogs: [], docs: [] };
  const stats = r2.stats || {};

  host.innerHTML = `
    <div class="stack-lg">
      <!-- 1. 全域数据总览 KPI 与一键同步栏 -->
      <div class="ws-panel stack-md">
        <div class="flex-row justify-between flex-wrap">
          <div>
            <h2 style="font-size:19px;">Notion × Cloudflare R2 全域数据与媒资中台</h2>
            <p class="text-xs text-muted">单一平台完整呈现 R2 存储桶 (` + "`beauty-content-hub`" + `) 物理文件树与 Notion 6 大业务数据库，自动识别未归档孤儿文件并支持一键认领。</p>
          </div>
          <div class="flex-row flex-wrap">
            <button type="button" class="ws-btn ws-btn-surface" id="reindexR2Btn">↻ 扫描 R2 全桶对账</button>
            <button type="button" class="ws-btn ws-btn-surface" data-open-r2-upload="${escHtml(state.activeSkuId)}">+ 上传本地媒体直存 R2</button>
            <button type="button" class="ws-btn ws-btn-gold" id="syncAllNotionBtn">⇄ 一键双向同步 Notion 6 大库</button>
          </div>
        </div>

        <div class="ws-grid-kpi">
          <div class="ws-panel-subtle">
            <div class="text-xxs text-muted">R2 已索引总对象</div>
            <div style="font-size:20px;font-weight:700;margin-top:2px;">${stats.total || 0} <span class="text-xxs text-muted">(${formatBytes(stats.totalBytes)})</span></div>
          </div>
          <div class="ws-panel-subtle">
            <div class="text-xxs text-muted">✓ 已绑定 SKU / 企划</div>
            <div style="font-size:20px;font-weight:700;color:#93E6BE;margin-top:2px;">${stats.linked || 0}</div>
          </div>
          <div class="ws-panel-subtle">
            <div class="text-xxs text-muted">⚠ R2 未归档孤儿文件</div>
            <div style="font-size:20px;font-weight:700;color:#F8D38A;margin-top:2px;">${stats.orphan || 0}</div>
          </div>
          <div class="ws-panel-subtle">
            <div class="text-xxs text-muted">图片 / 视频 / 音频</div>
            <div style="font-size:16px;font-weight:700;margin-top:4px;">${stats.image || 0} 图 · ${stats.video || 0} 视 · ${stats.audio || 0} 音</div>
          </div>
          <div class="ws-panel-subtle">
            <div class="text-xxs text-muted">Notion 镜像汇总</div>
            <div style="font-size:13px;font-weight:600;margin-top:5px;" class="text-gold">
              ${notion.skus.length} SKU · ${notion.projects.length} 企划 · ${notion.assets.length} 素材 · ${notion.models.length} 模特
            </div>
          </div>
        </div>

        <!-- 主视角切换：R2 存储桶浏览器 vs Notion 6 大库透视 -->
        <div class="flex-row flex-wrap" style="border-top:1px solid var(--ws-border);padding-top:12px;">
          <button type="button" class="ws-btn ${state.assetSubView === "r2" ? "ws-btn-gold" : "ws-btn-surface"}" data-asset-subview="r2">
            Cloudflare R2 存储桶全景浏览器 (${r2.objects.length})
          </button>
          <button type="button" class="ws-btn ${state.assetSubView === "notion" ? "ws-btn-gold" : "ws-btn-surface"}" data-asset-subview="notion">
            Notion 内容中台 6 大数据库全景透视
          </button>
        </div>
      </div>

      <!-- 2A. R2 存储桶全景目录树与媒体瀑布流 -->
      ${state.assetSubView === "r2" ? renderR2BrowserSection(r2) : renderNotionDatabasesSection(notion)}
    </div>
  `;

  bindAssetExplorerEvents();
}

function renderR2BrowserSection(r2) {
  const f = state.r2Filters;
  return `
    <div class="explorer-layout">
      <!-- 左侧 R2 目录前缀树 -->
      <aside class="ws-panel stack-sm">
        <div class="text-xs text-gold" style="font-weight:600;margin-bottom:4px;">R2 物理目录树</div>
        <button type="button" class="folder-item ${!f.prefix ? "active" : ""}" data-r2-prefix="">
          <span>全部目录 (Root)</span>
          <span class="text-xxs">${r2.stats?.total || 0}</span>
        </button>
        ${(r2.folders || [])
          .map(
            (fd) => `
            <button type="button" class="folder-item ${f.prefix === fd.folder ? "active" : ""}" data-r2-prefix="${escHtml(fd.folder)}">
              <span class="mono" style="overflow:hidden;text-overflow:ellipsis;">${escHtml(fd.folder)}</span>
              <span class="text-xxs">${fd.count}</span>
            </button>`
          )
          .join("")}
      </aside>

      <!-- 右侧过滤栏与媒体卡片流 -->
      <div class="stack-md">
        <div class="ws-panel flex-row justify-between flex-wrap" style="padding:14px 16px;">
          <div class="flex-row flex-wrap">
            <select id="r2FilterMedia" class="ws-select" style="width:auto;">
              <option value="">全部媒体类型</option>
              <option value="image" ${f.mediaType === "image" ? "selected" : ""}>图片 (PNG/JPG/WebP)</option>
              <option value="video" ${f.mediaType === "video" ? "selected" : ""}>视频 (MP4/MOV)</option>
              <option value="audio" ${f.mediaType === "audio" ? "selected" : ""}>音频 (MP3/WAV)</option>
            </select>
            <select id="r2FilterStatus" class="ws-select" style="width:auto;">
              <option value="">全部对账状态</option>
              <option value="linked" ${f.linkStatus === "linked" ? "selected" : ""}>✓ 已关联 SKU / 企划</option>
              <option value="cataloged" ${f.linkStatus === "cataloged" ? "selected" : ""}>● 注册表 / Notion 资产</option>
              <option value="orphan" ${f.linkStatus === "orphan" ? "selected" : ""}>⚠ R2 未归档孤儿资产</option>
            </select>
          </div>
          <div class="flex-row" style="flex:1;max-width:340px;">
            <input id="r2SearchInput" type="text" class="ws-input" value="${escHtml(f.search)}" placeholder="搜索 R2 文件路径、SKU 编码或备注..." />
            <button type="button" class="ws-btn ws-btn-surface ws-btn-sm" id="r2SearchBtn">筛选</button>
          </div>
        </div>

        ${
          r2.objects.length === 0
            ? `<div class="ws-panel text-xs text-muted" style="text-align:center;padding:36px;">当前筛选条件下暂无 R2 对象。可点击上方「↻ 扫描 R2 全桶对账」刷新桶列表。</div>`
            : `<div class="ws-grid-4">
                ${r2.objects
                  .map((obj) => {
                    const isAlpha = obj.category === "brand_vi" || obj.r2_key.includes("transparent");
                    return `
                      <div class="media-card">
                        <div class="media-thumb-wrap ${obj.media_type === "video" ? "aspect-9-16" : "aspect-4-5"} ${isAlpha ? "alpha-checker contain-mode" : ""}">
                          ${
                            obj.media_type === "video"
                              ? `<video src="${escHtml(obj.r2_url)}" controls playsinline preload="metadata"></video>`
                              : obj.media_type === "audio"
                              ? `<div style="height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:16px;gap:10px;">
                                  <span class="ws-badge ws-badge-gold">🎵 音频资产</span>
                                  <audio src="${escHtml(obj.r2_url)}" controls style="width:100%;"></audio>
                                </div>`
                              : `<img src="${escHtml(obj.r2_url)}" alt="${escHtml(obj.r2_key)}" loading="lazy" />`
                          }
                          <div class="media-overlay-top">
                            ${linkStatusBadge(obj.link_status)}
                            ${obj.sku_id ? `<span class="ws-badge ws-badge-crimson">${escHtml(obj.sku_id)}</span>` : ""}
                          </div>
                        </div>
                        <div class="media-card-body">
                          <div>
                            <div class="text-xs" style="font-weight:600;word-break:break-all;">${escHtml(obj.notes || obj.r2_key.split("/").pop())}</div>
                            <div class="text-xxs mono text-muted" style="margin-top:3px;word-break:break-all;">${escHtml(obj.r2_key)}</div>
                            <div class="text-xxs text-muted" style="margin-top:3px;">${formatBytes(obj.size_bytes)}</div>
                          </div>
                          <div class="flex-row justify-between flex-wrap">
                            <button type="button" class="ws-btn ws-btn-sm ws-btn-surface"
                              data-claim-r2-key="${escHtml(obj.r2_key)}"
                              data-claim-r2-url="${escHtml(obj.r2_url)}">
                              ${obj.link_status === "orphan" ? "认领归档" : "绑定至 SKU"}
                            </button>
                            ${obj.media_type === "image" ? `<button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-use-ref-in-image="${escHtml(obj.r2_url)}">作生图参考</button>` : ""}
                            <a href="${escHtml(obj.r2_url)}" target="_blank" rel="noopener" class="text-xxs">直链 ↗</a>
                          </div>
                        </div>
                      </div>`;
                  })
                  .join("")}
              </div>`
        }
      </div>
    </div>
  `;
}

function renderNotionDatabasesSection(notion) {
  const cur = state.notionSubTab;
  const tabs = [
    ["skus", `① SKU 产品库 (${notion.skus.length})`],
    ["scripts", `② 脚本企划库 (${notion.projects.length})`],
    ["assets", `③ AI 素材库 DB4 (${notion.assets.length})`],
    ["models", `④ 签约数字模特库 DB7 (${notion.models.length})`],
    ["refs", `⑤ 参考与灵感库 (${notion.references.length})`],
    ["docs", `⑥ 工作日志 & SOP 总控文档 (${notion.docs.length + notion.worklogs.length})`],
  ];

  let bodyHtml = "";

  if (cur === "skus") {
    bodyHtml = `
      <div class="ws-grid-3">
        ${notion.skus
          .map(
            (s) => `
            <div class="ws-panel-subtle stack-sm">
              <div class="flex-row justify-between">
                <span class="ws-badge ws-badge-gold">${escHtml(s.code)}</span>
                <span class="ws-badge ws-badge-ok">${escHtml(s.status)}</span>
              </div>
              <div style="font-size:15px;font-weight:600;">${escHtml(s.name_zh)}</div>
              ${s.hero_shade ? `<div class="text-xs text-gold">主打色号：${escHtml(s.hero_shade)}</div>` : ""}
              <p class="text-xxs text-muted line-clamp-2">${escHtml(s.selling_points || s.prompt_anchor)}</p>
              <div class="flex-row justify-between">
                <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" data-switch-sku="${escHtml(s.id)}">进入该 SKU 指挥舱</button>
                ${s.notion_url ? `<a href="${escHtml(s.notion_url)}" target="_blank" rel="noopener" class="text-xxs">Notion ↗</a>` : ""}
              </div>
            </div>`
          )
          .join("")}
      </div>`;
  } else if (cur === "scripts") {
    bodyHtml = `
      <div class="stack-md">
        ${notion.projects
          .map(
            (p) => `
            <div class="ws-panel-subtle stack-sm">
              <div class="flex-row justify-between flex-wrap">
                <div class="flex-row flex-wrap">
                  <span class="ws-badge ${p.campaign_type === "image" ? "ws-badge-gold" : "ws-badge-crimson"}">
                    ${p.campaign_type === "image" ? "平面企划" : "视频脚本"}
                  </span>
                  <span class="ws-badge">${escHtml(p.sku_id || "WS-LIP-001")}</span>
                  <span class="ws-badge">${escHtml(p.code)}</span>
                  <span class="ws-badge">${escHtml(p.model_id)}</span>
                  <strong>${escHtml(p.title)}</strong>
                </div>
                <div class="flex-row">
                  <span class="ws-badge ws-badge-ok">${escHtml(p.status)}</span>
                  <button type="button" class="ws-btn ws-btn-sm ws-btn-surface" data-jump-campaign="${escHtml(p.id)}" data-jump-type="${escHtml(p.campaign_type || "video")}">打开制作台 →</button>
                </div>
              </div>
              ${
                p.script_body
                  ? `<details class="text-xs text-muted">
                      <summary style="cursor:pointer;color:var(--ws-gold);">查看同步的脚本正文与分镜详情</summary>
                      <pre style="white-space:pre-wrap;font-family:inherit;margin:8px 0 0;color:var(--ws-ivory-muted);">${escHtml(p.script_body)}</pre>
                    </details>`
                  : `<div class="text-xxs text-muted">点击顶部「⇄ 一键双向同步 Notion 6 大库」即可拉取完整脚本正文分镜块。</div>`
              }
            </div>`
          )
          .join("")}
      </div>`;
  } else if (cur === "assets") {
    bodyHtml =
      notion.assets.length === 0
        ? `<div class="text-xs text-muted" style="padding:24px;text-align:center;">本地尚无 Notion AI 素材库 (DB 4) 历史镜像记录。在工作台锁定/生成任意成片将自动写入此表，配置 NOTION_TOKEN 后点击上方「一键双向同步」即可拉取历史全量素材。</div>`
        : `<div class="ws-grid-4">
            ${notion.assets
              .map(
                (na) => `
                <div class="media-card">
                  <div class="media-thumb-wrap aspect-4-5">
                    ${
                      na.r2_url && na.r2_url.endsWith(".mp4")
                        ? `<video src="${escHtml(na.r2_url)}" controls playsinline preload="metadata"></video>`
                        : na.r2_url
                        ? `<img src="${escHtml(na.r2_url)}" alt="${escHtml(na.title)}" loading="lazy" />`
                        : `<div style="height:100%;display:flex;align-items:center;justify-content:center;" class="text-xs text-muted">无外部媒体预览</div>`
                    }
                    <div class="media-overlay-top">
                      <span class="ws-badge ws-badge-gold">${escHtml(na.asset_type)}</span>
                      <span class="ws-badge ${na.review_status === "已入选" ? "ws-badge-ok" : "ws-badge"}">${escHtml(na.review_status)}</span>
                    </div>
                  </div>
                  <div class="media-card-body">
                    <div>
                      <div class="text-xs" style="font-weight:600;">${escHtml(na.title)}</div>
                      <div class="text-xxs text-muted" style="margin-top:3px;">模型：${escHtml(na.model_name || "-")}</div>
                    </div>
                    <div class="flex-row justify-between">
                      ${na.notion_url ? `<a href="${escHtml(na.notion_url)}" target="_blank" rel="noopener" class="text-xxs">Notion 原页 ↗</a>` : `<span></span>`}
                      ${na.r2_url ? `<a href="${escHtml(na.r2_url)}" target="_blank" rel="noopener" class="text-xxs">R2 原片 ↗</a>` : ""}
                    </div>
                  </div>
                </div>`
              )
              .join("")}
          </div>`;
  } else if (cur === "models") {
    bodyHtml = `
      <div class="stack-md">
        <div class="ws-panel-subtle flex-row justify-between flex-wrap">
          <span class="text-xs">在役签约数字模特白名单：<strong class="text-gold">EU-03 (Mila) · EU-01 (Alina) · AS-03 (Yue 月)</strong></span>
          <span class="ws-badge ws-badge-err">已自动拦截禁用淘汰模特：EU-02 / AS-01 / AS-02</span>
        </div>
        ${notion.models
          .map((m) => {
            let angles = {};
            try { angles = JSON.parse(m.angles_json || "{}"); } catch {}
            const entries = Object.entries(angles);
            return `
              <div class="ws-panel-subtle stack-md">
                <div class="flex-row justify-between flex-wrap">
                  <div>
                    <span class="ws-badge ws-badge-gold">${escHtml(m.code)}</span>
                    <strong style="margin-left:8px;font-size:15px;">${escHtml(m.title)}</strong>
                  </div>
                  ${m.code === "EU-03" ? `<span class="ws-badge ws-badge-crimson">硬性锁脸：Smooth rounded chin with NO chin cleft</span>` : ""}
                </div>
                <div class="ws-grid-5">
                  ${(entries.length ? entries : [["primary", m.primary_r2_url]])
                    .map(([ak, val]) => {
                      const u = typeof val === "string" ? val : val?.r2_url;
                      return `
                        <div class="media-card">
                          <div class="media-thumb-wrap aspect-4-5">
                            <img src="${escHtml(u)}" alt="${escHtml(m.code)} ${escHtml(ak)}" loading="lazy" />
                          </div>
                          <div class="media-card-body" style="padding:8px;">
                            <div class="text-xxs mono text-gold">${escHtml(ak)}</div>
                            <button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-use-ref-in-image="${escHtml(u)}">送入平面生图</button>
                          </div>
                        </div>`;
                    })
                    .join("")}
                </div>
              </div>`;
          })
          .join("")}
      </div>`;
  } else if (cur === "refs") {
    bodyHtml =
      notion.references.length === 0
        ? `<div class="text-xs text-muted" style="padding:24px;text-align:center;">同步 Notion 后将在此展示参考与灵感库（竞品拆解、光影 Moodboard、镜头构图参考）。</div>`
        : `<div class="ws-grid-4">
            ${notion.references
              .map(
                (rf) => `
                <div class="media-card">
                  ${rf.media_url ? `<div class="media-thumb-wrap aspect-4-5"><img src="${escHtml(rf.media_url)}" alt="${escHtml(rf.title)}" loading="lazy" /></div>` : ""}
                  <div class="media-card-body">
                    <div>
                      <span class="ws-badge ws-badge-gold">${escHtml(rf.category)}</span>
                      <div class="text-xs" style="font-weight:600;margin-top:6px;">${escHtml(rf.title)}</div>
                      <p class="text-xxs text-muted line-clamp-2" style="margin-top:4px;">${escHtml(rf.notes)}</p>
                    </div>
                    <div class="flex-row justify-between">
                      ${rf.media_url ? `<button type="button" class="ws-btn ws-btn-sm ws-btn-ghost" data-use-ref-in-image="${escHtml(rf.media_url)}">作光影参考</button>` : `<span></span>`}
                      ${rf.notion_url ? `<a href="${escHtml(rf.notion_url)}" target="_blank" rel="noopener" class="text-xxs">Notion ↗</a>` : ""}
                    </div>
                  </div>
                </div>`
              )
              .join("")}
          </div>`;
  } else {
    bodyHtml = `
      <div class="stack-md">
        <div class="ws-grid-3">
          ${notion.docs
            .map(
              (d) => `
              <div class="ws-panel-subtle stack-sm">
                <div class="flex-row justify-between">
                  <span class="ws-badge ws-badge-gold">${escHtml(d.doc_key)}</span>
                  ${d.notion_url ? `<a href="${escHtml(d.notion_url)}" target="_blank" rel="noopener" class="text-xxs">在 Notion 打开 ↗</a>` : ""}
                </div>
                <h4 style="font-size:14.5px;">${escHtml(d.title)}</h4>
                <p class="text-xs text-muted" style="white-space:pre-wrap;max-height:220px;overflow-y:auto;">${escHtml(d.content_text)}</p>
              </div>`
            )
            .join("")}
        </div>
        ${
          notion.worklogs.length > 0
            ? `<div class="ws-panel-subtle stack-sm">
                <div class="text-xs text-gold" style="font-weight:600;">Notion 工作日志记录 (${notion.worklogs.length})</div>
                ${notion.worklogs
                  .map(
                    (w) => `
                    <div class="flex-row justify-between text-xs" style="padding:6px 0;border-bottom:1px solid var(--ws-border);">
                      <span>[${escHtml(w.category)}] ${escHtml(w.title)} ${w.summary ? `— ${escHtml(w.summary)}` : ""}</span>
                      <span class="text-xxs text-muted">${escHtml((w.created_at || "").slice(0, 16).replace("T", " "))}</span>
                    </div>`
                  )
                  .join("")}
              </div>`
            : ""
        }
      </div>`;
  }

  return `
    <div class="ws-panel stack-md">
      <div class="flex-row flex-wrap">
        ${tabs
          .map(
            ([k, lbl]) => `
            <button type="button" class="ws-btn ws-btn-sm ${cur === k ? "ws-btn-gold" : "ws-btn-surface"}" data-notion-subtab="${k}">
              ${lbl}
            </button>`
          )
          .join("")}
      </div>
      ${bodyHtml}
    </div>
  `;
}

function bindAssetExplorerEvents() {
  document.querySelectorAll("[data-asset-subview]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.assetSubView = btn.dataset.assetSubview;
      renderAssetExplorer();
    });
  });

  document.querySelectorAll("[data-notion-subtab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.notionSubTab = btn.dataset.notionSubtab;
      renderAssetExplorer();
    });
  });

  document.querySelectorAll("[data-r2-prefix]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.r2Filters.prefix = btn.dataset.r2Prefix;
      loadAssetsOverview();
    });
  });

  document.getElementById("r2FilterMedia")?.addEventListener("change", (e) => {
    state.r2Filters.mediaType = e.target.value;
    loadAssetsOverview();
  });

  document.getElementById("r2FilterStatus")?.addEventListener("change", (e) => {
    state.r2Filters.linkStatus = e.target.value;
    loadAssetsOverview();
  });

  document.getElementById("r2SearchBtn")?.addEventListener("click", () => {
    state.r2Filters.search = document.getElementById("r2SearchInput")?.value || "";
    loadAssetsOverview();
  });

  document.getElementById("reindexR2Btn")?.addEventListener("click", async () => {
    if (!state.cloudMode) return showToast("请在云端模式下扫描 R2 存储桶", "error");
    const btn = document.getElementById("reindexR2Btn");
    btn.disabled = true;
    btn.textContent = "正在遍历 R2 全桶...";
    try {
      const res = await apiCall("/r2/reindex", "POST", {});
      showToast(`R2 对账完成：扫描桶对象 ${res.scanReport.bucketScanned} 个，业务引用 ${res.scanReport.dbIndexed} 个`, "success");
      await loadAssetsOverview();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "↻ 扫描 R2 全桶对账";
    }
  });

  document.getElementById("syncAllNotionBtn")?.addEventListener("click", async () => {
    if (!state.cloudMode) return showToast("请在云端模式下执行 Notion 全量同步", "error");
    const btn = document.getElementById("syncAllNotionBtn");
    btn.disabled = true;
    btn.textContent = "正在同步 Notion 6 大库...";
    try {
      const res = await apiCall("/notion/sync", "POST", {});
      const r = res.report || {};
      showToast(
        `同步成功：SKU ${r.skus || 0} · 脚本 ${r.scripts || 0} · 素材 ${r.assets || 0} · 模特 ${r.models || 0} · 参考 ${r.refs || 0} · 文档 ${r.docs || 0}`,
        "success"
      );
      await refreshWorkspace();
      await loadAssetsOverview();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "⇄ 一键双向同步 Notion 6 大库";
    }
  });

  document.querySelectorAll("[data-claim-r2-key]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!state.cloudMode) return showToast("云端模式下可认领归档 R2 资产", "error");
      const r2Key = btn.dataset.claimR2Key;
      const r2Url = btn.dataset.claimR2Url;
      const targetSku = window.prompt("将该 R2 资产归属绑定到哪个 SKU 编码？", state.activeSkuId === "ALL" ? "WS-LIP-001" : state.activeSkuId);
      if (!targetSku) return;
      const title = window.prompt("输入资产备注/名称（将同步更新 R2 索引与 Notion 素材库 DB 4）：", r2Key.split("/").pop());
      if (title === null) return;
      const bindRole = window.confirm("是否同时将其加入该 SKU 的「官方参考锚点图库」（可用于多图融合生图）？") ? "packshot" : "";

      try {
        await apiCall("/r2/claim", "POST", {
          r2_key: r2Key,
          r2_url: r2Url,
          sku_id: targetSku.trim().toUpperCase(),
          title,
          bind_as_sku_asset: bindRole,
          sync_notion: true,
        });
        showToast(`已成功认领并归属至 ${targetSku.toUpperCase()}`, "success");
        await refreshWorkspace();
        await loadAssetsOverview();
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });
}

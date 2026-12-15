/**
 * 望舒 WangShu Creative OS v3.0 — Notion 6 大数据源双向同步中心（API 2025-09-03）
 * 完整覆盖 config/notion_ids.json：
 *  1. SKU 产品库 (NOTION_SKU_DS_ID) — 双向同步
 *  2. 脚本企划库 (NOTION_SCRIPT_DS_ID) — 双向同步（含完整分页与脚本正文块解析）
 *  3. AI 素材库 DB 4 (NOTION_ASSET_DS_ID) — 双向读写（锁定更新采用 PATCH，杜绝重复建页）
 *  4. 签约数字模特库 DB 7 (NOTION_MODEL_DS_ID) — 5 视角完整同步 + 淘汰模特过滤
 *  5. 参考与灵感库 (NOTION_REF_DS_ID) — 全量拉取展示
 *  6. 工作日志库 & 3 大顶层总控文档 (NOTION_WORKLOG_DS_ID / page_00..02) — 全量拉取展示
 */

import { ELIMINATED_MODELS } from "./guardrails.js";

const DEFAULT_IDS = {
  skuDsId: "4365ccb8-2511-81bf-a46f-000b4dba0c08",
  scriptDsId: "4365ccb8-2511-812c-a321-000bd3e84496",
  assetDsId: "4365ccb8-2511-8181-a83b-000b4e6769ba",
  refDsId: "4365ccb8-2511-81b2-b784-000bccf52321",
  modelDsId: "4365ccb8-2511-81f7-9de0-000be52d1d00",
  worklogDsId: "4365ccb8-2511-81ea-a90c-000b451d0465",
  masterPageId: "4365ccb825118107a2b1f93665cb3a19",
  rolesPageId: "4365ccb82511814cb15ddd952e50105d",
  sopPageId: "4365ccb8251181ae8930c48c00ecabc4",
};

export function getNotionIds(env) {
  return {
    skuDsId: env.NOTION_SKU_DS_ID || DEFAULT_IDS.skuDsId,
    scriptDsId: env.NOTION_SCRIPT_DS_ID || DEFAULT_IDS.scriptDsId,
    assetDsId: env.NOTION_ASSET_DS_ID || DEFAULT_IDS.assetDsId,
    refDsId: env.NOTION_REF_DS_ID || DEFAULT_IDS.refDsId,
    modelDsId: env.NOTION_MODEL_DS_ID || DEFAULT_IDS.modelDsId,
    worklogDsId: env.NOTION_WORKLOG_DS_ID || DEFAULT_IDS.worklogDsId,
    masterPageId: env.NOTION_MASTER_PAGE_ID || DEFAULT_IDS.masterPageId,
    rolesPageId: env.NOTION_ROLES_PAGE_ID || DEFAULT_IDS.rolesPageId,
    sopPageId: env.NOTION_SOP_PAGE_ID || DEFAULT_IDS.sopPageId,
  };
}

export async function notionFetch(env, path, method = "GET", bodyObj = null) {
  const resp = await fetch(`https://api.notion.com/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${env.NOTION_TOKEN}`,
      "Notion-Version": "2025-09-03",
      "Content-Type": "application/json",
    },
    body: bodyObj ? JSON.stringify(bodyObj) : undefined,
  });
  if (!resp.ok) {
    const txt = await resp.text();
    throw new Error(`Notion API ${method} ${path} 失败 (${resp.status}): ${txt.slice(0, 260)}`);
  }
  return resp.json();
}

export async function notionQueryAll(env, dataSourceId, filterObj = {}) {
  const results = [];
  let cursor = undefined;
  for (let i = 0; i < 10; i++) {
    const payload = { page_size: 100, ...filterObj };
    if (cursor) payload.start_cursor = cursor;
    const res = await notionFetch(env, `/data_sources/${dataSourceId}/query`, "POST", payload);
    results.push(...(res.results || []));
    if (!res.has_more || !res.next_cursor) break;
    cursor = res.next_cursor;
  }
  return results;
}

function readTitleFromProps(props = {}) {
  for (const v of Object.values(props)) {
    if (v?.type === "title") {
      return (v.title || []).map((x) => x.plain_text || "").join("").trim();
    }
  }
  return "";
}

function readPropText(prop) {
  if (!prop) return "";
  if (prop.type === "title") return (prop.title || []).map((x) => x.plain_text || "").join("").trim();
  if (prop.type === "rich_text") return (prop.rich_text || []).map((x) => x.plain_text || "").join("").trim();
  if (prop.type === "select") return prop.select?.name || "";
  if (prop.type === "status") return prop.status?.name || "";
  if (prop.type === "url") return prop.url || "";
  if (prop.type === "multi_select") return (prop.multi_select || []).map((x) => x.name).join(", ");
  return "";
}

function findFirstPropByNames(props, candidateNames = [], fallbackType = "") {
  for (const name of candidateNames) {
    if (props[name]) return readPropText(props[name]);
  }
  if (fallbackType) {
    for (const v of Object.values(props)) {
      if (v?.type === fallbackType) {
        const val = readPropText(v);
        if (val) return val;
      }
    }
  }
  return "";
}

export async function extractNotionPageTextAndImages(env, pageId, stopAtChecklist = false) {
  const blocksRes = await notionFetch(env, `/blocks/${pageId}/children?page_size=100`);
  const blocks = blocksRes.results || [];
  const chunks = [];
  const imageUrls = [];

  for (const b of blocks) {
    const btype = b.type || "";
    if (btype === "image") {
      const u = b.image?.external?.url || b.image?.file?.url || "";
      if (u) imageUrls.push(u);
      continue;
    }
    if (stopAtChecklist && btype === "to_do") continue;
    if (btype === "table") {
      try {
        const rowsRes = await notionFetch(env, `/blocks/${b.id}/children?page_size=100`);
        for (const r of rowsRes.results || []) {
          const rowTxt = (r.table_row?.cells || [])
            .map((cell) => cell.map((t) => t.plain_text || "").join("").trim())
            .filter(Boolean)
            .join(" | ");
          if (rowTxt) chunks.push(rowTxt);
        }
      } catch {}
    } else {
      const rt = b[btype]?.rich_text || [];
      const txt = rt.map((t) => t.plain_text || "").join("").trim();
      if (stopAtChecklist && txt.includes("自检清单")) break;
      if (txt) chunks.push(txt);
    }
  }
  return { text: chunks.join("\n"), imageUrls };
}

/**
 * 双向同步单个 AI 素材至 Notion DB 4 + 本地 notion_assets 镜像表
 * 如果传入了 existingPageId，则 PATCH 原页面（如待筛选 -> 已入选），不再重复新建页面
 */
export async function upsertAssetToNotion(env, {
  existingPageId = "",
  title,
  r2Url,
  assetType = "视频首帧",
  statusName = "待筛选",
  modelName = "",
  prompt = "",
  skuId = "",
  projectId = "",
}) {
  const now = new Date().toISOString();
  const ids = getNotionIds(env);
  let pageId = existingPageId || "";
  let notionUrl = "";

  if (env.NOTION_TOKEN && ids.assetDsId && r2Url) {
    const properties = {
      "素材名称": { title: [{ text: { content: String(title || "未命名素材").slice(0, 200) } }] },
      "资产类型": { select: { name: assetType || "视频首帧" } },
      "审核状态": { select: { name: statusName || "待筛选" } },
      "R2源文件URL": { url: r2Url },
      "生成模型": { rich_text: [{ text: { content: String(modelName || "WangShu Creative OS").slice(0, 200) } }] },
      "提示词快照": { rich_text: [{ text: { content: String(prompt || "").slice(0, 1850) } }] },
    };

    try {
      if (pageId && !pageId.startsWith("local_")) {
        const page = await notionFetch(env, `/pages/${pageId}`, "PATCH", { properties });
        pageId = page.id || pageId;
        notionUrl = page.url || "";
      } else {
        const page = await notionFetch(env, "/pages", "POST", {
          parent: { data_source_id: ids.assetDsId },
          cover: assetType === "视频首帧" ? { type: "external", external: { url: r2Url } } : undefined,
          properties,
        });
        pageId = page.id || "";
        notionUrl = page.url || "";
      }
    } catch {
      // 若远端 Notion 字段或网络临时异常，依旧在 D1 notion_assets 落库，保证前端统一大盘立即可见
    }
  }

  const mirrorId = pageId || `local_na_${crypto.randomUUID().slice(0, 10)}`;
  if (env.DB) {
    await env.DB.prepare(
      `INSERT OR REPLACE INTO notion_assets (id, title, asset_type, review_status, r2_url, model_name, prompt, sku_id, project_id, notion_url, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        mirrorId,
        title || "未命名素材",
        assetType,
        statusName,
        r2Url || "",
        modelName || "",
        prompt || "",
        skuId || "",
        projectId || "",
        notionUrl,
        now
      )
      .run()
      .catch(() => {});
  }
  return pageId || mirrorId;
}

/**
 * 反向将工作台创建/编辑的 SKU 同步至 Notion SKU 库
 */
export async function pushSkuToNotion(env, skuRow) {
  if (!env.NOTION_TOKEN) return { synced: false, reason: "未配置 NOTION_TOKEN" };
  const ids = getNotionIds(env);
  if (!ids.skuDsId) return { synced: false, reason: "未配置 NOTION_SKU_DS_ID" };

  try {
    // 动态探测目标数据源的 title 属性名，兼容不同列名（如「SKU编码」「产品名称」「Name」）
    let titlePropName = "名称";
    try {
      const sample = await notionFetch(env, `/data_sources/${ids.skuDsId}/query`, "POST", { page_size: 1 });
      const firstProps = sample?.results?.[0]?.properties || {};
      for (const [k, v] of Object.entries(firstProps)) {
        if (v?.type === "title") {
          titlePropName = k;
          break;
        }
      }
    } catch {}

    const fullTitle = `${skuRow.code} · ${skuRow.name_zh}${skuRow.hero_shade ? ` (${skuRow.hero_shade})` : ""}`;
    const bodyBlocks = [
      {
        object: "block",
        type: "callout",
        callout: {
          rich_text: [{ type: "text", text: { content: `物理与视觉 Prompt 锚点：${skuRow.prompt_anchor || "待补充"}` } }],
        },
      },
      {
        object: "block",
        type: "paragraph",
        paragraph: {
          rich_text: [{ type: "text", text: { content: `核心卖点与合规说明：${skuRow.selling_points || ""}` } }],
        },
      },
    ];

    if (skuRow.notion_page_id) {
      const page = await notionFetch(env, `/pages/${skuRow.notion_page_id}`, "PATCH", {
        cover: skuRow.cover_r2_url ? { type: "external", external: { url: skuRow.cover_r2_url } } : undefined,
        properties: {
          [titlePropName]: { title: [{ text: { content: fullTitle } }] },
        },
      });
      return { synced: true, pageId: page.id, notionUrl: page.url || "" };
    } else {
      const page = await notionFetch(env, "/pages", "POST", {
        parent: { data_source_id: ids.skuDsId },
        cover: skuRow.cover_r2_url ? { type: "external", external: { url: skuRow.cover_r2_url } } : undefined,
        properties: {
          [titlePropName]: { title: [{ text: { content: fullTitle } }] },
        },
        children: bodyBlocks,
      });
      if (page.id && env.DB) {
        await env.DB.prepare("UPDATE skus SET notion_page_id=?, notion_url=? WHERE id=?")
          .bind(page.id, page.url || "", skuRow.id)
          .run();
      }
      return { synced: true, pageId: page.id, notionUrl: page.url || "" };
    }
  } catch (err) {
    return { synced: false, reason: err.message };
  }
}

/**
 * 反向将工作台新建的平面/视频广告企划推送至 Notion 脚本企划库
 */
export async function pushCampaignToNotion(env, projectRow, shots = []) {
  if (!env.NOTION_TOKEN) return { synced: false, reason: "未配置 NOTION_TOKEN" };
  const ids = getNotionIds(env);
  if (!ids.scriptDsId) return { synced: false, reason: "未配置 NOTION_SCRIPT_DS_ID" };

  try {
    let titlePropName = "脚本标题";
    let hasStatusProp = false;
    try {
      const sample = await notionFetch(env, `/data_sources/${ids.scriptDsId}/query`, "POST", { page_size: 1 });
      const firstProps = sample?.results?.[0]?.properties || {};
      for (const [k, v] of Object.entries(firstProps)) {
        if (v?.type === "title") titlePropName = k;
        if (k === "制作状态") hasStatusProp = true;
      }
    } catch {}

    const titleText = `[${projectRow.sku_id}] ${projectRow.code} · ${projectRow.title} (${projectRow.model_id})`;
    const properties = {
      [titlePropName]: { title: [{ text: { content: titleText } }] },
    };
    if (hasStatusProp && projectRow.status) {
      properties["制作状态"] = { select: { name: projectRow.status } };
    }

    if (projectRow.notion_page_id) {
      const page = await notionFetch(env, `/pages/${projectRow.notion_page_id}`, "PATCH", { properties });
      return { synced: true, pageId: page.id, notionUrl: page.url || "" };
    }

    const children = [
      {
        object: "block",
        type: "heading_3",
        heading_3: {
          rich_text: [{ type: "text", text: { content: `🎬 ${projectRow.campaign_type === "image" ? "平面广告企划" : "商业视频脚本"} · SKU: ${projectRow.sku_id} · 模特: ${projectRow.model_id}` } }],
        },
      },
    ];
    if (projectRow.script_body) {
      children.push({
        object: "block",
        type: "paragraph",
        paragraph: { rich_text: [{ type: "text", text: { content: projectRow.script_body.slice(0, 1800) } }] },
      });
    }
    for (const s of shots.slice(0, 12)) {
      children.push({
        object: "block",
        type: "bulleted_list_item",
        bulleted_list_item: {
          rich_text: [
            {
              type: "text",
              text: {
                content: `${s.code} [${s.lip_state || "默认"}] ${s.title}${s.ru_subtitle ? ` | RU: ${s.ru_subtitle}` : ""}`,
              },
            },
          ],
        },
      });
    }

    const page = await notionFetch(env, "/pages", "POST", {
      parent: { data_source_id: ids.scriptDsId },
      properties,
      children,
    });
    if (page.id && env.DB) {
      await env.DB.prepare("UPDATE projects SET notion_page_id=? WHERE id=?").bind(page.id, projectRow.id).run();
    }
    return { synced: true, pageId: page.id, notionUrl: page.url || "" };
  } catch (err) {
    return { synced: false, reason: err.message };
  }
}

/**
 * 全量拉取 Notion 6 大数据库 + 3 篇总控 SOP 文档写入 D1
 */
export async function syncAllFromNotion(env, scopes = ["models", "skus", "scripts", "assets", "refs", "worklogs", "docs"]) {
  const ids = getNotionIds(env);
  const now = new Date().toISOString();
  const report = {
    models: 0,
    skus: 0,
    scripts: 0,
    assets: 0,
    refs: 0,
    worklogs: 0,
    docs: 0,
    errors: [],
  };
  const modelMap = {};

  // 1. 签约数字模特库 (DB 7)
  if (scopes.includes("models")) {
    try {
      const pages = await notionQueryAll(env, ids.modelDsId);
      for (const page of pages) {
        const props = page.properties || {};
        const title = readTitleFromProps(props);
        const codeMatch = title.match(/\b([A-Z]{2}-\d{2})\b/);
        if (!codeMatch) continue;
        const mCode = codeMatch[1];
        if (ELIMINATED_MODELS.includes(mCode)) continue;

        const urls = [];
        if (page.cover?.external?.url) urls.push(page.cover.external.url);
        for (const v of Object.values(props)) {
          if (v?.type === "url" && v.url) urls.push(v.url);
        }
        const detail = await extractNotionPageTextAndImages(env, page.id, false).catch(() => ({ imageUrls: [] }));
        urls.push(...detail.imageUrls);

        const angles = {};
        const angleKeys = ["00_master", "01_front", "02_3quarter_left", "03_3quarter_right", "04_halfbody_hand"];
        for (const u of urls) {
          for (const aKey of angleKeys) {
            if (u.includes(aKey)) angles[aKey] = u;
          }
        }
        const fallbackUrl = angles["02_3quarter_left"] || angles["01_front"] || angles["00_master"] || urls[0] || "";
        for (const aKey of angleKeys) {
          if (!angles[aKey] && fallbackUrl) angles[aKey] = fallbackUrl;
        }

        await env.DB.prepare(
          `INSERT OR REPLACE INTO signed_models (code, title, notion_page_id, angles_json, primary_r2_url, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
          .bind(mCode, title, page.id, JSON.stringify(angles), fallbackUrl, now)
          .run();
        modelMap[mCode] = { code: mCode, title, primary_r2_url: fallbackUrl };
        report.models++;
      }
    } catch (e) {
      report.errors.push(`签约模特库: ${e.message}`);
    }
  }

  // 2. SKU 产品库
  if (scopes.includes("skus")) {
    try {
      const pages = await notionQueryAll(env, ids.skuDsId);
      for (const page of pages) {
        const props = page.properties || {};
        const title = readTitleFromProps(props);
        if (!title) continue;
        const codeMatch = title.match(/\b(WS-[A-Z]+-\d{3})\b/i);
        const skuCode = codeMatch ? codeMatch[1].toUpperCase() : `SKU_${page.id.replace(/-/g, "").slice(0, 6).toUpperCase()}`;
        const existing = await env.DB.prepare("SELECT * FROM skus WHERE id=?").bind(skuCode).first();
        const detail = await extractNotionPageTextAndImages(env, page.id, false).catch(() => ({ text: "", imageUrls: [] }));
        const coverUrl =
          page.cover?.external?.url ||
          findFirstPropByNames(props, ["主图URL", "R2主图", "白底图URL"], "url") ||
          detail.imageUrls[0] ||
          existing?.cover_r2_url ||
          "";

        await env.DB.prepare(
          `INSERT INTO skus (id, code, name_zh, name_ru, category, hero_shade, shades_json, specs_json, prompt_anchor, selling_points, cover_r2_url, notion_page_id, notion_url, status, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name_zh = CASE WHEN skus.name_zh = '' THEN excluded.name_zh ELSE skus.name_zh END,
             cover_r2_url = CASE WHEN skus.cover_r2_url = '' THEN excluded.cover_r2_url ELSE skus.cover_r2_url END,
             selling_points = CASE WHEN skus.selling_points = '' THEN excluded.selling_points ELSE skus.selling_points END,
             notion_page_id = excluded.notion_page_id,
             notion_url = excluded.notion_url,
             updated_at = excluded.updated_at`
        )
          .bind(
            skuCode,
            skuCode,
            existing?.name_zh || title,
            existing?.name_ru || findFirstPropByNames(props, ["俄语名称", "RU Name"]),
            existing?.category || findFirstPropByNames(props, ["品类", "分类"]) || "彩妆单品",
            existing?.hero_shade || findFirstPropByNames(props, ["主打色号", "色号"]),
            existing?.shades_json || "[]",
            existing?.specs_json || "{}",
            existing?.prompt_anchor || detail.text.slice(0, 500),
            existing?.selling_points || detail.text.slice(0, 800),
            coverUrl,
            page.id,
            page.url || "",
            findFirstPropByNames(props, ["状态", "销售状态"]) || existing?.status || "在售主力",
            now
          )
          .run();
        report.skus++;
      }
    } catch (e) {
      report.errors.push(`SKU库: ${e.message}`);
    }
  }

  // 3. 脚本与企划库（含完整正文提取与 SKU 识别）
  if (scopes.includes("scripts")) {
    try {
      const pages = await notionQueryAll(env, ids.scriptDsId);
      for (const page of pages) {
        const props = page.properties || {};
        const title = readTitleFromProps(props);
        if (!title) continue;
        const statusName = findFirstPropByNames(props, ["制作状态", "状态"]) || "草稿";
        const codeMatch = title.match(/([A-Z]\d{2}-[A-Z]\d(?:_v\d+)?|IMG-[A-Z0-9-]+)/i);
        const projId = codeMatch ? codeMatch[1] : `PR_${page.id.replace(/-/g, "").slice(0, 8)}`;

        const detail = await extractNotionPageTextAndImages(env, page.id, false).catch(() => ({ text: "", imageUrls: [] }));
        const combinedText = `${title}\n${detail.text}`;
        const skuMatch = combinedText.match(/\b(WS-[A-Z]+-\d{3})\b/i);
        const skuId = skuMatch ? skuMatch[1].toUpperCase() : "WS-LIP-001";
        const modelMatch = combinedText.match(/\b(EU-03|EU-01|AS-03)\b/);
        const mCode = modelMatch ? modelMatch[1] : "EU-03";

        const dbModel =
          modelMap[mCode] ||
          (await env.DB.prepare("SELECT title, primary_r2_url FROM signed_models WHERE code=?").bind(mCode).first()) || {
            title: mCode,
            primary_r2_url:
              "https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/models/signed/EU-03/20261214_220556_EU-03_02_3quarter_left.png",
          };

        const isImageCampaign = /平面|海报|KV|静物|组图/i.test(title);
        const existing = await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(projId).first();

        await env.DB.prepare(
          `INSERT INTO projects (id, code, title, sku_id, campaign_type, aspect_ratio, model_id, model_name, model_ref_url, notion_page_id, status, sheet_r2_url, script_body, subtitles_json, vi_overlay_key, brief_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             title = excluded.title,
             status = excluded.status,
             notion_page_id = excluded.notion_page_id,
             script_body = CASE WHEN excluded.script_body != '' THEN excluded.script_body ELSE projects.script_body END,
             updated_at = excluded.updated_at`
        )
          .bind(
            projId,
            projId,
            title,
            existing?.sku_id || skuId,
            existing?.campaign_type || (isImageCampaign ? "image" : "video"),
            existing?.aspect_ratio || (isImageCampaign ? "4:5" : "9:16"),
            mCode,
            dbModel.title,
            dbModel.primary_r2_url,
            page.id,
            statusName,
            existing?.sheet_r2_url || "",
            detail.text.slice(0, 4000),
            existing?.subtitles_json || "[]",
            existing?.vi_overlay_key || "01_wangshu_wordmark_gold",
            existing?.brief_json || "{}",
            now
          )
          .run();

        const shotCount = await env.DB.prepare("SELECT COUNT(*) AS c FROM shots WHERE project_id=?").bind(projId).first();
        if (!shotCount || Number(shotCount.c) === 0) {
          const defaults = isImageCampaign
            ? [
                ["KV-1", 1, "版位 1 · 主视觉人物持管海报", "经典缎光正红（涂后）", 0, 1],
                ["KV-2", 2, "版位 2 · 建筑光影产品静物大片", "产品高定静物", 0, 1],
                ["KV-3", 3, "版位 3 · 妆效微距特写落版", "经典缎光正红（涂后）", 0, 0],
              ]
            : [
                ["M-A", 1, "母板 A (镜1锚点) · 35mm 主场景起势基准", "素唇（涂前）", 3.2, 0],
                ["M-B", 2, "母板 B (镜2锚点) · 100mm 极微距/持管质感", "素唇（涂前）", 2.4, 1],
                ["M-C", 3, "母板 C (镜3锚点) · 50mm 涂后定场特写", "经典缎光正红（涂后）", 3.4, 1],
                ["M-D", 4, "母板 D (镜4锚点) · 35mm 情绪收尾与离场", "经典缎光正红（涂后）", 4.0, 0],
              ];
          for (const [sc, ord, stitle, lip, dur, incProd] of defaults) {
            await env.DB.prepare(
              `INSERT OR IGNORE INTO shots (id, project_id, code, sort_order, title, lip_state, default_motion_prompt, edit_duration, include_product)
               VALUES (?, ?, ?, ?, ?, ?, '', ?, ?)`
            )
              .bind(`${projId}_${sc}`, projId, sc, ord, stitle, lip, dur, incProd)
              .run();
          }
        }
        report.scripts++;
      }
    } catch (e) {
      report.errors.push(`脚本企划库: ${e.message}`);
    }
  }

  // 4. AI 素材库 (DB 4) — 反向全量同步至 D1 notion_assets
  if (scopes.includes("assets")) {
    try {
      const pages = await notionQueryAll(env, ids.assetDsId);
      for (const page of pages) {
        const props = page.properties || {};
        const title = readTitleFromProps(props) || "未命名素材";
        const assetType = findFirstPropByNames(props, ["资产类型", "类型"]) || "视频首帧";
        const reviewStatus = findFirstPropByNames(props, ["审核状态", "状态"]) || "待筛选";
        const r2Url = findFirstPropByNames(props, ["R2源文件URL", "URL"], "url") || page.cover?.external?.url || "";
        const modelName = findFirstPropByNames(props, ["生成模型", "模型"]);
        const prompt = findFirstPropByNames(props, ["提示词快照", "Prompt"]);
        const skuMatch = `${title} ${r2Url}`.match(/\b(WS-[A-Z]+-\d{3})\b/i);
        const projMatch = title.match(/([A-Z]\d{2}-[A-Z]\d(?:_v\d+)?|IMG-[A-Z0-9-]+)/i);

        await env.DB.prepare(
          `INSERT OR REPLACE INTO notion_assets (id, title, asset_type, review_status, r2_url, model_name, prompt, sku_id, project_id, notion_url, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(
            page.id,
            title,
            assetType,
            reviewStatus,
            r2Url,
            modelName,
            prompt,
            skuMatch ? skuMatch[1].toUpperCase() : "WS-LIP-001",
            projMatch ? projMatch[1] : "",
            page.url || "",
            page.last_edited_time || now
          )
          .run();
        report.assets++;
      }
    } catch (e) {
      report.errors.push(`AI素材库: ${e.message}`);
    }
  }

  // 5. 参考与灵感库
  if (scopes.includes("refs")) {
    try {
      const pages = await notionQueryAll(env, ids.refDsId);
      for (const page of pages) {
        const props = page.properties || {};
        const title = readTitleFromProps(props);
        if (!title) continue;
        const category = findFirstPropByNames(props, ["分类", "类型", "参考维度"]) || "视觉参考";
        const sourceUrl = findFirstPropByNames(props, ["来源链接", "参考URL", "URL"], "url");
        const detail = await extractNotionPageTextAndImages(env, page.id, false).catch(() => ({ text: "", imageUrls: [] }));
        const mediaUrl = page.cover?.external?.url || detail.imageUrls[0] || sourceUrl || "";

        await env.DB.prepare(
          `INSERT OR REPLACE INTO notion_references (id, title, category, tags_json, media_url, source_url, notes, sku_id, notion_url, updated_at)
           VALUES (?, ?, ?, '[]', ?, ?, ?, '', ?, ?)`
        )
          .bind(page.id, title, category, mediaUrl, sourceUrl, detail.text.slice(0, 1200), page.url || "", page.last_edited_time || now)
          .run();
        report.refs++;
      }
    } catch (e) {
      report.errors.push(`参考库: ${e.message}`);
    }
  }

  // 6. 工作日志库
  if (scopes.includes("worklogs")) {
    try {
      const pages = await notionQueryAll(env, ids.worklogDsId);
      for (const page of pages) {
        const props = page.properties || {};
        const title = readTitleFromProps(props);
        if (!title) continue;
        const category = findFirstPropByNames(props, ["类型", "模块", "分类"]) || "协同日志";
        const summary = findFirstPropByNames(props, ["摘要", "内容", "备注"]);
        await env.DB.prepare(
          `INSERT OR REPLACE INTO notion_worklogs (id, title, category, summary, author, notion_url, created_at)
           VALUES (?, ?, ?, ?, 'Notion', ?, ?)`
        )
          .bind(page.id, title, category, summary, page.url || "", page.created_time || now)
          .run();
        report.worklogs++;
      }
    } catch (e) {
      report.errors.push(`工作日志库: ${e.message}`);
    }
  }

  // 7. 顶层核心规范文档 (00 Master / 01 Roles / 02 SOP)
  if (scopes.includes("docs")) {
    const docDefs = [
      [ids.masterPageId, "page_00_master", "00 · 望舒品牌总控台"],
      [ids.rolesPageId, "page_01_roles", "01 · 角色职责与审片规范"],
      [ids.sopPageId, "page_02_sop", "02 · 商用视觉 SOP v3.1"],
    ];
    for (const [pid, dKey, fallbackTitle] of docDefs) {
      if (!pid) continue;
      try {
        const pObj = await notionFetch(env, `/pages/${pid}`);
        const pTitle = readTitleFromProps(pObj.properties || {}) || fallbackTitle;
        const detail = await extractNotionPageTextAndImages(env, pid, false);
        await env.DB.prepare(
          `INSERT OR REPLACE INTO notion_docs (id, doc_key, title, content_text, notion_url, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
          .bind(pid, dKey, pTitle, detail.text.slice(0, 5000), pObj.url || `https://www.notion.so/${pid}`, now)
          .run();
        report.docs++;
      } catch {}
    }
  }

  return report;
}

/**
 * 望舒 WangShu Creative OS v3.1 — Cloudflare R2 全桶资产管理器、黑帧质检归档与三态对账引擎
 * 支持：
 *  1. 远端媒体质检并转存 R2 / Base64 直传 R2 / JSON 归档 / 对象删除
 *  2. env.ASSETS_BUCKET.list() 全桶目录遍历与分页扫描
 *  3. R2 × D1 × Notion 三态对账（linked 已关联 SKU·企划 | cataloged 已在注册表/Notion | orphan 未归档孤儿资产）
 */

import { inspectMediaQuality } from "./guardrails.js";

export function getR2PublicBase(env) {
  return (env.R2_PUBLIC_DOMAIN || "https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev").replace(/\/$/g, "");
}

export function extractR2KeyFromUrl(env, url) {
  if (!url) return "";
  const pub = getR2PublicBase(env);
  if (url.startsWith(pub + "/")) {
    return url.slice(pub.length + 1);
  }
  try {
    const u = new URL(url);
    if (u.hostname.endsWith(".r2.dev")) {
      return u.pathname.replace(/^\/+/, "");
    }
  } catch {}
  return "";
}

export function inferMediaMeta(keyOrUrl = "") {
  const clean = String(keyOrUrl || "").split("?")[0];
  const lower = clean.toLowerCase();

  let mediaType = "other";
  let contentType = "application/octet-stream";
  let ext = clean.includes(".") ? clean.split(".").pop().toLowerCase() : "";

  if (["png", "jpg", "jpeg", "webp", "gif", "svg", "avif"].includes(ext)) {
    mediaType = "image";
    contentType = ext === "jpg" ? "image/jpeg" : ext === "svg" ? "image/svg+xml" : `image/${ext}`;
  } else if (["mp4", "mov", "webm", "m4v"].includes(ext)) {
    mediaType = "video";
    contentType = ext === "mov" ? "video/quicktime" : `video/${ext}`;
  } else if (["mp3", "wav", "m4a", "aac", "ogg"].includes(ext)) {
    mediaType = "audio";
    contentType = ext === "mp3" ? "audio/mpeg" : `audio/${ext}`;
  }

  let category = "other";
  if (lower.startsWith("sku/") || lower.includes("/sku/")) category = "sku";
  else if (lower.startsWith("models/") || lower.includes("/models/")) category = "models";
  else if (lower.startsWith("brand/vi") || lower.includes("/brand/vi")) category = "brand_vi";
  else if (lower.includes("continuity_masters")) category = "continuity_masters";
  else if (lower.includes("ad_images") || lower.startsWith("finals/images")) category = "ad_images";
  else if (mediaType === "video" || lower.includes("/videos/")) category = "videos";
  else if (mediaType === "audio" || lower.includes("/audio/")) category = "audio";

  let inferredSku = "";
  const skuMatch = clean.match(/\b(WS-[A-Z]+-\d{3})\b/i);
  if (skuMatch) inferredSku = skuMatch[1].toUpperCase();

  return { category, mediaType, ext, contentType, inferredSku };
}

export async function upsertR2IndexRow(env, {
  r2Key,
  r2Url,
  sizeBytes = 0,
  etag = "",
  skuId = "",
  projectId = "",
  notionPageId = "",
  linkStatus = "linked",
  notes = "",
  uploadedAt = "",
}) {
  if (!env.DB || !r2Key) return;
  const now = new Date().toISOString();
  const meta = inferMediaMeta(r2Key);
  await env.DB.prepare(
    `INSERT INTO r2_objects (r2_key, r2_url, category, media_type, size_bytes, etag, sku_id, project_id, notion_page_id, link_status, notes, uploaded_at, indexed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(r2_key) DO UPDATE SET
       r2_url = excluded.r2_url,
       category = excluded.category,
       media_type = excluded.media_type,
       size_bytes = CASE WHEN excluded.size_bytes > 0 THEN excluded.size_bytes ELSE r2_objects.size_bytes END,
       etag = CASE WHEN excluded.etag != '' THEN excluded.etag ELSE r2_objects.etag END,
       sku_id = CASE WHEN excluded.sku_id != '' THEN excluded.sku_id ELSE r2_objects.sku_id END,
       project_id = CASE WHEN excluded.project_id != '' THEN excluded.project_id ELSE r2_objects.project_id END,
       notion_page_id = CASE WHEN excluded.notion_page_id != '' THEN excluded.notion_page_id ELSE r2_objects.notion_page_id END,
       link_status = CASE
         WHEN r2_objects.link_status = 'linked' OR excluded.link_status = 'linked' THEN 'linked'
         WHEN r2_objects.link_status = 'cataloged' OR excluded.link_status = 'cataloged' THEN 'cataloged'
         ELSE excluded.link_status
       END,
       notes = CASE WHEN excluded.notes != '' THEN excluded.notes ELSE r2_objects.notes END,
       indexed_at = excluded.indexed_at`
  )
    .bind(
      r2Key,
      r2Url,
      meta.category,
      meta.mediaType,
      Number(sizeBytes || 0),
      etag,
      skuId || meta.inferredSku,
      projectId,
      notionPageId,
      linkStatus,
      notes,
      uploadedAt || now,
      now
    )
    .run();
}

export async function archiveRemoteToR2WithQc(
  env,
  sourceUrl,
  keyPrefix,
  ext = "png",
  contentType = "image/png",
  indexMeta = {}
) {
  const resp = await fetch(sourceUrl);
  if (!resp.ok) throw new Error(`拉取远端媒体失败: HTTP ${resp.status}`);
  const buf = await resp.arrayBuffer();
  const ct = String(contentType || "image/png");
  const mediaType = ct.startsWith("video/") ? "video" : ct.startsWith("audio/") ? "audio" : "image";
  const { qc_status, qc_reason } = inspectMediaQuality(buf, ct, mediaType);

  if (!env.ASSETS_BUCKET) {
    return { r2Url: sourceUrl, r2Key: "", sizeBytes: buf.byteLength, qc_status, qc_reason };
  }

  const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 15);
  const rand = crypto.randomUUID().slice(0, 6);
  const r2Key = `${String(keyPrefix || "assets").replace(/^\/|\/$/g, "")}/${ts}_${rand}.${ext}`;
  await env.ASSETS_BUCKET.put(r2Key, buf, { httpMetadata: { contentType: ct } });
  const r2Url = `${getR2PublicBase(env)}/${r2Key}`;

  const baseNotes = String(indexMeta.notes || "").trim();
  const qcNote = qc_status !== "ok" ? `[QC:${qc_status}] ${qc_reason}` : "";
  const mergedNotes = [baseNotes, qcNote].filter(Boolean).join(" | ");

  await upsertR2IndexRow(env, {
    r2Key,
    r2Url,
    sizeBytes: buf.byteLength,
    skuId: indexMeta.skuId || "",
    projectId: indexMeta.projectId || "",
    notionPageId: indexMeta.notionPageId || "",
    linkStatus: "linked",
    notes: mergedNotes,
  });

  return { r2Url, r2Key, sizeBytes: buf.byteLength, qc_status, qc_reason };
}

export async function archiveRemoteToR2(env, sourceUrl, keyPrefix, ext = "png", contentType = "image/png", indexMeta = {}) {
  if (!env.ASSETS_BUCKET) return sourceUrl;
  const { r2Url } = await archiveRemoteToR2WithQc(env, sourceUrl, keyPrefix, ext, contentType, indexMeta);
  return r2Url;
}

export async function putJsonToR2(env, keyPrefix, jsonObj, indexMeta = {}) {
  const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 15);
  const rand = crypto.randomUUID().slice(0, 6);
  const safeSuffix = indexMeta.filenameStem
    ? `_${String(indexMeta.filenameStem).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32)}`
    : "";
  const key = `${String(keyPrefix || "metadata").replace(/^\/|\/$/g, "")}/${ts}_${rand}${safeSuffix}.json`;
  const bytes = new TextEncoder().encode(JSON.stringify(jsonObj, null, 2));
  const r2Url = `${getR2PublicBase(env)}/${key}`;
  if (env.ASSETS_BUCKET) {
    await env.ASSETS_BUCKET.put(key, bytes, {
      httpMetadata: { contentType: "application/json; charset=utf-8" },
    });
    await upsertR2IndexRow(env, {
      r2Key: key,
      r2Url,
      sizeBytes: bytes.byteLength,
      skuId: indexMeta.skuId || "",
      projectId: indexMeta.projectId || "",
      notionPageId: indexMeta.notionPageId || "",
      linkStatus: indexMeta.skuId || indexMeta.projectId ? "linked" : "cataloged",
      notes: indexMeta.notes || "JSON 元数据归档",
    });
  }
  return { key, r2Url, sizeBytes: bytes.byteLength };
}

export async function uploadBytesToR2(env, bytes, keyPrefix, ext = "jpg", contentType = "image/jpeg", indexMeta = {}) {
  if (!env.ASSETS_BUCKET) throw new Error("服务端未绑定 R2 存储桶 ASSETS_BUCKET");
  const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 15);
  const rand = crypto.randomUUID().slice(0, 6);
  const safeSuffix = indexMeta.filenameStem ? `_${indexMeta.filenameStem.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32)}` : "";
  const key = `${keyPrefix.replace(/^\/|\/$/g, "")}/${ts}_${rand}${safeSuffix}.${ext}`;
  await env.ASSETS_BUCKET.put(key, bytes, { httpMetadata: { contentType } });
  const r2Url = `${getR2PublicBase(env)}/${key}`;
  await upsertR2IndexRow(env, {
    r2Key: key,
    r2Url,
    sizeBytes: bytes.byteLength || bytes.length || 0,
    skuId: indexMeta.skuId || "",
    projectId: indexMeta.projectId || "",
    notionPageId: indexMeta.notionPageId || "",
    linkStatus: indexMeta.skuId || indexMeta.projectId ? "linked" : "cataloged",
    notes: indexMeta.notes || "",
  });
  return { key, r2Url };
}

/**
 * 扫描 R2 存储桶并与 D1 全部业务表（skus / sku_assets / signed_models / projects / variants / jobs / notion_assets）执行三态对账
 */
export async function reconcileAndIndexR2(env, prefix = "") {
  const pubBase = getR2PublicBase(env);
  const knownByUrl = new Map();

  const markKnown = (url, info) => {
    if (!url || !url.startsWith("http")) return;
    const prev = knownByUrl.get(url) || {};
    knownByUrl.set(url, {
      skuId: info.skuId || prev.skuId || "",
      projectId: info.projectId || prev.projectId || "",
      notionPageId: info.notionPageId || prev.notionPageId || "",
      linkStatus: info.linkStatus === "linked" || prev.linkStatus === "linked" ? "linked" : info.linkStatus || prev.linkStatus || "cataloged",
      notes: info.notes || prev.notes || "",
    });
  };

  // 1. 收集 D1 内所有已注册 R2 引用
  const [skus, skuAssets, models, projects, variants, jobs, notionAssets] = await Promise.all([
    env.DB.prepare("SELECT id, code, name_zh, cover_r2_url, notion_page_id FROM skus").all().then((r) => r.results || []).catch(() => []),
    env.DB.prepare("SELECT sku_id, asset_role, title, r2_url, orig_r2_url FROM sku_assets").all().then((r) => r.results || []).catch(() => []),
    env.DB.prepare("SELECT code, title, angles_json, primary_r2_url, notion_page_id FROM signed_models").all().then((r) => r.results || []).catch(() => []),
    env.DB.prepare("SELECT id, sku_id, title, sheet_r2_url, notion_page_id FROM projects").all().then((r) => r.results || []).catch(() => []),
    env.DB.prepare("SELECT id, project_id, sku_id, shot_code, version, r2_url, status, notion_asset_id FROM variants").all().then((r) => r.results || []).catch(() => []),
    env.DB.prepare("SELECT id, project_id, shot_code, engine, output_r2_url FROM jobs WHERE output_r2_url != ''").all().then((r) => r.results || []).catch(() => []),
    env.DB.prepare("SELECT id, title, r2_url, sku_id, project_id FROM notion_assets WHERE r2_url != ''").all().then((r) => r.results || []).catch(() => []),
  ]);

  for (const s of skus) {
    markKnown(s.cover_r2_url, { skuId: s.id, notionPageId: s.notion_page_id, linkStatus: "linked", notes: `SKU 主图 · ${s.name_zh}` });
  }
  for (const sa of skuAssets) {
    const isGlobalVi = sa.sku_id === "GLOBAL_VI";
    markKnown(sa.r2_url, {
      skuId: isGlobalVi ? "" : sa.sku_id,
      linkStatus: isGlobalVi ? "cataloged" : "linked",
      notes: `${isGlobalVi ? "品牌VI" : sa.sku_id} · ${sa.title}`,
    });
    if (sa.orig_r2_url) {
      markKnown(sa.orig_r2_url, {
        skuId: isGlobalVi ? "" : sa.sku_id,
        linkStatus: "cataloged",
        notes: `${sa.title}（白底原稿）`,
      });
    }
  }
  for (const m of models) {
    markKnown(m.primary_r2_url, { notionPageId: m.notion_page_id, linkStatus: "cataloged", notes: `签约模特基准 · ${m.title}` });
    try {
      const angles = JSON.parse(m.angles_json || "{}");
      for (const [aKey, aVal] of Object.entries(angles)) {
        const u = typeof aVal === "string" ? aVal : aVal?.r2_url;
        markKnown(u, { notionPageId: m.notion_page_id, linkStatus: "cataloged", notes: `签约模特 ${m.code} (${aKey})` });
      }
    } catch {}
  }
  for (const p of projects) {
    if (p.sheet_r2_url) {
      markKnown(p.sheet_r2_url, {
        skuId: p.sku_id || "WS-LIP-001",
        projectId: p.id,
        notionPageId: p.notion_page_id,
        linkStatus: "linked",
        notes: `2×2 连续性审片总图 · ${p.id}`,
      });
    }
  }
  for (const v of variants) {
    markKnown(v.r2_url, {
      skuId: v.sku_id || "WS-LIP-001",
      projectId: v.project_id,
      notionPageId: v.notion_asset_id,
      linkStatus: "linked",
      notes: `${v.project_id} · ${v.shot_code} v${v.version} (${v.status})`,
    });
  }
  for (const j of jobs) {
    const proj = projects.find((p) => p.id === j.project_id);
    markKnown(j.output_r2_url, {
      skuId: proj?.sku_id || "WS-LIP-001",
      projectId: j.project_id,
      linkStatus: "linked",
      notes: `${j.project_id} · ${j.shot_code} (${j.engine} 产物)`,
    });
  }
  for (const na of notionAssets) {
    markKnown(na.r2_url, {
      skuId: na.sku_id,
      projectId: na.project_id,
      notionPageId: na.id,
      linkStatus: na.sku_id || na.project_id ? "linked" : "cataloged",
      notes: `Notion DB4 · ${na.title}`,
    });
  }

  let bucketScanned = 0;
  // 2. 实时遍历 R2 ASSETS_BUCKET（分页拉取最多 1500 个对象）
  if (env.ASSETS_BUCKET) {
    let cursor = undefined;
    for (let page = 0; page < 3; page++) {
      const listed = await env.ASSETS_BUCKET.list({
        prefix: prefix || undefined,
        limit: 500,
        cursor,
      });
      for (const obj of listed.objects || []) {
        bucketScanned++;
        const r2Url = `${pubBase}/${obj.key}`;
        const matched = knownByUrl.get(r2Url);
        await upsertR2IndexRow(env, {
          r2Key: obj.key,
          r2Url,
          sizeBytes: obj.size || 0,
          etag: obj.etag || "",
          skuId: matched?.skuId || "",
          projectId: matched?.projectId || "",
          notionPageId: matched?.notionPageId || "",
          linkStatus: matched?.linkStatus || "orphan",
          notes: matched?.notes || "",
          uploadedAt: obj.uploaded ? new Date(obj.uploaded).toISOString() : "",
        });
      }
      if (!listed.truncated) break;
      cursor = listed.cursor;
    }
  }

  // 3. 将业务表中引用到的线上 R2 URL 也补齐进索引，确保本地/云端视图 100% 完整统一
  let dbIndexed = 0;
  for (const [r2Url, info] of knownByUrl.entries()) {
    const key = extractR2KeyFromUrl(env, r2Url);
    if (!key) continue;
    if (prefix && !key.startsWith(prefix)) continue;
    dbIndexed++;
    await upsertR2IndexRow(env, {
      r2Key: key,
      r2Url,
      skuId: info.skuId,
      projectId: info.projectId,
      notionPageId: info.notionPageId,
      linkStatus: info.linkStatus,
      notes: info.notes,
    });
  }

  return { bucketScanned, dbIndexed };
}

/**
 * 查询 R2 全桶可视化浏览器数据（目录树统计 + 多维过滤）
 */
export async function queryR2Explorer(env, {
  prefix = "",
  category = "",
  mediaType = "",
  linkStatus = "",
  skuId = "",
  search = "",
} = {}) {
  const countRow = await env.DB.prepare("SELECT COUNT(*) AS c FROM r2_objects").first().catch(() => ({ c: 0 }));
  if (!countRow || Number(countRow.c) === 0) {
    await reconcileAndIndexR2(env, "");
  }

  const allRows = (
    await env.DB.prepare("SELECT * FROM r2_objects ORDER BY uploaded_at DESC, r2_key ASC LIMIT 800").all()
  ).results || [];

  // 顶层文件夹统计
  const folderMap = new Map();
  let totalBytes = 0;
  const stats = { total: allRows.length, linked: 0, cataloged: 0, orphan: 0, image: 0, video: 0, audio: 0, totalBytes: 0 };

  for (const r of allRows) {
    totalBytes += Number(r.size_bytes || 0);
    if (r.link_status === "linked") stats.linked++;
    else if (r.link_status === "cataloged") stats.cataloged++;
    else stats.orphan++;

    if (r.media_type === "image") stats.image++;
    else if (r.media_type === "video") stats.video++;
    else if (r.media_type === "audio") stats.audio++;

    const parts = String(r.r2_key || "").split("/");
    const topFolder = parts.length > 1 ? `${parts[0]}/` : "(根目录)";
    const subFolder = parts.length > 2 ? `${parts[0]}/${parts[1]}/` : topFolder;
    folderMap.set(topFolder, (folderMap.get(topFolder) || 0) + 1);
    if (subFolder !== topFolder) {
      folderMap.set(subFolder, (folderMap.get(subFolder) || 0) + 1);
    }
  }
  stats.totalBytes = totalBytes;

  const q = String(search || "").trim().toLowerCase();
  const filtered = allRows.filter((r) => {
    if (prefix && !r.r2_key.startsWith(prefix)) return false;
    if (category && r.category !== category) return false;
    if (mediaType && r.media_type !== mediaType) return false;
    if (linkStatus && r.link_status !== linkStatus) return false;
    if (skuId && skuId !== "ALL" && r.sku_id !== skuId) return false;
    if (q) {
      const hay = `${r.r2_key} ${r.notes} ${r.sku_id} ${r.project_id}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const folders = Array.from(folderMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([folder, count]) => ({ folder, count }));

  return { stats, folders, objects: filtered };
}

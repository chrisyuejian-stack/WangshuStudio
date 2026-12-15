/**
 * 望舒 WangShu Creative OS v3.2 — Cloudflare R2 全桶资产管理器、统一媒体质检归档、全量对账与类 Notion DAM 引擎
 * 支持：
 *  1. SHA-256 哈希与富元数据自动推导（asset_kind / SKU / 项目 / 模特 / 镜头号）
 *  2. 全上传路径统一媒体质检（archiveRemoteToR2WithQc / uploadBytesToR2 / putJsonToR2）
 *  3. env.ASSETS_BUCKET.list() 全桶分页扫描、80条分批 D1 Batch 写入、失联对象 head() 探测、幽灵清理与资产血缘自动构建
 *  4. 纯 SQL 过滤/聚合/分页类 Notion 全域资产台（queryAssetsDam / getAssetDetail / 批量编辑与可撤销审计 / 批量认领去重 / 自动规则演练执行 / 血缘与 QC 回填）
 */

import { inspectMediaQuality } from "./guardrails.js";

const ELIMINATED_MODELS = ["EU-02", "AS-01", "AS-02"];

export function getR2PublicBase(env) {
  return (env.R2_PUBLIC_DOMAIN || "https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev").replace(/\/$/g, "");
}

export function extractR2KeyFromUrl(env, url) {
  if (!url) return "";
  const pub = getR2PublicBase(env);
  if (url.startsWith(pub + "/")) {
    return url.slice(pub.length + 1).split("?")[0];
  }
  try {
    const u = new URL(url);
    if (u.hostname.endsWith(".r2.dev")) {
      return u.pathname.replace(/^\/+/, "");
    }
  } catch {}
  return "";
}

function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  return new Uint8Array(0);
}

/**
 * 纯 WebCrypto SHA-256 十六进制摘要（兼容 ArrayBuffer / Uint8Array / TypedArray）
 */
export async function sha256Hex(bytes) {
  const view = toUint8Array(bytes);
  const buf =
    view.byteOffset === 0 && view.byteLength === view.buffer.byteLength
      ? view.buffer
      : view.slice().buffer;
  const digest = await crypto.subtle.digest("SHA-256", buf);
  const out = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < out.length; i++) {
    hex += out[i].toString(16).padStart(2, "0");
  }
  return hex;
}

function escapeLike(str) {
  return String(str || "").replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function safeJsonParse(raw, fallback) {
  if (!raw) return fallback;
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function simpleHash36(str) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const s = String(str || "");
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}

async function runD1Batch(env, stmts, chunkSize = 80) {
  if (!env?.DB || !Array.isArray(stmts) || stmts.length === 0) return;
  for (let i = 0; i < stmts.length; i += chunkSize) {
    const chunk = stmts.slice(i, i + chunkSize);
    if (typeof env.DB.batch === "function") {
      await env.DB.batch(chunk);
    } else {
      for (const stmt of chunk) {
        await stmt.run();
      }
    }
  }
}

async function queryInChunks(items, chunkSize, fn) {
  const results = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    const chunk = items.slice(i, i + chunkSize);
    if (chunk.length === 0) continue;
    const rows = await fn(chunk);
    if (Array.isArray(rows)) results.push(...rows);
  }
  return results;
}

async function runMediaQc(bytes, contentType = "", mediaType = "image") {
  const res = (await inspectMediaQuality(bytes, contentType, mediaType)) || {};
  const qc_status = String(res.qc_status || "ok");
  const qc_reason = String(res.qc_reason || "");
  const width = Number(res.width || 0);
  const height = Number(res.height || 0);
  const duration_sec = Number(res.duration_sec || 0);
  const has_audio = Boolean(res.has_audio);
  const qc_detail =
    res.detail && typeof res.detail === "object"
      ? { ...res.detail, reason: res.detail.reason || qc_reason, width, height, duration_sec, has_audio }
      : { reason: qc_reason, width, height, duration_sec, has_audio };
  return { qc_status, qc_reason, width, height, duration_sec, has_audio, qc_detail };
}

function mapSkuAssetRoleToKind(role = "") {
  const r = String(role || "").toLowerCase();
  if (r === "packshot") return "packshot";
  if (r === "handheld_ref") return "handheld_ref";
  if (r === "brand_vi" || r === "vi") return "vi";
  return "";
}

function mapVariantStatusToReview(status = "") {
  switch (String(status || "").toLowerCase()) {
    case "locked":
      return "已定稿";
    case "rejected":
      return "废弃";
    case "needs_tweak":
      return "需微调";
    default:
      return "待筛选";
  }
}

/**
 * 富元数据推导：根据 R2 Key / URL 推导目录分类、媒体类型、逻辑资产类型、SKU、项目、模特与镜头号
 */
export function inferMediaMeta(keyOrUrl = "") {
  const clean = String(keyOrUrl || "").split("?")[0];
  const lower = clean.toLowerCase();

  let mediaType = "other";
  let contentType = "application/octet-stream";
  const lastSeg = clean.split("/").pop() || "";
  const ext = lastSeg.includes(".") ? lastSeg.split(".").pop().toLowerCase() : "";

  if (["png", "jpg", "jpeg", "webp", "gif", "svg", "avif"].includes(ext)) {
    mediaType = "image";
    contentType = ext === "jpg" ? "image/jpeg" : ext === "svg" ? "image/svg+xml" : `image/${ext}`;
  } else if (["mp4", "mov", "webm", "m4v"].includes(ext)) {
    mediaType = "video";
    contentType = ext === "mov" ? "video/quicktime" : `video/${ext}`;
  } else if (["mp3", "wav", "m4a", "aac", "ogg"].includes(ext)) {
    mediaType = "audio";
    contentType = ext === "mp3" ? "audio/mpeg" : `audio/${ext}`;
  } else if (ext === "json") {
    contentType = "application/json";
  }

  let category = "other";
  if (lower.startsWith("sku/") || lower.includes("/sku/")) category = "sku";
  else if (lower.startsWith("models/") || lower.includes("/models/")) category = "models";
  else if (lower.startsWith("brand/vi") || lower.includes("/brand/vi")) category = "brand_vi";
  else if (lower.includes("continuity_masters")) category = "continuity_masters";
  else if (lower.includes("ad_images") || lower.startsWith("finals/images") || lower.includes("/finals/images/")) {
    category = "ad_images";
  } else if (mediaType === "video" || lower.includes("/videos/") || lower.startsWith("videos/")) {
    category = "videos";
  } else if (mediaType === "audio" || lower.includes("/audio/") || lower.startsWith("audio/")) {
    category = "audio";
  }

  let assetKind = "other";
  if (mediaType === "audio" || lower.includes("/audio/") || lower.startsWith("audio/")) {
    assetKind = "audio";
  } else if (mediaType === "video") {
    assetKind = "video_take";
  } else if (lower.includes("storyboard")) {
    assetKind = "storyboard";
  } else if (lower.startsWith("brand/vi") || lower.includes("/brand/vi") || lower.includes("brand_vi")) {
    assetKind = "vi";
  } else if (lower.includes("handheld")) {
    assetKind = "handheld_ref";
  } else if (lower.includes("packshot")) {
    assetKind = "packshot";
  } else if (lower.startsWith("models/") || lower.includes("/models/")) {
    assetKind = "model_ref";
  } else if (
    lower.includes("extracted_frames") ||
    lower.includes("tail_frame") ||
    lower.includes("last_frame") ||
    lower.includes("first_frame") ||
    lower.includes("_frame_")
  ) {
    assetKind = "frame";
  } else if (
    lower.includes("continuity_masters") ||
    lower.includes("ad_images") ||
    lower.startsWith("finals/images") ||
    lower.includes("/finals/images/")
  ) {
    assetKind = "master";
  } else if (lower.includes("/videos/") || lower.startsWith("videos/")) {
    assetKind = "video_take";
  }

  let inferredSku = "";
  const skuMatch = clean.match(/(?:^|[^A-Za-z0-9])(WS-[A-Z]+-\d{3})(?=$|[^A-Za-z0-9])/i);
  if (skuMatch) inferredSku = skuMatch[1].toUpperCase();

  let inferredProject = "";
  const projPatterns = [
    /(?:^|\/)continuity_masters\/([^/]+)\//i,
    /(?:^|\/)extracted_frames\/([^/]+)\//i,
    /(?:^|\/)storyboards\/([^/]+)\//i,
    /(?:^|\/)ad_images\/([^/]+)\//i,
    /(?:^|\/)videos\/WS-[A-Z]+-\d{3}\/([^/]+)\//i,
    /(?:^|\/)finals\/(?:images|videos)\/WS-[A-Z]+-\d{3}\/([^/]+)\//i,
    /(?:^|\/)videos\/([^/]+)\//i,
    /(?:^|\/)finals\/(?:images|videos)\/([^/]+)\//i,
  ];
  for (const re of projPatterns) {
    const m = clean.match(re);
    if (m && m[1] && !/^WS-[A-Z]+-\d{3}$/i.test(m[1])) {
      inferredProject = m[1];
      break;
    }
  }

  let inferredModel = "";
  const modelMatch = clean.match(/(?:^|[^A-Za-z0-9])((?:EU|AS)-0[123])(?=$|[^A-Za-z0-9])/i);
  if (modelMatch) inferredModel = modelMatch[1].toUpperCase();

  let inferredShotCode = "";
  const shotMatch = clean.match(/(?:^|[^A-Za-z0-9])((?:M-[A-H]|KV-\d{1,2}|S-\d{1,2}|SHOT-\d{1,2}))(?=$|[^A-Za-z0-9])/i);
  if (shotMatch) {
    inferredShotCode = shotMatch[1].toUpperCase();
  } else {
    const compactMaster = lastSeg.match(/(?:^|[_.-])M([A-H])(?=$|[_.-])/);
    if (compactMaster) inferredShotCode = `M-${compactMaster[1]}`;
  }

  return {
    category,
    mediaType,
    ext,
    contentType,
    assetKind,
    inferredSku,
    inferredProject,
    inferredModel,
    inferredShotCode,
  };
}

function buildUpsertR2Statement(
  env,
  {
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
    indexedAt = "",
    updatedAt = "",
    displayTitle = "",
    assetKind = "",
    shotCode = "",
    version = null,
    modelCode = "",
    reviewStatus = "",
    qcStatus = "",
    qcDetailJson = "",
    width = 0,
    height = 0,
    durationSec = 0,
    sha256 = "",
    owner = "",
    isMissing = 0,
    manualOverride = 0,
  },
  { recalculateLinkStatus = false, hasQc = false, authoritativeUploadTime = false } = {}
) {
  const now = indexedAt || new Date().toISOString();
  const upd = updatedAt || now;
  const meta = inferMediaMeta(r2Key);
  const resolvedSku = skuId || meta.inferredSku || "";
  const resolvedProj = projectId || meta.inferredProject || "";
  const resolvedKind = assetKind || meta.assetKind || "other";
  const resolvedShot = shotCode || meta.inferredShotCode || "";
  const resolvedModel = modelCode || meta.inferredModel || "";
  const resolvedVersion = version === undefined || version === null || version === "" ? null : Number(version);
  const resolvedQcStatus = qcStatus || "ok";
  const resolvedQcDetail =
    typeof qcDetailJson === "string"
      ? qcDetailJson || "{}"
      : JSON.stringify(qcDetailJson || {});
  const resolvedReview =
    reviewStatus || (resolvedQcStatus === "black_frame" ? "废弃" : "待筛选");

  const linkStatusUpdateExpr = recalculateLinkStatus
    ? `link_status = excluded.link_status`
    : `link_status = CASE
         WHEN excluded.link_status != '' THEN excluded.link_status
         ELSE r2_objects.link_status
       END`;

  const qcUpdateExpr = hasQc
    ? `qc_status = excluded.qc_status,
       qc_detail_json = excluded.qc_detail_json,
       width = CASE WHEN excluded.width > 0 THEN excluded.width ELSE r2_objects.width END,
       height = CASE WHEN excluded.height > 0 THEN excluded.height ELSE r2_objects.height END,
       duration_sec = CASE WHEN excluded.duration_sec > 0 THEN excluded.duration_sec ELSE r2_objects.duration_sec END`
    : `qc_status = CASE
         WHEN excluded.qc_status != 'ok' THEN excluded.qc_status
         ELSE COALESCE(NULLIF(r2_objects.qc_status, ''), excluded.qc_status)
       END,
       qc_detail_json = CASE
         WHEN excluded.qc_detail_json != '{}' AND excluded.qc_detail_json != '' THEN excluded.qc_detail_json
         ELSE COALESCE(NULLIF(r2_objects.qc_detail_json, ''), '{}')
       END,
       width = CASE WHEN excluded.width > 0 THEN excluded.width ELSE r2_objects.width END,
       height = CASE WHEN excluded.height > 0 THEN excluded.height ELSE r2_objects.height END,
       duration_sec = CASE WHEN excluded.duration_sec > 0 THEN excluded.duration_sec ELSE r2_objects.duration_sec END`;

  const uploadedAtUpdateExpr = authoritativeUploadTime
    ? `uploaded_at = CASE WHEN excluded.uploaded_at != '' THEN excluded.uploaded_at ELSE r2_objects.uploaded_at END`
    : `uploaded_at = CASE WHEN r2_objects.uploaded_at = '' OR r2_objects.uploaded_at IS NULL THEN excluded.uploaded_at ELSE r2_objects.uploaded_at END`;

  const sql = `INSERT INTO r2_objects (
      r2_key, r2_url, category, media_type, size_bytes, etag,
      sku_id, project_id, notion_page_id, link_status, notes,
      uploaded_at, indexed_at,
      display_title, asset_kind, shot_code, version, model_code,
      review_status, qc_status, qc_detail_json,
      width, height, duration_sec, sha256, owner, is_missing, manual_override, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(r2_key) DO UPDATE SET
      r2_url = excluded.r2_url,
      category = excluded.category,
      media_type = excluded.media_type,
      size_bytes = CASE WHEN excluded.size_bytes > 0 THEN excluded.size_bytes ELSE r2_objects.size_bytes END,
      etag = CASE WHEN excluded.etag != '' THEN excluded.etag ELSE r2_objects.etag END,
      sku_id = CASE
        WHEN COALESCE(r2_objects.manual_override, 0) = 1 AND r2_objects.sku_id != '' THEN r2_objects.sku_id
        WHEN excluded.sku_id != '' THEN excluded.sku_id
        ELSE r2_objects.sku_id
      END,
      project_id = CASE
        WHEN COALESCE(r2_objects.manual_override, 0) = 1 AND r2_objects.project_id != '' THEN r2_objects.project_id
        WHEN excluded.project_id != '' THEN excluded.project_id
        ELSE r2_objects.project_id
      END,
      notion_page_id = CASE WHEN excluded.notion_page_id != '' THEN excluded.notion_page_id ELSE r2_objects.notion_page_id END,
      ${linkStatusUpdateExpr},
      notes = CASE
        WHEN COALESCE(r2_objects.manual_override, 0) = 1 AND r2_objects.notes != '' THEN r2_objects.notes
        WHEN excluded.notes != '' THEN excluded.notes
        ELSE r2_objects.notes
      END,
      ${uploadedAtUpdateExpr},
      indexed_at = excluded.indexed_at,
      display_title = CASE
        WHEN COALESCE(r2_objects.manual_override, 0) = 1 AND r2_objects.display_title != '' THEN r2_objects.display_title
        WHEN excluded.display_title != '' THEN excluded.display_title
        ELSE r2_objects.display_title
      END,
      asset_kind = CASE
        WHEN COALESCE(r2_objects.manual_override, 0) = 1 AND r2_objects.asset_kind != '' AND r2_objects.asset_kind != 'other' THEN r2_objects.asset_kind
        WHEN excluded.asset_kind != '' AND excluded.asset_kind != 'other' THEN excluded.asset_kind
        ELSE COALESCE(NULLIF(r2_objects.asset_kind, ''), excluded.asset_kind)
      END,
      shot_code = CASE WHEN excluded.shot_code != '' THEN excluded.shot_code ELSE r2_objects.shot_code END,
      version = CASE WHEN excluded.version IS NOT NULL THEN excluded.version ELSE r2_objects.version END,
      model_code = CASE WHEN excluded.model_code != '' THEN excluded.model_code ELSE r2_objects.model_code END,
      review_status = CASE
        WHEN COALESCE(r2_objects.manual_override, 0) = 1 AND r2_objects.review_status != '' THEN r2_objects.review_status
        WHEN excluded.qc_status = 'black_frame' THEN '废弃'
        WHEN excluded.review_status != '' AND (r2_objects.review_status = '' OR r2_objects.review_status = '待筛选') THEN excluded.review_status
        ELSE COALESCE(NULLIF(r2_objects.review_status, ''), excluded.review_status)
      END,
      ${qcUpdateExpr},
      sha256 = CASE WHEN excluded.sha256 != '' THEN excluded.sha256 ELSE r2_objects.sha256 END,
      owner = CASE WHEN excluded.owner != '' THEN excluded.owner ELSE r2_objects.owner END,
      is_missing = excluded.is_missing,
      manual_override = CASE WHEN excluded.manual_override = 1 THEN 1 ELSE COALESCE(r2_objects.manual_override, 0) END,
      updated_at = excluded.updated_at`;

  return env.DB.prepare(sql).bind(
    r2Key,
    r2Url,
    meta.category,
    meta.mediaType,
    Number(sizeBytes || 0),
    etag || "",
    resolvedSku,
    resolvedProj,
    notionPageId || "",
    linkStatus || "orphan",
    notes || "",
    uploadedAt || now,
    now,
    displayTitle || "",
    resolvedKind,
    resolvedShot,
    Number.isFinite(resolvedVersion) ? resolvedVersion : null,
    resolvedModel,
    resolvedReview,
    resolvedQcStatus,
    resolvedQcDetail,
    Number(width || 0),
    Number(height || 0),
    Number(durationSec || 0),
    sha256 || "",
    owner || "",
    isMissing ? 1 : 0,
    manualOverride ? 1 : 0,
    upd
  );
}

export async function upsertR2IndexRow(env, row = {}, opts = {}) {
  if (!env?.DB || !row?.r2Key) return;
  const stmt = buildUpsertR2Statement(env, row, opts);
  await stmt.run();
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
  const ct = String(contentType || resp.headers.get("content-type") || "image/png");
  const mediaType = ct.startsWith("video/") ? "video" : ct.startsWith("audio/") ? "audio" : "image";
  const [qc, sha256] = await Promise.all([
    runMediaQc(buf, ct, mediaType),
    sha256Hex(buf),
  ]);

  if (!env.ASSETS_BUCKET) {
    return {
      r2Url: sourceUrl,
      r2Key: "",
      sizeBytes: buf.byteLength,
      sha256,
      width: qc.width,
      height: qc.height,
      duration_sec: qc.duration_sec,
      has_audio: qc.has_audio,
      qc_status: qc.qc_status,
      qc_reason: qc.qc_reason,
      qc_detail: qc.qc_detail,
    };
  }

  const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const rand = crypto.randomUUID().slice(0, 6);
  const safeSuffix = indexMeta.filenameStem
    ? `_${String(indexMeta.filenameStem).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32)}`
    : "";
  const r2Key = `${String(keyPrefix || "assets").replace(/^\/|\/$/g, "")}/${ts}_${rand}${safeSuffix}.${ext}`;
  await env.ASSETS_BUCKET.put(r2Key, buf, { httpMetadata: { contentType: ct } });
  const r2Url = `${getR2PublicBase(env)}/${r2Key}`;

  const meta = inferMediaMeta(r2Key);
  const baseNotes = String(indexMeta.notes || "").trim();
  const qcNote = qc.qc_status !== "ok" ? `[QC:${qc.qc_status}] ${qc.qc_reason}` : "";
  const mergedNotes = [baseNotes, qcNote].filter(Boolean).join(" | ");
  const reviewStatus =
    indexMeta.reviewStatus || (qc.qc_status === "black_frame" ? "废弃" : "待筛选");

  await upsertR2IndexRow(
    env,
    {
      r2Key,
      r2Url,
      sizeBytes: buf.byteLength,
      skuId: indexMeta.skuId || "",
      projectId: indexMeta.projectId || "",
      notionPageId: indexMeta.notionPageId || "",
      linkStatus: indexMeta.linkStatus || "linked",
      notes: mergedNotes,
      displayTitle: indexMeta.displayTitle || indexMeta.title || "",
      assetKind: indexMeta.assetKind || meta.assetKind,
      shotCode: indexMeta.shotCode || meta.inferredShotCode,
      version: indexMeta.version ?? null,
      modelCode: indexMeta.modelCode || meta.inferredModel,
      reviewStatus,
      qcStatus: qc.qc_status,
      qcDetailJson: JSON.stringify(qc.qc_detail),
      width: qc.width,
      height: qc.height,
      durationSec: qc.duration_sec,
      sha256,
      owner: indexMeta.owner || indexMeta.actor || "",
      isMissing: 0,
    },
    { hasQc: true, authoritativeUploadTime: true }
  );

  return {
    r2Url,
    r2Key,
    sizeBytes: buf.byteLength,
    sha256,
    width: qc.width,
    height: qc.height,
    duration_sec: qc.duration_sec,
    has_audio: qc.has_audio,
    qc_status: qc.qc_status,
    qc_reason: qc.qc_reason,
    qc_detail: qc.qc_detail,
  };
}

export async function archiveRemoteToR2(env, sourceUrl, keyPrefix, ext = "png", contentType = "image/png", indexMeta = {}) {
  if (!env.ASSETS_BUCKET) return sourceUrl;
  const { r2Url } = await archiveRemoteToR2WithQc(env, sourceUrl, keyPrefix, ext, contentType, indexMeta);
  return r2Url;
}

export async function putJsonToR2(env, keyPrefix, jsonObj, indexMeta = {}) {
  const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const rand = crypto.randomUUID().slice(0, 6);
  const safeSuffix = indexMeta.filenameStem
    ? `_${String(indexMeta.filenameStem).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32)}`
    : "";
  const key = `${String(keyPrefix || "metadata").replace(/^\/|\/$/g, "")}/${ts}_${rand}${safeSuffix}.json`;
  const bytes = new TextEncoder().encode(JSON.stringify(jsonObj, null, 2));
  const sha256 = await sha256Hex(bytes);
  const r2Url = `${getR2PublicBase(env)}/${key}`;
  if (env.ASSETS_BUCKET) {
    await env.ASSETS_BUCKET.put(key, bytes, {
      httpMetadata: { contentType: "application/json; charset=utf-8" },
    });
    const meta = inferMediaMeta(key);
    await upsertR2IndexRow(
      env,
      {
        r2Key: key,
        r2Url,
        sizeBytes: bytes.byteLength,
        skuId: indexMeta.skuId || "",
        projectId: indexMeta.projectId || "",
        notionPageId: indexMeta.notionPageId || "",
        linkStatus: indexMeta.skuId || indexMeta.projectId ? "linked" : "cataloged",
        notes: indexMeta.notes || "JSON 元数据归档",
        displayTitle: indexMeta.displayTitle || indexMeta.title || "",
        assetKind: indexMeta.assetKind || meta.assetKind,
        shotCode: indexMeta.shotCode || meta.inferredShotCode,
        modelCode: indexMeta.modelCode || meta.inferredModel,
        sha256,
        owner: indexMeta.owner || indexMeta.actor || "",
        isMissing: 0,
      },
      { authoritativeUploadTime: true }
    );
  }
  return { key, r2Url, sizeBytes: bytes.byteLength, sha256 };
}

export async function uploadBytesToR2(env, bytes, keyPrefix, ext = "jpg", contentType = "image/jpeg", indexMeta = {}) {
  if (!env.ASSETS_BUCKET) throw new Error("服务端未绑定 R2 存储桶 ASSETS_BUCKET");
  const view = toUint8Array(bytes);
  const sizeBytes = view.byteLength;
  const ct = String(contentType || "image/jpeg");
  const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const rand = crypto.randomUUID().slice(0, 6);
  const safeSuffix = indexMeta.filenameStem
    ? `_${String(indexMeta.filenameStem).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32)}`
    : "";
  const key = `${String(keyPrefix || "uploads").replace(/^\/|\/$/g, "")}/${ts}_${rand}${safeSuffix}.${ext}`;
  const meta = inferMediaMeta(key);
  const mediaType = ct.startsWith("video/")
    ? "video"
    : ct.startsWith("audio/")
      ? "audio"
      : ct.startsWith("image/")
        ? "image"
        : meta.mediaType;

  const [qc, sha256] = await Promise.all([
    runMediaQc(view, ct, mediaType),
    sha256Hex(view),
  ]);

  await env.ASSETS_BUCKET.put(key, view, { httpMetadata: { contentType: ct } });
  const r2Url = `${getR2PublicBase(env)}/${key}`;

  const baseNotes = String(indexMeta.notes || "").trim();
  const qcNote = qc.qc_status !== "ok" ? `[QC:${qc.qc_status}] ${qc.qc_reason}` : "";
  const mergedNotes = [baseNotes, qcNote].filter(Boolean).join(" | ");
  const reviewStatus =
    indexMeta.reviewStatus || (qc.qc_status === "black_frame" ? "废弃" : "待筛选");

  await upsertR2IndexRow(
    env,
    {
      r2Key: key,
      r2Url,
      sizeBytes,
      skuId: indexMeta.skuId || "",
      projectId: indexMeta.projectId || "",
      notionPageId: indexMeta.notionPageId || "",
      linkStatus: indexMeta.linkStatus || (indexMeta.skuId || indexMeta.projectId ? "linked" : "cataloged"),
      notes: mergedNotes,
      displayTitle: indexMeta.displayTitle || indexMeta.title || "",
      assetKind: indexMeta.assetKind || meta.assetKind,
      shotCode: indexMeta.shotCode || meta.inferredShotCode,
      version: indexMeta.version ?? null,
      modelCode: indexMeta.modelCode || meta.inferredModel,
      reviewStatus,
      qcStatus: qc.qc_status,
      qcDetailJson: JSON.stringify(qc.qc_detail),
      width: qc.width,
      height: qc.height,
      durationSec: qc.duration_sec,
      sha256,
      owner: indexMeta.owner || indexMeta.actor || "",
      isMissing: 0,
    },
    { hasQc: true, authoritativeUploadTime: true }
  );

  return {
    key,
    r2Url,
    sizeBytes,
    sha256,
    width: qc.width,
    height: qc.height,
    duration_sec: qc.duration_sec,
    has_audio: qc.has_audio,
    qc_status: qc.qc_status,
    qc_reason: qc.qc_reason,
    qc_detail: qc.qc_detail,
  };
}

/**
 * 从 variants / jobs / canvas_nodes / canvas_edges / shots / projects 自动构建 asset_relations 血缘图
 */
export async function syncAssetRelationsFromDb(env) {
  if (!env?.DB) return 0;
  const now = new Date().toISOString();
  const [variants, jobs, shots, projects, skuAssets, models, canvasNodes, canvasEdges] = await Promise.all([
    env.DB.prepare("SELECT id, project_id, shot_id, shot_code, version, parent_variant_id, r2_url, ref_urls_json, status FROM variants").all().then((r) => r.results || []).catch(() => []),
    env.DB.prepare("SELECT id, project_id, shot_id, shot_code, source_variant_id, result_variant_id, job_type, engine, params_json, output_r2_url FROM jobs WHERE output_r2_url != ''").all().then((r) => r.results || []).catch(() => []),
    env.DB.prepare("SELECT id, project_id, code, product_ref_url, locked_video_job_id FROM shots").all().then((r) => r.results || []).catch(() => []),
    env.DB.prepare("SELECT id, sheet_r2_url FROM projects WHERE sheet_r2_url != ''").all().then((r) => r.results || []).catch(() => []),
    env.DB.prepare("SELECT id, r2_url FROM sku_assets").all().then((r) => r.results || []).catch(() => []),
    env.DB.prepare("SELECT code, primary_r2_url FROM signed_models").all().then((r) => r.results || []).catch(() => []),
    env.DB.prepare("SELECT id, project_id, node_type, ref_id, config_json FROM canvas_nodes").all().then((r) => r.results || []).catch(() => []),
    env.DB.prepare("SELECT id, project_id, source_node_id, target_node_id, edge_type FROM canvas_edges").all().then((r) => r.results || []).catch(() => []),
  ]);

  const variantById = new Map(variants.map((v) => [v.id, v]));
  const jobById = new Map(jobs.map((j) => [j.id, j]));
  const skuAssetById = new Map(skuAssets.map((a) => [a.id, a]));
  const modelByCode = new Map(models.map((m) => [m.code, m]));

  const relMap = new Map();
  const addRel = (fromKey, toKey, relationType, meta = {}) => {
    if (!fromKey || !toKey || fromKey === toKey) return;
    const dedupeKey = `${fromKey}|${toKey}|${relationType}`;
    if (relMap.has(dedupeKey)) return;
    const id = `rel_${relationType.slice(0, 6)}_${simpleHash36(dedupeKey)}`;
    relMap.set(dedupeKey, {
      id,
      from_key: fromKey,
      to_key: toKey,
      relation_type: relationType,
      meta_json: JSON.stringify(meta),
    });
  };

  // 1. variants -> derived_from & reference_used
  const lockedMasterByShot = new Map();
  for (const v of variants) {
    const vKey = extractR2KeyFromUrl(env, v.r2_url);
    if (!vKey) continue;
    if (v.status === "locked") {
      lockedMasterByShot.set(v.shot_id, vKey);
    }
    if (v.parent_variant_id && variantById.has(v.parent_variant_id)) {
      const parentKey = extractR2KeyFromUrl(env, variantById.get(v.parent_variant_id).r2_url);
      addRel(vKey, parentKey, "derived_from", {
        project_id: v.project_id,
        shot_code: v.shot_code,
        variant_id: v.id,
        parent_variant_id: v.parent_variant_id,
      });
    }
    const refUrls = safeJsonParse(v.ref_urls_json, []);
    if (Array.isArray(refUrls)) {
      for (const u of refUrls) {
        const refKey = extractR2KeyFromUrl(env, typeof u === "string" ? u : u?.r2_url || u?.url);
        addRel(vKey, refKey, "reference_used", {
          project_id: v.project_id,
          shot_code: v.shot_code,
          variant_id: v.id,
        });
      }
    }
  }

  // 2. jobs -> take_of / derived_from / reference_used / frame_of
  for (const j of jobs) {
    const outKey = extractR2KeyFromUrl(env, j.output_r2_url);
    if (!outKey) continue;
    const outMeta = inferMediaMeta(outKey);
    const isVideo =
      outMeta.mediaType === "video" ||
      /i2v|video|aleph|kling|veo|seedance|luma|hailuo|sora|extend/i.test(String(j.job_type || ""));

    if (j.source_variant_id && variantById.has(j.source_variant_id)) {
      const srcKey = extractR2KeyFromUrl(env, variantById.get(j.source_variant_id).r2_url);
      addRel(outKey, srcKey, isVideo ? "take_of" : "derived_from", {
        project_id: j.project_id,
        shot_code: j.shot_code,
        job_id: j.id,
        engine: j.engine,
      });
    }

    const params = safeJsonParse(j.params_json, {});
    if (params && typeof params === "object") {
      const frameUrlFields = ["first_frame_url", "last_frame_url", "tail_image_url", "start_image_url", "end_image_url"];
      for (const f of frameUrlFields) {
        if (typeof params[f] === "string" && params[f]) {
          const fKey = extractR2KeyFromUrl(env, params[f]);
          addRel(fKey, outKey, "frame_of", { project_id: j.project_id, job_id: j.id, role: f });
        }
      }
      const refUrlFields = ["product_ref_url", "reference_image_url", "source_image_url", "video_url"];
      for (const f of refUrlFields) {
        if (typeof params[f] === "string" && params[f]) {
          const rKey = extractR2KeyFromUrl(env, params[f]);
          addRel(outKey, rKey, "reference_used", { project_id: j.project_id, job_id: j.id, role: f });
        }
      }
      for (const listField of ["ref_urls", "image_urls", "reference_images"]) {
        if (Array.isArray(params[listField])) {
          for (const item of params[listField]) {
            const rKey = extractR2KeyFromUrl(env, typeof item === "string" ? item : item?.url || item?.r2_url);
            addRel(outKey, rKey, "reference_used", { project_id: j.project_id, job_id: j.id, role: listField });
          }
        }
      }
    }
  }

  // 3. shots & projects -> locked_master
  for (const sh of shots) {
    const masterKey = lockedMasterByShot.get(sh.id);
    if (masterKey && sh.locked_video_job_id && jobById.has(sh.locked_video_job_id)) {
      const videoKey = extractR2KeyFromUrl(env, jobById.get(sh.locked_video_job_id).output_r2_url);
      addRel(videoKey, masterKey, "locked_master", {
        project_id: sh.project_id,
        shot_code: sh.code,
        job_id: sh.locked_video_job_id,
      });
    }
    if (masterKey && sh.product_ref_url) {
      const prodKey = extractR2KeyFromUrl(env, sh.product_ref_url);
      addRel(masterKey, prodKey, "reference_used", { project_id: sh.project_id, shot_code: sh.code });
    }
  }
  for (const p of projects) {
    const sheetKey = extractR2KeyFromUrl(env, p.sheet_r2_url);
    if (!sheetKey) continue;
    for (const v of variants) {
      if (v.project_id === p.id && v.status === "locked") {
        const vKey = extractR2KeyFromUrl(env, v.r2_url);
        addRel(sheetKey, vKey, "locked_master", { project_id: p.id, shot_code: v.shot_code });
      }
    }
  }

  // 4. canvas_nodes + canvas_edges -> frame_of / derived_from / reference_used / take_of
  const nodeKeyMap = new Map();
  for (const n of canvasNodes) {
    const cfg = safeJsonParse(n.config_json, {});
    let url = cfg.r2_url || cfg.video_url || cfg.image_url || cfg.thumbnail_url || "";
    if (!url && n.ref_id) {
      if (variantById.has(n.ref_id)) url = variantById.get(n.ref_id).r2_url;
      else if (jobById.has(n.ref_id)) url = jobById.get(n.ref_id).output_r2_url;
      else if (skuAssetById.has(n.ref_id)) url = skuAssetById.get(n.ref_id).r2_url;
      else if (modelByCode.has(n.ref_id)) url = modelByCode.get(n.ref_id).primary_r2_url;
    }
    const k = extractR2KeyFromUrl(env, url);
    if (k) nodeKeyMap.set(`${n.project_id}::${n.id}`, k);
  }
  for (const e of canvasEdges) {
    const srcKey = nodeKeyMap.get(`${e.project_id}::${e.source_node_id}`);
    const tgtKey = nodeKeyMap.get(`${e.project_id}::${e.target_node_id}`);
    if (!srcKey || !tgtKey) continue;
    if (e.edge_type === "first_frame" || e.edge_type === "last_frame") {
      addRel(srcKey, tgtKey, "frame_of", { project_id: e.project_id, edge_id: e.id, edge_type: e.edge_type });
    } else if (e.edge_type === "extend_from" || e.edge_type === "anchor_derive") {
      addRel(tgtKey, srcKey, "derived_from", { project_id: e.project_id, edge_id: e.id, edge_type: e.edge_type });
    } else if (e.edge_type === "product_ref") {
      addRel(tgtKey, srcKey, "reference_used", { project_id: e.project_id, edge_id: e.id, edge_type: e.edge_type });
    }
  }

  const stmts = [];
  for (const rel of relMap.values()) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO asset_relations (id, from_key, to_key, relation_type, meta_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET meta_json = excluded.meta_json`
      ).bind(rel.id, rel.from_key, rel.to_key, rel.relation_type, rel.meta_json, now)
    );
  }
  await runD1Batch(env, stmts, 80);
  return relMap.size;
}

/**
 * 扫描 R2 存储桶并与 D1 全部业务表执行全量分页 + D1 Batch 三态对账、失联检测、幽灵清理与血缘同步
 */
export async function reconcileAndIndexR2(env, prefix = "", opts = {}) {
  const pubBase = getR2PublicBase(env);
  const maxPages = Math.max(1, Number(opts.maxPages || 40));
  const scanStartIso = new Date().toISOString();
  const knownByUrl = new Map();

  const markKnown = (url, info = {}) => {
    if (!url || !String(url).startsWith("http")) return;
    const cleanUrl = String(url).split("?")[0];
    const prev = knownByUrl.get(cleanUrl) || {};
    const mergedLinkStatus =
      info.linkStatus === "linked" || prev.linkStatus === "linked"
        ? "linked"
        : info.linkStatus || prev.linkStatus || "cataloged";
    const mergedQc =
      info.qcStatus === "black_frame" || prev.qcStatus === "black_frame"
        ? "black_frame"
        : info.qcStatus === "warning" || prev.qcStatus === "warning"
          ? "warning"
          : info.qcStatus || prev.qcStatus || "";
    knownByUrl.set(cleanUrl, {
      skuId: info.skuId || prev.skuId || "",
      projectId: info.projectId || prev.projectId || "",
      notionPageId: info.notionPageId || prev.notionPageId || "",
      linkStatus: mergedLinkStatus,
      notes: info.notes || prev.notes || "",
      displayTitle: info.displayTitle || prev.displayTitle || "",
      assetKind:
        info.assetKind && info.assetKind !== "other"
          ? info.assetKind
          : prev.assetKind || "",
      shotCode: info.shotCode || prev.shotCode || "",
      version: info.version ?? prev.version ?? null,
      modelCode: info.modelCode || prev.modelCode || "",
      reviewStatus: info.reviewStatus || prev.reviewStatus || "",
      qcStatus: mergedQc,
      durationSec: Number(info.durationSec || prev.durationSec || 0),
      owner: info.owner || prev.owner || "",
    });
  };

  // 1. 收集 D1 内所有已注册 R2 引用
  const [skus, skuAssets, models, projects, shots, variants, jobs, notionAssets, notionRefs] = await Promise.all([
    env.DB.prepare("SELECT id, code, name_zh, cover_r2_url, notion_page_id FROM skus").all().then((r) => r.results || []).catch(() => []),
    env.DB.prepare("SELECT sku_id, asset_role, title, r2_url, orig_r2_url FROM sku_assets").all().then((r) => r.results || []).catch(() => []),
    env.DB.prepare("SELECT code, title, angles_json, primary_r2_url, notion_page_id FROM signed_models").all().then((r) => r.results || []).catch(() => []),
    env.DB.prepare("SELECT id, sku_id, title, model_id, sheet_r2_url, notion_page_id FROM projects").all().then((r) => r.results || []).catch(() => []),
    env.DB.prepare("SELECT id, project_id, code, product_ref_url FROM shots WHERE product_ref_url != ''").all().then((r) => r.results || []).catch(() => []),
    env.DB.prepare("SELECT id, project_id, sku_id, shot_code, version, r2_url, status, notion_asset_id, qc_status, created_by FROM variants").all().then((r) => r.results || []).catch(() => []),
    env.DB.prepare("SELECT id, project_id, shot_code, engine, output_r2_url, qc_status, actual_duration_sec, created_by FROM jobs WHERE output_r2_url != ''").all().then((r) => r.results || []).catch(() => []),
    env.DB.prepare("SELECT id, title, review_status, r2_url, sku_id, project_id FROM notion_assets WHERE r2_url != ''").all().then((r) => r.results || []).catch(() => []),
    env.DB.prepare("SELECT id, title, media_url, sku_id FROM notion_references WHERE media_url != ''").all().then((r) => r.results || []).catch(() => []),
  ]);

  const projectById = new Map(projects.map((p) => [p.id, p]));

  for (const s of skus) {
    markKnown(s.cover_r2_url, {
      skuId: s.id,
      notionPageId: s.notion_page_id,
      linkStatus: "linked",
      assetKind: "packshot",
      displayTitle: `${s.code} 主图 · ${s.name_zh}`,
      notes: `SKU 主图 · ${s.name_zh}`,
    });
  }
  for (const sa of skuAssets) {
    const isGlobalVi = sa.sku_id === "GLOBAL_VI";
    const kind = mapSkuAssetRoleToKind(sa.asset_role);
    markKnown(sa.r2_url, {
      skuId: isGlobalVi ? "" : sa.sku_id,
      linkStatus: isGlobalVi ? "cataloged" : "linked",
      assetKind: kind || (isGlobalVi ? "vi" : ""),
      displayTitle: sa.title || "",
      notes: `${isGlobalVi ? "品牌VI" : sa.sku_id} · ${sa.title}`,
    });
    if (sa.orig_r2_url) {
      markKnown(sa.orig_r2_url, {
        skuId: isGlobalVi ? "" : sa.sku_id,
        linkStatus: "cataloged",
        assetKind: kind || (isGlobalVi ? "vi" : ""),
        displayTitle: sa.title ? `${sa.title}（原稿）` : "",
        notes: `${sa.title}（白底原稿）`,
      });
    }
  }
  for (const m of models) {
    markKnown(m.primary_r2_url, {
      notionPageId: m.notion_page_id,
      linkStatus: "cataloged",
      assetKind: "model_ref",
      modelCode: m.code,
      displayTitle: `签约模特基准 · ${m.title}`,
      notes: `签约模特基准 · ${m.title}`,
    });
    const angles = safeJsonParse(m.angles_json, {});
    for (const [aKey, aVal] of Object.entries(angles || {})) {
      const u = typeof aVal === "string" ? aVal : aVal?.r2_url;
      markKnown(u, {
        notionPageId: m.notion_page_id,
        linkStatus: "cataloged",
        assetKind: "model_ref",
        modelCode: m.code,
        displayTitle: `签约模特 ${m.code} (${aKey})`,
        notes: `签约模特 ${m.code} (${aKey})`,
      });
    }
  }
  for (const p of projects) {
    if (p.sheet_r2_url) {
      markKnown(p.sheet_r2_url, {
        skuId: p.sku_id || "WS-LIP-001",
        projectId: p.id,
        notionPageId: p.notion_page_id,
        modelCode: p.model_id || "",
        linkStatus: "linked",
        assetKind: "master",
        displayTitle: `2×2 连续性审片总图 · ${p.id}`,
        notes: `2×2 连续性审片总图 · ${p.id}`,
      });
    }
  }
  for (const sh of shots) {
    const proj = projectById.get(sh.project_id);
    markKnown(sh.product_ref_url, {
      skuId: proj?.sku_id || "",
      projectId: sh.project_id,
      shotCode: sh.code,
      linkStatus: "linked",
      notes: `${sh.project_id} · ${sh.code} 产品参考图`,
    });
  }
  for (const v of variants) {
    const proj = projectById.get(v.project_id);
    markKnown(v.r2_url, {
      skuId: v.sku_id || proj?.sku_id || "WS-LIP-001",
      projectId: v.project_id,
      shotCode: v.shot_code,
      version: v.version,
      modelCode: proj?.model_id || "",
      notionPageId: v.notion_asset_id,
      linkStatus: "linked",
      reviewStatus: mapVariantStatusToReview(v.status),
      qcStatus: v.qc_status || "",
      owner: v.created_by || "",
      displayTitle: `${v.project_id} · ${v.shot_code} v${v.version}`,
      notes: `${v.project_id} · ${v.shot_code} v${v.version} (${v.status})`,
    });
  }
  for (const j of jobs) {
    const proj = projectById.get(j.project_id);
    markKnown(j.output_r2_url, {
      skuId: proj?.sku_id || "WS-LIP-001",
      projectId: j.project_id,
      shotCode: j.shot_code,
      modelCode: proj?.model_id || "",
      linkStatus: "linked",
      qcStatus: j.qc_status || "",
      durationSec: Number(j.actual_duration_sec || 0),
      owner: j.created_by || "",
      displayTitle: `${j.project_id} · ${j.shot_code} (${j.engine})`,
      notes: `${j.project_id} · ${j.shot_code} (${j.engine} 产物)`,
    });
  }
  for (const na of notionAssets) {
    markKnown(na.r2_url, {
      skuId: na.sku_id,
      projectId: na.project_id,
      notionPageId: na.id,
      reviewStatus: na.review_status || "",
      displayTitle: na.title || "",
      linkStatus: na.sku_id || na.project_id ? "linked" : "cataloged",
      notes: `Notion DB4 · ${na.title}`,
    });
  }
  for (const nr of notionRefs) {
    if (extractR2KeyFromUrl(env, nr.media_url)) {
      markKnown(nr.media_url, {
        skuId: nr.sku_id || "",
        displayTitle: nr.title || "",
        linkStatus: "cataloged",
        notes: `Notion 灵感参考 · ${nr.title}`,
      });
    }
  }

  let bucketScanned = 0;
  let truncated = false;
  let nextCursor = "";
  const seenBucketKeys = new Set();
  const upsertStmts = [];

  // 2. 全桶分页遍历 R2 ASSETS_BUCKET（最多 maxPages * 500 = 20,000 个对象）
  if (env.ASSETS_BUCKET) {
    let cursor = opts.cursor || undefined;
    for (let page = 0; page < maxPages; page++) {
      const listed = await env.ASSETS_BUCKET.list({
        prefix: prefix || undefined,
        limit: 500,
        cursor,
      });
      for (const obj of listed.objects || []) {
        bucketScanned++;
        seenBucketKeys.add(obj.key);
        const r2Url = `${pubBase}/${obj.key}`;
        const matched = knownByUrl.get(r2Url);
        upsertStmts.push(
          buildUpsertR2Statement(
            env,
            {
              r2Key: obj.key,
              r2Url,
              sizeBytes: obj.size || 0,
              etag: obj.etag || "",
              skuId: matched?.skuId || "",
              projectId: matched?.projectId || "",
              notionPageId: matched?.notionPageId || "",
              linkStatus: matched?.linkStatus || "orphan",
              notes: matched?.notes || "",
              displayTitle: matched?.displayTitle || "",
              assetKind: matched?.assetKind || "",
              shotCode: matched?.shotCode || "",
              version: matched?.version ?? null,
              modelCode: matched?.modelCode || "",
              reviewStatus: matched?.reviewStatus || "",
              qcStatus: matched?.qcStatus || "",
              durationSec: matched?.durationSec || 0,
              owner: matched?.owner || "",
              uploadedAt: obj.uploaded ? new Date(obj.uploaded).toISOString() : "",
              indexedAt: new Date().toISOString(),
              isMissing: 0,
            },
            { recalculateLinkStatus: true, hasQc: false, authoritativeUploadTime: true }
          )
        );
      }
      if (!listed.truncated) {
        truncated = false;
        nextCursor = "";
        break;
      }
      truncated = true;
      nextCursor = listed.cursor || "";
      cursor = listed.cursor;
    }
  }

  // 3. 对 DB 引用但未在本次 list 中出现的 URL：通过 head() 校验是否存在，不存在则标记 is_missing = 1
  let dbIndexed = 0;
  let missingMarked = 0;
  const unvisitedDbEntries = [];
  for (const [r2Url, info] of knownByUrl.entries()) {
    const key = extractR2KeyFromUrl(env, r2Url);
    if (!key) continue;
    if (prefix && !key.startsWith(prefix)) continue;
    if (seenBucketKeys.has(key)) continue;
    unvisitedDbEntries.push({ key, r2Url, info });
  }

  const headConcurrency = 10;
  for (let i = 0; i < unvisitedDbEntries.length; i += headConcurrency) {
    const slice = unvisitedDbEntries.slice(i, i + headConcurrency);
    const results = await Promise.all(
      slice.map(async (entry) => {
        if (env.ASSETS_BUCKET && typeof env.ASSETS_BUCKET.head === "function") {
          const headObj = await env.ASSETS_BUCKET.head(entry.key).catch(() => null);
          return { ...entry, headObj, checked: true };
        }
        return { ...entry, headObj: null, checked: false };
      })
    );
    for (const item of results) {
      dbIndexed++;
      const isMissing = item.checked && !item.headObj ? 1 : 0;
      if (isMissing) missingMarked++;
      upsertStmts.push(
        buildUpsertR2Statement(
          env,
          {
            r2Key: item.key,
            r2Url: item.r2Url,
            sizeBytes: item.headObj?.size || 0,
            etag: item.headObj?.etag || "",
            skuId: item.info.skuId,
            projectId: item.info.projectId,
            notionPageId: item.info.notionPageId,
            linkStatus: item.info.linkStatus,
            notes: item.info.notes,
            displayTitle: item.info.displayTitle,
            assetKind: item.info.assetKind,
            shotCode: item.info.shotCode,
            version: item.info.version,
            modelCode: item.info.modelCode,
            reviewStatus: item.info.reviewStatus,
            qcStatus: item.info.qcStatus,
            durationSec: item.info.durationSec,
            owner: item.info.owner,
            uploadedAt: item.headObj?.uploaded ? new Date(item.headObj.uploaded).toISOString() : "",
            indexedAt: new Date().toISOString(),
            isMissing,
          },
          { recalculateLinkStatus: true, hasQc: false, authoritativeUploadTime: Boolean(item.headObj?.uploaded) }
        )
      );
    }
  }

  await runD1Batch(env, upsertStmts, 80);

  // 4. 全桶完整扫描（无 prefix 且未截断）时清理已在 R2 物理删除的幽灵索引行
  let removedStale = 0;
  if (!prefix && !truncated && env.ASSETS_BUCKET) {
    const staleCountRow = await env.DB.prepare(
      "SELECT COUNT(*) AS c FROM r2_objects WHERE indexed_at < ? AND COALESCE(is_missing, 0) = 0"
    )
      .bind(scanStartIso)
      .first()
      .catch(() => ({ c: 0 }));
    const delRes = await env.DB.prepare(
      "DELETE FROM r2_objects WHERE indexed_at < ? AND COALESCE(is_missing, 0) = 0"
    )
      .bind(scanStartIso)
      .run()
      .catch(() => null);
    removedStale = Number(delRes?.meta?.changes ?? staleCountRow?.c ?? 0);
  }

  // 5. 自动同步资产血缘关系图
  const relationsSynced = await syncAssetRelationsFromDb(env);

  return {
    bucketScanned,
    dbIndexed,
    removedStale,
    missingMarked,
    relationsSynced,
    truncated,
    nextCursor,
  };
}

/**
 * 纯 SQL 驱动的类 Notion 全域资产台查询引擎（支持多维筛选、真实总数、分页、SQL 统计聚合与目录树、标签/血缘/Notion 状态挂载）
 */
export async function queryAssetsDam(
  env,
  {
    prefix = "",
    category = "",
    assetKind = "",
    assetKinds = [],
    mediaType = "",
    linkStatus = "",
    skuId = "",
    projectId = "",
    shotCode = "",
    modelCode = "",
    reviewStatus = "",
    qcStatus = "",
    qcStatusNot = "",
    manualOverride = undefined,
    tagId = "",
    eliminatedModelHit = false,
    includeDrafts = true,
    search = "",
    sort = "uploaded_at_desc",
    limit = 24,
    offset = 0,
  } = {}
) {
  const countRow = await env.DB.prepare("SELECT COUNT(*) AS c FROM r2_objects").first().catch(() => ({ c: 0 }));
  if (!countRow || Number(countRow.c) === 0) {
    await reconcileAndIndexR2(env, "");
  }

  const whereClauses = [];
  const bindings = [];

  const normalizedPrefix = String(prefix || "");
  if (
    !includeDrafts &&
    !normalizedPrefix.startsWith("drafts/") &&
    !normalizedPrefix.startsWith("archive/trash/")
  ) {
    whereClauses.push("r.r2_key NOT LIKE 'drafts/%' AND r.r2_key NOT LIKE 'archive/trash/%'");
  }

  if (normalizedPrefix) {
    whereClauses.push("r.r2_key LIKE ? ESCAPE '\\'");
    bindings.push(`${escapeLike(normalizedPrefix)}%`);
  }
  if (category) {
    whereClauses.push("r.category = ?");
    bindings.push(category);
  }
  if (assetKind) {
    whereClauses.push("r.asset_kind = ?");
    bindings.push(assetKind);
  }
  const normalizedKinds = (Array.isArray(assetKinds) ? assetKinds : String(assetKinds || "").split(","))
    .map((k) => String(k || "").trim())
    .filter(Boolean);
  if (normalizedKinds.length > 0) {
    whereClauses.push(`r.asset_kind IN (${normalizedKinds.map(() => "?").join(",")})`);
    bindings.push(...normalizedKinds);
  }
  if (mediaType) {
    whereClauses.push("r.media_type = ?");
    bindings.push(mediaType);
  }
  if (linkStatus) {
    whereClauses.push("r.link_status = ?");
    bindings.push(linkStatus);
  }
  if (skuId && skuId !== "ALL") {
    whereClauses.push("r.sku_id = ?");
    bindings.push(skuId);
  }
  if (projectId && projectId !== "ALL") {
    whereClauses.push("r.project_id = ?");
    bindings.push(projectId);
  }
  if (shotCode) {
    whereClauses.push("r.shot_code = ?");
    bindings.push(shotCode);
  }
  if (modelCode) {
    whereClauses.push("r.model_code = ?");
    bindings.push(modelCode);
  }
  if (reviewStatus) {
    whereClauses.push("r.review_status = ?");
    bindings.push(reviewStatus);
  }
  if (qcStatus) {
    whereClauses.push("COALESCE(NULLIF(r.qc_status, ''), 'ok') = ?");
    bindings.push(qcStatus);
  }
  if (qcStatusNot) {
    whereClauses.push("COALESCE(NULLIF(r.qc_status, ''), 'ok') != ?");
    bindings.push(qcStatusNot);
  }
  if (manualOverride !== undefined && manualOverride !== "" && manualOverride !== null) {
    const moVal =
      manualOverride === true || manualOverride === 1 || manualOverride === "1" || manualOverride === "true" ? 1 : 0;
    whereClauses.push("COALESCE(r.manual_override, 0) = ?");
    bindings.push(moVal);
  }
  if (tagId) {
    whereClauses.push(
      "EXISTS (SELECT 1 FROM asset_tag_links tl WHERE tl.r2_key = r.r2_key AND tl.tag_id = ?)"
    );
    bindings.push(tagId);
  }
  if (eliminatedModelHit === true || eliminatedModelHit === 1 || eliminatedModelHit === "true" || eliminatedModelHit === "1") {
    const emChecks = ELIMINATED_MODELS.map(
      () =>
        "(r.model_code = ? OR r.r2_key LIKE ? OR COALESCE(r.notes,'') LIKE ? OR COALESCE(r.display_title,'') LIKE ?)"
    );
    whereClauses.push(`(${emChecks.join(" OR ")})`);
    for (const em of ELIMINATED_MODELS) {
      const pattern = `%${em}%`;
      bindings.push(em, pattern, pattern, pattern);
    }
  }
  const q = String(search || "").trim().toLowerCase();
  if (q) {
    const likeQ = `%${escapeLike(q)}%`;
    whereClauses.push(
      `(LOWER(r.r2_key) LIKE ? ESCAPE '\\'
        OR LOWER(COALESCE(r.display_title, '')) LIKE ? ESCAPE '\\'
        OR LOWER(COALESCE(r.notes, '')) LIKE ? ESCAPE '\\'
        OR LOWER(COALESCE(r.sku_id, '')) LIKE ? ESCAPE '\\'
        OR LOWER(COALESCE(r.project_id, '')) LIKE ? ESCAPE '\\'
        OR LOWER(COALESCE(r.shot_code, '')) LIKE ? ESCAPE '\\'
        OR LOWER(COALESCE(r.model_code, '')) LIKE ? ESCAPE '\\'
        OR EXISTS (
          SELECT 1 FROM asset_tag_links tl
          JOIN asset_tags t ON t.id = tl.tag_id
          WHERE tl.r2_key = r.r2_key AND LOWER(t.name) LIKE ? ESCAPE '\\'
        ))`
    );
    bindings.push(likeQ, likeQ, likeQ, likeQ, likeQ, likeQ, likeQ, likeQ);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";

  const sortMap = {
    uploaded_at_desc: "ORDER BY COALESCE(NULLIF(r.uploaded_at, ''), r.indexed_at) DESC, r.r2_key ASC",
    uploaded_at_asc: "ORDER BY COALESCE(NULLIF(r.uploaded_at, ''), r.indexed_at) ASC, r.r2_key ASC",
    updated_at_desc: "ORDER BY COALESCE(NULLIF(r.updated_at, ''), r.indexed_at) DESC, r.r2_key ASC",
    size_desc: "ORDER BY r.size_bytes DESC, r.r2_key ASC",
    size_bytes_desc: "ORDER BY r.size_bytes DESC, r.r2_key ASC",
    size_asc: "ORDER BY r.size_bytes ASC, r.r2_key ASC",
    size_bytes_asc: "ORDER BY r.size_bytes ASC, r.r2_key ASC",
    key_asc: "ORDER BY r.r2_key ASC",
    name_asc: "ORDER BY r.r2_key ASC",
    key_desc: "ORDER BY r.r2_key DESC",
    name_desc: "ORDER BY r.r2_key DESC",
    qc_first:
      "ORDER BY CASE WHEN r.qc_status = 'black_frame' THEN 0 WHEN r.qc_status = 'warning' THEN 1 ELSE 2 END ASC, COALESCE(NULLIF(r.uploaded_at, ''), r.indexed_at) DESC",
  };
  const orderSql = sortMap[sort] || sortMap.uploaded_at_desc;
  const safeLimit = Math.min(Math.max(Number(limit) || 24, 1), 500);
  const safeOffset = Math.max(Number(offset) || 0, 0);

  const [
    totalRow,
    pageRows,
    statsRow,
    topFolders,
    subFolders,
    collectionsRaw,
    viewsRaw,
    tagsRaw,
    rulesRaw,
  ] = await Promise.all([
    env.DB.prepare(`SELECT COUNT(*) AS total FROM r2_objects r ${whereSql}`)
      .bind(...bindings)
      .first()
      .catch(() => ({ total: 0 })),
    env.DB.prepare(`SELECT r.* FROM r2_objects r ${whereSql} ${orderSql} LIMIT ? OFFSET ?`)
      .bind(...bindings, safeLimit, safeOffset)
      .all()
      .then((r) => r.results || [])
      .catch(() => []),
    env.DB.prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN link_status = 'linked' THEN 1 ELSE 0 END) AS linked,
         SUM(CASE WHEN link_status = 'cataloged' THEN 1 ELSE 0 END) AS cataloged,
         SUM(CASE WHEN link_status NOT IN ('linked', 'cataloged') THEN 1 ELSE 0 END) AS orphan,
         SUM(CASE WHEN qc_status = 'black_frame' THEN 1 ELSE 0 END) AS black_frame,
         SUM(CASE WHEN COALESCE(is_missing, 0) = 1 THEN 1 ELSE 0 END) AS missing,
         SUM(CASE WHEN media_type = 'image' THEN 1 ELSE 0 END) AS image,
         SUM(CASE WHEN media_type = 'video' THEN 1 ELSE 0 END) AS video,
         SUM(CASE WHEN media_type = 'audio' THEN 1 ELSE 0 END) AS audio,
         COALESCE(SUM(COALESCE(size_bytes, 0)), 0) AS totalBytes
       FROM r2_objects`
    )
      .first()
      .catch(() => ({})),
    env.DB.prepare(
      `SELECT
         CASE WHEN INSTR(r2_key, '/') > 0 THEN SUBSTR(r2_key, 1, INSTR(r2_key, '/')) ELSE '(根目录)' END AS folder,
         COUNT(*) AS count
       FROM r2_objects
       GROUP BY folder`
    )
      .all()
      .then((r) => r.results || [])
      .catch(() => []),
    env.DB.prepare(
      `SELECT
         SUBSTR(r2_key, 1, INSTR(r2_key, '/') + INSTR(SUBSTR(r2_key, INSTR(r2_key, '/') + 1), '/')) AS folder,
         COUNT(*) AS count
       FROM r2_objects
       WHERE INSTR(r2_key, '/') > 0
         AND INSTR(SUBSTR(r2_key, INSTR(r2_key, '/') + 1), '/') > 0
       GROUP BY folder`
    )
      .all()
      .then((r) => r.results || [])
      .catch(() => []),
    env.DB.prepare("SELECT * FROM asset_collections ORDER BY sort_order ASC, created_at ASC")
      .all()
      .then((r) => r.results || [])
      .catch(() => []),
    env.DB.prepare("SELECT * FROM asset_views ORDER BY created_at ASC")
      .all()
      .then((r) => r.results || [])
      .catch(() => []),
    env.DB.prepare(
      `SELECT t.*, COUNT(tl.r2_key) AS asset_count
       FROM asset_tags t
       LEFT JOIN asset_tag_links tl ON tl.tag_id = t.id
       GROUP BY t.id
       ORDER BY t.created_at ASC`
    )
      .all()
      .then((r) => r.results || [])
      .catch(() => []),
    env.DB.prepare("SELECT * FROM asset_rules ORDER BY sort_order ASC, created_at ASC")
      .all()
      .then((r) => r.results || [])
      .catch(() => []),
  ]);

  const stats = {
    total: Number(statsRow?.total || 0),
    linked: Number(statsRow?.linked || 0),
    cataloged: Number(statsRow?.cataloged || 0),
    orphan: Number(statsRow?.orphan || 0),
    black_frame: Number(statsRow?.black_frame || 0),
    missing: Number(statsRow?.missing || 0),
    image: Number(statsRow?.image || 0),
    video: Number(statsRow?.video || 0),
    audio: Number(statsRow?.audio || 0),
    totalBytes: Number(statsRow?.totalBytes || 0),
  };

  const folderMap = new Map();
  for (const f of [...topFolders, ...subFolders]) {
    if (!f?.folder) continue;
    folderMap.set(f.folder, Number(f.count || 0));
  }
  const folders = Array.from(folderMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([folder, count]) => ({ folder, count }));

  // 为当前页资产批量挂载 tags、relation_count、Notion DB4 审片信息
  const pageKeys = pageRows.map((r) => r.r2_key);
  const pageUrls = pageRows.map((r) => r.r2_url).filter(Boolean);
  const pageNotionIds = pageRows.map((r) => r.notion_page_id).filter(Boolean);

  const tagsByKey = new Map();
  const relCountByKey = new Map();
  const notionById = new Map();
  const notionByUrl = new Map();

  if (pageKeys.length > 0) {
    const [tagRows, relRows, notionByIdRows, notionByUrlRows] = await Promise.all([
      queryInChunks(pageKeys, 40, (chunk) =>
        env.DB.prepare(
          `SELECT tl.r2_key, t.id, t.name, t.color
           FROM asset_tag_links tl
           JOIN asset_tags t ON t.id = tl.tag_id
           WHERE tl.r2_key IN (${chunk.map(() => "?").join(",")})
           ORDER BY t.name ASC`
        )
          .bind(...chunk)
          .all()
          .then((r) => r.results || [])
          .catch(() => [])
      ),
      queryInChunks(pageKeys, 40, (chunk) =>
        env.DB.prepare(
          `SELECT k AS r2_key, COUNT(*) AS cnt FROM (
             SELECT from_key AS k FROM asset_relations WHERE from_key IN (${chunk.map(() => "?").join(",")})
             UNION ALL
             SELECT to_key AS k FROM asset_relations WHERE to_key IN (${chunk.map(() => "?").join(",")})
           ) GROUP BY k`
        )
          .bind(...chunk, ...chunk)
          .all()
          .then((r) => r.results || [])
          .catch(() => [])
      ),
      queryInChunks(pageNotionIds, 40, (chunk) =>
        env.DB.prepare(
          `SELECT id, review_status, notion_url, r2_url FROM notion_assets WHERE id IN (${chunk.map(() => "?").join(",")})`
        )
          .bind(...chunk)
          .all()
          .then((r) => r.results || [])
          .catch(() => [])
      ),
      queryInChunks(pageUrls, 40, (chunk) =>
        env.DB.prepare(
          `SELECT id, review_status, notion_url, r2_url FROM notion_assets WHERE r2_url IN (${chunk.map(() => "?").join(",")})`
        )
          .bind(...chunk)
          .all()
          .then((r) => r.results || [])
          .catch(() => [])
      ),
    ]);

    for (const tr of tagRows) {
      const arr = tagsByKey.get(tr.r2_key) || [];
      arr.push({ id: tr.id, name: tr.name, color: tr.color });
      tagsByKey.set(tr.r2_key, arr);
    }
    for (const rr of relRows) {
      relCountByKey.set(rr.r2_key, (relCountByKey.get(rr.r2_key) || 0) + Number(rr.cnt || 0));
    }
    for (const na of [...notionByIdRows, ...notionByUrlRows]) {
      if (na.id) notionById.set(na.id, na);
      if (na.r2_url) notionByUrl.set(na.r2_url, na);
    }
  }

  const objects = pageRows.map((row) => {
    const na = (row.notion_page_id && notionById.get(row.notion_page_id)) || notionByUrl.get(row.r2_url) || null;
    const hay = `${row.model_code || ""} ${row.r2_key || ""} ${row.notes || ""} ${row.display_title || ""}`;
    const hasEliminatedModel = ELIMINATED_MODELS.some((em) => hay.includes(em));
    return {
      ...row,
      tags: tagsByKey.get(row.r2_key) || [],
      relation_count: relCountByKey.get(row.r2_key) || 0,
      notion_review_status: na?.review_status || "",
      notion_url: na?.notion_url || "",
      eliminated_model_hit: hasEliminatedModel,
    };
  });

  const total = Number(totalRow?.total || 0);
  const collections = collectionsRaw.map((c) => ({
    ...c,
    filter: safeJsonParse(c.filter_json, {}),
  }));
  const views = viewsRaw.map((v) => ({
    ...v,
    config: safeJsonParse(v.config_json, {}),
  }));
  const rules = rulesRaw.map((r) => ({
    ...r,
    match: safeJsonParse(r.match_json, {}),
    action: safeJsonParse(r.action_json, {}),
  }));

  return {
    stats,
    folders,
    objects,
    items: objects,
    total,
    limit: safeLimit,
    offset: safeOffset,
    hasMore: safeOffset + objects.length < total,
    collections,
    views,
    tags: tagsRaw,
    rules,
  };
}

/**
 * 向后兼容包装器：保留 queryR2Explorer 导出签名并直接复用 queryAssetsDam
 */
export async function queryR2Explorer(env, opts = {}) {
  return queryAssetsDam(env, opts);
}

/**
 * Notion Side-Peek 资产详情抽屉聚合查询（元数据 + 标签 + 上下游血缘 + Notion DB4 + Variant + Job + 过程日志）
 */
export async function getAssetDetail(env, r2Key) {
  if (!env?.DB || !r2Key) {
    return {
      asset: null,
      tags: [],
      upstream: [],
      downstream: [],
      notionAsset: null,
      variant: null,
      job: null,
      activityLogs: [],
    };
  }

  const asset = await env.DB.prepare("SELECT * FROM r2_objects WHERE r2_key = ?")
    .bind(r2Key)
    .first()
    .catch(() => null);

  if (!asset) {
    return {
      asset: null,
      tags: [],
      upstream: [],
      downstream: [],
      notionAsset: null,
      variant: null,
      job: null,
      activityLogs: [],
    };
  }

  const [tags, upstream, downstream, variant, job] = await Promise.all([
    env.DB.prepare(
      `SELECT t.* FROM asset_tag_links tl
       JOIN asset_tags t ON t.id = tl.tag_id
       WHERE tl.r2_key = ?
       ORDER BY t.name ASC`
    )
      .bind(r2Key)
      .all()
      .then((r) => r.results || [])
      .catch(() => []),
    env.DB.prepare(
      `SELECT rel.*, o.r2_url AS target_r2_url, o.display_title AS target_title,
              o.asset_kind AS target_asset_kind, o.media_type AS target_media_type,
              o.qc_status AS target_qc_status, o.shot_code AS target_shot_code
       FROM asset_relations rel
       LEFT JOIN r2_objects o ON o.r2_key = rel.to_key
       WHERE rel.from_key = ?
       ORDER BY rel.created_at DESC`
    )
      .bind(r2Key)
      .all()
      .then((r) => r.results || [])
      .catch(() => []),
    env.DB.prepare(
      `SELECT rel.*, o.r2_url AS source_r2_url, o.display_title AS source_title,
              o.asset_kind AS source_asset_kind, o.media_type AS source_media_type,
              o.qc_status AS source_qc_status, o.shot_code AS source_shot_code
       FROM asset_relations rel
       LEFT JOIN r2_objects o ON o.r2_key = rel.from_key
       WHERE rel.to_key = ?
       ORDER BY rel.created_at DESC`
    )
      .bind(r2Key)
      .all()
      .then((r) => r.results || [])
      .catch(() => []),
    env.DB.prepare("SELECT * FROM variants WHERE r2_url = ? ORDER BY created_at DESC LIMIT 1")
      .bind(asset.r2_url)
      .first()
      .catch(() => null),
    env.DB.prepare("SELECT * FROM jobs WHERE output_r2_url = ? ORDER BY created_at DESC LIMIT 1")
      .bind(asset.r2_url)
      .first()
      .catch(() => null),
  ]);

  let notionAsset = null;
  if (asset.notion_page_id) {
    notionAsset = await env.DB.prepare("SELECT * FROM notion_assets WHERE id = ?")
      .bind(asset.notion_page_id)
      .first()
      .catch(() => null);
  }
  if (!notionAsset && asset.r2_url) {
    notionAsset = await env.DB.prepare("SELECT * FROM notion_assets WHERE r2_url = ? ORDER BY updated_at DESC LIMIT 1")
      .bind(asset.r2_url)
      .first()
      .catch(() => null);
  }

  const targetIds = [r2Key, variant?.id, job?.id].filter(Boolean);
  let activityLogs = [];
  if (targetIds.length > 0) {
    activityLogs = await env.DB.prepare(
      `SELECT * FROM activity_logs
       WHERE target_id IN (${targetIds.map(() => "?").join(",")})
       ORDER BY created_at DESC
       LIMIT 30`
    )
      .bind(...targetIds)
      .all()
      .then((r) => r.results || [])
      .catch(() => []);
  }

  return {
    asset: {
      ...asset,
      qc_detail: safeJsonParse(asset.qc_detail_json, {}),
      notion_review_status: notionAsset?.review_status || "",
      notion_url: notionAsset?.notion_url || "",
    },
    tags,
    upstream,
    downstream,
    notionAsset,
    variant,
    job,
    activityLogs,
  };
}

async function fetchAssetSnapshots(env, keys) {
  const uniqueKeys = Array.from(new Set((keys || []).map((k) => String(k || "").trim()).filter(Boolean)));
  if (uniqueKeys.length === 0) return [];
  const [rows, tagRows] = await Promise.all([
    queryInChunks(uniqueKeys, 40, (chunk) =>
      env.DB.prepare(`SELECT * FROM r2_objects WHERE r2_key IN (${chunk.map(() => "?").join(",")})`)
        .bind(...chunk)
        .all()
        .then((r) => r.results || [])
        .catch(() => [])
    ),
    queryInChunks(uniqueKeys, 40, (chunk) =>
      env.DB.prepare(`SELECT r2_key, tag_id FROM asset_tag_links WHERE r2_key IN (${chunk.map(() => "?").join(",")})`)
        .bind(...chunk)
        .all()
        .then((r) => r.results || [])
        .catch(() => [])
    ),
  ]);
  const tagMap = new Map();
  for (const tr of tagRows) {
    const arr = tagMap.get(tr.r2_key) || [];
    arr.push(tr.tag_id);
    tagMap.set(tr.r2_key, arr);
  }
  return rows.map((r) => ({
    r2_key: r.r2_key,
    r2_url: r.r2_url,
    sku_id: r.sku_id || "",
    project_id: r.project_id || "",
    asset_kind: r.asset_kind || "other",
    review_status: r.review_status || "待筛选",
    display_title: r.display_title || "",
    notes: r.notes || "",
    link_status: r.link_status || "orphan",
    shot_code: r.shot_code || "",
    model_code: r.model_code || "",
    manual_override: Number(r.manual_override || 0),
    tag_ids: tagMap.get(r.r2_key) || [],
  }));
}

/**
 * 批量修改资产属性与标签（全量 Batch 写入 + 可撤销审计日志）
 */
export async function batchUpdateAssets(env, { keys = [], patch = {}, actor = "chris" } = {}) {
  const snapshots = await fetchAssetSnapshots(env, keys);
  if (snapshots.length === 0) {
    return { ok: true, updated: 0, audit_id: "" };
  }

  const now = new Date().toISOString();
  const auditId = `aud_${crypto.randomUUID().slice(0, 12)}`;
  const stmts = [];

  const editableCols = [
    "sku_id",
    "project_id",
    "asset_kind",
    "review_status",
    "display_title",
    "notes",
    "manual_override",
    "shot_code",
    "model_code",
    "link_status",
  ];
  const setParts = [];
  const colValues = [];
  for (const col of editableCols) {
    if (patch[col] !== undefined) {
      setParts.push(`${col} = ?`);
      colValues.push(col === "manual_override" ? (patch[col] ? 1 : 0) : patch[col]);
    }
  }
  if (setParts.length > 0) {
    setParts.push("updated_at = ?");
    colValues.push(now);
    const updateSql = `UPDATE r2_objects SET ${setParts.join(", ")} WHERE r2_key = ?`;
    for (const snap of snapshots) {
      stmts.push(env.DB.prepare(updateSql).bind(...colValues, snap.r2_key));
    }
  }

  const addTags = Array.isArray(patch.add_tags) ? patch.add_tags.filter(Boolean) : [];
  const removeTags = Array.isArray(patch.remove_tags) ? patch.remove_tags.filter(Boolean) : [];

  for (const snap of snapshots) {
    for (const tid of addTags) {
      stmts.push(
        env.DB.prepare("INSERT OR IGNORE INTO asset_tag_links (r2_key, tag_id, created_at) VALUES (?, ?, ?)")
          .bind(snap.r2_key, tid, now)
      );
    }
    for (const tid of removeTags) {
      stmts.push(
        env.DB.prepare("DELETE FROM asset_tag_links WHERE r2_key = ? AND tag_id = ?")
          .bind(snap.r2_key, tid)
      );
    }
  }

  stmts.push(
    env.DB.prepare(
      `INSERT INTO asset_audit_log (id, actor, action_type, affected_keys_json, prev_snapshot_json, next_patch_json, undone, created_at)
       VALUES (?, ?, 'batch_update', ?, ?, ?, 0, ?)`
    ).bind(
      auditId,
      actor || "chris",
      JSON.stringify(snapshots.map((s) => s.r2_key)),
      JSON.stringify(snapshots),
      JSON.stringify(patch),
      now
    )
  );

  await runD1Batch(env, stmts, 80);
  return { ok: true, updated: snapshots.length, audit_id: auditId };
}

/**
 * 撤销批量操作审计记录（恢复 r2_objects 字段、标签绑定并回滚 claim_batch 新增的 sku_assets）
 */
export async function undoAssetAudit(env, auditId, actor = "chris") {
  if (!env?.DB || !auditId) {
    return { ok: false, error: "缺少 audit_id", restored: 0 };
  }
  const row = await env.DB.prepare("SELECT * FROM asset_audit_log WHERE id = ? AND undone = 0")
    .bind(auditId)
    .first()
    .catch(() => null);
  if (!row) {
    return { ok: false, error: "未找到可撤销的审计记录或该操作已撤销", restored: 0 };
  }

  const snapshots = safeJsonParse(row.prev_snapshot_json, []);
  const nextPatch = safeJsonParse(row.next_patch_json, {});
  const now = new Date().toISOString();
  const stmts = [];

  for (const snap of snapshots) {
    if (!snap?.r2_key) continue;
    stmts.push(
      env.DB.prepare(
        `UPDATE r2_objects
         SET sku_id = ?, project_id = ?, asset_kind = ?, review_status = ?,
             display_title = ?, notes = ?, link_status = ?, shot_code = ?,
             model_code = ?, manual_override = ?, updated_at = ?
         WHERE r2_key = ?`
      ).bind(
        snap.sku_id ?? "",
        snap.project_id ?? "",
        snap.asset_kind ?? "other",
        snap.review_status ?? "待筛选",
        snap.display_title ?? "",
        snap.notes ?? "",
        snap.link_status ?? "orphan",
        snap.shot_code ?? "",
        snap.model_code ?? "",
        Number(snap.manual_override || 0),
        now,
        snap.r2_key
      )
    );
    if (Array.isArray(snap.tag_ids)) {
      stmts.push(env.DB.prepare("DELETE FROM asset_tag_links WHERE r2_key = ?").bind(snap.r2_key));
      for (const tid of snap.tag_ids) {
        stmts.push(
          env.DB.prepare("INSERT OR IGNORE INTO asset_tag_links (r2_key, tag_id, created_at) VALUES (?, ?, ?)")
            .bind(snap.r2_key, tid, now)
        );
      }
    }
  }

  if (Array.isArray(nextPatch?.created_sku_asset_ids)) {
    for (const saId of nextPatch.created_sku_asset_ids) {
      if (saId) {
        stmts.push(env.DB.prepare("DELETE FROM sku_assets WHERE id = ?").bind(saId));
      }
    }
  }

  stmts.push(env.DB.prepare("UPDATE asset_audit_log SET undone = 1 WHERE id = ?").bind(auditId));
  await runD1Batch(env, stmts, 80);

  return { ok: true, restored: snapshots.length, audit_id: auditId, undone_by: actor };
}

/**
 * 批量认领资产归属 SKU，并可选去重绑定至 sku_assets（写入可撤销审计）
 */
export async function claimBatchAssets(
  env,
  { keys = [], skuId, assetKind = "packshot", displayTitle = "", bindAsSkuAsset = false, actor = "chris" } = {}
) {
  if (!skuId) {
    return { ok: false, error: "请选择要认领归属的目标 SKU", claimed: 0, skippedDuplicates: 0, audit_id: "" };
  }
  const snapshots = await fetchAssetSnapshots(env, keys);
  if (snapshots.length === 0) {
    return { ok: true, claimed: 0, skippedDuplicates: 0, audit_id: "" };
  }

  const now = new Date().toISOString();
  const auditId = `aud_${crypto.randomUUID().slice(0, 12)}`;
  const stmts = [];
  let skippedDuplicates = 0;
  const createdSkuAssetIds = [];

  let existingSkuUrls = new Set();
  if (bindAsSkuAsset) {
    const existingRows = await env.DB.prepare("SELECT r2_url FROM sku_assets WHERE sku_id = ?")
      .bind(skuId)
      .all()
      .then((r) => r.results || [])
      .catch(() => []);
    existingSkuUrls = new Set(existingRows.map((r) => r.r2_url));
  }

  const resolvedRole =
    typeof bindAsSkuAsset === "string" && bindAsSkuAsset.trim()
      ? bindAsSkuAsset.trim()
      : assetKind === "vi"
        ? "brand_vi"
        : assetKind || "packshot";

  for (const snap of snapshots) {
    const nextTitle = displayTitle || snap.display_title || snap.r2_key.split("/").pop() || "";
    stmts.push(
      env.DB.prepare(
        `UPDATE r2_objects
         SET sku_id = ?, asset_kind = ?, link_status = 'linked', display_title = ?, updated_at = ?
         WHERE r2_key = ?`
      ).bind(skuId, assetKind || "packshot", nextTitle, now, snap.r2_key)
    );

    if (bindAsSkuAsset && snap.r2_url) {
      if (existingSkuUrls.has(snap.r2_url)) {
        skippedDuplicates++;
      } else {
        existingSkuUrls.add(snap.r2_url);
        const saId = `sa_${crypto.randomUUID().slice(0, 10)}`;
        createdSkuAssetIds.push(saId);
        stmts.push(
          env.DB.prepare(
            `INSERT INTO sku_assets (id, sku_id, asset_role, sub_key, title, usage_note, r2_url, orig_r2_url, sort_order, created_at)
             VALUES (?, ?, ?, '', ?, '从 R2 资产台批量认领绑定', ?, '', 99, ?)`
          ).bind(saId, skuId, resolvedRole, nextTitle, snap.r2_url, now)
        );
      }
    }
  }

  stmts.push(
    env.DB.prepare(
      `INSERT INTO asset_audit_log (id, actor, action_type, affected_keys_json, prev_snapshot_json, next_patch_json, undone, created_at)
       VALUES (?, ?, 'claim_batch', ?, ?, ?, 0, ?)`
    ).bind(
      auditId,
      actor || "chris",
      JSON.stringify(snapshots.map((s) => s.r2_key)),
      JSON.stringify(snapshots),
      JSON.stringify({ skuId, assetKind, displayTitle, bindAsSkuAsset, created_sku_asset_ids: createdSkuAssetIds }),
      now
    )
  );

  await runD1Batch(env, stmts, 80);
  return { ok: true, claimed: snapshots.length, skippedDuplicates, audit_id: auditId };
}

/**
 * 演练或正式应用自动归类规则（asset_rules），支持 dryRun 预览差异与正式 Batch 应用 + 可撤销审计
 */
export async function previewOrApplyAssetRules(env, { dryRun = true, actor = "chris" } = {}) {
  const [rules, allAssets, allTagLinks] = await Promise.all([
    env.DB.prepare("SELECT * FROM asset_rules WHERE enabled = 1 ORDER BY sort_order ASC, created_at ASC")
      .all()
      .then((r) => r.results || [])
      .catch(() => []),
    env.DB.prepare("SELECT * FROM r2_objects").all().then((r) => r.results || []).catch(() => []),
    env.DB.prepare("SELECT r2_key, tag_id FROM asset_tag_links").all().then((r) => r.results || []).catch(() => []),
  ]);

  const tagSetByKey = new Map();
  for (const tl of allTagLinks) {
    let set = tagSetByKey.get(tl.r2_key);
    if (!set) {
      set = new Set();
      tagSetByKey.set(tl.r2_key, set);
    }
    set.add(tl.tag_id);
  }

  const parsedRules = rules.map((r) => {
    const match = safeJsonParse(r.match_json, {});
    const action = safeJsonParse(r.action_json, {});
    let compiledRegex = null;
    if (match.path_regex) {
      try {
        compiledRegex = new RegExp(match.path_regex, "i");
      } catch {
        compiledRegex = null;
      }
    }
    return { ...r, match, action, compiledRegex };
  });

  const candidates = [];
  for (const row of allAssets) {
    const existingTags = tagSetByKey.get(row.r2_key) || new Set();
    const nextState = {
      sku_id: row.sku_id || "",
      project_id: row.project_id || "",
      asset_kind: row.asset_kind || "other",
      review_status: row.review_status || "待筛选",
      shot_code: row.shot_code || "",
      display_title: row.display_title || "",
    };
    const addTags = new Set();
    const matchedRuleNames = [];

    for (const rule of parsedRules) {
      const m = rule.match || {};
      let regexMatch = null;
      if (m.path_regex) {
        if (!rule.compiledRegex) continue;
        regexMatch = String(row.r2_key || "").match(rule.compiledRegex);
        if (!regexMatch) continue;
      }
      if (m.path_contains) {
        const needles = Array.isArray(m.path_contains) ? m.path_contains : [m.path_contains];
        const lowerKey = String(row.r2_key || "").toLowerCase();
        if (!needles.every((n) => lowerKey.includes(String(n || "").toLowerCase()))) continue;
      }
      if (m.qc_status && String(row.qc_status || "ok") !== m.qc_status) continue;
      if (m.media_type && String(row.media_type || "") !== m.media_type) continue;
      if (m.category && String(row.category || "") !== m.category) continue;
      if (m.link_status && String(row.link_status || "") !== m.link_status) continue;
      if (m.asset_kind && String(row.asset_kind || "") !== m.asset_kind) continue;
      if (m.sku_id && String(row.sku_id || "") !== m.sku_id) continue;

      const isManualLocked = Number(row.manual_override || 0) === 1;
      const act = rule.action || {};

      if (!isManualLocked) {
        if (act.asset_kind) nextState.asset_kind = act.asset_kind;
        if (act.review_status) nextState.review_status = act.review_status;
        if (act.sku_id) nextState.sku_id = act.sku_id;
        if (act.project_id) nextState.project_id = act.project_id;
        if (act.project_from_group && regexMatch?.[Number(act.project_from_group)]) {
          nextState.project_id = regexMatch[Number(act.project_from_group)];
        }
        if (act.sku_from_group && regexMatch?.[Number(act.sku_from_group)]) {
          nextState.sku_id = regexMatch[Number(act.sku_from_group)].toUpperCase();
        }
        if (act.shot_from_group && regexMatch?.[Number(act.shot_from_group)]) {
          nextState.shot_code = regexMatch[Number(act.shot_from_group)].toUpperCase();
        }
      }

      if (act.add_tag && !existingTags.has(act.add_tag)) addTags.add(act.add_tag);
      if (Array.isArray(act.add_tags)) {
        for (const t of act.add_tags) {
          if (t && !existingTags.has(t)) addTags.add(t);
        }
      }
      matchedRuleNames.push(rule.name);
    }

    if (matchedRuleNames.length === 0) continue;

    const changedFields = {};
    for (const field of ["sku_id", "project_id", "asset_kind", "review_status", "shot_code", "display_title"]) {
      if (nextState[field] !== (row[field] || "")) {
        changedFields[field] = nextState[field];
      }
    }
    const newTags = Array.from(addTags);
    if (Object.keys(changedFields).length === 0 && newTags.length === 0) continue;

    candidates.push({
      r2_key: row.r2_key,
      r2_url: row.r2_url,
      display_title: row.display_title || "",
      rules_matched: matchedRuleNames,
      prev: {
        r2_key: row.r2_key,
        r2_url: row.r2_url,
        sku_id: row.sku_id || "",
        project_id: row.project_id || "",
        asset_kind: row.asset_kind || "other",
        review_status: row.review_status || "待筛选",
        display_title: row.display_title || "",
        notes: row.notes || "",
        link_status: row.link_status || "orphan",
        shot_code: row.shot_code || "",
        model_code: row.model_code || "",
        manual_override: Number(row.manual_override || 0),
        tag_ids: Array.from(existingTags),
      },
      next: { ...changedFields, add_tags: newTags },
    });
  }

  if (dryRun) {
    return {
      ok: true,
      dry_run: true,
      matched_count: candidates.length,
      preview: candidates.slice(0, 200),
    };
  }

  if (candidates.length === 0) {
    return { ok: true, dry_run: false, applied_count: 0, audit_id: "" };
  }

  const now = new Date().toISOString();
  const auditId = `aud_${crypto.randomUUID().slice(0, 12)}`;
  const stmts = [];

  for (const item of candidates) {
    const p = item.prev;
    const n = item.next;
    stmts.push(
      env.DB.prepare(
        `UPDATE r2_objects
         SET sku_id = ?, project_id = ?, asset_kind = ?, review_status = ?, shot_code = ?, display_title = ?, updated_at = ?
         WHERE r2_key = ?`
      ).bind(
        n.sku_id !== undefined ? n.sku_id : p.sku_id,
        n.project_id !== undefined ? n.project_id : p.project_id,
        n.asset_kind !== undefined ? n.asset_kind : p.asset_kind,
        n.review_status !== undefined ? n.review_status : p.review_status,
        n.shot_code !== undefined ? n.shot_code : p.shot_code,
        n.display_title !== undefined ? n.display_title : p.display_title,
        now,
        item.r2_key
      )
    );
    for (const tid of n.add_tags || []) {
      stmts.push(
        env.DB.prepare("INSERT OR IGNORE INTO asset_tag_links (r2_key, tag_id, created_at) VALUES (?, ?, ?)")
          .bind(item.r2_key, tid, now)
      );
    }
  }

  stmts.push(
    env.DB.prepare(
      `INSERT INTO asset_audit_log (id, actor, action_type, affected_keys_json, prev_snapshot_json, next_patch_json, undone, created_at)
       VALUES (?, ?, 'rules_apply', ?, ?, ?, 0, ?)`
    ).bind(
      auditId,
      actor || "chris",
      JSON.stringify(candidates.map((c) => c.r2_key)),
      JSON.stringify(candidates.map((c) => c.prev)),
      JSON.stringify({ rules_count: parsedRules.length, applied_count: candidates.length }),
      now
    )
  );

  await runD1Batch(env, stmts, 80);
  return { ok: true, dry_run: false, applied_count: candidates.length, audit_id: auditId };
}

/**
 * 批量回填资产血缘（variants / jobs / canvas_edges）并对未质检 R2 媒体抽样补跑二进制 QC（width / height / duration_sec / sha256）
 */
export async function backfillAssetRelationsAndQc(env, { runQcLimit = 15, actor = "chris" } = {}) {
  const relationsSynced = await syncAssetRelationsFromDb(env);
  const limit = Math.min(Math.max(Number(runQcLimit) || 0, 0), 50);

  let qcScanned = 0;
  let blackFrameFound = 0;
  let warningFound = 0;
  let missingMarked = 0;

  if (limit > 0 && env.ASSETS_BUCKET) {
    const candidates = await env.DB.prepare(
      `SELECT * FROM r2_objects
       WHERE COALESCE(is_missing, 0) = 0
         AND media_type IN ('image', 'video')
         AND (COALESCE(width, 0) = 0 OR COALESCE(sha256, '') = '' OR COALESCE(qc_detail_json, '{}') IN ('', '{}'))
         AND (COALESCE(size_bytes, 0) = 0 OR size_bytes <= 26214400)
       ORDER BY COALESCE(NULLIF(uploaded_at, ''), indexed_at) DESC
       LIMIT ?`
    )
      .bind(limit)
      .all()
      .then((r) => r.results || [])
      .catch(() => []);

    const now = new Date().toISOString();
    const stmts = [];

    for (const row of candidates) {
      const obj = await env.ASSETS_BUCKET.get(row.r2_key).catch(() => null);
      if (!obj) {
        missingMarked++;
        stmts.push(
          env.DB.prepare("UPDATE r2_objects SET is_missing = 1, updated_at = ? WHERE r2_key = ?")
            .bind(now, row.r2_key)
        );
        continue;
      }

      const buf = await obj.arrayBuffer();
      const meta = inferMediaMeta(row.r2_key);
      const ct = obj.httpMetadata?.contentType || meta.contentType;
      const [qc, sha256] = await Promise.all([
        runMediaQc(buf, ct, row.media_type || meta.mediaType),
        sha256Hex(buf),
      ]);
      qcScanned++;
      if (qc.qc_status === "black_frame") blackFrameFound++;
      else if (qc.qc_status === "warning") warningFound++;

      const nextReview =
        Number(row.manual_override || 0) === 1
          ? row.review_status
          : qc.qc_status === "black_frame"
            ? "废弃"
            : row.review_status || "待筛选";

      stmts.push(
        env.DB.prepare(
          `UPDATE r2_objects
           SET qc_status = ?, qc_detail_json = ?, width = ?, height = ?, duration_sec = ?,
               sha256 = ?, size_bytes = ?, review_status = ?, is_missing = 0, updated_at = ?
           WHERE r2_key = ?`
        ).bind(
          qc.qc_status,
          JSON.stringify(qc.qc_detail),
          qc.width,
          qc.height,
          qc.duration_sec,
          sha256,
          buf.byteLength,
          nextReview,
          now,
          row.r2_key
        )
      );

      if (qc.qc_status === "black_frame") {
        stmts.push(
          env.DB.prepare("INSERT OR IGNORE INTO asset_tag_links (r2_key, tag_id, created_at) VALUES (?, 'tag_black_frame', ?)")
            .bind(row.r2_key, now)
        );
      }
    }

    await runD1Batch(env, stmts, 80);
  }

  return {
    ok: true,
    actor,
    relationsSynced,
    qcScanned,
    blackFrameFound,
    warningFound,
    missingMarked,
  };
}

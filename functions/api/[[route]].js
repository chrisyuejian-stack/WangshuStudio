/**
 * 望舒 (WangShu) Creative OS v3.1 — Cloudflare Pages Functions 统一后端路由入口
 * 路由前缀：/api/*
 *
 * v3.1 核心升级：
 *  1. 基础用户名 + 密码鉴权（WebCrypto HMAC-SHA256 Token，不使用 Cloudflare Access）
 *  2. fal.ai Webhook 签名回调 (/api/webhooks/fal) + 统一幂等收口器 (finalizeCompletedJob) + 黑帧/低熵废片哨兵
 *  3. 多引擎并行 PK 对决 (shootout_providers)、seed 复现、安全洗词 (safe_rewrite) 与单次/团队成本追踪
 *  4. 交互式节点连线画布持久化 (/api/projects/:id/graph)、多 Take 角色切换 (/api/jobs/take-role)、视频抽帧成母板 (/api/variants/from-frame)
 *  5. AI 导演零粘贴双向同步 (/api/storyboards/publish、/api/projects/:id/review-summary) 与高频 Prompt 预设库 (/api/presets)
 *  6. Final Cut Pro v1.10 (.fcpxml) 增强导出（按画布 sequence_next 排序、primary+audition 试演集与 media_manifest 打包清单）
 */

import {
  CORS_HEADERS,
  getCorsHeaders,
  getMcpCorsHeaders,
  jsonResp,
  issueToken,
  verifyAuth,
  getUsersMap,
  hasEnvKey,
  getCloudStatus,
  checkAuthConfig,
  timingSafeEqualStr,
  verifyUserPassword,
  checkLoginRateLimit,
  recordLoginFailure,
  clearLoginFailures,
  isStudioAdmin,
  ALL_API_SCOPES,
  ROLE_PRESET_META,
} from "../../server/auth.js";
import {
  evaluateBrandCi,
  compileCreativePrompt,
  generateSkuCreativePlan,
  inspectMediaQuality,
  rewriteSafePrompt,
  validateModelCode,
  findEliminatedModelInUrls,
  enforceEu03VideoPrompt,
  inferModelGazeTag,
  detectDirectGazeViolation,
  inferSkuViewTag,
  filterHybridStep1ProductRefs,
} from "../../server/guardrails.js";
import {
  getR2PublicBase,
  archiveRemoteToR2,
  archiveRemoteToR2WithQc,
  uploadBytesToR2,
  putJsonToR2,
  upsertR2IndexRow,
  reconcileAndIndexR2,
  queryR2Explorer,
  queryAssetsDam,
  getAssetDetail,
  batchUpdateAssets,
  undoAssetAudit,
  claimBatchAssets,
  previewOrApplyAssetRules,
  backfillAssetRelationsAndQc,
  syncAssetRelationsFromDb,
  extractR2KeyFromUrl,
} from "../../server/r2_explorer.js";
import {
  getNotionIds,
  notionFetch,
  notionQueryAll,
  extractNotionPageTextAndImages,
  upsertAssetToNotion,
  pushSkuToNotion,
  pushCampaignToNotion,
  syncAllFromNotion,
} from "../../server/notion_hub.js";
import { buildFcpxmlXml, collectFcpxmlMediaManifest, buildMediaSyncScript } from "../../server/fcpxml_builder.js";
import {
  findProvider,
  getProvidersCatalog,
  estimateJobCostUsd,
  extractFalOutput,
  formatFalErrorMessage,
} from "../../server/providers/registry.js";
import {
  KNOWLEDGE_CATEGORIES,
  listBrandKnowledge,
  getBrandKnowledgeById,
  getBrandKnowledgeRevisions,
  upsertBrandKnowledge,
  reviewBrandKnowledgeProposal,
  rollbackBrandKnowledge,
  archiveBrandKnowledge,
  compileBrandBibleBundle,
  evaluateDynamicBrandCi,
  recordApiAccessLog,
  listTeamApiKeys,
  createTeamApiKey,
  updateTeamApiKey,
  revokeTeamApiKey,
} from "../../server/brand_knowledge.js";
import {
  handleMcpHttpRequest,
  enforceApiKeyRouteGuard,
  buildMcpCallerInfo,
  buildOpenApiSpec,
} from "../../server/mcp_hub.js";

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readImageHeaderDimensions(bytes) {
  if (!bytes || bytes.byteLength < 24) return null;
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  // PNG signature + IHDR
  if (u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    return { width: dv.getUint32(16, false), height: dv.getUint32(20, false), format: "png" };
  }
  // JPEG SOF0/SOF2
  if (u8[0] === 0xff && u8[1] === 0xd8) {
    let i = 2;
    while (i + 9 < u8.byteLength) {
      if (u8[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = u8[i + 1];
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        const height = (u8[i + 5] << 8) | u8[i + 6];
        const width = (u8[i + 7] << 8) | u8[i + 8];
        return { width, height, format: "jpeg" };
      }
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
      } else {
        const len = (u8[i + 2] << 8) | u8[i + 3];
        if (len < 2) break;
        i += 2 + len;
      }
    }
  }
  return null;
}

function isTransientFalError(errText = "") {
  const low = String(errText || "").toLowerCase();
  if (!low) return false;
  if (
    low.includes("content_policy") ||
    low.includes("nsfw") ||
    low.includes("moderation") ||
    low.includes("safety") ||
    low.includes("validation") ||
    low.includes("aspect_ratio") ||
    low.includes("dimension") ||
    low.includes("status code: 400") ||
    low.includes("status code: 422")
  ) {
    return false;
  }
  return (
    low.includes("status code: 403") ||
    low.includes("status code: 429") ||
    low.includes("status code: 502") ||
    low.includes("status code: 503") ||
    low.includes("status code: 504") ||
    low.includes("rate limit") ||
    low.includes("timeout")
  );
}

function safeJsonParse(str, fallback = {}) {
  if (!str) return fallback;
  if (typeof str === "object") return str;
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function parseOptionalSeed(val) {
  if (val === undefined || val === null || val === "") return null;
  const n = Number.parseInt(String(val), 10);
  return Number.isFinite(n) ? n : null;
}

function extractUrlsFromV4Refs(elements = [], frameImages = []) {
  const urls = [];
  if (Array.isArray(elements)) {
    for (const el of elements) {
      if (!el) continue;
      if (typeof el === "string") {
        urls.push(el);
      } else if (typeof el === "object") {
        if (el.frontal_image_url) urls.push(el.frontal_image_url);
        if (el.image_url) urls.push(el.image_url);
        if (el.r2_url) urls.push(el.r2_url);
        if (el.url) urls.push(el.url);
        if (Array.isArray(el.urls)) {
          for (const u of el.urls) if (u) urls.push(u);
        }
        if (Array.isArray(el.reference_image_urls)) {
          for (const ru of el.reference_image_urls) if (ru) urls.push(ru);
        }
      }
    }
  }
  if (Array.isArray(frameImages)) {
    for (const f of frameImages) {
      if (f && typeof f === "object" && f.url) urls.push(f.url);
      else if (typeof f === "string" && f) urls.push(f);
    }
  }
  return urls.filter(Boolean);
}

function normalizeCameraControl(raw) {
  if (!raw) return { obj: null, json: "" };
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return Object.keys(raw).length > 0 ? { obj: raw, json: JSON.stringify(raw) } : { obj: null, json: "" };
  }
  if (typeof raw === "string" && raw.trim()) {
    const parsed = safeJsonParse(raw.trim(), null);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { obj: parsed, json: JSON.stringify(parsed) };
    }
    return { obj: { preset: raw.trim() }, json: JSON.stringify({ preset: raw.trim() }) };
  }
  return { obj: null, json: "" };
}

function resolveJobType(provider, fallback = "image_gen") {
  const cap = String(provider?.capability || "");
  if (cap === "video.upscale") return "video_upscale";
  if (cap === "video.performance") return "video_performance";
  if (cap === "video.flf") return "video_flf";
  if (cap === "video.extend") return "video_extend";
  if (cap === "video.v2v") return "runway_aleph2";
  if (cap === "video.i2v") return "video_i2v";
  if (cap === "image.inpaint") return "image_inpaint";
  if (cap.startsWith("audio.") || provider?.mediaOutput === "audio") return "audio_gen";
  if (cap.startsWith("image.") || provider?.mediaOutput === "image" || provider?.mediaOutput === "transparent_png") {
    return fallback || "image_gen";
  }
  return fallback;
}

function applySafeRewriteIfEnabled(rawPrompt, modelCode, safeRewrite) {
  const text = String(rawPrompt || "").trim();
  if (!safeRewrite || !text) return text;
  const res = rewriteSafePrompt(text, modelCode || "EU-03");
  if (typeof res === "string") return res;
  if (res && typeof res.prompt === "string") return res.prompt;
  return text;
}

function checkModelCode(raw) {
  const code = String(raw || "EU-03").trim().toUpperCase();
  const err = validateModelCode(code);
  return err ? { ok: false, code, error: err } : { ok: true, code, error: "" };
}

function checkEliminatedUrls(urls = []) {
  const hits = findEliminatedModelInUrls(urls);
  return Array.isArray(hits) && hits.length > 0 ? hits.join(", ") : "";
}

function b64urlEncode(bytes) {
  let str = "";
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) str += String.fromCharCode(arr[i]);
  return btoa(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function computeFalWebhookSig(env, jobId, expSec) {
  const secret = String(env?.AUTH_HMAC_SECRET || "").trim();
  if (!secret || secret === "wangshu-default-change-me-in-production") {
    return "";
  }
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`fal_wh:${jobId}:${expSec}`));
  return b64urlEncode(sig);
}

function isAllowedFalMediaUrl(env, remoteUrl) {
  if (!remoteUrl) return false;
  let u;
  try {
    u = new URL(remoteUrl);
  } catch {
    return false;
  }
  if (u.protocol !== "https:") return false;
  const host = u.hostname.toLowerCase();
  const r2Pub = getR2PublicBase(env);
  if (remoteUrl.startsWith(r2Pub + "/")) return true;
  return (
    host === "fal.media" ||
    host.endsWith(".fal.media") ||
    host === "fal.run" ||
    host.endsWith(".fal.run") ||
    host === "storage.googleapis.com" ||
    host.endsWith(".r2.dev")
  );
}

async function makeWebhookUrl(requestUrl, env, jobId) {
  if (!requestUrl || !jobId) return "";
  let u;
  try {
    u = typeof requestUrl === "string" ? new URL(requestUrl) : requestUrl;
  } catch {
    return "";
  }
  if (u.protocol !== "https:") return "";
  const host = (u.hostname || "").toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]") return "";
  const expSec = Math.floor(Date.now() / 1000) + 24 * 3600;
  const sig = await computeFalWebhookSig(env, jobId, expSec);
  if (!sig) return "";
  return `${u.origin}/api/webhooks/fal?job_id=${encodeURIComponent(jobId)}&exp=${expSec}&sig=${encodeURIComponent(sig)}`;
}

async function runD1Batch(env, stmts) {
  if (!Array.isArray(stmts) || stmts.length === 0) return [];
  if (typeof env.DB.batch === "function") {
    return env.DB.batch(stmts);
  }
  const out = [];
  for (const s of stmts) out.push(await s.run());
  return out;
}

async function computeCostSummary(env, projectId = "") {
  const todayPrefix = new Date().toISOString().slice(0, 10);
  const [projRow, todayRow, totalRow] = await Promise.all([
    projectId
      ? env.DB.prepare("SELECT COALESCE(SUM(estimated_cost_usd), 0) AS c FROM jobs WHERE project_id=?")
          .bind(projectId)
          .first()
          .catch(() => ({ c: 0 }))
      : Promise.resolve({ c: 0 }),
    env.DB.prepare("SELECT COALESCE(SUM(estimated_cost_usd), 0) AS c FROM jobs WHERE created_at >= ?")
      .bind(todayPrefix)
      .first()
      .catch(() => ({ c: 0 })),
    env.DB.prepare("SELECT COALESCE(SUM(estimated_cost_usd), 0) AS c FROM jobs")
      .first()
      .catch(() => ({ c: 0 })),
  ]);
  return {
    project_cost_usd: Number(Number(projRow?.c || 0).toFixed(4)),
    today_team_cost_usd: Number(Number(todayRow?.c || 0).toFixed(4)),
    total_cost_usd: Number(Number(totalRow?.c || 0).toFixed(4)),
  };
}

function parseDataUrlBytes(dataUrl) {
  const [meta, b64] = String(dataUrl || "").split(",");
  if (!meta || !b64) throw new Error("无效的 Base64 Data URL");
  const mimeMatch = meta.match(/data:([^;]+);/);
  const contentType = (mimeMatch ? mimeMatch[1] : "image/jpeg").toLowerCase().trim();
  let ext = "jpg";
  if (contentType.includes("png")) ext = "png";
  else if (contentType.includes("webp")) ext = "webp";
  else if (contentType.includes("gif")) ext = "gif";
  else if (contentType.includes("mp4")) ext = "mp4";
  else if (contentType.includes("quicktime")) ext = "mov";
  else if (contentType.includes("mpeg") || contentType.includes("mp3")) ext = "mp3";
  else if (contentType.includes("wav")) ext = "wav";
  else if (contentType.includes("json")) ext = "json";

  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { bytes, contentType, ext };
}

const SAFE_UPLOAD_MIME_PREFIXES = ["image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif", "video/mp4", "video/quicktime", "video/webm", "audio/mpeg", "audio/mp3", "audio/wav", "audio/ogg", "application/json"];
function isSafeUploadMime(ct = "") {
  const low = String(ct || "").toLowerCase().split(";")[0].trim();
  if (low === "image/svg+xml" || low === "text/html" || low === "application/javascript") return false;
  return SAFE_UPLOAD_MIME_PREFIXES.includes(low);
}

/**
 * 基于已验证凭据解析操作者身份（P0-2 加固）：
 * - 若 Token 属于 AI 账号 (user.actorType === 'ai' 或 username === 'ai-director')，始终强制判定为 AI，忽略客户端 X-Actor，杜绝冒充人类。
 * - 若 Token 属于人类账号，仅允许通过 X-Actor: ai-director 向下自降为 AI 演练，不可冒充其他人类。
 */
function isAiActorRequest(request, user, body = null) {
  if (user?.actorType === "ai" || user?.username === "ai-director") return true;
  const hdr = String(request?.headers?.get("X-Actor") || "").trim().toLowerCase();
  const bodyActor = String(body?.actor || "").trim().toLowerCase();
  return hdr === "ai-director" || hdr === "ai-pipeline" || bodyActor === "ai-director";
}

function resolveActor(request, user, body = null) {
  if (user?.authMethod === "api_key" && user?.username) {
    return user.actorType === "ai" ? `ai-mcp:${user.username}` : user.username;
  }
  if (isAiActorRequest(request, user, body)) return "ai-director";
  return user?.username || "chris";
}

/**
 * 人工介入优先权守卫：当项目 ai_paused === 1 时，拒绝 AI 导演的自动推进写入（返回 409 Conflict）
 */
async function checkAiPausedGuard(env, projectId, isAi, corsHeaders = CORS_HEADERS) {
  if (!isAi || !projectId) return null;
  const proj = await env.DB.prepare("SELECT id, ai_paused FROM projects WHERE id=?")
    .bind(projectId)
    .first()
    .catch(() => null);
  if (Number(proj?.ai_paused || 0) === 1) {
    return jsonResp(
      {
        ok: false,
        code: "AI_PAUSED",
        error: "主理人已开启人工接管，请等待恢复",
        project_id: projectId,
        ai_paused: 1,
      },
      409,
      corsHeaders
    );
  }
  return null;
}

/**
 * 写入实时导演过程流（activity_logs，使用单调递增 seq 主键）
 */
async function logActivity(
  env,
  {
    projectId,
    actor = "chris",
    actionType,
    targetType = "",
    targetId = "",
    summary = "",
    detail = {},
    createdAt = "",
  }
) {
  if (!projectId || !actionType || !summary) return null;
  const id = `act_${crypto.randomUUID().slice(0, 12)}`;
  const ts = createdAt || new Date().toISOString();
  const detailStr = typeof detail === "string" ? detail : JSON.stringify(detail || {});
  const res = await env.DB.prepare(
    `INSERT INTO activity_logs (id, project_id, actor, action_type, target_type, target_id, summary, detail_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(id, projectId, actor, actionType, targetType, targetId, summary, detailStr, ts)
    .run()
    .catch(() => null);
  const seq = Number(res?.meta?.last_row_id || 0);
  return { seq, id, project_id: projectId, actor, action_type: actionType, target_type: targetType, target_id: targetId, summary, detail_json: detailStr, created_at: ts };
}

async function failWaitingChildrenForAnchor(env, anchorJobId, reason = "上游锚点母板失败或质检异常，已中止树状接力") {
  const now = new Date().toISOString();
  await env.DB.prepare(
    "UPDATE jobs SET status='FAILED', error_msg=?, updated_at=? WHERE status='WAITING_ANCHOR' AND source_variant_id=?"
  )
    .bind(reason, now, anchorJobId)
    .run()
    .catch(() => {});
}

async function triggerWaitingChildrenForAnchor(env, anchorJobId, anchorR2Url, anchorVariantId, requestUrl = null) {
  const waiting =
    (
      await env.DB.prepare("SELECT * FROM jobs WHERE status='WAITING_ANCHOR' AND source_variant_id=?")
        .bind(anchorJobId)
        .all()
    ).results || [];
  if (waiting.length === 0) return 0;

  // P1-暂停守卫：项目处于人工接管暂停态时，不自动派生子任务（保持 WAITING_ANCHOR，待恢复后再触发）
  const projId = waiting[0]?.project_id || "";
  if (projId) {
    const proj = await env.DB.prepare("SELECT ai_paused FROM projects WHERE id=?").bind(projId).first().catch(() => null);
    if (Number(proj?.ai_paused || 0) === 1) {
      return 0;
    }
  }

  const now = new Date().toISOString();
  let triggered = 0;
  for (const child of waiting) {
    try {
      const params = safeJsonParse(child.params_json, {});
      const provider = findProvider(child.engine) || findProvider("fal:flux-kontext");
      const extraRefs = Array.isArray(params.extra_ref_urls) ? params.extra_ref_urls : [];
      const imageUrls = [anchorR2Url, ...extraRefs.filter((u) => u && u !== anchorR2Url)];
      const chosenProvider =
        imageUrls.length > 1 && provider.id === "fal:flux-kontext"
          ? findProvider("fal:flux-kontext-multi") || provider
          : provider;

      const webhookUrl = await makeWebhookUrl(requestUrl, env, child.id);
      const childSeed = parseOptionalSeed(params.seed ?? child.seed);
      const sub = await chosenProvider.submit(env, {
        prompt: child.prompt,
        imageUrl: anchorR2Url,
        imageUrls,
        aspectRatio: params.aspect_ratio || "9:16",
        seed: childSeed,
        webhookUrl,
      });
      await env.DB.prepare(
        `UPDATE jobs SET status='QUEUED', engine=?, source_variant_id=?, external_id=?, status_url=?, response_url=?, updated_at=? WHERE id=? AND status='WAITING_ANCHOR'`
      )
        .bind(
          chosenProvider.id,
          anchorVariantId,
          sub.externalId || "",
          sub.statusUrl || "",
          sub.responseUrl || "",
          now,
          child.id
        )
        .run();
      triggered++;
    } catch (e) {
      await env.DB.prepare("UPDATE jobs SET status='FAILED', error_msg=?, updated_at=? WHERE id=?")
        .bind(`树状接力提交失败: ${e.message}`, now, child.id)
        .run();
    }
  }
  return triggered;
}

/**
 * 统一原子抢占幂等任务收口器（供 /api/jobs/poll 轮询与 /api/webhooks/fal 回调共同调用）
 */
async function finalizeCompletedJob(env, job, { remoteUrl = "", ext = "", contentType = "", seed = null } = {}, requestUrl = null) {
  const claimNow = new Date().toISOString();
  // P1-原子抢占：仅允许唯一一方从 QUEUED/RUNNING 抢占为 FINALIZING，杜绝 Webhook 与轮询并发双写
  const claimRes = await env.DB.prepare(
    "UPDATE jobs SET status='FINALIZING', updated_at=? WHERE id=? AND status IN ('QUEUED', 'RUNNING')"
  )
    .bind(claimNow, job.id)
    .run()
    .catch(() => null);
  const changed = Number(claimRes?.meta?.changes ?? 0);
  if (changed === 0) {
    const existing = await env.DB.prepare("SELECT * FROM jobs WHERE id=?").bind(job.id).first().catch(() => null);
    return existing || job;
  }

  const fresh = await env.DB.prepare("SELECT * FROM jobs WHERE id=?").bind(job.id).first().catch(() => null);
  const current = fresh || job;
  const now = new Date().toISOString();
  const provider = findProvider(current.engine);
  const params = safeJsonParse(current.params_json, {});
  const proj = await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(current.project_id).first().catch(() => null);
  const skuId = params.sku_id || proj?.sku_id || "WS-LIP-001";

  const isImage = provider
    ? provider.mediaOutput === "image" || provider.mediaOutput === "transparent_png"
    : String(contentType || "").startsWith("image/");
  const isVideo = provider
    ? provider.mediaOutput === "video"
    : String(contentType || "").startsWith("video/") || ext === "mp4";

  const folderPrefix = isImage
    ? proj?.campaign_type === "image"
      ? `sku/${skuId}/ad_images/${current.project_id}`
      : `drafts/continuity_masters/${current.project_id}`
    : isVideo
    ? `drafts/videos/${skuId}/${current.project_id}`
    : `finals/audio/${skuId}/${current.project_id}`;

  const resolvedExt = ext || (isVideo ? "mp4" : isImage ? "png" : "mp3");
  const resolvedCt = contentType || (isVideo ? "video/mp4" : isImage ? "image/png" : "audio/mpeg");

  let r2Url = current.output_r2_url || "";
  let qcStatus = current.qc_status || "ok";
  let qcReason = "";
  let qcDetail = {};
  let actualDurationSec = null;
  let hasAudio = params.generate_audio ? 1 : 0;

  try {
    if (remoteUrl) {
      const archived = await archiveRemoteToR2WithQc(env, remoteUrl, folderPrefix, resolvedExt, resolvedCt, {
        skuId,
        projectId: current.project_id,
        shotCode: current.shot_code || "",
        modelCode: proj?.model_id || "",
        owner: current.created_by || "",
        assetKind: isImage ? "master" : isVideo ? "video_take" : "audio",
        displayTitle: `${current.project_id} · ${current.shot_code} (${provider?.name || current.engine})`,
        notes: `${current.project_id} · ${current.shot_code} (${provider?.name || current.engine})`,
      });
      r2Url = archived?.r2Url || r2Url;
      qcStatus = archived?.qc_status || "ok";
      qcReason = archived?.qc_reason || "";
      qcDetail = archived?.qc_detail || {};
      if (Number(archived?.duration_sec || 0) > 0) actualDurationSec = Number(archived.duration_sec);
      if (archived?.has_audio !== undefined) hasAudio = Number(archived.has_audio) ? 1 : hasAudio;
    }
  } catch (err) {
    // 若归档失败，将任务恢复为 RUNNING 以便下轮重试，避免永久卡在 FINALIZING
    await env.DB.prepare("UPDATE jobs SET status='RUNNING', error_msg=?, updated_at=? WHERE id=? AND status='FINALIZING'")
      .bind(`归档 R2 暂失败: ${err.message}`, now, current.id)
      .run()
      .catch(() => {});
    throw err;
  }

  const finalSeed = parseOptionalSeed(seed) ?? parseOptionalSeed(current.seed);
  const estCost = Number(current.estimated_cost_usd || 0);
  let varId = current.result_variant_id || "";
  let assignedRole = current.take_role || "candidate";

  let resolvedSourceUpscaleJobId = String(params.source_upscale_job_id || "").trim();

  if (isImage && r2Url) {
    varId = `var_${crypto.randomUUID().slice(0, 10)}`;
    let nextVer = 1;
    const frameRole = params.frame_role === "end" ? "end" : "start";
    const isInpaintJob = current.job_type === "image_inpaint" || Boolean(params.inpaint_mode);
    const refUrlsForVariant = Array.isArray(params.ref_urls) && params.ref_urls.length > 0
      ? params.ref_urls.filter(Boolean)
      : isInpaintJob
        ? [params.base_variant_r2_url || "", params.sku_ref_url || "", params.mask_r2_url || ""].filter(Boolean)
        : [];

    let shouldAutoLock = false;
    const isAiJob =
      current.created_by_actor === "ai" ||
      current.created_by === "ai-director" ||
      String(current.created_by || "").startsWith("ai-");
    if (params.auto_lock && qcStatus !== "black_frame" && current.shot_id) {
      let blockedByHuman = false;
      if (isAiJob) {
        const humanLocked = await env.DB.prepare(
          "SELECT id FROM variants WHERE shot_id=? AND COALESCE(frame_role,'start')=? AND status='locked' AND COALESCE(manual_override,0)=1 LIMIT 1"
        )
          .bind(current.shot_id, frameRole)
          .first()
          .catch(() => null);
        if (humanLocked) blockedByHuman = true;
      }
      if (!blockedByHuman) {
        shouldAutoLock = true;
      }
    }

    const variantStatus = shouldAutoLock ? "locked" : "candidate";
    const variantManualOverride = shouldAutoLock && !isAiJob ? 1 : 0;

    if (shouldAutoLock) {
      await env.DB.prepare(
        "UPDATE variants SET status='candidate', locked_by='' WHERE shot_id=? AND COALESCE(frame_role,'start')=? AND status='locked'"
      )
        .bind(current.shot_id, frameRole)
        .run()
        .catch(() => {});
    }

    // 兼容 UNIQUE(shot_id, version) 并发重试
    for (let attempt = 0; attempt < 3; attempt++) {
      const maxRow = await env.DB.prepare("SELECT COALESCE(MAX(version), 0) AS mv FROM variants WHERE shot_id=?")
        .bind(current.shot_id)
        .first();
      nextVer = Number(maxRow?.mv || 0) + 1 + attempt;
      try {
        const notionId =
          attempt === 0
            ? await upsertAssetToNotion(env, {
                title: `[${skuId}] ${current.project_id}_${current.shot_code}_${frameRole === "end" ? "END_" : ""}v${nextVer} · ${provider?.badge || current.engine}`,
                r2Url,
                assetType: frameRole === "end" ? "视频尾帧" : "视频首帧",
                statusName: qcStatus === "black_frame" ? "废弃" : shouldAutoLock ? "已入选" : "待筛选",
                modelName: provider?.name || current.engine,
                prompt: current.prompt,
                skuId,
                projectId: current.project_id,
              })
            : "";

        await env.DB.prepare(
          `INSERT INTO variants (
             id, project_id, shot_id, shot_code, version, parent_variant_id, source_job_id, r2_url, prompt, tweak_note,
             engine, status, locked_by, created_by, notion_asset_id, sku_id, media_type, aspect_ratio, ref_urls_json,
             seed, estimated_cost_usd, qc_status, qc_detail_json, take_role, manual_override, frame_role, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'candidate', ?, ?, ?)`
        )
          .bind(
            varId,
            current.project_id,
            current.shot_id,
            current.shot_code,
            nextVer,
            current.source_variant_id && !current.source_variant_id.startsWith("job_") ? current.source_variant_id : "",
            current.id,
            r2Url,
            current.prompt,
            params.tweak_note || (isInpaintJob ? "C轨局部涂抹换物 (SKU Inpaint)" : frameRole === "end" ? "基于首帧衍生尾帧 (Flux Kontext)" : `${provider?.name || current.engine} 生成`),
            provider?.id || current.engine,
            variantStatus,
            shouldAutoLock ? current.created_by || "chris" : "",
            current.created_by,
            notionId || "",
            skuId,
            provider?.mediaOutput || "image",
            params.aspect_ratio || proj?.aspect_ratio || "9:16",
            JSON.stringify(refUrlsForVariant),
            finalSeed,
            estCost,
            qcStatus,
            JSON.stringify(qcDetail || {}),
            variantManualOverride,
            frameRole,
            now
          )
          .run();
        break;
      } catch (e) {
        if (attempt === 2) throw e;
      }
    }

    if (shouldAutoLock && current.shot_id) {
      if (frameRole === "end") {
        await env.DB.prepare("UPDATE shots SET locked_end_variant_id=? WHERE id=?")
          .bind(varId, current.shot_id)
          .run()
          .catch(() => {});
      } else {
        await env.DB.prepare("UPDATE shots SET locked_start_variant_id=? WHERE id=?")
          .bind(varId, current.shot_id)
          .run()
          .catch(() => {});
      }
    }

    // 若该项目已初始化节点连线画布，自动追加 master_image 节点与 anchor_derive 连线（项目前缀防冲突）
    const existingNodes =
      (
        await env.DB.prepare("SELECT * FROM canvas_nodes WHERE project_id=?")
          .bind(current.project_id)
          .all()
          .catch(() => ({ results: [] }))
      ).results || [];
    if (existingNodes.length > 0) {
      const imageNodes = existingNodes.filter((n) => n.node_type === "master_image");
      const nodeId = `node_${current.project_id}_var_${varId}`;
      const nodeCfg = {
        shot_id: current.shot_id,
        shot_code: current.shot_code,
        version: nextVer,
        r2_url: r2Url,
        engine: provider?.id || current.engine,
        seed: finalSeed,
        qc_status: qcStatus,
        status: variantStatus,
        created_by: current.created_by || "",
        manual_override: variantManualOverride,
        prompt: current.prompt,
      };
      await env.DB.prepare(
        `INSERT OR REPLACE INTO canvas_nodes (id, project_id, node_type, ref_id, label, pos_x, pos_y, config_json, updated_at)
         VALUES (?, ?, 'master_image', ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          nodeId,
          current.project_id,
          varId,
          `${current.shot_code} v${nextVer}`,
          360,
          60 + imageNodes.length * 265,
          JSON.stringify(nodeCfg),
          now
        )
        .run()
        .catch(() => {});

      if (current.source_variant_id) {
        const srcNode = existingNodes.find(
          (n) => n.ref_id === current.source_variant_id || n.id === current.source_variant_id
        );
        if (srcNode) {
          await env.DB.prepare(
            `INSERT INTO canvas_edges (id, project_id, source_node_id, target_node_id, edge_type, sort_order, created_at)
             VALUES (?, ?, ?, ?, 'anchor_derive', ?, ?)`
          )
            .bind(`edge_${current.project_id}_${crypto.randomUUID().slice(0, 10)}`, current.project_id, srcNode.id, nodeId, imageNodes.length + 1, now)
            .run()
            .catch(() => {});
        }
      }
    }
  } else if (isVideo && r2Url) {
    const isUpscaleJob = current.job_type === "video_upscale" || Boolean(resolvedSourceUpscaleJobId);
    if (isUpscaleJob) {
      assignedRole = "candidate";
      if (!resolvedSourceUpscaleJobId && current.job_type === "video_upscale" && params.source_video_url) {
        const fallbackSrc = await env.DB.prepare(
          "SELECT id FROM jobs WHERE project_id = ? AND output_r2_url = ? AND job_type != 'video_upscale' ORDER BY created_at DESC LIMIT 1"
        )
          .bind(current.project_id, params.source_video_url)
          .first()
          .catch(() => null);
        if (fallbackSrc?.id) {
          resolvedSourceUpscaleJobId = String(fallbackSrc.id).trim();
        }
      }
      if (resolvedSourceUpscaleJobId && qcStatus !== "black_frame") {
        await env.DB.prepare("UPDATE jobs SET upscaled_r2_url=?, updated_at=? WHERE id=?")
          .bind(r2Url, now, resolvedSourceUpscaleJobId)
          .run()
          .catch(() => {});

        const srcNode = await env.DB.prepare("SELECT * FROM canvas_nodes WHERE project_id=? AND ref_id=? LIMIT 1")
          .bind(current.project_id, resolvedSourceUpscaleJobId)
          .first()
          .catch(() => null);
        if (srcNode) {
          const prevCfg = safeJsonParse(srcNode.config_json, {});
          await env.DB.prepare("UPDATE canvas_nodes SET config_json=?, updated_at=? WHERE project_id=? AND id=?")
            .bind(JSON.stringify({ ...prevCfg, upscaled_r2_url: r2Url }), now, current.project_id, srcNode.id)
            .run()
            .catch(() => {});
        }
      }
    } else {
      // 仅检查该镜是否已有 primary 视频 Take（不把普通人类生图任务当主 Take）
      const existingPrimary = current.shot_id
        ? await env.DB.prepare(
            "SELECT id FROM jobs WHERE shot_id=? AND status='SUCCEEDED' AND take_role='primary' AND id!=? LIMIT 1"
          )
            .bind(current.shot_id, current.id)
            .first()
            .catch(() => null)
        : null;

      if (!existingPrimary && qcStatus !== "black_frame") {
        assignedRole = "primary";
        if (current.shot_id) {
          await env.DB.prepare("UPDATE shots SET locked_video_job_id=? WHERE id=?")
            .bind(current.id, current.shot_id)
            .run()
            .catch(() => {});
        }
      } else {
        assignedRole = "candidate";
      }
    }

    await upsertAssetToNotion(env, {
      title: `[${skuId}] ${current.project_id}_${current.shot_code}${isUpscaleJob ? "_4K" : ""} · ${provider?.name || current.engine}`,
      r2Url,
      assetType: "AI视频片段",
      statusName: qcStatus === "black_frame" ? "废弃" : "待筛选",
      modelName: provider?.name || current.engine,
      prompt: current.prompt,
      skuId,
      projectId: current.project_id,
    });

    const matchingNode = await env.DB.prepare("SELECT * FROM canvas_nodes WHERE project_id=? AND ref_id=? LIMIT 1")
      .bind(current.project_id, current.id)
      .first()
      .catch(() => null);
    if (matchingNode) {
      const prevCfg = safeJsonParse(matchingNode.config_json, {});
      const nextCfg = {
        ...prevCfg,
        output_r2_url: r2Url,
        status: "SUCCEEDED",
        qc_status: qcStatus,
        take_role: assignedRole,
        seed: finalSeed ?? prevCfg.seed ?? null,
      };
      await env.DB.prepare("UPDATE canvas_nodes SET config_json=?, updated_at=? WHERE project_id=? AND id=?")
        .bind(JSON.stringify(nextCfg), now, current.project_id, matchingNode.id)
        .run()
        .catch(() => {});
    }
  }

  const finalErrorMsg = qcStatus !== "ok" ? qcReason || `媒体质检异常 (${qcStatus})` : "";
  await env.DB.prepare(
    `UPDATE jobs
     SET status='SUCCEEDED',
         output_r2_url=?,
         result_variant_id=?,
         seed=COALESCE(?, seed),
         qc_status=?,
         take_role=?,
         actual_duration_sec=COALESCE(?, actual_duration_sec),
         has_audio=?,
         error_msg=?,
         updated_at=?
     WHERE id=?`
  )
    .bind(r2Url, varId, finalSeed, qcStatus, assignedRole, actualDurationSec, hasAudio, finalErrorMsg, now, current.id)
    .run();
  await env.DB.prepare("UPDATE projects SET updated_at=? WHERE id=?").bind(now, current.project_id).run().catch(() => {});

  const elapsedSec =
    current.created_at && Number.isFinite(Date.parse(current.created_at))
      ? Math.max(0.1, Number(((Date.now() - Date.parse(current.created_at)) / 1000).toFixed(1)))
      : null;
  const readyActor = current.created_by || "ai-director";
  const isUpscaleDone = (current.job_type === "video_upscale" || Boolean(resolvedSourceUpscaleJobId)) && isVideo;
  const readyActionType = isImage ? "image_ready" : isUpscaleDone ? "video_upscaled" : "video_ready";
  const readyTargetType = isImage ? "variant" : "job";
  const readyTargetId = isImage
    ? varId || current.id
    : isUpscaleDone && resolvedSourceUpscaleJobId
      ? resolvedSourceUpscaleJobId
      : current.id;
  const readyNodeId = isImage
    ? varId
      ? `node_${current.project_id}_var_${varId}`
      : ""
    : `node_${current.project_id}_job_${readyTargetId}`;
  await logActivity(env, {
    projectId: current.project_id,
    actor: readyActor,
    actionType: readyActionType,
    targetType: readyTargetType,
    targetId: readyTargetId,
    summary: isImage
      ? `${current.shot_code} 母板生成完成并归档 R2（${provider?.name || current.engine}${qcStatus !== "ok" ? ` · QC:${qcStatus}` : ""}）`
      : isUpscaleDone
        ? `${current.shot_code} SeedVR2 ${params.target_resolution || "2160p"} 超分母带已完成并挂接至源视频（直通 FCPXML 导出）`
        : `${current.shot_code} 视频成片已落 R2（${provider?.name || current.engine} · ${assignedRole === "primary" ? "自动设为主 Take" : "候选 Take"}${qcStatus !== "ok" ? ` · QC:${qcStatus}` : ""}）`,
    detail: {
      prompt: current.prompt || "",
      model: provider?.id || current.engine,
      model_name: provider?.name || current.engine,
      seed: finalSeed ?? current.seed ?? null,
      node_id: readyNodeId,
      parent_variant_id: current.source_variant_id || "",
      job_id: current.id,
      source_upscale_job_id: resolvedSourceUpscaleJobId || "",
      target_resolution: params.target_resolution || "",
      variant_id: varId || "",
      r2_url: r2Url,
      qc_status: qcStatus,
      qc_detail: qcDetail,
      take_role: assignedRole,
      duration_sec: elapsedSec,
      actual_duration_sec: actualDurationSec,
      has_audio: hasAudio,
      estimated_cost_usd: estCost,
    },
    createdAt: now,
  });

  if (params.is_anchor) {
    if (r2Url && qcStatus !== "black_frame") {
      await triggerWaitingChildrenForAnchor(env, current.id, r2Url, varId, requestUrl);
    } else {
      await failWaitingChildrenForAnchor(
        env,
        current.id,
        `上游锚点母板质检异常 (${qcStatus || "无输出"})，已中止后续树状接力`
      );
    }
  }

  return {
    ...current,
    status: "SUCCEEDED",
    output_r2_url: r2Url,
    result_variant_id: varId,
    seed: finalSeed ?? current.seed ?? null,
    qc_status: qcStatus,
    take_role: assignedRole,
    actual_duration_sec: actualDurationSec,
    has_audio: hasAudio,
    error_msg: finalErrorMsg,
    updated_at: now,
  };
}

async function pollSingleJob(env, job, requestUrl = null) {
  const now = new Date().toISOString();
  const provider = findProvider(job.engine);
  if (!provider) return job;

  const res = await provider.poll(env, job);
  if (res.status === "SUCCEEDED") {
    return finalizeCompletedJob(
      env,
      job,
      {
        remoteUrl: res.remoteUrl || "",
        ext: res.ext || "",
        contentType: res.contentType || "",
        seed: res.seed ?? null,
      },
      requestUrl
    );
  }

  if (res.status === "FAILED") {
    await env.DB.prepare("UPDATE jobs SET status='FAILED', error_msg=?, updated_at=? WHERE id=?")
      .bind(res.errorMsg || "任务失败", now, job.id)
      .run();
    const params = safeJsonParse(job.params_json, {});
    if (params.is_anchor) {
      await failWaitingChildrenForAnchor(env, job.id, `上游锚点任务失败：${res.errorMsg || "任务失败"}`);
    }
    return { ...job, status: "FAILED", error_msg: res.errorMsg || "任务失败" };
  }

  if (res.status === "RUNNING" && job.status !== "RUNNING") {
    await env.DB.prepare("UPDATE jobs SET status='RUNNING', updated_at=? WHERE id=?").bind(now, job.id).run();
    return { ...job, status: "RUNNING" };
  }

  return job;
}

export async function onRequest(context) {
  let authedUserRef = null;
  const reqStartedIso = new Date(Date.now() - 2000).toISOString();
  const resp = await handleCoreApiRequest(context, (u) => {
    authedUserRef = u;
  });

  // v4.6：若调用方使用团队 API Key (ws_live_...)，自动回填新建任务的 api_key_id 并记录直接 REST 审计日志
  if (authedUserRef?.authMethod === "api_key" && authedUserRef.apiKeyId && context.env?.DB) {
    try {
      const route = "/" + (context.params?.route ? context.params.route.join("/") : "");
      const method = String(context.request?.method || "GET").toUpperCase();
      let estCost = 0;

      if (method === "POST" && resp.status >= 200 && resp.status < 300) {
        const ct = String(resp.headers.get("Content-Type") || "");
        if (ct.includes("application/json")) {
          const clonedData = await resp.clone().json().catch(() => null);
          if (clonedData && typeof clonedData === "object") {
            estCost = Number(
              clonedData.estimated_cost_usd || clonedData.total_estimated_cost_usd || 0
            );
            const jobIds = new Set();
            if (typeof clonedData.job_id === "string" && clonedData.job_id) jobIds.add(clonedData.job_id);
            if (Array.isArray(clonedData.job_ids)) {
              for (const id of clonedData.job_ids) if (typeof id === "string" && id) jobIds.add(id);
            }
            if (Array.isArray(clonedData.jobs)) {
              for (const j of clonedData.jobs) {
                const jid = typeof j === "string" ? j : j?.id;
                if (typeof jid === "string" && jid) jobIds.add(jid);
              }
            }
            if (jobIds.size > 0) {
              const idList = Array.from(jobIds);
              const placeholders = idList.map(() => "?").join(",");
              await context.env.DB.prepare(
                `UPDATE jobs SET api_key_id = ? WHERE id IN (${placeholders})`
              )
                .bind(authedUserRef.apiKeyId, ...idList)
                .run()
                .catch(() => {});
            } else {
              const actorTag = resolveActor(context.request, authedUserRef, null);
              await context.env.DB.prepare(
                "UPDATE jobs SET api_key_id = ? WHERE COALESCE(api_key_id, '') = '' AND created_by = ? AND created_at >= ?"
              )
                .bind(authedUserRef.apiKeyId, actorTag, reqStartedIso)
                .run()
                .catch(() => {});
            }
          }
        }
      }

      if (!context._isInternalMcpSubcall && route !== "/mcp") {
        await recordApiAccessLog(context.env, {
          user: authedUserRef,
          channel: "rest",
          actionName: `${method} /api${route}`,
          estimatedCostUsd: estCost,
          statusCode: resp.status,
          summary: resp.ok ? "REST 调用成功" : `HTTP ${resp.status}`,
        });
      }
    } catch {}
  }

  return resp;
}

async function handleCoreApiRequest(context, onUserVerified = null) {
  const { request, env, params } = context;
  const route = "/" + (params.route ? params.route.join("/") : "");
  const url = new URL(request.url);
  const isMcpOrSpec = route === "/mcp" || route === "/openapi.json";
  const corsHeaders = isMcpOrSpec ? getMcpCorsHeaders(request) : getCorsHeaders(request, env);
  const jResp = (data, status = 200) => jsonResp(data, status, corsHeaders);

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  // 0. 公开轻量探针
  if (route === "/health" && request.method === "GET") {
    const authCfg = checkAuthConfig(env);
    return jResp({
      ok: true,
      mode: "cloudflare-pages-functions",
      version: "4.6.0",
      mcpEndpoint: `${url.origin}/api/mcp`,
      openApiSpec: `${url.origin}/api/openapi.json`,
      hasD1: Boolean(env.DB),
      hasR2: Boolean(env.ASSETS_BUCKET),
      authConfigured: authCfg.ok,
    });
  }

  // 0A. OpenAPI 3.1.0 契约描述文档（仅包含接口 Schema，零敏感数据，供 ChatGPT Actions / Dify / Coze 导入）
  if (route === "/openapi.json" && request.method === "GET") {
    return new Response(JSON.stringify(buildOpenApiSpec(url.origin), null, 2), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        ...getMcpCorsHeaders(request),
      },
    });
  }

  // 0B. 同源 R2 媒体 CORS 安全代理（支持 HTTP Range 206 流式播放、扩展名 MIME 兜底、Cloudflare Edge Cache 与防 XSS）
  if (route === "/r2/proxy" && (request.method === "GET" || request.method === "HEAD")) {
    const targetUrl = url.searchParams.get("url") || "";
    const allowedPrefix = getR2PublicBase(env) + "/";
    if (!targetUrl.startsWith(allowedPrefix)) {
      return jResp({ ok: false, error: "仅允许代理望舒官方 R2 存储桶资源" }, 403);
    }
    const r2Key = extractR2KeyFromUrl(env, targetUrl);
    const inferProxyMime = (keyPath, rawCt) => {
      const cleaned = String(rawCt || "").toLowerCase().split(";")[0].trim();
      if (cleaned && cleaned !== "application/octet-stream" && cleaned !== "binary/octet-stream") {
        return cleaned;
      }
      const low = String(keyPath || "").toLowerCase().split("?")[0];
      if (low.endsWith(".mp4") || low.endsWith(".m4v")) return "video/mp4";
      if (low.endsWith(".mov")) return "video/quicktime";
      if (low.endsWith(".webm")) return "video/webm";
      if (low.endsWith(".mp3")) return "audio/mpeg";
      if (low.endsWith(".wav")) return "audio/wav";
      if (low.endsWith(".m4a")) return "audio/mp4";
      if (low.endsWith(".ogg")) return "audio/ogg";
      if (low.endsWith(".png")) return "image/png";
      if (low.endsWith(".jpg") || low.endsWith(".jpeg")) return "image/jpeg";
      if (low.endsWith(".webp")) return "image/webp";
      if (low.endsWith(".gif")) return "image/gif";
      if (low.endsWith(".json")) return "application/json";
      return cleaned || "application/octet-stream";
    };

    const buildProxyHeaders = (rawCt, extra = {}) => {
      const ct = inferProxyMime(r2Key, rawCt);
      const inlineAllowed =
        (ct.startsWith("image/") && ct !== "image/svg+xml") ||
        ct.startsWith("video/") ||
        ct.startsWith("audio/");
      const hdrs = {
        "Content-Type": inlineAllowed ? ct : "application/octet-stream",
        "Accept-Ranges": "bytes",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "public, max-age=86400, immutable",
        ...corsHeaders,
        ...extra,
      };
      if (!inlineAllowed) {
        const fname = (r2Key.split("/").pop() || "download.bin").replace(/[^a-zA-Z0-9._-]/g, "_");
        hdrs["Content-Disposition"] = `attachment; filename="${fname}"`;
      }
      return hdrs;
    };

    const edgeCache = typeof caches !== "undefined" && caches?.default ? caches.default : null;
    const rangeHeader = request.headers.get("Range") || "";
    const isHead = request.method === "HEAD";

    // Cloudflare Edge 缓存命中优先（GET 自动支持完整响应与 Edge 原生 Range 切片）
    if (edgeCache && !isHead) {
      try {
        const cached = await edgeCache.match(request);
        if (cached) {
          const cachedHeaders = new Headers(cached.headers);
          Object.entries(corsHeaders).forEach(([k, v]) => cachedHeaders.set(k, v));
          return new Response(cached.body, {
            status: cached.status,
            statusText: cached.statusText,
            headers: cachedHeaders,
          });
        }
      } catch {}
    }

    const putEdgeCache = (resp) => {
      if (!edgeCache || isHead || resp.status !== 200) return;
      try {
        const p = edgeCache.put(request, resp.clone()).catch(() => {});
        if (typeof context?.waitUntil === "function") {
          context.waitUntil(p);
        }
      } catch {}
    };

    const parseByteRangeHeader = (hdr, totalSize) => {
      const m = /^bytes=(\d*)-(\d*)$/i.exec(String(hdr || "").trim());
      if (!m || totalSize <= 0) return null;
      const [, startStr, endStr] = m;
      if (startStr === "" && endStr === "") return null;
      let start;
      let end;
      if (startStr === "") {
        const suffix = Number.parseInt(endStr, 10);
        if (!Number.isFinite(suffix) || suffix <= 0) return null;
        start = Math.max(0, totalSize - suffix);
        end = totalSize - 1;
      } else {
        start = Number.parseInt(startStr, 10);
        end = endStr === "" ? totalSize - 1 : Math.min(totalSize - 1, Number.parseInt(endStr, 10));
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalSize || end < start) {
        return { invalid: true, totalSize };
      }
      return { offset: start, end, length: end - start + 1 };
    };

    if (env.ASSETS_BUCKET && r2Key) {
      if (isHead) {
        const headObj = await env.ASSETS_BUCKET.head(r2Key);
        if (headObj) {
          const extra = { "Content-Length": String(headObj.size ?? 0) };
          if (headObj.httpEtag) extra.ETag = headObj.httpEtag;
          return new Response(null, {
            status: 200,
            headers: buildProxyHeaders(headObj.httpMetadata?.contentType, extra),
          });
        }
      } else if (rangeHeader) {
        const obj = await env.ASSETS_BUCKET.get(r2Key, { range: request.headers });
        if (obj) {
          const totalSize = Number(obj.size ?? 0);
          let offset = 0;
          let length = totalSize;
          let hasValidRange = false;

          if (obj.range && typeof obj.range === "object") {
            if (typeof obj.range.offset === "number") {
              offset = obj.range.offset;
              length = typeof obj.range.length === "number" ? obj.range.length : Math.max(0, totalSize - offset);
              hasValidRange = totalSize > 0 && offset >= 0 && offset < totalSize && length > 0;
            } else if (typeof obj.range.suffix === "number") {
              const suf = Math.min(obj.range.suffix, totalSize);
              offset = Math.max(0, totalSize - suf);
              length = suf;
              hasValidRange = totalSize > 0 && length > 0;
            }
          } else {
            const parsed = parseByteRangeHeader(rangeHeader, totalSize);
            if (parsed && !parsed.invalid) {
              offset = parsed.offset;
              length = parsed.length;
              hasValidRange = true;
            } else if (parsed?.invalid) {
              return new Response(null, {
                status: 416,
                headers: {
                  "Content-Range": `bytes */${totalSize}`,
                  "Accept-Ranges": "bytes",
                  ...corsHeaders,
                },
              });
            }
          }

          if (hasValidRange) {
            const end = Math.min(totalSize - 1, offset + length - 1);
            const actualLen = end - offset + 1;
            const extra = {
              "Content-Range": `bytes ${offset}-${end}/${totalSize}`,
              "Content-Length": String(actualLen),
            };
            if (obj.httpEtag) extra.ETag = obj.httpEtag;
            return new Response(obj.body, {
              status: 206,
              headers: buildProxyHeaders(obj.httpMetadata?.contentType, extra),
            });
          }

          // 若客户端 Range 越界导致 R2 未返回有效切片，返回 416
          const parsedCheck = parseByteRangeHeader(rangeHeader, totalSize);
          if (parsedCheck?.invalid) {
            return new Response(null, {
              status: 416,
              headers: {
                "Content-Range": `bytes */${totalSize}`,
                "Accept-Ranges": "bytes",
                ...corsHeaders,
              },
            });
          }

          const extra = {};
          if (Number.isFinite(obj.size)) extra["Content-Length"] = String(obj.size);
          if (obj.httpEtag) extra.ETag = obj.httpEtag;
          const fullResp = new Response(obj.body, {
            status: 200,
            headers: buildProxyHeaders(obj.httpMetadata?.contentType, extra),
          });
          putEdgeCache(fullResp);
          return fullResp;
        }
      } else {
        const obj = await env.ASSETS_BUCKET.get(r2Key);
        if (obj) {
          const extra = {};
          if (Number.isFinite(obj.size)) extra["Content-Length"] = String(obj.size);
          if (obj.httpEtag) extra.ETag = obj.httpEtag;
          const resp = new Response(obj.body, {
            status: 200,
            headers: buildProxyHeaders(obj.httpMetadata?.contentType, extra),
          });
          putEdgeCache(resp);
          return resp;
        }
      }
    }

    // 回退公开 R2 源站抓取（透传 Range 与 HEAD，保留 206/Content-Range）
    const upstreamHeaders = {};
    if (rangeHeader) upstreamHeaders.Range = rangeHeader;
    const upstream = await fetch(targetUrl, {
      method: isHead ? "HEAD" : "GET",
      headers: upstreamHeaders,
    });
    if (!upstream.ok && upstream.status !== 206) {
      if (upstream.status === 416) {
        return new Response(null, {
          status: 416,
          headers: {
            "Content-Range": upstream.headers.get("Content-Range") || "bytes */0",
            "Accept-Ranges": "bytes",
            ...corsHeaders,
          },
        });
      }
      return jResp({ ok: false, error: `R2 资源读取失败 (${upstream.status})` }, upstream.status);
    }
    const extra = {};
    const upContentRange = upstream.headers.get("Content-Range");
    const upContentLength = upstream.headers.get("Content-Length");
    const upEtag = upstream.headers.get("ETag");
    if (upContentRange) extra["Content-Range"] = upContentRange;
    if (upContentLength) extra["Content-Length"] = upContentLength;
    if (upEtag) extra.ETag = upEtag;

    const resp = new Response(isHead ? null : upstream.body, {
      status: upstream.status,
      headers: buildProxyHeaders(upstream.headers.get("Content-Type"), extra),
    });
    putEdgeCache(resp);
    return resp;
  }

  // 0C. fal.ai 异步队列 Webhook 回调接口（强制 job_id + exp + HMAC-SHA256 验签 + fal CDN 白名单，彻底移除无签名分支）
  if (route === "/webhooks/fal" && request.method === "POST") {
    const authCfg = checkAuthConfig(env);
    if (!authCfg.ok) {
      return jResp({ ok: false, error: authCfg.error }, 503);
    }
    const qJobId = (url.searchParams.get("job_id") || "").trim();
    const qExp = Number.parseInt(url.searchParams.get("exp") || "", 10);
    const qSig = (url.searchParams.get("sig") || "").trim();
    if (!qJobId || !Number.isFinite(qExp) || !qSig) {
      return jResp({ ok: false, error: "缺少 job_id、exp 或 sig 验签参数" }, 401);
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (nowSec > qExp) {
      return jResp({ ok: false, error: "Webhook 签名已过期" }, 401);
    }
    const expectedSig = await computeFalWebhookSig(env, qJobId, qExp);
    if (!expectedSig || !timingSafeEqualStr(qSig, expectedSig)) {
      return jResp({ ok: false, error: "Webhook 签名校验失败" }, 401);
    }

    const job = await env.DB.prepare("SELECT * FROM jobs WHERE id=?").bind(qJobId).first();
    if (!job) {
      return jResp({ ok: false, error: `未找到任务 ${qJobId}` }, 404);
    }

    const body = await request.json().catch(() => ({}));
    const now = new Date().toISOString();
    const statusUpper = String(body.status || "").toUpperCase();
    if (statusUpper === "OK") {
      const provider = findProvider(job.engine);
      const extracted = extractFalOutput(provider, body.payload || body);
      if (!extracted?.remoteUrl) {
        await env.DB.prepare("UPDATE jobs SET status='FAILED', error_msg=?, updated_at=? WHERE id=? AND status NOT IN ('SUCCEEDED','FINALIZING')")
          .bind("fal Webhook 返回 OK 但未提取到有效媒体 URL", now, job.id)
          .run();
        return jResp({ ok: true, job_id: job.id, status: "FAILED" });
      }
      if (!isAllowedFalMediaUrl(env, extracted.remoteUrl)) {
        return jResp({ ok: false, error: "Webhook 媒体 URL 不在受信任的 fal CDN 白名单内" }, 400);
      }
      await finalizeCompletedJob(env, job, extracted, url);
      return jResp({ ok: true, job_id: job.id });
    }

    if (statusUpper === "ERROR" || body.error) {
      const errText = formatFalErrorMessage(body.error || "fal Webhook 任务执行失败", body.payload || null);
      const jParams = safeJsonParse(job.params_json, {});
      const prevRetry = Number(jParams.auto_retry_count || 0);
      const provider = findProvider(job.engine);

      // 针对瞬时 403/429/5xx（如 R2/BFL 并发抓取抖动，非安全过滤/参数校验错）对图像任务自动静默重试 1 次
      if (
        prevRetry < 1 &&
        isTransientFalError(errText) &&
        provider &&
        provider.mediaOutput === "image" &&
        hasEnvKey(env, provider.secretKey) &&
        job.status !== "SUCCEEDED" &&
        job.status !== "FINALIZING"
      ) {
        try {
          const retryWebhookUrl = await makeWebhookUrl(url, env, job.id);
          const refUrls = Array.isArray(jParams.ref_urls) ? jParams.ref_urls.filter(Boolean) : [];
          let retryInput;
          if (provider.id === "fal:flux-pro-fill") {
            retryInput = {
              prompt: job.prompt,
              imageUrl: jParams.base_variant_r2_url || refUrls[0] || "",
              maskUrl: jParams.mask_r2_url || "",
              seed: job.seed ?? jParams.seed ?? null,
              webhookUrl: retryWebhookUrl,
            };
          } else if (provider.id === "fal:gpt-image-2.6-edit") {
            retryInput = {
              prompt: job.prompt,
              imageUrls: refUrls.length > 0 ? refUrls : [jParams.base_variant_r2_url, jParams.sku_ref_url].filter(Boolean),
              maskUrl: jParams.mask_r2_url || "",
              preserveBaseSize: Boolean(jParams.inpaint_mode),
              aspectRatio: jParams.aspect_ratio || "auto",
              webhookUrl: retryWebhookUrl,
            };
          } else if (provider.id === "fal:flux-2-pro-edit") {
            retryInput = {
              prompt: job.prompt,
              imageUrls: refUrls.length > 0 ? refUrls : [jParams.base_variant_r2_url, jParams.sku_ref_url].filter(Boolean),
              preserveBaseSize: Boolean(jParams.inpaint_mode),
              aspectRatio: jParams.aspect_ratio || "auto",
              seed: job.seed ?? jParams.seed ?? null,
              webhookUrl: retryWebhookUrl,
            };
          } else {
            retryInput = {
              prompt: job.prompt,
              imageUrl: refUrls[0] || jParams.base_variant_r2_url || "",
              imageUrls: refUrls,
              aspectRatio: jParams.aspect_ratio || "9:16",
              seed: job.seed ?? jParams.seed ?? null,
              webhookUrl: retryWebhookUrl,
            };
          }
          const retrySub = await provider.submit(env, retryInput);
          const nextParams = { ...jParams, auto_retry_count: prevRetry + 1, last_transient_error: errText };
          await env.DB.prepare(
            `UPDATE jobs
             SET status='QUEUED', external_id=?, status_url=?, response_url=?, params_json=?, error_msg='', updated_at=?
             WHERE id=? AND status NOT IN ('SUCCEEDED','FINALIZING')`
          )
            .bind(
              retrySub.externalId || job.external_id || "",
              retrySub.statusUrl || job.status_url || "",
              retrySub.responseUrl || job.response_url || "",
              JSON.stringify(nextParams),
              now,
              job.id
            )
            .run();
          return jResp({ ok: true, job_id: job.id, retried: true });
        } catch {}
      }

      await env.DB.prepare("UPDATE jobs SET status='FAILED', error_msg=?, updated_at=? WHERE id=? AND status NOT IN ('SUCCEEDED','FINALIZING')")
        .bind(errText, now, job.id)
        .run();
      if (jParams.is_anchor) {
        await failWaitingChildrenForAnchor(env, job.id, `上游锚点回调失败：${errText}`);
      }
      return jResp({ ok: true, job_id: job.id });
    }

    return jResp({ ok: true, job_id: job.id });
  }

  // P0-1 强制鉴权配置守卫：缺少 AUTH_HMAC_SECRET 或 STUDIO_USERS_JSON 时拒绝兜底，统一返回 503
  const authCfg = checkAuthConfig(env);
  if (!authCfg.ok) {
    return jResp({ ok: false, error: authCfg.error }, 503);
  }

  // 0D. v4.6 全云端 Streamable HTTP MCP Server（支持 Cursor / Claude / Windsurf / Antigravity / Dify 等任意 AI 凭 ws_live_... 密钥直连）
  if (route === "/mcp") {
    const internalApiCall = async (subPath, method = "GET", bodyObj = null) => {
      const cleanPath = subPath.startsWith("/") ? subPath : `/${subPath}`;
      const subUrl = new URL(`/api${cleanPath}`, url.origin);
      const segs = subUrl.pathname
        .replace(/^\/api\/?/, "")
        .split("/")
        .filter(Boolean);
      const hdrs = new Headers(request.headers);
      hdrs.set("Content-Type", "application/json");
      const upperMethod = String(method || "GET").toUpperCase();
      const subReq = new Request(subUrl.toString(), {
        method: upperMethod,
        headers: hdrs,
        body:
          bodyObj !== null && bodyObj !== undefined && upperMethod !== "GET" && upperMethod !== "HEAD"
            ? JSON.stringify(bodyObj)
            : undefined,
      });
      const subResp = await onRequest({
        ...context,
        request: subReq,
        params: { route: segs },
        _isInternalMcpSubcall: true,
      });
      const data = await subResp.json().catch(() => ({}));
      if (!subResp.ok || data?.ok === false) {
        throw new Error(data?.error || `内部执行 ${upperMethod} ${cleanPath} 失败 (${subResp.status})`);
      }
      return data;
    };
    return handleMcpHttpRequest(context, { internalApiCall });
  }

  // 1. 登录接口（基础用户名 + 密码，带限速 + PBKDF2 / 常数时间比对，严禁 Cloudflare Access）
  if (route === "/auth/login" && request.method === "POST") {
    const { username, password } = await request.json().catch(() => ({}));
    const uTrim = String(username || "").trim();
    const clientIp =
      request.headers.get("CF-Connecting-IP") ||
      request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
      "unknown";
    const rateKey = `${clientIp}:${uTrim.toLowerCase()}`;

    const rate = await checkLoginRateLimit(env, rateKey);
    if (!rate.allowed) {
      return jResp(
        {
          ok: false,
          error: `登录失败次数过多，请 ${Math.ceil((rate.retryAfterSec || 900) / 60)} 分钟后重试`,
          retry_after_sec: rate.retryAfterSec || 900,
        },
        429
      );
    }

    const users = getUsersMap(env);
    if (!users) {
      return jResp({ ok: false, error: "服务端未配置 STUDIO_USERS_JSON" }, 503);
    }
    const u = users[uTrim];
    const passOk = u ? await verifyUserPassword(u, String(password ?? "")) : false;
    if (!u || !passOk) {
      await recordLoginFailure(env, rateKey);
      return jResp({ ok: false, error: "用户名或密码错误" }, 401);
    }
    await clearLoginFailures(env, rateKey);
    const actorType = u.actor === "ai" || uTrim === "ai-director" ? "ai" : "human";
    const token = await issueToken(env, uTrim, u.role || "成员", actorType);
    return jResp({ ok: true, token, user: { username: uTrim, role: u.role || "成员", actorType } });
  }

  // 1B. v4.5 手机扫码单次实拍底片信息读取（仅限有效单次令牌访问单镜，严禁暴露其他项目或资产）
  if (route === "/mobile/live-plate-info" && request.method === "GET") {
    const mobileToken = (url.searchParams.get("token") || "").trim();
    if (!mobileToken) {
      return jResp({ ok: false, error: "缺少一次性上传令牌 (token)" }, 401);
    }
    const tokenRow = await env.DB.prepare("SELECT * FROM live_upload_tokens WHERE token=?")
      .bind(mobileToken)
      .first()
      .catch(() => null);
    if (!tokenRow) {
      return jResp({ ok: false, error: "上传令牌无效或不存在" }, 401);
    }
    const nowMs = Date.now();
    if (String(tokenRow.used_at || "").trim() !== "") {
      return jResp({ ok: false, error: "该一次性上传令牌已使用，请在电脑端重新生成二维码" }, 410);
    }
    if (!tokenRow.expires_at || Date.parse(tokenRow.expires_at) <= nowMs) {
      return jResp({ ok: false, error: "该上传令牌已过期（有效期 15 分钟），请在电脑端重新生成二维码" }, 410);
    }
    const shot = await env.DB.prepare(
      "SELECT id, code, title, live_shoot_guide_json, live_plate_r2_url FROM shots WHERE id=?"
    )
      .bind(tokenRow.shot_id)
      .first()
      .catch(() => null);
    if (!shot) {
      return jResp({ ok: false, error: "关联分镜不存在" }, 404);
    }
    return jResp({
      ok: true,
      shot_id: shot.id,
      shot_code: shot.code || tokenRow.shot_code || "",
      shot_title: shot.title || "",
      project_id: tokenRow.project_id,
      expires_at: tokenRow.expires_at,
      guide: safeJsonParse(shot.live_shoot_guide_json, {}),
      has_existing_plate: Boolean(String(shot.live_plate_r2_url || "").trim()),
    });
  }

  // 1C. v4.5 实拍底片直传（双鉴权：已登录 Bearer Token 或 15 分钟单次手机上传令牌）
  if (route === "/shots/upload-live-plate" && request.method === "POST") {
    if (!env.ASSETS_BUCKET) {
      return jResp({ ok: false, error: "当前环境未绑定 R2 存储桶 (ASSETS_BUCKET)" }, 500);
    }

    const authUser = await verifyAuth(request, env);
    const ctHeader = String(request.headers.get("Content-Type") || "").toLowerCase();
    let projectId = "";
    let skuId = "";
    let shotId = "";
    let mobileToken = (url.searchParams.get("token") || "").trim();
    let durationSec = 0;
    let filename = "live_plate.mp4";
    let contentType = "video/mp4";
    let fileBytes = null;

    if (ctHeader.includes("multipart/form-data")) {
      const form = await request.formData();
      const file = form.get("file");
      if (!file || typeof file.arrayBuffer !== "function") {
        return jResp({ ok: false, error: "请上传 .mp4 / .mov / .webm 实拍视频文件（字段名 file）" }, 400);
      }
      projectId = String(form.get("project_id") || "").trim();
      skuId = String(form.get("sku_id") || "").trim();
      shotId = String(form.get("shot_id") || "").trim();
      if (!mobileToken) mobileToken = String(form.get("token") || "").trim();
      durationSec = Number(form.get("duration_sec") || 0);
      filename = String(file.name || "live_plate.mp4");
      const rawMime = String(file.type || "").toLowerCase().split(";")[0].trim();
      if (rawMime) contentType = rawMime;
      else if (/\.mov$/i.test(filename)) contentType = "video/quicktime";
      else if (/\.webm$/i.test(filename)) contentType = "video/webm";
      else contentType = "video/mp4";
      fileBytes = new Uint8Array(await file.arrayBuffer());
    } else {
      const body = await request.json().catch(() => ({}));
      projectId = String(body.project_id || "").trim();
      skuId = String(body.sku_id || "").trim();
      shotId = String(body.shot_id || "").trim();
      if (!mobileToken) mobileToken = String(body.token || "").trim();
      durationSec = Number(body.duration_sec || 0);
      filename = String(body.filename || "live_plate.mp4");
      if (!body.data_url && !body.base64) {
        return jResp({ ok: false, error: "请使用 multipart/form-data 上传 file 或传入 data_url / base64" }, 400);
      }
      try {
        const parsed = parseDataUrlBytes(
          body.data_url || `data:${/\.mov$/i.test(filename) ? "video/quicktime" : /\.webm$/i.test(filename) ? "video/webm" : "video/mp4"};base64,${body.base64}`
        );
        fileBytes = parsed.bytes;
        contentType = parsed.contentType || (/\.mov$/i.test(filename) ? "video/quicktime" : /\.webm$/i.test(filename) ? "video/webm" : "video/mp4");
      } catch (e) {
        return jResp({ ok: false, error: `视频 Base64 解码失败：${e.message}` }, 400);
      }
    }

    let actor = "chris";
    let usedMobileToken = "";
    if (!authUser) {
      if (!mobileToken) {
        return jResp({ ok: false, error: "登录已过期或缺少一次性手机上传令牌，请重新登录或扫码" }, 401);
      }
      const tokenRow = await env.DB.prepare("SELECT * FROM live_upload_tokens WHERE token=?")
        .bind(mobileToken)
        .first()
        .catch(() => null);
      if (!tokenRow) {
        return jResp({ ok: false, error: "上传令牌无效或不存在" }, 401);
      }
      if (String(tokenRow.used_at || "").trim() !== "") {
        return jResp({ ok: false, error: "该一次性上传令牌已使用，无法重复上传" }, 410);
      }
      if (!tokenRow.expires_at || Date.parse(tokenRow.expires_at) <= Date.now()) {
        return jResp({ ok: false, error: "该上传令牌已过期（有效期 15 分钟），请重新扫码" }, 410);
      }
      if (shotId && shotId !== tokenRow.shot_id) {
        return jResp({ ok: false, error: "上传令牌仅限指定分镜，与传入 shot_id 不匹配" }, 403);
      }
      projectId = tokenRow.project_id;
      shotId = tokenRow.shot_id;
      skuId = tokenRow.sku_id || "WS-LIP-001";
      actor = tokenRow.created_by || "mobile";
      usedMobileToken = mobileToken;
    } else {
      actor = resolveActor(request, authUser, null);
    }

    if (!shotId) {
      return jResp({ ok: false, error: "缺少目标分镜 shot_id" }, 400);
    }
    const shotRow = await env.DB.prepare("SELECT * FROM shots WHERE id=?").bind(shotId).first().catch(() => null);
    if (!shotRow) {
      return jResp({ ok: false, error: `目标分镜不存在: ${shotId}` }, 404);
    }
    if (!projectId) projectId = shotRow.project_id || "B02-B2_v3";
    if (!skuId) {
      const projRow = await env.DB.prepare("SELECT sku_id FROM projects WHERE id=?").bind(projectId).first().catch(() => null);
      skuId = projRow?.sku_id || "WS-LIP-001";
    }

    if (!fileBytes || fileBytes.byteLength === 0) {
      return jResp({ ok: false, error: "上传的实拍视频文件为空" }, 400);
    }
    if (fileBytes.byteLength > 95 * 1024 * 1024) {
      return jResp({ ok: false, error: "单条实拍底片超过 95MB 上限，请适当裁剪后重试" }, 413);
    }

    const extMatch = filename.match(/\.(mp4|mov|webm)$/i);
    let ext = extMatch ? extMatch[1].toLowerCase() : "";
    const lowMime = String(contentType || "").toLowerCase().split(";")[0].trim();
    if (lowMime === "video/quicktime" || ext === "mov") {
      contentType = "video/quicktime";
      ext = "mov";
    } else if (lowMime === "video/webm" || ext === "webm") {
      contentType = "video/webm";
      ext = "webm";
    } else if (lowMime === "video/mp4" || ext === "mp4") {
      contentType = "video/mp4";
      ext = "mp4";
    } else {
      return jResp({ ok: false, error: `不支持的实拍视频格式：${lowMime || filename}（仅支持 mp4 / mov / webm）` }, 400);
    }

    const now = new Date().toISOString();
    if (usedMobileToken) {
      const consumeRes = await env.DB.prepare(
        "UPDATE live_upload_tokens SET used_at=? WHERE token=? AND COALESCE(used_at,'')='' AND expires_at > ?"
      )
        .bind(now, usedMobileToken, now)
        .run();
      if (Number(consumeRes?.meta?.changes || 0) !== 1) {
        return jResp({ ok: false, error: "该一次性上传令牌已被使用或已过期，请在电脑端重新扫码" }, 409);
      }
    }

    const safeProj = projectId.replace(/[^a-zA-Z0-9._-]/g, "_");
    const safeShotCode = String(shotRow.code || "SHOT").replace(/[^a-zA-Z0-9._-]/g, "_");
    const ts = now.replace(/[-:T.Z]/g, "").slice(0, 14);
    const r2Key = `live_plates/${safeProj}/${safeShotCode}/${ts}.${ext}`;

    try {
      await env.ASSETS_BUCKET.put(r2Key, fileBytes, {
        httpMetadata: { contentType, cacheControl: "public, max-age=31536000, immutable" },
      });
    } catch (err) {
      if (usedMobileToken) {
        await env.DB.prepare("UPDATE live_upload_tokens SET used_at='' WHERE token=?")
          .bind(usedMobileToken)
          .run()
          .catch(() => {});
      }
      return jResp({ ok: false, error: `实拍底片写入 R2 失败：${err.message}` }, 500);
    }

    const r2Url = `${getR2PublicBase(env)}/${r2Key}`;
    let detectedDur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
    let detectedHasAudio = 1;
    try {
      const qc = await inspectMediaQuality(fileBytes, contentType, "video");
      if (!detectedDur && Number(qc?.duration_sec || 0) > 0) detectedDur = Number(qc.duration_sec);
      if (qc?.has_audio !== undefined) detectedHasAudio = Number(qc.has_audio) ? 1 : 0;
    } catch {}
    const finalDur = detectedDur > 0 ? detectedDur : 5.0;

    await env.DB.prepare("UPDATE shots SET live_plate_r2_url=? WHERE id=?").bind(r2Url, shotRow.id).run();

    const jobId = `job_plate_${crypto.randomUUID().slice(0, 10)}`;
    const paramsObj = {
      source_type: usedMobileToken ? "mobile_live_plate" : "live_plate",
      sku_id: skuId,
      filename,
      r2_key: r2Key,
      duration: finalDur,
      trim_in_sec: 0,
      trim_out_sec: finalDur,
      size_bytes: fileBytes.byteLength,
      view_tag: "live_plate",
    };

    await env.DB.prepare(
      `INSERT INTO jobs (id, project_id, shot_id, shot_code, source_variant_id, job_type, engine, external_id, status_url, response_url, prompt, params_json, status, output_r2_url, error_msg, seed, estimated_cost_usd, qc_status, take_role, manual_override, actual_duration_sec, has_audio, trim_in_sec, trim_out_sec, created_by_actor, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, '', 'live_footage', 'live:plate', '', '', '', ?, ?, 'SUCCEEDED', ?, '', NULL, 0, 'ok', 'candidate', 1, ?, ?, 0, ?, 'human', ?, ?, ?)`
    )
      .bind(
        jobId,
        projectId,
        shotRow.id,
        shotRow.code || "LIVE",
        `实拍真品底片 (${shotRow.code || "LIVE"})`,
        JSON.stringify(paramsObj),
        r2Url,
        finalDur,
        detectedHasAudio,
        finalDur,
        actor,
        now,
        now
      )
      .run();

    await upsertR2IndexRow(env, {
      r2Key,
      r2Url,
      sizeBytes: fileBytes.byteLength,
      skuId,
      projectId,
      shotCode: shotRow.code || "",
      assetKind: "video_take",
      displayTitle: `${projectId} · ${shotRow.code || "LIVE"} 实拍真品底片`,
      linkStatus: "linked",
      notes: `实拍底片 (${usedMobileToken ? "手机扫码直传" : "工作台直传"}): ${filename}`,
    }).catch(() => {});
    await env.DB.prepare("UPDATE r2_objects SET view_tag='live_plate' WHERE r2_key=?")
      .bind(r2Key)
      .run()
      .catch(() => {});

    await logActivity(env, {
      projectId,
      actor,
      actionType: "video_ready",
      targetType: "shot",
      targetId: shotRow.id,
      summary: `[${actor}] ${usedMobileToken ? "手机扫码直传" : "上传"} ${shotRow.code} 实拍真品底片 (${(fileBytes.byteLength / 1024 / 1024).toFixed(2)} MB)，已绑定至分镜并就绪 Aleph 2.0 实拍融合`,
      detail: {
        job_id: jobId,
        shot_id: shotRow.id,
        shot_code: shotRow.code,
        r2_key: r2Key,
        r2_url: r2Url,
        duration_sec: finalDur,
        via_mobile_token: Boolean(usedMobileToken),
      },
      createdAt: now,
    });

    const [createdJob, updatedShot] = await Promise.all([
      env.DB.prepare("SELECT * FROM jobs WHERE id=?").bind(jobId).first().catch(() => null),
      env.DB.prepare("SELECT * FROM shots WHERE id=?").bind(shotRow.id).first().catch(() => null),
    ]);

    return jResp({
      ok: true,
      r2_key: r2Key,
      r2_url: r2Url,
      job_id: jobId,
      job: createdJob,
      shot: updatedShot
        ? {
            ...updatedShot,
            shot_mode: updatedShot.shot_mode || "ai_story",
            gaze_mode: updatedShot.gaze_mode || "off_camera",
            live_plate_r2_url: updatedShot.live_plate_r2_url || r2Url,
            live_shoot_guide_json: updatedShot.live_shoot_guide_json || "{}",
          }
        : null,
    });
  }

  // 统一鉴权拦截（支持网页端 HMAC Token、AI_DIRECTOR_TOKEN 与团队成员 ws_live_... API Key）
  const user = await verifyAuth(request, env);
  if (!user) {
    return jResp({ ok: false, error: "登录已过期或未提供有效的望舒 API Key，请重新登录或检查 Authorization 请求头" }, 401);
  }
  if (typeof onUserVerified === "function") {
    onUserVerified(user);
  }

  // v4.6：对使用 ws_live_... API Key 直接访问 REST 接口的请求强制执行 Scope + SKU 范围 + 单日美元预算校验
  const apiKeyGuardResp = await enforceApiKeyRouteGuard({
    request,
    route,
    user,
    env,
    url,
    corsHeaders,
  });
  if (apiKeyGuardResp) return apiKeyGuardResp;

  if (route === "/auth/me" && request.method === "GET") {
    return jResp({ ok: true, user, cloudStatus: getCloudStatus(env), providers: getProvidersCatalog(env) });
  }

  if (route === "/cloud/status" && request.method === "GET") {
    return jResp({ ok: true, cloudStatus: getCloudStatus(env), providers: getProvidersCatalog(env) });
  }

  if (route === "/providers/catalog" && request.method === "GET") {
    return jResp({ ok: true, providers: getProvidersCatalog(env) });
  }

  // 2. 全站工作台启动聚合接口
  if (route === "/bootstrap" && request.method === "GET") {
    const skus = (await env.DB.prepare("SELECT * FROM skus ORDER BY updated_at DESC").all().catch(() => ({ results: [] }))).results || [];
    const skuAssets = (await env.DB.prepare("SELECT * FROM sku_assets ORDER BY sort_order ASC, created_at ASC").all().catch(() => ({ results: [] }))).results || [];
    const projects = (await env.DB.prepare("SELECT * FROM projects ORDER BY updated_at DESC").all()).results || [];

    const reqSkuId = url.searchParams.get("sku_id") || "";
    const activeSkuId = reqSkuId || skus[0]?.id || "WS-LIP-001";
    const skuProjects = activeSkuId === "ALL" ? projects : projects.filter((p) => (p.sku_id || "WS-LIP-001") === activeSkuId);

    const reqProjId = url.searchParams.get("project_id") || "";
    const activeProject =
      projects.find((p) => p.id === reqProjId) ||
      skuProjects[0] ||
      projects[0] ||
      null;
    const activeId = activeProject?.id || "B02-B2_v3";

    const [shots, variants, comments, jobs, models, ciReports, notionAssetCount, r2Count, presets, costSummary, activityLogs, maxSeqRow, sceneR2Rows, sceneNotionRows] = await Promise.all([
      env.DB.prepare("SELECT * FROM shots WHERE project_id=? ORDER BY sort_order ASC").bind(activeId).all().then((r) => r.results || []),
      env.DB.prepare("SELECT * FROM variants WHERE project_id=? ORDER BY version ASC").bind(activeId).all().then((r) => r.results || []),
      env.DB.prepare("SELECT * FROM comments WHERE project_id=? ORDER BY created_at ASC").bind(activeId).all().then((r) => r.results || []),
      env.DB.prepare("SELECT * FROM jobs ORDER BY created_at DESC LIMIT 80").all().then((r) => r.results || []),
      env.DB.prepare("SELECT * FROM signed_models ORDER BY code ASC").all().then((r) => r.results || []).catch(() => []),
      env.DB.prepare("SELECT * FROM ci_reports ORDER BY checked_at DESC LIMIT 20").all().then((r) => r.results || []).catch(() => []),
      env.DB.prepare("SELECT COUNT(*) AS c FROM notion_assets").first().then((r) => Number(r?.c || 0)).catch(() => 0),
      env.DB.prepare("SELECT COUNT(*) AS c FROM r2_objects").first().then((r) => Number(r?.c || 0)).catch(() => 0),
      env.DB.prepare("SELECT * FROM prompt_presets ORDER BY category ASC, created_at ASC").all().then((r) => r.results || []).catch(() => []),
      computeCostSummary(env, activeId),
      env.DB.prepare("SELECT * FROM activity_logs WHERE project_id=? ORDER BY seq DESC LIMIT 60").bind(activeId).all().then((r) => r.results || []).catch(() => []),
      env.DB.prepare("SELECT COALESCE(MAX(seq), 0) AS ms FROM activity_logs WHERE project_id=?").bind(activeId).first().catch(() => ({ ms: 0 })),
      env.DB.prepare("SELECT r2_key, r2_url, display_title, review_status, qc_status FROM r2_objects WHERE r2_key LIKE 'scenes/%' AND COALESCE(is_missing,0)=0 ORDER BY r2_key ASC").all().then((r) => r.results || []).catch(() => []),
      env.DB.prepare("SELECT id, title, asset_type, review_status, r2_url FROM notion_assets WHERE asset_type LIKE '%场景%' AND r2_url LIKE 'http%' ORDER BY updated_at DESC").all().then((r) => r.results || []).catch(() => []),
    ]);

    const seenSceneUrls = new Set();
    const sceneAssets = [];
    for (const row of sceneR2Rows) {
      const k = String(row.r2_key || "");
      const u = String(row.r2_url || "").trim();
      if (!u || seenSceneUrls.has(u) || row.qc_status === "black_frame") continue;
      if (!/\.(png|jpe?g|webp)$/i.test(k) || k.includes("_README") || k.includes("/trash/")) continue;
      seenSceneUrls.add(u);
      const segs = k.split("/");
      const folder = segs[1] || "SCN-01";
      const sceneCode = (folder.match(/^(SCN-\d+)/i) || [null, folder])[1].toUpperCase();
      const baseName = (segs[segs.length - 1] || k).replace(/^\d{8}_\d{6}_/, "").replace(/\.[a-z0-9]+$/i, "");
      sceneAssets.push({
        id: k,
        scene_code: sceneCode,
        folder,
        r2_key: k,
        r2_url: u,
        title: row.display_title || baseName,
        review_status: row.review_status || "已通过",
      });
    }
    for (const row of sceneNotionRows) {
      const u = String(row.r2_url || "").trim();
      if (!u || seenSceneUrls.has(u)) continue;
      const st = String(row.review_status || "");
      if (st && /淘汰|驳回|作废/.test(st)) continue;
      seenSceneUrls.add(u);
      const m = String(row.title || "").match(/(SCN-\d+)/i);
      sceneAssets.push({
        id: row.id,
        scene_code: m ? m[1].toUpperCase() : "SCN-01",
        folder: "notion_scenes",
        r2_key: "",
        r2_url: u,
        title: row.title || "场景空间母版",
        review_status: st || "已通过",
      });
    }

    const normalizedShots = shots.map((s) => ({
      ...s,
      shot_mode: s.shot_mode || "ai_story",
      gaze_mode: s.gaze_mode || "off_camera",
      live_plate_r2_url: s.live_plate_r2_url || "",
      live_shoot_guide_json: s.live_shoot_guide_json || "{}",
    }));

    const normalizedSkuAssets = skuAssets.map((a) => ({
      ...a,
      view_tag: a.view_tag || inferSkuViewTag(a),
    }));

    const normalizedModels = models.map((m) => {
      const explicitGaze = safeJsonParse(m.gaze_tags_json, {});
      const anglesObj = safeJsonParse(m.angles_json, {});
      const mergedGazeTags = {
        ...(explicitGaze && typeof explicitGaze === "object" && !Array.isArray(explicitGaze) ? explicitGaze : {}),
      };
      if (anglesObj && typeof anglesObj === "object") {
        for (const [angleKey, angleUrl] of Object.entries(anglesObj)) {
          if (mergedGazeTags[angleKey] !== "off_camera" && mergedGazeTags[angleKey] !== "direct") {
            mergedGazeTags[angleKey] = inferModelGazeTag(
              `${angleKey} ${String(angleUrl || "")}`,
              mergedGazeTags
            );
          }
        }
      }
      return {
        ...m,
        gaze_tags_json: JSON.stringify(mergedGazeTags),
        gaze_tags: mergedGazeTags,
      };
    });

    const brandKnowledge = await listBrandKnowledge(env, { includeArchived: false, limit: 150, user }).catch(
      () => []
    );
    const knowledgePendingCount = brandKnowledge.filter(
      (k) => k.status === "proposed" || k.has_pending_proposal
    ).length;

    return jResp({
      ok: true,
      user: { ...user, isAdmin: isStudioAdmin(user, env) },
      cloudStatus: getCloudStatus(env),
      providers: getProvidersCatalog(env),
      skus,
      skuAssets: normalizedSkuAssets,
      sceneAssets,
      activeSkuId,
      projects,
      activeProjectId: activeId,
      shots: normalizedShots,
      variants,
      comments,
      jobs,
      models: normalizedModels,
      ciReports,
      presets,
      brandKnowledge,
      knowledgeCategories: KNOWLEDGE_CATEGORIES,
      rolePresets: ROLE_PRESET_META,
      scopesCatalog: ALL_API_SCOPES,
      costSummary,
      activityLogs,
      latestActivitySeq: Number(maxSeqRow?.ms || 0),
      serverTime: new Date().toISOString(),
      counts: {
        notionAssets: notionAssetCount,
        r2Objects: r2Count,
        knowledgeActive: brandKnowledge.filter((k) => k.status === "active").length,
        knowledgePending: knowledgePendingCount,
      },
    });
  }

  // 2B. ==================== v4.5 三轨混合流水线与语义标签接口 ====================

  // 更新分镜轨道模式 / 眼神模式 / 实拍指导卡
  if (route === "/shots/mode" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    const shotId = String(body.shot_id || "").trim();
    if (!shotId) {
      return jResp({ ok: false, error: "缺少分镜 shot_id" }, 400);
    }
    const existing = await env.DB.prepare("SELECT * FROM shots WHERE id=?").bind(shotId).first().catch(() => null);
    if (!existing) {
      return jResp({ ok: false, error: `分镜不存在: ${shotId}` }, 404);
    }
    const projectId = String(body.project_id || existing.project_id || "").trim();
    const actor = resolveActor(request, user, body);
    const isAi = isAiActorRequest(request, user, body);
    const pauseBlock = await checkAiPausedGuard(env, projectId, isAi, corsHeaders);
    if (pauseBlock) return pauseBlock;

    const validShotModes = ["ai_story", "live_relight", "hybrid_inpaint"];
    const validGazeModes = ["off_camera", "direct"];

    let nextShotMode = existing.shot_mode || "ai_story";
    if (body.shot_mode !== undefined && body.shot_mode !== null && body.shot_mode !== "") {
      const m = String(body.shot_mode).trim();
      if (!validShotModes.includes(m)) {
        return jResp({ ok: false, error: `无效的轨道模式 shot_mode：${m}（仅允许 ai_story / live_relight / hybrid_inpaint）` }, 400);
      }
      nextShotMode = m;
    }

    let nextGazeMode = existing.gaze_mode || "off_camera";
    if (body.gaze_mode !== undefined && body.gaze_mode !== null && body.gaze_mode !== "") {
      const g = String(body.gaze_mode).trim();
      if (!validGazeModes.includes(g)) {
        return jResp({ ok: false, error: `无效的眼神模式 gaze_mode：${g}（仅允许 off_camera / direct）` }, 400);
      }
      nextGazeMode = g;
    }

    let nextGuideJson = existing.live_shoot_guide_json || "{}";
    if (body.live_shoot_guide_json !== undefined) {
      if (typeof body.live_shoot_guide_json === "string") {
        nextGuideJson = body.live_shoot_guide_json.trim() || "{}";
      } else if (body.live_shoot_guide_json && typeof body.live_shoot_guide_json === "object") {
        nextGuideJson = JSON.stringify(body.live_shoot_guide_json);
      }
    }

    let nextIncludeProduct = Number(existing.include_product || 0);
    if (body.include_product !== undefined) {
      nextIncludeProduct = body.include_product ? 1 : 0;
    } else if (nextShotMode === "hybrid_inpaint") {
      nextIncludeProduct = 0;
    }

    await env.DB.prepare(
      "UPDATE shots SET shot_mode=?, gaze_mode=?, live_shoot_guide_json=?, include_product=? WHERE id=?"
    )
      .bind(nextShotMode, nextGazeMode, nextGuideJson, nextIncludeProduct, shotId)
      .run();

    const now = new Date().toISOString();
    const modeLabelMap = {
      ai_story: "A轨·AI剧情",
      live_relight: "B轨·实拍光影融合",
      hybrid_inpaint: "C轨·局部涂抹换物",
    };
    const gazeLabel = nextGazeMode === "direct" ? "直视镜头 (direct)" : "非直视电影眼神 (off_camera)";
    await logActivity(env, {
      projectId,
      actor,
      actionType: "shot_mode_update",
      targetType: "shot",
      targetId: shotId,
      summary: `[${actor}] 更新 ${existing.code} 制作轨道为「${modeLabelMap[nextShotMode] || nextShotMode}」· 眼神「${gazeLabel}」`,
      detail: {
        shot_id: shotId,
        shot_code: existing.code,
        shot_mode: nextShotMode,
        gaze_mode: nextGazeMode,
        include_product: nextIncludeProduct,
      },
      createdAt: now,
    });

    const updated = await env.DB.prepare("SELECT * FROM shots WHERE id=?").bind(shotId).first();
    return jResp({
      ok: true,
      shot: updated
        ? {
            ...updated,
            shot_mode: updated.shot_mode || "ai_story",
            gaze_mode: updated.gaze_mode || "off_camera",
            live_plate_r2_url: updated.live_plate_r2_url || "",
            live_shoot_guide_json: updated.live_shoot_guide_json || "{}",
          }
        : null,
    });
  }

  // 更新 SKU 视角标签 / 模特眼神标签 / R2 对象语义标签
  if (route === "/assets/semantic-tag" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    const target = String(body.target || "").trim();

    if (target === "sku_asset") {
      const id = String(body.id || "").trim();
      const viewTag = String(body.view_tag || "").trim();
      if (!id) return jResp({ ok: false, error: "缺少 SKU 资产 id" }, 400);
      if (!["packshot", "lifestyle", "live_plate"].includes(viewTag)) {
        return jResp({ ok: false, error: `无效的视角标签 view_tag：${viewTag}（仅允许 packshot / lifestyle / live_plate）` }, 400);
      }
      const row = await env.DB.prepare("SELECT * FROM sku_assets WHERE id=?").bind(id).first().catch(() => null);
      if (!row) return jResp({ ok: false, error: `SKU 资产不存在: ${id}` }, 404);
      await env.DB.prepare("UPDATE sku_assets SET view_tag=? WHERE id=?").bind(viewTag, id).run();
      if (row.r2_url) {
        const key = extractR2KeyFromUrl(env, row.r2_url);
        if (key) {
          await env.DB.prepare("UPDATE r2_objects SET view_tag=? WHERE r2_key=? OR r2_url=?")
            .bind(viewTag, key, row.r2_url)
            .run()
            .catch(() => {});
        } else {
          await env.DB.prepare("UPDATE r2_objects SET view_tag=? WHERE r2_url=?")
            .bind(viewTag, row.r2_url)
            .run()
            .catch(() => {});
        }
      }
      return jResp({ ok: true, updated: { target: "sku_asset", id, view_tag: viewTag } });
    }

    if (target === "model_angle") {
      const modelCheck = checkModelCode(body.model_code || "");
      if (!modelCheck.ok) return jResp({ ok: false, error: modelCheck.error }, 400);
      const angleKey = String(body.angle_key || "").trim();
      const gazeTag = String(body.gaze_tag || "").trim();
      if (!angleKey) return jResp({ ok: false, error: "缺少模特角度 angle_key" }, 400);
      if (!["off_camera", "direct"].includes(gazeTag)) {
        return jResp({ ok: false, error: `无效的眼神标签 gaze_tag：${gazeTag}（仅允许 off_camera / direct）` }, 400);
      }
      const mRow = await env.DB.prepare("SELECT * FROM signed_models WHERE code=?").bind(modelCheck.code).first().catch(() => null);
      if (!mRow) return jResp({ ok: false, error: `签约模特不存在: ${modelCheck.code}` }, 404);
      const gazeMap = safeJsonParse(mRow.gaze_tags_json, {});
      gazeMap[angleKey] = gazeTag;
      await env.DB.prepare("UPDATE signed_models SET gaze_tags_json=? WHERE code=?")
        .bind(JSON.stringify(gazeMap), modelCheck.code)
        .run();
      const angles = safeJsonParse(mRow.angles_json, {});
      const angleUrl = String(angles?.[angleKey] || "").trim();
      if (angleUrl) {
        const key = extractR2KeyFromUrl(env, angleUrl);
        if (key) {
          await env.DB.prepare("UPDATE r2_objects SET gaze_tag=? WHERE r2_key=? OR r2_url=?")
            .bind(gazeTag, key, angleUrl)
            .run()
            .catch(() => {});
        } else {
          await env.DB.prepare("UPDATE r2_objects SET gaze_tag=? WHERE r2_url=?")
            .bind(gazeTag, angleUrl)
            .run()
            .catch(() => {});
        }
      }
      return jResp({
        ok: true,
        updated: {
          target: "model_angle",
          model_code: modelCheck.code,
          angle_key: angleKey,
          gaze_tag: gazeTag,
          gaze_tags: gazeMap,
        },
      });
    }

    if (target === "r2_object") {
      const r2Key = String(body.r2_key || "").trim();
      if (!r2Key) return jResp({ ok: false, error: "缺少 r2_key" }, 400);
      const sets = [];
      const binds = [];
      if (body.gaze_tag !== undefined) {
        const gt = String(body.gaze_tag || "").trim();
        if (gt && !["off_camera", "direct"].includes(gt)) {
          return jResp({ ok: false, error: `无效的 gaze_tag：${gt}` }, 400);
        }
        sets.push("gaze_tag=?");
        binds.push(gt);
      }
      if (body.view_tag !== undefined) {
        const vt = String(body.view_tag || "").trim();
        if (vt && !["packshot", "lifestyle", "live_plate"].includes(vt)) {
          return jResp({ ok: false, error: `无效的 view_tag：${vt}` }, 400);
        }
        sets.push("view_tag=?");
        binds.push(vt);
      }
      if (sets.length === 0) {
        return jResp({ ok: false, error: "请提供 gaze_tag 或 view_tag" }, 400);
      }
      binds.push(r2Key);
      await env.DB.prepare(`UPDATE r2_objects SET ${sets.join(", ")} WHERE r2_key=?`).bind(...binds).run();
      return jResp({
        ok: true,
        updated: {
          target: "r2_object",
          r2_key: r2Key,
          ...(body.gaze_tag !== undefined ? { gaze_tag: String(body.gaze_tag || "").trim() } : {}),
          ...(body.view_tag !== undefined ? { view_tag: String(body.view_tag || "").trim() } : {}),
        },
      });
    }

    return jResp({ ok: false, error: "不支持的语义标签目标 target（仅支持 sku_asset / model_angle / r2_object）" }, 400);
  }

  // 生成 15 分钟单次手机实拍上传令牌（严格绑定单个分镜、单次使用）
  if (route === "/shots/live-upload-token" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    const shotId = String(body.shot_id || "").trim();
    if (!shotId) {
      return jResp({ ok: false, error: "缺少目标分镜 shot_id" }, 400);
    }
    const shot = await env.DB.prepare("SELECT * FROM shots WHERE id=?").bind(shotId).first().catch(() => null);
    if (!shot) {
      return jResp({ ok: false, error: `分镜不存在: ${shotId}` }, 404);
    }
    const projectId = String(shot.project_id || body.project_id || "").trim();
    const proj = projectId
      ? await env.DB.prepare("SELECT sku_id FROM projects WHERE id=?").bind(projectId).first().catch(() => null)
      : null;
    const skuId = proj?.sku_id || "WS-LIP-001";
    const actor = resolveActor(request, user, body);

    const randBytes = new Uint8Array(32);
    crypto.getRandomValues(randBytes);
    const token = Array.from(randBytes, (b) => b.toString(16).padStart(2, "0")).join("");
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

    await env.DB.prepare(
      `INSERT INTO live_upload_tokens (token, project_id, shot_id, shot_code, sku_id, created_by, expires_at, used_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, '', ?)`
    )
      .bind(token, projectId, shot.id, shot.code || "", skuId, actor, expiresAt, now)
      .run();

    return jResp({
      ok: true,
      token,
      expires_at: expiresAt,
      upload_url: `${url.origin}/mobile-upload.html?token=${token}`,
      shot: {
        id: shot.id,
        code: shot.code || "",
        title: shot.title || "",
        project_id: projectId,
        live_shoot_guide_json: shot.live_shoot_guide_json || "{}",
      },
    });
  }

  // C 轨真品 SKU 换物精修（POST /api/images/inpaint-sku -> GPT Image 2.6 Edit / FLUX.2 Pro Edit / Flux Kontext Max Multi / Flux Pro Fill）
  if (route === "/images/inpaint-sku" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    const {
      project_id = "",
      shot_id = "",
      base_variant_id = "",
      mask_data_url = "",
      sku_ref_url = "",
      prompt = "",
      provider_id = "fal:gpt-image-2.6-edit",
      seed = null,
      auto_lock = false,
    } = body;

    if (!base_variant_id) {
      return jResp({ ok: false, error: "缺少底图母板 base_variant_id" }, 400);
    }

    const allowedProviders = [
      "fal:gpt-image-2.6-edit",
      "fal:flux-2-pro-edit",
      "fal:flux-kontext-multi",
      "fal:flux-pro-fill",
    ];
    const targetProviderId = allowedProviders.includes(provider_id) ? provider_id : "fal:gpt-image-2.6-edit";
    const needsMask = targetProviderId === "fal:flux-pro-fill";
    const supportsMask = targetProviderId === "fal:flux-pro-fill" || targetProviderId === "fal:gpt-image-2.6-edit";
    const hasMaskData = typeof mask_data_url === "string" && mask_data_url.trim().length > 0;

    if (needsMask && !hasMaskData) {
      return jResp({ ok: false, error: "Flux Pro Fill 必须先在画布上涂抹需要填充的区域以生成蒙版 (mask_data_url)" }, 400);
    }

    const baseVar = await env.DB.prepare("SELECT * FROM variants WHERE id=?").bind(base_variant_id).first().catch(() => null);
    if (!baseVar) {
      return jResp({ ok: false, error: `底图母板不存在: ${base_variant_id}` }, 404);
    }

    const resolvedProjectId = String(project_id || baseVar.project_id || "").trim();
    const resolvedShotId = String(shot_id || baseVar.shot_id || "").trim();
    const actor = resolveActor(request, user, body);
    const isAi = isAiActorRequest(request, user, body);
    const createdByActor = isAi ? "ai" : "human";
    const pauseBlock = await checkAiPausedGuard(env, resolvedProjectId, isAi, corsHeaders);
    if (pauseBlock) return pauseBlock;

    const [proj, shotRow] = await Promise.all([
      env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(resolvedProjectId).first().catch(() => null),
      resolvedShotId
        ? env.DB.prepare("SELECT * FROM shots WHERE id=?").bind(resolvedShotId).first().catch(() => null)
        : Promise.resolve(null),
    ]);
    const skuId = baseVar.sku_id || proj?.sku_id || "WS-LIP-001";
    const skuRow = await env.DB.prepare("SELECT * FROM skus WHERE id=?").bind(skuId).first().catch(() => null);

    const modelCheck = checkModelCode(body.model_code || proj?.model_id || "EU-03");
    if (!modelCheck.ok) {
      return jResp({ ok: false, error: modelCheck.error }, 400);
    }
    const modelCode = modelCheck.code;

    const cleanSkuRefUrl = String(sku_ref_url || "").trim();
    const eliminatedHit = checkEliminatedUrls([baseVar.r2_url, cleanSkuRefUrl].filter(Boolean));
    if (eliminatedHit) {
      return jResp({ ok: false, error: `换物参考素材包含已淘汰模特 ${eliminatedHit}，望舒严禁使用` }, 400);
    }

    const ciIssues = evaluateBrandCi("C轨局部换物指令", prompt || "", false);
    if (ciIssues.length > 0) {
      return jResp({ ok: false, error: `局部换物提示词触发望舒品牌红线拦截：${ciIssues.join("；")}` }, 400);
    }

    const provider = findProvider(targetProviderId);
    if (!provider) {
      return jResp({ ok: false, error: `未找到局部换物引擎：${targetProviderId}` }, 400);
    }
    if (!hasEnvKey(env, provider.secretKey)) {
      return jResp({ ok: false, error: `服务端尚未配置 ${provider.secretKey} 密钥` }, 500);
    }

    const now = new Date().toISOString();
    const safeProj = (resolvedProjectId || "PROJ").replace(/[^a-zA-Z0-9._-]/g, "_");
    const safeShotCode = String(shotRow?.code || baseVar.shot_code || "SHOT").replace(/[^a-zA-Z0-9._-]/g, "_");
    const ts = now.replace(/[-:T.Z]/g, "").slice(0, 14);

    let maskUrl = "";
    if (supportsMask && hasMaskData) {
      let maskParsed;
      try {
        maskParsed = parseDataUrlBytes(mask_data_url);
      } catch (e) {
        return jResp({ ok: false, error: `蒙版 PNG 解码失败：${e.message}` }, 400);
      }
      if (maskParsed.contentType !== "image/png") {
        return jResp({ ok: false, error: `蒙版必须为 PNG 格式（当前为 ${maskParsed.contentType}）` }, 400);
      }
      if (!maskParsed.bytes || maskParsed.bytes.byteLength === 0) {
        return jResp({ ok: false, error: "蒙版 PNG 数据为空" }, 400);
      }
      if (maskParsed.bytes.byteLength > 15 * 1024 * 1024) {
        return jResp({ ok: false, error: "蒙版 PNG 超过 15MB 限制" }, 413);
      }
      if (!env.ASSETS_BUCKET) {
        return jResp({ ok: false, error: "当前环境未绑定 R2 存储桶 (ASSETS_BUCKET)，无法持久化涂抹蒙版" }, 500);
      }

      // 校验蒙版与底图原始像素尺寸 1:1 匹配（GPT Image 2.6 Edit 与 Flux Pro Fill 均要求蒙版分辨率与底图一致）
      const maskDims = readImageHeaderDimensions(maskParsed.bytes);
      let baseDims = null;
      try {
        const baseKey = extractR2KeyFromUrl(env, baseVar.r2_url);
        if (baseKey && env.ASSETS_BUCKET) {
          const baseObj = await env.ASSETS_BUCKET.get(baseKey, { range: { offset: 0, length: 65536 } });
          if (baseObj) {
            baseDims = readImageHeaderDimensions(new Uint8Array(await baseObj.arrayBuffer()));
          }
        }
        if (!baseDims && baseVar.r2_url) {
          const headResp = await fetch(baseVar.r2_url, { headers: { Range: "bytes=0-65535" } });
          if (headResp.ok || headResp.status === 206) {
            baseDims = readImageHeaderDimensions(new Uint8Array(await headResp.arrayBuffer()));
          }
        }
      } catch {}
      if (maskDims && baseDims && (maskDims.width !== baseDims.width || maskDims.height !== baseDims.height)) {
        return jResp(
          {
            ok: false,
            error: `蒙版像素尺寸 (${maskDims.width}×${maskDims.height}) 与底图原始尺寸 (${baseDims.width}×${baseDims.height}) 不一致，请强刷页面 (Cmd/Ctrl+Shift+R) 加载最新画板后重试`,
          },
          400
        );
      }

      const maskKey = `masks/${safeProj}/${safeShotCode}/${ts}_mask.png`;
      await env.ASSETS_BUCKET.put(maskKey, maskParsed.bytes, {
        httpMetadata: { contentType: "image/png", cacheControl: "public, max-age=31536000, immutable" },
      });
      maskUrl = `${getR2PublicBase(env)}/${maskKey}`;

      await upsertR2IndexRow(env, {
        r2Key: maskKey,
        r2Url: maskUrl,
        sizeBytes: maskParsed.bytes.byteLength,
        skuId,
        projectId: resolvedProjectId,
        shotCode: safeShotCode,
        assetKind: "mask",
        displayTitle: `${resolvedProjectId} · ${safeShotCode} 局部换物蒙版`,
        linkStatus: "linked",
        notes: `C轨换物蒙版 (${provider.id})`,
      }).catch(() => {});
    }

    const skuAnchor =
      skuRow?.prompt_anchor?.trim() ||
      "WangShu WS-LIP-001 slender 3.93:1 warm ivory porcelain square lipstick tube (#F4EBDE, 20.5x20.5x68.5mm) with 12mm mirror-gold dome finial (total 80.5mm) and champagne-gold (#DEBA76) plum blossom, single-frame '望舒' seal & WANGSHU serif wordmark";
    const userDirective = String(prompt || "").trim();
    const userHasSpec = userDirective.includes("3.93:1") || userDirective.includes(skuId);

    let rawEditPrompt = "";
    if (provider.id === "fal:gpt-image-2.6-edit") {
      if (cleanSkuRefUrl) {
        const rolePrefix = maskUrl
          ? `Image 1 is the base photograph to edit (white pixels in the mask indicate the editable region; preserve all black masked pixels identically). Image 2 is the authentic WangShu ${skuId} product reference.`
          : `Image 1 is the base photograph to edit. Image 2 is the authentic WangShu ${skuId} product reference.`;
        const preserveSuffix = `Strictly reproduce the exact physical silhouette, proportions, warm ivory porcelain square tube (#F4EBDE), flat 12mm mirror-gold dome finial, champagne-gold plum blossom, single-frame '望舒' seal, and 'WANGSHU' serif wordmark from Image 2, seamlessly matching Image 1's 3200K lighting, depth of field, contact shadows, tabletop reflections, and 35mm film grain.${userHasSpec ? "" : ` (${skuAnchor})`}`;
        rawEditPrompt = userDirective
          ? `${rolePrefix} Director edit instruction: ${userDirective} ${preserveSuffix}`
          : `${rolePrefix} Replace the lipstick product in Image 1 with the authentic product from Image 2. ${preserveSuffix}`;
      } else {
        rawEditPrompt = userDirective
          ? `${userDirective} ${userHasSpec ? "" : skuAnchor}`
          : `Replace ONLY the lipstick in Image 1 with ${skuAnchor}, matching Image 1's 3200K lighting, contact shadows, and 35mm film grain.`;
      }
    } else if (provider.id === "fal:flux-2-pro-edit" || provider.id === "fal:flux-kontext-multi") {
      const rolePrefix = cleanSkuRefUrl
        ? `Image 1 is the base scene photograph to edit; Image 2 is the authentic WangShu ${skuId} product reference.`
        : `Edit Image 1 while preserving composition, lighting, and background.`;
      const preserveSuffix = `Keep Image 1's framing, warm 3200K lighting, background, and any person/hands faithful; ensure the lipstick strictly matches Image 2's authentic slender warm ivory square case (#F4EBDE), flat mirror-gold dome finial, champagne-gold plum blossom, single-frame '望舒' seal, and 'WANGSHU' serif wordmark, naturally updating contact shadows and tabletop reflections.${userHasSpec ? "" : ` (${skuAnchor})`}`;
      rawEditPrompt = userDirective
        ? `${rolePrefix} ${userDirective} ${preserveSuffix}`
        : `${rolePrefix} Replace the lipstick in Image 1 with the authentic product from Image 2. ${preserveSuffix}`;
    } else {
      const fillSuffix = `Replace ONLY the masked region with the exact WangShu lipstick tube${userHasSpec ? "" : ` (${skuAnchor})`}, seamlessly matching 3200K lighting, surface shadows, and 35mm film grain; preserve unmasked regions unchanged.`;
      rawEditPrompt = userDirective ? `${userDirective} ${fillSuffix}` : fillSuffix;
    }

    const compiledPrompt = compileCreativePrompt({
      rawPrompt: rawEditPrompt,
      modelCode,
      skuRow,
      includeProduct: true,
      shadeText: shotRow?.lip_state || "",
    });

    const jobId = `job_${crypto.randomUUID().slice(0, 10)}`;
    const webhookUrl = await makeWebhookUrl(url, env, jobId);
    const parsedSeed = parseOptionalSeed(seed);
    const estCost = Number(estimateJobCostUsd(provider.id, { count: 1 }) || 0);
    const aspectRatio = baseVar.aspect_ratio || shotRow?.aspect_ratio || proj?.aspect_ratio || "9:16";

    const refImageUrls = [baseVar.r2_url, cleanSkuRefUrl].filter(Boolean);
    let sub;
    if (provider.id === "fal:gpt-image-2.6-edit") {
      sub = await provider.submit(env, {
        prompt: compiledPrompt,
        imageUrls: refImageUrls,
        maskUrl,
        preserveBaseSize: true,
        aspectRatio,
        webhookUrl,
      });
    } else if (provider.id === "fal:flux-2-pro-edit") {
      sub = await provider.submit(env, {
        prompt: compiledPrompt,
        imageUrls: refImageUrls,
        preserveBaseSize: true,
        aspectRatio,
        seed: parsedSeed,
        webhookUrl,
      });
    } else if (provider.id === "fal:flux-pro-fill") {
      sub = await provider.submit(env, {
        prompt: compiledPrompt,
        imageUrl: baseVar.r2_url,
        maskUrl,
        seed: parsedSeed,
        webhookUrl,
      });
    } else {
      sub = await provider.submit(env, {
        prompt: compiledPrompt,
        imageUrls: refImageUrls,
        aspectRatio,
        seed: parsedSeed,
        webhookUrl,
      });
    }

    const jobParams = {
      sku_id: skuId,
      inpaint_mode: true,
      base_variant_id: baseVar.id,
      base_variant_r2_url: baseVar.r2_url,
      mask_r2_url: maskUrl,
      sku_ref_url: cleanSkuRefUrl,
      ref_urls: refImageUrls,
      aspect_ratio: aspectRatio,
      frame_role: baseVar.frame_role === "end" ? "end" : "start",
      auto_lock: Boolean(auto_lock),
      seed: parsedSeed,
      tweak_note: maskUrl ? `C轨局部换物 (${provider.id})` : `C轨真品参考精修 (${provider.id})`,
    };

    await env.DB.prepare(
      `INSERT INTO jobs (
         id, project_id, shot_id, shot_code, source_variant_id, job_type, engine,
         external_id, status_url, response_url, prompt, params_json, status,
         seed, estimated_cost_usd, qc_status, take_role, manual_override, created_by_actor, created_by, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 'image_inpaint', ?, ?, ?, ?, ?, ?, 'QUEUED', ?, ?, 'ok', 'candidate', 0, ?, ?, ?, ?)`
    )
      .bind(
        jobId,
        resolvedProjectId,
        resolvedShotId,
        safeShotCode,
        baseVar.id,
        provider.id,
        sub.externalId || "",
        sub.statusUrl || "",
        sub.responseUrl || "",
        compiledPrompt,
        JSON.stringify(jobParams),
        parsedSeed,
        estCost,
        createdByActor,
        actor,
        now,
        now
      )
      .run();

    await logActivity(env, {
      projectId: resolvedProjectId,
      actor,
      actionType: "inpaint_submit",
      targetType: "variant",
      targetId: baseVar.id,
      summary: `${isAi ? "[AI 导演]" : `[${actor}]`} 发起 ${safeShotCode} v${baseVar.version} C 轨局部涂抹换物（${provider.name}）`,
      detail: {
        job_id: jobId,
        base_variant_id: baseVar.id,
        mask_r2_url: maskUrl,
        sku_ref_url: cleanSkuRefUrl,
        provider_id: provider.id,
        auto_lock: Boolean(auto_lock),
        prompt: compiledPrompt,
        estimated_cost_usd: estCost,
      },
      createdAt: now,
    });

    return jResp({
      ok: true,
      job_id: jobId,
      job_ids: [jobId],
      mask_r2_url: maskUrl,
      compiled_prompt: compiledPrompt,
      estimated_cost_usd: estCost,
    });
  }

  // 3. ==================== SKU 数字孪生管理接口 ====================
  if (route === "/skus/upsert" && request.method === "POST") {
    const body = await request.json();
    const rawCode = String(body.code || body.id || "").trim().toUpperCase();
    if (!rawCode || !body.name_zh) {
      return jsonResp({ ok: false, error: "请填写 SKU 编码（如 WS-LIP-002）与中文产品名称" }, 400);
    }
    const ciIssues = evaluateBrandCi(body.name_zh, `${body.selling_points || ""} ${body.prompt_anchor || ""}`, false);
    if (ciIssues.length > 0) {
      return jsonResp({ ok: false, error: `SKU 描述触发品牌合规拦截：${ciIssues.join("；")}` }, 400);
    }

    const now = new Date().toISOString();
    const existing = await env.DB.prepare("SELECT * FROM skus WHERE id=?").bind(rawCode).first();
    const skuRow = {
      id: rawCode,
      code: rawCode,
      name_zh: String(body.name_zh).trim(),
      name_ru: String(body.name_ru ?? existing?.name_ru ?? "").trim(),
      category: String(body.category ?? existing?.category ?? "唇部彩妆").trim(),
      hero_shade: String(body.hero_shade ?? existing?.hero_shade ?? "").trim(),
      shades_json: typeof body.shades_json === "string" ? body.shades_json : JSON.stringify(body.shades || JSON.parse(existing?.shades_json || "[]")),
      specs_json: typeof body.specs_json === "string" ? body.specs_json : JSON.stringify(body.specs || JSON.parse(existing?.specs_json || "{}")),
      prompt_anchor: String(body.prompt_anchor ?? existing?.prompt_anchor ?? "").trim(),
      selling_points: String(body.selling_points ?? existing?.selling_points ?? "").trim(),
      cover_r2_url: String(body.cover_r2_url ?? existing?.cover_r2_url ?? "").trim(),
      notion_page_id: existing?.notion_page_id || "",
      notion_url: existing?.notion_url || "",
      status: String(body.status ?? existing?.status ?? "在售主力").trim(),
      updated_at: now,
    };

    await env.DB.prepare(
      `INSERT OR REPLACE INTO skus (
         id, code, name_zh, name_ru, category, hero_shade, shades_json, specs_json,
         prompt_anchor, selling_points, cover_r2_url, notion_page_id, notion_url, status, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        skuRow.id,
        skuRow.code,
        skuRow.name_zh,
        skuRow.name_ru,
        skuRow.category,
        skuRow.hero_shade,
        skuRow.shades_json,
        skuRow.specs_json,
        skuRow.prompt_anchor,
        skuRow.selling_points,
        skuRow.cover_r2_url,
        skuRow.notion_page_id,
        skuRow.notion_url,
        skuRow.status,
        skuRow.updated_at
      )
      .run();

    let notionSync = { synced: false };
    if (body.sync_notion !== false && env.NOTION_TOKEN) {
      notionSync = await pushSkuToNotion(env, skuRow);
    }
    return jsonResp({ ok: true, sku: skuRow, notion_sync: notionSync });
  }

  if (route === "/skus/assets" && request.method === "POST") {
    const body = await request.json();
    const { sku_id = "WS-LIP-001", asset_role = "packshot", sub_key = "", title, usage_note = "", r2_url, data_url = "", force_override = false } = body;
    let finalR2Url = String(r2_url || "").trim();
    let uploadQc = null;
    if (!finalR2Url && data_url) {
      const { bytes, contentType, ext } = parseDataUrlBytes(data_url);
      if (!isSafeUploadMime(contentType)) {
        return jResp({ ok: false, error: `不支持或存在安全风险的文件类型：${contentType}` }, 400);
      }
      const uploaded = await uploadBytesToR2(env, bytes, `sku/${sku_id}/${asset_role}`, ext, contentType, {
        skuId: sku_id === "GLOBAL_VI" ? "" : sku_id,
        notes: `${sku_id} · ${title || asset_role}`,
      });
      uploadQc = uploaded;
      if (uploaded.qc_status === "black_frame" && !force_override) {
        return jResp(
          {
            ok: false,
            code: "BLACK_FRAME_BLOCKED",
            error: `上传图片触发黑帧/纯黑低熵质检拦截（${uploaded.qc_reason || "纯黑画面"}），禁止绑定为 SKU 参考图。如确认无误可强制覆盖。`,
            qc_status: uploaded.qc_status,
            qc_reason: uploaded.qc_reason,
          },
          400
        );
      }
      finalR2Url = uploaded.r2Url;
    }
    if (!finalR2Url || !title) {
      return jResp({ ok: false, error: "请提供资产标题及 R2 URL（或直接上传图片文件）" }, 400);
    }
    const now = new Date().toISOString();
    const id = `sa_${crypto.randomUUID().slice(0, 10)}`;
    const maxOrd = await env.DB.prepare("SELECT COALESCE(MAX(sort_order), 0) AS mo FROM sku_assets WHERE sku_id=? AND asset_role=?")
      .bind(sku_id, asset_role)
      .first();

    await env.DB.prepare(
      `INSERT INTO sku_assets (id, sku_id, asset_role, sub_key, title, usage_note, r2_url, orig_r2_url, sort_order, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?)`
    )
      .bind(id, sku_id, asset_role, sub_key, title.trim(), usage_note.trim(), finalR2Url, Number(maxOrd?.mo || 0) + 1, now)
      .run();

    // 若该 SKU 尚未设置主图，且上传的是 packshot，则自动设为封面主图
    if (asset_role === "packshot" && sku_id !== "GLOBAL_VI") {
      await env.DB.prepare("UPDATE skus SET cover_r2_url = CASE WHEN cover_r2_url = '' THEN ? ELSE cover_r2_url END WHERE id=?")
        .bind(finalR2Url, sku_id)
        .run();
    }
    return jResp({ ok: true, id, r2_url: finalR2Url, qc_status: uploadQc?.qc_status || "ok" });
  }

  if (route === "/skus/assets" && request.method === "DELETE") {
    const id = url.searchParams.get("id") || "";
    if (!id) return jResp({ ok: false, error: "缺少 id" }, 400);
    await env.DB.prepare("DELETE FROM sku_assets WHERE id=?").bind(id).run();
    return jResp({ ok: true });
  }

  // 4. ==================== 广告企划（平面 image / 视频 video）与动态分镜/版位管理 ====================
  if (route === "/projects/upsert" && request.method === "POST") {
    const body = await request.json();
    const skuId = String(body.sku_id || "WS-LIP-001").trim().toUpperCase();
    const campaignType = body.campaign_type === "image" ? "image" : "video";
    const code = String(body.code || body.id || `${campaignType === "image" ? "IMG" : "VID"}-${Date.now().toString().slice(-5)}`).trim();
    const title = String(body.title || "").trim();
    if (!title) return jResp({ ok: false, error: "请填写企划或脚本标题" }, 400);

    const isAi = isAiActorRequest(request, user, body);
    const pauseBlock = await checkAiPausedGuard(env, code, isAi, corsHeaders);
    if (pauseBlock) return pauseBlock;

    const rawModel = body.model_id !== undefined && body.model_id !== null && String(body.model_id).trim() !== ""
      ? String(body.model_id).trim()
      : "EU-03";
    const modelCheck = checkModelCode(rawModel);
    if (!modelCheck.ok) {
      return jResp({ ok: false, error: modelCheck.error }, 400);
    }
    const modelCode = modelCheck.code;

    const urlHit = checkEliminatedUrls([body.model_ref_url || ""]);
    if (urlHit) {
      return jResp({ ok: false, error: `参考图 URL 包含已淘汰模特 ${urlHit}，望舒仅允许使用 EU-03 / EU-01 / AS-03` }, 400);
    }

    const ciIssues = evaluateBrandCi(title, body.script_body || "", false);
    if (ciIssues.length > 0) {
      return jResp({ ok: false, error: `企划触发望舒品牌红线拦截：${ciIssues.join("；")}` }, 400);
    }

    const modelRow = await env.DB.prepare("SELECT * FROM signed_models WHERE code=?").bind(modelCode).first();
    const skuRow = await env.DB.prepare("SELECT * FROM skus WHERE id=?").bind(skuId).first();
    const existing = await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(code).first();
    const now = new Date().toISOString();

    const projectRow = {
      id: code,
      code,
      title,
      sku_id: skuId,
      campaign_type: campaignType,
      aspect_ratio: body.aspect_ratio || existing?.aspect_ratio || (campaignType === "image" ? "4:5" : "9:16"),
      model_id: modelCode,
      model_name: modelRow?.title || `${modelCode} 签约数字模特`,
      model_ref_url: modelRow?.primary_r2_url || existing?.model_ref_url || "",
      notion_page_id: existing?.notion_page_id || "",
      status: body.status || existing?.status || "制作中",
      sheet_r2_url: existing?.sheet_r2_url || "",
      script_body: String(body.script_body ?? existing?.script_body ?? "").trim(),
      subtitles_json: typeof body.subtitles_json === "string" ? body.subtitles_json : existing?.subtitles_json || "[]",
      vi_overlay_key: body.vi_overlay_key || existing?.vi_overlay_key || "01_wangshu_wordmark_gold",
      brief_json: typeof body.brief_json === "string" ? body.brief_json : JSON.stringify(body.brief || {}),
      updated_at: now,
    };

    // 使用 ON CONFLICT DO UPDATE 严格保留 ai_paused 与 graph_revision（禁止 INSERT OR REPLACE 归零）
    await env.DB.prepare(
      `INSERT INTO projects (
         id, code, title, sku_id, campaign_type, aspect_ratio, model_id, model_name, model_ref_url,
         notion_page_id, status, sheet_r2_url, script_body, subtitles_json, vi_overlay_key, brief_json, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         code = excluded.code,
         title = excluded.title,
         sku_id = excluded.sku_id,
         campaign_type = excluded.campaign_type,
         aspect_ratio = excluded.aspect_ratio,
         model_id = excluded.model_id,
         model_name = excluded.model_name,
         model_ref_url = excluded.model_ref_url,
         status = excluded.status,
         script_body = excluded.script_body,
         subtitles_json = excluded.subtitles_json,
         vi_overlay_key = excluded.vi_overlay_key,
         brief_json = excluded.brief_json,
         updated_at = excluded.updated_at`
    )
      .bind(
        projectRow.id,
        projectRow.code,
        projectRow.title,
        projectRow.sku_id,
        projectRow.campaign_type,
        projectRow.aspect_ratio,
        projectRow.model_id,
        projectRow.model_name,
        projectRow.model_ref_url,
        projectRow.notion_page_id,
        projectRow.status,
        projectRow.sheet_r2_url,
        projectRow.script_body,
        projectRow.subtitles_json,
        projectRow.vi_overlay_key,
        projectRow.brief_json,
        projectRow.updated_at
      )
      .run();

    // 若为新企划，自动使用 AI 导演编排初始分镜或版位
    const existingShots = (await env.DB.prepare("SELECT * FROM shots WHERE project_id=? ORDER BY sort_order ASC").bind(code).all()).results || [];
    let finalShots = existingShots;
    if (existingShots.length === 0) {
      const slotCount = Number(body.slot_count) || (campaignType === "image" ? 3 : 4);
      const plan = await generateSkuCreativePlan(env, {
        skuRow,
        modelCode,
        campaignType,
        theme: projectRow.script_body || projectRow.title,
        slotCount,
        aspectRatio: projectRow.aspect_ratio,
      });
      const defaultProductRef =
        (
          await env.DB.prepare("SELECT r2_url FROM sku_assets WHERE sku_id=? AND asset_role IN ('handheld_ref','packshot') ORDER BY sort_order ASC LIMIT 1")
            .bind(skuId)
            .first()
        )?.r2_url || skuRow?.cover_r2_url || "";

      finalShots = [];
      for (let i = 0; i < plan.slots.length; i++) {
        const sl = plan.slots[i];
        const shotCode = sl.code || `${campaignType === "image" ? "KV" : "M"}-${i + 1}`;
        const shotId = `${code}_${shotCode}`;
        const shotObj = {
          id: shotId,
          project_id: code,
          code: shotCode,
          sort_order: i + 1,
          title: sl.title || shotCode,
          lip_state: sl.lip_state || skuRow?.hero_shade || "默认妆效",
          default_motion_prompt: sl.motion_prompt || "",
          edit_duration: Number(sl.edit_duration || (campaignType === "image" ? 0 : 3.2)),
          include_product: sl.include_product ? 1 : 0,
          product_ref_url: sl.include_product ? defaultProductRef : "",
          model_angle: "02_3quarter_left",
          aspect_ratio: projectRow.aspect_ratio,
          ru_subtitle: sl.ru_subtitle || "",
        };
        await env.DB.prepare(
          `INSERT INTO shots (
             id, project_id, code, sort_order, title, lip_state, default_motion_prompt, edit_duration,
             include_product, product_ref_url, model_angle, aspect_ratio, ru_subtitle
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             code=excluded.code, sort_order=excluded.sort_order, title=excluded.title,
             lip_state=excluded.lip_state, default_motion_prompt=excluded.default_motion_prompt,
             edit_duration=excluded.edit_duration, include_product=excluded.include_product,
             product_ref_url=excluded.product_ref_url, model_angle=excluded.model_angle,
             aspect_ratio=excluded.aspect_ratio, ru_subtitle=excluded.ru_subtitle`
        )
          .bind(
            shotObj.id,
            shotObj.project_id,
            shotObj.code,
            shotObj.sort_order,
            shotObj.title,
            shotObj.lip_state,
            shotObj.default_motion_prompt,
            shotObj.edit_duration,
            shotObj.include_product,
            shotObj.product_ref_url,
            shotObj.model_angle,
            shotObj.aspect_ratio,
            shotObj.ru_subtitle
          )
          .run();
        finalShots.push({ ...shotObj, suggested_prompt: sl.prompt || "" });
      }
    }

    let notionSync = { synced: false };
    if (body.sync_notion !== false && env.NOTION_TOKEN) {
      notionSync = await pushCampaignToNotion(env, projectRow, finalShots);
    }

    return jResp({
      ok: true,
      project: { ...projectRow, ai_paused: Number(existing?.ai_paused || 0), graph_revision: Number(existing?.graph_revision || 1) },
      shots: finalShots,
      notion_sync: notionSync,
    });
  }

  if (route === "/assist/plan" && request.method === "POST") {
    const { sku_id = "WS-LIP-001", model_code = "EU-03", campaign_type = "video", theme = "", slot_count = 4, aspect_ratio = "9:16" } =
      await request.json();
    const modelCheck = checkModelCode(model_code || "EU-03");
    if (!modelCheck.ok) return jResp({ ok: false, error: modelCheck.error }, 400);
    const skuRow = await env.DB.prepare("SELECT * FROM skus WHERE id=?").bind(sku_id).first();
    const plan = await generateSkuCreativePlan(env, {
      skuRow,
      modelCode: modelCheck.code,
      campaignType: campaign_type,
      theme,
      slotCount: slot_count,
      aspectRatio: aspect_ratio,
    });
    return jResp({ ok: true, ...plan });
  }

  if (route === "/shots/upsert" && request.method === "POST") {
    const body = await request.json();
    if (!body.project_id) return jResp({ ok: false, error: "缺少 project_id" }, 400);
    const actor = resolveActor(request, user, body);
    const isAi = isAiActorRequest(request, user, body);
    const pauseBlock = await checkAiPausedGuard(env, body.project_id, isAi, corsHeaders);
    if (pauseBlock) return pauseBlock;

    const existingCount = await env.DB.prepare("SELECT COALESCE(MAX(sort_order), 0) AS mo FROM shots WHERE project_id=?")
      .bind(body.project_id)
      .first();
    const nextOrder = Number(existingCount?.mo || 0) + 1;
    const shotCode = String(body.code || `S-${nextOrder}`).trim();
    const shotId = body.id || `${body.project_id}_${shotCode}`;
    const existing = await env.DB.prepare("SELECT * FROM shots WHERE id=?").bind(shotId).first();

    const row = {
      id: shotId,
      project_id: body.project_id,
      code: shotCode,
      sort_order: Number(body.sort_order ?? existing?.sort_order ?? nextOrder),
      title: String(body.title ?? existing?.title ?? `${shotCode} 新分镜/版位`).trim(),
      lip_state: String(body.lip_state ?? existing?.lip_state ?? "经典缎光正红（涂后）").trim(),
      default_motion_prompt: String(body.default_motion_prompt ?? existing?.default_motion_prompt ?? "").trim(),
      edit_duration: Number(body.edit_duration ?? existing?.edit_duration ?? 3.2),
      include_product: Number(body.include_product ?? existing?.include_product ?? 0) ? 1 : 0,
      product_ref_url: String(body.product_ref_url ?? existing?.product_ref_url ?? "").trim(),
      model_angle: String(body.model_angle ?? existing?.model_angle ?? "02_3quarter_left").trim(),
      aspect_ratio: String(body.aspect_ratio ?? existing?.aspect_ratio ?? "9:16").trim(),
      ru_subtitle: String(body.ru_subtitle ?? existing?.ru_subtitle ?? "").trim(),
      locked_video_job_id: String(body.locked_video_job_id ?? existing?.locked_video_job_id ?? "").trim(),
    };

    await env.DB.prepare(
      `INSERT INTO shots (
         id, project_id, code, sort_order, title, lip_state, default_motion_prompt, edit_duration,
         include_product, product_ref_url, model_angle, aspect_ratio, ru_subtitle, locked_video_job_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         code=excluded.code, sort_order=excluded.sort_order, title=excluded.title,
         lip_state=excluded.lip_state, default_motion_prompt=excluded.default_motion_prompt,
         edit_duration=excluded.edit_duration, include_product=excluded.include_product,
         product_ref_url=excluded.product_ref_url, model_angle=excluded.model_angle,
         aspect_ratio=excluded.aspect_ratio, ru_subtitle=excluded.ru_subtitle,
         locked_video_job_id=excluded.locked_video_job_id`
    )
      .bind(
        row.id,
        row.project_id,
        row.code,
        row.sort_order,
        row.title,
        row.lip_state,
        row.default_motion_prompt,
        row.edit_duration,
        row.include_product,
        row.product_ref_url,
        row.model_angle,
        row.aspect_ratio,
        row.ru_subtitle,
        row.locked_video_job_id
      )
      .run();

    await logActivity(env, {
      projectId: row.project_id,
      actor,
      actionType: isAi ? "storyboard_publish" : "human_override",
      targetType: "shot",
      targetId: row.id,
      summary: `${isAi ? "[AI 导演]" : `[${actor}]`} ${existing ? "更新分镜参数" : "新增分镜"} ${row.code} · ${row.title}`,
      detail: {
        shot_id: row.id,
        shot_code: row.code,
        prompt: row.default_motion_prompt || row.title,
        ru_subtitle: row.ru_subtitle,
        manual_override: isAi ? 0 : 1,
      },
    });

    return jResp({ ok: true, shot: row });
  }

  if (route === "/shots/reorder" && request.method === "POST") {
    const reqBody = await request.json();
    const { project_id, ordered_shot_ids = [] } = reqBody;
    if (!project_id || !Array.isArray(ordered_shot_ids)) {
      return jResp({ ok: false, error: "请传入 ordered_shot_ids 数组" }, 400);
    }
    const isAi = isAiActorRequest(request, user, reqBody);
    const pauseBlock = await checkAiPausedGuard(env, project_id, isAi, corsHeaders);
    if (pauseBlock) return pauseBlock;

    const stmts = ordered_shot_ids.map((sid, i) =>
      env.DB.prepare("UPDATE shots SET sort_order=? WHERE id=? AND project_id=?").bind(i + 1, sid, project_id)
    );
    await runD1Batch(env, stmts);
    return jResp({ ok: true });
  }

  if (route === "/shots/delete" && request.method === "POST") {
    const reqBody = await request.json();
    const { shot_id } = reqBody;
    if (!shot_id) return jResp({ ok: false, error: "缺少 shot_id" }, 400);
    const shotRow = await env.DB.prepare("SELECT * FROM shots WHERE id=?").bind(shot_id).first().catch(() => null);
    const isAi = isAiActorRequest(request, user, reqBody);
    if (shotRow) {
      const pauseBlock = await checkAiPausedGuard(env, shotRow.project_id, isAi, corsHeaders);
      if (pauseBlock) return pauseBlock;
    }
    if (isAi) {
      const [humanVar, humanJob] = await Promise.all([
        env.DB.prepare("SELECT id FROM variants WHERE shot_id=? AND manual_override=1 LIMIT 1").bind(shot_id).first().catch(() => null),
        env.DB.prepare("SELECT id FROM jobs WHERE shot_id=? AND manual_override=1 LIMIT 1").bind(shot_id).first().catch(() => null),
      ]);
      if (humanVar || humanJob) {
        return jResp({ ok: false, code: "HUMAN_OVERRIDE_LOCKED", error: "该镜头包含主理人已人工锁定的母板或主 Take，禁止 AI 删除" }, 403);
      }
    }
    await runD1Batch(env, [
      env.DB.prepare("DELETE FROM shots WHERE id=?").bind(shot_id),
      env.DB.prepare("DELETE FROM variants WHERE shot_id=?").bind(shot_id),
    ]);
    return jResp({ ok: true });
  }

  if (route === "/shots/lock-video" && request.method === "POST") {
    const body = await request.json();
    const { shot_id, job_id, force_override = false, override_reason = "" } = body;
    if (!shot_id) return jResp({ ok: false, error: "缺少 shot_id" }, 400);
    const shotRow = await env.DB.prepare("SELECT * FROM shots WHERE id=?").bind(shot_id).first().catch(() => null);
    const actor = resolveActor(request, user, body);
    const isAi = isAiActorRequest(request, user, body);
    if (shotRow) {
      const pauseBlock = await checkAiPausedGuard(env, shotRow.project_id, isAi, corsHeaders);
      if (pauseBlock) return pauseBlock;
    }

    const targetJob = job_id ? await env.DB.prepare("SELECT * FROM jobs WHERE id=?").bind(job_id).first().catch(() => null) : null;
    if (job_id && !targetJob) return jResp({ ok: false, error: "未找到对应视频任务" }, 404);

    if (isAi) {
      if (targetJob && Number(targetJob.manual_override || 0) === 1) {
        return jResp({ ok: false, code: "HUMAN_OVERRIDE_LOCKED", error: "该视频 Take 已由主理人锁定（manual_override=1），禁止 AI 修改" }, 403);
      }
      const humanLocked = await env.DB.prepare(
        "SELECT id FROM jobs WHERE shot_id=? AND take_role='primary' AND manual_override=1 LIMIT 1"
      )
        .bind(shot_id)
        .first()
        .catch(() => null);
      if (humanLocked && humanLocked.id !== job_id) {
        return jResp({ ok: false, code: "HUMAN_OVERRIDE_LOCKED", error: "该镜头主 Take 已由主理人锁定（manual_override=1），AI 不得覆盖" }, 403);
      }
    }

    if (targetJob && targetJob.qc_status === "black_frame" && !force_override) {
      return jResp(
        {
          ok: false,
          code: "BLACK_FRAME_BLOCKED",
          error: "该视频 Take 触发黑帧/低熵质检告警，禁止直接锁定为主轨 Take。请改写安全提示词重绘或显式确认强制覆盖。",
        },
        400
      );
    }

    await env.DB.prepare("UPDATE shots SET locked_video_job_id=? WHERE id=?").bind(job_id || "", shot_id).run();
    if (job_id) {
      await env.DB.prepare("UPDATE jobs SET take_role='primary', manual_override=?, updated_at=? WHERE id=?")
        .bind(isAi ? 0 : 1, new Date().toISOString(), job_id)
        .run()
        .catch(() => {});
      if (shotRow) {
        await logActivity(env, {
          projectId: shotRow.project_id,
          actor,
          actionType: isAi ? "take_selected" : "human_override",
          targetType: "job",
          targetId: job_id,
          summary: `${isAi ? "[AI 导演]" : `[${actor}]`} 锁定 ${shotRow.code} 主轨视频 Take (${job_id})${force_override ? "（强行覆盖黑帧告警）" : ""}`,
          detail: {
            shot_id,
            job_id,
            node_id: `node_${shotRow.project_id}_job_${job_id}`,
            take_role: "primary",
            manual_override: isAi ? 0 : 1,
            force_override: Boolean(force_override),
            override_reason: String(override_reason || "").trim(),
          },
        });
      }
    }
    return jResp({ ok: true });
  }

  // 5. ==================== 版本选片状态流转与批注 ====================
  if (route === "/variants/status" && request.method === "POST") {
    const body = await request.json();
    const { variant_id, status, frame_role: reqFrameRole = "", force_override = false, override_reason = "" } = body;
    const target = await env.DB.prepare("SELECT * FROM variants WHERE id=?").bind(variant_id).first();
    if (!target) return jResp({ ok: false, error: "未找到该分镜帧版本" }, 404);

    const frameRole =
      reqFrameRole === "end" ? "end" : reqFrameRole === "start" ? "start" : target.frame_role === "end" ? "end" : "start";
    const roleLabelZh = frameRole === "end" ? "尾帧 (End Frame)" : "首帧 (Start Frame)";

    const actor = resolveActor(request, user, body);
    const isAi = isAiActorRequest(request, user, body);
    const pauseBlock = await checkAiPausedGuard(env, target.project_id, isAi, corsHeaders);
    if (pauseBlock) return pauseBlock;

    // P0-2 人工介入保护：严禁 AI 修改主理人已人工锁定 (manual_override=1) 的分镜帧本身，或覆盖同槽位已人工锁定的定稿帧
    if (isAi) {
      if (Number(target.manual_override || 0) === 1) {
        return jResp(
          {
            ok: false,
            code: "HUMAN_OVERRIDE_LOCKED",
            error: `禁止 AI 修改主理人已人工锁定的${roleLabelZh} (${target.shot_code} v${target.version})`,
          },
          403
        );
      }
      const humanLocked = await env.DB.prepare(
        "SELECT id, version, locked_by FROM variants WHERE shot_id=? AND COALESCE(frame_role,'start')=? AND status='locked' AND manual_override=1 LIMIT 1"
      )
        .bind(target.shot_id, frameRole)
        .first()
        .catch(() => null);
      if (humanLocked && humanLocked.id !== variant_id) {
        if (status === "locked") {
          await env.DB.prepare("UPDATE variants SET status='candidate' WHERE id=?").bind(variant_id).run();
          await logActivity(env, {
            projectId: target.project_id,
            actor,
            actionType: "human_override",
            targetType: "variant",
            targetId: variant_id,
            summary: `[保护拦截] ${target.shot_code} 已有主理人锁定${roleLabelZh} v${humanLocked.version}，AI 版本 v${target.version} 仅保留为 candidate 候选`,
            detail: {
              variant_id,
              frame_role: frameRole,
              protected_variant_id: humanLocked.id,
              node_id: `node_${target.project_id}_shot_${target.shot_id}`,
              prompt: target.prompt || "",
              seed: target.seed ?? null,
              protected_by_human: true,
            },
          });
          return jResp(
            {
              ok: false,
              code: "HUMAN_OVERRIDE_LOCKED",
              status: "candidate",
              protected_by_human: true,
              error: `该镜头${roleLabelZh}已有主理人手动锁定版本（manual_override=1），AI 禁止覆盖锁定，仅保留为 candidate 候选`,
            },
            403
          );
        }
      }
    }

    // P1-2 黑帧废片锁定拦截
    if (status === "locked" && target.qc_status === "black_frame" && !force_override) {
      return jResp(
        {
          ok: false,
          code: "BLACK_FRAME_BLOCKED",
          error: `该版本 (${target.shot_code} v${target.version}) 触发黑帧/纯黑低熵质检告警，禁止直接锁定为定稿分镜帧。请点击「安全化改写重绘」或显式确认强制覆盖。`,
          qc_status: target.qc_status,
        },
        400
      );
    }

    const now = new Date().toISOString();
    const nextManualOverride = !isAi && (status === "locked" || status === "needs_tweak") ? 1 : Number(target.manual_override || 0);

    if (status === "locked") {
      // 仅互斥同分镜、同槽位（start 与 end 互不干扰，支持单分镜同时定稿首帧 + 尾帧）
      await env.DB.prepare(
        "UPDATE variants SET status='candidate', locked_by='' WHERE shot_id=? AND COALESCE(frame_role,'start')=? AND status='locked'"
      )
        .bind(target.shot_id, frameRole)
        .run();
      const notionId = await upsertAssetToNotion(env, {
        existingPageId: target.notion_asset_id || "",
        title: `[LOCKED-${frameRole.toUpperCase()}] ${target.project_id}_${target.shot_code}_v${target.version} (by ${actor})`,
        r2Url: target.r2_url,
        assetType: frameRole === "end" ? "视频尾帧" : "视频首帧",
        statusName: "已入选",
        modelName: target.engine,
        prompt: target.prompt,
        skuId: target.sku_id || "WS-LIP-001",
        projectId: target.project_id,
      });
      await env.DB.prepare(
        "UPDATE variants SET status='locked', frame_role=?, locked_by=?, notion_asset_id=?, manual_override=? WHERE id=?"
      )
        .bind(frameRole, actor, notionId || target.notion_asset_id || "", nextManualOverride, variant_id)
        .run();
      if (target.shot_id) {
        if (frameRole === "end") {
          await env.DB.prepare("UPDATE shots SET locked_end_variant_id=? WHERE id=?")
            .bind(variant_id, target.shot_id)
            .run()
            .catch(() => {});
        } else {
          await env.DB.prepare("UPDATE shots SET locked_start_variant_id=? WHERE id=?")
            .bind(variant_id, target.shot_id)
            .run()
            .catch(() => {});
        }
      }
    } else {
      await env.DB.prepare(
        "UPDATE variants SET status=?, frame_role=?, locked_by=CASE WHEN ?='locked' THEN locked_by ELSE '' END, manual_override=? WHERE id=?"
      )
        .bind(status, frameRole, status, nextManualOverride, variant_id)
        .run();
      if (target.shot_id) {
        if (frameRole === "end") {
          await env.DB.prepare("UPDATE shots SET locked_end_variant_id='' WHERE id=? AND locked_end_variant_id=?")
            .bind(target.shot_id, variant_id)
            .run()
            .catch(() => {});
        } else {
          await env.DB.prepare("UPDATE shots SET locked_start_variant_id='' WHERE id=? AND locked_start_variant_id=?")
            .bind(target.shot_id, variant_id)
            .run()
            .catch(() => {});
        }
      }
    }

    // 同步画布中对应的分镜槽位节点（支持按 ref_id 或 shot_id 匹配）
    const matchingNode =
      (await env.DB.prepare("SELECT * FROM canvas_nodes WHERE project_id=? AND id=? LIMIT 1")
        .bind(target.project_id, `node_${target.project_id}_shot_${target.shot_id}`)
        .first()
        .catch(() => null)) ||
      (await env.DB.prepare("SELECT * FROM canvas_nodes WHERE project_id=? AND ref_id=? LIMIT 1")
        .bind(target.project_id, variant_id)
        .first()
        .catch(() => null));
    if (matchingNode) {
      const cfg = safeJsonParse(matchingNode.config_json, {});
      if (frameRole === "end") {
        cfg.end_variant_id = status === "locked" ? variant_id : cfg.end_variant_id;
        cfg.end_r2_url = target.r2_url || cfg.end_r2_url || "";
        cfg.end_version = target.version;
        cfg.end_status = status;
        cfg.has_end_frame = Boolean(cfg.end_r2_url);
      } else {
        cfg.start_variant_id = variant_id;
        cfg.start_r2_url = target.r2_url || cfg.start_r2_url || "";
        cfg.start_version = target.version;
        cfg.start_status = status;
        cfg.status = status;
        cfg.manual_override = nextManualOverride;
        cfg.locked_by = status === "locked" ? actor : "";
      }
      await env.DB.prepare("UPDATE canvas_nodes SET config_json=?, updated_at=? WHERE project_id=? AND id=?")
        .bind(JSON.stringify(cfg), now, target.project_id, matchingNode.id)
        .run()
        .catch(() => {});
    }

    await logActivity(env, {
      projectId: target.project_id,
      actor,
      actionType: !isAi ? "human_override" : "take_selected",
      targetType: "variant",
      targetId: variant_id,
      summary:
        status === "locked"
          ? `${isAi ? "[AI 导演]" : `[${actor}]`} 锁定 ${target.shot_code} v${target.version} 为定稿${roleLabelZh}${!isAi ? "（已开启人工锁定保护）" : ""}${force_override ? "（强制覆盖黑帧告警）" : ""}`
          : `${isAi ? "[AI 导演]" : `[${actor}]`} 将 ${target.shot_code} v${target.version} (${roleLabelZh}) 标记为 ${status}`,
      detail: {
        variant_id,
        frame_role: frameRole,
        shot_id: target.shot_id,
        shot_code: target.shot_code,
        version: target.version,
        status,
        node_id: matchingNode?.id || `node_${target.project_id}_shot_${target.shot_id}`,
        prompt: target.prompt || "",
        model: target.engine || "",
        seed: target.seed ?? null,
        manual_override: nextManualOverride,
        force_override: Boolean(force_override),
        override_reason: String(override_reason || "").trim(),
      },
      createdAt: now,
    });

    return jResp({ ok: true, frame_role: frameRole, manual_override: nextManualOverride });
  }

  if (route === "/comments" && request.method === "POST") {
    const reqBody = await request.json();
    const { variant_id, project_id, body } = reqBody;
    if (!body || !body.trim()) return jResp({ ok: false, error: "批注内容不能为空" }, 400);
    const actor = resolveActor(request, user, reqBody);
    const isAi = isAiActorRequest(request, user, reqBody);
    const pauseBlock = await checkAiPausedGuard(env, project_id, isAi, corsHeaders);
    if (pauseBlock) return pauseBlock;

    const item = {
      id: `cmt_${crypto.randomUUID().slice(0, 10)}`,
      variant_id,
      project_id,
      author: actor,
      role: isAi ? "AI 导演" : user.role,
      body: body.trim(),
      created_at: new Date().toISOString(),
    };
    await env.DB.prepare(
      "INSERT INTO comments (id, variant_id, project_id, author, role, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
    )
      .bind(item.id, item.variant_id, item.project_id, item.author, item.role, item.body, item.created_at)
      .run();

    await logActivity(env, {
      projectId: project_id,
      actor,
      actionType: isAi ? "storyboard_publish" : "human_override",
      targetType: "variant",
      targetId: variant_id || item.id,
      summary: `${isAi ? "[AI 导演]" : `[${actor}]`} 添加审片批注：${item.body.slice(0, 60)}`,
      detail: {
        comment_id: item.id,
        variant_id,
        node_id: variant_id ? `node_${project_id}_var_${variant_id}` : "",
        prompt: item.body,
        manual_override: isAi ? 0 : 1,
      },
      createdAt: item.created_at,
    });

    return jResp({ ok: true, comment: item });
  }

  // 6. ==================== 统一可插拔多引擎 AI 创作接口 (/api/generate) ====================
  if (route === "/generate" && request.method === "POST") {
    const body = await request.json();
    const actor = resolveActor(request, user, body);
    const isAi = isAiActorRequest(request, user, body);
    const createdByActor = isAi ? "ai" : "human";
    const pauseBlock = await checkAiPausedGuard(env, body.project_id || "", isAi, corsHeaders);
    if (pauseBlock) return pauseBlock;

    const rawTargetIds =
      Array.isArray(body.shootout_providers) && body.shootout_providers.length > 0
        ? [...new Set(body.shootout_providers.filter(Boolean))].slice(0, 2)
        : [body.provider_id || "fal:flux-kontext"];

    const targetProviders = [];
    for (const pid of rawTargetIds) {
      const p = findProvider(pid);
      if (!p) {
        return jResp({ ok: false, error: `未知的 AI 引擎: ${pid}` }, 400);
      }
      if (body.end_image_url && !p.supportsEndFrame) {
        return jResp(
          {
            ok: false,
            error: `引擎「${p.name}」(${p.id}) 不支持首尾帧衔接 (end_image_url)，请改选 Runway Gen-4.5 / Gen-4 Turbo 或 Veo 3.1 FLF`,
          },
          400
        );
      }
      if (!hasEnvKey(env, p.secretKey)) {
        return jResp(
          {
            ok: false,
            error: `服务端尚未配置 ${p.secretKey} 密钥，请在 Cloudflare Pages Secrets 中添加后使用「${p.name}」`,
          },
          500
        );
      }
      targetProviders.push(p);
    }

    const proj = await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(body.project_id || "").first();
    const skuId = body.sku_id || proj?.sku_id || "WS-LIP-001";
    const skuRow = await env.DB.prepare("SELECT * FROM skus WHERE id=?").bind(skuId).first();
    const shotRow = body.shot_id ? await env.DB.prepare("SELECT * FROM shots WHERE id=?").bind(body.shot_id).first() : null;
    const baseVar = body.source_variant_id
      ? await env.DB.prepare("SELECT * FROM variants WHERE id=?").bind(body.source_variant_id).first()
      : null;

    const rawModelCode = body.model_code || proj?.model_id || "EU-03";
    const modelCheck = checkModelCode(rawModelCode);
    if (!modelCheck.ok) {
      return jResp({ ok: false, error: modelCheck.error }, 400);
    }
    const modelCode = modelCheck.code;

    const v4Elements = Array.isArray(body.elements) ? body.elements.filter(Boolean) : [];
    const v4MultiPrompt = Array.isArray(body.multi_prompt) ? body.multi_prompt.filter(Boolean) : [];
    const v4FrameImages = Array.isArray(body.frame_images) ? body.frame_images.filter(Boolean) : [];
    const v4PerfVideoUrl = String(body.performance_video_url || "").trim();
    const v4NegativePrompt = String(body.negative_prompt || "").trim();
    const v4CfgScale =
      body.cfg_scale !== undefined && body.cfg_scale !== null && body.cfg_scale !== "" && Number.isFinite(Number(body.cfg_scale))
        ? Number(body.cfg_scale)
        : null;
    const v4Resolution = String(body.resolution || "").trim();
    const v4HeroParentJobId = String(body.hero_parent_job_id || "").trim();
    const { obj: v4CameraControlObj, json: v4CameraControlJson } = normalizeCameraControl(body.camera_control);

    const candidateUrls = [
      ...(Array.isArray(body.image_urls) ? body.image_urls : []),
      body.end_image_url || "",
      body.source_video_url || "",
      v4PerfVideoUrl,
      baseVar?.r2_url || "",
      ...extractUrlsFromV4Refs(v4Elements, v4FrameImages),
    ].filter(Boolean);
    const eliminatedUrlHit = checkEliminatedUrls(candidateUrls);
    if (eliminatedUrlHit) {
      return jResp({ ok: false, error: `参考素材 URL 包含已淘汰模特 ${eliminatedUrlHit}，严禁拉取已淘汰模特进入生成链路` }, 400);
    }

    let includeProduct = Boolean(body.include_product ?? shotRow?.include_product);
    const isHybridStep1 = shotRow?.shot_mode === "hybrid_inpaint" && !body.force_include_product;
    let hybridStep1Filtered = false;
    if (isHybridStep1) {
      if (includeProduct) hybridStep1Filtered = true;
      includeProduct = false;
    }

    const [modelGazeRow, skuAssetsForFilter] = await Promise.all([
      env.DB.prepare("SELECT primary_r2_url, angles_json, gaze_tags_json FROM signed_models WHERE code=?").bind(modelCode).first().catch(() => null),
      isHybridStep1
        ? env.DB.prepare("SELECT * FROM sku_assets WHERE sku_id=?").bind(skuId).all().then((r) => r.results || []).catch(() => [])
        : Promise.resolve([]),
    ]);
    const modelGazeMap = safeJsonParse(modelGazeRow?.gaze_tags_json, {});
    const fallbackModelRefUrl = (() => {
      const angles = safeJsonParse(modelGazeRow?.angles_json, {});
      const entries = Object.entries(angles).filter(([, u]) => Boolean(u));
      if ((shotRow?.gaze_mode || "off_camera") === "off_camera") {
        const offEntry = entries.find(([k, u]) => inferModelGazeTag(k, modelGazeMap) === "off_camera" && inferModelGazeTag(u, modelGazeMap) === "off_camera");
        if (offEntry?.[1]) return offEntry[1];
      }
      return modelGazeRow?.primary_r2_url || entries[0]?.[1] || proj?.model_ref_url || "";
    })();

    const rawPrompt = String(body.prompt || "").trim();

    const needsPrompt = targetProviders.some(
      (p) =>
        p.mediaOutput !== "transparent_png" &&
        p.capability !== "video.upscale" &&
        p.id !== "runway:act-two" &&
        v4MultiPrompt.length === 0
    );
    if (needsPrompt && !rawPrompt) {
      return jResp({ ok: false, error: "请输入提示词或配音文本" }, 400);
    }

    const multiPromptCombined = v4MultiPrompt
      .map((mp) => (typeof mp === "string" ? mp : String(mp?.prompt || "")))
      .filter(Boolean)
      .join(" ");
    const ciIssues = evaluateBrandCi("AI生成请求", `${rawPrompt} ${multiPromptCombined}`.trim(), false);
    if (ciIssues.length > 0) {
      return jResp({ ok: false, error: `提示词触发望舒品牌红线拦截：${ciIssues.join("；")}` }, 400);
    }

    const effectiveRawPrompt = applySafeRewriteIfEnabled(rawPrompt, modelCode, Boolean(body.safe_rewrite));
    const count = Math.min(Math.max(Number(body.count) || 1, 1), 4);
    const aspectRatio = body.aspect_ratio || shotRow?.aspect_ratio || proj?.aspect_ratio || "9:16";
    const duration = Number(body.duration || 5);
    const hasExplicitGenerateAudio = body.generate_audio !== undefined && body.generate_audio !== null;
    const generateAudio = Boolean(body.generate_audio);
    const parsedSeed = parseOptionalSeed(body.seed);
    const shootoutGroupId = targetProviders.length > 1 ? `so_${crypto.randomUUID().slice(0, 10)}` : "";
    const now = new Date().toISOString();

    const perProviderResults = await Promise.all(
      targetProviders.map(async (provider) => {
        // 组装该引擎参考图列表（去重并按引擎 maxRefImages 上限安全截断）
        let rawRefUrls = Array.isArray(body.image_urls) ? body.image_urls.filter(Boolean) : [];
        if (isHybridStep1 && rawRefUrls.length > 0) {
          const { filteredUrls, removedUrls } = filterHybridStep1ProductRefs(rawRefUrls, skuAssetsForFilter);
          if (removedUrls.length > 0) {
            hybridStep1Filtered = true;
            rawRefUrls = filteredUrls;
          }
        }
        if (rawRefUrls.length === 0 && baseVar?.r2_url) rawRefUrls.push(baseVar.r2_url);
        if (includeProduct && shotRow?.product_ref_url && !rawRefUrls.includes(shotRow.product_ref_url) && provider.maxRefImages > 1) {
          rawRefUrls.push(shotRow.product_ref_url);
        }
        if (rawRefUrls.length === 0 && fallbackModelRefUrl && provider.maxRefImages > 0) {
          rawRefUrls.push(fallbackModelRefUrl);
        }
        const dedupedRefs = [...new Set(rawRefUrls.filter(Boolean))];
        const refUrls = provider.maxRefImages > 0 ? dedupedRefs.slice(0, provider.maxRefImages) : [];

        let finalPrompt =
          provider.mediaOutput === "image" && body.auto_compile !== false
            ? compileCreativePrompt({
                rawPrompt: effectiveRawPrompt,
                modelCode,
                skuRow,
                includeProduct,
                shadeText: shotRow?.lip_state || "",
                basePrompt: body.keep_base_context && baseVar ? baseVar.prompt : "",
              })
            : effectiveRawPrompt;

        if (provider.mediaOutput === "video" && provider.capability !== "video.upscale") {
          finalPrompt = enforceEu03VideoPrompt(finalPrompt, modelCode);
        }

        const effectiveGenerateAudio =
          hasExplicitGenerateAudio ? generateAudio : provider.id === "fal:seedance-2.5";

        const jobType = resolveJobType(provider, "image_gen");
        const localJobIds = [];
        let localCost = 0;

        for (let i = 0; i < count; i++) {
          if (i > 0) await sleepMs(300);
          const jobId = `job_${crypto.randomUUID().slice(0, 10)}`;
          const webhookUrl = await makeWebhookUrl(url, env, jobId);
          const jobSeed = parsedSeed !== null ? (count > 1 ? parsedSeed + i : parsedSeed) : null;
          const estCost = Number(estimateJobCostUsd(provider.id, { duration, count: 1, generateAudio: effectiveGenerateAudio }) || 0);
          localCost += estCost;

          const sub = await provider.submit(env, {
            prompt: finalPrompt,
            negativePrompt: v4NegativePrompt,
            cfgScale: v4CfgScale,
            cameraControl: v4CameraControlObj,
            imageUrl: refUrls[0] || "",
            imageUrls: refUrls,
            endImageUrl: body.end_image_url || "",
            sourceVideoUrl: body.source_video_url || "",
            performanceVideoUrl: v4PerfVideoUrl,
            elements: v4Elements,
            multiPrompt: v4MultiPrompt,
            frameImages: v4FrameImages,
            resolution: v4Resolution || undefined,
            targetResolution: body.target_resolution || undefined,
            expressionIntensity: body.expression_intensity,
            aspectRatio,
            duration,
            generateAudio: effectiveGenerateAudio,
            voiceId: body.voice_id || "",
            seed: jobSeed,
            webhookUrl,
            skuId,
            projectId: proj?.id || body.project_id || "ADHOC",
          });

          const isSyncDone = sub.mode === "sync_done";
          const jobParams = {
            sku_id: skuId,
            tweak_note: body.tweak_note || rawPrompt.slice(0, 90),
            aspect_ratio: aspectRatio,
            duration,
            generate_audio: effectiveGenerateAudio,
            ref_urls: refUrls,
            end_image_url: body.end_image_url || "",
            source_video_url: body.source_video_url || "",
            performance_video_url: v4PerfVideoUrl,
            negative_prompt: v4NegativePrompt,
            cfg_scale: v4CfgScale,
            camera_control: v4CameraControlObj,
            elements: v4Elements,
            multi_prompt: v4MultiPrompt,
            frame_images: v4FrameImages,
            resolution: v4Resolution,
            hero_parent_job_id: v4HeroParentJobId,
            seed: jobSeed,
            safe_rewrite: Boolean(body.safe_rewrite),
            hybrid_step1_filtered: hybridStep1Filtered,
          };
          if (shootoutGroupId) jobParams.shootout_group_id = shootoutGroupId;

          await env.DB.prepare(
            `INSERT INTO jobs (
               id, project_id, shot_id, shot_code, source_variant_id, job_type, engine,
               external_id, status_url, response_url, prompt, params_json, status, output_r2_url,
               seed, estimated_cost_usd, qc_status, take_role, manual_override, created_by_actor, created_by,
               hero_parent_job_id, camera_control_json, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ok', 'candidate', 0, ?, ?, ?, ?, ?, ?)`
          )
            .bind(
              jobId,
              proj?.id || body.project_id || "B02-B2_v3",
              shotRow?.id || baseVar?.shot_id || "",
              shotRow?.code || baseVar?.shot_code || "SLOT",
              baseVar?.id || modelCode,
              jobType,
              provider.id,
              sub.externalId || "",
              sub.statusUrl || "",
              sub.responseUrl || "",
              finalPrompt,
              JSON.stringify(jobParams),
              isSyncDone ? "SUCCEEDED" : "QUEUED",
              sub.r2Url || "",
              jobSeed,
              estCost,
              createdByActor,
              actor,
              v4HeroParentJobId,
              v4CameraControlJson,
              now,
              now
            )
            .run();
          localJobIds.push(jobId);
        }

        return { providerId: provider.id, providerName: provider.name, mediaOutput: provider.mediaOutput, jobIds: localJobIds, compiledPrompt: finalPrompt, cost: localCost, usedRefUrls: refUrls };
      })
    );

    const jobIds = perProviderResults.flatMap((r) => r.jobIds);
    const totalCost = perProviderResults.reduce((acc, r) => acc + r.cost, 0);
    const allUsedRefs = [...new Set(perProviderResults.flatMap((r) => r.usedRefUrls || []))];
    const gazeCheck = detectDirectGazeViolation(allUsedRefs, shotRow?.gaze_mode || "off_camera", modelGazeMap);
    const isVideoGen = targetProviders.some((p) => p.mediaOutput === "video");
    const targetPid = proj?.id || body.project_id || "B02-B2_v3";

    await logActivity(env, {
      projectId: targetPid,
      actor,
      actionType: isVideoGen ? "video_submit" : "batch_submit",
      targetType: "job",
      targetId: jobIds[0] || "",
      summary: `${isAi ? "[AI 导演]" : `[${actor}]`} 提交 ${shotRow?.code || baseVar?.shot_code || "创作"} ${targetProviders.map((p) => p.name).join(" + ")} 生成任务 (${jobIds.length} 条)`,
      detail: {
        prompt: perProviderResults[0]?.compiledPrompt || effectiveRawPrompt,
        model: targetProviders.map((p) => p.id).join(", "),
        seed: parsedSeed,
        job_ids: jobIds,
        node_id: jobIds[0] ? `node_${targetPid}_job_${jobIds[0]}` : "",
        source_variant_id: baseVar?.id || "",
        estimated_cost_usd: Number(totalCost.toFixed(4)),
        created_by_actor: createdByActor,
        hybrid_step1_filtered: hybridStep1Filtered,
        gaze_warning: gazeCheck.warningMessage,
      },
      createdAt: now,
    });

    return jResp({
      ok: true,
      provider: targetProviders[0].id,
      providers: targetProviders.map((p) => p.id),
      shootout_group_id: shootoutGroupId || undefined,
      job_ids: jobIds,
      compiled_prompt: perProviderResults[0]?.compiledPrompt || effectiveRawPrompt,
      estimated_total_cost_usd: Number(totalCost.toFixed(4)),
      hybrid_step1_filtered: hybridStep1Filtered,
      gaze_warning: gazeCheck.warningMessage,
      flagged_direct_gaze_urls: gazeCheck.matchedUrls,
    });
  }

  // 兼容保留 v2.0 /api/tweak（接入 v3.2 护栏编译器、seed、safe_rewrite、frame_role、Webhook、C轨过滤与眼神告警）
  if (route === "/tweak" && request.method === "POST") {
    const reqBody = await request.json();
    const {
      variant_id,
      instruction,
      count = 1,
      aspect_ratio = "",
      provider_id = "fal:flux-kontext",
      extra_ref_urls = [],
      seed = null,
      safe_rewrite = false,
      frame_role = "start",
      force_include_product = false,
    } = reqBody;
    const baseVar = await env.DB.prepare("SELECT * FROM variants WHERE id=?").bind(variant_id).first();
    if (!baseVar) return jResp({ ok: false, error: "基准分镜帧不存在" }, 404);
    const resolvedFrameRole = frame_role === "end" ? "end" : "start";

    const actor = resolveActor(request, user, reqBody);
    const isAi = isAiActorRequest(request, user, reqBody);
    const createdByActor = isAi ? "ai" : "human";
    const pauseBlock = await checkAiPausedGuard(env, baseVar.project_id, isAi, corsHeaders);
    if (pauseBlock) return pauseBlock;

    const ciIssues = evaluateBrandCi("分镜帧微调指令", instruction || "", false);
    if (ciIssues.length > 0) {
      return jResp({ ok: false, error: `微调指令触发望舒品牌红线拦截：${ciIssues.join("；")}` }, 400);
    }

    const rawRefUrls = [baseVar.r2_url, ...(Array.isArray(extra_ref_urls) ? extra_ref_urls.filter(Boolean) : [])];
    const eliminatedUrlHit = checkEliminatedUrls(rawRefUrls);
    if (eliminatedUrlHit) {
      return jResp({ ok: false, error: `微调参考图包含已淘汰模特 ${eliminatedUrlHit}，严禁使用` }, 400);
    }

    const proj = await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(baseVar.project_id).first();
    const skuId = baseVar.sku_id || proj?.sku_id || "WS-LIP-001";
    const skuRow = await env.DB.prepare("SELECT * FROM skus WHERE id=?").bind(skuId).first();
    const shotRow = await env.DB.prepare("SELECT * FROM shots WHERE id=?").bind(baseVar.shot_id).first();
    const resolvedAspectRatio =
      String(aspect_ratio || "").trim() || baseVar.aspect_ratio || shotRow?.aspect_ratio || proj?.aspect_ratio || "9:16";
    const modelCheck = checkModelCode(proj?.model_id || "EU-03");
    if (!modelCheck.ok) return jResp({ ok: false, error: modelCheck.error }, 400);
    const modelCode = modelCheck.code;

    const isHybridStep1 = shotRow?.shot_mode === "hybrid_inpaint" && !force_include_product;
    const [modelGazeRow, skuAssetsForFilter] = await Promise.all([
      env.DB.prepare("SELECT gaze_tags_json FROM signed_models WHERE code=?").bind(modelCode).first().catch(() => null),
      isHybridStep1
        ? env.DB.prepare("SELECT * FROM sku_assets WHERE sku_id=?").bind(skuId).all().then((r) => r.results || []).catch(() => [])
        : Promise.resolve([]),
    ]);
    const modelGazeMap = safeJsonParse(modelGazeRow?.gaze_tags_json, {});

    let refUrls = rawRefUrls;
    let hybridStep1Filtered = false;
    let includeProduct = Boolean(shotRow?.include_product) || refUrls.length > 1;
    if (isHybridStep1) {
      const { filteredUrls, removedUrls } = filterHybridStep1ProductRefs(rawRefUrls, skuAssetsForFilter);
      if (removedUrls.length > 0) {
        hybridStep1Filtered = true;
        refUrls = filteredUrls.length > 0 ? filteredUrls : [baseVar.r2_url];
      }
      if (includeProduct) {
        hybridStep1Filtered = true;
        includeProduct = false;
      }
    }

    const chosenId = refUrls.length > 1 && provider_id === "fal:flux-kontext" ? "fal:flux-kontext-multi" : provider_id;
    const provider = findProvider(chosenId) || findProvider("fal:flux-kontext");
    if (!hasEnvKey(env, provider.secretKey)) {
      return jResp({ ok: false, error: `服务端尚未配置 ${provider.secretKey} Secret` }, 500);
    }

    const gazeCheck = detectDirectGazeViolation(refUrls, shotRow?.gaze_mode || "off_camera", modelGazeMap);
    const effectiveInstruction = applySafeRewriteIfEnabled(instruction, modelCode, Boolean(safe_rewrite));

    const mergedPrompt = compileCreativePrompt({
      rawPrompt: effectiveInstruction,
      modelCode,
      skuRow,
      includeProduct,
      basePrompt: baseVar.prompt,
    });

    const n = Math.min(Math.max(Number(count) || 1, 1), 4);
    const parsedSeed = parseOptionalSeed(seed);
    const createdJobs = [];
    let totalCost = 0;
    const now = new Date().toISOString();

    for (let i = 0; i < n; i++) {
      if (i > 0) await sleepMs(300);
      const jobId = `job_${crypto.randomUUID().slice(0, 10)}`;
      const webhookUrl = await makeWebhookUrl(url, env, jobId);
      const jobSeed = parsedSeed !== null ? (n > 1 ? parsedSeed + i : parsedSeed) : null;
      const estCost = Number(estimateJobCostUsd(provider.id, { count: 1 }) || 0);
      totalCost += estCost;

      const q = await provider.submit(env, {
        prompt: mergedPrompt,
        imageUrl: baseVar.r2_url,
        imageUrls: refUrls,
        aspectRatio: resolvedAspectRatio,
        seed: jobSeed,
        webhookUrl,
      });

      await env.DB.prepare(
        `INSERT INTO jobs (
           id, project_id, shot_id, shot_code, source_variant_id, job_type, engine,
           external_id, status_url, response_url, prompt, params_json, status,
           seed, estimated_cost_usd, qc_status, take_role, manual_override, created_by_actor, created_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'image_tweak', ?, ?, ?, ?, ?, ?, 'QUEUED', ?, ?, 'ok', 'candidate', 0, ?, ?, ?, ?)`
      )
        .bind(
          jobId,
          baseVar.project_id,
          baseVar.shot_id,
          baseVar.shot_code,
          baseVar.id,
          provider.id,
          q.externalId || "",
          q.statusUrl || "",
          q.responseUrl || "",
          mergedPrompt,
          JSON.stringify({
            sku_id: skuId,
            tweak_note: String(instruction || "").trim(),
            batch_index: i + 1,
            aspect_ratio: resolvedAspectRatio,
            ref_urls: refUrls,
            seed: jobSeed,
            safe_rewrite: Boolean(safe_rewrite),
            frame_role: resolvedFrameRole,
            hybrid_step1_filtered: hybridStep1Filtered,
          }),
          jobSeed,
          estCost,
          createdByActor,
          actor,
          now,
          now
        )
        .run();
      createdJobs.push(jobId);
    }

    await logActivity(env, {
      projectId: baseVar.project_id,
      actor,
      actionType: isAi ? "batch_submit" : "human_override",
      targetType: "variant",
      targetId: baseVar.id,
      summary: `${isAi ? "[AI 导演]" : `[${actor}]`} 基于 ${baseVar.shot_code} v${baseVar.version} ${resolvedFrameRole === "end" ? "衍生尾帧" : "发起微调"}（${provider.name} · ${n} 张）`,
      detail: {
        prompt: mergedPrompt,
        instruction: String(instruction || "").trim(),
        frame_role: resolvedFrameRole,
        model: provider.id,
        seed: parsedSeed,
        node_id: `node_${baseVar.project_id}_shot_${baseVar.shot_id}`,
        parent_variant_id: baseVar.id,
        job_ids: createdJobs,
        estimated_cost_usd: Number(totalCost.toFixed(4)),
        created_by_actor: createdByActor,
        hybrid_step1_filtered: hybridStep1Filtered,
        gaze_warning: gazeCheck.warningMessage,
      },
      createdAt: now,
    });

    return jResp({
      ok: true,
      job_ids: createdJobs,
      frame_role: resolvedFrameRole,
      compiled_prompt: mergedPrompt,
      estimated_total_cost_usd: Number(totalCost.toFixed(4)),
      hybrid_step1_filtered: hybridStep1Filtered,
      gaze_warning: gazeCheck.warningMessage,
      flagged_direct_gaze_urls: gazeCheck.matchedUrls,
    });
  }

  // 基于本镜首帧一键衍生尾帧（POST /api/shots/derive-end-frame -> 调用 fal:flux-kontext 锁脸/锁服装仅改终点姿态）
  if (route === "/shots/derive-end-frame" && request.method === "POST") {
    const reqBody = await request.json();
    const {
      shot_id,
      source_variant_id = "",
      end_pose_instruction = "",
      aspect_ratio = "",
      seed = null,
      count = 1,
    } = reqBody;
    if (!shot_id && !source_variant_id) {
      return jResp({ ok: false, error: "缺少 shot_id 或 source_variant_id" }, 400);
    }
    if (!String(end_pose_instruction || "").trim()) {
      return jResp({ ok: false, error: "请输入尾帧动作终点姿态描述" }, 400);
    }

    const shotRow = shot_id
      ? await env.DB.prepare("SELECT * FROM shots WHERE id=?").bind(shot_id).first().catch(() => null)
      : null;

    let startVar = source_variant_id
      ? await env.DB.prepare("SELECT * FROM variants WHERE id=?").bind(source_variant_id).first().catch(() => null)
      : null;
    if (!startVar && shotRow?.locked_start_variant_id) {
      startVar = await env.DB.prepare("SELECT * FROM variants WHERE id=?")
        .bind(shotRow.locked_start_variant_id)
        .first()
        .catch(() => null);
    }
    if (!startVar && shotRow) {
      startVar = await env.DB.prepare(
        "SELECT * FROM variants WHERE shot_id=? AND COALESCE(frame_role,'start')='start' AND status!='rejected' ORDER BY CASE WHEN status='locked' THEN 0 ELSE 1 END, version DESC LIMIT 1"
      )
        .bind(shotRow.id)
        .first()
        .catch(() => null);
    }
    if (!startVar || !startVar.r2_url) {
      return jResp({ ok: false, error: "该分镜尚未生成首帧 (Start Frame)，请先生成或锁定首帧后再衍生尾帧" }, 404);
    }

    const actor = resolveActor(request, user, reqBody);
    const isAi = isAiActorRequest(request, user, reqBody);
    const createdByActor = isAi ? "ai" : "human";
    const pauseBlock = await checkAiPausedGuard(env, startVar.project_id, isAi, corsHeaders);
    if (pauseBlock) return pauseBlock;

    const ciIssues = evaluateBrandCi("尾帧姿态衍生指令", end_pose_instruction, false);
    if (ciIssues.length > 0) {
      return jResp({ ok: false, error: `尾帧指令触发望舒品牌红线拦截：${ciIssues.join("；")}` }, 400);
    }

    const provider = findProvider("fal:flux-kontext");
    if (!provider || !hasEnvKey(env, provider.secretKey)) {
      return jResp({ ok: false, error: "服务端尚未配置 FAL_KEY Secret" }, 500);
    }

    const proj = await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(startVar.project_id).first().catch(() => null);
    const skuId = startVar.sku_id || proj?.sku_id || "WS-LIP-001";
    const skuRow = await env.DB.prepare("SELECT * FROM skus WHERE id=?").bind(skuId).first().catch(() => null);
    const modelCheck = checkModelCode(proj?.model_id || "EU-03");
    if (!modelCheck.ok) return jResp({ ok: false, error: modelCheck.error }, 400);

    const endFrameDirective = `Ending keyframe (End Frame) derived directly from this Start Frame: keep the EXACT same person identity, hair, matte-black velvet outfit, environment architecture, warm 3200K lighting, color grading, and lens perspective; change ONLY to the ending pose/moment: ${String(end_pose_instruction).trim()}`;
    const compiledPrompt = compileCreativePrompt({
      rawPrompt: endFrameDirective,
      modelCode: modelCheck.code,
      skuRow,
      includeProduct: Boolean(shotRow?.include_product),
      basePrompt: startVar.prompt,
    });

    const finalRatio = aspect_ratio || startVar.aspect_ratio || proj?.aspect_ratio || "9:16";
    const n = Math.min(Math.max(Number(count) || 1, 1), 2);
    const parsedSeed = parseOptionalSeed(seed ?? startVar.seed);
    const now = new Date().toISOString();
    const createdJobs = [];
    let totalCost = 0;

    for (let i = 0; i < n; i++) {
      if (i > 0) await sleepMs(300);
      const jobId = `job_${crypto.randomUUID().slice(0, 10)}`;
      const webhookUrl = await makeWebhookUrl(url, env, jobId);
      const jobSeed = parsedSeed !== null ? (n > 1 ? parsedSeed + i : parsedSeed) : null;
      const estCost = Number(estimateJobCostUsd(provider.id, { count: 1 }) || 0);
      totalCost += estCost;

      const q = await provider.submit(env, {
        prompt: compiledPrompt,
        imageUrl: startVar.r2_url,
        imageUrls: [startVar.r2_url],
        aspectRatio: finalRatio,
        seed: jobSeed,
        webhookUrl,
      });

      await env.DB.prepare(
        `INSERT INTO jobs (
           id, project_id, shot_id, shot_code, source_variant_id, job_type, engine,
           external_id, status_url, response_url, prompt, params_json, status,
           seed, estimated_cost_usd, qc_status, take_role, manual_override, created_by_actor, created_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'image_tweak', ?, ?, ?, ?, ?, ?, 'QUEUED', ?, ?, 'ok', 'candidate', 0, ?, ?, ?, ?)`
      )
        .bind(
          jobId,
          startVar.project_id,
          startVar.shot_id,
          startVar.shot_code,
          startVar.id,
          provider.id,
          q.externalId || "",
          q.statusUrl || "",
          q.responseUrl || "",
          compiledPrompt,
          JSON.stringify({
            sku_id: skuId,
            tweak_note: `尾帧衍生：${String(end_pose_instruction).trim()}`,
            aspect_ratio: finalRatio,
            ref_urls: [startVar.r2_url],
            seed: jobSeed,
            frame_role: "end",
            derived_from_start_id: startVar.id,
          }),
          jobSeed,
          estCost,
          createdByActor,
          actor,
          now,
          now
        )
        .run();
      createdJobs.push(jobId);
    }

    await logActivity(env, {
      projectId: startVar.project_id,
      actor,
      actionType: "tweak_submit",
      targetType: "variant",
      targetId: startVar.id,
      summary: `[${actor}] 基于 ${startVar.shot_code} 首帧 v${startVar.version} 一键衍生尾帧（Flux Kontext 锁脸/锁服装 · ${n} 张）`,
      detail: {
        prompt: compiledPrompt,
        end_pose_instruction: String(end_pose_instruction).trim(),
        frame_role: "end",
        model: provider.id,
        seed: parsedSeed,
        node_id: `node_${startVar.project_id}_shot_${startVar.shot_id}`,
        job_ids: createdJobs,
        estimated_cost_usd: Number(totalCost.toFixed(4)),
      },
      createdAt: now,
    });

    return jResp({
      ok: true,
      job_ids: createdJobs,
      frame_role: "end",
      source_variant_id: startVar.id,
      compiled_prompt: compiledPrompt,
      estimated_total_cost_usd: Number(totalCost.toFixed(4)),
    });
  }

  // 兼容升级 v4.5 /api/video（支持 B 轨 live_plate_r2_url 自动挂载 + Aleph 2.0 前景锁真品 & subtle/scene_swap 双版 PK + FLF + 运镜 + @Element + EU-03 锁脸注入）
  if (route === "/video" && request.method === "POST") {
    const reqBody = await request.json();
    const {
      variant_id = "",
      first_image_url = "",
      project_id = "",
      shot_id = "",
      shot_code = "",
      model = "runway:gen4.5",
      shootout_providers = [],
      motion_prompt = "",
      negative_prompt = "",
      cfg_scale = null,
      camera_control = null,
      duration = 5,
      ratio = "9:16",
      source_video_url = "",
      performance_video_url = "",
      end_image_url = "",
      auto_detect_end_frame = true,
      product_ref_url = "",
      image_urls = [],
      sku_ref_urls = [],
      ref_urls = [],
      elements = [],
      multi_prompt = [],
      frame_images = [],
      resolution = "",
      expression_intensity = undefined,
      hero_parent_job_id = "",
      generate_audio,
      seed = null,
      safe_rewrite = false,
      preserve_foreground_product = true,
      style_ref_url = "",
      relight_strength = "",
      batch_relight_compare = false,
    } = reqBody;

    const v4Elements = Array.isArray(elements) ? elements.filter(Boolean) : [];
    const v4MultiPrompt = Array.isArray(multi_prompt) ? multi_prompt.filter(Boolean) : [];
    const v4FrameImages = Array.isArray(frame_images) ? frame_images.filter(Boolean) : [];
    const v4PerfVideoUrl = String(performance_video_url || "").trim();
    const v4NegativePrompt = String(negative_prompt || "").trim();
    const v4CfgScale =
      cfg_scale !== undefined && cfg_scale !== null && cfg_scale !== "" && Number.isFinite(Number(cfg_scale))
        ? Number(cfg_scale)
        : null;
    const v4Resolution = String(resolution || "").trim();
    const v4HeroParentJobId = String(hero_parent_job_id || "").trim();
    const { obj: v4CameraControlObj, json: v4CameraControlJson } = normalizeCameraControl(camera_control);
    const hasExplicitGenerateAudio = generate_audio !== undefined && generate_audio !== null;
    const baseGenerateAudio = Boolean(generate_audio);
    const resolvedStyleRefUrl = String(style_ref_url || "").trim();
    const resolvedPreserveFg = preserve_foreground_product !== false;
    const resolvedRelightStrength =
      relight_strength === "subtle" || relight_strength === "scene_swap" ? relight_strength : "";

    const baseVar = variant_id ? await env.DB.prepare("SELECT * FROM variants WHERE id=?").bind(variant_id).first() : null;
    if (variant_id && !baseVar) return jResp({ ok: false, error: "分镜首帧不存在" }, 404);
    const resolvedFirstImageUrl = baseVar?.r2_url || String(first_image_url || "").trim();

    const resolvedShotId = baseVar?.shot_id || shot_id || "";
    const shotRow = resolvedShotId
      ? await env.DB.prepare("SELECT * FROM shots WHERE id=?").bind(resolvedShotId).first().catch(() => null)
      : null;
    const resolvedProjectId = baseVar?.project_id || shotRow?.project_id || project_id || "B02-B2_v3";
    const resolvedShotCode = baseVar?.shot_code || shotRow?.code || shot_code || "CLIP";

    let resolvedSourceVideoUrl = String(source_video_url || "").trim();
    if (
      !resolvedSourceVideoUrl &&
      shotRow?.live_plate_r2_url &&
      (model === "runway:aleph2" || shotRow.shot_mode === "live_relight")
    ) {
      resolvedSourceVideoUrl = String(shotRow.live_plate_r2_url).trim();
    }

    if (!resolvedFirstImageUrl && !resolvedSourceVideoUrl && !v4PerfVideoUrl && v4Elements.length === 0) {
      return jResp({ ok: false, error: "分镜首帧不存在，且未提供首帧图片 URL 或原视频 URL" }, 404);
    }

    const actor = resolveActor(request, user, reqBody);
    const isAi = isAiActorRequest(request, user, reqBody);
    const createdByActor = isAi ? "ai" : "human";
    const pauseBlock = await checkAiPausedGuard(env, resolvedProjectId, isAi, corsHeaders);
    if (pauseBlock) return pauseBlock;

    // 自动识别该分镜是否已锁定尾帧 (End Frame)，若调用方未手动传 end_image_url 则自动补齐启用 FLF
    let resolvedEndImageUrl = String(end_image_url || "").trim();
    let autoDetectedEndFrame = false;
    if (!resolvedEndImageUrl && auto_detect_end_frame && resolvedShotId && !resolvedSourceVideoUrl && !v4PerfVideoUrl) {
      let endVar = shotRow?.locked_end_variant_id
        ? await env.DB.prepare("SELECT r2_url FROM variants WHERE id=? AND r2_url != ''")
            .bind(shotRow.locked_end_variant_id)
            .first()
            .catch(() => null)
        : null;
      if (!endVar) {
        endVar = await env.DB.prepare(
          "SELECT r2_url FROM variants WHERE shot_id=? AND frame_role='end' AND status='locked' AND r2_url != '' ORDER BY version DESC LIMIT 1"
        )
          .bind(resolvedShotId)
          .first()
          .catch(() => null);
      }
      if (endVar?.r2_url) {
        resolvedEndImageUrl = endVar.r2_url;
        autoDetectedEndFrame = true;
      }
    }

    const proj = await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(resolvedProjectId).first();
    const rawModelCode = reqBody.model_code || proj?.model_id || "EU-03";
    const modelCheck = checkModelCode(rawModelCode);
    if (!modelCheck.ok) return jResp({ ok: false, error: modelCheck.error }, 400);
    const modelCode = modelCheck.code;
    const skuId = baseVar?.sku_id || proj?.sku_id || "WS-LIP-001";

    const extraMultiRefs = [
      ...(Array.isArray(image_urls) ? image_urls : []),
      ...(Array.isArray(sku_ref_urls) ? sku_ref_urls : []),
      ...(Array.isArray(ref_urls) ? ref_urls : []),
      product_ref_url,
    ].filter(Boolean);

    const eliminatedUrlHit = checkEliminatedUrls(
      [
        resolvedFirstImageUrl,
        resolvedEndImageUrl,
        resolvedSourceVideoUrl,
        resolvedStyleRefUrl,
        v4PerfVideoUrl,
        ...extraMultiRefs,
        ...extractUrlsFromV4Refs(v4Elements, v4FrameImages),
      ].filter(Boolean)
    );
    if (eliminatedUrlHit) {
      return jResp({ ok: false, error: `视频输入参考包含已淘汰模特 ${eliminatedUrlHit}，望舒严禁使用` }, 400);
    }

    const multiPromptCombined = v4MultiPrompt
      .map((mp) => (typeof mp === "string" ? mp : String(mp?.prompt || "")))
      .filter(Boolean)
      .join(" ");
    const ciIssues = evaluateBrandCi("视频运镜提示词", `${motion_prompt || ""} ${multiPromptCombined}`.trim(), false);
    if (ciIssues.length > 0) {
      return jResp({ ok: false, error: `运镜提示词触发望舒品牌红线拦截：${ciIssues.join("；")}` }, 400);
    }

    const targetIds =
      Array.isArray(shootout_providers) && shootout_providers.length > 0
        ? [...new Set(shootout_providers.filter(Boolean))].slice(0, 2)
        : [model];

    const targetProviders = [];
    for (const pid of targetIds) {
      let p = findProvider(pid);
      if (!p) return jResp({ ok: false, error: `不支持的视频引擎: ${pid}` }, 400);
      if (resolvedEndImageUrl && !p.supportsEndFrame) {
        if (autoDetectedEndFrame) {
          // 若是实拍表演/换物/超分类引擎，不强切引擎，仅忽略自动识别尾帧；否则平滑切至首选 FLF 引擎
          if (p.supportsPerformanceVideo || p.supportsSourceVideo) {
            resolvedEndImageUrl = "";
            autoDetectedEndFrame = false;
          } else {
            p = findProvider("fal:veo3.1-flf") || findProvider("runway:gen4.5") || p;
          }
        } else {
          return jResp(
            {
              ok: false,
              error: `引擎「${p.name}」(${p.id}) 不支持首尾帧衔接 (FLF)，请改选 Kling O3 Pro / Seedance 2.5 / Veo 3.1 FLF / Runway Gen-4.5`,
            },
            400
          );
        }
      }
      if (!hasEnvKey(env, p.secretKey)) {
        return jResp({ ok: false, error: `服务端尚未配置 ${p.secretKey} Secret，请在 Cloudflare Pages 密钥中添加` }, 500);
      }
      targetProviders.push(p);
    }

    const safePrompt = applySafeRewriteIfEnabled(motion_prompt || "", modelCode, Boolean(safe_rewrite));
    const effectivePrompt = enforceEu03VideoPrompt(safePrompt, modelCode);
    const parsedSeed = parseOptionalSeed(seed);
    const now = new Date().toISOString();

    const refImageList = [...new Set([resolvedFirstImageUrl, ...extraMultiRefs].filter(Boolean))];

    // 支持 Aleph 2.0 双版本并行光影对比 (subtle vs scene_swap)
    const alephProvider = targetProviders.find((p) => p.id === "runway:aleph2");
    const isBatchRelightCompare = Boolean(batch_relight_compare && alephProvider);
    const executionSpecs = isBatchRelightCompare
      ? [
          {
            provider: alephProvider,
            relightStrength: "subtle",
            compareLabel: "微调保留 (subtle)",
          },
          {
            provider: alephProvider,
            relightStrength: "scene_swap",
            compareLabel: "深换高定场景 (scene_swap)",
          },
        ]
      : targetProviders.map((provider) => ({
          provider,
          relightStrength: provider.id === "runway:aleph2" ? resolvedRelightStrength : "",
          compareLabel: "",
        }));

    const shootoutGroupId = executionSpecs.length > 1 ? `so_${crypto.randomUUID().slice(0, 10)}` : "";

    const created = await Promise.all(
      executionSpecs.map(async (spec) => {
        const provider = spec.provider;
        const jobId = `job_${crypto.randomUUID().slice(0, 10)}`;
        const webhookUrl = await makeWebhookUrl(url, env, jobId);
        const effectiveGenerateAudio = hasExplicitGenerateAudio
          ? baseGenerateAudio
          : provider.id === "fal:seedance-2.5";
        const estCost = Number(
          estimateJobCostUsd(provider.id, { duration, count: 1, generateAudio: effectiveGenerateAudio }) || 0
        );
        const jobType = resolveJobType(provider, resolvedEndImageUrl ? "video_flf" : "video_i2v");
        const cappedImageUrls = provider.maxRefImages > 0 ? refImageList.slice(0, provider.maxRefImages) : [];
        const isAleph = provider.id === "runway:aleph2";
        const specRelightStrength = isAleph ? spec.relightStrength : "";

        const sub = await provider.submit(env, {
          prompt: effectivePrompt,
          negativePrompt: v4NegativePrompt,
          cfgScale: v4CfgScale,
          cameraControl: v4CameraControlObj,
          imageUrl: resolvedFirstImageUrl,
          imageUrls: cappedImageUrls,
          endImageUrl: resolvedEndImageUrl,
          sourceVideoUrl: resolvedSourceVideoUrl,
          performanceVideoUrl: v4PerfVideoUrl,
          elements: v4Elements,
          multiPrompt: v4MultiPrompt,
          frameImages: v4FrameImages,
          resolution: v4Resolution || undefined,
          expressionIntensity: expression_intensity,
          duration,
          aspectRatio: ratio,
          generateAudio: effectiveGenerateAudio,
          seed: parsedSeed,
          webhookUrl,
          ...(isAleph
            ? {
                preserveForegroundProduct: resolvedPreserveFg,
                styleRefUrl: resolvedStyleRefUrl,
                relightStrength: specRelightStrength || undefined,
              }
            : {}),
        });

        const storedPrompt = spec.compareLabel
          ? `[Aleph 2.0 · ${spec.compareLabel}] ${effectivePrompt}`
          : effectivePrompt;

        const paramsObj = {
          sku_id: skuId,
          duration,
          ratio,
          first_image_url: resolvedFirstImageUrl,
          ref_urls: cappedImageUrls,
          product_ref_url: product_ref_url || "",
          source_video_url: resolvedSourceVideoUrl,
          performance_video_url: v4PerfVideoUrl,
          end_image_url: resolvedEndImageUrl,
          auto_detected_end_frame: autoDetectedEndFrame,
          negative_prompt: v4NegativePrompt,
          cfg_scale: v4CfgScale,
          camera_control: v4CameraControlObj,
          elements: v4Elements,
          multi_prompt: v4MultiPrompt,
          frame_images: v4FrameImages,
          resolution: v4Resolution,
          hero_parent_job_id: v4HeroParentJobId,
          generate_audio: effectiveGenerateAudio,
          seed: parsedSeed,
          safe_rewrite: Boolean(safe_rewrite),
          ...(isAleph
            ? {
                preserve_foreground_product: resolvedPreserveFg,
                style_ref_url: resolvedStyleRefUrl,
                relight_strength: specRelightStrength || "subtle",
                batch_relight_compare: isBatchRelightCompare,
              }
            : {}),
        };
        if (shootoutGroupId) paramsObj.shootout_group_id = shootoutGroupId;

        await env.DB.prepare(
          `INSERT INTO jobs (
             id, project_id, shot_id, shot_code, source_variant_id, job_type, engine,
             external_id, status_url, response_url, prompt, params_json, status,
             seed, estimated_cost_usd, qc_status, take_role, manual_override, created_by_actor, created_by,
             hero_parent_job_id, camera_control_json, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'QUEUED', ?, ?, 'ok', 'candidate', 0, ?, ?, ?, ?, ?, ?)`
        )
          .bind(
            jobId,
            resolvedProjectId,
            resolvedShotId,
            resolvedShotCode,
            baseVar?.id || "",
            jobType,
            provider.id,
            sub.externalId || "",
            sub.statusUrl || "",
            sub.responseUrl || "",
            storedPrompt,
            JSON.stringify(paramsObj),
            parsedSeed,
            estCost,
            createdByActor,
            actor,
            v4HeroParentJobId,
            v4CameraControlJson,
            now,
            now
          )
          .run();

        return {
          jobId,
          externalId: sub.externalId || "",
          providerId: provider.id,
          providerName: spec.compareLabel ? `${provider.name} [${spec.compareLabel}]` : provider.name,
          relightStrength: specRelightStrength,
          cost: estCost,
        };
      })
    );

    const totalCost = created.reduce((acc, c) => acc + c.cost, 0);
    const modeLabel = isBatchRelightCompare
      ? "B轨实拍双档光影 PK (subtle vs scene_swap)"
      : v4PerfVideoUrl
        ? "实拍动作/表演驱动"
        : resolvedSourceVideoUrl
          ? "实拍光影融合/续写"
          : resolvedEndImageUrl
            ? "首尾帧衔接 FLF"
            : "单帧 I2V";

    await logActivity(env, {
      projectId: resolvedProjectId,
      actor,
      actionType: "video_submit",
      targetType: "job",
      targetId: created[0].jobId,
      summary: `${isAi ? "[AI 导演]" : `[${actor}]`} 提交 ${resolvedShotCode} ${modeLabel} 视频生成（${created.map((c) => c.providerName).join(" vs ")} · ${duration}s）`,
      detail: {
        prompt: effectivePrompt,
        model: created.map((c) => c.providerId).join(", "),
        seed: parsedSeed,
        duration,
        camera_control: v4CameraControlObj,
        hero_parent_job_id: v4HeroParentJobId,
        node_id: `node_${resolvedProjectId}_job_${created[0].jobId}`,
        source_node_id: baseVar?.id ? `node_${resolvedProjectId}_var_${baseVar.id}` : "",
        job_ids: created.map((c) => c.jobId),
        end_image_url: resolvedEndImageUrl,
        source_video_url: resolvedSourceVideoUrl,
        style_ref_url: resolvedStyleRefUrl,
        preserve_foreground_product: resolvedPreserveFg,
        relight_strength: isBatchRelightCompare ? "subtle vs scene_swap" : resolvedRelightStrength,
        performance_video_url: v4PerfVideoUrl,
        estimated_cost_usd: Number(totalCost.toFixed(4)),
        created_by_actor: createdByActor,
      },
      createdAt: now,
    });

    return jResp({
      ok: true,
      job_id: created[0].jobId,
      job_ids: created.map((c) => c.jobId),
      external_id: created[0].externalId,
      shootout_group_id: shootoutGroupId || undefined,
      source_video_url: resolvedSourceVideoUrl || undefined,
      compiled_prompt: effectivePrompt,
      estimated_total_cost_usd: Number(totalCost.toFixed(4)),
    });
  }

  // 7. 轮询推进所有未完成异步任务（含树状锚点自动接力）
  if (route === "/jobs/poll" && request.method === "POST") {
    const { project_id = "" } = await request.json().catch(() => ({}));
    const active = project_id
      ? (
          await env.DB.prepare(
            "SELECT * FROM jobs WHERE project_id=? AND status IN ('QUEUED', 'RUNNING') ORDER BY created_at ASC LIMIT 15"
          )
            .bind(project_id)
            .all()
        ).results || []
      : (
          await env.DB.prepare("SELECT * FROM jobs WHERE status IN ('QUEUED', 'RUNNING') ORDER BY created_at ASC LIMIT 15").all()
        ).results || [];

    const updated = [];
    for (const j of active) {
      updated.push(await pollSingleJob(env, j, url));
    }
    return jResp({ ok: true, checked: updated.length, updated });
  }

  // 8. 批量连续性母板 / 平面组图生成器（支持单图树状锚定 + SKU 产品参考多图融合 + seed + safe_rewrite + 成本预估）
  if (route === "/projects/batch-generate" && request.method === "POST") {
    if (!env.FAL_KEY) {
      return jResp({ ok: false, error: "服务端尚未配置 FAL_KEY Secret，请先添加到 Cloudflare Pages 密钥" }, 500);
    }
    const reqBody = await request.json();
    const {
      project_id,
      sku_id = "",
      model_code = "EU-03",
      model_angle = "02_3quarter_left",
      anchor_mode = "chained",
      base_variant_id = "",
      variants_per_shot = 1,
      aspect_ratio = "9:16",
      seed = null,
      safe_rewrite = false,
      shots: reqShots = [],
    } = reqBody;

    if (!project_id || !Array.isArray(reqShots) || reqShots.length === 0) {
      return jResp({ ok: false, error: "请提供 project_id 及至少一个镜头/版位提示词" }, 400);
    }

    const modelCheck = checkModelCode(model_code || "EU-03");
    if (!modelCheck.ok) {
      return jResp({ ok: false, error: modelCheck.error }, 400);
    }
    const normalizedModelCode = modelCheck.code;

    const actor = resolveActor(request, user, reqBody);
    const isAi = isAiActorRequest(request, user, reqBody);
    const createdByActor = isAi ? "ai" : "human";
    const pauseBlock = await checkAiPausedGuard(env, project_id, isAi, corsHeaders);
    if (pauseBlock) return pauseBlock;

    const batchCiText = reqShots.map((s) => `${s.title || ""} ${s.prompt || ""}`).join("\n");
    const batchCiIssues = evaluateBrandCi(`批量母板(${normalizedModelCode})`, `${normalizedModelCode}\n${batchCiText}`, false);
    if (batchCiIssues.length > 0) {
      return jResp({ ok: false, error: `批量母板提示词触发望舒品牌红线拦截：${batchCiIssues.join("；")}` }, 400);
    }

    const proj = await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(project_id).first();
    const resolvedSkuId = sku_id || proj?.sku_id || "WS-LIP-001";
    const skuRow = await env.DB.prepare("SELECT * FROM skus WHERE id=?").bind(resolvedSkuId).first();

    let baseImageUrl = "";
    let baseSourceId = "";
    if (base_variant_id) {
      const bv = await env.DB.prepare("SELECT * FROM variants WHERE id=?").bind(base_variant_id).first();
      if (bv?.r2_url) {
        baseImageUrl = bv.r2_url;
        baseSourceId = bv.id;
      }
    }
    if (!baseImageUrl) {
      const mRow = await env.DB.prepare("SELECT * FROM signed_models WHERE code=?").bind(normalizedModelCode).first();
      if (mRow) {
        try {
          const angles = JSON.parse(mRow.angles_json || "{}");
          baseImageUrl = angles[model_angle] || mRow.primary_r2_url;
        } catch {
          baseImageUrl = mRow.primary_r2_url;
        }
      }
    }
    if (!baseImageUrl) baseImageUrl = proj?.model_ref_url || "";
    if (!baseImageUrl) {
      return jResp({ ok: false, error: "未找到可用模特基准图 R2 URL" }, 400);
    }

    const eliminatedUrlHit = checkEliminatedUrls([
      baseImageUrl,
      ...reqShots.map((s) => s.product_ref_url || ""),
    ].filter(Boolean));
    if (eliminatedUrlHit) {
      return jResp({ ok: false, error: `批量母板参考 URL 包含已淘汰模特 ${eliminatedUrlHit}，严禁使用` }, 400);
    }

    const perShot = Math.min(Math.max(Number(variants_per_shot) || 1, 1), 4);
    const parsedSeed = parseOptionalSeed(seed);
    const now = new Date().toISOString();
    const submittedJobIds = [];
    const waitingJobIds = [];
    let anchorJobId = null;
    let totalCost = 0;

    for (let sIdx = 0; sIdx < reqShots.length; sIdx++) {
      const sh = reqShots[sIdx];
      const shotCode = sh.code || `M-${String.fromCharCode(65 + sIdx)}`;
      const shotId = sh.shot_id || `${project_id}_${shotCode}`;
      const includeProd = Boolean(sh.include_product);
      const prodRefUrl = String(sh.product_ref_url || "").trim();
      const effectiveShotPrompt = applySafeRewriteIfEnabled(sh.prompt || "", normalizedModelCode, Boolean(safe_rewrite));

      const fullPrompt = compileCreativePrompt({
        rawPrompt: effectiveShotPrompt,
        modelCode: normalizedModelCode,
        skuRow,
        includeProduct: includeProd,
        shadeText: sh.lip_state || "",
      });
      if (!fullPrompt) continue;

      await env.DB.prepare(
        `INSERT OR IGNORE INTO shots (id, project_id, code, sort_order, title, lip_state, default_motion_prompt, edit_duration, include_product, product_ref_url, aspect_ratio)
         VALUES (?, ?, ?, ?, ?, ?, '', 3.2, ?, ?, ?)`
      )
        .bind(
          shotId,
          project_id,
          shotCode,
          sIdx + 1,
          sh.title || `${shotCode} 母板`,
          sh.lip_state || "默认妆效",
          includeProd ? 1 : 0,
          prodRefUrl,
          sh.aspect_ratio || aspect_ratio
        )
        .run();

      const shouldDeferToAnchor = anchor_mode === "chained" && !base_variant_id && sIdx > 0 && anchorJobId;
      const extraRefUrls = includeProd && prodRefUrl ? [prodRefUrl] : [];

      for (let k = 0; k < perShot; k++) {
        const jobId = `job_${crypto.randomUUID().slice(0, 10)}`;
        const isFirstAnchor = anchor_mode === "chained" && !base_variant_id && sIdx === 0 && k === 0;
        if (isFirstAnchor) anchorJobId = jobId;
        const jobSeed = parsedSeed !== null ? parsedSeed + sIdx * 10 + k : null;

        if (shouldDeferToAnchor) {
          const targetEngine = extraRefUrls.length > 0 ? "fal:flux-kontext-multi" : "fal:flux-kontext";
          const estCost = Number(estimateJobCostUsd(targetEngine, { count: 1 }) || 0);
          totalCost += estCost;

          await env.DB.prepare(
            `INSERT INTO jobs (
               id, project_id, shot_id, shot_code, source_variant_id, job_type, engine,
               external_id, status_url, response_url, prompt, params_json, status,
               seed, estimated_cost_usd, qc_status, take_role, manual_override, created_by_actor, created_by, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, 'batch_master', ?, '', '', '', ?, ?, 'WAITING_ANCHOR', ?, ?, 'ok', 'candidate', 0, ?, ?, ?, ?)`
          )
            .bind(
              jobId,
              project_id,
              shotId,
              shotCode,
              anchorJobId,
              targetEngine,
              fullPrompt,
              JSON.stringify({
                sku_id: resolvedSkuId,
                tweak_note: `树状锚定接力生成 #${k + 1}`,
                aspect_ratio: sh.aspect_ratio || aspect_ratio,
                is_anchor: false,
                extra_ref_urls: extraRefUrls,
                seed: jobSeed,
                safe_rewrite: Boolean(safe_rewrite),
              }),
              jobSeed,
              estCost,
              createdByActor,
              actor,
              now,
              now
            )
            .run();
          waitingJobIds.push(jobId);
        } else {
          if (submittedJobIds.length > 0) await sleepMs(300);
          const refUrls = [baseImageUrl, ...extraRefUrls.filter((u) => u !== baseImageUrl)];
          const provider = refUrls.length > 1 ? findProvider("fal:flux-kontext-multi") : findProvider("fal:flux-kontext");
          const webhookUrl = await makeWebhookUrl(url, env, jobId);
          const estCost = Number(estimateJobCostUsd(provider.id, { count: 1 }) || 0);
          totalCost += estCost;

          const q = await provider.submit(env, {
            prompt: fullPrompt,
            imageUrl: baseImageUrl,
            imageUrls: refUrls,
            aspectRatio: sh.aspect_ratio || aspect_ratio,
            seed: jobSeed,
            webhookUrl,
          });
          await env.DB.prepare(
            `INSERT INTO jobs (
               id, project_id, shot_id, shot_code, source_variant_id, job_type, engine,
               external_id, status_url, response_url, prompt, params_json, status,
               seed, estimated_cost_usd, qc_status, take_role, manual_override, created_by_actor, created_by, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, 'batch_master', ?, ?, ?, ?, ?, ?, 'QUEUED', ?, ?, 'ok', 'candidate', 0, ?, ?, ?, ?)`
          )
            .bind(
              jobId,
              project_id,
              shotId,
              shotCode,
              baseSourceId || normalizedModelCode,
              provider.id,
              q.externalId || "",
              q.statusUrl || "",
              q.responseUrl || "",
              fullPrompt,
              JSON.stringify({
                sku_id: resolvedSkuId,
                tweak_note: isFirstAnchor ? "树状锚点基准生成" : `${refUrls.length > 1 ? "人货多图融合" : "云端批量"}生成 #${k + 1}`,
                aspect_ratio: sh.aspect_ratio || aspect_ratio,
                is_anchor: isFirstAnchor,
                ref_urls: refUrls,
                seed: jobSeed,
                safe_rewrite: Boolean(safe_rewrite),
              }),
              jobSeed,
              estCost,
              createdByActor,
              actor,
              now,
              now
            )
            .run();
          submittedJobIds.push(jobId);
        }
      }
    }

    await logActivity(env, {
      projectId: project_id,
      actor,
      actionType: "batch_submit",
      targetType: "project",
      targetId: project_id,
      summary: `${isAi ? "[AI 导演]" : `[${actor}]`} 批量提交 ${reqShots.length} 镜连续性母板生成（${anchor_mode === "chained" ? "树状锚定接力" : "并发直出"} · ${submittedJobIds.length} 立即执行 / ${waitingJobIds.length} 等待锚点）`,
      detail: {
        prompt: batchCiText.slice(0, 1200),
        model: "fal:flux-kontext",
        seed: parseOptionalSeed(seed),
        anchor_mode,
        submitted_job_ids: submittedJobIds,
        waiting_job_ids: waitingJobIds,
        estimated_cost_usd: Number(totalCost.toFixed(4)),
        created_by_actor: createdByActor,
      },
    });

    return jResp({
      ok: true,
      anchor_mode,
      submitted_count: submittedJobIds.length,
      waiting_anchor_count: waitingJobIds.length,
      submitted_job_ids: submittedJobIds,
      waiting_job_ids: waitingJobIds,
      estimated_total_cost_usd: Number(totalCost.toFixed(4)),
    });
  }

  // 9. 平面海报高定 VI 落版合成直传 R2 + 版本树入库 + Notion 同步
  if (route === "/images/upload-composited" && request.method === "POST") {
    const reqBody = await request.json();
    const { project_id, shot_id, sku_id = "WS-LIP-001", source_variant_id = "", data_url, note = "品牌 VI 落版海报", lock_now = true } = reqBody;
    if (!project_id || !shot_id || !data_url) {
      return jResp({ ok: false, error: "缺少 project_id / shot_id / data_url" }, 400);
    }
    const actor = resolveActor(request, user, reqBody);
    const isAi = isAiActorRequest(request, user, reqBody);
    const pauseBlock = await checkAiPausedGuard(env, project_id, isAi, corsHeaders);
    if (pauseBlock) return pauseBlock;

    const { bytes, contentType, ext } = parseDataUrlBytes(data_url);
    if (!isSafeUploadMime(contentType)) {
      return jResp({ ok: false, error: `不支持或存在安全风险的文件类型：${contentType}` }, 400);
    }

    const uploaded = await uploadBytesToR2(env, bytes, `finals/images/${sku_id}/${project_id}`, ext, contentType, {
      skuId: sku_id,
      projectId: project_id,
      notes: note,
    });
    const r2Url = uploaded.r2Url;

    const shotRow = await env.DB.prepare("SELECT * FROM shots WHERE id=?").bind(shot_id).first();
    const maxRow = await env.DB.prepare("SELECT COALESCE(MAX(version), 0) AS mv FROM variants WHERE shot_id=?")
      .bind(shot_id)
      .first();
    const nextVer = Number(maxRow?.mv || 0) + 1;
    const varId = `var_${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();

    let effectiveLock = Boolean(lock_now) && uploaded.qc_status !== "black_frame";
    if (isAi && effectiveLock) {
      const humanLocked = await env.DB.prepare(
        "SELECT id FROM variants WHERE shot_id=? AND status='locked' AND manual_override=1 LIMIT 1"
      )
        .bind(shot_id)
        .first()
        .catch(() => null);
      if (humanLocked) effectiveLock = false;
    }

    if (effectiveLock) {
      await env.DB.prepare("UPDATE variants SET status='candidate', locked_by='' WHERE shot_id=? AND status='locked'")
        .bind(shot_id)
        .run();
    }

    const notionId = await upsertAssetToNotion(env, {
      title: `[${sku_id}] ${project_id}_${shotRow?.code || "KV"}_v${nextVer} · 品牌VI落版成图`,
      r2Url,
      assetType: "视频首帧",
      statusName: effectiveLock ? "已入选" : "待筛选",
      modelName: "WangShu Brand VI Poster Compositor",
      prompt: note,
      skuId: sku_id,
      projectId: project_id,
    });

    const manualOverrideFlag = !isAi && effectiveLock ? 1 : 0;
    await env.DB.prepare(
      `INSERT INTO variants (
         id, project_id, shot_id, shot_code, version, parent_variant_id, r2_url, prompt, tweak_note,
         engine, status, created_by, locked_by, notion_asset_id, sku_id, media_type, aspect_ratio, ref_urls_json,
         qc_status, qc_detail_json, manual_override, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'wangshu:vi-compositor', ?, ?, ?, ?, ?, 'composited_ad', ?, '[]', ?, ?, ?, ?)`
    )
      .bind(
        varId,
        project_id,
        shot_id,
        shotRow?.code || "KV",
        nextVer,
        source_variant_id,
        r2Url,
        note,
        note,
        effectiveLock ? "locked" : "candidate",
        actor,
        effectiveLock ? actor : "",
        notionId || "",
        sku_id,
        shotRow?.aspect_ratio || "4:5",
        uploaded.qc_status || "ok",
        JSON.stringify(uploaded.qc_detail || {}),
        manualOverrideFlag,
        now
      )
      .run();

    return jResp({ ok: true, variant_id: varId, r2_url: r2Url, qc_status: uploaded.qc_status || "ok" });
  }

  // 10. 2×2 / 多格审片总图上传 R2
  if (route === "/projects/upload-sheet" && request.method === "POST") {
    const { project_id, data_url, sync_notion = true } = await request.json();
    if (!project_id || !data_url || !data_url.startsWith("data:image/")) {
      return jResp({ ok: false, error: "无效的审片总图数据" }, 400);
    }
    const proj = await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(project_id).first();
    const skuId = proj?.sku_id || "WS-LIP-001";
    const { bytes, contentType, ext } = parseDataUrlBytes(data_url);
    if (!isSafeUploadMime(contentType)) {
      return jResp({ ok: false, error: `不支持的文件类型：${contentType}` }, 400);
    }
    const { r2Url } = await uploadBytesToR2(env, bytes, `drafts/continuity_masters/${project_id}`, ext, contentType, {
      skuId,
      projectId: project_id,
      notes: `${project_id} 连续性审片总图`,
    });
    const now = new Date().toISOString();
    await env.DB.prepare("UPDATE projects SET sheet_r2_url=?, updated_at=? WHERE id=?").bind(r2Url, now, project_id).run();

    let notionAssetId = null;
    if (sync_notion) {
      notionAssetId = await upsertAssetToNotion(env, {
        title: `[${skuId}] ${project_id}_连续性审片总图`,
        r2Url,
        assetType: "视频首帧",
        statusName: "待筛选",
        modelName: "Cloudflare PWA Sheet Compositor",
        prompt: `由 ${user.username} 在云端工作台合成并归档`,
        skuId,
        projectId: project_id,
      });
    }
    return jResp({ ok: true, sheet_r2_url: r2Url, notion_asset_id: notionAssetId });
  }

  // 11. ==================== 全域资产总览 & v3.2 类 Notion R2 DAM 工作台 ====================
  if (route === "/assets/overview" && request.method === "GET") {
    const skuFilter = url.searchParams.get("sku_id") || "";
    const r2Data = await queryR2Explorer(env, {
      prefix: url.searchParams.get("prefix") || "",
      category: url.searchParams.get("category") || "",
      mediaType: url.searchParams.get("media_type") || "",
      linkStatus: url.searchParams.get("link_status") || "",
      skuId: skuFilter === "ALL" ? "" : skuFilter,
      search: url.searchParams.get("q") || "",
    });

    const [notionAssets, notionRefs, notionWorklogs, notionDocs, skus, models, projects] = await Promise.all([
      env.DB.prepare("SELECT * FROM notion_assets ORDER BY updated_at DESC LIMIT 300").all().then((r) => r.results || []).catch(() => []),
      env.DB.prepare("SELECT * FROM notion_references ORDER BY updated_at DESC LIMIT 200").all().then((r) => r.results || []).catch(() => []),
      env.DB.prepare("SELECT * FROM notion_worklogs ORDER BY created_at DESC LIMIT 150").all().then((r) => r.results || []).catch(() => []),
      env.DB.prepare("SELECT * FROM notion_docs ORDER BY doc_key ASC").all().then((r) => r.results || []).catch(() => []),
      env.DB.prepare("SELECT * FROM skus ORDER BY updated_at DESC").all().then((r) => r.results || []).catch(() => []),
      env.DB.prepare("SELECT * FROM signed_models ORDER BY code ASC").all().then((r) => r.results || []).catch(() => []),
      env.DB.prepare("SELECT * FROM projects ORDER BY updated_at DESC").all().then((r) => r.results || []).catch(() => []),
    ]);

    return jResp({
      ok: true,
      r2: r2Data,
      notion: {
        ids: getNotionIds(env),
        skus,
        projects,
        models,
        assets: notionAssets,
        references: notionRefs,
        worklogs: notionWorklogs,
        docs: notionDocs,
      },
    });
  }

  if (route === "/r2/browse" && request.method === "GET") {
    const data = await queryR2Explorer(env, {
      prefix: url.searchParams.get("prefix") || "",
      category: url.searchParams.get("category") || "",
      mediaType: url.searchParams.get("media_type") || "",
      linkStatus: url.searchParams.get("link_status") || "",
      skuId: url.searchParams.get("sku_id") || "",
      search: url.searchParams.get("q") || "",
    });
    return jResp({ ok: true, ...data });
  }

  if (route === "/r2/reindex" && request.method === "POST") {
    const { prefix = "" } = await request.json().catch(() => ({}));
    const scanReport = await reconcileAndIndexR2(env, prefix);
    const explorer = await queryR2Explorer(env, { prefix });
    return jResp({ ok: true, scanReport, ...explorer });
  }

  if (route === "/r2/upload" && request.method === "POST") {
    const { data_url, filename = "asset", folder = "sku/WS-LIP-001/uploads", sku_id = "WS-LIP-001", project_id = "", title = "", asset_role = "", sync_notion = true } =
      await request.json();
    if (!data_url) return jResp({ ok: false, error: "请选择要上传的文件" }, 400);
    const { bytes, contentType, ext } = parseDataUrlBytes(data_url);
    if (!isSafeUploadMime(contentType)) {
      return jResp({ ok: false, error: `禁止上传存在安全风险或不支持的文件类型：${contentType}` }, 400);
    }
    const stem = filename.replace(/\.[^.]+$/, "");
    const uploaded = await uploadBytesToR2(env, bytes, folder, ext, contentType, {
      filenameStem: stem,
      skuId: sku_id === "ALL" ? "" : sku_id,
      projectId: project_id,
      notes: title || filename,
    });
    const { key, r2Url } = uploaded;

    if (asset_role && sku_id && sku_id !== "ALL") {
      await env.DB.prepare(
        `INSERT INTO sku_assets (id, sku_id, asset_role, sub_key, title, usage_note, r2_url, orig_r2_url, sort_order, created_at)
         VALUES (?, ?, ?, ?, ?, 'R2 面板直接上传绑定', ?, '', 99, ?)`
      )
        .bind(`sa_${crypto.randomUUID().slice(0, 10)}`, sku_id, asset_role, stem, title || filename, r2Url, new Date().toISOString())
        .run();
    }

    if (sync_notion) {
      await upsertAssetToNotion(env, {
        title: title || `[${sku_id}] ${filename}`,
        r2Url,
        assetType: contentType.startsWith("video") ? "AI视频片段" : "视频首帧",
        statusName: uploaded.qc_status === "black_frame" ? "废弃" : "待筛选",
        modelName: "Direct R2 Upload",
        prompt: `Uploaded by ${user.username} -> ${key}`,
        skuId: sku_id,
        projectId: project_id,
      });
    }
    return jResp({
      ok: true,
      r2_key: key,
      r2_url: r2Url,
      qc_status: uploaded.qc_status || "ok",
      qc_reason: uploaded.qc_reason || "",
    });
  }

  if (route === "/r2/claim" && request.method === "POST") {
    const { r2_key, r2_url, sku_id = "WS-LIP-001", project_id = "", bind_as_sku_asset = "", title = "", sync_notion = true } =
      await request.json();
    const resolvedKey = r2_key || extractR2KeyFromUrl(env, r2_url);
    if (!resolvedKey || !r2_url) return jResp({ ok: false, error: "缺少 r2_key 或 r2_url" }, 400);

    let notionPageId = "";
    if (sync_notion) {
      notionPageId = await upsertAssetToNotion(env, {
        title: title || `[${sku_id}] 认领资产 ${resolvedKey.split("/").pop()}`,
        r2Url: r2_url,
        assetType: resolvedKey.endsWith(".mp4") ? "AI视频片段" : "视频首帧",
        statusName: "待筛选",
        modelName: "R2 Orphan Claimed",
        prompt: `R2 Key: ${resolvedKey}`,
        skuId: sku_id,
        projectId: project_id,
      });
    }

    if (bind_as_sku_asset && sku_id) {
      await env.DB.prepare(
        `INSERT INTO sku_assets (id, sku_id, asset_role, sub_key, title, usage_note, r2_url, orig_r2_url, sort_order, created_at)
         VALUES (?, ?, ?, '', ?, '从 R2 资产库认领绑定', ?, '', 99, ?)`
      )
        .bind(
          `sa_${crypto.randomUUID().slice(0, 10)}`,
          sku_id,
          bind_as_sku_asset,
          title || resolvedKey.split("/").pop(),
          r2_url,
          new Date().toISOString()
        )
        .run();
    }

    await upsertR2IndexRow(env, {
      r2Key: resolvedKey,
      r2Url: r2_url,
      skuId: sku_id,
      projectId: project_id,
      notionPageId,
      linkStatus: "linked",
      notes: title || `已认领归属 ${sku_id}`,
    });

    return jResp({ ok: true, notion_page_id: notionPageId });
  }

  // ==================== v3.2 类 Notion R2 DAM APIs (/api/assets/*) ====================
  if (route === "/assets/query" && request.method === "GET") {
    const assetKindsParam = (url.searchParams.get("asset_kinds") || "").trim();
    const manualParam = url.searchParams.get("manual_override");
    const eliminatedParam = url.searchParams.get("eliminated_model_hit");
    const includeDraftsParam = url.searchParams.get("include_drafts");
    const includeDrafts = includeDraftsParam === "1" || includeDraftsParam === "true";
    const res = await queryAssetsDam(env, {
      prefix: url.searchParams.get("prefix") || "",
      category: url.searchParams.get("category") || "",
      assetKind: url.searchParams.get("asset_kind") || "",
      assetKinds: assetKindsParam ? assetKindsParam.split(",").map((s) => s.trim()).filter(Boolean) : [],
      mediaType: url.searchParams.get("media_type") || "",
      linkStatus: url.searchParams.get("link_status") || "",
      skuId: url.searchParams.get("sku_id") || "",
      projectId: url.searchParams.get("project_id") || "",
      shotCode: url.searchParams.get("shot_code") || "",
      modelCode: url.searchParams.get("model_code") || "",
      reviewStatus: url.searchParams.get("review_status") || "",
      qcStatus: url.searchParams.get("qc_status") || "",
      qcStatusNot: url.searchParams.get("qc_status_not") || "",
      manualOverride: manualParam === null || manualParam === "" ? undefined : Number(manualParam),
      tagId: url.searchParams.get("tag_id") || "",
      eliminatedModelHit: eliminatedParam === "1" || eliminatedParam === "true",
      includeDrafts,
      search: url.searchParams.get("q") || "",
      sort: url.searchParams.get("sort") || "uploaded_desc",
      limit: Number(url.searchParams.get("limit") || 24),
      offset: Number(url.searchParams.get("offset") || 0),
    });
    return jResp({ ok: true, ...res });
  }

  if (route === "/assets/detail" && request.method === "GET") {
    const r2Key = (url.searchParams.get("key") || "").trim();
    if (!r2Key) return jResp({ ok: false, error: "缺少 key 参数" }, 400);
    const detail = await getAssetDetail(env, r2Key);
    if (!detail?.asset) return jResp({ ok: false, error: `未找到资产 ${r2Key}` }, 404);
    return jResp({ ok: true, ...detail });
  }

  if (route === "/assets/batch" && request.method === "PATCH") {
    const reqBody = await request.json();
    const { keys = [], patch = {}, sync_notion = false } = reqBody;
    if (!Array.isArray(keys) || keys.length === 0) {
      return jResp({ ok: false, error: "请先勾选至少 1 个资产" }, 400);
    }
    const actor = resolveActor(request, user, reqBody);
    const res = await batchUpdateAssets(env, { keys, patch, actor });

    let notionSynced = 0;
    if (sync_notion && env.NOTION_TOKEN && res.updated > 0) {
      for (const k of keys.slice(0, 20)) {
        const row = await env.DB.prepare("SELECT * FROM r2_objects WHERE r2_key=?").bind(k).first().catch(() => null);
        if (!row?.r2_url) continue;
        const pageId = await upsertAssetToNotion(env, {
          existingPageId: row.notion_page_id || "",
          title: row.display_title || `[${row.sku_id || "WS"}] ${k.split("/").pop()}`,
          r2Url: row.r2_url,
          assetType: row.media_type === "video" ? "AI视频片段" : "视频首帧",
          statusName: row.review_status || "待筛选",
          modelName: "WangShu DAM v3.2",
          prompt: row.notes || `R2 Key: ${k}`,
          skuId: row.sku_id || "WS-LIP-001",
          projectId: row.project_id || "",
        });
        if (pageId) {
          notionSynced++;
          await env.DB.prepare("UPDATE r2_objects SET notion_page_id=?, link_status='linked' WHERE r2_key=?")
            .bind(pageId, k)
            .run()
            .catch(() => {});
        }
      }
    }
    return jResp({ ...res, notion_synced: notionSynced });
  }

  if (route === "/assets/undo" && request.method === "POST") {
    const reqBody = await request.json().catch(() => ({}));
    const actor = resolveActor(request, user, reqBody);
    const res = await undoAssetAudit(env, reqBody.audit_id || "", actor);
    return jResp(res, res.ok ? 200 : 400);
  }

  if (route === "/assets/claim-batch" && request.method === "POST") {
    const reqBody = await request.json();
    const { keys = [], sku_id = "", asset_kind = "packshot", display_title = "", bind_as_sku_asset = false, sync_notion = false } = reqBody;
    const actor = resolveActor(request, user, reqBody);
    const res = await claimBatchAssets(env, {
      keys,
      skuId: sku_id,
      assetKind: asset_kind,
      displayTitle: display_title,
      bindAsSkuAsset: bind_as_sku_asset,
      actor,
    });
    if (!res.ok) return jResp(res, 400);

    let notionSynced = 0;
    if (sync_notion && env.NOTION_TOKEN && res.claimed > 0) {
      for (const k of keys.slice(0, 20)) {
        const row = await env.DB.prepare("SELECT * FROM r2_objects WHERE r2_key=?").bind(k).first().catch(() => null);
        if (!row?.r2_url) continue;
        const pageId = await upsertAssetToNotion(env, {
          existingPageId: row.notion_page_id || "",
          title: row.display_title || `[${sku_id}] ${k.split("/").pop()}`,
          r2Url: row.r2_url,
          assetType: row.media_type === "video" ? "AI视频片段" : "视频首帧",
          statusName: row.review_status || "待筛选",
          modelName: "R2 DAM Batch Claim",
          prompt: `R2 Key: ${k}`,
          skuId: sku_id,
          projectId: row.project_id || "",
        });
        if (pageId) {
          notionSynced++;
          await env.DB.prepare("UPDATE r2_objects SET notion_page_id=?, link_status='linked' WHERE r2_key=?")
            .bind(pageId, k)
            .run()
            .catch(() => {});
        }
      }
    }
    return jResp({ ...res, notion_synced: notionSynced });
  }

  if (route === "/assets/rules/apply" && request.method === "POST") {
    const reqBody = await request.json().catch(() => ({}));
    const dryRun = reqBody.dry_run !== false;
    const actor = resolveActor(request, user, reqBody);
    const res = await previewOrApplyAssetRules(env, { dryRun, actor });
    const preview = Array.isArray(res.preview)
      ? res.preview.map((c) => ({
          ...c,
          rule_name: Array.isArray(c.rules_matched) ? c.rules_matched.join(" + ") : c.rule_name || "",
          planned_patch: c.next || c.planned_patch || {},
        }))
      : [];
    return jResp({
      ...res,
      matched_count: res.matched_count ?? res.applied_count ?? 0,
      applied_count: res.applied_count ?? 0,
      preview,
    });
  }

  if (route === "/assets/backfill" && request.method === "POST") {
    const reqBody = await request.json().catch(() => ({}));
    const actor = resolveActor(request, user, reqBody);
    const res = await backfillAssetRelationsAndQc(env, {
      runQcLimit: Number(reqBody.run_qc_limit ?? 15),
      actor,
    });
    return jResp({
      ...res,
      relations_synced: res.relationsSynced,
      qc_checked: res.qcScanned,
      black_frames_found: res.blackFrameFound,
      warning_found: res.warningFound,
      missing_marked: res.missingMarked,
    });
  }

  if (route === "/assets/collections" && request.method === "GET") {
    const rows =
      (await env.DB.prepare("SELECT * FROM asset_collections ORDER BY sort_order ASC, created_at ASC").all().catch(() => ({ results: [] }))).results || [];
    return jResp({ ok: true, collections: rows });
  }

  if (route === "/assets/collections" && request.method === "POST") {
    const body = await request.json();
    const title = String(body.title || "").trim();
    if (!title) return jResp({ ok: false, error: "请输入集合名称" }, 400);
    const id = String(body.id || `col_${crypto.randomUUID().slice(0, 10)}`).trim();
    const icon = String(body.icon || "✦").trim();
    const filterJson = typeof body.filter_json === "string" ? body.filter_json : JSON.stringify(body.filter_json || {});
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO asset_collections (id, title, icon, filter_json, sort_order, is_builtin, created_by, created_at)
       VALUES (?, ?, ?, ?, 99, 0, ?, ?)
       ON CONFLICT(id) DO UPDATE SET title=excluded.title, icon=excluded.icon, filter_json=excluded.filter_json`
    )
      .bind(id, title, icon, filterJson, user.username, now)
      .run();
    return jResp({ ok: true, collection: { id, title, icon, filter_json: filterJson, created_by: user.username, created_at: now } });
  }

  if (route === "/assets/views" && request.method === "GET") {
    const rows =
      (await env.DB.prepare("SELECT * FROM asset_views ORDER BY is_default DESC, created_at ASC").all().catch(() => ({ results: [] }))).results || [];
    return jResp({ ok: true, views: rows });
  }

  if (route === "/assets/views" && request.method === "POST") {
    const body = await request.json();
    const title = String(body.title || "").trim();
    if (!title) return jResp({ ok: false, error: "请输入视图名称" }, 400);
    const id = String(body.id || `view_${crypto.randomUUID().slice(0, 10)}`).trim();
    const viewType = ["gallery", "table", "board"].includes(body.view_type) ? body.view_type : "gallery";
    const configJson = typeof body.config_json === "string" ? body.config_json : JSON.stringify(body.config_json || {});
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO asset_views (id, title, view_type, config_json, is_default, created_by, created_at)
       VALUES (?, ?, ?, ?, 0, ?, ?)
       ON CONFLICT(id) DO UPDATE SET title=excluded.title, view_type=excluded.view_type, config_json=excluded.config_json`
    )
      .bind(id, title, viewType, configJson, user.username, now)
      .run();
    return jResp({ ok: true, view: { id, title, view_type: viewType, config_json: configJson, created_by: user.username, created_at: now } });
  }

  // 12. ==================== Notion 6 大库全量双向同步 & 品牌合规 CI ====================
  if (route === "/notion/sync" && request.method === "POST") {
    if (!env.NOTION_TOKEN) {
      return jResp({ ok: false, error: "服务端尚未配置 NOTION_TOKEN Secret，请先添加到 Cloudflare Pages 密钥" }, 500);
    }
    const body = await request.json().catch(() => ({}));
    const scopes = Array.isArray(body.scopes) && body.scopes.length > 0
      ? body.scopes
      : ["models", "skus", "scripts", "assets", "refs", "worklogs", "docs"];

    const report = await syncAllFromNotion(env, scopes);
    await reconcileAndIndexR2(env, "");

    return jResp({
      ok: true,
      report,
      synced_models_count: report.models,
      synced_projects_count: report.scripts,
    });
  }

  if (route === "/ci/run" && request.method === "POST") {
    const body = await request.json();
    const now = new Date().toISOString();
    const nowShort = now.replace("T", " ").slice(0, 16);

    if (body.mode === "text" || typeof body.text === "string") {
      const dynCi = await evaluateDynamicBrandCi(env, {
        title: body.title || "在线草稿",
        text: body.text || "",
        skuId: body.sku_id || "GLOBAL",
        checkLength: true,
      });
      const issues = dynCi.issues;
      return jResp({
        ok: true,
        mode: "text",
        passed: issues.length === 0,
        issues,
        all_forbidden_words: dynCi.all_forbidden_words,
        summary: issues.length === 0 ? `✅ CI PASS (${nowShort}) · 符合望舒品牌视觉红线与活体知识库标准` : `❌ CI FAIL (${nowShort}): ${issues.join("；")}`,
      });
    }

    if (!env.NOTION_TOKEN) {
      return jResp({ ok: false, error: "服务端尚未配置 NOTION_TOKEN Secret，无法读取 Notion 脚本库（可使用在线文本预检）" }, 500);
    }
    const ids = getNotionIds(env);
    const includeAll = Boolean(body.include_all);
    const pages = await notionQueryAll(env, ids.scriptDsId);
    const results = [];

    for (const p of pages) {
      const props = p.properties || {};
      const st = props["制作状态"]?.select?.name || "";
      if (!includeAll && st !== "PR待审") continue;

      let title = "";
      for (const v of Object.values(props)) {
        if (v?.type === "title") title = (v.title || []).map((x) => x.plain_text || "").join("");
      }
      const { text: pageText } = await extractNotionPageTextAndImages(env, p.id, true);
      const dynCi = await evaluateDynamicBrandCi(env, { title, text: pageText, checkLength: true });
      const issues = dynCi.issues;
      const passed = issues.length === 0;
      const msg = passed ? `✅ CI PASS (${nowShort})` : `❌ CI FAIL (${nowShort}): ${issues.join("；")}`;

      if (st === "PR待审") {
        const patchProps = {
          "CI质检结果": { rich_text: [{ text: { content: msg } }] },
        };
        if (!passed) {
          patchProps["制作状态"] = { select: { name: "需修改（CI/评审打回）" } };
        }
        await notionFetch(env, `/pages/${p.id}`, "PATCH", { properties: patchProps }).catch(() => {});
      }

      const repId = `ci_${crypto.randomUUID().slice(0, 10)}`;
      await env.DB.prepare(
        `INSERT INTO ci_reports (id, notion_page_id, title, status, issues_json, checked_by, checked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(repId, p.id, title || p.id, passed ? "PASS" : "FAIL", JSON.stringify(issues), user.username, now)
        .run();

      results.push({ id: repId, title, notion_status: st, passed, issues, message: msg });
    }

    return jResp({ ok: true, mode: "notion", checked_count: results.length, results });
  }

  // 13. 外部批量入库接口（兼容保留，已加固 ai_paused 守卫与 ON CONFLICT 不归零）
  if (route === "/ingest" && request.method === "POST") {
    const reqBody = await request.json();
    const { project, shots = [], variants = [] } = reqBody;
    const isAi = isAiActorRequest(request, user, reqBody);
    const targetPid = project?.id || shots[0]?.project_id || variants[0]?.project_id || "";
    const pauseBlock = await checkAiPausedGuard(env, targetPid, isAi, corsHeaders);
    if (pauseBlock) return pauseBlock;

    if (project?.model_id) {
      const mc = checkModelCode(project.model_id);
      if (!mc.ok) return jResp({ ok: false, error: mc.error }, 400);
      project.model_id = mc.code;
    }

    const now = new Date().toISOString();
    if (project?.id) {
      await env.DB.prepare(
        `INSERT INTO projects (id, code, title, sku_id, campaign_type, model_id, model_name, model_ref_url, notion_page_id, status, sheet_r2_url, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           code=excluded.code, title=excluded.title, sku_id=excluded.sku_id, campaign_type=excluded.campaign_type,
           model_id=excluded.model_id, model_name=excluded.model_name, model_ref_url=excluded.model_ref_url,
           notion_page_id=CASE WHEN excluded.notion_page_id!='' THEN excluded.notion_page_id ELSE projects.notion_page_id END,
           status=excluded.status,
           sheet_r2_url=CASE WHEN excluded.sheet_r2_url!='' THEN excluded.sheet_r2_url ELSE projects.sheet_r2_url END,
           updated_at=excluded.updated_at`
      )
        .bind(
          project.id,
          project.code || project.id,
          project.title,
          project.sku_id || "WS-LIP-001",
          project.campaign_type || "video",
          project.model_id || "EU-03",
          project.model_name || "",
          project.model_ref_url || "",
          project.notion_page_id || "",
          project.status || "AI执行中",
          project.sheet_r2_url || "",
          now
        )
        .run();
    }
    for (const s of shots) {
      await env.DB.prepare(
        `INSERT INTO shots (id, project_id, code, sort_order, title, lip_state, default_motion_prompt, edit_duration)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           code=excluded.code, sort_order=excluded.sort_order, title=excluded.title,
           lip_state=excluded.lip_state, default_motion_prompt=excluded.default_motion_prompt,
           edit_duration=excluded.edit_duration`
      )
        .bind(s.id, s.project_id, s.code, s.sort_order || 1, s.title, s.lip_state || "", s.default_motion_prompt || "", s.edit_duration || 3.5)
        .run();
    }
    for (const v of variants) {
      const vid = v.id || `var_${crypto.randomUUID().slice(0, 10)}`;
      await env.DB.prepare(
        `INSERT INTO variants (id, project_id, shot_id, shot_code, version, parent_variant_id, r2_url, prompt, tweak_note, engine, status, created_by, sku_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           r2_url=excluded.r2_url, prompt=excluded.prompt, tweak_note=excluded.tweak_note,
           engine=excluded.engine,
           status=CASE WHEN variants.manual_override=1 THEN variants.status ELSE excluded.status END`
      )
        .bind(
          vid,
          v.project_id,
          v.shot_id,
          v.shot_code,
          v.version || 1,
          v.parent_variant_id || "",
          v.r2_url,
          v.prompt || "",
          v.tweak_note || "批量导入",
          v.engine || "fal:flux-kontext",
          v.status || "candidate",
          user.username,
          v.sku_id || project?.sku_id || "WS-LIP-001",
          now
        )
        .run();
    }
    return jResp({ ok: true, ingested_variants: variants.length });
  }

  // 14. ==================== v3.2 AI 导演零粘贴双向同步、节点画布、多 Take 与高频预设库 ====================

  // 14A. AI 导演故事板一键发布入库（CI 拦截 + R2 JSON 归档 + D1 Upsert + Notion 双向同步）
  if (route === "/storyboards/publish" && request.method === "POST") {
    const body = await request.json();
    const skuId = String(body.sku_id || "WS-LIP-001").trim().toUpperCase();
    const campaignType = body.campaign_type === "image" ? "image" : "video";
    const pid = String(body.project_id || body.code || `SB-${Date.now().toString().slice(-6)}`).trim();
    const code = String(body.code || pid).trim();
    const title = String(body.title || "").trim();
    const rawModelId = String(body.model_id || "EU-03").trim();
    const aspectRatio = String(body.aspect_ratio || (campaignType === "image" ? "4:5" : "9:16")).trim();
    const scriptBody = String(body.script_body || "").trim();
    const subtitles = Array.isArray(body.subtitles) ? body.subtitles : [];
    const viOverlayKey = String(body.vi_overlay_key || "01_wangshu_wordmark_gold").trim();
    const inputShots = Array.isArray(body.shots) ? body.shots : [];

    const actor = resolveActor(request, user, body);
    const isAi = isAiActorRequest(request, user, body);
    const pauseBlock = await checkAiPausedGuard(env, pid, isAi, corsHeaders);
    if (pauseBlock) return pauseBlock;

    if (!title) {
      return jResp({ ok: false, error: "请填写故事板企划标题 (title)" }, 400);
    }

    const modelCheck = checkModelCode(rawModelId);
    if (!modelCheck.ok) {
      return jResp({ ok: false, error: modelCheck.error }, 400);
    }
    const modelCode = modelCheck.code;

    const shotCiChunks = inputShots
      .map((s) => `${s.title || ""} ${s.prompt || ""} ${s.default_motion_prompt || s.motion_prompt || ""} ${s.ru_subtitle || ""}`)
      .join("\n");
    const ciIssues = evaluateBrandCi(title, `${modelCode}\n${scriptBody}\n${shotCiChunks}`, false);
    if (ciIssues.length > 0) {
      return jResp(
        { ok: false, error: `故事板触发望舒品牌红线拦截：${ciIssues.join("；")}`, issues: ciIssues },
        400
      );
    }

    const now = new Date().toISOString();
    const [modelRow, skuRow, existing] = await Promise.all([
      env.DB.prepare("SELECT * FROM signed_models WHERE code=?").bind(modelCode).first().catch(() => null),
      env.DB.prepare("SELECT * FROM skus WHERE id=?").bind(skuId).first().catch(() => null),
      env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(pid).first().catch(() => null),
    ]);

    const storyboardArchive = await putJsonToR2(
      env,
      `storyboards/${pid}`,
      {
        version: "3.1",
        published_at: now,
        published_by: actor,
        project_id: pid,
        code,
        title,
        sku_id: skuId,
        model_id: modelCode,
        campaign_type: campaignType,
        aspect_ratio: aspectRatio,
        script_body: scriptBody,
        subtitles,
        vi_overlay_key: viOverlayKey,
        shots: inputShots,
      },
      {
        skuId,
        projectId: pid,
        filenameStem: code,
        notes: `AI 导演故事板归档 · ${title}`,
      }
    );
    const storyboardR2Url = storyboardArchive?.r2Url || "";

    const prevBrief = safeJsonParse(existing?.brief_json, {});
    const mergedBrief = {
      ...prevBrief,
      ...(typeof body.brief === "object" && body.brief ? body.brief : {}),
      storyboard_r2_url: storyboardR2Url,
      last_published_by: actor,
      last_published_at: now,
    };

    const projectRow = {
      id: pid,
      code,
      title,
      sku_id: skuId,
      campaign_type: campaignType,
      aspect_ratio: aspectRatio,
      model_id: modelCode,
      model_name: modelRow?.title || existing?.model_name || `${modelCode} 签约数字模特`,
      model_ref_url: modelRow?.primary_r2_url || existing?.model_ref_url || "",
      notion_page_id: existing?.notion_page_id || "",
      status: body.status || existing?.status || "制作中",
      sheet_r2_url: existing?.sheet_r2_url || "",
      script_body: scriptBody,
      subtitles_json: JSON.stringify(subtitles),
      vi_overlay_key: viOverlayKey,
      brief_json: JSON.stringify(mergedBrief),
      updated_at: now,
    };

    await env.DB.prepare(
      `INSERT INTO projects (
         id, code, title, sku_id, campaign_type, aspect_ratio, model_id, model_name, model_ref_url,
         notion_page_id, status, sheet_r2_url, script_body, subtitles_json, vi_overlay_key, brief_json, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         code = excluded.code,
         title = excluded.title,
         sku_id = excluded.sku_id,
         campaign_type = excluded.campaign_type,
         aspect_ratio = excluded.aspect_ratio,
         model_id = excluded.model_id,
         model_name = excluded.model_name,
         model_ref_url = excluded.model_ref_url,
         status = excluded.status,
         script_body = excluded.script_body,
         subtitles_json = excluded.subtitles_json,
         vi_overlay_key = excluded.vi_overlay_key,
         brief_json = excluded.brief_json,
         updated_at = excluded.updated_at`
    )
      .bind(
        projectRow.id,
        projectRow.code,
        projectRow.title,
        projectRow.sku_id,
        projectRow.campaign_type,
        projectRow.aspect_ratio,
        projectRow.model_id,
        projectRow.model_name,
        projectRow.model_ref_url,
        projectRow.notion_page_id,
        projectRow.status,
        projectRow.sheet_r2_url,
        projectRow.script_body,
        projectRow.subtitles_json,
        projectRow.vi_overlay_key,
        projectRow.brief_json,
        projectRow.updated_at
      )
      .run();

    const defaultProductRef =
      (
        await env.DB.prepare(
          "SELECT r2_url FROM sku_assets WHERE sku_id=? AND asset_role IN ('handheld_ref','packshot') ORDER BY sort_order ASC LIMIT 1"
        )
          .bind(skuId)
          .first()
          .catch(() => null)
      )?.r2_url ||
      skuRow?.cover_r2_url ||
      "";

    const upsertedShots = [];
    for (let i = 0; i < inputShots.length; i++) {
      const sh = inputShots[i] || {};
      const shotCode = String(sh.code || `${campaignType === "image" ? "KV" : "M"}-${i + 1}`).trim();
      const shotId = String(sh.id || `${pid}_${shotCode}`).trim();
      const prevShot = await env.DB.prepare("SELECT * FROM shots WHERE id=?").bind(shotId).first().catch(() => null);
      const includeProd = Number(sh.include_product ?? prevShot?.include_product ?? 0) ? 1 : 0;
      const prodRefUrl = String(
        sh.product_ref_url ?? prevShot?.product_ref_url ?? (includeProd ? defaultProductRef : "")
      ).trim();

      const shotObj = {
        id: shotId,
        project_id: pid,
        code: shotCode,
        sort_order: Number(sh.sort_order ?? i + 1),
        title: String(sh.title ?? prevShot?.title ?? `${shotCode} 分镜`).trim(),
        lip_state: String(sh.lip_state ?? prevShot?.lip_state ?? skuRow?.hero_shade ?? "默认妆效").trim(),
        default_motion_prompt: String(
          sh.default_motion_prompt ?? sh.motion_prompt ?? prevShot?.default_motion_prompt ?? ""
        ).trim(),
        edit_duration: Number(sh.edit_duration ?? prevShot?.edit_duration ?? (campaignType === "image" ? 0 : 3.2)),
        include_product: includeProd,
        product_ref_url: prodRefUrl,
        model_angle: String(sh.model_angle ?? prevShot?.model_angle ?? "02_3quarter_left").trim(),
        aspect_ratio: String(sh.aspect_ratio ?? prevShot?.aspect_ratio ?? aspectRatio).trim(),
        ru_subtitle: String(sh.ru_subtitle ?? prevShot?.ru_subtitle ?? "").trim(),
        locked_video_job_id: String(prevShot?.locked_video_job_id || ""),
      };

      await env.DB.prepare(
        `INSERT INTO shots (
           id, project_id, code, sort_order, title, lip_state, default_motion_prompt, edit_duration,
           include_product, product_ref_url, model_angle, aspect_ratio, ru_subtitle, locked_video_job_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           code = excluded.code,
           sort_order = excluded.sort_order,
           title = excluded.title,
           lip_state = excluded.lip_state,
           default_motion_prompt = excluded.default_motion_prompt,
           edit_duration = excluded.edit_duration,
           include_product = excluded.include_product,
           product_ref_url = excluded.product_ref_url,
           model_angle = excluded.model_angle,
           aspect_ratio = excluded.aspect_ratio,
           ru_subtitle = excluded.ru_subtitle`
      )
        .bind(
          shotObj.id,
          shotObj.project_id,
          shotObj.code,
          shotObj.sort_order,
          shotObj.title,
          shotObj.lip_state,
          shotObj.default_motion_prompt,
          shotObj.edit_duration,
          shotObj.include_product,
          shotObj.product_ref_url,
          shotObj.model_angle,
          shotObj.aspect_ratio,
          shotObj.ru_subtitle,
          shotObj.locked_video_job_id
        )
        .run();

      upsertedShots.push({ ...shotObj, suggested_prompt: sh.prompt || "" });
    }

    let notionSync = { synced: false };
    if (body.sync_notion !== false && env.NOTION_TOKEN) {
      notionSync = await pushCampaignToNotion(env, projectRow, upsertedShots);
    }

    await logActivity(env, {
      projectId: pid,
      actor,
      actionType: "storyboard_publish",
      targetType: "project",
      targetId: pid,
      summary: `${isAi ? "[AI 导演]" : `[${actor}]`} 推送分镜包《${title}》（SKU:${skuId} · 模特:${modelCode} · 共 ${upsertedShots.length} 镜，已归档 R2）`,
      detail: {
        prompt: scriptBody || shotCiChunks.slice(0, 1000),
        model: modelCode,
        sku_id: skuId,
        shot_codes: upsertedShots.map((s) => s.code),
        storyboard_r2_url: storyboardR2Url,
      },
      createdAt: now,
    });

    return jsonResp({
      ok: true,
      project: projectRow,
      shots: upsertedShots,
      storyboard_r2_url: storyboardR2Url,
      notion_sync: notionSync,
    });
  }

  // 14B. 项目审片状态结构化回传（供 AI 导演 / 自动化脚本一键读取定稿、打回批注、视频多 Take、人工锁定节点与成本汇总）
  const reviewSummaryMatch = route.match(/^\/projects\/([^/]+)\/review-summary$/);
  if (reviewSummaryMatch && request.method === "GET") {
    const pid = decodeURIComponent(reviewSummaryMatch[1]);
    const project = await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(pid).first();
    if (!project) return jsonResp({ ok: false, error: `未找到项目 ${pid}` }, 404);

    const [sku, shots, variants, comments, jobs, costSummary] = await Promise.all([
      env.DB.prepare("SELECT * FROM skus WHERE id=?").bind(project.sku_id || "WS-LIP-001").first().catch(() => null),
      env.DB.prepare("SELECT * FROM shots WHERE project_id=? ORDER BY sort_order ASC").bind(pid).all().then((r) => r.results || []),
      env.DB.prepare("SELECT * FROM variants WHERE project_id=? ORDER BY version ASC").bind(pid).all().then((r) => r.results || []),
      env.DB.prepare("SELECT * FROM comments WHERE project_id=? ORDER BY created_at ASC").bind(pid).all().then((r) => r.results || []),
      env.DB.prepare("SELECT * FROM jobs WHERE project_id=? ORDER BY created_at DESC").bind(pid).all().then((r) => r.results || []),
      computeCostSummary(env, pid),
    ]);

    const videoJobs = jobs.filter(
      (j) =>
        j.job_type.startsWith("runway") ||
        j.job_type.startsWith("video_") ||
        String(j.output_r2_url || "").endsWith(".mp4")
    );
    const audioClips = jobs.filter(
      (j) => j.job_type === "audio_gen" || String(j.output_r2_url || "").endsWith(".mp3")
    );

    const humanLockedVariants = variants.filter((v) => Number(v.manual_override || 0) === 1);
    const humanOverriddenJobs = jobs.filter((j) => Number(j.manual_override || 0) === 1);
    const protectedShotIds = new Set();

    const enrichedShots = shots.map((shot) => {
      const shotVars = variants.filter((v) => v.shot_id === shot.id);
      const shotVarIds = new Set(shotVars.map((v) => v.id));
      const shotComments = comments.filter((c) => shotVarIds.has(c.variant_id));
      const shotVideos = videoJobs.filter((j) => j.shot_id === shot.id);

      const lockedVariant = shotVars.find((v) => v.status === "locked") || null;
      const primary =
        shotVideos.find(
          (j) => j.take_role === "primary" || (shot.locked_video_job_id && j.id === shot.locked_video_job_id)
        ) || null;
      const auditions = shotVideos.filter((j) => j.id !== primary?.id && j.take_role === "audition");
      const candidates = shotVideos.filter((j) => j.id !== primary?.id && j.take_role !== "audition");

      const humanLockedVariant = shotVars.find((v) => v.status === "locked" && Number(v.manual_override || 0) === 1) || null;
      const humanLockedVideo = shotVideos.find((j) => j.take_role === "primary" && Number(j.manual_override || 0) === 1) || null;
      const hasHumanOverride = Boolean(humanLockedVariant || humanLockedVideo || shotVars.some((v) => Number(v.manual_override || 0) === 1));
      if (hasHumanOverride) protectedShotIds.add(shot.id);

      return {
        ...shot,
        has_human_override: hasHumanOverride,
        human_locked_variant_id: humanLockedVariant?.id || null,
        human_locked_video_job_id: humanLockedVideo?.id || null,
        locked_variant: lockedVariant,
        needs_tweak_variants: shotVars.filter((v) => v.status === "needs_tweak"),
        candidate_variants: shotVars.filter((v) => v.status === "candidate"),
        all_variants: shotVars,
        comments: shotComments,
        video_takes: {
          primary,
          auditions,
          candidates,
        },
      };
    });

    return jsonResp({
      ok: true,
      project,
      ai_paused: Number(project.ai_paused || 0),
      human_overrides: {
        ai_paused: Number(project.ai_paused || 0),
        protected_shot_ids: [...protectedShotIds],
        locked_variants: humanLockedVariants.map((v) => ({
          variant_id: v.id,
          node_id: `node_var_${v.id}`,
          shot_id: v.shot_id,
          shot_code: v.shot_code,
          version: v.version,
          status: v.status,
          locked_by: v.locked_by || "",
        })),
        overridden_jobs: humanOverriddenJobs.map((j) => ({
          job_id: j.id,
          node_id: `node_job_${j.id}`,
          shot_id: j.shot_id,
          shot_code: j.shot_code,
          engine: j.engine,
          take_role: j.take_role,
          created_by: j.created_by || "",
        })),
      },
      sku: sku || null,
      cost_summary: {
        project_cost_usd: costSummary.project_cost_usd,
        today_team_cost_usd: costSummary.today_team_cost_usd,
      },
      shots: enrichedShots,
      audio_clips: audioClips,
    });
  }

  // 14C. 交互式视频/连续性节点连线画布读取与持久化 (/api/projects/:id/graph) — v3.4 横向分镜流 + 多视角图集 + 边级子图配置
  const graphMatch = route.match(/^\/projects\/([^/]+)\/graph$/);
  if (graphMatch && request.method === "GET") {
    const pid = decodeURIComponent(graphMatch[1]);
    const forceReset = url.searchParams.get("reset_layout") === "1";
    const [proj, existingNodes, existingEdges] = await Promise.all([
      env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(pid).first().catch(() => null),
      env.DB.prepare("SELECT * FROM canvas_nodes WHERE project_id=? ORDER BY pos_x ASC, pos_y ASC")
        .bind(pid)
        .all()
        .then((r) => r.results || [])
        .catch(() => []),
      env.DB.prepare("SELECT * FROM canvas_edges WHERE project_id=? ORDER BY sort_order ASC, created_at ASC")
        .bind(pid)
        .all()
        .then((r) => r.results || [])
        .catch(() => []),
    ]);
    const graphRevision = Number(proj?.graph_revision || 1);
    const skuId = proj?.sku_id || "WS-LIP-001";
    const modelCode = proj?.model_id || "EU-03";

    // 实时聚合并过滤人物 / SKU / 场景多视角图集（仅允许浏览器可渲染静态图，严禁拉取已淘汰模特）
    const isRenderableImg = (keyOrUrl) => {
      const s = String(keyOrUrl || "");
      if (!/\.(png|jpe?g|webp)(\?.*)?$/i.test(s)) return false;
      if (/_README|\/trash\/|\/drafts\//i.test(s)) return false;
      if (/(?:^|\/|_)(EU-02|AS-01|AS-02)(?:_|\/|\.|$)/i.test(s)) return false;
      return true;
    };
    const stemFromKey = (k) =>
      String(k || "")
        .split("/")
        .pop()
        .replace(/^\d{8}_\d{6}_/, "")
        .replace(/\.[a-z0-9]+$/i, "");

    const [sku, modelRow, skuAssetRows, modelR2Rows, skuR2Rows, sceneR2Rows, sceneNotionRows] = await Promise.all([
      env.DB.prepare("SELECT * FROM skus WHERE id=?").bind(skuId).first().catch(() => null),
      env.DB.prepare("SELECT * FROM signed_models WHERE code=?").bind(modelCode).first().catch(() => null),
      env.DB.prepare("SELECT * FROM sku_assets WHERE sku_id=? ORDER BY sort_order ASC").bind(skuId).all().then((r) => r.results || []).catch(() => []),
      env.DB.prepare("SELECT r2_key, r2_url, display_title, qc_status FROM r2_objects WHERE r2_key LIKE ? AND COALESCE(is_missing,0)=0 ORDER BY r2_key ASC")
        .bind(`models/signed/${modelCode}/%`)
        .all()
        .then((r) => r.results || [])
        .catch(() => []),
      env.DB.prepare("SELECT r2_key, r2_url, display_title, asset_kind, qc_status FROM r2_objects WHERE r2_key LIKE ? AND COALESCE(is_missing,0)=0 ORDER BY r2_key ASC")
        .bind(`sku/${skuId}/%`)
        .all()
        .then((r) => r.results || [])
        .catch(() => []),
      env.DB.prepare("SELECT r2_key, r2_url, display_title, review_status, qc_status FROM r2_objects WHERE r2_key LIKE 'scenes/%' AND COALESCE(is_missing,0)=0 ORDER BY r2_key ASC")
        .all()
        .then((r) => r.results || [])
        .catch(() => []),
      env.DB.prepare("SELECT id, title, asset_type, review_status, r2_url FROM notion_assets WHERE asset_type LIKE '%场景%' AND r2_url LIKE 'http%' ORDER BY updated_at DESC")
        .all()
        .then((r) => r.results || [])
        .catch(() => []),
    ]);

    // 1. 模特多视角图集
    const modelPortfolio = [];
    const seenModelUrls = new Set();
    for (const r of modelR2Rows) {
      if (!r.r2_url || r.qc_status === "black_frame" || !isRenderableImg(r.r2_key)) continue;
      if (seenModelUrls.has(r.r2_url)) continue;
      seenModelUrls.add(r.r2_url);
      const code = stemFromKey(r.r2_key);
      modelPortfolio.push({
        url: r.r2_url,
        key: r.r2_key,
        code,
        title: r.display_title || code,
        role: "model_angle",
      });
    }
    const fallbackModelUrl = modelRow?.primary_r2_url || proj?.model_ref_url || "";
    if (fallbackModelUrl && !seenModelUrls.has(fallbackModelUrl) && isRenderableImg(fallbackModelUrl)) {
      modelPortfolio.unshift({
        url: fallbackModelUrl,
        key: "",
        code: `${modelCode}_primary`,
        title: `${modelCode} 主基准视角`,
        role: "model_angle",
      });
    }

    // 2. SKU 多视角图集（优先：master-packshots 7 视角 + handheld-scale-refs 6 张手持 + 已登记 sku_assets）
    const skuPortfolio = [];
    const seenSkuUrls = new Set();
    const pushSkuItem = (url, key, title, role) => {
      if (!url || seenSkuUrls.has(url) || !isRenderableImg(key || url)) return;
      seenSkuUrls.add(url);
      const code = stemFromKey(key || url);
      skuPortfolio.push({
        url,
        key: key || "",
        code,
        title: title && !/^IMG-|^B02-/.test(title) ? title : code,
        role,
      });
    };
    for (const r of skuR2Rows) {
      if (r.qc_status === "black_frame") continue;
      if (String(r.r2_key || "").includes("/master-packshots/")) {
        pushSkuItem(r.r2_url, r.r2_key, r.display_title, "packshot");
      }
    }
    for (const r of skuR2Rows) {
      if (r.qc_status === "black_frame") continue;
      if (String(r.r2_key || "").includes("/handheld-scale-refs/")) {
        pushSkuItem(r.r2_url, r.r2_key, r.display_title, "handheld_ref");
      }
    }
    for (const a of skuAssetRows) {
      if (a.asset_role === "lineart") continue;
      pushSkuItem(a.r2_url, "", a.title, a.asset_role || "packshot");
    }
    if (skuPortfolio.length === 0 && sku?.cover_r2_url) {
      pushSkuItem(sku.cover_r2_url, "", `${sku.code} 主图`, "packshot");
    }

    // 3. 场景空间母版多视角图集（R2 scenes/ + Notion DB 4 场景空间母版）
    const scenePortfolio = [];
    const seenSceneUrls = new Set();
    let primarySceneCode = "SCN-01";
    let primarySceneLabel = "SCN-01 · 剧院暖洞石前厅场景集";
    for (const r of sceneR2Rows) {
      if (!r.r2_url || r.qc_status === "black_frame" || !isRenderableImg(r.r2_key)) continue;
      if (seenSceneUrls.has(r.r2_url)) continue;
      seenSceneUrls.add(r.r2_url);
      const segs = String(r.r2_key).split("/");
      const folder = segs[1] || "SCN-01";
      const scMatch = folder.match(/^(SCN-\d+)/i);
      const scCode = scMatch ? scMatch[1].toUpperCase() : "SCN-01";
      if (scenePortfolio.length === 0) {
        primarySceneCode = scCode;
        primarySceneLabel = folder.includes("theater_travertine")
          ? `${scCode} · 暖洞石剧院前厅场景集`
          : `${scCode} · ${folder.replace(/^SCN-\d+_?/i, "") || "场景空间母版"}`;
      }
      const code = stemFromKey(r.r2_key);
      scenePortfolio.push({
        url: r.r2_url,
        key: r.r2_key,
        code,
        title: r.display_title || code,
        role: "scene_ref",
        scene_code: scCode,
      });
    }
    for (const r of sceneNotionRows) {
      if (!r.r2_url || seenSceneUrls.has(r.r2_url) || !isRenderableImg(r.r2_url)) continue;
      const st = String(r.review_status || "");
      if (st && /淘汰|驳回|作废/.test(st)) continue;
      seenSceneUrls.add(r.r2_url);
      const m = String(r.title || "").match(/(SCN-\d+)/i);
      scenePortfolio.push({
        url: r.r2_url,
        key: "",
        code: r.title || "SCN_Notion",
        title: r.title || "场景空间母版",
        role: "scene_ref",
        scene_code: m ? m[1].toUpperCase() : primarySceneCode,
      });
    }

    const portfolios = {
      model: modelPortfolio,
      sku: skuPortfolio,
      scene: scenePortfolio,
    };

    // 查询本项目全部分镜、变体数量（用于每张母板卡显示 N Takes 与 1镜1槽位去噪）及任务
    const [shots, variants, jobs] = await Promise.all([
      env.DB.prepare("SELECT * FROM shots WHERE project_id=? ORDER BY sort_order ASC").bind(pid).all().then((r) => r.results || []).catch(() => []),
      env.DB.prepare("SELECT * FROM variants WHERE project_id=? ORDER BY shot_id ASC, version ASC").bind(pid).all().then((r) => r.results || []).catch(() => []),
      env.DB.prepare("SELECT * FROM jobs WHERE project_id=? ORDER BY created_at ASC").bind(pid).all().then((r) => r.results || []).catch(() => []),
    ]);

    const takesCountByShotId = new Map();
    const bestStartByShotId = new Map();
    const bestEndByShotId = new Map();
    const hasLockedPairByShotId = new Map();
    for (const sh of shots) {
      const sVars = variants.filter((v) => v.shot_id === sh.id && v.status !== "rejected");
      takesCountByShotId.set(sh.id, sVars.length);

      const startVars = sVars.filter((v) => (v.frame_role || "start") !== "end");
      const endVars = sVars.filter((v) => v.frame_role === "end");

      const bestStart =
        (sh.locked_start_variant_id && startVars.find((v) => v.id === sh.locked_start_variant_id)) ||
        startVars.find((v) => v.status === "locked") ||
        [...startVars].sort((a, b) => Number(b.version || 0) - Number(a.version || 0))[0] ||
        null;
      const bestEnd =
        (sh.locked_end_variant_id && endVars.find((v) => v.id === sh.locked_end_variant_id)) ||
        endVars.find((v) => v.status === "locked") ||
        [...endVars].sort((a, b) => Number(b.version || 0) - Number(a.version || 0))[0] ||
        null;

      if (bestStart) bestStartByShotId.set(sh.id, bestStart);
      if (bestEnd) bestEndByShotId.set(sh.id, bestEnd);
      hasLockedPairByShotId.set(sh.id, Boolean(bestStart?.status === "locked" && bestEnd?.status === "locked"));
    }

    // 检测是否需要自动瘦身升级：
    // 1) 旧版 v3.1 纵向堆叠画布（无 scene_ref、y > 1200）
    // 2) 同一分镜被平铺成多个 master_image 节点（违背「一镜一槽位」）
    // 3) 旧版自动生成的强行串行 shot_continuity 链（>= shots.length - 1 条且尚未人工深度编排）
    const hasSceneNode = existingNodes.some((n) => n.node_type === "scene_ref");
    const existingMasters = existingNodes.filter((n) => n.node_type === "master_image");
    const masterXs = existingMasters.map((n) => Number(n.pos_x || 0));
    const masterYs = existingMasters.map((n) => Number(n.pos_y || 0));
    const masterXSpan = masterXs.length > 0 ? Math.max(...masterXs) - Math.min(...masterXs) : 0;
    const maxMasterY = masterYs.length > 0 ? Math.max(...masterYs) : 0;
    const isLegacyVerticalGraph =
      existingNodes.length > 0 && !hasSceneNode && existingMasters.length >= 4 && maxMasterY > 1200 && masterXSpan < 200;

    const seenMasterShotIds = new Set();
    let hasDuplicateMastersPerShot = false;
    for (const mn of existingMasters) {
      const cfg = safeJsonParse(mn.config_json, {});
      const sid = cfg.shot_id || "";
      if (sid) {
        if (seenMasterShotIds.has(sid)) {
          hasDuplicateMastersPerShot = true;
          break;
        }
        seenMasterShotIds.add(sid);
      }
    }
    const continuityCount = existingEdges.filter((e) => e.edge_type === "shot_continuity").length;
    const hasForcedSerialChain = shots.length >= 3 && continuityCount >= shots.length - 1 && graphRevision <= 3;
    const needsAutoUpgrade = isLegacyVerticalGraph || hasDuplicateMastersPerShot || hasForcedSerialChain;

    if (existingNodes.length > 0 && !forceReset && !needsAutoUpgrade) {
      // 为已有节点实时挂载最新多视角图集、各分镜 takes_count 与首尾帧双槽位实况
      const enrichedNodes = existingNodes.map((n) => {
        const cfg = safeJsonParse(n.config_json, {});
        if (n.node_type === "model_ref") {
          cfg.portfolio = modelPortfolio;
          if (!cfg.thumb_url && !cfg.r2_url && modelPortfolio[0]?.url) cfg.thumb_url = modelPortfolio[0].url;
          if (!Array.isArray(cfg.selected_urls) || cfg.selected_urls.length === 0) {
            cfg.selected_urls = modelPortfolio[0]?.url ? [modelPortfolio[0].url] : [];
          }
          return { ...n, config_json: JSON.stringify(cfg) };
        }
        if (n.node_type === "sku_ref") {
          cfg.portfolio = skuPortfolio;
          if (!cfg.thumb_url && !cfg.r2_url && skuPortfolio[0]?.url) cfg.thumb_url = skuPortfolio[0].url;
          if (!Array.isArray(cfg.selected_urls) || cfg.selected_urls.length === 0) {
            cfg.selected_urls = skuPortfolio[0]?.url ? [skuPortfolio[0].url] : [];
          }
          return { ...n, config_json: JSON.stringify(cfg) };
        }
        if (n.node_type === "scene_ref") {
          cfg.portfolio = scenePortfolio;
          if (!cfg.thumb_url && !cfg.r2_url && scenePortfolio[0]?.url) cfg.thumb_url = scenePortfolio[0].url;
          if (!Array.isArray(cfg.selected_urls) || cfg.selected_urls.length === 0) {
            cfg.selected_urls = scenePortfolio[0]?.url ? [scenePortfolio[0].url] : [];
          }
          return { ...n, config_json: JSON.stringify(cfg) };
        }
        if (n.node_type === "master_image" && cfg.shot_id && takesCountByShotId.has(cfg.shot_id)) {
          const stVar = bestStartByShotId.get(cfg.shot_id) || null;
          const edVar = bestEndByShotId.get(cfg.shot_id) || null;
          cfg.takes_count = takesCountByShotId.get(cfg.shot_id);
          if (stVar) {
            cfg.start_variant_id = stVar.id;
            cfg.start_r2_url = stVar.r2_url || "";
            cfg.start_version = stVar.version;
            cfg.start_status = stVar.status;
          }
          if (edVar) {
            cfg.end_variant_id = edVar.id;
            cfg.end_r2_url = edVar.r2_url || "";
            cfg.end_version = edVar.version;
            cfg.end_status = edVar.status;
            cfg.has_end_frame = true;
          } else {
            cfg.has_end_frame = false;
          }
          return { ...n, config_json: JSON.stringify(cfg) };
        }
        return n;
      });
      return jResp({
        ok: true,
        nodes: enrichedNodes,
        edges: existingEdges,
        portfolios,
        graph_revision: graphRevision,
        auto_generated: false,
      });
    }

    // 合成极简语义 3 层横向紧凑画布（一镜一槽位 + 首尾帧双槽位 + 按需连参考，不强行串行静帧链）：
    //   Track 1 (y = 40):  model_ref / sku_ref / scene_ref 资产母版多视角图集节点
    //   Track 2 (y = 320): 按 shots.sort_order 横向排列 1 镜 1 槽位分镜帧节点 (x = 60 + idx * 340)
    //   Track 3 (y = 660): 各分镜下方横向排列 video_clip / live_footage，最右侧放置 fcp_output 汇流节点
    const now = new Date().toISOString();
    const synthNodes = [];
    const synthEdges = [];
    let edgeSeq = 1;
    const pushEdge = (sourceId, targetId, edgeType, sortOrder = edgeSeq++, edgeConfig = {}) => {
      if (!sourceId || !targetId) return;
      synthEdges.push({
        id: `edge_${pid}_auto_${edgeSeq}_${crypto.randomUUID().slice(0, 6)}`,
        project_id: pid,
        source_node_id: sourceId,
        target_node_id: targetId,
        edge_type: edgeType,
        sort_order: sortOrder,
        config_json: JSON.stringify(edgeConfig || {}),
        created_at: now,
      });
    };

    // 语义判定：该镜头是否包含人物模特 / 场景空间（避免把模特连到纯桌拍或纯产品手部特写）
    const shotNeedsModel = (sh) => {
      const txt = `${sh.code || ""} ${sh.title || ""}`;
      if (/(水盘|尾帧|桌拍|静物|空镜|纯产品|抽拉露品|白瓷方管抽出)/i.test(txt)) return false;
      if (Number(sh.include_product || 0) === 0) return true;
      return /(素唇|压唇|红唇|唇|脸|眼神|人像|模特|入场|推门|Mila|Alina|Yue)/i.test(txt);
    };
    const shotNeedsScene = (sh) => {
      const txt = `${sh.code || ""} ${sh.title || ""}`;
      if (/(100mm|鼻下微距|水盘|静物)/i.test(txt)) return false;
      return true;
    };

    // Track 1 (y = 40): 上方资产母版轨道 — model_ref, sku_ref, scene_ref
    const modelNodeId = `node_${pid}_model_${modelCode}`;
    synthNodes.push({
      id: modelNodeId,
      project_id: pid,
      node_type: "model_ref",
      ref_id: modelCode,
      label: proj?.model_name || modelRow?.title || `${modelCode} 签约数字模特`,
      pos_x: 60,
      pos_y: 40,
      config_json: JSON.stringify({
        model_code: modelCode,
        thumb_url: modelPortfolio[0]?.url || proj?.model_ref_url || "",
        r2_url: modelPortfolio[0]?.url || proj?.model_ref_url || "",
        portfolio: modelPortfolio,
        selected_urls: modelPortfolio[0]?.url ? [modelPortfolio[0].url] : [],
      }),
      updated_at: now,
    });

    const skuNodeId = `node_${pid}_sku_${skuId}`;
    if (sku || skuPortfolio.length > 0) {
      synthNodes.push({
        id: skuNodeId,
        project_id: pid,
        node_type: "sku_ref",
        ref_id: skuId,
        label: sku ? `${sku.code} · ${sku.name_zh}` : `${skuId} 产品图集`,
        pos_x: 400,
        pos_y: 40,
        config_json: JSON.stringify({
          sku_id: skuId,
          thumb_url: skuPortfolio[0]?.url || sku?.cover_r2_url || "",
          r2_url: skuPortfolio[0]?.url || sku?.cover_r2_url || "",
          hero_shade: sku?.hero_shade || "",
          portfolio: skuPortfolio,
          selected_urls: skuPortfolio[0]?.url ? [skuPortfolio[0].url] : [],
        }),
        updated_at: now,
      });
    }

    const sceneNodeId = `node_${pid}_scene_${primarySceneCode}`;
    if (scenePortfolio.length > 0) {
      synthNodes.push({
        id: sceneNodeId,
        project_id: pid,
        node_type: "scene_ref",
        ref_id: primarySceneCode,
        label: primarySceneLabel,
        pos_x: 740,
        pos_y: 40,
        config_json: JSON.stringify({
          scene_code: primarySceneCode,
          thumb_url: scenePortfolio[0]?.url || "",
          r2_url: scenePortfolio[0]?.url || "",
          portfolio: scenePortfolio,
          selected_urls: scenePortfolio[0]?.url ? [scenePortfolio[0].url] : [],
        }),
        updated_at: now,
      });
    }

    // Track 2 (y = 320): 中间分镜帧轨道 — 严格「一镜一槽位」，内含首帧 + 可选尾帧双槽位
    const masterNodeByShotId = new Map();
    const masterNodeByVarId = new Map();
    const masterNodeByR2Url = new Map();
    const shotIndexById = new Map();
    const orderedMasterNodes = [];

    shots.forEach((sh, idx) => {
      shotIndexById.set(sh.id, idx);
      const chosen = bestStartByShotId.get(sh.id) || null;
      const chosenEnd = bestEndByShotId.get(sh.id) || null;
      const takesCount = takesCountByShotId.get(sh.id) || 0;
      const nodeId = `node_${pid}_shot_${sh.id}`;
      const node = {
        id: nodeId,
        project_id: pid,
        node_type: "master_image",
        ref_id: chosen ? chosen.id : "",
        label: chosen ? `${sh.code} v${chosen.version}${chosen.status === "locked" ? " ★" : ""}` : `${sh.code} · 待生成分镜帧`,
        pos_x: 60 + idx * 340,
        pos_y: 320,
        config_json: JSON.stringify({
          shot_id: sh.id,
          shot_code: sh.code,
          shot_title: sh.title || "",
          sort_order: sh.sort_order ?? idx + 1,
          include_product: Number(sh.include_product || 0),
          takes_count: takesCount,
          version: chosen?.version ?? 0,
          thumb_url: chosen?.r2_url || "",
          r2_url: chosen?.r2_url || "",
          start_variant_id: chosen?.id || "",
          start_r2_url: chosen?.r2_url || "",
          start_version: chosen?.version ?? 0,
          start_status: chosen?.status || "draft",
          end_variant_id: chosenEnd?.id || "",
          end_r2_url: chosenEnd?.r2_url || "",
          end_version: chosenEnd?.version ?? 0,
          end_status: chosenEnd?.status || "",
          has_end_frame: Boolean(chosenEnd?.r2_url),
          engine: chosen?.engine || "fal:flux-kontext-multi",
          status: chosen?.status || "draft",
          seed: chosen?.seed ?? null,
          qc_status: chosen?.qc_status || "ok",
          manual_override: Number(chosen?.manual_override || 0),
          created_by: chosen?.created_by || "",
          locked_by: chosen?.locked_by || "",
          prompt: chosen?.prompt || sh.base_prompt || sh.title || "",
        }),
        updated_at: chosen?.created_at || now,
      };
      synthNodes.push(node);
      orderedMasterNodes.push({ node, shot: sh, variant: chosen, endVariant: chosenEnd, idx });
      masterNodeByShotId.set(sh.id, nodeId);
      if (chosen) {
        masterNodeByVarId.set(chosen.id, nodeId);
        if (chosen.r2_url) masterNodeByR2Url.set(chosen.r2_url, nodeId);
      }
      if (chosenEnd) {
        masterNodeByVarId.set(chosenEnd.id, nodeId);
        if (chosenEnd.r2_url) masterNodeByR2Url.set(chosenEnd.r2_url, nodeId);
      }
    });

    // 按需语义挂载参考图集（不强行串行所有静帧，也不把模特/SKU 错连到无关镜头）
    orderedMasterNodes.forEach(({ node, shot }, idx) => {
      if (shotNeedsModel(shot)) {
        pushEdge(modelNodeId, node.id, "model_anchor", idx + 1, {
          selected_urls: modelPortfolio[0]?.url ? [modelPortfolio[0].url] : [],
        });
      }
      if ((sku || skuPortfolio.length > 0) && Number(shot.include_product || 0) === 1) {
        pushEdge(skuNodeId, node.id, "product_ref", idx + 1, {
          selected_urls: skuPortfolio[0]?.url ? [skuPortfolio[0].url] : [],
        });
      }
      if (scenePortfolio.length > 0 && shotNeedsScene(shot)) {
        pushEdge(sceneNodeId, node.id, "scene_ref", idx + 1, {
          selected_urls: scenePortfolio[0]?.url ? [scenePortfolio[0].url] : [],
        });
      }
    });

    // Track 3 (y = 660): 下方视频与实拍混合轨道 — 按分镜列对齐横向排列 video_clip / live_footage，最右侧放置 fcp_output
    const isLiveFootageJob = (j) => j.engine === "live:camera" || j.job_type === "live_footage";
    const videoJobs = jobs.filter(
      (j) =>
        isLiveFootageJob(j) ||
        j.job_type.startsWith("runway") ||
        j.job_type.startsWith("video_") ||
        /\.(mp4|mov|webm)(\?.*)?$/i.test(String(j.output_r2_url || ""))
    );
    const audioJobs = jobs.filter(
      (j) => j.job_type === "audio_gen" || String(j.output_r2_url || "").endsWith(".mp3")
    );

    const videoNodeByJobId = new Map();
    const videoNodeByR2Url = new Map();
    const colStackCount = new Map();

    videoJobs.forEach((j, idx) => {
      const jParams = safeJsonParse(j.params_json, {});
      const shotIdx = shotIndexById.has(j.shot_id) ? shotIndexById.get(j.shot_id) : idx;
      const stackIdx = colStackCount.get(shotIdx) || 0;
      colStackCount.set(shotIdx, stackIdx + 1);
      const isLive = isLiveFootageJob(j);

      const nodeId = isLive ? `node_${pid}_live_${j.id}` : `node_${pid}_job_${j.id}`;
      synthNodes.push({
        id: nodeId,
        project_id: pid,
        node_type: isLive ? "live_footage" : "video_clip",
        ref_id: j.id,
        label: isLive ? `实拍 · ${j.shot_code || j.prompt?.slice(0, 14) || "原片"}` : `${j.shot_code || "CLIP"} · ${j.engine}`,
        pos_x: 60 + shotIdx * 340,
        pos_y: 660 + stackIdx * 280,
        config_json: JSON.stringify({
          shot_id: j.shot_id,
          shot_code: j.shot_code,
          engine: j.engine,
          job_type: j.job_type,
          status: j.status,
          output_r2_url: j.output_r2_url || "",
          take_role: j.take_role || "candidate",
          qc_status: j.qc_status || "ok",
          manual_override: Number(j.manual_override || 0),
          created_by: j.created_by || "",
          seed: j.seed ?? null,
          estimated_cost_usd: Number(j.estimated_cost_usd || 0),
          duration: Number(j.actual_duration_sec || jParams.duration || 5),
          trim_in_sec: j.trim_in_sec != null ? Number(j.trim_in_sec) : Number(jParams.trim_in_sec ?? 0),
          trim_out_sec: j.trim_out_sec != null ? Number(j.trim_out_sec) : jParams.trim_out_sec != null ? Number(jParams.trim_out_sec) : null,
          shootout_group_id: jParams.shootout_group_id || "",
          prompt: j.prompt,
        }),
        updated_at: j.updated_at || now,
      });
      videoNodeByJobId.set(j.id, nodeId);
      if (j.output_r2_url) videoNodeByR2Url.set(j.output_r2_url, nodeId);
    });

    videoJobs.forEach((j) => {
      if (isLiveFootageJob(j)) return; // 实拍原片无上游分镜输入
      const targetId = videoNodeByJobId.get(j.id);
      const jParams = safeJsonParse(j.params_json, {});
      const srcMasterId =
        (j.source_variant_id && masterNodeByVarId.get(j.source_variant_id)) ||
        (j.shot_id && masterNodeByShotId.get(j.shot_id)) ||
        "";
      if (srcMasterId) pushEdge(srcMasterId, targetId, "first_frame");

      // 若本镜已双锁首尾帧或任务本身带 end_image_url，自动连入 last_frame 激活 FLF 模式
      if (j.shot_id && hasLockedPairByShotId.get(j.shot_id) && srcMasterId) {
        pushEdge(srcMasterId, targetId, "last_frame", edgeSeq++, { source_port: "end_out" });
      } else if (jParams.end_image_url && masterNodeByR2Url.has(jParams.end_image_url)) {
        const endSrcId = masterNodeByR2Url.get(jParams.end_image_url);
        const endCfg = endSrcId === srcMasterId ? { source_port: "end_out" } : {};
        pushEdge(endSrcId, targetId, "last_frame", edgeSeq++, endCfg);
      }
      if (jParams.source_video_url && videoNodeByR2Url.has(jParams.source_video_url)) {
        pushEdge(videoNodeByR2Url.get(jParams.source_video_url), targetId, "extend_from");
      }
    });

    const audioNodeIds = [];
    audioJobs.forEach((aj, idx) => {
      const nodeId = `node_${pid}_audio_${aj.id}`;
      synthNodes.push({
        id: nodeId,
        project_id: pid,
        node_type: "audio_clip",
        ref_id: aj.id,
        label: `音频 · ${aj.engine}`,
        pos_x: 60 + idx * 340,
        pos_y: 960,
        config_json: JSON.stringify({
          engine: aj.engine,
          status: aj.status,
          output_r2_url: aj.output_r2_url || "",
          prompt: aj.prompt,
        }),
        updated_at: aj.updated_at || now,
      });
      audioNodeIds.push(nodeId);
    });

    // FCP 汇流节点放在下方轨道最右侧
    const fcpCol = Math.max(orderedMasterNodes.length, 1);
    const fcpNodeId = `node_${pid}_fcp`;
    synthNodes.push({
      id: fcpNodeId,
      project_id: pid,
      node_type: "fcp_output",
      ref_id: "fcp",
      label: `FCPXML 成片时间轴 · ${pid}`,
      pos_x: 60 + fcpCol * 340,
      pos_y: 660,
      config_json: JSON.stringify({ project_id: pid, fps: 24 }),
      updated_at: now,
    });

    shots.forEach((s, idx) => {
      const sVideos = videoJobs.filter((j) => j.shot_id === s.id && j.status === "SUCCEEDED" && j.qc_status !== "black_frame");
      const chosen =
        sVideos.find((j) => j.take_role === "primary" || (s.locked_video_job_id && j.id === s.locked_video_job_id)) ||
        sVideos[sVideos.length - 1];
      if (chosen && videoNodeByJobId.has(chosen.id)) {
        pushEdge(videoNodeByJobId.get(chosen.id), fcpNodeId, "sequence_next", idx + 1);
      }
    });
    audioNodeIds.forEach((aNodeId, idx) => {
      pushEdge(aNodeId, fcpNodeId, "audio_track", idx + 1);
    });

    // 首次合成或旧版画布去噪升级时原子落库，确保多端刷新与乐观锁一致
    let effectiveRevision = graphRevision;
    if (proj && synthNodes.length > 0) {
      const initStmts = [
        ...(needsAutoUpgrade || forceReset
          ? [
              env.DB.prepare("DELETE FROM canvas_edges WHERE project_id=?").bind(pid),
              env.DB.prepare("DELETE FROM canvas_nodes WHERE project_id=?").bind(pid),
            ]
          : []),
        ...synthNodes.map((n) =>
          env.DB.prepare(
            `INSERT OR REPLACE INTO canvas_nodes (id, project_id, node_type, ref_id, label, pos_x, pos_y, config_json, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(n.id, pid, n.node_type, n.ref_id, n.label, n.pos_x, n.pos_y, n.config_json, n.updated_at)
        ),
        ...synthEdges.map((e) =>
          env.DB.prepare(
            `INSERT OR REPLACE INTO canvas_edges (id, project_id, source_node_id, target_node_id, edge_type, sort_order, config_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(e.id, pid, e.source_node_id, e.target_node_id, e.edge_type, e.sort_order, e.config_json || "{}", e.created_at)
        ),
      ];
      if (needsAutoUpgrade || forceReset) {
        effectiveRevision = graphRevision + 1;
        initStmts.push(
          env.DB.prepare("UPDATE projects SET graph_revision = COALESCE(graph_revision, 1) + 1, updated_at=? WHERE id=?").bind(now, pid)
        );
      }
      await runD1Batch(env, initStmts).catch(() => {});
    }

    return jResp({
      ok: true,
      nodes: synthNodes,
      edges: synthEdges,
      portfolios,
      graph_revision: effectiveRevision,
      auto_generated: true,
      upgraded_from_legacy: needsAutoUpgrade,
    });
  }

  if (graphMatch && request.method === "POST") {
    const pid = decodeURIComponent(graphMatch[1]);
    const body = await request.json();
    const actor = resolveActor(request, user, body);
    const isAi = isAiActorRequest(request, user, body);
    const pauseBlock = await checkAiPausedGuard(env, pid, isAi, corsHeaders);
    if (pauseBlock) return pauseBlock;

    // P0-3 乐观锁版本检查：防止多端/Live/AI 覆盖导致画布拓扑静默丢失
    const projRow = await env.DB.prepare("SELECT id, graph_revision FROM projects WHERE id=?").bind(pid).first().catch(() => null);
    const currentRevision = Number(projRow?.graph_revision || 1);
    if (body.base_revision !== undefined && body.base_revision !== null && Number(body.base_revision) !== currentRevision) {
      const [latestNodes, latestEdges] = await Promise.all([
        env.DB.prepare("SELECT * FROM canvas_nodes WHERE project_id=? ORDER BY pos_x ASC, pos_y ASC")
          .bind(pid)
          .all()
          .then((r) => r.results || [])
          .catch(() => []),
        env.DB.prepare("SELECT * FROM canvas_edges WHERE project_id=? ORDER BY sort_order ASC, created_at ASC")
          .bind(pid)
          .all()
          .then((r) => r.results || [])
          .catch(() => []),
      ]);
      return jResp(
        {
          ok: false,
          code: "GRAPH_CONFLICT",
          error: `画布拓扑版本冲突（提交基于 v${body.base_revision}，当前最新为 v${currentRevision}），已返回最新画布，请刷新合并后再保存`,
          graph_revision: currentRevision,
          latest_nodes: latestNodes,
          latest_edges: latestEdges,
        },
        409
      );
    }

    const nodes = Array.isArray(body.nodes) ? body.nodes : [];
    const edges = Array.isArray(body.edges) ? body.edges : [];
    const now = new Date().toISOString();

    const prevEdges =
      (
        await env.DB.prepare("SELECT * FROM canvas_edges WHERE project_id=?")
          .bind(pid)
          .all()
          .catch(() => ({ results: [] }))
      ).results || [];
    const prevEdgeKeys = new Set(prevEdges.map((e) => `${e.source_node_id}|${e.target_node_id}|${e.edge_type}`));

    // P0-3 单事务原子批次写入：DELETE + 全部 INSERT + projects.graph_revision 递增在一次 DB.batch() 内完成
    const batchStmts = [
      env.DB.prepare("DELETE FROM canvas_edges WHERE project_id=?").bind(pid),
      env.DB.prepare("DELETE FROM canvas_nodes WHERE project_id=?").bind(pid),
    ];

    const nodeLabelMap = new Map();
    const seenNodeIds = new Set();
    for (const n of nodes) {
      if (!n?.id || !n?.node_type) continue;
      const nid = String(n.id);
      if (seenNodeIds.has(nid)) continue;
      seenNodeIds.add(nid);
      nodeLabelMap.set(nid, String(n.label || nid));
      const cfgObj = typeof n.config_json === "string" ? safeJsonParse(n.config_json, {}) : (n.config_json || n.config || {});
      // 不把体积大的只读 portfolio 重复膨胀写入 D1（保留 selected_urls 等核心配置，读取时自动实时挂载最新图集）
      const persistedCfg = { ...cfgObj };
      if (Array.isArray(persistedCfg.portfolio) && persistedCfg.portfolio.length > 30) {
        persistedCfg.portfolio = persistedCfg.portfolio.slice(0, 30);
      }
      const cfgStr = JSON.stringify(persistedCfg);
      batchStmts.push(
        env.DB.prepare(
          `INSERT INTO canvas_nodes (id, project_id, node_type, ref_id, label, pos_x, pos_y, config_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          nid,
          pid,
          String(n.node_type),
          String(n.ref_id || ""),
          String(n.label || nid),
          Number(n.pos_x ?? 0),
          Number(n.pos_y ?? 0),
          cfgStr,
          now
        )
      );
    }

    const addedEdges = [];
    const seenEdgeIds = new Set();
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      if (!e?.source_node_id || !e?.target_node_id || !e?.edge_type) continue;
      let edgeId = String(e.id || `edge_${pid}_${crypto.randomUUID().slice(0, 10)}`);
      if (seenEdgeIds.has(edgeId)) edgeId = `edge_${pid}_${crypto.randomUUID().slice(0, 10)}`;
      seenEdgeIds.add(edgeId);
      const edgeCfgStr =
        typeof e.config_json === "string" ? e.config_json : JSON.stringify(e.config_json || e.config || {});
      batchStmts.push(
        env.DB.prepare(
          `INSERT INTO canvas_edges (id, project_id, source_node_id, target_node_id, edge_type, sort_order, config_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          edgeId,
          pid,
          String(e.source_node_id),
          String(e.target_node_id),
          String(e.edge_type),
          Number(e.sort_order ?? i + 1),
          edgeCfgStr,
          e.created_at || now
        )
      );
      const key = `${e.source_node_id}|${e.target_node_id}|${e.edge_type}`;
      if (!prevEdgeKeys.has(key)) {
        addedEdges.push({
          id: edgeId,
          source_node_id: String(e.source_node_id),
          target_node_id: String(e.target_node_id),
          edge_type: String(e.edge_type),
        });
      }
    }

    const nextRevision = currentRevision + 1;
    batchStmts.push(
      env.DB.prepare("UPDATE projects SET graph_revision = COALESCE(graph_revision, 1) + 1, updated_at=? WHERE id=?").bind(now, pid)
    );

    await runD1Batch(env, batchStmts);

    const edgeTypeLabel = {
      model_anchor: "人物锚定",
      product_ref: "SKU产品参考",
      scene_ref: "场景参考",
      shot_continuity: "分镜连贯",
      anchor_derive: "母板锚定",
      first_frame: "首帧",
      last_frame: "尾帧",
      extend_from: "尾帧续写",
      audio_track: "音轨挂载",
      sequence_next: "FCP主轨入列",
    };

    if (addedEdges.length > 0) {
      const primary = addedEdges[0];
      const descParts = addedEdges.slice(0, 3).map((ae) => {
        const sLbl = nodeLabelMap.get(ae.source_node_id) || ae.source_node_id;
        const tLbl = nodeLabelMap.get(ae.target_node_id) || ae.target_node_id;
        return `${sLbl}(${edgeTypeLabel[ae.edge_type] || ae.edge_type}) → ${tLbl}`;
      });
      await logActivity(env, {
        projectId: pid,
        actor,
        actionType: "edge_connect",
        targetType: "node",
        targetId: primary.target_node_id,
        summary: `${isAi ? "[AI 导演]" : `[${actor}]`} 连接画布语义线：${descParts.join("；")}${addedEdges.length > 3 ? ` 等 ${addedEdges.length} 条` : ""}`,
        detail: {
          edge_id: primary.id,
          source_node_id: primary.source_node_id,
          target_node_id: primary.target_node_id,
          node_id: primary.target_node_id,
          edge_type: primary.edge_type,
          added_edges: addedEdges,
          graph_revision: nextRevision,
          manual_override: isAi ? 0 : 1,
        },
        createdAt: now,
      });
    } else if (body.log_save !== false && (isAi || body.explicit_save)) {
      await logActivity(env, {
        projectId: pid,
        actor,
        actionType: isAi ? "edge_connect" : "human_override",
        targetType: "project",
        targetId: pid,
        summary: `${isAi ? "[AI 导演]" : `[${actor}]`} 更新节点画布拓扑（${seenNodeIds.size} 节点 / ${seenEdgeIds.size} 连线 · v${nextRevision}）`,
        detail: { saved_nodes: seenNodeIds.size, saved_edges: seenEdgeIds.size, graph_revision: nextRevision, manual_override: isAi ? 0 : 1 },
        createdAt: now,
      });
    }

    return jResp({
      ok: true,
      saved_nodes: seenNodeIds.size,
      saved_edges: seenEdgeIds.size,
      added_edges: addedEdges.length,
      graph_revision: nextRevision,
    });
  }

  // 14D. 视频 Take 角色切换（primary 主选 | audition 试演备选 | candidate 普通候选 + 人工介入 403 保护 + 黑帧拦截）
  if (route === "/jobs/take-role" && request.method === "POST") {
    const reqBody = await request.json();
    const { job_id, take_role, force_override = false, override_reason = "" } = reqBody;
    if (!job_id || !["primary", "audition", "candidate"].includes(take_role)) {
      return jResp({ ok: false, error: "参数错误：take_role 必须为 primary / audition / candidate" }, 400);
    }

    const job = await env.DB.prepare("SELECT * FROM jobs WHERE id=?").bind(job_id).first();
    if (!job) return jResp({ ok: false, error: "未找到对应任务" }, 404);

    const actor = resolveActor(request, user, reqBody);
    const isAi = isAiActorRequest(request, user, reqBody);
    const pauseBlock = await checkAiPausedGuard(env, job.project_id, isAi, corsHeaders);
    if (pauseBlock) return pauseBlock;

    const now = new Date().toISOString();

    // P0-2 人工介入保护：严禁 AI 修改主理人已人工锁定的 Take 本身（防止 AI 把 primary 降级为 candidate 并清空 locked_video_job_id）
    if (isAi) {
      if (Number(job.manual_override || 0) === 1) {
        return jResp(
          {
            ok: false,
            code: "HUMAN_OVERRIDE_LOCKED",
            error: `该视频 Take (${job.shot_code || job.id}) 已由主理人人工锁定，禁止 AI 降级或篡改角色`,
          },
          403
        );
      }
      if (take_role === "primary" && job.shot_id) {
        const humanLockedPrimary = await env.DB.prepare(
          "SELECT id, engine FROM jobs WHERE shot_id=? AND take_role='primary' AND manual_override=1 AND id!=? LIMIT 1"
        )
          .bind(job.shot_id, job_id)
          .first()
          .catch(() => null);
        if (humanLockedPrimary) {
          await env.DB.prepare("UPDATE jobs SET take_role='candidate', updated_at=? WHERE id=?").bind(now, job_id).run();
          await logActivity(env, {
            projectId: job.project_id,
            actor,
            actionType: "human_override",
            targetType: "job",
            targetId: job_id,
            summary: `[保护拦截] ${job.shot_code || "镜头"} 主 Take 已由主理人锁定，AI Take (${job.engine}) 仅作为 candidate 候选追加`,
            detail: {
              job_id,
              protected_job_id: humanLockedPrimary.id,
              node_id: `node_${job.project_id}_job_${job_id}`,
              model: job.engine,
              prompt: job.prompt || "",
              seed: job.seed ?? null,
              protected_by_human: true,
            },
            createdAt: now,
          });
          return jResp(
            {
              ok: false,
              code: "HUMAN_OVERRIDE_LOCKED",
              job_id,
              take_role: "candidate",
              protected_by_human: true,
              error: "该镜头主 Take 已由主理人锁定（manual_override=1），AI 禁止覆盖，仅保留为 candidate 候选",
            },
            403
          );
        }
      }
    }

    // P1-2 黑帧废片禁止直接选为主 Take
    if (take_role === "primary" && job.qc_status === "black_frame" && !force_override) {
      return jResp(
        {
          ok: false,
          code: "BLACK_FRAME_BLOCKED",
          error: "该视频 Take 触发黑帧/纯黑低熵质检告警，禁止设为 FCP 主 Take。请安全改写重绘或显式确认强制覆盖。",
          qc_status: job.qc_status,
        },
        400
      );
    }

    const nextManualOverride = !isAi ? 1 : Number(job.manual_override || 0);

    if (take_role === "primary") {
      if (job.shot_id) {
        const demoted =
          (
            await env.DB.prepare("SELECT id FROM jobs WHERE shot_id=? AND take_role='primary' AND id!=?")
              .bind(job.shot_id, job_id)
              .all()
              .catch(() => ({ results: [] }))
          ).results || [];

        await env.DB.prepare("UPDATE jobs SET take_role='audition', updated_at=? WHERE shot_id=? AND take_role='primary' AND id!=?")
          .bind(now, job.shot_id, job_id)
          .run();
        await env.DB.prepare("UPDATE shots SET locked_video_job_id=? WHERE id=?")
          .bind(job_id, job.shot_id)
          .run();

        for (const d of demoted) {
          const dNode = await env.DB.prepare("SELECT * FROM canvas_nodes WHERE project_id=? AND ref_id=? LIMIT 1")
            .bind(job.project_id, d.id)
            .first()
            .catch(() => null);
          if (dNode) {
            const cfg = { ...safeJsonParse(dNode.config_json, {}), take_role: "audition" };
            await env.DB.prepare("UPDATE canvas_nodes SET config_json=?, updated_at=? WHERE project_id=? AND id=?")
              .bind(JSON.stringify(cfg), now, job.project_id, dNode.id)
              .run()
              .catch(() => {});
          }
        }
      }
      await env.DB.prepare("UPDATE jobs SET take_role='primary', manual_override=?, updated_at=? WHERE id=?")
        .bind(nextManualOverride, now, job_id)
        .run();
    } else {
      await env.DB.prepare("UPDATE jobs SET take_role=?, manual_override=?, updated_at=? WHERE id=?")
        .bind(take_role, nextManualOverride, now, job_id)
        .run();
      if (job.shot_id) {
        await env.DB.prepare("UPDATE shots SET locked_video_job_id='' WHERE id=? AND locked_video_job_id=?")
          .bind(job.shot_id, job_id)
          .run();
      }
    }

    const matchingNode = await env.DB.prepare("SELECT * FROM canvas_nodes WHERE project_id=? AND ref_id=? LIMIT 1")
      .bind(job.project_id, job_id)
      .first()
      .catch(() => null);
    if (matchingNode) {
      const cfg = { ...safeJsonParse(matchingNode.config_json, {}), take_role, manual_override: nextManualOverride };
      await env.DB.prepare("UPDATE canvas_nodes SET config_json=?, updated_at=? WHERE project_id=? AND id=?")
        .bind(JSON.stringify(cfg), now, job.project_id, matchingNode.id)
        .run()
        .catch(() => {});
    }

    const roleZh = take_role === "primary" ? "★ 主 Take（FCP 主轨）" : take_role === "audition" ? "◎ 试演集（Audition）" : "候选 Take";
    await logActivity(env, {
      projectId: job.project_id,
      actor,
      actionType: !isAi ? "human_override" : "take_selected",
      targetType: "job",
      targetId: job_id,
      summary: `${isAi ? "[AI 导演]" : `[${actor}]`} 将 ${job.shot_code || "镜头"} 视频 Take (${job.engine}) 设为 ${roleZh}${!isAi && take_role === "primary" ? "（人工锁定保护）" : ""}${force_override ? "（强制覆盖黑帧）" : ""}`,
      detail: {
        job_id,
        node_id: matchingNode?.id || `node_${job.project_id}_job_${job_id}`,
        shot_id: job.shot_id,
        shot_code: job.shot_code,
        model: job.engine,
        prompt: job.prompt || "",
        seed: job.seed ?? null,
        take_role,
        estimated_cost_usd: Number(job.estimated_cost_usd || 0),
        manual_override: nextManualOverride,
        force_override: Boolean(force_override),
        override_reason: String(override_reason || "").trim(),
      },
      createdAt: now,
    });

    return jResp({ ok: true, job_id, take_role, manual_override: nextManualOverride });
  }

  // 14D-2. 无损入点/出点裁切保存（Smart Trim -> 直通粗剪连播与 FCPXML）
  if (route === "/jobs/trim" && request.method === "POST") {
    const reqBody = await request.json();
    const { job_id } = reqBody;
    if (!job_id) return jResp({ ok: false, error: "缺少 job_id" }, 400);

    const job = await env.DB.prepare("SELECT * FROM jobs WHERE id=?").bind(job_id).first();
    if (!job) return jResp({ ok: false, error: "未找到对应视频任务" }, 404);

    const actor = resolveActor(request, user, reqBody);
    const isAi = isAiActorRequest(request, user, reqBody);
    const pauseBlock = await checkAiPausedGuard(env, job.project_id, isAi, corsHeaders);
    if (pauseBlock) return pauseBlock;
    if (isAi && Number(job.manual_override || 0) === 1) {
      return jResp({ ok: false, code: "HUMAN_OVERRIDE_LOCKED", error: "该视频已由主理人人工锁定，禁止 AI 覆盖裁切区间" }, 403);
    }

    const trimInRaw = reqBody.trim_in_sec ?? 0;
    const trimInSec = Math.max(0, Number(trimInRaw));
    if (!Number.isFinite(trimInSec)) {
      return jResp({ ok: false, error: "trim_in_sec 必须为合法数字" }, 400);
    }

    let trimOutSec = null;
    if (reqBody.trim_out_sec !== undefined && reqBody.trim_out_sec !== null && reqBody.trim_out_sec !== "") {
      const parsedOut = Number(reqBody.trim_out_sec);
      if (!Number.isFinite(parsedOut) || parsedOut <= trimInSec) {
        return jResp({ ok: false, error: "出点 trim_out_sec 必须大于入点 trim_in_sec" }, 400);
      }
      trimOutSec = +parsedOut.toFixed(2);
    }
    const roundedIn = +trimInSec.toFixed(2);
    const now = new Date().toISOString();
    const nextManualOverride = isAi ? Number(job.manual_override || 0) : 1;
    const paramsObj = {
      ...safeJsonParse(job.params_json, {}),
      trim_in_sec: roundedIn,
      trim_out_sec: trimOutSec,
    };

    await env.DB.prepare(
      "UPDATE jobs SET trim_in_sec=?, trim_out_sec=?, params_json=?, manual_override=?, updated_at=? WHERE id=?"
    )
      .bind(roundedIn, trimOutSec, JSON.stringify(paramsObj), nextManualOverride, now, job_id)
      .run();

    // 同步更新画布中对应节点的 config_json
    const matchingNode = await env.DB.prepare("SELECT * FROM canvas_nodes WHERE project_id=? AND ref_id=? LIMIT 1")
      .bind(job.project_id, job_id)
      .first()
      .catch(() => null);
    if (matchingNode) {
      const cfg = {
        ...safeJsonParse(matchingNode.config_json, {}),
        trim_in_sec: roundedIn,
        trim_out_sec: trimOutSec,
        manual_override: nextManualOverride,
      };
      await env.DB.prepare("UPDATE canvas_nodes SET config_json=?, updated_at=? WHERE project_id=? AND id=?")
        .bind(JSON.stringify(cfg), now, job.project_id, matchingNode.id)
        .run()
        .catch(() => {});
    }

    await logActivity(env, {
      projectId: job.project_id,
      actor,
      actionType: !isAi ? "human_override" : "take_selected",
      targetType: "job",
      targetId: job_id,
      summary: `[${actor}] 设置 ${job.shot_code || "视频"} 智能裁切区间：[${roundedIn}s → ${trimOutSec != null ? `${trimOutSec}s` : "片尾"}]`,
      detail: {
        job_id,
        node_id: matchingNode?.id || `node_${job.project_id}_job_${job_id}`,
        trim_in_sec: roundedIn,
        trim_out_sec: trimOutSec,
      },
      createdAt: now,
    });

    const updated = await env.DB.prepare("SELECT * FROM jobs WHERE id=?").bind(job_id).first().catch(() => null);
    return jResp({ ok: true, job_id, trim_in_sec: roundedIn, trim_out_sec: trimOutSec, job: updated });
  }

  // 14D-2B. 音轨 L-Cut / J-Cut 偏移保存（POST /api/jobs/audio-offset -> 钳制 [-2.0, 30.0] 秒直通 FCPXML lane="-1"）
  if (route === "/jobs/audio-offset" && request.method === "POST") {
    const reqBody = await request.json();
    const { job_id, audio_offset_sec } = reqBody;
    if (!job_id) return jResp({ ok: false, error: "缺少 job_id" }, 400);

    const rawOffset = Number(audio_offset_sec ?? 0);
    if (!Number.isFinite(rawOffset)) {
      return jResp({ ok: false, error: "audio_offset_sec 必须为合法数字" }, 400);
    }

    const job = await env.DB.prepare("SELECT * FROM jobs WHERE id=?").bind(job_id).first();
    if (!job) return jResp({ ok: false, error: "未找到对应音频任务" }, 404);

    const actor = resolveActor(request, user, reqBody);
    const isAi = isAiActorRequest(request, user, reqBody);
    const pauseBlock = await checkAiPausedGuard(env, job.project_id, isAi, corsHeaders);
    if (pauseBlock) return pauseBlock;
    if (isAi && Number(job.manual_override || 0) === 1) {
      return jResp({ ok: false, code: "HUMAN_OVERRIDE_LOCKED", error: "该任务已由主理人人工锁定，禁止 AI 覆盖音轨偏移" }, 403);
    }

    const clampedOffset = Number(Math.min(30.0, Math.max(-2.0, rawOffset)).toFixed(2));
    const now = new Date().toISOString();
    const paramsObj = {
      ...safeJsonParse(job.params_json, {}),
      audio_offset_sec: clampedOffset,
    };

    await env.DB.prepare("UPDATE jobs SET audio_offset_sec=?, params_json=?, updated_at=? WHERE id=?")
      .bind(clampedOffset, JSON.stringify(paramsObj), now, job_id)
      .run();

    await logActivity(env, {
      projectId: job.project_id,
      actor,
      actionType: !isAi ? "human_override" : "take_selected",
      targetType: "job",
      targetId: job_id,
      summary: `[${actor}] 调整 ${job.shot_code || "音轨"} L-Cut/J-Cut 偏移：${clampedOffset >= 0 ? "+" : ""}${clampedOffset}s`,
      detail: {
        job_id,
        audio_offset_sec: clampedOffset,
      },
      createdAt: now,
    });

    const updated = await env.DB.prepare("SELECT * FROM jobs WHERE id=?").bind(job_id).first().catch(() => null);
    return jResp({ ok: true, job_id, audio_offset_sec: clampedOffset, job: updated });
  }

  // 14D-2C. 试拍档一键升级至旗舰成片档（POST /api/jobs/upgrade-hero -> 继承全部运镜/种子/元素/首尾帧参数）
  if (route === "/jobs/upgrade-hero" && request.method === "POST") {
    const reqBody = await request.json();
    const { job_id, target_model = "", duration = null } = reqBody;
    if (!job_id) return jResp({ ok: false, error: "缺少 job_id" }, 400);

    const sourceJob = await env.DB.prepare("SELECT * FROM jobs WHERE id=?").bind(job_id).first();
    if (!sourceJob) return jResp({ ok: false, error: "未找到源视频任务" }, 404);
    if (sourceJob.status !== "SUCCEEDED") {
      return jResp({ ok: false, error: `源任务当前状态为 ${sourceJob.status}，仅已完成的试拍任务支持升级旗舰档` }, 400);
    }

    const actor = resolveActor(request, user, reqBody);
    const isAi = isAiActorRequest(request, user, reqBody);
    const createdByActor = isAi ? "ai" : "human";
    const pauseBlock = await checkAiPausedGuard(env, sourceJob.project_id, isAi, corsHeaders);
    if (pauseBlock) return pauseBlock;

    const srcProvider = findProvider(sourceJob.engine);
    let resolvedModel = String(target_model || "").trim();
    if (!resolvedModel) {
      if (sourceJob.engine === "runway:gen4_turbo" || srcProvider?.id === "runway:gen4_turbo") {
        resolvedModel = "runway:gen4.5";
      } else if (sourceJob.engine === "fal:seedance-2.5-fast" || srcProvider?.id === "fal:seedance-2.5-fast") {
        resolvedModel = "fal:seedance-2.5";
      } else {
        resolvedModel = "fal:kling-o3-pro";
      }
    }

    const provider = findProvider(resolvedModel);
    if (!provider) return jResp({ ok: false, error: `未知的目标旗舰引擎: ${resolvedModel}` }, 400);
    if (!hasEnvKey(env, provider.secretKey)) {
      return jResp({ ok: false, error: `服务端尚未配置 ${provider.secretKey} 密钥，无法调用「${provider.name}」` }, 500);
    }

    const sourceParams = safeJsonParse(sourceJob.params_json, {});
    const proj = await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(sourceJob.project_id).first().catch(() => null);
    const skuId = sourceParams.sku_id || proj?.sku_id || "WS-LIP-001";
    const rawModelCode = reqBody.model_code || sourceParams.model_code || proj?.model_id || "EU-03";
    const modelCheck = checkModelCode(rawModelCode);
    if (!modelCheck.ok) return jResp({ ok: false, error: modelCheck.error }, 400);
    const modelCode = modelCheck.code;

    let firstImageUrl = String(sourceParams.first_image_url || sourceParams.ref_urls?.[0] || "").trim();
    if (!firstImageUrl && sourceJob.source_variant_id) {
      const srcVar = await env.DB.prepare("SELECT r2_url FROM variants WHERE id=?")
        .bind(sourceJob.source_variant_id)
        .first()
        .catch(() => null);
      if (srcVar?.r2_url) firstImageUrl = srcVar.r2_url;
    }

    const inheritedRefs = [
      ...new Set([firstImageUrl, ...(Array.isArray(sourceParams.ref_urls) ? sourceParams.ref_urls : [])].filter(Boolean)),
    ];
    const cappedRefs = provider.maxRefImages > 0 ? inheritedRefs.slice(0, provider.maxRefImages) : [];
    const inheritedEndImage = provider.supportsEndFrame ? String(sourceParams.end_image_url || "").trim() : "";
    const inheritedSourceVideo = String(sourceParams.source_video_url || "").trim();
    const inheritedPerfVideo = String(sourceParams.performance_video_url || "").trim();
    const inheritedElements = Array.isArray(sourceParams.elements) ? sourceParams.elements.filter(Boolean) : [];
    const inheritedFrameImages = Array.isArray(sourceParams.frame_images) ? sourceParams.frame_images.filter(Boolean) : [];
    const inheritedMultiPrompt = Array.isArray(sourceParams.multi_prompt) ? sourceParams.multi_prompt.filter(Boolean) : [];
    const inheritedNegPrompt = String(sourceParams.negative_prompt || "").trim();
    const inheritedCfgScale =
      sourceParams.cfg_scale !== undefined && sourceParams.cfg_scale !== null && sourceParams.cfg_scale !== ""
        ? Number(sourceParams.cfg_scale)
        : null;
    const { obj: inheritedCameraObj, json: inheritedCameraJson } = normalizeCameraControl(
      sourceJob.camera_control_json || sourceParams.camera_control || null
    );
    const inheritedSeed = parseOptionalSeed(sourceJob.seed ?? sourceParams.seed);

    const eliminatedUrlHit = checkEliminatedUrls(
      [
        ...inheritedRefs,
        inheritedEndImage,
        inheritedSourceVideo,
        inheritedPerfVideo,
        ...extractUrlsFromV4Refs(inheritedElements, inheritedFrameImages),
      ].filter(Boolean)
    );
    if (eliminatedUrlHit) {
      return jResp({ ok: false, error: `旗舰升级输入参考包含已淘汰模特 ${eliminatedUrlHit}，望舒严禁使用` }, 400);
    }

    const multiPromptCombined = inheritedMultiPrompt
      .map((mp) => (typeof mp === "string" ? mp : String(mp?.prompt || "")))
      .filter(Boolean)
      .join(" ");
    const ciIssues = evaluateBrandCi("旗舰升级视频提示词", `${sourceJob.prompt || ""} ${multiPromptCombined}`.trim(), false);
    if (ciIssues.length > 0) {
      return jResp({ ok: false, error: `提示词触发望舒品牌红线拦截：${ciIssues.join("；")}` }, 422);
    }

    const effectivePrompt = enforceEu03VideoPrompt(sourceJob.prompt || "", modelCode);

    const rawDuration = Number(duration ?? sourceParams.duration ?? 5) || 5;
    let resolvedDuration = rawDuration;
    if (Array.isArray(provider.supportedDurations) && provider.supportedDurations.length > 0) {
      const legalDurs = provider.supportedDurations.map(Number).filter(Number.isFinite);
      if (legalDurs.length > 0) {
        resolvedDuration = legalDurs.reduce((best, cand) =>
          Math.abs(cand - rawDuration) < Math.abs(best - rawDuration) ? cand : best
        );
      }
    }

    const resolvedRatio = sourceParams.ratio || sourceParams.aspect_ratio || proj?.aspect_ratio || "9:16";
    const resolvedGenerateAudio =
      provider.id === "fal:seedance-2.5"
        ? true
        : Boolean(sourceParams.generate_audio);
    const resolvedResolution =
      !sourceParams.resolution || sourceParams.resolution === "480p" ? "1080p" : sourceParams.resolution;

    const newJobId = `job_${crypto.randomUUID().slice(0, 10)}`;
    const webhookUrl = await makeWebhookUrl(url, env, newJobId);
    const estCost = Number(
      estimateJobCostUsd(provider.id, { duration: resolvedDuration, count: 1, generateAudio: resolvedGenerateAudio }) || 0
    );

    const sub = await provider.submit(env, {
      prompt: effectivePrompt,
      negativePrompt: inheritedNegPrompt,
      cfgScale: inheritedCfgScale,
      cameraControl: inheritedCameraObj,
      imageUrl: firstImageUrl,
      imageUrls: cappedRefs,
      endImageUrl: inheritedEndImage,
      sourceVideoUrl: inheritedSourceVideo,
      performanceVideoUrl: inheritedPerfVideo,
      elements: inheritedElements,
      multiPrompt: inheritedMultiPrompt,
      frameImages: inheritedFrameImages,
      resolution: resolvedResolution,
      duration: resolvedDuration,
      aspectRatio: resolvedRatio,
      generateAudio: resolvedGenerateAudio,
      seed: inheritedSeed,
      webhookUrl,
      skuId,
      projectId: sourceJob.project_id,
    });

    const jobType = resolveJobType(provider, inheritedEndImage ? "video_flf" : "video_i2v");
    const now = new Date().toISOString();
    const newParams = {
      ...sourceParams,
      sku_id: skuId,
      model_code: modelCode,
      duration: resolvedDuration,
      ratio: resolvedRatio,
      aspect_ratio: resolvedRatio,
      first_image_url: firstImageUrl,
      ref_urls: cappedRefs,
      end_image_url: inheritedEndImage,
      negative_prompt: inheritedNegPrompt,
      cfg_scale: inheritedCfgScale,
      camera_control: inheritedCameraObj,
      elements: inheritedElements,
      frame_images: inheritedFrameImages,
      multi_prompt: inheritedMultiPrompt,
      resolution: resolvedResolution,
      generate_audio: resolvedGenerateAudio,
      seed: inheritedSeed,
      hero_parent_job_id: sourceJob.id,
      upgraded_from_engine: sourceJob.engine,
    };

    await env.DB.prepare(
      `INSERT INTO jobs (
         id, project_id, shot_id, shot_code, source_variant_id, job_type, engine,
         external_id, status_url, response_url, prompt, params_json, status,
         seed, estimated_cost_usd, qc_status, take_role, manual_override, created_by_actor, created_by,
         hero_parent_job_id, camera_control_json, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'QUEUED', ?, ?, 'ok', 'candidate', 0, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        newJobId,
        sourceJob.project_id,
        sourceJob.shot_id || "",
        sourceJob.shot_code || "CLIP",
        sourceJob.source_variant_id || "",
        jobType,
        provider.id,
        sub.externalId || "",
        sub.statusUrl || "",
        sub.responseUrl || "",
        effectivePrompt,
        JSON.stringify(newParams),
        inheritedSeed,
        estCost,
        createdByActor,
        actor,
        sourceJob.id,
        inheritedCameraJson,
        now,
        now
      )
      .run();

    await logActivity(env, {
      projectId: sourceJob.project_id,
      actor,
      actionType: "video_submit",
      targetType: "job",
      targetId: newJobId,
      summary: `[${actor}] 将 ${sourceJob.shot_code || "镜头"} 试拍 (${sourceJob.engine}) 一键升级至旗舰引擎 ${provider.name}（${resolvedDuration}s）`,
      detail: {
        job_id: newJobId,
        hero_parent_job_id: sourceJob.id,
        upgraded_from_engine: sourceJob.engine,
        model: provider.id,
        duration: resolvedDuration,
        seed: inheritedSeed,
        estimated_cost_usd: estCost,
        node_id: `node_${sourceJob.project_id}_job_${newJobId}`,
      },
      createdAt: now,
    });

    return jResp({
      ok: true,
      job_id: newJobId,
      model: provider.id,
      duration: resolvedDuration,
      estimated_cost_usd: estCost,
      hero_parent_job_id: sourceJob.id,
    });
  }

  // 14D-2D. 批量提交 SeedVR2 2K/4K 视频超分任务（POST /api/jobs/upscale -> 完成后自动回写源任务 upscaled_r2_url）
  if (route === "/jobs/upscale" && request.method === "POST") {
    const reqBody = await request.json();
    const rawIds = Array.isArray(reqBody.job_ids)
      ? reqBody.job_ids
      : reqBody.job_id
        ? [reqBody.job_id]
        : [];
    const jobIds = [...new Set(rawIds.map((id) => String(id || "").trim()).filter(Boolean))];
    if (jobIds.length === 0) {
      return jResp({ ok: false, error: "请提供至少一个待超分的视频 job_ids" }, 400);
    }

    const upscaler = findProvider("fal:seedvr2-upscaler");
    if (!upscaler || !hasEnvKey(env, upscaler.secretKey)) {
      return jResp(
        {
          ok: false,
          error: "服务端尚未配置 FAL_KEY 密钥，无法调用 SeedVR2 视频超分引擎",
        },
        500
      );
    }

    const targetResolution = ["1080p", "1440p", "2160p"].includes(String(reqBody.target_resolution || ""))
      ? String(reqBody.target_resolution)
      : "2160p";
    const actor = resolveActor(request, user, reqBody);
    const isAi = isAiActorRequest(request, user, reqBody);
    const createdByActor = isAi ? "ai" : "human";
    const now = new Date().toISOString();

    const submitted = [];
    const skipped = [];

    for (const srcId of jobIds) {
      const srcJob = await env.DB.prepare("SELECT * FROM jobs WHERE id=?").bind(srcId).first();
      const resolvedSrcJobId = String(srcJob?.id || "").trim();
      if (!srcJob || !resolvedSrcJobId || !srcJob.output_r2_url) {
        skipped.push({ job_id: srcId, reason: "未找到任务或尚无有效视频 output_r2_url" });
        continue;
      }

      const pauseBlock = await checkAiPausedGuard(env, srcJob.project_id, isAi, corsHeaders);
      if (pauseBlock) {
        skipped.push({ job_id: srcId, reason: "ai_paused" });
        continue;
      }

      const srcParams = safeJsonParse(srcJob.params_json, {});
      const upscaleJobId = `job_${crypto.randomUUID().slice(0, 10)}`;
      const webhookUrl = await makeWebhookUrl(url, env, upscaleJobId);
      const estCost = Number(estimateJobCostUsd(upscaler.id, { count: 1 }) || 0.4);
      const srcSeed = parseOptionalSeed(srcJob.seed);

      const sub = await upscaler.submit(env, {
        sourceVideoUrl: srcJob.output_r2_url,
        targetResolution,
        seed: srcSeed,
        webhookUrl,
      });

      const upscaleParams = {
        sku_id: srcParams.sku_id || "WS-LIP-001",
        source_upscale_job_id: resolvedSrcJobId,
        source_video_url: srcJob.output_r2_url,
        target_resolution: targetResolution,
        seed: srcSeed,
      };

      await env.DB.prepare(
        `INSERT INTO jobs (
           id, project_id, shot_id, shot_code, source_variant_id, job_type, engine,
           external_id, status_url, response_url, prompt, params_json, status,
           seed, estimated_cost_usd, qc_status, take_role, manual_override, created_by_actor, created_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'video_upscale', ?, ?, ?, ?, ?, ?, 'QUEUED', ?, ?, 'ok', 'candidate', 0, ?, ?, ?, ?)`
      )
        .bind(
          upscaleJobId,
          srcJob.project_id,
          srcJob.shot_id || "",
          srcJob.shot_code || "CLIP",
          srcJob.source_variant_id || "",
          upscaler.id,
          sub.externalId || "",
          sub.statusUrl || "",
          sub.responseUrl || "",
          `SeedVR2 ${targetResolution} 超分母带 (${srcJob.shot_code || resolvedSrcJobId})`,
          JSON.stringify(upscaleParams),
          srcSeed,
          estCost,
          createdByActor,
          actor,
          now,
          now
        )
        .run();

      await logActivity(env, {
        projectId: srcJob.project_id,
        actor,
        actionType: "video_upscale_submit",
        targetType: "job",
        targetId: resolvedSrcJobId,
        summary: `[${actor}] 提交 ${srcJob.shot_code || resolvedSrcJobId} SeedVR2 ${targetResolution} 视频超分任务`,
        detail: {
          job_id: upscaleJobId,
          source_upscale_job_id: resolvedSrcJobId,
          target_resolution: targetResolution,
          model: upscaler.id,
          estimated_cost_usd: estCost,
        },
        createdAt: now,
      });

      submitted.push({
        job_id: upscaleJobId,
        source_job_id: resolvedSrcJobId,
        shot_code: srcJob.shot_code || "",
        target_resolution: targetResolution,
        estimated_cost_usd: estCost,
      });
    }

    if (submitted.length === 0 && skipped.length > 0 && skipped.every((s) => s.reason === "ai_paused")) {
      return jResp(
        {
          ok: false,
          code: "AI_PAUSED",
          error: "主理人已开启人工接管，请等待恢复",
          submitted_count: 0,
          jobs: [],
          skipped,
        },
        409
      );
    }

    return jResp({
      ok: true,
      submitted_count: submitted.length,
      jobs: submitted,
      skipped,
    });
  }

  // 14D-3. 桌面实拍原片上传入库（POST /api/footage/upload -> R2 footage/{sku}/{project}/ + D1 jobs engine='live:camera'）
  if (route === "/footage/upload" && request.method === "POST") {
    if (!env.ASSETS_BUCKET) {
      return jResp({ ok: false, error: "当前环境未绑定 R2 存储桶 (ASSETS_BUCKET)" }, 500);
    }

    const actor = resolveActor(request, user, null);
    const ctHeader = String(request.headers.get("Content-Type") || "").toLowerCase();
    let projectId = "";
    let skuId = "WS-LIP-001";
    let shotId = "";
    let title = "";
    let durationSec = 5.0;
    let takeRole = "candidate";
    let filename = "live_footage.mp4";
    let contentType = "video/mp4";
    let fileBytes = null;

    if (ctHeader.includes("multipart/form-data")) {
      const form = await request.formData();
      const file = form.get("file");
      if (!file || typeof file.arrayBuffer !== "function") {
        return jResp({ ok: false, error: "请上传 .mp4 / .mov 实拍视频文件（字段名 file）" }, 400);
      }
      projectId = String(form.get("project_id") || "").trim();
      skuId = String(form.get("sku_id") || "WS-LIP-001").trim() || "WS-LIP-001";
      shotId = String(form.get("shot_id") || "").trim();
      title = String(form.get("title") || "").trim();
      durationSec = Math.max(0.5, Number(form.get("duration_sec") || 5.0));
      takeRole = ["primary", "audition", "candidate"].includes(String(form.get("take_role") || ""))
        ? String(form.get("take_role"))
        : "candidate";
      filename = String(file.name || "live_footage.mp4");
      const rawMime = String(file.type || "").toLowerCase();
      if (rawMime) contentType = rawMime;
      else if (/\.mov$/i.test(filename)) contentType = "video/quicktime";
      else if (/\.webm$/i.test(filename)) contentType = "video/webm";
      else contentType = "video/mp4";
      fileBytes = new Uint8Array(await file.arrayBuffer());
    } else {
      const body = await request.json();
      projectId = String(body.project_id || "").trim();
      skuId = String(body.sku_id || "WS-LIP-001").trim() || "WS-LIP-001";
      shotId = String(body.shot_id || "").trim();
      title = String(body.title || "").trim();
      durationSec = Math.max(0.5, Number(body.duration_sec || 5.0));
      takeRole = ["primary", "audition", "candidate"].includes(String(body.take_role || ""))
        ? String(body.take_role)
        : "candidate";
      filename = String(body.filename || "live_footage.mp4");
      if (!body.data_url && !body.base64) {
        return jResp({ ok: false, error: "请使用 multipart/form-data 上传 file 或传入 data_url" }, 400);
      }
      const parsed = decodeBase64DataUrl(body.data_url || `data:video/mp4;base64,${body.base64}`);
      fileBytes = parsed.bytes;
      contentType = parsed.contentType || (/\.mov$/i.test(filename) ? "video/quicktime" : "video/mp4");
    }

    if (!projectId) {
      return jResp({ ok: false, error: "缺少 project_id" }, 400);
    }
    if (!fileBytes || fileBytes.byteLength === 0) {
      return jResp({ ok: false, error: "上传的视频文件为空" }, 400);
    }
    if (fileBytes.byteLength > 95 * 1024 * 1024) {
      return jResp({ ok: false, error: "单条实拍原片超过 95MB 限制，请适当压缩或分段后上传" }, 413);
    }

    const extMatch = filename.match(/\.(mp4|mov|m4v|webm)$/i);
    const ext = extMatch ? extMatch[1].toLowerCase() : contentType.includes("quicktime") ? "mov" : "mp4";
    if (ext === "mov") contentType = "video/quicktime";
    else if (ext === "webm") contentType = "video/webm";
    else contentType = "video/mp4";

    if (!isSafeUploadMime(contentType)) {
      return jResp({ ok: false, error: `不支持的视频格式: ${contentType}` }, 400);
    }

    const safeSku = skuId.replace(/[^a-zA-Z0-9._-]/g, "_");
    const safeProj = projectId.replace(/[^a-zA-Z0-9._-]/g, "_");
    const safeStem = filename
      .replace(/\.[^.]+$/, "")
      .replace(/[^a-zA-Z0-9._\u4e00-\u9fa5-]/g, "_")
      .slice(0, 48) || "live_clip";
    const ts = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
    const r2Key = `footage/${safeSku}/${safeProj}/${ts}_${safeStem}.${ext}`;

    await env.ASSETS_BUCKET.put(r2Key, fileBytes, {
      httpMetadata: { contentType, cacheControl: "public, max-age=31536000, immutable" },
    });
    const r2Url = `${getR2PublicBase(env)}/${r2Key}`;

    const shotRow = shotId
      ? await env.DB.prepare("SELECT id, code, title FROM shots WHERE id=?").bind(shotId).first().catch(() => null)
      : null;
    const shotCode = shotRow?.code || "LIVE";
    const displayLabel = title || safeStem;
    const now = new Date().toISOString();
    const jobId = `job_live_${crypto.randomUUID().slice(0, 10)}`;
    const paramsObj = {
      source_type: "live_camera",
      filename,
      r2_key: r2Key,
      duration: durationSec,
      trim_in_sec: 0,
      trim_out_sec: durationSec,
      size_bytes: fileBytes.byteLength,
    };

    await env.DB.prepare(
      `INSERT INTO jobs (id, project_id, shot_id, shot_code, source_variant_id, job_type, engine, external_id, status_url, response_url, prompt, params_json, status, output_r2_url, error_msg, seed, estimated_cost_usd, qc_status, take_role, manual_override, actual_duration_sec, has_audio, trim_in_sec, trim_out_sec, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, '', 'live_footage', 'live:camera', '', '', '', ?, ?, 'SUCCEEDED', ?, '', NULL, 0, 'ok', ?, 1, ?, 1, 0, ?, ?, ?, ?)`
    )
      .bind(
        jobId,
        projectId,
        shotRow?.id || shotId || "",
        shotCode,
        displayLabel,
        JSON.stringify(paramsObj),
        r2Url,
        takeRole,
        durationSec,
        durationSec,
        actor,
        now,
        now
      )
      .run();

    await upsertR2IndexRow(env, {
      r2Key,
      r2Url,
      skuId,
      projectId,
      linkStatus: "linked",
      notes: `实拍原片：${displayLabel}`,
    }).catch(() => {});

    await logActivity(env, {
      projectId,
      actor,
      actionType: "video_ready",
      targetType: "job",
      targetId: jobId,
      summary: `[${actor}] 上传桌面实拍原片「${displayLabel}」(${(fileBytes.byteLength / 1024 / 1024).toFixed(2)} MB)，已入库 R2 准备接入 FCP 或 Aleph 2.0 换景`,
      detail: {
        job_id: jobId,
        node_id: `node_${projectId}_live_${jobId}`,
        shot_id: shotRow?.id || shotId || "",
        shot_code: shotCode,
        r2_key: r2Key,
        r2_url: r2Url,
        duration_sec: durationSec,
      },
      createdAt: now,
    });

    const createdJob = await env.DB.prepare("SELECT * FROM jobs WHERE id=?").bind(jobId).first().catch(() => null);
    return jResp({
      ok: true,
      job_id: jobId,
      job: createdJob,
      r2_key: r2Key,
      r2_url: r2Url,
    });
  }

  // 14E. 视频任意帧截取转新母板（支持尾帧无缝续拍 + 真实像素 QC + source_job_id 独立血缘字段 + 自动挂入画布节点与连线）
  if (route === "/variants/from-frame" && request.method === "POST") {
    const reqBody = await request.json();
    const {
      project_id,
      shot_id,
      source_job_id = "",
      sku_id = "WS-LIP-001",
      data_url,
      timestamp_sec = 0,
      note = "",
    } = reqBody;

    if (!project_id || !shot_id || !data_url) {
      return jResp({ ok: false, error: "缺少 project_id / shot_id / data_url" }, 400);
    }

    const actor = resolveActor(request, user, reqBody);
    const isAi = isAiActorRequest(request, user, reqBody);
    const pauseBlock = await checkAiPausedGuard(env, project_id, isAi, corsHeaders);
    if (pauseBlock) return pauseBlock;

    const { bytes, contentType, ext } = parseDataUrlBytes(data_url);
    if (!isSafeUploadMime(contentType)) {
      return jResp({ ok: false, error: `不支持的文件类型：${contentType}` }, 400);
    }
    const tsLabel = `${Number(timestamp_sec || 0).toFixed(2)}s`;
    const tweakNote = String(note || "").trim() || `视频抽帧 @${tsLabel}`;

    const uploaded = await uploadBytesToR2(env, bytes, `drafts/extracted_frames/${project_id}`, ext, contentType, {
      skuId: sku_id,
      projectId: project_id,
      notes: tweakNote,
    });
    const r2Url = uploaded.r2Url;
    const realQcStatus = uploaded.qc_status || "ok";
    const realQcDetailJson = JSON.stringify(uploaded.qc_detail || {});

    const shotRow = await env.DB.prepare("SELECT * FROM shots WHERE id=?").bind(shot_id).first().catch(() => null);
    const maxRow = await env.DB.prepare("SELECT COALESCE(MAX(version), 0) AS mv FROM variants WHERE shot_id=?")
      .bind(shot_id)
      .first();
    const nextVer = Number(maxRow?.mv || 0) + 1;
    const varId = `var_${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    const shotCode = shotRow?.code || "FRAME";

    const notionId = await upsertAssetToNotion(env, {
      title: `[${sku_id}] ${project_id}_${shotCode}_v${nextVer} · 视频抽帧(${tsLabel})`,
      r2Url,
      assetType: "视频首帧",
      statusName: realQcStatus === "black_frame" ? "废弃" : "待筛选",
      modelName: "frame-extract",
      prompt: tweakNote,
      skuId: sku_id,
      projectId: project_id,
    });

    await env.DB.prepare(
      `INSERT INTO variants (
         id, project_id, shot_id, shot_code, version, parent_variant_id, source_job_id, r2_url, prompt, tweak_note,
         engine, status, created_by, notion_asset_id, sku_id, media_type, aspect_ratio, ref_urls_json,
         seed, estimated_cost_usd, qc_status, qc_detail_json, take_role, manual_override, created_at
       ) VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?, 'frame-extract', 'candidate', ?, ?, ?, 'image', ?, '[]', NULL, 0, ?, ?, 'candidate', 0, ?)`
    )
      .bind(
        varId,
        project_id,
        shot_id,
        shotCode,
        nextVer,
        source_job_id || "",
        r2Url,
        tweakNote,
        tweakNote,
        actor,
        notionId || "",
        sku_id,
        shotRow?.aspect_ratio || "9:16",
        realQcStatus,
        realQcDetailJson,
        now
      )
      .run();

    // 若画布已有节点，自动插入带项目前缀的 master_image 节点并从源 video_clip 建立 anchor_derive 连线
    const existingNodes =
      (
        await env.DB.prepare("SELECT * FROM canvas_nodes WHERE project_id=?")
          .bind(project_id)
          .all()
          .catch(() => ({ results: [] }))
      ).results || [];
    const nodeId = `node_${project_id}_var_${varId}`;
    let srcNodeId = source_job_id ? `node_${project_id}_job_${source_job_id}` : "";
    if (existingNodes.length > 0) {
      const imageNodes = existingNodes.filter((n) => n.node_type === "master_image");
      const srcVideoNode = source_job_id
        ? existingNodes.find((n) => n.ref_id === source_job_id || n.id === source_job_id)
        : null;
      if (srcVideoNode) srcNodeId = srcVideoNode.id;
      const posX = srcVideoNode ? Number(srcVideoNode.pos_x || 720) + 280 : 360;
      const posY = srcVideoNode ? Number(srcVideoNode.pos_y || 60) + 60 : 60 + imageNodes.length * 210;

      const graphStmts = [
        env.DB.prepare(
          `INSERT OR REPLACE INTO canvas_nodes (id, project_id, node_type, ref_id, label, pos_x, pos_y, config_json, updated_at)
           VALUES (?, ?, 'master_image', ?, ?, ?, ?, ?, ?)`
        ).bind(
          nodeId,
          project_id,
          varId,
          `${shotCode} v${nextVer} · 抽帧`,
          posX,
          posY,
          JSON.stringify({
            shot_id,
            shot_code: shotCode,
            version: nextVer,
            r2_url: r2Url,
            engine: "frame-extract",
            status: "candidate",
            qc_status: realQcStatus,
            source_job_id,
            manual_override: 0,
            timestamp_sec: Number(timestamp_sec || 0),
            prompt: tweakNote,
          }),
          now
        ),
        env.DB.prepare("UPDATE projects SET graph_revision = COALESCE(graph_revision, 1) + 1, updated_at=? WHERE id=?").bind(now, project_id),
      ];

      if (srcVideoNode) {
        graphStmts.push(
          env.DB.prepare(
            `INSERT INTO canvas_edges (id, project_id, source_node_id, target_node_id, edge_type, sort_order, created_at)
             VALUES (?, ?, ?, ?, 'anchor_derive', ?, ?)`
          ).bind(`edge_${project_id}_${crypto.randomUUID().slice(0, 10)}`, project_id, srcVideoNode.id, nodeId, imageNodes.length + 1, now)
        );
      }
      await runD1Batch(env, graphStmts).catch(() => {});
    }

    await logActivity(env, {
      projectId: project_id,
      actor,
      actionType: isAi ? "image_ready" : "human_override",
      targetType: "variant",
      targetId: varId,
      summary: `${isAi ? "[AI 导演]" : `[${actor}]`} 从视频截取 @${tsLabel} 画面回流为新母板 ${shotCode} v${nextVer}${realQcStatus === "black_frame" ? "（⚠️ 疑似黑帧）" : ""}`,
      detail: {
        variant_id: varId,
        node_id: nodeId,
        source_node_id: srcNodeId,
        source_job_id,
        r2_url: r2Url,
        qc_status: realQcStatus,
        timestamp_sec: Number(timestamp_sec || 0),
        prompt: tweakNote,
      },
      createdAt: now,
    });

    return jResp({ ok: true, variant_id: varId, r2_url: r2Url, version: nextVer, qc_status: realQcStatus });
  }

  // 14E-2. Live 实时导演监视器增量拉取接口（P1-5 服务端单调递增 since_seq 游标，零客户端时钟漂移漏消息）
  const activityMatch = route.match(/^\/projects\/([^/]+)\/activity$/);
  if (activityMatch && request.method === "GET") {
    const pid = decodeURIComponent(activityMatch[1]);
    const sinceSeqRaw = url.searchParams.get("since_seq");
    const hasSinceSeq = sinceSeqRaw !== null && sinceSeqRaw !== "";
    const sinceSeq = hasSinceSeq ? Math.max(0, Number.parseInt(sinceSeqRaw, 10) || 0) : 0;
    const since = (url.searchParams.get("since") || "").trim();

    const project = await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(pid).first();
    if (!project) return jResp({ ok: false, error: `未找到项目 ${pid}` }, 404);

    const logQuery = hasSinceSeq
      ? env.DB.prepare("SELECT * FROM activity_logs WHERE project_id=? AND seq > ? ORDER BY seq ASC LIMIT 101")
          .bind(pid, sinceSeq)
          .all()
          .then((r) => r.results || [])
          .catch(() => [])
      : since
      ? env.DB.prepare("SELECT * FROM activity_logs WHERE project_id=? AND created_at > ? ORDER BY seq ASC LIMIT 101")
          .bind(pid, since)
          .all()
          .then((r) => r.results || [])
          .catch(() => [])
      : env.DB.prepare("SELECT * FROM activity_logs WHERE project_id=? ORDER BY seq DESC LIMIT 80")
          .bind(pid)
          .all()
          .then((r) => (r.results || []).reverse())
          .catch(() => []);

    const [rawLogs, maxSeqRow, shots, variants, comments, jobs, nodes, edges, costSummary] = await Promise.all([
      logQuery,
      env.DB.prepare("SELECT COALESCE(MAX(seq), 0) AS ms FROM activity_logs WHERE project_id=?")
        .bind(pid)
        .first()
        .catch(() => ({ ms: 0 })),
      env.DB.prepare("SELECT * FROM shots WHERE project_id=? ORDER BY sort_order ASC").bind(pid).all().then((r) => r.results || []),
      env.DB.prepare("SELECT * FROM variants WHERE project_id=? ORDER BY version ASC").bind(pid).all().then((r) => r.results || []),
      env.DB.prepare("SELECT * FROM comments WHERE project_id=? ORDER BY created_at ASC").bind(pid).all().then((r) => r.results || []),
      env.DB.prepare("SELECT * FROM jobs WHERE project_id=? ORDER BY created_at DESC LIMIT 80").bind(pid).all().then((r) => r.results || []),
      env.DB.prepare("SELECT * FROM canvas_nodes WHERE project_id=? ORDER BY pos_x ASC, pos_y ASC").bind(pid).all().then((r) => r.results || []).catch(() => []),
      env.DB.prepare("SELECT * FROM canvas_edges WHERE project_id=? ORDER BY sort_order ASC, created_at ASC").bind(pid).all().then((r) => r.results || []).catch(() => []),
      computeCostSummary(env, pid),
    ]);

    const hasMore = (hasSinceSeq || Boolean(since)) && rawLogs.length > 100;
    const slicedLogs = hasMore ? rawLogs.slice(0, 100) : rawLogs;
    // 返回给前端按最新倒序显示，同时计算本次推进到的 latest_seq
    const latestSeq = slicedLogs.length > 0
      ? Math.max(...slicedLogs.map((l) => Number(l.seq || 0)))
      : Math.max(sinceSeq, Number(maxSeqRow?.ms || 0));
    const logsDesc = [...slicedLogs].reverse();

    const hasUpdates =
      (!hasSinceSeq && !since) ||
      slicedLogs.length > 0 ||
      Boolean(since && project.updated_at && project.updated_at > since) ||
      Boolean(since && jobs.some((j) => j.updated_at && j.updated_at > since)) ||
      Boolean(since && variants.some((v) => v.created_at && v.created_at > since)) ||
      Boolean(since && nodes.some((n) => n.updated_at && n.updated_at > since));

    return jResp({
      ok: true,
      project_id: pid,
      ai_paused: Number(project.ai_paused || 0),
      graph_revision: Number(project.graph_revision || 1),
      latest_seq: latestSeq,
      has_more: hasMore,
      server_time: new Date().toISOString(),
      has_updates: hasUpdates,
      logs: logsDesc,
      shots,
      variants,
      comments,
      jobs,
      nodes,
      edges,
      cost_summary: costSummary,
    });
  }

  // 14E-3. 一键切换「人工接管 / 暂停 AI」状态（P0-2 严格禁止 AI 账号解锁或调用，恢复时自动续跑挂起的树状锚点）
  const aiPauseMatch = route.match(/^\/projects\/([^/]+)\/ai-pause$/);
  if (aiPauseMatch && request.method === "POST") {
    const pid = decodeURIComponent(aiPauseMatch[1]);
    const body = await request.json().catch(() => ({}));
    const isAi = isAiActorRequest(request, user, body);
    if (user?.actorType === "ai" || isAi) {
      return jResp(
        {
          ok: false,
          code: "FORBIDDEN_AI_PAUSE",
          error: "AI 导演身份无权开启或解除「人工接管 / 暂停 AI」保护，仅允许主理人或人类团队成员操作",
        },
        403
      );
    }

    const project = await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(pid).first();
    if (!project) return jResp({ ok: false, error: `未找到项目 ${pid}` }, 404);

    const currentPaused = Number(project.ai_paused || 0);
    let nextPaused;
    if (typeof body.paused === "boolean") {
      nextPaused = body.paused ? 1 : 0;
    } else if (body.ai_paused !== undefined && body.ai_paused !== null) {
      nextPaused = Number(body.ai_paused) ? 1 : 0;
    } else {
      nextPaused = currentPaused ? 0 : 1;
    }

    const now = new Date().toISOString();
    const actor = user.username;
    await env.DB.prepare("UPDATE projects SET ai_paused=?, updated_at=? WHERE id=?")
      .bind(nextPaused, now, pid)
      .run();

    // 恢复 AI 协同时，自动唤醒此前因 ai_paused 暂缓触发的 WAITING_ANCHOR 下游接力任务
    let resumedAnchors = 0;
    if (nextPaused === 0) {
      const waitingAnchors =
        (
          await env.DB.prepare(
            `SELECT DISTINCT w.source_variant_id AS anchor_job_id, a.output_r2_url
             FROM jobs w
             JOIN jobs a ON a.id = w.source_variant_id
             WHERE w.project_id = ? AND w.status = 'WAITING_ANCHOR' AND a.status = 'SUCCEEDED' AND a.output_r2_url != ''`
          )
            .bind(pid)
            .all()
            .catch(() => ({ results: [] }))
        ).results || [];
      for (const wa of waitingAnchors) {
        const anchorVar = await env.DB.prepare("SELECT id, r2_url FROM variants WHERE project_id=? AND r2_url=? LIMIT 1")
          .bind(pid, wa.output_r2_url)
          .first()
          .catch(() => null);
        await triggerWaitingChildrenForAnchor(env, wa.anchor_job_id, wa.output_r2_url, anchorVar?.id || "", url);
        resumedAnchors++;
      }
    }

    const logItem = await logActivity(env, {
      projectId: pid,
      actor,
      actionType: "ai_paused",
      targetType: "project",
      targetId: pid,
      summary: nextPaused
        ? `[${actor}] 开启「人工接管 / 暂停 AI」保护，AI 自动推进已暂停（可放心调整节点、改词、换主 Take）`
        : `[${actor}] 解除人工接管，恢复 AI 导演实时协同推进${resumedAnchors > 0 ? `（已自动续跑 ${resumedAnchors} 组锚点接力）` : ""}`,
      detail: {
        ai_paused: nextPaused,
        resumed_anchors: resumedAnchors,
        reason: String(body.reason || "").trim(),
        manual_override: nextPaused,
      },
      createdAt: now,
    });

    return jResp({
      ok: true,
      project_id: pid,
      ai_paused: nextPaused,
      resumed_anchors: resumedAnchors,
      activity: logItem,
    });
  }

  // 14E-4. 项目级 @Element 资产表 / 环境底噪 Room Tone / 电影调色 LUT 预设更新（POST /api/projects/:id/elements）
  const projectElementsMatch = route.match(/^\/projects\/([^/]+)\/elements$/);
  if (projectElementsMatch && request.method === "POST") {
    const pid = decodeURIComponent(projectElementsMatch[1]);
    const body = await request.json().catch(() => ({}));
    const actor = resolveActor(request, user, body);
    const isAi = isAiActorRequest(request, user, body);
    const pauseBlock = await checkAiPausedGuard(env, pid, isAi, corsHeaders);
    if (pauseBlock) return pauseBlock;

    const project = await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(pid).first();
    if (!project) return jResp({ ok: false, error: `未找到项目 ${pid}` }, 404);

    const setClauses = [];
    const bindVals = [];
    const updatedFields = [];

    if (body.elements !== undefined || body.elements_json !== undefined) {
      let parsedElements = [];
      if (Array.isArray(body.elements)) {
        parsedElements = body.elements.filter(Boolean);
      } else if (typeof body.elements_json === "string") {
        const parsed = safeJsonParse(body.elements_json, null);
        if (!Array.isArray(parsed)) {
          return jResp({ ok: false, error: "elements_json 必须为合法 JSON 数组" }, 400);
        }
        parsedElements = parsed.filter(Boolean);
      } else if (Array.isArray(body.elements_json)) {
        parsedElements = body.elements_json.filter(Boolean);
      } else {
        return jResp({ ok: false, error: "elements 必须为数组" }, 400);
      }

      const elUrls = extractUrlsFromV4Refs(parsedElements, []);
      const eliminatedHit = checkEliminatedUrls(elUrls);
      if (eliminatedHit) {
        return jResp({ ok: false, error: `@Element 资产包含已淘汰模特 ${eliminatedHit}，严禁写入` }, 400);
      }

      setClauses.push("elements_json=?");
      bindVals.push(JSON.stringify(parsedElements));
      updatedFields.push(`@Element(${parsedElements.length})`);
    }

    if (body.room_tone_r2_url !== undefined) {
      const rtUrl = String(body.room_tone_r2_url || "").trim();
      if (rtUrl) {
        const r2PubBase = getR2PublicBase(env);
        const isAllowedRtUrl =
          rtUrl.startsWith(`${r2PubBase}/`) ||
          rtUrl === "/api/r2/proxy" ||
          rtUrl.startsWith("/api/r2/proxy?") ||
          rtUrl.startsWith("/api/r2/proxy/");
        if (!isAllowedRtUrl) {
          return jResp(
            {
              ok: false,
              error: `room_tone_r2_url 仅允许使用本项目 R2 公共域名 (${r2PubBase}/...) 或 /api/r2/proxy 路径`,
            },
            400
          );
        }
      }
      setClauses.push("room_tone_r2_url=?");
      bindVals.push(rtUrl);
      updatedFields.push(rtUrl ? "RoomTone音轨" : "清空RoomTone");
    }

    if (body.lut_preset !== undefined) {
      const lutVal = String(body.lut_preset || "").trim() || "wangshu_3200k";
      setClauses.push("lut_preset=?");
      bindVals.push(lutVal);
      updatedFields.push(`LUT:${lutVal}`);
    }

    const now = new Date().toISOString();
    if (setClauses.length > 0) {
      setClauses.push("updated_at=?");
      bindVals.push(now, pid);
      await env.DB.prepare(`UPDATE projects SET ${setClauses.join(", ")} WHERE id=?`)
        .bind(...bindVals)
        .run();

      await logActivity(env, {
        projectId: pid,
        actor,
        actionType: "project_elements_updated",
        targetType: "project",
        targetId: pid,
        summary: `[${actor}] 更新项目电影资产配置：${updatedFields.join(" · ")}`,
        detail: {
          project_id: pid,
          updated_fields: updatedFields,
          room_tone_r2_url: body.room_tone_r2_url !== undefined ? String(body.room_tone_r2_url || "").trim() : undefined,
          lut_preset: body.lut_preset !== undefined ? String(body.lut_preset || "").trim() || "wangshu_3200k" : undefined,
        },
        createdAt: now,
      });
    }

    const updatedProj = await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(pid).first();
    return jResp({
      ok: true,
      project_id: pid,
      elements: safeJsonParse(updatedProj?.elements_json, []),
      elements_json: updatedProj?.elements_json || "[]",
      room_tone_r2_url: updatedProj?.room_tone_r2_url || "",
      lut_preset: updatedProj?.lut_preset || "wangshu_3200k",
      project: updatedProj,
    });
  }

  // 14F. 望舒高频 Prompt 预设词库 CRUD (/api/presets)
  if (route === "/presets" && request.method === "GET") {
    const scope = (url.searchParams.get("scope") || "").trim();
    const category = (url.searchParams.get("category") || "").trim();
    const allPresets =
      (
        await env.DB.prepare("SELECT * FROM prompt_presets ORDER BY category ASC, created_at ASC")
          .all()
          .catch(() => ({ results: [] }))
      ).results || [];
    const filtered = allPresets.filter((p) => {
      if (scope && p.scope !== scope && p.scope !== "global") return false;
      if (category && p.category !== category) return false;
      return true;
    });
    return jResp({ ok: true, presets: filtered });
  }

  if (route === "/presets" && request.method === "POST") {
    const body = await request.json();
    const category = String(body.category || "光影场景").trim();
    const title = String(body.title || "").trim();
    const promptText = String(body.prompt_text || "").trim();
    const scope = ["image", "video", "global"].includes(body.scope) ? body.scope : "global";

    if (!title || !promptText) {
      return jResp({ ok: false, error: "请填写预设标题 (title) 与提示词内容 (prompt_text)" }, 400);
    }

    const ciIssues = evaluateBrandCi(title, promptText, false);
    if (ciIssues.length > 0) {
      return jResp({ ok: false, error: `预设词触发望舒品牌红线拦截：${ciIssues.join("；")}` }, 400);
    }

    const id = String(body.id || `preset_${crypto.randomUUID().slice(0, 10)}`).trim();
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT OR REPLACE INTO prompt_presets (id, category, title, prompt_text, scope, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
      .bind(id, category, title, promptText, scope, now)
      .run();

    return jResp({
      ok: true,
      preset: { id, category, title, prompt_text: promptText, scope, created_at: now },
    });
  }

  if (route === "/presets" && request.method === "DELETE") {
    const id = (url.searchParams.get("id") || "").trim();
    if (!id) return jResp({ ok: false, error: "缺少预设 id" }, 400);
    await env.DB.prepare("DELETE FROM prompt_presets WHERE id=?").bind(id).run();
    return jResp({ ok: true, id });
  }

  // 15. 增强版 Final Cut Pro 原生 .fcpxml (v1.10) 多轨工程导出（v4.0 支持 4K 超分母带优先、L-Cut 音轨偏移、Track 3 Room Tone 与 bash 媒资同步脚本）
  if (route === "/export-fcpxml" && (request.method === "GET" || request.method === "POST")) {
    let pid = url.searchParams.get("project_id") || "B02-B2_v3";
    let format = url.searchParams.get("format") || "json";
    let customSubtitles = [];
    let fps = 24;
    let trimIn = 0.45;
    let includeViLogo = true;
    let includeBlackFrames = url.searchParams.get("include_black_frames") === "true";
    const preferUpscaledQuery = url.searchParams.get("prefer_upscaled");
    let preferUpscaled =
      preferUpscaledQuery === null
        ? true
        : preferUpscaledQuery !== "0" && preferUpscaledQuery.toLowerCase() !== "false";

    if (request.method === "POST") {
      const body = await request.json();
      pid = body.project_id || pid;
      format = body.format || "xml";
      customSubtitles = Array.isArray(body.subtitles) ? body.subtitles : [];
      fps = Number(body.fps || 24);
      trimIn = Number(body.trim_in ?? 0.45);
      if (body.include_vi_logo !== undefined) includeViLogo = Boolean(body.include_vi_logo);
      if (body.include_black_frames !== undefined) includeBlackFrames = Boolean(body.include_black_frames);
      if (body.prefer_upscaled !== undefined) {
        preferUpscaled =
          body.prefer_upscaled !== false &&
          body.prefer_upscaled !== 0 &&
          String(body.prefer_upscaled).toLowerCase() !== "false" &&
          String(body.prefer_upscaled) !== "0";
      }
    }

    const [proj, rawShots, allJobs, canvasNodes, canvasEdges] = await Promise.all([
      env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(pid).first(),
      env.DB.prepare("SELECT * FROM shots WHERE project_id=? ORDER BY sort_order ASC").bind(pid).all().then((r) => r.results || []),
      env.DB.prepare(
        "SELECT * FROM jobs WHERE project_id=? AND status='SUCCEEDED' AND output_r2_url != '' ORDER BY created_at DESC"
      )
        .bind(pid)
        .all()
        .then((r) => r.results || []),
      env.DB.prepare("SELECT * FROM canvas_nodes WHERE project_id=?").bind(pid).all().then((r) => r.results || []).catch(() => []),
      env.DB.prepare("SELECT * FROM canvas_edges WHERE project_id=? ORDER BY sort_order ASC, created_at ASC")
        .bind(pid)
        .all()
        .then((r) => r.results || [])
        .catch(() => []),
    ]);

    const excludedBlackFrames = allJobs.filter((j) => j.qc_status === "black_frame");
    const videoJobs = allJobs.filter(
      (j) =>
        j.job_type !== "video_upscale" &&
        (includeBlackFrames || j.qc_status !== "black_frame") &&
        (j.job_type === "live_footage" ||
          j.engine === "live:camera" ||
          j.job_type.startsWith("runway") ||
          j.job_type.startsWith("video_") ||
          /\.(mp4|mov|webm)(\?.*)?$/i.test(String(j.output_r2_url || "")))
    );
    const audioJobs = allJobs.filter(
      (j) => j.job_type === "audio_gen" || String(j.output_r2_url || "").endsWith(".mp3")
    );

    // 若画布存在自定义 sequence_next -> fcp_output 连线，优先按画布排片顺序组织分镜（并支持未绑定分镜的独立实拍插片）
    let shots = rawShots;
    const standaloneLiveShots = [];
    const seqEdges = canvasEdges.filter((e) => e.edge_type === "sequence_next");
    if (seqEdges.length > 0 && canvasNodes.length > 0) {
      const nodeById = new Map(canvasNodes.map((n) => [n.id, n]));
      const fcpNode = canvasNodes.find((n) => n.node_type === "fcp_output");
      const jobById = new Map(allJobs.map((j) => [j.id, j]));
      const shotById = new Map(rawShots.map((s) => [s.id, s]));

      const resolveShotIdFromNode = (node) => {
        if (!node) return "";
        const cfg = safeJsonParse(node.config_json, {});
        if (cfg.shot_id && shotById.has(cfg.shot_id)) return cfg.shot_id;
        const matchedJob = jobById.get(node.ref_id);
        if (matchedJob?.shot_id && shotById.has(matchedJob.shot_id)) return matchedJob.shot_id;
        if (shotById.has(node.ref_id)) return node.ref_id;
        if (cfg.shot_code) {
          const byCode = rawShots.find((s) => s.code === cfg.shot_code);
          if (byCode) return byCode.id;
        }
        return "";
      };

      const orderedNodeIds = [];
      const directToFcp = fcpNode ? seqEdges.filter((e) => e.target_node_id === fcpNode.id) : [];
      const chainEdges = fcpNode ? seqEdges.filter((e) => e.target_node_id !== fcpNode.id) : seqEdges;

      if (chainEdges.length > 0) {
        const targetsSet = new Set(seqEdges.map((e) => e.target_node_id));
        const nextMap = new Map();
        for (const e of seqEdges) {
          if (!nextMap.has(e.source_node_id)) nextMap.set(e.source_node_id, []);
          nextMap.get(e.source_node_id).push(e.target_node_id);
        }
        const heads = seqEdges
          .map((e) => e.source_node_id)
          .filter((srcId, idx, arr) => !targetsSet.has(srcId) && arr.indexOf(srcId) === idx);
        const visited = new Set();
        const walk = (nid) => {
          if (!nid || visited.has(nid) || (fcpNode && nid === fcpNode.id)) return;
          visited.add(nid);
          orderedNodeIds.push(nid);
          for (const nxt of nextMap.get(nid) || []) walk(nxt);
        };
        heads.forEach(walk);
        for (const e of directToFcp) {
          if (!visited.has(e.source_node_id)) orderedNodeIds.push(e.source_node_id);
        }
      } else {
        for (const e of directToFcp) {
          orderedNodeIds.push(e.source_node_id);
        }
      }

      const customOrderedShots = [];
      const seenShotIds = new Set();
      for (const nid of orderedNodeIds) {
        const nodeObj = nodeById.get(nid);
        const sid = resolveShotIdFromNode(nodeObj);
        if (sid && !seenShotIds.has(sid)) {
          seenShotIds.add(sid);
          customOrderedShots.push(shotById.get(sid));
        } else if (!sid && nodeObj?.node_type === "live_footage" && nodeObj.ref_id && jobById.has(nodeObj.ref_id)) {
          const liveJob = jobById.get(nodeObj.ref_id);
          const synId = `live_seq_${liveJob.id}`;
          if (!seenShotIds.has(synId)) {
            seenShotIds.add(synId);
            const synShot = {
              id: synId,
              code: liveJob.shot_code || "LIVE",
              title: nodeObj.label || liveJob.prompt || "实拍插片",
              ru_subtitle: "",
              edit_duration: Number(liveJob.actual_duration_sec || 3.2),
              _directJob: liveJob,
            };
            customOrderedShots.push(synShot);
            standaloneLiveShots.push(synShot);
          }
        }
      }
      if (customOrderedShots.length > 0) {
        for (const s of rawShots) {
          if (!seenShotIds.has(s.id)) customOrderedShots.push(s);
        }
        shots = customOrderedShots;
      }
    }

    let savedSubs = [];
    try {
      savedSubs = JSON.parse(proj?.subtitles_json || "[]");
    } catch {}

    // 品牌透明金标片尾图层
    const viLayers = [];
    if (includeViLogo) {
      const viKey = proj?.vi_overlay_key || "01_wangshu_wordmark_gold";
      const viRow = await env.DB.prepare("SELECT * FROM sku_assets WHERE sku_id='GLOBAL_VI' AND sub_key=? LIMIT 1")
        .bind(viKey)
        .first()
        .catch(() => null);
      if (viRow?.r2_url) {
        viLayers.push({
          key: viKey,
          name: viRow.title,
          r2_url: viRow.r2_url,
          path: `media/${viKey}.png`,
          scale: 0.36,
          pos_y: 30,
        });
      }
    }

    const extractJobTrim = (j, jParams) => {
      const rawIn = j.trim_in_sec != null ? Number(j.trim_in_sec) : jParams.trim_in_sec != null ? Number(jParams.trim_in_sec) : null;
      const rawOut = j.trim_out_sec != null ? Number(j.trim_out_sec) : jParams.trim_out_sec != null ? Number(jParams.trim_out_sec) : null;
      return {
        trim_in_sec: Number.isFinite(rawIn) ? rawIn : null,
        trim_out_sec: Number.isFinite(rawOut) && rawOut > (Number.isFinite(rawIn) ? rawIn : 0) ? rawOut : null,
      };
    };

    const compiledShots = shots.map((s) => {
      const shotAllVideos = s._directJob ? [s._directJob] : videoJobs.filter((j) => j.shot_id === s.id);
      const primaries = shotAllVideos.filter(
        (j) => j.take_role === "primary" || (s.locked_video_job_id && j.id === s.locked_video_job_id)
      );
      primaries.sort((a, b) => {
        if (s.locked_video_job_id && a.id === s.locked_video_job_id) return -1;
        if (s.locked_video_job_id && b.id === s.locked_video_job_id) return 1;
        return 0;
      });
      const primaryIds = new Set(primaries.map((j) => j.id));
      const auditions = shotAllVideos.filter((j) => !primaryIds.has(j.id) && j.take_role === "audition");

      // 优先导出 primary + audition 试演集；若该镜尚未标记 primary/audition，兜底回退到最新成功非黑帧 candidate
      let selectedVideos = [...primaries, ...auditions];
      if (selectedVideos.length === 0 && shotAllVideos.length > 0) {
        selectedVideos = [shotAllVideos[0]];
      }

      const takes = selectedVideos.map((j, idx) => {
        const jParams = safeJsonParse(j.params_json, {});
        const trim = extractJobTrim(j, jParams);
        const urlExtMatch = String(j.output_r2_url || "").split("?")[0].match(/\.(mp4|mov|webm)$/i);
        const fileExt = urlExtMatch ? urlExtMatch[1].toLowerCase() : "mp4";
        const srcDur = Number(j.actual_duration_sec || jParams.duration || 5.0);
        return {
          job_id: j.id,
          is_primary: idx === 0,
          take_role: j.take_role || (idx === 0 ? "primary" : "audition"),
          name: `${s.code}_take${idx + 1}_${j.engine.replace(/[^a-zA-Z0-9._-]/g, "_")}`,
          r2_url: j.output_r2_url,
          upscaled_r2_url: String(j.upscaled_r2_url || "").trim(),
          path: `media/${pid}_${s.code}_take${idx + 1}.${fileExt}`,
          source_duration: srcDur,
          has_audio: Number(j.has_audio || 0),
          trim_in_sec: trim.trim_in_sec,
          trim_out_sec: trim.trim_out_sec,
        };
      });

      const firstTake = takes[0];
      const effectiveEditDur =
        firstTake?.trim_out_sec != null
          ? Math.max(0.2, firstTake.trim_out_sec - Number(firstTake.trim_in_sec ?? 0))
          : Number(s.edit_duration || 3.2);

      return {
        shot_id: s.id,
        shot_code: s.code,
        title: s.title,
        shot_mode: s.shot_mode || (s._directJob ? "live_relight" : "ai_story"),
        ru_subtitle: s.ru_subtitle || "",
        edit_duration: effectiveEditDur,
        trim_in: trimIn,
        takes,
      };
    });

    // 计算各分镜累计时间偏移（遵循 Smart Trim 裁切后的真实时长），用于对齐音轨位置
    const shotOffsetById = new Map();
    let accTime = 0;
    for (const cs of compiledShots) {
      shotOffsetById.set(cs.shot_id, accTime);
      accTime += Number(cs.edit_duration || 3.2);
    }

    const roomToneUrl = String(proj?.room_tone_r2_url || "").trim();
    const roomToneExtMatch = roomToneUrl.split("?")[0].match(/\.(mp3|wav|m4a|aac|ogg)$/i);
    const roomToneExt = roomToneExtMatch ? roomToneExtMatch[1].toLowerCase() : "mp3";

    const fcpConfig = {
      project_name: `${proj?.sku_id || "WS"}_${pid}_WangShu_FCP_Timeline`,
      sku_id: proj?.sku_id || "WS-LIP-001",
      fps,
      prefer_upscaled: preferUpscaled,
      lut_preset: proj?.lut_preset || "wangshu_3200k",
      exported_at: new Date().toISOString(),
      excluded_black_frames_count: excludedBlackFrames.length,
      standalone_live_clips_count: standaloneLiveShots.length,
      subtitles: customSubtitles.length > 0 ? customSubtitles : savedSubs,
      vi_layers: viLayers,
      room_tone: roomToneUrl
        ? {
            name: `${pid}_RoomTone`,
            r2_url: roomToneUrl,
            path: `media/${pid}_room_tone.${roomToneExt}`,
          }
        : null,
      audio_clips: audioJobs.map((aj, idx) => {
        const jParams = safeJsonParse(aj.params_json, {});
        const alignedAt = aj.shot_id && shotOffsetById.has(aj.shot_id) ? shotOffsetById.get(aj.shot_id) : idx * 3.2;
        return {
          job_id: aj.id,
          name: `${aj.shot_code || "Audio"}_${idx + 1}_${aj.engine.replace(":", "_")}`,
          r2_url: aj.output_r2_url,
          path: `media/${pid}_audio_${idx + 1}.mp3`,
          at: alignedAt,
          audio_offset_sec: Number(aj.audio_offset_sec ?? jParams.audio_offset_sec ?? 0),
          duration: Number(aj.actual_duration_sec || jParams.duration || 3.2),
          role: aj.engine.includes("sfx") ? "effects" : "dialogue",
        };
      }),
      shots: compiledShots,
    };

    const has4kUpscaled = compiledShots.some((s) =>
      (s.takes || []).some((tk) => Boolean(tk.upscaled_r2_url))
    );

    if (format === "xml") {
      const xml = buildFcpxmlXml(fcpConfig);
      return new Response(xml, {
        status: 200,
        headers: {
          "Content-Type": "application/xml; charset=utf-8",
          "Content-Disposition": `attachment; filename="${pid}_WangShu_FCP.fcpxml"`,
          ...corsHeaders,
        },
      });
    }
    const mediaManifest = collectFcpxmlMediaManifest(fcpConfig);
    const syncScriptSh = buildMediaSyncScript(fcpConfig, mediaManifest);
    return jResp({
      ok: true,
      config: fcpConfig,
      media_manifest: mediaManifest,
      has_4k_upscaled: has4kUpscaled,
      sync_script_sh: syncScriptSh,
    });
  }

  // ==================== v4.6 活体品牌数字知识库 & 团队 AI (MCP / API Key) 管理接口 ====================

  if (route === "/mcp/info" && request.method === "GET") {
    const info = await buildMcpCallerInfo(env, user, url.origin);
    return jResp(info);
  }

  if (route === "/brand/bible" && request.method === "GET") {
    const skuId = (url.searchParams.get("sku_id") || "").trim();
    const bundle = await compileBrandBibleBundle(env, { skuId, user });
    return jResp({ ok: true, ...bundle });
  }

  if (route === "/knowledge" && request.method === "GET") {
    const items = await listBrandKnowledge(env, {
      category: url.searchParams.get("category") || "",
      skuId: url.searchParams.get("sku_id") || "",
      status: url.searchParams.get("status") || "",
      governanceTier: url.searchParams.get("governance_tier") || "",
      q: url.searchParams.get("q") || "",
      pendingOnly: url.searchParams.get("pending_only") === "1",
      includeArchived: url.searchParams.get("include_archived") === "1",
      limit: Number(url.searchParams.get("limit") || 120),
      user,
    });
    return jResp({
      ok: true,
      categories: KNOWLEDGE_CATEGORIES,
      is_admin: isStudioAdmin(user, env),
      count: items.length,
      items,
    });
  }

  const knowledgeRevMatch = route.match(/^\/knowledge\/([^/]+)\/revisions$/);
  if (knowledgeRevMatch && request.method === "GET") {
    const kid = decodeURIComponent(knowledgeRevMatch[1]);
    const item = await getBrandKnowledgeById(env, kid);
    if (!item) return jResp({ ok: false, error: `未找到知识条目：${kid}` }, 404);
    const revisions = await getBrandKnowledgeRevisions(env, kid);
    return jResp({ ok: true, item, revisions });
  }

  if (route === "/knowledge/upsert" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    try {
      const res = await upsertBrandKnowledge(env, user, body);
      return jResp({ ok: true, ...res });
    } catch (err) {
      return jResp({ ok: false, error: err.message || "保存品牌知识失败" }, 400);
    }
  }

  if (route === "/knowledge/review" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    try {
      const item = await reviewBrandKnowledgeProposal(env, user, {
        id: body.id || body.knowledge_id,
        decision: body.decision || body.action,
        review_note: body.review_note || body.note || "",
      });
      return jResp({ ok: true, item });
    } catch (err) {
      const status = /主理人/.test(err.message || "") ? 403 : 400;
      return jResp({ ok: false, error: err.message || "审批操作失败" }, status);
    }
  }

  if (route === "/knowledge/rollback" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    try {
      const item = await rollbackBrandKnowledge(env, user, {
        id: body.id || body.knowledge_id,
        target_version: body.target_version,
        change_note: body.change_note || body.note || "",
      });
      return jResp({ ok: true, item });
    } catch (err) {
      const status = /主理人/.test(err.message || "") ? 403 : 400;
      return jResp({ ok: false, error: err.message || "版本回滚失败" }, status);
    }
  }

  if (route === "/knowledge" && request.method === "DELETE") {
    const body = await request.json().catch(() => ({}));
    const id = url.searchParams.get("id") || body.id || "";
    try {
      const out = await archiveBrandKnowledge(env, user, { id, reason: body.reason || "" });
      return jResp(out);
    } catch (err) {
      const status = /主理人/.test(err.message || "") ? 403 : 400;
      return jResp({ ok: false, error: err.message || "归档知识条目失败" }, status);
    }
  }

  if (route === "/keys" && request.method === "GET") {
    const admin = isStudioAdmin(user, env);
    if (!admin) {
      return jResp({
        ok: true,
        is_admin: false,
        keys: [],
        recent_logs: [],
        role_presets: ROLE_PRESET_META,
        scopes_catalog: ALL_API_SCOPES,
      });
    }
    const data = await listTeamApiKeys(env, { includeLogs: true });
    return jResp({ ok: true, is_admin: true, ...data });
  }

  if (route === "/keys" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    try {
      const created = await createTeamApiKey(env, user, body);
      return jResp({ ok: true, key: created });
    } catch (err) {
      const status = /主理人/.test(err.message || "") ? 403 : 400;
      return jResp({ ok: false, error: err.message || "签发团队 API Key 失败" }, status);
    }
  }

  const keyRevokeMatch = route.match(/^\/keys\/([^/]+)\/revoke$/);
  if (keyRevokeMatch && request.method === "POST") {
    const kid = decodeURIComponent(keyRevokeMatch[1]);
    try {
      const res = await revokeTeamApiKey(env, user, kid);
      return jResp(res);
    } catch (err) {
      const status = /主理人/.test(err.message || "") ? 403 : 400;
      return jResp({ ok: false, error: err.message || "吊销密钥失败" }, status);
    }
  }

  const keyPatchMatch = route.match(/^\/keys\/([^/]+)$/);
  if (keyPatchMatch && request.method === "PATCH") {
    const kid = decodeURIComponent(keyPatchMatch[1]);
    const body = await request.json().catch(() => ({}));
    try {
      const updated = await updateTeamApiKey(env, user, kid, body);
      return jResp({ ok: true, key: updated });
    } catch (err) {
      const status = /主理人/.test(err.message || "") ? 403 : 400;
      return jResp({ ok: false, error: err.message || "更新密钥配置失败" }, status);
    }
  }

  return jResp({ ok: false, error: `未知 API 路由: ${route}` }, 404);
}

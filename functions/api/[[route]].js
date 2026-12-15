/**
 * 望舒 (WangShu) Creative OS v3.0 — Cloudflare Pages Functions 统一后端路由入口
 * 路由前缀：/api/*
 *
 * v3.0 核心能力：
 *  1. 基础用户名 + 密码鉴权（WebCrypto HMAC-SHA256 Token，不使用 Cloudflare Access）
 *  2. 以 SKU 为单位的数字孪生档案（物理规格、色号、母版白底图、手持比例图、透明品牌 VI）
 *  3. 同一 SKU 下的「平面广告工坊 (image)」与「视频广告工坊 (video)」双轨企划及动态 N 镜/版位管理
 *  4. 可插拔多 AI 引擎网关（Flux Kontext 单/多图融合、抠透明底、高清放大、Runway Gen-4.5/Turbo/Aleph2、Kling 3.0 Pro、Veo 3.1、ElevenLabs 俄语配音与拟音）
 *  5. Notion 6 大数据源双向同步 + R2 全桶扫描、三态对账与孤儿资产一键认领
 *  6. 平面海报品牌透明 VI 落版归档 + Final Cut Pro v1.10 (.fcpxml) 多轨（视频/字幕/透明金标/配音）工程导出
 */

import {
  CORS_HEADERS,
  jsonResp,
  issueToken,
  verifyAuth,
  getUsersMap,
  hasEnvKey,
  getCloudStatus,
} from "../../server/auth.js";
import {
  evaluateBrandCi,
  compileCreativePrompt,
  generateSkuCreativePlan,
} from "../../server/guardrails.js";
import {
  getR2PublicBase,
  archiveRemoteToR2,
  uploadBytesToR2,
  upsertR2IndexRow,
  reconcileAndIndexR2,
  queryR2Explorer,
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
import { buildFcpxmlXml } from "../../server/fcpxml_builder.js";
import { findProvider, getProvidersCatalog } from "../../server/providers/registry.js";

function parseDataUrlBytes(dataUrl) {
  const [meta, b64] = String(dataUrl || "").split(",");
  if (!meta || !b64) throw new Error("无效的 Base64 Data URL");
  const mimeMatch = meta.match(/data:([^;]+);/);
  const contentType = mimeMatch ? mimeMatch[1] : "image/jpeg";
  let ext = "jpg";
  if (contentType.includes("png")) ext = "png";
  else if (contentType.includes("webp")) ext = "webp";
  else if (contentType.includes("mp4")) ext = "mp4";
  else if (contentType.includes("quicktime")) ext = "mov";
  else if (contentType.includes("mpeg") || contentType.includes("mp3")) ext = "mp3";
  else if (contentType.includes("wav")) ext = "wav";

  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { bytes, contentType, ext };
}

async function triggerWaitingChildrenForAnchor(env, anchorJobId, anchorR2Url, anchorVariantId) {
  const waiting =
    (
      await env.DB.prepare("SELECT * FROM jobs WHERE status='WAITING_ANCHOR' AND source_variant_id=?")
        .bind(anchorJobId)
        .all()
    ).results || [];
  const now = new Date().toISOString();
  for (const child of waiting) {
    try {
      const params = JSON.parse(child.params_json || "{}");
      const provider = findProvider(child.engine) || findProvider("fal:flux-kontext");
      const extraRefs = Array.isArray(params.extra_ref_urls) ? params.extra_ref_urls : [];
      const imageUrls = [anchorR2Url, ...extraRefs.filter((u) => u && u !== anchorR2Url)];
      const chosenProvider =
        imageUrls.length > 1 && provider.id === "fal:flux-kontext"
          ? findProvider("fal:flux-kontext-multi") || provider
          : provider;

      const sub = await chosenProvider.submit(env, {
        prompt: child.prompt,
        imageUrl: anchorR2Url,
        imageUrls,
        aspectRatio: params.aspect_ratio || "9:16",
      });
      await env.DB.prepare(
        `UPDATE jobs SET status='QUEUED', engine=?, source_variant_id=?, external_id=?, status_url=?, response_url=?, updated_at=? WHERE id=?`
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
    } catch (e) {
      await env.DB.prepare("UPDATE jobs SET status='FAILED', error_msg=?, updated_at=? WHERE id=?")
        .bind(`树状接力提交失败: ${e.message}`, now, child.id)
        .run();
    }
  }
  return waiting.length;
}

async function pollSingleJob(env, job) {
  const now = new Date().toISOString();
  const provider = findProvider(job.engine);
  if (!provider) return job;

  const res = await provider.poll(env, job);
  if (res.status === "SUCCEEDED") {
    const params = JSON.parse(job.params_json || "{}");
    const proj = await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(job.project_id).first();
    const skuId = params.sku_id || proj?.sku_id || "WS-LIP-001";
    const isImage = provider.mediaOutput === "image" || provider.mediaOutput === "transparent_png";
    const isVideo = provider.mediaOutput === "video";

    const folderPrefix = isImage
      ? proj?.campaign_type === "image"
        ? `sku/${skuId}/ad_images/${job.project_id}`
        : `drafts/continuity_masters/${job.project_id}`
      : isVideo
      ? `drafts/videos/${skuId}/${job.project_id}`
      : `finals/audio/${skuId}/${job.project_id}`;

    const r2Url = res.remoteUrl
      ? await archiveRemoteToR2(env, res.remoteUrl, folderPrefix, res.ext || "png", res.contentType || "image/png", {
          skuId,
          projectId: job.project_id,
          notes: `${job.project_id} · ${job.shot_code} (${provider.name})`,
        })
      : job.output_r2_url;

    let varId = job.result_variant_id || "";
    if (isImage && r2Url) {
      const maxRow = await env.DB.prepare("SELECT COALESCE(MAX(version), 0) AS mv FROM variants WHERE shot_id=?")
        .bind(job.shot_id)
        .first();
      const nextVer = Number(maxRow?.mv || 0) + 1;
      varId = `var_${crypto.randomUUID().slice(0, 10)}`;
      const notionId = await upsertAssetToNotion(env, {
        title: `[${skuId}] ${job.project_id}_${job.shot_code}_v${nextVer} · ${provider.badge}`,
        r2Url,
        assetType: "视频首帧",
        statusName: "待筛选",
        modelName: provider.name,
        prompt: job.prompt,
        skuId,
        projectId: job.project_id,
      });

      await env.DB.prepare(
        `INSERT INTO variants (
           id, project_id, shot_id, shot_code, version, parent_variant_id, r2_url, prompt, tweak_note,
           engine, status, created_by, notion_asset_id, sku_id, media_type, aspect_ratio, ref_urls_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'candidate', ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          varId,
          job.project_id,
          job.shot_id,
          job.shot_code,
          nextVer,
          job.source_variant_id.startsWith("job_") ? "" : job.source_variant_id,
          r2Url,
          job.prompt,
          params.tweak_note || `${provider.name} 生成`,
          provider.id,
          job.created_by,
          notionId || "",
          skuId,
          provider.mediaOutput,
          params.aspect_ratio || proj?.aspect_ratio || "9:16",
          JSON.stringify(params.ref_urls || []),
          now
        )
        .run();
    } else if (isVideo && r2Url) {
      await upsertAssetToNotion(env, {
        title: `[${skuId}] ${job.project_id}_${job.shot_code} · ${provider.name}`,
        r2Url,
        assetType: "AI视频片段",
        statusName: "待筛选",
        modelName: provider.name,
        prompt: job.prompt,
        skuId,
        projectId: job.project_id,
      });
    }

    await env.DB.prepare(
      "UPDATE jobs SET status='SUCCEEDED', output_r2_url=?, result_variant_id=?, updated_at=? WHERE id=?"
    )
      .bind(r2Url, varId, now, job.id)
      .run();
    await env.DB.prepare("UPDATE projects SET updated_at=? WHERE id=?").bind(now, job.project_id).run();

    if (params.is_anchor && r2Url) {
      await triggerWaitingChildrenForAnchor(env, job.id, r2Url, varId);
    }

    return { ...job, status: "SUCCEEDED", output_r2_url: r2Url, result_variant_id: varId };
  }

  if (res.status === "FAILED") {
    await env.DB.prepare("UPDATE jobs SET status='FAILED', error_msg=?, updated_at=? WHERE id=?")
      .bind(res.errorMsg || "任务失败", now, job.id)
      .run();
    return { ...job, status: "FAILED", error_msg: res.errorMsg || "任务失败" };
  }

  if (res.status === "RUNNING" && job.status !== "RUNNING") {
    await env.DB.prepare("UPDATE jobs SET status='RUNNING', updated_at=? WHERE id=?").bind(now, job.id).run();
    return { ...job, status: "RUNNING" };
  }

  return job;
}

export async function onRequest(context) {
  const { request, env, params } = context;
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const route = "/" + (params.route ? params.route.join("/") : "");
  const url = new URL(request.url);

  // 0. 公开轻量探针（让前端在 *.pages.dev、自定义域名与 localhost wrangler pages dev 下自动识别云端 API 模式）
  if (route === "/health" && request.method === "GET") {
    return jsonResp({
      ok: true,
      mode: "cloudflare-pages-functions",
      version: "3.0.0",
      hasD1: Boolean(env.DB),
      hasR2: Boolean(env.ASSETS_BUCKET),
    });
  }

  // 0B. 同源 R2 媒体 CORS 安全代理（仅限望舒自有 R2 公开域名白名单，彻底解决浏览器 Canvas 合成海报/2x2 总图跨域限制）
  if (route === "/r2/proxy" && request.method === "GET") {
    const targetUrl = url.searchParams.get("url") || "";
    const allowedPrefix = getR2PublicBase(env) + "/";
    if (!targetUrl.startsWith(allowedPrefix)) {
      return jsonResp({ ok: false, error: "仅允许代理望舒官方 R2 存储桶资源" }, 403);
    }
    const r2Key = extractR2KeyFromUrl(env, targetUrl);
    if (env.ASSETS_BUCKET && r2Key) {
      const obj = await env.ASSETS_BUCKET.get(r2Key);
      if (obj) {
        return new Response(obj.body, {
          status: 200,
          headers: {
            "Content-Type": obj.httpMetadata?.contentType || "image/png",
            "Cache-Control": "public, max-age=86400",
            ...CORS_HEADERS,
          },
        });
      }
    }
    const upstream = await fetch(targetUrl);
    if (!upstream.ok) {
      return jsonResp({ ok: false, error: `R2 资源读取失败 (${upstream.status})` }, upstream.status);
    }
    return new Response(upstream.body, {
      status: 200,
      headers: {
        "Content-Type": upstream.headers.get("Content-Type") || "image/png",
        "Cache-Control": "public, max-age=86400",
        ...CORS_HEADERS,
      },
    });
  }

  // 1. 登录接口（用户名 + 密码，严禁使用 Cloudflare Access）
  if (route === "/auth/login" && request.method === "POST") {
    const { username, password } = await request.json();
    const users = getUsersMap(env);
    const u = users[(username || "").trim()];
    if (!u || u.pass !== password) {
      return jsonResp({ ok: false, error: "用户名或密码错误" }, 401);
    }
    const token = await issueToken(env, username.trim(), u.role);
    return jsonResp({ ok: true, token, user: { username: username.trim(), role: u.role } });
  }

  // 统一鉴权拦截
  const user = await verifyAuth(request, env);
  if (!user) {
    return jsonResp({ ok: false, error: "登录已过期或未授权，请重新登录" }, 401);
  }

  if (route === "/auth/me" && request.method === "GET") {
    return jsonResp({ ok: true, user, cloudStatus: getCloudStatus(env), providers: getProvidersCatalog(env) });
  }

  if (route === "/cloud/status" && request.method === "GET") {
    return jsonResp({ ok: true, cloudStatus: getCloudStatus(env), providers: getProvidersCatalog(env) });
  }

  if (route === "/providers/catalog" && request.method === "GET") {
    return jsonResp({ ok: true, providers: getProvidersCatalog(env) });
  }

  // 2. 全站工作台启动聚合接口（SKU + 参考资产 + 企划 + 分镜/版位 + 版本树 + 批注 + 任务 + 模特 + CI + 引擎目录）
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

    const [shots, variants, comments, jobs, models, ciReports, notionAssetCount, r2Count] = await Promise.all([
      env.DB.prepare("SELECT * FROM shots WHERE project_id=? ORDER BY sort_order ASC").bind(activeId).all().then((r) => r.results || []),
      env.DB.prepare("SELECT * FROM variants WHERE project_id=? ORDER BY version ASC").bind(activeId).all().then((r) => r.results || []),
      env.DB.prepare("SELECT * FROM comments WHERE project_id=? ORDER BY created_at ASC").bind(activeId).all().then((r) => r.results || []),
      env.DB.prepare("SELECT * FROM jobs ORDER BY created_at DESC LIMIT 80").all().then((r) => r.results || []),
      env.DB.prepare("SELECT * FROM signed_models ORDER BY code ASC").all().then((r) => r.results || []).catch(() => []),
      env.DB.prepare("SELECT * FROM ci_reports ORDER BY checked_at DESC LIMIT 20").all().then((r) => r.results || []).catch(() => []),
      env.DB.prepare("SELECT COUNT(*) AS c FROM notion_assets").first().then((r) => Number(r?.c || 0)).catch(() => 0),
      env.DB.prepare("SELECT COUNT(*) AS c FROM r2_objects").first().then((r) => Number(r?.c || 0)).catch(() => 0),
    ]);

    return jsonResp({
      ok: true,
      user,
      cloudStatus: getCloudStatus(env),
      providers: getProvidersCatalog(env),
      skus,
      skuAssets,
      activeSkuId,
      projects,
      activeProjectId: activeId,
      shots,
      variants,
      comments,
      jobs,
      models,
      ciReports,
      counts: { notionAssets: notionAssetCount, r2Objects: r2Count },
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
    const { sku_id = "WS-LIP-001", asset_role = "packshot", sub_key = "", title, usage_note = "", r2_url, data_url = "" } = await request.json();
    let finalR2Url = String(r2_url || "").trim();
    if (!finalR2Url && data_url) {
      const { bytes, contentType, ext } = parseDataUrlBytes(data_url);
      const uploaded = await uploadBytesToR2(env, bytes, `sku/${sku_id}/${asset_role}`, ext, contentType, {
        skuId: sku_id === "GLOBAL_VI" ? "" : sku_id,
        notes: `${sku_id} · ${title || asset_role}`,
      });
      finalR2Url = uploaded.r2Url;
    }
    if (!finalR2Url || !title) {
      return jsonResp({ ok: false, error: "请提供资产标题及 R2 URL（或直接上传图片文件）" }, 400);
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
    return jsonResp({ ok: true, id, r2_url: finalR2Url });
  }

  if (route === "/skus/assets" && request.method === "DELETE") {
    const id = url.searchParams.get("id") || "";
    if (!id) return jsonResp({ ok: false, error: "缺少 id" }, 400);
    await env.DB.prepare("DELETE FROM sku_assets WHERE id=?").bind(id).run();
    return jsonResp({ ok: true });
  }

  // 4. ==================== 广告企划（平面 image / 视频 video）与动态分镜/版位管理 ====================
  if (route === "/projects/upsert" && request.method === "POST") {
    const body = await request.json();
    const skuId = String(body.sku_id || "WS-LIP-001").trim().toUpperCase();
    const campaignType = body.campaign_type === "image" ? "image" : "video";
    const code = String(body.code || body.id || `${campaignType === "image" ? "IMG" : "VID"}-${Date.now().toString().slice(-5)}`).trim();
    const title = String(body.title || "").trim();
    if (!title) return jsonResp({ ok: false, error: "请填写企划或脚本标题" }, 400);

    const ciIssues = evaluateBrandCi(title, body.script_body || "", false);
    if (ciIssues.length > 0) {
      return jsonResp({ ok: false, error: `企划触发望舒品牌红线拦截：${ciIssues.join("；")}` }, 400);
    }

    const modelCode = ["EU-03", "EU-01", "AS-03"].includes(body.model_id) ? body.model_id : "EU-03";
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

    await env.DB.prepare(
      `INSERT OR REPLACE INTO projects (
         id, code, title, sku_id, campaign_type, aspect_ratio, model_id, model_name, model_ref_url,
         notion_page_id, status, sheet_r2_url, script_body, subtitles_json, vi_overlay_key, brief_json, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
          `INSERT OR REPLACE INTO shots (
             id, project_id, code, sort_order, title, lip_state, default_motion_prompt, edit_duration,
             include_product, product_ref_url, model_angle, aspect_ratio, ru_subtitle
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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

    return jsonResp({ ok: true, project: projectRow, shots: finalShots, notion_sync: notionSync });
  }

  if (route === "/assist/plan" && request.method === "POST") {
    const { sku_id = "WS-LIP-001", model_code = "EU-03", campaign_type = "video", theme = "", slot_count = 4, aspect_ratio = "9:16" } =
      await request.json();
    const skuRow = await env.DB.prepare("SELECT * FROM skus WHERE id=?").bind(sku_id).first();
    const plan = await generateSkuCreativePlan(env, {
      skuRow,
      modelCode: model_code,
      campaignType: campaign_type,
      theme,
      slotCount: slot_count,
      aspectRatio: aspect_ratio,
    });
    return jsonResp({ ok: true, ...plan });
  }

  if (route === "/shots/upsert" && request.method === "POST") {
    const body = await request.json();
    if (!body.project_id) return jsonResp({ ok: false, error: "缺少 project_id" }, 400);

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
      `INSERT OR REPLACE INTO shots (
         id, project_id, code, sort_order, title, lip_state, default_motion_prompt, edit_duration,
         include_product, product_ref_url, model_angle, aspect_ratio, ru_subtitle, locked_video_job_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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

    return jsonResp({ ok: true, shot: row });
  }

  if (route === "/shots/reorder" && request.method === "POST") {
    const { project_id, ordered_shot_ids = [] } = await request.json();
    if (!project_id || !Array.isArray(ordered_shot_ids)) {
      return jsonResp({ ok: false, error: "请传入 ordered_shot_ids 数组" }, 400);
    }
    for (let i = 0; i < ordered_shot_ids.length; i++) {
      await env.DB.prepare("UPDATE shots SET sort_order=? WHERE id=? AND project_id=?")
        .bind(i + 1, ordered_shot_ids[i], project_id)
        .run();
    }
    return jsonResp({ ok: true });
  }

  if (route === "/shots/delete" && request.method === "POST") {
    const { shot_id } = await request.json();
    if (!shot_id) return jsonResp({ ok: false, error: "缺少 shot_id" }, 400);
    await env.DB.prepare("DELETE FROM shots WHERE id=?").bind(shot_id).run();
    await env.DB.prepare("DELETE FROM variants WHERE shot_id=?").bind(shot_id).run();
    return jsonResp({ ok: true });
  }

  if (route === "/shots/lock-video" && request.method === "POST") {
    const { shot_id, job_id } = await request.json();
    if (!shot_id) return jsonResp({ ok: false, error: "缺少 shot_id" }, 400);
    await env.DB.prepare("UPDATE shots SET locked_video_job_id=? WHERE id=?").bind(job_id || "", shot_id).run();
    return jsonResp({ ok: true });
  }

  // 5. ==================== 版本选片状态流转与批注 ====================
  if (route === "/variants/status" && request.method === "POST") {
    const { variant_id, status } = await request.json();
    const target = await env.DB.prepare("SELECT * FROM variants WHERE id=?").bind(variant_id).first();
    if (!target) return jsonResp({ ok: false, error: "未找到该母板/广告图版本" }, 404);

    if (status === "locked") {
      await env.DB.prepare("UPDATE variants SET status='candidate', locked_by='' WHERE shot_id=? AND status='locked'")
        .bind(target.shot_id)
        .run();
      const notionId = await upsertAssetToNotion(env, {
        existingPageId: target.notion_asset_id || "",
        title: `[LOCKED] ${target.project_id}_${target.shot_code}_v${target.version} (by ${user.username})`,
        r2Url: target.r2_url,
        assetType: "视频首帧",
        statusName: "已入选",
        modelName: target.engine,
        prompt: target.prompt,
        skuId: target.sku_id || "WS-LIP-001",
        projectId: target.project_id,
      });
      await env.DB.prepare("UPDATE variants SET status='locked', locked_by=?, notion_asset_id=? WHERE id=?")
        .bind(user.username, notionId || target.notion_asset_id || "", variant_id)
        .run();
    } else {
      await env.DB.prepare(
        "UPDATE variants SET status=?, locked_by=CASE WHEN ?='locked' THEN locked_by ELSE '' END WHERE id=?"
      )
        .bind(status, status, variant_id)
        .run();
    }
    return jsonResp({ ok: true });
  }

  if (route === "/comments" && request.method === "POST") {
    const { variant_id, project_id, body } = await request.json();
    if (!body || !body.trim()) return jsonResp({ ok: false, error: "批注内容不能为空" }, 400);
    const item = {
      id: `cmt_${crypto.randomUUID().slice(0, 10)}`,
      variant_id,
      project_id,
      author: user.username,
      role: user.role,
      body: body.trim(),
      created_at: new Date().toISOString(),
    };
    await env.DB.prepare(
      "INSERT INTO comments (id, variant_id, project_id, author, role, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
    )
      .bind(item.id, item.variant_id, item.project_id, item.author, item.role, item.body, item.created_at)
      .run();
    return jsonResp({ ok: true, comment: item });
  }

  // 6. ==================== 统一可插拔多引擎 AI 创作接口 (/api/generate) ====================
  if (route === "/generate" && request.method === "POST") {
    const body = await request.json();
    const provider = findProvider(body.provider_id || "fal:flux-kontext");
    if (!provider) {
      return jsonResp({ ok: false, error: `未知的 AI 引擎: ${body.provider_id}` }, 400);
    }
    if (!hasEnvKey(env, provider.secretKey)) {
      return jsonResp(
        {
          ok: false,
          error: `服务端尚未配置 ${provider.secretKey} 密钥，请在 Cloudflare Pages Secrets 中添加后使用「${provider.name}」`,
        },
        500
      );
    }

    const proj = await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(body.project_id || "").first();
    const skuId = body.sku_id || proj?.sku_id || "WS-LIP-001";
    const skuRow = await env.DB.prepare("SELECT * FROM skus WHERE id=?").bind(skuId).first();
    const shotRow = body.shot_id ? await env.DB.prepare("SELECT * FROM shots WHERE id=?").bind(body.shot_id).first() : null;
    const baseVar = body.source_variant_id
      ? await env.DB.prepare("SELECT * FROM variants WHERE id=?").bind(body.source_variant_id).first()
      : null;

    const modelCode = body.model_code || proj?.model_id || "EU-03";
    const includeProduct = Boolean(body.include_product ?? shotRow?.include_product);
    const rawPrompt = String(body.prompt || "").trim();

    if (provider.mediaOutput !== "transparent_png" && !rawPrompt) {
      return jsonResp({ ok: false, error: "请输入提示词或配音文本" }, 400);
    }

    const ciIssues = evaluateBrandCi("AI生成请求", rawPrompt, false);
    if (ciIssues.length > 0) {
      return jsonResp({ ok: false, error: `提示词触发望舒品牌红线拦截：${ciIssues.join("；")}` }, 400);
    }

    // 组装参考图列表
    let refUrls = Array.isArray(body.image_urls) ? body.image_urls.filter(Boolean) : [];
    if (refUrls.length === 0 && baseVar?.r2_url) refUrls.push(baseVar.r2_url);
    if (includeProduct && shotRow?.product_ref_url && !refUrls.includes(shotRow.product_ref_url) && provider.maxRefImages > 1) {
      refUrls.push(shotRow.product_ref_url);
    }
    if (refUrls.length === 0 && proj?.model_ref_url && provider.maxRefImages > 0) {
      refUrls.push(proj.model_ref_url);
    }

    const finalPrompt =
      provider.mediaOutput === "image" && body.auto_compile !== false
        ? compileCreativePrompt({
            rawPrompt,
            modelCode,
            skuRow,
            includeProduct,
            shadeText: shotRow?.lip_state || "",
            basePrompt: body.keep_base_context && baseVar ? baseVar.prompt : "",
          })
        : rawPrompt;

    const count = Math.min(Math.max(Number(body.count) || 1, 1), 4);
    const aspectRatio = body.aspect_ratio || shotRow?.aspect_ratio || proj?.aspect_ratio || "9:16";
    const now = new Date().toISOString();
    const jobIds = [];

    for (let i = 0; i < count; i++) {
      const sub = await provider.submit(env, {
        prompt: finalPrompt,
        imageUrl: refUrls[0] || "",
        imageUrls: refUrls,
        endImageUrl: body.end_image_url || "",
        sourceVideoUrl: body.source_video_url || "",
        aspectRatio,
        duration: body.duration || 5,
        generateAudio: Boolean(body.generate_audio),
        voiceId: body.voice_id || "",
        skuId,
        projectId: proj?.id || body.project_id || "ADHOC",
      });

      const jobId = `job_${crypto.randomUUID().slice(0, 10)}`;
      const jobType =
        provider.mediaOutput === "video"
          ? provider.capability === "video.v2v"
            ? "runway_aleph2"
            : "video_i2v"
          : provider.mediaOutput === "audio"
          ? "audio_gen"
          : "image_gen";

      const isSyncDone = sub.mode === "sync_done";
      await env.DB.prepare(
        `INSERT INTO jobs (
           id, project_id, shot_id, shot_code, source_variant_id, job_type, engine,
           external_id, status_url, response_url, prompt, params_json, status, output_r2_url,
           created_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
          JSON.stringify({
            sku_id: skuId,
            tweak_note: body.tweak_note || rawPrompt.slice(0, 90),
            aspect_ratio: aspectRatio,
            duration: body.duration || 5,
            ref_urls: refUrls,
            end_image_url: body.end_image_url || "",
            source_video_url: body.source_video_url || "",
          }),
          isSyncDone ? "SUCCEEDED" : "QUEUED",
          sub.r2Url || "",
          user.username,
          now,
          now
        )
        .run();
      jobIds.push(jobId);
    }

    return jsonResp({ ok: true, provider: provider.id, job_ids: jobIds, compiled_prompt: finalPrompt });
  }

  // 兼容保留 v2.0 /api/tweak（自动接入 v3.0 护栏编译器与多引擎）
  if (route === "/tweak" && request.method === "POST") {
    const { variant_id, instruction, count = 1, aspect_ratio = "9:16", provider_id = "fal:flux-kontext", extra_ref_urls = [] } =
      await request.json();
    const baseVar = await env.DB.prepare("SELECT * FROM variants WHERE id=?").bind(variant_id).first();
    if (!baseVar) return jsonResp({ ok: false, error: "基准母板不存在" }, 404);

    const refUrls = [baseVar.r2_url, ...(Array.isArray(extra_ref_urls) ? extra_ref_urls.filter(Boolean) : [])];
    const chosenId = refUrls.length > 1 && provider_id === "fal:flux-kontext" ? "fal:flux-kontext-multi" : provider_id;
    const provider = findProvider(chosenId) || findProvider("fal:flux-kontext");
    if (!hasEnvKey(env, provider.secretKey)) {
      return jsonResp({ ok: false, error: `服务端尚未配置 ${provider.secretKey} Secret` }, 500);
    }

    const proj = await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(baseVar.project_id).first();
    const skuId = baseVar.sku_id || proj?.sku_id || "WS-LIP-001";
    const skuRow = await env.DB.prepare("SELECT * FROM skus WHERE id=?").bind(skuId).first();
    const shotRow = await env.DB.prepare("SELECT * FROM shots WHERE id=?").bind(baseVar.shot_id).first();

    const mergedPrompt = compileCreativePrompt({
      rawPrompt: instruction,
      modelCode: proj?.model_id || "EU-03",
      skuRow,
      includeProduct: Boolean(shotRow?.include_product) || refUrls.length > 1,
      basePrompt: baseVar.prompt,
    });

    const n = Math.min(Math.max(Number(count) || 1, 1), 4);
    const createdJobs = [];
    const now = new Date().toISOString();

    for (let i = 0; i < n; i++) {
      const q = await provider.submit(env, {
        prompt: mergedPrompt,
        imageUrl: baseVar.r2_url,
        imageUrls: refUrls,
        aspectRatio: aspect_ratio,
      });
      const jobId = `job_${crypto.randomUUID().slice(0, 10)}`;
      await env.DB.prepare(
        `INSERT INTO jobs (id, project_id, shot_id, shot_code, source_variant_id, job_type, engine, external_id, status_url, response_url, prompt, params_json, status, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'image_tweak', ?, ?, ?, ?, ?, ?, 'QUEUED', ?, ?, ?)`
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
          JSON.stringify({ sku_id: skuId, tweak_note: instruction.trim(), batch_index: i + 1, aspect_ratio, ref_urls: refUrls }),
          user.username,
          now,
          now
        )
        .run();
      createdJobs.push(jobId);
    }
    return jsonResp({ ok: true, job_ids: createdJobs });
  }

  // 兼容升级 v2.0 /api/video（支持 Runway 全系 + Kling 3.0 Pro + Veo 3.1 Fast）
  if (route === "/video" && request.method === "POST") {
    const {
      variant_id,
      model = "runway:gen4.5",
      motion_prompt,
      duration = 5,
      ratio = "9:16",
      source_video_url = "",
      end_image_url = "",
      generate_audio = false,
    } = await request.json();

    const baseVar = await env.DB.prepare("SELECT * FROM variants WHERE id=?").bind(variant_id).first();
    if (!baseVar) return jsonResp({ ok: false, error: "母板不存在" }, 404);

    const provider = findProvider(model);
    if (!provider) return jsonResp({ ok: false, error: `不支持的视频引擎: ${model}` }, 400);
    if (!hasEnvKey(env, provider.secretKey)) {
      return jsonResp({ ok: false, error: `服务端尚未配置 ${provider.secretKey} Secret，请在 Cloudflare Pages 密钥中添加` }, 500);
    }

    const sub = await provider.submit(env, {
      prompt: motion_prompt || "",
      imageUrl: baseVar.r2_url,
      imageUrls: [baseVar.r2_url],
      endImageUrl: end_image_url,
      sourceVideoUrl: source_video_url,
      duration,
      aspectRatio: ratio,
      generateAudio: generate_audio,
    });

    const now = new Date().toISOString();
    const jobId = `job_${crypto.randomUUID().slice(0, 10)}`;
    await env.DB.prepare(
      `INSERT INTO jobs (id, project_id, shot_id, shot_code, source_variant_id, job_type, engine, external_id, status_url, response_url, prompt, params_json, status, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'QUEUED', ?, ?, ?)`
    )
      .bind(
        jobId,
        baseVar.project_id,
        baseVar.shot_id,
        baseVar.shot_code,
        baseVar.id,
        provider.capability === "video.v2v" ? "runway_aleph2" : "runway_i2v",
        provider.id,
        sub.externalId || "",
        sub.statusUrl || "",
        sub.responseUrl || "",
        motion_prompt || "",
        JSON.stringify({ sku_id: baseVar.sku_id || "WS-LIP-001", duration, ratio, source_video_url, end_image_url }),
        user.username,
        now,
        now
      )
      .run();
    return jsonResp({ ok: true, job_id: jobId, external_id: sub.externalId });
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
      updated.push(await pollSingleJob(env, j));
    }
    return jsonResp({ ok: true, checked: updated.length, updated });
  }

  // 8. 批量连续性母板 / 平面组图生成器（支持单图树状锚定 + SKU 产品参考多图融合）
  if (route === "/projects/batch-generate" && request.method === "POST") {
    if (!env.FAL_KEY) {
      return jsonResp({ ok: false, error: "服务端尚未配置 FAL_KEY Secret，请先添加到 Cloudflare Pages 密钥" }, 500);
    }
    const {
      project_id,
      sku_id = "",
      model_code = "EU-03",
      model_angle = "02_3quarter_left",
      anchor_mode = "chained",
      base_variant_id = "",
      variants_per_shot = 1,
      aspect_ratio = "9:16",
      shots: reqShots = [],
    } = await request.json();

    if (!project_id || !Array.isArray(reqShots) || reqShots.length === 0) {
      return jsonResp({ ok: false, error: "请提供 project_id 及至少一个镜头/版位提示词" }, 400);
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
      const mRow = await env.DB.prepare("SELECT * FROM signed_models WHERE code=?").bind(model_code).first();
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
      return jsonResp({ ok: false, error: "未找到可用模特基准图 R2 URL" }, 400);
    }

    const perShot = Math.min(Math.max(Number(variants_per_shot) || 1, 1), 4);
    const now = new Date().toISOString();
    const submittedJobIds = [];
    const waitingJobIds = [];
    let anchorJobId = null;

    for (let sIdx = 0; sIdx < reqShots.length; sIdx++) {
      const sh = reqShots[sIdx];
      const shotCode = sh.code || `M-${String.fromCharCode(65 + sIdx)}`;
      const shotId = sh.shot_id || `${project_id}_${shotCode}`;
      const includeProd = Boolean(sh.include_product);
      const prodRefUrl = String(sh.product_ref_url || "").trim();

      const fullPrompt = compileCreativePrompt({
        rawPrompt: sh.prompt || "",
        modelCode: model_code,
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

        if (shouldDeferToAnchor) {
          await env.DB.prepare(
            `INSERT INTO jobs (id, project_id, shot_id, shot_code, source_variant_id, job_type, engine, external_id, status_url, response_url, prompt, params_json, status, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'batch_master', ?, '', '', '', ?, ?, 'WAITING_ANCHOR', ?, ?, ?)`
          )
            .bind(
              jobId,
              project_id,
              shotId,
              shotCode,
              anchorJobId,
              extraRefUrls.length > 0 ? "fal:flux-kontext-multi" : "fal:flux-kontext",
              fullPrompt,
              JSON.stringify({
                sku_id: resolvedSkuId,
                tweak_note: `树状锚定接力生成 #${k + 1}`,
                aspect_ratio: sh.aspect_ratio || aspect_ratio,
                is_anchor: false,
                extra_ref_urls: extraRefUrls,
              }),
              user.username,
              now,
              now
            )
            .run();
          waitingJobIds.push(jobId);
        } else {
          const refUrls = [baseImageUrl, ...extraRefUrls.filter((u) => u !== baseImageUrl)];
          const provider = refUrls.length > 1 ? findProvider("fal:flux-kontext-multi") : findProvider("fal:flux-kontext");
          const q = await provider.submit(env, {
            prompt: fullPrompt,
            imageUrl: baseImageUrl,
            imageUrls: refUrls,
            aspectRatio: sh.aspect_ratio || aspect_ratio,
          });
          await env.DB.prepare(
            `INSERT INTO jobs (id, project_id, shot_id, shot_code, source_variant_id, job_type, engine, external_id, status_url, response_url, prompt, params_json, status, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'batch_master', ?, ?, ?, ?, ?, ?, 'QUEUED', ?, ?, ?)`
          )
            .bind(
              jobId,
              project_id,
              shotId,
              shotCode,
              baseSourceId || model_code,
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
              }),
              user.username,
              now,
              now
            )
            .run();
          submittedJobIds.push(jobId);
        }
      }
    }

    return jsonResp({
      ok: true,
      anchor_mode,
      submitted_count: submittedJobIds.length,
      waiting_anchor_count: waitingJobIds.length,
      submitted_job_ids: submittedJobIds,
      waiting_job_ids: waitingJobIds,
    });
  }

  // 9. 平面海报高定 VI 落版合成直传 R2 + 版本树入库 + Notion 同步
  if (route === "/images/upload-composited" && request.method === "POST") {
    const { project_id, shot_id, sku_id = "WS-LIP-001", source_variant_id = "", data_url, note = "品牌 VI 落版海报", lock_now = true } =
      await request.json();
    if (!project_id || !shot_id || !data_url) {
      return jsonResp({ ok: false, error: "缺少 project_id / shot_id / data_url" }, 400);
    }
    const { bytes, contentType, ext } = parseDataUrlBytes(data_url);
    const { r2Url } = await uploadBytesToR2(env, bytes, `finals/images/${sku_id}/${project_id}`, ext, contentType, {
      skuId: sku_id,
      projectId: project_id,
      notes: note,
    });

    const shotRow = await env.DB.prepare("SELECT * FROM shots WHERE id=?").bind(shot_id).first();
    const maxRow = await env.DB.prepare("SELECT COALESCE(MAX(version), 0) AS mv FROM variants WHERE shot_id=?")
      .bind(shot_id)
      .first();
    const nextVer = Number(maxRow?.mv || 0) + 1;
    const varId = `var_${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();

    if (lock_now) {
      await env.DB.prepare("UPDATE variants SET status='candidate', locked_by='' WHERE shot_id=? AND status='locked'")
        .bind(shot_id)
        .run();
    }

    const notionId = await upsertAssetToNotion(env, {
      title: `[${sku_id}] ${project_id}_${shotRow?.code || "KV"}_v${nextVer} · 品牌VI落版成图`,
      r2Url,
      assetType: "视频首帧",
      statusName: lock_now ? "已入选" : "待筛选",
      modelName: "WangShu Brand VI Poster Compositor",
      prompt: note,
      skuId: sku_id,
      projectId: project_id,
    });

    await env.DB.prepare(
      `INSERT INTO variants (
         id, project_id, shot_id, shot_code, version, parent_variant_id, r2_url, prompt, tweak_note,
         engine, status, created_by, locked_by, notion_asset_id, sku_id, media_type, aspect_ratio, ref_urls_json, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'wangshu:vi-compositor', ?, ?, ?, ?, ?, 'composited_ad', ?, '[]', ?)`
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
        lock_now ? "locked" : "candidate",
        user.username,
        lock_now ? user.username : "",
        notionId || "",
        sku_id,
        shotRow?.aspect_ratio || "4:5",
        now
      )
      .run();

    return jsonResp({ ok: true, variant_id: varId, r2_url: r2Url });
  }

  // 10. 2×2 / 多格审片总图上传 R2
  if (route === "/projects/upload-sheet" && request.method === "POST") {
    const { project_id, data_url, sync_notion = true } = await request.json();
    if (!project_id || !data_url || !data_url.startsWith("data:image/")) {
      return jsonResp({ ok: false, error: "无效的审片总图数据" }, 400);
    }
    const proj = await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(project_id).first();
    const skuId = proj?.sku_id || "WS-LIP-001";
    const { bytes, contentType, ext } = parseDataUrlBytes(data_url);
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
    return jsonResp({ ok: true, sheet_r2_url: r2Url, notion_asset_id: notionAssetId });
  }

  // 11. ==================== 全域资产总览 (Notion 6 大库 × R2 全桶浏览器) ====================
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

    return jsonResp({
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
    return jsonResp({ ok: true, ...data });
  }

  if (route === "/r2/reindex" && request.method === "POST") {
    const { prefix = "" } = await request.json().catch(() => ({}));
    const scanReport = await reconcileAndIndexR2(env, prefix);
    const explorer = await queryR2Explorer(env, { prefix });
    return jsonResp({ ok: true, scanReport, ...explorer });
  }

  if (route === "/r2/upload" && request.method === "POST") {
    const { data_url, filename = "asset", folder = "sku/WS-LIP-001/uploads", sku_id = "WS-LIP-001", project_id = "", title = "", asset_role = "", sync_notion = true } =
      await request.json();
    if (!data_url) return jsonResp({ ok: false, error: "请选择要上传的文件" }, 400);
    const { bytes, contentType, ext } = parseDataUrlBytes(data_url);
    const stem = filename.replace(/\.[^.]+$/, "");
    const { key, r2Url } = await uploadBytesToR2(env, bytes, folder, ext, contentType, {
      filenameStem: stem,
      skuId: sku_id === "ALL" ? "" : sku_id,
      projectId: project_id,
      notes: title || filename,
    });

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
        statusName: "待筛选",
        modelName: "Direct R2 Upload",
        prompt: `Uploaded by ${user.username} -> ${key}`,
        skuId: sku_id,
        projectId: project_id,
      });
    }
    return jsonResp({ ok: true, r2_key: key, r2_url: r2Url });
  }

  if (route === "/r2/claim" && request.method === "POST") {
    const { r2_key, r2_url, sku_id = "WS-LIP-001", project_id = "", bind_as_sku_asset = "", title = "", sync_notion = true } =
      await request.json();
    const resolvedKey = r2_key || extractR2KeyFromUrl(env, r2_url);
    if (!resolvedKey || !r2_url) return jsonResp({ ok: false, error: "缺少 r2_key 或 r2_url" }, 400);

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

    return jsonResp({ ok: true, notion_page_id: notionPageId });
  }

  // 12. ==================== Notion 6 大库全量双向同步 & 品牌合规 CI ====================
  if (route === "/notion/sync" && request.method === "POST") {
    if (!env.NOTION_TOKEN) {
      return jsonResp({ ok: false, error: "服务端尚未配置 NOTION_TOKEN Secret，请先添加到 Cloudflare Pages 密钥" }, 500);
    }
    const body = await request.json().catch(() => ({}));
    const scopes = Array.isArray(body.scopes) && body.scopes.length > 0
      ? body.scopes
      : ["models", "skus", "scripts", "assets", "refs", "worklogs", "docs"];

    const report = await syncAllFromNotion(env, scopes);
    await reconcileAndIndexR2(env, "");

    return jsonResp({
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
      const issues = evaluateBrandCi(body.title || "在线草稿", body.text || "");
      return jsonResp({
        ok: true,
        mode: "text",
        passed: issues.length === 0,
        issues,
        summary: issues.length === 0 ? `✅ CI PASS (${nowShort}) · 符合望舒品牌视觉红线` : `❌ CI FAIL (${nowShort}): ${issues.join("；")}`,
      });
    }

    if (!env.NOTION_TOKEN) {
      return jsonResp({ ok: false, error: "服务端尚未配置 NOTION_TOKEN Secret，无法读取 Notion 脚本库（可使用在线文本预检）" }, 500);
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
      const issues = evaluateBrandCi(title, pageText);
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

    return jsonResp({ ok: true, mode: "notion", checked_count: results.length, results });
  }

  // 13. 外部批量入库接口（兼容前端 JSON 弹窗导入直接落库 D1 + 常开 Mac 脚本推入）
  if (route === "/ingest" && request.method === "POST") {
    const { project, shots = [], variants = [] } = await request.json();
    const now = new Date().toISOString();
    if (project?.id) {
      await env.DB.prepare(
        `INSERT OR REPLACE INTO projects (id, code, title, sku_id, campaign_type, model_id, model_name, model_ref_url, notion_page_id, status, sheet_r2_url, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
        `INSERT OR REPLACE INTO shots (id, project_id, code, sort_order, title, lip_state, default_motion_prompt, edit_duration)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(s.id, s.project_id, s.code, s.sort_order || 1, s.title, s.lip_state || "", s.default_motion_prompt || "", s.edit_duration || 3.5)
        .run();
    }
    for (const v of variants) {
      await env.DB.prepare(
        `INSERT OR REPLACE INTO variants (id, project_id, shot_id, shot_code, version, parent_variant_id, r2_url, prompt, tweak_note, engine, status, created_by, sku_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          v.id || `var_${crypto.randomUUID().slice(0, 10)}`,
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
    return jsonResp({ ok: true, ingested_variants: variants.length });
  }

  // 14. 增强版 Final Cut Pro 原生 .fcpxml (v1.10) 多轨工程导出
  if (route === "/export-fcpxml" && (request.method === "GET" || request.method === "POST")) {
    let pid = url.searchParams.get("project_id") || "B02-B2_v3";
    let format = url.searchParams.get("format") || "json";
    let customSubtitles = [];
    let fps = 24;
    let trimIn = 0.45;
    let includeViLogo = true;

    if (request.method === "POST") {
      const body = await request.json();
      pid = body.project_id || pid;
      format = body.format || "xml";
      customSubtitles = Array.isArray(body.subtitles) ? body.subtitles : [];
      fps = Number(body.fps || 24);
      trimIn = Number(body.trim_in ?? 0.45);
      if (body.include_vi_logo !== undefined) includeViLogo = Boolean(body.include_vi_logo);
    }

    const proj = await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(pid).first();
    const shots = (
      await env.DB.prepare("SELECT * FROM shots WHERE project_id=? ORDER BY sort_order ASC").bind(pid).all()
    ).results || [];
    const allJobs = (
      await env.DB.prepare(
        "SELECT * FROM jobs WHERE project_id=? AND status='SUCCEEDED' AND output_r2_url != '' ORDER BY created_at DESC"
      )
        .bind(pid)
        .all()
    ).results || [];

    const videoJobs = allJobs.filter(
      (j) => j.job_type.startsWith("runway") || j.job_type === "video_i2v" || j.output_r2_url.endsWith(".mp4")
    );
    const audioJobs = allJobs.filter((j) => j.job_type === "audio_gen" || j.output_r2_url.endsWith(".mp3"));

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

    const fcpConfig = {
      project_name: `${proj?.sku_id || "WS"}_${pid}_WangShu_FCP_Timeline`,
      sku_id: proj?.sku_id || "WS-LIP-001",
      fps,
      exported_at: new Date().toISOString(),
      subtitles: customSubtitles.length > 0 ? customSubtitles : savedSubs,
      vi_layers: viLayers,
      audio_clips: audioJobs.map((aj, idx) => ({
        name: `${aj.shot_code || "Audio"}_${idx + 1}_${aj.engine.replace(":", "_")}`,
        r2_url: aj.output_r2_url,
        path: `media/${pid}_audio_${idx + 1}.mp3`,
        at: idx * 3.2,
        duration: 3.2,
        role: aj.engine.includes("sfx") ? "effects" : "dialogue",
      })),
      shots: shots.map((s) => {
        const shotVideos = videoJobs.filter((j) => j.shot_id === s.id);
        // 若主理人指定了 locked_video_job_id，将其排在 <audition> 第一位作为 FCP 默认激活 Take
        shotVideos.sort((a, b) => {
          if (s.locked_video_job_id && a.id === s.locked_video_job_id) return -1;
          if (s.locked_video_job_id && b.id === s.locked_video_job_id) return 1;
          return 0;
        });
        const takes = shotVideos.map((j, idx) => ({
          job_id: j.id,
          is_primary: j.id === s.locked_video_job_id || idx === 0,
          name: `${s.code}_take${idx + 1}_${j.engine.replace(/[^a-zA-Z0-9._-]/g, "_")}`,
          r2_url: j.output_r2_url,
          path: `media/${pid}_${s.code}_take${idx + 1}.mp4`,
          source_duration: 5.0,
        }));
        return {
          shot_code: s.code,
          title: s.title,
          ru_subtitle: s.ru_subtitle || "",
          edit_duration: s.edit_duration || 3.2,
          trim_in: trimIn,
          takes,
        };
      }),
    };

    if (format === "xml") {
      const xml = buildFcpxmlXml(fcpConfig);
      return new Response(xml, {
        status: 200,
        headers: {
          "Content-Type": "application/xml; charset=utf-8",
          "Content-Disposition": `attachment; filename="${pid}_WangShu_FCP.fcpxml"`,
          ...CORS_HEADERS,
        },
      });
    }
    return jsonResp({ ok: true, config: fcpConfig });
  }

  return jsonResp({ ok: false, error: `未知 API 路由: ${route}` }, 404);
}

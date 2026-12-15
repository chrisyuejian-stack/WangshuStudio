/**
 * 望舒 (WangShu) 连续性审片微调与云端自动化工作台 (v2.0) — Cloudflare Pages Functions 统一后端路由
 * 路由前缀：/api/*
 * 全云端无 Mac mini 依赖能力：
 *  1. 用户名 + 密码登录鉴权（WebCrypto HMAC-SHA256 Token，无需 Cloudflare Access）
 *  2. D1 版本树、选片状态流转（candidate / needs_tweak / locked / rejected）、多人批注
 *  3. Notion 云端一键同步（同步签约数字模特库 + 脚本库 PR 到 D1，替代 sync_from_notion.py）
 *  4. 品牌合规 CI 巡检器（巡检 Notion「PR待审」并回写状态，也支持在线粘贴即时预检，替代 ci_runner.py）
 *  5. 云端批量连续性母板生成（树状锚定 M-A -> M-B/C/D 自动接力 + 并发批量出图，替代 gen_b02_b2_v3_step2_master.py）
 *  6. Flux Kontext 单图微调 + Runway (Gen-4.5 / Gen-4 Turbo / Aleph 2.0) 视频化任务提交与自动转存 R2
 *  7. 浏览器合成 2×2 审片总图直传 R2 + Notion 回写
 *  8. Final Cut Pro 原生 .fcpxml (v1.10) 直接下载导出（替代 export_fcpxml.py）
 */

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

const FORBIDDEN_WORDS = [
  "古装", "汉服", "发冠", "花钿", "影楼", "红灯笼", "亚克力", "未定稿纸盒", "100%不掉色", "治疗唇炎",
];
const NEGATION_PREFIXES = [
  "不使用", "不靠", "严禁", "无", "拒绝", "禁止", "非", "而非", "不要", "避免", "未出现",
];
const ELIMINATED_MODELS = ["EU-02", "AS-01", "AS-02"];

function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS },
  });
}

function b64urlEncode(bytes) {
  let str = "";
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) str += String.fromCharCode(arr[i]);
  return btoa(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function b64urlEncodeText(text) {
  return b64urlEncode(new TextEncoder().encode(text));
}

function b64urlDecodeText(b64url) {
  const padded = b64url.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64url.length + 3) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

async function hmacSign(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return b64urlEncode(sig);
}

async function issueToken(env, username, role) {
  const secret = env.AUTH_HMAC_SECRET || "wangshu-default-change-me-in-production";
  const payload = JSON.stringify({
    u: username,
    r: role,
    exp: Date.now() + 7 * 24 * 3600 * 1000,
  });
  const body = b64urlEncodeText(payload);
  const sig = await hmacSign(secret, body);
  return `${body}.${sig}`;
}

async function verifyAuth(request, env) {
  const hdr = request.headers.get("Authorization") || "";
  const token = hdr.startsWith("Bearer ") ? hdr.slice(7).trim() : "";
  if (!token || !token.includes(".")) return null;
  const [body, sig] = token.split(".");
  const secret = env.AUTH_HMAC_SECRET || "wangshu-default-change-me-in-production";
  const expected = await hmacSign(secret, body);
  if (sig !== expected) return null;
  try {
    const data = JSON.parse(b64urlDecodeText(body));
    if (!data.exp || Date.now() > data.exp) return null;
    return { username: data.u, role: data.r || "成员" };
  } catch {
    return null;
  }
}

function getUsersMap(env) {
  if (env.STUDIO_USERS_JSON) {
    try {
      return JSON.parse(env.STUDIO_USERS_JSON);
    } catch {}
  }
  return {
    chris: { pass: env.ADMIN_PASSWORD || "wangshu2026", role: "主理人" },
    director: { pass: env.DIRECTOR_PASSWORD || "mila2026", role: "视觉导演" },
    editor: { pass: env.EDITOR_PASSWORD || "fcp2026", role: "FCP后期" },
  };
}

function getCloudStatus(env) {
  return {
    hasD1: Boolean(env.DB),
    hasR2: Boolean(env.ASSETS_BUCKET),
    hasFalKey: Boolean(env.FAL_KEY && env.FAL_KEY.trim()),
    hasRunwayKey: Boolean(env.RUNWAYML_API_SECRET && env.RUNWAYML_API_SECRET.trim()),
    hasNotionToken: Boolean(env.NOTION_TOKEN && env.NOTION_TOKEN.trim()),
    r2PublicDomain: env.R2_PUBLIC_DOMAIN || "https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev",
  };
}

function xmlEscape(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function secToFcpTime(seconds, fps = 24) {
  const frames = Math.round(Number(seconds || 0) * fps);
  return frames <= 0 ? "0s" : `${frames * 100}/${fps * 100}s`;
}

function buildFcpxmlXml(cfg) {
  const projectName = cfg.project_name || "WangShu_Commercial_Edit";
  const fps = Number(cfg.fps || 24);
  const resources = [
    `    <format id="r_fmt" name="FFVideoFormatRateUndefined" frameDuration="100/${fps * 100}s" width="1080" height="1920" colorSpace="1-1-1 (Rec. 709)"/>`,
    `    <effect id="r_title" name="Basic Title" uid=".../Titles.localized/Bumper:Opener.localized/Basic Title.localized/Basic Title.moti"/>`,
  ];

  let assetCounter = 1;
  const pathToRid = new Map();
  const registerAsset = (srcPath, r2Url, fullDurSec = 5.0, hasVideo = 1, hasAudio = 0) => {
    const key = srcPath || r2Url;
    if (pathToRid.has(key)) return pathToRid.get(key);
    const rid = `r_a${assetCounter++}`;
    const filename = (srcPath || r2Url || `clip_${assetCounter}.mp4`).split("/").pop();
    const stem = filename.replace(/\.[^.]+$/, "");
    const fmtAttr = hasVideo ? ' format="r_fmt"' : "";
    // 使用相对 media/ 路径，同时在注释中保留 R2 原始下载直链，方便任意 Mac 下载后直接重连
    const mediaUri = `file://./media/${encodeURIComponent(filename)}`;
    if (r2Url) {
      resources.push(`    <!-- R2 Source: ${xmlEscape(r2Url)} -->`);
    }
    resources.push(
      `    <asset id="${rid}" name="${xmlEscape(stem)}" start="0s" duration="${secToFcpTime(fullDurSec, fps)}" hasVideo="${hasVideo}" hasAudio="${hasAudio}"${fmtAttr}><media-rep kind="original-media" src="${xmlEscape(mediaUri)}"/></asset>`
    );
    pathToRid.set(key, rid);
    return rid;
  };

  const spineItems = [];
  let timelineCursor = 0.0;
  const shots = cfg.shots || [];

  shots.forEach((shot, idx) => {
    const editDur = Number(shot.edit_duration || 3.2);
    const trimIn = Number(shot.trim_in ?? 0.45);
    const takes = shot.takes || [];
    const offsetStr = secToFcpTime(timelineCursor, fps);
    const editDurStr = secToFcpTime(editDur, fps);

    if (takes.length === 0) {
      // 无视频片段时用占位 Gap 保持时间轴节奏完整
      spineItems.push({
        open: `            <gap name="${xmlEscape(`${shot.shot_code}_Placeholder`)}" offset="${offsetStr}" start="0s" duration="${editDurStr}">`,
        close: `            </gap>`,
        start: 0.0,
      });
    } else if (takes.length === 1 || idx === 0) {
      const tk = takes[0];
      const rid = registerAsset(tk.path, tk.r2_url, Number(tk.source_duration || 5.0), 1, 0);
      spineItems.push({
        open: `            <asset-clip name="${xmlEscape(tk.name)}" ref="${rid}" offset="${offsetStr}" start="${secToFcpTime(trimIn, fps)}" duration="${editDurStr}" format="r_fmt">`,
        close: `            </asset-clip>`,
        start: trimIn,
      });
    } else {
      const aud = [`            <audition offset="${offsetStr}">`];
      takes.forEach((tk) => {
        const tkIn = Number(tk.trim_in ?? trimIn);
        const rid = registerAsset(tk.path, tk.r2_url, Number(tk.source_duration || 5.0), 1, 0);
        aud.push(
          `              <asset-clip name="${xmlEscape(tk.name)}" ref="${rid}" start="${secToFcpTime(tkIn, fps)}" duration="${editDurStr}" format="r_fmt"/>`
        );
      });
      aud.push(`            </audition>`);
      spineItems.push({ open: aud.join("\n"), close: "", start: 0.0 });
    }
    timelineCursor += editDur;
  });

  const anchorStart = spineItems[0]?.start || 0.0;
  const totalDur = timelineCursor || 10.0;
  const connected = [];

  (cfg.subtitles || []).forEach((sub, idx) => {
    const startSec = Number(sub.start || 0);
    const endSec = Number(sub.end || startSec + 2.5);
    const durSec = Math.max(0.5, endSec - startSec);
    const tsId = `ts_${idx + 1}`;
    connected.push(
      `              <title name="RU_Sub_${idx + 1}" lane="1" offset="${secToFcpTime(anchorStart + startSec, fps)}" ref="r_title" duration="${secToFcpTime(durSec, fps)}" start="3600s"><adjust-transform position="0 -38"/><text><text-style ref="${tsId}">${xmlEscape(sub.text)}</text-style></text><text-style-def id="${tsId}"><text-style font="Georgia" fontSize="42" fontColor="0.98 0.96 0.93 1" alignment="center"/></text-style-def></title>`
    );
  });

  const blocks = [];
  spineItems.forEach((sp, i) => {
    if (i === 0 && connected.length > 0 && sp.close) {
      blocks.push(sp.open, ...connected, sp.close);
    } else {
      blocks.push(sp.close ? `${sp.open}\n${sp.close}` : sp.open);
    }
  });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<!DOCTYPE fcpxml>",
    '<fcpxml version="1.10">',
    "  <resources>",
    ...resources,
    "  </resources>",
    "  <library>",
    `    <event name="${xmlEscape(projectName)}">`,
    `      <project name="${xmlEscape(projectName)}">`,
    `        <sequence format="r_fmt" duration="${secToFcpTime(totalDur, fps)}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">`,
    "          <spine>",
    ...blocks,
    "          </spine>",
    "        </sequence>",
    "      </project>",
    "    </event>",
    "  </library>",
    "</fcpxml>",
    "",
  ].join("\n");
}

async function archiveRemoteToR2(env, sourceUrl, keyPrefix, ext = "png", contentType = "image/png") {
  if (!env.ASSETS_BUCKET) return sourceUrl;
  const resp = await fetch(sourceUrl);
  if (!resp.ok) throw new Error(`拉取远端媒体失败: HTTP ${resp.status}`);
  const buf = await resp.arrayBuffer();
  const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 15);
  const rand = crypto.randomUUID().slice(0, 6);
  const key = `${keyPrefix.replace(/^\/|\/$/g, "")}/${ts}_${rand}.${ext}`;
  await env.ASSETS_BUCKET.put(key, buf, { httpMetadata: { contentType } });
  const pub = (env.R2_PUBLIC_DOMAIN || "").replace(/\/$/g, "");
  return `${pub}/${key}`;
}

async function uploadBytesToR2(env, bytes, keyPrefix, ext = "jpg", contentType = "image/jpeg") {
  if (!env.ASSETS_BUCKET) throw new Error("服务端未绑定 R2 存储桶 ASSETS_BUCKET");
  const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 15);
  const rand = crypto.randomUUID().slice(0, 6);
  const key = `${keyPrefix.replace(/^\/|\/$/g, "")}/${ts}_${rand}.${ext}`;
  await env.ASSETS_BUCKET.put(key, bytes, { httpMetadata: { contentType } });
  const pub = (env.R2_PUBLIC_DOMAIN || "").replace(/\/$/g, "");
  return `${pub}/${key}`;
}

async function notionFetch(env, path, method = "GET", bodyObj = null) {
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
    throw new Error(`Notion API ${method} ${path} 失败 (${resp.status}): ${txt.slice(0, 240)}`);
  }
  return resp.json();
}

async function syncAssetToNotion(env, { title, r2Url, assetType, statusName, modelName, prompt }) {
  if (!env.NOTION_TOKEN || !env.NOTION_ASSET_DS_ID) return null;
  try {
    const page = await notionFetch(env, "/pages", "POST", {
      parent: { data_source_id: env.NOTION_ASSET_DS_ID },
      cover: assetType === "视频首帧" ? { type: "external", external: { url: r2Url } } : undefined,
      properties: {
        "素材名称": { title: [{ text: { content: title } }] },
        "资产类型": { select: { name: assetType || "视频首帧" } },
        "审核状态": { select: { name: statusName || "待筛选" } },
        "R2源文件URL": { url: r2Url },
        "生成模型": { rich_text: [{ text: { content: modelName || "Flux Kontext / Runway" } }] },
        "提示词快照": { rich_text: [{ text: { content: (prompt || "").slice(0, 1850) } }] },
      },
    });
    return page.id || null;
  } catch {
    return null;
  }
}

function hasUnnegatedTerm(text, term) {
  let idx = 0;
  while (true) {
    const pos = text.indexOf(term, idx);
    if (pos === -1) return false;
    const ctx = text.slice(Math.max(0, pos - 12), pos);
    if (!NEGATION_PREFIXES.some((neg) => ctx.includes(neg))) return true;
    idx = pos + term.length;
  }
}

function evaluateBrandCi(title, bodyText) {
  const issues = [];
  if ((bodyText || "").trim().length < 30) {
    issues.push("正文分镜不足30字");
  }
  const combined = `${title || ""}\n${bodyText || ""}`;
  for (const w of FORBIDDEN_WORDS) {
    if (hasUnnegatedTerm(combined, w)) issues.push(`命中品牌禁词「${w}」`);
  }
  for (const em of ELIMINATED_MODELS) {
    if (hasUnnegatedTerm(combined, em)) issues.push(`误用已淘汰模特「${em}」`);
  }
  return issues;
}

async function extractNotionPageText(env, pageId) {
  const blocksRes = await notionFetch(env, `/blocks/${pageId}/children?page_size=100`);
  const blocks = blocksRes.results || [];
  const chunks = [];
  for (const b of blocks) {
    const btype = b.type || "";
    if (btype === "to_do") continue;
    if (btype === "table") {
      const rowsRes = await notionFetch(env, `/blocks/${b.id}/children?page_size=100`);
      for (const r of rowsRes.results || []) {
        for (const cell of r.table_row?.cells || []) {
          chunks.push(cell.map((t) => t.plain_text || "").join(""));
        }
      }
    } else {
      const rt = b[btype]?.rich_text || [];
      const txt = rt.map((t) => t.plain_text || "").join("");
      if (txt.includes("自检清单")) break;
      if (txt) chunks.push(txt);
    }
  }
  return chunks.join("\n");
}

async function submitFalKontext(env, { prompt, imageUrl, aspectRatio = "9:16" }) {
  const falResp = await fetch("https://queue.fal.run/fal-ai/flux-pro/kontext", {
    method: "POST",
    headers: {
      Authorization: `Key ${env.FAL_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      prompt,
      image_url: imageUrl,
      aspect_ratio: aspectRatio,
      output_format: "png",
      safety_tolerance: "5",
    }),
  });
  if (!falResp.ok) {
    const errTxt = await falResp.text();
    throw new Error(`fal 队列提交失败 (${falResp.status}): ${errTxt.slice(0, 240)}`);
  }
  return falResp.json();
}

async function triggerWaitingChildrenForAnchor(env, anchorJobId, anchorR2Url, anchorVariantId) {
  const waiting = (
    await env.DB.prepare("SELECT * FROM jobs WHERE status='WAITING_ANCHOR' AND source_variant_id=?").bind(anchorJobId).all()
  ).results || [];
  const now = new Date().toISOString();
  for (const child of waiting) {
    try {
      const params = JSON.parse(child.params_json || "{}");
      const q = await submitFalKontext(env, {
        prompt: child.prompt,
        imageUrl: anchorR2Url,
        aspectRatio: params.aspect_ratio || "9:16",
      });
      await env.DB.prepare(
        `UPDATE jobs SET status='QUEUED', source_variant_id=?, external_id=?, status_url=?, response_url=?, updated_at=? WHERE id=?`
      )
        .bind(anchorVariantId, q.request_id || "", q.status_url || "", q.response_url || "", now, child.id)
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
  if (job.job_type === "image_tweak" || job.job_type === "batch_master") {
    if (!env.FAL_KEY || !job.status_url) return job;
    const stResp = await fetch(job.status_url, {
      headers: { Authorization: `Key ${env.FAL_KEY}` },
    });
    if (!stResp.ok) return job;
    const st = await stResp.json();
    if (st.status === "COMPLETED") {
      const resResp = await fetch(job.response_url, {
        headers: { Authorization: `Key ${env.FAL_KEY}` },
      });
      const resData = await resResp.json();
      const rawUrl = resData?.images?.[0]?.url;
      if (!rawUrl) {
        await env.DB.prepare("UPDATE jobs SET status='FAILED', error_msg=?, updated_at=? WHERE id=?")
          .bind("fal 未返回图像 URL", now, job.id)
          .run();
        return { ...job, status: "FAILED" };
      }
      const r2Url = await archiveRemoteToR2(
        env,
        rawUrl,
        `drafts/continuity_masters/${job.project_id}`,
        "png",
        "image/png"
      );
      const maxRow = await env.DB.prepare(
        "SELECT COALESCE(MAX(version), 0) AS mv FROM variants WHERE shot_id=?"
      )
        .bind(job.shot_id)
        .first();
      const nextVer = Number(maxRow?.mv || 0) + 1;
      const varId = `var_${crypto.randomUUID().slice(0, 10)}`;
      const params = JSON.parse(job.params_json || "{}");
      const notionId = await syncAssetToNotion(env, {
        title: `${job.project_id}_${job.shot_code}_v${nextVer} · ${job.job_type === "batch_master" ? "云端批量母板" : "微调候选"}`,
        r2Url,
        assetType: "视频首帧",
        statusName: "待筛选",
        modelName: job.engine,
        prompt: job.prompt,
      });
      await env.DB.prepare(
        `INSERT INTO variants (id, project_id, shot_id, shot_code, version, parent_variant_id, r2_url, prompt, tweak_note, engine, status, created_by, notion_asset_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'candidate', ?, ?, ?)`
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
          params.tweak_note || (job.job_type === "batch_master" ? "云端批量连续性母板" : "PWA 在线微调衍生"),
          job.engine,
          job.created_by,
          notionId || "",
          now
        )
        .run();
      await env.DB.prepare(
        "UPDATE jobs SET status='SUCCEEDED', output_r2_url=?, result_variant_id=?, updated_at=? WHERE id=?"
      )
        .bind(r2Url, varId, now, job.id)
        .run();
      await env.DB.prepare("UPDATE projects SET updated_at=? WHERE id=?").bind(now, job.project_id).run();

      // 如果这是树状锚定母板（如 M-A），自动接力触发所有 WAITING_ANCHOR 子镜头
      if (params.is_anchor) {
        await triggerWaitingChildrenForAnchor(env, job.id, r2Url, varId);
      }

      return { ...job, status: "SUCCEEDED", output_r2_url: r2Url, result_variant_id: varId };
    } else if (st.status === "IN_PROGRESS" && job.status !== "RUNNING") {
      await env.DB.prepare("UPDATE jobs SET status='RUNNING', updated_at=? WHERE id=?")
        .bind(now, job.id)
        .run();
      return { ...job, status: "RUNNING" };
    }
    return job;
  }

  // Runway task polling (gen4.5 / gen4_turbo / aleph2)
  if (!env.RUNWAYML_API_SECRET || !job.external_id) return job;
  const rwResp = await fetch(`https://api.dev.runwayml.com/v1/tasks/${job.external_id}`, {
    headers: {
      Authorization: `Bearer ${env.RUNWAYML_API_SECRET}`,
      "X-Runway-Version": "2024-11-06",
    },
  });
  if (!rwResp.ok) return job;
  const rwData = await rwResp.json();
  if (rwData.status === "SUCCEEDED") {
    const outUrl = rwData?.output?.[0] || "";
    const r2Url = outUrl
      ? await archiveRemoteToR2(env, outUrl, `drafts/videos/${job.project_id}`, "mp4", "video/mp4")
      : "";
    await syncAssetToNotion(env, {
      title: `${job.project_id}_${job.shot_code} · ${job.engine} 视频片段`,
      r2Url,
      assetType: "AI视频片段",
      statusName: "待筛选",
      modelName: `Runway ${job.engine}`,
      prompt: job.prompt,
    });
    await env.DB.prepare("UPDATE jobs SET status='SUCCEEDED', output_r2_url=?, updated_at=? WHERE id=?")
      .bind(r2Url, now, job.id)
      .run();
    return { ...job, status: "SUCCEEDED", output_r2_url: r2Url };
  } else if (rwData.status === "FAILED" || rwData.status === "CANCELLED") {
    await env.DB.prepare("UPDATE jobs SET status='FAILED', error_msg=?, updated_at=? WHERE id=?")
      .bind(JSON.stringify(rwData.failure || rwData.status), now, job.id)
      .run();
    return { ...job, status: "FAILED" };
  } else if (rwData.status === "RUNNING" && job.status !== "RUNNING") {
    await env.DB.prepare("UPDATE jobs SET status='RUNNING', updated_at=? WHERE id=?")
      .bind(now, job.id)
      .run();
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

  // 1. 登录接口（用户名 + 密码）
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

  // 鉴权拦截
  const user = await verifyAuth(request, env);
  if (!user) {
    return jsonResp({ ok: false, error: "登录已过期或未授权，请重新登录" }, 401);
  }

  if (route === "/auth/me" && request.method === "GET") {
    return jsonResp({ ok: true, user, cloudStatus: getCloudStatus(env) });
  }

  if (route === "/cloud/status" && request.method === "GET") {
    return jsonResp({ ok: true, cloudStatus: getCloudStatus(env) });
  }

  // 2. 获取全量项目与指定项目详情（镜头 + 版本树 + 批注 + 任务队列 + 签约模特库 + CI记录）
  if (route === "/bootstrap" && request.method === "GET") {
    const projects = (await env.DB.prepare("SELECT * FROM projects ORDER BY updated_at DESC").all()).results || [];
    const activeId = url.searchParams.get("project_id") || projects[0]?.id || "B02-B2_v3";
    const shots = (
      await env.DB.prepare("SELECT * FROM shots WHERE project_id=? ORDER BY sort_order ASC").bind(activeId).all()
    ).results || [];
    const variants = (
      await env.DB.prepare("SELECT * FROM variants WHERE project_id=? ORDER BY version ASC").bind(activeId).all()
    ).results || [];
    const comments = (
      await env.DB.prepare("SELECT * FROM comments WHERE project_id=? ORDER BY created_at ASC").bind(activeId).all()
    ).results || [];
    const jobs = (
      await env.DB.prepare("SELECT * FROM jobs WHERE project_id=? ORDER BY created_at DESC LIMIT 50").bind(activeId).all()
    ).results || [];

    let models = [];
    let ciReports = [];
    try {
      models = (await env.DB.prepare("SELECT * FROM signed_models ORDER BY code ASC").all()).results || [];
    } catch {}
    try {
      ciReports = (await env.DB.prepare("SELECT * FROM ci_reports ORDER BY checked_at DESC LIMIT 12").all()).results || [];
    } catch {}

    return jsonResp({
      ok: true,
      user,
      cloudStatus: getCloudStatus(env),
      projects,
      activeProjectId: activeId,
      shots,
      variants,
      comments,
      jobs,
      models,
      ciReports,
    });
  }

  // 3. 更新母板选片状态（支持互斥锁定 + 同步 Notion）
  if (route === "/variants/status" && request.method === "POST") {
    const { variant_id, status } = await request.json();
    const target = await env.DB.prepare("SELECT * FROM variants WHERE id=?").bind(variant_id).first();
    if (!target) return jsonResp({ ok: false, error: "未找到该母板版本" }, 404);

    if (status === "locked") {
      await env.DB.prepare(
        "UPDATE variants SET status='candidate', locked_by='' WHERE shot_id=? AND status='locked'"
      )
        .bind(target.shot_id)
        .run();
      await env.DB.prepare("UPDATE variants SET status='locked', locked_by=? WHERE id=?")
        .bind(user.username, variant_id)
        .run();
      await syncAssetToNotion(env, {
        title: `[LOCKED] ${target.project_id}_${target.shot_code}_v${target.version} (by ${user.username})`,
        r2Url: target.r2_url,
        assetType: "视频首帧",
        statusName: "已入选",
        modelName: target.engine,
        prompt: target.prompt,
      });
    } else {
      await env.DB.prepare("UPDATE variants SET status=?, locked_by=CASE WHEN ?='locked' THEN locked_by ELSE '' END WHERE id=?")
        .bind(status, status, variant_id)
        .run();
    }
    return jsonResp({ ok: true });
  }

  // 4. 添加多人协同批注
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

  // 5. 提交 Flux Kontext 在线微调 / 批量衍生任务（支持一次出 1~4 张候选）
  if (route === "/tweak" && request.method === "POST") {
    if (!env.FAL_KEY) return jsonResp({ ok: false, error: "服务端尚未配置 FAL_KEY Secret，请在 Cloudflare Pages 密钥中添加" }, 500);
    const { variant_id, instruction, count = 1, aspect_ratio = "9:16" } = await request.json();
    const baseVar = await env.DB.prepare("SELECT * FROM variants WHERE id=?").bind(variant_id).first();
    if (!baseVar) return jsonResp({ ok: false, error: "基准母板不存在" }, 404);

    const n = Math.min(Math.max(Number(count) || 1, 1), 4);
    const mergedPrompt = `${instruction.trim()}. Maintain exact identity, smooth gently rounded natural chin with NO chin cleft, exact wardrobe and lighting continuity from reference image. Base context: ${baseVar.prompt}`;
    const createdJobs = [];
    const now = new Date().toISOString();

    for (let i = 0; i < n; i++) {
      const q = await submitFalKontext(env, {
        prompt: mergedPrompt,
        imageUrl: baseVar.r2_url,
        aspectRatio: aspect_ratio,
      });
      const jobId = `job_${crypto.randomUUID().slice(0, 10)}`;
      await env.DB.prepare(
        `INSERT INTO jobs (id, project_id, shot_id, shot_code, source_variant_id, job_type, engine, external_id, status_url, response_url, prompt, params_json, status, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'image_tweak', 'fal-ai/flux-pro/kontext', ?, ?, ?, ?, ?, 'QUEUED', ?, ?, ?)`
      )
        .bind(
          jobId,
          baseVar.project_id,
          baseVar.shot_id,
          baseVar.shot_code,
          baseVar.id,
          q.request_id || "",
          q.status_url || "",
          q.response_url || "",
          mergedPrompt,
          JSON.stringify({ tweak_note: instruction.trim(), batch_index: i + 1, aspect_ratio }),
          user.username,
          now,
          now
        )
        .run();
      createdJobs.push(jobId);
    }
    return jsonResp({ ok: true, job_ids: createdJobs });
  }

  // 6. 提交 Runway 视频化任务（Gen-4.5 / Gen-4 Turbo 图生视频，或 Aleph 2.0 视频换产品/场景）
  if (route === "/video" && request.method === "POST") {
    if (!env.RUNWAYML_API_SECRET) {
      return jsonResp({ ok: false, error: "服务端尚未配置 RUNWAYML_API_SECRET Secret，请在 Cloudflare Pages 密钥中添加" }, 500);
    }
    const {
      variant_id,
      model = "gen4.5",
      motion_prompt,
      duration = 5,
      ratio = "720:1280",
      source_video_url = "",
    } = await request.json();

    const baseVar = await env.DB.prepare("SELECT * FROM variants WHERE id=?").bind(variant_id).first();
    if (!baseVar) return jsonResp({ ok: false, error: "母板不存在" }, 404);

    const isAleph = model === "aleph2";
    const endpoint = isAleph
      ? "https://api.dev.runwayml.com/v1/video_to_video"
      : "https://api.dev.runwayml.com/v1/image_to_video";

    const payload = isAleph
      ? {
          model: "aleph2",
          videoUri: source_video_url,
          promptText: (motion_prompt || "").slice(0, 980),
          keyframes: [{ uri: baseVar.r2_url, seconds: 0 }],
        }
      : {
          model,
          promptImage: baseVar.r2_url,
          promptText: (motion_prompt || "").slice(0, 980),
          duration: Number(duration) || 5,
          ratio,
        };

    const rwResp = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RUNWAYML_API_SECRET}`,
        "X-Runway-Version": "2024-11-06",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    if (!rwResp.ok) {
      const errTxt = await rwResp.text();
      return jsonResp({ ok: false, error: `Runway 提交失败: ${errTxt}` }, 502);
    }
    const task = await rwResp.json();
    const now = new Date().toISOString();
    const jobId = `job_${crypto.randomUUID().slice(0, 10)}`;
    await env.DB.prepare(
      `INSERT INTO jobs (id, project_id, shot_id, shot_code, source_variant_id, job_type, engine, external_id, prompt, params_json, status, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'QUEUED', ?, ?, ?)`
    )
      .bind(
        jobId,
        baseVar.project_id,
        baseVar.shot_id,
        baseVar.shot_code,
        baseVar.id,
        isAleph ? "runway_aleph2" : "runway_i2v",
        model,
        task.id || "",
        motion_prompt || "",
        JSON.stringify({ duration, ratio, source_video_url }),
        user.username,
        now,
        now
      )
      .run();
    return jsonResp({ ok: true, job_id: jobId, runway_task_id: task.id });
  }

  // 7. 轮询并推进所有未完成任务（包含树状锚定自动接力）
  if (route === "/jobs/poll" && request.method === "POST") {
    const { project_id } = await request.json();
    const active = (
      await env.DB.prepare(
        "SELECT * FROM jobs WHERE project_id=? AND status IN ('QUEUED', 'RUNNING') ORDER BY created_at ASC LIMIT 12"
      )
        .bind(project_id)
        .all()
    ).results || [];
    const updated = [];
    for (const j of active) {
      updated.push(await pollSingleJob(env, j));
    }
    return jsonResp({ ok: true, checked: updated.length, updated });
  }

  // 8. 【云端迁移】一键从 Notion 同步签约模特库与脚本库到 D1（替代 sync_from_notion.py）
  if (route === "/notion/sync" && request.method === "POST") {
    if (!env.NOTION_TOKEN) {
      return jsonResp({ ok: false, error: "服务端尚未配置 NOTION_TOKEN Secret，请先添加到 Cloudflare Pages 密钥" }, 500);
    }
    const modelDsId = env.NOTION_MODEL_DS_ID || "4365ccb8-2511-81f7-9de0-000be52d1d00";
    const scriptDsId = env.NOTION_SCRIPT_DS_ID || "4365ccb8-2511-812c-a321-000bd3e84496";
    const now = new Date().toISOString();

    // 8A. 同步签约数字模特库
    const mRes = await notionFetch(env, `/data_sources/${modelDsId}/query`, "POST", {});
    const syncedModels = [];
    const modelMap = {};
    for (const page of mRes.results || []) {
      const props = page.properties || {};
      let title = "";
      for (const v of Object.values(props)) {
        if (v?.type === "title") title = (v.title || []).map((x) => x.plain_text || "").join("");
      }
      const codeMatch = title.match(/\b([A-Z]{2}-\d{2})\b/);
      if (!codeMatch) continue;
      const mCode = codeMatch[1];
      if (ELIMINATED_MODELS.includes(mCode)) continue;

      const urls = [];
      if (page.cover?.type === "external" && page.cover.external?.url) {
        urls.push(page.cover.external.url);
      }
      for (const v of Object.values(props)) {
        if (v?.type === "url" && v.url) urls.push(v.url);
      }
      const blocksRes = await notionFetch(env, `/blocks/${page.id}/children?page_size=50`);
      for (const b of blocksRes.results || []) {
        if (b.type === "image" && b.image?.type === "external" && b.image.external?.url) {
          urls.push(b.image.external.url);
        }
      }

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
      syncedModels.push(mCode);
    }

    // 8B. 同步 Notion 脚本库（PR 项目）
    const sRes = await notionFetch(env, `/data_sources/${scriptDsId}/query`, "POST", {});
    const syncedProjects = [];
    for (const page of sRes.results || []) {
      const props = page.properties || {};
      let title = "";
      for (const v of Object.values(props)) {
        if (v?.type === "title") title = (v.title || []).map((x) => x.plain_text || "").join("");
      }
      if (!title) continue;
      const statusName = props["制作状态"]?.select?.name || "草稿";
      const codeMatch = title.match(/([A-Z]\d{2}-[A-Z]\d(?:_v\d+)?)/i);
      const projId = codeMatch ? codeMatch[1] : `PR_${page.id.replace(/-/g, "").slice(0, 8)}`;
      const modelMatch = title.match(/\b(EU-03|EU-01|AS-03)\b/);
      const mCode = modelMatch ? modelMatch[1] : "EU-03";
      const mInfo = modelMap[mCode] || {
        title: mCode,
        primary_r2_url: "https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev/models/signed/EU-03/20261214_220556_EU-03_02_3quarter_left.png",
      };

      const existing = await env.DB.prepare("SELECT id, sheet_r2_url FROM projects WHERE id=?").bind(projId).first();
      await env.DB.prepare(
        `INSERT OR REPLACE INTO projects (id, code, title, model_id, model_name, model_ref_url, notion_page_id, status, sheet_r2_url, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          projId,
          projId,
          title,
          mCode,
          mInfo.title,
          mInfo.primary_r2_url,
          page.id,
          statusName,
          existing?.sheet_r2_url || "",
          now
        )
        .run();

      // 如为新脚本，自动初始化 4 镜连续性模板槽位
      const shotCount = await env.DB.prepare("SELECT COUNT(*) AS c FROM shots WHERE project_id=?").bind(projId).first();
      if (!shotCount || Number(shotCount.c) === 0) {
        const defaults = [
          ["M-A", 1, "母板 A (镜1锚点) · 35mm 主场景起势基准", "素唇（涂前）", 3.2],
          ["M-B", 2, "母板 B (镜2锚点) · 100mm 极微距质感细节", "素唇（涂前）", 2.4],
          ["M-C", 3, "母板 C (镜3锚点) · 50mm 涂后定场特写", "经典缎光正红（涂后）", 3.4],
          ["M-D", 4, "母板 D (镜4锚点) · 35mm 情绪收尾与离场", "经典缎光正红（涂后）", 4.0],
        ];
        for (const [sc, ord, stitle, lip, dur] of defaults) {
          await env.DB.prepare(
            `INSERT OR IGNORE INTO shots (id, project_id, code, sort_order, title, lip_state, default_motion_prompt, edit_duration)
             VALUES (?, ?, ?, ?, ?, ?, '', ?)`
          )
            .bind(`${projId}_${sc}`, projId, sc, ord, stitle, lip, dur)
            .run();
        }
      }
      syncedProjects.push({ id: projId, title, status: statusName });
    }

    return jsonResp({
      ok: true,
      synced_models: syncedModels,
      synced_projects_count: syncedProjects.length,
      synced_projects: syncedProjects,
    });
  }

  // 9. 【云端迁移】品牌合规 CI 巡检器（替代 ci_runner.py：支持 Notion PR待审 自动巡检回写 + 在线文本即时预检）
  if (route === "/ci/run" && request.method === "POST") {
    const body = await request.json();
    const now = new Date().toISOString();
    const nowShort = now.replace("T", " ").slice(0, 16);

    // 模式 A：在线文本即时预检（无需 NOTION_TOKEN，随时可用）
    if (body.mode === "text" || typeof body.text === "string") {
      const issues = evaluateBrandCi(body.title || "在线草稿", body.text || "");
      return jsonResp({
        ok: true,
        mode: "text",
        passed: issues.length === 0,
        issues,
        summary: issues.length === 0 ? `✅ CI PASS (${nowShort})` : `❌ CI FAIL (${nowShort}): ${issues.join("；")}`,
      });
    }

    // 模式 B：Notion 脚本库「PR待审」云端自动巡检并回写状态
    if (!env.NOTION_TOKEN) {
      return jsonResp({ ok: false, error: "服务端尚未配置 NOTION_TOKEN Secret，无法读取 Notion 脚本库（可使用下方在线文本预检）" }, 500);
    }
    const scriptDsId = env.NOTION_SCRIPT_DS_ID || "4365ccb8-2511-812c-a321-000bd3e84496";
    const includeAll = Boolean(body.include_all);
    const pagesRes = await notionFetch(env, `/data_sources/${scriptDsId}/query`, "POST", {});
    const results = [];

    for (const p of pagesRes.results || []) {
      const props = p.properties || {};
      const st = props["制作状态"]?.select?.name || "";
      if (!includeAll && st !== "PR待审") continue;

      let title = "";
      for (const v of Object.values(props)) {
        if (v?.type === "title") title = (v.title || []).map((x) => x.plain_text || "").join("");
      }
      const pageText = await extractNotionPageText(env, p.id);
      const issues = evaluateBrandCi(title, pageText);
      const passed = issues.length === 0;
      const msg = passed ? `✅ CI PASS (${nowShort})` : `❌ CI FAIL (${nowShort}): ${issues.join("；")}`;

      // 仅对 PR待审 执行 Notion 回写（避免覆盖已执行脚本）
      if (st === "PR待审") {
        const patchProps = {
          "CI质检结果": { rich_text: [{ text: { content: msg } }] },
        };
        if (!passed) {
          patchProps["制作状态"] = { select: { name: "需修改（CI/评审打回）" } };
        }
        await notionFetch(env, `/pages/${p.id}`, "PATCH", { properties: patchProps });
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

  // 10. 【云端迁移】一键批量生成连续性母板（替代 gen_b02_b2_v3_step2_master.py，支持树状锚定自动接力与 4~16 张并发）
  if (route === "/projects/batch-generate" && request.method === "POST") {
    if (!env.FAL_KEY) {
      return jsonResp({ ok: false, error: "服务端尚未配置 FAL_KEY Secret，请先添加到 Cloudflare Pages 密钥" }, 500);
    }
    const {
      project_id,
      model_code = "EU-03",
      model_angle = "02_3quarter_left",
      anchor_mode = "chained", // chained | parallel
      base_variant_id = "",
      variants_per_shot = 1,
      aspect_ratio = "9:16",
      shots: reqShots = [],
    } = await request.json();

    if (!project_id || !Array.isArray(reqShots) || reqShots.length === 0) {
      return jsonResp({ ok: false, error: "请提供 project_id 及至少一个镜头提示词" }, 400);
    }

    // 解析基础锚点图：优先使用已有锁定母板 base_variant_id，否则取签约模特 R2 视角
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
    if (!baseImageUrl) {
      const proj = await env.DB.prepare("SELECT model_ref_url FROM projects WHERE id=?").bind(project_id).first();
      baseImageUrl = proj?.model_ref_url || "";
    }
    if (!baseImageUrl) {
      return jsonResp({ ok: false, error: "未找到可用模特基准图 R2 URL，请先同步签约模特" }, 400);
    }

    const perShot = Math.min(Math.max(Number(variants_per_shot) || 1, 1), 4);
    const chinGuard =
      model_code === "EU-03"
        ? " Smooth, gently rounded natural chin with NO chin cleft and NO chin dimple."
        : "";
    const now = new Date().toISOString();
    const submittedJobIds = [];
    const waitingJobIds = [];

    // 树状锚定模式（无现成 base_variant_id 时）：先提交第 1 镜作为锚点，其余镜头设为 WAITING_ANCHOR 自动接力
    let anchorJobId = null;

    for (let sIdx = 0; sIdx < reqShots.length; sIdx++) {
      const sh = reqShots[sIdx];
      const shotId = sh.shot_id || `${project_id}_${sh.code}`;
      const shotCode = sh.code || `M-${String.fromCharCode(65 + sIdx)}`;
      const fullPrompt = `${(sh.prompt || "").trim()}${chinGuard}`;
      if (!fullPrompt) continue;

      // 确保 shots 表存在该镜头
      await env.DB.prepare(
        `INSERT OR IGNORE INTO shots (id, project_id, code, sort_order, title, lip_state, default_motion_prompt, edit_duration)
         VALUES (?, ?, ?, ?, ?, ?, '', 3.2)`
      )
        .bind(shotId, project_id, shotCode, sIdx + 1, sh.title || `${shotCode} 连续性母板`, sh.lip_state || "默认妆效")
        .run();

      const shouldDeferToAnchor = anchor_mode === "chained" && !base_variant_id && sIdx > 0 && anchorJobId;

      for (let k = 0; k < perShot; k++) {
        const jobId = `job_${crypto.randomUUID().slice(0, 10)}`;
        const isFirstAnchor = anchor_mode === "chained" && !base_variant_id && sIdx === 0 && k === 0;
        if (isFirstAnchor) anchorJobId = jobId;

        if (shouldDeferToAnchor) {
          await env.DB.prepare(
            `INSERT INTO jobs (id, project_id, shot_id, shot_code, source_variant_id, job_type, engine, external_id, status_url, response_url, prompt, params_json, status, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'batch_master', 'fal-ai/flux-pro/kontext', '', '', '', ?, ?, 'WAITING_ANCHOR', ?, ?, ?)`
          )
            .bind(
              jobId,
              project_id,
              shotId,
              shotCode,
              anchorJobId,
              fullPrompt,
              JSON.stringify({ tweak_note: `树状锚定接力生成 #${k + 1}`, aspect_ratio, is_anchor: false }),
              user.username,
              now,
              now
            )
            .run();
          waitingJobIds.push(jobId);
        } else {
          const q = await submitFalKontext(env, {
            prompt: fullPrompt,
            imageUrl: baseImageUrl,
            aspectRatio: aspect_ratio,
          });
          await env.DB.prepare(
            `INSERT INTO jobs (id, project_id, shot_id, shot_code, source_variant_id, job_type, engine, external_id, status_url, response_url, prompt, params_json, status, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'batch_master', 'fal-ai/flux-pro/kontext', ?, ?, ?, ?, ?, 'QUEUED', ?, ?, ?)`
          )
            .bind(
              jobId,
              project_id,
              shotId,
              shotCode,
              baseSourceId || model_code,
              q.request_id || "",
              q.status_url || "",
              q.response_url || "",
              fullPrompt,
              JSON.stringify({
                tweak_note: isFirstAnchor ? "树状锚点基准生成" : `云端批量生成 #${k + 1}`,
                aspect_ratio,
                is_anchor: isFirstAnchor,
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

  // 11. 【云端迁移】接收浏览器 Canvas 合成的 2×2 审片总图直传 R2 并更新项目/Notion
  if (route === "/projects/upload-sheet" && request.method === "POST") {
    const { project_id, data_url, sync_notion = true } = await request.json();
    if (!project_id || !data_url || !data_url.startsWith("data:image/")) {
      return jsonResp({ ok: false, error: "无效的 2×2 图像数据" }, 400);
    }
    const [meta, b64] = data_url.split(",");
    const isPng = meta.includes("image/png");
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);

    const r2Url = await uploadBytesToR2(
      env,
      bytes,
      `drafts/continuity_masters/${project_id}`,
      isPng ? "png" : "jpg",
      isPng ? "image/png" : "image/jpeg"
    );
    const now = new Date().toISOString();
    await env.DB.prepare("UPDATE projects SET sheet_r2_url=?, updated_at=? WHERE id=?").bind(r2Url, now, project_id).run();

    let notionAssetId = null;
    if (sync_notion && env.NOTION_TOKEN) {
      notionAssetId = await syncAssetToNotion(env, {
        title: `${project_id}_2x2连续性视觉母板（云端审片台合成）`,
        r2Url,
        assetType: "视频首帧",
        statusName: "待筛选",
        modelName: "Cloudflare PWA 2x2 Compositor",
        prompt: `由 ${user.username} 在云端工作台合成并归档`,
      });
    }
    return jsonResp({ ok: true, sheet_r2_url: r2Url, notion_asset_id: notionAssetId });
  }

  // 12. 常开 Mac 批量推图入库接口（兼容保留）
  if (route === "/ingest" && request.method === "POST") {
    const { project, shots = [], variants = [] } = await request.json();
    const now = new Date().toISOString();
    if (project?.id) {
      await env.DB.prepare(
        `INSERT OR REPLACE INTO projects (id, code, title, model_id, model_name, model_ref_url, notion_page_id, status, sheet_r2_url, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          project.id,
          project.code || project.id,
          project.title,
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
        `INSERT OR REPLACE INTO variants (id, project_id, shot_id, shot_code, version, parent_variant_id, r2_url, prompt, tweak_note, engine, status, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
          v.tweak_note || "批量推入",
          v.engine || "fal-ai/flux-pro/kontext",
          v.status || "candidate",
          user.username,
          now
        )
        .run();
    }
    return jsonResp({ ok: true, ingested_variants: variants.length });
  }

  // 13. 【云端迁移】导出 Final Cut Pro 原生 .fcpxml (v1.10) 或 JSON 配置（替代 export_fcpxml.py）
  if (route === "/export-fcpxml" && (request.method === "GET" || request.method === "POST")) {
    let pid = url.searchParams.get("project_id") || "B02-B2_v3";
    let format = url.searchParams.get("format") || "json";
    let customSubtitles = [];
    let fps = 24;
    let trimIn = 0.45;

    if (request.method === "POST") {
      const body = await request.json();
      pid = body.project_id || pid;
      format = body.format || "xml";
      customSubtitles = Array.isArray(body.subtitles) ? body.subtitles : [];
      fps = Number(body.fps || 24);
      trimIn = Number(body.trim_in ?? 0.45);
    }

    const shots = (
      await env.DB.prepare("SELECT * FROM shots WHERE project_id=? ORDER BY sort_order ASC").bind(pid).all()
    ).results || [];
    const videoJobs = (
      await env.DB.prepare(
        "SELECT * FROM jobs WHERE project_id=? AND status='SUCCEEDED' AND job_type LIKE 'runway_%' ORDER BY created_at DESC"
      )
        .bind(pid)
        .all()
    ).results || [];

    const fcpConfig = {
      project_name: `${pid}_WangShu_FCP_Timeline`,
      fps,
      exported_at: new Date().toISOString(),
      subtitles: customSubtitles,
      shots: shots.map((s) => {
        const takes = videoJobs
          .filter((j) => j.shot_id === s.id && j.output_r2_url)
          .map((j, idx) => ({
            name: `${s.code}_take${idx + 1}_${j.engine}`,
            r2_url: j.output_r2_url,
            path: `media/${pid}_${s.code}_take${idx + 1}.mp4`,
            source_duration: 5.0,
          }));
        return {
          shot_code: s.code,
          title: s.title,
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

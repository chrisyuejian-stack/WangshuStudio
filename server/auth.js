/**
 * 望舒 WangShu Creative OS v3.2 — 基础用户名 + 密码鉴权模块
 * 严格遵循 AGENTS.md：使用 STUDIO_USERS_JSON + WebCrypto HMAC-SHA256 Token，严禁引入 Cloudflare Access
 * v3.2 红队加固：
 *  - 彻底移除硬编码默认密钥与默认密码
 *  - 恒定时间字符串比对 (timingSafeEqualStr)
 *  - 支持 PBKDF2-SHA256 密码哈希与旧版明文平滑兼容
 *  - D1 登录失败防爆破限速 (auth_rate_limits)
 *  - 独立 AI_DIRECTOR_TOKEN 身份认证与 CORS 域名白名单
 */

const FORBIDDEN_DEFAULT_SECRET = "wangshu-default-change-me-in-production";
const DEFAULT_ALLOWED_ORIGIN = "https://wangshu-continuity-studio.pages.dev";
const ALLOWED_PAGES_SUBDOMAIN_RE = /^https:\/\/[a-z0-9-]+\.wangshu-continuity-studio\.pages\.dev$/i;
const ALLOWED_LOCALHOST_RE = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i;

const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX_FAILS = 5;
const RATE_LOCK_MS = 15 * 60 * 1000;

export const CORS_HEADERS = {
  "Access-Control-Allow-Origin": DEFAULT_ALLOWED_ORIGIN,
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Actor",
  Vary: "Origin",
};

function isAllowedOrigin(origin, env) {
  const clean = String(origin || "").trim();
  if (!clean) return false;
  if (clean === DEFAULT_ALLOWED_ORIGIN) return true;
  if (ALLOWED_PAGES_SUBDOMAIN_RE.test(clean)) return true;
  if (ALLOWED_LOCALHOST_RE.test(clean)) return true;
  const configured = String(env?.ALLOWED_ORIGIN || "").trim();
  if (configured) {
    const list = configured
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (list.includes(clean)) return true;
  }
  return false;
}

export function getCorsHeaders(request, env) {
  const origin = request?.headers?.get?.("Origin") || "";
  const allowOrigin = isAllowedOrigin(origin, env) ? origin : DEFAULT_ALLOWED_ORIGIN;
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Actor",
    Vary: "Origin",
  };
}

export function jsonResp(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
      ...(extraHeaders || {}),
    },
  });
}

/**
 * 恒定时间字符串比对（基于字节 XOR，避免长度差异早退泄露）
 */
export function timingSafeEqualStr(a, b) {
  const validTypes = typeof a === "string" && typeof b === "string";
  const enc = new TextEncoder();
  const ba = enc.encode(validTypes ? a : "");
  const bb = enc.encode(validTypes ? b : "");
  const maxLen = Math.max(ba.length, bb.length, 1);
  let diff = ba.length ^ bb.length;
  for (let i = 0; i < maxLen; i++) {
    const va = i < ba.length ? ba[i] : 0;
    const vb = i < bb.length ? bb[i] : 0;
    diff |= va ^ vb;
  }
  return validTypes && diff === 0;
}

function b64urlEncode(bytes) {
  let str = "";
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) str += String.fromCharCode(arr[i]);
  return btoa(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function b64urlDecodeBytes(b64url) {
  const str = String(b64url || "");
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function b64urlEncodeText(text) {
  return b64urlEncode(new TextEncoder().encode(text));
}

function b64urlDecodeText(b64url) {
  return new TextDecoder().decode(b64urlDecodeBytes(b64url));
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

/**
 * 仅从环境变量 STUDIO_USERS_JSON 读取用户表，严禁回退至任何硬编码默认密码
 */
export function getUsersMap(env) {
  const raw = env?.STUDIO_USERS_JSON;
  if (!raw || !String(raw).trim()) return null;
  try {
    const parsed = JSON.parse(String(raw));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    if (Object.keys(parsed).length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * 检查服务端鉴权密钥与用户配置完整性
 */
export function checkAuthConfig(env) {
  const secret = String(env?.AUTH_HMAC_SECRET || "").trim();
  const users = getUsersMap(env);
  if (!secret || secret === FORBIDDEN_DEFAULT_SECRET || secret.length < 16 || !users) {
    return {
      ok: false,
      error:
        "服务端未配置鉴权密钥或用户配置，请联系主理人在 Cloudflare Pages Secrets 中配置 AUTH_HMAC_SECRET 与 STUDIO_USERS_JSON",
    };
  }
  return {
    ok: true,
    weakSecret: secret.length < 32,
  };
}

/**
 * 使用 WebCrypto PBKDF2-SHA256 生成可存储的加盐密码哈希
 * 格式：pbkdf2_sha256$<iterations>$<salt_b64url>$<hash_b64url>
 */
export async function hashPasswordPbkdf2(password, iterations = 100000) {
  const iter = Math.max(1000, Math.floor(Number(iterations) || 100000));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(String(password ?? "")),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const derived = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: iter, hash: "SHA-256" },
    keyMaterial,
    256
  );
  return `pbkdf2_sha256$${iter}$${b64urlEncode(salt)}$${b64urlEncode(derived)}`;
}

/**
 * 校验用户密码：支持 PBKDF2-SHA256 哈希与旧版明文 pass（恒定时间比对平滑过渡）
 */
export async function verifyUserPassword(userEntry, inputPassword) {
  if (typeof inputPassword !== "string" || !userEntry) return false;
  let stored = "";
  if (typeof userEntry === "string") {
    stored = userEntry;
  } else if (typeof userEntry === "object") {
    if (typeof userEntry.pass_hash === "string" && userEntry.pass_hash.trim()) {
      stored = userEntry.pass_hash.trim();
    } else if (typeof userEntry.pass === "string") {
      stored = userEntry.pass;
    }
  }
  if (!stored) return false;

  if (stored.startsWith("pbkdf2_sha256$")) {
    const parts = stored.split("$");
    if (parts.length !== 4) return false;
    const [, iterStr, saltB64, expectedHashB64] = parts;
    const iterations = Number(iterStr);
    if (!Number.isInteger(iterations) || iterations < 1000 || iterations > 2000000) return false;
    if (!saltB64 || !expectedHashB64) return false;
    try {
      const salt = b64urlDecodeBytes(saltB64);
      const expectedBytes = b64urlDecodeBytes(expectedHashB64);
      if (salt.byteLength < 8 || expectedBytes.byteLength < 16) return false;
      const keyMaterial = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(inputPassword),
        "PBKDF2",
        false,
        ["deriveBits"]
      );
      const derived = await crypto.subtle.deriveBits(
        { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
        keyMaterial,
        expectedBytes.byteLength * 8
      );
      const actualHashB64 = b64urlEncode(derived);
      return timingSafeEqualStr(actualHashB64, expectedHashB64);
    } catch {
      return false;
    }
  }

  return timingSafeEqualStr(stored, inputPassword);
}

/**
 * D1 登录防爆破限速检查（15 分钟窗口最多 5 次失败，超限锁定 15 分钟）
 * 若 auth_rate_limits 表尚未迁移，优雅放行避免阻断服务
 */
export async function checkLoginRateLimit(env, rateKey) {
  if (!env?.DB || !rateKey) return { allowed: true };
  try {
    const row = await env.DB.prepare(
      "SELECT fail_count, window_start, locked_until FROM auth_rate_limits WHERE rate_key = ?"
    )
      .bind(String(rateKey))
      .first();
    if (!row) return { allowed: true };
    const now = Date.now();
    const lockedUntil = Number(row.locked_until || 0);
    if (lockedUntil > now) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((lockedUntil - now) / 1000)),
      };
    }
    return { allowed: true };
  } catch {
    return { allowed: true };
  }
}

export async function recordLoginFailure(env, rateKey) {
  if (!env?.DB || !rateKey) return { failCount: 0, locked: false };
  try {
    const key = String(rateKey);
    const now = Date.now();
    const row = await env.DB.prepare(
      "SELECT fail_count, window_start, locked_until FROM auth_rate_limits WHERE rate_key = ?"
    )
      .bind(key)
      .first();

    let failCount = 1;
    let windowStart = now;
    let lockedUntil = 0;

    if (row) {
      const prevStart = Number(row.window_start || 0);
      const prevLocked = Number(row.locked_until || 0);
      if (now - prevStart <= RATE_WINDOW_MS || prevLocked > now) {
        failCount = Number(row.fail_count || 0) + 1;
        windowStart = prevStart || now;
        lockedUntil = failCount >= RATE_MAX_FAILS ? now + RATE_LOCK_MS : prevLocked;
      }
    }

    await env.DB.prepare(
      `INSERT INTO auth_rate_limits (rate_key, fail_count, window_start, locked_until)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(rate_key) DO UPDATE SET
         fail_count = excluded.fail_count,
         window_start = excluded.window_start,
         locked_until = excluded.locked_until`
    )
      .bind(key, failCount, windowStart, lockedUntil)
      .run();

    return {
      failCount,
      locked: lockedUntil > now,
      retryAfterSec: lockedUntil > now ? Math.max(1, Math.ceil((lockedUntil - now) / 1000)) : 0,
    };
  } catch {
    return { failCount: 0, locked: false };
  }
}

export async function clearLoginFailures(env, rateKey) {
  if (!env?.DB || !rateKey) return;
  try {
    await env.DB.prepare("DELETE FROM auth_rate_limits WHERE rate_key = ?")
      .bind(String(rateKey))
      .run();
  } catch {}
}

export async function issueToken(env, username, role, actorType = "human") {
  const secret = String(env?.AUTH_HMAC_SECRET || "").trim();
  if (!secret || secret === FORBIDDEN_DEFAULT_SECRET) {
    throw new Error("服务端未配置有效的 AUTH_HMAC_SECRET，禁止签发令牌");
  }
  const normalizedActor = actorType === "ai" || username === "ai-director" ? "ai" : "human";
  const payload = JSON.stringify({
    u: username,
    r: role,
    at: normalizedActor,
    jti: crypto.randomUUID().slice(0, 12),
    exp: Date.now() + 7 * 24 * 3600 * 1000,
  });
  const body = b64urlEncodeText(payload);
  const sig = await hmacSign(secret, body);
  return `${body}.${sig}`;
}

export async function verifyAuth(request, env) {
  const hdr = request?.headers?.get?.("Authorization") || "";
  const token = hdr.startsWith("Bearer ") ? hdr.slice(7).trim() : "";
  if (!token) return null;

  const aiDirectorToken = String(env?.AI_DIRECTOR_TOKEN || "").trim();
  if (aiDirectorToken && timingSafeEqualStr(token, aiDirectorToken)) {
    return {
      username: "ai-director",
      role: "AI 导演",
      actorType: "ai",
      jti: "ai-static",
    };
  }

  const secret = String(env?.AUTH_HMAC_SECRET || "").trim();
  if (!secret || secret === FORBIDDEN_DEFAULT_SECRET) return null;

  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0 || dotIdx !== token.lastIndexOf(".")) return null;
  const body = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!body || !sig) return null;

  const expected = await hmacSign(secret, body);
  if (!timingSafeEqualStr(sig, expected)) return null;

  try {
    const data = JSON.parse(b64urlDecodeText(body));
    if (!data || !data.u || !data.exp || Date.now() > data.exp) return null;
    const actorType = data.at === "ai" || data.u === "ai-director" ? "ai" : "human";
    return {
      username: data.u,
      role: data.r || "成员",
      actorType,
      jti: data.jti || "",
    };
  } catch {
    return null;
  }
}

export function hasEnvKey(env, keyName) {
  if (!keyName) return true;
  if (keyName === "LLM_OPTIONAL") return true;
  const val = env?.[keyName];
  return Boolean(val && String(val).trim());
}

export function getCloudStatus(env) {
  const authCheck = checkAuthConfig(env);
  return {
    version: "3.2.0",
    authConfigured: authCheck.ok,
    weakSecret: Boolean(authCheck.weakSecret),
    hasD1: Boolean(env?.DB),
    hasR2: Boolean(env?.ASSETS_BUCKET),
    hasFalKey: hasEnvKey(env, "FAL_KEY"),
    hasRunwayKey: hasEnvKey(env, "RUNWAYML_API_SECRET"),
    hasNotionToken: hasEnvKey(env, "NOTION_TOKEN"),
    hasElevenLabsKey: hasEnvKey(env, "ELEVENLABS_API_KEY"),
    hasOpenAiKey: hasEnvKey(env, "OPENAI_API_KEY"),
    hasGeminiKey: hasEnvKey(env, "GEMINI_API_KEY"),
    r2PublicDomain: env?.R2_PUBLIC_DOMAIN || "https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev",
  };
}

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
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, X-API-Key, X-Actor, Mcp-Session-Id, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Last-Event-ID, Accept",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, MCP-Protocol-Version",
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

function hasApiKeyHeader(request) {
  const auth = String(request?.headers?.get?.("Authorization") || "").trim();
  const xKey = String(request?.headers?.get?.("X-API-Key") || "").trim();
  return auth.startsWith("Bearer ws_live_") || xKey.startsWith("ws_live_");
}

export function getCorsHeaders(request, env) {
  const origin = request?.headers?.get?.("Origin") || "";
  let allowOrigin = DEFAULT_ALLOWED_ORIGIN;
  if (isAllowedOrigin(origin, env)) {
    allowOrigin = origin;
  } else if (origin && hasApiKeyHeader(request)) {
    // 外部 AI 客户端（MCP Inspector / Dify Web / Custom Actions）通过显式 ws_live_ 密钥调用（无 Cookie 凭据泄露风险）
    allowOrigin = origin;
  }
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Authorization, X-API-Key, X-Actor, Mcp-Session-Id, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Last-Event-ID, Accept",
    "Access-Control-Expose-Headers": "Mcp-Session-Id, MCP-Protocol-Version",
    Vary: "Origin",
  };
}

export function getMcpCorsHeaders(request) {
  const origin = String(request?.headers?.get?.("Origin") || "").trim();
  return {
    "Access-Control-Allow-Origin": origin || "*",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Authorization, X-API-Key, X-Actor, Mcp-Session-Id, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Last-Event-ID, Accept",
    "Access-Control-Expose-Headers": "Mcp-Session-Id, MCP-Protocol-Version",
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

export const ALL_API_SCOPES = [
  {
    id: "brand:read",
    label: "品牌与产品知识读取",
    desc: "读取品牌宪章、红线、VI 字标印章、SKU 物理规格、签约模特与知识库",
  },
  {
    id: "assets:read",
    label: "数字资产库检索",
    desc: "检索 R2 全域数字资产（图片/视频/实拍底片/音频）与 Notion 镜像库",
  },
  {
    id: "projects:read",
    label: "企划与审片读取",
    desc: "读取平面/视频项目、分镜表、候选母板、视频 Take 与审片进度摘要",
  },
  {
    id: "knowledge:write",
    label: "品牌知识与预设共创",
    desc: "沉淀实战经验、Prompt 配方与市场文案（核心红线/VI/物理规格变更自动转入待审批）",
  },
  {
    id: "assets:write",
    label: "资产整理与审片批注",
    desc: "为 R2 资产打标签、标记生活比例/眼神标签、修改筛选状态与提交审片批注",
  },
  {
    id: "projects:write",
    label: "剧本与分镜编排",
    desc: "新建/更新广告企划、发布三轨分镜包、调整镜头轨道模式与画布拓扑（受人工锁保护）",
  },
  {
    id: "generation:run",
    label: "付费 AI 生图/生视频执行",
    desc: "调用 Flux / GPT Image 2.6 / Runway / Kling / Seedance 引擎生成物料（受每日美元限额风控）",
  },
  {
    id: "admin:manage",
    label: "主理人治理与密钥签发",
    desc: "签发/吊销团队 API Key、审批核心品牌红线提案、回滚知识版本与新建 SKU 主档案",
  },
];

const VALID_SCOPE_SET = new Set(ALL_API_SCOPES.map((s) => s.id));

export const ROLE_PRESET_META = {
  viewer: {
    id: "viewer",
    label: "只读检索员 (Viewer)",
    defaultBudgetUsd: 0,
    scopes: ["brand:read", "assets:read", "projects:read"],
    desc: "适合文案/运营/外部协作 AI：可查全套品牌规范、SKU 规格、R2 物料与项目进度，不可改动数据或产生费用。",
  },
  contributor: {
    id: "contributor",
    label: "知识与物料共创 (Contributor)",
    defaultBudgetUsd: 0,
    scopes: ["brand:read", "assets:read", "projects:read", "knowledge:write", "assets:write"],
    desc: "适合设计师/策划/本地化运营 AI：可沉淀品牌实战经验、提议新标准、整理资产标签与写审片批注，零生成花销。",
  },
  producer: {
    id: "producer",
    label: "AI 制作编导 (Producer)",
    defaultBudgetUsd: 10,
    scopes: [
      "brand:read",
      "assets:read",
      "projects:read",
      "knowledge:write",
      "assets:write",
      "projects:write",
      "generation:run",
    ],
    desc: "适合核心编导/视觉设计师 AI：可发布分镜、调用生图/换物/生视频引擎，受单日美元额度与人工接管锁双重保护。",
  },
  admin: {
    id: "admin",
    label: "主理人全权 (Admin)",
    defaultBudgetUsd: 50,
    scopes: ALL_API_SCOPES.map((s) => s.id),
    desc: "主理人专属权限：可审批定版核心品牌红线、维护 SKU 主档案并管理团队密钥。",
  },
};

export function normalizeScopesList(rawScopes, fallbackPreset = "viewer") {
  let arr = [];
  if (Array.isArray(rawScopes)) {
    arr = rawScopes;
  } else if (typeof rawScopes === "string" && rawScopes.trim()) {
    try {
      const parsed = JSON.parse(rawScopes);
      if (Array.isArray(parsed)) arr = parsed;
    } catch {}
  }
  const filtered = Array.from(
    new Set(arr.map((x) => String(x || "").trim()).filter((x) => VALID_SCOPE_SET.has(x)))
  );
  if (filtered.length > 0) return filtered;
  const preset = ROLE_PRESET_META[fallbackPreset] || ROLE_PRESET_META.viewer;
  return [...preset.scopes];
}

export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(String(text || ""));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const arr = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < arr.length; i++) {
    hex += arr[i].toString(16).padStart(2, "0");
  }
  return hex;
}

export async function generateTeamApiKey() {
  const rand = crypto.getRandomValues(new Uint8Array(24));
  let hex = "";
  for (let i = 0; i < rand.length; i++) {
    hex += rand[i].toString(16).padStart(2, "0");
  }
  const rawKey = `ws_live_${hex}`;
  const keyPrefix = `${rawKey.slice(0, 12)}...${rawKey.slice(-4)}`;
  const keyHash = await sha256Hex(rawKey);
  return { rawKey, keyPrefix, keyHash };
}

export function isStudioAdmin(user, env = null) {
  if (!user) return false;
  if (Array.isArray(user.scopes) && user.scopes.includes("admin:manage")) return true;
  if (user.rolePreset === "admin") return true;
  if (user.actorType === "ai") return false;

  const uname = String(user.username || "").trim().toLowerCase();
  const urole = String(user.role || "").trim();
  const adminPattern = /(主理人|管理员|创始人|总监|admin|owner|founder)/i;
  if (uname === "chris" || uname === "admin" || uname === "owner" || adminPattern.test(urole)) {
    return true;
  }

  // 安全兜底：若 STUDIO_USERS_JSON 中没有任何账号命中上述主理人特征，则将首个非 AI 人类账号视为主理人，防止被锁在门外
  if (env) {
    const users = getUsersMap(env);
    if (users && typeof users === "object") {
      const entries = Object.entries(users).filter(([k, v]) => {
        const isAi = (typeof v === "object" && v?.actor === "ai") || k === "ai-director";
        return !isAi;
      });
      const anyExplicitAdmin = entries.some(([k, v]) => {
        const kl = k.toLowerCase();
        const rl = typeof v === "object" ? String(v?.role || "") : "";
        return kl === "chris" || kl === "admin" || kl === "owner" || adminPattern.test(rl);
      });
      if (!anyExplicitAdmin && entries.length > 0 && entries[0][0].toLowerCase() === uname) {
        return true;
      }
    }
  }
  return false;
}

export function hasScope(user, requiredScope, env = null) {
  if (!user) return false;
  if (!requiredScope) return true;
  if (user.authMethod === "session") {
    if (requiredScope === "admin:manage") return isStudioAdmin(user, env);
    return true;
  }
  if (Array.isArray(user.scopes)) {
    if (user.scopes.includes("admin:manage")) return true;
    return user.scopes.includes(requiredScope);
  }
  return false;
}

export function canAccessSku(user, skuId) {
  if (!user) return false;
  const target = String(skuId || "").trim();
  if (!target || target === "GLOBAL" || target === "GLOBAL_VI" || target === "ALL") return true;
  if (!Array.isArray(user.allowedSkuIds) || user.allowedSkuIds.length === 0) return true;
  return user.allowedSkuIds.includes(target);
}

export function extractBearerOrApiKey(request) {
  const hdr = String(request?.headers?.get?.("Authorization") || "").trim();
  if (hdr.toLowerCase().startsWith("bearer ")) {
    const tok = hdr.slice(7).trim();
    if (tok) return tok;
  }
  const xKey = String(request?.headers?.get?.("X-API-Key") || "").trim();
  if (xKey) return xKey;
  return "";
}

export async function verifyAuth(request, env) {
  const token = extractBearerOrApiKey(request);
  if (!token) return null;

  // 1. v4.6 团队成员专属 API Key (ws_live_...) — 基于 SHA-256 查表 + Scope + 过期/吊销校验
  if (token.startsWith("ws_live_")) {
    if (!env?.DB || token.length < 24) return null;
    try {
      const keyHash = await sha256Hex(token);
      const row = await env.DB.prepare("SELECT * FROM api_keys WHERE key_hash = ? LIMIT 1")
        .bind(keyHash)
        .first();
      if (!row || row.status !== "active") return null;
      if (row.expires_at && String(row.expires_at).trim()) {
        const expMs = Date.parse(String(row.expires_at).trim());
        if (Number.isFinite(expMs) && expMs <= Date.now()) return null;
      }
      const rolePreset = ROLE_PRESET_META[row.role_preset] ? row.role_preset : "viewer";
      const scopes = normalizeScopesList(row.scopes_json, rolePreset);
      let allowedSkuIds = [];
      try {
        const parsedSkus = JSON.parse(row.allowed_sku_ids_json || "[]");
        if (Array.isArray(parsedSkus)) {
          allowedSkuIds = parsedSkus.map((s) => String(s || "").trim()).filter(Boolean);
        }
      } catch {}
      const isAdminKey = rolePreset === "admin" || scopes.includes("admin:manage");
      return {
        username: row.member_name || "team-member",
        displayName: row.name || row.member_name || "Team AI",
        role: ROLE_PRESET_META[rolePreset]?.label || rolePreset,
        rolePreset,
        actorType: isAdminKey ? "human" : "ai",
        isMcpAgent: true,
        authMethod: "api_key",
        apiKeyId: row.id,
        keyPrefix: row.key_prefix || "",
        scopes,
        allowedSkuIds,
        dailyBudgetUsd: Number(row.daily_budget_usd ?? 0),
        jti: row.id,
      };
    } catch {
      return null;
    }
  }

  // 2. 独立静态 AI_DIRECTOR_TOKEN 兼容
  const aiDirectorToken = String(env?.AI_DIRECTOR_TOKEN || "").trim();
  if (aiDirectorToken && timingSafeEqualStr(token, aiDirectorToken)) {
    return {
      username: "ai-director",
      role: "AI 导演",
      rolePreset: "producer",
      actorType: "ai",
      authMethod: "static_ai_token",
      scopes: [...ROLE_PRESET_META.producer.scopes],
      allowedSkuIds: [],
      dailyBudgetUsd: -1,
      jti: "ai-static",
    };
  }

  // 3. 工作台网页端用户名+密码登录签发的 HMAC-SHA256 会话令牌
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
    const baseUser = {
      username: data.u,
      role: data.r || "成员",
      actorType,
      authMethod: "session",
      jti: data.jti || "",
      allowedSkuIds: [],
      dailyBudgetUsd: -1,
    };
    const adminFlag = isStudioAdmin(baseUser, env);
    baseUser.isAdmin = adminFlag;
    baseUser.rolePreset = adminFlag ? "admin" : actorType === "ai" ? "producer" : "producer";
    baseUser.scopes = adminFlag
      ? [...ROLE_PRESET_META.admin.scopes]
      : [...ROLE_PRESET_META.producer.scopes];
    return baseUser;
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
    version: "4.6.0",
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
    mcpEnabled: true,
    r2PublicDomain: env?.R2_PUBLIC_DOMAIN || "https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev",
  };
}

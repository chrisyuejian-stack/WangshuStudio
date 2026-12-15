/**
 * 望舒 WangShu Creative OS v3.0 — 基础用户名 + 密码鉴权模块
 * 严格遵循 AGENTS.md：使用 STUDIO_USERS_JSON + WebCrypto HMAC-SHA256 Token，严禁引入 Cloudflare Access
 */

export const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

export function jsonResp(data, status = 200) {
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

export async function issueToken(env, username, role) {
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

export async function verifyAuth(request, env) {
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

export function getUsersMap(env) {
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

export function hasEnvKey(env, keyName) {
  if (!keyName) return true;
  if (keyName === "LLM_OPTIONAL") return true;
  const val = env?.[keyName];
  return Boolean(val && String(val).trim());
}

export function getCloudStatus(env) {
  return {
    version: "3.0.0",
    hasD1: Boolean(env.DB),
    hasR2: Boolean(env.ASSETS_BUCKET),
    hasFalKey: hasEnvKey(env, "FAL_KEY"),
    hasRunwayKey: hasEnvKey(env, "RUNWAYML_API_SECRET"),
    hasNotionToken: hasEnvKey(env, "NOTION_TOKEN"),
    hasElevenLabsKey: hasEnvKey(env, "ELEVENLABS_API_KEY"),
    hasOpenAiKey: hasEnvKey(env, "OPENAI_API_KEY"),
    hasGeminiKey: hasEnvKey(env, "GEMINI_API_KEY"),
    r2PublicDomain: env.R2_PUBLIC_DOMAIN || "https://pub-cb8085d07cfe416b8c57376aa354818b.r2.dev",
  };
}

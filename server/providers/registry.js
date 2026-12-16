/**
 * 望舒 WangShu Creative OS v3.1 — 可插拔多 AI 引擎网关 (Pluggable Provider Registry)
 *
 * 设计目标：
 *  1. 统一管理平面广告生图、多参考图（模特+SKU产品）同框融合、抠图放大、多引擎视频化（首尾帧/续写/实拍替换）、俄语配音与音效工具
 *  2. 支持 fal.ai Webhook 回调、确定性 Seed 锁定与透传、实时单价预估与成本追踪
 *  3. 所有第三方密钥严格通过服务端 env.* 读取，绝不暴露给浏览器
 */

import { hasEnvKey } from "../auth.js";
import { uploadBytesToR2 } from "../r2_explorer.js";
import { buildAlephRelightPrompt } from "../guardrails.js";

function buildOptionalSeedObj(input) {
  if (input?.seed !== undefined && input?.seed !== null && input?.seed !== "") {
    const num = Number(input.seed);
    if (!Number.isNaN(num)) {
      return { seed: num };
    }
  }
  return {};
}

const CAMERA_PRESET_PHRASES = {
  static_micro: "locked-off cinema tripod shot with subtle micro-breathing motion",
  静态微呼吸: "locked-off cinema tripod shot with subtle micro-breathing motion",
  固定微动: "locked-off cinema tripod shot with subtle micro-breathing motion",
  微呼吸: "locked-off cinema tripod shot with subtle micro-breathing motion",
  slow_push: "slow smooth cinema dolly push-in toward subject",
  缓慢推镜: "slow smooth cinema dolly push-in toward subject",
  慢推: "slow smooth cinema dolly push-in toward subject",
  推进: "slow smooth cinema dolly push-in toward subject",
  gentle_pan: "gentle cinema horizontal pan across the frame",
  柔和横摇: "gentle cinema horizontal pan across the frame",
  慢摇: "gentle cinema horizontal pan across the frame",
  横摇: "gentle cinema horizontal pan across the frame",
  tracking: "smooth cinematic tracking shot following subject movement",
  跟随运镜: "smooth cinematic tracking shot following subject movement",
  跟拍: "smooth cinematic tracking shot following subject movement",
  跟镜: "smooth cinematic tracking shot following subject movement",
  orbit: "graceful slow arc orbit around the subject",
  环绕运镜: "graceful slow arc orbit around the subject",
  弧形环绕: "graceful slow arc orbit around the subject",
  环绕: "graceful slow arc orbit around the subject",
};

export function compileCameraPrompt(cameraControl) {
  if (!cameraControl) return "";
  let ctrl = cameraControl;
  if (typeof ctrl === "string") {
    const trimmed = ctrl.trim();
    if (!trimmed) return "";
    try {
      ctrl = JSON.parse(trimmed);
    } catch {
      const presetHit = CAMERA_PRESET_PHRASES[trimmed] || CAMERA_PRESET_PHRASES[trimmed.toLowerCase()];
      return presetHit ? `Camera motion: ${presetHit}.` : "";
    }
  }
  if (typeof ctrl !== "object" || Array.isArray(ctrl)) return "";

  const phrases = [];
  const rawPreset = String(ctrl.preset || "").trim();
  if (rawPreset) {
    const presetPhrase =
      CAMERA_PRESET_PHRASES[rawPreset] || CAMERA_PRESET_PHRASES[rawPreset.toLowerCase()];
    if (presetPhrase) {
      phrases.push(presetPhrase);
    } else if (/^[a-zA-Z0-9 _-]+$/.test(rawPreset)) {
      phrases.push(`cinematic ${rawPreset.replace(/[_-]+/g, " ")} camera move`);
    }
  }

  const addAxis = (val, posLabel, negLabel) => {
    if (val === undefined || val === null || val === "" || val === 0 || val === "0") return;
    const num = Number(val);
    if (!Number.isFinite(num) || num === 0) return;
    const mag = Math.abs(num);
    const intensity = mag >= 6 ? "steady" : mag >= 3 ? "smooth" : "subtle";
    phrases.push(`${intensity} ${num > 0 ? posLabel : negLabel}`);
  };

  addAxis(ctrl.pan, "pan right", "pan left");
  addAxis(ctrl.tilt, "tilt up", "tilt down");
  addAxis(ctrl.dolly, "dolly push-in", "dolly pull-back");
  addAxis(ctrl.zoom, "optical zoom in", "optical zoom out");
  addAxis(ctrl.orbit, "clockwise arc orbit", "counter-clockwise arc orbit");

  if (phrases.length === 0) return "";
  return `Camera motion: ${phrases.join(", ")}.`;
}

function applyCameraToPrompt(basePrompt, cameraControl, maxLen = 0) {
  const cam = compileCameraPrompt(cameraControl);
  let base = String(basePrompt || "").trim();
  if (!cam) return maxLen > 0 ? base.slice(0, maxLen) : base;
  if (!base) return maxLen > 0 ? cam.slice(0, maxLen) : cam;
  if (base.toLowerCase().includes(cam.toLowerCase())) {
    return maxLen > 0 ? base.slice(0, maxLen) : base;
  }
  if (maxLen > 0 && base.length + cam.length + 2 > maxLen) {
    base = base.slice(0, Math.max(0, maxLen - cam.length - 2)).trim();
  }
  const combined = base ? `${base} ${cam}` : cam;
  return maxLen > 0 ? combined.slice(0, maxLen) : combined;
}

export function extractFalOutput(provider, resData) {
  const data = resData?.payload && typeof resData.payload === "object" ? resData.payload : resData || {};
  const mediaOutput = provider?.mediaOutput || "";
  const seed =
    typeof data?.seed === "number"
      ? data.seed
      : typeof resData?.seed === "number"
        ? resData.seed
        : null;

  if (mediaOutput === "video") {
    const remoteUrl = data?.video?.url || data?.videos?.[0]?.url || "";
    return {
      remoteUrl,
      ext: "mp4",
      contentType: "video/mp4",
      seed,
    };
  }

  if (mediaOutput === "audio") {
    const remoteUrl = data?.audio?.url || data?.audio_file?.url || "";
    return {
      remoteUrl,
      ext: "mp3",
      contentType: "audio/mpeg",
      seed,
    };
  }

  const imgUrl = data?.images?.[0]?.url || data?.image?.url || "";
  if (imgUrl) {
    return {
      remoteUrl: imgUrl,
      ext: "png",
      contentType: "image/png",
      seed,
    };
  }

  const videoFallback = data?.video?.url || data?.videos?.[0]?.url || "";
  if (videoFallback) {
    return {
      remoteUrl: videoFallback,
      ext: "mp4",
      contentType: "video/mp4",
      seed,
    };
  }

  return {
    remoteUrl: "",
    ext: "png",
    contentType: "image/png",
    seed,
  };
}

async function submitFalQueue(env, endpointPath, payload, webhookUrl = "") {
  let url = `https://queue.fal.run/${endpointPath}`;
  const cleanWebhook = typeof webhookUrl === "string" ? webhookUrl.trim() : "";
  if (cleanWebhook && cleanWebhook.startsWith("https://")) {
    url += `?fal_webhook=${encodeURIComponent(cleanWebhook)}`;
  }
  const resp = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Key ${env.FAL_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  if (!resp.ok) {
    const errTxt = await resp.text();
    throw new Error(`fal.ai (${endpointPath}) 提交失败 (${resp.status}): ${errTxt.slice(0, 260)}`);
  }
  const q = await resp.json();
  return {
    mode: "async",
    externalId: q.request_id || "",
    statusUrl: q.status_url || "",
    responseUrl: q.response_url || "",
  };
}

const FLUX_KONTEXT_VALID_RATIOS = new Set([
  "21:9",
  "16:9",
  "4:3",
  "3:2",
  "1:1",
  "2:3",
  "3:4",
  "9:16",
  "9:21",
]);

/**
 * 归一化 Flux Kontext / Kontext Max Multi 的 aspect_ratio 枚举：
 * fal.ai 官方仅接受 21:9 / 16:9 / 4:3 / 3:2 / 1:1 / 2:3 / 3:4 / 9:16 / 9:21，
 * 传入 4:5 会直接触发 HTTP 422 校验失败，此处自动平滑映射至最接近的 3:4 竖版。
 */
export function normalizeFluxKontextAspectRatio(rawRatio, fallback = "9:16") {
  const s = String(rawRatio || "").trim();
  if (!s || s === "原图比例" || s.toLowerCase() === "auto") return undefined;
  if (FLUX_KONTEXT_VALID_RATIOS.has(s)) return s;
  if (s === "4:5") return "3:4";
  if (s === "5:4") return "4:3";
  return fallback && FLUX_KONTEXT_VALID_RATIOS.has(fallback) ? fallback : undefined;
}

/**
 * 归一化 GPT Image 2.6 Edit / FLUX.2 Pro Edit 的 image_size 枚举：
 * 支持 auto / square_hd / square / portrait_4_3 / portrait_16_9 / landscape_4_3 / landscape_16_9
 */
export function normalizeEditImageSize(rawRatio, fallback = "auto") {
  const s = String(rawRatio || "").trim().toLowerCase();
  if (!s || s === "原图比例" || s === "auto") return "auto";
  if (
    [
      "square_hd",
      "square",
      "portrait_4_3",
      "portrait_16_9",
      "landscape_4_3",
      "landscape_16_9",
    ].includes(s)
  ) {
    return s;
  }
  const map = {
    "9:16": "portrait_16_9",
    "2:3": "portrait_4_3",
    "3:4": "portrait_4_3",
    "4:5": "portrait_4_3",
    "1:1": "square_hd",
    "16:9": "landscape_16_9",
    "4:3": "landscape_4_3",
    "5:4": "landscape_4_3",
    "3:2": "landscape_4_3",
  };
  return map[s] || fallback || "auto";
}

/**
 * 完整解析 fal.ai Webhook / Queue 失败载荷中的 detail（不再吞掉 payload.detail 只留裸 status code）
 */
export function formatFalErrorMessage(errObj, payloadObj = null) {
  const baseErr =
    typeof errObj === "string"
      ? errObj.trim()
      : errObj && typeof errObj === "object"
        ? String(errObj.message || errObj.detail || JSON.stringify(errObj)).trim()
        : "";

  let detailText = "";
  const rawDetail = payloadObj?.detail ?? payloadObj?.error ?? payloadObj?.message ?? null;
  if (Array.isArray(rawDetail)) {
    detailText = rawDetail
      .map((item) => {
        if (typeof item === "string") return item;
        const loc = Array.isArray(item?.loc) ? item.loc.filter((x) => x !== "body").join(".") : "";
        const msg = item?.msg || item?.message || item?.type || JSON.stringify(item);
        return loc ? `${loc}: ${msg}` : String(msg);
      })
      .filter(Boolean)
      .join("; ");
  } else if (typeof rawDetail === "string") {
    detailText = rawDetail.trim();
  } else if (rawDetail && typeof rawDetail === "object") {
    detailText = String(rawDetail.msg || rawDetail.message || JSON.stringify(rawDetail)).trim();
  }

  let combined = baseErr || "fal 任务执行失败";
  if (detailText && !combined.includes(detailText.slice(0, 40))) {
    combined = `${combined} | ${detailText}`;
  }

  const low = combined.toLowerCase();
  let hint = "";
  if (low.includes("dimension") && low.includes("mask")) {
    hint = "（蒙版与底图分辨率不一致）";
  } else if (low.includes("aspect_ratio")) {
    hint = "（画幅比例不在引擎枚举范围内）";
  } else if (low.includes("content_policy") || low.includes("nsfw") || low.includes("safety") || low.includes("moderation")) {
    hint = "（触发上游内容安全过滤，建议点击「安全化改写重绘」）";
  } else if (low.includes("403") || low.includes("forbidden")) {
    hint = "（上游接口或素材抓取 403 限流/拒绝，可重试）";
  }

  return `${combined}${hint}`.slice(0, 480);
}

async function pollFalQueue(env, job, extractOutputFn) {
  if (!env.FAL_KEY || !job.status_url) return { status: job.status };
  const stResp = await fetch(job.status_url, {
    headers: { Authorization: `Key ${env.FAL_KEY}` },
  });
  if (!stResp.ok) return { status: job.status };
  const st = await stResp.json();

  if (st.status === "COMPLETED") {
    const resResp = await fetch(job.response_url, {
      headers: { Authorization: `Key ${env.FAL_KEY}` },
    });
    if (!resResp.ok) {
      let errPayload = null;
      const txt = await resResp.text();
      try {
        errPayload = JSON.parse(txt);
      } catch {}
      return {
        status: "FAILED",
        errorMsg: formatFalErrorMessage(`fal 结果读取失败 (${resResp.status})`, errPayload || { detail: txt.slice(0, 240) }),
      };
    }
    const resData = await resResp.json();
    const extracted = extractOutputFn(resData);
    if (!extracted?.remoteUrl) {
      return { status: "FAILED", errorMsg: "fal 队列已完成但未返回媒体 URL" };
    }
    const seed =
      typeof extracted.seed === "number"
        ? extracted.seed
        : typeof resData?.seed === "number"
          ? resData.seed
          : null;
    return {
      status: "SUCCEEDED",
      remoteUrl: extracted.remoteUrl,
      ext: extracted.ext,
      contentType: extracted.contentType,
      seed,
    };
  }
  if (st.status === "FAILED") {
    let errPayload = st.payload || null;
    if (!errPayload && job.response_url) {
      try {
        const errResp = await fetch(job.response_url, {
          headers: { Authorization: `Key ${env.FAL_KEY}` },
        });
        const txt = await errResp.text();
        try {
          errPayload = JSON.parse(txt);
        } catch {
          if (txt) errPayload = { detail: txt.slice(0, 260) };
        }
      } catch {}
    }
    return { status: "FAILED", errorMsg: formatFalErrorMessage(st.error || "fal 任务执行失败", errPayload) };
  }
  if (st.status === "IN_PROGRESS") {
    return { status: "RUNNING" };
  }
  return { status: "QUEUED" };
}

function ratioToRunway(ratio = "9:16") {
  const map = {
    "9:16": "720:1280",
    "16:9": "1280:720",
    "1:1": "960:960",
    "4:5": "832:1104",
    "3:4": "832:1104",
    "720:1280": "720:1280",
    "1280:720": "1280:720",
  };
  return map[ratio] || "720:1280";
}

export function normalizeKlingO3Elements(elements = []) {
  if (!Array.isArray(elements)) return [];
  const rawList = elements.filter((el) => el !== null && el !== undefined);
  if (rawList.length === 0) return [];
  const normalized = [];
  for (let i = 0; i < rawList.length; i++) {
    const el = rawList[i];
    if (typeof el === "string") {
      const u = el.trim();
      if (u) normalized.push({ frontal_image_url: u, reference_image_urls: [] });
      continue;
    }
    if (typeof el !== "object") continue;
    const urlsArr = Array.isArray(el.urls) ? el.urls.map((u) => String(u || "").trim()).filter(Boolean) : [];
    const frontal = String(
      el.frontal_image_url || urlsArr[0] || el.image_url || el.r2_url || el.url || ""
    ).trim();
    if (!frontal) {
      const tagInfo = el.tag || el.label || `#${i + 1}`;
      throw new Error(`Kling O3 Pro @Element (${tagInfo}) 缺少有效的正面参考图 URL (frontal_image_url / urls[0])`);
    }
    const refUrls = (
      Array.isArray(el.reference_image_urls) && el.reference_image_urls.length > 0
        ? el.reference_image_urls
        : urlsArr.slice(1, 4)
    )
      .map((u) => String(u || "").trim())
      .filter(Boolean)
      .slice(0, 3);
    normalized.push({
      frontal_image_url: frontal,
      reference_image_urls: refUrls,
    });
  }
  if (rawList.length > 0 && normalized.length === 0) {
    throw new Error("Kling O3 Pro 传入的 @Element 列表不包含任何有效正面参考图 URL (frontal_image_url)");
  }
  return normalized;
}

export const PROVIDERS = [
  // ==================== 1. 商业平面与母板图像引擎 ====================
  {
    id: "fal:flux-kontext",
    legacyAliases: ["fal-ai/flux-pro/kontext"],
    name: "Flux Pro Kontext（单图连续性微调）",
    vendor: "fal.ai",
    capability: "image.edit",
    mediaOutput: "image",
    secretKey: "FAL_KEY",
    badge: "主力母板",
    description: "基于单张模特锁脸图或母板衍生新角度、新妆效，严格保持人物骨相与 3200K 光影连贯。",
    supportedRatios: ["9:16", "4:5", "1:1", "16:9", "3:4"],
    maxRefImages: 1,
    pricing: { unit: "image", usd: 0.04 },
    async submit(env, input) {
      const primaryImage = input.imageUrls?.[0] || input.imageUrl;
      if (!primaryImage) throw new Error("请提供至少 1 张参考图像 URL");
      const safeRatio = normalizeFluxKontextAspectRatio(input.aspectRatio, "9:16");
      return submitFalQueue(
        env,
        "fal-ai/flux-pro/kontext",
        {
          prompt: input.prompt,
          image_url: primaryImage,
          ...(safeRatio ? { aspect_ratio: safeRatio } : {}),
          output_format: "png",
          safety_tolerance: "5",
          ...buildOptionalSeedObj(input),
        },
        input.webhookUrl
      );
    },
    async poll(env, job) {
      return pollFalQueue(env, job, (d) => extractFalOutput(this, d));
    },
  },
  {
    id: "fal:flux-kontext-multi",
    legacyAliases: ["fal-ai/flux-pro/kontext/max/multi"],
    name: "Flux Kontext Max Multi（模特 + SKU 多图融合）",
    vendor: "fal.ai",
    capability: "image.multi_ref",
    mediaOutput: "image",
    secretKey: "FAL_KEY",
    badge: "SKU 同框旗舰",
    description: "同时输入「签约模特锁脸基准图 + SKU 官方白底图/手持尺度图 + 场景参考图」，精准合成人货同框高定广告大片。",
    supportedRatios: ["9:16", "3:4", "1:1", "16:9", "4:5"],
    maxRefImages: 4,
    pricing: { unit: "image", usd: 0.08 },
    async submit(env, input) {
      const urls = (input.imageUrls || []).filter(Boolean);
      if (urls.length === 0 && input.imageUrl) urls.push(input.imageUrl);
      if (urls.length === 0) throw new Error("多图融合需至少选择 1~4 张参考图（如模特图 + SKU 参考图）");
      const safeRatio = normalizeFluxKontextAspectRatio(input.aspectRatio, "3:4");
      return submitFalQueue(
        env,
        "fal-ai/flux-pro/kontext/max/multi",
        {
          prompt: input.prompt,
          image_urls: urls.slice(0, 4),
          ...(safeRatio ? { aspect_ratio: safeRatio } : {}),
          output_format: "png",
          safety_tolerance: "5",
          ...buildOptionalSeedObj(input),
        },
        input.webhookUrl
      );
    },
    async poll(env, job) {
      return pollFalQueue(env, job, (d) => extractFalOutput(this, d));
    },
  },
  {
    id: "fal:gpt-image-2.6-edit",
    legacyAliases: ["openai/gpt-image-2.6/flare/edit", "openai/gpt-image-2/edit", "fal:gpt-image-2-edit"],
    name: "GPT Image 2.6 Edit（真品 SKU 参考图 + 局部蒙版 · 推荐）",
    vendor: "fal.ai",
    capability: "image.inpaint",
    mediaOutput: "image",
    secretKey: "FAL_KEY",
    badge: "真品换物旗舰",
    description:
      "同时读取原底图 + 望舒真实 SKU 参考图 + 局部黑白蒙版（白区编辑 / 黑区像素锁死），原生支持中文修图指令与「望舒 / WANGSHU」精准印刷字标还原。",
    supportedRatios: ["原图比例", "9:16", "3:4", "1:1", "16:9", "4:3"],
    maxRefImages: 16,
    pricing: { unit: "image", usd: 0.16 },
    async submit(env, input) {
      const urls = (input.imageUrls || []).filter(Boolean);
      if (urls.length === 0 && input.imageUrl) urls.push(input.imageUrl);
      if (urls.length === 0) throw new Error("GPT Image 2.6 Edit 需提供至少 1 张底图/参考图 URL");
      const maskUrl = String(input.maskUrl || "").trim();
      const imageSize = input.preserveBaseSize ? "auto" : normalizeEditImageSize(input.aspectRatio, "auto");
      return submitFalQueue(
        env,
        "openai/gpt-image-2.6/flare/edit",
        {
          prompt: input.prompt,
          image_urls: urls.slice(0, 16),
          ...(maskUrl ? { mask_url: maskUrl } : {}),
          image_size: imageSize,
          quality: input.quality || "high",
          reasoning_effort: input.reasoningEffort || "high",
          output_format: "png",
          enable_safety_checker: true,
        },
        input.webhookUrl
      );
    },
    async poll(env, job) {
      return pollFalQueue(env, job, (d) => extractFalOutput(this, d));
    },
  },
  {
    id: "fal:flux-2-pro-edit",
    legacyAliases: ["fal-ai/flux-2-pro/edit"],
    name: "FLUX.2 Pro Edit（多图真品融合 / 缩比改光影）",
    vendor: "fal.ai",
    capability: "image.multi_ref",
    mediaOutput: "image",
    secretKey: "FAL_KEY",
    badge: "多图融合",
    description:
      "Black Forest Labs 新一代多图参考编辑引擎，无需硬蒙版即可按真品 SKU 图整体缩比、重算桌面倒影/接触阴影并保持 3200K 光影连贯。",
    supportedRatios: ["原图比例", "9:16", "3:4", "1:1", "16:9", "4:3"],
    maxRefImages: 8,
    pricing: { unit: "image", usd: 0.05 },
    async submit(env, input) {
      const urls = (input.imageUrls || []).filter(Boolean);
      if (urls.length === 0 && input.imageUrl) urls.push(input.imageUrl);
      if (urls.length === 0) throw new Error("FLUX.2 Pro Edit 需提供至少 1 张参考图 URL");
      const imageSize = input.preserveBaseSize ? "auto" : normalizeEditImageSize(input.aspectRatio, "auto");
      return submitFalQueue(
        env,
        "fal-ai/flux-2-pro/edit",
        {
          prompt: input.prompt,
          image_urls: urls.slice(0, 8),
          image_size: imageSize,
          output_format: "png",
          safety_tolerance: "5",
          ...buildOptionalSeedObj(input),
        },
        input.webhookUrl
      );
    },
    async poll(env, job) {
      return pollFalQueue(env, job, (d) => extractFalOutput(this, d));
    },
  },
  {
    id: "fal:flux-pro-fill",
    legacyAliases: ["fal-ai/flux-pro/v1/fill"],
    name: "Flux Pro Fill（仅纯文字补洞 · 不看 SKU 图）",
    vendor: "fal.ai",
    capability: "image.inpaint",
    mediaOutput: "image",
    secretKey: "FAL_KEY",
    badge: "纯文字补洞",
    description:
      "纯文字驱动的局部蒙版填充（不支持传入 SKU 参考图），仅建议用于消除背景杂物或微小瑕疵，不推荐用于替换定制包材产品。",
    supportedRatios: ["原图比例"],
    maxRefImages: 1,
    pricing: { unit: "image", usd: 0.05 },
    async submit(env, input) {
      const primaryImage = input.imageUrl || input.imageUrls?.[0];
      const maskUrl = String(input.maskUrl || "").trim();
      if (!primaryImage) throw new Error("Flux Pro Fill 需要提供底图 URL (imageUrl)");
      if (!maskUrl) throw new Error("Flux Pro Fill 需要提供局部涂抹蒙版 URL (maskUrl)");
      return submitFalQueue(
        env,
        "fal-ai/flux-pro/v1/fill",
        {
          prompt: input.prompt,
          image_url: primaryImage,
          mask_url: maskUrl,
          output_format: "png",
          safety_tolerance: "5",
          ...buildOptionalSeedObj(input),
        },
        input.webhookUrl
      );
    },
    async poll(env, job) {
      return pollFalQueue(env, job, (d) => extractFalOutput(this, d));
    },
  },
  {
    id: "fal:birefnet",
    legacyAliases: ["fal-ai/birefnet/v2"],
    name: "BiRefNet v2（商品白底高精抠透明底）",
    vendor: "fal.ai",
    capability: "image.utility",
    mediaOutput: "transparent_png",
    secretKey: "FAL_KEY",
    badge: "电商抠图",
    description: "将新 SKU 实拍图或白底渲染图一键提取边缘干净的高清 Alpha 透明通道 PNG，用于海报合成与视频图层。",
    supportedRatios: ["原图比例"],
    maxRefImages: 1,
    pricing: { unit: "image", usd: 0.01 },
    async submit(env, input) {
      const primaryImage = input.imageUrls?.[0] || input.imageUrl;
      if (!primaryImage) throw new Error("请提供待抠图的原图 URL");
      return submitFalQueue(
        env,
        "fal-ai/birefnet/v2",
        {
          image_url: primaryImage,
        },
        input.webhookUrl
      );
    },
    async poll(env, job) {
      return pollFalQueue(env, job, (d) => extractFalOutput(this, d));
    },
  },
  {
    id: "fal:clarity-upscaler",
    legacyAliases: ["fal-ai/clarity-upscaler"],
    name: "Clarity Upscaler（商业级高清纹理放大）",
    vendor: "fal.ai",
    capability: "image.utility",
    mediaOutput: "image",
    secretKey: "FAL_KEY",
    badge: "4K 超分",
    description: "针对定稿海报与唇妆/瓷管微距母板做高清细节增强，提升丝绒、白瓷与皮肤毛孔质感。",
    supportedRatios: ["原图比例"],
    maxRefImages: 1,
    pricing: { unit: "image", usd: 0.03 },
    async submit(env, input) {
      const primaryImage = input.imageUrls?.[0] || input.imageUrl;
      if (!primaryImage) throw new Error("请提供待放大的原图 URL");
      return submitFalQueue(
        env,
        "fal-ai/clarity-upscaler",
        {
          image_url: primaryImage,
          prompt: input.prompt || "high resolution luxury cosmetics photography, natural skin pores, crisp porcelain and gold reflections",
        },
        input.webhookUrl
      );
    },
    async poll(env, job) {
      return pollFalQueue(env, job, (d) => extractFalOutput(this, d));
    },
  },

  // ==================== 2. 商业视频生成与实拍替换引擎 ====================
  {
    id: "runway:gen4.5",
    legacyAliases: ["gen4.5"],
    name: "Runway Gen-4.5（旗舰电影级图生视频）",
    vendor: "Runway",
    capability: "video.i2v",
    mediaOutput: "video",
    secretKey: "RUNWAYML_API_SECRET",
    badge: "电影主力",
    description: "欧洲艺术院线级呼吸感与光影层次，适合人物微表情、镜前定场与推门散景镜头，支持可选尾帧过渡。",
    supportedRatios: ["9:16", "16:9", "1:1", "4:5"],
    supportedDurations: [5, 10],
    maxRefImages: 2,
    supportsEndFrame: true,
    pricing: { unit: "second", usd: 0.12 },
    async submit(env, input) {
      const promptImage = input.imageUrls?.[0] || input.imageUrl;
      const endImage = String(input.endImageUrl || "").trim();
      const promptImagePayload = endImage
        ? [
            { uri: promptImage, position: "first" },
            { uri: endImage, position: "last" },
          ]
        : promptImage;
      const payload = {
        model: "gen4.5",
        promptImage: promptImagePayload,
        promptText: applyCameraToPrompt(input.prompt || "", input.cameraControl, 980),
        duration: Number(input.duration) || 5,
        ratio: ratioToRunway(input.aspectRatio),
        ...buildOptionalSeedObj(input),
      };
      const resp = await fetch("https://api.dev.runwayml.com/v1/image_to_video", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.RUNWAYML_API_SECRET}`,
          "X-Runway-Version": "2024-11-06",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      if (!resp.ok) throw new Error(`Runway Gen-4.5 提交失败: ${await resp.text()}`);
      const task = await resp.json();
      return { mode: "async", externalId: task.id || "" };
    },
    async poll(env, job) {
      return pollRunwayTask(env, job);
    },
  },
  {
    id: "runway:gen4_turbo",
    legacyAliases: ["gen4_turbo"],
    name: "Runway Gen-4 Turbo（快速试拍图生视频）",
    vendor: "Runway",
    capability: "video.i2v",
    mediaOutput: "video",
    secretKey: "RUNWAYML_API_SECRET",
    badge: "极速试拍",
    description: "高性价比快速验证运镜节奏与剪辑走位，支持首尾帧控制，适合正式出片前的多版本走位测试。",
    supportedRatios: ["9:16", "16:9", "1:1", "4:5"],
    supportedDurations: [5, 10],
    maxRefImages: 2,
    supportsEndFrame: true,
    isDraftTier: true,
    heroUpgradeTarget: "runway:gen4.5",
    pricing: { unit: "second", usd: 0.05 },
    async submit(env, input) {
      const promptImage = input.imageUrls?.[0] || input.imageUrl;
      const endImage = String(input.endImageUrl || "").trim();
      const promptImagePayload = endImage
        ? [
            { uri: promptImage, position: "first" },
            { uri: endImage, position: "last" },
          ]
        : promptImage;
      const payload = {
        model: "gen4_turbo",
        promptImage: promptImagePayload,
        promptText: applyCameraToPrompt(input.prompt || "", input.cameraControl, 980),
        duration: Number(input.duration) || 5,
        ratio: ratioToRunway(input.aspectRatio),
        ...buildOptionalSeedObj(input),
      };
      const resp = await fetch("https://api.dev.runwayml.com/v1/image_to_video", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.RUNWAYML_API_SECRET}`,
          "X-Runway-Version": "2024-11-06",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      if (!resp.ok) throw new Error(`Runway Gen-4 Turbo 提交失败: ${await resp.text()}`);
      const task = await resp.json();
      return { mode: "async", externalId: task.id || "" };
    },
    async poll(env, job) {
      return pollRunwayTask(env, job);
    },
  },
  {
    id: "fal:kling-v3-pro",
    legacyAliases: ["fal-ai/kling-video/v3/pro/image-to-video"],
    name: "可灵 Kling 3.0 Pro（手部持管 & 首尾帧视频）",
    vendor: "fal.ai",
    capability: "video.i2v",
    mediaOutput: "video",
    secretKey: "FAL_KEY",
    badge: "手部/产品强项",
    description: "共用现有 FAL_KEY 直接调用！极其擅长手指抽拉口红管身物理结构稳定度，支持传入可选尾帧实现首尾帧丝滑过渡。",
    supportedRatios: ["9:16", "16:9", "1:1"],
    supportedDurations: [5, 10],
    maxRefImages: 2,
    supportsEndFrame: true,
    pricing: { unit: "second", usd: 0.14 },
    async submit(env, input) {
      const startImage = input.imageUrls?.[0] || input.imageUrl;
      if (!startImage) throw new Error("Kling 3.0 Pro 需要提供起始首帧母板 URL");
      const prompt = applyCameraToPrompt(
        input.prompt || "Subtle cinematic motion, steady luxury product interaction",
        input.cameraControl
      );
      const payload = {
        start_image_url: startImage,
        prompt,
        duration: String(Number(input.duration) || 5),
        generate_audio: Boolean(input.generateAudio),
        ...buildOptionalSeedObj(input),
      };
      if (input.endImageUrl) {
        payload.end_image_url = input.endImageUrl;
      }
      if (input.negativePrompt && String(input.negativePrompt).trim()) {
        payload.negative_prompt = String(input.negativePrompt).trim();
      }
      if (input.cfgScale !== undefined && input.cfgScale !== null && input.cfgScale !== "") {
        const cfgNum = Number(input.cfgScale);
        if (Number.isFinite(cfgNum)) {
          payload.cfg_scale = Math.min(Math.max(cfgNum, 0), 1);
        }
      }
      return submitFalQueue(env, "fal-ai/kling-video/v3/pro/image-to-video", payload, input.webhookUrl);
    },
    async poll(env, job) {
      return pollFalQueue(env, job, (d) => extractFalOutput(this, d));
    },
  },
  {
    id: "fal:kling-o3-pro",
    legacyAliases: [
      "fal-ai/kling-video/o3/pro/image-to-video",
      "fal-ai/kling-video/o3/pro/reference-to-video",
    ],
    name: "Kling O3 Pro（@Element 元素绑定 / 多镜连拍 / 首尾帧）",
    vendor: "fal.ai",
    capability: "video.i2v",
    mediaOutput: "video",
    secretKey: "FAL_KEY",
    badge: "@Element 多镜旗舰",
    description: "支持 @Element 角色与 SKU 身份锁定、多镜连拍 (multi_prompt) 与首尾帧过渡，最高 15 秒电影级连贯生成。",
    supportedRatios: ["9:16", "16:9", "1:1"],
    supportedDurations: [5, 10, 15],
    maxRefImages: 4,
    supportsEndFrame: true,
    supportsElements: true,
    supportsMultiPrompt: true,
    pricing: { unit: "second", usd: 0.22 },
    async submit(env, input) {
      const startImage = input.imageUrls?.[0] || input.imageUrl || "";
      const rawElements = Array.isArray(input.elements) ? input.elements.filter(Boolean) : [];
      const elements = rawElements.length > 0 ? normalizeKlingO3Elements(rawElements) : [];
      const multiPrompt = Array.isArray(input.multiPrompt) ? input.multiPrompt.filter(Boolean) : [];
      const imageUrls = Array.isArray(input.imageUrls) ? input.imageUrls.filter(Boolean) : [];
      const dur = [5, 10, 15].includes(Number(input.duration))
        ? Number(input.duration)
        : Math.min(Math.max(Math.round(Number(input.duration) || 5), 5), 15);
      const promptText = applyCameraToPrompt(
        input.prompt || "Subtle cinematic motion, steady luxury product interaction",
        input.cameraControl
      );

      const useReferenceRoute = elements.length > 0 || multiPrompt.length > 0 || imageUrls.length > 1;
      if (useReferenceRoute) {
        const payload = {
          duration: String(dur),
          aspect_ratio: input.aspectRatio || "9:16",
          generate_audio: Boolean(input.generateAudio),
          ...buildOptionalSeedObj(input),
        };
        if (startImage) payload.start_image_url = startImage;
        if (input.endImageUrl) payload.end_image_url = input.endImageUrl;
        if (elements.length > 0) payload.elements = elements;
        if (imageUrls.length > 0) payload.image_urls = imageUrls.slice(0, 4);
        if (multiPrompt.length > 0) {
          payload.multi_prompt = multiPrompt;
          payload.shot_type = "customize";
        } else {
          payload.prompt = promptText;
        }
        return submitFalQueue(env, "fal-ai/kling-video/o3/pro/reference-to-video", payload, input.webhookUrl);
      }

      if (!startImage) throw new Error("Kling O3 Pro 需要提供起始首帧母板 URL");
      const payload = {
        image_url: startImage,
        prompt: promptText,
        duration: String(dur),
        generate_audio: Boolean(input.generateAudio),
        ...buildOptionalSeedObj(input),
      };
      if (input.endImageUrl) {
        payload.end_image_url = input.endImageUrl;
      }
      if (input.negativePrompt && String(input.negativePrompt).trim()) {
        payload.negative_prompt = String(input.negativePrompt).trim();
      }
      if (input.cfgScale !== undefined && input.cfgScale !== null && input.cfgScale !== "") {
        const cfgNum = Number(input.cfgScale);
        if (Number.isFinite(cfgNum)) {
          payload.cfg_scale = Math.min(Math.max(cfgNum, 0), 1);
        }
      }
      return submitFalQueue(env, "fal-ai/kling-video/o3/pro/image-to-video", payload, input.webhookUrl);
    },
    async poll(env, job) {
      return pollFalQueue(env, job, (d) => extractFalOutput(this, d));
    },
  },
  {
    id: "fal:kling-motion-control",
    legacyAliases: ["fal-ai/kling-video/v3/pro/motion-control"],
    name: "Kling v3 Motion Control（实拍动作迁移）",
    vendor: "fal.ai",
    capability: "video.performance",
    mediaOutput: "video",
    secretKey: "FAL_KEY",
    badge: "实拍动作迁移",
    description: "输入签约模特首帧母板 + 真人实拍动作视频，精准迁移手持涂抹、转身与肢体表演轨迹。",
    supportedRatios: ["9:16", "16:9", "1:1"],
    supportedDurations: [5, 10],
    maxRefImages: 1,
    supportsPerformanceVideo: true,
    supportsSourceVideo: true,
    pricing: { unit: "second", usd: 0.18 },
    async submit(env, input) {
      const startImage = input.imageUrls?.[0] || input.imageUrl;
      const perfVideo = input.performanceVideoUrl || input.sourceVideoUrl;
      if (!startImage) throw new Error("Kling Motion Control 需要提供首帧母板 URL");
      if (!perfVideo) throw new Error("Kling Motion Control 需要提供实拍参考动作视频 URL");
      const prompt = applyCameraToPrompt(
        input.prompt || "Natural luxury beauty gesture matching reference video motion",
        input.cameraControl
      );
      return submitFalQueue(
        env,
        "fal-ai/kling-video/v3/pro/motion-control",
        {
          image_url: startImage,
          video_url: perfVideo,
          prompt,
          character_orientation: "video",
          keep_original_sound: false,
          ...buildOptionalSeedObj(input),
        },
        input.webhookUrl
      );
    },
    async poll(env, job) {
      return pollFalQueue(env, job, (d) => extractFalOutput(this, d));
    },
  },
  {
    id: "fal:seedance-2.5",
    legacyAliases: [
      "bytedance/seedance-2.5/image-to-video",
      "bytedance/seedance-2.5/reference-to-video",
    ],
    name: "ByteDance Seedance 2.5（织物液体物理 + 原生音画同步旗舰）",
    vendor: "fal.ai",
    capability: "video.i2v",
    mediaOutput: "video",
    secretKey: "FAL_KEY",
    badge: "物理/音画旗舰",
    description: "丝绸垂坠、釉光流体与膏体物理高度逼真，支持最多 6 张参考图融合与原生环境音画同步。",
    supportedRatios: ["9:16", "16:9", "1:1", "4:5"],
    supportedDurations: [5, 10, 15],
    maxRefImages: 6,
    supportsEndFrame: true,
    supportsElements: true,
    pricing: { unit: "second", usd: 0.16 },
    async submit(env, input) {
      const startImage = String(input.imageUrls?.[0] || input.imageUrl || "").trim();
      const endImageUrl = String(input.endImageUrl || "").trim();
      const sourceVideoUrl = String(input.sourceVideoUrl || "").trim();
      const elements = Array.isArray(input.elements) ? input.elements.filter(Boolean) : [];
      const elementUrls = elements.flatMap((el) => {
        if (typeof el === "string") return [el];
        return [
          el?.frontal_image_url,
          el?.image_url,
          el?.r2_url,
          el?.url,
          ...(Array.isArray(el?.urls) ? el.urls : []),
          ...(Array.isArray(el?.reference_image_urls) ? el.reference_image_urls : []),
        ].filter(Boolean);
      });
      const baseRefs = Array.isArray(input.imageUrls) ? input.imageUrls.filter(Boolean) : [];
      const refUrls = [...new Set([startImage, ...baseRefs, ...elementUrls].filter(Boolean))];
      const primaryImage = startImage || refUrls[0] || "";
      if (!primaryImage && !sourceVideoUrl) {
        throw new Error("Seedance 2.5 需要提供起始首帧或参考图 URL");
      }
      const useRefRoute = refUrls.length > 1 || elements.length > 0 || Boolean(sourceVideoUrl);
      const rawDur = String(input.duration ?? "").trim().toLowerCase();
      const clampedDur =
        rawDur === "auto"
          ? "auto"
          : String(Math.min(Math.max(Math.round(Number(input.duration) || 5), 4), 30));
      const prompt = applyCameraToPrompt(
        input.prompt || "Luxury cosmetics editorial cinema shot with realistic silk, porcelain, and warm 3200K lighting",
        input.cameraControl
      );

      if (useRefRoute) {
        const imageUrls = [...new Set([startImage, ...baseRefs, ...elementUrls, endImageUrl].filter(Boolean))].slice(0, 30);
        const payload = {
          prompt,
          ...(imageUrls.length > 0 ? { image_urls: imageUrls } : {}),
          ...(sourceVideoUrl ? { video_urls: [sourceVideoUrl] } : {}),
          aspect_ratio: input.aspectRatio || "9:16",
          duration: clampedDur,
          resolution: input.resolution || "1080p",
          generate_audio: input.generateAudio !== false,
          ...buildOptionalSeedObj(input),
        };
        return submitFalQueue(env, "bytedance/seedance-2.5/reference-to-video", payload, input.webhookUrl);
      }

      const payload = {
        prompt,
        image_url: primaryImage,
        ...(endImageUrl ? { end_image_url: endImageUrl } : {}),
        aspect_ratio: "auto",
        duration: clampedDur,
        resolution: input.resolution || "1080p",
        generate_audio: input.generateAudio !== false,
        ...buildOptionalSeedObj(input),
      };
      return submitFalQueue(env, "bytedance/seedance-2.5/image-to-video", payload, input.webhookUrl);
    },
    async poll(env, job) {
      return pollFalQueue(env, job, (d) => extractFalOutput(this, d));
    },
  },
  {
    id: "fal:seedance-2.5-fast",
    legacyAliases: [],
    name: "ByteDance Seedance 2.5 Fast（低价极速试拍档）",
    vendor: "fal.ai",
    capability: "video.i2v",
    mediaOutput: "video",
    secretKey: "FAL_KEY",
    badge: "极速试拍",
    description: "低成本极速验证运镜与织物物理节奏，试拍满意后可一键升级至 Seedance 2.5 旗舰出片。",
    supportedRatios: ["9:16", "16:9", "1:1", "4:5"],
    supportedDurations: [5, 10],
    maxRefImages: 2,
    supportsEndFrame: true,
    isDraftTier: true,
    heroUpgradeTarget: "fal:seedance-2.5",
    pricing: { unit: "second", usd: 0.05 },
    async submit(env, input) {
      const startImage = input.imageUrls?.[0] || input.imageUrl;
      if (!startImage) throw new Error("Seedance 2.5 Fast 需要提供起始首帧母板 URL");
      const endImageUrl = String(input.endImageUrl || "").trim();
      const rawDur = String(input.duration ?? "").trim().toLowerCase();
      const clampedDur =
        rawDur === "auto"
          ? "auto"
          : String(
              [5, 10].includes(Number(input.duration))
                ? Number(input.duration)
                : Math.min(Math.max(Math.round(Number(input.duration) || 5), 4), 10)
            );
      const resolution = input.resolution === "720p" ? "720p" : "480p";
      const prompt = applyCameraToPrompt(
        input.prompt || "Luxury cosmetics editorial cinema shot preview",
        input.cameraControl
      );
      const payload = {
        prompt,
        image_url: startImage,
        ...(endImageUrl ? { end_image_url: endImageUrl } : {}),
        aspect_ratio: "auto",
        duration: clampedDur,
        resolution,
        generate_audio: false,
        ...buildOptionalSeedObj(input),
      };
      return submitFalQueue(env, "bytedance/seedance-2.5/image-to-video", payload, input.webhookUrl);
    },
    async poll(env, job) {
      return pollFalQueue(env, job, (d) => extractFalOutput(this, d));
    },
  },
  {
    id: "fal:veo3.1-fast",
    legacyAliases: ["fal-ai/veo3.1/fast/image-to-video"],
    name: "Google Veo 3.1 Fast（自然物理光影视频）",
    vendor: "fal.ai",
    capability: "video.i2v",
    mediaOutput: "video",
    secretKey: "FAL_KEY",
    badge: "光影动态",
    description: "共用现有 FAL_KEY 调用 Google Veo 3.1，擅长散景流动、发丝微风与真实物理镜面反射动态。",
    supportedRatios: ["9:16", "16:9"],
    supportedDurations: [4, 6, 8],
    maxRefImages: 1,
    pricing: { unit: "second", usd: 0.1 },
    async submit(env, input) {
      const startImage = input.imageUrls?.[0] || input.imageUrl;
      if (!startImage) throw new Error("Veo 3.1 需要提供首帧母板 URL");
      const durNum = [4, 6, 8].includes(Number(input.duration)) ? Number(input.duration) : 6;
      const ar = input.aspectRatio === "16:9" ? "16:9" : "9:16";
      const prompt = applyCameraToPrompt(
        input.prompt || "Smooth cinematic camera motion with warm tungsten reflections",
        input.cameraControl
      );
      return submitFalQueue(
        env,
        "fal-ai/veo3.1/fast/image-to-video",
        {
          image_url: startImage,
          prompt,
          aspect_ratio: ar,
          duration: `${durNum}s`,
          generate_audio: Boolean(input.generateAudio),
          ...buildOptionalSeedObj(input),
        },
        input.webhookUrl
      );
    },
    async poll(env, job) {
      return pollFalQueue(env, job, (d) => extractFalOutput(this, d));
    },
  },
  {
    id: "fal:veo3.1-flf",
    legacyAliases: ["fal-ai/veo3.1/fast/first-last-frame-to-video"],
    name: "Google Veo 3.1 Fast FLF（首尾帧丝滑衔接）",
    vendor: "fal.ai",
    capability: "video.flf",
    mediaOutput: "video",
    secretKey: "FAL_KEY",
    badge: "首尾帧衔接",
    description: "同时锚定起始首帧与目标尾帧母板，由 Google Veo 3.1 自动生成电影级首尾过渡镜头，彻底消除转场跳切。",
    supportedRatios: ["9:16", "16:9"],
    supportedDurations: [4, 6, 8],
    maxRefImages: 2,
    supportsEndFrame: true,
    pricing: { unit: "second", usd: 0.1 },
    async submit(env, input) {
      const firstFrame = input.imageUrls?.[0] || input.imageUrl;
      const lastFrame = input.endImageUrl || input.imageUrls?.[1];
      if (!firstFrame || !lastFrame) {
        throw new Error("Veo 3.1 Fast FLF 需要同时提供起始首帧与目标尾帧母板 URL");
      }
      const durNum = [4, 6, 8].includes(Number(input.duration)) ? Number(input.duration) : 6;
      const ar = input.aspectRatio === "16:9" ? "16:9" : "9:16";
      const prompt = applyCameraToPrompt(
        input.prompt || "Smooth luxury cinema transition between start and end frames",
        input.cameraControl
      );
      return submitFalQueue(
        env,
        "fal-ai/veo3.1/fast/first-last-frame-to-video",
        {
          first_frame_url: firstFrame,
          last_frame_url: lastFrame,
          prompt,
          aspect_ratio: ar,
          duration: `${durNum}s`,
          generate_audio: Boolean(input.generateAudio),
          ...buildOptionalSeedObj(input),
        },
        input.webhookUrl
      );
    },
    async poll(env, job) {
      return pollFalQueue(env, job, (d) => extractFalOutput(this, d));
    },
  },
  {
    id: "fal:flux3-extend",
    legacyAliases: ["blackforestlabs/flux-3/extend-video"],
    name: "Flux 3 Extend Video（尾帧向后无缝续写）",
    vendor: "fal.ai",
    capability: "video.extend",
    mediaOutput: "video",
    secretKey: "FAL_KEY",
    badge: "尾帧续写",
    description: "基于既有视频片段尾帧向后无缝延续镜头，完整继承 3200K 暖洞石光影、人物妆容与景深运镜。",
    supportedRatios: ["原视频比例"],
    supportedDurations: [5, 8],
    maxRefImages: 0,
    supportsSourceVideo: true,
    pricing: { unit: "second", usd: 0.12 },
    async submit(env, input) {
      if (!input.sourceVideoUrl) {
        throw new Error("Flux 3 Extend Video 必须提供待续写的源视频 R2 URL");
      }
      const prompt = applyCameraToPrompt(
        input.prompt || "Continue the cinematic shot smoothly with consistent 3200K warm travertine lighting",
        input.cameraControl
      );
      return submitFalQueue(
        env,
        "blackforestlabs/flux-3/extend-video",
        {
          video_url: input.sourceVideoUrl,
          prompt,
          duration: Number(input.duration) || 5,
          ...buildOptionalSeedObj(input),
        },
        input.webhookUrl
      );
    },
    async poll(env, job) {
      return pollFalQueue(env, job, (d) => extractFalOutput(this, d));
    },
  },
  {
    id: "runway:aleph2",
    legacyAliases: ["aleph2"],
    name: "Runway Aleph 2.0（实拍视频换产品 / 换高定场景）",
    vendor: "Runway",
    capability: "video.v2v",
    mediaOutput: "video",
    secretKey: "RUNWAYML_API_SECRET",
    badge: "真品实拍替换",
    description: "用手机实拍手持真品 WS-LIP-001 抽拉动作视频，结合最多 5 张高定关键帧母板一键替换为欧洲剧院电影级光影场景。",
    supportedRatios: ["原视频比例"],
    supportedDurations: [5],
    maxRefImages: 5,
    supportsSourceVideo: true,
    pricing: { unit: "second", usd: 0.15 },
    async submit(env, input) {
      if (!input.sourceVideoUrl) throw new Error("Aleph 2.0 模式必须提供原实拍视频 R2 URL");
      const keyframeUri = input.imageUrls?.[0] || input.imageUrl;
      const styleRefUrl = String(input.styleRefUrl || "").trim();
      const frameImages = Array.isArray(input.frameImages)
        ? input.frameImages.filter((f) => f && f.url)
        : [];
      const useRelightBuilder =
        Boolean(input.relightStrength) || input.preserveForegroundProduct !== undefined;
      const preserveForegroundProduct =
        input.preserveForegroundProduct !== undefined ? Boolean(input.preserveForegroundProduct) : true;
      const relightStrength =
        input.relightStrength === "scene_swap" || input.relightStrength === "subtle"
          ? input.relightStrength
          : "subtle";
      const composedPrompt = useRelightBuilder
        ? buildAlephRelightPrompt(input.prompt || "", {
            preserveForegroundProduct,
            relightStrength,
            styleHint: input.styleHint || "",
          })
        : input.prompt || "";

      const payload = {
        model: "aleph2",
        videoUri: input.sourceVideoUrl,
        promptText: applyCameraToPrompt(composedPrompt, input.cameraControl, 980),
        ...buildOptionalSeedObj(input),
      };

      const keyframes = [];
      const seenUris = new Set();
      if (styleRefUrl) {
        keyframes.push({ uri: styleRefUrl, seconds: 0 });
        seenUris.add(styleRefUrl);
      }
      for (const f of frameImages) {
        const uri = String(f.url || "").trim();
        if (!uri || seenUris.has(uri)) continue;
        keyframes.push({
          uri,
          seconds: Math.max(0, Number(f.timestamp_sec || 0)),
        });
        seenUris.add(uri);
      }
      if (keyframes.length === 0 && keyframeUri) {
        keyframes.push({ uri: keyframeUri, seconds: 0 });
      }
      if (keyframes.length > 0) {
        payload.keyframes = keyframes.slice(0, 5);
      }

      const resp = await fetch("https://api.dev.runwayml.com/v1/video_to_video", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.RUNWAYML_API_SECRET}`,
          "X-Runway-Version": "2024-11-06",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      if (!resp.ok) throw new Error(`Runway Aleph 2.0 提交失败: ${await resp.text()}`);
      const task = await resp.json();
      return { mode: "async", externalId: task.id || "" };
    },
    async poll(env, job) {
      return pollRunwayTask(env, job);
    },
  },
  {
    id: "runway:act-two",
    legacyAliases: ["act_two"],
    name: "Runway Act-Two（实拍表演驱动微表情与手势）",
    vendor: "Runway",
    capability: "video.performance",
    mediaOutput: "video",
    secretKey: "RUNWAYML_API_SECRET",
    badge: "微表情表演驱动",
    description: "通过实拍表演视频驱动签约模特的微表情、眼神流转与上肢手势，适合高定近景情绪演绎。",
    supportedRatios: ["9:16", "16:9", "1:1", "4:5"],
    supportedDurations: [5, 10],
    maxRefImages: 1,
    supportsPerformanceVideo: true,
    supportsSourceVideo: true,
    pricing: { unit: "second", usd: 0.05 },
    async submit(env, input) {
      const charImage = input.imageUrls?.[0] || input.imageUrl;
      const perfVideo = input.performanceVideoUrl || input.sourceVideoUrl;
      if (!charImage) throw new Error("Runway Act-Two 需要提供角色首帧母板 URL");
      if (!perfVideo) throw new Error("Runway Act-Two 需要提供实拍表演参考视频 URL");
      const payload = {
        model: "act_two",
        character: { type: "image", uri: charImage },
        reference: { type: "video", uri: perfVideo },
        ratio: ratioToRunway(input.aspectRatio),
        bodyControl: true,
        expressionIntensity: Number(input.expressionIntensity || 3),
        ...buildOptionalSeedObj(input),
      };
      const resp = await fetch("https://api.dev.runwayml.com/v1/character_performance", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.RUNWAYML_API_SECRET}`,
          "X-Runway-Version": "2024-11-06",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      if (!resp.ok) throw new Error(`Runway Act-Two 提交失败: ${await resp.text()}`);
      const task = await resp.json();
      return { mode: "async", externalId: task.id || "" };
    },
    async poll(env, job) {
      return pollRunwayTask(env, job);
    },
  },
  {
    id: "fal:seedvr2-upscaler",
    legacyAliases: ["fal-ai/seedvr/upscale/video"],
    name: "SeedVR2 视频超分（时序稳定 2K / 4K 母带）",
    vendor: "fal.ai",
    capability: "video.upscale",
    mediaOutput: "video",
    secretKey: "FAL_KEY",
    badge: "4K 视频超分",
    description: "时序一致视频超分模型，将定稿视频无闪烁升频至 2K / 4K 商业交付母带并自动挂接 FCPXML 导出。",
    supportedRatios: ["原视频比例"],
    supportedDurations: [],
    maxRefImages: 0,
    supportsSourceVideo: true,
    pricing: { unit: "request", usd: 0.40 },
    async submit(env, input) {
      if (!input.sourceVideoUrl) {
        throw new Error("SeedVR2 视频超分需要提供待升频的源视频 R2 URL");
      }
      return submitFalQueue(
        env,
        "fal-ai/seedvr/upscale/video",
        {
          video_url: input.sourceVideoUrl,
          upscale_mode: "target",
          target_resolution: input.targetResolution || "2160p",
          noise_scale: 0.1,
          output_format: "X264 (.mp4)",
          ...buildOptionalSeedObj(input),
        },
        input.webhookUrl
      );
    },
    async poll(env, job) {
      return pollFalQueue(env, job, (d) => extractFalOutput(this, d));
    },
  },

  // ==================== 3. 配音、音效与 AI 导演扩展插槽 ====================
  {
    id: "elevenlabs:tts",
    legacyAliases: [],
    name: "ElevenLabs Multilingual v2（俄语高定旁白配音）",
    vendor: "ElevenLabs",
    capability: "audio.tts",
    mediaOutput: "audio",
    secretKey: "ELEVENLABS_API_KEY",
    badge: "俄语旁白",
    description: "配置 ELEVENLABS_API_KEY 后一键生成克制清冷的俄语电影独白 MP3，直存 R2 并自动挂载进 FCPXML 音轨。",
    supportedRatios: [],
    maxRefImages: 0,
    pricing: { unit: "request", usd: 0.05 },
    async submit(env, input) {
      const voiceId = input.voiceId || "EXAVITQu4vr4xnSDxMaL"; // Sarah Multilingual luxury calm female default
      const resp = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
        method: "POST",
        headers: {
          "xi-api-key": env.ELEVENLABS_API_KEY,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          text: input.prompt,
          model_id: "eleven_multilingual_v2",
          voice_settings: { stability: 0.62, similarity_boost: 0.78 },
        }),
      });
      if (!resp.ok) throw new Error(`ElevenLabs 配音失败 (${resp.status}): ${(await resp.text()).slice(0, 220)}`);
      const buf = await resp.arrayBuffer();
      const { r2Url } = await uploadBytesToR2(
        env,
        buf,
        `finals/audio/${input.skuId || "WS-LIP-001"}/${input.projectId || "voiceover"}`,
        "mp3",
        "audio/mpeg",
        { skuId: input.skuId, projectId: input.projectId, notes: `俄语旁白: ${String(input.prompt).slice(0, 60)}` }
      );
      return { mode: "sync_done", r2Url };
    },
    async poll() {
      return { status: "SUCCEEDED" };
    },
  },
  {
    id: "elevenlabs:sfx",
    legacyAliases: [],
    name: "ElevenLabs Foley（开盖磁吸 / 环境拟音音效）",
    vendor: "ElevenLabs",
    capability: "audio.sfx",
    mediaOutput: "audio",
    secretKey: "ELEVENLABS_API_KEY",
    badge: "高定拟音",
    description: "生成白瓷方管抽拉阻尼声、镜面金轻叩声、剧院走廊高跟鞋回响等 Foley 音效，直通 FCPXML effects 音轨。",
    supportedRatios: [],
    maxRefImages: 0,
    pricing: { unit: "request", usd: 0.05 },
    async submit(env, input) {
      const resp = await fetch("https://api.elevenlabs.io/v1/sound-generation", {
        method: "POST",
        headers: {
          "xi-api-key": env.ELEVENLABS_API_KEY,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          text: input.prompt,
          duration_seconds: Math.min(Math.max(Number(input.duration) || 3, 1), 12),
        }),
      });
      if (!resp.ok) throw new Error(`ElevenLabs 音效生成失败 (${resp.status}): ${(await resp.text()).slice(0, 220)}`);
      const buf = await resp.arrayBuffer();
      const { r2Url } = await uploadBytesToR2(
        env,
        buf,
        `finals/audio/${input.skuId || "WS-LIP-001"}/${input.projectId || "sfx"}`,
        "mp3",
        "audio/mpeg",
        { skuId: input.skuId, projectId: input.projectId, notes: `Foley 音效: ${String(input.prompt).slice(0, 60)}` }
      );
      return { mode: "sync_done", r2Url };
    },
    async poll() {
      return { status: "SUCCEEDED" };
    },
  },
  {
    id: "wangshu:director",
    legacyAliases: [],
    name: "望舒 AI 创意分镜与摄影 Prompt 导演",
    vendor: "WangShu / OpenAI",
    capability: "assist.prompt",
    mediaOutput: "json",
    secretKey: "LLM_OPTIONAL",
    badge: "内置常驻",
    description: "根据选定 SKU 物理规格与签约模特锁脸规则，一键编排平面广告组图版位或视频分镜 + 俄语字幕 + 英文摄影级 Prompt。",
    supportedRatios: ["9:16", "4:5", "1:1", "16:9"],
    maxRefImages: 0,
    pricing: { unit: "request", usd: 0 },
    async submit() {
      throw new Error("请调用 /api/assist/plan 同步获取分镜方案");
    },
    async poll() {
      return { status: "SUCCEEDED" };
    },
  },
];

async function pollRunwayTask(env, job) {
  if (!env.RUNWAYML_API_SECRET || !job.external_id) return { status: job.status };
  const rwResp = await fetch(`https://api.dev.runwayml.com/v1/tasks/${job.external_id}`, {
    headers: {
      Authorization: `Bearer ${env.RUNWAYML_API_SECRET}`,
      "X-Runway-Version": "2024-11-06",
    },
  });
  if (!rwResp.ok) return { status: job.status };
  const rwData = await rwResp.json();
  if (rwData.status === "SUCCEEDED") {
    const outUrl = rwData?.output?.[0] || "";
    if (!outUrl) return { status: "FAILED", errorMsg: "Runway 任务成功但未返回视频 URL" };
    return { status: "SUCCEEDED", remoteUrl: outUrl, ext: "mp4", contentType: "video/mp4" };
  }
  if (rwData.status === "FAILED" || rwData.status === "CANCELLED") {
    return { status: "FAILED", errorMsg: JSON.stringify(rwData.failure || rwData.status) };
  }
  if (rwData.status === "RUNNING") {
    return { status: "RUNNING" };
  }
  return { status: "QUEUED" };
}

export function findProvider(idOrAlias) {
  if (!idOrAlias) return null;
  return (
    PROVIDERS.find((p) => p.id === idOrAlias || (p.legacyAliases && p.legacyAliases.includes(idOrAlias))) || null
  );
}

export function estimateJobCostUsd(providerId, { duration = 5, count = 1, generateAudio = false } = {}) {
  const provider = findProvider(providerId);
  if (!provider || !provider.pricing) return 0;
  const { unit, usd } = provider.pricing;
  const safeCount = Math.max(1, Number(count) || 1);
  const safeDuration = Math.max(1, Number(duration) || 5);
  let cost = 0;
  if (unit === "second") {
    const audioFactor = generateAudio ? 1.3 : 1;
    cost = usd * safeDuration * audioFactor * safeCount;
  } else {
    cost = usd * safeCount;
  }
  return Math.round(cost * 1000) / 1000;
}

export function getProvidersCatalog(env) {
  return PROVIDERS.map((p) => ({
    id: p.id,
    name: p.name,
    vendor: p.vendor,
    capability: p.capability,
    mediaOutput: p.mediaOutput,
    secretKey: p.secretKey === "LLM_OPTIONAL" ? "OPENAI_API_KEY (可选，内置引擎已就绪)" : p.secretKey,
    ready: hasEnvKey(env, p.secretKey),
    badge: p.badge,
    description: p.description,
    supportedRatios: p.supportedRatios || [],
    supportedDurations: p.supportedDurations || [],
    maxRefImages: p.maxRefImages ?? 1,
    supportsEndFrame: Boolean(p.supportsEndFrame),
    supportsSourceVideo: Boolean(p.supportsSourceVideo),
    supportsElements: Boolean(p.supportsElements),
    supportsMultiPrompt: Boolean(p.supportsMultiPrompt),
    supportsPerformanceVideo: Boolean(p.supportsPerformanceVideo),
    isDraftTier: Boolean(p.isDraftTier),
    heroUpgradeTarget: p.heroUpgradeTarget || "",
    pricing: p.pricing || { unit: "request", usd: 0 },
  }));
}


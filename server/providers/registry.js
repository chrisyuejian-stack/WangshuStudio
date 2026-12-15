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

function buildOptionalSeedObj(input) {
  if (input?.seed !== undefined && input?.seed !== null && input?.seed !== "") {
    const num = Number(input.seed);
    if (!Number.isNaN(num)) {
      return { seed: num };
    }
  }
  return {};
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
      const txt = await resResp.text();
      return { status: "FAILED", errorMsg: `fal 结果读取失败 (${resResp.status}): ${txt.slice(0, 200)}` };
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
    return { status: "FAILED", errorMsg: st.error || "fal 任务执行失败" };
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
      return submitFalQueue(
        env,
        "fal-ai/flux-pro/kontext",
        {
          prompt: input.prompt,
          image_url: primaryImage,
          aspect_ratio: input.aspectRatio || "9:16",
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
    supportedRatios: ["9:16", "4:5", "1:1", "16:9", "3:4"],
    maxRefImages: 4,
    pricing: { unit: "image", usd: 0.08 },
    async submit(env, input) {
      const urls = (input.imageUrls || []).filter(Boolean);
      if (urls.length === 0 && input.imageUrl) urls.push(input.imageUrl);
      if (urls.length === 0) throw new Error("多图融合需至少选择 1~4 张参考图（如模特图 + SKU 参考图）");
      return submitFalQueue(
        env,
        "fal-ai/flux-pro/kontext/max/multi",
        {
          prompt: input.prompt,
          image_urls: urls.slice(0, 4),
          aspect_ratio: input.aspectRatio || "4:5",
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
        promptText: String(input.prompt || "").slice(0, 980),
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
        promptText: String(input.prompt || "").slice(0, 980),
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
      const payload = {
        start_image_url: startImage,
        prompt: input.prompt || "Subtle cinematic motion, steady luxury product interaction",
        duration: String(Number(input.duration) || 5),
        generate_audio: Boolean(input.generateAudio),
        ...buildOptionalSeedObj(input),
      };
      if (input.endImageUrl) {
        payload.end_image_url = input.endImageUrl;
      }
      return submitFalQueue(env, "fal-ai/kling-video/v3/pro/image-to-video", payload, input.webhookUrl);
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
      return submitFalQueue(
        env,
        "fal-ai/veo3.1/fast/image-to-video",
        {
          image_url: startImage,
          prompt: input.prompt || "Smooth cinematic camera motion with warm tungsten reflections",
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
      return submitFalQueue(
        env,
        "fal-ai/veo3.1/fast/first-last-frame-to-video",
        {
          first_frame_url: firstFrame,
          last_frame_url: lastFrame,
          prompt: input.prompt || "Smooth luxury cinema transition between start and end frames",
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
      return submitFalQueue(
        env,
        "blackforestlabs/flux-3/extend-video",
        {
          video_url: input.sourceVideoUrl,
          prompt: input.prompt || "Continue the cinematic shot smoothly with consistent 3200K warm travertine lighting",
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
    description: "用手机实拍手持真品 WS-LIP-001 抽拉动作视频，结合高定母板首帧一键替换为欧洲剧院电影级光影场景。",
    supportedRatios: ["原视频比例"],
    supportedDurations: [5],
    maxRefImages: 1,
    supportsSourceVideo: true,
    pricing: { unit: "second", usd: 0.15 },
    async submit(env, input) {
      if (!input.sourceVideoUrl) throw new Error("Aleph 2.0 模式必须提供原实拍视频 R2 URL");
      const keyframeUri = input.imageUrls?.[0] || input.imageUrl;
      const payload = {
        model: "aleph2",
        videoUri: input.sourceVideoUrl,
        promptText: String(input.prompt || "").slice(0, 980),
        ...buildOptionalSeedObj(input),
      };
      if (keyframeUri) {
        payload.keyframes = [{ uri: keyframeUri, seconds: 0 }];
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
    pricing: p.pricing || { unit: "request", usd: 0 },
  }));
}


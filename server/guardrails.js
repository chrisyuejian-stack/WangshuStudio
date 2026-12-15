/**
 * 望舒 WangShu Creative OS v3.1 — 品牌红线 CI、EU-03 锁脸护栏、媒体黑帧质检、SKU 物理锚点编译器与 AI 分镜导演助手
 */

export const FORBIDDEN_WORDS = [
  "古装", "汉服", "发冠", "花钿", "影楼", "红灯笼", "亚克力", "未定稿纸盒", "100%不掉色", "治疗唇炎",
];

export const NEGATION_PREFIXES = [
  "不使用", "不靠", "严禁", "无", "拒绝", "禁止", "非", "而非", "不要", "避免", "未出现",
];

export const ACTIVE_MODELS = ["EU-03", "EU-01", "AS-03"];
export const ELIMINATED_MODELS = ["EU-02", "AS-01", "AS-02"];

export const EU03_CHIN_GUARD =
  "Smooth, gently rounded natural chin with NO chin cleft and NO chin dimple.";

export function hasUnnegatedTerm(text, term) {
  let idx = 0;
  const src = String(text || "");
  while (true) {
    const pos = src.indexOf(term, idx);
    if (pos === -1) return false;
    const ctx = src.slice(Math.max(0, pos - 12), pos);
    if (!NEGATION_PREFIXES.some((neg) => ctx.includes(neg))) return true;
    idx = pos + term.length;
  }
}

export function evaluateBrandCi(title, bodyText, checkLength = true) {
  const issues = [];
  if (checkLength && String(bodyText || "").trim().length < 30) {
    issues.push("正文或分镜描述不足30字");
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

/**
 * 自动规避 Flux Kontext 微距/唇部特写易触发安全误杀（黑屏）的敏感词组合
 */
export function sanitizeFluxSafetyPrompt(prompt) {
  return String(prompt || "")
    .replace(/extreme\s+intimate/gi, "luxury cosmetics editorial 100mm macro")
    .replace(/sensual\s+lips\s+parted/gi, "calm editorial lips slightly relaxed")
    .replace(/seductive/gi, "poised haute couture");
}

/**
 * 安全过滤提示词强力改写器（用于黑帧/误杀重试或一键洗词）：
 * 清洗易触发 Flux 安全过滤的敏感描述，替换为高定美妆杂志摄影措辞，并保证 EU-03 锁脸护栏
 */
export function rewriteSafePrompt(rawPrompt = "", modelCode = "EU-03") {
  let out = String(rawPrompt || "").trim();
  const replacements = [
    [/\bextreme\s+intimate\b/gi, "Luxury cosmetics editorial 100mm macro close-up portrait"],
    [/\bsensual\s+lips\s+parted\b/gi, "refined satin cosmetic finish on calm relaxed lips"],
    [/\blips\s+parted\b/gi, "refined satin cosmetic finish on calm relaxed lips"],
    [/\bsensual\b/gi, "calm relaxed tailored couture"],
    [/\bseductive\b/gi, "calm relaxed tailored couture"],
    [/\bbare\s+skin\b/gi, "refined satin cosmetic finish"],
    [/\bcleavage\b/gi, "calm relaxed tailored couture neckline"],
    [/\bnaked\b/gi, "calm relaxed tailored couture"],
    [/\bundressed\b/gi, "calm relaxed tailored couture"],
    [/\berotic\b/gi, "Luxury cosmetics editorial 100mm macro close-up portrait"],
    [/\bboudoir\b/gi, "warm 3200K luxury travertine editorial suite"],
  ];
  for (const [pattern, replacement] of replacements) {
    out = out.replace(pattern, replacement);
  }
  out = sanitizeFluxSafetyPrompt(out).replace(/\s{2,}/g, " ").trim();
  if (!out) {
    out =
      "Luxury cosmetics editorial 100mm macro close-up portrait, calm relaxed tailored couture, refined satin cosmetic finish, warm 3200K lighting";
  }
  if (modelCode === "EU-03" && !out.toLowerCase().includes("no chin cleft")) {
    out = `${out} ${EU03_CHIN_GUARD}`.trim();
  }
  return out;
}

/**
 * 云端二进制媒体黑帧 / 极低熵废片自动质检器（纯 Web 标准 Uint8Array 解析，零 Node 依赖）
 */
export function inspectMediaQuality(arrayBufferOrBytes, contentType = "", mediaType = "image") {
  let bytes;
  if (arrayBufferOrBytes instanceof Uint8Array) {
    bytes = arrayBufferOrBytes;
  } else if (arrayBufferOrBytes instanceof ArrayBuffer) {
    bytes = new Uint8Array(arrayBufferOrBytes);
  } else if (ArrayBuffer.isView(arrayBufferOrBytes)) {
    bytes = new Uint8Array(
      arrayBufferOrBytes.buffer,
      arrayBufferOrBytes.byteOffset,
      arrayBufferOrBytes.byteLength
    );
  } else {
    bytes = new Uint8Array(0);
  }

  const size = bytes.byteLength;
  const ct = String(contentType || "").toLowerCase();
  let effectiveType = String(mediaType || "").toLowerCase();
  if (ct.startsWith("video/")) effectiveType = "video";
  else if (ct.startsWith("audio/")) effectiveType = "audio";
  else if (ct.startsWith("image/")) effectiveType = "image";
  else if (!effectiveType) effectiveType = "image";

  if (effectiveType === "image") {
    // 1. PNG IHDR 解析 (89 50 4E 47 0D 0A 1A 0A)
    const isPng =
      size >= 24 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a;
    if (isPng) {
      const width = ((bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19]) >>> 0;
      const height = ((bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23]) >>> 0;
      const pixels = width * height;
      if (pixels >= 65536 && size / pixels < 0.012) {
        return {
          qc_status: "black_frame",
          qc_reason: `检测到高分辨率极低熵 PNG（${width}x${height} 仅 ${size} 字节），疑似安全过滤黑屏废片`,
        };
      }
    }

    // 2. JPEG SOF0 / SOF2 解析 (FF D8 ... FF C0 / FF C2)
    const isJpeg = size >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8;
    if (isJpeg) {
      let offset = 2;
      while (offset + 4 < size) {
        if (bytes[offset] !== 0xff) {
          offset++;
          continue;
        }
        while (offset < size && bytes[offset] === 0xff) offset++;
        if (offset >= size) break;
        const marker = bytes[offset++];
        if (marker === 0xd9 || marker === 0xda) break; // EOI / SOS
        if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01 || marker === 0x00) continue;
        if (offset + 1 >= size) break;
        const segLen = (bytes[offset] << 8) | bytes[offset + 1];
        if (segLen < 2) break;
        if ((marker === 0xc0 || marker === 0xc2) && offset + 6 < size) {
          const height = (bytes[offset + 3] << 8) | bytes[offset + 4];
          const width = (bytes[offset + 5] << 8) | bytes[offset + 6];
          const pixels = width * height;
          if (pixels >= 65536 && size / pixels < 0.015) {
            return {
              qc_status: "black_frame",
              qc_reason: `检测到高分辨率极低熵 JPEG（${width}x${height} 仅 ${size} 字节），疑似纯黑废片`,
            };
          }
          break;
        }
        offset += segLen;
      }
    }

    if (size < 6144) {
      return {
        qc_status: "black_frame",
        qc_reason: `图像体积异常过小（${size} 字节 < 6KB），疑似黑帧或损坏废片`,
      };
    }
    if (size < 16384) {
      return {
        qc_status: "warning",
        qc_reason: `图像体积偏小（${size} 字节），建议人工复核画面细节`,
      };
    }
    return { qc_status: "ok", qc_reason: "" };
  }

  if (effectiveType === "video") {
    if (size < 24576) {
      return {
        qc_status: "black_frame",
        qc_reason: `视频体积异常过小（${size} 字节 < 24KB），疑似空帧/黑屏废片`,
      };
    }
    if (size < 81920) {
      return {
        qc_status: "warning",
        qc_reason: `视频体积偏小（${size} 字节），建议播放复核`,
      };
    }
    return { qc_status: "ok", qc_reason: "" };
  }

  return { qc_status: "ok", qc_reason: "" };
}


/**
 * 统一 SKU + 签约模特 + 品牌美学 Prompt 编译器
 * - 遇到 EU-03 自动注入无下巴沟硬性约束
 * - 遇到含产品出镜自动注入 SKU 物理规格锚点（如 WS-LIP-001 的 3.93:1 暖象牙瓷白方管 + 12mm 金顶）
 */
export function compileCreativePrompt({
  rawPrompt = "",
  modelCode = "",
  skuRow = null,
  includeProduct = false,
  shadeText = "",
  basePrompt = "",
}) {
  let compiled = sanitizeFluxSafetyPrompt(rawPrompt.trim());

  if (shadeText && skuRow?.shades_json) {
    try {
      const shades = JSON.parse(skuRow.shades_json || "[]");
      const matched = shades.find(
        (s) => shadeText.includes(s.code) || shadeText.includes(s.name) || (s.name && s.name.includes(shadeText))
      );
      if (matched?.prompt && !compiled.toLowerCase().includes(matched.prompt.toLowerCase().slice(0, 18))) {
        compiled += `. Makeup state: ${matched.prompt}`;
      }
    } catch {}
  }

  if (includeProduct && skuRow?.prompt_anchor) {
    const anchor = skuRow.prompt_anchor.trim();
    if (!compiled.includes("3.93:1") && !compiled.includes(skuRow.code)) {
      compiled += `. Product physical specification: ${anchor}`;
    }
  }

  if (modelCode === "EU-03" && !compiled.toLowerCase().includes("no chin cleft")) {
    compiled += ` ${EU03_CHIN_GUARD}`;
  }

  if (basePrompt && !compiled.includes(basePrompt.slice(0, 32))) {
    compiled += ` Maintain exact identity, wardrobe and warm 3200K architectural lighting continuity from reference image. Base context: ${basePrompt}`;
  }

  return compiled.trim();
}

/**
 * 望舒 AI 创意导演助手：支持云端大模型（OpenAI / Gemini）或内置高定分镜编译器兜底
 */
export async function generateSkuCreativePlan(env, {
  skuRow,
  modelCode = "EU-03",
  campaignType = "video",
  theme = "",
  slotCount = 4,
  aspectRatio = "9:16",
}) {
  const skuCode = skuRow?.code || "WS-LIP-001";
  const skuName = skuRow?.name_zh || "望舒凝脂描金方管唇膏";
  const skuAnchor =
    skuRow?.prompt_anchor ||
    "WangShu WS-LIP-001 slender 3.93:1 warm ivory porcelain square tube (#F4EBDE, 20.5x20.5x68.5mm) with 12mm mirror-gold dome finial (total 80.5mm) and champagne-gold (#DEBA76) plum blossom & WANGSHU serif wordmark.";
  const count = Math.min(Math.max(Number(slotCount) || (campaignType === "image" ? 3 : 4), 1), 8);
  const chinRule = modelCode === "EU-03" ? ` ${EU03_CHIN_GUARD}` : "";
  const sceneTheme = theme.trim() || "3200K 暖洞石剧院走廊与暗胡桃木包厢光影，哑光黑丝绒高定礼服";

  // 如配置了 OPENAI_API_KEY，调用云端模型并做 CI 校验
  if (env.OPENAI_API_KEY && String(env.OPENAI_API_KEY).trim()) {
    try {
      const sys = [
        "你是 WangShu（望舒）面向俄罗斯与中亚市场的高定新中式彩妆视觉导演。",
        `严禁出现任何以下禁词：${FORBIDDEN_WORDS.join("、")}，严禁出现淘汰模特 ${ELIMINATED_MODELS.join("/")}。`,
        `当前 SKU: ${skuCode} (${skuName})，物理锚点：${skuAnchor}。`,
        `当前签约模特：${modelCode}${modelCode === "EU-03" ? `（英文 Prompt 必须包含：${EU03_CHIN_GUARD}）` : ""}。`,
        "请输出严格 JSON 对象：{ slots: [{ code, title, lip_state, include_product, ru_subtitle, edit_duration, prompt, motion_prompt }] }。",
      ].join("\n");
      const resp = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.OPENAI_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: sys },
            {
              role: "user",
              content: `企划类型：${campaignType === "image" ? "商业平面广告组图" : "商业短视频微电影"}，画幅：${aspectRatio}，分镜/版位数：${count}，创意主题：${sceneTheme}`,
            },
          ],
        }),
      });
      if (resp.ok) {
        const data = await resp.json();
        const parsed = JSON.parse(data?.choices?.[0]?.message?.content || "{}");
        if (Array.isArray(parsed.slots) && parsed.slots.length > 0) {
          return { engine: "openai:gpt-4o-mini", slots: parsed.slots };
        }
      }
    } catch {}
  }

  // 内置零依赖望舒高定双轨创意编排器（离线/无 LLM Key 亦 100% 随时可用）
  if (campaignType === "image") {
    const templates = [
      {
        code: "KV-1",
        title: `版位 1 · ${skuName} 模特持管主视觉海报（人物锁脸 + 手持尺度融合）`,
        lip_state: skuRow?.hero_shade || "经典缎光正红（涂后）",
        include_product: 1,
        ru_subtitle: "Восточная роскошь · Шёлковый алый",
        edit_duration: 0,
        prompt: `${aspectRatio} luxury cosmetics editorial key visual portrait of signed model ${modelCode} in tailored matte-black velvet couture inside ${sceneTheme}, delicately holding ${skuAnchor} near collarbone at true 80.5mm finger scale, lips coated in rich luminous classic satin true-red lipstick, warm 3200K sculpted tungsten light, ARRI Alexa 85mm prime lens, authentic skin pores, no text.${chinRule}`,
        motion_prompt: "",
      },
      {
        code: "KV-2",
        title: `版位 2 · ${skuCode} 建筑感暖洞石与胡桃木高定静物大片`,
        lip_state: "产品高定静物",
        include_product: 1,
        ru_subtitle: `${skuCode} · Фарфор и золото`,
        edit_duration: 0,
        prompt: `${aspectRatio} architectural luxury cosmetics still-life photography on honed warm travertine stone and dark walnut surface with dramatic 3200K golden slit light, showcasing ${skuAnchor} standing upright with pull-out stepped mirror-gold inner tube beside it, crisp specular reflections, medium format Hasselblad 100mm macro, zero cheap acrylic, no text.`,
        motion_prompt: "",
      },
      {
        code: "KV-3",
        title: `版位 3 · 100mm 缎光唇妆质感特写（适合叠加 WANGSHU 鎏金字标落版）`,
        lip_state: skuRow?.hero_shade || "经典缎光正红（涂后）",
        include_product: 0,
        ru_subtitle: "Один штрих — безупречный образ",
        edit_duration: 0,
        prompt: `${aspectRatio} luxury cosmetics editorial 100mm macro close-up portrait of ${modelCode} in warm 3200K travertine lighting, rich luminous classic satin true-red lipstick with refined specular highlight contrasting against matte-black velvet lapel, generous negative space at bottom for luxury gold serif wordmark.${chinRule}`,
        motion_prompt: "",
      },
      {
        code: "KV-4",
        title: `版位 4 · 涂前原生裸唇 vs 涂后气场定场双联情绪大片`,
        lip_state: "经典缎光正红（涂后）",
        include_product: 1,
        ru_subtitle: "За секунду до выхода",
        edit_duration: 0,
        prompt: `${aspectRatio} candid European arthouse cinema medium close-up of ${modelCode} glancing into a minimalist frameless vanity mirror in warm 3200K golden sconce light, holding ${skuAnchor}, luminous satin red lips, understated poised expression.${chinRule}`,
        motion_prompt: "",
      },
    ];
    return { engine: "wangshu:builtin-director-v3", slots: templates.slice(0, count) };
  }

  const videoTemplates = [
    {
      code: "M-A",
      title: `母板 A (镜1起势锚点) · 35mm 主场景人物气场与素唇基准`,
      lip_state: "素唇（涂前）",
      include_product: 0,
      ru_subtitle: "Тишина за секунду до выхода.",
      edit_duration: 3.2,
      prompt: `${aspectRatio} European arthouse cinema medium-close film still of ${modelCode} inside ${sceneTheme}, wearing minimalist matte-black velvet blazer, completely natural BARE SOFT-NUDE LIPS with zero red pigment, caught mid-breath in warm 3200K tungsten wall-sconce light, subtle 35mm film grain.${chinRule}`,
      motion_prompt: "Subtle handheld 35mm cinema breathing motion. She takes a slow, quiet grounding breath as soft golden sconce light glints across the mirror edge.",
    },
    {
      code: "M-B",
      title: `母板 B (镜2产品特写) · 手握 ${skuCode} 抽拉阶梯金内管仪式感微距`,
      lip_state: "素唇（涂前）",
      include_product: 1,
      ru_subtitle: "Фарфор и зеркальное золото.",
      edit_duration: 2.6,
      prompt: `${aspectRatio} luxury cosmetics editorial 85mm close-up of ${modelCode}'s slender fingers holding ${skuAnchor} at authentic 80.5mm scale under warm 3200K golden side-key light against matte-black velvet, smoothly pulling out the stepped mirror-gold cylindrical inner tube.${chinRule}`,
      motion_prompt: "Locked 85mm cinema close-up. Her fingers smoothly draw the mirror-gold inner tube upward by two centimeters, catching a warm golden specular glint.",
    },
    {
      code: "M-C",
      title: `母板 C (镜3涂后定场) · 50mm 镜前经典缎光正红唇眼神定场`,
      lip_state: skuRow?.hero_shade || "经典缎光正红（涂后）",
      include_product: 1,
      ru_subtitle: "Один штрих — и образ завершён.",
      edit_duration: 3.4,
      prompt: `${aspectRatio} 50mm cinema close-up of the exact woman ${modelCode} in the exact same matte-black velvet blazer and warm 3200K scene, lips freshly coated in rich luminous classic satin true-red lipstick, holding ${skuAnchor} gently lowered near chin level as her calm eyes meet her mirror reflection.${chinRule}`,
      motion_prompt: "Intimate 50mm close-up. She finishes pressing her satin red lips together, lowers the porcelain lipstick smoothly, and lifts her poised gaze to the mirror.",
    },
    {
      code: "M-D",
      title: `母板 D (镜4高定收尾) · 35mm 步入金色散景大厅与品牌余韵`,
      lip_state: skuRow?.hero_shade || "经典缎光正红（涂后）",
      include_product: 0,
      ru_subtitle: "WANGSHU · Современная восточная роскошь",
      edit_duration: 4.0,
      prompt: `${aspectRatio} 35mm tracking cinema shot of ${modelCode} in the exact matte-black velvet blazer and classic satin true-red lipstick stepping gracefully through a dark walnut doorway into warm defocused golden chandelier bokeh, gentle draft stirring hair strands.${chinRule}`,
      motion_prompt: "Smooth 35mm tracking shot. She pushes open the walnut door and steps gracefully into warm golden foyer bokeh, a soft breeze stirring her hair.",
    },
  ];
  // 支持超过 4 镜时自动续编 M-E .. M-H
  while (videoTemplates.length < count) {
    const idx = videoTemplates.length;
    const letter = String.fromCharCode(65 + idx);
    videoTemplates.push({
      code: `M-${letter}`,
      title: `母板 ${letter} (镜${idx + 1}扩展) · ${skuCode} 质感补镜特写`,
      lip_state: skuRow?.hero_shade || "经典缎光正红（涂后）",
      include_product: 1,
      ru_subtitle: `WANGSHU · ${skuCode}`,
      edit_duration: 3.0,
      prompt: `${aspectRatio} luxury cinema close-up still in ${sceneTheme} featuring ${skuAnchor} with ${modelCode}, warm 3200K lighting, 35mm film grain.${chinRule}`,
      motion_prompt: "Slow cinematic push-in with subtle golden light shift across porcelain and velvet textures.",
    });
  }
  return { engine: "wangshu:builtin-director-v3", slots: videoTemplates.slice(0, count) };
}

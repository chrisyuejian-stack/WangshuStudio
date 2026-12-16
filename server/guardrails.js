/**
 * 望舒 WangShu Creative OS v3.2 — 品牌红线 CI、EU-03 锁脸护栏、像素级/容器级媒体黑帧质检、SKU 物理锚点编译器与 AI 分镜导演助手
 * 纯 Web 标准 ES Modules（零 Node 专属依赖，完全兼容 Cloudflare Workers / Pages Functions）
 */

export const FORBIDDEN_WORDS = [
  "古装", "汉服", "发冠", "花钿", "影楼", "红灯笼", "亚克力", "未定稿纸盒", "100%不掉色", "治疗唇炎",
];

export const NEGATION_PREFIXES = [
  "不使用", "不靠", "严禁", "拒绝", "禁止", "而非", "不要", "避免", "未出现", "不含", "不出现", "不是",
];

const CLAUSE_BREAK_RE = /[，。；、,.;!?\n]/;
const STRICT_NEGATION_RE =
  /(?:不使用|不靠|严禁|拒绝|禁止|而非|不要|避免|未出现|不含|不出现|不是|无(?![瑕畏比尽])|非(?![遗凡常]))/;

export const ACTIVE_MODELS = ["EU-03", "EU-01", "AS-03"];
export const ELIMINATED_MODELS = ["EU-02", "AS-01", "AS-02"];

export const EU03_CHIN_GUARD =
  "Smooth, gently rounded natural chin with NO chin cleft and NO chin dimple.";

function normalizeModelCode(modelCode) {
  return String(modelCode || "").trim().toUpperCase();
}

/**
 * 严格否定语境豁免判断：
 * 仅在同一分句（回溯至最近标点 `[，。；、,.;!?\n]` 且最多 8 字）内出现明确否定短语时豁免，
 * 避免“非遗古装”“无瑕红灯笼”等误豁免，同时保留“不使用古装”“严禁红灯笼”的合法豁免。
 */
export function hasUnnegatedTerm(text, term) {
  const src = String(text || "");
  const needle = String(term || "");
  if (!needle) return false;
  let idx = 0;
  while (true) {
    const pos = src.indexOf(needle, idx);
    if (pos === -1) return false;
    let ctx = src.slice(Math.max(0, pos - 8), pos);
    let lastBreak = -1;
    for (let i = ctx.length - 1; i >= 0; i--) {
      if (CLAUSE_BREAK_RE.test(ctx[i])) {
        lastBreak = i;
        break;
      }
    }
    if (lastBreak !== -1) {
      ctx = ctx.slice(lastBreak + 1);
    }
    if (!STRICT_NEGATION_RE.test(ctx)) return true;
    idx = pos + needle.length;
  }
}

/**
 * 校验签约数字模特白名单（仅允许 EU-03 / EU-01 / AS-03）
 * 返回空字符串表示合法，非空字符串为错误提示
 */
export function validateModelCode(modelCode) {
  const norm = normalizeModelCode(modelCode);
  if (!norm) {
    return `未指定签约数字模特，仅允许使用：${ACTIVE_MODELS.join(" / ")}`;
  }
  if (ACTIVE_MODELS.includes(norm)) return "";
  if (ELIMINATED_MODELS.includes(norm)) {
    return `严禁使用已淘汰模特「${norm}」，仅允许使用签约模特：${ACTIVE_MODELS.join(" / ")}`;
  }
  return `未知或未授权模特代码「${norm}」，仅允许使用签约模特：${ACTIVE_MODELS.join(" / ")}`;
}

/**
 * 扫描一组 URL 字符串，检测是否混入已淘汰模特（EU-02 / AS-01 / AS-02）
 */
export function findEliminatedModelInUrls(urls = []) {
  const list = Array.isArray(urls) ? urls : [urls];
  const matched = new Set();
  for (const raw of list) {
    const str = String(raw || "");
    if (!str) continue;
    for (const code of ELIMINATED_MODELS) {
      const re = new RegExp(code.replace("-", "[-_]"), "i");
      if (re.test(str)) {
        matched.add(code);
      }
    }
  }
  return Array.from(matched);
}

/**
 * 为视频 / I2V / FLF / 扩展等所有 EU-03 提示词强制注入无下巴沟锁脸护栏
 */
export function enforceEu03VideoPrompt(prompt, modelCode) {
  const text = String(prompt || "").trim();
  if (normalizeModelCode(modelCode) === "EU-03") {
    if (!text.toLowerCase().includes("no chin cleft")) {
      return text ? `${text} ${EU03_CHIN_GUARD}` : EU03_CHIN_GUARD;
    }
  }
  return text;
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
  const combinedUpper = combined.toUpperCase();
  for (const em of ELIMINATED_MODELS) {
    if (hasUnnegatedTerm(combinedUpper, em)) issues.push(`误用已淘汰模特「${em}」`);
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
  return enforceEu03VideoPrompt(out, modelCode);
}

/* ==================== 二进制媒体像素级 & 容器级黑帧质检核心 ==================== */

function readU16BE(bytes, off) {
  return (bytes[off] << 8) | bytes[off + 1];
}

function readU32BE(bytes, off) {
  return (
    ((bytes[off] << 24) | (bytes[off + 1] << 16) | (bytes[off + 2] << 8) | bytes[off + 3]) >>> 0
  );
}

function readU64BE(bytes, off) {
  return readU32BE(bytes, off) * 4294967296 + readU32BE(bytes, off + 4);
}

function readFourCC(bytes, off) {
  return String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]);
}

async function inflateZlib(compressed) {
  const ds = new DecompressionStream("deflate");
  const writer = ds.writable.getWriter();
  const writePromise = writer.write(compressed).then(() => writer.close());
  const reader = ds.readable.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.byteLength) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
    await writePromise;
  } finally {
    try {
      reader.releaseLock();
    } catch {}
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

function unfilterPngScanline(filterType, raw, rawOff, curr, prev, stride, bpp) {
  if (filterType === 0) {
    curr.set(raw.subarray(rawOff, rawOff + stride));
    return;
  }
  if (filterType === 1) {
    for (let x = 0; x < bpp; x++) curr[x] = raw[rawOff + x];
    for (let x = bpp; x < stride; x++) curr[x] = (raw[rawOff + x] + curr[x - bpp]) & 0xff;
    return;
  }
  if (filterType === 2) {
    for (let x = 0; x < stride; x++) curr[x] = (raw[rawOff + x] + prev[x]) & 0xff;
    return;
  }
  if (filterType === 3) {
    for (let x = 0; x < bpp; x++) {
      curr[x] = (raw[rawOff + x] + (prev[x] >> 1)) & 0xff;
    }
    for (let x = bpp; x < stride; x++) {
      curr[x] = (raw[rawOff + x] + ((curr[x - bpp] + prev[x]) >> 1)) & 0xff;
    }
    return;
  }
  if (filterType === 4) {
    for (let x = 0; x < bpp; x++) {
      const b = prev[x];
      curr[x] = (raw[rawOff + x] + b) & 0xff;
    }
    for (let x = bpp; x < stride; x++) {
      const a = curr[x - bpp];
      const b = prev[x];
      const c = prev[x - bpp];
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      curr[x] = (raw[rawOff + x] + pr) & 0xff;
    }
    return;
  }
  // 未知 filterType 安全拷贝
  curr.set(raw.subarray(rawOff, rawOff + stride));
}

async function analyzePngPixels(bytes) {
  const size = bytes.byteLength;
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 2;
  let interlace = 0;
  let palette = null;
  const idatChunks = [];
  let totalIdatLen = 0;

  let off = 8;
  while (off + 12 <= size) {
    const chunkLen = readU32BE(bytes, off);
    const chunkType = readFourCC(bytes, off + 4);
    const dataOff = off + 8;
    const dataEnd = dataOff + chunkLen;
    if (dataEnd > size) break;

    if (chunkType === "IHDR" && chunkLen >= 13) {
      width = readU32BE(bytes, dataOff);
      height = readU32BE(bytes, dataOff + 4);
      bitDepth = bytes[dataOff + 8];
      colorType = bytes[dataOff + 9];
      interlace = bytes[dataOff + 12];
    } else if (chunkType === "PLTE") {
      palette = bytes.subarray(dataOff, dataEnd);
    } else if (chunkType === "IDAT") {
      idatChunks.push(bytes.subarray(dataOff, dataEnd));
      totalIdatLen += chunkLen;
    } else if (chunkType === "IEND") {
      break;
    }
    off = dataEnd + 4; // +4 CRC
  }

  if (!width || !height || totalIdatLen === 0) {
    return { ok: false, width, height };
  }

  const channelsMap = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const channels = channelsMap[colorType];
  if (!channels || (bitDepth !== 8 && bitDepth !== 16)) {
    return { ok: false, width, height };
  }

  const idat = new Uint8Array(totalIdatLen);
  let pos = 0;
  for (const chunk of idatChunks) {
    idat.set(chunk, pos);
    pos += chunk.byteLength;
  }

  let inflated;
  try {
    inflated = await inflateZlib(idat);
  } catch {
    return { ok: false, width, height };
  }

  const bytesPerSample = bitDepth === 16 ? 2 : 1;
  const bpp = channels * bytesPerSample;

  // 若为 Adam7 交错图，采样 Pass 1（1/8 缩略网格，位于解压流最前面）
  const effWidth = interlace === 1 ? Math.ceil(width / 8) : width;
  const effHeight = interlace === 1 ? Math.ceil(height / 8) : height;
  const stride = effWidth * bpp;
  const rowBytes = 1 + stride;

  if (inflated.byteLength < rowBytes) {
    return { ok: false, width, height };
  }

  const stepY = Math.max(1, Math.floor(effHeight / 64));
  const stepX = Math.max(1, Math.floor(effWidth / 64));

  let prev = new Uint8Array(stride);
  let curr = new Uint8Array(stride);
  let sum = 0;
  let sumSq = 0;
  let maxLuma = 0;
  let brightCount = 0;
  let sampled = 0;

  const maxRows = Math.min(effHeight, Math.floor(inflated.byteLength / rowBytes));
  for (let y = 0; y < maxRows; y++) {
    const rowOff = y * rowBytes;
    const filterType = inflated[rowOff];
    unfilterPngScanline(filterType, inflated, rowOff + 1, curr, prev, stride, bpp);

    if (y % stepY === 0) {
      for (let x = 0; x < effWidth; x += stepX) {
        const px = x * bpp;
        let luma = 0;
        if (colorType === 2 || colorType === 6) {
          const r = curr[px];
          const g = curr[px + bytesPerSample];
          const b = curr[px + 2 * bytesPerSample];
          luma = 0.299 * r + 0.587 * g + 0.114 * b;
        } else if (colorType === 0 || colorType === 4) {
          luma = curr[px];
        } else if (colorType === 3 && palette) {
          const pi = curr[px] * 3;
          if (pi + 2 < palette.byteLength) {
            luma = 0.299 * palette[pi] + 0.587 * palette[pi + 1] + 0.114 * palette[pi + 2];
          }
        }
        sum += luma;
        sumSq += luma * luma;
        if (luma > maxLuma) maxLuma = luma;
        if (luma > 25) brightCount++;
        sampled++;
      }
    }

    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  if (sampled === 0) {
    return { ok: false, width, height };
  }

  const meanLuma = sum / sampled;
  const variance = Math.max(0, sumSq / sampled - meanLuma * meanLuma);
  const stdLuma = Math.sqrt(variance);
  const brightRatio = brightCount / sampled;

  return {
    ok: true,
    width,
    height,
    meanLuma,
    stdLuma,
    maxLuma,
    brightRatio,
    sampledPixels: sampled,
  };
}

function buildJpegHuffmanTable(counts, symbols) {
  const minCode = new Int32Array(17);
  const maxCode = new Int32Array(17);
  const valPtr = new Int32Array(17);
  let code = 0;
  let idx = 0;
  for (let bits = 1; bits <= 16; bits++) {
    const cnt = counts[bits - 1];
    if (cnt === 0) {
      minCode[bits] = 0;
      maxCode[bits] = -1;
      valPtr[bits] = idx;
    } else {
      minCode[bits] = code;
      valPtr[bits] = idx;
      idx += cnt;
      code += cnt;
      maxCode[bits] = code - 1;
    }
    code <<= 1;
  }
  return { minCode, maxCode, valPtr, symbols };
}

class JpegBitReader {
  constructor(bytes, startOffset) {
    this.bytes = bytes;
    this.pos = startOffset;
    this.end = bytes.byteLength;
    this.bitBuf = 0;
    this.bitCount = 0;
    this.eof = false;
  }

  nextByte() {
    while (this.pos < this.end) {
      const b = this.bytes[this.pos++];
      if (b !== 0xff) return b;
      while (this.pos < this.end && this.bytes[this.pos] === 0xff) {
        this.pos++;
      }
      if (this.pos >= this.end) {
        this.eof = true;
        return -1;
      }
      const marker = this.bytes[this.pos++];
      if (marker === 0x00) {
        return 0xff;
      }
      // 遇到 RST 或 EOI / 下一段标记，退回标记位置并停止当前熵流读取
      this.pos -= 2;
      this.eof = true;
      return -1;
    }
    this.eof = true;
    return -1;
  }

  readBit() {
    if (this.bitCount === 0) {
      const b = this.nextByte();
      if (b < 0) return -1;
      this.bitBuf = b;
      this.bitCount = 8;
    }
    this.bitCount--;
    return (this.bitBuf >> this.bitCount) & 1;
  }

  readBits(n) {
    if (n <= 0) return 0;
    let val = 0;
    for (let i = 0; i < n; i++) {
      const bit = this.readBit();
      if (bit < 0) return -1;
      val = (val << 1) | bit;
    }
    return val;
  }

  decodeHuffman(table) {
    if (!table) return -1;
    let code = 0;
    for (let bits = 1; bits <= 16; bits++) {
      const bit = this.readBit();
      if (bit < 0) return -1;
      code = (code << 1) | bit;
      if (code <= table.maxCode[bits]) {
        const idx = table.valPtr[bits] + (code - table.minCode[bits]);
        return idx < table.symbols.length ? table.symbols[idx] : -1;
      }
    }
    return -1;
  }

  consumeRestartMarker() {
    this.bitBuf = 0;
    this.bitCount = 0;
    this.eof = false;
    while (this.pos + 1 < this.end) {
      if (this.bytes[this.pos] === 0xff) {
        let p = this.pos + 1;
        while (p < this.end && this.bytes[p] === 0xff) p++;
        if (p < this.end && this.bytes[p] >= 0xd0 && this.bytes[p] <= 0xd7) {
          this.pos = p + 1;
          return true;
        }
        return false;
      }
      this.pos++;
    }
    return false;
  }
}

function jpegExtend(val, bits) {
  if (bits === 0) return 0;
  const vt = 1 << (bits - 1);
  return val < vt ? val - ((1 << bits) - 1) : val;
}

function analyzeJpegDcLuma(bytes) {
  const size = bytes.byteLength;
  const quantDc = new Map();
  const dcTables = new Map();
  const acTables = new Map();
  let width = 0;
  let height = 0;
  let isProgressive = false;
  let restartInterval = 0;
  const components = [];

  let offset = 2;
  let scanInfo = null;

  while (offset + 2 <= size) {
    if (bytes[offset] !== 0xff) {
      offset++;
      continue;
    }
    while (offset < size && bytes[offset] === 0xff) offset++;
    if (offset >= size) break;
    const marker = bytes[offset++];
    if (marker === 0xd9) break; // EOI
    if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01 || marker === 0x00) continue;
    if (offset + 2 > size) break;
    const segLen = readU16BE(bytes, offset);
    if (segLen < 2 || offset + segLen > size) break;
    const segStart = offset + 2;
    const segEnd = offset + segLen;

    if (marker === 0xdb) {
      // DQT
      let p = segStart;
      while (p < segEnd) {
        const pqTq = bytes[p++];
        const precision = (pqTq >> 4) & 0x0f;
        const tq = pqTq & 0x0f;
        const entrySize = precision === 0 ? 1 : 2;
        if (p + 64 * entrySize > segEnd) break;
        const q0 = precision === 0 ? bytes[p] : readU16BE(bytes, p);
        quantDc.set(tq, q0);
        p += 64 * entrySize;
      }
    } else if (marker === 0xc4) {
      // DHT
      let p = segStart;
      while (p + 17 <= segEnd) {
        const tcTh = bytes[p++];
        const tc = (tcTh >> 4) & 0x0f;
        const th = tcTh & 0x0f;
        const counts = bytes.subarray(p, p + 16);
        p += 16;
        let total = 0;
        for (let i = 0; i < 16; i++) total += counts[i];
        if (p + total > segEnd) break;
        const symbols = bytes.subarray(p, p + total);
        p += total;
        const tbl = buildJpegHuffmanTable(counts, symbols);
        if (tc === 0) dcTables.set(th, tbl);
        else acTables.set(th, tbl);
      }
    } else if (marker === 0xdd && segLen >= 4) {
      // DRI
      restartInterval = readU16BE(bytes, segStart);
    } else if ((marker === 0xc0 || marker === 0xc1 || marker === 0xc2) && segLen >= 8) {
      // SOF0 / SOF1 / SOF2
      isProgressive = marker === 0xc2;
      height = readU16BE(bytes, segStart + 1);
      width = readU16BE(bytes, segStart + 3);
      const numComp = bytes[segStart + 5];
      components.length = 0;
      let p = segStart + 6;
      for (let i = 0; i < numComp && p + 3 <= segEnd; i++) {
        const id = bytes[p];
        const hv = bytes[p + 1];
        const tq = bytes[p + 2];
        components.push({
          id,
          h: Math.max(1, (hv >> 4) & 0x0f),
          v: Math.max(1, hv & 0x0f),
          tq,
        });
        p += 3;
      }
    } else if (marker === 0xda && segLen >= 6) {
      // SOS
      const ns = bytes[segStart];
      const scanComps = [];
      let p = segStart + 1;
      for (let i = 0; i < ns && p + 2 <= segEnd; i++) {
        const cs = bytes[p];
        const tdTa = bytes[p + 1];
        scanComps.push({
          cs,
          td: (tdTa >> 4) & 0x0f,
          ta: tdTa & 0x0f,
        });
        p += 2;
      }
      if (p + 3 <= segEnd) {
        const ss = bytes[p];
        const se = bytes[p + 1];
        const ahAl = bytes[p + 2];
        const ah = (ahAl >> 4) & 0x0f;
        const al = ahAl & 0x0f;
        // 寻找包含亮度分量（首分量）的初始 DC 扫描
        const yId = components[0]?.id;
        const hasY = scanComps.some((sc) => sc.cs === yId);
        if (ss === 0 && ah === 0 && hasY) {
          scanInfo = { scanStart: segEnd, scanComps, ss, se, al };
          break;
        }
      }
      // 若当前 SOS 不含 Y 的初始 DC 扫描，跳过熵数据定位下一段标记
      let nextPos = segEnd;
      while (nextPos + 1 < size) {
        if (bytes[nextPos] === 0xff && bytes[nextPos + 1] !== 0x00 && !(bytes[nextPos + 1] >= 0xd0 && bytes[nextPos + 1] <= 0xd7) && bytes[nextPos + 1] !== 0xff) {
          break;
        }
        nextPos++;
      }
      offset = nextPos;
      continue;
    }

    offset = segEnd;
  }

  if (!width || !height || !components.length || !scanInfo) {
    return { ok: false, width, height };
  }

  const yComp = components[0];
  const q0Y = quantDc.get(yComp.tq);
  if (!q0Y) {
    return { ok: false, width, height };
  }

  const maxH = Math.max(...components.map((c) => c.h));
  const maxV = Math.max(...components.map((c) => c.v));
  const compById = new Map(components.map((c) => [c.id, c]));
  const isDcOnlyScan = scanInfo.ss === 0 && scanInfo.se === 0;
  const isInterleaved = scanInfo.scanComps.length > 1;

  const totalMcus = isInterleaved
    ? Math.ceil(width / (maxH * 8)) * Math.ceil(height / (maxV * 8))
    : Math.ceil(width / 8) * Math.ceil(height / 8);

  const maxMcusToDecode = Math.min(totalMcus, 45000);
  const reader = new JpegBitReader(bytes, scanInfo.scanStart);
  const predDc = new Int32Array(scanInfo.scanComps.length);

  let sum = 0;
  let sumSq = 0;
  let maxLuma = 0;
  let brightCount = 0;
  let sampled = 0;
  let mcuSinceRestart = 0;

  for (let mcu = 0; mcu < maxMcusToDecode; mcu++) {
    if (restartInterval > 0 && mcu > 0 && mcuSinceRestart >= restartInterval) {
      if (!reader.consumeRestartMarker()) break;
      predDc.fill(0);
      mcuSinceRestart = 0;
    }

    let aborted = false;
    for (let ci = 0; ci < scanInfo.scanComps.length; ci++) {
      const sc = scanInfo.scanComps[ci];
      const comp = compById.get(sc.cs);
      const dcTbl = dcTables.get(sc.td);
      const acTbl = acTables.get(sc.ta);
      if (!comp || !dcTbl || (!isDcOnlyScan && !acTbl)) {
        aborted = true;
        break;
      }

      const blocks = isInterleaved ? comp.h * comp.v : 1;
      const isY = comp.id === yComp.id;

      for (let b = 0; b < blocks; b++) {
        const s = reader.decodeHuffman(dcTbl);
        if (s < 0 || s > 15) {
          aborted = true;
          break;
        }
        const rawBits = s > 0 ? reader.readBits(s) : 0;
        if (rawBits < 0) {
          aborted = true;
          break;
        }
        const diff = jpegExtend(rawBits, s) << scanInfo.al;
        predDc[ci] += diff;

        if (isY) {
          const luma = Math.max(0, Math.min(255, 128 + (predDc[ci] * q0Y) / 8));
          sum += luma;
          sumSq += luma * luma;
          if (luma > maxLuma) maxLuma = luma;
          if (luma > 25) brightCount++;
          sampled++;
        }

        // Baseline / Sequential 扫描需跳过 63 个 AC 系数以对齐下一个块
        if (!isDcOnlyScan) {
          let k = 1;
          while (k < 64) {
            const rs = reader.decodeHuffman(acTbl);
            if (rs < 0) {
              aborted = true;
              break;
            }
            if (rs === 0x00) break; // EOB
            if (rs === 0xf0) {
              k += 16;
              continue;
            }
            const run = (rs >> 4) & 0x0f;
            const sz = rs & 0x0f;
            k += run;
            if (sz > 0) {
              if (reader.readBits(sz) < 0) {
                aborted = true;
                break;
              }
            }
            k++;
          }
          if (aborted) break;
        }
      }
      if (aborted) break;
    }

    if (aborted) break;
    mcuSinceRestart++;
  }

  if (sampled < 4) {
    return { ok: false, width, height, isProgressive };
  }

  const meanLuma = sum / sampled;
  const variance = Math.max(0, sumSq / sampled - meanLuma * meanLuma);
  const stdLuma = Math.sqrt(variance);
  const brightRatio = brightCount / sampled;

  return {
    ok: true,
    width,
    height,
    isProgressive,
    meanLuma,
    stdLuma,
    maxLuma,
    brightRatio,
    sampledBlocks: sampled,
  };
}

function iterIsoBoxes(bytes, start, end) {
  const boxes = [];
  let pos = start;
  while (pos + 8 <= end) {
    let boxSize = readU32BE(bytes, pos);
    const type = readFourCC(bytes, pos + 4);
    let headerSize = 8;
    if (boxSize === 1) {
      if (pos + 16 > end) break;
      boxSize = readU64BE(bytes, pos + 8);
      headerSize = 16;
    } else if (boxSize === 0) {
      boxSize = end - pos;
    }
    if (boxSize < headerSize || pos + boxSize > end) break;
    boxes.push({
      type,
      start: pos,
      dataStart: pos + headerSize,
      end: pos + boxSize,
    });
    pos += boxSize;
  }
  return boxes;
}

function analyzeMp4Container(bytes) {
  const size = bytes.byteLength;
  if (size < 16) return { ok: false };

  const topBoxes = iterIsoBoxes(bytes, 0, size);
  const isMp4 = topBoxes.some(
    (b) => b.type === "ftyp" || b.type === "moov" || b.type === "mdat"
  );
  if (!isMp4) return { ok: false };

  const moov = topBoxes.find((b) => b.type === "moov");
  if (!moov) return { ok: false };

  let durationSec = 0;
  let width = 0;
  let height = 0;
  let hasVideo = false;
  let hasAudio = false;
  let videoTrackBytes = 0;
  let audioTrackBytes = 0;
  let videoSampleCount = 0;
  const trackTypeById = new Map();

  const moovChildren = iterIsoBoxes(bytes, moov.dataStart, moov.end);
  for (const box of moovChildren) {
    if (box.type === "mvhd" && box.end - box.dataStart >= 20) {
      const version = bytes[box.dataStart];
      if (version === 0 && box.end - box.dataStart >= 20) {
        const timescale = readU32BE(bytes, box.dataStart + 12);
        const dur = readU32BE(bytes, box.dataStart + 16);
        if (timescale > 0 && dur > 0) durationSec = dur / timescale;
      } else if (version === 1 && box.end - box.dataStart >= 32) {
        const timescale = readU32BE(bytes, box.dataStart + 20);
        const dur = readU64BE(bytes, box.dataStart + 24);
        if (timescale > 0 && dur > 0) durationSec = dur / timescale;
      }
    } else if (box.type === "trak") {
      const trakChildren = iterIsoBoxes(bytes, box.dataStart, box.end);
      let trackId = 0;
      let tkWidth = 0;
      let tkHeight = 0;
      let handlerType = "";
      let trackDurSec = 0;
      let stsdWidth = 0;
      let stsdHeight = 0;
      let trackBytes = 0;
      let sampleCount = 0;

      for (const tc of trakChildren) {
        if (tc.type === "tkhd") {
          const ver = bytes[tc.dataStart];
          if (ver === 0 && tc.end - tc.dataStart >= 84) {
            trackId = readU32BE(bytes, tc.dataStart + 12);
            tkWidth = readU32BE(bytes, tc.dataStart + 76) >>> 16;
            tkHeight = readU32BE(bytes, tc.dataStart + 80) >>> 16;
          } else if (ver === 1 && tc.end - tc.dataStart >= 96) {
            trackId = readU32BE(bytes, tc.dataStart + 20);
            tkWidth = readU32BE(bytes, tc.dataStart + 88) >>> 16;
            tkHeight = readU32BE(bytes, tc.dataStart + 92) >>> 16;
          }
        } else if (tc.type === "mdia") {
          const mdiaChildren = iterIsoBoxes(bytes, tc.dataStart, tc.end);
          for (const mc of mdiaChildren) {
            if (mc.type === "mdhd") {
              const ver = bytes[mc.dataStart];
              if (ver === 0 && mc.end - mc.dataStart >= 20) {
                const ts = readU32BE(bytes, mc.dataStart + 12);
                const d = readU32BE(bytes, mc.dataStart + 16);
                if (ts > 0 && d > 0) trackDurSec = d / ts;
              } else if (ver === 1 && mc.end - mc.dataStart >= 32) {
                const ts = readU32BE(bytes, mc.dataStart + 20);
                const d = readU64BE(bytes, mc.dataStart + 24);
                if (ts > 0 && d > 0) trackDurSec = d / ts;
              }
            } else if (mc.type === "hdlr" && mc.end - mc.dataStart >= 12) {
              handlerType = readFourCC(bytes, mc.dataStart + 8);
            } else if (mc.type === "minf") {
              const minfChildren = iterIsoBoxes(bytes, mc.dataStart, mc.end);
              const stbl = minfChildren.find((b) => b.type === "stbl");
              if (stbl) {
                const stblChildren = iterIsoBoxes(bytes, stbl.dataStart, stbl.end);
                for (const sc of stblChildren) {
                  if (sc.type === "stsd" && sc.end - sc.dataStart >= 44) {
                    const entryStart = sc.dataStart + 8;
                    if (entryStart + 36 <= sc.end) {
                      stsdWidth = readU16BE(bytes, entryStart + 32);
                      stsdHeight = readU16BE(bytes, entryStart + 34);
                    }
                  } else if (sc.type === "stsz" && sc.end - sc.dataStart >= 12) {
                    const constSize = readU32BE(bytes, sc.dataStart + 4);
                    const count = readU32BE(bytes, sc.dataStart + 8);
                    sampleCount += count;
                    if (constSize > 0) {
                      trackBytes += constSize * count;
                    } else {
                      let p = sc.dataStart + 12;
                      for (let i = 0; i < count && p + 4 <= sc.end; i++) {
                        trackBytes += readU32BE(bytes, p);
                        p += 4;
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }

      if (trackId && handlerType) {
        trackTypeById.set(trackId, handlerType);
      }
      if (handlerType === "vide") {
        hasVideo = true;
        videoTrackBytes += trackBytes;
        videoSampleCount += sampleCount;
        if (!width && (stsdWidth || tkWidth)) width = stsdWidth || tkWidth;
        if (!height && (stsdHeight || tkHeight)) height = stsdHeight || tkHeight;
        if (durationSec <= 0 && trackDurSec > 0) durationSec = trackDurSec;
      } else if (handlerType === "soun") {
        hasAudio = true;
        audioTrackBytes += trackBytes;
      }
    }
  }

  // 支持 fMP4（moof/traf/trun）在 stsz 为 0 时统计各轨样本字节
  if (hasVideo && videoTrackBytes === 0) {
    for (const box of topBoxes) {
      if (box.type !== "moof") continue;
      const trafs = iterIsoBoxes(bytes, box.dataStart, box.end).filter((b) => b.type === "traf");
      for (const traf of trafs) {
        const trafChildren = iterIsoBoxes(bytes, traf.dataStart, traf.end);
        let trackId = 0;
        let defaultSampleSize = 0;
        for (const tc of trafChildren) {
          if (tc.type === "tfhd" && tc.end - tc.dataStart >= 8) {
            const flags = (bytes[tc.dataStart + 1] << 16) | (bytes[tc.dataStart + 2] << 8) | bytes[tc.dataStart + 3];
            trackId = readU32BE(bytes, tc.dataStart + 4);
            let p = tc.dataStart + 8;
            if (flags & 0x000001) p += 8; // base_data_offset
            if (flags & 0x000002) p += 4; // sample_description_index
            if (flags & 0x000008) p += 4; // default_sample_duration
            if ((flags & 0x000010) && p + 4 <= tc.end) {
              defaultSampleSize = readU32BE(bytes, p);
            }
          }
        }
        const hdlr = trackTypeById.get(trackId);
        if (!hdlr) continue;
        for (const tc of trafChildren) {
          if (tc.type !== "trun" || tc.end - tc.dataStart < 8) continue;
          const flags = (bytes[tc.dataStart + 1] << 16) | (bytes[tc.dataStart + 2] << 8) | bytes[tc.dataStart + 3];
          const count = readU32BE(bytes, tc.dataStart + 4);
          let p = tc.dataStart + 8;
          if (flags & 0x000001) p += 4; // data_offset
          if (flags & 0x000004) p += 4; // first_sample_flags
          const hasDur = Boolean(flags & 0x000100);
          const hasSize = Boolean(flags & 0x000200);
          const hasFlags = Boolean(flags & 0x000400);
          const hasCto = Boolean(flags & 0x000800);
          let bytesSum = 0;
          if (!hasSize) {
            bytesSum = defaultSampleSize * count;
          } else {
            for (let i = 0; i < count && p < tc.end; i++) {
              if (hasDur) p += 4;
              if (p + 4 <= tc.end) {
                bytesSum += readU32BE(bytes, p);
                p += 4;
              }
              if (hasFlags) p += 4;
              if (hasCto) p += 4;
            }
          }
          if (hdlr === "vide") {
            videoTrackBytes += bytesSum;
            videoSampleCount += count;
          } else if (hdlr === "soun") {
            audioTrackBytes += bytesSum;
          }
        }
      }
    }
  }

  const roundedDur = durationSec > 0 ? Math.round(durationSec * 1000) / 1000 : 0;
  const videoBps = videoTrackBytes > 0 && roundedDur > 0 ? (videoTrackBytes * 8) / roundedDur : 0;

  return {
    ok: true,
    width,
    height,
    durationSec: roundedDur,
    hasVideo,
    hasAudio,
    videoTrackBytes,
    audioTrackBytes,
    videoSampleCount,
    videoBps,
  };
}

/**
 * 云端像素级 & 容器级媒体黑帧 / 极低熵废片自动质检器（纯 Web 标准，零 Node 依赖）
 * 返回：{ qc_status, qc_reason, width, height, duration_sec, has_audio, detail }
 */
export async function inspectMediaQuality(arrayBufferOrBytes, contentType = "", mediaType = "image") {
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

  const baseResult = {
    qc_status: "ok",
    qc_reason: "",
    width: 0,
    height: 0,
    duration_sec: 0,
    has_audio: 0,
    detail: { mediaType: effectiveType, byteLength: size },
  };

  if (effectiveType === "image") {
    // 1. PNG 像素级解压与亮度统计 (89 50 4E 47 0D 0A 1A 0A)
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
      const png = await analyzePngPixels(bytes);
      if (png.ok) {
        const detail = {
          format: "png",
          byteLength: size,
          meanLuma: Number(png.meanLuma.toFixed(2)),
          stdLuma: Number(png.stdLuma.toFixed(2)),
          maxLuma: Number(png.maxLuma.toFixed(2)),
          brightRatio: Number(png.brightRatio.toFixed(4)),
          sampledPixels: png.sampledPixels,
        };
        if (png.meanLuma < 6.5 && png.stdLuma < 4.5 && png.maxLuma < 22) {
          return {
            ...baseResult,
            qc_status: "black_frame",
            qc_reason: `PNG 像素质检命中黑屏废片（${png.width}x${png.height}，均亮 ${detail.meanLuma}、标准差 ${detail.stdLuma}、最高亮 ${detail.maxLuma}）`,
            width: png.width,
            height: png.height,
            detail,
          };
        }
        if (png.maxLuma >= 35 || png.stdLuma >= 8 || png.brightRatio >= 0.005) {
          return {
            ...baseResult,
            qc_status: "ok",
            qc_reason: "",
            width: png.width,
            height: png.height,
            detail,
          };
        }
        return {
          ...baseResult,
          qc_status: "warning",
          qc_reason: `PNG 整体画面偏暗（均亮 ${detail.meanLuma}、最高亮 ${detail.maxLuma}），建议人工复核`,
          width: png.width,
          height: png.height,
          detail,
        };
      }
      // PNG 解压失败兜底
      const pixels = (png.width || 0) * (png.height || 0);
      if (pixels >= 65536 && size / pixels < 0.012) {
        return {
          ...baseResult,
          qc_status: "black_frame",
          qc_reason: `检测到高分辨率极低熵 PNG（${png.width}x${png.height} 仅 ${size} 字节），疑似安全过滤黑屏废片`,
          width: png.width || 0,
          height: png.height || 0,
          detail: { format: "png", byteLength: size, fallback: true },
        };
      }
      return {
        ...baseResult,
        width: png.width || 0,
        height: png.height || 0,
        detail: { format: "png", byteLength: size, fallback: true },
      };
    }

    // 2. JPEG DC 系数像素级亮度统计 (FF D8)
    const isJpeg = size >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8;
    if (isJpeg) {
      const jpg = analyzeJpegDcLuma(bytes);
      if (jpg.ok) {
        const detail = {
          format: "jpeg",
          progressive: Boolean(jpg.isProgressive),
          byteLength: size,
          meanLuma: Number(jpg.meanLuma.toFixed(2)),
          stdLuma: Number(jpg.stdLuma.toFixed(2)),
          maxLuma: Number(jpg.maxLuma.toFixed(2)),
          brightRatio: Number(jpg.brightRatio.toFixed(4)),
          sampledBlocks: jpg.sampledBlocks,
        };
        if (jpg.meanLuma < 8 && jpg.stdLuma < 5 && jpg.maxLuma < 24) {
          return {
            ...baseResult,
            qc_status: "black_frame",
            qc_reason: `JPEG DC 像素质检命中黑屏废片（${jpg.width}x${jpg.height}，均亮 ${detail.meanLuma}、标准差 ${detail.stdLuma}、最高亮 ${detail.maxLuma}）`,
            width: jpg.width,
            height: jpg.height,
            detail,
          };
        }
        if (jpg.maxLuma >= 35 || jpg.stdLuma >= 8 || jpg.brightRatio >= 0.005) {
          return {
            ...baseResult,
            qc_status: "ok",
            qc_reason: "",
            width: jpg.width,
            height: jpg.height,
            detail,
          };
        }
        return {
          ...baseResult,
          qc_status: "warning",
          qc_reason: `JPEG 整体画面偏暗（均亮 ${detail.meanLuma}、最高亮 ${detail.maxLuma}），建议人工复核`,
          width: jpg.width,
          height: jpg.height,
          detail,
        };
      }
      // JPEG 解码失败兜底
      const pixels = (jpg.width || 0) * (jpg.height || 0);
      if (pixels >= 65536 && size / pixels < 0.015) {
        return {
          ...baseResult,
          qc_status: "black_frame",
          qc_reason: `检测到高分辨率极低熵 JPEG（${jpg.width}x${jpg.height} 仅 ${size} 字节），疑似纯黑废片`,
          width: jpg.width || 0,
          height: jpg.height || 0,
          detail: { format: "jpeg", byteLength: size, fallback: true },
        };
      }
      if (size < 6144) {
        return {
          ...baseResult,
          qc_status: "black_frame",
          qc_reason: `JPEG 体积异常过小（${size} 字节 < 6KB），疑似损坏或黑帧废片`,
          width: jpg.width || 0,
          height: jpg.height || 0,
          detail: { format: "jpeg", byteLength: size, fallback: true },
        };
      }
      return {
        ...baseResult,
        width: jpg.width || 0,
        height: jpg.height || 0,
        detail: { format: "jpeg", byteLength: size, fallback: true },
      };
    }

    // 3. 其他图像格式（如 WebP）通用兜底
    if (size < 6144) {
      return {
        ...baseResult,
        qc_status: "black_frame",
        qc_reason: `图像体积异常过小（${size} 字节 < 6KB），疑似黑帧或损坏废片`,
      };
    }
    if (size < 16384) {
      return {
        ...baseResult,
        qc_status: "warning",
        qc_reason: `图像体积偏小（${size} 字节），建议人工复核画面细节`,
      };
    }
    return baseResult;
  }

  if (effectiveType === "video") {
    const mp4 = analyzeMp4Container(bytes);
    if (mp4.ok) {
      const hasAudioFlag = mp4.hasAudio ? 1 : 0;
      const detail = {
        format: "mp4",
        byteLength: size,
        hasVideo: mp4.hasVideo,
        hasAudio: mp4.hasAudio,
        videoTrackBytes: mp4.videoTrackBytes,
        audioTrackBytes: mp4.audioTrackBytes,
        videoSampleCount: mp4.videoSampleCount,
        videoBps: Math.round(mp4.videoBps),
      };
      const videoKbps = (mp4.videoBps / 1000).toFixed(1);

      if (
        !mp4.hasVideo ||
        mp4.videoTrackBytes === 0 ||
        mp4.videoTrackBytes < 20000 ||
        (mp4.durationSec > 0 && mp4.videoBps < 35000)
      ) {
        return {
          qc_status: "black_frame",
          qc_reason: `MP4 纯视频轨质检命中黑屏/空帧（视频轨仅 ${mp4.videoTrackBytes} 字节，时长 ${mp4.durationSec}s，视频码率 ${videoKbps} kbps）`,
          width: mp4.width,
          height: mp4.height,
          duration_sec: mp4.durationSec,
          has_audio: hasAudioFlag,
          detail,
        };
      }

      if (mp4.videoTrackBytes < 50000 || (mp4.durationSec > 0 && mp4.videoBps < 100000)) {
        return {
          qc_status: "warning",
          qc_reason: `MP4 视频轨码率偏低（${mp4.videoTrackBytes} 字节，${videoKbps} kbps），建议播放复核`,
          width: mp4.width,
          height: mp4.height,
          duration_sec: mp4.durationSec,
          has_audio: hasAudioFlag,
          detail,
        };
      }

      return {
        qc_status: "ok",
        qc_reason: "",
        width: mp4.width,
        height: mp4.height,
        duration_sec: mp4.durationSec,
        has_audio: hasAudioFlag,
        detail,
      };
    }

    if (size < 24576) {
      return {
        ...baseResult,
        qc_status: "black_frame",
        qc_reason: `视频体积异常过小（${size} 字节 < 24KB），疑似空帧/黑屏废片`,
      };
    }
    if (size < 81920) {
      return {
        ...baseResult,
        qc_status: "warning",
        qc_reason: `视频体积偏小（${size} 字节），建议播放复核`,
      };
    }
    return baseResult;
  }

  if (effectiveType === "audio") {
    return {
      ...baseResult,
      has_audio: 1,
    };
  }

  return baseResult;
}

/**
 * 统一 SKU + 签约模特 + 品牌美学 Prompt 编译器
 * - 遇到 EU-03（大小写归一化）自动注入无下巴沟硬性约束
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
  let compiled = sanitizeFluxSafetyPrompt(String(rawPrompt || "").trim());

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

  compiled = enforceEu03VideoPrompt(compiled, modelCode);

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
  const normModel = normalizeModelCode(modelCode) || "EU-03";
  const skuCode = skuRow?.code || "WS-LIP-001";
  const skuName = skuRow?.name_zh || "望舒凝脂描金方管唇膏";
  const skuAnchor =
    skuRow?.prompt_anchor ||
    "WangShu WS-LIP-001 slender 3.93:1 warm ivory porcelain square tube (#F4EBDE, 20.5x20.5x68.5mm) with 12mm mirror-gold dome finial (total 80.5mm) and champagne-gold (#DEBA76) plum blossom & WANGSHU serif wordmark.";
  const count = Math.min(Math.max(Number(slotCount) || (campaignType === "image" ? 3 : 4), 1), 8);
  const chinRule = normModel === "EU-03" ? ` ${EU03_CHIN_GUARD}` : "";
  const sceneTheme = theme.trim() || "3200K 暖洞石剧院走廊与暗胡桃木包厢光影，哑光黑丝绒高定礼服";

  // 如配置了 OPENAI_API_KEY，调用云端模型并做 CI & EU-03 护栏校验
  if (env?.OPENAI_API_KEY && String(env.OPENAI_API_KEY).trim()) {
    try {
      const sys = [
        "你是 WangShu（望舒）面向俄罗斯与中亚市场的高定新中式彩妆视觉导演。",
        `严禁出现任何以下禁词：${FORBIDDEN_WORDS.join("、")}，严禁出现淘汰模特 ${ELIMINATED_MODELS.join("/")}。`,
        `当前 SKU: ${skuCode} (${skuName})，物理锚点：${skuAnchor}。`,
        `当前签约模特：${normModel}${normModel === "EU-03" ? `（英文 Prompt 与 motion_prompt 必须包含：${EU03_CHIN_GUARD}）` : ""}。`,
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
          const guardedSlots = parsed.slots.map((slot) => ({
            ...slot,
            prompt: enforceEu03VideoPrompt(slot.prompt || "", normModel),
            motion_prompt: slot.motion_prompt
              ? enforceEu03VideoPrompt(slot.motion_prompt, normModel)
              : "",
          }));
          return { engine: "openai:gpt-4o-mini", slots: guardedSlots };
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
        prompt: `${aspectRatio} luxury cosmetics editorial key visual portrait of signed model ${normModel} in tailored matte-black velvet couture inside ${sceneTheme}, delicately holding ${skuAnchor} near collarbone at true 80.5mm finger scale, lips coated in rich luminous classic satin true-red lipstick, warm 3200K sculpted tungsten light, ARRI Alexa 85mm prime lens, authentic skin pores, no text.${chinRule}`,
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
        prompt: `${aspectRatio} luxury cosmetics editorial 100mm macro close-up portrait of ${normModel} in warm 3200K travertine lighting, rich luminous classic satin true-red lipstick with refined specular highlight contrasting against matte-black velvet lapel, generous negative space at bottom for luxury gold serif wordmark.${chinRule}`,
        motion_prompt: "",
      },
      {
        code: "KV-4",
        title: `版位 4 · 涂前原生裸唇 vs 涂后气场定场双联情绪大片`,
        lip_state: "经典缎光正红（涂后）",
        include_product: 1,
        ru_subtitle: "За секунду до выхода",
        edit_duration: 0,
        prompt: `${aspectRatio} candid European arthouse cinema medium close-up of ${normModel} glancing into a minimalist frameless vanity mirror in warm 3200K golden sconce light, holding ${skuAnchor}, luminous satin red lips, understated poised expression.${chinRule}`,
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
      prompt: `${aspectRatio} European arthouse cinema medium-close film still of ${normModel} inside ${sceneTheme}, wearing minimalist matte-black velvet blazer, completely natural BARE SOFT-NUDE LIPS with zero red pigment, caught mid-breath in warm 3200K tungsten wall-sconce light, subtle 35mm film grain.${chinRule}`,
      motion_prompt: enforceEu03VideoPrompt(
        "Subtle handheld 35mm cinema breathing motion. She takes a slow, quiet grounding breath as soft golden sconce light glints across the mirror edge.",
        normModel
      ),
    },
    {
      code: "M-B",
      title: `母板 B (镜2产品特写) · 手握 ${skuCode} 抽拉阶梯金内管仪式感微距`,
      lip_state: "素唇（涂前）",
      include_product: 1,
      ru_subtitle: "Фарфор и зеркальное золото.",
      edit_duration: 2.6,
      prompt: `${aspectRatio} luxury cosmetics editorial 85mm close-up of ${normModel}'s slender fingers holding ${skuAnchor} at authentic 80.5mm scale under warm 3200K golden side-key light against matte-black velvet, smoothly pulling out the stepped mirror-gold cylindrical inner tube.${chinRule}`,
      motion_prompt: enforceEu03VideoPrompt(
        "Locked 85mm cinema close-up. Her fingers smoothly draw the mirror-gold inner tube upward by two centimeters, catching a warm golden specular glint.",
        normModel
      ),
    },
    {
      code: "M-C",
      title: `母板 C (镜3涂后定场) · 50mm 镜前经典缎光正红唇眼神定场`,
      lip_state: skuRow?.hero_shade || "经典缎光正红（涂后）",
      include_product: 1,
      ru_subtitle: "Один штрих — и образ завершён.",
      edit_duration: 3.4,
      prompt: `${aspectRatio} 50mm cinema close-up of the exact woman ${normModel} in the exact same matte-black velvet blazer and warm 3200K scene, lips freshly coated in rich luminous classic satin true-red lipstick, holding ${skuAnchor} gently lowered near chin level as her calm eyes meet her mirror reflection.${chinRule}`,
      motion_prompt: enforceEu03VideoPrompt(
        "Intimate 50mm close-up. She finishes pressing her satin red lips together, lowers the porcelain lipstick smoothly, and lifts her poised gaze to the mirror.",
        normModel
      ),
    },
    {
      code: "M-D",
      title: `母板 D (镜4高定收尾) · 35mm 步入金色散景大厅与品牌余韵`,
      lip_state: skuRow?.hero_shade || "经典缎光正红（涂后）",
      include_product: 0,
      ru_subtitle: "WANGSHU · Современная восточная роскошь",
      edit_duration: 4.0,
      prompt: `${aspectRatio} 35mm tracking cinema shot of ${normModel} in the exact matte-black velvet blazer and classic satin true-red lipstick stepping gracefully through a dark walnut doorway into warm defocused golden chandelier bokeh, gentle draft stirring hair strands.${chinRule}`,
      motion_prompt: enforceEu03VideoPrompt(
        "Smooth 35mm tracking shot. She pushes open the walnut door and steps gracefully into warm golden foyer bokeh, a soft breeze stirring her hair.",
        normModel
      ),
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
      prompt: `${aspectRatio} luxury cinema close-up still in ${sceneTheme} featuring ${skuAnchor} with ${normModel}, warm 3200K lighting, 35mm film grain.${chinRule}`,
      motion_prompt: enforceEu03VideoPrompt(
        "Slow cinematic push-in with subtle golden light shift across porcelain and velvet textures.",
        normModel
      ),
    });
  }
  return { engine: "wangshu:builtin-director-v3", slots: videoTemplates.slice(0, count) };
}

/* ==================== v4.5 三轨混合流水线：眼神护栏 / SKU 视角过滤 / Aleph 2.0 实拍融合提示词 ==================== */

const OFF_CAMERA_GAZE_RE =
  /(08_gaze_down|09_gaze_mirror_side|10_profile_candid|11_eyes_closed|gaze_down|mirror_side|profile_candid|eyes_closed|off_camera|candid|looking_away|side_profile)/i;
const DIRECT_GAZE_RE = /(01_front|02_3quarter|03_profile|04_halfbody|direct_gaze|front_face)/i;
const DIRECT_GAZE_URL_SCAN_RE =
  /(01_front|02_3quarter|03_|04_halfbody_hand|04_halfbody|direct_gaze|front_face)/i;
const NON_MODEL_URL_RE = /(?:^|\/)(?:sku|scenes|brand_vi|live_plates|masks|footage)\//i;

function normalizeExplicitGazeMap(explicitGazeMap) {
  if (!explicitGazeMap) return {};
  if (typeof explicitGazeMap === "string") {
    try {
      const parsed = JSON.parse(explicitGazeMap);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof explicitGazeMap === "object" && !Array.isArray(explicitGazeMap) ? explicitGazeMap : {};
}

function lookupExplicitGazeTag(angleKeyOrUrl, gazeMap) {
  const raw = String(angleKeyOrUrl || "").trim();
  if (!raw || !gazeMap || typeof gazeMap !== "object") return "";
  if (gazeMap[raw] === "off_camera" || gazeMap[raw] === "direct") {
    return gazeMap[raw];
  }
  const cleanPath = raw.split("?")[0].split("#")[0];
  const baseWithExt = cleanPath.split("/").pop() || cleanPath;
  const baseStem = baseWithExt.replace(/\.[^.]+$/, "");
  if (gazeMap[baseWithExt] === "off_camera" || gazeMap[baseWithExt] === "direct") {
    return gazeMap[baseWithExt];
  }
  if (gazeMap[baseStem] === "off_camera" || gazeMap[baseStem] === "direct") {
    return gazeMap[baseStem];
  }
  const lowerRaw = cleanPath.toLowerCase();
  const entries = Object.entries(gazeMap)
    .filter(([, v]) => v === "off_camera" || v === "direct")
    .sort((a, b) => b[0].length - a[0].length);
  for (const [k, v] of entries) {
    const lk = String(k || "").trim().toLowerCase();
    if (!lk) continue;
    if (lowerRaw === lk || baseStem.toLowerCase() === lk || lowerRaw.includes(lk)) {
      return v;
    }
  }
  return "";
}

/**
 * 推断或读取模特参考图的眼神语义标签 ('off_camera' | 'direct')
 */
export function inferModelGazeTag(angleKeyOrUrl = "", explicitGazeMap = {}) {
  const gazeMap = normalizeExplicitGazeMap(explicitGazeMap);
  const explicit = lookupExplicitGazeTag(angleKeyOrUrl, gazeMap);
  if (explicit === "off_camera" || explicit === "direct") {
    return explicit;
  }
  const target = String(angleKeyOrUrl || "").trim();
  if (!target) return "off_camera";
  if (OFF_CAMERA_GAZE_RE.test(target)) return "off_camera";
  if (DIRECT_GAZE_RE.test(target)) return "direct";
  return "off_camera";
}

/**
 * 检测「非直视电影眼神 (off_camera)」镜头是否误混入了直视镜头母版（01_front–04_halfbody_hand 或显式 direct 标签）
 */
export function detectDirectGazeViolation(urls = [], gazeMode = "off_camera", explicitGazeMap = {}) {
  if (String(gazeMode || "off_camera").trim().toLowerCase() !== "off_camera") {
    return { hasWarning: false, matchedUrls: [], warningMessage: "" };
  }
  const list = Array.isArray(urls) ? urls : [urls];
  const gazeMap = normalizeExplicitGazeMap(explicitGazeMap);
  const matched = [];

  for (const raw of list) {
    const str = String(raw || "").trim();
    if (!str) continue;
    if (NON_MODEL_URL_RE.test(str)) continue;

    const explicit = lookupExplicitGazeTag(str, gazeMap);
    if (explicit === "off_camera") continue;
    if (explicit === "direct") {
      matched.push(str);
      continue;
    }
    if (OFF_CAMERA_GAZE_RE.test(str)) continue;
    if (DIRECT_GAZE_URL_SCAN_RE.test(str)) {
      matched.push(str);
    }
  }

  return {
    hasWarning: matched.length > 0,
    matchedUrls: matched,
    warningMessage: matched.length
      ? "当前镜头为「非直视电影眼神 (off_camera)」，但参考图包含直视镜头母版（如 01_front–04_halfbody_hand），建议改用 08–11 非直视母版以避免眼神呆板直盯镜头。"
      : "",
  };
}

/**
 * 推断 SKU 素材的视觉视角标签 ('packshot' | 'lifestyle' | 'live_plate')
 */
export function inferSkuViewTag(assetOrUrl = "") {
  if (assetOrUrl && typeof assetOrUrl === "object") {
    const explicit = String(assetOrUrl.view_tag || "").trim().toLowerCase();
    if (explicit === "packshot" || explicit === "lifestyle" || explicit === "live_plate") {
      return explicit;
    }
    if (String(assetOrUrl.asset_role || "").trim().toLowerCase() === "handheld_ref") {
      return "lifestyle";
    }
    const combined = `${assetOrUrl.r2_url || ""} ${assetOrUrl.r2_key || ""} ${assetOrUrl.sub_key || ""} ${assetOrUrl.title || ""}`;
    if (/(handheld|lifestyle|in_hand)/i.test(combined)) return "lifestyle";
    if (/(live_plate|footage)/i.test(combined)) return "live_plate";
    return "packshot";
  }
  const str = String(assetOrUrl || "").trim();
  if (/(handheld|lifestyle|in_hand)/i.test(str)) return "lifestyle";
  if (/(live_plate|footage)/i.test(str)) return "live_plate";
  return "packshot";
}

/**
 * C 轨 Step 1 自动剥离纯白底棚拍 SKU 参考图（packshot / white_bg），防止画面中提前粘连变形假管身
 */
export function filterHybridStep1ProductRefs(refUrls = [], skuAssets = []) {
  const list = Array.isArray(refUrls) ? refUrls.filter(Boolean) : [];
  const assets = Array.isArray(skuAssets) ? skuAssets : [];
  const packshotUrlSet = new Set();
  const nonPackshotUrlSet = new Set();

  for (const asset of assets) {
    const url = String(asset?.r2_url || "").trim();
    if (!url) continue;
    if (inferSkuViewTag(asset) === "packshot") {
      packshotUrlSet.add(url);
    } else {
      nonPackshotUrlSet.add(url);
    }
  }

  const filteredUrls = [];
  const removedUrls = [];
  for (const raw of list) {
    const u = String(raw || "").trim();
    if (!u) continue;
    const isExplicitPackshot = packshotUrlSet.has(u);
    const isUrlPackshot = !nonPackshotUrlSet.has(u) && (/\/packshot\//i.test(u) || /white_bg/i.test(u));
    if (isExplicitPackshot || isUrlPackshot) {
      removedUrls.push(u);
    } else {
      filteredUrls.push(u);
    }
  }

  return { filteredUrls, removedUrls };
}

/**
 * 为 Runway Aleph 2.0 实拍视频融合组装电影级光影与前景真品几何锁定提示词
 */
export function buildAlephRelightPrompt(
  basePrompt = "",
  { preserveForegroundProduct = true, relightStrength = "subtle", styleHint = "" } = {}
) {
  const parts = [];
  const cleanBase = String(basePrompt || "").trim();
  if (cleanBase) parts.push(cleanBase);

  if (preserveForegroundProduct) {
    parts.push(
      "Strictly lock and preserve the exact foreground lipstick tube geometry (slender 20.5x20.5x80.5mm warm ivory porcelain square casing with champagne-gold finial), exact hand grip, and natural finger motion from the live video plate without warping or resizing."
    );
  }

  const mode = String(relightStrength || "subtle").trim().toLowerCase();
  if (mode === "scene_swap") {
    parts.push(
      "Replace the background with a deep European travertine luxury vanity suite with directional 3200K warm cinema key light and soft ambient reflections matching the reference scene."
    );
  } else if (mode === "subtle") {
    parts.push(
      "Apply gentle 3200K warm cinema relighting, subtle travertine tone grading, and delicate shadow harmony while keeping maximum fidelity to the original live plate."
    );
  }

  const cleanHint = String(styleHint || "").trim();
  if (cleanHint) {
    parts.push(cleanHint);
  }

  return parts.join(" ").replace(/\s{2,}/g, " ").trim();
}


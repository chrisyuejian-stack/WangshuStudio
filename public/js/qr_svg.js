/**
 * 望舒 WangShu Creative OS v4.5 — 纯原生零依赖 QR Code SVG 生成器
 * 严格遵循 ISO/IEC 18004（Version 1–10，Byte 模式，纠错等级 L / M），支持 UTF-8 与长达 ~270 字节的 URL。
 */

// GF(256) 指数/对数查表（本原多项式 x^8 + x^4 + x^3 + x^2 + 1 = 0x11D）
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsComputeRemainder(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    for (let j = 0; j < ecCount - 1; j++) {
      rem[j] = rem[j + 1];
    }
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

// ISO/IEC 18004 Table 9: Version 1–10 纠错块结构
// 格式：{ total, data, ecPerBlock, blocks: [[count, dataPerBlock], ...] }
const VERSION_SPEC = {
  M: [
    null,
    { total: 26, data: 16, ecPerBlock: 10, blocks: [[1, 16]] },
    { total: 44, data: 28, ecPerBlock: 16, blocks: [[1, 28]] },
    { total: 70, data: 44, ecPerBlock: 26, blocks: [[1, 44]] },
    { total: 100, data: 64, ecPerBlock: 18, blocks: [[2, 32]] },
    { total: 134, data: 86, ecPerBlock: 24, blocks: [[2, 43]] },
    { total: 172, data: 108, ecPerBlock: 16, blocks: [[4, 27]] },
    { total: 196, data: 124, ecPerBlock: 18, blocks: [[4, 31]] },
    { total: 242, data: 154, ecPerBlock: 22, blocks: [[2, 38], [2, 39]] },
    { total: 292, data: 182, ecPerBlock: 22, blocks: [[3, 36], [2, 37]] },
    { total: 346, data: 216, ecPerBlock: 26, blocks: [[4, 43], [1, 44]] },
  ],
  L: [
    null,
    { total: 26, data: 19, ecPerBlock: 7, blocks: [[1, 19]] },
    { total: 44, data: 34, ecPerBlock: 10, blocks: [[1, 34]] },
    { total: 70, data: 55, ecPerBlock: 15, blocks: [[1, 55]] },
    { total: 100, data: 80, ecPerBlock: 20, blocks: [[1, 80]] },
    { total: 134, data: 108, ecPerBlock: 26, blocks: [[1, 108]] },
    { total: 172, data: 136, ecPerBlock: 18, blocks: [[2, 68]] },
    { total: 196, data: 156, ecPerBlock: 20, blocks: [[2, 78]] },
    { total: 242, data: 194, ecPerBlock: 24, blocks: [[2, 97]] },
    { total: 292, data: 232, ecPerBlock: 30, blocks: [[2, 116]] },
    { total: 346, data: 274, ecPerBlock: 18, blocks: [[2, 68], [2, 69]] },
  ],
};

// Annex E: Version 1–10 校正图形中心坐标
const ALIGNMENT_CENTERS = [
  null,
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

// 纠错等级格式位：L = 0b01 (1), M = 0b00 (0)
const ECC_FORMAT_BITS = { L: 1, M: 0 };

function encodeUtf8Bytes(text) {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(String(text ?? ""));
  }
  const str = unescape(encodeURIComponent(String(text ?? "")));
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i);
  return out;
}

function selectVersionAndLevel(byteLen, preferredLevel = "M") {
  const levels = preferredLevel === "L" ? ["L"] : ["M", "L"];
  for (const level of levels) {
    const specs = VERSION_SPEC[level];
    for (let v = 1; v <= 10; v++) {
      const charCountBits = v >= 10 ? 16 : 8;
      const neededBits = 4 + charCountBits + byteLen * 8;
      if (neededBits <= specs[v].data * 8) {
        return { version: v, level, spec: specs[v] };
      }
    }
  }
  throw new Error(`QR 内容超长（${byteLen} 字节，当前支持最长 271 字节）`);
}

function buildCodewords(bytes, version, spec) {
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1);
    }
  };

  // Mode indicator: Byte = 0100
  pushBits(0b0100, 4);
  // Character count indicator: V1-9 uses 8 bits, V10 uses 16 bits
  pushBits(bytes.length, version >= 10 ? 16 : 8);
  for (let i = 0; i < bytes.length; i++) {
    pushBits(bytes[i], 8);
  }

  const maxBits = spec.data * 8;
  // Terminator (up to 4 zero bits)
  const termLen = Math.min(4, maxBits - bits.length);
  pushBits(0, termLen);
  // Pad to byte boundary
  while (bits.length % 8 !== 0) bits.push(0);

  const dataBytes = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    dataBytes.push(b);
  }
  // Pad bytes alternating 0xEC, 0x11
  let padToggle = 0;
  while (dataBytes.length < spec.data) {
    dataBytes.push(padToggle === 0 ? 0xec : 0x11);
    padToggle ^= 1;
  }

  // Split into RS blocks and compute EC bytes
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (const [count, blockDataLen] of spec.blocks) {
    for (let c = 0; c < count; c++) {
      const slice = dataBytes.slice(offset, offset + blockDataLen);
      offset += blockDataLen;
      dataBlocks.push(slice);
      ecBlocks.push(rsComputeRemainder(slice, spec.ecPerBlock));
    }
  }

  // Interleave data codewords, then EC codewords
  const result = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) result.push(blk[i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const ec of ecBlocks) {
      if (i < ec.length) result.push(ec[i]);
    }
  }
  return result;
}

function computeFormatBits(level, mask) {
  const data = (ECC_FORMAT_BITS[level] << 3) | (mask & 7);
  let rem = data;
  for (let i = 0; i < 10; i++) {
    rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionBits(version) {
  let rem = version;
  for (let i = 0; i < 12; i++) {
    rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  }
  return (version << 12) | rem;
}

function maskPredicate(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function buildBaseMatrix(version) {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (r, c, val) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r][c] = val ? 1 : 0;
    isFunc[r][c] = 1;
  };

  // 1. Timing patterns
  for (let i = 0; i < size; i++) {
    setFunc(6, i, i % 2 === 0 ? 1 : 0);
    setFunc(i, 6, i % 2 === 0 ? 1 : 0);
  }

  // 2. Finder patterns + separators
  const drawFinder = (cr, cc) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const r = cr + dy;
        const c = cc + dx;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        setFunc(r, c, dist !== 2 && dist !== 4 ? 1 : 0);
      }
    }
  };
  drawFinder(3, 3);
  drawFinder(3, size - 4);
  drawFinder(size - 4, 3);

  // 3. Alignment patterns
  const centers = ALIGNMENT_CENTERS[version] || [];
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      const cr = centers[i];
      const cc = centers[j];
      // Skip corners overlapping finder patterns
      if ((i === 0 && j === 0) || (i === 0 && j === centers.length - 1) || (i === centers.length - 1 && j === 0)) {
        continue;
      }
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const dist = Math.max(Math.abs(dx), Math.abs(dy));
          setFunc(cr + dy, cc + dx, dist !== 1 ? 1 : 0);
        }
      }
    }
  }

  // 4. Reserve format information modules + dark module
  for (let i = 0; i <= 5; i++) setFunc(i, 8, 0);
  setFunc(7, 8, 0);
  setFunc(8, 8, 0);
  setFunc(8, 7, 0);
  for (let i = 9; i < 15; i++) setFunc(8, 14 - i, 0);
  for (let i = 0; i < 8; i++) setFunc(8, size - 1 - i, 0);
  for (let i = 8; i < 15; i++) setFunc(size - 15 + i, 8, 0);
  setFunc(size - 8, 8, 1); // Always-dark module

  // 5. Version information (Version >= 7)
  if (version >= 7) {
    const vBits = computeVersionBits(version);
    for (let i = 0; i < 18; i++) {
      const bit = (vBits >>> i) & 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  return { size, modules, isFunc };
}

function writeFormatInfo(modules, size, level, mask) {
  const bits = computeFormatBits(level, mask);
  for (let i = 0; i <= 5; i++) modules[i][8] = (bits >>> i) & 1;
  modules[7][8] = (bits >>> 6) & 1;
  modules[8][8] = (bits >>> 7) & 1;
  modules[8][7] = (bits >>> 8) & 1;
  for (let i = 9; i < 15; i++) modules[8][14 - i] = (bits >>> i) & 1;

  for (let i = 0; i < 8; i++) modules[8][size - 1 - i] = (bits >>> i) & 1;
  for (let i = 8; i < 15; i++) modules[size - 15 + i][8] = (bits >>> i) & 1;
  modules[size - 8][8] = 1;
}

function placeDataBits(modules, isFunc, size, codewords) {
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // Skip vertical timing column
    const upward = ((right + 1) & 2) === 0;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (isFunc[r][c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        modules[r][c] = bit;
      }
    }
  }
}

function computePenalty(modules, size) {
  let penalty = 0;

  // Rule 1: Adjacent runs of 5+ same color
  for (let r = 0; r < size; r++) {
    let runColor = modules[r][0];
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      if (modules[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c++) {
    let runColor = modules[0][c];
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      if (modules[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 3: Finder-like 1:1:3:1:1 patterns
  const matchPattern = (arr, start) => {
    // 10111010000 or 00001011101
    const a =
      arr[start] === 1 && arr[start + 1] === 0 && arr[start + 2] === 1 && arr[start + 3] === 1 &&
      arr[start + 4] === 1 && arr[start + 5] === 0 && arr[start + 6] === 1 &&
      arr[start + 7] === 0 && arr[start + 8] === 0 && arr[start + 9] === 0 && arr[start + 10] === 0;
    const b =
      arr[start] === 0 && arr[start + 1] === 0 && arr[start + 2] === 0 && arr[start + 3] === 0 &&
      arr[start + 4] === 1 && arr[start + 5] === 0 && arr[start + 6] === 1 && arr[start + 7] === 1 &&
      arr[start + 8] === 1 && arr[start + 9] === 0 && arr[start + 10] === 1;
    return a || b;
  };
  for (let r = 0; r < size; r++) {
    for (let c = 0; c <= size - 11; c++) {
      if (matchPattern(modules[r], c)) penalty += 40;
    }
  }
  const colBuf = new Uint8Array(size);
  for (let c = 0; c < size; c++) {
    for (let r = 0; r < size; r++) colBuf[r] = modules[r][c];
    for (let r = 0; r <= size - 11; r++) {
      if (matchPattern(colBuf, r)) penalty += 40;
    }
  }

  // Rule 4: Dark/light balance
  let dark = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) dark += modules[r][c];
  }
  const total = size * size;
  const k = Math.floor(Math.abs(dark * 20 - total * 10) / total);
  penalty += k * 10;

  return penalty;
}

/**
 * 生成二维码布尔矩阵（供测试或自定义绘制使用）
 */
export function generateQrMatrix(text, { eccLevel = "M" } = {}) {
  const bytes = encodeUtf8Bytes(text);
  const { version, level, spec } = selectVersionAndLevel(bytes.length, eccLevel);
  const codewords = buildCodewords(bytes, version, spec);
  const { size, modules: baseModules, isFunc } = buildBaseMatrix(version);
  placeDataBits(baseModules, isFunc, size, codewords);

  let bestMask = 0;
  let bestPenalty = Infinity;
  let bestModules = null;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = baseModules.map((row) => Uint8Array.from(row));
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFunc[r][c] && maskPredicate(mask, r, c)) {
          candidate[r][c] ^= 1;
        }
      }
    }
    writeFormatInfo(candidate, size, level, mask);
    const p = computePenalty(candidate, size);
    if (p < bestPenalty) {
      bestPenalty = p;
      bestMask = mask;
      bestModules = candidate;
    }
  }

  return { version, level, mask: bestMask, size, modules: bestModules };
}

/**
 * 渲染纯原生可扫码 QR Code SVG 字符串（零外部 CDN 依赖）
 */
export function renderQrSvg(
  text,
  { size = 220, fg = "#151210", bg = "#F4EBDE", quietZone = 3, eccLevel = "M" } = {}
) {
  const qr = generateQrMatrix(text, { eccLevel });
  const qz = Math.max(2, Number(quietZone) || 3);
  const dim = qr.size + qz * 2;
  const pxSize = Math.max(96, Number(size) || 220);

  // 合并同行连续暗块为单个 path，体积更小且渲染无锯齿
  const paths = [];
  for (let r = 0; r < qr.size; r++) {
    const row = qr.modules[r];
    let c = 0;
    while (c < qr.size) {
      if (!row[c]) {
        c++;
        continue;
      }
      const start = c;
      while (c < qr.size && row[c]) c++;
      const runLen = c - start;
      paths.push(`M${start + qz},${r + qz}h${runLen}v1h-${runLen}z`);
    }
  }

  const safeFg = String(fg || "#151210").replace(/["<>]/g, "");
  const safeBg = String(bg || "#F4EBDE").replace(/["<>]/g, "");

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${pxSize}" height="${pxSize}" shape-rendering="crispEdges" role="img" aria-label="望舒手机直传二维码">` +
    `<rect width="${dim}" height="${dim}" fill="${safeBg}" rx="2"/>` +
    `<path d="${paths.join("")}" fill="${safeFg}"/>` +
    `</svg>`
  );
}

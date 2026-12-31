'use strict';

// ISO/IEC 18004 Byte Mode (Error Correction Level M, V1–V16) zero-dependency QR encoder
const zlib = require('node:zlib');

const QR_EC_M = [
  null,
  [26, 10, 1, 16, 0, 0],
  [44, 16, 1, 28, 0, 0],
  [70, 26, 1, 44, 0, 0],
  [100, 18, 2, 32, 0, 0],
  [134, 24, 2, 43, 0, 0],
  [172, 16, 4, 27, 0, 0],
  [196, 18, 4, 31, 0, 0],
  [242, 22, 2, 38, 2, 39],
  [292, 22, 3, 36, 2, 37],
  [346, 26, 4, 43, 1, 44],
  [404, 30, 1, 50, 4, 51],
  [466, 22, 6, 36, 2, 37],
  [532, 22, 8, 37, 1, 38],
  [581, 24, 4, 40, 5, 41],
  [655, 24, 5, 41, 5, 42],
  [733, 28, 7, 45, 3, 46],
];

const ALIGN_POS = [
  null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
  [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
  [6, 30, 54], [6, 32, 58], [6, 34, 62], [6, 26, 46, 66],
  [6, 26, 48, 70], [6, 26, 50, 74],
];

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
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsCompute(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) rem[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return rem;
}

function bchFormatBits(mask) {
  const data = (0b00 << 3) | (mask & 0x7);
  let rem = data << 10;
  for (let i = 4; i >= 0; i--) {
    if (rem & (1 << (i + 10))) rem ^= 0x537 << i;
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function bchVersionBits(version) {
  let rem = version << 12;
  for (let i = 5; i >= 0; i--) {
    if (rem & (1 << (i + 12))) rem ^= 0x1f25 << i;
  }
  return (version << 12) | rem;
}

function selectVersion(byteLen) {
  for (let v = 1; v < QR_EC_M.length; v++) {
    const [, , g1b, g1d, g2b, g2d] = QR_EC_M[v];
    const totalDataBytes = g1b * g1d + g2b * g2d;
    const countBits = v <= 9 ? 8 : 16;
    if (4 + countBits + byteLen * 8 <= totalDataBytes * 8) return v;
  }
  throw new Error(`QR payload too long (${byteLen} bytes)`);
}

function buildCodewords(bytes, version) {
  const [, ecPerBlock, g1b, g1d, g2b, g2d] = QR_EC_M[version];
  const totalDataBytes = g1b * g1d + g2b * g2d;
  const countBits = version <= 9 ? 8 : 16;
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, countBits);
  for (const b of bytes) pushBits(b, 8);
  const term = Math.min(4, totalDataBytes * 8 - bits.length);
  for (let i = 0; i < term; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(totalDataBytes);
  let di = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let k = 0; k < 8; k++) v = (v << 1) | bits[i + k];
    data[di++] = v;
  }
  const pad = [0xec, 0x11];
  let pi = 0;
  while (di < totalDataBytes) data[di++] = pad[pi++ & 1];

  const blocks = [];
  const ecs = [];
  let offset = 0;
  for (let i = 0; i < g1b; i++) {
    const blk = data.subarray(offset, offset + g1d);
    blocks.push(blk);
    ecs.push(rsCompute(blk, ecPerBlock));
    offset += g1d;
  }
  for (let i = 0; i < g2b; i++) {
    const blk = data.subarray(offset, offset + g2d);
    blocks.push(blk);
    ecs.push(rsCompute(blk, ecPerBlock));
    offset += g2d;
  }
  const out = [];
  const maxDataLen = Math.max(g1d, g2d);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of blocks) if (i < blk.length) out.push(blk[i]);
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const ec of ecs) out.push(ec[i]);
  }
  return out;
}

function makeMatrix(size) {
  return Array.from({ length: size }, () => new Uint8Array(size));
}

function applyMaskBit(mask, r, c) {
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

function scoreMatrix(mat) {
  const n = mat.length;
  let penalty = 0;
  for (let r = 0; r < n; r++) {
    let runH = 1, runV = 1;
    for (let i = 1; i < n; i++) {
      if (mat[r][i] === mat[r][i - 1]) { runH++; if (runH === 5) penalty += 3; else if (runH > 5) penalty += 1; }
      else runH = 1;
      if (mat[i][r] === mat[i - 1][r]) { runV++; if (runV === 5) penalty += 3; else if (runV > 5) penalty += 1; }
      else runV = 1;
    }
  }
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = mat[r][c];
      if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) penalty += 3;
    }
  }
  const matchPat = (get, len) => {
    let p = 0;
    for (let i = 0; i <= len - 11; i++) {
      const a = get(i) === 1 && get(i + 1) === 0 && get(i + 2) === 1 && get(i + 3) === 1 && get(i + 4) === 1 &&
        get(i + 5) === 0 && get(i + 6) === 1 && get(i + 7) === 0 && get(i + 8) === 0 && get(i + 9) === 0 && get(i + 10) === 0;
      const b = get(i) === 0 && get(i + 1) === 0 && get(i + 2) === 0 && get(i + 3) === 0 && get(i + 4) === 1 &&
        get(i + 5) === 0 && get(i + 6) === 1 && get(i + 7) === 1 && get(i + 8) === 1 && get(i + 9) === 0 && get(i + 10) === 1;
      if (a || b) p += 40;
    }
    return p;
  };
  for (let i = 0; i < n; i++) {
    penalty += matchPat(c => mat[i][c], n);
    penalty += matchPat(r => mat[r][i], n);
  }
  let dark = 0;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) dark += mat[r][c];
  penalty += Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
  return penalty;
}

function drawFormat(mat, mask) {
  const n = mat.length;
  const bits = bchFormatBits(mask);
  const bit = i => (bits >>> i) & 1;
  for (let i = 0; i <= 5; i++) mat[8][i] = bit(14 - i);
  mat[8][7] = bit(8);
  mat[8][8] = bit(7);
  mat[7][8] = bit(6);
  for (let i = 0; i <= 5; i++) mat[5 - i][8] = bit(5 - i);
  for (let i = 0; i <= 6; i++) mat[n - 1 - i][8] = bit(14 - i);
  for (let i = 0; i <= 7; i++) mat[8][n - 8 + i] = bit(7 - i);
}

function encodeQrMatrix(text) {
  const bytes = Buffer.from(String(text || ''), 'utf8');
  if (!bytes.length) throw new Error('QR text cannot be empty');
  const version = selectVersion(bytes.length);
  const size = version * 4 + 17;
  const base = makeMatrix(size);
  const isFunc = makeMatrix(size);
  const setFunc = (r, c, v) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    base[r][c] = v ? 1 : 0;
    isFunc[r][c] = 1;
  };
  const drawFinder = (tr, tc) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = tr + dr, c = tc + dc;
        if (r < 0 || c < 0 || r >= size || c >= size) continue;
        const on = (dr >= 0 && dr <= 6 && (dc === 0 || dc === 6)) ||
          (dc >= 0 && dc <= 6 && (dr === 0 || dr === 6)) ||
          (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4);
        setFunc(r, c, on);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (const ar of ALIGN_POS[version]) {
    for (const ac of ALIGN_POS[version]) {
      if (isFunc[ar][ac]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setFunc(ar + dr, ac + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }
  for (let i = 8; i < size - 8; i++) {
    if (!isFunc[6][i]) setFunc(6, i, i % 2 === 0);
    if (!isFunc[i][6]) setFunc(i, 6, i % 2 === 0);
  }
  for (let i = 0; i <= 8; i++) {
    if (!isFunc[8][i]) isFunc[8][i] = 1;
    if (!isFunc[i][8]) isFunc[i][8] = 1;
  }
  for (let i = size - 8; i < size; i++) {
    isFunc[8][i] = 1;
    isFunc[i][8] = 1;
  }
  setFunc(size - 8, 8, 1);

  if (version >= 7) {
    const vBits = bchVersionBits(version);
    for (let i = 0; i < 18; i++) {
      const on = (vBits >>> i) & 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunc(a, b, on);
      setFunc(b, a, on);
    }
  }

  const codewords = buildCodewords(bytes, version);
  const dataBits = [];
  for (const cw of codewords) for (let i = 7; i >= 0; i--) dataBits.push((cw >>> i) & 1);

  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (!isFunc[r][c]) base[r][c] = bitIdx < dataBits.length ? dataBits[bitIdx++] : 0;
      }
    }
    upward = !upward;
  }

  let bestMat = null;
  let bestPenalty = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const mat = base.map(row => row.slice());
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFunc[r][c] && applyMaskBit(mask, r, c)) mat[r][c] ^= 1;
      }
    }
    drawFormat(mat, mask);
    const p = scoreMatrix(mat);
    if (p < bestPenalty) { bestPenalty = p; bestMat = mat; }
  }
  return bestMat;
}

function renderQrSvg(text, { margin = 4, fg = '#111111', bg = '#ffffff' } = {}) {
  const mat = encodeQrMatrix(text);
  const n = mat.length;
  const full = n + margin * 2;
  const parts = [];
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!mat[r][c]) { c++; continue; }
      const start = c;
      while (c < n && mat[r][c]) c++;
      parts.push(`M${start + margin},${r + margin}h${c - start}v1h-${c - start}z`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges"><rect width="${full}" height="${full}" fill="${bg}"/><path fill="${fg}" d="${parts.join('')}"/></svg>`;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function renderQrPng(text, { scale = 6, margin = 4 } = {}) {
  const mat = encodeQrMatrix(text);
  const n = mat.length;
  const px = (n + margin * 2) * scale;
  const stride = px + 1;
  const raw = Buffer.alloc(stride * px);
  for (let y = 0; y < px; y++) {
    const rowOff = y * stride;
    raw[rowOff] = 0;
    const mr = Math.floor(y / scale) - margin;
    const insideR = mr >= 0 && mr < n;
    for (let x = 0; x < px; x++) {
      const mc = Math.floor(x / scale) - margin;
      const dark = insideR && mc >= 0 && mc < n && mat[mr][mc] === 1;
      raw[rowOff + 1 + x] = dark ? 17 : 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(px, 0);
  ihdr.writeUInt32BE(px, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

module.exports = { encodeQrMatrix, renderQrSvg, renderQrPng };

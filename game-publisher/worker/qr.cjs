'use strict';

const EXP = new Array(512);
const LOG = new Array(256);
for (let i = 0, x = 1; i < 255; i += 1) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 256) x ^= 0x11d;
}
for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255];

const BLOCKS = [null, [10, [[1, 16]]], [16, [[1, 28]]], [26, [[1, 44]]], [18, [[2, 32]]], [24, [[2, 43]]], [16, [[4, 27]]], [18, [[4, 31]]], [22, [[2, 38], [2, 39]]], [22, [[3, 36], [2, 37]]], [26, [[4, 43], [1, 44]]], [30, [[1, 50], [4, 51]]], [22, [[6, 36], [2, 37]]], [22, [[8, 37], [1, 38]]], [24, [[4, 40], [5, 41]]]];
const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50], [6, 30, 54], [6, 32, 58], [6, 34, 62], [6, 26, 46, 66]];

function correction(data, count) {
  let gen = [1];
  for (let i = 0; i < count; i += 1) {
    const next = new Array(gen.length + 1).fill(0);
    gen.forEach((g, j) => {
      next[j] ^= g;
      if (g) next[j + 1] ^= EXP[LOG[g] + i];
    });
    gen = next;
  }
  const rest = [...data, ...new Array(count).fill(0)];
  for (let i = 0; i < data.length; i += 1) {
    const lead = rest[i];
    if (lead) gen.forEach((g, j) => { if (g) rest[i + j] ^= EXP[LOG[g] + LOG[lead]]; });
  }
  return rest.slice(data.length);
}

function codewords(text) {
  const bytes = [...Buffer.from(text, 'utf8')];
  const version = BLOCKS.findIndex((b, v) => b && b[1].reduce((n, [c, k]) => n + c * k, 0) * 8 >= 4 + (v > 9 ? 16 : 8) + bytes.length * 8);
  if (version < 1) throw new Error('text too long');
  const [ecCount, groups] = BLOCKS[version];
  const capacity = groups.reduce((n, [c, k]) => n + c * k, 0);
  let bits = `0100${bytes.length.toString(2).padStart(version > 9 ? 16 : 8, '0')}${bytes.map((b) => b.toString(2).padStart(8, '0')).join('')}`;
  bits += '0'.repeat(Math.min(4, capacity * 8 - bits.length));
  bits += '0'.repeat((8 - (bits.length % 8)) % 8);
  const data = bits.match(/.{8}/g).map((b) => parseInt(b, 2));
  for (let i = 0; data.length < capacity; i += 1) data.push(i % 2 ? 0x11 : 0xec);
  const blocks = [];
  let at = 0;
  for (const [count, size] of groups) for (let i = 0; i < count; i += 1) blocks.push(data.slice(at, at += size));
  const checks = blocks.map((b) => correction(b, ecCount));
  const out = [];
  for (let i = 0; i < Math.max(...blocks.map((b) => b.length)); i += 1) for (const b of blocks) if (i < b.length) out.push(b[i]);
  for (let i = 0; i < ecCount; i += 1) for (const c of checks) out.push(c[i]);
  return { version, out };
}

const MASKS = [(r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0];

function bch(value, poly, shift) {
  let rest = value << shift;
  const top = poly.toString(2).length;
  while (rest.toString(2).length >= top && rest) rest ^= poly << (rest.toString(2).length - top);
  return (value << shift) | rest;
}

function penalty(m) {
  const n = m.length;
  let score = 0;
  for (const get of [(r, c) => m[r][c], (r, c) => m[c][r]]) {
    for (let r = 0; r < n; r += 1) {
      const line = Array.from({ length: n }, (_, c) => (get(r, c) ? 1 : 0)).join('');
      for (const run of line.match(/0+|1+/g)) if (run.length >= 5) score += run.length - 2;
      for (const p of ['10111010000', '00001011101']) for (let i = line.indexOf(p); i >= 0; i = line.indexOf(p, i + 1)) score += 40;
    }
  }
  for (let r = 0; r < n - 1; r += 1) for (let c = 0; c < n - 1; c += 1) if (m[r][c] === m[r][c + 1] && m[r][c] === m[r + 1][c] && m[r][c] === m[r + 1][c + 1]) score += 3;
  const dark = m.flat().filter(Boolean).length / (n * n);
  return score + Math.floor(Math.abs(dark * 100 - 50) / 5) * 10;
}

function qr(text) {
  const { version, out } = codewords(text);
  const n = 17 + version * 4;
  const base = Array.from({ length: n }, () => new Array(n).fill(null));
  const set = (r, c, v) => { if (r >= 0 && c >= 0 && r < n && c < n) base[r][c] = Boolean(v); };
  for (const [r0, c0] of [[0, 0], [0, n - 7], [n - 7, 0]]) {
    for (let r = -1; r <= 7; r += 1) for (let c = -1; c <= 7; c += 1) {
      const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
      set(r0 + r, c0 + c, ring !== 2 && ring < 4);
    }
  }
  for (const r of ALIGN[version]) for (const c of ALIGN[version]) {
    if ((r < 9 && c < 9) || (r < 9 && c > n - 10) || (r > n - 10 && c < 9)) continue;
    for (let y = -2; y <= 2; y += 1) for (let x = -2; x <= 2; x += 1) set(r + y, c + x, Math.max(Math.abs(y), Math.abs(x)) !== 1);
  }
  for (let i = 8; i < n - 8; i += 1) {
    if (base[6][i] === null) set(6, i, i % 2 === 0);
    if (base[i][6] === null) set(i, 6, i % 2 === 0);
  }
  const format = (m, mask) => {
    const bits = bch(mask, 0x537, 10) ^ 0x5412;
    for (let i = 0; i < 15; i += 1) {
      const on = Boolean((bits >> i) & 1);
      m[i < 6 ? i : i < 8 ? i + 1 : n - 15 + i][8] = on;
      m[8][i < 8 ? n - 1 - i : i < 9 ? 7 : 14 - i] = on;
    }
    m[n - 8][8] = true;
  };
  format(base, 0);
  if (version > 6) {
    const bits = bch(version, 0x1f25, 12);
    for (let i = 0; i < 18; i += 1) {
      const on = (bits >> i) & 1;
      set(Math.floor(i / 3), n - 11 + (i % 3), on);
      set(n - 11 + (i % 3), Math.floor(i / 3), on);
    }
  }
  const stream = out.map((b) => b.toString(2).padStart(8, '0')).join('');
  let best = null;
  MASKS.forEach((mask, id) => {
    const m = base.map((row) => [...row]);
    let at = 0;
    let up = true;
    for (let right = n - 1; right > 0; right -= 2) {
      if (right === 6) right -= 1;
      for (let i = 0; i < n; i += 1) {
        const r = up ? n - 1 - i : i;
        for (const c of [right, right - 1]) {
          if (base[r][c] !== null) continue;
          m[r][c] = (stream[at] === '1') !== mask(r, c);
          at += 1;
        }
      }
      up = !up;
    }
    format(m, id);
    const score = penalty(m);
    if (!best || score < best.score) best = { score, m };
  });
  return best.m.map((row) => row.map((v) => (v ? '1' : '0')).join(''));
}

module.exports = { qr };

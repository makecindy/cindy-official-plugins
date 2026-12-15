'use strict';

// Offline QR Model 2, byte mode, error correction L. No login URL leaves
// this process. Version, data codewords, blocks, parity per block, centres.
const sizes = [
  [6, 136, 2, 18, [6, 34]],
  [10, 274, 4, 18, [6, 28, 50]],
  [15, 523, 6, 22, [6, 26, 48, 70]],
  [20, 861, 8, 28, [6, 34, 62, 90]],
];

function multiply(a, b) {
  let n = 0;
  while (b) {
    if (b & 1) n ^= a;
    b >>= 1;
    a = (a << 1) ^ (a & 128 ? 0x11d : 0);
  }
  return n;
}

function encode(data, length, count, parity) {
  const bits = '0100' + data.length.toString(2).padStart(length < 256 ? 8 : 16, '0') +
    Array.from(data, (b) => b.toString(2).padStart(8, '0')).join('') + '0000';
  const words = bits.match(/.{8}/g).map((b) => parseInt(b, 2));
  for (let i = 0; words.length < length; i++) words.push(i % 2 ? 0x11 : 0xec);

  // Reed–Solomon over GF(256), followed by data and parity interleaving.
  let generator = [1];
  for (let i = 0, root = 1; i < parity; i++, root = multiply(root, 2)) {
    generator.push(0);
    for (let j = generator.length - 1; j > 0; j--) generator[j] ^= multiply(generator[j - 1], root);
  }
  const blocks = [], checks = [];
  for (let i = 0; i < count; i++) {
    const block = words.splice(0, Math.floor(length / count) + Number(i >= count - length % count));
    const check = Array(parity).fill(0);
    for (const word of block) {
      const factor = word ^ check.shift();
      check.push(0);
      for (let j = 0; j < parity; j++) check[j] ^= multiply(factor, generator[j + 1]);
    }
    blocks.push(block);
    checks.push(check);
  }
  const result = [];
  for (const group of [blocks, checks]) {
    for (let i = 0; i < group.at(-1).length; i++) {
      for (const block of group) if (i < block.length) result.push(block[i]);
    }
  }
  return result;
}

function matrix(url) {
  const data = Buffer.from(url);
  const spec = sizes.find(([v, length]) => data.length + (v < 10 ? 2 : 3) <= length);
  if (!spec) throw new RangeError('QR size');
  const [version, length, count, parity, centres] = spec;
  const stream = encode(data, length, count, parity);
  const size = version * 4 + 17;
  const rows = Array.from({ length: size }, () => Array(size));
  for (let i = 0; i < size; i++) rows[6][i] = rows[i][6] = 1 - i % 2;
  function square(x, y, radius, rings) {
    for (let i = -radius; i <= radius; i++) {
      for (let j = -radius; j <= radius; j++) {
        if (rows[y + i] && x + j >= 0 && x + j < size) rows[y + i][x + j] = rings[Math.max(Math.abs(i), Math.abs(j))];
      }
    }
  }
  for (const [x, y] of [[3, 3], [size - 4, 3], [3, size - 4]]) square(x, y, 4, [1, 1, 0, 1, 0]);
  for (const x of centres) for (const y of centres) {
    if (x === 6 && (y === 6 || y === size - 7) || y === 6 && x === size - 7) continue;
    square(x, y, 2, [1, 0, 1]);
  }
  if (version >= 7) {
    let remainder = version;
    for (let i = 0; i < 12; i++) remainder = (remainder << 1) ^ (remainder & 2048 ? 0x1f25 : 0);
    const bits = (version << 12) | remainder;
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + i % 3, b = Math.floor(i / 3);
      rows[a][b] = rows[b][a] = (bits >> i) & 1;
    }
  }
  // Format codeword for L, mask 0. Write both copies and the dark module.
  for (let i = 0; i < 15; i++) {
    const bit = (0x77c4 >> i) & 1;
    if (i < 8) rows[i < 6 ? i : i + 1][8] = rows[8][size - 1 - i] = bit;
    else rows[8][i === 8 ? 7 : 14 - i] = rows[size - 15 + i][8] = bit;
  }
  rows[size - 8][8] = 1;
  let index = 0, up = true;
  for (let right = size - 1; right > 0; right -= 2, up = !up) {
    if (right === 6) right--;
    for (let i = 0; i < size; i++) {
      const y = up ? size - 1 - i : i;
      for (const x of [right, right - 1]) {
        if (rows[y][x] !== undefined) continue;
        const bit = (stream[index >> 3] >> (7 - index % 8)) & 1;
        rows[y][x] = bit ^ Number((x + y) % 2 === 0);
        index++;
      }
    }
  }
  return rows.map((row) => row.join(''));
}

module.exports = { matrix };

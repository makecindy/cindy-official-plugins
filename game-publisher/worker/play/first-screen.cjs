'use strict';

// 首屏体积账单：按评审口径（docs/open/README.md「First screen size」）逐个文件列出 ready 前实际传输的字节，
// 并按文件类型给出具体的瘦身建议。文本按压缩后计，图片、音频、字体、模型按原大小计。

const fs = require('node:fs');
const path = require('node:path');
const { COMPRESSIBLE_PATH_RE, LIMITS } = require('./policy.cjs');

const KB = 1024;
const MiB = 1048576;
const fmt = n => (n >= MiB ? (n / MiB).toFixed(2) + ' MiB' : n >= KB ? Math.round(n / KB) + ' KB' : Math.max(0, n) + ' B');

// judge-check.mjs · formatMobileEta：2–4 Mbps 常见移动网（250–500 KB/s）
function mobileEta(bytes) {
  const b = Math.max(0, Number(bytes) || 0);
  const f = s => (s >= 10 ? String(Math.round(s)) : s.toFixed(1));
  const lo = f(Math.max(0.1, b / 500000)), hi = f(Math.max(0.1, b / 250000));
  return lo === hi ? lo : `${lo}–${hi}`;
}

function imageSize(buf, ext) {
  try {
    if (ext === 'png' && buf.length > 24 && buf.readUInt32BE(12) === 0x49484452) return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
    if (ext === 'gif' && buf.length > 10) return [buf.readUInt16LE(6), buf.readUInt16LE(8)];
    if ((ext === 'jpg' || ext === 'jpeg') && buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i++; continue; }
        const marker = buf[i + 1];
        const len = buf.readUInt16BE(i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return [buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5)];
        i += 2 + len;
      }
    }
    if (ext === 'webp' && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
      const chunk = buf.toString('ascii', 12, 16);
      if (chunk === 'VP8X') return [1 + buf.readUIntLE(24, 3), 1 + buf.readUIntLE(27, 3)];
      if (chunk === 'VP8L') { const b = buf.readUInt32LE(21); return [1 + (b & 0x3fff), 1 + ((b >> 14) & 0x3fff)]; }
      if (chunk === 'VP8 ') return [buf.readUInt16LE(26) & 0x3fff, buf.readUInt16LE(28) & 0x3fff];
    }
  } catch {}
  return null;
}

function adviceFor(rel, entry, gameDir) {
  const ext = (rel.split('.').pop() || '').toLowerCase();
  const out = [];
  const t = entry.transferBytes;
  let dims = null;
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp'].includes(ext)) {
    try { dims = imageSize(fs.readFileSync(path.join(gameDir, rel)), ext); } catch {}
    if (['png', 'jpg', 'jpeg', 'gif', 'bmp'].includes(ext) && t > 150 * KB) out.push('换成 webp（或 avif），同样画质通常能小一半以上');
    if (dims && Math.max(dims[0], dims[1]) > 1080 && t > 100 * KB) out.push(`实际 ${dims[0]}×${dims[1]}，按显示尺寸缩小；全屏背景长边一般 1080 px 就够`);
    else if (['webp', 'avif'].includes(ext) && t > 400 * KB) out.push('图片仍然很大，降低尺寸或质量，或拆成首屏用的小图和之后加载的大图');
  } else if (ext === 'wav') {
    out.push('换成 ogg 或 m4a（适中码率），wav 不压缩');
  } else if (['ogg', 'mp3', 'm4a', 'aac', 'opus', 'flac'].includes(ext) && t > 200 * KB) {
    out.push('首屏用不到的音乐放到 ready 之后或玩家点开后再加载；需要的就缩短并循环');
  } else if (['mp4', 'webm', 'mov', 'm4v'].includes(ext)) {
    out.push('首屏不要放视频，ready 之后再加载');
  } else if (['ttf', 'otf', 'woff', 'woff2'].includes(ext) && t > 150 * KB) {
    out.push('字体子集化，只保留画面上用到的字');
  } else if (['glb', 'gltf', 'bin', 'ktx2', 'basis', 'obj'].includes(ext) && t > 500 * KB) {
    out.push('压缩网格（如 meshopt / draco），贴图改用 ktx2 / basis，并只加载第一局要用的模型');
  } else if (/\.html?$/i.test(rel)) {
    try {
      const html = fs.readFileSync(path.join(gameDir, rel), 'utf8');
      let inline = 0;
      for (const m of html.matchAll(/data:[a-z0-9.+/-]+;base64,[A-Za-z0-9+/=]{512,}/gi)) inline += m[0].length;
      if (inline > 100 * KB) out.push(`页面里内联了约 ${fmt(inline)} 的 base64 资源，拆成独立文件才能被压缩和缓存`);
    } catch {}
  } else if (/\.[cm]?js$/i.test(rel) && t > 300 * KB) {
    out.push('去掉没用到的引擎模块和库，或把第一局用不到的代码放到 ready 之后加载');
  } else if (ext === 'json' && t > 300 * KB) {
    out.push('关卡或地图数据只先带第一段，其余在 ready 之后读取');
  }
  return { dims, advice: out };
}

// entries：ready 之前（含）开始的内容请求，{ rel, status, rawBytes, transferBytes, done }
function buildFirstScreenBill({ entries = [], gameDir, ready = true, allFiles = [] }) {
  const byRel = new Map();
  let incomplete = 0;
  for (const e of entries) {
    if (!e.done) { incomplete++; continue; }
    if (!(e.status >= 200 && e.status < 400)) continue;
    const prev = byRel.get(e.rel) || { rel: e.rel, rawBytes: 0, transferBytes: 0, requests: 0 };
    prev.requests++;
    prev.rawBytes = Math.max(prev.rawBytes, e.rawBytes || 0);
    prev.transferBytes += e.transferBytes || 0;
    byRel.set(e.rel, prev);
  }
  const files = [...byRel.values()].map(f => {
    const { dims, advice } = adviceFor(f.rel, f, gameDir);
    return {
      path: f.rel,
      transferBytes: f.transferBytes,
      rawBytes: f.rawBytes,
      requests: f.requests,
      compressed: COMPRESSIBLE_PATH_RE.test(f.rel),
      ...(dims ? { dims } : {}),
      share: 0,
      advice,
    };
  }).sort((a, b) => b.transferBytes - a.transferBytes);
  const transferBytes = files.reduce((s, f) => s + f.transferBytes, 0);
  const rawBytes = files.reduce((s, f) => s + f.rawBytes, 0);
  for (const f of files) f.share = transferBytes ? Math.round((f.transferBytes / transferBytes) * 1000) / 10 : 0;

  const loaded = new Set(files.map(f => f.path));
  const deferred = allFiles.filter(f => !loaded.has(f.rel));
  const deferredBytes = deferred.reduce((s, f) => s + f.size, 0);

  const verdict = !ready ? 'unmeasured'
    : incomplete > 0 ? 'unmeasured'
      : transferBytes > LIMITS.initialTransferHardLimitBytes ? 'over'
        : transferBytes > LIMITS.initialTransferSuggestedBytes ? 'tight'
          : 'ok';

  const tips = [];
  if (verdict === 'over' || verdict === 'tight') {
    const top = files.filter(f => f.advice.length).slice(0, 3);
    for (const f of top) tips.push(`${f.path}（${fmt(f.transferBytes)}）：${f.advice[0]}`);
    if (!top.length) tips.push('把第一局用不到的关卡、音乐、皮肤和特效放到发出 ready 之后再加载');
  }

  return {
    verdict,
    transferBytes,
    rawBytes,
    transferHuman: fmt(transferBytes),
    requestCount: files.reduce((s, f) => s + f.requests, 0),
    incompleteRequestCount: incomplete,
    limitBytes: LIMITS.initialTransferHardLimitBytes,
    suggestedBytes: LIMITS.initialTransferSuggestedBytes,
    mobileEtaSeconds: mobileEta(transferBytes),
    files: files.slice(0, 40),
    deferredFileCount: deferred.length,
    deferredBytes,
    tips,
  };
}

function listGameFiles(gameDir) {
  const out = [];
  const walk = (dir, rel) => {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const abs = path.join(dir, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(abs, r);
      else if (e.isFile()) { try { out.push({ rel: r, size: fs.statSync(abs).size }); } catch {} }
    }
  };
  walk(gameDir, '');
  return out;
}

module.exports = { buildFirstScreenBill, listGameFiles, mobileEta, formatBytes: fmt };

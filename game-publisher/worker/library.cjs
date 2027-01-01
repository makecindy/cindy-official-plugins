'use strict';
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const F = require('./files.cjs');
const { htmlRefs, totalBytes } = require('./checks.cjs');

const KEEP = 40;
const KINDS = [
  ['脚本', /\.(m?js|cjs|wasm)$/i], ['图片', /\.(png|jpe?g|webp|gif|avif|svg|ico)$/i], ['声音', /\.(mp3|ogg|m4a|wav)$/i],
  ['视频', /\.(mp4|webm|mov)$/i], ['字体', /\.(woff2?|ttf|otf)$/i], ['三维模型', /\.(glb|gltf|bin|fbx|obj)$/i], ['网页和样式', /\.(html?|css)$/i],
];

function analyseFiles(files) {
  const groups = new Map();
  for (const [rel, data] of files) {
    const kind = KINDS.find(([, test]) => test.test(rel))?.[0] || '其他';
    const group = groups.get(kind) || { kind, bytes: 0, count: 0 };
    group.bytes += data.length;
    group.count += 1;
    groups.set(kind, group);
  }
  const total = totalBytes(files);
  const packed = total > 64 * 1024 * 1024 ? null : [...files.values()].reduce((sum, data) => sum + Math.min(data.length, zlib.gzipSync(data, { level: 5 }).length), 0);
  const entry = files.get('index.html')?.toString('utf8') || '';
  const first = new Set(['index.html', ...htmlRefs(entry).map((r) => path.posix.normalize(r.url.split(/[?#]/)[0]))].filter((rel) => files.has(rel)));
  return {
    total, packed, count: files.size,
    first: [...first].reduce((sum, rel) => sum + files.get(rel).length, 0),
    groups: [...groups.values()].sort((a, b) => b.bytes - a.bytes),
    largest: [...files].map(([rel, data]) => ({ rel, bytes: data.length })).sort((a, b) => b.bytes - a.bytes).slice(0, 8),
  };
}

class Versions {
  constructor(home, key) {
    this.dir = path.join(home, 'versions', key);
    this.index = path.join(this.dir, 'index.json');
  }

  list() { return F.readJson(this.index, []); }

  blob(hash) { return path.join(this.dir, 'blobs', hash); }

  save(files, label, now = Date.now()) {
    const hash = F.fingerprint(files);
    const items = this.list();
    if (items[0]?.hash === hash) {
      if (label && !items[0].label) { items[0].label = label; F.writeJson(this.index, items); }
      return items[0];
    }
    const map = {};
    fs.mkdirSync(path.join(this.dir, 'blobs'), { recursive: true });
    for (const [rel, data] of files) {
      map[rel] = F.sha(data);
      if (!fs.existsSync(this.blob(map[rel]))) fs.writeFileSync(this.blob(map[rel]), data);
    }
    const before = items[0]?.files || {};
    const item = {
      id: crypto.randomBytes(6).toString('hex'), at: new Date(now).toISOString(), hash, label: label || '', bytes: totalBytes(files), files: map,
      added: Object.keys(map).filter((rel) => !before[rel]).length,
      changed: Object.keys(map).filter((rel) => before[rel] && before[rel] !== map[rel]).length,
      removed: Object.keys(before).filter((rel) => !map[rel]).length,
    };
    const next = [item, ...items].slice(0, KEEP);
    F.writeJson(this.index, next);
    const used = new Set(next.flatMap((v) => Object.values(v.files)));
    for (const name of fs.readdirSync(path.join(this.dir, 'blobs'))) if (!used.has(name)) F.removeOwned(this.blob(name), this.dir);
    return item;
  }

  read(id) {
    const item = this.list().find((v) => v.id === id);
    if (!item) throw new F.UserError('找不到这个版本。');
    const files = new Map(Object.entries(item.files).map(([rel, hash]) => [rel, fs.readFileSync(this.blob(hash))]));
    if (F.fingerprint(files) !== item.hash) throw new F.UserError('这个版本的备份不完整，没有恢复。');
    return { item, files };
  }
}

module.exports = { analyseFiles, Versions };

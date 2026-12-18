'use strict';

// 上架外观：读 game.json 里的封面、底色、标识，生成封面草稿，作者确认后才写进游戏。
// 草稿放在游戏目录的 .taptap-play/ 下（点开头的目录不会被发布）。
// 平台要求：封面是 webp / png / jpg，≤ 300 KB，建议 600 × 800（3:4）；底色 #rrggbb；标识 1–4 个可见字符，最好是一个表情。

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

let CATEGORIES = {};
try { CATEGORIES = require('./categories.json'); } catch {}
const COVER_MAX = 300 * 1024;
const COVER_W = 600;
const COVER_H = 800;
const DRAFT_DIR = '.taptap-play';
const DRAFT_FILE = 'cover-draft.webp';
const DRAFT_META = 'cover-draft.json';
const POSTER_RE = /^#[0-9a-f]{6}$/i;
const IMAGE_EXT_RE = /\.(webp|png|jpe?g)$/i;

// 只读文件头拿到格式和尺寸，不解码像素
function imageInfo(buf) {
  if (!buf || buf.length < 16) return null;
  if (buf.readUInt32BE(0) === 0x89504e47) return { type: 'png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if ((marker >= 0xc0 && marker <= 0xcf) && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { type: 'jpeg', width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
      }
      i += 2 + len;
    }
    return { type: 'jpeg', width: 0, height: 0 };
  }
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8X') return { type: 'webp', width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    if (chunk === 'VP8L') { const b = buf.readUInt32LE(21); return { type: 'webp', width: 1 + (b & 0x3fff), height: 1 + ((b >> 14) & 0x3fff) }; }
    if (chunk === 'VP8 ') return { type: 'webp', width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    return { type: 'webp', width: 0, height: 0 };
  }
  return null;
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

// 封面和草稿都只使用游戏目录里的普通文件，不跟随符号链接或目录联接。
function insideGame(gameDir, rel) {
  if (typeof rel !== 'string' || !rel) return null;
  const root = fs.realpathSync(gameDir);
  const relative = path.relative(root, path.resolve(root, rel));
  if (!relative || relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) return null;
  const parts = relative.split(path.sep);
  let cursor = root;
  for (const [index, part] of parts.entries()) {
    cursor = path.join(cursor, part);
    const entry = fs.lstatSync(cursor, { throwIfNoEntry: false });
    if (!entry) return path.join(root, relative);
    if (entry.isSymbolicLink() || (index < parts.length - 1 ? !entry.isDirectory() : !entry.isFile())) return null;
  }
  return cursor;
}

function checkedFile(gameDir, rel) {
  const file = insideGame(gameDir, rel);
  if (!file) throw Object.assign(new Error('Cover files must be regular files inside the game directory'), { code: 'cover_path' });
  return file;
}

// 原子替换文件，避免沿着已有链接写入，也不会覆盖与游戏文件硬链接的其它文件。
function replaceFile(file, data) {
  const temp = fs.mkdtempSync(path.join(path.dirname(file), '.cover-'));
  const staged = path.join(temp, 'file');
  try {
    fs.writeFileSync(staged, data);
    fs.renameSync(staged, file);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

function fileFacts(abs) {
  try {
    const st = fs.statSync(abs);
    if (!st.isFile()) return null;
    const head = Buffer.alloc(Math.min(st.size, 64 * 1024));
    const fd = fs.openSync(abs, 'r');
    try { fs.readSync(fd, head, 0, head.length, 0); } finally { fs.closeSync(fd); }
    const info = imageInfo(head) || {};
    return { bytes: st.size, type: info.type || null, width: info.width || 0, height: info.height || 0, mtimeMs: st.mtimeMs };
  } catch { return null; }
}

// 作者能看懂、能照着改的问题；平台的红线规则仍以 CLI check 为准，这里只补「好不好看」的提醒
function coverNotes(facts) {
  const notes = [];
  if (!facts) return notes;
  if (facts.bytes > COVER_MAX) notes.push({ level: 'block', id: 'cover.size' });
  if (facts.width && facts.height) {
    const ratio = facts.width / facts.height;
    if (Math.abs(ratio - 0.75) > 0.03) notes.push({ level: 'warn', id: 'cover.ratio' });
    if (facts.width < 450 || facts.height < 600) notes.push({ level: 'warn', id: 'cover.small' });
  }
  return notes;
}

function storeLook(gameDir) {
  const cfg = readJson(insideGame(gameDir, 'game.json')) || {};
  const coverAbs = insideGame(gameDir, cfg.cover);
  const cover = coverAbs ? fileFacts(coverAbs) : null;
  const draftAbs = insideGame(gameDir, path.join(DRAFT_DIR, DRAFT_FILE));
  const draft = fileFacts(draftAbs);
  const draftMeta = draft ? readJson(insideGame(gameDir, path.join(DRAFT_DIR, DRAFT_META))) || {} : null;
  if (draft) {
    // 旧版草稿也能直接确认。相同图片重新生成、或复制到另一个游戏，都是另一份草稿。
    const hash = createHash('sha256').update(JSON.stringify([gameDir, draft.mtimeMs, draft.bytes]));
    if (draft.bytes <= COVER_MAX) hash.update(fs.readFileSync(draftAbs));
    draft.id = hash.digest('hex').slice(0, 24);
  }
  const mark = typeof cfg.mark === 'string' ? cfg.mark : '';
  return {
    title: typeof cfg.title === 'string' ? cfg.title : '',
    category: typeof cfg.category === 'string' ? cfg.category : '',
    categoryLabel: CATEGORIES[cfg.category] || null,
    poster: typeof cfg.poster === 'string' ? cfg.poster : '',
    posterValid: POSTER_RE.test(cfg.poster || ''),
    mark,
    markValid: !!mark.trim() && Array.from(mark).length <= 4,
    coverPath: typeof cfg.cover === 'string' ? cfg.cover : '',
    cover: cover ? { ...cover, notes: coverNotes(cover) } : null,
    draft: draft ? { ...draft, source: draftMeta.source || null, createdAt: draftMeta.createdAt || null } : null,
    limits: { bytes: COVER_MAX, width: COVER_W, height: COVER_H },
  };
}

function loadPlaywright(vendorDir) {
  try { return require(vendorDir); } catch { return null; }
}

// 用本机 Chrome / Edge 的 canvas 把图片裁成 3:4、缩到 600 × 800，编码成 webp，压到 300 KB 以内
async function encodeCover(srcBuf, { vendorDir, mime }) {
  const pw = loadPlaywright(vendorDir);
  if (!pw) throw Object.assign(new Error('playwright-core is missing from the plugin'), { code: 'no_playwright' });
  let browser = null;
  for (const channel of ['chrome', 'msedge', undefined]) {
    try { browser = await pw.chromium.launch({ headless: true, ...(channel ? { channel } : {}) }); break; } catch {}
  }
  if (!browser) throw Object.assign(new Error('No Chrome or Edge on this computer'), { code: 'no_browser' });
  try {
    const page = await browser.newPage();
    const dataUrl = `data:${mime};base64,${srcBuf.toString('base64')}`;
    const out = await page.evaluate(async ({ dataUrl, W, H, max }) => {
      const img = new Image();
      img.src = dataUrl;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = W; c.height = H;
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      // 居中裁成 3:4（和 App 里 object-fit: cover 一样）
      const s = Math.max(W / img.naturalWidth, H / img.naturalHeight);
      const dw = img.naturalWidth * s, dh = img.naturalHeight * s;
      g.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
      for (const q of [0.9, 0.82, 0.74, 0.66, 0.58, 0.5, 0.42]) {
        const url = c.toDataURL('image/webp', q);
        if (!url.startsWith('data:image/webp')) return { error: 'webp_unsupported' };
        const b64 = url.slice(url.indexOf(',') + 1);
        if (b64.length * 0.75 <= max || q === 0.42) return { b64, q, srcW: img.naturalWidth, srcH: img.naturalHeight };
      }
      return { error: 'too_big' };
    }, { dataUrl, W: COVER_W, H: COVER_H, max: COVER_MAX - 4096 });
    if (out.error) throw Object.assign(new Error(out.error), { code: out.error });
    return { buf: Buffer.from(out.b64, 'base64'), quality: out.q, source: { width: out.srcW, height: out.srcH } };
  } finally {
    await browser.close().catch(() => {});
  }
}

const MIME = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };

// image：游戏目录里的相对路径、本机绝对路径，或 { data: Buffer, name }（Cindy 交给插件的图片）
async function makeDraft(gameDir, image, { vendorDir }) {
  let buf, source;
  if (image && Buffer.isBuffer(image.data)) {
    buf = image.data;
    source = image.name || 'attachment';
  } else {
    if (typeof image !== 'string' || !image.trim()) throw Object.assign(new Error('image is required'), { code: 'image_required' });
    const abs = checkedFile(gameDir, image);
    try { buf = fs.readFileSync(abs); } catch { throw Object.assign(new Error(`Cannot read ${image}`), { code: 'image_unreadable' }); }
    source = path.basename(abs);
  }
  const info = imageInfo(buf);
  if (!info) throw Object.assign(new Error('Only PNG, JPEG or WebP images can be used'), { code: 'image_type' });
  if (buf.length > 40 * 1024 * 1024) throw Object.assign(new Error('The image is over 40 MB'), { code: 'image_too_big' });
  const enc = await encodeCover(buf, { vendorDir, mime: MIME[info.type] });
  const file = checkedFile(gameDir, path.join(DRAFT_DIR, DRAFT_FILE));
  const meta = checkedFile(gameDir, path.join(DRAFT_DIR, DRAFT_META));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  replaceFile(file, enc.buf);
  replaceFile(meta, JSON.stringify({ source, sourceSize: enc.source, quality: enc.quality, createdAt: new Date().toISOString() }, null, 2));
  return storeLook(gameDir);
}

// 只改 game.json 里 "cover" 的值，保留作者的格式和其它字段
function setCoverField(file, text, rel) {
  const re = /("cover"\s*:\s*)"(?:[^"\\]|\\.)*"/;
  let next;
  if (re.test(text)) next = text.replace(re, (_match, prefix) => prefix + JSON.stringify(rel));
  else {
    const cfg = JSON.parse(text);
    cfg.cover = rel;
    next = JSON.stringify(cfg, null, 2) + '\n';
  }
  replaceFile(file, next);
}

function applyDraft(gameDir) {
  const draftAbs = checkedFile(gameDir, path.join(DRAFT_DIR, DRAFT_FILE));
  if (!fs.existsSync(draftAbs)) throw Object.assign(new Error('There is no cover draft'), { code: 'no_draft' });
  const configFile = checkedFile(gameDir, 'game.json');
  const text = fs.readFileSync(configFile, 'utf8');
  const cfg = JSON.parse(text);
  // 原来就是 webp 就原位替换；否则写 cover.webp 并改 game.json。
  const current = typeof cfg.cover === 'string' && /\.webp$/i.test(cfg.cover) ? cfg.cover : 'cover.webp';
  const target = checkedFile(gameDir, current);
  replaceFile(target, fs.readFileSync(draftAbs));
  if (cfg.cover !== current) setCoverField(configFile, text, current);
  discardDraft(gameDir);
  return { ...storeLook(gameDir), applied: current };
}

function discardDraft(gameDir) {
  const files = [DRAFT_FILE, DRAFT_META].map(f => checkedFile(gameDir, path.join(DRAFT_DIR, f)));
  for (const file of files) {
    try { fs.unlinkSync(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  try { fs.rmdirSync(path.dirname(files[0])); } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTEMPTY') throw e; }
  return storeLook(gameDir);
}

function coverFile(gameDir, which) {
  if (which === 'draft') return insideGame(gameDir, path.join(DRAFT_DIR, DRAFT_FILE));
  const cfg = readJson(insideGame(gameDir, 'game.json')) || {};
  return insideGame(gameDir, cfg.cover);
}

module.exports = { imageInfo, storeLook, makeDraft, applyDraft, discardDraft, coverFile, IMAGE_EXT_RE, COVER_MAX };

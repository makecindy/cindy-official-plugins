'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_FILES = 10000;
// The input tree must accommodate an HTML5 ZIP before per-platform checks run.
const MAX_BYTES = 500 * 1024 * 1024;
const MAX_FILE_BYTES = 200 * 1024 * 1024;
const SKIP_DIRS = new Set(['node_modules', '__MACOSX']);
const SKIP_FILES = new Set(['thumbs.db', 'desktop.ini']);
const TEXT = /\.(html?|m?js|cjs|css|json|txt|svg|xml|md|glsl|vert|frag|csv|atlas|fnt|gltf)$/i;

const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
const isText = (rel) => TEXT.test(rel);

class UserError extends Error {
  constructor(message, code = 'USER_ERROR') {
    super(message);
    this.code = code;
  }
}

function listFiles(root) {
  const out = [];
  let bytes = 0;
  const visit = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const rel = prefix + entry.name;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) visit(abs, `${rel}/`);
      } else if (entry.isFile() && !/\.cindy$/i.test(entry.name) && !SKIP_FILES.has(entry.name.toLowerCase())) {
        const stat = fs.statSync(abs);
        bytes += stat.size;
        out.push({ rel, abs, size: stat.size, mtime: stat.mtimeMs });
        if (out.length > MAX_FILES) throw new UserError(`文件超过 ${MAX_FILES} 个，请选择游戏的构建结果目录，而不是整个工程。`);
        if (stat.size > MAX_FILE_BYTES) throw new UserError(`单个文件超过 200 MB，请拆分资源后重试。文件为 ${rel}`);
        if (bytes > MAX_BYTES) throw new UserError('游戏超过 500 MB，请先精简素材，或选择构建结果目录。');
      }
    }
  };
  visit(root, '');
  return out.sort((a, b) => (a.rel < b.rel ? -1 : 1));
}

function readTree(root) {
  const files = new Map();
  if (!fs.existsSync(root)) return files;
  for (const file of listFiles(root)) files.set(file.rel, fs.readFileSync(file.abs));
  return files;
}

function signature(root) {
  if (!fs.existsSync(root)) return 'none';
  return sha(listFiles(root).map((f) => `${f.rel}|${f.size}|${f.mtime}`).join('\n'));
}

function fingerprint(files) {
  const hash = crypto.createHash('sha256');
  for (const rel of [...files.keys()].sort()) hash.update(`${rel}\0${sha(files.get(rel))}\n`);
  return hash.digest('hex');
}

function inside(root, rel) {
  const abs = path.resolve(root, rel);
  const base = path.resolve(root);
  if (abs !== base && !abs.startsWith(base + path.sep)) throw new UserError('文件路径超出了游戏目录。', 'BAD_PATH');
  return abs;
}

function writeTree(root, files) {
  fs.mkdirSync(root, { recursive: true });
  for (const [rel, data] of files) {
    const abs = inside(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, data);
  }
}

function removeOwned(target, owner) {
  const abs = path.resolve(target);
  const base = path.resolve(owner);
  if (!abs.startsWith(base + path.sep)) throw new Error(`refusing to remove ${abs}`);
  fs.rmSync(abs, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(temp, file);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    if (error instanceof SyntaxError) throw new UserError(`${path.basename(file)} 的内容已损坏，无法读取。请先检查这个文件：${file}`, 'BAD_JSON');
    throw error;
  }
}

function findGameRoot(dir) {
  const has = (sub) => fs.existsSync(path.join(dir, sub, 'index.html'));
  const built = ['dist', 'build', 'build/web-mobile', 'build/web-desktop', 'build/web', 'web', 'out', 'www', 'public'].find(has);
  if (has('.')) {
    const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
    const hasPkg = fs.existsSync(path.join(dir, 'package.json'));
    const needsBuild = hasPkg && (
      /<script[^>]+src=["']\/?(?:\.\/)?src\/[^"']+\.(?:tsx?|jsx?|vue)["']/i.test(html)
      || (/<script[^>]+type=["']?module["']?[^>]+src=["']\/?(?:\.\/)?src\/[^"']+\.m?js["']/i.test(html)
        && ['vite.config.js', 'vite.config.ts', 'vite.config.mjs', 'vite.config.cjs'].some((f) => fs.existsSync(path.join(dir, f))))
    );
    if (!needsBuild) return dir;
    if (built && built !== 'public') return path.join(dir, built);
    throw new UserError('这是还没构建的源码工程。请先让 Cindy 构建它，再回来选择同一个文件夹。', 'NEEDS_BUILD');
  }
  if (built) return path.join(dir, built);
  throw new UserError('这个文件夹里没有 index.html。请选择能直接在浏览器打开的网页游戏文件夹。', 'NO_INDEX');
}

module.exports = {
  UserError, sha, isText, listFiles, readTree, signature, fingerprint, inside,
  writeTree, removeOwned, writeJson, readJson, findGameRoot,
};

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { buildAsset, parseHtml } = require('./project-dependencies.cjs');
const { generateProjectAgentsMd } = require('./guide.cjs');

const repository = path.resolve(__dirname, '..');
const publicTemplates = {
  sandbox: 'templates/sandbox',
  blank: 'templates/blank',
};
const legacyTemplates = {
  starter: 'skills/webxr-author/assets/starter',
  ocean: 'examples/ocean',
  solar: 'examples/solar',
};
const templates = { ...publicTemplates, ...legacyTemplates };
const excluded = new Set(['node_modules', 'dist', 'build', 'package.json', 'package-lock.json']);
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const id = () => crypto.randomUUID();
const metadata = dir => path.join(dir, '.webxr');

class ToolError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

function fail(code, message, details) {
  throw new ToolError(code, message, details);
}

function writeAtomic(file, data) {
  const temporary = file + '.' + id() + '.tmp';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(temporary, data, { flag: 'wx' });
  try {
    fs.renameSync(temporary, file);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

function readJSON(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function saveJSON(file, data) {
  writeAtomic(file, JSON.stringify(data, null, 2) + '\n');
}

function projectDir(input) {
  if (typeof input !== 'string' || !path.isAbsolute(input)) {
    fail('INVALID_DIRECTORY', '需要工程的绝对目录。');
  }
  return fs.realpathSync(input);
}

function collect(dir) {
  const files = new Map();
  function visit(folder, relative) {
    for (const item of fs.readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (item.name.startsWith('.') || excluded.has(item.name)) continue;
      const name = relative ? relative + '/' + item.name : item.name;
      pathParts(name);
      const file = path.join(folder, item.name);
      if (item.isSymbolicLink()) fail('LINK_UNSUPPORTED', '工程包含链接，请将需要的文件放在工程内。', { file: name });
      if (item.isDirectory()) visit(file, name);
      else if (item.isFile()) files.set(name, fs.readFileSync(file));
    }
  }
  visit(dir, '');
  return files;
}

function inventory(files) {
  return Object.fromEntries([...files].map(([file, data]) => [file, hash(data)]));
}

function same(left, right) {
  return JSON.stringify(Object.entries(left).sort()) === JSON.stringify(Object.entries(right).sort());
}

function copyFiles(files, destination) {
  fs.mkdirSync(destination, { recursive: true });
  for (const [file, data] of files) {
    const target = path.join(destination, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  }
}

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const isUuid = value => typeof value === 'string' && uuid.test(value);
const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function pathParts(file) {
  if (typeof file !== 'string' || file.split('/').some(part => !part || part === '.' || part === '..' ||
      /[\\:\x00-\x1f]/.test(part) || (process.platform === 'win32' && /[. ]$|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)))) {
    fail('INVALID_PROJECT_PATH', '工程记录包含不安全的文件路径。', { file });
  }
  return file.split('/');
}

function safeEntry(dir, file) {
  let target = dir;
  const parts = pathParts(file);
  for (const [index, part] of parts.entries()) {
    target = path.join(target, part);
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    if (!stat) return undefined;
    if (stat.isSymbolicLink()) fail('LINK_UNSUPPORTED', '工程路径包含链接。', { file });
    if (index === parts.length - 1) return stat;
    if (!stat.isDirectory()) return undefined;
  }
}

function regularFile(dir, relative) {
  const stat = safeEntry(dir, relative);
  if (stat && !stat.isFile()) fail('INVALID_PROJECT_PATH', '工程记录需要普通文件。', { file: relative });
  return stat;
}

function readRecord(dir, relative) {
  return regularFile(dir, relative) ? readJSON(path.join(dir, relative)) : undefined;
}

function validateInventory(files) {
  if (!plainObject(files)) fail('INVALID_PROJECT_STATE', '工程记录的文件清单无效。');
  for (const [file, digest] of Object.entries(files)) {
    if (pathParts(file).some(part => part.startsWith('.') || excluded.has(part)) ||
        typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) {
      fail('INVALID_PROJECT_STATE', '工程记录的文件清单无效。', { file });
    }
  }
}

function stateFile(dir) {
  return path.join(metadata(dir), 'state.json');
}

function readState(dir) {
  const folder = safeEntry(dir, '.webxr');
  if (folder && !folder.isDirectory()) fail('INVALID_PROJECT_STATE', '工程记录目录无效。');
  const value = readRecord(dir, '.webxr/state.json');
  if (value === undefined) return {};
  if (!plainObject(value)) fail('INVALID_PROJECT_STATE', '工程记录格式无效。');
  const { template, createdAt, creationId, creation, checkpoint, undo, attempt } = value;
  if (checkpoint !== undefined) {
    if (!plainObject(checkpoint) || !isUuid(checkpoint.id) || !['open', 'sealed', 'undone'].includes(checkpoint.status)) {
      fail('INVALID_PROJECT_STATE', '工程撤销点格式无效。');
    }
    validateInventory(checkpoint.before);
    if (checkpoint.status !== 'open' || checkpoint.after !== undefined) validateInventory(checkpoint.after);
  }
  if (undo !== undefined && (!plainObject(undo) || checkpoint?.status !== 'sealed' || undo.checkpointId !== checkpoint.id)) {
    fail('INVALID_PROJECT_STATE', '撤销恢复记录无效。');
  }
  if (attempt !== undefined && (!plainObject(attempt) || !isUuid(attempt.buildId) ||
      !['building', 'succeeded', 'failed'].includes(attempt.status))) fail('INVALID_PROJECT_STATE', '构建记录格式无效。');
  if (creation !== undefined) {
    if (!plainObject(creation) || !Object.hasOwn(templates, creation.template)) fail('INVALID_PROJECT_STATE', '工程创建记录无效。');
    validateInventory(creation.hashes);
  }
  const fields = { template, createdAt, creationId, creation, checkpoint, undo, attempt };
  return Object.fromEntries(Object.entries(fields).filter(([, field]) => field !== undefined));
}

async function locked(dir, operation, action) {
  const root = metadata(dir);
  const entry = safeEntry(dir, '.webxr');
  if (entry && !entry.isDirectory()) fail('INVALID_PROJECT_STATE', '工程记录目录无效。');
  fs.mkdirSync(root, { recursive: true });
  const lock = path.join(root, 'operation.lock');
  if (regularFile(dir, '.webxr/operation.lock')) {
    const previous = readJSON(lock);
    if (!Number.isSafeInteger(previous?.pid) || previous.pid <= 0) fail('INVALID_PROJECT_STATE', '工程锁记录无效。');
    try {
      process.kill(previous.pid, 0);
      fail('PROJECT_BUSY', '工程正在处理另一项操作。', previous);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
      fs.unlinkSync(lock);
    }
  }
  let descriptor;
  try {
    descriptor = fs.openSync(lock, 'wx');
  } catch (error) {
    if (error.code === 'EEXIST') fail('PROJECT_BUSY', '工程正在处理另一项操作。');
    throw error;
  }
  fs.writeFileSync(descriptor, JSON.stringify({ pid: process.pid, operation, startedAt: new Date().toISOString() }));
  try {
    return await action(readState(dir));
  } finally {
    fs.closeSync(descriptor);
    fs.unlinkSync(lock);
  }
}

function checkRecovery(state) {
  if (state.creation) fail('CREATION_INCOMPLETE', '上次工程创建尚未完成，请再次调用 project/create。', { template: state.creation.template });
  if (state.undo) fail('RECOVERY_REQUIRED', '上次撤销尚未完成，请再次调用 project/undo。', { checkpointId: state.checkpoint.id });
}

function requireCheckpoint(state, checkpointId) {
  if (!state.checkpoint || state.checkpoint.id !== checkpointId) {
    fail('CHECKPOINT_MISMATCH', '撤销点已经变化，请先查询当前工程状态。');
  }
  return state.checkpoint;
}

function listTemplates() {
  return Object.entries(publicTemplates).map(([template, relative]) => {
    const source = path.join(repository, relative);
    return { template, source, revision: buildRevision(inventory(collect(source))) };
  });
}

function applyTitle(files, title) {
  const clean = typeof title === 'string' ? title.trim() : '';
  if (!clean) return files;
  const escapedHtml = clean.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const next = new Map(files);
  if (next.has('index.html')) {
    const html = next.get('index.html').toString('utf8')
      .replace(/<title>[^<]*<\/title>/i, `<title>${escapedHtml}</title>`)
      .replace(/<h1([^>]*)>[^<]*<\/h1>/i, `<h1$1>${escapedHtml}</h1>`);
    next.set('index.html', Buffer.from(html, 'utf8'));
  }
  if (next.has('scene.js')) {
    const js = next.get('scene.js').toString('utf8')
      .replace(/title:\s*'[^']*'/, `title: ${JSON.stringify(clean)}`);
    next.set('scene.js', Buffer.from(js, 'utf8'));
  }
  return next;
}

async function initProject({ dir, template = 'sandbox', title, force = false }) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) fail('INVALID_DIRECTORY', '需要工程的绝对目录。');
  if (!Object.hasOwn(publicTemplates, template)) fail('UNKNOWN_TEMPLATE', '请选择 sandbox 或 blank 模板。');
  const sourceDir = path.join(repository, publicTemplates[template]);
  if (!fs.existsSync(sourceDir)) fail('TEMPLATE_UNAVAILABLE', '当前环境缺少所选模板文件。', { template });
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const actual = projectDir(dir);
  const existingEntries = fs.readdirSync(actual).filter(name => name !== '.webxr');
  if (existingEntries.length && !force) {
    fail('DIRECTORY_NOT_EMPTY', '目录中已有内容；如需仅补齐缺失文件请传入 force: true，或指定一个新的相对子目录。', { dir: actual });
  }
  const files = applyTitle(collect(sourceDir), title);
  const written = [];
  const skipped = [];
  return locked(actual, 'init', state => {
    // Check even dangling links before writing any template files.
    const agentsEntry = safeEntry(actual, 'AGENTS.md');
    for (const [file, data] of files) {
      const target = path.join(actual, file);
      safeEntry(actual, file);
      if (force && fs.existsSync(target)) {
        skipped.push(file);
        continue;
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data);
      written.push(file);
    }
    const agentsFile = path.join(actual, 'AGENTS.md');
    if (!force || !agentsEntry) {
      fs.writeFileSync(agentsFile, generateProjectAgentsMd({ title: title || undefined, template }), { flag: 'wx' });
      written.push('AGENTS.md');
    } else {
      skipped.push('AGENTS.md');
    }
    if (!state.template) state.template = template;
    if (!state.createdAt) state.createdAt = new Date().toISOString();
    saveJSON(stateFile(actual), state);
    return { dir: actual, template, title: title || null, written, skipped, files: written.length };
  });
}

async function createProject({ dir, template = 'sandbox', creationId }) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) fail('INVALID_DIRECTORY', '需要新工程的绝对目录。');
  if (!Object.hasOwn(templates, template) || !fs.existsSync(path.join(repository, templates[template]))) {
    fail('UNKNOWN_TEMPLATE', '请选择 sandbox 或 blank 模板。');
  }
  const parent = fs.realpathSync(path.dirname(dir));
  const destination = path.join(parent, path.basename(dir));
  const files = collect(path.join(repository, templates[template]));
  if (creationId) {
    try {
      fs.mkdirSync(destination);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const entry = fs.lstatSync(destination);
      const record = entry.isDirectory() ? fs.lstatSync(metadata(destination), { throwIfNoEntry: false }) : undefined;
      const stateEntry = record?.isDirectory() ? fs.lstatSync(stateFile(destination), { throwIfNoEntry: false }) : undefined;
      if (!stateEntry?.isFile() || readState(destination).creationId !== creationId) {
        fail('WORK_FOLDER_EXISTS', '保存位置已有同名文件或文件夹，请改名或选择其他位置。', { dir: destination });
      }
    }
  } else if (!fs.existsSync(destination)) {
    fs.mkdirSync(destination);
  }
  const actual = projectDir(destination);
  const existing = readState(actual);
  if (creationId && existing.creationId === creationId && existing.template === template && existing.createdAt) {
    return { dir: actual, template, files: files.size };
  }
  if (fs.readdirSync(actual).length && !existing.creation) {
    fail('DIRECTORY_NOT_EMPTY', '目录中已有内容，请打开原工程或选择空目录。');
  }
  return locked(actual, 'create', state => {
    if (!state.creation && (fs.readdirSync(actual).some(name => name !== '.webxr') || Object.keys(state).length)) {
      fail('DIRECTORY_NOT_EMPTY', '目录中已有内容，请打开原工程或选择空目录。');
    }
    const hashes = inventory(files);
    if (state.creation && (state.creation.template !== template || !same(state.creation.hashes, hashes))) {
      fail('TEMPLATE_CHANGED', '需要使用上次创建时的相同模板版本恢复。');
    }
    for (const [file, actualHash] of Object.entries(inventory(collect(actual)))) {
      if (!Object.hasOwn(hashes, file) || hashes[file] !== actualHash) {
        fail('CREATE_CONFLICT', '创建中断后文件又有修改，已保留文件。', { file });
      }
    }
    state.creation = { template, hashes };
    if (creationId) state.creationId = creationId;
    saveJSON(stateFile(actual), state);
    for (const [file, data] of files) {
      const target = path.join(actual, file);
      if (fs.existsSync(target)) {
        if (hash(fs.readFileSync(target)) !== hashes[file]) fail('CREATE_CONFLICT', '创建期间文件又有修改。', { file });
        continue;
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data, { flag: 'wx' });
    }
    saveJSON(stateFile(actual), { template, createdAt: new Date().toISOString(), ...(creationId ? { creationId } : {}) });
    return { dir: actual, template, files: files.size };
  });
}

async function checkpoint({ dir: input }) {
  const dir = projectDir(input);
  return locked(dir, 'checkpoint', state => {
    checkRecovery(state);
    if (state.checkpoint?.status === 'open') fail('CHANGE_OPEN', '当前修改尚未封存，请先调用 project/seal。');
    const checkpointId = id();
    const files = collect(dir);
    const backup = '.webxr/checkpoints/' + checkpointId;
    safeEntry(dir, backup);
    fs.mkdirSync(path.join(dir, backup), { recursive: true });
    copyFiles(files, path.join(dir, backup, 'before'));
    const before = inventory(files);
    if (!same(before, inventory(collect(dir)))) fail('SOURCE_CHANGED', '保存撤销点期间源码发生变化，请重新发起。');
    state.checkpoint = { id: checkpointId, status: 'open', before };
    saveJSON(stateFile(dir), state);
    return { dir, checkpointId, files: files.size };
  });
}

async function seal({ dir: input, checkpointId }) {
  const dir = projectDir(input);
  return locked(dir, 'seal', state => {
    checkRecovery(state);
    const point = requireCheckpoint(state, checkpointId);
    if (point.status === 'sealed') return { dir, checkpointId, status: point.status };
    if (point.status !== 'open') fail('CHECKPOINT_CLOSED', '该轮修改已经结束。');
    point.after = inventory(collect(dir));
    point.status = 'sealed';
    saveJSON(stateFile(dir), state);
    return { dir, checkpointId, status: point.status };
  });
}

async function undo({ dir: input, checkpointId }) {
  const dir = projectDir(input);
  return locked(dir, 'undo', state => {
    const point = requireCheckpoint(state, checkpointId);
    if (point.status === 'undone') return { dir, checkpointId, status: point.status };
    if (point.status !== 'sealed') fail('CHANGE_OPEN', '请先封存本轮修改再撤销。');
    const current = inventory(collect(dir));
    const expected = point.after;
    if (!state.undo && !same(current, expected)) {
      fail('UNDO_CONFLICT', '封存后文件又有修改，已保留这些文件。请核对后再处理撤销。');
    }
    const files = new Set([...Object.keys(point.before), ...Object.keys(expected), ...Object.keys(current)]);
    const contentAt = (items, file) => Object.hasOwn(items, file) ? items[file] : undefined;
    // A resumed undo accepts only the sealed or already-restored content of each file.
    for (const file of files) {
      if (contentAt(current, file) !== contentAt(expected, file) && contentAt(current, file) !== contentAt(point.before, file)) {
        fail('UNDO_CONFLICT', '撤销期间文件又有修改，请核对该文件。', { file });
      }
    }
    const backups = new Map();
    const remove = [];
    const beforeFolders = new Set();
    for (const file of Object.keys(point.before)) {
      for (let folder = path.posix.dirname(file); folder !== '.'; folder = path.posix.dirname(folder)) beforeFolders.add(folder);
    }
    for (const file of files) {
      if (!Object.hasOwn(point.before, file)) {
        if (Object.hasOwn(current, file)) remove.push(file);
        continue;
      }
      if (contentAt(current, file) === point.before[file]) continue;
      const backup = '.webxr/checkpoints/' + checkpointId + '/before/' + file;
      if (!regularFile(dir, backup)) fail('CHECKPOINT_DAMAGED', '撤销点文件缺失。', { file });
      const original = fs.readFileSync(path.join(dir, backup));
      if (hash(original) !== point.before[file]) fail('CHECKPOINT_DAMAGED', '撤销点文件校验失败。', { file });
      backups.set(file, original);
    }
    // Include already removed files on retry, which may have left empty folders.
    const folders = new Set();
    for (const file of Object.keys(expected)) {
      if (Object.hasOwn(point.before, file)) continue;
      for (let folder = path.posix.dirname(file); folder !== '.'; folder = path.posix.dirname(folder)) {
        if (!beforeFolders.has(folder)) folders.add(folder);
      }
    }
    const removedFiles = new Set(remove);
    function planBlockingDirectory(folder) {
      if (!safeEntry(dir, folder)?.isDirectory()) return;
      for (const item of fs.readdirSync(path.join(dir, folder), { withFileTypes: true })) {
        const file = folder + '/' + item.name;
        if (item.isDirectory()) planBlockingDirectory(file);
        else if (!item.isFile() || !removedFiles.has(file)) {
          fail('UNDO_CONFLICT', '待恢复位置包含撤销范围以外的内容，已保留文件。', { file });
        }
      }
      folders.add(folder);
    }
    for (const file of backups.keys()) planBlockingDirectory(file);
    const beforeFolderNames = new Set([...beforeFolders].map(folder => folder.toLowerCase()));
    function hasDirectorySpelling(folder) {
      if (!safeEntry(dir, folder)?.isDirectory()) return false;
      let parent = dir;
      for (const part of folder.split('/')) {
        if (!fs.readdirSync(parent).includes(part)) return false;
        parent = path.join(parent, part);
      }
      return true;
    }
    for (const folder of folders) {
      if (beforeFolderNames.has(folder.toLowerCase()) && hasDirectorySpelling(folder)) planBlockingDirectory(folder);
    }

    state.undo = { checkpointId };
    saveJSON(stateFile(dir), state);
    // Remove added names before restores so a case-only rename never removes a
    // file already written at the original spelling on case-insensitive disks.
    for (const file of remove) {
      const target = path.join(dir, file);
      if (!regularFile(dir, file) || hash(fs.readFileSync(target)) !== expected[file]) {
        fail('UNDO_CONFLICT', '撤销期间文件又有修改，请核对该文件。', { file });
      }
      fs.unlinkSync(target);
    }
    for (const folder of [...folders].sort((a, b) => b.length - a.length)) {
      if (!hasDirectorySpelling(folder)) continue;
      try { fs.rmdirSync(path.join(dir, folder)); }
      catch (error) { if (!['ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error; }
    }
    for (const [file, data] of backups) {
      const target = path.join(dir, file);
      const entry = safeEntry(dir, file);
      if (entry && (!entry.isFile() || hash(fs.readFileSync(target)) !== contentAt(expected, file))) {
        fail('UNDO_CONFLICT', '撤销期间文件又有修改，请核对该文件。', { file });
      }
      writeAtomic(target, data);
    }
    if (!same(inventory(collect(dir)), point.before)) fail('SOURCE_CHANGED', '恢复过程中源码发生变化，请核对后再次调用撤销。');
    delete state.undo;
    point.status = 'undone';
    saveJSON(stateFile(dir), state);
    return { dir, checkpointId, status: point.status };
  });
}

function buildProblem(error) {
  return {
    code: 'BUILD_FAILED',
    message: error.text,
    file: error.location?.file,
    line: error.location?.line,
    column: error.location ? error.location.column + 1 : undefined,
    lineText: error.location?.lineText,
  };
}

const projectOrigin = 'http://project';

const moduleUrl = /^(?:\/|\.{1,2}\/|[a-z][a-z0-9+.-]*:)/i;
const moduleKey = (value, base) => moduleUrl.test(value) ? new URL(value, base).href : value;

function resolveMappedModule(importMaps, specifier, importer) {
  const key = moduleKey(specifier, importer);
  const entries = table => Object.entries(plainObject(table) ? table : {})
    .map(([name, value]) => [moduleKey(name, projectOrigin), value]);
  const tables = importMaps.flatMap(map => Object.entries(plainObject(map.scopes) ? map.scopes : {}))
    .map(([scope, table]) => [new URL(scope, projectOrigin).href, table])
    .filter(([scope]) => importer === scope || (scope.endsWith('/') && importer.startsWith(scope)))
    .sort(([a], [b]) => b.length - a.length).map(([, table]) => table)
    .concat(importMaps.map(map => map.imports));
  for (const table of tables) {
    const match = entries(table).filter(([name]) => key === name || (name.endsWith('/') && key.startsWith(name)))
      .sort(([a], [b]) => b.length - a.length)[0];
    if (!match) continue;
    const [name, target] = match;
    if (typeof target !== 'string' || !moduleUrl.test(target)) {
      fail('INVALID_IMPORT_MAP', '页面模块映射目标无效。', { specifier });
    }
    const url = new URL(target, projectOrigin);
    if (name === key) return url;
    if (!url.href.endsWith('/')) fail('INVALID_IMPORT_MAP', '模块目录映射必须以 / 结尾。', { specifier });
    const resolved = new URL(key.slice(name.length), url);
    if (!resolved.href.startsWith(url.href)) fail('INVALID_IMPORT_MAP', '模块路径超出映射目录。', { specifier });
    return resolved;
  }
}

async function validateSnapshot(root, files) {
  if (!files.has('index.html')) fail('ENTRY_MISSING', '工程中缺少 index.html。');
  const document = await parseHtml(files.get('index.html').toString('utf8'), { sourceCodeLocationInfo: true });
  const scripts = [];
  const publicFiles = new Set(['index.html']);
  const styleBlocks = [];
  const styleAttributes = [];
  function visit(node) {
    if (node.tagName === 'script') scripts.push(node);
    for (const child of node.childNodes || []) visit(child);
  }
  visit(document);
  const diagnostics = [];
  function checkReference(value, location, base = projectOrigin) {
    if (!value || value.startsWith('#') || /^(https?:|data:)/i.test(value)) return;
    const url = new URL(value, base);
    const file = decodeURIComponent(url.pathname).slice(1);
    if (!files.has(file)) fail('RESOURCE_MISSING', '页面引用的文件缺失。', { file, line: location?.startLine });
    if (value.startsWith('/')) fail('ABSOLUTE_URL', '本机预览请使用相对资源路径。', { file });
    publicFiles.add(file);
  }
  function checkHTML(node) {
    const attrs = Object.fromEntries((node.attrs || []).map(attr => [attr.name, attr.value]));
    checkReference(attrs.src, node.sourceCodeLocation);
    if (node.tagName === 'link') checkReference(attrs.href, node.sourceCodeLocation);
    if (node.tagName === 'style' && (!attrs.type || attrs.type.toLowerCase() === 'text/css')) {
      styleBlocks.push({
        contents: node.childNodes.map(child => child.value || '').join(''),
        location: node.sourceCodeLocation,
      });
    }
    if (attrs.style) styleAttributes.push({ contents: ':root { ' + attrs.style + ' }', location: node.sourceCodeLocation });
    for (const child of node.childNodes || []) checkHTML(child);
  }
  checkHTML(document);
  const inline = [];
  const importMaps = [];
  const dependencies = new Map();
  const recordInputs = result => {
    for (const [file, entry] of Object.entries(result.metafile.inputs)) {
      const imports = dependencies.get(file) || new Set();
      for (const item of entry.imports) if (!item.external && files.has(item.path)) imports.add(item.path);
      dependencies.set(file, imports);
    }
  };
  // Check all local JS modules, including dynamically imported lesson files.
  const entries = [...files.keys()].filter(file => /\.(m?js|css)$/.test(file));
  for (const script of scripts) {
    const attributes = Object.fromEntries(script.attrs.map(attr => [attr.name, attr.value]));
    if (attributes.type === 'importmap') {
      try {
        const map = JSON.parse(script.childNodes.map(node => node.value || '').join(''));
        if (!plainObject(map)) throw new TypeError('expected an object');
        importMaps.push(map);
      } catch (error) {
        fail('INVALID_IMPORT_MAP', '页面模块映射不是有效的 JSON 对象。', { line: script.sourceCodeLocation.startLine, reason: error.message });
      }
    } else if (attributes.src) {
      const url = new URL(attributes.src, 'http://project/');
      if (url.origin !== 'http://project') fail('EXTERNAL_SCRIPT', '本地模板需要将脚本随工程保存。', { file: 'index.html', source: attributes.src });
      const file = decodeURIComponent(url.pathname).slice(1);
      if (!files.has(file)) fail('RESOURCE_MISSING', '页面引用的脚本缺失。', { file });
    } else if (!attributes.type || attributes.type === 'module' || attributes.type === 'text/javascript') {
      inline.push({ code: script.childNodes.map(node => node.value || '').join(''), line: script.sourceCodeLocation.startTag.endLine });
    }
  }
  const options = {
    absWorkingDir: root, bundle: true, write: false, metafile: true, platform: 'browser', format: 'esm',
    logLevel: 'silent', outdir: path.join(root, '__validation_output'),
    loader: { '.png': 'file', '.jpg': 'file', '.svg': 'file', '.glb': 'file' },
    plugins: [{
      name: 'project-files',
      setup(build) {
        build.onResolve({ filter: /.*/ }, args => {
          if (!importMaps.length || !['import-statement', 'dynamic-import'].includes(args.kind)) return;
          try {
            const relative = args.importer === '<stdin>' ? 'index.html' : path.relative(root, args.importer).split(path.sep).join('/');
            const importer = projectOrigin + '/' + relative.split('/').map(encodeURIComponent).join('/');
            const mapped = resolveMappedModule(importMaps, args.path, importer);
            if (!mapped) return;
            if (mapped.origin !== projectOrigin) {
              if (['http:', 'https:'].includes(mapped.protocol)) return { path: mapped.href, external: true };
              return { errors: [{ text: '模块映射需要指向工程内的文件或网页模块。' }] };
            }
            const file = decodeURIComponent(mapped.pathname).slice(1);
            if (!files.has(file)) return { errors: [{ text: '模块映射引用的文件缺失：' + file }] };
            return { path: path.join(root, file) };
          } catch (error) {
            return { errors: [{ text: error.message }] };
          }
        });
        build.onLoad({ filter: /.*/ }, args => {
          if (!fs.realpathSync(args.path).startsWith(root + path.sep)) {
            return { errors: [{ text: '模块需要保存在当前工程内。' }] };
          }
        });
      },
    }],
  };
  try {
    if (entries.length) {
      const result = await buildAsset({ ...options, entryPoints: entries });
      recordInputs(result);
      diagnostics.push(...result.warnings.map(warning => ({ ...buildProblem(warning), code: 'BUILD_WARNING' })));
    }
    for (const script of inline) {
      try {
        const result = await buildAsset({ ...options, stdin: { contents: script.code, sourcefile: 'index.html', resolveDir: root } });
        recordInputs(result);
        for (const file of dependencies.get('index.html') || []) publicFiles.add(file);
        diagnostics.push(...result.warnings.map(warning => ({ ...buildProblem(warning), code: 'BUILD_WARNING' })));
      } catch (error) {
        for (const message of error.errors || []) {
          if (message.location?.file === 'index.html') message.location.line += script.line - 1;
        }
        throw error;
      }
    }
    const cssReferences = [];
    const traceCssUrls = {
      name: 'inline-style-assets',
      setup(build) {
        build.onResolve({ filter: /.*/ }, args => {
          if (args.kind !== 'url-token') return;
          if (args.path && !args.path.startsWith('//')) {
            const directory = path.relative(root, args.resolveDir).split(path.sep).map(encodeURIComponent).join('/');
            const base = projectOrigin + (directory ? '/' + directory + '/' : '/');
            cssReferences.push({ value: args.path, base });
          }
          // Trace all formats without asking esbuild to load the asset.
          // The preview and share still serve the original CSS unchanged.
          return { path: args.path, external: true };
        });
      },
    };
    for (const { contents, location } of [...styleBlocks, ...styleAttributes]) {
      if (!contents.trim()) continue;
      const result = await buildAsset({
        ...options, plugins: [...options.plugins, traceCssUrls],
        stdin: { contents, loader: 'css', sourcefile: 'index.html', resolveDir: root },
      });
      for (const { value, base } of cssReferences.splice(0)) checkReference(value, location, base);
      for (const file of Object.keys(result.metafile.inputs)) if (files.has(file)) publicFiles.add(file);
    }
  } catch (error) {
    if (error instanceof ToolError) throw error;
    if (!error.errors?.length) {
      fail(error.code || 'BUILD_RUNTIME_FAILED', '构建工具运行失败。', { reason: error.message });
    }
    fail('BUILD_FAILED', '构建检查失败，请根据文件位置修正后重新构建。', { diagnostics: error.errors.map(buildProblem) });
  }
  return { diagnostics, dependencies, publicFiles };
}

function buildRevision(hashes) {
  return hash(JSON.stringify(Object.keys(hashes).sort().map(name => [name, hashes[name]])));
}

const defaultMaxBuilds = 3;

function readBuildOrder(dir, buildId) {
  try {
    const manifest = readRecord(dir, '.webxr/builds/' + buildId + '/manifest.json');
    if (plainObject(manifest) && Number.isSafeInteger(manifest.order) && manifest.order >= 0) {
      return manifest.order;
    }
  } catch {}
  const stat = safeEntry(dir, '.webxr/builds/' + buildId);
  return stat ? stat.mtimeMs : 0;
}

function nextBuildOrder(dir) {
  const buildsEntry = safeEntry(dir, '.webxr/builds');
  let maxOrder = 0;
  if (buildsEntry) {
    if (!buildsEntry.isDirectory()) fail('INVALID_PROJECT_STATE', '构建记录目录无效。');
    for (const item of fs.readdirSync(path.join(metadata(dir), 'builds'), { withFileTypes: true })) {
      if (!isUuid(item.name) || item.isSymbolicLink() || !item.isDirectory()) continue;
      const order = readBuildOrder(dir, item.name);
      if (order > maxOrder) maxOrder = order;
    }
  }
  return Math.max(Date.now(), maxOrder + 1);
}

function canReuseBuild(dir, state, hashes) {
  const attempt = state.attempt;
  if (attempt?.status !== 'succeeded' || !isUuid(attempt.buildId)) return false;
  const { buildId } = attempt;
  let manifest;
  try {
    manifest = readRecord(dir, '.webxr/builds/' + buildId + '/manifest.json');
  } catch (error) {
    if (error?.code === 'LINK_UNSUPPORTED') throw error;
    return false;
  }
  if (!plainObject(manifest) || manifest.buildId !== buildId) return false;
  try {
    validateInventory(manifest.hashes);
  } catch {
    return false;
  }
  if (!same(manifest.hashes, hashes)) return false;
  if (!safeEntry(dir, '.webxr/builds/' + buildId + '/site')?.isDirectory()) return false;
  try {
    return same(inventory(collect(path.join(metadata(dir), 'builds', buildId, 'site'))), manifest.hashes);
  } catch (error) {
    if (error?.code === 'LINK_UNSUPPORTED') throw error;
    return false;
  }
}

function pruneBuilds(dir, state, { maxBuilds = defaultMaxBuilds, keepBuildIds } = {}) {
  const limit = Number.isInteger(maxBuilds) && maxBuilds >= 1 ? maxBuilds : defaultMaxBuilds;
  const buildsEntry = safeEntry(dir, '.webxr/builds');
  if (!buildsEntry) return [];
  if (!buildsEntry.isDirectory()) fail('INVALID_PROJECT_STATE', '构建记录目录无效。');
  const protectedIds = new Set(keepBuildIds || []);
  if (isUuid(state.attempt?.buildId)) protectedIds.add(state.attempt.buildId);
  const buildsRoot = path.join(metadata(dir), 'builds');
  const entries = [];
  for (const item of fs.readdirSync(buildsRoot, { withFileTypes: true })) {
    if (!isUuid(item.name) || item.isSymbolicLink() || !item.isDirectory()) continue;
    entries.push({ buildId: item.name, order: readBuildOrder(dir, item.name) });
  }
  entries.sort((a, b) => b.order - a.order || b.buildId.localeCompare(a.buildId));
  const retained = new Set();
  for (const entry of entries) {
    if (protectedIds.has(entry.buildId)) retained.add(entry.buildId);
  }
  for (const entry of entries) {
    if (retained.size >= limit) break;
    retained.add(entry.buildId);
  }
  const removed = [];
  for (const entry of entries) {
    if (retained.has(entry.buildId)) continue;
    try {
      if (!safeEntry(dir, '.webxr/builds/' + entry.buildId)?.isDirectory()) continue;
      fs.rmSync(path.join(buildsRoot, entry.buildId), { recursive: true, force: true });
      removed.push(entry.buildId);
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        process.stderr.write('BUILD_PRUNE_FAILED build=' + entry.buildId + ' ' + error.message + '\n');
      }
    }
  }
  return removed;
}

async function pruneProjectBuilds(input, options = {}) {
  const dir = projectDir(input);
  return locked(dir, 'prune', state => {
    const keep = typeof options.keepBuildIds === 'function' ? options.keepBuildIds(dir) : options.keepBuildIds;
    return pruneBuilds(dir, state, { maxBuilds: options.maxBuilds, keepBuildIds: keep });
  });
}

async function build({ dir: input }, options = {}) {
  const dir = projectDir(input);
  return locked(dir, 'build', async state => {
    checkRecovery(state);
    const keep = typeof options.keepBuildIds === 'function' ? options.keepBuildIds(dir) : options.keepBuildIds;
    let files;
    let hashes;
    try {
      files = collect(dir);
      hashes = inventory(files);
    } catch (error) {
      const buildId = id();
      error.details = { ...error.details, dir, buildId };
      state.attempt = { buildId, status: 'failed', startedAt: new Date().toISOString(), code: error.code || 'BUILD_FAILED', message: error.message, details: error.details, diagnostics: error.details?.diagnostics || [], completedAt: new Date().toISOString() };
      saveJSON(stateFile(dir), state);
      throw error;
    }
    if (canReuseBuild(dir, state, hashes)) {
      pruneBuilds(dir, state, { maxBuilds: options.maxBuilds, keepBuildIds: keep });
      return { dir, ...state.attempt, files: files.size };
    }
    const buildId = id();
    const buildRoot = path.join(metadata(dir), 'builds', buildId);
    const order = nextBuildOrder(dir);
    state.attempt = { buildId, status: 'building', startedAt: new Date().toISOString() };
    saveJSON(stateFile(dir), state);
    try {
      safeEntry(dir, '.webxr/builds/' + buildId);
      const snapshot = path.join(buildRoot, 'site');
      copyFiles(files, snapshot);
      const { diagnostics } = await validateSnapshot(snapshot, files);
      if (!same(hashes, inventory(collect(dir)))) fail('SOURCE_CHANGED', '构建期间源码发生变化，请重新构建当前作品。');
      saveJSON(path.join(buildRoot, 'manifest.json'), { buildId, hashes, order });
      const revision = buildRevision(hashes);
      state.attempt = { ...state.attempt, status: 'succeeded', revision, diagnostics, completedAt: new Date().toISOString() };
      saveJSON(stateFile(dir), state);
      pruneBuilds(dir, state, { maxBuilds: options.maxBuilds, keepBuildIds: keep });
      return { dir, ...state.attempt, files: files.size };
    } catch (error) {
      try {
        if (safeEntry(dir, '.webxr/builds/' + buildId)?.isDirectory()) {
          fs.rmSync(buildRoot, { recursive: true, force: true });
        }
      } catch (cleanupError) {
        if (cleanupError?.code !== 'ENOENT') {
          process.stderr.write('BUILD_CLEANUP_FAILED build=' + buildId + ' ' + cleanupError.message + '\n');
        }
      }
      error.details = { ...error.details, dir, buildId };
      state.attempt = { ...state.attempt, status: 'failed', code: error.code || 'BUILD_FAILED', message: error.message, details: error.details, diagnostics: error.details?.diagnostics || [], completedAt: new Date().toISOString() };
      saveJSON(stateFile(dir), state);
      throw error;
    }
  });
}

function readyBuild(input) {
  const dir = projectDir(input);
  const state = readState(dir);
  checkRecovery(state);
  if (state.attempt?.status !== 'succeeded') {
    fail('BUILD_REQUIRED', '当前修改需要先成功构建。', { attempt: state.attempt });
  }
  const { buildId } = state.attempt;
  const root = path.join(metadata(dir), 'builds', buildId);
  const manifest = readRecord(dir, '.webxr/builds/' + buildId + '/manifest.json');
  if (manifest?.buildId !== buildId) fail('INVALID_BUILD', '构建记录无效。');
  validateInventory(manifest.hashes);
  if (!safeEntry(dir, '.webxr/builds/' + buildId + '/site')?.isDirectory()) fail('INVALID_BUILD', '构建目录无效。');
  if (!same(inventory(collect(dir)), manifest.hashes)) fail('SOURCE_CHANGED', '源码已修改，请构建新版本后再打开预览。');
  return { dir, root, manifest, buildId };
}

async function shareFiles(build) {
  const site = path.join(build.root, 'site');
  const files = collect(site);
  if (!same(inventory(files), build.manifest.hashes)) fail('BUILD_CHANGED', '构建文件校验失败，请重新构建。');
  const { dependencies, publicFiles } = await validateSnapshot(site, files);
  // Dynamic asset references are not visible to the HTML/JS/CSS resolver.
  // Projects can put those resources in the explicit public directory.
  for (const file of files.keys()) if (file.startsWith('public/')) publicFiles.add(file);
  for (const file of publicFiles) {
    for (const dependency of dependencies.get(file) || []) publicFiles.add(dependency);
  }
  return publicFiles;
}

const diagnosticLimit = 1024 * 1024;

function diagnostics({ dir: input, buildId }) {
  const dir = projectDir(input);
  const state = readState(dir);
  buildId ||= state.attempt?.buildId;
  if (buildId && !isUuid(buildId)) fail('INVALID_BUILD', '构建版本无效。');
  const report = buildId && '.webxr/builds/' + buildId + '/runtime.jsonl';
  const stat = report && regularFile(dir, report);
  if (stat && stat.size > diagnosticLimit) fail('DIAGNOSTIC_LIMIT', '历史诊断记录超过大小上限。', { buildId, bytes: stat.size, limit: diagnosticLimit });
  return {
    dir,
    attempt: state.attempt,
    buildId,
    runtime: stat ? fs.readFileSync(path.join(dir, report), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [],
  };
}

async function checkProject(input, options = {}) {
  const built = await build(input, options);
  const ready = readyBuild(built.dir);
  const publicFiles = await shareFiles(ready);
  const warnings = [];
  let hasXrApi = false;
  for (const file of publicFiles) {
    const ext = path.extname(file).toLowerCase();
    if (!['.html', '.js', '.mjs', '.css'].includes(ext)) continue;
    const text = fs.readFileSync(path.join(ready.root, 'site', file), 'utf8');
    if (text.includes('navigator.xr') || text.includes('.xr.enabled')) hasXrApi = true;
    if (/http:\/\/(?!127\.0\.0\.1|localhost|www\.w3\.org)/i.test(text)) {
      warnings.push({ code: 'MIXED_CONTENT_HTTP', file, message: '检测到非 HTTPS 外部链接，部署到 Quest/PICO 等设备的 HTTPS 站点时可能被拦截。' });
    }
    if (/https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?/i.test(text)) {
      warnings.push({ code: 'LOCALHOST_REFERENCE', file, message: '检测到本机 localhost/127.0.0.1 引用，发布到跨设备 HTTPS 时将无法访问。' });
    }
  }
  if (!hasXrApi) {
    warnings.push({ code: 'XR_ENTRY_NOT_DETECTED', file: 'index.html', message: '未检测到 navigator.xr 或 WebGLRenderer.xr 入口，请确认是否支持进入沉浸式 XR。' });
  }
  return {
    dir: built.dir,
    buildId: built.buildId,
    revision: built.revision,
    status: built.status,
    publicFileCount: publicFiles.size,
    publicFiles: [...publicFiles].sort(),
    diagnostics: built.diagnostics || [],
    warnings,
    next: warnings.length ? '建议先修复告警，再运行 verify_scene 进行自动化视觉复验。' : '构建与静态检查通过，下一步可运行 verify_scene 进行视觉与交互复验，或运行 preview_scene 预览。',
  };
}

function checkExportTarget(root, targetDir, custom) {
  const relativeTarget = path.relative(root, targetDir);
  if (!relativeTarget) fail('INVALID_EXPORT_DIR', '导出目录不能与源码根目录相同，请指定独立子目录或外部目录。');
  if (!path.isAbsolute(relativeTarget) && relativeTarget.split(path.sep)[0] !== '..') {
    safeEntry(root, relativeTarget.split(path.sep).join('/'));
  }
  if (!custom) return;
  const stat = fs.lstatSync(targetDir, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isDirectory()) fail('INVALID_EXPORT_DIR', '请选择一个空文件夹作为导出目录。', { outDir: targetDir });
  if (fs.readdirSync(targetDir).length) {
    fail('EXPORT_DIR_NOT_EMPTY', '导出目录非空，未写入文件。请选择空目录或新目录，或省略导出目录使用默认位置。', { outDir: targetDir });
  }
}

async function exportSite({ dir: input, outDir }, options = {}) {
  const root = projectDir(input);
  const customDir = outDir && path.resolve(root, outDir);
  if (customDir) checkExportTarget(root, customDir, true);
  const built = await build({ dir: root }, options);
  const ready = readyBuild(built.dir);
  const publicFiles = await shareFiles(ready);
  const targetDir = customDir || path.join(metadata(ready.dir), 'export', ready.buildId);
  // The destination may have changed while building and collecting public files.
  checkExportTarget(ready.dir, targetDir, Boolean(customDir));
  for (const file of publicFiles) safeEntry(targetDir, file);
  fs.mkdirSync(targetDir, { recursive: true });
  const exported = [];
  for (const file of [...publicFiles].sort()) {
    const src = path.join(ready.root, 'site', file);
    const dst = path.join(targetDir, file);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst, customDir ? fs.constants.COPYFILE_EXCL : 0);
    exported.push(file);
  }
  return {
    dir: ready.dir,
    buildId: ready.buildId,
    revision: built.revision,
    outDir: targetDir,
    entry: 'index.html',
    files: exported,
    fileCount: exported.length,
    next: '可将导出目录直接上传至 Cloudflare Pages / GitHub Pages 或自有 HTTPS 站点，在 Quest/PICO 浏览器打开后验收。',
  };
}

async function communityCheck({ dir: input, url }, options = {}) {
  const checked = await checkProject({ dir: input }, options);
  const issues = [];
  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:') {
        issues.push({ code: 'HTTPS_REQUIRED', message: '社区目录作品入口必须使用公开可访问的 https:// 网址。' });
      }
      if (['localhost', '127.0.0.1'].includes(parsed.hostname)) {
        issues.push({ code: 'PUBLIC_HOST_REQUIRED', message: '社区目录不能填写本机 localhost/127.0.0.1 地址。' });
      }
    } catch {
      issues.push({ code: 'INVALID_URL', message: '提供的作品网址格式无效。' });
    }
  } else {
    issues.push({ code: 'URL_PENDING', message: '尚未提供已部署的公开 HTTPS 作品入口；先执行 export 并自行部署后再生成正式投稿清单。' });
  }
  return {
    dir: checked.dir,
    buildId: checked.buildId,
    readyForExport: checked.status === 'succeeded',
    url: url || null,
    publicReachability: 'not_checked',
    verificationNote: '仅离线检查作品构建和网址格式，未验证公网可达性。投稿前请从外部网络打开部署后的 HTTPS 网址，确认作品可正常加载。',
    warnings: checked.warnings,
    issues,
    requiredMetadata: {
      catalogRepo: 'miaoquxiang/webxr-community-catalog',
      files: ['sites/<publisher>/<site>/site.json', 'sites/<publisher>/<site>/items/<item>.json'],
      bilingualFields: ['title (<=100)', 'summary (<=500)', 'translations.en.title (<=100)', 'translations.en.summary (<=500)'],
      notes: '未实测设备请留空 compatibility.testedOn；区分 HTTPS 可达性与实体设备 XR 验收范围。',
    },
  };
}

module.exports = {
  ToolError, fail, hash, buildRevision, collect, inventory, same, readState, projectDir, writeAtomic, safeEntry, regularFile,
  listTemplates, createProject, initProject, checkpoint, seal, undo, build, checkProject, exportSite, communityCheck,
  pruneProjectBuilds, readyBuild, diagnostics, shareFiles, diagnosticLimit,
};

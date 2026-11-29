const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { buildAsset, parseHtml } = require('./project-dependencies.cjs');

const repository = path.resolve(__dirname, '..');
const templates = {
  starter: 'skills/webxr-author/assets/starter',
  ocean: 'examples/ocean',
  solar: 'examples/solar',
};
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

function stateFile(dir) {
  return path.join(metadata(dir), 'state.json');
}

function readState(dir) {
  return fs.existsSync(stateFile(dir)) ? readJSON(stateFile(dir)) : {};
}

async function locked(dir, operation, action) {
  const root = metadata(dir);
  if (fs.existsSync(root) && fs.lstatSync(root).isSymbolicLink()) {
    fail('LINK_UNSUPPORTED', '工程记录目录是链接，请检查 .webxr。');
  }
  fs.mkdirSync(root, { recursive: true });
  const lock = path.join(root, 'operation.lock');
  if (fs.existsSync(lock)) {
    const previous = readJSON(lock);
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
  return Object.entries(templates).map(([template, relative]) => {
    const source = path.join(repository, relative);
    return { template, source, revision: buildRevision(inventory(collect(source))) };
  });
}

async function createProject({ dir, template = 'ocean', creationId }) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) fail('INVALID_DIRECTORY', '需要新工程的绝对目录。');
  if (!Object.hasOwn(templates, template)) fail('UNKNOWN_TEMPLATE', '请选择 starter、ocean 或 solar。');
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
    copyFiles(files, path.join(metadata(dir), 'checkpoints', checkpointId, 'before'));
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
    state.undo = { checkpointId };
    saveJSON(stateFile(dir), state);
    for (const file of files) {
      const target = path.join(dir, file);
      if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) fail('UNDO_CONFLICT', '撤销期间文件被替换成链接。', { file });
      const actual = fs.existsSync(target) ? hash(fs.readFileSync(target)) : undefined;
      if (actual !== contentAt(expected, file) && actual !== contentAt(point.before, file)) {
        fail('UNDO_CONFLICT', '撤销期间文件又有修改，请核对该文件。', { file });
      }
      if (Object.hasOwn(point.before, file)) {
        const original = fs.readFileSync(path.join(metadata(dir), 'checkpoints', checkpointId, 'before', file));
        if (hash(original) !== point.before[file]) fail('CHECKPOINT_DAMAGED', '撤销点文件校验失败。', { file });
        writeAtomic(target, original);
      } else if (fs.existsSync(target)) {
        fs.unlinkSync(target);
      }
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

async function validateSnapshot(root, files) {
  if (!files.has('index.html')) fail('ENTRY_MISSING', '工程中缺少 index.html。');
  const document = await parseHtml(files.get('index.html').toString('utf8'), { sourceCodeLocationInfo: true });
  const scripts = [];
  function visit(node) {
    if (node.tagName === 'script') scripts.push(node);
    for (const child of node.childNodes || []) visit(child);
  }
  visit(document);
  const diagnostics = [];
  function checkReference(value, location) {
    if (!value || value.startsWith('#') || /^(https?:|data:)/i.test(value)) return;
    const url = new URL(value, 'http://project/');
    const file = decodeURIComponent(url.pathname).slice(1);
    if (!files.has(file)) fail('RESOURCE_MISSING', '页面引用的文件缺失。', { file, line: location?.startLine });
    if (value.startsWith('/')) fail('ABSOLUTE_URL', '本机预览请使用相对资源路径。', { file });
  }
  function checkHTML(node) {
    const attrs = Object.fromEntries((node.attrs || []).map(attr => [attr.name, attr.value]));
    checkReference(attrs.src, node.sourceCodeLocation);
    if (node.tagName === 'link') checkReference(attrs.href, node.sourceCodeLocation);
    for (const child of node.childNodes || []) checkHTML(child);
  }
  checkHTML(document);
  const inline = [];
  // Check all local JS modules, including dynamically imported lesson files.
  const entries = [...files.keys()].filter(file => /\.(m?js|css)$/.test(file));
  for (const script of scripts) {
    const attributes = Object.fromEntries(script.attrs.map(attr => [attr.name, attr.value]));
    if (attributes.src) {
      const url = new URL(attributes.src, 'http://project/');
      if (url.origin !== 'http://project') fail('EXTERNAL_SCRIPT', '本地模板需要将脚本随工程保存。', { file: 'index.html', source: attributes.src });
      const file = decodeURIComponent(url.pathname).slice(1);
      if (!files.has(file)) fail('RESOURCE_MISSING', '页面引用的脚本缺失。', { file });
    } else if (!attributes.type || attributes.type === 'module' || attributes.type === 'text/javascript') {
      inline.push({ code: script.childNodes.map(node => node.value || '').join(''), line: script.sourceCodeLocation.startTag.endLine });
    }
  }
  const options = {
    absWorkingDir: root, bundle: true, write: false, platform: 'browser', format: 'esm',
    logLevel: 'silent', outdir: path.join(root, '__validation_output'),
    loader: { '.png': 'file', '.jpg': 'file', '.svg': 'file', '.glb': 'file' },
    plugins: [{
      name: 'project-files',
      setup(build) {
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
      diagnostics.push(...result.warnings.map(warning => ({ ...buildProblem(warning), code: 'BUILD_WARNING' })));
    }
    for (const script of inline) {
      try {
        const result = await buildAsset({ ...options, stdin: { contents: script.code, sourcefile: 'index.html', resolveDir: root } });
        diagnostics.push(...result.warnings.map(warning => ({ ...buildProblem(warning), code: 'BUILD_WARNING' })));
      } catch (error) {
        for (const message of error.errors || []) {
          if (message.location?.file === 'index.html') message.location.line += script.line - 1;
        }
        throw error;
      }
    }
  } catch (error) {
    if (!error.errors?.length) {
      fail(error.code || 'BUILD_RUNTIME_FAILED', '构建工具运行失败。', { reason: error.message });
    }
    fail('BUILD_FAILED', '构建检查失败，请根据文件位置修正后重新构建。', { diagnostics: error.errors.map(buildProblem) });
  }
  return diagnostics;
}

function buildRevision(hashes) {
  return hash(JSON.stringify(Object.keys(hashes).sort().map(name => [name, hashes[name]])));
}

async function build({ dir: input }) {
  const dir = projectDir(input);
  return locked(dir, 'build', async state => {
    checkRecovery(state);
    const buildId = id();
    const buildRoot = path.join(metadata(dir), 'builds', buildId);
    state.attempt = { buildId, status: 'building', startedAt: new Date().toISOString() };
    saveJSON(stateFile(dir), state);
    try {
      const files = collect(dir);
      const hashes = inventory(files);
      const snapshot = path.join(buildRoot, 'site');
      copyFiles(files, snapshot);
      const diagnostics = await validateSnapshot(snapshot, files);
      if (!same(hashes, inventory(collect(dir)))) fail('SOURCE_CHANGED', '构建期间源码发生变化，请重新构建当前作品。');
      saveJSON(path.join(buildRoot, 'manifest.json'), { buildId, hashes });
      const revision = buildRevision(hashes);
      state.attempt = { ...state.attempt, status: 'succeeded', revision, diagnostics, completedAt: new Date().toISOString() };
      saveJSON(stateFile(dir), state);
      return { dir, ...state.attempt, files: files.size };
    } catch (error) {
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
  const manifest = readJSON(path.join(root, 'manifest.json'));
  if (!same(inventory(collect(dir)), manifest.hashes)) fail('SOURCE_CHANGED', '源码已修改，请构建新版本后再打开预览。');
  return { dir, root, manifest, buildId };
}

function diagnostics({ dir: input, buildId }) {
  const dir = projectDir(input);
  const state = readState(dir);
  buildId ||= state.attempt?.buildId;
  if (buildId && !/^[a-f0-9-]{36}$/.test(buildId)) fail('INVALID_BUILD', '构建版本无效。');
  const report = buildId && path.join(metadata(dir), 'builds', buildId, 'runtime.jsonl');
  return {
    dir,
    attempt: state.attempt,
    buildId,
    runtime: report && fs.existsSync(report) ? fs.readFileSync(report, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [],
  };
}

module.exports = {
  ToolError, fail, hash, buildRevision, collect, inventory, same, readState, projectDir, writeAtomic,
  listTemplates, createProject, checkpoint, seal, undo, build, readyBuild, diagnostics,
};

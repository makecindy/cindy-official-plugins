'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { UserError, sha, isText, readTree, fingerprint, writeTree, removeOwned, writeJson, readJson, signature, inside } = require('./files.cjs');

const publishDir = (game) => path.join(game.dir, '.publish');
const platformDir = (game, id) => path.join(publishDir(game), 'platforms', id);
const workDir = (game, id) => path.join(platformDir(game, id), 'work');

const readConfig = (game) => readJson(path.join(publishDir(game), 'config.json'), { version: 1, platforms: {} });

function updateConfig(game, id, patch) {
  const config = readConfig(game);
  config.platforms ??= {};
  config.platforms[id] = { ...config.platforms[id], ...patch };
  writeJson(path.join(publishDir(game), 'config.json'), config);
  return config.platforms[id];
}

function mergeText(current, base, changed) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'game-publisher-merge-'));
  try {
    const names = ['current', 'base', 'changed'].map((name) => path.join(dir, name));
    [current, base, changed].forEach((data, i) => fs.writeFileSync(names[i], data));
    const result = spawnSync('git', ['merge-file', '-p', ...names], { windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    return !result.error && result.status === 0 ? result.stdout : null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function readChanges(game, id) {
  const root = path.join(platformDir(game, id), 'changes');
  const manifest = readJson(path.join(root, 'manifest.json'), { files: {}, deleted: {} });
  return { root, manifest };
}

function hasChanges(game, id) {
  const { manifest } = readChanges(game, id);
  return Object.keys(manifest.files).length + Object.keys(manifest.deleted).length > 0;
}

function compose(game, id, source = readTree(game.root)) {
  const files = new Map(source);
  const { root, manifest } = readChanges(game, id);
  const conflicts = [];
  const conflictDetails = [];
  const merged = [];
  for (const [rel, info] of Object.entries(manifest.files)) {
    const changed = fs.readFileSync(inside(path.join(root, 'files'), rel));
    const current = source.get(rel);
    const currentHash = current ? sha(current) : null;
    if (currentHash === info.base || currentHash === sha(changed)) {
      files.set(rel, changed);
      continue;
    }
    if (current && info.base && isText(rel)) {
      const combined = mergeText(current, fs.readFileSync(inside(path.join(root, 'base'), rel)), changed);
      if (combined) {
        files.set(rel, combined);
        merged.push(rel);
        continue;
      }
    }
    conflicts.push(rel);
    conflictDetails.push({
      path: rel,
      kind: 'modify-modify',
      workCopy: 'source',
      platformCopy: `.conflicts/platform/${rel}`,
    });
  }
  for (const [rel, base] of Object.entries(manifest.deleted)) {
    const current = source.get(rel);
    if (!current) continue;
    files.delete(rel);
    if (sha(current) !== base) {
      conflicts.push(rel);
      conflictDetails.push({
        path: rel,
        kind: 'delete-modify',
        workCopy: 'deleted',
        sourceCopy: `.conflicts/source/${rel}`,
      });
    }
  }
  return { files, conflicts, conflictDetails, merged, source };
}

function startWork(game, id, stateFiles = []) {
  const work = workDir(game, id);
  const baseDir = path.join(platformDir(game, id), 'work-base');
  if (fs.existsSync(work)) {
    const conflicts = readJson(path.join(work, '.conflicts.json'), []);
    const conflictDetails = readJson(path.join(work, '.conflicts', 'summary.json'), []);
    return { dir: work, resumed: true, conflicts, ...(conflictDetails.length ? { conflictDetails } : {}) };
  }
  const result = compose(game, id);
  writeTree(baseDir, result.source);
  writeTree(work, result.files);
  const { root, manifest } = readChanges(game, id);
  const side = path.join(work, '.conflicts');
  for (const detail of result.conflictDetails) {
    if (detail.kind === 'modify-modify' && manifest.files[detail.path]) {
      writeTree(path.join(side, 'platform'), new Map([[detail.path, fs.readFileSync(inside(path.join(root, 'files'), detail.path))]]));
    } else if (detail.kind === 'delete-modify' && result.source.has(detail.path)) {
      writeTree(path.join(side, 'source'), new Map([[detail.path, result.source.get(detail.path)]]));
    }
  }
  if (result.conflicts.length) {
    writeJson(path.join(work, '.conflicts.json'), result.conflicts);
    writeJson(path.join(side, 'summary.json'), result.conflictDetails);
  }
  for (const name of stateFiles) loadState(game, id, work, name);
  return {
    dir: work,
    resumed: false,
    conflicts: result.conflicts,
    ...(result.conflictDetails.length ? { conflictDetails: result.conflictDetails } : {}),
    merged: result.merged,
  };
}

function saveWork(game, id, stateFiles = []) {
  const work = workDir(game, id);
  const home = platformDir(game, id);
  const baseDir = path.join(home, 'work-base');
  if (!fs.existsSync(work) || !fs.existsSync(baseDir)) throw new UserError('还没有开始修改这个平台的版本。', 'NO_WORK');
  const edited = readTree(work);
  const base = readTree(baseDir);
  if (!edited.has('index.html')) throw new UserError('平台版本里缺少 index.html，没有保存。', 'NO_INDEX');
  const manifest = { files: {}, deleted: {} };
  const files = new Map();
  const bases = new Map();
  for (const [rel, data] of edited) {
    const before = base.get(rel);
    if (before && before.equals(data)) continue;
    manifest.files[rel] = { base: before ? sha(before) : null };
    files.set(rel, data);
    if (before) bases.set(rel, before);
  }
  for (const [rel, data] of base) if (!edited.has(rel)) manifest.deleted[rel] = sha(data);
  const next = path.join(home, 'changes-next');
  const current = path.join(home, 'changes');
  const previous = path.join(home, 'changes-previous');
  removeOwned(next, home);
  writeTree(path.join(next, 'files'), files);
  writeTree(path.join(next, 'base'), bases);
  writeJson(path.join(next, 'manifest.json'), manifest);
  removeOwned(previous, home);
  if (fs.existsSync(current)) fs.renameSync(current, previous);
  fs.renameSync(next, current);
  for (const name of stateFiles) saveState(game, id, work, name);
  removeOwned(work, home);
  removeOwned(baseDir, home);
  return { changed: Object.keys(manifest.files), deleted: Object.keys(manifest.deleted) };
}

function saveState(game, id, from, name) {
  const source = path.join(from, name);
  if (!fs.existsSync(source)) return;
  const target = path.join(platformDir(game, id), 'state', name);
  const bytes = fs.readFileSync(source);
  if (fs.existsSync(target)) {
    try {
      if (fs.readFileSync(target).equals(bytes)) return;
    } catch {}
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
}

function isValidStateFile(file, name) {
  if (!/\.json$/i.test(name)) return true;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.keys(parsed).length);
  } catch {
    return false;
  }
}

function stateFileSource(game, id, name) {
  const saved = path.join(platformDir(game, id), 'state', name);
  const original = path.join(game.root, name);
  const hasSaved = fs.existsSync(saved);
  const hasOriginal = fs.existsSync(original);
  if (hasSaved && hasOriginal) {
    try {
      if (fs.statSync(original).mtimeMs > fs.statSync(saved).mtimeMs && isValidStateFile(original, name)) return original;
    } catch {}
    return saved;
  }
  return hasSaved ? saved : hasOriginal ? original : null;
}

function loadState(game, id, to, name) {
  const source = stateFileSource(game, id, name);
  if (!source) return false;
  const target = path.join(to, name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
  return true;
}

const variantSignature = (game, id) => [
  signature(game.root),
  id === 'original' ? '' : signature(path.join(platformDir(game, id), 'changes')),
  id === 'original' ? '' : signature(workDir(game, id)),
].join('.');

module.exports = {
  publishDir, platformDir, workDir, readConfig, updateConfig, compose, hasChanges,
  startWork, saveWork, saveState, stateFileSource, loadState, variantSignature,
};

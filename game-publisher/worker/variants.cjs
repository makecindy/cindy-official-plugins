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
  }
  for (const [rel, base] of Object.entries(manifest.deleted)) {
    const current = source.get(rel);
    if (!current) continue;
    if (sha(current) === base) files.delete(rel);
    else conflicts.push(rel);
  }
  return { files, conflicts, merged, source };
}

function startWork(game, id, stateFiles = []) {
  const work = workDir(game, id);
  const baseDir = path.join(platformDir(game, id), 'work-base');
  if (fs.existsSync(work)) {
    return { dir: work, resumed: true, conflicts: readJson(path.join(work, '.conflicts.json'), []) };
  }
  const result = compose(game, id);
  writeTree(baseDir, result.source);
  writeTree(work, result.files);
  const { root, manifest } = readChanges(game, id);
  for (const rel of result.conflicts) {
    if (!manifest.files[rel]) continue;
    const side = path.join(work, '.conflicts');
    writeTree(path.join(side, 'platform'), new Map([[rel, fs.readFileSync(inside(path.join(root, 'files'), rel))]]));
  }
  if (result.conflicts.length) writeJson(path.join(work, '.conflicts.json'), result.conflicts);
  for (const name of stateFiles) {
    const saved = path.join(platformDir(game, id), 'state', name);
    if (fs.existsSync(saved)) fs.copyFileSync(saved, path.join(work, name));
  }
  return { dir: work, resumed: false, conflicts: result.conflicts, merged: result.merged };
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
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
}

function loadState(game, id, to, name) {
  const saved = path.join(platformDir(game, id), 'state', name);
  const original = path.join(game.root, name);
  const source = fs.existsSync(saved) ? saved : original;
  if (!fs.existsSync(source)) return false;
  fs.copyFileSync(source, path.join(to, name));
  return true;
}

const variantSignature = (game, id) => [
  signature(game.root),
  id === 'original' ? '' : signature(path.join(platformDir(game, id), 'changes')),
  id === 'original' ? '' : signature(workDir(game, id)),
].join('.');

module.exports = {
  publishDir, platformDir, workDir, readConfig, updateConfig, compose, hasChanges,
  startWork, saveWork, saveState, loadState, variantSignature,
};

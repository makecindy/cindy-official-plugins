'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { projectDir, safeEntry, writeAtomic, fail } = require('./project.cjs');

// The serialized plugin worker owns this small index. Keep project bindings
// outside user projects, never persist a preview URL, server token or media.
const file = process.env.WEBXR_TEST_CARDS_FILE ||
  path.join(os.homedir(), '.config', 'miaoquxiang-webxr', 'preview-cards.json');

function read() {
  if (!fs.existsSync(file)) return [];
  const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(rows)) fail('CARD_STATE_INVALID', '预览卡索引格式不正确。');
  return rows;
}

function save(rows) {
  writeAtomic(file, JSON.stringify(rows.slice(-300)));
}

function resolveCard({ callId, sessionId }) {
  const record = read().find(row => row.callId === callId && row.sessionId === sessionId);
  if (!record || !sessionId) fail('CARD_EXPIRED', '请在原对话中说「预览我的 WebXR 作品」，生成新的预览卡。');
  const { workdir, dir } = record;
  if (projectDir(workdir) !== workdir || projectDir(dir) !== dir) {
    fail('CARD_PATH_CHANGED', '作品路径已变化，请在原对话中重新预览。');
  }
  const relative = path.relative(workdir, dir).split(path.sep).join('/');
  if (relative) safeEntry(workdir, relative);
  return record;
}

function remember({ callId, sessionId, workdir, dir }) {
  if (!callId || !sessionId) fail('CARD_CONTEXT_REQUIRED', '缺少预览卡对应的任务。');
  const root = projectDir(workdir);
  const project = projectDir(dir);
  const relative = path.relative(root, project).split(path.sep).join('/');
  if (relative) safeEntry(root, relative);
  const rows = read();
  const prior = rows.find(row => row.sessionId === sessionId && row.dir === project);
  const older = rows.filter(row => row.sessionId === sessionId && row !== prior && row.current);
  for (const row of older) row.current = false;
  const card = { callId: prior?.callId || callId, sessionId, workdir: root, dir: project,
    title: path.basename(project), current: true };
  save([...rows.filter(row => row !== prior), card]);
  return { card, older: older.filter(row => !row.stopped), existing: !!prior,
    refresh: !!prior && (!prior.current || !!prior.stopped) };
}

// Stopping releases the servers, but the original card still owns its project.
function setStopped({ sessionId, dir, all, callId }, stopped) {
  const project = dir && projectDir(dir);
  const rows = read();
  const changed = rows.filter(row => row.sessionId === sessionId && !!row.stopped !== stopped &&
    (callId ? row.callId === callId : all || row.dir === project));
  for (const row of changed) row.stopped = stopped;
  if (changed.length) save(rows);
  return changed;
}

function forget({ sessionId, callId }) {
  const rows = read();
  save(rows.filter(row => row.sessionId !== sessionId || row.callId !== callId));
}

module.exports = { remember, resolveCard, setStopped, forget };

// Shared by the bundled Node bridge and by the host's pre-run hook.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function statePath(dir, id) {
  if (typeof id !== 'string' || !/^[\w:-]{1,160}$/.test(id)) throw new Error('Invalid Actions card');
  return path.join(dir, 'actions-' + crypto.createHash('sha256').update(id).digest('hex') + '.json');
}

function readState(dir, id) {
  try {
    return JSON.parse(fs.readFileSync(statePath(dir, id), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

// The card writes its checkpoint. The hook writes a separate decision file so
// a concurrent card refresh cannot overwrite an unconsumed rule decision.
function readDecision(dir, id, scheduleId) {
  let record;
  try { record = JSON.parse(fs.readFileSync(statePath(dir, id) + '.decision', 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  return record && record.scheduleId === scheduleId ? record : null;
}

function saveDecision(dir, id, record) {
  writeAtomic(dir, statePath(dir, id) + '.decision', record);
}

function saveState(dir, id, params) {
  const file = statePath(dir, id);
  const { repo, runId, sha, scheduleId, rule, knownNotices, pendingEvents } = params;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || repo.split('/').some(part => part === '.' || part === '..') ||
      !Number.isSafeInteger(runId) || runId < 1 || !/^[a-f0-9]{40}$/i.test(sha) ||
      typeof scheduleId !== 'string' || !scheduleId || !['exceptions','final','custom'].includes(rule) ||
      !Array.isArray(knownNotices)) {
    throw new Error('Invalid Actions follow checkpoint');
  }
  const next = { repo, runId, sha, scheduleId, rule, knownNotices, pendingEvents };
  writeAtomic(dir, file, next);
}

function writeAtomic(dir, file, next) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = file + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
  try {
    fs.writeFileSync(temp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, file);
  } finally {
    try { fs.unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

module.exports = { readState, saveState, readDecision, saveDecision };

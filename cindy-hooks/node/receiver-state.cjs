'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { randomUUID } = require('node:crypto');

const changes = { start: 'running', resume: 'running', wait_answer: 'waiting_answer',
  wait_authorization: 'waiting_authorization', complete: 'completed', fail: 'failed', cancel: 'cancelled' };
const knownStates = new Set(Object.values(changes));
const nonempty = value => typeof value === 'string' && value.length > 0;
const positive = value => Number.isSafeInteger(value) && value > 0;

function validView(value) {
  return value?.state === 'unknown' ? value.turnId === null :
    knownStates.has(value?.state) && nonempty(value.turnId);
}

function observation(event) {
  return event?.v === 1 && event.hook_event_name === 'HarnessEvent' && event.kind === 'observation' &&
    nonempty(event.session_id) && positive(event.seq) && nonempty(event.hostEvent) && nonempty(event.event);
}

function validEvent(event) {
  if (event?.v !== 1) return false;
  if (event.hook_event_name === 'HarnessEvent') return observation(event);
  if (event.hook_event_name === 'SelectedSessionChanged') {
    if (event.kind !== 'snapshot' || !positive(event.selectionSeq)) return false;
    if (event.session_id === null) {
      return !['revision', 'turnId', 'state', 'change'].some(key => Object.hasOwn(event, key)) &&
        (!Object.hasOwn(event, 'selectionStatus') || ['unknown', 'stale'].includes(event.selectionStatus));
    }
    if (Object.hasOwn(event, 'selectionStatus')) return false;
  } else if (event.hook_event_name !== 'TaskStateChanged') return false;
  if (!nonempty(event.session_id) || !positive(event.revision) || !validView(event)) return false;
  if (event.kind === 'snapshot') return !Object.hasOwn(event, 'change');
  return event.kind === 'change' && typeof event.change === 'string' &&
    Object.hasOwn(changes, event.change) && changes[event.change] === event.state;
}

function blank() {
  return { selectionSeq: 0, selectedSessionId: null, selectionStatus: 'unknown', sessions: [] };
}

function decodeState(bytes) {
  let state;
  try {
    state = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch { return null; }
  if (!Number.isSafeInteger(state?.selectionSeq) || state.selectionSeq < 0 ||
      !(state.selectedSessionId === null || nonempty(state.selectedSessionId)) ||
      !Array.isArray(state.sessions)) return null;
  const sessions = new Map();
  for (const entry of state.sessions) {
    if (!Array.isArray(entry) || entry.length !== 2) return null;
    const [id, row] = entry;
    if (!nonempty(id) || sessions.has(id) || !positive(row?.revision) || !validView(row) ||
        typeof row.needsSnapshot !== 'boolean' || (row.needsSnapshot && row.state !== 'unknown')) return null;
    sessions.set(id, row);
  }
  if (Object.hasOwn(state, 'lastHarnessEvent') && !observation(state.lastHarnessEvent)) return null;
  const { selectedSessionId: id, selectionSeq, view } = state;
  if (selectionSeq === 0 && (id !== null ||
      (Object.hasOwn(state, 'selectionStatus') && state.selectionStatus !== 'unknown'))) return null;

  // Both generations persist the selected row as the view (including gap metadata).
  if (id !== null) {
    const row = sessions.get(id);
    if (!row || !view || ['revision', 'turnId', 'state', 'needsSnapshot'].some(k => view[k] !== row[k])) return null;
  }

  if (!Object.hasOwn(state, 'selectionStatus')) {
    // 0.1 wrote a literal null for initial/cleared. A later receiver could
    // rewrite it as an unknown view without adding a status. That shape is also
    // produced by damage to a modern file: leave it intact until a snapshot.
    if (id === null && view !== null) return null;
    state.selectionStatus = id !== null ? 'stale' : selectionSeq > 0 ? 'cleared' : 'unknown';
    state.selectedSessionId = null;
  } else if (id !== null) {
    if (state.selectionStatus !== 'selected') return null;
  } else if (state.selectionStatus === 'cleared') {
    if (view !== null) return null;
  } else {
    if (!['unknown', 'stale'].includes(state.selectionStatus) || view?.state !== 'unknown' ||
        view.turnId !== null || Object.hasOwn(view, 'revision') || Object.hasOwn(view, 'needsSnapshot')) return null;
  }
  return state;
}

function problem(code) {
  return Object.assign(new Error(code), { code });
}

// Called under the same per-file lock as writeState. Only a missing directory
// entry means first run. Permission failures and non-files must survive retries.
async function readState(filename, event) {
  if (!validEvent(event)) throw problem('INVALID_EVENT');
  let info;
  try { info = await fs.lstat(filename); }
  catch (error) {
    if (error.code === 'ENOENT') return blank();
    throw error;
  }
  if (!info.isFile()) throw problem('STATE_NOT_FILE');
  // A writable directory can allow rename over a read-only file on POSIX.
  if (!(info.mode & 0o222)) throw problem('STATE_READ_ONLY');
  await fs.access(filename, constants.W_OK);
  const bytes = await fs.readFile(filename);
  const state = decodeState(bytes);
  if (state) return state;
  // Keep rejecting changes/observations while the original is in place. Never
  // expose an absent state file between preserving it and writing the snapshot.
  if (event.kind !== 'snapshot') throw problem('STATE_CORRUPT_NEEDS_SNAPSHOT');
  await fs.writeFile(filename + '.corrupt-' + randomUUID(), bytes, { flag: 'wx', mode: 0o600 });
  return blank();
}

async function writeBytes(filename, bytes, flush = false) {
  const tmp = filename + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(tmp, bytes, { flag: 'wx', mode: 0o600, flush });
    await fs.rename(tmp, filename);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

async function writeState(filename, state, flush = false) {
  return writeBytes(filename, JSON.stringify(state), flush);
}

module.exports = { readState, writeState, writeBytes, decodeState, validEvent };

'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { constants } = require('node:fs');
const { stateFilename, loadConfig, publishedV1Scope } = require('./paths.cjs');
const { withStateLock } = require('./receiver-lock.cjs');
const { decodeState, validEvent, writeBytes, writeState } = require('./receiver-state.cjs');

const count = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => count(value) && value > 0;
const id = value => typeof value === 'string' && value.length > 0;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const uuid = value => typeof value === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/.test(value);
const states = new Set(['running', 'waiting_answer', 'waiting_authorization', 'completed', 'failed', 'cancelled']);
const terminal = new Set(['completed', 'failed', 'cancelled']);
const finiteOrNull = value => value === null || Number.isFinite(value);

function fail(hookCode) {
  throw Object.assign(new Error(hookCode), { hookCode });
}

function validTurn(turn) {
  return record(turn) && id(turn.id) && (turn.gen === null || count(turn.gen)) && finiteOrNull(turn.start) &&
    (turn.start !== null || turn.gen !== null) && (turn.terminal === undefined || terminal.has(turn.terminal)) &&
    (turn.latestResumeStart === undefined || Number.isFinite(turn.latestResumeStart));
}

function validCursor(cursor) {
  if (!record(cursor) || !validTurn(cursor.lastTurn)) return false;
  const { confirmed, eventCursor, receiverTerminal } = cursor;
  if (receiverTerminal !== undefined) {
    if (!record(receiverTerminal) || !terminal.has(receiverTerminal.state) || !id(receiverTerminal.turnId) ||
        cursor.lastTurn.start !== null || cursor.lastTurn.terminal !== undefined) return false;
    const start = Date.parse(receiverTerminal.turnId);
    if (!Number.isFinite(start) || new Date(start).toISOString() !== receiverTerminal.turnId ||
        cursor.lastTimedTurn?.start === start) return false;
  }
  return (cursor.lastTimedTurn === undefined || validTurn(cursor.lastTimedTurn)) &&
    [cursor.highGen, cursor.rollbackGen].every(n => n === undefined || n === -1 || count(n)) &&
    [cursor.time, cursor.maxStart].every(n => n === undefined || finiteOrNull(n)) &&
    (confirmed == null || (record(confirmed) && id(confirmed.id) && states.has(confirmed.state))) &&
    (eventCursor === undefined || (record(eventCursor) && id(eventCursor.id) && states.has(eventCursor.state) &&
      positive(eventCursor.seq) && finiteOrNull(eventCursor.time)));
}

function validPairs(pairs, check, limit = Infinity) {
  if (!Array.isArray(pairs) || pairs.length > limit) return false;
  const seen = new Set();
  return pairs.every(entry => {
    if (!Array.isArray(entry) || entry.length !== 2 || !id(entry[0]) || seen.has(entry[0]) || !check(entry[1])) return false;
    seen.add(entry[0]);
    return true;
  });
}

function validForeground(entries) {
  return validPairs(entries, row => record(row) && positive(row.revision) && typeof row.withdrawn === 'boolean' &&
    (row.withdrawRevision === undefined || positive(row.withdrawRevision)) &&
    (row.withdrawalPending === undefined || typeof row.withdrawalPending === 'boolean'), 256);
}

function validCheckpoint(ledger) {
  const checkpoint = ledger.v1Checkpoint;
  if (!positive(checkpoint?.selectionSeq) || checkpoint.selectionSeq > ledger.selectionSeq) return false;
  const validRow = row => positive(row?.revision) && row.revision <= ledger.revisionHigh &&
    typeof row.needsSnapshot === 'boolean' &&
    (row.state === 'unknown' ? row.turnId === null : !row.needsSnapshot && states.has(row.state) && id(row.turnId)) &&
    (row.withdrawnTerminal === undefined || (row.state === 'unknown' &&
      terminal.has(row.withdrawnTerminal?.state) && id(row.withdrawnTerminal.turnId)));
  return validPairs(checkpoint.sessions, validRow) && checkpoint.sessions.length > 0 &&
    (checkpoint.selectedSessionId === null || checkpoint.sessions.some(([key]) => key === checkpoint.selectedSessionId));
}

function validLedger(ledger) {
  if (!record(ledger)) return false;
  // v1-only evidence must fail closed for both older readers and incomplete ledgers.
  if (ledger.schemaVersion === 2 ? !validCheckpoint(ledger) :
    ledger.schemaVersion !== 1 || Object.hasOwn(ledger, 'v1Checkpoint')) return false;
  return uuid(ledger.producerId) &&
    count(ledger.revisionHigh) && count(ledger.selectionSeq) && typeof ledger.customHistoryUnknown === 'boolean' &&
    validPairs(ledger.cursors, validCursor, 256) && validPairs(ledger.foregrounds, validForeground) &&
    ledger.foregrounds.every(([, entries]) => entries.every(([, row]) =>
      row.revision <= ledger.revisionHigh && (row.withdrawRevision ?? 0) <= ledger.revisionHigh));
}

// ENOENT alone is ambiguous for a dangling link. Inspect the actual directory
// entry first; a concurrent unlink or a failed read must never initialize zero.
async function readFile(filename, writable) {
  let info;
  try { info = await fs.lstat(filename); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  if (!info.isFile()) fail('COUNTER_NOT_FILE');
  if (writable) {
    if (!(info.mode & 0o222)) fail('COUNTER_READ_ONLY');
    await fs.access(filename, constants.W_OK);
  }
  return fs.readFile(filename);
}

async function readLedger(filename) {
  const bytes = await readFile(filename, true);
  if (bytes === null) return null;
  let ledger;
  try { ledger = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { fail('COUNTER_CORRUPT'); }
  if (!validLedger(ledger)) fail('COUNTER_CORRUPT');
  return ledger;
}

async function readReceiverForOpen(filename, previous, confirmRestoredState) {
  const archive = filename + '.pre-ledger-corrupt';
  const current = await readFile(filename, false);
  const state = current === null ? null : decodeState(current);
  const scoped = previous?.schemaVersion === 2;
  const trustedLedger = !scoped && previous?.revisionHigh > 0 && previous.selectionSeq > 0;
  if (current !== null && trustedLedger) return state;
  if (!scoped && (previous || state || current === null) && await readFile(archive, false) === null) return state;

  // Only quarantine and restoration write receiver-side files. Recheck both
  // names under the receiver lock before publishing any bytes by atomic rename.
  return withStateLock(filename, async () => {
    const bytes = await readFile(filename, false);
    const receiver = bytes === null ? null : decodeState(bytes);
    // Its presence also distinguishes a quarantined installation whose state
    // was moved away from a genuinely fresh installation, across restarts.
    const saved = await readFile(archive, false);
    if (saved === null) {
      if (!scoped && (previous || receiver || bytes === null)) return receiver;
      if (bytes !== null && !receiver) await writeBytes(archive, bytes, true);
    }
    // A file recreated by an older writer may be valid but stale. A manual
    // reload confirms the restored state; its two ordering streams must also
    // have independent positive baselines. Web seeds cannot supply either.
    const confirmedState = confirmRestoredState === true && receiver?.selectionSeq > 0 && receiver.sessions.length > 0;
    if (!trustedLedger && !confirmedState) fail('COUNTER_RECEIVER_CORRUPT');
    if (bytes === null) {
      // A restored ledger authorizes counters, not a blank receiver. Put the
      // original bytes back so only a valid snapshot can replace that state.
      await writeBytes(filename, saved, true);
      return decodeState(saved);
    }
    return receiver;
  });
}

// The original external command writes a nested view, unlike the built-in receiver.
// Validate both independent ordering streams before trusting either of them.
async function readPublishedV1() {
  const bytes = await readFile(await stateFilename(false), false);
  if (bytes === null) return null;
  let state;
  try { state = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { fail('COUNTER_V1_RECEIVER_CORRUPT'); }
  const validRow = row => record(row) && positive(row.revision) && typeof row.needsSnapshot === 'boolean' &&
    record(row.view) && (row.view.state === 'unknown' ? row.view.turnId === null :
      !row.needsSnapshot && states.has(row.view.state) && id(row.view.turnId));
  if (!record(state) || !count(state.selectionSeq) || !validPairs(state.sessions, validRow) ||
      !(state.selectedSessionId === null || (state.selectionSeq > 0 && id(state.selectedSessionId) &&
        state.sessions.some(([key]) => key === state.selectedSessionId)))) fail('COUNTER_V1_RECEIVER_CORRUPT');
  return { selectionSeq: state.selectionSeq, selectedSessionId: state.selectedSessionId,
    sessions: state.sessions.map(([key, row]) => [key, { revision: row.revision, state: row.view.state,
      turnId: row.view.turnId, needsSnapshot: row.needsSnapshot }]) };
}

// Scoped recovery establishes history only for the verified receiver. Recheck its
// registration and independent disk state before reserving any more numbers.
async function scopedEvidence(registration, previous) {
  if (!registration || await publishedV1Scope(registration, true) !== 'only') fail('COUNTER_RECEIVER_CORRUPT');
  return readV1Checkpoint(previous);
}

async function readV1Checkpoint(previous) {
  const state = await readPublishedV1().catch(() => null);
  if (!positive(state?.selectionSeq) || !state.sessions.length) fail('COUNTER_RECEIVER_CORRUPT');
  const prior = new Map(previous?.sessions);
  const current = new Map(state.sessions);
  if (!previous && state.sessions.some(([, row]) => row.needsSnapshot || row.state === 'unknown'))
    fail('COUNTER_RECEIVER_CORRUPT');
  if (previous && (state.selectionSeq < previous.selectionSeq ||
      (state.selectionSeq === previous.selectionSeq && state.selectedSessionId !== previous.selectedSessionId)))
    fail('COUNTER_RECEIVER_CORRUPT');
  for (const [key, saved] of prior) {
    const row = current.get(key);
    if (!row || row.revision < saved.revision) fail('COUNTER_RECEIVER_CORRUPT');
    // At an unchanged revision only a pending gap can be repaired by a snapshot.
    if (row.revision === saved.revision && !(saved.needsSnapshot && !row.needsSnapshot) &&
        (row.turnId !== saved.turnId || row.state !== saved.state || row.needsSnapshot !== saved.needsSnapshot))
      fail('COUNTER_RECEIVER_CORRUPT');
  }
  // A foreground withdrawal replaces the v1 row with 'unknown'. Retain a
  // previously observed terminal until the receiver actually sees another turn.
  const sessions = state.sessions.map(([key, row]) => {
    const saved = prior.get(key);
    if (row.state === 'unknown' && saved) {
      const withdrawnTerminal = terminal.has(saved.state) ?
        { state: saved.state, turnId: saved.turnId } : saved.withdrawnTerminal;
      if (withdrawnTerminal) return [key, { ...row, withdrawnTerminal }];
    }
    return [key, row];
  });
  return { ...state, sessions };
}

// Counter continuity alone cannot tell whether a host observation belongs to
// an opaque public turn (e.g. turn-73 after a reused generation). Only the
// producer's durable cursor can link that ID back to a host generation/start.
function checkTurnEvidence(rows, cursors) {
  const saved = new Map(cursors);
  for (const [key, row] of rows) {
    const view = row.withdrawnTerminal ?? row;
    if (view.state === 'unknown') continue;
    const gen = Number(view.turnId);
    const time = Date.parse(view.turnId);
    if ((count(gen) && String(gen) === view.turnId) ||
        (Number.isFinite(time) && new Date(time).toISOString() === view.turnId)) continue;
    const cursor = saved.get(key);
    if (cursor?.lastTurn.id !== view.turnId ||
        (cursor.lastTurn.terminal ?? null) !== (terminal.has(view.state) ? view.state : null) ||
        (cursor.confirmed && (cursor.confirmed.id !== view.turnId || cursor.confirmed.state !== view.state)))
      fail('COUNTER_RECEIVER_CORRUPT');
  }
}

function mergeReceiverRows(builtin, legacy) {
  const rows = new Map(builtin?.sessions);
  // With no Web cursor the built-in receiver can still corroborate a terminal
  // row with the host notification it actually recorded for that session.
  const event = builtin?.lastHarnessEvent;
  const row = rows.get(event?.session_id);
  const activity = event?.metadata?.activity;
  if (row && !row.needsSnapshot && event.hostEvent === 'did-task-state-changed' &&
      terminal.has(row.state) && (activity?.phase === 'error' ? 'failed' : activity?.phase) === row.state &&
      Number.isFinite(activity?.startedAtMs) && new Date(activity.startedAtMs).toJSON() === row.turnId) {
    rows.set(event.session_id, { ...row, terminalObserved: true });
  }
  for (const [key, row] of legacy?.sessions ?? []) {
    if (!rows.has(key) || rows.get(key).revision <= row.revision) {
      rows.set(key, row.withdrawnTerminal ? { ...row, ...row.withdrawnTerminal } : row);
    }
  }
  return [...rows];
}

function includeHighs(ledger, rows, selectionSeq) {
  for (const [, row] of rows) ledger.revisionHigh = Math.max(ledger.revisionHigh, row.revision);
  ledger.selectionSeq = Math.max(ledger.selectionSeq, selectionSeq);
}

async function transaction(action, waitMs) {
  try {
    const receiverFile = await stateFilename(true);
    const filename = path.join(path.dirname(receiverFile), 'producer-counters.json');
    return await withStateLock(filename, () => action(filename, receiverFile), waitMs);
  } catch (error) {
    if (error.hookCode) throw error;
    fail('COUNTER_STORE_UNAVAILABLE');
  }
}

async function openProducer(params) {
  const { revisionHigh, selectionSeq } = params;
  if (![revisionHigh, selectionSeq].every(n => n === null || count(n))) fail('COUNTER_INVALID_SEED');
  return transaction(async (file, receiverFile) => {
    const previous = await readLedger(file);
    let receiver;
    let v1Only = false;
    try { receiver = await readReceiverForOpen(receiverFile, previous, params.confirmRestoredState); }
    catch (error) {
      if (error.hookCode !== 'COUNTER_RECEIVER_CORRUPT') throw error;
      v1Only = true;
    }
    // Invalid configuration must still be editable in the settings panel.
    const registration = await loadConfig(params.configPath).catch(() => null);
    const scope = !v1Only && registration ? await publishedV1Scope(registration) : 'none';
    const legacy = v1Only ? await scopedEvidence(registration, previous?.v1Checkpoint) :
      scope === 'none' ? null : await readPublishedV1();
    if (v1Only) checkTurnEvidence(legacy.sessions, previous?.cursors);
    const receiverSessions = mergeReceiverRows(receiver, legacy);
    const ledger = {
      schemaVersion: v1Only ? 2 : 1, producerId: randomUUID(),
      ...(v1Only ? { v1Checkpoint: legacy } : {}),
      revisionHigh: Math.max(previous?.revisionHigh ?? 0, v1Only ? 0 : revisionHigh ?? 0),
      selectionSeq: Math.max(previous?.selectionSeq ?? 0, v1Only ? 0 : selectionSeq ?? 0),
      // Web values may already have restarted while an opaque consumer retained higher counters.
      customHistoryUnknown: true,
      cursors: previous?.cursors ?? [], foregrounds: previous?.foregrounds ?? [],
    };
    includeHighs(ledger, receiverSessions, Math.max(receiver?.selectionSeq ?? 0, legacy?.selectionSeq ?? 0));
    await writeState(file, ledger, true);
    const source = legacy ? 'v1-receiver' : previous ? 'durable' : receiver ? 'builtin-receiver' :
      revisionHigh !== null || selectionSeq !== null ? 'web-storage' : 'new';
    return { ok: true, producerId: ledger.producerId, revisionHigh: ledger.revisionHigh, selectionSeq: ledger.selectionSeq,
      source, ...(v1Only ? { v1Only: true } : {}), v1Ready: v1Only || scope !== 'none', legacySelected: legacy?.selectedSessionId, receiverSessions,
      cursors: ledger.cursors, foregrounds: ledger.foregrounds };
  }, 23000); // Opening may overlap the prior producer's 16s dispatch budget.
}

function upsert(pairs, key, value, limit) {
  const entries = new Map(pairs);
  entries.delete(key);
  entries.set(key, value);
  if (entries.size > limit) entries.delete(entries.keys().next().value);
  return [...entries];
}

// Hold the lease lock through the command receipt. Another page cannot open a
// new epoch between this reservation and the old process writing command stdin.
async function dispatchReserved(params, dispatch) {
  const { producerId, event, cursor, foreground } = params;
  if (!uuid(producerId)) fail('COUNTER_PRODUCER_STALE');
  if (!validEvent(event) ||
      (event.hook_event_name === 'HarnessEvent' && Object.hasOwn(event, 'revision')) ||
      (event.hook_event_name !== 'SelectedSessionChanged' && Object.hasOwn(event, 'selectionSeq'))) fail('INVALID_EVENT');
  if (cursor != null && (!id(event.session_id) || !validCursor(cursor))) fail('COUNTER_INVALID_CURSOR');
  if (foreground != null && (!id(foreground.key) || !validForeground(foreground.entries))) fail('COUNTER_INVALID_FOREGROUND');
  return transaction(async (file, receiverFile) => {
    const ledger = await readLedger(file);
    if (!ledger || ledger.producerId !== producerId) fail('COUNTER_PRODUCER_STALE');
    const scoped = ledger.schemaVersion === 2;
    const registration = await loadConfig(params.configPath).catch(error => {
      if (scoped) fail('COUNTER_RECEIVER_CORRUPT');
      throw error;
    });
    const before = JSON.stringify(ledger);
    if (scoped) {
      const checkpoint = await scopedEvidence(registration, ledger.v1Checkpoint);
      ledger.v1Checkpoint = checkpoint;
      includeHighs(ledger, checkpoint.sessions, checkpoint.selectionSeq);
    }
    // A config can change on disk or in the panel after startup. Resume the
    // published stream before allowing its first command to consume stdin.
    if (!scoped && !params.v1Ready && await publishedV1Scope(registration) !== 'none') {
      const legacy = await readPublishedV1();
      if (legacy) {
        includeHighs(ledger, legacy.sessions, legacy.selectionSeq);
        await writeState(file, ledger, true);
      }
      return { ok: false, code: 'COUNTER_SYNC_REQUIRED', delivered: 0, revisionHigh: ledger.revisionHigh,
        selectionSeq: ledger.selectionSeq, receiverSessions: legacy?.sessions ?? [],
        legacySelected: legacy?.selectedSessionId, hasLegacyState: Boolean(legacy) };
    }
    if (event.hook_event_name !== 'HarnessEvent' && event.session_id !== null)
      ledger.revisionHigh = Math.max(ledger.revisionHigh, event.revision);
    if (event.hook_event_name === 'SelectedSessionChanged')
      ledger.selectionSeq = Math.max(ledger.selectionSeq, event.selectionSeq);
    if (cursor != null) ledger.cursors = upsert(ledger.cursors, event.session_id, cursor, 256);
    if (foreground != null) {
      // A version-local legacy journal can also contain a delivered withdrawal.
      for (const [, row] of foreground.entries)
        ledger.revisionHigh = Math.max(ledger.revisionHigh, row.revision, row.withdrawRevision ?? 0);
      ledger.foregrounds = upsert(ledger.foregrounds, foreground.key, foreground.entries, Infinity);
    }
    if (before !== JSON.stringify(ledger)) await writeState(file, ledger, true);
    const result = await dispatch(params, registration, receiverFile);
    if (scoped) {
      // Only the receiver can attest what it actually applied. Checkpoint the
      // resulting state before returning the receipt, including partial delivery.
      const checkpoint = await readV1Checkpoint(ledger.v1Checkpoint);
      if (JSON.stringify(checkpoint) !== JSON.stringify(ledger.v1Checkpoint)) {
        ledger.v1Checkpoint = checkpoint;
        includeHighs(ledger, checkpoint.sessions, checkpoint.selectionSeq);
        await writeState(file, ledger, true);
      }
    }
    return result;
  });
}

module.exports = { openProducer, dispatchReserved };

'use strict';

// Read-only, opt-in polling. Callers own the verified catalog binding (including
// the target), user grants, summaries, and the abortable read-only transport.
// No unrestricted selector or terminal output is sent to a notification.
const FOREGROUND = 5_000, BACKGROUND = 15_000, IDLE = 60_000;
const TIMEOUT = 30_000, MAX_BACKOFF = 300_000, MIN_HINT = 1_000;
const MAX_AGENTS = 4096, MAX_CHANGES = 32;
const safeSeq = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const validText = s => typeof s === 'string' && s.length > 0 && s.length <= 512
  && !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(s);
const id = s => validText(s) && s.length <= 256 ? s : null;
const label = s => validText(s) ? s.trim().slice(0, 80) : '';
const fail = code => Object.assign(new Error(code), { code });
const failure = code => ({
  MACHINE_AUTH_REQUIRED: 'auth_required', MACHINE_HOST_KEY: 'host_key',
  MACHINE_TIMEOUT: 'timeout', MACHINE_INCOMPATIBLE: 'incompatible',
  MACHINE_INVALID_RESPONSE: 'invalid'
})[code] || 'offline';
const stopped = state => ['auth_required', 'host_key', 'incompatible'].includes(state);
const endState = s => s === 'idle' || s === 'done';

function observed(before, row) {
  const { state, seq, completed } = row;
  if (!before || state === 'unknown') return;
  // In Herdr 0.9.5 completion_seq identifies *this* idle transition, not an
  // accumulated completion count. Viewing it can change done to idle without
  // incrementing state_change_seq. Never turn an arbitrary seq gap into events.
  const advanced = seq !== null && before.seq !== null && seq > before.seq;
  if (state === 'blocked' && (advanced || (before.state !== 'blocked' &&
      before.state !== 'unknown' && (seq === null || before.seq === null)))) return 'blocked';
  if (endState(state) && completed !== null && seq === completed && completed > 0 &&
      ((before.seq !== null && completed > before.seq) ||
       (before.seq === null && ['working', 'blocked'].includes(before.state)))) return 'done';
  // Older servers: an actually observed working -> done is evidence; plain idle
  // (including startup or conversation restoration) is not proof of completion.
  if (state === 'done' && completed === null && before.state === 'working' &&
      (advanced || seq === null || before.seq === null)) return 'done';
}

function reconcile(entry, response) {
  if (response?.machine !== entry.machine || response?.session !== entry.session ||
      (response.binding !== undefined && response.binding !== entry.binding))
    throw fail('MACHINE_NOT_FOUND');
  const snap = response.snapshot;
  if (!Array.isArray(snap?.agents)) throw fail('MACHINE_INVALID_RESPONSE');
  const workspaces = new Map();
  if (Array.isArray(snap.workspaces)) {
    for (const ws of snap.workspaces.slice(0, MAX_AGENTS))
      if (id(ws?.workspace_id)) workspaces.set(ws.workspace_id, label(ws.label));
  }
  const current = new Map();
  let partial = !!response.truncated || snap.agents.length > MAX_AGENTS, reset = false, working = false;
  for (const a of snap.agents.slice(0, MAX_AGENTS)) {
    const terminal = id(a?.terminal_id), pane = id(a?.pane_id), workspace = id(a?.workspace_id);
    if (!terminal || !pane || !workspace) { partial = true; continue; }
    if (current.has(terminal)) continue; // multiple views of the same terminal
    const state = ['idle', 'working', 'blocked', 'done'].includes(a.agent_status) ? a.agent_status : 'unknown';
    const row = { terminal_id: terminal, pane_id: pane, workspace_id: workspace, tab_id: id(a.tab_id),
      workspaceLabel: workspaces.get(workspace) || label(workspace),
      agentLabel: label(a.name) || label(a.agent) || label(terminal),
      state, seq: safeSeq(a.state_change_seq), completed: safeSeq(a.completion_seq),
      revision: safeSeq(a.revision) };
    working ||= state === 'working';
    // The API snapshot does not expose a boot ID. Rollback of a comparable
    // terminal is evidence of a new epoch even if the other counters advanced.
    const old = entry.baseline.get(terminal);
    if (old && ((old.seq !== null && row.seq !== null && row.seq < old.seq) ||
                (old.revision !== null && row.revision !== null && row.revision < old.revision)))
      reset = true;
    current.set(terminal, row);
  }
  const changes = [];
  let omitted = 0;
  for (const [terminal, row] of current) {
    const kind = !reset && observed(entry.baseline.get(terminal), row);
    if (!kind) continue;
    if (changes.length === MAX_CHANGES) { omitted++; continue; }
    const { terminal_id, pane_id, workspace_id, tab_id, workspaceLabel, agentLabel } = row;
    changes.push({ kind, terminal_id, pane_id, workspace_id, tab_id, workspaceLabel, agentLabel,
      seq: kind === 'done' ? row.completed ?? row.seq : row.seq });
  }
  // A shortened snapshot is not a deletion event. Retain an unobserved entry
  // only up to the same bounded budget; if dropped, its next appearance is silent.
  if (partial && !reset) for (const [terminal, old] of entry.baseline) {
    if (current.size >= MAX_AGENTS) break;
    if (!current.has(terminal)) current.set(terminal, old);
  }
  entry.baseline = current;
  entry.working = working;
  if (changes.length) return { machine: entry.machine, session: entry.session, binding: entry.binding,
    machineLabel: entry.label || entry.machine, changes, omitted, truncated: partial || omitted > 0 };
}

function createRemoteWatch({ snapshot, onChanges, now = Date.now,
  setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  if (typeof snapshot !== 'function' || typeof onChanges !== 'function') throw TypeError('watch callbacks required');
  const entries = new Map();
  let closed = false;
  const active = e => !closed && entries.get(e.machine) === e;
  const view = (e, machine) => ({ machine: e?.machine ?? machine, session: e?.session ?? null,
    binding: e?.binding ?? null, enabled: !!e, foreground: e?.foreground ?? false,
    state: e?.state ?? 'disabled', lastSuccessAt: e?.lastSuccessAt ?? null,
    nextPollAt: e?.nextPollAt ?? null, inFlight: !!e?.flight });
  function status(machine) {
    return machine === undefined ? Array.from(entries.values(), e => view(e)) : view(entries.get(machine), machine);
  }
  function clearPoll(e) {
    if (e.timer !== null) clearTimer(e.timer);
    e.timer = null; e.nextPollAt = null;
  }
  function stopFlight(e) {
    const flight = e.flight;
    e.flight = null; e.dirty = false;
    if (flight) flight.controller.abort();
  }
  function remove(machine) {
    const e = entries.get(machine);
    if (e) {
      entries.delete(machine);
      clearPoll(e); stopFlight(e); e.baseline.clear();
    }
    return status(machine);
  }
  function schedule(e, delay) {
    if (!active(e) || stopped(e.state)) return;
    clearPoll(e);
    const wait = Math.max(0, Math.ceil(delay));
    e.nextPollAt = now() + wait;
    e.timer = setTimer(() => { e.timer = null; e.nextPollAt = null; run(e); }, wait);
    e.timer?.unref?.();
  }
  function normalDelay(e) {
    return Math.max(e.elapsed * 5, !e.streaming && e.working ? (e.foreground ? FOREGROUND : BACKGROUND) : IDLE);
  }
  function run(e) {
    if (!active(e)) return Promise.resolve(status(e.machine));
    if (e.flight) return e.flight.promise;
    clearPoll(e);
    const controller = new AbortController(), started = now();
    const flight = { controller };
    const valid = () => active(e) && e.flight === flight;
    e.flight = flight;
    let timeout, onAbort;
    // A late result can never re-arm a revoked watch. The CLI must terminate
    // the read on abort. Also settle the local wait if a transport ignores abort.
    const cancelled = new Promise((_, reject) => {
      onAbort = () => reject(fail('MACHINE_TIMEOUT'));
      controller.signal.addEventListener('abort', onAbort, { once: true });
    });
    timeout = setTimer(() => controller.abort(), TIMEOUT);
    timeout?.unref?.();
    const read = Promise.resolve().then(() => {
      if (!valid() || controller.signal.aborted) throw fail('MACHINE_CANCELLED');
      return snapshot({ machine: e.machine, session: e.session, binding: e.binding }, { signal: controller.signal });
    });
    flight.promise = Promise.race([read, cancelled]).then(response => {
      if (!valid()) return;
      const batch = reconcile(e, response);
      e.lastSuccessAt = now(); e.failures = 0; e.state = 'online';
      if (batch) {
        // Delivery errors are not transport failures. The checkpoint already
        // advanced; never deliver twice or leak the notifier's diagnostics.
        try { Promise.resolve(onChanges(batch)).catch(() => {}); } catch { /* notifier unavailable */ }
      }
    }).catch(error => {
      if (!valid()) return;
      if (['MACHINE_NOT_FOUND', 'MACHINE_BINDING_CHANGED'].includes(error?.code)) return remove(e.machine);
      e.state = failure(error?.code);
      e.failures = Math.min(e.failures + 1, 16);
    }).finally(() => {
      clearTimer(timeout);
      controller.signal.removeEventListener('abort', onAbort);
      if (!valid()) return;
      e.flight = null; e.finished = now(); e.elapsed = Math.max(0, e.finished - started);
      const wait = e.failures
        ? Math.max(e.elapsed * 5, Math.min(MAX_BACKOFF, BACKGROUND * 2 ** (e.failures - 1)))
        : e.dirty ? Math.max(MIN_HINT, e.elapsed * 5) : normalDelay(e);
      e.dirty = false;
      schedule(e, wait);
    }).then(() => status(e.machine));
    return flight.promise;
  }
  function set({ machine, session, binding, label: machineLabel, enabled, foreground } = {}) {
    if (closed) return view(null, machine);
    if (!validText(machine) || machine === 'local' || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(machine) ||
        typeof enabled !== 'boolean') throw fail('MACHINE_TARGET_INVALID');
    if (!enabled) return remove(machine);
    if (!validText(session) || !validText(binding)) throw fail('MACHINE_TARGET_INVALID');
    let e = entries.get(machine);
    if (e && (session !== e.session || binding !== e.binding)) { remove(machine); e = null; }
    if (!e) {
      e = { machine, session, binding, label: label(machineLabel), foreground: foreground === true,
        timer: null, nextPollAt: null, flight: null, lastSuccessAt: null, baseline: new Map(),
        finished: null, elapsed: 0, dirty: false, working: false, streaming: false, failures: 0, state: 'starting' };
      entries.set(machine, e); schedule(e, 0);
    } else {
      if (machineLabel !== undefined) e.label = label(machineLabel);
      if (typeof foreground === 'boolean' && e.foreground !== foreground) {
        e.foreground = foreground;
        if (e.state === 'online' && !e.flight && e.finished !== null)
          schedule(e, Math.max(0, e.finished + normalDelay(e) - now()));
      }
    }
    return view(e);
  }
  function refresh(machine) {
    const e = entries.get(machine);
    return e ? run(e) : Promise.resolve(status(machine));
  }
  function hint(machine) {
    const e = entries.get(machine);
    if (!e || stopped(e.state) || e.failures) return;
    if (e.flight) { e.dirty = true; return; }
    const at = e.finished === null ? now() : e.finished + Math.max(MIN_HINT, e.elapsed * 5);
    if (e.nextPollAt === null || e.nextPollAt > Math.max(now(), at)) schedule(e, Math.max(0, at - now()));
  }
  function streaming(machine, enabled) {
    const e = entries.get(machine);
    if (!e || typeof enabled !== 'boolean' || e.streaming === enabled) return;
    e.streaming = enabled;
    // A verified, healthy subscription supplies fast hints; a slow independent
    // snapshot is still needed to reconcile quietly lost events. Keep the same
    // baseline across transport changes. Never resume an authentication stop.
    if (e.state === 'online' && !e.flight && e.finished !== null)
      schedule(e, Math.max(0, e.finished + normalDelay(e) - now()));
  }
  function pause(machine, code) {
    const e = entries.get(machine), state = failure(code);
    if (e && stopped(state)) { e.state = state; clearPoll(e); stopFlight(e); }
    return status(machine);
  }
  function close() {
    closed = true;
    for (const machine of entries.keys()) remove(machine);
  }
  return { set, status, refresh, hint, streaming, pause, remove, close };
}
module.exports = { createRemoteWatch };

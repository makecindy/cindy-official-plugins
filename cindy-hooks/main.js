'use strict';

// All records passed to the worker are v1 Hook packets. Directory titles stay in the UI.
const channel = new BroadcastChannel('cindy-hooks');
const cache = new Map();
const unknown = Object.freeze({ state: 'unknown', turnId: null });
const config = { configPath: '', interval: 15 };
let selected = null;
// Remember only that a native selection existed. After restart its identity
// cannot be confirmed until the host publishes another switch.
let selectionStatus = localStorage.getItem('native-selection-observed') ? 'stale' : 'unknown';
let poller;
let rows = [];
let coverage = '正在发现设备';
let samplingMessage = { key: 'discovering' };
let deliveryMessage = { key: 'awaitingDelivery' };
let seq = 0;
let bootDropped = 0;
let subscriberUntil = 0;
let published = 0;
let delivered = 0;
let observed = 0;
let droppedObservations = 0;
let hostMissed = 0;
let lastHarnessEvent = null;
let observedRemote = 0;
let lastRemoteSample = null;
let high = Number(localStorage.getItem('revision-high')) || 0;
let discontinuity = high > 0;
let selectionSeq = Number(localStorage.getItem('selection-seq')) || 0;
let outbox = [];
let sending = false;
let retryDelay = 0;
let retryTimer;
let configGeneration = 0;
let fileStatus = null;
let lastFileCheck = 0;
const bootEvents = [];

function view() {
  if (Date.now() <= subscriberUntil) channel.postMessage({
    type: 'view', selectedLabel: rows.find(row => row.id === selected)?.title, selected, selectionStatus, interval: config.interval,
    observed, droppedObservations, hostMissed, lastEventName: lastHarnessEvent?.event,
    configPath: config.configPath, fileStatus, samplingMessage, deliveryMessage, state: cache.get(selected)?.state ?? 'unknown'
  });
}

function snapshot(id) {
  let row = cache.get(id);
  if (!row) {
    row = remember(id, unknown);
  }
  return { v: 1, hook_event_name: 'TaskStateChanged', kind: 'snapshot',
    session_id: id, revision: row.revision, turnId: row.turnId, state: row.state };
}

function remember(id, value, minimumRevision = 1) {
  const old = cache.get(id);
  const revision = Math.max(minimumRevision, old ? old.revision + 1 : (discontinuity ? high + 1 : 1));
  if (revision > high) {
    localStorage.setItem('revision-high', String(revision));
    high = revision;
  }
  const row = { ...old, state: value.state, turnId: value.turnId, revision, time: old?.time ?? 0 };
  cache.delete(id);
  cache.set(id, row);
  if (cache.size > 256) {
    const victim = [...cache.keys()].find(key => key !== selected);
    cache.delete(victim);
    discontinuity = true;
  }
  return row;
}

function selectionPacket() {
  const body = selected === null ? { v: 1, kind: 'snapshot', session_id: null } : snapshot(selected);
  if (selectionStatus === 'stale' || selectionStatus === 'unknown') body.selectionStatus = selectionStatus;
  localStorage.setItem('selection-seq', String(++selectionSeq));
  return { ...body, hook_event_name: 'SelectedSessionChanged', selectionSeq };
}

function resync() {
  droppedObservations += outbox.filter(p => p.kind === 'observation').length;
  outbox = [];
  outbox.push(selectionPacket());
  for (const id of cache.keys()) outbox.push(snapshot(id));
}

function emit(packet) {
  if (outbox.length >= 272) resync();
  else outbox.push(packet);
  published++;
  void drain();
}

// A legacy receiver keeps its last selected ID when it cannot express a
// withdrawal. Journal IDs at dispatch time: a queued switch may be discarded
// by resync, and a partially failed switch may have reached only some commands.
async function deliverPacket(configPath, packet, outcome) {
  async function dispatch(event, audience) {
    const response = await cindy.node.request({ method: 'dispatch', timeoutMs: 30000,
      params: { configPath, event, audience } });
    const result = response.result;
    if (!response.ok || (!result?.ok && !(result?.failed > 0))) {
      throw new Error(result?.code ?? response.errorCode ?? 'HOOK_FAILED');
    }
    if (result.failed) {
      outcome.failed += result.failed;
      outcome.reason ??= result.code;
    }
    outcome.delivered += result.delivered;
    return result;
  }
  if (packet.kind === 'observation') return dispatch(packet);
  // A hooks.json may appear at the default path between notifications.
  // Journal it even while the bundled receiver is the only subscriber.
  const resolved = fileStatus?.configPath || configPath;
  const key = 'v1-foreground:' + (fileStatus?.platform === 'win32' ? resolved.toLowerCase() : resolved);
  const candidates = new Map(JSON.parse(localStorage.getItem(key) || '[]'));
  const saveCandidates = () => localStorage.setItem(key, JSON.stringify([...candidates]));
  const id = packet.session_id;
  const previous = candidates.get(id);
  if (packet.hook_event_name === 'TaskStateChanged') {
    if (previous && !previous.withdrawn && packet.revision > previous.revision) {
      previous.revision = packet.revision;
      saveCandidates();
    }
    return dispatch(packet, previous?.withdrawn ? 'unheld' : undefined);
  }

  if (packet.selectionStatus) {
    await dispatch(packet); // Worker admits only opt-in selection hooks.
    for (const [oldId, row] of candidates) {
      if (row.withdrawn) continue;
      // Equal-revision snapshots are ignored by the historical receiver.
      const revision = row.revision + 1;
      row.withdrawRevision = revision;
      saveCandidates(); // A timeout can lose the receipt after the child consumed its input.
      const receipt = await dispatch({ v: 1, hook_event_name: 'TaskStateChanged',
        kind: 'snapshot', session_id: oldId, revision, turnId: null, state: 'unknown' }, 'legacy-foreground');
      row.withdrawn = true;
      if (!receipt.delivered && !receipt.failed) delete row.withdrawRevision;
      saveCandidates();
    }
    return;
  }

  function latest(oldId, row) {
    const current = snapshot(oldId);
    if (!row.withdrawRevision || current.revision > row.withdrawRevision) return { event: current, bumped: false };
    remember(oldId, current, row.withdrawRevision + 1);
    return { event: snapshot(oldId), bumped: true };
  }
  let selectedRepair;
  if (previous?.withdrawn || previous?.withdrawRevision) {
    selectedRepair = latest(id, previous);
    packet = { ...selectedRepair.event, hook_event_name: 'SelectedSessionChanged', selectionSeq: packet.selectionSeq };
  }
  if (id !== null) {
    // Record the potential recipient even if the IPC receipt is lost.
    candidates.set(id, { revision: packet.revision, withdrawn: false });
    saveCandidates();
  }
  await dispatch(packet);
  if (selectedRepair?.bumped) {
    // The strict receiver just accepted this revision with its selection.
    // Synchronize independent task subscriptions before the next change.
    await dispatch(selectedRepair.event, 'unheld');
  }
  for (const [oldId, row] of candidates) {
    if ((row.withdrawn || row.withdrawRevision) && oldId !== id) {
      // The new foreground has arrived. Reconcile the old task without
      // replaying its held actions, even when the new selection is empty.
      const repair = latest(oldId, row);
      await dispatch(repair.event, repair.bumped ? undefined : 'legacy-foreground');
    }
  }
  candidates.clear();
  if (id !== null) candidates.set(id, { revision: packet.revision, withdrawn: false });
  saveCandidates();
}

async function drain() {
  if (sending || retryTimer || !outbox.length) return;
  sending = true;
  while (outbox.length) {
    const packet = outbox.shift();
    const generation = configGeneration;
    try {
      const outcome = { delivered: 0, failed: 0 };
      await deliverPacket(config.configPath, packet, outcome);
      if (generation === configGeneration) {
        retryDelay = 0;
        if (outcome.delivered > 0) delivered++;
        if (outcome.failed) {
          if (packet.kind === 'observation' && !outcome.delivered) droppedObservations++;
          deliveryMessage = { key: 'commandFailed', values: { count: outcome.failed, reason: outcome.reason } };
        } else if (outcome.delivered > 0) {
          deliveryMessage = { key: 'delivered', values: { count: delivered } };
        } else {
          deliveryMessage = { key: 'unmatched', values: { count: delivered } };
        }
      }
    } catch (error) {
      if (generation !== configGeneration) continue;
      const reason = String(error.message).slice(0, 100);
      if (packet.kind === 'observation') {
        droppedObservations++;
        deliveryMessage = { key: 'observationFailed', values: { reason } };
        continue;
      }
      deliveryMessage = { key: 'snapshotFailed', values: { reason } };
      resync();
      retryDelay = Math.min(60000, retryDelay ? retryDelay * 2 : 2000);
      retryTimer = setTimeout(() => { retryTimer = null; void drain(); }, retryDelay);
      break;
    }
  }
  sending = false;
  view();
}

function select(id, status) {
  poller?.invalidate(selected);
  poller?.invalidate(id);
  selected = id;
  selectionStatus = status;
  emit(selectionPacket());
  view();
}

// A local runtime sample may be the only record that links a generation to a
// start time. Keep that evidence with the cached session, outside v1 packets.
function localTurnValue(state, generation, startedAtMs) {
  if (!state || state === 'unknown') return unknown;
  const gen = Number.isSafeInteger(generation) && generation >= 0 ? generation : null;
  const date = Number.isFinite(startedAtMs) ? new Date(startedAtMs) : null;
  const start = date && Number.isFinite(date.getTime()) ? date.getTime() : null;
  if (gen === null && start === null) return unknown;
  return { state, turnId: gen === null ? date.toISOString() : String(gen), turn: { gen, start } };
}

function compareTurns(prior, next) {
  if (!prior || !next) return 'unlinked';
  const times = prior.start !== null && next.start !== null;
  const generations = prior.gen !== null && next.gen !== null;
  if (times && next.start !== prior.start) return next.start > prior.start ? 'new' : 'older';
  // Generation counters can reset when the agent is rebuilt.
  if (generations && next.gen !== prior.gen) return 'new';
  return times || generations ? 'same' : 'unlinked';
}

function transition(before, after, relation) {
  if (relation === 'new' && after === 'running') return 'start';
  if (relation !== 'same' || before === after) return null;
  if (after === 'running' && ['waiting_answer', 'waiting_authorization'].includes(before)) return 'resume';
  const changes = { waiting_answer: 'wait_answer', waiting_authorization: 'wait_authorization',
    completed: 'complete', cancelled: 'cancel', failed: 'fail' };
  return changes[after] ?? null;
}

function apply(id, value, eventTime = null, canReportChange = false) {
  const prev = cache.get(id);
  if (eventTime !== null && prev && prev.time > eventTime) return;
  const prior = prev?.lastTurn;
  const next = value.turn;
  const highGen = prev?.highGen ?? -1;
  const lastTimed = prev?.lastTimedTurn;
  if (next && lastTimed && next.start !== null) {
    if (next.start < lastTimed.start) return;
    if (prior.start === null && next.start === lastTimed.start &&
        (next.gen === null || next.gen === lastTimed.gen)) return;
  }
  if (next && next.start === null) {
    if (eventTime !== null && lastTimed && eventTime < lastTimed.start) return;
    // A generation from the previous counter cycle can arrive late. Wait for
    // a start time to distinguish it from a reset or a later reused number.
    if (next.gen !== prior?.gen && next.gen <= highGen) return;
  }
  const relation = compareTurns(prior, next);
  if (relation === 'older') return;
  if (relation === 'same') {
    next.gen ??= prior.gen;
    next.start ??= prior.start;
    value.turnId = prior.id;
  } else if (next && next.gen !== null && next.gen <= highGen) {
    // Snapshot revisions already increase per session. Their separate ID
    // namespace cannot collide with a host generation or an ISO start time.
    value.turnId = 'turn-' + (prev.revision + 1);
  }
  const sameView = prev?.turnId === value.turnId && prev.state === value.state;
  // Keep the native transition cursor independent of the sampled view. Seed it
  // with the first known snapshot; a gap or loss of identity breaks continuity.
  const confirmed = relation === 'unlinked' ? null : prev?.confirmed;
  const fromConfirmed = compareTurns(confirmed?.turn, value.turn);
  if (canReportChange && fromConfirmed === 'same' && !sameView &&
      (relation === 'new' || confirmed.state === value.state)) {
    // The poll already advanced to another turn, or the host repeated the
    // previous state while a new state of the same turn awaits confirmation.
    return;
  }
  const change = canReportChange && transition(confirmed?.state, value.state, fromConfirmed);
  const row = sameView && !change ? prev : remember(id, value);
  if (next) {
    row.lastTurn = { ...next, id: value.turnId };
    if (next.gen !== null) row.highGen = Math.max(highGen, next.gen);
    if (next.start !== null) row.lastTimedTurn = row.lastTurn;
  }
  if (!value.turn) row.confirmed = null;
  else if (canReportChange || !confirmed) row.confirmed = { state: value.state, turn: value.turn };
  else if (fromConfirmed === 'same') confirmed.turn = value.turn;
  if (eventTime !== null) row.time = eventTime;
  if (sameView && !change) return;
  const packet = snapshot(id);
  if (change) Object.assign(packet, { kind: 'change', change });
  emit(packet);
  if (id === selected) view();
}

function localValue(raw) {
  const a = raw?.activity;
  if (!a || ['archived','deleted'].includes(raw.status) ||
      ['archived','deleted'].includes(a.recordStatus)) return unknown;
  const phase = a.phase;
  let state = { running: 'running', completed: 'completed', error: 'failed', cancelled: 'cancelled' }[phase];
  if (phase === 'running' && a.currentTurnActive === false) state = null;
  if (phase === 'needs-interaction') state = {
    ask_user_question: 'waiting_answer', permission: 'waiting_authorization'
  }[a.interactionKind];
  return localTurnValue(state, a.turnGeneration, a.startedAtMs);
}

function handleEvent(msg) {
  if (!Number.isSafeInteger(msg.seq) || msg.seq <= seq) return;
  const gap = bootDropped > 0 || msg.dropped > 0 || (seq > 0 && msg.seq !== seq + 1);
  const previousSeq = seq;
  seq = msg.seq;
  const id = msg.data?.sessionId;
  if (gap) {
    hostMissed += Math.max(bootDropped, msg.dropped || 0, previousSeq ? seq - previousSeq - 1 : 0);
    bootDropped = 0;
    // Withdraw the foreground before any cached or newly sampled task can
    // appear completed at a receiver that still follows the previous ID.
    select(null, selectionStatus === 'selected' ? 'stale' : selectionStatus);
    for (const key of [...cache.keys()]) {
      poller.invalidate(key);
      apply(key, unknown);
    }
    poller.refresh();
    view();
  }
  if (msg.name === 'did-session-switched' && typeof id === 'string' && id.length) {
    localStorage.setItem('native-selection-observed', '1');
    select(id, 'selected');
    poller.refresh();
  } else if (msg.name === 'did-task-state-changed' && typeof id === 'string' && id.length) {
    poller.invalidate(id);
    const time = msg.data.state?.changedAtMs;
    apply(id, localValue(msg.data.state), Number.isFinite(time) ? time : null, !gap);
  }
  const packet = globalThis.harnessPacket(msg);
  if (!packet) return;
  lastHarnessEvent = packet;
  observed++;
  // Preserve room for task snapshots when a local command is slow.
  if (outbox.length >= 32) droppedObservations++;
  else emit(packet);
  view();
}

async function call(name, args) {
  const reply = await cindy.host.call('cindy_helper', name, args);
  const part = reply.content?.find(item => item.type === 'text');
  let result;
  try { result = JSON.parse(part?.text); } catch { throw new Error('HOST_TOOL_ERROR'); }
  if (reply.isError && result?.ok !== false) throw new Error('HOST_TOOL_ERROR');
  return result;
}

async function inspectFile(configPath) {
  try {
    const reply = await cindy.node.request({ method: 'config_status', params: { configPath }, timeoutMs: 15000 });
    if (reply.ok && typeof reply.result?.ok === 'boolean') return reply.result;
    throw new Error(reply.errorCode || 'WORKER_UNAVAILABLE');
  } catch (error) {
    return { ok: false, configPath: null, code: error.message || 'WORKER_UNAVAILABLE' };
  }
}

async function checkCurrentFile() {
  const path = config.configPath;
  const generation = configGeneration;
  lastFileCheck = Date.now();
  const status = await inspectFile(path);
  if (generation === configGeneration && path === config.configPath) fileStatus = status;
}

function syncSnapshots() {
  configGeneration++;
  clearTimeout(retryTimer);
  retryTimer = null;
  retryDelay = 0;
  resync();
  void drain();
}

function loadScript(path) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = path;
    script.onload = resolve;
    script.onerror = () => reject(new Error('SCRIPT_LOAD_FAILED'));
    document.head.appendChild(script);
  });
}
const ready = (async () => {
  await Promise.all([loadScript('/poller.js'), loadScript('/harness.js'), loadScript('/panel-messages.js')]);
  const response = await fetch('/kv');
  if (!response.ok) throw new Error('SETTINGS_READ_FAILED');
  const saved = await response.json();
  if (typeof saved.configPath === 'string') config.configPath = saved.configPath;
  await checkCurrentFile();
  if (Number.isInteger(saved.interval) && saved.interval >= 5 && saved.interval <= 120) config.interval = saved.interval;
  poller = new globalThis.HookPoller({
    call, getInterval: () => config.interval * 1000, getSelected: () => selected,
    getState: id => cache.get(id)?.state ?? 'unknown',
    onSample(id, value, localTurn) {
      if (id.includes('::')) {
        observedRemote++;
        if (value.state !== 'unknown') lastRemoteSample = { state: value.state, at: Date.now() };
      }
      apply(id, localTurn ? localTurnValue(value.state, localTurn.generation, localTurn.startedAtMs) : value);
    },
    onList(items, status, counts) {
      rows = items;
      coverage = status;
      samplingMessage = { key: counts.reason ? 'deviceCountsPartial' : 'deviceCounts', values: counts };
      view();
    }
  });
  select(null, selectionStatus);
  for (const event of bootEvents.splice(0)) handleEvent(event);
  poller.start();
})().catch(error => {
  coverage = '启动失败（' + error.message + '）';
  samplingMessage = { key: 'startupFailed', values: { reason: error.message } };
  view();
});

async function save(patch) {
  const next = { ...config, ...patch };
  const response = await fetch('/kv', { method: 'PUT', body: JSON.stringify(next) });
  if (!response.ok) throw new Error('SETTINGS_WRITE_FAILED');
  Object.assign(config, next);
}

async function handlePanel(data) {
  await ready;
  subscriberUntil = Date.now() + 30000;
  if (!poller) return view();
  if (data.type === 'read' && Date.now() - lastFileCheck >= 10000) await checkCurrentFile();
  if (data.type === 'refresh' || data.type === 'reload') {
    await checkCurrentFile();
    if (data.type === 'reload') {
      if (fileStatus.ok) syncSnapshots();
      channel.postMessage({ type: 'setting-result', requestId: data.requestId, ok: fileStatus.ok, code: fileStatus.code });
    }
    poller.refresh();
  }
  if (data.type === 'pick-directory') {
    const language = HookPanelI18n.locale({ locale: data.locale });
    const picked = await cindy.pick({ mode: 'directory', title: HookPanelI18n.format(language, 'pickerTitle'), deposit: false });
    if (!picked?.ok) throw new Error(picked?.errorCode || 'PICK_FAILED');
    const dir = picked.path;
    if (typeof dir !== 'string' || !dir) throw new Error('PICK_FAILED');
    const sep = /^[A-Za-z]:/.test(dir) ? String.fromCharCode(92) : '/';
    const path = dir.endsWith(sep) || dir.endsWith('/') ? dir + 'hooks.json' : dir + sep + 'hooks.json';
    channel.postMessage({ type: 'setting-result', requestId: data.requestId, ok: true, picked: path });
  }
  if (data.type === 'configure') {
    if (typeof data.configPath !== 'string' || !Number.isInteger(data.interval) || data.interval < 5 || data.interval > 120) {
      throw new Error('INVALID_SETTINGS');
    }
    const configPath = data.configPath.trim();
    const next = await inspectFile(configPath);
    if (!next.ok) throw new Error(next.code || 'CONFIG_UNAVAILABLE');
    const changed = configPath !== config.configPath;
    await save({ configPath, interval: data.interval });
    fileStatus = next;
    lastFileCheck = Date.now();
    if (changed) syncSnapshots();
    poller.refresh();
    channel.postMessage({ type: 'setting-result', requestId: data.requestId, ok: true });
  }
  view();
}

let panelActions = Promise.resolve();
channel.onmessage = ({ data }) => {
  if (!data || !['read','refresh','reload','configure','pick-directory'].includes(data.type)) return;
  panelActions = panelActions.then(() => handlePanel(data)).catch(error => {
    channel.postMessage({ type: 'setting-result', requestId: data.requestId, ok: false, code: error.message });
    view();
  });
  return panelActions;
};

cindy.onHostMessage(async msg => {
  if (msg.type === 'host-context-changed') {
    channel.postMessage({ type: 'language-changed' });
  } else if (msg.type === 'event') {
    if (poller) handleEvent(msg);
    else {
      if (bootEvents.length === 100) { bootEvents.shift(); bootDropped++; }
      bootEvents.push(msg);
    }
  } else if (msg.type === 'tool-call' && msg.tool === 'hooks_status') {
    await ready;
    if (Date.now() - lastFileCheck >= 10000) await checkCurrentFile();
    await cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result: {
      coverage, taskCount: rows.length, remoteTaskCount: rows.filter(row => row.id.includes('::')).length,
      observedRemote, lastRemoteSample, selected, selectionStatus, state: cache.get(selected)?.state ?? 'unknown',
      observed, droppedObservations, hostMissed, lastHarnessEvent, fileStatus, interval: config.interval,
      delivery: typeof HookPanelI18n === 'undefined' ? '等待首次投递' : HookPanelI18n.format('zh-CN', deliveryMessage.key, deliveryMessage.values),
      pending: outbox.length, published, delivered
    } });
  }
});

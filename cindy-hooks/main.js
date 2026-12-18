'use strict';

// All records passed to the worker are v1 Hook packets. Directory titles stay in the UI.
const channel = new BroadcastChannel('cindy-hooks');
const cache = new Map();
// Restore ordering evidence only when this boot actually observes the task.
const cursorKey = 'local-turn-cursors-v1';
const localCursors = new Map();
const receiverSessions = new Map();
const foregrounds = new Map();
const terminalStates = new Set(['completed', 'cancelled', 'failed']);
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
let high;
let discontinuity;
let selectionSeq;
let producerId;
let v1Ready = false;
let v1Only = false;
let counterStatus = {};
let observationOnly = false;
let recoveryBaseline = false;
let recoveryTimer;
let recoveryAttempt;
let permanentCounterError;
let blockedSelection;
const unavailableHistory = new Set(['COUNTER_RECEIVER_CORRUPT', 'COUNTER_V1_RECEIVER_CORRUPT',
  'COUNTER_CORRUPT', 'COUNTER_NOT_FILE', 'COUNTER_READ_ONLY', 'COUNTER_STORE_UNAVAILABLE']);

function legacyCounter(key) {
  const raw = localStorage.getItem(key);
  if (raw == null) return null;
  const value = Number(raw);
  if (typeof raw !== 'string' || String(value) !== raw || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('COUNTER_INVALID_WEB_STORAGE');
  }
  return value;
}

// null is a local exhaustion marker. It never crosses the command boundary.
function increment(value) {
  return Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER ? value + 1 : null;
}

async function openCounters(confirmRestoredState = false) {
  const params = { configPath: config.configPath, revisionHigh: legacyCounter('revision-high'),
    selectionSeq: legacyCounter('selection-seq'), confirmRestoredState };
  const response = await cindy.node.request({ method: 'counter_open', params, timeoutMs: 30000 });
  if (params.configPath !== config.configPath) throw new Error('COUNTER_CONFIG_CHANGED');
  const ledger = response.result;
  if (!response.ok || !ledger?.ok) throw new Error(ledger?.code || response.errorCode || 'COUNTER_OPEN_FAILED');
  if (!ledger.producerId || !Number.isSafeInteger(ledger.revisionHigh) || ledger.revisionHigh < 0 ||
      !Number.isSafeInteger(ledger.selectionSeq) || ledger.selectionSeq < 0) throw new Error('COUNTER_INVALID_RECEIPT');
  high = ledger.revisionHigh;
  discontinuity = high > 0;
  selectionSeq = ledger.selectionSeq;
  v1Only = ledger.v1Only === true;
  counterStatus = { source: ledger.source };
  localCursors.clear();
  receiverSessions.clear();
  foregrounds.clear();
  v1Ready = Boolean(ledger.v1Ready);
  // Prefer the write-ahead record from the worker over the version-local copy.
  for (const [id, cursor] of v1Only ? [] : JSON.parse(localStorage.getItem(cursorKey) || '[]')) {
    // Only the validated ledger or the receiver itself can attest to its view.
    if (cursor) delete cursor.receiverTerminal;
    localCursors.set(id, cursor);
  }
  for (const [id, cursor] of ledger.cursors ?? []) localCursors.set(id, cursor);
  for (const [id, row] of ledger.receiverSessions) stageReceiver(id, row);
  for (const [key, entries] of ledger.foregrounds ?? []) foregrounds.set(key, new Map(entries));
  if (v1Ready) restoreLegacyForeground(config.configPath, ledger);
  producerId = ledger.producerId;
}

function visibleCounters() {
  const custom = ['custom', 'default'].includes(fileStatus?.source);
  return { ...counterStatus, warning: custom && !(fileStatus.publishedV1 === 'only' && v1Ready)
    ? 'UNOBSERVED_CUSTOM_COUNTERS' : null };
}

function foregroundKey(configPath) {
  const resolved = fileStatus?.configPath || configPath;
  return 'v1-foreground:' + (fileStatus?.platform === 'win32' ? resolved.toLowerCase() : resolved);
}

function restoreLegacyForeground(configPath, evidence) {
  const key = foregroundKey(configPath);
  const rows = foregrounds.get(key) ?? new Map(v1Only ? [] : JSON.parse(localStorage.getItem(key) || '[]'));
  for (const [id, state] of evidence.receiverSessions) {
    const row = rows.get(id);
    if (id === evidence.legacySelected || (row && row.revision < state.revision)) {
      // The receiver knows what actually reached its display. Discard lower,
      // version-local withdrawal reservations before issuing any new snapshot.
      rows.set(id, { revision: Math.max(row?.revision ?? 0, row?.withdrawRevision ?? 0, state.revision),
        withdrawn: false });
    }
  }
  foregrounds.set(key, rows);
}

let outbox = [];
let sending = false;
let retryDelay = 0;
let retryTimer;
let repairTimer;
let selectionNeedsRepair = false;
let lastSelectionDelivery;
// Only commands explicitly skipped by the worker can receive the original change later.
let heldChanges = [];
let configGeneration = 0;
let fileStatus = null;
let lastFileCheck = 0;
const bootEvents = [];

function view() {
  if (Date.now() <= subscriberUntil) channel.postMessage({
    type: 'view', selectedLabel: rows.find(row => row.id === selected)?.title, selected, selectionStatus, interval: config.interval,
    observed, droppedObservations, hostMissed, lastEventName: lastHarnessEvent?.event,
    configPath: config.configPath, fileStatus, samplingMessage, deliveryMessage, counterStatus: visibleCounters(), state: cache.get(selected)?.state ?? 'unknown'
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
  const next = increment(old ? old.revision : discontinuity ? high : 0);
  const revision = next === null || minimumRevision === null ? null : Math.max(minimumRevision, next);
  if (revision > high) {
    if (!v1Only) localStorage.setItem('revision-high', String(revision));
    high = revision;
  }
  const row = { ...old, state: value.state, turnId: value.turnId, revision, time: old?.time ?? null };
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
  selectionSeq = increment(selectionSeq);
  if (!v1Only && selectionSeq !== null) localStorage.setItem('selection-seq', String(selectionSeq));
  return { ...body, hook_event_name: 'SelectedSessionChanged', selectionSeq };
}

function checkCounters(event) {
  if (event.hook_event_name === 'SelectedSessionChanged' && event.selectionSeq === null) {
    throw new Error('SELECTION_SEQ_EXHAUSTED');
  }
  if (event.revision === null) throw new Error('REVISION_EXHAUSTED');
}

function resync() {
  if (observationOnly || recoveryBaseline) return;
  clearTimeout(repairTimer);
  repairTimer = null;
  selectionNeedsRepair = false;
  droppedObservations += outbox.filter(p => p.kind === 'observation').length;
  outbox = [];
  heldChanges = [];
  outbox.push(selectionPacket());
  for (const [id, row] of cache) {
    delete row.needsDeliverySnapshot;
    outbox.push(snapshot(id));
  }
}

// A command can fail after consuming its stdin. Keep live traffic flowing to
// other subscribers and reconcile the uncertain delivery with snapshots only.
function scheduleRepair(packet) {
  if (packet.kind === 'observation') return;
  if (packet.hook_event_name === 'SelectedSessionChanged') selectionNeedsRepair = true;
  else {
    const row = cache.get(packet.session_id);
    if (row) row.needsDeliverySnapshot = true;
  }
  repairTimer ??= setTimeout(repairSubscribers, 2000);
}

function repairSubscribers() {
  if (!repairTimer || retryTimer) return;
  clearTimeout(repairTimer);
  repairTimer = null;
  const repairs = [];
  if (selectionNeedsRepair) repairs.push(selectionPacket());
  selectionNeedsRepair = false;
  for (const [id, row] of cache) {
    if (!row.needsDeliverySnapshot) continue;
    delete row.needsDeliverySnapshot;
    repairs.push(snapshot(id));
  }
  if (outbox.length + repairs.length > 272) resync();
  else outbox.push(...repairs);
  void drain();
}

function emit(packet) {
  if (observationOnly || recoveryBaseline) return;
  if (outbox.length >= 272) resync();
  else outbox.push(packet);
  published++;
  void drain();
}

// A legacy receiver keeps its last selected ID when it cannot express a
// withdrawal. Journal IDs at dispatch time: a queued switch may be discarded
// by resync, and a partially failed switch may have reached only some commands.
async function deliverPacket(configPath, packet, outcome) {
  const generation = configGeneration;
  // If the last switch could not be expressed in v1, the receiver may still
  // display the former foreground. Hold task updates until a switch succeeds.
  if (blockedSelection && packet.hook_event_name === 'TaskStateChanged') throw new Error(blockedSelection);
  checkCounters(packet);
  const key = foregroundKey(configPath);
  function eligibleFor(event) {
    const selection = lastSelectionDelivery;
    if (event.hook_event_name !== 'TaskStateChanged' || selection?.key !== key ||
        selection.id === event.session_id) return;
    const unsafe = new Set();
    for (const [command, ids] of selection.uncertain) {
      if (!ids || ids.has(event.session_id)) unsafe.add(command);
    }
    // An unmatched task command might drive any of the failed selectors' displays.
    // While that matters, only release commands with their own safe selection history.
    if (unsafe.size) return selection.commands.filter(command => !unsafe.has(command));
  }
  let candidates;
  async function dispatch(event, audience, onlyCommands) {
    if (generation !== configGeneration) throw new Error('COUNTER_CONFIG_CHANGED');
    checkCounters(event);
    const cursor = localCursors.get(event.session_id);
    const foreground = candidates && { key, entries: [...candidates] };
    const response = await cindy.node.request({ method: 'dispatch', timeoutMs: 30000,
      params: { configPath, event, audience, onlyCommands, producerId, v1Ready, cursor, foreground, eligibleCommands: eligibleFor(event) } });
    if (generation !== configGeneration) throw new Error('COUNTER_CONFIG_CHANGED');
    const result = response.result;
    if (result?.code === 'COUNTER_SYNC_REQUIRED') throw Object.assign(new Error(result.code), { counters: result });
    if (!response.ok || (!result?.ok && !(result?.failed > 0))) {
      throw new Error(result?.code ?? response.errorCode ?? 'HOOK_FAILED');
    }
    if (result.failed) {
      outcome.failed += result.failed;
      outcome.reason ??= result.code;
    }
    outcome.delivered += result.delivered;
    if (result.deferredCommands?.length) {
      scheduleRepair(event);
      if (event.kind === 'change') {
        if (heldChanges.length === 272) heldChanges.shift();
        heldChanges.push({ key, event, commands: result.deferredCommands });
      }
    }
    return result;
  }
  if (packet.kind === 'observation') return dispatch(packet);
  // A hooks.json may appear at the default path between notifications.
  // Journal it even while the bundled receiver is the only subscriber.
  candidates = foregrounds.get(key);
  if (!candidates) {
    candidates = new Map(v1Only ? [] : JSON.parse(localStorage.getItem(key) || '[]'));
    foregrounds.set(key, candidates);
  }
  const saveCandidates = () => {
    if (!v1Only) localStorage.setItem(key, JSON.stringify([...candidates]));
  };
  const id = packet.session_id;
  const previous = candidates.get(id);
  async function dispatchSelection() {
    let result;
    try {
      result = await dispatch(packet);
      blockedSelection = null;
    } catch (error) {
      // A missing selection receipt may cover several successful child writes.
      lastSelectionDelivery = null;
      throw error;
    }
    // A receiver that missed this switch can still treat an old foreground's
    // next change as visible. Keep the barrier in the page across worker idles.
    // Unknown/stale at startup can refer to a foreground we never observed.
    const prior = lastSelectionDelivery?.key === key ? lastSelectionDelivery : null;
    const uncertain = new Map();
    for (const command of result.failedSelections ?? []) {
      const older = prior?.uncertain.get(command);
      if (packet.selectionStatus || older === null) {
        uncertain.set(command, null);
        continue;
      }
      const ids = new Set(!prior || prior.withdrawal ? candidates.keys() : older);
      if (prior?.id != null) ids.add(prior.id);
      ids.delete(id);
      // A failed repeat of a confirmed B still leaves this subscriber on B.
      if (ids.size) uncertain.set(command, ids.size > 256 ? null : ids);
    }
    lastSelectionDelivery = { key, id, withdrawal: Boolean(packet.selectionStatus), uncertain,
      commands: result.selectionCommands ?? [] };
    // Retry only explicitly unstarted commands, in arrival order, before repair snapshots.
    // Remove their old receipts first: a new attempt can itself lose its acknowledgement.
    const held = heldChanges;
    heldChanges = [];
    for (const item of held) {
      if (item.key !== key || item.event.session_id === id || packet.selectionStatus) continue;
      const eligible = eligibleFor(item.event);
      if (eligible && !item.commands.some(command => eligible.includes(command))) {
        heldChanges.push(item);
        continue;
      }
      const receipt = await dispatch(item.event, undefined, item.commands);
      if (receipt.failed) scheduleRepair(item.event);
    }
    return result;
  }
  if (packet.hook_event_name === 'TaskStateChanged') {
    if (previous && !previous.withdrawn && packet.revision > previous.revision) {
      previous.revision = packet.revision;
      saveCandidates();
    }
    return dispatch(packet, previous?.withdrawn ? 'unheld' : undefined);
  }

  if (packet.selectionStatus) {
    await dispatchSelection(); // Worker admits only opt-in selection hooks.
    for (const [oldId, row] of candidates) {
      if (row.withdrawn && !row.withdrawalPending) continue;
      // Equal-revision snapshots are ignored by the historical receiver.
      const revision = row.withdrawRevision ?? increment(row.revision);
      if (revision === null) throw new Error('REVISION_EXHAUSTED');
      row.withdrawRevision = revision;
      row.withdrawalPending = true;
      saveCandidates(); // A timeout can lose the receipt after the child consumed its input.
      const receipt = await dispatch({ v: 1, hook_event_name: 'TaskStateChanged',
        kind: 'snapshot', session_id: oldId, revision, turnId: null, state: 'unknown' }, 'legacy-foreground');
      row.withdrawn = true;
      row.withdrawalPending = Boolean(receipt.failed);
      if (!receipt.delivered && !receipt.failed) delete row.withdrawRevision;
      saveCandidates();
    }
    return;
  }

  function latest(oldId, row) {
    const current = snapshot(oldId);
    if (!row.withdrawRevision || current.revision > row.withdrawRevision) return { event: current, bumped: false };
    remember(oldId, current, increment(row.withdrawRevision));
    const event = snapshot(oldId);
    checkCounters(event);
    return { event, bumped: true };
  }
  let selectedRepair;
  if (previous?.withdrawn || previous?.withdrawRevision) {
    selectedRepair = latest(id, previous);
    packet = { ...selectedRepair.event, hook_event_name: 'SelectedSessionChanged', selectionSeq: packet.selectionSeq };
  }
  if (id !== null) {
    // Record the potential recipient even if the IPC receipt is lost.
    candidates.delete(id);
    candidates.set(id, { revision: packet.revision, withdrawn: false });
    if (candidates.size > 256) candidates.delete(candidates.keys().next().value);
    saveCandidates();
  }
  const selectionResult = await dispatchSelection();
  if (selectedRepair?.bumped) {
    // The strict receiver just accepted this revision with its selection.
    // Synchronize independent task subscriptions before the next change.
    const receipt = await dispatch(selectedRepair.event, 'unheld');
    if (receipt.failed) scheduleRepair(selectedRepair.event);
  }
  // Legacy commands could still be displaying an earlier foreground. A gap
  // or restart must withdraw each possibility before releasing held states.
  if (lastSelectionDelivery.uncertain.size || selectionResult.legacySelectionUncertain) return;
  for (const [oldId, row] of candidates) {
    if ((row.withdrawn || row.withdrawRevision) && oldId !== id) {
      // The new foreground has arrived. Reconcile the old task without
      // replaying its held actions, even when the new selection is empty.
      const repair = latest(oldId, row);
      const receipt = await dispatch(repair.event, repair.bumped ? undefined : 'legacy-foreground');
      if (receipt.failed) scheduleRepair(repair.event);
    }
  }
  candidates.clear();
  if (id !== null) candidates.set(id, { revision: packet.revision, withdrawn: false });
  saveCandidates();
}

function resumePublishedV1(evidence) {
  v1Ready = true;
  selectionSeq = Math.max(selectionSeq, evidence.selectionSeq);
  high = Math.max(high, evidence.revisionHigh);
  discontinuity = true;
  if (evidence.hasLegacyState) counterStatus.source = 'v1-receiver';
  restoreLegacyForeground(config.configPath, evidence);
  // Pending packets were numbered for the previous registration. Start
  // the newly discovered receiver with fresh current views, never actions.
  const savedRows = new Map(evidence.receiverSessions);
  for (const [id, row] of savedRows) stageReceiver(id, row);
  for (const [id, old] of [...cache]) {
    const row = remember(id, old, increment(high));
    const saved = savedRows.get(id);
    if (row.receiverTerminal && row.state !== 'unknown') {
      Object.assign(row, row.receiverTerminal);
    } else if (typeof saved?.turnId === 'string' && row.lastTurn?.start != null &&
        saved.turnId === new Date(row.lastTurn.start).toJSON()) {
      row.lastTurn.id = row.turnId = saved.turnId;
      if (terminalStates.has(saved.state)) {
        row.lastTurn.terminal = row.state = saved.state;
        row.confirmed = { state: saved.state, id: saved.turnId };
      }
      saveCursor(id, row);
    }
  }
  resync();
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
        if (!permanentCounterError) delete counterStatus.error;
        if (outcome.delivered > 0) delivered++;
        if (outcome.failed) {
          scheduleRepair(packet);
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
      if (error.counters) {
        resumePublishedV1(error.counters);
        continue;
      }
      const reason = String(error.message).slice(0, 100);
      if (v1Only && unavailableHistory.has(reason)) {
        pauseDelivery(reason);
        break;
      }
      if (reason.startsWith('COUNTER_')) counterStatus.error = reason;
      if (['REVISION_EXHAUSTED', 'SELECTION_SEQ_EXHAUSTED', 'COUNTER_PRODUCER_STALE'].includes(reason)) {
        permanentCounterError = reason;
        if (packet.hook_event_name === 'SelectedSessionChanged') blockedSelection = reason;
        continue;
      }
      if (packet.kind === 'observation') {
        droppedObservations++;
        deliveryMessage = { key: 'observationFailed', values: { reason } };
        continue;
      }
      deliveryMessage = { key: 'snapshotFailed', values: { reason } };
      retryDelay = Math.min(60000, retryDelay ? retryDelay * 2 : 2000);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        resync(); // Include changes of state or selection during the outage.
        void drain();
      }, retryDelay);
      break;
    }
  }
  sending = false;
  if (permanentCounterError) {
    counterStatus.error = permanentCounterError;
    deliveryMessage = { key: 'counterStopped', values: { reason: permanentCounterError } };
  }
  view();
}

function select(id, status) {
  poller?.invalidate(selected);
  poller?.invalidate(id);
  // A large peer inventory can have withdrawals still awaiting the next page.
  if (id?.includes('::') && poller?.unavailableRows?.has(id)) apply(id, unknown);
  selected = id;
  selectionStatus = status;
  if (!observationOnly && !recoveryBaseline) emit(selectionPacket());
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
  if (generations && next.gen !== prior.gen) return next.gen > prior.gen ? 'new' : 'older';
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

function saveCursor(id, row) {
  if (id.includes('::') || !row.lastTurn) return;
  const { lastTurn, lastTimedTurn, maxStart, rollbackGen, highGen, confirmed, time, eventCursor } = row;
  const cursor = { lastTurn, lastTimedTurn, maxStart, rollbackGen, highGen, confirmed, time, eventCursor,
    receiverTerminal: row.receiverTerminal };
  if (JSON.stringify(localCursors.get(id)) === JSON.stringify(cursor)) return;
  localCursors.delete(id);
  localCursors.set(id, cursor);
  if (localCursors.size > 256) localCursors.delete(localCursors.keys().next().value);
  // Persist before enqueueing a change: after a lost receipt a consumer may
  // already have performed its action. Recovery uses snapshots.
  if (!v1Only) localStorage.setItem(cursorKey, JSON.stringify([...localCursors]));
}

function stageReceiver(id, saved) {
  receiverSessions.set(id, saved);
  const cursor = localCursors.get(id);
  const prior = cursor?.lastTurn;
  const start = Date.parse(saved.turnId);
  if (prior?.start !== null || prior.terminal || !terminalStates.has(saved.state) ||
      !Number.isFinite(start) || new Date(start).toISOString() !== saved.turnId ||
      cursor.lastTimedTurn?.start === start) return;
  // The receiver knows a terminal timestamp. The old page knows a generation.
  // Keep those independent until a host sample actually relates them.
  const terminal = { state: saved.state, turnId: saved.turnId };
  const row = cache.get(id);
  if (row?.lastTurn) row.receiverTerminal = terminal;
  saveCursor(id, { ...cursor, receiverTerminal: terminal });
}

function apply(id, value, eventTime = null, canReportChange = false, eventSeq = null) {
  if (observationOnly) {
    // Preview rows never acquire protocol counters or enter the durable turn journal.
    cache.delete(id);
    cache.set(id, { state: value.state, turnId: value.turnId });
    if (cache.size > 256) cache.delete([...cache.keys()].find(key => key !== selected));
    if (id === selected) view();
    return;
  }
  if (recoveryBaseline) canReportChange = false;
  const prev = cache.get(id);
  let cursor = prev?.lastTurn ? prev : localCursors.get(id);
  const next = value.turn;
  const saved = receiverSessions.get(id);
  // On a v1-only recovery this receiver is the authoritative history for
  // the task. Its public turn ID can be either a generation or an ISO time.
  const terminal = v1Only && !cursor?.lastTurn && terminalStates.has(saved?.state) ? saved : null;
  const savedTime = terminal ? Date.parse(terminal.turnId) : NaN;
  const dated = Number.isFinite(savedTime) && new Date(savedTime).toISOString() === terminal.turnId;
  if (terminal && next) {
    const gen = Number(terminal.turnId);
    const numbered = Number.isSafeInteger(gen) && gen >= 0 && String(gen) === terminal.turnId;
    if (numbered || (dated && next.start !== null)) {
      cursor = { lastTurn: { id: terminal.turnId, gen: numbered ? gen : null, start: dated ? savedTime : null,
        terminal: terminal.state }, highGen: numbered ? gen : -1, confirmed: { id: terminal.turnId, state: terminal.state } };
    }
  }
  if (!cursor?.lastTurn && next?.start === null && (saved?.terminalObserved || dated)) {
    // The old receiver and its last native notification agree on the terminal.
    // Start a separate generation-only cursor for the first weak observation.
    cursor = { lastTurn: { ...next, id: value.turnId }, highGen: next.gen,
      receiverTerminal: { state: saved.state, turnId: saved.turnId } };
    saveCursor(id, cursor);
  }
  // A receiver may know the old public timestamp ID while the current sample
  // supplies both a generation and the same start time. Link only on evidence.
  const pending = cursor?.receiverTerminal;
  const oldReceiver = pending ?? saved;
  if (pending && next && (next.gen === cursor.lastTurn.gen || next.gen === null)) {
    const start = Date.parse(pending.turnId);
    // Repeated observations of only one half cannot reopen the receiver's last
    // known turn or establish that the two identifiers describe the same turn.
    if (next.start === null || (next.start === start && next.gen === null)) {
      if (prev?.turnId !== pending.turnId || prev.state !== pending.state) {
        remember(id, pending);
        emit(snapshot(id));
        if (id === selected) view();
      }
      return;
    }
    if (next.start < start) return;
    if (next.start > start) {
      // A genuinely later timestamp establishes a new turn even when the
      // generation on the old page was reused.
      cursor = { ...cursor, lastTurn: { gen: null, start, id: pending.turnId, terminal: pending.state },
        confirmed: { id: pending.turnId, state: pending.state } };
    }
  }
  if (next && oldReceiver) {
    const prior = cursor?.lastTurn;
    // The old page may have saved only the generation. A sample containing
    // both fields can link that cursor to the receiver's exact timestamp.
    // A timestamp already retired by a later generation cannot make that link.
    const retiredStart = prior?.start === null && next.start !== null &&
      cursor.lastTimedTurn?.start === next.start;
    const compatible = !prior || (!retiredStart && compareTurns(prior, next) === 'same');
    const observedStart = next.start ?? prior?.start;
    if (compatible && typeof oldReceiver.turnId === 'string' &&
        observedStart != null && oldReceiver.turnId === new Date(observedStart).toJSON()) {
      value.turnId = oldReceiver.turnId;
      // A restarted older page may already have sampled running and saved
      // that lower cursor while its receiver retained this terminal.
      if (!prior?.terminal && terminalStates.has(oldReceiver.state)) {
        cursor = { ...cursor,
          lastTurn: { ...prior, ...next, start: observedStart, gen: next.gen ?? prior?.gen ?? null,
            id: value.turnId, terminal: oldReceiver.state },
          highGen: Math.max(cursor?.highGen ?? -1, next.gen ?? -1),
          confirmed: { id: value.turnId, state: oldReceiver.state },
        };
      }
    }
    // With a blank Web cache and no corroborating notification, accept the
    // live baseline but retain the timestamp for a later identifying sample.
    if (next.start !== null || (prior && compareTurns(prior, next) !== 'same')) receiverSessions.delete(id);
  }
  const prior = cursor?.lastTurn;
  const highGen = cursor?.highGen ?? -1;
  const lastTimed = cursor?.lastTimedTurn;
  // Some local runtimes refresh startedAt when an interaction returns.
  // The maximum start observed on a confirmed resume bounds older start
  // readings of the same generation. A later start after its terminal can
  // still identify a reused counter; a new generation is judged separately.
  let latestResumeStart = prior?.latestResumeStart;
  if (!id.includes('::') && prior?.start != null && next?.start != null && next.start !== prior.start &&
      (next.gen === null || next.gen === prior.gen)) {
    const before = prev?.lastTurn ? prev.state : cursor.confirmed?.state;
    if (!prior.terminal && next.gen !== null && value.state === 'running' && next.start > prior.start &&
        ['waiting_answer', 'waiting_authorization'].includes(before)) {
      latestResumeStart = Math.max(latestResumeStart ?? next.start, next.start);
    }
    if (next.start === latestResumeStart ||
        (next.gen !== null && next.start > prior.start && next.start <= latestResumeStart)) next.start = prior.start;
  }
  // A never-before-used increasing generation can establish a new clock
  // baseline. A reused generation needs a start later than the old timeline.
  const freshGeneration = prior && prior.gen !== null && next?.gen != null && next.gen > highGen;
  let relation = compareTurns(prior, next);
  const anchoredReset = prior?.start === null && next?.start != null && next.gen !== null &&
    next.gen !== prior.gen && next.start > (cursor.maxStart ?? cursor.time ?? -Infinity);
  if (freshGeneration || anchoredReset) relation = 'new';
  if (relation === 'older') return;
  if (next?.start != null && lastTimed && !freshGeneration) {
    const fillingStart = prior.start === null && next.gen !== null && next.gen === prior.gen;
    if (!fillingStart && next.start < lastTimed.start) return;
    if (relation === 'new' && (next.gen === null || next.gen <= cursor.rollbackGen) &&
        next.start <= cursor.maxStart && next.start !== prior.start) return;
    if (prior.start === null && next.start === lastTimed.start &&
        (next.gen === null || next.gen === lastTimed.gen)) return;
  }
  if (next && next.start === null && next.gen !== prior?.gen && next.gen <= highGen) return;
  if (eventTime !== null && relation !== 'new' && cursor?.time != null && eventTime < cursor.time) return;
  if (relation === 'same') {
    next.gen ??= prior.gen;
    next.start ??= prior.start;
    value.turnId = prior.id;
    // A gap can correct which terminal outcome was reached. Accept that
    // newly observed outcome as a baseline while keeping the turn closed.
    const terminalCorrection = prev?.state === 'unknown' && !cursor.confirmed && terminalStates.has(value.state);
    if (prior.terminal && value.state !== prior.terminal && !terminalCorrection) {
      if (!pending && prev?.turnId === prior.id && prev.state === prior.terminal) return;
      value.state = prior.terminal;
      canReportChange = false;
      eventTime = null;
    }
  } else if (next && next.gen !== null && next.gen <= highGen) {
    value.turnId = 'turn-' + increment(prev ? prev.revision : high);
  }

  // Sequence numbers may restart with the host. Only compare a sequence
  // within the same identifiable turn and event timestamp.
  const lastEvent = cursor?.eventCursor;
  let replay = false;
  if (canReportChange && lastEvent?.id === value.turnId && lastEvent.time === eventTime) {
    if (eventTime !== null && eventSeq < lastEvent.seq) return;
    replay = value.state === lastEvent.state && (eventTime !== null || eventSeq === lastEvent.seq);
    if (replay) {
      // While continuously observing, keep a newer sampled view. After a
      // gap/restart this replay can align a stale baseline without an action.
      if (prev?.nativeContinuous) return;
      canReportChange = false;
    }
  }

  const sameView = prev?.turnId === value.turnId && prev.state === value.state;
  const confirmed = relation === 'unlinked' ? null : cursor?.confirmed;
  // The public ID stays stable as a partial generation/start is filled in.
  const fromConfirmed = !confirmed ? 'unlinked' : confirmed.id === value.turnId ? 'same' : 'new';
  if (canReportChange && fromConfirmed === 'same' && !sameView && prev?.lastTurn &&
      (relation === 'new' || confirmed.state === value.state)) return;
  const change = canReportChange && transition(confirmed?.state, value.state, fromConfirmed);
  const row = sameView && !change ? prev : remember(id, value);
  if (pending && !next) row.receiverTerminal = pending;
  else if (next) delete row.receiverTerminal;
  if (cursor && !row.lastTurn) {
    Object.assign(row, { lastTurn: prior, lastTimedTurn: lastTimed, highGen,
      maxStart: cursor.maxStart, rollbackGen: cursor.rollbackGen, time: cursor.time, eventCursor: lastEvent });
  }
  if (next) {
    row.lastTurn = { ...next, id: value.turnId };
    if (relation === 'same' && latestResumeStart != null) row.lastTurn.latestResumeStart = latestResumeStart;
    if (terminalStates.has(value.state)) row.lastTurn.terminal = value.state;
    if (next.gen !== null) row.highGen = Math.max(highGen, next.gen);
    if (next.start !== null) {
      if (lastTimed && next.start < lastTimed.start) row.rollbackGen = highGen;
      row.lastTimedTurn = row.lastTurn;
      row.maxStart = Math.max(cursor?.maxStart ?? next.start, next.start);
    }
  }
  if (!next) row.confirmed = null;
  else if (canReportChange || replay || !confirmed) row.confirmed = { state: value.state, id: value.turnId };
  else row.confirmed = confirmed;
  if (!next) row.nativeContinuous = false;
  else if (canReportChange || replay) row.nativeContinuous = true;
  if (canReportChange && next) row.eventCursor = { id: value.turnId, state: value.state, seq: eventSeq, time: eventTime };
  if (relation === 'new' || eventTime !== null) row.time = eventTime;
  saveCursor(id, row);
  if (sameView && !change && !(pending && next)) return;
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
  } else if (msg.name === 'did-task-state-changed' && typeof id === 'string' && id.length && !id.includes('::')) {
    poller.invalidate(id);
    const time = msg.data.state?.changedAtMs;
    apply(id, localValue(msg.data.state), Number.isFinite(time) ? time : null, !gap, msg.seq);
  }
  const packet = globalThis.harnessPacket(msg);
  if (!packet) return;
  lastHarnessEvent = packet;
  observed++;
  // Preserve room for task snapshots when a local command is slow.
  if (observationOnly || recoveryBaseline || outbox.length >= 32) droppedObservations++;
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
  if (generation !== configGeneration || path !== config.configPath) return;
  fileStatus = status;
  if (v1Only && !observationOnly && status.publishedV1 !== 'only') pauseDelivery('COUNTER_RECEIVER_CORRUPT');
}

function syncSnapshots() {
  configGeneration++;
  v1Ready = false;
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
const scripts = Promise.all([loadScript('/poller.js'), loadScript('/harness.js'), loadScript('/panel-messages.js')]);
function pauseDelivery(reason) {
  observationOnly = true;
  configGeneration++;
  clearTimeout(retryTimer);
  clearTimeout(repairTimer);
  retryTimer = repairTimer = null;
  retryDelay = 0;
  selectionNeedsRepair = false;
  lastSelectionDelivery = blockedSelection = permanentCounterError = null;
  droppedObservations += outbox.filter(packet => packet.kind === 'observation').length;
  outbox = [];
  heldChanges = [];
  counterStatus = { source: 'observation-only', error: reason };
  deliveryMessage = { key: 'counterStopped', values: { reason } };
  scheduleCounterRecovery();
}

function scheduleCounterRecovery() {
  clearTimeout(recoveryTimer);
  recoveryTimer = setTimeout(() => { void recoverCounters(); }, 15000);
}

function recoverCounters(confirmRestoredState = false) {
  if (recoveryAttempt || !observationOnly) return recoveryAttempt;
  clearTimeout(recoveryTimer);
  recoveryAttempt = resumeFromDisk(confirmRestoredState).finally(() => {
    recoveryAttempt = null;
    if (observationOnly) scheduleCounterRecovery();
    view();
  });
  return recoveryAttempt;
}

async function resumeFromDisk(confirmRestoredState) {
  try { await openCounters(confirmRestoredState); }
  catch (error) {
    counterStatus = { source: 'observation-only', error: error.message };
    return;
  }
  // Discard unnumbered previews. Sample the current host view against the recovered
  // ledger before issuing the selection and task snapshots. No missed actions replay.
  cache.clear();
  observationOnly = false;
  recoveryBaseline = true;
  poller.stop();
  poller = createPoller();
  try { await poller.start(); }
  finally {
    recoveryBaseline = false;
    resync();
    void drain();
  }
}

async function start() {
  await scripts;
  const response = await fetch('/kv');
  if (!response.ok) throw new Error('SETTINGS_READ_FAILED');
  const saved = await response.json();
  if (typeof saved.configPath === 'string') config.configPath = saved.configPath;
  await checkCurrentFile();
  try { await openCounters(); }
  catch (error) {
    if (!unavailableHistory.has(error.message)) throw error;
    pauseDelivery(error.message);
  }
  if (Number.isInteger(saved.interval) && saved.interval >= 5 && saved.interval <= 120) config.interval = saved.interval;
  poller = createPoller();
  select(null, selectionStatus);
  for (const event of bootEvents.splice(0)) handleEvent(event);
  poller.start();
}

function createPoller() {
  return new globalThis.HookPoller({
    call, getInterval: () => config.interval * 1000, getSelected: () => selected,
    getState: id => cache.get(id)?.state ?? 'unknown',
    getCachedIds: () => cache.keys(),
    onSample(id, value, sampledTurn) {
      if (id.includes('::')) {
        observedRemote++;
        if (value.state !== 'unknown') lastRemoteSample = { state: value.state, at: Date.now() };
      }
      apply(id, sampledTurn ? localTurnValue(value.state, sampledTurn.generation, sampledTurn.startedAtMs) : value);
      repairSubscribers();
    },
    onList(items, status, counts) {
      rows = items;
      coverage = status;
      samplingMessage = { key: counts.reason ? 'deviceCountsPartial' : 'deviceCounts', values: counts };
      view();
    }
  });
}
function startupFailed(error) {
  if (!producerId) {
    counterStatus.error = error.message;
    deliveryMessage = { key: 'counterStopped', values: { reason: error.message } };
  }
  coverage = '启动失败（' + error.message + '）';
  samplingMessage = { key: 'startupFailed', values: { reason: error.message } };
  view();
}
let ready = start().catch(startupFailed);

async function save(patch) {
  const next = { ...config, ...patch };
  const response = await fetch('/kv', { method: 'PUT', body: JSON.stringify(next) });
  if (!response.ok) throw new Error('SETTINGS_WRITE_FAILED');
  Object.assign(config, next);
}

async function handlePanel(data) {
  await ready;
  subscriberUntil = Date.now() + 30000;
  if (!poller && ['refresh', 'reload'].includes(data.type)) {
    ready = start().catch(startupFailed);
    await ready;
  }
  if (!poller) {
    if (data.type === 'reload') channel.postMessage({ type: 'setting-result', requestId: data.requestId,
      ok: false, code: counterStatus.error || 'WORKER_UNAVAILABLE' });
    return view();
  }
  if (data.type === 'read' && Date.now() - lastFileCheck >= 10000) await checkCurrentFile();
  if (data.type === 'refresh' || data.type === 'reload') {
    await checkCurrentFile();
    // A timer may already be probing without permission to adopt a restored
    // receiver. Let it finish before applying the user's explicit confirmation.
    if (recoveryAttempt) await recoveryAttempt;
    if (v1Only && !observationOnly && data.type === 'reload') pauseDelivery('COUNTER_RECEIVER_CORRUPT');
    const recovering = observationOnly;
    if (recovering) await recoverCounters(data.type === 'reload' && data.confirmRestoredState === true);
    if (data.type === 'reload') {
      if (fileStatus.ok && !recovering) syncSnapshots();
      channel.postMessage({ type: 'setting-result', requestId: data.requestId, ok: fileStatus.ok && !observationOnly, code: observationOnly ? counterStatus.error : fileStatus.code });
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
    if (changed && v1Only && !observationOnly) pauseDelivery('COUNTER_RECEIVER_CORRUPT');
    if (observationOnly) {
      if (recoveryAttempt) await recoveryAttempt;
      await recoverCounters();
    } else if (changed) syncSnapshots();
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
      counterStatus: visibleCounters(), pending: outbox.length, published, delivered
    } });
  }
});

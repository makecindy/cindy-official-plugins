'use strict';

const { buffer } = require('node:stream/consumers');
const { withStateLock } = require('./receiver-lock.cjs');
const { readState, writeState } = require('./receiver-state.cjs');

function applyEvent(state, sessions, event) {
  const { session_id: id, revision, turnId, kind } = event;
  if (event.hook_event_name === 'SelectedSessionChanged') {
    if (event.selectionSeq <= state.selectionSeq) return;
    state.selectionSeq = event.selectionSeq;
    state.selectedSessionId = id;
    if (id !== null) state.selectionStatus = 'selected';
    else if (['unknown', 'stale'].includes(event.selectionStatus)) state.selectionStatus = event.selectionStatus;
    else state.selectionStatus = 'cleared';
  }
  if (id !== null) {
    const previous = sessions.get(id);
    const last = previous?.revision ?? 0;
    if (revision > last || (revision === last && kind === 'snapshot' && previous?.needsSnapshot)) {
      const gap = kind === 'change' && (previous?.needsSnapshot || revision !== last + 1);
      sessions.delete(id);
      sessions.set(id, {
        revision, turnId: gap ? null : turnId,
        state: gap ? 'unknown' : event.state, needsSnapshot: Boolean(gap),
      });
      if (sessions.size > 256) {
        const oldest = [...sessions.keys()].find(key => key !== state.selectedSessionId);
        sessions.delete(oldest);
      }
    }
  }
}

async function receiveEvent(filename, event, waitMs) {
  await withStateLock(filename, () => updateState(filename, event), waitMs);
}

async function receive() {
  const filename = process.argv[2];
  const event = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await buffer(process.stdin)));
  await receiveEvent(filename, event);
}

async function updateState(filename, event) {
  const state = await readState(filename, event);
  const sessions = new Map(state.sessions);
  if (event.hook_event_name === 'HarnessEvent') state.lastHarnessEvent = event;
  else applyEvent(state, sessions, event);
  state.sessions = [...sessions];
  state.view = state.selectionStatus === 'cleared' ? null :
    (sessions.get(state.selectedSessionId) ?? { state: 'unknown', turnId: null });
  await writeState(filename, state);
}

module.exports = { applyEvent, updateState, receiveEvent };

// The Cindy utility process retains its parent port after stdin reaches EOF.
if (require.main === module) {
  receive().then(() => process.exit(0), error => {
    process.stderr.write(error.message + '\n', () => process.exit(1));
  });
}

'use strict';

const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { text } = require('node:stream/consumers');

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

async function receive() {
  const filename = process.argv[2];
  const event = JSON.parse(await text(process.stdin));
  let state = { selectionSeq: 0, selectedSessionId: null, selectionStatus: 'unknown', sessions: [] };
  try {
    state = JSON.parse(await fs.readFile(filename, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const sessions = new Map(state.sessions);
  if (event.hook_event_name === 'HarnessEvent') state.lastHarnessEvent = event;
  else applyEvent(state, sessions, event);
  state.sessions = [...sessions];
  state.view = state.selectionStatus === 'cleared' ? null :
    (sessions.get(state.selectedSessionId) ?? { state: 'unknown', turnId: null });
  // Readers either see the previous complete snapshot or this one.
  const tmp = filename + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(tmp, JSON.stringify(state), { flag: 'wx' });
    await fs.rename(tmp, filename);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

// The Cindy utility process retains its parent port after stdin reaches EOF.
receive().then(() => process.exit(0), () => process.exit(1));

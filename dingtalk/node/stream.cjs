'use strict';

// Personal event stream (DingTalk Stream protocol). One connection per worker;
// it only runs while a follow-up card is active and the runtime keeps polling.
// The connection URL carries a short-lived ticket, never the user's token, so a
// dropped connection waits for the runtime to ask for a new ticket.
const { dtStreamFrame, dtStreamAck, dtEventMessage } = require('../modules/wire.js');

const QUEUE_LIMIT = 200;
const SEEN_LIMIT = 1000;
const POLL_BATCH = 20;

function createStream() {
  let socket = null;
  let status = 'idle';
  let errorCode = null;
  let generation = 0;
  let queue = [];
  const seen = new Set();

  function remember(id) {
    if (seen.has(id)) return false;
    seen.add(id);
    if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value);
    return true;
  }

  function close() {
    generation++;
    const current = socket;
    socket = null;
    try { current?.close(); } catch { /* Already closed. */ }
  }

  function onMessage(own, data) {
    if (own !== generation) return;
    const frame = dtStreamFrame(typeof data === 'string' ? data : String(data));
    if (!frame) return;
    try { if (frame.kind !== 'other' && frame.messageId) socket?.send(dtStreamAck(frame)); } catch { /* Socket closing. */ }
    if (frame.kind === 'disconnect') {
      close();
      status = 'disconnected';
      errorCode = 'SERVER_DISCONNECT';
      return;
    }
    if (frame.kind !== 'event') return;
    const message = dtEventMessage(frame.data);
    if (!message || !remember(message.eventId + '|' + message.messageId)) return;
    queue.push({ ...message, receivedAt: Date.now() });
    if (queue.length > QUEUE_LIMIT) queue = queue.slice(-QUEUE_LIMIT);
  }

  function start(url, WebSocketImpl = globalThis.WebSocket) {
    if (socket && (status === 'connecting' || status === 'connected')) return { ok: true, status };
    if (typeof WebSocketImpl !== 'function') {
      status = 'disconnected';
      errorCode = 'WS_UNSUPPORTED';
      return { ok: false, errorCode, sent: false };
    }
    close();
    const own = generation;
    status = 'connecting';
    errorCode = null;
    try {
      socket = new WebSocketImpl(url);
    } catch {
      status = 'disconnected';
      errorCode = 'WS_UNAVAILABLE';
      return { ok: false, errorCode, sent: false };
    }
    socket.addEventListener('open', () => { if (own === generation) status = 'connected'; });
    socket.addEventListener('message', (event) => onMessage(own, event.data));
    const lost = () => {
      if (own !== generation) return;
      socket = null;
      status = 'disconnected';
      errorCode = errorCode ?? 'WS_CLOSED';
    };
    socket.addEventListener('close', lost);
    socket.addEventListener('error', lost);
    return { ok: true, status };
  }

  function poll() {
    const messages = queue.slice(0, POLL_BATCH);
    queue = queue.slice(POLL_BATCH);
    return { ok: true, status, errorCode, messages, more: queue.length > 0 };
  }

  function stop() {
    close();
    status = 'idle';
    errorCode = null;
    queue = [];
    return { ok: true, status };
  }

  return { start, poll, stop };
}

module.exports = { createStream };

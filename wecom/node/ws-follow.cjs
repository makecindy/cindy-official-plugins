'use strict';

const { randomBytes } = require('node:crypto');
const { openVault, required } = require('./office-auth.cjs');

const WS_URL = 'wss://openws.work.weixin.qq.com';
const HEARTBEAT_MS = 30000;
const MAX_MISSED_PONGS = 2;
const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 30000;
const MAX_RECONNECTS = 10;
const MAX_QUEUE = 64;
const MAX_SEEN = 512;
const MAX_TEXT = 4000;

const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const makeReqId = (prefix) => prefix + '_' + Date.now() + '_' + randomBytes(6).toString('hex');

function sanitizeText(raw, secret) {
  if (typeof raw !== 'string') return '';
  let text = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').trim();
  if (secret && text.includes(secret)) text = text.split(secret).join('[redacted]');
  text = text.replace(/([?&](?:uaKey|apikey|access_token|scode)=)[^&\s]+/gi, '$1[redacted]');
  return text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + '…' : text;
}

function extractMessageText(body, secret) {
  const type = typeof body.msgtype === 'string' ? body.msgtype : 'unknown';
  if (type === 'text') return sanitizeText(body.text?.content, secret);
  if (type === 'voice') return sanitizeText(body.voice?.content, secret) || '[语音]';
  if (type === 'mixed' && Array.isArray(body.mixed?.msg_item)) {
    const parts = [];
    for (const item of body.mixed.msg_item) {
      if (item?.msgtype === 'text' && typeof item.text?.content === 'string') {
        const cleaned = sanitizeText(item.text.content, secret);
        if (cleaned) parts.push(cleaned);
      } else if (item?.msgtype === 'image') {
        parts.push('[图片]');
      }
    }
    return parts.join('\n').slice(0, MAX_TEXT);
  }
  if (type === 'image') return '[图片]';
  if (type === 'file') return '[文件]';
  if (type === 'video') return '[视频]';
  return '[' + type + ']';
}

function createWsManager(defaultFactory = (url) => new globalThis.WebSocket(url)) {
  let ws = null;
  let generation = 0;
  let status = 'idle';
  let activeBinding = '';
  let account = null;
  let activeFactory = defaultFactory;
  let errorCode = null;
  let conflictAt = null;
  let heartbeatTimer = null;
  let reconnectTimer = null;
  let missedPongs = 0;
  let reconnectAttempts = 0;
  let stopRequested = false;
  const queue = [];
  const seen = new Set();

  function clearTimers() {
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  }

  function closeSocket() {
    clearTimers();
    const current = ws;
    ws = null;
    if (current) {
      try { current.close(); } catch { /* Already closed. */ }
    }
  }

  function sendFrame(socket, frame) {
    try {
      if (socket && socket.readyState === 1) socket.send(JSON.stringify(frame));
    } catch { /* Close event handles recovery. */ }
  }

  function rememberSeen(msgId) {
    if (seen.has(msgId)) return false;
    seen.add(msgId);
    if (seen.size > MAX_SEEN) seen.delete(seen.values().next().value);
    return true;
  }

  function enqueue(item) {
    if (queue.length >= MAX_QUEUE) queue.shift();
    queue.push(item);
  }

  function startHeartbeat(socket, gen) {
    clearTimers();
    missedPongs = 0;
    heartbeatTimer = setInterval(() => {
      if (gen !== generation || socket !== ws || stopRequested) {
        clearTimers();
        return;
      }
      if (missedPongs >= MAX_MISSED_PONGS) {
        try { socket.close(); } catch { /* Reconnect handled on close. */ }
        return;
      }
      missedPongs++;
      sendFrame(socket, { cmd: 'ping', headers: { req_id: makeReqId('ping') } });
    }, HEARTBEAT_MS);
    heartbeatTimer.unref?.();
  }

  function scheduleReconnect(gen) {
    if (stopRequested || gen !== generation || !account) return;
    if (reconnectAttempts >= MAX_RECONNECTS) {
      status = 'disconnected';
      errorCode = 'WS_RECONNECT_EXHAUSTED';
      return;
    }
    const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * Math.pow(2, reconnectAttempts));
    reconnectAttempts++;
    status = 'connecting';
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (gen === generation && !stopRequested) connect(gen);
    }, delay);
    reconnectTimer.unref?.();
  }

  function handleFrame(socket, gen, raw) {
    if (gen !== generation || socket !== ws) return;
    let frame;
    try { frame = JSON.parse(typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8')); } catch { return; }
    if (!isRecord(frame)) return;
    const reqId = typeof frame.headers?.req_id === 'string' ? frame.headers.req_id : '';

    if (frame.cmd === 'aibot_event_callback') {
      if (frame.body?.event?.eventtype === 'disconnected_event') {
        status = 'conflict';
        errorCode = 'WS_CONFLICT';
        conflictAt = Date.now();
        stopRequested = true;
        closeSocket();
      }
      return;
    }

    if (frame.cmd === 'aibot_msg_callback' && isRecord(frame.body)) {
      const body = frame.body;
      const msgId = typeof body.msgid === 'string' && body.msgid.length <= 128 ? body.msgid : '';
      if (!msgId || !rememberSeen(msgId)) return;
      const chatType = body.chattype === 'group' ? 'group' : 'single';
      const senderId = typeof body.from?.userid === 'string' ? body.from.userid.slice(0, 128) : '';
      if (senderId === account?.botid) return;
      const chatId = chatType === 'group'
        ? (typeof body.chatid === 'string' ? body.chatid.slice(0, 128) : '')
        : (typeof body.chatid === 'string' && body.chatid ? body.chatid.slice(0, 128) : senderId);
      if (!chatId) return;
      enqueue({
        msgId,
        chatId,
        chatType,
        senderId,
        msgType: typeof body.msgtype === 'string' ? body.msgtype.slice(0, 32) : 'unknown',
        text: extractMessageText(body, account?.secret),
        receivedAt: Date.now(),
      });
      return;
    }

    if (reqId.startsWith('aibot_subscribe_')) {
      if (frame.errcode === 0) {
        status = 'connected';
        errorCode = null;
        conflictAt = null;
        reconnectAttempts = 0;
        startHeartbeat(socket, gen);
      } else {
        status = 'auth_failed';
        errorCode = 'WS_AUTH_FAILED';
        stopRequested = true;
        closeSocket();
      }
      return;
    }

    if (reqId.startsWith('ping_')) {
      if (frame.errcode === 0) missedPongs = 0;
    }
  }

  function connect(gen) {
    closeSocket();
    if (gen !== generation || stopRequested || !account) return;
    let socket;
    try {
      socket = activeFactory(WS_URL);
    } catch {
      status = 'disconnected';
      errorCode = 'WS_UNAVAILABLE';
      scheduleReconnect(gen);
      return;
    }
    ws = socket;
    status = 'connecting';
    const on = (event, fn) => {
      if (typeof socket.addEventListener === 'function') socket.addEventListener(event, fn);
      else if (typeof socket.on === 'function') socket.on(event, fn);
    };
    on('open', () => {
      if (gen !== generation || socket !== ws || stopRequested || !account) return;
      sendFrame(socket, {
        cmd: 'aibot_subscribe',
        headers: { req_id: makeReqId('aibot_subscribe') },
        body: { bot_id: account.botid, secret: account.secret },
      });
    });
    on('message', (event) => {
      const data = isRecord(event) && 'data' in event ? event.data : event;
      handleFrame(socket, gen, data);
    });
    on('error', () => {
      if (gen !== generation || socket !== ws || stopRequested) return;
      errorCode = 'WS_ERROR';
    });
    on('close', () => {
      if (gen !== generation || socket !== ws) return;
      clearTimers();
      ws = null;
      if (stopRequested) return;
      scheduleReconnect(gen);
    });
  }

  function start(request, wsFactory) {
    const slot = /^ws\/start([1-4])$/.exec(request.method)?.[1];
    const binding = request.params?.binding;
    if (!slot || typeof binding !== 'string' || !binding) return { ok: false, errorCode: 'INVALID_ARGUMENT' };
    let nextAccount;
    try {
      nextAccount = openVault(request.cindy?.secrets?.['wecom_mcp_' + slot], binding);
    } catch {
      return required;
    }
    if (wsFactory) activeFactory = wsFactory;
    const force = request.params?.force === true;
    if (!force && activeBinding === binding && (status === 'connected' || status === 'connecting' || status === 'conflict')) {
      return { ok: true, status, binding: activeBinding, conflictAt, errorCode };
    }
    generation++;
    stopRequested = false;
    if (binding !== activeBinding) {
      queue.length = 0;
      seen.clear();
    }
    activeBinding = binding;
    account = nextAccount;
    errorCode = null;
    conflictAt = null;
    reconnectAttempts = 0;
    connect(generation);
    return { ok: true, status, binding: activeBinding, conflictAt, errorCode };
  }

  function poll() {
    const messages = queue.splice(0, queue.length);
    return { ok: true, status, binding: activeBinding, conflictAt, errorCode, messages };
  }

  function stop() {
    generation++;
    stopRequested = true;
    closeSocket();
    status = 'idle';
    activeBinding = '';
    account = null;
    errorCode = null;
    conflictAt = null;
    queue.length = 0;
    return { ok: true, status };
  }

  return {
    handle(request, wsFactory) {
      if (request.method === 'ws/poll') return poll();
      if (request.method === 'ws/stop') return stop();
      return start(request, wsFactory);
    },
  };
}

const defaultManager = createWsManager();
const wsFollow = (request, wsFactory) => defaultManager.handle(request, wsFactory);

module.exports = { wsFollow, createWsManager, WS_URL };

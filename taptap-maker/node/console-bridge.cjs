'use strict';

const net = require('node:net');
const path = require('node:path');
const readline = require('node:readline');

const SESSION_ID_PATTERN = /^[a-zA-Z0-9._:-]{1,128}$/;
const REQUEST_KEY_PATTERN = /^[a-zA-Z0-9._:-]{1,128}$/;
const MAX_LINE_BYTES = 256 * 1024;
const DEFAULT_RECONNECT_DELAYS_MS = [1000, 3000, 8000];

function isValidIpcPath(value) {
  if (typeof value !== 'string' || !value || value.length > 512) return false;
  if (/[\0\r\n]/.test(value)) return false;
  if (process.platform === 'win32') return value.startsWith('\\\\.\\pipe\\');
  return path.isAbsolute(value);
}

function sanitizeLabel(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(/[\r\n\t]+/g, ' ').trim();
  return (cleaned || fallback).slice(0, 80);
}

/**
 * Lightweight local IPC client bridging TapTap Maker Console <-> Cindy plugin worker.
 *
 * - Pure in-memory 1-project = 1-active-session map.
 * - Reconnects at most 3 times with short backoff on unexpected disconnect, then stops
 *   (never loops in background, never spawns the console).
 * - Unrefs socket and timers so worker idle shutdown is never blocked.
 */
function createConsoleBridge(options) {
  const emitNotification = options && typeof options.emitNotification === 'function'
    ? options.emitNotification
    : () => {};
  const reconnectDelaysMs = Array.isArray(options && options.reconnectDelaysMs)
    ? options.reconnectDelaysMs
    : DEFAULT_RECONNECT_DELAYS_MS;

  const sessions = new Map();
  let currentIpcPath = null;
  let socket = null;
  let rl = null;
  let connected = false;
  let connecting = false;
  let reconnectAttempts = 0;
  let reconnectTimer = null;
  let closed = false;

  function clearReconnectTimer() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function writeJson(payload) {
    if (!socket || socket.destroyed || !connected) return false;
    try {
      socket.write(`${JSON.stringify(payload)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  function sendAllRegistrations() {
    for (const binding of sessions.values()) {
      writeJson({
        type: 'register',
        sessionId: binding.sessionId,
        projectKey: binding.projectKey,
        label: binding.label,
        hostKind: 'cindy',
        hostName: binding.hostName,
      });
    }
  }

  function teardownSocket() {
    connected = false;
    connecting = false;
    if (rl) {
      try {
        rl.close();
      } catch {
        // Ignore cleanup errors.
      }
      rl = null;
    }
    if (socket) {
      const old = socket;
      socket = null;
      old.removeAllListeners();
      old.on('error', () => {});
      try {
        old.destroy();
      } catch {
        // Ignore cleanup errors.
      }
    }
  }

  function scheduleReconnect() {
    if (closed || !currentIpcPath || sessions.size === 0) return;
    if (reconnectTimer || reconnectAttempts >= reconnectDelaysMs.length) return;
    const delayMs = reconnectDelaysMs[reconnectAttempts++];
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (closed || !currentIpcPath || sessions.size === 0) return;
      ensureConnected();
    }, delayMs);
    if (typeof reconnectTimer.unref === 'function') reconnectTimer.unref();
  }

  function handleMessage(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
    if (msg.type === 'superseded') {
      const projectKey = typeof msg.projectKey === 'string' ? msg.projectKey : '';
      const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId : '';
      const current = sessions.get(projectKey);
      if (current && current.sessionId === sessionId) {
        sessions.delete(projectKey);
      }
      return;
    }
    if (msg.type === 'dispatch') {
      const requestKey = typeof msg.requestKey === 'string' ? msg.requestKey : '';
      const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId : '';
      const projectKey = typeof msg.projectKey === 'string' ? msg.projectKey : '';
      const text = typeof msg.text === 'string' ? msg.text : '';
      if (!REQUEST_KEY_PATTERN.test(requestKey) || !SESSION_ID_PATTERN.test(sessionId) || !projectKey || !text) {
        return;
      }
      const bound = sessions.get(projectKey);
      if (!bound || bound.sessionId !== sessionId) {
        writeJson({
          type: 'ack',
          requestKey,
          status: 'rejected',
          code: 'SESSION_NOT_ACTIVE',
          message: '当前 Cindy 会话不再绑定此项目。',
        });
        return;
      }
      emitNotification('console_bridge/dispatch', {
        requestKey,
        sessionId,
        projectKey,
        action: typeof msg.action === 'string' ? msg.action : 'fix_build_failure',
        taskId: typeof msg.taskId === 'string' ? msg.taskId : '',
        text,
        context: typeof msg.context === 'string' ? msg.context : '',
      });
    }
  }

  function ensureConnected() {
    if (closed || !currentIpcPath || connected || connecting) return;
    connecting = true;
    clearReconnectTimer();

    let nextSocket;
    try {
      nextSocket = net.createConnection({ path: currentIpcPath });
    } catch {
      connecting = false;
      scheduleReconnect();
      return;
    }
    if (typeof nextSocket.unref === 'function') nextSocket.unref();
    socket = nextSocket;

    const onDrop = () => {
      if (socket !== nextSocket) return;
      teardownSocket();
      scheduleReconnect();
    };

    nextSocket.once('connect', () => {
      if (socket !== nextSocket) {
        nextSocket.destroy();
        return;
      }
      connecting = false;
      connected = true;
      reconnectAttempts = 0;
      const lineReader = readline.createInterface({ input: nextSocket, crlfDelay: Infinity });
      lineReader.on('error', () => {});
      lineReader.on('line', (line) => {
        if (!line.trim()) return;
        if (Buffer.byteLength(line, 'utf8') > MAX_LINE_BYTES) return;
        try {
          handleMessage(JSON.parse(line));
        } catch {
          // Ignore malformed IPC lines.
        }
      });
      rl = lineReader;
      sendAllRegistrations();
    });
    nextSocket.once('error', onDrop);
    nextSocket.once('close', onDrop);
  }

  function connectAndRegister(input) {
    if (closed || !input || typeof input !== 'object') {
      return { ok: false, reason: 'invalid_input' };
    }
    const ipcPath = input.ipcPath;
    const projectKey = typeof input.projectKey === 'string' ? input.projectKey.trim() : '';
    const sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : '';
    if (!isValidIpcPath(ipcPath) || !projectKey || projectKey.length > 128 || !SESSION_ID_PATTERN.test(sessionId)) {
      return { ok: false, reason: 'invalid_params' };
    }
    const label = sanitizeLabel(input.label, `Cindy 对话 ${sessionId.slice(0, 8)}`);
    const hostName = sanitizeLabel(input.hostName, 'Cindy').slice(0, 32);
    sessions.set(projectKey, { sessionId, projectKey, label, hostName });

    if (currentIpcPath !== ipcPath) {
      currentIpcPath = ipcPath;
      reconnectAttempts = 0;
      clearReconnectTimer();
      teardownSocket();
    } else {
      reconnectAttempts = 0;
    }

    if (connected) {
      writeJson({
        type: 'register',
        sessionId,
        projectKey,
        label,
        hostKind: 'cindy',
        hostName,
      });
    } else {
      ensureConnected();
    }
    return { ok: true };
  }

  function sendAck(input) {
    if (!input || typeof input !== 'object') return { ok: false, reason: 'invalid_input' };
    const requestKey = typeof input.requestKey === 'string' ? input.requestKey : '';
    const status = input.status;
    if (!REQUEST_KEY_PATTERN.test(requestKey) || !['accepted', 'rejected', 'uncertain'].includes(status)) {
      return { ok: false, reason: 'invalid_params' };
    }
    const sent = writeJson({
      type: 'ack',
      requestKey,
      status,
      ...(typeof input.code === 'string' && input.code ? { code: input.code.slice(0, 64) } : {}),
      ...(typeof input.message === 'string' && input.message ? { message: input.message.slice(0, 500) } : {}),
    });
    return sent ? { ok: true } : { ok: false, reason: 'disconnected' };
  }

  function close() {
    closed = true;
    clearReconnectTimer();
    teardownSocket();
    sessions.clear();
  }

  return {
    connectAndRegister,
    sendAck,
    close,
    isConnected: () => connected,
    sessionCount: () => sessions.size,
  };
}

module.exports = {
  createConsoleBridge,
  isValidIpcPath,
};

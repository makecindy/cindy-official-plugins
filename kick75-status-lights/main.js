'use strict';

// Kick75 状态灯：旁听 Cindy 的 task-state 事件，把全局智能体状态映射到
// NuPhy Kick75 IO 的 5 颗侧灯。实际 HID 读写由随包 Node 工作进程调用 Python 完成。

const DEFAULTS = {
  enabled: true,
  waiting: '#24aad3',
  running: '#e27513',
  done: '#44ae57',
  error: '#ff0000',
  holdSeconds: 10,
  brightness: 100
};
const EFFECTS = {
  waiting: { effect: 'solid' },
  running: { effect: 'blink', blinkMs: 500 },
  done: { effect: 'breathe' },
  error: { effect: 'solid' }
};

const sessions = new Map(); // sessionId -> { phase, changedAtMs }
const channel = new BroadcastChannel('kick75-status-lights');
let config = Object.assign({}, DEFAULTS);
let appliedState = null;
let applyTimer = null;
let doneTimer = null;

function parseColor(value, fallback) {
  const text = String(value || '').trim();
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(text);
  if (!match) return parseColor(fallback, '#ff8c00');
  return [parseInt(match[1], 16), parseInt(match[2], 16), parseInt(match[3], 16)];
}

async function loadConfig() {
  try {
    const response = await fetch('/kv');
    const stored = await response.json();
    config = Object.assign({}, DEFAULTS, stored || {});
  } catch {
    config = Object.assign({}, DEFAULTS);
  }
  appliedState = null;
  scheduleApply();
}

function doneHoldMs() {
  const seconds = Number(config.holdSeconds);
  return (Number.isFinite(seconds) ? Math.min(60, Math.max(3, seconds)) : 10) * 1000;
}

function computeState() {
  const now = Date.now();
  const holdMs = doneHoldMs();
  let state = 'idle';
  let hasCompleted = false;
  for (const [sid, entry] of sessions) {
    const phase = entry.phase;
    if (phase === 'needs-interaction') return 'waiting';
    if (phase === 'error') {
      if (state !== 'waiting') state = 'error';
    } else if (phase === 'running') {
      if (state === 'idle' || state === 'done') state = 'running';
    } else if (phase === 'completed') {
      if (now - entry.changedAtMs < holdMs) {
        hasCompleted = true;
      } else {
        sessions.delete(sid);
      }
    } else {
      sessions.delete(sid);
    }
  }
  if (state === 'idle' && hasCompleted) state = 'done';
  return state;
}

function statePayload(state) {
  if (state === 'idle') return { state: 'idle' };
  const effect = EFFECTS[state] || { effect: 'solid' };
  return {
    state,
    color: parseColor(config[state], DEFAULTS[state]),
    effect: effect.effect,
    blinkMs: effect.blinkMs,
    brightness: Number(config.brightness) || 100
  };
}

async function applyState() {
  applyTimer = null;
  const state = config.enabled === false ? 'idle' : computeState();
  if (state === appliedState) {
    scheduleDoneExpiry();
    return;
  }
  appliedState = state;
  scheduleDoneExpiry();
  try {
    const response = await cindy.node.request({
      method: 'led/state',
      params: statePayload(state)
    });
    if (!response.ok) appliedState = null; // 键盘不在线时静默，下次状态变化再试
  } catch {
    appliedState = null;
  }
}

function scheduleDoneExpiry() {
  if (doneTimer) {
    clearTimeout(doneTimer);
    doneTimer = null;
  }
  const holdMs = doneHoldMs();
  let earliest = null;
  for (const entry of sessions.values()) {
    if (entry.phase === 'completed') {
      const at = entry.changedAtMs + holdMs;
      if (earliest === null || at < earliest) earliest = at;
    }
  }
  if (earliest !== null) {
    doneTimer = setTimeout(function () {
      doneTimer = null;
      scheduleApply();
    }, Math.max(200, earliest - Date.now() + 50));
  }
}

function scheduleApply() {
  if (applyTimer) return;
  applyTimer = setTimeout(applyState, 80);
}

channel.onmessage = function (event) {
  const type = event.data && event.data.type;
  if (type === 'settings-changed') {
    loadConfig();
  } else if (type === 'test') {
    cindy.node.request({ method: 'led/test', params: {}, timeoutMs: 20000 })
      .catch(function () {})
      .then(function () {
        appliedState = null;
        scheduleApply();
      });
  }
};

cindy.onHostMessage(function (msg) {
  if (msg.type === 'tool-call' && msg.tool === 'kick75_led_test') {
    handleTestCall(msg);
    return;
  }
  if (msg.type !== 'event' || msg.name !== 'did-task-state-changed') return;

  if (msg.dropped) {
    sessions.clear();
    appliedState = null;
  }

  const data = msg.data || {};
  const sid = data.sessionId;
  const state = data.state || {};
  if (!sid) return;

  if (state.status && state.status !== 'active') {
    sessions.delete(sid);
    scheduleApply();
    return;
  }

  const activity = state.activity || null;
  const phase = activity && activity.phase;
  if (!activity || !phase || phase === 'idle') {
    sessions.delete(sid);
  } else {
    sessions.set(sid, {
      phase,
      changedAtMs: Number.isFinite(state.changedAtMs) ? state.changedAtMs : Date.now()
    });
  }
  scheduleApply();
});

async function handleTestCall(msg) {
  try {
    const response = await cindy.node.request({
      method: 'led/test',
      params: {},
      timeoutMs: 20000
    });
    if (!response.ok) {
      await cindy.send({
        type: 'tool-result',
        callId: msg.callId,
        ok: false,
        errorCode: 'LED_TEST_FAILED',
        message: response.message || '灯控测试失败'
      });
      return;
    }
    await cindy.send({
      type: 'tool-result',
      callId: msg.callId,
      ok: true,
      result: { text: '侧灯已亮绿色 5 秒并恢复原灯效。' }
    });
  } catch (error) {
    await cindy.send({
      type: 'tool-result',
      callId: msg.callId,
      ok: false,
      errorCode: 'LED_TEST_FAILED',
      message: String(error && error.message ? error.message : error)
    });
  } finally {
    // The test temporarily leaves the live effect; re-apply the aggregated
    // task state so a still-waiting task keeps blinking.
    appliedState = null;
    scheduleApply();
  }
}

loadConfig();

'use strict';

// Kick75 状态灯 Node 工作进程：负责拉起随包的 Python HID 助手，并把
// main.js 的状态指令转发过去。Python 用 Windows SetupAPI/HID 直接写侧灯。

const path = require('node:path');
const { spawn, execFile } = require('node:child_process');

const SCRIPT = path.join(__dirname, 'hid_lights.py');
let child = null;
let buf = '';
let pending = new Map(); // request id -> { resolve, reject, timer }
let stale = new Set(); // ids whose caller already timed out
let nextRequestId = 1;
let pythonCommand = null;

function reply(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function log(message) {
  process.stderr.write('[kick75] ' + message + '\n');
}

let conflictCache = { at: 0, value: false };
let idleRetryTimer = null;

function clearIdleRetry() {
  if (idleRetryTimer) {
    clearTimeout(idleRetryTimer);
    idleRetryTimer = null;
  }
}

function scheduleIdleRetry() {
  if (idleRetryTimer) return;
  idleRetryTimer = setTimeout(function () {
    idleRetryTimer = null;
    sendCommand({ cmd: 'state', state: 'idle' }, 8000)
      .then(function (result) {
        if (!result || !result.ok) scheduleIdleRetry();
      })
      .catch(function () {
        scheduleIdleRetry();
      });
  }, 3000);
}

function nuphyioRunning() {
  const now = Date.now();
  if (now - conflictCache.at < 3000) return Promise.resolve(conflictCache.value);
  return new Promise(function (resolve) {
    execFile('tasklist', ['/FI', 'IMAGENAME eq NuPhyIO.exe', '/NH'], { windowsHide: true, timeout: 4000 },
      function (error, stdout) {
        const value = !error && /NuPhyIO\.exe/i.test(String(stdout || ''));
        conflictCache = { at: Date.now(), value };
        resolve(value);
      });
  });
}

const CONFLICT_HINT = 'NuPhyIO 正在运行并占用键盘灯控，请先退出 NuPhyIO 再试。';

function pythonCandidates() {
  const list = [];
  if (process.env.KICK75_PYTHON) list.push({ cmd: process.env.KICK75_PYTHON, args: [] });
  list.push({ cmd: 'python', args: [] });
  list.push({ cmd: 'py', args: ['-3'] });
  return list;
}

function startPython() {
  if (child) return child;
  const candidates = pythonCandidates();
  const candidate = candidates[0];
  pythonCommand = candidate;
  const proc = spawn(candidate.cmd, candidate.args.concat([SCRIPT, '--serve']), {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  });
  child = proc;
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', function (chunk) {
    buf += chunk;
    let index;
    while ((index = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, index).trim();
      buf = buf.slice(index + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        log('unexpected python output: ' + line.slice(0, 300));
        continue;
      }
      const id = message && message.id;
      if (id === undefined || id === null) continue;
      if (stale.has(id)) {
        stale.delete(id);
        continue;
      }
      const entry = pending.get(id);
      if (!entry) continue;
      pending.delete(id);
      clearTimeout(entry.timer);
      entry.resolve(message);
    }
  });
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', function (chunk) {
    log(String(chunk).trim().slice(0, 500));
  });
  proc.on('exit', function (code) {
    log('python exited: ' + code);
    child = null;
    const waiting = Array.from(pending.values());
    pending.clear();
    stale.clear();
    for (const entry of waiting) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Python HID helper exited (code ' + code + ')'));
    }
  });
  proc.on('error', function (error) {
    log('python spawn failed: ' + error.message);
    child = null;
  });
  return proc;
}

function sendCommand(command, timeoutMs) {
  const id = nextRequestId++;
  const payload = Object.assign({}, command, { id });
  return new Promise(function (resolve, reject) {
    let proc;
    try {
      proc = startPython();
    } catch (error) {
      reject(error);
      return;
    }
    if (!proc || !proc.stdin.writable) {
      reject(new Error('Python HID helper is not running'));
      return;
    }
    const entry = {
      resolve,
      reject,
      timer: setTimeout(function () {
        if (pending.get(id) === entry) pending.delete(id);
        stale.add(id);
        reject(new Error('HID helper timeout'));
      }, timeoutMs || 6000)
    };
    pending.set(id, entry);
    proc.stdin.write(JSON.stringify(payload) + '\n');
  });
}

function stopPython() {
  if (!child) return;
  try {
    child.stdin.write(JSON.stringify({ cmd: 'exit' }) + '\n');
  } catch {}
  const proc = child;
  setTimeout(function () {
    try {
      proc.kill();
    } catch {}
  }, 1200);
}

process.on('exit', stopPython);
process.on('SIGTERM', function () {
  stopPython();
  setTimeout(function () {
    process.exit(0);
  }, 300);
});
process.on('SIGINT', stopPython);

const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('close', function () {
  stopPython();
  setTimeout(function () {
    process.exit(0);
  }, 1400);
});
rl.on('line', async function (line) {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    reply({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  const id = request.id;
  try {
    if (request.method === 'led/state') {
      const params = request.params || {};
      const state = String(params.state || 'idle');
      if (state !== 'idle') {
        clearIdleRetry();
        if (await nuphyioRunning()) {
          // Stop the current animation even though the device cannot be written.
          sendCommand({ cmd: 'stop' }, 3000).catch(function () {});
          reply({ jsonrpc: '2.0', id, error: { code: -32000, message: CONFLICT_HINT } });
          return;
        }
      } else {
        clearIdleRetry();
      }
      const command = { cmd: 'state', state };
      if (Array.isArray(params.color) && params.color.length === 3) command.color = params.color;
      if (typeof params.effect === 'string') command.effect = params.effect;
      if (Number.isFinite(params.brightness)) command.brightness = params.brightness;
      if (Number.isFinite(params.blinkMs)) command.blinkMs = params.blinkMs;
      const result = await sendCommand(command, 12000);
      if (result && result.ok) reply({ jsonrpc: '2.0', id, result: { state, mode: result.mode } });
      else {
        if (state === 'idle') scheduleIdleRetry();
        reply({ jsonrpc: '2.0', id, error: { code: -32000, message: String(result && result.error || 'HID write failed') } });
      }
      return;
    }
    if (request.method === 'led/status') {
      const result = await sendCommand({ cmd: 'status' }, 5000);
      if (result && result.ok) reply({ jsonrpc: '2.0', id, result });
      else reply({ jsonrpc: '2.0', id, error: { code: -32000, message: String(result && result.error || 'status failed') } });
      return;
    }
    if (request.method === 'led/test') {
      if (await nuphyioRunning()) {
        reply({ jsonrpc: '2.0', id, error: { code: -32000, message: CONFLICT_HINT } });
        return;
      }
      const result = await sendCommand({ cmd: 'test' }, 20000);
      if (result && result.ok) reply({ jsonrpc: '2.0', id, result: { ok: true } });
      else reply({ jsonrpc: '2.0', id, error: { code: -32000, message: String(result && result.error || 'LED test failed') } });
      return;
    }
    if (request.method === 'led/stop') {
      const result = await sendCommand({ cmd: 'idle' }, 6000);
      reply({ jsonrpc: '2.0', id, result: { ok: !!(result && result.ok) } });
      return;
    }
    reply({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
  } catch (error) {
    reply({
      jsonrpc: '2.0',
      id,
      error: { code: -32000, message: String(error && error.message ? error.message : error) }
    });
  }
});

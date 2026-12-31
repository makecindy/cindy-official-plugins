'use strict';

/**
 * Probes `kimi acp` for available models, per-model reasoning efforts, and
 * supported permission modes without sending any prompt (zero token cost).
 *
 * Key design details:
 *  - Coalesces concurrent probes per resolved `cliPath` so switching binaries
 *    never reuses an outdated in-flight probe result.
 *  - Reserves a dedicated cleanup budget in `finally` for `session/close` and
 *    `session/delete` even when an earlier option switch timed out or failed.
 *  - Note on `yolo`: Cindy's documented harness permission tier ids are
 *    `default` / `acceptEdits` / `auto` / `plan` (Cindy appends its own full
 *    allow option at the end), so `yolo` is intentionally omitted here.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveKimi, spawnKimi, killTree, redactText } = require('./resolve-kimi.cjs');
const { applyConfiguredEnv } = require('./env-store.cjs');

const PROBE_FOLDER = 'cindy-kimi-code-model-list';
const REQUEST_TIMEOUT_MS = 25_000;
const PROBE_TIMEOUT_MS = 55_000;
const CLEANUP_TIMEOUT_MS = 3_000;
const STOP_GRACE_MS = 2_500;
const MAX_MODELS = 200;
const MAX_TEXT = 200;
const MAX_ID = 256;

const CINDY_EFFORTS = Object.freeze(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const CINDY_MODES = Object.freeze({
  default: 'default',
  ask: 'default',
  'accept-edits': 'acceptEdits',
  acceptEdits: 'acceptEdits',
  auto: 'auto',
  plan: 'plan',
});

const MAX_CONCURRENT_PROBES = 2;
const activeProbes = new Map();
const inflightByPath = new Map();
const probeQueue = [];
let runningProbeCount = 0;

function abortActiveProbes() {
  for (const [child, detachedGroup] of activeProbes.entries()) {
    killTree(child, { force: true, detachedGroup });
  }
  activeProbes.clear();
  while (probeQueue.length) {
    const job = probeQueue.shift();
    job.resolve({ supported: true, error: 'cancelled', detail: 'Probe aborted.' });
  }
}

function drainProbeQueue() {
  while (runningProbeCount < MAX_CONCURRENT_PROBES && probeQueue.length > 0) {
    const job = probeQueue.shift();
    if (job.aborted) continue;
    runningProbeCount += 1;
    job.start();
  }
}

function cleanText(value, max) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return undefined;
  return trimmed;
}

function configOptionsOf(sessionResult) {
  return sessionResult && Array.isArray(sessionResult.configOptions) ? sessionResult.configOptions : [];
}

function findModelOption(configOptions) {
  return configOptions.find(
    (entry) => entry && typeof entry === 'object' && entry.type === 'select' && (entry.category === 'model' || entry.id === 'model'),
  );
}

function effortsFromConfigOptions(configOptions) {
  const option = configOptions.find(
    (entry) =>
      entry &&
      typeof entry === 'object' &&
      entry.type === 'select' &&
      (entry.category === 'thought_level' || entry.id === 'thinking' || entry.id === 'reasoning_effort' || entry.id === 'thought_level'),
  );
  if (!option || !Array.isArray(option.options)) return {};
  const values = option.options
    .filter((item) => item && typeof item === 'object' && typeof item.value === 'string')
    .map((item) => item.value.toLowerCase());
  const efforts = CINDY_EFFORTS.filter((level) => values.includes(level));
  if (efforts.length === 0) return {};
  const current = typeof option.currentValue === 'string' ? option.currentValue.toLowerCase() : '';
  return { efforts, ...(efforts.includes(current) ? { defaultEffort: current } : {}) };
}

function modelsFromConfigOptions(configOptions) {
  const option = findModelOption(configOptions);
  if (!option || !Array.isArray(option.options)) return [];
  const models = [];
  const seen = new Set();
  const add = (raw, group) => {
    if (!raw || typeof raw !== 'object' || models.length >= MAX_MODELS) return;
    const id = cleanText(raw.value, MAX_ID);
    const name = cleanText(raw.name, MAX_TEXT) || id;
    if (!id || !name || seen.has(id)) return;
    seen.add(id);
    const description = cleanText(raw.description, MAX_TEXT);
    const groupName = cleanText(group, MAX_TEXT);
    models.push({
      id,
      name,
      ...(description ? { description } : {}),
      ...(groupName ? { group: groupName } : {}),
    });
  };
  for (const item of option.options) {
    if (item && typeof item === 'object' && Array.isArray(item.options)) {
      for (const grouped of item.options) add(grouped, item.name);
    } else {
      add(item);
    }
  }
  return models;
}

function modesFromConfigOptions(configOptions) {
  const option = configOptions.find(
    (entry) => entry && typeof entry === 'object' && entry.type === 'select' && (entry.category === 'mode' || entry.id === 'mode'),
  );
  if (!option || !Array.isArray(option.options)) return { modes: [], defaultMode: undefined };
  const modes = [];
  for (const item of option.options) {
    const mapped = item && typeof item.value === 'string' ? CINDY_MODES[item.value] : undefined;
    if (mapped && !modes.includes(mapped)) modes.push(mapped);
  }
  let defaultMode = typeof option.currentValue === 'string' ? CINDY_MODES[option.currentValue] : undefined;
  if (!defaultMode || !modes.includes(defaultMode)) {
    defaultMode = modes.includes('default') ? 'default' : modes[0];
  }
  return { modes, ...(defaultMode ? { defaultMode } : {}) };
}

function probeFolder() {
  const dir = path.join(os.tmpdir(), PROBE_FOLDER);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function connect(child, deadline) {
  let buffer = '';
  let nextId = 1;
  const pending = new Map();
  let disconnectError = null;

  const failAll = (error) => {
    disconnectError = disconnectError || error;
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message && message.id !== undefined && message.method === undefined && pending.has(message.id)) {
        const entry = pending.get(message.id);
        pending.delete(message.id);
        clearTimeout(entry.timer);
        if (message.error) {
          const err = new Error(redactText(message.error.message || 'kimi acp returned an error', 200));
          err.rpcError = true;
          err.code = message.error.code;
          entry.reject(err);
        } else {
          entry.resolve(message.result || {});
        }
      } else if (!disconnectError && message && message.id !== undefined && typeof message.method === 'string') {
        try {
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Not supported' } }) + '\n');
        } catch { /* ignore */ }
      }
    }
  });
  child.stdin.on('error', failAll);
  child.on('exit', () => failAll(new Error('kimi acp exited')));
  child.on('error', failAll);

  return (method, params, overrideTimeoutMs) =>
    new Promise((resolve, reject) => {
      if (disconnectError) return reject(disconnectError);
      const budget = typeof overrideTimeoutMs === 'number'
        ? overrideTimeoutMs
        : Math.min(deadline - Date.now(), REQUEST_TIMEOUT_MS);
      if (budget <= 0) return reject(new Error('kimi model probe timed out'));
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`kimi acp did not answer ${method}`));
      }, budget);
      pending.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      } catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        reject(error);
      }
    });
}

async function runProbe(cliPath, options) {
  const opts = options || {};
  const cwd = probeFolder();
  const detachedGroup = process.platform !== 'win32';
  const baseEnv = opts.env ? { ...opts.env } : { ...process.env };
  if (opts.accountDir) baseEnv.KIMI_CODE_HOME = opts.accountDir;
  const childEnv = applyConfiguredEnv(baseEnv);
  let child;
  try {
    child = spawnKimi(cliPath, ['acp'], {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: childEnv,
      detached: detachedGroup,
    });
  } catch (error) {
    return { supported: true, error: 'spawn-failed', detail: redactText((error && error.message) || error, 200) };
  }

  activeProbes.set(child, detachedGroup);
  const onExternalAbort = () => {
    killTree(child, { force: true, detachedGroup });
  };
  if (opts.internalSignal) {
    if (opts.internalSignal.aborted) {
      onExternalAbort();
    } else {
      opts.internalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  let stderrTail = '';
  child.stderr.on('data', (chunk) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-1500);
  });

  const call = connect(child, Date.now() + (opts.probeTimeoutMs || PROBE_TIMEOUT_MS));
  let sessionId = null;
  let sessionCaps = {};

  try {
    const init = await call('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'cindy-kimi-code-bridge', version: '0.5.8' },
    });
    sessionCaps = (init.agentCapabilities && init.agentCapabilities.sessionCapabilities) || {};
    const steeringSupported = Boolean(init._meta && init._meta.steering && init._meta.steering.supported === true);

    const result = await call('session/new', { cwd, mcpServers: [] });
    sessionId = typeof result.sessionId === 'string' ? result.sessionId : null;
    const configOptions = configOptionsOf(result);
    const models = modelsFromConfigOptions(configOptions);
    const { modes, defaultMode } = modesFromConfigOptions(configOptions);
    const modelOption = findModelOption(configOptions);
    const currentModel = modelOption && typeof modelOption.currentValue === 'string' ? modelOption.currentValue : null;

    for (const model of models) {
      let modelConfig = model.id === currentModel ? configOptions : null;
      if (!modelConfig && sessionId && modelOption) {
        const switched = await call('session/set_config_option', {
          sessionId,
          configId: modelOption.id,
          value: model.id,
        }).catch((error) => {
          if (!error.rpcError) throw error;
          return null;
        });
        modelConfig = switched ? configOptionsOf(switched) : null;
      }
      if (modelConfig) Object.assign(model, effortsFromConfigOptions(modelConfig));
    }

    return {
      supported: true,
      models,
      modes,
      ...(defaultMode ? { defaultMode } : {}),
      agentVersion: init.agentInfo && typeof init.agentInfo.version === 'string' ? init.agentInfo.version : undefined,
      capabilities: {
        loadSession: Boolean(init.agentCapabilities && init.agentCapabilities.loadSession),
        mcpHttp: Boolean(init.agentCapabilities && init.agentCapabilities.mcpCapabilities && init.agentCapabilities.mcpCapabilities.http),
        image: Boolean(init.agentCapabilities && init.agentCapabilities.promptCapabilities && init.agentCapabilities.promptCapabilities.image),
        fork: Boolean(sessionCaps.fork),
        resume: Boolean(sessionCaps.resume),
        steering: steeringSupported,
      },
    };
  } catch (error) {
    const authHint =
      (error && error.code === -32000) ||
      /auth|login|unauthorized|sign.?in|credential/i.test(`${error && error.message} ${stderrTail}`);
    return {
      supported: true,
      error: authHint ? 'not-signed-in' : 'probe-failed',
      detail: redactText((error && error.message) || stderrTail || error, 240),
    };
  } finally {
    if (sessionId && child.exitCode === null && child.signalCode === null) {
      if (sessionCaps.close) {
        await call('session/close', { sessionId }, CLEANUP_TIMEOUT_MS).catch((err) => {
          process.stderr.write(`[kimi-code-bridge models] close failed: ${redactText(err && err.message, 120)}\n`);
        });
      }
      if (sessionCaps.delete) {
        await call('session/delete', { sessionId }, CLEANUP_TIMEOUT_MS).catch((err) => {
          process.stderr.write(`[kimi-code-bridge models] delete failed: ${redactText(err && err.message, 120)}\n`);
        });
      }
    }
    if (opts.internalSignal) opts.internalSignal.removeEventListener('abort', onExternalAbort);
    try { child.stdin.end(); } catch { /* ignore */ }
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise((resolveExit) => {
        let done = false;
        const finishExit = () => {
          if (done) return;
          done = true;
          clearTimeout(graceTimer);
          clearTimeout(hardTimer);
          activeProbes.delete(child);
          resolveExit();
        };
        const graceTimer = setTimeout(() => {
          killTree(child, { force: true, detachedGroup });
        }, STOP_GRACE_MS);
        graceTimer.unref?.();
        const hardTimer = setTimeout(finishExit, STOP_GRACE_MS + 1500);
        hardTimer.unref?.();
        child.once('exit', finishExit);
        child.once('close', finishExit);
      });
    } else {
      activeProbes.delete(child);
    }
  }
}

function listModels(options) {
  const opts = options || {};
  const signal = opts.signal || null;
  if (signal && signal.aborted) {
    return Promise.resolve({ supported: true, error: 'cancelled', detail: 'Probe cancelled.' });
  }
  const cliPath = opts.cliPath || resolveKimi(opts);
  if (!cliPath) return Promise.resolve({ supported: false, reason: 'not-installed' });
  const acctKey = opts.accountDir ? (process.platform === 'win32' ? String(opts.accountDir).toLowerCase() : String(opts.accountDir)) : '';
  const key = `${process.platform === 'win32' ? cliPath.toLowerCase() : cliPath}\0${acctKey}`;

  let entry = opts.bypassInflight ? null : inflightByPath.get(key);
  if (!entry) {
    const internalCtrl = new AbortController();
    const job = {
      aborted: false,
      resolve: null,
      start: () => {
        runProbe(cliPath, { ...opts, internalSignal: internalCtrl.signal })
          .finally(() => {
            runningProbeCount = Math.max(0, runningProbeCount - 1);
            if (inflightByPath.get(key) === entry) inflightByPath.delete(key);
            drainProbeQueue();
          })
          .then(
            (res) => job.resolve(res),
            (err) => job.resolve({ supported: true, error: 'probe-failed', detail: redactText(err && err.message, 200) }),
          );
      },
    };
    const promise = new Promise((res) => { job.resolve = res; });
    entry = {
      key,
      promise,
      internalCtrl,
      job,
      subscribers: 0,
      cancelled: false,
    };
    if (!opts.bypassInflight) {
      inflightByPath.set(key, entry);
    }
    probeQueue.push(job);
    drainProbeQueue();
  }

  entry.subscribers += 1;
  if (!signal) {
    return entry.promise.finally(() => {
      entry.subscribers = Math.max(0, entry.subscribers - 1);
    });
  }

  return new Promise((resolve) => {
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      signal.removeEventListener('abort', onAbort);
      entry.subscribers = Math.max(0, entry.subscribers - 1);
    };
    const onAbort = () => {
      release();
      if (entry.subscribers === 0 && !entry.cancelled) {
        entry.cancelled = true;
        entry.job.aborted = true;
        entry.internalCtrl.abort();
        const qi = probeQueue.indexOf(entry.job);
        if (qi !== -1) probeQueue.splice(qi, 1);
        if (inflightByPath.get(key) === entry) inflightByPath.delete(key);
      }
      resolve({ supported: true, error: 'cancelled', detail: 'Probe cancelled.' });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    entry.promise.then(
      (res) => {
        if (released) return;
        release();
        resolve(res);
      },
      (err) => {
        if (released) return;
        release();
        resolve({ supported: true, error: 'probe-failed', detail: redactText(err && err.message, 200) });
      },
    );
  });
}

module.exports = {
  listModels,
  modelsFromConfigOptions,
  effortsFromConfigOptions,
  modesFromConfigOptions,
  abortActiveProbes,
};

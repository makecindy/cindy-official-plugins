'use strict';

/**
 * Probes Kiro CLI's available models, reasoning levels, and working modes over ACP,
 * using a single dedicated probe directory and never sending `session/prompt` (zero
 * model invocations).
 *
 * Supports both:
 *   - ACP V3 standard `configOptions` (both inline in `session/new` and delivered
 *     asynchronously via `session/update` `config_option_update`, including Kiro's
 *     per-model `_meta.kiro.effortLevels` / `defaultEffortLevel` metadata)
 *   - ACP V2 legacy `session/new` fields (`result.models.availableModels` and `result.modes.availableModes`)
 *
 * When Kiro advertises `sessionCapabilities.delete`, temporary probe sessions are closed
 * and deleted so the user's Kiro session list stays clean.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { classifyCindyError, detectDefaultShellType } = require('./bridge.js');
const {
  classifyModelGroup,
  formatContextShort,
  killTree,
  parseListModelsJson,
  resolveKiroLaunchChoice,
  runKiroCommand,
  spawnKiro,
} = require('./resolve-kiro.js');

const PROBE_FOLDER = 'cindy-kiro-model-list';
const REQUEST_TIMEOUT_MS = 30_000;
const PROBE_TIMEOUT_MS = 60_000;
const MODEL_UPDATE_WAIT_MS = 6_000;
const CLI_CATALOG_TIMEOUT_MS = 10_000;
const STOP_GRACE_MS = 3_000;
const MAX_MODELS = 200;
const MAX_TEXT = 200;
const MAX_ID = 256;
const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const MODES = ['default', 'acceptEdits', 'auto', 'plan'];

function text(value, max) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= max ? trimmed : undefined;
}

function modeKey(value) {
  return String(value || '').toLowerCase().replace(/[-_\s]/g, '');
}

function isAuthRequiredError(error) {
  if (!error) return false;
  if (error.code === -32000) {
    return (error.data?._meta?.cindy?.kind ?? classifyCindyError(error)?.kind) === 'auth-required';
  }
  const message = String(error.message || '');
  return /\bauthentication\s+required\b|\bnot\s+logged\s+in\b|\bunauthenticated\b|\blogin\s+required\b/i.test(message);
}

function findModelOption(configOptions) {
  if (!Array.isArray(configOptions)) return undefined;
  return configOptions.find((entry) =>
    entry && typeof entry === 'object' && entry.type === 'select' && (entry.category === 'model' || entry.id === 'model'));
}

function effortsFromValues(rawValues, currentValue) {
  if (!Array.isArray(rawValues)) return {};
  const values = rawValues
    .filter((item) => typeof item === 'string')
    .map((item) => item.toLowerCase());
  const efforts = EFFORTS.filter((level) => values.includes(level));
  if (efforts.length === 0) return {};
  const current = typeof currentValue === 'string' ? currentValue.toLowerCase() : '';
  return { efforts, ...(efforts.includes(current) ? { defaultEffort: current } : {}) };
}

function effortsFromConfigOptions(configOptions) {
  if (!Array.isArray(configOptions)) return {};
  const option = configOptions.find((entry) => entry && typeof entry === 'object' && entry.type === 'select'
    && (entry.category === 'thought_level'
      || entry.id === 'thought_level'
      || entry.id === 'reasoning_effort'
      || entry.id === 'effortLevel'
      || entry.id === 'effort'));
  if (!option || !Array.isArray(option.options)) return {};
  const rawValues = option.options
    .filter((item) => item && typeof item === 'object' && typeof item.value === 'string')
    .map((item) => item.value);
  return effortsFromValues(rawValues, option.currentValue);
}

/**
 * Kiro V3 attaches `_meta.kiro.{hasEffort, effortLevels, defaultEffortLevel}` directly
 * onto each model option, avoiding slow per-model switching when available.
 */
function effortsFromKiroModelMeta(raw) {
  const kiro = raw && typeof raw === 'object' && raw._meta && typeof raw._meta === 'object' && raw._meta.kiro
    ? raw._meta.kiro
    : null;
  if (!kiro || typeof kiro !== 'object' || typeof kiro.hasEffort !== 'boolean') {
    return null;
  }
  if (!kiro.hasEffort) return {};
  return effortsFromValues(kiro.effortLevels, kiro.defaultEffortLevel);
}

function modelsFromConfigOptions(configOptions) {
  const option = findModelOption(configOptions);
  if (!option || !Array.isArray(option.options)) return [];
  const models = [];
  const seen = new Set();
  const add = (raw, group) => {
    if (!raw || typeof raw !== 'object' || models.length >= MAX_MODELS) return;
    const id = text(raw.value, MAX_ID);
    const name = text(raw.name, MAX_TEXT) || id;
    if (!id || !name || seen.has(id)) return;
    seen.add(id);
    const description = text(raw.description, MAX_TEXT);
    const groupName = text(group, MAX_TEXT);
    const metaEfforts = effortsFromKiroModelMeta(raw);
    const model = {
      id,
      name,
      ...(description ? { description } : {}),
      ...(groupName ? { group: groupName } : {}),
      ...(metaEfforts || {}),
    };
    models.push(model);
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

function modelHasExplicitEffortMeta(configOptions, modelId) {
  const option = findModelOption(configOptions);
  if (!option || !Array.isArray(option.options)) return false;
  const items = [];
  for (const item of option.options) {
    if (item && typeof item === 'object' && Array.isArray(item.options)) {
      items.push(...item.options);
    } else {
      items.push(item);
    }
  }
  const found = items.find((item) => item && typeof item === 'object' && text(item.value, MAX_ID) === modelId);
  return Boolean(found && effortsFromKiroModelMeta(found) !== null);
}

function modelsFromLegacySession(sessionResult) {
  const container = sessionResult && typeof sessionResult === 'object' ? sessionResult.models : null;
  const available = container && Array.isArray(container.availableModels) ? container.availableModels : null;
  if (!available) return [];
  const models = [];
  const seen = new Set();
  for (const raw of available) {
    if (!raw || typeof raw !== 'object' || models.length >= MAX_MODELS) continue;
    const id = text(raw.modelId || raw.id || raw.value, MAX_ID);
    const name = text(raw.name, MAX_TEXT) || id;
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    const description = text(raw.description, MAX_TEXT);
    models.push({ id, name, ...(description ? { description } : {}) });
  }
  return models;
}

/**
 * Keep mode metadata only when at least one non-plan interactive mode matches Cindy's
 * permission mode IDs (`default` / `acceptEdits` / `auto`), so Cindy's menu never drops
 * normal interactive mode in favor of `plan`-only (e.g. Kiro uses `vibe` for default).
 */
function normalizePublishedModes(modes, defaultMode) {
  if (!Array.isArray(modes) || modes.length === 0) return {};
  const hasExecutionMode = modes.some((mode) => mode !== 'plan');
  if (!hasExecutionMode) return {};
  return { modes, ...(defaultMode && modes.includes(defaultMode) ? { defaultMode } : {}) };
}

function modesFromConfigOptions(configOptions) {
  if (!Array.isArray(configOptions)) return {};
  const option = configOptions.find((entry) => entry && typeof entry === 'object' && entry.type === 'select'
    && (entry.category === 'mode' || entry.id === 'mode'));
  if (!option || !Array.isArray(option.options)) return {};
  const modes = [];
  let defaultMode;
  for (const item of option.options) {
    if (!item || typeof item !== 'object' || typeof item.value !== 'string') continue;
    const mode = MODES.find((candidate) => modeKey(candidate) === modeKey(item.value));
    if (!mode || modes.includes(mode)) continue;
    modes.push(mode);
    if (item.value === option.currentValue) defaultMode = mode;
  }
  return normalizePublishedModes(modes, defaultMode);
}

function modesFromLegacySession(sessionResult) {
  const container = sessionResult && typeof sessionResult === 'object' ? sessionResult.modes : null;
  const available = container && Array.isArray(container.availableModes) ? container.availableModes : null;
  if (!available) return {};
  const modes = [];
  let defaultMode;
  for (const item of available) {
    if (!item || typeof item !== 'object') continue;
    const rawId = typeof item.id === 'string' ? item.id : (typeof item.value === 'string' ? item.value : '');
    const mode = MODES.find((candidate) => modeKey(candidate) === modeKey(rawId));
    if (!mode || modes.includes(mode)) continue;
    modes.push(mode);
    if (rawId === container.currentModeId) defaultMode = mode;
  }
  return normalizePublishedModes(modes, defaultMode);
}

function probeFolder() {
  const dir = path.join(os.tmpdir(), PROBE_FOLDER);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function connect(child, deadline, onNotification) {
  let buffer = '';
  let nextId = 1;
  const pending = new Map();
  let disconnectError;
  const failAll = (error) => {
    disconnectError ??= error;
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(error);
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
      try { message = JSON.parse(line); } catch { continue; }
      if (message && message.id !== undefined && message.method === undefined && pending.has(message.id)) {
        const entry = pending.get(message.id);
        pending.delete(message.id);
        clearTimeout(entry.timer);
        if (message.error) {
          entry.reject(Object.assign(
            new Error(message.error.message || 'kiro-cli returned an error'),
            { rpcError: true, code: message.error.code, data: message.error.data },
          ));
        } else {
          entry.resolve(message.result || {});
        }
      } else if (message && message.id === undefined && typeof message.method === 'string') {
        if (typeof onNotification === 'function') onNotification(message);
      } else if (!disconnectError && message && message.id !== undefined && typeof message.method === 'string') {
        try {
          const reply = message.method === '_kiro/terminal/shell_type'
            ? { jsonrpc: '2.0', id: message.id, result: { shellType: detectDefaultShellType() } }
            : { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Not supported' } };
          child.stdin.write(JSON.stringify(reply) + '\n');
        } catch {
          // ignore write errors during shutdown
        }
      }
    }
  });
  child.stdin.on('error', failAll);
  child.on('exit', () => failAll(new Error('kiro-cli exited')));
  child.on('error', failAll);
  return (method, params) => new Promise((resolve, reject) => {
    if (disconnectError) return reject(disconnectError);
    const remaining = deadline - performance.now();
    if (remaining <= 0) return reject(new Error('kiro-cli model probe timed out'));
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`kiro-cli did not answer ${method}`));
    }, Math.min(remaining, REQUEST_TIMEOUT_MS));
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

function formatEnrichedDescription(baseDesc, catalogEntry) {
  const parts = [];
  if (catalogEntry) {
    const ctx = formatContextShort(catalogEntry.contextWindowTokens);
    if (ctx) parts.push(`${ctx} ctx`);
    if (typeof catalogEntry.rateMultiplier === 'number' && Number.isFinite(catalogEntry.rateMultiplier)) {
      const rateStr = `${Number.isInteger(catalogEntry.rateMultiplier) ? catalogEntry.rateMultiplier : catalogEntry.rateMultiplier}x`;
      const unit = catalogEntry.rateUnit ? ` ${catalogEntry.rateUnit}` : '';
      parts.push(`${rateStr}${unit}`);
    }
  }
  const cleanedBase = text(baseDesc, MAX_TEXT);
  if (cleanedBase) parts.push(cleanedBase);
  const joined = parts.join(' · ').trim();
  return joined ? joined.slice(0, MAX_TEXT) : undefined;
}

async function fetchCliModelCatalog(kiroPath, options) {
  try {
    const res = await runKiroCommand(
      kiroPath,
      ['chat', '--list-models', '-f', 'json'],
      CLI_CATALOG_TIMEOUT_MS,
      {
        cwd: (options && options.cwd) || probeFolder(),
        env: options && options.env,
        onSpawn: options && options.onSpawn,
      },
    );
    if (!res.ok) return null;
    const parsed = parseListModelsJson(res.stdout);
    if (!parsed || parsed.models.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

function waitForProbeExit(child, timeoutMs) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const finish = (exited) => {
      clearTimeout(timer);
      child.off('exit', onExit);
      resolve(exited);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once('exit', onExit);
  });
}

// Use a private, empty working directory for sign-in checks so a project
// cannot supply workspace configuration to the new session.
async function verifyExistingSession(kiroPath, options) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-kiro-login-'));
  try {
    const result = await listModels({}, { ...options, kiroPath, cwd, verifySessionOnly: true, probeTimeoutMs: 8000 });
    return result.supported;
  } finally {
    // A lingering filesystem lock must not replace the ACP verification result.
    try {
      fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 });
    } catch {
      // Best-effort cleanup: report without exposing the path or account data.
      console.warn('[kiro-acp] Could not remove the temporary sign-in probe directory.');
    }
  }
}

async function listModels(params, options) {
  const kiroPath = (options && options.kiroPath) || resolveKiroLaunchChoice(options).path;
  if (!kiroPath) return { supported: false, reason: 'not-installed' };
  const cwd = (options && options.cwd) || probeFolder();
  const cliCatalogPromise = options?.verifySessionOnly || options?.skipCliCatalog
    ? Promise.resolve(null)
    : fetchCliModelCatalog(kiroPath, options);
  if (options?.catalogOnly) {
    const catalog = await cliCatalogPromise;
    if (!catalog) return { supported: false, reason: 'catalog-failed' };
    const verified = options.verified;
    const previous = new Map(verified?.models.map(m => [m.id, m]));
    const models = catalog.models.map(entry => {
      const { id, name } = entry;
      const model = { id, name, group: classifyModelGroup(id) };
      const description = formatEnrichedDescription(entry.description, entry);
      if (description) model.description = description;
      const old = previous.get(id);
      if (old?.efforts?.length) {
        model.efforts = old.efforts;
        if (old.efforts.includes(old.defaultEffort)) model.defaultEffort = old.defaultEffort;
      }
      return model;
    });
    const result = { supported: true, models };
    if (verified?.modes?.length) {
      result.modes = verified.modes;
      if (result.modes.includes(verified.defaultMode)) result.defaultMode = verified.defaultMode;
    }
    return result;
  }
  const child = spawnKiro(kiroPath, ['acp'], options);
  if (options && typeof options.onSpawn === 'function') options.onSpawn(child);
  child.stderr.resume();

  const deadline = performance.now() + ((options && options.probeTimeoutMs) || PROBE_TIMEOUT_MS);
  const modelUpdateWaitMs = (options && options.modelUpdateWaitMs) || MODEL_UPDATE_WAIT_MS;

  let latestConfigOptions = null;
  let resolveModelsUpdate = null;

  const call = connect(child, deadline, (notification) => {
    if (notification.method !== 'session/update') return;
    const update = notification.params && notification.params.update;
    if (!update || update.sessionUpdate !== 'config_option_update' || !Array.isArray(update.configOptions)) return;
    latestConfigOptions = update.configOptions;
    if (resolveModelsUpdate && findModelOption(latestConfigOptions)) {
      const done = resolveModelsUpdate;
      resolveModelsUpdate = null;
      done(latestConfigOptions);
    }
  });

  try {
    const init = await call('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'cindy-kiro-acp-plugin', version: '0.1.0' },
    });
    const sessionCaps = (init.agentCapabilities && init.agentCapabilities.sessionCapabilities) || {};
    const previous = params && typeof params.sessionId === 'string' && params.sessionId ? params.sessionId : null;
    let result = null;
    let sessionId = null;
    let createdNew = false;

    if (previous && sessionCaps.resume) {
      try {
        result = await call('session/resume', { sessionId: previous, cwd, mcpServers: [] });
        sessionId = previous;
      } catch (error) {
        if (isAuthRequiredError(error)) return { supported: false, reason: 'not-signed-in' };
        if (!error.rpcError) throw error;
        result = null;
      }
    }
    if (!result) {
      try {
        result = await call('session/new', { cwd, mcpServers: [] });
        createdNew = true;
      } catch (error) {
        if (isAuthRequiredError(error)) return { supported: false, reason: 'not-signed-in' };
        throw error;
      }
      sessionId = typeof result.sessionId === 'string' ? result.sessionId : null;
    }

    async function closeProbeSession() {
      if (sessionId && sessionCaps.close) {
        await call('session/close', { sessionId }).catch(() => {});
      }
      if (createdNew && sessionId && sessionCaps.delete) {
        return call('session/delete', { sessionId }).then(() => true, () => false);
      }
      return false;
    }

    if (options?.verifySessionOnly) {
      if (!sessionId?.trim()) return { supported: false, reason: 'invalid-session' };
      await closeProbeSession();
      return { supported: true };
    }

    // Prefer the richest configOptions: an async `config_option_update` with `model`
    // may arrive right before or shortly after `session/new` resolves.
    let activeConfigOptions = findModelOption(latestConfigOptions)
      ? latestConfigOptions
      : (Array.isArray(result.configOptions) ? result.configOptions : latestConfigOptions);

    if (!findModelOption(activeConfigOptions) && modelsFromLegacySession(result).length === 0) {
      const waitBudget = Math.min(modelUpdateWaitMs, Math.max(0, deadline - performance.now()));
      if (waitBudget > 0) {
        const updated = await new Promise((resolve) => {
          if (findModelOption(latestConfigOptions)) {
            resolve(latestConfigOptions);
            return;
          }
          const timer = setTimeout(() => {
            resolveModelsUpdate = null;
            resolve(latestConfigOptions);
          }, waitBudget);
          const onExit = () => {
            clearTimeout(timer);
            resolveModelsUpdate = null;
            resolve(latestConfigOptions);
          };
          child.once('exit', onExit);
          resolveModelsUpdate = (opts) => {
            clearTimeout(timer);
            child.off('exit', onExit);
            resolve(opts);
          };
        });
        if (Array.isArray(updated)) activeConfigOptions = updated;
      }
    }

    const configModels = modelsFromConfigOptions(activeConfigOptions);
    const models = configModels.length > 0 ? configModels : modelsFromLegacySession(result);
    const configModes = modesFromConfigOptions(activeConfigOptions);
    const modeInfo = configModes.modes ? configModes : modesFromLegacySession(result);

    const modelOption = findModelOption(activeConfigOptions);
    const current = modelOption && typeof modelOption.currentValue === 'string' ? modelOption.currentValue : null;
    if (modelOption && configModels.length > 0) {
      for (const model of models) {
        if (modelHasExplicitEffortMeta(activeConfigOptions, model.id)) continue;
        let configOptions = model.id === current ? activeConfigOptions : null;
        if (!configOptions && sessionId) {
          const switched = await call('session/set_config_option', {
            sessionId,
            configId: modelOption.id,
            value: model.id,
          }).catch((error) => {
            if (!error.rpcError) throw error;
            return null;
          });
          configOptions = switched && Array.isArray(switched.configOptions) ? switched.configOptions : null;
        }
        Object.assign(model, effortsFromConfigOptions(configOptions));
      }
    }

    const deletedSession = await closeProbeSession();

    const cliCatalog = await cliCatalogPromise;
    if (cliCatalog && Array.isArray(cliCatalog.models) && cliCatalog.models.length > 0) {
      const catalogMap = new Map(cliCatalog.models.map((entry) => [entry.id, entry]));
      for (const model of models) {
        const entry = catalogMap.get(model.id);
        if (entry) {
          const enriched = formatEnrichedDescription(model.description, entry);
          if (enriched) model.description = enriched;
        }
        if (!model.group) {
          const grp = classifyModelGroup(model.id);
          if (grp) model.group = grp;
        }
      }
    }

    return {
      supported: true,
      models,
      ...modeInfo,
      ...(sessionId && !deletedSession ? { sessionId } : {}),
    };
  } finally {
    try { child.stdin.end(); } catch { /* already closed */ }
    if (options?.verifySessionOnly) {
      // Windows can keep the private cwd locked until the ACP process exits.
      // Bound both graceful shutdown and the wait after forced termination.
      if (!await waitForProbeExit(child, STOP_GRACE_MS)) {
        killTree(child, 'SIGKILL');
        await waitForProbeExit(child, STOP_GRACE_MS);
      }
    } else if (child.exitCode === null && child.signalCode === null) {
      const timer = setTimeout(() => killTree(child, 'SIGKILL'), STOP_GRACE_MS);
      if (typeof timer.unref === 'function') timer.unref();
      child.once('exit', () => clearTimeout(timer));
    }
  }
}

module.exports = {
  EFFORTS,
  MODES,
  effortsFromConfigOptions,
  effortsFromKiroModelMeta,
  isAuthRequiredError,
  listModels,
  verifyExistingSession,
  modelsFromConfigOptions,
  modelsFromLegacySession,
  modesFromConfigOptions,
  modesFromLegacySession,
  probeFolder,
};

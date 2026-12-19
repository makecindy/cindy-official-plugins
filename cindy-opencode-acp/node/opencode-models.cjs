'use strict';

/**
 * Fast, zero-token model, effort, and mode discovery for OpenCode.
 *
 * Avoids looping `session/set_config_option` over 200+ models (which causes 45s timeouts):
 *   1. Performs a single lightweight `opencode acp` handshake (`initialize` + `session/new` in an
 *      isolated empty temp directory) to obtain `agentInfo.version`, `configOptions.model`
 *      (all model IDs and human-readable display names), the active model's `thought_level`,
 *      and `mode` options, then immediately cleans up the probe session (`session/delete` /
 *      `session/close`).
 *   2. In parallel, runs `opencode debug config` to extract per-provider display names and
 *      per-model `capabilities.reasoning.effort` / `variants` effort levels, and `opencode models`
 *      to cross-complete any models missing from the ACP option list.
 *   3. Groups models by provider so the plugin can filter providers down to Cindy's 200-model limit.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { killTree, resolveOpencode, runOpencodeCommand, spawnOpencode } = require('./resolve-opencode.cjs');

const REQUEST_TIMEOUT_MS = 15_000;
const PROBE_TIMEOUT_MS = 25_000;
const COMMAND_TIMEOUT_MS = 12_000;
const MAX_COMMAND_BYTES = 16 * 1024 * 1024;
const STOP_GRACE_MS = 2_000;
const MAX_TEXT = 200;
const MAX_ID = 256;
/** Cindy reasoning levels, low -> high. */
const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const VALID_MODES = ['default', 'acceptEdits', 'auto', 'plan'];

function text(value, max) {
  return typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : undefined;
}

function normalizeEfforts(rawList) {
  if (!Array.isArray(rawList)) return [];
  const lower = new Set(
    rawList
      .filter((item) => typeof item === 'string')
      .map((item) => item.trim().toLowerCase()),
  );
  return EFFORTS.filter((level) => lower.has(level));
}

function findConfigOption(configOptions, categoryOrId) {
  if (!Array.isArray(configOptions)) return undefined;
  return configOptions.find(
    (entry) =>
      entry &&
      typeof entry === 'object' &&
      entry.type === 'select' &&
      (entry.category === categoryOrId || entry.id === categoryOrId),
  );
}

function effortsFromConfigOptions(configOptions) {
  if (!Array.isArray(configOptions)) return {};
  const option = configOptions.find(
    (entry) =>
      entry &&
      typeof entry === 'object' &&
      entry.type === 'select' &&
      (entry.category === 'thought_level' || entry.id === 'effort' || entry.id === 'thought_level' || entry.id === 'reasoning_effort'),
  );
  if (!option || !Array.isArray(option.options)) return {};
  const efforts = normalizeEfforts(
    option.options
      .filter((item) => item && typeof item === 'object' && typeof item.value === 'string')
      .map((item) => item.value),
  );
  if (efforts.length === 0) return {};
  const current = typeof option.currentValue === 'string' ? option.currentValue.trim().toLowerCase() : '';
  return { efforts, ...(efforts.includes(current) ? { defaultEffort: current } : {}) };
}

function mapOpencodeModeToCindy(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (v === 'build' || v === 'default') return 'default';
  if (v === 'accept-edits' || v === 'acceptEdits') return 'acceptEdits';
  if (v === 'auto') return 'auto';
  if (v === 'plan') return 'plan';
  return null;
}

function modesFromConfigOptions(configOptions) {
  const option = findConfigOption(configOptions, 'mode');
  if (!option || !Array.isArray(option.options)) return {};
  const modes = [];
  for (const item of option.options) {
    if (!item || typeof item !== 'object') continue;
    const mapped = mapOpencodeModeToCindy(item.value);
    if (mapped && VALID_MODES.includes(mapped) && !modes.includes(mapped)) {
      modes.push(mapped);
    }
  }
  if (modes.length === 0) return {};
  const mappedDefault = mapOpencodeModeToCindy(option.currentValue);
  const defaultMode = mappedDefault && modes.includes(mappedDefault) ? mappedDefault : modes[0];
  return { modes, defaultMode };
}

function hostnameOf(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || rawUrl.length > 512) return undefined;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.hostname ? parsed.hostname.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Parse `opencode debug config` stdout JSON.
 * Supports both array-of-documents (`[{ type: "document", info: { providers } }]`)
 * and direct object shapes (`{ providers }` / `{ provider }`).
 */
function parseDebugConfig(stdout) {
  const providerNames = new Map();
  const providerHosts = new Map();
  const modelMeta = new Map();
  if (typeof stdout !== 'string' || !stdout.trim()) {
    return { providerNames, providerHosts, modelMeta };
  }
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { providerNames, providerHosts, modelMeta };
  }
  const docs = Array.isArray(parsed) ? parsed : [parsed];
  for (const doc of docs) {
    if (!doc || typeof doc !== 'object') continue;
    const containers = [doc.info, doc].filter((c) => c && typeof c === 'object');
    for (const container of containers) {
      const provs = container.providers || container.provider;
      if (!provs || typeof provs !== 'object') continue;
      for (const [providerId, provider] of Object.entries(provs)) {
        if (!provider || typeof provider !== 'object') continue;
        const pName = text(provider.name, MAX_TEXT);
        if (pName && !providerNames.has(providerId)) providerNames.set(providerId, pName);
        const host = hostnameOf(provider.options && (provider.options.baseURL || provider.options.baseUrl)) || hostnameOf(provider.api);
        if (host && !providerHosts.has(providerId)) providerHosts.set(providerId, host);
        if (!provider.models || typeof provider.models !== 'object') continue;
        for (const [modelKey, modelCfg] of Object.entries(provider.models)) {
          if (!modelCfg || typeof modelCfg !== 'object') continue;
          const fullId = modelKey.includes('/') ? modelKey : `${providerId}/${modelKey}`;
          const reasoning = modelCfg.capabilities && modelCfg.capabilities.reasoning;
          let rawEfforts = [];
          if (reasoning && Array.isArray(reasoning.effort)) {
            rawEfforts = reasoning.effort;
          } else if (reasoning && typeof reasoning.effort === 'string') {
            rawEfforts = [reasoning.effort];
          } else if (modelCfg.variants && typeof modelCfg.variants === 'object') {
            rawEfforts = Object.keys(modelCfg.variants);
          }
          const efforts = normalizeEfforts(rawEfforts);
          const rawDefault = reasoning && typeof reasoning.defaultEffort === 'string'
            ? reasoning.defaultEffort.trim().toLowerCase()
            : typeof modelCfg.defaultEffort === 'string'
              ? modelCfg.defaultEffort.trim().toLowerCase()
              : undefined;
          const prev = modelMeta.get(fullId) || {};
          const mergedEfforts = efforts.length ? efforts : prev.efforts;
          const mergedName = text(modelCfg.name, MAX_TEXT) || prev.name;
          const mergedDefault = rawDefault && mergedEfforts && mergedEfforts.includes(rawDefault)
            ? rawDefault
            : prev.defaultEffort;
          modelMeta.set(fullId, {
            ...(mergedName ? { name: mergedName } : {}),
            ...(mergedEfforts && mergedEfforts.length ? { efforts: mergedEfforts } : {}),
            ...(mergedDefault ? { defaultEffort: mergedDefault } : {}),
          });
        }
      }
    }
  }
  return { providerNames, providerHosts, modelMeta };
}

function parseOpencodeModelsOutput(stdout) {
  if (typeof stdout !== 'string' || !stdout.trim()) return [];
  const ids = [];
  const seen = new Set();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || /\s/.test(line) || !line.includes('/')) continue;
    if (line.length > MAX_ID || seen.has(line)) continue;
    seen.add(line);
    ids.push(line);
  }
  return ids;
}

function splitProviderAndModelName(id, rawName, providerNames, explicitGroup) {
  const slashIdx = id.indexOf('/');
  const providerId = slashIdx > 0 ? id.slice(0, slashIdx) : 'opencode';
  const fallbackModelName = slashIdx > 0 ? id.slice(slashIdx + 1) : id;
  const configProvName = providerNames.get(providerId);

  let group = text(explicitGroup, MAX_TEXT) || configProvName;
  const raw = text(rawName, MAX_TEXT);
  let name = raw;

  if (raw && raw.includes(' / ')) {
    const sep = raw.indexOf(' / ');
    const prefix = text(raw.slice(0, sep), MAX_TEXT);
    const suffix = text(raw.slice(sep + 3), MAX_TEXT);
    if (!group && prefix) group = prefix;
    if (suffix) {
      name = raw;
    } else {
      name = text(`${group || providerId} / ${fallbackModelName}`, MAX_TEXT) || fallbackModelName;
    }
  } else {
    const resolvedGroup = group || providerId;
    const baseName = raw || fallbackModelName;
    const lowerBase = baseName.toLowerCase();
    const alreadyPrefixed =
      lowerBase.startsWith(`${resolvedGroup.toLowerCase()} / `) ||
      lowerBase.startsWith(`${providerId.toLowerCase()} / `);
    name = alreadyPrefixed
      ? baseName
      : text(`${resolvedGroup} / ${baseName}`, MAX_TEXT) || baseName;
  }

  return {
    providerId,
    group: group || providerId,
    name: name || fallbackModelName,
  };
}

function learnProviderNamesFromAcp(acpItems, providerNames) {
  for (const item of acpItems) {
    if (!item || typeof item.id !== 'string' || !item.rawName) continue;
    const slashIdx = item.id.indexOf('/');
    const providerId = slashIdx > 0 ? item.id.slice(0, slashIdx) : 'opencode';
    if (providerNames.has(providerId)) continue;
    if (item.explicitGroup) {
      providerNames.set(providerId, item.explicitGroup);
      continue;
    }
    const sep = item.rawName.indexOf(' / ');
    if (sep > 0) {
      const prefix = text(item.rawName.slice(0, sep), MAX_TEXT);
      if (prefix) providerNames.set(providerId, prefix);
    }
  }
}

function clusterAndSortModels(models) {
  const byProvider = new Map();
  for (const model of models) {
    let bucket = byProvider.get(model.providerId);
    if (!bucket) {
      bucket = { id: model.providerId, name: model.group || model.providerId, models: [] };
      byProvider.set(model.providerId, bucket);
    }
    bucket.models.push(model);
  }
  const clustered = [];
  const providers = [];
  for (const bucket of byProvider.values()) {
    bucket.models.sort((a, b) =>
      a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) ||
      a.id.localeCompare(b.id, 'en'));
    clustered.push(...bucket.models);
    providers.push({ id: bucket.id, name: bucket.name, modelCount: bucket.models.length });
  }
  return { models: clustered, providers };
}

function rawModelsFromConfigOptions(configOptions) {
  const option = findConfigOption(configOptions, 'model');
  if (!option || !Array.isArray(option.options)) return { currentValue: null, items: [] };
  const items = [];
  const pushItem = (raw, explicitGroup) => {
    if (!raw || typeof raw !== 'object') return;
    const id = text(raw.value, MAX_ID);
    if (!id) return;
    items.push({
      id,
      rawName: text(raw.name, MAX_TEXT),
      description: text(raw.description, MAX_TEXT),
      explicitGroup: text(explicitGroup, MAX_TEXT),
    });
  };
  for (const entry of option.options) {
    if (entry && typeof entry === 'object' && Array.isArray(entry.options)) {
      for (const child of entry.options) pushItem(child, entry.name);
    } else {
      pushItem(entry, undefined);
    }
  }
  return {
    currentValue: text(option.currentValue, MAX_ID) || null,
    items,
  };
}

function combineProbeResults({ acpResult, debugConfigResult, cliModelsResult }) {
  const rawProviderNames = (debugConfigResult && debugConfigResult.providerNames) || new Map();
  const providerNames = new Map(rawProviderNames);
  const modelMeta = (debugConfigResult && debugConfigResult.modelMeta) || new Map();
  const acpItems = acpResult && Array.isArray(acpResult.rawModels) ? acpResult.rawModels : [];
  const cliIds = Array.isArray(cliModelsResult) ? cliModelsResult : [];
  const currentModelId = acpResult ? acpResult.currentModelId : null;
  const currentEfforts = acpResult ? acpResult.currentEfforts : {};

  learnProviderNamesFromAcp(acpItems, providerNames);

  const rawModels = [];
  const seen = new Set();

  const addEntry = ({ id, rawName, description, explicitGroup }) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    const cfg = modelMeta.get(id);
    const { providerId, group, name } = splitProviderAndModelName(
      id,
      rawName || (cfg && cfg.name),
      providerNames,
      explicitGroup,
    );
    let efforts = cfg && Array.isArray(cfg.efforts) ? cfg.efforts : undefined;
    let defaultEffort = cfg && cfg.defaultEffort;
    if (id === currentModelId && Array.isArray(currentEfforts.efforts) && currentEfforts.efforts.length) {
      if (!efforts || efforts.length === 0) {
        efforts = currentEfforts.efforts;
      }
      if (!defaultEffort && currentEfforts.defaultEffort && efforts.includes(currentEfforts.defaultEffort)) {
        defaultEffort = currentEfforts.defaultEffort;
      }
    }
    rawModels.push({
      id,
      name,
      group,
      providerId,
      ...(description ? { description } : {}),
      ...(efforts && efforts.length ? { efforts } : {}),
      ...(defaultEffort ? { defaultEffort } : {}),
    });
  };

  for (const item of acpItems) addEntry(item);
  for (const id of cliIds) addEntry({ id });

  const { models, providers } = clusterAndSortModels(rawModels);
  const providerHostsObj = {};
  if (debugConfigResult && debugConfigResult.providerHosts instanceof Map) {
    for (const [pid, host] of debugConfigResult.providerHosts.entries()) {
      providerHostsObj[pid] = host;
    }
  }

  return {
    models,
    providers,
    ...(Object.keys(providerHostsObj).length ? { providerHosts: providerHostsObj } : {}),
    ...(acpResult && acpResult.version ? { version: acpResult.version } : {}),
    ...(acpResult && Array.isArray(acpResult.modes) && acpResult.modes.length ? { modes: acpResult.modes } : {}),
    ...(acpResult && acpResult.defaultMode ? { defaultMode: acpResult.defaultMode } : {}),
  };
}

function connectAcp(child, deadline) {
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
          entry.reject(Object.assign(new Error(message.error.message || 'opencode returned an error'), { rpcError: true }));
        } else {
          entry.resolve(message.result || {});
        }
      } else if (!disconnectError && message && message.id !== undefined && typeof message.method === 'string') {
        try {
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Not supported' } }) + '\n');
        } catch {
          // ignore
        }
      }
    }
  });
  child.stdin.on('error', failAll);
  child.on('exit', () => failAll(new Error('opencode acp exited')));
  child.on('error', failAll);
  return (method, params) => new Promise((resolve, reject) => {
    if (disconnectError) return reject(disconnectError);
    const remaining = deadline - performance.now();
    if (remaining <= 0) return reject(new Error('opencode model probe timed out'));
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`opencode did not answer ${method}`));
    }, Math.min(remaining, REQUEST_TIMEOUT_MS));
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

async function probeViaAcp(opencodePath, options) {
  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-opencode-probe-'));
  const child = spawnOpencode(opencodePath, ['acp'], { ...options, cwd: probeDir, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stderr.resume();
  const call = connectAcp(child, performance.now() + (options?.probeTimeoutMs ?? PROBE_TIMEOUT_MS));
  try {
    const init = await call('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'cindy-opencode-acp-probe', version: '0.1.0' },
    });
    const version = text(init?.agentInfo?.version, 64);
    const sessionCaps = (init?.agentCapabilities && init.agentCapabilities.sessionCapabilities) || {};
    const session = await call('session/new', { cwd: probeDir, mcpServers: [] });
    const sessionId = typeof session?.sessionId === 'string' ? session.sessionId : null;
    const { currentValue: currentModelId, items: rawModels } = rawModelsFromConfigOptions(session?.configOptions);
    const currentEfforts = effortsFromConfigOptions(session?.configOptions);
    const { modes, defaultMode } = modesFromConfigOptions(session?.configOptions);

    if (sessionId) {
      if (sessionCaps.delete) {
        await call('session/delete', { sessionId }).catch(() => {});
      } else if (sessionCaps.close) {
        await call('session/close', { sessionId }).catch(() => {});
      }
    }
    return {
      ok: true,
      version,
      rawModels,
      currentModelId,
      currentEfforts,
      modes,
      defaultMode,
    };
  } finally {
    try { child.stdin.end(); } catch { /* already closed */ }
    if (child.exitCode === null && child.signalCode === null) {
      const timer = setTimeout(() => killTree(child, 'SIGKILL'), STOP_GRACE_MS);
      timer.unref();
      child.once('exit', () => clearTimeout(timer));
    }
    try {
      fs.rmSync(probeDir, { recursive: true, force: true });
    } catch {
      // best effort cleanup
    }
  }
}

async function listModels(options) {
  const opencodePath = resolveOpencode(options);
  if (!opencodePath) return { supported: false, reason: 'not-installed' };

  const cmdOpts = { ...options, timeoutMs: options?.commandTimeoutMs ?? COMMAND_TIMEOUT_MS, maxBytes: MAX_COMMAND_BYTES };
  const [acpSettled, debugSettled, cliModelsSettled] = await Promise.allSettled([
    probeViaAcp(opencodePath, options),
    runOpencodeCommand(opencodePath, ['debug', 'config'], cmdOpts),
    runOpencodeCommand(opencodePath, ['models'], cmdOpts),
  ]);

  const acpResult = acpSettled.status === 'fulfilled' ? acpSettled.value : null;
  const debugRes = debugSettled.status === 'fulfilled' ? debugSettled.value : null;
  const cliRes = cliModelsSettled.status === 'fulfilled' ? cliModelsSettled.value : null;

  const debugConfigResult = debugRes && debugRes.ok ? parseDebugConfig(debugRes.stdout) : { providerNames: new Map(), modelMeta: new Map() };
  const cliModelsResult = cliRes && cliRes.ok ? parseOpencodeModelsOutput(cliRes.stdout) : [];

  if (!acpResult && cliModelsResult.length === 0) {
    const reason = acpSettled.status === 'rejected'
      ? (acpSettled.reason && acpSettled.reason.message) || String(acpSettled.reason)
      : 'probe failed';
    return { supported: true, error: 'probe-failed', detail: String(reason).slice(0, 300) };
  }

  const combined = combineProbeResults({ acpResult, debugConfigResult, cliModelsResult });
  return {
    supported: true,
    ...combined,
  };
}

module.exports = {
  EFFORTS,
  clusterAndSortModels,
  combineProbeResults,
  effortsFromConfigOptions,
  listModels,
  mapOpencodeModeToCindy,
  modesFromConfigOptions,
  normalizeEfforts,
  parseDebugConfig,
  parseOpencodeModelsOutput,
  rawModelsFromConfigOptions,
  splitProviderAndModelName,
};

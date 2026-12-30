'use strict';

/**
 * Node worker (json-rpc-stdio) for Kiro Harness.
 *
 * Methods:
 *   detect({ locale? })      -> { available, installed, path?, version?, source, auth?, engineMode, reason?, message?, messages?, detail? }
 *   listModels({ sessionId?, accountDir?, catalogOnly?, incremental? }) -> { supported: true, models, modes?, defaultMode?, sessionId?, defaultSignedOut? } | { supported: false, reason }
 *     With accountDir, probes only that verified account. Without it, merges the default
 *     login and all verified signed-in isolated accounts; `incremental` reuses fresh
 *     per-account catalogs while re-probing changed sources.
 *   usage(params, request)   -> { updatedAt, windows } | null
 *     When the request carries `cindy.usagePreview === true` with a non-null id,
 *     a non-force probe may emit `cindy/harness-usage-preview` with the same-account
 *     cached snapshot before the result; preview timeouts return -32001.
 *   usageDetail(params)      -> { ok, cached?, usage, detail, error?, message?, stale? }
 *     Probe failures reuse the same-account snapshot up to 24h old and persist a
 *     bounded backoff in the account cache directory; explicit force bypasses it.
 *   accountStatus(params)    -> { state, identity?, plan?, fingerprint?, models? } | null
 *     `models` reports that account's verified catalog ids (same source as listModels),
 *     never another account's catalog.
 *   accountLogin(params)     -> { ok: true } | { ok: false, error, message? }
 *     methodId is `kiro-google`, `kiro-github`, or the legacy `kiro-cli` alias.
 *     Sends `progress` { stage: 'waiting-for-browser' } notifications every 10 s while waiting,
 *     then `account-ready` on success. Model-source changes notify `model-sources-changed`.
 *   accountLoginCancel(params) -> { ok: true }
 *   setKiroPath({ path })    -> { ok: true, path, version? } | { ok: false, error, path?, detail? }
 *   clearKiroPath()          -> { ok: true } | { ok: false, error, detail? }
 *   setEngineMode({ mode })  -> { ok: true, mode } | { ok: false, error, detail? }
 *   diagnostics(params)      -> { ok: true, generatedAt, checks, summaryText }
 *   cliMaintenance({ action: 'check'|'update', op?, expectedCliPath? }) -> { ok, state, ... }
 *     `expectedCliPath` pins an update to the path validated by the preceding
 *     update check. Sends `cli-progress` notifications with sanitized steps/logs
 *     and `progress` keep-alive notifications while updating.
 *   cliMaintenanceCancel()   -> { ok: true, cancelled }
 */

const fs = require('node:fs');
const os = require('node:os');
const readline = require('node:readline');
const {
  chooseKiro,
  clearChosenKiro,
  clearUsageRetryState,
  detectKiro,
  invalidateDiscovery,
  killTree,
  makeFingerprint,
  parseKiroVersion,
  parseUsageOutput,
  probeAuthStatus,
  readEngineMode,
  readUsageCache,
  readUsageRetryState,
  resolveKiroChoice,
  resolveKiroLaunchChoice,
  runKiroCommand,
  spawnKiro,
  usageRetryFile,
  writeEngineMode,
  writeUsageCache,
  writeUsageRetryState,
} = require('./resolve-kiro.js');
const { createModelQueries } = require('./model-queries.js');
const { verifyExistingSession } = require('./kiro-models.js');
const {
  accountDirProblem,
  buildAccountEnv,
  cindyStoreDirOf,
  clearIsolationUnverified,
  ensureAccountSubdirs,
  hasUpdatedIsolatedStoreFile,
  hasVerifiedIsolatedSignIn,
  isIsolationUnverified,
  markIsolationUnverified,
  snapshotIsolatedStoreFiles,
} = require('./kiro-account-dir.js');
const { createCliMaintenance } = require('./cli-maintenance.js');

const HARNESS_ID = 'kiro';
const ACCOUNT_LOGIN_METHODS = Object.freeze({
  'kiro-cli': Object.freeze({ args: Object.freeze(['login']), provider: null, genericFailure: false }),
  'kiro-google': Object.freeze({ args: Object.freeze(['login', '--social', 'google']), provider: 'google', genericFailure: true }),
  'kiro-github': Object.freeze({ args: Object.freeze(['login', '--social', 'github']), provider: 'github', genericFailure: true }),
});
const ACCOUNT_LOGIN_TIMEOUT_MS = 5 * 60_000;
const ACCOUNT_LOGIN_CANCEL_GRACE_MS = 2_000;
const DEFAULT_LOGIN_PROGRESS_INTERVAL_MS = 10_000;
const MAX_LOGIN_MESSAGE = 200;
const USAGE_PROBE_TIMEOUT_MS = 45_000;
const USAGE_AUTH_TIMEOUT_MS = 3_000;
const USAGE_ACTIVE_WINDOW_MS = 30 * 60 * 1000;
const USAGE_ACTIVE_TTL_MS = 5 * 60 * 1000;
const USAGE_IDLE_TTL_MS = 60 * 60 * 1000;
const USAGE_STALE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const USAGE_RETRY_BASE_MS = 30 * 1000;
const USAGE_RETRY_MAX_MS = 10 * 60 * 1000;
const USAGE_RETRY_MAX_FAILURES = 10;
const USAGE_RETRY_MAX_STORED_FAILURES = 1000;
const MODEL_CATALOG_CACHE_TTL_MS = 60_000;
const MAX_CONCURRENT_MODEL_LISTS = 2;
const MODEL_CATALOG_REFRESH_DEADLINE_MS = 75_000;
const MODELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const MODES = ['default', 'acceptEdits', 'auto', 'plan'];
const MAX_ACCOUNT_MODEL_IDS = 200;
const MAX_ACCOUNT_MODEL_ID = 256;

var PLUGIN_VERSION = 'unknown';
try {
  PLUGIN_VERSION = require('./ghost.json').version || PLUGIN_VERSION;
} catch {
  // Keep diagnostics usable when the manifest is unavailable in a test fixture.
}

const activeChildren = new Set();
const catalogs = createModelQueries(trackChild, fingerprintFromAuth);
const usageStates = new Map();
const signedInAccountDirs = new Set();
const reportedSignOuts = new Set();
let defaultKnownSignedIn = false;
let defaultSignedOutAt = 0;
let modelSourceRevision = 0;
let activeLogin = null;

function usageStateFor(key) {
  let state = usageStates.get(key);
  if (!state) {
    state = {
      inflightUsage: null,
      usageScope: null,
      usageGeneration: 0,
      probeGeneration: 0,
      statusProbes: new Map(),
      lastFailureTimedOut: false,
    };
    usageStates.set(key, state);
  }
  return state;
}

function resetAllUsageScopes() {
  modelSourceRevision += 1;
  catalogs.reset();
  signedInAccountDirs.clear();
  reportedSignOuts.clear();
  defaultKnownSignedIn = false;
  defaultSignedOutAt = 0;
  for (const [key, state] of usageStates) {
    state.probeGeneration += 1;
    observeUsageScope(key, null, null);
  }
}

function modelIdsKeyOf(models) {
  if (!Array.isArray(models) || models.length === 0) return '';
  const ids = [];
  for (const item of models) {
    const id = typeof item === 'string' ? item : item && item.id;
    if (typeof id === 'string' && id) ids.push(id);
  }
  return [...new Set(ids)].sort().join('\0');
}

function accountModelIds(catalog) {
  if (!catalog || !Array.isArray(catalog.models)) return [];
  const ids = [];
  for (const item of catalog.models) {
    const id = typeof item === 'string' ? item : item && item.id;
    if (typeof id !== 'string' || !id || id.length > MAX_ACCOUNT_MODEL_ID) continue;
    if (/[\u0000-\u001f\u007f-\u009f]/.test(id) || ids.includes(id)) continue;
    ids.push(id);
    if (ids.length >= MAX_ACCOUNT_MODEL_IDS) break;
  }
  return ids;
}

function notifyModelSourcesChanged() {
  notify('model-sources-changed', {});
}

function previousGlobalCatalog() {
  if (activeLogin) return { supported: false, reason: 'probe-failed' };
  const defaultSignedOut = !defaultKnownSignedIn && defaultSignedOutAt > 0;
  const dirs = [...signedInAccountDirs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const entries = [];
  let defaultCatalog = null;
  if (defaultKnownSignedIn) {
    const previous = catalogs.catalogOf('default');
    if (!previous || !catalogFromResult(previous)) return { supported: false, reason: 'probe-failed' };
    defaultCatalog = { ...catalogFromResult(previous), ...catalogs.binding(catalogs.begin('default')) };
    entries.push({ key: 'default', catalog: defaultCatalog });
  }
  for (const dir of dirs) {
    if (accountDirProblem(dir) || !hasVerifiedIsolatedSignIn(dir)) continue;
    const previous = catalogs.catalogOf(dir);
    if (!previous || !catalogFromResult(previous)) return { supported: false, reason: 'probe-failed' };
    entries.push({ key: dir, catalog: catalogFromResult(previous) });
  }
  if (entries.length === 0) {
    return defaultSignedOut
      ? { supported: false, reason: 'not-signed-in' }
      : { supported: false, reason: 'probe-failed' };
  }
  if (entries.length === 1 && entries[0].key === 'default') {
    return { supported: true, ...entries[0].catalog };
  }
  const merged = mergeModelCatalogs(entries);
  return {
    supported: true,
    ...merged,
    ...(defaultSignedOut ? { defaultSignedOut: true } : {}),
    ...(!defaultSignedOut && defaultCatalog
      ? {
        ...(typeof defaultCatalog.sessionId === 'string' && defaultCatalog.sessionId ? { sessionId: defaultCatalog.sessionId } : {}),
        ...(typeof defaultCatalog.modelOwner === 'string' ? { modelOwner: defaultCatalog.modelOwner } : {}),
        ...(typeof defaultCatalog.modelEpoch === 'string' ? { modelEpoch: defaultCatalog.modelEpoch } : {}),
      }
      : {}),
  };
}

function markAccountSignedIn(key, { notifyReady = false } = {}) {
  const accountDir = key === 'default' ? null : key;
  if (accountDir) {
    const wasKnown = signedInAccountDirs.has(accountDir);
    signedInAccountDirs.add(accountDir);
    reportedSignOuts.delete(accountDir);
    if (!wasKnown && notifyReady) notify('account-ready', {});
    return !wasKnown;
  }
  const wasKnown = defaultKnownSignedIn;
  defaultKnownSignedIn = true;
  defaultSignedOutAt = 0;
  reportedSignOuts.delete('default');
  if (!wasKnown && notifyReady && signedInAccountDirs.size > 0) notifyModelSourcesChanged();
  return !wasKnown;
}

function markAccountSignedOut(key, { wasKnown = false, hadCatalog = false, notifyChange = true } = {}) {
  if (key === 'default') {
    defaultKnownSignedIn = false;
    defaultSignedOutAt = Date.now();
  } else {
    wasKnown = signedInAccountDirs.delete(key) || wasKnown;
  }
  catalogs.invalidate(key);
  if (!wasKnown && !hadCatalog && reportedSignOuts.has(key)) return;
  reportedSignOuts.add(key);
  if (notifyChange && (wasKnown || hadCatalog)) notifyModelSourcesChanged();
}

function mergeModelCatalogs(entries) {
  const byId = new Map();
  const ordered = [];
  const modes = new Set();
  let defaultMode = null;
  for (const entry of entries) {
    const catalog = entry && entry.catalog;
    if (!catalog) continue;
    for (const raw of catalog.models || []) {
      if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) continue;
      const rawEfforts = Array.isArray(raw.efforts)
        ? MODELS.filter((level) => raw.efforts.includes(level))
        : [];
      const existing = byId.get(raw.id);
      if (!existing) {
        if (ordered.length >= MAX_ACCOUNT_MODEL_IDS) continue;
        const copy = {
          id: raw.id,
          name: typeof raw.name === 'string' && raw.name ? raw.name : raw.id,
          ...(raw.description ? { description: raw.description } : {}),
          ...(raw.group ? { group: raw.group } : {}),
          ...(rawEfforts.length ? { efforts: rawEfforts } : {}),
          ...(rawEfforts.length && rawEfforts.includes(raw.defaultEffort) ? { defaultEffort: raw.defaultEffort } : {}),
        };
        byId.set(raw.id, copy);
        ordered.push(copy);
        continue;
      }
      if (!existing.description && raw.description) existing.description = raw.description;
      if (!existing.group && raw.group) existing.group = raw.group;
      if (rawEfforts.length) {
        const union = new Set([...(existing.efforts || []), ...rawEfforts]);
        const mergedEfforts = MODELS.filter((level) => union.has(level));
        if (mergedEfforts.length) {
          existing.efforts = mergedEfforts;
          if (!existing.defaultEffort && mergedEfforts.includes(raw.defaultEffort)) {
            existing.defaultEffort = raw.defaultEffort;
          }
        }
      }
    }
    for (const mode of catalog.modes || []) {
      if (MODES.includes(mode)) modes.add(mode);
    }
    if (!defaultMode && typeof catalog.defaultMode === 'string' && modes.has(catalog.defaultMode)) {
      defaultMode = catalog.defaultMode;
    }
  }
  const orderedModes = MODES.filter((mode) => modes.has(mode));
  if (defaultMode && !orderedModes.includes(defaultMode)) defaultMode = null;
  return {
    models: ordered,
    ...(orderedModes.length ? { modes: orderedModes } : {}),
    ...(defaultMode ? { defaultMode } : {}),
  };
}

async function runBoundedModelLists(items, limit, workerFn) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const runners = [];
  for (let i = 0; i < Math.min(limit, items.length); i += 1) {
    runners.push((async () => {
      while (nextIndex < items.length) {
        const index = nextIndex;
        nextIndex += 1;
        results[index] = await workerFn(items[index], index);
      }
    })());
  }
  await Promise.all(runners);
  return results;
}

function targetAccountOf(params) {
  if (!params || params.accountDir === undefined || params.accountDir === null || params.accountDir === '') {
    return { key: 'default', accountDir: null, env: process.env, cacheRoot: undefined };
  }
  if (typeof params.accountDir !== 'string' || accountDirProblem(params.accountDir)) {
    if (params.accountDir !== 'default') catalogs.invalidate(params.accountDir);
    return null;
  }
  const accountDir = params.accountDir;
  return {
    key: accountDir,
    accountDir,
    env: buildAccountEnv(accountDir, process.env),
    cacheRoot: cindyStoreDirOf(accountDir),
  };
}

function loginMethodOf(methodId) {
  if (typeof methodId !== 'string' || !Object.prototype.hasOwnProperty.call(ACCOUNT_LOGIN_METHODS, methodId)) {
    return null;
  }
  return ACCOUNT_LOGIN_METHODS[methodId];
}

function accountLoginTimeoutMs() {
  const raw = Number.parseInt(process.env.KIRO_ACP_LOGIN_TIMEOUT_MS || '', 10);
  return Number.isFinite(raw) && raw >= 50 ? raw : ACCOUNT_LOGIN_TIMEOUT_MS;
}

function loginProgressIntervalMs() {
  const raw = Number.parseInt(process.env.KIRO_ACP_LOGIN_PROGRESS_INTERVAL_MS || '', 10);
  return Number.isFinite(raw) && raw >= 20 ? raw : DEFAULT_LOGIN_PROGRESS_INTERVAL_MS;
}

function clearLoginProgress(loginState) {
  if (!loginState || !loginState.progressTimer) return;
  clearInterval(loginState.progressTimer);
  loginState.progressTimer = null;
}

function stopLoginChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  killTree(child, 'SIGTERM');
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) killTree(child, 'SIGKILL');
  }, ACCOUNT_LOGIN_CANCEL_GRACE_MS);
  if (typeof timer.unref === 'function') timer.unref();
  child.once('exit', () => clearTimeout(timer));
}

function trackChild(child) {
  if (!child) return;
  activeChildren.add(child);
  child.once('exit', () => activeChildren.delete(child));
}

function untrackChild(child) {
  if (!child) return;
  activeChildren.delete(child);
}

function stopActiveChildren() {
  if (activeLogin) {
    activeLogin.cancelled = true;
    clearLoginProgress(activeLogin);
    stopLoginChild(activeLogin.child);
    activeLogin = null;
  }
  for (const child of activeChildren) {
    killTree(child, 'SIGKILL');
  }
  activeChildren.clear();
}

function reply(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function replyError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  reply({ jsonrpc: '2.0', id, error: err });
}

function notify(method, params) {
  reply({ jsonrpc: '2.0', method, params });
}

function runTrackedCliCommand(kiroPath, args, timeoutOrOptions, maybeOptions) {
  let timeout = timeoutOrOptions;
  let options = maybeOptions;
  if (typeof timeoutOrOptions === 'object' && timeoutOrOptions !== null) {
    timeout = undefined;
    options = timeoutOrOptions;
  }
  const extra = options && typeof options === 'object' ? options : {};
  const merged = {
    ...extra,
    onSpawn(child) {
      if (typeof extra.onSpawn === 'function') extra.onSpawn(child);
      trackChild(child);
    },
  };
  return timeout === undefined
    ? runKiroCommand(kiroPath, args, merged)
    : runKiroCommand(kiroPath, args, timeout, merged);
}

const cliMaintenanceManager = createCliMaintenance({
  resolveKiroChoice: (options) => {
    const opts = { ...(options || {}) };
    const onSpawn = opts.onSpawn;
    opts.onSpawn = (child) => {
      if (typeof onSpawn === 'function') onSpawn(child);
      trackChild(child);
    };
    return resolveKiroChoice(opts);
  },
  runTrackedCommand: runTrackedCliCommand,
  spawnKiro,
  parseVersion: parseKiroVersion,
  killTree,
  notify,
  clearResolveCache: () => {},
  trackChild,
  untrackChild,
});

function timestampAgeMs(timestamp, nowMs) {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) return null;
  const age = nowMs - timestamp;
  return age >= 0 ? age : null;
}

function getEffectiveUsageTtlMs(cache, nowMs) {
  const age = timestampAgeMs(cache && cache.lastActiveAt, nowMs);
  const isActive = age !== null && age <= USAGE_ACTIVE_WINDOW_MS;
  return isActive ? USAGE_ACTIVE_TTL_MS : USAGE_IDLE_TTL_MS;
}

function staleUsageFromCache(cached, sameAccount, nowMs) {
  if (!sameAccount || !cached || !cached.usage) return null;
  const age = timestampAgeMs(cached.updatedAt, nowMs);
  if (age === null || age >= USAGE_STALE_MAX_AGE_MS) return null;
  return { usage: cached.usage, detail: cached.detail || null };
}

function usageRetryFileExists(cacheOpts) {
  try {
    return fs.existsSync(usageRetryFile(cacheOpts));
  } catch {
    return false;
  }
}

function validUsageRetryState(raw) {
  return Boolean(
    raw
    && typeof raw === 'object'
    && !Array.isArray(raw)
    && typeof raw.accountFingerprint === 'string'
    && raw.accountFingerprint.length > 0
    && raw.accountFingerprint.length <= 128
    && typeof raw.kiroPath === 'string'
    && raw.kiroPath.length > 0
    && raw.kiroPath.length <= 1024
    && Number.isInteger(raw.failures)
    && raw.failures >= 1
    && raw.failures <= USAGE_RETRY_MAX_STORED_FAILURES
    && Number.isFinite(raw.lastFailureAt)
    && raw.lastFailureAt > 0
    && Number.isFinite(raw.nextAllowedAt)
    && raw.nextAllowedAt >= raw.lastFailureAt
    && raw.nextAllowedAt - raw.lastFailureAt <= USAGE_RETRY_MAX_MS
  );
}

function lookupUsageBackoff(cacheOpts, fingerprint, kiroPath, nowMs) {
  if (!usageRetryFileExists(cacheOpts)) return { state: null, status: 'none' };
  if (!fingerprint || !kiroPath) return { state: null, status: 'unknown' };
  const raw = readUsageRetryState(cacheOpts);
  if (!raw || !validUsageRetryState(raw)) return { state: null, status: 'invalid' };
  if (raw.accountFingerprint !== fingerprint || raw.kiroPath !== kiroPath) {
    return { state: null, status: 'other' };
  }
  if (raw.lastFailureAt > nowMs) return { state: null, status: 'invalid' };
  return { state: raw, status: 'match' };
}

function activeUsageBackoff(cacheOpts, fingerprint, kiroPath, nowMs) {
  const found = lookupUsageBackoff(cacheOpts, fingerprint, kiroPath, nowMs);
  if (!found.state || nowMs >= found.state.nextAllowedAt) return null;
  return found.state;
}

function recordUsageBackoff(cacheOpts, fingerprint, kiroPath, nowMs) {
  if (!fingerprint || !kiroPath) return;
  const previous = lookupUsageBackoff(cacheOpts, fingerprint, kiroPath, nowMs).state;
  const failures = previous
    ? Math.min(USAGE_RETRY_MAX_FAILURES, previous.failures + 1)
    : 1;
  const delayMs = Math.min(
    USAGE_RETRY_MAX_MS,
    USAGE_RETRY_BASE_MS * Math.pow(2, Math.min(failures - 1, 10)),
  );
  writeUsageRetryState({
    accountFingerprint: fingerprint,
    kiroPath,
    failures,
    lastFailureAt: nowMs,
    nextAllowedAt: nowMs + delayMs,
  }, cacheOpts);
}

function clearUsageBackoffFor(cacheOpts, fingerprint, kiroPath) {
  if (!fingerprint || !kiroPath) return;
  if (!usageRetryFileExists(cacheOpts)) return;
  const raw = readUsageRetryState(cacheOpts);
  if (!raw || !validUsageRetryState(raw)) {
    clearUsageRetryState(cacheOpts);
    return;
  }
  if (raw.accountFingerprint !== fingerprint || raw.kiroPath !== kiroPath) return;
  clearUsageRetryState(cacheOpts);
}

function usageProbeTimeoutMs() {
  const raw = Number.parseInt(process.env.KIRO_ACP_USAGE_PROBE_TIMEOUT_MS || '', 10);
  return Number.isFinite(raw) && raw >= 50 ? raw : USAGE_PROBE_TIMEOUT_MS;
}

function fingerprintFromAuth(auth) {
  if (!auth || auth.state !== 'signed-in') return null;
  if (typeof auth.identity === 'string' && auth.identity.trim()) {
    return makeFingerprint(auth.identity.trim());
  }
  return null;
}

// An observed account/path transition invalidates any older in-flight probe,
// even when the user subsequently switches back to the original identity.
function observeUsageScope(key, kiroPath, auth) {
  const state = usageStateFor(key);
  const fingerprint = fingerprintFromAuth(auth);
  const scope = JSON.stringify([kiroPath || null, auth && auth.state || 'unknown', fingerprint]);
  if (scope !== state.usageScope) {
    state.usageScope = scope;
    state.usageGeneration += 1;
    state.probeGeneration += 1;
    state.inflightUsage = null;
    state.lastFailureTimedOut = false;
  }
  return { fingerprint, scope, generation: state.usageGeneration };
}

function usageUnavailable(error) {
  return { ok: false, error, usage: null, detail: null };
}

function usageTimeoutError() {
  const err = new Error('Timed out while reading Kiro credit usage.');
  err.code = -32001;
  err.data = { reason: 'usage-timeout' };
  return err;
}

function cacheMatches(cache, kiroPath, fingerprint) {
  return Boolean(cache && fingerprint && cache.accountFingerprint === fingerprint
    && cache.kiroPath === kiroPath);
}

async function fetchUsageInternal({ force = false, accountDir, preview = false, requestId = null } = {}) {
  const previewRequested = preview === true && requestId !== undefined && requestId !== null;
  const previewActive = previewRequested && !force;
  const target = targetAccountOf({ accountDir });
  if (!target) {
    return usageUnavailable('invalid-account-dir');
  }
  const { key, env, cacheRoot } = target;
  const modelsScope = catalogs.begin(key);
  const state = usageStateFor(key);
  const cacheOpts = cacheRoot ? { cacheRoot } : undefined;
  const authOpts = { authTimeoutMs: USAGE_AUTH_TIMEOUT_MS, env, onSpawn: trackChild };

  if (target.accountDir && !hasVerifiedIsolatedSignIn(target.accountDir)) {
    catalogs.observe(modelsScope, null, null);
    observeUsageScope(key, null, null);
    return usageUnavailable('not-signed-in');
  }

  const choice = resolveKiroLaunchChoice({ onSpawn: trackChild });
  if (!choice.path) {
    catalogs.observe(modelsScope, null, null);
    observeUsageScope(key, null, null);
    return usageUnavailable(choice.source === 'chosen' ? 'chosen-unavailable' : 'not-installed');
  }

  const auth = await probeAuthStatus(choice.path, authOpts);
  if (resolveKiroLaunchChoice().path !== choice.path) return usageUnavailable('account-changed');
  catalogs.observe(modelsScope, choice.path, auth);
  const current = observeUsageScope(key, choice.path, auth);
  if (!auth || auth.state !== 'signed-in') {
    return usageUnavailable(auth && auth.state === 'signed-out' ? 'not-signed-in' : 'auth-unverified');
  }

  const nowMs = Date.now();
  const cached = readUsageCache(cacheOpts);
  const sameAccount = cacheMatches(cached, choice.path, current.fingerprint);
  const cacheAgeMs = timestampAgeMs(cached && cached.updatedAt, nowMs);
  if (!force) {
    const backoff = activeUsageBackoff(cacheOpts, current.fingerprint, choice.path, nowMs);
    if (backoff) {
      if (previewRequested && state.lastFailureTimedOut) throw usageTimeoutError();
      const stale = staleUsageFromCache(cached, sameAccount, nowMs);
      if (stale) {
        return {
          ok: true,
          cached: true,
          stale: true,
          usage: stale.usage,
          detail: stale.detail,
        };
      }
      return {
        ok: false,
        error: 'backoff',
        message: 'Usage probe cooling down after recent failure.',
        usage: null,
        detail: null,
      };
    }
    if (sameAccount && cached.usage && cacheAgeMs !== null) {
      const ttlMs = getEffectiveUsageTtlMs(cached, nowMs);
      if (cacheAgeMs < ttlMs) {
        return { ok: true, cached: true, usage: cached.usage, detail: cached.detail || null };
      }
    }
  }

  const previewEligible = Boolean(
    previewActive
    && sameAccount
    && cached
    && cached.usage
    && cacheAgeMs !== null
    && cacheAgeMs < USAGE_STALE_MAX_AGE_MS,
  );
  const canEmitPreview = () => Boolean(
    previewEligible
    && state.usageGeneration === current.generation
    && resolveKiroLaunchChoice().path === choice.path,
  );

  // Unidentified logins can read live usage, but cannot safely share a cached
  // result or another request. A provider name is not a stable account key.
  if (current.fingerprint && state.inflightUsage && state.inflightUsage.generation === current.generation) {
    if (canEmitPreview()) {
      notify('cindy/harness-usage-preview', { requestId, usage: cached.usage });
    }
    return state.inflightUsage.promise;
  }

  if (canEmitPreview()) {
    notify('cindy/harness-usage-preview', { requestId, usage: cached.usage });
  }

  const promise = (async () => {
    const res = await runKiroCommand(
      choice.path,
      ['chat', '--no-interactive', '--agent-engine', 'v2', '/usage'],
      usageProbeTimeoutMs(),
      { cwd: os.tmpdir(), env, onSpawn: trackChild },
    );
    if (res.timedOut) {
      if (state.usageGeneration !== current.generation || resolveKiroLaunchChoice().path !== choice.path) {
        return usageUnavailable('account-changed');
      }
      if (current.fingerprint) {
        const confirmedAuth = await probeAuthStatus(choice.path, authOpts);
        if (state.usageGeneration !== current.generation || resolveKiroLaunchChoice().path !== choice.path) {
          return usageUnavailable('account-changed');
        }
        catalogs.observe(modelsScope, choice.path, confirmedAuth);
        const confirmed = observeUsageScope(key, choice.path, confirmedAuth);
        if (confirmed.scope !== current.scope || !confirmedAuth || confirmedAuth.state !== 'signed-in') {
          return usageUnavailable('account-changed');
        }
      }
      state.lastFailureTimedOut = true;
      const failedAt = Date.now();
      if (current.fingerprint) recordUsageBackoff(cacheOpts, current.fingerprint, choice.path, failedAt);
      const stale = staleUsageFromCache(cached, sameAccount, failedAt);
      if (stale) {
        return {
          ok: false,
          error: 'usage-timeout',
          message: 'Timed out while reading Kiro credit usage.',
          usage: stale.usage,
          detail: stale.detail,
          stale: true,
        };
      }
      throw usageTimeoutError();
    }

    if (state.usageGeneration !== current.generation || resolveKiroLaunchChoice().path !== choice.path) {
      return usageUnavailable('account-changed');
    }
    const confirmedAuth = await probeAuthStatus(choice.path, authOpts);
    if (state.usageGeneration !== current.generation || resolveKiroLaunchChoice().path !== choice.path) {
      return usageUnavailable('account-changed');
    }
    catalogs.observe(modelsScope, choice.path, confirmedAuth);
    const confirmed = observeUsageScope(key, choice.path, confirmedAuth);
    if (confirmed.scope !== current.scope || !confirmedAuth || confirmedAuth.state !== 'signed-in') {
      return usageUnavailable('account-changed');
    }

    // A failed command may emit parseable partial output; only a successful
    // exit is eligible to replace the last verified result.
    const parsed = res.ok ? parseUsageOutput(res.stdout, Date.now()) : null;
    if (!parsed) {
      state.lastFailureTimedOut = false;
      const failedAt = Date.now();
      if (current.fingerprint) recordUsageBackoff(cacheOpts, current.fingerprint, choice.path, failedAt);
      const stale = staleUsageFromCache(cached, sameAccount, failedAt);
      return {
        ok: false,
        error: res.ok ? 'unparseable' : 'exec-failed',
        message: (res.stderr || res.stdout || '').trim().slice(0, 200) || null,
        usage: stale ? stale.usage : null,
        detail: stale ? stale.detail : null,
        stale: Boolean(stale),
      };
    }

    if (current.fingerprint) {
      // Preserve activity updated by a separate ACP process during the probe.
      const latest = readUsageCache(cacheOpts);
      writeUsageCache({
        ...(latest && typeof latest.lastActiveAt === 'number' ? { lastActiveAt: latest.lastActiveAt } : {}),
        accountFingerprint: current.fingerprint,
        kiroPath: choice.path,
        updatedAt: parsed.usage.updatedAt,
        usage: parsed.usage,
        detail: parsed.detail,
      }, cacheOpts);
      clearUsageBackoffFor(cacheOpts, current.fingerprint, choice.path);
    }
    state.lastFailureTimedOut = false;
    return { ok: true, cached: false, usage: parsed.usage, detail: parsed.detail };
  })().finally(() => {
    if (state.inflightUsage && state.inflightUsage.promise === promise) state.inflightUsage = null;
  });

  if (current.fingerprint) state.inflightUsage = { generation: current.generation, promise };
  return promise;
}

function cleanLoginMessage(value) {
  if (typeof value !== 'string') return '';
  let text = value
    // eslint-disable-next-line no-control-regex
    .replace(/(?:\u001b\][^\u0007]*(?:\u0007|\u001b\\)|\u001b\[[0-9;?]*[ -/]*[@-~])/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  text = text
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, '[link]')
    .replace(/\b[A-Z0-9]{3,8}(?:-[A-Z0-9]{3,8}){1,3}\b/g, '[code]')
    .replace(/\b(code|token|secret|password|passcode|api[_-]?key|verification[_-]?code|access[_-]?token|refresh[_-]?token|authorization)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  return text.slice(0, MAX_LOGIN_MESSAGE);
}

function sanitizedProxyUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (!parsed.protocol || !parsed.hostname) return 'configured';
    return `${parsed.protocol}//${parsed.hostname}${parsed.port ? ':' + parsed.port : ''}`;
  } catch {
    return 'configured';
  }
}

/**
 * Summarizes proxy-related environment variables without credentials, paths,
 * query strings, or other proxy details. Returns "none" when none are set.
 */
function proxyDiagnosticsSummary(env) {
  const source = env || process.env;
  const names = ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY'];
  const seen = new Set();
  const parts = [];
  for (const key of names) {
    if (seen.has(key)) continue;
    const raw = source[key] || source[key.toLowerCase()];
    if (!raw) continue;
    seen.add(key);
    const sanitized = sanitizedProxyUrl(raw);
    if (sanitized) parts.push(`${key}=${sanitized}`);
  }
  return parts.length > 0 ? parts.join(',') : 'none';
}

function defaultGeneration() {
  return usageStateFor('default').probeGeneration;
}

function catalogFromResult(result) {
  if (!result || result.supported !== true || !Array.isArray(result.models) || result.models.length === 0) return null;
  return {
    models: result.models,
    ...(Array.isArray(result.modes) && result.modes.length ? { modes: result.modes } : {}),
    ...(typeof result.defaultMode === 'string' ? { defaultMode: result.defaultMode } : {}),
    ...(typeof result.sessionId === 'string' && result.sessionId ? { sessionId: result.sessionId } : {}),
    ...(typeof result.modelOwner === 'string' ? { modelOwner: result.modelOwner } : {}),
    ...(typeof result.modelEpoch === 'string' ? { modelEpoch: result.modelEpoch } : {}),
  };
}

async function listModelsGlobal(params = {}) {
  const revision = modelSourceRevision;
  const incremental = params.incremental === true;
  const now = Date.now();
  const deadlineAt = performance.now() + MODEL_CATALOG_REFRESH_DEADLINE_MS;
  let deadlineTimer;
  const deadline = new Promise((resolve) => {
    deadlineTimer = setTimeout(() => resolve(previousGlobalCatalog()), MODEL_CATALOG_REFRESH_DEADLINE_MS);
  });
  const work = (async () => {
    let defaultResult = null;
    let defaultSignedOut = false;
    let failedListing = null;
    const defaultHadCatalog = Boolean(catalogs.catalogOf('default'));

    if (activeLogin && activeLogin.key === 'default') {
      const previous = catalogs.catalogOf('default');
      if (previous) defaultResult = previous;
      else return { supported: false, reason: 'account-unverified' };
    } else if (incremental && defaultSignedOutAt > 0 && now - defaultSignedOutAt < MODEL_CATALOG_CACHE_TTL_MS) {
      defaultSignedOut = true;
    } else {
      const defaultParams = {};
      if (typeof params.sessionId === 'string' && params.sessionId) defaultParams.sessionId = params.sessionId;
      if (params.modelEpoch) defaultParams.modelEpoch = params.modelEpoch;
      const probed = await catalogs.query(defaultParams, {
        deadlineMs: Math.max(1, deadlineAt - performance.now()),
        ...(incremental ? { reuseFreshMs: MODEL_CATALOG_CACHE_TTL_MS } : {}),
      });
      if (revision !== modelSourceRevision) return { supported: false, reason: 'account-changed' };
      if (probed && probed.supported === false && probed.reason === 'not-installed') return probed;
      if (probed && probed.supported === false && probed.reason === 'not-signed-in') {
        defaultSignedOut = true;
        markAccountSignedOut('default', {
          wasKnown: defaultKnownSignedIn,
          hadCatalog: defaultHadCatalog,
          notifyChange: false,
        });
      } else if (probed && probed.supported === true && catalogFromResult(probed)) {
        defaultKnownSignedIn = true;
        defaultSignedOutAt = 0;
        reportedSignOuts.delete('default');
        defaultResult = catalogFromResult(probed);
      } else {
        const previous = catalogs.catalogOf('default');
        if (previous) {
          const binding = catalogs.binding(catalogs.begin('default'));
          defaultResult = { ...catalogFromResult(previous), ...binding };
          defaultResult.models = previous.models;
          if (Array.isArray(previous.modes)) defaultResult.modes = previous.modes;
          if (typeof previous.defaultMode === 'string') defaultResult.defaultMode = previous.defaultMode;
          if (typeof previous.sessionId === 'string') defaultResult.sessionId = previous.sessionId;
        } else {
          failedListing = probed || { supported: false, reason: 'probe-failed' };
        }
      }
    }

    const entries = [];
    if (defaultResult && !defaultSignedOut) entries.push({ key: 'default', catalog: defaultResult });

    const dirs = [...signedInAccountDirs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const isolated = await runBoundedModelLists(dirs, MAX_CONCURRENT_MODEL_LISTS, async (dir) => {
      const previous = catalogs.catalogOf(dir);
      if (performance.now() >= deadlineAt) {
        return { dir, skipped: true, previous };
      }
      if (activeLogin && activeLogin.key === dir) {
        return previous ? { dir, catalog: previous, cached: true } : { dir, skipped: true, previous };
      }
      if (accountDirProblem(dir) || !hasVerifiedIsolatedSignIn(dir)) {
        return { dir, removed: true, previous };
      }
      const probed = await catalogs.query({ accountDir: dir }, {
        deadlineMs: Math.max(1, deadlineAt - performance.now()),
        ...(incremental ? { reuseFreshMs: MODEL_CATALOG_CACHE_TTL_MS } : {}),
      });
      return { dir, probed, previous };
    });
    if (revision !== modelSourceRevision) return { supported: false, reason: 'account-changed' };

    for (const item of isolated) {
      if (!item) continue;
      if (item.removed) {
        markAccountSignedOut(item.dir, { wasKnown: true, hadCatalog: Boolean(item.previous), notifyChange: false });
        continue;
      }
      if (item.skipped) {
        if (item.previous && catalogFromResult(item.previous)) {
          entries.push({ key: item.dir, catalog: item.previous });
        }
        continue;
      }
      const probed = item.probed;
      if (probed && probed.supported === true && catalogFromResult(probed)) {
        entries.push({ key: item.dir, catalog: catalogFromResult(probed) });
        reportedSignOuts.delete(item.dir);
        continue;
      }
      if (probed && probed.supported === false && ['not-signed-in', 'invalid-account-dir', 'account-unverified'].includes(probed.reason)) {
        markAccountSignedOut(item.dir, { wasKnown: true, hadCatalog: Boolean(item.previous), notifyChange: false });
        continue;
      }
      if (item.previous && catalogFromResult(item.previous)) {
        entries.push({ key: item.dir, catalog: item.previous });
      } else {
        failedListing = failedListing || probed || { supported: false, reason: 'probe-failed' };
      }
    }

    // A partial catalog without the default binding or an explicit sign-out cannot
    // pass main.js's account check; keep the retryable failure in that case.
    if (!defaultResult && !defaultSignedOut && failedListing) return failedListing;
    if (entries.length === 1 && entries[0].key === 'default') {
      return { supported: true, ...entries[0].catalog };
    }
    if (entries.length > 0) {
      const merged = mergeModelCatalogs(entries);
      return {
        supported: true,
        ...merged,
        ...(defaultSignedOut ? { defaultSignedOut: true } : {}),
        ...(!defaultSignedOut && defaultResult
          ? {
            ...(typeof defaultResult.sessionId === 'string' && defaultResult.sessionId ? { sessionId: defaultResult.sessionId } : {}),
            ...(typeof defaultResult.modelOwner === 'string' ? { modelOwner: defaultResult.modelOwner } : {}),
            ...(typeof defaultResult.modelEpoch === 'string' ? { modelEpoch: defaultResult.modelEpoch } : {}),
          }
          : {}),
      };
    }
    if (failedListing) return failedListing;
    if (defaultSignedOut) return { supported: false, reason: 'not-signed-in' };
    return { supported: false, reason: 'probe-failed' };
  })();
  try {
    return await Promise.race([work, deadline]);
  } catch {
    return { supported: false, reason: 'probe-failed' };
  } finally {
    clearTimeout(deadlineTimer);
  }
}

async function handleDiagnostics(params) {
  const generatedAt = Date.now();
  const locale = params && typeof params.locale === 'string' ? params.locale : undefined;
  const det = await detectKiro({
    getGeneration: defaultGeneration,
    force: Boolean(params?.force),
    locale,
    authTimeoutMs: USAGE_AUTH_TIMEOUT_MS,
    onSpawn: trackChild,
  });

  const cliOk = Boolean(det && (det.available === true || det.reason === 'not-signed-in'));
  const cliSummary = cliOk
    ? `kiro-cli ${det.version || 'unknown'} (${det.source || 'auto'})`
    : `unavailable (${(det && det.reason) || 'not-installed'})`;

  const authState = det && det.auth && typeof det.auth.state === 'string'
    ? det.auth.state
    : 'unknown';
  const authOk = authState === 'signed-in';

  const cached = readUsageCache();
  const fingerprint = fingerprintFromAuth(det && det.auth);
  const detPath = det && typeof det.path === 'string' ? det.path : null;
  const cacheAgeMs = timestampAgeMs(cached && cached.updatedAt, generatedAt);
  const cacheAgeSec = cacheAgeMs === null ? null : Math.round(cacheAgeMs / 1000);
  const windowCount = cached && cached.usage && Array.isArray(cached.usage.windows)
    ? cached.usage.windows.length
    : 0;
  const cacheMatch = !cached
    ? 'none'
    : (!fingerprint || !detPath
      ? 'unverified'
      : (cacheMatches(cached, detPath, fingerprint) ? 'match' : 'mismatch'));
  const lastActiveAge = timestampAgeMs(cached && cached.lastActiveAt, generatedAt);
  const active = lastActiveAge !== null && lastActiveAge <= USAGE_ACTIVE_WINDOW_MS;
  const backoffLookup = lookupUsageBackoff(undefined, fingerprint, detPath, generatedAt);
  let backoffSummary = 'none';
  let backoffActive = false;
  if (backoffLookup.status === 'invalid' || backoffLookup.status === 'unknown') {
    backoffSummary = 'unknown';
  } else if (backoffLookup.state) {
    const remainingMs = backoffLookup.state.nextAllowedAt - generatedAt;
    if (remainingMs > 0) {
      backoffActive = true;
      const retryInSec = Math.max(1, Math.ceil(remainingMs / 1000));
      backoffSummary = `active(failures=${backoffLookup.state.failures},retryIn=${retryInSec}s)`;
    }
  }

  const checks = [
    { id: 'cli', ok: cliOk, summary: cliSummary },
    { id: 'auth', ok: authOk, summary: `state=${authState}` },
    {
      id: 'usage',
      ok: !backoffActive,
      summary: `cacheAge=${cacheAgeSec === null ? 'none' : cacheAgeSec + 's'}, cacheMatch=${cacheMatch}, active=${active}, windows=${windowCount}, backoff=${backoffSummary}`,
    },
    {
      id: 'protocol',
      ok: true,
      summary: `contextSnapshot=v1(remote), systemPrompt=remote, hostToolsOnly=supported, engineMode=${readEngineMode()}`,
    },
    {
      id: 'env',
      ok: true,
      summary: `plugin=${PLUGIN_VERSION}, os=${process.platform}/${process.arch}, node=${process.version}, proxy=${proxyDiagnosticsSummary()}`,
    },
  ];

  const summaryLines = [
    `[Kiro Harness Diagnostics · ${new Date(generatedAt).toISOString()}]`,
    ...checks.map((check) => `- ${check.ok ? 'OK' : 'WARN'} [${check.id}] ${check.summary}`),
  ];

  return {
    ok: true,
    generatedAt,
    checks,
    summaryText: summaryLines.join('\n'),
  };
}

const handlers = {
  async detect(params) {
    const locale = params && typeof params.locale === 'string' ? params.locale : undefined;
    const scope = catalogs.begin('default');
    const skipAuth = Boolean(params?.skipAuth);
    const status = await detectKiro({
      locale, onSpawn: trackChild, getGeneration: defaultGeneration,
      force: Boolean(params?.force), skipAuth,
    });
    if (!skipAuth) observeUsageScope('default', status.available ? status.path : null, status.auth);
    const observed = skipAuth ? null : catalogs.observe(scope, status.path, status.auth, false, status.version);
    if (!skipAuth && status.auth && status.auth.state === 'signed-in') {
      markAccountSignedIn('default');
    } else if (!skipAuth && status.auth && status.auth.state === 'signed-out') {
      defaultKnownSignedIn = false;
      defaultSignedOutAt = Date.now();
    }
    return { ...status, ...catalogs.binding(observed), engineMode: readEngineMode() };
  },
  async listModels(params) {
    const query = params && typeof params === 'object' ? params : {};
    if (Object.hasOwn(query, 'accountDir')) return catalogs.query(query);
    return listModelsGlobal(query);
  },
  async usage(params, request) {
    const force = Boolean(
      (request && request.cindy && request.cindy.retryTimedOutUsage)
      || (params && params.force),
    );
    const preview = Boolean(
      request
      && request.cindy
      && request.cindy.usagePreview === true
      && request.id !== undefined
      && request.id !== null,
    );
    const result = await fetchUsageInternal({
      force,
      accountDir: params && params.accountDir,
      preview,
      requestId: request ? request.id : null,
    });
    if (preview && result && result.error === 'usage-timeout') {
      throw usageTimeoutError();
    }
    return result && result.usage ? result.usage : null;
  },
  async usageDetail(params) {
    try {
      return await fetchUsageInternal({
        force: Boolean(params && params.force),
        accountDir: params && params.accountDir,
      });
    } catch (error) {
      return {
        ok: false,
        error: (error && error.data && error.data.reason) || 'usage-error',
        message: String(error && error.message ? error.message : error).slice(0, 200),
        usage: null,
        detail: null,
      };
    }
  },
  async accountStatus(params) {
    const target = targetAccountOf(params);
    if (!target) return null;
    const { key, accountDir, env, cacheRoot } = target;
    const wasKnown = key === 'default' ? defaultKnownSignedIn : signedInAccountDirs.has(key);
    const hadCatalog = Boolean(catalogs.catalogOf(key));
    const modelsScope = catalogs.begin(key);
    if (accountDir && (isIsolationUnverified(accountDir) || !hasVerifiedIsolatedSignIn(accountDir))) {
      catalogs.observe(modelsScope, null, null);
      observeUsageScope(key, null, null);
      markAccountSignedOut(key, { wasKnown, hadCatalog });
      return { state: 'signed-out' };
    }

    const choice = resolveKiroLaunchChoice({ onSpawn: trackChild });
    if (!choice.path) {
      catalogs.observe(modelsScope, null, null);
      observeUsageScope(key, null, null);
      return null;
    }

    const state = usageStateFor(key);
    const generation = state.probeGeneration;
    const probeKey = JSON.stringify([choice.path, generation, Boolean(params?.force)]);
    if (!state.statusProbes.has(probeKey)) {
      const pending = probeAuthStatus(choice.path, { env, onSpawn: trackChild }).then(auth => {
        if (generation !== state.probeGeneration || resolveKiroLaunchChoice().path !== choice.path) return null;
        catalogs.observe(modelsScope, choice.path, auth, true);
        observeUsageScope(key, auth.state === 'signed-in' ? choice.path : null, auth);
        return auth;
      }).finally(() => state.statusProbes.delete(probeKey));
      state.statusProbes.set(probeKey, pending);
    }
    const auth = await state.statusProbes.get(probeKey);
    if (!auth) return null;
    if (auth.state === 'signed-out') {
      markAccountSignedOut(key, { wasKnown, hadCatalog });
      return { state: 'signed-out' };
    }
    if (auth.state === 'unknown') return null;
    markAccountSignedIn(key, { notifyReady: true });

    const identity = {};
    if (typeof auth.identity === 'string' && auth.identity.trim()) {
      const raw = auth.identity.trim();
      if (raw.includes('@')) identity.email = raw;
      else identity.detail = raw;
    }
    const fingerprint = fingerprintFromAuth(auth);
    const cached = readUsageCache(cacheRoot ? { cacheRoot } : undefined);
    const sameAccount = cacheMatches(cached, choice.path, fingerprint);
    const plan = sameAccount && cached.detail && typeof cached.detail.plan === 'string'
      ? cached.detail.plan
      : null;
    const models = accountModelIds(catalogs.catalogOf(key));

    return {
      state: 'signed-in',
      ...(Object.keys(identity).length > 0 ? { identity } : {}),
      ...(plan ? { plan } : {}),
      ...(fingerprint ? { fingerprint } : {}),
      ...(models.length > 0 ? { models } : {}),
    };
  },
  async accountLogin(params) {
    if (!params || params.harnessId !== HARNESS_ID) return { ok: false, error: 'unsupported' };
    const method = loginMethodOf(params.methodId);
    if (!method) return { ok: false, error: 'unsupported' };
    if (params.secret !== undefined) return { ok: false, error: 'invalid-secret' };
    if (activeLogin) return { ok: false, error: 'busy' };

    const target = targetAccountOf(params);
    if (!target) return { ok: false, error: 'failed', message: 'Account directory is invalid or unavailable.' };
    const { key, accountDir, env, cacheRoot } = target;
    const cacheOpts = cacheRoot ? { cacheRoot } : undefined;

    const choice = resolveKiroLaunchChoice({ onSpawn: trackChild });
    if (!choice.path) return { ok: false, error: 'not-installed' };

    const loginState = { key, child: null, probeChild: null, progressTimer: null, cancelled: false, timedOut: false };
    activeLogin = loginState;
    usageStateFor(key).probeGeneration += 1;
    const modelsScope = catalogs.begin(key, true);
    modelsScope.login = true;
    observeUsageScope(key, null, null);

    try {
      const onSpawn = (probeChild) => {
        loginState.probeChild = probeChild;
        trackChild(probeChild);
      };
      // Kiro refuses login when already signed in. Verify that session before
      // starting a new login, never using a probe to unlock an unverified store.
      if (!accountDir || hasVerifiedIsolatedSignIn(accountDir)) {
        const existing = await probeAuthStatus(choice.path, { env, onSpawn });
        if (loginState.cancelled) return { ok: false, error: 'cancelled' };
        if (accountDir && existing.state === 'unknown') {
          return { ok: false, error: 'failed', message: 'Could not check the isolated Kiro account.' };
        }
        if (existing.state === 'signed-in') {
          const verified = await verifyExistingSession(choice.path, { env, onSpawn }).catch(() => false);
          if (loginState.cancelled) return { ok: false, error: 'cancelled' };
          if (!verified || (accountDir && !hasVerifiedIsolatedSignIn(accountDir))) {
            return { ok: false, error: 'failed', message: 'Could not verify the existing Kiro session.' };
          }
          catalogs.observe(modelsScope, choice.path, existing, true);
          observeUsageScope(key, choice.path, existing);
          if (!method.provider || existing.provider === method.provider) {
            markAccountSignedIn(key);
            notify('account-ready', {});
            clearUsageBackoffFor(cacheOpts, fingerprintFromAuth(existing), choice.path);
            return { ok: true };
          }
          return {
            ok: false,
            error: 'failed',
            message: existing.provider
              ? 'This Kiro account is already signed in with a different method. Sign out in kiro-cli before switching.'
              : 'This Kiro account is already signed in. Sign out in kiro-cli before switching sign-in methods.',
          };
        }
      }

      let beforeSnapshot = null;
      if (accountDir) {
        try {
          ensureAccountSubdirs(accountDir);
          // Mark unverified BEFORE running login so any interrupted, failed, or
          // non-isolated login keeps this directory locked out of status/usage/tasks.
          markIsolationUnverified(accountDir);
          beforeSnapshot = snapshotIsolatedStoreFiles(accountDir);
        } catch (error) {
          return { ok: false, error: 'failed', message: cleanLoginMessage(error && error.message) || 'Could not prepare account directory.' };
        }
      }

      let child;
      try {
        child = spawnKiro(choice.path, [...method.args], {
          stdio: ['ignore', 'pipe', 'pipe'],
          env,
          cwd: accountDir || os.tmpdir(),
        });
      } catch (error) {
        return {
          ok: false,
          error: 'failed',
          message: method.genericFailure
            ? 'Could not start kiro-cli sign-in.'
            : cleanLoginMessage(error && error.message) || 'Could not start kiro-cli login.',
        };
      }
      loginState.child = child;
      trackChild(child);
      loginState.progressTimer = setInterval(() => {
        reply({ jsonrpc: '2.0', method: 'progress', params: { stage: 'waiting-for-browser' } });
      }, loginProgressIntervalMs());
      if (typeof loginState.progressTimer.unref === 'function') loginState.progressTimer.unref();

      const exit = await new Promise((resolve) => {
        let stderrBuf = '';
        let settled = false;
        const done = (result) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          clearLoginProgress(loginState);
          resolve(result);
        };
        const timer = setTimeout(() => {
          loginState.timedOut = true;
          clearLoginProgress(loginState);
          stopLoginChild(child);
        }, accountLoginTimeoutMs());
        if (typeof timer.unref === 'function') timer.unref();
        if (method.genericFailure) {
          child.stderr.resume();
        } else {
          child.stderr.on('data', (chunk) => {
            if (stderrBuf.length < 4096) stderrBuf += String(chunk);
          });
        }
        child.stdout.resume();
        child.on('error', (error) => done({ code: null, stderr: error && error.message ? error.message : String(error) }));
        child.on('close', (code) => done({ code, stderr: stderrBuf }));
      });

      if (loginState.cancelled) return { ok: false, error: 'cancelled' };
      if (loginState.timedOut) return { ok: false, error: 'timeout', message: 'Sign-in timed out.' };
      if (exit.code !== 0) {
        if (method.genericFailure) {
          return {
            ok: false,
            error: 'failed',
            message: 'Sign-in did not complete. Check that a desktop browser is available and that kiro-cli supports this sign-in method.',
          };
        }
        const message = cleanLoginMessage(exit.stderr);
        return { ok: false, error: 'failed', ...(message ? { message } : {}) };
      }

      if (accountDir) {
        const afterSnapshot = snapshotIsolatedStoreFiles(accountDir);
        if (!hasUpdatedIsolatedStoreFile(beforeSnapshot, afterSnapshot)) {
          return {
            ok: false,
            error: 'failed',
            message: 'kiro-cli did not store sign-in state inside the isolated account directory.',
          };
        }
      }

      const auth = await probeAuthStatus(choice.path, { env, onSpawn });
      if (loginState.cancelled) return { ok: false, error: 'cancelled' };
      if (!auth || auth.state !== 'signed-in') {
        return {
          ok: false,
          error: 'failed',
          message: 'Sign-in could not be verified inside the isolated account directory.',
        };
      }

      if (accountDir) {
        clearIsolationUnverified(accountDir);
      }
      catalogs.observe(modelsScope, choice.path, auth, true);
      observeUsageScope(key, choice.path, auth);
      markAccountSignedIn(key);
      notify('account-ready', {});
      clearUsageBackoffFor(cacheOpts, fingerprintFromAuth(auth), choice.path);
      return { ok: true };
    } finally {
      modelsScope.login = false;
      clearLoginProgress(loginState);
      if (activeLogin === loginState) activeLogin = null;
    }
  },
  async accountLoginCancel(params) {
    if (params && params.harnessId !== undefined && params.harnessId !== HARNESS_ID) return { ok: true };
    if (!activeLogin) return { ok: true };
    const key = params && params.accountDir ? params.accountDir : null;
    if (key && activeLogin.key !== key) return { ok: true };
    activeLogin.cancelled = true;
    clearLoginProgress(activeLogin);
    stopLoginChild(activeLogin.child);
    stopLoginChild(activeLogin.probeChild);
    return { ok: true };
  },
  async setKiroPath(params) {
    const result = await chooseKiro(params && params.path, { onSpawn: trackChild });
    if (result.ok) resetAllUsageScopes();
    return result;
  },
  async clearKiroPath() {
    const result = clearChosenKiro();
    if (result.ok) resetAllUsageScopes();
    return result;
  },
  async setEngineMode(params) {
    return writeEngineMode(params && typeof params.mode === 'string' ? params.mode : '');
  },
  async diagnostics(params) {
    return handleDiagnostics(params);
  },
  async cliMaintenance(params) {
    try {
      return await cliMaintenanceManager.handle(params);
    } finally {
      if (params?.action === 'update') {
        invalidateDiscovery();
        resetAllUsageScopes();
      }
    }
  },
  async cliMaintenanceCancel() {
    return cliMaintenanceManager.cancel();
  },
};

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

input.on('line', (line) => {
  if (!line.trim()) return;
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    replyError(null, -32700, 'Parse error');
    return;
  }
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    replyError(null, -32600, 'Invalid request');
    return;
  }
  const hasId = Object.prototype.hasOwnProperty.call(request, 'id') && request.id !== null;
  if (typeof request.method !== 'string') {
    if (hasId) replyError(request.id, -32600, 'Invalid request');
    return;
  }
  const handler = Object.prototype.hasOwnProperty.call(handlers, request.method) ? handlers[request.method] : null;
  if (!handler) {
    if (hasId) replyError(request.id, -32601, 'Method not found');
    return;
  }
  Promise.resolve()
    .then(() => handler(request.params, request))
    .then(
      (result) => {
        if (hasId) reply({ jsonrpc: '2.0', id: request.id, result });
      },
      (error) => {
        process.stderr.write(`[kiro-acp worker] ${request.method} failed: ${error && error.message ? error.message : error}\n`);
        if (hasId) {
          if (error && error.code === -32001) {
            replyError(request.id, -32001, String(error.message || 'Timed out'), error.data);
          } else {
            replyError(request.id, -32603, `Kiro Harness ${request.method} failed`);
          }
        }
      },
    );
});

input.on('close', () => {
  stopActiveChildren();
  process.exit(0);
});

process.on('SIGTERM', () => {
  stopActiveChildren();
  process.exit(0);
});
process.on('SIGINT', () => {
  stopActiveChildren();
  process.exit(0);
});

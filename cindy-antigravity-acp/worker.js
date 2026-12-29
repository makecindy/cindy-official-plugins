'use strict';

/**
 * Node worker (json-rpc-stdio). One JSON-RPC 2.0 object per line in each direction;
 * stdout carries protocol messages only.
 *
 * Methods:
 *   detect({ locale? }) -> { available, path?, customPath?, customPathConfigured?, version?, reason?, message?, messages?, detail? }
 *     Finds the local agy executable and checks that `agy --version` runs. `message`
 *     is in the requested locale ('zh-CN' or English); `messages` carries both.
 *   setCustomPath({ path, locale? }) -> { ok: true, customPath, detection } | { ok: false, error, detail? }
 *     Validates and probes a user-supplied absolute path to agy before saving it, or clears it
 *     when `path` is an empty string, then returns a fresh detection result.
 *   getEnv() -> { text, invalid? }
 *     The extra environment variables for agy as settings-page text (KEY=VALUE per line); `invalid`
 *     when the saved file can't be used (agy then starts without them).
 *   setEnv({ text }) -> { ok: true, text } | { ok: false, error, line? }
 *     Validates and saves them (see agy-env-vars.js). Only agy processes started afterwards use them.
 *   listModels({ sessionId?, incremental? })
 *     -> { supported: true, models: [{ id, name, description?, group?, efforts?, defaultEffort? }],
 *          modes?, defaultMode?, sessionId?, defaultSignedOut? }
 *      | { supported: false, reason: 'not-installed' | 'not-signed-in' } | { supported: true, error, detail? }
 *     Asks agy over ACP in each signed-in account's dedicated session (see agy-models.js) and
 *     merges the union of models across the original login and all verified signed-in isolated
 *     accounts (with bounded concurrency and per-account caching on incremental pool refreshes).
 *     Each account's own `accountStatus.models` stays isolated to that account. A listing that
 *     names no model from any account is reported as an error, so Cindy keeps the models it has.
 *   accountStatus({ harnessId, accountDir?, force? }) -> { state: 'signed-in', identity?, plan?, fingerprint?, models?, verification? } | { state: 'signed-out' } | null
 *     Cindy's engine accounts (the engine publishes `accounts: { methods: [{ id: 'oauth-personal', kind: 'browser' }] }`):
 *     reads either the original agy login (no `accountDir`) or an isolated account directory Cindy created.
 *     `identity.email` and `fingerprint` come from agy's own log of the check, for both alike.
 *     `verification: { url }` when the last /usage of this account got Google's "Verify your account
 *     to continue": Cindy shows the page to open and keeps tasks off the account. While it is set,
 *     each status read checks again with its own /usage (older Cindy ignores the field).
 *   accountLogin({ harnessId, accountDir?, methodId: 'oauth-personal' }) -> { ok: true } | { ok: false, error, message? }
 *     Runs agy's Google browser sign-in for the original login or `accountDir`, sending `progress`
 *     notifications every 10 s while waiting.
 *   accountLoginCancel({ harnessId, accountDir? }) -> { ok: true }
 *     Cancels an in-flight Google sign-in for the matching account.
 *   adoptModelSession({ sessionId }) -> { ok: true, adopted } | { ok: false, error: 'invalid' | 'busy' }
 *     main.js hands over the model-list session it saved, so accountStatus can read the tier before
 *     the next listing (plugins upgraded from 0.4.x kept it only in main.js). Kept only when the worker
 *     remembers none; starts no agy.
 *   usage({ harnessId?, accountDir? }) -> { updatedAt, windows } | null   (agy's native /usage, see agy-usage.js)
 *   cliMaintenance({ action, version?, op? }) -> { state, version } | { error }
 *     Checks, installs or updates agy (see cli-installer.cjs). While installing it sends `progress`
 *     keep-alives and `cli-progress` { op, events } notifications for the settings page.
 *   accountLogin answers { ok: false, error: 'busy' } while a custom path is being saved: the account it
 *   would act on is the one of the executable being replaced. There is no sign-out: removing an account
 *   in Cindy only stops Cindy using it.
 *   OAuth tokens stay in agy's own storage and the worker never opens agy's credential files; the
 *   email it reports comes from agy's log, the tier from ACP.
 */

const readline = require('node:readline');
const maintain = require('./cli-installer.cjs');
const { accountDirProblem, hasVerifiedIsolatedSignIn, isIsolationUnverified } = require('./agy-account-dir.js');
const { configFilePath, detectAgy, readCustomAgyConfig, runVersion, validateCustomPath, writeCustomAgyPath } = require('./resolve-agy.js');
const { formatEnvText, readEnvConfig, writeEnvText } = require('./agy-env-vars.js');
const { listModels, mergeModelCatalogs, readModelSession, rememberModelSession } = require('./agy-models.js');
const account = require('./agy-account.js');
const { readUsageReport, usageRetryFor, statusRetryFor, resetAllAccountRetries } = require('./agy-usage.js');

const { gatewayMode, saveGatewayMode, managedGatewayPresent } = require('./gateway-mode.js');
const HARNESS_ID = 'agy';
/** Cindy waits 26 s for accountStatus; answer "unknown" before that rather than not at all. */
const ACCOUNT_STATUS_DEADLINE_MS = 20_000;
/** Cindy keeps browser accountLogin alive up to 11 minutes while progress notifications arrive. */
const ACCOUNT_LOGIN_TIMEOUT_MS = 10 * 60_000;
const LOGIN_MESSAGE_MAX = 200;
const ACCOUNT_LOGIN_ERRORS = new Set(['cancelled', 'timeout', 'busy', 'unsupported', 'invalid-secret', 'failed']);

function reply(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function replyError(id, code, message, data) {
  reply({ jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } });
}

/** `promise`'s value, or `fallback` once `ms` passed (the work itself still finishes and cleans up). */
function withDeadline(promise, ms, fallback) {
  let timer;
  const expired = new Promise((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([promise, expired]).finally(() => clearTimeout(timer));
}

function cleanLoginMessage(text) {
  if (typeof text !== 'string') return undefined;
  // eslint-disable-next-line no-control-regex
  const flat = text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!flat) return undefined;
  return flat.length > LOGIN_MESSAGE_MAX ? flat.slice(0, LOGIN_MESSAGE_MAX - 1) + '…' : flat;
}

/**
 * Validates `harnessId` and optional `accountDir` for Cindy's engine-account worker methods.
 * Returns `{ key, accountDir? }` or `null` when the request is not for this engine or names
 * an unusable account directory.
 */
function targetAccountOf(params, harnessRequired) {
  const harnessId = params && params.harnessId;
  if (harnessRequired ? harnessId !== HARNESS_ID : harnessId !== undefined && harnessId !== HARNESS_ID) return null;
  const accountDir = params && params.accountDir !== undefined ? params.accountDir : undefined;
  if (accountDir === undefined) return { key: '' };
  if (accountDirProblem(accountDir)) return null;
  return { key: accountDir, accountDir };
}

const usageReads = new Map();
const accountStatusReads = new Map();
const accountQueues = new Map();
const activeAccountProbes = new Map();
const MAX_CONCURRENT_USAGE = 2;
const MAX_CONCURRENT_MODEL_LISTS = 2;
const MODEL_CATALOG_CACHE_TTL_MS = 60_000;
const MODEL_CATALOG_REFRESH_DEADLINE_MS = 75_000;
let activeUsageCount = 0;
const usageWaiters = [];
// Accounts Google asked to verify in a browser ("Verify your account to continue"), learned from
// /usage: key -> the verification page. In memory only; a later successful /usage clears it.
const verificationUrls = new Map();
const rememberedPlans = new Map();
const signedInAccountDirs = new Set();
const reportedSignOuts = new Set();
// Added account directory -> how many models its last status named (a paid plan names more than a trial).
const accountModelCounts = new Map();
// Per-account model catalog cache (`''` for default login, or isolated `accountDir`), used on
// incremental pool refreshes so newly added/removed accounts do not re-probe unchanged ones.
const accountModelCatalogs = new Map();
let defaultKnownSignedIn = false;
let defaultSignedOutAt = 0;
let maintenanceActive = false;
let customPathPending = 0;
let modelSourceRevision = 0;
let customPathQueue = Promise.resolve();
let activeLoginPromise = null;
let activeLoginKey = null;

function registerProbe(key, controller) {
  let set = activeAccountProbes.get(key);
  if (!set) {
    set = new Set();
    activeAccountProbes.set(key, set);
  }
  set.add(controller);
  return () => {
    set.delete(controller);
    if (set.size === 0) activeAccountProbes.delete(key);
  };
}

function abortAccountProbes(key) {
  const set = activeAccountProbes.get(key);
  if (!set) return;
  for (const controller of [...set]) controller.abort();
}

/**
 * Serializes short-lived agy invocations for the same account directory (or default login `''`),
 * preventing concurrent token refreshes from corrupting file-backed credentials while allowing
 * independent accounts to run in parallel.
 */
function withAccountLock(key, task, { abortable = false, signal } = {}) {
  const controller = abortable ? new AbortController() : null;
  const unregister = controller ? registerProbe(key, controller) : null;
  const abortFromSignal = controller && signal ? () => controller.abort() : null;
  if (abortFromSignal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', abortFromSignal, { once: true });
  }
  const prev = accountQueues.get(key) || Promise.resolve();
  const run = prev.then(() => {
    if (controller?.signal.aborted) return undefined;
    return task(controller?.signal);
  });
  const tail = run.catch(() => {}).finally(() => {
    if (unregister) unregister();
    if (abortFromSignal) signal.removeEventListener('abort', abortFromSignal);
    if (accountQueues.get(key) === tail) accountQueues.delete(key);
  });
  accountQueues.set(key, tail);
  return run;
}

/**
 * Bounds global concurrent usage polls so multi-account refreshes do not burst proxy connections
 * or spawn dozens of simultaneous CLI processes. Acquired before any per-account lock so queued
 * usage calls never block `accountStatus` or `accountLogin`.
 */
function withUsageSlot(task) {
  let acquired;
  if (activeUsageCount < MAX_CONCURRENT_USAGE) {
    activeUsageCount += 1;
    acquired = Promise.resolve();
  } else {
    acquired = new Promise((resolve) => usageWaiters.push(resolve));
  }
  return acquired.then(async () => {
    try {
      return await task();
    } finally {
      const next = usageWaiters.shift();
      if (next) next();
      else activeUsageCount -= 1;
    }
  });
}

function modelIdsKeyOf(models) {
  if (!Array.isArray(models) || models.length === 0) return '';
  const ids = [];
  for (const item of models) {
    const id = typeof item === 'string' ? item : item?.id;
    if (typeof id === 'string' && id) ids.push(id);
  }
  return [...new Set(ids)].sort().join('\0');
}

function cachedAccountCatalog(key, revision, now) {
  const entry = accountModelCatalogs.get(key);
  if (!entry || entry.revision !== revision || now - entry.at >= MODEL_CATALOG_CACHE_TTL_MS) return null;
  if (key && (accountDirProblem(key) || !hasVerifiedIsolatedSignIn(key))) {
    accountModelCatalogs.delete(key);
    return null;
  }
  return entry.catalog;
}

function lastKnownAccountCatalog(key, revision) {
  const entry = accountModelCatalogs.get(key);
  if (!entry || entry.revision !== revision) return null;
  if (key && (accountDirProblem(key) || !hasVerifiedIsolatedSignIn(key))) {
    accountModelCatalogs.delete(key);
    return null;
  }
  return entry.catalog;
}

function mergedModelListing(entries, { defaultSignedOut = false, defaultSessionId, defaultTier } = {}) {
  if (entries.length === 1 && entries[0].key === '') return entries[0].catalog;
  const merged = mergeModelCatalogs(entries);
  return {
    supported: true,
    ...merged,
    ...(defaultSignedOut ? { defaultSignedOut: true } : {}),
    ...(!defaultSignedOut && defaultSessionId ? { sessionId: defaultSessionId } : {}),
    ...(!defaultSignedOut && defaultTier ? { tier: defaultTier } : {}),
  };
}

function previousModelListing(revision) {
  if (activeLoginKey !== null || (!defaultKnownSignedIn && !defaultSignedOutAt)) {
    return { supported: true, error: 'list-failed', detail: 'model listing deadline exceeded' };
  }

  const entries = [];
  let defaultCatalog = null;
  if (defaultKnownSignedIn) {
    const catalog = lastKnownAccountCatalog('', revision);
    if (!catalog) return { supported: true, error: 'list-failed', detail: 'model listing deadline exceeded' };
    defaultCatalog = catalog;
    entries.push({ key: '', catalog });
  }
  for (const dir of signedInAccountDirs) {
    if (accountDirProblem(dir) || !hasVerifiedIsolatedSignIn(dir)) continue;
    const catalog = lastKnownAccountCatalog(dir, revision);
    if (!catalog) return { supported: true, error: 'list-failed', detail: 'model listing deadline exceeded' };
    entries.push({ key: dir, catalog });
  }
  if (entries.length === 0) return { supported: true, error: 'list-failed', detail: 'model listing deadline exceeded' };
  return mergedModelListing(entries, {
    defaultSignedOut: !defaultKnownSignedIn && defaultSignedOutAt > 0,
    defaultSessionId: defaultCatalog?.sessionId,
    defaultTier: defaultCatalog?.tier,
  });
}

function rememberAccountCatalog(key, catalog, revision) {
  if (revision !== modelSourceRevision) return;
  if (!catalog || catalog.error || !Array.isArray(catalog.models) || catalog.models.length === 0) return;
  accountModelCatalogs.set(key, {
    catalog,
    revision,
    at: Date.now(),
    modelIdsKey: modelIdsKeyOf(catalog.models),
  });
  if (key) accountModelCounts.set(key, catalog.models.length);
}

function notifyModelSourcesChanged() {
  reply({ jsonrpc: '2.0', method: 'model-sources-changed', params: {} });
}

function recordSignOut(key) {
  rememberedPlans.delete(key);
  verificationUrls.delete(key);
  const hadCatalog = accountModelCatalogs.delete(key);
  const wasKnown = key ? signedInAccountDirs.delete(key) : defaultKnownSignedIn;
  if (key) {
    accountModelCounts.delete(key);
  } else {
    defaultKnownSignedIn = false;
    defaultSignedOutAt = Date.now();
  }
  if (!wasKnown && !hadCatalog && reportedSignOuts.has(key)) return;
  reportedSignOuts.add(key);
  if (wasKnown || hadCatalog || readModelSession(key ? { accountDir: key } : undefined)) {
    notifyModelSourcesChanged();
  }
}

async function runBounded(items, limit, workerFn) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const count = Math.min(limit, items.length);
  const runners = [];
  for (let i = 0; i < count; i += 1) {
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

function clearAccountCaches() {
  resetAllAccountRetries(signedInAccountDirs);
  usageReads.clear();
  verificationUrls.clear();
  accountStatusReads.clear();
  rememberedPlans.clear();
  signedInAccountDirs.clear();
  reportedSignOuts.clear();
  accountModelCounts.clear();
  accountModelCatalogs.clear();
  defaultKnownSignedIn = false;
  defaultSignedOutAt = 0;
}

/**
 * The signed-in added accounts to list models with while the original login is signed out: the
 * one whose last status named the most models first, then by directory. The catalog then does not
 * depend on which account's status check happened to finish first.
 */
function fallbackAccountOrder() {
  return [...signedInAccountDirs].sort((a, b) =>
    (accountModelCounts.get(b) || 0) - (accountModelCounts.get(a) || 0) || (a < b ? -1 : a > b ? 1 : 0));
}

/** A listing that names no model is a failed one: publishing it would empty Cindy's model list. */
function usableListing(result) {
  if (result.error || (Array.isArray(result.models) && result.models.length > 0)) return result;
  const { models: _noModels, ...rest } = result;
  return { ...rest, error: 'list-failed', detail: 'agy listed no models.' };
}

async function detectWithGateway(locale) {
  const result = await detectAgy({ locale });
  return { ...result, gatewayMode: gatewayMode(), systemSettings: managedGatewayPresent() };
}

async function applyCustomPath(params) {
  if (maintenanceActive) return { ok: false, error: 'busy' };
  const locale = typeof params.locale === 'string' ? params.locale : undefined;
  const checked = validateCustomPath(params.path);
  if (!checked.ok) return { ok: false, error: checked.error };
  if (checked.path !== null) {
    const probe = await runVersion(checked.path);
    if (!probe.ok) return { ok: false, error: 'not-runnable', detail: probe.detail };
  }
  if (maintenanceActive) return { ok: false, error: 'busy' };
  const saved = writeCustomAgyPath(params.path);
  if (!saved.ok) return { ok: false, error: saved.error };
  clearAccountCaches();
  // Like main.js, start the model listing of the new executable afresh.
  modelSourceRevision += 1;
  rememberModelSession(null);
  const pendingLogin = activeLoginPromise;
  if (pendingLogin) {
    activeLoginCancelled = true;
    account.cancelLogin();
    await pendingLogin.catch(() => {});
  }
  const detection = await detectWithGateway(locale);
  return { ok: true, customPath: saved.customPath, detection };
}

let activeLoginCancelled = false;

function runAccountLogin(accountDir, timeoutMs) {
  const key = accountDir || '';
  if (customPathPending > 0) return Promise.resolve({ ok: false, error: 'busy' });
  if (activeLoginPromise) return Promise.resolve({ ok: false, error: 'busy' });
  activeLoginKey = key;
  activeLoginCancelled = false;
  usageReads.delete(key);
  accountStatusReads.delete(key);
  verificationUrls.delete(key);
  abortAccountProbes(key);
  const options = {
    ...(accountDir ? { accountDir } : {}),
    ...(timeoutMs ? { timeoutMs } : {}),
  };
  const run = withAccountLock(key, () => {
    if (activeLoginCancelled) return { ok: false, error: 'cancelled' };
    return account.login(options, () => {
      reply({ jsonrpc: '2.0', method: 'progress', params: { stage: 'waiting-for-browser' } });
    }, (id) => {
      reply({ jsonrpc: '2.0', method: 'login-recovery', params: { id } });
    }, ({ version, error }) => {
      reply({ jsonrpc: '2.0', method: 'legacy-login-hint', params: { version, error } });
    });
  }).then((result) => {
    if (result && result.ok) {
      if (result.tier && typeof result.tier.name === 'string' && result.tier.name.trim()) {
        rememberedPlans.set(key, result.tier.name.trim());
      }
      accountModelCatalogs.delete(key);
      if (accountDir) {
        signedInAccountDirs.add(accountDir);
      } else {
        defaultKnownSignedIn = true;
        defaultSignedOutAt = 0;
      }
      usageRetryFor(accountDir).reset();
      statusRetryFor(accountDir).reset();
      reply({ jsonrpc: '2.0', method: 'account-ready', params: {} });
    }
    return result;
  }).finally(() => {
    if (activeLoginPromise === run) {
      activeLoginKey = null;
      activeLoginPromise = null;
      activeLoginCancelled = false;
    }
    // A status read that started before the sign-in finished may describe the old state.
    accountStatusReads.delete(key);
    usageReads.delete(key);
  });
  activeLoginPromise = run;
  return run;
}

function rememberVerification(key, report) {
  if (report && report.verificationUrl) verificationUrls.set(key, report.verificationUrl);
  else if (report && report.usage) verificationUrls.delete(key);
}

/**
 * While an account waits for verification, every status read checks again with its own /usage, so
 * Cindy sees the account become usable as soon as the user has verified it in the browser.
 * Runs sequentially inside the caller's per-account lock so it never overlaps `agy acp`.
 */
async function runVerificationProbe(key, accountDir, signal) {
  const report = await readUsageReport({
    ...(accountDir ? { accountDir } : {}),
    ...(signal ? { signal } : {}),
  }).catch(() => ({ usage: null }));
  if (signal?.aborted || report.aborted) return;
  rememberVerification(key, report);
  if (report.usage) usageRetryFor(accountDir).reset();
}

class UsageTimeout extends Error {
  constructor() { super('Quota read timed out'); }
}

const handlers = {
  cliMaintenance(params) {
    const mutating = params && (params.action === 'install' || params.action === 'update');
    if (mutating && customPathPending > 0) return { error: 'busy' };
    if (params && params.action === 'install' && readCustomAgyConfig().kind !== 'none') {
      return { error: 'custom-path' };
    }
    const result = maintain(params, (method, data) => reply({ jsonrpc: '2.0', method, ...(data ? { params: data } : {}) }));
    if (mutating && result && typeof result.then === 'function') {
      maintenanceActive = true;
      return Promise.resolve(result).finally(() => { maintenanceActive = false; });
    }
    return result;
  },
  usage(params, requestId, feedback) {
    const target = targetAccountOf(params, false);
    if (!target) return null;
    const { key, accountDir } = target;
    const preview = feedback?.usagePreview === true && requestId != null;
    if (activeLoginKey === key) return null;
    const usageRetry = usageRetryFor(accountDir);
    const retry = usageRetry.current();
    if (retry && !(retry.timedOut && feedback?.retryTimedOutUsage === true)) {
      if (preview && retry.timedOut) throw new UsageTimeout();
      return null;
    }
    let read = usageReads.get(key);
    if (!read) {
      read = withUsageSlot(async () => {
        if (usageReads.get(key) !== read || activeLoginKey === key) return null;
        // The provider page can request status and usage concurrently. Share its silent ACP
        // check before starting /usage.
        const status = await withDeadline(handlers.accountStatus(params), 10000, undefined);
        if (usageReads.get(key) !== read || activeLoginKey === key) return null;
        if (status === undefined && preview) throw new UsageTimeout();
        // A verification check already ran /usage for this status read.
        if (status?.state !== 'signed-in' || status.verification || status.plan === account.GATEWAY_PLAN) return null;
        const report = await withAccountLock(key, (signal) => {
          if (usageReads.get(key) !== read || activeLoginKey === key || signal?.aborted) {
            return { usage: null, aborted: true };
          }
          return readUsageReport({
            ...(accountDir ? { accountDir } : {}),
            // Only an actual /usage success may clear a pending verification.
            allowStatusLine: !verificationUrls.has(key),
            signal,
            ...(preview ? { onUsage(usage) {
              if (usageReads.get(key) === read) reply({ jsonrpc: '2.0', method: 'cindy/harness-usage-preview', params: { requestId, usage } });
            } } : {}),
          });
        }, { abortable: true }).catch(() => ({ usage: null }));
        if (!report || report.aborted || usageReads.get(key) !== read) return null;
        rememberVerification(key, report);
        if (report.usage) usageRetry.reset();
        else usageRetry.fail(false, undefined, report.timedOut);
        if (preview && report.timedOut) throw new UsageTimeout();
        return report.usage;
      }).finally(() => {
        if (usageReads.get(key) === read) usageReads.delete(key);
      });
      usageReads.set(key, read);
    }
    return read;
  },
  async detect(params) {
    const locale = params && typeof params.locale === 'string' ? params.locale : undefined;
    return detectWithGateway(locale);
  },
  saveGatewayMode(params) {
    return saveGatewayMode(params?.mode);
  },
  setCustomPath(params) {
    if (!params || typeof params.path !== 'string') return { ok: false, error: 'not-absolute' };
    customPathPending += 1;
    const run = customPathQueue.then(() => applyCustomPath(params));
    customPathQueue = run.catch(() => {});
    return run.finally(() => { customPathPending -= 1; });
  },
  accountStatus(params) {
    const target = targetAccountOf(params, false);
    if (!target) return null;
    const { key, accountDir } = target;
    if (accountDir && isIsolationUnverified(accountDir)) {
      if (activeLoginKey !== key) recordSignOut(key);
      return { state: 'signed-out' };
    }
    if (activeLoginKey === key) return null;
    const force = params?.force === true;
    const statusRetry = statusRetryFor(accountDir);
    if (!force) {
      const retry = statusRetry.current();
      if (retry?.signedOut) {
        recordSignOut(key);
        return { state: 'signed-out' };
      }
      if (retry) return null;
    }
    let read = accountStatusReads.get(key);
    if (!read) {
      // Callers share the probe, its deadline, and a single retry decision.
      const options = accountDir ? { accountDir } : undefined;
      const sessionId = readModelSession(options);
      const fallbackPlan = rememberedPlans.get(key);
      const statusParams = {
        ...(sessionId ? { sessionId } : {}),
        ...(fallbackPlan ? { fallbackPlan } : {}),
      };
      let timeoutDelay;
      let probeAborted = false;
      let probeStarted = false;
      const check = withAccountLock(key, async (signal) => {
        if (signal?.aborted || probeAborted || accountStatusReads.get(key) !== read) {
          probeAborted = true;
          return null;
        }
        probeStarted = true;
        let result;
        try {
          result = await account.accountStatus(statusParams, { ...(options || {}), signal });
        } catch {
          if (signal?.aborted) probeAborted = true;
          return null;
        }
        if (signal?.aborted || accountStatusReads.get(key) !== read) {
          probeAborted = true;
          return null;
        }
        if (result?.state === 'signed-in' && result.plan !== account.GATEWAY_PLAN && verificationUrls.has(key)) {
          await runVerificationProbe(key, accountDir, signal);
        }
        if (signal?.aborted) {
          probeAborted = true;
          return null;
        }
        return result;
      }, { abortable: true })
        .catch(() => null)
        .then((result) => {
          if (probeAborted || accountStatusReads.get(key) !== read) return null;
          if (result?.state === 'signed-in') {
            statusRetry.reset();
            let modelsChanged = false;
            if (Array.isArray(result.models)) {
              const cached = accountModelCatalogs.get(key);
              if (cached && cached.modelIdsKey !== modelIdsKeyOf(result.models)) {
                accountModelCatalogs.delete(key);
                modelsChanged = true;
              }
            }
            if (accountDir) {
              const wasKnown = signedInAccountDirs.has(accountDir);
              signedInAccountDirs.add(accountDir);
              if (Array.isArray(result.models)) accountModelCounts.set(accountDir, result.models.length);
              if (!wasKnown) reply({ jsonrpc: '2.0', method: 'account-ready', params: {} });
              else if (modelsChanged) notifyModelSourcesChanged();
            } else {
              const wasKnown = defaultKnownSignedIn;
              defaultKnownSignedIn = true;
              defaultSignedOutAt = 0;
              if ((!wasKnown && signedInAccountDirs.size > 0) || modelsChanged) {
                accountModelCatalogs.delete('');
                notifyModelSourcesChanged();
              }
            }
          } else {
            const signedOut = result?.state === 'signed-out';
            statusRetry.fail(signedOut, timeoutDelay);
            if (signedOut) recordSignOut(key);
          }
          if (result?.plan === account.GATEWAY_PLAN) {
            rememberedPlans.delete(key);
            verificationUrls.delete(key);
          }
          const verificationUrl = result && result.state === 'signed-in' ? verificationUrls.get(key) : undefined;
          return verificationUrl ? { ...result, verification: { url: verificationUrl } } : result;
        })
        .finally(() => {
          if (accountStatusReads.get(key) === read) accountStatusReads.delete(key);
        });
      // Keep the shared entry until ACP settles once the probe has started. If the deadline expires
      // while still waiting behind another queued same-account operation (e.g. a 30s usage read),
      // answer null without writing a failure cooldown and skip spawning the unstarted probe.
      read = withDeadline(check, ACCOUNT_STATUS_DEADLINE_MS, undefined).then(result => {
        if (result !== undefined) return result;
        if (accountStatusReads.get(key) === read) {
          if (probeStarted) {
            timeoutDelay = statusRetry.fail();
          } else {
            probeAborted = true;
            accountStatusReads.delete(key);
          }
        }
        return null;
      });
      accountStatusReads.set(key, read);
    }
    return read;
  },
  async accountLogin(params) {
    if (!params || params.harnessId !== HARNESS_ID) return { ok: false, error: 'unsupported' };
    if (params.methodId !== account.GOOGLE_METHOD) return { ok: false, error: 'unsupported' };
    if (params.secret !== undefined) return { ok: false, error: 'invalid-secret' };
    const accountDir = params.accountDir !== undefined ? params.accountDir : undefined;
    if (accountDir !== undefined) {
      const problem = accountDirProblem(accountDir);
      if (problem) return { ok: false, error: 'failed', message: cleanLoginMessage(problem) };
    }
    const result = await runAccountLogin(accountDir, ACCOUNT_LOGIN_TIMEOUT_MS);
    if (result && result.ok) return { ok: true };
    const rawError = result && result.error;
    const error = ACCOUNT_LOGIN_ERRORS.has(rawError) ? rawError : 'failed';
    const message = cleanLoginMessage(result && result.detail);
    return { ok: false, error, ...(message ? { message } : {}) };
  },
  recoverLogin(params) {
    return account.recoverLogin(params?.id);
  },
  async accountLoginCancel(params) {
    if (params && params.harnessId !== undefined && params.harnessId !== HARNESS_ID) return { ok: true };
    const accountDir = params && params.accountDir !== undefined ? params.accountDir : null;
    const cancelKey = accountDir || '';
    if (activeLoginPromise && cancelKey === activeLoginKey) {
      activeLoginCancelled = true;
    }
    account.cancelLogin({ accountDir });
    return { ok: true };
  },
  async listModels(params) {
    const revision = modelSourceRevision;
    const incremental = params?.incremental === true;
    const now = Date.now();
    const listingController = new AbortController();
    let deadlineTimer;
    const deadline = new Promise((resolve) => {
      deadlineTimer = setTimeout(() => {
        listingController.abort();
        resolve(previousModelListing(revision));
      }, MODEL_CATALOG_REFRESH_DEADLINE_MS);
    });
    const work = (async () => {
      try {
        let primary = null;
        let primaryCached = false;
        if (activeLoginKey === '') {
          primary = { supported: false, reason: 'not-signed-in' };
        } else if (incremental && defaultSignedOutAt > 0 && now - defaultSignedOutAt < MODEL_CATALOG_CACHE_TTL_MS) {
          primary = { supported: false, reason: 'not-signed-in' };
        } else {
          const cached = incremental ? cachedAccountCatalog('', revision, now) : null;
          if (cached) {
            primary = cached;
            primaryCached = true;
          } else {
            const defaultParams = params && typeof params.sessionId === 'string' && params.sessionId
              ? { sessionId: params.sessionId }
              : {};
            const probed = await withAccountLock(
              '',
              (signal) => listModels(defaultParams, { signal }),
              { abortable: true, signal: listingController.signal },
            ).catch((error) => ({
              supported: true,
              error: 'list-failed',
              detail: String((error && error.message) || error).slice(0, 300),
            }));
            if (listingController.signal.aborted) {
              return { supported: true, error: 'list-failed', detail: 'model listing deadline exceeded' };
            }
            primary = probed === undefined
              ? { supported: true, error: 'list-failed', detail: 'model listing aborted' }
              : probed;
          }
        }

        if (primary && primary.supported === false && primary.reason === 'not-installed') return primary;

        const usableEntries = [];
        let failedListing = null;
        let defaultSignedOut = false;
        let defaultSessionId;
        let defaultTier;

        if (primary && primary.supported) {
          const normalized = primaryCached ? primary : usableListing(primary);
          if (!normalized.error) {
            if (!primaryCached && revision === modelSourceRevision && typeof normalized.sessionId === 'string') {
              rememberModelSession(normalized.sessionId);
            }
            defaultKnownSignedIn = true;
            defaultSignedOutAt = 0;
            defaultSessionId = typeof normalized.sessionId === 'string' ? normalized.sessionId : undefined;
            defaultTier = normalized.tier;
            if (!primaryCached) rememberAccountCatalog('', normalized, revision);
            usableEntries.push({ key: '', catalog: normalized });
          } else {
            const previous = lastKnownAccountCatalog('', revision);
            if (previous) {
              defaultSessionId = typeof previous.sessionId === 'string' ? previous.sessionId : undefined;
              defaultTier = previous.tier;
              usableEntries.push({ key: '', catalog: previous });
            } else if (normalized.detail !== 'agy listed no models.') {
              failedListing = normalized;
            }
          }
        } else if (primary && primary.reason === 'not-signed-in') {
          defaultSignedOut = true;
          defaultKnownSignedIn = false;
          if (activeLoginKey !== '' && !defaultSignedOutAt) defaultSignedOutAt = now;
          accountModelCatalogs.delete('');
        }

        if (listingController.signal.aborted) {
          return { supported: true, error: 'list-failed', detail: 'model listing deadline exceeded' };
        }

        const isolatedDirs = fallbackAccountOrder();
        const isolatedResults = await runBounded(isolatedDirs, MAX_CONCURRENT_MODEL_LISTS, async (dir) => {
          if (activeLoginKey === dir) {
            const previous = lastKnownAccountCatalog(dir, revision);
            return previous ? { dir, catalog: previous, cached: true } : { dir, skipped: true };
          }
          if (accountDirProblem(dir) || !hasVerifiedIsolatedSignIn(dir)) {
            signedInAccountDirs.delete(dir);
            accountModelCounts.delete(dir);
            accountModelCatalogs.delete(dir);
            return { dir, removed: true };
          }
          const cached = incremental ? cachedAccountCatalog(dir, revision, now) : null;
          if (cached) return { dir, catalog: cached, cached: true };
          const options = { accountDir: dir };
          const savedSession = readModelSession(options);
          const probed = await withAccountLock(
            dir,
            (signal) => listModels(savedSession ? { sessionId: savedSession } : {}, { ...options, signal }),
            { abortable: true, signal: listingController.signal },
          ).catch(() => null);
          return { dir, probed };
        });

        if (listingController.signal.aborted) {
          return { supported: true, error: 'list-failed', detail: 'model listing deadline exceeded' };
        }

        for (const item of isolatedResults) {
          if (!item || item.removed || !signedInAccountDirs.has(item.dir)) continue;
          if (item.skipped) continue;
          if (item.cached && item.catalog) {
            usableEntries.push({ key: item.dir, catalog: item.catalog });
            continue;
          }
          const fallback = item.probed;
          if (fallback && fallback.supported) {
            const { sessionId: _unusedSession, tier: _unusedTier, ...cleanCatalog } = usableListing(fallback);
            if (!cleanCatalog.error) {
              if (revision === modelSourceRevision && typeof fallback.sessionId === 'string') {
                rememberModelSession(fallback.sessionId, { accountDir: item.dir });
              }
              rememberAccountCatalog(item.dir, cleanCatalog, revision);
              usableEntries.push({ key: item.dir, catalog: cleanCatalog });
            } else {
              const previous = lastKnownAccountCatalog(item.dir, revision);
              if (previous) usableEntries.push({ key: item.dir, catalog: previous });
              else if (cleanCatalog.detail !== 'agy listed no models.') {
                failedListing = failedListing || (defaultSignedOut ? { ...cleanCatalog, defaultSignedOut: true } : cleanCatalog);
              }
            }
          } else if (fallback && fallback.reason === 'not-signed-in') {
            signedInAccountDirs.delete(item.dir);
            accountModelCounts.delete(item.dir);
            accountModelCatalogs.delete(item.dir);
          } else {
            const previous = lastKnownAccountCatalog(item.dir, revision);
            if (previous) usableEntries.push({ key: item.dir, catalog: previous });
            else failedListing = failedListing || { supported: true, error: 'list-failed', ...(defaultSignedOut ? { defaultSignedOut: true } : {}) };
          }
        }

        if (failedListing) return failedListing;
        if (usableEntries.length > 0) {
          return mergedModelListing(usableEntries, { defaultSignedOut, defaultSessionId, defaultTier });
        }

        if (activeLoginKey !== null || signedInAccountDirs.size > 0 || defaultKnownSignedIn) {
          return { supported: true, error: 'list-failed' };
        }
        return primary;
      } catch (error) {
        return {
          supported: true,
          error: 'list-failed',
          detail: String((error && error.message) || error).slice(0, 300),
        };
      }
    })();
    try {
      return await Promise.race([work, deadline]);
    } finally {
      clearTimeout(deadlineTimer);
    }
  },
  getEnv() {
    const config = readEnvConfig(configFilePath());
    if (config.kind === 'invalid') return { text: '', invalid: true };
    return { text: config.kind === 'configured' ? formatEnvText(config.env) : '' };
  },
  setEnv(params) {
    if (!params || typeof params.text !== 'string') return { ok: false, error: 'invalid' };
    const saved = writeEnvText(configFilePath(), params.text);
    if (!saved.ok) return saved;
    // Quota and status reads may have failed for want of these variables (a proxy, say): read again.
    clearAccountCaches();
    return { ok: true, text: formatEnvText(saved.env) };
  },
  adoptModelSession(params) {
    const sessionId = params && params.sessionId;
    if (typeof sessionId !== 'string' || !sessionId) return { ok: false, error: 'invalid' };
    // The saved session belongs to the executable being replaced.
    if (customPathPending > 0) return { ok: false, error: 'busy' };
    if (readModelSession()) return { ok: true, adopted: false };
    defaultSignedOutAt = 0;
    rememberModelSession(sessionId);
    return { ok: true, adopted: readModelSession() === sessionId };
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
    .then(() => handler(request.params, request.id, request.cindy))
    .then(
      (result) => {
        if (hasId) reply({ jsonrpc: '2.0', id: request.id, result });
      },
      (error) => {
        if (error instanceof UsageTimeout) {
          if (hasId) replyError(request.id, -32001, error.message, { reason: 'usage-timeout' });
          return;
        }
        process.stderr.write(`[agy-acp worker] ${request.method} failed: ${error && error.message ? error.message : error}\n`);
        if (hasId) replyError(request.id, -32603, `Antigravity ${request.method} failed`);
      },
    );
});

input.on('close', () => {
  process.exit(0);
});

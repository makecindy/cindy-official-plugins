'use strict';

/**
 * Antigravity sign-in for Cindy's engine accounts.
 *
 * Sign-in stays with agy: `agy login` (ACP authenticate on older versions) opens the browser to
 * keep the token in its own store. Over ACP the plugin learns whether agy is signed in and the
 * subscription tier name agy reports (`_meta.antigravity.tier`). agy 1.5.18 reports no account
 * identity there; it writes the signed-in email to its own log, so the sign-in check has agy write
 * that run's log to a private temporary file and reads the email from it. The same works for agy's
 * original login and for the accounts Cindy added. The plugin never opens agy's credential files.
 *
 * Verified with agy 1.5.12 (2026-11-19): `authenticate` returns once the browser sign-in finishes.
 * Verified with agy 1.5.18 (2026-11-27): `agy acp --log-file <file>` logs
 * "OAuth: authenticated successfully as <email>" once a request used the sign-in, and no token.
 * agy in a terminal shares the original sign-in. The plugin never signs agy out.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createIsolatedCwd, killTree, spawnAgy } = require('./resolve-agy.js');
const { versionAtLeast } = require('./agy-mcp.js');
const {
  accountDirProblem,
  clearIsolationUnverified,
  ensureAccountSubdirs,
  hasUpdatedIsolatedStoreFile,
  hasVerifiedIsolatedSignIn,
  isIsolationUnverified,
  markIsolationUnverified,
  snapshotIsolatedStoreFiles,
} = require('./agy-account-dir.js');
const { isOAuthValidationNetworkError } = require('./agy-account-errors.js');
const { isSignInRequired, openAgy, tierFromMeta } = require('./agy-client.js');
const recovery = require('./login-recovery.js');
const { modelsFromConfigOptions, probeFolder } = require('./agy-models.js');
const { gatewayDiagnostics, openStatusLog } = require('./agy-probe-log.js');

/** agy's "Log in with Google" method. */
const GOOGLE_METHOD = 'oauth-personal';
const LOGIN_TIMEOUT_MS = 5 * 60_000;
const PROGRESS_INTERVAL_MS = 10_000;
/** How long a cancelled sign-in's agy may take to exit before it is killed. */
const CANCEL_KILL_GRACE_MS = 2_000;
const MAX_DETAIL = 300;

/** The sign-in in progress (at most one): { key, agy, child, cancelled }. */
let activeLogin = null;

function isCancelled(state) {
  return Boolean(state && state.cancelled);
}

function accountKeyOf(options) {
  return options && typeof options.accountDir === 'string' && options.accountDir ? options.accountDir : 'default';
}

function detailOf(error) {
  return String((error && error.message) || error).slice(0, MAX_DETAIL);
}

/**
 * Stops the agy of a cancelled sign-in. One that ignores SIGTERM (for example while stuck in `initialize`)
 * is killed after a short grace, so the cancel always settles instead of waiting for the ACP timeout.
 */
function stopAgy(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  killTree(child);
  const timer = setTimeout(() => killTree(child, 'SIGKILL'), CANCEL_KILL_GRACE_MS);
  if (typeof timer.unref === 'function') timer.unref();
  child.once('exit', () => clearTimeout(timer));
}

const MAX_EMAIL = 254;
const EMAIL_SHAPE = /^[^\s@<>"',;:]+@[^\s@<>"',;:]+\.[^\s@<>"',;:]+$/;
const LOG_EMAIL_PATTERNS = [
  /OAuth: authenticated successfully as (\S+)/g,
  /applyAuthResult: email=([^,\s]+)/g,
];

/**
 * The signed-in email in agy's log text (its last mention), or undefined. Anything that is not a
 * plain email address is ignored, so a changed log format means "no identity", never a wrong one.
 */
function emailFromAgyLog(text) {
  if (typeof text !== 'string') return undefined;
  for (const pattern of LOG_EMAIL_PATTERNS) {
    let found;
    for (const match of text.matchAll(pattern)) found = match[1];
    if (found && found.length <= MAX_EMAIL && EMAIL_SHAPE.test(found)) return found;
  }
  return undefined;
}

/** Stable digest of the account for Cindy's duplicate-login check; holds no credential. */
function fingerprintOf(email) {
  return crypto.createHash('sha256').update(`antigravity-google:${email.toLowerCase()}`).digest('hex').slice(0, 32);
}

const GATEWAY_PLAN = 'Enterprise Gateway';

function statusIdentityFromLog(text) {
  const { authenticated, target } = gatewayDiagnostics(text);
  if (!authenticated) {
    const email = emailFromAgyLog(text);
    return email ? { email } : undefined;
  }
  if (target) {
    try {
      const url = new URL(target);
      if (!url.username && !url.password && url.hostname.length <= 253 && /^[a-z0-9.:[\]-]+$/i.test(url.host)) {
        return { gateway: url.host };
      }
    } catch {}
  }
  return { gateway: true };
}

/** The log is written by agy, not by the reply: give the line a moment to reach the file. */
async function readStatusIdentity(log) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const identity = statusIdentityFromLog(log.readText() || '');
    if (identity) return identity;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return undefined;
}

function canSignIn(init) {
  return Array.isArray(init.authMethods)
    && init.authMethods.some((method) => method && method.id === GOOGLE_METHOD);
}

/** Cindy's engine-account limits for the model ids an account status names. */
const MAX_ACCOUNT_MODELS = 200;
const MAX_ACCOUNT_MODEL_ID = 256;

/** The model ids an ACP session offers this account (a trial plan offers fewer than a paid one). */
function accountModelIds(configOptions) {
  return modelsFromConfigOptions(configOptions)
    .map((model) => model.id)
    .filter((id) => id.length <= MAX_ACCOUNT_MODEL_ID && !/[\u0000-\u001f\u007f-\u009f]/.test(id))
    .slice(0, MAX_ACCOUNT_MODELS);
}

/**
 * Whether agy is signed in, and its tier. Resumes the plugin's model-list session when there is one
 * (that also returns the tier and the models this account offers); otherwise lists sessions, which
 * opens nothing.
 * @returns {Promise<{ supported: true, signedIn: boolean, tier?: { name: string }, models?: string[], email?: string }
 *   | { supported: false, reason: 'not-installed' }>}
 */
async function status(params, options) {
  let log = openStatusLog();
  let agy;
  try {
    agy = await openAgy(log ? { ...options, logFile: log.file } : options);
  } catch (error) {
    if (!log || !error || error.code !== 'UNSAFE_PATH') {
      if (log) log.remove();
      throw error;
    }
    // The temporary folder cannot be passed to this agy (a cmd.exe shim): check without the identity.
    log.remove();
    log = null;
    agy = await openAgy(options);
  }
  if (!agy) {
    if (log) log.remove();
    return { supported: false, reason: 'not-installed' };
  }
  const { call, init } = agy;
  const base = { supported: true };
  const sessionCaps = (init.agentCapabilities && init.agentCapabilities.sessionCapabilities) || {};
  const sessionId = params && typeof params.sessionId === 'string' && params.sessionId ? params.sessionId : null;
  const accountDir = options && typeof options.accountDir === 'string' && options.accountDir ? options.accountDir : undefined;
  const signedIn = async (tier, models) => {
    if (accountDir && !hasVerifiedIsolatedSignIn(accountDir, options)) {
      try {
        process.stderr.write('[agy-acp] Ignoring signed-in status for an isolated account directory without a verified isolated sign-in.\n');
      } catch { /* ignore */ }
      return { ...base, signedIn: false };
    }
    const identity = log ? await readStatusIdentity(log) : undefined;
    return { ...base, signedIn: true, ...(tier ? { tier } : {}), ...(models && models.length ? { models } : {}), ...identity };
  };
  const isTransientOAuthNetworkError = () => Boolean(log && isOAuthValidationNetworkError(log.readText()));
  try {
    if (sessionId && sessionCaps.resume) {
      try {
        const result = await call('session/resume', { sessionId, cwd: probeFolder(), mcpServers: [] });
        const tier = tierFromMeta(result._meta);
        const answer = await signedIn(tier, accountModelIds(result.configOptions));
        if (sessionCaps.close) await call('session/close', { sessionId }).catch(() => {});
        return answer;
      } catch (error) {
        if (isSignInRequired(error)) {
          if (isTransientOAuthNetworkError()) throw error;
          return { ...base, signedIn: false };
        }
        // The session is gone from agy's history: check without it.
      }
    }
    try {
      await call('session/list', { cwd: probeFolder() });
      return await signedIn();
    } catch (error) {
      if (isSignInRequired(error)) {
        if (isTransientOAuthNetworkError()) throw error;
        return { ...base, signedIn: false };
      }
      throw error;
    }
  } finally {
    await agy.close();
    if (log) log.remove();
  }
}

/** Cindy's engine-account limit for `plan`. */
const MAX_PLAN = 64;

/**
 * The account status as Cindy's engine accounts read it (`accountStatus`): signed in or out, the
 * account's email as identity (from agy's log of this check, for the original login and for added
 * accounts alike), its digest as fingerprint for duplicate-login deduplication, the subscription
 * tier name as `plan`, and the model ids this account offers as `models` when its model-list session
 * could be resumed (Cindy then routes a model only to accounts that offer it). Null when agy is not
 * installed or an explicit `accountDir` is unusable.
 * @returns {Promise<{ state: 'signed-in', identity?: { email: string }, plan?: string, fingerprint?: string, models?: string[] } | { state: 'signed-out' } | null>}
 */
async function accountStatus(params, options) {
  const accountDir = options && typeof options.accountDir === 'string' && options.accountDir ? options.accountDir : undefined;
  if (accountDir && accountDirProblem(accountDir, options)) return null;
  // Its last sign-in check did not prove isolation: agy is not even asked, it could answer for another account.
  if (accountDir && isIsolationUnverified(accountDir, options)) return { state: 'signed-out' };
  const current = await status(params, options);
  if (!current.supported) return null;
  if (!current.signedIn) return { state: 'signed-out' };
  if (current.gateway) {
    const name = current.gateway === true ? GATEWAY_PLAN : ('Gateway · ' + current.gateway).slice(0, 80);
    return { state: 'signed-in', identity: { name }, plan: GATEWAY_PLAN };
  }
  const rawPlan = (current.tier && current.tier.name)
    || (params && typeof params.fallbackPlan === 'string' ? params.fallbackPlan : undefined);
  const plan = typeof rawPlan === 'string' && !/[\u0000-\u001f\u007f-\u009f]/.test(rawPlan)
    ? rawPlan.slice(0, MAX_PLAN).trim()
    : '';
  return {
    state: 'signed-in',
    ...(current.email ? { identity: { email: current.email } } : {}),
    ...(plan ? { plan } : {}),
    ...(current.email ? { fingerprint: fingerprintOf(current.email) } : {}),
    ...(current.models ? { models: current.models } : {}),
  };
}

/**
 * Verifies that agy honours isolated storage by checking that a fresh empty account directory
 * requires sign-in. If it appears signed in, agy is ignoring file-based isolation and falling back
 * to the OS keyring / default login.
 */
async function probeEmptyDirIsolation(options, state) {
  let tmpDir;
  let probeAgy = null;
  try {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-agy-iso-'));
    ensureAccountSubdirs(tmpDir);
    probeAgy = await openAgy({
      ...(options && typeof options === 'object' ? options : null),
      accountDir: tmpDir,
      logFile: undefined,
      onSpawn: (child) => {
        if (state) {
          state.child = child;
          if (isCancelled(state)) stopAgy(child);
        }
      },
    });
    if (!probeAgy) return { ok: false, error: 'not-installed' };
    if (isCancelled(state)) return { ok: false, error: 'cancelled' };
    try {
      await probeAgy.call('session/list', { cwd: probeFolder() });
      if (isCancelled(state)) return { ok: false, error: 'cancelled' };
      return { ok: true, isolated: false };
    } catch (error) {
      if (isCancelled(state)) return { ok: false, error: 'cancelled' };
      if (isSignInRequired(error)) return { ok: true, isolated: true };
      throw error;
    }
  } finally {
    if (probeAgy) await probeAgy.close();
    if (tmpDir) fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }, () => {});
  }
}

/**
 * The unverified-isolation mark of an added account during one sign-in (see agy-account-dir.js).
 * `begin` sets it before agy may touch the account's sign-in, `prove` clears it once the check after the
 * sign-in proved isolation, `disprove` sets it when a check showed agy ignores the account directory,
 * and `abandon` restores the earlier state when the sign-in ended before agy completed it and agy
 * changed nothing in the directory. Every other way out of the sign-in keeps the mark.
 */
function isolationGuard(accountDir, options) {
  const markedBefore = isIsolationUnverified(accountDir, options);
  let started = null;
  let agyFinished = false;
  const failed = (error) => ({ ok: false, error: 'failed', detail: `Could not record the account's sign-in check (${detailOf(error)}).` });
  return {
    begin(storeBefore) {
      try {
        markIsolationUnverified(accountDir, options);
      } catch (error) {
        return failed(error);
      }
      started = storeBefore;
      return { ok: true };
    },
    /** agy reported the sign-in done: from now on only `prove` clears the mark. */
    finished() {
      agyFinished = true;
    },
    prove() {
      try {
        clearIsolationUnverified(accountDir, options);
      } catch (error) {
        return failed(error);
      }
      started = null;
      return { ok: true };
    },
    disprove() {
      try {
        markIsolationUnverified(accountDir, options);
      } catch {
        // An unwritable directory is refused anyway (accountDirProblem).
      }
    },
    abandon() {
      if (!started || agyFinished || markedBefore) return;
      const now = snapshotIsolatedStoreFiles(accountDir, options);
      if (now.size !== started.size || hasUpdatedIsolatedStoreFile(started, now)) return;
      started = null;
      try {
        clearIsolationUnverified(accountDir, options);
      } catch {
        // Stays unusable until the next sign-in.
      }
    },
  };
}

// agy 1.6.0's ACP onboarding page answers the WebSocket upgrade with HTTP 200.
// The CLI login uses Google's browser flow directly and handles the callback itself.
// Never forward its output (including the authorization URL) to the worker.
async function browserLogin(agyPath, options, state, timeoutMs) {
  const cwd = createIsolatedCwd('cindy-agy-login-');
  if (!cwd) throw new Error('Could not prepare a sign-in directory');
  // The worker exits as soon as Cindy closes its input; stop the sign-in process and drop the directory then.
  let onExit = null;
  try {
    const child = spawnAgy(agyPath, ['login'], {
      ...options, accountHome: true, cwd: cwd.dir, stdio: 'ignore',
    });
    state.child = child;
    onExit = () => { killTree(child, 'SIGKILL'); cwd.dispose(); };
    process.once('exit', onExit);
    return await new Promise((resolve, reject) => {
      let expired = false;
      const timer = setTimeout(() => {
        expired = true;
        stopAgy(child);
      }, timeoutMs);
      child.once('error', () => {
        clearTimeout(timer);
        reject(new Error('Could not start Antigravity sign-in'));
      });
      child.once('close', (code) => {
        clearTimeout(timer);
        if (expired) reject(Object.assign(new Error('Sign-in timed out'), { code: 'TIMEOUT' }));
        else if (code !== 0) reject(new Error('Antigravity sign-in failed'));
        else resolve({});
      });
    });
  } finally {
    if (onExit) process.removeListener('exit', onExit);
    cwd.dispose();
  }
}

/**
 * agy's Google sign-in: agy opens the browser and this resolves when the user finished there,
 * cancelled (cancelLogin) or timed out. `onProgress` runs every 10 s while waiting.
 * When `options.accountDir` is set, agy keeps the sign-in in that isolated directory.
 * @returns {Promise<{ ok: true, tier?: { name: string } } | { ok: false, error: 'busy' | 'not-installed'
 *   | 'unsupported' | 'cancelled' | 'timeout' | 'failed', detail?: string }>}
 */
async function login(options, onProgress, onRecovery, onLegacyLoginIssue) {
  if (activeLogin) return { ok: false, error: 'busy' };
  const accountDir = options && typeof options.accountDir === 'string' && options.accountDir ? options.accountDir : undefined;
  if (accountDir) {
    const problem = accountDirProblem(accountDir, options);
    if (problem) return { ok: false, error: 'failed', detail: problem };
    try {
      ensureAccountSubdirs(accountDir);
    } catch (error) {
      return { ok: false, error: 'failed', detail: detailOf(error) };
    }
  }
  const timeoutMs = (options && typeof options.timeoutMs === 'number' && options.timeoutMs > 0)
    ? options.timeoutMs
    : LOGIN_TIMEOUT_MS;
  const state = { key: accountKeyOf(options), agy: null, child: null, cancelled: false };
  activeLogin = state;
  const ticker = setInterval(() => { if (onProgress) onProgress(); }, PROGRESS_INTERVAL_MS);
  const log = recovery.supported && onRecovery ? openStatusLog() : null;
  const isolation = accountDir ? isolationGuard(accountDir, options) : null;
  let legacyAuthVersion = null;
  let recoveryOffered = false;
  let legacyFailureError = null;
  const notifyRecovery = onRecovery
    ? (id) => {
        recoveryOffered = true;
        onRecovery(id);
      }
    : undefined;
  try {
    let existingStore = null;
    if (accountDir) {
      existingStore = snapshotIsolatedStoreFiles(accountDir, options);
      if (existingStore.size > 0) {
        // Re-login into an existing isolated directory: check with a fresh empty directory first so
        // an agy build that ignores file-based isolation cannot overwrite the default keyring login.
        const preProbe = await probeEmptyDirIsolation(options, state);
        if (isCancelled(state)) return { ok: false, error: 'cancelled' };
        if (!preProbe.ok) return preProbe;
        if (!preProbe.isolated) {
          // The account's existing sign-in cannot be told apart from the original login any more either.
          isolation.disprove();
          return {
            ok: false,
            error: 'failed',
            detail: 'Antigravity ignored isolated account storage; aborted sign-in to protect the default login.',
          };
        }
      }
    }
    state.agy = await openAgy({
      ...(options && typeof options === 'object' ? options : null),
      ...(log ? { logFile: log.file } : null),
      onSpawn: (child) => {
        state.child = child;
        if (isCancelled(state)) stopAgy(child);
      },
    });
    if (isCancelled(state)) return { ok: false, error: 'cancelled' };
    if (!state.agy) return { ok: false, error: 'not-installed' };
    if (!canSignIn(state.agy.init)) return { ok: false, error: 'unsupported' };
    let beforeAuthStore = existingStore;
    if (accountDir) {
      if (existingStore.size === 0) {
        // Fresh isolated directory: verify agy sees it as signed out before calling authenticate,
        // protecting the user's default keyring login if a future agy ignores file token storage.
        try {
          await state.agy.call('session/list', { cwd: probeFolder() });
          if (isCancelled(state)) return { ok: false, error: 'cancelled' };
          isolation.disprove();
          return {
            ok: false,
            error: 'failed',
            detail: 'Antigravity ignored isolated account storage; aborted sign-in to protect the default login.',
          };
        } catch (error) {
          if (isCancelled(state)) return { ok: false, error: 'cancelled' };
          if (!isSignInRequired(error)) throw error;
        }
      }
      beforeAuthStore = snapshotIsolatedStoreFiles(accountDir, options);
      // From here agy may change the account's sign-in: unusable until the check below proves isolation.
      const marked = isolation.begin(beforeAuthStore);
      if (!marked.ok) return marked;
    }
    let result;
    if (versionAtLeast(state.agy.init.agentInfo?.version, [1, 6, 0])) {
      const { agyPath } = state.agy;
      await state.agy.close();
      state.agy = null;
      if (isCancelled(state)) return { ok: false, error: 'cancelled' };
      result = await browserLogin(agyPath, options, state, timeoutMs);
    } else {
      const detectedVersion = state.agy.init.agentInfo?.version;
      const legacyVersion = typeof detectedVersion === 'string' && detectedVersion.trim() ? detectedVersion.trim() : null;
      state.recovery = recovery.watchLogin(state.agy, log, notifyRecovery);
      try {
        result = await state.agy.call('authenticate', { methodId: GOOGLE_METHOD }, timeoutMs);
      } catch (error) {
        if (legacyVersion) {
          legacyAuthVersion = legacyVersion;
          legacyFailureError = isCancelled(state) ? 'cancelled' : (error && error.code === 'TIMEOUT' ? 'timeout' : 'failed');
        }
        throw error;
      } finally {
        state.recovery?.stop();
      }
      if (legacyVersion && isCancelled(state)) {
        legacyAuthVersion = legacyVersion;
        legacyFailureError = 'cancelled';
      }
    }
    if (isCancelled(state)) return { ok: false, error: 'cancelled' };
    if (isolation) isolation.finished();
    if (accountDir) {
      const afterAuthStore = snapshotIsolatedStoreFiles(accountDir, options);
      if (afterAuthStore.size === 0 || (beforeAuthStore.size === 0 && !hasUpdatedIsolatedStoreFile(beforeAuthStore, afterAuthStore))) {
        return {
          ok: false,
          error: 'failed',
          detail: 'Antigravity did not store the sign-in inside the isolated account directory.',
        };
      }
      if (state.agy) await state.agy.close();
      state.agy = null;
      if (isCancelled(state)) return { ok: false, error: 'cancelled' };
      const postProbe = await probeEmptyDirIsolation(options, state);
      if (isCancelled(state)) return { ok: false, error: 'cancelled' };
      if (!postProbe.ok) return postProbe;
      if (!postProbe.isolated) {
        return {
          ok: false,
          error: 'failed',
          detail: 'Antigravity leaked the sign-in outside the isolated account directory.',
        };
      }
      const proven = isolation.prove();
      if (!proven.ok) return proven;
    }
    const tier = tierFromMeta(result._meta);
    return { ok: true, ...(tier ? { tier } : {}) };
  } catch (error) {
    if (isolation) isolation.abandon();
    if (isCancelled(state)) return { ok: false, error: 'cancelled' };
    if (error && error.code === 'TIMEOUT') return { ok: false, error: 'timeout' };
    return { ok: false, error: 'failed', detail: detailOf(error) };
  } finally {
    clearInterval(ticker);
    let closeError;
    try {
      if (state.agy) await state.agy.close();
    } catch (error) {
      closeError = error;
    }
    if (activeLogin === state) activeLogin = null;
    log?.remove();
    const cancelled = isCancelled(state);
    if (legacyAuthVersion && !recoveryOffered && legacyFailureError && typeof onLegacyLoginIssue === 'function') {
      try {
        onLegacyLoginIssue({ version: legacyAuthVersion, error: legacyFailureError });
      } catch {
        // Optional hint callback must never mask the login result.
      }
    }
    if (cancelled) return { ok: false, error: 'cancelled' };
    if (closeError) throw closeError;
  }
}

/**
 * Stops the sign-in in progress (its agy process ends; the browser page can just be closed).
 * When `options.accountDir` is specified (including `null` for the original login), only cancels a
 * matching login; omitting `options` cancels whichever login is running.
 */
function cancelLogin(options) {
  const state = activeLogin;
  if (!state) return { ok: true, cancelled: false };
  if (options && Object.prototype.hasOwnProperty.call(options, 'accountDir')) {
    const key = options.accountDir ? options.accountDir : 'default';
    if (state.key !== key) return { ok: true, cancelled: false };
  }
  state.cancelled = true;
  state.recovery?.stop();
  const child = (state.agy && state.agy.child) || state.child;
  if (child) stopAgy(child);
  return { ok: true, cancelled: true };
}

async function recoverLogin(id) {
  return { ok: await activeLogin?.recovery?.reopen(id) === true };
}

module.exports = { GATEWAY_PLAN, statusIdentityFromLog, recoverLogin, GOOGLE_METHOD, accountStatus, cancelLogin, emailFromAgyLog, login, status };

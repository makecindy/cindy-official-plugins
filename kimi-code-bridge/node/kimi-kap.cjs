'use strict';

/**
 * Local Kimi Agent Protocol (KAP 1.0.0) loopback client (v0.2.3).
 *
 * Security invariants:
 *  - `~/.kimi-code/server.token` is read strictly inside this Node worker and
 *    is NEVER returned, serialized, passed to main.js/browser, or logged.
 *  - Only numeric loopback origins (`127.0.0.1` / `[::1]`) are contacted,
 *    and only for allowlisted Kimi products whose PID is alive and passes
 *    unauthenticated `/api/v1/healthz` before any Bearer token is sent.
 *  - Remote error messages are never passed through verbatim; only controlled
 *    local error codes and static/sanitized messages leave this module.
 *  - Non-idempotent POST requests are NEVER automatically retried on network
 *    or auth failures; ambiguous outcomes raise `KAP_UNKNOWN_OUTCOME` with IDs.
 *  - `kapHandoff` enforces the user's configured `defaultPermissionMode` as a
 *    hard ceiling and verifies the created session's working directory.
 *  - `kapApprove` requires explicit `sessionId` + `interactionId`, verifies
 *    the interaction is still pending and `kind === "approval"`, and uses the
 *    exact KAP 1.0.0 enum (`approved` | `rejected` | `cancelled`, optional
 *    `scope: "session"`).
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  PERMISSION_RANK,
  VALID_PERMISSION_MODES,
  kimiHomeDir,
  credentialFileExists,
  isAbsoluteLocalPath,
  targetAccountLabel,
  readConfig,
  resolveKimi,
  spawnKimi,
  killTree,
  isPidAlive,
  redactText,
} = require('./resolve-kimi.cjs');
const { applyConfiguredEnv } = require('./env-store.cjs');
const os = require('node:os');

const ALLOWED_PRODUCTS = new Set(['kimi-code-desktop', 'kimi-code-cli', 'kimi-code', 'kimi-web']);
const ACTIVE_USAGE_TTL_MS = 60_000;
const PASSIVE_USAGE_TTL_MS = 5 * 60_000;
const FORCE_USAGE_FLOOR_MS = 5_000;
const SPAWN_COOLDOWN_MS = 30_000;
const VALID_DECISIONS = new Set(['approved', 'rejected', 'cancelled']);
const VALID_SCOPES = new Set(['single', 'session']);
const VALID_PROMPT_STATUSES = new Set(['running', 'queued']);
const EXPIRED_CODES = new Set([40902, 41001, 41002, 40404]);
const DISCOVER_TOTAL_BUDGET_MS = 4000;
const MAX_IDLE_SLOTS = 32;
const MAX_SESSION_TARGETS = 256;
const MAX_CONCURRENT_TEMP_PROBES = 2;
const TEMP_PROBE_TIMEOUT_MS = 15_000;
const TEMP_READY_MAX_BYTES = 16 * 1024;
const TEMP_SHUTDOWN_TIMEOUT_MS = 1500;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const enc = encodeURIComponent;

class KapError extends Error {
  constructor(errorCode, message, { kapCode = 0, status = 0, expired = false, unknownOutcome = false, meta = undefined } = {}) {
    super(message);
    this.name = 'KapError';
    this.errorCode = errorCode;
    this.kapCode = kapCode;
    this.status = status;
    this.expired = expired;
    this.unknownOutcome = unknownOutcome;
    if (meta && typeof meta === 'object') this.meta = meta;
  }
}

function mapKapCodeError(code, status, pathLabel) {
  if (status === 401 || status === 403) {
    return new KapError('KAP_AUTH_FAILED', `KAP authentication rejected (${status}). Check local Kimi login or restart kimi web.`, { kapCode: code, status });
  }
  if (status === 429) {
    return new KapError('KAP_RATE_LIMITED', 'KAP rate limit reached. Wait a moment before retrying.', { kapCode: code, status });
  }
  if (EXPIRED_CODES.has(code)) {
    return new KapError('KAP_INTERACTION_EXPIRED', 'Approval interaction is no longer pending (already answered, ended, or expired).', { kapCode: code, status, expired: true });
  }
  if (code === 40001) {
    return new KapError('KAP_INVALID_PARAMS', `KAP rejected invalid request parameters (${pathLabel}).`, { kapCode: code, status });
  }
  if (code === 40401) {
    return new KapError('KAP_NOT_FOUND', 'Requested Kimi session or resource was not found.', { kapCode: code, status });
  }
  if (code === 40901) {
    return new KapError('KAP_BUSY', 'Target Kimi session is currently busy.', { kapCode: code, status });
  }
  if (code === 40927) {
    return new KapError('KAP_CONFLICT', 'Prompt ID conflict in target Kimi session.', { kapCode: code, status });
  }
  if (code === 40931) {
    return new KapError('KAP_SESSION_LOCKED', 'Target Kimi session is locked by another process.', { kapCode: code, status });
  }
  return new KapError('KAP_ERROR', `KAP request failed (status=${status}, code=${code}).`, { kapCode: code, status });
}

function tokenPath(env) {
  return path.join(kimiHomeDir(env), 'server.token');
}

function instancesDir(env) {
  return path.join(kimiHomeDir(env), 'server', 'instances');
}

function readToken(env) {
  try {
    const token = fs.readFileSync(tokenPath(env), 'utf8').trim();
    return token || null;
  } catch {
    return null;
  }
}

/** Accept strictly numeric loopback addresses only (no hostname/wildcard). */
function normalizeNumericLoopback(rawHost) {
  const host = String(rawHost || '').trim().toLowerCase();
  if (host === '127.0.0.1') return '127.0.0.1';
  if (host === '::1' || host === '[::1]') return '[::1]';
  return null;
}

function readInstances(env) {
  const token = readToken(env);
  if (!token) return [];
  let files;
  try {
    files = fs.readdirSync(instancesDir(env)).filter((name) => name.endsWith('.json'));
  } catch {
    return [];
  }
  const out = [];
  for (const name of files) {
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(path.join(instancesDir(env), name), 'utf8'));
    } catch {
      continue;
    }
    const port = Number(raw && raw.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    const host = normalizeNumericLoopback(raw && raw.host);
    if (!host) continue;
    const product = String((raw && raw.product) || '').trim();
    if (!ALLOWED_PRODUCTS.has(product)) continue;
    const pid = Number(raw && raw.pid);
    if (!Number.isInteger(pid) || pid <= 0 || !isPidAlive(pid)) continue;
    out.push({
      serverId: String((raw && raw.server_id) || name.replace(/\.json$/, '')),
      origin: `http://${host}:${port}`,
      host,
      port,
      product,
      version: String((raw && raw.host_version) || ''),
      startedAt: Number(raw && raw.started_at) || 0,
      pid,
      token,
    });
  }
  out.sort((a, b) => {
    const da = a.product === 'kimi-code-desktop' ? 1 : 0;
    const db = b.product === 'kimi-code-desktop' ? 1 : 0;
    if (da !== db) return db - da;
    return b.startedAt - a.startedAt;
  });
  return out;
}

function publicConn(inst) {
  if (!inst) return null;
  return {
    origin: inst.origin,
    product: inst.product,
    version: inst.version,
    serverId: inst.serverId,
    pid: inst.pid,
  };
}

function instanceKey(inst) {
  return inst ? `${inst.serverId}:${inst.pid}:${inst.origin}` : '';
}

async function probeHealth(origin, pid, timeoutMs = 1500, signal = undefined) {
  if (!isPidAlive(pid)) return false;
  if (signal && signal.aborted) return false;
  const timeoutSig = AbortSignal.timeout(timeoutMs);
  const combinedSig = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
  try {
    const res = await fetch(`${origin}/api/v1/healthz`, {
      redirect: 'error',
      signal: combinedSig,
    });
    if (res.status !== 200) return false;
    const json = await res.json().catch(() => null);
    return Boolean(json && json.code === 0 && json.data && json.data.ok === true);
  } catch {
    return false;
  }
}

async function probeKapAuthenticated(inst, timeoutMs = 2500) {
  const deadline = Date.now() + Math.max(200, timeoutMs);
  const healthy = await probeHealth(inst.origin, inst.pid, Math.min(1500, Math.max(200, deadline - Date.now())));
  if (!healthy) return false;
  const remain = deadline - Date.now();
  if (remain <= 100) return false;
  try {
    const res = await fetch(`${inst.origin}/api/v1/kap.md`, {
      headers: { authorization: `Bearer ${inst.token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(remain),
    });
    return res.status === 200;
  } catch {
    return false;
  }
}

async function discover(options) {
  const opts = options || {};
  const timeoutMs = opts.timeoutMs || 2500;
  const totalBudgetMs = opts.totalBudgetMs || DISCOVER_TOTAL_BUDGET_MS;
  const deadline = Date.now() + totalBudgetMs;
  for (const inst of readInstances(opts.env)) {
    const remain = deadline - Date.now();
    if (remain <= 100) break;
    // eslint-disable-next-line no-await-in-loop
    if (await probeKapAuthenticated(inst, Math.min(timeoutMs, remain))) return inst;
  }
  return null;
}

function spawnKapServer(cliPath, scopedEnv) {
  const bin = cliPath || resolveKimi();
  if (!bin) throw new KapError('NOT_INSTALLED', 'Kimi Code CLI was not found; cannot start KAP server.');
  return new Promise((resolve, reject) => {
    let settled = false;
    let child;
    try {
      child = spawnKimi(
        bin,
        ['web', '--host', '127.0.0.1', '--port', '0', '--no-open', '--log-level', 'error'],
        { detached: true, stdio: 'ignore', env: scopedEnv || process.env },
      );
    } catch (err) {
      return reject(new KapError('KAP_SPAWN_FAILED', `Failed to start kimi web (${redactText(err && err.code, 40) || 'error'}).`));
    }
    child.once('error', (err) => {
      if (!settled) {
        settled = true;
        reject(new KapError('KAP_SPAWN_FAILED', `Failed to start kimi web (${redactText(err && err.code, 40) || 'error'}).`));
      }
    });
    child.once('exit', (code) => {
      if (!settled) {
        settled = true;
        reject(new KapError('KAP_SPAWN_FAILED', `kimi web exited immediately (code=${code}).`));
      }
    });
    setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.unref(); } catch { /* ignore */ }
      resolve(child.pid || 0);
    }, 250).unref?.();
  });
}

class KapApi {
  constructor(inst) {
    this.inst = inst;
    this.origin = inst.origin;
    this.token = inst.token;
    this.pid = inst.pid;
  }

  async request(reqPath, opts) {
    const { method = 'GET', body, timeoutMs = 20000, signal, meta } = opts || {};
    const upperMethod = method.toUpperCase();
    const isPost = upperMethod !== 'GET' && upperMethod !== 'HEAD';
    const pathLabel = reqPath.split('?')[0].replace(/session_[^/:]+/g, 'session_*');
    if (signal && signal.aborted) {
      throw new KapError('KAP_CANCELLED', `KAP ${upperMethod} ${pathLabel} was cancelled before dispatch.`, { meta });
    }
    const headers = { authorization: `Bearer ${this.token}`, accept: 'application/json' };
    let payload;
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const timeoutSig = AbortSignal.timeout(Math.max(1000, timeoutMs));
    const combinedSig = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
    let res;
    try {
      res = await fetch(`${this.origin}${reqPath}`, {
        method: upperMethod,
        headers,
        body: payload,
        redirect: 'error',
        signal: combinedSig,
      });
    } catch (err) {
      if (isPost) {
        throw new KapError(
          'KAP_UNKNOWN_OUTCOME',
          `KAP ${upperMethod} ${pathLabel} ended without a confirmed response. Check session or interaction status before retrying.`,
          { unknownOutcome: true, meta },
        );
      }
      if (signal && signal.aborted) {
        throw new KapError('KAP_CANCELLED', `KAP ${upperMethod} ${pathLabel} was cancelled.`, { meta });
      }
      throw new KapError('KAP_NETWORK_ERROR', `KAP ${upperMethod} ${pathLabel} failed (${redactText(err && err.name, 40) || 'network error'}).`);
    }

    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    if (!json || typeof json !== 'object') {
      if (res.status === 401 || res.status === 403) {
        throw mapKapCodeError(0, res.status, pathLabel);
      }
      if (isPost && (res.status >= 500 || (res.status >= 200 && res.status < 300))) {
        throw new KapError(
          'KAP_UNKNOWN_OUTCOME',
          `KAP ${upperMethod} ${pathLabel} returned HTTP ${res.status} without a valid JSON receipt. Check status before retrying.`,
          { status: res.status, unknownOutcome: true, meta },
        );
      }
      throw new KapError('KAP_ERROR', `KAP ${upperMethod} ${pathLabel} returned HTTP ${res.status} (invalid body).`, { status: res.status });
    }
    if (res.status >= 400 || json.code !== 0) {
      throw mapKapCodeError(Number(json.code) || 0, res.status, pathLabel);
    }
    // Live kimi web 2.11.1 returns HTTP 200 / code 0 with nested { kind: "error", status: 401 } on OAuth routes.
    if (pathLabel.startsWith('/api/v1/oauth/') && json.data && typeof json.data === 'object' && json.data.kind === 'error') {
      const nestedStatus = Number.isInteger(json.data.status) && json.data.status >= 400 ? json.data.status : 0;
      throw mapKapCodeError(0, nestedStatus, pathLabel);
    }
    return json.data;
  }

  get(reqPath, opts) {
    return this.request(reqPath, { ...(opts || {}), method: 'GET' });
  }

  post(reqPath, body, opts) {
    return this.request(reqPath, { ...(opts || {}), method: 'POST', body });
  }
}

function canonicalizeAccountDir(rawDir) {
  if (typeof rawDir !== 'string') {
    throw new KapError('KAP_INVALID_PARAMS', 'Account directory must be an absolute local path string.');
  }
  const trimmed = rawDir.trim();
  if (!trimmed || !isAbsoluteLocalPath(trimmed)) {
    throw new KapError('KAP_INVALID_PARAMS', 'Account directory must be a non-empty local absolute path.');
  }
  let resolved = path.resolve(trimmed);
  try {
    const real = fs.realpathSync(resolved);
    if (!isAbsoluteLocalPath(real)) {
      throw new KapError('KAP_INVALID_PARAMS', 'Account directory symlink target is not a valid local absolute path.');
    }
    resolved = real;
  } catch (err) {
    if (err instanceof KapError) throw err;
  }
  return {
    resolved,
    key: process.platform === 'win32' ? resolved.toLowerCase() : resolved,
  };
}

function resolveCanonicalAccountDir(rawDir) {
  try {
    return canonicalizeAccountDir(rawDir);
  } catch {
    return null;
  }
}

function canonicalDefaultKey() {
  try {
    return canonicalizeAccountDir(kimiHomeDir(process.env)).key;
  } catch {
    return '';
  }
}

function buildScopedEnv(absDir) {
  const base = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^cindy_host_model_/i.test(k)) continue;
    base[k] = v;
  }
  base.KIMI_CODE_HOME = absDir;
  return applyConfiguredEnv(base);
}

function getSlotEnv(slot) {
  return slot && slot.dir ? buildScopedEnv(slot.dir) : undefined;
}

function readCredentialStamp(env) {
  try {
    const file = path.join(kimiHomeDir(env), 'credentials', 'kimi-code.json');
    const st = fs.statSync(file);
    return st.isFile() ? `${st.size}:${st.mtimeMs}` : '';
  } catch {
    return '';
  }
}

function createSlot(key, absDir) {
  const isDefault = key === '';
  const initialEnv = isDefault ? undefined : buildScopedEnv(absDir);
  return {
    key,
    dir: isDefault ? '' : absDir,
    env: initialEnv,
    targetLabel: isDefault ? 'default' : targetAccountLabel(absDir),
    lastUsedAt: Date.now(),
    cachedInst: null,
    cachedApi: null,
    activeInstanceKey: '',
    stateGeneration: 0,
    accountEpoch: 0,
    activeOps: 0,
    discoverInflight: null,
    spawnInflight: null,
    lastSpawnAttemptAt: 0,
    usageCache: null,
    usageCacheAt: 0,
    usageCacheOwnerFp: '',
    usageInflight: null,
    usageInflightOwnerFp: '',
    lastRawUsage: null,
    lastRawUsageAt: 0,
    lastRawUsageOwnerFp: '',
    lastAccount: null,
    authRejected: false,
    lastCredStamp: readCredentialStamp(initialEnv),
    tempProbeEntry: null,
    drainingTempProbe: null,
    ownership: 'none',
  };
}

const slots = new Map();
const sessionTargets = new Map();
const activeTempProbes = new Set();
const tempProbeQueue = [];
let runningTempProbeCount = 0;
let tempProbeShutdownActive = false;

function evictIdleSlots(protectedKey) {
  if (slots.size <= MAX_IDLE_SLOTS) return;
  const idle = [...slots.values()]
    .filter((s) => (
      s.key !== ''
      && s.key !== protectedKey
      && !(s.activeOps > 0)
      && !s.discoverInflight
      && !s.spawnInflight
      && !s.usageInflight
      && !s.tempProbeEntry
      && !s.drainingTempProbe
    ))
    .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
  let excess = idle.length - MAX_IDLE_SLOTS;
  while (excess > 0 && idle.length) {
    slots.delete(idle.shift().key);
    excess -= 1;
  }
}

function getSlot(rawAccountDir) {
  let key = '';
  let absDir = '';
  if (rawAccountDir !== undefined && rawAccountDir !== '') {
    const canon = canonicalizeAccountDir(rawAccountDir);
    if (canon.key !== canonicalDefaultKey()) {
      key = canon.key;
      absDir = canon.resolved;
    }
  }
  let slot = slots.get(key);
  if (!slot) {
    slot = createSlot(key, absDir);
    slots.set(key, slot);
    evictIdleSlots(key);
  } else {
    slot.lastUsedAt = Date.now();
  }
  return slot;
}

function withSlotOp(slot, fn) {
  slot.activeOps = (slot.activeOps || 0) + 1;
  return Promise.resolve().then(fn).finally(() => {
    slot.activeOps = Math.max(0, (slot.activeOps || 0) - 1);
    if (slot.activeOps === 0) evictIdleSlots();
  });
}

function defaultSlot() {
  return getSlot('');
}

function resolveConfiguredTarget() {
  const cfg = readConfig();
  if (cfg.kapAccountDirInvalid) {
    throw new KapError('KAP_INVALID_PARAMS', 'Configured kapAccountDir is invalid; refusing to fall back to default CLI home.');
  }
  return cfg.kapAccountDir || '';
}

function recordSessionTarget(sid, slot) {
  if (!sid || !slot) return;
  if (sessionTargets.has(sid)) sessionTargets.delete(sid);
  sessionTargets.set(sid, { slotKey: slot.key, targetLabel: slot.targetLabel });
  while (sessionTargets.size > MAX_SESSION_TARGETS) {
    const oldest = sessionTargets.keys().next().value;
    sessionTargets.delete(oldest);
  }
}

function assertSessionTarget(sid, slot) {
  const bound = sessionTargets.get(sid);
  if (bound && bound.slotKey !== slot.key) {
    throw new KapError(
      'KAP_INVALID_PARAMS',
      `Session ${sid} is bound to KAP target "${bound.targetLabel}", not "${slot.targetLabel}".`,
    );
  }
}

function assertSessionTargetBoundForMutation(sid, slot) {
  const bound = sessionTargets.get(sid);
  if (!bound) {
    throw new KapError(
      'KAP_SESSION_UNBOUND',
      `Session ${sid} is not bound to the current KAP target "${slot.targetLabel}" in this worker session. Call kimi_list or kimi_status on the intended target first to confirm ownership.`,
    );
  }
  if (bound.slotKey !== slot.key) {
    throw new KapError(
      'KAP_INVALID_PARAMS',
      `Session ${sid} is bound to KAP target "${bound.targetLabel}", not "${slot.targetLabel}".`,
    );
  }
}

function detachAndInvalidateTempProbe(slot, errorKind = 'cancelled') {
  const entry = slot.tempProbeEntry;
  if (!entry) return;
  entry.invalidated = true;
  if (slot.tempProbeEntry === entry) slot.tempProbeEntry = null;
  if (entry.started) {
    entry.internalCtrl.abort();
  } else {
    entry.forceCancel(errorKind);
  }
}

function clearCachesAndBumpGeneration(slot = defaultSlot()) {
  slot.stateGeneration += 1;
  slot.usageCache = null;
  slot.usageCacheAt = 0;
  slot.usageCacheOwnerFp = '';
  slot.usageInflight = null;
  slot.usageInflightOwnerFp = '';
  slot.lastRawUsage = null;
  slot.lastRawUsageAt = 0;
  slot.lastRawUsageOwnerFp = '';
  slot.lastAccount = null;
}

function bumpAccountEpoch(slot) {
  slot.accountEpoch += 1;
  clearCachesAndBumpGeneration(slot);
  detachAndInvalidateTempProbe(slot, 'cancelled');
}

function syncCredentialStamp(slot) {
  const env = getSlotEnv(slot);
  const next = readCredentialStamp(env);
  if (next !== slot.lastCredStamp) {
    // If an active ephemeral probe is already verifying pre/post userinfo fingerprint and the
    // credentials file still exists (e.g. in-place OAuth token refresh), clear old cached quota
    // without aborting the active probe so concurrent callers can share its verified result.
    const activeProbe = slot.tempProbeEntry && !slot.tempProbeEntry.invalidated && !slot.tempProbeEntry.finished;
    if (next && activeProbe) {
      slot.lastCredStamp = next;
      slot.usageCache = null;
      slot.usageCacheAt = 0;
      slot.usageCacheOwnerFp = '';
      slot.lastRawUsage = null;
      slot.lastRawUsageAt = 0;
      slot.lastRawUsageOwnerFp = '';
      return;
    }
    slot.lastCredStamp = next;
    bumpAccountEpoch(slot);
    if (!next) slot.authRejected = false;
  }
}

function getAccountEpoch(rawAccountDir) {
  try {
    return getSlot(rawAccountDir).accountEpoch;
  } catch {
    return 0;
  }
}

function captureGuardForSlot(slot, expectedFp = '', expectedStamp = undefined) {
  if (!slot || slots.get(slot.key) !== slot) return null;
  const currentFp = slot.lastAccount && slot.lastAccount.fingerprint ? slot.lastAccount.fingerprint : '';
  if (expectedFp && currentFp !== expectedFp) return null;
  const stamp = readCredentialStamp(getSlotEnv(slot));
  if (expectedStamp !== undefined && stamp !== expectedStamp) return null;
  const epoch = slot.accountEpoch;
  const gen = slot.stateGeneration;
  const instKey = slot.activeInstanceKey;
  slot.activeOps = (slot.activeOps || 0) + 1;
  let released = false;
  return {
    verify() {
      if (slots.get(slot.key) !== slot) return false;
      if (slot.accountEpoch !== epoch) return false;
      if (slot.stateGeneration !== gen) return false;
      if (slot.activeInstanceKey !== instKey) return false;
      const liveFp = slot.lastAccount && slot.lastAccount.fingerprint ? slot.lastAccount.fingerprint : '';
      if (expectedFp && liveFp !== expectedFp) return false;
      if (liveFp !== currentFp) return false;
      if (readCredentialStamp(getSlotEnv(slot)) !== stamp) return false;
      return true;
    },
    release() {
      if (released) return;
      released = true;
      slot.activeOps = Math.max(0, (slot.activeOps || 0) - 1);
      if (slot.activeOps === 0) evictIdleSlots();
    },
  };
}

function captureAccountGuard(rawAccountDir, expectedFp = '') {
  let key;
  try {
    const canon = canonicalizeAccountDir(rawAccountDir);
    key = canon.key === canonicalDefaultKey() ? '' : canon.key;
  } catch {
    return null;
  }
  const slot = slots.get(key);
  if (!slot) return null;
  return captureGuardForSlot(slot, expectedFp);
}

function invalidateAccountEpoch(rawAccountDir) {
  let slot;
  try {
    slot = getSlot(rawAccountDir);
  } catch {
    return;
  }
  slot.lastCredStamp = readCredentialStamp(getSlotEnv(slot));
  slot.authRejected = false;
  bumpAccountEpoch(slot);
}

function commitAccount(nextAcct, slot = defaultSlot()) {
  const prevFp = slot.lastAccount && slot.lastAccount.fingerprint ? slot.lastAccount.fingerprint : '';
  const nextFp = nextAcct && nextAcct.fingerprint ? nextAcct.fingerprint : '';
  if (!nextAcct) {
    if (slot.lastAccount || slot.lastRawUsage || slot.usageCache) clearCachesAndBumpGeneration(slot);
    return null;
  }
  if ((!slot.lastAccount && (slot.lastRawUsage || slot.usageCache)) ||
      (prevFp && nextFp && prevFp !== nextFp) ||
      (slot.lastAccount && (!prevFp || !nextFp) && JSON.stringify(slot.lastAccount) !== JSON.stringify(nextAcct))) {
    clearCachesAndBumpGeneration(slot);
  }
  slot.lastAccount = nextAcct;
  slot.authRejected = false;
  return nextAcct;
}

function setActiveInstance(inst, slot = defaultSlot(), ownership = 'borrowed-persistent') {
  const nextKey = instanceKey(inst);
  if (nextKey !== slot.activeInstanceKey) {
    clearCachesAndBumpGeneration(slot);
    slot.activeInstanceKey = nextKey;
    if (inst) slot.authRejected = false;
  }
  slot.cachedInst = inst;
  slot.cachedApi = inst ? new KapApi(inst) : null;
  slot.ownership = inst ? ownership : 'none';
}

function invalidateConnection(opts, slot = defaultSlot()) {
  if (opts && opts.authRejected) slot.authRejected = true;
  setActiveInstance(null, slot, 'none');
}

async function discoverOnly(slot = defaultSlot()) {
  syncCredentialStamp(slot);
  if (slot.cachedApi && slot.cachedInst) {
    const alive = await probeHealth(slot.cachedInst.origin, slot.cachedInst.pid, 1500);
    if (alive) return { api: slot.cachedApi, inst: slot.cachedInst, spawned: false, ownership: slot.ownership };
    invalidateConnection(undefined, slot);
  }
  if (!slot.discoverInflight) {
    slot.discoverInflight = discover({ env: getSlotEnv(slot), timeoutMs: 2000 })
      .then((live) => {
        if (live) {
          setActiveInstance(live, slot, 'borrowed-persistent');
          return { api: slot.cachedApi, inst: slot.cachedInst, spawned: false, ownership: slot.ownership };
        }
        return { api: null, inst: null, spawned: false, ownership: 'none' };
      })
      .finally(() => {
        slot.discoverInflight = null;
      });
  }
  return slot.discoverInflight;
}

async function ensureApi({ autoStart = false, forceStart = false, deadlineMs = 25000, slot = defaultSlot() } = {}) {
  const found = await discoverOnly(slot);
  if (found.api) return found;

  const cfg = readConfig();
  const shouldStart = forceStart || Boolean(autoStart && cfg.kapAutoStart);
  if (!shouldStart) return { api: null, inst: null, spawned: false, ownership: 'none' };

  if (slot.spawnInflight) return slot.spawnInflight;

  if (!forceStart && Date.now() - slot.lastSpawnAttemptAt < SPAWN_COOLDOWN_MS) {
    return { api: null, inst: null, spawned: false, ownership: 'none', error: 'cooldown' };
  }

  if (!slot.spawnInflight) {
    slot.spawnInflight = (async () => {
      if (slot.tempProbeEntry || slot.drainingTempProbe) {
        const waitTargets = [slot.tempProbeEntry && slot.tempProbeEntry.donePromise, slot.drainingTempProbe].filter(Boolean);
        let timer = null;
        await Promise.race([
          Promise.allSettled(waitTargets).finally(() => { if (timer) clearTimeout(timer); }),
          new Promise((resolve) => { timer = setTimeout(resolve, Math.min(2000, deadlineMs)); }),
        ]);
        if (slot.drainingTempProbe) {
          return { api: null, inst: null, spawned: false, ownership: 'none', error: 'draining' };
        }
      }
      const again = await discoverOnly(slot);
      if (again.api) return again;

      const cliPath = resolveKimi();
      if (!cliPath) return { api: null, inst: null, spawned: false, ownership: 'none', error: 'not-installed' };

      slot.lastSpawnAttemptAt = Date.now();
      const spawnEnv = getSlotEnv(slot);
      try {
        await spawnKapServer(cliPath, spawnEnv);
      } catch (err) {
        return { api: null, inst: null, spawned: false, ownership: 'none', error: err.errorCode || 'spawn-failed' };
      }

      const start = Date.now();
      while (Date.now() - start < deadlineMs) {
        await sleep(500);
        // eslint-disable-next-line no-await-in-loop
        const live = await discover({ env: spawnEnv, timeoutMs: 1500 });
        if (live) {
          setActiveInstance(live, slot, 'owned-persistent');
          return { api: slot.cachedApi, inst: slot.cachedInst, spawned: true, ownership: 'owned-persistent' };
        }
      }
      return { api: null, inst: null, spawned: true, ownership: 'none', error: 'start-timeout' };
    })().finally(() => {
      slot.spawnInflight = null;
    });
  }
  return slot.spawnInflight;
}

async function callKap(reqPath, opts, connectOpts) {
  const reqOpts = opts || {};
  const connOpts = connectOpts || { autoStart: true };
  const slot = connOpts.slot || defaultSlot();
  const method = (reqOpts.method || 'GET').toUpperCase();
  const isRead = method === 'GET' || method === 'HEAD';
  const conn = await ensureApi({ ...connOpts, slot });
  if (!conn.api) {
    throw new KapError(
      conn.error === 'not-installed' ? 'NOT_INSTALLED' : 'KAP_OFFLINE',
      conn.error === 'not-installed'
        ? 'Kimi Code CLI was not found; cannot start KAP.'
        : conn.error === 'start-timeout'
          ? 'Started kimi web, but KAP did not become ready within 25 seconds.'
          : `No running Kimi KAP service found for target "${slot.targetLabel}". Enable auto-start in plugin settings or start \`kimi web\`.`,
    );
  }
  try {
    return await conn.api.request(reqPath, reqOpts);
  } catch (error) {
    if (error instanceof KapError && error.errorCode === 'KAP_AUTH_FAILED') {
      invalidateConnection({ authRejected: true }, slot);
      if (isRead) {
        const fresh = await discoverOnly(slot);
        if (fresh.api) return fresh.api.request(reqPath, reqOpts);
      }
    } else if (isRead && error instanceof KapError && error.errorCode === 'KAP_NETWORK_ERROR') {
      invalidateConnection(undefined, slot);
      const fresh = await discoverOnly(slot);
      if (fresh.api) return fresh.api.request(reqPath, reqOpts);
    }
    throw error;
  }
}

function sanitizeAccount(rawUserInfo) {
  const u = rawUserInfo && typeof rawUserInfo === 'object' ? rawUserInfo : null;
  if (!u) return null;
  const rawUid = typeof u.userId === 'string'
    ? u.userId.trim()
    : (typeof u.userId === 'number' && Number.isFinite(u.userId) ? String(u.userId) : '');
  const fingerprint = rawUid
    ? crypto.createHash('sha256').update(rawUid).digest('hex').slice(0, 16)
    : undefined;
  const name = typeof u.nickname === 'string' && u.nickname.trim() ? u.nickname.trim().slice(0, 80) : undefined;
  const plan =
    typeof u.userLevelName === 'string' && u.userLevelName.trim()
      ? u.userLevelName.trim().slice(0, 80)
      : typeof u.goodsVersion === 'string' && u.goodsVersion.trim()
        ? u.goodsVersion.trim().slice(0, 80)
        : undefined;
  const region = typeof u.region === 'string' && u.region.trim() ? u.region.trim().slice(0, 40) : undefined;
  const domainName = typeof u.domainName === 'string' && u.domainName.trim() ? u.domainName.trim().slice(0, 60) : undefined;
  const detail = [region, domainName].filter(Boolean).join(' · ') || undefined;
  return {
    ...(name ? { name } : {}),
    ...(plan ? { plan } : {}),
    ...(region ? { region } : {}),
    ...(detail ? { detail } : {}),
    ...(fingerprint ? { fingerprint } : {}),
  };
}

function normalizeModelId(item) {
  if (!item) return '';
  if (typeof item === 'string') return item.trim();
  const model = typeof item.model === 'string' ? item.model.trim() : '';
  const provider = typeof item.provider === 'string' ? item.provider.trim() : '';
  if (!model) return '';
  if (model.includes('/')) return model;
  if (provider && !provider.startsWith('managed:')) return `${provider}/${model}`;
  if (provider === 'managed:kimi-code') return `kimi-code/${model}`;
  return model;
}

function toCindyWindows(rawUsage) {
  const usages = rawUsage && rawUsage.quota && rawUsage.quota.usages ? rawUsage.quota.usages : null;
  if (!usages || typeof usages !== 'object') return [];
  const specs = [
    { key: 'limit5h', label: '5h Quota', windowMinutes: 300 },
    { key: 'limit7d', label: '7d Quota', windowMinutes: 10080 },
    { key: 'monthCode', label: 'Monthly Code', windowMinutes: 43200 },
    { key: 'monthTotal', label: 'Monthly Total', windowMinutes: 43200 },
  ];
  const out = [];
  for (const spec of specs) {
    const w = usages[spec.key];
    if (!w || typeof w.usedRatio !== 'number' || !Number.isFinite(w.usedRatio)) continue;
    const clampedUsed = Math.max(0, Math.min(1, w.usedRatio));
    const remainingPercent = Math.round((1 - clampedUsed) * 1000) / 10;
    const parsedReset = w.resetAt ? Date.parse(String(w.resetAt)) : NaN;
    const entry = {
      label: spec.label,
      remainingPercent,
      windowMinutes: spec.windowMinutes,
    };
    if (Number.isFinite(parsedReset) && parsedReset > 0) entry.resetsAt = parsedReset;
    out.push(entry);
  }
  return out;
}

function derivePressureAndSuggestions(rawUsage, modelItems) {
  const usages = rawUsage && rawUsage.quota && rawUsage.quota.usages ? rawUsage.quota.usages : null;
  const windows = [];
  if (usages && typeof usages === 'object') {
    for (const key of ['limit5h', 'limit7d', 'monthCode', 'monthTotal']) {
      const w = usages[key];
      if (!w || typeof w.usedRatio !== 'number' || !Number.isFinite(w.usedRatio)) continue;
      const usedRatio = Math.max(0, Math.min(1, w.usedRatio));
      windows.push({
        window: key,
        usedRatio,
        remaining: Math.max(0, Math.min(1, 1 - usedRatio)),
        resetAt: w.resetAt || null,
      });
    }
  }
  let level = 'unknown';
  let remaining = null;
  if (windows.length) {
    remaining = Math.min(...windows.map((w) => w.remaining));
    if (remaining >= 0.65) level = 'ample';
    else if (remaining >= 0.35) level = 'normal';
    else if (remaining >= 0.15) level = 'tight';
    else level = 'critical';
  }

  const normalized = (modelItems || []).map((item) => ({
    id: normalizeModelId(item),
    displayName: item && typeof item.display_name === 'string' ? item.display_name : '',
  })).filter((m) => m.id);
  const ids = normalized.map((m) => m.id);
  const pick = (needle) => ids.find((n) => n.toLowerCase().includes(needle)) || null;
  const cfg = readConfig();
  const standard = cfg.defaultModel || pick('k3.2-flash') || pick('k3') || ids[0] || '';
  const budget = pick('256k') || pick('flash') || standard;
  const labeled2x = normalized.find((m) => /2x/i.test(m.displayName));

  const suggestions = [];
  if (level === 'critical') {
    suggestions.push({ tier: 'stop', code: 'quota_critical' });
  } else if (level === 'tight') {
    suggestions.push({ tier: 'budget', code: 'quota_tight', ...(budget ? { model: budget } : {}) });
  } else if (level === 'unknown') {
    suggestions.push({ tier: 'budget', code: 'quota_unknown', ...(budget ? { model: budget } : {}) });
  } else {
    suggestions.push({ tier: 'standard', code: 'quota_ample', ...(standard ? { model: standard } : {}) });
  }
  if (labeled2x) {
    suggestions.push({ tier: 'avoid', code: 'avoid_high_cost', model: labeled2x.id, label: labeled2x.displayName });
  }
  return { level, remaining, windows, suggestions };
}

function formatPublicAccount(acct) {
  if (!acct) return null;
  return {
    state: 'signed-in',
    identity: {
      ...(acct.name ? { name: acct.name } : {}),
      ...(acct.detail ? { detail: acct.detail } : {}),
    },
    ...(acct.plan ? { plan: acct.plan } : {}),
    ...(acct.fingerprint ? { fingerprint: acct.fingerprint } : {}),
  };
}

async function readCindyUsageWithOwner({ passive = true, force = false, skipCacheWrite = false, verifyOwner = false, ownerFp, accountDir, signal } = {}) {
  const slot = accountDir !== undefined ? getSlot(accountDir) : defaultSlot();
  return withSlotOp(slot, async () => {
  syncCredentialStamp(slot);
  const conn = passive ? await discoverOnly(slot) : await ensureApi({ autoStart: true, slot });
  if (!conn.api) {
    return {
      usage: null,
      authRejected: Boolean(slot.authRejected),
      account: slot.authRejected
        ? { state: 'signed-out' }
        : (credentialFileExists(getSlotEnv(slot)) ? { state: 'unknown' } : { state: 'signed-out' }),
    };
  }

  // Capture generation and instance key AFTER discovery so first activation does not discard its own read.
  let gen = slot.stateGeneration;
  const startKey = slot.activeInstanceKey;
  let effectiveOwnerFp = typeof ownerFp === 'string'
    ? ownerFp
    : (slot.lastAccount && slot.lastAccount.fingerprint ? slot.lastAccount.fingerprint : '');
  let verifiedAccount = effectiveOwnerFp && slot.lastAccount && slot.lastAccount.fingerprint === effectiveOwnerFp
    ? formatPublicAccount(slot.lastAccount)
    : { state: 'unknown' };

  if (verifyOwner) {
    try {
      const acctData = await conn.api.get('/api/v1/oauth/userinfo', { timeoutMs: 8000, signal });
      if (gen !== slot.stateGeneration) {
        return { usage: null, authRejected: Boolean(slot.authRejected), account: { state: 'unknown' } };
      }
      const rawAcct = sanitizeAccount(acctData && acctData.userInfo);
      const acct = rawAcct && rawAcct.fingerprint ? commitAccount(rawAcct, slot) : commitAccount(null, slot);
      effectiveOwnerFp = acct && acct.fingerprint ? acct.fingerprint : '';
      verifiedAccount = acct ? formatPublicAccount(acct) : { state: 'unknown' };
    } catch (error) {
      if (gen !== slot.stateGeneration || startKey !== slot.activeInstanceKey) {
        return { usage: null, authRejected: Boolean(slot.authRejected), account: { state: 'unknown' } };
      }
      if (error instanceof KapError && error.errorCode === 'KAP_AUTH_FAILED') {
        invalidateConnection({ authRejected: true }, slot);
        return { usage: null, authRejected: true, account: { state: 'signed-out' } };
      }
      if (error instanceof KapError && error.errorCode === 'KAP_CANCELLED') {
        return { usage: null, authRejected: false, account: { state: 'unknown' }, errorKind: 'cancelled' };
      }
      commitAccount(null, slot);
      effectiveOwnerFp = '';
      verifiedAccount = { state: 'unknown' };
    }
    gen = slot.stateGeneration;
  }

  // Never read/write/share attributed usageCache when identity is unverified,
  // and never attach a caller's AbortSignal to a shared inflight request.
  const startFp = effectiveOwnerFp;
  const effectiveSkipCache = Boolean(skipCacheWrite || !startFp);
  const canShareInflight = !effectiveSkipCache && !signal;
  const now = Date.now();
  const ttl = force ? FORCE_USAGE_FLOOR_MS : passive ? PASSIVE_USAGE_TTL_MS : ACTIVE_USAGE_TTL_MS;
  const cacheMatchesOwner = startFp !== '' && slot.usageCacheOwnerFp === startFp;
  if (!effectiveSkipCache && cacheMatchesOwner && slot.usageCache && now - slot.usageCacheAt < ttl) {
    return { usage: slot.usageCache, authRejected: false, account: verifiedAccount };
  }
  if (canShareInflight && slot.usageInflight && slot.usageInflightOwnerFp === startFp) {
    const shared = await slot.usageInflight;
    if (gen !== slot.stateGeneration || slot.activeInstanceKey !== startKey) {
      return { usage: null, authRejected: Boolean(slot.authRejected), account: { state: 'unknown' } };
    }
    return shared;
  }

  const run = (async () => {
    try {
      const data = await conn.api.get('/api/v1/oauth/usage', { timeoutMs: 12000, signal });
      if (gen !== slot.stateGeneration || slot.activeInstanceKey !== startKey) {
        return { usage: null, authRejected: Boolean(slot.authRejected), account: { state: 'unknown' } };
      }
      const windows = toCindyWindows(data);
      const snap = windows.length ? { updatedAt: Date.now(), windows } : null;

      // Bracket fresh usage fetches with a post-fetch userinfo check so an external
      // account switch between pre-userinfo and /oauth/usage can never bind or cache
      // the new account's quota under the old owner.
      let finalAccount = verifiedAccount;
      if (verifyOwner || startFp) {
        let afterData = null;
        try {
          afterData = await conn.api.get('/api/v1/oauth/userinfo', { timeoutMs: 8000, signal });
        } catch (afterErr) {
          if (gen !== slot.stateGeneration || slot.activeInstanceKey !== startKey) {
            return { usage: null, authRejected: Boolean(slot.authRejected), account: { state: 'unknown' } };
          }
          if (afterErr instanceof KapError && afterErr.errorCode === 'KAP_AUTH_FAILED') {
            invalidateConnection({ authRejected: true }, slot);
            return { usage: null, authRejected: true, account: { state: 'signed-out' } };
          }
          if (afterErr instanceof KapError && afterErr.errorCode === 'KAP_CANCELLED') {
            return { usage: null, authRejected: false, account: { state: 'unknown' }, errorKind: 'cancelled' };
          }
          commitAccount(null, slot);
          // If startFp was verified before fetch and disappeared after, discard snap.
          if (startFp) return { usage: null, authRejected: false, account: { state: 'unknown' } };
          return { usage: snap, authRejected: false, account: { state: 'unknown' } };
        }
        if (gen !== slot.stateGeneration || slot.activeInstanceKey !== startKey) {
          return { usage: null, authRejected: Boolean(slot.authRejected), account: { state: 'unknown' } };
        }
        const afterRaw = sanitizeAccount(afterData && afterData.userInfo);
        const afterAcct = afterRaw && afterRaw.fingerprint ? commitAccount(afterRaw, slot) : commitAccount(null, slot);
        const afterFp = afterAcct && afterAcct.fingerprint ? afterAcct.fingerprint : '';
        finalAccount = afterAcct ? formatPublicAccount(afterAcct) : { state: 'unknown' };
        if (afterFp !== startFp || gen !== slot.stateGeneration || slot.activeInstanceKey !== startKey) {
          return { usage: null, authRejected: false, account: finalAccount };
        }
      }

      if (!snap) {
        if (!effectiveSkipCache && startFp) {
          if (slot.usageCacheOwnerFp === startFp) {
            slot.usageCache = null;
            slot.usageCacheAt = 0;
            slot.usageCacheOwnerFp = '';
          }
          if (slot.lastRawUsageOwnerFp === startFp) {
            slot.lastRawUsage = null;
            slot.lastRawUsageAt = 0;
            slot.lastRawUsageOwnerFp = '';
          }
        }
        return { usage: null, authRejected: false, account: finalAccount };
      }
      if (!effectiveSkipCache && startFp) {
        slot.usageCache = snap;
        slot.usageCacheAt = snap.updatedAt;
        slot.usageCacheOwnerFp = startFp;
      }
      slot.authRejected = false;
      return { usage: snap, authRejected: false, account: finalAccount };
    } catch (error) {
      if (gen !== slot.stateGeneration || slot.activeInstanceKey !== startKey) {
        return { usage: null, authRejected: Boolean(slot.authRejected), account: { state: 'unknown' } };
      }
      if (error instanceof KapError && error.errorCode === 'KAP_AUTH_FAILED') {
        invalidateConnection({ authRejected: true }, slot);
        return { usage: null, authRejected: true, account: { state: 'signed-out' } };
      }
      return { usage: null, authRejected: false, account: verifiedAccount };
    }
  })().finally(() => {
    if (canShareInflight && slot.usageInflight === run) {
      slot.usageInflight = null;
      slot.usageInflightOwnerFp = '';
    }
  });
  if (canShareInflight) {
    slot.usageInflight = run;
    slot.usageInflightOwnerFp = startFp;
  }
  return run;
  });
}

async function readCindyUsage(opts) {
  const res = await readCindyUsageWithOwner(opts);
  return res.usage;
}

async function readAccountStatus({ passive = true } = {}) {
  const slot = defaultSlot();
  syncCredentialStamp(slot);
  const hasCred = credentialFileExists(getSlotEnv(slot));
  const conn = passive ? await discoverOnly(slot) : await ensureApi({ autoStart: false, slot });
  if (conn.api) {
    const gen = slot.stateGeneration;
    const startKey = slot.activeInstanceKey;
    try {
      const data = await conn.api.get('/api/v1/oauth/userinfo', { timeoutMs: 8000 });
      if (gen !== slot.stateGeneration || startKey !== slot.activeInstanceKey) return { state: 'unknown' };
      const rawAcct = sanitizeAccount(data && data.userInfo);
      const acct = rawAcct && rawAcct.fingerprint ? commitAccount(rawAcct, slot) : commitAccount(null, slot);
      if (acct) {
        return {
          state: 'signed-in',
          identity: {
            ...(acct.name ? { name: acct.name } : {}),
            ...(acct.detail ? { detail: acct.detail } : {}),
          },
          ...(acct.plan ? { plan: acct.plan } : {}),
          ...(acct.fingerprint ? { fingerprint: acct.fingerprint } : {}),
        };
      }
      return { state: 'unknown' };
    } catch (error) {
      if (gen !== slot.stateGeneration || startKey !== slot.activeInstanceKey) return { state: 'unknown' };
      if (error instanceof KapError && error.errorCode === 'KAP_AUTH_FAILED') {
        invalidateConnection({ authRejected: true }, slot);
        return { state: 'signed-out' };
      }
      commitAccount(null, slot);
    }
  }
  if (slot.authRejected) return { state: 'signed-out' };
  if (hasCred) {
    return {
      state: 'unknown',
      identity: { detail: 'Local CLI credentials present (KAP offline; unverified)' },
    };
  }
  return { state: 'signed-out' };
}

function normPath(rawPath) {
  let resolved = path.resolve(String(rawPath || ''));
  try {
    resolved = fs.realpathSync(resolved);
  } catch { /* target may not exist on mock or deleted dir */ }
  const slash = resolved.replace(/\\/g, '/');
  const rootLen = process.platform === 'win32'
    ? path.win32.parse(resolved).root.replace(/\\/g, '/').length
    : path.posix.parse(slash).root.length;
  const normalized = slash.length > rootLen ? slash.replace(/\/+$/, '') : slash;
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function validateAbsoluteDir(rawCwd) {
  const trimmed = String(rawCwd || '').trim();
  if (!trimmed) {
    throw new KapError('KAP_INVALID_PARAMS', 'Parameter `cwd` is required (or configure defaultCwd in plugin settings).');
  }
  if (!isAbsoluteLocalPath(trimmed)) {
    throw new KapError('KAP_INVALID_PARAMS', 'Parameter `cwd` must be an absolute local directory path (UNC/relative paths are rejected).');
  }
  let st;
  try {
    st = fs.statSync(trimmed);
  } catch {
    throw new KapError('KAP_INVALID_PARAMS', 'Target `cwd` does not exist on this computer.');
  }
  if (!st.isDirectory()) {
    throw new KapError('KAP_INVALID_PARAMS', 'Target `cwd` is not a directory.');
  }
  return path.resolve(trimmed);
}

async function resolveWorkspaceBody(absCwd, slot = defaultSlot()) {
  const target = normPath(absCwd);
  try {
    const data = await callKap('/api/v1/workspaces', {}, { autoStart: false, slot });
    const items = Array.isArray(data && data.items) ? data.items : [];
    const matches = items.filter((w) => w && w.id && w.root && normPath(w.root) === target);
    const managed = matches.find((w) => w.kind === 'managed');
    if (managed) return { workspace_id: managed.id, workspace_root: absCwd.replace(/\\/g, '/') };
    const implicit = matches.find((w) => w.kind === 'implicit');
    if (implicit) return { workspace_id: implicit.id, workspace_root: absCwd.replace(/\\/g, '/') };
  } catch { /* fall through to workspace_root */ }
  return { workspace_root: absCwd.replace(/\\/g, '/') };
}

function summarizeTurns(turns, limit) {
  const sorted = (Array.isArray(turns) ? turns : []).slice().sort((a, b) => (Number(a.ordinal) || 0) - (Number(b.ordinal) || 0));
  return sorted.slice(-Math.max(1, Math.min(20, Number(limit) || 5))).map((turn) => {
    const texts = [];
    const tools = [];
    for (const item of turn.items || []) {
      if (!item) continue;
      if (item.type === 'assistant_message' && typeof item.text === 'string' && item.text.trim()) {
        texts.push(item.text.trim());
      } else if (item.type === 'tool_call' && item.name) {
        tools.push({ name: String(item.name), stage: item.stage || '' });
      }
    }
    const joined = texts.join('\n\n');
    const maxLen = 8000;
    const replyTruncated = joined.length > maxLen;
    return {
      ordinal: Number(turn.ordinal) || 0,
      status: turn.status || '',
      outcome: turn.outcome || '',
      reply: replyTruncated ? `${joined.slice(0, maxLen)}…` : joined,
      replyTruncated,
      ...(tools.length ? { toolsCount: tools.length, tools: tools.slice(0, 12) } : {}),
    };
  });
}

function findTurnForPrompt(turns, promptId) {
  const sorted = (Array.isArray(turns) ? turns : []).slice().sort((a, b) => (Number(a.ordinal) || 0) - (Number(b.ordinal) || 0));
  if (promptId) {
    const matched = sorted.find((turn) =>
      Array.isArray(turn.items) &&
      turn.items.some((item) => item && item.type === 'user_message' && Array.isArray(item.prompt_ids) && item.prompt_ids.includes(promptId)),
    );
    if (matched) return summarizeTurns([matched], 1)[0];
  }
  return null;
}

function summarizePending(items) {
  return (Array.isArray(items) ? items : []).map((it) => {
    const req = it && it.request ? it.request : {};
    let display = '';
    if (req.tool_input_display !== undefined && req.tool_input_display !== null) {
      const raw = typeof req.tool_input_display === 'string'
        ? req.tool_input_display
        : JSON.stringify(req.tool_input_display);
      display = redactText(raw, 600);
    }
    return {
      interactionId: it.interaction_id || it.id || '',
      kind: it.kind || '',
      toolName: req.tool_name ? redactText(req.tool_name, 120) : '',
      action: req.action ? redactText(req.action, 200) : '',
      ...(display ? { toolInputDisplay: display } : {}),
      expiresAt: req.expires_at ? String(req.expires_at) : '',
    };
  });
}

function startProgressHeartbeat(onProgress, info) {
  if (typeof onProgress !== 'function') return () => {};
  const startedAt = Date.now();
  const emit = () => {
    try { onProgress({ ...info, elapsedMs: Date.now() - startedAt }); } catch { /* ignore */ }
  };
  emit();
  const timer = setInterval(emit, 10_000);
  timer.unref?.();
  return () => clearInterval(timer);
}

async function waitForMainTurn(sid, { timeoutMs, deadline: extDeadline, promptId, onProgress, signal, slot = defaultSlot() } = {}) {
  const totalBudget = Math.max(1000, Math.min(600_000, Number(timeoutMs) || 120_000));
  const deadline = extDeadline || (Date.now() + totalBudget);
  let busyBackoff = 250;
  let unconfirmedBackoff = 300;
  let sawUnconfirmedIdle = false;
  let lastSession = null;
  const stopBeat = startProgressHeartbeat(onProgress, { sessionId: sid, promptId, phase: 'waiting' });

  try {
    for (;;) {
      if (signal && signal.aborted) {
        return { state: 'wait-cancelled', session: null, pending: [], summary: null };
      }
      const remain = deadline - Date.now();
      if (remain <= 0) {
        return {
          state: sawUnconfirmedIdle ? 'wait-unconfirmed' : 'timeout',
          session: sawUnconfirmedIdle ? lastSession : null,
          pending: [],
          summary: null,
        };
      }
      // Reserve transport/scheduling grace so normal server timed_out responses finish before client abort.
      const serverWaitMs = remain > 4000
        ? Math.min(8000, remain - 3000)
        : Math.max(300, Math.min(remain - 500, Math.floor(remain * 0.6)));
      const clientWaitMs = Math.max(1000, Math.min(serverWaitMs + 3000, Math.max(1000, remain)));
      let res;
      try {
        res = await callKap(
          `/api/v1/sessions/${enc(sid)}:wait`,
          {
            method: 'POST',
            body: { timeout_ms: serverWaitMs },
            timeoutMs: clientWaitMs,
            signal,
            meta: { sessionId: sid, promptId },
          },
          { autoStart: false, slot },
        );
        busyBackoff = 250;
      } catch (err) {
        if (signal && signal.aborted) {
          return { state: 'wait-cancelled', session: null, pending: [], summary: null };
        }
        if (err instanceof KapError && err.errorCode === 'KAP_BUSY') {
          const waitMs = Math.min(busyBackoff, Math.max(0, deadline - Date.now()));
          if (waitMs <= 0) return { state: 'timeout', session: null, pending: [], summary: null };
          await sleep(waitMs);
          if (signal && signal.aborted) {
            return { state: 'wait-cancelled', session: null, pending: [], summary: null };
          }
          busyBackoff = Math.min(2000, busyBackoff * 2);
          continue;
        }
        if (err instanceof KapError && err.errorCode === 'KAP_UNKNOWN_OUTCOME') {
          return { state: 'wait-unknown', session: null, pending: [], summary: null };
        }
        throw err;
      }
      const pending = Array.isArray(res && res.pending_interactions) ? res.pending_interactions : [];
      if (pending.length) {
        return { state: 'pending', session: res.session || null, pending, summary: null };
      }
      const activity = res && res.session && typeof res.session.activity === 'string' ? res.session.activity : '';
      if (activity && activity !== 'turn') {
        lastSession = res.session;
        if (promptId) {
          const remTurns = deadline - Date.now();
          if (remTurns <= 0) {
            return { state: 'wait-unconfirmed', session: res.session, pending: [], summary: null };
          }
          let turnsData = null;
          let turnsError = null;
          try {
            turnsData = await callKap(
              `/api/v1/sessions/${enc(sid)}/agents/main/turns?page_size=10`,
              { timeoutMs: Math.max(1000, Math.min(8000, remTurns)), signal },
              { autoStart: false, slot },
            );
          } catch (err) {
            if (signal && signal.aborted) {
              return { state: 'wait-cancelled', session: null, pending: [], summary: null };
            }
            turnsError = err instanceof KapError ? err.errorCode : 'KAP_ERROR';
          }
          const summary = turnsData ? findTurnForPrompt(turnsData.turns, promptId) : null;
          const isTerminal = Boolean(summary && (summary.status === 'ended' || summary.outcome));
          if (!isTerminal) {
            if (turnsError) {
              return { state: 'wait-unknown', session: res.session, pending: [], summary: null, turnsError };
            }
            sawUnconfirmedIdle = true;
            const waitMs = Math.min(unconfirmedBackoff, Math.max(0, deadline - Date.now()));
            if (waitMs <= 0) {
              return { state: 'wait-unconfirmed', session: res.session, pending: [], summary: null };
            }
            await sleep(waitMs);
            unconfirmedBackoff = Math.min(1000, unconfirmedBackoff * 2);
            continue;
          }
          return { state: activity === 'idle' ? 'idle' : 'background', session: res.session, pending: [], summary };
        }
        return { state: activity === 'idle' ? 'idle' : 'background', session: res.session, pending: [], summary: null };
      }
      sawUnconfirmedIdle = false;
      if (res && res.timed_out) continue;
      await sleep(Math.min(500, Math.max(0, deadline - Date.now())));
    }
  } finally {
    stopBeat();
  }
}

async function kapStatus({ autoStart = false, accountDir } = {}) {
  const slot = accountDir !== undefined ? getSlot(accountDir) : defaultSlot();
  syncCredentialStamp(slot);
  const conn = autoStart ? await ensureApi({ autoStart: true, slot }) : await discoverOnly(slot);
  if (!conn.api) {
    return {
      online: false,
      targetLabel: slot.targetLabel,
      conn: null,
      account: null,
      hasLocalCredentials: credentialFileExists(getSlotEnv(slot)),
      ...(conn.error ? { error: conn.error } : {}),
    };
  }
  const gen = slot.stateGeneration;
  const startKey = slot.activeInstanceKey;
  let acctRes;
  try {
    acctRes = await conn.api.get('/api/v1/oauth/userinfo', { timeoutMs: 8000 });
  } catch (err) {
    if (gen !== slot.stateGeneration || startKey !== slot.activeInstanceKey) {
      return { online: false, targetLabel: slot.targetLabel, conn: null, account: null, hasLocalCredentials: credentialFileExists(getSlotEnv(slot)) };
    }
    if (err instanceof KapError && err.errorCode === 'KAP_AUTH_FAILED') {
      invalidateConnection({ authRejected: true }, slot);
      return { online: true, targetLabel: slot.targetLabel, conn: null, account: null, authRejected: true, hasLocalCredentials: credentialFileExists(getSlotEnv(slot)) };
    }
    acctRes = null;
  }
  if (gen !== slot.stateGeneration || startKey !== slot.activeInstanceKey) {
    return { online: false, targetLabel: slot.targetLabel, conn: null, account: null, hasLocalCredentials: credentialFileExists(getSlotEnv(slot)) };
  }
  const prevGen = slot.stateGeneration;
  const rawAcct = acctRes ? sanitizeAccount(acctRes.userInfo) : null;
  const account = rawAcct && rawAcct.fingerprint ? commitAccount(rawAcct, slot) : commitAccount(null, slot);
  const accountSwitched = slot.stateGeneration !== prevGen;
  const afterAcctGen = slot.stateGeneration;
  const acctFp = account && account.fingerprint ? account.fingerprint : '';
  const ownerMismatch = Boolean(acctFp && slot.usageCacheOwnerFp !== acctFp);
  const usageVal = await readCindyUsage({
    passive: !autoStart,
    force: accountSwitched || !account || ownerMismatch,
    skipCacheWrite: !account || !acctFp,
    ownerFp: acctFp,
    accountDir: slot.dir || undefined,
  });
  if (slot.authRejected) {
    return { online: true, targetLabel: slot.targetLabel, conn: null, account: null, authRejected: true, hasLocalCredentials: credentialFileExists(getSlotEnv(slot)) };
  }
  if (afterAcctGen !== slot.stateGeneration || !slot.cachedInst) {
    return { online: false, targetLabel: slot.targetLabel, conn: null, account: null, hasLocalCredentials: credentialFileExists(getSlotEnv(slot)) };
  }
  return {
    online: true,
    targetLabel: slot.targetLabel,
    conn: publicConn(conn.inst),
    spawned: Boolean(conn.spawned),
    account,
    usage: usageVal,
    hasLocalCredentials: credentialFileExists(getSlotEnv(slot)),
  };
}

async function kapConnect({ accountDir } = {}) {
  const targetDir = accountDir !== undefined ? accountDir : resolveConfiguredTarget();
  const slot = getSlot(targetDir);
  const conn = await ensureApi({ autoStart: true, forceStart: true, deadlineMs: 25000, slot });
  if (!conn.api) {
    return {
      ok: false,
      online: false,
      targetLabel: slot.targetLabel,
      error: conn.error || 'offline',
      message:
        conn.error === 'not-installed'
          ? 'Kimi Code CLI was not found.'
          : conn.error === 'KAP_SPAWN_FAILED'
            ? 'Failed to start `kimi web`.'
            : conn.error === 'draining'
              ? 'A temporary probe for this account is still shutting down. Retry in a moment.'
              : 'Started kimi web, but KAP did not respond within 25 seconds.',
    };
  }
  const status = await kapStatus({ autoStart: false, accountDir: slot.dir || undefined });
  if (!status.online || status.authRejected || !status.conn) {
    return {
      ok: false,
      ...status,
      error: status.authRejected ? 'KAP_AUTH_FAILED' : (status.error || 'offline'),
      message: status.authRejected
        ? 'KAP rejected authentication. Run `kimi login` or restart kimi web.'
        : 'Started kimi web, but KAP did not pass verification.',
    };
  }
  return { ok: true, ...status };
}

async function kapUsage({ force = false } = {}) {
  const slot = getSlot(resolveConfiguredTarget());
  syncCredentialStamp(slot);
  let conn = await discoverOnly(slot);
  if (!conn.api) {
    const cfg = readConfig();
    if (!cfg.kapToolsEnabled) {
      throw new KapError(
        'KAP_OFFLINE',
        `No running local Kimi KAP service found for target "${slot.targetLabel}". Read-only quota lookup only probes an already-running \`kimi web\` / Desktop service while cross-surface session tools are disabled. Click "Start local KAP" in plugin settings or enable session tools to allow auto-start.`,
      );
    }
    if (!cfg.kapAutoStart) {
      throw new KapError(
        'KAP_OFFLINE',
        `No running local Kimi KAP service found for target "${slot.targetLabel}". Enable auto-start in plugin settings, click "Start local KAP", or start \`kimi web\`.`,
      );
    }
    if (!credentialFileExists(getSlotEnv(slot))) {
      throw new KapError(
        'KAP_OFFLINE',
        slot.key === ''
          ? 'No running local Kimi KAP service found, and no default CLI credentials file was found (typically ~/.kimi-code, or KIMI_CODE_HOME). Isolated Cindy Model Providers accounts do not auto-start default KAP.'
          : `No running local Kimi KAP service found for target "${slot.targetLabel}", and no credentials file was found in that directory.`,
      );
    }
    conn = await ensureApi({ autoStart: true, slot });
    if (!conn.api) {
      throw new KapError(
        conn.error === 'not-installed' ? 'NOT_INSTALLED' : 'KAP_OFFLINE',
        conn.error === 'not-installed'
          ? 'Kimi Code CLI was not found; cannot start local KAP.'
          : conn.error === 'start-timeout'
            ? 'Started kimi web, but KAP did not become ready within 25 seconds.'
            : `No running Kimi KAP service found for target "${slot.targetLabel}". Enable auto-start in plugin settings or start \`kimi web\`.`,
      );
    }
  }
  const gen = slot.stateGeneration;
  const startKey = slot.activeInstanceKey;
  // Always check userinfo first so account switches invalidate cached usage immediately.
  let userRes;
  try {
    userRes = await conn.api.get('/api/v1/oauth/userinfo', { timeoutMs: 10000 });
  } catch (err) {
    if (gen !== slot.stateGeneration || slot.activeInstanceKey !== startKey) {
      throw new KapError('KAP_OFFLINE', 'KAP connection changed while reading account; retry.');
    }
    if (err instanceof KapError && err.errorCode === 'KAP_AUTH_FAILED') {
      invalidateConnection({ authRejected: true }, slot);
      throw err;
    }
    userRes = null;
  }
  if (gen !== slot.stateGeneration || slot.activeInstanceKey !== startKey) {
    throw new KapError('KAP_OFFLINE', 'KAP connection changed while reading account; retry.');
  }
  const prevGen = slot.stateGeneration;
  // Require a verified fingerprint for attribution in kapUsage(); treat userinfo responses
  // missing userId as unattributed so quota can never be paired with an unverified name.
  const rawAccount = userRes ? sanitizeAccount(userRes.userInfo) : null;
  const account = rawAccount && rawAccount.fingerprint ? commitAccount(rawAccount, slot) : commitAccount(null, slot);
  const accountChanged = slot.stateGeneration !== prevGen;
  const opGen = slot.stateGeneration;
  const accountFp = account && account.fingerprint ? account.fingerprint : '';
  const ageMs = Date.now() - slot.lastRawUsageAt;
  const reuseUsage = Boolean(accountFp) && !accountChanged && slot.lastRawUsage && slot.lastRawUsageOwnerFp === accountFp && (force ? ageMs < FORCE_USAGE_FLOOR_MS : ageMs < ACTIVE_USAGE_TTL_MS);
  const [usageRes, modelsRes] = await Promise.allSettled([
    reuseUsage ? Promise.resolve(slot.lastRawUsage) : conn.api.get('/api/v1/oauth/usage', { timeoutMs: 12000 }),
    conn.api.get('/api/v1/models', { timeoutMs: 10000 }),
  ]);
  if (usageRes.status !== 'fulfilled') {
    if (opGen !== slot.stateGeneration || slot.activeInstanceKey !== startKey) {
      throw new KapError('KAP_OFFLINE', 'KAP connection changed while reading usage; retry.');
    }
    if (usageRes.reason instanceof KapError && usageRes.reason.errorCode === 'KAP_AUTH_FAILED') {
      invalidateConnection({ authRejected: true }, slot);
    }
    throw usageRes.reason;
  }
  if (opGen !== slot.stateGeneration || slot.activeInstanceKey !== startKey) {
    throw new KapError('KAP_OFFLINE', 'KAP connection changed while reading usage; retry.');
  }
  const activeRawUsage = usageRes.value;
  let verifiedAccount = account;
  // Bracket fresh usage fetches with a post-fetch userinfo check so an external
  // account switch mid-request can never return or cache B's quota under A.
  if (!reuseUsage && accountFp) {
    let afterRes = null;
    try {
      afterRes = await conn.api.get('/api/v1/oauth/userinfo', { timeoutMs: 8000 });
    } catch (afterErr) {
      if (opGen !== slot.stateGeneration || slot.activeInstanceKey !== startKey) {
        throw new KapError('KAP_OFFLINE', 'KAP connection changed while verifying usage account; retry.');
      }
      if (afterErr instanceof KapError && afterErr.errorCode === 'KAP_AUTH_FAILED') {
        invalidateConnection({ authRejected: true }, slot);
        throw afterErr;
      }
      commitAccount(null, slot);
      throw new KapError('KAP_OFFLINE', 'Could not re-verify active account after reading usage; retry.');
    }
    if (opGen !== slot.stateGeneration || slot.activeInstanceKey !== startKey) {
      throw new KapError('KAP_OFFLINE', 'KAP connection changed while verifying usage account; retry.');
    }
    const afterRaw = sanitizeAccount(afterRes && afterRes.userInfo);
    const afterAcct = afterRaw && afterRaw.fingerprint ? commitAccount(afterRaw, slot) : commitAccount(null, slot);
    const afterFp = afterAcct && afterAcct.fingerprint ? afterAcct.fingerprint : '';
    if (afterFp !== accountFp || opGen !== slot.stateGeneration || slot.activeInstanceKey !== startKey) {
      throw new KapError('KAP_OFFLINE', 'Active Kimi account changed while reading usage; retry.');
    }
    verifiedAccount = afterAcct;
  }
  let effectiveUpdatedAt = slot.usageCacheAt || Date.now();
  if (verifiedAccount) {
    if (!reuseUsage) {
      const ts = Date.now();
      if (accountFp) {
        slot.lastRawUsage = activeRawUsage;
        slot.lastRawUsageAt = ts;
        slot.lastRawUsageOwnerFp = accountFp;
        const windows = toCindyWindows(activeRawUsage);
        if (windows.length) {
          slot.usageCache = { updatedAt: ts, windows };
          slot.usageCacheAt = ts;
          slot.usageCacheOwnerFp = accountFp;
        } else {
          if (slot.usageCacheOwnerFp === accountFp) {
            slot.usageCache = null;
            slot.usageCacheAt = 0;
            slot.usageCacheOwnerFp = '';
          }
          if (slot.lastRawUsageOwnerFp === accountFp) {
            slot.lastRawUsage = null;
            slot.lastRawUsageAt = 0;
            slot.lastRawUsageOwnerFp = '';
          }
        }
      }
    }
    effectiveUpdatedAt = accountFp ? (slot.lastRawUsageAt || Date.now()) : Date.now();
  } else {
    // Do not poison shared cache with unattributed usage when userinfo failed.
    effectiveUpdatedAt = Date.now();
  }
  const modelItems = modelsRes.status === 'fulfilled' && Array.isArray(modelsRes.value && modelsRes.value.items)
    ? modelsRes.value.items
    : [];
  const derived = derivePressureAndSuggestions(activeRawUsage, modelItems);
  return {
    online: true,
    targetLabel: slot.targetLabel,
    conn: publicConn(conn.inst),
    account: verifiedAccount,
    pressure: derived.level,
    remaining: derived.remaining,
    windows: derived.windows,
    suggestions: derived.suggestions,
    models: modelItems.map(normalizeModelId).filter(Boolean),
    updatedAt: effectiveUpdatedAt,
  };
}

async function kapListSessions({ query, limit } = {}) {
  const slot = getSlot(resolveConfiguredTarget());
  const pageSize = Math.max(1, Math.min(50, Number(limit) || 20));
  const q = String(query || '').trim();
  const qs = new URLSearchParams({
    page_size: String(pageSize),
    archived: 'false',
    sort: 'updated_at_desc',
  });
  if (q) qs.set('query', q);
  const data = await callKap(`/api/v1/sessions?${qs.toString()}`, {}, { autoStart: true, slot });
  const items = Array.isArray(data && data.items) ? data.items : [];
  for (const s of items) {
    if (s && s.id && !sessionTargets.has(String(s.id))) {
      recordSessionTarget(String(s.id), slot);
    }
  }
  return {
    online: true,
    targetLabel: slot.targetLabel,
    total: Number(data && data.total) || items.length,
    returnedCount: items.length,
    ...(q ? { query: q } : {}),
    hasMore: Boolean(data && data.has_more),
    sessions: items.slice(0, pageSize).map((s) => ({
      sessionId: s.id || '',
      title: s.title || '',
      cwd: s.cwd || s.workspace_root || '',
      activity: s.activity || '',
      updatedAt: s.updated_at || '',
      pendingInteraction: typeof s.pending_interaction === 'string' ? s.pending_interaction : 'unknown',
      targetLabel: slot.targetLabel,
    })),
  };
}

async function kapSessionStatus({ sessionId, limit } = {}) {
  const sid = String(sessionId || '').trim();
  if (!sid) {
    throw new KapError('KAP_INVALID_PARAMS', 'Parameter `sessionId` is required.');
  }
  const slot = getSlot(resolveConfiguredTarget());
  assertSessionTarget(sid, slot);
  const turnCount = Math.max(1, Math.min(20, Number(limit) || 5));
  const [session, turnsData, interactionsRes] = await Promise.all([
    callKap(`/api/v1/sessions/${enc(sid)}`, {}, { autoStart: false, slot }),
    callKap(`/api/v1/sessions/${enc(sid)}/agents/main/turns?page_size=${turnCount}`, {}, { autoStart: false, slot }),
    callKap(`/api/v1/sessions/${enc(sid)}/interactions`, {}, { autoStart: false, slot })
      .then((d) => ({ ok: true, items: Array.isArray(d && d.items) ? d.items : [] }))
      .catch((err) => ({ ok: false, errorCode: (err && err.errorCode) || 'KAP_ERROR', message: (err && err.message) || 'Failed to read pending interactions.' })),
  ]);
  if (!sessionTargets.has(sid)) recordSessionTarget(sid, slot);
  return {
    sessionId: sid,
    targetLabel: slot.targetLabel,
    title: (session && session.title) || '',
    cwd: (session && (session.cwd || session.workspace_root)) || '',
    activity: (session && session.activity) || '',
    pendingInteraction: session && typeof session.pending_interaction === 'string' ? session.pending_interaction : 'unknown',
    pending: interactionsRes.ok ? summarizePending(interactionsRes.items) : null,
    ...(interactionsRes.ok ? {} : { pendingError: { errorCode: interactionsRes.errorCode, message: interactionsRes.message } }),
    turns: summarizeTurns(turnsData && turnsData.turns, turnCount),
  };
}

async function kapHandoff({ text, cwd, title, model, permissionMode, wait, timeoutMs, onProgress, signal } = {}) {
  const prompt = String(text || '').trim();
  if (!prompt) throw new KapError('KAP_INVALID_PARAMS', '`text` is required and cannot be empty.');
  const slot = getSlot(resolveConfiguredTarget());
  const cfg = readConfig();
  const requestedMode = permissionMode === undefined || permissionMode === '' ? 'manual' : String(permissionMode).trim();
  if (!VALID_PERMISSION_MODES.includes(requestedMode)) {
    throw new KapError('KAP_INVALID_PARAMS', '`permissionMode` must be one of: manual, auto, yolo.');
  }
  const ceiling = VALID_PERMISSION_MODES.includes(cfg.defaultPermissionMode) ? cfg.defaultPermissionMode : 'manual';
  if (PERMISSION_RANK[requestedMode] > PERMISSION_RANK[ceiling]) {
    throw new KapError(
      'KAP_PERMISSION_EXCEEDED',
      `Requested permissionMode "${requestedMode}" exceeds the configured ceiling "${ceiling}" in Kimi Code plugin settings.`,
    );
  }
  const rawCwd = String(cwd || '').trim() || cfg.defaultCwd || '';
  const absCwd = validateAbsoluteDir(rawCwd);

  const stopSetupBeat = startProgressHeartbeat(onProgress, { phase: 'preparing' });
  let conn;
  let session;
  let sid;
  let verifiedCwd;
  let actualMode;
  let chosenModel;
  try {
    conn = await ensureApi({ autoStart: true, slot });
    if (!conn.api) {
      throw new KapError(
        conn.error === 'not-installed' ? 'NOT_INSTALLED' : 'KAP_OFFLINE',
        `No running Kimi KAP service found for target "${slot.targetLabel}". Enable auto-start in plugin settings or start \`kimi web\`.`,
      );
    }

    const wsBody = await resolveWorkspaceBody(absCwd, slot);
    const body = { ...wsBody };
    if (title && String(title).trim()) body.title = String(title).trim().slice(0, 120);
    const agentConfig = { permission_mode: requestedMode };
    chosenModel = String(model || '').trim() || cfg.defaultModel;
    if (chosenModel) agentConfig.model = chosenModel;
    body.agent_config = agentConfig;

    const assertModeAllowed = (candidate, source) => {
      const cfgObj = candidate && candidate.agent_config;
      if (!cfgObj || typeof cfgObj !== 'object' || !Object.prototype.hasOwnProperty.call(cfgObj, 'permission_mode') || cfgObj.permission_mode === undefined) {
        return '';
      }
      const rawVal = cfgObj.permission_mode;
      const rawMode = typeof rawVal === 'string' ? rawVal.trim() : '';
      if (!rawMode || !VALID_PERMISSION_MODES.includes(rawMode) || PERMISSION_RANK[rawMode] > PERMISSION_RANK[requestedMode]) {
        throw new KapError(
          'KAP_PERMISSION_EXCEEDED',
          `Created session ${sid} (${source}) returned permission_mode "${String(rawVal)}" incompatible with requested "${requestedMode}"; no prompt was sent.`,
          { meta: { sessionId: sid, actualMode: rawMode || 'invalid', requestedMode } },
        );
      }
      return rawMode;
    };

    const created = await conn.api.post('/api/v1/sessions', body, { signal });
    const createdSession = created && created.session ? created.session : created;
    sid = createdSession && createdSession.id ? String(createdSession.id) : '';
    if (!sid) throw new KapError('KAP_ERROR', 'KAP did not return a session id.');
    recordSessionTarget(sid, slot);

    const createdMode = assertModeAllowed(createdSession, 'create');
    session = createdSession;
    let fetchedMode = '';

    if (!createdSession.cwd) {
      const fetchedRaw = await conn.api.get(`/api/v1/sessions/${enc(sid)}`, { signal, timeoutMs: 8000 }).catch(() => null);
      const fetched = fetchedRaw ? (fetchedRaw.session ? fetchedRaw.session : fetchedRaw) : null;
      if (fetched && fetched.id && String(fetched.id) === sid) {
        fetchedMode = assertModeAllowed(fetched, 'fetch');
        session = {
          ...createdSession,
          ...(fetched.cwd ? { cwd: fetched.cwd } : {}),
          ...(fetched.workspace_root ? { workspace_root: fetched.workspace_root } : {}),
          ...(fetched.title && !createdSession.title ? { title: fetched.title } : {}),
          ...(fetched.agent_config ? { agent_config: { ...(createdSession.agent_config || {}), ...fetched.agent_config } } : {}),
        };
      }
    }

    verifiedCwd = session && typeof session.cwd === 'string' && session.cwd.trim() ? session.cwd.trim() : '';
    if (!verifiedCwd || normPath(verifiedCwd) !== normPath(absCwd)) {
      throw new KapError(
        'KAP_WORKSPACE_MISMATCH',
        `Created session ${sid} did not confirm the requested cwd; no prompt was sent.`,
        { meta: { sessionId: sid } },
      );
    }

    actualMode = createdMode || fetchedMode;
  } finally {
    stopSetupBeat();
  }

  const promptId = `cindy-handoff-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const promptResp = await conn.api.post(
    `/api/v1/sessions/${enc(sid)}/prompts`,
    { prompt_id: promptId, content: [{ type: 'text', text: prompt }] },
    { signal, meta: { sessionId: sid, promptId } },
  );
  const acceptedStatus = promptResp && typeof promptResp.status === 'string' ? promptResp.status : 'unknown';
  if (!VALID_PROMPT_STATUSES.has(acceptedStatus)) {
    throw new KapError(
      'KAP_PROMPT_REJECTED',
      `KAP session ${sid} did not accept the prompt (status=${acceptedStatus}).`,
      { meta: { sessionId: sid, promptId, status: acceptedStatus } },
    );
  }

  recordSessionTarget(sid, slot);
  const out = {
    sessionId: sid,
    targetLabel: slot.targetLabel,
    title: (session && session.title) || '',
    cwd: verifiedCwd,
    ...(session && session.workspace_root ? { workspaceRoot: session.workspace_root } : {}),
    workspaceVerified: true,
    permissionModeRequested: requestedMode,
    permissionMode: actualMode || requestedMode,
    permissionVerified: Boolean(actualMode),
    ...(chosenModel ? { model: chosenModel } : {}),
    promptId,
    waited: false,
    state: acceptedStatus,
  };

  if (wait) {
    const waitBudget = Math.max(1000, Math.min(600_000, Number(timeoutMs) || 120_000));
    const waited = await waitForMainTurn(sid, { timeoutMs: waitBudget, promptId, onProgress, signal, slot });
    out.waited = true;
    out.state = waited.state;
    if (waited.state === 'pending') {
      out.pending = summarizePending(waited.pending);
    } else if (waited.state === 'timeout') {
      out.note = 'Wait deadline reached while Kimi is still running; the session was NOT cancelled.';
    } else if (waited.state === 'wait-unknown') {
      out.note = 'Wait lost connection while checking turn state; the Kimi session was NOT cancelled.';
    } else if (waited.state === 'wait-unconfirmed') {
      out.note = 'Session became idle before this prompt appeared in turns; verify with kimi_status.';
    } else if (waited.state === 'wait-cancelled') {
      out.note = 'Waiting was cancelled; the Kimi session was NOT cancelled.';
    } else if ((waited.state === 'idle' || waited.state === 'background') && waited.summary) {
      out.reply = waited.summary.reply;
      out.replyTruncated = waited.summary.replyTruncated;
      out.outcome = waited.summary.outcome;
    }
  }
  return out;
}

async function kapSend({ sessionId, text, wait, timeoutMs, onProgress, signal } = {}) {
  const sid = String(sessionId || '').trim();
  if (!sid) throw new KapError('KAP_INVALID_PARAMS', 'Parameter `sessionId` is required.');
  const prompt = String(text || '').trim();
  if (!prompt) throw new KapError('KAP_INVALID_PARAMS', '`text` is required and cannot be empty.');
  const slot = getSlot(resolveConfiguredTarget());
  assertSessionTargetBoundForMutation(sid, slot);
  const promptId = `cindy-send-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const promptResp = await callKap(
    `/api/v1/sessions/${enc(sid)}/prompts`,
    {
      method: 'POST',
      body: { prompt_id: promptId, content: [{ type: 'text', text: prompt }] },
      signal,
      meta: { sessionId: sid, promptId },
    },
    { autoStart: true, slot },
  );
  const acceptedStatus = promptResp && typeof promptResp.status === 'string' ? promptResp.status : 'unknown';
  if (!VALID_PROMPT_STATUSES.has(acceptedStatus)) {
    throw new KapError(
      'KAP_PROMPT_REJECTED',
      `KAP session ${sid} did not accept the prompt (status=${acceptedStatus}).`,
      { meta: { sessionId: sid, promptId, status: acceptedStatus } },
    );
  }
  const out = { sessionId: sid, targetLabel: slot.targetLabel, promptId, waited: false, state: acceptedStatus };
  if (wait) {
    const waitBudget = Math.max(1000, Math.min(600_000, Number(timeoutMs) || 120_000));
    const waited = await waitForMainTurn(sid, { timeoutMs: waitBudget, promptId, onProgress, signal, slot });
    out.waited = true;
    out.state = waited.state;
    if (waited.state === 'pending') {
      out.pending = summarizePending(waited.pending);
    } else if (waited.state === 'timeout') {
      out.note = 'Wait deadline reached while Kimi is still running; the session was NOT cancelled.';
    } else if (waited.state === 'wait-unknown') {
      out.note = 'Wait lost connection while checking turn state; the Kimi session was NOT cancelled.';
    } else if (waited.state === 'wait-unconfirmed') {
      out.note = 'Session became idle before this prompt appeared in turns; verify with kimi_status.';
    } else if (waited.state === 'wait-cancelled') {
      out.note = 'Waiting was cancelled; the Kimi session was NOT cancelled.';
    } else if ((waited.state === 'idle' || waited.state === 'background') && waited.summary) {
      out.reply = waited.summary.reply;
      out.replyTruncated = waited.summary.replyTruncated;
      out.outcome = waited.summary.outcome;
    }
  }
  return out;
}

async function kapSteer({ sessionId, text, signal } = {}) {
  const sid = String(sessionId || '').trim();
  if (!sid) throw new KapError('KAP_INVALID_PARAMS', 'Parameter `sessionId` is required.');
  const prompt = String(text || '').trim();
  if (!prompt) throw new KapError('KAP_INVALID_PARAMS', '`text` is required and cannot be empty.');
  const slot = getSlot(resolveConfiguredTarget());
  assertSessionTargetBoundForMutation(sid, slot);
  const promptId = `cindy-steer-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  await callKap(
    `/api/v1/sessions/${enc(sid)}/steer`,
    {
      method: 'POST',
      body: { prompt_id: promptId, content: [{ type: 'text', text: prompt }] },
      signal,
      meta: { sessionId: sid, promptId },
    },
    { autoStart: false, slot },
  );
  return { sessionId: sid, targetLabel: slot.targetLabel, promptId, state: 'steered' };
}

async function kapApprove({ sessionId, interactionId, decision, scope, feedback, signal } = {}) {
  const sid = String(sessionId || '').trim();
  const iid = String(interactionId || '').trim();
  if (!sid || !iid) {
    throw new KapError('KAP_INVALID_PARAMS', 'Both `sessionId` and `interactionId` are required for approval.');
  }
  const slot = getSlot(resolveConfiguredTarget());
  assertSessionTargetBoundForMutation(sid, slot);
  const dec = String(decision || '').trim();
  if (!VALID_DECISIONS.has(dec)) {
    throw new KapError('KAP_INVALID_PARAMS', '`decision` must be one of: approved, rejected, cancelled.');
  }
  const effScope = scope === undefined || scope === '' ? 'single' : String(scope).trim();
  if (!VALID_SCOPES.has(effScope)) {
    throw new KapError('KAP_INVALID_PARAMS', '`scope` must be one of: single, session.');
  }
  if (effScope === 'session' && dec !== 'approved') {
    throw new KapError('KAP_INVALID_PARAMS', '`scope: "session"` is only valid when `decision` is "approved".');
  }
  if (signal && signal.aborted) {
    throw new KapError('KAP_CANCELLED', 'Approval request was cancelled before preflight.', { meta: { sessionId: sid, interactionId: iid } });
  }

  const listData = await callKap(`/api/v1/sessions/${enc(sid)}/interactions`, { signal }, { autoStart: false, slot });
  if (signal && signal.aborted) {
    throw new KapError('KAP_CANCELLED', 'Approval request was cancelled before sending decision.', { meta: { sessionId: sid, interactionId: iid } });
  }
  const items = Array.isArray(listData && listData.items) ? listData.items : [];
  const target = items.find((it) => it && (it.interaction_id === iid || it.id === iid));
  if (!target) {
    throw new KapError(
      'KAP_INTERACTION_EXPIRED',
      `Interaction ${iid} is not pending on session ${sid}. Refresh session status first.`,
      { expired: true },
    );
  }
  if (target.kind !== 'approval') {
    throw new KapError(
      'KAP_INVALID_PARAMS',
      `Interaction ${iid} has kind "${target.kind}", not "approval". Refusing to send an approval decision.`,
    );
  }

  const body = { kind: 'approval', decision: dec };
  if (dec === 'approved' && effScope === 'session') body.scope = 'session';
  if (feedback && String(feedback).trim()) body.feedback = String(feedback).trim().slice(0, 500);

  const resp = await callKap(
    `/api/v1/sessions/${enc(sid)}/interactions/${enc(iid)}`,
    { method: 'POST', body, signal, meta: { sessionId: sid, interactionId: iid } },
    { autoStart: false, slot },
  );
  const req = target.request || {};
  return {
    sessionId: sid,
    targetLabel: slot.targetLabel,
    interactionId: iid,
    decision: dec,
    scope: effScope,
    outcome: (resp && resp.outcome) || dec,
    ...(resp && resp.ended_at ? { endedAt: resp.ended_at } : {}),
    targetTool: req.tool_name ? redactText(req.tool_name, 120) : '',
    targetAction: req.action ? redactText(req.action, 200) : '',
    ok: true,
  };
}

async function kapCancel({ sessionId, includeBackground = false, signal } = {}) {
  const sid = String(sessionId || '').trim();
  if (!sid) throw new KapError('KAP_INVALID_PARAMS', 'Parameter `sessionId` is required.');
  const slot = getSlot(resolveConfiguredTarget());
  assertSessionTargetBoundForMutation(sid, slot);
  if (signal && signal.aborted) {
    throw new KapError('KAP_CANCELLED', 'Cancel request was cancelled before dispatch.', { meta: { sessionId: sid } });
  }
  await callKap(
    `/api/v1/sessions/${enc(sid)}:cancel`,
    { method: 'POST', body: { include_background: Boolean(includeBackground) }, signal, meta: { sessionId: sid } },
    { autoStart: false, slot },
  );
  return { sessionId: sid, targetLabel: slot.targetLabel, includeBackground: Boolean(includeBackground), cancelled: true };
}

function validateEphemeralReadyLine(rawLine) {
  if (typeof rawLine !== 'string' || !rawLine.trim()) return null;
  let obj;
  try {
    obj = JSON.parse(rawLine.trim());
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  if (typeof obj.origin !== 'string' || typeof obj.token !== 'string') return null;
  if (Object.prototype.hasOwnProperty.call(obj, 'kimi_agent_protocol_version')) {
    if (typeof obj.kimi_agent_protocol_version !== 'string' || !obj.kimi_agent_protocol_version.startsWith('1.')) {
      return null;
    }
  }
  const rawOrigin = obj.origin.trim();
  const rawToken = obj.token.trim();
  // eslint-disable-next-line no-control-regex
  if (!rawToken || rawToken.length > 512 || /[\u0000-\u001f\u007f]/.test(rawToken)) return null;
  // Require canonical numeric loopback origin syntax without host normalization surprises.
  const m = /^http:\/\/(127\.0\.0\.1|\[::1\]):([0-9]{1,5})\/?$/.exec(rawOrigin);
  if (!m) return null;
  const host = m[1];
  const port = Number(m[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { origin: `http://${host}:${port}`, token: rawToken };
}

async function shutdownOwnedTempServer(rec, opts = {}) {
  const forceFast = Boolean(opts && opts.forceFast);
  const childAlive = () => Boolean(rec.child && rec.child.exitCode === null && rec.child.signalCode === null);
  if (forceFast && childAlive() && !rec.fastKillIssued) {
    rec.fastKillIssued = true;
    killTree(rec.child, { force: true, detachedGroup: rec.detachedGroup });
  }
  if (rec.cleanupPromise) return rec.cleanupPromise;
  rec.cleanupPromise = (async () => {
    try {
      // Only send Bearer /shutdown when healthz passed, child is still alive, and we were not asked to skip HTTP shutdown.
      const allowHttpShutdown = Boolean(
        !forceFast
        && !rec.skipHttpShutdown
        && rec.healthy
        && rec.origin
        && rec.token
        && childAlive(),
      );
      if (allowHttpShutdown) {
        await fetch(`${rec.origin}/api/v1/shutdown`, {
          method: 'POST',
          headers: { authorization: `Bearer ${rec.token}` },
          redirect: 'error',
          signal: AbortSignal.timeout(TEMP_SHUTDOWN_TIMEOUT_MS),
        }).catch(() => {});
      } else if (childAlive() && !rec.fastKillIssued) {
        rec.fastKillIssued = true;
        killTree(rec.child, { force: true, detachedGroup: rec.detachedGroup });
      }
      if (childAlive()) {
        await new Promise((resolveExit) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(grace);
            clearTimeout(hard);
            resolveExit();
          };
          const grace = setTimeout(() => {
            if (childAlive()) {
              killTree(rec.child, { force: true, detachedGroup: rec.detachedGroup });
            }
          }, allowHttpShutdown ? 600 : 100);
          const hard = setTimeout(finish, allowHttpShutdown ? 1600 : 1200);
          rec.child.once('exit', finish);
          rec.child.once('close', finish);
        });
      }
    } finally {
      if (!childAlive()) {
        activeTempProbes.delete(rec);
        if (rec.tempCwd) {
          try { fs.rmSync(rec.tempCwd, { recursive: true, force: true }); } catch { /* best effort */ }
        }
        if (typeof rec.onExited === 'function') {
          const fn = rec.onExited;
          rec.onExited = null;
          fn();
        }
      } else if (rec.child && !rec.exitCleanupAttached) {
        rec.exitCleanupAttached = true;
        const onLateExit = () => {
          activeTempProbes.delete(rec);
          if (rec.tempCwd) {
            try { fs.rmSync(rec.tempCwd, { recursive: true, force: true }); } catch { /* best effort */ }
          }
          if (typeof rec.onExited === 'function') {
            const fn = rec.onExited;
            rec.onExited = null;
            fn();
          }
        };
        rec.child.once('exit', onLateExit);
        rec.child.once('close', onLateExit);
      }
    }
  })();
  return rec.cleanupPromise;
}

function drainTempProbeQueue() {
  if (tempProbeShutdownActive) return;
  let i = 0;
  while (runningTempProbeCount < MAX_CONCURRENT_TEMP_PROBES && i < tempProbeQueue.length) {
    const entry = tempProbeQueue[i];
    if (entry.cancelled || entry.invalidated || entry.finished) {
      tempProbeQueue.splice(i, 1);
      continue;
    }
    // Leave same-slot entries queued without consuming a global permit while prior child exits.
    if (entry.slot && entry.slot.drainingTempProbe) {
      i += 1;
      continue;
    }
    tempProbeQueue.splice(i, 1);
    runningTempProbeCount += 1;
    entry.start();
  }
}

async function runEphemeralProbe(slot, internalSignal, taskEpoch, taskStamp, onPermitReleased) {
  let released = false;
  const releaseOnce = () => {
    if (released) return;
    released = true;
    if (typeof onPermitReleased === 'function') onPermitReleased();
  };
  const isStale = () => {
    const liveStamp = readCredentialStamp(getSlotEnv(slot));
    // kimi web --json auto-refreshes expiring OAuth tokens in place (updating mtime).
    // Only treat deletion or explicit invalidateAccountEpoch() as stale here; cross-account
    // swaps while the file remains present are caught by the pre/post userinfo fingerprint bracket.
    if (liveStamp === '' && taskStamp !== '') {
      slot.lastCredStamp = '';
      bumpAccountEpoch(slot);
      slot.authRejected = false;
    }
    return internalSignal.aborted
      || taskEpoch !== slot.accountEpoch
      || (liveStamp === '' && taskStamp !== '');
  };
  const startGen = slot.stateGeneration;
  let child = null;
  let rec = {
    child: null,
    origin: null,
    token: null,
    healthy: false,
    skipHttpShutdown: false,
    fastKillIssued: false,
    detachedGroup: process.platform !== 'win32',
    tempCwd: null,
    cleanupPromise: null,
    onExited: releaseOnce,
  };
  try {
    const cliPath = resolveKimi();
    if (!cliPath) {
      return { ok: false, errorKind: 'unsupported', authRejected: false, account: null, usage: null };
    }
    if (isStale()) {
      return { ok: false, errorKind: 'cancelled', authRejected: false, account: null, usage: null };
    }
    const detachedGroup = rec.detachedGroup;
    const tempCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-kimi-iso-probe-'));
    rec.tempCwd = tempCwd;
    child = spawnKimi(
      cliPath,
      ['web', '--host', '127.0.0.1', '--port', '0', '--no-open', '--json', '--log-level', 'error'],
      {
        cwd: tempCwd,
        env: getSlotEnv(slot) || process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: detachedGroup,
      },
    );
    rec.child = child;
    activeTempProbes.add(rec);

    const ready = await new Promise((resolve, reject) => {
      let settled = false;
      let buf = '';
      let seenBytes = 0;
      const done = (err, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        internalSignal.removeEventListener('abort', onAbort);
        child.stdout.removeListener('data', onData);
        if (err) reject(err);
        else resolve(val);
      };
      const onAbort = () => done(Object.assign(new Error('cancelled'), { errorKind: 'cancelled' }));
      const onData = (chunk) => {
        seenBytes += chunk.length;
        if (seenBytes > TEMP_READY_MAX_BYTES) {
          done(Object.assign(new Error('ready-too-large'), { errorKind: 'unsupported' }));
          return;
        }
        buf += chunk.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          const valid = validateEphemeralReadyLine(line);
          if (!valid) {
            done(Object.assign(new Error('invalid-ready-json'), { errorKind: 'unsupported' }));
            return;
          }
          done(null, valid);
          return;
        }
      };
      const timer = setTimeout(() => done(Object.assign(new Error('ready-timeout'), { errorKind: 'timeout' })), 8000);
      timer.unref?.();
      internalSignal.addEventListener('abort', onAbort, { once: true });
      child.stdout.on('data', onData);
      child.once('error', () => done(Object.assign(new Error('spawn-failed'), { errorKind: 'unavailable' })));
      child.once('exit', () => done(Object.assign(new Error('early-exit'), { errorKind: 'unsupported' })));
    });
    rec.origin = ready.origin;
    rec.token = ready.token;

    if (isStale() || !child.pid || child.exitCode !== null || child.signalCode !== null) {
      rec.skipHttpShutdown = true;
      return { ok: false, errorKind: isStale() ? 'cancelled' : 'unavailable', authRejected: false, account: null, usage: null };
    }

    // Unauthenticated health check before sending the ephemeral Bearer token.
    const healthy = await probeHealth(ready.origin, child.pid, 2000, internalSignal);
    if (!healthy) {
      rec.skipHttpShutdown = true;
      return { ok: false, errorKind: internalSignal.aborted ? 'cancelled' : 'unavailable', authRejected: false, account: null, usage: null };
    }
    rec.healthy = true;
    if (isStale()) {
      return { ok: false, errorKind: 'cancelled', authRejected: false, account: null, usage: null };
    }

    const tempApi = new KapApi({ origin: ready.origin, token: ready.token, pid: child.pid });
    const preUser = await tempApi.get('/api/v1/oauth/userinfo', { timeoutMs: 8000, signal: internalSignal });
    if (isStale() || startGen !== slot.stateGeneration) {
      return { ok: false, errorKind: 'cancelled', authRejected: false, account: null, usage: null };
    }
    const rawPre = sanitizeAccount(preUser && preUser.userInfo);
    const preAcct = rawPre && rawPre.fingerprint ? rawPre : null;

    let rawUsage = null;
    try {
      rawUsage = await tempApi.get('/api/v1/oauth/usage', { timeoutMs: 8000, signal: internalSignal });
    } catch (uErr) {
      if (isStale()) {
        return { ok: false, errorKind: 'cancelled', authRejected: false, account: null, usage: null };
      }
      if (uErr instanceof KapError && uErr.errorCode === 'KAP_AUTH_FAILED') {
        slot.authRejected = true;
        clearCachesAndBumpGeneration(slot);
        return { ok: false, errorKind: 'auth-failed', authRejected: true, account: { state: 'signed-out' }, usage: null };
      }
      rawUsage = null;
    }

    if (preAcct) {
      const postUser = await tempApi.get('/api/v1/oauth/userinfo', { timeoutMs: 6000, signal: internalSignal });
      if (isStale() || startGen !== slot.stateGeneration) {
        return { ok: false, errorKind: 'cancelled', authRejected: false, account: null, usage: null };
      }
      const rawPost = sanitizeAccount(postUser && postUser.userInfo);
      const postAcct = rawPost && rawPost.fingerprint ? rawPost : null;
      if (!postAcct || postAcct.fingerprint !== preAcct.fingerprint) {
        clearCachesAndBumpGeneration(slot);
        return { ok: false, errorKind: 'account-changed', authRejected: false, account: null, usage: null };
      }
      if (isStale()) {
        return { ok: false, errorKind: 'cancelled', authRejected: false, account: null, usage: null };
      }
      const committed = commitAccount(postAcct, slot);
      // Capture the stamp right when post-userinfo verified identity continuity.
      // Any later stamp change (e.g. swap during /shutdown) must NOT be stamped onto this result.
      const verifiedStamp = readCredentialStamp(getSlotEnv(slot));
      if (verifiedStamp) slot.lastCredStamp = verifiedStamp;
      const windows = rawUsage ? toCindyWindows(rawUsage) : [];
      const snap = windows.length ? { updatedAt: Date.now(), windows } : null;
      if (snap) {
        slot.usageCache = snap;
        slot.usageCacheAt = snap.updatedAt;
        slot.usageCacheOwnerFp = committed.fingerprint;
        slot.lastRawUsage = rawUsage;
        slot.lastRawUsageAt = snap.updatedAt;
        slot.lastRawUsageOwnerFp = committed.fingerprint;
      } else {
        if (slot.usageCacheOwnerFp === committed.fingerprint) {
          slot.usageCache = null;
          slot.usageCacheAt = 0;
          slot.usageCacheOwnerFp = '';
        }
        if (slot.lastRawUsageOwnerFp === committed.fingerprint) {
          slot.lastRawUsage = null;
          slot.lastRawUsageAt = 0;
          slot.lastRawUsageOwnerFp = '';
        }
      }
      return {
        ok: true,
        errorKind: null,
        authRejected: false,
        account: formatPublicAccount(committed),
        usage: snap,
        verifiedStamp,
      };
    }

    // Missing/empty userId: never attribute or cache quota under an unverified name.
    if (isStale()) {
      return { ok: false, errorKind: 'cancelled', authRejected: false, account: null, usage: null };
    }
    commitAccount(null, slot);
    const windows = rawUsage ? toCindyWindows(rawUsage) : [];
    return {
      ok: true,
      errorKind: null,
      authRejected: false,
      account: { state: 'unknown' },
      usage: windows.length ? { updatedAt: Date.now(), windows } : null,
    };
  } catch (err) {
    if (isStale()) {
      return { ok: false, errorKind: 'cancelled', authRejected: false, account: null, usage: null };
    }
    if (err instanceof KapError && err.errorCode === 'KAP_AUTH_FAILED') {
      slot.authRejected = true;
      clearCachesAndBumpGeneration(slot);
      return { ok: false, errorKind: 'auth-failed', authRejected: true, account: { state: 'signed-out' }, usage: null };
    }
    const kind = (err && err.errorKind) || (internalSignal.aborted ? 'cancelled' : 'unavailable');
    return { ok: false, errorKind: kind, authRejected: false, account: null, usage: null };
  } finally {
    await shutdownOwnedTempServer(rec, { forceFast: tempProbeShutdownActive || !rec.healthy });
    if (!rec.child || rec.child.exitCode !== null || rec.child.signalCode !== null) {
      releaseOnce();
    }
  }
}

function probeIsolatedKap({ accountDir, signal } = {}) {
  const slot = getSlot(accountDir);
  syncCredentialStamp(slot);
  if (signal && signal.aborted) {
    return Promise.resolve({ ok: false, errorKind: 'cancelled', authRejected: false, account: null, usage: null });
  }
  const taskEpoch = slot.accountEpoch;
  const taskStamp = slot.lastCredStamp;
  let entry = slot.tempProbeEntry;
  if (entry && (entry.invalidated || entry.cancelled || entry.finished || entry.accountEpoch !== taskEpoch || (entry.credStamp !== taskStamp && taskStamp === ''))) {
    entry = null;
  }
  if (!entry) {
    const internalCtrl = new AbortController();
    const waiters = new Set();
    let resolveDone = null;
    const donePromise = new Promise((r) => { resolveDone = r; });
    const drainBeforeStart = slot.drainingTempProbe;
    const deadlineTimer = setTimeout(() => {
      if (entry.finished) return;
      if (!entry.started) {
        entry.forceCancel('timeout');
      } else {
        internalCtrl.abort();
      }
    }, TEMP_PROBE_TIMEOUT_MS);
    deadlineTimer.unref?.();

    const settleAll = (res) => {
      if (entry.finished) return;
      entry.finished = true;
      clearTimeout(deadlineTimer);
      if (slot.tempProbeEntry === entry) slot.tempProbeEntry = null;
      for (const w of [...waiters]) {
        waiters.delete(w);
        w.cleanup();
        w.resolve(res);
      }
      if (resolveDone) resolveDone();
    };

    entry = {
      slot,
      waiters,
      started: false,
      finished: false,
      cancelled: false,
      invalidated: false,
      accountEpoch: taskEpoch,
      credStamp: taskStamp,
      internalCtrl,
      donePromise,
      forceCancel: (errorKind = 'cancelled', forceSettle = false) => {
        entry.cancelled = true;
        entry.invalidated = true;
        if (slot.tempProbeEntry === entry) slot.tempProbeEntry = null;
        if (!entry.started) {
          const idx = tempProbeQueue.indexOf(entry);
          if (idx !== -1) tempProbeQueue.splice(idx, 1);
          settleAll({ ok: false, errorKind, authRejected: false, account: null, usage: null });
        } else {
          internalCtrl.abort();
          if (forceSettle) {
            settleAll({ ok: false, errorKind, authRejected: false, account: null, usage: null });
          }
        }
      },
      cancelIfEmpty: () => {
        if (waiters.size > 0 || entry.finished) return;
        entry.forceCancel('cancelled');
      },
      start: () => {
        if (entry.cancelled || entry.invalidated || entry.finished) {
          runningTempProbeCount = Math.max(0, runningTempProbeCount - 1);
          settleAll({ ok: false, errorKind: 'cancelled', authRejected: false, account: null, usage: null });
          drainTempProbeQueue();
          return;
        }
        entry.started = true;
        let resolvePermit = null;
        const permitPromise = new Promise((r) => { resolvePermit = r; });
        let permitReleased = false;
        // Record drainingTempProbe BEFORE invoking the async body so synchronous release cannot be overwritten.
        slot.drainingTempProbe = permitPromise;
        const releasePermit = () => {
          if (permitReleased) return;
          permitReleased = true;
          runningTempProbeCount = Math.max(0, runningTempProbeCount - 1);
          if (slot.drainingTempProbe === permitPromise) slot.drainingTempProbe = null;
          if (resolvePermit) resolvePermit();
          drainTempProbeQueue();
        };
        const runPromise = (async () => {
          if (drainBeforeStart) {
            await drainBeforeStart.catch(() => {});
          }
          if (!readConfig().isolatedAccountProbeEnabled) {
            releasePermit();
            return { ok: false, errorKind: 'isolation-disabled', authRejected: false, account: null, usage: null };
          }
          if (entry.cancelled || entry.invalidated || slot.spawnInflight || taskEpoch !== slot.accountEpoch || (readCredentialStamp(getSlotEnv(slot)) === '' && taskStamp !== '')) {
            syncCredentialStamp(slot);
            releasePermit();
            return { ok: false, errorKind: slot.spawnInflight ? 'retry-after-spawn' : 'cancelled', authRejected: false, account: null, usage: null };
          }
          return runEphemeralProbe(slot, internalCtrl.signal, taskEpoch, taskStamp, releasePermit);
        })()
          .catch(() => {
            releasePermit();
            return { ok: false, errorKind: 'unavailable', authRejected: false, account: null, usage: null };
          })
          .then((res) => {
            // First reject stale/explicitly invalidated epochs without mutating the newer slot.
            if (entry.invalidated || taskEpoch !== slot.accountEpoch) {
              settleAll({ ok: false, errorKind: 'cancelled', authRejected: false, account: null, usage: null });
              return;
            }
            const liveStamp = readCredentialStamp(getSlotEnv(slot));
            const expectedStamp = (res && typeof res.verifiedStamp === 'string' && res.verifiedStamp) || taskStamp;
            const changedAfterVerify = res && res.ok && expectedStamp !== liveStamp;
            const deletedMidProbe = liveStamp === '' && taskStamp !== '';
            if (changedAfterVerify || deletedMidProbe) {
              slot.lastCredStamp = liveStamp;
              bumpAccountEpoch(slot);
              if (!liveStamp) slot.authRejected = false;
              settleAll({ ok: false, errorKind: 'cancelled', authRejected: false, account: null, usage: null });
              return;
            }
            // Strip internal verifiedStamp before exposing result to callers.
            const publicRes = res && Object.prototype.hasOwnProperty.call(res, 'verifiedStamp')
              ? { ok: res.ok, errorKind: res.errorKind, authRejected: res.authRejected, account: res.account, usage: res.usage }
              : res;
            // Settle callers on bounded cleanup completion; permit & drainingTempProbe remain held
            // until the owned OS child actually emits exit/close (releasePermit).
            settleAll(publicRes);
          });
        void runPromise;
      },
    };
    slot.tempProbeEntry = entry;
    tempProbeQueue.push(entry);
    drainTempProbeQueue();
  }

  return new Promise((resolve) => {
    let done = false;
    const waiter = {
      resolve: (r) => { if (!done) { done = true; resolve(r); } },
      cleanup: () => {
        if (signal) signal.removeEventListener('abort', onAbort);
      },
    };
    const onAbort = () => {
      if (!entry.waiters.has(waiter)) return;
      entry.waiters.delete(waiter);
      waiter.cleanup();
      waiter.resolve({ ok: false, errorKind: 'cancelled', authRejected: false, account: null, usage: null });
      entry.cancelIfEmpty();
    };
    entry.waiters.add(waiter);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function readIsolatedUsageWithOwner({ accountDir, force = false, signal } = {}) {
  const slot = getSlot(accountDir);
  return withSlotOp(slot, async () => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      syncCredentialStamp(slot);
      if (slot.spawnInflight) await slot.spawnInflight.catch(() => {});
      // Always check already-running borrowed persistent KAP first (even if credentials absent).
      const borrowed = await discoverOnly(slot);
      // Re-sync credential stamp AFTER discovery await so external credential replacement
      // during offline discovery can never hit a stale TTL cache entry.
      syncCredentialStamp(slot);
      if (borrowed.api) {
        return readCindyUsageWithOwner({ passive: true, force, verifyOwner: true, accountDir: slot.dir || undefined, signal });
      }
      if (!credentialFileExists(getSlotEnv(slot))) {
        return { usage: null, authRejected: false, account: { state: 'signed-out' }, errorKind: 'signed-out' };
      }
      if (!readConfig().isolatedAccountProbeEnabled) {
        return { usage: null, authRejected: false, account: { state: 'unknown' }, errorKind: 'isolation-disabled' };
      }
      if (!force && !slot.authRejected && slot.usageCache && slot.usageCacheOwnerFp && slot.lastAccount && slot.lastAccount.fingerprint === slot.usageCacheOwnerFp) {
        if (Date.now() - slot.usageCacheAt < PASSIVE_USAGE_TTL_MS) {
          return { usage: slot.usageCache, authRejected: false, account: formatPublicAccount(slot.lastAccount) };
        }
      }
      // Re-check synchronously before registering an ephemeral probe so ensureApi and probe never dual-spawn.
      if (slot.spawnInflight && attempt === 0) continue;
      const probed = await probeIsolatedKap({ accountDir: slot.dir || accountDir, signal });
      if (probed.errorKind === 'retry-after-spawn' && attempt === 0) continue;
      if (probed.authRejected) {
        return { usage: null, authRejected: true, account: { state: 'signed-out' }, errorKind: 'auth-failed' };
      }
      return {
        usage: probed.ok ? probed.usage : null,
        authRejected: false,
        account: probed.account || { state: 'unknown' },
        ...(probed.errorKind ? { errorKind: probed.errorKind } : {}),
      };
    }
    return { usage: null, authRejected: false, account: { state: 'unknown' }, errorKind: 'unavailable' };
  });
}

async function readIsolatedUsage(opts) {
  const res = await readIsolatedUsageWithOwner(opts);
  // Host `usage` API cannot carry `state: 'unknown'`, so never return unattributed quota.
  if (!res || !res.account || res.account.state !== 'signed-in' || !res.account.fingerprint) {
    return null;
  }
  return res.usage;
}

async function readIsolatedAccountStatus({ accountDir, signal, onVerifiedGuard } = {}) {
  const slot = getSlot(accountDir);
  return withSlotOp(slot, async () => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      syncCredentialStamp(slot);
      if (slot.spawnInflight) await slot.spawnInflight.catch(() => {});
      // Borrowed persistent KAP takes priority even if credentials aren't on disk.
      const borrowed = await discoverOnly(slot);
      syncCredentialStamp(slot);
      if (borrowed.api) {
        const startGen = slot.stateGeneration;
        const startEpoch = slot.accountEpoch;
        const startKey = slot.activeInstanceKey;
        const startStamp = readCredentialStamp(getSlotEnv(slot));
        try {
          const data = await borrowed.api.get('/api/v1/oauth/userinfo', { timeoutMs: 8000, signal });
          if (startGen !== slot.stateGeneration || startEpoch !== slot.accountEpoch || startKey !== slot.activeInstanceKey) {
            return { status: null, errorKind: 'cancelled' };
          }
          const endStamp = readCredentialStamp(getSlotEnv(slot));
          if (endStamp !== startStamp) {
            slot.lastCredStamp = endStamp;
            bumpAccountEpoch(slot);
            if (!endStamp) slot.authRejected = false;
            if (attempt === 0) continue;
            return { status: null, errorKind: 'cancelled' };
          }
          const rawAcct = sanitizeAccount(data && data.userInfo);
          const acct = rawAcct && rawAcct.fingerprint ? commitAccount(rawAcct, slot) : commitAccount(null, slot);
          if (acct) {
            if (typeof onVerifiedGuard === 'function') {
              const guard = captureGuardForSlot(slot, acct.fingerprint, startStamp);
              if (!guard) return { status: null, errorKind: 'cancelled' };
              onVerifiedGuard(guard);
            }
            return { status: formatPublicAccount(acct), errorKind: null };
          }
          return { status: null, errorKind: 'missing-user-id' };
        } catch (err) {
          if (startGen !== slot.stateGeneration || startEpoch !== slot.accountEpoch || startKey !== slot.activeInstanceKey) {
            return { status: null, errorKind: 'cancelled' };
          }
          if (err instanceof KapError && err.errorCode === 'KAP_AUTH_FAILED') {
            invalidateConnection({ authRejected: true }, slot);
            return { status: { state: 'signed-out' }, errorKind: 'auth-failed' };
          }
          if (err instanceof KapError && err.errorCode === 'KAP_CANCELLED') {
            return { status: null, errorKind: 'cancelled' };
          }
          return { status: null, errorKind: 'unavailable' };
        }
      }
      if (!credentialFileExists(getSlotEnv(slot))) {
        return { status: { state: 'signed-out' }, errorKind: 'signed-out' };
      }
      if (!readConfig().isolatedAccountProbeEnabled) {
        return { status: null, errorKind: 'isolation-disabled' };
      }
      if (slot.spawnInflight && attempt === 0) continue;
      const probed = await probeIsolatedKap({ accountDir: slot.dir || accountDir, signal });
      if (probed.errorKind === 'retry-after-spawn' && attempt === 0) continue;
      if (probed.authRejected) {
        return { status: { state: 'signed-out' }, errorKind: 'auth-failed' };
      }
      if (probed.ok && probed.account && probed.account.state === 'signed-in') {
        const guard = captureGuardForSlot(slot, probed.account.fingerprint);
        if (!guard) {
          return { status: null, errorKind: 'cancelled' };
        }
        if (typeof onVerifiedGuard === 'function') {
          onVerifiedGuard(guard);
        } else {
          guard.release();
        }
        return { status: probed.account, errorKind: null };
      }
      return { status: null, errorKind: probed.errorKind || 'unavailable' };
    }
    return { status: null, errorKind: 'unavailable' };
  });
}

async function shutdownActiveTempProbes(timeoutMs = 2000) {
  tempProbeShutdownActive = true;
  try {
    while (tempProbeQueue.length) {
      const entry = tempProbeQueue.shift();
      entry.forceCancel('cancelled');
    }
    for (const s of slots.values()) {
      if (s.tempProbeEntry) {
        if (!s.tempProbeEntry.started) {
          s.tempProbeEntry.forceCancel('cancelled');
        } else {
          s.tempProbeEntry.invalidated = true;
          s.tempProbeEntry.internalCtrl.abort();
        }
      }
    }
    const pending = [...activeTempProbes].map((rec) => shutdownOwnedTempServer(rec, { forceFast: true }));
    if (!pending.length) return;
    let timer = null;
    await Promise.race([
      Promise.allSettled(pending).finally(() => { if (timer) clearTimeout(timer); }),
      new Promise((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
    // Ensure no waiter hangs even if a running child refused to exit before timeoutMs.
    for (const s of slots.values()) {
      if (s.tempProbeEntry) s.tempProbeEntry.forceCancel('cancelled', true);
    }
  } finally {
    tempProbeShutdownActive = false;
  }
}

async function probeTargetOnline({ accountDir } = {}) {
  const slot = accountDir !== undefined ? getSlot(accountDir) : defaultSlot();
  const inst = await discover({ env: getSlotEnv(slot), timeoutMs: 1500, totalBudgetMs: 2500 });
  return {
    kapTargetOnline: Boolean(inst),
    kapTargetLabel: slot.targetLabel,
    kapAccountDirInvalid: false,
  };
}

module.exports = {
  KapError,
  KapApi,
  normalizeNumericLoopback,
  normalizeModelId,
  readInstances,
  discover,
  probeTargetOnline,
  probeHealth,
  toCindyWindows,
  derivePressureAndSuggestions,
  readCindyUsage,
  readCindyUsageWithOwner,
  readIsolatedUsage,
  readIsolatedUsageWithOwner,
  readIsolatedAccountStatus,
  readAccountStatus,
  getAccountEpoch,
  captureAccountGuard,
  resolveCanonicalAccountDir,
  readCredentialStamp,
  invalidateAccountEpoch,
  shutdownActiveTempProbes,
  kapStatus,
  kapConnect,
  kapUsage,
  kapListSessions,
  kapSessionStatus,
  kapHandoff,
  kapSend,
  kapSteer,
  kapApprove,
  kapCancel,
  _internal: {
    normPath,
    clearCachesAndBumpGeneration,
    findTurnForPrompt,
    waitForMainTurn,
    validateEphemeralReadyLine,
    canonicalizeAccountDir,
    slots,
    sessionTargets,
    activeTempProbes,
    getSlot,
  },
};

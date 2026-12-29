'use strict';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { configFilePath, createIsolatedCwd, resolveAgy, spawnAgy, SESSION_SETTINGS, killTree } = require('./resolve-agy.js');
const { accountDirProblem, hasVerifiedIsolatedSignIn } = require('./agy-account-dir.js');
const { readStatusLine } = require('./agy-status-line.js');

const { listModels, readModelSession, rememberModelSession } = require('./agy-models.js');

const NAMED_PERIODS = { hourly: 60, daily: 1440, weekly: 10080 };
const PERIOD_UNITS = {
  m: 1, min: 1, mins: 1, minute: 1, minutes: 1,
  h: 60, hr: 60, hrs: 60, hour: 60, hours: 60,
  d: 1440, day: 1440, days: 1440,
  w: 10080, wk: 10080, week: 10080, weeks: 10080,
};
/** Cindy accepts window lengths up to a leap year. */
const MAX_WINDOW_MINUTES = 527040;

/**
 * The length of a quota window from its period as agy reports it (`5h` → 300, `weekly` → 10080), so
 * Cindy can tell which quota resets soonest. Anything else (e.g. `monthly`, whose length varies) has none.
 */
function windowMinutesOf(period) {
  const key = period.trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(NAMED_PERIODS, key)) return NAMED_PERIODS[key];
  const match = /^(\d{1,6})\s*([a-z]+)$/.exec(key);
  const unit = match && Object.prototype.hasOwnProperty.call(PERIOD_UNITS, match[2]) ? PERIOD_UNITS[match[2]] : 0;
  const minutes = unit * (match ? Number(match[1]) : 0);
  return minutes >= 1 && minutes <= MAX_WINDOW_MINUTES ? minutes : undefined;
}

// agy names quota pools by family while ACP supplies the selectable IDs for this account.
const GEMINI_IDS = /^gemini-/i;
const THIRD_PARTY_IDS = /^(?:claude|gpt)-/i;

function familyForGroup(name) {
  if (/^gemini(?: models)?$/i.test(name)) return GEMINI_IDS;
  if (/^claude(?: and |\/)gpt(?: models)?$/i.test(name)) return THIRD_PARTY_IDS;
}

/** agy's /usage command is answered by the CLI itself, outside a model turn. */
function groupsFromReport(report) {
  if (report?.status !== 'SUCCESS' || report.command?.name !== 'usage' || report.num_turns !== 0) return null;
  return report.command.data?.groups;
}

function usageFromReport(report, catalog) {
  return usageFromGroups(groupsFromReport(report), catalog);
}

function usageFromGroups(groups, catalog) {
  if (!Array.isArray(groups)) return null;
  const windows = [];
  for (const group of groups) {
    if (typeof group?.name !== 'string' || !Array.isArray(group.buckets)) continue;
    const family = familyForGroup(group.name.trim());
    const models = [];
    if (family && catalog) {
      for (const model of catalog) {
        const declared = familyForGroup(model.group || '');
        if ((declared ? declared === family : family.test(model.id)) && !/[\x00-\x1f\x7f-\x9f]/.test(model.id)) {
          models.push(model.id);
        }
      }
    }
    for (const bucket of group.buckets) {
      const fraction = bucket?.remaining_fraction;
      if (bucket?.disabled || typeof fraction !== 'number' || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) continue;
      const period = bucket.window || bucket.name;
      if (typeof period !== 'string') continue;
      const label = (group.name + ' · ' + period).trim();
      if (!label || label.length > 120 || /[\x00-\x1f\x7f]/.test(label)) continue;
      const resetsAt = Date.parse(bucket.reset_time);
      const windowMinutes = windowMinutesOf(period);
      windows.push({ label, remainingPercent: Math.round(fraction * 10000) / 100,
        // Omitting models means account-wide. An unmatched family still has a scope.
        ...(family ? { models } : {}),
        ...(Number.isFinite(resetsAt) && resetsAt > 0 ? { resetsAt } : {}),
        ...(windowMinutes ? { windowMinutes } : {}) });
      if (windows.length === 24) break;
    }
    if (windows.length === 24) break;
  }
  return windows.length ? { updatedAt: Date.now(), windows } : null;
}

function usageEnvironment(options) {
  // The Windows updater can open a terminal of its own even when agy is hidden.
  const env = options?.env ?? process.env;
  return (options?.platform ?? process.platform) === 'win32'
    ? { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }
    : env;
}

const VERIFICATION_CONTINUE = 'https://developers.google.com/gemini-code-assist/auth/auth_success_gemini';
const VERIFICATION_URL_RE = /https:\/\/accounts\.google\.com\/v3\/signin\/continue\?[^\s"'<>]+/g;

/**
 * Google's "Verify your account to continue" page, from agy's own `/usage` error report. Only the
 * Google sign-in continuation that returns to Gemini Code Assist is accepted, never another link.
 */
function verificationUrlFromReport(report) {
  if (report?.status !== 'ERROR' || typeof report.error !== 'string' || report.error.length > 8192) return null;
  if (!/verify your account/i.test(report.error)) return null;
  const found = report.error.match(VERIFICATION_URL_RE);
  for (const raw of (found || []).reverse()) {
    if (raw.length > 2048) continue;
    try {
      const url = new URL(raw);
      if (url.origin === 'https://accounts.google.com' && !url.username && !url.password &&
          url.pathname === '/v3/signin/continue' && url.searchParams.get('plt') &&
          url.searchParams.get('continue') === VERIFICATION_CONTINUE) return url.href;
    } catch { /* Unrecognized provider response. */ }
  }
  return null;
}

const PREFLIGHT_TIMEOUT_MS = 8_000;
const USAGE_BACKGROUND_TIMEOUT_MS = 20_000;
const USAGE_PREVIEW_TIMEOUT_MS = 30_000;
const PREFLIGHT_MAX_BYTES = 8 * 1024;
const PREFLIGHT_UNSUPPORTED_RE = /\b(?:unknown|unrecognized)\s+(?:command|subcommand|flag|option)\b|\bflag provided but not defined\b|\binvalid (?:flag|option)\b|\bunexpected\s+argument\s+["']?(?:login|--status)["']?/i;
const PREFLIGHT_AUTH_OR_NETWORK_RE = /\b(?:not signed in|could not verify saved credentials|oauth|authentication|unauthorized|token)\b/i;

const activeUsageCleanups = new Set();
let usageExitRegistered = false;

function registerUsageCleanup(fn) {
  if (!usageExitRegistered) {
    usageExitRegistered = true;
    process.once('exit', () => {
      for (const cleanup of [...activeUsageCleanups]) {
        try { cleanup(); } catch { /* best effort */ }
      }
      activeUsageCleanups.clear();
    });
  }
  activeUsageCleanups.add(fn);
  return () => activeUsageCleanups.delete(fn);
}

/**
 * Verifies saved credentials via `agy login --status` before invoking `agy --print /usage`.
 * Unlike `--print /usage`, `login --status` never launches an interactive browser OAuth flow
 * when oauth2.googleapis.com returns a transient network/proxy EOF or when signed out.
 * Falls back only when an older CLI reports that `login` / `--status` is unsupported.
 */
async function preflightLoginStatus(executable, launchOptions, timeoutMs, signal) {
  if (signal && signal.aborted) return { ok: false, aborted: true };
  if (timeoutMs <= 0) return { ok: false, timedOut: true };
  let child;
  try {
    child = spawnAgy(executable, ['login', '--status'], {
      ...launchOptions,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return { ok: false, reason: 'error' };
  }
  let timedOut = false;
  let aborted = false;
  let output = '';
  const stop = () => killTree(child, 'SIGKILL');
  const unregisterExit = registerUsageCleanup(stop);
  const onAbort = () => { aborted = true; stop(); };
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => { timedOut = true; stop(); }, Math.min(PREFLIGHT_TIMEOUT_MS, timeoutMs));
  try {
    const append = (chunk) => {
      if (output.length < PREFLIGHT_MAX_BYTES) output += chunk.toString('utf8');
    };
    const code = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
      child.stdout?.on('data', append);
      child.stderr?.on('data', append);
      if (signal && signal.aborted) onAbort();
    });
    if (aborted) return { ok: false, aborted: true };
    if (timedOut) return { ok: false, timedOut: true };
    if (code === 0) return { ok: true };
    if (PREFLIGHT_UNSUPPORTED_RE.test(output) && !PREFLIGHT_AUTH_OR_NETWORK_RE.test(output)) {
      return { ok: true, unsupported: true };
    }
    return { ok: false, reason: /not signed in/i.test(output) ? 'signed-out' : 'error' };
  } catch {
    if (aborted) return { ok: false, aborted: true };
    if (timedOut) return { ok: false, timedOut: true };
    return { ok: false, reason: 'error' };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
    unregisterExit();
  }
}

/** The account's quota, or why it has none: `verificationUrl` when Google wants the account verified. */
async function readUsageReport(options) {
  const signal = options && options.signal;
  if (signal && signal.aborted) return { usage: null, aborted: true };
  const accountDir = options && typeof options.accountDir === 'string' && options.accountDir ? options.accountDir : undefined;
  if (accountDir && (accountDirProblem(accountDir, options) || !hasVerifiedIsolatedSignIn(accountDir, options))) return { usage: null };
  const executable = resolveAgy(options);
  if (!executable) return { usage: null };
  const isolatedCwd = options && typeof options.cwd === 'string' && options.cwd
    ? null
    : createIsolatedCwd('cindy-agy-usage-');
  const launchOptions = {
    ...options,
    ...(isolatedCwd ? { cwd: isolatedCwd.dir } : {}),
    env: usageEnvironment(options),
    ...(accountDir ? { accountDir, accountHome: true } : {}),
    stdio: ['pipe', 'pipe', 'pipe'],
  };
  const usageTimeoutMs = options?.onUsage ? USAGE_PREVIEW_TIMEOUT_MS : USAGE_BACKGROUND_TIMEOUT_MS;
  const deadline = Date.now() + usageTimeoutMs;
  let timedOut = false;
  let child = null;
  const internalAbort = new AbortController();
  const stop = () => { if (child) killTree(child, 'SIGKILL'); };
  const onExit = () => { internalAbort.abort(); stop(); isolatedCwd?.dispose(); };
  const onSignalAbort = () => { internalAbort.abort(); stop(); };
  const timer = setTimeout(() => { timedOut = true; internalAbort.abort(); stop(); }, usageTimeoutMs);
  const unregisterExit = registerUsageCleanup(onExit);
  if (signal) signal.addEventListener('abort', onSignalAbort, { once: true });
  try {
    const preflight = await preflightLoginStatus(
      executable,
      launchOptions,
      Math.max(0, deadline - Date.now()),
      internalAbort.signal,
    );
    if (signal && signal.aborted) return { usage: null, aborted: true };
    if (timedOut || preflight.timedOut) return { usage: null, timedOut: true };
    if (!preflight.ok) return { usage: null };

    child = spawnAgy(executable, ['--settings', SESSION_SETTINGS, '--output-format', 'json', '--print', '/usage'], launchOptions);
    try { child.stdin.end(); } catch { /* already closed */ }
    const chunks = [];
    let length = 0;
    let stderrTail = '';
    const code = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
      child.stdout.on('data', chunk => {
        length += chunk.length;
        if (length > 128 * 1024) stop();
        else chunks.push(chunk);
      });
      child.stderr.on('data', chunk => {
        if (stderrTail.length < 2048) stderrTail += chunk.toString('utf8');
        if (/Authentication required/i.test(stderrTail)) stop();
      });
      if (internalAbort.signal.aborted) stop();
    });
    child = null;
    clearTimeout(timer);
    if (signal && signal.aborted) return { usage: null, aborted: true };
    if (timedOut) return { usage: null, timedOut: true };
    if (length > 128 * 1024) return { usage: null };
    let report;
    try { report = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return { usage: null }; }
    let groups;
    if (code === 0) {
      groups = groupsFromReport(report);
    } else {
      const verificationUrl = verificationUrlFromReport(report);
      if (verificationUrl) return { usage: null, verificationUrl };
      // On agy 1.6 the print command can fail its eligibility check even when
      // the signed-in CLI reports quota. Don't retry sign-in, verification or network failures.
      if (code !== 1 || !options?.allowStatusLine || report?.status !== 'ERROR' || report.num_turns !== 0 ||
          typeof report.error !== 'string' || report.error.length > 8192 || /verify your account/i.test(report.error) ||
          !/^Eligibility check failed: [^\r\n]*not currently available in your location\.?$/i.test(report.error)) return { usage: null };
      const group = await readStatusLine(executable, { ...launchOptions, signal: internalAbort.signal }, deadline);
      if (signal && signal.aborted) return { usage: null, aborted: true };
      if (!group && Date.now() >= deadline) return { usage: null, timedOut: true };
      groups = group ? [group] : [];
    }
    const usage = usageFromGroups(groups);
    if (!usage || !groups.some(group => typeof group?.name === 'string' && familyForGroup(group.name.trim()))) return { usage };

    // Reuse the account's dedicated model-list session without switching models to probe efforts.
    options?.onUsage?.(usage);
    const remaining = options?.onUsage ? 8_000 : deadline - Date.now();
    if (remaining <= 0 || (signal && signal.aborted)) return { usage };
    let catalogTimer;
    try {
      const catalog = await listModels({ sessionId: readModelSession(options) }, {
        ...options,
        env: launchOptions.env,
        catalogOnly: true,
        signal,
        onSpawn: probe => { catalogTimer = setTimeout(() => killTree(probe, 'SIGKILL'), remaining); },
      });
      if (catalog.sessionId) rememberModelSession(catalog.sessionId, options);
      return { usage: { ...usageFromGroups(groups, catalog.models), updatedAt: usage.updatedAt } };
    } catch {
      return { usage };
    } finally {
      clearTimeout(catalogTimer);
    }
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onSignalAbort);
    unregisterExit();
    isolatedCwd?.dispose();
  }
}

async function readUsage(options) {
  return (await readUsageReport(options)).usage;
}

// The worker may be recycled between polls. Persist only retry timing and
// whether agy explicitly reported a signed-out account.
const MIN_RETRY_MS = 60_000;
const MAX_RETRY_MS = 15 * 60_000;

function loadRetry(file) {
  try {
    if (!file || fs.statSync(file).size > 256) return null;
    const { delay, until, signedOut, timedOut } = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Number.isSafeInteger(delay) && delay >= MIN_RETRY_MS && delay <= MAX_RETRY_MS &&
        Number.isSafeInteger(until) && until <= Date.now() + MAX_RETRY_MS) return { delay, until, signedOut: signedOut === true, timedOut: timedOut === true };
  } catch { /* Missing or invalid state starts a new retry sequence. */ }
  return null;
}

function accountRetryStore(file, clearedAt = null) {
  let retry = loadRetry(file);
  if (retry && clearedAt !== null && (retry.until - retry.delay) <= clearedAt) {
    retry = null;
    if (file) {
      try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
    }
  }
  function save(next) {
    if (!next && !retry) {
      if (file) {
        try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
      }
      return;
    }
    retry = next;
    if (!file) return;
    try {
      if (!next) {
        fs.rmSync(file, { force: true });
        return;
      }
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const tmp = file + '.' + randomUUID() + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
      try { fs.renameSync(tmp, file); }
      finally { fs.rmSync(tmp, { force: true }); }
    } catch { /* Keep the in-memory cooldown if local storage is unavailable. */ }
  }
  return {
    current() { return retry && Date.now() < retry.until ? retry : null; },
    fail(signedOut = false, delay = Math.min(MAX_RETRY_MS, retry ? retry.delay * 2 : MIN_RETRY_MS), timedOut = false) {
      save({ delay, until: Date.now() + delay, ...(signedOut ? { signedOut } : {}), ...(timedOut ? { timedOut } : {}) });
      return delay;
    },
    reset() { save(null); },
  };
}

function defaultAccountRetry(filename) {
  const config = configFilePath();
  const file = config && path.join(path.dirname(config), filename);
  return accountRetryStore(file);
}

const defaultUsageRetry = defaultAccountRetry('usage-retry.json');
const defaultStatusRetry = defaultAccountRetry('status-retry.json');
const isolatedUsageRetries = new Map();
const isolatedStatusRetries = new Map();
let isolatedRetriesClearedAt = null;

function isolatedAccountRetry(file) {
  return accountRetryStore(file, isolatedRetriesClearedAt);
}

function usageRetryFor(accountDir) {
  if (!accountDir) return defaultUsageRetry;
  let store = isolatedUsageRetries.get(accountDir);
  if (!store) {
    store = isolatedAccountRetry(path.join(accountDir, 'cindy-usage-retry.json'));
    isolatedUsageRetries.set(accountDir, store);
  }
  return store;
}

function statusRetryFor(accountDir) {
  if (!accountDir) return defaultStatusRetry;
  let store = isolatedStatusRetries.get(accountDir);
  if (!store) {
    store = isolatedAccountRetry(path.join(accountDir, 'cindy-status-retry.json'));
    isolatedStatusRetries.set(accountDir, store);
  }
  return store;
}

function resetAllAccountRetries(extraDirs) {
  const now = Date.now();
  isolatedRetriesClearedAt = isolatedRetriesClearedAt === null ? now : Math.max(isolatedRetriesClearedAt, now);
  defaultUsageRetry.reset();
  defaultStatusRetry.reset();
  for (const store of isolatedUsageRetries.values()) store.reset();
  for (const store of isolatedStatusRetries.values()) store.reset();
  if (extraDirs) {
    for (const dir of extraDirs) {
      if (typeof dir === 'string' && dir) {
        accountRetryStore(path.join(dir, 'cindy-usage-retry.json')).reset();
        accountRetryStore(path.join(dir, 'cindy-status-retry.json')).reset();
      }
    }
  }
  isolatedUsageRetries.clear();
  isolatedStatusRetries.clear();
}

module.exports = {
  usageEnvironment,
  preflightLoginStatus,
  readUsage,
  readUsageReport,
  usageFromReport,
  verificationUrlFromReport,
  windowMinutesOf,
  defaultUsageRetry,
  defaultStatusRetry,
  usageRetryFor,
  statusRetryFor,
  resetAllAccountRetries,
};

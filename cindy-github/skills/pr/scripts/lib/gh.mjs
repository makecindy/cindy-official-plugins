// gh CLI wrapper. JSON-only mode. Hard-fails on auth / rate-limit. Single retry on transient.

import { execFile } from 'node:child_process';

// Buffer cap: 50MB is enough for any single PR-level response we expect.
const MAX_BUFFER = 50 * 1024 * 1024;
const RETRY_BACKOFF_MS = 3000;
export const DEFAULT_GH_TIMEOUT_MS = 25_000;
const ENSURE_BINARY_TIMEOUT_MS = 10_000;
const KILL_GRACE_MS = 2_000;

export function resolveGhTimeoutMs(explicitMs, env = process.env, fallback = DEFAULT_GH_TIMEOUT_MS) {
  if (Number.isFinite(explicitMs) && explicitMs > 0) return Math.floor(explicitMs);
  const raw = env?.CINDY_GH_TIMEOUT_MS;
  const fromEnv = raw !== undefined && String(raw).trim() !== '' ? Number(raw) : NaN;
  if (Number.isFinite(fromEnv) && fromEnv > 0) return Math.floor(fromEnv);
  return fallback;
}

function ghCommandLabel(args) {
  const parts = [];
  for (const arg of args) {
    if (parts.length >= 2) break;
    if (arg === 'api' || arg === 'graphql' || arg === 'pr' || arg === 'view' || arg === '--version') {
      parts.push(arg);
    } else if (parts.length === 1 && parts[0] === 'api' && !arg.startsWith('-')) {
      parts.push(arg.split('?', 1)[0].slice(0, 80));
    }
  }
  return parts.length ? `gh ${parts.join(' ')}` : 'gh';
}

// Children stay in this script's process group, so the host's group kill on timeout or
// cancellation reaches them too. A plain SIGTERM/SIGINT to this script alone is passed on,
// then re-raised: a cancelled check must not retry or start another request.
const liveChildren = new Set();
const CANCEL_SIGNALS = ['SIGTERM', 'SIGINT'];

export function killChild(child, signal) {
  try {
    child?.kill(signal);
  } catch {
  }
}

function onCancel(signal) {
  for (const child of liveChildren) killChild(child, 'SIGTERM');
  for (const name of CANCEL_SIGNALS) process.off(name, onCancel);
  process.kill(process.pid, signal);
}

/** Tie a running child to this process's cancellation; returns the untrack callback. */
export function trackChild(child) {
  if (!liveChildren.size) for (const name of CANCEL_SIGNALS) process.on(name, onCancel);
  liveChildren.add(child);
  return () => {
    liveChildren.delete(child);
    if (!liveChildren.size) for (const name of CANCEL_SIGNALS) process.off(name, onCancel);
  };
}

// A descendant that outlives the killed child must not keep this process alive through its pipes.
export function releaseChild(child) {
  child?.stdout?.destroy();
  child?.stderr?.destroy();
}

export function execGh(args, { timeoutMs, maxBuffer = MAX_BUFFER, env = process.env } = {}) {
  const effectiveTimeoutMs = resolveGhTimeoutMs(timeoutMs, env);
  return new Promise((resolve, reject) => {
    let settled = false;
    let timedOut = false;
    let timeoutTimer = null;
    let killTimer = null;
    let forceSettleTimer = null;
    let child = null;
    let untrack = null;

    const cleanup = () => {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      if (forceSettleTimer) clearTimeout(forceSettleTimer);
      timeoutTimer = null;
      killTimer = null;
      forceSettleTimer = null;
      untrack?.();
    };

    const makeTimeoutError = (stdout = '', stderr = '') => {
      const msg = `${ghCommandLabel(args)} timed out after ${effectiveTimeoutMs}ms`;
      const err = new Error(msg);
      err.code = 'ETIMEDOUT';
      err.timedOut = true;
      err.stdout = stdout;
      err.stderr = stderr ? `${String(stderr).trimEnd()}\n${msg}` : msg;
      return err;
    };

    const finish = (err, stdout = '', stderr = '') => {
      if (settled) return;
      settled = true;
      cleanup();
      if (timedOut) {
        reject(makeTimeoutError(stdout, stderr));
        return;
      }
      if (err) {
        if (err.stdout === undefined) err.stdout = stdout;
        if (err.stderr === undefined) err.stderr = stderr;
        reject(err);
        return;
      }
      resolve({ stdout, stderr });
    };

    child = execFile(
      'gh',
      args,
      {
        maxBuffer,
        encoding: 'utf8',
        env,
        windowsHide: true,
      },
      (err, stdout, stderr) => finish(err, stdout ?? '', stderr ?? ''),
    );
    untrack = trackChild(child);

    timeoutTimer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      killChild(child, 'SIGTERM');
      killTimer = setTimeout(() => {
        if (!settled) killChild(child, 'SIGKILL');
      }, KILL_GRACE_MS);
      killTimer.unref?.();
      forceSettleTimer = setTimeout(() => {
        releaseChild(child);
        finish(makeTimeoutError());
      }, KILL_GRACE_MS + 1_000);
      forceSettleTimer.unref?.();
    }, effectiveTimeoutMs);
    timeoutTimer.unref?.();
  });
}

function looksFatal(stderrStr) {
  return /HTTP 40[13]/.test(stderrStr)
    || /authentication required/i.test(stderrStr)
    || /requires authentication/i.test(stderrStr)
    || /rate limit|HTTP 429/i.test(stderrStr)
    || /bad credentials/i.test(stderrStr)
    || /gh auth login|populate the GH_TOKEN|not logged into any(?: GitHub)? hosts|no oauth token found/i.test(stderrStr);
}

async function runOnce(args, timeoutMs) {
  const { stdout } = await execGh(args, { timeoutMs });
  return stdout;
}

// Parse the stdout of `gh api` as JSON. Throws on non-JSON output.
function parseJson(stdout, context) {
  try { return JSON.parse(stdout); }
  catch (e) {
    throw new Error(`gh ${context}: stdout is not valid JSON (${e.message}); first 200 chars: ${stdout.slice(0, 200)}`);
  }
}

/** Only response metadata is exported; never echo headers that may carry credentials. */
export function splitHttpResponse(stdout) {
  const match = /^HTTP\/[^\r\n]+\r?\n([\s\S]*?)\r?\n\r?\n/.exec(stdout);
  if (!match) return { statusCode: null, headers: '', body: stdout };
  const statusMatch = /^HTTP\/\S+\s+(\d{3})\b/.exec(match[0]);
  return {
    statusCode: statusMatch ? Number(statusMatch[1]) : null,
    headers: match[1],
    body: stdout.slice(match[0].length),
  };
}

export function extractHeader(headers, name) {
  if (!headers || !name) return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`^${escaped}:\\s*(.+?)\\s*$`, 'im').exec(headers);
  return match ? match[1].trim() : null;
}

function isHttp304Error(error) {
  const { statusCode } = splitHttpResponse(String(error?.stdout ?? ''));
  if (statusCode === 304) return true;
  return /\bHTTP 304\b/.test(String(error?.stderr ?? ''));
}

export function rateLimitRetryAt(headers, now = Date.now()) {
  const reset = /^x-ratelimit-reset:\s*(\d+)\s*$/im.exec(headers);
  const remaining = /^x-ratelimit-remaining:\s*(\d+)\s*$/im.exec(headers)?.[1];
  const retry = /^retry-after:\s*(.+)$/im.exec(headers)?.[1]?.trim();
  const retryAt = retry && /^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry ?? '');
  // A primary-window reset constrains retries only when its quota is exhausted.
  // Without remaining metadata, prefer an explicit secondary-limit Retry-After.
  const validRetry = Number.isFinite(retryAt) && retryAt > now;
  if (validRetry && remaining !== '0') return retryAt;
  const resetAt = reset && (remaining === undefined || remaining === '0') ? Number(reset[1]) * 1000 : 0;
  const value = Math.max(Number.isFinite(retryAt) ? retryAt : 0, resetAt);
  return Number.isFinite(value) && value > now ? value : null;
}

export function rateLimitBucketFromHeaders(headers, fallback = 'rest') {
  const resource = extractHeader(headers, 'x-ratelimit-resource')?.toLowerCase();
  if (resource === 'graphql') return 'graphql';
  if (resource === 'core') return 'rest';
  return fallback === 'graphql' ? 'graphql' : 'rest';
}

function reportRateLimit(error, fallbackBucket = 'rest') {
  if (!/rate limit|HTTP 429/i.test(`${error.stderr ?? ''} ${error.message ?? ''}`)) return;
  const headers = splitHttpResponse(String(error.stdout ?? '')).headers;
  const retryAt = rateLimitRetryAt(headers);
  const bucket = rateLimitBucketFromHeaders(headers, fallbackBucket);
  process.stderr.write(`[gh-rate-limit] retryAt=${retryAt ?? 0} bucket=${bucket}\n`);
}

// Run `gh --version` and exit(1) if not installed / not on PATH.
export async function ensureBinary({ timeoutMs } = {}) {
  const effectiveTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? Math.floor(timeoutMs)
    : Math.min(ENSURE_BINARY_TIMEOUT_MS, resolveGhTimeoutMs(undefined, process.env, ENSURE_BINARY_TIMEOUT_MS));
  try {
    await execGh(['--version'], {
      timeoutMs: effectiveTimeoutMs,
      maxBuffer: 1024 * 1024,
    });
  } catch (e) {
    if (e?.timedOut) {
      process.stderr.write(`[gh] ${e.message}\n`);
      process.exit(2);
    }
    process.stderr.write(`[gh] binary not found on PATH. Install gh and re-run.\n`);
    process.exit(1);
  }
}

// `gh api <path>` returning parsed JSON. One retry with backoff on transient failure.
// Auth / rate-limit failures exit(1) immediately; timed-out calls fail without retrying.
export async function ghJson(path, { retries = 1, includeHeaders = false, fatalExit = true, timeoutMs } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const stdout = await runOnce(['api', path, ...(includeHeaders ? ['--include'] : [])], timeoutMs);
      return parseJson(includeHeaders ? splitHttpResponse(stdout).body : stdout, path);
    } catch (e) {
      lastErr = e;
      if (e?.timedOut) throw e;
      const errStr = String(e.stderr || '') + String(e.message || '');
      if (looksFatal(errStr)) {
        if (includeHeaders) reportRateLimit(e);
        process.stderr.write(`[gh] fatal on ${path}: ${errStr.slice(0, 500)}\n`);
        if (fatalExit) process.exit(1);
        throw e;
      }
      if (attempt < retries) {
        await new Promise(r => setTimeout(r, RETRY_BACKOFF_MS));
      }
    }
  }
  throw lastErr;
}

// Conditional `gh api <path> --include` with optional ETag (`If-None-Match`).
// HTTP 304 Not Modified returns `{ notModified: true, data: null, etag, headers }` without
// consuming GitHub REST rate-limit quota or retrying.
export async function ghJsonConditional(
  path,
  { etag = null, retries = 1, includeHeaders = true, fatalExit = true, timeoutMs } = {},
) {
  const safeEtag = typeof etag === 'string' && etag.trim() && !/[\r\n]/.test(etag) ? etag.trim() : null;
  const args = ['api', path, ...(includeHeaders || safeEtag ? ['--include'] : [])];
  if (safeEtag) args.push('-H', `If-None-Match: ${safeEtag}`);
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const stdout = await runOnce(args, timeoutMs);
      const { headers, body } = includeHeaders || safeEtag
        ? splitHttpResponse(stdout)
        : { headers: '', body: stdout };
      return {
        notModified: false,
        data: parseJson(body, path),
        etag: extractHeader(headers, 'etag'),
        headers,
      };
    } catch (e) {
      if (e?.timedOut) throw e;
      if (safeEtag && isHttp304Error(e)) {
        const { headers } = splitHttpResponse(String(e.stdout ?? ''));
        return {
          notModified: true,
          data: null,
          etag: extractHeader(headers, 'etag') || safeEtag,
          headers,
        };
      }
      lastErr = e;
      const errStr = String(e.stderr || '') + String(e.message || '');
      if (looksFatal(errStr)) {
        if (includeHeaders || safeEtag) reportRateLimit(e);
        process.stderr.write(`[gh] fatal on ${path}: ${errStr.slice(0, 500)}\n`);
        if (fatalExit) process.exit(1);
        throw e;
      }
      if (attempt < retries) {
        await new Promise(r => setTimeout(r, RETRY_BACKOFF_MS));
      }
    }
  }
  throw lastErr;
}

function hasGraphQLRateLimitError(parsed) {
  return Array.isArray(parsed?.errors) && parsed.errors.some((err) => {
    const kind = String(err?.type ?? err?.extensions?.code ?? '').toUpperCase();
    const code = String(err?.code ?? '').toLowerCase();
    return kind === 'RATE_LIMITED' || kind === 'RATE_LIMIT' || code === 'graphql_rate_limit'
      || /rate limit/i.test(String(err?.message ?? ''));
  });
}

function isAnonymousGraphQLForbidden(error) {
  const { statusCode, headers, body } = splitHttpResponse(String(error.stdout ?? ''));
  const stderr = String(error.stderr ?? '');
  const forbidden = statusCode === null ? /\bHTTP 403\b/i.test(stderr) : statusCode === 403;
  if (!forbidden) return false;
  const limit = extractHeader(headers, 'x-ratelimit-limit');
  return limit === '0' || (limit === null && /authenticated requests get a higher rate limit/i.test(stderr + '\n' + body));
}

// `gh api graphql -f query=...` returning parsed JSON.
export async function ghGraphQL(query, variables = {}, { retries = 1, includeHeaders = false, timeoutMs } = {}) {
  const args = ['api', 'graphql', ...(includeHeaders ? ['--include'] : []), '-f', `query=${query}`];
  for (const [k, v] of Object.entries(variables)) {
    // Strings go through -f (raw): -F would turn a repo named `2048`, `true` or `null` into a
    // number/boolean/null, or read a file for a value starting with `@`. Other types need -F's typing.
    if (typeof v === 'string') args.push('-f', `${k}=${v}`);
    else args.push('-F', `${k}=${JSON.stringify(v)}`);
  }
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const stdout = await runOnce(args, timeoutMs);
      const { headers, body } = includeHeaders ? splitHttpResponse(stdout) : { headers: '', body: stdout };
      const parsed = parseJson(body, 'graphql');
      // GitHub GraphQL can return HTTP 200 with RATE_LIMITED errors; preserve the reset header
      // before returning/throwing so callers enter exact rate-limit backoff instead of a fallback.
      if (hasGraphQLRateLimitError(parsed)) {
        const message = parsed.errors.map((err) => err?.message || err?.type || '').filter(Boolean).join('; ');
        if (includeHeaders) {
          const retryAt = rateLimitRetryAt(headers);
          const bucket = rateLimitBucketFromHeaders(headers, 'graphql');
          process.stderr.write(`[gh-rate-limit] retryAt=${retryAt ?? 0} bucket=${bucket}\n`);
        }
        process.stderr.write(`[gh] fatal on graphql: ${message.slice(0, 500)}\n`);
        process.exit(1);
      }
      return parsed;
    } catch (e) {
      lastErr = e;
      if (e?.timedOut) throw e;
      if (isAnonymousGraphQLForbidden(e)) {
        process.stderr.write('[gh] fatal on graphql: GitHub GraphQL requires authentication (HTTP 403)\n');
        process.exit(1);
      }
      const errStr = String(e.stderr || '') + String(e.message || '');
      if (looksFatal(errStr)) {
        if (includeHeaders) reportRateLimit(e, 'graphql');
        process.stderr.write(`[gh] fatal on graphql: ${errStr.slice(0, 500)}\n`);
        process.exit(1);
      }
      if (attempt < retries) {
        await new Promise(r => setTimeout(r, RETRY_BACKOFF_MS));
      }
    }
  }
  throw lastErr;
}

// Bounded concurrency runner: run async fns with at most `concurrency` in flight.
export async function pMap(items, fn, concurrency = 6) {
  const results = new Array(items.length);
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const idx = i++;
      try { results[idx] = await fn(items[idx], idx); }
      catch (e) { results[idx] = { __error: e }; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

'use strict';

/**
 * Multi-account isolation & device-code browser login for Kimi Code (v0.3.1).
 *
 * Fixes:
 *  - Strict `accountDir` validation: only omitted (`undefined`) maps to the default
 *    login; blank/whitespace/null/non-string/relative/UNC values are rejected.
 *  - Never synthesizes a fake `fingerprint` from the directory path, and returns
 *    `null` instead of non-enum `{ state: 'unknown' }` at the worker boundary.
 *  - Buffers login stdout/stderr by complete line so URLs split across chunks are
 *    never opened truncated; detaches stream listeners on finish so post-cancel
 *    chunks can never open a browser or emit progress; listens for opener `error`.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const {
  isAbsoluteLocalPath,
  resolveKimi,
  spawnKimi,
  killTree,
  windowsSystemExe,
  redactText,
  credentialFileExists,
} = require('./resolve-kimi.cjs');
const { applyConfiguredEnv } = require('./env-store.cjs');
const { listModels } = require('./kimi-models.cjs');
const {
  readIsolatedAccountStatus,
  captureAccountGuard,
  resolveCanonicalAccountDir,
  readCredentialStamp,
  invalidateAccountEpoch,
} = require('./kimi-kap.cjs');

const LOGIN_METHODS = Object.freeze({
  'kimi-cn': 'mainland-cn',
  'kimi-global': 'global',
});

const LOGIN_TIMEOUT_MS = 10 * 60 * 1000 + 30 * 1000;
const PROGRESS_HEARTBEAT_MS = 15_000;
const MAX_LINE_BUF = 16 * 1024;

const ALLOWED_LOGIN_HOST_SUFFIXES = Object.freeze([
  'kimi.com',
  'kimi.ai',
  'moonshot.cn',
  'moonshot.ai',
]);

const activeLogins = new Map();

function resolveStrictAccountDir(rawDir, platform) {
  if (rawDir === undefined) return '';
  if (typeof rawDir !== 'string') {
    throw new Error('Account directory must be a local absolute path string.');
  }
  const trimmed = rawDir.trim();
  if (!trimmed || !isAbsoluteLocalPath(trimmed, platform)) {
    throw new Error('Account directory must be a non-empty local absolute path.');
  }
  return path.resolve(trimmed);
}

function normalizeAccountDir(rawDir, platform) {
  return resolveStrictAccountDir(rawDir, platform);
}

function accountKey(accountDir) {
  const base = accountDir || '__default__';
  return process.platform === 'win32' ? base.toLowerCase() : base;
}

function isAllowedLoginUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  return ALLOWED_LOGIN_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

function extractLoginHint(text) {
  const urlMatches = String(text || '').match(/https:\/\/[^\s<>"')\]]+/g) || [];
  let url = null;
  for (const raw of urlMatches) {
    const clean = raw.replace(/[.,;]+$/, '');
    if (isAllowedLoginUrl(clean)) {
      url = clean;
      break;
    }
  }
  const raw = String(text || '');
  const codeRe = /(?:enter(?:\s+the)?\s+(?:verification|user)?\s*code|verification[\s_-]*code|user[\s_-]*code|\bcode)(?:\s*[:=]\s*|\s+)([A-Za-z0-9]{4}(?:-[A-Za-z0-9]{4})+|[A-Za-z0-9]{6,12})\b/gi;
  let code = null;
  let m;
  while ((m = codeRe.exec(raw)) !== null) {
    const token = m[1];
    const hasDashOrDigit = token.includes('-') || /\d/.test(token);
    const isAllUpper = token === token.toUpperCase() && /[A-Z]/.test(token);
    if (hasDashOrDigit || isAllUpper) {
      code = token;
      break;
    }
  }
  return {
    url,
    code,
  };
}

function openExternalUrl(url, onError) {
  if (!isAllowedLoginUrl(url)) return false;
  const reportErr = (err) => {
    if (typeof onError === 'function') onError(err);
  };
  try {
    if (process.platform === 'win32') {
      const rundll = windowsSystemExe(process.env, 'rundll32.exe');
      if (!rundll) return false;
      const child = spawn(rundll, ['url.dll,FileProtocolHandler', url], {
        stdio: 'ignore',
        detached: true,
        windowsHide: true,
      });
      child.on('error', reportErr);
      child.unref?.();
      return true;
    }
    const opener = process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open';
    const child = spawn(opener, [url], { stdio: 'ignore', detached: true });
    child.on('error', reportErr);
    child.unref?.();
    return true;
  } catch {
    return false;
  }
}

async function isolatedAccountStatus({ accountDir, cliPath, env, signal }) {
  const aliasDir = resolveStrictAccountDir(accountDir);
  if (!aliasDir) return null;
  if (signal && signal.aborted) return null;
  const initialCanon = typeof resolveCanonicalAccountDir === 'function' ? resolveCanonicalAccountDir(aliasDir) : null;
  const dir = initialCanon ? initialCanon.resolved : aliasDir;
  const aliasMatches = () => {
    if (!initialCanon || typeof resolveCanonicalAccountDir !== 'function') return true;
    const live = resolveCanonicalAccountDir(aliasDir);
    return Boolean(live && live.key === initialCanon.key);
  };
  const scopedEnv = applyConfiguredEnv({ ...(env || process.env), KIMI_CODE_HOME: dir });
  // Prefer scoped KAP identity check (reuses running scoped KAP, or ephemeral `kimi web --json`
  // when the user explicitly enabled isolated-account probing in plugin settings).
  let kapStatusResult = null;
  let kapDisabled = false;
  let verifiedGuard = null;
  let offlineGuard = null;
  try {
    if (!cliPath && (!env || env === process.env)) {
      const probed = await readIsolatedAccountStatus({
        accountDir: dir,
        signal,
        onVerifiedGuard: (guard) => { verifiedGuard = guard; },
      });
      if (signal && signal.aborted) return null;
      if (!aliasMatches()) return null;
      if (probed && probed.status && probed.status.state === 'signed-out') {
        return probed.status;
      }
      if (probed && (probed.errorKind === 'auth-failed' || probed.errorKind === 'signed-out')) {
        return { state: 'signed-out' };
      }
      if (probed && probed.status && probed.status.state === 'signed-in') {
        kapStatusResult = probed.status;
      } else if (probed && probed.errorKind === 'isolation-disabled') {
        kapDisabled = true;
      }
    }
    if (kapStatusResult) {
      if (!verifiedGuard && typeof captureAccountGuard === 'function') {
        verifiedGuard = captureAccountGuard(dir, kapStatusResult.fingerprint || '');
      }
      if (!aliasMatches() || !verifiedGuard || !verifiedGuard.verify()) {
        return null;
      }
    }
    const hasCred = credentialFileExists(scopedEnv);
    if (!hasCred) {
      if (!aliasMatches()) return null;
      if (kapStatusResult && !verifiedGuard.verify()) return null;
      return kapStatusResult || { state: 'signed-out' };
    }
    const startStamp = typeof readCredentialStamp === 'function' ? readCredentialStamp(scopedEnv) : null;
    if (!kapStatusResult && typeof captureAccountGuard === 'function') {
      offlineGuard = captureAccountGuard(dir, '');
    }
    const probed = await listModels({ cliPath, env: scopedEnv, accountDir: dir, signal, bypassInflight: true });
    if (signal && signal.aborted) return null;
    if (!aliasMatches()) return null;
    if (kapStatusResult) {
      if (!verifiedGuard || !verifiedGuard.verify()) return null;
    } else {
      if (offlineGuard && !offlineGuard.verify()) return null;
      if (startStamp !== null && typeof readCredentialStamp === 'function' && readCredentialStamp(scopedEnv) !== startStamp) {
        return null;
      }
    }
    if (probed && probed.error === 'not-signed-in') {
      return { state: 'signed-out' };
    }
    const modelIds = probed && Array.isArray(probed.models) && probed.models.length > 0
      ? probed.models.map((m) => m.id)
      : [];
    if (kapStatusResult) {
      // Attach scoped ACP models so Cindy UI shows both verified identity/plan and selectable models.
      return modelIds.length ? { ...kapStatusResult, models: modelIds } : kapStatusResult;
    }
    if (modelIds.length) {
      // Omit fingerprint because no verified account identity exists offline (never hash directory path).
      const detail = kapDisabled
        ? `Kimi isolated account (${path.basename(dir)}; enable isolated-account probing for quota)`
        : `Kimi isolated account (${path.basename(dir)})`;
      return {
        state: 'signed-in',
        identity: { detail },
        models: modelIds,
      };
    }
    // §4.6.4.2 permits only 'signed-in' | 'signed-out' or null when status is indeterminate.
    return null;
  } finally {
    if (verifiedGuard) verifiedGuard.release();
    if (offlineGuard) offlineGuard.release();
  }
}

function accountLogin(params, ctx) {
  const p = params || {};
  const methodId = typeof p.methodId === 'string' ? p.methodId : '';
  const region = Object.prototype.hasOwnProperty.call(LOGIN_METHODS, methodId) ? LOGIN_METHODS[methodId] : null;
  if (!region) {
    return Promise.resolve({ ok: false, error: 'unsupported', message: `Unsupported login method: ${methodId}` });
  }
  let dir = '';
  try {
    dir = resolveStrictAccountDir(p.accountDir);
  } catch (err) {
    return Promise.resolve({ ok: false, error: 'failed', message: err.message });
  }
  if (dir) {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    } catch (err) {
      return Promise.resolve({ ok: false, error: 'failed', message: redactText(err && err.message, 200) });
    }
  }
  const key = accountKey(dir);
  if (activeLogins.has(key)) {
    return Promise.resolve({ ok: false, error: 'busy', message: 'A login flow is already running for this account.' });
  }
  const cliPath = resolveKimi();
  if (!cliPath) {
    return Promise.resolve({ ok: false, error: 'failed', message: 'Kimi Code CLI was not found.' });
  }

  const onProgress = typeof ctx?.onProgress === 'function' ? ctx.onProgress : () => {};
  const signal = ctx?.signal || null;
  if (signal && signal.aborted) {
    return Promise.resolve({ ok: false, error: 'cancelled', message: 'Login cancelled.' });
  }
  const detachedGroup = process.platform !== 'win32';
  const baseEnv = dir ? { ...process.env, KIMI_CODE_HOME: dir } : { ...process.env };
  const env = applyConfiguredEnv(baseEnv);
  invalidateAccountEpoch(dir);

  return new Promise((resolve) => {
    let settled = false;
    let openedUrl = null;
    let openedState;
    let lastCode = null;
    let child = null;
    let heartbeat = null;
    let timeoutTimer = null;
    let outBuf = '';
    let errBuf = '';

    const emitHint = (opened) => {
      if (settled) return;
      const parts = [];
      if (lastCode) parts.push(`code: ${lastCode}`);
      if (opened === false && openedUrl) parts.push(`open: ${openedUrl}`);
      const suffix = parts.length ? ` (${parts.join(' · ')})` : '';
      const msg = opened === false && openedUrl
        ? `Open this link in your browser to finish Kimi login${suffix}`
        : lastCode
          ? `Complete Kimi login in browser${suffix}`
          : 'Waiting for Kimi browser authorization…';
      onProgress({
        stage: 'login',
        message: msg,
        ...(openedUrl ? { url: openedUrl } : {}),
        ...(lastCode ? { code: lastCode } : {}),
        ...(typeof opened === 'boolean' ? { opened } : {}),
      });
    };

    const processLine = (line) => {
      if (settled) return;
      const clean = String(line || '').trim();
      if (!clean) return;
      const hint = extractLoginHint(clean);
      if (hint.code) {
        const isStronger = (tok) => Boolean(tok && (tok.includes('-') || /\d/.test(tok)));
        if (!lastCode || (!isStronger(lastCode) && isStronger(hint.code))) {
          lastCode = hint.code;
        }
      }
      if (hint.url && !openedUrl) {
        openedUrl = hint.url;
        openedState = openExternalUrl(openedUrl, () => {
          if (!settled && openedState !== false) {
            openedState = false;
            emitHint(false);
          }
        });
        emitHint(openedState);
      } else if (hint.code && openedUrl) {
        emitHint(openedState);
      }
    };

    const onStdoutData = (chunk) => {
      if (settled) return;
      outBuf += chunk.toString('utf8');
      if (outBuf.length > MAX_LINE_BUF) outBuf = outBuf.slice(-MAX_LINE_BUF);
      const parts = outBuf.split(/\r?\n|\r/);
      outBuf = parts.pop() || '';
      for (const line of parts) processLine(line);
    };

    const onStderrData = (chunk) => {
      if (settled) return;
      errBuf += chunk.toString('utf8');
      if (errBuf.length > MAX_LINE_BUF) errBuf = errBuf.slice(-MAX_LINE_BUF);
      const parts = errBuf.split(/\r?\n|\r/);
      errBuf = parts.pop() || '';
      for (const line of parts) processLine(line);
    };

    const cleanup = () => {
      activeLogins.delete(key);
      if (heartbeat) { clearInterval(heartbeat); heartbeat = null; }
      if (timeoutTimer) { clearTimeout(timeoutTimer); timeoutTimer = null; }
      if (signal) signal.removeEventListener('abort', onAbort);
      if (child) {
        if (child.stdout) child.stdout.removeListener('data', onStdoutData);
        if (child.stderr) child.stderr.removeListener('data', onStderrData);
      }
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      invalidateAccountEpoch(dir);
      resolve(result);
    };

    const state = {
      cancel: () => {
        if (settled) return;
        settled = true;
        cleanup();
        if (child) killTree(child, { force: true, detachedGroup });
        resolve({ ok: false, error: 'cancelled', message: 'Login cancelled.' });
      },
    };
    activeLogins.set(key, state);

    const onAbort = () => state.cancel();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    try {
      child = spawnKimi(cliPath, ['login', '--region', region], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env,
        detached: detachedGroup,
      });
    } catch (err) {
      finish({ ok: false, error: 'failed', message: redactText(err && err.message, 200) });
      return;
    }

    child.stdout.on('data', onStdoutData);
    child.stderr.on('data', onStderrData);

    heartbeat = setInterval(() => emitHint(openedState), PROGRESS_HEARTBEAT_MS);
    heartbeat.unref?.();

    timeoutTimer = setTimeout(() => {
      if (child) killTree(child, { force: true, detachedGroup });
      finish({ ok: false, error: 'timeout', message: 'Login timed out after 10.5 minutes.' });
    }, LOGIN_TIMEOUT_MS);
    timeoutTimer.unref?.();

    child.on('error', (err) => {
      finish({ ok: false, error: 'failed', message: redactText(err && err.message, 200) });
    });

    child.on('exit', (code) => {
      if (!settled) {
        if (outBuf.trim()) processLine(outBuf);
        if (errBuf.trim()) processLine(errBuf);
      }
      if (code === 0) {
        finish({ ok: true });
      } else {
        finish({ ok: false, error: 'failed', message: `kimi login exited with code ${code}.` });
      }
    });
  });
}

function accountLoginCancel(params) {
  let dir = '';
  try {
    dir = resolveStrictAccountDir(params && params.accountDir);
  } catch {
    return { ok: false };
  }
  const state = activeLogins.get(accountKey(dir));
  if (state) state.cancel();
  return { ok: true };
}

module.exports = {
  LOGIN_METHODS,
  resolveStrictAccountDir,
  normalizeAccountDir,
  isAllowedLoginUrl,
  extractLoginHint,
  isolatedAccountStatus,
  accountLogin,
  accountLoginCancel,
};

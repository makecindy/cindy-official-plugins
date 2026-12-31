'use strict';

/**
 * CLI version update check and safe first-party `kimi upgrade --yes` runner (v0.3.1).
 *
 * Fixes:
 *  - Pre-checks AbortSignal BEFORE spawning `kimi upgrade` (no TDZ / orphan process).
 *  - Emits 15s progress heartbeats even when `kimi upgrade` is silent so Cindy's 60s
 *    silence window never expires prematurely.
 *  - Adds an absolute wall-clock deadline + response error/aborted handling to npm
 *    registry version checks.
 */

const https = require('node:https');
const { resolveKimi, isVerifiedNpmScript, probeVersion, spawnKimi, killTree, redactText } = require('./resolve-kimi.cjs');
const { applyConfiguredEnv } = require('./env-store.cjs');

const NPM_LATEST_URL = 'https://registry.npmjs.org/@moonshot-ai/kimi-code/latest';
const CHECK_TIMEOUT_MS = 10_000;
const UPGRADE_TIMEOUT_MS = 10 * 60 * 1000;
const PROGRESS_HEARTBEAT_MS = 15_000;
const MAX_REGISTRY_BYTES = 256 * 1024;
const MAX_LOG_LINES = 80;
const MAX_LINE_BUF = 64 * 1024;

let upgradeInflight = null;

function compareSemver(a, b) {
  const pa = /(\d+)\.(\d+)\.(\d+)/.exec(String(a || ''));
  const pb = /(\d+)\.(\d+)\.(\d+)/.exec(String(b || ''));
  if (!pa || !pb) return 0;
  for (let i = 1; i <= 3; i += 1) {
    const na = Number(pa[i]);
    const nb = Number(pb[i]);
    if (na !== nb) return na > nb ? 1 : -1;
  }
  return 0;
}

function fetchLatestVersion(timeoutMs = CHECK_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let settled = false;
    let req = null;
    const deadline = setTimeout(() => {
      if (req) req.destroy();
      done(null);
    }, timeoutMs);
    deadline.unref?.();

    const done = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      resolve(val);
    };

    try {
      req = https.get(
        NPM_LATEST_URL,
        { headers: { Accept: 'application/json', 'User-Agent': 'cindy-kimi-code-bridge/0.5.8' }, timeout: timeoutMs },
        (res) => {
          res.on('error', () => done(null));
          res.on('aborted', () => done(null));
          if (res.statusCode !== 200) {
            res.resume();
            done(null);
            return;
          }
          let bytes = 0;
          const chunks = [];
          res.on('data', (c) => {
            if (settled) return;
            bytes += c.length;
            if (bytes > MAX_REGISTRY_BYTES) {
              req.destroy();
              done(null);
              return;
            }
            chunks.push(c);
          });
          res.on('end', () => {
            if (settled) return;
            try {
              const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
              const ver = parsed && typeof parsed.version === 'string' && /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(parsed.version)
                ? parsed.version
                : null;
              done(ver);
            } catch {
              done(null);
            }
          });
        },
      );
      req.on('timeout', () => { req.destroy(); done(null); });
      req.on('error', () => done(null));
    } catch {
      done(null);
    }
  });
}

async function cliCheckUpdate(options) {
  const opts = options || {};
  const cliPath = opts.cliPath || resolveKimi(opts);
  if (!cliPath) {
    const latestVersion = await fetchLatestVersion();
    return {
      ok: true,
      installed: false,
      currentVersion: null,
      latestVersion,
      updateAvailable: false,
      canSelfUpgrade: false,
      installHint: process.platform === 'win32'
        ? 'irm https://code.kimi.com/kimi-code/install.ps1 | iex'
        : 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash',
    };
  }
  const probe = probeVersion(cliPath);
  const currentVersion = probe.ok ? (probe.version || null) : null;
  const isNpm = isVerifiedNpmScript(cliPath);
  const latestVersion = await fetchLatestVersion();
  const updateAvailable = Boolean(currentVersion && latestVersion && compareSemver(latestVersion, currentVersion) > 0);
  return {
    ok: true,
    installed: Boolean(probe.ok),
    kind: isNpm ? 'npm-mjs' : 'binary',
    currentVersion,
    latestVersion,
    updateAvailable,
    canSelfUpgrade: Boolean(probe.ok && !isNpm),
    ...(isNpm ? { installHint: 'npm i -g @moonshot-ai/kimi-code@latest' } : {}),
  };
}

function parseUpgradeLine(line) {
  const pctMatch = /(\d{1,3})%/.exec(line);
  const mbMatch = /\(([\d.]+\s*\/\s*[\d.]+\s*[KMGT]?B)\)/i.exec(line);
  const percent = pctMatch ? Math.max(0, Math.min(100, Number(pctMatch[1]))) : undefined;
  return {
    percent,
    detail: mbMatch ? mbMatch[1] : undefined,
  };
}

function cliUpgrade(options) {
  const opts = options || {};
  const signal = opts.signal || null;
  if (signal && signal.aborted) {
    return Promise.resolve({ ok: false, error: 'cancelled', message: 'Upgrade was cancelled.', logs: [] });
  }
  if (upgradeInflight) {
    return Promise.resolve({ ok: false, error: 'busy', message: 'An upgrade is already running.' });
  }
  const cliPath = opts.cliPath || resolveKimi(opts);
  if (!cliPath) {
    return Promise.resolve({ ok: false, error: 'not-installed', message: 'Kimi Code CLI was not found.' });
  }
  if (isVerifiedNpmScript(cliPath)) {
    return Promise.resolve({
      ok: false,
      error: 'npm-managed',
      message: 'This Kimi Code CLI was installed via npm. Run `npm i -g @moonshot-ai/kimi-code@latest` to update it.',
      logs: [],
    });
  }
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
  const detachedGroup = process.platform !== 'win32';
  const env = applyConfiguredEnv(opts.env || process.env, opts);

  const run = new Promise((resolve) => {
    const logs = [];
    let settled = false;
    let lastPercent = null;
    let lastDetail = '';
    let lastEmitAt = 0;
    let child = null;
    let timer = null;
    let heartbeat = null;

    const cleanup = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      if (heartbeat) { clearInterval(heartbeat); heartbeat = null; }
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const onAbort = () => {
      if (child) killTree(child, { force: true, detachedGroup });
      finish({ ok: false, error: 'cancelled', message: 'Upgrade was cancelled.', logs });
    };

    const pushLog = (raw) => {
      if (settled) return;
      const clean = redactText(raw, 300);
      if (!clean) return;
      logs.push(clean);
      if (logs.length > MAX_LOG_LINES) logs.shift();
      const parsed = parseUpgradeLine(clean);
      if (typeof parsed.percent === 'number') lastPercent = parsed.percent;
      if (parsed.detail) lastDetail = parsed.detail;
      const now = Date.now();
      if (now - lastEmitAt >= 250 || parsed.percent === 100 || logs.length <= 3) {
        lastEmitAt = now;
        onProgress({
          stage: 'upgrading',
          message: clean,
          ...(lastPercent !== null ? { percent: lastPercent } : {}),
          ...(lastDetail ? { detail: lastDetail } : {}),
          logLine: clean,
        });
      }
    };

    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    try {
      child = spawnKimi(cliPath, ['upgrade', '--yes'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env,
        detached: detachedGroup,
      });
    } catch (err) {
      finish({ ok: false, error: 'failed', message: redactText(err && err.message, 240), logs });
      return;
    }

    timer = setTimeout(() => {
      if (child) killTree(child, { force: true, detachedGroup });
      finish({ ok: false, error: 'timeout', message: 'Upgrade timed out.', logs });
    }, opts.timeoutMs || UPGRADE_TIMEOUT_MS);
    timer.unref?.();

    heartbeat = setInterval(() => {
      if (settled) return;
      onProgress({
        stage: 'upgrading',
        message: 'Still updating Kimi Code CLI…',
        ...(lastPercent !== null ? { percent: lastPercent } : {}),
        ...(lastDetail ? { detail: lastDetail } : {}),
      });
    }, PROGRESS_HEARTBEAT_MS);
    heartbeat.unref?.();

    let outBuf = '';
    const onStream = (chunk) => {
      if (settled) return;
      outBuf += chunk.toString('utf8');
      if (outBuf.length > MAX_LINE_BUF) {
        pushLog(outBuf.slice(0, 300));
        outBuf = '';
      }
      const parts = outBuf.split(/\r?\n|\r/);
      outBuf = parts.pop() || '';
      for (const p of parts) pushLog(p);
    };
    child.stdout.on('data', onStream);
    child.stderr.on('data', onStream);

    child.on('error', (err) => {
      finish({ ok: false, error: 'failed', message: redactText(err && err.message, 240), logs });
    });

    child.on('exit', (code) => {
      if (outBuf.trim()) pushLog(outBuf);
      if (code === 0) {
        const after = probeVersion(cliPath);
        finish({
          ok: true,
          version: after.ok ? (after.version || null) : null,
          logs,
        });
      } else {
        finish({
          ok: false,
          error: 'failed',
          code,
          message: logs[logs.length - 1] || `Upgrade exited with code ${code}.`,
          logs,
        });
      }
    });
  }).finally(() => {
    upgradeInflight = null;
  });

  upgradeInflight = run;
  return run;
}

module.exports = {
  compareSemver,
  fetchLatestVersion,
  cliCheckUpdate,
  cliUpgrade,
  parseUpgradeLine,
};

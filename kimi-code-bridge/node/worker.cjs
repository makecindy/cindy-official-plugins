'use strict';

/**
 * Main Node worker (json-rpc-stdio) for Kimi Code (v0.5.0).
 *
 * Host-invoked harness methods:
 *   usage({ harnessId, accountDir?, force? }) -> { updatedAt, windows } | null
 *   accountStatus({ harnessId, accountDir? }) -> { state, identity?, plan?, fingerprint?, models? } | null
 *   accountLogin({ harnessId, accountDir?, methodId }, ctx) -> { ok, error?, message? }
 *   accountLoginCancel({ harnessId, accountDir? }) -> { ok }
 *
 * Internal plugin methods (called from main.js):
 *   detect({ locale? })
 *   usageWithOwner({ force? })
 *   listModels({ accountDir? })
 *   getEnv() / setEnv({ text, expectedRev? })
 *   getConfig() / setConfig(patch)
 *   cliCheckUpdate() / cliUpgrade() / cliInstall({ mirror?, locale? })
 *   diagnostics({ locale? })
 *   setCliPath({ path }) / clearCliPath()
 *   kapConnect()   (manual button inside the Account usage card)
 *
 * Cross-surface KAP tools:
 *   kapUsage (read-only; probes already-running KAP while session tools are off;
 *             auto-starts only when kapToolsEnabled && kapAutoStart && default credentials exist)
 *   kapListSessions / kapSessionStatus / kapHandoff / kapSend / kapSteer / kapApprove / kapCancel
 *             (strictly gated by config.kapToolsEnabled, default false)
 */

const readline = require('node:readline');
const {
  readConfig,
  updateConfig,
  chooseCliPath,
  clearChosenCliPath,
  detectKimi,
  redactText,
} = require('./resolve-kimi.cjs');
const { readEnvSettings, writeEnvSettings } = require('./env-store.cjs');
const { cliCheckUpdate, cliUpgrade } = require('./cli-maintenance.cjs');
const { cliInstall } = require('./cli-installer.cjs');
const { runDiagnostics } = require('./diagnostics.cjs');
const {
  resolveStrictAccountDir,
  isolatedAccountStatus,
  accountLogin,
  accountLoginCancel,
} = require('./account-manager.cjs');
const { listModels, abortActiveProbes } = require('./kimi-models.cjs');
const {
  KapError,
  probeTargetOnline,
  readCindyUsage,
  readCindyUsageWithOwner,
  readIsolatedUsage,
  readIsolatedUsageWithOwner,
  readAccountStatus,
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
} = require('./kimi-kap.cjs');

const DETECT_KAP_BUDGET_MS = 5000;
const activeRequests = new Map();

function reply(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function replyError(id, code, message, data) {
  const err = { code, message: String(message || '').slice(0, 400) };
  if (data !== undefined) err.data = data;
  reply({ jsonrpc: '2.0', id, error: err });
}

function emitProgress(requestId, info) {
  reply({ jsonrpc: '2.0', method: 'progress', params: { requestId, ...(info || {}) } });
}

function sanitizeMetaId(v) {
  return String(v || '').replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 64);
}

function formatTaggedErrorMessage(errorCode, error) {
  const tags = [`code=${sanitizeMetaId(errorCode) || 'WORKER_ERROR'}`];
  if (error instanceof KapError && error.kapCode !== undefined && error.kapCode !== null) {
    tags.push(`kapCode=${Number(error.kapCode) || 0}`);
  }
  if (error instanceof KapError && error.expired) tags.push('expired=true');
  if (error instanceof KapError && error.unknownOutcome) tags.push('unknownOutcome=true');
  if (error instanceof KapError && error.meta && typeof error.meta === 'object') {
    for (const k of ['sessionId', 'promptId', 'interactionId', 'status', 'actualMode', 'requestedMode']) {
      if (error.meta[k]) {
        const clean = sanitizeMetaId(error.meta[k]);
        if (clean) tags.push(`${k}=${clean}`);
      }
    }
  }
  const prefix = `[${tags.join(', ')}] `;
  const avail = Math.max(40, 400 - prefix.length);
  return `${prefix}${redactText((error && error.message) || error, avail)}`;
}

function withSoftTimeout(promise, ms) {
  let timer = null;
  return Promise.race([
    promise.finally(() => { if (timer) clearTimeout(timer); }),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), ms);
      timer.unref?.();
    }),
  ]);
}

function strictAccountDirParam(params) {
  if (!params || !Object.prototype.hasOwnProperty.call(params, 'accountDir') || params.accountDir === undefined) {
    return '';
  }
  try {
    return resolveStrictAccountDir(params.accountDir);
  } catch (err) {
    const e = new Error(err.message);
    e.code = 'INVALID_PARAMS';
    throw e;
  }
}

function assertKapToolsEnabled() {
  const cfg = readConfig();
  if (!cfg.kapToolsEnabled) {
    throw new KapError(
      'KAP_DISABLED',
      'Cross-surface session tools are turned off. Enable "Cross-surface session tools" in Kimi Code plugin settings to use this tool.',
    );
  }
}

const handlers = {
  async usage(params, ctx) {
    const dir = strictAccountDirParam(params);
    if (dir) {
      return readIsolatedUsage({ accountDir: dir, force: Boolean(params && params.force), signal: ctx.signal });
    }
    return readCindyUsage({ passive: true, force: Boolean(params && params.force), verifyOwner: true });
  },
  async usageWithOwner(params, ctx) {
    const dir = strictAccountDirParam(params);
    if (dir) {
      return readIsolatedUsageWithOwner({ accountDir: dir, force: Boolean(params && params.force), signal: ctx.signal });
    }
    return readCindyUsageWithOwner({ passive: true, force: Boolean(params && params.force), verifyOwner: true });
  },
  async accountStatus(params, ctx) {
    const dir = strictAccountDirParam(params);
    if (dir) {
      return isolatedAccountStatus({ accountDir: dir, signal: ctx.signal });
    }
    const status = await readAccountStatus({ passive: true });
    // Permit only 'signed-in' | 'signed-out' or null at the worker boundary.
    if (!status || (status.state !== 'signed-in' && status.state !== 'signed-out')) {
      return null;
    }
    return status;
  },
  async accountLogin(params, ctx) {
    return accountLogin(params, {
      onProgress: (info) => emitProgress(ctx.requestId, info),
      signal: ctx.signal,
    });
  },
  async accountLoginCancel(params) {
    return accountLoginCancel(params);
  },
  async detect(params) {
    const locale = params && typeof params.locale === 'string' ? params.locale : 'en';
    const base = detectKimi({ locale });
    const cfg = readConfig();
    const kap = await withSoftTimeout(kapStatus({ autoStart: false }).catch(() => null), DETECT_KAP_BUDGET_MS);
    let targetKap = kap;
    let targetLabel = 'default';
    if (cfg.kapAccountDirInvalid) {
      targetKap = null;
      targetLabel = 'invalid-config';
    } else if (cfg.kapAccountDir) {
      targetKap = await withSoftTimeout(kapStatus({ autoStart: false, accountDir: cfg.kapAccountDir }).catch(() => null), DETECT_KAP_BUDGET_MS);
      targetLabel = (targetKap && targetKap.targetLabel) || 'isolated';
    }
    const account = kap && kap.online && kap.account
      ? {
          state: 'signed-in',
          identity: {
            ...(kap.account.name ? { name: kap.account.name } : {}),
            ...(kap.account.detail ? { detail: kap.account.detail } : {}),
          },
          ...(kap.account.plan ? { plan: kap.account.plan } : {}),
          ...(kap.account.fingerprint ? { fingerprint: kap.account.fingerprint } : {}),
        }
      : kap && kap.authRejected
        ? { state: 'signed-out' }
        : base.hasLocalCredentials
          ? { state: 'unknown', identity: { detail: 'Local CLI credentials present (KAP offline; unverified)' } }
          : { state: 'signed-out' };
    return {
      ...base,
      kapOnline: Boolean(kap && kap.online),
      kapVersion: (kap && kap.conn && (kap.conn.version || kap.conn.kapVersion)) || null,
      kapTargetOnline: Boolean(targetKap && targetKap.online),
      kapTargetLabel: targetLabel,
      kapAccountDirInvalid: Boolean(cfg.kapAccountDirInvalid),
      authRejected: Boolean(kap && kap.authRejected),
      account,
    };
  },
  async kapTargetStatus() {
    const cfg = readConfig();
    if (cfg.kapAccountDirInvalid) {
      return { kapTargetOnline: false, kapTargetLabel: 'invalid-config', kapAccountDirInvalid: true };
    }
    const targetDir = cfg.kapAccountDir || '';
    const probed = await withSoftTimeout(
      probeTargetOnline({ ...(targetDir ? { accountDir: targetDir } : {}) }).catch(() => null),
      DETECT_KAP_BUDGET_MS,
    );
    if (probed) return probed;
    return {
      kapTargetOnline: false,
      kapTargetLabel: targetDir ? 'isolated' : 'default',
      kapAccountDirInvalid: false,
    };
  },
  async listModels(params, ctx) {
    const dir = strictAccountDirParam(params);
    return listModels({ ...(dir ? { accountDir: dir } : {}), signal: ctx.signal });
  },
  async getEnv() { return readEnvSettings(); },
  async setEnv(params) {
    return writeEnvSettings(params && typeof params.text === 'string' ? params.text : '', {
      expectedRev: params && typeof params.expectedRev === 'number' ? params.expectedRev : undefined,
    });
  },
  async getConfig() { return readConfig(); },
  async setConfig(params) { return updateConfig(params); },
  async cliCheckUpdate() { return cliCheckUpdate(); },
  async cliUpgrade(params, ctx) {
    return cliUpgrade({
      onProgress: (info) => emitProgress(ctx.requestId, info),
      signal: ctx.signal,
    });
  },
  async cliInstall(params, ctx) {
    const existing = detectKimi({ locale: params && typeof params.locale === 'string' ? params.locale : 'en' });
    if (existing && existing.available && !(params && params.force === true)) {
      return {
        ok: false,
        error: 'already-installed',
        message: 'Kimi Code CLI is already installed.',
        path: existing.path,
        version: existing.version || null,
        kind: existing.kind || 'binary',
        logs: [],
      };
    }
    return cliInstall({
      mirror: params && typeof params.mirror === 'string' ? params.mirror : undefined,
      locale: params && typeof params.locale === 'string' ? params.locale : 'en',
      onProgress: (info) => emitProgress(ctx.requestId, info),
      signal: ctx.signal,
    });
  },
  async diagnostics(params) {
    return runDiagnostics({ locale: params && typeof params.locale === 'string' ? params.locale : 'en' });
  },
  async setCliPath(params) { return chooseCliPath(params && params.path); },
  async clearCliPath() { return clearChosenCliPath(); },
  async kapConnect() { return kapConnect(); },

  // Read-only quota lookup remains available while session tools are disabled (auto-start stays gated inside kapUsage).
  // The 7 session/control tools below are strictly gated by config.kapToolsEnabled (default false).
  async kapUsage(params) {
    return kapUsage({ force: Boolean(params && params.force) });
  },
  async kapListSessions(params) {
    assertKapToolsEnabled();
    return kapListSessions(params);
  },
  async kapSessionStatus(params) {
    assertKapToolsEnabled();
    return kapSessionStatus(params);
  },
  async kapHandoff(params, ctx) {
    assertKapToolsEnabled();
    return kapHandoff({ ...(params || {}), onProgress: (info) => emitProgress(ctx.requestId, info), signal: ctx.signal });
  },
  async kapSend(params, ctx) {
    assertKapToolsEnabled();
    return kapSend({ ...(params || {}), onProgress: (info) => emitProgress(ctx.requestId, info), signal: ctx.signal });
  },
  async kapSteer(params, ctx) {
    assertKapToolsEnabled();
    return kapSteer({ ...(params || {}), signal: ctx.signal });
  },
  async kapApprove(params, ctx) {
    assertKapToolsEnabled();
    return kapApprove({ ...(params || {}), signal: ctx.signal });
  },
  async kapCancel(params, ctx) {
    assertKapToolsEnabled();
    return kapCancel({ ...(params || {}), signal: ctx.signal });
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
  if (!request || typeof request !== 'object' || Array.isArray(request) || typeof request.method !== 'string') {
    if (request && request.id !== undefined && request.id !== null) {
      replyError(request.id, -32600, 'Invalid request');
    }
    return;
  }
  if (request.method === 'cancel' || request.method === '$/cancelRequest') {
    const targetId = request.params && (request.params.requestId ?? request.params.id);
    const ctrl = activeRequests.get(targetId);
    if (ctrl) ctrl.abort();
    return;
  }
  const hasId = Object.prototype.hasOwnProperty.call(request, 'id') && request.id !== null;
  const handler = Object.prototype.hasOwnProperty.call(handlers, request.method) ? handlers[request.method] : null;
  if (!handler) {
    if (hasId) replyError(request.id, -32601, 'Method not found');
    return;
  }
  const ctrl = new AbortController();
  if (hasId) activeRequests.set(request.id, ctrl);
  Promise.resolve()
    .then(() => {
      if (ctrl.signal.aborted) {
        throw new KapError('KAP_CANCELLED', 'Request was cancelled before execution started.');
      }
      return handler(request.params, { requestId: request.id, signal: ctrl.signal });
    })
    .then(
      (result) => {
        if (hasId) reply({ jsonrpc: '2.0', id: request.id, result });
      },
      (error) => {
        const errorCode = error instanceof KapError
          ? error.errorCode
          : (error && error.code === 'INVALID_PARAMS' ? 'INVALID_PARAMS' : 'WORKER_ERROR');
        const rpcCode = error instanceof KapError && error.expired
          ? -32010
          : (errorCode === 'INVALID_PARAMS' || errorCode === 'KAP_INVALID_PARAMS' ? -32602 : -32603);
        const sanitizedMeta = error instanceof KapError && error.meta && typeof error.meta === 'object'
          ? Object.fromEntries(
              ['sessionId', 'promptId', 'interactionId', 'status', 'actualMode', 'requestedMode']
                .filter((k) => error.meta[k])
                .map((k) => [k, sanitizeMetaId(error.meta[k])]),
            )
          : undefined;
        const data = {
          errorCode,
          ...(error instanceof KapError ? { kapCode: error.kapCode, expired: error.expired, unknownOutcome: error.unknownOutcome } : {}),
          ...(sanitizedMeta && Object.keys(sanitizedMeta).length ? { meta: sanitizedMeta } : {}),
        };
        const msg = error instanceof KapError
          ? formatTaggedErrorMessage(errorCode, error)
          : redactText((error && error.message) || error, 360);
        process.stderr.write(`[kimi-code-bridge worker] ${request.method} failed [${errorCode}]: ${redactText((error && error.message) || error, 240)}\n`);
        if (hasId) replyError(request.id, rpcCode, msg, data);
      },
    )
    .finally(() => {
      if (hasId) activeRequests.delete(request.id);
    });
});

let exiting = false;
function gracefulExit() {
  if (exiting) return;
  exiting = true;
  for (const ctrl of activeRequests.values()) ctrl.abort();
  activeRequests.clear();
  abortActiveProbes();
  Promise.resolve()
    .then(() => shutdownActiveTempProbes(process.platform === 'win32' ? 6000 : 2500))
    .catch(() => {})
    .finally(() => process.exit(0));
}

input.on('close', gracefulExit);
process.on('SIGTERM', gracefulExit);
process.on('SIGINT', gracefulExit);

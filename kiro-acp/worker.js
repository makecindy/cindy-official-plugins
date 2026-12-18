'use strict';

/**
 * Node worker (json-rpc-stdio) for Kiro Harness.
 *
 * Methods:
 *   detect({ locale? })      -> { available, installed, path?, version?, source, auth?, reason?, message?, messages?, detail? }
 *   listModels({ sessionId? }) -> { supported: true, models, modes?, defaultMode?, sessionId? } | { supported: false, reason }
 *   usage(params, request)   -> { updatedAt, windows } | null
 *   usageDetail(params)      -> { ok, cached?, usage, detail, error?, message?, stale? }
 *   accountStatus()          -> { state, identity?, plan?, fingerprint? } | null
 *   setKiroPath({ path })    -> { ok: true, path, version? } | { ok: false, error, path?, detail? }
 *   clearKiroPath()          -> { ok: true } | { ok: false, error, detail? }
 */

const os = require('node:os');
const readline = require('node:readline');
const {
  chooseKiro,
  clearChosenKiro,
  detectKiro,
  killTree,
  makeFingerprint,
  parseUsageOutput,
  probeAuthStatus,
  readUsageCache,
  resolveKiroLaunchChoice,
  runKiroCommand,
  writeUsageCache,
} = require('./resolve-kiro.js');
const { listModels } = require('./kiro-models.js');

const USAGE_PROBE_TIMEOUT_MS = 15_000;
const USAGE_ACTIVE_WINDOW_MS = 30 * 60 * 1000;
const USAGE_ACTIVE_TTL_MS = 5 * 60 * 1000;
const USAGE_IDLE_TTL_MS = 60 * 60 * 1000;

const activeChildren = new Set();
let inflightModels = null;
let inflightUsage = null;

function trackChild(child) {
  if (!child) return;
  activeChildren.add(child);
  child.once('exit', () => activeChildren.delete(child));
}

function stopActiveChildren() {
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

function getEffectiveUsageTtlMs(cache, nowMs) {
  const lastActiveAt = cache && typeof cache.lastActiveAt === 'number' ? cache.lastActiveAt : 0;
  const isActive = lastActiveAt > 0 && nowMs - lastActiveAt <= USAGE_ACTIVE_WINDOW_MS;
  return isActive ? USAGE_ACTIVE_TTL_MS : USAGE_IDLE_TTL_MS;
}

function fingerprintFromAuth(auth) {
  if (!auth || auth.state !== 'signed-in') return null;
  if (typeof auth.identity === 'string' && auth.identity.trim()) {
    return makeFingerprint(auth.identity.trim());
  }
  return makeFingerprint(auth.method || 'signed-in');
}

async function fetchUsageInternal({ force = false } = {}) {
  const choice = resolveKiroLaunchChoice({ onSpawn: trackChild });
  if (!choice.path) {
    return {
      ok: false,
      error: choice.source === 'chosen' ? 'chosen-unavailable' : 'not-installed',
      usage: null,
      detail: null,
    };
  }

  const auth = await probeAuthStatus(choice.path, { onSpawn: trackChild });
  if (auth && auth.state === 'signed-out') {
    return { ok: false, error: 'not-signed-in', usage: null, detail: null };
  }
  const currentFingerprint = fingerprintFromAuth(auth);

  const nowMs = Date.now();
  const cached = readUsageCache();
  const sameAccount = Boolean(
    cached &&
    currentFingerprint &&
    cached.accountFingerprint &&
    cached.accountFingerprint === currentFingerprint,
  );
  if (!force && sameAccount && cached.usage && typeof cached.updatedAt === 'number') {
    const ttlMs = getEffectiveUsageTtlMs(cached, nowMs);
    if (nowMs - cached.updatedAt < ttlMs) {
      return {
        ok: true,
        cached: true,
        usage: cached.usage,
        detail: cached.detail || null,
      };
    }
  }

  if (inflightUsage) {
    return inflightUsage;
  }

  inflightUsage = (async () => {
    const res = await runKiroCommand(
      choice.path,
      ['chat', '--no-interactive', '--agent-engine', 'v2', '/usage'],
      USAGE_PROBE_TIMEOUT_MS,
      { cwd: os.tmpdir(), onSpawn: trackChild },
    );
    if (res.timedOut) {
      const err = new Error('Timed out while reading Kiro credit usage.');
      err.code = -32001;
      err.data = { reason: 'usage-timeout' };
      throw err;
    }
    const parsed = parseUsageOutput(res.stdout, Date.now());
    if (!parsed) {
      return {
        ok: false,
        error: res.ok ? 'unparseable' : 'exec-failed',
        message: (res.stderr || res.stdout || '').trim().slice(0, 200) || null,
        usage: sameAccount && cached.usage ? cached.usage : null,
        detail: sameAccount && cached.detail ? cached.detail : null,
        stale: Boolean(sameAccount && cached.usage),
      };
    }

    const nextCache = {
      ...(sameAccount && cached ? cached : (cached && typeof cached.lastActiveAt === 'number' ? { lastActiveAt: cached.lastActiveAt } : {})),
      accountFingerprint: currentFingerprint,
      updatedAt: parsed.usage.updatedAt,
      usage: parsed.usage,
      detail: parsed.detail,
    };
    writeUsageCache(nextCache);

    return {
      ok: true,
      cached: false,
      usage: parsed.usage,
      detail: parsed.detail,
    };
  })().finally(() => {
    inflightUsage = null;
  });

  return inflightUsage;
}

const handlers = {
  async detect(params) {
    const locale = params && typeof params.locale === 'string' ? params.locale : undefined;
    return detectKiro({ locale, onSpawn: trackChild });
  },
  async listModels(params) {
    if (inflightModels) return inflightModels;
    const sessionId = params && typeof params.sessionId === 'string' ? params.sessionId : undefined;
    inflightModels = listModels({ sessionId }, { onSpawn: trackChild })
      .finally(() => { inflightModels = null; });
    return inflightModels;
  },
  async usage(params, request) {
    const force = Boolean(
      (request && request.cindy && request.cindy.retryTimedOutUsage)
      || (params && params.force),
    );
    const result = await fetchUsageInternal({ force });
    return result && result.usage ? result.usage : null;
  },
  async usageDetail(params) {
    try {
      return await fetchUsageInternal({ force: Boolean(params && params.force) });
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
  async accountStatus() {
    const status = await detectKiro({ onSpawn: trackChild });
    if (!status || !status.installed) return null;
    if (status.reason === 'not-signed-in' || (status.auth && status.auth.state === 'signed-out')) {
      return { state: 'signed-out' };
    }
    if (!status.available || !status.auth || status.auth.state === 'unknown') return null;

    const identity = {};
    if (typeof status.auth.identity === 'string' && status.auth.identity.trim()) {
      const raw = status.auth.identity.trim();
      if (raw.includes('@')) identity.email = raw;
      else identity.detail = raw;
    }
    const fingerprint = fingerprintFromAuth(status.auth);
    const cached = readUsageCache();
    const sameAccount = Boolean(
      cached &&
      fingerprint &&
      cached.accountFingerprint &&
      cached.accountFingerprint === fingerprint,
    );
    const plan = sameAccount && cached.detail && typeof cached.detail.plan === 'string'
      ? cached.detail.plan
      : null;

    return {
      state: 'signed-in',
      ...(Object.keys(identity).length > 0 ? { identity } : {}),
      ...(plan ? { plan } : {}),
      ...(fingerprint ? { fingerprint } : {}),
    };
  },
  async setKiroPath(params) {
    return chooseKiro(params && params.path, { onSpawn: trackChild });
  },
  async clearKiroPath() {
    return clearChosenKiro();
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

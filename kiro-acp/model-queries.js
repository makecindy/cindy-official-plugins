'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { probeAuthStatus, resolveKiroLaunchChoice } = require('./resolve-kiro.js');
const { accountDirProblem, buildAccountEnv, cindyStoreDirOf, hasVerifiedIsolatedSignIn } = require('./kiro-account-dir.js');
const { listModels } = require('./kiro-models.js');

const failure = reason => ({ supported: false, reason });
const changed = () => failure('account-changed');

// Match the directory object observed by Cindy's account operation. Allow OS
// aliases above it (e.g. /var on macOS), but never redirect a store via links.
function directoryId(key) {
  if (key === 'default') return key;
  try {
    if (accountDirProblem(key) || path.resolve(key) !== key) return null;
    const stat = fs.lstatSync(key);
    if (!stat.isDirectory()) return null;
    const real = fs.realpathSync(key);
    if (real === fs.realpathSync(os.homedir()) || real === path.parse(real).root) return null;
    const env = buildAccountEnv(key, {});
    const roots = [...Object.values(env), cindyStoreDirOf(key),
      path.join(key, '.local/share/kiro-cli'), path.join(key, 'Library/Application Support/kiro-cli')];
    for (const root of roots) {
      let current = key;
      for (const part of path.relative(key, root).split(path.sep)) {
        current = path.join(current, part);
        const info = fs.lstatSync(current, { throwIfNoEntry: false });
        if (!info) break;
        if (!info.isDirectory()) return null;
      }
    }
    return JSON.stringify([real, stat.dev, stat.ino, stat.birthtimeMs]);
  } catch {
    return null;
  }
}

function createModelQueries(onSpawn, fingerprintFromAuth) {
  // Replacing the scope object invalidates even A -> B -> A observations.
  const scopes = new Map();
  let cli;
  let sequence = 0;

  function reset() {
    scopes.clear();
    cli = undefined;
  }

  function begin(key, replace = false) {
    const current = resolveKiroLaunchChoice().path;
    if (cli !== current) reset();
    cli = current;
    const dir = directoryId(key);
    let scope = scopes.get(key);
    if (!scope || replace || scope.dir !== dir) {
      // A parent alias can name the same directory. A fresh observation via
      // that alias must retire the previous spelling, including its sessions.
      if (dir && key !== 'default') {
        for (const [other, candidate] of scopes) {
          if (other !== key && candidate.dir === dir) scopes.delete(other);
        }
      }
      scope = { key, dir, cli, epoch: randomUUID(), pending: new Map(), sessions: new Map(), catalog: null, catalogAt: 0, catalogOrder: 0 };
      scopes.set(key, scope);
    }
    return scope;
  }

  function valid(scope) {
    if (scopes.get(scope.key) !== scope) return false;
    if (resolveKiroLaunchChoice().path !== scope.cli) {
      reset();
      return false;
    }
    if (!scope.dir || directoryId(scope.key) !== scope.dir ||
        (scope.key !== 'default' && !hasVerifiedIsolatedSignIn(scope.key))) {
      scopes.delete(scope.key);
      return false;
    }
    return true;
  }

  function observe(scope, file, auth, confirm = false, version) {
    if (!valid(scope)) return null;
    const fingerprint = fingerprintFromAuth(auth);
    if (!fingerprint || !file || file !== scope.cli) {
      scopes.delete(scope.key);
      return null;
    }
    if ((scope.fingerprint && scope.fingerprint !== fingerprint) ||
        (version && scope.version && version !== scope.version)) {
      scope = begin(scope.key, true);
    }
    scope.fingerprint = fingerprint;
    if (confirm) scope.confirmed = true;
    if (version) scope.version = version;
    return scope;
  }

  function binding(scope) {
    if (!scope || scope.key !== 'default' || !scope.version) return {};
    const owner = createHash('sha256').update(JSON.stringify([scope.cli, scope.version, scope.fingerprint])).digest('hex');
    return { modelOwner: owner, modelEpoch: scope.epoch };
  }

  async function check(scope, options, deadline) {
    const remaining = deadline - performance.now();
    if (remaining <= 0 || !valid(scope)) return changed();
    const auth = await probeAuthStatus(scope.cli, {
      ...options, authTimeoutMs: Math.max(1, Math.min(10000, Math.floor(remaining / 2))),
    });
    if (performance.now() >= deadline || scopes.get(scope.key) !== scope) return changed();
    const observed = observe(scope, scope.cli, auth);
    if (!observed && fingerprintFromAuth(auth)) return changed();
    if (!observed) return failure(auth?.state === 'signed-out' ? 'not-signed-in' : 'auth-unverified');
    return observed === scope ? null : changed();
  }

  function catalogOf(key) {
    const scope = scopes.get(key);
    if (!scope || !scope.catalog || scope.login || !valid(scope)) return null;
    return { supported: true, ...scope.catalog, catalogAt: scope.catalogAt };
  }

  async function query(params = {}, queryOptions = {}) {
    const deadlineMs = typeof queryOptions?.deadlineMs === 'number' && Number.isFinite(queryOptions.deadlineMs)
      ? Math.min(68000, Math.max(1, queryOptions.deadlineMs))
      : 68000;
    const deadline = performance.now() + deadlineMs;
    const order = ++sequence;
    const explicit = Object.hasOwn(params, 'accountDir');
    const key = explicit ? params.accountDir : 'default';
    if (explicit && (typeof key !== 'string' || !path.isAbsolute(key))) return failure('invalid-account-dir');
    if (explicit && !scopes.has(key)) {
      return failure(directoryId(key) ? 'account-unverified' : 'invalid-account-dir');
    }
    const scope = begin(key);
    if (!scope.dir) {
      scopes.delete(key);
      return failure('invalid-account-dir');
    }
    if (!scope.cli) return failure('not-installed');

    if (scope.login) return failure('account-unverified');
    if (explicit && (!scope.confirmed || !valid(scope))) return failure('account-unverified');
    if (params.modelEpoch && params.modelEpoch !== scope.epoch) return changed();
    const reuseFreshMs = typeof queryOptions?.reuseFreshMs === 'number' && Number.isFinite(queryOptions.reuseFreshMs)
      ? Math.max(0, queryOptions.reuseFreshMs)
      : 0;
    if (reuseFreshMs > 0 && scope.catalog && Date.now() - scope.catalogAt < reuseFreshMs && valid(scope)) {
      return { supported: true, ...scope.catalog, ...binding(scope) };
    }
    const options = { kiroPath: scope.cli, env: explicit ? buildAccountEnv(key) : process.env, onSpawn };
    const problem = await check(scope, options, deadline);
    if (problem || !valid(scope)) return problem || changed();

    const requested = typeof params.sessionId === 'string' ? params.sessionId : '';
    const catalogOnly = params.catalogOnly === true;
    const id = JSON.stringify([catalogOnly, requested]);
    const pending = scope.pending.get(id);
    if (pending) return pending;
    const verified = scope.sessions.get(requested)?.result;
    const sessionId = requested && verified?.sessionId === requested ? requested : undefined;
    async function run() {
      const result = await listModels({ sessionId }, {
        ...options, catalogOnly, verified, probeTimeoutMs: Math.min(60000, Math.max(1, deadline - performance.now() - 4000)),
      }).catch(() => failure('probe-failed'));
      if (!valid(scope)) return changed();
      if (result.reason === 'not-signed-in') {
        scopes.delete(key);
        return result;
      }
      const issue = await check(scope, options, deadline);
      if (issue || !valid(scope) || performance.now() >= deadline) return issue || changed();
      if (!result.supported) return result;
      if (!result.models.length) return failure('empty-catalog');
      if (!catalogOnly) {
        if (order >= (scope.catalogOrder || 0)) {
          scope.catalog = {
            models: result.models,
            ...(Array.isArray(result.modes) && result.modes.length ? { modes: result.modes } : {}),
            ...(typeof result.defaultMode === 'string' ? { defaultMode: result.defaultMode } : {}),
            ...(typeof result.sessionId === 'string' && result.sessionId ? { sessionId: result.sessionId } : {}),
          };
          scope.catalogAt = Date.now();
          scope.catalogOrder = order;
        }
        for (const alias of new Set([requested, result.sessionId])) {
          // A late response may still serve its caller, never overwrite a newer alias.
          if (alias === undefined || scope.sessions.get(alias)?.order > order) continue;
          scope.sessions.delete(alias);
          scope.sessions.set(alias, { order, result });
        }
        while (scope.sessions.size > 32) scope.sessions.delete(scope.sessions.keys().next().value);
      }
      return { ...result, ...binding(scope) };
    }
    const promise = run().finally(() => {
      if (scope.pending.get(id) === promise) scope.pending.delete(id);
    });
    scope.pending.set(id, promise);
    return promise;
  }

  return {
    begin, observe, binding, reset, catalogOf,
    invalidate: key => scopes.delete(key),
    query: (params, queryOptions) => query(params, queryOptions).catch(() => failure('probe-failed')),
  };
}

module.exports = { createModelQueries };

// Locate only this installation's approved, update-stable PR Skill, and sync
// explicit user-authorized auto-merge policies for the pre-run gate. The
// scheduler must lose access to the hook if the user disables or removes this plugin.
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const readline = require('node:readline');
const { execFile } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { promisify } = require('node:util');

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ACTOR_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
const MERGE_METHODS = new Set(['merge', 'squash', 'rebase']);
const POLICY_VERSION = 1;
const POLICY_FILENAME = '.auto-merge-policy.json';
const RATE_LIMIT_FILENAME = '.rate-limit.json';
const RATE_LIMIT_BUCKETS = new Set(['graphql', 'rest']);
const MAX_SHARED_RATE_LIMIT_MS = 2 * 60 * 60_000;
const GATE_ACTIONS = new Set(['last_result', 'ack', 'resume', 'wait']);
const MAX_GATE_RESUME_CHARS = 1000;
const MAX_GATE_PLAN_BYTES = 32 * 1024;
let gateModulePromise = null;

function followSkillDir(installation) {
  const id = path.basename(installation);
  const namespace = path.basename(path.dirname(installation));
  const namespaced = path.basename(path.dirname(path.dirname(installation))) === '_ns';
  const brain = namespaced ? path.resolve(installation, '../../..') : path.dirname(installation);
  if (id !== 'cindy-github' || path.basename(brain) !== 'cindy-brain') throw new Error('Unknown plugin installation');
  const state = path.join(path.dirname(brain), 'ghost-install-state');
  const storage = namespaced ? (namespace === '_root' ? '_root' : '_ns__' + namespace) + '__' + id : id;
  const dir = path.join(state, 'agent-skills', 'skills', storage + '--pr');
  const snapshots = path.join(state, 'skill-snapshots', ...(namespaced ? ['_ns', namespace] : []), id);
  const target = fs.realpathSync(dir);
  const relative = path.relative(snapshots, target).split(path.sep);
  if (relative.length !== 3 || relative[0] === '..' || relative[1] !== 'skills' || relative[2] !== 'pr')
    throw new Error('Approved PR Skill unavailable');
  fs.accessSync(path.join(dir, 'scripts', 'pr-heartbeat-gate.mjs'), fs.constants.R_OK);
  fs.accessSync(path.join(dir, 'scripts', 'pr-node.cjs'), fs.constants.R_OK);
  return dir;
}

function defaultPrStateDir(env = process.env) {
  const configured = typeof env.CINDY_PR_STATE_DIR === 'string' ? env.CINDY_PR_STATE_DIR.trim() : '';
  return configured || path.join(os.homedir(), '.cache', 'cindy-pr');
}

function autoMergePolicyPath(stateDir = defaultPrStateDir()) {
  return path.join(stateDir, POLICY_FILENAME);
}

function emptyPolicy() {
  return { version: POLICY_VERSION, prs: {}, repos: {} };
}

function readAutoMergePolicy(stateDir = defaultPrStateDir()) {
  try {
    const raw = JSON.parse(fs.readFileSync(autoMergePolicyPath(stateDir), 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyPolicy();
    const out = {
      version: POLICY_VERSION,
      prs: raw.prs && typeof raw.prs === 'object' && !Array.isArray(raw.prs) ? { ...raw.prs } : {},
      repos: raw.repos && typeof raw.repos === 'object' && !Array.isArray(raw.repos) ? { ...raw.repos } : {},
    };
    if (
      raw.global &&
      typeof raw.global === 'object' &&
      !Array.isArray(raw.global) &&
      (raw.global.enabled === true || raw.global.readyAction === 'silent')
    ) {
      out.global = { ...raw.global };
    }
    return out;
  } catch {
    return emptyPolicy();
  }
}

function writePolicyAtomic(file, policy) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(policy, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

function normalizeRepo(value) {
  const repo = typeof value === 'string' ? value.trim() : '';
  if (!REPO_RE.test(repo)) throw new Error('Invalid repo');
  return repo.toLowerCase();
}

function normalizeActor(value) {
  const actor = typeof value === 'string' ? value.trim() : '';
  if (!ACTOR_RE.test(actor)) throw new Error('Invalid actor');
  return actor.toLowerCase();
}

function normalizeBase(value) {
  const base = typeof value === 'string' ? value.trim() : '';
  if (!base || base.length > 255 || /[\r\n\s]/.test(base)) throw new Error('Invalid base branch');
  return base;
}

function updateAutoMergePolicyFile(params, stateDir = defaultPrStateDir()) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new Error('Invalid policy update');
  }
  const op = params.op;
  const policy = readAutoMergePolicy(stateDir);
  const authorizedAt = Number.isFinite(Number(params.authorizedAt)) ? Number(params.authorizedAt) : Date.now();

  if (op === 'set-global') {
    const actor = normalizeActor(params.actor);
    policy.global = { enabled: true, readyAction: 'merge', actor, authorizedAt };
    writePolicyAtomic(autoMergePolicyPath(stateDir), policy);
    return { ok: true, op };
  }
  if (op === 'silent-global') {
    policy.global = { enabled: false, readyAction: 'silent', updatedAt: authorizedAt };
    writePolicyAtomic(autoMergePolicyPath(stateDir), policy);
    return { ok: true, op };
  }
  if (op === 'clear-global') {
    delete policy.global;
    writePolicyAtomic(autoMergePolicyPath(stateDir), policy);
    return { ok: true, op };
  }

  const repo = normalizeRepo(params.repo);

  if (op === 'set-pr') {
    const number = Number(params.number);
    if (!Number.isInteger(number) || number <= 0) throw new Error('Invalid PR number');
    const actor = normalizeActor(params.actor);
    const base = normalizeBase(params.base);
    const method = typeof params.method === 'string' && MERGE_METHODS.has(params.method.toLowerCase())
      ? params.method.toLowerCase()
      : undefined;
    policy.prs[`${repo}#${number}`] = {
      repo,
      number,
      enabled: true,
      readyAction: 'merge',
      actor,
      base,
      ...(method ? { method } : {}),
      authorizedAt,
    };
  } else if (op === 'deny-pr') {
    const number = Number(params.number);
    if (!Number.isInteger(number) || number <= 0) throw new Error('Invalid PR number');
    policy.prs[`${repo}#${number}`] = {
      repo,
      number,
      enabled: false,
      readyAction: 'notify',
      updatedAt: authorizedAt,
    };
  } else if (op === 'silent-pr') {
    const number = Number(params.number);
    if (!Number.isInteger(number) || number <= 0) throw new Error('Invalid PR number');
    policy.prs[`${repo}#${number}`] = {
      repo,
      number,
      enabled: false,
      readyAction: 'silent',
      updatedAt: authorizedAt,
    };
  } else if (op === 'clear-pr') {
    const number = Number(params.number);
    if (!Number.isInteger(number) || number <= 0) throw new Error('Invalid PR number');
    delete policy.prs[`${repo}#${number}`];
  } else if (op === 'set-repo') {
    const actor = normalizeActor(params.actor);
    policy.repos[repo] = { repo, enabled: true, readyAction: 'merge', actor, authorizedAt };
  } else if (op === 'deny-repo') {
    policy.repos[repo] = { repo, enabled: false, readyAction: 'notify', updatedAt: authorizedAt };
  } else if (op === 'silent-repo') {
    policy.repos[repo] = { repo, enabled: false, readyAction: 'silent', updatedAt: authorizedAt };
  } else if (op === 'clear-repo') {
    delete policy.repos[repo];
  } else {
    throw new Error('Unsupported policy operation');
  }

  writePolicyAtomic(autoMergePolicyPath(stateDir), policy);
  return { ok: true, op, repo };
}

function rateLimitStatePath(stateDir = defaultPrStateDir()) {
  return path.join(stateDir, RATE_LIMIT_FILENAME);
}

function clampRateLimitTime(value, now) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(n, now + MAX_SHARED_RATE_LIMIT_MS);
}

function sanitizeBucketEntry(raw, now) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const until = clampRateLimitTime(raw.until, now);
  const resetAt = clampRateLimitTime(raw.resetAt, now);
  const remaining = Number.isFinite(Number(raw.remaining)) && Number(raw.remaining) >= 0
    ? Math.floor(Number(raw.remaining))
    : null;
  const limit = Number.isFinite(Number(raw.limit)) && Number(raw.limit) > 0
    ? Math.floor(Number(raw.limit))
    : null;
  const updatedAt = Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : now;
  const reportedAt = Number.isFinite(Number(raw.reportedAt)) ? Number(raw.reportedAt) : 0;
  const reportedBy = typeof raw.reportedBy === 'string' ? raw.reportedBy.slice(0, 120) : null;
  const summary = typeof raw.summary === 'string' ? raw.summary.slice(0, 200) : null;
  return {
    until,
    ...(remaining !== null ? { remaining } : {}),
    ...(limit !== null ? { limit } : {}),
    ...(resetAt > 0 ? { resetAt } : {}),
    ...(reportedAt > 0 ? { reportedAt } : {}),
    ...(reportedBy ? { reportedBy } : {}),
    ...(summary ? { summary } : {}),
    updatedAt,
  };
}

function readRateLimitState(stateDir = defaultPrStateDir(), now = Date.now()) {
  const empty = () => ({ version: 2, until: 0, buckets: { graphql: { until: 0 }, rest: { until: 0 } } });
  try {
    const raw = JSON.parse(fs.readFileSync(rateLimitStatePath(stateDir), 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return empty();
    const buckets = { graphql: { until: 0 }, rest: { until: 0 } };
    if (raw.buckets && typeof raw.buckets === 'object' && !Array.isArray(raw.buckets)) {
      for (const name of RATE_LIMIT_BUCKETS) {
        const entry = sanitizeBucketEntry(raw.buckets[name], now);
        if (entry) buckets[name] = entry;
      }
    }
    const legacyUntil = clampRateLimitTime(raw.until, now);
    const legacyBuckets = raw.bucket === 'all' ? RATE_LIMIT_BUCKETS :
      [RATE_LIMIT_BUCKETS.has(raw.bucket) ? raw.bucket : 'graphql'];
    for (const name of legacyBuckets) {
      if (legacyUntil <= now || buckets[name].until >= legacyUntil) continue;
      buckets[name] = {
        ...buckets[name],
        until: legacyUntil,
        reportedAt: Number(raw.reportedAt) || 0,
        reportedBy: typeof raw.reportedBy === 'string' ? raw.reportedBy.slice(0, 120) : null,
        summary: typeof raw.summary === 'string' ? raw.summary.slice(0, 200) : 'GitHub API rate limit reached',
        updatedAt: Number(raw.updatedAt) || now,
      };
    }
    return { version: 2, until: buckets.graphql.until > now ? buckets.graphql.until : 0, buckets };
  } catch {
    return empty();
  }
}

async function recordRateLimitState(params, stateDir = defaultPrStateDir(), now = Date.now()) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new Error('Invalid rate-limit update');
  }
  if (params.bucket !== undefined && (typeof params.bucket !== 'string' || !RATE_LIMIT_BUCKETS.has(params.bucket))) {
    throw new Error('Invalid rate-limit bucket');
  }
  const bucket = params.bucket || 'graphql';
  const { withRateLimitWriteLock } = require('../skills/pr/scripts/lib/rate-limit-lock.cjs');
  const file = rateLimitStatePath(stateDir);
  return withRateLimitWriteLock(file, () => {
    const current = readRateLimitState(stateDir, now);
    const prevBucket = current.buckets[bucket] || {};
    const incomingUntil = clampRateLimitTime(params.until, now);
    const prevUntil = Number(prevBucket.until) > now ? Number(prevBucket.until) : 0;
    const mergedUntil = incomingUntil > now ? Math.max(prevUntil, incomingUntil) : prevUntil;
    const nextBucket = sanitizeBucketEntry({
      ...prevBucket,
      ...params,
      until: mergedUntil,
      updatedAt: now,
    }, now);
    const buckets = { ...current.buckets, [bucket]: nextBucket };
    // Keep top-level until synchronized with graphql exhaustion so legacy pr-heartbeat-gate readers stay protected.
    const graphql = buckets.graphql;
    const topUntil = graphql.until > now ? graphql.until : 0;
    const nextDoc = {
      version: 2,
      until: topUntil,
      ...(topUntil > 0 ? {
        bucket: 'graphql',
        reportedAt: graphql.reportedAt || now,
        reportedBy: graphql.reportedBy || 'cindy-github',
        summary: graphql.summary || 'GitHub API rate limit reached',
      } : {}),
      updatedAt: now,
      buckets,
    };
    writePolicyAtomic(file, nextDoc);
    return { ok: true, version: 2, bucket, until: topUntil, buckets };
  });
}

function readPrRuleIssue(params, stateDir = defaultPrStateDir()) {
  const { repo, number, rule, scheduleId } = params ?? {};
  if (typeof repo !== 'string' || !REPO_RE.test(repo) || !Number.isSafeInteger(number) || number <= 0) return null;
  try {
    const key = repo.includes('__') ? '~' + encodeURIComponent(repo) : repo.replace('/', '__');
    const state = JSON.parse(fs.readFileSync(path.join(stateDir, key + '-' + number + '.json'), 'utf8'));
    const issues = ['rule-failed', 'author-is-viewer', 'author-unverified', 'snapshot-truncated'];
    return state.followRule === rule && state.followStartId === scheduleId && typeof scheduleId === 'string' && issues.includes(state.ruleIssue)
      ? { issue: state.ruleIssue } : null;
  } catch (_) { return null; }
}

async function prRuleViewer() {
  const { stdout } = await promisify(execFile)('gh', ['api', '--hostname', 'github.com', 'user', '--jq', '.login'], {
    encoding: 'utf8', timeout: 5000, maxBuffer: 16384, windowsHide: true,
  }).catch(() => ({ stdout: '' }));
  return { login: ACTOR_RE.test(stdout.trim()) ? stdout.trim() : null };
}

function resolveBundledPrGateScript() {
  const gateScript = path.resolve(__dirname, '..', 'skills', 'pr', 'scripts', 'pr-heartbeat-gate.mjs');
  fs.accessSync(gateScript, fs.constants.R_OK);
  return gateScript;
}

function loadBundledPrGateModule() {
  if (!gateModulePromise) {
    gateModulePromise = Promise.resolve()
      .then(() => import(pathToFileURL(resolveBundledPrGateScript()).href))
      .catch((error) => {
        gateModulePromise = null;
        throw error;
      });
  }
  return gateModulePromise;
}

/**
 * Execute local-only `pr-heartbeat-gate.mjs` state commands (`--last-result`, `--ack`, `--resume`,
 * `--wait`) directly in-process via the exported `runGate` entry so it works in packaged Cindy
 * builds (where Electron RunAsNode is disabled and `process.execPath` is not a Node binary)
 * without needing agent shell access to external skill or cache directories.
 */
async function runPrGateAction(params, stateDir = defaultPrStateDir()) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new Error('Invalid gate action params');
  }
  const repo = normalizeRepo(params.repo);
  const pr = Number(params.pr);
  if (!Number.isSafeInteger(pr) || pr <= 0) throw new Error('Invalid PR number');
  const action = typeof params.action === 'string' ? params.action.trim() : '';
  if (!GATE_ACTIONS.has(action)) {
    throw new Error('Invalid action: expected one of last_result, ack, resume, wait');
  }

  const prUrl = `https://github.com/${repo}/pull/${pr}`;
  const argv = [prUrl, '--json'];
  let tempDir = null;

  if (action === 'last_result') {
    argv.push('--last-result');
  } else if (action === 'ack') {
    argv.push('--ack');
  } else if (action === 'resume') {
    const rawReason = typeof params.reason === 'string' ? params.reason : '';
    if (rawReason.includes('\0')) throw new Error('Invalid resume reason');
    const reason = rawReason.trim();
    if (!reason || reason.length > MAX_GATE_RESUME_CHARS) {
      throw new Error(`resume action requires a non-empty reason (<= ${MAX_GATE_RESUME_CHARS} chars)`);
    }
    argv.push('--resume', reason);
  } else if (action === 'wait') {
    if (!params.plan || typeof params.plan !== 'object' || Array.isArray(params.plan)) {
      throw new Error('wait action requires a plan object');
    }
    const serialized = JSON.stringify(params.plan);
    if (!serialized || Buffer.byteLength(serialized, 'utf8') > MAX_GATE_PLAN_BYTES) {
      throw new Error(`wait plan exceeds ${MAX_GATE_PLAN_BYTES} bytes`);
    }
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-pr-wait-'));
    const planFile = path.join(tempDir, 'plan.json');
    fs.writeFileSync(planFile, serialized, { encoding: 'utf8', mode: 0o600 });
    argv.push('--wait', planFile);
  }

  try {
    const childEnv = { ...process.env };
    for (const key of Object.keys(childEnv)) {
      if (key.toUpperCase() === 'CINDY_PR_STATE_DIR') delete childEnv[key];
    }
    childEnv.CINDY_PR_STATE_DIR = stateDir;

    const { runGate } = await loadBundledPrGateModule();
    if (typeof runGate !== 'function') {
      throw new Error('Bundled pr-heartbeat-gate.mjs does not export runGate');
    }
    let stdout = '';
    let stderr = '';
    const exitCode = await runGate(argv, {
      env: childEnv,
      readTrigger: async () => null,
      out: (chunk) => { stdout += String(chunk); },
      err: (chunk) => { stderr += String(chunk); },
    });

    let receipt = null;
    const trimmedOut = stdout.trim();
    if (trimmedOut) {
      try { receipt = JSON.parse(trimmedOut); } catch { /* plain text output */ }
    }
    if (exitCode !== 0) {
      const msg = stderr.trim() || `pr-heartbeat-gate exited with code ${exitCode}`;
      return { ok: false, exitCode, error: msg, ...(receipt ? { receipt } : {}) };
    }
    return { ok: true, exitCode: 0, ...(receipt ? { receipt } : { output: trimmedOut }) };
  } finally {
    if (tempDir) {
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
    }
  }
}

// Cindy loads this entry through its own bootstrap instead of running it as Node main.
if (require.main === module || globalThis.__CINDY_NODE__) {
  readline.createInterface({ input: process.stdin }).on('line', async line => {
    let req;
    try { req = JSON.parse(line); } catch { return; }
    if (!req || req.id == null) return;
    const reply = { jsonrpc: '2.0', id: req.id };
    try {
      if (req.method === 'followSkillDir') {
        reply.result = { dir: followSkillDir(path.resolve(__dirname, '..')), platform: process.platform };
      } else if (req.method === 'prRuleViewer') {
        reply.result = await prRuleViewer();
      } else if (req.method === 'readPrRuleIssue') {
        reply.result = readPrRuleIssue(req.params);
      } else if (req.method === 'syncAutoMergePolicy') {
        reply.result = updateAutoMergePolicyFile(req.params);
      } else if (req.method === 'readRateLimitState') {
        reply.result = readRateLimitState();
      } else if (req.method === 'parseActionsWorkflow') {
        reply.result = require('./actions-workflow.cjs').parseWorkflow(req.params.content);
      } else if (req.method === 'readActionsDecision') {
        reply.result = require('../skills/pr/scripts/lib/actions-gate-state.cjs')
          .readDecision(defaultPrStateDir(), req.params.cardId, req.params.scheduleId);
      } else if (req.method === 'actionsEvents') {
        reply.result = require('../skills/pr/scripts/lib/actions-events.cjs')
          .eventsForRun(req.params.run);
      } else if (req.method === 'saveActionsGate') {
        require('../skills/pr/scripts/lib/actions-gate-state.cjs').saveState(defaultPrStateDir(), req.params.cardId, req.params);
        reply.result = { ok: true };
      } else if (req.method === 'recordRateLimitState') {
        reply.result = await recordRateLimitState(req.params);
      } else if (req.method === 'prGateAction') {
        reply.result = await runPrGateAction(req.params);
      } else {
        throw new Error('Unsupported method');
      }
    } catch (error) {
      reply.error = { code: -32000, message: error.message };
    }
    process.stdout.write(JSON.stringify(reply) + '\n');
  });
}

module.exports = {
  followSkillDir,
  defaultPrStateDir,
  autoMergePolicyPath,
  readAutoMergePolicy,
  updateAutoMergePolicyFile,
  rateLimitStatePath,
  readRateLimitState,
  recordRateLimitState,
  runPrGateAction,
};

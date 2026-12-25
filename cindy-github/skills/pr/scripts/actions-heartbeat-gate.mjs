import os from 'node:os';
import path from 'node:path';
import { readSharedRateLimit, recheckPendingLine } from './pr-heartbeat-gate.mjs';
import { ghJson } from './lib/gh.mjs';
import state from './lib/actions-gate-state.cjs';
import standard from './lib/actions-events.cjs';
import { selectEvents } from './lib/actions-rule.mjs';

const stateDir = process.env.CINDY_PR_STATE_DIR?.trim() || path.join(os.homedir(), '.cache', 'cindy-pr');
const cardId = process.argv[2];
// One budget for the whole serial read, well inside the hook's 45s limit, so a
// hanging request still leaves time to stop gh, run a custom rule and save retryAt.
const OBSERVE_BUDGET_MS = Number(process.env.CINDY_ACTIONS_OBSERVE_TIMEOUT_MS) || 35_000;
const REQUEST_TIMEOUT_MS = 15_000;

function status(row) {
  return row.status === 'completed' ? row.conclusion : row.status;
}

// Repository events only ring the doorbell. A complete batch whose events all
// name other commits cannot change this run, so it needs no GitHub read.
function otherCommitsOnly(webhook, sha) {
  const events = webhook && Array.isArray(webhook.events) ? webhook.events : [];
  return events.length > 0 && !webhook.omitted && events.every(event =>
    typeof event?.headSha === 'string' && event.headSha !== '' && event.headSha.toLowerCase() !== sha.toLowerCase());
}

async function observe(checkpoint) {
  const target = 'https://api.github.com/repos/' + checkpoint.repo + '/actions/runs/' + checkpoint.runId;
  const deadline = Date.now() + OBSERVE_BUDGET_MS;
  const get = address => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('Observation timed out');
    return ghJson(address, { retries: 0, fatalExit: false, includeHeaders: true,
      timeoutMs: Math.min(REQUEST_TIMEOUT_MS, Math.ceil(remaining)) });
  };
  const run = await get(target);
  if (run.id !== checkpoint.runId || run.head_sha?.toLowerCase() !== checkpoint.sha.toLowerCase() ||
      !Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1) throw new Error('Unknown run');
  if (checkpoint.rule === 'final') {
    return { workflow: run.path || run.name || null, attempt: run.run_attempt, state: status(run),
      terminal: run.status === 'completed', approval: false, jobs: [] };
  }
  const jobs = [];
  for (let page = 1; page <= 4; page++) {
    const batch = await get(target + '/attempts/' + run.run_attempt + '/jobs?per_page=100&page=' + page);
    if (!Array.isArray(batch.jobs)) throw new Error('Jobs unavailable');
    jobs.push(...batch.jobs);
    if (batch.jobs.length < 100 || jobs.length >= batch.total_count) break;
  }
  let approval = false;
  if (run.status === 'waiting') {
    const waiting = await get(target + '/pending_deployments');
    if (!Array.isArray(waiting)) throw new Error('Approval unavailable');
    approval = waiting.some(item => item.environment && item.reviewers?.length);
  }
  return { workflow: run.path || run.name || null, attempt: run.run_attempt, state: status(run),
      terminal: run.status === 'completed', approval, jobs: jobs.filter(job => job && Number.isSafeInteger(job.id) &&
        (job.run_id === undefined || job.run_id === run.id) && (job.run_attempt === undefined || job.run_attempt === run.run_attempt))
        .map(job => ({id: job.id, name: job.name, state: status(job),
          environment: typeof job.environment === 'string' ? job.environment : job.environment?.name || null,
          steps: (job.steps || []).map(step => ({name: step.name, state: status(step)}))})) };
}

async function applySubscription(checkpoint, payload) {
  const diagnostic = payload && ['test','self-test'].includes(payload.scheduleId) && payload.scheduleId === payload.runId;
  if (!diagnostic && (!payload || payload.event !== 'schedule-pre-run' || payload.scheduleId !== checkpoint.scheduleId)) {
    return [1, 'subscription identity unavailable'];
  }
  const now = Date.now();
  const record = state.readDecision(stateDir, cardId, checkpoint.scheduleId) || {
    scheduleId: checkpoint.scheduleId, allowed: [], filtered: [], failures: 0, retryAt: 0
  };
  const save = (code, reason) => {
    if (!diagnostic) {
      record.lastResult = {code, reason, at: now};
      state.saveDecision(stateDir, cardId, record);
    }
    return [code, reason];
  };
  if (!diagnostic && now < record.retryAt) return [2, 'retry deferred'];
  const handled = new Set(checkpoint.knownNotices || []);
  record.allowed = record.allowed.filter(event => !handled.has(event.id));
  record.uncertain = (record.uncertain || []).filter(event => !handled.has(event.id));
  record.attempts ||= {};
  for (const id of handled) delete record.attempts[id];
  // Retries and undecided candidates still use this round.
  if (!diagnostic && !record.allowed.length && !(record.undecided || []).length &&
      !(checkpoint.pendingEvents || []).length && otherCommitsOnly(payload.webhook, checkpoint.sha)) {
    return [2, 'unrelated event'];
  }
  try {
    const rest = readSharedRateLimit(stateDir, now, 'rest');
    if (rest) return [2, 'REST backoff until ' + new Date(rest.until).toISOString()];
    const run = await observe(checkpoint);
    const observed = standard.eventsForRun(run);
    const seen = new Set([...handled, ...record.filtered, ...record.allowed.map(event => event.id), ...record.uncertain.map(event => event.id)]);
    // Keep a candidate that disappeared between two reads until its rule returned a decision.
    const candidates = new Map((record.undecided || []).map(event => [event.id,event]));
    for (const event of [...(checkpoint.pendingEvents || []), ...observed]) {
      if (!seen.has(event.id)) candidates.set(event.id,event);
    }
    const events = [...candidates.values()].filter(event => !seen.has(event.id));
    record.undecided = events;
    const input = {schemaVersion:1, repo:checkpoint.repo, workflow:run.workflow, runId:checkpoint.runId,
      sha:checkpoint.sha, attempt:run.attempt, target:'run', jobs:run.jobs, events};
    const ids = new Set(selectEvents(checkpoint.rule, process.argv.includes('--rule-file') && process.argv[process.argv.indexOf('--rule-file') + 1], input));
    for (const event of events) {
      if (ids.has(event.id)) record.allowed.push(event);
      else record.filtered.push(event.id);
    }
    record.undecided = [];
    record.terminal = observed.find(event => event.final)?.id || null;
    record.failures = 0;
    record.retryAt = 0;
    // A missing receipt is not proof of either delivery or loss. After three
    // opportunities retain the event as uncertain without dispatching forever.
    record.allowed = record.allowed.filter(event => {
      const attempt = record.attempts[event.id];
      if (!attempt || attempt.count < 3 || now < attempt.after) return true;
      record.uncertain.push(event);
      delete record.attempts[event.id];
      return false;
    });
    const due = record.allowed.filter(event => now >= (record.attempts[event.id]?.after || 0));
    if (!due.length) return save(2, record.allowed.length ? 'awaiting receipt' :
      record.uncertain.length ? 'delivery uncertain' : events.length ? 'filtered' : 'idle');
    // A newly due event can share the round with earlier unsent events. Count
    // every event the card can offer in that round, without resetting retries.
    for (const event of record.allowed) {
      const count = (record.attempts[event.id]?.count || 0) + 1;
      record.attempts[event.id] = { count, after: now + Math.min(3600000, 60000 * 2 ** Math.min(6, count - 1)) };
    }
    const result = save(0, 'allowed');
    const pendingLine = recheckPendingLine(payload, () =>
      !diagnostic && record.allowed.every(event => record.attempts[event.id].count <= 2));
    return [...result, pendingLine];
  } catch (error) {
    record.failures++;
    record.retryAt = now + Math.min(3600000, 60000 * 2 ** Math.min(record.failures - 1, 6));
    const denied = /HTTP (?:401|403|404)|gh auth login|GH_TOKEN|authentication required|bad credentials|not logged|no oauth token/i
      .test(String(error.stderr || '') + ' ' + error.message);
    return save(1, denied ? 'gh-auth' : /^(Rule |Choose a local rule|Custom rule requires)/.test(error.message) ? error.message : 'rule or observation failed');
  }
}

async function evaluate() {
  const checkpoint = cardId && state.readState(stateDir, cardId);
  if (!checkpoint?.rule || !checkpoint.scheduleId || process.argv[3] !== '--subscription') {
    return [1, 'subscription checkpoint unavailable'];
  }
  let payload;
  if (!process.stdin.isTTY) {
    let raw = '';
    for await (const chunk of process.stdin) {
      raw += chunk;
      if (raw.length > 65536) throw new Error('Invalid scheduler input');
    }
    if (raw.trim()) payload = JSON.parse(raw);
  }
  return applySubscription(checkpoint, payload);
}

try {
  const [code, reason, pendingLine = ''] = await evaluate();
  process.stdout.write('Actions check: ' + reason + '\n' + pendingLine);
  if (code !== 1 && !reason.startsWith('REST backoff') && reason !== 'probe unavailable') process.stdout.write('CINDY_PRECHECK_OK\n');
  process.exitCode = code;
} catch {
  process.stderr.write('Actions check: checkpoint unavailable\n');
  process.exitCode = 1;
}

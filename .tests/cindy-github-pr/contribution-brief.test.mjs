import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createContext, Script } from 'node:vm';
import { contributionBrief } from '../../cindy-github/skills/pr/scripts/lib/contribution-brief.mjs';

const plugin = new URL('../../cindy-github/', import.meta.url);
const source = new Script(readFileSync(new URL('main.js', plugin), 'utf8'));
const api = 'https://api.example.test';
const viewer = { id: 9, login: 'author' };
const other = { id: 13, login: 'reporter' };
const head = 'a'.repeat(40);
const prior = 'b'.repeat(40);
const time = '2026-10-20T10:00:00Z';
const scope = { repos: ['example/engine', 'example/editor'], closed_since: '2026-10-01' };
const engine = 'example/engine', editor = 'example/editor';
const response = (data, status = 200, headers = {}) => ({ ok: true, status, headers, body: JSON.stringify(data) });
const copy = obj => JSON.parse(JSON.stringify(obj));
const page = (nodes, totalCount = nodes.length, endCursor = null) =>
  ({ nodes, totalCount, pageInfo: { hasNextPage: Boolean(endCursor), endCursor } });
const issue = (number, repo = engine, extra = {}) => ({
  number, title: 'Example ' + number, repository_url: api + '/repos/' + repo,
  user: viewer, node_id: repo + '-' + number, state: 'open', updated_at: time, assignees: [],
  body: 'private fixture body', closed_at: extra.state === 'closed' ? time : null, ...extra,
});
const pull = (number, repo = engine, extra = {}) => issue(number, repo, { pull_request: { merged_at: null }, ...extra });
const review = (state, actor = 'User', oid = head) =>
  ({ id: actor + '-' + state, author: { login: actor === 'Bot' ? 'test-bot' : 'reviewer', __typename: actor }, state, commit: { oid } });
const thread = (id, author = 'reviewer', extra = {}) =>
  ({ id, isResolved: false, isOutdated: false, comments: page([{ id: id + author, author: { login: author, __typename: 'User' } }]), ...extra });
const check = (name, conclusion, id = 1, workflow = 1) => ({
  __typename: 'CheckRun', id: name + '-' + workflow + '-' + id, name, databaseId: id, startedAt: new Date(Date.parse(time) + id * 1000).toISOString(),
  status: conclusion ? 'COMPLETED' : 'IN_PROGRESS', conclusion,
  checkSuite: { app: { databaseId: 42 }, workflowRun: { databaseId: workflow * 10, runAttempt: 1,
    workflow: { databaseId: workflow, name: 'build' } } },
});
function details(row, { checks = [], threads = [], reviews = [], oid = head, ...extra } = {}) {
  return {
    id: row.node_id, number: row.number, updatedAt: time,
    repository: { nameWithOwner: row.repository_url.split('/repos/')[1] },
    author: { databaseId: row.user.id, login: row.user.login }, state: 'OPEN', headRefOid: head,
    isDraft: false, mergeable: 'MERGEABLE', reviewDecision: null,
    commits: { nodes: [{ commit: { oid, statusCheckRollup: { contexts: page(checks) } } }] },
    latestOpinionatedReviews: page(reviews), reviewThreads: page(threads), ...extra,
  };
}

// Run the real two-stage operation with a closed set of allowed host calls.
// No live GitHub, installed worker, user files or timers are involved.
async function run({ rows = [], args = scope, extra = {}, identity = viewer, pr = details, intercept, duringReduction } = {}) {
  const requests = [], messages = [], sideEffects = [], reductions = [];
  let handler;
  function fake(request) {
    const url = new URL(request.url);
    const q = url.searchParams.get('q');
    const vars = request.body && JSON.parse(request.body).variables;
    const { pathname } = url;
    const call = { pathname, q, page: Number(url.searchParams.get('page')), vars };
    requests.push(call);
    assert.equal(request.callId, 'brief');
    assert.equal(url.origin, api);
    if (pathname === '/graphql') {
      assert.equal(request.method, 'POST');
      const { query } = JSON.parse(request.body);
      assert.match(query, /^query ContributionBrief/);
      assert.doesNotMatch(query, /mutation\b|\bbody\b/);
      if (query.startsWith('query ContributionBriefAccess')) {
        assert.doesNotMatch(query, /\b(title|author|edges|comments)\b/);
        assert.match(query, /issues\(first:1\) \{ totalCount \}/);
        assert.match(query, /pullRequests\(first:1\) \{ totalCount \}/);
      }
    } else {
      assert.equal(request.method, 'GET');
      assert.match(pathname, /^\/(user|search\/issues|repos\/example\/(engine|editor)(\/issues\/\d+)?)$/);
    }
    const override = intercept?.(call, requests);
    if (override) return override;
    if (pathname === '/user') return response(identity);
    if (pathname === '/repos/' + engine || pathname === '/repos/' + editor) return response({ full_name: pathname.slice(7), private: false });
    if (pathname === '/search/issues') {
      assert.match(q, /^repo:example\/(editor|engine) author:@me is:(open|closed closed:>=\d{4}-\d\d-\d\d)$/);
      const per = Number(url.searchParams.get('per_page'));
      const repo = q.split(' ')[0].slice(5);
      const hits = rows.filter(r => r.user.id === identity.id && r.repository_url.endsWith('/' + repo) && q.includes('is:' + r.state));
      return response({ items: hits.slice((call.page - 1) * per, call.page * per), total_count: hits.length, incomplete_results: false },
        200, { 'x-ratelimit-remaining': '20', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 30) });
    }
    if (pathname === '/graphql') return response({ data: {
      viewer: { databaseId: identity.id, login: identity.login },
      nodes: vars.ids.map(id => pr(rows.find(r => r.node_id === id), vars)),
    } });
    return response(rows.find(r => pathname === '/repos/' + r.repository_url.split('/repos/')[1] + '/issues/' + r.number));
  }
  const cindy = {
    onHostMessage(fn) { handler = fn; },
    request: async () => ({ ok: true, context: { locale: 'en' } }),
    send(message) { messages.push(message); return Promise.resolve({ ok: false }); },
    async fetch(request) {
      try { return fake(request); }
      catch (e) { sideEffects.push(e.message); throw e; }
    },
    node: { async request({ method, params }) {
      if (method !== 'contributionBrief') { sideEffects.push(method); return { ok: false }; }
      reductions.push(copy(params));
      duringReduction?.(context);
      return { ok: true, result: contributionBrief(copy(params)) };
    } },
    host: { call(method) { sideEffects.push(method); } },
  };
  const context = createContext({
    cindy, URL, BroadcastChannel: class { postMessage() { sideEffects.push('broadcast'); } },
    fetch() { sideEffects.push('local fetch'); },
    setTimeout() { sideEffects.push('timer'); }, setInterval() { sideEffects.push('interval'); },
  });
  source.runInContext(context);
  context.API = api;
  const originalQuota = copy(context.bucketRateLimit);
  context.hostLocale = 'en'; // Skip the shared app-context timeout. Any timer below is unexpected.
  await new Promise(resolve => setImmediate(resolve));
  // The resident plugin lists existing cards on wake, before this tool is called.
  assert.ok(messages.every(m => m.type === 'fs-request' && m.op === 'list'));
  messages.length = 0;
  await handler({ type: 'tool-call', tool: 'call_tool', callId: 'brief',
    args: { name: 'get_contribution_brief', args: copy(args), ...extra } });
  assert.deepEqual(sideEffects, []);
  assert.deepEqual(copy(context.bucketRateLimit), originalQuota, 'the PR gate quota must not change');
  assert.deepEqual(messages.map(m => m.type), ['tool-result']);
  const result = copy(messages[0]);
  assert.doesNotMatch(JSON.stringify([result, reductions]), /private fixture body/);
  return { result, data: result.result?.data, requests, reductions };
}
const groups = data => [data.needs_me, data.verify, data.waiting, data.ended].flat();
const byKey = (data, key) => groups(data).find(item => item.key === key);
const partial = data => {
  assert.equal(data.complete, false);
  assert.equal(data.changes, null);
  assert.equal(data.snapshot, null);
  assert.ok(data.warnings.length);
};

test('brief: exact ownership, cross-repo keys, direct/delegated separation and packaged worker', async () => {
  const rows = [issue(7, engine, { assignees: [viewer] }), pull(7, editor), issue(8, editor, { user: other }),
    issue(9, engine, { title: 'author mentioned in a title', user: other })];
  const args = { ...scope, repos: [engine, editor.toUpperCase(), editor], delegated: [editor + '#8', engine + '#7'] };
  const { data, result, requests, reductions } = await run({ rows, args });
  assert.ok(result.ok, result.message);
  assert.equal(data.complete, true);
  assert.equal(data.comparison, 'no_baseline');
  assert.equal(data.changes, null);
  assert.deepEqual(data.needs_me.map(i => i.key), [engine + '#7']);
  assert.deepEqual(data.waiting.map(i => i.key), [editor + '#7']);
  assert.deepEqual(data.delegated.map(i => i.author), [other.login]);
  assert.equal(groups(data).length, 2);
  assert.equal(requests.filter(r => r.q).length, 4);
  assert.equal(requests.filter(r => r.vars).length, 1);
  assert.equal(requests.filter(r => r.pathname === '/user').length, 2);
  assert.equal(reductions.length, 1);
  const child = spawnSync(process.execPath, [fileURLToPath(new URL('node/follow.cjs', plugin))], {
    input: JSON.stringify({ id: 1, method: 'contributionBrief', params: reductions[0] }) + '\n', encoding: 'utf8',
  });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout).result, data);
});

test('brief: missing or broadened scope and out_file fail before I/O', async () => {
  for (const args of [{}, { repos: [] }, { repos: ['example/..'] }, { repos: ['example/engine org:other'] },
    { ...scope, closed_since: '2026-02-30' }, { ...scope, author: 'other' },
    { ...scope, delegated: ['example/outside#2'] }, { ...scope, delegated: [engine + '#2?extra'] }]) {
    const { result, requests } = await run({ args });
    assert.equal(result.ok, false);
    assert.equal(requests.length, 0);
  }
  const { result, requests } = await run({ extra: { out_file: 'do-not-write.json' } });
  assert.equal(result.ok, false);
  assert.equal(requests.length, 0);
});

test('brief: search and per-PR cursors paginate independently, with no lost cross-repo numbers', async () => {
  const rows = [...Array.from({ length: 33 }, (_, i) => issue(i + 1)), pull(1, editor), pull(2, editor)];
  const { data, requests } = await run({ rows, pr: (row, vars) => {
    if (row.number === 2) return details(row);
    return details(row, { reviewThreads: vars.threads ? page([thread('b')], 2) :
      page([thread('a', 'author')], 2, 'next-thread') });
  } });
  assert.equal(data.complete, true);
  assert.equal(groups(data).length, 35);
  assert.deepEqual(data.verify[0].threads, { active: 2, answered: 1, outdated: 0 });
  assert.ok(requests.some(r => r.q && r.page === 2));
  const queries = requests.filter(r => r.vars).map(r => r.vars);
  assert.equal(queries.length, 2);
  assert.deepEqual(queries[1], { ids: [editor + '-1'], threads: 'next-thread' });
});

test('brief: missing pages, duplicates, search cap, partial access and foreign authors disqualify comparisons', async () => {
  const incomplete = (items, total_count, extra = {}) => response({ items, total_count, incomplete_results: false, ...extra });
  for (const reply of [incomplete([], 1), incomplete([], 0, { incomplete_results: true }),
    incomplete([issue(1), issue(1)], 2), incomplete([issue(3, editor)], 1),
    incomplete([issue(1, engine, { user: other })], 1), incomplete([issue(1)], 1100),
    response({ items: [], total_count: 0, incomplete_results: false }, 200,
      { 'x-github-sso': 'partial-results; organizations=123,456' }), response({}, 422)]) {
    const { data } = await run({ intercept: c => c.q?.includes('engine author:@me is:open') && reply });
    partial(data);
  }
  const rows = Array.from({ length: 61 }, (_, i) => issue(i + 1));
  const { data } = await run({ rows });
  partial(data);
  assert.ok(data.warnings.some(w => w.code === 'item_limit'));
  assert.equal(groups(data).length, 60);
});

test('brief: stop on REST or GraphQL throttling, without writes, retries, empty success or a new baseline', async () => {
  const rows = Array.from({ length: 31 }, (_, i) => issue(i + 1));
  const previous = (await run({ rows })).data.snapshot;
  for (const [input, hit, failure] of [
    [rows, c => c.page === 2, response({}, 429, { 'retry-after': '30' })],
    [rows, c => c.q, response({ message: 'rate limit exceeded' }, 403, { 'retry-after': '60' })],
    [[pull(1)], c => c.vars, response({ data: { nodes: [] }, errors: [{ type: 'RATE_LIMITED' }] })],
  ]) {
    const { data, requests } = await run({ rows: input, args: { ...scope, previous }, intercept: c => hit(c) && failure });
    partial(data);
    assert.ok(data.warnings.some(w => w.code === 'rate_limited' && w.retry_at > Date.now()));
    assert.ok(hit(requests.at(-1)));
    assert.equal(data.needs_me, undefined);
  }
});

test('brief: latest run wins only within the same app and workflow, independent of response order', async () => {
  const green = check('tests', 'SUCCESS', 3);
  const red = check('tests', 'FAILURE', 1);
  const running = check('tests', null, 4);
  const cases = [
    [green, red], [red, green], [running, red], [check('tests', 'FAILURE', 1, 2), green],
    [{ ...red, checkSuite: { ...red.checkSuite, app: { databaseId: 7 } } }, green],
    [{ __typename: 'StatusContext', id: 'status', context: 'tests', state: 'ERROR', createdAt: time }, green],
  ];
  const { data } = await run({ rows: cases.map((_, i) => pull(i + 1)), pr: row => details(row, { checks: cases[row.number - 1] }) });
  assert.equal(data.complete, true);
  assert.deepEqual(data.waiting.map(i => i.ci.failed), [0, 0, 0]);
  assert.deepEqual(data.waiting.map(i => i.ci.pending), [0, 0, 1]);
  assert.deepEqual(data.verify.map(i => i.ci.failed), [1, 1, 1]);
  assert.equal(data.needs_me.length, 0);
});

test('brief: same-run cancellations stay distinct from failures and other workflow cancellations', async () => {
  const checks = [check('lint', 'FAILURE'), check('docs', 'CANCELLED'), check('unit', 'CANCELLED')];
  const { data } = await run({ rows: [pull(1), pull(2), pull(3)], pr: row => details(row, { checks:
    row.number === 1 ? checks : row.number === 2 ? [checks[0], check('publish', 'CANCELLED', 3, 2)] :
      [check('approval', 'ACTION_REQUIRED')] }) });
  assert.equal(data.verify[0].ci.failed, 1);
  assert.equal(data.verify[0].ci.cancelled_with_failure, 2);
  assert.deepEqual(data.verify.map(i => i.reasons), [['check_failure'], ['check_failure', 'cancelled'], ['workflow_approval']]);
  assert.equal(data.needs_me.length, 0);
});

test('brief: head skew, inaccessible or truncated connections cannot supply a clean status', async () => {
  const rows = [pull(1)];
  for (const pr of [row => details(row, { oid: prior, checks: [check('old', 'FAILURE')] }),
    row => details(row, { reviewThreads: page([], 4) }), row => details(row, { checks: [null] }),
    row => details(row, { threads: [thread('hidden', 'other', { comments: page([]) })] }),
    row => details(row, { reviewThreads: page([thread('a')], 4, 'loop') }),
    (row, vars) => details(row, vars.threads ? { headRefOid: prior, oid: prior } : { reviewThreads: page([thread('a')], 2, 'next') }),
    row => details(row, { author: { databaseId: other.id } }), () => null]) {
    const { data } = await run({ rows, pr });
    partial(data);
    assert.equal(data.verify.length, 1);
    assert.equal(data.verify[0].ci, undefined);
    assert.equal(data.needs_me.length, 0);
  }
});

test('brief: a bot approval, old change request, unanswered thread and human request have different meanings', async () => {
  const cases = [
    { reviews: [review('APPROVED', 'Bot')], reviewDecision: 'APPROVED' },
    { reviews: [review('CHANGES_REQUESTED', 'User', prior)] },
    { reviews: [review('CHANGES_REQUESTED', 'Bot')] },
    { reviews: [review('CHANGES_REQUESTED')] },
    { threads: [thread('ask')] },
    { threads: [thread('answer', viewer.login)] },
    { threads: [thread('old', 'reviewer', { isOutdated: true })] },
    { threads: [thread('done', 'reviewer', { isResolved: true })] },
    { mergeable: 'CONFLICTING' },
    { reviews: [review('APPROVED'), review('APPROVED', 'Bot')] },
  ];
  const { data } = await run({ rows: cases.map((_, i) => pull(i + 1)), pr: row => details(row, cases[row.number - 1]) });
  assert.deepEqual(data.needs_me.map(i => i.reasons), [['changes_requested'], ['merge_conflict']]);
  assert.deepEqual(data.verify.map(i => i.reasons), [['check_review_head'], ['automated_request'], ['unresolved_threads'], ['outdated_threads']]);
  assert.deepEqual(data.waiting.map(i => i.key), [1, 6, 8, 10].map(n => engine + '#' + n));
  assert.equal(data.waiting[0].reviews.bot_approvals, 1);
  assert.equal(data.waiting[0].reviews.human_approvals, 0);
  assert.equal(data.waiting.at(-1).reviews.human_approvals, 1);
  assert.equal(data.ended.length, 0);
});

test('brief: terminal states come only from verified closure facts', async () => {
  const { data, requests } = await run({ rows: [
    pull(1, engine, { state: 'closed', pull_request: { merged_at: time } }),
    pull(2, engine, { state: 'closed' }),
    issue(3, engine, { state: 'closed', state_reason: 'completed' }),
    issue(4, engine, { state: 'closed', state_reason: 'not_planned' }),
    issue(5, engine, { state: 'closed', state_reason: 'duplicate' }),
    issue(6, engine, { state: 'closed', state_reason: null }),
  ] });
  assert.deepEqual(data.ended.map(i => i.state), ['merged', 'closed_unmerged', 'completed', 'not_planned', 'duplicate', 'closed']);
  assert.equal(requests.some(r => r.vars), false);
  const { data: missing } = await run({ rows: [pull(1, engine, { state: 'closed', pull_request: {} })] });
  partial(missing);
  assert.equal(missing.ended.length, 0);
});

test('brief: identical scope compares state, head, CI and reopened threads, without inferring deletion', async () => {
  const rows = [pull(7), issue(7, editor), pull(9), issue(10, editor, { state: 'closed', state_reason: 'completed' })];
  const first = await run({ rows, pr: r => details(r, { checks: [check('check', 'FAILURE')],
    threads: [thread('thread', 'reviewer', { isResolved: true })] }) });
  const args = { ...scope, repos: [editor, engine.toUpperCase()], previous: first.data.snapshot };
  const current = [pull(7), issue(7, editor, { state: 'closed', state_reason: 'completed' }),
    pull(9, engine, { state: 'closed', pull_request: { merged_at: time } }), issue(10, editor), issue(15)];
  const pr = row => details(row, { headRefOid: prior, oid: prior, checks: [check('check', 'SUCCESS', 2)], threads: [thread('thread')] });
  const { data } = await run({ args, rows: current, pr });
  assert.equal(data.comparison, 'compared');
  const change = key => data.changes.find(c => c.key === key);
  assert.equal(change(editor + '#7').change, 'completed');
  assert.equal(change(engine + '#9').change, 'merged');
  assert.equal(change(editor + '#10').change, 'reopened');
  assert.equal(change(engine + '#15').change, 'new');
  for (const field of ['head', 'checks', 'threads']) assert.ok(change(engine + '#7').fields.includes(field));
  assert.deepEqual(byKey(data, engine + '#7').reasons, ['unresolved_threads']);
  const next = await run({ rows: current, pr, args: { ...scope, previous: data.snapshot } });
  assert.deepEqual(next.data.changes, []);
  const missing = await run({ rows: [issue(7, editor)], args });
  assert.equal(missing.data.comparison, 'missing_items');
  partial(missing.data);
  assert.ok(missing.data.warnings.some(w => w.code === 'missing_items'));
});

test('brief: invalid, truncated, different account, cutoff, delegation and repository scopes have no delta', async () => {
  const rows = [issue(7)];
  const previous = (await run({ rows })).data.snapshot;
  for (const override of [
    { repos: [engine] }, { closed_since: '2026-10-02' }, { delegated: [engine + '#7'] },
    { previous: { ...previous, complete: false } }, { previous: { ...previous, items: [] } },
    { previous: { ...previous, version: 2 } }, { previous: { ...previous, count: 2 } },
    { previous: { ...previous, items: [{ key: engine + '#7' }] } },
  ]) {
    const { data } = await run({ rows, args: { ...scope, previous, ...override } });
    assert.equal(data.changes, null);
    assert.notEqual(data.comparison, 'compared');
  }
  const switched = await run({ identity: { ...viewer, id: 111 }, args: { ...scope, previous } });
  assert.equal(switched.data.comparison, 'different_account');
  assert.equal(switched.data.changes, null);
  assert.doesNotMatch(JSON.stringify(switched.data), /Example 7/);
});

test('brief: token switch mid-read or at the tail withholds all rows', async () => {
  for (const intercept of [
    (c, requests) => c.pathname === '/user' && requests.length > 1 && response(other),
    c => c.vars && response({ data: { viewer: { databaseId: other.id, login: other.login }, nodes: [] } }),
  ]) {
    const { data, reductions } = await run({ rows: [pull(7)], intercept });
    partial(data);
    assert.ok(data.warnings.some(w => w.code === 'identity_changed'));
    assert.doesNotMatch(JSON.stringify(data), /Example 7/);
    assert.equal(reductions.length, 0);
  }
});

test('brief: denied access and expired credentials are not evidence of a different account', async () => {
  for (const [hit, failure, code] of [
    [c => c.q, response({}, 403), 'partial_access'],
    [c => c.q, response({}, 403, { 'x-github-sso': 'required' }), 'partial_access'],
    [c => c.vars, response({ errors: [{ type: 'INSUFFICIENT_SCOPES' }] }), 'partial_access'],
    [c => c.vars, response({ errors: [{ type: 'FORBIDDEN' }] }), 'partial_access'],
    [(c, requests) => c.pathname === '/user' && requests.length > 1, response({}, 401), 'identity_unverified'],
  ]) {
    const { data, reductions, requests } = await run({ rows: [pull(7)], intercept: (c, seen) => hit(c, seen) && failure });
    partial(data);
    assert.equal(data.needs_me, undefined);
    assert.ok(data.warnings.some(w => w.code === code));
    assert.ok(!data.warnings.some(w => w.code === 'identity_changed'));
    assert.equal(reductions.length, 0);
    assert.ok(hit(requests.at(-1), requests));
  }
});

test('brief: partial SSO without organization ids, including on GraphQL, prevents an empty success', async () => {
  for (const onQuery of [false, true]) {
    const { data } = await run({ rows: [pull(7)], intercept: c => {
      const headers = { 'X-GitHub-SSO': 'partial-results' };
      if (onQuery && c.vars) return response({ data: {
        viewer: { databaseId: viewer.id, login: viewer.login }, nodes: [details(pull(7))],
      } }, 200, headers);
      if (!onQuery && c.q?.startsWith('repo:' + editor)) return response({
        items: [], total_count: 0, incomplete_results: false,
      }, 200, headers);
    } });
    partial(data);
    assert.ok(data.warnings.some(w => w.code === 'partial_access'));
  }
});

test('brief: viewer loss scrubs earlier PR identifiers from warnings as well as rows', async () => {
  const rows = [pull(731)];
  for (const end of [response(other), response({}, 401), response({}, 429, { 'retry-after': '45' })]) {
    const { data, reductions } = await run({ rows, pr: () => null,
      intercept: (c, requests) => c.pathname === '/user' && requests.length > 1 && end });
    partial(data);
    assert.doesNotMatch(JSON.stringify(data), /#731|Example 731|example\/|author|details_unavailable/);
    if (end.status === 429) assert.ok(data.warnings.some(w => w.code === 'rate_limited' && w.retry_at > Date.now()));
    assert.equal(reductions.length, 0);
  }
  const { data } = await run({ rows, pr: () => null, duringReduction: ctx => ctx.observeAuthViewer(null, other.login) });
  partial(data);
  assert.equal(data.needs_me, undefined);
  assert.doesNotMatch(JSON.stringify(data), /#731|Example 731|example\/|author|details_unavailable/);
});

test('brief: a different viewer in partial GraphQL data invalidates the entire read', async () => {
  const { data, requests, reductions } = await run({ rows: [pull(5), issue(8)], intercept: c => c.vars &&
    response({ data: { viewer: { databaseId: other.id, login: other.login }, nodes: [] }, errors: [{ type: 'INTERNAL' }] }) });
  partial(data);
  assert.ok(data.warnings.some(w => w.code === 'identity_changed'));
  assert.equal(data.waiting, undefined);
  assert.equal(reductions.length, 0);
  assert.ok(requests.at(-1).vars);
});

test('brief: repository metadata alone cannot prove issue and PR access for a private scope', async () => {
  const access = { id: 'private-engine', nameWithOwner: engine, issues: { totalCount: 4 }, pullRequests: { totalCount: 1 } };
  const actor = { databaseId: viewer.id, login: viewer.login };
  const probe = (rows, node) => run({ rows, intercept: c => {
    if (c.pathname === '/repos/' + engine) return response({ full_name: engine, node_id: access.id, private: true });
    if (c.vars?.ids[0] === access.id) return response({ data: { viewer: actor, nodes: [node] } });
  } });
  for (const rows of [[], [issue(8)], [pull(5)]]) {
    for (const node of [null, { ...access, pullRequests: null }, { ...access, issues: null },
      { ...access, nameWithOwner: editor }, { ...access, id: 'other-repo' }]) {
      const { data } = await probe(rows, node);
      partial(data);
      assert.ok(data.warnings.some(w => w.code === 'partial_access' && w.where === engine));
    }
    const { data, requests } = await probe(rows, access);
    assert.equal(data.complete, true);
    assert.equal(data.snapshot.count, rows.length);
    assert.equal(requests.filter(c => c.vars?.ids.includes(access.id)).length, 1);
  }
});

test('brief: closed results outside the UTC cutoff or missing the closure timestamp cannot establish a baseline', async () => {
  for (const closed_at of ['2026-09-30T23:59:59Z', null, 'invalid']) {
    const { data } = await run({ rows: [issue(7, engine, { state: 'closed', closed_at })] });
    partial(data);
    assert.deepEqual(data.ended, []);
  }
  const { data } = await run({ rows: [issue(7, engine, { state: 'closed', closed_at: '2026-10-01T00:00:00Z' })] });
  assert.equal(data.complete, true);
  assert.equal(data.ended.length, 1);
});

test('brief: a finished connection changing while another paginates cannot prove a stable result', async () => {
  for (const changed of [[], [check('tests', 'FAILURE')], [check('tests', 'SUCCESS'), check('extra', 'FAILURE')]]) {
    const { data } = await run({ rows: [pull(1)], pr: (r, v) => details(r, {
      checks: v.threads ? changed : [check('tests', 'SUCCESS')],
      reviewThreads: v.threads ? page([thread('b')], 2) : page([thread('a')], 2, 'more'),
    }) });
    partial(data);
    assert.equal(data.verify.length, 1);
    assert.equal(data.verify[0].ci, undefined);
  }
});

test('brief: a non-adjacent repeated cursor stops before requesting the same page twice', async () => {
  let n = 0;
  const { data, requests } = await run({ rows: [pull(8)], pr: r => details(r, {
    reviewThreads: page([thread(String(n))], 7, ['a', 'b', 'a', 'c', 'd', 'e', null][n++]),
  }) });
  partial(data);
  assert.equal(requests.filter(c => c.vars).length, 3);
  assert.deepEqual(data.verify[0].reasons, ['incomplete_details']);
});

test('brief: probe non-public repositories in a single batch without exposing aggregate counts', async () => {
  const args = { ...scope, repos: [engine, editor, engine] };
  const { data, requests } = await run({ args, intercept: c => {
    if (c.pathname.startsWith('/repos/')) {
      const name = c.pathname.slice(7);
      return response({ full_name: name, node_id: 'repo-' + name, private: name === engine,
        visibility: name === engine ? 'private' : 'internal' });
    }
    if (c.vars) return response({ data: { viewer: { databaseId: viewer.id, login: viewer.login },
      nodes: c.vars.ids.map(id => ({ id, nameWithOwner: id.slice(5),
        issues: { totalCount: 1731 }, pullRequests: { totalCount: 0 } })) } });
  } });
  assert.equal(data.complete, true);
  assert.equal(data.snapshot.count, 0);
  assert.doesNotMatch(JSON.stringify(data), /totalCount|repo-example/);
  assert.deepEqual(requests.filter(c => c.vars).map(c => c.vars.ids), [['repo-' + editor, 'repo-' + engine]]);
});

test('brief: a throttled permission check stops before delegated and PR details', async () => {
  const args = { ...scope, delegated: [editor + '#79'] };
  const { data, requests, reductions } = await run({ args, rows: [pull(7)], intercept: c => {
    if (c.pathname === '/repos/' + engine) return response({ full_name: engine, node_id: 'private', private: true });
    if (c.vars?.ids[0] === 'private') return response({ errors: [{ extensions: { code: 'RATE_LIMITED' } }] },
      200, { 'retry-after': '15' });
  } });
  partial(data);
  assert.equal(data.warnings[0].code, 'rate_limited');
  assert.ok(data.warnings[0].retry_at > Date.now());
  assert.equal(data.waiting, undefined);
  assert.equal(reductions.length, 0);
  assert.deepEqual(requests.at(-1).vars.ids, ['private']);
  assert.equal(requests.some(c => c.pathname.endsWith('/79')), false);
});

for (const [label, status, payload] of [
  ['partial data', 200, { data: { viewer: { databaseId: viewer.id, login: viewer.login } }, errors: [{ type: 'INTERNAL' }] }],
  ['absent data', 200, {}],
  ['null data', 200, { data: null }],
  ['HTTP failure', 503, { message: 'unavailable' }],
]) {
  test('brief: exhausted GraphQL quota after ' + label + ' prevents the second batch', async () => {
    const rows = Array.from({ length: 7 }, (_, i) => pull(i + 1));
    const reset = Math.floor(Date.now() / 1000) + 120;
    const { data, requests, reductions } = await run({ rows, intercept: c => c.vars && response(payload, status,
      { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) }) });
    partial(data);
    assert.deepEqual(requests.filter(c => c.vars).map(c => c.vars.ids.length), [6]);
    assert.ok(data.warnings.some(w => w.code === 'rate_limited' && w.retry_at === reset * 1000));
    assert.equal(reductions.length, 0);
  });
}

test('brief: a non-2xx REST response can exhaust search or core independently', async () => {
  for (const hit of [c => c.q, c => c.pathname.startsWith('/repos/')]) {
    const reset = Math.floor(Date.now() / 1000) + 120;
    const { data, requests } = await run({ intercept: c => hit(c) && response({}, 503,
      { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) }) });
    partial(data);
    assert.equal(requests.filter(hit).length, 1);
    assert.ok(data.warnings.some(w => w.code === 'rate_limited' && w.retry_at === reset * 1000));
  }
});

test('brief: stale and untraceable approvals need verification, only current approvals count', async () => {
  const reviews = [review('APPROVED', 'User', prior), { ...review('APPROVED'), commit: null },
    review('APPROVED', 'Bot', prior), review('APPROVED'), review('APPROVED', 'Bot')];
  const { data } = await run({ rows: reviews.map((_, i) => pull(i + 1)),
    pr: row => details(row, { reviews: [reviews[row.number - 1]], reviewDecision: 'APPROVED' }) });
  assert.deepEqual(data.verify.map(i => i.key), [1, 2, 3].map(n => engine + '#' + n));
  for (const item of data.verify) {
    assert.deepEqual(item.reasons, ['check_review_head']);
    assert.equal(item.next, 'verify_evidence');
    assert.equal(item.reviews.human_approvals + item.reviews.bot_approvals, 0);
  }
  assert.deepEqual(data.waiting.map(i => [i.reviews.human_approvals, i.reviews.bot_approvals]), [[1, 0], [0, 1]]);
});

test('brief: missing assignees cannot turn a previously assigned issue into a waiting item', async () => {
  const initial = (await run({ rows: [issue(7, engine, { assignees: [viewer] })] })).data;
  const args = { ...scope, previous: initial.snapshot };
  for (const assignees of [undefined, null, [null], [{}], {}]) {
    const { data } = await run({ args, rows: [issue(7, engine, { assignee: viewer, assignees })] });
    partial(data);
    assert.deepEqual(data.verify.map(i => i.key), [engine + '#7']);
    assert.deepEqual(data.verify[0].reasons, ['assignees_unavailable']);
    assert.deepEqual(data.waiting, []);
    assert.deepEqual(data.needs_me, []);
  }
  const { data } = await run({ args, rows: [issue(7, engine, { assignee: null, assignees: [] })] });
  assert.equal(data.complete, true);
  assert.deepEqual(data.changes.map(i => [i.from, i.to]), [['needs_me', 'waiting']]);
});

test('brief: delegated closures respect the UTC cutoff and missing dates prevent a baseline', async () => {
  const args = { ...scope, delegated: [editor + '#2'] };
  for (const factory of [issue, pull]) {
    const delegated = closed_at => factory(2, editor, { user: other, state: 'closed', closed_at });
    for (const closed_at of ['2026-09-30T23:59:59Z', '2026-10-01T07:59:59+08:00']) {
      const { data } = await run({ args, rows: [delegated(closed_at)] });
      assert.deepEqual(data.delegated, []);
      assert.equal(data.snapshot.count, 0);
    }
    const { data } = await run({ args, rows: [delegated('2026-10-01T00:00:00Z')] });
    assert.equal(data.snapshot.count, 1);
    assert.deepEqual(data.delegated.map(i => i.key), args.delegated);
    for (const closed_at of [undefined, null, 'invalid']) {
      const { data: missing } = await run({ args: { ...args, previous: data.snapshot }, rows: [delegated(closed_at)] });
      partial(missing);
      assert.deepEqual(missing.delegated, []);
    }
  }
});

test('brief: the last successful search can spend its final request without exhausting core REST', async () => {
  const args = { ...scope, repos: [engine] };
  const { data, requests } = await run({ args, rows: [issue(1)], intercept: c => {
    if (c.q?.includes('is:closed')) return response({ items: [], total_count: 0, incomplete_results: false },
      200, { 'x-ratelimit-remaining': '0', 'x-ratelimit-resource': 'search' });
  } });
  assert.equal(data.complete, true);
  assert.equal(data.waiting.length, 1);
  assert.equal(requests.at(-1).pathname, '/user');
});

test('brief: delegated activity stays out of the direct change list', async () => {
  const args = { ...scope, delegated: [editor + '#2'] };
  const previous = (await run({ rows: [issue(2, editor, { user: other })], args })).data.snapshot;
  const { data } = await run({ rows: [issue(2, editor, { user: other, state: 'closed', state_reason: 'completed' })],
    args: { ...args, previous } });
  assert.equal(data.delegated[0].change, 'completed');
  assert.deepEqual(data.changes, []);
  assert.equal(groups(data).length, 0);
});

test('brief: an empty search is complete only with a readable matching repo, including case-insensitive names', async () => {
  const empty = await run();
  assert.equal(empty.data.complete, true);
  assert.equal(empty.data.snapshot.count, 0);
  assert.equal(empty.requests.filter(c => c.pathname.startsWith('/repos/')).length, 2);
  for (const result of [response({}, 404), response({ full_name: 'elsewhere/renamed' })]) {
    const { data } = await run({ intercept: c => c.pathname === '/repos/' + engine && result });
    partial(data);
  }
});

test('brief: no-time queued reruns replace historical failures and cancellations, without hiding failures in other workflows', async () => {
  const queued = { ...check('tests', null, 9), status: 'QUEUED', startedAt: null };
  const rows = [pull(1), pull(2), pull(3)];
  const { data } = await run({ rows, pr: row => details(row, { checks: row.number === 3
    ? [check('tests', 'FAILURE', 1, 2), queued] : [queued, check('tests', row.number === 1 ? 'FAILURE' : 'CANCELLED')] }) });
  assert.deepEqual(data.waiting.map(item => item.reasons), [['ci_pending'], ['ci_pending']]);
  assert.equal(data.verify[0].ci.failed, 1);
  assert.equal(data.verify[0].ci.pending, 1);
});

test('brief: an exhausted search budget stops at the next page, with no shared quota or disk updates', async () => {
  const { data, requests } = await run({ args: { ...scope, repos: [engine] },
    intercept: c => c.q && response({ total_count: 2, incomplete_results: false, items: [issue(5)] },
      200, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 30) }) });
  partial(data);
  assert.ok(data.warnings.some(w => w.code === 'rate_limited'));
  assert.equal(requests.filter(c => c.q).length, 1);
});

test('brief: partial GraphQL data, duplicate cursors or lost review pages cannot be used for deltas', async () => {
  const rows = [pull(1)];
  const previous = (await run({ rows })).data.snapshot;
  const args = { ...scope, previous };
  const error = await run({ rows, args, intercept: c => c.vars && response({
    data: { nodes: [details(rows[0])] }, errors: [{ type: 'INTERNAL' }],
  }) });
  partial(error.data);
  for (const pr of [
    (r, v) => details(r, { reviewThreads: v.threads ? page([thread('same')], 2) : page([thread('same')], 2, 'cursor') }),
    r => details(r, { latestOpinionatedReviews: page([review('APPROVED')], 3) }),
  ]) partial((await run({ rows, args, pr })).data);
});

test('brief: empty baseline, reordered object keys and CI-only updates are handled explicitly', async () => {
  const empty = (await run()).data.snapshot;
  const rows = [pull(1)];
  const first = await run({ args: { ...scope, previous: empty }, rows, pr: row => details(row, { checks: [check('docs', 'FAILURE')] }) });
  assert.equal(first.data.changes[0].change, 'new');
  const previous = first.data.snapshot;
  previous.scope = { delegated: [], closed_since: scope.closed_since, repos: [editor, engine] };
  previous.items[0] = Object.fromEntries(Object.entries(previous.items[0]).reverse());
  const { data } = await run({ args: { ...scope, previous }, rows, pr: row => details(row, { checks: [check('docs', 'SUCCESS', 2)] }) });
  assert.deepEqual(data.changes[0], { key: engine + '#1', change: 'updated', fields: ['group', 'checks'], from: 'verify', to: 'waiting' });
  previous.viewer.id = 101;
  const forged = await run({ args: { ...scope, previous }, identity: { ...viewer, id: 101 } });
  assert.equal(forged.data.comparison, 'invalid_baseline');
});

test('brief: oversized reports keep readable current items, with no delta, file sink or clipped snapshot', async () => {
  const rows = Array.from({ length: 60 }, (_, i) => pull(i + 1, engine, { title: '示例'.repeat(70) }));
  const { data, requests } = await run({ rows, pr: row => details(row, {
    checks: [check('check', 'FAILURE')], reviews: [review('CHANGES_REQUESTED')], threads: [thread('ask')],
  }) });
  partial(data);
  assert.ok(data.warnings.some(w => w.code === 'narrow_scope'));
  assert.ok(data.needs_me.length > 0);
  assert.ok(JSON.stringify(data).length <= 50_000);
  assert.equal(requests.filter(r => r.vars).length, 10);
});

test('brief: a changing check connection never reuses the first page as proof of completion', async () => {
  const rows = [pull(1)];
  const { data } = await run({ rows, pr: (row, vars) => {
    const pr = details(row);
    pr.commits.nodes[0].commit.statusCheckRollup.contexts = page([check('test', 'SUCCESS')], 2, vars.checks ? null : 'page-2');
    return pr;
  } });
  partial(data);
  assert.deepEqual(data.verify[0].reasons, ['incomplete_details']);
});

test('brief: unverified delegated references never trigger discovery or silently count as mine', async () => {
  const args = { ...scope, delegated: [editor + '#99'] };
  const { data, requests } = await run({ args, intercept: c => c.pathname.endsWith('/99') && response({}, 404) });
  partial(data);
  assert.deepEqual(data.delegated, []);
  assert.equal(groups(data).length, 0);
  assert.equal(requests.filter(c => c.pathname.includes('/issues/')).length, 1);
});

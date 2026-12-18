import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { createFleet } from '../taptap-play/node/fleet.cjs';

test('single-session result capability, restricted fields and expiry', async () => {
  const id = 'd'.repeat(64);
  let now = 1,
    proof;
  const run = createFleet(
    async (url, opts) => {
      assert.equal(opts.redirect, 'error');
      const input = JSON.parse(opts.body);
      if (url === 'https://ops.play.taptap.com/requests') {
        proof = input.proof;
        assert.deepEqual(input, { action: 'status', role: 'both', proof });
        return Response.json({ id });
      }
      assert.equal(url, 'https://ops.play.taptap.com/result');
      assert.equal(createHash('sha256').update(input.key).digest('hex'), proof);
      return Response.json({
        execution: 'read',
        nodes: ['dual-a', 'dual-b'].map((role) => ({ role, state: 'paused', hostname: 'hidden' })),
      });
    },
    () => now,
  );
  const start = await run({ sessionId: 's', action: 'status' });
  assert.equal(start.execution, 'pending');
  assert.equal(start.review_url, 'https://ops.play.taptap.com/review?id=' + id);
  assert.ok(!JSON.stringify(start).includes(proof));
  const check = { sessionId: 's', action: 'result', request_id: id };
  assert.equal((await run({ ...check, sessionId: 'other' })).execution, 'unknown');
  const result = await run(check);
  assert.equal(result.execution, 'read');
  assert.equal(result.nodes[0].hostname, undefined);
  now += 41 * 60000;
  assert.equal((await run(check)).execution, 'unknown');
});

test('only one fixed node per change, no direct execute path', async () => {
  let sent = 0;
  const run = createFleet(async () => {
    sent++;
    throw Error();
  });
  for (const [action, role] of [
    ['upgrade', 'dual-a'],
    ['resume', 'both'],
    ['resume', 'dual-c'],
    ['status', 'dual-a'],
  ])
    assert.equal((await run({ action, role, sessionId: 's' })).execution, 'not_executed');
  assert.equal(sent, 0);
  assert.equal(
    (await run({ action: 'resume', role: 'dual-a', sessionId: 's' })).error,
    'maintenance_service_unavailable',
  );
  assert.equal(sent, 1);
});

test('Cindy forwards only the requested preview and trusted conversation context', async () => {
  const src = fs.readFileSync(new URL('../taptap-play/main.js', import.meta.url), 'utf8');
  let dispatch;
  const calls = [],
    answers = [];
  const cindy = {
    onHostMessage: (f) => {
      dispatch = f;
    },
    request: async () => ({ ok: false }),
    send: async (x) => answers.push(x),
    node: {
      request: async (x) => {
        calls.push(x);
        return { ok: true, result: { ok: true, execution: 'pending' } };
      },
    },
  };
  vm.runInNewContext(src, { cindy, URL });
  const args = {
    session_context: { session_id: 'test', workdir_is_read_only: false },
    sessionId: 'untrusted',
    action: 'claim',
    role: 'dual-a',
    execute: true,
  };
  await dispatch({ type: 'tool-call', callId: 'a', tool: 'review_fleet', args });
  assert.equal(calls[0].method, 'fleet/request');
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0].params)), {
    sessionId: 'test',
    action: 'claim',
    role: 'dual-a',
  });
  args.session_context.workdir_is_read_only = true;
  await dispatch({ type: 'tool-call', callId: 'b', tool: 'review_fleet', args });
  assert.equal(calls.length, 1);
  assert.equal(answers.at(-1).result.execution, 'not_executed');
});

test('status uses a fixed workflow with the fresh request ID only and keeps the result local', async () => {
  const id = 'a'.repeat(64);
  let posts = 0, ts = 0;
  const run = createFleet(async (_, opts) => {
    const body = JSON.parse(opts.body);
    posts++;
    if (body.proof) return Response.json({ id, authorization: 'github-actions', repo: 'untrusted', ref: 'bad' });
    return Response.json({ execution: 'read', nodes: ['dual-a', 'dual-b'].map(role => ({role, state:'healthy'})) });
  }, () => ts);
  const args = { action: 'status', sessionId: 's' };
  assert.equal((await run({ ...args, request_id: id })).execution, 'not_executed');
  const start = await run(args);
  assert.equal(start.review_url, undefined);
  assert.deepEqual(start.github_status, {
    owner: 'xindong', repo: 'xd-games', workflow: 'fleet-status.yml', ref: 'main', inputs: { request_id: id },
  });
  const read = { ...args, action: 'result', request_id: id };
  assert.equal((await run({...read, sessionId: 'other'})).execution, 'unknown');
  assert.equal((await run(read)).execution, 'read');
  ts = 300001;
  assert.equal((await run(read)).execution, 'unknown');
  assert.equal(posts, 2);
  assert.equal((await run({sessionId:'s',action:'restart',role:'dual-a'})).github_status, undefined);
});

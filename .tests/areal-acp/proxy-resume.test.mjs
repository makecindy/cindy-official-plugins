import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fixture } from './harness.mjs';

test('resume reselects the named model even when the id is unchanged', async t => {
  const f = fixture(t);
  let id;
  for (const model of ['alpha', 'alpha', 'beta']) {
    const c = f.client({ CINDY_HOST_MODEL_ID: model });
    const opened = await c.open(id);
    id ??= opened.sessionId;
    assert.equal(opened.sessionId, id);
    assert.equal(opened.configOptions.find(o => o.id === 'mode').currentValue, 'ask');
    assert.equal((await c.prompt())._meta.modelId, model);
    await c.close();
  }
});

async function proxy(t, model, prefix) {
  const token = randomUUID();
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    requests.push({ path: req.url, authorized: req.headers.authorization === 'Bearer ' + token, model: input.model });
    if (api.cancel) {
      api.cancel();
      return;
    }
    const tool = api.tool;
    api.tool = false;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const delta = tool ? { role: 'assistant', tool_calls: [{ index: 0, id: randomUUID(), type: 'function',
      function: { name: 'read_file', arguments: JSON.stringify({ path: 'example.txt' }) } }] }
      : { role: 'assistant', content: 'pong' };
    for (const [value, finish_reason] of [[delta, null], [{}, tool ? 'tool_calls' : 'stop']]) {
      res.write('data: ' + JSON.stringify({
        id: 'chatcmpl-test', object: 'chat.completion.chunk', model,
        choices: [{ index: 0, delta: value, finish_reason }],
        usage: { prompt_tokens: 33, completion_tokens: 2, total_tokens: 35, prompt_tokens_details: { cached_tokens: 7 } },
      }) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const api = {
    requests, token,
    env: {
      CINDY_HOST_MODEL_ID: model,
      CINDY_HOST_MODEL_PROXY_URL: 'http://127.0.0.1:' + server.address().port + prefix,
      CINDY_HOST_MODEL_PROXY_TOKEN: token,
    },
    verify() {
      assert.ok(requests.length);
      for (const call of requests) assert.deepEqual(call, { path: prefix + '/chat/completions', authorized: true, model });
    },
  };
  return api;
}

if (process.env.AREAL_E2E_BINARY) {
  test('release CLI via Cindy stdio, concurrent jobs, permissions, cancel and proxy rotation', { timeout: 120000 }, async t => {
    const f = fixture(t, fs.realpathSync(process.env.AREAL_E2E_BINARY));
    const bad = f.client({ CINDY_HOST_MODEL_PROXY_URL: 'https://example.test/v1', CINDY_HOST_MODEL_PROXY_TOKEN: 'secret-fixture' });
    await assert.rejects(bad.open());
    await bad.exit;
    assert.doesNotMatch(JSON.stringify(bad.events) + bad.stderr, /secret-fixture|example.test/);
    const original = await proxy(t, 'alpha', '/v1');
    const a = f.client(original.env);
    const b = f.client(original.env);
    await Promise.all([a.open(), b.open()]);
    assert.notEqual(a.id, b.id);
    const competing = f.client(original.env);
    await assert.rejects(competing.open(a.id));
    await competing.exit;
    const replies = await Promise.all([a.prompt(), b.prompt()]);
    for (const reply of replies) {
      assert.equal(reply.stopReason, 'end_turn');
      assert.equal(reply.usage.totalTokens, 35);
      assert.equal(reply.usage.cachedReadTokens, 7);
    }
    const updates = () => a.events.map(e => e.params?.update?.sessionUpdate);
    assert.ok(a.events.some(e => e.params?.update?.sessionUpdate === 'agent_message_chunk' && e.params.update.content.text === 'pong'));
    assert.ok(updates().includes('usage_update'));
    const stopping = Date.now();
    b.child.kill('SIGTERM');
    assert.deepEqual(await b.exit, [0, null]);
    assert.ok(Date.now() - stopping < 2000, 'CLI did not stop within the broker grace period');
    assert.equal(b.stderr, '');
    for (const optionId of ['allow_once', 'reject_once']) {
      const start = a.events.length;
      original.tool = true;
      let answered = false;
      a.onEvent = frame => {
        if (frame.method !== 'session/request_permission') return;
        assert.ok(frame.params.options.some(o => o.optionId === optionId));
        answered = true;
        a.send({ id: frame.id, result: { outcome: { outcome: 'selected', optionId } } });
      };
      assert.equal((await a.prompt(optionId)).stopReason, 'end_turn');
      assert.ok(answered);
      const outcome = a.events.slice(start).map(e => e.params?.update).find(u => u?.sessionUpdate === 'tool_call_update');
      assert.equal(outcome?.status, optionId === 'allow_once' ? 'completed' : 'failed');
      assert.equal(JSON.stringify(outcome).includes('example data'), optionId === 'allow_once');
    }
    original.cancel = () => a.send({ method: 'session/cancel', params: { sessionId: a.id } });
    assert.equal((await a.prompt('cancel')).stopReason, 'cancelled');
    original.cancel = null;
    await a.rpc('session/set_config_option', { sessionId: a.id, configId: 'mode', value: 'plan' });
    await a.close();
    original.verify();
    const previous = [original];
    for (const [model, prefix] of [['alpha', '/second'], ['beta', '/third']]) {
      const counts = previous.map(p => p.requests.length);
      const current = await proxy(t, model, prefix);
      const c = f.client(current.env);
      const opened = await c.open(a.id);
      assert.equal(opened.sessionId, a.id);
      assert.equal(opened.configOptions.find(o => o.id === 'mode').currentValue, 'ask');
      assert.equal(opened.configOptions.find(o => o.id === 'model').currentValue, model);
      assert.equal((await c.prompt()).stopReason, 'end_turn');
      await c.close();
      current.verify();
      assert.deepEqual(previous.map(p => p.requests.length), counts);
      previous.push(current);
    }
    const other = f.client(original.env, 'b');
    await assert.rejects(other.open(a.id));
    await other.exit;
    const wrong = f.client(original.env);
    const otherDir = fs.mkdtempSync(path.join(f.root, 'other'));
    await assert.rejects(wrong.open(a.id, otherDir));
    await wrong.exit;
    const store = path.join(a.base, 'areal-acp/_root');
    assert.equal(fs.readdirSync(store).filter(name => name.endsWith('.json')).length, 2);
    const files = fs.readdirSync(store, { recursive: true });
    assert.ok(!files.some(name => /\/[0-9a-f-]{36}\.toml$/.test(name)));
    const locks = files.filter(name => name.endsWith('/acp-host.lock'));
    assert.equal(locks.length, 2);
    for (const lock of locks) {
      execFileSync('python3', ['-c', 'import fcntl,sys; f=open(sys.argv[1],"rb"); fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)', path.join(store, lock)]);
    }
    const commands = execFileSync('ps', ['-axo', 'command='], { encoding: 'utf8' });
    assert.ok(!commands.includes(f.root + '/owners/'), 'Session process still alive');
    for (const name of fs.readdirSync(store, { recursive: true })) {
      const file = path.join(store, name);
      if (!fs.lstatSync(file).isFile()) continue;
      const bytes = fs.readFileSync(file);
      for (const p of previous) assert.ok(!bytes.includes(p.token), 'Credential persisted in ' + name);
    }
  });
}

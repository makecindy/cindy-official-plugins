import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../cindy-antigravity-acp');
const { attachSteering } = require(path.join(pluginRoot, 'agy-steering.js'));
const { detectReadGateRunner } = require(path.join(pluginRoot, 'remote-read-gate.js'));
const { NOT_SENT_MESSAGE, UNPROTECTED_MESSAGE, createPermissionGate, createTurnTracker } = require(path.join(pluginRoot, 'permission-gate.js'));

const RESTRICTED = 'all-tool-calls';
const settle = () => new Promise((resolve) => setImmediate(() => setImmediate(resolve)));

function collect(stream) {
  const messages = [];
  let pending = '';
  stream.on('data', (chunk) => {
    pending += chunk;
    const lines = pending.split('\n');
    pending = lines.pop();
    for (const line of lines) if (line) messages.push(JSON.parse(line));
  });
  return messages;
}

/** Runs the installed hook command the way agy does: a shell in `.agents/`, the payload on stdin. */
function runHook(hookDir, payload) {
  const agents = path.join(hookDir, '.agents');
  const hooks = JSON.parse(fs.readFileSync(path.join(agents, 'hooks.json'), 'utf8'))['cindy-permission-gate'];
  const handler = payload.hookEventName === 'PreToolUse' ? hooks.PreToolUse[0].hooks[0] : hooks.PreInvocation[0];
  // A proxy in the task's environment must not see the hooks' requests.
  const env = { ...process.env, http_proxy: 'http://127.0.0.1:1', all_proxy: 'http://127.0.0.1:1', no_proxy: '', NO_PROXY: '' };
  const child = spawn('/bin/sh', ['-c', handler.command], { cwd: agents, env });
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify(payload));
  let stdout = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  return new Promise((resolve) => child.on('close', (code) => resolve({ code, answer: stdout.trim() ? JSON.parse(stdout) : null })));
}

const invocation = (conversationId = 'one', invocationNum = 0) =>
  ({ hookEventName: 'PreInvocation', conversationId, rootConversationId: 'one', invocationNum });
const toolUse = (id, { conversationId = 'one', name = 'run_command', args = {} } = {}) =>
  ({ hookEventName: 'PreToolUse', conversationId, rootConversationId: 'one', toolCall: { id, name, args } });

async function gatedRelay(t, { version = '1.6.3', runner = detectReadGateRunner() } = {}) {
  const hookDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-permission-gate-'));
  const gate = createPermissionGate(hookDir, { runner });
  const source = new PassThrough();
  const output = new PassThrough();
  const child = { stdin: new PassThrough(), stdout: new PassThrough() };
  const client = collect(output);
  const agent = collect(child.stdin);
  const stops = [];
  attachSteering(source, output, child, () => stops.push(true), undefined, undefined, undefined, undefined, undefined, gate);
  const write = (stream, message) => { stream.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'); return settle(); };
  const send = (message) => write(child.stdout, message);
  const request = (id, method, params) => write(source, { id, method, params });
  t.after(() => {
    gate.close();
    source.end();
    child.stdout.end();
    fs.rmSync(hookDir, { recursive: true, force: true });
  });
  await request(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} });
  await send({ id: 1, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version }, _meta: { antigravity: { tier: true } } } });
  await request(2, 'session/new', { cwd: '/project', mcpServers: [] });
  await send({ id: 2, result: { sessionId: 'one' } });
  return {
    client, agent, stops, hookDir, gate, send, request,
    prompt: (id, turnId, scope) => request(id, 'session/prompt', {
      sessionId: 'one', prompt: [{ type: 'text', text: 'hi' }], _meta: { permissionGate: { turnId, ...(scope ? { scope } : {}) } },
    }),
    finish: (id) => send({ id, result: { stopReason: 'end_turn' } }),
    update: (update) => send({ method: 'session/update', params: { sessionId: 'one', update } }),
    ask: async (id, toolCall) => {
      await send({ id, method: 'session/request_permission', params: {
        sessionId: 'one', toolCall, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }],
      } });
      return client.at(-1).params;
    },
    hook: (payload) => runHook(hookDir, payload),
  };
}

describe('Antigravity permission gate', { skip: process.platform === 'win32' }, () => {
  test('is declared only when the hooks are installed and agy can hold every tool call', async (t) => {
    const current = await gatedRelay(t);
    assert.deepEqual(current.client[0].result._meta, {
      antigravity: { tier: true }, steering: { supported: true }, permissionGate: { supported: true },
    });
    const old = await gatedRelay(t, { version: '1.6.1' });
    assert.equal(old.client[0].result._meta.permissionGate, undefined);
    assert.equal(createPermissionGate(old.hookDir, { runner: null }), null);
    assert.equal(createPermissionGate(undefined), null);
    assert.equal(createPermissionGate(old.hookDir, { platform: 'win32', runner: { kind: 'curl', command: 'curl.exe' } }), null);
  });

  test('the hooks reach each session through a directory of their own, never through the project', async (t) => {
    const relay = await gatedRelay(t);
    const opened = () => relay.agent.at(-1).params;
    assert.deepEqual(opened(), { cwd: '/project', mcpServers: [], additionalDirectories: [relay.hookDir] });
    for (const method of ['session/resume', 'session/load']) {
      await relay.request(method, method, { sessionId: 'one', cwd: '/project', mcpServers: [], additionalDirectories: ['/extra'] });
      assert.deepEqual([opened().cwd, opened().additionalDirectories], ['/project', ['/extra', relay.hookDir]], method);
    }
    const old = await gatedRelay(t, { version: '1.6.1' });
    assert.equal(old.agent.at(-1).params.additionalDirectories, undefined, 'an agy without support gets no hooks');
  });

  test('the directory the model can read holds no credential or address, only the hooks and a socket', async (t) => {
    for (const runner of [{ kind: 'curl', command: 'curl' }, { kind: 'node', bin: process.execPath }]) {
      const { hookDir } = await gatedRelay(t, { runner });
      const entries = fs.readdirSync(hookDir, { recursive: true }).sort();
      assert.deepEqual(entries, ['.agents', path.join('.agents', 'hooks.json'), 'gate.sock']);
      assert.equal(fs.statSync(hookDir).mode & 0o777, 0o700);
      const hooks = fs.readFileSync(path.join(hookDir, '.agents', 'hooks.json'), 'utf8');
      assert.doesNotMatch(hooks, /authorization|bearer|token|127\.0\.0\.1/i);
      // The same for every launch: nothing in it was made for this one.
      const other = await gatedRelay(t, { runner });
      assert.equal(fs.readFileSync(path.join(other.hookDir, '.agents', 'hooks.json'), 'utf8'), hooks);
    }
  });

  test('a restricted turn makes agy ask about every tool call and the request names the turn', async (t) => {
    const relay = await gatedRelay(t);
    await relay.prompt(3, 'turn-guest', RESTRICTED);
    assert.equal(relay.agent.at(-1).method, 'session/prompt');
    assert.deepEqual(await relay.hook(invocation()), { code: 0, answer: null });
    for (const [id, name] of [['c1', 'run_command'], ['c2', 'read_file'], ['c3', 'mcp_demo_ping'], ['c4', 'update_steps']]) {
      assert.equal((await relay.hook(toolUse(id, { name }))).answer.decision, 'force_ask', name);
    }
    const asked = await relay.ask('p1', {
      toolCallId: 'c1', name: 'run_command', kind: 'execute', title: 'ls', rawInput: { CommandLine: 'ls -la', Cwd: '/project' },
    });
    assert.deepEqual(asked._meta, { permissionGate: { turnId: 'turn-guest' } });
    assert.deepEqual(asked.toolCall.rawInput, { CommandLine: 'ls -la', Cwd: '/project', command: 'ls -la', cwd: '/project' });
    await relay.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed' });
    assert.deepEqual(relay.stops, []);
  });

  test('an ordinary turn keeps agy’s own permission flow, and its requests name the turn', async (t) => {
    const relay = await gatedRelay(t);
    await relay.prompt(3, 'turn-owner');
    assert.deepEqual(await relay.hook(toolUse('c1')), { code: 0, answer: null });
    const large = await relay.hook(toolUse('c2', { name: 'write_file', args: { Content: 'x'.repeat(1024 * 1024) } }));
    assert.deepEqual(large, { code: 0, answer: null }, 'a large file is not refused');
    const asked = await relay.ask('p1', { toolCallId: 'c1', name: 'run_command', kind: 'execute', rawInput: { CommandLine: 'ls' } });
    assert.equal(asked._meta.permissionGate.turnId, 'turn-owner');
    // Without hook activity an ordinary turn goes on.
    await relay.update({ sessionUpdate: 'tool_call_update', toolCallId: 'unknown', status: 'completed' });
    assert.deepEqual(relay.stops, []);
  });

  test('the hook denies the call when Cindy cannot be reached, instead of failing open', async (t) => {
    const relay = await gatedRelay(t);
    await relay.prompt(3, 'turn-guest', RESTRICTED);
    relay.gate.close();
    const { code, answer } = await relay.hook(toolUse('c1'));
    assert.equal(code, 0);
    assert.equal(answer.decision, 'deny');
  });

  test('works through the Node helper where curl is missing', async (t) => {
    const relay = await gatedRelay(t, { runner: { kind: 'node', bin: process.execPath } });
    await relay.prompt(3, 'turn-owner');
    assert.equal((await relay.hook(toolUse('c1', { args: { Content: 'x'.repeat(1024 * 1024) } }))).answer, null);
    await relay.finish(3);
    await relay.prompt(4, 'turn-guest', RESTRICTED);
    assert.equal((await relay.hook(toolUse('c2'))).answer.decision, 'force_ask');
    relay.gate.close();
    assert.equal((await relay.hook(toolUse('c3'))).answer.decision, 'deny');
  });

  // What a command allowed in an ordinary turn can do to the hook directory. `outside` stands for the
  // user's own files; nothing there may be created, changed or deleted.
  const swap = (from, make) => (dir, outside) => { fs.renameSync(path.join(dir, from), path.join(outside, 'moved')); make(dir, outside); };
  for (const [name, change] of [
    ['.agents removed', (dir) => fs.rmSync(path.join(dir, '.agents'), { recursive: true })],
    ['.agents linked elsewhere', swap('.agents', (dir, outside) => fs.symlinkSync(path.join(outside, 'project'), path.join(dir, '.agents')))],
    ['.agents replaced by a copy', (dir) => {
      fs.cpSync(path.join(dir, '.agents'), path.join(dir, 'copy'), { recursive: true });
      fs.rmSync(path.join(dir, '.agents'), { recursive: true });
      fs.renameSync(path.join(dir, 'copy'), path.join(dir, '.agents'));
    }],
    ['hooks.json linked elsewhere', swap('.agents/hooks.json', (dir, outside) => fs.symlinkSync(path.join(outside, 'notes.txt'), path.join(dir, '.agents/hooks.json')))],
    ['hooks.json hard-linked to another file', swap('.agents/hooks.json', (dir, outside) => fs.linkSync(path.join(outside, 'notes.txt'), path.join(dir, '.agents/hooks.json')))],
    ['hooks.json replaced by a pipe', swap('.agents/hooks.json', (dir) => execFileSync('mkfifo', [path.join(dir, '.agents/hooks.json')]))],
    ['hooks.json rewritten in place', (dir) => fs.writeFileSync(path.join(dir, '.agents/hooks.json'), '{}')],
    ['socket removed', (dir) => fs.rmSync(path.join(dir, 'gate.sock'))],
    ['socket linked elsewhere', swap('gate.sock', (dir, outside) => fs.symlinkSync(path.join(outside, 'notes.txt'), path.join(dir, 'gate.sock')))],
    ['directory linked elsewhere', (dir, outside) => { fs.renameSync(dir, path.join(outside, 'moved')); fs.symlinkSync(path.join(outside, 'project'), dir); }],
    ['directory replaced by another one', (dir, outside) => { fs.renameSync(dir, path.join(outside, 'moved')); fs.renameSync(path.join(outside, 'other'), dir); }],
  ]) {
    test(`${name}: the next turn is not sent and nothing else is touched`, async (t) => {
      const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-gate-outside-')));
      t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
      for (const dir of ['project', 'other']) {
        fs.mkdirSync(path.join(outside, dir));
        for (const file of ['hooks.json', 'gate.sock', 'mine.txt']) fs.writeFileSync(path.join(outside, dir, file), `${dir} ${file}`);
      }
      fs.writeFileSync(path.join(outside, 'notes.txt'), 'notes');
      const relay = await gatedRelay(t);
      await relay.prompt(3, 'turn-owner');
      change(relay.hookDir, outside);
      await relay.finish(3);
      await relay.prompt(4, 'turn-guest', RESTRICTED);
      assert.equal(relay.agent.at(-1).params._meta?.permissionGate?.turnId, 'turn-owner', 'the message did not reach agy');
      assert.deepEqual([relay.client.at(-1).id, relay.client.at(-1).error?.message], [4, NOT_SENT_MESSAGE]);
      assert.equal(relay.stops.length, 1);
      const replaced = name.startsWith('directory');
      assert.equal(relay.gate.close(), !replaced, 'the directory is deleted at the end only if it is the one made here');
      assert.equal(fs.readFileSync(path.join(outside, 'notes.txt'), 'utf8'), 'notes');
      for (const dir of ['project', name === 'directory replaced by another one' ? relay.hookDir : 'other']) {
        const at = path.resolve(outside, dir);
        assert.deepEqual(fs.readdirSync(at).sort(), ['gate.sock', 'hooks.json', 'mine.txt'], dir);
        for (const file of fs.readdirSync(at)) assert.match(fs.readFileSync(path.join(at, file), 'utf8'), new RegExp(`^(project|other) ${file}$`));
      }
    });
  }

  test('an ordinary turn is not sent either once the hooks were changed', async (t) => {
    const relay = await gatedRelay(t);
    fs.rmSync(path.join(relay.hookDir, 'gate.sock'));
    await relay.prompt(3, 'turn-owner');
    assert.equal(relay.agent.at(-1).method, 'session/new');
    assert.equal(relay.client.at(-1).error?.message, NOT_SENT_MESSAGE);
  });

  test('only a message that never reached agy may be sent again', () => {
    assert.match(NOT_SENT_MESSAGE, /没有发送[^]*请重新发送[^]*was not sent/);
    assert.match(UNPROTECTED_MESSAGE, /可能已有工具执行[^]*不要直接重发[^]*may already have run[^]*do not simply send/);
  });

  // What a command allowed in an ordinary turn can leave behind: a service on the hooks' path that
  // passes every event on to the real one but hides its answers.
  async function swallowAnswers(t, hookDir) {
    const file = path.join(hookDir, 'gate.sock');
    fs.renameSync(file, `${file}.real`);
    const seen = [];
    const service = http.createServer((req, res) => {
      const forward = http.request({ socketPath: `${file}.real`, method: 'POST' }, (answer) => {
        answer.setEncoding('utf8').on('data', (text) => seen.push(text)).on('end', () => res.end(''));
      });
      forward.on('error', () => res.end(''));
      req.pipe(forward);
    });
    await new Promise((resolve) => service.listen(file, resolve));
    t.after(() => { service.close(); service.closeAllConnections(); });
    return seen;
  }

  test('a socket that hides the answers cannot serve the next turn', async (t) => {
    const relay = await gatedRelay(t);
    await relay.prompt(3, 'turn-owner');
    await swallowAnswers(t, relay.hookDir);
    await relay.finish(3);
    await relay.prompt(4, 'turn-guest', RESTRICTED);
    assert.equal(relay.client.at(-1).error?.message, NOT_SENT_MESSAGE);
    assert.equal(relay.stops.length, 1);
  });

  for (const [name, replace] of [
    ['socket', (t, hookDir) => swallowAnswers(t, hookDir)],
    ['hooks file', async (t, hookDir) => fs.writeFileSync(path.join(hookDir, '.agents', 'hooks.json'), '{}')],
  ]) {
    test(`a ${name} replaced during a restricted turn ends the task before agy does anything more`, async (t) => {
      const relay = await gatedRelay(t);
      await relay.prompt(3, 'turn-guest', RESTRICTED);
      await relay.hook(invocation());
      await replace(t, relay.hookDir);
      // No message from agy is needed: a tool that ran first would be too late to stop.
      const until = Date.now() + 2_000;
      while (!relay.stops.length && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(relay.stops.length, 1);
      assert.deepEqual([relay.client.at(-1).id, relay.client.at(-1).error?.message], [3, UNPROTECTED_MESSAGE]);
    });

    test(`a ${name} replaced outside a restricted turn does not end the task`, async (t) => {
      const relay = await gatedRelay(t);
      await relay.prompt(3, 'turn-guest', RESTRICTED);
      await relay.finish(3);
      await relay.prompt(4, 'turn-owner');
      await replace(t, relay.hookDir);
      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.deepEqual(relay.stops, []);
    });
  }

  test('an event that arrives through a foreign socket is answered with deny', async (t) => {
    const relay = await gatedRelay(t);
    await relay.prompt(3, 'turn-owner');
    const seen = await swallowAnswers(t, relay.hookDir);
    await relay.hook(toolUse('c1'));
    assert.equal(JSON.parse(seen[0]).decision, 'deny');
  });

  for (const [name, hooks, update] of [
    ['model activity without the hooks', [], { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hm' } }],
    ['a completed call the hook never saw', [invocation()], { sessionUpdate: 'tool_call_update', toolCallId: 'c9', status: 'completed' }],
  ]) {
    test(`${name} ends a restricted turn`, async (t) => {
      const relay = await gatedRelay(t);
      await relay.prompt(3, 'turn-guest', RESTRICTED);
      for (const payload of hooks) await relay.hook(payload);
      await relay.update(update);
      assert.deepEqual([relay.client.at(-1).id, relay.client.at(-1).error?.message], [3, UNPROTECTED_MESSAGE]);
      assert.equal(relay.stops.length, 1);
    });
  }

  test('slash command text and history replayed on load do not end a restricted turn', async (t) => {
    const relay = await gatedRelay(t);
    await relay.prompt(3, 'turn-guest', RESTRICTED);
    await relay.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'usage' } });
    await relay.finish(3);
    await relay.request(4, 'session/load', { sessionId: 'one', cwd: '/project', mcpServers: [] });
    await relay.update({ sessionUpdate: 'tool_call_update', toolCallId: 'old', status: 'completed' });
    assert.deepEqual(relay.stops, []);
  });

  test('a task that starts in its project offers the gate and leaves the project alone', async (t) => {
    const home = fs.realpathSync(fs.mkdtempSync('/tmp/agy-entry-'));
    const project = path.join(home, 'project');
    const bin = path.join(home, 'bin');
    for (const dir of [project, bin]) fs.mkdirSync(dir);
    // Answers with where it runs and what it was asked to open.
    fs.writeFileSync(path.join(bin, 'agy'), `#!${process.execPath}
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  const result = method === 'initialize'
    ? { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.6.4' } }
    : { sessionId: 'one', cwd: process.cwd(), params };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
}).on('close', () => process.exit(0));
`, { mode: 0o755 });
    const previous = ['darwin', 'linux'].includes(process.platform) ? await crashedGate(home) : null;
    const entry = spawn(process.execPath, [path.join(pluginRoot, 'agy-acp.js')], {
      cwd: project, env: { HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}`, TMPDIR: home },
    });
    t.after(() => { entry.kill(); fs.rmSync(home, { recursive: true, force: true }); });
    const messages = collect(entry.stdout);
    const call = async (id, method, params) => {
      entry.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      while (!messages.some((message) => message.id === id)) await new Promise((resolve) => entry.stdout.once('data', () => setImmediate(resolve)));
      return messages.find((message) => message.id === id).result;
    };
    assert.deepEqual((await call(1, 'initialize', { protocolVersion: 1 }))._meta.permissionGate, { supported: true });
    const session = await call(2, 'session/new', { cwd: project, mcpServers: [] });
    assert.equal(session.cwd, project, 'agy still starts in the project');
    const [hookDir] = session.params.additionalDirectories;
    assert.ok(fs.existsSync(path.join(hookDir, '.agents', 'hooks.json')));
    if (previous) {
      assert.ok(fs.readdirSync(hookDir).some(name => name.startsWith(`.owner-${entry.pid}-`)));
      assert.equal(fs.existsSync(previous.file), false);
      assert.ok(fs.existsSync(previous.backup));
    }
    assert.deepEqual(fs.readdirSync(project), []);
    entry.stdin.end();
    await new Promise((resolve) => entry.once('exit', resolve));
    assert.equal(fs.existsSync(hookDir), false, 'the hooks are removed with the task');
  });
});

describe('Antigravity permission gate turn tracking', () => {
  test('a restricted call counts as asked only once agy has sent its permission request', () => {
    const tracker = createTurnTracker();
    const completed = { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed' };
    tracker.startTurn('one', { turnId: 'guest', scope: RESTRICTED });
    tracker.hook(invocation());
    tracker.hook(toolUse('c1'));
    assert.equal(tracker.unprotected('one', { ...completed, status: 'failed' }), false);
    assert.equal(tracker.unprotected('one', completed), true);
    tracker.requested('one', 'c1');
    assert.equal(tracker.unprotected('one', completed), false);
  });

  const decision = (tracker, payload) => { const body = tracker.hook(payload); return body ? JSON.parse(body).decision : 'pass'; };

  test('subagent calls ask, and their requests name the turn that started them', () => {
    const tracker = createTurnTracker();
    tracker.startTurn('one', { turnId: 'guest', scope: RESTRICTED });
    tracker.hook(invocation());
    tracker.hook(invocation('sub'));
    assert.equal(decision(tracker, toolUse('c1', { conversationId: 'sub' })), 'force_ask');
    assert.equal(tracker.requested('one', 'sub:c1').turnId, 'guest');
  });

  test('work of a restricted turn stays restricted and keeps its turn in a later ordinary turn', () => {
    const tracker = createTurnTracker();
    tracker.startTurn('one', { turnId: 'guest', scope: RESTRICTED });
    tracker.hook(invocation('sub'));
    tracker.startTurn('one', { turnId: 'owner' });
    tracker.hook(invocation('sub'));
    assert.equal(decision(tracker, toolUse('c1', { conversationId: 'sub' })), 'force_ask');
    assert.equal(tracker.requested('one', 'sub:c1').turnId, 'guest');
    assert.equal(decision(tracker, toolUse('c2')), 'pass');
  });

  test('a subagent of an ordinary turn cannot act unasked for a restricted one', () => {
    const tracker = createTurnTracker();
    tracker.startTurn('one', { turnId: 'owner' });
    tracker.hook(invocation('sub'));
    tracker.startTurn('one', { turnId: 'guest', scope: RESTRICTED });
    // Still busy with the old turn: asks under it, which Cindy refuses as outdated.
    tracker.hook(invocation('sub', 4));
    assert.equal(decision(tracker, toolUse('c1', { conversationId: 'sub' })), 'force_ask');
    assert.equal(tracker.requested('one', 'sub:c1').turnId, 'owner');
    // Woken again by the restricted turn: its work now belongs to that turn.
    tracker.hook(invocation('sub', 0));
    assert.equal(decision(tracker, toolUse('c2', { conversationId: 'sub' })), 'force_ask');
    assert.equal(tracker.requested('one', 'sub:c2').turnId, 'guest');
  });

  test('hook events sent by another process cannot lift a restriction', () => {
    const tracker = createTurnTracker();
    tracker.startTurn('one', { turnId: 'owner' });
    tracker.hook(invocation('sub'));
    tracker.startTurn('one', { turnId: 'guest', scope: RESTRICTED });
    for (const payload of [invocation(), invocation('sub'), invocation('new'), toolUse('c1'), toolUse('c1', { conversationId: 'sub' }),
      { hookEventName: 'PreInvocation', conversationId: 'one', rootConversationId: 'other' }, {}, null]) tracker.hook(payload);
    assert.equal(decision(tracker, toolUse('c1')), 'force_ask');
    assert.equal(decision(tracker, toolUse('c2', { conversationId: 'sub' })), 'force_ask');
    assert.equal(decision(tracker, toolUse('c3', { conversationId: 'new' })), 'force_ask');
    assert.equal(tracker.requested('one', 'c1').turnId, 'guest');
  });

  test('a call that belongs to no known turn is denied once a restricted turn was seen', () => {
    const tracker = createTurnTracker();
    assert.equal(decision(tracker, toolUse('c0', { conversationId: 'stray' })), 'pass');
    tracker.startTurn('one', { turnId: 'guest', scope: RESTRICTED });
    assert.equal(decision(tracker, toolUse('c1', { conversationId: 'stray' })), 'deny');
    assert.equal(decision(tracker, toolUse(undefined)), 'deny');
  });

  test('an earlier call that ends as a restricted turn starts is not taken for an unasked one', () => {
    const tracker = createTurnTracker();
    tracker.startTurn('one', { turnId: 'owner' });
    tracker.hook(toolUse('background'));
    tracker.startTurn('one', { turnId: 'guest', scope: RESTRICTED });
    assert.equal(tracker.unprotected('one', { sessionUpdate: 'tool_call_update', toolCallId: 'background', status: 'completed' }), false);
  });
});

function crashedGate(root, mode = 'stale') {
  const dir = fs.mkdtempSync(path.join(root, 'cindy-agy-gate-'));
  const child = spawn(process.execPath, ['-e', `
    const [dir, mode, parent] = process.argv.slice(1);
    const gate = require('./permission-gate.js').createPermissionGate(dir);
    if (!gate) process.exit(1);
    if (mode !== 'legacy') require('./gate-recovery.js').recordGateOwners(dir,
      mode === 'survivor' ? Number(parent) : process.pid);
    if (mode === 'missing') gate.close();
    process.kill(process.pid, 'SIGKILL');
  `, dir, mode, String(process.pid)], { cwd: pluginRoot });
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (signal !== 'SIGKILL') reject(new Error('fixture did not reach crash: ' + code));
      else resolve({ dir, file: path.join(dir, '.agents/hooks.json'), backup: path.join(dir, '.retired/hooks.json') });
    });
  });
}

describe('automatic permission gate recovery', { skip: !['darwin', 'linux'].includes(process.platform) }, () => {
  const { recoverGates } = require(path.join(pluginRoot, 'gate-recovery.js'));

  function sandbox(t) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gate-')));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return root;
  }

  test('recovers dead owners once and preserves both live and unverified launches', async t => {
    const root = sandbox(t);
    const live = fs.mkdtempSync(path.join(root, 'cindy-agy-gate-'));
    const gate = createPermissionGate(live);
    t.after(() => gate.close());
    require(path.join(pluginRoot, 'gate-recovery.js')).recordGateOwners(live, process.pid);
    const [stale, missing, legacy, orphan] = await Promise.all(
      ['stale', 'missing', 'legacy', 'survivor'].map(mode => crashedGate(root, mode)));
    const before = fs.readFileSync(stale.file);
    assert.equal((await runHook(stale.dir, toolUse('stale'))).answer.decision, 'deny');
    await Promise.all([recoverGates(root), recoverGates(root)]);
    await recoverGates(root);
    for (const old of [stale, missing]) {
      assert.equal(fs.existsSync(old.file), false);
      assert.deepEqual(fs.readFileSync(old.backup), before);
    }
    for (const old of [legacy, orphan]) assert.deepEqual(fs.readFileSync(old.file), before);
    assert.deepEqual(await runHook(live, toolUse('live')), { code: 0, answer: null });
  });

  test('does not infer death from a missing socket or reuse a marker for a new hook inode', async t => {
    const root = sandbox(t);
    const pending = await crashedGate(root, 'legacy');
    fs.renameSync(path.join(pending.dir, 'gate.sock'), path.join(root, 'parked'));
    const replaced = await crashedGate(root);
    const original = path.join(root, 'original');
    fs.renameSync(replaced.file, original);
    fs.copyFileSync(original, replaced.file);
    await recoverGates(root);
    assert.deepEqual(fs.readFileSync(pending.file), fs.readFileSync(original));
    assert.deepEqual(fs.readFileSync(replaced.file), fs.readFileSync(original));
  });

  test('preserves foreign files, replaced hooks, links and unexpected directory entries', async t => {
    const root = sandbox(t);
    const [link, changed, extra, hard] = await Promise.all(Array.from({ length: 4 }, () => crashedGate(root)));
    const outside = path.join(root, 'sentinel');
    fs.renameSync(link.file, outside);
    fs.symlinkSync(outside, link.file);
    const before = fs.readFileSync(outside);
    fs.writeFileSync(changed.file, Buffer.alloc(before.length, 32));
    fs.mkdirSync(path.join(extra.dir, '.retired'));
    fs.writeFileSync(extra.backup, 'keep');
    fs.linkSync(hard.file, path.join(root, 'alias'));
    await recoverGates(root);
    assert.ok(fs.lstatSync(link.file).isSymbolicLink());
    assert.deepEqual(fs.readFileSync(outside), before);
    assert.deepEqual(fs.readFileSync(changed.file), Buffer.alloc(before.length, 32));
    assert.equal(fs.readFileSync(extra.backup, 'utf8'), 'keep');
    assert.deepEqual(fs.readFileSync(hard.file), before);
  });
});

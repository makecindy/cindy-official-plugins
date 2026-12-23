import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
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
const { UNPROTECTED_MESSAGE, createPermissionGate, createTurnTracker } = require(path.join(pluginRoot, 'permission-gate.js'));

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
function runHook(launchDir, payload) {
  const agents = path.join(launchDir, '.agents');
  const hooks = JSON.parse(fs.readFileSync(path.join(agents, 'hooks.json'), 'utf8'))['cindy-permission-gate'];
  const handler = payload.hookEventName === 'PreToolUse' ? hooks.PreToolUse[0].hooks[0] : hooks.PreInvocation[0];
  const child = process.platform === 'win32'
    ? spawn('cmd.exe', ['/d', '/s', '/c', `"${handler.command}"`], { cwd: agents, windowsVerbatimArguments: true })
    : spawn('/bin/sh', ['-c', handler.command], { cwd: agents });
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
  const launchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-permission-gate-'));
  const gate = createPermissionGate(launchDir, { runner });
  await gate.ready;
  await settle();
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
    fs.rmSync(launchDir, { recursive: true, force: true });
  });
  await request(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} });
  await send({ id: 1, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version }, _meta: { antigravity: { tier: true } } } });
  await request(2, 'session/new', { cwd: '/project', mcpServers: [] });
  await send({ id: 2, result: { sessionId: 'one' } });
  return {
    client, agent, stops, launchDir, gate, send, request,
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
    hook: (payload) => runHook(launchDir, payload),
  };
}

describe('Antigravity permission gate', () => {
  test('is declared only when the hooks are installed and agy can hold every tool call', async (t) => {
    const current = await gatedRelay(t);
    assert.deepEqual(current.client[0].result._meta, {
      antigravity: { tier: true }, steering: { supported: true }, permissionGate: { supported: true },
    });
    const old = await gatedRelay(t, { version: '1.6.1' });
    assert.equal(old.client[0].result._meta.permissionGate, undefined);
    assert.equal(createPermissionGate(old.launchDir, { runner: null }), null);
    assert.equal(createPermissionGate(undefined), null);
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
    fs.rmSync(path.join(relay.launchDir, '.agents', 'cindy-read-gate.curl'), { force: true });
    assert.equal((await relay.hook(toolUse('c2'))).answer.decision, 'deny');
  });

  test('works through the Node helper where curl is missing', { skip: process.platform === 'win32' }, async (t) => {
    const relay = await gatedRelay(t, { runner: { kind: 'node', bin: process.execPath } });
    await relay.prompt(3, 'turn-owner');
    assert.equal((await relay.hook(toolUse('c1', { args: { Content: 'x'.repeat(1024 * 1024) } }))).answer, null);
    await relay.finish(3);
    await relay.prompt(4, 'turn-guest', RESTRICTED);
    assert.equal((await relay.hook(toolUse('c2'))).answer.decision, 'force_ask');
    relay.gate.close();
    assert.equal((await relay.hook(toolUse('c3'))).answer.decision, 'deny');
  });

  test('removed hook files are restored before a restricted turn reaches agy', async (t) => {
    const relay = await gatedRelay(t);
    fs.rmSync(path.join(relay.launchDir, '.agents'), { recursive: true });
    await relay.prompt(3, 'turn-guest', RESTRICTED);
    assert.equal((await relay.hook(toolUse('c1'))).answer.decision, 'force_ask');
  });

  test('a restricted turn that cannot be protected never reaches agy', async (t) => {
    const relay = await gatedRelay(t);
    fs.rmSync(path.join(relay.launchDir, '.agents'), { recursive: true });
    fs.writeFileSync(path.join(relay.launchDir, '.agents'), 'not a directory');
    await relay.prompt(3, 'turn-guest', RESTRICTED);
    assert.equal(relay.agent.at(-1).method, 'session/new');
    assert.equal(relay.client.at(-1).id, 3);
    assert.equal(relay.client.at(-1).error.message, UNPROTECTED_MESSAGE);
    assert.equal(relay.stops.length, 1);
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
});

describe('Antigravity permission gate turn tracking', () => {
  const decision = (tracker, payload) => { const body = tracker.hook(payload); return body ? JSON.parse(body).decision : 'pass'; };

  test('subagent calls ask, and their requests name the turn that started them', () => {
    const tracker = createTurnTracker();
    tracker.startTurn('one', { turnId: 'guest', scope: RESTRICTED });
    tracker.hook(invocation());
    tracker.hook(invocation('sub'));
    assert.equal(decision(tracker, toolUse('c1', { conversationId: 'sub' })), 'force_ask');
    assert.equal(tracker.turnOf('one', 'sub:c1').turnId, 'guest');
  });

  test('work of a restricted turn stays restricted and keeps its turn in a later ordinary turn', () => {
    const tracker = createTurnTracker();
    tracker.startTurn('one', { turnId: 'guest', scope: RESTRICTED });
    tracker.hook(invocation('sub'));
    tracker.startTurn('one', { turnId: 'owner' });
    tracker.hook(invocation('sub'));
    assert.equal(decision(tracker, toolUse('c1', { conversationId: 'sub' })), 'force_ask');
    assert.equal(tracker.turnOf('one', 'sub:c1').turnId, 'guest');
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
    assert.equal(tracker.turnOf('one', 'sub:c1').turnId, 'owner');
    // Woken again by the restricted turn: its work now belongs to that turn.
    tracker.hook(invocation('sub', 0));
    assert.equal(decision(tracker, toolUse('c2', { conversationId: 'sub' })), 'force_ask');
    assert.equal(tracker.turnOf('one', 'sub:c2').turnId, 'guest');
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

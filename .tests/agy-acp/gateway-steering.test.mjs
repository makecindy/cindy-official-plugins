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
const {
  HOST_PROXY_MODEL_ENV,
  HOST_PROXY_PROTOCOL_ENV,
  HOST_PROXY_TOKEN_ENV,
  HOST_PROXY_URL_ENV,
  createHostRoutingRelay,
} = require(path.join(pluginRoot, 'agy-host-routing.js'));
const { attachSteering } = require(path.join(pluginRoot, 'agy-steering.js'));
const { saveGatewayMode } = require(path.join(pluginRoot, 'gateway-mode.js'));

const GATEWAY_ERROR_MESSAGE =
  'Antigravity Gateway could not confirm the selected connection and model. Check the Gateway connection and retry.';
const MODEL_ID = 'gemini-4-neon';

function modelConfigOptions(currentValue, available = [currentValue]) {
  return [{
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue,
    options: available.map((value) => ({ value, name: value })),
  }];
}

function collectJsonLines(stream) {
  const messages = [];
  let buf = '';
  stream.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) messages.push(JSON.parse(line));
    }
  });
  return messages;
}

function flushStreams() {
  return new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
}

function createAttachHarness({ confirmAuth = () => true, nativeSteering = false } = {}) {
  const clientIn = new PassThrough();
  const clientOut = new PassThrough();
  const agentIn = new PassThrough();
  const agentOut = new PassThrough();
  const toClient = collectJsonLines(clientOut);
  const toAgent = collectJsonLines(agentIn);
  const gateway = createHostRoutingRelay({ gateway: true, modelId: MODEL_ID }, confirmAuth);
  const attached = attachSteering(
    clientIn,
    clientOut,
    { stdin: agentIn, stdout: agentOut },
    (err) => { if (err) throw err; },
    null,
    null,
    null,
    null,
    gateway,
  );
  const sendClient = (msg) => clientIn.write(JSON.stringify(Object.assign({ jsonrpc: '2.0' }, msg)) + '\n');
  const sendAgent = (msg) => agentOut.write(JSON.stringify(Object.assign({ jsonrpc: '2.0' }, msg)) + '\n');

  async function initAndOpen(sessionId = 'sess-1', openId = 10) {
    sendClient({ id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } });
    await flushStreams();
    sendAgent({
      id: 1,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'Antigravity ACP Server', version: '1.5.29' },
        agentCapabilities: { loadSession: true },
        ...(nativeSteering ? { _meta: { steering: { supported: true } } } : {}),
      },
    });
    await flushStreams();
    sendClient({ id: openId, method: 'session/new', params: { cwd: '/tmp', mcpServers: [] } });
    await flushStreams();
    sendAgent({
      id: openId,
      result: { sessionId, configOptions: modelConfigOptions(MODEL_ID) },
    });
    await flushStreams();
  }

  return {
    toClient,
    toAgent,
    sendClient,
    sendAgent,
    initAndOpen,
    close() {
      attached.detach();
      clientIn.end();
      agentOut.end();
    },
  };
}

function startJsonRpcProcess(command, args, env) {
  const proc = spawn(command, args, {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdoutBuf = '';
  let stderrBuf = '';
  let nextId = 1;
  const pending = new Map();
  const notifications = [];
  const orphanResponses = [];

  proc.stdout.on('data', (chunk) => {
    stdoutBuf += chunk.toString('utf8');
    let idx;
    while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
      const line = stdoutBuf.slice(0, idx).trim();
      stdoutBuf = stdoutBuf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.method === undefined && msg.id !== undefined) {
        const waiter = pending.get(msg.id);
        if (waiter) {
          pending.delete(msg.id);
          waiter.resolve(msg);
        } else {
          orphanResponses.push(msg);
        }
      } else {
        notifications.push(msg);
      }
    }
  });
  proc.stderr.on('data', (chunk) => {
    stderrBuf += chunk.toString('utf8');
  });

  const exited = new Promise((resolve) => {
    proc.once('exit', (code, signal) => {
      for (const waiter of pending.values()) {
        waiter.reject(new Error(`Process exited early (code=${code}, signal=${signal}): ${stderrBuf}`));
      }
      pending.clear();
      resolve({ code, signal, stderr: stderrBuf });
    });
  });

  function sendRaw(msg) {
    proc.stdin.write(JSON.stringify(Object.assign({ jsonrpc: '2.0' }, msg)) + '\n');
  }

  function rpc(method, params, timeoutMs = 8_000) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`RPC timeout for ${method} (id=${id}). stderr=${stderrBuf}`));
      }, timeoutMs);
      pending.set(id, {
        resolve: (msg) => { clearTimeout(timer); resolve(msg); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      });
      sendRaw({ id, method, params });
    });
  }

  async function waitForNotification(predicate, timeoutMs = 5_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const hit = notifications.find(predicate);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error(`Notification timeout. notifications=${JSON.stringify(notifications)} stderr=${stderrBuf}`);
  }

  async function close() {
    if (proc.exitCode === null && proc.signalCode === null) {
      try { proc.stdin.end(); } catch { /* ignore */ }
    }
    return exited;
  }

  return { proc, rpc, sendRaw, notifications, orphanResponses, waitForNotification, close };
}

describe('Gateway steering guard', () => {
  test('gatewayRelay.handleClientRequest enforces auth and active session on _session/steering', () => {
    let confirmed = true;
    const relay = createHostRoutingRelay({ gateway: true, modelId: MODEL_ID }, () => confirmed);
    const steer = (id) => ({ jsonrpc: '2.0', id, method: '_session/steering', params: { sessionId: 's1', prompt: [{ type: 'text', text: 'go' }] } });

    // Inactive session must be rejected.
    const beforeOpen = relay.handleClientRequest(steer(1));
    assert.equal(beforeOpen?.toClient?.error?.code, -32603);
    assert.equal(beforeOpen?.toClient?.error?.message, GATEWAY_ERROR_MESSAGE);

    // Active session with valid auth is allowed.
    assert.ok(relay.handleSessionOpenResponse({ id: 10, result: { sessionId: 's1', configOptions: modelConfigOptions(MODEL_ID) } }).message.result);
    assert.equal(relay.handleClientRequest(steer(2)), null);

    // Model drift via config_option_update invalidates active session and rejects _session/steering.
    relay.handleNotification({
      method: 'session/update',
      params: { sessionId: 's1', update: { sessionUpdate: 'config_option_update', configOptions: modelConfigOptions('gemini-3.1-pro') } },
    });
    const afterDrift = relay.handleClientRequest(steer(3));
    assert.equal(afterDrift?.toClient?.error?.code, -32603);
    assert.equal(afterDrift?.toClient?.error?.message, GATEWAY_ERROR_MESSAGE);

    // Reopen session, then fail confirmAuth(): _session/steering must be rejected and revoke active session.
    assert.ok(relay.handleSessionOpenResponse({ id: 11, result: { sessionId: 's1', configOptions: modelConfigOptions(MODEL_ID) } }).message.result);
    assert.equal(relay.handleClientRequest(steer(4)), null);
    confirmed = false;
    const afterAuthLoss = relay.handleClientRequest(steer(5));
    assert.equal(afterAuthLoss?.toClient?.error?.code, -32603);
    assert.equal(afterAuthLoss?.toClient?.error?.message, GATEWAY_ERROR_MESSAGE);

    // Even if confirmAuth() recovers later, the revoked session stays blocked until reopened.
    confirmed = true;
    const stillRevoked = relay.handleClientRequest(steer(6));
    assert.equal(stillRevoked?.toClient?.error?.code, -32603);
    assert.equal(stillRevoked?.toClient?.error?.message, GATEWAY_ERROR_MESSAGE);
  });

  test('local attachSteering keeps normal Gateway steering working without regression', async () => {
    const h = createAttachHarness({ confirmAuth: () => true });
    try {
      await h.initAndOpen('sess-ok');

      // Start turn 1.
      h.sendClient({ id: 20, method: 'session/prompt', params: { sessionId: 'sess-ok', prompt: [{ type: 'text', text: 'first' }] } });
      await flushStreams();
      assert.equal(h.toAgent.filter((m) => m.method === 'session/prompt').length, 1);

      // Direct steering 1 -> injected.
      h.sendClient({ id: 21, method: '_session/steering', params: { sessionId: 'sess-ok', prompt: [{ type: 'text', text: 'steer-1' }] } });
      await flushStreams();
      assert.deepEqual(h.toClient.find((m) => m.id === 21), { jsonrpc: '2.0', id: 21, result: { outcome: 'injected' } });
      const steer1Req = h.toAgent.filter((m) => m.method === 'session/prompt')[1];
      assert.deepEqual(steer1Req.params.prompt, [{ type: 'text', text: 'steer-1' }]);

      // Second steering while handoff is active -> queued.
      h.sendClient({ id: 22, method: '_session/steering', params: { sessionId: 'sess-ok', prompt: [{ type: 'text', text: 'steer-2' }] } });
      await flushStreams();
      assert.deepEqual(h.toClient.find((m) => m.id === 22), { jsonrpc: '2.0', id: 22, result: { outcome: 'queued' } });

      // Original prompt ends -> handoff completes and queued steer-2 dispatches.
      h.sendAgent({ id: 20, result: { stopReason: 'cancelled', usage: { outputTokens: 5 } } });
      await flushStreams();
      const steer2Req = h.toAgent.filter((m) => m.method === 'session/prompt')[2];
      assert.deepEqual(steer2Req.params.prompt, [{ type: 'text', text: 'steer-2' }]);

      // Finish steer-1 and steer-2.
      h.sendAgent({ id: steer1Req.id, result: { stopReason: 'cancelled', usage: { outputTokens: 7 } } });
      await flushStreams();
      h.sendAgent({ id: steer2Req.id, result: { stopReason: 'end_turn', usage: { outputTokens: 9 } } });
      await flushStreams();

      assert.deepEqual(h.toClient.find((m) => m.id === 20), {
        jsonrpc: '2.0',
        id: 20,
        result: { stopReason: 'end_turn', usage: { outputTokens: 21 } },
      });
    } finally {
      h.close();
    }
  });

  test('local attachSteering rejects direct _session/steering after model drift or auth loss without forwarding to agy', async () => {
    for (const nativeSteering of [false, true]) {
      let confirmed = true;
      const h = createAttachHarness({ confirmAuth: () => confirmed, nativeSteering });
      try {
        await h.initAndOpen('sess-drift');

        // Turn 1 starts while Gateway is valid.
        h.sendClient({ id: 20, method: 'session/prompt', params: { sessionId: 'sess-drift', prompt: [{ type: 'text', text: 'work' }] } });
        await flushStreams();
        const beforeCount = h.toAgent.length;

        // Model drifts mid-turn.
        h.sendAgent({
          method: 'session/update',
          params: { sessionId: 'sess-drift', update: { sessionUpdate: 'config_option_update', configOptions: modelConfigOptions('gemini-3.1-pro') } },
        });
        await flushStreams();

        h.sendClient({ id: 21, method: '_session/steering', params: { sessionId: 'sess-drift', prompt: [{ type: 'text', text: 'must-block' }] } });
        await flushStreams();

        const steerResp = h.toClient.find((m) => m.id === 21);
        assert.equal(steerResp?.error?.code, -32603);
        assert.equal(steerResp?.error?.message, GATEWAY_ERROR_MESSAGE);
        assert.equal(h.toAgent.length, beforeCount, 'rejected _session/steering must not send anything to agy');

        // Running turn still finishes cleanly without getting wedged.
        h.sendAgent({ id: 20, result: { stopReason: 'end_turn' } });
        await flushStreams();
        assert.equal(h.toClient.find((m) => m.id === 20)?.result?.stopReason, 'end_turn');

        // Reopen cleanly, then drop auth mid-turn and verify _session/steering is rejected too.
        h.sendClient({ id: 30, method: 'session/resume', params: { sessionId: 'sess-drift', cwd: '/tmp', mcpServers: [] } });
        await flushStreams();
        h.sendAgent({ id: 30, result: { sessionId: 'sess-drift', configOptions: modelConfigOptions(MODEL_ID) } });
        await flushStreams();

        h.sendClient({ id: 31, method: 'session/prompt', params: { sessionId: 'sess-drift', prompt: [{ type: 'text', text: 'turn-2' }] } });
        await flushStreams();
        const beforeAuthFail = h.toAgent.length;
        confirmed = false;

        h.sendClient({ id: 32, method: '_session/steering', params: { sessionId: 'sess-drift', prompt: [{ type: 'text', text: 'auth-lost' }] } });
        await flushStreams();

        const authErr = h.toClient.find((m) => m.id === 32);
        assert.equal(authErr?.error?.code, -32603);
        assert.equal(authErr?.error?.message, GATEWAY_ERROR_MESSAGE);
        assert.equal(h.toAgent.length, beforeAuthFail, 'auth-failed _session/steering must not send anything to agy');
      } finally {
        h.close();
      }
    }
  });

  test('local attachSteering intercepts queued steering in drainQueue on model drift and cleans up state', async () => {
    const h = createAttachHarness({ confirmAuth: () => true });
    try {
      await h.initAndOpen('sess-q1');

      h.sendClient({ id: 20, method: 'session/prompt', params: { sessionId: 'sess-q1', prompt: [{ type: 'text', text: 'turn-1' }] } });
      await flushStreams();
      h.sendClient({ id: 21, method: '_session/steering', params: { sessionId: 'sess-q1', prompt: [{ type: 'text', text: 'steer-1' }] } });
      await flushStreams();
      h.sendClient({ id: 22, method: '_session/steering', params: { sessionId: 'sess-q1', prompt: [{ type: 'text', text: 'steer-2-blocked' }] } });
      await flushStreams();
      assert.deepEqual(h.toClient.find((m) => m.id === 22), { jsonrpc: '2.0', id: 22, result: { outcome: 'queued' } });

      const steer1Req = h.toAgent.filter((m) => m.method === 'session/prompt')[1];

      // Model drifts while steer-2 is queued waiting for turn-1 handoff.
      h.sendAgent({
        method: 'session/update',
        params: { sessionId: 'sess-q1', update: { sessionUpdate: 'config_option_update', configOptions: modelConfigOptions('gemini-3.1-pro') } },
      });
      await flushStreams();

      // Original prompt finishes -> handoff completes, drainQueue attempts to dispatch steer-2.
      h.sendAgent({ id: 20, result: { stopReason: 'cancelled' } });
      await flushStreams();

      const promptsSent = h.toAgent.filter((m) => m.method === 'session/prompt');
      assert.equal(promptsSent.length, 2, 'must not send queued steer-2 as session/prompt after model drift');
      assert.ok(
        h.toAgent.some((m) => m.method === 'session/cancel' && m.params?.sessionId === 'sess-q1'),
        'should cancel the in-flight replacement prompt when queued steering is blocked',
      );

      // In-flight steer-1 settles -> client receives Gateway error on original turn id 20, no orphan cindy-steer reply.
      h.sendAgent({ id: steer1Req.id, result: { stopReason: 'cancelled' } });
      await flushStreams();

      const turnErr = h.toClient.find((m) => m.id === 20);
      assert.equal(turnErr?.error?.code, -32603);
      assert.equal(turnErr?.error?.message, GATEWAY_ERROR_MESSAGE);
      assert.equal(h.toClient.find((m) => m.id === steer1Req.id), undefined, 'must not leak internal steer id to client');

      // Reopen session validly -> subsequent turn must succeed (steering state machine was cleanly cleared).
      h.sendClient({ id: 30, method: 'session/resume', params: { sessionId: 'sess-q1', cwd: '/tmp', mcpServers: [] } });
      await flushStreams();
      h.sendAgent({ id: 30, result: { sessionId: 'sess-q1', configOptions: modelConfigOptions(MODEL_ID) } });
      await flushStreams();

      h.sendClient({ id: 31, method: 'session/prompt', params: { sessionId: 'sess-q1', prompt: [{ type: 'text', text: 'turn-2' }] } });
      await flushStreams();
      assert.equal(h.toAgent.filter((m) => m.method === 'session/prompt').length, 3);
      h.sendAgent({ id: 31, result: { stopReason: 'end_turn' } });
      await flushStreams();
      assert.equal(h.toClient.find((m) => m.id === 31)?.result?.stopReason, 'end_turn');
    } finally {
      h.close();
    }
  });

  test('local attachSteering intercepts queued steering in startQueuedTurnSegment when replacement finishes early', async () => {
    let confirmed = true;
    const h = createAttachHarness({ confirmAuth: () => confirmed });
    try {
      await h.initAndOpen('sess-q2');

      h.sendClient({ id: 20, method: 'session/prompt', params: { sessionId: 'sess-q2', prompt: [{ type: 'text', text: 'turn-1' }] } });
      await flushStreams();
      h.sendClient({ id: 21, method: '_session/steering', params: { sessionId: 'sess-q2', prompt: [{ type: 'text', text: 'steer-1' }] } });
      await flushStreams();
      h.sendClient({ id: 22, method: '_session/steering', params: { sessionId: 'sess-q2', prompt: [{ type: 'text', text: 'steer-2-blocked' }] } });
      await flushStreams();

      const steer1Req = h.toAgent.filter((m) => m.method === 'session/prompt')[1];

      // Replacement finishes out-of-order BEFORE original prompt responds.
      h.sendAgent({ id: steer1Req.id, result: { stopReason: 'end_turn' } });
      await flushStreams();

      // Auth fails before original prompt response arrives.
      confirmed = false;
      h.sendAgent({ id: 20, result: { stopReason: 'cancelled' } });
      await flushStreams();

      assert.equal(h.toAgent.filter((m) => m.method === 'session/prompt').length, 2, 'must not dispatch steer-2');
      const turnErr = h.toClient.find((m) => m.id === 20);
      assert.equal(turnErr?.error?.code, -32603);
      assert.equal(turnErr?.error?.message, GATEWAY_ERROR_MESSAGE);

      // Reopen cleanly and verify no stale turn blocks future prompts.
      confirmed = true;
      h.sendClient({ id: 30, method: 'session/resume', params: { sessionId: 'sess-q2', cwd: '/tmp', mcpServers: [] } });
      await flushStreams();
      h.sendAgent({ id: 30, result: { sessionId: 'sess-q2', configOptions: modelConfigOptions(MODEL_ID) } });
      await flushStreams();
      h.sendClient({ id: 31, method: 'session/prompt', params: { sessionId: 'sess-q2', prompt: [{ type: 'text', text: 'recovered' }] } });
      await flushStreams();
      h.sendAgent({ id: 31, result: { stopReason: 'end_turn' } });
      await flushStreams();
      assert.equal(h.toClient.find((m) => m.id === 31)?.result?.stopReason, 'end_turn');
    } finally {
      h.close();
    }
  });

  test('local attachSteering intercepts queued steering drained after permission reply when model drifts', async () => {
    const h = createAttachHarness({ confirmAuth: () => true });
    try {
      await h.initAndOpen('sess-perm');

      h.sendClient({ id: 20, method: 'session/prompt', params: { sessionId: 'sess-perm', prompt: [{ type: 'text', text: 'turn-1' }] } });
      await flushStreams();
      h.sendClient({ id: 21, method: '_session/steering', params: { sessionId: 'sess-perm', prompt: [{ type: 'text', text: 'steer-1' }] } });
      await flushStreams();
      h.sendClient({ id: 22, method: '_session/steering', params: { sessionId: 'sess-perm', prompt: [{ type: 'text', text: 'steer-2-after-perm' }] } });
      await flushStreams();

      const steer1Req = h.toAgent.filter((m) => m.method === 'session/prompt')[1];

      // Interactive permission request blocks drainQueue during handoff.
      h.sendAgent({ id: 'perm-1', method: 'session/request_permission', params: { sessionId: 'sess-perm' } });
      await flushStreams();
      h.sendAgent({ id: 20, result: { stopReason: 'cancelled' } });
      await flushStreams();
      assert.equal(h.toAgent.filter((m) => m.method === 'session/prompt').length, 2);

      // Model drifts while waiting for permission reply.
      h.sendAgent({
        method: 'session/update',
        params: { sessionId: 'sess-perm', update: { sessionUpdate: 'config_option_update', configOptions: modelConfigOptions('gemini-3.1-pro') } },
      });
      await flushStreams();

      // Client replies to permission request -> reply forwarded, drainQueue blocks steer-2 and cancels instead.
      h.sendClient({ id: 'perm-1', result: { outcome: { outcome: 'selected', optionId: 'allow' } } });
      await flushStreams();

      assert.equal(h.toAgent.filter((m) => m.method === 'session/prompt').length, 2, 'must not send steer-2 after permission reply');
      assert.ok(h.toAgent.some((m) => m.id === 'perm-1' && m.result));
      assert.ok(h.toAgent.some((m) => m.method === 'session/cancel' && m.params?.sessionId === 'sess-perm'));

      // In-flight steer-1 settles -> original turn receives Gateway error.
      h.sendAgent({ id: steer1Req.id, result: { stopReason: 'cancelled' } });
      await flushStreams();
      const turnErr = h.toClient.find((m) => m.id === 20);
      assert.equal(turnErr?.error?.code, -32603);
      assert.equal(turnErr?.error?.message, GATEWAY_ERROR_MESSAGE);
    } finally {
      h.close();
    }
  });

  test('agy-acp Gateway entry blocks direct and queued steering after Tier 4 catalog fallback in task log', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-agy-gw-steer-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const binDir = path.join(dir, 'bin');
    const homeDir = path.join(dir, 'home');
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(homeDir, { recursive: true });
    const recordFile = path.join(dir, 'requests.json');
    const logPathFile = path.join(dir, 'log-path.txt');

    const fakeAgyScript = `
const fs = require('node:fs');
const recordFile = process.env.FAKE_AGY_RECORD;
const logPathFile = process.env.FAKE_AGY_LOG_PATH_FILE;
const logIdx = process.argv.indexOf('--log-file');
const logFile = logIdx >= 0 ? process.argv[logIdx + 1] : null;
if (logFile) {
  fs.writeFileSync(logPathFile, logFile, 'utf8');
  fs.appendFileSync(logFile, 'I1214 13:01:00.123456 197 auth.go:187] ChainedAuth: authenticated via gateway (effective: gateway)\\n');
}
const requests = [];
function save() { fs.writeFileSync(recordFile, JSON.stringify(requests, null, 2)); }
function send(msg) { process.stdout.write(JSON.stringify(Object.assign({ jsonrpc: '2.0' }, msg)) + '\\n'); }
const modelOpt = (v) => [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: v, options: [{ value: v, name: v }] }];
let prompts = [];
let buf = '';
process.stdin.on('data', (chunk) => {
  buf += chunk.toString('utf8');
  let idx;
  while ((idx = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    requests.push(msg);
    save();
    if (msg.method === 'initialize') {
      send({
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'Antigravity ACP Server', version: '1.5.29' },
          agentCapabilities: { loadSession: true },
          authMethods: [],
        },
      });
    } else if (msg.method === 'session/new') {
      send({ id: msg.id, result: { sessionId: 'sess-e2e', configOptions: modelOpt(process.env.AGY_LLM_GATEWAY_MODELS) } });
    } else if (msg.method === 'session/prompt') {
      prompts.push(msg);
      send({ method: 'session/update', params: { sessionId: 'sess-e2e', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'prompt-' + prompts.length } } } });
      if (prompts.length === 2) {
        // Trigger Tier 4 fallback right after steer-2 is queued, then finish prompt 1 so drainQueue runs.
        setTimeout(() => {
          fs.appendFileSync(logFile, 'I1214 13:01:05.312649 197 model_discovery.go:176] [ModelConfig] Resolving models from Tier 4 (Built-in default catalog fallback)\\n');
          send({ id: prompts[0].id, result: { stopReason: 'cancelled' } });
        }, 80);
      }
    } else if (msg.method === 'session/cancel') {
      const current = prompts[prompts.length - 1];
      if (current) send({ id: current.id, result: { stopReason: 'cancelled' } });
    }
  }
});
`;
    const scriptPath = path.join(binDir, 'agy');
    if (process.platform === 'win32') {
      const jsPath = path.join(binDir, 'agy-fake.js');
      fs.writeFileSync(jsPath, fakeAgyScript, 'utf8');
      fs.writeFileSync(path.join(binDir, 'agy.cmd'), `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`, 'utf8');
    } else {
      fs.writeFileSync(scriptPath, `#!/usr/bin/env node\n${fakeAgyScript}`, 'utf8');
      fs.chmodSync(scriptPath, 0o755);
    }

    const env = {
      PATH: binDir + path.delimiter + process.env.PATH,
      HOME: homeDir,
      XDG_CONFIG_HOME: dir,
      LOCALAPPDATA: dir,
      ProgramData: dir,
      FAKE_AGY_RECORD: recordFile,
      FAKE_AGY_LOG_PATH_FILE: logPathFile,
      [HOST_PROXY_URL_ENV]: 'http://127.0.0.1:43210',
      [HOST_PROXY_TOKEN_ENV]: 'ephemeral-test-token',
      [HOST_PROXY_PROTOCOL_ENV]: 'google-generative-ai',
      [HOST_PROXY_MODEL_ENV]: MODEL_ID,
    };
    assert.equal(saveGatewayMode('gateway', env).ok, true);

    const proc = startJsonRpcProcess(process.execPath, [path.join(pluginRoot, 'agy-acp.js')], env);
    try {
      assert.ok((await proc.rpc('initialize', { protocolVersion: 1, clientCapabilities: {} })).result);
      assert.ok((await proc.rpc('session/new', { cwd: dir, mcpServers: [] })).result);

      // Start turn 1, inject steer 1, queue steer 2 before Tier 4 fallback fires.
      const turn1Promise = proc.rpc('session/prompt', { sessionId: 'sess-e2e', prompt: [{ type: 'text', text: 'first' }] });
      await proc.waitForNotification((n) => n.params?.update?.content?.text === 'prompt-1');

      const steer1 = await proc.rpc('_session/steering', { sessionId: 'sess-e2e', prompt: [{ type: 'text', text: 'steer-1' }] });
      assert.deepEqual(steer1.result, { outcome: 'injected' });
      const steer2 = await proc.rpc('_session/steering', { sessionId: 'sess-e2e', prompt: [{ type: 'text', text: 'steer-2-must-block' }] });
      assert.deepEqual(steer2.result, { outcome: 'queued' });

      // Turn 1 settles with Gateway error once Tier 4 fallback blocks steer-2 dispatch.
      const turn1Result = await turn1Promise;
      assert.equal(turn1Result.error?.code, -32603);
      assert.equal(turn1Result.error?.message, GATEWAY_ERROR_MESSAGE);
      assert.deepEqual(proc.orphanResponses, []);

      // Direct _session/steering after Tier 4 fallback is also rejected immediately.
      const steer3 = await proc.rpc('_session/steering', { sessionId: 'sess-e2e', prompt: [{ type: 'text', text: 'steer-3-direct-block' }] });
      assert.equal(steer3.error?.code, -32603);
      assert.equal(steer3.error?.message, GATEWAY_ERROR_MESSAGE);

      const recorded = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
      const sentPrompts = recorded.filter((r) => r.method === 'session/prompt');
      assert.equal(sentPrompts.length, 2, 'only initial prompt and pre-fallback steer-1 may reach agy');
      assert.equal(recorded.filter((r) => r.method === '_session/steering').length, 0);
    } finally {
      await proc.close();
    }
  });

  test('remote-workspace Gateway path guards direct and queued steering on model drift and auth loss without breaking normal steering', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-agy-remote-gw-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const binDir = path.join(dir, 'bin');
    const homeDir = path.join(dir, 'home');
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(homeDir, { recursive: true });

    const runRemoteScenario = async (scenario) => {
      const recordFile = path.join(dir, `remote-${scenario}.json`);
      const authFlagFile = path.join(dir, `auth-${scenario}.txt`);
      fs.writeFileSync(authFlagFile, '1', 'utf8');

      const fakeAgyScript = `
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--version') {
  process.stdout.write('agy 1.5.14\\n');
  process.exit(0);
}
const restricted = args.includes('--agent');
const scenario = ${JSON.stringify(scenario)};
const recordFile = ${JSON.stringify(recordFile)};
const authFlagFile = ${JSON.stringify(authFlagFile)};
const requests = [];
const save = () => { if (restricted) fs.writeFileSync(recordFile, JSON.stringify(requests, null, 2)); };
const send = (msg) => process.stdout.write(JSON.stringify(Object.assign({ jsonrpc: '2.0' }, msg)) + '\\n');
const modelOpt = (v) => [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: v, options: [{ value: v, name: v }] }];
const prompts = [];
let buf = '';
process.stdin.on('data', (chunk) => {
  buf += chunk.toString('utf8');
  let idx;
  while ((idx = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (restricted) { requests.push(msg); save(); }
    if (msg.method === 'initialize') {
      send({
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'Antigravity ACP Server', version: '1.5.14' },
          agentCapabilities: { loadSession: true },
          authMethods: [],
        },
      });
    } else if (msg.method === 'session/new' || msg.method === 'session/resume') {
      send({ id: msg.id, result: { sessionId: 'sess-r', configOptions: modelOpt(${JSON.stringify(MODEL_ID)}) } });
    } else if (msg.method === 'session/prompt') {
      prompts.push(msg);
      send({ method: 'session/update', params: { sessionId: 'sess-r', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'remote-prompt-' + prompts.length } } } });
      if (scenario === 'normal' && prompts.length === 2) {
        setTimeout(() => {
          send({ id: prompts[0].id, result: { stopReason: 'cancelled', usage: { outputTokens: 4 } } });
        }, 60);
      } else if (scenario === 'normal' && prompts.length === 3) {
        send({ id: prompts[1].id, result: { stopReason: 'cancelled', usage: { outputTokens: 6 } } });
        send({ id: prompts[2].id, result: { stopReason: 'end_turn', usage: { outputTokens: 8 } } });
      } else if (scenario === 'direct-drift' && prompts.length === 1) {
        send({ method: 'session/update', params: { sessionId: 'sess-r', update: { sessionUpdate: 'config_option_update', configOptions: modelOpt('gemini-3.1-pro') } } });
      } else if (scenario === 'queued-drift' && prompts.length === 2) {
        setTimeout(() => {
          send({ method: 'session/update', params: { sessionId: 'sess-r', update: { sessionUpdate: 'config_option_update', configOptions: modelOpt('gemini-3.1-pro') } } });
          send({ id: prompts[0].id, result: { stopReason: 'cancelled' } });
        }, 80);
      } else if (scenario === 'queued-early-auth' && prompts.length === 2) {
        setTimeout(() => {
          send({ id: prompts[1].id, result: { stopReason: 'end_turn' } });
          fs.writeFileSync(authFlagFile, '0', 'utf8');
          send({ id: prompts[0].id, result: { stopReason: 'cancelled' } });
        }, 80);
      } else if (scenario === 'queued-drift' && prompts.length === 3) {
        send({ id: msg.id, result: { stopReason: 'end_turn' } });
      }
    } else if (msg.method === 'session/cancel') {
      const current = prompts[prompts.length - 1];
      if (current) send({ id: current.id, result: { stopReason: 'cancelled' } });
    }
  }
});
`;
      const fakeAgyPath = path.join(binDir, `agy-${scenario}`);
      let agyExe = fakeAgyPath;
      if (process.platform === 'win32') {
        const jsPath = `${fakeAgyPath}.js`;
        fs.writeFileSync(jsPath, fakeAgyScript, 'utf8');
        agyExe = `${fakeAgyPath}.cmd`;
        fs.writeFileSync(agyExe, `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`, 'utf8');
      } else {
        fs.writeFileSync(fakeAgyPath, `#!/usr/bin/env node\n${fakeAgyScript}`, 'utf8');
        fs.chmodSync(fakeAgyPath, 0o755);
      }

      const runnerScript = `
const fs = require('node:fs');
const { createHostRoutingRelay } = require(${JSON.stringify(path.join(pluginRoot, 'agy-host-routing.js'))});
const { acpArgsFor, spawnAgy, killTree } = require(${JSON.stringify(path.join(pluginRoot, 'resolve-agy.js'))});
const remoteWorkspace = require(${JSON.stringify(path.join(pluginRoot, 'remote-workspace.js'))});
const authFlagFile = ${JSON.stringify(authFlagFile)};
const hostRoutingRelay = createHostRoutingRelay(
  { gateway: true, modelId: ${JSON.stringify(MODEL_ID)} },
  () => fs.readFileSync(authFlagFile, 'utf8').trim() === '1',
);
remoteWorkspace.startRemoteWorkspace(${JSON.stringify(agyExe)}, {
  acpArgs: acpArgsFor({}),
  agyVersion: '1.5.14',
  hostRoutingRelay,
  spawnAgy,
  killTree,
  exitAfterStderr: (line, code) => { process.stderr.write(line + '\\n'); process.exit(code); },
  describe: (e) => String(e && e.message || e),
  exitCodeFor: (code) => (typeof code === 'number' ? code : 1),
  notFoundExitCode: 127,
  timings: { stdinEndGrace: 2000, signalGrace: 500, flush: 500 },
});
`;
      const runnerPath = path.join(dir, `runner-${scenario}.cjs`);
      fs.writeFileSync(runnerPath, runnerScript, 'utf8');

      const proc = startJsonRpcProcess(process.execPath, [runnerPath], { HOME: homeDir });
      try {
        assert.ok((await proc.rpc('initialize', { protocolVersion: 1, clientCapabilities: {} })).result);
        const opened = await proc.rpc('session/new', {
          cwd: dir,
          mcpServers: [{ name: 'cindy_exec', type: 'http', url: 'http://127.0.0.1:1/mcp' }],
        });
        assert.equal(opened.result?.sessionId, 'sess-r');

        if (scenario === 'normal') {
          const turn1 = proc.rpc('session/prompt', { sessionId: 'sess-r', prompt: [{ type: 'text', text: 'first' }] });
          await proc.waitForNotification((n) => n.params?.update?.content?.text === 'remote-prompt-1');
          const s1 = await proc.rpc('_session/steering', { sessionId: 'sess-r', prompt: [{ type: 'text', text: 'steer-1' }] });
          assert.deepEqual(s1.result, { outcome: 'injected' });
          const s2 = await proc.rpc('_session/steering', { sessionId: 'sess-r', prompt: [{ type: 'text', text: 'steer-2' }] });
          assert.deepEqual(s2.result, { outcome: 'queued' });
          const res = await turn1;
          assert.deepEqual(res.result, { stopReason: 'end_turn', usage: { outputTokens: 18 } });
        } else if (scenario === 'direct-drift') {
          const turn1 = proc.rpc('session/prompt', { sessionId: 'sess-r', prompt: [{ type: 'text', text: 'first' }] });
          turn1.catch(() => {});
          await proc.waitForNotification((n) => n.params?.update?.sessionUpdate === 'config_option_update');
          const s1 = await proc.rpc('_session/steering', { sessionId: 'sess-r', prompt: [{ type: 'text', text: 'blocked' }] });
          assert.equal(s1.error?.code, -32603);
          assert.equal(s1.error?.message, GATEWAY_ERROR_MESSAGE);
          proc.sendRaw({ method: 'session/cancel', params: { sessionId: 'sess-r' } });
          assert.equal((await turn1).result?.stopReason, 'cancelled');
          const recorded = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
          assert.equal(recorded.filter((r) => r.method === 'session/prompt').length, 1);
          assert.equal(recorded.filter((r) => r.method === '_session/steering').length, 0);
        } else if (scenario === 'queued-drift') {
          const turn1 = proc.rpc('session/prompt', { sessionId: 'sess-r', prompt: [{ type: 'text', text: 'first' }] });
          await proc.waitForNotification((n) => n.params?.update?.content?.text === 'remote-prompt-1');
          const s1 = await proc.rpc('_session/steering', { sessionId: 'sess-r', prompt: [{ type: 'text', text: 'steer-1' }] });
          assert.deepEqual(s1.result, { outcome: 'injected' });
          const s2 = await proc.rpc('_session/steering', { sessionId: 'sess-r', prompt: [{ type: 'text', text: 'steer-2-blocked' }] });
          assert.deepEqual(s2.result, { outcome: 'queued' });
          const res = await turn1;
          assert.equal(res.error?.code, -32603);
          assert.equal(res.error?.message, GATEWAY_ERROR_MESSAGE);
          assert.deepEqual(proc.orphanResponses, []);
          const recorded = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
          assert.equal(recorded.filter((r) => r.method === 'session/prompt').length, 2);

          // Reopen validly and verify the next turn works cleanly.
          const reopened = await proc.rpc('session/resume', {
            sessionId: 'sess-r',
            cwd: dir,
            mcpServers: [{ name: 'cindy_exec', type: 'http', url: 'http://127.0.0.1:1/mcp' }],
          });
          assert.equal(reopened.result?.sessionId, 'sess-r');
          const turn2 = await proc.rpc('session/prompt', { sessionId: 'sess-r', prompt: [{ type: 'text', text: 'turn-2' }] });
          assert.equal(turn2.result?.stopReason, 'end_turn');
        } else if (scenario === 'queued-early-auth') {
          const turn1 = proc.rpc('session/prompt', { sessionId: 'sess-r', prompt: [{ type: 'text', text: 'first' }] });
          await proc.waitForNotification((n) => n.params?.update?.content?.text === 'remote-prompt-1');
          const s1 = await proc.rpc('_session/steering', { sessionId: 'sess-r', prompt: [{ type: 'text', text: 'steer-1' }] });
          assert.deepEqual(s1.result, { outcome: 'injected' });
          const s2 = await proc.rpc('_session/steering', { sessionId: 'sess-r', prompt: [{ type: 'text', text: 'steer-2-blocked' }] });
          assert.deepEqual(s2.result, { outcome: 'queued' });
          const res = await turn1;
          assert.equal(res.error?.code, -32603);
          assert.equal(res.error?.message, GATEWAY_ERROR_MESSAGE);
          assert.deepEqual(proc.orphanResponses, []);
          const recorded = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
          assert.equal(recorded.filter((r) => r.method === 'session/prompt').length, 2);
        }
      } finally {
        await proc.close();
      }
    };

    for (const scenario of ['normal', 'direct-drift', 'queued-drift', 'queued-early-auth']) {
      await runRemoteScenario(scenario);
    }
  });
});

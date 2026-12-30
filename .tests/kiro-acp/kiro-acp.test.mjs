import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fixturePath, homeEnv, tempEnv, testEnv, writeMockKiro, writeMockKiroWrapper } from './platform-fixture.mjs';

const entryPath = path.resolve(import.meta.dirname, '..', '..', 'kiro-acp', 'kiro-acp.js');

function spawnRelay(args, env) {
  return spawn(process.execPath, [entryPath, ...args], {
    env: testEnv(env),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

test('kiro-acp.js relays ACP JSON-RPC verbatim and flushes final stdout before exiting', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-relay-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });

  const mockScript = path.join(dir, 'mock-kiro.cjs');
  fs.writeFileSync(mockScript, `
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      const req = JSON.parse(line);
      if (req.method === 'initialize') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1, argv: process.argv.slice(2) } }) + '\\n');
        // Immediately exit after writing to verify stdout flushing on exit.
        process.exit(0);
      }
    });
  `);
  const kiroBin = writeMockKiroWrapper(binDir, mockScript);

  const relay = spawnRelay([], { ...homeEnv(home), PATH: fixturePath(binDir) });
  let stdout = '';
  let stderr = '';
  relay.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
  relay.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });

  relay.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } }) + '\n');

  const code = await new Promise((resolve) => relay.once('close', resolve));
  assert.equal(code, 0, `unexpected exit code ${code}, stderr=${stderr}`);
  const response = JSON.parse(stdout.trim());
  assert.equal(response.id, 1);
  assert.deepEqual(response.result.argv, ['acp']);
});

test('kiro-acp.js fails closed with exit code 78 when host-tools-only is missing the remote workspace flag', async () => {
  const relay = spawnRelay(['--cindy-host-tools-only'], {});
  let stderr = '';
  relay.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  const code = await new Promise((resolve) => relay.once('close', resolve));
  assert.equal(code, 78);
  assert.match(stderr, /require[s]? --cindy-remote-workspace/i);
});

test('kiro-acp.js launches remote workspace in isolated cindy-remote sandbox with v3 trusted flags', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-remote-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });

  const mockScript = path.join(dir, 'mock-kiro.cjs');
  fs.writeFileSync(mockScript, `
    const fs = require('node:fs');
    const path = require('node:path');
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      const req = JSON.parse(line);
      if (req.method === 'initialize') {
        const agentFile = path.join(process.cwd(), '.kiro', 'agents', 'cindy-remote.json');
        const agent = JSON.parse(fs.readFileSync(agentFile, 'utf8'));
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: req.id,
          result: { protocolVersion: 1, argv: process.argv.slice(2), cwd: process.cwd(), agent },
        }) + '\\n');
        process.exit(0);
      }
    });
  `);
  const kiroBin = writeMockKiroWrapper(binDir, mockScript);

  const relay = spawnRelay(['--cindy-remote-workspace'], { ...homeEnv(home), PATH: fixturePath(binDir) });
  let stdout = '';
  let stderr = '';
  relay.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
  relay.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  relay.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } }) + '\n');

  const code = await new Promise((resolve) => relay.once('close', resolve));
  assert.equal(code, 0, `unexpected exit code ${code}, stderr=${stderr}`);
  const response = JSON.parse(stdout.trim());
  assert.deepEqual(response.result.argv, ['acp', '--agent-engine', 'v3', '--workspace-trust=trusted']);
  assert.equal(response.result.agent.name, 'cindy-remote');
  assert.deepEqual(response.result.agent.tools, []);
  assert.equal(fs.existsSync(response.result.cwd), false, 'remote sandbox must be cleaned up on exit');
});

async function assertProcessGone(pid, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error && error.code === 'ESRCH') return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`process ${pid} is still alive`);
}

function startLineClient(relay) {
  let buffer = '';
  const messages = [];
  const waiters = [];
  relay.stdout.setEncoding('utf8');
  relay.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let parsed;
      try { parsed = JSON.parse(line); } catch { continue; }
      messages.push(parsed);
      for (const waiter of waiters.splice(0)) waiter();
    }
  });
  return {
    messages,
    async waitFor(predicate, timeoutMs = 8000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const found = messages.find(predicate);
        if (found) return found;
        await new Promise((resolve) => {
          waiters.push(resolve);
          setTimeout(resolve, 25);
        });
      }
      throw new Error('message not received');
    },
    send(message) { relay.stdin.write(JSON.stringify(message) + '\n'); },
  };
}

for (const dialect of ['legacy', 'async']) {
  test(`model selection reaches the ${dialect} engine before prompt`, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-merge-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const binDir = path.join(dir, 'bin');
    const home = path.join(dir, 'home');
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(home, { recursive: true });

    const mockScript = path.join(dir, 'mock-kiro.cjs');
    fs.writeFileSync(mockScript, `
      const readline = require('node:readline');
      const rl = readline.createInterface({ input: process.stdin });
      const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
      const modelOptions = [
        { type: 'select', id: 'model', name: 'Model', category: 'model', currentValue: 'kimi-k3',
          options: [{ value: 'kimi-k3', name: 'kimi-k3' }, { value: 'deepseek-3.2', name: 'deepseek-3.2' }] },
        { type: 'select', id: 'effortLevel', category: 'thought_level', currentValue: 'max',
          options: [{ value: 'low', name: 'Low' }, { value: 'max', name: 'Max' }] },
      ];
      let current = 'kimi-k3';
      rl.on('line', (line) => {
        const req = JSON.parse(line);
        if (req.method === 'initialize') {
          send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1, agentCapabilities: {} } });
        } else if (req.method === 'session/new') {
          if (process.env.TEST_DIALECT === 'legacy') {
            return send({ jsonrpc: '2.0', id: req.id, result: { sessionId: 'sess-1', models: {
              currentModelId: current, availableModels: modelOptions[0].options.map(m => ({modelId: m.value, name: m.name}))
            } } });
          }
          send({ jsonrpc: '2.0', id: req.id, result: { sessionId: 'sess-1' } });
          setTimeout(() => {
            send({ jsonrpc: '2.0', method: 'session/update',
              params: { sessionId: 'sess-1', update: { sessionUpdate: 'config_option_update', configOptions: modelOptions } } });
          }, 80);
        } else if (req.method === (process.env.TEST_DIALECT === 'legacy' ? 'session/set_model' : 'session/set_config_option')) {
          const requested = req.params.modelId || req.params.value;
          if (requested !== 'deepseek-3.2') return send({ jsonrpc: '2.0', id: req.id, error: { code: -32602, message: 'Unknown model' } });
          current = requested;
          send({ jsonrpc: '2.0', id: req.id, result: {} });
        } else if (req.method === 'session/prompt') {
          send({ jsonrpc: '2.0', id: req.id, result: { executedWith: current } });
        }
      });
    `);
    const kiroBin = writeMockKiroWrapper(binDir, mockScript);

    const relay = spawn(process.execPath, [entryPath], {
      env: testEnv({ ...homeEnv(home), TEST_DIALECT: dialect, PATH: fixturePath(binDir) }),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    t.after(() => { try { relay.kill('SIGKILL'); } catch { /* already gone */ } });
    const client = startLineClient(relay);

    client.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } });
    await client.waitFor((m) => m.id === 1 && m.result, 15000);

    client.send({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: '/tmp', mcpServers: [] } });
    const response = await client.waitFor((m) => m.id === 2 && m.result);
    assert.equal(response.result.sessionId, 'sess-1');
    assert.ok(Array.isArray(response.result.configOptions), 'session/new must carry the model options');
    const model = response.result.configOptions.find((option) => option.id === 'model');
    assert.equal(model.currentValue, 'kimi-k3');
    assert.equal(model.options.length, 2);

    // The original asynchronous update is still forwarded afterwards.
    if (dialect === 'async') await client.waitFor((m) => m.method === 'session/update');
    const set = (id, value) => client.send({ jsonrpc: '2.0', id, method: 'session/set_config_option',
      params: { sessionId: response.result.sessionId, configId: model.id, value } });
    set(3, 'deepseek-3.2');
    assert.deepEqual((await client.waitFor(m => m.id === 3)).result, {});
    set(4, 'missing');
    assert.equal((await client.waitFor(m => m.id === 4)).error.code, -32602);
    client.send({ jsonrpc: '2.0', id: 5, method: 'session/prompt', params: { sessionId: response.result.sessionId } });
    assert.equal((await client.waitFor(m => m.id === 5)).result.executedWith, 'deepseek-3.2');

    relay.stdin.end();
  });
}

test('kiro-acp.js releases session/new without waiting forever when Kiro never sends models', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-merge-timeout-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });

  const mockScript = path.join(dir, 'mock-kiro.cjs');
  fs.writeFileSync(mockScript, `
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
    rl.on('line', (line) => {
      const req = JSON.parse(line);
      if (req.method === 'initialize') send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1 } });
      else if (req.method === 'session/new') send({ jsonrpc: '2.0', id: req.id, result: { sessionId: 'sess-2' } });
    });
  `);
  const kiroBin = writeMockKiroWrapper(binDir, mockScript);

  const relay = spawn(process.execPath, [entryPath], {
    env: testEnv({ ...homeEnv(home), PATH: fixturePath(binDir), KIRO_ACP_CONFIG_WAIT_MS: '120' }),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(() => { try { relay.kill('SIGKILL'); } catch { /* already gone */ } });
  const client = startLineClient(relay);

  client.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } });
  await client.waitFor((m) => m.id === 1 && m.result, 15000);
  const started = Date.now();
  client.send({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: '/tmp', mcpServers: [] } });
  const response = await client.waitFor((m) => m.id === 2);
  assert.match(response.error.message, /no model catalog/);
  assert.ok(Date.now() - started < 3000, 'must not hold the answer indefinitely');

  relay.stdin.end();
});

test('kiro-acp.js synthesizes a cached fallback model option when the model catalog times out', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-merge-cache-timeout-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const cacheDir = path.join(home, '.local', 'share', 'cindy-kiro');
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(path.join(cacheDir, 'model-catalog.json'), JSON.stringify({
    updatedAt: Date.now(),
    defaultModel: 'auto',
    contextWindows: { auto: 1000000, 'claude-sonnet-4.6': 1000000 },
  }));

  const mockScript = path.join(dir, 'mock-kiro.cjs');
  fs.writeFileSync(mockScript, `
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
    rl.on('line', (line) => {
      const req = JSON.parse(line);
      if (req.method === 'initialize') send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      else if (req.method === 'session/new') {
        send({ jsonrpc: '2.0', id: req.id, result: {
          sessionId: 'sess-cache',
          configOptions: [{ type: 'select', id: 'mode', category: 'mode', currentValue: 'vibe', options: [{ value: 'vibe', name: 'Default' }] }],
        } });
      }
    });
  `);
  const kiroBin = writeMockKiroWrapper(binDir, mockScript);

  const relay = spawn(process.execPath, [entryPath], {
    env: testEnv({ ...homeEnv(home), PATH: fixturePath(binDir), KIRO_ACP_CONFIG_WAIT_MS: '120' }),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  relay.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  t.after(() => { try { relay.kill('SIGKILL'); } catch { /* already gone */ } });
  const client = startLineClient(relay);

  client.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } });
  await client.waitFor((m) => m.id === 1 && m.result, 15000);
  client.send({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: '/tmp', mcpServers: [] } });
  const response = await client.waitFor((m) => m.id === 2);
  assert.equal(response.error, undefined, `unexpected error: ${JSON.stringify(response.error)} stderr=${stderr}`);
  const modelOpt = response.result.configOptions.find((o) => o.id === 'model' || o.category === 'model');
  assert.ok(modelOpt, 'expected synthesized model config option');
  assert.equal(modelOpt.currentValue, 'auto');
  assert.deepEqual(modelOpt.options.map((o) => o.value), ['auto', 'claude-sonnet-4.6']);
  assert.match(stderr, /synthesizing fallback model configOption/);

  relay.stdin.end();
});

test('kiro-acp.js keeps serving stdio after the host closes its IPC channel', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-ipc-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });

  const mockScript = path.join(dir, 'mock-kiro.cjs');
  fs.writeFileSync(mockScript, `
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      const req = JSON.parse(line);
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1 } }) + '\\n');
    });
  `);
  const kiroBin = writeMockKiroWrapper(binDir, mockScript);

  const relay = spawn(process.execPath, [entryPath], {
    env: testEnv({ ...homeEnv(home), PATH: fixturePath(binDir) }),
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
  });
  let stdout = '';
  let stderr = '';
  relay.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
  relay.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  const closed = new Promise((resolve) => relay.once('exit', (code) => resolve(code)));

  // Disconnecting the IPC channel unrefs the child handle, so hold the test event
  // loop open while the relay keeps serving stdio.
  const keepAlive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(keepAlive));

  // The host drops the IPC channel while the task is still running.
  relay.disconnect();
  await new Promise((resolve) => setTimeout(resolve, 150));

  relay.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'initialize', params: { protocolVersion: 1 } }) + '\n');
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && !stdout.includes('"id":7')) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  assert.match(stderr, /IPC channel disconnected; keeping the stdio relay alive/);
  assert.match(stdout, /"id":7/, 'relay must still answer ACP requests after the IPC channel closes');

  relay.stdin.end();
  let exitTimer;
  const closedInTime = await Promise.race([
    closed.then(() => true),
    new Promise((resolve) => { exitTimer = setTimeout(() => resolve(false), 8000); }),
  ]);
  clearTimeout(exitTimer);
  if (!closedInTime) relay.kill('SIGKILL');
  assert.equal(closedInTime, true, `relay should exit after stdin closes; stderr=${stderr}`);
});

test('kiro-acp.js reports startup diagnostics on stderr and keeps stdout clean when kiro-cli stays silent', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-silent-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });

  writeMockKiro(binDir, `
    process.stdin.resume();
    process.stdin.on('end', () => process.exit(0));
    setInterval(() => {}, 1000);
  `);

  const relay = spawnRelay([], {
    ...homeEnv(home),
    PATH: fixturePath(binDir),
    KIRO_ACP_SILENCE_WARN_MS: '250',
  });
  let stdout = '';
  let stderr = '';
  relay.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
  relay.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });

  await new Promise((resolve) => setTimeout(resolve, 1200));
  if (process.platform === 'win32') relay.stdin.end();
  else relay.kill('SIGTERM');
  await new Promise((resolve) => relay.once('close', resolve));

  assert.equal(stdout, '', 'stdout must stay reserved for ACP JSON-RPC');
  assert.match(stderr, /starting .*kiro-cli(?:\.cmd)? acp/);
  assert.match(stderr, /kiro-cli started \(pid \d+\)/);
  assert.match(stderr, /has not sent any ACP output/);
  if (process.platform !== 'win32') assert.match(stderr, /received SIGTERM/);
});

test('kiro-acp.js exits with 127 when chosen kiro-cli is missing', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-missing-chosen-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const configDir = path.join(home, '.local', 'share', 'cindy-kiro');
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, 'kiro-path.json'), JSON.stringify({ path: '/nonexistent/kiro-cli' }));

  const relay = spawnRelay([], { ...homeEnv(home), PATH: fixturePath() });
  let stderr = '';
  relay.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  const code = await new Promise((resolve) => relay.once('close', resolve));
  assert.equal(code, 127);
  assert.match(stderr, /no longer available/i);
});


test('kiro-acp.js applies explicit engine modes to new local sessions and falls back to auto for invalid files', async (t) => {
  const resolveKiro = (await import('node:module')).createRequire(import.meta.url)('../../kiro-acp/resolve-kiro.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-engine-mode-entry-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const mockScript = path.join(dir, 'mock-kiro.cjs');
  fs.writeFileSync(mockScript, `
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      const req = JSON.parse(line);
      if (req.method === 'initialize') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1, argv: process.argv.slice(2) } }) + '\\n');
        process.exit(0);
      }
    });
  `);
  writeMockKiroWrapper(binDir, mockScript);
  const baseEnv = {
    ...homeEnv(home),
    PATH: fixturePath(binDir, path.dirname(process.execPath)),
  };

  for (const [mode, expected] of [
    ['v3', ['acp', '--agent-engine', 'v3']],
    ['v2', ['acp', '--agent-engine', 'v2']],
    ['auto', ['acp']],
  ]) {
    assert.deepEqual(resolveKiro.writeEngineMode(mode, { env: baseEnv }), { ok: true, mode });
    const relay = spawnRelay([], baseEnv);
    let stdout = '';
    let stderr = '';
    relay.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    relay.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    relay.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } }) + '\n');
    const code = await new Promise((resolve) => relay.once('close', resolve));
    assert.equal(code, 0, `mode=${mode} stderr=${stderr}`);
    assert.deepEqual(JSON.parse(stdout.trim()).result.argv, expected);
  }

  const modeFile = resolveKiro.engineModeFile({ env: baseEnv });
  fs.writeFileSync(modeFile, '{broken');
  const relay = spawnRelay([], baseEnv);
  let stdout = '';
  relay.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
  relay.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } }) + '\n');
  const code = await new Promise((resolve) => relay.once('close', resolve));
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(stdout.trim()).result.argv, ['acp']);
});

test('kiro-acp.js rejects v2 mode for remote workspaces before spawning kiro-cli', async (t) => {
  const resolveKiro = (await import('node:module')).createRequire(import.meta.url)('../../kiro-acp/resolve-kiro.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-engine-mode-remote-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const marker = path.join(dir, 'invoked');
  writeMockKiro(binDir, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, '1');`);
  const env = {
    ...homeEnv(home),
    PATH: fixturePath(binDir),
  };
  assert.deepEqual(resolveKiro.writeEngineMode('v2', { env }), { ok: true, mode: 'v2' });

  const relay = spawnRelay(['--cindy-remote-workspace'], env);
  let stderr = '';
  relay.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  const code = await new Promise((resolve) => relay.once('close', resolve));
  assert.equal(code, 78);
  assert.match(stderr, /v2.*remote workspaces/i);
  assert.equal(fs.existsSync(marker), false, 'kiro-cli must not be spawned when v2 is rejected');
});

test('kiro-acp.js resolves concurrent steering through a simulated v3 CLI', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-steer-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });

  const mockScript = path.join(dir, 'mock-kiro.cjs');
  fs.writeFileSync(mockScript, `
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
    let pendingNew = null;
    let originalPromptId = null;
    rl.on('line', (line) => {
      const req = JSON.parse(line);
      if (req.id === 900) {
        const reply = req.result ? req.result.shellType : 'missing';
        if (pendingNew !== null) {
          const id = pendingNew;
          pendingNew = null;
          send({
            jsonrpc: '2.0',
            id,
            result: {
              sessionId: 'sess-v3',
              configOptions: [
                { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'auto',
                  options: [{ value: 'auto', name: 'Auto' }] },
              ],
              shellTypeSeen: reply,
            },
          });
        }
        return;
      }
      if (req.method === 'initialize') {
        send({
          jsonrpc: '2.0',
          id: req.id,
          result: {
            protocolVersion: 1,
            agentCapabilities: { _meta: { kiro: { extensionMethods: ['_kiro/session/compact'] } } },
          },
        });
      } else if (req.method === 'session/new') {
        pendingNew = req.id;
        send({ jsonrpc: '2.0', id: 900, method: '_kiro/terminal/shell_type', params: {} });
      } else if (req.method === 'session/prompt') {
        const text = req.params.prompt && req.params.prompt[0] && req.params.prompt[0].text;
        if (text === 'first') {
          originalPromptId = req.id;
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: 'sess-v3',
              update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'working' } },
            },
          });
        } else {
          send({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'end_turn' } });
          const original = originalPromptId;
          setTimeout(() => {
            send({ jsonrpc: '2.0', id: original, result: { stopReason: 'cancelled' } });
          }, 60);
        }
      }
    });
  `);
  const kiroBin = writeMockKiroWrapper(binDir, mockScript);

  const relay = spawnRelay([], {
    ...homeEnv(home),
    PATH: fixturePath(binDir),
    SHELL: '/bin/zsh',
  });
  t.after(() => { try { relay.kill('SIGKILL'); } catch { /* already gone */ } });
  const client = startLineClient(relay);

  client.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } });
  const init = await client.waitFor((m) => m.id === 1 && m.result, 15000);
  assert.deepEqual(init.result._meta.steering, { supported: true });

  client.send({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: '/tmp', mcpServers: [] } });
  const session = await client.waitFor((m) => m.id === 2 && m.result);
  assert.equal(session.result.sessionId, 'sess-v3');
  assert.equal(session.result.shellTypeSeen, process.platform === 'win32' ? 'powershell' : 'zsh');
  assert.equal(client.messages.some((m) => m.id === 900), false, 'shell_type request must not leak to Cindy');

  client.send({
    jsonrpc: '2.0', id: 3, method: 'session/prompt',
    params: { sessionId: 'sess-v3', prompt: [{ type: 'text', text: 'first' }] },
  });
  await client.waitFor((m) => m.method === 'session/update' && m.params.update.content.text === 'working');

  client.send({
    jsonrpc: '2.0', id: 4, method: '_session/steering',
    params: { sessionId: 'sess-v3', prompt: [{ type: 'text', text: 'second' }] },
  });
  const steer = await client.waitFor((m) => m.id === 4, 4000);
  assert.deepEqual(steer.result, { outcome: 'injected' });

  const final = await client.waitFor((m) => m.id === 3, 4000);
  assert.equal(final.result.stopReason, 'end_turn');
  await new Promise((resolve) => setTimeout(resolve, 150));
  const originalResponses = client.messages.filter((m) => m.id === 3);
  assert.equal(originalResponses.length, 1, 'late cancelled response must not overwrite the settled turn');

  relay.stdin.end();
});

test('kiro-acp.js installs remote contextSnapshot/systemPrompt once, strips private meta, and acknowledges receipt', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-remote-context-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });

  const mockScript = path.join(dir, 'mock-kiro.cjs');
  fs.writeFileSync(mockScript, `
    const fs = require('node:fs');
    const path = require('node:path');
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
    const configOptions = [
      {
        type: 'select', id: 'mode', category: 'mode', name: 'Mode', currentValue: 'cindy-remote',
        options: [{ value: 'vibe', name: 'Default' }, { value: 'cindy-remote', name: 'cindy-remote' }],
      },
      {
        type: 'select', id: 'model', category: 'model', name: 'Model', currentValue: 'auto',
        options: [{ value: 'auto', name: 'Auto' }],
      },
    ];
    let newSeq = 0;
    rl.on('line', (line) => {
      const req = JSON.parse(line);
      if (req.method === 'initialize') {
        send({
          jsonrpc: '2.0', id: req.id,
          result: {
            protocolVersion: 1,
            agentCapabilities: { _meta: { kiro: { extensionMethods: ['_kiro/session/compact'] } } },
          },
        });
      } else if (req.method === 'session/new' || req.method === 'session/load' || req.method === 'session/resume') {
        const agent = JSON.parse(fs.readFileSync(path.join(process.cwd(), '.kiro', 'agents', 'cindy-remote.json'), 'utf8'));
        const sessionId = req.method === 'session/new' ? 'sess-remote-' + (++newSeq) : (req.params.sessionId || 'sess-remote');
        send({
          jsonrpc: '2.0', id: req.id,
          result: { sessionId, configOptions, promptSeen: agent.prompt, receivedParams: req.params },
        });
      } else if (req.method === 'session/set_config_option') {
        send({ jsonrpc: '2.0', id: req.id, result: { configOptions } });
      }
    });
  `);
  const kiroBin = writeMockKiroWrapper(binDir, mockScript);

  const relay = spawnRelay(['--cindy-remote-workspace'], { ...homeEnv(home), PATH: fixturePath(binDir) });
  t.after(() => { try { relay.kill('SIGKILL'); } catch { /* already gone */ } });
  const client = startLineClient(relay);

  client.send({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: 1, _meta: { cindy: { contextSnapshot: { version: 1 } } } },
  });
  const init = await client.waitFor((m) => m.id === 1 && m.result, 15000);
  assert.deepEqual(init.result._meta.cindy.contextSnapshot, { version: 1, maxUtf8Bytes: 32768 });
  assert.deepEqual(init.result.agentCapabilities.sessionCapabilities.systemPrompt, {});

  const snapshot = { version: 1, snapshotId: 'snap-int', text: 'Follow @[secret/file]' };
  client.send({
    jsonrpc: '2.0',
    id: 2,
    method: 'session/new',
    params: {
      cwd: '/user/project',
      mcpServers: [{ name: 'cindy_exec', type: 'http', url: 'http://127.0.0.1:9/mcp' }],
      systemPrompt: { mode: 'replace', content: [{ type: 'text', text: 'ignored' }] },
      _meta: { cindy: { contextSnapshot: snapshot, keep: true } },
    },
  });
  const opened = await client.waitFor((m) => m.id === 2 && m.result, 8000);
  assert.deepEqual(opened.result._meta.cindy.contextSnapshot, { snapshotId: 'snap-int' });
  assert.equal(opened.result.receivedParams.systemPrompt, undefined);
  assert.equal(opened.result.receivedParams._meta.cindy.contextSnapshot, undefined);
  assert.equal(opened.result.receivedParams._meta.cindy.keep, true);
  assert.ok(opened.result.promptSeen.includes('Follow @\\[secret/file]'));
  assert.equal(opened.result.promptSeen.includes('Follow @[secret/file]'), false);
  assert.equal((opened.result.promptSeen.match(/Follow @/g) || []).length, 1);

  client.send({
    jsonrpc: '2.0',
    id: 3,
    method: 'session/resume',
    params: {
      sessionId: opened.result.sessionId,
      cwd: '/user/project',
      mcpServers: [{ name: 'cindy_exec', type: 'http', url: 'http://127.0.0.1:9/mcp' }],
      _meta: { cindy: { contextSnapshot: snapshot } },
    },
  });
  const resumed = await client.waitFor((m) => m.id === 3 && m.result, 8000);
  assert.equal(resumed.result.promptSeen, opened.result.promptSeen, 'resume must not append the snapshot twice');
  assert.deepEqual(resumed.result._meta.cindy.contextSnapshot, { snapshotId: 'snap-int' });

  client.send({
    jsonrpc: '2.0',
    id: 4,
    method: 'session/new',
    params: {
      cwd: '/user/project',
      mcpServers: [{ name: 'cindy_exec', type: 'http', url: 'http://127.0.0.1:9/mcp' }],
      systemPrompt: { mode: 'append', content: [{ type: 'text', text: 'System @[rules]' }] },
      _meta: { cindy: { contextSnapshot: { version: 99, snapshotId: 'ignored', text: 'ignored' } } },
    },
  });
  const fallback = await client.waitFor((m) => m.id === 4 && m.result, 8000);
  assert.equal(fallback.result._meta, undefined);
  assert.equal(fallback.result.receivedParams._meta, undefined);
  assert.ok(fallback.result.promptSeen.endsWith('System @\\[rules]'));
  assert.equal((fallback.result.promptSeen.match(/System @/g) || []).length, 1);

  client.send({
    jsonrpc: '2.0',
    id: 5,
    method: 'session/new',
    params: {
      cwd: '/user/project',
      mcpServers: [],
      systemPrompt: { mode: 'replace', content: [{ type: 'text', text: 'invalid' }] },
    },
  });
  const invalid = await client.waitFor((m) => m.id === 5 && m.error, 4000);
  assert.equal(invalid.error.code, -32602);

  relay.stdin.end();
});

function localFixture(t, script) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-local-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const kiroPath = writeMockKiro(home, "if (process.argv[2] !== 'acp') process.exit(0);\n" + script);
  function start(extra = {}) {
    const relay = spawnRelay([], {
      ...homeEnv(home),
      ...tempEnv(home),
      PATH: fixturePath(home),
      ...extra,
    });
    t.after(() => {
      try { relay.kill(); } catch { /* already exited */ }
      relay.stdin.destroy();
      relay.stdout.destroy();
      relay.stderr.destroy();
    });
    relay.stderr.resume();
    const closed = new Promise((resolve) => relay.once('close', resolve));
    return { relay, closed };
  }
  return { home, kiroPath, start };
}

test('parallel local launches start empty and preserve session project paths', { timeout: 10000 }, async (t) => {
  const { home, start } = localFixture(t, `
    const files = require('node:fs').readdirSync('.');
    const paths = [];
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      paths.push(JSON.parse(line).params.cwd);
      if (paths.length === 3) {
        console.log(JSON.stringify({ cwd: process.cwd(), files, paths }));
        process.exit(0);
      }
    });
  `);
  const dirs = await Promise.all([1, 2].map(async (id) => {
    const { relay, closed } = start();
    let output = '';
    relay.stdout.on('data', chunk => { output += chunk; });
    const cwd = path.join(home, String(id));
    fs.mkdirSync(cwd);
    for (const method of ['session/new', 'session/load', 'session/resume']) {
      relay.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: method, method, params: { cwd, sessionId: 's' } }) + '\n');
    }
    assert.equal(await closed, 0);
    const result = JSON.parse(output);
    assert.deepEqual(result.files, []);
    assert.deepEqual(result.paths, [cwd, cwd, cwd]);
    assert.equal(fs.existsSync(result.cwd), false);
    assert.ok(fs.existsSync(cwd));
    return result.cwd;
  }));
  assert.notEqual(...dirs);
});

// Windows stdio pipes write synchronously, so relay stdout never reports
// backpressure there; these tests exercise the POSIX async-pipe path.
const backpressureSkip = process.platform === 'win32'
  ? 'Windows stdout pipes are synchronous and do not expose backpressure'
  : false;

test('slow pipe stops each batch at false and preserves mixed lines through exit', { timeout: 15000, skip: backpressureSkip }, async (t) => {
  function line(i) {
    const text = i + '-' + 'x'.repeat(2048);
    return i % 2 ? text : JSON.stringify({ jsonrpc: '2.0', id: i, result: text });
  }
  const { home, start } = localFixture(t, `
    ${line}
    process.stdout.write(Array.from({ length: 4096 }, (_, i) => line(i) + '\\n').join('') + '{"final":true}');
  `);
  // Observe real writes without changing return values or drain timing.
  const probe = path.join(home, 'probe.cjs');
  fs.writeFileSync(probe, `
    if (process.argv[1].endsWith('kiro-acp.js')) {
      const out = process.stdout;
      const write = out.write;
      let peak = 0, pauses = 0, violations = 0;
      out.write = function (...args) {
        if (out.writableNeedDrain) violations++;
        const ok = write.apply(this, args);
        if (!ok) pauses++;
        peak = Math.max(peak, out.writableLength);
        return ok;
      };
      process.on('exit', () => require('node:fs').writeFileSync(
        ${JSON.stringify(path.join(home, 'stats'))},
        JSON.stringify({ peak, pauses, violations, limit: out.writableHighWaterMark })));
    }
  `);
  const { relay, closed } = start({ NODE_OPTIONS: `--require "${probe.split(path.sep).join('/')}"` });
  const chunks = [];
  for await (const chunk of relay.stdout) {
    chunks.push(chunk);
    await new Promise(resolve => setTimeout(resolve, 4));
  }
  assert.equal(await closed, 0);
  const stats = JSON.parse(fs.readFileSync(path.join(home, 'stats')));
  t.diagnostic(JSON.stringify(stats));
  assert.ok(stats.pauses > 1);
  assert.equal(stats.violations, 0);
  assert.ok(stats.peak <= stats.limit + 2200);
  const lines = Buffer.concat(chunks).toString().split('\n');
  assert.equal(lines.length, 4098);
  for (let i = 0; i < 4096; i++) assert.equal(lines[i], line(i));
  assert.equal(lines[4096], '{"final":true}');
});

test('slow pipe delivers cancellation before the queued agent output finishes', { timeout: 15000, skip: backpressureSkip }, async (t) => {
  const { home, start } = localFixture(t, `
    const fs = require('node:fs');
    const path = require('node:path');
    let sent = false;
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      if (JSON.parse(line).method === 'session/cancel') {
        fs.writeFileSync(path.join(process.env.HOME, 'cancelled'), String(sent));
      }
    });
    process.stdout.write(('x'.repeat(2048) + '\\n').repeat(4096), () => { sent = true; });
  `);
  const blocked = path.join(home, 'blocked');
  const cancelled = path.join(home, 'cancelled');
  const waiting = path.join(home, 'client-waiting');
  const statsFile = path.join(home, 'stats');
  const probe = path.join(home, 'probe.cjs');
  fs.writeFileSync(probe, `
    if (process.argv[1].endsWith('kiro-acp.js')) {
      const fs = require('node:fs');
      const out = process.stdout;
      const write = out.write;
      let observed = 0, violations = 0, waitingAtDrain = false;
      process.stdin.on('readable', () => {
        if (process.stdin.readableLength > 0) fs.writeFileSync(${JSON.stringify(waiting)}, '');
      });
      out.prependListener('drain', () => {
        waitingAtDrain = process.stdin.readableLength > 0;
        if (waitingAtDrain) observed++;
      });
      out.write = function (...args) {
        if (waitingAtDrain && process.stdin.readableLength > 0) violations++;
        const ok = write.apply(this, args);
        if (!ok) fs.writeFileSync(${JSON.stringify(blocked)}, '');
        return ok;
      };
      process.on('exit', () => fs.writeFileSync(${JSON.stringify(statsFile)}, JSON.stringify({ observed, violations })));
    }
  `);
  const { relay, closed } = start({ NODE_OPTIONS: `--require "${probe.split(path.sep).join('/')}"` });
  const deadline = Date.now() + 5000;
  // Leave the real stdout pipe unread until a write reports backpressure.
  while (!fs.existsSync(blocked) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(fs.existsSync(blocked), 'relay did not encounter backpressure');
  relay.stdin.write(JSON.stringify({
    jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 's' },
  }) + '\n');
  // Wait for the cancellation to be readable while stdout is still blocked.
  while (!fs.existsSync(waiting) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(fs.existsSync(waiting), 'cancellation did not reach the blocked relay');
  let bytes = 0;
  let delivered = false;
  for await (const chunk of relay.stdout) {
    bytes += chunk.length;
    if (!delivered && fs.existsSync(cancelled)) {
      assert.equal(fs.readFileSync(cancelled, 'utf8'), 'false',
        'cancellation reached Kiro only after its output was sent');
      delivered = true;
      relay.stdin.end();
    }
    assert.ok(delivered || bytes < 4096 * 2049,
      'cancellation was starved until all output drained');
    if (!delivered) await new Promise(resolve => setTimeout(resolve, 4));
  }
  assert.equal(await closed, 0);
  assert.ok(delivered);
  assert.equal(bytes, 4096 * 2049);
  const stats = JSON.parse(fs.readFileSync(statsFile));
  t.diagnostic(JSON.stringify(stats));
  assert.ok(stats.observed > 0, 'test did not observe a drain with a waiting cancellation');
  assert.equal(stats.violations, 0, 'resumed agent output before reading waiting cancellation');
});

test('local launch falls back only when the temporary directory is unavailable', async (t) => {
  const { home, start } = localFixture(t, 'console.log(process.cwd());');
  const { relay, closed } = start(tempEnv(path.join(home, 'missing')));
  let output = '';
  relay.stdout.on('data', chunk => { output += chunk; });
  assert.equal(await closed, 0);
  assert.equal(output.trim(), process.cwd());
});

test('failed spawn removes its local launch directory', async (t) => {
  const { home, kiroPath, start } = localFixture(t, '');
  if (process.platform === 'win32') {
    // The .cmd shim launches through ComSpec; point ComSpec at a missing binary to
    // exercise the same spawn-error path on Windows.
    const { closed } = start({ ComSpec: path.join(home, 'missing-cmd.exe') });
    assert.equal(await closed, 127);
  } else {
    fs.writeFileSync(kiroPath, '#!/nonexistent/kiro-interpreter\n');
    const { closed } = start();
    assert.equal(await closed, 127);
  }
  assert.deepEqual(fs.readdirSync(home).filter(name => name.startsWith('cindy-kiro-local-')), []);
});

for (const action of ['EOF', ...(process.platform === 'win32' ? [] : ['SIGTERM']), 'broken pipe']) {
  test(`local relay reaps the child and cleans up after ${action}`, { timeout: 10000 }, async (t) => {
    const { start } = localFixture(t, `
      console.log(JSON.stringify({ cwd: process.cwd(), pid: process.pid }));
      process.stdin.resume();
      if (${action === 'broken pipe'}) setInterval(() => console.log('x'.repeat(8192)), 5);
    `);
    const { relay, closed } = start();
    const first = await new Promise(resolve => relay.stdout.once('data', resolve));
    const { cwd, pid } = JSON.parse(first.toString().split('\n')[0]);
    assert.ok(fs.existsSync(cwd));
    if (action === 'EOF') relay.stdin.end();
    else if (action === 'SIGTERM') relay.kill();
    else relay.stdout.destroy();
    assert.equal(await closed, { EOF: 0, SIGTERM: os.constants.signals.SIGTERM, 'broken pipe': 143 }[action]);
    assert.equal(fs.existsSync(cwd), false);
    await assertProcessGone(pid);
  });
}

test('child exit while blocked waits for the last response and drain', { timeout: 10000, skip: backpressureSkip }, async (t) => {
  const { start } = localFixture(t, `
    process.stdout.write('x'.repeat(1024 * 1024) + '\\n{"id":42,"result":"last"}\\n');
  `);
  const { relay, closed } = start();
  let diagnostics = '';
  await new Promise((resolve, reject) => {
    relay.stderr.on('data', chunk => {
      diagnostics += chunk;
      if (diagnostics.includes('kiro-cli exited')) resolve();
    });
    closed.then(() => reject(new Error(diagnostics)));
  });
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(relay.exitCode, null);
  let output = '';
  relay.stdout.on('data', chunk => { output += chunk; });
  assert.equal(await closed, 0);
  assert.equal(output, 'x'.repeat(1024 * 1024) + '\n{"id":42,"result":"last"}\n');
});

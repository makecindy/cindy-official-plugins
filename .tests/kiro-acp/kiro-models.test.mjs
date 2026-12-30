import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { homeEnv, testEnv, writeMockKiro } from './platform-fixture.mjs';

const require = createRequire(import.meta.url);
const kiroModels = require('../../kiro-acp/kiro-models.js');

function makeMockAcpBinary(t, jsSource) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-models-test-'));
  const children = new Set();
  t.after(async () => {
    await Promise.all(Array.from(children, (child) => (
      child.exitCode !== null || child.signalCode !== null
        ? Promise.resolve()
        : new Promise((resolve) => child.once('close', resolve))
    )));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const kiroPath = writeMockKiro(dir, jsSource);
  const onSpawn = (child) => { children.add(child); };
  return { dir, kiroPath, onSpawn };
}

test('parses V3 configOptions (grouped models, efforts, and modes)', () => {
  const configOptions = [
    {
      id: 'model',
      category: 'model',
      type: 'select',
      currentValue: 'claude-sonnet-4',
      options: [
        {
          name: 'Anthropic',
          options: [
            { value: 'claude-sonnet-4', name: 'Claude Sonnet 4', description: 'Balanced coding model' },
            { value: 'claude-opus-4', name: 'Claude Opus 4' },
          ],
        },
        { value: 'auto', name: 'Auto' },
      ],
    },
    {
      id: 'effortLevel',
      category: 'thought_level',
      type: 'select',
      currentValue: 'high',
      options: [
        { value: 'off', name: 'Off' },
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
      ],
    },
    {
      id: 'mode',
      category: 'mode',
      type: 'select',
      currentValue: 'accept-edits',
      options: [
        { value: 'default', name: 'Default' },
        { value: 'accept-edits', name: 'Accept Edits' },
        { value: 'plan', name: 'Plan' },
        { value: 'custom-unknown', name: 'Ignored' },
      ],
    },
  ];

  assert.deepEqual(kiroModels.modelsFromConfigOptions(configOptions), [
    { id: 'claude-sonnet-4', name: 'Claude Sonnet 4', description: 'Balanced coding model', group: 'Anthropic' },
    { id: 'claude-opus-4', name: 'Claude Opus 4', group: 'Anthropic' },
    { id: 'auto', name: 'Auto' },
  ]);
  assert.deepEqual(kiroModels.effortsFromConfigOptions(configOptions), {
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'high',
  });
  assert.deepEqual(kiroModels.modesFromConfigOptions(configOptions), {
    modes: ['default', 'acceptEdits', 'plan'],
    defaultMode: 'acceptEdits',
  });
});

test('parses V2 legacy session/new models and modes fallback', () => {
  const legacySession = {
    sessionId: 'sess-v2',
    models: {
      currentModelId: 'auto',
      availableModels: [
        { modelId: 'auto', name: 'Auto', description: 'Automatic routing' },
        { modelId: 'claude-sonnet-4', name: 'Claude Sonnet 4' },
      ],
    },
    modes: {
      currentModeId: 'default',
      availableModes: [
        { id: 'default', name: 'Default' },
        { id: 'auto', name: 'Auto' },
      ],
    },
  };
  assert.deepEqual(kiroModels.modelsFromLegacySession(legacySession), [
    { id: 'auto', name: 'Auto', description: 'Automatic routing' },
    { id: 'claude-sonnet-4', name: 'Claude Sonnet 4' },
  ]);
  assert.deepEqual(kiroModels.modesFromLegacySession(legacySession), {
    modes: ['default', 'auto'],
    defaultMode: 'default',
  });
});

test('listModels probes mock V3 ACP server including per-model effort switching', async (t) => {
  const { kiroPath, dir, onSpawn } = makeMockAcpBinary(t, `
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
    const modelOpt = (cur) => ({
      id: 'model', category: 'model', type: 'select', currentValue: cur,
      options: [
        { value: 'auto', name: 'Auto' },
        { value: 'claude-sonnet-4', name: 'Claude Sonnet 4' },
      ],
    });
    const effortOpt = (model) => model === 'claude-sonnet-4'
      ? { id: 'thought_level', category: 'thought_level', type: 'select', currentValue: 'medium',
          options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] }
      : { id: 'thought_level', category: 'thought_level', type: 'select', currentValue: 'off',
          options: [{ value: 'off', name: 'Off' }] };
    const modeOpt = {
      id: 'mode', category: 'mode', type: 'select', currentValue: 'default',
      options: [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan' }],
    };
    rl.on('line', (line) => {
      const req = JSON.parse(line);
      if (req.method === 'initialize') {
        send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: true } } } });
      } else if (req.method === 'session/new') {
        send({ jsonrpc: '2.0', id: req.id, result: { sessionId: 's1', configOptions: [modelOpt('auto'), effortOpt('auto'), modeOpt] } });
      } else if (req.method === 'session/set_config_option') {
        const val = req.params.value;
        send({ jsonrpc: '2.0', id: req.id, result: { configOptions: [modelOpt(val), effortOpt(val), modeOpt] } });
      } else if (req.method === 'session/close') {
        send({ jsonrpc: '2.0', id: req.id, result: {} });
      }
    });
  `);

  const result = await kiroModels.listModels({}, { kiroPath, cwd: dir, probeTimeoutMs: 10_000, onSpawn });
  assert.equal(result.supported, true);
  assert.equal(result.sessionId, 's1');
  assert.deepEqual(result.modes, ['default', 'plan']);
  assert.equal(result.defaultMode, 'default');
  assert.deepEqual(result.models, [
    { id: 'auto', name: 'Auto' },
    { id: 'claude-sonnet-4', name: 'Claude Sonnet 4', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
  ]);
});

test('listModels returns not-signed-in on ACP -32000 Authentication required error', async (t) => {
  const { kiroPath, dir, onSpawn } = makeMockAcpBinary(t, `
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
    rl.on('line', (line) => {
      const req = JSON.parse(line);
      if (req.method === 'initialize') {
        send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      } else if (req.method === 'session/new') {
        send({ jsonrpc: '2.0', id: req.id, error: { code: -32000, message: 'Authentication required. Not logged in.' } });
      }
    });
  `);

  const result = await kiroModels.listModels({}, { kiroPath, cwd: dir, probeTimeoutMs: 10_000, onSpawn });
  assert.deepEqual(result, { supported: false, reason: 'not-signed-in' });
});

test('listModels captures async config_option_update with _meta.kiro efforts, omits plan-only modes, and deletes temp session', async (t) => {
  const { kiroPath, dir, onSpawn } = makeMockAcpBinary(t, `
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
    let switched = 0;
    let deleted = false;
    rl.on('line', (line) => {
      const req = JSON.parse(line);
      if (req.method === 'initialize') {
        send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {}, delete: {} } } } });
      } else if (req.method === 'session/new') {
        send({
          jsonrpc: '2.0',
          id: req.id,
          result: {
            sessionId: 'sess-temp',
            configOptions: [
              { id: 'mode', category: 'mode', type: 'select', currentValue: 'vibe', options: [{ value: 'vibe', name: 'Default' }, { value: 'plan', name: 'Plan' }] },
            ],
          },
        });
        setTimeout(() => {
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: 'sess-temp',
              update: {
                sessionUpdate: 'config_option_update',
                configOptions: [
                  { id: 'mode', category: 'mode', type: 'select', currentValue: 'vibe', options: [{ value: 'vibe', name: 'Default' }, { value: 'plan', name: 'Plan' }] },
                  {
                    id: 'model', category: 'model', type: 'select', currentValue: 'kimi-k3',
                    options: [
                      { value: 'kimi-k3', name: 'kimi-k3', description: 'Kimi K3', _meta: { kiro: { hasEffort: true, effortLevels: ['low', 'high', 'max'], defaultEffortLevel: 'max' } } },
                      { value: 'deepseek-3.2', name: 'deepseek-3.2', description: 'DeepSeek V3.2', _meta: { kiro: { hasEffort: false } } },
                    ],
                  },
                ],
              },
            },
          });
        }, 50);
      } else if (req.method === 'session/set_config_option') {
        switched += 1;
        send({ jsonrpc: '2.0', id: req.id, result: { configOptions: [] } });
      } else if (req.method === 'session/close') {
        send({ jsonrpc: '2.0', id: req.id, result: {} });
      } else if (req.method === 'session/delete') {
        deleted = true;
        send({ jsonrpc: '2.0', id: req.id, result: { switched, deleted } });
      }
    });
  `);

  const result = await kiroModels.listModels({}, { kiroPath, cwd: dir, probeTimeoutMs: 10_000, modelUpdateWaitMs: 3_000, onSpawn });
  assert.equal(result.supported, true);
  assert.equal(result.sessionId, undefined, 'deleted probe session should not be persisted');
  assert.equal(result.modes, undefined, 'plan-only mode list should be omitted');
  assert.deepEqual(result.models, [
    { id: 'kimi-k3', name: 'kimi-k3', description: 'Kimi K3', efforts: ['low', 'high', 'max'], defaultEffort: 'max' },
    { id: 'deepseek-3.2', name: 'deepseek-3.2', description: 'DeepSeek V3.2' },
  ]);
});

test('listModels combines a real-shaped CLI catalog with ACP models with and without descriptions', async t => {
  const { kiroPath, dir, onSpawn } = makeMockAcpBinary(t, `
    if (process.argv.includes('--list-models')) {
      console.log(JSON.stringify({ models: [
        { model_id: 'auto', model_name: 'Auto', context_window_tokens: 1000000 },
        { model_id: 'claude-test', model_name: 'Test', rate_multiplier: 0.5, rate_unit: 'credits' },
      ] }));
    } else {
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const { id, method } = JSON.parse(line);
        const result = method === 'session/new'
          ? { sessionId: 's', configOptions: [{ id: 'model', category: 'model', type: 'select', currentValue: 'auto',
              options: [{ value: 'auto', name: 'Auto' }, { value: 'claude-test', name: 'Test', description: ' Balanced ' }] }] }
          : { protocolVersion: 1, agentCapabilities: {} };
        console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
      });
    }
  `);
  const result = await kiroModels.listModels({}, {
    kiroPath, cwd: dir, env: testEnv(homeEnv(dir)), probeTimeoutMs: 5000, onSpawn,
  });
  assert.deepEqual(result.models.map(m => [m.id, m.description]), [
    ['auto', '1M ctx'], ['claude-test', '0.5x credits · Balanced'],
  ]);
});

test('#746 a structured throttle on session/new does not sign the model probe out', async (t) => {
  const { kiroPath, onSpawn } = makeMockAcpBinary(t, [
    "require('node:readline').createInterface({ input: process.stdin }).on('line', line => {",
    '  const { id, method } = JSON.parse(line);',
    "  const error = { code: -32000, message: 'Internal error', data: { reason: 'USER_REQUEST_RATE_EXCEEDED' } };",
    "  console.log(JSON.stringify(method === 'initialize' ? { id, result: {} } : { id, error }));",
    '});',
  ].join('\n'));
  await assert.rejects(kiroModels.listModels({}, { kiroPath, skipCliCatalog: true, onSpawn }), { code: -32000 });
});

test('verifyExistingSession waits for ACP exit before removing its private cwd', async (t) => {
  const { kiroPath } = makeMockAcpBinary(t, `
    const rl = require('node:readline').createInterface({ input: process.stdin });
    rl.on('line', line => {
      const { id, method } = JSON.parse(line);
      console.log(JSON.stringify({ id, result: method === 'session/new' ? { sessionId: 'verified' } : {} }));
    });
    rl.on('close', () => setTimeout(() => process.exit(0), 200));
  `);
  const remove = fs.rmSync;
  let child;
  let cwd;
  let cleanupCalled = false;
  t.after(() => { if (cwd) remove(cwd, { recursive: true, force: true }); });
  t.mock.method(fs, 'rmSync', (dir, options) => {
    if (dir === cwd) {
      cleanupCalled = true;
      // Simulate Windows refusing to delete the cwd of a live process.
      if (child.exitCode === null && child.signalCode === null) {
        throw Object.assign(new Error('working directory is in use'), { code: 'EBUSY' });
      }
    }
    return remove(dir, options);
  });
  // Observe the real child and its actual private working directory.
  const makeTemp = fs.mkdtempSync;
  t.mock.method(fs, 'mkdtempSync', (...args) => (cwd = makeTemp(...args)));
  assert.equal(await kiroModels.verifyExistingSession(kiroPath, { onSpawn: value => { child = value; } }), true);
  assert.equal(cleanupCalled, true);
  assert.equal(child.exitCode, 0);
  assert.equal(fs.existsSync(cwd), false);
});

test('verifyExistingSession kills a stuck ACP child after the shutdown grace period', async (t) => {
  const { kiroPath } = makeMockAcpBinary(t, `
    const rl = require('node:readline').createInterface({ input: process.stdin });
    rl.on('line', line => {
      const { id, method } = JSON.parse(line);
      console.log(JSON.stringify({ id, result: method === 'session/new' ? { sessionId: 'verified' } : {} }));
    });
    rl.on('close', () => setInterval(() => {}, 1000));
  `);
  let child;
  assert.equal(await kiroModels.verifyExistingSession(kiroPath, { onSpawn: value => { child = value; } }), true);
  if (process.platform === 'win32') assert.ok(child.exitCode !== null || child.signalCode !== null);
  else assert.equal(child.signalCode, 'SIGKILL');
});

test('verifyExistingSession preserves ACP verification results if temporary cleanup fails', async (t) => {
  const { kiroPath } = makeMockAcpBinary(t, `
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method } = JSON.parse(line);
      if (method === 'session/new' && process.env.MOCK_PROBE_FAILURE === '1') {
        return console.log(JSON.stringify({ id, error: { code: -32000, message: 'ThrottlingException' } }));
      }
      console.log(JSON.stringify({ id, result: method === 'session/new' ? { sessionId: 'verified' } : {} }));
    });
  `);
  const remove = fs.rmSync;
  const tempDirs = [];
  const makeTemp = fs.mkdtempSync;
  t.mock.method(fs, 'mkdtempSync', (...args) => {
    const dir = makeTemp(...args);
    tempDirs.push(dir);
    return dir;
  });
  t.after(() => { for (const dir of tempDirs) remove(dir, { recursive: true, force: true }); });
  t.mock.method(fs, 'rmSync', (dir, options) => {
    if (tempDirs.includes(dir)) throw Object.assign(new Error('temporary directory still locked'), { code: 'EPERM' });
    return remove(dir, options);
  });
  assert.equal(await kiroModels.verifyExistingSession(kiroPath), true);
  await assert.rejects(kiroModels.verifyExistingSession(kiroPath, {
    env: { ...process.env, MOCK_PROBE_FAILURE: '1' },
  }), { code: -32000, message: 'ThrottlingException' });
});

test('listModels auto-answers v3 _kiro/terminal/shell_type during probing', async (t) => {
  const { kiroPath, dir, onSpawn } = makeMockAcpBinary(t, `
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
    let pendingNew = null;
    rl.on('line', (line) => {
      const req = JSON.parse(line);
      if (req.id === 700) {
        if (pendingNew !== null) {
          const id = pendingNew;
          pendingNew = null;
          send({ jsonrpc: '2.0', id, result: { sessionId: 's-shell', configOptions: [
            { id: 'model', category: 'model', type: 'select', currentValue: 'auto',
              options: [{ value: 'auto', name: 'Auto', description: 'shell=' + (req.result && req.result.shellType) }] },
          ] } });
        }
        return;
      }
      if (req.method === 'initialize') {
        send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      } else if (req.method === 'session/new') {
        pendingNew = req.id;
        send({ jsonrpc: '2.0', id: 700, method: '_kiro/terminal/shell_type', params: {} });
      } else if (req.method === 'session/close') {
        send({ jsonrpc: '2.0', id: req.id, result: {} });
      }
    });
  `);

  const result = await kiroModels.listModels({}, { kiroPath, cwd: dir, probeTimeoutMs: 10_000, onSpawn });
  assert.equal(result.supported, true);
  assert.equal(result.models.length, 1);
  assert.match(result.models[0].description, /^shell=(zsh|bash|fish|sh|powershell)$/);
});

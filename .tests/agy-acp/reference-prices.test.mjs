import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../cindy-antigravity-acp');
const require = createRequire(import.meta.url);
const {
  MODEL_REFERENCE_PRICES,
  referencePriceForModel,
  attachReferencePricesToConfigOptions,
  attachReferencePricesToMessage,
} = require(path.join(root, 'agy-reference-prices.js'));
const { attachSteering } = require(path.join(root, 'agy-steering.js'));

const ISOLATED_ENV_KEYS = new Set(['path', 'home', 'userprofile', 'appdata', 'localappdata', 'xdg_config_home']);

function makeFakeAgyEnv(scriptBody) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-official-ref-price-'));
  const jsPath = path.join(dir, 'fake-agy.js');
  fs.writeFileSync(jsPath, scriptBody, 'utf8');
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir);
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(binDir, 'agy.cmd'), `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`, 'utf8');
  } else {
    const sh = path.join(binDir, 'agy');
    fs.writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${jsPath}" "$@"\n`, { mode: 0o755 });
  }
  const configRoot = path.join(dir, 'config');
  fs.mkdirSync(configRoot);
  const env = {};
  let existingPath = '';
  for (const [key, value] of Object.entries(process.env)) {
    const lower = key.toLowerCase();
    if (lower === 'path' && typeof value === 'string' && !existingPath) existingPath = value;
    if (ISOLATED_ENV_KEYS.has(lower)) continue;
    env[key] = value;
  }
  env.PATH = existingPath ? binDir + path.delimiter + existingPath : binDir;
  env.XDG_CONFIG_HOME = configRoot;
  env.HOME = dir;
  env.USERPROFILE = dir;
  env.APPDATA = configRoot;
  env.LOCALAPPDATA = configRoot;
  return {
    env,
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function startRelay(env, args = []) {
  const child = spawn(process.execPath, [path.join(root, 'agy-acp.js'), ...args], {
    env,
    cwd: os.tmpdir(),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lines = [];
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) lines.push(JSON.parse(line));
    }
  });
  let exited = false;
  const closed = new Promise((resolve) => {
    child.on('close', (code, signal) => {
      exited = true;
      resolve({ code, signal });
    });
  });
  return {
    child,
    lines,
    send: (msg) => child.stdin.write(JSON.stringify(msg) + '\n'),
    closed,
    async shutdown() {
      if (exited) return;
      try { child.stdin.end(); } catch { /* ignore */ }
      const waitWithTimeout = (ms) => Promise.race([
        closed.then(() => true),
        new Promise((resolve) => setTimeout(() => resolve(false), ms).unref()),
      ]);
      if (await waitWithTimeout(2_000)) return;
      try { child.kill(); } catch { /* ignore */ }
      await waitWithTimeout(2_000);
    },
  };
}

async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

describe('cindy-antigravity-acp model reference prices', () => {
  test('returns Cindy-compatible reference prices for direct models and omits orchestrators/unknowns', () => {
    for (const [id, price] of Object.entries(MODEL_REFERENCE_PRICES)) {
      assert.equal(price.currency, 'USD', `${id} currency`);
      for (const field of ['inputPerMtok', 'outputPerMtok', 'cacheReadPerMtok']) {
        assert.equal(typeof price[field], 'number', `${id}.${field} must be a number`);
        assert.ok(Number.isFinite(price[field]) && price[field] >= 0, `${id}.${field} must be finite >= 0`);
      }
      if (price.cacheWritePerMtok !== undefined) {
        assert.equal(typeof price.cacheWritePerMtok, 'number', `${id}.cacheWritePerMtok must be a number`);
        assert.ok(Number.isFinite(price.cacheWritePerMtok) && price.cacheWritePerMtok >= 0, `${id}.cacheWritePerMtok must be finite >= 0`);
      }
    }

    assert.deepEqual(referencePriceForModel('gemini-4-neon'), {
      currency: 'USD',
      inputPerMtok: 3,
      outputPerMtok: 15,
      cacheReadPerMtok: 0.15,
    });
    assert.deepEqual(referencePriceForModel('gemini-helium'), {
      currency: 'USD',
      inputPerMtok: 1.5,
      outputPerMtok: 7.5,
      cacheReadPerMtok: 0.075,
    });
    assert.deepEqual(referencePriceForModel('google/gemini-helium'), referencePriceForModel('gemini-4-hydrogen'));
    assert.deepEqual(referencePriceForModel('  Google/Gemini-4-Neon '), referencePriceForModel('gemini-4-neon'));
    assert.deepEqual(referencePriceForModel('anthropic/claude-opus-5-5'), {
      currency: 'USD',
      inputPerMtok: 4,
      outputPerMtok: 20,
      cacheReadPerMtok: 0.2,
      cacheWritePerMtok: 5,
    });
    assert.equal(referencePriceForModel('gemini-pro-orchestrator-neon'), undefined);
    assert.equal(referencePriceForModel('gemini-pro-orchestrator'), undefined);
    assert.equal(referencePriceForModel('unknown-future-model'), undefined);
    assert.equal(referencePriceForModel(''), undefined);
    assert.equal(referencePriceForModel(null), undefined);
  });

  test('injects _meta.cindy.referencePrice into flat and grouped model options without overwriting upstream values', () => {
    const configOptions = [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: 'gemini-4-neon',
        options: [
          {
            value: 'gemini-4-neon',
            name: 'Gemini 4 Neon',
            _meta: { vendor: 'google', cindy: { badge: 'new' } },
          },
          {
            name: 'Claude',
            options: [
              { value: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
              {
                value: 'claude-opus-5-5',
                name: 'Claude Opus 5.5',
                _meta: { cindy: { referencePrice: { currency: 'USD', inputPerMtok: 9, outputPerMtok: 45 } } },
              },
            ],
          },
          { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
          { value: 'gemini-4-hydrogen', name: 'Malformed Meta', _meta: 'invalid' },
          { value: 'gemini-4-carbon', name: 'Malformed Cindy Meta String', _meta: { cindy: 'invalid' } },
          { value: 'gemini-4-argon', name: 'Malformed Cindy Meta Null', _meta: { cindy: null } },
        ],
      },
      {
        id: 'thought_level',
        name: 'Reasoning',
        category: 'thought_level',
        type: 'select',
        currentValue: 'high',
        options: [{ value: 'high', name: 'High' }],
      },
    ];

    const enriched = attachReferencePricesToConfigOptions(configOptions);
    assert.notStrictEqual(enriched, configOptions);

    const modelOptions = enriched[0].options;
    assert.deepEqual(modelOptions[0]._meta, {
      vendor: 'google',
      cindy: {
        badge: 'new',
        referencePrice: {
          currency: 'USD',
          inputPerMtok: 3,
          outputPerMtok: 15,
          cacheReadPerMtok: 0.15,
        },
      },
    });
    assert.deepEqual(modelOptions[1].options[0]._meta, {
      cindy: {
        referencePrice: {
          currency: 'USD',
          inputPerMtok: 2,
          outputPerMtok: 10,
          cacheReadPerMtok: 0.1,
          cacheWritePerMtok: 2.5,
        },
      },
    });
    // Upstream price is preserved verbatim.
    assert.deepEqual(modelOptions[1].options[1]._meta, {
      cindy: { referencePrice: { currency: 'USD', inputPerMtok: 9, outputPerMtok: 45 } },
    });
    // Orchestrator stays unpriced; malformed _meta and _meta.cindy are left untouched.
    assert.equal(modelOptions[2]._meta, undefined);
    assert.equal(modelOptions[3]._meta, 'invalid');
    assert.deepEqual(modelOptions[4]._meta, { cindy: 'invalid' });
    assert.deepEqual(modelOptions[5]._meta, { cindy: null });
    // Non-model config option stays reference-identical.
    assert.strictEqual(enriched[1], configOptions[1]);
    // Idempotent: second pass returns the exact same reference.
    assert.strictEqual(attachReferencePricesToConfigOptions(enriched), enriched);
  });

  test('enriches ACP responses and config_option_update notifications, leaving unrelated messages untouched', () => {
    const response = {
      jsonrpc: '2.0',
      id: 2,
      result: {
        sessionId: 'sess-1',
        configOptions: [
          {
            id: 'model',
            name: 'Model',
            category: 'model',
            type: 'select',
            currentValue: 'gemini-4-carbon',
            options: [{ value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' }],
          },
        ],
      },
    };
    const enrichedResp = attachReferencePricesToMessage(response);
    assert.deepEqual(enrichedResp.result.configOptions[0].options[0]._meta.cindy.referencePrice, {
      currency: 'USD',
      inputPerMtok: 4,
      outputPerMtok: 20,
      cacheReadPerMtok: 0.2,
    });

    const notification = {
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sess-1',
        update: {
          sessionUpdate: 'config_option_update',
          configOptions: [
            {
              id: 'model',
              name: 'Model',
              type: 'select',
              currentValue: 'gemini-4-hydrogen',
              options: [{ value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' }],
            },
          ],
        },
      },
    };
    const enrichedNotif = attachReferencePricesToMessage(notification);
    assert.deepEqual(enrichedNotif.params.update.configOptions[0].options[0]._meta.cindy.referencePrice, {
      currency: 'USD',
      inputPerMtok: 1.5,
      outputPerMtok: 7.5,
      cacheReadPerMtok: 0.075,
    });

    const unrelated = {
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'sess-1', update: { sessionUpdate: 'usage_update', used: 100 } },
    };
    assert.strictEqual(attachReferencePricesToMessage(unrelated), unrelated);
  });

  test('attachSteering relays reference prices for Antigravity responses and config_option_update, not for other agents', async () => {
    async function runHandshake(agentName) {
      const clientIn = new PassThrough();
      const clientOut = new PassThrough();
      const child = { stdin: new PassThrough(), stdout: new PassThrough() };
      const received = [];
      clientOut.setEncoding('utf8');
      let buf = '';
      clientOut.on('data', (chunk) => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf('\n')) !== -1) {
          received.push(JSON.parse(buf.slice(0, idx)));
          buf = buf.slice(idx + 1);
        }
      });

      attachSteering(clientIn, clientOut, child, () => {});
      const sendClient = (msg) => clientIn.write(JSON.stringify(msg) + '\n');
      const sendAgent = (msg) => child.stdout.write(JSON.stringify(msg) + '\n');

      sendClient({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } });
      await new Promise((r) => setImmediate(r));
      sendAgent({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1, agentInfo: { name: agentName, version: '1.5.20' } } });

      sendClient({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: '/tmp', mcpServers: [] } });
      await new Promise((r) => setImmediate(r));
      sendAgent({
        jsonrpc: '2.0',
        id: 2,
        result: {
          sessionId: 'sess-1',
          configOptions: [
            {
              id: 'model',
              name: 'Model',
              category: 'model',
              type: 'select',
              currentValue: 'gemini-4-neon',
              options: [
                { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
                { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
              ],
            },
          ],
        },
      });
      sendAgent({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'sess-1',
          update: {
            sessionUpdate: 'config_option_update',
            configOptions: [
              {
                id: 'model',
                name: 'Model',
                category: 'model',
                type: 'select',
                currentValue: 'claude-opus-5-5',
                options: [{ value: 'claude-opus-5-5', name: 'Claude Opus 5.5' }],
              },
            ],
          },
        },
      });
      await new Promise((r) => setTimeout(r, 20));
      return received;
    }

    const agyMsgs = await runHandshake('Antigravity ACP Server');
    const sessionNewResp = agyMsgs.find((m) => m.id === 2);
    assert.deepEqual(sessionNewResp.result.configOptions[0].options[0]._meta.cindy.referencePrice, {
      currency: 'USD',
      inputPerMtok: 3,
      outputPerMtok: 15,
      cacheReadPerMtok: 0.15,
    });
    assert.equal(sessionNewResp.result.configOptions[0].options[1]._meta, undefined);
    const configUpdate = agyMsgs.find((m) => m.method === 'session/update');
    assert.deepEqual(configUpdate.params.update.configOptions[0].options[0]._meta.cindy.referencePrice, {
      currency: 'USD',
      inputPerMtok: 4,
      outputPerMtok: 20,
      cacheReadPerMtok: 0.2,
      cacheWritePerMtok: 5,
    });

    const otherMsgs = await runHandshake('Other ACP Server');
    const otherResp = otherMsgs.find((m) => m.id === 2);
    assert.equal(otherResp.result.configOptions[0].options[0]._meta, undefined);
    const otherUpdate = otherMsgs.find((m) => m.method === 'session/update');
    assert.equal(otherUpdate.params.update.configOptions[0].options[0]._meta, undefined);
  });

  test('local and remote-workspace bridges attach reference prices across session/new, session/set_config_option, and config_option_update', async () => {
    const fakeAgy = `'use strict';
const readline = require('node:readline');
if (process.argv.includes('--version')) { console.log('1.5.18'); process.exit(0); }
const rl = readline.createInterface({ input: process.stdin });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.18' }, agentCapabilities: {} } });
  } else if (msg.method === 'session/new') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: 'sess-1',
        configOptions: [{
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'gemini-4-neon',
          options: [
            { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
            { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
          ],
        }],
      },
    });
  } else if (msg.method === 'session/set_config_option') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        configOptions: [{
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'claude-sonnet-5-5',
          options: [{ value: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' }],
        }],
      },
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sess-1',
        update: {
          sessionUpdate: 'config_option_update',
          configOptions: [{
            id: 'model',
            name: 'Model',
            category: 'model',
            type: 'select',
            currentValue: 'gemini-4-hydrogen',
            options: [{ value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' }],
          }],
        },
      },
    });
  }
});
`;
    for (const args of [[], ['--cindy-remote-workspace']]) {
      const fx = makeFakeAgyEnv(fakeAgy);
      const bridge = startRelay(fx.env, args);
      try {
        bridge.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } });
        await waitFor(() => bridge.lines.find((m) => m.id === 1), 5_000, 'initialize');

        bridge.send({
          jsonrpc: '2.0',
          id: 2,
          method: 'session/new',
          params: {
            cwd: os.tmpdir(),
            mcpServers: args.length ? [{ name: 'cindy_exec', type: 'http', url: 'https://mcp.example.test/mcp' }] : [],
          },
        });
        const openResp = await waitFor(() => bridge.lines.find((m) => m.id === 2), 5_000, 'session/new');
        assert.deepEqual(openResp.result.configOptions[0].options[0]._meta.cindy.referencePrice, {
          currency: 'USD',
          inputPerMtok: 3,
          outputPerMtok: 15,
          cacheReadPerMtok: 0.15,
        });
        assert.equal(openResp.result.configOptions[0].options[1]._meta, undefined);

        bridge.send({
          jsonrpc: '2.0',
          id: 3,
          method: 'session/set_config_option',
          params: { sessionId: 'sess-1', configId: 'model', value: 'claude-sonnet-5-5' },
        });
        const setResp = await waitFor(() => bridge.lines.find((m) => m.id === 3), 5_000, 'session/set_config_option');
        assert.deepEqual(setResp.result.configOptions[0].options[0]._meta.cindy.referencePrice, {
          currency: 'USD',
          inputPerMtok: 2,
          outputPerMtok: 10,
          cacheReadPerMtok: 0.1,
          cacheWritePerMtok: 2.5,
        });

        const updateMsg = await waitFor(
          () => bridge.lines.find((m) => m.method === 'session/update' && m.params?.update?.sessionUpdate === 'config_option_update'),
          5_000,
          'config_option_update',
        );
        assert.deepEqual(updateMsg.params.update.configOptions[0].options[0]._meta.cindy.referencePrice, {
          currency: 'USD',
          inputPerMtok: 1.5,
          outputPerMtok: 7.5,
          cacheReadPerMtok: 0.075,
        });
      } finally {
        await bridge.shutdown();
        fx.cleanup();
      }
    }
  });
});

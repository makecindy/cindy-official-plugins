import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dsh-acp');
const isWin = process.platform === 'win32';
const hostRouting = await import(pathToFileURL(path.join(root, 'dsh-host-routing.js')).href);

const FAKE_HOST_DSH_SOURCE = `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--version') {
  process.stdout.write('dsh 0.3.0-rc.4\\n');
  process.exit(0);
}
if (args.length !== 4 || args[0] !== '--profile' || args[1] !== 'acp' || args[2] !== '--patch') {
  process.stderr.write('fake-dsh: unexpected args ' + JSON.stringify(args) + '\\n');
  process.exit(2);
}
const patchPath = path.resolve(args[3]);
const patchText = fs.readFileSync(patchPath, 'utf8');
const patchDir = path.dirname(patchPath);
const credPath = path.join(patchDir, 'empty-credentials.yaml');
const credText = fs.existsSync(credPath) ? fs.readFileSync(credPath, 'utf8') : null;
if (process.env.FAKE_DSH_CAPTURE) {
  fs.writeFileSync(process.env.FAKE_DSH_CAPTURE, JSON.stringify({
    args,
    cwd: process.cwd(),
    patchPath,
    patchDir,
    patchText,
    credText,
    tokenEnvPresent: Boolean(process.env.CINDY_HOST_MODEL_PROXY_TOKEN),
  }));
}
const seen = [];
const modelId = process.env.CINDY_HOST_MODEL_ID || 'unknown';
const dshModelVal = JSON.stringify(['cindy-host-proxy', modelId]);
let buf = '';
process.stdin.on('data', (chunk) => {
  buf += chunk.toString('utf8');
  let idx;
  while ((idx = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    seen.push(msg);
    if (msg.method === 'initialize') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\\n');
    } else if (msg.method === 'session/new') {
      const payload = JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          sessionId: 's-1',
          configOptions: [
            {
              id: 'model',
              category: 'model',
              type: 'select',
              currentValue: dshModelVal,
              options: [
                {
                  name: 'Cindy',
                  options: [
                    { value: dshModelVal, name: modelId + ' ✓' },
                    { value: '["deepseek-official","deepseek-flash"]', name: 'Unrelated' },
                  ],
                },
              ],
            },
            {
              id: 'mode',
              type: 'select',
              currentValue: 'default',
              options: [{ value: 'default', name: 'Default' }],
            },
          ],
        },
      }) + '\\n';
      const bytes = Buffer.from(payload, 'utf8');
      const cut = bytes.indexOf(Buffer.from('\\u2713', 'utf8')) + 1;
      process.stdout.write(bytes.subarray(0, cut));
      setTimeout(() => process.stdout.write(bytes.subarray(cut)), 20);
    } else if (msg.method === 'session/set_config_option') {
      if (process.env.FAKE_DSH_SEEN) {
        fs.writeFileSync(process.env.FAKE_DSH_SEEN, JSON.stringify(seen));
      }
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          configOptions: [
            {
              id: 'model',
              category: 'model',
              type: 'select',
              currentValue: msg.params.value,
              options: [{ value: dshModelVal, name: modelId }],
            },
          ],
        },
      }) + '\\n');
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 's-1',
          update: {
            sessionUpdate: 'config_option_update',
            configOptions: [
              {
                id: 'model',
                category: 'model',
                type: 'select',
                currentValue: dshModelVal,
                options: [{ value: dshModelVal, name: modelId }],
              },
            ],
          },
        },
      }) + '\\n');
    }
  }
});
process.stdin.on('end', () => {
  if (process.env.FAKE_DSH_SEEN) {
    fs.writeFileSync(process.env.FAKE_DSH_SEEN, JSON.stringify(seen));
  }
  process.exit(0);
});
`;

function makeFixture(t, extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-host-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  const workspace = path.join(dir, 'project');
  fs.mkdirSync(bin);
  fs.mkdirSync(home);
  fs.mkdirSync(workspace);
  const script = path.join(dir, 'fake-dsh.js');
  fs.writeFileSync(script, FAKE_HOST_DSH_SOURCE);
  if (isWin) {
    fs.writeFileSync(path.join(bin, 'dsh.cmd'), `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
  } else {
    const sh = path.join(bin, 'dsh');
    fs.writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  }
  const captureFile = path.join(dir, 'capture.json');
  const seenFile = path.join(dir, 'seen.json');
  const env = {
    ...process.env,
    PATH: bin + path.delimiter + path.dirname(process.execPath) + path.delimiter + (process.env.PATH || ''),
    HOME: home,
    USERPROFILE: home,
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    FAKE_DSH_CAPTURE: captureFile,
    FAKE_DSH_SEEN: seenFile,
    ...extraEnv,
  };
  for (const name of hostRouting.HOST_PROXY_ENV_NAMES) {
    if (!Object.prototype.hasOwnProperty.call(extraEnv, name)) delete env[name];
  }
  return { dir, workspace, captureFile, seenFile, env };
}

function runBridge(env, args = [], cwd = undefined) {
  const child = spawn(process.execPath, [path.join(root, 'dsh-acp.js'), ...args], {
    env,
    ...(cwd ? { cwd } : {}),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const outChunks = [];
  const errChunks = [];
  child.stdout.on('data', (c) => outChunks.push(c));
  child.stderr.on('data', (c) => errChunks.push(c));
  const closed = new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })));
  return {
    child,
    closed,
    stdoutText: () => Buffer.concat(outChunks).toString('utf8'),
    stderrText: () => Buffer.concat(errChunks).toString('utf8'),
  };
}

describe('dsh-host-routing unit tests', () => {
  test('inactive when no CINDY_HOST_MODEL_* env vars are set', () => {
    assert.deepEqual(hostRouting.readHostModelRoute({}), { active: false });
  });

  test('normalizes protocol api and baseURL across all four protocols', () => {
    const cases = [
      ['openai-chat', 'http://127.0.0.1:43210/v1', 'openai-completions', 'http://127.0.0.1:43210/v1'],
      ['openai-responses', 'http://localhost:43210/v1/', 'openai-responses', 'http://localhost:43210/v1'],
      ['anthropic-messages', 'http://127.0.0.1:43210/v1', 'anthropic-messages', 'http://127.0.0.1:43210'],
      ['google-generative-ai', 'http://[::1]:43210', 'google-generative-ai', 'http://[::1]:43210/v1beta'],
      ['google-generative-ai', 'http://127.0.0.1:43210/v1beta/', 'google-generative-ai', 'http://127.0.0.1:43210/v1beta'],
    ];
    for (const [protocol, proxyUrl, expectedApi, expectedBaseUrl] of cases) {
      const state = hostRouting.readHostModelRoute({
        CINDY_HOST_MODEL_PROXY_URL: proxyUrl,
        CINDY_HOST_MODEL_PROXY_TOKEN: 'tok-abc',
        CINDY_HOST_MODEL_PROTOCOL: protocol,
        CINDY_HOST_MODEL_ID: 'deepseek-v4-flash',
        CINDY_HOST_MODEL_CONTEXT_WINDOW: '262144',
        CINDY_HOST_MODEL_MAX_OUTPUT_TOKENS: '32768',
      });
      assert.equal(state.active, true);
      assert.equal(state.ok, true);
      assert.equal(state.route.piAiApi, expectedApi);
      assert.equal(state.route.baseURL, expectedBaseUrl);
      assert.equal(state.route.contextWindow, 262144);
      assert.equal(state.route.maxOutputTokens, 32768);
    }
  });

  test('fails closed on partial env, non-loopback URL, credentials in URL, or unsupported protocol', () => {
    const invalidEnvs = [
      { CINDY_HOST_MODEL_ID: 'deepseek-v4-flash' },
      {
        CINDY_HOST_MODEL_PROXY_URL: 'https://api.example.test/v1',
        CINDY_HOST_MODEL_PROXY_TOKEN: 'tok',
        CINDY_HOST_MODEL_PROTOCOL: 'openai-chat',
        CINDY_HOST_MODEL_ID: 'm',
      },
      {
        CINDY_HOST_MODEL_PROXY_URL: 'http://192.168.1.5:8080/v1',
        CINDY_HOST_MODEL_PROXY_TOKEN: 'tok',
        CINDY_HOST_MODEL_PROTOCOL: 'openai-chat',
        CINDY_HOST_MODEL_ID: 'm',
      },
      {
        CINDY_HOST_MODEL_PROXY_URL: 'http://user:pass@127.0.0.1:8080/v1',
        CINDY_HOST_MODEL_PROXY_TOKEN: 'tok',
        CINDY_HOST_MODEL_PROTOCOL: 'openai-chat',
        CINDY_HOST_MODEL_ID: 'm',
      },
      {
        CINDY_HOST_MODEL_PROXY_URL: 'http://127.0.0.1:8080/v1',
        CINDY_HOST_MODEL_PROXY_TOKEN: 'tok',
        CINDY_HOST_MODEL_PROTOCOL: 'future-protocol',
        CINDY_HOST_MODEL_ID: 'm',
      },
      {
        CINDY_HOST_MODEL_PROXY_URL: 'http://127.0.0.1:8080/v1',
        CINDY_HOST_MODEL_PROXY_TOKEN: 'tok',
        CINDY_HOST_MODEL_PROTOCOL: 'openai-chat',
        CINDY_HOST_MODEL_ID: 'm',
        CINDY_HOST_MODEL_CONTEXT_WINDOW: 'not-a-number',
      },
    ];
    for (const env of invalidEnvs) {
      const state = hostRouting.readHostModelRoute(env);
      assert.equal(state.active, true);
      assert.equal(state.ok, false);
    }
  });

  test('renderPatchYaml isolates credentials, disables built-in DeepSeek routes, and never writes token', () => {
    const token = 'secret-session-token-must-never-hit-disk';
    const state = hostRouting.readHostModelRoute({
      CINDY_HOST_MODEL_PROXY_URL: 'http://127.0.0.1:54321/v1',
      CINDY_HOST_MODEL_PROXY_TOKEN: token,
      CINDY_HOST_MODEL_PROTOCOL: 'anthropic-messages',
      CINDY_HOST_MODEL_ID: 'deepseek/v4-flash',
      CINDY_HOST_MODEL_CONTEXT_WINDOW: '131072',
      CINDY_HOST_MODEL_MAX_OUTPUT_TOKENS: '16384',
    });
    assert.equal(state.ok, true);
    const yaml = hostRouting.renderPatchYaml(state.route, '/tmp/empty-credentials.yaml');
    assert.ok(!yaml.includes(token), 'token value must never be written to patch YAML');
    assert.match(yaml, /- id: llm-deepseek\n  disabled: true/);
    assert.match(yaml, /- id: llm-deepseek-account\n  disabled: true/);
    assert.match(yaml, /- id: credentials\n  config:\n    path: "\/tmp\/empty-credentials\.yaml"\n    watch: false/);
    assert.match(yaml, /apiKeyEnv: "CINDY_HOST_MODEL_PROXY_TOKEN"/);
    assert.match(yaml, /api: "anthropic-messages"/);
    assert.match(yaml, /baseURL: "http:\/\/127\.0\.0\.1:54321"/);
    assert.match(yaml, /contextWindow: 131072/);
    assert.match(yaml, /maxTokens: 16384/);
    assert.match(yaml, /- id: acp\n  config:\n    provider: "cindy-host-proxy"\n    model: "deepseek\/v4-flash"/);
    assert.match(yaml, /- id: agent-default-model\n  config:\n    provider: "cindy-host-proxy"\n    model: "deepseek\/v4-flash"/);
  });
});

describe('dsh-acp host-model routing subprocess integration', () => {
  test('launches dsh with private overlay, projects ACP model options, rewrites authorized switches, rejects others, and cleans up temp dir', async (t) => {
    const token = 'ephemeral-loopback-token-xyz';
    const fixture = makeFixture(t, {
      CINDY_HOST_MODEL_PROXY_URL: 'http://127.0.0.1:51234/v1',
      CINDY_HOST_MODEL_PROXY_TOKEN: token,
      CINDY_HOST_MODEL_PROTOCOL: 'openai-chat',
      CINDY_HOST_MODEL_ID: 'deepseek-v4-flash',
      CINDY_HOST_MODEL_CONTEXT_WINDOW: '128000',
    });
    const bridge = runBridge(fixture.env, [], fixture.workspace);
    const collect = async (expectedCount) => {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const parsed = bridge.stdoutText().split('\n').filter(Boolean).map((l) => JSON.parse(l));
        if (parsed.length >= expectedCount) return parsed;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error(`Timed out waiting for ${expectedCount} ACP messages; stderr=${bridge.stderrText()}`);
    };

    bridge.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } }) + '\n');
    bridge.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: fixture.workspace } }) + '\n');
    let msgs = await collect(2);
    const sessionNew = msgs.find((m) => m.id === 2);
    assert.ok(sessionNew, 'received session/new response');
    const modelOpt = sessionNew.result.configOptions.find((c) => c.id === 'model');
    assert.deepEqual(modelOpt, {
      id: 'model',
      category: 'model',
      type: 'select',
      currentValue: 'deepseek-v4-flash',
      options: [{ value: 'deepseek-v4-flash', name: 'deepseek-v4-flash ✓' }],
    });

    // Authorized model selection is rewritten to dsh's [provider, model] JSON tuple.
    bridge.child.stdin.write(JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'session/set_config_option',
      params: { sessionId: 's-1', configId: 'model', value: 'deepseek-v4-flash' },
    }) + '\n');
    // Unauthorized model switch is rejected locally without forwarding to dsh.
    bridge.child.stdin.write(JSON.stringify({
      jsonrpc: '2.0',
      id: 4,
      method: 'session/set_config_option',
      params: { sessionId: 's-1', configId: 'model', value: '["deepseek-official","deepseek-flash"]' },
    }) + '\n');

    msgs = await collect(5);
    const setOk = msgs.find((m) => m.id === 3);
    assert.equal(setOk.result.configOptions[0].currentValue, 'deepseek-v4-flash');
    const updateMsg = msgs.find((m) => m.method === 'session/update');
    assert.equal(updateMsg.params.update.configOptions[0].currentValue, 'deepseek-v4-flash');
    const setDenied = msgs.find((m) => m.id === 4);
    assert.equal(setDenied.error.code, -32602);

    bridge.child.stdin.end();
    const { code } = await bridge.closed;
    assert.equal(code, 0, `expected clean exit; stderr=${bridge.stderrText()}`);

    const capture = JSON.parse(fs.readFileSync(fixture.captureFile, 'utf8'));
    assert.deepEqual(capture.args, ['--profile', 'acp', '--patch', 'host-model-routing.patch.yml']);
    assert.equal(capture.cwd, capture.patchDir, 'dsh runs with constant patch filename in private launch dir');
    assert.equal(capture.tokenEnvPresent, true);
    assert.ok(!capture.patchText.includes(token), 'token must never be persisted to disk');
    assert.equal(capture.credText, 'version: 1\nrefs: {}\n');
    assert.equal(fs.existsSync(capture.patchDir), false, 'private launch directory is removed on exit');

    const seen = JSON.parse(fs.readFileSync(fixture.seenFile, 'utf8'));
    const forwardedSets = seen.filter((m) => m.method === 'session/set_config_option');
    assert.equal(forwardedSets.length, 1, 'unauthorized switch must never reach dsh');
    assert.equal(forwardedSets[0].params.value, '["cindy-host-proxy","deepseek-v4-flash"]');
  });

  test('anthropic-messages strips /v1 and google-generative-ai appends /v1beta in the spawned patch overlay', async (t) => {
    const scenarios = [
      ['anthropic-messages', 'http://127.0.0.1:51234/v1', 'api: "anthropic-messages"', 'baseURL: "http://127.0.0.1:51234"'],
      ['google-generative-ai', 'http://127.0.0.1:51234', 'api: "google-generative-ai"', 'baseURL: "http://127.0.0.1:51234/v1beta"'],
    ];
    for (const [protocol, proxyUrl, expectedApiLine, expectedBaseUrlLine] of scenarios) {
      const fixture = makeFixture(t, {
        CINDY_HOST_MODEL_PROXY_URL: proxyUrl,
        CINDY_HOST_MODEL_PROXY_TOKEN: 'tok-proto-check',
        CINDY_HOST_MODEL_PROTOCOL: protocol,
        CINDY_HOST_MODEL_ID: 'model-x',
      });
      const bridge = runBridge(fixture.env);
      bridge.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } }) + '\n');
      bridge.child.stdin.end();
      const { code } = await bridge.closed;
      assert.equal(code, 0, `${protocol} clean exit; stderr=${bridge.stderrText()}`);
      const capture = JSON.parse(fs.readFileSync(fixture.captureFile, 'utf8'));
      assert.ok(capture.patchText.includes(expectedApiLine), `${protocol} patch includes ${expectedApiLine}`);
      assert.ok(capture.patchText.includes(expectedBaseUrlLine), `${protocol} patch includes ${expectedBaseUrlLine}`);
      assert.equal(fs.existsSync(capture.patchDir), false, `${protocol} launch dir cleaned up`);
    }
  });

  test('fails closed with exit code 78 on incomplete host-routing env or remote/guest combination', async (t) => {
    const incomplete = makeFixture(t, {
      CINDY_HOST_MODEL_PROXY_URL: 'http://127.0.0.1:51234/v1',
      CINDY_HOST_MODEL_PROTOCOL: 'openai-chat',
    });
    const b1 = runBridge(incomplete.env);
    const r1 = await b1.closed;
    assert.equal(r1.code, 78);
    assert.equal(b1.stdoutText(), '');
    assert.match(b1.stderrText(), /CINDY_HOST_MODEL_PROXY_TOKEN/);
    assert.equal(fs.existsSync(incomplete.captureFile), false, 'dsh must not start on invalid env');

    const combined = makeFixture(t, {
      CINDY_HOST_MODEL_PROXY_URL: 'http://127.0.0.1:51234/v1',
      CINDY_HOST_MODEL_PROXY_TOKEN: 'tok-123',
      CINDY_HOST_MODEL_PROTOCOL: 'openai-chat',
      CINDY_HOST_MODEL_ID: 'deepseek-v4-flash',
    });
    const b2 = runBridge(combined.env, ['--cindy-remote-workspace']);
    const r2 = await b2.closed;
    assert.equal(r2.code, 78);
    assert.equal(b2.stdoutText(), '');
    assert.match(b2.stderrText(), /cannot be combined with remote or guest workspace/);
    assert.equal(fs.existsSync(combined.captureFile), false, 'dsh must not start when remote + host routing combine');
  });
});

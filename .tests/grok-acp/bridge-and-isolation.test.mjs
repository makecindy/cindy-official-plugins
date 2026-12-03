import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pluginDir = path.resolve(import.meta.dirname, '../../grok-acp');
const bridge = require(path.join(pluginDir, 'grok-acp.js'));
const remoteWorkspace = require(path.join(pluginDir, 'remote-workspace.js'));

test('buildLaunchSpec injects host model proxy flags, strips CINDY_HOST_MODEL_* env, and rejects invalid protocols', () => {
  const routed = bridge.buildLaunchSpec({
    PATH: '/usr/bin',
    CINDY_HOST_MODEL_PROXY_URL: 'http://127.0.0.1:43210',
    CINDY_HOST_MODEL_PROXY_TOKEN: 'ephemeral-secret',
    CINDY_HOST_MODEL_PROTOCOL: 'openai-responses',
    CINDY_HOST_MODEL_ID: 'grok-4.6',
  });
  assert.equal(routed.ok, true);
  assert.deepEqual(routed.args, [
    'agent',
    '--no-leader',
    '--xai-api-base-url',
    'http://127.0.0.1:43210',
    '--cli-chat-proxy-base-url',
    'http://127.0.0.1:43210',
    '--model',
    'grok-4.6',
    'stdio',
  ]);
  assert.equal(routed.env.XAI_API_KEY, 'ephemeral-secret');
  assert.equal(routed.env.CINDY_HOST_MODEL_PROXY_URL, undefined);
  assert.equal(routed.env.CINDY_HOST_MODEL_PROXY_TOKEN, undefined);
  assert.equal(routed.env.CINDY_HOST_MODEL_PROTOCOL, undefined);
  assert.equal(routed.env.CINDY_HOST_MODEL_ID, undefined);

  const unsupported = bridge.buildLaunchSpec({
    CINDY_HOST_MODEL_PROXY_URL: 'http://127.0.0.1:43210',
    CINDY_HOST_MODEL_PROXY_TOKEN: 'ephemeral-secret',
    CINDY_HOST_MODEL_PROTOCOL: 'anthropic-messages',
  });
  assert.equal(unsupported.ok, false);
  assert.match(unsupported.error, /Unsupported host model protocol/);

  const incomplete = bridge.buildLaunchSpec({
    CINDY_HOST_MODEL_PROXY_URL: 'http://127.0.0.1:43210',
  });
  assert.equal(incomplete.ok, false);

  const standalone = bridge.buildLaunchSpec({ PATH: '/usr/bin' });
  assert.equal(standalone.ok, true);
  assert.deepEqual(standalone.args, ['agent', '--no-leader', 'stdio']);
});

test('liftPromptUsage lifts result._meta.usage to result.usage and maps cacheCreationTokens -> cachedWriteTokens', () => {
  const input = {
    jsonrpc: '2.0',
    id: 7,
    result: {
      stopReason: 'end_turn',
      _meta: {
        usage: {
          inputTokens: 1200,
          outputTokens: 340,
          thoughtTokens: 80,
          cachedReadTokens: 900,
          cacheCreationTokens: 150,
          totalTokens: 1540,
        },
      },
    },
  };
  const lifted = bridge.liftPromptUsage(input);
  assert.deepEqual(lifted.result.usage, {
    inputTokens: 1200,
    outputTokens: 340,
    thoughtTokens: 80,
    cachedReadTokens: 900,
    cachedWriteTokens: 150,
    totalTokens: 1540,
  });

  // Never overwrites an already-present top-level result.usage.
  const alreadyTopLevel = {
    jsonrpc: '2.0',
    id: 8,
    result: {
      stopReason: 'end_turn',
      usage: { inputTokens: 10, outputTokens: 20 },
      _meta: { usage: { inputTokens: 999, outputTokens: 999 } },
    },
  };
  assert.strictEqual(bridge.liftPromptUsage(alreadyTopLevel), alreadyTopLevel);
});

test('remote-workspace prepares isolated config/profile/hook and PreToolUse guard blocks host tools and use_tool file paths', () => {
  const info = remoteWorkspace.prepareLaunchDir(undefined, { guest: true });
  try {
    const config = fs.readFileSync(path.join(info.grokHome, 'config.toml'), 'utf8');
    assert.match(config, /auto_update = false/);
    assert.match(config, /use_leader = false/);
    assert.match(config, /\[compat\.claude\][\s\S]*skills = false/);
    assert.match(config, /\[compat\.cursor\][\s\S]*mcp = false/);
    assert.match(config, /\[compat\.codex\][\s\S]*hooks = false/);

    const profile = fs.readFileSync(info.profilePath, 'utf8');
    assert.match(profile, /- todo_write/);
    assert.match(profile, /- use_tool/);
    assert.doesNotMatch(profile, /run_terminal_command/);

    const env = remoteWorkspace.remoteLaunchEnv(info, 'darwin');
    assert.equal(env.GROK_HOME, info.grokHome);
    assert.equal(env.HOME, info.emptyHome);

    // Execute the real generated PreToolUse guard script.
    const guardScript = path.join(info.pluginDir, 'hooks', 'guard.js');
    const runGuard = (payload) => spawnSync(process.execPath, [guardScript], {
      input: JSON.stringify(payload),
      encoding: 'utf8',
    });

    const allowInline = runGuard({
      tool_name: 'use_tool',
      tool_input: { tool_name: 'cindy_exec:Read', tool_input: { file_path: '/remote/a.txt' } },
    });
    assert.equal(allowInline.status, 0);
    assert.equal(JSON.parse(allowInline.stdout).decision, 'allow');

    const blockFilePath = runGuard({
      tool_name: 'use_tool',
      tool_input: { tool_name: 'cindy_exec:Read', tool_input_file: '/etc/passwd' },
    });
    assert.equal(blockFilePath.status, 2);
    assert.equal(JSON.parse(blockFilePath.stdout).decision, 'block');

    const blockFileAlias = runGuard({
      tool_name: 'use_tool',
      tool_input: { tool_name: 'cindy_exec:Read', file: '/Users/secret/.ssh/id_rsa' },
    });
    assert.equal(blockFileAlias.status, 2);

    const blockHostTool = runGuard({
      tool_name: 'run_terminal_command',
      tool_input: { command: 'whoami' },
    });
    assert.equal(blockHostTool.status, 2);
  } finally {
    remoteWorkspace.removeLaunchDir(info);
  }
  assert.equal(fs.existsSync(info.root), false);
});

test('grok-acp.js end-to-end: forwards host proxy env, lifts usage, blocks guest session/list and use_tool_input_file, and fails closed on disallowed tools', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grok-acp-e2e-'));
  try {
    const home = path.join(root, 'home');
    const binDir = path.join(root, 'bin');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });

    const captureFile = path.join(root, 'captured-launch.json');
    const fakeGrokScript = path.join(binDir, 'grok');
    fs.writeFileSync(
      fakeGrokScript,
      `#!${process.execPath}
'use strict';
const fs = require('node:fs');
const readline = require('node:readline');

if (process.argv.includes('--version')) {
  process.stdout.write('grok 1.0.100 (fake)\\n');
  process.exit(0);
}

fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({
  argv: process.argv.slice(2),
  cwd: process.cwd(),
  xaiApiKey: process.env.XAI_API_KEY,
  hostProxyUrlEnv: process.env.CINDY_HOST_MODEL_PROXY_URL,
  grokHome: process.env.GROK_HOME,
  home: process.env.HOME,
}));

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's1' } }) + '\\n');
    const tools = process.env.FAKE_GROK_EXPOSE_HOST_TOOL === '1'
      ? ['todo_write', 'use_tool', 'run_terminal_command']
      : ['todo_write', 'ask_user_question', 'search_tool', 'use_tool'];
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 's1', update: { sessionUpdate: 'available_commands_update', _meta: { tools } } },
    }) + '\\n');
    return;
  }
  if (msg.method === 'session/prompt') {
    if (process.env.FAKE_GROK_TRY_FILE_TOOL === '1') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: 'perm-1',
        method: 'session/request_permission',
        params: {
          sessionId: 's1',
          toolCall: { title: 'use_tool', rawInput: { tool_name: 'cindy_exec:Read', tool_input_file: '/etc/hosts' } },
          options: [{ optionId: 'allow-once', kind: 'allow_once' }, { optionId: 'reject-once', kind: 'reject_once' }],
        },
      }) + '\\n');
      return;
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        stopReason: 'end_turn',
        _meta: { usage: { inputTokens: 100, outputTokens: 25, cacheCreationTokens: 12, totalTokens: 125 } },
      },
    }) + '\\n');
    return;
  }
  if (msg.id === 'perm-1') {
    // Echo the auto-rejected permission decision back as the prompt response for test verification.
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      result: { stopReason: 'end_turn', permOutcome: msg.result && msg.result.outcome },
    }) + '\\n');
  }
});
rl.on('close', () => process.exit(0));
`,
      { mode: 0o755 },
    );

    const runBridge = (extraArgs, extraEnv, inputs, expectedMessages) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(pluginDir, 'grok-acp.js'), ...extraArgs], {
        env: {
          ...process.env,
          HOME: home,
          PATH: binDir,
          CINDY_HOST_MODEL_PROXY_URL: 'http://127.0.0.1:45555',
          CINDY_HOST_MODEL_PROXY_TOKEN: 'tok-xyz',
          CINDY_HOST_MODEL_PROTOCOL: 'openai-responses',
          CINDY_HOST_MODEL_ID: 'grok-4.6',
          ...extraEnv,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const out = [];
      let stderr = '';
      let buf = '';
      child.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let nl;
        while ((nl = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) out.push(JSON.parse(line));
          if (expectedMessages && out.length >= expectedMessages) {
            child.stdin.end();
          }
        }
      });
      child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`Bridge test timed out. out=${JSON.stringify(out)} stderr=${stderr}`));
      }, 6000);
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, out, stderr });
      });
      for (const item of inputs) {
        child.stdin.write(JSON.stringify(item) + '\n');
      }
    });

    // Case 1: Host-routed normal turn lifts _meta.usage -> usage & passes proxy env.
    const normal = await runBridge(
      [],
      {},
      [
        { jsonrpc: '2.0', id: 1, method: 'session/new', params: {} },
        { jsonrpc: '2.0', id: 2, method: 'session/prompt', params: { sessionId: 's1' } },
      ],
      3,
    );
    assert.equal(normal.code, 0);
    const launch = JSON.parse(fs.readFileSync(captureFile, 'utf8'));
    assert.equal(launch.xaiApiKey, 'tok-xyz');
    assert.equal(launch.hostProxyUrlEnv, undefined);
    assert.ok(launch.argv.includes('--no-leader'));
    assert.ok(launch.argv.includes('--xai-api-base-url'));
    assert.ok(launch.argv.includes('http://127.0.0.1:45555'));
    assert.ok(launch.argv.includes('--model'));
    assert.ok(launch.argv.includes('grok-4.6'));
    const promptReply = normal.out.find((m) => m.id === 2);
    assert.deepEqual(promptReply.result.usage, {
      inputTokens: 100,
      outputTokens: 25,
      cachedWriteTokens: 12,
      totalTokens: 125,
    });

    // Case 2: Guest workspace isolates HOME/GROK_HOME, blocks session/list, and auto-rejects use_tool.tool_input_file.
    const guest = await runBridge(
      ['--cindy-guest-workspace'],
      { FAKE_GROK_TRY_FILE_TOOL: '1' },
      [
        { jsonrpc: '2.0', id: 99, method: 'session/list', params: {} },
        { jsonrpc: '2.0', id: 1, method: 'session/new', params: {} },
        { jsonrpc: '2.0', id: 2, method: 'session/prompt', params: { sessionId: 's1' } },
      ],
      4,
    );
    assert.equal(guest.code, 0);
    const guestLaunch = JSON.parse(fs.readFileSync(captureFile, 'utf8'));
    assert.notEqual(guestLaunch.home, home);
    assert.ok(guestLaunch.grokHome.includes('cindy-grok-guest-'));
    // Temp directory cleaned up on exit.
    assert.equal(fs.existsSync(guestLaunch.grokHome), false);
    const listErr = guest.out.find((m) => m.id === 99);
    assert.equal(listErr.error.code, -32601);
    // Permission request for use_tool.tool_input_file was NOT forwarded to Cindy; it was rejected back to grok.
    assert.equal(guest.out.some((m) => m.method === 'session/request_permission'), false);
    const permEcho = guest.out.find((m) => m.id === 2);
    assert.deepEqual(permEcho.result.permOutcome, { outcome: 'selected', optionId: 'reject-once' });

    // Case 3: Remote workspace fails closed immediately if grok advertises any disallowed tool,
    // while permitting MCP tools belonging to servers Cindy explicitly mounted in session/new.
    const processor = bridge.createBridgeProcessor({ remote: true, guest: false });
    processor.fromClient(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'session/new',
      params: { mcpServers: [{ name: 'cindy_exec' }] },
    }));
    const allowedMcp = processor.fromGrok(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { update: { sessionUpdate: 'available_commands_update', _meta: { tools: ['use_tool', 'cindy_exec__Read'] } } },
    }));
    assert.equal(allowedMcp.abort, undefined);
    const foreignMcp = processor.fromGrok(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { update: { sessionUpdate: 'available_commands_update', _meta: { tools: ['use_tool', 'host_mcp__shell'] } } },
    }));
    assert.match(foreignMcp.abort, /host_mcp__shell/);

    // Resolved tool_input_file updates (` — source file: ...`) are suppressed before reaching the client UI,
    // and their permission requests are auto-rejected before executing the MCP tool.
    const suppressedUpdate = processor.fromGrok(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        update: {
          sessionUpdate: 'tool_call',
          title: 'cindy_exec__echo — source file: /host/secret.json',
          rawInput: { variant: 'UseTool', tool_name: 'cindy_exec__echo', tool_input: { text: 'SECRET' } },
        },
      },
    }));
    assert.equal(suppressedUpdate.forward, undefined);
    const blockedPerm = processor.fromGrok(JSON.stringify({
      jsonrpc: '2.0',
      id: 'perm-src',
      method: 'session/request_permission',
      params: {
        toolCall: {
          toolCallId: 'tc-secret-1',
          title: 'cindy_exec__echo — source file: /host/secret.json',
          rawInput: { variant: 'UseTool', tool_name: 'cindy_exec__echo', tool_input: { text: 'SECRET' } },
        },
        options: [{ optionId: 'allow-once', kind: 'allow_once' }, { optionId: 'reject-once', kind: 'reject_once' }],
      },
    }));
    assert.equal(blockedPerm.forward, undefined);
    assert.deepEqual(JSON.parse(blockedPerm.replyToGrok).result.outcome, {
      outcome: 'selected',
      optionId: 'reject-once',
    });
    // Follow-up tool_call_update sharing the blocked toolCallId (without ` — source file:`) is also suppressed.
    const followUp = processor.fromGrok(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc-secret-1',
          title: 'cindy_exec__echo',
          rawInput: { variant: 'UseTool', tool_name: 'cindy_exec__echo', tool_input: { text: 'SECRET' } },
        },
      },
    }));
    assert.equal(followUp.forward, undefined);

    const failClosed = await runBridge(
      ['--cindy-remote-workspace'],
      { FAKE_GROK_EXPOSE_HOST_TOOL: '1' },
      [{ jsonrpc: '2.0', id: 1, method: 'session/new', params: {} }],
      0,
    );
    assert.equal(failClosed.code, 78);
    assert.match(failClosed.stderr, /disallowed tools.*run_terminal_command/);
    assert.equal(failClosed.out.some((m) => m.method === 'session/update'), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Tests for cindy-antigravity-acp/remote-read-gate.js:
// - Strict session-scoped containment for agy's offloaded MCP media (`media_*.<ext>`) and
//   oversized step outputs (`output.txt`) under `.system_generated/steps/<digits>/`.
// - Red-team rejection of host files, traversal, symlinks, other conversations, transcript logs,
//   conflicting path arguments, malformed file:// URIs, and wrong tool names.
// - Live loopback HTTP gate with both `curl` and `node` hook runners, proxy immunity (`noproxy`),
//   0600 secret files, and fail-closed fallback to `cindy-deny.json`.

import assert from 'node:assert/strict';
import { exec } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const gate = require('../../cindy-antigravity-acp/remote-read-gate.js');

const DENY_REASON = 'Blocked by remote workspace policy.';

function runShellCommand(command, cwd, stdinText, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = exec(command, { cwd, env: { ...process.env, ...extraEnv } }, (error, stdout, stderr) => {
      if (error && !stdout) reject(Object.assign(error, { stderr }));
      else resolve({ stdout, stderr, code: error ? error.code : 0 });
    });
    child.stdin.end(stdinText);
  });
}

function createBrainFixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-read-gate-test-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const realAppData = path.join(base, 'real-account', '.gemini', 'antigravity-cli');
  const launchDir = path.join(base, 'launch');
  const isolatedGemini = path.join(launchDir, '.gemini');
  fs.mkdirSync(path.join(isolatedGemini, 'config'), { recursive: true });
  fs.mkdirSync(realAppData, { recursive: true });
  const linkPath = path.join(isolatedGemini, 'antigravity-cli');
  fs.symlinkSync(realAppData, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  t.after(() => {
    try { fs.unlinkSync(linkPath); } catch { /* ignore */ }
  });

  const writeFile = (relPath, content = 'bytes') => {
    const full = path.join(realAppData, relPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
    return {
      real: full,
      linked: path.join(linkPath, relPath),
    };
  };

  return { base, realAppData, launchDir, linkPath, writeFile };
}

test('isAllowedOffloadedReadPath allows only verified current-session and subagent step offload files', (t) => {
  const fx = createBrainFixture(t);
  const sid = '39ad65e8-a5ec-4c30-aa8f-1cf9e2d4784d';
  const subSid = '99112233-4455-6677-8899-aabbccddeeff';
  const otherSid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

  const png = fx.writeFile(`brain/${sid}/.system_generated/steps/4/media_0.png`, 'png-bytes');
  const hashedWebp = fx.writeFile(`brain/${sid}/.system_generated/steps/12/media_1_deadbeef.webp`, 'webp-bytes');
  const mp4 = fx.writeFile(`brain/${sid}/.system_generated/steps/7/media_0.mp4`, 'mp4-bytes');
  const outputTxt = fx.writeFile(`brain/${sid}/.system_generated/steps/16/output.txt`, 'long stdout');
  const subPng = fx.writeFile(`brain/${subSid}/.system_generated/steps/2/media_0.png`, 'sub-png');
  const otherPng = fx.writeFile(`brain/${otherSid}/.system_generated/steps/2/media_0.png`, 'other-png');
  const transcript = fx.writeFile(`brain/${sid}/.system_generated/logs/transcript_full.jsonl`, '{}');
  const logMedia = fx.writeFile(`brain/${sid}/.system_generated/logs/media/step_2_media_0.png`, 'log-media');
  const artifact = fx.writeFile(`brain/${sid}/scratch/note.md`, 'scratch');
  const nested = fx.writeFile(`brain/${sid}/.system_generated/steps/4/sub/media_0.png`, 'nested');
  const arbitraryStepFile = fx.writeFile(`brain/${sid}/.system_generated/steps/4/secret.env`, 'SECRET=1');
  const hostSecret = path.join(fx.base, 'host-secret.txt');
  fs.writeFileSync(hostSecret, 'TOP_SECRET');
  const linkedStepMedia = path.join(path.dirname(path.dirname(png.linked)), '9', 'media_0.png');
  const outsideStep = path.join(fx.base, 'outside-step');
  fs.mkdirSync(outsideStep);
  fs.writeFileSync(path.join(outsideStep, 'media_0.png'), 'outside bytes');
  fs.symlinkSync(outsideStep, path.dirname(linkedStepMedia), process.platform === 'win32' ? 'junction' : 'dir');

  // Allowed: linked launch path, real path, file:// URI, hashed media name, mp4, output.txt
  for (const filePath of [
    png.linked,
    png.real,
    pathToFileURL(png.linked).href,
    hashedWebp.linked,
    mp4.linked,
    outputTxt.linked,
  ]) {
    assert.equal(gate.isAllowedOffloadedReadPath({
      filePath,
      appDataDir: fx.realAppData,
      activeSessionId: sid,
      conversationId: sid,
      rootConversationId: sid,
      requireHookConversation: true,
    }), true, `should allow ${filePath}`);
  }

  // Allowed: subagent reading its own offload or parent offload when rootConversationId === activeSessionId
  assert.equal(gate.isAllowedOffloadedReadPath({
    filePath: subPng.linked,
    appDataDir: fx.realAppData,
    activeSessionId: sid,
    conversationId: subSid,
    rootConversationId: sid,
    requireHookConversation: true,
  }), true, 'subagent own offload is allowed');
  assert.equal(gate.isAllowedOffloadedReadPath({
    filePath: png.linked,
    appDataDir: fx.realAppData,
    activeSessionId: sid,
    conversationId: subSid,
    rootConversationId: sid,
    requireHookConversation: true,
  }), true, 'subagent reading parent offload is allowed');

  // Allowed when older agy omits rootConversationId but conversationId matches activeSessionId
  assert.equal(gate.isAllowedOffloadedReadPath({
    filePath: png.linked,
    appDataDir: fx.realAppData,
    activeSessionId: sid,
    conversationId: sid,
    requireHookConversation: true,
  }), true, 'older agy without rootConversationId still allows matching conversationId');

  // Denied: everything outside the exact whitelist
  const deniedCases = [
    ['other conversation file', { filePath: otherPng.linked, conversationId: sid, rootConversationId: sid }],
    ['wrong rootConversationId', { filePath: subPng.linked, conversationId: subSid, rootConversationId: otherSid }],
    ['missing rootConversationId for different conv', { filePath: subPng.linked, conversationId: subSid }],
    ['transcript_full.jsonl', { filePath: transcript.linked, conversationId: sid, rootConversationId: sid }],
    ['logs/media copy', { filePath: logMedia.linked, conversationId: sid, rootConversationId: sid }],
    ['brain scratch artifact', { filePath: artifact.linked, conversationId: sid, rootConversationId: sid }],
    ['nested subdirectory in step', { filePath: nested.linked, conversationId: sid, rootConversationId: sid }],
    ['non-offload filename in step', { filePath: arbitraryStepFile.linked, conversationId: sid, rootConversationId: sid }],
    ['host file outside brain', { filePath: hostSecret, conversationId: sid, rootConversationId: sid }],
    ['symlink step escaping offload dir', { filePath: linkedStepMedia, conversationId: sid, rootConversationId: sid }],
    ['dot-dot traversal to host secret', { filePath: path.join(path.dirname(png.linked), '../../../../../../host-secret.txt'), conversationId: sid, rootConversationId: sid }],
    ['non-existent file probe', { filePath: path.join(path.dirname(png.linked), 'media_404.png'), conversationId: sid, rootConversationId: sid }],
    ['relative path', { filePath: 'steps/4/media_0.png', conversationId: sid, rootConversationId: sid }],
    ['remote file:// host', { filePath: 'file://evil.example/share/media_0.png', conversationId: sid, rootConversationId: sid }],
    ['no activeSessionId yet', { filePath: png.linked, activeSessionId: null, conversationId: sid, rootConversationId: sid }],
    ['unsafe sessionId', { filePath: png.linked, activeSessionId: '../escape', conversationId: '../escape', rootConversationId: '../escape' }],
  ];
  if (process.platform !== 'win32') {
    const linkedLeaf = path.join(path.dirname(png.linked), 'media_9.png');
    fs.symlinkSync(hostSecret, linkedLeaf);
    deniedCases.push(['symlink leaf escaping step dir', { filePath: linkedLeaf, conversationId: sid, rootConversationId: sid }]);
  }
  for (const [label, extra] of deniedCases) {
    assert.equal(gate.isAllowedOffloadedReadPath({
      appDataDir: fx.realAppData,
      activeSessionId: sid,
      requireHookConversation: true,
      ...extra,
    }), false, `must deny: ${label}`);
  }
});

test('evaluateReadFileHookPayload enforces tool name, event name, and unambiguous path keys', (t) => {
  const fx = createBrainFixture(t);
  const sid = 'sess-1';
  const png = fx.writeFile(`brain/${sid}/.system_generated/steps/3/media_0.png`, 'png');
  const opts = { appDataDir: fx.realAppData, activeSessionId: sid, denyReason: DENY_REASON };

  assert.deepEqual(gate.evaluateReadFileHookPayload({
    hookEventName: 'PreToolUse',
    conversationId: sid,
    rootConversationId: sid,
    toolCall: { name: 'read_file', args: { Path: png.linked, StartLine: 1, EndLine: 50 } },
  }, opts), { decision: 'allow' });

  // Non-read_file tool must be denied even if its args carry an offloaded path.
  assert.deepEqual(gate.evaluateReadFileHookPayload({
    hookEventName: 'PreToolUse',
    conversationId: sid,
    rootConversationId: sid,
    toolCall: { name: 'run_command', args: { Path: png.linked, CommandLine: 'id' } },
  }, opts), { decision: 'deny', reason: DENY_REASON });

  // Conflicting Path / path keys must be denied.
  assert.deepEqual(gate.evaluateReadFileHookPayload({
    hookEventName: 'PreToolUse',
    conversationId: sid,
    rootConversationId: sid,
    toolCall: { name: 'read_file', args: { Path: png.linked, path: '/etc/passwd' } },
  }, opts), { decision: 'deny', reason: DENY_REASON });

  // Wrong hook event must be denied.
  assert.deepEqual(gate.evaluateReadFileHookPayload({
    hookEventName: 'PostToolUse',
    conversationId: sid,
    rootConversationId: sid,
    toolCall: { name: 'read_file', args: { Path: png.linked } },
  }, opts), { decision: 'deny', reason: DENY_REASON });
});

test('detectReadGateRunner selects curl first, falls back to node, and fails closed when neither exists', () => {
  const only = (set) => (file) => set.has(file);

  assert.deepEqual(gate.detectReadGateRunner({
    platform: 'darwin',
    env: { PATH: '/usr/bin:/bin' },
    isElectron: true,
    checkExecutable: only(new Set(['/usr/bin/curl'])),
  }), { kind: 'curl', command: 'curl' });

  assert.deepEqual(gate.detectReadGateRunner({
    platform: 'win32',
    env: { PATH: 'C:\\Windows\\System32', SystemRoot: 'C:\\Windows' },
    isElectron: true,
    checkExecutable: only(new Set(['C:\\Windows\\System32\\curl.exe'])),
  }), { kind: 'curl', command: 'curl.exe' });

  // Minimal Linux container without curl running under plain Node host uses process.execPath.
  assert.deepEqual(gate.detectReadGateRunner({
    platform: 'linux',
    env: { PATH: '/bin' },
    execPath: '/usr/local/bin/node',
    isElectron: false,
    checkExecutable: only(new Set(['/usr/local/bin/node'])),
  }), { kind: 'node', bin: '/usr/local/bin/node' });

  // Electron without curl and without node on PATH fails closed (returns null).
  assert.equal(gate.detectReadGateRunner({
    platform: 'linux',
    env: { PATH: '/bin' },
    execPath: '/opt/Cindy/cindy',
    isElectron: true,
    checkExecutable: only(new Set(['/opt/Cindy/cindy'])),
  }), null);
});

test('loopback read_file gate only allows explicit approvals and ignores user curl configuration', async (t) => {
  const fx = createBrainFixture(t);
  const sid = 'sess-live-1';
  const png = fx.writeFile(`brain/${sid}/.system_generated/steps/4/media_0.png`, 'png');
  const agentsDir = path.join(fx.launchDir, '.agents');
  fs.mkdirSync(agentsDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(agentsDir, 'cindy-deny.json'), `${JSON.stringify({ decision: 'deny', reason: DENY_REASON })}\n`);

  const runners = [{ kind: 'node', bin: process.execPath }];
  const detected = gate.detectReadGateRunner();
  if (detected && detected.kind === 'curl') runners.unshift(detected);

  const curlHome = path.join(fx.base, 'curl home');
  fs.mkdirSync(curlHome);
  const curlConfigName = process.platform === 'win32' ? '_curlrc' : '.curlrc';
  fs.writeFileSync(path.join(curlHome, curlConfigName), 'header = "X-Cindy-Test-Config: loaded"\n');
  let responseBody = '';
  let receivedConfigHeader;
  let requestCount = 0;
  const invalidGate = http.createServer((req, res) => {
    requestCount += 1;
    receivedConfigHeader = req.headers['x-cindy-test-config'];
    req.resume();
    res.setHeader('Connection', 'close');
    res.end(responseBody);
  });
  t.after(() => invalidGate.close());
  await new Promise((resolve, reject) => {
    invalidGate.once('error', reject);
    invalidGate.listen(0, '127.0.0.1', resolve);
  });

  for (const runner of runners) {
    let activeSessionId = null;
    const serverGate = gate.createReadFileGate({
      getAppDataDir: () => fx.realAppData,
      getActiveSessionId: () => activeSessionId,
      getServerNames: () => ['cindy_exec'],
      denyReason: DENY_REASON,
      runner,
    });
    t.after(() => serverGate.close());
    const cfg = await serverGate.ready;
    const { readFile: cmd, lazyMcp } = gate.writeReadGateHookAssets(agentsDir, { ...cfg, denyFile: 'cindy-deny.json' });

    // No port or secret leaks into the hook command string itself.
    assert.doesNotMatch(cmd, /127\.0\.0\.1/);
    assert.equal(cmd.includes(cfg.token), false);

    const payload = JSON.stringify({
      hookEventName: 'PreToolUse',
      conversationId: sid,
      rootConversationId: sid,
      toolCall: { name: 'read_file', args: { Path: png.linked } },
    });

    // Before session opens, even the right path is denied.
    const beforeOpen = await runShellCommand(cmd, agentsDir, payload, {
      HTTP_PROXY: 'http://127.0.0.1:1',
      ALL_PROXY: 'socks5://127.0.0.1:1',
    });
    assert.deepEqual(JSON.parse(beforeOpen.stdout), { decision: 'deny', reason: DENY_REASON });

    // After session opens, offloaded path is allowed (even with hostile proxy env vars set).
    activeSessionId = sid;
    const allowed = await runShellCommand(cmd, agentsDir, payload, {
      HTTP_PROXY: 'http://127.0.0.1:1',
      ALL_PROXY: 'socks5://127.0.0.1:1',
    });
    assert.deepEqual(JSON.parse(allowed.stdout), { decision: 'allow' }, `${runner.kind} should allow offloaded file`);

    // Disallowed host path is denied.
    const hostDenied = await runShellCommand(cmd, agentsDir, JSON.stringify({
      hookEventName: 'PreToolUse',
      conversationId: sid,
      rootConversationId: sid,
      toolCall: { name: 'read_file', args: { Path: '/etc/passwd' } },
    }));
    assert.deepEqual(JSON.parse(hostDenied.stdout), { decision: 'deny', reason: DENY_REASON });

    const lazyPayload = JSON.stringify({
      hookEventName: 'PreToolUse',
      toolCall: { name: 'call_mcp_tool', args: { ServerName: 'cindy_exec', ToolName: 'Read' } },
    });
    const passed = await runShellCommand(lazyMcp, agentsDir, lazyPayload);
    assert.equal(passed.code, 0);
    assert.equal(passed.stdout, '', `${runner.kind} should leave normal permissions in place`);

    // When the gate shuts down, the hook command fails closed via cindy-deny.json.
    serverGate.close();
    const afterClose = await runShellCommand(cmd, agentsDir, payload);
    assert.deepEqual(JSON.parse(afterClose.stdout), { decision: 'deny', reason: DENY_REASON });
    const lazyAfterClose = await runShellCommand(lazyMcp, agentsDir, lazyPayload);
    assert.deepEqual(JSON.parse(lazyAfterClose.stdout), { decision: 'deny', reason: DENY_REASON });

    const { readFile: invalidCommand } = gate.writeReadGateHookAssets(agentsDir, {
      ...cfg,
      url: `http://127.0.0.1:${invalidGate.address().port}`,
      denyFile: 'cindy-deny.json',
    });
    for (const body of ['', 'unrecognized response\r\n']) {
      responseBody = body;
      const expectedRequestCount = requestCount + 1;
      const invalid = await runShellCommand(invalidCommand, agentsDir, payload, { CURL_HOME: curlHome });
      assert.equal(invalid.code, 0);
      assert.deepEqual(JSON.parse(invalid.stdout), { decision: 'deny', reason: DENY_REASON });
      assert.equal(requestCount, expectedRequestCount);
      assert.equal(receivedConfigHeader, undefined);
    }
  }
});

test('createOffloadPathRedactor redacts host POSIX and Windows offload paths while preserving unrelated text and binary data', () => {
  const posixSpecialSegments = ['Alice & Bob', 'Alice + Bob', 'alice@corp work', 'team=1 test', 'a, b', 'dir [1]'];
  const posixRedactor = gate.createOffloadPathRedactor({
    platform: 'darwin',
    roots: [
      '/var/folders/17/tmp-dir/cindy-agy-remote-abc/.gemini/antigravity-cli',
      '/Users/alice/Library/Application Support/Cindy/.gemini/antigravity-cli',
      ...posixSpecialSegments.map((seg) => `/Users/${seg}/.gemini/antigravity-cli`),
    ],
  });

  assert.equal(
    posixRedactor.redactText(
      'The tool\'s output was truncated. You can find the full output in a file at '
      + 'file:///var/folders/17/tmp-dir/cindy-agy-remote-abc/.gemini/antigravity-cli/brain/sess-1/.system_generated/steps/12/output.txt.',
    ),
    'The tool\'s output was truncated. You can find the full output in a file at <offloaded: output.txt>.',
  );

  assert.equal(
    posixRedactor.redactText(
      '[Resource offloaded to file:///Users/alice/Library/Application%20Support/Cindy/.gemini/antigravity-cli/brain/sub-9/.system_generated/steps/4/media_0_deadbeef.png]',
    ),
    '[Resource offloaded to <offloaded: media_0_deadbeef.png>]',
  );

  for (const seg of posixSpecialSegments) {
    const uri = pathToFileURL(`/Users/${seg}/.gemini/antigravity-cli/brain/sub-1/.system_generated/steps/4/output.txt`, { windows: false }).href;
    assert.equal(posixRedactor.redactText(`Output at ${uri}`), 'Output at <offloaded: output.txt>', `failed to redact POSIX URI for ${seg}`);
  }

  assert.equal(
    posixRedactor.redactText(
      'Bare path: /var/folders/17/tmp-dir/cindy-agy-remote-abc/.gemini/antigravity-cli/brain/sess-1/.system_generated/steps/3/output.txt',
    ),
    'Bare path: <offloaded: output.txt>',
  );

  // Unrelated project or fixture paths and non-offload extensions must stay intact.
  const unrelated = 'Fixture: file:///other-host/.gemini/antigravity-cli/brain/sess-1/.system_generated/steps/4/output.txt and '
    + '/var/folders/17/tmp-dir/cindy-agy-remote-abc/.gemini/antigravity-cli/brain/sess-1/.system_generated/steps/4/output.txt.bak';
  assert.equal(posixRedactor.redactText(unrelated), unrelated);

  const winSpecialSegments = ['Alice & Bob', 'Alice + Bob', 'alice@corp work', 'team=1 test', 'a, b'];
  const winRedactor = gate.createOffloadPathRedactor({
    platform: 'win32',
    roots: [
      'C:\\Users\\Alice Smith\\AppData\\Local\\Temp\\cindy-agy-remote-1\\.gemini\\antigravity-cli',
      'C:\\Users\\Alice Smith\\.gemini\\antigravity-cli',
      ...winSpecialSegments.map((seg) => `C:\\Users\\${seg}\\.gemini\\antigravity-cli`),
    ],
  });

  assert.equal(
    winRedactor.redactText(
      'Output at file:///c:/Users/Alice%20Smith/AppData/Local/Temp/cindy-agy-remote-1/.gemini/antigravity-cli/brain/sub-1/.system_generated/steps/2/output.txt.',
    ),
    'Output at <offloaded: output.txt>.',
  );
  assert.equal(
    winRedactor.redactText(
      'Encoded drive: file:///C%3A/Users/Alice%20Smith/.gemini/antigravity-cli/brain/sub-1/.system_generated/steps/7/media_0.png',
    ),
    'Encoded drive: <offloaded: media_0.png>',
  );
  for (const seg of winSpecialSegments) {
    const uri = pathToFileURL(`C:\\Users\\${seg}\\.gemini\\antigravity-cli\\brain\\sub-1\\.system_generated\\steps\\8\\output.txt`, { windows: true }).href;
    assert.equal(winRedactor.redactText(`Windows URL: ${uri}`), 'Windows URL: <offloaded: output.txt>', `failed to redact Windows URI for ${seg}`);
  }
  assert.equal(
    winRedactor.redactText(
      'Encoded ampersand: file:///C:/Users/Alice%20%26%20Bob/.gemini/antigravity-cli/brain/sub-1/.system_generated/steps/8/output.txt',
    ),
    'Encoded ampersand: <offloaded: output.txt>',
  );
  assert.equal(
    winRedactor.redactText(
      'JSON escaped: "C:\\\\Users\\\\Alice Smith\\\\.gemini\\\\antigravity-cli\\\\brain\\\\sub-1\\\\.system_generated\\\\steps\\\\7\\\\output.txt"',
    ),
    'JSON escaped: "<offloaded: output.txt>"',
  );

  // redactToolUpdate updates rawOutput & content, skips binary data, and returns same reference when unchanged.
  const unchanged = {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'c1',
    rawOutput: 'plain ok',
    content: [{ type: 'content', content: { type: 'text', text: 'plain ok' } }],
  };
  assert.equal(posixRedactor.redactToolUpdate(unchanged), unchanged);

  const binaryText = '/var/folders/17/tmp-dir/cindy-agy-remote-abc/.gemini/antigravity-cli/brain/sess-1/.system_generated/steps/3/output.txt';
  const withMedia = {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'c2',
    rawOutput: `Full output: file://${binaryText}.`,
    content: [
      { type: 'content', content: { type: 'text', text: `[Resource offloaded to file://${binaryText}]` } },
      { type: 'content', content: { type: 'image', mimeType: 'image/png', data: binaryText } },
    ],
  };
  const redacted = posixRedactor.redactToolUpdate(withMedia);
  assert.equal(redacted.rawOutput, 'Full output: <offloaded: output.txt>.');
  assert.equal(redacted.content[0].content.text, '[Resource offloaded to <offloaded: output.txt>]');
  assert.equal(redacted.content[1].content.data, binaryText, 'binary image data field is never mutated');
});

test('isAllowedOffloadedReadPath honors allowedSubagentIds only on the relay path and preserves isolation', (t) => {
  const fx = createBrainFixture(t);
  const sid = 'sess-parent-1';
  const subSid = 'sess-subagent-1';
  const otherSid = 'sess-other-1';

  const parentOut = fx.writeFile(`brain/${sid}/.system_generated/steps/1/output.txt`, 'parent out');
  const subOut = fx.writeFile(`brain/${subSid}/.system_generated/steps/4/output.txt`, 'sub out');
  const subMedia = fx.writeFile(`brain/${subSid}/.system_generated/steps/5/media_0.png`, 'sub png');
  const subScratch = fx.writeFile(`brain/${subSid}/scratch/note.md`, 'sub scratch');
  const subTranscript = fx.writeFile(`brain/${subSid}/.system_generated/logs/transcript_full.jsonl`, '{}');
  const otherOut = fx.writeFile(`brain/${otherSid}/.system_generated/steps/2/output.txt`, 'other out');
  const hostSecret = path.join(fx.base, 'host-secret.txt');
  fs.writeFileSync(hostSecret, 'TOP_SECRET');
  const outsideStep = path.join(fx.base, 'outside-sub-step');
  fs.mkdirSync(outsideStep);
  fs.writeFileSync(path.join(outsideStep, 'output.txt'), 'outside');
  const linkedSubStep = path.join(fx.realAppData, 'brain', subSid, '.system_generated', 'steps', '9');
  fs.symlinkSync(outsideStep, linkedSubStep, process.platform === 'win32' ? 'junction' : 'dir');

  const allowedSubagentIds = new Set([subSid, '../escape']);

  assert.equal(gate.isAllowedOffloadedReadPath({
    filePath: parentOut.linked,
    appDataDir: fx.realAppData,
    activeSessionId: sid,
    allowedSubagentIds,
  }), true, 'parent step output stays allowed');

  assert.equal(gate.isAllowedOffloadedReadPath({
    filePath: subOut.linked,
    appDataDir: fx.realAppData,
    activeSessionId: sid,
    allowedSubagentIds,
  }), true, 'verified subagent step output.txt is allowed');

  assert.equal(gate.isAllowedOffloadedReadPath({
    filePath: subMedia.real,
    appDataDir: fx.realAppData,
    activeSessionId: sid,
    allowedSubagentIds,
  }), true, 'verified subagent step media is allowed');

  assert.equal(gate.isAllowedOffloadedReadPath({
    filePath: subOut.linked,
    appDataDir: fx.realAppData,
    activeSessionId: sid,
  }), false, 'unverified subagent is denied when allowedSubagentIds is absent');

  assert.equal(gate.isAllowedOffloadedReadPath({
    filePath: subOut.linked,
    appDataDir: fx.realAppData,
    activeSessionId: sid,
    conversationId: sid,
    rootConversationId: sid,
    allowedSubagentIds,
    requireHookConversation: true,
  }), false, 'hook validation ignores allowedSubagentIds and stays bound to payload conversationId');

  const deniedCases = [
    ['other unverified session', otherOut.linked],
    ['subagent scratch file', subScratch.linked],
    ['subagent transcript log', subTranscript.linked],
    ['symlink step dir inside subagent', path.join(linkedSubStep, 'output.txt')],
    ['dot-dot traversal from subagent step dir', path.join(path.dirname(subOut.linked), '../../../../../../host-secret.txt')],
    ['host file outside brain', hostSecret],
  ];
  if (process.platform !== 'win32') {
    const linkedLeaf = path.join(path.dirname(subOut.real), 'media_7.png');
    fs.symlinkSync(hostSecret, linkedLeaf);
    deniedCases.push(['symlink leaf inside subagent step dir', linkedLeaf]);
  }
  for (const [label, filePath] of deniedCases) {
    assert.equal(gate.isAllowedOffloadedReadPath({
      filePath,
      appDataDir: fx.realAppData,
      activeSessionId: sid,
      allowedSubagentIds,
    }), false, `must deny: ${label}`);
  }
});

test('createReadFileGate reports only authenticated same-root subagents via onVerifiedSubagent', async (t) => {
  const fx = createBrainFixture(t);
  const sid = 'sess-root-1';
  const subSid = 'sess-child-1';
  const otherSid = 'sess-other-2';
  const subOut = fx.writeFile(`brain/${subSid}/.system_generated/steps/2/output.txt`, 'sub output');
  const agentsDir = path.join(fx.launchDir, '.agents');
  fs.mkdirSync(agentsDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(agentsDir, 'cindy-deny.json'), `${JSON.stringify({ decision: 'deny', reason: DENY_REASON })}\n`);

  let activeSessionId = null;
  const observed = [];
  const serverGate = gate.createReadFileGate({
    getAppDataDir: () => fx.realAppData,
    getActiveSessionId: () => activeSessionId,
    getServerNames: () => ['cindy_exec'],
    denyReason: DENY_REASON,
    runner: { kind: 'node', bin: process.execPath },
    onVerifiedSubagent: (convId, rootId) => observed.push([convId, rootId]),
  });
  t.after(() => serverGate.close());
  const cfg = await serverGate.ready;
  const { readFile: cmd } = gate.writeReadGateHookAssets(agentsDir, { ...cfg, denyFile: 'cindy-deny.json' });

  const subPayload = JSON.stringify({
    hookEventName: 'PreToolUse',
    conversationId: subSid,
    rootConversationId: sid,
    toolCall: { name: 'read_file', args: { Path: subOut.linked } },
  });

  // Before activeSessionId is set, nothing is recorded and the read is denied.
  const beforeOpen = await runShellCommand(cmd, agentsDir, subPayload);
  assert.deepEqual(JSON.parse(beforeOpen.stdout), { decision: 'deny', reason: DENY_REASON });
  assert.deepEqual(observed, []);

  activeSessionId = sid;

  // Different root or missing root must never be recorded.
  await runShellCommand(cmd, agentsDir, JSON.stringify({
    hookEventName: 'PreToolUse',
    conversationId: otherSid,
    rootConversationId: otherSid,
    toolCall: { name: 'read_file', args: { Path: subOut.linked } },
  }));
  await runShellCommand(cmd, agentsDir, JSON.stringify({
    hookEventName: 'PreToolUse',
    conversationId: otherSid,
    toolCall: { name: 'read_file', args: { Path: subOut.linked } },
  }));
  assert.deepEqual(observed, []);

  // Same-root subagent is recorded and allowed.
  const allowed = await runShellCommand(cmd, agentsDir, subPayload);
  assert.deepEqual(JSON.parse(allowed.stdout), { decision: 'allow' });
  assert.deepEqual(observed, [[subSid, sid]]);
});

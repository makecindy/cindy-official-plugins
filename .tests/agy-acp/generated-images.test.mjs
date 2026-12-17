// Tests for cindy-antigravity-acp/agy-generated-images.js and the image parts of remote-workspace.js:
// - The relay hands each image agy's image-generator saves in the conversation directory to Cindy as a
//   finished `generate_image` tool call with the image, once, before the prompt's answer, and never the
//   images that were there before the prompt, half-written files, oversized files or non-images; an image
//   still being written when the prompt ends follows once it is whole.
// - In a task whose files are on another computer, `generate_image` may only edit images of this
//   conversation; a `media_url` path of a generated image becomes its `cindy-media://` address.
// - The hooks of such a task route generate_image and cindy_exec Write through the loopback gate.

import assert from 'node:assert/strict';
import { exec } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const images = require('../../cindy-antigravity-acp/agy-generated-images.js');
const remote = require('../../cindy-antigravity-acp/remote-workspace.js');
const gate = require('../../cindy-antigravity-acp/remote-read-gate.js');
const { attachSteering } = require('../../cindy-antigravity-acp/agy-steering.js');

const PNG_END = Buffer.from('0000000049454e44ae426082', 'hex');
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), crypto.randomBytes(64), PNG_END]);
const JPEG = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), crypto.randomBytes(64), Buffer.from('ffd9', 'hex')]);
const SESSION = 'f7b0b5a8-0d57-4a1b-9f39-2a6e9c1d0e11';
const DENY_REASON = 'Blocked by remote workspace policy.';

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-images-test-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const appDataDir = path.join(base, 'home', '.gemini', 'antigravity-cli');
  const conversation = path.join(appDataDir, 'brain', SESSION);
  fs.mkdirSync(conversation, { recursive: true });
  return { base, appDataDir, conversation };
}

function relayFor(t, conversationDirOf, extra = {}) {
  const pushed = [];
  const relay = images.createGeneratedImageRelay({
    conversationDir: conversationDirOf,
    push: (message) => pushed.push(message),
    intervalMs: 20,
    ...extra,
  });
  t.after(() => relay.close());
  return { relay, pushed };
}

const prompt = (id, sessionId = SESSION) => ({ jsonrpc: '2.0', id, method: 'session/prompt', params: { sessionId, prompt: [] } });
const answer = (id) => ({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

async function waitFor(check, ms, what) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (check()) return;
    await sleep(10);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function hookPayload(args, extra = {}) {
  return { hookEventName: 'PreToolUse', conversationId: SESSION, toolCall: { id: 't1', name: 'generate_image', args }, ...extra };
}

test('image bytes are recognised by content and get the address Cindy gives the same bytes', () => {
  assert.equal(images.sniffImageMime(PNG), 'image/png');
  assert.equal(images.sniffImageMime(JPEG), 'image/jpeg');
  assert.equal(images.sniffImageMime(Buffer.from('RIFF0000WEBPVP8 ')), 'image/webp');
  assert.equal(images.sniffImageMime(Buffer.from('GIF89a......')), 'image/gif');
  assert.equal(images.sniffImageMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  assert.equal(images.cindyMediaUrl(PNG, 'image/png'), `cindy-media://blobs/${sha(PNG)}.png`);
  assert.equal(images.cindyMediaUrl(JPEG, 'image/jpeg'), `cindy-media://blobs/${sha(JPEG)}.jpg`);
  assert.equal(images.cindyMediaUrl(PNG, 'image/svg+xml'), null);
});

test('a generated image is handed to Cindy as a finished generate_image call with the image, before the prompt answer', async (t) => {
  const { conversation } = fixture(t);
  fs.writeFileSync(path.join(conversation, 'old_1733000000000.png'), PNG);
  const { relay, pushed } = relayFor(t, () => conversation);
  relay.request(prompt(7));
  fs.writeFileSync(path.join(conversation, 'notes.txt'), 'not an image');
  fs.writeFileSync(path.join(conversation, 'fake_1733000000001.png'), 'not really a png');
  fs.writeFileSync(path.join(conversation, 'cat_in_space_1733700000123.jpg'), JPEG);
  relay.response(answer(7));
  assert.equal(pushed.length, 1, 'only the new real image is handed on');
  const [update] = pushed;
  assert.equal(update.method, 'session/update');
  assert.equal(update.params.sessionId, SESSION);
  const call = update.params.update;
  assert.equal(call.sessionUpdate, 'tool_call');
  assert.equal(call.title, 'generate_image');
  assert.equal(call.status, 'completed');
  assert.match(call.toolCallId, /^agy-generated-image-[0-9a-f]{32}$/);
  assert.deepEqual(call.rawInput, { ImageName: 'cat_in_space' });
  assert.deepEqual(call.content[1], { type: 'content', content: { type: 'image', mimeType: 'image/jpeg', data: JPEG.toString('base64') } });
  assert.doesNotMatch(JSON.stringify(call), new RegExp(conversation.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')), 'no path of this computer is shown');

  relay.request(prompt(8));
  relay.response(answer(8));
  assert.equal(pushed.length, 1, 'an image is handed on once');
});

test('while a prompt runs an image is handed on once its size has settled', async (t) => {
  const { conversation } = fixture(t);
  const { relay, pushed } = relayFor(t, () => conversation);
  relay.request(prompt(1));
  const file = path.join(conversation, 'logo_1733700000999.png');
  fs.writeFileSync(file, PNG.subarray(0, 20));
  await sleep(30);
  fs.appendFileSync(file, PNG.subarray(20));
  await waitFor(() => pushed.length === 1, 2_000, 'the settled image');
  assert.equal(pushed[0].params.update.content[1].content.data, PNG.toString('base64'), 'the whole image, not the half written one');
  relay.response(answer(1));
  assert.equal(pushed.length, 1);
});

test('an image counts as whole only when it ends the way its type ends', () => {
  assert.equal(images.imageComplete(PNG, 'image/png'), true);
  assert.equal(images.imageComplete(PNG.subarray(0, PNG.length - 4), 'image/png'), false);
  assert.equal(images.imageComplete(JPEG, 'image/jpeg'), true);
  assert.equal(images.imageComplete(Buffer.concat([JPEG, Buffer.alloc(3)]), 'image/jpeg'), true, 'zero padding after the end marker');
  assert.equal(images.imageComplete(JPEG.subarray(0, JPEG.length - 1), 'image/jpeg'), false);
  assert.equal(images.imageComplete(Buffer.from('GIF89a......;'), 'image/gif'), true);
  assert.equal(images.imageComplete(Buffer.from('GIF89a......'), 'image/gif'), false);
  const webp = Buffer.from('RIFF\0\0\0\0WEBPVP8 ....');
  webp.writeUInt32LE(webp.length - 8, 4);
  assert.equal(images.imageComplete(webp, 'image/webp'), true);
  assert.equal(images.imageComplete(webp.subarray(0, webp.length - 2), 'image/webp'), false);
});

test('an image still being written when the prompt ends is not shown broken, and follows in the next prompt once whole', async (t) => {
  const { conversation } = fixture(t);
  const { relay, pushed } = relayFor(t, () => conversation);
  relay.request(prompt(1));
  const file = path.join(conversation, 'cut_short_1733700000555.png');
  fs.writeFileSync(file, PNG.subarray(0, 40));
  await sleep(80);
  assert.equal(pushed.length, 0, 'a settled but unfinished file is not shown while the prompt runs');
  relay.response(answer(1));
  assert.equal(pushed.length, 0, 'nor with the answer');
  assert.equal(relay.deliveredImage(file), null);
  fs.appendFileSync(file, PNG.subarray(40));
  relay.request(prompt(2));
  await waitFor(() => pushed.length === 1, 2_000, 'the finished image');
  assert.equal(pushed[0].params.update.content[1].content.data, PNG.toString('base64'));
  relay.response(answer(2));
  assert.equal(pushed.length, 1);
});

test('the answer to a prompt hands on every new image, beyond what one poll passes on', async (t) => {
  const { conversation } = fixture(t);
  const { relay, pushed } = relayFor(t, () => conversation, { intervalMs: 60_000 });
  relay.request(prompt(1));
  for (let index = 0; index < 20; index += 1) {
    fs.writeFileSync(path.join(conversation, `batch_${index}_17337000${String(index).padStart(5, '0')}.png`), PNG);
  }
  relay.response(answer(1));
  assert.equal(pushed.length, 20);
});

test('the relay ignores other sessions, unsafe session ids, oversized images and stops polling between prompts', async (t) => {
  const { conversation, appDataDir } = fixture(t);
  const asked = [];
  const { relay, pushed } = relayFor(t, (sessionId) => {
    asked.push(sessionId);
    return path.join(appDataDir, 'brain', sessionId);
  }, { maxImageBytes: 100 });
  relay.request(prompt(1, '../escape'));
  assert.deepEqual(asked, [], 'an unsafe session id never names a directory');
  relay.request(prompt(2));
  fs.writeFileSync(path.join(conversation, 'big_1733700000000.png'), Buffer.concat([PNG, crypto.randomBytes(200)]));
  relay.response(answer(2));
  assert.equal(pushed.length, 0);
  fs.writeFileSync(path.join(conversation, 'later_1733700000001.png'), PNG);
  await sleep(80);
  assert.equal(pushed.length, 0, 'no polling while no prompt runs');
});

test('steering handoff keeps watching for generated images until the steered turn finishes and ignores rejected duplicate prompts', async (t) => {
  const { PassThrough } = require('node:stream');
  const { conversation } = fixture(t);
  const input = new PassThrough();
  const output = new PassThrough();
  const agentIn = new PassThrough();
  const agentOut = new PassThrough();
  const toClient = [];
  const toAgent = [];
  let outBuf = '';
  let agentBuf = '';
  output.on('data', (chunk) => {
    outBuf += chunk.toString('utf8');
    let idx;
    while ((idx = outBuf.indexOf('\n')) !== -1) {
      const line = outBuf.slice(0, idx).trim();
      outBuf = outBuf.slice(idx + 1);
      if (line) toClient.push(JSON.parse(line));
    }
  });
  agentIn.on('data', (chunk) => {
    agentBuf += chunk.toString('utf8');
    let idx;
    while ((idx = agentBuf.indexOf('\n')) !== -1) {
      const line = agentBuf.slice(0, idx).trim();
      agentBuf = agentBuf.slice(idx + 1);
      if (line) toAgent.push(JSON.parse(line));
    }
  });
  const attached = attachSteering(
    input,
    output,
    { stdin: agentIn, stdout: agentOut },
    () => {},
    null,
    null,
    null,
    (push) => images.createGeneratedImageRelay({
      conversationDir: (sid) => (sid === SESSION ? conversation : null),
      push,
      intervalMs: 25,
    }),
  );
  t.after(() => attached.detach());

  const sendClient = (msg) => input.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
  const sendAgent = (msg) => agentOut.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);

  sendClient({ id: 1, method: 'initialize', params: {} });
  await waitFor(() => toAgent.length === 1, 1_000, 'initialize forwarded');
  sendAgent({ id: 1, result: { agentInfo: { name: 'Antigravity ACP Server', version: '1.5.27' } } });
  await waitFor(() => toClient.length === 1, 1_000, 'initialize response');
  toClient.length = 0;

  sendClient({ id: 2, method: 'session/prompt', params: { sessionId: SESSION, prompt: [{ type: 'text', text: 'first' }] } });
  // Duplicate concurrent prompt is rejected locally and must not stay tracked in imageRelay.
  sendClient({ id: 99, method: 'session/prompt', params: { sessionId: SESSION, prompt: [{ type: 'text', text: 'dup' }] } });
  await waitFor(() => toClient.some((m) => m.id === 99 && m.error), 1_000, 'duplicate rejected');
  toClient.length = 0;

  sendClient({ id: 3, method: '_session/steering', params: { sessionId: SESSION, prompt: [{ type: 'text', text: 'steer' }] } });
  await waitFor(() => toAgent.length === 3, 1_000, 'steering replacement prompt dispatched');
  await waitFor(() => toClient.some((m) => m.id === 3 && m.result?.outcome === 'injected'), 1_000, 'steering injected');
  const steerId = toAgent[2].id;

  // Previous segment settles first; image is generated only during the steered segment.
  sendAgent({ id: 2, result: { stopReason: 'end_turn', usage: { outputTokens: 4 } } });

  fs.writeFileSync(path.join(conversation, 'steered_art_1733700001111.png'), PNG);
  sendAgent({ id: steerId, result: { stopReason: 'end_turn', usage: { outputTokens: 6 } } });
  await waitFor(() => toClient.some((m) => m.id === 2), 1_000, 'final turn response');

  const imageIdx = toClient.findIndex((m) => m.method === 'session/update' && m.params?.update?.title === 'generate_image');
  const replyIdx = toClient.findIndex((m) => m.id === 2);
  assert.ok(imageIdx >= 0, 'generated image from steered segment was relayed');
  assert.ok(imageIdx < replyIdx, 'generated image arrived before final turn response');
  assert.equal(toClient[replyIdx].result.usage.outputTokens, 10);

  // Confirm polling stopped cleanly (rejected id: 99 did not keep the session active).
  const countAfterTurn = toClient.length;
  fs.writeFileSync(path.join(conversation, 'after_turn_1733700002222.png'), PNG);
  await sleep(80);
  assert.equal(toClient.length, countAfterTurn, 'polling stopped after steered turn settled');
});

test('the path of a handed-on image gives its Cindy media; other paths give nothing', async (t) => {
  const { conversation, base } = fixture(t);
  const { relay } = relayFor(t, () => conversation);
  relay.request(prompt(1));
  const file = path.join(conversation, 'cat_1733700000123.png');
  fs.writeFileSync(file, PNG);
  const media = relay.deliveredImage(file);
  assert.deepEqual(media, { url: `cindy-media://blobs/${sha(PNG)}.png`, mimeType: 'image/png', fileName: 'cat_1733700000123.png' },
    'an image saved since the last poll is handed on first');
  assert.deepEqual(relay.deliveredImage(`file:///${file.replace(/\\/g, '/').replace(/^\//, '')}`), media);
  const outside = path.join(base, 'secret.png');
  fs.writeFileSync(outside, PNG);
  assert.equal(relay.deliveredImage(outside), null, 'same bytes elsewhere are not this task’s image');
  assert.equal(relay.deliveredImage('relative.png'), null);
  assert.equal(relay.deliveredImage(path.join(conversation, 'missing_1.png')), null);
  if (process.platform !== 'win32') {
    const link = path.join(conversation, 'link_1733700000124.png');
    fs.symlinkSync(outside, link);
    assert.equal(relay.deliveredImage(link), null, 'a symbolic link is not followed');
  }
});

test('generate_image may run without images to edit, and with a safe image name only', (t) => {
  const { appDataDir } = fixture(t);
  const decide = (args, extra) => images.evaluateGenerateImageHookPayload(hookPayload(args, extra), { appDataDir, activeSessionId: SESSION });
  assert.equal(decide({ Prompt: 'a cat', ImageName: 'cat_in_space', AspectRatio: '16:9', toolSummary: 'cat' }), '');
  assert.equal(decide({ Prompt: 'a cat', ImagePaths: [] }), '');
  assert.equal(decide({ Prompt: 'a cat', ImagePaths: '[]' }), '');
  for (const name of ['../../escape', 'a/b', 'a\\b', '.hidden', '', 'x'.repeat(101), 'C:', 7]) {
    assert.match(decide({ Prompt: 'a cat', ImageName: name }), /"decision":"deny".*ImageName/, `name ${JSON.stringify(name)}`);
  }
  assert.match(decide({ Prompt: 'a cat', OutputPath: 'C:/Windows/x.png' }), /"decision":"deny".*OutputPath/);
  assert.match(decide({ Prompt: 'a cat' }, { conversationId: 'other-conversation' }), /does not belong to this task/);
  assert.match(decide({ Prompt: 'a cat' }, { conversationId: 'sub-1', rootConversationId: 'other' }), /does not belong to this task/);
  assert.equal(decide({ Prompt: 'a cat' }, { conversationId: 'sub-1', rootConversationId: SESSION }), '', 'the image-generator subagent of this task');
  assert.match(images.evaluateGenerateImageHookPayload(hookPayload({ Prompt: 'a cat' }), { appDataDir, activeSessionId: null }), /does not belong/);
});

test('generate_image may edit images of this conversation only', (t) => {
  const { appDataDir, conversation, base } = fixture(t);
  const uploaded = path.join(conversation, '.user_uploaded', 'photo.png');
  const generated = path.join(conversation, 'cat_1733700000123.jpg');
  const readThroughCindy = path.join(conversation, '.system_generated', 'steps', '12', 'media_0.png');
  for (const [file, bytes] of [[uploaded, PNG], [generated, JPEG], [readThroughCindy, PNG]]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
  }
  const other = path.join(appDataDir, 'brain', 'other-conversation', 'photo.png');
  const transcript = path.join(conversation, '.system_generated', 'logs', 'media_1.png');
  const notImage = path.join(conversation, '.user_uploaded', 'notes.png');
  const nested = path.join(conversation, 'artifacts', 'x.png');
  const host = path.join(base, 'host.png');
  for (const [file, bytes] of [[other, PNG], [transcript, PNG], [notImage, Buffer.from('plain text')], [nested, PNG], [host, PNG]]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
  }
  const decide = (paths, extra) => images.evaluateGenerateImageHookPayload(
    hookPayload({ Prompt: 'make it blue', ImagePaths: paths }, extra), { appDataDir, activeSessionId: SESSION });
  assert.equal(decide([uploaded, generated, readThroughCindy]), '');
  assert.equal(decide(JSON.stringify([uploaded])), '', 'the list as agy may encode it');
  assert.equal(decide([`file:///${uploaded.replace(/\\/g, '/').replace(/^\//, '')}`]), '');
  assert.equal(decide([uploaded], { conversationId: 'sub-1', rootConversationId: SESSION }), '');
  for (const file of [other, transcript, notImage, nested, host,
    path.join(conversation, '..', 'other-conversation', 'photo.png'),
    `${conversation}${path.sep}.user_uploaded${path.sep}..${path.sep}..${path.sep}..${path.sep}..${path.sep}host.png`,
    'photo.png', path.join(conversation, '.user_uploaded', 'missing.png')]) {
    assert.match(decide([uploaded, file]), /"decision":"deny".*can only edit images of this conversation/, file);
  }
  assert.match(decide('C:/not/a/list.png'), /ImagePaths must be a list/);
  assert.match(decide(Array.from({ length: 17 }, () => uploaded)), /ImagePaths must be a list/);
  if (process.platform !== 'win32') {
    const linked = path.join(conversation, '.user_uploaded', 'linked.png');
    fs.symlinkSync(host, linked);
    assert.match(decide([linked]), /"decision":"deny"/, 'a symbolic link inside the conversation');
    const linkedDir = path.join(appDataDir, 'brain', 'linked-conversation');
    fs.symlinkSync(path.dirname(host), linkedDir);
    assert.match(images.evaluateGenerateImageHookPayload(hookPayload({ ImagePaths: [path.join(linkedDir, 'host.png')] }, { conversationId: 'linked-conversation' }),
      { appDataDir, activeSessionId: 'linked-conversation' }), /"decision":"deny"/, 'a conversation directory that is a link');
  }
});

test('a media_url path of a generated image becomes its Cindy address; other values are left to Cindy or refused', () => {
  const url = `cindy-media://blobs/${sha(PNG)}.png`;
  const deliveredImage = (value) => (value === '/brain/s/cat_1.png' ? { url, mimeType: 'image/png', fileName: 'cat_1.png' } : null);
  assert.equal(remote.mediaWriteDecision({ file_path: 'a.txt', content: 'x' }, { deliveredImage, mediaWrite: true }), '');
  assert.equal(remote.mediaWriteDecision({ file_path: 'a.png', media_url: url }, { deliveredImage, mediaWrite: true }), '');
  assert.deepEqual(JSON.parse(remote.mediaWriteDecision({ file_path: 'a.png', media_url: '/brain/s/cat_1.png' }, { deliveredImage, mediaWrite: true })),
    { decision: 'allow', overwrite: { media_url: url } });
  assert.match(remote.mediaWriteDecision({ file_path: 'a.png', media_url: '/etc/passwd' }, { deliveredImage, mediaWrite: true }), /"decision":"deny".*media_url must be/);
  assert.match(remote.mediaWriteDecision({ file_path: 'a.png', media_url: { path: 'x' } }, { deliveredImage, mediaWrite: true }), /"decision":"deny"/);
  assert.match(remote.mediaWriteDecision({ file_path: 'a.png', media_url: '/brain/s/cat_1.png' }, { deliveredImage, mediaWrite: false }), /"decision":"deny".*needs an update/);
});

test('saving into the project is offered only when Cindy’s Write takes media_url', () => {
  assert.equal(remote.execWriteTakesMedia(null), false);
  assert.equal(remote.execWriteTakesMedia([{ name: 'Write', inputSchema: { properties: { file_path: {}, content: {} } } }]), false);
  assert.equal(remote.execWriteTakesMedia([{ name: 'Read' }, { name: 'Write', inputSchema: { properties: { file_path: {}, content: {}, media_url: { type: 'string' } } } }]), true);
});

test('remote hooks send generate_image and cindy_exec Write through the gate and tell the model how images work', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-images-hooks-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const readFileGate = { url: 'http://127.0.0.1:1/check', token: 'tok', runner: { kind: 'curl', command: 'curl' } };
  remote.writeRemoteHooks(dir, ['cindy_exec', 'cindy'], { readFileGate, platform: 'linux' });
  const hooks = JSON.parse(fs.readFileSync(path.join(dir, '.agents', 'hooks.json'), 'utf8'))['cindy-remote-workspace'].PreToolUse;
  const matching = (name) => hooks.filter(({ matcher }) => (matcher.startsWith('(?s)') ? new RegExp(matcher.slice(4), 's') : new RegExp(matcher)).test(name));
  const [imageHook] = matching('generate_image');
  assert.equal(matching('generate_image').length, 1, 'only the gate decides generate_image');
  assert.match(imageHook.hooks[0].command, /answer=\$\(curl .*\) && printf '%s' "\$answer" \|\| cat cindy-deny\.json/);
  assert.equal(matching('mcp_cindy_exec_Write').length, 1);
  assert.match(matching('mcp_cindy_exec_Write')[0].hooks[0].command, /\|\| true$/, 'the Write check never stops a Write it cannot check');
  assert.equal(matching('mcp_cindy_exec_Bash').length, 0);
  assert.equal(matching('run_command').length, 1, 'everything else of agy stays stopped');
  const start = () => JSON.parse(fs.readFileSync(path.join(dir, '.agents', 'cindy-start.json'), 'utf8')).injectSteps[0].systemMessage.systemMessage;
  assert.match(start(), /type `image-generator`/);
  assert.match(start(), /cannot be saved into the project in this task/);
  remote.writeRemoteStartInstructions(dir, ['cindy_exec', 'cindy'], { readFileGate, mediaWrite: true });
  assert.match(start(), /`cindy_exec` Write with file_path set to where it goes and media_url set to the image's path on this computer/);

  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-images-hooks-'));
  t.after(() => fs.rmSync(plain, { recursive: true, force: true }));
  remote.writeRemoteHooks(plain, ['cindy_exec'], { platform: 'linux' });
  const plainHooks = JSON.parse(fs.readFileSync(path.join(plain, '.agents', 'hooks.json'), 'utf8'))['cindy-remote-workspace'].PreToolUse;
  assert.equal(plainHooks.length, 1, 'without the gate generate_image stays stopped');
  assert.ok(new RegExp(plainHooks[0].matcher.slice(4), 's').test('generate_image'));
  assert.doesNotMatch(JSON.parse(fs.readFileSync(path.join(plain, '.agents', 'cindy-start.json'), 'utf8')).injectSteps[0].systemMessage.systemMessage, /image-generator/);
});

test('generate_image counts as a safe tool of agy under hooks with the gate, its later updates included', () => {
  const call = { toolCallId: 'g1', title: 'generate_image', name: 'generate_image', kind: 'other', status: 'in_progress' };
  const later = { toolCallId: 'g1', kind: 'read', status: 'completed' };
  const gated = new Set();
  assert.deepEqual(remote.inspectToolCall(call, new Map(), ['cindy_exec'], gated, { hooks: true, imageGeneration: true }), { type: 'other' });
  assert.deepEqual(remote.inspectToolCall(later, new Map(), ['cindy_exec'], gated, { hooks: true, imageGeneration: true }), { type: 'other' });
  const ungated = new Set();
  remote.inspectToolCall(call, new Map(), ['cindy_exec'], ungated, { hooks: true });
  assert.equal(ungated.has('g1'), false);
  assert.equal(remote.inspectToolCall(later, new Map(), ['cindy_exec'], ungated, { hooks: true }).type, 'local');
});

function runShellCommand(command, cwd, stdinText) {
  return new Promise((resolve, reject) => {
    const child = exec(command, { cwd }, (error, stdout, stderr) => {
      if (error && !stdout) reject(Object.assign(error, { stderr }));
      else resolve({ stdout, stderr, code: error ? error.code : 0 });
    });
    child.stdin.end(stdinText);
  });
}

for (const kind of ['curl', 'node']) {
  test(`the ${kind} hook commands print the gate's own answer, and fall back safely when the gate is gone`, async (t) => {
    const runner = kind === 'curl' ? gate.detectReadGateRunner() : { kind: 'node', bin: process.execPath };
    if (!runner || runner.kind !== kind) {
      t.skip(`${kind} is not available here`);
      return;
    }
    const agentsDir = fs.mkdtempSync(path.join(os.tmpdir(), `agy-images-gate-${kind}-`));
    t.after(() => fs.rmSync(agentsDir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(agentsDir, 'cindy-deny.json'), `${JSON.stringify({ decision: 'deny', reason: DENY_REASON })}\n`);
    const seen = [];
    const server = gate.createReadFileGate({
      getAppDataDir: () => agentsDir,
      getActiveSessionId: () => SESSION,
      denyReason: DENY_REASON,
      runner,
      decide: (payload) => {
        seen.push(payload.toolCall.name);
        if (payload.toolCall.name === 'generate_image') return { body: payload.toolCall.args.ok ? '' : '{"decision":"deny","reason":"no"}\n' };
        if (payload.toolCall.name === 'mcp_cindy_exec_Write') return { body: '{"decision":"allow","overwrite":{"media_url":"cindy-media://blobs/x.png"}}\n' };
        return null;
      },
    });
    const { url, token } = await server.ready;
    t.after(() => server.close());
    const commands = gate.writeReadGateHookAssets(agentsDir, { url, token, runner, denyFile: 'cindy-deny.json' });
    const payload = (name, args) => JSON.stringify({ hookEventName: 'PreToolUse', conversationId: SESSION, toolCall: { name, args } });
    assert.equal((await runShellCommand(commands.gated, agentsDir, payload('generate_image', { ok: true }))).stdout.trim(), '');
    assert.deepEqual(JSON.parse((await runShellCommand(commands.gated, agentsDir, payload('generate_image', {}))).stdout), { decision: 'deny', reason: 'no' });
    assert.deepEqual(JSON.parse((await runShellCommand(commands.advisory, agentsDir, payload('mcp_cindy_exec_Write', {}))).stdout),
      { decision: 'allow', overwrite: { media_url: 'cindy-media://blobs/x.png' } });
    assert.deepEqual(seen, ['generate_image', 'generate_image', 'mcp_cindy_exec_Write']);
    await server.close();
    assert.deepEqual(JSON.parse((await runShellCommand(commands.gated, agentsDir, payload('generate_image', { ok: true }))).stdout),
      { decision: 'deny', reason: DENY_REASON }, 'generate_image stays stopped when nothing can check it');
    assert.equal((await runShellCommand(commands.advisory, agentsDir, payload('mcp_cindy_exec_Write', {}))).stdout.trim(), '',
      'Write goes on unchanged when nothing can check it');
  });
}

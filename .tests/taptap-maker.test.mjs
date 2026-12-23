import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createContext, Script } from 'node:vm';

import adapter from '../taptap-maker/node/child-process-adapter.cjs';
import rootRouterModule from '../taptap-maker/node/mcp-root-router.cjs';
import validationModule from '../taptap-maker/node/local-validation.cjs';

const pluginRoot = new URL('../taptap-maker/', import.meta.url);
const mainSource = readFileSync(new URL('main.js', pluginRoot), 'utf8');
const accountSource = readFileSync(new URL('node/account.cjs', pluginRoot), 'utf8');
const makerMcpSource = readFileSync(new URL('node/maker-mcp.cjs', pluginRoot), 'utf8');
const makerChildSource = readFileSync(new URL('node/maker-child.cjs', pluginRoot), 'utf8');
const manifest = JSON.parse(readFileSync(new URL('ghost.json', pluginRoot), 'utf8'));
const manualMd = readFileSync(new URL('manual/taptap-maker/MANUAL.md', pluginRoot), 'utf8');
const settingsHtml = readFileSync(new URL('settings.html', pluginRoot), 'utf8');
const settingsSource = readFileSync(new URL('settings.js', pluginRoot), 'utf8');
const vendorMakerSource = readFileSync(
  new URL('vendor/taptap-maker/dist/maker.js', pluginRoot),
  'utf8',
);
const provisioning = JSON.parse(readFileSync(new URL('../provisioning.json', import.meta.url), 'utf8'));
const vendorPackage = JSON.parse(
  readFileSync(new URL('vendor/taptap-maker/package.json', pluginRoot), 'utf8'),
);
const requireFromTest = createRequire(import.meta.url);

function readSettingsMessages() {
  const match = settingsSource.match(
    /var MESSAGES = (\{[\s\S]*?\n  \});\n  var currentLocale/,
  );
  assert.ok(match, 'settings.js must declare MESSAGES');
  const context = createContext({ messages: null });
  new Script(`messages = ${match[1]}`).runInContext(context);
  return context.messages;
}

class FakeBroadcastChannel {
  static instances = [];

  constructor(name) {
    this.name = name;
    this.messages = [];
    this.onmessage = null;
    FakeBroadcastChannel.instances.push(this);
  }

  postMessage(message) {
    this.messages.push(message);
  }
}

function createMainHarness(
  nodeResponder,
  readPreferences = async () => ({ ok: true, json: async () => ({}) }),
  previewResponder = async () => ({ ok: true }),
) {
  FakeBroadcastChannel.instances.length = 0;
  const nodeRequests = [];
  const previewRequests = [];
  const pickRequests = [];
  const sentMessages = [];
  let handler;
  let resolveToolResult;

  const cindy = {
    node: {
      request: async (request) => {
        nodeRequests.push(request);
        return nodeResponder(request);
      },
    },
    preview: async (request) => {
      previewRequests.push(request);
      return previewResponder(request);
    },
    pick: async (request) => {
      pickRequests.push(request);
      return { ok: true, path: '/tmp/maker-projects' };
    },
    onHostMessage(nextHandler) {
      handler = nextHandler;
    },
    async send(message) {
      sentMessages.push(message);
      if (message.type === 'tool-result' && resolveToolResult) {
        const resolve = resolveToolResult;
        resolveToolResult = null;
        resolve(message);
      }
    },
  };

  new Script(mainSource, { filename: 'taptap-maker/main.js' }).runInContext(
    createContext({
      BroadcastChannel: FakeBroadcastChannel,
      URL,
      cindy,
      fetch: readPreferences,
      AbortController,
      setTimeout: (callback, delay) => delay === 2000 ? setTimeout(callback, delay) : 1,
      clearTimeout,
    }),
  );
  assert.equal(typeof handler, 'function');

  return {
    nodeRequests,
    previewRequests,
    pickRequests,
    sentMessages,
    settingsChannel: FakeBroadcastChannel.instances[0],
    call(tool, args = {}) {
      return new Promise((resolve) => {
        resolveToolResult = resolve;
        handler({
          type: 'tool-call',
          tool,
          callId: `call-${tool}`,
          args,
        });
      });
    },
  };
}

const imageToolNames = ['generate_image', 'batch_generate_images', 'edit_image'];
const videoToolNames = ['create_video_task'];
const audioToolNames = ['text_to_music', 'text_to_sound_effect', 'batch_sound_effects',
  'text_to_dialogue', 'audition_voices_for_character', 'confirm_character_voice'];
const mediaGroups = [
  { key: 'makerImageEnabled', label: '生图', names: imageToolNames },
  { key: 'makerVideoEnabled', label: '生视频', names: videoToolNames },
  { key: 'makerAudioEnabled', label: '生音频', names: audioToolNames },
];
const imageSessionContext = { workdir_is_local: true, workdir: '/tmp/maker-image-test' };

function imageNodeResponder(request) {
  return {
    ok: true,
    result: request.method === 'cindy/tools-list'
      ? { tools: [...imageToolNames, ...videoToolNames, ...audioToolNames, 'query_video_task']
        .map((name) => ({ name })) }
      : { content: [{ type: 'text', text: 'unchanged runtime result' }] },
  };
}

function callImage(harness, name = 'generate_image') {
  return harness.call('maker_call_tool', {
    name, args: { prompt: 'example image' }, session_context: imageSessionContext,
  });
}

test('所有动态工具共用 120 秒请求窗口并保留独立进度 token', async () => {
  const harness = createMainHarness(imageNodeResponder);
  for (const name of [...imageToolNames, ...videoToolNames, ...audioToolNames, 'query_video_task']) {
    assert.equal((await callImage(harness, name)).ok, true);
  }
  const calls = harness.nodeRequests.filter((request) => request.method === 'tools/call');
  assert.equal(new Set(calls.map((request) => request.params._meta.progressToken)).size, calls.length);
  for (const request of harness.nodeRequests) {
    assert.equal(request.timeoutMs, 120_000);
    if (request.method === 'tools/call') assert.equal(request.maxTotalMs, 900_000);
  }
});

test('Runtime 转发远端进度以续期长请求，不生成假心跳', async () => {
  const sent = [];
  const context = createContext({});
  new Script(makerBundleFunction('createRemoteProxyProgressHandler') + '\n'
    + makerBundleFunction('createRemoteProxyCallToolOptions')).runInContext(context);
  const extra = { sendNotification: async (value) => { sent.push(value); } };
  const options = context.createRemoteProxyCallToolOptions('request-a', extra);
  assert.equal(options.resetTimeoutOnProgress, true);
  assert.ok(options.timeout > 120_000);
  assert.equal(sent.length, 0);
  options.onprogress({ progress: 1, total: 2, message: 'Rendering' });
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [{
    method: 'notifications/progress',
    params: { progressToken: 'request-a', progress: 1, total: 2, message: 'Rendering' },
  }]);
  context.createRemoteProxyCallToolOptions(undefined, extra).onprogress({ progress: 2 });
  assert.equal(sent.length, 1, 'missing caller token must not broadcast progress');
  const disconnected = context.createRemoteProxyCallToolOptions('request-b', {
    sendNotification: async () => { throw new Error('closed'); },
  });
  disconnected.onprogress({ progress: 2 });
  await new Promise((resolve) => setImmediate(resolve));
});

test('生图默认开启或显式开启时保持原请求和结果', async () => {
  for (const preferences of [{}, { makerImageEnabled: true }]) {
    for (const name of imageToolNames) {
      const harness = createMainHarness(imageNodeResponder, async () => ({
        ok: true, json: async () => preferences,
      }));
      const result = await callImage(harness, name);
      assert.equal(result.ok, true);
      assert.equal(result.result.content[0].text, 'unchanged runtime result');
      const calls = harness.nodeRequests.filter((request) => request.method === 'tools/call');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].params.name, name);
      assert.deepEqual(JSON.parse(JSON.stringify(calls[0].params.arguments)), {
        prompt: 'example image', target_dir: imageSessionContext.workdir,
      });
    }
  }
});

test('关闭后单张、批量和改图均不发送，精确返回简短提示且不修改工具列表', async () => {
  for (const name of imageToolNames) {
    const harness = createMainHarness(imageNodeResponder, async () => ({
      ok: true, json: async () => ({ makerImageEnabled: false }),
    }));
    const listed = await harness.call('maker_list_tools', { session_context: imageSessionContext });
    assert.ok(listed.result.tools.some((tool) => tool.name === name));
    const result = await callImage(harness, name);
    assert.equal(result.ok, false);
    assert.equal(result.message, 'maker 生图被禁用，请使用其他生图工具');
    assert.equal(result.execution_state, 'not_executed');
    assert.equal(result.structuredContent.execution_state, 'not_executed');
    assert.equal(harness.nodeRequests.filter((request) => request.method === 'tools/call').length, 0);
  }
});

test('同一插件实例关闭和重新开启立即影响后续生图', async () => {
  const preferences = {};
  const harness = createMainHarness(imageNodeResponder, async () => ({
    ok: true, json: async () => preferences,
  }));
  assert.equal((await callImage(harness)).ok, true);
  preferences.makerImageEnabled = false;
  assert.equal((await callImage(harness)).ok, false);
  assert.equal((await callImage(harness)).ok, false);
  preferences.makerImageEnabled = true;
  assert.equal((await callImage(harness)).ok, true);
  assert.equal(harness.nodeRequests.filter((request) => request.method === 'tools/call').length, 2);
});

test('读取失败和损坏的生图设置不放行，非生图调用不读取设置', async () => {
  for (const readPreferences of [
    async () => { throw new Error('read failed'); },
    async () => ({ ok: false }),
    async () => ({ ok: true, json: async () => { throw new Error('invalid JSON'); } }),
    ...[null, [], { makerImageEnabled: 'false' }, { makerImageEnabled: null }].map(
      (value) => async () => ({ ok: true, json: async () => value }),
    ),
  ]) {
    let reads = 0;
    const harness = createMainHarness(imageNodeResponder, async () => {
      reads += 1;
      return readPreferences();
    });
    const result = await callImage(harness);
    assert.equal(result.ok, false);
    assert.match(result.message, /设置读取失败.*未发送/);
    assert.equal(result.execution_state, 'not_executed');
    assert.equal(result.structuredContent.execution_state, 'not_executed');
    assert.equal(harness.nodeRequests.filter((request) => request.method === 'tools/call').length, 0);
    assert.equal((await callImage(harness, 'query_video_task')).ok, true);
    assert.equal((await harness.call('maker_status', { session_context: imageSessionContext })).ok, true);
    assert.equal((await harness.call('maker_build', { session_context: imageSessionContext })).ok, true);
    assert.equal(reads, 1);
  }
});

test('身份恢复期间关闭开关会阻止再次发送生图', async () => {
  let enabled = true;
  const harness = createMainHarness(async (request) => {
    if (request.method === 'cindy/tools-list') return imageNodeResponder(request);
    if (request.params.name === 'generate_test_qrcode') {
      enabled = false;
      return { ok: true, result: { content: [{ type: 'text', text: 'created' }] } };
    }
    return {
      ok: true,
      result: {
        isError: true,
        structuredContent: { status: 'missing_taptap_identity', execution_state: 'not_executed' },
        content: [{ type: 'text', text: 'missing_taptap_identity: call generate_test_qrcode' }],
      },
    };
  }, async () => ({ ok: true, json: async () => ({ makerImageEnabled: enabled }) }));
  const result = await callImage(harness);
  assert.equal(result.ok, false);
  assert.equal(result.message, 'maker 生图被禁用，请使用其他生图工具');
  assert.deepEqual(harness.nodeRequests.filter((request) => request.method === 'tools/call')
    .map((request) => request.params.name), ['generate_image', 'generate_test_qrcode']);
});

function imageSettingsHarness(readPreferences, writePreferences = async () => ({ ok: true })) {
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      disabled: ['maker-preview-enabled', 'maker-image-enabled', 'maker-video-enabled', 'maker-audio-enabled'].includes(id),
      checked: false, value: '', textContent: '',
      listeners: {},
      addEventListener(event, listener) { this.listeners[event] = listener; },
      querySelectorAll() { return []; },
      replaceChildren() {}, append() {}, setAttribute() {},
    });
    return elements.get(id);
  }
  const context = createContext({
    document: {
      getElementById: element, documentElement: {}, querySelectorAll: () => [],
      createElement: () => element('temporary'),
    },
    BroadcastChannel: class { addEventListener() {} removeEventListener() {} postMessage() {} },
    AbortController,
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
    async fetch(url, options) {
      if (url === '/app-context') return { ok: true, json: async () => ({ context: { locale: 'zh-CN' } }) };
      if (url === '/kv') return options?.method === 'PUT'
        ? writePreferences(JSON.parse(options.body)) : readPreferences();
      if (url === '/wake') return { ok: true };
      throw new Error('Unexpected URL: ' + url);
    },
  });
  new Script(settingsSource).runInContext(context);
  return {
    toggle: element('maker-image-enabled'), video: element('maker-video-enabled'),
    audio: element('maker-audio-enabled'), preview: element('maker-preview-enabled'),
    message: element('media-message'),
  };
}

test('各类默认开启且独立拦截；视频查询始终保留', async () => {
  for (const group of mediaGroups) {
    const preferences = {};
    const harness = createMainHarness(imageNodeResponder, async () => ({
      ok: true, json: async () => preferences,
    }));
    for (const name of group.names) assert.equal((await callImage(harness, name)).ok, true);
    preferences[group.key] = false;
    const before = harness.nodeRequests.filter((request) => request.method === 'tools/call').length;
    for (const name of group.names) {
      const result = await callImage(harness, name);
      assert.equal(result.ok, false);
      assert.equal(result.message, 'maker ' + group.label + '被禁用，请使用其他' + group.label + '工具');
      assert.equal(result.structuredContent.execution_state, 'not_executed');
    }
    assert.equal(harness.nodeRequests.filter((request) => request.method === 'tools/call').length, before);
    for (const other of mediaGroups.filter((other) => other !== group)) {
      assert.equal((await callImage(harness, other.names[0])).ok, true);
    }
    assert.equal((await callImage(harness, 'query_video_task')).ok, true);
    preferences[group.key] = true;
    for (const name of group.names) assert.equal((await callImage(harness, name)).ok, true);
  }
});

test('视频和音频设置异常不发送请求，且不影响其它类别', async () => {
  for (const group of mediaGroups.slice(1)) {
    for (const preferences of [null, { [group.key]: 'false' }]) {
      const harness = createMainHarness(imageNodeResponder, async () => ({
        ok: true, json: async () => preferences,
      }));
      for (const name of group.names) {
        const result = await callImage(harness, name);
        assert.equal(result.ok, false);
        assert.match(result.message, /设置读取失败.*未发送/);
      }
      assert.equal(harness.nodeRequests.filter((request) => request.method === 'tools/call').length, 0);
      assert.equal((await callImage(harness, 'query_video_task')).ok, true);
      if (preferences) assert.equal((await callImage(harness)).ok, true);
    }
  }
});

test('身份恢复期间关闭视频或音频，重试仍会被拦截', async () => {
  for (const group of mediaGroups.slice(1)) {
    let enabled = true;
    const harness = createMainHarness(async (request) => {
      if (request.method === 'cindy/tools-list') return imageNodeResponder(request);
      if (request.params.name === 'generate_test_qrcode') {
        enabled = false;
        return { ok: true, result: { content: [{ type: 'text', text: 'created' }] } };
      }
      return {
        ok: true,
        result: {
          isError: true,
          structuredContent: { status: 'missing_taptap_identity', execution_state: 'not_executed' },
          content: [{ type: 'text', text: 'missing_taptap_identity: call generate_test_qrcode' }],
        },
      };
    }, async () => ({ ok: true, json: async () => ({ [group.key]: enabled }) }));
    const result = await callImage(harness, group.names[0]);
    assert.equal(result.ok, false);
    assert.equal(result.message, 'maker ' + group.label + '被禁用，请使用其他' + group.label + '工具');
    assert.deepEqual(harness.nodeRequests.filter((request) => request.method === 'tools/call')
      .map((request) => request.params.name), [group.names[0], 'generate_test_qrcode']);
  }
});

test('保留原生图设置，新开关默认开启；保存互斥且只更新被点击的类别', async () => {
  let preferences = { makerImageEnabled: false, unrelated: 'preserve' };
  let resolveWrite;
  let writes = 0;
  const read = async () => ({ ok: true, json: async () => ({ ...preferences }) });
  const harness = imageSettingsHarness(read, async (next) => {
    writes += 1;
    if (writes === 1) await new Promise((resolve) => { resolveWrite = resolve; });
    preferences = next;
    return { ok: true };
  });
  await new Promise(setImmediate);
  assert.equal(harness.toggle.checked, false);
  assert.equal(harness.video.checked, true);
  assert.equal(harness.audio.checked, true);
  harness.video.checked = false;
  const pendingSave = harness.video.listeners.change();
  await new Promise(setImmediate);
  for (const control of [harness.toggle, harness.video, harness.audio]) assert.equal(control.disabled, true);
  await harness.audio.listeners.change();
  assert.equal(writes, 1);
  resolveWrite();
  await pendingSave;
  assert.deepEqual(preferences, { makerImageEnabled: false, makerVideoEnabled: false, unrelated: 'preserve' });
  harness.audio.checked = false;
  await harness.audio.listeners.change();
  assert.equal(preferences.makerAudioEnabled, false);
  assert.equal(preferences.makerVideoEnabled, false);
  const reopened = imageSettingsHarness(read);
  await new Promise(setImmediate);
  for (const control of [reopened.toggle, reopened.video, reopened.audio]) {
    assert.equal(control.checked, false);
    assert.equal(control.disabled, false);
  }
});

test('视频音频保存失败恢复原显示并保持三个开关禁用，提示重新核对', async () => {
  for (const name of ['video', 'audio']) {
    const harness = imageSettingsHarness(
      async () => ({ ok: true, json: async () => ({}) }), async () => ({ ok: false }),
    );
    await new Promise(setImmediate);
    harness[name].checked = false;
    await harness[name].listeners.change();
    assert.equal(harness[name].checked, true);
    for (const control of [harness.toggle, harness.video, harness.audio]) assert.equal(control.disabled, true);
    assert.match(harness.message.textContent, /未能确认保存结果/);
  }
});

test('设置加载期间禁用，默认开启；点击保存保留其它偏好并可重新加载', async () => {
  let resolveRead;
  let preferences = { unrelated: 'preserve' };
  let writes = 0;
  const pending = new Promise((resolve) => { resolveRead = resolve; });
  let firstRead = true;
  const read = async () => {
    if (firstRead) { firstRead = false; await pending; }
    return { ok: true, json: async () => preferences };
  };
  const harness = imageSettingsHarness(read, async (value) => {
    writes += 1;
    preferences = value;
    return { ok: true };
  });
  assert.equal(harness.toggle.disabled, true);
  resolveRead();
  await new Promise(setImmediate);
  assert.equal(harness.toggle.checked, true);
  assert.equal(harness.toggle.disabled, false);
  harness.toggle.checked = false;
  const saving = harness.toggle.listeners.change();
  assert.equal(harness.toggle.disabled, true);
  await harness.toggle.listeners.change();
  await saving;
  assert.equal(writes, 1);
  assert.deepEqual(preferences, { unrelated: 'preserve', makerImageEnabled: false });
  assert.equal(harness.message.textContent, '已保存');
  const reopened = imageSettingsHarness(read);
  await new Promise(setImmediate);
  assert.equal(reopened.toggle.checked, false);
  assert.equal(reopened.toggle.disabled, false);
});

test('预览开关默认开启，保存只更新自己的键并保留其它偏好', async () => {
  assert.match(settingsHtml, /id="maker-preview-enabled" type="checkbox" role="switch" disabled/);
  let preferences = { makerImageEnabled: false, unrelated: 'preserve' };
  const read = async () => ({ ok: true, json: async () => ({ ...preferences }) });
  const harness = imageSettingsHarness(read, async (next) => {
    preferences = next;
    return { ok: true };
  });
  assert.equal(harness.preview.disabled, true);
  await new Promise(setImmediate);
  assert.equal(harness.preview.checked, true);
  assert.equal(harness.preview.disabled, false);
  harness.preview.checked = false;
  await harness.preview.listeners.change();
  assert.deepEqual(preferences, { makerImageEnabled: false, unrelated: 'preserve', makerPreviewEnabled: false });
  assert.equal(harness.message.textContent, '已保存');
  const reopened = imageSettingsHarness(read);
  await new Promise(setImmediate);
  assert.equal(reopened.preview.checked, false);
  assert.equal(reopened.preview.disabled, false);
  assert.equal(reopened.toggle.checked, false);
  assert.equal(reopened.video.checked, true);
});

test('预览开关保存失败恢复原显示并要求重新核对', async () => {
  const harness = imageSettingsHarness(
    async () => ({ ok: true, json: async () => ({}) }), async () => ({ ok: false }),
  );
  await new Promise(setImmediate);
  harness.preview.checked = false;
  await harness.preview.listeners.change();
  assert.equal(harness.preview.checked, true);
  assert.equal(harness.preview.disabled, true);
  assert.match(harness.message.textContent, /未能确认保存结果/);
});

test('预览开关的设置页文案和工具说明覆盖四种语言', () => {
  const messages = readSettingsMessages();
  for (const locale of ['en', 'zh-CN', 'ja', 'ko']) {
    assert.ok(messages[locale].previewEnabled, `${locale} previewEnabled`);
    assert.ok(messages[locale].previewHint, `${locale} previewHint`);
  }
  const buildDescription = (source) => source.tools.find((tool) => tool.name === 'maker_build').description;
  assert.match(buildDescription(manifest), /设置中关闭/);
  const disabledHints = {
    en: /turns this off in plugin settings/,
    'zh-CN': /设置中关闭/,
    ja: /設定でオフ/,
    ko: /설정에서 끄면/,
  };
  for (const [locale, hint] of Object.entries(disabledHints)) {
    const localized = JSON.parse(readFileSync(new URL(`locales/${locale}.json`, pluginRoot), 'utf8'));
    assert.match(localized.tools.maker_build.description, hint, `${locale} maker_build description`);
  }
  assert.match(manualMd, /preview\.skipped/);
});

test('设置加载失败保持禁用；保存失败不显示已保存并要求核对', async () => {
  const failed = imageSettingsHarness(async () => ({ ok: false }));
  await new Promise(setImmediate);
  assert.equal(failed.toggle.disabled, true);
  assert.match(failed.message.textContent, /加载失败/);
  for (const write of [async () => ({ ok: false }), async () => { throw new Error('response lost'); }]) {
    const harness = imageSettingsHarness(
      async () => ({ ok: true, json: async () => ({ makerImageEnabled: false }) }), write,
    );
    await new Promise(setImmediate);
    harness.toggle.checked = true;
    await harness.toggle.listeners.change();
    assert.equal(harness.toggle.checked, false);
    assert.equal(harness.toggle.disabled, true);
    assert.match(harness.message.textContent, /未能确认保存结果/);
  }
});

function fakeChildHandle() {
  const events = new EventEmitter();
  return {
    pid: 123,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: () => true,
    on: events.on.bind(events),
    once: events.once.bind(events),
    off: events.off.bind(events),
    emit: events.emit.bind(events),
  };
}

function loadAccountInternals(nodeApi) {
  const readline = {
    createInterface() {
      return { on() {} };
    },
  };
  const context = createContext({
    __CINDY_NODE__: nodeApi,
    Buffer,
    clearInterval,
    clearTimeout,
    process,
    require(id) {
      if (id === 'node:readline') return readline;
      if (id === './child-process-adapter.cjs') return adapter;
      return requireFromTest(id);
    },
    setInterval,
    setTimeout,
  });
  new Script(
    `${accountSource}\nglobalThis.__accountInternals = { ensureTargetAvailable, projectDirectoryName, projectSyncFailure, patSaveFailure, executeAction, runMaker, parseJsonOutput };`,
    { filename: 'taptap-maker/node/account.cjs' },
  ).runInContext(context);
  return context.__accountInternals;
}

test('large validation reports retain archive evidence without exceeding the Host RPC line limit', async t => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'cindy-validation-report-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  childProcess.execFileSync('git', ['init', '-q', root]);
  await writeFile(path.join(root, '.gitignore'), '.maker/validation-evidence/\n');
  const archive = path.join(root, '.maker/validation-evidence/test-run');
  await mkdir(archive, { recursive: true });
  const report = { result: 'FAIL', test_result: 'FAILED', frames_completed: 60,
    summary: { lua_errors: 1, resource_errors: 0, engine_errors: 0, total_errors: 1 },
    errors: ['x'.repeat(3 * 1024 * 1024)] };
  const original = { ok: true, result: 'COMPLETED', report, archive_directory: archive };
  await writeFile(path.join(archive, 'result.json'), JSON.stringify(original));
  await writeFile(path.join(archive, 'validate.json'), JSON.stringify(report));
  const { runMaker, parseJsonOutput } = loadAccountInternals({
    async spawnEntry(entry, args) {
      assert.equal(entry, 'node/maker-child.cjs');
      const child = fakeChildHandle();
      setImmediate(() => child.stdout.write(JSON.stringify(args[1] === 'status'
        ? { protocol_version: 1, ok: true, state: 'stopped', process_alive: false } : original)));
      return child;
    },
  });
  const result = await validationModule.runLocalValidation({ workdir: root }, runMaker, parseJsonOutput);
  assert.equal(result.execution_state, 'executed');
  assert.equal(result.validation.result, 'COMPLETED');
  assert.equal(result.validation.report.result, 'FAIL');
  assert.equal(result.validation.report.test_result, 'FAILED');
  assert.deepEqual(result.validation.report.summary, report.summary);
  assert.equal(result.validation.summary_only, true);
  assert.equal(result.full_result_file, '.maker/validation-evidence/test-run/result.json');
  assert.deepEqual(JSON.parse(readFileSync(path.join(root, result.full_result_file), 'utf8')), original);
  const rpc = { jsonrpc: '2.0', id: 1, result: {
    content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result,
  } };
  assert.ok(Buffer.byteLength(JSON.stringify(rpc)) < 1024 * 1024);
});

test('account commands retain their existing output limit', async () => {
  const { runMaker } = loadAccountInternals({
    async spawnEntry() {
      const child = fakeChildHandle();
      setImmediate(() => child.stdout.write('x'.repeat(2 * 1024 * 1024 + 1)));
      return child;
    },
  });
  await assert.rejects(runMaker(['apps', '--json']), /stdout 输出超限/);
});

test('manifest、手动安装策略和官方 Runtime 版本保持一致', () => {
  assert.equal(manifest.id, 'taptap-maker');
  assert.equal(manifest.author, 'Cindy');
  assert.equal(manifest.version, '2.1.37');
  assert.equal(manifest.minCindyVersion, '0.1.64');
  assert.match(
    manifest.tools.find((tool) => tool.name === 'maker_build').description,
    /user_facing_markdown/,
  );
  assert.match(
    manifest.tools.find((tool) => tool.name === 'maker_ads_guide').description,
    /不会修改项目/,
  );
  assert.doesNotMatch(
    manifest.tools.find((tool) => tool.name === 'maker_call_tool').description,
    /素材能力优先使用 Maker/,
  );
  assert.equal(manifest.schemaVersion, 3);
  assert.equal(manifest.slots, undefined);
  assert.equal(manifest.sessionContext, true);
  assert.equal(manifest.pick, true);
  assert.deepEqual(manifest.card, { externalLinks: true });
  assert.ok(manifest.node);
  assert.ok(manifest.preview);
  assert.equal(manifest.skill, undefined);
  assert.equal(existsSync(new URL('skills/taptap-maker/SKILL.md', pluginRoot)), false);
  assert.deepEqual(manifest.manual, {
    items: [{
      dir: 'manual/taptap-maker',
      name: 'taptap-maker',
      description: 'TapTap Maker 游戏项目的账号连接、初始化、构建预览、动态工具调用与失败恢复流程。',
    }],
  });
  assert.equal(manifest.command, 'taptap-maker');
  assert.match(manualMd, /^# TapTap Maker 工作流/);
  assert.match(manualMd, /ghost_info\(\{ ghost_id: "taptap-maker" \}\)/);
  assert.match(manualMd, /ghost_call\(\{ ghost_id: "taptap-maker", tool: "maker_list_tools"/);
  assert.match(manualMd, /ghost_call\(\{ ghost_id: "taptap-maker", tool: "maker_call_tool"/);
  assert.match(manualMd, /maker_ads_guide/);
  assert.match(manualMd, /INSUFFICIENT_BALANCE/);
  assert.match(manualMd, /os\.clock\(\)/);
  assert.deepEqual(manifest.card, { externalLinks: true });
  assert.deepEqual(manifest.node.entries, ['node/account.cjs', 'node/maker-child.cjs']);
  assert.equal(manifest.node.childSpawn, true);
  assert.deepEqual(manifest.preview.hosts, ['maker.taptap.cn', '127.0.0.1']);
  const consoleTool = manifest.tools.find((tool) => tool.name === 'maker_console');
  assert.ok(consoleTool);
  assert.match(consoleTool.description, /不自动构建、提交或安装游戏运行环境/);
  assert.deepEqual(provisioning.ghosts['taptap-maker'], { audience: { emails: [] } });
  assert.equal(vendorPackage.name, '@taptap/maker');
  assert.equal(vendorPackage.version, '0.0.48');
  assert.match(makerMcpSource, /TAPTAP_MAKER_DISTRIBUTION = 'cindy_plugin'/);
  assert.match(makerChildSource, /TAPTAP_MAKER_DISTRIBUTION = 'cindy_plugin'/);
  const statusTool = manifest.tools.find((tool) => tool.name === 'maker_status');
  assert.match(statusTool.parameters.properties.detail.description, /完整诊断/);
  assert.match(statusTool.description, /\/tracking/);
  assert.doesNotMatch(
    Object.values(statusTool.parameters.properties).map(({ description }) => description).join('\n'),
    /仅检查本地状态|本地只读/,
  );
  const localizedStatusTools = Object.fromEntries(
    ['zh-CN', 'en', 'ja', 'ko'].map((locale) => [
      locale,
      JSON.parse(readFileSync(new URL(`locales/${locale}.json`, pluginRoot), 'utf8'))
        .tools.maker_status,
    ]),
  );
  const staleStatusClaims = {
    'zh-CN': /仅检查本地状态|本地只读/,
    en: /local-only|local, read-only/,
    ja: /ローカル状態のみ|ローカル読み取り専用/,
    ko: /로컬 상태만|로컬 읽기 전용/,
  };
  for (const [locale, localizedStatusTool] of Object.entries(localizedStatusTools)) {
    assert.match(localizedStatusTool.description, /\/tracking/);
    assert.doesNotMatch(
      Object.values(localizedStatusTool.parameters)
        .map(({ description }) => description)
        .join('\n'),
      staleStatusClaims[locale],
    );
  }
  const listTools = manifest.tools.find((tool) => tool.name === 'maker_list_tools');
  assert.match(listTools.description, /固定发布/);
  assert.match(listTools.description, /不是当前工作区的实时可用性探测/);
  assert.match(manualMd, /固定发布的工具目录与参数 schema 快照/);
  const callTool = manifest.tools.find((tool) => tool.name === 'maker_call_tool');
  assert.match(callTool.description, /execution_state 未提供或明确为 not_executed/);
  assert.match(callTool.description, /executed 或 unknown 时不自动重试/);
  assert.match(manualMd, /execution_state` 未提供或明确为 `not_executed`/);
  assert.match(manualMd, /`executed` 或 `unknown` 时不自动重试/);

  const localizedCallToolDescriptions = Object.fromEntries(
    ['zh-CN', 'en', 'ja', 'ko'].map((locale) => [
      locale,
      JSON.parse(readFileSync(new URL(`locales/${locale}.json`, pluginRoot), 'utf8'))
        .tools.maker_call_tool.description,
    ]),
  );
  assert.match(
    localizedCallToolDescriptions['zh-CN'],
    /execution_state 未提供或明确为 not_executed.*executed 或 unknown 时不自动重试/,
  );
  assert.match(
    localizedCallToolDescriptions.en,
    /execution_state is absent or explicitly not_executed.*does not retry executed or unknown/,
  );
  assert.match(
    localizedCallToolDescriptions.ja,
    /execution_state が未指定または明示的に not_executed.*executed または unknown は再試行しません/,
  );
  assert.match(
    localizedCallToolDescriptions.ko,
    /execution_state가 없거나 명시적으로 not_executed.*executed 또는 unknown은 재시도하지 않습니다/,
  );
});

test('maker_validate uses only the trusted current workspace and fixed action', async () => {
  const harness = createMainHarness(async () => ({ ok: true, result: { structuredContent: {
    ok: true, execution_state: 'executed', validation: { result: 'COMPLETED', report: { result: 'FAIL' } },
  } } }));
  const result = await harness.call('maker_validate', { frames: 60, action: 'init', workdir: '/other',
    session_context: imageSessionContext });
  assert.equal(result.result.validation.report.result, 'FAIL');
  const request = harness.nodeRequests[0];
  assert.equal(request.entry, 'node/account.cjs');
  assert.equal(request.params.arguments.action, 'local_validate');
  assert.equal(request.params.arguments.workdir, imageSessionContext.workdir);
  assert.equal(request.params.arguments.frames, 60);
});

test('maker_validate refuses readonly sessions before spawning a worker', async () => {
  const harness = createMainHarness(async () => { throw new Error('must not dispatch'); });
  const result = await harness.call('maker_validate', {
    session_context: { ...imageSessionContext, workdir_is_read_only: true },
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /只读/);
  assert.equal(harness.nodeRequests.length, 0);
});

test('官方 Runtime 保留远端错误结果的 executed 执行态', () => {
  const functionSource = makerBundleFunction('normalizeRemoteProxyExecutionState');
  const context = createContext({ normalized: null });
  new Script(
    `${functionSource}; normalized = normalizeRemoteProxyExecutionState('executed');`,
  ).runInContext(context);
  assert.equal(context.normalized, 'executed');
});

test('Runtime 错误包装保留执行三态并禁止自动重试', () => {
  const names = ['normalizeRemoteProxyExecutionState', 'getRemoteProxyExecutionState',
    'isTextContent', 'parseJsonObject', 'addRemoteProxyErrorExecutionState'];
  const functions = names.map(makerBundleFunction);
  const context = createContext({ isRecord2: (value) => value !== null && typeof value === 'object' });
  new Script(functions.join('\n')).runInContext(context);
  for (const state of ['not_executed', 'executed', 'unknown']) {
    for (const input of [
      { isError: true, structuredContent: { execution_state: state } },
      { isError: true, execution_state: state },
      { isError: true, content: [{ type: 'text', text: JSON.stringify({ execution_state: state }) }] },
    ]) {
      const output = context.addRemoteProxyErrorExecutionState(input);
      assert.equal(output.structuredContent.execution_state, state);
      assert.equal(output.structuredContent.automatic_retry, false);
    }
  }
  const missing = context.addRemoteProxyErrorExecutionState({ isError: true });
  assert.equal(missing.structuredContent.execution_state, 'unknown');
  assert.equal(missing.structuredContent.automatic_retry, false);
  for (const state of ['unknown', 'not_executed']) {
    const conflict = context.addRemoteProxyErrorExecutionState({
      isError: true, execution_state: 'executed', structuredContent: { execution_state: state },
    });
    assert.equal(conflict.structuredContent.execution_state, 'unknown');
    assert.equal(conflict.structuredContent.automatic_retry, false);
  }
});

test('Runtime MAC 失效只重试明确未执行的请求一次', async () => {
  const names = ['callRemoteProxyTool', 'normalizeRemoteProxyExecutionState',
    'getRemoteProxyExecutionState', 'isTextContent', 'parseJsonObject', 'remoteProxyFailureState'];
  const source = names.map(makerBundleFunction).join('\n');
  class RemoteProxyToolCallError extends Error {
    constructor(name, state, error) {
      super(error.message);
      this.executionState = state;
    }
  }
  for (const scenario of ['executed', 'unknown', undefined, 'not_executed', 'disconnect', 'pre_dispatch']) {
    let calls = 0;
    let refreshes = 0;
    const context = createContext({
      RemoteProxyToolCallError, McpError: class extends Error {}, ErrorCode: { InvalidRequest: -32600 },
      MAKER_REMOTE_PROXY_EXPOSED_TOOL_NAMES: [], MAKER_TOOL_CALL_TIMEOUT_MS: 1000,
      createRemoteProxyContext: () => ({ projectRoot: '/example-project' }),
      prepareRemoteProxyToolArgsAsync: async ({ args }) => args,
      materializeRemoteProxyToolAssets: async ({ result }) => result,
      isRecord2: (value) => value !== null && typeof value === 'object',
      isMakerMacExpiredFailure: () => true,
      getMakerEnvironment: () => 'production',
      requestTapAuthWithPat: async () => { refreshes += 1; },
    });
    new Script(source).runInContext(context);
    const operation = context.callRemoteProxyTool({
      targetDir: '/example-project', name: 'confirm_character_voice', args: {},
      manager: { callTool: async (_proxy, _request, _options, dispatched) => {
        calls += 1;
        if (scenario !== 'pre_dispatch') dispatched();
        if (scenario === 'disconnect' || scenario === 'pre_dispatch') throw new Error('授权已失效');
        return { isError: true, execution_state: scenario };
      } },
    });
    if (scenario === 'disconnect' || scenario === 'pre_dispatch') {
      await assert.rejects(operation, (error) => error.executionState ===
        (scenario === 'disconnect' ? 'unknown' : 'not_executed'));
    } else {
      await operation;
    }
    const retry = scenario === 'not_executed' || scenario === 'pre_dispatch';
    assert.equal(calls, retry ? 2 : 1, String(scenario));
    assert.equal(refreshes, retry ? 1 : 0, String(scenario));
  }
});

test('Runtime 账号检查仅在明确 BLACKLISTED 时阻止访问', async () => {
  const source = makerBundleFunction('resolveMakerMcpAccessState');
  for (const code of [undefined, 'BLACKLISTED', 'UNAUTHORIZED', 'NETWORK_ERROR']) {
    const context = createContext({
      MAKER_MCP_BLACKLISTED_MESSAGE: 'Maker account restricted',
      requestTapAuthWithPat: async () => {
        if (code) throw Object.assign(new Error('example failure'), { responseCode: code });
      },
    });
    new Script(source).runInContext(context);
    const result = await context.resolveMakerMcpAccessState('prod');
    assert.equal(result.blocked, code === 'BLACKLISTED');
    if (result.blocked) assert.equal(result.message, 'Maker account restricted');
  }
});

test('Runtime 不缓存黑名单访问状态，调用入口按请求重新检查', () => {
  const source = vendorMakerSource;
  assert.doesNotMatch(source, /const accessStatePromise = resolveMakerMcpAccessState/);
  assert.ok((source.match(/await resolveMakerMcpAccessState\(getMakerEnvironment\(\)\)/g) || []).length >= 3);
});

test('Runtime user-skills pull 拒绝写入根路径中的符号链接', () => {
  const match = vendorMakerSource.match(/function assertSafeUserSkillRoots\([^]*?\n\}/);
  assert.ok(match);
  const calls = [];
  const context = createContext({
    [match[0].match(/current = (path\d*)\.join/)[1]]: { join: (...parts) => parts.join('/') },
    [match[0].match(/(pathExists\d*)\(current\)/)[1]]: (value) => value.endsWith('/.codex'),
    [match[0].match(/(fs\d*)\.lstatSync/)[1]]: { lstatSync: () => ({ isSymbolicLink: () => true }) },
  });
  new Script(match[0]).runInContext(context);
  assert.throws(() => context.assertSafeUserSkillRoots('/example-project'), /符号链接/);
});

test('Runtime BLACKLISTED 列表短路和调用拦截均将未执行状态传给插件最终结果', async () => {
  function blockedBranch(schema, endMarker) {
    const server = makerBundleFunction('startMakerMcpServer');
    const start = server.indexOf('server.setRequestHandler(' + schema);
    assert.ok(start >= 0);
    const blockStart = server.indexOf('if(accessState.blocked)', start);
    const blockEnd = server.indexOf(endMarker, blockStart);
    assert.ok(blockStart > start && blockEnd > blockStart);
    const context = createContext({
      tools: [{ name: 'maker_status_lite' }],
      accessState: { blocked: true, message: 'Maker account restricted' },
    });
    return new Script('(function () {' + server.slice(blockStart, blockEnd) + '})()')
      .runInContext(context);
  }
  const blockedList = blockedBranch('ListToolsRequestSchema', 'let contextPromise');
  const blockedCall = blockedBranch('CallToolRequestSchema', 'let startedAt');
  for (const name of ['create_video_task', 'confirm_character_voice']) {
    for (const listBlocked of [true, false]) {
      let restored = false;
      const harness = createMainHarness(async (request) => {
        if (restored) return imageNodeResponder(request);
        if (request.method === 'cindy/tools-list') {
          return listBlocked ? { ok: true, result: blockedList } : imageNodeResponder(request);
        }
        assert.equal(request.method, 'tools/call');
        return { ok: true, result: blockedCall };
      });
      const result = await callImage(harness, name);
      assert.equal(result.ok, true); // Host delivered a structured MCP error result.
      assert.equal(result.result.isError, true);
      assert.equal(result.result.structuredContent.execution_state, 'not_executed');
      assert.notEqual(result.result.structuredContent.automatic_retry, true);
      assert.equal(harness.nodeRequests.filter((req) => req.method === 'tools/call').length,
        listBlocked ? 0 : 1);
      assert.match(result.result.content[0].text, /restricted/);
      if (listBlocked) {
        assert.equal(result.result.structuredContent.code, 'BLACKLISTED');
        const listed = await harness.call('maker_list_tools', { session_context: imageSessionContext });
        assert.equal(listed.result.isError, true);
        assert.equal(listed.result.structuredContent.execution_state, 'not_executed');
        assert.match(listed.result.content[0].text, /restricted/);
      }
      restored = true;
      const recovered = await callImage(harness, name);
      assert.equal(recovered.ok, true);
      assert.equal(recovered.result.isError, undefined);
    }
  }
});

test('Runtime 落后时快进，覆盖冲突、非 main 或远端未知在提交前停止', async () => {
  const pushSource = makerBundleFunction('pushMakerProject');
  const failureSource = makerBundleFunction('getBlockingRemoteSyncFailure');
  for (const status of ['needs_pull', 'conflict', 'branch_not_allowed', 'remote_unavailable']) {
    const calls = [];
    const context = createContext({
      [pushSource.match(/requestedCwds*=s*(path\d*)\.resolve/)[1]]: { resolve: (value) => value },
      ensureGitAvailable() {},
      resolveUsableMakerGitWorkspace: (cwd) => ({ projectRoot: cwd }),
      loadProjectConfig: () => ({ project_id: 'example-project' }),
      ensureAuthenticatedOrigin: async () => {},
      inspectMakerRemoteSyncStatus: async () => ({
        status: status === 'conflict' ? 'needs_pull' : status,
        branch: 'main', remoteRef: 'origin/main', nextAction: 'Check remote state',
      }),
      gitStep: async (args) => {
        calls.push(Array.from(args));
        if (status === 'conflict') throw new Error('would be overwritten');
      },
      toMakerGitFailure: (error, stage) => ({ stage, stderr: error.message }),
      readAheadState: async () => ({}),
      readGit: async () => { calls.push(['status']); return ''; },
      currentBranch: async () => 'main',
      readUnpushedCommitState: async () => ({ hasUnpushedCommits: false }),
    });
    new Script(pushSource + '\n' + failureSource).runInContext(context);
    const result = await context.pushMakerProject({ cwd: '/example-project' });
    assert.equal(result.committed, false);
    assert.equal(result.pushed, false);
    if (status === 'needs_pull') {
      assert.deepEqual(calls, [['merge', '--ff-only', 'origin/main'], ['status']]);
      assert.equal(result.failure, undefined);
    } else if (status === 'conflict') {
      assert.deepEqual(calls, [['merge', '--ff-only', 'origin/main']]);
      assert.equal(result.failure.stage, 'pull');
      assert.match(result.failure.nextAction, /覆盖本地修改/);
    } else {
      assert.deepEqual(calls, []);
      assert.equal(result.failure.stage, 'remote_sync');
    }
  }
});

test('召回文案在四语言中限定 Maker 项目并排除泛 TapTap 和插件源码维护', () => {
  const recallBoundaries = {
    'zh-CN': [/仅用于明确的 TapTap Maker 游戏项目操作/, /仅提到 TapTap/, /源码维护时不适用/],
    en: [/Only for explicit TapTap Maker game-project work/, /Not for generic TapTap mentions/, /source-code maintenance/],
    ja: [/TapTap Maker のゲームプロジェクトに対する明示的な作業/, /TapTap への言及だけ/, /ソース保守には使用しません/],
    ko: [/TapTap Maker 게임 프로젝트의 명시적 작업/, /TapTap을 언급만 하거나/, /소스 코드 유지보수에는 사용하지 않습니다/],
  };
  for (const [locale, patterns] of Object.entries(recallBoundaries)) {
    const resource = JSON.parse(readFileSync(new URL(manifest.locales[locale], pluginRoot), 'utf8'));
    for (const pattern of patterns) assert.match(resource.whenToUse, pattern, locale);
    assert.ok(resource.whenToUse.length <= 300, locale);
    assert.doesNotMatch(resource.whenToUse, /INSUFFICIENT_BALANCE|ghost_call|Shell|npx/, locale);
    if (locale === 'zh-CN') assert.equal(manifest.whenToUse, resource.whenToUse);
  }
});

test('设置页跟随宿主四语言并以英文回退', () => {
  const messages = readSettingsMessages();
  const englishKeys = Object.keys(messages.en).sort();
  assert.deepEqual(Object.keys(messages).sort(), ['en', 'ja', 'ko', 'zh-CN']);
  for (const locale of ['zh-CN', 'ja', 'ko']) {
    assert.deepEqual(Object.keys(messages[locale]).sort(), englishKeys, locale);
  }
  assert.match(settingsHtml, /<html lang="en">/);
  assert.match(settingsHtml, /id="open-console"/);
  assert.match(settingsHtml, /<script src="\/settings\.js"><\/script>/);
  assert.match(settingsSource, /fetch\('\/app-context', \{ signal: controller\.signal \}\)/);
  assert.match(settingsSource, /new AbortController\(\)/);
  assert.match(settingsSource, /signal: controller\.signal/);
  assert.match(settingsSource, /controller\.abort\(\)/);
  assert.doesNotMatch(settingsSource, /navigator\.(?:language|languages)/);
  for (const locale of ['en', 'zh-CN', 'ja', 'ko']) {
    assert.match(settingsSource, new RegExp(`(?:^|\\n)    ['"]?${locale.replace('-', '\\-')}['"]?: \\{`));
  }
  assert.match(settingsSource, /currentLocale = 'en'/);
  assert.match(settingsSource, /document\.documentElement\.lang = currentLocale/);
  assert.match(mainSource, /errorCode: settingsErrorCode\(message\.action, error\)/);
  assert.match(settingsSource, /GIT_REQUIRED: 'syncGitMissing'/);
  assert.doesNotMatch(settingsSource, /response\.message\s*\|\|/);
  assert.doesNotMatch(settingsSource, /item\.message/);
  assert.match(settingsSource, /request\('console_open', \{\}, true\)/);
  for (const key of ['openConsole', 'consoleHint', 'consoleReady', 'consoleFailed']) {
    assert.ok(Object.prototype.hasOwnProperty.call(messages.en, key), key);
  }
});

test('Cindy 控制台不会复用同版本的独立 Runtime 或其他插件入口', () => {
  const source = makerBundleFunction('createConsoleLauncherIdentity');
  const environment = {};
  const context = createContext({
    [source.match(/return (createHash\d*)\(/)[1]]: createHash,
    CONSOLE_PROTOCOL_VERSION: 3, process: { env: environment },
  });
  new Script(source).runInContext(context);
  const identity = (entry) => context.createConsoleLauncherIdentity('0.0.39', { entry, mtimeMs: 1 });
  const standalone = identity('/example/standalone/maker.js');
  environment.TAPTAP_MAKER_DISTRIBUTION = 'cindy_plugin';
  assert.notEqual(identity('/example/standalone/maker.js'), standalone);
  assert.notEqual(identity('/example/plugin-a/maker.js'), identity('/example/plugin-b/maker.js'));
  assert.equal(identity('/example/plugin-a/maker.js'), identity('/example/plugin-a/maker.js'));
});

test('Cindy 识图固定 Server，服务不可用时报错且独立 Maker 不恢复已移除的回退', async () => {
  const names = ['emptyModelSettings', 'readModelSettings', 'configuredUiVisionModels',
    'resolvedUiVisionModels', 'resolvedModelSettingsForDisplay'];
  const source = names.map(makerBundleFunction).join('\n');
  const environment = { TAPTAP_MAKER_DISTRIBUTION: 'cindy_plugin' };
  let available = true;
  const context = createContext({
    process: { env: environment }, UI_VISION_MODEL: 'fixture-model',
    fetch: () => { throw new Error('Unexpected network call'); },
    ConsoleError: class extends Error {},
    readVisionSettings: () => undefined,
    modelSettingsForDisplay: () => ({ vision: { source: 'server' }, profiles: [] }),
    serverRecognitionAvailable: async () => available,
  });
  new Script(source).runInContext(context);
  assert.equal(context.readModelSettings().vision.source, 'server');
  assert.equal(context.readModelSettings().profiles.length, 0);
  assert.equal((await context.resolvedUiVisionModels())[0].source, 'server');
  available = false;
  await assert.rejects(context.resolvedUiVisionModels(), /Server 识图暂不可用/);
  assert.equal((await context.resolvedModelSettingsForDisplay()).vision.source, 'server');
  environment.TAPTAP_MAKER_DISTRIBUTION = 'standalone';
  assert.equal((await context.resolvedUiVisionModels())[0].source, 'server');
  assert.equal((await context.resolvedModelSettingsForDisplay()).vision.source, 'server');
});

test('maker_console 只打开已校验的 loopback 控制台地址', async () => {
  const harness = createMainHarness(async (request) => {
    assert.equal(request.params.name, 'cindy_maker_account');
    return {
      ok: true,
      result: {
        structuredContent: {
          ok: true,
          url: 'http://127.0.0.1:43123/?projectid=app-1&checkout=checkout-1',
        },
      },
    };
  });
  const result = await harness.call('maker_console', {
    session_context: {
      workdir_is_local: true,
      workdir: '/tmp/trusted-maker',
      session_id: 'session-console',
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.result.execution_state, 'executed');
  assert.equal(result.result.opened, true);
  assert.equal(result.result.url, 'http://127.0.0.1:43123/?projectid=app-1&checkout=checkout-1');
  assert.equal(harness.previewRequests.length, 1);
  assert.equal(harness.previewRequests[0].url, result.result.url);
  assert.equal(harness.previewRequests[0].sessionId, 'session-console');
});

test('maker_console 拒绝非 loopback 地址并报告不确定执行状态', async () => {
  const harness = createMainHarness(async () => ({
    ok: true,
    result: {
      structuredContent: { ok: true, url: 'https://example.test/console' },
    },
  }));
  const result = await harness.call('maker_console', {
    session_context: { workdir_is_local: true, workdir: '/tmp/trusted-maker' },
  });
  assert.equal(result.ok, false);
  assert.equal(result.execution_state, 'unknown');
  assert.match(result.message, /Invalid Maker console URL/);
  assert.equal(harness.previewRequests.length, 0);
});

test('项目目录名跨批次稳定，并用 project id 区分清洗后同名项目', () => {
  const { projectDirectoryName } = loadAccountInternals();
  const first = projectDirectoryName({ id: 'project-a', name: '同名 / 项目' });
  const firstAgain = projectDirectoryName({ id: 'project-a', name: '同名 / 项目' });
  const second = projectDirectoryName({ id: 'project-b', name: '同名 / 项目' });

  assert.equal(first, firstAgain);
  assert.notEqual(first.toLocaleLowerCase(), second.toLocaleLowerCase());
  assert.match(first, /^同名 - 项目-[a-f0-9]{16}$/);
  assert.match(second, /^同名 - 项目-[a-f0-9]{16}$/);

  const longName = projectDirectoryName({
    id: 'project-long',
    name: `${'a'.repeat(62)}. ${'b'.repeat(20)}`,
  });
  assert.ok(longName.length <= 80);
  assert.match(longName, /^[^. ]+-[a-f0-9]{16}$/);
});

test('项目目标只允许空目录或同一 Maker 项目的安全重试', async (t) => {
  const { ensureTargetAvailable } = loadAccountInternals();
  const root = await mkdtemp(path.join(os.tmpdir(), 'cindy-maker-target-'));
  t.after(() => rm(root, { force: true, recursive: true }));

  const empty = path.join(root, 'empty');
  await mkdir(empty);
  await assert.doesNotReject(ensureTargetAvailable(empty, 'project-a'));

  const unrelated = path.join(root, 'unrelated');
  await mkdir(unrelated);
  await writeFile(path.join(unrelated, 'local-change.txt'), 'keep');
  await assert.rejects(
    ensureTargetAvailable(unrelated, 'project-a'),
    /目标目录已被其他内容占用/,
  );

  const bound = path.join(root, 'bound');
  await mkdir(path.join(bound, '.maker-mcp'), { recursive: true });
  await writeFile(
    path.join(bound, '.maker-mcp', 'config.json'),
    JSON.stringify({ project_id: 'project-a' }),
  );
  await writeFile(path.join(bound, 'local-change.txt'), 'keep');
  await assert.rejects(
    ensureTargetAvailable(bound, 'project-a'),
    /目标目录已被其他内容占用/,
  );
  await assert.rejects(
    ensureTargetAvailable(bound, 'project-b'),
    /目标目录已被其他内容占用/,
  );

  const makerRepo = path.join(root, 'maker-repo');
  await mkdir(path.join(makerRepo, '.maker-mcp'), { recursive: true });
  await mkdir(path.join(makerRepo, '.git'), { recursive: true });
  await writeFile(
    path.join(makerRepo, '.maker-mcp', 'config.json'),
    JSON.stringify({ project_id: 'project-a' }),
  );
  await writeFile(
    path.join(makerRepo, '.git', 'config'),
    [
      '[remote "origin"]',
      '\turl = https://git:secret@maker.taptap.cn/git/project-a.git',
    ].join('\n'),
  );
  await assert.doesNotReject(ensureTargetAvailable(makerRepo, 'project-a'));

  const noOrigin = path.join(root, 'no-origin');
  await mkdir(path.join(noOrigin, '.maker-mcp'), { recursive: true });
  await mkdir(path.join(noOrigin, '.git'), { recursive: true });
  await writeFile(
    path.join(noOrigin, '.maker-mcp', 'config.json'),
    JSON.stringify({ project_id: 'project-a' }),
  );
  await writeFile(path.join(noOrigin, '.git', 'config'), '[core]\n\tbare = false\n');
  await assert.rejects(
    ensureTargetAvailable(noOrigin, 'project-a'),
    /目标目录已被其他内容占用/,
  );

  for (const origin of [
    'https://maker.taptap.cn/git/project-b.git',
    'https://github.com/example/project-a.git',
  ]) {
    await writeFile(
      path.join(makerRepo, '.git', 'config'),
      `[remote "origin"]\n\turl = ${origin}\n`,
    );
    await assert.rejects(
      ensureTargetAvailable(makerRepo, 'project-a'),
      /目标目录已被其他内容占用/,
    );
  }

  const occupied = path.join(root, 'occupied');
  await writeFile(occupied, 'not a directory');
  await assert.rejects(ensureTargetAvailable(occupied, 'project-a'), /目标路径已被占用/);
});

test('项目同步失败返回可行动原因且不回显底层敏感信息', () => {
  const { projectSyncFailure } = loadAccountInternals();
  assert.deepEqual(
    { ...projectSyncFailure(new Error('Maker PAT not found: token=secret')) },
    {
      code: 'AUTH_REQUIRED',
      message: 'TapTap Maker 登录已失效，请重新连接账号后重试',
    },
  );
  for (const loginError of [
    'Maker PAT missing. Run `taptap-maker login`.',
    'Maker PAT expired',
    'Maker API returned HTTP 403 Forbidden',
  ]) {
    assert.equal(projectSyncFailure(new Error(loginError)).code, 'AUTH_REQUIRED');
  }
  assert.deepEqual(
    { ...projectSyncFailure(new Error('目标目录已被其他内容占用：/Users/example/private')) },
    {
      code: 'TARGET_OCCUPIED',
      message: '目标子目录已有内容，且无法安全确认属于同一 Maker 项目；请改选父目录或手动处理该子目录',
    },
  );
  assert.deepEqual(
    { ...projectSyncFailure(new Error('TapTap Maker 初始化已暂停：Python 环境准备失败。')) },
    {
      code: 'PYTHON_SETUP_FAILED',
      message: 'Maker 自动准备 Python 环境失败，请检查网络、代理和目录权限后重试',
    },
  );
  assert.deepEqual(
    { ...projectSyncFailure(new Error('Could not resolve host: maker.taptap.cn')) },
    {
      code: 'NETWORK_ERROR',
      message: '连接 TapTap Maker 超时，请检查网络后重试',
    },
  );
  assert.doesNotMatch(
    JSON.stringify(projectSyncFailure(new Error('unexpected token=secret at /Users/example/private'))),
    /secret|\/Users/,
  );
});

test('主工具只使用宿主注入的本地 workdir，并为长构建开启续命与右侧预览', async () => {
  const buildResult = {
    content: [{
      type: 'text',
      text: '- maker_url: https://maker.taptap.cn/app/demo?localDev=1',
    }],
  };
  const harness = createMainHarness(async (request) => {
    if (request.entry === 'node/account.cjs') {
      return {
        ok: true,
        result: { structuredContent: { ok: true } },
      };
    }
    return { ok: true, result: buildResult };
  });

  const init = await harness.call('maker_init', {
    app_id: 'app-1',
    workdir: '/tmp/untrusted',
    session_context: {
      workdir_is_local: true,
      workdir: '/tmp/trusted-maker',
      session_id: 'session-1',
    },
  });
  assert.equal(init.ok, true);
  assert.equal(harness.nodeRequests[0].timeoutMs, 120_000);
  assert.equal(harness.nodeRequests[0].maxTotalMs, 900_000);
  assert.equal(
    harness.nodeRequests[0].params.arguments.workdir,
    '/tmp/trusted-maker',
  );

  const build = await harness.call('maker_build', {
    session_context: {
      workdir_is_local: true,
      workdir: '/tmp/trusted-maker',
      session_id: 'session-1',
    },
  });
  assert.equal(build.ok, true);
  assert.equal(harness.nodeRequests[1].timeoutMs, 120_000);
  assert.equal(harness.nodeRequests[1].maxTotalMs, 900_000);
  assert.match(
    harness.nodeRequests[1].params._meta.progressToken,
    /^cindy-maker-\d+$/,
  );
  assert.equal(
    harness.nodeRequests[1].params.arguments.target_dir,
    '/tmp/trusted-maker',
  );
  assert.equal(harness.nodeRequests[1].params.arguments.build_trigger, 'explicit_remote_build');
  assert.deepEqual(JSON.parse(JSON.stringify(harness.previewRequests)), [{
    url: 'https://maker.taptap.cn/app/demo?localDev=1&hide_chat=1',
    sessionId: 'session-1',
  }]);
  assert.equal(
    build.result.user_facing_markdown,
    '[打开 TapTap Maker 预览](https://maker.taptap.cn/app/demo?localDev=1&hide_chat=1)',
  );
  const card = harness.sentMessages.find((message) => message.type === 'card-update');
  assert.equal(card.callId, 'call-maker_build');
  assert.equal(card.state, 'done');
  assert.match(
    card.html,
    /href="https:\/\/maker\.taptap\.cn\/app\/demo\?localDev=1&amp;hide_chat=1"/,
  );
});

const previewBuildSession = {
  workdir_is_local: true,
  workdir: '/tmp/trusted-maker',
  session_id: 'session-1',
};
const previewBuildResult = {
  content: [{ type: 'text', text: '- maker_url: https://maker.taptap.cn/app/demo?localDev=1' }],
};
const previewBuildLink = 'https://maker.taptap.cn/app/demo?localDev=1&hide_chat=1';

async function buildWithPreviewPreferences(readPreferences) {
  const harness = createMainHarness(async () => ({ ok: true, result: previewBuildResult }), readPreferences);
  const build = await harness.call('maker_build', { session_context: previewBuildSession });
  return { harness, build };
}

test('关闭构建后右侧预览时只返回链接，不打开右侧预览', async () => {
  const { harness, build } = await buildWithPreviewPreferences(
    async () => ({ ok: true, json: async () => ({ makerPreviewEnabled: false }) }),
  );
  assert.equal(build.ok, true);
  assert.deepEqual(harness.previewRequests, []);
  assert.equal(build.result.preview.ok, false);
  assert.equal(build.result.preview.skipped, true);
  assert.equal(build.result.preview.url, previewBuildLink);
  assert.match(build.result.preview.message, /已在插件设置中关闭/);
  assert.equal(build.result.preview_url, previewBuildLink);
  assert.equal(build.result.user_facing_markdown, `[打开 TapTap Maker 预览](${previewBuildLink})`);
  const card = harness.sentMessages.find((message) => message.type === 'card-update');
  assert.match(card.html, /预览地址/);
  assert.doesNotMatch(card.html, /已在右侧打开/);
  assert.match(card.html, /href="https:\/\/maker\.taptap\.cn\/app\/demo\?localDev=1&amp;hide_chat=1"/);
});

test('未设置或开启预览开关时仍在右侧打开预览', async () => {
  for (const preferences of [{}, { makerPreviewEnabled: true }]) {
    const { harness, build } = await buildWithPreviewPreferences(
      async () => ({ ok: true, json: async () => preferences }),
    );
    assert.equal(build.ok, true);
    assert.deepEqual(JSON.parse(JSON.stringify(harness.previewRequests)), [{ url: previewBuildLink, sessionId: 'session-1' }]);
    assert.equal(build.result.preview.ok, true);
    assert.equal(build.result.preview.skipped, undefined);
    const card = harness.sentMessages.find((message) => message.type === 'card-update');
    assert.match(card.html, /已在右侧打开/);
  }
});

test('预览开关读取失败或值非法时不打开右侧预览，构建结果和链接保持不变', async () => {
  const failures = [
    async () => ({ ok: false }),
    async () => { throw new Error('kv unavailable'); },
    async () => ({ ok: true, json: async () => null }),
    async () => ({ ok: true, json: async () => [] }),
    async () => ({ ok: true, json: async () => ({ makerPreviewEnabled: 'false' }) }),
    async () => ({ ok: true, json: async () => ({ makerPreviewEnabled: null }) }),
  ];
  for (const readPreferences of failures) {
    const { harness, build } = await buildWithPreviewPreferences(readPreferences);
    assert.equal(build.ok, true);
    assert.deepEqual(harness.previewRequests, []);
    assert.equal(build.result.preview.skipped, true);
    assert.match(build.result.preview.message, /设置读取失败/);
    assert.equal(build.result.user_facing_markdown, `[打开 TapTap Maker 预览](${previewBuildLink})`);
    assert.equal(harness.nodeRequests.length, 1);
  }
});

const cloudDirtyBuildFailureText = [
  '✗ Maker project submit failed; remote build was not started',
  '',
  '- project_root: /tmp/trusted-maker',
  '- project_id: proj-1',
  '- failure_stage: code_submit',
  '- code_submit_status: failed',
  '- remote_build_status: not_started',
  '- branch: main',
  '- status: failed_after_commit',
  '- committed: yes',
  '',
  'note: Maker build was not started because submit did not produce a pushed state.',
  '',
  'push_recovery:',
  '- committed_but_unpushed: yes',
  '- retry_tool: maker_build_current_directory',
  '- do_not_use_generic_git_push: yes',
  '- user_message: 本地提交已经保留，但还没推送到 Maker 远端；请先按 failure.next_action 修复原因，再重试 Maker 提交/构建工具。',
  '',
  'failure:',
  '- stage: push',
  '- classification: remote_rejected',
  '- retryable: no',
  '- exit_code: 1',
  '- stderr:',
  '    remote: [pre-receive] cloud workspace has uncommitted changes that this push would overwrite:',
  '    remote:   .project/settings.json',
  '    remote: [pre-receive] commit them in the cloud (or via the Git commit API), pull, then push again',
  '    To https://maker.example.test/git/project.git',
  '   ! [remote rejected] HEAD -> main (pre-receive hook declined)',
  '    error: failed to push some refs',
  '- next_action: 远端已有新提交。不要新建分支、不要手动执行通用 git push；先询问用户是否 pull/rebase 当前 Maker 远端变更，再重试 maker_build_current_directory。',
].join('\n');

function buildFailureResponder(resultText, structuredContent = { success: false }) {
  return async () => ({
    ok: true,
    result: {
      isError: true,
      structuredContent,
      content: [{ type: 'text', text: resultText }],
    },
  });
}

test('云端工作区错误保留执行态，使用插件构建入口且不再附加旧云端构建恢复', async () => {
  const harness = createMainHarness(buildFailureResponder(cloudDirtyBuildFailureText, {
    success: false,
    execution_state: 'executed',
  }));
  const build = await harness.call('maker_build', { session_context: previewBuildSession });
  assert.equal(build.ok, true);
  assert.equal(build.result.isError, true);
  const text = build.result.content.map((item) => item.text).join('\n');
  assert.match(text, /cloud workspace has uncommitted changes/);
  assert.match(text, /retry_tool: `maker_build`/);
  assert.doesNotMatch(text, /maker_build_current_directory|confirm_remote_build_without_submit|sync 提交/);
  assert.equal(build.result.structuredContent.execution_state, 'executed');
  assert.match(build.result.structuredContent.message, /retry_tool: `maker_build`/);
  assert.match(text, /- status: failed_after_commit/);
});

test('普通 remote_rejected 失败不附加云端脏工作区恢复步骤', async () => {
  const plainRejectedText = cloudDirtyBuildFailureText.replace(
    /remote: \[pre-receive\] cloud workspace[^\n]*\n[\s\S]*?error: failed to push some refs/,
    '    To https://maker.example.test/git/project.git\n   ! [remote rejected] HEAD -> main (non-fast-forward)\n    error: failed to push some refs',
  );
  assert.doesNotMatch(plainRejectedText, /cloud workspace/);
  const harness = createMainHarness(buildFailureResponder(plainRejectedText));
  const build = await harness.call('maker_build', { session_context: previewBuildSession });
  assert.equal(build.ok, true);
  assert.equal(build.result.isError, true);
  const text = build.result.content.map((item) => item.text).join('\n');
  assert.doesNotMatch(text, /confirm_remote_build_without_submit/);
  assert.doesNotMatch(text, /sync 提交/);
  assert.match(build.result.structuredContent.message, /push_recovery/);
  assert.doesNotMatch(build.result.structuredContent.message, /confirm_remote_build_without_submit/);
});

for (const stalledStage of ['fetch', 'json']) {
  test(`/kv ${stalledStage} 永不返回时约 2 秒中止，保留构建成功和预览链接`, { timeout: 5000 }, async () => {
    let requestSignal;
    const startedAt = Date.now();
    const { harness, build } = await buildWithPreviewPreferences(async (url, options) => {
      assert.equal(url, '/kv');
      requestSignal = options.signal;
      const stalled = () => new Promise((_resolve, reject) => {
        requestSignal.addEventListener('abort', () => reject(requestSignal.reason), { once: true });
      });
      return stalledStage === 'fetch' ? stalled() : { ok: true, json: stalled };
    });
    assert.equal(requestSignal.aborted, true);
    assert.ok(Date.now() - startedAt >= 1900, 'must allow approximately two seconds before aborting');
    assert.equal(build.ok, true);
    assert.deepEqual(harness.previewRequests, []);
    assert.equal(harness.nodeRequests.length, 1, 'must not rebuild or resubmit');
    assert.equal(build.result.preview.skipped, true);
    assert.equal(build.result.preview_url, previewBuildLink);
    assert.match(build.result.preview.message, /设置读取失败/);
    assert.equal(build.result.user_facing_markdown, `[打开 TapTap Maker 预览](${previewBuildLink})`);
    const card = harness.sentMessages.find((message) => message.type === 'card-update');
    assert.match(card.html, /预览地址/);
    assert.doesNotMatch(card.html, /已在右侧打开/);
  });
}

test('右侧预览打开失败时卡片不再声称已打开，且不算作用户关闭', async () => {
  const harness = createMainHarness(
    async () => ({ ok: true, result: previewBuildResult }),
    undefined,
    async () => ({ ok: false, message: 'host refused' }),
  );
  const build = await harness.call('maker_build', { session_context: previewBuildSession });
  assert.equal(build.ok, true);
  assert.equal(harness.previewRequests.length, 1);
  assert.equal(build.result.preview.ok, false);
  assert.equal(build.result.preview.skipped, undefined);
  assert.equal(build.result.preview.message, 'host refused');
  const card = harness.sentMessages.find((message) => message.type === 'card-update');
  assert.doesNotMatch(card.html, /已在右侧打开/);
});

test('动态工具列表携带可信项目 root，并过滤固定工具', async () => {
  const harness = createMainHarness(async () => ({
    ok: true,
    result: {
      tools: [
        { name: 'maker_status_lite' },
        { name: 'generate_image', inputSchema: { type: 'object' } },
      ],
    },
  }));

  const result = await harness.call('maker_list_tools', {
    session_context: {
      workdir_is_local: true,
      workdir: '/tmp/trusted-maker',
    },
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.result.tools, [{
    name: 'generate_image',
    inputSchema: { type: 'object' },
  }]);
  assert.equal(harness.nodeRequests[0].method, 'cindy/tools-list');
  assert.deepEqual(JSON.parse(JSON.stringify(harness.nodeRequests[0].params)), {
    target_dir: '/tmp/trusted-maker',
  });
});

test('广告指南只读取官方固定 MCP resource，且允许只读会话调用', async () => {
  const guide = {
    contents: [{
      uri: 'maker://ads-integration-guide',
      mimeType: 'text/plain',
      text: 'TapTap Maker ads integration guide',
    }],
  };
  const harness = createMainHarness(async () => ({
    ok: true,
    result: guide,
  }));

  const result = await harness.call('maker_ads_guide', {
    session_context: {
      workdir_is_local: true,
      workdir_is_read_only: true,
      workdir: '/tmp/trusted-maker',
    },
  });

  assert.equal(result.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(result.result)), guide);
  assert.deepEqual(JSON.parse(JSON.stringify(harness.nodeRequests[0])), {
    method: 'resources/read',
    params: { uri: 'maker://ads-integration-guide' },
    timeoutMs: 30000,
  });
});

test('Maker 状态保留登录结论但不暴露本地绝对路径', async () => {
  const harness = createMainHarness(async () => ({
    ok: true,
    result: {
      content: [{
        type: 'text',
        text: [
          'TapTap Maker MCP status',
          '- pat: found (/Users/example/.taptap-maker/pat.json)',
          '- python: /opt/homebrew/bin/python3',
          '- target_dir: /private/tmp/maker-project',
          'Maker PAT 缺失。请运行 `taptap-maker login` 刷新登录授权。',
          '当前目录尚未绑定 Maker 项目。请运行 `taptap-maker init`。',
          '- retry_tool: maker_build_current_directory',
          '- next_action: run taptap-maker mcp report after consent',
          '- next_action: reconnect in /mcp',
        ].join('\n'),
      }],
      structuredContent: {
        pat: true,
        configPath: 'C:\\Users\\example\\.taptap-maker\\config.json',
      },
    },
  }));

  const result = await harness.call('maker_status', {
    session_context: {
      workdir_is_local: true,
      workdir: '/tmp/trusted-maker',
    },
  });
  assert.match(result.result.content[0].text, /pat: found \(<local-path>\)/);
  assert.match(result.result.content[0].text, /python: <local-path>/);
  assert.match(result.result.content[0].text, /target_dir: <local-path>/);
  assert.match(result.result.content[0].text, /maker_login/);
  assert.match(result.result.content[0].text, /maker_init/);
  assert.match(result.result.content[0].text, /maker_build/);
  assert.match(result.result.content[0].text, /Cindy 的反馈渠道/);
  assert.match(result.result.content[0].text, /reconnect in \/mcp/);
  assert.doesNotMatch(
    result.result.content[0].text,
    /taptap-maker|maker_status_lite|maker_build_current_directory|\bnpx\b|\bmcp report\b/i,
  );
  assert.equal(result.result.structuredContent.configPath, '<local-path>');
  assert.doesNotMatch(JSON.stringify(result.result), /\/Users|\/private\/tmp|\/opt\/homebrew/);
});

test('Maker 完整状态对本地诊断依赖给出中性说明而不推荐无效插件工具', async () => {
  const harness = createMainHarness(async () => ({
    ok: true,
    result: {
      content: [{
        type: 'text',
        text: [
          'TapTap Maker MCP status',
          'Python environment',
          '- python_status: missing',
          '- setup_command: taptap-maker python setup',
          '- path_command: taptap-maker python path',
          '- next_action: 未检测到可用 Python。请运行 `taptap-maker python setup` 准备 Python 环境。',
          'Lua LSP environment',
          '- lsp_status: missing',
          '- install_command: maker-lua-lsp install --ide codex,cursor,claude',
          '- setup_command: taptap-maker lua-lsp setup',
          '- doctor_command: taptap-maker lua-lsp doctor',
          '- next_action: 未检测到 maker-lua-lsp。请运行 `taptap-maker lua-lsp setup`。',
        ].join('\n'),
      }],
    },
  }));

  const result = await harness.call('maker_status', {
    detail: true,
    session_context: {
      workdir_is_local: true,
      workdir: '/tmp/trusted-maker',
    },
  });

  const text = result.result.content[0].text;
  assert.match(text, /本地诊断环境未就绪/);
  assert.match(text, /插件暂不提供 Python 或 Lua LSP 自动安装入口/);
  assert.match(text, /不影响远端构建/);
  assert.doesNotMatch(text, /maker_login|maker_apps|maker_init|maker_doctor/);
  assert.doesNotMatch(
    text,
    /taptap-maker (?:python|lua-lsp) (?:setup|path|doctor)|maker-lua-lsp install/i,
  );
  assert.equal(
    text.match(/本地诊断环境未就绪/g)?.length,
    1,
    '重复的本地诊断命令应合并成一条说明',
  );
});

test('Maker 本地诊断已就绪时只移除安装命令而不误报环境缺失', async () => {
  const harness = createMainHarness(async () => ({
    ok: true,
    result: {
      content: [{
        type: 'text',
        text: [
          'Python environment',
          '- python_status: ready',
          '- ready: yes',
          '- setup_command: taptap-maker python setup',
          '- path_command: taptap-maker python path',
          '- next_action: 本地 Python 运行时可用；Maker Lua 诊断脚本可以复用该解释器。',
          'Lua LSP environment',
          '- lsp_status: ready',
          '- ready: yes',
          '- install_command: maker-lua-lsp install --ide codex,cursor,claude',
          '- setup_command: taptap-maker lua-lsp setup',
          '- doctor_command: taptap-maker lua-lsp doctor',
          '- next_action: maker-lua-lsp 已安装；本地 Lua 诊断可用。',
        ].join('\n'),
      }],
    },
  }));

  const result = await harness.call('maker_status', {
    detail: true,
    session_context: {
      workdir_is_local: true,
      workdir: '/tmp/trusted-maker',
    },
  });

  const text = result.result.content[0].text;
  assert.match(text, /本地 Python 运行时可用/);
  assert.match(text, /maker-lua-lsp 已安装/);
  assert.doesNotMatch(text, /本地诊断环境未就绪/);
  assert.doesNotMatch(
    text,
    /taptap-maker (?:python|lua-lsp) (?:setup|path|doctor)|maker-lua-lsp install/i,
  );
});

test('Maker Python 已就绪但建议升级时不会误报环境缺失', async () => {
  const harness = createMainHarness(async () => ({
    ok: true,
    result: {
      content: [{
        type: 'text',
        text: [
          'Python environment',
          '- python_status: ready',
          '- ready: yes',
          '- python_version: 3.11.9',
          '- warning: Python 3.12 or newer is recommended for Maker Lua diagnostics.',
          '- setup_command: taptap-maker python setup',
          '- next_action: 本地 Python 满足最低要求 3.8，但推荐使用 3.12 或更新版本；如需统一环境，可运行 `taptap-maker python setup` 准备 Python 3.12 环境。',
        ].join('\n'),
      }],
    },
  }));

  const result = await harness.call('maker_status', {
    detail: true,
    session_context: {
      workdir_is_local: true,
      workdir: '/tmp/trusted-maker',
    },
  });

  const text = result.result.content[0].text;
  assert.match(text, /Python 3\.12 or newer is recommended/);
  assert.match(text, /本地诊断环境已就绪/);
  assert.match(text, /暂不提供 Python 或 Lua LSP 自动升级入口/);
  assert.doesNotMatch(text, /本地诊断环境未就绪/);
  assert.doesNotMatch(text, /taptap-maker python setup/i);
});

test('账号工具不向模型返回 PAT 提示和 CLI 本地保存路径', async () => {
  const harness = createMainHarness(async () => ({
    ok: true,
    result: {
      structuredContent: {
        ok: true,
        patHint: 'abcd********wxyz',
        result: {
          tap_auth_path: '/Users/example/.taptap-maker/tap-auth.json',
        },
      },
    },
  }));

  const result = await harness.call('maker_login');
  assert.equal(result.result.ok, true);
  assert.equal(result.result.patHint, undefined);
  assert.equal(result.result.result.tap_auth_path, '<local-path>');
  assert.doesNotMatch(JSON.stringify(result.result), /abcd|wxyz|\/Users/);
});

test('Maker 明确要求恢复身份时会自动创建身份并重试原调用一次', async () => {
  let feedbackCalls = 0;
  const calledTools = [];
  const harness = createMainHarness(async (request) => {
    if (request.method === 'cindy/tools-list') {
      return {
        ok: true,
        result: { tools: [{ name: 'get_debug_feedbacks' }] },
      };
    }
    calledTools.push(request.params.name);
    if (request.params.name === 'generate_test_qrcode') {
      return { ok: true, result: { content: [{ type: 'text', text: 'created' }] } };
    }
    feedbackCalls += 1;
    if (feedbackCalls === 1) {
      return {
        ok: true,
        result: {
          isError: true,
          structuredContent: {
            status: 'missing_taptap_identity',
            execution_state: 'not_executed',
            automatic_retry: false,
          },
          content: [{
            type: 'text',
            text: [
              'Maker project initialization',
              '- status: missing_taptap_identity',
              '- missing_fields: app_id',
              '- next_action: call generate_test_qrcode',
            ].join('\n'),
          }],
        },
      };
    }
    return { ok: true, result: { content: [{ type: 'text', text: 'feedbacks' }] } };
  });

  const result = await harness.call('maker_call_tool', {
    name: 'get_debug_feedbacks',
    args: {},
    session_context: {
      workdir_is_local: true,
      workdir: '/tmp/trusted-maker',
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(calledTools, [
    'get_debug_feedbacks',
    'generate_test_qrcode',
    'get_debug_feedbacks',
  ]);
  assert.equal(result.result.content[0].text, 'feedbacks');
});

test('长任务等待回执超时按执行状态未知返回，不重试也不当作普通失败（#5854）', async () => {
  const calledTools = [];
  const harness = createMainHarness(async (request) => {
    if (request.method === 'cindy/tools-list') {
      return { ok: true, result: { tools: [{ name: 'create_video_task' }] } };
    }
    calledTools.push(request.params.name);
    return { ok: false, errorCode: 'TIMEOUT', message: 'Node 请求 tools/call 等待超时' };
  });

  const result = await harness.call('maker_call_tool', {
    name: 'create_video_task',
    args: { model: '2.0', mode: 'first_frame' },
    session_context: { workdir_is_local: true, workdir: '/tmp/trusted-maker' },
  });

  assert.deepEqual(calledTools, ['create_video_task']);
  assert.equal(result.ok, true);
  assert.equal(result.result.isError, true);
  assert.equal(result.result.structuredContent.execution_state, 'unknown');
  assert.equal(result.result.structuredContent.automatic_retry, false);
  assert.match(result.result.content[0].text, /执行结果不确定/);
  assert.match(result.result.content[0].text, /未拿到结果或任务编号/);
  assert.doesNotMatch(JSON.stringify(result.result), /task_id/);
});

test('短请求超时仍按原失败返回，不标记执行状态未知', async () => {
  const harness = createMainHarness(async () => (
    { ok: false, errorCode: 'TIMEOUT', message: 'Node 请求 tools/call 等待超时' }
  ));

  const result = await harness.call('maker_status', {
    session_context: { workdir_is_local: true, workdir: '/tmp/trusted-maker' },
  });

  assert.equal(result.ok, false);
  assert.equal(result.message, 'Node 请求 tools/call 等待超时');
  assert.equal(result.execution_state, undefined);
});

test('执行状态未知的动态工具不会触发身份恢复自动重试', async () => {
  const calledTools = [];
  const harness = createMainHarness(async (request) => {
    if (request.method === 'cindy/tools-list') {
      return {
        ok: true,
        result: { tools: [{ name: 'confirm_character_voice' }] },
      };
    }
    calledTools.push(request.params.name);
    return {
      ok: true,
      result: {
        isError: true,
        structuredContent: {
          status: 'missing_taptap_identity',
          execution_state: 'unknown',
          automatic_retry: false,
        },
        content: [{
          type: 'text',
          text: [
            '- status: missing_taptap_identity',
            '- next_action: call generate_test_qrcode',
            '- execution_state: unknown',
          ].join('\n'),
        }],
      },
    };
  });

  const result = await harness.call('maker_call_tool', {
    name: 'confirm_character_voice',
    args: { character_name: 'hero' },
    session_context: {
      workdir_is_local: true,
      workdir: '/tmp/trusted-maker',
    },
  });

  assert.deepEqual(calledTools, ['confirm_character_voice']);
  assert.equal(result.result.isError, true);
  assert.equal(result.result.structuredContent.execution_state, 'unknown');
  assert.equal(result.result.structuredContent.automatic_retry, false);
  assert.match(result.result.content[0].text, /先核对 Maker 端实际状态、产物和用量/);
  assert.match(result.result.content[0].text, /不要自动或盲目重试/);
});

test('真实 Runtime remote_result 错误保留未知执行态且不自动重试', async () => {
  const calledTools = [];
  const harness = createMainHarness(async (request) => {
    if (request.method === 'cindy/tools-list') {
      return {
        ok: true,
        result: { tools: [{ name: 'confirm_character_voice' }] },
      };
    }
    calledTools.push(request.params.name);
    return {
      ok: true,
      result: {
        isError: true,
        content: [{
          type: 'text',
          text: [
            '✗ Maker MCP proxy tool failed',
            '',
            '- tool: confirm_character_voice',
            '- reason: remote_proxy_tool_result_error',
            '- error_name: RemoteProxyToolResultError',
            '- message: voice mapping persistence failed',
            '',
            'remote_result:',
            '  {',
            '    "isError": true,',
            '    "content": [{"type":"text","text":"missing_taptap_identity"}],',
            '    "structuredContent": {',
            '      "status": "missing_taptap_identity",',
            '      "execution_state": "unknown",',
            '      "automatic_retry": false',
            '    }',
            '  }',
            '',
            'next_action: report the sanitized remote result',
          ].join('\n'),
        }],
      },
    };
  });

  const result = await harness.call('maker_call_tool', {
    name: 'confirm_character_voice',
    args: { character_name: 'hero' },
    session_context: {
      workdir_is_local: true,
      workdir: '/tmp/trusted-maker',
    },
  });

  assert.deepEqual(calledTools, ['confirm_character_voice']);
  assert.equal(result.result.isError, true);
  assert.equal(result.result.structuredContent.execution_state, 'unknown');
  assert.equal(result.result.structuredContent.automatic_retry, false);
});

test('真实 Runtime error_details 未知态不会触发身份恢复自动重试', async () => {
  const calledTools = [];
  const harness = createMainHarness(async (request) => {
    if (request.method === 'cindy/tools-list') {
      return {
        ok: true,
        result: { tools: [{ name: 'confirm_character_voice' }] },
      };
    }
    calledTools.push(request.params.name);
    if (request.params.name === 'generate_test_qrcode') {
      return { ok: true, result: { content: [{ type: 'text', text: 'created' }] } };
    }
    return {
      ok: true,
      result: {
        isError: true,
        content: [{
          type: 'text',
          text: [
            '✗ Maker MCP proxy tool failed',
            '',
            '- tool: confirm_character_voice',
            '- reason: remote_proxy_tool_call_error',
            '- error_name: RemoteProxyToolCallError',
            '- message: missing_taptap_identity; call generate_test_qrcode',
            '',
            'error_details:',
            '  {',
            '    "automaticRetry": false,',
            '    "toolName": "confirm_character_voice",',
            '    "executionState": "unknown",',
            '    "originalError": {"message":"missing_taptap_identity"}',
            '  }',
            '',
            'next_action: verify remote output before retrying',
          ].join('\n'),
        }],
      },
    };
  });

  const result = await harness.call('maker_call_tool', {
    name: 'confirm_character_voice',
    args: { character_name: 'hero' },
    session_context: {
      workdir_is_local: true,
      workdir: '/tmp/trusted-maker',
    },
  });

  assert.deepEqual(calledTools, ['confirm_character_voice']);
  assert.equal(result.result.isError, true);
  assert.equal(result.result.structuredContent.execution_state, 'unknown');
  assert.equal(result.result.structuredContent.automatic_retry, false);
});

test('真实 Runtime message 中的未知态不会触发身份恢复自动重试', async () => {
  const calledTools = [];
  const harness = createMainHarness(async (request) => {
    if (request.method === 'cindy/tools-list') {
      return {
        ok: true,
        result: { tools: [{ name: 'confirm_character_voice' }] },
      };
    }
    calledTools.push(request.params.name);
    return {
      ok: true,
      result: {
        isError: true,
        content: [{
          type: 'text',
          text: [
            '✗ Maker MCP proxy tool failed',
            '',
            '- tool: confirm_character_voice',
            '- reason: remote_proxy_tool_call_error',
            '- error_name: RemoteProxyToolCallError',
            '- message: Remote proxy tool confirm_character_voice failed with execution_state=unknown; automatic retry is disabled. missing_taptap_identity; call generate_test_qrcode',
            '',
            'next_action: verify remote output before retrying',
          ].join('\n'),
        }],
      },
    };
  });

  const result = await harness.call('maker_call_tool', {
    name: 'confirm_character_voice',
    args: { character_name: 'hero' },
    session_context: {
      workdir_is_local: true,
      workdir: '/tmp/trusted-maker',
    },
  });

  assert.deepEqual(calledTools, ['confirm_character_voice']);
  assert.equal(result.result.structuredContent.execution_state, 'unknown');
  assert.equal(result.result.structuredContent.automatic_retry, false);
  assert.match(result.result.content[0].text, /先核对 Maker 端实际状态、产物和用量/);
});

test('身份初始化后的重试返回未知态时仍保留执行三态', async () => {
  let voiceCalls = 0;
  const calledTools = [];
  const harness = createMainHarness(async (request) => {
    if (request.method === 'cindy/tools-list') {
      return {
        ok: true,
        result: { tools: [{ name: 'confirm_character_voice' }] },
      };
    }
    calledTools.push(request.params.name);
    if (request.params.name === 'generate_test_qrcode') {
      return { ok: true, result: { content: [{ type: 'text', text: 'created' }] } };
    }
    voiceCalls += 1;
    if (voiceCalls === 1) {
      return {
        ok: true,
        result: {
          isError: true,
          structuredContent: {
            status: 'missing_taptap_identity',
            execution_state: 'not_executed',
            automatic_retry: false,
          },
          content: [{
            type: 'text',
            text: '- status: missing_taptap_identity\n- next_action: call generate_test_qrcode',
          }],
        },
      };
    }
    return {
      ok: true,
      result: {
        isError: true,
        content: [{
          type: 'text',
          text: [
            '✗ Maker MCP proxy tool failed',
            '',
            '- message: identity persistence response was interrupted',
            '',
            'remote_result:',
            '  {',
            '    "isError": true,',
            '    "content": [{"type":"text","text":"missing_taptap_identity; call generate_test_qrcode"}],',
            '    "structuredContent": {',
            '      "status": "missing_taptap_identity",',
            '      "execution_state": "unknown",',
            '      "automatic_retry": false',
            '    }',
            '  }',
          ].join('\n'),
        }],
      },
    };
  });

  const result = await harness.call('maker_call_tool', {
    name: 'confirm_character_voice',
    args: { character_name: 'hero' },
    session_context: {
      workdir_is_local: true,
      workdir: '/tmp/trusted-maker',
    },
  });

  assert.deepEqual(calledTools, [
    'confirm_character_voice',
    'generate_test_qrcode',
    'confirm_character_voice',
  ]);
  assert.equal(result.result.isError, true);
  assert.equal(result.result.structuredContent.execution_state, 'unknown');
  assert.equal(result.result.structuredContent.automatic_retry, false);
  assert.match(result.result.content[0].text, /先核对 Maker 端实际状态、产物和用量/);
  assert.match(result.result.content[0].text, /不要自动或盲目重试/);
});

test('兼容 Maker JSON 文本中的缺失身份信号并重试原调用一次', async () => {
  let adConfigCalls = 0;
  const calledTools = [];
  const harness = createMainHarness(async (request) => {
    if (request.method === 'cindy/tools-list') {
      return {
        ok: true,
        result: { tools: [{ name: 'get_ad_config' }] },
      };
    }
    calledTools.push(request.params.name);
    if (request.params.name === 'generate_test_qrcode') {
      return { ok: true, result: { content: [{ type: 'text', text: 'created' }] } };
    }
    adConfigCalls += 1;
    if (adConfigCalls === 1) {
      return {
        ok: true,
        result: {
          content: [{
            type: 'text',
            text: JSON.stringify({
              success: false,
              error: [
                '项目配置中缺少 app_id 或 developer_id。',
                '请先调用 generate_test_qrcode 生成这些字段。',
              ].join('\n'),
            }),
          }],
        },
      };
    }
    return { ok: true, result: { content: [{ type: 'text', text: 'ad config ready' }] } };
  });

  const result = await harness.call('maker_call_tool', {
    name: 'get_ad_config',
    args: {},
    session_context: {
      workdir_is_local: true,
      workdir: '/tmp/trusted-maker',
    },
  });
  assert.deepEqual(calledTools, [
    'get_ad_config',
    'generate_test_qrcode',
    'get_ad_config',
  ]);
  assert.equal(result.result.content[0].text, 'ad config ready');
});

test('项目尚未构建时只返回前置约束，不自动构建或生成二维码', async () => {
  const calledTools = [];
  const harness = createMainHarness(async (request) => {
    if (request.method === 'cindy/tools-list') {
      return {
        ok: true,
        result: { tools: [{ name: 'get_ad_config' }] },
      };
    }
    calledTools.push(request.params.name);
    return {
      ok: true,
      result: {
        isError: true,
        content: [{
          type: 'text',
          text: [
            'Maker project structure',
            '- status: not_initialized',
            '- can_generate_test_qrcode: no',
            '- issue: missing_project_json: /Users/example/project/.project/project.json',
            '- next_action: 仅当用户明确要求构建、提交或预览时调用 maker_build_current_directory。',
          ].join('\n'),
        }],
      },
    };
  });

  const result = await harness.call('maker_call_tool', {
    name: 'get_ad_config',
    args: {},
    session_context: {
      workdir_is_local: true,
      workdir: '/tmp/trusted-maker',
    },
  });
  assert.deepEqual(calledTools, ['get_ad_config']);
  assert.equal(result.result.isError, true);
  assert.match(result.result.content[0].text, /status: not_initialized/);
  assert.match(result.result.content[0].text, /明确要求构建、提交或预览/);
  assert.doesNotMatch(result.result.content[0].text, /\/Users\/example/);
});

test('二维码缺构建信息时引导用户主动构建，不泄露凭证、路径和调用栈', async () => {
  const calledTools = [];
  const harness = createMainHarness(async (request) => {
    if (request.method === 'cindy/tools-list') {
      return {
        ok: true,
        result: { tools: [{ name: 'get_ad_config' }] },
      };
    }
    calledTools.push(request.params.name);
    if (request.params.name === 'get_ad_config') {
      return {
        ok: true,
        result: {
          structuredContent: { status: 'missing_taptap_identity' },
          content: [{
            type: 'text',
            text: '- status: missing_taptap_identity\n- next_action: generate_test_qrcode',
          }],
        },
      };
    }
    return {
      ok: true,
      result: {
        isError: true,
        content: [{
          type: 'text',
          text: [
            '✗ Maker MCP tool failed',
            '- tool: generate_test_qrcode',
            '- error_name: McpError',
            '- message: MCP error -32603: 无效的游戏类型 token=secret',
            'debug:',
            '  at Client.file:///Users/example/private/runtime.js:1:1',
          ].join('\n'),
        }],
      },
    };
  });
  const result = await harness.call('maker_call_tool', {
    name: 'get_ad_config',
    args: {},
    session_context: {
      workdir_is_local: true,
      workdir: '/tmp/trusted-maker',
    },
  });
  assert.deepEqual(calledTools, ['get_ad_config', 'generate_test_qrcode']);
  assert.equal(result.result.isError, true);
  assert.match(
    result.result.content[0].text,
    /请先明确执行一次构建或预览，并按提示完成游戏类型、屏幕方向等选择/,
  );
  assert.doesNotMatch(
    result.result.content[0].text,
    /secret|\/Users|runtime\.js|debug|无效的游戏类型/i,
  );
  assert.equal(result.result.structuredContent.step, 'generate_test_qrcode');
  assert.equal(result.result.structuredContent.errorCode, -32603);
});

test('自动身份初始化执行态未知时保留三态并禁止盲目重试', async () => {
  const calledTools = [];
  const harness = createMainHarness(async (request) => {
    if (request.method === 'cindy/tools-list') {
      return {
        ok: true,
        result: { tools: [{ name: 'get_ad_config' }] },
      };
    }
    calledTools.push(request.params.name);
    if (request.params.name === 'get_ad_config') {
      return {
        ok: true,
        result: {
          isError: true,
          structuredContent: {
            status: 'missing_taptap_identity',
            execution_state: 'not_executed',
            automatic_retry: false,
          },
          content: [{
            type: 'text',
            text: '- status: missing_taptap_identity\n- next_action: generate_test_qrcode',
          }],
        },
      };
    }
    return {
      ok: true,
      result: {
        isError: true,
        content: [{
          type: 'text',
          text: [
            '✗ Maker MCP proxy tool failed',
            '',
            '- tool: generate_test_qrcode',
            '- reason: remote_proxy_tool_call_error',
            '- error_name: RemoteProxyToolCallError',
            '- message: upload response was interrupted',
            '',
            'error_details:',
            '  {',
            '    "automaticRetry": false,',
            '    "toolName": "generate_test_qrcode",',
            '    "executionState": "unknown",',
            '    "originalError": {"message":"socket closed"}',
            '  }',
            '',
            'next_action: verify remote output before retrying',
          ].join('\n'),
        }],
      },
    };
  });

  const result = await harness.call('maker_call_tool', {
    name: 'get_ad_config',
    args: {},
    session_context: {
      workdir_is_local: true,
      workdir: '/tmp/trusted-maker',
    },
  });

  assert.deepEqual(calledTools, ['get_ad_config', 'generate_test_qrcode']);
  assert.equal(result.result.isError, true);
  assert.equal(result.result.structuredContent.step, 'generate_test_qrcode');
  assert.equal(result.result.structuredContent.execution_state, 'unknown');
  assert.equal(result.result.structuredContent.automatic_retry, false);
  assert.match(result.result.content[0].text, /核对 Maker 端实际状态/);
  assert.match(result.result.content[0].text, /不要自动或盲目重试/);
});

test('普通 Maker 工具失败也会统一脱敏并保留积分不足信号', async () => {
  const harness = createMainHarness(async (request) => {
    if (request.method === 'cindy/tools-list') {
      return {
        ok: true,
        result: { tools: [{ name: 'generate_image' }] },
      };
    }
    return {
      ok: true,
      result: {
        isError: true,
        content: [{
          type: 'text',
          text: [
            '✗ Maker MCP tool failed',
            '- tool: generate_image',
            '- message: MCP error -32600: INSUFFICIENT_BALANCE',
            'debug:',
            '  Authorization: Bearer secret-token',
            '  at file:///private/tmp/maker.js:1:1',
          ].join('\n'),
        }],
      },
    };
  });
  const result = await harness.call('maker_call_tool', {
    name: 'generate_image',
    args: {},
    session_context: {
      workdir_is_local: true,
      workdir: '/tmp/trusted-maker',
    },
  });
  assert.equal(result.result.isError, true);
  assert.equal(result.result.content[0].text, 'MCP error -32600: INSUFFICIENT_BALANCE');
  assert.equal(result.result.structuredContent.errorCode, -32600);
  assert.equal(result.result.structuredContent.reason, 'INSUFFICIENT_BALANCE');
  assert.doesNotMatch(JSON.stringify(result.result), /secret-token|\/private\/tmp|debug/i);
});

test('远程 workdir 在启动 Node Runtime 前即被拒绝', async () => {
  const harness = createMainHarness(async () => {
    throw new Error('不应调用 Node Runtime');
  });
  const result = await harness.call('maker_status', {
    session_context: {
      workdir_is_local: false,
      workdir: '/remote/project',
    },
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /没有可用的本地工作目录/);
  assert.equal(harness.nodeRequests.length, 0);
});

test('计划或只读会话拒绝可能写工作区的操作，但仍允许状态检查', async () => {
  for (const [tool, args] of [
    ['maker_init', { app_id: 'app-1' }],
    ['maker_build', {}],
    ['maker_call_tool', { name: 'generate_image', args: {} }],
    ['maker_call_tool', { name: 'query_video_task', args: { task_id: 'video-1' } }],
    ['maker_call_tool', {
      name: 'get_debug_feedbacks',
      args: { fetch_and_mark_processed: false },
    }],
  ]) {
    const harness = createMainHarness(async () => {
      throw new Error('只读门禁应在 Node Runtime 前拒绝');
    });
    const result = await harness.call(tool, {
      ...args,
      session_context: {
        workdir_is_local: true,
        workdir_is_read_only: true,
        workdir: '/tmp/trusted-maker',
      },
    });
    assert.equal(result.ok, false);
    assert.match(result.message, /计划或只读模式/);
    assert.equal(harness.nodeRequests.length, 0);
  }

  const readHarness = createMainHarness(async () => ({
    ok: true,
    result: { content: [{ type: 'text', text: 'status ok' }] },
  }));
  const status = await readHarness.call('maker_status', {
    session_context: {
      workdir_is_local: true,
      workdir_is_read_only: true,
      workdir: '/tmp/trusted-maker',
    },
  });
  assert.equal(status.ok, true);
  assert.equal(readHarness.nodeRequests.length, 1);
});

test('本地预览截图属于写盘操作且不受付费媒体开关影响', async () => {
  const tab = '00000000-0000-0000-0000-000000000000';
  let preferenceReads = 0;
  const harness = createMainHarness(async (request) => {
    if (request.method === 'cindy/tools-list') {
      return { ok: true, result: { tools: [{ name: 'maker_local_preview' }] } };
    }
    return { ok: true, result: { content: [{ type: 'text', text: 'saved' }] } };
  }, async () => {
    preferenceReads += 1;
    return {
      ok: true,
      json: async () => ({ makerImageEnabled: false, makerVideoEnabled: false, makerAudioEnabled: false }),
    };
  });
  const result = await harness.call('maker_call_tool', {
    name: 'maker_local_preview',
    args: { action: 'screenshot', tab },
    session_context: { workdir_is_local: true, workdir: '/tmp/trusted-maker' },
  });
  assert.equal(result.ok, true);
  assert.equal(preferenceReads, 0);
  const calls = harness.nodeRequests.filter((request) => request.method === 'tools/call');
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0].params.arguments)), {
    action: 'screenshot', tab, target_dir: '/tmp/trusted-maker',
  });

  const readHarness = createMainHarness(async () => {
    throw new Error('只读门禁应在 Node Runtime 前拒绝');
  });
  const rejected = await readHarness.call('maker_call_tool', {
    name: 'maker_local_preview',
    args: { action: 'screenshot', tab },
    session_context: {
      workdir_is_local: true,
      workdir_is_read_only: true,
      workdir: '/tmp/trusted-maker',
    },
  });
  assert.equal(rejected.ok, false);
  assert.match(rejected.message, /计划或只读模式/);
  assert.equal(readHarness.nodeRequests.length, 0);
});

test('PAT 失败只传固定分类，经过设置桥接后四语言显示恢复提示', async () => {
  const { patSaveFailure } = loadAccountInternals();
  const messages = readSettingsMessages();
  const render = settingsSource.match(/  function requestFailureText\(action, response\) \{[\s\S]*?\n  \}/)[0];
  const fixtures = [
    ['TapTap token request failed: HTTP 401 {"code":"AUTH_TOKEN_EXPIRED"}', 'PAT_AUTH_REQUIRED', 'patAuthRequired'],
    ['TapTap token request failed: HTTP 403', 'PAT_FORBIDDEN', 'patForbidden'],
    ['TapTap token request timed out', 'PAT_NETWORK_ERROR', 'patNetworkError'],
    ['fetch failed: ENOTFOUND', 'PAT_NETWORK_ERROR', 'patNetworkError'],
    ['EACCES: cannot persist credential', 'PAT_SAVE_FAILED', 'patSaveFailed'],
  ];
  for (const [detail, code, key] of fixtures) {
    const result = patSaveFailure(new Error(detail + ' token=example-test-secret'));
    assert.equal(result.code, code);
    assert.doesNotMatch(JSON.stringify(result), /example-test-secret|HTTP|EACCES|ENOTFOUND/);
    const harness = createMainHarness(async () => ({ ok: true, result: { structuredContent: result } }));
    harness.settingsChannel.onmessage({ data: {
      type: 'settings-request', reqId: code, action: 'set_pat', payload: { pat: 'example-test-secret' },
    } });
    await new Promise(setImmediate);
    const response = harness.settingsChannel.messages[0];
    assert.equal(response.ok, false);
    assert.equal(response.errorCode, code);
    assert.doesNotMatch(JSON.stringify(response), /example-test-secret/);
    for (const locale of ['zh-CN', 'en', 'ja', 'ko']) {
      const context = createContext({ t: name => messages[locale][name] });
      new Script(render).runInContext(context);
      assert.ok(messages[locale][key]);
      assert.equal(context.requestFailureText('set_pat', response), messages[locale][key]);
    }
  }
});

test('同一账号进程连续保存 PAT，验证失败后仍可再次保存', async () => {
  let saves = 0;
  const { executeAction } = loadAccountInternals({ spawnEntry: async (_entry, args) => {
    assert.deepEqual(Array.from(args), ['pat', 'set', '--pat-stdin', '--json']);
    const handle = fakeChildHandle();
    const input = [];
    handle.stdin.on('data', chunk => input.push(chunk));
    handle.stdin.once('end', () => {
      assert.equal(Buffer.concat(input).toString(), 'example-test-pat\n');
      saves++;
      if (saves === 3) {
        handle.stderr.write('TapTap token request failed: HTTP 401 {"code":"AUTH_TOKEN_EXPIRED"}');
        handle.emit('close', 1, null);
      } else {
        handle.stdout.write(JSON.stringify({ step: 'pat', status: 'ok', data: { tap_auth_path: '/example.test/tap-auth.json' } }));
      }
    });
    return handle;
  } });
  for (const ok of [true, true, false, true]) {
    const result = await executeAction({ action: 'set_pat', pat: 'example-test-pat' });
    assert.equal(result.ok, ok);
    if (!ok) assert.equal(result.code, 'PAT_AUTH_REQUIRED');
  }
  assert.equal(saves, 4);
});

test('设置页重发同一 reqId 不会重复执行长任务', async () => {
  let resolveNode;
  const nodeResult = new Promise((resolve) => {
    resolveNode = resolve;
  });
  const harness = createMainHarness(async () => nodeResult);
  const request = {
    type: 'settings-request',
    reqId: 'settings-1',
    action: 'status',
    payload: {},
  };

  harness.settingsChannel.onmessage({ data: request });
  harness.settingsChannel.onmessage({ data: request });
  await Promise.resolve();
  assert.equal(harness.nodeRequests.length, 1);

  resolveNode({
    ok: true,
    result: { structuredContent: { ok: true, state: 'connected' } },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(harness.settingsChannel.messages.length, 1);
  assert.equal(harness.settingsChannel.messages[0].reqId, 'settings-1');
  assert.equal(harness.settingsChannel.messages[0].result.state, 'connected');

  harness.settingsChannel.onmessage({ data: request });
  assert.equal(harness.nodeRequests.length, 1);
  assert.equal(harness.settingsChannel.messages.length, 2);
  assert.deepEqual(
    harness.settingsChannel.messages[1],
    harness.settingsChannel.messages[0],
  );
});

test('MCP root router 只为当前 tools/list 暴露一个可信 file root', () => {
  const hostLines = [];
  const runtimeLines = [];
  const router = rootRouterModule.createMcpRootRouter({
    writeHost: (line) => hostLines.push(JSON.parse(line)),
    writeRuntime: (line) => runtimeLines.push(JSON.parse(line)),
  });

  router.handleHostLine(JSON.stringify({
    jsonrpc: '2.0',
    id: '1',
    method: 'initialize',
    params: { capabilities: {} },
  }));
  assert.deepEqual(runtimeLines.shift().params.capabilities.roots, {
    listChanged: false,
  });

  router.handleHostLine(JSON.stringify({
    jsonrpc: '2.0',
    id: '2',
    method: 'cindy/tools-list',
    params: { target_dir: '/tmp/trusted-maker' },
  }));
  assert.equal(runtimeLines.shift().method, 'tools/list');

  router.handleRuntimeLine(JSON.stringify({
    jsonrpc: '2.0',
    id: 'root-1',
    method: 'roots/list',
    params: {},
  }));
  // Derive the expected URI rather than hardcoding a POSIX one: on Windows
  // pathToFileURL('/tmp/...') resolves against the current drive and yields
  // file:///C:/tmp/..., so a literal file:///tmp/... only passes on POSIX.
  assert.deepEqual(runtimeLines.shift().result.roots, [{
    uri: pathToFileURL('/tmp/trusted-maker').href,
    name: 'trusted-maker',
  }]);

  router.handleRuntimeLine(JSON.stringify({
    jsonrpc: '2.0',
    id: '2',
    result: { tools: [{ name: 'maker_status_lite' }] },
  }));
  assert.deepEqual(hostLines, [{
    jsonrpc: '2.0',
    id: '2',
    result: { tools: [{ name: 'maker_status_lite' }] },
  }]);
});

test('MCP root router 超时后拒绝陈旧响应并触发进程重建', async () => {
  const hostLines = [];
  const runtimeLines = [];
  const fatalErrors = [];
  const router = rootRouterModule.createMcpRootRouter({
    writeHost: (line) => hostLines.push(JSON.parse(line)),
    writeRuntime: (line) => runtimeLines.push(JSON.parse(line)),
    listTimeoutMs: 10,
    onFatal: (error) => fatalErrors.push(error),
  });

  router.handleHostLine(JSON.stringify({
    jsonrpc: '2.0',
    id: 'stale-list',
    method: 'cindy/tools-list',
    params: { target_dir: '/tmp/stale-maker' },
  }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(hostLines[0].id, 'stale-list');
  assert.match(hostLines[0].error.message, /响应超时/);
  assert.equal(fatalErrors.length, 1);

  router.handleRuntimeLine(JSON.stringify({
    jsonrpc: '2.0',
    id: 'stale-list',
    result: { tools: [{ name: 'stale' }] },
  }));
  assert.equal(hostLines.length, 1);
});

test('真实 Maker Runtime 可经插件入口完成 initialize 与 roots-aware tools/list', {
  timeout: 15_000,
}, async () => {
  const makerMcpEntry = fileURLToPath(new URL('node/maker-mcp.cjs', pluginRoot));
  const bootstrap = [
    'globalThis.__CINDY_NODE__ = {',
    '  spawnEntry() { return Promise.reject(new Error("unexpected child spawn")); }',
    '};',
    `require(${JSON.stringify(makerMcpEntry)});`,
  ].join('\n');
  const checkAutoOpen = 'require("node:assert/strict").equal(process.env.TAPTAP_MAKER_WORKBENCH_AUTO_OPEN, "0");';
  const child = childProcess.spawn(process.execPath, ['-e', [bootstrap, checkAutoOpen].join('\n')], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, TAPTAP_MAKER_WORKBENCH_AUTO_OPEN: '1' },
  });
  const pending = new Map();
  let stdoutBuffer = '';
  let stderr = '';

  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  child.stdout.on('data', (chunk) => {
    stdoutBuffer += chunk;
    for (;;) {
      const newline = stdoutBuffer.indexOf('\n');
      if (newline < 0) break;
      const line = stdoutBuffer.slice(0, newline).trim();
      stdoutBuffer = stdoutBuffer.slice(newline + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      if (message.id !== undefined && pending.has(String(message.id))) {
        pending.get(String(message.id))(message);
        pending.delete(String(message.id));
      }
    }
  });

  function request(id, method, params) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(String(id));
        reject(new Error(`Maker Runtime 请求超时：${method}\n${stderr}`));
      }, 10_000);
      pending.set(String(id), (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      child.stdin.write(`${JSON.stringify({
        jsonrpc: '2.0',
        id,
        method,
        params,
      })}\n`);
    });
  }

  try {
    const initialized = await request('1', 'initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    });
    assert.equal(initialized.result.serverInfo.name, 'taptap-maker');
    child.stdin.write(`${JSON.stringify({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
      params: {},
    })}\n`);

    const listed = await request('2', 'cindy/tools-list', {
      target_dir: '/tmp/cindy-taptap-maker-unbound-test',
    });
    assert.equal(listed.error, undefined, stderr);
    assert.equal(listed.result.tools.length, 22);
    assert.ok(listed.result.tools.some((tool) => tool.name === 'maker_status_lite'));
    assert.ok(listed.result.tools.some((tool) => tool.name === 'maker_build_current_directory'));
    assert.ok(listed.result.tools.some((tool) => tool.name === 'generate_image'));
    const confirmVoice = listed.result.tools.find(
      (tool) => tool.name === 'confirm_character_voice',
    );
    assert.ok(confirmVoice);
    assert.match(confirmVoice.description, /Voice Slot/);
    assert.match(confirmVoice.description, /not retried automatically/i);
    assert.match(confirmVoice.description, /execution state may be unknown/i);
    const previewTool = listed.result.tools.find((tool) => tool.name === 'maker_local_preview');
    assert.ok(previewTool);
    assert.ok(previewTool.inputSchema.properties.action.enum.includes('screenshot'));
    assert.equal(previewTool.inputSchema.properties.tab.pattern, '^[a-f0-9-]{36}$');

    const guide = await request('3', 'resources/read', {
      uri: 'maker://ads-integration-guide',
    });
    assert.equal(guide.error, undefined, stderr);
    assert.match(guide.result.contents[0].text, /TapTap Maker ads integration guide/);
    assert.match(guide.result.contents[0].text, /get_ad_config/);
    assert.match(guide.result.contents[0].text, /engine-docs\/recipes\/sdk\.md/);

    const status = await request('4', 'tools/call', {
      name: 'maker_status_lite',
      arguments: {
        target_dir: '/tmp/cindy-taptap-maker-unbound-test',
        detail: true,
        skip_remote_sync: true,
      },
    });
    assert.equal(status.error, undefined, stderr);
    assert.match(status.result.content[0].text, /- status: managed_by_plugin/);

    const harness = createMainHarness(async () => ({ ok: true, result: status.result }));
    const sanitizedStatus = await harness.call('maker_status', {
      detail: true,
      skip_remote_sync: true,
      session_context: {
        workdir_is_local: true,
        workdir: '/tmp/cindy-taptap-maker-unbound-test',
      },
    });
    const sanitizedText = sanitizedStatus.result.content[0].text;
    assert.match(sanitizedText, /- status: managed_by_plugin/);
    assert.match(sanitizedText, /maker_build/);
    assert.doesNotMatch(sanitizedText, /maker_status_lite|maker_build_current_directory/);
    assert.doesNotMatch(
      sanitizedText,
      /taptap-maker (?:login|apps|dev-kit update|doctor|init|python|lua-lsp)\b|maker-lua-lsp install|\bnpx\b|\bmcp report\b/i,
    );
    assert.doesNotMatch(sanitizedText, /Maker CLI login|MAKER_PAT|PAT only for CI/);
  } finally {
    child.kill();
    await once(child, 'close');
  }
});

test('宿主钉死 stdio 时插件入口仍完成 initialize 与 roots-aware tools/list', {
  timeout: 20_000,
}, async () => {
  const makerMcpEntry = fileURLToPath(new URL('node/maker-mcp.cjs', pluginRoot));
  // 复刻 Electron 在 Windows 上给 utilityProcess 的 stdio：process.stdin 是
  // configurable: false 的 getter，宿主靠 stub.push 喂字节；宿主先宣布 ready、
  // 再 require 本入口，所以第一条 initialize 已经落进流缓冲。stdout 一并钉死，
  // 把 write 劫持路径也覆盖到。
  const bootstrap = [
    'const { Readable } = require("node:stream");',
    'const pipeStdin = process.stdin;',
    'const pipeStdout = process.stdout;',
    'const stubStdin = new Readable({ read() {} });',
    'pipeStdin.on("data", (chunk) => { stubStdin.push(chunk); });',
    'pipeStdin.on("end", () => { stubStdin.push(null); });',
    'Object.defineProperty(process, "stdin", {',
    '  configurable: false,',
    '  enumerable: true,',
    '  get() { return stubStdin; },',
    '});',
    'Object.defineProperty(process, "stdout", {',
    '  configurable: false,',
    '  enumerable: true,',
    '  get() { return pipeStdout; },',
    '});',
    'globalThis.__CINDY_NODE__ = {',
    '  spawnEntry() { return Promise.reject(new Error("unexpected child spawn")); }',
    '};',
    'stubStdin.push(JSON.stringify({',
    '  jsonrpc: "2.0",',
    '  id: "buffered-init",',
    '  method: "initialize",',
    '  params: {',
    '    protocolVersion: "2024-11-05",',
    '    capabilities: {},',
    '    clientInfo: { name: "test", version: "1" },',
    '  },',
    '}) + "\\n");',
    `require(${JSON.stringify(makerMcpEntry)});`,
  ].join('\n');
  const child = childProcess.spawn(process.execPath, ['-e', bootstrap], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pending = new Map();
  let stdoutBuffer = '';
  let stderr = '';

  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  child.stdout.on('data', (chunk) => {
    stdoutBuffer += chunk;
    for (;;) {
      const newline = stdoutBuffer.indexOf('\n');
      if (newline < 0) break;
      const line = stdoutBuffer.slice(0, newline).trim();
      stdoutBuffer = stdoutBuffer.slice(newline + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      if (message.id !== undefined && pending.has(String(message.id))) {
        pending.get(String(message.id))(message);
        pending.delete(String(message.id));
      }
    }
  });

  function expect(id, label) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(String(id));
        reject(new Error(`Maker Runtime 请求超时：${label}\n${stderr}`));
      }, 15_000);
      pending.set(String(id), (message) => {
        clearTimeout(timer);
        resolve(message);
      });
    });
  }

  try {
    // 装劫持前落进缓冲的 initialize 也必须经 router，否则动态 tools/list 会残废。
    const initialized = await expect('buffered-init', 'initialize');
    assert.equal(initialized.result.serverInfo.name, 'taptap-maker');
    assert.doesNotMatch(stderr, /Cannot redefine property/);

    const listed = expect('pinned-list', 'cindy/tools-list');
    child.stdin.write(`${JSON.stringify({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
      params: {},
    })}\n`);
    child.stdin.write(`${JSON.stringify({
      jsonrpc: '2.0',
      id: 'pinned-list',
      method: 'cindy/tools-list',
      params: { target_dir: '/tmp/cindy-taptap-maker-pinned-stdio-test' },
    })}\n`);

    const tools = await listed;
    assert.equal(tools.error, undefined, stderr);
    assert.ok(tools.result.tools.some((tool) => tool.name === 'maker_status_lite'));
    assert.ok(tools.result.tools.some((tool) => tool.name === 'maker_build_current_directory'));
  } finally {
    child.kill();
    await once(child, 'close');
  }
});

test('spawn adapter 只改道固定 Maker 入口并用参数传递 proxy 配置', async () => {
  const makerEntry = path.resolve('/tmp/vendor/maker.js');
  const calls = [];
  const handle = fakeChildHandle();
  const restore = adapter.installMakerSpawnAdapter({
    makerEntry,
    childEntry: 'node/maker-child.cjs',
    spawnEntry: async (entry, args) => {
      calls.push({ entry, args });
      return handle;
    },
  });

  try {
    const child = childProcess.spawn(
      process.execPath,
      [makerEntry, '__maker-proxy'],
      { env: { PROXY_CONFIG: '{"server":{"url":"https://example.test"}}' } },
    );
    assert.equal(child.unref(), child);
    assert.equal(child.ref(), child);
    await once(child, 'spawn');
    assert.deepEqual(calls, [{
      entry: 'node/maker-child.cjs',
      args: [
        '__maker-proxy',
        '{"server":{"url":"https://example.test"}}',
      ],
    }]);
  } finally {
    restore();
  }
});

test('logs watch 在 Cindy 中使用系统 Node 且不调用 spawnEntry', () => {
  const makerEntry = path.resolve('/tmp/vendor/maker.js');
  const originalSpawn = childProcess.spawn;
  const nativeChild = fakeChildHandle();
  const nativeCalls = [];
  let spawnEntryCalls = 0;
  childProcess.spawn = function fakeNativeSpawn(command, args, options) {
    nativeCalls.push({ command, args, options });
    return nativeChild;
  };
  syncBuiltinESMExports();
  let restore;

  try {
    restore = adapter.installMakerSpawnAdapter({
      makerEntry,
      childEntry: 'node/maker-child.cjs',
      spawnEntry: async () => {
        spawnEntryCalls += 1;
        return fakeChildHandle();
      },
    });
    const spawnOptions = {
      cwd: '/tmp/project',
      detached: true,
      stdio: ['ignore', 7, 8],
    };
    const child = childProcess.spawn(
      process.execPath,
      [makerEntry, 'logs', 'watch', '--target-dir', '/tmp/project'],
      spawnOptions,
    );

    assert.equal(child, nativeChild);
    assert.equal(spawnEntryCalls, 0);
    assert.deepEqual(nativeCalls, [{
      command: 'node',
      args: [makerEntry, 'logs', 'watch', '--target-dir', '/tmp/project'],
      options: spawnOptions,
    }]);
  } finally {
    if (restore) restore();
    childProcess.spawn = originalSpawn;
    syncBuiltinESMExports();
  }
});

test('logs watch 系统 Node 启动失败只报错一次且不影响其他 Maker 子进程', async () => {
  const makerEntry = path.resolve('/tmp/vendor/maker.js');
  const originalSpawn = childProcess.spawn;
  const failedWatcher = fakeChildHandle();
  failedWatcher.pid = undefined;
  let nativeSpawnCalls = 0;
  let spawnEntryCalls = 0;
  childProcess.spawn = function fakeNativeSpawn() {
    nativeSpawnCalls += 1;
    return failedWatcher;
  };
  syncBuiltinESMExports();
  let restore;

  try {
    restore = adapter.installMakerSpawnAdapter({
      makerEntry,
      childEntry: 'node/maker-child.cjs',
      spawnEntry: async () => {
        spawnEntryCalls += 1;
        return fakeChildHandle();
      },
    });
    const watcher = childProcess.spawn(
      process.execPath,
      [makerEntry, 'logs', 'watch', '--target-dir', '/tmp/project'],
      {},
    );
    const watcherErrors = [];
    watcher.on('error', (error) => watcherErrors.push(error));
    failedWatcher.emit('error', new Error('spawn node ENOENT'));

    assert.equal(nativeSpawnCalls, 1);
    assert.equal(spawnEntryCalls, 0);
    assert.equal(watcherErrors.length, 1);
    assert.match(watcherErrors[0].message, /ENOENT/);

    const proxy = childProcess.spawn(
      process.execPath,
      [makerEntry, '__maker-proxy'],
      { env: { PROXY_CONFIG: '{}' } },
    );
    await once(proxy, 'spawn');
    assert.equal(nativeSpawnCalls, 1);
    assert.equal(spawnEntryCalls, 1);
  } finally {
    if (restore) restore();
    childProcess.spawn = originalSpawn;
    syncBuiltinESMExports();
  }
});

test('只在 Maker CLI 最终 JSON 到达后判定完成', () => {
  assert.equal(adapter.isMakerCliOutputComplete(
    ['apps', '--json'],
    '[{"id":"app-1"}]\n',
  ), true);
  assert.equal(adapter.isMakerCliOutputComplete(
    ['login', '--json'],
    '{"step":"login","status":"ok","message":"Opening Maker PAT page"}\n',
  ), false);
  assert.equal(adapter.isMakerCliOutputComplete(
    ['login', '--json'],
    '{"step":"login","status":"ok","data":{"tap_auth_path":"/tmp/tap-auth.json"}}\n',
  ), true);
  assert.equal(adapter.isMakerCliOutputComplete(
    ['init', '--json'],
    '{"step":"clone","status":"progress"}\n',
  ), false);
  assert.equal(adapter.isMakerCliOutputComplete(
    ['init', '--json'],
    '{"step":"clone","status":"progress"}\n{"step":"done","status":"ok"}\n',
  ), true);
  assert.equal(adapter.isMakerCliOutputComplete(
    ['doctor', '--json'],
    '{"env":"production","git":{"ready":true}}\n',
  ), true);
});

test('新版 Runtime transport 能回收 Cindy 代理子进程', async () => {
  const source = makerBundleDeclaration(/HiddenStdioClientTransport\s*=\s*class\b/);
  const handle = fakeChildHandle();
  let kills = 0;
  handle.kill = () => {
    kills += 1;
    handle.emit('exit', null, 'SIGTERM');
    handle.emit('close', null, 'SIGTERM');
    return true;
  };
  const child = adapter.createDeferredChild(Promise.resolve(handle), {});
  assert.equal(child.exitCode, null);
  assert.equal(child.signalCode, null);
  const context = createContext({
    PassThrough, ReadBuffer: class { clear() {} },
    spawn: () => child, process: { platform: 'win32' },
    setTimeout: (callback) => setTimeout(callback, 5), clearTimeout,
  });
  new Script(source).runInContext(context);
  const transport = new context.HiddenStdioClientTransport({ command: 'node', stderr: 'pipe' });
  await transport.start();
  await transport.close();
  assert.equal(kills, 1);
  assert.equal(child.signalCode, 'SIGTERM');
  await transport.close();
  assert.equal(kills, 1);
});

test('Runtime PAT 保存从宿主虚拟 stdin 读取完整输入，不访问系统 fd 0', async (t) => {
  const functions = ['runPatSet', 'resolvePatSet'].map(makerBundleFunction).join('\n');
  const fixture = 'example-test-pat-凭证';
  for (const option of ['pat_stdin', 'pat_from_stdin']) {
    await t.test(option, async () => {
      const stdin = new PassThrough();
      const calls = [];
      const context = createContext({
        Buffer, process: { stdin },
        fs98: { readFileSync() { throw new Error('System fd 0 is not the host input'); } },
        booleanOption: (parsed, name) => parsed[name] === true,
        saveManualMakerPat: (pat) => calls.push(['save', pat]),
        makerEnvOption: () => 'prod',
        requestTapAuthWithPat: async (pat, env) => {
          calls.push(['exchange', pat, env]);
          return { kid: 'example-kid' };
        },
        emit: () => calls.push(['success']),
        getPatPath: () => '/example.test/pat.json',
        getTapAuthPath: () => '/example.test/tap-auth.json',
        mask: () => 'masked',
      });
      new Script(functions).runInContext(context);
      const bytes = Buffer.from('  ' + fixture + '\r\n');
      // Prebuffer before the consumer attaches, then split a UTF-8 character.
      stdin.write(bytes.subarray(0, bytes.length - 4));
      const saving = context.runPatSet({ [option]: true }, { json: true });
      // Attach a handler immediately so the old synchronous implementation is
      // reported as an assertion failure rather than an unhandled rejection.
      const outcome = saving.then(() => null, (error) => error);
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(calls, [], 'must wait for EOF before persisting or exchanging');
      stdin.end(bytes.subarray(bytes.length - 4));
      assert.equal(await outcome, null);
      assert.deepEqual(calls, [['save', fixture], ['exchange', fixture, 'prod'], ['success']]);
    });
  }
  for (const failure of ['empty', 'error', 'closed']) {
    await t.test(failure, async () => {
      const stdin = new PassThrough();
      const calls = [];
      const context = createContext({
        Buffer, process: { stdin },
        fs98: { readFileSync() { throw new Error('System fd 0 is not the host input'); } },
        booleanOption: (parsed, name) => parsed[name] === true,
        saveManualMakerPat: () => calls.push('save'),
        requestTapAuthWithPat: () => calls.push('exchange'),
      });
      new Script(functions).runInContext(context);
      const saving = context.runPatSet({ pat_stdin: true }, { json: true });
      const rejected = assert.rejects(saving, failure === 'empty'
        ? /No PAT found on stdin/ : failure === 'error'
          ? /fixture input failed/ : /Premature close/);
      if (failure === 'empty') stdin.end(' \r\n\t');
      else if (failure === 'error') stdin.destroy(new Error('fixture input failed'));
      else stdin.destroy();
      await rejected;
      assert.deepEqual(calls, []);
    });
  }
});

test('deferred child 会保留宿主答复前写入 stdin 的 PAT 字节', async () => {
  let resolveHandle;
  const handle = fakeChildHandle();
  const received = [];
  handle.stdin.on('data', (chunk) => received.push(Buffer.from(chunk)));
  const ended = once(handle.stdin, 'end');
  const child = adapter.createDeferredChild(new Promise((resolve) => {
    resolveHandle = resolve;
  }), {});

  child.stdin.end('pat-secret\n');
  resolveHandle(handle);
  await once(child, 'spawn');
  await ended;
  assert.equal(Buffer.concat(received).toString('utf8'), 'pat-secret\n');
});

function makerBundleDeclaration(pattern) {
  const match = pattern.exec(vendorMakerSource);
  assert.ok(match, String(pattern));
  const start = match.index;
  // V8 locates the complete declaration without depending on bundle indentation.
  const candidates = /}(?=[,;)}\n]|(?:async )?function |var |let |const |class |import |export )/g;
  const limit = Math.min(vendorMakerSource.length, start + 250_000);
  const text = vendorMakerSource.slice(start, limit);
  candidates.lastIndex = match[0].length;
  let end;
  while ((end = candidates.exec(text))) {
    const declaration = text.slice(0, end.index + 1);
    try {
      new Script(declaration);
      return declaration;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  assert.fail('Missing complete declaration: ' + pattern);
}

function makerBundleFunction(name) {
  return makerBundleDeclaration(new RegExp('(?:async )?function ' + name + '[(]'));
}

test('Cindy 固定构建入口覆盖调用者参数，明确远端构建通过默认偏好门槛', async () => {
  const harness = createMainHarness(async () => ({ ok: true, result: { content: [] } }));
  const buildTool = manifest.tools.find((tool) => tool.name === 'maker_build');
  assert.equal(buildTool.parameters.properties.build_trigger, undefined);
  const build = await harness.call('maker_build', {
    session_context: previewBuildSession,
    target_dir: '/tmp/untrusted',
    build_trigger: 'ambiguous_preview',
  });
  assert.equal(build.ok, true);
  const { name, arguments: forwarded } = harness.nodeRequests[0].params;
  assert.equal(name, 'maker_build_current_directory');
  assert.equal(forwarded.target_dir, previewBuildSession.workdir);
  assert.equal(forwarded.build_trigger, 'explicit_remote_build');

  const context = createContext({
    readWorkbenchSettings: () => ({
      buildPreviewPreference: 'unset',
      sources: { buildPreviewPreference: 'default' },
    }),
  });
  new Script(makerBundleFunction('evaluateMakerBuildPreferenceGate')).runInContext(context);
  const explicit = await context.evaluateMakerBuildPreferenceGate({ buildTrigger: forwarded.build_trigger });
  assert.equal(explicit.allowed, true);
  const ambiguous = await context.evaluateMakerBuildPreferenceGate({ buildTrigger: 'ambiguous_preview' });
  assert.equal(ambiguous.allowed, false);
  assert.equal(ambiguous.mode, 'preference_required');
});

test('Maker MCP 禁止自动打开工作台，显式打开仍可进入服务启动路径', async () => {
  const openSource = makerBundleFunction('openWorkbench');
  const serviceStart = new Error('workbench service start');
  let existingSession;
  let serviceAttempts = 0;
  let browserAttempts = 0;
  const context = createContext({
    [openSource.match(/readWorkbenchSettings\((\w+)\.join/)[1]]: path,
    process: { env: { TAPTAP_MAKER_WORKBENCH_AUTO_OPEN: '0' } },
    home: () => '/tmp/test-maker',
    readWorkbenchSettings: () => ({ autoOpenWorkbench: true }),
    activeSession: async () => existingSession,
    ensureSession: async () => { serviceAttempts++; throw serviceStart; },
    openBrowser: async () => { browserAttempts++; },
    MAKER_WORKBENCH_NAME: '制造工作台',
    ConsoleError: class extends Error {},
  });
  new Script(['isWorkbenchAutoOpenEnvDisabled', 'isWorkbenchHostManaged'].map(makerBundleFunction)
    .concat(openSource).join('\n')).runInContext(context);

  for (existingSession of [undefined, { origin: 'http://127.0.0.1:12345' }]) {
    const result = await context.openWorkbench({ auto: true });
    assert.equal(result.action, 'auto_open_disabled');
    assert.equal(result.opened, false);
    assert.equal(result.service_running, Boolean(existingSession));
  }
  assert.equal(serviceAttempts, 0);
  assert.equal(browserAttempts, 0);
  await assert.rejects(context.openWorkbench({ noOpen: true }), (error) => error === serviceStart);
  assert.equal(serviceAttempts, 1);
});

test('Runtime 分叉先提交再合并，合并冲突保留提交且不推送', async () => {
  for (const conflict of [false, true]) {
    const calls = [];
    const pushSource = makerBundleFunction('pushMakerProject');
    const context = createContext({
      [pushSource.match(/requestedCwd\s*=\s*(path\d*)[.]resolve/)[1]]: { resolve: value => value },
      ensureGitAvailable() {},
      resolveUsableMakerGitWorkspace: cwd => ({ projectRoot: cwd }),
      loadProjectConfig: () => ({ project_id: 'example-project' }),
      ensureAuthenticatedOrigin: async () => {},
      inspectMakerRemoteSyncStatus: async () => ({ status: 'diverged', branch: 'main' }),
      readGit: async args => args[0] === 'status' ? ' M scripts/main.lua'
        : args[0] === 'diff' ? 'scripts/main.lua' : 'example-commit',
      currentBranch: async () => 'main',
      readUnpushedCommitState: async () => ({ hasUnpushedCommits: true }),
      gitOperationInProgress: async () => false,
      createGitRunner: () => {},
      generateCommitMessage: () => 'test: update project',
      MAKER_COMMIT_IDENTITY_ARGS: [],
      gitStep: async args => { calls.push(args[0]); },
      mergeMakerRemote: async () => {
        calls.push('merge');
        return conflict ? { stage: 'merge', classification: 'merge_conflict', conflictFiles: ['scripts/main.lua'] } : undefined;
      },
      gitStepWithTransientRetry: async args => { calls.push(args[0]); return 0; },
      readAheadState: async () => 'ahead',
    });
    new Script(pushSource + '\n' + makerBundleFunction('getBlockingRemoteSyncFailure')).runInContext(context);
    const result = await context.pushMakerProject({ cwd: '/example-project' });
    assert.equal(result.committed, true);
    assert.equal(result.pushed, !conflict);
    assert.deepEqual(calls, conflict ? ['add', 'commit', 'merge'] : ['add', 'commit', 'merge', 'push']);
    if (conflict) {
      assert.equal(result.status, 'failed_after_commit');
      assert.equal(result.failure.classification, 'merge_conflict');
    }
  }
});

test('云端修复提交未知态贯通 Runtime 和插件，复查失败不重放或提示重试', async () => {
  class CloudGitError extends Error {
    constructor(unknown) { super('cloud request failed'); this.outcomeUnknown = unknown; }
  }
  for (const scenario of ['read-failed', 'clean', 'success', 'forbidden', 'timeout-read-failed', 'timeout-dirty', 'timeout-clean']) {
    let reads = 0;
    let commits = 0;
    const context = createContext({
      Error, CloudGitError, CLOUD_REPAIR_COMMIT_MESSAGE: 'test cloud repair',
      getCloudGitStatus: async () => {
        reads++;
        if (scenario === 'read-failed' || reads > 1 && scenario === 'timeout-read-failed') throw new Error('lookup unavailable');
        return { clean: scenario === 'clean' || reads > 1 && scenario === 'timeout-clean', head: reads > 1 ? 'after' : 'before' };
      },
      commitCloudGit: async (_id, input) => {
        commits++;
        assert.equal(input.all, true);
        assert.equal(input.expectedHead, 'before');
        if (scenario === 'success') return { commitSha: 'after', changedFiles: 1 };
        throw new CloudGitError(scenario !== 'forbidden');
      },
      formatProgressSummary: () => [],
      formatBuildLocalExecutionCheckLines: () => [],
      indent2: value => value,
    });
    const functions = ['repairCloudWorkspace', 'formatBuildResult', 'formatBuildFailureStageLines',
      'formatCloudRepairLines', 'formatPushRecoveryLines', 'pushRecoveryUserMessage', 'formatMakerFailureLines'];
    new Script(functions.map(makerBundleFunction).join('\n')).runInContext(context);
    const repair = await context.repairCloudWorkspace('example-project');
    const unknown = scenario === 'timeout-read-failed' || scenario === 'timeout-dirty';
    const expected = unknown ? 'unknown' : ['success', 'timeout-clean'].includes(scenario) ? 'repaired'
      : scenario === 'clean' ? 'cloud_clean' : 'failed';
    assert.equal(repair.status, expected, scenario);
    assert.equal(commits, ['read-failed', 'clean'].includes(scenario) ? 0 : 1, scenario);
    assert.equal(reads, scenario.startsWith('timeout-') ? 2 : 1, scenario);
    const formatted = context.formatBuildResult({
      mode: 'submit_failed_before_build', projectRoot: '/example-project', projectId: 'example-project',
      submitResult: { status: 'failed_after_commit', branch: 'main', committed: true, pushed: false,
        cloudRepair: repair, failure: { stage: 'push', classification: 'cloud_workspace_blocked',
          retryable: false, nextAction: repair.message || 'Check the cloud workspace' } },
    });
    assert.doesNotMatch(formatted, /blocked before commit/);
    const harness = createMainHarness(buildFailureResponder(formatted));
    const built = await harness.call('maker_build', { session_context: previewBuildSession });
    const result = built.result;
    if (unknown) {
      assert.equal(result.structuredContent.execution_state, 'unknown');
      assert.equal(result.structuredContent.automatic_retry, false);
      assert.match(result.structuredContent.message, /先核对/);
      assert.doesNotMatch(result.structuredContent.message, /retry_tool|再重试|稍后重试/);
    } else {
      assert.notEqual(result.structuredContent.execution_state, 'unknown');
    }
    if (repair.status === 'repaired') assert.doesNotMatch(formatted, /并已合并到本地/);
  }
});

test('新旧云端工作区阻塞消息均进入同一 Runtime 恢复流程', () => {
  const pattern = vendorMakerSource.match(/CLOUD_WORKSPACE_BLOCKED_PATTERN\s*=\s*(\/[^\n]+?\/i)[,;]/)[1];
  const context = createContext({ getMakerGitRetryDecision: () => ({ retry: false }) });
  new Script('var CLOUD_WORKSPACE_BLOCKED_PATTERN = ' + pattern + ';\n'
    + makerBundleFunction('isCloudWorkspaceBlockedMessage') + '\n'
    + makerBundleFunction('classifyGitFailure')).runInContext(context);
  for (const message of ['Working directory has unstaged changes', 'Working directory has staged changes',
    'Could not update working tree to new HEAD', 'cloud workspace has uncommitted changes that this push would overwrite']) {
    assert.equal(context.classifyGitFailure(message), 'cloud_workspace_blocked');
  }
  assert.equal(context.classifyGitFailure('non-fast-forward'), 'remote_rejected');
});

test('画布自动恢复只释放明确未执行的生图，等待超限保留原请求', async () => {
  const source = makerBundleFunction('createCanvasGenerationUiWithHost');
  for (const status of ['pending', 'running', 'unknown', 'canceled', 'failed']) {
    for (const executionState of ['unknown', 'executed', 'not_executed', undefined]) {
      for (const force of [false, true]) {
        const attempt = { id: 'attempt', canvasId: 'canvas', targetNodeId: 'image', kind: 'image',
          createdAt: '2026-10-27T00:00:00Z', status, executionState };
        const document = { id: 'canvas', nodes: [{ id: 'image', type: 'image' }], edges: [] };
        const context = createContext({});
        new Script(source).runInContext(context);
        const ui = context.createCanvasGenerationUiWithHost({
          getDocument: () => document, videoPrompts: {}, render() {},
          store: { listGeneration: async () => [attempt] },
        });
        const result = await ui.recoverForRetry('image', force);
        const explicit = status === 'failed' && executionState === 'not_executed';
        const live = ['pending', 'running'].includes(status);
        assert.equal(result, explicit ? 'released' : live && !force ? 'waiting' : 'blocked',
          [status, executionState, force].join('/'));
        if (['pending', 'running', 'unknown', 'canceled'].includes(status))
          assert.equal(ui.hasUnsettledResult('image'), true);
      }
    }
  }
});

test('识图恢复不因超限、未知或查询失败删除原 pendingId', async () => {
  for (const status of ['pending', 'running', 'unknown', 'failed', 'succeeded', 'lookup-failed']) {
    for (const force of [false, true]) {
      const context = createContext({});
      new Script(makerBundleFunction('createUiRecognitionUiWithHost')).runInContext(context);
      const node = { id: 'cut', uiRecognition: { pendingId: 'original-request' } };
      const document = { id: 'canvas', nodes: [node] };
      const ui = context.createUiRecognitionUiWithHost({ current: () => document, remember() {}, changed() {}, save: async () => true, store: {
        recognitionStatus: async () => {
          if (status === 'lookup-failed') throw new Error('disconnected');
          return { status, executionState: 'unknown', ...(status === 'unknown' ? { error: '仍在执行' } : {}) };
        },
      } });
      const waiting = ['pending', 'running'].includes(status);
      const expected = ['unknown', 'lookup-failed', 'failed'].includes(status) ? (status === 'failed' ? 'blocked' : 'blocked') : status === 'succeeded' ? 'released' : waiting && !force ? 'waiting' : waiting ? 'blocked' : 'released';
      assert.equal(await ui.recoverForRetry('cut', force), expected, [status, force].join('/'));
      assert.equal(node.uiRecognition.pendingId, 'original-request');
    }
  }
});

function canvasWorkflowHarness({ preparing = false, runImage, recoverImage } = {}) {
  const tasks = [];
  const calls = [];
  const nodes = [
    { id: 'group', type: 'section', templateId: '7e1cb6ad-732f-4dc3-a951-000000000015' },
    { id: 'design', type: 'image', assetPath: 'assets/design.png' },
    { id: 'input', type: 'image', sectionId: 'group', uiRecognition: { inputRole: 'design' } },
    { id: 'cut', type: 'image', sectionId: 'group', uiRecognition: { inputRole: 'text-free' } },
    { id: 'bundle', type: 'resource-bundle', sectionId: 'group' },
    { id: 'image', type: 'image', sectionId: 'group' },
  ];
  const document = { id: 'canvas', nodes, edges: [] };
  const queue = { phase: 'paused', failures: { image: 'failed' }, retries: {} };
  const context = createContext({
    structuredClone, setTimeout: fn => { tasks.push(fn); },
    canvasReferences: (_document, id) => id === 'cut' ? [nodes[2]] : [nodes[1]],
    uiRecognitionSceneError: () => undefined,
    selectedUiRecognition: () => preparing ? undefined : { bbox: { texts: [], elements: [] } },
  });
  new Script(makerBundleFunction('createUi015Workflow')).runInContext(context);
  const workflow = context.createUi015Workflow({
    current: () => document, store: {}, needs: id => preparing && id === 'input',
    runImage: async id => { calls.push('image:' + id); return runImage ? runImage(id) : false; },
    recoverImage: recoverImage || (async () => 'unknown'),
    queue: {
      view: () => queue, remaining: () => 1,
      start: () => { calls.push('start'); return true; },
      stop: () => { calls.push('stop'); },
      spendRetry: () => { calls.push('retry'); return 1; },
    },
    sync: () => [], save: async () => true, remember() {}, changed() {}, render() {}, log() {}, error() {},
  });
  return { workflow, calls, tasks };
}

test('015 准备阶段未知结果暂停；停止后不进入下一张卡或队列', async () => {
  const blocked = canvasWorkflowHarness({ preparing: true });
  const result = await blocked.workflow.advance('group');
  assert.equal(result.status, 'failed');
  assert.match(result.message, /暂停/);
  assert.deepEqual(blocked.calls, ['image:input']);
  assert.equal(blocked.tasks.length, 0);

  let finish;
  const waiting = canvasWorkflowHarness({ preparing: true,
    runImage: () => new Promise(resolve => { finish = resolve; }) });
  const pending = waiting.workflow.advance('group');
  const stop = waiting.workflow.view('group').extra.find(action => action.label === '停止后续步骤');
  assert.ok(stop);
  stop.run();
  finish(true);
  await pending;
  assert.deepEqual(waiting.calls, ['image:input', 'stop']);
  assert.equal(waiting.workflow.active, false);
});

test('015 队列恢复期间停止后，迟到回包不再次启动队列', async () => {
  let finish;
  const harness = canvasWorkflowHarness({
    recoverImage: () => new Promise(resolve => { finish = resolve; }),
  });
  assert.equal((await harness.workflow.advance('group')).status, 'started');
  harness.workflow.settled('group', 'paused');
  harness.tasks.shift()();
  const stop = harness.workflow.view('group').extra.find(action => action.label === '停止后续步骤');
  assert.ok(stop);
  stop.run();
  finish('released');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(harness.calls, ['start', 'stop']);
  assert.equal(harness.workflow.active, false);
});

test('015 生成队列遇到未知结果不花费重试次数或再次提交', async () => {
  const harness = canvasWorkflowHarness();
  await harness.workflow.advance('group');
  harness.workflow.settled('group', 'paused');
  harness.tasks.shift()();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(harness.calls, ['start']);
  assert.match(harness.workflow.outcome('group').message, /结果未知.*暂停/);
  assert.equal(harness.workflow.active, false);
});

test('015 明确未执行或已取回结果仍可继续原有队列', async () => {
  for (const result of ['released', 'recovered']) {
    const harness = canvasWorkflowHarness({ recoverImage: async () => result });
    await harness.workflow.advance('group');
    harness.workflow.settled('group', 'paused');
    harness.tasks.shift()();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(harness.calls, ['start', 'retry', 'start']);
  }
});

test('识图首次提交和恢复使用当前卡片检查停止状态', async () => {
  for (const recover of [false, true]) {
    for (const stopped of [false, true]) {
      const node = { id: 'cut', assetPath: 'assets/cut.png', uiRecognition: {
        enabled: true, inputRole: 'text-free', results: [],
        ...(recover ? { pendingId: 'original-request' } : {}),
      } };
      const current = { id: 'canvas', revision: 3, nodes: [node] };
      const calls = [];
      const checked = [];
      const context = createContext({
        selectedUiRecognition: () => undefined, canvasCapabilityReason: () => undefined,
        canvasReferences: () => [], refreshCanvasMedia: async () => false,
        withCanvasTimeout: fn => fn(), crypto: { randomUUID: () => 'new-request' },
        createImageBitmap: async () => ({ width: 100, height: 200, close() {} }),
        window: { confirm: () => true },
      });
      new Script(makerBundleFunction('createUiRecognitionUiWithHost')).runInContext(context);
      const ui = context.createUiRecognitionUiWithHost({
        current: () => current, render() {}, remember() {}, changed() {},
        readSource: async () => ({}), save: async () => true,
        autoStopped: value => { checked.push(value); return stopped; },
        store: {
          recognitionModels: async () => [{ id: 'fixture-model', source: 'server' }],
          recognitionStatus: async () => ({ status: 'pending', model: 'fixture-model',
            recovery: { width: 100, height: 200 } }),
          recognizeUi: async (canvasId, input) => {
            calls.push({ canvasId, input });
            return { status: 'running', error: 'fixture-request-pending' };
          },
        },
      });
      await assert.rejects(ui.runImage('cut', async () => false, !recover),
        stopped ? /已停止后续/ : /fixture-request-pending/);
      assert.deepEqual(checked, [node]);
      assert.equal(calls.length, stopped ? 0 : 1);
      const requestId = recover ? 'original-request' : 'new-request';
      assert.equal(node.uiRecognition.pendingId, stopped && !recover ? undefined : requestId);
      if (!stopped) {
        assert.equal(calls[0].canvasId, 'canvas');
        assert.equal(calls[0].input.nodeId, node.id);
        assert.equal(calls[0].input.id, requestId);
        assert.equal(calls[0].input.recover, recover ? true : undefined);
        assert.equal(calls[0].input.width, 100);
        assert.equal(calls[0].input.height, 200);
      }
    }
  }
});

test('停止去文字后不再启动卡片内的识图请求', async () => {
  const context = createContext({ selectedUiRecognition: () => undefined });
  new Script(makerBundleFunction('createUiRecognitionUiWithHost')).runInContext(context);
  const node = { id: 'cut', templatePending: true, uiRecognition: { enabled: true, inputRole: 'text-free' } };
  const current = { nodes: [node] };
  const ui = context.createUiRecognitionUiWithHost({ current: () => current, autoStopped: () => true });
  assert.equal(await ui.runImage('cut', async () => true, true, true), false);
});

test('云端提交成功后 merge 或 HEAD 异常保留已执行状态', async () => {
  for (const failurePoint of ['merge', 'head']) {
    let pushes = 0;
    let cloudCommits = 0;
    let headReads = 0;
    const source = makerBundleFunction('pushMakerProject');
    const context = createContext({
      [source.match(/requestedCwd\s*=\s*(path\d*)[.]resolve/)[1]]: { resolve: value => value },
      ensureGitAvailable() {}, resolveUsableMakerGitWorkspace: cwd => ({ projectRoot: cwd }),
      loadProjectConfig: () => ({ project_id: 'example-project' }),
      ensureAuthenticatedOrigin: async () => {},
      inspectMakerRemoteSyncStatus: async () => ({ status: 'ahead', branch: 'main' }),
      readGit: async args => {
        if (args[0] === 'rev-parse') {
          if (++headReads > 1 && failurePoint === 'head') throw new Error('HEAD read failed');
          return 'local-commit';
        }
        return '';
      },
      currentBranch: async () => 'main',
      readUnpushedCommitState: async () => ({ hasUnpushedCommits: true }),
      readAheadState: async () => undefined,
      gitStepWithTransientRetry: async args => {
        if (args[0] === 'push') { pushes++; throw new Error('cloud blocked'); }
        return 0;
      },
      toMakerGitFailure: (error, stage) => ({ stage, classification: stage === 'push' ? 'cloud_workspace_blocked' : 'local', stderr: error.message }),
      repairCloudWorkspace: async () => { cloudCommits++; return { status: 'repaired', cloudCommitSha: 'cloud-commit' }; },
      mergeMakerRemote: async () => { if (failurePoint === 'merge') throw new Error('merge inspection failed'); },
      formatProgressSummary: () => [], formatBuildLocalExecutionCheckLines: () => [], indent2: value => value,
    });
    const functions = ['pushMakerProject', 'getBlockingRemoteSyncFailure', 'formatBuildResult',
      'formatBuildFailureStageLines', 'formatCloudRepairLines', 'formatPushRecoveryLines',
      'pushRecoveryUserMessage', 'formatMakerFailureLines'];
    new Script(functions.map(makerBundleFunction).join('\n')).runInContext(context);
    const submitted = await context.pushMakerProject({ cwd: '/example-project' });
    assert.equal(submitted.cloudRepair.status, 'repaired');
    assert.equal(submitted.failure.stage, 'merge');
    assert.equal(submitted.pushed, false);
    assert.equal(pushes, 1);
    assert.equal(cloudCommits, 1);
    const formatted = context.formatBuildResult({ mode: 'submit_failed_before_build',
      projectRoot: '/example-project', projectId: 'example-project', submitResult: submitted });
    const harness = createMainHarness(buildFailureResponder(formatted));
    const result = await harness.call('maker_build', { session_context: previewBuildSession });
    assert.equal(result.result.structuredContent.execution_state, 'executed');
    assert.equal(result.result.structuredContent.automatic_retry, false);
    assert.match(result.result.structuredContent.message, /cloud-commit/);
  }
});

test('tools/list 默认路由预算为 115 秒并早于宿主 120 秒结束', () => {
  const scheduled = [];
  const context = createContext({ module: { exports: {} }, require: requireFromTest,
    setTimeout: (fn, ms) => { scheduled.push(ms); return { unref() {} }; }, clearTimeout() {},
  });
  new Script(readFileSync(new URL('node/mcp-root-router.cjs', pluginRoot), 'utf8')).runInContext(context);
  const router = context.module.exports.createMcpRootRouter({ writeHost() {}, writeRuntime() {} });
  router.handleHostLine(JSON.stringify({ jsonrpc: '2.0', id: 'list', method: 'cindy/tools-list',
    params: { target_dir: '/tmp/trusted-maker' } }));
  assert.deepEqual(scheduled, [115_000]);
  assert.ok(scheduled[0] < 120_000);
});

test('新版 Git 指引统一转换到获授权的通用 Git 和 Maker 插件入口', async () => {
  const tick = String.fromCharCode(96);
  const messages = [
    'Maker 远端有 2 个新提交，且本地工作区干净。运行 ' + tick + 'taptap-maker git sync' + tick + ' 拉取后再开始修改。',
    '构建或提交时继续使用 maker_build_current_directory，或运行 ' + tick + 'taptap-maker git push' + tick + '。',
    '请按 failure 信息处理，或运行 ' + tick + 'taptap-maker git cloud-status --target-dir <项目目录>' + tick + ' 查看云端改动后重试 maker_build_current_directory。',
  ];
  for (const message of messages) {
    const harness = createMainHarness(async () => ({ ok: true, result: { content: [{ type: 'text', text: message }],
      structuredContent: { success: true, next_action: message } } }));
    const response = await harness.call('maker_status', { detail: true, session_context: previewBuildSession });
    assert.doesNotMatch(JSON.stringify(response.result), /taptap-maker git|maker_build_current_directory/);
    if (message.includes('git sync')) assert.match(response.result.content[0].text, /先取得用户授权/);
    if (message.includes('cloud-status')) assert.match(response.result.content[0].text, /确认结果前不要重试/);
    const failure = createMainHarness(buildFailureResponder(message));
    const failed = await failure.call('maker_build', { session_context: previewBuildSession });
    assert.doesNotMatch(JSON.stringify(failed.result), /taptap-maker git|maker_build_current_directory/);
  }
});

test('云端诊断指引不建议绕过插件执行 cloud-commit', async () => {
  const context = createContext({});
  new Script(makerBundleFunction('nextActionForFailure')).runInContext(context);
  for (const classification of ['cloud_workspace_blocked', 'remote_rejected', 'unknown']) {
    const message = context.nextActionForFailure(classification);
    const harness = createMainHarness(buildFailureResponder(message, {
      success: false, execution_state: 'unknown', automatic_retry: false, next_action: message,
    }));
    const response = await harness.call('maker_build', { session_context: previewBuildSession });
    assert.doesNotMatch(JSON.stringify(response.result), /taptap-maker git/);
    assert.equal(response.result.structuredContent.execution_state, 'unknown');
    assert.equal(response.result.structuredContent.automatic_retry, false);
    assert.match(response.result.structuredContent.message, /确认结果前不要重试/);
  }
});

test('0.0.41 云端工作区阻塞同时识别上游中文和历史英文消息', () => {
  const pattern = vendorMakerSource.match(/CLOUD_WORKSPACE_BLOCKED_PATTERN\s*=\s*(\/[^\n]+?\/i)[,;]/);
  assert.ok(pattern);
  const context = createContext({});
  new Script('const CLOUD_WORKSPACE_BLOCKED_PATTERN = ' + pattern[1] + ';\n' +
    makerBundleFunction('isCloudWorkspaceBlockedMessage')).runInContext(context);
  for (const message of [
    'remote: [pre-receive] 云端工作区有未提交改动，请先提交',
    'cloud workspace has uncommitted changes that this push would overwrite',
    'Working directory has unstaged changes',
    'Could not update working tree to new HEAD',
  ]) assert.equal(context.isCloudWorkspaceBlockedMessage(message), true, message);
  assert.equal(context.isCloudWorkspaceBlockedMessage('remote: permission denied'), false);
});

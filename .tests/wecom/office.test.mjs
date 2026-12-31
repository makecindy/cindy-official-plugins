import assert from 'node:assert/strict';
import { createHash, randomUUID, webcrypto } from 'node:crypto';
import test from 'node:test';
import { manifest, openRuntime } from './harness.mjs';
import { handle } from '../../wecom/node/mcp-transport.cjs';

import { matrix } from '../../wecom/node/qr.cjs';

const bot = { botid: 'fixture-bot', secret: 'fixture-bot-secret' };
const authUrl = 'https://work.weixin.qq.com/ai/qc/confirm?key=fixture-approval';
const ticket = 'session-code+/=';
const token = 'fixture-session-token';
const ok = (result, more) => Response.json({
  errcode: 0, results_json: JSON.stringify({ result: JSON.stringify(result), ...more }),
});
const service = {
  name: 'doc',
  methods: {
    search: { path: '/doc/search', http_method: 'POST', request: { $ref: 'Search' }, description: 'Search' },
    create: { path: '/doc/create', http_method: 'POST', request: { $ref: 'Create' }, description: 'Create' },
    external: { path: '/contacts/export', http_method: 'POST' },
  },
  schemas: { Create: { type: 'object' }, Search: { type: 'object', required: ['keywords'], properties: { keywords: { type: 'string' } } } },
};

function upstream(source = 2) {
  const state = { paths: [], status: 'success', url: authUrl };
  async function send(target, options) {
    const url = new URL(target);
    const path = url.pathname;
    state.paths.push(path);
    assert.equal(options.redirect, 'error');
    if (path.startsWith('/ai/qc/')) {
      assert.equal(url.origin, 'https://work.weixin.qq.com');
      assert.equal(options.method, 'GET');
      if (path.endsWith('/generate')) {
        assert.equal(url.searchParams.get('source'), 'wecom_cli_external');
        assert.match(url.searchParams.get('plat'), /^[0-3]$/);
        return Response.json({ data: { scode: ticket, auth_url: state.url } });
      }
      assert.equal(path, '/ai/qc/query_result');
      assert.equal(url.searchParams.get('scode'), ticket);
      return Response.json({ data: { status: state.status, bot_info: bot } });
    }
    assert.equal(url.origin, 'https://qyapi.weixin.qq.com');
    const body = JSON.parse(options.body);
    const headers = new Headers(options.headers);
    if (path === '/cgi-bin/aibot/cli/get_cli_config') {
      assert.equal(headers.has('authorization'), false);
      assert.equal(body.bot_id, bot.botid);
      assert.equal(body.bind_source, source);
      assert.equal(body.signature, createHash('sha256').update(bot.secret + bot.botid + body.time + body.nonce).digest('hex'));
      return Response.json(state.invalid ? { errcode: 853000, errmsg: bot.secret } : { errcode: 0, token });
    }
    assert.equal(headers.get('authorization'), 'Bearer ' + token);
    if (path === '/cli/service/discovery') return ok(service);
    if (state.action) return state.action(path, body, headers);
    assert.equal(path, '/cli/doc/search');
    assert.deepEqual(JSON.parse(body.payload), { keywords: 'example' });
    return ok({ documents: ['demo'] });
  }
  return { state, send };
}

async function begin(send) {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const publicKey = Buffer.from(await webcrypto.subtle.exportKey('raw', pair.publicKey)).toString('hex');
  const privateKey = (await webcrypto.subtle.exportKey('jwk', pair.privateKey)).d;
  const binding = randomUUID();
  const ask = (method) => handle({ method: 'office/' + method, params: { binding, publicKey } }, send);
  return { binding, privateKey, ask, qr: await ask('begin') };
}

async function connected() {
  const { state, send } = upstream();
  const { binding, privateKey, ask, qr } = await begin(send);
  assert.equal(qr.status, 'waiting');
  assert.ok(qr.matrix.length && qr.matrix.every((row) => row.length === qr.matrix.length && /^[01]+$/.test(row)));
  const response = await ask('poll');
  assert.equal(response.status, 'connected');
  const value = JSON.stringify({ binding, privateKey, sealed: response.sealed });
  assert.doesNotMatch(JSON.stringify({ response, value, qr }), /fixture-|session-code|work\.weixin/);
  assert.ok(value.length <= 4096);
  assert.equal((await ask('poll')).status, 'expired');
  const app = openRuntime({
    kv: { personal: { binding, slot: 2 } }, secrets: [{ key: 'wecom_mcp_2', saved: true }],
    node: async (req) => {
      const key = manifest.node.secretBindings.find((entry) => entry.methods.includes(req.method))?.key;
      return { ok: true, result: await handle({ ...req, cindy: { secrets: { [key]: value } } }, send) };
    },
  });
  return { app, state, call: (tool, args) => app.operation('office_call', { tool, arguments: args }) };
}

test('only an explicit settings action starts QR authorization and only a verified login can be saved', async () => {
  const app = openRuntime();
  assert.equal((await app.operation('auth_status')).data.bot.status, 'not_configured');
  assert.equal((await app.operation('office_tools', { module: 'doc' })).errorCode, 'OFFICE_REQUIRED');
  assert.equal((await app.operation('office/begin')).errorCode, 'UNKNOWN_TOOL');
  const { state, send } = upstream();
  const { ask, qr } = await begin(send);
  assert.equal(qr.status, 'waiting');
  state.status = 'scanned';
  assert.deepEqual(await ask('poll'), { status: 'scanned' });
  await ask('cancel');
  assert.equal((await ask('poll')).status, 'expired');
  state.status = 'denied';
  assert.deepEqual(await (await begin(send)).ask('poll'), { status: 'denied' });
  state.status = 'success';
  state.invalid = true;
  assert.equal((await (await begin(send)).ask('poll')).errorCode, 'OFFICE_REQUIRED');
  state.url = 'https://work.weixin.qq.com@outside.example.test/qr';
  assert.equal((await begin(send)).qr.ok, false);
});

test('scanned authorization survives worker restart and exposes real schemas', async () => {
  const { app, state, call } = await connected();
  const status = await app.operation('auth_status');
  assert.equal(status.data.bot.status, 'connected');
  assert.deepEqual(status.data.mcp.modules, []);
  const catalog = (await app.operation('office_tools', { module: 'doc' })).data;
  assert.deepEqual(catalog.tools.map((item) => item.name), ['doc/search', 'doc/create']);
  assert.deepEqual(catalog.tools[0].inputSchema.required, ['keywords']);
  assert.deepEqual((await call('doc/search', { keywords: 'example' })).data, { documents: ['demo'] });
  const single = await app.operation('office_tools', { module: 'doc', tool: 'doc/create' });
  assert.deepEqual(single.data.tools.map((tool) => tool.name), ['doc/create']);
  assert.equal(single.data.tools[0].readOnly, false);
  const calls = state.paths.length;
  for (const name of ['../x', 'admin/delete', 'contact/export', 'doc/search?x', 'mail/send/../x']) {
    assert.equal((await call(name, {})).errorCode, 'INVALID_ARGUMENT');
  }
  assert.equal(state.paths.length, calls);
  app.state.kv.personal.binding = randomUUID();
  assert.equal((await call('doc/search', {})).errorCode, 'OFFICE_REQUIRED');
  assert.equal(state.paths.length, calls);
  assert.doesNotMatch(JSON.stringify(app.messages), /fixture-|session-code|privateKey|sealed/);
});

test('a long task is polled with the original id, large payloads are read once and saved via the host', async () => {
  const { app, state, call } = await connected();
  state.action = (path, body) => {
    if (path === '/cli/doc/contents/get') return ok(undefined, { taskid: 'read-doc' });
    assert.equal(path, '/cli/task/query');
    assert.deepEqual(body, { method: 'PollClawLongTask', payload: '{"taskid":"read-doc"}' });
    return ok({ content: '文'.repeat(175000) }, { long_task_poll: { done: true } });
  };
  const result = await call('doc/contents/get', { docid: 'abc' });
  assert.ok(result.saved_to);
  assert.equal(JSON.parse(app.files.at(-1).content).content.length, 175000);
  assert.equal(state.paths.filter((path) => path === '/cli/doc/contents/get').length, 1);
});

test('a write never retries on missing receipts or leaked upstream data, rejected authorizations do not write', async () => {
  const { state, call } = await connected();
  for (const action of [
    () => { throw new Error(bot.secret); }, () => ok({ echo: token }), () => Response.json({ errcode: 0 }),
  ]) {
    state.action = action;
    const result = await call('todo/create', { title: 'example' });
    assert.equal(result.outcome, 'unknown');
    assert.equal(result.retry_prohibited, true);
    assert.doesNotMatch(JSON.stringify(result), /fixture-/);
  }
  state.invalid = true;
  assert.equal((await call('todo/create', {})).outcome, 'not_executed');
  assert.equal(state.paths.filter((path) => path === '/cli/todo/create').length, 3);
});

test('local QR matrices match independent byte-mode fixtures at all four capacity boundaries', () => {
  // Reference encodings from qrcode 1.5.4, L, mask 0, without a runtime dependency.
  for (const [size, expected] of [
    [134, 'aeaad8cec5ccd83dd7b2318b137d8b1d1dbbe0fad57ba9fb4a5ddbf9edeb0c60'],
    [271, '5b3c9b4a50185a5892e216051e69989c05b00092f197a765a9797f8f8db2d8df'],
    [520, 'f42dff481be45f3dca6680a120f609043a07a5a12bc41da84660d0e17e6ddbc4'],
    [858, 'a89fd7c6f30005935bddf2dcbe3827a3b2d24d8417567a711132cfcd43a6d236'],
  ]) {
    const encoded = matrix('https://work.weixin.qq.com/ai/qc/fixture?'.padEnd(size, 'z'));
    assert.equal(createHash('sha256').update(encoded.join('')).digest('hex'), expected);
  }
  assert.throws(() => matrix('a'.repeat(859)), RangeError);
});

test('a late confirmation cannot finish a cancelled scan', async () => {
  const { send } = upstream();
  let release;
  const { ask } = await begin((url, opts) => new URL(url).pathname.endsWith('/query_result')
    ? new Promise((done) => { release = () => done(send(url, opts)); }) : send(url, opts));
  const poll = ask('poll');
  await ask('cancel');
  release();
  assert.deepEqual(await poll, { status: 'expired' });
});

test('only a read may refresh an explicitly expired access token, and only once', async () => {
  const { state, call } = await connected();
  let count = 0;
  state.action = () => ++count === 1 ? Response.json({ errcode: 853004 }) : ok({ schedules: [] });
  assert.deepEqual((await call('calendar/schedules/list', {})).data, { schedules: [] });
  assert.equal(count, 2);
  count = 0;
  assert.equal((await call('todo/create', {})).outcome, 'not_executed');
  assert.equal(count, 1);
  state.action = () => Response.json({ errcode: 853004 });
  assert.equal((await call('todo/list', {})).errorCode, 'OFFICE_REQUIRED');
  assert.equal(state.paths.filter((path) => path === '/cli/todo/list').length, 2);
});

test('office read failures show only recognized provider hints and distinguish invalid inputs from partial authorization', async () => {
  const { call, state, app } = await connected();
  const untrusted = 'fixture-person https://example.test/?uaKey=fixture-key ' + bot.secret + ' ' + token;
  const search = () => call('doc/search', { keywords: ['example'] });
  state.action = () => ok(undefined, { error: { code: 851008,
    message: 'partial no authorization, 搜索与获取文档内容 ' + untrusted } });
  const partial = await search();
  assert.equal(partial.errorCode, 'OFFICE_REJECTED');
  assert.equal(partial.status, 851008);
  assert.match(partial.message, /部分授权|部分权限/);
  assert.match(partial.message, /搜索与获取文档内容/);
  state.action = () => Response.json({ errcode: 851008, errmsg: 'invalid parameter ' + untrusted });
  const invalid = await search();
  assert.match(invalid.message, /参数/);
  assert.doesNotMatch(invalid.message, /授权|权限/);
  state.action = () => ok({ errcode: 90727, errmsg: 'authorization expired ' + untrusted });
  const expired = await call('calendar/schedules/list', {});
  assert.equal(expired.status, 90727);
  assert.match(expired.message, /授权.*过期/);
  state.action = () => ok(undefined, { error: { code: 90727, message: untrusted } });
  const opaque = await call('calendar/schedules/list', {});
  assert.doesNotMatch(opaque.message, /重新授权|请核对参数|未授权/);
  assert.doesNotMatch(JSON.stringify([app.messages, partial, invalid, expired, opaque]), /fixture-|uaKey|example\.test/);
});

test('separate WeCom help_message identifies the specific grant without exposing its signed link', async () => {
  const { app, state, call } = await connected();
  const help = '当前机器人未被授权「搜索与获取文档内容」能力，需向管理员申请使用。https://example.test/?uaKey=fixture-link';
  for (const reply of [
    { errcode: 851008, errmsg: 'partial no authorization', help_message: help },
    { errcode: 0, results_json: JSON.stringify({ error: { code: 851008 }, help_message: help }) },
    { errcode: 0, results_json: JSON.stringify({ result: JSON.stringify({ errcode: 851008, help_message: help }) }) },
  ]) {
    state.action = () => Response.json(reply);
    const result = await call('doc/search', { keywords: ['example'] });
    assert.match(result.message, /搜索与获取文档内容/);
    assert.match(result.message, /向管理员申请/);
    assert.doesNotMatch(JSON.stringify([app.messages, result]), /uaKey|fixture-link|example\.test/);
  }
});

test('an error hint cannot convert an ambiguous write to a safe retry', async () => {
  const { state, call } = await connected();
  state.action = () => ok(undefined, { error: { code: 851008, message: 'partial no authorization' } });
  const result = await call('doc/create', { title: 'example' });
  assert.equal(result.outcome, 'unknown');
  assert.equal(result.retry_prohibited, true);
  assert.equal(state.paths.filter((path) => path === '/cli/doc/create').length, 1);
});

test('confirmed operations are explicit and permission denials are distinct from ambiguous writes', async () => {
  const { app, state, call } = await connected();
  const before = state.paths.length;
  for (const tool of ['mail/send', 'sheet/cells/batchset']) {
    const blocked = await call(tool, {});
    assert.equal(blocked.errorCode, 'CONFIRMATION_REQUIRED');
    assert.equal(blocked.outcome, 'not_executed');
  }
  assert.equal(state.paths.length, before);
  state.action = () => new Response('', { status: 403 });
  const denied = await app.operation('office_call', { tool: 'mail/send', confirmed: true, arguments: {} });
  assert.equal(denied.errorCode, 'OFFICE_FORBIDDEN');
  assert.equal(denied.outcome, 'not_executed');
  state.action = () => ok({ mail_id: 'accepted' });
  const sent = await app.operation('office_call', { tool: 'mail/send', confirmed: true, arguments: {} });
  assert.equal(sent.data.outcome, 'executed');
  assert.equal(state.paths.filter((path) => path === '/cli/mail/send').length, 2);
});

test('reuse-endpoint long tasks poll without replaying the original body or trusting partial results', async () => {
  const { state, call } = await connected();
  let reads = 0;
  state.action = (path, body, headers) => {
    assert.equal(path, '/cli/doc/contents/get');
    if (!reads++) return ok(undefined, { taskid: 't1', poll_mode: 1 });
    assert.deepEqual(body, {});
    assert.equal(headers.get('x-long-poll-taskid'), 't1');
    return ok({ content: 'verified' }, { long_task_poll: { done: true } });
  };
  assert.deepEqual((await call('doc/contents/get', { id: 'abc' })).data, { content: 'verified' });
  assert.equal(reads, 2);
});

test('reusing an existing bot keeps the manual binding for office calls after restart, with no registration', async () => {
  const { state, send } = upstream(1);
  const binding = randomUUID();
  const saved = JSON.stringify({ existing: bot, binding });
  const app = openRuntime({
    kv: { personal: { slot: 1, binding } }, secrets: [{ key: 'wecom_mcp_1', saved: true }],
    node: async (req) => ({ ok: true, result: await handle({ ...req, cindy: { secrets: { wecom_mcp_1: saved } } }, send) }),
  });
  assert.equal((await app.settings('office-test')).status, 'connected');
  assert.equal((await app.operation('auth_status')).data.bot.status, 'connected');
  const result = await app.operation('office_call', { tool: 'doc/search', arguments: { keywords: 'example' } });
  assert.deepEqual(result.data, { documents: ['demo'] });
  assert.equal(state.paths.some((path) => path.includes('/ai/qc/')), false);
  assert.doesNotMatch(JSON.stringify(app.messages), /fixture-bot|fixture-session-token/);
  const count = state.paths.length;
  const denied = await app.settings('office-verify', { slot: 1, binding: randomUUID() });
  assert.equal(denied.errorCode, 'OFFICE_REQUIRED');
  assert.equal(state.paths.length, count);
  assert.equal((await app.operation('office-verify')).errorCode, 'UNKNOWN_TOOL');
});

test('smart bot exposes native identity, contacts and messages with confirmation gate on message send', async () => {
  const { app, state, call } = await connected();
  state.action = (path, body) => {
    const payload = JSON.parse(body.payload);
    if (path === '/cli/identity/whoami') return ok({ userid: 'u1', name: 'Alice' });
    if (path === '/cli/contact/users/search') return ok({ users: [{ userid: 'u2', name: payload.keywords?.[0] }] });
    if (path === '/cli/message/aibot/sessions/list') return ok({ sessions: [{ chat_id: 'c1', name: 'Project' }] });
    if (path === '/cli/message/aibot/send') return ok({ msgid: 'm1' });
    throw new Error('Unexpected path: ' + path);
  };
  assert.deepEqual((await app.operation('whoami')).data, { userid: 'u1', name: 'Alice' });
  assert.deepEqual((await call('contact/users/search', { keywords: ['Bob'], search_mode: 'list' })).data, { users: [{ userid: 'u2', name: 'Bob' }] });
  assert.deepEqual((await call('message/aibot/sessions/list', {})).data, { sessions: [{ chat_id: 'c1', name: 'Project' }] });
  const before = state.paths.length;
  const blocked = await call('message/aibot/send', { chat_id: 'c1', msg_type: 'markdown', markdown: { content: 'hi' } });
  assert.equal(blocked.errorCode, 'CONFIRMATION_REQUIRED');
  assert.equal(blocked.outcome, 'not_executed');
  assert.equal(state.paths.length, before);
  const sent = await app.operation('office_call', {
    tool: 'message/aibot/send', confirmed: true,
    arguments: { chat_id: 'c1', msg_type: 'markdown', markdown: { content: 'hi' } },
  });
  assert.equal(sent.data.outcome, 'executed');
  assert.equal(sent.data.result.msgid, 'm1');
});

test('office probe classifies read-only permissions across all 8 modules without leaking user data or raw provider messages', async () => {
  const { state, send } = upstream(1);
  state.action = (path) => {
    if (path === '/cli/identity/whoami') return ok({
      extra_identity_context: '<extra_identity_context>\n机器人身份：\n名字：Demo Bot\nID：aibSECRET_BOT_ID\n授权真人用户身份：\n名字：张三  \nID：wooSECRET_USER_ID\n</extra_identity_context>',
    });
    if (path === '/cli/contact/users/search') return ok({ users: [{ name: 'SECRET_CONTACT_NAME' }] });
    if (path === '/cli/message/aibot/sessions/list') return ok({ errcode: 851008, errmsg: '需向管理员申请「获取会话列表」' });
    if (path === '/cli/todo/list') return ok({ items: [{ title: 'SECRET_TODO_TITLE' }] });
    if (path === '/cli/calendar/schedules/list') return ok({ errcode: 90727, errmsg: 'no auth SECRET_CAL https://example.test/?uaKey=secret' });
    if (path === '/cli/doc/search') return ok(undefined, {
      error: { code: 851008 }, help_message: '需向管理员申请「搜索与获取文档内容」https://example.test/?uaKey=doc-key',
    });
    if (path === '/cli/meeting/list') return ok({ errcode: 851008, errmsg: 'authorization expired' });
    if (path === '/cli/disk/files/list') return ok({ errcode: 851008, errmsg: '服务未开通' });
    if (path === '/cli/mail/search') return new Response('', { status: 429 });
    throw new Error('Unexpected probe path: ' + path);
  };
  const binding = randomUUID();
  const saved = JSON.stringify({ existing: bot, binding });
  const app = openRuntime({
    kv: { personal: { slot: 1, binding } }, secrets: [{ key: 'wecom_mcp_1', saved: true }],
    node: async (req) => ({ ok: true, result: await handle({ ...req, cindy: { secrets: { wecom_mcp_1: saved } } }, send) }),
  });
  const probed = await app.settings('office-probe');
  assert.equal(probed.status, 'connected');
  assert.deepEqual(probed.identity, { botName: 'Demo Bot', userName: '张三' });
  assert.deepEqual(probed.capabilities, [
    { module: 'contact', state: 'ok' },
    { module: 'message', state: 'approval', grant: '获取会话列表', code: 851008 },
    { module: 'todo', state: 'ok' },
    { module: 'calendar', state: 'restricted', code: 90727 },
    { module: 'doc', state: 'approval', grant: '搜索与获取文档内容', code: 851008 },
    { module: 'meeting', state: 'expired', code: 851008 },
    { module: 'disk', state: 'unopened', code: 851008 },
    { module: 'mail', state: 'unavailable' },
  ]);
  const serialized = JSON.stringify([probed, app.messages]);
  assert.doesNotMatch(serialized, /aibSECRET_BOT_ID|wooSECRET_USER_ID|extra_identity_context|SECRET_CONTACT_NAME|SECRET_TODO_TITLE|SECRET_CAL|uaKey|example\.test|fixture-bot|fixture-session-token/);
});

test('office probe treats a contacts refusal (850002) as needing an administrator, and other modules keep it restricted', async () => {
  const { state, send } = upstream(1);
  state.action = (path) => {
    if (path === '/cli/contact/users/search') return ok({ errcode: 850002, errmsg: 'no auth 通讯录 SECRET_CONTACT' });
    if (path === '/cli/calendar/schedules/list') return ok({ errcode: 850002, errmsg: 'no auth SECRET_CAL' });
    return ok({});
  };
  const binding = randomUUID();
  const saved = JSON.stringify({ existing: bot, binding });
  const app = openRuntime({
    kv: { personal: { slot: 1, binding } }, secrets: [{ key: 'wecom_mcp_1', saved: true }],
    node: async (req) => ({ ok: true, result: await handle({ ...req, cindy: { secrets: { wecom_mcp_1: saved } } }, send) }),
  });
  const probed = await app.settings('office-probe');
  const byModule = Object.fromEntries(probed.capabilities.map((item) => [item.module, item]));
  assert.deepEqual(byModule.contact, { module: 'contact', state: 'approval', grant: '通讯录', code: 850002 });
  assert.deepEqual(byModule.calendar, { module: 'calendar', state: 'restricted', code: 850002 });
  assert.doesNotMatch(JSON.stringify([probed, app.messages]), /SECRET_CONTACT|SECRET_CAL/);
});

test('WeCom share links in results stay readable and never hide a search, document, sheet or write receipt', async () => {
  const { state, call } = await connected();
  const link = 'https://doc.weixin.qq.com/doc/w3_FIXTURE?scode=FIXTURE';
  for (const [tool, reply] of [
    ['doc/search', { docs: [{ title: '周报', url: link }] }],
    ['doc/contents/get', { content: '见 [方案](' + link + ')，下周评审。' }],
    ['sheet/ranges/get', { rows: [[link, '完成']] }],
  ]) {
    state.action = () => ok(reply);
    assert.deepEqual((await call(tool, { docid: 'd1' })).data, reply);
  }
  state.action = () => ok({ docid: 'd2', url: link });
  const created = await call('doc/create', { title: 'example' });
  assert.deepEqual(created.data, { outcome: 'executed', result: { docid: 'd2', url: link } });
});

test('credentials quoted in a document link are masked without losing the surrounding text', async () => {
  const { app, state, call } = await connected();
  const content = '接口 [示例](https://example.test/a?x=1&access_token=leak-one%2B/=)，后文保留\n' +
    '"https://example.test/b?uaKey=leak-two" 与 https://example.test/c?APIKEY=leak-three&y=2，结尾。';
  state.action = () => ok({ content });
  const result = await call('doc/contents/get', { docid: 'd1' });
  assert.equal(result.data.content, '接口 [示例](https://example.test/a?x=1&access_token=[redacted]，后文保留\n' +
    '"https://example.test/b?uaKey=[redacted]" 与 https://example.test/c?APIKEY=[redacted]&y=2，结尾。');
  assert.doesNotMatch(JSON.stringify([app.messages, result]), /leak-/);
  // Every character a query value can hold belongs to the credential.
  for (const value of ['!leak-key', 'abc!leak-', 'prefix:leak-key', "a'(leak-)*,;=@/?$", '{leak-}|^`[leak-]~', 'a\\leak-\\', '%21leak-+/=']) {
    for (const [tail, kept] of [['', ''], ['&y=2', '&y=2'], ['#leak', '#leak'], ['，后文', '，后文'], [' next', ' next'],
      ['\nnext', '\nnext'], ['"next', '"next'], ['<br>', '<br>']]) {
      const reply = { content: 'https://example.test/?apikey=' + value + tail, ['https://example.test/?uaKey=' + value]: 1 };
      state.action = () => ok(reply);
      assert.deepEqual((await call('doc/contents/get', { docid: 'd1' })).data, {
        content: 'https://example.test/?apikey=[redacted]' + kept, 'https://example.test/?uaKey=[redacted]': 1,
      });
    }
  }
  // Writing masked text back would destroy the original link.
  const before = state.paths.length;
  const refused = await call('doc/contents/overwrite', { docid: 'd1', content: result.data.content });
  assert.equal(refused.errorCode, 'INVALID_ARGUMENT');
  assert.equal(refused.outcome, 'not_executed');
  assert.match(refused.message, /覆盖原链接/);
  assert.equal(state.paths.length, before);
});

test('an echo of the connection credentials is blocked with its own error, not reported as an authorization problem', async () => {
  const { app, state, call } = await connected();
  for (const echo of [bot.secret, token, 'https://example.test/?access_token=' + token]) {
    state.action = () => ok({ content: echo });
    const result = await call('doc/contents/get', { docid: 'd1' });
    assert.equal(result.errorCode, 'OFFICE_RESULT_BLOCKED');
    assert.match(result.message, /不是授权问题/);
    assert.doesNotMatch(JSON.stringify([app.messages, result]), /fixture-bot-secret|fixture-session-token/);
  }
});

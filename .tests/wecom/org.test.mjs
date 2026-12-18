import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { networkJson, openRuntime } from './harness.mjs';
import { handle } from '../../wecom/node/mcp-transport.cjs';

const DISCOVER_URL = 'https://feishu-hook.cindy.app/wecom/plugin/discover';
const ORG_ID = 'org_example-1';
const ORG_BOT = 'fixture-org-bot';
const OWN_BOT = 'fixture-own-bot';
const orgContext = { locale: 'zh-CN', organization: { id: ORG_ID } };
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const orgEntry = (botId = ORG_BOT) => ({ name: '示例科技', botName: 'Cindy 助手', botIdSha256: sha256(botId) });

function discovering(answer) {
  const calls = [];
  const network = (request) => {
    calls.push(structuredClone(request));
    if (request.url !== DISCOVER_URL) throw new Error('Unexpected network URL');
    return answer(request);
  };
  return { calls, network };
}

test('organization discovery sends only the organization ID and keeps well-formed entries', async () => {
  const { calls, network } = discovering(() => networkJson({ orgs: [
    { name: ' 示例\u0000科技\n ', botName: 'Cindy\t助手', botIdSha256: sha256(ORG_BOT), extra: 'ignored' },
    { name: 'Upper', botName: 'Bot', botIdSha256: sha256('x').toUpperCase() },
    { name: 'Short', botName: 'Bot', botIdSha256: 'abc123' },
    { name: 'Missing', botName: 'Bot' },
    'not-an-object',
    { name: 'x'.repeat(200), botIdSha256: sha256(OWN_BOT) },
  ] }));
  const app = openRuntime({ context: orgContext, network });
  const result = await app.settings('org-discover');
  assert.deepEqual(result, {
    orgs: [
      { name: '示例 科技', botName: 'Cindy 助手', botIdSha256: sha256(ORG_BOT) },
      { name: 'x'.repeat(64), botName: '', botIdSha256: sha256(OWN_BOT) },
    ],
    savedOrgBot: false,
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    url: DISCOVER_URL, method: 'GET', auth: 'none', headers: { 'X-Cindy-Org-Id': ORG_ID }, timeoutMs: 8000,
  });
});

test('non-200, malformed, oversized or failed discovery silently means no organization bot', async () => {
  const answers = [
    () => networkJson(orgEntry(), 404),
    () => networkJson({ orgs: [orgEntry()] }, 500),
    () => networkJson({ orgs: [orgEntry()] }, 204),
    () => ({ ok: false, status: 0 }),
    () => ({ ok: true, status: 200, body: '{"orgs":[' }),
    () => ({ ok: true, status: 200, body: 'null' }),
    () => networkJson({ orgs: { 0: orgEntry() } }),
    () => networkJson([orgEntry()]),
    () => networkJson({ orgs: [orgEntry()], padding: 'x'.repeat(70 * 1024) }),
    () => { throw new Error('offline'); },
  ];
  for (const answer of answers) {
    const { calls, network } = discovering(answer);
    const app = openRuntime({ context: orgContext, network });
    assert.deepEqual(await app.settings('org-discover'), { orgs: [], savedOrgBot: false });
    assert.equal(calls.length, 1);
    assert.equal((await app.operation('auth_status')).data.organization, undefined);
  }
});

test('personal accounts and malformed organization IDs never call the discovery service', async () => {
  for (const context of [{ locale: 'zh-CN' }, { locale: 'en', organization: null },
    { locale: 'zh-CN', organization: { id: 'org id/../x' } }, { locale: 'zh-CN', organization: { id: 42 } }]) {
    const { calls, network } = discovering(() => networkJson({ orgs: [orgEntry()] }));
    const app = openRuntime({ context, network });
    assert.deepEqual(await app.settings('org-discover'), { orgs: [], savedOrgBot: false });
    assert.equal(calls.length, 0);
  }
});

test('the worker fingerprints the saved BotID without any network request or credential in the result', async () => {
  const binding = randomUUID();
  const secret = 'fixture-org-secret';
  const sent = [];
  const send = async (url) => { sent.push(url); throw new Error('Unexpected network'); };
  const secrets = { wecom_mcp_2: JSON.stringify({ existing: { botid: ORG_BOT, secret }, binding }) };
  const result = await handle({ method: 'office/run2', params: { binding, operation: 'fingerprint' }, cindy: { secrets } }, send);
  assert.deepEqual(result, { status: 'ok', botIdSha256: sha256(ORG_BOT) });
  const wrong = await handle({ method: 'office/run2', params: { binding: randomUUID(), operation: 'fingerprint' }, cindy: { secrets } }, send);
  assert.deepEqual(wrong, { ok: false, errorCode: 'OFFICE_REQUIRED' });
  assert.equal(sent.length, 0);
  assert.doesNotMatch(JSON.stringify([result, wrong]), new RegExp(ORG_BOT + '|' + secret));
});

function orgFixture({ botid = ORG_BOT, orgs = [orgEntry()], binding = randomUUID(), disk = new Map(), fail = null } = {}) {
  const saved = JSON.stringify({ existing: { botid, secret: 'fixture-secret' }, binding });
  const methods = [];
  const sent = [];
  const discovery = { orgs };
  let failure = fail;
  const { calls, network } = discovering(() => (failure ? failure() : networkJson(discovery)));
  const app = openRuntime({
    context: orgContext,
    kv: { personal: { slot: 1, binding } },
    secrets: [{ key: 'wecom_mcp_1', saved: true }],
    disk,
    network,
    node: async (req) => {
      methods.push(req.method);
      if (req.method.startsWith('ws/')) return { ok: true, result: { ok: true, status: 'connected', binding, messages: [] } };
      const send = async (url) => {
        sent.push(new URL(url).pathname);
        if (url.endsWith('/cgi-bin/aibot/cli/get_cli_config')) return Response.json({ errcode: 0, token: 'tok' });
        return Response.json({ errcode: 0, results_json: JSON.stringify({ result: JSON.stringify({ userid: 'owner' }) }) });
      };
      return { ok: true, result: await handle({ ...req, cindy: { secrets: { wecom_mcp_1: saved } } }, send) };
    },
  });
  const call = (tool, args, id = 'task') => app.tool(tool, { ...args, session_context: { session_id: id } });
  const failWith = (answer) => { failure = answer; };
  return { app, call, binding, disk, methods, sent, calls, discovery, failWith };
}

const DOC_URL = 'https://doc.weixin.qq.com/doc/w3_example';
const failedLookups = [
  () => networkJson({ orgs: [] }, 503),
  () => ({ ok: false, status: 0 }),
  () => ({ ok: true, status: 200, body: '{"orgs":[' }),
  () => { throw new Error('timeout'); },
];

test('office tools, status and permission checks refuse the saved organization bot before any WeCom request', async () => {
  const shared = orgFixture();
  for (const [name, args] of [
    ['whoami', {}],
    ['office_tools', { module: 'doc' }],
    ['office_call', { tool: 'doc/contents/get', arguments: { docid: DOC_URL } }],
    ['office_call', { tool: 'mail/send', confirmed: true, arguments: {} }],
    ['open_url', { url: DOC_URL }],
  ]) {
    const result = await shared.app.operation(name, args);
    assert.equal(result.ok, false, name);
    assert.equal(result.errorCode, 'OFFICE_ORG_BOT', name);
    assert.equal(result.outcome, 'not_executed', name);
    assert.match(result.message, /扫码连接你自己的机器人/, name);
  }
  const status = (await shared.app.operation('auth_status')).data;
  assert.equal(status.bot.status, 'organization_bot');
  assert.equal(status.organization.savedBotIsOrganizationBot, true);
  assert.equal((await shared.app.settings('office-test')).status, 'organization_bot');
  assert.equal((await shared.app.settings('office-probe')).status, 'organization_bot');
  assert.deepEqual(shared.sent, []);

  const own = orgFixture({ botid: OWN_BOT });
  assert.equal((await own.app.operation('whoami')).errorCode, undefined);
  assert.ok(own.sent.length > 0);
});

test('a failed lookup keeps the shared bot identified earlier, also after a restart', async () => {
  const shared = orgFixture();
  assert.deepEqual(await shared.app.settings('org-discover'), { orgs: [orgEntry()], savedOrgBot: true });
  for (const answer of failedLookups) {
    shared.failWith(answer);
    assert.deepEqual(await shared.app.settings('org-discover'), { orgs: [orgEntry()], savedOrgBot: true });
    const created = await shared.call('follow_card', { chat_id: 'peer', goal: 'wait' });
    assert.equal(created.errorCode, 'WS_ORG_BOT');
    assert.equal((await shared.app.operation('whoami')).errorCode, 'OFFICE_ORG_BOT');
  }
  assert.equal(shared.methods.some((method) => method.startsWith('ws/start')), false);
  assert.deepEqual(shared.sent, []);

  // A restarted runtime whose first lookup fails still knows the shared bot from disk.
  for (const answer of failedLookups) {
    const restarted = orgFixture({ binding: shared.binding, disk: shared.disk, fail: answer });
    const created = await restarted.call('follow_card', { chat_id: 'peer', goal: 'wait' });
    assert.equal(created.errorCode, 'WS_ORG_BOT');
    assert.equal(restarted.methods.some((method) => method.startsWith('ws/start')), false);
    assert.equal((await restarted.app.operation('auth_status')).data.organization.savedBotIsOrganizationBot, true);
    assert.deepEqual(restarted.sent, []);
  }
});

test('a stated answer without the bot lifts the block, and a later failed lookup keeps that answer', async () => {
  for (const cleared of [() => networkJson({ orgs: [] }), () => networkJson({ error: 'NOT_FOUND' }, 404)]) {
    const shared = orgFixture();
    assert.equal((await shared.app.settings('org-discover')).savedOrgBot, true);
    shared.failWith(cleared);
    assert.deepEqual(await shared.app.settings('org-discover'), { orgs: [], savedOrgBot: false });
    shared.failWith(failedLookups[0]);
    assert.deepEqual(await shared.app.settings('org-discover'), { orgs: [], savedOrgBot: false });
    const created = await shared.call('follow_card', { chat_id: 'peer', goal: 'wait' });
    assert.equal(created.stage, 'active');
    assert.ok(shared.methods.includes('ws/start1'));

    const restarted = orgFixture({ binding: shared.binding, disk: shared.disk, fail: failedLookups[0] });
    assert.deepEqual(await restarted.app.settings('org-discover'), { orgs: [], savedOrgBot: false });
  }
});

test('the runtime refuses to verify the organization bot even if the page skipped discovery', async () => {
  const shared = orgFixture();
  const refused = await shared.app.settings('office-verify', { slot: 1, binding: shared.binding });
  assert.equal(refused.ok, false);
  assert.equal(refused.errorCode, 'OFFICE_ORG_BOT');
  assert.equal(shared.sent.length, 0);
  assert.equal(shared.methods.includes('office/run1'), true);

  const own = orgFixture({ botid: OWN_BOT });
  assert.equal((await own.app.settings('office-verify', { slot: 1, binding: own.binding })).status, 'connected');
});

test('auth_status reports the organization and whether the saved bot is its shared bot', async () => {
  const shared = orgFixture();
  const status = (await shared.app.operation('auth_status')).data;
  assert.equal(status.organization.name, '示例科技');
  assert.equal(status.organization.botName, 'Cindy 助手');
  assert.equal(status.organization.savedBotIsOrganizationBot, true);
  assert.doesNotMatch(JSON.stringify(status), new RegExp(ORG_BOT + '|' + sha256(ORG_BOT)));

  const own = orgFixture({ botid: OWN_BOT });
  assert.equal((await own.app.operation('auth_status')).data.organization.savedBotIsOrganizationBot, false);
  const none = orgFixture({ orgs: [] });
  assert.equal((await none.app.operation('auth_status')).data.organization, undefined);
});

test('follow-up never starts the long connection for a saved organization bot', async () => {
  const { app, call, methods } = orgFixture();
  const created = await call('follow_card', { chat_id: 'peer', goal: 'wait' });
  assert.equal(created.ok, false);
  assert.equal(created.errorCode, 'WS_ORG_BOT');
  assert.equal(created.outcome, 'not_executed');
  assert.match(created.message, /扫码连接你自己的机器人/);
  assert.equal(methods.some((method) => method.startsWith('ws/start')), false);
  assert.equal(app.hostCalls.some((c) => c.tool === 'schedule_create'), false);
  assert.equal((await call('follow_settings', {})).cards.length, 0);
});

test('an organization bot announced after a follow started pauses it and stops the long connection', async () => {
  const { app, call, methods, discovery } = orgFixture({ orgs: [] });
  const created = await call('follow_card', { chat_id: 'peer', goal: 'wait' }, 'task');
  assert.equal(created.stage, 'active');
  assert.ok(methods.includes('ws/start1'));

  discovery.orgs = [orgEntry()];
  assert.deepEqual(await app.settings('org-discover'), { orgs: [orgEntry()], savedOrgBot: true });
  const [card] = (await call('follow_settings', {})).cards;
  assert.equal(card.stage, 'paused');
  assert.equal(methods.at(-1), 'ws/stop');
  assert.ok(app.hostCalls.some((c) => c.tool === 'schedule_delete'));
  assert.ok(app.messages.some((m) => m.type === 'notify' && m.tone === 'warning' && /组织共享/.test(m.text)));
  const update = app.messages.findLast((m) => m.type === 'card-update');
  assert.match(update.html, /组织共享的企业微信机器人/);

  // Resuming from the card is refused the same way and keeps the card paused.
  const path = 'follow/cards/' + created.card_id + '.json';
  app.state.disk.set(path, JSON.stringify({ ...JSON.parse(app.state.disk.get(path)), note: 'stale' }));
  const starts = methods.filter((method) => method === 'ws/start1').length;
  await app.emitHost({ type: 'event', name: 'card-action', callId: 'test-call', actionId: 'wflw:resume' });
  assert.equal(methods.filter((method) => method === 'ws/start1').length, starts);
  const resumed = JSON.parse(app.state.disk.get(path));
  assert.equal(resumed.stage, 'paused');
  assert.match(resumed.note, /组织共享的企业微信机器人/);
});

test('conflict copy names the organization bot and the desktop personal WeCom IM', async () => {
  const binding = randomUUID();
  let polled = 0;
  const app = openRuntime({
    kv: { personal: { slot: 1, binding } },
    secrets: [{ key: 'wecom_mcp_1', saved: true }],
    node: async ({ method }) => {
      if (method === 'ws/poll' && polled++) {
        return { ok: true, result: { ok: true, status: 'conflict', binding, conflictAt: Date.now(), errorCode: 'WS_CONFLICT', messages: [] } };
      }
      if (!method.startsWith('ws/')) return { ok: true, result: { ok: true, body: '{"userid":"owner"}' } };
      return { ok: true, result: { ok: true, status: 'connected', binding, messages: [] } };
    },
  });
  const session_context = { session_id: 'task' };
  const created = await app.tool('follow_card', { chat_id: 'peer', goal: 'wait', session_context }, 'card-call');
  assert.equal(created.stage, 'active');
  await app.tool('follow_read_replies', { card_id: created.card_id, session_context });
  await app.emitHost({ type: 'event', name: 'card-action', callId: 'card-call', actionId: 'wflw:refresh' });
  const card = app.messages.findLast((m) => m.type === 'card-update' && m.callId === 'card-call');
  assert.match(card.html, /组织的企业微信机器人/);
  assert.match(card.html, /个人企微 IM/);
  assert.match(card.html, /wflw:retry/);
  const notify = app.messages.findLast((m) => m.type === 'notify');
  assert.match(notify.text, /组织的企业微信机器人.*个人企微 IM/);
});

test('older hosts add no link state, and opening Cindy settings reports why it could not', async () => {
  const { network } = discovering(() => networkJson({ orgs: [orgEntry()] }));
  const older = openRuntime({ context: orgContext, network });
  assert.deepEqual(await older.settings('org-im'), {});
  assert.equal((await older.settings('org-open-im')).errorCode, 'UNSUPPORTED_CAPABILITY');

  const requests = [];
  const newer = openRuntime({ context: orgContext, network, hostRequest: (request) => {
    requests.push(request);
    if (request.kind === 'org-im-status') {
      return { ok: true, provider: 'wecom', discoverUrl: DISCOVER_URL, enabled: true, linked: true, botName: ' Cindy\n助手 ' };
    }
    return { ok: false, errorCode: 'PERMISSION_DENIED' };
  } });
  assert.deepEqual(await newer.settings('org-im'), { im: { enabled: true, linked: true, botName: 'Cindy 助手' } });
  assert.equal((await newer.settings('org-open-im')).errorCode, 'PERMISSION_DENIED');
  assert.equal((await newer.settings('org-open-im', { connect: true })).errorCode, 'PERMISSION_DENIED');
  assert.deepEqual(requests, [
    { kind: 'org-im-status', provider: 'wecom' },
    { kind: 'open-org-im-settings', provider: 'wecom' },
    { kind: 'open-org-im-settings', provider: 'wecom', intent: 'connect' },
  ]);
});

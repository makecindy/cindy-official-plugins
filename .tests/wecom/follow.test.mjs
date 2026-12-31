import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { openRuntime } from './harness.mjs';
import { handle } from '../../wecom/node/mcp-transport.cjs';
import { createWsManager, WS_URL } from '../../wecom/node/ws-follow.cjs';

const ok = (result) => Response.json({ errcode: 0, results_json: JSON.stringify({ result: JSON.stringify(result) }) });

function createFakeSocket() {
  const listeners = new Map();
  const sent = [];
  const socket = {
    readyState: 1,
    closed: false,
    sent,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    send(data) { sent.push(JSON.parse(data)); },
    close() {
      if (socket.closed) return;
      socket.closed = true;
      socket.readyState = 3;
      socket.emit('close', {});
    },
    emit(type, event) {
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
    deliver(frame) {
      socket.emit('message', { data: JSON.stringify(frame) });
    },
  };
  return socket;
}

test('open_url routes official WeCom doc, sheet, smartsheet, mind, flowchart and drive links and rejects unsafe URLs', async () => {
  const binding = randomUUID();
  const saved = JSON.stringify({ existing: { botid: 'fixture-bot', secret: 'fixture-secret' }, binding });
  const called = [];
  const send = async (target, options) => {
    const path = new URL(target).pathname;
    if (path === '/cgi-bin/aibot/cli/get_cli_config') return Response.json({ errcode: 0, token: 'tok' });
    const body = JSON.parse(options.body);
    called.push({ path, payload: JSON.parse(body.payload) });
    return ok({ ok: true, path });
  };
  const app = openRuntime({
    kv: { personal: { slot: 1, binding } },
    secrets: [{ key: 'wecom_mcp_1', saved: true }],
    node: async (req) => ({ ok: true, result: await handle({ ...req, cindy: { secrets: { wecom_mcp_1: saved } } }, send) }),
  });

  const cases = [
    ['https://doc.weixin.qq.com/doc/w3_abc123#sec', 'doc', '/cli/doc/contents/get', { docid: 'https://doc.weixin.qq.com/doc/w3_abc123', content_type: 'markdown' }, { content_type: 'markdown' }],
    ['https://doc.weixin.qq.com/sheet/e3_s1', 'sheet', '/cli/sheet/get', { docid: 'https://doc.weixin.qq.com/sheet/e3_s1' }, {}],
    ['https://doc.weixin.qq.com/smartsheet/e3_ss1', 'smartsheet', '/cli/smartsheet/get', { docid: 'https://doc.weixin.qq.com/smartsheet/e3_ss1' }, {}],
    ['https://doc.weixin.qq.com/mind/m3_1', 'mind', '/cli/doc/minds/get', { docid: 'https://doc.weixin.qq.com/mind/m3_1' }, {}],
    ['https://doc.weixin.qq.com/flowchart/f3_1', 'flowchart', '/cli/doc/flowcharts/pages/list', { docid: 'https://doc.weixin.qq.com/flowchart/f3_1' }, {}],
    // Links copied from WeCom carry a share code; other parameters are kept.
    ['https://doc.weixin.qq.com/doc/w3_abc123?scode=FIXTURE', 'doc', '/cli/doc/contents/get', { docid: 'https://doc.weixin.qq.com/doc/w3_abc123' }, {}],
    ['https://doc.weixin.qq.com/sheet/e3_s1?scode=FIXTURE&tab=BB08J2', 'sheet', '/cli/sheet/get', { docid: 'https://doc.weixin.qq.com/sheet/e3_s1?tab=BB08J2' }, {}],
    ['https://doc.weixin.qq.com/smartsheet/e3_ss1?tab=t1&SCODE=a&scode=b', 'smartsheet', '/cli/smartsheet/get', { docid: 'https://doc.weixin.qq.com/smartsheet/e3_ss1?tab=t1' }, {}],
    ['https://drive.weixin.qq.com/s?k=AbC_123', 'disk', '/cli/disk/files/get', { url: 'https://drive.weixin.qq.com/s?k=AbC_123' }, {}],
    ['https://drive.weixin.qq.com/s?k=Fold_9', 'disk', '/cli/disk/files/list', { scope: 'folder_children', url: 'https://drive.weixin.qq.com/s?k=Fold_9', limit: 20 }, { scope: 'folder_children', limit: 20 }],
  ];
  for (const [url, kind, path, expectedPayload, extra] of cases) {
    const res = await app.operation('open_url', { url, ...extra });
    assert.equal(res.data.kind, kind);
    assert.deepEqual(called.at(-1), { path, payload: expectedPayload });
  }

  const count = called.length;
  for (const bad of [
    'http://doc.weixin.qq.com/doc/w3_plain',
    'https://evil.example.test/doc/w3_abc',
    'https://user@doc.weixin.qq.com/doc/w3_abc',
    'https://doc.weixin.qq.com/doc/w3_abc?uaKey=secret',
    'https://drive.weixin.qq.com/s?k=1&apikey=secret',
    'https://doc.weixin.qq.com/doc/w3_abc?scode=FIXTURE&access_token=secret',
  ]) {
    assert.equal((await app.operation('open_url', { url: bad })).errorCode, 'INVALID_ARGUMENT');
  }
  assert.equal(called.length, count);
});

test('ws-follow authenticates via vault, buffers deduplicated redacted replies, and stops on conflict without reconnecting', () => {
  const binding = randomUUID();
  const secret = 'fixture-ws-secret-value';
  const saved = JSON.stringify({ existing: { botid: 'fixture-bot', secret }, binding });
  const sockets = [];
  const urls = [];
  const manager = createWsManager((url) => {
    urls.push(url);
    const sock = createFakeSocket();
    sockets.push(sock);
    return sock;
  });

  const started = manager.handle({
    method: 'ws/start1',
    params: { binding },
    cindy: { secrets: { wecom_mcp_1: saved } },
  });
  assert.equal(started.ok, true);
  assert.equal(started.status, 'connecting');
  assert.deepEqual(urls, [WS_URL]);

  const sock1 = sockets[0];
  sock1.emit('open', {});
  assert.equal(sock1.sent.length, 1);
  assert.equal(sock1.sent[0].cmd, 'aibot_subscribe');
  assert.equal(sock1.sent[0].body.bot_id, 'fixture-bot');
  assert.equal(sock1.sent[0].body.secret, secret);

  sock1.deliver({ headers: { req_id: sock1.sent[0].headers.req_id }, errcode: 0, errmsg: 'ok' });
  assert.equal(manager.handle({ method: 'ws/poll' }).status, 'connected');

  // Deliver a text message containing the secret + duplicate msgid + mixed message
  const msgFrame = {
    cmd: 'aibot_msg_callback',
    headers: { req_id: 'cb_1' },
    body: {
      msgid: 'msg-1', chattype: 'single', from: { userid: 'colleague-1' },
      msgtype: 'text', text: { content: 'Repo ready ' + secret + ' https://qyapi.weixin.qq.com/mcp/bot/doc?uaKey=leak' },
    },
  };
  sock1.deliver(msgFrame);
  sock1.deliver(msgFrame); // duplicate ignored
  sock1.deliver({
    cmd: 'aibot_msg_callback',
    headers: { req_id: 'cb_2' },
    body: {
      msgid: 'msg-2', chattype: 'group', chatid: 'group-1', from: { userid: 'colleague-2' },
      msgtype: 'mixed', mixed: { msg_item: [{ msgtype: 'text', text: { content: 'Approved' } }, { msgtype: 'image' }] },
    },
  });

  const drained = manager.handle({ method: 'ws/poll' });
  assert.equal(drained.messages.length, 2);
  assert.equal(drained.messages[0].chatId, 'colleague-1');
  assert.doesNotMatch(drained.messages[0].text, /fixture-ws-secret-value|uaKey=leak/);
  assert.match(drained.messages[0].text, /Repo ready/);
  assert.equal(drained.messages[1].chatId, 'group-1');
  assert.equal(drained.messages[1].text, 'Approved\n[图片]');
  assert.equal(manager.handle({ method: 'ws/poll' }).messages.length, 0);

  // Trigger WeCom disconnected_event conflict
  sock1.deliver({
    cmd: 'aibot_event_callback',
    headers: { req_id: 'ev_1' },
    body: { event: { eventtype: 'disconnected_event' } },
  });
  assert.equal(sock1.closed, true);
  assert.equal(sockets.length, 1); // Never auto-reconnected
  const conflict = manager.handle({ method: 'ws/poll' });
  assert.equal(conflict.status, 'conflict');
  assert.equal(conflict.errorCode, 'WS_CONFLICT');
  assert.ok(conflict.conflictAt > 0);

  // Explicit stop resets to idle
  assert.equal(manager.handle({ method: 'ws/stop' }).status, 'idle');
});

test('follow_card starts on-demand WS, delivers replies, surfaces conflict with retry, and stops WS on finish', async () => {
  const binding = randomUUID();
  const saved = JSON.stringify({ existing: { botid: 'fixture-bot', secret: 'fixture-secret' }, binding });
  const sockets = [];
  const manager = createWsManager(() => {
    const sock = createFakeSocket();
    sockets.push(sock);
    return sock;
  });
  const send = async (target) => {
    const path = new URL(target).pathname;
    if (path === '/cgi-bin/aibot/cli/get_cli_config') return Response.json({ errcode: 0, token: 'tok' });
    if (path === '/cli/identity/whoami') return ok({ userid: 'self-user' });
    return ok({});
  };
  const app = openRuntime({
    kv: { personal: { slot: 1, binding } },
    secrets: [{ key: 'wecom_mcp_1', saved: true }],
    node: async (req) => {
      if (req.method.startsWith('ws/')) {
        return { ok: true, result: manager.handle({ ...req, cindy: { secrets: { wecom_mcp_1: saved } } }) };
      }
      return { ok: true, result: await handle({ ...req, cindy: { secrets: { wecom_mcp_1: saved } } }, send) };
    },
  });

  // Update defaults via set_follow_settings
  const updated = await app.tool('set_follow_settings', { max_turns: 8, duration_hours: 48, auto_reply: true });
  assert.equal(updated.defaults.max_turns, 8);
  assert.equal(updated.defaults.duration_hours, 48);
  assert.equal(updated.defaults.auto_reply, true);

  // Start follow_card inheriting defaults
  const created = await app.tool('follow_card', {
    chat_id: 'chat-target', target_name: 'Alice', goal: 'Wait for repo URL then fix bug',
    session_context: { session_id: 'sess-1' },
  }, 'card-call-1');
  assert.equal(created.stage, 'active');
  assert.equal(created.max_turns, 8);
  assert.equal(created.duration_hours, 48);
  assert.equal(sockets.length, 1);
  assert.ok(app.hostCalls.some((c) => c.tool === 'schedule_create' && c.args.webhookTrigger.maxRuns === 8));
  assert.ok(app.messages.some((m) => m.type === 'card-update' && m.callId === 'card-call-1'));

  // Authenticate WS and push colleague reply
  const sock1 = sockets[0];
  sock1.emit('open', {});
  sock1.deliver({ headers: { req_id: sock1.sent[0].headers.req_id }, errcode: 0 });
  sock1.deliver({
    cmd: 'aibot_msg_callback',
    headers: { req_id: 'cb-reply' },
    body: { msgid: 'r1', chattype: 'single', from: { userid: 'chat-target' }, msgtype: 'text', text: { content: 'https://github.com/example/repo' } },
  });

  // Read buffered replies (drains WS and publishes routine event)
  const session_context = { session_id: 'sess-1' };
  const replies = await app.tool('follow_read_replies', { card_id: created.card_id, session_context });
  assert.equal(replies.count, 1);
  assert.equal(replies.replies[0].text, 'https://github.com/example/repo');
  assert.ok(app.routines.some((r) => r.action === 'publish' && r.event.type === 'im.message.received' && r.event.data.chat_id === 'chat-target'));

  // Simulate WeCom conflict while active
  sock1.deliver({
    cmd: 'aibot_event_callback',
    headers: { req_id: 'ev-conflict' },
    body: { event: { eventtype: 'disconnected_event' } },
  });
  await app.emitHost({ type: 'event', name: 'card-action', callId: 'card-call-1', actionId: 'wflw:refresh' });
  const conflictCard = app.messages.findLast((m) => m.type === 'card-update' && m.callId === 'card-call-1');
  assert.match(conflictCard.html, /长连接冲突/);
  assert.match(conflictCard.html, /wflw:retry/);
  assert.match(conflictCard.html, /data-ghost-action="wflw:retry"/);
  assert.doesNotMatch(conflictCard.html, / data-action=/);
  assert.ok(app.messages.some((m) => m.type === 'notify' && m.tone === 'warning'));

  // User clicks Retry after stopping Desktop IM
  await app.emitHost({ type: 'event', name: 'card-action', callId: 'card-call-1', actionId: 'wflw:retry' });
  assert.equal(sockets.length, 2);
  sockets[1].emit('open', {});
  sockets[1].deliver({ headers: { req_id: sockets[1].sent[0].headers.req_id }, errcode: 0 });

  // Finish card -> deletes schedule and stops WS cleanly
  const finished = await app.tool('follow_card', { card_id: created.card_id, finish: true, status_note: 'Done', session_context }, 'card-call-2');
  assert.equal(finished.stage, 'done');
  assert.equal(app.messages.findLast((m) => m.type === 'card-update').sourceCallId, 'card-call-2');
  assert.equal(finished.ws_status, 'idle');
  assert.equal(sockets[1].closed, true);
  assert.ok(app.hostCalls.some((c) => c.tool === 'schedule_delete'));
});

function followFixture(overrides = {}) {
  const binding = randomUUID();
  const messages = [];
  const methods = [];
  const app = openRuntime({
    kv: { personal: { slot: 1, binding } },
    secrets: [{ key: 'wecom_mcp_1', saved: true }],
    node: async ({ method }) => {
      methods.push(method);
      if (!method.startsWith('ws/')) return { ok: true, result: { ok: true, body: '{"userid":"owner"}' } };
      return { ok: true, result: { ok: true, status: 'connected', binding, messages: messages.splice(0) } };
    },
    ...overrides,
  });
  const call = (tool, args, id = 'task') => app.tool(tool, { ...args, session_context: { session_id: id } });
  const start = (args) => call('follow_card', { chat_id: 'peer', goal: 'wait', ...args });
  const push = (chatId) => messages.push({ msgId: randomUUID(), chatId, senderId: chatId,
    chatType: 'single', msgType: 'text', text: 'reply', receivedAt: Date.now() });
  return { app, call, start, push, methods };
}

test('parallel follow creation keeps both cards discoverable and delivers to both', async () => {
  const { app, call, push } = followFixture();
  const created = await Promise.all(['one', 'two'].map((chat_id) => app.tool('follow_card', {
    chat_id, goal: 'wait', session_context: { session_id: 'task' },
  }, 'create-' + chat_id)));
  assert.notEqual(created[0].card_id, created[1].card_id);
  assert.ok(created.every((c) => c.stage === 'active'));
  const { cards } = await call('follow_settings', {});
  assert.deepEqual(cards.map((c) => c.card_id).sort(), created.map((c) => c.card_id).sort());
  push('one');
  push('two');
  for (const { card_id } of created) assert.equal((await call('follow_read_replies', { card_id })).count, 1);
  assert.equal(app.routines.filter((r) => r.action === 'publish').length, 2);
});

test('a delayed event receipt cannot revive a finished or paused follow', async () => {
  for (const stage of ['done', 'paused', 'restarted']) {
    let resume, entered;
    const publishing = new Promise((resolve) => { entered = resolve; });
    const pending = new Promise((resolve) => { resume = resolve; });
    const { app, start, call, push } = followFixture({
      onRoutine(req) {
        if (req.action !== 'publish') return { ok: true };
        entered();
        return pending;
      },
    });
    const { card_id } = await start();
    push('peer');
    const poll = call('follow_read_replies', { card_id });
    await publishing;
    if (stage === 'done') {
      assert.equal((await call('follow_card', { card_id, finish: true })).stage, 'done');
    } else {
      await app.emitHost({ type: 'event', name: 'card-action', callId: 'test-call', actionId: 'wflw:pause' });
    }
    if (stage === 'restarted') {
      await app.emitHost({ type: 'event', name: 'card-action', callId: 'test-call', actionId: 'wflw:resume' });
    }
    const before = app.state.disk.get('follow/cards/' + card_id + '.json');
    resume({ ok: true, accepted: 1 });
    await poll;
    const saved = JSON.parse(app.state.disk.get('follow/cards/' + card_id + '.json'));
    assert.equal(JSON.stringify(saved), before);
    if (stage === 'restarted') {
      assert.equal(saved.stage, 'active');
      assert.equal(saved.lastReplyAt, undefined);
      continue;
    }
    assert.equal(saved.stage, stage);
    assert.equal(saved.scheduleId, null);
    assert.equal((await call('follow_settings', {})).ws_status, 'idle');
  }
});

test('follow does not claim success when scheduler discovery or creation fails', async () => {
  for (const sources of [[], [{ plugin: 'wecom', events: [{ type: 'im.message.received' }] }]]) {
    const { start, methods } = followFixture({ onHostCall: () => ({
      content: [{ type: 'text', text: JSON.stringify({ ok: true, data: { sources } }) }],
    }) });
    assert.equal((await start()).ok, false);
    assert.ok(!methods.includes('ws/start1') || methods.includes('ws/stop'));
  }
});

test('follow isolates replies and controls by task and bot and skips unrelated conversations', async () => {
  const { app, start, call, push } = followFixture();
  const { card_id } = await start();
  push('unrelated');
  push('peer');
  assert.equal((await call('follow_read_replies', { card_id })).count, 1);
  assert.equal((await call('follow_read_replies', { chat_id: 'peer' })).count, 1);
  assert.equal((await call('follow_read_replies', { card_id }, 'other')).ok, false);
  assert.equal((await call('follow_card', { card_id, finish: true }, 'other')).ok, false);
  assert.equal((await call('follow_read_replies', { chat_id: 'peer' }, 'other')).ok, false);
  assert.ok(![...app.state.disk.values()].join('').includes('unrelated'));
  assert.equal(app.routines.filter((r) => r.action === 'publish').length, 1);
  app.state.kv.personal.binding = randomUUID();
  assert.equal((await call('follow_read_replies', { card_id })).ok, false);
  assert.equal((await call('follow_settings', {})).cards.length, 0);
});

test('the last permitted reply closes the listener even on hosts supporting maxRuns', async () => {
  const { app, start, call, push, methods } = followFixture();
  const { card_id } = await start({ max_turns: 1 });
  app.state.schedule = { status: 'active', webhookStatus: { dispatched: 0 } };
  push('peer');
  await call('follow_read_replies', { card_id });
  assert.equal((await call('follow_settings', {})).cards[0].turns_used, 0);
  app.state.schedule = { status: 'paused', webhookStatus: { dispatched: 1, limitReachedAt: Date.now() } };
  push('peer');
  assert.equal((await call('follow_read_replies', { card_id })).count, 2);
  await app.emitHost({ type: 'routine-subscriptions', subscriptions: [] });
  assert.equal((await call('follow_settings', {})).cards[0].stage, 'limit_reached');
  assert.ok(methods.includes('ws/stop'));
});

test('pausing from the host and replacing the bot stop old listeners', async () => {
  const { app, start, call, methods } = followFixture();
  await start();
  app.state.schedule = { status: 'paused' };
  await app.emitHost({ type: 'routine-subscriptions', subscriptions: [] });
  assert.equal((await call('follow_settings', {})).cards[0].stage, 'paused');
  assert.equal(methods.at(-1), 'ws/stop');
  await start();
  app.state.kv.personal.binding = randomUUID();
  await app.settings('ws-stop');
  assert.equal(methods.at(-1), 'ws/stop');
  assert.ok(app.hostCalls.some((c) => c.tool === 'schedule_delete'));
});

test('the worker never forwards queued messages or bot echoes after rebinding', () => {
  const socket = createFakeSocket();
  const manager = createWsManager(() => socket);
  function connect() {
    const binding = randomUUID();
    const saved = JSON.stringify({ existing: { botid: 'fixture-bot', secret: 'fixture-secret' }, binding });
    manager.handle({ method: 'ws/start1', params: { binding }, cindy: { secrets: { wecom_mcp_1: saved } } });
  }
  connect();
  function send(userid) {
    socket.deliver({ cmd: 'aibot_msg_callback', body: {
      msgid: randomUUID(), chattype: 'single', from: { userid }, msgtype: 'text', text: { content: 'msg' },
    } });
  }
  send('fixture-bot');
  assert.equal(manager.handle({ method: 'ws/poll' }).messages.length, 0);
  send('peer');
  connect();
  assert.equal(manager.handle({ method: 'ws/poll' }).messages.length, 0);
});

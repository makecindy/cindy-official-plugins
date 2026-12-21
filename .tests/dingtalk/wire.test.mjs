import assert from 'node:assert/strict';
import test from 'node:test';
import { requireNode, TOKEN } from './harness.mjs';

const wire = requireNode('modules/wire.js');
const { createStream } = requireNode('node/stream.cjs');
// One worker per process, as Cindy runs it. MCP sessions are kept per token,
// so each test uses its own token.
const transport = requireNode('node/transport.cjs');
const call = (method, params = {}, token = TOKEN) => ({ jsonrpc: '2.0', id: 1, method, params, cindy: { secrets: { dingtalk_token: token } } });
const json = (data, init = {}) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' }, ...init });

// A fake MCP gateway that records every request and answers by JSON-RPC method.
function gateway(onCall, { session = 'session-1', initializeError } = {}) {
  const seen = [];
  const fetch = async (url, init) => {
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    seen.push({ url, method: init.method, headers: init.headers, body, redirect: init.redirect });
    if (new URL(url).hostname === 'mcp.dingtalk.com') return onCall({ url, body, headers: init.headers });
    if (body.method === 'initialize') {
      if (initializeError?.(body.params.protocolVersion)) return json({ jsonrpc: '2.0', id: body.id, error: { code: -32602, message: 'unsupported' } });
      return json({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: body.params.protocolVersion } }, { headers: { 'content-type': 'application/json', 'mcp-session-id': session } });
    }
    if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
    return onCall({ url, body, headers: init.headers });
  };
  return { fetch, seen };
}

test('MCP calls carry both DingTalk auth headers, negotiate a session and unwrap JSON text results', async () => {
  const { handle } = transport;
  const { fetch, seen } = gateway(({ body }) => {
    assert.equal(body.method, 'tools/call');
    assert.deepEqual(body.params, { name: 'list_conversations', arguments: { limit: 5 } });
    return new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: JSON.stringify(JSON.stringify({ items: [1, 2] })) }] } })}\n\n`,
      { headers: { 'content-type': 'text/event-stream' } });
  });
  const result = await handle(call('mcp/call', { server: 'im', name: 'list_conversations', arguments: { limit: 5 } }), { fetch });
  assert.equal(result.ok, true);
  assert.deepEqual(JSON.parse(result.body), { isError: false, data: { items: [1, 2] } });
  assert.deepEqual(seen.map(({ body }) => body.method), ['initialize', 'notifications/initialized', 'tools/call']);
  for (const request of seen) {
    assert.equal(request.url, 'https://mcp-gw.dingtalk.com/server/' + wire.DT_SERVERS.im[1]);
    assert.equal(request.headers.Authorization, 'Bearer ' + TOKEN);
    assert.equal(request.headers['x-user-access-token'], TOKEN);
    assert.equal(request.redirect, 'manual');
  }
  assert.equal(seen[0].headers['Mcp-Session-Id'], undefined);
  assert.equal(seen[2].headers['Mcp-Session-Id'], 'session-1');
  assert.equal(seen[2].headers['MCP-Protocol-Version'], '2025-03-26');
});

test('initialize falls back to an older protocol only after a JSON-RPC error', async () => {
  const { handle } = transport;
  const { fetch, seen } = gateway(({ body }) => json({ jsonrpc: '2.0', id: body.id, result: { tools: [
    { name: 'search_groups', description: 'Search', inputSchema: { type: 'object' } },
    { name: 'create_group', description: 'Create' },
    { name: 'bad name' },
  ] } }), { initializeError: (version) => version !== '2024-11-05' });
  const result = await handle(call('mcp/list', { server: 'im' }, TOKEN + 'b'), { fetch });
  const data = JSON.parse(result.body);
  assert.deepEqual(data.tools.map(({ name, readOnly }) => [name, readOnly]), [['search_groups', true], ['create_group', false]]);
  assert.deepEqual(seen.filter(({ body }) => body.method === 'initialize').map(({ body }) => body.params.protocolVersion), ['2025-03-26', '2024-11-05']);
});

test('refusals before a call runs are reported as not sent; tool errors after it may have run are sent', async () => {
  const { handle } = transport;
  const status = (code) => gateway(() => new Response('{}', { status: code }));
  assert.deepEqual(await handle(call('mcp/call', { server: 'chat', name: 'send_personal_message' }, TOKEN + 'c'), status(401)),
    { ok: false, errorCode: 'DINGTALK_AUTH_FAILED', sent: false, status: 401 });
  const refusal = gateway(({ body }) => json({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: JSON.stringify({ errorCode: 'TOKEN_VERIFIED_FAILED' }) }] } }));
  assert.deepEqual(await handle(call('mcp/call', { server: 'im', name: 'list_x' }, TOKEN + 'd'), refusal), { ok: false, errorCode: 'DINGTALK_AUTH_FAILED', sent: false });
  const invalid = gateway(({ body }) => json({ jsonrpc: '2.0', id: body.id, error: { code: -32602, message: 'missing receiverUserId' } }));
  assert.deepEqual(await handle(call('mcp/call', { server: 'chat', name: 'send_personal_message' }, TOKEN + 'e'), invalid),
    { ok: false, errorCode: 'DINGTALK_REJECTED', sent: false, detail: 'missing receiverUserId' });
  const failed = gateway(({ body }) => json({ jsonrpc: '2.0', id: body.id, error: { code: -32000, message: 'internal' } }));
  assert.equal((await handle(call('mcp/call', { server: 'chat', name: 'send_personal_message' }, TOKEN + 'f'), failed)).sent, true);
  const redirect = gateway(() => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example.test/' } }));
  assert.equal((await handle(call('mcp/call', { server: 'chat', name: 'x' }, TOKEN + 'g'), redirect)).errorCode, 'DINGTALK_REDIRECT');
  const offline = { fetch: async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); } };
  assert.deepEqual(await handle(call('mcp/call', { server: 'chat', name: 'x' }, TOKEN + 'h'), offline), { ok: false, errorCode: 'DINGTALK_NETWORK', sent: false });
});

test('the worker rejects unknown methods, missing tokens, unknown servers and responses that echo the token', async () => {
  const { handle } = transport;
  assert.deepEqual(await handle({ method: 'mcp/post1', params: {} }), { ok: false, rejected: true });
  assert.deepEqual(await handle({ method: 'mcp/call', params: {} }), { ok: false, errorCode: 'AUTH_REQUIRED', sent: false });
  assert.deepEqual(await handle({ method: 'mcp/read', params: { next: 'missing' } }), { ok: false, errorCode: 'NOT_FOUND', sent: false });
  let touched = false;
  const none = { fetch: async () => { touched = true; throw new Error('no'); } };
  assert.equal((await handle(call('mcp/call', { server: 'constructor', name: 'x' }), none)).errorCode, 'UNKNOWN_SERVER');
  assert.equal(touched, false);
  const echo = gateway(({ body }) => json({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'token ' + TOKEN + 'i' }] } }));
  assert.deepEqual(await handle(call('mcp/call', { server: 'im', name: 'list_x' }, TOKEN + 'i'), echo), { ok: false, errorCode: 'DINGTALK_BAD_RESPONSE', sent: true });
});

test('large results are handed back in chunks the runtime reads with mcp/read', async () => {
  const { handle } = transport;
  const big = 'x'.repeat(300 * 1024);
  const { fetch } = gateway(({ body }) => json({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: big }] } }));
  let part = await handle(call('mcp/call', { server: 'doc', name: 'get_document' }, TOKEN + 'j'), { fetch });
  let text = part.body;
  while (part.next) {
    part = await handle({ method: 'mcp/read', params: { next: part.next } });
    text += part.body;
  }
  assert.equal(JSON.parse(text).data, big);
});

test('the CLI access check follows dws classification and the control plane uses the same headers', async () => {
  assert.equal(wire.dtDenialReason({ success: true, result: { cliAuthEnabled: true } }), '');
  assert.equal(wire.dtDenialReason({ success: true, result: { cliAuthEnabled: false } }), 'cli_not_enabled');
  assert.equal(wire.dtDenialReason({ success: true, result: { cliAuthEnabled: false, userScope: 'specified' } }), 'user_not_allowed');
  assert.equal(wire.dtDenialReason({ success: true, result: { cliAuthEnabled: false, userScope: 'forbidden' } }), 'user_forbidden');
  assert.equal(wire.dtDenialReason({ success: true, result: { cliAuthEnabled: false, channelScope: 'specified' } }), 'channel_required');
  assert.equal(wire.dtDenialReason({ success: true, result: { cliAuthEnabled: false, channelScope: 'specified', allowedChannels: ['a'] } }, 'b'), 'channel_not_allowed');
  assert.equal(wire.dtDenialReason({ success: false, errorCode: 'ENTERPRISE_NOT_AUTHORIZED' }), 'enterprise_not_authorized');
  assert.equal(wire.dtDenialReason({ success: false, errorCode: 'NO_AUTH' }), 'no_auth');
  assert.equal(wire.dtDenialReason(null), 'unknown');
  for (const name of ['get_x', 'list_x', 'query_x', 'search_x', 'unread_x', 'enterprise_person_search', 'read_whiteboard_content']) assert.equal(wire.dtIsReadTool(name), true, name);
  for (const name of ['send_personal_message', 'create_x', 'getx', 'read_x']) assert.equal(wire.dtIsReadTool(name), false, name);
  assert.equal(Object.keys(wire.DT_SERVERS).length, 27);

  const { handle } = transport;
  const seen = [];
  const fetch = async (url, init) => {
    seen.push({ url, init });
    const path = new URL(url).pathname;
    if (path === '/cli/cliAuthEnabled') return json({ success: true, result: { cliAuthEnabled: false, userScope: 'specified', hasDwsApply: true } });
    if (path === '/cli/superAdmin') return json({ success: true, result: [{ staffId: 'admin-1', name: 'Admin' }, { staffId: 'bad id' }] });
    if (path === '/cli/sendCliAuthApply') return json({ success: false, errorCode: 'DWS_USE_APPLY_DUPLICATE' });
    throw new Error('unexpected ' + url);
  };
  assert.deepEqual(JSON.parse((await handle(call('access/status'), { fetch })).body), { reason: 'user_not_allowed', errorCode: '', applied: true, userScope: 'specified' });
  assert.deepEqual(JSON.parse((await handle(call('access/admins'), { fetch })).body), { admins: [{ staffId: 'admin-1', name: 'Admin' }] });
  assert.deepEqual(JSON.parse((await handle(call('access/apply', { adminStaffId: 'admin-1' }), { fetch })).body), { applied: true, duplicate: true });
  assert.equal((await handle(call('access/apply', { adminStaffId: '../x' }), { fetch })).errorCode, 'INVALID_ARGUMENT');
  assert.equal(seen[2].url, 'https://mcp.dingtalk.com/cli/sendCliAuthApply?adminStaffId=admin-1');
  for (const { init } of seen) {
    assert.equal(init.method, 'GET');
    assert.equal(init.headers['x-user-access-token'], TOKEN);
  }
});

test('personal event subscriptions filter one chat and stream tickets only reach DingTalk hosts', async () => {
  const { handle } = transport;
  const seen = [];
  let endpoint = 'wss://wss-open-connection.dingtalk.com/connect';
  const fetch = async (url, init) => {
    seen.push({ url, headers: init.headers, body: init.body && JSON.parse(init.body) });
    const path = new URL(url).pathname;
    if (path === '/dws/subscription/user') return json({ success: true, result: { subId: 'sub-1' } });
    if (path === '/dws/subscription/cancel') return json({ success: true });
    if (path === '/stream/connections/ticket') return json({ success: true, result: { endpoint, ticket: 'ticket-1' } });
    throw new Error('unexpected ' + url);
  };
  const group = await handle(call('event/subscribe', { clientId: 'ding-app', kind: 'group', target: 'cid-group', expiresAt: Date.UTC(2026, 0, 2), name: 'Cindy · Team', idempotencyKey: 'card:1' }), { fetch });
  assert.deepEqual(JSON.parse(group.body), { subId: 'sub-1' });
  assert.equal(seen[0].headers['X-DWS-Client-Id'], 'ding-app');
  assert.equal(seen[0].headers['X-DWS-Source-Id'], 'open');
  assert.equal(seen[0].body.eventKey, wire.DT_EVENT_KEYS.group);
  assert.deepEqual(JSON.parse(seen[0].body.filterRule), { openConversationId: 'cid-group' });
  assert.equal(seen[0].body.expiresAt, '2026-01-02T00:00:00Z');
  assert.deepEqual(seen[0].body.ext, { ruleType: 'group', name: 'Cindy · Team', idempotencyKey: 'card:1' });
  await handle(call('event/subscribe', { clientId: 'ding-app', kind: 'single', target: '$:LWCP_v1:$abc' }), { fetch });
  assert.deepEqual(JSON.parse(seen[1].body.filterRule), { targetUid: '$:LWCP_v1:$abc', targetUidType: 'openDingtalkId' });
  assert.equal(seen[1].body.ext.ruleType, 'singleChat');
  assert.deepEqual(JSON.parse((await handle(call('event/cancel', { clientId: 'ding-app', subId: 'sub-1' }), { fetch })).body), { cancelled: true });

  const sockets = [];
  class FakeSocket extends EventTarget {
    constructor(url) { super(); this.url = url; this.sent = []; sockets.push(this); }
    send(data) { this.sent.push(JSON.parse(data)); }
    close() { this.closed = true; }
  }
  assert.deepEqual(await handle(call('stream/start', { clientId: 'ding-app' }), { fetch, WebSocket: FakeSocket }), { ok: true, status: 'connecting' });
  assert.equal(sockets[0].url, 'wss://wss-open-connection.dingtalk.com/connect?ticket=ticket-1');
  await handle({ method: 'stream/stop', params: {} });
  endpoint = 'wss://attacker.example.test/connect';
  assert.equal((await handle(call('stream/start', { clientId: 'ding-app' }), { fetch, WebSocket: FakeSocket })).errorCode, 'DINGTALK_STREAM_UNTRUSTED');
  assert.equal(sockets.length, 1);
});

test('the event stream acks frames, normalizes messages, drops duplicates and stops on disconnect', () => {
  const sockets = [];
  class FakeSocket extends EventTarget {
    constructor(url) { super(); this.url = url; this.sent = []; sockets.push(this); }
    send(data) { this.sent.push(JSON.parse(data)); }
    close() { this.closed = true; }
  }
  const stream = createStream();
  stream.start('wss://wss-open-connection.dingtalk.com/connect?ticket=t', FakeSocket);
  const socket = sockets[0];
  socket.dispatchEvent(new Event('open'));
  const frame = (type, headers, data) => socket.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify({ type, headers, data }) }));
  frame('SYSTEM', { topic: 'ping', messageId: 'ping-1' }, '{"opaque":"1"}');
  const event = {
    eventId: 'evt-1', eventKey: wire.DT_EVENT_KEYS.group, subId: 'sub-1',
    payload: { body: JSON.stringify({ openMessageId: 'msg-1', openConversationId: 'cid-group', senderOpenDingTalkId: 'open-peer', senderNick: 'Peer', content: JSON.stringify({ text: 'done\u0007' }), createTime: 1700000000000 }) },
  };
  frame('EVENT', { topic: 'dws_event', messageId: 'm-1' }, JSON.stringify(event));
  frame('EVENT', { topic: 'dws_event', messageId: 'm-2' }, JSON.stringify(event));
  assert.deepEqual(socket.sent.map(({ headers, data }) => [headers.messageId, data]), [
    ['ping-1', '{"opaque":"1"}'], ['m-1', '{"status":"SUCCESS","message":"success"}'], ['m-2', '{"status":"SUCCESS","message":"success"}'],
  ]);
  const polled = stream.poll();
  assert.equal(polled.status, 'connected');
  assert.equal(polled.messages.length, 1);
  const [message] = polled.messages;
  assert.equal(typeof message.receivedAt, 'number');
  delete message.receivedAt;
  assert.deepEqual(message, {
    eventId: 'evt-1', eventKey: wire.DT_EVENT_KEYS.group, subId: 'sub-1', chatId: 'cid-group', messageId: 'msg-1',
    senderId: 'open-peer', senderName: 'Peer', chatType: 'group', msgType: 'text', text: 'done', occurredAt: 1700000000000,
  });
  frame('SYSTEM', { topic: 'disconnect', messageId: 'bye' }, '');
  assert.equal(socket.closed, true);
  assert.deepEqual(stream.poll(), { ok: true, status: 'disconnected', errorCode: 'SERVER_DISCONNECT', messages: [], more: false });
  assert.deepEqual(stream.stop(), { ok: true, status: 'idle' });
});

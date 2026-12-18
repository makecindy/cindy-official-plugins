import assert from 'node:assert/strict';
import test from 'node:test';
import { networkJson, nodeData, nodeFailure, nodeTool, openRuntime, profile, requestId, sharing } from './harness.mjs';

const summary = 'We reproduced the export failure on the latest build. Could you confirm the document permissions for the finance folder?';

test('list_tools without a server returns the catalog and rules without touching the network', async () => {
  const app = openRuntime();
  const catalog = await app.tool('list_tools');
  assert.equal(catalog.servers.length, 27);
  assert.ok(catalog.servers.some(({ server }) => server === 'chat'));
  assert.deepEqual(catalog.builtins.map(({ name }) => name), ['access_status', 'request_access', 'whoami']);
  assert.match(catalog.rules, /confirmed: true/);
  assert.equal((await app.tool('list_tools', { server: 'constructor' })).errorCode, 'UNKNOWN_SERVER');
  assert.deepEqual(app.nodeRequests, []);
  assert.deepEqual(app.requests, []);
});

test('list_tools with a server reads the real tool list through the worker and caches it', async () => {
  const app = openRuntime({ node: () => nodeData({ server: 'im', tools: [{ name: 'search_groups', readOnly: true, inputSchema: {} }] }) });
  const first = await app.tool('list_tools', { server: 'im' });
  assert.deepEqual(first.data.tools.map(({ name }) => name), ['search_groups']);
  await app.tool('list_tools', { server: 'im' });
  assert.equal(app.nodeRequests.length, 1);
  assert.deepEqual(app.nodeRequests[0].params, { server: 'im' });
  await app.tool('list_tools', { server: 'im', refresh: true });
  assert.equal(app.nodeRequests.length, 2);
});

test('call_tool reads directly, requires confirmation for writes and adds an idempotency key to sends', async () => {
  const app = openRuntime({ node: (request) => nodeTool({ echo: request.params }) });
  const read = await app.tool('call_tool', { server: 'im', name: 'search_groups', args: { keyword: 'Team' } });
  assert.deepEqual(read.data.echo, { server: 'im', name: 'search_groups', arguments: { keyword: 'Team' } });
  const unconfirmed = await app.tool('call_tool', { server: 'chat', name: 'send_personal_message', args: { receiverUserId: 'u1' } });
  assert.deepEqual([unconfirmed.errorCode, unconfirmed.outcome], ['CONFIRMATION_REQUIRED', 'not_executed']);
  assert.equal(app.nodeRequests.length, 1);
  const sent = await app.tool('call_tool', { server: 'chat', name: 'send_personal_message', args: { receiverUserId: 'u1' }, confirmed: true });
  assert.equal(sent.data.outcome, 'executed');
  assert.match(sent.data.result.echo.arguments.uuid, /^[0-9a-f-]{36}$/);
  assert.equal(app.nodeRequests[1].method, 'mcp/call');
  assert.equal(app.nodeRequests[1].timeoutMs, 90000);
  assert.equal((await app.tool('call_tool', { name: 'nope' })).errorCode, 'UNKNOWN_TOOL');
  assert.equal((await app.tool('call_tool', { server: 'nope', name: 'x' })).errorCode, 'UNKNOWN_SERVER');
});

test('write outcomes distinguish not executed, executed and unknown', async () => {
  let reply;
  const app = openRuntime({ node: () => reply });
  const write = () => app.tool('call_tool', { server: 'oa', name: 'create_approval', args: {}, confirmed: true });
  reply = nodeFailure('DINGTALK_HTTP_ERROR', true, { status: 502 });
  assert.deepEqual(await write(), {
    ok: false, errorCode: 'OUTCOME_UNKNOWN', message: '请求可能已在钉钉执行。请先在钉钉核对结果，禁止自动重试。',
    outcome: 'unknown', retry_prohibited: true, operation: 'mcp/call',
  });
  reply = nodeFailure('DINGTALK_REJECTED', false, { detail: 'missing processCode' });
  const rejected = await write();
  assert.deepEqual([rejected.errorCode, rejected.outcome, rejected.detail], ['DINGTALK_REJECTED', 'not_executed', 'missing processCode']);
  reply = nodeTool('参数 processCode 不能为空', true);
  assert.equal((await write()).outcome, 'not_executed');
  reply = nodeTool('system busy', true);
  const busy = await write();
  assert.deepEqual([busy.outcome, busy.retry_prohibited], ['unknown', true]);
  reply = { ok: false, errorCode: 'TIMEOUT' };
  assert.equal((await write()).outcome, 'unknown');
  reply = { ok: false, errorCode: 'PERMISSION_DENIED' };
  const missing = await write();
  assert.deepEqual([missing.errorCode, missing.outcome], ['AUTH_REQUIRED', 'not_executed']);
});

test('a write whose result continuation is lost stays unknown instead of not executed', async () => {
  const app = openRuntime({
    node: (request) => request.method === 'mcp/call'
      ? { ok: true, result: { ok: true, body: '{"isError":false,"data":{"docu', next: 'part-2' } }
      : { ok: false, errorCode: 'NOT_FOUND' },
  });
  const update = await app.tool('call_tool', { server: 'doc', name: 'update_document', args: {}, confirmed: true });
  assert.deepEqual([update.errorCode, update.outcome, update.retry_prohibited, update.operation], ['OUTCOME_UNKNOWN', 'unknown', true, 'mcp/call']);
  assert.deepEqual(app.nodeRequests.map(({ method }) => method), ['mcp/call', 'mcp/read']);
});

test('an authorization refusal explains the organization CLI access state', async () => {
  const app = openRuntime({
    node: (request) => request.method === 'access/status'
      ? nodeData({ reason: 'cli_not_enabled', errorCode: '', applied: false, userScope: '' })
      : nodeFailure('DINGTALK_AUTH_FAILED', false, { status: 403 }),
  });
  const result = await app.tool('call_tool', { server: 'im', name: 'search_groups', args: {} });
  assert.equal(result.errorCode, 'DINGTALK_CLI_ACCESS_DENIED');
  assert.match(result.message, /CLI 访问/);
  assert.deepEqual([result.access.enabled, result.access.reason, result.access.canApply], [false, 'cli_not_enabled', true]);
  const status = await app.tool('call_tool', { name: 'access_status' });
  assert.equal(status.data.reason, 'cli_not_enabled');
});

test('request_access lists administrators, then sends only after confirmation', async () => {
  const app = openRuntime({
    node: (request) => request.method === 'access/admins'
      ? nodeData({ admins: [{ staffId: 'admin-1', name: 'Admin' }] })
      : nodeData({ applied: true, duplicate: false }),
  });
  assert.deepEqual((await app.tool('call_tool', { name: 'request_access' })).data.admins, [{ staffId: 'admin-1', name: 'Admin' }]);
  const unconfirmed = await app.tool('call_tool', { name: 'request_access', args: { adminStaffId: 'admin-1' } });
  assert.equal(unconfirmed.data.errorCode, 'CONFIRMATION_REQUIRED');
  assert.equal(app.nodeRequests.length, 1);
  const applied = await app.tool('call_tool', { name: 'request_access', args: { adminStaffId: 'admin-1' }, confirmed: true });
  assert.deepEqual(applied.data, { applied: true, duplicate: false });
  assert.deepEqual(app.nodeRequests[1].params, { adminStaffId: 'admin-1' });
});

test('an account shared by another plugin falls back to cindy.fetch where Cindy injects the token', async () => {
  const app = openRuntime({
    node: () => ({ ok: false, errorCode: 'HOST_INJECTION_REQUIRED' }),
    network(request) {
      const body = JSON.parse(request.body);
      if (body.method === 'initialize') return networkJson({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26' } }, 200, { 'mcp-session-id': 'fallback' });
      if (body.method === 'notifications/initialized') return networkJson(null, 202);
      return networkJson({ jsonrpc: '2.0', id: body.id, result: { structuredContent: { groups: [] } } });
    },
  });
  const result = await app.tool('call_tool', { server: 'im', name: 'search_groups', args: { keyword: 'x' } });
  assert.deepEqual(result.data, { groups: [] });
  assert.deepEqual(app.requests.map(({ url }) => new URL(url).hostname), ['mcp-gw.dingtalk.com', 'mcp-gw.dingtalk.com', 'mcp-gw.dingtalk.com']);
  for (const request of app.requests) {
    assert.equal(request.headers.Authorization, undefined);
    assert.equal(request.headers['x-user-access-token'], undefined);
    assert.equal(request.auth, undefined);
  }
  assert.equal(app.requests[2].headers['Mcp-Session-Id'], 'fallback');
  const before = app.requests.length;
  const follow = await app.session('follow_card', { chat_id: 'cid-group', goal: 'Wait for the export fix' });
  assert.deepEqual([follow.stage, follow.errorCode, follow.outcome], ['pending', 'FOLLOW_NEEDS_DIRECT_ACCOUNT', 'not_executed']);
  assert.equal(app.requests.length, before);
  assert.deepEqual(app.hostCalls, []);
});

test('large results spill to the task workspace by UTF-8 bytes', async () => {
  const app = openRuntime({ node: () => nodeTool({ text: '钉钉'.repeat(12000) }) });
  const result = await app.tool('call_tool', { server: 'doc', name: 'get_document', args: {} }, 'spill-call');
  assert.match(result.saved_to, /^dingtalk-result-[\da-f-]+\.json$/);
  assert.equal(app.files[0].root, 'workdir');
  assert.equal(app.files[0].callId, 'spill-call');
  assert.equal(result.bytes, Buffer.byteLength(app.files[0].content));
  assert.equal((await app.tool('call_tool', { server: 'doc', name: 'get_document', args: {}, out_file: '../x.json' })).errorCode, 'INVALID_ARGUMENT');
});

test('the settings page discovers organization and official apps with only the Cindy organization ID', async () => {
  const app = openRuntime({
    context: { locale: 'en', organization: { id: 'org_123' } },
    hostRequest: (opts) => opts.kind === 'org-im-status'
      ? { ok: true, provider: 'dingtalk', discoverUrl: 'https://feishu-hook-dev.cindy.com.cn/dingtalk/plugin/discover', enabled: true, linked: false, botName: 'Team bot' }
      : { ok: true },
    network: () => networkJson({
      orgs: [{ handle: 'dorg_abcd1234', name: 'Example Org', botName: 'Org app', clientId: 'dingorgapp' }, { handle: 'bad' }],
      official: { handle: 'official', name: 'Cindy', clientId: 'dingofficial' },
    }),
  });
  const view = await app.settings('org-discover');
  assert.deepEqual(view, {
    orgs: [{ handle: 'dorg_abcd1234', name: 'Example Org', botName: 'Org app', clientId: 'dingorgapp' }],
    official: { handle: 'official', name: 'Cindy', clientId: 'dingofficial' },
    reachable: true, im: { enabled: true, linked: false, botName: 'Team bot' },
  });
  assert.equal(app.requests[0].url, 'https://feishu-hook-dev.cindy.com.cn/dingtalk/plugin/discover');
  assert.deepEqual(app.requests[0].headers, { 'X-Cindy-Org-Id': 'org_123' });
  assert.equal(app.requests[0].auth, 'none');

  const personal = openRuntime({ network: () => networkJson({ orgs: [], official: { handle: 'official', name: 'Cindy' } }) });
  const fallback = await personal.settings('org-discover');
  assert.equal(fallback.official.handle, 'official');
  assert.equal(personal.requests[0].url, 'https://feishu-hook.cindy.app/dingtalk/plugin/discover');
  assert.deepEqual(personal.requests[0].headers, {});
  const offline = openRuntime({ network: () => { throw new Error('offline'); } });
  assert.deepEqual(await offline.settings('org-discover'), { orgs: [], official: null, reachable: false });
});

test('the settings page tests the connection and applies for CLI access through the runtime', async () => {
  const app = openRuntime({
    node(request) {
      if (request.method === 'mcp/call') return nodeTool(profile);
      if (request.method === 'access/status') return nodeData({ reason: '', errorCode: '', applied: false, userScope: '' });
      if (request.method === 'access/admins') return nodeData({ admins: [{ staffId: 'admin-1', name: 'Admin' }] });
      if (request.method === 'access/apply') return nodeData({ applied: true, duplicate: true });
      throw new Error(request.method);
    },
  });
  assert.deepEqual(await app.settings('test-connection'), { name: 'Me Example', access: { enabled: true, reason: 'enabled', applied: false, canApply: false } });
  assert.deepEqual((await app.settings('access-admins')).admins, [{ staffId: 'admin-1', name: 'Admin' }]);
  assert.deepEqual(await app.settings('access-apply', { adminStaffId: 'admin-1' }), { applied: true, duplicate: true });
  assert.equal((await app.settings('access-apply', { adminStaffId: '' })).errorCode, 'INVALID_ARGUMENT');
});

test('help invitations are previewed by the user and sent once as the user with the request ID as idempotency key', async () => {
  const sendReply = nodeTool({ result: { openMsgId: 'msg-sent' } });
  const app = openRuntime({
    node(request) {
      const { name, arguments: args } = request.params;
      if (name === 'get_current_user_profile') return nodeTool(profile);
      if (name === 'search_contact_by_key_word') return nodeTool({ result: [{ userId: 'staff-peer', name: 'Peer Example', deptName: 'Finance' }, { userId: 'staff-self', name: 'Me Example' }] });
      if (name === 'search_groups') return nodeTool({ result: { groups: [{ openConversationId: 'cid-team', title: 'Team', memberCount: 12 }] } });
      if (name === 'send_personal_message') { app.sent = args; return sendReply; }
      throw new Error(name);
    },
  });
  const help = (tool, args = {}) => app.session(tool, { requestId, ...args });
  const draft = await help('help_prepare', { title: 'Export failure', summary, recipientQuery: 'Peer' });
  assert.equal(draft.structuredContent.sharing, 'invitation-required');
  assert.equal(draft._meta.form.recipientQuery, 'Peer');
  assert.equal((await help('help_attach_invitation', { ...sharing, sourceSessionId: 'other-task' })).structuredContent.errorCode, 'SESSION_MISMATCH');
  const attached = await help('help_attach_invitation', sharing);
  assert.equal(attached.structuredContent.sharing, 'invitation-attached');

  const groups = await help('help_search_people', { kind: 'group', query: 'Team' });
  assert.deepEqual(groups._meta.form.search.items.map(({ kind, name, detail }) => [kind, name, detail]), [['group', 'Team', '12 人']]);
  const people = await help('help_search_people', { kind: 'person', query: 'Peer' });
  const [peer, self] = people._meta.form.search.items;
  assert.equal(peer.token.length, 36);
  assert.equal((await help('help_review', { selectionToken: self.token })).structuredContent.errorCode, 'SELF_REQUEST');
  const preview = await help('help_review', { selectionToken: peer.token, note: 'Only the finance folder.' });
  const form = preview._meta.form;
  assert.match(form.preview.text, /\[加入会话，一起协助\]\(https:\/\/relay\.example\.test\/shared-task\/join#A{43}\)/);
  assert.match(form.preview.text, /Only the finance folder\./);
  assert.equal(form.preview.title, '邀请协助：Export failure');

  assert.equal((await help('help_send', { reviewToken: form.reviewToken })).structuredContent.errorCode, 'REVIEW_REQUIRED');
  const sent = await help('help_send', { reviewToken: form.reviewToken, shareAcknowledged: true });
  assert.deepEqual([sent.structuredContent.state, sent.structuredContent.messageId], ['sent', 'msg-sent']);
  assert.deepEqual(Object.keys(app.sent).sort(), ['content', 'msgType', 'receiverUserId', 'uuid']);
  assert.deepEqual([app.sent.receiverUserId, app.sent.msgType, app.sent.uuid], ['staff-peer', 'markdown', requestId]);
  assert.equal(JSON.parse(app.sent.content).text, form.preview.text);
  const again = await help('help_send', { reviewToken: form.reviewToken, shareAcknowledged: true });
  assert.equal(again.structuredContent.state, 'sent');
  assert.equal(app.nodeRequests.filter(({ params }) => params.name === 'send_personal_message').length, 1);
  const resolved = await help('help_record_answer', { summary: 'Permissions fixed by the finance admin.' });
  assert.equal(resolved.structuredContent.state, 'resolved');
});

test('an unconfirmed help send stays unknown and may only be retried with the same message key', async () => {
  const otherId = 'b9c7c1b4-6a8e-4d8c-9f3e-2f0c7a5d1e11';
  const sends = [];
  let sendReply = { ok: false, errorCode: 'TIMEOUT' };
  const app = openRuntime({
    node(request) {
      const { name, arguments: args } = request.params;
      if (name === 'get_current_user_profile') return nodeTool(profile);
      if (name === 'search_groups') return nodeTool({ result: [{ openConversationId: 'cid-team', title: 'Team' }] });
      if (name === 'send_personal_message') { sends.push(args); return sendReply; }
      throw new Error(name);
    },
  });
  const help = (tool, args = {}) => app.session(tool, { requestId: otherId, ...args });
  await help('help_prepare', { summary, sharing });
  const [group] = (await help('help_search_people', { kind: 'group', query: 'Team' }))._meta.form.search.items;
  const { reviewToken } = (await help('help_review', { selectionToken: group.token }))._meta.form;
  const unknown = await help('help_send', { reviewToken, shareAcknowledged: true });
  assert.equal(unknown.structuredContent.state, 'unknown');
  assert.equal(unknown._meta.form.canRetry, true);
  assert.equal((await help('help_send', { reviewToken, shareAcknowledged: true })).structuredContent.errorCode, 'RESULT_UNKNOWN');
  sendReply = nodeTool({ result: { openMsgId: 'msg-group' } });
  const retried = await help('help_send', { reviewToken, shareAcknowledged: true, retrySameRequest: true });
  assert.equal(retried.structuredContent.state, 'sent');
  assert.equal(sends.length, 2);
  assert.deepEqual(sends[0], sends[1]);
  assert.deepEqual([sends[0].openConversationId, sends[0].uuid, sends[0].receiverUserId], ['cid-team', otherId, undefined]);
});

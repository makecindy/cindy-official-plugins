import assert from 'node:assert/strict';
import test from 'node:test';
import { networkJson, openRuntime, sharing } from './harness.mjs';

const requestTool = (payload, id) => ({ jsonrpc: '2.0', id, ...payload });
const mcpUrl = 'https://qyapi.weixin.qq.com/mcp/bot/doc';
const mcpEntry = { module: 'doc', url: mcpUrl, auth: 'none', expiresAt: null };
const mcpKv = (...endpoints) => ({ mcp: { revision: 'test-revision', endpoints } });
const summary = 'We have reproduced the issue in the latest test. Could you help confirm the document permissions?';

test('the progressive catalog exposes single-track WeCom categories and rejects invalid lookups', async () => {
  const app = openRuntime();
  assert.deepEqual((await app.tool('list_tools')).categories.map(({ name }) => name), ['misc', 'office', 'mcp']);
  assert.deepEqual((await app.tool('list_tools', { category: 'misc' })).tools.map(({ name }) => name), ['auth_status', 'whoami']);
  assert.deepEqual((await app.tool('list_tools', { category: 'office' })).tools.map(({ name }) => name), ['office_tools', 'office_call', 'open_url']);
  assert.deepEqual((await app.tool('list_tools', { category: 'mcp' })).tools.map(({ name }) => name), ['mcp_tools', 'mcp_call']);
  assert.equal((await app.tool('list_tools', { category: 'constructor' })).errorCode, 'UNKNOWN_CATEGORY');
  assert.equal((await app.operation('__proto__')).errorCode, 'UNKNOWN_TOOL');
  assert.equal((await app.operation('whoami')).errorCode, 'OFFICE_REQUIRED');
  const status = await app.operation('auth_status');
  assert.deepEqual(Object.keys(status.data).sort(), ['bot', 'mcp']);
  assert.equal(status.data.bot.status, 'not_configured');
  assert.deepEqual(status.data.mcp.modules, []);
  assert.deepEqual(app.requests, []);
});

test('results over 50 KiB spill by UTF-8 bytes, using the task call ID; rejected disk access returns a bounded preview', async () => {
  const snippet = '企业微信'.repeat(4400);
  const app = openRuntime({
    kv: mcpKv(mcpEntry), context: { locale: 'en' },
    network(req) {
      const { method, id } = JSON.parse(req.body);
      if (method === 'initialize') return networkJson(requestTool({ result: { protocolVersion: '2025-06-18' } }, id));
      if (method === 'notifications/initialized') return networkJson(null, 202);
      return networkJson(requestTool({ result: { content: [{ type: 'text', text: snippet }] } }, id));
    },
  });
  const params = { module: 'doc', tool: 'doc_read' };
  const spilled = await app.operation('mcp_call', params);
  assert.match(spilled.saved_to, /^wecom-result-[\da-f-]+\.json$/);
  assert.equal(app.files[0].root, 'workdir');
  assert.equal(app.files[0].callId, 'test-call');
  assert.equal(JSON.parse(app.files[0].content).content[0].text, snippet);
  assert.equal(spilled.bytes, Buffer.byteLength(app.files[0].content));
  const explicit = await app.operation('mcp_call', params, { out_file: 'exports/doc.json' });
  assert.equal(explicit.saved_to, 'exports/doc.json');
  app.state.workdirWritable = false;
  const preview = await app.operation('mcp_call', params);
  assert.equal(preview.truncated, true);
  assert.ok(preview.preview.length < 2000);
  const before = app.requests.length;
  assert.equal((await app.operation('mcp_call', params, { out_file: '../unsafe.json' })).errorCode, 'INVALID_ARGUMENT');
  assert.equal(app.requests.length, before);
});

test('MCP uses initialize, initialized, streamed JSON and incremental SSE with the negotiated session', async () => {
  const app = openRuntime({
    kv: mcpKv(mcpEntry), context: { locale: 'en' },
    network(req, _, streaming) {
      const input = JSON.parse(req.body);
      assert.equal(req.url, mcpUrl);
      assert.equal(req.method, 'POST');
      assert.equal(req.as, 'stream');
      assert.equal(req.headers.Accept, 'application/json, text/event-stream');
      assert.equal(req.auth, 'none');
      assert.equal(input.jsonrpc, '2.0');
      if (input.method === 'initialize') {
        assert.equal(req.headers['Mcp-Session-Id'], undefined);
        assert.equal(input.params.protocolVersion, '2025-06-18');
        return streaming([{ ok: true, closed: true, events: [
          { type: 'text', data: JSON.stringify(requestTool({ result: { protocolVersion: '2025-03-26' } }, input.id)) },
        ] }], { 'Content-Type': 'application/json; charset=utf-8', 'Mcp-Session-Id': 'session-example' });
      }
      assert.equal(req.headers['Mcp-Session-Id'], 'session-example');
      assert.equal(req.headers['MCP-Protocol-Version'], '2025-03-26');
      if (input.method === 'notifications/initialized') {
        assert.equal(Object.hasOwn(input, 'id'), false);
        return networkJson(null, 202);
      }
      if (input.method === 'tools/list') {
        assert.deepEqual(input.params, { cursor: 'more' });
        const rpc = requestTool({ result: { tools: [{ name: 'doc_read' }] } }, input.id);
        const part = JSON.stringify(rpc).replace(',"id"', ',\n"id"').split('\n');
        const extra = JSON.stringify(requestTool({ result: { tools: [] } }, 'unexpected-id'));
        return streaming([
          { ok: true, nextCursor: 1, events: [{ type: 'text', data: ': keepalive\r\n\r\ndata: ' + extra + '\r\n\r' }] },
          { ok: true, nextCursor: 2, events: [{ type: 'text', data: '\ndata: ' + part[0] + '\r' }] },
          { ok: true, events: [{ type: 'text', data: '\ndata: ' + part[1] + '\r\n\r\n' }] },
        ], { 'content-type': 'text/event-stream' });
      }
      assert.equal(input.method === 'tools/call', true);
      assert.deepEqual(input.params, { name: 'doc_read', arguments: { id: 'example' } });
      return networkJson(requestTool({ result: { content: [{ type: 'text', text: 'Example' }] } }, input.id));
    },
  });
  const list = await app.operation('mcp_tools', { module: 'doc', cursor: 'more' });
  assert.deepEqual(list.data.tools, [{ name: 'doc_read' }]);
  const result = await app.operation('mcp_call', { module: 'doc', tool: 'doc_read', arguments: { id: 'example' } });
  assert.equal(result.data.outcome, 'executed');
  assert.equal(result.data.content[0].text, 'Example');
  assert.equal(app.requests.filter((request) => JSON.parse(request.body).method === 'initialize').length, 1);
  assert.equal(app.closed.length, 2);
});

test('MCP renews ended read sessions, reports expired authorization, and never automatically replays tools/call', async () => {
  let sessions = 0;
  let lists = 0;
  let calls = 0;
  const app = openRuntime({
    context: { locale: 'en' },
    kv: mcpKv({ ...mcpEntry, expiresAt: Date.now() + 30000 },
      { module: 'sheet', auth: 'none', url: 'https://qyapi.weixin.qq.com/mcp/bot/sheet', expiresAt: Date.now() - 3000 }),
    network(req) {
      const { method, id } = JSON.parse(req.body);
      if (method === 'initialize') {
        return networkJson(requestTool({ result: { protocolVersion: '2025-06-18' } }, id), 200, { 'mcp-session-id': 'session-' + (++sessions) });
      }
      if (method === 'notifications/initialized') return networkJson(null, 202);
      if (method === 'tools/list') {
        if (++lists === 2) return networkJson(null, 404);
        return networkJson(requestTool({ result: { tools: [] } }, id));
      }
      if (++calls === 1) return { ok: false, errorCode: 'CONNECTION_RESET' };
      return networkJson(null, 404);
    },
  });
  const status = await app.operation('auth_status');
  assert.equal(status.data.bot.status, 'not_configured');
  assert.equal(status.data.mcp.modules[0].expiry, 'expiring');
  assert.ok(status.data.mcp.modules[0].expiresInSeconds > 0);
  assert.equal(status.data.mcp.modules[1].status, 'expired');
  assert.equal((await app.operation('mcp_call', { module: 'sheet', tool: 'update_sheet' })).errorCode, 'MCP_EXPIRED');
  assert.equal(app.requests.length, 0);
  const args = { module: 'doc' };
  assert.deepEqual((await app.operation('mcp_tools', args)).data.tools, []);
  assert.deepEqual((await app.operation('mcp_tools', args)).data.tools, []);
  assert.equal(sessions, 2);
  assert.equal(lists, 3);
  assert.equal(app.messages.filter(({ type }) => type === 'notify').length, 1);
  assert.match(app.messages.find(({ type }) => type === 'notify').text, /expires within 24 hours/);
  const uncertain = await app.operation('mcp_call', { ...args, tool: 'update_doc' });
  assert.equal(uncertain.outcome, 'unknown');
  assert.equal(uncertain.retry_prohibited, true);
  const ended = await app.operation('mcp_call', { ...args, tool: 'update_doc' });
  assert.equal(ended.outcome, 'not_executed');
  assert.equal(calls, 2);
  assert.equal(sessions, 2);
});

test('MCP cancels a pending write when settings change during initialization', async () => {
  const app = openRuntime({
    kv: mcpKv(mcpEntry),
    network(req) {
      const { method, id } = JSON.parse(req.body);
      if (method === 'initialize') return networkJson(requestTool({ result: { protocolVersion: '2025-06-18' } }, id));
      if (method === 'notifications/initialized') {
        app.state.kv.mcp = { revision: 'cleared', endpoints: [] };
        return networkJson(null, 202);
      }
      return networkJson(requestTool({ result: { content: [] } }, id));
    },
  });
  const result = await app.operation('mcp_call', { module: 'doc', tool: 'update_doc' });
  assert.equal(result.outcome, 'not_executed');
  assert.equal(app.requests.some(({ body }) => JSON.parse(body).method === 'tools/call'), false);
});

test('a failed MCP tool list never leaves a connected badge or a stale session', async () => {
  const app = openRuntime({
    kv: mcpKv(mcpEntry),
    network(req) {
      const { method, id } = JSON.parse(req.body);
      if (method === 'initialize') return networkJson(requestTool({ result: { protocolVersion: '2025-06-18' } }, id));
      if (method === 'notifications/initialized') return networkJson(null, 202);
      return networkJson(requestTool({ result: {} }, id));
    },
  });
  assert.equal((await app.settings('mcp-test', { module: 'doc' })).modules[0].status, 'connection_failed');
  assert.equal((await app.settings('mcp-status')).modules[0].status, 'configured');
  assert.equal((await app.operation('mcp_tools', { module: 'doc' })).errorCode, 'MCP_BAD_RESPONSE');
  assert.equal(app.requests.filter(({ body }) => JSON.parse(body).method === 'initialize').length, 2);
});

test('no invalid or credential-bearing stored MCP target can become an outbound request', async () => {
  const app = openRuntime({ kv: mcpKv(
    { ...mcpEntry, url: mcpUrl + '?uaKey=fixture-secret' },
    { ...mcpEntry, url: mcpUrl.replace('.qq.com', '.qq.com.example.test') },
    { ...mcpEntry, url: mcpUrl.replace('https:', 'http:') },
    { ...mcpEntry, url: mcpUrl.replace('qyapi.', 'user@qyapi.') },
  ) });
  assert.equal((await app.operation('mcp_tools', { module: 'doc' })).errorCode, 'MCP_NOT_CONFIGURED');
  assert.equal(app.requests.length, 0);
});

test('help records are task-bound and manual mode yields copyable text and real shared link without outbound requests', async () => {
  const app = openRuntime({ context: { locale: 'en' } });
  const prepared = await app.help('help_prepare', { summary });
  assert.equal(prepared.structuredContent.mode, 'manual');
  assert.equal(prepared.structuredContent.sharingReady, false);
  const foreign = await app.help('help_get', {}, 'another-task');
  assert.equal(foreign.structuredContent.errorCode, 'HELP_NOT_FOUND');
  const forged = await app.help('help_attach_invitation', { ...sharing, invitationLink: 'javascript:alert(1)' });
  assert.equal(forged.structuredContent.errorCode, 'INVALID_INVITATION');
  const mismatched = await app.help('help_attach_invitation', { ...sharing, sourceSessionId: 'another-task' });
  assert.equal(mismatched.structuredContent.errorCode, 'INVITATION_TASK_MISMATCH');
  const attached = await app.help('help_attach_invitation', sharing);
  assert.equal(attached.structuredContent.sharingReady, true);
  assert.doesNotMatch(JSON.stringify(attached.structuredContent), /shared-task\/join/);
  assert.equal(attached._meta.form.invitationLink, sharing.invitationLink);
  const view = (await app.help('help_review', { note: 'Follow up this week' }))._meta.form;
  assert.equal(view.preview.mode, 'manual');
  assert.match(view.preview.body, /Follow up this week/);
  assert.ok(view.preview.body.endsWith(sharing.invitationLink));
  assert.equal(view.preview.reviewToken, undefined);
  assert.equal((await app.help('help_send', {})).errorCode, 'UNKNOWN_TOOL');
  assert.equal((await app.help('help_search_people', { query: 'Alice' })).errorCode, 'UNKNOWN_TOOL');
  assert.deepEqual(app.requests, []);
});

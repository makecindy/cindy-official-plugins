// What a write reports when Feishu's answer is lost or incomplete, exercised through the assembled runtime.
// Runs on node:test (imported by .tests/feishu.test.mjs).
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const pluginDir = new URL('../../feishu/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('ghost.json', pluginDir), 'utf8'));
const runtime = readFileSync(new URL(manifest.entry, pluginDir), 'utf8');

const feishuOk = (data) => ({ ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data }) });
const feishuError = (status, code, msg) => ({ ok: true, status, headers: {}, body: JSON.stringify({ code, msg }) });
// Values built inside the plugin's vm realm carry that realm's prototypes.
const plain = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

// `feishu(request, index)` answers each request the plugin hands to the host.
function createHost(feishu) {
  let listener;
  const requests = [];
  const results = new Map();
  let seq = 0;
  const cindy = {
    onHostMessage(fn) { listener = fn; },
    async send(msg) {
      if (msg.type === 'tool-result') results.set(String(msg.callId), plain(msg));
      return { ok: true };
    },
    async fetch(req) {
      const request = plain(req);
      requests.push(request);
      return feishu(request, requests.length);
    },
  };
  const context = vm.createContext({
    cindy, console, setTimeout, clearTimeout, setInterval, clearInterval, Intl, JSON, Math, Promise,
    URL, URLSearchParams, TextEncoder, TextDecoder, atob, btoa, crypto: webcrypto, Date,
    BroadcastChannel: class {
      constructor(name) { this.name = name; }
      postMessage() {}
      addEventListener() {}
      removeEventListener() {}
    },
    fetch: async () => ({ ok: true, status: 204, json: async () => ({}) }),
  });
  vm.runInContext(runtime, context, { filename: 'feishu/' + manifest.entry });
  assert.ok(listener, 'the runtime must register its host listener');
  return {
    requests,
    async call(name, args = {}) {
      const callId = 'write-call-' + (++seq);
      await listener({ type: 'tool-call', tool: 'call_tool', callId, args: { name, args } });
      const result = results.get(callId);
      assert.ok(result, 'missing tool-result for ' + name);
      return result;
    },
  };
}

// The request went out, but nothing proves what Feishu did with it.
const UNCONFIRMED = [
  ['a truncated 200 body', () => ({ ok: true, status: 200, headers: {}, body: '{"code":0,"msg":"ok","data":{"rev', truncated: true })],
  ['an unparsable 200 body', () => ({ ok: true, status: 200, headers: {}, body: '<html>bad gateway</html>' })],
  ['an empty 200 body', () => ({ ok: true, status: 200, headers: {}, body: '' })],
  ['a 200 body without the Feishu envelope', () => ({ ok: true, status: 200, headers: {}, body: JSON.stringify({ data: {} }) })],
  ['a gateway error page', () => ({ ok: true, status: 502, headers: {}, body: '<html>bad gateway</html>' })],
  ['a server error envelope', () => feishuError(500, 1061045, 'internal error')],
  ['a timeout', () => ({ ok: false, errorCode: 'NETWORK_TIMEOUT', message: '请求失败:请求超时(30000ms)' })],
  ['a dropped connection', () => ({ ok: false, errorCode: 'CONNECTION_RESET', message: '请求失败:连接被中断(ECONNRESET)' })],
  ['a host failure without a code', () => ({ ok: false, message: '请求失败:terminated' })],
  ['a host failure without a message', () => ({ ok: false })],
  ['a thrown transport error', () => { throw new Error('transport rejected'); }],
];

// Feishu or the host refused the request: it was not carried out.
const REFUSED = [
  ['a Feishu error envelope', () => feishuError(400, 1770002, 'not found'), /^飞书 API 返回错误\(code 1770002\):not found/],
  ['a Feishu error envelope on HTTP 200', () => feishuError(200, 1254043, 'record not found'), /^飞书 API 返回错误\(code 1254043\)/],
  ['an HTTP 403 without an envelope', () => ({ ok: true, status: 403, headers: {}, body: '<html>forbidden</html>' }), /^飞书 API 返回错误\(HTTP 403\)/],
  ['a name that does not resolve', () => ({ ok: false, errorCode: 'DNS_FAILED', message: '请求失败:域名解析失败(ENOTFOUND)' }), /^请求失败:域名解析失败/],
  ['a refused connection', () => ({ ok: false, errorCode: 'CONNECTION_REFUSED', message: '请求失败:连接被拒绝(ECONNREFUSED)' }), /^请求失败:连接被拒绝/],
  ['an account that is not connected', () => ({ ok: false, message: '凭证「飞书账号」尚未连接账号——请到插件详情页点「连接账号」完成授权' }), /^凭证「飞书账号」尚未连接账号/],
];

const WRITES = [
  {
    name: 'docx_delete_blocks',
    args: { url_or_document_id: 'doxcnSynthetic', parent_block_id: 'doxcnSynthetic', start_index: 0, end_index: 2 },
    method: 'DELETE',
    receipt: { document_revision_id: 7 },
    confirmed: { deleted_range: [0, 2], document_revision_id: 7, document_url: 'https://feishu.cn/docx/doxcnSynthetic' },
  },
  {
    name: 'sheet_append_rows',
    args: { spreadsheet: 'shtcnSynthetic', range: 'Sheet1!A1', values: [['a', 'b']] },
    method: 'POST',
    receipt: { revision: 3 },
    confirmed: {
      revision: 3, spreadsheet_token: 'shtcnSynthetic', range: 'Sheet1!A1', appended_rows: 1, column_count: 2,
      url: 'https://feishu.cn/sheets/shtcnSynthetic',
    },
  },
];

function assertUnknown(reply, operation, label) {
  assert.equal(reply.ok, true, label);
  assert.equal(reply.message, undefined, label + ': no parameter help that invites a corrected retry');
  assert.equal(reply.result.outcome, 'unknown', label);
  assert.equal(reply.result.retry_prohibited, true, label);
  assert.equal(reply.result.operation, operation, label);
  assert.equal(typeof reply.result.error, 'string', label);
  assert.ok(reply.result.error.length > 0, label + ': the original failure is kept');
  assert.match(reply.result.warning, /可能已经生效[\s\S]*禁止自动重试[\s\S]*先读取远端当前状态核对/, label);
  assert.equal(reply.result.data, undefined, label + ': nothing is reported as done');
}

function assertRefused(reply, message, label) {
  assert.equal(reply.ok, false, label);
  assert.equal(reply.result, undefined, label);
  assert.match(reply.message, message, label);
  assert.match(reply.message, /\n该操作参数:/, label + ': an ordinary failure keeps the parameter help');
}

test('a write whose answer is lost or incomplete is reported as unknown and is not sent again', async () => {
  for (const write of WRITES) {
    for (const [label, reply] of UNCONFIRMED) {
      const host = createHost(reply);
      const unknown = await host.call(write.name, write.args);
      assertUnknown(unknown, write.name, write.name + ' after ' + label);
      assert.deepEqual(host.requests.map((req) => req.method), [write.method], write.name + ' after ' + label + ': one attempt');
    }
  }
  const timedOut = await createHost(UNCONFIRMED[6][1]).call('docx_delete_blocks', WRITES[0].args);
  assert.equal(timedOut.result.error, '请求失败:请求超时(30000ms)');
  const cut = await createHost(UNCONFIRMED[0][1]).call('sheet_append_rows', WRITES[1].args);
  assert.equal(cut.result.error, 'Incomplete Feishu response');
});

test('a write is confirmed only by a complete Feishu success envelope', async () => {
  for (const write of WRITES) {
    const host = createHost(() => feishuOk(write.receipt));
    const done = await host.call(write.name, write.args);
    assert.equal(done.ok, true, write.name);
    assert.deepEqual(done.result, { data: write.confirmed }, write.name);
    assert.equal(host.requests.length, 1, write.name);
  }
});

test('a write that Feishu or the host refused stays an ordinary failure', async () => {
  for (const write of WRITES) {
    for (const [label, reply, message] of REFUSED) {
      const host = createHost(reply);
      assertRefused(await host.call(write.name, write.args), message, write.name + ' after ' + label);
      assert.equal(host.requests.length, 1, write.name + ' after ' + label);
    }
  }
});

test('a rate-limited write is sent again, and an answer lost on that attempt is still unknown', async () => {
  const limited = () => ({ ok: true, status: 429, headers: {}, body: JSON.stringify({ code: 99991400, msg: 'rate limited' }) });

  const retried = createHost((_req, index) => (index === 1 ? limited() : feishuOk({ revision: 4 })));
  const done = await retried.call('sheet_append_rows', WRITES[1].args);
  assert.equal(done.ok, true);
  assert.equal(done.result.data.appended_rows, 1);
  assert.equal(retried.requests.length, 2, 'Feishu refused the first attempt, so sending it again is safe');

  const lost = createHost((_req, index) => (index === 1 ? limited() : { ok: false, errorCode: 'NETWORK_TIMEOUT', message: '请求失败:请求超时(30000ms)' }));
  assertUnknown(await lost.call('sheet_append_rows', WRITES[1].args), 'sheet_append_rows', 'lost after a rate limit');
  assert.equal(lost.requests.length, 2, 'no further attempt after the lost answer');
});

test('a read is never reported as an uncertain write', async () => {
  const truncated = () => ({ ok: true, status: 200, headers: {}, body: '{"code":0,"msg":"ok","data":{"ite', truncated: true });
  const lost = () => ({ ok: false, errorCode: 'NETWORK_TIMEOUT', message: '请求失败:请求超时(30000ms)' });
  const reads = [
    ['sheet_list_sheets', { spreadsheet: 'shtcnSynthetic' }, 'GET'],
    ['im_search_messages', { query: 'synthetic' }, 'POST'],
    ['docx_blocks_convert', { content_type: 'markdown', content: '# title' }, 'POST'],
    ['bitable_search_records', { app_token: 'bascnSynthetic', table_id: 'tblSynthetic' }, 'POST'],
  ];
  for (const [name, args, method] of reads) {
    for (const [label, reply] of [['a truncated body', truncated], ['a lost answer', lost]]) {
      const host = createHost(reply);
      const out = await host.call(name, args);
      assert.deepEqual(host.requests.map((req) => req.method), [method], name);
      assert.equal(out.result?.outcome, undefined, name + ' after ' + label);
      assert.equal(out.result?.retry_prohibited, undefined, name + ' after ' + label);
      if (!out.ok) assert.match(out.message, /\n该操作参数:/, name + ' after ' + label);
    }
    const failed = await createHost(lost).call(name, args);
    assert.equal(failed.ok, false, name);
    assert.match(failed.message, /^请求失败:请求超时/, name);
  }

  // A lookup made on the way to a write changes nothing either.
  const host = createHost(lost);
  const lookup = await host.call('drive_permission_member_add', {
    token: 'doxcnSynthetic', type: 'docx', member_type: 'email', member_id: 'person@example.test', perm: 'view',
  });
  assert.deepEqual(host.requests.map((req) => req.method + ' ' + new URL(req.url).pathname), ['POST /open-apis/contact/v3/users/search']);
  assert.equal(lookup.ok, false);
  assert.equal(lookup.result, undefined);
  assert.match(lookup.message, /请求失败:请求超时/);
});

// Mailbox operations, exercised through the assembled runtime.
// Runs on node:test (imported by .tests/feishu.test.mjs); the wider mailbox cases
// in feishu.test.ts stay archived until a vitest runner is wired up.
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const pluginDir = new URL('../../feishu/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('ghost.json', pluginDir), 'utf8'));
const runtime = readFileSync(new URL(manifest.entry, pluginDir), 'utf8');
const oauth = manifest.network.secrets.find((item) => item.key === 'feishu_account').oauth;

const MAILBOXES = 'https://open.feishu.cn/open-apis/mail/v1/user_mailboxes';
const USER_INFO = 'https://open.feishu.cn/open-apis/authen/v1/user_info';
const SCOPE_REPORT = '/oauth/feishu_account/insufficient-scopes';

const feishuOk = (data) => ({ ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data }) });
// What Feishu answers when the user token was issued without a scope the endpoint needs.
const feishuMissingScope = (scopes) => ({
  ok: true, status: 400, headers: {},
  body: JSON.stringify({
    code: 99991679,
    msg: 'Unauthorized. You do not have permission to perform the requested operation on the resource. '
      + 'required one of these privileges under the user identity: [' + scopes.join(', ') + '].',
    error: {
      log_id: 'log-synthetic',
      permission_violations: scopes.map((subject) => ({ type: 'action_privilege_required', subject })),
    },
  }),
});
// Values built inside the plugin's vm realm carry that realm's prototypes.
const plain = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

function createMailHost(opts = {}) {
  let listener;
  let clock = opts.now === undefined ? null : Date.parse(opts.now);
  // The plugin's clock. A test that pins `now` can move it; otherwise it is the real time.
  class HostDate extends Date {
    constructor(...args) {
      if (args.length === 0 && clock !== null) super(clock);
      else super(...args);
    }
    static now() { return clock === null ? Date.now() : clock; }
  }
  const requests = [];
  const scopeReports = [];
  const results = new Map();
  let kv = {};
  let kvWrites = 0;
  let seq = 0;

  const cindy = {
    onHostMessage(fn) {
      if (listener) throw new Error('Multiple background listeners');
      listener = fn;
    },
    async send(msg) {
      if (msg.type === 'tool-result') results.set(String(msg.callId), plain(msg));
      return { ok: true };
    },
    async fetch(req) {
      const request = plain(req);
      requests.push(request);
      const reply = opts.feishu ? opts.feishu(request) : undefined;
      return reply !== undefined ? reply : feishuOk({ items: [], has_more: false });
    },
  };

  const context = vm.createContext({
    cindy, console, setTimeout, clearTimeout, setInterval, clearInterval, Intl, JSON, Math, Promise,
    URL, URLSearchParams, TextEncoder, TextDecoder, atob, btoa, crypto: webcrypto, Date: HostDate,
    BroadcastChannel: class {
      constructor(name) { this.name = name; }
      postMessage() {}
      addEventListener() {}
      removeEventListener() {}
    },
    // Same-origin host endpoints: the plugin key-value store and the missing-scope report.
    fetch: async (path, init = {}) => {
      if (path === '/kv') {
        if (init.method === 'PUT') {
          kv = JSON.parse(init.body ?? '{}');
          kvWrites += 1;
          if (opts.onKvWrite) opts.onKvWrite(kvWrites, host);
          return { ok: true, status: 204, json: async () => ({}) };
        }
        return { ok: true, status: 200, json: async () => plain(kv) };
      }
      if (path === SCOPE_REPORT) scopeReports.push(JSON.parse(init.body));
      return { ok: true, status: 204, json: async () => ({}) };
    },
  });
  vm.runInContext(runtime, context, { filename: 'feishu/' + manifest.entry });
  assert.ok(listener, 'the runtime must register its host listener');

  const tool = async (name, args) => {
    const callId = 'mail-call-' + (++seq);
    await listener({ type: 'tool-call', tool: name, callId, args });
    const result = results.get(callId);
    assert.ok(result, 'missing tool-result for ' + name);
    return result;
  };
  const host = {
    requests, scopeReports,
    kv: () => plain(kv),
    kvWrites: () => kvWrites,
    setNow(iso) { clock = Date.parse(iso); },
    listTools: (args = {}) => tool('list_tools', args),
    call: (name, args = {}) => tool('call_tool', { name, args }),
    posts: () => requests.filter((req) => req.method === 'POST'),
  };
  return host;
}

// The scheduler prompt carries the only arguments the scheduled run may use.
function scheduledCallArgs(prepared) {
  const prompt = String(prepared.result.scheduler_spec.args.prompt);
  const marker = 'CALL_ARGS_JSON:\n';
  return JSON.parse(prompt.slice(prompt.lastIndexOf(marker) + marker.length));
}
const decodeEnvelope = (envelope) => JSON.parse(Buffer.from(envelope, 'base64url').toString('utf8'));

const SCHEDULE = {
  send_at: '2099-01-01T16:04:00Z',
  timezone: 'Asia/Shanghai',
  agent_kind: 'codex',
  notify_desktop: false,
  notify_feishu: false,
  to: 'to@example.test',
  body_plain_text: '定时正文',
};
const senderInfo = (overrides = {}) => feishuOk({ name: '发送账号', open_id: 'ou_sender', union_id: 'on_sender', ...overrides });

test('the mail category lists seven curated operations and the Mail v1 passthroughs with their rules', async () => {
  const host = createMailHost();
  const overview = await host.listTools();
  assert.equal(overview.ok, true);
  const categories = overview.result.categories;
  assert.deepEqual({ recommended: categories.mail.recommended, more: categories.mail.more }, { recommended: 67, more: 0 });
  const totals = Object.entries(categories).filter(([name]) => name !== 'help')
    .reduce((sum, [, slot]) => ({ recommended: sum.recommended + slot.recommended, more: sum.more + slot.more }), { recommended: 0, more: 0 });
  assert.deepEqual(totals, { recommended: 192, more: 123 }, '125 curated + 67 mailbox operations, 123 read-only passthroughs');
  assert.ok(manifest.description.includes(totals.recommended + ' 个精品操作'), 'the plugin description quotes the curated operation count');

  const listed = await host.listTools({ category: 'mail' });
  assert.equal(listed.ok, true);
  const entries = listed.result.recommended;
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  assert.equal(byName.size, 67, 'no duplicate names');
  assert.deepEqual(entries.slice(0, 7).map((entry) => entry.name), [
    'mail_list_unread', 'mail_list_important', 'mail_get_message', 'mail_draft_preview',
    'mail_send', 'mail_schedule_send', 'mail_send_scheduled',
  ]);
  assert.equal(entries.filter((entry) => entry.name.startsWith('mail_api_')).length, 60);
  assert.equal(listed.result.more.total, 0);

  for (const name of ['mail_list_unread', 'mail_list_important', 'mail_get_message', 'mail_api_mailbox_search', 'mail_api_draft_get']) {
    assert.deepEqual(byName.get(name).rules, ['read'], name);
    assert.notEqual(byName.get(name).write, true, name);
  }
  assert.notEqual(byName.get('mail_draft_preview').write, true);
  for (const name of ['mail_send', 'mail_api_draft_create', 'mail_api_template_update', 'mail_api_sent_recall']) {
    assert.deepEqual(byName.get(name).rules, ['mutation-confirm'], name);
    assert.equal(byName.get(name).write, true, name);
  }
  for (const name of ['mail_schedule_send', 'mail_send_scheduled']) {
    assert.deepEqual(byName.get(name).rules, ['mail-schedule'], name);
    assert.equal(byName.get(name).write, true, name);
  }
  assert.deepEqual(Object.keys(listed.result.rules).sort(), ['mail-schedule', 'mutation-confirm', 'read']);
  assert.match(listed.result.rules['mail-schedule'], /schedule_create/);
  assert.match(listed.result.rules['mail-schedule'], /recurring=false/);
  assert.match(listed.result.rules['mail-schedule'], /不得自动重发/);
});

test('every mail operation runs with empty arguments and only talks to the Feishu Open API', async () => {
  const host = createMailHost();
  const listed = await host.listTools({ category: 'mail' });
  for (const { name } of listed.result.recommended) {
    const result = await host.call(name, {});
    assert.doesNotMatch(String(result.message ?? ''), /is not defined|Cannot read|undefined is not/, name);
  }
  assert.ok(host.requests.length > 20);
  for (const req of host.requests) {
    const url = new URL(req.url);
    assert.equal(url.hostname, 'open.feishu.cn', req.url);
    assert.match(url.pathname, /^\/open-apis\/mail\/v1\//, req.url);
  }
  assert.ok(manifest.network.hosts.includes('open.feishu.cn'));
  assert.deepEqual(manifest.network.secrets[0].inject.hosts, ['open.feishu.cn', 'feishu-hook.cindy.app']);
});

test('unread and important listings use the primary mailbox with the official filters', async () => {
  const host = createMailHost({
    feishu: (req) => (req.url.startsWith(MAILBOXES + '/me/messages?') ? feishuOk({ items: ['msg_1'], has_more: false }) : undefined),
  });

  const unread = await host.call('mail_list_unread', { page_size: 7, page_token: 'next-u' });
  assert.equal(unread.ok, true);
  assert.deepEqual(unread.result.data, { items: ['msg_1'], has_more: false });
  const unreadUrl = new URL(host.requests[0].url);
  assert.equal(host.requests[0].method, 'GET');
  assert.equal(unreadUrl.pathname, '/open-apis/mail/v1/user_mailboxes/me/messages');
  assert.deepEqual(Object.fromEntries(unreadUrl.searchParams), {
    page_size: '7', page_token: 'next-u', folder_id: 'INBOX', only_unread: 'true',
  });

  const important = await host.call('mail_list_important', { page_size: 3 });
  assert.equal(important.ok, true);
  assert.deepEqual(Object.fromEntries(new URL(host.requests[1].url).searchParams), { page_size: '3', label_id: 'IMPORTANT' });

  const invalid = await host.call('mail_list_unread', { page_size: 21 });
  assert.equal(invalid.ok, false);
  assert.match(invalid.message, /page_size 必须是 1 到 20 的整数/);
  assert.equal(host.requests.length, 2, 'an invalid page size is rejected before any request');
});

test('reading a message encodes its id, validates the format and adds decoded bodies', async () => {
  const host = createMailHost({
    feishu: (req) => (req.url.startsWith(MAILBOXES + '/me/messages/') ? feishuOk({
      message: {
        message_id: 'msg_1',
        body_plain_text: 'SGVsbG8g5LiW55WM',
        body_html: 'PGI-SGVsbG88L2I-',
        body_preview: '5pGY6KaB',
        summary: '_w',
      },
    }) : undefined),
  });

  const metadata = await host.call('mail_get_message', { message_id: 'msg/a b?' });
  assert.equal(metadata.ok, true);
  assert.equal(host.requests[0].url, MAILBOXES + '/me/messages/msg%2Fa%20b%3F?format=metadata');

  const full = await host.call('mail_get_message', { message_id: 'msg_1', format: 'full' });
  assert.equal(full.ok, true);
  assert.equal(host.requests[1].url, MAILBOXES + '/me/messages/msg_1?format=full');
  assert.deepEqual(full.result.data.message, {
    message_id: 'msg_1',
    body_plain_text: 'SGVsbG8g5LiW55WM',
    body_plain_text_decoded: 'Hello 世界',
    body_html: 'PGI-SGVsbG88L2I-',
    body_html_decoded: '<b>Hello</b>',
    body_preview: '5pGY6KaB',
    body_preview_decoded: '摘要',
    summary: '_w',
  });

  for (const args of [{ message_id: 'msg_1', format: 'raw' }, { message_id: '   ' }]) {
    const invalid = await host.call('mail_get_message', args);
    assert.equal(invalid.ok, false);
  }
  assert.equal(host.requests.length, 2);
});

test('a draft preview normalizes the message locally and never contacts Feishu', async () => {
  const host = createMailHost();
  const preview = await host.call('mail_draft_preview', {
    to: [' alice@example.test ', { mail_address: ' bob@example.test ', name: ' Bob ' }],
    cc: ' cc@example.test ',
    bcc: [{ mail_address: 'bcc@example.test' }],
    subject: '周报',
    body_plain_text: '正文',
    sender_name: ' 发件人 ',
    dedupe_key: ' preview-key ',
    attachments: [{ body: 'SGVsbG8=', filename: ' hello.txt ' }],
  });
  assert.equal(preview.ok, true);
  assert.deepEqual(preview.result.draft, {
    subject: '周报',
    to: [{ mail_address: 'alice@example.test' }, { mail_address: 'bob@example.test', name: 'Bob' }],
    cc: [{ mail_address: 'cc@example.test' }],
    bcc: [{ mail_address: 'bcc@example.test' }],
    body_plain_text: '正文',
    body_html: '',
    attachments: [{ body: 'SGVsbG8', filename: 'hello.txt' }],
    sender_name: '发件人',
    mailbox_id: 'me',
    dedupe_key: 'preview-key',
  });
  assert.equal(preview.result.persisted, false);
  assert.equal(preview.result.sent, false);
  assert.equal(preview.result.send_ready, true);

  const withoutKey = await host.call('mail_draft_preview', { to: 'to@example.test', body_html: '<p>正文</p>' });
  assert.equal(withoutKey.ok, true);
  assert.equal('dedupe_key' in withoutKey.result.draft, false, 'a preview does not invent an idempotency key');

  for (const [args, message] of [
    [{ body_plain_text: '正文' }, /至少需要一个收件人/],
    [{ to: 'not-an-email', body_plain_text: '正文' }, /不是有效邮箱地址/],
    [{ to: 'to@example.test', body_plain_text: ' ', body_html: '' }, /至少需要一个非空正文/],
    [{ to: 'to@example.test', body_plain_text: '正文', attachments: ['file-token'] }, /必须包含字符串 body/],
    [{ to: 'to@example.test', body_plain_text: '正文', attachments: [{ body: 'x', filename: 'bad.bin' }] }, /必须是 base64url/],
    [{ to: 'to@example.test', body_plain_text: '正文', mailbox_id: 'not a mailbox' }, /不是有效的公共邮箱地址/],
  ]) {
    const invalid = await host.call('mail_draft_preview', args);
    assert.equal(invalid.ok, false);
    assert.match(invalid.message, message);
  }
  assert.equal(host.requests.length, 0);
});

test('sending posts the official payload once and confirms only with a message id', async () => {
  const host = createMailHost({
    feishu: (req) => (req.method === 'POST' && req.url === MAILBOXES + '/me/messages/send'
      ? feishuOk({ message_id: 'msg_sent', thread_id: 'thread_1' }) : undefined),
  });
  const sent = await host.call('mail_send', {
    to: [{ mail_address: 'to@example.test', name: '收件人' }],
    cc: 'cc@example.test',
    bcc: ['bcc@example.test'],
    subject: '主题',
    body_plain_text: '纯文本',
    body_html: '<p>正文</p>',
    sender_name: ' 发件人 ',
    attachments: [{ body: 'SGVsbG8=', filename: ' hello.txt ', is_inline: false }],
  });
  assert.equal(sent.ok, true);
  assert.equal(host.requests.length, 1);
  assert.equal(host.requests[0].url, MAILBOXES + '/me/messages/send');
  const { dedupe_key: generatedKey, ...payload } = JSON.parse(host.requests[0].body);
  assert.deepEqual(payload, {
    subject: '主题',
    to: [{ mail_address: 'to@example.test', name: '收件人' }],
    cc: [{ mail_address: 'cc@example.test' }],
    bcc: [{ mail_address: 'bcc@example.test' }],
    body_plain_text: '纯文本',
    body_html: '<p>正文</p>',
    attachments: [{ body: 'SGVsbG8', filename: 'hello.txt', is_inline: false }],
    head_from: { name: '发件人' },
  });
  assert.match(generatedKey, /^cindy-mail-[a-z0-9]+-[A-Za-z0-9_-]+-[0-9a-f]{16}$/);
  assert.deepEqual(sent.result, {
    sent: true, outcome: 'confirmed', message_id: 'msg_sent', thread_id: 'thread_1', dedupe_key: generatedKey,
  });

  // A second message gets its own generated key; a caller-supplied key is passed through.
  await host.call('mail_send', { to: 'to@example.test', body_plain_text: '正文' });
  assert.notEqual(JSON.parse(host.requests[1].body).dedupe_key, generatedKey);
  const fixed = await host.call('mail_send', { to: 'to@example.test', body_plain_text: '正文', dedupe_key: 'fixed-key' });
  assert.equal(JSON.parse(host.requests[2].body).dedupe_key, 'fixed-key');
  assert.equal(fixed.result.dedupe_key, 'fixed-key');
});

test('a send without proof of delivery is reported as unknown and is never retried', async () => {
  const send = { to: 'to@example.test', body_plain_text: '正文', dedupe_key: 'stable-key' };
  const blank = { message_id: '   ', thread_id: 'thread_unknown' };
  const cases = [
    ['a blank message id', () => feishuOk(blank), { response: blank }],
    ['a transport failure', () => ({ ok: false, status: 503, message: 'network unavailable' }), { error: 'network unavailable' }],
    ['a rate limit', () => ({ ok: true, status: 429, headers: {}, body: JSON.stringify({ code: 99991400, msg: 'rate limited' }) }), {}],
    ['a thrown transport error', () => { throw new Error('transport rejected'); }, { error: 'transport rejected' }],
  ];
  for (const [label, reply, expected] of cases) {
    const host = createMailHost({ feishu: (req) => (req.method === 'POST' ? reply() : undefined) });
    const unknown = await host.call('mail_send', send);
    assert.equal(unknown.ok, true, label);
    assert.equal(unknown.result.sent, null, label);
    assert.equal(unknown.result.outcome, 'unknown', label);
    assert.equal(unknown.result.retry_prohibited, true, label);
    assert.equal(unknown.result.dedupe_key, 'stable-key', label);
    assert.match(unknown.result.warning, /禁止自动重发/, label);
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(unknown.result[key], value, label);
    assert.equal(host.requests.length, 1, label + ': exactly one send attempt');
  }
});

test('a public mailbox is used only after Feishu confirms the account can access it', async () => {
  let accessible = [{ email_address: 'Public@Example.test', email_type: 'PUBLIC_MAILBOX' }];
  const host = createMailHost({
    feishu: (req) => {
      if (req.url === MAILBOXES + '/me/accessible_mailboxes') {
        return accessible === null ? feishuOk({ items: [] }) : feishuOk({ accessible_mailboxes: accessible });
      }
      if (req.method === 'POST' && req.url.endsWith('/messages/send')) return feishuOk({ message_id: 'msg_public' });
      return undefined;
    },
  });

  const listed = await host.call('mail_list_unread', { mailbox_id: ' public@example.TEST ', page_size: 2 });
  assert.equal(listed.ok, true);
  assert.equal(host.requests[0].url, MAILBOXES + '/me/accessible_mailboxes');
  assert.ok(host.requests[1].url.startsWith(MAILBOXES + '/Public%40Example.test/messages?'), 'the address Feishu returned is used');

  const sent = await host.call('mail_send', { mailbox_id: 'public@example.test', to: 'to@example.test', body_plain_text: '公共邮箱正文' });
  assert.equal(sent.result.message_id, 'msg_public');
  assert.equal(host.requests.at(-1).url, MAILBOXES + '/Public%40Example.test/messages/send');

  // Not a public mailbox, no match, an ambiguous match or an unexpected answer: nothing is sent or changed.
  for (const list of [
    [{ email_address: 'public@example.test', email_type: 'PRIMARY_MAILBOX' }],
    [],
    [
      { email_address: 'public@example.test', email_type: 'PUBLIC_MAILBOX' },
      { email_address: 'PUBLIC@example.test', email_type: 'PUBLIC_MAILBOX_ALIAS' },
    ],
    null,
  ]) {
    accessible = list;
    for (const [name, args] of [
      ['mail_send', { to: 'to@example.test', body_plain_text: '正文' }],
      ['mail_api_message_modify', { path: { message_id: 'msg_1' }, data: { add_label_ids: ['READ'] } }],
    ]) {
      const before = host.requests.length;
      const rejected = await host.call(name, { mailbox_id: 'public@example.test', ...args });
      assert.equal(rejected.ok, false, name);
      assert.deepEqual(host.requests.slice(before).map((req) => req.url), [MAILBOXES + '/me/accessible_mailboxes'], name);
    }
  }
});

test('mail_api operations fill the official path, keep params and data apart and guard the mailbox id', async () => {
  const host = createMailHost({ feishu: () => feishuOk({}) });

  const read = await host.call('mail_api_thread_get', {
    path: { thread_id: 'thread/a b' }, params: { format: 'full', include_spam_trash: true },
  });
  assert.equal(read.ok, true);
  assert.equal(host.requests[0].method, 'GET');
  assert.equal(host.requests[0].url, MAILBOXES + '/me/threads/thread%2Fa%20b?format=full&include_spam_trash=true');
  assert.equal(host.requests[0].body, undefined);

  const write = await host.call('mail_api_draft_update', { path: { draft_id: 'draft/1' }, data: { raw: 'RnJvbTogeA' } });
  assert.equal(write.ok, true);
  assert.equal(host.requests[1].method, 'PUT');
  assert.equal(host.requests[1].url, MAILBOXES + '/me/drafts/draft%2F1');
  assert.deepEqual(JSON.parse(host.requests[1].body), { raw: 'RnJvbTogeA' });

  const removed = await host.call('mail_api_label_delete', { path: { label_id: 'label_1' } });
  assert.equal(removed.ok, true);
  assert.equal(host.requests[2].method, 'DELETE');
  assert.equal(host.requests[2].body, undefined);

  const tenantWide = await host.call('mail_api_public_mailbox_list', { params: { page_size: 5 } });
  assert.equal(tenantWide.ok, true);
  assert.equal(host.requests[3].url, 'https://open.feishu.cn/open-apis/mail/v1/public_mailboxes?page_size=5');

  const before = host.requests.length;
  for (const [name, args, message] of [
    ['mail_api_mailbox_profile', { path: { user_mailbox_id: 'other@example.test' } }, /禁止在 path 覆盖/],
    ['mail_api_public_mailbox_list', { mailbox_id: 'team@example.test' }, /禁止传 mailbox_id/],
    ['mail_api_accessible_mailboxes', { mailbox_id: 'team@example.test' }, /只能由主邮箱 me 调用/],
    ['mail_api_thread_get', {}, /路径参数 thread_id 必填/],
    ['mail_api_thread_get', { path: { thread_id: 't' }, body: {} }, /参数只允许 mailbox_id \/ path \/ params \/ data/],
    ['mail_api_thread_get', { path: 'thread_1' }, /必须是 JSON 对象/],
  ]) {
    const rejected = await host.call(name, args);
    assert.equal(rejected.ok, false, name);
    assert.match(rejected.message, message);
  }
  assert.equal(host.requests.length, before, 'invalid arguments never reach Feishu');
});

test('mail_api create and send operations need the official receipt before they report success', async () => {
  const cases = [
    ['mail_api_draft_create', { data: { raw: 'RnJvbTogeA' } }, { draft: { id: 'draft_1' } }, /draft\.id/],
    ['mail_api_draft_send', { path: { draft_id: 'draft_1' }, data: {} }, { message_id: 'msg_1' }, /message_id/],
    ['mail_api_template_create', { data: { template: { name: '模板' } } }, { template_id: 'template_1' }, /template_id/],
  ];
  for (const [name, args, receipt, evidence] of cases) {
    let reply = feishuOk(receipt);
    const host = createMailHost({ feishu: () => reply });
    const confirmed = await host.call(name, args);
    assert.deepEqual(confirmed.result, { data: receipt }, name);

    reply = feishuOk({});
    const unproven = await host.call(name, args);
    assert.equal(unproven.ok, true, name);
    assert.equal(unproven.result.outcome, 'unknown', name);
    assert.equal(unproven.result.retry_prohibited, true, name);
    assert.match(unproven.result.warning, evidence, name);
    assert.equal(host.requests.length, 2, name + ': one request per call');
  }

  // Sending a real draft may already have gone out when the request fails.
  const host = createMailHost({ feishu: () => ({ ok: false, message: '发送超时' }) });
  const failed = await host.call('mail_api_draft_send', { path: { draft_id: 'draft_1' }, data: {} });
  assert.equal(failed.ok, true);
  assert.equal(failed.result.outcome, 'unknown');
  assert.equal(failed.result.retry_prohibited, true);
  assert.equal(failed.result.error, '发送超时');
  assert.equal(host.requests.length, 1);
});

test('scheduling validates locally, binds the connected account and stores a one-time grant', async () => {
  const host = createMailHost({
    now: '2098-12-31T00:00:00.000Z',
    feishu: (req) => (req.url === USER_INFO ? senderInfo() : undefined),
  });
  const identity = { sender_identity: { open_id: 'ou_sender', union_id: 'on_sender' } };

  for (const [args, message] of [
    [{ send_at: '2000-01-01T00:00:00Z' }, /必须晚于当前时间/],
    [{ send_at: '2099-01-02T03:04:00' }, /带 Z 或显式时区偏移/],
    [{ send_at: '2099-02-30T03:04:00+08:00' }, /不是有效的 RFC3339 日历时间/],
    [{ send_at: '2099-01-01T16:04:30Z' }, /秒和毫秒必须为 00/],
    [{ send_at: '2098-12-31T00:01:00Z' }, /至少需要晚于当前时间 2 分钟/],
    [{ send_at: '2100-01-02T03:04:00Z' }, /下一次命中/],
    [{ timezone: 'Mars/Olympus' }, /不是有效的 IANA 时区/],
    [{ notify_feishu: true }, /notify_feishu 必须为 false/],
    [{ agent_kind: 'someone' }, /agent_kind 仅支持/],
    [{ ghost_id: 'other-plugin' }, /自动绑定/],
    [{ sender_identity: {} }, /至少需要 open_id 或 union_id/],
  ]) {
    const invalid = await host.call('mail_schedule_send', { ...SCHEDULE, ...identity, ...args });
    assert.equal(invalid.ok, false);
    assert.match(invalid.message, message);
  }
  assert.equal(host.requests.length, 0, 'local validation happens before any request');
  assert.equal(host.kvWrites(), 0);

  const mismatch = await host.call('mail_schedule_send', { ...SCHEDULE, sender_identity: { union_id: 'on_other' } });
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.message, /与当前连接账号不一致/);
  assert.equal(host.kvWrites(), 0, 'no grant is stored for someone else\'s identity');

  const scheduled = await host.call('mail_schedule_send', {
    ...SCHEDULE, ...identity, notify_desktop: true, subject: '定时主题',
  });
  assert.equal(scheduled.ok, true);
  const result = scheduled.result;
  assert.equal(result.scheduled, false, 'the plugin prepares the schedule; it does not create it');
  assert.equal(result.expected_fire_at, '2099-01-01T16:04:00.000Z');
  assert.equal(result.latest_send_at, '2099-01-01T16:14:00.000Z');
  assert.deepEqual(result.expected_sender, { union_id: 'on_sender' });
  assert.equal(result.scheduler_spec.service, 'cindy_scheduler');
  assert.equal(result.scheduler_spec.tool, 'schedule_create');
  const { prompt, ...createArgs } = result.scheduler_spec.args;
  assert.deepEqual(createArgs, {
    name: '定时邮件:定时主题',
    cronExpr: '4 0 2 1 *',
    timezone: 'Asia/Shanghai',
    recurring: false,
    expireAt: Date.parse('2099-01-01T16:14:00.000Z'),
    agentKind: 'codex',
    kind: 'cron',
    useWorktree: false,
    silentWhenIdle: false,
    notify: { desktop: true, feishu: false },
  });
  assert.ok(manifest.agent.hostTools.includes('scheduler'), 'the manifest must grant the scheduler host tool');

  // The prompt names this plugin and carries the sealed arguments, not the message itself.
  assert.ok(prompt.includes('ghost_id=' + manifest.id + ' '));
  assert.ok(prompt.includes('mail_send_scheduled'));
  for (const secret of ['定时正文', 'to@example.test', 'on_sender']) assert.equal(prompt.includes(secret), false, secret);
  const callArgs = scheduledCallArgs(scheduled);
  assert.deepEqual(Object.keys(callArgs), ['envelope']);
  const envelope = decodeEnvelope(callArgs.envelope);
  assert.match(envelope.grant_id, /^grant-[a-z0-9]+-[0-9a-f]{48}$/);
  assert.deepEqual({ ...envelope, grant_id: null }, {
    version: 1,
    grant_id: null,
    ghost_id: 'feishu',
    not_before: '2099-01-01T16:04:00.000Z',
    not_after: '2099-01-01T16:14:00.000Z',
    sender_identity: { union_id: 'on_sender' },
    send_args: {
      subject: '定时主题',
      to: [{ mail_address: 'to@example.test' }],
      cc: [],
      bcc: [],
      body_plain_text: '定时正文',
      body_html: '',
      attachments: [],
      mailbox_id: 'me',
      dedupe_key: result.dedupe_key,
    },
  });
  assert.deepEqual(host.kv().mail_scheduled_grants_v1, {
    [envelope.grant_id]: { envelope: callArgs.envelope, not_after: Date.parse('2099-01-01T16:14:00.000Z') },
  });
  assert.deepEqual(host.requests.map((req) => req.url), [USER_INFO, USER_INFO]);
  assert.equal(host.posts().length, 0, 'scheduling never sends');
});

test('a grant saved too close to the send time is revoked instead of being handed to the scheduler', async () => {
  const host = createMailHost({
    now: '2099-01-01T16:01:59.000Z',
    feishu: (req) => (req.url === USER_INFO ? senderInfo({ union_id: undefined }) : undefined),
    // Saving the grant takes long enough to cross the two-minute safety margin.
    onKvWrite: (count, h) => { if (count === 1) h.setNow('2099-01-01T16:02:01.000Z'); },
  });
  const rejected = await host.call('mail_schedule_send', { ...SCHEDULE, timezone: 'UTC', sender_identity: { open_id: 'ou_sender' } });
  assert.equal(rejected.ok, false);
  assert.match(rejected.message, /已撤销该一次性授权/);
  assert.equal(rejected.result, undefined);
  assert.equal(host.kvWrites(), 2);
  assert.deepEqual(host.kv().mail_scheduled_grants_v1, {});
});

test('a scheduled send goes out once, inside its window, from the account that scheduled it', async () => {
  let unionId = 'on_sender';
  const host = createMailHost({
    now: '2098-12-31T00:00:00.000Z',
    feishu: (req) => {
      if (req.url === USER_INFO) return senderInfo({ union_id: unionId });
      if (req.method === 'POST' && req.url === MAILBOXES + '/me/messages/send') return feishuOk({ message_id: 'msg_scheduled' });
      return undefined;
    },
  });
  const prepared = await host.call('mail_schedule_send', {
    ...SCHEDULE, sender_identity: { union_id: 'on_sender' }, dedupe_key: 'scheduled-key',
  });
  assert.equal(prepared.ok, true);
  const callArgs = scheduledCallArgs(prepared);

  const tampered = decodeEnvelope(callArgs.envelope);
  tampered.send_args.to = [{ mail_address: 'elsewhere@example.test' }];
  const forged = await host.call('mail_send_scheduled', { envelope: Buffer.from(JSON.stringify(tampered)).toString('base64url') });
  const extra = await host.call('mail_send_scheduled', { ...callArgs, to: 'elsewhere@example.test' });

  host.setNow('2099-01-01T16:03:00.000Z');
  const early = await host.call('mail_send_scheduled', callArgs);
  assert.equal(early.ok, false);
  assert.match(early.message, /拒绝提前发送/);

  host.setNow('2099-01-01T16:04:00.000Z');
  const forgedInWindow = await host.call('mail_send_scheduled', { envelope: Buffer.from(JSON.stringify(tampered)).toString('base64url') });
  for (const rejected of [forged, extra, forgedInWindow]) assert.equal(rejected.ok, false);
  assert.match(forgedInWindow.message, /与 envelope 不一致/);
  assert.match(extra.message, /只能接收单个 envelope 参数/);

  unionId = 'on_other';
  const wrongAccount = await host.call('mail_send_scheduled', callArgs);
  assert.equal(wrongAccount.ok, false);
  assert.match(wrongAccount.message, /当前连接账号/);
  assert.equal(host.posts().length, 0, 'nothing was sent by the rejected attempts');

  unionId = 'on_sender';
  const sent = await host.call('mail_send_scheduled', callArgs);
  assert.equal(sent.ok, true);
  assert.deepEqual(sent.result, {
    sent: true, outcome: 'confirmed', message_id: 'msg_scheduled', thread_id: null, dedupe_key: 'scheduled-key',
  });
  assert.equal(host.posts().length, 1);
  assert.deepEqual(JSON.parse(host.posts()[0].body), {
    subject: '', to: [{ mail_address: 'to@example.test' }], body_plain_text: '定时正文', dedupe_key: 'scheduled-key',
  });
  assert.deepEqual(host.kv().mail_scheduled_grants_v1, {}, 'the grant is consumed');

  const replay = await host.call('mail_send_scheduled', callArgs);
  assert.equal(replay.ok, false);
  assert.match(replay.message, /已消费/);

  host.setNow('2099-01-01T16:14:00.001Z');
  const expired = await host.call('mail_send_scheduled', callArgs);
  assert.equal(expired.ok, false);
  assert.match(expired.message, /拒绝过期发送/);
  assert.equal(host.posts().length, 1);
});

test('a scheduled send with an unknown outcome is never sent again', async () => {
  const host = createMailHost({
    now: '2098-12-31T00:00:00.000Z',
    feishu: (req) => {
      if (req.url === USER_INFO) return senderInfo();
      if (req.method === 'POST' && req.url.endsWith('/messages/send')) return { ok: false, message: '发送超时' };
      return undefined;
    },
  });
  const prepared = await host.call('mail_schedule_send', {
    ...SCHEDULE, sender_identity: { union_id: 'on_sender' }, dedupe_key: 'unknown-scheduled-key',
  });
  const callArgs = scheduledCallArgs(prepared);

  host.setNow('2099-01-01T16:04:00.000Z');
  const first = await host.call('mail_send_scheduled', callArgs);
  assert.equal(first.result.outcome, 'unknown');
  assert.equal(first.result.retry_prohibited, true);
  assert.equal(host.posts().length, 1);

  const replay = await host.call('mail_send_scheduled', callArgs);
  assert.equal(replay.ok, true);
  assert.equal(replay.result.sent, null);
  assert.equal(replay.result.outcome, 'unknown');
  assert.equal(replay.result.retry_prohibited, true);
  assert.equal(replay.result.dedupe_key, 'unknown-scheduled-key');
  assert.match(replay.result.warning, /上一次定时发送已进入执行状态/);
  assert.equal(host.posts().length, 1, 'the message is not posted a second time');
});

test('a scheduled send whose window closes while its state is being saved is not sent, then or later', async () => {
  const schedule = async (wakeAt) => {
    const host = createMailHost({
      now: '2098-12-31T00:00:00.000Z',
      feishu: (req) => {
        if (req.url === USER_INFO) return senderInfo();
        if (req.method === 'POST' && req.url.endsWith('/messages/send')) return feishuOk({ message_id: 'msg_after_save' });
        return undefined;
      },
      // The first write stores the grant; the second marks it as sending. The computer sleeps during that
      // second write and wakes at `wakeAt`.
      onKvWrite: (count, h) => { if (count === 2) h.setNow(wakeAt); },
    });
    const prepared = await host.call('mail_schedule_send', {
      ...SCHEDULE, sender_identity: { union_id: 'on_sender' }, dedupe_key: 'window-key',
    });
    assert.equal(prepared.ok, true);
    host.setNow('2099-01-01T16:13:59.000Z');
    return { host, callArgs: scheduledCallArgs(prepared) };
  };

  const { host, callArgs } = await schedule('2099-01-01T16:14:00.001Z');
  const late = await host.call('mail_send_scheduled', callArgs);
  assert.equal(late.ok, false);
  assert.equal(late.result, undefined, 'nothing was dispatched, so this is a definite failure and not an unknown outcome');
  assert.match(late.message, /保存发送状态后已超出 envelope 允许发送窗口，拒绝发送，邮件未发出；已撤销该一次性授权/);
  assert.equal(host.posts().length, 0, 'the message is not sent after not_after');
  assert.equal(host.kvWrites(), 3, 'the grant is stored, marked as sending and then revoked');
  assert.deepEqual(host.kv().mail_scheduled_grants_v1, {});

  const afterwards = await host.call('mail_send_scheduled', callArgs);
  assert.equal(afterwards.ok, false);
  assert.match(afterwards.message, /拒绝过期发送/);

  // Even with the clock set back inside the window, the revoked grant sends nothing.
  host.setNow('2099-01-01T16:05:00.000Z');
  const replay = await host.call('mail_send_scheduled', callArgs);
  assert.equal(replay.ok, false);
  assert.match(replay.message, /授权不存在、已消费/);
  assert.equal(host.posts().length, 0);

  // A save that finishes at the last permitted instant still sends.
  const onTime = await schedule('2099-01-01T16:14:00.000Z');
  const sent = await onTime.host.call('mail_send_scheduled', onTime.callArgs);
  assert.equal(sent.ok, true);
  assert.equal(sent.result.outcome, 'confirmed');
  assert.equal(onTime.host.posts().length, 1);
});

test('without the optional mail scopes, mail operations report the missing permission and the rest keeps working', async () => {
  const mailScopes = oauth.scopes.filter((scope) => scope.startsWith('mail:'));
  const host = createMailHost({
    feishu: (req) => {
      if (req.url === USER_INFO) return feishuOk({ name: '连接账号', open_id: 'ou_self', union_id: 'on_self' });
      if (!req.url.includes('/open-apis/mail/')) return undefined;
      if (req.url.endsWith('/messages/send')) return feishuMissingScope(['mail:user_mailbox.message:send']);
      return feishuMissingScope(['mail:user_mailbox.message:readonly', 'mail:user_mailbox:readonly']);
    },
  });
  const permissionHint = /若为权限 \/ scope 报错[\s\S]*重新点「连接账号」/;

  const unread = await host.call('mail_list_unread');
  assert.equal(unread.ok, false);
  assert.match(unread.message, /^飞书 API 返回错误\(code 99991679\):/);
  assert.match(unread.message, /mail:user_mailbox\.message:readonly/);
  assert.match(unread.message, permissionHint);
  assert.doesNotMatch(unread.message, /is not defined|Cannot read/);

  const message = await host.call('mail_get_message', { message_id: 'msg_1' });
  assert.equal(message.ok, false);
  assert.match(message.message, permissionHint);

  const passthrough = await host.call('mail_api_folder_list');
  assert.equal(passthrough.ok, false);
  assert.match(passthrough.message, permissionHint);
  assert.match(passthrough.message, /endpoint: GET \/open-apis\/mail\/v1\/user_mailboxes\/:user_mailbox_id\/folders/);

  // A refused send is reported with the same explanation and is attempted exactly once.
  const before = host.requests.length;
  const send = await host.call('mail_send', { to: 'to@example.test', body_plain_text: '正文' });
  assert.equal(send.ok, true);
  assert.equal(send.result.sent, null);
  assert.equal(send.result.retry_prohibited, true);
  assert.match(send.result.error, /^飞书 API 返回错误\(code 99991679\):/);
  assert.match(send.result.error, permissionHint);
  assert.equal(host.requests.length, before + 1);

  // The host is told which scopes were missing; it rejects a report naming a scope the manifest does not request.
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(host.scopeReports.slice(0, 3), Array(3).fill({ scopes: ['mail:user_mailbox.message:readonly', 'mail:user_mailbox:readonly'] }));
  assert.deepEqual(host.scopeReports[3], { scopes: ['mail:user_mailbox.message:send'] });
  for (const report of host.scopeReports) {
    for (const scope of report.scopes) assert.ok(mailScopes.includes(scope), scope + ' must be declared in ghost.json');
  }

  // Everything outside the mailbox is unaffected, including the local preview.
  const whoami = await host.call('whoami');
  assert.equal(whoami.ok, true);
  assert.equal(whoami.result.data.connected_account.open_id, 'ou_self');
  const chats = await host.call('im_list_chats');
  assert.equal(chats.ok, true);
  const preview = await host.call('mail_draft_preview', { to: 'to@example.test', body_plain_text: '正文' });
  assert.equal(preview.ok, true);
  assert.equal(host.scopeReports.length, 4, 'no further missing-scope reports');
});

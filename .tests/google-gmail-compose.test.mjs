import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, webcrypto } from 'node:crypto';
import { createRequire } from 'node:module';
import { createContext, runInContext } from 'node:vm';
import { execFileSync } from 'node:child_process';
import test from 'node:test';

const require = createRequire(import.meta.url);
const read = file => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const main = read('google-gmail/main.js');
const worker = read('google-gmail/node/gmail.cjs').split('const input = readline.createInterface')[0];
const copy = value => JSON.parse(JSON.stringify(value));

// Synthetic valid PNG header + payload so imageType() recognizes it as image/png.
const image = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, ...Buffer.from('synthetic attachment bytes')]);
const hash = createHash('sha256').update(image).digest('hex');
const url = `cindy-media://blobs/${hash}.png`;

const originalMessage = {
  id: 'abcdef01',
  threadId: '11223344',
  payload: {
    mimeType: 'multipart/mixed',
    headers: [
      { name: 'From', value: 'Sender <sender@example.test>' },
      { name: 'To', value: 'self@example.test, Colleague <colleague@example.test>' },
      { name: 'Cc', value: 'Observer <observer@example.test>' },
      { name: 'Subject', value: 'Example' },
      { name: 'Date', value: 'Mon, 1 Dec 2026 09:00:00 +0800' },
      { name: 'Message-ID', value: '<original@example.test>' },
      { name: 'References', value: '<earlier@example.test>' },
    ],
    parts: [
      {
        mimeType: 'multipart/alternative',
        parts: [
          { mimeType: 'text/plain', body: { data: Buffer.from('Original context').toString('base64url') } },
          { mimeType: 'text/html', body: { data: Buffer.from('<p>Original <b>context</b></p>').toString('base64url') } },
        ],
      },
      { partId: '2', filename: 'orig-invoice.pdf', mimeType: 'application/pdf', body: { attachmentId: 'orig-att', size: 12 } },
    ],
  },
};

function decodeHeaderWords(value) {
  return value
    .replace(/\?=\s+=\?UTF-8\?B\?/gi, '?==?UTF-8?B?')
    .replace(/=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/gi, (_, b64) => Buffer.from(b64, 'base64').toString('utf8'));
}

// Parse RFC 2822 raw messages emitted by mailMime.buildMime() back into Gmail API payload JSON.
function rawToPayload(rawBuffer) {
  const raw = rawBuffer.toString('utf8');
  const sep = raw.indexOf('\r\n\r\n');
  const headText = raw.slice(0, sep).replace(/\r\n[ \t]+/g, ' ');
  const headers = [];
  for (const line of headText.split('\r\n')) {
    const colon = line.indexOf(':');
    if (colon > 0) {
      headers.push({ name: line.slice(0, colon).trim(), value: decodeHeaderWords(line.slice(colon + 1).trim()) });
    }
  }
  const textMatch = raw.match(/Content-Type: text\/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]*?)\r\n--/);
  const htmlMatch = raw.match(/Content-Type: text\/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]*?)\r\n--/);
  const textBytes = textMatch ? Buffer.from(textMatch[1], 'base64') : Buffer.alloc(0);
  const htmlBytes = htmlMatch ? Buffer.from(htmlMatch[1], 'base64') : Buffer.alloc(0);
  const files = [...raw.matchAll(/Content-Type: ([^\r\n]+)\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: (inline|attachment); filename\*=UTF-8''([^\r\n]+)\r\n(?:Content-ID: <([^>]+)>\r\n)?\r\n([A-Za-z0-9+/=\r\n]*?)\r\n--/g)].map((m, i) => {
    const data = Buffer.from(m[5], 'base64');
    return {
      partId: String(i + 2),
      filename: decodeURIComponent(m[3]),
      mimeType: m[1],
      headers: [
        { name: 'Content-Disposition', value: m[2] },
        ...(m[4] ? [{ name: 'Content-ID', value: '<' + m[4] + '>' }] : []),
      ],
      body: { size: data.length, data: data.toString('base64url') },
    };
  });
  return {
    mimeType: 'multipart/mixed',
    headers,
    parts: [
      {
        mimeType: 'multipart/alternative',
        parts: [
          { mimeType: 'text/plain', body: { size: textBytes.length, data: textBytes.toString('base64url') } },
          { mimeType: 'text/html', body: { size: htmlBytes.length, data: htmlBytes.toString('base64url') } },
        ],
      },
      ...files,
    ],
  };
}

const workbook = Buffer.from('synthetic workbook bytes');
const grant = {
  ref: 'handoff:12345678-1234-4123-8123-123456789abc', name: '样例.xlsx', size: workbook.length,
  sha256: createHash('sha256').update(workbook).digest('hex'),
  mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

function storageResponse(offset, overrides = {}) {
  const end = Math.min(offset + 12, workbook.length);
  const result = { ok: true, ...grant, base64: workbook.subarray(offset, end).toString('base64'),
    nextOffset: end === workbook.length ? null : end, ...overrides };
  return { content: [{ type: 'text', text: JSON.stringify(result) }] };
}

function fixture(t, overrides = {}) {
  const workdir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gmail-compose-test-')));
  t.after(() => fs.rmSync(workdir, { recursive: true, force: true }));
  const writes = [], requests = [], fetches = [], replies = [], rawMessages = [], httpCalls = [];
  let revision = 1;
  let storedDraft = overrides.initialDraft ? copy(overrides.initialDraft) : null;

  t.mock.method(globalThis, 'fetch', async (resource, init = {}) => {
    const urlStr = String(resource);
    const method = (init.method || 'GET').toUpperCase();
    httpCalls.push({ url: urlStr, method, init });
    if (overrides.http) {
      const custom = await overrides.http(urlStr, init, { storedDraft, setDraft: d => { storedDraft = d; } });
      if (custom) return custom;
    }
    if (urlStr.endsWith('/settings/sendAs')) {
      return new Response(JSON.stringify({ sendAs: [] }), { status: 200 });
    }
    if (urlStr.includes('/messages/abcdef01/attachments/orig-att')) {
      return new Response(JSON.stringify({ data: Buffer.from('orig-invoice').toString('base64url') }), { status: 200 });
    }
    if (urlStr.includes('/messages/abcdef01')) {
      return new Response(JSON.stringify(copy(originalMessage)), { status: 200 });
    }
    if (urlStr.includes('/messages?')) {
      return new Response(JSON.stringify({ messages: [{ id: 'abcdef01' }], nextPageToken: 'next-tok' }), { status: 200 });
    }
    if (method === 'POST' && urlStr.endsWith('/drafts')) {
      const parsed = JSON.parse(init.body);
      const rawBuf = Buffer.from(parsed.message.raw, 'base64url');
      rawMessages.push(rawBuf);
      if (overrides.create) return overrides.create(parsed, rawBuf);
      storedDraft = {
        id: 'draft-test',
        message: { id: 'm-' + revision++, threadId: parsed.message.threadId || '', payload: rawToPayload(rawBuf) },
      };
      return new Response(JSON.stringify({ id: storedDraft.id, message: { id: storedDraft.message.id, threadId: storedDraft.message.threadId } }), { status: 200 });
    }
    if (method === 'PUT' && /\/drafts\/[^/?]+$/.test(urlStr)) {
      if (overrides.beforeUpdate) await overrides.beforeUpdate();
      const parsed = JSON.parse(init.body);
      const rawBuf = Buffer.from(parsed.message.raw, 'base64url');
      rawMessages.push(rawBuf);
      storedDraft = {
        id: parsed.id || 'draft-test',
        message: { id: 'm-' + revision++, threadId: parsed.message.threadId || '', payload: rawToPayload(rawBuf) },
      };
      return new Response(JSON.stringify({ id: storedDraft.id, message: { id: storedDraft.message.id, threadId: storedDraft.message.threadId } }), { status: 200 });
    }
    if (method === 'GET' && /\/drafts\/[^/?]+/.test(urlStr)) {
      if (overrides.getDraft) return overrides.getDraft();
      if (!storedDraft) return new Response('{}', { status: 404 });
      return new Response(JSON.stringify(copy(storedDraft)), { status: 200 });
    }
    if (method === 'POST' && urlStr.endsWith('/drafts/send')) {
      if (overrides.sendDraft) return overrides.sendDraft();
      return new Response(JSON.stringify({ id: 'sent-test', threadId: storedDraft?.message?.threadId || '' }), { status: 200 });
    }
    if (method === 'DELETE' && /\/drafts\/[^/?]+$/.test(urlStr)) {
      storedDraft = null;
      return new Response(null, { status: 204 });
    }
    throw new Error('Unexpected fetch ' + method + ' ' + urlStr);
  });

  const ctx = createContext({
    ...(overrides.host ? { cindy: { host: overrides.host } } : {}),
    __dirname: '/fixture',
    Buffer,
    URLSearchParams,
    AbortSignal,
    process: { env: {}, on() {} },
    require: name => name === './mailMime.cjs' ? require('../google-gmail/node/mailMime.cjs') : require(name),
  });
  runInContext(worker, ctx);

  const handlers = [];
  const handler = async message => { for (const handle of handlers) await handle(message); };
  let kv = {};
  const locks = new Map();
  const continuations = [];
  const timers = new Map();
  let timerId = 0;

  const sandbox = createContext({
    crypto: webcrypto,
    Uint8Array,
    atob,
    btoa,
    Set,
    TextEncoder,
    setTimeout: (fn, delay) => {
      const id = ++timerId;
      if (delay === 10000) queueMicrotask(fn);
      else timers.set(id, fn);
      return id;
    },
    clearTimeout: id => timers.delete(id),
    navigator: {
      locks: {
        request(name, callback) {
          const pending = (locks.get(name) || Promise.resolve()).then(callback);
          locks.set(name, pending.catch(() => {}));
          return pending;
        },
      },
    },
    fetch: async (resource, options = {}) => {
      fetches.push(resource);
      if (resource === '/oauth') {
        return {
          ok: true,
          json: async () => [{ key: 'gmail_account', clientConfigured: true, accounts: [{ id: 'account-test', label: 'self@example.test', status: 'connected' }] }],
        };
      }
      if (resource === '/kv') {
        if (overrides.kv) return overrides.kv(options, kv);
        if (options.method === 'PUT') kv = JSON.parse(options.body);
        return { ok: true, json: async () => copy(kv) };
      }
      if (resource === '/app-context') return { ok: true, json: async () => ({ context: { locale: 'zh-CN' } }) };
      if (overrides.media) return overrides.media(resource);
      return new Response(resource === `/media/${hash}.png` ? image : null, { status: resource === `/media/${hash}.png` ? 200 : 404 });
    },
    cindy: {
      onHostMessage: fn => { handlers.push(fn); },
      fetch: overrides.previewFetch,
      request: async request => (request.kind === 'app-context' ? { ok: true, context: { locale: overrides.locale || 'zh-CN' } } : { ok: false }),
      send: async result => {
        replies.push(copy(result));
        if (overrides.send) return overrides.send(result);
        return result.kind === 'deposit_media' ? { ok: true, url } : { ok: true };
      },
      agent: { run: async request => { continuations.push(copy(request)); return overrides.continueResult || { ok: true }; } },
      fs: async request => {
        writes.push(request);
        if (overrides.fs) return overrides.fs(request);
        const target = path.join(workdir, request.path);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, Buffer.from(request.content, 'base64'));
        return { ok: true, bytes: image.length, path: request.path };
      },
      node: {
        request: async request => {
          requests.push(copy(request));
          if (overrides.node) return overrides.node(request);
          return { ok: true, result: await ctx.handle({ ...request, cindy: { secrets: { gmail_access_token: 'fixture-token' } } }, {}) };
        },
      },
    },
  });

  if (overrides.mailSdkVersion !== 0) runInContext(read('.tests/contracts/cindy-mail-runtime.js'), sandbox);
  if (overrides.mailSdkVersion !== 0 && !overrides.rich) {
    runInContext('const originalRegister = cindyMail.register; cindyMail.register = adapter => originalRegister({...adapter, richText:false});', sandbox);
  }
  if (overrides.mailSdkVersion) sandbox.cindyMail.version = overrides.mailSdkVersion;
  runInContext(main, sandbox);

  async function run(args = {}) {
    const defaults = args.action === undefined ? { action: 'reply_all', message_id: 'abcdef01', body_text: 'Thank you.' } : {};
    await handler({
      type: 'tool-call',
      tool: 'gmail',
      callId: 'call-test',
      args: {
        session_context: { workdir, workdir_is_local: true, workdir_is_read_only: false },
        ...defaults,
        ...args,
      },
    });
    return replies.at(-1);
  }

  return {
    run,
    writes,
    requests,
    fetches,
    ctx,
    workdir,
    rawMessages,
    httpCalls,
    replies,
    continuations,
    get storedDraft() { return storedDraft; },
    flush: async () => { for (const [id, fn] of [...timers]) { timers.delete(id); await fn(); } },
    kv: () => copy(kv),
    action: message => handler({ type: 'event', name: 'card-action', callId: 'call-test', userActionToken: 'click-ticket', ...message }),
  };
}

function fieldsFrom(draft) {
  return {
    to: draft.headers.to,
    cc: draft.headers.cc,
    bcc: draft.headers.bcc,
    subject: draft.headers.subject,
    body: draft.editor.body,
    quote: draft.editor.quote,
  };
}

function latestCardAction(f, operation = 'send') {
  const card = f.replies.filter(r => r.type === 'mail-draft-update' && r.draft).at(-1);
  assert.ok(card, 'saved draft has a reviewable card');
  return `mail:${operation}:${card.draft.key}`;
}

test('rich card edits and host-picked attachments reach the same adapter before its send', async t => {
  let stored;
  const f = fixture(t, {
    rich: true,
    node: async request => {
      if (request.method !== 'compose') {
        return { ok: true, result: await f.ctx.handle({ ...request, cindy: { secrets: { gmail_access_token: 'fixture-token' } } }, {}) };
      }
      const p = request.params;
      stored = {
        ...stored,
        fingerprint: 'b'.repeat(64),
        headers: { ...stored.headers, to: p.fields.to },
        editor: { ...stored.editor, body: p.fields.body, bodyHtml: p.fields.bodyHtml, quoteHtml: p.fields.quoteHtml },
      };
      if (p.attachments?.length) stored.attachments.push({ key: 'new-file', filename: p.attachments[0].filename, bytes: p.attachments[0].bytes });
      return {
        ok: true,
        result: { ok: true, execution: 'executed', data: { draftId: stored.draftId, readBack: copy(stored), ...(p.send ? { sent: true, messageId: 'sent-rich' } : {}) } },
      };
    },
  });
  const first = await f.run({ body_html: '<p>Thank you.</p>' });
  stored = first.result.readBack;
  const card = f.replies.find(r => r.type === 'mail-draft-update' && r.draft).draft;
  assert.equal(card.fields.find(field => field.name === 'body').kind, 'hidden');
  assert.equal(card.fields.find(field => field.name === 'bodyHtml').kind, 'mail-html');
  const values = { ...Object.fromEntries(card.fields.map(field => [field.name, field.value])), bodyHtml: '<p><b>Latest</b></p>', body: 'Latest' };
  await f.action({
    actionId: 'mail:attach:' + card.key,
    formValues: values,
    mailAttachment: { path: '/selected/file.pdf', filename: 'file.pdf', bytes: 10, sha256: 'a'.repeat(64) },
  });
  const sent = await f.run({ action: 'send_draft', draft_id: stored.draftId, message_id: undefined, body_text: undefined });
  assert.equal(sent.ok, true);
  const writes = f.requests.filter(r => r.method === 'compose');
  assert.equal(writes[0].params.fields.bodyHtml, '<p><b>Latest</b></p>');
  assert.equal(writes[0].params.attachments[0].filename, 'file.pdf');
  assert.equal(writes[0].params.send, false);
  assert.equal(writes.at(-1).params.send, true);
  assert.deepEqual(writes.at(-1).params.attachments, []);
  assert.ok(JSON.parse(writes.at(-1).params.fields.attachmentItems).some(a => a.key === 'new-file'));
  assert.ok(f.replies.some(r => r.statusOnly?.pendingSend));
  assert.ok(writes.length >= 2);
  assert.deepEqual([...new Set(f.requests.map(r => r.params.locale))], ['zh-CN']);
});

for (const mailSdkVersion of [0, 2]) {
  test('unsupported mail SDK blocks every draft mutation before the worker: ' + mailSdkVersion, async t => {
    const f = fixture(t, {
      mailSdkVersion,
      initialDraft: { id: 'draft-test', message: { id: 'm1', threadId: '11223344', payload: copy(originalMessage.payload) } },
    });
    for (const [action, extra] of [
      ['draft', { to: 'a@example.test', body_text: 'Hi' }],
      ['reply', { message_id: 'abcdef01', body_text: 'Hi' }],
      ['reply_all', { message_id: 'abcdef01', body_text: 'Hi' }],
      ['forward', { message_id: 'abcdef01', to: 'a@example.test' }],
      ['update_draft', { draft_id: 'draft-test', body_text: 'Hi' }],
      ['send_draft', { draft_id: 'draft-test' }],
      ['delete_draft', { draft_id: 'draft-test' }],
    ]) {
      const result = await f.run({ action, message_id: undefined, body_text: undefined, ...extra });
      assert.equal(result.ok, false, action);
      assert.match(result.message, /\[not_executed\].*更新 Cindy/);
    }
    assert.equal(f.requests.length, 0);
    assert.equal(f.writes.length, 0);
    assert.equal(f.replies.some(r => r.type === 'mail-draft-update'), false);

    // Read-only get_draft still works on older hosts.
    const readBack = await f.run({
      action: 'get_draft',
      draft_id: 'draft-test',
      message_id: undefined,
      body_text: undefined,
      session_context: { workdir: f.workdir, workdir_is_local: true, workdir_is_read_only: true },
    });
    assert.equal(readBack.ok, true);
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].params.readOnly, true);
  });
}

test('chat image → reply_all draft → read-back retains thread, all recipients, original quote and attachment bytes', async t => {
  const f = fixture(t);
  const result = await f.run({ attachments: [hash], attachment_paths: [url], body_text: 'Thank you.' });
  assert.equal(result.ok, true, result.message);
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].callId, 'call-test');
  assert.deepEqual(Buffer.from(f.writes[0].content, 'base64'), image);
  assert.equal(f.requests[0].authAccount, 'account-test');
  const actual = result.result.readBack;
  assert.equal(actual.status, 'read_back');
  assert.equal(actual.replyQuoteExpected, true);
  assert.equal(actual.threadId, '11223344');
  assert.equal(actual.headers['in-reply-to'], '<original@example.test>');
  assert.equal(actual.headers.references, '<earlier@example.test> <original@example.test>');
  assert.match(actual.headers.to, /sender@example\.test/);
  assert.match(actual.headers.to, /colleague@example\.test/);
  assert.doesNotMatch(actual.headers.to, /self@example\.test/);
  assert.match(actual.headers.cc, /observer@example\.test/);
  assert.match(actual.bodyText, /^Thank you\.\n\nOn Mon, 1 Dec 2026.*wrote:\n> Original context$/);
  assert.match(actual.bodyHtml, /gmail_quote[\s\S]*Original <b>context<\/b>/);
  assert.equal(actual.attachments[0].bytes, image.length);
  assert.equal(result.result.importedAttachments[0].hash, hash);
});

test('hash-only grants import once, preserving existing local attachment_paths', async t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.workdir, 'invoice.pdf'), 'synthetic invoice');
  const result = await f.run({ attachments: [hash, hash], attachment_paths: ['invoice.pdf'] });
  assert.equal(result.ok, true, result.message);
  assert.equal(f.writes.length, 1);
  assert.ok(f.fetches.includes(`/media/${hash}.png`));
  assert.equal(result.result.readBack.attachments.length, 2);
});

test('ordinary image attachments receive managed previews and MIME metadata in the card', async t => {
  const fetches = [];
  const externalDraft = {
    id: 'draft-test',
    message: {
      id: 'm-preview',
      threadId: '11223344',
      payload: {
        mimeType: 'multipart/mixed',
        headers: [{ name: 'To', value: 'recipient@example.test' }, { name: 'Subject', value: 'Preview' }],
        parts: [
          { mimeType: 'text/plain', body: { data: Buffer.from('Hi').toString('base64url') } },
          { mimeType: 'text/html', body: { data: Buffer.from('<p>Hi</p>').toString('base64url') } },
          { partId: '2', filename: 'photo.png', mimeType: 'image/png', body: { attachmentId: 'img-part', size: image.length } },
        ],
      },
    },
  };
  const f = fixture(t, {
    rich: true,
    initialDraft: externalDraft,
    previewFetch: async request => {
      fetches.push(request);
      return { ok: true, status: 200, body: JSON.stringify({ data: image.toString('base64url') }) };
    },
  });
  assert.equal((await f.run({ action: 'get_draft', draft_id: 'draft-test', message_id: undefined, body_text: undefined })).ok, true);
  assert.equal(fetches.length, 1);
  assert.equal(fetches[0].authAccount, 'account-test');
  const card = f.replies.find(r => r.type === 'mail-draft-update').draft;
  const attachment = JSON.parse(card.fields.find(field => field.name === 'attachmentItems').value)[0];
  assert.equal(attachment.mimeType, 'image/png');
  assert.equal(attachment.previewUrl, url);
  assert.equal(card.fields.find(field => field.name === 'bodyHtml').kind, 'mail-html');
});

test('inline draft creation embeds CID image, round-trips international headers and passes Python email parser', async t => {
  const other = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, ...Buffer.from('second granted image')]);
  const otherHash = createHash('sha256').update(other).digest('hex');
  const f = fixture(t, {
    rich: true,
    media: async resource => {
      const bytes = resource === `/media/${hash}.png` ? image : resource === `/media/${otherHash}.png` ? other : null;
      return new Response(bytes, { status: bytes ? 200 : 404, headers: { 'Content-Type': 'image/png' } });
    },
  });
  const invoice = Buffer.from('synthetic invoice');
  fs.writeFileSync(path.join(f.workdir, '账单.pdf'), invoice);
  const subject = '中文日本語한국어照片😀'.repeat(12);
  const result = await f.run({
    action: 'draft',
    message_id: undefined,
    attachments: [hash, otherHash],
    to: ['"王, 小明" <recipient@example.test>', 'Second <second@example.test>'],
    cc: ['抄送 <cc@example.test>'],
    bcc: ['密送 <bcc@example.test>'],
    subject,
    body_text: '请看附件',
    body_html: '<p>请看附件</p><img src="cid:img1@cindy.local">',
    attachment_paths: ['账单.pdf'],
    inline_images: [hash],
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  const parsed = JSON.parse(execFileSync('python3', ['-c', `
import email, email.policy, json, sys, base64
msg = email.message_from_binary_file(sys.stdin.buffer, policy=email.policy.default)
print(json.dumps({'subject': str(msg['Subject']), 'headers': {k: str(msg[k]) for k in ['From','To','Cc','Bcc']},
 'parts': [{'type': p.get_content_type(), 'name': p.get_filename(), 'cid': p['Content-ID'], 'data': base64.b64encode(p.get_payload(decode=True)).decode()} for p in msg.walk() if not p.is_multipart()],
 'defects': [str(d) for p in msg.walk() for d in p.defects]}))
`], { encoding: 'utf8', input: f.rawMessages[0] }));
  assert.equal(parsed.subject, subject);
  assert.match(parsed.headers.From, /self@example\.test/);
  assert.match(parsed.headers.To, /王, 小明/);
  assert.match(parsed.headers.To, /second@example\.test/);
  for (const [key, name] of [['Cc', '抄送'], ['Bcc', '密送']]) assert.ok(parsed.headers[key].includes(name));
  assert.deepEqual(parsed.defects, []);
  assert.equal(parsed.parts.length, 5);
  assert.equal(parsed.parts.find(p => p.name === '账单.pdf').data, invoice.toString('base64'));
  assert.equal(parsed.parts.find(p => p.cid === '<img1@cindy.local>').data, image.toString('base64'));
  assert.ok(parsed.parts.some(p => p.data === other.toString('base64')));
});

test('authorized handoffs create and append draft files without staging, replacing or sending', async t => {
  const calls = [];
  const fixtureData = fixture(t, { rich: true, host: { call: async (server, tool, args) => {
    calls.push(copy({ server, tool, args }));
    return storageResponse(args.request.offset);
  } } });
  const created = await fixtureData.run({ action: 'draft', to: 'recipient@example.test', subject: 'Sample',
    body_text: 'Example', cindy_handoff_files: [grant] });
  assert.equal(created.ok, true, created.message);
  assert.deepEqual(calls, [0, 12].map(offset => ({ server: 'cindy_helper', tool: 'storage_request',
    args: { op: 'call', provider: 'handoff', request: { op: 'read', ref: grant.ref, offset } } })));
  const first = rawToPayload(fixtureData.rawMessages[0]);
  assert.equal(first.parts[1].filename, grant.name);
  assert.equal(first.parts[1].body.data, workbook.toString('base64url'));
  assert.equal(first.parts[1].mimeType, grant.mimeType);
  const updated = await fixtureData.run({ action: 'update_draft', draft_id: 'draft-test', cindy_handoff_files: [grant] });
  assert.equal(updated.ok, true, updated.message);
  const after = rawToPayload(fixtureData.rawMessages[1]);
  assert.deepEqual(after.parts.slice(1).map(part => part.body.data), [first.parts[1].body.data, workbook.toString('base64url')]);
  assert.deepEqual(after.parts[0].parts[0], first.parts[0].parts[0]);
  assert.deepEqual(after.headers.filter(item => ['To', 'Subject'].includes(item.name)), first.headers.filter(item => ['To', 'Subject'].includes(item.name)));
  assert.equal(fixtureData.writes.length, 0);
  assert.equal(fixtureData.httpCalls.some(call => call.url.endsWith('/send')), false);
  assert.ok(!JSON.stringify(updated).includes(grant.ref));
});

test('without the Node bridge, handoffs never fall back to a draft without attachments', async t => {
  const sample = fixture(t);
  const draft = { action: 'draft', to: 'person@example.test', subject: 'Example', body_text: 'Test' };
  assert.equal('cindy' in sample.ctx, false);
  for (const params of [draft, { action: 'update_draft', draft_id: 'draft-test' }]) {
    const result = await sample.run({ ...params, cindy_handoff_files: [grant] });
    assert.equal(result.ok, false);
    assert.equal(sample.httpCalls.length, 0);
    assert.equal(sample.writes.length, 0);
  }
  fs.writeFileSync(path.join(sample.workdir, 'sample.xlsx'), workbook);
  const result = await sample.run({ ...draft, attachment_paths: ['sample.xlsx'] });
  assert.equal(result.ok, true, result.message);
  assert.equal(rawToPayload(sample.rawMessages[0]).parts[1].body.data, workbook.toString('base64url'));
});

test('unavailable, corrupt or invalid handoffs fail closed before Gmail writes', async t => {
  for (const overrides of [{ ok: false }, { nextOffset: 0 }, { base64: Buffer.alloc(12).toString('base64') }, { ref: 'other' }]) {
    const sample = fixture(t, { host: { call: async (server, tool, args) => storageResponse(args.request.offset, overrides) } });
    const result = await sample.run({ action: 'draft', to: 'person@example.test', subject: 'Example', body_text: 'Test', cindy_handoff_files: [grant] });
    assert.equal(result.ok, false);
    assert.equal(sample.httpCalls.length, 0);
    assert.equal(sample.writes.length, 0);
  }
});

test('handoffs cannot trigger send, delete, clear or read-only writes', async t => {
  for (const args of [{ action: 'send_draft' }, { action: 'delete_draft' }, { action: 'update_draft', clear_attachments: true },
    { action: 'draft', session_context: { workdir_is_read_only: true } }]) {
    const sample = fixture(t);
    const result = await sample.run({ draft_id: 'draft-test', cindy_handoff_files: [grant], ...args });
    assert.equal(result.ok, false);
    assert.equal(sample.requests.length, 0);
    assert.equal(sample.httpCalls.length, 0);
  }
});

test('inline CIDs follow requested order, including repeated hashes, rather than grant order', async t => {
  const other = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, ...Buffer.from('second image')]);
  const otherHash = createHash('sha256').update(other).digest('hex');
  const f = fixture(t, {
    rich: true,
    media: async resource => {
      const bytes = resource === `/media/${hash}.png` ? image : resource === `/media/${otherHash}.png` ? other : null;
      return new Response(bytes, { status: bytes ? 200 : 404, headers: { 'Content-Type': 'image/png' } });
    },
  });
  const result = await f.run({
    action: 'draft',
    message_id: undefined,
    attachments: [hash, otherHash],
    to: 'self@example.test',
    subject: 'Order',
    body_text: 'Order',
    body_html: '<img src="cid:img1@cindy.local"><img src="cid:img2@cindy.local"><img src="cid:img3@cindy.local">',
    inline_images: [otherHash, hash, otherHash],
  });
  assert.equal(result.ok, true, result.message);
  const raw = f.rawMessages[0].toString();
  for (const [i, bytes] of [other, image, other].entries()) {
    const part = raw.split('Content-ID: <img' + (i + 1) + '@cindy.local>')[1].split('--rel-cindy-')[0];
    assert.ok(part.includes(bytes.toString('base64')));
  }
});

test('non-image grants remain ordinary attachments but cannot become inline_images', async t => {
  for (const extension of ['mp4', 'mp3', 'glb']) {
    for (const inline of [false, true]) {
      const mediaBytes = Buffer.from('synthetic media ' + extension);
      const mediaHash = createHash('sha256').update(mediaBytes).digest('hex');
      const f = fixture(t, {
        media: async resource => new Response(
          resource === `/media/${mediaHash}.${extension}` ? mediaBytes : null,
          { status: resource === `/media/${mediaHash}.${extension}` ? 200 : 404 },
        ),
      });
      const result = await f.run({
        action: 'draft',
        message_id: undefined,
        attachments: [mediaHash],
        to: 'person@example.test',
        subject: 'Media',
        body_text: 'See attachment',
        ...(inline ? { inline_images: [mediaHash], body_html: '<img src="cid:img1@cindy.local">' } : {}),
      });
      assert.equal(result.ok, !inline, result.message);
      if (inline) {
        assert.match(result.message, /^\[not_executed\].*inline_images/);
        assert.equal(f.requests.length, 0);
        assert.equal(f.httpCalls.length, 0);
      } else {
        assert.ok(result.result.readBack.attachments.some(a => a.filename.endsWith('.' + extension)));
      }
    }
  }
});

test('missing grants, unavailable media, corrupt bytes, size limits and denied writes cannot create mail', async t => {
  const cases = [
    [{}, { attachment_paths: [url] }],
    [{}, { attachments: [hash], action: 'send_draft', draft_id: 'draft-test', message_id: undefined, body_text: undefined }],
    [{}, { attachments: [hash], action: 'update_draft', draft_id: 'draft-test', clear_attachments: true, message_id: undefined }],
    [{}, { attachments: [hash], session_context: { workdir_is_local: false } }],
    [{}, { attachments: [hash], session_context: { workdir_is_local: true, workdir_is_read_only: true } }],
    [{ media: async () => new Response(null, { status: 404 }) }, { attachments: [hash] }],
    [{ media: async () => new Response('corrupt') }, { attachments: [hash] }],
    [{ media: async () => ({ ok: true, blob: async () => ({ size: 16 * 1024 * 1024 + 1 }) }) }, { attachments: [hash] }],
    [{ fs: async () => ({ ok: false }) }, { attachments: [hash] }],
  ];
  for (const [overrides, args] of cases) {
    const f = fixture(t, overrides);
    const result = await f.run(args);
    assert.equal(result.ok, false);
    assert.match(result.message, /^\[not_executed\]/);
    assert.equal(f.httpCalls.length, 0);
  }
});

test('forward preserves original attachments and sends the confirmed draft ID once', async t => {
  const f = fixture(t);
  const draft = await f.run({ action: 'forward', message_id: 'abcdef01', to: 'finance@example.test', body_text: 'FYI' });
  assert.equal(draft.ok, true, draft.message);
  assert.equal(draft.result.draftId, 'draft-test');
  assert.ok(draft.result.readBack.attachments.some(a => a.filename === 'orig-invoice.pdf'));
  const sent = await f.run({ action: 'send_draft', draft_id: draft.result.draftId, message_id: undefined, body_text: undefined });
  assert.equal(sent.ok, true);
  assert.equal(f.httpCalls.filter(c => c.url.endsWith('/drafts/send')).length, 1);
});

test('card and model delete share the saved Gmail draft and never send or recreate it', async t => {
  for (const entry of ['card', 'model']) {
    const f = fixture(t);
    await f.run();
    const draft = f.replies.findLast(r => r.draft).draft;
    assert.equal(draft.deleteLabel, '删除草稿');
    if (entry === 'card') await f.action({ actionId: 'mail:delete:' + draft.key });
    else assert.equal((await f.run({ action: 'delete_draft', draft_id: 'draft-test', message_id: undefined, body_text: undefined })).result.deleted, true);
    assert.equal(f.replies.findLast(r => r.statusOnly).statusOnly.state, 'deleted');
    assert.equal((await f.run({ action: 'delete_draft', draft_id: 'draft-test', message_id: undefined, body_text: undefined })).result.alreadyDeleted, true);
    assert.equal((await f.run({ action: 'send_draft', draft_id: 'draft-test', message_id: undefined, body_text: undefined })).ok, false);
    await f.flush();
    assert.equal(f.httpCalls.filter(c => c.method === 'DELETE').length, 1);
    assert.equal(f.httpCalls.filter(c => c.url.endsWith('/drafts/send') || c.method === 'PUT').length, 0);
    assert.equal(f.requests.find(r => r.params?.action === 'delete_draft').authAccount, 'account-test');
  }
});

test('a saved draft remains executed when read-back fails or returns an error', async t => {
  for (const getDraft of [
    () => new Response('{}', { status: 500 }),
    () => { throw new Error('disconnected'); },
  ]) {
    const f = fixture(t, { getDraft });
    const result = await f.run();
    assert.equal(result.ok, true);
    assert.equal(result.result.draftId, 'draft-test');
    assert.equal(result.result.readBack.status, 'unavailable');
  }
});

test('unknown mutations and transport loss never retry writes or claim success', async t => {
  for (const overrides of [
    { create: async () => new Response('{}', { status: 500 }) },
    { node: async () => { throw new Error('lost transport'); } },
  ]) {
    const f = fixture(t, overrides);
    const result = await f.run();
    assert.equal(result.ok, false);
    assert.match(result.message, /unknown/);
    assert.equal(f.requests.length, 1);
    assert.ok(f.httpCalls.filter(c => c.method === 'POST' && c.url.endsWith('/drafts')).length <= 1);
  }
});

test('update_draft preserves the saved quote automatically without duplicating it', async t => {
  const f = fixture(t, { rich: true });
  const created = await f.run({ body_text: 'Old' });
  assert.equal(created.ok, true, created.message);
  const originalQuote = created.result.readBack.editor.quote;
  const originalQuoteHtml = created.result.readBack.editor.quoteHtml;
  assert.ok(originalQuote.includes('Original context'));
  assert.ok(originalQuoteHtml.includes('Original <b>context</b>'));

  const edited = await f.run({ action: 'update_draft', draft_id: 'draft-test', message_id: undefined, body_text: 'Edited reply' });
  assert.equal(edited.ok, true, edited.message);
  assert.equal(edited.result.readBack.editor.body, 'Edited reply');
  assert.equal(edited.result.readBack.editor.quote, originalQuote);
  assert.equal(edited.result.readBack.editor.quoteHtml, originalQuoteHtml);
  assert.doesNotMatch(edited.result.readBack.editor.bodyHtml, /Original/);
});

test('reply targets sender only while reply_all includes all recipients, and both always quote', async t => {
  const f = fixture(t);
  const senderOnly = await f.run({ action: 'reply', message_id: 'abcdef01', body_text: 'Hi <team> & all,\n\nRegards,\nSender' });
  assert.equal(senderOnly.ok, true, senderOnly.message);
  assert.match(senderOnly.result.readBack.headers.to, /sender@example\.test/);
  assert.doesNotMatch(senderOnly.result.readBack.headers.to, /colleague@example\.test/);
  assert.equal(senderOnly.result.readBack.headers.cc, '');
  assert.match(senderOnly.result.readBack.bodyHtml, /Hi &lt;team&gt; &amp; all,/);
  assert.match(senderOnly.result.readBack.bodyHtml, /<div><br><\/div><div>Regards,<\/div><div>Sender<\/div>/);
  assert.match(senderOnly.result.readBack.bodyText, /> Original context/);
  assert.equal(senderOnly.result.readBack.replyQuoteExpected, true);
});

test('card Send uses the saved draft once and continues the original task with the user-click ticket', async t => {
  const f = fixture(t);
  const result = await f.run();
  assert.equal(result.result.draftCard, true);
  const actionId = latestCardAction(f);
  const formValues = fieldsFrom(result.result.readBack);
  await Promise.all([f.action({ actionId, formValues }), f.action({ actionId, formValues })]);
  assert.equal(f.httpCalls.filter(c => c.url.endsWith('/drafts/send')).length, 1);
  assert.equal(f.continuations.length, 1);
  assert.equal(f.continuations[0].mode, 'continue');
  assert.equal(f.continuations[0].userActionToken, 'click-ticket');
  assert.equal(f.continuations[0].event.draftId, 'draft-test');
  assert.equal(Object.values(f.kv().mailDraftCards)[0].state, 'sent');
  assert.doesNotMatch(JSON.stringify(f.kv()), /Thank you|fixture-token/);
});

test('unknown send never retries, while failed continuation can resume without a second send', async t => {
  for (const mode of ['unknown', 'continue']) {
    const f = fixture(t, mode === 'unknown'
      ? { sendDraft: () => new Response('{}', { status: 500 }) }
      : { continueResult: { ok: false } });
    const draft = (await f.run()).result.readBack;
    const actionId = latestCardAction(f);
    const formValues = fieldsFrom(draft);
    await f.action({ actionId, formValues });
    await f.action({ actionId, formValues });
    assert.equal(f.httpCalls.filter(c => c.url.endsWith('/drafts/send')).length, 1);
    if (mode === 'unknown') {
      assert.equal(f.continuations.length, 0);
    } else {
      await f.action({ actionId: actionId.replace(':send:', ':continue:') });
      assert.equal(f.continuations.length, 2);
      assert.equal(f.httpCalls.filter(c => c.url.endsWith('/drafts/send')).length, 1);
    }
  }
});

for (const operation of ['change', 'send']) {
  test('editing recipients and body preserves quote, headers and attachments: ' + operation, async t => {
    const f = fixture(t);
    const draft = (await f.run()).result.readBack;
    assert.ok(draft.editor.quote.includes('Original context'));
    const values = { ...fieldsFrom(draft), body: 'Changed\n\nSender', cc: 'copy@example.test' };
    await f.action({ actionId: latestCardAction(f, operation), formValues: values, formChange: operation === 'change' });
    if (operation === 'change') await f.flush();
    assert.equal(f.httpCalls.filter(c => c.method === 'PUT').length, 1);
    const rawPut = f.rawMessages.at(-1).toString('utf8');
    assert.match(rawPut, /^Cc: copy@example\.test\r$/m);
    assert.match(rawPut, /^in-reply-to: <original@example\.test>\r$/mi);
    assert.equal(f.httpCalls.filter(c => c.url.endsWith('/drafts/send')).length, operation === 'send' ? 1 : 0);
    assert.equal(f.continuations.length, operation === 'send' ? 1 : 0);
  });
}

test('editing an inline-image draft on a non-rich card cannot strip its CID metadata', async t => {
  const inlineDraft = {
    id: 'draft-test',
    message: {
      id: 'm-cid',
      payload: {
        mimeType: 'multipart/mixed',
        headers: [{ name: 'To', value: 'recipient@example.test' }, { name: 'Subject', value: 'CID' }],
        parts: [
          { mimeType: 'text/plain', body: { data: Buffer.from('Hi').toString('base64url') } },
          { mimeType: 'text/html', body: { data: Buffer.from('<p>Hi</p><img src="cid:logo@example.test">').toString('base64url') } },
          { partId: '3', filename: 'logo.png', mimeType: 'image/png', headers: [{ name: 'Content-ID', value: '<logo@example.test>' }], body: { data: image.toString('base64url'), size: image.length } },
        ],
      },
    },
  };
  const f = fixture(t, { initialDraft: inlineDraft });
  const draft = (await f.run({ action: 'get_draft', draft_id: 'draft-test', message_id: undefined, body_text: undefined })).result.readBack;
  await f.action({ actionId: latestCardAction(f), formValues: { ...fieldsFrom(draft), body: 'Changed' } });
  assert.equal(f.httpCalls.filter(c => c.method === 'PUT' || c.url.endsWith('/drafts/send')).length, 0);
  assert.match(f.replies.filter(r => r.type === 'mail-draft-update').at(-1).draft.status, /HTML|原草稿未更改/);
});

test('stale drafts and invalid recipients do not send and remain reviewable', async t => {
  const f = fixture(t);
  const draft = (await f.run()).result.readBack;
  await f.action({ actionId: latestCardAction(f), formValues: { ...fieldsFrom(draft), to: 'invalid' } });
  assert.equal(f.httpCalls.filter(c => c.url.endsWith('/drafts/send')).length, 0);
  const next = latestCardAction(f);
  const key = next.split(':').at(-1);
  const stale = await f.ctx.composeDraft({
    params: { draftId: 'draft-test', fingerprint: '0'.repeat(64), fields: fieldsFrom(draft), send: true },
    cindy: { secrets: { gmail_access_token: 'fixture-token' } },
  }, {});
  assert.equal(stale.execution, 'not_executed');
  assert.equal(stale.stale.draftId, 'draft-test');
  assert.equal(f.kv().mailDraftCards[key].state, 'draft');
});

for (const entry of ['card', 'model']) {
  test('new message edits sync and send without a quote section: ' + entry, async t => {
    const f = fixture(t);
    const created = await f.run({ action: 'draft', message_id: undefined, to: 'first@example.test', subject: '', body_text: 'New message' });
    assert.equal(created.result.draftCard, true);
    const fields = f.replies.find(r => r.type === 'mail-draft-update' && r.draft).draft.fields;
    assert.equal(fields.some(field => field.name === 'quote'), false);
    assert.equal(fields.find(field => field.name === 'to').kind, 'recipients');
    const values = {
      ...Object.fromEntries(fields.map(field => [field.name, field.value])),
      to: 'second@example.test',
      cc: 'copy@example.test',
      subject: 'New subject',
      body: 'Latest body\n\nSignature',
    };
    const send = latestCardAction(f);
    await f.action({ actionId: latestCardAction(f, 'change'), formChange: true, formValues: values });
    const readBack = await f.run({ action: 'get_draft', draft_id: 'draft-test', message_id: undefined, body_text: undefined });
    assert.equal(readBack.result.readBack.headers.to, values.to);
    assert.equal(readBack.result.readBack.editor.body, values.body);
    if (entry === 'card') {
      await f.action({ actionId: send, formValues: values });
      assert.equal(f.httpCalls.filter(c => c.url.endsWith('/drafts/send')).length, 0, 'old view cannot send');
      await f.action({ actionId: latestCardAction(f), formValues: values });
    } else {
      await f.run({ action: 'send_draft', draft_id: 'draft-test', message_id: undefined, body_text: undefined });
    }
    assert.equal(f.httpCalls.filter(c => c.url.endsWith('/drafts/send')).length, 1);
    assert.equal(f.continuations.length, entry === 'card' ? 1 : 0);
    assert.equal(f.storedDraft.message.payload.headers.some(h => ['in-reply-to', 'references'].includes(h.name.toLowerCase())), false);
    assert.equal(f.httpCalls.filter(c => c.method === 'PUT').length, 1);
  });
}

test('card edits auto-sync to Gmail; model reads edits and both send paths share one receipt', async t => {
  const f = fixture(t);
  const draft = (await f.run()).result.readBack;
  const send = latestCardAction(f);
  const change = latestCardAction(f, 'change');
  const values = { ...fieldsFrom(draft), body: 'Meeting at 3 pm', cc: 'copy@example.test' };
  await f.action({ actionId: change, formChange: true, formValues: values });
  assert.equal(f.httpCalls.filter(c => c.method === 'PUT').length, 0);
  await f.flush();
  assert.equal(f.httpCalls.filter(c => c.method === 'PUT').length, 1);
  assert.equal(f.continuations.length, 0);
  assert.match(f.replies.filter(r => r.type === 'mail-draft-update').at(-1).draft.status, /已同步到 Gmail/);
  const readBack = await f.run({ action: 'get_draft', draft_id: 'draft-test', message_id: undefined, body_text: undefined });
  assert.equal(readBack.result.readBack.editor.body, values.body);
  assert.equal(readBack.result.readBack.headers.cc, values.cc);
  await Promise.all([
    f.run({ action: 'send_draft', draft_id: 'draft-test', message_id: undefined, body_text: undefined }),
    f.action({ actionId: send, formValues: values }),
  ]);
  assert.equal(f.httpCalls.filter(c => c.url.endsWith('/drafts/send')).length, 1);
  assert.equal(Object.values(f.kv().mailDraftCards)[0].state, 'sent');
});

test('model send waits for in-flight autosave and includes a newer edit typed during that save', async t => {
  let release;
  let started;
  const writing = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  let updates = 0;
  const f = fixture(t, {
    beforeUpdate: async () => { if (++updates === 1) { started(); await gate; } },
  });
  const draft = (await f.run()).result.readBack;
  const actionId = latestCardAction(f, 'change');
  const values = { ...fieldsFrom(draft), body: 'First edit' };
  await f.action({ actionId, formChange: true, formValues: values });
  const save = f.flush();
  await writing;
  await f.action({ actionId, formChange: true, formValues: { ...values, body: 'Latest edit' } });
  const send = f.run({ action: 'send_draft', draft_id: 'draft-test', message_id: undefined, body_text: undefined });
  release();
  await save;
  const result = await send;
  assert.equal(result.ok, true);
  assert.equal(result.result.readBack.editor.body, 'Latest edit');
  assert.equal(f.httpCalls.filter(c => c.url.endsWith('/drafts/send')).length, 1);
  assert.equal(f.continuations.length, 0, 'model send does not start a second Agent turn');
});

test('failed sync blocks sending; independent Gmail edits merge into the actual sent draft', async t => {
  const f = fixture(t);
  const draft = (await f.run()).result.readBack;
  await f.action({
    actionId: latestCardAction(f, 'change'),
    formChange: true,
    formValues: { ...fieldsFrom(draft), to: 'invalid', body: 'Keep my edit' },
  });
  await f.flush();
  assert.equal((await f.run({ action: 'send_draft', draft_id: 'draft-test', message_id: undefined, body_text: undefined })).ok, false);
  assert.equal(f.httpCalls.filter(c => c.url.endsWith('/drafts/send')).length, 0);

  const readBack = await f.run({ action: 'get_draft', draft_id: 'draft-test', message_id: undefined, body_text: undefined });
  f.storedDraft.message.payload.headers = f.storedDraft.message.payload.headers.filter(h => h.name.toLowerCase() !== 'cc');
  f.storedDraft.message.payload.headers.push({ name: 'Cc', value: 'external@example.test' });
  await f.action({
    actionId: latestCardAction(f, 'change'),
    formChange: true,
    formValues: { ...fieldsFrom(readBack.result.readBack), body: 'Local change' },
  });
  await f.flush();
  const sent = await f.run({ action: 'send_draft', draft_id: 'draft-test', message_id: undefined, body_text: undefined });
  assert.equal(sent.ok, true, sent.message);
  assert.equal(sent.result.readBack.headers.cc, 'external@example.test');
  assert.equal(sent.result.readBack.editor.body, 'Local change');
  assert.equal(f.httpCalls.filter(c => c.url.endsWith('/drafts/send')).length, 1);
  assert.equal(f.httpCalls.filter(c => c.method === 'PUT').length, 1);
});

test('direct send action cannot bypass the draft countdown', async t => {
  const f = fixture(t);
  const result = await f.run({ action: 'send', to: 'self@example.test', body_text: 'Test', message_id: undefined });
  assert.equal(result.ok, false);
  assert.match(result.message, /not_executed.*10 秒/);
  assert.equal(f.requests.length, 0);
  assert.equal(f.httpCalls.length, 0);
});

test('oversized quoted thread read-back compacts model tool-result while keeping card and Gmail draft intact', async t => {
  const longPlainQuote = 'Historical thread line with context.\n'.repeat(240) + 'TAIL_MARKER_PLAIN';
  const longHtmlQuote = '<div>' + '<p>Historical thread paragraph with <b>rich</b> markup.</p>'.repeat(320) + '<p>TAIL_MARKER_HTML</p></div>';
  const longMessage = copy(originalMessage);
  longMessage.payload.parts[0].parts[0].body.data = Buffer.from(longPlainQuote).toString('base64url');
  longMessage.payload.parts[0].parts[1].body.data = Buffer.from(longHtmlQuote).toString('base64url');

  const f = fixture(t, {
    rich: true,
    http: async urlStr => {
      if (urlStr.includes('/messages/abcdef01') && !urlStr.includes('/attachments/')) {
        return new Response(JSON.stringify(copy(longMessage)), { status: 200 });
      }
      return null;
    },
  });

  const created = await f.run({ body_text: 'Sounds good, let us proceed.' });
  assert.equal(created.ok, true, created.message);
  assert.equal(created.result.draftCard, true);

  // Card rendered to the user keeps the complete quoted text and quoted HTML.
  const card = f.replies.findLast(r => r.type === 'mail-draft-update' && r.draft).draft;
  const cardFields = Object.fromEntries(card.fields.map(field => [field.name, field.value]));
  assert.ok(cardFields.quote.includes('TAIL_MARKER_PLAIN'), 'card quote preserves full plain thread');
  assert.ok(cardFields.quoteHtml.includes('TAIL_MARKER_HTML'), 'card quoteHtml preserves full HTML thread');

  // Model-facing tool-result is compacted well under MCP/DB truncation thresholds
  // while preserving every verification fact and the full authored body.
  const serializedCreated = JSON.stringify(created.result);
  assert.ok(serializedCreated.length < 4500, `expected compact tool-result, got ${serializedCreated.length} chars`);
  const rb = created.result.readBack;
  assert.equal(rb.status, 'read_back');
  assert.equal(rb.readBackCompacted, true);
  assert.equal(rb.replyQuoteExpected, true);
  assert.equal(rb.quoteIncluded, true);
  assert.ok(rb.quoteTextChars > 8000);
  assert.ok(rb.quoteHtmlChars > 18000);
  assert.equal(rb.bodyHtml, '');
  assert.equal(rb.bodyHtmlOmitted, true);
  assert.equal(rb.editor.format, 'text');
  assert.equal(rb.editor.body, 'Sounds good, let us proceed.');
  assert.equal(rb.editor.bodyHtml, '');
  assert.equal(rb.editor.bodyHtmlOmitted, true);
  assert.equal(rb.editor.quoteHtml, '');
  assert.equal(rb.editor.quoteHtmlOmitted, true);
  assert.ok(rb.editor.quote.includes('wrote:'));
  assert.ok(rb.editor.quote.includes('truncated'));
  assert.equal(rb.headers['in-reply-to'], '<original@example.test>');
  assert.match(rb.headers.to, /sender@example\.test/);

  // Editing the card and sending still writes the full unmutated quote to Gmail,
  // and send_draft's model tool-result is also compacted.
  await f.action({
    actionId: latestCardAction(f, 'change'),
    formChange: true,
    formValues: { ...cardFields, body: 'Edited on card.', bodyHtml: '<div>Edited on card.</div>' },
  });
  await f.flush();
  const rawPut = f.rawMessages.at(-1).toString('utf8');
  const decodedParts = [...rawPut.matchAll(/Content-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+?)\r\n--/g)]
    .map(m => Buffer.from(m[1], 'base64').toString('utf8'));
  assert.ok(decodedParts.some(p => p.includes('TAIL_MARKER_PLAIN')), 'card autosave preserves full plain quote');
  assert.ok(decodedParts.some(p => p.includes('TAIL_MARKER_HTML')), 'card autosave preserves full HTML quote');

  const sent = await f.run({ action: 'send_draft', draft_id: 'draft-test', message_id: undefined, body_text: undefined });
  assert.equal(sent.ok, true, sent.message);
  assert.equal(sent.result.sent, true);
  assert.equal(sent.result.readBack.readBackCompacted, true);
  assert.equal(sent.result.readBack.editor.body, 'Edited on card.');
  assert.ok(JSON.stringify(sent.result).length < 4500);
});

test('rich HTML reply on oversized thread preserves authored bodyHtml while omitting quoted HTML', async t => {
  const longHtmlQuote = '<div>' + '<p>Long thread HTML block.</p>'.repeat(400) + '</div>';
  const longMessage = copy(originalMessage);
  longMessage.payload.parts[0].parts[0].body.data = Buffer.from('Long thread line.\n'.repeat(300)).toString('base64url');
  longMessage.payload.parts[0].parts[1].body.data = Buffer.from(longHtmlQuote).toString('base64url');

  const f = fixture(t, {
    rich: true,
    http: async urlStr => {
      if (urlStr.includes('/messages/abcdef01') && !urlStr.includes('/attachments/')) {
        return new Response(JSON.stringify(copy(longMessage)), { status: 200 });
      }
      return null;
    },
  });

  const created = await f.run({
    body_text: 'Custom rich reply',
    body_html: '<p><strong>Custom</strong> rich reply</p>',
  });
  assert.equal(created.ok, true, created.message);
  assert.ok(JSON.stringify(created.result).length < 4500);
  assert.equal(created.result.readBack.readBackCompacted, true);
  assert.equal(created.result.readBack.editor.format, 'html');
  assert.equal(created.result.readBack.editor.bodyHtml, '<p><strong>Custom</strong> rich reply</p>');
  assert.equal(created.result.readBack.editor.quoteHtml, '');
  assert.equal(created.result.readBack.editor.quoteHtmlOmitted, true);
  assert.equal(created.result.readBack.bodyHtml, '');
  assert.equal(created.result.readBack.bodyHtmlOmitted, true);

  // Read-only get_draft without card presentation also compacts oversized read-backs cleanly.
  const readOnly = await f.run({
    action: 'get_draft',
    draft_id: 'draft-test',
    message_id: undefined,
    body_text: undefined,
    session_context: { workdir: f.workdir, workdir_is_local: true, workdir_is_read_only: true },
  });
  assert.equal(readOnly.ok, true, readOnly.message);
  assert.ok(JSON.stringify(readOnly.result).length < 4500);
  assert.equal(readOnly.result.readBack.readBackCompacted, true);
  assert.equal(readOnly.result.readBack.editor.bodyHtml, '<p><strong>Custom</strong> rich reply</p>');
  assert.equal(readOnly.result.readBack.attachments.every(a => a.inlineData === undefined), true);
});

test('failed draft card presentation attaches a safe draftCardReason without changing the Gmail receipt', async t => {
  const sampleDraft = {
    id: 'draft-diag',
    message: {
      id: 'm-diag',
      payload: {
        mimeType: 'text/plain',
        headers: [
          { name: 'From', value: 'self@example.test' },
          { name: 'To', value: 'peer@example.test' },
          { name: 'Subject', value: 'Diagnostic' },
        ],
        body: { data: Buffer.from('Short body').toString('base64url') },
      },
    },
  };

  // Success path must not emit draftCardReason.
  const okFixture = fixture(t, { rich: true, initialDraft: sampleDraft });
  const okRes = await okFixture.run({ action: 'get_draft', draft_id: 'draft-diag', message_id: undefined, body_text: undefined });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.result.draftCard, true);
  assert.equal(okRes.result.draftCardReason, undefined);

  // Host rejects mail-draft-update with { ok: false }.
  const rejected = fixture(t, {
    rich: true,
    initialDraft: sampleDraft,
    send: async msg => (msg.type === 'mail-draft-update' ? { ok: false } : { ok: true }),
  });
  const rejectedRes = await rejected.run({ action: 'get_draft', draft_id: 'draft-diag', message_id: undefined, body_text: undefined });
  assert.equal(rejectedRes.ok, true);
  assert.equal(rejectedRes.result.draftCard, false);
  assert.equal(rejectedRes.result.draftCardReason, 'host_rejected');

  // Host throws UNSUPPORTED_CAPABILITY (e.g. Host missing mail-draft-update handler).
  const unsupported = fixture(t, {
    rich: true,
    initialDraft: sampleDraft,
    send: async msg => {
      if (msg.type === 'mail-draft-update') throw Object.assign(new Error('UNSUPPORTED_CAPABILITY: not connected'), { code: 'UNSUPPORTED_CAPABILITY' });
      return { ok: true };
    },
  });
  const unsupportedRes = await unsupported.run({ action: 'get_draft', draft_id: 'draft-diag', message_id: undefined, body_text: undefined });
  assert.equal(unsupportedRes.ok, true);
  assert.equal(unsupportedRes.result.draftCard, false);
  assert.equal(unsupportedRes.result.draftCardReason, 'host_unsupported');

  // Plugin /kv write fails (e.g. HTTP 413 Payload Too Large).
  const kvFull = fixture(t, {
    rich: true,
    initialDraft: sampleDraft,
    kv: async options => (options.method === 'PUT' ? { ok: false, status: 413 } : { ok: true, json: async () => ({}) }),
  });
  const kvRes = await kvFull.run({ action: 'get_draft', draft_id: 'draft-diag', message_id: undefined, body_text: undefined });
  assert.equal(kvRes.ok, true);
  assert.equal(kvRes.result.draftCard, false);
  assert.equal(kvRes.result.draftCardReason, 'card_state_storage_failed');

  // Oversized draft body exceeds the 16k card text limit.
  const hugeDraft = copy(sampleDraft);
  hugeDraft.message.payload.body.data = Buffer.from('a'.repeat(17000)).toString('base64url');
  const oversized = fixture(t, { rich: true, initialDraft: hugeDraft });
  const oversizedRes = await oversized.run({ action: 'get_draft', draft_id: 'draft-diag', message_id: undefined, body_text: undefined });
  assert.equal(oversizedRes.ok, true);
  assert.equal(oversizedRes.result.draftCard, false);
  assert.equal(oversizedRes.result.draftCardReason, 'content_too_large');

  // Missing cindyMail SDK on get_draft (read-only allowed without SDK, card skipped).
  const noSdk = fixture(t, { mailSdkVersion: 0, initialDraft: sampleDraft });
  const noSdkRes = await noSdk.run({ action: 'get_draft', draft_id: 'draft-diag', message_id: undefined, body_text: undefined });
  assert.equal(noSdkRes.ok, true);
  assert.equal(noSdkRes.result.draftCard, false);
  assert.equal(noSdkRes.result.draftCardReason, 'mail_sdk_unavailable');
});

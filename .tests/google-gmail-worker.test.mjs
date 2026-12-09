import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { createContext, runInContext } from 'node:vm';
import test from 'node:test';

const require = createRequire(import.meta.url);
const source = fs.readFileSync(new URL('../google-gmail/node/gmail.cjs', import.meta.url), 'utf8');

function workerFixture(t, handler) {
  const workdir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gmail-worker-test-')));
  t.after(() => fs.rmSync(workdir, { recursive: true, force: true }));
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    requests.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : undefined, headers: init.headers });
    assert.equal(init.headers.Authorization, 'Bearer request-token');
    assert.equal(init.redirect, 'error');
    return handler(url, init);
  });
  const ctx = createContext({
    __dirname: '/fixture',
    Buffer,
    URLSearchParams,
    AbortSignal,
    process: { env: {}, on() {} },
    require: name => name === './mailMime.cjs' ? require('../google-gmail/node/mailMime.cjs') : require(name),
  });
  runInContext(source.split('const input = readline.createInterface')[0], ctx);
  const call = (params, token = 'request-token') => ctx.handle({
    method: 'gmail',
    params: { workdir, readOnly: false, accountEmail: 'me@example.test', locale: 'en', ...params },
    cindy: { secrets: { gmail_access_token: token } },
  }, {});
  return { ctx, workdir, requests, call };
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

test('invalid actions, missing tokens, bad IDs and readonly writes never touch Gmail', async t => {
  const f = workerFixture(t, () => { throw new Error('unexpected HTTP request'); });
  for (const [params, token] of [
    [{ action: 'search' }, ''],
    [{ action: 'unknown_action' }, 'request-token'],
    [{ action: 'search', max_results: 0 }, 'request-token'],
    [{ action: 'search', max_results: 99 }, 'request-token'],
    [{ action: 'read', message_id: '../evil' }, 'request-token'],
    [{ action: 'read_thread', thread_id: 'not-hex!' }, 'request-token'],
    [{ action: 'get_draft', draft_id: '../draft' }, 'request-token'],
    [{ action: 'create_label', label_name: 'OK', readOnly: true }, 'request-token'],
    [{ action: 'create_label', label_name: 'Bad\nName' }, 'request-token'],
    [{ action: 'modify_labels', message_id: 'abcdef01', add_label_ids: ['STARRED'], readOnly: true }, 'request-token'],
    [{ action: 'modify_labels', message_id: 'abcdef01', thread_id: 'abcdef02', add_label_ids: ['STARRED'] }, 'request-token'],
    [{ action: 'modify_labels', message_id: 'abcdef01' }, 'request-token'],
    [{ action: 'trash', message_id: 'abcdef01', readOnly: true }, 'request-token'],
    [{ action: 'delete_draft', draft_id: 'draft-1', readOnly: true }, 'request-token'],
    [{ action: 'draft', to: 'a@example.test', body_text: 'Hi', readOnly: true }, 'request-token'],
    [{ action: 'download_attachment', message_id: 'abcdef01', attachment_id: 'att1', output_path: 'a.bin', readOnly: true }, 'request-token'],
    [{ action: 'download_attachment', message_id: 'abcdef01', attachment_id: 'att1', output_path: '' }, 'request-token'],
  ]) {
    const result = await f.call(params, token);
    assert.equal(result.ok, false, JSON.stringify(params));
    assert.equal(result.execution, 'not_executed', JSON.stringify(params));
  }
  assert.equal(f.requests.length, 0);
});

test('search, read, read_thread, labels, modify_labels and trash use fixed Gmail REST endpoints', async t => {
  const sampleMsg = {
    id: 'abcdef01',
    threadId: '11223344',
    internalDate: '1700000000000',
    snippet: 'Hello snippet',
    labelIds: ['INBOX', 'UNREAD'],
    payload: {
      mimeType: 'multipart/mixed',
      headers: [
        { name: 'From', value: 'Alice <alice@example.test>' },
        { name: 'To', value: 'me@example.test' },
        { name: 'Subject', value: 'Project update' },
        { name: 'Date', value: 'Tue, 14 Nov 2023 22:13:20 +0000' },
        { name: 'Message-ID', value: '<msg1@example.test>' },
      ],
      parts: [
        { mimeType: 'text/plain', body: { data: Buffer.from('Plain body').toString('base64url') } },
        { mimeType: 'text/html', body: { data: Buffer.from('<p>HTML body</p>').toString('base64url') } },
        { partId: '2', filename: 'report.pdf', mimeType: 'application/pdf', body: { attachmentId: 'att-pdf', size: 10 } },
      ],
    },
  };
  const f = workerFixture(t, (url, init) => {
    if (url.includes('/messages?')) return jsonResponse({ messages: [{ id: 'abcdef01' }], nextPageToken: 'tok-2', resultSizeEstimate: 42 });
    if (url.includes('/messages/abcdef01/modify')) return jsonResponse({ id: 'abcdef01', labelIds: ['INBOX'] });
    if (url.includes('/threads/11223344/modify')) return jsonResponse({ id: '11223344', messages: [{ id: 'abcdef01', labelIds: ['INBOX', 'STARRED'] }] });
    if (url.includes('/messages/abcdef01/trash')) return jsonResponse({ id: 'abcdef01', labelIds: ['TRASH'] });
    if (url.includes('/messages/abcdef01')) return jsonResponse(sampleMsg);
    if (url.includes('/threads/11223344')) return jsonResponse({ id: '11223344', messages: [sampleMsg] });
    if (url.endsWith('/labels') && init.method === 'POST') return jsonResponse({ id: 'Label_9', name: 'Urgent', type: 'user' });
    if (url.endsWith('/labels')) return jsonResponse({ labels: [{ id: 'INBOX', name: 'INBOX', type: 'system' }] });
    throw new Error('Unexpected URL ' + url);
  });

  const searched = await f.call({ action: 'search', query: 'from:alice@example.test', max_results: 5, page_token: 'tok-1' });
  assert.equal(searched.ok, true);
  assert.equal(searched.execution, 'not_executed');
  assert.equal(searched.data.next_page_token, 'tok-2');
  assert.equal(searched.data.result_size_estimate, 42);
  assert.equal(searched.data.messages[0].subject, 'Project update');
  assert.equal(searched.data.messages[0].body_text, undefined);
  assert.ok(f.requests[0].url.includes('q=from%3Aalice%40example.test'));
  assert.ok(f.requests[0].url.includes('pageToken=tok-1'));

  const read = await f.call({ action: 'read', message_id: 'abcdef01' });
  assert.equal(read.ok, true);
  assert.equal(read.data.body_text, 'Plain body');
  assert.equal(read.data.body_html, '<p>HTML body</p>');
  assert.equal(read.data.attachments[0].attachment_id, 'att-pdf');

  const thread = await f.call({ action: 'read_thread', thread_id: '11223344' });
  assert.equal(thread.ok, true);
  assert.equal(thread.data.thread_id, '11223344');
  assert.equal(thread.data.messages.length, 1);

  const labels = await f.call({ action: 'list_labels' });
  assert.equal(labels.data.labels[0].id, 'INBOX');

  const created = await f.call({ action: 'create_label', label_name: 'Urgent' });
  assert.equal(created.execution, 'executed');
  assert.equal(created.data.id, 'Label_9');

  const modified = await f.call({ action: 'modify_labels', message_id: 'abcdef01', remove_label_ids: ['UNREAD'] });
  assert.equal(modified.execution, 'executed');
  assert.deepEqual(modified.data.labels, ['INBOX']);

  const modifiedThread = await f.call({ action: 'modify_labels', thread_id: '11223344', add_label_ids: ['STARRED'] });
  assert.equal(modifiedThread.execution, 'executed');
  assert.deepEqual(Array.from(modifiedThread.data.labels), ['INBOX', 'STARRED']);

  const trashed = await f.call({ action: 'trash', message_id: 'abcdef01' });
  assert.equal(trashed.execution, 'executed');
  assert.equal(trashed.data.trashed, true);
});

test('download_attachment enforces workspace and symlink boundaries and writes exact bytes', async t => {
  const bytes = Buffer.from('PDF-attachment-bytes');
  const f = workerFixture(t, url => {
    assert.ok(url.endsWith('/messages/abcdef01/attachments/att-1'));
    return jsonResponse({ data: bytes.toString('base64url') });
  });
  const ok = await f.call({ action: 'download_attachment', message_id: 'abcdef01', attachment_id: 'att-1', output_path: 'sub/report.pdf' });
  assert.equal(ok.ok, true);
  assert.equal(ok.execution, 'executed');
  assert.equal(ok.data.bytes, bytes.length);
  assert.equal(ok.data.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(fs.readFileSync(path.join(f.workdir, 'sub/report.pdf')), bytes);

  await assert.rejects(f.call({ action: 'download_attachment', message_id: 'abcdef01', attachment_id: 'att-1', output_path: '../escape.pdf' }), /inside the current workspace/);
  if (process.platform !== 'win32') {
    const outsideDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gmail-outside-')));
    t.after(() => fs.rmSync(outsideDir, { recursive: true, force: true }));
    fs.symlinkSync(outsideDir, path.join(f.workdir, 'linkdir'));
    await assert.rejects(f.call({ action: 'download_attachment', message_id: 'abcdef01', attachment_id: 'att-1', output_path: 'linkdir/file.pdf' }), /escapes the current workspace/);
  }
});

test('reply_all excludes self and sendAs aliases, omits Bcc, preserves inline CIDs and always quotes original', async t => {
  const inlinePng = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
  const sourceMsg = {
    id: 'abcdef01',
    threadId: 'thread-77',
    payload: {
      mimeType: 'multipart/related',
      headers: [
        { name: 'From', value: 'Alice <alice@example.test>' },
        { name: 'To', value: 'Me <me@example.test>, Alias <alias@corp.test>, Bob <bob@example.test>' },
        { name: 'Cc', value: 'Carol <carol@example.test>, alice@example.test' },
        { name: 'Bcc', value: 'secret@example.test' },
        { name: 'Subject', value: 'Launch plan' },
        { name: 'Date', value: 'Mon, 1 Dec 2026 09:00:00 +0800' },
        { name: 'Message-ID', value: '<orig-77@example.test>' },
        { name: 'References', value: '<root-1@example.test>' },
      ],
      parts: [
        { mimeType: 'text/plain', body: { data: Buffer.from('Please review the timeline.').toString('base64url') } },
        { mimeType: 'text/html', body: { data: Buffer.from('<p>Please review</p><img src="cid:chart@orig">').toString('base64url') } },
        { partId: '3', filename: 'chart.png', mimeType: 'image/png', headers: [{ name: 'Content-ID', value: '<chart@orig>' }], body: { attachmentId: 'cid-part', size: inlinePng.length } },
      ],
    },
  };
  let savedRaw = null;
  let savedThread = null;
  const f = workerFixture(t, (url, init) => {
    if (url.endsWith('/settings/sendAs')) return jsonResponse({ sendAs: [{ sendAsEmail: 'alias@corp.test', verificationStatus: 'accepted' }] });
    if (url.includes('/messages/abcdef01/attachments/cid-part')) return jsonResponse({ data: inlinePng.toString('base64url') });
    if (url.includes('/messages/abcdef01?format=full')) return jsonResponse(sourceMsg);
    if (url.endsWith('/drafts') && init.method === 'POST') {
      const payload = JSON.parse(init.body);
      savedRaw = Buffer.from(payload.message.raw, 'base64url').toString('utf8');
      savedThread = payload.message.threadId;
      return jsonResponse({ id: 'draft-reply-all' });
    }
    if (url.includes('/drafts/draft-reply-all?format=full')) {
      return jsonResponse({
        id: 'draft-reply-all',
        message: {
          id: 'm-draft-1',
          threadId: savedThread,
          payload: {
            mimeType: 'multipart/alternative',
            headers: [
              { name: 'To', value: 'Alice <alice@example.test>, Bob <bob@example.test>' },
              { name: 'Cc', value: 'Carol <carol@example.test>' },
              { name: 'Subject', value: 'Re: Launch plan' },
              { name: 'In-Reply-To', value: '<orig-77@example.test>' },
              { name: 'References', value: '<root-1@example.test> <orig-77@example.test>' },
            ],
            parts: [
              { mimeType: 'text/plain', body: { data: Buffer.from('Looks good!\n\nOn Mon, 1 Dec 2026 09:00:00 +0800, Alice <alice@example.test> wrote:\n> Please review the timeline.').toString('base64url') } },
              { mimeType: 'text/html', body: { data: Buffer.from('<p>Looks good!</p><br><br><div class="gmail_quote"><blockquote class="gmail_quote"><p>Please review</p><img src="cid:chart@orig"></blockquote></div>').toString('base64url') } },
            ],
          },
        },
      });
    }
    throw new Error('Unexpected URL ' + url);
  });

  const res = await f.call({ action: 'reply_all', message_id: 'abcdef01', body_text: 'Looks good!' });
  assert.equal(res.ok, true, res.message);
  assert.equal(res.execution, 'executed');
  assert.equal(res.data.readBack.replyQuoteExpected, true);
  assert.equal(savedThread, 'thread-77');
  assert.match(savedRaw, /^To: "Alice" <alice@example\.test>, "Bob" <bob@example\.test>\r$/m);
  assert.match(savedRaw, /^Cc: "Carol" <carol@example\.test>\r$/m);
  assert.doesNotMatch(savedRaw, /alias@corp\.test|secret@example\.test/);
  assert.match(savedRaw, /^Subject: Re: Launch plan\r$/m);
  assert.match(savedRaw, /^in-reply-to: <orig-77@example\.test>\r$/mi);
  assert.match(savedRaw, /^references: <root-1@example\.test> <orig-77@example\.test>\r$/mi);
  assert.match(savedRaw, /Content-ID: <chart@orig>/);
  assert.ok(savedRaw.includes(inlinePng.toString('base64')));

  // Sender-only reply targets only the sender without Cc, and still quotes.
  const senderOnly = await f.call({ action: 'reply', message_id: 'abcdef01', body_text: 'Private note' });
  assert.equal(senderOnly.ok, true);
  assert.match(savedRaw, /^To: "Alice" <alice@example\.test>\r$/m);
  assert.doesNotMatch(savedRaw, /^Cc:/m);
  assert.match(Buffer.from(savedRaw.match(/Content-Type: text\/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)\r\n--alt-/)[1], 'base64').toString('utf8'), /On Mon, 1 Dec 2026.*Alice.*wrote:\n> Please review the timeline\./);
});

test('reply_all remaps new inline CIDs when quoted images already use generated IDs', async t => {
  const original = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
  const added = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 4, 5, 6]);
  const addedTwo = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 7, 8, 9]);
  const sourceMsg = {
    id: 'abcdef03', threadId: 'thread-89',
    payload: { mimeType: 'multipart/related', headers: [
      { name: 'From', value: 'Alice <alice@example.test>' },
      { name: 'To', value: 'me@example.test' },
      { name: 'Subject', value: 'Images' },
      { name: 'Message-ID', value: '<orig-89@example.test>' },
    ], parts: [
      { mimeType: 'text/html', body: { data: Buffer.from('<p>Original 100<!-- note -->，请确认。</p><img src="cid:img1@cindy.local">').toString('base64url') } },
      { partId: '2', filename: 'original.png', mimeType: 'image/png', headers: [{ name: 'Content-ID', value: '<img1@cindy.local>' }], body: { attachmentId: 'orig-img', size: original.length } },
    ] },
  };
  let savedRaw;
  const f = workerFixture(t, (url, init) => {
    if (url.includes('/messages/abcdef03/attachments/orig-img')) return jsonResponse({ data: original.toString('base64url') });
    if (url.includes('/messages/abcdef03?format=full')) return jsonResponse(sourceMsg);
    if (url.endsWith('/drafts') && init.method === 'POST') {
      savedRaw = Buffer.from(JSON.parse(init.body).message.raw, 'base64url').toString('utf8');
      return jsonResponse({ id: 'draft-cid-remap' });
    }
    if (url.includes('/drafts/draft-cid-remap?format=full')) return jsonResponse({ id: 'draft-cid-remap', message: { id: 'm-cid', threadId: 'thread-89', payload: { mimeType: 'multipart/alternative', headers: [], parts: [] } } });
    throw new Error('Unexpected URL ' + url);
  });
  fs.writeFileSync(path.join(f.workdir, 'new.png'), added);
  fs.writeFileSync(path.join(f.workdir, 'new-two.png'), addedTwo);
  const result = await f.call({ action: 'reply_all', message_id: 'abcdef03', body_html: '<p>New</p><img src="cid:img1@cindy.local"><img src="cid:img2@cindy.local">', inline_images: [{ path: 'new.png' }, { path: 'new-two.png' }] });
  assert.equal(result.ok, true, result.message);
  assert.match(savedRaw, /Content-ID: <img1@cindy\.local>/);
  assert.match(savedRaw, /Content-ID: <img2@cindy\.local>/);
  assert.match(savedRaw, /Content-ID: <img3@cindy\.local>/);
  const savedHtml = Buffer.from(savedRaw.match(/Content-Type: text\/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+\/=\r\n]+)\r\n--alt-/)[1], 'base64').toString('utf8');
  assert.match(savedHtml, /cid:img2@cindy\.local/);
  assert.match(savedHtml, /cid:img3@cindy\.local/);
  assert.match(savedHtml, /Original 100，?请确认/);
  assert.equal((savedRaw.match(/Content-ID:/g) || []).length, 3);
});

test('reply_all degrades quoted HTML cleanly when an original inline CID cannot be fetched', async t => {
  const sourceMsg = {
    id: 'abcdef02',
    threadId: 'thread-88',
    payload: {
      mimeType: 'multipart/related',
      headers: [
        { name: 'From', value: 'Alice <alice@example.test>' },
        { name: 'Subject', value: 'Re: Already prefixed' },
      ],
      parts: [
        { mimeType: 'text/plain', body: { data: Buffer.from('Fallback plain text').toString('base64url') } },
        { mimeType: 'text/html', body: { data: Buffer.from('<p>Rich</p><img src="cid:missing@orig">').toString('base64url') } },
      ],
    },
  };
  let savedRaw = '';
  const f = workerFixture(t, (url, init) => {
    if (url.endsWith('/settings/sendAs')) return new Response('{}', { status: 403 });
    if (url.includes('/messages/abcdef02')) return jsonResponse(sourceMsg);
    if (url.endsWith('/drafts') && init.method === 'POST') {
      savedRaw = Buffer.from(JSON.parse(init.body).message.raw, 'base64url').toString('utf8');
      return jsonResponse({ id: 'draft-fallback' });
    }
    if (url.includes('/drafts/draft-fallback')) {
      return jsonResponse({ id: 'draft-fallback', message: { id: 'm2', threadId: 'thread-88', payload: { headers: [], mimeType: 'text/plain', body: { data: Buffer.from('Ok').toString('base64url') } } } });
    }
    throw new Error('Unexpected URL ' + url);
  });

  const res = await f.call({ action: 'reply_all', message_id: 'abcdef02', body_text: 'Ack' });
  assert.equal(res.ok, true);
  assert.match(savedRaw, /^Subject: Re: Already prefixed\r$/m);
  const htmlB64 = savedRaw.match(/Content-Type: text\/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)\r\n--alt-/)[1];
  const decodedHtml = Buffer.from(htmlB64, 'base64').toString('utf8');
  assert.doesNotMatch(decodedHtml, /cid:missing@orig/);
  assert.match(decodedHtml, /Fallback plain text/);
});

test('forward preserves all source attachments and forwarded headers without leaking threadId', async t => {
  const invoice = Buffer.from('invoice-bytes');
  const sourceMsg = {
    id: 'abcdef03',
    threadId: 'thread-99',
    payload: {
      mimeType: 'multipart/mixed',
      headers: [
        { name: 'From', value: 'Billing <billing@example.test>' },
        { name: 'To', value: 'me@example.test' },
        { name: 'Subject', value: 'Invoice #42' },
        { name: 'Date', value: 'Mon, 1 Dec 2026 08:00:00 +0800' },
      ],
      parts: [
        { mimeType: 'text/plain', body: { data: Buffer.from('Attached invoice.').toString('base64url') } },
        { partId: '2', filename: 'invoice.pdf', mimeType: 'application/pdf', body: { attachmentId: 'att-inv', size: invoice.length } },
      ],
    },
  };
  let createdBody = null;
  const f = workerFixture(t, (url, init) => {
    if (url.includes('/messages/abcdef03/attachments/att-inv')) return jsonResponse({ data: invoice.toString('base64url') });
    if (url.includes('/messages/abcdef03')) return jsonResponse(sourceMsg);
    if (url.endsWith('/drafts') && init.method === 'POST') {
      createdBody = JSON.parse(init.body);
      return jsonResponse({ id: 'draft-fwd' });
    }
    if (url.includes('/drafts/draft-fwd')) {
      return jsonResponse({ id: 'draft-fwd', message: { id: 'm3', payload: { headers: [{ name: 'To', value: 'finance@example.test' }], mimeType: 'text/plain', body: { data: Buffer.from('FYI').toString('base64url') } } } });
    }
    throw new Error('Unexpected URL ' + url);
  });

  const res = await f.call({ action: 'forward', message_id: 'abcdef03', to: ['finance@example.test'], body_text: 'FYI' });
  assert.equal(res.ok, true);
  assert.equal(createdBody.message.threadId, undefined);
  const raw = Buffer.from(createdBody.message.raw, 'base64url').toString('utf8');
  assert.match(raw, /^Subject: Fwd: Invoice #42\r$/m);
  assert.match(raw, /filename\*=UTF-8''invoice\.pdf/);
  assert.ok(raw.includes(invoice.toString('base64')));
});

test('local attachment_paths enforce workspace and symlink isolation before any HTTP call', async t => {
  const f = workerFixture(t, () => { throw new Error('must not touch Gmail'); });
  const outsideDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gmail-attach-out-')));
  t.after(() => fs.rmSync(outsideDir, { recursive: true, force: true }));
  const outsideFile = path.join(outsideDir, 'secret.txt');
  fs.writeFileSync(outsideFile, 'secret');
  await assert.rejects(f.call({ action: 'draft', to: 'a@example.test', subject: 'Hi', body_text: 'Hi', attachment_paths: ['../secret.txt'] }), /inside the current workspace/);
  await assert.rejects(f.call({ action: 'draft', to: 'a@example.test', subject: 'Hi', body_text: 'Hi', attachment_paths: [outsideFile] }), /inside the current workspace/);
  if (process.platform !== 'win32') {
    fs.symlinkSync(outsideFile, path.join(f.workdir, 'link.txt'));
    await assert.rejects(f.call({ action: 'draft', to: 'a@example.test', subject: 'Hi', body_text: 'Hi', attachment_paths: ['link.txt'] }), /escapes the current workspace/);
  }
  await assert.rejects(f.call({ action: 'draft', to: 'a@example.test', subject: 'Bad\r\nBcc: evil@example.test', body_text: 'Hi' }), /line breaks/);
  assert.equal(f.requests.length, 0);
});

test('transient GET rate limits retry with bounded backoff while long bans and writes never retry', async t => {
  const mailMime = require('../google-gmail/node/mailMime.cjs');
  const delays = [];
  t.mock.method(mailMime.retryTiming, 'sleep', async ms => { delays.push(ms); });

  let attempts = 0;
  const transient = workerFixture(t, () => {
    attempts++;
    if (attempts <= 2) {
      return new Response(JSON.stringify({
        error: {
          code: 403,
          message: 'User-rate limit exceeded.',
          errors: [{ domain: 'usageLimits', reason: 'userRateLimitExceeded', message: 'User-rate limit exceeded.' }],
        },
      }), { status: 403, headers: { 'Content-Type': 'application/json' } });
    }
    return jsonResponse({ labels: [{ id: 'INBOX', name: 'INBOX', type: 'system' }] });
  });
  const ok = await transient.call({ action: 'list_labels' });
  assert.equal(ok.ok, true);
  assert.equal(attempts, 3);
  assert.deepEqual(delays, [1000, 3000]);

  delays.length = 0;
  let banCalls = 0;
  const longBan = workerFixture(t, () => {
    banCalls++;
    return new Response(JSON.stringify({
      error: {
        code: 403,
        message: 'User-rate limit exceeded. SECRET_RAW_LEAK Retry after 2099-01-01T12:34:56.000Z',
        errors: [{ domain: 'usageLimits', reason: 'userRateLimitExceeded' }],
      },
    }), { status: 403, headers: { 'Content-Type': 'application/json' } });
  });
  const execBan = { started: false };
  let banErr;
  try { await longBan.ctx.handle({ method: 'gmail', params: { action: 'list_labels', locale: 'zh-CN' }, cindy: { secrets: { gmail_access_token: 'request-token' } } }, execBan); }
  catch (err) { banErr = err; }
  assert.ok(banErr);
  assert.equal(banCalls, 1, 'long cooldown ban must not be retried');
  assert.deepEqual(delays, []);
  const reported = longBan.ctx.rpcFailure(banErr, execBan, 'zh-CN');
  assert.equal(reported.ok, false);
  assert.equal(reported.execution, 'not_executed');
  assert.match(reported.message, /2099-01-01T12:34:56\.000Z/);
  assert.match(reported.message, /配额限制|频率/);
  assert.equal(reported.message.includes('SECRET_RAW_LEAK'), false);

  delays.length = 0;
  let writeCalls = 0;
  const write429 = workerFixture(t, () => {
    writeCalls++;
    return new Response(JSON.stringify({
      error: { code: 429, message: 'Too many requests', errors: [{ domain: 'usageLimits', reason: 'rateLimitExceeded' }] },
    }), { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '2' } });
  });
  const writeRes = await write429.call({ action: 'draft', to: 'a@example.test', subject: 'Hi', body_text: 'Hi', locale: 'en' });
  assert.equal(writeRes.ok, false);
  assert.equal(writeRes.execution, 'not_executed');
  assert.equal(writeCalls, 1, 'POST write must never retry on 429');
  assert.deepEqual(delays, []);
  assert.match(writeRes.message, /rate or quota limit/i);
});

test('search and list_drafts cap per-item fan-out concurrency at 4', async t => {
  let inFlight = 0;
  let maxInFlight = 0;
  const f = workerFixture(t, async url => {
    if (url.includes('/messages?')) {
      return jsonResponse({ messages: Array.from({ length: 10 }, (_, i) => ({ id: 'abcdef0' + i })) });
    }
    if (url.includes('/drafts?')) {
      return jsonResponse({ drafts: Array.from({ length: 10 }, (_, i) => ({ id: 'draft-' + i })) });
    }
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise(resolve => setImmediate(resolve));
    inFlight--;
    if (url.includes('/drafts/')) {
      return jsonResponse({ id: 'draft-x', message: { id: 'm1', payload: { headers: [] } } });
    }
    return jsonResponse({ id: 'abcdef01', payload: { headers: [] } });
  });

  const searched = await f.call({ action: 'search', query: 'in:inbox', max_results: 10 });
  assert.equal(searched.ok, true);
  assert.equal(searched.data.messages.length, 10);
  assert.ok(maxInFlight <= 4, `expected search concurrency <= 4, got ${maxInFlight}`);

  maxInFlight = 0;
  const drafts = await f.call({ action: 'list_drafts', max_results: 10 });
  assert.equal(drafts.ok, true);
  assert.equal(drafts.data.drafts.length, 10);
  assert.ok(maxInFlight <= 4, `expected list_drafts concurrency <= 4, got ${maxInFlight}`);
});

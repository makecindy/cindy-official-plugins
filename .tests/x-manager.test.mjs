import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { createHash, webcrypto } from 'node:crypto';

const src = fs.readFileSync(new URL('../x-manager/main.js', import.meta.url), 'utf8');
const video = process.env.TEST_MP4 ? fs.readFileSync(process.env.TEST_MP4) :
  Buffer.concat([Buffer.from('0000ftypisom'), Buffer.alloc(3361001, 137)]);
const hash = createHash('sha256').update(video).digest('hex');
const draft = { account: '@Studio', text: 'Watch this.\n\nhttps://example.test/game', attachments: [hash] };
function sandbox(options = {}) {
  let handler, kv = {}, seq = 0;
  const replies = new Map(), calls = [], parts = [];
  const accounts = [{ id: 'a', label: '@Personal', status: 'connected', isDefault: true },
    { id: 'b', label: '@Studio', status: 'connected', ...options.account }];
  const send = (data, status = 200) => ({ ok: true, status, body: JSON.stringify({ data }) });
  const cindy = {
    onHostMessage(fn) { handler = fn; },
    send(event) { if (event.type === 'tool-result') replies.set(event.callId, event); },
    request: async () => ({ ok: true, context: { locale: 'en' } }),
    host: { async call(service, name, args) {
      assert.equal(service, 'cindy_helper');
      assert.equal(name, 'storage_request');
      const { offset, ref } = args.request;
      assert.equal(ref, 'cindy-media://blobs/' + hash + '.mp4');
      const end = offset + 65536;
      const chunk = video.subarray(offset, end);
      return { content: [{ type: 'text', text: JSON.stringify({ ok: true, size: video.length,
        base64: chunk.toString('base64'), nextOffset: end < video.length ? end : null }) }] };
    } },
    async fetch(req) {
      calls.push(req);
      const path = req.url.split('/2/')[1];
      if (path === 'usage/credits') return send({ total_balance: 9.5 });
      if (path === 'users/me') return send({ username: options.user || 'Studio', id: '123' });
      if (path === 'media/upload/initialize') return send({ id: '222' });
      if (path === 'media/upload/222/append') {
        if (options.fail) return send({}, 403);
        const body = JSON.parse(req.body);
        assert.equal(body.segment_index, parts.length);
        assert.ok(req.body.length <= 5 * 1024 * 1024);
        parts.push(Buffer.from(body.media, 'base64'));
        return { ok: true, status: 204 };
      }
      if (path === 'media/upload/222/finalize') return send({ id: '222', processing_info: { state: 'pending', check_after_secs: 1 } });
      if (path === 'media/upload?command=STATUS&media_id=222') return send({ id: '222', processing_info: { state: options.processing || 'succeeded' } });
      if (path === 'tweets') return send({ id: '999' }, options.status || 201);
      assert.fail(path);
    },
  };
  const fetch = async (path, init) => {
    if (path === '/kv' && init?.method === 'PUT') kv = JSON.parse(init.body);
    return { ok: true, json: async () => structuredClone(path === '/kv' ? kv : path === '/oauth'
      ? [{ key: 'x_api_oauth', accounts, clientConfigured: true }] : []) };
  };
  vm.runInNewContext(src, { fetch, cindy, atob, btoa, TextEncoder, crypto: webcrypto, URL,
    setTimeout: fn => queueMicrotask(fn), setInterval, clearInterval });
  async function run(args, tool = 'x_post') {
    const callId = String(++seq);
    await handler({ type: 'tool-call', callId, args, tool });
    const event = replies.get(callId);
    assert.ok(event);
    return event.ok ? event.result : event;
  }
  const confirm = async (args = draft) => ({ ...args, publish: true, preview_id: (await run(args)).preview_id });
  return { run, calls, parts, confirm };
}
test('status is local by default and optional credits use the requested account', async () => {
  const { calls, run } = sandbox();
  assert.equal((await run({}, 'x_status')).posting_accounts[1].account, '@Studio');
  assert.equal(calls.length, 0);
  assert.equal((await run({ credits_for: 'studio' }, 'x_status')).x_credits.total_usd, 9.5);
  assert.equal(calls[0].authAccount, 'b');
});
test('preview and changed drafts cannot post, including a missing video or changed author', async () => {
  const { calls, run, confirm } = sandbox();
  const args = await confirm();
  assert.ok(args.preview_id);
  for (const edit of [{ attachments: [] }, { text: 'changed' }, { account: 'Personal' }, { reply_to_id: '45' }])
    assert.equal((await run({ ...args, ...edit })).errorCode, 'PREVIEW_MISMATCH');
  assert.equal((await run({ ...args, account: 'Other' })).errorCode, 'ACCOUNT_NOT_CONNECTED');
  assert.equal((await run({ ...args, attachments: [hash, hash] })).errorCode, 'POST_NOT_DISPATCHED');
  assert.equal(calls.length, 0);
});
test('exact MP4 and copy, every request pinned to secondary account, concurrent duplicate blocked', async () => {
  const { calls, parts, run, confirm } = sandbox();
  const args = await confirm();
  const results = await Promise.all([run(args), run(args)]);
  assert.ok(results.some(r => r.posted && r.tweet_id === '999'), JSON.stringify(results));
  assert.ok(results.some(r => r.errorCode === 'DUPLICATE_POST'));
  assert.ok(calls.every(r => r.authAccount === 'b'));
  assert.deepEqual(JSON.parse(calls.at(-1).body), { text: draft.text, media: { media_ids: ['222'] } });
  assert.deepEqual(Buffer.concat(parts), video);
  assert.equal((await run(args)).errorCode, 'DUPLICATE_POST');
  assert.equal(calls.filter(r => r.url.endsWith('/tweets')).length, 1);
  console.log('MP4 round trip bytes', video.length, 'segments', parts.length);
});
test('stale video grant, live identity mismatch, rejected chunk and failed processing stop before post', async () => {
  for (const config of [{ account: { scopeStale: true } }, { user: 'Personal' }, { fail: true }, { processing: 'failed' }]) {
    const { calls, run, confirm } = sandbox(config);
    const result = await run(await confirm());
    assert.equal(result.errorCode, config.account ? 'RECONNECT_FOR_MEDIA' : 'POST_NOT_DISPATCHED');
    assert.ok(!calls.some(r => r.url.endsWith('/tweets')));
    if (config.user) assert.equal(calls.length, 1);
  }
});
test('unknown reply outcome is not retried', async () => {
  const { calls, run, confirm } = sandbox({ status: 503 });
  const args = await confirm({ text: 'ok', account: 'studio', reply_to_id: '55' });
  assert.equal((await run(args)).errorCode, 'POST_DELIVERY_UNKNOWN');
  assert.equal((await run(args)).errorCode, 'DUPLICATE_POST');
  assert.deepEqual(JSON.parse(calls.at(-1).body).reply, { in_reply_to_tweet_id: '55' });
});

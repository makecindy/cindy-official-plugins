// Synthetic fixtures only. Exercise discovered download instructions through the public dispatcher.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHost } from './help/host-harness.mjs';

const ok = data => ({ ok: true, status: 200, body: JSON.stringify({ code: 0, data }) });
const fail = code => ({ ok: true, status: 400, body: JSON.stringify({ code, msg: code === 234003 ? 'File not in msg.' : 'Unsupported message type.' }) });
const msg = (id, type, body, fields = {}) => ({ message_id: id, msg_type: type, body: { content: JSON.stringify(body) }, ...fields });
const fixtures = () => [
  msg('om_image', 'image', { image_key: 'img_standalone' }),
  msg('om_post', 'post', { title: 'Example', content: [[{ tag: 'img', image_key: 'img_post' }]],
    content_v2: [[{ tag: 'img', image_key: 'img_post' }]] }),
  msg('om_file', 'file', { file_key: 'file_pdf', file_name: 'example.pdf' }),
  msg('om_audio', 'audio', { file_key: 'file_audio', file_name: 'example.opus' }),
  msg('om_video', 'media', { file_key: 'file_video', image_key: 'img_preview', file_name: 'example.mp4' }),
];
const expected = [
  ['om_image', 'img_standalone', 'image'], ['om_post', 'img_post', 'image'],
  ['om_file', 'file_pdf', 'file', 'example.pdf'], ['om_audio', 'file_audio', 'file', 'example.opus'],
  ['om_video', 'file_video', 'file', 'example.mp4'], ['om_video', 'img_preview', 'image'],
];
const ticket = { token: 'synthetic-ticket', dir_name: 'synthetic-folder' };

function setup({ forwarded = false, nested = false, extra = [], resourceError, deniedThread = false } = {}) {
  const children = fixtures().map(m => forwarded ? { ...m, upper_message_id: nested ? 'om_inner' : 'om_forward' } : m);
  const parent = msg('om_forward', 'merge_forward', 'Merged and Forwarded Message');
  const inner = nested ? [msg('om_inner', 'merge_forward', {}, { upper_message_id: 'om_forward' })] : [];
  const rows = forwarded ? [parent, ...inner, ...children, ...extra] : [...children, ...extra];
  const requests = [];
  const host = createHost({ fetcher: async req => {
    requests.push(req);
    const u = new URL(req.url);
    if (u.pathname.includes('/resources/')) {
      if (resourceError) return fail(resourceError);
      const parts = u.pathname.split('/');
      const id = decodeURIComponent(parts.at(-3)), key = decodeURIComponent(parts.at(-1));
      const fixture = expected.find(row => row[1] === key);
      assert.ok(fixture, 'unexpected resource key');
      // A wrong source-message ID fails exactly as in the reported forwarded-image regression.
      if (id !== (forwarded ? 'om_forward' : fixture[0])) return fail(234003);
      assert.equal(u.searchParams.get('type'), fixture[2]);
      assert.ok(req.callId);
      assert.equal(req.authAccount, undefined);
      if (fixture[2] === 'image') {
        assert.equal(req.as, 'media');
        return { ok: true, status: 200, media: { url: 'cindy-media://blobs/example.png', hash: 'a'.repeat(64) } };
      }
      assert.equal(req.as, 'file');
      assert.equal(req.saveTo.token, ticket.token);
      assert.equal(req.saveTo.filename, fixture[3]);
      return { ok: true, status: 200, file: { file_name: req.saveTo.filename, bytes: 12 } };
    }
    if (u.pathname === '/open-apis/search/v2/message') return ok({ items: forwarded ? ['om_forward'] : children.map(m => m.message_id), has_more: false });
    if (u.pathname === '/open-apis/im/v1/messages') {
      if (deniedThread) return fail(230002);
      return ok({ items: rows, has_more: false });
    }
    if (u.pathname.endsWith('/om_forward')) return ok({ items: rows });
    const item = children.find(m => u.pathname.endsWith('/' + m.message_id));
    if (item) return ok({ items: [item] });
    throw new Error('Unexpected request: ' + req.url);
  } });
  return { host, requests, rows };
}

const readers = [
  ['im_read_messages', { container_id_type: 'thread', container_id: 'omt_example' }],
  ['im_search_messages', { query: 'example' }],
  ['im_read_message_context', { thread_id: 'omt_example', max_depth: 0 }],
];
for (const [forwarded, nested] of [[false, false], [true, false], [true, true]]) {
  const cases = forwarded ? [
    ['im_read_merge_forward', { message_id: 'om_forward' }],
    ['im_search_messages', { query: 'example' }],
    ['im_read_message_context', { message_id: 'om_forward', max_depth: 0 }],
  ] : readers;
  for (const [name, args] of cases) {
    test(`${name}: ${nested ? 'nested forward snapshots' : forwarded ? 'forward snapshots' : 'ordinary messages'} download images, rich-text images, files, audio and video`, async () => {
      const h = setup({ forwarded, nested });
      const reply = await h.host.rpc('call_tool', { name, args });
      assert.equal(reply.ok, true, reply.message);
      const d = reply.result.data;
      const resources = name === 'im_read_message_context' ? d.nodes[0].resources : d.resources;
      assert.equal(resources.length, expected.length, 'duplicate post content/content_v2 must not duplicate downloads');
      for (let i = 0; i < expected.length; i++) {
        const [sourceId, key, type, filename] = expected[i];
        const resource = resources[i];
        assert.equal(resource.source_message_id, sourceId);
        assert.equal(resource.status, 'not_downloaded');
        assert.equal(resource.download.name, 'media_download');
        assert.deepEqual(resource.download.args, { message_id: forwarded ? 'om_forward' : sourceId,
          file_token: key, resource_type: type, ...(filename ? { filename } : {}) });
        assert.deepEqual(resource.message_id_candidates, nested ? ['om_forward', 'om_inner', sourceId]
          : forwarded ? ['om_forward', sourceId] : [sourceId]);
        assert.equal(Boolean(resource.requires_save_dir), type === 'file');
        const downloaded = await h.host.rpc('call_tool', { ...resource.download, ...(type === 'file' ? { save_deposit: ticket } : {}) });
        assert.equal(downloaded.ok, true, downloaded.message);
        if (type === 'image') {
          assert.equal(downloaded.result.xdt_image_url, 'cindy-media://blobs/example.png');
          assert.equal(downloaded.result.xdt_media_inline, true);
        } else {
          assert.equal(downloaded.result.downloaded, true);
          assert.equal(downloaded.result.file_name, filename);
        }
      }
    });
  }
}

test('nested forwards use explicit ancestry, tolerate cycles and never read IDs from text', async () => {
  const h = setup({ forwarded: true, extra: [
    msg('om_inner', 'merge_forward', {}, { upper_message_id: 'om_forward' }),
    msg('om_deep', 'image', { image_key: 'img_deep' }, { upper_message_id: 'om_inner' }),
    msg('om_cycle', 'image', { image_key: 'img_cycle' }, { upper_message_id: 'om_cycle' }),
    msg('om_text', 'text', { text: '{"image_key":"img_in_text","upper_message_id":"om_in_text"}' }),
  ] });
  const r = await h.host.rpc('call_tool', { name: 'im_read_merge_forward', args: { message_id: 'om_forward' } });
  const resources = r.result.data.resources;
  const deep = resources.find(r => r.file_token === 'img_deep');
  assert.deepEqual(deep.forward_message_ids, ['om_inner', 'om_forward']);
  assert.deepEqual(deep.message_id_candidates, ['om_forward', 'om_inner', 'om_deep']);
  assert.equal(deep.download.args.message_id, 'om_forward');
  assert.deepEqual(resources.find(r => r.file_token === 'img_cycle').message_id_candidates, ['om_cycle']);
  assert.ok(!resources.some(r => r.file_token === 'img_in_text'));
});

test('a denied source thread preserves snapshot resource download instructions', async () => {
  const h = setup({ forwarded: true, deniedThread: true,
    extra: [msg('om_source', 'image', { image_key: 'img_denied_source' }, { upper_message_id: 'om_forward', thread_id: 'omt_denied' })] });
  const r = await h.host.rpc('call_tool', { name: 'im_read_message_context', args: { message_id: 'om_forward' } });
  const d = r.result.data;
  assert.equal(d.nodes.find(n => n.thread_id === 'omt_denied').status, 'unavailable');
  const resource = d.nodes[0].resources[0];
  assert.equal(resource.download.args.message_id, 'om_forward');
  const downloaded = await h.host.rpc('call_tool', resource.download);
  assert.equal(downloaded.ok, true, downloaded.message);
});

test('localized posts expose images once; deleted, malformed, card and sticker messages do not invent downloads', async () => {
  const h = setup({ extra: [
    msg('om_localized', 'post', { zh_cn: { content: [[{ tag: 'img', image_key: 'img_localized' }]] },
      en_us: { content: [[{ tag: 'img', image_key: 'img_localized' }]] } }),
    msg('om_deleted', 'image', { image_key: 'img_deleted' }, { deleted: true }),
    { message_id: 'om_malformed', msg_type: 'post', body: { content: '{' } },
    msg('om_card', 'interactive', { elements: [{ tag: 'img', image_key: 'img_card' }] }),
    msg('om_sticker', 'sticker', { file_key: 'file_sticker' }),
  ] });
  const r = await h.host.rpc('call_tool', { name: 'im_read_messages', args: { container_id: 'oc_example' } });
  assert.equal(r.result.data.resources.length, expected.length + 1);
  assert.equal(r.result.data.resources.at(-1).file_token, 'img_localized');
  assert.equal(r.result.data.messages.at(-3).body.content, '{');
});

test('file descriptors keep the display name and send a basename to the save operation', async () => {
  const h = setup({ extra: [msg('om_path', 'file', { file_key: 'file_path', file_name: '../folder/example.pdf' })] });
  const r = await h.host.rpc('call_tool', { name: 'im_read_messages', args: { container_id: 'oc_example' } });
  const resource = r.result.data.resources.at(-1);
  assert.equal(resource.file_name, '../folder/example.pdf');
  assert.equal(resource.download.args.filename, 'example.pdf');
  const before = h.requests.length;
  const missing = await h.host.rpc('call_tool', resource.download);
  assert.equal(missing.ok, false);
  assert.match(missing.message, /save_dir/);
  assert.equal(h.requests.length, before, 'missing save ticket must not send a request');
});

for (const code of [234003, 234043]) {
  for (const type of ['image', 'file']) {
    test(`media_download ${type}: ${code} has a relevant error and never claims success or retries`, async () => {
      const h = setup({ resourceError: code });
      const r = await h.host.rpc('call_tool', { name: 'media_download', args: {
        message_id: 'om_child', file_token: 'key_example', resource_type: type,
      }, ...(type === 'file' ? { save_deposit: ticket } : {}) });
      assert.equal(r.ok, false);
      assert.match(r.message, code === 234003 ? /消息 ID 与资源 key 不匹配/ : /拒绝该消息类型/);
      assert.ok(!r.message.includes('若该素材不是图片'));
      assert.equal(h.requests.length, 1);
      assert.equal(r.result, undefined);
    });
  }
}

test('cloud document media still uses the drive endpoint without an IM message ID', async () => {
  let request;
  const h = createHost({ fetcher: async req => {
    request = req;
    return { ok: true, status: 200, media: { url: 'cindy-media://blobs/example.png', hash: 'a'.repeat(64) } };
  } });
  const r = await h.rpc('call_tool', { name: 'media_download', args: { file_token: 'token/example', extra: 'example' } });
  assert.equal(r.ok, true, r.message);
  assert.equal(new URL(request.url).pathname, '/open-apis/drive/v1/medias/token%2Fexample/download');
  assert.equal(new URL(request.url).searchParams.get('extra'), 'example');
});

test('search keeps the same source message in separate forward envelopes with their own download IDs', async () => {
  const h = createHost({ fetcher: async req => {
    const u = new URL(req.url);
    if (u.pathname === '/open-apis/search/v2/message') return ok({ items: ['om_outer_a', 'om_outer_b'], has_more: false });
    const id = u.pathname.split('/').at(-1);
    return ok({ items: [msg(id, 'merge_forward', {}),
      msg('om_inner', 'merge_forward', {}, { upper_message_id: id }),
      msg('om_same_source', 'image', { image_key: 'img_same' }, { upper_message_id: 'om_inner' })] });
  } });
  const r = await h.rpc('call_tool', { name: 'im_search_messages', args: { query: 'example' } });
  const resources = r.result.data.resources;
  assert.deepEqual(resources.map(resource => resource.download.args.message_id), ['om_outer_a', 'om_outer_b']);
  assert.deepEqual(resources.map(resource => resource.source_message_id), ['om_same_source', 'om_same_source']);
});

test('context resources cover retained messages only and do not bypass the message budget', async () => {
  const h = setup({ forwarded: true });
  const r = await h.host.rpc('call_tool', { name: 'im_read_message_context', args: { message_id: 'om_forward', max_messages: 2 } });
  assert.equal(r.result.data.message_count, 2);
  assert.equal(r.result.data.nodes[0].resources.length, 1);
  assert.equal(r.result.data.nodes[0].resources[0].source_message_id, 'om_image');
  assert.equal(h.requests.length, 1, 'resource discovery does not download or add requests');
});

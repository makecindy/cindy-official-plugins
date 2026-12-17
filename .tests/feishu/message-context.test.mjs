// Synthetic messages only. Exercise the public tool dispatcher and assembled entry.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHost } from './help/host-harness.mjs';

const ok = data => ({ ok: true, status: 200, body: JSON.stringify({ code: 0, data }) });
const msg = (id, fields = {}) => ({ message_id: id, msg_type: 'text', body: { content: '{"text":"示例"}' }, ...fields });
function harness(route = () => undefined) {
  const requests = [];
  const host = createHost({ fetcher: async request => {
    requests.push(request);
    return route(request) ?? ok({ items: [], has_more: false });
  } });
  return { requests, host, call: (name, args) => host.rpc('call_tool', { name, args }) };
}
async function context(h, args) {
  const r = await h.call('im_read_message_context', args);
  assert.equal(r.ok, true, r.message);
  return r.result.data;
}

test('message context is discoverable as a read-only IM operation', async () => {
  const h = harness();
  const r = await h.host.rpc('list_tools', { category: 'im' });
  const op = r.result.recommended.find(op => op.name === 'im_read_message_context');
  assert.ok(op);
  assert.deepEqual(op.rules, ['read']);
  assert.equal(op.write, undefined);
});

test('a merge-forward resolves its own thread rather than a child source thread', async () => {
  const h = harness(req => ok({ items: new URL(req.url).pathname.endsWith('/om_forward') ? [
    msg('om_forward', { msg_type: 'merge_forward', thread_id: 'omt_outer' }),
    msg('om_child', { thread_id: 'omt_inner', upper_message_id: 'om_forward' }),
  ] : [], has_more: false }));
  const r = await h.call('im_read_messages', { container_id_type: 'thread', message_id: 'om_forward' });
  assert.equal(r.ok, true, r.message);
  assert.equal(r.result.data.thread_id, 'omt_outer');
  assert.equal(new URL(h.requests.at(-1).url).searchParams.get('container_id'), 'omt_outer');
});

test('reply → missing root → forward snapshot survives a denied source thread', async () => {
  const reply = msg('om_reply', { root_id: 'om_forward', parent_id: 'om_forward', thread_id: 'omt_outer' });
  const forward = msg('om_forward', { msg_type: 'merge_forward', thread_id: 'omt_outer' });
  const child = msg('om_child', { thread_id: 'omt_inner', upper_message_id: 'om_forward', msg_type: 'post', body: { content: '{"image_key":"img_example"}' } });
  const h = harness(req => {
    const u = new URL(req.url);
    if (u.pathname.endsWith('/om_reply')) return ok({ items: [reply] });
    if (u.pathname.endsWith('/om_forward')) return ok({ items: [forward, child] });
    if (u.searchParams.get('container_id') === 'omt_inner') return { ok: true, status: 400,
      body: JSON.stringify({ code: 230002, msg: 'Bot/User can NOT be out of the chat.' }) };
    return ok({ items: [reply], has_more: false });
  });
  const d = await context(h, { message_id: 'om_reply' });
  assert.equal(d.complete, false);
  const n = d.nodes.find(n => n.key === 'message:om_forward');
  assert.equal(n.forwarded_source, 'forward_snapshot');
  assert.deepEqual(n.forwarded_messages, [child]);
  const denied = d.nodes.find(n => n.key === 'thread:omt_inner');
  assert.equal(denied.status, 'unavailable');
  assert.equal(denied.source, 'source_thread');
  assert.match(denied.error, /230002/);
  assert.ok(h.requests.every(req => !req.method || req.method === 'GET'));
  assert.ok(h.requests.every(req => new URL(req.url).hostname === 'open.feishu.cn' && req.callId && !req.authAccount));
});

test('ordinary threads page in order, deduplicate page overlap and recover the root', async () => {
  const root = msg('om_root', { thread_id: 'omt_a', create_time: '1' });
  const reply = msg('om_reply', { root_id: 'om_root', parent_id: 'om_root', thread_id: 'omt_a', create_time: '2' });
  const last = msg('om_last', { root_id: 'om_root', parent_id: 'om_reply', thread_id: 'omt_a', create_time: '3',
    msg_type: 'file', body: { content: '{"file_key":"file_example","file_name":"example.txt"}' } });
  const h = harness(req => {
    const u = new URL(req.url);
    assert.equal(u.searchParams.get('card_msg_content_type'), 'user_card_content');
    if (u.pathname.endsWith('/om_root')) return ok({ items: [root] });
    if (u.pathname.endsWith('/om_reply')) return ok({ items: [reply] });
    assert.equal(u.searchParams.get('sort_type'), 'ByCreateTimeAsc');
    return ok(u.searchParams.has('page_token') ? { items: [reply, last], has_more: false }
      : { items: [reply], has_more: true, page_token: 'page2' });
  });
  const d = await context(h, { thread_id: 'omt_a' });
  assert.equal(d.complete, true);
  assert.deepEqual(d.nodes[0].messages, [reply, last]);
  assert.deepEqual(d.nodes[0].root_message_ids, ['om_root']);
  assert.equal(d.nodes[0].pages_read, 2);
  assert.deepEqual(d.nodes.find(n => n.key === 'message:om_root').messages, [root]);
  assert.equal(d.message_requests, 4);
});

test('nested forwards and cycles fetch a target once and preserve snapshot/live versions', async () => {
  const outer = msg('om_outer', { msg_type: 'merge_forward' });
  const inner = msg('om_inner', { msg_type: 'merge_forward', upper_message_id: 'om_outer' });
  const snapshot = msg('om_snapshot', { upper_message_id: 'om_inner', thread_id: 'omt_inner' });
  const live = { ...snapshot, body: { content: '{"text":"live source version"}' } };
  const h = harness(req => {
    const u = new URL(req.url);
    if (u.pathname.endsWith('/om_outer')) return ok({ items: [outer, inner] });
    if (u.pathname.endsWith('/om_inner')) return ok({ items: [inner, snapshot, { ...outer, upper_message_id: 'om_inner' }] });
    return ok({ items: [live], has_more: false });
  });
  const d = await context(h, { message_id: 'om_outer' });
  assert.equal(d.complete, true);
  assert.equal(d.message_requests, 3);
  const innerNode = d.nodes.find(n => n.key === 'message:om_inner');
  assert.equal(innerNode.source, 'forward_snapshot');
  assert.deepEqual(innerNode.forwarded_messages[0], snapshot);
  assert.deepEqual(d.nodes.find(n => n.key === 'thread:omt_inner').messages[0], live);
  assert.ok(d.references.some(e => e.from === 'message:om_inner' && e.to === 'message:om_outer'));
});

test('multiple source threads have independent tokens and a stable page size', async () => {
  const h = harness(req => {
    const u = new URL(req.url);
    if (u.pathname.endsWith('/om_forward')) return ok({ items: [msg('om_forward', { msg_type: 'merge_forward' }),
      msg('om_a', { thread_id: 'omt_a', upper_message_id: 'om_forward' }), msg('om_b', { thread_id: 'omt_b', upper_message_id: 'om_forward' })] });
    const id = u.searchParams.get('container_id');
    const token = u.searchParams.get('page_token');
    if (id === 'omt_b') assert.equal(token, null);
    if (id === 'omt_a') assert.equal(u.searchParams.get('page_size'), '5');
    return ok({ items: [msg(id === 'omt_a' ? 'om_a' : 'om_b')], has_more: id === 'omt_a' && !token,
      ...(id === 'omt_a' && !token ? { page_token: 'only_a' } : {}) });
  });
  const d = await context(h, { message_id: 'om_forward', max_messages: 8 });
  assert.equal(d.complete, true);
  assert.deepEqual(d.nodes.filter(n => n.kind === 'thread').map(n => n.pages_read), [2, 1]);
});

for (const [reason, limits] of [['max_depth', { max_depth: 0 }], ['max_messages', { max_messages: 1 }], ['max_requests', { max_requests: 1 }]]) {
  test(`${reason} stops traversal and exposes the unread root`, async () => {
    const h = harness(() => ok({ items: [msg('om_reply', { root_id: 'om_root' })] }));
    const d = await context(h, { message_id: 'om_reply', ...limits });
    assert.equal(d.complete, false);
    const root = d.nodes.find(n => n.key === 'message:om_root');
    assert.equal(root.status, 'not_read');
    assert.equal(root.reason, reason);
    assert.deepEqual(root.read.args, { message_id: 'om_root' });
    assert.equal(d.message_requests, 1);
  });
}

test('an oversized forward is limited without reordering its retained snapshot', async () => {
  const h = harness(() => ok({ items: [msg('om_forward', { msg_type: 'merge_forward' }),
    ...Array.from({ length: 5 }, (_, i) => msg('om_child' + i, { upper_message_id: 'om_forward' }))] }));
  const d = await context(h, { message_id: 'om_forward', max_messages: 3 });
  assert.equal(d.message_count, 3);
  assert.equal(d.nodes[0].status, 'partial');
  assert.equal(d.nodes[0].reason, 'max_messages');
  assert.deepEqual(d.nodes[0].forwarded_messages.map(m => m.message_id), ['om_child0', 'om_child1']);
});

for (const reason of ['repeated_page_token', 'missing_page_token', 'max_pages']) {
  test(`pagination ${reason} retains results and only offers a safe continuation`, async () => {
    let pages = 0;
    const h = harness(req => {
      if (new URL(req.url).pathname.endsWith('/om_root')) return ok({ items: [msg('om_root')] });
      pages++;
      return ok({ items: [msg('om_reply', { root_id: 'om_root' })], has_more: true,
        ...(reason === 'missing_page_token' ? {} : { page_token: 'same' }) });
    });
    const d = await context(h, { thread_id: 'omt_a', max_pages: reason === 'max_pages' ? 1 : 3 });
    assert.equal(d.nodes[0].status, 'partial');
    assert.equal(d.nodes[0].reason, reason);
    assert.equal(d.nodes[0].messages.length, 1);
    assert.equal(pages, reason === 'repeated_page_token' ? 2 : 1);
    if (reason === 'max_pages') assert.equal(d.nodes[0].continuation.args.page_token, 'same');
    else assert.equal(d.nodes[0].continuation, undefined);
  });
}

test('a mid-page message limit replays that page instead of skipping unread rows', async () => {
  const h = harness(() => ok({ items: [msg('om_a'), msg('om_b')], has_more: true, page_token: 'after_page' }));
  const d = await context(h, { thread_id: 'omt_a', max_messages: 1 });
  assert.equal(d.nodes[0].reason, 'max_messages');
  assert.equal(d.nodes[0].continuation.args.page_token, undefined);
  assert.equal(d.nodes[0].continuation.args.page_size, 1);
});

for (const shape of ['deleted', 'empty', 'mismatch', 'invalid', 'empty_forward', 'truncated', 'no_code', 'throw']) {
  test(`a ${shape} message response never reports complete context`, async () => {
    const rows = shape === 'deleted' ? [msg('om_a', { deleted: true, root_id: 'om_must_not_read' })]
      : shape === 'empty' ? [] : shape === 'mismatch' ? [msg('om_other')]
      : shape === 'empty_forward' ? [msg('om_a', { msg_type: 'merge_forward' })] : undefined;
    const h = harness(() => {
      if (shape === 'throw') throw new Error('transport disconnected');
      if (shape === 'truncated') return { ...ok({ items: [msg('om_a')] }), truncated: true };
      if (shape === 'no_code') return { ok: true, status: 200, body: JSON.stringify({ data: { items: [msg('om_a')] } }) };
      return ok(rows ? { items: rows } : {});
    });
    const d = await context(h, { message_id: 'om_a' });
    assert.equal(d.complete, false);
    assert.equal(d.nodes[0].status, shape === 'deleted' || shape === 'empty_forward' ? 'partial' : 'unavailable');
    assert.equal(d.message_requests, 1);
  });
}

test('a later network failure preserves the earlier thread page and continuation', async () => {
  const reply = msg('om_reply', { root_id: 'om_root' });
  const h = harness(req => {
    const u = new URL(req.url);
    if (u.pathname.endsWith('/om_root')) return ok({ items: [msg('om_root')] });
    if (u.searchParams.get('page_token')) return { ok: false, message: 'network unavailable' };
    return ok({ items: [reply], has_more: true, page_token: 'next' });
  });
  const d = await context(h, { thread_id: 'omt_a' });
  assert.equal(d.nodes[0].status, 'partial');
  assert.deepEqual(d.nodes[0].messages, [reply]);
  assert.equal(d.nodes[0].continuation.args.page_token, 'next');
});

test('an empty thread explicitly says its root was not discovered', async () => {
  const d = await context(harness(() => ok({ items: [], has_more: false })), { thread_id: 'omt_empty' });
  assert.equal(d.nodes[0].status, 'partial');
  assert.equal(d.nodes[0].root_status, 'not_discovered');
});

test('legacy readers expose context references and label forwarded snapshots', async () => {
  const forward = msg('om_a', { msg_type: 'merge_forward', thread_id: 'omt_outer' });
  const child = msg('om_child', { upper_message_id: 'om_a', thread_id: 'omt_inner', root_id: 'om_source' });
  const h = harness(req => new URL(req.url).pathname === '/open-apis/search/v2/message'
    ? ok({ items: ['om_a'], has_more: false }) : ok({ items: [forward, child], has_more: false }));
  for (const [name, args] of [
    ['im_read_messages', { container_id_type: 'thread', container_id: 'omt_outer' }],
    ['im_read_merge_forward', { message_id: 'om_a' }], ['im_search_messages', { query: 'example' }],
  ]) {
    const r = await h.call(name, args);
    assert.equal(r.ok, true, r.message);
    const d = r.result.data;
    assert.ok(d.context_references.some(ref => ref.id === 'omt_inner'));
    if (name === 'im_read_merge_forward') assert.equal(d.sub_messages_source, 'forward_snapshot');
    if (name === 'im_search_messages') assert.equal(d.messages[0].sub_messages_source, 'forward_snapshot');
  }
});

test('a forward without its own thread never borrows the child thread ID', async () => {
  const h = harness(() => ok({ items: [msg('om_forward', { msg_type: 'merge_forward' }),
    msg('om_child', { thread_id: 'omt_inner', upper_message_id: 'om_forward' })] }));
  const r = await h.call('im_read_messages', { container_id_type: 'thread', message_id: 'om_forward' });
  assert.equal(r.ok, false);
  assert.match(r.message, /im_read_merge_forward/);
  assert.equal(h.requests.length, 1);
});

test('context retains card text and resolves sender names through the existing path', async () => {
  const card = msg('om_card', { msg_type: 'interactive', sender: { id: 'ou_example', id_type: 'open_id' },
    body: { content: '{"schema":"2.0","body":{"elements":[{"tag":"markdown","content":"Card example"}]}}' } });
  const h = harness(req => new URL(req.url).pathname.includes('/contact/v3/users/batch')
    ? ok({ items: [{ open_id: 'ou_example', name: 'Example sender' }] }) : ok({ items: [card] }));
  const d = await context(h, { message_id: 'om_card' });
  assert.equal(d.complete, true);
  assert.equal(d.nodes[0].messages[0].card_text, 'Card example');
  assert.equal(d.nodes[0].messages[0].sender.sender_name, 'Example sender');
  assert.deepEqual(d.user_map, { ou_example: 'Example sender' });
});

for (const args of [{ message_id: 'om_a', thread_id: 'omt_a' }, { message_id: 'bad' },
  { thread_id: 'omt_a', max_depth: 5 }, { thread_id: 'omt_a', max_messages: -1 },
  { thread_id: 'omt_a', max_pages: 1.5 }, { thread_id: 'omt_a', max_requests: '1' }]) {
  test(`invalid args are rejected before network access: ${JSON.stringify(args)}`, async () => {
    const h = harness();
    const r = await h.call('im_read_message_context', args);
    assert.equal(r.ok, false);
    assert.equal(h.requests.length, 0);
  });
}

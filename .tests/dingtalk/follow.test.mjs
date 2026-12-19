import assert from 'node:assert/strict';
import test from 'node:test';
import { nodeData, nodeFailure, nodeTool, openRuntime, profile } from './harness.mjs';

// A worker double: subscriptions, the event stream and the profile lookup.
function followRuntime(overrides = {}) {
  const queue = [];
  const app = openRuntime({
    kv: { authMode: 'personal', clientId: 'dingpersonalapp' },
    node(request) {
      switch (request.method) {
        case 'event/subscribe': return overrides.subscribe?.(request) ?? nodeData({ subId: 'sub-' + request.params.target });
        case 'event/cancel': return nodeData({ cancelled: true });
        case 'stream/start': return { ok: true, result: { ok: true, status: 'connected' } };
        case 'stream/stop': return { ok: true, result: { ok: true, status: 'idle' } };
        case 'stream/poll': return { ok: true, result: { ok: true, status: 'connected', errorCode: null, messages: queue.splice(0), more: false } };
        case 'access/status': return nodeData({ reason: 'user_not_allowed', errorCode: '', applied: false, userScope: 'specified' });
        case 'mcp/call': return nodeTool(profile);
        default: throw new Error(request.method);
      }
    },
    ...overrides.runtime,
  });
  app.queue = queue;
  return app;
}
const message = (fields) => ({
  eventId: 'evt-' + fields.messageId, eventKey: 'user_im_message_receive_group', subId: '', chatType: 'group', msgType: 'text',
  senderName: 'Peer', senderId: 'open-peer', text: 'Fixed in build 42', occurredAt: 1700000000000, receivedAt: Date.now() + 1000, ...fields,
});

test('follow_card subscribes to one group, schedules the wake-up and publishes received messages', async () => {
  const app = followRuntime();
  const started = await app.session('follow_card', { chat_id: 'cid-group', target_name: 'Release group', goal: 'Wait for the export fix' }, undefined, 'card-call');
  assert.deepEqual([started.stage, started.stream_status, started.max_turns, started.duration_hours], ['active', 'connected', 5, 72]);
  const subscribe = app.nodeRequests.find(({ method }) => method === 'event/subscribe').params;
  assert.deepEqual([subscribe.clientId, subscribe.kind, subscribe.target, subscribe.name], ['dingpersonalapp', 'group', 'cid-group', 'Cindy · Release group']);
  assert.ok(subscribe.expiresAt > Date.now() + 71 * 3600 * 1000);
  assert.equal(subscribe.idempotencyKey, started.card_id + ':' + subscribe.expiresAt);
  const create = app.hostCalls.find(({ tool }) => tool === 'schedule_create');
  assert.equal(create.server, 'cindy_scheduler');
  assert.equal(create.args.targetSessionId, 'task-example');
  assert.equal(create.args.webhookTrigger.maxRuns, 5);
  assert.deepEqual(create.args.webhookTrigger.source.sources, [{
    plugin: 'dingtalk', events: ['im.message.received'], filters: [{ field: 'chat_id', operator: 'equals', value: 'cid-group' }],
  }]);
  assert.match(create.args.prompt, /follow_read_replies/);
  const card = app.messages.find((entry) => entry.type === 'card-update' && entry.callId === 'card-call');
  assert.match(card.html, /dflw:pause/);

  app.queue.push(message({ messageId: 'msg-1', chatId: 'cid-group', subId: 'sub-cid-group' }), message({ messageId: 'msg-2', chatId: 'cid-other', subId: 'sub-other' }));
  const replies = await app.session('follow_read_replies', { card_id: started.card_id });
  assert.deepEqual(replies.replies.map(({ message_id, text, from_self }) => [message_id, text, from_self]), [['msg-1', 'Fixed in build 42', false]]);
  const published = app.routines.filter(({ action }) => action === 'publish');
  assert.equal(published.length, 1);
  assert.deepEqual(published[0].event.data, {
    chat_id: 'cid-group', message_id: 'msg-1', sender_id: 'open-peer', sender_name: 'Peer', chat_type: 'group', from_self: false, msg_type: 'text',
  });
  assert.equal(published[0].event.id, 'dingtalk-im:msg-1');
  assert.equal(published[0].event.type, 'im.message.received');
  assert.equal((await app.session('follow_read_replies', { chat_id: 'cid-group' })).count, 1);

  const settings = await app.session('follow_settings');
  assert.deepEqual(settings.cards.map(({ card_id, stage }) => [card_id, stage]), [[started.card_id, 'active']]);
  const done = await app.session('follow_card', { card_id: started.card_id, finish: true, status_note: 'Fixed' });
  assert.equal(done.stage, 'done');
  const deleted = app.hostCalls.filter(({ tool }) => tool === 'schedule_delete').map(({ args }) => args.id);
  assert.equal(deleted.length, 1);
  assert.match(deleted[0], /^sched-\d+$/);
  assert.deepEqual(app.nodeRequests.filter(({ method }) => method === 'event/cancel').map(({ params }) => params), [{ clientId: 'dingpersonalapp', subId: 'sub-cid-group' }]);
  assert.equal(app.nodeRequests.at(-1).method, 'stream/stop');
});

test('one-to-one follow-ups filter by the other person and pause when the user replies in person', async () => {
  const app = followRuntime();
  const started = await app.session('follow_card', { user_open_id: 'open-peer', goal: 'Wait for approval', pause_on_self_reply: true, max_turns: 3 });
  const subscribe = app.nodeRequests.find(({ method }) => method === 'event/subscribe').params;
  assert.deepEqual([subscribe.kind, subscribe.target], ['single', 'open-peer']);
  const create = app.hostCalls.find(({ tool }) => tool === 'schedule_create');
  assert.deepEqual(create.args.webhookTrigger.source.sources[0].filters, [
    { field: 'sender_id', operator: 'equals', value: 'open-peer' },
    { field: 'chat_type', operator: 'equals', value: 'single' },
    { field: 'from_self', operator: 'not-equals', value: 'true' },
  ]);
  assert.equal(create.args.webhookTrigger.maxRuns, 3);
  app.queue.push(message({ messageId: 'msg-self', chatId: 'cid-o2o', subId: 'sub-open-peer', senderId: 'open-self', chatType: 'single' }));
  await app.session('follow_read_replies', { card_id: started.card_id });
  assert.equal((await app.session('follow_settings')).cards[0].stage, 'paused');
  assert.equal(app.routines.filter(({ action }) => action === 'publish').length, 0);
});

test('every follow-up the published message wakes has that message stored', async () => {
  let subscriptions = 0;
  const app = followRuntime({ subscribe: () => nodeData({ subId: 'sub-' + (++subscriptions) }) });
  const first = await app.session('follow_card', { chat_id: 'cid-group', goal: 'Wait for the fix' });
  const second = await app.session('follow_card', { chat_id: 'cid-group', goal: 'Wait for the release note' });
  const peer = await app.session('follow_card', { user_open_id: 'open-peer', goal: 'Wait for approval' });
  // DingTalk delivers the group message once, tagged with the first card's subscription.
  app.queue.push(message({ messageId: 'msg-shared', chatId: 'cid-group', subId: 'sub-1', senderId: 'open-peer' }));
  const ids = async (card) => (await app.session('follow_read_replies', { card_id: card.card_id })).replies.map(({ message_id }) => message_id);
  assert.deepEqual(await ids(first), ['msg-shared']);
  assert.deepEqual(await ids(second), ['msg-shared']);
  assert.deepEqual(await ids(peer), []);
  const published = app.routines.filter(({ action }) => action === 'publish');
  assert.equal(published.length, 1);
  const filters = app.hostCalls.filter(({ tool }) => tool === 'schedule_create').map(({ args }) => args.webhookTrigger.source.sources[0].filters);
  const wakes = (rules, data) => rules.every(({ field, operator, value }) => (String(data[field]) === value) === (operator === 'equals'));
  assert.deepEqual(filters.map((rules) => wakes(rules, published[0].event.data)), [true, true, false]);
});

test('follow_card validates its target and reports subscription refusals with CLI access guidance', async () => {
  const app = followRuntime({ subscribe: () => nodeFailure('DINGTALK_AUTH_FAILED', false, { status: 403 }) });
  assert.equal((await app.session('follow_card', { chat_id: 'cid', user_open_id: 'open-peer', goal: 'x' })).errorCode, 'INVALID_ARGUMENT');
  assert.equal((await app.session('follow_card', { goal: 'x' })).errorCode, 'INVALID_ARGUMENT');
  const refused = await app.session('follow_card', { chat_id: 'cid-group', goal: 'Wait for the export fix' });
  assert.deepEqual([refused.stage, refused.errorCode, refused.outcome], ['pending', 'FOLLOW_SUBSCRIBE_FAILED', 'not_executed']);
  assert.match(refused.message, /指定成员/);
  assert.equal(refused.access.reason, 'user_not_allowed');
  assert.ok(!app.hostCalls.some(({ tool }) => tool === 'schedule_create'));
  assert.equal(app.nodeRequests.at(-1).method, 'stream/stop');
});

test('a failed schedule cancels the new subscription, and a host without maxRuns gets a fallback trigger', async () => {
  const failing = followRuntime({ runtime: { onHostCall: (_server, tool) => (tool === 'schedule_create' ? { isError: true, content: [{ type: 'text', text: 'boom' }] } : undefined) } });
  const failed = await failing.session('follow_card', { chat_id: 'cid-group', goal: 'Wait' });
  assert.deepEqual([failed.stage, failed.errorCode], ['pending', 'FOLLOW_SCHEDULE_FAILED']);
  assert.deepEqual(failing.nodeRequests.filter(({ method }) => method === 'event/cancel').map(({ params }) => params.subId), ['sub-cid-group']);

  let attempts = 0;
  const legacy = followRuntime({
    runtime: {
      onHostCall: (_server, tool, args) => {
        if (tool !== 'schedule_create') return undefined;
        attempts++;
        if (args.webhookTrigger.maxRuns) return { isError: true, content: [{ type: 'text', text: 'webhookTrigger: unknown property maxRuns' }] };
        return { content: [{ type: 'text', text: JSON.stringify({ ok: true, data: { id: 'sched-legacy' } }) }] };
      },
    },
  });
  const started = await legacy.session('follow_card', { chat_id: 'cid-group', goal: 'Wait', max_turns: 1 });
  assert.deepEqual([started.stage, attempts], ['active', 2]);
  legacy.queue.push(message({ messageId: 'msg-1', chatId: 'cid-group' }));
  await legacy.session('follow_read_replies', { card_id: started.card_id });
  assert.equal((await legacy.session('follow_settings')).cards[0].stage, 'limit_reached');
  assert.ok(legacy.hostCalls.some(({ tool, args }) => tool === 'schedule_delete' && args.id === 'sched-legacy'));
});

test('changing the DingTalk account pauses every active follow-up and forgets who the user was', async () => {
  const app = followRuntime();
  const profileLookups = () => app.nodeRequests.filter(({ method, params }) => method === 'mcp/call' && params.name === 'get_current_user_profile').length;
  const first = await app.session('follow_card', { chat_id: 'cid-group', goal: 'Wait' });
  app.queue.push(message({ messageId: 'msg-before', chatId: 'cid-group', subId: 'sub-cid-group' }));
  await app.session('follow_read_replies', { card_id: first.card_id });
  assert.equal(profileLookups(), 1);
  assert.deepEqual(await app.settings('account-changed'), { ok: true });
  assert.equal((await app.session('follow_settings')).cards[0].stage, 'paused');
  assert.ok(app.nodeRequests.some(({ method }) => method === 'event/cancel'));
  const second = await app.session('follow_card', { chat_id: 'cid-group', goal: 'Wait again' });
  app.queue.push(message({ messageId: 'msg-after', chatId: 'cid-group', subId: 'sub-cid-group' }));
  await app.session('follow_read_replies', { card_id: second.card_id });
  assert.equal(profileLookups(), 2);
});

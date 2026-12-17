// Follow-up storage and identity hardening, exercised through the assembled runtime.
// Runs on node:test (imported by .tests/feishu.test.mjs); the wider follow-up suite
// in follow-up.test.ts stays archived until a vitest runner is wired up.
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const pluginDir = new URL('../../feishu/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('ghost.json', pluginDir), 'utf8'));
const runtime = readFileSync(new URL(manifest.entry, pluginDir), 'utf8');

const EVENT = { type: 'im.message.received', name: '收到飞书消息', fields: ['chat_id', 'from_self'] };
const OWN_SOURCE = '_ns__acme__feishu';
// Other Feishu plugins publish the same event type; only the whole plugin id may match.
const SIBLING_SOURCES = ['_ns__other__org-feishu', '_ns__acme__my-feishu'];

const mcpOk = (data) => ({ content: [{ type: 'text', text: JSON.stringify({ ok: true, data }) }] });
const mcpErr = (code, message) => ({ isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, code, message }) }] });
const feishuOk = (data) => ({ ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data }) });

function createFollowHost(opts = {}) {
  let listener;
  const files = opts.files ?? new Map();
  const writes = [];
  const toolResults = new Map();
  const schedules = new Map();
  const schedulerCalls = [];
  const routineCalls = [];
  let scheduleSeq = 0;

  const scheduler = (tool, args) => {
    const existing = () => schedules.get(String(args.id));
    if (tool === 'schedule_list_event_sources') {
      const plugins = opts.eventSources ?? [...SIBLING_SOURCES, OWN_SOURCE];
      return mcpOk({ sources: plugins.map((plugin) => ({ plugin, name: plugin, state: 'unknown', events: [EVENT] })) });
    }
    if (tool === 'schedule_create') {
      const id = 'sched-' + (++scheduleSeq);
      const record = { id, status: 'active', expireAt: args.expireAt, webhookTrigger: args.webhookTrigger,
        webhookStatus: { dispatched: 0, maxRuns: args.webhookTrigger?.maxRuns } };
      schedules.set(id, record);
      return mcpOk(record);
    }
    if (!existing()) return mcpErr('NOT_FOUND', 'not found');
    const record = existing();
    if (tool === 'schedule_get') return mcpOk(record);
    if (tool === 'schedule_update') {
      if (args.expireAt !== undefined) record.expireAt = args.expireAt;
      if (args.webhookTrigger !== undefined) {
        record.webhookTrigger = args.webhookTrigger;
        record.webhookStatus = { dispatched: 0, maxRuns: args.webhookTrigger?.maxRuns };
      }
      return mcpOk(record);
    }
    if (tool === 'schedule_pause') { record.status = 'paused'; return mcpOk(record); }
    if (tool === 'schedule_resume') { record.status = 'active'; return mcpOk(record); }
    if (tool === 'schedule_delete') { schedules.delete(record.id); return mcpOk({ ok: true }); }
    return mcpErr('UNKNOWN_TOOL', 'unknown tool: ' + tool);
  };

  const cindy = {
    onHostMessage(fn) {
      if (listener) throw new Error('Multiple background listeners');
      listener = fn;
    },
    async fs(req) {
      const overridden = opts.fsHandler ? await opts.fsHandler(req) : undefined;
      if (overridden !== undefined) return overridden;
      if (req.op === 'read') {
        return files.has(req.path) ? { ok: true, content: files.get(req.path) } : { ok: false, errorCode: 'NOT_FOUND' };
      }
      if (req.op === 'write') {
        writes.push(req.path);
        files.set(req.path, req.content ?? '');
        return { ok: true };
      }
      return { ok: false };
    },
    routines: {
      async request(req) {
        routineCalls.push(req);
        if (req.action === 'subscriptions') return { ok: true, subscriptions: [] };
        if (req.action === 'status') return { ok: true };
        if (req.action === 'publish') return { ok: true, accepted: 1, duplicate: false };
        return { ok: false, message: 'Unknown routine operation' };
      },
    },
    host: {
      async call(server, tool, args) {
        assert.equal(server, 'cindy_scheduler');
        schedulerCalls.push({ tool, args });
        return scheduler(tool, args);
      },
    },
    async send(msg) {
      if (msg.type === 'tool-result') toolResults.set(String(msg.callId), msg);
      return { ok: true };
    },
    async fetch(req) {
      const overridden = opts.fetchHandler ? opts.fetchHandler(req) : undefined;
      if (overridden !== undefined) return overridden;
      if (req.url.includes('/open-apis/authen/v1/user_info')) {
        return feishuOk({ open_id: 'ou_self_owner', union_id: 'on_self', name: '本人' });
      }
      return feishuOk({ items: [], has_more: false });
    },
  };

  const context = vm.createContext({
    cindy, console, setTimeout, clearTimeout, setInterval, clearInterval, Intl, Date: opts.clock ?? Date, JSON, Math, Promise,
    URL, URLSearchParams, TextEncoder, TextDecoder, crypto: webcrypto,
    BroadcastChannel: class {
      constructor(name) { this.name = name; }
      postMessage() {}
      addEventListener() {}
      removeEventListener() {}
    },
    // Host account list, served at GET /oauth.
    fetch: async (path) => ({
      ok: true,
      json: async () => (path === '/oauth' && opts.oauthAccounts
        ? [{ key: 'feishu_account', accounts: opts.oauthAccounts() }]
        : {}),
    }),
  });
  vm.runInContext(runtime, context, { filename: 'feishu/' + manifest.entry });
  assert.ok(listener, 'the runtime must register its host listener');
  context.FeishuFollow._setCardMinIntervalMs(0);

  return {
    files, writes, schedules, schedulerCalls, routineCalls, follow: context.FeishuFollow,
    async callTool(tool, args, callId) {
      await listener({ type: 'tool-call', tool, callId, args: { ...args, session_context: { session_id: 'sess-main' } } });
      const result = toolResults.get(callId);
      toolResults.delete(callId);
      assert.ok(result, 'missing tool-result for ' + callId);
      return result;
    },
    clickCard: (callId, actionId) => listener({ type: 'event', name: 'card-action', callId, actionId, sessionId: 'sess-main' }),
    pushSubscriptions: (subscriptions) => listener({ type: 'routine-subscriptions', subscriptions }),
    dispose: () => context.FeishuFollow._stopPolling(),
  };
}

const updateCount = (h) => h.schedulerCalls.filter((c) => c.tool === 'schedule_update').length;

test('follow-up binds to this plugin\'s own event source, not to other Feishu plugins', async () => {
  const h = createFollowHost();
  try {
    const started = await h.callTool('follow_card', { chat_id: 'oc_own', goal: '跟进接口', auto_start: true }, 'card-own');
    assert.equal(started.ok, true);
    assert.equal(h.schedules.size, 1);
    const [schedule] = h.schedules.values();
    // Array.from: the trigger was built inside the plugin's vm realm.
    assert.deepEqual(Array.from(schedule.webhookTrigger.source.sources, (s) => s.plugin), [OWN_SOURCE]);
  } finally {
    h.dispose();
  }

  // Only look-alike plugins are registered: refuse rather than listen to someone else's events.
  const siblingsOnly = createFollowHost({ eventSources: SIBLING_SOURCES });
  try {
    await siblingsOnly.callTool('follow_card', { chat_id: 'oc_own', goal: '跟进接口', auto_start: true }, 'card-sibling');
    assert.equal(siblingsOnly.schedulerCalls.some((c) => c.tool === 'schedule_create'), false);
    assert.equal(siblingsOnly.schedules.size, 0);
  } finally {
    siblingsOnly.dispose();
  }
});

test('follow-up identity and message reads follow the current default account after a switch', async () => {
  const now = Date.now();
  let defaultAccount = 'acc-a';
  let reply = false;
  const userInfoAccounts = [];
  const messageReadAccounts = [];
  const h = createFollowHost({
    files: new Map([['follow/cursors.json', JSON.stringify({ 'chat:oc_shared': { lastMs: now - 60_000, seen: [] } })]]),
    oauthAccounts: () => ['acc-a', 'acc-b'].map((id) => ({ id, isDefault: defaultAccount === id })),
    fetchHandler: (req) => {
      const account = String(req.authAccount ?? '');
      if (req.url.includes('/open-apis/authen/v1/user_info')) {
        userInfoAccounts.push(account);
        const openId = account === 'acc-b' ? 'ou_b' : 'ou_a';
        return feishuOk({ open_id: openId, union_id: 'on_' + openId, name: openId });
      }
      if (req.url.includes('/open-apis/im/v1/messages') && (!req.method || req.method === 'GET')) {
        messageReadAccounts.push(account);
        const items = reply ? [{
          message_id: 'om_b_own', chat_id: 'oc_shared', create_time: String(now), msg_type: 'text',
          sender: { id: 'ou_b', sender_type: 'user' }, body: { content: JSON.stringify({ text: '我自己回一句' }) },
        }] : [];
        return feishuOk({ items, has_more: false });
      }
      return undefined;
    },
  });
  try {
    await h.pushSubscriptions([{ events: ['im.message.received'], filters: [{ field: 'chat_id', operator: 'equals', value: 'oc_shared' }] }]);
    assert.deepEqual(userInfoAccounts, ['acc-a']);

    // Switched inside the identity cache window: account B's own message must still count as its own.
    defaultAccount = 'acc-b';
    reply = true;
    messageReadAccounts.length = 0;
    await h.follow._pollOnce();
    assert.deepEqual(userInfoAccounts, ['acc-a', 'acc-b']);
    assert.deepEqual([...new Set(messageReadAccounts)], ['acc-b']);
    const published = h.routineCalls.filter((r) => r.action === 'publish').at(-1);
    assert.equal(published?.event?.data?.message_id, 'om_b_own');
    assert.equal(published?.event?.data?.from_self, true);
  } finally {
    h.dispose();
  }
});

test('chat-only follow-up discovers quoted topic roots and skips in-thread replies', async () => {
  const now = 1_800_000_000_000;
  class FixedClock extends Date { static now() { return now; } }
  const chatId = 'oc_topic_discovery';
  const message = (messageId, threadId, fields = {}) => ({
    message_id: messageId, thread_id: threadId, chat_id: chatId, create_time: String(now - 1000),
    msg_type: 'text', sender: { id: 'ou_sample', sender_type: 'user' }, ...fields,
  });
  const quotedRoot = message('om_quoted_root', 'omt_quoted', {
    root_id: 'om_earlier_quote', parent_id: 'om_earlier_quote',
    message_position: '20', thread_message_position: '-1',
  });
  const reply = message('om_topic_reply', 'omt_quoted', {
    root_id: quotedRoot.message_id, parent_id: quotedRoot.message_id,
    message_position: '-3', thread_message_position: '0', create_time: String(now),
  });
  const ordinaryRoot = message('om_ordinary_root', 'omt_ordinary', { thread_message_position: '-1' });
  const legacyRoot = message('om_legacy_root', 'omt_legacy');
  const repliesWithoutLinks = [
    message('om_reply_without_links', 'omt_reply_only', { thread_message_position: '1' }),
    message('om_reply_without_thread_position', 'omt_no_thread_position', { message_position: '-3' }),
  ];
  const threadReads = [];
  const cursorPath = 'follow/cursors.json';
  const chatKey = 'chat:' + chatId;
  const h = createFollowHost({
    clock: FixedClock,
    files: new Map([[cursorPath, JSON.stringify({ [chatKey]: { lastMs: now - 2000, seen: [] } })]]),
    fetchHandler: (req) => {
      const url = new URL(req.url);
      if (url.pathname !== '/open-apis/im/v1/messages') return undefined;
      if (url.searchParams.get('container_id_type') === 'chat') {
        return feishuOk({ items: [quotedRoot, ordinaryRoot, legacyRoot, ...repliesWithoutLinks], has_more: false });
      }
      const id = url.searchParams.get('container_id');
      threadReads.push(id);
      return feishuOk({ items: id === quotedRoot.thread_id ? [reply, quotedRoot] : [], has_more: false });
    },
  });
  try {
    await h.pushSubscriptions([{ events: ['im.message.received'], filters: [{ field: 'chat_id', operator: 'equals', value: chatId }] }]);
    assert.deepEqual(threadReads.sort(), ['omt_legacy', 'omt_ordinary', 'omt_quoted']);
    const cursors = JSON.parse(h.files.get(cursorPath));
    assert.equal(cursors[chatKey].topics.omt_quoted.rootId, quotedRoot.message_id);
    assert.deepEqual(cursors['thread:omt_quoted'].seen, [quotedRoot.message_id, reply.message_id]);
    const publishedIds = h.routineCalls.filter((r) => r.action === 'publish').map((r) => r.event.data.message_id);
    assert.equal(publishedIds.filter((id) => id === quotedRoot.message_id).length, 1);
    assert.ok(publishedIds.includes(reply.message_id));
  } finally {
    h.dispose();
  }
});

test('corrupt follow-up settings fall back to conservative values and are never overwritten', async () => {
  const files = new Map();
  const h = createFollowHost({ files });
  try {
    for (const [card, chat] of [['card-s1', 'oc_s1'], ['card-s2', 'oc_s2']]) {
      const started = await h.callTool('follow_card', { chat_id: chat, goal: '跟进接口', auto_start: true }, card);
      assert.equal(started.ok, true);
    }
    assert.equal(h.schedules.size, 2);
    const broken = '{broken';
    files.set('follow/settings.json', broken);

    // A new follow-up does not start by itself: the user may have switched automatic follow-up off.
    const fresh = await h.callTool('follow_card', { chat_id: 'oc_s3', goal: '跟进接口' }, 'card-s3');
    assert.equal(fresh.ok, true);
    assert.equal(fresh.result.following, false);
    assert.equal(fresh.result.auto_started, false);
    assert.equal(fresh.result.defaults.auto_start, false);
    assert.equal(fresh.result.defaults.auto_reply, false);
    assert.equal(fresh.result.defaults.pause_on_self_reply, true);
    assert.match(String(fresh.result.defaults.settings_unreadable), /读取失败/);
    assert.equal(h.schedules.size, 2);

    // A card toggle keeps the card and its schedule in step although the defaults cannot be saved.
    const updatesBefore = updateCount(h);
    await h.clickCard('card-s1', 'flw:toggle:autoReply');
    assert.equal(updateCount(h), updatesBefore + 1);
    assert.equal(JSON.parse(files.get('follow/cards/card-s1.json')).autoReply, true);
    assert.equal(files.get('follow/settings.json'), broken);

    // Stopping and finishing still work.
    await h.clickCard('card-s1', 'flw:stop');
    assert.equal(h.schedules.size, 1);
    const finished = await h.callTool('follow_card', { card_id: 'card-s2', finish: true }, 'card-s2-fin');
    assert.equal(finished.ok, true);
    assert.equal(h.schedules.size, 0);

    // Changing the defaults is refused instead of replacing the damaged file.
    const saved = await h.callTool('set_follow_settings', { max_turns: 5 }, 'set-broken');
    assert.equal(saved.ok, false);
    assert.equal(files.get('follow/settings.json'), broken);
    assert.equal(h.writes.includes('follow/settings.json'), false);
  } finally {
    h.dispose();
  }
});

test('a missing settings file is first use: defaults apply and can be saved', async () => {
  const h = createFollowHost();
  try {
    const saved = await h.callTool('set_follow_settings', { max_turns: 5 }, 'set-first');
    assert.equal(saved.ok, true);
    assert.equal(JSON.parse(h.files.get('follow/settings.json')).maxTurns, 5);
  } finally {
    h.dispose();
  }
});

for (const [name, setup] of [
  ['a corrupt', () => {
    const content = '{"cards":[{"id":"card-other"';
    return { files: new Map([['follow/index.json', content]]), content };
  }],
  ['an unreadable', () => {
    const content = JSON.stringify({ cards: [{ id: 'card-other' }] });
    return {
      files: new Map([['follow/index.json', content]]),
      content,
      fsHandler: (req) => (req.op === 'read' && req.path === 'follow/index.json'
        ? { ok: false, errorCode: 'IO_ERROR', message: 'disk busy' }
        : undefined),
    };
  }],
]) {
  test(`${name} follow-up index is reported as a failure instead of being replaced`, async () => {
    const { files, content, fsHandler } = setup();
    const h = createFollowHost({ files, fsHandler });
    try {
      const res = await h.callTool('follow_card', { chat_id: 'oc_1', goal: '跟进接口' }, 'c-broken-index');
      assert.equal(res.ok, false);
      assert.equal(files.get('follow/index.json'), content);
      assert.equal(h.writes.includes('follow/index.json'), false);
    } finally {
      h.dispose();
    }
  });
}

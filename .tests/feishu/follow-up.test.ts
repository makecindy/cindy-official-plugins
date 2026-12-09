import { readFileSync } from 'node:fs';
import { createContext, Script } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const ghostDir = new URL('../../feishu/', import.meta.url);
const ghostManifest = JSON.parse(readFileSync(new URL('ghost.json', ghostDir), 'utf8'));
const runtime = readFileSync(new URL(ghostManifest.entry, ghostDir), 'utf8');

interface HostHarnessOptions {
  fetchHandler?: (req: { url: string; method?: string; body?: string }) => unknown;
  schedulerHandler?: (tool: string, args: Record<string, unknown>) => unknown;
  routineHandler?: (req: Record<string, unknown>) => unknown;
  fsHandler?: (req: { op: string; path: string; content?: string }, files: Map<string, string>) => unknown;
  files?: Map<string, string>;
  now?: () => number;
  initialSubscriptions?: Array<{ events?: string[]; filters?: Array<{ field: string; operator: string; value: string }> }>;
  /** Host account list served at GET /oauth. */
  oauthAccounts?: () => Array<{ id: string; isDefault: boolean }>;
}

function mcpOk(data: unknown) {
  return { content: [{ type: 'text', text: JSON.stringify({ ok: true, data }) }] };
}

function mcpErr(code: string, message: string) {
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, code, message }) }] };
}

function createFollowHarness(opts: HostHarnessOptions = {}) {
  let hostListener: ((msg: Record<string, unknown>) => Promise<void>) | undefined;
  const files = opts.files ?? new Map<string, string>();
  const cards: Array<Record<string, unknown>> = [];
  const notifies: Array<Record<string, unknown>> = [];
  const routineCalls: Array<Record<string, unknown>> = [];
  const schedulerCalls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const toolResults = new Map<string, Record<string, unknown>>();
  const fetchRequests: Array<{ url: string; method?: string; body?: string }> = [];

  const schedules = new Map<string, Record<string, unknown>>();
  let scheduleSeq = 0;

  const defaultScheduler = (tool: string, args: Record<string, unknown>) => {
    if (tool === 'schedule_list_event_sources') {
      return mcpOk({
        sources: [
          // 其他飞书插件也发布同类事件:只能按本插件 ID(BroadcastChannel 名)整段匹配。
          ...['_ns__other__org-feishu', '_ns__acme__my-feishu'].map((plugin) => ({
            plugin,
            name: 'Other Feishu',
            state: 'unknown',
            events: [{ type: 'im.message.received', name: '收到飞书消息', fields: ['chat_id', 'from_self'] }],
          })),
          {
            plugin: '_ns__acme__feishu',
            name: '飞书',
            state: 'unknown',
            events: [{ type: 'im.message.received', name: '收到飞书消息', fields: ['chat_id', 'from_self'] }],
          },
        ],
      });
    }
    if (tool === 'schedule_create') {
      const id = 'sched-' + (++scheduleSeq);
      const record = {
        id,
        status: 'active',
        expireAt: args.expireAt,
        webhookTrigger: args.webhookTrigger,
        webhookStatus: { dispatched: 0, maxRuns: (args.webhookTrigger as { maxRuns?: number })?.maxRuns },
      };
      schedules.set(id, record);
      return mcpOk(record);
    }
    if (tool === 'schedule_get') {
      const rec = schedules.get(String(args.id));
      if (!rec) return mcpErr('NOT_FOUND', 'not found');
      return mcpOk(rec);
    }
    if (tool === 'schedule_update') {
      const rec = schedules.get(String(args.id));
      if (!rec) return mcpErr('NOT_FOUND', 'not found');
      if (args.prompt !== undefined) rec.prompt = args.prompt;
      if (args.expireAt !== undefined) rec.expireAt = args.expireAt;
      if (args.webhookTrigger !== undefined) {
        rec.webhookTrigger = args.webhookTrigger;
        const maxRuns = (args.webhookTrigger as { maxRuns?: number })?.maxRuns;
        rec.webhookStatus = { dispatched: 0, maxRuns };
      }
      return mcpOk(rec);
    }
    if (tool === 'schedule_pause') {
      const rec = schedules.get(String(args.id));
      if (!rec) return mcpErr('NOT_FOUND', 'not found');
      rec.status = 'paused';
      return mcpOk(rec);
    }
    if (tool === 'schedule_resume') {
      const rec = schedules.get(String(args.id));
      if (!rec) return mcpErr('NOT_FOUND', 'not found');
      rec.status = 'active';
      const ws = (rec.webhookStatus as Record<string, unknown>) || {};
      rec.webhookStatus = { dispatched: 0, maxRuns: ws.maxRuns };
      return mcpOk(rec);
    }
    if (tool === 'schedule_delete') {
      if (!schedules.has(String(args.id))) return mcpErr('NOT_FOUND', 'not found');
      schedules.delete(String(args.id));
      return mcpOk({ ok: true });
    }
    return mcpErr('UNKNOWN_TOOL', 'unknown tool: ' + tool);
  };

  const cindy = {
    onHostMessage: (fn: (msg: Record<string, unknown>) => Promise<void>) => {
      if (hostListener) throw new Error('Multiple background listeners');
      hostListener = fn;
    },
    fs: vi.fn(async (req: { op: string; path: string; content?: string }) => {
      if (opts.fsHandler) {
        const overridden = await opts.fsHandler(req, files);
        if (overridden !== undefined) return overridden;
      }
      if (req.op === 'read') {
        return files.has(req.path) ? { ok: true, content: files.get(req.path) } : { ok: false, errorCode: 'NOT_FOUND' };
      }
      if (req.op === 'write') {
        files.set(req.path, req.content ?? '');
        return { ok: true };
      }
      return { ok: false };
    }),
    routines: {
      request: vi.fn(async (req: Record<string, unknown>) => {
        routineCalls.push(req);
        if (opts.routineHandler) {
          const overridden = await opts.routineHandler(req);
          if (overridden !== undefined) return overridden;
        }
        if (req.action === 'subscriptions') {
          return { ok: true, subscriptions: opts.initialSubscriptions ?? [] };
        }
        if (req.action === 'status') return { ok: true };
        if (req.action === 'publish') return { ok: true, accepted: 1, duplicate: false };
        return { ok: false, message: 'Unknown routine operation' };
      }),
    },
    host: {
      call: vi.fn(async (server: string, tool: string, args: Record<string, unknown>) => {
        expect(server).toBe('cindy_scheduler');
        schedulerCalls.push({ tool, args });
        if (opts.schedulerHandler) {
          const custom = opts.schedulerHandler(tool, args);
          if (custom !== undefined) return custom;
        }
        return defaultScheduler(tool, args);
      }),
    },
    send: vi.fn(async (msg: Record<string, unknown>) => {
      if (msg.type === 'tool-result') {
        toolResults.set(String(msg.callId), msg);
        return { ok: true };
      }
      if (msg.type === 'card-update') {
        cards.push(msg);
        return { ok: true };
      }
      if (msg.type === 'notify') {
        notifies.push(msg);
        return { ok: true };
      }
      return { ok: true };
    }),
    fetch: vi.fn(async (req: { url: string; method?: string; body?: string }) => {
      fetchRequests.push(req);
      if (opts.fetchHandler) {
        const overridden = opts.fetchHandler(req);
        if (overridden !== undefined) return overridden;
      }
      if (req.url.includes('/open-apis/authen/v1/user_info')) {
        return {
          ok: true,
          status: 200,
          headers: {},
          body: JSON.stringify({
            code: 0,
            data: { open_id: 'ou_self_owner', union_id: 'on_self', name: '张乾' },
          }),
        };
      }
      if (req.url.includes('/open-apis/im/v1/chat_p2p/batch_query')) {
        return {
          ok: true,
          status: 200,
          headers: {},
          body: JSON.stringify({ code: 0, data: { p2p_chats: [{ chat_id: 'oc_p2p_kailing' }] } }),
        };
      }
      if (req.url.includes('/open-apis/contact/v3/users/ou_kailing')) {
        return {
          ok: true,
          status: 200,
          headers: {},
          body: JSON.stringify({ code: 0, data: { user: { name: '陈凯玲', open_id: 'ou_kailing' } } }),
        };
      }
      return {
        ok: true,
        status: 200,
        headers: {},
        body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [], has_more: false } }),
      };
    }),
  };

  const context = createContext({
    cindy,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Intl,
    Date: opts.now ? class extends Date { static now() { return opts.now!(); } } : Date,
    JSON,
    Math,
    Promise,
    URL,
    BroadcastChannel: class {
      name: string;
      constructor(name: string) { this.name = name; }
      postMessage() {}
      addEventListener() {}
      removeEventListener() {}
    },
    fetch: async (path: string) => ({
      ok: true,
      json: async () => (path === '/oauth' && opts.oauthAccounts
        ? [{ key: 'feishu_account', accounts: opts.oauthAccounts() }]
        : {}),
    }),
  });

  new Script(runtime, { filename: 'feishu/' + ghostManifest.entry }).runInContext(context);
  if (!hostListener) throw new Error('onHostMessage 未注册');
  (context as { FeishuFollow?: { _setCardMinIntervalMs?: (ms: number) => void } }).FeishuFollow?._setCardMinIntervalMs?.(0);

  const callTool = async (tool: string, args: Record<string, unknown>, callId = 'call-1', sessionId: string | null = 'sess-main') => {
    const withCtx = sessionId ? { ...args, session_context: { session_id: sessionId } } : args;
    await hostListener!({ type: 'tool-call', tool, callId, args: withCtx });
    const res = toolResults.get(callId);
    toolResults.delete(callId);
    if (!res) throw new Error('Missing tool-result for ' + callId);
    return res;
  };

  const clickCard = async (callId: string, actionId: string) => {
    await hostListener!({ type: 'event', name: 'card-action', callId, actionId, sessionId: 'sess-main' });
  };

  const pushSubscriptions = async (subscriptions: Array<Record<string, unknown>>) => {
    await hostListener!({ type: 'routine-subscriptions', subscriptions });
  };

  const dispose = () => {
    (context as { FeishuFollow?: { _stopPolling?: () => void } }).FeishuFollow?._stopPolling?.();
  };

  return {
    callTool,
    clickCard,
    pushSubscriptions,
    dispose,
    files,
    cards,
    notifies,
    routineCalls,
    schedulerCalls,
    schedules,
    fetchRequests,
    context: context as {
      FeishuFollow: {
        _pollOnce: (force?: boolean) => Promise<void>;
        _getLockCount: () => number;
        renderCard: (card: Record<string, unknown>, now?: number) => string;
      };
    },
  };
}

describe('feishu follow_card & routineEvents', () => {
  it('declares card, scheduler hostTool, routineEvents, follow_card tool and follow-up manual', () => {
    expect(ghostManifest.card).toEqual({});
    expect(ghostManifest.agent?.hostTools).toContain('scheduler');
    expect(ghostManifest.routineEvents?.events).toEqual([
      expect.objectContaining({
        type: 'im.message.received',
        fields: expect.arrayContaining(['chat_id', 'thread_id', 'message_id', 'sender_id', 'sender_name', 'from_self', 'from_plugin', 'msg_type']),
      }),
    ]);
    const tool = ghostManifest.tools.find((t: { name: string }) => t.name === 'follow_card');
    expect(tool).toBeTruthy();
    expect(ghostManifest.tools.find((t: { name: string }) => t.name === 'follow_settings')).toBeTruthy();
    expect(ghostManifest.tools.find((t: { name: string }) => t.name === 'set_follow_settings')).toBeTruthy();
    const manual = ghostManifest.manual.items.find((m: { name: string }) => m.name === 'follow-up');
    expect(manual).toEqual(expect.objectContaining({ dir: 'manual/follow-up' }));
  });

  it('rejects missing session_context, goal or conversation anchor without writing or sending cards', async () => {
    const h = createFollowHarness();
    try {
      const noSession = await h.callTool('follow_card', { chat_id: 'oc_1', goal: '跟进接口' }, 'c-no-sess', null);
      expect(noSession.ok).toBe(false);
      expect(String(noSession.message)).toContain('session_context');

      const noGoal = await h.callTool('follow_card', { chat_id: 'oc_1' }, 'c-no-goal');
      expect(noGoal.ok).toBe(false);
      expect(String(noGoal.message)).toContain('goal');

      const noAnchor = await h.callTool('follow_card', { goal: '跟进接口' }, 'c-no-anchor');
      expect(noAnchor.ok).toBe(false);
      expect(String(noAnchor.message)).toContain('chat_id');

      expect(h.cards).toHaveLength(0);
    } finally {
      h.dispose();
    }
  });

  it('resolves p2p chat from open_id, supports manual ask flow when auto_start=false, starts schedule on click, updates, pauses, resumes and finishes', async () => {
    const h = createFollowHarness();
    try {
      const created = await h.callTool('follow_card', {
        open_id: 'ou_kailing',
        goal: '等待陈凯玲补充号池席位接口权限并完成联调',
        auto_start: false,
      }, 'card-1');

      expect(created.ok).toBe(true);
      expect(created.result).toMatchObject({
        card_id: 'card-1',
        stage: 'ask',
        chat_id: 'oc_p2p_kailing',
        target_name: '陈凯玲',
        max_turns: 5,
        duration_hours: 72,
        auto_reply: false,
        pause_on_self_reply: false,
      });
      expect(h.cards).toHaveLength(1);
      expect(String(h.cards[0].html)).toContain('跟进飞书 · 陈凯玲');
      expect(String(h.cards[0].html)).toContain('允许持续跟进');
      expect(String(h.cards[0].html)).toContain('data-ghost-placement="turn-end"');
      expect(String(h.cards[0].html)).toContain('data-ghost-width="full"');
      expect(String(h.cards[0].html)).toContain('data-ghost-primary');
      // auto_start=false 时仅出卡绝不擅自创建调度
      expect(h.schedulerCalls).toHaveLength(0);

      // 打开设置并调整轮次/追问开关
      await h.clickCard('card-1', 'flw:settings');
      expect(String(h.cards.at(-1)?.html)).toContain('本机默认设置');
      await h.clickCard('card-1', 'flw:turns:10');
      await h.clickCard('card-1', 'flw:toggle:autoReply');
      expect(String(h.cards.at(-1)?.html)).toContain('最多 10 轮');
      expect(String(h.cards.at(-1)?.html)).toContain('收到自动推进，受阻可追问');

      // 用户点击「允许持续跟进」
      await h.clickCard('card-1', 'flw:start');
      const createCall = h.schedulerCalls.find((c) => c.tool === 'schedule_create');
      expect(createCall).toBeTruthy();
      expect(createCall?.args).toMatchObject({
        targetSessionId: 'sess-main',
        manual: true,
        recurring: true,
        silentWhenIdle: true,
        webhookTrigger: {
          maxRuns: 10,
          source: {
            preset: 'plugin',
            sources: [
              {
                plugin: '_ns__acme__feishu',
                events: ['im.message.received'],
                filters: [
                  { field: 'chat_id', operator: 'equals', value: 'oc_p2p_kailing' },
                  { field: 'from_plugin', operator: 'not-equals', value: 'true' },
                ],
              },
            ],
          },
        },
      });
      const activeHtml = String(h.cards.at(-1)?.html);
      expect(activeHtml).toContain('data-ghost-live');
      expect(activeHtml).toContain('data-ghost-live-label="跟进中"');
      expect(activeHtml).toContain('已跟进 0/10 轮');

      // 模拟宿主跑满 10 轮后触发熔断暂停 + 订阅清空
      const schedId = [...h.schedules.keys()][0];
      const sched = h.schedules.get(schedId)!;
      sched.status = 'paused';
      sched.webhookStatus = { dispatched: 10, maxRuns: 10, limitReachedAt: Date.now() };
      await h.pushSubscriptions([
        {
          events: ['im.message.received'],
          filters: [{ field: 'chat_id', operator: 'equals', value: 'oc_p2p_kailing' }],
        },
      ]);
      await h.pushSubscriptions([]);
      const limitHtml = String(h.cards.at(-1)?.html);
      expect(limitHtml).toContain('已达 10/10 轮上限，已自动暂停');
      expect(limitHtml).toContain('再续 10 轮');

      // 用户点「再续 10 轮」恢复调度
      await h.clickCard('card-1', 'flw:resume');
      expect(h.schedulerCalls.some((c) => c.tool === 'schedule_resume')).toBe(true);
      expect(String(h.cards.at(-1)?.html)).toContain('已跟进 0/10 轮');

      // 后台轮次汇报进展并挪到最新位置、最后结束跟进
      const progressed = await h.callTool('follow_card', {
        card_id: 'card-1',
        status_note: '接口已调通，正在整理最终结果',
        to_latest: true,
      }, 'card-2');
      expect(progressed.ok).toBe(true);
      expect(h.cards.some((c) => c.callId === 'card-1' && c.supersededBy === 'card-2')).toBe(true);

      const finished = await h.callTool('follow_card', {
        card_id: 'card-1',
        finish: true,
        status_note: '同步 PR 已提单，跟进结束',
      }, 'card-3');
      expect(finished.ok).toBe(true);
      expect(finished.result).toMatchObject({ stage: 'done' });
      expect(h.schedules.size).toBe(0);
      expect(String(h.cards.at(-1)?.html)).toContain('跟进已完成');
    } finally {
      h.dispose();
    }
  });

  it('binds the self identity and message reads to the current default account after a switch', async () => {
    const now = Date.now();
    let defaultAccount = 'acc-a';
    let reply = false;
    const userInfoAccounts: string[] = [];
    const messageReadAccounts: string[] = [];
    const h = createFollowHarness({
      files: new Map([['follow/cursors.json', JSON.stringify({ 'chat:oc_shared': { lastMs: now - 60_000, seen: [] } })]]),
      oauthAccounts: () => [{ id: 'acc-a', isDefault: defaultAccount === 'acc-a' }, { id: 'acc-b', isDefault: defaultAccount === 'acc-b' }],
      fetchHandler: (req) => {
        const account = String((req as { authAccount?: string }).authAccount ?? '');
        if (req.url.includes('/open-apis/authen/v1/user_info')) {
          userInfoAccounts.push(account);
          const openId = account === 'acc-b' ? 'ou_b' : 'ou_a';
          return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, data: { open_id: openId, union_id: 'on_' + openId, name: openId } }) };
        }
        if (req.url.includes('/open-apis/im/v1/messages') && (!req.method || req.method === 'GET')) {
          messageReadAccounts.push(account);
          const items = reply ? [{
            message_id: 'om_b_own', chat_id: 'oc_shared', create_time: String(now), msg_type: 'text',
            sender: { id: 'ou_b', sender_type: 'user' }, body: { content: JSON.stringify({ text: '我自己回一句' }) },
          }] : [];
          return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, data: { items, has_more: false } }) };
        }
        return undefined;
      },
    });
    try {
      await h.pushSubscriptions([{ events: ['im.message.received'], filters: [{ field: 'chat_id', operator: 'equals', value: 'oc_shared' }] }]);
      expect(userInfoAccounts).toEqual(['acc-a']);
      // Switched within the identity cache window: account B's own message is still its own.
      defaultAccount = 'acc-b';
      reply = true;
      messageReadAccounts.length = 0;
      await h.context.FeishuFollow._pollOnce();
      expect(userInfoAccounts).toEqual(['acc-a', 'acc-b']);
      expect(new Set(messageReadAccounts)).toEqual(new Set(['acc-b']));
      const published = h.routineCalls.filter((r) => r.action === 'publish');
      expect(published.at(-1)?.event).toMatchObject({ data: { message_id: 'om_b_own', from_self: true } });
    } finally {
      h.dispose();
    }
  });

  it('stops and finishes follow-ups when the settings file is corrupt, without overwriting it', async () => {
    const files = new Map<string, string>();
    const h = createFollowHarness({ files });
    try {
      for (const [card, chat] of [['card-s1', 'oc_s1'], ['card-s2', 'oc_s2']]) {
        const started = await h.callTool('follow_card', { chat_id: chat, goal: '跟进接口', auto_start: true }, card);
        expect(started.ok).toBe(true);
      }
      expect(h.schedules.size).toBe(2);
      files.set('follow/settings.json', '{broken');

      // A new follow-up does not start on its own: the user may have turned automatic follow-up off.
      const fresh = await h.callTool('follow_card', { chat_id: 'oc_s3', goal: '跟进接口' }, 'card-s3');
      expect(fresh.ok).toBe(true);
      expect(fresh.result).toMatchObject({ following: false, auto_started: false });
      expect(String((fresh.result as { defaults?: { settings_unreadable?: string } }).defaults?.settings_unreadable)).toContain('读取失败');
      expect(h.schedules.size).toBe(2);

      // A card toggle keeps the card and its schedule in step even though defaults cannot be saved.
      const updatesBefore = h.schedulerCalls.filter((c) => c.tool === 'schedule_update').length;
      await h.clickCard('card-s1', 'flw:toggle:autoReply');
      expect(h.schedulerCalls.filter((c) => c.tool === 'schedule_update').length).toBe(updatesBefore + 1);
      expect(JSON.parse(files.get('follow/cards/card-s1.json') || '{}').autoReply).toBe(true);
      expect(files.get('follow/settings.json')).toBe('{broken');

      await h.clickCard('card-s1', 'flw:stop');
      expect(h.schedules.size).toBe(1);
      const finished = await h.callTool('follow_card', { card_id: 'card-s2', finish: true }, 'card-s2-fin');
      expect(finished.ok).toBe(true);
      expect(h.schedules.size).toBe(0);
      const saved = await h.callTool('set_follow_settings', { max_turns: 5 }, 'set-broken');
      expect(saved.ok).toBe(false);
      expect(files.get('follow/settings.json')).toBe('{broken');
    } finally {
      h.dispose();
    }
  });

  it('refuses to overwrite a follow-up index that cannot be read', async () => {
    const files = new Map([['follow/index.json', '{"cards":[{"id":"card-other"']]);
    const h = createFollowHarness({ files });
    try {
      const res = await h.callTool('follow_card', { chat_id: 'oc_1', goal: '跟进接口' }, 'c-broken-index');
      expect(res.ok).toBe(false);
      expect(files.get('follow/index.json')).toBe('{"cards":[{"id":"card-other"');
    } finally {
      h.dispose();
    }
  });

  it('polls subscribed chats incrementally, publishes events without dropping self messages, and pauses only on manual self replies', async () => {
    const baseMs = 1_796_020_000_000;
    let pollStep = 0;
    const h = createFollowHarness({
      fetchHandler: (req) => {
        if (req.url.includes('/open-apis/im/v1/messages') && req.method === 'POST') {
          return {
            ok: true,
            status: 200,
            headers: {},
            body: JSON.stringify({
              code: 0,
              data: { message_id: 'om_plugin_sent_1', chat_id: 'oc_chat_1', create_time: String(baseMs + 5000) },
            }),
          };
        }
        if (req.url.includes('/open-apis/im/v1/messages') && (!req.method || req.method === 'GET')) {
          if (pollStep === 0) {
            return {
              ok: true,
              status: 200,
              headers: {},
              body: JSON.stringify({
                code: 0,
                data: {
                  items: [
                    {
                      message_id: 'om_old_history',
                      chat_id: 'oc_chat_1',
                      create_time: String(baseMs - 10_000),
                      msg_type: 'text',
                      sender: { id: 'ou_other', sender_type: 'user' },
                      body: { content: JSON.stringify({ text: '旧历史消息' }) },
                    },
                  ],
                },
              }),
            };
          }
          if (pollStep === 1) {
            return {
              ok: true,
              status: 200,
              headers: {},
              body: JSON.stringify({
                code: 0,
                data: {
                  items: [
                    {
                      message_id: 'om_other_reply_1',
                      chat_id: 'oc_chat_1',
                      create_time: String(baseMs + 2000),
                      msg_type: 'text',
                      sender: { id: 'ou_other', sender_type: 'user' },
                      body: { content: JSON.stringify({ text: '权限已经补上了' }) },
                    },
                    {
                      message_id: 'om_plugin_sent_1',
                      chat_id: 'oc_chat_1',
                      create_time: String(baseMs + 5000),
                      msg_type: 'text',
                      sender: { id: 'ou_self_owner', sender_type: 'user' },
                      body: { content: JSON.stringify({ text: '收到，我马上再试一次' }) },
                    },
                  ],
                },
              }),
            };
          }
          return {
            ok: true,
            status: 200,
            headers: {},
            body: JSON.stringify({
              code: 0,
              data: {
                items: [
                  {
                    message_id: 'om_manual_self_2',
                    chat_id: 'oc_chat_1',
                    create_time: String(baseMs + 9000),
                    msg_type: 'text',
                    sender: { id: 'ou_self_owner', sender_type: 'user' },
                    body: { content: JSON.stringify({ text: '我自己先来跟她说一下' }) },
                  },
                ],
              },
            }),
          };
        }
        return undefined;
      },
    });

    try {
      // 创建并激活跟进卡(默认即自动开启)
      await h.callTool('follow_card', {
        chat_id: 'oc_chat_1',
        target_name: '陈凯玲',
        goal: '推进权限调整',
      }, 'card-a');

      // Agent 通过插件发了一条消息(应被记录为插件发出,不触发人工接管)
      const sendRes = await h.callTool('call_tool', {
        name: 'im_send_message',
        args: { receive_id: 'oc_chat_1', receive_id_type: 'chat_id', content: '收到，我马上再试一次' },
      }, 'send-1');
      expect(sendRes.ok).toBe(true);

      // 注入订阅:此时游标已在 start 时种下,不会重放 om_old_history
      pollStep = 1;
      await h.pushSubscriptions([
        {
          events: ['im.message.received'],
          filters: [{ field: 'chat_id', operator: 'equals', value: 'oc_chat_1' }],
        },
      ]);

      const published1 = h.routineCalls.filter((r) => r.action === 'publish');
      expect(published1).toHaveLength(2);
      expect(published1[0].event).toMatchObject({
        id: 'feishu-im:om_other_reply_1',
        type: 'im.message.received',
        data: { chat_id: 'oc_chat_1', message_id: 'om_other_reply_1', from_self: false, from_plugin: false },
      });
      expect(published1[1].event).toMatchObject({
        id: 'feishu-im:om_plugin_sent_1',
        type: 'im.message.received',
        data: { chat_id: 'oc_chat_1', message_id: 'om_plugin_sent_1', from_self: true, from_plugin: true },
      });
      // 插件自己发出的消息不会暂停跟进
      expect(h.schedulerCalls.some((c) => c.tool === 'schedule_pause')).toBe(false);

      // 重复轮询同一批消息不会重复发布
      await h.context.FeishuFollow._pollOnce();
      expect(h.routineCalls.filter((r) => r.action === 'publish')).toHaveLength(2);

      // 默认 pause_on_self_reply=false：用户在飞书 App 亲自发消息时，发布 from_self=true/from_plugin=false 让 AI 看到并自行判断，不自动暂停
      pollStep = 2;
      await h.context.FeishuFollow._pollOnce();
      const published2 = h.routineCalls.filter((r) => r.action === 'publish');
      expect(published2).toHaveLength(3);
      expect(published2[2].event).toMatchObject({
        id: 'feishu-im:om_manual_self_2',
        data: { from_self: true, from_plugin: false },
      });
      expect(h.schedulerCalls.some((c) => c.tool === 'schedule_pause')).toBe(false);
      expect(String(h.cards.at(-1)?.html)).toContain('跟进中');
      expect(h.notifies.some((n) => String(n.text).includes('已自动暂停'))).toBe(false);

      // 订阅清空后上报 disconnected
      await h.pushSubscriptions([]);
      expect(h.routineCalls.some((r) => r.action === 'status' && r.status === 'disconnected')).toBe(true);
    } finally {
      h.dispose();
    }
  });

  it('supports thread-scoped follow-up filters and blocks cross-session card updates', async () => {
    const h = createFollowHarness();
    try {
      const created = await h.callTool('follow_card', {
        chat_id: 'oc_group_1',
        thread_id: 'omt_thread_9',
        target_name: '研发协同群',
        goal: '跟进该话题内的发布审批确认',
      }, 'card-t1', 'sess-a');
      expect(created.ok).toBe(true);
      expect(String(h.cards[0].html)).toContain('等待飞书话题回复 · 研发协同群');

      const createCall = h.schedulerCalls.find((c) => c.tool === 'schedule_create');
      expect(createCall?.args.webhookTrigger).toMatchObject({
        source: {
          preset: 'plugin',
          sources: [
            {
              events: ['im.message.received'],
              filters: [
                { field: 'chat_id', operator: 'equals', value: 'oc_group_1' },
                { field: 'from_plugin', operator: 'not-equals', value: 'true' },
                { field: 'thread_id', operator: 'equals', value: 'omt_thread_9' },
              ],
            },
          ],
        },
      });

      const foreign = await h.callTool('follow_card', { card_id: 'card-t1', finish: true }, 'card-t2', 'sess-other');
      expect(foreign.ok).toBe(false);
      expect(String(foreign.message)).toContain('其他任务');
    } finally {
      h.dispose();
    }
  });

  it('gracefully falls back when an older host rejects webhookTrigger.maxRuns and enforces local turn limit', async () => {
    const baseMs = 1_796_025_000_000;
    let step = 0;
    const h = createFollowHarness({
      schedulerHandler: (tool, args) => {
        if (tool === 'schedule_create' && (args.webhookTrigger as Record<string, unknown>)?.maxRuns !== undefined) {
          return mcpErr('INVALID_PARAMS', "Unrecognized key(s) in object: 'maxRuns'");
        }
        return undefined;
      },
      fetchHandler: (req) => {
        if (req.url.includes('/open-apis/im/v1/messages') && (!req.method || req.method === 'GET')) {
          if (step === 0) {
            return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, data: { items: [{ message_id: 'om_base', chat_id: 'oc_old', create_time: String(baseMs), msg_type: 'text', sender: { id: 'ou_other' }, body: { content: '{"text":"hi"}' } }] } }) };
          }
          return {
            ok: true,
            status: 200,
            headers: {},
            body: JSON.stringify({
              code: 0,
              data: {
                items: [
                  { message_id: 'om_r1', chat_id: 'oc_old', create_time: String(baseMs + 2000), msg_type: 'text', sender: { id: 'ou_other' }, body: { content: '{"text":"第一条"}' } },
                  { message_id: 'om_r2', chat_id: 'oc_old', create_time: String(baseMs + 4000), msg_type: 'text', sender: { id: 'ou_other' }, body: { content: '{"text":"第二条"}' } },
                ],
              },
            }),
          };
        }
        return undefined;
      },
    });
    try {
      await h.callTool('follow_card', {
        chat_id: 'oc_old',
        target_name: '测试对象',
        goal: '旧宿主兼容验证',
        max_turns: 2,
      }, 'card-old');

      // 首次带 maxRuns 失败，自动降级去掉 maxRuns 重试并成功
      const createCalls = h.schedulerCalls.filter((c) => c.tool === 'schedule_create');
      expect(createCalls).toHaveLength(2);
      expect((createCalls[0].args.webhookTrigger as Record<string, unknown>).maxRuns).toBe(2);
      expect((createCalls[1].args.webhookTrigger as Record<string, unknown>).maxRuns).toBeUndefined();
      expect(String(h.cards.at(-1)?.html)).toContain('跟进中');

      // 收到 2 条对方回复后由插件本地计数触发熔断并暂停调度
      step = 1;
      await h.pushSubscriptions([{ events: ['im.message.received'], filters: [{ field: 'chat_id', operator: 'equals', value: 'oc_old' }] }]);
      expect(h.schedulerCalls.some((c) => c.tool === 'schedule_pause')).toBe(true);
      expect(String(h.cards.at(-1)?.html)).toContain('已达 2/2 轮上限，已自动暂停');
    } finally {
      h.dispose();
    }
  });

  it('persists defaults across conversations, supports AI follow_settings/auto_start, and stops cleanly with a single done update', async () => {
    const h = createFollowHarness();
    try {
      // 1. AI 通过 set_follow_settings 固化默认偏好，随后通过 follow_settings 读回
      const saved = await h.callTool('set_follow_settings', {
        auto_start: true,
        max_turns: 10,
        duration_hours: 72,
        auto_reply: true,
        pause_on_self_reply: false,
      }, 'set-1');
      expect(saved.ok).toBe(true);
      expect(saved.result).toMatchObject({
        defaults: {
          auto_start: true,
          max_turns: 10,
          duration_hours: 72,
          auto_reply: true,
          pause_on_self_reply: false,
        },
      });

      // 2. 新对话创建 follow_card 不传任何可选参数：自动继承固化设置并一步开启跟进！
      const autoCard = await h.callTool('follow_card', {
        chat_id: 'oc_new_chat',
        target_name: '黄小文',
        goal: '跟进小文回复并直接沟通日常安排',
      }, 'card-auto', 'sess-new');
      expect(autoCard.ok).toBe(true);
      expect(autoCard.result).toMatchObject({
        card_id: 'card-auto',
        stage: 'active',
        following: true,
        auto_started: true,
        max_turns: 10,
        duration_hours: 72,
        auto_reply: true,
        pause_on_self_reply: false,
      });
      // 只发 1 版终态卡片（不发多余 working 转圈版，不会撞 1s 限速）
      expect(h.cards).toHaveLength(1);
      expect(h.cards[0].state).toBe('done');
      expect(String(h.cards[0].html)).toContain('跟进中');

      // 3. follow_settings 返回当前会话卡片列表与固化默认设置
      const readBack = await h.callTool('follow_settings', {}, 'get-1', 'sess-new');
      expect(readBack.ok).toBe(true);
      expect((readBack.result as { session_cards: Array<{ card_id: string; stage: string }> }).session_cards).toEqual([
        expect.objectContaining({ card_id: 'card-auto', stage: 'active' }),
      ]);

      // 4. 点「停止」：只发 1 版 state='done' 的「已停止」卡片，绝不发转圈中间版
      const beforeStop = h.cards.length;
      await h.clickCard('card-auto', 'flw:stop');
      const stopUpdates = h.cards.slice(beforeStop);
      expect(stopUpdates).toHaveLength(1);
      expect(stopUpdates[0].state).toBe('done');
      expect(String(stopUpdates[0].html)).toContain('已停止跟进');
      expect(String(stopUpdates[0].html)).not.toContain('正在停止');
      expect(h.schedules.size).toBe(0);

      // 5. 在卡片设置抽屉里关闭「默认自动开启跟进」并改为 3 轮：同步固化到后续新对话
      await h.clickCard('card-auto', 'flw:settings');
      await h.clickCard('card-auto', 'flw:toggle:autoStart');
      await h.clickCard('card-auto', 'flw:turns:3');

      const nextCard = await h.callTool('follow_card', {
        chat_id: 'oc_third',
        target_name: '陈凯玲',
        goal: '等接口权限确认',
      }, 'card-third', 'sess-third');
      expect(nextCard.ok).toBe(true);
      expect(nextCard.result).toMatchObject({
        stage: 'ask',
        following: false,
        auto_started: false,
        max_turns: 3,
      });

      // 6. 用户明确要求 AI 立即开启时，AI 传 auto_start=true 可直接启动已有或新建卡片
      const startedNow = await h.callTool('follow_card', {
        card_id: 'card-third',
        auto_start: true,
      }, 'card-third-start', 'sess-third');
      expect(startedNow.ok).toBe(true);
      expect(startedNow.result).toMatchObject({
        stage: 'active',
        following: true,
        auto_started: true,
      });
    } finally {
      h.dispose();
    }
  });

  it('paginates through has_more for both chat and thread polling so replies beyond page 1 are never dropped', async () => {
    const baseMs = 1_796_030_000_000;
    let mode: 'seed' | 'poll' = 'seed';
    const h = createFollowHarness({
      fetchHandler: (req) => {
        if (!req.url.includes('/open-apis/im/v1/messages')) return undefined;
        const u = new URL(req.url);
        const type = u.searchParams.get('container_id_type');
        const pageToken = u.searchParams.get('page_token');
        if (type === 'chat') {
          if (mode === 'seed') {
            return {
              ok: true,
              status: 200,
              headers: {},
              body: JSON.stringify({
                code: 0,
                data: {
                  items: [
                    { message_id: 'om_chat_seed', chat_id: 'oc_busy', create_time: String(baseMs), msg_type: 'text', sender: { id: 'ou_other' }, body: { content: '{"text":"seed"}' } },
                  ],
                  has_more: false,
                },
              }),
            };
          }
          if (!pageToken) {
            return {
              ok: true,
              status: 200,
              headers: {},
              body: JSON.stringify({
                code: 0,
                data: {
                  items: [
                    { message_id: 'om_chat_seed', chat_id: 'oc_busy', create_time: String(baseMs), msg_type: 'text', sender: { id: 'ou_other' }, body: { content: '{"text":"seed"}' } },
                  ],
                  has_more: true,
                  page_token: 'pt_chat_2',
                },
              }),
            };
          }
          return {
            ok: true,
            status: 200,
            headers: {},
            body: JSON.stringify({
              code: 0,
              data: {
                items: [
                  { message_id: 'om_chat_p2', chat_id: 'oc_busy', create_time: String(baseMs + 5000), msg_type: 'text', sender: { id: 'ou_other' }, body: { content: '{"text":"第二页新回复"}' } },
                ],
                has_more: false,
              },
            }),
          };
        }
        if (type === 'thread') {
          if (mode === 'seed') {
            return {
              ok: true,
              status: 200,
              headers: {},
              body: JSON.stringify({
                code: 0,
                data: {
                  items: [
                    { message_id: 'om_t_seed', chat_id: 'oc_group', thread_id: 'omt_busy', create_time: String(baseMs), msg_type: 'text', sender: { id: 'ou_other' }, body: { content: '{"text":"thread seed"}' } },
                  ],
                  has_more: false,
                },
              }),
            };
          }
          if (!pageToken) {
            return {
              ok: true,
              status: 200,
              headers: {},
              body: JSON.stringify({
                code: 0,
                data: {
                  items: [
                    { message_id: 'om_t_new2', chat_id: 'oc_group', thread_id: 'omt_busy', create_time: String(baseMs + 6000), msg_type: 'text', sender: { id: 'ou_other' }, body: { content: '{"text":"最新回复"}' } },
                  ],
                  has_more: true,
                  page_token: 'pt_thread_2',
                },
              }),
            };
          }
          return {
            ok: true,
            status: 200,
            headers: {},
            body: JSON.stringify({
              code: 0,
              data: {
                items: [
                  { message_id: 'om_t_new1', chat_id: 'oc_group', thread_id: 'omt_busy', create_time: String(baseMs + 3000), msg_type: 'text', sender: { id: 'ou_other' }, body: { content: '{"text":"第二页较早回复"}' } },
                  { message_id: 'om_t_seed', chat_id: 'oc_group', thread_id: 'omt_busy', create_time: String(baseMs), msg_type: 'text', sender: { id: 'ou_other' }, body: { content: '{"text":"thread seed"}' } },
                ],
                has_more: false,
              },
            }),
          };
        }
        return undefined;
      },
    });
    try {
      await h.callTool('follow_card', { chat_id: 'oc_busy', goal: '翻页测试聊天' }, 'c-page-chat');
      await h.callTool('follow_card', { chat_id: 'oc_group', thread_id: 'omt_busy', goal: '翻页测试话题' }, 'c-page-thread');

      mode = 'poll';
      await h.pushSubscriptions([
        { events: ['im.message.received'], filters: [{ field: 'chat_id', operator: 'equals', value: 'oc_busy' }] },
        {
          events: ['im.message.received'],
          filters: [
            { field: 'chat_id', operator: 'equals', value: 'oc_group' },
            { field: 'thread_id', operator: 'equals', value: 'omt_busy' },
          ],
        },
      ]);

      const publishedIds = h.routineCalls
        .filter((r) => r.action === 'publish')
        .map((r) => (r.event as { data: { message_id: string } }).data.message_id);
      expect(publishedIds).toEqual(['om_chat_p2', 'om_t_new1', 'om_t_new2']);
    } finally {
      h.dispose();
    }
  });

  it('backfills an already-active chat card, deduplicates roots and replies across restart, and pauses on a self reply in the thread', async () => {
    const at = 1_796_040_000_000;
    let now = at + 10_000;
    const chatId = 'oc_fixture';
    const threadId = 'omt_fixture';
    const chatKey = 'chat:' + chatId;
    const threadKey = 'thread:' + threadId;
    const msg = (id: string, ms: number, sender = 'ou_other') => ({
      message_id: id, create_time: String(ms), sender: { id: sender }, chat_id: chatId, msg_type: 'text',
    });
    const root = { ...msg('om_root', at + 1000), thread_id: threadId };
    const historical = { ...msg('om_historical', at - 1000), root_id: root.message_id };
    const reply = { ...msg('om_reply1', at + 3000), root_id: root.message_id };
    const offlineReply = { ...msg('om_offline', at + 12000), root_id: root.message_id };
    const selfReply = { ...msg('om_self', at + 14000, 'ou_self_owner'), root_id: root.message_id };
    const subscription = [{ events: ['im.message.received'], filters: [
      { field: 'chat_id', operator: 'equals', value: chatId },
      { field: 'from_self', operator: 'not-equals', value: 'true' },
    ] }];
    let replies = [reply, root, historical];
    const mkHarness = (files?: Map<string, string>) => createFollowHarness({
      files, now: () => now,
      fetchHandler: (req) => {
        const url = new URL(req.url);
        if (!url.pathname.endsWith('/messages')) return undefined;
        const thread = url.searchParams.get('container_id_type') === 'thread';
        if (thread) {
          expect(url.searchParams.get('container_id')).toBe(threadId);
          expect(url.searchParams.has('start_time')).toBe(false);
        }
        return { ok: true, status: 200, body: JSON.stringify({ code: 0,
          data: { items: thread ? replies : [root], has_more: false } }) };
      },
    });
    const first = mkHarness();
    let second: ReturnType<typeof mkHarness> | undefined;
    try {
      await first.callTool('follow_card', { chat_id: chatId, target_name: '合成群', goal: '等待合成回复', auto_start: false, pause_on_self_reply: true }, 'legacy');
      await first.clickCard('legacy', 'flw:start');
      const cardPath = 'follow/cards/legacy.json';
      const card = JSON.parse(first.files.get(cardPath)!);
      delete card.followStartedAt;
      card.createdAt = at;
      card.followSinceMs = at - 10_000;
      first.files.set(cardPath, JSON.stringify(card));
      const index = JSON.parse(first.files.get('follow/index.json')!);
      delete index.cards[0].followStartedAt;
      first.files.set('follow/index.json', JSON.stringify(index));
      first.files.set('follow/cursors.json', JSON.stringify({ [chatKey]: { lastMs: at, seen: [] } }));
      await first.pushSubscriptions(subscription);
      const id = (r: Record<string, unknown>) => (r.event as { data: { message_id: string } }).data.message_id;
      const published = (h: typeof first) => h.routineCalls.filter((r) => r.action === 'publish').map(id);
      expect(published(first)).toEqual(['om_root', 'om_reply1']);
      expect(first.routineCalls.find((r) => r.action === 'publish' && id(r) === 'om_reply1')?.event)
        .toMatchObject({ data: { thread_id: threadId, from_self: false } });
      expect(JSON.parse(first.files.get('follow/cursors.json')!)[threadKey].lastMs).toBe(at + 3000);
      expect(first.cards.at(-1)?.html).toContain('上次检查');
      first.dispose();

      replies = [selfReply, offlineReply, ...replies];
      now = at + 30_000;
      second = mkHarness(first.files);
      for (const [key, schedule] of first.schedules) second.schedules.set(key, schedule);
      await second.pushSubscriptions(subscription);
      await second.context.FeishuFollow._pollOnce();
      expect(published(second)).toEqual(['om_offline', 'om_self']);
      const paused = JSON.parse(second.files.get(cardPath)!);
      expect(paused).toMatchObject({ stage: 'paused', pauseReason: 'self_reply' });
      expect(second.schedulerCalls.filter((r) => r.tool === 'schedule_pause')).toHaveLength(1);
    } finally {
      first.dispose();
      second?.dispose();
    }
  });

  it('keeps a discovered thread cursor when a precise card starts while the group still has an unread reply', async () => {
    const at = 1_796_040_000_000;
    let now = at;
    const chatId = 'oc_existing_group';
    const threadId = 'omt_shared';
    const threadKey = 'thread:' + threadId;
    const root = { message_id: 'om_shared_root', chat_id: chatId, thread_id: threadId, create_time: String(at - 1000) };
    const reply = { message_id: 'om_pending_reply', chat_id: chatId, root_id: root.message_id, create_time: String(at + 1000),
      sender: { id: 'ou_fixture' } };
    const groupSubscription = { events: ['im.message.received'], filters: [
      { field: 'chat_id', operator: 'equals', value: chatId },
    ] };
    let replies: typeof reply[] = [];
    const h = createFollowHarness({
      now: () => now,
      // Bootstrap sees the same group subscription while the exact card
      // is still being registered.
      initialSubscriptions: [groupSubscription],
      fetchHandler: ({ url: raw }) => {
        const url = new URL(raw);
        if (!url.pathname.endsWith('/messages')) return undefined;
        return { ok: true, status: 200, body: JSON.stringify({ code: 0, data: {
          items: url.searchParams.get('container_id_type') === 'thread' ? replies : [root],
        } }) };
      },
    });
    try {
      await h.callTool('follow_card', { chat_id: chatId, target_name: '合成群', goal: '测试共用游标' }, 'group');
      await h.pushSubscriptions([groupSubscription]);
      const cursor = () => JSON.parse(h.files.get('follow/cursors.json')!)[threadKey];
      await vi.waitFor(() => expect(cursor()).toMatchObject({ lastMs: at }));
      now += 5000;
      replies = [reply];
      await h.callTool('follow_card', { chat_id: chatId, thread_id: threadId, target_name: '合成话题', goal: '测试共用游标' }, 'exact');
      expect(cursor().seen).not.toContain(reply.message_id);
      await h.pushSubscriptions([groupSubscription, { ...groupSubscription, filters: [
        ...groupSubscription.filters, { field: 'thread_id', operator: 'equals', value: threadId },
      ] }]);
      await h.context.FeishuFollow._pollOnce();
      const sent = h.routineCalls.filter(r => r.action === 'publish')
        .map(r => (r.event as { data: { message_id: string } }).data.message_id);
      expect(sent).toEqual([reply.message_id]);
    } finally {
      h.dispose();
    }
  });

  it('resumes large thread backlog from saved ascending pages after restart', async () => {
    const at = 1_796_040_000_000;
    const chatId = 'oc_long';
    const threadId = 'omt_long';
    const key = 'thread:' + threadId;
    const subscription = [{ events: ['im.message.received'], filters: [
      { field: 'chat_id', operator: 'equals', value: chatId },
      { field: 'thread_id', operator: 'equals', value: threadId },
    ] }];
    const files = new Map([['follow/cursors.json', JSON.stringify({ [key]: { lastMs: at, seen: [] } })]]);
    function harness() {
      return createFollowHarness({
        files, now: () => at + 30000,
        fetchHandler: ({ url: raw }) => {
          const url = new URL(raw);
          if (!url.pathname.endsWith('/messages')) return undefined;
          const asc = url.searchParams.get('sort_type') === 'ByCreateTimeAsc';
          const page = Number(url.searchParams.get('page_token') || 0);
          const ordinal = asc ? page + 1 : 12 - page;
          const items = [{ message_id: 'om_page' + ordinal, chat_id: chatId, create_time: String(at + ordinal * 1000),
            sender: { id: 'ou_other' } }];
          return { ok: true, status: 200, body: JSON.stringify({ code: 0, data: {
            items, has_more: page < 11, page_token: String(page + 1),
          } }) };
        },
      });
    }
    const published = (h: ReturnType<typeof harness>) => h.routineCalls.filter(r => r.action === 'publish')
      .map(r => (r.event as { data: { message_id: string } }).data.message_id);
    const cursor = () => JSON.parse(files.get('follow/cursors.json')!)[key];
    const first = harness();
    let second: typeof first | undefined;
    try {
      await first.pushSubscriptions(subscription);
      expect(cursor()).toMatchObject({ catchUpPage: '', lastMs: at });
      expect(published(first)).toEqual([]);
      await first.context.FeishuFollow._pollOnce();
      expect(cursor()).toMatchObject({ catchUpPage: '10', lastMs: at + 10000 });
      expect(published(first)).toEqual(Array.from({ length: 10 }, (_, index) => 'om_page' + (index + 1)));
      first.dispose();

      second = harness();
      await second.pushSubscriptions(subscription);
      expect(cursor().catchUpPage).toBeUndefined();
      expect(cursor().lastMs).toBe(at + 12000);
      await second.context.FeishuFollow._pollOnce();
      expect(published(second)).toEqual(['om_page11', 'om_page12']);
    } finally {
      first.dispose();
      second?.dispose();
    }
  });

  it('uses a bounded topic set, slows down over time, and delays a rate-limited scope while exposing the error', async () => {
    const at = 1_796_040_000_000;
    let now = at;
    let limited = false;
    const chatId = 'oc_limits';
    const replies = Array.from({ length: 8 }, (_, i) => ({
      message_id: 'om_root' + i, thread_id: 'omt_root' + i, create_time: String(at - 10_000 + i), chat_id: chatId,
    }));
    const h = createFollowHarness({
      now: () => now,
      fetchHandler: (req) => {
        const url = new URL(req.url);
        if (!url.pathname.endsWith('/messages')) return undefined;
        const chat = url.searchParams.get('container_id_type') === 'chat';
        if (chat && limited) return { ok: true, status: 429, body: JSON.stringify({ code: 99991400 }) };
        return { ok: true, status: 200, body: JSON.stringify({ code: 0,
          data: { items: chat ? replies : [], has_more: false } }) };
      },
    });
    try {
      await h.callTool('follow_card', { chat_id: chatId, target_name: '合成群', goal: '限流测试' }, 'limits');
      h.fetchRequests.length = 0;
      await h.pushSubscriptions([{ events: ['im.message.received'], filters: [
        { field: 'chat_id', operator: 'equals', value: chatId },
      ] }]);
      const history = (type: string) => h.fetchRequests.filter((r) => r.url.includes('container_id_type=' + type));
      expect(history('thread')).toHaveLength(4);
      expect(history('thread').map(r => new URL(r.url).searchParams.get('container_id')))
        .toEqual(['omt_root7', 'omt_root6', 'omt_root5', 'omt_root4']);
      h.fetchRequests.length = 0;
      now += 14_000;
      await h.context.FeishuFollow._pollOnce(false);
      expect(history('chat')).toHaveLength(0);
      now += 1000;
      limited = true;
      await h.context.FeishuFollow._pollOnce(false);
      expect(history('chat')).toHaveLength(1);
      expect(h.cards.at(-1)?.html).toContain('飞书请求限流');
      now += 15_000;
      await h.context.FeishuFollow._pollOnce(false);
      expect(history('chat')).toHaveLength(1);
      limited = false;
      now = at + 4 * 60_000;
      await h.context.FeishuFollow._pollOnce(false);
      expect(history('chat')).toHaveLength(2);
      expect(h.cards.at(-1)?.html).not.toContain('飞书请求限流');
      now += 15_000;
      await h.context.FeishuFollow._pollOnce(false);
      expect(history('chat')).toHaveLength(2);
      now += 45_000;
      await h.context.FeishuFollow._pollOnce(false);
      expect(history('chat')).toHaveLength(4); // increment and scheduled recent-root discovery
    } finally {
      h.dispose();
    }
  });

  it('keeps cursor before the first failed publish so failed messages are retried on the next poll without duplicating succeeded ones', async () => {
    const baseMs = 1_796_031_000_000;
    let step = 0;
    let failFirstMsgOnce = true;
    const h = createFollowHarness({
      routineHandler: (req) => {
        if (req.action === 'publish') {
          const mid = (req.event as { data?: { message_id?: string } })?.data?.message_id;
          if (mid === 'om_fail_t1' && failFirstMsgOnce) {
            failFirstMsgOnce = false;
            return { ok: false, message: 'host busy' };
          }
          return { ok: true, accepted: 1, duplicate: false };
        }
        return undefined;
      },
      fetchHandler: (req) => {
        if (!req.url.includes('/open-apis/im/v1/messages')) return undefined;
        if (step === 0) {
          return {
            ok: true,
            status: 200,
            headers: {},
            body: JSON.stringify({
              code: 0,
              data: {
                items: [{ message_id: 'om_init', chat_id: 'oc_retry', create_time: String(baseMs), msg_type: 'text', sender: { id: 'ou_other' }, body: { content: '{"text":"init"}' } }],
              },
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          headers: {},
          body: JSON.stringify({
            code: 0,
            data: {
              items: [
                { message_id: 'om_fail_t1', chat_id: 'oc_retry', create_time: String(baseMs + 2000), msg_type: 'text', sender: { id: 'ou_other' }, body: { content: '{"text":"T1"}' } },
                { message_id: 'om_ok_t2', chat_id: 'oc_retry', create_time: String(baseMs + 5000), msg_type: 'text', sender: { id: 'ou_other' }, body: { content: '{"text":"T2"}' } },
              ],
            },
          }),
        };
      },
    });
    try {
      await h.callTool('follow_card', { chat_id: 'oc_retry', goal: '失败重试测试' }, 'c-retry');
      step = 1;
      await h.pushSubscriptions([{ events: ['im.message.received'], filters: [{ field: 'chat_id', operator: 'equals', value: 'oc_retry' }] }]);

      // T1 失败后，游标不得越过 T1，T2 已入去重集
      const cursorsAfterFail = JSON.parse(h.files.get('follow/cursors.json') || '{}');
      expect(cursorsAfterFail['chat:oc_retry'].lastMs).toBe(baseMs);
      expect(cursorsAfterFail['chat:oc_retry'].seen).toContain('om_ok_t2');
      expect(cursorsAfterFail['chat:oc_retry'].seen).not.toContain('om_fail_t1');

      // 下一轮应重发 T1 且不重复发送 T2
      const beforeRetry = h.routineCalls.filter((r) => r.action === 'publish').length;
      await h.context.FeishuFollow._pollOnce();
      const retried = h.routineCalls
        .filter((r) => r.action === 'publish')
        .slice(beforeRetry)
        .map((r) => (r.event as { data: { message_id: string } }).data.message_id);
      expect(retried).toEqual(['om_fail_t1']);
    } finally {
      h.dispose();
    }
  });

  it('preserves shared cursor when a second task starts following the same chat so unread replies for task A are not swallowed', async () => {
    const baseMs = 1_796_032_000_000;
    let replyArrived = false;
    const h = createFollowHarness({
      fetchHandler: (req) => {
        if (!req.url.includes('/open-apis/im/v1/messages')) return undefined;
        const items = [
          { message_id: 'om_base', chat_id: 'oc_shared', create_time: String(baseMs), msg_type: 'text', sender: { id: 'ou_other' }, body: { content: '{"text":"base"}' } },
        ];
        if (replyArrived) {
          items.push({
            message_id: 'om_pending_for_a',
            chat_id: 'oc_shared',
            create_time: String(baseMs + 3000),
            msg_type: 'text',
            sender: { id: 'ou_other' },
            body: { content: '{"text":"给任务A的回复"}' },
          });
        }
        return {
          ok: true,
          status: 200,
          headers: {},
          body: JSON.stringify({ code: 0, data: { items } }),
        };
      },
    });
    try {
      await h.callTool('follow_card', { chat_id: 'oc_shared', goal: '任务A等待回复' }, 'c-shared-a', 'sess-a');

      // 任务A等待的回复已到达，尚未轮询；此时任务B为同一聊天新建跟进
      replyArrived = true;
      await h.callTool('follow_card', { chat_id: 'oc_shared', goal: '任务B新建跟进' }, 'c-shared-b', 'sess-b');

      await h.pushSubscriptions([{ events: ['im.message.received'], filters: [{ field: 'chat_id', operator: 'equals', value: 'oc_shared' }] }]);
      const publishedIds = h.routineCalls
        .filter((r) => r.action === 'publish')
        .map((r) => (r.event as { data: { message_id: string } }).data.message_id);
      expect(publishedIds).toContain('om_pending_for_a');
    } finally {
      h.dispose();
    }
  });

  it('does not mark cards paused/limit_reached or emit paused notification when schedule_pause fails, and retries on subsequent messages', async () => {
    const baseMs = 1_796_033_000_000;
    let pollStep = 0;
    let failPause = true;
    const h = createFollowHarness({
      schedulerHandler: (tool, args) => {
        if (tool === 'schedule_create' && (args.webhookTrigger as Record<string, unknown>)?.maxRuns !== undefined) {
          return mcpErr('INVALID_PARAMS', "Unrecognized key(s) in object: 'maxRuns'");
        }
        if (tool === 'schedule_pause' && failPause) {
          return mcpErr('INTERNAL', 'scheduler temporarily unavailable');
        }
        return undefined;
      },
      fetchHandler: (req) => {
        if (!req.url.includes('/open-apis/im/v1/messages')) return undefined;
        if (pollStep === 0) {
          return {
            ok: true,
            status: 200,
            headers: {},
            body: JSON.stringify({
              code: 0,
              data: { items: [{ message_id: 'om_s0', chat_id: 'oc_pause_err', create_time: String(baseMs), msg_type: 'text', sender: { id: 'ou_other' }, body: { content: '{"text":"0"}' } }] },
            }),
          };
        }
        if (pollStep === 1) {
          return {
            ok: true,
            status: 200,
            headers: {},
            body: JSON.stringify({
              code: 0,
              data: { items: [{ message_id: 'om_self_1', chat_id: 'oc_pause_err', create_time: String(baseMs + 2000), msg_type: 'text', sender: { id: 'ou_self_owner' }, body: { content: '{"text":"我来回一下"}' } }] },
            }),
          };
        }
        if (pollStep === 2) {
          return {
            ok: true,
            status: 200,
            headers: {},
            body: JSON.stringify({
              code: 0,
              data: { items: [{ message_id: 'om_self_2', chat_id: 'oc_pause_err', create_time: String(baseMs + 4000), msg_type: 'text', sender: { id: 'ou_self_owner' }, body: { content: '{"text":"我再补一句"}' } }] },
            }),
          };
        }
        if (pollStep === 3) {
          return {
            ok: true,
            status: 200,
            headers: {},
            body: JSON.stringify({
              code: 0,
              data: { items: [{ message_id: 'om_other_limit_1', chat_id: 'oc_pause_err', create_time: String(baseMs + 6000), msg_type: 'text', sender: { id: 'ou_other' }, body: { content: '{"text":"对方回复1"}' } }] },
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          headers: {},
          body: JSON.stringify({
            code: 0,
            data: { items: [{ message_id: 'om_other_limit_2', chat_id: 'oc_pause_err', create_time: String(baseMs + 8000), msg_type: 'text', sender: { id: 'ou_other' }, body: { content: '{"text":"对方回复2"}' } }] },
          }),
        };
      },
    });
    try {
      await h.callTool('follow_card', { chat_id: 'oc_pause_err', target_name: '测试群', goal: '暂停失败保护', max_turns: 1, pause_on_self_reply: true }, 'c-pause-err');

      // 首次本人回复时 schedule_pause 失败 → 卡片仍为 active，显示错误且不发「已自动暂停」通知
      pollStep = 1;
      await h.pushSubscriptions([{ events: ['im.message.received'], filters: [{ field: 'chat_id', operator: 'equals', value: 'oc_pause_err' }] }]);
      const savedAfterFail = JSON.parse(h.files.get('follow/cards/c-pause-err.json') || '{}');
      expect(savedAfterFail.stage).toBe('active');
      expect(String(savedAfterFail.note)).toContain('自动暂停调度失败');
      expect(h.notifies).toHaveLength(0);

      // 调度恢复后再次收到本人回复 → 重试暂停成功，切换为 paused 并发出通知
      failPause = false;
      pollStep = 2;
      await h.context.FeishuFollow._pollOnce();
      const savedAfterOk = JSON.parse(h.files.get('follow/cards/c-pause-err.json') || '{}');
      expect(savedAfterOk.stage).toBe('paused');
      expect(savedAfterOk.pauseReason).toBe('self_reply');
      expect(h.notifies).toHaveLength(1);

      // 对称路径：旧宿主本地轮次熔断暂停失败时同样保持 active，不假报 limit_reached
      await h.callTool('follow_card', { card_id: 'c-pause-err', auto_start: true }, 'c-pause-err-resume');
      failPause = true;
      pollStep = 3;
      await h.pushSubscriptions([{ events: ['im.message.received'], filters: [{ field: 'chat_id', operator: 'equals', value: 'oc_pause_err' }] }]);
      const savedAfterLimitFail = JSON.parse(h.files.get('follow/cards/c-pause-err.json') || '{}');
      expect(savedAfterLimitFail.stage).toBe('active');
      expect(String(savedAfterLimitFail.note)).toContain('自动暂停调度失败');

      failPause = false;
      pollStep = 4;
      await h.context.FeishuFollow._pollOnce();
      const savedAfterLimitOk = JSON.parse(h.files.get('follow/cards/c-pause-err.json') || '{}');
      expect(savedAfterLimitOk.stage).toBe('limit_reached');
    } finally {
      h.dispose();
    }
  });

  it('syncs config changes to existing schedule when follow_card is called with auto_start=true on paused or active cards', async () => {
    const h = createFollowHarness();
    try {
      await h.callTool('follow_card', {
        chat_id: 'oc_sync_cfg',
        target_name: '同步测试',
        goal: '原目标',
        auto_reply: true,
        max_turns: 5,
      }, 'c-sync');

      // 正在运行时带 auto_start=true 修改 max_turns → 写入调度而不被旧快照覆盖
      const updatedActive = await h.callTool('follow_card', {
        card_id: 'c-sync',
        auto_start: true,
        max_turns: 12,
      }, 'c-sync-upd1');
      expect(updatedActive.ok).toBe(true);
      expect(updatedActive.result).toMatchObject({ max_turns: 12, stage: 'active' });

      // 暂停后恢复时同时传 auto_start=true 与 auto_reply=false → 先更新调度 prompt 再恢复
      await h.clickCard('c-sync', 'flw:pause');
      const resumed = await h.callTool('follow_card', {
        card_id: 'c-sync',
        auto_start: true,
        auto_reply: false,
      }, 'c-sync-upd2');
      expect(resumed.ok).toBe(true);
      expect(resumed.result).toMatchObject({ stage: 'active', auto_reply: false, auto_started: true });

      const schedId = [...h.schedules.keys()][0];
      const sched = h.schedules.get(schedId)!;
      expect(String(sched.prompt)).toContain('如需再次发飞书追问先向用户确认');
      expect((sched.webhookTrigger as { maxRuns?: number })?.maxRuns).toBe(12);
    } finally {
      h.dispose();
    }
  });

  it('serializes index writes, preserves live cards beyond 60 entries, propagates settings write errors, resolves thread-only anchors, and releases locks', async () => {
    let failSettingsWrite = false;
    const h = createFollowHarness({
      fsHandler: async (req, files) => {
        if (req.op === 'write' && req.path === 'follow/settings.json' && failSettingsWrite) {
          return { ok: false, message: 'disk full' };
        }
        if (req.op === 'read' && req.path === 'follow/index.json') {
          await new Promise((r) => setTimeout(r, 5));
          return files.has(req.path) ? { ok: true, content: files.get(req.path) } : { ok: false, errorCode: 'NOT_FOUND' };
        }
        return undefined;
      },
      fetchHandler: (req) => {
        if (req.url.includes('container_id_type=thread') && req.url.includes('container_id=omt_only_1')) {
          return {
            ok: true,
            status: 200,
            headers: {},
            body: JSON.stringify({
              code: 0,
              data: {
                items: [{ message_id: 'om_in_thread', chat_id: 'oc_from_thread', thread_id: 'omt_only_1', create_time: String(Date.now()), msg_type: 'text', sender: { id: 'ou_other' }, body: { content: '{"text":"hi"}' } }],
              },
            }),
          };
        }
        return undefined;
      },
    });
    try {
      // 1. 单独传 thread_id 能自动解析 chat_id
      const threadOnly = await h.callTool('follow_card', {
        thread_id: 'omt_only_1',
        goal: '仅传话题ID跟进',
      }, 'c-thread-only');
      expect(threadOnly.ok).toBe(true);
      expect(threadOnly.result).toMatchObject({ chat_id: 'oc_from_thread', thread_id: 'omt_only_1', stage: 'active' });

      // 2. 并发写不同卡片不会互相覆盖共用索引
      await Promise.all([
        h.callTool('follow_card', { chat_id: 'oc_conc_1', goal: '并发1', auto_start: false }, 'c-conc-1'),
        h.callTool('follow_card', { chat_id: 'oc_conc_2', goal: '并发2', auto_start: false }, 'c-conc-2'),
        h.callTool('follow_card', { chat_id: 'oc_conc_3', goal: '并发3', auto_start: false }, 'c-conc-3'),
      ]);
      const idxAfterConc = JSON.parse(h.files.get('follow/index.json') || '{"cards":[]}').cards;
      const concIds = idxAfterConc.map((c: { id: string }) => c.id);
      expect(concIds).toEqual(expect.arrayContaining(['c-thread-only', 'c-conc-1', 'c-conc-2', 'c-conc-3']));

      // 3. 写入超过 60 张已完成历史卡后，仍在运行中的旧卡不会被截断删除
      for (let i = 0; i < 65; i++) {
        const cid = 'c-hist-' + i;
        await h.callTool('follow_card', { chat_id: 'oc_h_' + i, goal: '历史' + i, auto_start: false }, cid);
        await h.callTool('follow_card', { card_id: cid, finish: true }, cid + '-fin');
      }
      const idxAfterPrune = JSON.parse(h.files.get('follow/index.json') || '{"cards":[]}').cards;
      expect(idxAfterPrune.some((c: { id: string }) => c.id === 'c-thread-only')).toBe(true);

      // 4. 设置写入失败时如实返回错误，不假报成功
      failSettingsWrite = true;
      const failedSave = await h.callTool('set_follow_settings', { auto_start: false }, 'set-fail');
      expect(failedSave.ok).toBe(false);
      await h.clickCard('c-thread-only', 'flw:toggle:autoStart');
      expect(String(h.cards.at(-1)?.html)).toContain('保存默认设置失败');

      // 5. 锁表在所有操作完成后清空无泄漏
      await new Promise((r) => setTimeout(r, 0));
      expect(h.context.FeishuFollow._getLockCount()).toBe(0);
    } finally {
      h.dispose();
    }
  });

  it('rebuilds a deleted schedule when an active card receives config changes with auto_start=true and never leaves active without a schedule', async () => {
    const h = createFollowHarness();
    try {
      await h.callTool('follow_card', {
        chat_id: 'oc_recreate',
        target_name: '重建测试',
        goal: '原目标',
        max_turns: 5,
      }, 'c-recreate');
      const oldSchedId = [...h.schedules.keys()][0];
      expect(oldSchedId).toBeTruthy();

      // 外部手动删除了原调度
      h.schedules.delete(oldSchedId);

      // 同时传配置变更与 auto_start=true → 必须重建新调度，绝不留下 scheduleId=null 的假 active
      const rebuilt = await h.callTool('follow_card', {
        card_id: 'c-recreate',
        auto_start: true,
        max_turns: 9,
        auto_reply: true,
      }, 'c-recreate-upd');
      expect(rebuilt.ok).toBe(true);
      expect(rebuilt.result).toMatchObject({
        stage: 'active',
        following: true,
        auto_started: true,
        max_turns: 9,
        auto_reply: true,
      });
      const newSchedId = (rebuilt.result as { schedule_id?: string }).schedule_id;
      expect(newSchedId).toBeTruthy();
      expect(newSchedId).not.toBe(oldSchedId);
      expect(h.schedules.has(String(newSchedId))).toBe(true);

      // 若未传 auto_start=true 且原调度已被删除 → 如实标记为 stopped
      h.schedules.delete(String(newSchedId));
      const stopped = await h.callTool('follow_card', {
        card_id: 'c-recreate',
        max_turns: 7,
      }, 'c-recreate-stopped');
      expect(stopped.ok).toBe(true);
      expect(stopped.result).toMatchObject({
        stage: 'stopped',
        following: false,
      });
      expect((stopped.result as { schedule_id?: string }).schedule_id).toBeUndefined();
    } finally {
      h.dispose();
    }
  });

  it('rolls back newly created or resumed schedules when saving the card or index fails', async () => {
    let failCardWriteAfterInit = false;
    let failIndexWrite = false;
    let cardWriteCount = 0;
    const h = createFollowHarness({
      fsHandler: async (req) => {
        if (req.op === 'write' && req.path === 'follow/cards/c-rollback.json') {
          cardWriteCount++;
          if (failCardWriteAfterInit && cardWriteCount > 1) {
            return { ok: false, message: 'ENOSPC' };
          }
        }
        if (req.op === 'write' && req.path === 'follow/index.json' && failIndexWrite) {
          return { ok: false, message: 'ENOSPC' };
        }
        return undefined;
      },
    });
    try {
      // 1. 首次写入 ask 卡片成功，但 startFollowCore 保存 active 卡片失败 → 撤销刚创建的调度，卡片回到 ask 且带错误
      failCardWriteAfterInit = true;
      const created = await h.callTool('follow_card', {
        chat_id: 'oc_rollback',
        target_name: '回滚测试',
        goal: '磁盘满时撤销调度',
      }, 'c-rollback');
      expect(created.ok).toBe(true);
      expect(created.result).toMatchObject({
        stage: 'ask',
        following: false,
        auto_started: false,
      });
      expect(String((created.result as { error?: string }).error)).toContain('已自动撤销');
      expect(h.schedules.size).toBe(0);

      // 2. 卡片文件可写但索引写入失败 → 同样触发回滚并撤销刚创建的调度，不留下孤儿调度
      failCardWriteAfterInit = false;
      failIndexWrite = true;
      await h.clickCard('c-rollback', 'flw:start');
      expect(h.schedules.size).toBe(0);
      const diskAfterIndexFail = JSON.parse(h.files.get('follow/cards/c-rollback.json') || '{}');
      expect(diskAfterIndexFail.stage).toBe('ask');
      expect(diskAfterIndexFail.scheduleId).toBeNull();
      expect(String(diskAfterIndexFail.note)).toContain('已自动撤销');

      // 3. 存储恢复后正常启动与暂停，再模拟恢复时索引写入失败 → 自动回滚暂停原调度
      failIndexWrite = false;
      await h.clickCard('c-rollback', 'flw:start');
      expect(h.schedules.size).toBe(1);
      await h.clickCard('c-rollback', 'flw:pause');
      const schedId = [...h.schedules.keys()][0];
      expect(h.schedules.get(schedId)?.status).toBe('paused');

      failIndexWrite = true;
      await h.clickCard('c-rollback', 'flw:resume');
      expect(h.schedules.get(schedId)?.status).toBe('paused');
      const diskAfterResumeFail = JSON.parse(h.files.get('follow/cards/c-rollback.json') || '{}');
      expect(diskAfterResumeFail.stage).toBe('paused');
      expect(String(diskAfterResumeFail.note)).toContain('已自动恢复原暂停状态');
    } finally {
      h.dispose();
    }
  });

  it('syncs schedule filter when toggling pause_on_self_reply, persists pre-follow plugin sent IDs, and refreshes fast-poll window on send or manual refresh', async () => {
    const at = 1_796_050_000_000;
    let now = at;
    let pollItems: Array<Record<string, unknown>> = [];
    const h = createFollowHarness({
      now: () => now,
      fetchHandler: (req) => {
        if (req.url.includes('/open-apis/im/v1/messages') && req.method === 'POST') {
          return {
            ok: true,
            status: 200,
            headers: {},
            body: JSON.stringify({ code: 0, data: { message_id: 'om_pre_sent', chat_id: 'oc_fast' } }),
          };
        }
        if (req.url.includes('/open-apis/im/v1/messages') && (!req.method || req.method === 'GET')) {
          return {
            ok: true,
            status: 200,
            headers: {},
            body: JSON.stringify({ code: 0, data: { items: pollItems } }),
          };
        }
        return undefined;
      },
    });
    try {
      // 1. 先经插件发消息，再创建跟进卡 → sent.json 应在启动跟进时落盘，重启后依然识别为 from_plugin=true
      const sent = await h.callTool('call_tool', {
        name: 'im_send_message',
        args: { receive_id: 'oc_fast', receive_id_type: 'chat_id', content: '麻烦帮忙看一下权限' },
      }, 'send-pre');
      expect(sent.ok).toBe(true);

      await h.callTool('follow_card', {
        chat_id: 'oc_fast',
        target_name: '运维群',
        goal: '等待权限开通',
      }, 'card-fast');
      await vi.waitFor(() => expect(h.files.has('follow/sent.json')).toBe(true));
      expect(JSON.parse(h.files.get('follow/sent.json')!)).toHaveProperty('om_pre_sent');

      const schedId = [...h.schedules.keys()][0];
      const filtersOf = () =>
        ((h.schedules.get(schedId)?.webhookTrigger as { source: { sources: Array<{ filters: unknown[] }> } }).source.sources[0].filters);
      expect(filtersOf()).toEqual([
        { field: 'chat_id', operator: 'equals', value: 'oc_fast' },
        { field: 'from_plugin', operator: 'not-equals', value: 'true' },
      ]);

      // 2. 在卡片上切换「我亲自回复时自动暂停」→ 调度过滤器同步切到 from_self != true，再切回恢复 from_plugin != true
      await h.clickCard('card-fast', 'flw:toggle:pauseOnSelf');
      expect(filtersOf()).toEqual([
        { field: 'chat_id', operator: 'equals', value: 'oc_fast' },
        { field: 'from_self', operator: 'not-equals', value: 'true' },
      ]);
      await h.clickCard('card-fast', 'flw:toggle:pauseOnSelf');
      expect(filtersOf()).toEqual([
        { field: 'chat_id', operator: 'equals', value: 'oc_fast' },
        { field: 'from_plugin', operator: 'not-equals', value: 'true' },
      ]);

      // 3. 4 分钟后已降速为 60s 轮询；此时再发一条追问消息，应刷新快轮询窗口（15s 后即可检查）
      await h.pushSubscriptions([{ events: ['im.message.received'], filters: [{ field: 'chat_id', operator: 'equals', value: 'oc_fast' }] }]);
      now = at + 4 * 60_000;
      await h.context.FeishuFollow._pollOnce(false);
      h.fetchRequests.length = 0;

      // 未发消息时 15s 不触发（仍在 60s 档）
      now += 15_000;
      await h.context.FeishuFollow._pollOnce(false);
      expect(h.fetchRequests.filter((r) => r.url.includes('/open-apis/im/v1/messages'))).toHaveLength(0);

      // 经插件发一条追问后，快轮询窗口重置，15s 后立即可查
      await h.callTool('call_tool', {
        name: 'im_send_message',
        args: { receive_id: 'oc_fast', receive_id_type: 'chat_id', content: '补充下域名信息' },
      }, 'send-chase');
      h.fetchRequests.length = 0;
      now += 15_000;
      await h.context.FeishuFollow._pollOnce(false);
      expect(h.fetchRequests.filter((r) => r.url.includes('/open-apis/im/v1/messages'))).toHaveLength(1);

      // 4. 点「刷新状态」应立即拉取一次最新消息，即使尚未到下次轮询间隔
      h.fetchRequests.length = 0;
      pollItems = [{
        message_id: 'om_refresh_reply',
        chat_id: 'oc_fast',
        create_time: String(now + 1000),
        msg_type: 'text',
        sender: { id: 'ou_other', sender_type: 'user' },
        body: { content: JSON.stringify({ text: '配好了' }) },
      }];
      now += 2000;
      await h.clickCard('card-fast', 'flw:refresh');
      expect(h.routineCalls.some((r) => r.action === 'publish' && (r.event as { data?: { message_id?: string } })?.data?.message_id === 'om_refresh_reply')).toBe(true);
    } finally {
      h.dispose();
    }
  });

  it('retains unread plugin sent IDs across overnight or multi-day offline recovery without overwriting prior disk records on restart', async () => {
    const at = 1_796_060_000_000;
    let now = at;
    let sendSeq = 0;
    let pollItems: Array<Record<string, unknown>> = [];
    const mkHarness = (files?: Map<string, string>) => createFollowHarness({
      files,
      now: () => now,
      fetchHandler: (req) => {
        if (req.url.includes('/open-apis/im/v1/messages') && req.method === 'POST') {
          sendSeq++;
          return {
            ok: true,
            status: 200,
            headers: {},
            body: JSON.stringify({ code: 0, data: { message_id: 'om_plugin_' + sendSeq, chat_id: 'oc_offline' } }),
          };
        }
        if (req.url.includes('/open-apis/im/v1/messages') && (!req.method || req.method === 'GET')) {
          return {
            ok: true,
            status: 200,
            headers: {},
            body: JSON.stringify({ code: 0, data: { items: pollItems } }),
          };
        }
        return undefined;
      },
    });
    const first = mkHarness();
    let second: ReturnType<typeof mkHarness> | undefined;
    try {
      await first.callTool('follow_card', {
        chat_id: 'oc_offline',
        target_name: '值班群',
        goal: '离线恢复不误触发自身消息',
      }, 'card-offline');
      await first.pushSubscriptions([{
        events: ['im.message.received'],
        filters: [
          { field: 'chat_id', operator: 'equals', value: 'oc_offline' },
          { field: 'from_plugin', operator: 'not-equals', value: 'true' },
        ],
      }]);

      // 插件发出追问后，客户端在下次轮询前退出
      now = at + 60_000;
      const sent1 = await first.callTool('call_tool', {
        name: 'im_send_message',
        args: { receive_id: 'oc_offline', receive_id_type: 'chat_id', content: '请问进展如何？' },
      }, 'send-offline-1');
      expect(sent1.ok).toBe(true);
      await vi.waitFor(() => expect(JSON.parse(first.files.get('follow/sent.json') || '{}')).toHaveProperty('om_plugin_1'));
      first.dispose();

      // 8 天后客户端重启恢复（超过 1 小时且超过 7 天 TTL），且重启后立刻又发了一条消息
      now = at + 8 * 24 * 3600 * 1000;
      second = mkHarness(first.files);
      for (const [key, schedule] of first.schedules) second.schedules.set(key, schedule);
      await second.callTool('call_tool', {
        name: 'im_send_message',
        args: { receive_id: 'oc_offline', receive_id_type: 'chat_id', content: '重启后补发确认' },
      }, 'send-offline-2');

      pollItems = [
        {
          message_id: 'om_plugin_1',
          chat_id: 'oc_offline',
          create_time: String(at + 60_000),
          msg_type: 'text',
          sender: { id: 'ou_self_owner', sender_type: 'user' },
          body: { content: JSON.stringify({ text: '请问进展如何？' }) },
        },
        {
          message_id: 'om_plugin_2',
          chat_id: 'oc_offline',
          create_time: String(now),
          msg_type: 'text',
          sender: { id: 'ou_self_owner', sender_type: 'user' },
          body: { content: JSON.stringify({ text: '重启后补发确认' }) },
        },
        {
          message_id: 'om_manual_self',
          chat_id: 'oc_offline',
          create_time: String(now + 5000),
          msg_type: 'text',
          sender: { id: 'ou_self_owner', sender_type: 'user' },
          body: { content: JSON.stringify({ text: '我在飞书里手动回一句' }) },
        },
      ];

      await second.pushSubscriptions([{
        events: ['im.message.received'],
        filters: [
          { field: 'chat_id', operator: 'equals', value: 'oc_offline' },
          { field: 'from_plugin', operator: 'not-equals', value: 'true' },
        ],
      }]);

      const published = second.routineCalls
        .filter((r) => r.action === 'publish')
        .map((r) => (r.event as { data: { message_id: string; from_self: boolean; from_plugin: boolean } }).data);
      expect(published).toEqual([
        expect.objectContaining({ message_id: 'om_plugin_1', from_self: true, from_plugin: true }),
        expect.objectContaining({ message_id: 'om_plugin_2', from_self: true, from_plugin: true }),
        expect.objectContaining({ message_id: 'om_manual_self', from_self: true, from_plugin: false }),
      ]);

      // 游标越过旧消息且超过 7 天后，旧记录 om_plugin_1 被安全裁剪，新记录 om_plugin_2 保留
      const savedSent = JSON.parse(second.files.get('follow/sent.json') || '{}');
      expect(savedSent).not.toHaveProperty('om_plugin_1');
      expect(savedSent).toHaveProperty('om_plugin_2');
    } finally {
      first.dispose();
      second?.dispose();
    }
  });

  it('rolls back card and default settings when schedule_update fails on card toggles or follow_card updates', async () => {
    let failUpdate = false;
    const h = createFollowHarness({
      schedulerHandler: (tool) => {
        if (tool === 'schedule_update' && failUpdate) {
          return mcpErr('INTERNAL', 'scheduler update rejected');
        }
        return undefined;
      },
    });
    try {
      await h.callTool('follow_card', {
        chat_id: 'oc_sync_fail',
        target_name: '同步回滚测试',
        goal: '验证开关与调度一致',
        max_turns: 5,
        auto_reply: false,
        pause_on_self_reply: true,
      }, 'card-sync-fail');

      const schedId = [...h.schedules.keys()][0];
      const filtersOf = () =>
        ((h.schedules.get(schedId)?.webhookTrigger as { source: { sources: Array<{ filters: unknown[] }> } }).source.sources[0].filters);
      expect(filtersOf()).toEqual([
        { field: 'chat_id', operator: 'equals', value: 'oc_sync_fail' },
        { field: 'from_self', operator: 'not-equals', value: 'true' },
      ]);

      // 模拟 schedule_update 失败：点击切换 pauseOnSelf / turns / autoReply 必须回滚，不得与后台调度脱节
      failUpdate = true;
      await h.clickCard('card-sync-fail', 'flw:toggle:pauseOnSelf');
      const cardAfterPauseFail = JSON.parse(h.files.get('follow/cards/card-sync-fail.json') || '{}');
      const indexAfterPauseFail = JSON.parse(h.files.get('follow/index.json') || '{"cards":[]}').cards[0];
      expect(cardAfterPauseFail.pauseOnSelfReply).toBe(true);
      expect(indexAfterPauseFail.pauseOnSelfReply).toBe(true);
      expect(String(cardAfterPauseFail.note)).toContain('同步到后台调度失败');
      expect(h.files.has('follow/settings.json')).toBe(false);
      expect(filtersOf()).toEqual([
        { field: 'chat_id', operator: 'equals', value: 'oc_sync_fail' },
        { field: 'from_self', operator: 'not-equals', value: 'true' },
      ]);

      await h.clickCard('card-sync-fail', 'flw:turns:20');
      await h.clickCard('card-sync-fail', 'flw:toggle:autoReply');
      const cardAfterOtherFails = JSON.parse(h.files.get('follow/cards/card-sync-fail.json') || '{}');
      expect(cardAfterOtherFails.maxTurns).toBe(5);
      expect(cardAfterOtherFails.autoReply).toBe(false);

      // 对称路径：AI 经 follow_card 修改配置遇到 schedule_update 失败时同样回滚卡片与索引
      const toolFail = await h.callTool('follow_card', {
        card_id: 'card-sync-fail',
        pause_on_self_reply: false,
        max_turns: 10,
      }, 'card-sync-fail-tool');
      expect(toolFail.ok).toBe(true);
      expect(toolFail.result).toMatchObject({
        pause_on_self_reply: true,
        max_turns: 5,
      });
      expect(String((toolFail.result as { error?: string }).error)).toContain('同步到后台调度失败');

      // 调度恢复后再次切换 pauseOnSelf → 卡片、索引、默认设置与调度过滤器一致更新
      failUpdate = false;
      await h.clickCard('card-sync-fail', 'flw:toggle:pauseOnSelf');
      const cardAfterRecover = JSON.parse(h.files.get('follow/cards/card-sync-fail.json') || '{}');
      const indexAfterRecover = JSON.parse(h.files.get('follow/index.json') || '{"cards":[]}').cards[0];
      expect(cardAfterRecover.pauseOnSelfReply).toBe(false);
      expect(indexAfterRecover.pauseOnSelfReply).toBe(false);
      expect(cardAfterRecover.note).toBeNull();
      expect(filtersOf()).toEqual([
        { field: 'chat_id', operator: 'equals', value: 'oc_sync_fail' },
        { field: 'from_plugin', operator: 'not-equals', value: 'true' },
      ]);

      // 停止卡片若原本带有持久化 note，修改默认设置成功后应同步清盘，避免刷新回弹旧提示
      await h.clickCard('card-sync-fail', 'flw:stop');
      const stoppedRaw = JSON.parse(h.files.get('follow/cards/card-sync-fail.json') || '{}');
      stoppedRaw.note = '历史错误提示';
      h.files.set('follow/cards/card-sync-fail.json', JSON.stringify(stoppedRaw));
      await h.clickCard('card-sync-fail', 'flw:turns:10');
      expect(JSON.parse(h.files.get('follow/cards/card-sync-fail.json') || '{}').note).toBeNull();
    } finally {
      h.dispose();
    }
  });

  it('scopes flw:refresh to the clicked card, waits for an in-flight background poll instead of skipping, and awaits sent.json persistence before returning', async () => {
    const at = 1_796_070_000_000;
    let now = at;
    let releaseOtherPoll: (() => void) | null = null;
    let blockOtherOnce = false;
    let itemsA: Array<Record<string, unknown>> = [];
    let activeSubs: Array<{ events?: string[]; filters?: Array<{ field: string; operator: string; value: string }> }> = [];
    const h = createFollowHarness({
      now: () => now,
      routineHandler: (req) => {
        if (req.action === 'subscriptions') return { ok: true, subscriptions: activeSubs };
        return undefined;
      },
      fetchHandler: (req) => {
        if (req.url.includes('/open-apis/im/v1/messages') && req.method === 'POST') {
          return {
            ok: true,
            status: 200,
            headers: {},
            body: JSON.stringify({ code: 0, data: { message_id: 'om_sync_flush', chat_id: 'oc_a' } }),
          };
        }
        if (req.url.includes('/open-apis/im/v1/messages') && (!req.method || req.method === 'GET')) {
          const u = new URL(req.url);
          const cid = u.searchParams.get('container_id');
          if (cid === 'oc_b' && blockOtherOnce) {
            blockOtherOnce = false;
            return new Promise((resolve) => {
              releaseOtherPoll = () => resolve({
                ok: true,
                status: 200,
                headers: {},
                body: JSON.stringify({ code: 0, data: { items: [] } }),
              });
            });
          }
          return {
            ok: true,
            status: 200,
            headers: {},
            body: JSON.stringify({ code: 0, data: { items: cid === 'oc_a' ? itemsA : [] } }),
          };
        }
        return undefined;
      },
    });
    try {
      // 1. 先发消息再启动跟进 → startFollowCore 返回时 sent.json 必须已同步落盘（无需额外等待）
      await h.callTool('call_tool', {
        name: 'im_send_message',
        args: { receive_id: 'oc_a', receive_id_type: 'chat_id', content: '同步落盘测试' },
      }, 'send-sync-1');
      await h.callTool('follow_card', { chat_id: 'oc_a', target_name: '群 A', goal: '目标 A' }, 'card-a');
      expect(JSON.parse(h.files.get('follow/sent.json') || '{}')).toHaveProperty('om_sync_flush');

      await h.callTool('follow_card', { chat_id: 'oc_b', target_name: '群 B', goal: '目标 B' }, 'card-b');
      activeSubs = [
        { events: ['im.message.received'], filters: [{ field: 'chat_id', operator: 'equals', value: 'oc_a' }] },
        { events: ['im.message.received'], filters: [{ field: 'chat_id', operator: 'equals', value: 'oc_b' }] },
      ];
      await h.pushSubscriptions(activeSubs);

      // 2. 单独点击群 A 的「刷新状态」→ 只拉取 oc_a，不得强刷无关群 oc_b
      h.fetchRequests.length = 0;
      now += 1000;
      await h.clickCard('card-a', 'flw:refresh');
      const refreshedContainers = h.fetchRequests
        .filter((r) => r.url.includes('/open-apis/im/v1/messages'))
        .map((r) => new URL(r.url).searchParams.get('container_id'));
      expect(refreshedContainers).toEqual(['oc_a']);

      // 3. 后台非 force 轮询正在拉取 oc_b 且已跳过尚未到期的 oc_a 时，点群 A 刷新不得静默跳过
      now += 14_500; // oc_b 已满 15s（上次在 at），oc_a 距上次刷新仅 14.5s 未到期
      blockOtherOnce = true;
      itemsA = [{
        message_id: 'om_a_concurrent',
        chat_id: 'oc_a',
        create_time: String(now + 500),
        msg_type: 'text',
        sender: { id: 'ou_other', sender_type: 'user' },
        body: { content: JSON.stringify({ text: '并发刷新消息' }) },
      }];
      h.fetchRequests.length = 0;
      const bgPoll = h.context.FeishuFollow._pollOnce(false);
      await vi.waitFor(() => expect(releaseOtherPoll).not.toBeNull());
      const refreshClick = h.clickCard('card-a', 'flw:refresh');
      releaseOtherPoll!();
      await Promise.all([bgPoll, refreshClick]);
      expect(h.routineCalls.some((r) =>
        r.action === 'publish' && (r.event as { data?: { message_id?: string } })?.data?.message_id === 'om_a_concurrent'
      )).toBe(true);
    } finally {
      h.dispose();
    }
  });
});

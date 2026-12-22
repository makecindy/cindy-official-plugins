/**
 * 飞书插件的装配级冒烟(node vm 加载清单声明的运行文件 + 假 cindy 环境驱动)。
 *
 * 护住什么:精品 + 直通操作的注册完整性、两段式目录形态、
 * 空参/深参调用不出现装配级错误(is not defined / Cannot read)、gop 路径
 * 模板缺参报错、票据语义(save_dir / dir / attachments)的引导话术、以及
 * manifest 与运行文件的一致性(secret source / 元工具名)。
 * 端点级行为对齐老 MCP 由移植时逐条核对保证,这里不重复断言。
 */
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createContext, Script } from 'node:vm';
import { beforeAll, describe, expect, it, vi } from 'vitest';

// 插件行为测试(2026-07-22 从主仓迁入本插件仓)。只测 feishu 自己的装配
// 与运行时行为,不依赖基座:原主仓版首个「ghost.json 过 validateGhostManifest」
// 一节因依赖基座校验器,迁移时移除——manifest 合法性由 Cindy 装载/打包时校验。
// runner:根 package.json 的 vitest devDependency + `pnpm test:feishu`;
// PR workflow 在 feishu 变更时用 `pnpm install --frozen-lockfile` 后真实执行本套件。

const ghostDir = new URL('../../feishu/', import.meta.url);
const ghostManifest = JSON.parse(readFileSync(new URL('ghost.json', ghostDir), 'utf8')) as {
  entry: string;
  id?: string;
  network?: { secrets?: Array<{ key?: string; oauth?: { scopes?: string[] } }> };
  tools?: Array<{ name?: string; description?: string; parameters?: { properties?: Record<string, unknown> } }>;
};
const runtime = readFileSync(new URL(ghostManifest.entry, ghostDir), 'utf8');

type HostMessageHandler = (message: Record<string, unknown>) => Promise<void>;

interface SentMessage {
  type: string;
  ok?: boolean;
  callId?: string;
  result?: Record<string, unknown>;
  message?: string;
  [k: string]: unknown;
}

interface FetchRequest {
  url: string;
  method?: string;
  body?: string;
  as?: string;
  upload?: { hashes?: string[]; handoff?: string[]; field?: string; fields?: Record<string, string> };
  uploadDir?: { token: string; fileField?: string; fields?: Record<string, string> };
  saveTo?: { token: string; filename?: string };
  [k: string]: unknown;
}

interface ScopeReportRequest {
  url: string;
  method?: string;
  body?: string;
}

function createHarness(
  fetchOverride?: (request: FetchRequest) => unknown | undefined,
  scopeReportOverride?: (request: ScopeReportRequest) => unknown | undefined,
) {
  let handler: HostMessageHandler | undefined;
  const sent: SentMessage[] = [];
  const requests: FetchRequest[] = [];
  const scopeReports: ScopeReportRequest[] = [];
  let kv: Record<string, unknown> = {};
  const cindy = {
    onHostMessage: (next: HostMessageHandler) => { handler = next; },
    send: vi.fn(async (message: SentMessage) => {
      sent.push(message);
      if (message.type === 'fs-request') {
        return { ok: true, op: 'write', path: message.path, bytes: 1 };
      }
      return { ok: true };
    }),
    fetch: vi.fn(async (request: FetchRequest) => {
      requests.push(request);
      const overridden = fetchOverride?.(request);
      if (overridden !== undefined) return overridden;
      if (request.as === 'media') {
        return { ok: true, status: 200, media: { url: 'cindy-media://blobs/x.png', hash: 'a'.repeat(64), ext: '.png' } };
      }
      if (request.as === 'file') {
        return { ok: true, status: 200, file: { file_name: 'f.bin', bytes: 3 } };
      }
      return {
        ok: true, status: 200, headers: {},
        body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [], has_more: false } }),
      };
    }),
  };
  const context = createContext({
    cindy,
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    Intl, Date, JSON, Math, Promise, URL,
    atob, btoa, TextDecoder, TextEncoder, Uint8Array, crypto: webcrypto,
    BroadcastChannel: class {
      name: string;
      constructor(name: string) { this.name = name; }
      postMessage() {}
      addEventListener() {}
      removeEventListener() {}
    },
    fetch: async (url: string, init?: { method?: string; body?: string }) => {
      if (url === '/kv') {
        if (init?.method === 'PUT' || init?.method === 'POST') {
          kv = JSON.parse(init.body ?? '{}');
          return { ok: true, status: 204, json: async () => ({}) };
        }
        return { ok: true, status: 200, json: async () => kv };
      }
      const request = { url, method: init?.method, body: init?.body };
      scopeReports.push(request);
      const overridden = scopeReportOverride?.(request);
      if (overridden !== undefined) return overridden;
      return { json: async () => ({}), status: 204 };
    },
  });
  new Script(runtime, { filename: 'feishu/' + ghostManifest.entry }).runInContext(context);
  if (!handler) throw new Error('onHostMessage 未注册');
  const call = async (tool: string, args: Record<string, unknown>) => {
    const before = sent.length;
    await handler!({ type: 'tool-call', tool, args, callId: 'test-call-1234' });
    const results = sent.slice(before).filter((m) => m.type === 'tool-result');
    expect(results).toHaveLength(1);
    return results[0];
  };
  return { call, sent, requests, scopeReports, context };
}

function avatarHarness(userAgent: string) {
  class Element {
    children: Element[] = []; dataset: Record<string, string> = {}; parentNode: Element | null = null;
    events: Record<string, () => void> = {}; className = ''; src = ''; value = ''; referrerPolicy = '';
    set textContent(v: string) { this.value = v; this.children = []; }
    get textContent() { return this.value; }
    get firstChild() { return this.children[0]; }
    appendChild(e: Element) { this.children.push(e); e.parentNode = this; }
    replaceChild(e: Element, old: Element) { this.children[this.children.indexOf(old)] = e; old.parentNode = null; e.parentNode = this; }
    addEventListener(k: string, fn: () => void) { this.events[k] = fn; }
    querySelectorAll() { return this.children; }
  }
  const elements = Object.fromEntries(['accounts', 'accounts-empty', 'status', 'connect', 'test', 'save-client', 'use-org',
    'org-select', 'org-panel', 'org-state', 'org-actions', 'personal-panel', 'client-state', 'app-id', 'app-secret',
    'copy-redirect', 'copy-scopes', 'redirect-uri', 'scope-preview'].map(k => [k, new Element()]));
  const accounts = ['a', 'b'].map(id => ({ id, label: '同名', isDefault: id === 'a', status: 'connected', avatarDataUrl: 'data:image/png;base64,host-' + id }));
  const messages: any[] = [];
  const listeners = new Set<(ev: any) => unknown>();
  const intervals: ReturnType<typeof setInterval>[] = [], timeouts: ReturnType<typeof setTimeout>[] = [];
  const ctx = createContext({
    URL, Date, navigator: { userAgent }, clearTimeout, clearInterval,
    setTimeout: (fn: () => void, ms: number) => { const t = setTimeout(fn, ms); timeouts.push(t); return t; },
    setInterval: (fn: () => void, ms: number) => { const t = setInterval(fn, ms); intervals.push(t); return t; },
    document: { documentElement: {}, querySelectorAll: () => [], getElementById: (id: string) => elements[id], createElement: () => new Element() },
    fetch: async (url: string) => ({
      status: 200,
      json: async () => url === '/oauth' ? [{ key: 'feishu_account', clientConfigured: true, accounts }]
        : url === '/app-context' ? { ok: true, context: { locale: 'zh-CN' } } : {},
    }),
    // 组织发现与头像无关: 立即回空结果, 不让它的重发定时器混进头像断言。
    BroadcastChannel: class { postMessage(m: any) { if (m && m.type === 'org-discover') { queueMicrotask(() => listeners.forEach(fn => fn({ data: { type: 'org-discover-result', reqId: m.reqId, orgs: [] } }))); return; } messages.push(m); } addEventListener(_k: string, fn: any) { listeners.add(fn); } removeEventListener(_k: string, fn: any) { listeners.delete(fn); } },
  });
  new Script(readFileSync(new URL('settings.js', ghostDir), 'utf8')).runInContext(ctx);
  return { elements, accounts, messages, listeners,
    reply: (data: unknown) => Promise.all([...listeners].map(fn => fn({ data }))),
    dispose: () => { intervals.forEach(clearInterval); timeouts.forEach(clearTimeout); },
  };
}


describe('builtin feishu ghost', () => {

  it.each([
    ['Cindy/0.1.73', false], ['Cindy/0.1.74', true], ['Cindy/0.1.100', true],
    ['Cindy/0.2.0', true], ['Cindy/1.0.0', true], ['Cindy/0.1.74+build.1', true],
    ['Cindy/0.1.74-beta.1', false], ['Cindy/0.0.0', false], ['', false],
    ['Electron/40.0.0', false], ['Cindy/broken', false], ['NotCindy/9.0.0', false],
  ])('头像版本门禁 %s → %s', async (ua, enabled) => {
    const h = avatarHarness(ua);
    await vi.waitFor(() => expect(h.elements.accounts.children).toHaveLength(2));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(h.messages.length > 0).toBe(enabled);
    expect(h.elements.accounts.children[0].firstChild.src).toBe('data:image/png;base64,host-a');
    h.dispose();
  });

  it('HTTPS 按账号显示，加载失败退回 Host，同名账号不会串头像', async () => {
    const h = avatarHarness('Cindy/0.1.74');
    await vi.waitFor(() => expect(h.messages).toHaveLength(2));
    const b = h.messages.find(m => m.accountId === 'b');
    await h.reply({ ...b, type: 'account-avatar-result', avatarUrl: 'https://example.com/b.png' });
    const rows = h.elements.accounts.children;
    expect(rows[0].firstChild.src).toBe('data:image/png;base64,host-a');
    expect(rows[1].firstChild.src).toBe('https://example.com/b.png');
    expect(rows[1].firstChild.referrerPolicy).toBe('no-referrer');
    rows[1].firstChild.events.error();
    expect(rows[1].firstChild.src).toBe('data:image/png;base64,host-b');
    h.dispose();
  });

  it.each(['', 'http://example.com/a.png', 'javascript:alert(1)', 'https://user:pass@example.com/a.png'])(
    '头像 URL 不可用时保留 Host: %s', async url => {
      const h = avatarHarness('Cindy/0.1.74');
      await vi.waitFor(() => expect(h.messages).toHaveLength(2));
      await h.reply({ ...h.messages[0], type: 'account-avatar-result', avatarUrl: url });
      expect(h.elements.accounts.children[0].firstChild.src).toBe('data:image/png;base64,host-a');
      h.dispose();
    });

  it('账号断开后丢弃旧头像响应', async () => {
    const h = avatarHarness('Cindy/0.1.74');
    await vi.waitFor(() => expect(h.messages).toHaveLength(2));
    h.accounts.splice(0, 1);
    await h.reply({ ...h.messages[0], type: 'account-avatar-result', avatarUrl: 'https://example.com/a.png' });
    expect(h.elements.accounts.children[0].firstChild.src).toBe('data:image/png;base64,host-a');
    h.dispose();
  });

  it('没有 Host 头像时，HTTPS 失败回到首字；过期账号不查询', async () => {
    const h = avatarHarness('Mozilla/5.0 Cindy/0.1.74 Chrome/140.0.0 Electron/38.0.0');
    h.accounts[0].avatarDataUrl = '';
    h.accounts[1].status = 'expired';
    await vi.waitFor(() => expect(h.messages).toHaveLength(1));
    await h.reply({ ...h.messages[0], type: 'account-avatar-result', avatarUrl: 'https://example.com/a.png' });
    const row = h.elements.accounts.children[0];
    expect(row.firstChild.src).toBe('https://example.com/a.png');
    row.firstChild.events.error();
    expect(row.firstChild.className).toBe('avatar-fallback');
    h.dispose();
  });

  it('头像查询超时清理订阅并保留 Host', async () => {
    vi.useFakeTimers();
    const h = avatarHarness('Cindy/0.1.74');
    try {
      await vi.advanceTimersByTimeAsync(10001);
      expect(h.listeners.size).toBe(0);
      expect(h.elements.accounts.children[0].firstChild.src).toBe('data:image/png;base64,host-a');
    } finally { h.dispose(); vi.useRealTimers(); }
  });

  it('静默头像查询绑定账号且去重，无连接通知', async () => {
    const h = createHarness(() => ({ ok: true, status: 200, body: JSON.stringify({ code: 0, data: { avatar_thumb: 'https://example.com/a.png' } }) }));
    const messages: any[] = [];
    h.context.bc.postMessage = (m: unknown) => messages.push(m);
    const event = { data: { type: 'account-avatar', reqId: 'avatar-a', accountId: 'a' } };
    h.context.bc.onmessage(event);
    h.context.bc.onmessage(event);
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0].authAccount).toBe('a');
    expect(messages[0]).toMatchObject({ accountId: 'a', avatarUrl: 'https://example.com/a.png' });
    expect(h.sent).toHaveLength(0);
  });

  it('头像查询网络失败返回空地址，不影响连接', async () => {
    const h = createHarness(() => { throw new Error('offline'); });
    const messages: any[] = [];
    h.context.bc.postMessage = (m: unknown) => messages.push(m);
    h.context.bc.onmessage({ data: { type: 'account-avatar', reqId: 'avatar-a', accountId: 'a' } });
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    expect(messages[0].avatarUrl).toBe('');
    expect(h.sent).toHaveLength(0);
  });

  let harness: ReturnType<typeof createHarness>;
  let allNames: string[] = [];

  beforeAll(async () => {
    harness = createHarness();
    const overview = await harness.call('list_tools', {});
    expect(overview.ok).toBe(true);
    const categories = Object.keys((overview.result as { categories: Record<string, unknown> }).categories);
    for (const category of categories) {
      if (category === 'help') {
        const help = await harness.call('list_tools', { category });
        expect(help.ok).toBe(true);
        expect((help.result as { tools: string[] }).tools).toEqual([
          'help_prepare', 'help_attach_invitation', 'help_get', 'help_record_answer',
        ]);
        continue; // Independent top-level tools.
      }
      let page = 1;
      for (;;) {
        const r = await harness.call('list_tools', { category, page });
        expect(r.ok, `list_tools(${category})`).toBe(true);
        const result = r.result as {
          recommended: Array<{ name: string }>;
          more: { tools: Array<{ name: string }>; has_more: boolean; next_page?: number };
        };
        allNames.push(...result.recommended.map((t) => t.name));
        allNames.push(...result.more.tools.map((t) => t.name));
        if (!result.more.has_more) break;
        page = result.more.next_page!;
      }
    }
  });

  it('两段式目录:精品 + 直通 操作注册完整,无重名', () => {
    expect(allNames).toHaveLength(315);
    expect(new Set(allNames).size).toBe(315);
    // 精品面抽查(每类目至少一个老 MCP 同名工具在场)。
    for (const name of [
      'whoami', 'read_by_url', 'search_and_read', 'media_download', 'meeting_content',
      'docx_read', 'docx_create', 'docx_upload_image', 'wiki_read', 'bitable_list_records',
      'sheet_read_range', 'sheet_merge_cells', 'sheet_set_column_width', 'sheet_set_range_style', 'sheet_insert_cell_media',
      'im_send_message', 'im_send_app_message', 'im_prepare_bot_message', 'im_upload_file', 'contact_search',
      'calendar_create_event', 'approval_definitions_search', 'approval_definition_get',
    ]) {
      expect(allNames, name).toContain(name);
    }
  });

  it('全部操作空参调用不出现装配级错误(is not defined / Cannot read)', async () => {
    for (const name of allNames) {
      const r = await harness.call('call_tool', { name, args: {} });
      const message = String(r.message ?? '');
      expect(message, `${name}: ${message}`).not.toMatch(/is not defined|Cannot read|undefined is not/);
    }
  });

  it('mail:OAuth scopes、工具元数据和使用规则完整', async () => {
    const scopes = ghostManifest.network?.secrets?.find((secret) => secret.key === 'feishu_account')?.oauth?.scopes ?? [];
    expect(scopes).toEqual(expect.arrayContaining([
      'mail:user_mailbox.message:readonly',
      'mail:user_mailbox.message.address:read',
      'mail:user_mailbox.message.body:read',
      'mail:user_mailbox.message.subject:read',
      'mail:user_mailbox.message:send',
      'mail:user_mailbox.message:modify',
      'mail:user_mailbox.folder:read',
      'mail:user_mailbox.folder:write',
      'mail:user_mailbox.rule:read',
      'mail:user_mailbox.rule:write',
      'mail:user_mailbox.mail_contact:read',
      'mail:user_mailbox.mail_contact:write',
      'mail:event',
      'mail:public_mailbox:readonly',
    ]));

    const listed = await harness.call('list_tools', { category: 'mail' });
    expect(listed.ok).toBe(true);
    const result = listed.result as {
      recommended: Array<{ name: string; description: string; rules?: string[]; write?: boolean }>;
      rules?: Record<string, string>;
    };
    const tool = (name: string) => result.recommended.find((entry) => entry.name === name);
    expect(result.recommended.map((entry) => entry.name).slice(0, 7)).toEqual([
      'mail_list_unread',
      'mail_list_important',
      'mail_get_message',
      'mail_draft_preview',
      'mail_send',
      'mail_schedule_send',
      'mail_send_scheduled',
    ]);
    expect(result.recommended).toHaveLength(67);
    expect(result.recommended.filter((entry) => entry.name.startsWith('mail_api_'))).toHaveLength(60);
    for (const name of ['mail_list_unread', 'mail_list_important', 'mail_get_message']) {
      expect(tool(name)?.rules).toEqual(['read']);
      expect(tool(name)?.write).toBeFalsy();
    }
    expect(tool('mail_draft_preview')?.write).toBeFalsy();
    expect(tool('mail_draft_preview')?.description).toContain('不会写入飞书草稿箱');
    expect(tool('mail_send')?.rules).toEqual(['mutation-confirm']);
    expect(tool('mail_send')?.write).toBe(true);
    expect(tool('mail_send')?.description).toContain('附件清单');
    expect(tool('mail_schedule_send')?.rules).toEqual(['mail-schedule']);
    expect(tool('mail_schedule_send')?.write).toBe(true);
    expect(tool('mail_send_scheduled')?.rules).toEqual(['mail-schedule']);
    expect(tool('mail_send_scheduled')?.write).toBe(true);
    for (const name of ['mail_api_mailbox_search', 'mail_api_draft_get', 'mail_api_template_get']) {
      expect(tool(name)?.rules).toEqual(['read']);
      expect(tool(name)?.write).toBeFalsy();
    }
    for (const name of ['mail_api_draft_create', 'mail_api_template_update', 'mail_api_sent_recall']) {
      expect(tool(name)?.rules).toEqual(['mutation-confirm']);
      expect(tool(name)?.write).toBe(true);
    }
    expect(Object.keys(result.rules ?? {}).sort()).toEqual(['mail-schedule', 'mutation-confirm', 'read']);
    expect(result.rules?.['mail-schedule']).toContain('schedule_create');
    expect(result.rules?.['mail-schedule']).toContain('recurring=false');
    expect(result.rules?.['mail-schedule']).toContain('不重复询问');
    expect(result.rules?.['mail-schedule']).toContain('不得自动重发');
  });

  it('mail:未读与重要邮件固定当前账号和官方筛选参数', async () => {
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/open-apis/mail/v1/user_mailboxes/me/messages')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ id: 'msg_1' }], has_more: false } }),
        };
      }
      return undefined;
    });

    const unread = await h.call('call_tool', { name: 'mail_list_unread', args: { page_size: 7, page_token: 'next-u' } });
    expect(unread.ok).toBe(true);
    expect(h.requests[0].url).toContain('/open-apis/mail/v1/user_mailboxes/me/messages?');
    expect(h.requests[0].url).toContain('page_size=7');
    expect(h.requests[0].url).toContain('page_token=next-u');
    expect(h.requests[0].url).toContain('only_unread=true');
    expect(h.requests[0].url).toContain('folder_id=INBOX');
    expect(h.requests[0].url).not.toContain('label_id=INBOX');

    const important = await h.call('call_tool', { name: 'mail_list_important', args: { page_size: 3 } });
    expect(important.ok).toBe(true);
    expect(h.requests[1].url).toContain('page_size=3');
    expect(h.requests[1].url).toContain('label_id=IMPORTANT');
    expect(h.requests[1].url).not.toContain('only_unread=');

    const invalid = await h.call('call_tool', { name: 'mail_list_unread', args: { page_size: 21 } });
    expect(invalid.ok).toBe(false);
    expect(String(invalid.message)).toContain('page_size 必须是 1 到 20 的整数');
    expect(h.requests).toHaveLength(2);
  });

  it('mail_get_message:编码 message_id、校验 format 并解码 base64url 正文与摘要', async () => {
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/open-apis/mail/v1/user_mailboxes/me/messages/')) {
        return {
          ok: true,
          status: 200,
          headers: {},
          body: JSON.stringify({
            code: 0,
            msg: 'ok',
            data: {
              message: {
                message_id: 'msg_1',
                body_plain_text: 'SGVsbG8g5LiW55WM',
                body_html: 'PGI-SGVsbG88L2I-',
                body_preview: '5pGY6KaB',
                summary: '_w',
              },
            },
          }),
        };
      }
      return undefined;
    });

    const metadata = await h.call('call_tool', {
      name: 'mail_get_message',
      args: { message_id: 'msg/a b?' },
    });
    expect(metadata.ok).toBe(true);
    expect(h.requests[0].url).toBe(
      'https://open.feishu.cn/open-apis/mail/v1/user_mailboxes/me/messages/msg%2Fa%20b%3F?format=metadata',
    );

    const full = await h.call('call_tool', {
      name: 'mail_get_message',
      args: { message_id: 'msg_1', format: 'full' },
    });
    expect(full.ok).toBe(true);
    expect(h.requests[1].url).toBe(
      'https://open.feishu.cn/open-apis/mail/v1/user_mailboxes/me/messages/msg_1?format=full',
    );
    const message = (full.result as { data: { message: Record<string, unknown> } }).data.message;
    expect(message).toMatchObject({
      body_plain_text: 'SGVsbG8g5LiW55WM',
      body_plain_text_decoded: 'Hello 世界',
      body_html: 'PGI-SGVsbG88L2I-',
      body_html_decoded: '<b>Hello</b>',
      body_preview: '5pGY6KaB',
      body_preview_decoded: '摘要',
      summary: '_w',
    });
    expect(message).not.toHaveProperty('summary_decoded');

    for (const args of [{ message_id: 'msg_1', format: 'raw' }, { message_id: '   ' }]) {
      const before = h.requests.length;
      const invalid = await h.call('call_tool', { name: 'mail_get_message', args });
      expect(invalid.ok).toBe(false);
      expect(h.requests).toHaveLength(before);
    }
  });

  it('mail_draft_preview:本地归一化地址且不联网、不写飞书草稿箱', async () => {
    const h = createHarness();
    const preview = await h.call('call_tool', {
      name: 'mail_draft_preview',
      args: {
        to: [' alice@example.test ', { mail_address: ' bob@example.test ', name: ' Bob ' }],
        cc: ' cc@example.test ',
        bcc: [{ mail_address: 'bcc@example.test' }],
        subject: '周报',
        body_plain_text: '正文',
        sender_name: ' 发件人 ',
        dedupe_key: ' preview-key ',
        attachments: [{ body: 'SGVsbG8', filename: 'hello.txt' }],
      },
    });
    expect(preview.ok).toBe(true);
    expect(preview.result).toMatchObject({
      persisted: false,
      sent: false,
      send_ready: true,
      draft: {
        subject: '周报',
        to: [
          { mail_address: 'alice@example.test' },
          { mail_address: 'bob@example.test', name: 'Bob' },
        ],
        cc: [{ mail_address: 'cc@example.test' }],
        bcc: [{ mail_address: 'bcc@example.test' }],
        body_plain_text: '正文',
        body_html: '',
        sender_name: '发件人',
        attachments: [{ body: 'SGVsbG8', filename: 'hello.txt' }],
        dedupe_key: 'preview-key',
      },
    });
    expect(String(preview.result?.note)).toContain('未写入飞书草稿箱');

    const withoutKey = await h.call('call_tool', {
      name: 'mail_draft_preview',
      args: { to: 'to@example.test', body_plain_text: '无需幂等键的本地预览' },
    });
    expect(withoutKey.ok).toBe(true);
    expect(withoutKey.result).toMatchObject({ send_ready: true });
    expect(withoutKey.result?.draft as Record<string, unknown>).not.toHaveProperty('dedupe_key');
    expect(h.requests).toHaveLength(0);
  });

  it('mail_draft_preview:空收件人、非法邮箱、空正文和非法附件均在本地拒绝', async () => {
    const h = createHarness();
    const cases = [
      { args: { body_plain_text: '正文' }, message: '至少需要一个收件人' },
      { args: { to: 'not-an-email', body_plain_text: '正文' }, message: '不是有效邮箱地址' },
      { args: { to: 'to@example.test', body_plain_text: ' ', body_html: '' }, message: '至少需要一个非空正文' },
      { args: { to: 'to@example.test', body_plain_text: '正文', attachments: ['file-token'] }, message: '必须包含字符串 body' },
      { args: { to: 'to@example.test', body_plain_text: '正文', attachments: [{ body: 'x', filename: 'bad.bin' }] }, message: '必须是 base64url' },
    ];
    for (const testCase of cases) {
      const invalid = await h.call('call_tool', { name: 'mail_draft_preview', args: testCase.args });
      expect(invalid.ok).toBe(false);
      expect(String(invalid.message)).toContain(testCase.message);
    }
    expect(h.requests).toHaveLength(0);
  });

  it('mail_api:默认 user_mailbox_id=me、编码资源 ID，并保留官方三段参数结构', async () => {
    const h = createHarness(() => ({
      ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }),
    }));
    const read = await h.call('call_tool', {
      name: 'mail_api_thread_get',
      args: { path: { thread_id: 'thread/a b' }, params: { format: 'full', include_spam_trash: true } },
    });
    expect(read.ok).toBe(true);
    expect(h.requests[0].method).toBe('GET');
    expect(h.requests[0].url).toBe('https://open.feishu.cn/open-apis/mail/v1/user_mailboxes/me/threads/thread%2Fa%20b?format=full&include_spam_trash=true');

    const write = await h.call('call_tool', {
      name: 'mail_api_draft_update',
      args: { path: { draft_id: 'draft/1' }, data: { raw: 'RnJvbTogeA' } },
    });
    expect(write.ok).toBe(true);
    expect(h.requests[1]).toMatchObject({
      method: 'PUT',
      url: 'https://open.feishu.cn/open-apis/mail/v1/user_mailboxes/me/drafts/draft%2F1',
      body: JSON.stringify({ raw: 'RnJvbTogeA' }),
    });

    const before = h.requests.length;
    const override = await h.call('call_tool', {
      name: 'mail_api_mailbox_profile', args: { path: { user_mailbox_id: 'other@example.test' } },
    });
    expect(override.ok).toBe(false);
    expect(String(override.message)).toContain('禁止在 path 覆盖');
    expect(h.requests).toHaveLength(before);
  });

  it('mail_api:创建与发送类写接口缺少官方回执时返回 unknown', async () => {
    const h = createHarness((req) => {
      if (req.url.endsWith('/drafts') && req.method === 'POST') {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, data: {} }) };
      }
      if (req.url.endsWith('/drafts/draft_1/send')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, data: {} }) };
      }
      if (req.url.endsWith('/templates') && req.method === 'POST') {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, data: {} }) };
      }
      return undefined;
    });

    const cases = [
      { name: 'mail_api_draft_create', args: { data: { raw: 'RnJvbTogeA' } }, evidence: 'draft.id' },
      { name: 'mail_api_draft_send', args: { path: { draft_id: 'draft_1' }, data: {} }, evidence: 'message_id' },
      { name: 'mail_api_template_create', args: { data: { template: { name: '模板' } } }, evidence: 'template_id' },
    ];
    for (const testCase of cases) {
      const result = await h.call('call_tool', testCase);
      expect(result.ok).toBe(true);
      expect(result.result).toMatchObject({ outcome: 'unknown', retry_prohibited: true });
      expect(String(result.result?.warning)).toContain(testCase.evidence);
    }
  });

  it('mail_api:创建与发送类写接口保留官方成功回执', async () => {
    const responses = [
      { draft: { id: 'draft_1' } },
      { message_id: 'msg_1' },
      { template_id: 'template_1' },
    ];
    const h = createHarness(() => ({
      ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, data: responses.shift() }),
    }));

    const created = await h.call('call_tool', {
      name: 'mail_api_draft_create', args: { data: { raw: 'RnJvbTogeA' } },
    });
    const sent = await h.call('call_tool', {
      name: 'mail_api_draft_send', args: { path: { draft_id: 'draft_1' }, data: {} },
    });
    const template = await h.call('call_tool', {
      name: 'mail_api_template_create', args: { data: { template: { name: '模板' } } },
    });
    expect(created.result?.data).toEqual({ draft: { id: 'draft_1' } });
    expect(sent.result?.data).toEqual({ message_id: 'msg_1' });
    expect(template.result?.data).toEqual({ template_id: 'template_1' });
  });

  it('mail:公共邮箱先经 me 校验，再用服务端规范地址收信', async () => {
    const h = createHarness((req) => {
      if (req.url.endsWith('/open-apis/mail/v1/user_mailboxes/me/accessible_mailboxes')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, data: { accessible_mailboxes: [
            { email_address: 'Public@Example.test', email_type: 'PUBLIC_MAILBOX' },
          ] } }),
        };
      }
      if (req.url.includes('/user_mailboxes/Public%40Example.test/messages?')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, data: { items: [{ id: 'msg_public' }] } }),
        };
      }
      return undefined;
    });

    const result = await h.call('call_tool', {
      name: 'mail_list_unread',
      args: { mailbox_id: ' public@example.TEST ', page_size: 2 },
    });
    expect(result.ok).toBe(true);
    expect(h.requests.map((req) => req.url)).toEqual([
      'https://open.feishu.cn/open-apis/mail/v1/user_mailboxes/me/accessible_mailboxes',
      expect.stringContaining('/open-apis/mail/v1/user_mailboxes/Public%40Example.test/messages?'),
    ]);
  });

  it('mail:公共邮箱别名可用；非公共类型、零匹配、歧义和缺失列表均 fail closed', async () => {
    const responses: unknown[] = [
      { accessible_mailboxes: [{ email_address: 'alias@example.test', email_type: 'PUBLIC_MAILBOX_ALIAS' }] },
      { accessible_mailboxes: [{ email_address: 'user@example.test', email_type: 'PRIMARY_MAILBOX' }] },
      { accessible_mailboxes: [] },
      { accessible_mailboxes: [
        { email_address: 'dup@example.test', email_type: 'PUBLIC_MAILBOX' },
        { email_address: 'DUP@example.test', email_type: 'PUBLIC_MAILBOX_ALIAS' },
      ] },
      { items: [] },
    ];
    const h = createHarness((req) => {
      if (req.url.endsWith('/accessible_mailboxes')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, data: responses.shift() }) };
      }
      return undefined;
    });

    const alias = await h.call('call_tool', {
      name: 'mail_api_draft_create',
      args: { mailbox_id: 'ALIAS@example.test', data: { raw: 'RnJvbTogeA' } },
    });
    expect(alias.ok).toBe(true);
    expect(h.requests[1].url).toBe('https://open.feishu.cn/open-apis/mail/v1/user_mailboxes/alias%40example.test/drafts');

    for (const mailbox_id of ['user@example.test', 'none@example.test', 'dup@example.test', 'missing@example.test']) {
      const before = h.requests.length;
      const rejected = await h.call('call_tool', {
        name: 'mail_api_message_modify',
        args: { mailbox_id, path: { message_id: 'msg_1' }, data: { add_label_ids: ['READ'] } },
      });
      expect(rejected.ok).toBe(false);
      expect(h.requests).toHaveLength(before + 1);
      expect(h.requests.at(-1)?.url).toContain('/user_mailboxes/me/accessible_mailboxes');
    }
  });

  it('mail_api:公共邮箱支持邮件编辑和草稿更新，accessible_mailboxes 固定 me', async () => {
    const h = createHarness((req) => {
      if (req.url.endsWith('/accessible_mailboxes')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, data: { accessible_mailboxes: [
            { email_address: 'team@example.test', email_type: 'PUBLIC_MAILBOX' },
          ] } }),
        };
      }
      return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, data: {} }) };
    });

    const modified = await h.call('call_tool', {
      name: 'mail_api_message_modify',
      args: { mailbox_id: 'team@example.test', path: { message_id: 'msg/1' }, data: { add_label_ids: ['READ'] } },
    });
    expect(modified.ok).toBe(true);
    expect(h.requests[1].url).toBe('https://open.feishu.cn/open-apis/mail/v1/user_mailboxes/team%40example.test/messages/msg%2F1/modify');

    const draft = await h.call('call_tool', {
      name: 'mail_api_draft_update',
      args: { mailbox_id: 'team@example.test', path: { draft_id: 'draft/1' }, data: { raw: 'RnJvbTogeA' } },
    });
    expect(draft.ok).toBe(true);
    expect(h.requests[3].url).toBe('https://open.feishu.cn/open-apis/mail/v1/user_mailboxes/team%40example.test/drafts/draft%2F1');

    const before = h.requests.length;
    const invalid = await h.call('call_tool', {
      name: 'mail_api_accessible_mailboxes', args: { mailbox_id: 'team@example.test' },
    });
    expect(invalid.ok).toBe(false);
    expect(String(invalid.message)).toContain('只能由主邮箱 me 调用');
    expect(h.requests).toHaveLength(before);
  });

  it('mail_api:覆盖 62 个官方用户令牌端点的主要资源组', async () => {
    const listed = await harness.call('list_tools', { category: 'mail' });
    const names = (listed.result as { recommended: Array<{ name: string }> }).recommended.map((x) => x.name);
    for (const name of [
      'mail_get_message', 'mail_send', 'mail_api_mailbox_search', 'mail_api_recipient_search',
      'mail_api_message_attachment_urls', 'mail_api_thread_list', 'mail_api_draft_create',
      'mail_api_draft_cancel_scheduled', 'mail_api_template_attachment_urls', 'mail_api_label_list',
      'mail_api_folder_list', 'mail_api_rule_reorder', 'mail_api_contact_create',
      'mail_api_event_subscription', 'mail_api_setting_signatures', 'mail_api_setting_send_as',
      'mail_api_sent_recall', 'mail_api_public_mailbox_list',
    ]) expect(names).toContain(name);
  });

  it('mail_send:按官方字段发送、生成或透传幂等键，并以 message_id 为成功证据', async () => {
    const h = createHarness((req) => {
      if (req.method === 'POST' && req.url.endsWith('/open-apis/mail/v1/user_mailboxes/me/messages/send')) {
        return {
          ok: true,
          status: 200,
          headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { message_id: 'msg_sent', thread_id: 'thread_1' } }),
        };
      }
      return undefined;
    });
    const sent = await h.call('call_tool', {
      name: 'mail_send',
      args: {
        to: [{ mail_address: 'to@example.test', name: '收件人' }],
        cc: 'cc@example.test',
        bcc: ['bcc@example.test'],
        subject: '主题',
        body_plain_text: '纯文本',
        body_html: '<p>正文</p>',
        sender_name: ' 发件人 ',
        attachments: [{ body: 'SGVsbG8=', filename: ' hello.txt ', is_inline: false }],
      },
    });
    expect(sent.ok).toBe(true);
    expect(h.requests[0].url).toBe(
      'https://open.feishu.cn/open-apis/mail/v1/user_mailboxes/me/messages/send',
    );
    expect(h.requests[0].method).toBe('POST');
    const payload = JSON.parse(h.requests[0].body!);
    expect(payload).toMatchObject({
      subject: '主题',
      to: [{ mail_address: 'to@example.test', name: '收件人' }],
      cc: [{ mail_address: 'cc@example.test' }],
      bcc: [{ mail_address: 'bcc@example.test' }],
      body_plain_text: '纯文本',
      body_html: '<p>正文</p>',
      attachments: [{ body: 'SGVsbG8', filename: 'hello.txt', is_inline: false }],
      head_from: { name: '发件人' },
    });
    expect(payload.dedupe_key).toEqual(expect.any(String));
    expect(payload.dedupe_key.length).toBeGreaterThan(0);
    expect(sent.result).toEqual({
      sent: true,
      outcome: 'confirmed',
      message_id: 'msg_sent',
      thread_id: 'thread_1',
      dedupe_key: payload.dedupe_key,
    });

    const fixed = await h.call('call_tool', {
      name: 'mail_send',
      args: { to: 'to@example.test', body_plain_text: '正文', dedupe_key: 'fixed-key' },
    });
    expect(fixed.ok).toBe(true);
    expect(JSON.parse(h.requests[1].body!).dedupe_key).toBe('fixed-key');
    expect(fixed.result?.dedupe_key).toBe('fixed-key');
  });

  it('mail_send:公共邮箱权限校验成功后从公共邮箱地址发送', async () => {
    const h = createHarness((req) => {
      if (req.url.endsWith('/accessible_mailboxes')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, data: { accessible_mailboxes: [
            { email_address: 'Support@Example.test', email_type: 'PUBLIC_MAILBOX' },
          ] } }),
        };
      }
      if (req.method === 'POST' && req.url.endsWith('/user_mailboxes/Support%40Example.test/messages/send')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, data: { message_id: 'msg_public_sent' } }),
        };
      }
      return undefined;
    });
    const sent = await h.call('call_tool', {
      name: 'mail_send',
      args: { mailbox_id: 'support@example.test', to: 'to@example.test', body_plain_text: '公共邮箱正文' },
    });
    expect(sent.ok).toBe(true);
    expect(sent.result).toMatchObject({ sent: true, message_id: 'msg_public_sent' });
    expect(h.requests).toHaveLength(2);
  });

  it('mail_send:成功信封缺少 message_id 时返回 outcome unknown 且禁止自动重发', async () => {
    const h = createHarness((req) => {
      if (req.method === 'POST' && req.url.endsWith('/open-apis/mail/v1/user_mailboxes/me/messages/send')) {
        return {
          ok: true,
          status: 200,
          headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { message_id: '   ', thread_id: 'thread_unknown' } }),
        };
      }
      return undefined;
    });
    const unknown = await h.call('call_tool', {
      name: 'mail_send',
      args: { to: 'to@example.test', body_plain_text: '正文', dedupe_key: 'unknown-key' },
    });
    expect(unknown.ok).toBe(true);
    expect(unknown.result).toMatchObject({
      sent: null,
      outcome: 'unknown',
      retry_prohibited: true,
      dedupe_key: 'unknown-key',
      response: { thread_id: 'thread_unknown' },
    });
    expect(String(unknown.result?.warning)).toContain('禁止自动重发');
    expect(h.requests).toHaveLength(1);
  });

  it('mail_send:网络错误也返回 outcome unknown，保留幂等键且禁止自动重发', async () => {
    const h = createHarness((req) => {
      if (req.method === 'POST' && req.url.endsWith('/open-apis/mail/v1/user_mailboxes/me/messages/send')) {
        return { ok: false, status: 503, message: 'network unavailable' };
      }
      return undefined;
    });
    const unknown = await h.call('call_tool', {
      name: 'mail_send',
      args: { to: 'to@example.test', body_plain_text: '正文', dedupe_key: 'network-key' },
    });
    expect(unknown.ok).toBe(true);
    expect(unknown.result).toMatchObject({
      sent: null,
      outcome: 'unknown',
      retry_prohibited: true,
      dedupe_key: 'network-key',
      error: 'network unavailable',
    });
    expect(String(unknown.result?.warning)).toContain('禁止自动重发');
    expect(h.requests).toHaveLength(1);
  });

  it('mail_send:cindy.fetch 抛错时仍返回 outcome unknown 与原幂等键', async () => {
    const h = createHarness((req) => {
      if (req.method === 'POST' && req.url.endsWith('/open-apis/mail/v1/user_mailboxes/me/messages/send')) {
        throw new Error('transport rejected');
      }
      return undefined;
    });
    const unknown = await h.call('call_tool', {
      name: 'mail_send',
      args: { to: 'to@example.test', body_plain_text: '正文', dedupe_key: 'throw-key' },
    });
    expect(unknown.ok).toBe(true);
    expect(unknown.result).toMatchObject({
      sent: null,
      outcome: 'unknown',
      retry_prohibited: true,
      dedupe_key: 'throw-key',
      error: 'transport rejected',
    });
    expect(h.requests).toHaveLength(1);
  });

  it('mail_send:429 不自动重试，避免重试越过定时发送窗口', async () => {
    const h = createHarness((req) => {
      if (req.method === 'POST' && req.url.endsWith('/open-apis/mail/v1/user_mailboxes/me/messages/send')) {
        return {
          ok: true, status: 429, headers: {},
          body: JSON.stringify({ code: 99991400, msg: 'rate limited' }),
        };
      }
      return undefined;
    });
    const unknown = await h.call('call_tool', {
      name: 'mail_send',
      args: { to: 'to@example.test', body_plain_text: '正文', dedupe_key: 'rate-key' },
    });
    expect(unknown.ok).toBe(true);
    expect(unknown.result).toMatchObject({
      outcome: 'unknown',
      retry_prohibited: true,
      dedupe_key: 'rate-key',
    });
    expect(h.requests).toHaveLength(1);
  });

  it('mail_schedule_send:拒绝过去时间、无 offset 时间和非法 IANA 时区', async () => {
    const h = createHarness();
    const base = {
      sender_identity: { open_id: 'ou_sender', union_id: 'on_sender' },
      timezone: 'Asia/Shanghai',
      agent_kind: 'codex',
      notify_desktop: true,
      notify_feishu: false,
      to: 'to@example.test',
      subject: '定时主题',
      body_plain_text: '定时正文',
    };
    const cases = [
      { args: { ...base, send_at: '2000-01-01T00:00:00Z' }, message: '必须晚于当前时间' },
      { args: { ...base, send_at: '2099-01-02T03:04:00' }, message: '带 Z 或显式时区偏移' },
      { args: { ...base, send_at: '2099-01-02T03:04:00+08:00', timezone: 'Mars/Olympus' }, message: '不是有效的 IANA 时区' },
      { args: { ...base, send_at: '2099-02-30T03:04:00+08:00' }, message: '不是有效的 RFC3339 日历时间' },
      { args: { ...base, send_at: '2099-01-02T03:04:00+08:00', notify_feishu: true }, message: 'notify_feishu 必须为 false' },
      { args: { ...base, send_at: '2099-01-02T03:04:00+08:00', ghost_id: 'other-plugin' }, message: '自动绑定' },
    ];
    for (const testCase of cases) {
      const invalid = await h.call('call_tool', { name: 'mail_schedule_send', args: testCase.args });
      expect(invalid.ok).toBe(false);
      expect(String(invalid.message)).toContain(testCase.message);
    }
    expect(h.requests).toHaveLength(0);
  });

  it('mail_schedule_send:绑定真实账号并生成最小化的一次性 Scheduler 信封', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2098-12-31T00:00:00.000Z'));
    const h = createHarness((req) => {
      if (req.url.endsWith('/open-apis/authen/v1/user_info')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0,
            msg: 'ok',
            data: { name: '发送账号', open_id: 'ou_sender', union_id: 'on_sender' },
          }),
        };
      }
      return undefined;
    });
    const scheduled = await h.call('call_tool', {
      name: 'mail_schedule_send',
      args: {
        sender_identity: { open_id: 'ou_sender', union_id: 'on_sender' },
        send_at: '2099-01-01T16:04:00Z',
        timezone: 'Asia/Shanghai',
        agent_kind: 'codex',
        notify_desktop: true,
        notify_feishu: false,
        to: 'to@example.test',
        subject: '定时主题',
        body_plain_text: '定时正文',
      },
    });
    expect(scheduled.ok).toBe(true);
    const result = scheduled.result as {
      scheduled: boolean;
      expected_fire_at: string;
      latest_send_at: string;
      expected_sender: { open_id?: string; union_id?: string };
      dedupe_key: string;
      scheduler_spec: {
        service: string;
        tool: string;
        args: Record<string, any>;
      };
      next_action: string;
    };
    expect(result.scheduled).toBe(false);
    expect(result.expected_fire_at).toBe('2099-01-01T16:04:00.000Z');
    expect(result.latest_send_at).toBe('2099-01-01T16:14:00.000Z');
    expect(result.expected_sender).toEqual({ union_id: 'on_sender' });
    expect(result.dedupe_key).toEqual(expect.any(String));
    expect(result.scheduler_spec).toMatchObject({
      service: 'cindy_scheduler',
      tool: 'schedule_create',
      args: {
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
      },
    });
    expect(result.scheduler_spec.args).not.toHaveProperty('intervalMs');
    expect(result.next_action).toContain('schedule_create');
    expect(result.next_action).toContain('expected_fire_at');
    const prompt = String(result.scheduler_spec.args.prompt);
    expect(prompt).toContain('用户在创建计划时已明确授权');
    expect(prompt).toContain('到点不要重复询问');
    expect(prompt).toContain(`ghost_id=${ghostManifest.id}`);
    expect(prompt).toContain('name 固定为 mail_send_scheduled');
    expect(prompt).toContain('不得再次调用或自动重发');
    expect(prompt).not.toContain('定时正文');
    expect(prompt).not.toContain('to@example.test');
    expect(prompt).not.toContain('on_sender');
    const marker = 'CALL_ARGS_JSON:\n';
    const callArgs = JSON.parse(prompt.slice(prompt.lastIndexOf(marker) + marker.length));
    expect(Object.keys(callArgs)).toEqual(['envelope']);
    expect(callArgs.envelope).toMatch(/^[A-Za-z0-9_-]+$/);
    const envelope = JSON.parse(Buffer.from(callArgs.envelope, 'base64url').toString('utf8'));
    expect(envelope).toMatchObject({
      version: 1,
      grant_id: expect.stringMatching(/^grant-[A-Za-z0-9_-]{32,160}$/),
      ghost_id: ghostManifest.id,
      not_before: '2099-01-01T16:04:00.000Z',
      not_after: '2099-01-01T16:14:00.000Z',
      sender_identity: { union_id: 'on_sender' },
      send_args: {
        subject: '定时主题',
        to: [{ mail_address: 'to@example.test' }],
        body_plain_text: '定时正文',
        dedupe_key: result.dedupe_key,
      },
    });
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0].url).toContain('/open-apis/authen/v1/user_info');
    } finally {
      vi.useRealTimers();
    }
  });

  it('mail_schedule_send:授权持久化后不足两分钟时撤销 grant 且不返回 Scheduler 参数', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2099-01-01T16:01:59.000Z'));
      const h = createHarness((req) => {
        if (req.url.endsWith('/open-apis/authen/v1/user_info')) {
          return {
            ok: true,
            status: 200,
            headers: {},
            body: JSON.stringify({ code: 0, data: { open_id: 'ou_sender' } }),
          };
        }
        return undefined;
      });
      let kv: Record<string, unknown> = {};
      const writes: Record<string, unknown>[] = [];
      h.context.fetch = async (url: string, init?: { method?: string; body?: string }) => {
        if (url !== '/kv') throw new Error('unexpected local fetch:' + url);
        if (init?.method === 'PUT') {
          kv = JSON.parse(init.body ?? '{}');
          writes.push(kv);
          if (writes.length === 1) vi.setSystemTime(new Date('2099-01-01T16:02:01.000Z'));
          return { ok: true, status: 204, json: async () => ({}) };
        }
        return { ok: true, status: 200, json: async () => kv };
      };

      const rejected = await h.call('call_tool', {
        name: 'mail_schedule_send',
        args: {
          sender_identity: { open_id: 'ou_sender' },
          send_at: '2099-01-01T16:04:00Z',
          timezone: 'UTC',
          agent_kind: 'codex',
          notify_desktop: false,
          notify_feishu: false,
          to: 'to@example.test',
          body_plain_text: '正文',
        },
      });

      expect(rejected.ok).toBe(false);
      expect(String(rejected.message)).toContain('保存授权后距离 send_at 已不足 2 分钟');
      expect(String(rejected.message)).toContain('已撤销');
      expect(rejected.result).toBeUndefined();
      expect(writes).toHaveLength(2);
      expect(kv.mail_scheduled_grants_v1).toEqual({});
    } finally {
      vi.useRealTimers();
    }
  });

  it('mail_schedule_send:拒绝伪造发件身份；无 union_id 时绑定 open_id', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2098-12-31T00:00:00.000Z'));
    const identity = { open_id: 'ou_actual', union_id: 'on_actual' } as {
      open_id: string;
      union_id?: string;
    };
    const h = createHarness((req) => {
      if (req.url.endsWith('/open-apis/authen/v1/user_info')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { ...identity } }),
        };
      }
      return undefined;
    });
    const base = {
      send_at: '2099-01-01T16:04:00Z',
      timezone: 'Asia/Shanghai',
      agent_kind: 'codex',
      notify_desktop: false,
      notify_feishu: false,
      to: 'to@example.test',
      body_plain_text: '正文',
    };
    const mismatch = await h.call('call_tool', {
      name: 'mail_schedule_send',
      args: { ...base, sender_identity: { union_id: 'on_other' } },
    });
    expect(mismatch.ok).toBe(false);
    expect(String(mismatch.message)).toContain('与当前连接账号不一致');

    delete identity.union_id;
    const fallback = await h.call('call_tool', {
      name: 'mail_schedule_send',
      args: { ...base, sender_identity: { open_id: 'ou_actual' } },
    });
    expect(fallback.ok).toBe(true);
    expect(fallback.result).toMatchObject({ expected_sender: { open_id: 'ou_actual' } });
    const schedulerArgs = (fallback.result as { scheduler_spec: { args: Record<string, unknown> } }).scheduler_spec.args;
    expect(schedulerArgs.silentWhenIdle).toBe(true);
    expect(h.requests).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('mail_schedule_send:拒绝会先在错误年份命中的 5 段 cron', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2098-01-01T00:00:00.000Z'));
      const h = createHarness();
      const invalid = await h.call('call_tool', {
        name: 'mail_schedule_send',
        args: {
          sender_identity: { open_id: 'ou_sender' },
          send_at: '2100-01-02T03:04:00Z',
          timezone: 'UTC',
          agent_kind: 'codex',
          notify_desktop: false,
          notify_feishu: false,
          to: 'to@example.test',
          body_plain_text: '正文',
        },
      });
      expect(invalid.ok).toBe(false);
      expect(String(invalid.message)).toContain('下一次命中');
      expect(h.requests).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('mail_send_scheduled:同一次调用复核时间和账号后才发送', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2098-12-31T00:00:00.000Z'));
      let unionId = 'on_sender';
      const h = createHarness((req) => {
        if (req.url.endsWith('/open-apis/authen/v1/user_info')) {
          return {
            ok: true, status: 200, headers: {},
            body: JSON.stringify({
              code: 0,
              msg: 'ok',
              data: { name: '发送账号', open_id: 'ou_sender', union_id: unionId },
            }),
          };
        }
        if (req.method === 'POST' && req.url.endsWith('/open-apis/mail/v1/user_mailboxes/me/messages/send')) {
          return {
            ok: true, status: 200, headers: {},
            body: JSON.stringify({ code: 0, msg: 'ok', data: { message_id: 'msg_scheduled' } }),
          };
        }
        return undefined;
      });
      const prepared = await h.call('call_tool', {
        name: 'mail_schedule_send',
        args: {
          sender_identity: { union_id: 'on_sender' },
          send_at: '2099-01-01T16:04:00Z',
          timezone: 'Asia/Shanghai',
          agent_kind: 'codex',
          notify_desktop: false,
          notify_feishu: false,
          to: 'to@example.test',
          body_plain_text: '定时正文',
          dedupe_key: 'scheduled-key',
        },
      });
      expect(prepared.ok).toBe(true);
      const prompt = String((prepared.result as { scheduler_spec: { args: { prompt: string } } }).scheduler_spec.args.prompt);
      const marker = 'CALL_ARGS_JSON:\n';
      const callArgs = JSON.parse(prompt.slice(prompt.lastIndexOf(marker) + marker.length));

      vi.setSystemTime(new Date('2099-01-01T16:03:00.000Z'));
      const early = await h.call('call_tool', { name: 'mail_send_scheduled', args: callArgs });
      expect(early.ok).toBe(false);
      expect(String(early.message)).toContain('拒绝提前发送');

      vi.setSystemTime(new Date('2099-01-01T16:04:00.000Z'));
      unionId = 'on_other';
      const wrongAccount = await h.call('call_tool', { name: 'mail_send_scheduled', args: callArgs });
      expect(wrongAccount.ok).toBe(false);
      expect(String(wrongAccount.message)).toContain('当前连接账号');

      unionId = 'on_sender';
      const sent = await h.call('call_tool', { name: 'mail_send_scheduled', args: callArgs });
      expect(sent.ok).toBe(true);
      expect(sent.result).toMatchObject({
        sent: true,
        outcome: 'confirmed',
        message_id: 'msg_scheduled',
        dedupe_key: 'scheduled-key',
      });
      expect(h.requests.filter((req) => req.method === 'POST')).toHaveLength(1);

      const replay = await h.call('call_tool', { name: 'mail_send_scheduled', args: callArgs });
      expect(replay.ok).toBe(false);
      expect(String(replay.message)).toContain('已消费');
      expect(h.requests.filter((req) => req.method === 'POST')).toHaveLength(1);

      vi.setSystemTime(new Date('2099-01-01T16:14:00.001Z'));
      const expired = await h.call('call_tool', { name: 'mail_send_scheduled', args: callArgs });
      expect(expired.ok).toBe(false);
      expect(String(expired.message)).toContain('拒绝过期发送');
      expect(h.requests.filter((req) => req.method === 'POST')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('mail_send_scheduled:发送结果未知时保留执行状态并禁止重发', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2098-12-31T00:00:00.000Z'));
      const h = createHarness((req) => {
        if (req.url.endsWith('/open-apis/authen/v1/user_info')) {
          return {
            ok: true, status: 200, headers: {},
            body: JSON.stringify({ code: 0, data: { open_id: 'ou_sender', union_id: 'on_sender' } }),
          };
        }
        if (req.method === 'POST' && req.url.endsWith('/messages/send')) {
          return { ok: false, message: '发送超时' };
        }
        return undefined;
      });
      const prepared = await h.call('call_tool', {
        name: 'mail_schedule_send',
        args: {
          sender_identity: { union_id: 'on_sender' },
          send_at: '2099-01-01T16:04:00Z',
          timezone: 'Asia/Shanghai',
          agent_kind: 'codex',
          notify_desktop: false,
          notify_feishu: false,
          to: 'to@example.test',
          body_plain_text: '定时正文',
          dedupe_key: 'unknown-scheduled-key',
        },
      });
      const prompt = String((prepared.result as { scheduler_spec: { args: { prompt: string } } }).scheduler_spec.args.prompt);
      const callArgs = JSON.parse(prompt.slice(prompt.lastIndexOf('CALL_ARGS_JSON:\n') + 'CALL_ARGS_JSON:\n'.length));

      vi.setSystemTime(new Date('2099-01-01T16:04:00.000Z'));
      const first = await h.call('call_tool', { name: 'mail_send_scheduled', args: callArgs });
      expect(first.result).toMatchObject({ outcome: 'unknown', retry_prohibited: true });
      expect(h.requests.filter((req) => req.method === 'POST')).toHaveLength(1);

      const replay = await h.call('call_tool', { name: 'mail_send_scheduled', args: callArgs });
      expect(replay.ok).toBe(true);
      expect(replay.result).toMatchObject({
        sent: null,
        outcome: 'unknown',
        retry_prohibited: true,
        dedupe_key: 'unknown-scheduled-key',
      });
      expect(String(replay.result?.warning)).toContain('上一次定时发送已进入执行状态');
      expect(h.requests.filter((req) => req.method === 'POST')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('mail_schedule_send:公共邮箱写入信封并在到点发送前再次复核权限', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2098-12-31T00:00:00.000Z'));
      let mailboxChecks = 0;
      const h = createHarness((req) => {
        if (req.url.endsWith('/open-apis/authen/v1/user_info')) {
          return {
            ok: true, status: 200, headers: {},
            body: JSON.stringify({ code: 0, data: { open_id: 'ou_sender', union_id: 'on_sender' } }),
          };
        }
        if (req.url.endsWith('/accessible_mailboxes')) {
          mailboxChecks++;
          return {
            ok: true, status: 200, headers: {},
            body: JSON.stringify({ code: 0, data: { accessible_mailboxes: [
              { email_address: 'Public@Example.test', email_type: 'PUBLIC_MAILBOX' },
            ] } }),
          };
        }
        if (req.method === 'POST' && req.url.endsWith('/user_mailboxes/Public%40Example.test/messages/send')) {
          return {
            ok: true, status: 200, headers: {},
            body: JSON.stringify({ code: 0, data: { message_id: 'msg_public_scheduled' } }),
          };
        }
        return undefined;
      });
      const prepared = await h.call('call_tool', {
        name: 'mail_schedule_send',
        args: {
          sender_identity: { union_id: 'on_sender' },
          send_at: '2099-01-01T16:04:00Z',
          timezone: 'Asia/Shanghai',
          agent_kind: 'codex',
          notify_desktop: false,
          notify_feishu: false,
          mailbox_id: 'public@example.test',
          to: 'to@example.test',
          body_plain_text: '公共邮箱定时正文',
          dedupe_key: 'public-scheduled-key',
        },
      });
      expect(prepared.ok).toBe(true);
      expect(mailboxChecks).toBe(1);
      const prompt = String((prepared.result as { scheduler_spec: { args: { prompt: string } } }).scheduler_spec.args.prompt);
      const callArgs = JSON.parse(prompt.slice(prompt.lastIndexOf('CALL_ARGS_JSON:\n') + 'CALL_ARGS_JSON:\n'.length));
      const envelope = JSON.parse(Buffer.from(callArgs.envelope, 'base64url').toString('utf8'));
      expect(envelope.send_args.mailbox_id).toBe('Public@Example.test');

      vi.setSystemTime(new Date('2099-01-01T16:04:00.000Z'));
      const sent = await h.call('call_tool', { name: 'mail_send_scheduled', args: callArgs });
      expect(sent.ok).toBe(true);
      expect(sent.result).toMatchObject({ sent: true, message_id: 'msg_public_scheduled' });
      expect(mailboxChecks).toBe(2);
      expect(h.requests.at(-1)?.url).toContain('/user_mailboxes/Public%40Example.test/messages/send');
    } finally {
      vi.useRealTimers();
    }
  });

  it('whoami 返回连接账号身份并透传 user_info 错误', async () => {
    const env = (code: number, msg: string, data?: unknown) => ({
      ok: true, status: 200, headers: {}, body: JSON.stringify({ code, msg, data }),
    });
    const h = createHarness((req) => {
      if (req.url.endsWith('/open-apis/authen/v1/user_info')) {
        return env(0, 'ok', {
          name: '连接账号甲',
          open_id: 'ou_self',
          union_id: 'on_self',
          email: 'self@example.com',
          enterprise_email: 'self@corp.example',
          avatar_big: 'https://example.com/avatar.png',
        });
      }
      return undefined;
    });
    const result = await h.call('call_tool', { name: 'whoami', args: {} });
    expect(result.ok).toBe(true);
    expect((result.result as { data: unknown }).data).toEqual({
      connected_account: {
        name: '连接账号甲',
        open_id: 'ou_self',
        union_id: 'on_self',
        email: 'self@example.com',
        enterprise_email: 'self@corp.example',
        avatar_url: 'https://example.com/avatar.png',
      },
    });

    const failed = createHarness((req) => {
      if (req.url.endsWith('/open-apis/authen/v1/user_info')) return env(12345, 'identity unavailable');
      return undefined;
    });
    const error = await failed.call('call_tool', { name: 'whoami', args: {} });
    expect(error.ok).toBe(false);
    expect(String(error.message)).toContain('identity unavailable');
  });

  it('直通操作:路径模板缺参报 INVALID 且指路 args.path;传参后按 GET 出网', async () => {
    const gen = allNames.find((n) => n.includes('.') && n.startsWith('wiki.'));
    expect(gen).toBeTruthy();
    const missing = await harness.call('call_tool', { name: 'docx.v1.document.rawContent', args: {} });
    expect(missing.ok).toBe(false);
    expect(String(missing.message)).toContain('args.path');
    const before = harness.requests.length;
    const ok = await harness.call('call_tool', {
      name: 'docx.v1.document.rawContent',
      args: { path: { document_id: 'doc 123' } },
    });
    expect(ok.ok).toBe(true);
    const req = harness.requests[before];
    expect(req.url).toContain('/open-apis/docx/v1/documents/doc%20123/raw_content');
    expect(req.method).toBe('GET');
  });

  it('日历列表分页契约:非法 page_size 在本地拒绝且不出网,边界值可调用', async () => {
    const h = createHarness();
    for (const name of ['calendar.v4.calendar.list', 'calendar.v4.calendarEvent.list']) {
      for (const pageSize of [1, 20, '20', '', 1001]) {
        const before = h.requests.length;
        const result = await h.call('call_tool', {
          name,
          args: { path: { calendar_id: 'cal 123' }, params: { page_size: pageSize } },
        });
        expect(result.ok, `${name} accepted ${JSON.stringify(pageSize)}`).toBe(false);
        expect(String(result.message)).toContain('args.params.page_size');
        expect(h.requests).toHaveLength(before);
      }

      for (const pageSize of [50, 1000]) {
        const before = h.requests.length;
        const result = await h.call('call_tool', {
          name,
          args: { path: { calendar_id: 'cal 123' }, params: { page_size: pageSize } },
        });
        expect(result.ok, `${name} rejected ${pageSize}`).toBe(true);
        expect(h.requests).toHaveLength(before + 1);
        expect(h.requests[before].url).toContain(`page_size=${pageSize}`);
      }
    }
  });

  it('日程列表正确序列化 calendar_id 和时间范围查询参数', async () => {
    const h = createHarness();
    const result = await h.call('call_tool', {
      name: 'calendar.v4.calendarEvent.list',
      args: {
        path: { calendar_id: 'cal /中文' },
        params: { page_size: 50, start_time: '1700000000', end_time: '1700003600' },
      },
    });
    expect(result.ok).toBe(true);
    const url = h.requests[0].url;
    expect(url).toContain('/calendars/cal%20%2F%E4%B8%AD%E6%96%87/events');
    expect(url).toContain('page_size=50');
    expect(url).toContain('start_time=1700000000');
    expect(url).toContain('end_time=1700003600');
  });

  it('日历参与人增删按独立子资源接口组装请求', async () => {
    const h = createHarness();
    const added = await h.call('call_tool', {
      name: 'calendar_attendees_add',
      args: {
        calendar_id: 'cal /中文',
        event_id: 'evt /1',
        attendee_open_ids: [' ou_1 ', 'oc_2', 'ou_1'],
        need_notification: false,
      },
    });
    expect(added.ok).toBe(true);
    expect(h.requests[0].method).toBe('POST');
    expect(h.requests[0].url).toBe(
      'https://open.feishu.cn/open-apis/calendar/v4/calendars/cal%20%2F%E4%B8%AD%E6%96%87/events/evt%20%2F1/attendees?user_id_type=open_id',
    );
    expect(JSON.parse(h.requests[0].body!)).toEqual({
      attendees: [
        { type: 'user', user_id: 'ou_1' },
        { type: 'chat', chat_id: 'oc_2' },
      ],
      need_notification: false,
    });

    const removed = await h.call('call_tool', {
      name: 'calendar_attendees_remove',
      args: { event_id: 'evt_1', attendee_ids: [' attendee_1 ', 'attendee_2', 'attendee_1'] },
    });
    expect(removed.ok).toBe(true);
    expect(h.requests[1].method).toBe('POST');
    expect(h.requests[1].url).toBe(
      'https://open.feishu.cn/open-apis/calendar/v4/calendars/primary/events/evt_1/attendees/batch_delete',
    );
    expect(JSON.parse(h.requests[1].body!)).toEqual({
      attendee_ids: ['attendee_1', 'attendee_2'],
      need_notification: true,
    });
  });

  it('calendar_event_update 拒绝通过 patch 静默修改参与人', async () => {
    const h = createHarness();
    for (const field of ['attendees', 'attendee_ids']) {
      const before = h.requests.length;
      const result = await h.call('call_tool', {
        name: 'calendar_event_update',
        args: { event_id: 'evt_1', patch: { [field]: [] } },
      });
      expect(result.ok).toBe(false);
      expect(String(result.message)).toContain('calendar_attendees_add');
      expect(String(result.message)).toContain('calendar_attendees_remove');
      expect(h.requests).toHaveLength(before);
    }
  });

  it('日历参与人写操作挂 mutation-confirm 规则', async () => {
    const result = await harness.call('list_tools', { category: 'calendar' });
    expect(result.ok).toBe(true);
    const tools = (result.result as {
      recommended: Array<{ name: string; rules?: string[] }>;
    }).recommended;
    expect(tools.find((tool) => tool.name === 'calendar_attendees_add')?.rules)
      .toEqual(['mutation-confirm', 'calendar-room']);
    expect(tools.find((tool) => tool.name === 'calendar_attendees_remove')?.rules).toEqual(['mutation-confirm']);
    for (const name of ['calendar_room_search', 'calendar_room_freebusy', 'calendar_event_rooms']) {
      const tool = tools.find((item) => item.name === name) as { rules?: string[]; write?: boolean } | undefined;
      expect(tool?.rules, name).toEqual(['calendar-room']);
      expect(tool?.write, name).toBeUndefined();
    }
    expect(String((result.result as { rules: Record<string, string> }).rules['calendar-room'])).toContain('booking_state');
    for (const name of ['calendar_freebusy', 'calendar_event_search']) {
      const tool = tools.find((item) => item.name === name) as { rules?: string[]; write?: boolean } | undefined;
      expect(tool?.rules, name).toEqual(['calendar-schedule']);
      expect(tool?.write, name).toBeUndefined();
    }
    expect(tools.find((tool) => tool.name === 'calendar_create_event')?.rules)
      .toEqual(['mutation-confirm', 'calendar-room', 'calendar-schedule']);
    expect(String((result.result as { rules: Record<string, string> }).rules['calendar-schedule'])).toContain('fitting_slots');
  });

  const feishuOk = (data: unknown) => ({
    ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data }),
  });
  const truncatedCalendarResponse = { ok: true, status: 200, truncated: true, headers: {}, body: '{"code":0,"data":' };

  it('空页和全停用页保留精确会议室搜索的续页', async () => {
    for (const firstPage of [[], [{ room_id: 'omm_off', name: '202', room_status: { status: false } }]]) {
      const h = createHarness(request => {
        const body = JSON.parse(request.body!);
        if (!request.url.includes('/rooms/search')) return feishuOk({ freebusy_list: [] });
        expect(body.keyword).toBe('A3 202');
        return body.page_token === 'next'
          ? feishuOk({ rooms: [{ room_id: 'omm_a', name: '202' }], has_more: false })
          : feishuOk({ rooms: firstPage, has_more: true, page_token: 'next' });
      });
      const args = { keyword: 'A3 202', start_time: '2026-12-07 14:00', end_time: '2026-12-07 15:00' };
      const search = await h.call('call_tool', { name: 'calendar_room_search', args });
      expect(search.result).toMatchObject({ data: { page_token: 'next', has_more: true, matched_by: 'keyword' } });
      const first = await h.call('call_tool', { name: 'calendar_room_freebusy', args });
      expect(first.result).toMatchObject({ data: {
        rooms: [], has_more: true, page_token: 'next', note: expect.stringContaining('续查'),
      } });
      const next = await h.call('call_tool', { name: 'calendar_room_freebusy', args: { ...args, page_token: 'next' } });
      expect(next.result).toMatchObject({ data: { rooms: [{ room_id: 'omm_a', status: 'free' }] } });
    }
  });

  it('会议室搜索和忙闲沿原关键词模式续页，查到紧挨页边界的可用会议室', async () => {
    for (const fallback of [false, true]) {
      for (const limit of [20, 50]) {
        const rooms = Array.from({ length: 101 }, (_, index) => ({
          room_id: 'omm_' + index, name: 'A3 202 ' + index,
        }));
        const h = createHarness(request => {
          const body = JSON.parse(request.body!);
          if (request.url.includes('/freebusy/list')) {
            return feishuOk({ freebusy_list: body.room_id === 'omm_' + limit ? [] : [{
              start_time: '2026-12-07T14:00:00+08:00', end_time: '2026-12-07T15:00:00+08:00',
            }] });
          }
          if (fallback && body.keyword === 'A3 202' && !body.page_token) {
            return feishuOk({ rooms: [], has_more: false });
          }
          if (body.keyword !== (fallback ? '202' : 'A3 202')) return feishuOk({ rooms: [] });
          const offset = Number(body.page_token || 0);
          const end = offset + body.page_size;
          return feishuOk({
            rooms: rooms.slice(offset, end), has_more: end < rooms.length,
            page_token: end < rooms.length ? String(end) : undefined,
          });
        });
        for (const name of ['calendar_room_freebusy', 'calendar_room_search']) {
          const args = name === 'calendar_room_search'
            ? { keyword: 'A3 202', page_size: limit }
            : {
                keyword: 'A3 202', ...(limit === 50 ? { max_rooms: limit } : {}),
                start_time: '2026-12-07 14:00', end_time: '2026-12-07 15:00',
              };
          const matched_by = fallback ? 'token_fallback' : 'keyword';
          let cursor: { page_token?: string; matched_by?: string } = {};
          for (let start = 0; start < rooms.length; start += limit) {
            const result = await h.call('call_tool', { name, args: { ...args, ...cursor } });
            const end = start + limit;
            const hasMore = end < rooms.length;
            const page = rooms.slice(start, end);
            expect(result.result).toMatchObject({ data: {
              has_more: hasMore, page_token: hasMore ? String(end) : undefined,
              matched_by, rooms: page,
            } });
            if (hasMore) expect(result.result).toMatchObject({ data: { note: expect.stringContaining('续查') } });
            if (name === 'calendar_room_freebusy') {
              expect(result.result).toMatchObject({ data: {
                available_rooms: start === limit ? [rooms[limit].name] : [],
              } });
            }
            const { data } = result.result as { data: typeof cursor };
            cursor = { page_token: data.page_token, matched_by: data.matched_by };
          }
        }
      }
    }
  });

  it('日程搜索仅在没有续页时报告本页无匹配', async () => {
    for (const token of ['next', undefined]) {
      const h = createHarness(() => feishuOk({ items: [], page_token: token }));
      const result = await h.call('call_tool', { name: 'calendar_event_search', args: { query: '周会' } });
      expect(result.result).toMatchObject({ data: {
        events: [], note: expect.stringContaining(token ? '续查' : '本页没有匹配的日程'),
      } });
      if (token) expect(result.result).toMatchObject({ data: { page_token: token } });
    }
  });

  it('日程搜索和普通列表拒绝不可推进的续页，并原样返回有效标记', async () => {
    for (const name of ['calendar_event_search', 'calendar_list_events']) {
      const args = {
        page_token: 'current', query: '周会',
        start_time: '2026-12-07 14:00', end_time: '2026-12-07 15:00',
      };
      for (const token of ['current', ' ', 123, 'following']) {
        const h = createHarness(() => feishuOk({
          items: [], page_token: token,
          ...(name === 'calendar_list_events' ? { has_more: true } : {}),
        }));
        const result = await h.call('call_tool', { name, args });
        if (token === 'following') {
          expect(result.result).toMatchObject({ data: { events: [], page_token: token } });
        } else {
          expect(result.ok).toBe(false);
          expect(result.message).toContain('未返回有效的下一页标记');
        }
        expect(h.requests).toHaveLength(1);
      }
    }
  });

  it('会议室与日程的分页字段必须一致，矛盾的回执不能当成末页', async () => {
    const args = {
      keyword: 'A3', event_id: 'evt_1',
      start_time: '2026-12-07 14:00', end_time: '2026-12-07 15:00',
    };
    for (const [name, field] of [
      ['calendar_room_search', 'rooms'],
      ['calendar_room_freebusy', 'rooms'],
      ['calendar_list_events', 'items'],
      ['calendar_event_rooms', 'items'],
    ]) {
      for (const pagination of [
        { page_token: 'next' },
        { has_more: false, page_token: 'next' },
        { has_more: 'false', page_token: '' },
        { has_more: true, page_token: '' },
      ]) {
        const h = createHarness(() => feishuOk({ [field]: [], ...pagination }));
        const result = await h.call('call_tool', { name, args });
        expect(result.ok, name).toBe(false);
        expect(result.message).toContain('未读全');
        expect(h.requests).toHaveLength(1);
      }
      const h = createHarness(() => feishuOk({ [field]: [], has_more: false, page_token: '' }));
      const terminal = await h.call('call_tool', { name, args });
      expect(terminal.ok, name).toBe(true);
    }
  });

  it('新建和已有日程都按受邀身份核验回执，不按人数判断', async () => {
    const alice = { type: 'user', user_id: 'ou_a' };
    const other = { type: 'user', user_id: 'ou_other', is_organizer: true };
    for (const name of ['calendar_create_event', 'calendar_attendees_add']) {
      const second = name === 'calendar_create_event'
        ? { type: 'third_party', third_party_email: 'guest@EXAMPLE.COM' }
        : { type: 'chat', chat_id: 'oc_b' };
      for (const [attendees, warning] of [
        [[alice, other], true], [[alice, alice], true], [[alice, second], false],
      ] as const) {
        const h = createHarness(request => request.url.endsWith('/events')
          ? feishuOk({ event: { event_id: 'evt_1' } })
          : feishuOk({ attendees }));
        const result = await h.call('call_tool', { name, args: {
          event_id: 'evt_1', summary: 's', start_time: '2026-12-07 14:00', end_time: '2026-12-07 15:00',
          ...(name === 'calendar_create_event'
            ? { attendee_open_ids: ['ou_a'], attendee_emails: ['guest@example.com'] }
            : { attendee_open_ids: ['ou_a', 'oc_b'] }),
        } });
        expect(result.ok).toBe(true);
        const { data } = result.result as { data: { attendee_warning?: string } };
        if (warning) expect(data.attendee_warning).toContain('先核对');
        else expect(data.attendee_warning).toBeUndefined();
      }
    }
  });

  it('日程搜索、普通列表和实例视图都区分空列表与不完整响应', async () => {
    const window = { start_time: '2026-12-07 14:00', end_time: '2026-12-07 15:00' };
    for (const [name, args] of [
      ['calendar_event_search', { query: '周会' }],
      ['calendar_list_events', window],
      ['calendar_list_events', { ...window, expand_recurring: true }],
    ] as const) {
      for (const response of [truncatedCalendarResponse, feishuOk({ items: null })]) {
        const result = await createHarness(() => response).call('call_tool', { name, args });
        expect(result.ok).toBe(false);
        expect(result.message).toContain('未读全');
      }
      const result = await createHarness(() => feishuOk({ items: [], has_more: false })).call('call_tool', { name, args });
      expect(result.result).toMatchObject({ data: { events: [] } });
    }
  });

  it('会议室搜索及关键词忙闲在首次或片段搜索截断时返回错误', async () => {
    for (const name of ['calendar_room_search', 'calendar_room_freebusy']) {
      for (const fallback of [false, true]) {
        const h = createHarness((request) => (
          fallback && JSON.parse(request.body!).keyword === 'A3 202'
            ? feishuOk({ rooms: [], has_more: false })
            : truncatedCalendarResponse
        ));
        const result = await h.call('call_tool', { name, args: {
          keyword: fallback ? 'A3 202' : '202',
          start_time: '2026-12-07 14:00', end_time: '2026-12-07 15:00',
        } });
        expect(result.ok).toBe(false);
        expect(result.message).toContain('会议室搜索结果未读全');
        expect(h.requests).toHaveLength(fallback ? 2 : 1);
      }
    }
  });

  it('会议室搜索返回超出请求大小的页面时，不交回会跳过房间的续页标记', async () => {
    for (const name of ['calendar_room_search', 'calendar_room_freebusy']) {
      const h = createHarness(() => feishuOk({
        rooms: [{ room_id: 'omm_a' }, { room_id: 'omm_b' }], has_more: true, page_token: 'next',
      }));
      const result = await h.call('call_tool', { name, args: {
        keyword: 'A3', page_size: 1, max_rooms: 1,
        start_time: '2026-12-07 14:00', end_time: '2026-12-07 15:00',
      } });
      expect(result.ok).toBe(false);
      expect(result.message).toContain('超过请求的分页大小');
      expect(h.requests).toHaveLength(1);
    }
  });

  it('写入会议室超时后，新建和已有日程都以回读结果为准', async () => {
    for (const name of ['calendar_create_event', 'calendar_attendees_add']) {
      for (const accepted of [false, true]) {
        const h = createHarness((request) => {
          if (request.url.endsWith('/events')) return feishuOk({ event: { event_id: 'evt_1' } });
          if (request.method === 'POST') return { ok: false, message: 'timeout' };
          return feishuOk({
            items: accepted ? [{ type: 'resource', room_id: 'omm_a', attendee_id: 'r1', rsvp_status: 'accept' }] : [],
            has_more: false,
          });
        });
        const result = await h.call('call_tool', { name, args: {
          event_id: 'evt_1', summary: 's', start_time: '2026-12-07 14:00', end_time: '2026-12-07 15:00',
          room_ids: ['omm_a'],
        } });
        expect(result.result).toMatchObject({ data: { booking_state: accepted ? 'booked' : 'unknown', booking_confirmed: accepted } });
        expect(h.requests.filter(request => request.url.includes('/attendees?')).map(request => request.method))
          .toEqual(['POST', 'GET']);
      }
    }
  });

  it('邀请回执截断时保留已创建日程，并提示核对名单', async () => {
    const h = createHarness(request => request.url.endsWith('/events')
      ? feishuOk({ event: { event_id: 'evt_1' } })
      : truncatedCalendarResponse);
    const result = await h.call('call_tool', { name: 'calendar_create_event', args: {
      summary: 's', start_time: '2026-12-07 14:00', end_time: '2026-12-07 15:00', attendee_open_ids: ['ou_a'],
    } });
    expect(result.result).toMatchObject({ data: {
      event: { event_id: 'evt_1' }, attendee_warning: expect.stringContaining('请先核对该日程的参与人列表'),
    } });
    expect(h.requests.map(request => request.method)).toEqual(['POST', 'POST']);
  });

  it('会议室和人员忙闲只将明确的空列表视为空闲', async () => {
    const window = { start_time: '2026-12-07 14:00', end_time: '2026-12-07 15:00' };
    for (const data of [null, {}, { freebusy_list: null }, { freebusy_list: {} }, { freebusy_list: [null] }, { freebusy_list: [] }]) {
      const h = createHarness(() => feishuOk(data));
      const empty = data !== null && 'freebusy_list' in data &&
        Array.isArray(data.freebusy_list) && data.freebusy_list.length === 0;
      const rooms = await h.call('call_tool', { name: 'calendar_room_freebusy', args: { ...window, room_ids: ['omm_a'] } });
      expect(rooms.result).toMatchObject({ data: {
        rooms: [{ status: empty ? 'free' : 'unknown' }],
        available_rooms: empty ? ['omm_a'] : [],
      } });
      const people = await h.call('call_tool', { name: 'calendar_freebusy', args: { ...window, user_ids: ['ou_a'] } });
      expect(people.result).toMatchObject({ data: { people: [{ status: empty ? 'free' : 'unknown' }] } });
      if (!empty) {
        expect((people.result as { data: object }).data).not.toHaveProperty('common_free_slots');
        expect((rooms.result as { data: { rooms: object[] } }).data.rooms[0]).not.toHaveProperty('free_slots');
      }
    }
  });
  const roomA = {
    room_id: 'omm_a', name: 'A3 2F-202', capacity: 8, display_id: 'FM1', room_level_id: 'omb_a3',
    room_status: { status: true }, device: [{ name: '电视' }],
  };
  const roomB = { room_id: 'omm_b', name: 'A3 2F-203', capacity: 4, room_status: { status: true } };
  const roomOff = { room_id: 'omm_off', name: 'A3 2F-204', room_status: { status: false, disable_reason: '装修' } };

  it('calendar_room_search 用用户身份搜会议室,多段关键词无结果时按片段兜底', async () => {
    const h = createHarness((request) => {
      if (!request.url.includes('/vc/v1/rooms/search')) return undefined;
      const body = JSON.parse(request.body!);
      if (body.keyword === 'A3 202') return feishuOk({ rooms: [], has_more: false });
      if (body.keyword === '202') {
        return feishuOk({ rooms: [roomA, { room_id: 'omm_b1', name: 'B1 202', room_status: { status: true } }], has_more: false });
      }
      return feishuOk({ rooms: [], has_more: false });
    });
    const result = await h.call('call_tool', { name: 'calendar_room_search', args: { keyword: 'A3 202' } });
    expect(result.ok).toBe(true);
    expect(h.requests[0].method).toBe('POST');
    expect(h.requests[0].url).toBe('https://open.feishu.cn/open-apis/vc/v1/rooms/search?user_id_type=open_id');
    expect(JSON.parse(h.requests[0].body!)).toEqual({ keyword: 'A3 202', search_level_name: true, page_size: 20 });
    expect(JSON.parse(h.requests[1].body!)).toMatchObject({ keyword: '202', page_size: 20 });
    const data = (result.result as { data: Record<string, unknown> }).data;
    expect(data.matched_by).toBe('token_fallback');
    expect(data.rooms).toEqual([{
      room_id: 'omm_a', name: 'A3 2F-202', capacity: 8, display_id: 'FM1', room_level_id: 'omb_a3',
      enabled: true, devices: ['电视'],
    }]);
  });

  it('calendar_room_freebusy 逐间查忙闲,算空闲时段,查询失败不当空闲', async () => {
    const h = createHarness((request) => {
      if (request.url.includes('/vc/v1/rooms/search')) {
        return feishuOk({ rooms: [roomA, roomB, roomOff], has_more: false });
      }
      if (request.url.includes('/calendar/v4/freebusy/list')) {
        const body = JSON.parse(request.body!);
        if (body.room_id === 'omm_a') {
          return feishuOk({ freebusy_list: [
            { start_time: '2026-12-07T14:00:00+08:00', end_time: '2026-12-07T15:00:00+08:00' },
            { start_time: '2026-12-07T14:30:00+08:00', end_time: '2026-12-07T16:00:00+08:00' },
          ] });
        }
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 193002, msg: 'no permission' }) };
      }
      return undefined;
    });
    const result = await h.call('call_tool', {
      name: 'calendar_room_freebusy',
      args: { keyword: 'A3', start_time: '2026-12-07 13:00', end_time: '2026-12-07 18:00', duration_minutes: 60 },
    });
    expect(result.ok).toBe(true);
    const freebusy = h.requests.filter((r) => r.url.includes('/freebusy/list'));
    // 停用的会议室不查。
    expect(freebusy).toHaveLength(2);
    expect(JSON.parse(freebusy[0].body!)).toEqual({
      time_min: '2026-12-07T13:00:00+08:00', time_max: '2026-12-07T18:00:00+08:00', room_id: 'omm_a',
    });
    const data = (result.result as { data: {
      available_rooms: string[];
      rooms: Array<Record<string, unknown>>;
      note?: string;
    } }).data;
    expect(data.available_rooms).toEqual(['A3 2F-202']);
    expect(data.rooms[0]).toMatchObject({
      room_id: 'omm_a', status: 'partly_free', available: true,
      free_slots: [
        { start_time: '2026-12-07T13:00:00+08:00', end_time: '2026-12-07T14:00:00+08:00', minutes: 60 },
        { start_time: '2026-12-07T16:00:00+08:00', end_time: '2026-12-07T18:00:00+08:00', minutes: 120 },
      ],
    });
    expect(data.rooms[1]).toMatchObject({ room_id: 'omm_b', status: 'unknown' });
    expect(data.rooms[1].available).toBeUndefined();
    expect(data.note).toContain('不能当作空闲');

    const strict = await h.call('call_tool', {
      name: 'calendar_room_freebusy',
      args: { room_ids: ['omm_a'], start_time: '2026-12-07 13:00', end_time: '2026-12-07 18:00' },
    });
    expect((strict.result as { data: { available_rooms: string[]; rooms: Array<{ status: string }> } }).data)
      .toMatchObject({ available_rooms: [], rooms: [{ status: 'busy' }] });

    const bad = await h.call('call_tool', {
      name: 'calendar_room_freebusy',
      args: { room_ids: ['ou_x'], start_time: '2026-12-07 13:00', end_time: '2026-12-07 18:00' },
    });
    expect(bad.ok).toBe(false);
    expect(String(bad.message)).toContain('omm_');
  });

  it('calendar_room_freebusy 保留不足一分钟的空档，并按实际时长判断可用', async () => {
    const start = '2026-12-07T13:00:00+08:00';
    const firstEnd = '2026-12-07T13:00:30+08:00';
    const lastStart = '2026-12-07T13:01:00+08:00';
    const end = '2026-12-07T13:01:30+08:00';
    const h = createHarness((request) => feishuOk({
      freebusy_list: JSON.parse(request.body!).time_max === firstEnd ? [] : [
        { start_time: firstEnd, end_time: lastStart },
      ],
    }));
    const args = { room_ids: ['omm_a'], start_time: start };

    const free = await h.call('call_tool', {
      name: 'calendar_room_freebusy', args: { ...args, end_time: firstEnd },
    });
    expect(free.result).toMatchObject({ data: {
      available_rooms: ['omm_a'],
      rooms: [{ status: 'free', available: true, free_slots: [
        { start_time: start, end_time: firstEnd, minutes: 0.5 },
      ] }],
    } });

    const occupied = await h.call('call_tool', {
      name: 'calendar_room_freebusy', args: { ...args, end_time: end, duration_minutes: 1 },
    });
    expect(occupied.result).toMatchObject({ data: {
      available_rooms: [],
      rooms: [{ status: 'busy', available: false, free_slots: [
        { start_time: start, end_time: firstEnd, minutes: 0.5 },
        { start_time: lastStart, end_time: end, minutes: 0.5 },
      ] }],
    } });
  });

  it('calendar_attendees_add 按去重后的参与人和会议室合计校验单次上限', async () => {
    const h = createHarness();
    const people = Array.from({ length: 1000 }, (_, i) => `ou_${i}`);
    const args = { event_id: 'evt_1', room_ids: ['omm_a', 'omm_a'], need_notification: false };
    const tooMany = await h.call('call_tool', {
      name: 'calendar_attendees_add', args: { ...args, attendee_open_ids: people },
    });
    expect(tooMany.ok).toBe(false);
    expect(tooMany.message).toContain('合计最多 1000');
    expect(h.requests).toHaveLength(0);

    const atLimit = await h.call('call_tool', {
      name: 'calendar_attendees_add',
      args: { ...args, attendee_open_ids: [...people.slice(1), 'ou_1', 'ou_1'] },
    });
    expect(atLimit.ok).toBe(true);
    const { attendees } = JSON.parse(h.requests[0].body!);
    expect(attendees).toHaveLength(1000);
    expect(attendees.at(-1)).toEqual({ type: 'resource', room_id: 'omm_a' });
  });

  it('calendar_attendees_add 预订会议室后回读状态,只有 accept 才算订好', async () => {
    for (const [rsvp, state, confirmed] of [
      ['accept', 'booked', true],
      ['decline', 'failed', false],
    ] as const) {
      const h = createHarness((request) => {
        if (request.url.includes('/attendees?') && request.method === 'GET') {
          return feishuOk({ items: [
            { type: 'user', attendee_id: 'user_1', user_id: 'ou_1', rsvp_status: 'accept' },
            { type: 'resource', attendee_id: 'room_1', room_id: 'omm_a', display_name: 'A3 2F-202', rsvp_status: rsvp },
          ], has_more: false });
        }
        if (request.method === 'POST') return feishuOk({ attendees: [] });
        return undefined;
      });
      const result = await h.call('call_tool', {
        name: 'calendar_attendees_add',
        args: { event_id: 'evt_1', room_ids: [' omm_a ', 'omm_a'], approval_reason: '周会', need_notification: false },
      });
      expect(result.ok).toBe(true);
      expect(JSON.parse(h.requests[0].body!)).toEqual({
        attendees: [{ type: 'resource', room_id: 'omm_a', approval_reason: '周会' }],
        need_notification: false,
      });
      expect(h.requests[1].url).toContain('/calendars/primary/events/evt_1/attendees?user_id_type=open_id&page_size=100');
      const data = (result.result as { data: Record<string, unknown> }).data;
      expect(data.booking_state).toBe(state);
      expect(data.booking_confirmed).toBe(confirmed);
      expect(data.rooms).toEqual([{
        attendee_id: 'room_1', room_id: 'omm_a', name: 'A3 2F-202', rsvp_status: rsvp,
        status_text: expect.any(String),
      }]);
    }

    const h = createHarness();
    const invalid = await h.call('call_tool', { name: 'calendar_attendees_add', args: { event_id: 'evt_1', room_ids: ['A3-202'] } });
    expect(invalid.ok).toBe(false);
    expect(h.requests).toHaveLength(0);
  });

  it('calendar_attendees_add 预约中时再读一次,仍未确认则报告 pending', async () => {
    let reads = 0;
    const h = createHarness((request) => {
      if (request.method === 'GET') {
        reads++;
        return feishuOk({ items: [
          { type: 'resource', attendee_id: 'room_1', room_id: 'omm_a', display_name: 'A3 2F-202', rsvp_status: 'needs_action' },
        ], has_more: false });
      }
      return feishuOk({ attendees: [] });
    });
    const result = await h.call('call_tool', { name: 'calendar_attendees_add', args: { event_id: 'evt_1', room_ids: ['omm_a'] } });
    expect(result.ok).toBe(true);
    expect(reads).toBe(2);
    expect(h.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
    expect((result.result as { data: Record<string, unknown> }).data)
      .toMatchObject({ booking_confirmed: false, booking_state: 'pending' });
  });

  it('calendar_attendees_add 回读失败时报告状态未知,不当成预订成功', async () => {
    const h = createHarness((request) => {
      if (request.method === 'GET') {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 194001, msg: 'no permission' }) };
      }
      return feishuOk({ attendees: [] });
    });
    const result = await h.call('call_tool', { name: 'calendar_attendees_add', args: { event_id: 'evt_1', room_ids: ['omm_a'] } });
    expect(result.ok).toBe(true);
    const data = (result.result as { data: Record<string, unknown> }).data;
    expect(data).toMatchObject({ booking_confirmed: false, booking_state: 'unknown' });
    expect(String(data.booking_note)).toContain('不要重复添加');
  });

  it('calendar_create_event 先校验会议室,再先订会议室后邀请参与人', async () => {
    const h = createHarness((request) => {
      if (request.url.endsWith('/calendars/primary/events')) return feishuOk({ event: { event_id: 'evt_new' } });
      if (request.method === 'GET') {
        return feishuOk({ items: [
          { type: 'resource', attendee_id: 'room_1', room_id: 'omm_a', display_name: 'A3 2F-202', rsvp_status: 'accept' },
        ], has_more: false });
      }
      return feishuOk({ attendees: [] });
    });
    const invalid = await h.call('call_tool', {
      name: 'calendar_create_event',
      args: { summary: 's', start_time: '2026-12-07 14:00', end_time: '2026-12-07 15:00', room_ids: ['bad'] },
    });
    expect(invalid.ok).toBe(false);
    expect(h.requests).toHaveLength(0);

    const prefixOnly = await h.call('call_tool', {
      name: 'calendar_create_event',
      args: { summary: 's', start_time: '2026-12-07 14:00', end_time: '2026-12-07 15:00', room_ids: ['omm_'] },
    });
    expect(prefixOnly.ok).toBe(false);
    expect(prefixOnly.message).toContain('room_ids');
    expect(h.requests).toHaveLength(0);

    for (const args of [
      { attendee_open_ids: 'ou_1' }, { attendee_open_ids: [' '] },
      { attendee_open_ids: ['oc_1'] }, { attendee_open_ids: ['ou_'] },
      { attendee_emails: 'guest@example.com' }, { attendee_emails: [' '] },
      { attendee_emails: ['not-an-email'] },
    ]) {
      const invalidAttendee = await h.call('call_tool', {
        name: 'calendar_create_event',
        args: { summary: 's', start_time: '2026-12-07 14:00', end_time: '2026-12-07 15:00', room_ids: ['omm_a'], ...args },
      });
      expect(invalidAttendee.ok).toBe(false);
      expect(invalidAttendee.message).toContain(Object.keys(args)[0]);
      expect(h.requests).toHaveLength(0);
    }

    const tooMany = await h.call('call_tool', {
      name: 'calendar_create_event',
      args: {
        summary: 's', start_time: '2026-12-07 14:00', end_time: '2026-12-07 15:00',
        room_ids: ['omm_a'], attendee_open_ids: Array.from({ length: 1000 }, (_, i) => `ou_${i}`),
        attendee_emails: ['guest@example.com'],
      },
    });
    expect(tooMany.ok).toBe(false);
    expect(tooMany.message).toContain('合计最多 1000');
    expect(h.requests).toHaveLength(0);

    const result = await h.call('call_tool', {
      name: 'calendar_create_event',
      args: {
        summary: 's', start_time: '2026-12-07 14:00', end_time: '2026-12-07 15:00',
        room_ids: ['omm_a'], attendee_open_ids: [' ou_1 ', 'ou_1'],
        attendee_emails: [' guest@example.com ', 'guest@EXAMPLE.COM'],
      },
    });
    expect(result.ok).toBe(true);
    const posts = h.requests.filter((r) => r.method === 'POST');
    expect(posts).toHaveLength(3);
    expect(JSON.parse(posts[1].body!)).toEqual({
      attendees: [{ type: 'resource', room_id: 'omm_a' }], need_notification: false,
    });
    expect(JSON.parse(posts[2].body!)).toEqual({ attendees: [
      { type: 'user', user_id: 'ou_1' }, { type: 'third_party', third_party_email: 'guest@example.com' },
    ] });
    expect((result.result as { data: Record<string, unknown> }).data).toMatchObject({
      event: { event_id: 'evt_new' }, booking_state: 'booked', booking_confirmed: true,
    });
  });

  it('日程创建回执不完整时报告未知并停止预订和邀请', async () => {
    for (const response of [truncatedCalendarResponse, feishuOk(null), feishuOk({ event: { event_id: ' ' } })]) {
      for (const invitees of [{}, { room_ids: ['omm_a'], attendee_open_ids: ['ou_a'] }]) {
        const h = createHarness(() => response);
        const result = await h.call('call_tool', { name: 'calendar_create_event', args: {
          summary: 's', start_time: '2026-12-07 14:00', end_time: '2026-12-07 15:00', ...invitees,
        } });
        // 回执本身不完整:按"写入结果未知"交卷;信封完整但缺 event_id:仍由操作自己报告。
        const incomplete = response === truncatedCalendarResponse;
        expect(result.ok).toBe(incomplete);
        if (incomplete) {
          expect(result.result).toMatchObject({ outcome: 'unknown', retry_prohibited: true, operation: 'calendar_create_event' });
        }
        const text = incomplete ? String((result.result as { error?: unknown }).error) : result.message;
        expect(text).toContain('日程创建结果未知');
        expect(text).toContain('先按日历、标题和时段核对');
        expect(h.requests).toHaveLength(1);
      }
    }
  });

  it('参与人后续页缺失或截断时，独立查询和预订核验均不采用部分结果', async () => {
    for (const response of [truncatedCalendarResponse, feishuOk({ items: [] }), feishuOk({ has_more: false })]) {
      const h = createHarness((request) => {
        if (request.method === 'POST') return feishuOk({});
        if (request.url.includes('page_token=')) return response;
        return feishuOk({
          items: [{ type: 'resource', room_id: 'omm_a', attendee_id: 'room_1', rsvp_status: 'accept' }],
          has_more: true, page_token: 'p2',
        });
      });
      const query = await h.call('call_tool', { name: 'calendar_event_rooms', args: { event_id: 'evt_1' } });
      expect(query.ok).toBe(false);
      expect(query.message).toContain('未读全');
      const booking = await h.call('call_tool', {
        name: 'calendar_attendees_add', args: { event_id: 'evt_1', room_ids: ['omm_a'] },
      });
      expect(booking.result).toMatchObject({ data: { booking_state: 'unknown', booking_confirmed: false } });
      expect(h.requests.filter(request => request.method === 'GET')).toHaveLength(4);
    }
  });

  it('calendar_event_rooms 翻页只返回会议室参与人', async () => {
    const h = createHarness((request) => {
      if (!request.url.includes('/attendees')) return undefined;
      if (!request.url.includes('page_token=')) {
        return feishuOk({ items: [
          { type: 'user', attendee_id: 'u', rsvp_status: 'accept' },
          { type: 'resource', attendee_id: 'r1', room_id: 'omm_a', display_name: 'A3 2F-202', rsvp_status: 'needs_action' },
        ], has_more: true, page_token: 'p2' });
      }
      return feishuOk({ items: [
        { type: 'resource', attendee_id: 'r2', room_id: 'omm_b', display_name: 'A3 2F-203', rsvp_status: 'removed' },
      ], has_more: false });
    });
    const result = await h.call('call_tool', { name: 'calendar_event_rooms', args: { event_id: 'evt_1', calendar_id: 'cal_1' } });
    expect(result.ok).toBe(true);
    const rooms = (result.result as { data: { rooms: Array<{ attendee_id: string; rsvp_status: string }> } }).data.rooms;
    expect(rooms.map((room) => [room.attendee_id, room.rsvp_status])).toEqual([['r1', 'needs_action'], ['r2', 'removed']]);
    expect(h.requests[1].url).toContain('page_token=p2');
  });

  it('会议室搜索和关键词忙闲查询都提示本页的同名歧义', async () => {
    const h = createHarness((request) => (request.url.includes('/vc/v1/rooms/search')
      ? feishuOk({ rooms: [
        { room_id: 'omm_a3', name: '202', capacity: 10, room_status: { status: true } },
        { room_id: 'omm_a5', name: '202', capacity: 6, room_status: { status: true } },
      ], has_more: false })
      : feishuOk({ freebusy_list: [] })));
    const result = await h.call('call_tool', { name: 'calendar_room_search', args: { keyword: '202' } });
    const data = (result.result as { data: { ambiguous_names?: boolean; note?: string } }).data;
    expect(data.ambiguous_names).toBe(true);
    expect(data.note).toContain('先问用户是哪栋楼');

    const window = { start_time: '2026-12-07 14:00', end_time: '2026-12-07 15:00' };
    const freebusy = await h.call('call_tool', {
      name: 'calendar_room_freebusy', args: { ...window, keyword: '202', max_rooms: 2 },
    });
    expect(freebusy.result).toMatchObject({ data: {
      ambiguous_names: true,
      note: expect.stringContaining('先问用户是哪栋楼'),
      available_rooms: ['omm_a3', 'omm_a5'],
    } });

    const single = createHarness((request) => (request.url.includes('/vc/v1/rooms/search')
      ? feishuOk({ rooms: [{ room_id: 'omm_a3', name: '202', capacity: 10, room_status: { status: true } }], has_more: false })
      : undefined));
    const one = await single.call('call_tool', { name: 'calendar_room_search', args: { keyword: 'A3 202' } });
    expect((one.result as { data: { ambiguous_names?: boolean } }).data.ambiguous_names).toBeUndefined();
  });

  it('calendar_freebusy 合并多人忙闲给出共同空闲,查询失败的人不算有空', async () => {
    const h = createHarness((request) => {
      if (!request.url.includes('/freebusy/list')) return undefined;
      const body = JSON.parse(request.body!);
      if (body.user_id === 'ou_a') {
        return feishuOk({ freebusy_list: [
          { start_time: '2026-12-07T14:00:00+08:00', end_time: '2026-12-07T15:00:00+08:00' },
        ] });
      }
      if (body.user_id === 'ou_b') {
        return feishuOk({ freebusy_list: [
          { start_time: '2026-12-07T14:30:00+08:00', end_time: '2026-12-07T16:00:00+08:00' },
        ] });
      }
      return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 195100, msg: 'user is dismiss' }) };
    });
    const result = await h.call('call_tool', {
      name: 'calendar_freebusy',
      args: { user_ids: ['ou_a', 'ou_b', 'ou_a'], start_time: '2026-12-07 13:00', end_time: '2026-12-07 18:00', duration_minutes: 90 },
    });
    expect(result.ok).toBe(true);
    expect(h.requests).toHaveLength(2);
    expect(h.requests[0].url).toContain('user_id_type=open_id');
    expect(JSON.parse(h.requests[0].body!)).toEqual({
      time_min: '2026-12-07T13:00:00+08:00', time_max: '2026-12-07T18:00:00+08:00', user_id: 'ou_a',
    });
    const data = (result.result as { data: Record<string, unknown> }).data;
    expect(data.common_free_slots).toEqual([
      { start_time: '2026-12-07T13:00:00+08:00', end_time: '2026-12-07T14:00:00+08:00', minutes: 60 },
      { start_time: '2026-12-07T16:00:00+08:00', end_time: '2026-12-07T18:00:00+08:00', minutes: 120 },
    ]);
    expect(data.fitting_slots).toEqual([
      { start_time: '2026-12-07T16:00:00+08:00', end_time: '2026-12-07T18:00:00+08:00', minutes: 120 },
    ]);
    expect(data.people).toMatchObject([{ user_id: 'ou_a', status: 'partly_busy' }, { user_id: 'ou_b', status: 'partly_busy' }]);

    const partial = await h.call('call_tool', {
      name: 'calendar_freebusy',
      args: { user_ids: ['ou_a', 'ou_gone'], start_time: '2026-12-07 13:00', end_time: '2026-12-07 18:00' },
    });
    const partialData = (partial.result as { data: { people: Array<{ status: string }>; note: string } }).data;
    expect(partialData.people[1].status).toBe('unknown');
    expect(partialData.note).toContain('不能说成所有人都有空');

    const before = h.requests.length;
    const bad = await h.call('call_tool', {
      name: 'calendar_freebusy',
      args: { user_ids: ['omm_a'], start_time: '2026-12-07 13:00', end_time: '2026-12-07 18:00' },
    });
    expect(bad.ok).toBe(false);
    expect(String(bad.message)).toContain('ou_');
    expect(h.requests).toHaveLength(before);
  });

  it('calendar_freebusy 区分全忙、部分忙和全空，短空档仍算部分忙', async () => {
    const h = createHarness((request) => {
      const { user_id: userId } = JSON.parse(request.body!);
      if (userId === 'ou_free') return feishuOk({ freebusy_list: [] });
      return feishuOk({ freebusy_list: [
        { start_time: '2026-12-07T12:00:00+08:00', end_time: '2026-12-07T14:00:00+08:00' },
        {
          start_time: userId === 'ou_full' ? '2026-12-07T14:00:00+08:00' : '2026-12-07T14:00:30+08:00',
          end_time: '2026-12-07T16:00:00+08:00',
        },
      ] });
    });
    const result = await h.call('call_tool', { name: 'calendar_freebusy', args: {
      user_ids: ['ou_full', 'ou_partial', 'ou_free'],
      start_time: '2026-12-07 13:00', end_time: '2026-12-07 15:00', duration_minutes: 1,
    } });
    expect(result.result).toMatchObject({ data: {
      people: [
        { user_id: 'ou_full', status: 'busy' },
        { user_id: 'ou_partial', status: 'partly_busy' },
        { user_id: 'ou_free', status: 'free' },
      ],
      common_free_slots: [], fitting_slots: [],
    } });
  });

  it('calendar_event_search 按关键词和过滤条件搜日程', async () => {
    const h = createHarness((request) => (request.url.includes('/events/search')
      ? feishuOk({ items: [{ event_id: 'evt_weekly', summary: '周会' }], page_token: 'next' })
      : undefined));
    const result = await h.call('call_tool', {
      name: 'calendar_event_search',
      args: {
        query: '周会', start_time: '2026-12-04 00:00', end_time: '2026-12-05 00:00',
        user_ids: ['ou_a'], room_ids: ['omm_a'],
      },
    });
    expect(result.ok).toBe(true);
    expect(h.requests[0].method).toBe('POST');
    expect(h.requests[0].url).toContain('/calendars/primary/events/search');
    expect(JSON.parse(h.requests[0].body!)).toEqual({
      query: '周会',
      filter: {
        start_time: { timestamp: String(Date.parse('2026-12-04T00:00:00+08:00') / 1000) },
        end_time: { timestamp: String(Date.parse('2026-12-05T00:00:00+08:00') / 1000) },
        user_ids: ['ou_a'], room_ids: ['omm_a'],
      },
    });
    expect(result.result).toMatchObject({ data: { events: [{ event_id: 'evt_weekly' }], page_token: 'next' } });
  });

  it('calendar_list_events 传 expand_recurring 时按实例视图展开重复日程', async () => {
    const h = createHarness((request) => (request.url.includes('/instance_view')
      ? feishuOk({ items: [{ event_id: 'evt_weekly_1796457600', summary: '周会' }] })
      : undefined));
    const result = await h.call('call_tool', {
      name: 'calendar_list_events',
      args: { start_time: '2026-12-04 00:00', end_time: '2026-12-05 00:00', expand_recurring: true },
    });
    expect(result.ok).toBe(true);
    expect(h.requests[0].url).toContain('/calendars/primary/events/instance_view?');
    expect(h.requests[0].url).toContain('start_time=' + Date.parse('2026-12-04T00:00:00+08:00') / 1000);
    expect(result.result).toMatchObject({ data: { events: [{ event_id: 'evt_weekly_1796457600' }], expanded: true } });

    await h.call('call_tool', {
      name: 'calendar_list_events', args: { start_time: '2026-12-04 00:00', end_time: '2026-12-05 00:00' },
    });
    expect(h.requests[1].url).not.toContain('instance_view');
  });

  it.each([
    ['+08:00', '2026-12-07T06:00:00Z', '2026-12-07T07:00:00Z', {}],
    ['-0330', '2026-12-07T17:30:00Z', '2026-12-07T18:30:00Z', {}],
    ['America/New_York', '2026-12-07T19:00:00Z', '2026-12-07T20:00:00Z', { timezone: 'America/New_York' }],
  ])('新建和修改日程按 %s 解析时间，并发送飞书支持的时区字段', async (timeZone, start, end, expectedZone) => {
    const h = createHarness(() => feishuOk({ event: { event_id: 'evt_new' } }));
    const times = { start_time: '2026-12-07 14:00', end_time: '2026-12-07 15:00', time_zone: timeZone };
    const created = await h.call('call_tool', { name: 'calendar_create_event', args: { summary: '测试', ...times } });
    const updated = await h.call('call_tool', { name: 'calendar_event_update', args: { event_id: 'evt_new', ...times } });
    expect(created.ok).toBe(true);
    expect(updated.ok).toBe(true);
    expect(h.requests.map(request => request.method)).toEqual(['POST', 'PATCH']);
    for (const request of h.requests) {
      const body = JSON.parse(request.body!);
      expect(body.start_time).toEqual({ timestamp: String(Date.parse(start) / 1000), ...expectedZone });
      expect(body.end_time).toEqual({ timestamp: String(Date.parse(end) / 1000), ...expectedZone });
    }
  });

  it('calendar_create_event 与 calendar_event_update 支持视频会议、提醒、重复规则和公开范围', async () => {
    const h = createHarness((request) => (request.url.endsWith('/calendars/primary/events')
      ? feishuOk({ event: { event_id: 'evt_new' } })
      : undefined));
    const bad = await h.call('call_tool', {
      name: 'calendar_create_event',
      args: { summary: 's', start_time: '2026-12-07 14:00', end_time: '2026-12-07 15:00', visibility: 'secret' },
    });
    expect(bad.ok).toBe(false);
    expect(h.requests).toHaveLength(0);
    const badRule = await h.call('call_tool', {
      name: 'calendar_create_event',
      args: { summary: 's', start_time: '2026-12-07 14:00', end_time: '2026-12-07 15:00', recurrence: 'every monday' },
    });
    expect(badRule.ok).toBe(false);
    expect(h.requests).toHaveLength(0);

    const created = await h.call('call_tool', {
      name: 'calendar_create_event',
      args: {
        summary: '周会', start_time: '2026-12-07 14:00', end_time: '2026-12-07 15:00',
        video_meeting: true, reminders: [15, 5, 15], recurrence: 'RRULE:FREQ=WEEKLY;BYDAY=MO',
        visibility: 'public', free_busy_status: 'busy', attendee_ability: 'can_see_others',
      },
    });
    expect(created.ok).toBe(true);
    expect(JSON.parse(h.requests[0].body!)).toMatchObject({
      start_time: { timezone: 'Asia/Shanghai' },
      vchat: { vc_type: 'vc' },
      reminders: [{ minutes: 15 }, { minutes: 5 }],
      recurrence: 'FREQ=WEEKLY;BYDAY=MO',
      visibility: 'public', free_busy_status: 'busy', attendee_ability: 'can_see_others',
    });

    const updated = await h.call('call_tool', {
      name: 'calendar_event_update',
      args: { event_id: 'evt_new', video_meeting: false, reminders: [] },
    });
    expect(updated.ok).toBe(true);
    expect(h.requests[1].method).toBe('PATCH');
    expect(JSON.parse(h.requests[1].body!)).toEqual({ vchat: { vc_type: 'no_meeting' }, reminders: [] });
  });

  it('权限错误优先上报 permission_violations 中的非空 scope', async () => {
    const h = createHarness(() => ({
      ok: true, status: 200, headers: {},
      body: JSON.stringify({
        code: 12345,
        msg: 'field validation failed',
        error: {
          permission_violations: [
            { subject: 'approval:task:read' },
            { subject: '' },
            { subject: '   ' },
            { subject: 'approval:task:write' },
            { subject: 'approval:task:read' },
            null,
          ],
        },
      }),
    }));

    const result = await h.call('call_tool', { name: 'approval_tasks', args: { topic: 1 } });
    expect(result.ok).toBe(false);
    expect(h.scopeReports).toHaveLength(1);
    expect(h.scopeReports[0]).toEqual({
      url: '/oauth/feishu_account/insufficient-scopes',
      method: 'POST',
      body: JSON.stringify({ scopes: ['approval:task:read', 'approval:task:write'] }),
    });
  });

  it('结构化 scope 缺席时从权限错误消息保守提取并去重', async () => {
    const h = createHarness(() => ({
      ok: true, status: 200, headers: {},
      body: JSON.stringify({
        code: 99991679,
        msg: 'missing scopes approval:task:read, approval:task:write and approval:task:read',
      }),
    }));

    const result = await h.call('call_tool', { name: 'approval_tasks', args: { topic: 1 } });
    expect(result.ok).toBe(false);
    expect(JSON.parse(h.scopeReports[0].body!)).toEqual({
      scopes: ['approval:task:read', 'approval:task:write'],
    });
  });

  it('非权限类错误即使消息含 scope 形状 token 也不上报', async () => {
    const h = createHarness(() => ({
      ok: true, status: 400, headers: {},
      body: JSON.stringify({ code: 12345, msg: 'invalid parameter approval:task:read' }),
    }));

    const result = await h.call('call_tool', { name: 'approval_tasks', args: { topic: 1 } });
    expect(result.ok).toBe(false);
    expect(h.scopeReports).toHaveLength(0);
  });

  it('缺失 scope 上报失败不改变原有错误返回', async () => {
    const h = createHarness(
      () => ({
        ok: true, status: 200, headers: {},
        body: JSON.stringify({ code: 99991679, msg: 'missing scope approval:task:read' }),
      }),
      () => Promise.reject(new Error('host endpoint unavailable')),
    );

    const result = await h.call('call_tool', { name: 'approval_tasks', args: { topic: 1 } });
    expect(result.ok).toBe(false);
    expect(String(result.message)).toContain('飞书 API 返回错误(code 99991679):missing scope approval:task:read');
    expect(h.scopeReports).toHaveLength(1);
  });

  it.each([
    { name: 'im_send_message', args: { receive_id: 'oc_external_test', receive_id_type: 'chat_id', content: 'test only' } },
    { name: 'im_send_message', args: { message_id: 'om_external_test', content: 'test only' } },
    { name: 'im_read_messages', args: { container_id: 'oc_external_test' } },
  ])('$name: 外部会话拒绝指向应用管理员，单次请求且不触发重新授权', async ({ name, args }) => {
    const h = createHarness(() => ({
      ok: true, status: 400, headers: {},
      body: JSON.stringify({
        code: 230027, msg: 'no permission to operate external chats',
        error: { log_id: 'EXTERNAL_CHAT_TEST_123' },
      }),
    }));
    const result = await h.call('call_tool', { name, args });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('外部会话');
    expect(result.message).toContain('应用管理员');
    expect(result.message).toContain('不保证');
    expect(result.message).toContain('user_access_token');
    expect(result.message).toContain('EXTERNAL_CHAT_TEST_123');
    expect(result.message).not.toContain('重新点「连接账号」');
    expect(h.scopeReports).toHaveLength(0);
    expect(h.requests).toHaveLength(1);
  });

  it('230027 的普通缺失 scope 仍上报，不误判成外部群配置', async () => {
    const h = createHarness(() => ({
      ok: true, status: 400,
      body: JSON.stringify({ code: 230027, msg: 'requires im:message.send_as_user scope' }),
    }));
    const result = await h.call('call_tool', {
      name: 'im_send_message', args: { receive_id: 'ou_test', content: 'test only' },
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('重新点「连接账号」');
    expect(result.message).not.toContain('应用管理员');
    expect(JSON.parse(h.scopeReports[0].body!)).toEqual({ scopes: ['im:message.send_as_user'] });
  });

  it('外部会话错误同时含有真实缺失 scope 时仍保留补权流程', async () => {
    const h = createHarness(() => ({
      ok: true, status: 400,
      body: JSON.stringify({
        code: 230027, msg: 'no permission to operate external chats',
        error: { permission_violations: [{ subject: 'im:message.send_as_user' }] },
      }),
    }));
    const result = await h.call('call_tool', {
      name: 'im_send_message', args: { receive_id: 'ou_test', content: 'test only' },
    });
    expect(result.ok).toBe(false);
    expect(JSON.parse(h.scopeReports[0].body!)).toEqual({ scopes: ['im:message.send_as_user'] });
  });

  it('不把笼统的 230027 access denied 猜成外部群错误', async () => {
    const h = createHarness(() => ({
      ok: true, status: 400,
      body: JSON.stringify({ code: 230027, msg: 'access denied for this operation' }),
    }));
    const result = await h.call('call_tool', { name: 'approval_tasks', args: { topic: 1 } });
    expect(result.ok).toBe(false);
    expect(result.message).not.toContain('外部会话');
    expect(h.scopeReports).toHaveLength(0);
  });

  it('外部群诊断仅输出格式合法的日志编号', async () => {
    const h = createHarness(() => ({
      ok: true, status: 400,
      body: JSON.stringify({
        code: 230027, msg: 'no permission to operate external chats',
        error: { log_id: 'private detail\nBearer secret' },
      }),
    }));
    const result = await h.call('call_tool', { name: 'im_read_messages', args: { container_id: 'oc_test' } });
    expect(result.ok).toBe(false);
    expect(result.message).not.toContain('private detail');
    expect(result.message).not.toContain('Bearer secret');
  });

  it('审批定义发现操作按 user API 构造 body、路径与 query', async () => {
    const h = createHarness();

    const searched = await h.call('call_tool', {
      name: 'approval_definitions_search',
      args: {
        keyword: '请假',
        locale: 'zh-CN',
        page_size: 20,
        page_token: 'page_2',
      },
    });
    expect(searched.ok).toBe(true);
    expect(h.requests[0]).toMatchObject({
      url: 'https://open.feishu.cn/open-apis/approval/v4/approvals/search_launchable',
      method: 'POST',
    });
    expect(JSON.parse(h.requests[0].body!)).toEqual({
      keyword: '请假',
      locale: 'zh-CN',
      page_size: 20,
      page_token: 'page_2',
    });

    const detail = await h.call('call_tool', {
      name: 'approval_definition_get',
      args: { approval_code: 'approval /中文', locale: 'en-US' },
    });
    expect(detail.ok).toBe(true);
    expect(h.requests[1]).toMatchObject({
      url: 'https://open.feishu.cn/open-apis/approval/v4/approvals/' +
        'approval%20%2F%E4%B8%AD%E6%96%87/detail?locale=en-US',
      method: 'GET',
    });

    const before = h.requests.length;
    const missing = await h.call('call_tool', { name: 'approval_definition_get', args: {} });
    expect(missing.ok).toBe(false);
    expect(String(missing.message)).toContain('需要 approval_code');
    expect(h.requests).toHaveLength(before);
  });

  it('meeting_content 单场 VC 详情失败时以 missing 占位保留,不整体降级也不漏会', async () => {
    const h = createHarness((request) => {
      if (request.url.includes('/open-apis/vc/v1/meetings/search')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [
            { id: 'm-ok', display_info: '晨会\n7月28日 09:00 | 组织者:张三' },
            { id: 'm-bad', display_info: '外部评审会\n7月28日 10:00 | 组织者:李四' },
          ], has_more: false } }),
        };
      }
      if (request.url.includes('/open-apis/vc/v1/meetings/m-ok')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { meeting: { id: 'm-ok', topic: '晨会', start_time: '1754280000', end_time: '1754283600', note_id: '' } } }),
        };
      }
      if (request.url.includes('/open-apis/vc/v1/meetings/m-bad')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 99991663, msg: 'forbidden' }) };
      }
      return undefined;
    });

    const r = await h.call('call_tool', { name: 'meeting_content', args: { date: '2026-08-04' } });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: { events: Array<Record<string, unknown>> } }).data;
    const names = data.events.map((e) => e.summary);
    // 成功那场保留(即时会议不因整体降级丢失),失败那场以卡片名占位、标 missing 并写明原因。
    expect(names).toContain('晨会');
    expect(names).toContain('外部评审会');
    const placeholder = data.events.find((e) => e.summary === '外部评审会')!;
    expect(placeholder.status).toBe('missing_detail_unavailable');
    expect(String(placeholder.reason)).toContain('详情接口没拿到');
    // 汇总行分开计数:晨会(详情成功但没纪要)记「未开妙记」,占位场记「详情读取失败」,互不混淆。
    const summaryLine = String((r.result as { data: { summary_line?: string } }).data.summary_line ?? '');
    expect(summaryLine).toContain('1 场会议详情读取失败');
    expect(summaryLine).toContain('1 场未开妙记');
    // 不整体降级:日历 instance_view 覆盖不了即时会议,不应被请求。
    expect(h.requests.some((req) => req.url.includes('/events/instance_view'))).toBe(false);
  });

  it('vc_list_meetings 与 minutes_search 将 me 替换为连接账号并去重', async () => {
    const env = (data: unknown) => ({
      ok: true, status: 200, headers: {},
      body: JSON.stringify({ code: 0, msg: 'ok', data }),
    });
    const vc = createHarness((request) => {
      if (request.url.endsWith('/open-apis/authen/v1/user_info')) {
        return env({ name: '连接账号甲', open_id: 'ou_self', union_id: 'on_self' });
      }
      if (request.url.includes('/open-apis/vc/v1/meetings/search')) {
        return env({ items: [{ id: 'meeting_1' }], has_more: false });
      }
      return undefined;
    });
    const vcResult = await vc.call('call_tool', {
      name: 'vc_list_meetings',
      args: {
        organizer_ids: ['ou_self', 'me', 'ou_organizer', 'me'],
        participant_ids: ['me', 'ou_participant', 'ou_self'],
      },
    });
    expect(vcResult.ok).toBe(true);
    expect(vc.requests.filter((request) => request.url.endsWith('/open-apis/authen/v1/user_info')))
      .toHaveLength(1);
    const vcRequest = vc.requests.find((request) => request.url.includes('/open-apis/vc/v1/meetings/search'))!;
    expect(JSON.parse(vcRequest.body!)).toEqual({
      meeting_filter: {
        participant_ids: ['ou_self', 'ou_participant'],
        organizer_ids: ['ou_self', 'ou_organizer'],
      },
    });
    expect((vcResult.result as { data: Record<string, unknown> }).data.connected_account)
      .toEqual({ name: '连接账号甲', open_id: 'ou_self' });

    const minutes = createHarness((request) => {
      if (request.url.endsWith('/open-apis/authen/v1/user_info')) {
        return env({ name: '连接账号甲', open_id: 'ou_self' });
      }
      if (request.url.includes('/open-apis/minutes/v1/minutes/search')) {
        return env({ items: [{ token: 'minute_1' }], has_more: false });
      }
      return undefined;
    });
    const minutesResult = await minutes.call('call_tool', {
      name: 'minutes_search',
      args: {
        owner_ids: ['me', 'ou_owner', 'ou_self'],
        participant_ids: ['ou_participant', 'me', 'ou_participant'],
      },
    });
    expect(minutesResult.ok).toBe(true);
    expect(minutes.requests.filter((request) => request.url.endsWith('/open-apis/authen/v1/user_info')))
      .toHaveLength(1);
    const minutesRequest = minutes.requests.find((request) => request.url.includes('/open-apis/minutes/v1/minutes/search'))!;
    expect(JSON.parse(minutesRequest.body!)).toEqual({
      filter: {
        owner_ids: ['ou_self', 'ou_owner'],
        participant_ids: ['ou_participant', 'ou_self'],
      },
    });
    expect((minutesResult.result as { data: Record<string, unknown> }).data.connected_account)
      .toEqual({ name: '连接账号甲', open_id: 'ou_self' });
  });

  it('vc_list_meetings 与 minutes_search 的 me 解析错误整体透传', async () => {
    const h = createHarness((request) => {
      if (request.url.endsWith('/open-apis/authen/v1/user_info')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 12345, msg: 'identity unavailable' }),
        };
      }
      return undefined;
    });
    const vc = await h.call('call_tool', {
      name: 'vc_list_meetings',
      args: { organizer_ids: ['me'] },
    });
    expect(vc.ok).toBe(false);
    expect(String(vc.message)).toContain('identity unavailable');
    const minutes = await h.call('call_tool', {
      name: 'minutes_search',
      args: { owner_ids: ['me'] },
    });
    expect(minutes.ok).toBe(false);
    expect(String(minutes.message)).toContain('identity unavailable');
    expect(h.requests.some((request) => request.url.includes('/meetings/search'))).toBe(false);
    expect(h.requests.some((request) => request.url.includes('/minutes/search'))).toBe(false);
  });

  it('vc_list_meetings 与 minutes_search 无 me 时不请求连接账号', async () => {
    const env = (data: unknown) => ({
      ok: true, status: 200, headers: {},
      body: JSON.stringify({ code: 0, msg: 'ok', data }),
    });
    const h = createHarness((request) => {
      if (request.url.includes('/open-apis/vc/v1/meetings/search')) return env({ items: [], has_more: false });
      if (request.url.includes('/open-apis/minutes/v1/minutes/search')) return env({ items: [], has_more: false });
      return undefined;
    });
    const vc = await h.call('call_tool', {
      name: 'vc_list_meetings',
      args: { organizer_ids: ['ou_organizer'], participant_ids: ['ou_participant'] },
    });
    expect(vc.ok).toBe(true);
    expect((vc.result as { data: Record<string, unknown> }).data).not.toHaveProperty('connected_account');
    const minutes = await h.call('call_tool', {
      name: 'minutes_search',
      args: { owner_ids: ['ou_owner'], participant_ids: ['ou_participant'] },
    });
    expect(minutes.ok).toBe(true);
    expect((minutes.result as { data: Record<string, unknown> }).data).not.toHaveProperty('connected_account');
    expect(h.requests.some((request) => request.url.endsWith('/open-apis/authen/v1/user_info'))).toBe(false);
  });

  it('审批操作使用用户态端点且不注入 user_id', async () => {
    const h = createHarness();

    const tasks = await h.call('call_tool', {
      name: 'approval_tasks',
      args: {
        topic: 1,
        definition_code: 'approval_def',
        start_timestamp: '1722384000',
        end_timestamp: '1722470400',
        locale: 'zh-CN',
        page_size: 20,
        page_token: 'page_2',
      },
    });
    expect(tasks.ok).toBe(true);
    const taskRequest = h.requests.find((request) => request.url.includes('/approval/v4/tasks?'))!;
    const taskUrl = new URL(taskRequest.url);
    expect(taskUrl.pathname).toBe('/open-apis/approval/v4/tasks');
    expect(Object.fromEntries(taskUrl.searchParams)).toEqual({
      topic: '1',
      definition_code: 'approval_def',
      start_timestamp: '1722384000',
      end_timestamp: '1722470400',
      locale: 'zh-CN',
      page_size: '20',
      page_token: 'page_2',
    });

    const detail = await h.call('call_tool', {
      name: 'approval_instance_get',
      args: { instance_code: 'inst_detail', locale: 'en-US' },
    });
    expect(detail.ok).toBe(true);
    const detailRequest = h.requests.find((request) => request.url.includes('/approval/v4/instances/detail?'))!;
    const detailUrl = new URL(detailRequest.url);
    expect(detailUrl.pathname).toBe('/open-apis/approval/v4/instances/detail');
    expect(Object.fromEntries(detailUrl.searchParams)).toEqual({
      instance_code: 'inst_detail',
      locale: 'en-US',
    });

    const approved = await h.call('call_tool', {
      name: 'approval_approve',
      args: {
        instance_code: 'inst_1',
        task_id: 'task_1',
        comment: '同意',
        form: [{ id: 'widget_1', value: 'ok' }],
      },
    });
    expect(approved.ok).toBe(true);
    const approveRequest = h.requests.find((request) => request.url.endsWith('/approval/v4/tasks/pass'))!;
    expect(approveRequest.method).toBe('POST');
    expect(JSON.parse(approveRequest.body!)).toEqual({
      instance_code: 'inst_1',
      task_id: 'task_1',
      comment: '同意',
      form: '[{"id":"widget_1","value":"ok"}]',
    });

    const rejected = await h.call('call_tool', {
      name: 'approval_reject',
      args: { instance_code: 'inst_2', task_id: 'task_2', comment: '信息不完整' },
    });
    expect(rejected.ok).toBe(true);
    const rejectRequest = h.requests.find((request) => request.url.endsWith('/approval/v4/tasks/refuse'))!;
    expect(rejectRequest.method).toBe('POST');
    expect(JSON.parse(rejectRequest.body!)).toEqual({
      instance_code: 'inst_2',
      task_id: 'task_2',
      comment: '信息不完整',
    });

    const created = await h.call('call_tool', {
      name: 'approval_instance_create',
      args: {
        approval_code: 'approval_create',
        form: [],
        node_approver_list: [{ key: 'node_1', value: ['ou_approver'] }],
        node_cc_list: [{ key: 'node_2', value: ['ou_cc'] }],
        uuid: 'request-uuid',
      },
    });
    expect(created.ok).toBe(true);
    const createRequest = h.requests.find((request) =>
      request.method === 'POST' && request.url.endsWith('/open-apis/approval/v4/instances/initiate'),
    )!;
    expect(JSON.parse(createRequest.body!)).toEqual({
      approval_code: 'approval_create',
      form: '[]',
      node_approver_list: [{ key: 'node_1', value: ['ou_approver'] }],
      node_cc_list: [{ key: 'node_2', value: ['ou_cc'] }],
      uuid: 'request-uuid',
    });

    const cancelled = await h.call('call_tool', {
      name: 'approval_instance_cancel',
      args: { instance_code: 'inst_3' },
    });
    expect(cancelled.ok).toBe(true);
    const cancelRequest = h.requests.find((request) => request.url.endsWith('/approval/v4/instances/recall'))!;
    expect(cancelRequest.method).toBe('POST');
    expect(JSON.parse(cancelRequest.body!)).toEqual({
      instance_code: 'inst_3',
    });

    expect(h.requests.some((request) => request.url.includes('/authen/v1/user_info'))).toBe(false);
  });

  it('media_download 图片路径:as:media 入总仓并交回取件地址 media_url', async () => {
    const r = await harness.call('call_tool', {
      name: 'media_download',
      args: { file_token: 'tok123' },
    });
    expect(r.ok).toBe(true);
    const result = r.result as { media_url?: string; xdt_image_url?: string; hash?: string; xdt_media_inline?: boolean };
    expect(result.media_url).toBe('cindy-media://blobs/x.png');
    expect(result.xdt_image_url).toBe('cindy-media://blobs/x.png');
    expect(result.hash).toBe('a'.repeat(64));
    // 内联意图令牌:主机层据此把"别嵌 markdown"禁令换成内联指引(图文并茂)。
    expect(result.xdt_media_inline).toBe(true);
  });

  it('票据语义:下载缺 save_dir / 上传缺 dir·attachments 时报引导话术,不出网', async () => {
    const before = harness.requests.length;
    const dl = await harness.call('call_tool', {
      name: 'media_download',
      args: { file_token: 'tok', resource_type: 'file' },
    });
    expect(dl.ok).toBe(false);
    expect(String(dl.message)).toContain('save_dir');
    const up = await harness.call('call_tool', { name: 'im_upload_file', args: { file_type: 'pdf' } });
    expect(up.ok).toBe(false);
    expect(String(up.message)).toContain('dir');
    const img = await harness.call('call_tool', { name: 'im_upload_image', args: {} });
    expect(img.ok).toBe(false);
    expect(harness.requests.length).toBe(before);
  });

  it('上传走主机代组通道:attachments 指纹 → upload;dir 票据 → uploadDir.fileField', async () => {
    const hash = 'a'.repeat(64);
    await harness.call('call_tool', { name: 'im_upload_image', args: {}, attachments: [hash] });
    const uploadReq = harness.requests.find((r) => r.upload?.hashes?.includes(hash));
    expect(uploadReq).toBeTruthy();
    expect(uploadReq!.url).toContain('/open-apis/im/v1/images');

    const token = '11111111-2222-4333-8444-555555555555';
    await harness.call('call_tool', {
      name: 'im_upload_file',
      args: { file_type: 'pdf' },
      dir_deposit: { token, rel_paths: ['report.pdf'] },
    });
    const dirReq = harness.requests.find((r) => r.uploadDir?.token === token);
    expect(dirReq).toBeTruthy();
    expect(dirReq!.url).toContain('/open-apis/im/v1/files');
    expect(dirReq!.uploadDir!.fileField).toBe('file');
  });

  it('大结果泄洪:超 50KB 经 fs 槽写 workdir 只交路径(out_file 等价回归)', async () => {
    const r = await harness.call('call_tool', {
      name: 'contact_get_user',
      args: { open_id: 'ou_1' },
      out_file: 'tmp/feishu-user.json',
    });
    expect(r.ok).toBe(true);
    expect((r.result as { saved_to?: string }).saved_to).toBe('tmp/feishu-user.json');
    const fsReq = harness.sent.find((m) => m.type === 'fs-request');
    expect(fsReq?.root).toBe('workdir');
  });

  it('list_tools 随类目打包共享使用规则(老 MCP bundledRules 同款)', async () => {
    const r = await harness.call('list_tools', { category: 'docx' });
    expect(r.ok).toBe(true);
    const result = r.result as {
      recommended: Array<{ name: string; rules?: string[] }>;
      rules?: Record<string, string>;
    };
    // 精品工具条目引用规则 key。
    const docxRead = result.recommended.find((t) => t.name === 'docx_read');
    expect(docxRead?.rules).toEqual(['read']);
    const docxAppend = result.recommended.find((t) => t.name === 'docx_append_blocks');
    expect(docxAppend?.rules).toEqual(['docx-edit', 'mutation-confirm']);
    const docxCreate = result.recommended.find((t) => t.name === 'docx_create');
    expect(docxCreate?.rules).toEqual(['docx-edit', 'mutation-confirm']);
    // 顶层 rules 打包全文:read(读取行为规范)+ 写约定 + 直通说明。
    expect(Object.keys(result.rules ?? {}).sort()).toEqual(
      ['docx-edit', 'generated-tools', 'mutation-confirm', 'read'],
    );
    expect(result.rules!.read).toContain('总原则:文字 + 附件 并茂');
    expect(result.rules!.read).toContain('完整性硬规矩');
    expect(result.rules!.read).toContain('display_hints');
    expect(result.rules!['mutation-confirm']).toContain('AskUserQuestion');
    expect(result.rules!['mutation-confirm']).toContain('将以连接账号 X 的身份执行');
    const misc = await harness.call('list_tools', { category: 'misc' });
    const miscResult = misc.result as {
      recommended: Array<{ name: string; rules?: string[] }>;
      rules?: Record<string, string>;
    };
    expect(miscResult.recommended.find((tool) => tool.name === 'whoami')?.rules).toEqual(['identity']);
    expect(miscResult.rules?.identity).toContain('当前连接的飞书账号');
    // im 类目:read 规则经 im_read_messages 带入,generated-tools 经直通面带入。
    const im = await harness.call('list_tools', { category: 'im' });
    const imResult = im.result as {
      recommended: Array<{ name: string; rules?: string[] }>;
      rules?: Record<string, string>;
    };
    const imRules = imResult.rules ?? {};
    expect(Object.keys(imRules)).toContain('read');
    expect(Object.keys(imRules)).toContain('mutation-confirm');
    expect(imResult.recommended.find((tool) => tool.name === 'im_search_messages')?.rules)
      .toEqual(['read', 'identity']);
    const approval = await harness.call('list_tools', { category: 'approval' });
    const approvalResult = approval.result as {
      recommended: Array<{ name: string; rules?: string[] }>;
      rules?: Record<string, string>;
    };
    expect(approvalResult.recommended.find((tool) => tool.name === 'approval_tasks')?.rules)
      .toEqual(['identity']);
    expect(approvalResult.rules?.identity).toContain('当前连接的飞书账号');
    const vc = await harness.call('list_tools', { category: 'vc' });
    const vcResult = vc.result as {
      recommended: Array<{ name: string; rules?: string[] }>;
      rules?: Record<string, string>;
    };
    expect(vcResult.recommended.find((tool) => tool.name === 'vc_list_meetings')?.rules)
      .toEqual(['identity']);
    expect(vcResult.rules?.identity).toContain('当前连接的飞书账号');
    const minutes = await harness.call('list_tools', { category: 'minutes' });
    const minutesResult = minutes.result as {
      recommended: Array<{ name: string; rules?: string[] }>;
      rules?: Record<string, string>;
    };
    expect(minutesResult.recommended.find((tool) => tool.name === 'minutes_search')?.rules)
      .toEqual(['identity']);
    expect(minutesResult.rules?.identity).toContain('当前连接的飞书账号');
  });

  it('docx_create 支持根目录和指定文件夹创建并返回可点击链接', async () => {
    const h = createHarness((request) => {
      if (request.method === 'POST' && request.url.endsWith('/open-apis/docx/v1/documents')) {
        return {
          ok: true,
          status: 200,
          headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { document: { document_id: 'dox_new', title: '周报' } } }),
        };
      }
      return undefined;
    });
    const rootCreated = await h.call('call_tool', { name: 'docx_create', args: {} });
    expect(rootCreated.ok).toBe(true);
    expect(JSON.parse(h.requests[0].body!)).toEqual({});
    expect((rootCreated.result as { data?: Record<string, unknown> }).data).toMatchObject({
      document_id: 'dox_new',
      document_url: 'https://feishu.cn/docx/dox_new',
      folder_token: '',
    });

    const created = await h.call('call_tool', {
      name: 'docx_create',
      args: { folder_token: '  fld 123  ', title: '  周报  ' },
    });
    expect(created.ok).toBe(true);
    const request = h.requests[1];
    expect(request.method).toBe('POST');
    expect(request.url).toBe('https://open.feishu.cn/open-apis/docx/v1/documents');
    expect(JSON.parse(request.body!)).toEqual({ folder_token: 'fld 123', title: '周报' });
    expect((created.result as { data?: Record<string, unknown> }).data).toMatchObject({
      document_id: 'dox_new',
      document_url: 'https://feishu.cn/docx/dox_new',
      folder_token: 'fld 123',
      title: '周报',
    });
  });

  it('docx_read 返回对齐老 MCP:评论/user_map/available_images/五套清单/display_hints', async () => {
    const blocks = [
      { block_id: 'b1', block_type: 3, heading1: { elements: [{ text_run: { content: '第一节' } }], style: { folded: true } } },
      {
        block_id: 'b2', block_type: 2,
        text: {
          elements: [
            { text_run: { content: '旧规则', text_element_style: { strikethrough: true } } },
            { text_run: { content: '新规则' } },
            { mention_user: { user_id: 'ou_abc' } },
            { mention_doc: { token: 'doxAAA', obj_type: 22, url: 'https://feishu.cn/docx/doxAAA', title: '引用文档' } },
          ],
        },
      },
      { block_id: 'b3', block_type: 27, image: { token: 'imgTok1' } },
      { block_id: 'b4', block_type: 30, sheet: { token: 'shtX_tab1' } },
      { block_id: 'b5', block_type: 17, todo: { elements: [{ text_run: { content: '待办一' } }], style: { done: true } } },
    ];
    const env = (data: unknown) => ({
      ok: true, status: 200, headers: {},
      body: JSON.stringify({ code: 0, msg: 'ok', data }),
    });
    const h2 = createHarness((req) => {
      if (req.url.includes('/raw_content')) return env({ content: '正文 @ou_abc 测试' });
      if (req.url.includes('/blocks')) return env({ items: blocks, has_more: false });
      if (/\/documents\/D1$/.test(req.url.split('?')[0])) return env({ document: { title: '测试文档' } });
      if (req.url.includes('/comments')) {
        return env({
          items: [{
            comment_id: 'c1', user_id: 'ou_abc', quote: '引用段', is_solved: false,
            reply_list: {
              replies: [{
                reply_id: 'r1', user_id: 'ou_def',
                content: { elements: [{ type: 'text_run', text_run: { text: '同意 ' } }, { type: 'person', person: { user_id: 'ou_abc' } }] },
              }],
            },
          }],
          has_more: false,
        });
      }
      if (req.url.includes('/contact/v3/users/batch')) {
        return env({ items: [{ open_id: 'ou_abc', name: '张三' }, { open_id: 'ou_def', name: '李四' }] });
      }
      if (req.url.includes('/metas/batch_query')) {
        return env({
          metas: [
            { doc_token: 'shtX', title: '数据表', url: 'https://example.feishu.cn/sheets/shtX' },
            { doc_token: 'doxAAA', title: '引用文档' },
          ],
          failed_list: [],
        });
      }
      return undefined;
    });
    const r = await h2.call('call_tool', { name: 'docx_read', args: { document_id: 'D1', max_images: 1 } });
    expect(r.ok).toBe(true);
    const doc = (r.result as { data: Record<string, any> }).data;
    // 正文与老字段名。
    expect(doc.text).toBe('正文 @ou_abc 测试');
    expect(doc.text_truncated).toBe(false);
    // 评论:user_name 已解析,回复里 @ou_xxx → @姓名(ou_xxx)。
    expect(doc.comment_count).toBe(1);
    expect(doc.comments[0].user_name).toBe('张三');
    expect(doc.comments[0].replies[0].user_name).toBe('李四');
    expect(doc.comments[0].replies[0].text).toBe('同意 @张三(ou_abc)');
    expect(doc.user_map).toEqual({ ou_abc: '张三', ou_def: '李四' });
    // 图片清单 + 下载标记。
    expect(doc.image_count).toBe(1);
    expect(doc.available_images[0]).toMatchObject({
      index: 1, file_token: 'imgTok1', section_hint: '第一节', downloaded: true,
    });
    expect(doc.images[0].xdt_image_url).toBe('cindy-media://blobs/x.png');
    expect(doc.xdt_image_urls).toEqual(['cindy-media://blobs/x.png']);
    // 五套清单。
    expect(doc.strikethroughs[0]).toMatchObject({ text: '~~旧规则~~新规则', section_hint: '第一节' });
    expect(doc.mentioned_docs[0]).toMatchObject({ token: 'doxAAA', obj_type: 'docx', title: '引用文档' });
    expect(doc.folded_sections[0]).toMatchObject({ level: 1, text: '第一节' });
    expect(doc.todos[0]).toMatchObject({ done: true, text: '待办一', section_hint: '第一节' });
    // 内嵌 sheet:drive.meta 回填标题,canonical URL 补回 ?sheet= 子定位。
    expect(doc.embedded_blocks[0]).toMatchObject({
      type_name: 'sheet', ref: 'shtX_tab1', title: '数据表',
      url: 'https://example.feishu.cn/sheets/shtX?sheet=tab1',
    });
    // 预格式化清单(老版第二 text block → display_hints 字段)。
    expect(doc.display_hints).toContain('📊 本文档总览');
    expect(doc.display_hints).toContain('删除线内容');
    expect(doc.display_hints).toContain('`shtX_tab1`');
    // 读文档操作声明内联意图令牌(交卷体顶层,与 data 平级)。
    expect((r.result as { xdt_media_inline?: boolean }).xdt_media_inline).toBe(true);
  });

  it.each([
    ['chat', 'oc_example', 'ByCreateTimeDesc'],
    ['thread', 'omt_example', 'ByCreateTimeAsc'],
  ])('im_read_messages %s：请求原始卡片，按顺序读取 1.0 正文和链接', async (type, containerId, sort) => {
    const content = JSON.stringify({
      header: { title: { tag: 'plain_text', content: '构建通知' } },
      elements: [
        { tag: 'div', text: { tag: 'lark_md', content: '构建成功' }, fields: [
          { text: { tag: 'plain_text', content: '版本 1.2' } },
        ] },
        { tag: 'action', actions: [
          { tag: 'button', text: { tag: 'plain_text', content: '查看产物' }, url: 'https://example.com/build' },
          { tag: 'button', text: { tag: 'plain_text', content: '打开记录' }, multi_url: { url: 'https://example.com/log' } },
        ] },
        { tag: 'note', elements: [{ tag: 'plain_text', content: '通知结束' }] },
      ],
    });
    const card = { message_id: 'om_card', msg_type: 'interactive', body: { content } };
    const text = { message_id: 'om_text', msg_type: 'text', body: { content: '{"text":"普通消息"}' } };
    const fallback = {
      message_id: 'om_fallback', msg_type: 'interactive',
      body: { content: JSON.stringify({ title: '简化卡片', elements: [[{ tag: 'text', text: '请升级客户端' }]] }) },
    };
    const malformed = { message_id: 'om_malformed', msg_type: 'interactive', body: { content: '{malformed' } };
    const unsupported = { message_id: 'om_unsupported', msg_type: 'interactive', body: { content: '{"elements":[{"tag":"img"}]}' } };
    const h2 = createHarness((req) => {
      const url = new URL(req.url);
      if (url.pathname !== '/open-apis/im/v1/messages') return;
      expect(url.searchParams.get('container_id_type')).toBe(type);
      expect(url.searchParams.get('container_id')).toBe(containerId);
      expect(url.searchParams.get('sort_type')).toBe(sort);
      expect(url.searchParams.get('card_msg_content_type')).toBe('user_card_content');
      return { ok: true, status: 200, body: JSON.stringify({ code: 0, data: { items: [card, text, fallback, malformed, unsupported] } }) };
    });
    const args = { name: 'im_read_messages', args: { container_id_type: type, container_id: containerId } };
    const result = await h2.call('call_tool', args);
    expect(result.ok).toBe(true);
    const data = (result.result as { data: Record<string, any> }).data;
    expect(data.messages).toEqual([
      { ...card, card_text: '构建通知\n构建成功\n版本 1.2\n查看产物 (https://example.com/build)\n打开记录 (https://example.com/log)\n通知结束' },
      text, { ...fallback, card_text: '简化卡片\n请升级客户端' }, malformed, unsupported,
    ]);
    const raw = await h2.call('call_tool', { ...args, raw: true });
    expect(raw.ok).toBe(true);
    expect((raw.result as { data: Record<string, any> }).data.messages).toEqual([card, text, fallback, malformed, unsupported]);
    expect(h2.requests).toHaveLength(2);
  });

  it('im_search_messages：取命中正文时读取 2.0 卡片，保留原文和普通消息', async () => {
    const content = JSON.stringify({
      schema: '2.0',
      header: {
        title: { tag: 'plain_text', content: '发布通知' },
        subtitle: { tag: 'plain_text', i18n_content: { zh_cn: '移动端', en_us: 'Mobile' } },
      },
      body: { elements: [
        { tag: 'markdown', content: '**已发布** [说明](https://example.com/notes)' },
        { tag: 'column_set', columns: [
          { tag: 'column', elements: [{ tag: 'div', text: { tag: 'plain_text', content: '灰度范围 10%' } }] },
          { tag: 'column', elements: [{ tag: 'button', text: { tag: 'plain_text', content: '查看进度' }, behaviors: [
            { type: 'callback', value: { text: '内部字段' } },
            { type: 'open_url', default_url: 'https://example.com/progress' },
          ] }] },
        ] },
        { tag: 'div', text: { tag: 'plain_text', content: '发布完成' } },
      ] },
    });
    const card = { message_id: 'om_card', msg_type: 'interactive', body: { content } };
    const post = { message_id: 'om_post', msg_type: 'post', body: { content: '{"title":"普通富文本","content":[]}' } };
    const h2 = createHarness((req) => {
      const url = new URL(req.url);
      let items;
      if (url.pathname === '/open-apis/search/v2/message') {
        expect(req.method).toBe('POST');
        expect(url.searchParams.has('card_msg_content_type')).toBe(false);
        items = ['om_card', 'om_post'];
      } else if (url.pathname.startsWith('/open-apis/im/v1/messages/')) {
        expect(req.method).toBe('GET');
        expect(url.searchParams.get('card_msg_content_type')).toBe('user_card_content');
        items = [url.pathname.endsWith('/om_card') ? card : post];
      } else return;
      return { ok: true, status: 200, body: JSON.stringify({ code: 0, data: { items } }) };
    });
    const r = await h2.call('call_tool', { name: 'im_search_messages', args: { query: '发布' } });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: Record<string, any> }).data;
    expect(data.messages).toEqual([
      { ...card, card_text: '发布通知\n移动端\n**已发布** [说明](https://example.com/notes)\n灰度范围 10%\n查看进度 (https://example.com/progress)\n发布完成' },
      post,
    ]);
    expect(h2.requests).toHaveLength(3);
  });

  it.each(['直接卡片', 'user_dsl 内嵌卡片'])('im_read_messages：%s保留折叠标题、引用、表格及 @', async (shape) => {
    const card = {
      schema: '2.0',
      header: { title: { tag: 'plain_text', content: '预发检查' } },
      body: { elements: [
        { tag: 'markdown', content: '状态：通过 <at mention_key="@_user_1" id="ou_example"></at>\n> 仅检查预发' },
        { tag: 'collapsible_panel', expanded: false, header: { title: { tag: 'plain_text', content: '详情' } }, elements: [
          { tag: 'markdown', content: '| 步骤 | 结果 |\n| --- | --- |\n| 编译 | 通过 |' },
          { tag: 'column_set', columns: [
            { tag: 'column', elements: [{ tag: 'markdown', content: '地区：上海' }] },
            { tag: 'column', elements: [{ tag: 'button', text: { tag: 'plain_text', content: '查看记录' }, behaviors: [
              { type: 'open_url', default_url: 'https://example.com/check' },
            ] }] },
          ] },
        ] },
        { tag: 'table', columns: [{ name: 'suite', display_name: '用例' }, { name: 'count', display_name: '次数' }],
          rows: [{ count: 0, suite: '登录' }, { suite: '支付', count: 3 }, { suite: String.raw`路径\|备注`, count: 1 }] },
      ] },
    };
    const fallback = { title: null, elements: [[{ tag: 'text', text: '请升级客户端' }]] };
    const content = JSON.stringify(shape === '直接卡片' ? card : { ...fallback, user_dsl: JSON.stringify(card) });
    const items = [
      { message_id: 'om_card', msg_type: 'interactive', body: { content },
        mentions: [{ key: '@_user_1', id: 'ou_example', id_type: 'open_id', name: '小明' }] },
      { message_id: 'om_bad_dsl', msg_type: 'interactive', body: { content: JSON.stringify({ ...fallback, user_dsl: '{bad' }) } },
    ];
    const h2 = createHarness((req) => {
      const url = new URL(req.url);
      if (url.pathname !== '/open-apis/im/v1/messages') return undefined;
      // 飞书缺省仅返回占位，显式选择完整卡片时才有折叠正文。
      const responseItems = url.searchParams.get('card_msg_content_type') === 'user_card_content'
        ? items
        : [{ ...items[0], body: { content: JSON.stringify(fallback) } }];
      return { ok: true, status: 200, body: JSON.stringify({ code: 0, data: { items: responseItems } }) };
    });
    const r = await h2.call('call_tool', { name: 'im_read_messages', args: { container_id: 'oc_example' } });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: Record<string, any> }).data;
    expect(data.messages[0].body.content).toBe(content);
    expect(data.messages[0].card_text).toBe([
      '预发检查', '状态：通过 @小明', '> 仅检查预发', '详情',
      '| 步骤 | 结果 |', '| --- | --- |', '| 编译 | 通过 |', '地区：上海', '查看记录 (https://example.com/check)',
      '| 用例 | 次数 |', '| --- | --- |', '| 登录 | 0 |', '| 支付 | 3 |', String.raw`| 路径\\\|备注 | 1 |`,
    ].join('\n'));
    expect(data.messages[1].card_text).toBe('请升级客户端');
  });

  it('im_read_merge_forward:展开父消息 + N 条子消息,盖姓名,嵌套给递归指引', async () => {
    const nestedContent = '{"schema":"2.0","body":{"elements":[{"tag":"markdown","content":"嵌套卡片正文"}]}}';
    const env = (data: unknown) => ({
      ok: true, status: 200, headers: {},
      body: JSON.stringify({ code: 0, msg: 'ok', data }),
    });
    const h2 = createHarness((req) => {
      const url = new URL(req.url);
      if (url.pathname === '/open-apis/im/v1/messages/om_c2') {
        expect(url.searchParams.get('card_msg_content_type')).toBe('user_card_content');
        return env({
          items: [
            { message_id: 'om_c2', msg_type: 'merge_forward', body: { content: 'Merged and Forwarded Message' } },
            { message_id: 'om_nested_card', msg_type: 'interactive', body: { content: nestedContent }, upper_message_id: 'om_c2' },
          ],
        });
      }
      if (req.url.includes('/open-apis/im/v1/messages/om_mf1')) {
        expect(new URL(req.url).searchParams.get('card_msg_content_type')).toBe('user_card_content');
        return env({
          items: [
            { message_id: 'om_mf1', msg_type: 'merge_forward', body: { content: 'Merged and Forwarded Message' }, sender: { id: 'ou_a', id_type: 'open_id' }, chat_id: 'oc_1' },
            { message_id: 'om_c1', msg_type: 'interactive', body: { content: '{"elements":[{"tag":"markdown","content":"转发的卡片"}]}' }, upper_message_id: 'om_mf1', sender: { id: 'ou_b', id_type: 'open_id' } },
            { message_id: 'om_c2', msg_type: 'merge_forward', body: { content: 'Merged and Forwarded Message' }, upper_message_id: 'om_mf1', sender: { id: 'ou_b', id_type: 'open_id' } },
          ],
        });
      }
      if (req.url.includes('/contact/v3/users/batch')) {
        return env({ items: [{ open_id: 'ou_a', name: '张三' }, { open_id: 'ou_b', name: '李四' }] });
      }
      return undefined;
    });
    const r = await h2.call('call_tool', { name: 'im_read_merge_forward', args: { message_id: 'om_mf1' } });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: Record<string, any> }).data;
    expect(data.message.msg_type).toBe('merge_forward');
    expect(data.sub_message_count).toBe(2);
    expect(data.sub_messages[0].message_id).toBe('om_c1');
    expect(data.sub_messages[0].card_text).toBe('转发的卡片');
    expect(data.sub_messages[0].sender.sender_name).toBe('李四');
    expect(data.nested_merge_forward_ids).toEqual(['om_c2']);
    expect(String(data.hint)).toContain('再次调用本操作');
    expect(data.user_map).toMatchObject({ ou_a: '张三', ou_b: '李四' });
    const nestedArgs = { name: 'im_read_merge_forward', args: { message_id: data.nested_merge_forward_ids[0] } };
    const nested = await h2.call('call_tool', nestedArgs);
    expect(nested.ok).toBe(true);
    expect((nested.result?.data as { sub_messages: unknown[] }).sub_messages).toEqual([
      { message_id: 'om_nested_card', msg_type: 'interactive', body: { content: nestedContent }, upper_message_id: 'om_c2', card_text: '嵌套卡片正文' },
    ]);
    const raw = await h2.call('call_tool', { ...nestedArgs, raw: true });
    expect(raw.ok).toBe(true);
    expect((raw.result?.data as { sub_messages: unknown[] }).sub_messages).toEqual([
      { message_id: 'om_nested_card', msg_type: 'interactive', body: { content: nestedContent }, upper_message_id: 'om_c2' },
    ]);
  });

  it('im_read_merge_forward:参数与非 merge_forward 消息给明确报错', async () => {
    const bad = await harness.call('call_tool', { name: 'im_read_merge_forward', args: { message_id: 'xx_1' } });
    expect(bad.ok).toBe(false);
    expect(String(bad.message)).toContain('om_*');
    const env = (data: unknown) => ({
      ok: true, status: 200, headers: {},
      body: JSON.stringify({ code: 0, msg: 'ok', data }),
    });
    const h2 = createHarness((req) => {
      if (req.url.includes('/open-apis/im/v1/messages/om_txt')) {
        return env({ items: [{ message_id: 'om_txt', msg_type: 'text', body: { content: '{"text":"hi"}' }, sender: { id: 'ou_a', id_type: 'open_id' } }] });
      }
      return undefined;
    });
    const r = await h2.call('call_tool', { name: 'im_read_merge_forward', args: { message_id: 'om_txt' } });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('不是合并转发');
  });

  it('im_read_merge_forward:230002 翻译为源会话可见性解释(不误导成 scope 问题)', async () => {
    const h2 = createHarness((req) => {
      if (req.url.includes('/open-apis/im/v1/messages/om_mf9')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 230002, msg: 'Bot/User can NOT be out of the chat.' }) };
      }
      return undefined;
    });
    const r = await h2.call('call_tool', { name: 'im_read_merge_forward', args: { message_id: 'om_mf9' } });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('230002');
    expect(String(r.message)).toContain('源会话');
  });

  it('im_read_messages:列表含 merge_forward 时带 merge_forward_ids 与展开指引', async () => {
    const env = (data: unknown) => ({
      ok: true, status: 200, headers: {},
      body: JSON.stringify({ code: 0, msg: 'ok', data }),
    });
    const h2 = createHarness((req) => {
      if (req.url.includes('/open-apis/im/v1/messages?')) {
        return env({
          items: [
            { message_id: 'om_t1', msg_type: 'text', body: { content: '{"text":"hi"}' }, sender: { id: 'ou_a', id_type: 'open_id' } },
            { message_id: 'om_mf1', msg_type: 'merge_forward', body: { content: 'Merged and Forwarded Message' }, sender: { id: 'ou_a', id_type: 'open_id' } },
          ],
          has_more: false,
        });
      }
      if (req.url.includes('/contact/v3/users/batch')) return env({ items: [{ open_id: 'ou_a', name: '张三' }] });
      return undefined;
    });
    const r = await h2.call('call_tool', { name: 'im_read_messages', args: { container_id: 'oc_1' } });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: Record<string, any> }).data;
    expect(data.merge_forward_ids).toEqual(['om_mf1']);
    expect(String(data.hint)).toContain('im_read_merge_forward');
  });

  it('im_search_messages at_me 拒绝与 at_chatter_ids 或 hydrate:false 同传', async () => {
    const h2 = createHarness();

    const mixedTargets = await h2.call('call_tool', {
      name: 'im_search_messages',
      args: { query: '公告', at_me: true, at_chatter_ids: ['ou_other'] },
    });
    expect(mixedTargets.ok).toBe(false);
    expect(String(mixedTargets.message)).toContain('at_me 已代表当前连接的飞书账号');

    const noHydrate = await h2.call('call_tool', {
      name: 'im_search_messages',
      args: { query: '公告', at_me: true, hydrate: false },
    });
    expect(noHydrate.ok).toBe(false);
    expect(String(noHydrate.message)).toContain('at_me 需要 hydrate=true');
    expect(h2.requests).toHaveLength(0);
  });

  it('im_search_messages at_me 展开连接账号并严格排除仅 @所有人 的命中', async () => {
    const env = (data: unknown) => ({
      ok: true, status: 200, headers: {},
      body: JSON.stringify({ code: 0, msg: 'ok', data }),
    });
    const h2 = createHarness((req) => {
      if (req.url.endsWith('/open-apis/authen/v1/user_info')) {
        return env({ name: '连接账号甲', open_id: 'ou_self', union_id: 'on_self' });
      }
      if (req.url.includes('/open-apis/search/v2/message')) {
        return env({ items: ['om_at_all', 'om_mixed'], has_more: false });
      }
      if (req.url.includes('/open-apis/im/v1/messages/om_at_all')) {
        return env({
          items: [{
            message_id: 'om_at_all',
            msg_type: 'text',
            mentions: [{ id: 'all', id_type: 'open_id', key: '@_all', name: '所有人' }],
            sender: { id: 'ou_sender', id_type: 'open_id' },
          }],
        });
      }
      if (req.url.includes('/open-apis/im/v1/messages/om_mixed')) {
        return env({
          items: [{
            message_id: 'om_mixed',
            msg_type: 'text',
            mentions: [
              { id: 'all', id_type: 'open_id', key: '@_all', name: '所有人' },
              { id: 'ou_self', id_type: 'open_id', key: '@_user_1', name: '连接账号甲' },
            ],
            sender: { id: 'ou_sender', id_type: 'open_id' },
          }],
        });
      }
      if (req.url.includes('/contact/v3/users/batch')) {
        return env({ items: [{ open_id: 'ou_sender', name: '发送者' }, { open_id: 'ou_self', name: '连接账号甲' }] });
      }
      return undefined;
    });

    const result = await h2.call('call_tool', {
      name: 'im_search_messages',
      args: { query: '公告', at_me: true },
    });
    expect(result.ok).toBe(true);

    const identityRequests = h2.requests.filter((req) => req.url.endsWith('/open-apis/authen/v1/user_info'));
    expect(identityRequests).toHaveLength(1);
    const searchRequest = h2.requests.find((req) => req.url.includes('/open-apis/search/v2/message'))!;
    expect(JSON.parse(searchRequest.body!)).toEqual({ query: '公告', at_chatter_ids: ['ou_self'] });

    const data = (result.result as { data: Record<string, any> }).data;
    expect(data.connected_account).toEqual({ name: '连接账号甲', open_id: 'ou_self' });
    expect(data.excluded_at_all_only).toBe(1);
    expect(data.unverified).toEqual([]);
    expect(data).not.toHaveProperty('unverified_fetch_errors');
    expect(data.count).toBe(1);
    expect(data.messages.map((message: { message_id: string }) => message.message_id)).toEqual(['om_mixed']);
  });

  it('im_search_messages at_me 补水失败或空响应时返回可定位的无法验证项', async () => {
    const env = (data: unknown) => ({
      ok: true, status: 200, headers: {},
      body: JSON.stringify({ code: 0, msg: 'ok', data }),
    });
    const h2 = createHarness((req) => {
      if (req.url.endsWith('/open-apis/authen/v1/user_info')) {
        return env({ name: '连接账号甲', open_id: 'ou_self' });
      }
      if (req.url.includes('/open-apis/search/v2/message')) {
        return env({ items: ['om_unreadable', 'om_empty'], has_more: false });
      }
      if (req.url.includes('/open-apis/im/v1/messages/om_unreadable')) {
        return {
          ok: true,
          status: 200,
          headers: {},
          body: JSON.stringify({ code: 230002, msg: 'no p2p message permission' }),
        };
      }
      if (req.url.includes('/open-apis/im/v1/messages/om_empty')) {
        return env({ items: [] });
      }
      return undefined;
    });

    const result = await h2.call('call_tool', {
      name: 'im_search_messages',
      args: { query: '公告', at_me: true },
    });
    expect(result.ok).toBe(true);
    const data = (result.result as { data: Record<string, any> }).data;
    expect(data.messages).toEqual([]);
    expect(data.count).toBe(0);
    expect(data.excluded_at_all_only).toBe(0);
    expect(data.unverified).toEqual([
      { message_id: 'om_unreadable', fetch_error: expect.stringContaining('no p2p message permission') },
      { message_id: 'om_empty', fetch_error: 'empty response items' },
    ]);
    expect(data).not.toHaveProperty('unverified_fetch_errors');
  });

  it('im_search_messages hydrate:merge_forward 命中带出 sub_messages,不再只取第一条', async () => {
    const env = (data: unknown) => ({
      ok: true, status: 200, headers: {},
      body: JSON.stringify({ code: 0, msg: 'ok', data }),
    });
    const h2 = createHarness((req) => {
      if (req.url.includes('/open-apis/search/v2/message')) {
        return env({ items: ['om_mf1'], has_more: false });
      }
      if (req.url.includes('/open-apis/im/v1/messages/om_mf1')) {
        return env({
          items: [
            { message_id: 'om_mf1', msg_type: 'merge_forward', body: { content: 'Merged and Forwarded Message' }, sender: { id: 'ou_a', id_type: 'open_id' } },
            { message_id: 'om_c1', msg_type: 'interactive', body: { content: '{"schema":"2.0","body":{"elements":[{"tag":"markdown","content":"子消息"}]}}' }, upper_message_id: 'om_mf1', sender: { id: 'ou_b', id_type: 'open_id' } },
          ],
        });
      }
      if (req.url.includes('/contact/v3/users/batch')) {
        return env({ items: [{ open_id: 'ou_a', name: '张三' }, { open_id: 'ou_b', name: '李四' }] });
      }
      return undefined;
    });
    const r = await h2.call('call_tool', { name: 'im_search_messages', args: { query: '子消息' } });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: Record<string, any> }).data;
    expect(data.messages).toHaveLength(1);
    expect(data.messages[0].sub_messages).toHaveLength(1);
    expect(data.messages[0].sub_messages[0].card_text).toBe('子消息');
    expect(data.messages[0].sub_messages[0].sender.sender_name).toBe('李四');
  });

  it('im_read_messages thread 模式:merge_forward 不再误解析到源话题,指路 im_read_merge_forward', async () => {
    const env = (data: unknown) => ({
      ok: true, status: 200, headers: {},
      body: JSON.stringify({ code: 0, msg: 'ok', data }),
    });
    const h2 = createHarness((req) => {
      if (req.url.includes('/open-apis/im/v1/messages/om_mf1')) {
        return env({
          items: [
            { message_id: 'om_mf1', msg_type: 'merge_forward', body: { content: 'Merged and Forwarded Message' }, sender: { id: 'ou_a', id_type: 'open_id' } },
            { message_id: 'om_c1', msg_type: 'text', body: { content: '{"text":"子"}' }, upper_message_id: 'om_mf1', thread_id: 'omt_src', sender: { id: 'ou_b', id_type: 'open_id' } },
          ],
        });
      }
      return undefined;
    });
    const r = await h2.call('call_tool', { name: 'im_read_messages', args: { container_id_type: 'thread', message_id: 'om_mf1' } });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('im_read_merge_forward');
    // 且不会拿子消息里的源话题 id 去发列表请求(旧行为的 230002 来源)。
    expect(h2.requests.some((q) => String(q.url).includes('container_id_type=thread'))).toBe(false);
  });

  it('元工具边界:未知操作/未知类目报错并给指路', async () => {
    const unknown = await harness.call('call_tool', { name: 'no_such_op', args: {} });
    expect(unknown.ok).toBe(false);
    expect(String(unknown.message)).toContain('list_tools');
    const badCat = await harness.call('list_tools', { category: 'nope' });
    expect(badCat.ok).toBe(false);
  });

  /* ── 协作者权限管理(drive_permission_member_*) ─────────────────── */

  it('七个文档权限工具注册在 drive 类目并显示细分规则', async () => {
    const r = await harness.call('list_tools', { category: 'drive' });
    expect(r.ok).toBe(true);
    const result = r.result as {
      recommended: Array<{ name: string; rules?: string[]; write?: boolean }>;
      rules?: Record<string, string>;
    };
    for (const name of [
      'drive_permission_member_list',
      'drive_permission_member_add',
      'drive_permission_member_update',
      'drive_permission_member_set',
      'drive_permission_member_remove',
      'drive_permission_public_get',
      'drive_permission_link_share_update',
    ]) {
      const tool = result.recommended.find((t) => t.name === name);
      expect(tool, name + ' 应在 drive 类目').toBeTruthy();
    }
    // list 是只读,不挂 write 标记
    expect(result.recommended.find((t) => t.name === 'drive_permission_member_list')?.write).toBeFalsy();
    expect(result.recommended.find((t) => t.name === 'drive_permission_public_get')?.write).toBeFalsy();
    // add / update / set / remove 挂 write 标记
    for (const name of ['drive_permission_member_add', 'drive_permission_member_update', 'drive_permission_member_set', 'drive_permission_member_remove']) {
      expect(result.recommended.find((t) => t.name === name)?.write).toBe(true);
    }
    // 四个写操作都挂 drive-permission-edit,不挂 mutation-confirm
    for (const name of ['drive_permission_member_add', 'drive_permission_member_update', 'drive_permission_member_set', 'drive_permission_member_remove']) {
      expect(result.recommended.find((t) => t.name === name)?.rules).toEqual(['drive-permission-edit']);
    }
    // 只读的 list 挂 read 规则
    expect(result.recommended.find((t) => t.name === 'drive_permission_member_list')?.rules).toEqual(['read']);
    expect(result.recommended.find((t) => t.name === 'drive_permission_public_get')?.rules).toEqual(['read']);
    expect(result.recommended.find((t) => t.name === 'drive_permission_link_share_update')?.rules).toEqual(['drive-link-share-edit']);
    // 顶层 rules 包含 drive-permission-edit 全文
    expect(result.rules?.['drive-permission-edit']).toContain('协作者权限管理规则');
    expect(result.rules?.['drive-permission-edit']).toContain('写前读取 + 写后验证');
    expect(result.rules?.['drive-permission-edit']).toContain('新增 full_access');
    expect(result.rules?.['drive-permission-edit']).toContain('降级和移除不属于扩权');
    expect(result.rules?.['drive-link-share-edit']).toContain('tenant_readable');
    expect(result.rules?.['drive-link-share-edit']).toContain('恢复/扩权需二次确认');
    const callToolDescription = ghostManifest.tools?.find((tool) => tool.name === 'call_tool')?.description ?? '';
    expect(callToolDescription).toContain('drive-permission-edit');
    expect(callToolDescription).toContain('drive-link-share-edit');
    expect(callToolDescription).toContain('仅新增或提升为 full_access 二次确认');
    expect(callToolDescription).toContain('降级和明确单人移除直接执行');
    expect(callToolDescription).toContain('恢复为 tenant_readable 二次确认');
  });

  it('权限规则明确:允许展示 canonical 成员姓名,但姓名不得作为邮箱身份证据', async () => {
    const r = await harness.call('list_tools', { category: 'drive' });
    expect(r.ok).toBe(true);
    const result = r.result as { rules?: Record<string, string> };
    const rule = result.rules?.['drive-permission-edit'] ?? '';
    // 边界存在:证据只认 requested_email/matched_email + canonical openid。
    expect(rule).toContain('证据 vs 展示信息边界');
    expect(rule).toContain('requested_email');
    expect(rule).toContain('canonical openid');
    // 允许照常展示 canonical 成员姓名(不隐藏 member.name)。
    expect(rule).toContain('允许照常展示');
    // 禁止把姓名当邮箱身份解析依据/用姓名建立邮箱关联。
    expect(rule).toContain('不得把它描述为');
    expect(rule).toContain('不得用姓名/拼音/子串去建立');
    // 未写成「最终答复不能出现姓名」——姓名仍是合法的展示信息,只禁止当证据。
    expect(rule).not.toContain('最终答复不能出现姓名');
  });

  it('权限规则:full_access 确认必须指明目标文档,且邮箱成员查询不额外调 public_get', async () => {
    const r = await harness.call('list_tools', { category: 'drive' });
    expect(r.ok).toBe(true);
    const result = r.result as { rules?: Record<string, string> };
    const rule = result.rules?.['drive-permission-edit'] ?? '';
    // full_access 二次确认必须展示明确目标文档标识,不能只说「这篇文档」。
    expect(rule).toContain('确认必须指明目标文档');
    expect(rule).toContain('不能说"这篇文档"');
    expect(rule).toContain('脱敏 token 短前缀');
    expect(rule).toContain('type');
    // 确认仍在写请求前,view/edit 不确认、full_access 确认、降级/移除不确认。
    expect(rule).toContain('确认仍发生在任何 permissions 写请求');
    expect(rule).toContain('view/edit 新增不确认');
    // 精确邮箱成员查询只做 contact exact + members,不额外查链接访问范围。
    expect(rule).toContain('精确邮箱成员查询只做两件事');
    expect(rule).toContain('不要额外调用 `drive_permission_public_get`');
  });

  it('权限规则:full_access 确认成员优先完整邮箱,无需预先 list 拿 canonical', async () => {
    const r = await harness.call('list_tools', { category: 'drive' });
    expect(r.ok).toBe(true);
    const result = r.result as { rules?: Record<string, string> };
    const rule = result.rules?.['drive-permission-edit'] ?? '';
    // 邮箱作为确认的可读目标,不要求先 list 拿 canonical。
    expect(rule).toContain('优先显示用户提供的完整邮箱');
    expect(rule).toContain('不能为确认而强制预先 `list`');
    // canonical 仅在上下文可靠获得时附加。
    expect(rule).toContain('仅当 canonical openid 已由上下文可靠获得时才附加');
    // direct ID 输入显示类型 + 脱敏短前缀,不伪造邮箱。
    expect(rule).toContain('direct openid/unionid/userid');
    expect(rule).toContain('脱敏 ID 短前缀');
  });

  it('drive_permission_member_list:空 token/type 报错,合法参数只读一次并请求姓名/头像字段', async () => {
    const mockMembers = [
      { member_type: 'openid', member_id: 'ou_1', perm: 'full_access', name: '甲', avatar: '' },
      { member_type: 'openid', member_id: 'ou_2', perm: 'edit', name: '乙', avatar: '' },
    ];
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/drive/v1/permissions/')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: { items: mockMembers },
          }),
        };
      }
      return undefined;
    });
    // 缺 token
    const noToken = await h.call('call_tool', { name: 'drive_permission_member_list', args: {} });
    expect(noToken.ok).toBe(false);
    expect(String(noToken.message)).toContain('token');
    // 非法 type
    const badType = await h.call('call_tool', { name: 'drive_permission_member_list', args: { token: 'dox_1', type: 'bad_type' } });
    expect(badType.ok).toBe(false);
    expect(String(badType.message)).toContain('type 不支持');
    // 合法调用:新版列表接口不分页,一次返回直接协作者
    const ok = await h.call('call_tool', { name: 'drive_permission_member_list', args: { token: 'dox_1', type: 'docx' } });
    expect(ok.ok).toBe(true);
    const data = (ok.result as { data: { members: unknown[]; total: number } }).data;
    expect(data.total).toBe(2);
    expect(h.requests).toHaveLength(1);
    const requestUrl = new URL(h.requests[0].url);
    expect(requestUrl.searchParams.get('type')).toBe('docx');
    expect(requestUrl.searchParams.get('fields')).toBe('name,avatar');
    expect(requestUrl.searchParams.has('page_token')).toBe(false);
  });

  it('drive_permission_member_list:email 精确筛选 found,复用通讯录解析 + canonical openid 匹配', async () => {
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/contact/v3/users/search')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ id: 'ou_email_user', meta_data: { mail_address: 'user@example.com' } }], has_more: false } }),
        };
      }
      if (req.url.includes('/open-apis/drive/v1/permissions/') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ member_type: 'openid', member_id: 'ou_email_user', perm: 'view', name: '某用户' }] } }),
        };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_list',
      args: { token: 'dox_1', type: 'docx', member_type: 'email', member_id: 'user@example.com' },
    });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: Record<string, unknown> }).data;
    expect(data.found).toBe(true);
    expect(data.requested_email).toBe('user@example.com');
    expect(data.matched_email).toBe('user@example.com');
    expect(data.member_type).toBe('openid');
    expect(data.member_id).toBe('ou_email_user');
    expect(data.member).toMatchObject({ member_type: 'openid', member_id: 'ou_email_user', perm: 'view' });
    // canonical 成员姓名是展示信息,允许照常返回(不隐藏 member.name)
    expect((data.member as { name?: string }).name).toBe('某用户');
    // 三层分离结构:身份证据 / 展示信息 / 操作结果
    expect(data.identity_evidence).toEqual({
      method: 'email_contact_exact_match',
      canonical_member_type: 'openid',
      canonical_member_id: 'ou_email_user',
      requested_email: 'user@example.com',
      matched_email: 'user@example.com',
    });
    expect(data.member_display).toEqual({ name: '某用户' });
    expect(data.permission_result).toEqual({ found: true });
    // 触发通讯录精确解析,但零 permissions 写请求
    expect(h.requests.some((req) => req.url.includes('/open-apis/contact/v3/users/search'))).toBe(true);
    expect(h.requests.some((req) => req.url.includes('/permissions/') && (req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE' || req.method === 'PATCH'))).toBe(false);
  });

  it('drive_permission_member_list:direct openid 筛选 → method=direct_openid,不伪造 email 字段', async () => {
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/drive/v1/permissions/') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ member_type: 'openid', member_id: 'ou_direct', perm: 'edit', name: '直接成员' }] } }),
        };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_list',
      args: { token: 'dox_1', type: 'docx', member_type: 'openid', member_id: 'ou_direct' },
    });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: Record<string, unknown> }).data;
    expect(data.found).toBe(true);
    expect(data.identity_evidence).toEqual({
      method: 'direct_openid',
      canonical_member_type: 'openid',
      canonical_member_id: 'ou_direct',
    });
    // 直接 openid 输入不伪造邮箱字段
    expect(data.identity_evidence).not.toHaveProperty('requested_email');
    expect(data.identity_evidence).not.toHaveProperty('matched_email');
    expect(data.member_display).toEqual({ name: '直接成员' });
    expect(data.permission_result).toEqual({ found: true });
    // 未走通讯录解析(无需 email 解析)
    expect(h.requests.some((req) => req.url.includes('/open-apis/contact/v3/users/search'))).toBe(false);
  });

  it('drive_permission_member_list:email 精确筛选 not found,零写请求', async () => {
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/contact/v3/users/search')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ id: 'ou_email_user', meta_data: { mail_address: 'user@example.com' } }], has_more: false } }),
        };
      }
      if (req.url.includes('/open-apis/drive/v1/permissions/') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [] } }),
        };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_list',
      args: { token: 'dox_1', type: 'docx', member_type: 'email', member_id: 'user@example.com' },
    });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: Record<string, unknown> }).data;
    expect(data.found).toBe(false);
    expect(data.member).toBeNull();
    expect(data.member_type).toBe('openid');
    expect(data.member_id).toBe('ou_email_user');
    expect(h.requests.some((req) => req.url.includes('/permissions/') && (req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE' || req.method === 'PATCH'))).toBe(false);
  });

  it('drive_permission_member_list:email 筛选解析失败 fail closed,零 permissions 出网', async () => {
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/contact/v3/users/search')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [], has_more: false } }),
        };
      }
      if (req.url.includes('/open-apis/drive/v1/permissions/')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_list',
      args: { token: 'dox_1', type: 'docx', member_type: 'email', member_id: 'nobody@example.com' },
    });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('EMAIL_IDENTITY_RESOLUTION_FAILED');
    // 解析失败前不触碰 permissions 接口
    expect(h.requests.some((req) => req.url.includes('/open-apis/drive/v1/permissions/'))).toBe(false);
  });

  it('drive_permission_member_list:筛选缺 member_type/member_id 报错', async () => {
    const r = await harness.call('call_tool', {
      name: 'drive_permission_member_list',
      args: { token: 'dox_1', type: 'docx', member_type: 'email' },
    });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('同时提供 member_type 和 member_id');
  });

  it('drive_permission_member_list:email 精确筛选 canonical 多条匹配 → 异常失败,不误报 found=false', async () => {
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/contact/v3/users/search')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ id: 'ou_email_user', meta_data: { mail_address: 'user@example.com' } }], has_more: false } }),
        };
      }
      if (req.url.includes('/open-apis/drive/v1/permissions/') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [
            { member_type: 'openid', member_id: 'ou_email_user', perm: 'view' },
            { member_type: 'openid', member_id: 'ou_email_user', perm: 'edit' },
          ] } }),
        };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_list',
      args: { token: 'dox_1', type: 'docx', member_type: 'email', member_id: 'user@example.com' },
    });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('2 条');
    expect(String(r.message)).toContain('无法唯一定位');
    expect(h.requests.some((req) => req.url.includes('/permissions/') && (req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE' || req.method === 'PATCH'))).toBe(false);
  });

  it('drive_permission_member_list:email 精确筛选 members 响应 items 缺失/非数组 → 异常失败', async () => {
    const cases: Array<{ label: string; data: unknown }> = [
      { label: 'items 缺失', data: {} },
      { label: 'items 非数组', data: { items: 'not-an-array' } },
    ];
    for (const c of cases) {
      const h = createHarness((req) => {
        if (req.url.includes('/open-apis/contact/v3/users/search')) {
          return {
            ok: true, status: 200, headers: {},
            body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ id: 'ou_email_user', meta_data: { mail_address: 'user@example.com' } }], has_more: false } }),
          };
        }
        if (req.url.includes('/open-apis/drive/v1/permissions/') && req.method === 'GET') {
          return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: c.data }) };
        }
        return undefined;
      });
      const r = await h.call('call_tool', {
        name: 'drive_permission_member_list',
        args: { token: 'dox_1', type: 'docx', member_type: 'email', member_id: 'user@example.com' },
      });
      expect(r.ok, `case ${c.label}`).toBe(false);
      expect(String(r.message), `case ${c.label}`).toContain('缺少 items 数组');
      expect(h.requests.some((req) => req.url.includes('/permissions/') && (req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE' || req.method === 'PATCH')), `case ${c.label}`).toBe(false);
    }
  });

  it('drive_permission_member_list:无筛选 list 兼容 members 响应 items 缺失仍返回空列表', async () => {
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/drive/v1/permissions/') && req.method === 'GET') {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_list',
      args: { token: 'dox_1', type: 'docx' },
    });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: { members: unknown[]; total: number } }).data;
    expect(data.members).toEqual([]);
    expect(data.total).toBe(0);
  });

  it('权限写路径:写前 members items 缺失/null/对象 → add/set 零 permissions 写请求', async () => {
    const cases = [
      { label: '缺失', data: {} },
      { label: 'null', data: { items: null } },
      { label: '对象', data: { items: { member_type: 'openid' } } },
    ];
    for (const c of cases) {
      for (const name of ['drive_permission_member_add', 'drive_permission_member_set'] as const) {
        const h = createHarness((req) => {
          if (req.url.includes('/open-apis/drive/v1/permissions/') && req.method === 'GET') {
            return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: c.data }) };
          }
          if (req.url.includes('/open-apis/drive/v1/permissions/') && (req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE')) {
            return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
          }
          return undefined;
        });
        const r = await h.call('call_tool', {
          name,
          args: { token: 'dox_1', type: 'docx', member_type: 'openid', member_id: 'ou_1', perm: 'view' },
        });
        expect(r.ok, `${name} 写前 ${c.label}`).toBe(false);
        expect(String(r.message), `${name} 写前 ${c.label}`).toContain('缺少 items 数组');
        // 写前 malformed:permissions 写请求零出网
        expect(
          h.requests.some((req) => req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE'),
          `${name} 写前 ${c.label}`,
        ).toBe(false);
      }
    }
  });

  it('权限写路径:add/update/set 写后 members items 缺失 → 不返回成功,状态未知', async () => {
    const writeVerbs: Record<string, string> = {
      drive_permission_member_add: 'POST',
      drive_permission_member_update: 'PUT',
      drive_permission_member_set: 'POST',
    };
    for (const name of Object.keys(writeVerbs)) {
      const verb = writeVerbs[name];
      let getCount = 0;
      const h = createHarness((req) => {
        if (req.url.includes('/permissions/') && req.method === 'GET') {
          getCount++;
          // 第一次(写前):add/set 空列表、update 已有成员;之后(写后):malformed
          if (getCount === 1) {
            const items = name === 'drive_permission_member_update'
              ? [{ member_type: 'openid', member_id: 'ou_1', perm: 'view', name: '某用户' }]
              : [];
            return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { items, has_more: false } }) };
          }
          return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
        }
        if (req.url.includes('/permissions/') && req.method === verb) {
          return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { member: { member_type: 'openid', member_id: 'ou_1', perm: 'edit' } } }) };
        }
        return undefined;
      });
      const r = await h.call('call_tool', {
        name,
        args: { token: 'dox_1', type: 'docx', member_type: 'openid', member_id: 'ou_1', perm: 'edit' },
      });
      expect(r.ok, `${name} 写后`).toBe(false);
      expect(String(r.message), `${name} 写后`).toContain('无法验证');
      expect(String(r.message), `${name} 写后`).toContain('状态未知');
    }
  });

  it('权限写路径:remove 写后 members items 缺失 → 不返回 removed:true', async () => {
    let getCount = 0;
    const h = createHarness((req) => {
      if (req.url.includes('/permissions/') && req.method === 'GET') {
        getCount++;
        if (getCount === 1) {
          return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ member_type: 'openid', member_id: 'ou_rm', perm: 'view', name: '待移除' }], has_more: false } }) };
        }
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      if (req.url.includes('/permissions/') && req.method === 'DELETE') {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_remove',
      args: { token: 'dox_1', type: 'docx', member_type: 'openid', member_id: 'ou_rm' },
    });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('无法验证');
    expect(String(r.message)).toContain('状态未知');
    expect(String(r.message)).toContain('canonical member_type=openid, member_id=ou_rm');
  });

  it('drive_permission_member_add:参数校验/重复检测/写后验证', async () => {
    var callCount = 0;
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/drive/v1/permissions/') && req.method === 'GET') {
        // 写前读:空列表;写后读:包含新增成员
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: {
              items: callCount > 0
                ? [{ member_type: 'openid', member_id: 'ou_new', perm: 'view', name: '新人', avatar: '' }]
                : [],
              has_more: false,
            },
          }),
        };
      }
      if (req.url.includes('/open-apis/drive/v1/permissions/') && req.method === 'POST') {
        callCount++;
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      return undefined;
    });
    // 缺参
    for (const args of [{}, { token: 'dox_1' }, { token: 'dox_1', type: 'docx' }]) {
      const r = await h.call('call_tool', { name: 'drive_permission_member_add', args });
      expect(r.ok, '缺参应报错:' + JSON.stringify(args)).toBe(false);
    }
    // 非法 member_type / perm
    const badMt = await h.call('call_tool', { name: 'drive_permission_member_add', args: { token: 'dox_1', type: 'docx', member_type: 'phone', member_id: 'ou_1', perm: 'view' } });
    expect(badMt.ok).toBe(false);
    expect(String(badMt.message)).toContain('member_type 不支持');
    const badPerm = await h.call('call_tool', { name: 'drive_permission_member_add', args: { token: 'dox_1', type: 'docx', member_type: 'openid', member_id: 'ou_1', perm: 'admin' } });
    expect(badPerm.ok).toBe(false);
    expect(String(badPerm.message)).toContain('perm 不支持');
    // 合法调用:直接新增(预读列表为空 → 无重复 → POST → 写后读验证)
    const ok = await h.call('call_tool', { name: 'drive_permission_member_add', args: { token: 'dox_1', type: 'docx', member_type: 'openid', member_id: 'ou_new', perm: 'view' } });
    expect(ok.ok).toBe(true);
    const data = (ok.result as { data: Record<string, unknown> }).data;
    expect(data.added).toBe(true);
    expect(data.perm).toBe('view');
    expect(data.member_id).toBe('ou_new');
    // 三层分离:direct openid 不伪造 email 字段
    expect(data.identity_evidence).toEqual({ method: 'direct_openid', canonical_member_type: 'openid', canonical_member_id: 'ou_new' });
    expect(data.member_display).toEqual({ name: '新人' });
    expect(data.permission_result).toEqual({ action: 'added', added: true, previous_perm: null, perm: 'view' });
    // 确认 POST body
    const postReq = h.requests.find((req) => req.method === 'POST');
    expect(postReq).toBeTruthy();
    expect(JSON.parse(postReq!.body!)).toEqual({ member_type: 'openid', member_id: 'ou_new', perm: 'view' });
    expect(postReq!.url).toContain('type=docx');
    expect(postReq!.url).toContain('need_notification=false');
  });

  it('drive_permission_member_add:邮箱先经 contact/v3/users/search 精确解析到 openid 再新增', async () => {
    var created = false;
    const h = createHarness((req) => {
      // 1) 邮箱精确解析(user-token 搜索)
      if (req.url.includes('/open-apis/contact/v3/users/search')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: { items: [{ id: 'ou_email_user', meta_data: { mail_address: 'user@example.com' } }], has_more: false },
          }),
        };
      }
      // 2) permissions 读
      if (req.url.includes('/open-apis/drive/v1/permissions/') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: {
              items: created
                ? [{ member_type: 'openid', member_id: 'ou_email_user', perm: 'edit', name: '邮箱用户' }]
                : [],
            },
          }),
        };
      }
      // 3) permissions 写
      if (req.url.includes('/open-apis/drive/v1/permissions/') && req.method === 'POST') {
        created = true;
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: { member: { member_type: 'openid', member_id: 'ou_email_user', perm: 'edit' } },
          }),
        };
      }
      return undefined;
    });
    const result = await h.call('call_tool', {
      name: 'drive_permission_member_add',
      args: { token: 'dox_1', type: 'docx', member_type: 'email', member_id: 'user@example.com', perm: 'edit' },
    });
    expect(result.ok).toBe(true);
    const data = (result.result as { data: Record<string, unknown> }).data;
    // 触发 user-token 通讯录搜索:exact URL + page_size=30 + 无 user_id_type
    const lookupReq = h.requests.find((req) => req.url.includes('/open-apis/contact/v3/users/search'));
    expect(lookupReq).toBeTruthy();
    expect(lookupReq!.method).toBe('POST');
    expect(lookupReq!.url).toBe('https://open.feishu.cn/open-apis/contact/v3/users/search?page_size=30');
    expect(lookupReq!.url).not.toContain('user_id_type');
    expect(JSON.parse(lookupReq!.body!)).toEqual({ query: 'user@example.com' });
    // POST body 用 canonical openid,不是 email
    const postReq = h.requests.find((req) => req.method === 'POST' && req.url.includes('/permissions/'));
    expect(JSON.parse(postReq!.body!)).toEqual({ member_type: 'openid', member_id: 'ou_email_user', perm: 'edit' });
    // 返回同时带 requested email 与 canonical openid
    expect(data.requested_email).toBe('user@example.com');
    expect(data.matched_email).toBe('user@example.com');
    expect(data.member_type).toBe('openid');
    expect(data.member_id).toBe('ou_email_user');
    expect(data.added).toBe(true);
  });

  it('drive_permission_member_add:已有 canonical openid 返回 already_member 状态', async () => {
    const existingMember = { member_type: 'openid', member_id: 'ou_existing', perm: 'edit', name: '已有用户', avatar: '' };
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/drive/v1/permissions/') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [existingMember], has_more: false } }),
        };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_add',
      args: { token: 'dox_1', type: 'docx', member_type: 'openid', member_id: 'ou_existing', perm: 'view' },
    });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: Record<string, unknown> }).data;
    expect(data.added).toBe(false);
    expect(data.already_member).toBe(true);
    expect(data.current_perm).toBe('edit');
    expect(data.member_type).toBe('openid');
    expect(data.member_id).toBe('ou_existing');
    // 已有成员时不发 POST
    expect(h.requests.some((req) => req.method === 'POST')).toBe(false);
  });

  it('drive_permission_member_add:direct userid 输入 → 服务端归一 openid,canonical 覆盖,method 保留 direct_userid', async () => {
    var created = false;
    const h = createHarness((req) => {
      if (req.url.includes('/permissions/') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: { items: created ? [{ member_type: 'openid', member_id: 'ou_normalized', perm: 'view', name: '归一成员' }] : [], has_more: false },
          }),
        };
      }
      if (req.url.includes('/permissions/') && req.method === 'POST') {
        created = true;
        // 服务端把 userid 归一成 openid
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { member: { member_type: 'openid', member_id: 'ou_normalized', perm: 'view' } } }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_add',
      args: { token: 'dox_1', type: 'docx', member_type: 'userid', member_id: 'u_123', perm: 'view' },
    });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: Record<string, unknown> }).data;
    // method 保留输入方式,canonical 覆盖为服务端返回并用于写后验证的 openid
    expect(data.identity_evidence).toEqual({
      method: 'direct_userid',
      canonical_member_type: 'openid',
      canonical_member_id: 'ou_normalized',
    });
    // 平铺 member_type/member_id 与 verified member 均归一为 openid
    expect(data.member_type).toBe('openid');
    expect(data.member_id).toBe('ou_normalized');
    expect(data.requested_member_type).toBe('userid');
    expect(data.requested_member_id).toBe('u_123');
    expect(data.member).toMatchObject({ member_type: 'openid', member_id: 'ou_normalized' });
    // POST body 仍用输入 userid 发起
    const postReq = h.requests.find((req) => req.method === 'POST');
    expect(JSON.parse(postReq!.body!)).toEqual({ member_type: 'userid', member_id: 'u_123', perm: 'view' });
  });

  it('drive_permission_member_update:写前读确认/已是目标权限/写后验证', async () => {
    var callCount = 0;
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/drive/v1/permissions/') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: {
              items: [
                {
                  member_type: 'openid', member_id: 'ou_1',
                  perm: callCount === 0 ? 'view' : 'edit', name: '用户甲', avatar: '',
                },
              ],
              has_more: false,
            },
          }),
        };
      }
      if (req.url.includes('/open-apis/drive/v1/permissions/') && req.method === 'PUT') {
        callCount++;
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      return undefined;
    });
    // 目标不存在
    const notFound = await h.call('call_tool', {
      name: 'drive_permission_member_update',
      args: { token: 'dox_1', type: 'docx', member_type: 'openid', member_id: 'ou_nonexist', perm: 'edit' },
    });
    expect(notFound.ok).toBe(false);
    expect(String(notFound.message)).toContain('不在协作者列表中');
    // 已是目标权限
    const already = await h.call('call_tool', {
      name: 'drive_permission_member_update',
      args: { token: 'dox_1', type: 'docx', member_type: 'openid', member_id: 'ou_1', perm: 'view' },
    });
    expect(already.ok).toBe(false);
    expect(String(already.message)).toContain('已经是 view 权限');
    // 合法更新:view → edit
    const ok = await h.call('call_tool', {
      name: 'drive_permission_member_update',
      args: { token: 'dox_1', type: 'docx', member_type: 'openid', member_id: 'ou_1', perm: 'edit' },
    });
    expect(ok.ok).toBe(true);
    const data = (ok.result as { data: { updated: boolean; previous_perm: string; perm: string } }).data;
    expect(data.updated).toBe(true);
    expect(data.previous_perm).toBe('view');
    expect(data.perm).toBe('edit');
    // PUT body
    const putReq = h.requests.find((req) => req.method === 'PUT');
    expect(putReq).toBeTruthy();
    expect(JSON.parse(putReq!.body!)).toEqual({ member_type: 'openid', perm: 'edit' });
    expect(putReq!.url).toContain('/members/ou_1');
    expect(putReq!.url).toContain('type=docx');
  });

  it('drive_permission_member_remove:写前读确认存在/写后验证已移除', async () => {
    var callCount = 0;
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/drive/v1/permissions/') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: {
              items: callCount === 0
                ? [{ member_type: 'openid', member_id: 'ou_rm', perm: 'view', name: '待移除', avatar: '' }]
                : [],
              has_more: false,
            },
          }),
        };
      }
      if (req.url.includes('/open-apis/drive/v1/permissions/') && req.method === 'DELETE') {
        callCount++;
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      return undefined;
    });
    // 目标不存在
    const notFound = await h.call('call_tool', {
      name: 'drive_permission_member_remove',
      args: { token: 'dox_1', type: 'docx', member_type: 'openid', member_id: 'ou_nonexist' },
    });
    expect(notFound.ok).toBe(false);
    expect(String(notFound.message)).toContain('不在协作者列表中');
    // 合法移除
    const ok = await h.call('call_tool', {
      name: 'drive_permission_member_remove',
      args: { token: 'dox_1', type: 'docx', member_type: 'openid', member_id: 'ou_rm' },
    });
    expect(ok.ok).toBe(true);
    const data = (ok.result as { data: { removed: boolean; previous_perm: string } }).data;
    expect(data.removed).toBe(true);
    expect(data.previous_perm).toBe('view');
    // DELETE URL
    const delReq = h.requests.find((req) => req.method === 'DELETE');
    expect(delReq).toBeTruthy();
    expect(delReq!.url).toContain('/members/ou_rm');
    expect(delReq!.url).toContain('type=docx');
  });

  /* ── 邮箱精确解析到 openid ───────────────────────────────────────── */

  it('邮箱解析:enterprise_email 精确命中,matched_email 返回 enterprise_email 值而非 email', async () => {
    var created = false;
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/contact/v3/users/search')) {
        // enterprise_email 命中,而 email 是另一个地址,matched_email 必须返回 enterprise_email 值
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ id: 'ou_enterprise', meta_data: { mail_address: 'personal@example.com', enterprise_mail_address: 'lisi@corp.example' } }], has_more: false } }),
        };
      }
      if (req.url.includes('/permissions/') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: { items: created ? [{ member_type: 'openid', member_id: 'ou_enterprise', perm: 'view' }] : [], has_more: false },
          }),
        };
      }
      if (req.url.includes('/permissions/') && req.method === 'POST') {
        created = true;
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { member: { member_type: 'openid', member_id: 'ou_enterprise', perm: 'view' } } }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_add',
      args: { token: 'dox_1', type: 'docx', member_type: 'email', member_id: 'lisi@corp.example', perm: 'view' },
    });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: Record<string, unknown> }).data;
    // matched_email 必须是实际命中的 enterprise_email 值,不能错误回退到 email
    expect(data.matched_email).toBe('lisi@corp.example');
    expect(data.matched_email).not.toBe('personal@example.com');
    expect(data.member_id).toBe('ou_enterprise');
    const postReq = h.requests.find((req) => req.method === 'POST' && req.url.includes('/permissions/'));
    expect(JSON.parse(postReq!.body!).member_id).toBe('ou_enterprise');
  });

  it('邮箱解析:email 精确命中', async () => {
    var created = false;
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/contact/v3/users/search')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ id: 'ou_personal', meta_data: { mail_address: 'personal@example.com' } }], has_more: false } }),
        };
      }
      if (req.url.includes('/permissions/') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: created ? [{ member_type: 'openid', member_id: 'ou_personal', perm: 'view' }] : [], has_more: false } }),
        };
      }
      if (req.url.includes('/permissions/') && req.method === 'POST') {
        created = true;
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { member: { member_type: 'openid', member_id: 'ou_personal', perm: 'view' } } }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_add',
      args: { token: 'dox_1', type: 'docx', member_type: 'email', member_id: 'personal@example.com', perm: 'view' },
    });
    expect(r.ok).toBe(true);
    const postReq = h.requests.find((req) => req.method === 'POST' && req.url.includes('/permissions/'));
    expect(JSON.parse(postReq!.body!).member_id).toBe('ou_personal');
  });

  it('邮箱解析:大小写/空白规范化后精确命中', async () => {
    var created = false;
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/contact/v3/users/search')) {
        const body = JSON.parse(req.body!);
        expect(body.query).toBe('lisi@corp.example');
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ id: 'ou_1', meta_data: { mail_address: 'LISI@CORP.EXAMPLE' } }], has_more: false } }),
        };
      }
      if (req.url.includes('/permissions/') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: created ? [{ member_type: 'openid', member_id: 'ou_1', perm: 'view' }] : [], has_more: false } }),
        };
      }
      if (req.url.includes('/permissions/') && req.method === 'POST') {
        created = true;
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { member: { member_type: 'openid', member_id: 'ou_1', perm: 'view' } } }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_add',
      args: { token: 'dox_1', type: 'docx', member_type: 'email', member_id: '  LiSi@Corp.Example  ', perm: 'view' },
    });
    expect(r.ok).toBe(true);
    const postReq = h.requests.find((req) => req.method === 'POST' && req.url.includes('/permissions/'));
    expect(JSON.parse(postReq!.body!).member_id).toBe('ou_1');
  });

  it('邮箱解析:姓名/拼音相似但邮箱不等 → 拒绝且 permissions 无出网', async () => {
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/contact/v3/users/search')) {
        // 返回「李四」但 email 与输入不等(仅拼音相似)
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ id: 'ou_candidate', display_info: '李四', meta_data: { mail_address: 'lisi.other@corp.example' } }], has_more: false } }),
        };
      }
      if (req.url.includes('/permissions/')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_add',
      args: { token: 'dox_1', type: 'docx', member_type: 'email', member_id: 'lisi@corp.example', perm: 'view' },
    });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('0 条 mail_address/enterprise_mail_address 精确匹配');
    expect(String(r.message)).toContain('EMAIL_IDENTITY_RESOLUTION_FAILED');
    expect(String(r.message)).toContain('不得再调用 contact_search');
    expect(h.requests.some((req) => req.url.includes('/permissions/'))).toBe(false);
  });

  it('邮箱解析:多个精确候选 → 拒绝', async () => {
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/contact/v3/users/search')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: { items: [
              { id: 'ou_a', meta_data: { mail_address: 'dup@example.test' } },
              { id: 'ou_b', meta_data: { mail_address: 'dup@example.test' } },
            ], has_more: false },
          }),
        };
      }
      if (req.url.includes('/permissions/')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_add',
      args: { token: 'dox_1', type: 'docx', member_type: 'email', member_id: 'dup@example.test', perm: 'view' },
    });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('2 条精确匹配');
    expect(h.requests.some((req) => req.url.includes('/permissions/'))).toBe(false);
  });

  it('邮箱解析:has_more=true 时拒绝唯一性结论', async () => {
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/contact/v3/users/search')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ id: 'ou_a', meta_data: { mail_address: 'dup@example.test' } }], has_more: true } }),
        };
      }
      if (req.url.includes('/permissions/')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_add',
      args: { token: 'dox_1', type: 'docx', member_type: 'email', member_id: 'dup@example.test', perm: 'view' },
    });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('has_more=true');
    expect(h.requests.some((req) => req.url.includes('/permissions/'))).toBe(false);
  });

  it('邮箱解析:has_more 缺失/null/字符串/数字且存在 exact candidate → 全部拒绝', async () => {
    const cases: Array<{ label: string; build: (d: Record<string, unknown>) => void }> = [
      { label: '缺失', build: () => {} },
      { label: 'null', build: (d) => { d.has_more = null; } },
      { label: '字符串', build: (d) => { d.has_more = 'false'; } },
      { label: '数字', build: (d) => { d.has_more = 0; } },
    ];
    for (const c of cases) {
      const h = createHarness((req) => {
        if (req.url.includes('/open-apis/contact/v3/users/search')) {
          const data: Record<string, unknown> = { items: [{ id: 'ou_a', meta_data: { mail_address: 'dup@example.test' } }] };
          c.build(data);
          return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data }) };
        }
        if (req.url.includes('/permissions/')) {
          return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
        }
        return undefined;
      });
      const r = await h.call('call_tool', {
        name: 'drive_permission_member_add',
        args: { token: 'dox_1', type: 'docx', member_type: 'email', member_id: 'dup@example.test', perm: 'view' },
      });
      expect(r.ok, `case ${c.label}`).toBe(false);
      expect(String(r.message), `case ${c.label}`).toContain('EMAIL_IDENTITY_RESOLUTION_FAILED');
      expect(String(r.message), `case ${c.label}`).toContain('has_more');
      expect(h.requests.some((req) => req.url.includes('/permissions/')), `case ${c.label}`).toBe(false);
    }
  });

  it('邮箱解析:响应为 lark-cli 整理后的 users 而非原始 items → 拒绝(严格 shape)', async () => {
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/contact/v3/users/search')) {
        // lark-cli shortcut 的整理后输出,不是原始 OpenAPI 形状,不得被兜底接受
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { users: [{ open_id: 'ou_a', email: 'dup@example.test' }], has_more: false } }),
        };
      }
      if (req.url.includes('/permissions/')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_add',
      args: { token: 'dox_1', type: 'docx', member_type: 'email', member_id: 'dup@example.test', perm: 'view' },
    });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('缺少 items 数组');
    expect(h.requests.some((req) => req.url.includes('/permissions/'))).toBe(false);
  });

  it('邮箱解析:命中记录缺 id(只有 open_id/user_id)→ 拒绝(严格 item.id)', async () => {
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/contact/v3/users/search')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ open_id: 'ou_a', user_id: 'u1', meta_data: { mail_address: 'dup@example.test' } }], has_more: false } }),
        };
      }
      if (req.url.includes('/permissions/')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_add',
      args: { token: 'dox_1', type: 'docx', member_type: 'email', member_id: 'dup@example.test', perm: 'view' },
    });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('缺少 id 字段');
    expect(h.requests.some((req) => req.url.includes('/permissions/'))).toBe(false);
  });

  it('邮箱解析:meta_data 邮箱字段缺失 → 拒绝', async () => {
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/contact/v3/users/search')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ id: 'ou_x', display_info: '某用户', meta_data: {} }], has_more: false } }),
        };
      }
      if (req.url.includes('/permissions/')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_add',
      args: { token: 'dox_1', type: 'docx', member_type: 'email', member_id: 'x@example.test', perm: 'view' },
    });
    expect(r.ok).toBe(false);
    expect(h.requests.some((req) => req.url.includes('/permissions/'))).toBe(false);
  });

  it('邮箱解析:已有 canonical openid+edit,请求邮箱 view → already_member/current_perm,不 add', async () => {
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/contact/v3/users/search')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ id: 'ou_existing', meta_data: { mail_address: 'lisi@corp.example' } }], has_more: false } }),
        };
      }
      if (req.url.includes('/permissions/') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ member_type: 'openid', member_id: 'ou_existing', perm: 'edit', name: '李四' }], has_more: false } }),
        };
      }
      if (req.url.includes('/permissions/') && req.method === 'POST') {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_add',
      args: { token: 'dox_1', type: 'docx', member_type: 'email', member_id: 'lisi@corp.example', perm: 'view' },
    });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: Record<string, unknown> }).data;
    expect(data.already_member).toBe(true);
    expect(data.current_perm).toBe('edit');
    expect(data.requested_email).toBe('lisi@corp.example');
    expect(data.member_id).toBe('ou_existing');
    // 三层分离:email 精确匹配的 already_member 结果
    expect(data.identity_evidence).toEqual({
      method: 'email_contact_exact_match',
      canonical_member_type: 'openid',
      canonical_member_id: 'ou_existing',
      requested_email: 'lisi@corp.example',
      matched_email: 'lisi@corp.example',
    });
    expect(data.member_display).toEqual({ name: '李四' });
    expect(data.permission_result).toEqual({ action: 'already_member', added: false, current_perm: 'edit', requested_perm: 'view' });
    expect(h.requests.some((req) => req.method === 'POST' && req.url.includes('/permissions/'))).toBe(false);
  });

  it('邮箱解析:search 权限失败 → 错误可定位且不执行权限写入', async () => {
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/contact/v3/users/search')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 99991679,
            msg: 'missing scopes contact:user:search',
            error: { permission_violations: [{ subject: 'contact:user:search' }] },
          }),
        };
      }
      if (req.url.includes('/permissions/')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_add',
      args: { token: 'dox_1', type: 'docx', member_type: 'email', member_id: 'lisi@corp.example', perm: 'view' },
    });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('contact:user:search');
    expect(h.requests.some((req) => req.url.includes('/permissions/'))).toBe(false);
  });

  it('邮箱解析:openid 直接输入不触发 search 查询(回归)', async () => {
    var created = false;
    const h = createHarness((req) => {
      if (req.url.includes('/permissions/') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: created ? [{ member_type: 'openid', member_id: 'ou_direct', perm: 'view' }] : [], has_more: false } }),
        };
      }
      if (req.url.includes('/permissions/') && req.method === 'POST') {
        created = true;
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { member: { member_type: 'openid', member_id: 'ou_direct', perm: 'view' } } }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_add',
      args: { token: 'dox_1', type: 'docx', member_type: 'openid', member_id: 'ou_direct', perm: 'view' },
    });
    expect(r.ok).toBe(true);
    // 不触发 search 查询
    expect(h.requests.some((req) => req.url.includes('/open-apis/contact/v3/users/search'))).toBe(false);
  });

  /* ── 原子 set 工具 drive_permission_member_set ────────────────────── */

  it('set:email 精确命中+不存在 → add + verify,action=added,带 canonical/audit 字段', async () => {
    var created = false;
    const h = createHarness((req) => {
      // 1) 邮箱精确解析
      if (req.url.includes('/open-apis/contact/v3/users/search')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ id: 'ou_new', meta_data: { mail_address: 'new@example.test' } }], has_more: false } }),
        };
      }
      // 2) permissions 读(写前空,写后含新增)
      if (req.url.includes('/permissions/') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: { items: created ? [{ member_type: 'openid', member_id: 'ou_new', perm: 'view' }] : [], has_more: false },
          }),
        };
      }
      // 3) permissions 写 POST
      if (req.url.includes('/permissions/') && req.method === 'POST') {
        created = true;
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { member: { member_type: 'openid', member_id: 'ou_new', perm: 'view' } } }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_set',
      args: { token: 'dox_1', type: 'docx', member_type: 'email', member_id: 'new@example.test', perm: 'view' },
    });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: Record<string, unknown> }).data;
    expect(data.action).toBe('added');
    expect(data.previous_perm).toBeNull();
    expect(data.perm).toBe('view');
    expect(data.requested_email).toBe('new@example.test');
    expect(data.matched_email).toBe('new@example.test');
    expect(data.member_type).toBe('openid');
    expect(data.member_id).toBe('ou_new');
    // 发的是 POST(新增)
    expect(h.requests.some((req) => req.method === 'POST' && req.url.includes('/permissions/'))).toBe(true);
    expect(h.requests.some((req) => req.method === 'PUT')).toBe(false);
  });

  it('set:现有 edit → set view 直接 update + verify,action=updated,不 AskQuestion', async () => {
    var putCalled = false;
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/contact/v3/users/search')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ id: 'ou_existing', meta_data: { mail_address: 'lisi@corp.example' } }], has_more: false } }),
        };
      }
      if (req.url.includes('/permissions/') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: { items: [{ member_type: 'openid', member_id: 'ou_existing', perm: putCalled ? 'view' : 'edit', name: '李四' }], has_more: false },
          }),
        };
      }
      if (req.url.includes('/permissions/') && req.method === 'PUT') {
        putCalled = true;
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_set',
      args: { token: 'dox_1', type: 'docx', member_type: 'email', member_id: 'lisi@corp.example', perm: 'view' },
    });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: Record<string, unknown> }).data;
    expect(data.action).toBe('updated');
    expect(data.previous_perm).toBe('edit');
    expect(data.perm).toBe('view');
    expect(data.requested_email).toBe('lisi@corp.example');
    expect(data.member_id).toBe('ou_existing');
    // 发的是 PUT(改权),不发 POST(不新增)
    expect(h.requests.some((req) => req.method === 'PUT')).toBe(true);
    expect(h.requests.some((req) => req.method === 'POST' && req.url.includes('/permissions/'))).toBe(false);
  });

  it('set:已是目标权限 → unchanged,无写请求', async () => {
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/contact/v3/users/search')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ id: 'ou_existing', meta_data: { mail_address: 'lisi@corp.example' } }], has_more: false } }),
        };
      }
      if (req.url.includes('/permissions/') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ member_type: 'openid', member_id: 'ou_existing', perm: 'view', name: '李四' }], has_more: false } }),
        };
      }
      if (req.url.includes('/permissions/') && (req.method === 'POST' || req.method === 'PUT')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_set',
      args: { token: 'dox_1', type: 'docx', member_type: 'email', member_id: 'lisi@corp.example', perm: 'view' },
    });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: Record<string, unknown> }).data;
    expect(data.action).toBe('unchanged');
    expect(data.previous_perm).toBe('view');
    expect(data.perm).toBe('view');
    // 无 POST/PUT 写请求
    expect(h.requests.some((req) => req.method === 'POST' && req.url.includes('/permissions/'))).toBe(false);
    expect(h.requests.some((req) => req.method === 'PUT')).toBe(false);
  });

  it('set:enterprise_mail_address 精确命中', async () => {
    var created = false;
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/contact/v3/users/search')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ id: 'ou_ent', meta_data: { mail_address: 'personal@example.com', enterprise_mail_address: 'lisi@corp.example' } }], has_more: false } }),
        };
      }
      if (req.url.includes('/permissions/') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: created ? [{ member_type: 'openid', member_id: 'ou_ent', perm: 'view' }] : [], has_more: false } }),
        };
      }
      if (req.url.includes('/permissions/') && req.method === 'POST') {
        created = true;
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { member: { member_type: 'openid', member_id: 'ou_ent', perm: 'view' } } }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_set',
      args: { token: 'dox_1', type: 'docx', member_type: 'email', member_id: 'lisi@corp.example', perm: 'view' },
    });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: Record<string, unknown> }).data;
    expect(data.action).toBe('added');
    expect(data.matched_email).toBe('lisi@corp.example');
    expect(data.matched_email).not.toBe('personal@example.com');
    expect(data.member_id).toBe('ou_ent');
  });

  it('set:邮箱解析失败(EMAIL_IDENTITY_RESOLUTION_FAILED)→ permissions 零写', async () => {
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/contact/v3/users/search')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ id: 'ou_candidate', meta_data: { mail_address: 'lisi.other@corp.example' } }], has_more: false } }),
        };
      }
      if (req.url.includes('/permissions/')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'drive_permission_member_set',
      args: { token: 'dox_1', type: 'docx', member_type: 'email', member_id: 'lisi@corp.example', perm: 'view' },
    });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('EMAIL_IDENTITY_RESOLUTION_FAILED');
    // permissions 写请求零出网
    expect(h.requests.some((req) => req.url.includes('/permissions/'))).toBe(false);
  });

  it('set:规则映射到 drive-permission-edit,含 full_access 先确认指引', async () => {
    const r = await harness.call('list_tools', { category: 'drive' });
    expect(r.ok).toBe(true);
    const result = r.result as {
      recommended: Array<{ name: string; rules?: string[] }>;
      rules?: Record<string, string>;
    };
    expect(result.recommended.find((t) => t.name === 'drive_permission_member_set')?.rules).toEqual(['drive-permission-edit']);
    expect(result.rules?.['drive-permission-edit']).toContain('drive_permission_member_set');
    expect(result.rules?.['drive-permission-edit']).toContain('目标是 full_access');
  });

  it('协作者支持新增 full_access,但妙记保持 fail closed', async () => {
    var created = false;
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/drive/v1/permissions/') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: { items: created ? [{ member_type: 'openid', member_id: 'ou_manager', perm: 'full_access' }] : [] },
          }),
        };
      }
      if (req.url.includes('/open-apis/drive/v1/permissions/') && req.method === 'POST') {
        created = true;
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { member: { member_type: 'openid', member_id: 'ou_manager', perm: 'full_access' } } }),
        };
      }
      return undefined;
    });
    const added = await h.call('call_tool', {
      name: 'drive_permission_member_add',
      args: { token: 'dox_1', type: 'docx', member_type: 'openid', member_id: 'ou_manager', perm: 'full_access' },
    });
    expect(added.ok).toBe(true);
    expect((added.result as { data: { perm: string } }).data.perm).toBe('full_access');

    const minutes = await h.call('call_tool', {
      name: 'drive_permission_member_add',
      args: { token: 'minute_1', type: 'minutes', member_type: 'openid', member_id: 'ou_manager', perm: 'full_access' },
    });
    expect(minutes.ok).toBe(false);
    expect(String(minutes.message)).toContain('妙记不支持 full_access');
  });

  it('full_access 可以直接降级和移除,不在工具层阻断', async () => {
    var perm = 'full_access';
    var removed = false;
    const h = createHarness((req) => {
      if (req.url.includes('/open-apis/drive/v1/permissions/') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: { items: removed ? [] : [{ member_type: 'openid', member_id: 'ou_manager', perm }] },
          }),
        };
      }
      if (req.url.includes('/members/ou_manager') && req.method === 'PUT') {
        perm = JSON.parse(String(req.body)).perm;
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      if (req.url.includes('/members/ou_manager') && req.method === 'DELETE') {
        removed = true;
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      return undefined;
    });
    const downgraded = await h.call('call_tool', {
      name: 'drive_permission_member_update',
      args: { token: 'dox_1', type: 'docx', member_type: 'openid', member_id: 'ou_manager', perm: 'edit' },
    });
    expect(downgraded.ok).toBe(true);
    expect((downgraded.result as { data: { previous_perm: string; perm: string } }).data).toMatchObject({
      previous_perm: 'full_access', perm: 'edit',
    });

    perm = 'full_access';
    const deleted = await h.call('call_tool', {
      name: 'drive_permission_member_remove',
      args: { token: 'dox_1', type: 'docx', member_type: 'openid', member_id: 'ou_manager' },
    });
    expect(deleted.ok).toBe(true);
    expect((deleted.result as { data: { previous_perm: string } }).data.previous_perm).toBe('full_access');
  });

  it('协作者能力复用现有 scope,并在出网前拒绝本期未开放的成员与资源类型', async () => {
    const scopes = ghostManifest.network?.secrets?.find((secret) => secret.key === 'feishu_account')?.oauth?.scopes ?? [];
    expect(scopes).toContain('drive:drive');
    expect(scopes).toContain('contact:user.base:readonly');
    expect(scopes).toContain('contact:user:search');
    expect(scopes.some((scope) => scope.startsWith('docs:permission.member'))).toBe(false);
    // 邮箱解析走 user-token contact/v3/users/search(复用 contact:user:search),不引入 tenant-token 专用的 batch_get_id scope
    expect(scopes.some((scope) => scope === 'contact:user.id:readonly')).toBe(false);

    const h = createHarness();
    for (const memberType of ['openchat', 'opendepartmentid', 'groupid', 'wikispaceid', 'appid']) {
      const result = await h.call('call_tool', {
        name: 'drive_permission_member_add',
        args: { token: 'dox_1', type: 'docx', member_type: memberType, member_id: 'candidate', perm: 'view' },
      });
      expect(result.ok, memberType).toBe(false);
      expect(String(result.message), memberType).toContain('member_type 不支持');
    }
    for (const type of ['wiki', 'folder']) {
      const result = await h.call('call_tool', {
        name: 'drive_permission_member_add',
        args: { token: 'token_1', type, member_type: 'openid', member_id: 'ou_1', perm: 'view' },
      });
      expect(result.ok, type).toBe(false);
      expect(String(result.message), type).toContain('继承或子资源范围');
    }
    expect(h.requests).toHaveLength(0);
  });

  it('drive_permission_public_get:读取目标自身公开设置', async () => {
    const h = createHarness((req) => {
      if (req.url.includes('/permissions/dox_1/public') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: {
              permission_public: {
                link_share_entity: 'tenant_readable',
                external_access: false,
                share_entity: 'only_full_access',
              },
            },
          }),
        };
      }
      return undefined;
    });
    const result = await h.call('call_tool', {
      name: 'drive_permission_public_get', args: { token: 'dox_1', type: 'docx' },
    });
    expect(result.ok).toBe(true);
    expect((result.result as { data: { link_share_entity: string } }).data.link_share_entity).toBe('tenant_readable');
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0].url).toContain('type=docx');
  });

  it('链接访问范围支持关闭和恢复,仅 patch link_share_entity 并前后验证', async () => {
    var current = 'tenant_readable';
    const h = createHarness((req) => {
      if (req.url.includes('/members/auth') && req.method === 'GET') {
        expect(req.url).toContain('action=manage_public');
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { auth_result: true } }),
        };
      }
      if (req.url.includes('/permissions/dox_1/public') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: { permission_public: { link_share_entity: current, external_access: false } },
          }),
        };
      }
      if (req.url.includes('/permissions/dox_1/public') && req.method === 'PATCH') {
        const body = JSON.parse(String(req.body));
        expect(Object.keys(body)).toEqual(['link_share_entity']);
        current = body.link_share_entity;
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { permission_public: { link_share_entity: current } } }),
        };
      }
      return undefined;
    });

    const closed = await h.call('call_tool', {
      name: 'drive_permission_link_share_update',
      args: { token: 'dox_1', type: 'docx', link_share_entity: 'closed' },
    });
    expect(closed.ok).toBe(true);
    expect((closed.result as { data: Record<string, unknown> }).data).toMatchObject({
      updated: true,
      previous_link_share_entity: 'tenant_readable',
      link_share_entity: 'closed',
      undo_link_share_entity: 'tenant_readable',
    });

    const restored = await h.call('call_tool', {
      name: 'drive_permission_link_share_update',
      args: { token: 'dox_1', type: 'docx', link_share_entity: 'tenant_readable' },
    });
    expect(restored.ok).toBe(true);
    expect((restored.result as { data: Record<string, unknown> }).data).toMatchObject({
      previous_link_share_entity: 'closed',
      link_share_entity: 'tenant_readable',
      undo_link_share_entity: 'closed',
    });
    expect(h.requests.filter((req) => req.method === 'PATCH')).toHaveLength(2);
  });

  it('链接访问范围:目标已是当前状态不写;其他公开档位 fail closed;无管理权不写', async () => {
    const already = createHarness((req) => {
      if (req.url.includes('/public') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { permission_public: { link_share_entity: 'closed' } } }),
        };
      }
      return undefined;
    });
    const noChange = await already.call('call_tool', {
      name: 'drive_permission_link_share_update',
      args: { token: 'dox_1', type: 'docx', link_share_entity: 'closed' },
    });
    expect(noChange.ok).toBe(true);
    expect((noChange.result as { data: { updated: boolean } }).data.updated).toBe(false);
    expect(already.requests.some((req) => req.method === 'PATCH')).toBe(false);

    const outsideScope = createHarness((req) => {
      if (req.url.includes('/public') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { permission_public: { link_share_entity: 'anyone_readable' } } }),
        };
      }
      return undefined;
    });
    const rejected = await outsideScope.call('call_tool', {
      name: 'drive_permission_link_share_update',
      args: { token: 'dox_1', type: 'docx', link_share_entity: 'closed' },
    });
    expect(rejected.ok).toBe(false);
    expect(String(rejected.message)).toContain('为保证能够准确撤销');
    expect(outsideScope.requests.some((req) => req.method === 'PATCH')).toBe(false);

    const forbidden = createHarness((req) => {
      if (req.url.includes('/members/auth')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { auth_result: false } }),
        };
      }
      if (req.url.includes('/public') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { permission_public: { link_share_entity: 'tenant_readable' } } }),
        };
      }
      return undefined;
    });
    const denied = await forbidden.call('call_tool', {
      name: 'drive_permission_link_share_update',
      args: { token: 'dox_1', type: 'docx', link_share_entity: 'closed' },
    });
    expect(denied.ok).toBe(false);
    expect(String(denied.message)).toContain('manage_public=false');
    expect(forbidden.requests.some((req) => req.method === 'PATCH')).toBe(false);
  });

  it('协作者写操作写后验证:API 返回成功但成员未出现在列表时报错', async () => {
    // add 写后验证失败
    const hAdd = createHarness((req) => {
      if (req.url.includes('/open-apis/drive/v1/permissions/') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [], has_more: false } }),
        };
      }
      if (req.url.includes('/open-apis/drive/v1/permissions/') && req.method === 'POST') {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      return undefined;
    });
    const addFailed = await hAdd.call('call_tool', {
      name: 'drive_permission_member_add',
      args: { token: 'dox_1', type: 'docx', member_type: 'openid', member_id: 'ou_ghost', perm: 'view' },
    });
    expect(addFailed.ok).toBe(false);
    expect(String(addFailed.message)).toContain('验证读取时未在协作者列表中找到');
    // remove 写后验证失败(仍在列表)
    const hRm = createHarness((req) => {
      if (req.url.includes('/open-apis/drive/v1/permissions/') && req.method === 'GET') {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: { items: [{ member_type: 'openid', member_id: 'ou_sticky', perm: 'view', name: '赖着不走', avatar: '' }], has_more: false },
          }),
        };
      }
      if (req.url.includes('/open-apis/drive/v1/permissions/') && req.method === 'DELETE') {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      return undefined;
    });
    const rmFailed = await hRm.call('call_tool', {
      name: 'drive_permission_member_remove',
      args: { token: 'dox_1', type: 'docx', member_type: 'openid', member_id: 'ou_sticky' },
    });
    expect(rmFailed.ok).toBe(false);
    expect(String(rmFailed.message)).toContain('仍在协作者列表中');
  });

  describe('云文档正文普通表格排版', () => {
    const document = 'doc123';
    const link = 'https://example.com/example?a=1&b=2';
    const text = (content: string, style: Record<string, unknown> = {}) =>
      ({ text_run: { content, text_element_style: style } });
    const paragraph = (id: string, parent: string, elements: unknown[]) =>
      ({ block_id: id, parent_id: parent, block_type: 2, text: { elements, style: { align: 1, folded: false } } });
    function fixture({ rejectStyle = false, mention = false, dropLink = false, moreTables = false, nestedList = false } = {}) {
      let revision = 2;
      const layout = { row_size: 1, column_size: 2, column_width: [100, 110], header_row: false, header_column: false };
      const table = { block_id: 'table1', block_type: 31, table: { property: layout, cells: ['aCell', 'bCell'] } };
      const a = paragraph('aText', 'aCell', [text('相邻格', { bold: true })]);
      const b = paragraph('bText', 'bCell', [text('已有斜体', { italic: true }),
        mention ? { mention_user: { user_id: 'synthetic' } } : text('链接', { link: { url: link }, underline: true })]);
      const b2 = paragraph('bText2', 'bCell', [text('第二段', { text_color: 5 })]);
      const listItem = { block_id: 'bList', parent_id: 'bCell', block_type: 12, children: ['bIndented'],
        bullet: { elements: [text('列表项')], style: { align: 1 } } };
      const blocks = {
        table1: table,
        aCell: { block_id: 'aCell', parent_id: 'table1', block_type: 32, children: ['aText'] },
        bCell: { block_id: 'bCell', parent_id: 'table1', block_type: 32,
          children: ['bText', 'bText2'].concat(nestedList ? ['bList'] : []) },
        aText: a, bText: b, bText2: b2,
      };
      const success = (data: unknown) => ({ ok: true, status: 200, body: JSON.stringify({ code: 0, data }) });
      const h = createHarness((req) => {
        const url = new URL(req.url);
        const parts = url.pathname.split('/').slice(6);
        if (!parts.length) return success({ document: { revision_id: revision } });
        expect(url.searchParams.get('document_revision_id')).toBe(String(revision));
        if (req.method === 'PATCH') {
          const payload = JSON.parse(req.body!);
          if (parts[1] === 'batch_update') {
            if (rejectStyle) return { ok: true, status: 409, body: JSON.stringify({ code: 1770004 }) };
            for (const update of payload.requests) {
              const block = blocks[update.block_id as 'bText' | 'bText2'];
              const elements = update.update_text?.elements ?? update.update_text_elements?.elements;
              if (elements) block.text.elements = elements;
              if (dropLink && block.block_id === 'bText' && elements) delete elements[1].text_run.text_element_style.link;
              Object.assign(block.text.style, update.update_text?.style ?? update.update_text_style?.style);
            }
          } else {
            const { column_index, column_width, header_row, header_column } = payload.update_table_property;
            if (column_index !== undefined) layout.column_width[column_index] = column_width;
            if (header_row !== undefined) layout.header_row = header_row;
            if (header_column !== undefined) layout.header_column = header_column;
          }
          return success({ document_revision_id: ++revision });
        }
        if (!parts[1]) return success({ items: moreTables ? [table, { ...table, block_id: 'table2' }] : [table] });
        if (parts[2] === 'children') return success({ items: parts[1] === 'aCell' ? [a] : [b, b2, ...(nestedList ? [listItem] : [])] });
        return success({ block: blocks[parts[1] as keyof typeof blocks] });
      });
      return { ...h, invoke: (name: string, args: Record<string, unknown> = {}) =>
        h.call('call_tool', { name, args: { url_or_document_id: document, ...args } }) };
    }

    it('按列与坐标调整宽度、表头、多个段落和多个 runs，读回保留相邻格、链接、已有样式', async () => {
      const h = fixture();
      const catalog = (await h.call('list_tools', { category: 'docx' })).result as any;
      expect(catalog.recommended.find((tool: any) => tool.name === 'docx_format_table')).toMatchObject({
        write: true, rules: ['docx-edit', 'mutation-confirm'],
      });
      const prior = (await h.invoke('docx_read_table_layout', { range: 'A1:B1' })).result as { data: any };
      const result = await h.invoke('docx_format_table', {
        column_widths: [{ column: 2, width: 160 }], header_row: true, header_column: true,
        range: 'B1', text_style: { bold: true, align: 'center' },
      });
      expect(result.ok).toBe(true);
      expect((result.result as { data: unknown }).data).toMatchObject({ status: 'verified', verified_text_blocks: 2,
        layout: { column_width: [100, 160], header_row: true, header_column: true } });
      const patches = h.requests.filter((req) => req.method === 'PATCH').map((req) => JSON.parse(req.body!));
      expect(patches[0]).toEqual({ update_table_property: { column_index: 1, column_width: 160 } });
      expect(patches[1]).toEqual({ update_table_property: { header_row: true, header_column: true } });
      expect(patches[2].requests.map((request: any) => request.block_id)).toEqual(['bText', 'bText2']);
      const after = (await h.invoke('docx_read_table_layout', { range: 'A1:B1' })).result as { data: any };
      expect(after.data.cells[0]).toEqual(prior.data.cells[0]);
      expect(after.data.cells[1].blocks[0].text).toEqual({ style: { align: 2, folded: false }, elements: [
        text('已有斜体', { bold: true, italic: true }),
        text('链接', { bold: true, underline: true, link: { url: encodeURIComponent(link) } }),
      ] });
      expect(after.data.cells[1].blocks[1].text.elements).toEqual([text('第二段', { bold: true, text_color: 5 })]);
      expect((await h.invoke('docx_format_table', { header_row: false, header_column: false,
        range: 'B1', text_style: { bold: false } })).result).toMatchObject({ data: {
        status: 'verified', layout: { header_row: false, header_column: false }, verified_text_blocks: 2,
      } });
    });

    it('多表要求选择，越界、无支持字段与不可安全重写的内联对象均在写前报出', async () => {
      const h = fixture({ moreTables: true, mention: true });
      expect((await h.invoke('docx_format_table', { header_row: true })).result).toMatchObject({ data: {
        status: 'needs_table_selection', tables: [{ table_index: 1 }, { table_index: 2 }],
      } });
      for (const args of [
        { range: 'B1', text_style: { bold: true }, header_row: true },
        { range: 'C1', text_style: { align: 'right' } }, { header_row: true, row_height: 40 },
        { header_row: true, cell_background_color: 'yellow' }, { column_widths: [{ column: 2, width: 49 }] },
      ]) {
        expect((await h.invoke('docx_format_table', { table_index: 1, ...args })).ok).toBe(false);
      }
      expect(h.requests.filter((req) => req.method === 'PATCH')).toEqual([]);
      expect((await h.invoke('docx_format_table', { table_index: 1, range: 'B1',
        text_style: { align: 'right' } })).result).toMatchObject({ data: { status: 'verified' } });
      expect(JSON.parse(h.requests.find((req) => req.method === 'PATCH')!.body!).requests[0]).toEqual({
        block_id: 'bText', update_text_style: { style: { align: 3 }, fields: [1] },
      });
    });

    it('缩进列表使文字排版在任何写入前拒绝，独立调整表头仍然可用', async () => {
      const h = fixture({ nestedList: true });
      expect(await h.invoke('docx_format_table', {
        range: 'B1', text_style: { align: 'right' }, header_row: true,
      })).toMatchObject({ ok: false, message: expect.stringContaining('嵌套块') });
      expect(h.requests.filter(req => req.method === 'PATCH')).toEqual([]);
      expect((await h.invoke('docx_format_table', { header_row: true })).result).toMatchObject({
        data: { status: 'verified', layout: { header_row: true } },
      });
    });

    it('布局成功但文字写失败时报告部分完成，链接不一致不报已验证', async () => {
      const args = { range: 'B1', text_style: { bold: true } };
      const failed = fixture({ rejectStyle: true });
      expect((await failed.invoke('docx_format_table', { header_row: true, ...args })).result).toMatchObject({ data: {
        status: 'partial', updated_layout_steps: 1, verified_text_blocks: 0, layout: { header_row: true },
      } });
      const mismatch = fixture({ dropLink: true });
      expect((await mismatch.invoke('docx_format_table', args)).result).toMatchObject({ data: {
        status: 'unverified', verified_text_blocks: 0, warning: expect.stringContaining('原文读回'),
      } });
    });
  });

  /* ── 增量模块:7 个 docx 高级工具(read 4 + write 3) ────────────────── */

  var MODULE_TOOLS = [
    'docx_read_outline', 'docx_search_blocks',
    'docx_sync_block_locate', 'docx_sync_block_read',
    'docx_block_text_replace', 'docx_insert_attachment', 'docx_insert_media',
  ];

  it('增量模块:7 个工具注册正确,规则/写标记对齐', async () => {
    const r = await harness.call('list_tools', { category: 'docx' });
    expect(r.ok).toBe(true);
    const result = r.result as {
      recommended: Array<{ name: string; rules?: string[]; write?: boolean }>;
    };
    const t = (name: string) => result.recommended.find((x) => x.name === name);
    // 4 个只读:read
    for (const name of ['docx_read_outline', 'docx_search_blocks', 'docx_sync_block_locate', 'docx_sync_block_read']) {
      expect(t(name)?.rules).toEqual(['read']);
      expect(t(name)?.write).toBeFalsy();
    }
    // 3 个写:docx-edit + mutation-confirm
    for (const name of ['docx_block_text_replace', 'docx_insert_attachment', 'docx_insert_media']) {
      expect(t(name)?.rules).toEqual(['docx-edit', 'mutation-confirm']);
      expect(t(name)?.write).toBe(true);
    }
    // 不存在的旧工具不应出现
    for (const name of ['docx_block_copy', 'docx_block_move', 'docx_sync_block_move']) {
      expect(t(name)).toBeUndefined();
    }
  });

  it('docx_read_outline:documentBlock.list 一次拉全,本地构建标题树', async () => {
    var callCount = 0;
    const h = createHarness((req) => {
      var url = String(req.url);
      if (url.includes('/documents/') && url.includes('/blocks') && !url.includes('/children') && !url.includes('/blocks/') && req.method !== 'DELETE') {
        callCount++;
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: {
              items: callCount === 1 ? [
                { block_id: 'b1', block_type: 3, parent_id: 'dox12345678', heading1: { elements: [{ text_run: { content: '第一章' } }] } },
                { block_id: 'b1_1', block_type: 4, parent_id: 'b1', heading2: { elements: [{ text_run: { content: '第一节' } }] } },
                { block_id: 'b2', block_type: 2, parent_id: 'dox12345678', text: { elements: [{ text_run: { content: '正文' } }] } },
              ] : [],
              has_more: callCount === 1, page_token: callCount === 1 ? 'page2' : null,
            },
          }),
        };
      }
      return undefined;
    });
    const r = await h.call('call_tool', { name: 'docx_read_outline', args: { url_or_document_id: 'dox12345678' } });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: { heading_count: number; max_depth: number; outline: Array<{ text: string; sub_headings: Array<{ text: string; path: string }> }> } }).data;
    expect(data.heading_count).toBe(2);
    expect(data.max_depth).toBe(2);
    expect(data.outline).toHaveLength(1);
    expect(data.outline[0].text).toBe('第一章');
    expect(data.outline[0].sub_headings).toEqual([
      expect.objectContaining({ text: '第一节', path: '第一章 > 第一节' }),
    ]);
    // 验证正确使用 documentBlock.list,而非逐块 children 递归
    expect(h.requests.filter(function (req) { var u = String(req.url); return u.includes('/documents/') && u.includes('/blocks') && !u.includes('/children') && !u.includes('/blocks/'); }).length).toBe(2); // 两页
    expect(h.requests.filter(function (req) { return String(req.url).includes('/children'); }).length).toBe(0);
  });

  it('docx_read_outline:缺 document_id 报错', async () => {
    const r = await harness.call('call_tool', { name: 'docx_read_outline', args: {} });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('url_or_document_id');
  });

  it('docx_read_outline:标题栈按顺序维护 H1/H2/H3/H2/H1 夹普通段落,不依赖 parent_id', async () => {
    const h = createHarness((req) => {
      if (String(req.url).includes('/documents/') && String(req.url).includes('/blocks') && !String(req.url).includes('/children') && !String(req.url).includes('/blocks/')) {
        // documentBlock.list 返回扁平列表,parent_id 一律用同一个(故意不可靠),顺序才是层级依据
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: {
              items: [
                { block_id: 'h1a', block_type: 3, parent_id: 'x', heading1: { elements: [{ text_run: { content: 'H1A' } }] } },
                { block_id: 'p1', block_type: 2, parent_id: 'x', text: { elements: [{ text_run: { content: '段落1' } }] } },
                { block_id: 'h2b', block_type: 4, parent_id: 'x', heading2: { elements: [{ text_run: { content: 'H2B' } }] } },
                { block_id: 'h3c', block_type: 5, parent_id: 'x', heading3: { elements: [{ text_run: { content: 'H3C' } }] } },
                { block_id: 'p2', block_type: 2, parent_id: 'x', text: { elements: [{ text_run: { content: '段落2' } }] } },
                { block_id: 'h2d', block_type: 4, parent_id: 'x', heading2: { elements: [{ text_run: { content: 'H2D' } }] } },
                { block_id: 'h1e', block_type: 3, parent_id: 'x', heading1: { elements: [{ text_run: { content: 'H1E' } }] } },
              ],
              has_more: false,
            },
          }),
        };
      }
      return undefined;
    });
    const r = await h.call('call_tool', { name: 'docx_read_outline', args: { url_or_document_id: 'dox12345678' } });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: { heading_count: number; max_depth: number; outline: Array<{ text: string; depth: number; path: string; sub_headings: Array<{ text: string; path: string; sub_headings: Array<{ text: string }> }> }> } }).data;
    expect(data.heading_count).toBe(5);
    expect(data.max_depth).toBe(3);
    expect(data.outline.map((h) => h.text)).toEqual(['H1A', 'H1E']);
    // H1A 的子树:H2B → H3C，以及 H2D(同层回到 H1A 下)
    expect(data.outline[0].path).toBe('H1A');
    expect(data.outline[0].depth).toBe(1);
    expect(data.outline[0].sub_headings.map((h) => h.text)).toEqual(['H2B', 'H2D']);
    const h2b = data.outline[0].sub_headings[0];
    expect(h2b.path).toBe('H1A > H2B');
    expect(h2b.sub_headings.map((h) => h.text)).toEqual(['H3C']);
    expect(h2b.sub_headings[0].path).toBe('H1A > H2B > H3C');
    // H2D 不在 H2B 下,而在 H1A 下
    const h2d = data.outline[0].sub_headings[1];
    expect(h2d.path).toBe('H1A > H2D');
    expect(h2d.sub_headings).toEqual([]);
    // H1E 是根级第二个标题
    expect(data.outline[1].text).toBe('H1E');
    expect(data.outline[1].depth).toBe(1);
  });

  it('docx_read_outline:第 20 页仍 has_more+page_token → fetchAllBlocks 返回 error,不静默成功', async () => {
    var callCount = 0;
    const h = createHarness((req) => {
      var url = String(req.url);
      if (url.includes('/documents/') && url.includes('/blocks') && !url.includes('/children') && !url.includes('/blocks/')) {
        callCount++;
        // 每一页都返回 has_more=true + 有效 page_token,模拟文档超过读取上限
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: {
              items: [{ block_id: 'b' + callCount, block_type: 2, parent_id: 'dox12345678', text: { elements: [{ text_run: { content: 'x' } }] } }],
              has_more: true,
              page_token: 'page' + (callCount + 1),
            },
          }),
        };
      }
      return undefined;
    });
    const r = await h.call('call_tool', { name: 'docx_read_outline', args: { url_or_document_id: 'dox12345678' } });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('超过读取上限');
    // 恰好 20 页,不无限翻页
    expect(callCount).toBe(20);
  });

  it('docx_search_blocks:documentBlock.list 拉全 + 本地搜索', async () => {
    var callCount = 0;
    const h = createHarness((req) => {
      if (String(req.url).includes('/documents/') && String(req.url).includes('/blocks') && !String(req.url).includes('/children') && !String(req.url).includes('/blocks/')) {
        callCount++;
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: {
              items: callCount === 1
                ? [{ block_id: 'b1', block_type: 2, parent_id: 'dox12345678', text: { elements: [{ text_run: { content: '包含关键词的段落' } }] } }]
                : [],
              has_more: false,
            },
          }),
        };
      }
      return undefined;
    });
    const r = await h.call('call_tool', { name: 'docx_search_blocks', args: { url_or_document_id: 'dox12345678', keyword: '关键词' } });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: { match_count: number } }).data;
    expect(data.match_count).toBe(1);
  });

  it('docx_search_blocks:缺 keyword 报错', async () => {
    const r = await harness.call('call_tool', { name: 'docx_search_blocks', args: { url_or_document_id: 'dox12345678' } });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('keyword');
  });

  it('docx_sync_block_locate:documentBlock.list 扫描同步块', async () => {
    const h = createHarness((req) => {
      if (String(req.url).includes('/blocks') && !String(req.url).includes('/children') && !String(req.url).includes('/blocks/') && String(req.url).includes('/documents/')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: { items: [{ block_id: 'sb1', block_type: 49, parent_id: 'dox12345678' }], has_more: false },
          }),
        };
      }
      return undefined;
    });
    const r = await h.call('call_tool', { name: 'docx_sync_block_locate', args: { url_or_document_id: 'dox12345678' } });
    expect(r.ok).toBe(true);
    expect((r.result as { data: { sync_block_count: number } }).data.sync_block_count).toBe(1);
  });

  it('docx_sync_block_read:非同步块拒绝', async () => {
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/blocks/b1') && !String(req.url).includes('/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'b1', block_type: 2, text: {} } } }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', { name: 'docx_sync_block_read', args: { url_or_document_id: 'dox12345678', block_id: 'b1' } });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('不是同步块');
  });

  it('docx_sync_block_read:block_type=49 解包 source_synced(elements/align)', async () => {
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/blocks/sb1') && !String(req.url).includes('/children')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'sb1', block_type: 49, parent_id: 'dox12345678', source_synced: { elements: [{ text_run: { content: '同步标题' } }], align: 1 } } } }),
        };
      }
      if (String(req.url).includes('/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [], has_more: false } }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', { name: 'docx_sync_block_read', args: { url_or_document_id: 'dox12345678', block_id: 'sb1' } });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: Record<string, unknown> }).data;
    expect(data.kind).toBe('source_synced');
    expect(data.source).toEqual({ elements: [{ text_run: { content: '同步标题' } }], align: 1, title: '同步标题' });
    expect(data.children_origin).toBe('sync_block');
  });

  it('docx_sync_block_read:block_type=50 只读源块(type49)并返回源内容,children 取自源块', async () => {
    const h = createHarness((req) => {
      // 引用块自身
      if (req.method === 'GET' && String(req.url).includes('/blocks/sb2') && !String(req.url).includes('/children')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'sb2', block_type: 50, parent_id: 'dox12345678', reference_synced: { source_block_id: 'blk_src', source_document_id: 'doc_src' } } } }),
        };
      }
      // 源块(跨文档)
      if (req.method === 'GET' && String(req.url).includes('/documents/doc_src/blocks/blk_src') && !String(req.url).includes('/children')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'blk_src', block_type: 49, source_synced: { elements: [{ text_run: { content: '源同步标题' } }], align: 2 } } } }),
        };
      }
      // 源块 children
      if (String(req.url).includes('/documents/doc_src/blocks/blk_src/children')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ block_id: 'c1', block_type: 2 }], has_more: false } }),
        };
      }
      return undefined;
    });
    const r = await h.call('call_tool', { name: 'docx_sync_block_read', args: { url_or_document_id: 'dox12345678', block_id: 'sb2' } });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: Record<string, unknown> }).data;
    expect(data.kind).toBe('reference_synced');
    expect(data.block_type).toBe(50);
    // 引用块自身 document_id 保持不变,source 指向解析后的源块内容
    expect(data.document_id).toBe('dox12345678');
    expect(data.source).toEqual({
      source_block_id: 'blk_src', source_document_id: 'doc_src', source_block_type: 49,
      elements: [{ text_run: { content: '源同步标题' } }], align: 2, title: '源同步标题',
    });
    // 明确区分:children 取自源块,不是空引用块自身
    expect(data.children_origin).toBe('source_block');
    expect(data.child_count).toBe(1);
  });

  it('docx_sync_block_read:block_type=50 源块 children 跨文档两页拉全', async () => {
    var childPage = 0;
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/blocks/sb2') && !String(req.url).includes('/children')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'sb2', block_type: 50, reference_synced: { source_block_id: 'blk_src', source_document_id: 'doc_src' } } } }),
        };
      }
      if (req.method === 'GET' && String(req.url).includes('/documents/doc_src/blocks/blk_src') && !String(req.url).includes('/children')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'blk_src', block_type: 49, source_synced: { elements: [] } } } }),
        };
      }
      if (String(req.url).includes('/documents/doc_src/blocks/blk_src/children')) {
        childPage++;
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: {
              items: childPage === 1 ? [{ block_id: 'c1', block_type: 2 }] : [{ block_id: 'c2', block_type: 2 }],
              has_more: childPage === 1, page_token: childPage === 1 ? 'p2' : null,
            },
          }),
        };
      }
      return undefined;
    });
    const r = await h.call('call_tool', { name: 'docx_sync_block_read', args: { url_or_document_id: 'dox12345678', block_id: 'sb2' } });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: { child_count: number; children_origin: string } }).data;
    expect(data.children_origin).toBe('source_block');
    expect(data.child_count).toBe(2);
  });

  it('docx_sync_block_read:block_type=50 源块 GET 失败 → 透传,不编造空内容', async () => {
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/blocks/sb2') && !String(req.url).includes('/children')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'sb2', block_type: 50, reference_synced: { source_block_id: 'blk_src', source_document_id: 'doc_src' } } } }),
        };
      }
      if (req.method === 'GET' && String(req.url).includes('/documents/doc_src/blocks/blk_src') && !String(req.url).includes('/children')) {
        return { ok: true, status: 500, headers: {}, body: JSON.stringify({ code: 500, msg: 'boom' }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', { name: 'docx_sync_block_read', args: { url_or_document_id: 'dox12345678', block_id: 'sb2' } });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('boom');
  });

  it('docx_sync_block_read:block_type=50 源块非 type49 → fail closed', async () => {
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/blocks/sb2') && !String(req.url).includes('/children')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'sb2', block_type: 50, reference_synced: { source_block_id: 'blk_src', source_document_id: 'doc_src' } } } }),
        };
      }
      if (req.method === 'GET' && String(req.url).includes('/documents/doc_src/blocks/blk_src') && !String(req.url).includes('/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'blk_src', block_type: 2, text: {} } } }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', { name: 'docx_sync_block_read', args: { url_or_document_id: 'dox12345678', block_id: 'sb2' } });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('不是 source_synced');
  });

  it('docx_sync_block_read:block_type=50 源块缺 source_synced/elements 非数组 → fail closed', async () => {
    const cases = [
      { src: { block_id: 'blk_src', block_type: 49 }, expect: '缺少 source_synced' },
      { src: { block_id: 'blk_src', block_type: 49, source_synced: { elements: 'bad' } }, expect: 'elements 缺失或非数组' },
    ];
    for (const c of cases) {
      const h = createHarness((req) => {
        if (req.method === 'GET' && String(req.url).includes('/blocks/sb2') && !String(req.url).includes('/children')) {
          return {
            ok: true, status: 200, headers: {},
            body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'sb2', block_type: 50, reference_synced: { source_block_id: 'blk_src', source_document_id: 'doc_src' } } } }),
          };
        }
        if (req.method === 'GET' && String(req.url).includes('/documents/doc_src/blocks/blk_src') && !String(req.url).includes('/children')) {
          return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { block: c.src } }) };
        }
        return undefined;
      });
      const r = await h.call('call_tool', { name: 'docx_sync_block_read', args: { url_or_document_id: 'dox12345678', block_id: 'sb2' } });
      expect(r.ok, c.expect).toBe(false);
      expect(String(r.message), c.expect).toContain(c.expect);
    }
  });

  it('docx_sync_block_read:block_type=49 缺 source_synced → fail closed', async () => {
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/blocks/sb1') && !String(req.url).includes('/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'sb1', block_type: 49 } } }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', { name: 'docx_sync_block_read', args: { url_or_document_id: 'dox12345678', block_id: 'sb1' } });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('缺少 source_synced');
  });

  it('docx_sync_block_read:block_type=49 elements 非数组 → fail closed', async () => {
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/blocks/sb1') && !String(req.url).includes('/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'sb1', block_type: 49, source_synced: { elements: 'not-array' } } } }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', { name: 'docx_sync_block_read', args: { url_or_document_id: 'dox12345678', block_id: 'sb1' } });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('elements 缺失或非数组');
  });

  it('docx_sync_block_read:block_type=50 缺 reference_synced → fail closed', async () => {
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/blocks/sb2') && !String(req.url).includes('/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'sb2', block_type: 50 } } }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', { name: 'docx_sync_block_read', args: { url_or_document_id: 'dox12345678', block_id: 'sb2' } });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('缺少 reference_synced');
  });

  it('docx_sync_block_read:block_type=50 缺 source_block_id/source_document_id(含空串) → fail closed', async () => {
    const cases = [
      { reference_synced: { source_document_id: 'doc_src' }, expect: 'source_block_id' },
      { reference_synced: { source_block_id: 'blk_src' }, expect: 'source_document_id' },
      { reference_synced: { source_block_id: '  ', source_document_id: 'doc_src' }, expect: 'source_block_id' },
      { reference_synced: { source_block_id: 'blk_src', source_document_id: '' }, expect: 'source_document_id' },
    ];
    for (const c of cases) {
      const h = createHarness((req) => {
        if (req.method === 'GET' && String(req.url).includes('/blocks/sb2') && !String(req.url).includes('/children')) {
          return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'sb2', block_type: 50, reference_synced: c.reference_synced } } }) };
        }
        return undefined;
      });
      const r = await h.call('call_tool', { name: 'docx_sync_block_read', args: { url_or_document_id: 'dox12345678', block_id: 'sb2' } });
      expect(r.ok).toBe(false);
      expect(String(r.message)).toContain(c.expect);
    }
  });

  it('docx_sync_block_read:children 空页+有效 token 后下一页成功', async () => {
    var childPage = 0;
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/blocks/sb1') && !String(req.url).includes('/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'sb1', block_type: 49, source_synced: { elements: [] } } } }) };
      }
      if (String(req.url).includes('/children')) {
        childPage++;
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: {
              items: childPage === 1 ? [] : [{ block_id: 'c2', block_type: 2 }],
              has_more: childPage === 1, page_token: childPage === 1 ? 'p2' : null,
            },
          }),
        };
      }
      return undefined;
    });
    const r = await h.call('call_tool', { name: 'docx_sync_block_read', args: { url_or_document_id: 'dox12345678', block_id: 'sb1' } });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: { child_count: number } }).data;
    expect(data.child_count).toBe(1);
  });

  it('docx_sync_block_read:children 两页拉全', async () => {
    var childPage = 0;
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/blocks/sb1') && !String(req.url).includes('/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'sb1', block_type: 49, source_synced: { elements: [] } } } }) };
      }
      if (String(req.url).includes('/children')) {
        childPage++;
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: {
              items: childPage === 1 ? [{ block_id: 'c1', block_type: 2 }] : [{ block_id: 'c2', block_type: 2 }],
              has_more: childPage === 1, page_token: childPage === 1 ? 'p2' : null,
            },
          }),
        };
      }
      return undefined;
    });
    const r = await h.call('call_tool', { name: 'docx_sync_block_read', args: { url_or_document_id: 'dox12345678', block_id: 'sb1' } });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: { child_count: number } }).data;
    expect(data.child_count).toBe(2);
  });

  it('docx_sync_block_read:children 空页但 has_more 继续,重复 page_token fail closed', async () => {
    var childCalls = 0;
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/blocks/sb1') && !String(req.url).includes('/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'sb1', block_type: 49, source_synced: { elements: [] } } } }) };
      }
      if (String(req.url).includes('/children')) {
        childCalls++;
        // 每页都返回 has_more=true 且重复 page_token='stuck'
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [], has_more: true, page_token: 'stuck' } }),
        };
      }
      return undefined;
    });
    const r = await h.call('call_tool', { name: 'docx_sync_block_read', args: { url_or_document_id: 'dox12345678', block_id: 'sb1' } });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('page_token 重复');
  });

  it('docx_sync_block_read:children 达上限仍 has_more → fail closed', async () => {
    var childCalls = 0;
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/blocks/sb1') && !String(req.url).includes('/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'sb1', block_type: 49, source_synced: { elements: [] } } } }) };
      }
      if (String(req.url).includes('/children')) {
        childCalls++;
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [], has_more: true, page_token: 'p' + (childCalls + 1) } }),
        };
      }
      return undefined;
    });
    const r = await h.call('call_tool', { name: 'docx_sync_block_read', args: { url_or_document_id: 'dox12345678', block_id: 'sb1' } });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('超过读取上限');
    expect(childCalls).toBe(20);
  });

  it('docx_sync_block_read:children has_more=true 但 page_token 缺失/null/空串 → fail closed', async () => {
    for (const badToken of [undefined, null, '', '   ']) {
      const h = createHarness((req) => {
        if (req.method === 'GET' && String(req.url).includes('/blocks/sb1') && !String(req.url).includes('/children')) {
          return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'sb1', block_type: 49, source_synced: { elements: [] } } } }) };
        }
        if (String(req.url).includes('/children')) {
          return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [], has_more: true, page_token: badToken } }) };
        }
        return undefined;
      });
      const r = await h.call('call_tool', { name: 'docx_sync_block_read', args: { url_or_document_id: 'dox12345678', block_id: 'sb1' } });
      expect(r.ok, 'token=' + String(badToken)).toBe(false);
      expect(String(r.message)).toContain('page_token 缺失或非法');
    }
  });

  it('docx_sync_block_read:children has_more=true 但 page_token 非字符串 → fail closed', async () => {
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/blocks/sb1') && !String(req.url).includes('/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'sb1', block_type: 49, source_synced: { elements: [] } } } }) };
      }
      if (String(req.url).includes('/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [], has_more: true, page_token: 123 } }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', { name: 'docx_sync_block_read', args: { url_or_document_id: 'dox12345678', block_id: 'sb1' } });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('page_token 缺失或非法');
  });

  it('docx_append_blocks/docx_insert_blocks:顶层 49/50 被拒,零写', async () => {
    for (const name of ['docx_append_blocks', 'docx_insert_blocks'] as const) {
      for (const bt of [49, 50]) {
        const h = createHarness(() => undefined);
        const args: Record<string, unknown> = { url_or_document_id: 'dox12345678', blocks: [{ block_type: bt, text: 'x' }] };
        if (name === 'docx_insert_blocks') args.parent_block_id = 'dox12345678';
        const r = await h.call('call_tool', { name, args });
        expect(r.ok, `${name} block_type=${bt}`).toBe(false);
        expect(String(r.message), `${name} block_type=${bt}`).toContain('仅支持查询');
        expect(String(r.message), `${name} block_type=${bt}`).toContain('不能创建');
        expect(h.requests.some((req) => ['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method || ''))).toBe(false);
      }
    }
  });

  it('docx_append_blocks/docx_insert_blocks:顶层 2 + raw.block_type=49/50 绕过被拒,零写', async () => {
    for (const name of ['docx_append_blocks', 'docx_insert_blocks'] as const) {
      for (const bt of [49, 50]) {
        const h = createHarness(() => undefined);
        const args: Record<string, unknown> = { url_or_document_id: 'dox12345678', blocks: [{ block_type: 2, raw: { block_type: bt, source_synced: {} } }] };
        if (name === 'docx_insert_blocks') args.parent_block_id = 'dox12345678';
        const r = await h.call('call_tool', { name, args });
        expect(r.ok, `${name} raw.block_type=${bt}`).toBe(false);
        // 被 raw 不一致或最终 49/50 防线拦截;无论如何不得发出任何写请求。
        expect(h.requests.some((req) => ['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method || ''))).toBe(false);
      }
    }
  });

  it('docx_insert_blocks:合法 raw.block_type 与顶层一致仍透传(不误伤)', async () => {
    var posted = false;
    const h = createHarness((req) => {
      if (req.method === 'POST' && String(req.url).includes('/children')) {
        posted = true;
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { children: [{ block_id: 'b_new', block_type: 2 }] } }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'docx_insert_blocks',
      args: { url_or_document_id: 'dox12345678', parent_block_id: 'dox12345678', blocks: [{ block_type: 2, raw: { block_type: 2, text: { elements: [{ text_run: { content: 'hi' } }], style: {} } } }] },
    });
    expect(r.ok).toBe(true);
    expect(posted).toBe(true);
    const post = h.requests.find((req) => req.method === 'POST');
    expect(JSON.parse(post!.body!).children[0].block_type).toBe(2);
  });

  it.each([
    { requested: [80, 240], returned: [80, 240], warning: false },
    { requested: [80, 240], returned: [100, 100], warning: true },
    { requested: [80, 240], returned: undefined, warning: true },
    { requested: undefined, returned: [100, 100], warning: false },
  ])('docx_create_table 发送初始列宽并报告飞书实际返回值 %#', async ({ requested, returned, warning }) => {
    const h = createHarness(() => ({
      ok: true,
      status: 200,
      body: JSON.stringify({
        code: 0,
        data: { children: [{ block_id: 'table1', table: { property: { column_width: returned } } }] },
      }),
    }));
    const r = await h.call('call_tool', {
      name: 'docx_create_table',
      args: { url_or_document_id: 'dox12345678', rows: 2, columns: 2, index: 1, column_width: requested },
    });
    expect(r.ok).toBe(true);
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0].method).toBe('POST');
    expect(JSON.parse(h.requests[0].body!)).toEqual({
      index: 1,
      children: [{ block_type: 31, table: { property: {
        row_size: 2, column_size: 2, ...(requested ? { column_width: requested } : {}),
      } } }],
    });
    const data = r.result?.data as Record<string, unknown>;
    expect(data.table_block_id).toBe('table1');
    expect(data.column_width).toEqual(requested ? returned : undefined);
    expect(Boolean(data.column_width_warning)).toBe(warning);
  });

  it.each([{ value: [80] }, { value: [80, '240'] }, { value: [80, 0] }])(
    'docx_create_table 在写入前拒绝无效列宽 %#',
    async ({ value }) => {
      const h = createHarness();
      const r = await h.call('call_tool', {
        name: 'docx_create_table',
        args: { url_or_document_id: 'dox12345678', rows: 2, columns: 2, column_width: value },
      });
      expect(r.ok).toBe(false);
      expect(r.message).toContain('column_width');
      expect(h.requests).toHaveLength(0);
    },
  );

  it('docx 规则:同步块仅支持查询/读取,插件不提供创建与删除', async () => {
    const r = await harness.call('list_tools', { category: 'docx' });
    expect(r.ok).toBe(true);
    const result = r.result as { rules?: Record<string, string> };
    const rule = result.rules?.['docx-edit'] ?? '';
    expect(rule).toContain('标为仅支持查询,不能创建');
    expect(rule).toContain('删除同步块也没有在公开文档里明确支持');
    expect(rule).toContain('不提供创建源/引用同步块,也不提供删除同步块');
    expect(rule).toContain('复制并同步');
    // 锁定禁止项:联网搜索 / UI 自动化 / 通用 create / 不得尝试。
    expect(rule).toContain('联网搜索');
    expect(rule).toContain('UI 自动化');
    expect(rule).toContain('通用 create');
    expect(rule).toContain('不属于受支持路径,不得尝试');
    // 规则里不再出现任何创建源/引用同步块的工具名(能力已移除)。
    expect(rule).not.toContain('docx_sync_source_create');
    expect(rule).not.toContain('docx_sync_reference_insert');
  });

  it('docx 规则:手工创建同步块后由 Agent 自行 locate/read 接力,不转嫁工具责任', async () => {
    const r = await harness.call('list_tools', { category: 'docx' });
    expect(r.ok).toBe(true);
    const result = r.result as { rules?: Record<string, string> };
    const rule = result.rules?.['docx-edit'] ?? '';
    // 源和引用都由用户在网页创建,用户完成后只回复「已完成」。
    expect(rule).toContain('都由用户在飞书网页创建');
    expect(rule).toContain('只需回复「已完成」');
    // 验证由 Agent 自行 locate/read,而不是让用户调用。
    expect(rule).toContain('由 **Agent 自己**调用');
    expect(rule).toContain('source_document_id');
    expect(rule).toContain('不要把工具责任转嫁给用户');
    expect(rule).not.toContain('让用户用 locate/read');
  });

  it('docx 规则:修改已有同步块正文走普通 child 更新,禁止重建 source/reference', async () => {
    const r = await harness.call('list_tools', { category: 'docx' });
    expect(r.ok).toBe(true);
    const result = r.result as { rules?: Record<string, string> };
    const rule = result.rules?.['docx-edit'] ?? '';
    // 修改流程:read → 选普通 child → text_replace/update_block → 双读核验。
    expect(rule).toContain('docx_block_text_replace');
    expect(rule).toContain('docx_update_block');
    expect(rule).toContain('分别 read 源同步块与已知引用同步块');
    expect(rule).toContain('canonical 关系 ID 不变');
    expect(rule).toContain('内容一致');
    // 禁止重建 source/reference 或把引用替换成普通文本冒充更新。
    expect(rule).toContain('禁止');
    expect(rule).toContain('重建 source/reference');
    expect(rule).toContain('把引用替换成普通文本');
    // 部分完成/引用不可读必须如实报告。
    expect(rule).toContain('不得声称全部同步');
  });

  it('docx_block_text_replace:单 text_run 读-替换-PATCH-验证', async () => {
    var patchCount = 0;
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/blocks/b1') && !String(req.url).includes('/children')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'b1', block_type: 2, text: { elements: [{ text_run: { content: patchCount === 0 ? '旧文本旧文本' : '新文本新文本' } }] } } } }),
        };
      }
      if (req.method === 'PATCH' && String(req.url).includes('/blocks/b1')) { patchCount++; return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) }; }
      return undefined;
    });
    const r = await h.call('call_tool', { name: 'docx_block_text_replace', args: { url_or_document_id: 'dox12345678', replacements: [{ block_id: 'b1', find: '旧', replace: '新' }] } });
    expect(r.ok).toBe(true);
    expect((r.result as { data: { changed: number } }).data.changed).toBe(1);
    expect(patchCount).toBe(1);
  });

  it('docx_block_text_replace:多 elements 拒绝(保留富文本)', async () => {
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/blocks/b1')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'b1', block_type: 2, text: { elements: [{ text_run: { content: 'a' } }, { text_run: { content: 'b' } }] } } } }),
        };
      }
      return undefined;
    });
    const r = await h.call('call_tool', { name: 'docx_block_text_replace', args: { url_or_document_id: 'dox12345678', replacements: [{ block_id: 'b1', find: 'a', replace: 'x' }] } });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('2 个 elements');
  });

  it('docx_block_text_replace:mention 块拒绝', async () => {
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/blocks/b1')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'b1', block_type: 2, text: { elements: [{ text_run: { content: 'hi' }, mention_user: { id: 'ou_1' } }] } } } }),
        };
      }
      return undefined;
    });
    const r = await h.call('call_tool', { name: 'docx_block_text_replace', args: { url_or_document_id: 'dox12345678', replacements: [{ block_id: 'b1', find: 'hi', replace: 'hey' }] } });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('mention');
  });

  it('docx_block_text_replace:空 replacements 报错', async () => {
    const r = await harness.call('call_tool', { name: 'docx_block_text_replace', args: { url_or_document_id: 'dox12345678', replacements: [] } });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('非空数组');
  });

  it('docx_block_text_replace:默认全 false 的 text_element_style 可替换', async () => {
    var patchCount = 0;
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/blocks/b1')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({
            code: 0, msg: 'ok',
            data: { block: { block_id: 'b1', block_type: 2, text: { elements: [{ text_run: { content: patchCount === 0 ? 'aXb' : 'aYb', text_element_style: { bold: false, inline_code: false, italic: false, strikethrough: false, underline: false } } }] } } },
          }),
        };
      }
      if (req.method === 'PATCH' && String(req.url).includes('/blocks/b1')) { patchCount++; return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) }; }
      return undefined;
    });
    const r = await h.call('call_tool', { name: 'docx_block_text_replace', args: { url_or_document_id: 'dox12345678', replacements: [{ block_id: 'b1', find: 'X', replace: 'Y' }] } });
    expect(r.ok).toBe(true);
    expect((r.result as { data: { changed: number } }).data.changed).toBe(1);
    expect(patchCount).toBe(1);
  });

  it('docx_block_text_replace:任一真实样式(true 布尔/颜色/link/comment/未知非空字段)仍拒绝', async () => {
    const styleCases = [
      { bold: true },
      { italic: true, underline: false },
      { background_color: '#FF0000' },
      { text_color: 'red' },
      { link: { url: 'https://example.com' } },
      { custom_field: 1 },
    ];
    for (const style of styleCases) {
      const h = createHarness((req) => {
        if (req.method === 'GET' && String(req.url).includes('/blocks/b1')) {
          return {
            ok: true, status: 200, headers: {},
            body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'b1', block_type: 2, text: { elements: [{ text_run: { content: 'aXb', text_element_style: style } }] } } } }),
          };
        }
        return undefined;
      });
      const r = await h.call('call_tool', { name: 'docx_block_text_replace', args: { url_or_document_id: 'dox12345678', replacements: [{ block_id: 'b1', find: 'X', replace: 'Y' }] } });
      expect(r.ok, JSON.stringify(style)).toBe(false);
      expect(String(r.message)).toContain('真实样式');
    }
  });

  it('docx_block_text_replace:comment_ids 非空仍拒绝', async () => {
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/blocks/b1')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'b1', block_type: 2, text: { elements: [{ text_run: { content: 'aXb' }, comment_ids: ['cmt_1'] }] } } } }),
        };
      }
      return undefined;
    });
    const r = await h.call('call_tool', { name: 'docx_block_text_replace', args: { url_or_document_id: 'dox12345678', replacements: [{ block_id: 'b1', find: 'X', replace: 'Y' }] } });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('comment_ids 非空');
  });

  it('docx_block_text_replace:不区分大小写替换时 $&/$$/$`/$\' 按字面值进入 PATCH', async () => {
    var replacement = "$&|$$|$`|$'";
    var patchContent = '';
    var patchCount = 0;
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/blocks/b1')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'b1', block_type: 2, text: { elements: [{ text_run: { content: patchCount === 0 ? 'xAx' : ('x' + replacement + 'x') } }] } } } }),
        };
      }
      if (req.method === 'PATCH' && String(req.url).includes('/blocks/b1')) {
        patchCount++;
        patchContent = JSON.parse(req.body!).update_text_elements.elements[0].text_run.content;
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'docx_block_text_replace',
      args: { url_or_document_id: 'dox12345678', replacements: [{ block_id: 'b1', find: 'A', replace: replacement }] },
    });
    expect(r.ok).toBe(true);
    // 四个特殊 $ 序列都按字面值保留,不展开成匹配信息
    expect(patchContent).toBe('x' + replacement + 'x');
    expect(patchContent).toContain('$&');
    expect(patchContent).toContain('$$');
    expect(patchContent).toContain('$`');
    expect(patchContent).toContain("$'");
    expect(patchContent).not.toContain('xAx'); // 未把 $& 展开成匹配到的子串
  });

  it('docx_insert_attachment:block_type=23 file:{} + replace_file', async () => {
    var uploadCalled = false;
    const h = createHarness((req) => {
      if (req.method === 'POST' && String(req.url).includes('/children') && !String(req.url).includes('batch_create')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { children: [{ block_id: 'blk_f', block_type: 23 }] } }) };
      }
      if (String(req.url).includes('/upload_all')) {
        uploadCalled = true;
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { file_token: 'ft_attach' } }) };
      }
      if (req.method === 'PATCH' && String(req.url).includes('/blocks/blk_f')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      if (req.method === 'GET' && String(req.url).includes('/blocks/blk_f') && !String(req.url).includes('/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'blk_f', block_type: 23, file: { token: 'ft_attach' } } } }) };
      }
      return undefined;
    });
    // 模拟 attachments 传入(带指纹)
    const r = await h.call('call_tool', {
      name: 'docx_insert_attachment',
      args: { url_or_document_id: 'dox12345678', file_name: 'a.pdf', attachments: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png'] },
    });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: { block_type: number; file_token: string } }).data;
    expect(data.block_type).toBe(23);
    expect(data.file_token).toBe('ft_attach');
    // 验证 POST body 是 block_type=23 + file:{}
    var postReq = h.requests.find(function (r2) { return r2.method === 'POST' && String(r2.url).includes('/children'); });
    var postBody = JSON.parse(postReq!.body!);
    expect(postBody.children[0].block_type).toBe(23);
    expect(postBody.children[0].file).toEqual({});
    // 验证 PATCH body 是 replace_file
    var patchReq = h.requests.find(function (r2) { return r2.method === 'PATCH'; });
    expect(JSON.parse(patchReq!.body!).replace_file).toEqual({ token: 'ft_attach' });
  });

  it('docx_insert_attachment:来源缺失时在写入前拒绝,零外部请求', async () => {
    const h = createHarness((req) => {
      if (req.method === 'POST' && String(req.url).includes('/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { children: [{ block_id: 'blk_f', block_type: 23 }] } }) };
      }
      return undefined;
    });
    // 不传 attachments 和 dir_deposit
    const r = await h.call('call_tool', { name: 'docx_insert_attachment', args: { url_or_document_id: 'dox12345678', file_name: 'a.pdf' } });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('需要附件/媒体来源');
    // 零外部请求:不创建占位块、不 PATCH
    expect(h.requests.filter(function (r2) { return r2.method === 'POST' || r2.method === 'PATCH'; })).toHaveLength(0);
  });

  it('docx_insert_media:image 发 image:{} + replace_image', async () => {
    const h = createHarness((req) => {
      if (req.method === 'POST' && String(req.url).includes('/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { children: [{ block_id: 'blk_img', block_type: 27 }] } }) };
      }
      if (String(req.url).includes('/upload_all')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { file_token: 'ft_img' } }) };
      }
      if (req.method === 'PATCH' && String(req.url).includes('/blocks/blk_img')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      if (req.method === 'GET' && String(req.url).includes('/blocks/blk_img')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'blk_img', block_type: 27, image: { token: 'ft_img' } } } }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'docx_insert_media',
      args: { url_or_document_id: 'dox12345678', file_name: 'p.png', media_type: 'image', attachments: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png'] },
    });
    expect(r.ok).toBe(true);
    var postReq = h.requests.find(function (r2) { return r2.method === 'POST' && String(r2.url).includes('/children'); });
    var postBody = JSON.parse(postReq!.body!);
    expect(postBody.children[0].block_type).toBe(27);
    expect(postBody.children[0].image).toEqual({});
    var patchReq = h.requests.find(function (r2) { return r2.method === 'PATCH'; });
    expect(JSON.parse(patchReq!.body!).replace_image).toEqual({ token: 'ft_img' });
  });

  it('docx_insert_media:非法 media_type 拒绝', async () => {
    const r = await harness.call('call_tool', { name: 'docx_insert_media', args: { url_or_document_id: 'dox12345678', file_name: 'x.mp3', media_type: 'document' } });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('media_type');
  });

  it('docx_insert_attachment:读回验证 block_type 不符 → 失败,不 inserted:true', async () => {
    const h = createHarness((req) => {
      if (req.method === 'POST' && String(req.url).includes('/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { children: [{ block_id: 'blk_f', block_type: 23 }] } }) };
      }
      if (String(req.url).includes('/upload_all')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { file_token: 'ft_attach' } }) };
      }
      if (req.method === 'PATCH' && String(req.url).includes('/blocks/blk_f')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      if (req.method === 'GET' && String(req.url).includes('/blocks/blk_f')) {
        // 错误类型:读回是 image 而非 file
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'blk_f', block_type: 27, image: {} } } }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'docx_insert_attachment',
      args: { url_or_document_id: 'dox12345678', file_name: 'a.pdf', attachments: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png'] },
    });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('block_type');
  });

  it('docx_insert_attachment:读回验证 file 实体缺失 → 失败', async () => {
    const h = createHarness((req) => {
      if (req.method === 'POST' && String(req.url).includes('/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { children: [{ block_id: 'blk_f', block_type: 23 }] } }) };
      }
      if (String(req.url).includes('/upload_all')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { file_token: 'ft_attach' } }) };
      }
      if (req.method === 'PATCH' && String(req.url).includes('/blocks/blk_f')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      if (req.method === 'GET' && String(req.url).includes('/blocks/blk_f')) {
        // 空实体:file 字段缺失
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'blk_f', block_type: 23 } } }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'docx_insert_attachment',
      args: { url_or_document_id: 'dox12345678', file_name: 'a.pdf', attachments: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png'] },
    });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('file 实体不存在');
  });

  it('docx_insert_media:读回验证 image 实体存在 → 成功', async () => {
    const h = createHarness((req) => {
      if (req.method === 'POST' && String(req.url).includes('/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { children: [{ block_id: 'blk_img', block_type: 27 }] } }) };
      }
      if (String(req.url).includes('/upload_all')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { file_token: 'ft_img' } }) };
      }
      if (req.method === 'PATCH' && String(req.url).includes('/blocks/blk_img')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      if (req.method === 'GET' && String(req.url).includes('/blocks/blk_img')) {
        // 正确实体:block_type=27 + image 实体存在(不比对 token)
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'blk_img', block_type: 27, image: {} } } }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'docx_insert_media',
      args: { url_or_document_id: 'dox12345678', file_name: 'p.png', media_type: 'image', attachments: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png'] },
    });
    expect(r.ok).toBe(true);
  });

  it('docx_insert_attachment:view(33) 容器包单个 file(23) → 定位内部块并 PATCH', async () => {
    var uploadParentNode = '';
    var patchTarget = '';
    var verifyTarget = '';
    const h = createHarness((req) => {
      // 创建响应:飞书自动包 view(33) 容器,唯一子块是 file(23)
      if (req.method === 'POST' && String(req.url).includes('/children')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { children: [{ block_id: 'view_1', block_type: 33 }] } }),
        };
      }
      // GET 容器 children → 返回唯一 file 块
      if (req.method === 'GET' && String(req.url).includes('/blocks/view_1/children')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ block_id: 'file_inner', block_type: 23 }], has_more: false } }),
        };
      }
      if (String(req.url).includes('/upload_all')) {
        // 记录 parent_node(media block ID)
        var fields = req.upload && req.upload.fields ? req.upload.fields : {};
        uploadParentNode = String(fields.parent_node || '');
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { file_token: 'ft_attach' } }) };
      }
      if (req.method === 'PATCH' && String(req.url).includes('/blocks/file_inner')) {
        patchTarget = 'file_inner';
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      if (req.method === 'GET' && String(req.url).includes('/blocks/file_inner') && !String(req.url).includes('/children')) {
        verifyTarget = 'file_inner';
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'file_inner', block_type: 23, file: {} } } }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'docx_insert_attachment',
      args: { url_or_document_id: 'dox12345678', file_name: 'a.pdf', attachments: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png'] },
    });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: Record<string, unknown> }).data;
    expect(data.block_id).toBe('file_inner');
    expect(data.root_block_id).toBe('view_1');
    expect(data.container_block_id).toBe('view_1');
    // 上传 parent_node、PATCH、verify 都用内部 file 块 ID
    expect(uploadParentNode).toBe('file_inner');
    expect(patchTarget).toBe('file_inner');
    expect(verifyTarget).toBe('file_inner');
  });

  it('docx_insert_media:view(33) 容器包单个 image(27) → 定位内部块', async () => {
    const h = createHarness((req) => {
      if (req.method === 'POST' && String(req.url).includes('/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { children: [{ block_id: 'view_1', block_type: 33 }] } }) };
      }
      if (req.method === 'GET' && String(req.url).includes('/blocks/view_1/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ block_id: 'img_inner', block_type: 27 }], has_more: false } }) };
      }
      if (String(req.url).includes('/upload_all')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { file_token: 'ft_img' } }) };
      }
      if (req.method === 'PATCH' && String(req.url).includes('/blocks/img_inner')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      if (req.method === 'GET' && String(req.url).includes('/blocks/img_inner') && !String(req.url).includes('/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'img_inner', block_type: 27, image: {} } } }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'docx_insert_media',
      args: { url_or_document_id: 'dox12345678', file_name: 'p.png', media_type: 'image', attachments: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png'] },
    });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: Record<string, unknown> }).data;
    expect(data.block_id).toBe('img_inner');
    expect(data.container_block_id).toBe('view_1');
  });

  it('docx_insert_attachment:容器内 0 个 file → fail closed,错误含根级清理信息', async () => {
    const h = createHarness((req) => {
      if (req.method === 'POST' && String(req.url).includes('/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { children: [{ block_id: 'view_1', block_type: 33 }] } }) };
      }
      if (req.method === 'GET' && String(req.url).includes('/blocks/view_1/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [], has_more: false } }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'docx_insert_attachment',
      args: { url_or_document_id: 'dox12345678', file_name: 'a.pdf', attachments: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png'] },
    });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('未在创建结果中定位到 block_type=23');
    expect(String(r.message)).toContain('view_1');
    expect(String(r.message)).toContain('docx_delete_blocks');
    // 未上传
    expect(h.requests.some((req) => String(req.url).includes('/upload_all'))).toBe(false);
  });

  it('docx_insert_attachment:容器内多个 file → fail closed', async () => {
    const h = createHarness((req) => {
      if (req.method === 'POST' && String(req.url).includes('/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { children: [{ block_id: 'view_1', block_type: 33 }] } }) };
      }
      if (req.method === 'GET' && String(req.url).includes('/blocks/view_1/children')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { items: [{ block_id: 'f1', block_type: 23 }, { block_id: 'f2', block_type: 23 }], has_more: false } }),
        };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'docx_insert_attachment',
      args: { url_or_document_id: 'dox12345678', file_name: 'a.pdf', attachments: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png'] },
    });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('定位到 2 个 block_type=23');
    expect(h.requests.some((req) => String(req.url).includes('/upload_all'))).toBe(false);
  });

  it('docx_insert_attachment:index 垃圾字符串/Infinity/负数/小数 零写请求', async () => {
    for (const badIndex of ['abc', Infinity, -1, 1.5]) {
      const h = createHarness((req) => {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      });
      const r = await h.call('call_tool', {
        name: 'docx_insert_attachment',
        args: { url_or_document_id: 'dox12345678', file_name: 'a.pdf', index: badIndex, attachments: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png'] },
      });
      expect(r.ok, 'index=' + String(badIndex)).toBe(false);
      expect(String(r.message)).toContain('index 必须是非负整数');
      // 零写请求(不创建占位块,不出网)
      expect(h.requests.filter((req) => req.method === 'POST' || req.method === 'PATCH')).toHaveLength(0);
    }
  });

  it('docx_insert_media:index 垃圾字符串/Infinity/负数/小数 零写请求', async () => {
    for (const badIndex of ['xyz', Infinity, -2, 0.5]) {
      const h = createHarness();
      const r = await h.call('call_tool', {
        name: 'docx_insert_media',
        args: { url_or_document_id: 'dox12345678', file_name: 'p.png', media_type: 'image', index: badIndex, attachments: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png'] },
      });
      expect(r.ok, 'index=' + String(badIndex)).toBe(false);
      expect(String(r.message)).toContain('index 必须是非负整数');
      expect(h.requests.filter((req) => req.method === 'POST' || req.method === 'PATCH')).toHaveLength(0);
    }
  });

  it('docx_insert_attachment:多 attachments 写入前拒绝,零外部请求', async () => {
    const h = createHarness();
    const r = await h.call('call_tool', {
      name: 'docx_insert_attachment',
      args: { url_or_document_id: 'dox12345678', file_name: 'a.pdf', attachments: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png'] },
    });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('恰好 1 个条目');
    expect(h.requests.filter((req) => req.method === 'POST' || req.method === 'PATCH')).toHaveLength(0);
  });

  it('docx_insert_attachment:多文件 dir 写入前拒绝,零外部请求', async () => {
    const h = createHarness();
    const r = await h.call('call_tool', {
      name: 'docx_insert_attachment',
      args: { url_or_document_id: 'dox12345678', file_name: 'a.pdf', dir_deposit: { token: 'tok', rel_paths: ['a.txt', 'b.png'] } },
    });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('恰好 1 个文件');
    expect(h.requests.filter((req) => req.method === 'POST' || req.method === 'PATCH')).toHaveLength(0);
  });

  it('docx_insert_attachment:attachments + dir 冲突写入前拒绝', async () => {
    const h = createHarness();
    const r = await h.call('call_tool', {
      name: 'docx_insert_attachment',
      args: {
        url_or_document_id: 'dox12345678', file_name: 'a.pdf',
        attachments: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png'],
        dir_deposit: { token: 'tok', rel_paths: ['a.pdf'] },
      },
    });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('来源歧义');
    expect(h.requests.filter((req) => req.method === 'POST' || req.method === 'PATCH')).toHaveLength(0);
  });

  it('docx_insert_media:单文件 dir 成功路径不回归', async () => {
    var uploadUsedDir = false;
    const h = createHarness((req) => {
      if (req.method === 'POST' && String(req.url).includes('/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { children: [{ block_id: 'blk_img', block_type: 27 }] } }) };
      }
      if (String(req.url).includes('/upload_all')) {
        uploadUsedDir = true;
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { file_token: 'ft_img' } }) };
      }
      if (req.method === 'PATCH' && String(req.url).includes('/blocks/blk_img')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: {} }) };
      }
      if (req.method === 'GET' && String(req.url).includes('/blocks/blk_img') && !String(req.url).includes('/children')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data: { block: { block_id: 'blk_img', block_type: 27, image: {} } } }) };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'docx_insert_media',
      args: { url_or_document_id: 'dox12345678', file_name: 'p.png', media_type: 'image', dir_deposit: { token: 'tok', rel_paths: ['p.png'] } },
    });
    expect(r.ok).toBe(true);
    expect(uploadUsedDir).toBe(true);
  });

  it('增量模块:7 个新工具空参调用不出现装配级错误', async () => {
    for (const name of MODULE_TOOLS) {
      const r = await harness.call('call_tool', { name, args: {} });
      const message = String(r.message ?? '');
      expect(message, name + ': ' + message).not.toMatch(/is not defined|Cannot read|undefined is not/);
    }
  });

  it('增量模块:组装结果与清单声明的运行文件一致', () => {
    const assemble = new URL('scripts/assemble.mjs', ghostDir);
    expect(() => execFileSync(process.execPath, [fileURLToPath(assemble), '--check'])).not.toThrow();
  });

  describe('普通电子表格行列和页签结构', () => {
    const base = { spreadsheet: 'SpreadsheetToken', sheet: 'grid01' };
    const ok = (data: object) => ({ ok: true, status: 200, body: JSON.stringify({ code: 0, data }) });
    const ai = (output: object) => ok({ output: JSON.stringify(output) });
    function fixture({ lostMove = false } = {}) {
      let revision = 10;
      const grid = { row_count: 5, column_count: 4 };
      const values: (string | null)[][] = Array.from({ length: 5 }, (_, row) => ['A', 'B', 'C', 'D'].map(column => column + (row + 1)));
      const position = (value: string) => /^\d+$/.test(value) ? Number(value) - 1 : value.charCodeAt(0) - 65;
      const source = { sheet_id: 'grid01', title: '原表', index: 0, grid_properties: grid, resource_type: 'sheet' };
      const tabs = [source];
      const mutations: { name: string; input: Record<string, unknown> }[] = [];
      const h = createHarness(req => {
        if (req.url.endsWith('/sheets/query')) return ok({ sheets: tabs });
        if (req.url.endsWith('/move_dimension')) {
          const input = JSON.parse(req.body!);
          mutations.push({ name: 'move_dimension', input });
          if (lostMove) return { ok: false, message: '响应断开' };
          const { major_dimension, start_index, end_index } = input.source;
          const count = end_index - start_index + 1;
          function moveLines<T>(line: T[]) {
            const moved = line.splice(start_index, count);
            const destination = input.destination_index > end_index ? input.destination_index - count : input.destination_index;
            line.splice(destination, 0, ...moved);
          }
          if (major_dimension === 'COLUMNS') values.forEach(moveLines);
          else moveLines(values);
          revision++;
          return ok({});
        }
        if (!req.url.includes('/sheet_ai/')) return;
        const body = JSON.parse(req.body!);
        const input = JSON.parse(body.input);
        if (body.tool_name === 'get_cell_ranges') {
          const range = input.ranges[0];
          const [start, end = start] = range.split(':');
          const coord = (cell: string) => [position(cell[0]), position(cell.slice(1))];
          const [left, top] = coord(start);
          const [right, bottom] = coord(end);
          return ai({ revision, ranges: [{ actual_range: range,
            cells: values.slice(top, bottom + 1).map(row => row.slice(left, right + 1).map(value => ({ value }))) }] });
        }
        mutations.push({ name: body.tool_name, input });
        revision++;
        if (body.tool_name === 'modify_sheet_structure') {
          const [start, end] = (input.position ?? input.range).split(':');
          const columns = /^[A-Z]/.test(start);
          const axis = columns ? 'column_count' : 'row_count';
          const from = position(start);
          if (input.operation === 'insert') {
            const at = from + (input.side === 'after' ? 1 : 0);
            if (columns) {
              values.forEach(row => row.splice(at, 0, ...Array(input.count).fill(null)));
            } else {
              values.splice(at, 0, ...Array.from({ length: input.count }, () => Array(grid.column_count).fill(null)));
            }
            grid[axis] += input.count;
          } else {
            const count = position(end) - from + 1;
            if (columns) values.forEach(row => row.splice(from, count));
            else values.splice(from, count);
            grid[axis] -= count;
          }
          return ai({ revision, ...grid });
        }
        if (input.operation === 'rename') {
          source.title = input.new_name;
          return ai({ revision, sheet_id: source.sheet_id });
        }
        const newTab = { ...source, sheet_id: 'new' + revision, title: input.new_name ?? input.sheet_name, index: tabs.length,
          grid_properties: input.operation === 'create' ? { row_count: input.rows, column_count: input.columns } : { ...grid } };
        tabs.push(newTab);
        return ai({ revision, sheet_id: newTab.sheet_id });
      });
      return {
        dimensions: (args: object) => h.call('call_tool', { name: 'sheet_edit_dimensions', args: { ...base, ...args } }),
        tabs: (args: object) => h.call('call_tool', { name: 'sheet_edit_tabs', args: { spreadsheet: base.spreadsheet, ...args } }),
        values,
        mutations,
      };
    }
    it('预览后插入和删除，核对数量、飞书版本及原生入参；旧版本不能重发', async () => {
      const f = fixture();
      expect(await f.dimensions({ action: 'insert', range: '2', count: 2, preview: true })).toMatchObject({
        ok: true, result: { status: 'preview', revision: 10, sheet_title: '原表', size_before: 5, size_after: 7 },
      });
      expect(f.mutations).toEqual([]);
      expect(await f.dimensions({ action: 'insert', range: '2', count: 2, expected_revision: 10 }))
        .toMatchObject({ ok: true, result: { status: 'verified', revision: 11 } });
      expect(await f.dimensions({ action: 'insert', range: '2', count: 2, expected_revision: 10 }))
        .toMatchObject({ ok: false, message: expect.stringContaining('已变化') });
      expect(await f.dimensions({ action: 'delete', range: '2', expected_revision: 11 }))
        .toMatchObject({ ok: true, result: { status: 'verified', size_after: 6 } });
      expect(f.mutations.map(x => x.input)).toEqual([
        { excel_id: base.spreadsheet, sheet_id: 'grid01', operation: 'insert', position: '2', count: 2, side: 'before' },
        { excel_id: base.spreadsheet, sheet_id: 'grid01', operation: 'delete', range: '2:2' },
      ]);
    });
    it('移动的源端点都包含，目的地按移动前的位置，回读核对实际顺序', async () => {
      const f = fixture();
      const args = { action: 'move', range: '2:3', destination: '5' };
      expect(await f.dimensions({ ...args, preview: true })).toMatchObject({
        ok: true, result: { status: 'preview', destination_before_move: '5', final_start: '3', final_end: '4' },
      });
      expect(await f.dimensions({ ...args, expected_revision: 10 })).toMatchObject({ ok: true, result: { status: 'verified' } });
      expect(f.mutations).toEqual([{ name: 'move_dimension', input: {
        source: { major_dimension: 'ROWS', start_index: 1, end_index: 2 }, destination_index: 4,
      } }]);
    });
    it('越界、范围内移动、无变化和未知写入不触发重试', async () => {
      const f = fixture({ lostMove: true });
      expect(await f.dimensions({ action: 'move', range: '2:3', destination: '4' }))
        .toMatchObject({ ok: true, result: { status: 'unchanged' } });
      for (const args of [
        { action: 'move', range: '2:3', destination: '3' }, { action: 'move', range: '2:3', destination: '7' },
        { action: 'delete', range: '1:5' }, { action: 'delete', range: '2' }, { action: 'insert', range: '2:3', count: 2 },
      ]) expect(await f.dimensions(args)).toMatchObject({ ok: false });
      expect(f.mutations).toHaveLength(0);
      expect(await f.dimensions({ action: 'move', range: '2:3', destination: '5', expected_revision: 10 }))
        .toMatchObject({ ok: true, result: { status: 'unverified', message: expect.stringContaining('勿重复') } });
      expect(f.mutations).toHaveLength(1);
    });
    it('列插入、删除、向左移动及末尾追加会按列坐标回读', async () => {
      const f = fixture();
      expect(await f.dimensions({ action: 'insert', range: 'B', count: 1, expected_revision: 10 }))
        .toMatchObject({ ok: true, result: { status: 'verified', axis: 'column', size_after: 5 } });
      expect(f.values[0]).toEqual(['A1', null, 'B1', 'C1', 'D1']);
      expect(await f.dimensions({ action: 'delete', range: 'B', expected_revision: 11 }))
        .toMatchObject({ ok: true, result: { status: 'verified', size_after: 4 } });
      expect(await f.dimensions({ action: 'move', range: 'C:D', destination: 'A', expected_revision: 12 }))
        .toMatchObject({ ok: true, result: { status: 'verified', final_start: 'A', final_end: 'B' } });
      expect(await f.dimensions({ action: 'insert', range: 'E', count: 2, expected_revision: 13 }))
        .toMatchObject({ ok: true, result: { status: 'verified', range: 'E', size_after: 6 } });
      expect(f.values[0]).toEqual(['C1', 'D1', 'A1', 'B1', null, null]);
      expect(f.mutations.map(x => x.input)).toEqual([
        { excel_id: base.spreadsheet, sheet_id: 'grid01', operation: 'insert', position: 'B', count: 1, side: 'before' },
        { excel_id: base.spreadsheet, sheet_id: 'grid01', operation: 'delete', range: 'B:B' },
        { source: { major_dimension: 'COLUMNS', start_index: 2, end_index: 3 }, destination_index: 0 },
        { excel_id: base.spreadsheet, sheet_id: 'grid01', operation: 'insert', position: 'D', count: 2, side: 'after' },
      ]);
    });
    it('按原生回执 ID 验证新建、原生复制和重命名，阻止重名与空操作', async () => {
      const f = fixture();
      expect(await f.tabs({ action: 'create', title: '新表', rows: 8, columns: 4 }))
        .toMatchObject({ ok: true, result: { status: 'verified', sheet_id: 'new11' } });
      expect(await f.tabs({ action: 'copy', title: '副本', sheet: '原表' }))
        .toMatchObject({ ok: true, result: { status: 'verified', sheet_id: 'new12', source_sheet_id: 'grid01' } });
      expect(await f.tabs({ action: 'copy', title: '副本', sheet: 'grid01' })).toMatchObject({ ok: false });
      expect(await f.tabs({ action: 'rename', title: '原表', sheet: 'grid01' }))
        .toMatchObject({ ok: true, result: { status: 'unchanged' } });
      expect(await f.tabs({ action: 'rename', title: '改名', sheet: 'grid01' }))
        .toMatchObject({ ok: true, result: { status: 'verified', sheet_id: 'grid01', sheet_title: '改名' } });
      expect(f.mutations.map(x => x.input)).toEqual([
        { excel_id: base.spreadsheet, operation: 'create', sheet_name: '新表', rows: 8, columns: 4 },
        { excel_id: base.spreadsheet, operation: 'duplicate', sheet_id: 'grid01', new_name: '副本' },
        { excel_id: base.spreadsheet, operation: 'rename', sheet_id: 'grid01', new_name: '改名' },
      ]);
    });
  });

  describe('普通电子表格原生单元格图片和附件', () => {
    const tool = 'sheet_insert_cell_media';
    const target = { spreadsheet: 'SpreadsheetToken', sheet: 'grid01', range: '$D$12' };
    const ref = 'handoff:00000000-0000-4000-8000-000000000000';
    const handoff = { cindy_handoff_files: [{ ref, name: '样本.pdf', size: 603, mimeType: 'application/pdf' }] };
    const localFile = { dir_deposit: { token: 'dir-ticket', file_count: 1, rel_paths: ['样本.xlsx'], total_bytes: 1024 } };
    const image = { media_type: 'image', attachments: ['a'.repeat(64)], file_name: '样本.png', image_width: 72, image_height: 40 };
    const sheet = { sheet_id: 'grid01', title: '测试', grid_properties: { row_count: 20, column_count: 12 } };
    const ok = (data: object) => ({ ok: true, status: 200, body: JSON.stringify({ code: 0, data }) });

    function mediaHarness(options: {
      before?: object;
      merges?: object[];
      actualRange?: string;
      ignoreWrite?: boolean;
      writeResponseLost?: boolean;
      noUploadToken?: boolean;
    } = {}) {
      let cell = options.before ?? {};
      const h = createHarness(req => {
        if (req.url.endsWith('/sheets/query')) return ok({ sheets: [{ ...sheet, merges: options.merges ?? [] }] });
        if (req.url.endsWith('/medias/upload_all')) return ok(options.noUploadToken ? {} : { file_token: 'media-token' });
        if (!req.url.includes('/sheet_ai/')) return;
        const body = JSON.parse(req.body!);
        const input = JSON.parse(body.input);
        expect(input).toMatchObject({ excel_id: 'SpreadsheetToken', sheet_id: 'grid01' });
        if (req.url.endsWith('/invoke_read')) {
          expect(body.tool_name).toBe('get_cell_ranges');
          expect(input).toMatchObject({ ranges: ['D12'], value_render_option: 'formula' });
          return ok({ output: JSON.stringify({ ranges: [{ actual_range: options.actualRange ?? 'D12:D12', cells: [[cell]] }] }) });
        }
        expect(body.tool_name).toBe('set_cell_range');
        expect(input).toMatchObject({ range: 'D12', allow_overwrite: false });
        const part = input.cells[0][0].rich_text[0];
        const { attachment_name: _ignored, ...stored } = part; // 飞书以 text 回传附件文件名。
        if (!options.ignoreWrite) cell = { rich_text: [stored] };
        return options.writeResponseLost ? { ok: false, message: 'response lost' } : ok({ output: '' });
      });
      const write = () => h.requests.filter(req => req.url.endsWith('/invoke_write'));
      const upload = () => h.requests.filter(req => req.url.endsWith('/medias/upload_all'));
      return { ...h, write, upload };
    }

    it('从常用目录发现，独立清单工具声明宿主附件交接', async () => {
      const h = createHarness();
      const r = await h.call('list_tools', { category: 'sheet' });
      const items = r.result?.recommended as Array<{ name: string }>;
      expect(items.find(item => item.name === tool)).toMatchObject({ write: true, rules: ['mutation-confirm'] });
      expect(ghostManifest.tools?.find(entry => entry.name === tool)?.parameters?.properties?.cindy_handoff_files)
        .toMatchObject({ type: 'array' });
    });

    it.each([
      [handoff, { upload: { handoff: [ref] } }, '样本.pdf', 603, 'application/pdf'],
      [localFile, { uploadDir: { token: 'dir-ticket' } }, '样本.xlsx', 1024, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ] as const)('将通过宿主交接的普通文件绑定为原生附件', async (source, channel, name, size, mime) => {
      const h = mediaHarness();
      const result = await h.call(tool, { ...target, media_type: 'attachment', ...source });
      expect(result).toMatchObject({ ok: true, result: { inserted: true, range: 'D12', file_name: name } });
      const fields = { parent_type: 'sheet_file', parent_node: target.spreadsheet, file_name: name, size: '{bytes}' };
      expect(h.upload()).toEqual([expect.objectContaining('upload' in channel
        ? { upload: { ...channel.upload, field: 'file', fields } }
        : { uploadDir: { ...channel.uploadDir, fileField: 'file', fields } })]);
      const { cells } = JSON.parse(JSON.parse(h.write()[0].body!).input);
      expect(cells).toEqual([[{ rich_text: [{
        type: 'attachment', text: name, attachment_name: name, attachment_token: 'media-token', mime_type: mime, file_size: size,
      }] }]]);
    });

    it('通过聊天图片票据写入指定格，写请求结果未知时以精确回读确认', async () => {
      const h = mediaHarness({ writeResponseLost: true });
      expect(await h.call(tool, { ...target, ...image }))
        .toMatchObject({ ok: true, result: { inserted: true, range: 'D12', media_type: 'image', file_name: '样本.png' } });
      expect(h.upload()[0].upload).toMatchObject({ hashes: image.attachments, fields: { parent_type: 'sheet_image' } });
      expect(h.write()).toHaveLength(1);
      const { cells } = JSON.parse(JSON.parse(h.write()[0].body!).input);
      expect(cells).toEqual([[{ rich_text: [{
        type: 'embed-image', text: '', image_token: 'media-token', image_width: 72, image_height: 40,
      }] }]]);
    });

    it.each([
      { before: { formula: '=""' } }, { before: { value: 0 } }, { before: { value: false } },
      { before: { rich_text: [{ type: 'embed-image' }] } }, { actualRange: 'other!D12' },
      { merges: [{ start_row_index: 11, end_row_index: 11, start_column_index: 2, end_column_index: 3 }] },
    ])('目标有内容、合并或回执指向其他页签时不上传、不写格', async options => {
      const h = mediaHarness(options);
      expect(await h.call(tool, { ...target, ...image })).toMatchObject({ ok: false });
      expect(h.upload()).toHaveLength(0);
      expect(h.write()).toHaveLength(0);
    });

    it('拒绝多格、多来源、缺图片尺寸以及嵌套伪造的聊天文件参数', async () => {
      const h = mediaHarness();
      for (const args of [
        { ...target, ...image, range: 'C12:D12' },
        { ...target, ...image, ...localFile },
        { ...target, ...image, image_width: undefined },
      ]) {
        expect(await h.call(tool, args)).toMatchObject({ ok: false });
      }
      expect(await h.call('call_tool', { name: tool, args: { ...target, media_type: 'attachment', ...handoff } }))
        .toMatchObject({ ok: false });
      expect(h.requests).toHaveLength(0);
    });

    it('仅上传成功不足以证明插入；缺上传回执不发送写入', async () => {
      const h = mediaHarness({ ignoreWrite: true });
      expect(await h.call(tool, { ...target, media_type: 'attachment', ...handoff }))
        .toMatchObject({ ok: true, result: { inserted: false, message: expect.stringContaining('未确认单元格插入') } });
      expect(h.write()).toHaveLength(1);
      const lost = mediaHarness({ noUploadToken: true });
      expect(await lost.call(tool, { ...target, ...image })).toMatchObject({ ok: false });
      expect(lost.write()).toHaveLength(0);
    });
  });

  describe('普通电子表格格式写入', () => {
    const sheet = { sheet_id: 'grid01', title: "Q1! Alex's", resource_type: 'sheet',
      grid_properties: { row_count: 40, column_count: 32 } };
    const embedded = { sheet_id: 'base01', title: 'Base', resource_type: 'bitable' };
    const spreadsheet = 'https://feishu.cn/wiki/WikiToken?sheet=base01';
    const withSheet = (range: string) => `'Q1! Alex''s'!${range}`;
    const response = (data: object) => ({ ok: true, status: 200, body: JSON.stringify({ code: 0, data }) });
    const sheetAiResponse = (output: object) => response({ output: JSON.stringify(output) });
    const mutationPath = /\/(merge_cells|dimension_range|invoke_write)$/;
    const commonResponse = (req: FetchRequest, tabs = [sheet, embedded]) => {
      if (req.url.includes('/wiki/v2/spaces/get_node?')) {
        return response({ node: { obj_type: 'sheet', obj_token: 'SpreadsheetToken' } });
      }
      if (req.url.endsWith('/sheets/query')) return response({ sheets: tabs });
    };

    it('从目录发现三项写操作，并沿用写操作确认流程', async () => {
      const h = createHarness();
      const r = await h.call('list_tools', { category: 'sheet' });
      const recommended = r.result?.recommended as { name: string }[];
      for (const name of ['sheet_merge_cells', 'sheet_set_column_width', 'sheet_set_range_style',
        'sheet_set_dimension_visibility', 'sheet_manage_dimension_group']) {
        expect(recommended.find(item => item.name === name)).toMatchObject({ write: true, rules: ['mutation-confirm'] });
      }
    });

    it('合并 A1:D1，检查公式和交叠，回读合并区域，重复调用不再写入', async () => {
      let merged = false;
      const merges = [{ start_row_index: 0, end_row_index: 0, start_column_index: 0, end_column_index: 3 }];
      const h = createHarness(req => {
        expect(req.callId).toBe('test-call-1234');
        if (req.url.endsWith('/merge_cells')) {
          expect(req.method).toBe('POST');
          expect(JSON.parse(req.body!)).toEqual({ range: 'grid01!A1:D1', mergeType: 'MERGE_ALL' });
          merged = true;
          return response({ spreadsheetToken: 'SpreadsheetToken' });
        }
        if (req.url.includes('/values/')) {
          expect(new URL(req.url).searchParams.get('valueRenderOption')).toBe('Formula');
          return response({ valueRange: { range: 'grid01!A1:D1', values: [['=SUM(A2:A10)', null, '', null]] } });
        }
        return commonResponse(req, [merged ? { ...sheet, merges } : sheet, embedded]);
      });
      const args = { spreadsheet, sheet: 'base01', range: withSheet('$a$1:$d$1') };
      const r = await h.call('call_tool', { name: 'sheet_merge_cells', args });
      expect(r).toMatchObject({ ok: true, result: { data: {
        range: 'A1:D1', merged: true, changed: true, sheet_id: 'grid01',
        url: 'https://feishu.cn/sheets/SpreadsheetToken?sheet=grid01',
      } } });
      expect(await h.call('call_tool', { name: 'sheet_merge_cells', args }))
        .toMatchObject({ ok: true, result: { data: { merged: true, changed: false } } });
      expect(await h.call('call_tool', { name: 'sheet_merge_cells', args: { spreadsheet, range: withSheet('C1:E1') } }))
        .toMatchObject({ ok: false, message: expect.stringContaining('交叠') });
      expect(h.requests.filter(req => mutationPath.test(req.url))).toHaveLength(1);
    });

    it.each([false, 0, { type: 'formula', text: '=""' }])('合并拒绝覆盖 B1 的内容 (%j)', async value => {
      const h = createHarness(req => req.url.includes('/values/')
        ? response({ valueRange: { range: 'grid01!A1:D1', values: [['标题', value]] } })
        : commonResponse(req));
      const r = await h.call('call_tool', { name: 'sheet_merge_cells', args: {
        spreadsheet, range: withSheet('A1:D1'),
      } });
      expect(r).toMatchObject({ ok: false, message: expect.stringContaining('会覆盖 B1') });
      expect(h.requests.some(req => mutationPath.test(req.url))).toBe(false);
    });

    it('B:D 设置为 160px，使用含尾索引，逐列回读并跳过重复写入', async () => {
      let width = 100;
      const h = createHarness(req => {
        if (req.url.endsWith('/dimension_range')) {
          expect(req.method).toBe('PUT');
          expect(JSON.parse(req.body!)).toEqual({
            dimension: { sheetId: 'grid01', majorDimension: 'COLUMNS', startIndex: 2, endIndex: 4 },
            dimensionProperties: { fixedSize: 160 },
          });
          width = 160;
          return response({});
        }
        if (req.url.endsWith('/invoke_read')) {
          const body = JSON.parse(req.body!);
          expect(body.tool_name).toBe('get_sheet_structure');
          expect(JSON.parse(body.input)).toEqual({
            excel_id: 'SpreadsheetToken', sheet_id: 'grid01', range: 'B1:D1', info_type: 'row_heights_column_widths',
          });
          return sheetAiResponse({ col_widths: [{ cols: 'A:B', width }, { cols: 'C:D', width }] });
        }
        return commonResponse(req);
      });
      const args = { spreadsheet: 'https://feishu.cn/sheets/SpreadsheetToken?sheet=grid01', range: 'B:D', width_px: 160 };
      expect(await h.call('call_tool', { name: 'sheet_set_column_width', args })).toMatchObject({
        ok: true, result: { data: { range: 'B:D', width_px: 160, column_count: 3, changed: true } },
      });
      expect(await h.call('call_tool', { name: 'sheet_set_column_width', args }))
        .toMatchObject({ ok: true, result: { data: { changed: false } } });
      expect(h.requests.filter(req => mutationPath.test(req.url))).toHaveLength(1);
    });

    it.each([
      [{ word_wrap: 'auto-wrap' }, { word_wrap: 'auto-wrap' }],
      [{ background_color: '#fff2cc' }, { background_color: '#FFF2CC' }],
      [{ word_wrap: 'auto-wrap', background_color: '#fff2cc' }, { word_wrap: 'auto-wrap', background_color: '#FFF2CC' }],
    ])('A2:D10 样式 %j 回读生效，文本、公式和其它样式保留', async (requested, expected) => {
      type Cell = { value: unknown; cell_styles: Record<string, string> };
      const cells: Cell[][] = Array.from({ length: 9 }, () => Array.from({ length: 4 }, () => ({
        value: null, cell_styles: { font_color: '#123456', background_color: '#FFFFFF', word_wrap: 'overflow' },
      })));
      cells[0][0].value = '已有文本';
      cells[0][1].value = { type: 'formula', text: '=LEN(A2)' };
      const h = createHarness(req => {
        if (req.url.includes('/values/')) {
          expect(req.method).toBe('GET');
          return response({ valueRange: { range: 'grid01!A2:D10', values: cells.map(row => row.map(cell => cell.value)) } });
        }
        if (req.url.endsWith('/invoke_read')) {
          const body = JSON.parse(req.body!);
          expect(body.tool_name).toBe('get_cell_ranges');
          expect(JSON.parse(body.input)).toMatchObject({ excel_id: 'SpreadsheetToken', sheet_id: 'grid01',
            ranges: ['A2:D10'], include_styles: true });
          return sheetAiResponse({ ranges: [{ actual_range: 'grid01!A2:D10', cells }] });
        }
        if (req.url.endsWith('/invoke_write')) {
          expect(req.method).toBe('POST');
          const body = JSON.parse(req.body!);
          expect(body.tool_name).toBe('set_cell_range');
          const input = JSON.parse(body.input);
          expect(input).toEqual({
            excel_id: 'SpreadsheetToken', sheet_id: 'grid01', range: 'A2:D10',
            cells: Array.from({ length: 9 }, () => Array(4).fill({ cell_styles: expected })),
          });
          for (const row of cells) for (const cell of row) Object.assign(cell.cell_styles, expected);
          return response({ output: '' });
        }
        return commonResponse(req);
      });
      const args = { spreadsheet, range: withSheet('A2:D10'), ...requested };
      expect(await h.call('call_tool', { name: 'sheet_set_range_style', args })).toMatchObject({
        ok: true, result: { data: { changed: true, styles: expected, cell_count: 36 } },
      });
      const actual = await h.call('call_tool', { name: 'sheet_read_range', args: {
        spreadsheet, range: withSheet('A2:D10'), include_colors: true,
      } });
      const data = actual.result?.data as { values: unknown[][]; cell_ranges: { cells: Cell[][] }[] };
      expect(data.values[0].slice(0, 2)).toEqual(['已有文本', { type: 'formula', text: '=LEN(A2)' }]);
      expect(data.cell_ranges[0].cells[8][3].cell_styles).toEqual({
        font_color: '#123456', background_color: '#FFFFFF', word_wrap: 'overflow', ...expected,
      });
      expect(await h.call('call_tool', { name: 'sheet_set_range_style', args }))
        .toMatchObject({ ok: true, result: { data: { changed: false } } });
      expect(h.requests.filter(req => mutationPath.test(req.url))).toHaveLength(1);
    });

    it('非普通页签、越界区域及无效宽度或样式均不写入', async () => {
      const h = createHarness(req => commonResponse(req));
      for (const [name, args] of [
        ['sheet_merge_cells', { range: 'A1:D1' }],
        ['sheet_set_column_width', { range: withSheet('A:ZZ'), width_px: 160 }],
        ['sheet_set_column_width', { range: withSheet('B:D'), width_px: 0 }],
        ['sheet_set_range_style', { range: withSheet('A2:D10'), background_color: 'yellow' }],
        ['sheet_set_range_style', { range: '!A2:D10', word_wrap: 'auto-wrap' }],
      ] as const) {
        expect(await h.call('call_tool', { name, args: { spreadsheet, ...args } })).toMatchObject({ ok: false });
      }
      expect(h.requests.some(req => mutationPath.test(req.url))).toBe(false);
    });

    it('列宽写入回执成功但回读少了一列时，报告未能确认', async () => {
      const h = createHarness(req => {
        if (req.url.endsWith('/dimension_range')) return response({});
        if (req.url.endsWith('/invoke_read')) return sheetAiResponse({ col_widths: [{ cols: 'B:C', width: 160 }] });
        return commonResponse(req);
      });
      expect(await h.call('call_tool', { name: 'sheet_set_column_width', args: {
        spreadsheet, range: withSheet('B:D'), width_px: 160,
      } })).toMatchObject({ ok: false, message: expect.stringContaining('未能回读确认所有列的宽度') });
      expect(h.requests.filter(req => mutationPath.test(req.url))).toHaveLength(1);
    });

    it('批量排版按顺序提交，展开整列，并回读合并、叠加样式、尺寸和冻结', async () => {
      let written = false;
      const details = {
        ...sheet, title: 'Test', grid_properties: { row_count: 4, column_count: 6 },
      };
      const merged = { start_row_index: 0, end_row_index: 0, start_column_index: 0, end_column_index: 1 };
      const h = createHarness(req => {
        if (req.url.includes('/values/')) {
          expect(new URL(req.url).searchParams.get('valueRenderOption')).toBe('Formula');
          return response({ valueRange: { range: 'grid01!A1:B1', values: [['标题']] } });
        }
        if (req.url.endsWith('/invoke_write')) {
          const body = JSON.parse(req.body!);
          const input = JSON.parse(body.input);
          expect(body.tool_name).toBe('batch_update');
          expect(input.operations.map((item: { tool_name: string }) => item.tool_name)).toEqual([
            'merge_cells', 'set_cell_range', 'set_cell_range', 'resize_range', 'resize_range', 'modify_sheet_structure',
          ]);
          expect(input.operations[1].input).toMatchObject({ range: 'C1:C4', cells: [[{ cell_styles: { font_weight: 'bold' } }],
            [{ cell_styles: { font_weight: 'bold' } }], [{ cell_styles: { font_weight: 'bold' } }],
            [{ cell_styles: { font_weight: 'bold' } }]] });
          expect(input.operations[2].input.cells[0][0]).toEqual({
            cell_styles: { font_style: 'italic', font_line: 'underline', font_color: '#112233', number_format: '0.00' },
            border_styles: { bottom: { style: 'double', weight: 'thin' } },
          });
          expect(input.operations[3].input).toMatchObject({ range: '2:3', resize_height: { type: 'pixel', value: 35 } });
          expect(input.operations[4].input).toMatchObject({ range: 'D:D', resize_width: { type: 'standard' } });
          expect(input.operations[5].input).toMatchObject({ freeze_rows: 1, freeze_columns: 2 });
          written = true;
          return sheetAiResponse({ success_count: 6 });
        }
        if (req.url.endsWith('/invoke_read')) {
          const body = JSON.parse(req.body!);
          const input = JSON.parse(body.input);
          if (body.tool_name === 'get_sheet_structure') return sheetAiResponse({
            row_heights: [{ rows: '2:3', height: 35, type: 'custom' }],
            column_widths: [{ cols: 'D:D', width: 105, type: 'default' }],
          });
          const bold = { cell_styles: { font_weight: 'bold' }, value: '保持不变' };
          const combined = { cell_styles: { font_weight: 'bold', font_style: 'italic', font_line: 'underline',
            font_color: '#112233', number_format: '0.00' }, border_styles: { bottom: { style: 'double', weight: 'thin' } },
            formula: '=2+2', value: 4 };
          const range = input.ranges[0];
          return sheetAiResponse({ ranges: [{ actual_range: range === 'C3' ? 'C3:C3' : range,
            cells: range === 'C3' ? [[combined]] : [[bold], [bold], [combined], [bold]] }] });
        }
        return commonResponse(req, [written ? { ...details, merges: [merged],
          grid_properties: { ...details.grid_properties, frozen_row_count: 1, frozen_column_count: 2 } } : details]);
      });
      const r = await h.call('call_tool', { name: 'sheet_styles_put', args: {
        spreadsheet: 'SpreadsheetToken', styles: [{ name: 'Test',
          cell_merges: [{ range: 'A1:B1' }],
          cell_styles: [{ range: 'C:C', font_weight: 'bold' }, { range: 'C3', font_style: 'italic',
            font_line: 'underline', font_color: '#112233', number_format: '0.00',
            border_styles: { bottom: { style: 'double', weight: 'thin' } } }],
          row_sizes: [{ range: '2:3', size: 35 }], col_sizes: [{ range: 'D', type: 'standard' }],
          freeze: { rows: 1, cols: 2 },
        }],
      } });
      expect(r).toMatchObject({ ok: true, result: { data: { submitted_operations: 6, verification: 'verified' } } });
    });

    it('批量排版把跨批同格样式合并验证，并在失败批次停止', async () => {
      const styles = [{ name: sheet.title, cell_styles: Array.from({ length: 201 }, (_, i) => ({
        range: 'C3', font_color: i === 200 ? '#ABCDEF' : '#123456',
      })) }];
      for (const rejectSecond of [false, true]) {
        const batches: number[] = [];
        const h = createHarness(req => {
          if (req.url.endsWith('/invoke_write')) {
            const body = JSON.parse(req.body!);
            expect(body.tool_name).toBe('batch_update');
            const operations = JSON.parse(body.input).operations;
            expect(operations.every((operation: { input: object }) =>
              !('value' in operation.input) && !('formula' in operation.input))).toBe(true);
            batches.push(operations.length);
            if (rejectSecond && batches.length === 2) return { ok: true, status: 200, body: JSON.stringify({
              code: 1254607, msg: '{"error":"{\\"message\\":\\"batch_update: 99 succeeded, 1 failed\\"}"}',
            }) };
            return sheetAiResponse({ success_count: operations.length });
          }
          if (req.url.endsWith('/invoke_read')) return sheetAiResponse({ ranges: [{ actual_range: 'C3',
            cells: [[{ value: 42, formula: '=6*7', cell_styles: { font_color: '#ABCDEF' } }]],
          }] });
          return commonResponse(req);
        });
        const r = await h.call('call_tool', { name: 'sheet_styles_put', args: { spreadsheet, styles } });
        expect(batches).toEqual(rejectSecond ? [100, 100] : [100, 100, 1]);
        expect(r).toMatchObject({ ok: true, result: { data: rejectSecond ? {
          verification: 'partial_or_unknown', batch_count: 3, acknowledged_batches: 1,
          submitted_operations: 200, failed_batch: 2,
        } : {
          verification: 'verified', batch_count: 3, acknowledged_batches: 3, submitted_operations: 201,
        } } });
        expect(h.requests.filter(req => req.url.endsWith('/invoke_read'))).toHaveLength(rejectSecond ? 0 : 1);
      }
    });

    it('批量排版对大区域分片和回读，单批最多 10000 格', async () => {
      const bigSheet = { ...sheet, grid_properties: { row_count: 11000, column_count: 32 } };
      const batches: number[] = [];
      const h = createHarness(req => {
        if (!req.url.endsWith('/invoke_write') && !req.url.endsWith('/invoke_read')) return commonResponse(req, [bigSheet]);
        const body = JSON.parse(req.body!);
        const input = JSON.parse(body.input);
        if (body.tool_name === 'batch_update') {
          const sizes = input.operations.map((operation: { input: { cells: unknown[][] } }) => operation.input.cells.length);
          expect(sizes.every((size: number) => size === 1000)).toBe(true);
          batches.push(sizes.reduce((sum: number, size: number) => sum + size, 0));
          return sheetAiResponse({ success_count: sizes.length });
        }
        const range = input.ranges[0];
        return sheetAiResponse({ ranges: [{ actual_range: range,
          cells: Array.from({ length: 1000 }, () => [{ cell_styles: { font_weight: 'bold' } }]),
        }] });
      });
      const r = await h.call('call_tool', { name: 'sheet_styles_put', args: {
        spreadsheet, styles: [{ name: sheet.title, cell_styles: [{ range: 'A:A', font_weight: 'bold' }] }],
      } });
      expect(batches).toEqual([10000, 1000]);
      expect(r).toMatchObject({ ok: true, result: { data: { verification: 'verified',
        batch_count: 2, acknowledged_batches: 2, submitted_operations: 11,
        results: expect.arrayContaining([{ sheet_id: 'grid01', name: sheet.title, operation: 'cell_styles',
          range: 'A10001:A11000', requested_range: 'A:A', verified: true }]),
      } } });
    });

    it('验证飞书回读省略的默认样式，并区分实际存在的非默认样式', async () => {
      for (const actual of [{}, { word_wrap: 'auto-wrap', font_weight: 'bold' }]) {
        const h = createHarness(req => {
          if (req.url.endsWith('/invoke_write')) return sheetAiResponse({});
          if (req.url.endsWith('/invoke_read')) return sheetAiResponse({ ranges: [{ actual_range: 'A1',
            cells: [[{ value: '文字', cell_styles: actual }]],
          }] });
          return commonResponse(req);
        });
        const r = await h.call('call_tool', { name: 'sheet_styles_put', args: { spreadsheet, styles: [{
          name: sheet.title, cell_styles: [{ range: 'A1', font_style: 'normal', font_weight: 'normal',
            font_line: 'none', word_wrap: 'overflow' }],
        }] } });
        expect(r).toMatchObject({ ok: true, result: { data: {
          verification: Object.keys(actual).length ? 'incomplete' : 'verified',
        } } });
      }
    });

    it('整份排版规格超出操作数或样式格预算时，在写入前拒绝', async () => {
      const bigSheet = { ...sheet, grid_properties: { row_count: 11000, column_count: 32 } };
      const h = createHarness(req => commonResponse(req, [bigSheet]));
      const submit = (cell_styles: object[]) => h.call('call_tool', { name: 'sheet_styles_put', args: {
        spreadsheet, styles: [{ name: sheet.title, cell_styles }],
      } });
      expect(await submit(Array.from({ length: 1001 }, () => ({ range: 'A1', font_weight: 'bold' }))))
        .toMatchObject({ ok: false, message: expect.stringContaining('1000') });
      expect(await submit([{ range: 'A:T', font_weight: 'bold' }]))
        .toMatchObject({ ok: false, message: expect.stringContaining('200000') });
      expect(h.requests.filter(req => mutationPath.test(req.url))).toHaveLength(0);
    });

    it('行列显隐与分组使用相同布局入口，并回读范围和状态', async () => {
      let hidden = false;
      let grouped = false;
      let columnGroup = false;
      const writes: object[] = [];
      const h = createHarness(req => {
        if (req.url.endsWith('/dimension_range')) {
          expect(req.method).toBe('PUT');
          const input = JSON.parse(req.body!);
          writes.push(input);
          hidden = !input.dimensionProperties.visible;
          return response({});
        }
        if (!req.url.endsWith('/invoke_write') && !req.url.endsWith('/invoke_read')) return commonResponse(req);
        const body = JSON.parse(req.body!);
        const input = JSON.parse(body.input);
        if (body.tool_name === 'get_sheet_structure') {
          if (input.info_type === 'hidden_infos') {
            expect(input.range).toBeUndefined();
            return sheetAiResponse({ hidden_columns: hidden ? ['D', 'E', 'F'] : ['F'], hidden_rows: [] });
          }
          expect(input.info_type).toBe('group_infos');
          return sheetAiResponse({ row_groups: grouped ? [{ start_index: 3, count: 3, state: 'fold' }] : [],
            column_groups: columnGroup ? [{ start_index: 'E', count: 3, state: 'expand' }] : [] });
        }
        expect(body.tool_name).toBe('modify_sheet_structure');
        writes.push(input);
        if (input.range === 'E:G') columnGroup = input.operation === 'group';
        else grouped = input.operation === 'group';
        return sheetAiResponse({});
      });
      const call = (name: string, args: object) => h.call('call_tool', { name, args: { spreadsheet, sheet: 'grid01', ...args } });
      for (const flag of [true, true, false]) {
        expect(await call('sheet_set_dimension_visibility', { range: 'D:E', hidden: flag })).toMatchObject({
          ok: true, result: { data: { dimension: 'column', hidden: flag } },
        });
      }
      expect(await call('sheet_manage_dimension_group', { range: '4:6', action: 'group', group_state: 'fold' })).toMatchObject({
        ok: true, result: { data: { dimension: 'row', changed: true, group_state: 'fold' } },
      });
      expect(await call('sheet_manage_dimension_group', { range: '4:6', action: 'ungroup' })).toMatchObject({
        ok: true, result: { data: { dimension: 'row', changed: true, action: 'ungroup' } },
      });
      expect(await call('sheet_manage_dimension_group', { range: 'E:G', action: 'group' })).toMatchObject({
        ok: true, result: { data: { dimension: 'column', changed: true, group_state: 'expand' } },
      });
      expect(await call('sheet_manage_dimension_group', { range: 'E:G', action: 'ungroup' })).toMatchObject({
        ok: true, result: { data: { dimension: 'column', changed: true, action: 'ungroup' } },
      });
      expect(writes).toEqual([
        { dimension: { sheetId: 'grid01', majorDimension: 'COLUMNS', startIndex: 4, endIndex: 5 },
          dimensionProperties: { visible: false } },
        { dimension: { sheetId: 'grid01', majorDimension: 'COLUMNS', startIndex: 4, endIndex: 5 },
          dimensionProperties: { visible: true } },
        { excel_id: 'SpreadsheetToken', sheet_id: 'grid01', operation: 'group', range: '4:6', group_state: 'fold' },
        { excel_id: 'SpreadsheetToken', sheet_id: 'grid01', operation: 'ungroup', range: '4:6' },
        { excel_id: 'SpreadsheetToken', sheet_id: 'grid01', operation: 'group', range: 'E:G', group_state: 'expand' },
        { excel_id: 'SpreadsheetToken', sheet_id: 'grid01', operation: 'ungroup', range: 'E:G' },
      ]);
    });

    it('清除最后一条边框时接受空边框对象，仍核对其他要求', async () => {
      const target = { spreadsheet, range: withSheet('A1') };
      const h = createHarness(req => {
        if (req.url.endsWith('/invoke_write')) return sheetAiResponse({});
        if (req.url.endsWith('/invoke_read')) {
          const written = h.requests.some(r => r.url.endsWith('/invoke_write'));
          return sheetAiResponse({ ranges: [{ actual_range: 'A1', cells: [[written ? { value: '文字' } :
            { value: '文字', border_styles: { top: { style: 'solid' } } }]] }] });
        }
        return commonResponse(req);
      });
      const r = await h.call('call_tool', { name: 'sheet_set_range_style', args: {
        ...target, border: { style: 'none' },
      } });
      expect(r).toMatchObject({ ok: true, result: { data: { changed: true } } });
    });

    it.each(['sheet_copy_range_style', 'sheet_clear_range_style'])('%s 允许公式重算但仍检查公式内容', async name => {
      for (const changedFormula of [false, true]) {
        let wrote = false;
        const h = createHarness(req => {
          if (req.url.endsWith('/invoke_write')) {
            wrote = true;
            return sheetAiResponse({});
          }
          if (req.url.endsWith('/invoke_read')) {
            const [range] = JSON.parse(JSON.parse(req.body!).input).ranges;
            const cell = range.startsWith('A') ? { cell_styles: { font_size: 12 } } : {
              formula: wrote && changedFormula ? '=NOW()+1' : '=NOW()',
              value: wrote ? 101 : 100,
              cell_styles: { font_size: wrote && name === 'sheet_copy_range_style' ? 12 : 10 },
            };
            return sheetAiResponse({ ranges: [{ actual_range: range, cells: [[cell]] }] });
          }
          return commonResponse(req);
        });
        const ranges = name === 'sheet_copy_range_style' ? { range: withSheet('A1'), destination_range: 'B1' } :
          { range: withSheet('B1') };
        const r = await h.call('call_tool', { name, args: { spreadsheet, ...ranges } });
        expect(r.ok).toBe(!changedFormula);
      }
    });

    it('条件格式参数在工具目录公开规则、枚举和示例', async () => {
      const h = createHarness();
      const r = await h.call('list_tools', { category: 'sheet' });
      const recommended = r.result?.recommended as { name: string, params: string }[];
      const params = recommended.find(item => item.name === 'sheet_manage_conditional_format')?.params;
      expect(params).toContain('dataBar 恰好 2 项');
      expect(params).toContain('colorScale 2 或 3 项');
      expect(params).toContain('operator(before|is|after)');
      expect(params).toContain('formula:["=A1>0"]');
    });

    it('条件格式读取同时保留原始公式与计算样式', async () => {
      const h = createHarness(req => {
        if (!req.url.endsWith('/invoke_read')) return commonResponse(req);
        const body = JSON.parse(req.body!);
        expect(body.tool_name).toBe('get_cell_ranges');
        expect(JSON.parse(body.input)).toMatchObject({
          ranges: ['D3'], value_render_option: 'formula', include_styles: true, include_conditional_format_style: true,
        });
        return sheetAiResponse({ ranges: [{ actual_range: 'D3', cells: [[{
          formula: '=SUM(B3:C3)', value: 42, cell_styles: { background_color: '#FF0000' },
        }]] }] });
      });
      const r = await h.call('call_tool', { name: 'sheet_read_range_style', args: {
        spreadsheet, range: withSheet('D3'), include_conditional_format: true,
      } });
      expect(r).toMatchObject({ ok: true, result: { data: { ranges: [{ cells: [[{ formula: '=SUM(B3:C3)', value: 42 }]] }] } } });
    });
  });

  it('sheet_read_range:include_colors 读取 Sheet AI 单元格颜色并保留 values', async () => {
    const scopes = ghostManifest.network?.secrets?.find((secret) => secret.key === 'feishu_account')?.oauth?.scopes ?? [];
    expect(scopes).toContain('sheets:spreadsheet:read');
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/open-apis/sheets/v3/spreadsheets/')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: {
            sheets: [{ sheet_id: 'sheet_1', title: 'Tab 1', index: 0, grid_properties: { row_count: 2, column_count: 2 } }],
          } }),
        };
      }
      if (req.method === 'GET' && String(req.url).includes('/open-apis/sheets/v2/spreadsheets/')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: {
            valueRange: { range: 'sheet_1!A1:B2', values: [['x', 'y'], ['z', 'w']] },
          } }),
        };
      }
      if (req.method === 'POST' && String(req.url).includes('/open-apis/sheet_ai/v2/spreadsheets/')) {
        const body = JSON.parse(String(req.body));
        expect(body.tool_name).toBe('get_cell_ranges');
        const input = JSON.parse(body.input);
        expect(input).toEqual({ excel_id: 'spreadsheettoken', sheet_id: 'sheet_1', ranges: ['A1:B2'], include_styles: true });
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: {
            output: JSON.stringify({ ranges: [{
              actual_range: 'sheet_1!A1:B2',
              row_indices: [1, 2],
              col_indices: ['A', 'B'],
              cells: [[
                { value: 'x', cell_styles: { background_color: '#FF0000', font_color: '#FFFFFF' } },
                { value: 'y', cell_styles: { background_color: '#00FF00' } },
              ]],
            }] }),
          } }),
        };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'sheet_read_range',
      args: { spreadsheet: 'spreadsheettoken', range: 'A1:B2', include_colors: true },
    });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: Record<string, unknown> }).data;
    expect(data.values).toEqual([['x', 'y'], ['z', 'w']]);
    const ranges = data.cell_ranges as Array<{ cells: Array<Array<{ cell_styles?: Record<string, string> }>> }>;
    expect(ranges[0].cells[0][0].cell_styles).toEqual({ background_color: '#FF0000', font_color: '#FFFFFF' });
    expect(h.requests.filter((req) => String(req.url).includes('/open-apis/sheet_ai/'))).toHaveLength(1);
  });

  it('sheet_read_range:include_colors splits large ranges into bounded Sheet AI requests', async () => {
    const styleRanges: string[] = [];
    const styleLimits: number[] = [];
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/open-apis/sheets/v3/spreadsheets/')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: {
            sheets: [{ sheet_id: 'sheet_1', title: 'Tab 1', index: 0,
              grid_properties: { row_count: 12000, column_count: 2 } }],
          } }),
        };
      }
      if (req.method === 'GET' && String(req.url).includes('/open-apis/sheets/v2/spreadsheets/')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: {
            valueRange: { range: 'sheet_1!A1:B12000', values: [] },
          } }),
        };
      }
      if (req.method === 'POST' && String(req.url).includes('/open-apis/sheet_ai/v2/spreadsheets/')) {
        const body = JSON.parse(String(req.body));
        const input = JSON.parse(body.input);
        styleRanges.push(input.ranges[0]);
        styleLimits.push(input.cell_limit);
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: {
            output: JSON.stringify({ ranges: [{ actual_range: 'sheet_1!' + input.ranges[0] }] }),
          } }),
        };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'sheet_read_range',
      args: { spreadsheet: 'spreadsheettoken', include_colors: true },
    });
    expect(r.ok).toBe(true);
    expect(styleRanges).toEqual(['A1:B5000', 'A5001:B10000', 'A10001:B12000']);
    expect(styleLimits).toEqual([10000, 10000, 10000]);
    const data = (r.result as { data: Record<string, unknown> }).data;
    expect(data.cell_ranges).toHaveLength(3);
  });

  it('sheet_read_range:include_colors rejects an oversized color range before reading values', async () => {
    let valuesCalls = 0;
    let styleCalls = 0;
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/open-apis/sheets/v3/spreadsheets/')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: {
            sheets: [{ sheet_id: 'sheet_1', title: 'Tab 1', index: 0,
              grid_properties: { row_count: 100001, column_count: 1 } }],
          } }),
        };
      }
      if (req.method === 'GET' && String(req.url).includes('/open-apis/sheets/v2/spreadsheets/')) {
        valuesCalls++;
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: {
            valueRange: { range: 'sheet_1!A1:A100001', values: [] },
          } }),
        };
      }
      if (req.method === 'POST' && String(req.url).includes('/open-apis/sheet_ai/v2/spreadsheets/')) {
        styleCalls++;
        return undefined;
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'sheet_read_range',
      args: { spreadsheet: 'spreadsheettoken', range: 'A1:A100001', include_colors: true },
    });
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain('100000');
    expect(valuesCalls).toBe(0);
    expect(styleCalls).toBe(0);
  });

  it('sheet_read_range:默认不读取颜色,Sheet AI output JSON 损坏时明确失败', async () => {
    let sheetAiCalls = 0;
    const valuesResponse = {
      ok: true, status: 200, headers: {},
      body: JSON.stringify({ code: 0, msg: 'ok', data: { valueRange: { range: 'sheet_1!A1:A1', values: [['x']] } } }),
    };
    const metaResponse = {
      ok: true, status: 200, headers: {},
      body: JSON.stringify({ code: 0, msg: 'ok', data: {
        sheets: [{ sheet_id: 'sheet_1', title: 'Tab 1', index: 0, grid_properties: { row_count: 1, column_count: 1 } }],
      } }),
    };
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/open-apis/sheets/v3/spreadsheets/')) return metaResponse;
      if (req.method === 'GET' && String(req.url).includes('/open-apis/sheets/v2/spreadsheets/')) return valuesResponse;
      if (req.method === 'POST' && String(req.url).includes('/open-apis/sheet_ai/v2/spreadsheets/')) {
        sheetAiCalls++;
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: { output: '{not-json' } }),
        };
      }
      return undefined;
    });
    const plain = await h.call('call_tool', {
      name: 'sheet_read_range',
      args: { spreadsheet: 'spreadsheettoken', range: 'A1:A1' },
    });
    expect(plain.ok).toBe(true);
    expect(sheetAiCalls).toBe(0);
    const malformed = await h.call('call_tool', {
      name: 'sheet_read_range',
      args: { spreadsheet: 'spreadsheettoken', range: 'A1:A1', include_colors: true },
    });
    expect(malformed.ok).toBe(false);
    expect(String(malformed.message)).toContain('output 不是有效 JSON');
    expect(sheetAiCalls).toBe(1);

    const badType = await h.call('call_tool', {
      name: 'sheet_read_range',
      args: { spreadsheet: 'spreadsheettoken', range: 'A1:A1', include_colors: 'true' },
    });
    expect(badType.ok).toBe(false);
    expect(String(badType.message)).toContain('include_colors 必须是布尔值');
    expect(sheetAiCalls).toBe(1);
  });

  it('read_by_url:include_colors 读取普通表格 URL 的单元格样式', async () => {
    const h = createHarness((req) => {
      if (req.method === 'GET' && String(req.url).includes('/open-apis/sheets/v3/spreadsheets/')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: {
            sheets: [{ sheet_id: 'sheet_1', title: 'Tab 1', index: 0,
              grid_properties: { row_count: 1, column_count: 1 } }],
          } }),
        };
      }
      if (req.method === 'GET' && String(req.url).includes('/open-apis/sheets/v2/spreadsheets/')) {
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: {
            valueRange: { range: 'sheet_1!A1', values: [['x']] },
          } }),
        };
      }
      if (req.method === 'POST' && String(req.url).includes('/open-apis/sheet_ai/v2/spreadsheets/')) {
        const body = JSON.parse(String(req.body));
        expect(body.tool_name).toBe('get_cell_ranges');
        expect(JSON.parse(body.input)).toMatchObject({
          excel_id: 'spreadsheettoken', sheet_id: 'sheet_1', ranges: ['A1:A1'], include_styles: true,
        });
        return {
          ok: true, status: 200, headers: {},
          body: JSON.stringify({ code: 0, msg: 'ok', data: {
            output: JSON.stringify({ ranges: [{
              actual_range: 'sheet_1!A1',
              cells: [[{ value: 'x', cell_styles: { background_color: '#123456' } }]],
            }] }),
          } }),
        };
      }
      return undefined;
    });
    const r = await h.call('call_tool', {
      name: 'read_by_url',
      args: { url: 'https://feishu.cn/sheets/spreadsheettoken?sheet=sheet_1', include_colors: true },
    });
    expect(r.ok).toBe(true);
    const data = (r.result as { data: Record<string, unknown> }).data;
    expect(data.values).toEqual([['x']]);
    expect((data.cell_ranges as Array<any>)[0].cells[0][0].cell_styles.background_color).toBe('#123456');
  });
});

describe('多维表格附件、记录与视图', () => {
  const target = { app_token: 'BaseToken', table_id: 'tblTest' };
  const record = { ...target, record_id: 'recTest', field_id: 'fldAttachment' };
  const field = { field_id: 'fldAttachment', field_name: '附件', type: 17 };
  const env = (data: unknown) => ({ ok: true, status: 200, body: JSON.stringify({ code: 0, data }) });
  const page = (items: unknown[]) => env({ items, has_more: false });
  const invoke = (h: ReturnType<typeof createHarness>, name: string, args: object, tickets: object = {}) =>
    h.call('call_tool', { name, args: { ...target, ...args }, ...tickets });

  function attachmentFixture(ignoreWrite = false) {
    let items = [{ file_token: 'existing', name: 'keep.pdf', size: 20 }];
    const h = createHarness(req => {
      if (req.url.includes('/fields?')) return page([field]);
      if (req.url.endsWith('/records/recTest')) {
        if (req.method === 'PUT') {
          const body = JSON.parse(req.body!);
          expect(Object.keys(body.fields)).toEqual(['附件']);
          if (!ignoreWrite) items = body.fields['附件'].map((x: { file_token: string }) => {
            expect(Object.keys(x)).toEqual(['file_token']);
            return items.find(i => i.file_token === x.file_token) ?? { file_token: x.file_token, name: 'new.pdf', size: 30 };
          });
        }
        return env({ record: { record_id: record.record_id, fields: { '附件': items } } });
      }
      if (req.url.endsWith('/upload_all')) return env({ file_token: 'newFile' });
    });
    return { ...h, items: () => items };
  }
  const ticket = { cindy_handoff_files: [{ ref: 'handoff:1234-abcd', name: 'new.pdf', size: 30, mimeType: 'application/pdf' }] };
  it('追加与按 token 移除不覆写既有附件，上传使用 Base 素材归属', async () => {
    const h = attachmentFixture();
    expect(await h.call('bitable_upload_attachment', { ...record, ...ticket }))
      .toMatchObject({ ok: true, result: { data: { verified: true, file_token: 'newFile' } } });
    expect(h.items().map(i => i.file_token)).toEqual(['existing', 'newFile']);
    expect(h.requests.find(req => req.url.endsWith('/upload_all'))!.upload).toEqual({
      handoff: ['handoff:1234-abcd'], field: 'file', fields: { file_name: 'new.pdf', parent_type: 'bitable_file', parent_node: 'BaseToken', size: '{bytes}' },
    });
    expect(await invoke(h, 'bitable_remove_attachment', { ...record, file_token: 'newFile' }))
      .toMatchObject({ ok: true, result: { data: { verified: true } } });
    expect(h.items().map(i => i.file_token)).toEqual(['existing']);
    expect(await invoke(h, 'bitable_remove_attachment', { ...record, file_token: 'newFile' })).toMatchObject({ ok: false });
    expect(h.requests.filter(req => req.method === 'PUT')).toHaveLength(2);
    expect(ghostManifest.tools?.find(t => t.name === 'bitable_upload_attachment')?.parameters?.properties?.cindy_handoff_files).toMatchObject({ type: 'array' });
  });
  it('超限交接零出网；写回执成功但未回读到新增时不能报告成功', async () => {
    const h = attachmentFixture(true);
    expect(await h.call('bitable_upload_attachment', { ...record, ...{ dir_deposit: { token: 'ticket', file_count: 1, rel_paths: ['big.pdf'], total_bytes: 20 * 1024 * 1024 + 1 } } }))
      .toMatchObject({ ok: false, message: expect.stringContaining('20 MiB') });
    expect(h.requests).toHaveLength(0);
    expect(await h.call('bitable_upload_attachment', { ...record, ...ticket })).toMatchObject({ ok: true, result: { data: { verified: false } } });
    expect(h.requests.filter(req => req.method === 'PUT')).toHaveLength(1);
  });
  it('下载按记录中的 token 匹配，缺失 token 不发下载请求', async () => {
    const h = attachmentFixture();
    expect(await invoke(h, 'bitable_download_attachment', { record_id: 'recTest', file_token: 'absent' }, { save_deposit: { token: 'save', dir_name: 'files' } })).toMatchObject({ ok: false });
    expect(await invoke(h, 'bitable_download_attachment', { record_id: 'recTest', file_token: 'existing' }, { save_deposit: { token: 'save', dir_name: 'files' } })).toMatchObject({ ok: true, result: { complete: true, results: [{ file_token: 'existing', downloaded: true }] } });
    expect(h.requests.filter(req => req.as === 'file')).toEqual([expect.objectContaining({ saveTo: { token: 'save', filename: 'keep.pdf' } })]);
    expect(JSON.parse(new URL(h.requests.find(req => req.as === 'file')!.url).searchParams.get('extra')!)).toEqual({
      bitablePerm: { tableId: 'tblTest', attachments: { fldAttachment: { recTest: ['existing'] } } }
    });
  });
  it('搜索透传官方筛选排序、字段视图与分页游标；按 ID 批量取逐条报告缺失', async () => {
    const filter = { conjunction: 'and', conditions: [{ field_name: '状态', operator: 'is', value: ['进行中'] }] };
    const sort = [{ field_name: '编号', desc: true }];
    const h = createHarness(req => {
      if (req.url.includes('/records/search?')) return env({ items: [{ record_id: 'rec1' }], has_more: true, page_token: 'next', total: 2 });
      if (req.url.endsWith('/batch_get')) return env({ records: [{ record_id: 'rec1', fields: { 编号: 1 } }] });
    });
    expect(await invoke(h, 'bitable_search_records', { filter, sort, field_names: ['编号'], view_id: 'vew1', page_size: 1, page_token: 'previous' }))
      .toMatchObject({ ok: true, result: { data: { records: [{ record_id: 'rec1' }], has_more: true, page_token: 'next' } } });
    expect(h.requests[0].url).toContain('page_token=previous');
    expect(JSON.parse(h.requests[0].body!)).toEqual({ filter, sort, field_names: ['编号'], view_id: 'vew1' });
    expect(await invoke(h, 'bitable_batch_get_records', { record_ids: ['rec1', 'rec2'] })).toMatchObject({ ok: true, result: { data: { complete: false, results: [{ record_id: 'rec1', record: { fields: { 编号: 1 } } }, { record_id: 'rec2', error: expect.any(String) }] } } });
  });
  it('唯一键新建、更新、多条命中和字段键冲突拒绝', async () => {
    const rows: Array<{ record_id: string; fields: Record<string, unknown> }> = [];
    const h = createHarness(req => {
      if (req.url.includes('/fields?')) return page([{ field_id: 'fldKey', field_name: 'Key', type: 1 }, { field_id: 'fldValue', field_name: 'Value', type: 2 }]);
      if (req.url.includes('/records/search?')) {
        const key = JSON.parse(req.body!).filter.conditions[0].value[0];
        const matches = rows.filter(r => r.fields.Key === key);
        return env({ items: matches, has_more: false, total: matches.length });
      }
      if (req.url.endsWith('/records') && req.method === 'POST') {
        const r = { record_id: 'rec1', fields: JSON.parse(req.body!).fields }; rows.push(r);
        return env({ record: r });
      }
      if (req.url.endsWith('/records/rec1')) {
        if (req.method === 'PUT') { expect(JSON.parse(req.body!).fields).not.toHaveProperty('Key'); rows[0].fields = { ...rows[0].fields, ...JSON.parse(req.body!).fields }; }
        return env({ record: rows[0] });
      }
    });
    const args = { key_field_id: 'fldKey', key_value: 'item', fields: { Value: 1 } };
    expect(await invoke(h, 'bitable_upsert_record', args)).toMatchObject({ ok: true, result: { data: { verified: true, action: 'create' } } });
    expect(await invoke(h, 'bitable_upsert_record', { ...args, fields: { Value: 2 } })).toMatchObject({ ok: true, result: { data: { verified: true, action: 'update' } } });
    expect(rows).toEqual([{ record_id: 'rec1', fields: { Key: 'item', Value: 2 } }]);
    expect(await invoke(h, 'bitable_upsert_record', { ...args, fields: { Key: 'other' } })).toMatchObject({ ok: false });
    rows.push({ record_id: 'rec2', fields: { Key: 'item', Value: 3 } });
    expect(await invoke(h, 'bitable_upsert_record', args)).toMatchObject({ ok: false, message: expect.stringContaining('冲突') });
    expect(h.requests.filter(req => req.url.endsWith('/records') && req.method === 'POST' || req.method === 'PUT')).toHaveLength(2);
  });
  it('v1 视图筛选和隐藏字段仅 PATCH 单一属性，忽略服务端生成的条件 ID 并独立回读', async () => {
    let property: Record<string, unknown> | undefined;
    const h = createHarness(req => {
      if (req.url.endsWith('/views/vew1')) {
        if (req.method === 'PATCH') property = { ...property, ...JSON.parse(req.body!).property };
        return env({ view: { view_id: 'vew1', view_name: '测试', view_type: 'grid', property: property && {
          ...property,
          filter_info: property.filter_info ? { ...(property.filter_info as object), conditions: (property.filter_info as any).conditions.map((x: object) => ({ ...x, condition_id: 'con1', field_type: 1 })) } : null,
        } } });
      }
      if (req.url.includes('/fields?')) return page([{ field_id: 'fldStatus', field_name: '状态', type: 1 }, { field_id: 'fldOther', field_name: '其他', type: 1 }]);
    });
    const f = { conjunction: 'and', conditions: [{ field_id: 'fldStatus', operator: 'is', value: '["进行中"]' }] };
    expect(await invoke(h, 'bitable_set_view_filter', { view_id: 'vew1', filter_info: f })).toMatchObject({ ok: true, result: { data: { verified: true, filter_info: f } } });
    expect(await invoke(h, 'bitable_set_view_hidden_fields', { view_id: 'vew1', hidden_fields: ['fldOther'] })).toMatchObject({ ok: true, result: { data: { verified: true, hidden_fields: ['fldOther'] } } });
    expect(h.requests.filter(req => req.method === 'PATCH').map(req => JSON.parse(req.body!))).toEqual([
      { property: { filter_info: f } }, { property: { hidden_fields: ['fldOther'] } },
    ]);
    expect(property?.filter_info).toEqual(f);
    expect(h.requests.filter(req => req.url.endsWith('/views/vew1')).map(r => r.method)).toEqual(['GET', 'PATCH', 'GET', 'GET', 'PATCH', 'GET']);
    const tools = await h.call('list_tools', { category: 'bitable' });
    expect(JSON.stringify(tools.result)).not.toMatch(/bitable_(get|set)_view_(sort|group|visible_fields)/);
    expect(h.requests.every(req => !req.url.includes('/base/v3/'))).toBe(true);
  });
  it('上传期间有其他新增附件时，在实际 PUT 前重新读取并保留它', async () => {
    let tokenList = ['original'];
    const h = createHarness(req => {
      if (req.url.includes('/fields?')) return page([field]);
      if (req.url.endsWith('/upload_all')) {
        tokenList.push('concurrent'); return env({ file_token: 'newFile' });
      }
      if (req.url.endsWith('/records/recTest')) {
        if (req.method === 'PUT') tokenList = JSON.parse(req.body!).fields['附件'].map((x: any) => x.file_token);
        return env({ record: { record_id: 'recTest', fields: { '附件': tokenList.map(file_token => ({ file_token })) } } });
      }
    });
    expect(await h.call('bitable_upload_attachment', { ...record, ...ticket })).toMatchObject({ ok: true, result: { data: { verified: true } } });
    expect(tokenList).toEqual(['original','concurrent','newFile']);
  });
  it('链接使用本插件生成的 base URL，冲突的 table_id 不发请求；选项只返回匹配项', async () => {
    const h = createHarness(req => {
      if (req.url.includes('/fields?')) return page([{ field_id: 'fldStatus', field_name: 'Status', type: 3, property: { options: [{ id: 'o1', name: 'Todo' }, { id: 'o2', name: 'Done' }, { id: 'o3', name: 'Other' }] } }]);
    });
    const url = 'https://feishu.cn/base/BaseToken?table=tblTest';
    expect(await invoke(h, 'bitable_search_field_options', { app_token: url, field_id: 'fldStatus', keyword: 'do' })).toMatchObject({ ok: true, result: { data: { options: [{ name: 'Todo' }, { name: 'Done' }] } } });
    const count = h.requests.length;
    expect(await invoke(h, 'bitable_get_field', { app_token: url, table_id: 'tblOther', field_id: 'fldStatus' })).toMatchObject({ ok: false });
    expect(h.requests).toHaveLength(count);
  });
  it('视图与数据表原生创建、改名、删除：先读，回读，拒绝重名', async () => {
    let views = [{ view_id: 'old', view_name: '默认', view_type: 'grid' }];
    let tables = [{ table_id: 'tblTest', name: '旧表' }];
    const h = createHarness(req => {
      if (req.url.includes('/tables?')) return page(tables);
      if (req.url.endsWith('/tables/tblTest') && req.method === 'PATCH') {
        tables[0].name = JSON.parse(req.body!).name; return env({});
      }
      if (req.url.includes('/views?')) return page(views);
      if (req.url.endsWith('/views') && req.method === 'POST') {
        const v = { view_id: 'new', ...JSON.parse(req.body!) }; views.push(v); return env({ view: v });
      }
      if (req.url.endsWith('/views/new')) {
        const v = views.find(x => x.view_id === 'new');
        if (req.method === 'PATCH') Object.assign(v!, JSON.parse(req.body!));
        if (req.method === 'DELETE') views = views.filter(x => x.view_id !== 'new');
        return env({ view: v });
      }
    });
    expect(await invoke(h, 'bitable_create_view', { view_name: '默认' })).toMatchObject({ ok: false });
    expect(await invoke(h, 'bitable_create_view', { view_name: '测试' })).toMatchObject({ ok: true, result: { data: { verified: true, view_id: 'new' } } });
    expect(await invoke(h, 'bitable_rename_view', { view_id: 'new', view_name: '测试2' })).toMatchObject({ ok: true, result: { data: { verified: true } } });
    expect(await invoke(h, 'bitable_delete_view', { view_id: 'new' })).toMatchObject({ ok: true, result: { data: { verified: true } } });
    expect(await invoke(h, 'bitable_rename_table', { name: '新表' })).toMatchObject({ ok: true, result: { data: { verified: true } } });
    expect(views).toEqual([{ view_id: 'old', view_name: '默认', view_type: 'grid' }]);
    expect(tables[0].name).toBe('新表');
  });

  it('唯一键更新后短暂读到旧值时只重试读回，不重复写入', async () => {
    let value = 1, stale = false;
    const h = createHarness(req => {
      if (req.url.includes('/fields?')) return page([{ field_id: 'fldKey', field_name: 'Key', type: 1 }, { field_id: 'fldValue', field_name: 'Value', type: 2 }]);
      if (req.url.includes('/records/search?')) return env({ items: [{ record_id: 'rec1', fields: { Key: 'item' } }], total: 1, has_more: false });
      if (req.url.endsWith('/records/rec1')) {
        if (req.method === 'PUT') { value = JSON.parse(req.body!).fields.Value; stale = true; return env({ record: { record_id: 'rec1' } }); }
        const readValue = stale ? 1 : value; stale = false;
        return env({ record: { record_id: 'rec1', fields: { Key: 'item', Value: String(readValue) } } });
      }
    });
    expect(await invoke(h, 'bitable_upsert_record', { key_field_id: 'fldKey', key_value: 'item', fields: { Value: 2 } })).toMatchObject({ ok: true, result: { data: { verified: true, observed_fields: { Key: 'item', Value: '2' } } } });
    expect(h.requests.filter(req => req.method === 'PUT')).toHaveLength(1);
    expect(h.requests.filter(req => req.url.endsWith('/records/rec1')&&req.method === 'GET')).toHaveLength(3);
  });

  it('唯一键写入多选字段按选项集合回读，不要求飞书保留提交顺序', async () => {
    let choices = ['A'];
    const h = createHarness(req => {
      if (req.url.includes('/fields?')) return page([
        { field_id: 'fldKey', field_name: 'Key', type: 1 },
        { field_id: 'fldChoices', field_name: 'Choices', type: 4, property: { options: [{ name: 'A' }, { name: 'B' }] } },
      ]);
      if (req.url.includes('/records/search?')) return env({ items: [{ record_id: 'rec1', fields: { Key: 'item' } }], total: 1, has_more: false });
      if (req.url.endsWith('/records/rec1')) {
        if (req.method === 'PUT') {
          expect(JSON.parse(req.body!).fields).toEqual({ Choices: ['A', 'B'] });
          choices = ['B', 'A']; // Feishu may return the same selected options in a different order.
        }
        return env({ record: { record_id: 'rec1', fields: { Key: 'item', Choices: choices } } });
      }
    });
    expect(await invoke(h, 'bitable_upsert_record', { key_field_id: 'fldKey', key_value: 'item', fields: { Choices: ['A', 'B'] } }))
      .toMatchObject({ ok: true, result: { data: { verified: true, observed_fields: { Choices: ['B', 'A'] } } } });
    expect(h.requests.filter(req => req.method === 'PUT')).toHaveLength(1);
    expect(new Script("btExtraCellEqual(['B','A'], ['A','B'])").runInContext(h.context)).toBe(false);
    expect(new Script("btExtraCellEqual(['B'], ['A','B'], 4)").runInContext(h.context)).toBe(false);
  });

});

describe('飞书限流退避与只读逐条补水并发', () => {
  const BASE = Date.UTC(2026, 11, 8, 0, 0, 0);
  const env = (data: unknown) => ({
    ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 0, msg: 'ok', data }),
  });
  const limited = (headers: Record<string, string> = {}) => ({
    ok: true, status: 429, headers, body: JSON.stringify({ code: 99991400, msg: 'request trigger frequency limit' }),
  });
  const later = <T>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
  const messageId = (url: string) => new URL(url).pathname.match(/^\/open-apis\/im\/v1\/messages\/([^/]+)$/)?.[1];
  const dataOf = (result: SentMessage) => (result.result as { data: Record<string, any> }).data;
  const textMessage = (id: string, sender: string, mentions?: unknown[]) => ({
    message_id: id, msg_type: 'text', body: { content: JSON.stringify({ text: id }) },
    sender: { id: sender, id_type: 'open_id' }, ...(mentions ? { mentions } : {}),
  });
  async function settle<T>(pending: Promise<T>) {
    await vi.runAllTimersAsync();
    return pending;
  }

  it('im_search_messages 补水 5 路有界并发,乱序返回时结果与逐条串行一致', async () => {
    const ids = Array.from({ length: 12 }, (_, i) => 'om_' + i);
    const subs = [
      { ...textMessage('om_c1', 'ou_sub'), upper_message_id: 'om_3' },
      { ...textMessage('om_c2', 'ou_s0'), upper_message_id: 'om_3' },
    ];
    const reply = (i: number) => {
      if (i === 3) return env({ items: [{ ...textMessage('om_3', 'ou_s0'), msg_type: 'merge_forward' }, ...subs] });
      if (i === 5) return { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 230002, msg: 'no p2p message permission' }) };
      if (i === 7) return env({ items: [] });
      return env({ items: [textMessage('om_' + i, 'ou_s' + (i % 3))] });
    };
    let inFlight = 0;
    let peak = 0;
    const h = createHarness((req) => {
      const url = new URL(req.url);
      if (url.pathname === '/open-apis/search/v2/message') return env({ items: ids, has_more: false });
      const id = messageId(req.url);
      if (id) {
        inFlight++;
        peak = Math.max(peak, inFlight);
        const i = Number(id.slice(3));
        // 后发的先回:同一批在途请求逆序完成。
        return later((ids.length - i) * 2, reply(i)).finally(() => { inFlight--; });
      }
      if (url.pathname === '/open-apis/contact/v3/users/batch') {
        return env({ items: [
          { open_id: 'ou_s0', name: '甲' }, { open_id: 'ou_s1', name: '乙' },
          { open_id: 'ou_s2', name: '丙' }, { open_id: 'ou_sub', name: '丁' },
        ] });
      }
      return undefined;
    });

    const result = await h.call('call_tool', { name: 'im_search_messages', args: { query: '发布' } });
    expect(result.ok).toBe(true);
    expect(peak).toBe(5);
    expect(h.requests.map((req) => messageId(req.url)).filter(Boolean)).toEqual(ids);

    const names: Record<string, string> = { ou_s0: '甲', ou_s1: '乙', ou_s2: '丙', ou_sub: '丁' };
    const stamped = (m: { sender: { id: string } }) => ({ ...m, sender: { ...m.sender, sender_name: names[m.sender.id] } });
    const data = dataOf(result);
    expect(data.count).toBe(12);
    expect(data.messages).toEqual(ids.map((id, i) => {
      if (i === 3) {
        return {
          ...stamped({ ...textMessage('om_3', 'ou_s0'), msg_type: 'merge_forward' }),
          sub_messages: subs.map(stamped), sub_message_count: 2, sub_messages_source: 'forward_snapshot',
        };
      }
      if (i === 5) return { message_id: id, fetch_error: expect.stringContaining('no p2p message permission') };
      if (i === 7) return { message_id: id };
      return stamped(textMessage(id, 'ou_s' + (i % 3)));
    }));
    const usersBatch = h.requests.filter((req) => req.url.includes('/contact/v3/users/batch'));
    expect(usersBatch).toHaveLength(1);
    expect(new URL(usersBatch[0].url).searchParams.getAll('user_ids')).toEqual(['ou_s0', 'ou_s1', 'ou_s2', 'ou_sub']);
  });

  it('im_search_messages at_me 并发补水乱序返回时,命中、排除与无法验证项保持命中顺序', async () => {
    const self = { id: 'ou_self', id_type: 'open_id', key: '@_user_1', name: '连接账号甲' };
    const all = { id: 'all', id_type: 'open_id', key: '@_all', name: '所有人' };
    const ids = ['om_a0', 'om_a1', 'om_a2', 'om_a3', 'om_a4', 'om_a5', 'om_a6', 'om_a7'];
    const reply: Record<string, unknown> = {
      om_a0: env({ items: [textMessage('om_a0', 'ou_s0', [all])] }),
      om_a1: env({ items: [textMessage('om_a1', 'ou_s0', [all, self])] }),
      om_a2: { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 230002, msg: 'no p2p message permission' }) },
      om_a3: env({ items: [] }),
      om_a4: env({ items: [textMessage('om_a4', 'ou_s1', [self])] }),
      om_a5: env({ items: [textMessage('om_a5', 'ou_s1', [all])] }),
      om_a6: { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 230110, msg: 'message deleted' }) },
      om_a7: env({ items: [textMessage('om_a7', 'ou_s0', [self])] }),
    };
    let inFlight = 0;
    let peak = 0;
    const h = createHarness((req) => {
      if (req.url.endsWith('/open-apis/authen/v1/user_info')) return env({ name: '连接账号甲', open_id: 'ou_self' });
      if (req.url.includes('/open-apis/search/v2/message')) return env({ items: ids, has_more: false });
      const id = messageId(req.url);
      if (id) {
        inFlight++;
        peak = Math.max(peak, inFlight);
        return later((ids.length - ids.indexOf(id)) * 2, reply[id]).finally(() => { inFlight--; });
      }
      if (req.url.includes('/contact/v3/users/batch')) return env({ items: [] });
      return undefined;
    });
    const result = await h.call('call_tool', { name: 'im_search_messages', args: { query: '公告', at_me: true } });
    expect(result.ok).toBe(true);
    expect(peak).toBe(5);
    const data = dataOf(result);
    expect(data.messages.map((m: { message_id: string }) => m.message_id)).toEqual(['om_a1', 'om_a4', 'om_a7']);
    expect(data.count).toBe(3);
    expect(data.excluded_at_all_only).toBe(2);
    expect(data.unverified).toEqual([
      { message_id: 'om_a2', fetch_error: expect.stringContaining('no p2p message permission') },
      { message_id: 'om_a3', fetch_error: 'empty response items' },
      { message_id: 'om_a6', fetch_error: expect.stringContaining('message deleted') },
    ]);
  });

  it('量化:模拟 600ms 往返时 20 条命中补水由 13.2s 降到 3.6s,请求数不变', async () => {
    vi.useFakeTimers({ now: BASE });
    try {
      const ids = Array.from({ length: 20 }, (_, i) => 'om_' + i);
      let inFlight = 0;
      let peak = 0;
      const h = createHarness((req) => {
        const url = new URL(req.url);
        const id = messageId(req.url);
        let res;
        if (url.pathname === '/open-apis/search/v2/message') res = env({ items: ids, has_more: false });
        else if (id) res = env({ items: [textMessage(id, 'ou_s0')] });
        else if (url.pathname === '/open-apis/contact/v3/users/batch') res = env({ items: [{ open_id: 'ou_s0', name: '甲' }] });
        else return undefined;
        inFlight++;
        peak = Math.max(peak, inFlight);
        return later(600, res).finally(() => { inFlight--; });
      });
      const started = Date.now();
      const result = await settle(h.call('call_tool', { name: 'im_search_messages', args: { query: 'RTT' } }));
      const elapsed = Date.now() - started;
      expect(result.ok).toBe(true);
      expect(dataOf(result).messages.map((m: { message_id: string }) => m.message_id)).toEqual(ids);
      // 1 次搜索 + 20 次单条读取 + 1 次姓名批量解析,与串行完全相同,不放大请求量。
      expect(h.requests).toHaveLength(22);
      expect(peak).toBe(5);
      // 串行基线 22 × 600ms = 13200ms;5 路并发 600 + 4 × 600 + 600 = 3600ms。
      expect(elapsed).toBe(3600);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['x-ogw-ratelimit-reset 秒数', { 'x-ogw-ratelimit-reset': '2' }, 2000],
    ['响应头名大小写不敏感', { 'X-Ogw-Ratelimit-Reset': '3' }, 3000],
    ['Retry-After 秒数', { 'retry-after': '4' }, 4000],
    ['Retry-After HTTP 日期', { 'Retry-After': new Date(BASE + 3000).toUTCString() }, 3000],
    ['两个响应头都在时取较大者', { 'x-ogw-ratelimit-reset': '1', 'retry-after': '2' }, 2000],
    ['重置秒数为 0 时保底退避', { 'x-ogw-ratelimit-reset': '0' }, 500],
    ['非法值回落指数退避', { 'x-ogw-ratelimit-reset': 'soon', 'retry-after': '-1' }, 500],
    ['没有响应头时指数退避', {}, 500],
  ])('api 限流按 %s 等待后重试', async (_label, headers, waitMs) => {
    vi.useFakeTimers({ now: BASE });
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      const times: number[] = [];
      const h = createHarness((req) => {
        if (!req.url.includes('/search/v2/message')) return undefined;
        times.push(Date.now());
        return times.length === 1 ? limited(headers) : env({ items: ['om_1'], has_more: false });
      });
      const result = await settle(h.call('call_tool', { name: 'im_search_messages', args: { query: 'q', hydrate: false } }));
      expect(result.ok).toBe(true);
      expect(times).toHaveLength(2);
      expect(times[1] - times[0]).toBe(waitMs);
    } finally {
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it('api 限流等待叠加有界随机抖动,连续限流按指数退避', async () => {
    vi.useFakeTimers({ now: BASE });
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.999);
    try {
      const times: number[] = [];
      const h = createHarness((req) => {
        if (!req.url.includes('/search/v2/message')) return undefined;
        times.push(Date.now());
        if (times.length === 1) return limited({ 'x-ogw-ratelimit-reset': '2' });
        if (times.length === 2) return limited();
        return env({ items: [], has_more: false });
      });
      const result = await settle(h.call('call_tool', { name: 'im_search_messages', args: { query: 'q', hydrate: false } }));
      expect(result.ok).toBe(true);
      expect(times).toHaveLength(3);
      const [first, second] = [times[1] - times[0], times[2] - times[1]];
      expect(first).toBeGreaterThan(2000);
      expect(first).toBeLessThan(3000);
      expect(second).toBeGreaterThan(1500);
      expect(second).toBeLessThan(1500 + 750);
    } finally {
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it('连续限流共用一次 api 调用的 5 秒等待预算,第二次限流仍延长共享窗口', async () => {
    vi.useFakeTimers({ now: BASE });
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      const times: number[] = [];
      const h = createHarness((req) => {
        if (!req.url.includes('/search/v2/message')) return undefined;
        times.push(Date.now() - BASE);
        return times.length <= 2 ? limited({ 'Retry-After': '4' }) : env({ items: [], has_more: false });
      });
      const search = { name: 'im_search_messages', args: { query: 'q', hydrate: false } };
      const result = await settle(h.call('call_tool', search));
      expect(result).toMatchObject({ ok: false, message: expect.stringContaining('4 秒后重试') });
      expect(Date.now() - BASE).toBe(4000);
      expect(times).toEqual([0, 4000]);

      expect(await settle(h.call('call_tool', search))).toMatchObject({ ok: true });
      expect(times).toEqual([0, 4000, 8000]);
    } finally {
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it('连续限流超出等待预算时按其他请求延长后的共享窗口提示重试', async () => {
    vi.useFakeTimers({ now: BASE });
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      const sends: Array<[string, number]> = [];
      const shortLimit = limited({ 'Retry-After': '4' });
      const h = createHarness((req) => {
        if (req.url.includes('/search/v2/message')) return env({ items: ['om_a', 'om_b'], has_more: false });
        const id = messageId(req.url);
        if (!id) return undefined;
        sends.push([id, Date.now() - BASE]);
        if (id === 'om_b') return later(4001, limited({ 'Retry-After': '60' }));
        return sends.length === 1 ? shortLimit : later(2, shortLimit);
      });
      const result = await settle(h.call('call_tool', { name: 'im_search_messages', args: { query: 'q' } }));
      expect(result.ok).toBe(true);
      expect(sends).toEqual([['om_a', 0], ['om_b', 0], ['om_a', 4000]]);
      expect(Date.now() - BASE).toBe(4002);
      expect(dataOf(result).messages).toMatchObject([
        { message_id: 'om_a', fetch_error: expect.stringContaining('60 秒后重试') },
        { message_id: 'om_b', fetch_error: expect.stringContaining('60 秒后重试') },
      ]);
    } finally {
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it('忙闲查询收到空正文的 HTTP 429 时保留响应不完整错误并登记共享窗口', async () => {
    vi.useFakeTimers({ now: BASE });
    try {
      const h = createHarness((req) => {
        if (!req.url.includes('/calendar/v4/freebusy/list')) return undefined;
        if (h.requests.length === 1) return { ...limited({ 'Retry-After': '10' }), body: '' };
        return env({ freebusy_list: [] });
      });
      const window = { start_time: '2026-12-07 14:00', end_time: '2026-12-07 15:00' };
      const person = await h.call('call_tool', { name: 'calendar_freebusy', args: { ...window, user_ids: ['ou_a'] } });
      expect(dataOf(person).people).toMatchObject([{ status: 'unknown', error: 'Incomplete Feishu response' }]);

      const room = { name: 'calendar_room_freebusy', args: { ...window, room_ids: ['omm_a'] } };
      expect(dataOf(await settle(h.call('call_tool', room))).rooms)
        .toMatchObject([{ status: 'unknown', error: expect.stringContaining('10 秒后重试') }]);
      expect(h.requests).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(10_000);
      expect(dataOf(await h.call('call_tool', room)).rooms).toMatchObject([{ status: 'free' }]);
      expect(h.requests).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('限流窗口超过单次等待上限时不提前重试,同接口共享暂停窗口且封顶 60 秒', async () => {
    vi.useFakeTimers({ now: BASE });
    try {
      let limitedNow = true;
      const h = createHarness((req) => {
        if (!req.url.includes('/search/v2/message')) return undefined;
        return limitedNow ? limited({ 'x-ogw-ratelimit-reset': '99999999999999999999' }) : env({ items: [], has_more: false });
      });
      const search = { name: 'im_search_messages', args: { query: 'q', hydrate: false } };
      const first = await settle(h.call('call_tool', search));
      expect(first.ok).toBe(false);
      expect(String(first.message)).toContain('飞书接口限流,请约 60 秒后重试');
      expect(h.requests).toHaveLength(1);

      limitedNow = false;
      await vi.advanceTimersByTimeAsync(30_000);
      const paused = await settle(h.call('call_tool', search));
      expect(paused.ok).toBe(false);
      expect(String(paused.message)).toContain('飞书接口限流,请约 30 秒后重试');
      expect(h.requests).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(30_000);
      const resumed = await settle(h.call('call_tool', search));
      expect(resumed.ok).toBe(true);
      expect(h.requests).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('超大重置秒数饱和到暂停封顶,不会吞掉另一个有效提示而回落 500ms', async () => {
    vi.useFakeTimers({ now: BASE });
    try {
      for (const headers of [
        { 'x-ogw-ratelimit-reset': '9'.repeat(400), 'retry-after': '10' },
        { 'x-ogw-ratelimit-reset': '9'.repeat(400) },
      ]) {
        const h = createHarness((req) => (req.url.includes('/search/v2/message') ? limited(headers) : undefined));
        const result = await settle(h.call('call_tool', { name: 'im_search_messages', args: { query: 'q', hydrate: false } }));
        expect(result.ok).toBe(false);
        expect(String(result.message)).toContain('飞书接口限流,请约 60 秒后重试');
        expect(h.requests).toHaveLength(1);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('等待中的请求醒来后复查共享窗口:被其它请求延长到超出预算时不在窗口内发送', async () => {
    vi.useFakeTimers({ now: BASE });
    try {
      const ids = Array.from({ length: 10 }, (_, i) => 'om_' + i);
      const sends: Array<{ id: string; at: number }> = [];
      const h = createHarness((req) => {
        const url = new URL(req.url);
        if (url.pathname === '/open-apis/search/v2/message') return env({ items: ids, has_more: false });
        const id = messageId(req.url);
        if (id) {
          sends.push({ id, at: Date.now() });
          // om_0 在 100ms 被限流 1 秒;om_1 在 600ms 被限流 10 秒,把同接口窗口延长到 10.6 秒。
          if (id === 'om_0') return later(100, limited({ 'x-ogw-ratelimit-reset': '1' }));
          if (id === 'om_1') return later(600, limited({ 'x-ogw-ratelimit-reset': '10' }));
          return later(100, env({ items: [textMessage(id, 'ou_s0')] }));
        }
        if (url.pathname === '/open-apis/contact/v3/users/batch') return env({ items: [] });
        return undefined;
      });
      const result = await settle(h.call('call_tool', { name: 'im_search_messages', args: { query: 'extend' } }));
      expect(result.ok).toBe(true);
      // 只有首批 5 路发出;窗口内醒来的等待者复查后放弃,不再发送。
      expect(sends).toEqual(['om_0', 'om_1', 'om_2', 'om_3', 'om_4'].map((id) => ({ id, at: BASE })));
      const messages = dataOf(result).messages as Array<{ message_id: string; fetch_error?: string }>;
      expect(messages.map((m) => m.message_id)).toEqual(ids);
      for (const m of messages) {
        if (['om_2', 'om_3', 'om_4'].includes(m.message_id)) expect(m.fetch_error).toBeUndefined();
        else expect(m.fetch_error).toContain('飞书接口限流');
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('暂停表登记时清理过期项并保持容量上限', () => {
    const h = createHarness();
    const run = (code: string) => new Script(code).runInContext(h.context);
    run('for (var i = 0; i < 200; i++) rateLimitPause("old" + i, 1000, 0)');
    expect(run('Object.keys(rateLimitPauseUntil).length')).toBe(200);
    run('for (var i = 0; i < 100; i++) rateLimitPause("new" + i, 5000 + i, 2000)');
    expect(run('Object.keys(rateLimitPauseUntil).filter(function (k) { return k.indexOf("old") === 0; }).length')).toBe(0);
    run('for (var i = 0; i < 300; i++) rateLimitPause("more" + i, 9000 + i, 2000)');
    expect(run('Object.keys(rateLimitPauseUntil).length')).toBe(256);
    // 超出容量时淘汰最早到期的,保留最晚到期的。
    expect(run('rateLimitPauseUntil["new0"]')).toBeUndefined();
    expect(run('rateLimitPauseUntil["more299"]')).toBe(9299);
    // 只延长不缩短。
    run('rateLimitPause("more299", 1, 2000)');
    expect(run('rateLimitPauseUntil["more299"]')).toBe(9299);
  });

  it('共享暂停窗口只作用于同账号、同方法、同接口', async () => {
    const h = createHarness();
    const key = (method: string, url: string, account?: string) =>
      new Script('rateLimitRouteKey(' + JSON.stringify(method) + ',' + JSON.stringify(url) + ',' + JSON.stringify(account ?? null) + ')')
        .runInContext(h.context);
    const getOne = key('GET', 'https://open.feishu.cn/open-apis/im/v1/messages/om_dc13264520392913993dd051dba21dcf?card_msg_content_type=user_card_content');
    expect(getOne).toBe(key('GET', 'https://open.feishu.cn/open-apis/im/v1/messages/om_x9?x=1'));
    expect(getOne).toBe(key('GET', 'https://open.feishu.cn/open-apis/im/v1/messages/om_abcdef'));
    expect(key('GET', 'https://open.feishu.cn/open-apis/im/v1/threads/omt_abc'))
      .toBe(key('GET', 'https://open.feishu.cn/open-apis/im/v1/threads/omt_1f2e'));
    expect(getOne).not.toBe(key('GET', 'https://open.feishu.cn/open-apis/im/v1/messages?container_id_type=chat'));
    expect(getOne).not.toBe(key('POST', 'https://open.feishu.cn/open-apis/im/v1/messages/om_x9'));
    expect(getOne).not.toBe(key('GET', 'https://open.feishu.cn/open-apis/im/v1/messages/om_x9', 'acct-b'));
    expect(key('GET', 'https://open.feishu.cn/open-apis/docx/v1/documents/DoxcnAbc/blocks/DoxcnDef/children'))
      .toBe(key('GET', 'https://open.feishu.cn/open-apis/docx/v1/documents/Xyz1/blocks/Blk2/children'));
  });

  it('并发补水中一路被限流时,同接口其它 worker 等共享窗口恢复后错峰再发,不惊群', async () => {
    vi.useFakeTimers({ now: BASE });
    const jitter = [0.1, 0.3, 0.5, 0.7, 0.9, 0.2, 0.4, 0.6];
    let draw = 0;
    const random = vi.spyOn(Math, 'random').mockImplementation(() => jitter[draw++ % jitter.length]);
    try {
      const ids = Array.from({ length: 10 }, (_, i) => 'om_' + i);
      const sends: Array<{ id: string; at: number }> = [];
      let limitedAt = 0;
      const h = createHarness((req) => {
        const url = new URL(req.url);
        if (url.pathname === '/open-apis/search/v2/message') return env({ items: ids, has_more: false });
        const id = messageId(req.url);
        if (id) {
          sends.push({ id, at: Date.now() });
          if (id === 'om_0' && !limitedAt) {
            limitedAt = -1;
            return later(100, limited({ 'x-ogw-ratelimit-reset': '1' })).then((res) => { limitedAt = Date.now(); return res; });
          }
          return later(100, env({ items: [textMessage(id, 'ou_s0')] }));
        }
        if (url.pathname === '/open-apis/contact/v3/users/batch') return env({ items: [] });
        return undefined;
      });
      const result = await settle(h.call('call_tool', { name: 'im_search_messages', args: { query: 'herd' } }));
      expect(result.ok).toBe(true);
      expect(dataOf(result).messages.map((m: { message_id: string }) => m.message_id)).toEqual(ids);
      expect(limitedAt).toBe(BASE + 100);
      // 限流后 1 秒窗口内,同接口没有任何新的读取请求发出(包括被限流那条的重试)。
      expect(sends.filter((s) => s.at > limitedAt && s.at < limitedAt + 1000)).toEqual([]);
      const resumed = sends.filter((s) => s.at >= limitedAt + 1000);
      expect(resumed.map((s) => s.id).sort()).toEqual(['om_0', 'om_5', 'om_6', 'om_7', 'om_8', 'om_9']);
      // 窗口内等待的 5 路(被限流那条的重试 + 4 个兄弟 worker)按抖动错开,不在窗口结束的同一时刻齐发。
      const waited = resumed.filter((s) => s.id !== 'om_9');
      expect(new Set(waited.map((s) => s.at)).size).toBe(waited.length);
      expect(Math.max(...waited.map((s) => s.at))).toBeLessThan(limitedAt + 1000 + 500);
      expect(sends).toHaveLength(11);
    } finally {
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it('calendar_freebusy / calendar_room_freebusy 逐项忙闲有界并发,结果按输入顺序归并', async () => {
    let inFlight = 0;
    let peak = 0;
    const users = Array.from({ length: 8 }, (_, i) => 'ou_u' + i);
    const rooms = Array.from({ length: 8 }, (_, i) => 'omm_r' + i);
    const h = createHarness((req) => {
      if (!req.url.includes('/calendar/v4/freebusy/list')) return undefined;
      const body = JSON.parse(req.body!);
      const i = Number(String(body.user_id || body.room_id).replace(/\D/g, ''));
      inFlight++;
      peak = Math.max(peak, inFlight);
      const res = i % 3 === 2
        ? { ok: true, status: 200, headers: {}, body: JSON.stringify({ code: 195100, msg: 'user is dismiss' }) }
        : env({ freebusy_list: [] });
      return later((8 - i) * 2, res).finally(() => { inFlight--; });
    });
    const window = { start_time: '2026-12-07 14:00', end_time: '2026-12-07 15:00' };
    const people = await h.call('call_tool', { name: 'calendar_freebusy', args: { ...window, user_ids: users } });
    expect(people.ok).toBe(true);
    expect(peak).toBe(5);
    expect(dataOf(people).people.map((p: { user_id: string; status: string }) => [p.user_id, p.status]))
      .toEqual(users.map((id, i) => [id, i % 3 === 2 ? 'unknown' : 'free']));

    peak = 0;
    const roomResult = await h.call('call_tool', { name: 'calendar_room_freebusy', args: { ...window, room_ids: rooms } });
    expect(roomResult.ok).toBe(true);
    expect(peak).toBe(5);
    const roomData = dataOf(roomResult);
    expect(roomData.rooms.map((r: { room_id: string; status: string }) => [r.room_id, r.status]))
      .toEqual(rooms.map((id, i) => [id, i % 3 === 2 ? 'unknown' : 'free']));
    expect(roomData.available_rooms).toEqual(rooms.filter((_, i) => i % 3 !== 2));
  });
});

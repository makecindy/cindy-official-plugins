import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const pluginDir = path.join(root, 'slack');
const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'ghost.json'), 'utf8'));
const mainSource = fs.readFileSync(path.join(pluginDir, 'main.js'), 'utf8');
const settingsHtml = fs.readFileSync(path.join(pluginDir, 'settings.html'), 'utf8');
const settingsJs = fs.readFileSync(path.join(pluginDir, 'settings.js'), 'utf8');

function createHarness({ accounts = [], onCindyFetch, onLocalFetch } = {}) {
  const localCalls = [];
  const cindyCalls = [];
  const sentMessages = [];
  const bcMessages = [];
  let hostHandler = null;
  let bcInstance = null;

  class MockBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.onmessage = null;
      bcInstance = this;
    }
    postMessage(data) {
      bcMessages.push(data);
    }
  }

  const sandbox = {
    URL,
    URLSearchParams,
    Map,
    Set,
    Promise,
    JSON,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Math,
    Error,
    RegExp,
    console,
    BroadcastChannel: MockBroadcastChannel,
    module: { exports: {} },
    exports: {},
    fetch: async (url, init) => {
      localCalls.push({ url, init });
      if (onLocalFetch) return onLocalFetch(url, init);
      if (url === '/oauth') {
        return {
          ok: true,
          status: 200,
          json: async () => [{ key: 'slack_account', clientConfigured: true, accounts }],
        };
      }
      return { ok: true, status: 204, json: async () => ({}) };
    },
    cindy: {
      fetch: async (req) => {
        cindyCalls.push(req);
        if (onCindyFetch) return onCindyFetch(req);
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ ok: true }) };
      },
      send: (msg) => {
        sentMessages.push(msg);
      },
      onHostMessage: (fn) => {
        hostHandler = fn;
      },
    },
  };
  sandbox.exports = sandbox.module.exports;
  vm.runInNewContext(mainSource, sandbox, { filename: 'slack/main.js' });
  return {
    exports: sandbox.module.exports,
    localCalls,
    cindyCalls,
    sentMessages,
    bcMessages,
    getBroadcastChannel: () => bcInstance,
    callTool: async (tool, args = {}, callId = 'call-1') => {
      assert.ok(hostHandler, 'cindy.onHostMessage must be registered');
      const before = sentMessages.length;
      await hostHandler({ type: 'tool-call', tool, args, callId });
      assert.equal(sentMessages.length, before + 1);
      return sentMessages[sentMessages.length - 1];
    },
  };
}

const SINGLE_ACCOUNT = [
  { id: 'acc-1', label: 'Acme Corp · @alex', status: 'connected', isDefault: true, scopeStale: false },
];

const TWO_ACCOUNTS = [
  { id: 'acc-1', label: 'Acme Corp · @alex', status: 'connected', isDefault: true, scopeStale: false },
  { id: 'acc-2', label: 'Side Team · @alex', status: 'connected', isDefault: false, scopeStale: false },
];

test('slack manifest declares minimal broker-backed OAuth v2 user_scope configuration', () => {
  assert.equal(manifest.schemaVersion, 3);
  assert.equal(manifest.id, 'slack');
  assert.equal(manifest.command, 'slack');
  assert.equal(manifest.minCindyVersion, '0.1.175');
  assert.equal(manifest.fs, undefined);
  assert.deepEqual(manifest.network.hosts, ['slack.com', 'files.slack.com']);
  assert.equal(manifest.network.secrets.length, 1);
  const secret = manifest.network.secrets[0];
  assert.equal(secret.key, 'slack_account');
  assert.equal(secret.source, 'oauth');
  assert.equal(secret.oauth.tokenBroker, 'slack');
  assert.equal(secret.oauth.redirectPort, 53689);
  assert.equal(secret.oauth.pkce, false);
  assert.equal(secret.oauth.scopeDelimiter, ',');
  assert.equal(secret.oauth.scopeParam, 'user_scope');
  assert.ok(secret.oauth.scopes.includes('im:write'));
  assert.ok(secret.oauth.scopes.includes('mpim:write'));
  assert.deepEqual(secret.oauth.brokerBounce, { path: '/slack/bounce', callbackPath: '/callback' });
  assert.deepEqual(secret.oauth.identity, {
    url: 'https://slack.com/api/auth.test',
    labelPath: 'team_id',
    displayTemplate: '{team} · @{user}',
  });
  assert.deepEqual(manifest.setup, { requires: [{ anyOf: ['secret:slack_account'] }] });
});

test('settings page follows CSP, tokenBroker and localization boundaries', () => {
  assert.doesNotMatch(settingsHtml, /<script(?![^>]*\bsrc=)/i, 'no inline script');
  assert.doesNotMatch(settingsJs, /\/client\b/, 'tokenBroker settings must not draw client credential form');
  assert.doesNotMatch(settingsJs, /Math\.random/, 'must use Web Crypto instead of Math.random');
  assert.match(settingsJs, /crypto\.getRandomValues/);
});

test('parseSlackUrl and assertSlackFileUrl validate hosts and convert message timestamps', () => {
  const { exports } = createHarness();
  const threadUrl = exports.parseSlackUrl(
    'https://acme.slack.com/archives/C0BMM5RQGBV/p1796977927084499?thread_ts=1796977538.562869&cid=C0BMM5RQGBV',
  );
  assert.equal(threadUrl.ok, true);
  assert.equal(threadUrl.workspaceSubdomain, 'acme');
  assert.equal(threadUrl.channelId, 'C0BMM5RQGBV');
  assert.equal(threadUrl.messageTs, '1796977927.084499');
  assert.equal(threadUrl.threadTs, '1796977538.562869');

  const clientUrl = exports.parseSlackUrl(
    'https://app.slack.com/client/T01234567/C01234567/thread/C01234567-1700000000.000100',
  );
  assert.equal(clientUrl.ok, true);
  assert.equal(clientUrl.channelId, 'C01234567');
  assert.equal(clientUrl.threadTs, '1700000000.000100');

  assert.equal(exports.parseSlackUrl('http://acme.slack.com/archives/C01234567').ok, false);
  assert.equal(exports.parseSlackUrl('https://evil-slack.com/archives/C01234567').ok, false);
  assert.equal(exports.assertSlackFileUrl('https://files.slack.com/files-pri/T1-F1/pic.png').ok, true);
  assert.equal(exports.assertSlackFileUrl('https://evil.example.test/pic.png').ok, false);
});

test('slack_accounts lists workspaces and verifies live auth.test when requested', async () => {
  const h = createHarness({
    accounts: TWO_ACCOUNTS,
    onCindyFetch: async (req) => {
      if (req.url.startsWith('https://slack.com/api/auth.test')) {
        return {
          ok: true,
          status: 200,
          headers: {},
          body: JSON.stringify({
            ok: true,
            team: req.authAccount === 'acc-1' ? 'Acme Corp' : 'Side Team',
            team_id: req.authAccount === 'acc-1' ? 'T111' : 'T222',
            user: 'alex',
            user_id: 'U111',
            url: 'https://acme.slack.com/',
          }),
        };
      }
      throw new Error('unexpected url: ' + req.url);
    },
  });

  const listed = await h.callTool('slack_accounts', {});
  assert.equal(listed.ok, true);
  assert.equal(listed.result.count, 2);
  assert.equal(h.cindyCalls.length, 0);

  const verified = await h.callTool('slack_accounts', { verify: true, account: 'acc-2' });
  assert.equal(verified.ok, true);
  assert.equal(verified.result.accounts[0].live, true);
  assert.equal(verified.result.accounts[0].team, 'Side Team');
  assert.equal(h.cindyCalls[0].authAccount, 'acc-2');
});

test('slack_open_url fetches channel, thread replies, target message and resolves users with cache', async () => {
  let userInfoCalls = 0;
  const h = createHarness({
    accounts: SINGLE_ACCOUNT,
    onCindyFetch: async (req) => {
      const url = new URL(req.url);
      if (url.pathname === '/api/conversations.info') {
        return {
          ok: true,
          status: 200,
          headers: {},
          body: JSON.stringify({ ok: true, channel: { id: 'C0BMM5RQGBV', name: 'eng-ops', is_channel: true } }),
        };
      }
      if (url.pathname === '/api/conversations.replies') {
        assert.equal(url.searchParams.get('ts'), '1796977538.562869');
        return {
          ok: true,
          status: 200,
          headers: {},
          body: JSON.stringify({
            ok: true,
            messages: [
              { ts: '1796977538.562869', thread_ts: '1796977538.562869', user: 'U01AAAAAA', text: 'Root post' },
              { ts: '1796977927.084499', thread_ts: '1796977538.562869', user: 'U01AAAAAA', text: 'Target reply' },
            ],
            has_more: false,
          }),
        };
      }
      if (url.pathname === '/api/users.info') {
        userInfoCalls += 1;
        return {
          ok: true,
          status: 200,
          headers: {},
          body: JSON.stringify({
            ok: true,
            user: { id: 'U01AAAAAA', name: 'alex', profile: { display_name: 'Alex Chen', real_name: 'Alex Chen' } },
          }),
        };
      }
      throw new Error('unexpected url: ' + req.url);
    },
  });

  const res = await h.callTool('slack_open_url', {
    url: 'https://acme.slack.com/archives/C0BMM5RQGBV/p1796977927084499?thread_ts=1796977538.562869&cid=C0BMM5RQGBV',
  });
  assert.equal(res.ok, true);
  assert.equal(res.result.channel.name, 'eng-ops');
  assert.equal(res.result.message.text, 'Target reply');
  assert.equal(res.result.message.user_name, 'Alex Chen');
  assert.equal(res.result.messages.length, 2);
  assert.equal(userInfoCalls, 1);
});

test('slack_files supports view_image via media deposit and download via save_dir, rejecting off-host URLs', async () => {
  const h = createHarness({
    accounts: SINGLE_ACCOUNT,
    onCindyFetch: async (req) => {
      if (req.url.startsWith('https://slack.com/api/files.info')) {
        return {
          ok: true,
          status: 200,
          headers: {},
          body: JSON.stringify({
            ok: true,
            file: {
              id: 'F01234567',
              name: 'diagram.png',
              title: 'Architecture Diagram',
              mimetype: 'image/png',
              url_private_download: 'https://files.slack.com/files-pri/T1-F01234567/download/diagram.png',
            },
          }),
        };
      }
      if (req.as === 'media') {
        assert.equal(req.url, 'https://files.slack.com/files-pri/T1-F01234567/download/diagram.png');
        return {
          ok: true,
          status: 200,
          headers: {},
          media: { url: 'cindy-media://blobs/abc123.png', hash: 'abc123', ext: 'png', bytes: 4200 },
        };
      }
      if (req.as === 'file') {
        assert.equal(req.saveTo.token, 'save-tok-1');
        assert.equal(req.saveTo.filename, 'diagram.png');
        return {
          ok: true,
          status: 200,
          headers: {},
          file: { file_name: 'diagram.png', bytes: 4200, mime_type: 'image/png' },
        };
      }
      throw new Error('unexpected req: ' + JSON.stringify(req));
    },
  });

  const img = await h.callTool('slack_files', { action: 'view_image', file_id: 'F01234567' });
  assert.equal(img.ok, true);
  assert.equal(img.result.url, 'cindy-media://blobs/abc123.png');

  const noSaveDir = await h.callTool('slack_files', { action: 'download', file_id: 'F01234567' });
  assert.equal(noSaveDir.ok, false);
  assert.equal(noSaveDir.errorCode, 'MISSING_SAVE_DIR');

  const dl = await h.callTool('slack_files', {
    action: 'download',
    file_id: 'F01234567',
    save_deposit: { token: 'save-tok-1', dir_name: 'Downloads' },
  });
  assert.equal(dl.ok, true);
  assert.equal(dl.result.saved.file_name, 'diagram.png');

  const badUrl = await h.callTool('slack_files', {
    action: 'view_image',
    url_private: 'https://attacker.example.test/steal.png',
  });
  assert.equal(badUrl.ok, false);
  assert.equal(badUrl.errorCode, 'INVALID_URL');
});

test('slack_send_message enforces multi-workspace account selection and strict 3-state execution outcomes', async () => {
  const multi = createHarness({ accounts: TWO_ACCOUNTS });
  const ambiguous = await multi.callTool('slack_send_message', {
    channel_id: 'C01234567',
    text: 'hello',
  });
  assert.equal(ambiguous.ok, true);
  assert.equal(ambiguous.result.ok, false);
  assert.equal(ambiguous.result.execution, 'not_executed');
  assert.equal(ambiguous.result.errorCode, 'AMBIGUOUS_ACCOUNT');
  assert.equal(multi.cindyCalls.length, 0);

  let mode = 'timeout';
  const h = createHarness({
    accounts: SINGLE_ACCOUNT,
    onCindyFetch: async (req) => {
      if (req.url === 'https://slack.com/api/conversations.open') {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ ok: true, channel: { id: 'D01234567' } }) };
      }
      if (mode === 'timeout') {
        return { ok: false, errorCode: 'NETWORK_TIMEOUT', message: 'timeout' };
      }
      if (mode === 'dns') {
        return { ok: false, errorCode: 'DNS_FAILED', message: 'dns failed' };
      }
      return {
        ok: true,
        status: 200,
        headers: {},
        body: JSON.stringify({ ok: true, channel: 'D01234567', ts: '1700000100.000200' }),
      };
    },
  });

  const timedOut = await h.callTool('slack_send_message', { user_ids: ['U01234567'], text: 'hi' });
  assert.equal(timedOut.result.execution, 'unknown');
  assert.equal(timedOut.result.retry_prohibited, true);

  mode = 'dns';
  const dnsFailed = await h.callTool('slack_send_message', { channel_id: 'C01234567', text: 'hi' });
  assert.equal(dnsFailed.result.execution, 'not_executed');
  assert.equal(dnsFailed.result.retry_prohibited, undefined);

  mode = 'ok';
  const sent = await h.callTool('slack_send_message', { channel_id: 'D01234567', text: 'hi' });
  assert.equal(sent.result.ok, true);
  assert.equal(sent.result.execution, 'executed');
  assert.equal(sent.result.ts, '1700000100.000200');
});

test('slack_upload_file executes V2 3-step upload and reports unknown if completion times out', async () => {
  let step3Mode = 'ok';
  const h = createHarness({
    accounts: SINGLE_ACCOUNT,
    onCindyFetch: async (req) => {
      if (req.url === 'https://slack.com/api/files.getUploadURLExternal') {
        assert.equal(req.headers['Content-Type'], 'application/x-www-form-urlencoded');
        assert.match(req.body, /filename=report\.pdf/);
        assert.match(req.body, /length=1234/);
        return {
          ok: true,
          status: 200,
          headers: {},
          body: JSON.stringify({
            ok: true,
            upload_url: 'https://files.slack.com/upload/v1/abc',
            file_id: 'F99999999',
          }),
        };
      }
      if (req.url === 'https://files.slack.com/upload/v1/abc') {
        assert.equal(req.uploadDir.token, 'dir-tok-1');
        assert.equal(req.uploadDir.fileField, 'file');
        return { ok: true, status: 200, headers: {}, body: 'OK - 1234' };
      }
      if (req.url === 'https://slack.com/api/files.completeUploadExternal') {
        if (step3Mode === 'reset') {
          return { ok: false, errorCode: 'CONNECTION_RESET', message: 'connection reset' };
        }
        return {
          ok: true,
          status: 200,
          headers: {},
          body: JSON.stringify({ ok: true, files: [{ id: 'F99999999', name: 'report.pdf' }] }),
        };
      }
      throw new Error('unexpected req: ' + req.url);
    },
  });

  const okRes = await h.callTool('slack_upload_file', {
    channel_id: 'C01234567',
    title: 'Q4 Report',
    dir_deposit: { token: 'dir-tok-1', file_count: 1, total_bytes: 1234, rel_paths: ['docs/report.pdf'] },
  });
  assert.equal(okRes.result.ok, true);
  assert.equal(okRes.result.execution, 'executed');
  assert.equal(okRes.result.file_id, 'F99999999');

  step3Mode = 'reset';
  const unkRes = await h.callTool('slack_upload_file', {
    channel_id: 'C01234567',
    dir_deposit: { token: 'dir-tok-1', file_count: 1, total_bytes: 1234, rel_paths: ['report.pdf'] },
  });
  assert.equal(unkRes.result.ok, false);
  assert.equal(unkRes.result.execution, 'unknown');
  assert.equal(unkRes.result.retry_prohibited, true);
  assert.equal(unkRes.result.file_id, 'F99999999');
});

test('missing_scope reports declared scopes only for default account', async () => {
  const h = createHarness({
    accounts: TWO_ACCOUNTS,
    onCindyFetch: async () => ({
      ok: true,
      status: 200,
      headers: {},
      body: JSON.stringify({ ok: false, error: 'missing_scope', needed: 'files:write,undeclared:scope' }),
    }),
  });

  await h.callTool('slack_search', { query: 'test', account: 'acc-2' });
  const reportedNonDefault = h.localCalls.filter((c) => c.url === '/oauth/slack_account/insufficient-scopes');
  assert.equal(reportedNonDefault.length, 0);

  await h.callTool('slack_search', { query: 'test', account: 'acc-1' });
  const reportedDefault = h.localCalls.filter((c) => c.url === '/oauth/slack_account/insufficient-scopes');
  assert.equal(reportedDefault.length, 1);
  assert.deepEqual(JSON.parse(reportedDefault[0].init.body), { scopes: ['files:write'] });
});

test('BroadcastChannel test request verifies default account via auth.test', async () => {
  const h = createHarness({
    accounts: SINGLE_ACCOUNT,
    onCindyFetch: async () => ({
      ok: true,
      status: 200,
      headers: {},
      body: JSON.stringify({ ok: true, team: 'Acme Corp', user: 'alex' }),
    }),
  });
  const bc = h.getBroadcastChannel();
  assert.ok(bc && bc.onmessage);
  bc.onmessage({ data: { type: 'test', reqId: 'req-42' } });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(JSON.parse(JSON.stringify(h.bcMessages[0])), {
    type: 'test-result',
    reqId: 'req-42',
    ok: true,
    summary: 'Acme Corp · @alex',
  });
});

test('slack_open_url adds multi-workspace hint when default workspace returns channel_not_found', async () => {
  const h = createHarness({
    accounts: TWO_ACCOUNTS,
    onCindyFetch: async () => ({
      ok: true,
      status: 200,
      headers: {},
      body: JSON.stringify({ ok: false, error: 'channel_not_found' }),
    }),
  });
  const res = await h.callTool('slack_open_url', {
    url: 'https://other.slack.com/archives/C999999/p1700000001000200',
  });
  assert.equal(res.ok, false);
  assert.equal(res.errorCode, 'CHANNEL_NOT_FOUND');
  assert.match(res.message, /Multiple Slack workspaces are connected/);
});

test('slack_send_message with user_ids reports missing im:write/mpim:write when conversations.open lacks scope', async () => {
  const h = createHarness({
    accounts: SINGLE_ACCOUNT,
    onCindyFetch: async (req) => {
      if (req.url.includes('conversations.open')) {
        return {
          ok: true,
          status: 200,
          headers: {},
          body: JSON.stringify({ ok: false, error: 'missing_scope', needed: 'im:write,mpim:write' }),
        };
      }
      return { ok: true, status: 200, headers: {}, body: JSON.stringify({ ok: true }) };
    },
  });
  const res = await h.callTool('slack_send_message', {
    action: 'send',
    user_ids: ['U01234567', 'U01234568'],
    text: 'hello group dm',
  });
  assert.equal(res.ok, true);
  assert.equal(res.result.ok, false);
  assert.equal(res.result.execution, 'not_executed');
  assert.equal(res.result.errorCode, 'MISSING_SCOPE');
  assert.deepEqual(JSON.parse(JSON.stringify(res.result.needed_scopes)), ['im:write', 'mpim:write']);
  const reported = h.localCalls.filter((c) => c.url === '/oauth/slack_account/insufficient-scopes');
  assert.equal(reported.length, 1);
  assert.deepEqual(JSON.parse(reported[0].init.body), { scopes: ['im:write', 'mpim:write'] });
});

test('slack_open_url locates target thread reply off the first page without substituting root message', async () => {
  const calls = [];
  const h = createHarness({
    accounts: SINGLE_ACCOUNT,
    onCindyFetch: async (req) => {
      calls.push(req.url);
      if (req.url.includes('conversations.info')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ ok: true, channel: { id: 'C01234567', name: 'eng' } }) };
      }
      if (req.url.includes('conversations.replies')) {
        const u = new URL(req.url);
        if (u.searchParams.get('oldest') === '1700000099.000500') {
          return {
            ok: true,
            status: 200,
            headers: {},
            body: JSON.stringify({
              ok: true,
              messages: [
                { ts: '1700000001.000100', user: 'U01234567', text: 'root' },
                { ts: '1700000099.000500', user: 'U01234568', text: 'late target reply', thread_ts: '1700000001.000100' },
              ],
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          headers: {},
          body: JSON.stringify({
            ok: true,
            messages: [
              { ts: '1700000001.000100', user: 'U01234567', text: 'root' },
              { ts: '1700000002.000100', user: 'U01234567', text: 'early reply' },
            ],
            has_more: true,
            response_metadata: { next_cursor: 'page-2' },
          }),
        };
      }
      if (req.url.includes('users.info')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ ok: true, user: { id: 'U01234568', name: 'bob', profile: { display_name: 'Bob' } } }) };
      }
      return { ok: true, status: 200, headers: {}, body: JSON.stringify({ ok: true }) };
    },
  });
  const res = await h.callTool('slack_open_url', {
    url: 'https://acme.slack.com/archives/C01234567/p1700000099000500?thread_ts=1700000001.000100',
  });
  assert.equal(res.ok, true);
  assert.equal(res.result.message.ts, '1700000099.000500');
  assert.equal(res.result.message.text, 'late target reply');

  const hMissing = createHarness({
    accounts: SINGLE_ACCOUNT,
    onCindyFetch: async (req) => {
      if (req.url.includes('conversations.info')) {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ ok: true, channel: { id: 'C01234567', name: 'eng' } }) };
      }
      if (req.url.includes('conversations.replies')) {
        return {
          ok: true,
          status: 200,
          headers: {},
          body: JSON.stringify({
            ok: true,
            messages: [{ ts: '1700000001.000100', user: 'U01234567', text: 'root only' }],
            has_more: false,
          }),
        };
      }
      return { ok: true, status: 200, headers: {}, body: JSON.stringify({ ok: true }) };
    },
  });
  const missingRes = await hMissing.callTool('slack_open_url', {
    url: 'https://acme.slack.com/archives/C01234567/p1700000099000500?thread_ts=1700000001.000100',
    resolve_users: false,
  });
  assert.equal(missingRes.ok, true);
  assert.equal(missingRes.result.message, null);
  assert.equal(missingRes.result.messages.length, 1);
});

test('boundPayload genuinely shrinks oversized channel, user, file lists and oversized single messages', async () => {
  const bigChannels = Array.from({ length: 400 }, (_, i) => ({
    id: 'C' + String(i).padStart(6, '0'),
    name: 'channel-' + i,
    topic: { value: 'topic '.repeat(30) },
    purpose: { value: 'purpose '.repeat(30) },
  }));
  const hChannels = createHarness({
    accounts: SINGLE_ACCOUNT,
    onCindyFetch: async () => ({
      ok: true,
      status: 200,
      headers: {},
      body: JSON.stringify({ ok: true, channels: bigChannels }),
    }),
  });
  const chRes = await hChannels.callTool('slack_channels', {});
  assert.equal(chRes.ok, true);
  assert.equal(chRes.result.truncated, true);
  assert.ok(chRes.result.returned_count < bigChannels.length);
  assert.ok(JSON.stringify(chRes.result).length <= 55000);

  const bigUsers = Array.from({ length: 400 }, (_, i) => ({
    id: 'U' + String(i).padStart(6, '0'),
    name: 'user_' + i,
    real_name: 'User Name ' + i + ' ' + 'x'.repeat(120),
    profile: { display_name: 'Display ' + i, email: 'user' + i + '@example.com', title: 'Engineer '.repeat(20) },
  }));
  const hUsers = createHarness({
    accounts: SINGLE_ACCOUNT,
    onCindyFetch: async () => ({
      ok: true,
      status: 200,
      headers: {},
      body: JSON.stringify({ ok: true, members: bigUsers }),
    }),
  });
  const uRes = await hUsers.callTool('slack_users', {});
  assert.equal(uRes.ok, true);
  assert.equal(uRes.result.truncated, true);
  assert.ok(uRes.result.returned_count < bigUsers.length);
  assert.ok(JSON.stringify(uRes.result).length <= 55000);

  const bigFiles = Array.from({ length: 300 }, (_, i) => ({
    id: 'F' + String(i).padStart(6, '0'),
    name: 'file-' + i + '.pdf',
    title: 'Long file title '.repeat(20),
    url_private: 'https://files.slack.com/files-pri/T1-F' + i + '/file.pdf',
  }));
  const hFiles = createHarness({
    accounts: SINGLE_ACCOUNT,
    onCindyFetch: async () => ({
      ok: true,
      status: 200,
      headers: {},
      body: JSON.stringify({ ok: true, files: bigFiles }),
    }),
  });
  const fRes = await hFiles.callTool('slack_files', { action: 'list' });
  assert.equal(fRes.ok, true);
  assert.equal(fRes.result.truncated, true);
  assert.ok(fRes.result.returned_count < bigFiles.length);
  assert.ok(JSON.stringify(fRes.result).length <= 55000);

  const hugeSingleMessage = { ts: '1700000001.000100', user: 'U01234567', text: '"quoted\\n'.repeat(12000) };
  const hMsg = createHarness({
    accounts: SINGLE_ACCOUNT,
    onCindyFetch: async () => ({
      ok: true,
      status: 200,
      headers: {},
      body: JSON.stringify({ ok: true, messages: [hugeSingleMessage] }),
    }),
  });
  const msgRes = await hMsg.callTool('slack_history', { channel_id: 'C01234567', resolve_users: false });
  assert.equal(msgRes.ok, true);
  assert.equal(msgRes.result.truncated, true);
  assert.equal(msgRes.result.messages.length, 1);
  assert.ok(JSON.stringify(msgRes.result).length <= 55000);
});

test('settings.js reports HTTP errors instead of success on disconnect and set-default failures', async () => {
  const elements = new Map();
  function makeEl(tag = 'div', id = null) {
    const el = {
      tagName: tag.toUpperCase(),
      id,
      className: '',
      textContent: '',
      disabled: false,
      hidden: false,
      type: '',
      dataset: {},
      children: [],
      listeners: {},
      attrs: {},
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      addEventListener(evt, fn) {
        (this.listeners[evt] ||= []).push(fn);
      },
      setAttribute(k, v) {
        this.attrs[k] = v;
      },
      getAttribute(k) {
        return this.attrs[k] || null;
      },
      querySelectorAll(sel) {
        const res = [];
        const walk = (node) => {
          for (const c of node.children) {
            if (sel === 'button' && c.tagName === 'BUTTON') res.push(c);
            walk(c);
          }
        };
        walk(this);
        return res;
      },
    };
    if (id) elements.set(id, el);
    return el;
  }
  ['accounts', 'accounts-empty', 'connect', 'test', 'status'].forEach((id) => makeEl('div', id));

  const document = {
    documentElement: { lang: 'en' },
    getElementById: (id) => elements.get(id),
    createElement: (tag) => makeEl(tag),
    querySelectorAll: () => [],
  };
  class MockBC {
    addEventListener() {}
    removeEventListener() {}
    postMessage() {}
  }

  const sandbox = {
    document,
    BroadcastChannel: MockBC,
    Uint8Array,
    encodeURIComponent,
    setTimeout,
    clearTimeout,
    crypto: { getRandomValues: (arr) => arr.fill(1) },
    fetch: async (url, init) => {
      if (url === '/app-context') {
        return { ok: true, status: 200, json: async () => ({ context: { locale: 'en' } }) };
      }
      if (url === '/oauth') {
        return {
          ok: true,
          status: 200,
          json: async () => vm.runInContext('(' + JSON.stringify([{ key: 'slack_account', accounts: TWO_ACCOUNTS }]) + ')', ctx),
        };
      }
      if (init && init.method === 'DELETE') {
        return { ok: false, status: 500, json: async () => ({ detail: 'vault locked' }) };
      }
      if (url.endsWith('/default')) {
        return { ok: false, status: 403, json: async () => ({ detail: 'forbidden' }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(settingsJs, ctx, { filename: 'slack/settings.js' });
  await new Promise((r) => setTimeout(r, 25));

  const buttons = elements.get('accounts').querySelectorAll('button');
  const disconnectBtn = buttons.find((b) => b.textContent === 'Disconnect');
  assert.ok(disconnectBtn, 'Disconnect button should be rendered');
  disconnectBtn.listeners.click[0]();
  await new Promise((r) => setTimeout(r, 25));
  assert.match(elements.get('status').textContent, /Failed to disconnect: vault locked/);
  assert.doesNotMatch(elements.get('status').textContent, /^Disconnected /);

  const makeDefaultBtn = elements.get('accounts').querySelectorAll('button').find((b) => b.textContent === 'Set as default');
  assert.ok(makeDefaultBtn, 'Set as default button should be rendered');
  makeDefaultBtn.listeners.click[0]();
  await new Promise((r) => setTimeout(r, 25));
  assert.match(elements.get('status').textContent, /Failed to set default workspace: forbidden/);
});

// Invitation (help), follow-up, mailbox and write-outcome suites: plain node:test files, run with this entry in CI.
import './feishu/help/flow.test.mjs';
import './feishu/help/integration.test.mjs';
import './feishu/follow-up-hardening.test.mjs';
import './feishu/mail.test.mjs';
import './feishu/write-outcome.test.mjs';
import './feishu/message-context.test.mjs';
import './feishu/message-resources.test.mjs';

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const plugin = path.join(root, 'feishu');
const read = (file) => fs.readFileSync(path.join(plugin, file), 'utf8');
const manifest = JSON.parse(read('ghost.json'));
const secret = manifest.network.secrets.find((item) => item.key === 'feishu_account');

const HOOK = 'feishu-hook.cindy.app';

// Mailbox scopes are requested after the 47 the other features need. An organization app may leave them off (the relay
// then drops them from the request); a user's own app must enable them, because Feishu rejects unknown scopes (20027).
const MAIL_SCOPES = [
  'mail:user_mailbox:readonly',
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
  'mail:user_mailbox.mail_contact.mail_address:read',
  'mail:user_mailbox.mail_contact.phone:read',
  'mail:event',
  'mail:public_mailbox:readonly',
];

// Runs settings.js against the elements declared in settings.html, in the given host language.
async function openSettingsPage(locale, { selectionCopy = false, clipboardAllowed = true } = {}) {
  const elements = [];
  for (const [tag] of read('settings.html').matchAll(/<[a-z][a-z0-9]*\b[^>]*>/g)) {
    const id = / id="([^"]+)"/.exec(tag)?.[1];
    const message = / data-i18n="([^"]+)"/.exec(tag)?.[1];
    if (!id && !message) continue;
    const listeners = {};
    elements.push({
      id, message, textContent: '', value: '', hidden: false, disabled: false, open: false, listeners,
      getAttribute: (name) => (name === 'data-i18n' ? message ?? null : null),
      addEventListener: (type, fn) => { listeners[type] = fn; },
      appendChild() {},
      querySelectorAll: () => [],
    });
  }
  const timers = [];
  const copied = [];
  let selectedRange;
  const selection = {
    get rangeCount() { return selectedRange ? 1 : 0; },
    getRangeAt: () => selectedRange,
    removeAllRanges: () => { selectedRange = undefined; },
    addRange: (range) => { selectedRange = range; },
  };
  let discovered;
  const discovery = new Promise((resolve) => { discovered = resolve; });
  const channelListeners = new Set();
  const context = vm.createContext({
    URL, Date, JSON, Promise, clearTimeout, clearInterval,
    setTimeout: (fn, ms) => { const timer = setTimeout(fn, ms); timers.push(timer); return timer; },
    setInterval: (fn, ms) => { const timer = setInterval(fn, ms); timers.push(timer); return timer; },
    window: { getSelection: () => selection },
    navigator: { userAgent: '', clipboard: { writeText: async (text) => {
      if (!clipboardAllowed) throw new Error('Clipboard permission denied');
      copied.push(text);
    } } },
    document: {
      createRange: () => ({ selectNodeContents(node) { this.node = node; } }),
      execCommand: (command) => {
        assert.equal(command, 'copy');
        if (selectionCopy) copied.push(selectedRange?.node.textContent);
        return selectionCopy;
      },
      documentElement: {},
      getElementById: (id) => elements.find((el) => el.id === id) ?? null,
      querySelectorAll: () => elements.filter((el) => el.message),
      createElement: () => ({ appendChild() {}, addEventListener() {}, dataset: {} }),
    },
    fetch: async (url) => ({
      status: 200,
      json: async () => (url === '/app-context' ? { ok: true, context: { locale } } : url === '/oauth' ? [] : {}),
    }),
    BroadcastChannel: class {
      postMessage(message) {
        if (message?.type !== 'org-discover') return;
        queueMicrotask(() => {
          for (const fn of [...channelListeners]) fn({ data: { type: 'org-discover-result', reqId: message.reqId, orgs: [] } });
          discovered();
        });
      }
      addEventListener(_type, fn) { channelListeners.add(fn); }
      removeEventListener(_type, fn) { channelListeners.delete(fn); }
    },
  });
  vm.runInContext(read('settings.js'), context, { filename: 'feishu/settings.js' });
  await discovery;
  await new Promise((resolve) => setImmediate(resolve));
  const byId = (id) => elements.find((el) => el.id === id);
  return {
    copied,
    selectedText: () => selectedRange?.node.textContent,
    text: (id) => byId(id).textContent,
    message: (key) => elements.find((el) => el.message === key).textContent,
    click: (id) => byId(id).listeners.click(),
    close: () => { timers.forEach((timer) => { clearTimeout(timer); clearInterval(timer); }); },
  };
}

test('authorization is relayed by the Cindy server and ships no app credentials', () => {
  assert.equal(manifest.minCindyVersion, '0.1.176', 'discovery requires fetch auth none');
  assert.equal(secret.source, 'oauth');
  assert.equal(secret.oauth.tokenBroker, undefined, 'public releases are not eligible for the token broker');
  assert.equal(secret.oauth.clientId, undefined, 'no built-in App ID');
  assert.equal(secret.oauth.clientSecret, undefined, 'no built-in App Secret');
  assert.equal(secret.oauth.redirectPort, 53684);
  assert.equal(secret.oauth.pkce, true, 'the relay requires PKCE');
  assert.equal(secret.oauth.authorizeUrl, `https://${HOOK}/feishu/plugin/oauth/authorize`);
  assert.equal(secret.oauth.tokenUrl, `https://${HOOK}/feishu/plugin/oauth/token`);
  assert.ok(secret.oauth.scopes.includes('offline_access'), 'refresh tokens require offline_access');
  assert.equal(manifest.settingsHtml, 'settings.html');
  for (const url of [secret.oauth.authorizeUrl, secret.oauth.tokenUrl, secret.oauth.identity.url]) {
    assert.ok(manifest.network.hosts.includes(new URL(url).hostname), `${url} host must be declared`);
  }
  assert.deepEqual(secret.inject.hosts, ['open.feishu.cn', HOOK], 'only Feishu and the existing plugin OAuth issuer');
});

test('the mailbox scopes are requested last and the scope string stays within what the relay accepts', () => {
  const scopes = secret.oauth.scopes;
  assert.equal(scopes.length, 64);
  assert.equal(new Set(scopes).size, 64);
  assert.equal(scopes[0], 'offline_access');
  assert.ok(!scopes.includes('mail:user_mailbox'), 'app-only permissions cannot be requested in user OAuth');
  assert.deepEqual(scopes.slice(47), MAIL_SCOPES);
  assert.equal(scopes.slice(0, 47).some((scope) => scope.startsWith('mail:')), false, 'the 47 required scopes come first');
  // The authorization relay forwards the space-separated scope string only if it has this shape.
  assert.match(scopes.join(' '), /^[A-Za-z0-9_.: -]{1,4000}$/);
});

const scopeImport = { scopes: { tenant: [], user: secret.oauth.scopes } };

test('the own-app guide copies exactly the requested OAuth scopes as Feishu import JSON', async () => {
  for (const [locale, button, guide] of [
    ['zh-CN', '复制权限 JSON', /权限管理.*批量导入.*导入.*用户身份权限.*邮箱.*20027/],
    ['en', 'Copy scope JSON', /Permissions & Scopes.*Batch import.*Import.*user scopes.*mail.*20027/],
  ]) {
    const page = await openSettingsPage(locale);
    try {
      assert.equal(page.text('copy-scopes'), button, locale);
      assert.match(page.message('guide3'), guide, locale);
      const preview = page.text('scope-preview');
      assert.deepEqual(JSON.parse(preview), scopeImport, locale);
      await page.click('copy-scopes');
      assert.deepEqual(page.copied, [preview], locale);
    } finally {
      page.close();
    }
  }
});

test('both setup buttons copy the full selection when the async clipboard is blocked', async () => {
  const page = await openSettingsPage('zh-CN', { selectionCopy: true, clipboardAllowed: false });
  try {
    await page.click('copy-redirect');
    await page.click('copy-scopes');
    assert.equal(page.copied.length, 2);
    assert.equal(page.copied[0], `http://127.0.0.1:${secret.oauth.redirectPort}/callback`);
    assert.deepEqual(JSON.parse(page.copied[1]), scopeImport);
    assert.equal(page.text('copy-redirect-status'), '已复制');
    assert.equal(page.text('copy-scopes-status'), '已复制');
    assert.equal(page.selectedText(), undefined);
  } finally {
    page.close();
  }
});

test('a blocked scope copy explains the fallback next to the button and leaves the full JSON selected', async () => {
  const page = await openSettingsPage('en', { clipboardAllowed: false });
  try {
    await page.click('copy-scopes');
    assert.deepEqual(page.copied, []);
    assert.deepEqual(JSON.parse(page.selectedText()), scopeImport);
    assert.match(page.text('copy-scopes-status'), /system copy shortcut/);
    assert.equal(page.text('copy-redirect-status'), '');
  } finally {
    page.close();
  }
});

test('organization discovery sends only the organization id from the host context, and only to the relay', () => {
  // No identity secret is declared: the plugin never asks for the sign-in email.
  assert.deepEqual(manifest.network.secrets.map((item) => item.key), ['feishu_account']);
  assert.ok(!JSON.stringify(manifest).includes('login-email'));
  const main = read('main.js');
  assert.ok(main.includes(`var ORG_DISCOVER_URL = 'https://${HOOK}/feishu/plugin/discover';`));
  assert.ok(main.includes("cindy.request({ kind: 'app-context' })"));
  assert.ok(main.includes("url: ORG_DISCOVER_URL, method: 'GET', auth: 'none', headers: { 'X-Cindy-Org-Id': orgId }"));
  assert.ok(!/login-?email/i.test(main), 'the runtime must not reference the sign-in email');
  assert.match(main, /m\.type === 'org-discover'/);
  assert.match(main, /type: 'org-discover-result'/);
});

test('settings page offers the organization app first and keeps own-app credentials write-only', () => {
  const html = read('settings.html');
  const js = read('settings.js');
  for (const id of ['org-panel', 'org-state', 'org-select', 'use-org', 'personal-panel', 'app-id', 'app-secret',
    'save-client', 'connect', 'test', 'redirect-uri', 'copy-scopes']) {
    assert.ok(html.includes(`id="${id}"`), `settings.html is missing #${id}`);
  }
  assert.match(html, /id="app-secret" type="password"/);
  assert.match(html, /\[hidden\] \{ display: none !important; \}/);
  assert.match(js, /JSON\.stringify\(\{ clientId: chosen\.handle \}\)/, 'organization mode stores a handle and no secret');
  assert.match(js, /JSON\.stringify\(\{ clientId: clientId, clientSecret: clientSecret \}\)/);
  assert.match(js, /var ORG_HANDLE_RE = \/\^org_/);
  assert.ok(js.includes(`http://127.0.0.1:${secret.oauth.redirectPort}/callback`), 'callback URL must match redirectPort');
  assert.ok(js.includes(`LISTEN_FAILED: 'Local port ${secret.oauth.redirectPort} `));
  assert.doesNotMatch(js, /localStorage|sessionStorage/, 'credentials must not be persisted by the page');
  const scopes = JSON.parse(/var SCOPES = (\[[\s\S]*?\]);/.exec(js)[1]);
  assert.deepEqual(scopes, secret.oauth.scopes, 'settings scope guide must mirror ghost.json');
});

test('settings copy is complete in every bundled language', () => {
  const js = read('settings.js');
  const block = (name) => {
    const start = js.indexOf(`    ${name}: {`);
    assert.ok(start > 0, `missing ${name} messages`);
    return [...js.slice(start, js.indexOf('\n    }', start)).matchAll(/^\s{6}([A-Za-z0-9_]+):/gm)].map((m) => m[1]).sort();
  };
  assert.deepEqual(block("'zh-CN'"), block('en'));
  const html = read('settings.html');
  for (const [, key] of html.matchAll(/data-i18n="([^"]+)"/g)) {
    assert.ok(block('en').includes(key), `settings.html uses unknown message ${key}`);
  }
});

test('no organization-internal identity or sample data ships with the public package', () => {
  const files = ['ghost.json', 'main.js', 'dist/plugin.js', 'settings.js', 'settings.html', 'ui/help.html',
    'tooling/gen-ops.js', ...fs.readdirSync(path.join(plugin, 'modules')).map((name) => `modules/${name}`),
    ...fs.readdirSync(path.join(plugin, 'locales')).map((name) => `locales/${name}`)];
  for (const file of files) {
    const text = read(file);
    assert.doesNotMatch(text, /xd-feishu|XD Feishu|xindong|cli_a[0-9a-f]{15}|heartopia|tap\.io\//i, file);
  }
});

test('plugin identity is consistent across manifest, runtime and event routing', () => {
  assert.equal(manifest.id, 'feishu');
  assert.equal(manifest.command, 'feishu');
  assert.equal(manifest.entry, 'dist/plugin.js');
  assert.ok(read('main.js').includes("new BroadcastChannel('feishu')"));
  assert.ok(read('settings.js').includes("new BroadcastChannel('feishu')"));
  // Event routing by plugin id is exercised in feishu/follow-up-hardening.test.mjs.
  for (const resource of manifest.mcpApps.ui.resources) assert.match(resource.uri, /^ui:\/\/feishu\//);
});

test('the assembled entry is current and parses', () => {
  execFileSync(process.execPath, [path.join(plugin, 'scripts/assemble.mjs'), '--check'], { stdio: 'pipe' });
  execFileSync(process.execPath, ['--check', path.join(plugin, 'dist/plugin.js')], { stdio: 'pipe' });
  for (const name of fs.readdirSync(path.join(plugin, 'modules'))) {
    execFileSync(process.execPath, ['--check', path.join(plugin, 'modules', name)], { stdio: 'pipe' });
  }
});

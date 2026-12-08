import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const plugin = path.join(root, 'feishu');
const read = (file) => fs.readFileSync(path.join(plugin, file), 'utf8');
const manifest = JSON.parse(read('ghost.json'));
const secret = manifest.network.secrets.find((item) => item.key === 'feishu_account');

test('authorization uses a user-supplied Feishu app, never a bundled or brokered one', () => {
  assert.equal(secret.source, 'oauth');
  assert.equal(secret.oauth.tokenBroker, undefined, 'public releases are not eligible for the token broker');
  assert.equal(secret.oauth.clientId, undefined, 'no built-in App ID');
  assert.equal(secret.oauth.clientSecret, undefined, 'no built-in App Secret');
  assert.equal(secret.oauth.redirectPort, 53684);
  assert.ok(secret.oauth.scopes.includes('offline_access'), 'refresh tokens require offline_access');
  assert.equal(manifest.settingsHtml, 'settings.html');
  for (const url of [secret.oauth.authorizeUrl, secret.oauth.tokenUrl, secret.oauth.identity.url]) {
    assert.ok(manifest.network.hosts.includes(new URL(url).hostname), `${url} host must be declared`);
  }
  assert.deepEqual(secret.inject.hosts, ['open.feishu.cn']);
});

test('settings page collects the app credentials through the write-only host channel', () => {
  const html = read('settings.html');
  const js = read('settings.js');
  for (const id of ['app-id', 'app-secret', 'save-client', 'connect', 'test', 'redirect-uri', 'copy-scopes']) {
    assert.ok(html.includes(`id="${id}"`), `settings.html is missing #${id}`);
  }
  assert.match(html, /id="app-secret" type="password"/);
  assert.match(js, /'\/oauth\/' \+ KEY \+ '\/client'/);
  assert.match(js, /method: 'PUT'/);
  assert.ok(js.includes(`http://127.0.0.1:${secret.oauth.redirectPort}/callback`), 'callback URL must match redirectPort');
  assert.ok(js.includes(`LISTEN_FAILED: 'Local port ${secret.oauth.redirectPort} `));
  assert.doesNotMatch(js, /localStorage|sessionStorage/, 'the App Secret must not be persisted by the page');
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
  assert.ok(read('modules/follow-up.js').includes("s.plugin === 'feishu'"));
  for (const resource of manifest.mcpApps.ui.resources) assert.match(resource.uri, /^ui:\/\/feishu\//);
});

test('the assembled entry is current and parses', () => {
  execFileSync(process.execPath, [path.join(plugin, 'scripts/assemble.mjs'), '--check'], { stdio: 'pipe' });
  execFileSync(process.execPath, ['--check', path.join(plugin, 'dist/plugin.js')], { stdio: 'pipe' });
  for (const name of fs.readdirSync(path.join(plugin, 'modules'))) {
    execFileSync(process.execPath, ['--check', path.join(plugin, 'modules', name)], { stdio: 'pipe' });
  }
});

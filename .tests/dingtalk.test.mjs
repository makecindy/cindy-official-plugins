import './dingtalk/wire.test.mjs';
import './dingtalk/runtime.test.mjs';
import './dingtalk/follow.test.mjs';
import './dingtalk/pages.test.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import test from 'node:test';
import { validateGhostManifest } from './contracts/plugin-manifest.bcdea7e27f97.mjs';
import { plugin, read, manifest } from './dingtalk/harness.mjs';

const RELAY = 'https://feishu-hook.cindy.app/dingtalk/plugin/oauth/';

test('the manifest acts as the user through one OAuth account scoped to DingTalk hosts', () => {
  const result = validateGhostManifest(manifest);
  assert.equal(result.ok, true, result.reason);
  assert.equal(manifest.schemaVersion, 3);
  assert.equal(manifest.id, 'dingtalk');
  assert.equal(manifest.command, manifest.id);
  assert.equal(manifest.entry, 'dist/plugin.js');
  assert.equal(manifest.settingsHtml, 'settings.html');
  assert.equal(manifest.minCindyVersion, '0.1.176');
  for (const capability of ['fs', 'notify', 'sessionContext']) assert.equal(manifest[capability], true);
  assert.deepEqual(manifest.agent, { hostTools: ['scheduler'] });
  assert.deepEqual(manifest.routineEvents.events.map(({ type }) => type), ['im.message.received']);
  assert.deepEqual(manifest.network.hosts, [
    'mcp-gw.dingtalk.com', 'mcp.dingtalk.com', 'wss-open-connection.dingtalk.com',
    'feishu-hook.cindy.app', 'feishu-hook-dev.cindy.com.cn',
  ]);
  assert.equal(manifest.network.secrets.length, 1);
  const [account] = manifest.network.secrets;
  assert.equal(account.key, 'dingtalk_account');
  assert.equal(account.source, 'oauth');
  assert.deepEqual(account.inject, { header: 'x-user-access-token', format: '{value}', hosts: ['mcp-gw.dingtalk.com', 'mcp.dingtalk.com'] });
  assert.equal(account.oauth.authorizeUrl, RELAY + 'authorize');
  assert.equal(account.oauth.tokenUrl, RELAY + 'token');
  assert.equal(account.oauth.identity.url, RELAY + 'userinfo');
  assert.equal(account.oauth.pkce, true);
  // Feishu already owns 53684; every OAuth plugin needs its own loopback port.
  assert.equal(account.oauth.redirectPort, 53685);
  assert.equal(account.oauth.clientSecret, undefined);
  assert.equal(account.oauth.clientId, undefined);

  assert.equal(manifest.node.entry, 'node/dingtalk-worker.cjs');
  assert.equal(manifest.node.lifecycle, 'on-demand');
  assert.equal(manifest.node.protocol, 'json-rpc-stdio');
  assert.equal(manifest.node.inheritEnv, undefined);
  assert.deepEqual(manifest.node.secretBindings.map(({ oauthSecret, key, methods }) => [oauthSecret, key, methods]), [['dingtalk_account', 'dingtalk_token', [
    'mcp/list', 'mcp/call', 'access/status', 'access/admins', 'access/apply', 'event/subscribe', 'event/cancel', 'stream/start',
  ]]]);
  execFileSync(process.execPath, ['--check', new URL(manifest.node.entry, plugin).pathname]);

  assert.deepEqual(manifest.tools.map(({ name }) => name), [
    'list_tools', 'call_tool', 'help_prepare', 'help_attach_invitation', 'help_get', 'help_record_answer',
    'help_read_form', 'help_search_people', 'help_review', 'help_send',
    'follow_card', 'follow_settings', 'set_follow_settings', 'follow_read_replies',
  ]);
  assert.deepEqual(manifest.manual.items.map(({ name }) => name), ['helping', 'follow-up', 'setup']);
  assert.equal(manifest.mcpApps.ui.tools.help_prepare.resourceUri, 'ui://dingtalk/help/v1');
  for (const tool of ['help_read_form', 'help_search_people', 'help_review', 'help_send']) {
    assert.deepEqual(manifest.mcpApps.ui.tools[tool].visibility, ['app'], tool);
  }
  assert.deepEqual(Object.keys(manifest.locales).sort(), ['en', 'ja', 'ko', 'zh-CN']);
  const provisioning = JSON.parse(read('../provisioning.json'));
  assert.deepEqual(provisioning.ghosts.dingtalk, { audience: { emails: [] } });
  for (const readme of ['../README.md', '../README.zh-CN.md']) assert.match(read(readme), /\[`dingtalk`\]\(\.\/dingtalk\)/);
});

test('the Node entry listens when the Cindy launcher requires it as a module', () => {
  const request = { jsonrpc: '2.0', id: 42, method: 'mcp/post1', params: {} };
  const stdout = execFileSync(process.execPath,
    ['-e', "require('node:module').createRequire(process.argv[1])(process.argv[1])", new URL(manifest.node.entry, plugin).pathname],
    { input: JSON.stringify(request) + '\n', encoding: 'utf8', timeout: 4000 });
  assert.deepEqual(JSON.parse(stdout), { jsonrpc: '2.0', id: 42, result: { ok: false, rejected: true } });
});

test('the assembled entry and MCP Apps page are current, standalone, and parse without npm', () => {
  execFileSync(process.execPath, [new URL('scripts/assemble.mjs', plugin).pathname, '--check']);
  execFileSync(process.execPath, ['--check', new URL(manifest.entry, plugin).pathname]);
  const helpHtml = read('ui/help.html');
  assert.doesNotMatch(helpHtml, /auth\.cindy\.(?:app|com\.cn)/);
  const script = helpHtml.match(/<script type="module">([\s\S]+?)<\/script>/)[1];
  execFileSync(process.execPath, ['--input-type=module', '--check'], { input: script });
  const settings = read('settings.html');
  assert.doesNotMatch(settings, /<script\b(?![^>]*\bsrc=)|\son\w+=/i);
  // The page talks only to Cindy's local plugin endpoints and the runtime.
  const page = read('settings.js');
  for (const [, url] of page.matchAll(/fetch\('([^']+)'/g)) assert.match(url, /^\/(?:oauth|kv|app-context|wake)\b/, url);
  assert.ok(!readdirSync(plugin).some((file) => ['package.json', 'package-lock.json', 'node_modules'].includes(file)));
});

test('the on-disk icon is a compact PNG and public files contain no internal identifiers or bundled CLI', () => {
  const png = read(manifest.icon, null);
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16), 256);
  assert.equal(png.readUInt32BE(20), 256);
  assert.ok(png.length < 180 * 1024);
  const files = readdirSync(plugin, { recursive: true });
  assert.ok(!files.some((file) => /(?:^|\/)dws(?:\.exe)?$|\.(?:node|exe|dylib|so|wasm)$/.test(file)), 'no binary is bundled');
  for (const file of files) {
    if (!/\.(?:js|mjs|cjs|json|html|md|txt)$/.test(file)) continue;
    const text = read(file);
    assert.doesNotMatch(text, /\b(?:xd-|xindong|dsworks\.cn|Math\.random)/i, file);
    assert.doesNotMatch(text, /navigator\.language/, file);
  }
  const notices = read('THIRD-PARTY-LICENSES.txt');
  assert.match(notices, /dingtalk-workspace-cli/);
  assert.match(notices, /Apache License/);
  assert.match(notices, /Copyright 2026 Alibaba Group/);
});

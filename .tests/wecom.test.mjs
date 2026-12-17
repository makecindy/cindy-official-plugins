import './wecom/runtime.test.mjs';
import './wecom/settings.test.mjs';
import './wecom/office.test.mjs';
import './wecom/follow.test.mjs';
import './wecom/org.test.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import test from 'node:test';
import { validateGhostManifest } from './contracts/plugin-manifest.bcdea7e27f97.mjs';
import { plugin, read, manifest } from './wecom/harness.mjs';

test('the public plugin uses only the scoped credentials, sandbox and shared contract', () => {
  const result = validateGhostManifest(manifest);
  assert.equal(result.ok, true, result.reason);
  assert.equal(manifest.schemaVersion, 3);
  assert.equal(manifest.id, 'wecom');
  assert.equal(manifest.command, manifest.id);
  assert.equal(manifest.settingsHtml, 'settings.html');
  assert.equal(manifest.version, '1.1.0');
  assert.match(manifest.releaseNotes, /组织/);
  assert.equal(manifest.entry, 'dist/plugin.js');
  for (const capability of ['fs', 'notify', 'sessionContext']) assert.equal(manifest[capability], true);
  for (const field of ['imEntrance', 'launch']) assert.equal(manifest[field], undefined);
  assert.deepEqual(manifest.agent, { hostTools: ['scheduler'] });
  assert.deepEqual(manifest.card, {});
  assert.deepEqual(manifest.routineEvents.events.map(({ type }) => type), ['im.message.received']);
  assert.deepEqual(manifest.setup, { requires: [] });
  assert.equal(manifest.minCindyVersion, '0.1.176');
  assert.equal(manifest.node.lifecycle, 'on-demand');
  assert.equal(manifest.node.protocol, 'json-rpc-stdio');
  assert.equal(manifest.node.inheritEnv, undefined);
  assert.deepEqual(manifest.node.secretBindings.map(({ key, methods }) => [key, methods]),
    [1, 2, 3, 4].map((slot) => ['wecom_mcp_' + slot, ['mcp/post' + slot, 'office/run' + slot, 'ws/start' + slot]]));
  execFileSync(process.execPath, ['--check', new URL(manifest.node.entry, plugin).pathname]);
  assert.deepEqual(manifest.network.hosts, [
    'work.weixin.qq.com', 'mcp.work.weixin.qq.com',
    'open.work.weixin.qq.com', 'qyapi.weixin.qq.com',
    'openws.work.weixin.qq.com', 'feishu-hook.cindy.app', 'feishu-hook-dev.cindy.com.cn',
  ]);
  assert.equal(manifest.network.secrets.length, 1);
  const [mcp] = manifest.network.secrets;
  assert.equal(mcp.key, 'wecom_mcp_token');
  assert.equal(mcp.source, 'user');
  assert.deepEqual(mcp.inject.hosts, ['mcp.work.weixin.qq.com', 'qyapi.weixin.qq.com']);
  assert.equal(mcp.inject.format, 'Bearer {value}');
  assert.deepEqual(manifest.manual.items.map(({ name }) => name), ['helping', 'follow-up', 'mcp-setup']);
  assert.equal(manifest.mcpApps.ui.tools.help_prepare.resourceUri, 'ui://wecom/help/v1');
  assert.deepEqual(manifest.mcpApps.ui.tools.help_review.visibility, ['app']);
  assert.deepEqual(manifest.mcpApps.ui.tools.help_read_form.visibility, ['app']);
  assert.equal(manifest.mcpApps.ui.tools.help_send, undefined);
  assert.equal(manifest.mcpApps.ui.tools.help_search_people, undefined);
  assert.deepEqual(Object.keys(manifest.locales).sort(), ['en', 'ja', 'ko', 'zh-CN']);
  const provisioning = JSON.parse(read('../provisioning.json'));
  assert.deepEqual(provisioning.ghosts.wecom, { audience: { emails: [] } });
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
  const bundle = read(manifest.entry);
  assert.doesNotMatch(bundle, /auth\.cindy\.(?:app|com\.cn)|wecom_org_account/);
  const helpHtml = read('ui/help.html');
  assert.doesNotMatch(helpHtml, /auth\.cindy\.(?:app|com\.cn)|help_send|help_search_people/);
  const script = helpHtml.match(/<script type="module">([\s\S]+?)<\/script>/)[1];
  execFileSync(process.execPath, ['--input-type=module', '--check'], { input: script });
  assert.doesNotMatch(read('settings.html'), /<script\b(?![^>]*\bsrc=)|\son\w+=/i);
  assert.ok(!readdirSync(plugin).some((file) => ['package.json', 'package-lock.json', 'node_modules'].includes(file)));
});

test('the on-disk icon is a compact PNG and public files contain no internal identifiers', () => {
  const png = read(manifest.icon, null);
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16), 256);
  assert.equal(png.readUInt32BE(20), 256);
  assert.ok(png.length < 180 * 1024);
  for (const file of readdirSync(plugin, { recursive: true })) {
    if (!/\.(?:js|mjs|cjs|json|html|md|txt)$/.test(file)) continue;
    assert.doesNotMatch(read(file), /\b(?:xd-|xindong|dsworks\.cn|Math\.random)/i, file);
  }
});

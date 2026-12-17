import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';

const pluginRoot = path.resolve(import.meta.dirname, '..', 'magpie-mcp-gateway');

test('manifest declares id, icon, four locales, settings and declared entries', () => {
  const manifest = JSON.parse(readFileSync(path.join(pluginRoot, 'ghost.json'), 'utf8'));
  assert.equal(manifest.schemaVersion, 3);
  assert.equal(manifest.id, 'magpie-mcp-gateway');
  assert.equal(manifest.version, '2.3.4');
  assert.equal(manifest.icon, 'assets/icon.png');
  assert.ok(manifest.author && manifest.author.trim());

  const iconPath = path.join(pluginRoot, manifest.icon);
  assert.ok(existsSync(iconPath));
  const iconSize = statSync(iconPath).size;
  assert.ok(iconSize > 0 && iconSize <= 180 * 1024);

  assert.deepEqual(Object.keys(manifest.locales).sort(), ['en', 'ja', 'ko', 'zh-CN']);
  const toolNames = (manifest.tools ?? []).map((t) => t.name).sort();
  for (const locale of Object.values(manifest.locales)) {
    const loc = JSON.parse(readFileSync(path.join(pluginRoot, locale), 'utf8'));
    assert.ok(loc.name && loc.description && loc.whenToUse);
    assert.deepEqual(Object.keys(loc.tools ?? {}).sort(), toolNames);
    for (const tool of toolNames) assert.ok(loc.tools[tool].description.trim());
  }

  const declared = [
    manifest.entry,
    manifest.settingsHtml,
    manifest.mainView?.html,
    manifest.panel?.html,
    manifest.node?.entry,
    ...(manifest.node?.entries ?? []),
    ...(manifest.node?.secretBindings ?? []).map(() => manifest.settingsHtml),
  ].filter(Boolean);
  for (const rel of declared) {
    const full = path.join(pluginRoot, rel);
    assert.ok(existsSync(full), `missing declared file ${rel}`);
    assert.ok(statSync(full).size > 0, `empty declared file ${rel}`);
  }
  assert.deepEqual(
    manifest.node.secretBindings.map((binding) => binding.key).sort(),
    ['cloudflare_key', 'upstream_key'],
  );
});

test('worker keeps credentials in host bindings and has no legacy home-dir migration', () => {
  const worker = readFileSync(path.join(pluginRoot, 'node', 'worker.cjs'), 'utf8');
  assert.doesNotMatch(worker, /migrateLegacyIfNeeded/);
  assert.doesNotMatch(worker, /magpie-mcp-hub\.yml/);
  assert.match(worker, /request\.cindy\.secrets/);
  assert.match(worker, /aes-256-gcm/);
  assert.match(worker, /SHA-256/);
  const app = readFileSync(path.join(pluginRoot, 'ui', 'app.js'), 'utf8');
  assert.match(app, /\/secrets\/cloudflare_key/);
  const settings = readFileSync(path.join(pluginRoot, 'settings.js'), 'utf8');
  assert.match(settings, /\/secrets\//);
  assert.doesNotMatch(settings, /navigator\.language/);
  const main = readFileSync(path.join(pluginRoot, 'main.js'), 'utf8');
  assert.match(main, /storage\/call/);
  assert.match(main, /storage\/reply/);
  assert.match(main, /gateway\/apply-secret/);
  assert.doesNotMatch(main, /callNode\('clients\//);
  assert.match(worker, /notify\('storage\/call'/);
  assert.doesNotMatch(worker, /cindy\.host\.call/);
  assert.match(worker, /maybeAutoStartNamedTunnel/);
  const gateway = readFileSync(path.join(pluginRoot, 'node', 'gateway-child.cjs'), 'utf8');
  assert.match(gateway, /node:https/);
  assert.match(gateway, /upstreamTransport/);
  assert.match(gateway, /getExecutionBlock/);
});

test('plugin sources contain no personal paths or obvious secret literals', () => {
  const textFiles = [
    'ghost.json', 'main.js', 'settings.html', 'settings.js',
    'node/worker.cjs', 'node/gateway-child.cjs',
    'ui/app.js', 'ui/index.html', 'ui/mobile.html',
  ];
  for (const rel of textFiles) {
    const text = readFileSync(path.join(pluginRoot, rel), 'utf8');
    assert.doesNotMatch(text, /\/Users\/|20230\.top|sk-[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{20,}/, rel);
  }
});

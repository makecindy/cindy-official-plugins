import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..', '..', 'kiro-acp');
const REQUIRED_LOCALES = ['en', 'ja', 'ko', 'zh-CN'];

test('ghost.json conforms to Cindy Manifest v3 and ACP harness contract', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'ghost.json'), 'utf8'));
  assert.equal(manifest.schemaVersion, 3);
  assert.equal(Object.hasOwn(manifest, 'slots'), false, 'Manifest v3 must not contain slots');
  assert.equal(Object.hasOwn(manifest, 'anonymous'), false, 'Manifest must not contain anonymous');
  assert.match(manifest.id, /^[a-z0-9][a-z0-9-]{0,31}$/);
  assert.match(manifest.version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  assert.match(manifest.minCindyVersion, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  assert.notEqual(manifest.minCindyVersion, '0.0.0');
  assert.ok(manifest.name.trim().length > 0 && manifest.name.length <= 64);
  assert.ok(manifest.description.trim().length > 0 && manifest.description.length <= 300);
  assert.ok(manifest.whenToUse.trim().length > 0 && manifest.whenToUse.length <= 300);

  // Node and harness cross-references
  assert.equal(manifest.node.protocol, 'json-rpc-stdio');
  assert.ok(fs.existsSync(path.join(root, manifest.entry)), 'entry file must exist');
  assert.ok(fs.existsSync(path.join(root, manifest.settingsHtml)), 'settingsHtml file must exist');
  assert.ok(fs.existsSync(path.join(root, manifest.node.entry)), 'node.entry file must exist');
  assert.ok(Array.isArray(manifest.harnesses) && manifest.harnesses.length === 1);
  const harness = manifest.harnesses[0];
  assert.equal(harness.protocol, 'acp');
  assert.notEqual(harness.entry, manifest.node.entry, 'harness entry must not be node.entry');
  assert.ok(manifest.node.entries.includes(harness.entry), 'harness entry must be listed in node.entries');
  assert.ok(fs.existsSync(path.join(root, harness.entry)), 'harness entry file must exist');

  // Readme files
  assert.ok(manifest.readme && typeof manifest.readme.en === 'string');
  for (const file of Object.values(manifest.readme)) {
    assert.ok(fs.existsSync(path.join(root, file)), `readme file missing: ${file}`);
  }

  // No placeholder icon declared without user approval
  if (manifest.icon !== undefined) {
    const iconFile = path.join(root, manifest.icon);
    assert.ok(fs.existsSync(iconFile), 'declared icon must exist');
    const png = fs.readFileSync(iconFile);
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    for (const offset of [16, 20]) assert.ok(png.readUInt32BE(offset) <= 256);
    const iconBytes = png.length;
    assert.ok(iconBytes > 0 && iconBytes <= 180 * 1024, `icon size (${iconBytes}) must be 1..184320 bytes`);
  }
});

test('all four locales exist and match manifest contract', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'ghost.json'), 'utf8'));
  assert.deepEqual(Object.keys(manifest.locales).sort(), REQUIRED_LOCALES);
  for (const locale of REQUIRED_LOCALES) {
    const file = path.join(root, manifest.locales[locale]);
    assert.ok(fs.existsSync(file), `missing locale file ${file}`);
    assert.ok(fs.statSync(file).size <= 64 * 1024);
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(Object.keys(data).sort(), ['description', 'name', 'whenToUse']);
    for (const key of ['name', 'description', 'whenToUse']) {
      assert.equal(typeof data[key], 'string');
      assert.ok(data[key].trim().length > 0);
    }
  }
});

test('browser code respects host locale and CSP rules (no navigator.language, no inline script)', () => {
  for (const rel of ['main.js', 'settings.js', 'settings.html']) {
    const source = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.doesNotMatch(source, /\bnavigator\.(?:language|languages)\b/, `${rel} must not read navigator.language`);
  }
  const html = fs.readFileSync(path.join(root, 'settings.html'), 'utf8');
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, 'settings.html must not contain inline scripts');
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, 'settings.html must not contain inline event handlers');
  assert.doesNotMatch(html, /color-scheme\s*:/i, 'settings.html must not hardcode color-scheme');
});

import assert from 'node:assert/strict';
import { Buffer, isUtf8 } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { webcrypto } from 'node:crypto';
import { lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { execPath } from 'node:process';
import test from 'node:test';
import { TextDecoder, TextEncoder } from 'node:util';
import { runInNewContext } from 'node:vm';

const root = resolve(import.meta.dirname, '../harken-studio');
const locales = ['en', 'zh-CN', 'ja', 'ko'];
const tools = [
  'health_check',
  'diagnostics_query',
  'project_list',
  'project_session',
  'project_query',
  'project_audition',
  'project_write',
  'project_save',
  'project_pack',
];
const files = new Map();
const decoder = new TextDecoder('utf-8', { fatal: true });

function collect(dir = '') {
  const names = new Set();
  for (const name of readdirSync(join(root, dir))) {
    const key = name.normalize('NFC').toLowerCase();
    assert(!names.has(key), name);
    names.add(key);
    assert.match(name, /^[a-zA-Z0-9_-][a-zA-Z0-9._-]*[a-zA-Z0-9_-]$/);
    assert.doesNotMatch(
      key,
      /^(?:license|notice|con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)|^trademarks|^cindy-signatures\.json$|^__macosx$/,
    );
    const path = dir ? dir + '/' + name : name;
    const stat = lstatSync(join(root, path));
    assert(!stat.isSymbolicLink(), path);
    if (stat.isDirectory()) collect(path);
    else {
      assert(stat.isFile() && stat.size > 0, path);
      files.set(path, stat.size);
    }
  }
}
assert(lstatSync(root).isDirectory());
collect();

function read(path, max = Infinity) {
  assert(files.has(path) && files.get(path) <= max, path);
  const text = decoder.decode(readFileSync(join(root, path)));
  assert(!text.includes('\r'), path);
  return text;
}
const manifest = JSON.parse(read('ghost.json', 256 * 1024));

function text(value, max) {
  assert(typeof value === 'string' && value.trim() && value.length <= max);
}

test('Harken Studio package identity, files, licenses and limits', () => {
  assert.equal(manifest.id, basename(root));
  assert.equal(manifest.schemaVersion, 3);
  for (const version of [manifest.version, manifest.minCindyVersion])
    assert.match(version, /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/);
  assert.notEqual(manifest.minCindyVersion, '0.0.0');
  assert(!Object.hasOwn(manifest, 'slots'));
  assert.doesNotMatch(JSON.stringify(manifest), /oidc-token/i);
  assert.equal(manifest.entry, 'main.js');
  assert.equal(manifest.node.entry, 'node/worker.cjs');
  assert.equal(manifest.node.protocol, 'json-rpc-stdio');
  assert.equal(manifest.settingsHtml, 'settings.html');
  assert.equal(manifest.mainView.html, 'workbench.html');
  assert.equal(manifest.icon, 'assets/icon.png');
  assert.deepEqual(
    manifest.locales,
    Object.fromEntries(locales.map((l) => [l, 'locales/' + l + '.json'])),
  );
  const binary = [manifest.icon, 'node/meter.exe'];
  const expected = [
    'ghost.json',
    'THIRD-PARTY-LICENSES.txt',
    manifest.entry,
    manifest.node.entry,
    manifest.settingsHtml,
    manifest.mainView.html,
    ...binary,
    ...Object.values(manifest.locales),
    ...['settings', 'workbench', 'jsx-runtime'].flatMap((page) => [
      'ui/' + page + '.js',
      'ui/' + page + '.css',
    ]),
  ];
  assert.deepEqual([...files.keys()].sort(), expected.sort());
  assert([...files.values()].reduce((sum, size) => sum + size, 0) <= 256 * 1024 * 1024);
  let binaryBytes = 0;
  for (const path of files.keys()) {
    const bytes = readFileSync(join(root, path));
    if (bytes.includes(0) || !isUtf8(bytes)) {
      assert(binary.includes(path), path);
      binaryBytes += bytes.length;
    } else {
      assert(!binary.includes(path) && !bytes.includes(13), path);
    }
  }
  assert(binaryBytes < 10 * 1024 * 1024);
  const licenses = read('THIRD-PARTY-LICENSES.txt');
  for (const name of ['react', 'react-dom', 'scheduler'])
    assert(licenses.includes('- ' + name + '@'));
  assert.equal(licenses.match(/^MIT License$/gm)?.length, 3);
  assert.equal(licenses.match(/Permission is hereby granted/g)?.length, 3);
  assert.deepEqual(
    manifest.tools.map((tool) => tool.name),
    tools,
  );
  for (const tool of manifest.tools) {
    text(tool.description, 1024);
    assert(Buffer.byteLength(JSON.stringify(tool.parameters)) <= 16384, tool.name);
  }
});

function pointers(schema, path = '', result = {}) {
  if (!schema || typeof schema !== 'object') return result;
  for (const field of ['description', 'title']) {
    if (typeof schema[field] === 'string') (result[path] ??= {})[field] = schema[field];
  }
  for (const [key, child] of Object.entries(schema)) {
    const next = path + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1');
    if (
      ['properties', 'patternProperties', 'definitions', '$defs', 'dependentSchemas'].includes(key)
    ) {
      for (const [name, item] of Object.entries(child))
        pointers(item, next + '/' + name.replaceAll('~', '~0').replaceAll('/', '~1'), result);
    } else if (!['enum', 'examples', 'default', 'const'].includes(key))
      pointers(child, next, result);
  }
  return result;
}

test('Harken Studio translations match the declared tool and parameter pointers', () => {
  for (const locale of ['manifest', ...locales]) {
    const copy =
      locale === 'manifest' ? manifest : JSON.parse(read(manifest.locales[locale], 64 * 1024));
    assert.equal(copy.name, 'Harken Studio');
    assert.equal(copy.mainView.title, copy.name);
    text(copy.description, 300);
    text(copy.whenToUse, 300);
    if (locale === 'manifest') continue;
    if (locale === 'en') {
      assert.equal(copy.description, manifest.description);
      assert.equal(copy.whenToUse, manifest.whenToUse);
    }
    assert.deepEqual(Object.keys(copy.tools).sort(), [...tools].sort());
    for (const tool of manifest.tools) {
      const local = copy.tools[tool.name];
      text(local.description, 1024);
      const params = local.parameters ?? {};
      const fields = pointers(tool.parameters);
      assert.deepEqual(Object.keys(params).sort(), Object.keys(fields).sort(), tool.name);
      for (const [key, translations] of Object.entries(params)) {
        assert.deepEqual(Object.keys(translations).sort(), Object.keys(fields[key]).sort(), key);
        for (const [field, value] of Object.entries(translations))
          text(value, field === 'title' ? 256 : 1024);
      }
      if (locale === 'en') {
        assert.equal(local.description, tool.description);
        assert.deepEqual(params, fields);
      }
    }
  }
});

test('Harken Studio uses host language and local HTML entry scripts', () => {
  for (const path of files.keys()) {
    if (!/\.(?:js|cjs|html)$/.test(path)) continue;
    const source = read(path);
    assert.doesNotMatch(
      source,
      /\bnavigator\s*(?:\??\.\s*languages?\b|\[\s*["']languages?["']\s*\])/i,
    );
    if (path.endsWith('.html')) {
      const page = path.slice(0, -5);
      assert.equal(source.match(/<script\b/gi)?.length, 1);
      const script = source.match(
        /<script\s+type="module"\s+crossorigin\s+src="\.\/(ui\/[\w-]+\.js)"\s*>\s*<\/script>/i,
      );
      assert.equal(script?.[1], 'ui/' + page + '.js');
      assert(files.has(script[1]));
      assert.doesNotMatch(source, /\son\w+\s*=/i);
    }
  }
});

test('Harken Studio sandbox calls its packaged worker and reads a diagnostic by ID', async (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'harken-smoke-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const replies = [];
  const methods = [];
  let receive;
  function request({ method, params, callId }) {
    const child = spawnSync(execPath, [join(root, 'node', 'worker.cjs')], {
      cwd: temp,
      env: { LOCALAPPDATA: temp, CINDY_GHOST_ID: manifest.id },
      input: JSON.stringify({ jsonrpc: '2.0', id: callId, method, params }) + '\n',
      encoding: 'utf8',
      timeout: 5000,
    });
    assert.equal(child.status, 0);
    const response = JSON.parse(child.stdout);
    assert.equal(response.jsonrpc, '2.0');
    assert.equal(response.id, callId);
    methods.push(method);
    return Promise.resolve({ ok: true, result: response.result });
  }
  runInNewContext(
    read(manifest.entry),
    {
      cindy: {
        onHostMessage(handler) {
          receive = handler;
        },
        send(reply) {
          replies.push(reply);
        },
        node: { request },
      },
      crypto: webcrypto,
      TextEncoder,
      BroadcastChannel: class {},
      localStorage: { getItem: () => null },
    },
    { timeout: 5000 },
  );
  async function call(tool, args) {
    const callId = webcrypto.randomUUID();
    await receive({ type: 'tool-call', tool, args, callId });
    assert.equal(replies.length, 1);
    const reply = replies.pop();
    assert.equal(reply.type, 'tool-result');
    assert.equal(reply.callId, callId);
    return reply;
  }
  const health = await call('health_check', {});
  assert.equal(health.ok, true);
  assert.equal(health.result.status, 'ready');
  assert.equal(health.result.version, manifest.version);
  assert.equal(health.result.diagnostics.redacted, true);
  const failure = await call('health_check', { unexpected: true });
  assert.equal(failure.errorCode, 'INVALID_PARAMS');
  const diagnosticId = failure.message.match(/HSP-[a-f0-9-]{36}/)?.[0];
  assert.ok(diagnosticId);
  const query = await call('diagnostics_query', { diagnosticId });
  assert.equal(query.ok, true);
  assert.equal(query.result.diskUnavailable, false);
  assert.ok(
    query.result.records.some(
      (row) => row.diagnosticId === diagnosticId && row.code === failure.errorCode,
    ),
  );
  assert.deepEqual(methods, ['health_check', 'health_check', 'diagnostics/query']);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { estimateWorkload, suggestEffort, readAutoEffort, writeAutoEffort } = require('../cindy-antigravity-acp/agy-auto-effort.js');
const { createAutoEffort } = require('../cindy-antigravity-acp/agy-steering.js');

const options = (levels = ['low', 'medium', 'high']) => [{ type: 'select', id: 'thought_level', currentValue: 'medium',
  options: levels.map((value) => ({ value })) }];

test('auto effort is off by default and only explicit true enables it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-effort-'));
  try {
    assert.equal(readAutoEffort({ baseDir: dir }), false);
    assert.equal(writeAutoEffort(true, { baseDir: dir }).ok, true);
    assert.equal(readAutoEffort({ baseDir: dir }), true);
    writeAutoEffort(false, { baseDir: dir });
    assert.equal(readAutoEffort({ baseDir: dir }), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('small, medium and large first turns map to supported low, medium and high', () => {
  assert.equal(suggestEffort(estimateWorkload('Rename this variable').size, options()), 'low');
  assert.equal(suggestEffort(estimateWorkload('x'.repeat(3000)).size, options()), 'medium');
  assert.equal(suggestEffort(estimateWorkload('Refactor and migrate ' + 'x'.repeat(12000)).size, options()), 'high');
  assert.equal(suggestEffort('small', options(['low', 'medium'])), 'low');
  assert.equal(suggestEffort('large', options(['low', 'medium'])), 'medium');
});

test('models without effort or with malformed capabilities safely degrade', () => {
  assert.equal(suggestEffort('large', []), undefined);
  assert.equal(suggestEffort('large', null), undefined);
  assert.equal(suggestEffort('large', [{ type: 'select', id: 'model', options: [{ value: 'x' }] }]), undefined);
  assert.equal(suggestEffort('large', options(['minimal', 'max'])), 'max');
});

test('an explicit session effort wins over the suggestion', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-override-'));
  try {
    const base = path.join(dir, 'cindy-antigravity-acp');
    fs.mkdirSync(base, { recursive: true });
    writeAutoEffort(true, { baseDir: base });
    const relay = createAutoEffort({ env: { XDG_CONFIG_HOME: dir }, platform: 'linux' });
    const message = { method: 'session/new', params: {}, result: { sessionId: 's', configOptions: options() } };
    relay.opened(message, 'session/new');
    relay.request({ method: 'session/set_config_option', params: { sessionId: 's', configId: 'thought_level', value: 'max' } });
    assert.equal(relay.beforePrompt({ method: 'session/prompt', params: { sessionId: 's', prompt: 'x'.repeat(12000) } }), null);
    const second = createAutoEffort({ env: { XDG_CONFIG_HOME: dir }, platform: 'linux' });
    second.opened(message, 'session/new');
    assert.equal(second.beforePrompt({ method: 'session/prompt', params: { sessionId: 's', prompt: 'hello' } }).params.value, 'low');
    assert.equal(second.beforePrompt({ method: 'session/prompt', params: { sessionId: 's', prompt: 'next turn' } }), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('workload estimation tolerates abnormal input deterministically', () => {
  for (const value of [undefined, null, 42, {}, '', 'x'.repeat(200000)]) {
    const first = estimateWorkload(value);
    assert.deepEqual(first, estimateWorkload(value));
    assert.ok(['small', 'medium', 'large'].includes(first.size));
    assert.ok(first.chars <= 100000);
  }
});

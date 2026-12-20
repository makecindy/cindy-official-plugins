import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

test('sync-cli --check compares every generated file offline and writes neither checkout', t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'play-sync-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'cli');
  const alias = path.join(root, 'alias');
  for (const dir of ['cli/tools/cli', 'cli/games', 'cli/sdk', 'cli/locales', 'scripts', 'node']) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  }
  fs.symlinkSync(repo, alias, 'junction');
  const script = path.join(root, 'scripts/sync-cli.mjs');
  fs.copyFileSync(new URL('../taptap-play/scripts/sync-cli.mjs', import.meta.url), script);
  const write = (file, data) => fs.writeFileSync(path.join(root, file), data);
  write('cli/tools/cli/pack.mjs', `
    export function packCli({ entry, entrySource, requirePublic, commonJS }) {
      if (!requirePublic && !commonJS && !entrySource) throw Error('Expected in-memory host entry');
      return { code: JSON.stringify([entry, entrySource, requirePublic, commonJS]), version: 'fixture' };
    }
  `);
  write('cli/games/registry.json', '{"categories":[]}');
  write('cli/locales/en.json', '{}');
  write('cli/locales/zh-CN.json', '{}');
  write('cli/sdk/i18n.js', '// sdk');
  write('binary-dependencies.json', '{"dependencies":[]}');
  const run = (...args) => spawnSync(process.execPath, [script, '--repo', ...args], { encoding: 'utf8' });
  const init = run(repo);
  assert.equal(init.status, 0, init.stderr);
  fs.unlinkSync(path.join(root, 'binary-dependencies.json')); // Checking must not even start vendor sync.
  const clean = run(alias, '--check');
  assert.equal(clean.status, 0, clean.stderr);
  const files = ['cover.cjs', 'policy.cjs', 'play-host.mjs', 'game-i18n.js', 'categories.json'];
  for (const file of files) write('node/' + file, 'stale');
  fs.unlinkSync(path.join(root, 'node/taptap-play.mjs'));
  const drift = run(alias, '--check');
  assert.equal(drift.status, 1);
  for (const file of [...files, 'taptap-play.mjs']) assert.ok(drift.stderr.includes('node/' + file), drift.stderr);
  assert.deepEqual(fs.readdirSync(path.join(root, 'node')).sort(), files.sort());
  for (const file of files) assert.equal(fs.readFileSync(path.join(root, 'node', file), 'utf8'), 'stale');
});

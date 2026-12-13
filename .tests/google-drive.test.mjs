// Run the four-package shared runtime contracts through the per-plugin CI gate.
import './google-account-metadata.test.mjs';
import './google-workspace-tool-schema.test.mjs';
import './google-workspace-worker-paths.test.mjs';

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

test('google_drive_run distinguishes command, workspace and execution failures without exposing inputs', {
  skip: process.platform === 'win32' && 'fixture gog uses a POSIX shebang',
  timeout: 15000,
}, async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'drive-test-')));
  const workspace = path.join(root, 'workspace');
  const workerPath = path.join(root, 'node/gog.cjs');
  const binary = path.join(root, 'vendor/gog', process.platform + '-' + (process.arch === 'x64' ? 'amd64' : process.arch));
  fs.mkdirSync(workspace);
  fs.mkdirSync(path.dirname(workerPath));
  fs.mkdirSync(path.dirname(binary), { recursive: true });
  fs.copyFileSync(new URL('../google-drive/node/gog.cjs', import.meta.url), workerPath);
  fs.writeFileSync(binary, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('schema')) {
  console.log(JSON.stringify({command: {name:'drive', flags:[], subcommands:[{name:'download',flags:[{name:'out'}]}]}}));
} else if (args[args.indexOf('download') + 1] === 'fixture-file-id') {
  fs.writeFileSync(args.find(arg => arg.startsWith('--out=')).slice(6), Buffer.from([0, 255, 42, 128]));
  console.log('{}');
} else {
  console.error(process.env.GOG_ACCESS_TOKEN, process.cwd(), args.join(' '));
  process.exitCode = 1;
}
`, { mode: 0o700 });
  const worker = spawn(process.execPath, [workerPath], { stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(worker, 'close');
  t.after(async () => {
    worker.stdin.end();
    await closed;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const lines = readline.createInterface({ input: worker.stdout })[Symbol.asyncIterator]();
  let handler;
  let receipt;
  runInNewContext(fs.readFileSync(new URL('../google-drive/main.js', import.meta.url), 'utf8'), {
    fetch: async (url) => ({ ok: true, json: async () => url === '/oauth'
      ? [{ key: 'google_drive_account', clientConfigured: true, accounts: [{id:'fixture-account', status:'connected'}] }] : {} }),
    cindy: {
      onHostMessage(callback) { handler = callback; },
      send(message) { receipt = message; },
      node: { async request({ method, params }) {
        worker.stdin.write(JSON.stringify({ id: 1, method, params, cindy: { secrets: { gog_access_token: 'fixture-token' } } }) + '\n');
        return { ok: true, result: JSON.parse((await lines.next()).value).result };
      } },
    },
  });
  const session = { workdir: workspace, workdir_is_local: true, workdir_is_read_only: false };
  async function run(args, session_context = session) {
    receipt = undefined;
    await handler({ type: 'tool-call', tool: 'google_drive_run', callId: 'fixture-call', args: { ...args, session_context } });
    return receipt;
  }
  const download = { command: ['download'], arguments: ['fixture-file-id'], options: { out: 'result.bin' } };
  async function fails(args, expected, context) {
    const result = await run(args, context);
    assert.equal(result.ok, false);
    assert.match(result.message, expected);
    assert.doesNotMatch(result.message, /fixture-|result\.bin|missing-parent/);
    assert.equal(result.message.includes(root), false);
  }
  await fails({ command: ['download', 'fixture-file-id'], options: download.options }, /^\[not_executed\] Invalid command path.*arguments/);
  await fails(download, /^\[not_executed\].*explicit local workspace/, { ...session, workdir_is_local: false });
  await fails(download, /^\[not_executed\].*workspace directory is unavailable/, { ...session, workdir: path.join(root, 'missing-parent') });
  await fails({ ...download, options: { out: 'missing-parent/result.bin' } }, /^\[not_executed\].*parent directory is unavailable/);
  await fails({ ...download, options: { out: '../result.bin' } }, /^\[not_executed\].*inside the current workspace/);
  await fails(download, /^\[not_executed\].*readonly/, { ...session, workdir_is_read_only: true });
  await fails({ ...download, arguments: ['fixture-failing-id'] }, /^\[unknown\] gog failed/);
  assert.equal(fs.existsSync(path.join(workspace, 'result.bin')), false);
  assert.equal((await run(download)).ok, true);
  assert.deepEqual(fs.readFileSync(path.join(workspace, 'result.bin')), Buffer.from([0, 255, 42, 128]));
});

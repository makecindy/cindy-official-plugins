import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const plugin = path.join(root, 'google-gmail');
const json = filename => JSON.parse(fs.readFileSync(path.join(plugin, filename), 'utf8'));

function pluginSourceFiles(dir, prefix = '') {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...pluginSourceFiles(full, rel));
    else if (entry.isFile()) files.push(rel);
  }
  return files;
}

test('google-gmail ships pure JS with no binary dependencies or gog artifacts', () => {
  const files = pluginSourceFiles(plugin);
  assert.equal(files.includes('binary-dependencies.json'), false);
  assert.equal(files.some(file => file.startsWith('vendor/')), false);
  assert.equal(files.some(file => /gog/i.test(file)), false);
  assert.ok(files.includes('node/gmail.cjs'));
  assert.ok(files.includes('node/mailMime.cjs'));
});

test('google-gmail packages without binary downloads and boots the packaged REST worker', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-gmail-package-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const fixture = path.join(directory, 'source');
  fs.mkdirSync(fixture);
  const git = (...args) => execFileSync('git', args, { cwd: fixture, encoding: 'utf8' }).trim();
  git('init', '-q');
  const commit = () => git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false',
    '-c', 'user.name=Packaging Fixture', '-c', 'user.email=fixture@example.test', 'commit', '--allow-empty', '-qm', 'fixture');
  commit();
  const base = git('rev-parse', 'HEAD');
  const sourceFiles = pluginSourceFiles(plugin).map(file => `google-gmail/${file}`);
  for (const file of [...sourceFiles, 'LICENSE', 'NOTICE', 'TRADEMARKS.md', 'TRADEMARKS.zh-CN.md']) {
    const target = path.join(fixture, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(root, file), target);
  }
  git('add', '.');
  commit();
  execFileSync('node', [path.join(root, '.github/scripts/check-source-size.mjs'), base], { cwd: fixture, stdio: 'pipe' });
  const output = path.join(directory, 'google-gmail-' + json('ghost.json').version + '.cindy');
  execFileSync('bash', [path.join(root, '.github/scripts/package-plugin.sh'), 'google-gmail', output], {
    cwd: fixture, stdio: 'pipe', timeout: 60_000,
  });
  const stats = fs.statSync(output);
  assert.ok(stats.size > 0 && stats.size < 512 * 1024, `expected compact pure-JS package, got ${stats.size} bytes`);
  const unzipped = path.join(directory, 'unpacked');
  execFileSync('unzip', ['-q', output, '-d', unzipped]);
  assert.equal(fs.existsSync(path.join(unzipped, 'vendor')), false);
  assert.equal(fs.existsSync(path.join(unzipped, 'node/gmail.cjs')), true);

  const worker = spawn(process.execPath, [path.join(unzipped, 'node/gmail.cjs')], { stdio: ['pipe', 'pipe', 'pipe'] });
  const closed = once(worker, 'close');
  let stdout = '';
  let stderr = '';
  const timer = setTimeout(() => worker.kill('SIGKILL'), 15_000);
  worker.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  worker.stdout.setEncoding('utf8').on('data', chunk => {
    stdout += chunk;
    if (stdout.includes('\n')) worker.stdin.end();
  });
  worker.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'gmail', params: { action: 'search' } }) + '\n');
  try {
    const [code] = await closed;
    assert.equal(code, 0, stderr);
    const response = JSON.parse(stdout.trim());
    assert.equal(response.id, 1);
    assert.equal(response.result.ok, false);
    assert.equal(response.result.execution, 'not_executed');
    assert.match(response.result.message, /No Host-issued account token/);
  } finally {
    clearTimeout(timer);
    if (worker.exitCode === null) worker.kill('SIGKILL');
  }
});

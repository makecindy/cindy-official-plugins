import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createWorktreeCleanerEngine, parsePorcelainWorktrees, isPreciousName } = require('../worktree-cleaner/node/engine.cjs');

function git(args, cwd) {
  return execFileSync(
    'git',
    ['-c', 'user.name=Test User', '-c', 'user.email=test@example.test', '-c', 'commit.gpgsign=false', ...args],
    { cwd, encoding: 'utf8' },
  ).trim();
}

function setupFixtureRepo(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-wt-cleaner-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const homeDir = path.join(root, 'home');
  const trashDir = path.join(root, 'trash');
  const remoteBare = path.join(root, 'remote.git');
  const mainRepo = path.join(homeDir, 'Projects', 'demo-app');
  const codexRoot = path.join(homeDir, '.codex', 'worktrees');

  fs.mkdirSync(mainRepo, { recursive: true });
  fs.mkdirSync(codexRoot, { recursive: true });

  git(['init', '--bare', '--initial-branch=main', remoteBare], root);
  git(['init', '--initial-branch=main'], mainRepo);
  fs.writeFileSync(path.join(mainRepo, 'index.js'), 'console.log("hello");\n');
  git(['add', 'index.js'], mainRepo);
  git(['commit', '-m', 'initial commit'], mainRepo);
  git(['remote', 'add', 'origin', remoteBare], mainRepo);
  git(['push', '-u', 'origin', 'main'], mainRepo);

  const safeWt = path.join(codexRoot, 'wt-safe');
  git(['worktree', 'add', '-b', 'feat/safe', safeWt, 'main'], mainRepo);
  git(['push', '-u', 'origin', 'feat/safe'], safeWt);
  fs.mkdirSync(path.join(safeWt, 'node_modules', 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(safeWt, 'node_modules', 'pkg', 'bundle.js'), 'x'.repeat(2048));

  const dirtyWt = path.join(codexRoot, 'wt-dirty');
  git(['worktree', 'add', '-b', 'feat/dirty', dirtyWt, 'main'], mainRepo);
  fs.writeFileSync(path.join(dirtyWt, 'index.js'), 'console.log("modified");\n');
  fs.writeFileSync(path.join(dirtyWt, '.env.local'), 'API_BASE=https://api.example.test\n');

  const unpushedWt = path.join(codexRoot, 'wt-unpushed');
  git(['worktree', 'add', '-b', 'feat/unpushed', unpushedWt, 'main'], mainRepo);
  fs.writeFileSync(path.join(unpushedWt, 'feature.js'), 'export const v = 1;\n');
  git(['add', 'feature.js'], unpushedWt);
  git(['commit', '-m', 'local unpushed work'], unpushedWt);

  const engine = createWorktreeCleanerEngine({
    homeDir,
    trashDir,
    agentRoots: [codexRoot],
    projectParents: [path.join(homeDir, 'Projects')],
  });

  return { root, homeDir, trashDir, mainRepo, safeWt, dirtyWt, unpushedWt, engine };
}

function sameRealPath(a, b) {
  const norm = (p) => {
    try {
      return fs.realpathSync(p);
    } catch (_) {
      return path.resolve(p);
    }
  };
  return norm(a) === norm(b);
}

test('classifies safe, dirty, and unpushed linked worktrees while excluding primary checkout', async (t) => {
  const { mainRepo, safeWt, dirtyWt, unpushedWt, engine } = setupFixtureRepo(t);
  const scan = await engine.scanAll();

  assert.equal(scan.ok, true);
  assert.equal(scan.summary.totalCount, 3);
  assert.equal(scan.summary.safeCount, 1);
  assert.equal(scan.summary.dirtyCount, 1);
  assert.equal(scan.summary.unpushedCount, 1);
  assert.equal(scan.items.some((x) => sameRealPath(x.path, mainRepo)), false);

  const safeItem = scan.items.find((x) => sameRealPath(x.path, safeWt));
  assert.ok(safeItem);
  assert.equal(safeItem.source, 'Codex');
  assert.ok(safeItem.cacheBytes >= 2048);

  const dirtyItem = scan.items.find((x) => sameRealPath(x.path, dirtyWt));
  assert.ok(dirtyItem);
  assert.equal(dirtyItem.precious.some((p) => p.name === '.env.local'), true);

  const unpushedItem = scan.items.find((x) => sameRealPath(x.path, unpushedWt));
  assert.ok(unpushedItem);
  assert.equal(unpushedItem.unpushedCount, 1);
});

test('slims regenerable caches without touching source files or following symlinks outside worktree', async (t) => {
  const { root, safeWt, trashDir, engine } = setupFixtureRepo(t);
  const outsideDir = path.join(root, 'outside-keep');
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, 'important.txt'), 'must survive');
  fs.symlinkSync(outsideDir, path.join(safeWt, 'dist'));

  const slimmed = await engine.slimCaches(safeWt);
  assert.equal(slimmed.ok, true);
  assert.equal(slimmed.count, 1);
  assert.equal(fs.existsSync(path.join(safeWt, 'node_modules')), false);
  assert.equal(fs.existsSync(path.join(safeWt, 'index.js')), true);
  assert.equal(fs.existsSync(path.join(outsideDir, 'important.txt')), true);
  assert.ok(fs.readdirSync(trashDir).length >= 1);
});

test('backs up untracked config files without overwriting existing files in main repo', async (t) => {
  const { mainRepo, dirtyWt, engine } = setupFixtureRepo(t);
  const first = await engine.backupPreciousFiles(dirtyWt);
  assert.equal(first.copied, 1);
  assert.equal(fs.readFileSync(path.join(mainRepo, '.env.local'), 'utf8'), 'API_BASE=https://api.example.test\n');

  fs.writeFileSync(path.join(dirtyWt, '.env.local'), 'CHANGED=true\n');
  const second = await engine.backupPreciousFiles(dirtyWt);
  assert.equal(second.copied, 0);
  assert.equal(second.skipped, 1);
  assert.equal(fs.readFileSync(path.join(mainRepo, '.env.local'), 'utf8'), 'API_BASE=https://api.example.test\n');
});

test('refuses primary checkout, option-injected paths, and dirty/unpushed worktrees by default', async (t) => {
  const { mainRepo, safeWt, dirtyWt, unpushedWt, trashDir, engine } = setupFixtureRepo(t);

  await assert.rejects(() => engine.cleanWorktrees({ paths: [mainRepo] }), /Primary repository checkout/);
  await assert.rejects(() => engine.cleanWorktrees({ paths: ['--upload-pack=evil'] }), /Invalid worktree path/);
  await assert.rejects(() => engine.cleanWorktrees({ paths: [dirtyWt] }), /Refused to clean/);
  await assert.rejects(() => engine.cleanWorktrees({ paths: [unpushedWt] }), /Refused to clean/);

  const cleanedSafe = await engine.cleanWorktrees({ paths: [safeWt] });
  assert.equal(cleanedSafe.removed, 1);
  assert.equal(fs.existsSync(safeWt), false);
  assert.ok(fs.readdirSync(trashDir).some((name) => name.startsWith('wt-safe')));

  const forcedDirty = await engine.cleanWorktrees({ paths: [dirtyWt], allowDirtyOrUnpushed: true });
  assert.equal(forcedDirty.removed, 1);
  assert.equal(fs.existsSync(dirtyWt), false);
});

test('pushes unpushed linked branch safely and turns worktree status into safe', async (t) => {
  const { unpushedWt, engine } = setupFixtureRepo(t);
  const pushed = await engine.pushBranch(unpushedWt);
  assert.equal(pushed.ok, true);
  assert.equal(pushed.branch, 'feat/unpushed');
  const afterItem = pushed.scan.items.find((x) => sameRealPath(x.path, unpushedWt));
  assert.ok(afterItem);
  assert.equal(afterItem.status, 'safe');
});

test('parses porcelain output and excludes template env files from precious list', () => {
  const parsed = parsePorcelainWorktrees('worktree /tmp/main\nHEAD abcdef1234567\nbranch refs/heads/main\n\nworktree /tmp/wt\nHEAD 1234567abcdef\ndetached\n');
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].branch, 'main');
  assert.equal(parsed[1].detached, true);
  assert.equal(isPreciousName('.env.example'), false);
  assert.equal(isPreciousName('.env.production'), true);
});

test('never treats dist/build dirs containing tracked or un-ignored source files as slimmable caches', async (t) => {
  const { safeWt, engine } = setupFixtureRepo(t);
  fs.mkdirSync(path.join(safeWt, 'build', 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(safeWt, 'build', 'scripts', 'deploy.sh'), '#!/bin/sh\necho deploy\n');
  git(['add', 'build/scripts/deploy.sh'], safeWt);
  git(['commit', '-m', 'add tracked build script'], safeWt);
  git(['push'], safeWt);

  fs.mkdirSync(path.join(safeWt, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(safeWt, 'dist', 'manual.js'), 'export const keep = true;\n');

  const scan = await engine.scanAll();
  const item = scan.items.find((x) => sameRealPath(x.path, safeWt));
  assert.ok(item);
  assert.equal(item.caches.some((c) => c.name === 'build' || c.name === 'dist'), false);

  await engine.slimCaches(safeWt);
  assert.equal(fs.existsSync(path.join(safeWt, 'build', 'scripts', 'deploy.sh')), true);
  assert.equal(fs.existsSync(path.join(safeWt, 'dist', 'manual.js')), true);
});

test('preserves symbolic links verbatim during cross-device EXDEV Trash copy', async (t) => {
  const { root, homeDir, trashDir, mainRepo, safeWt } = setupFixtureRepo(t);
  const targetFile = path.join(safeWt, 'index.js');
  fs.symlinkSync('index.js', path.join(safeWt, 'index-link.js'));
  fs.symlinkSync('does-not-exist', path.join(safeWt, 'dangling-link'));
  git(['add', 'index-link.js', 'dangling-link'], safeWt);
  git(['commit', '-m', 'add tracked symlinks'], safeWt);
  git(['push'], safeWt);

  const exdevEngine = createWorktreeCleanerEngine({
    homeDir,
    trashDir,
    agentRoots: [path.join(homeDir, '.codex', 'worktrees')],
    projectParents: [path.join(homeDir, 'Projects')],
    forceCrossDeviceCopy: true,
  });

  const res = await exdevEngine.cleanWorktrees({ paths: [safeWt] });
  assert.equal(res.removed, 1);
  assert.equal(fs.existsSync(safeWt), false);
  const trashedDir = path.join(trashDir, fs.readdirSync(trashDir).find((n) => n.startsWith('wt-safe')));
  assert.equal(fs.lstatSync(path.join(trashedDir, 'index-link.js')).isSymbolicLink(), true);
  assert.equal(fs.readlinkSync(path.join(trashedDir, 'index-link.js')), 'index.js');
  assert.equal(fs.lstatSync(path.join(trashedDir, 'dangling-link')).isSymbolicLink(), true);
  assert.equal(fs.readlinkSync(path.join(trashedDir, 'dangling-link')), 'does-not-exist');
  assert.ok(fs.existsSync(targetFile) === false);
  assert.ok(fs.existsSync(mainRepo));
  assert.ok(root);
});

test('marks detached HEAD with unpushed commits as unpushed and refuses default clean', async (t) => {
  const { homeDir, trashDir, mainRepo, engine } = setupFixtureRepo(t);
  const detachedWt = path.join(homeDir, '.codex', 'worktrees', 'wt-detached');
  git(['worktree', 'add', '--detach', detachedWt, 'main'], mainRepo);
  fs.writeFileSync(path.join(detachedWt, 'detached-work.txt'), 'important local commit\n');
  git(['add', 'detached-work.txt'], detachedWt);
  git(['commit', '-m', 'detached unpushed commit'], detachedWt);

  const scan = await engine.scanAll();
  const item = scan.items.find((x) => sameRealPath(x.path, detachedWt));
  assert.ok(item);
  assert.equal(item.detached, true);
  assert.equal(item.status, 'unpushed');
  assert.ok(item.unpushedCount >= 1);

  await assert.rejects(() => engine.cleanWorktrees({ paths: [detachedWt] }), /Refused to clean/);
  assert.equal(fs.existsSync(detachedWt), true);
  assert.ok(trashDir);
});

test('protects a detached worktree with a unique commit when there are no remote refs', async (t) => {
  const { homeDir, mainRepo, safeWt, engine } = setupFixtureRepo(t);
  git(['remote', 'remove', 'origin'], mainRepo);
  const detachedWt = path.join(homeDir, '.codex', 'worktrees', 'wt-local-only');
  git(['worktree', 'add', '--detach', detachedWt, 'main'], mainRepo);
  fs.writeFileSync(path.join(detachedWt, 'index.js'), 'console.log("local only");\n');
  git(['commit', '-am', 'worktree-only change'], detachedWt);
  const localHead = git(['rev-parse', 'HEAD'], detachedWt);
  git(['commit', '--allow-empty', '-m', 'advance main'], mainRepo);

  const { items } = await engine.scanAll();
  const detached = items.find((item) => sameRealPath(item.path, detachedWt));
  assert.equal(detached?.status, 'unpushed');
  assert.equal(detached.unpushedCount, 1);
  assert.equal(items.find((item) => sameRealPath(item.path, safeWt))?.status, 'safe');
  await assert.rejects(() => engine.cleanWorktrees({ paths: [detachedWt] }), /Refused to clean/);
  assert.equal(git(['rev-parse', 'HEAD'], detachedWt), localHead);
});

test('refuses cleanup when there are no remote refs and the primary HEAD cannot be resolved', async (t) => {
  const { mainRepo, unpushedWt, engine } = setupFixtureRepo(t);
  git(['remote', 'remove', 'origin'], mainRepo);
  git(['switch', '--orphan', 'unborn'], mainRepo);

  const { items } = await engine.scanAll();
  assert.equal(items.find((item) => sameRealPath(item.path, unpushedWt))?.status, 'unknown');
  await assert.rejects(() => engine.cleanWorktrees({ paths: [unpushedWt] }), /could not be verified/);
});

test('fails closed as unknown when git status fails and includes staged diff in inspectDiff', async (t) => {
  const { homeDir, trashDir, safeWt, dirtyWt } = setupFixtureRepo(t);

  const failingEngine = createWorktreeCleanerEngine({
    homeDir,
    trashDir,
    agentRoots: [path.join(homeDir, '.codex', 'worktrees')],
    projectParents: [path.join(homeDir, 'Projects')],
    gitRunner: (args, cwd, timeout, realRun) => {
      if (args[0] === 'status') {
        return Promise.resolve({ ok: false, code: 128, stdout: '', stderr: 'simulated git status timeout' });
      }
      return realRun(args, cwd, timeout);
    },
  });

  const scan = await failingEngine.scanAll();
  const safeItem = scan.items.find((x) => sameRealPath(x.path, safeWt));
  assert.ok(safeItem);
  assert.equal(safeItem.status, 'unknown');
  await assert.rejects(() => failingEngine.cleanWorktrees({ paths: [safeWt] }), /Refused to clean/);
  await assert.rejects(() => failingEngine.slimCaches(safeWt), /Git inspection failed/);

  // Staged changes in dirtyWt must appear in inspectDiff
  git(['add', 'index.js'], dirtyWt);
  const realEngine = createWorktreeCleanerEngine({
    homeDir,
    trashDir,
    agentRoots: [path.join(homeDir, '.codex', 'worktrees')],
    projectParents: [path.join(homeDir, 'Projects')],
  });
  const diff = await realEngine.inspectDiff(dirtyWt);
  assert.equal(diff.inspectError, null);
  assert.match(diff.diffText, /console\.log\("modified"\)/);
});

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { packageChanged } from '../.github/scripts/plugin-release-scope.mjs';

const workflowRoot = new URL('../.github/workflows/', import.meta.url);
const globalWorkflow = readFileSync(
  new URL('publish-cindy-plugins-global.yml', workflowRoot),
  'utf8',
);
const prWorkflow = readFileSync(new URL('pr-verify.yml', workflowRoot), 'utf8');
const guidanceWorkflow = readFileSync(new URL('pr-guidance.yml', workflowRoot), 'utf8');
const scopeScript = path.resolve(import.meta.dirname, '../.github/scripts/plugin-release-scope.mjs');

function runScope(t, cwd, event, before, after, publishAll = '', badSummary = false, publishPlugins = '') {
  const run = mkdtempSync(path.join(os.tmpdir(), 'cindy-release-scope-'));
  t.after(() => rmSync(run, { recursive: true, force: true }));
  const output = path.join(run, 'output');
  const summary = path.join(run, 'summary');
  const log = execFileSync(process.execPath, [scopeScript], {
    cwd, encoding: 'utf8',
    env: { ...process.env, EVENT_NAME: event, BEFORE_SHA: before, AFTER_SHA: after,
      PUBLISH_ALL: publishAll, PUBLISH_PLUGINS: publishPlugins,
      GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: badSummary ? run : summary },
  });
  const plugins = JSON.parse(readFileSync(output, 'utf8').trim().replace(/^plugins=/, ''));
  return { log, directories: plugins.map(p => p.directory), summary: existsSync(summary) ? readFileSync(summary, 'utf8') : '' };
}

function runScopeRaw(t, cwd, event, before, after, publishAll = '', publishPlugins = '') {
  const run = mkdtempSync(path.join(os.tmpdir(), 'cindy-release-scope-raw-'));
  t.after(() => rmSync(run, { recursive: true, force: true }));
  const output = path.join(run, 'output');
  const summary = path.join(run, 'summary');
  return spawnSync(process.execPath, [scopeScript], {
    cwd, encoding: 'utf8',
    env: { ...process.env, EVENT_NAME: event, BEFORE_SHA: before, AFTER_SHA: after,
      PUBLISH_ALL: publishAll, PUBLISH_PLUGINS: publishPlugins,
      GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary },
  });
}

test('changed-plugin detection uses the merge parents even when event base is stale', (t) => {
  const fixture = mkdtempSync(path.join(os.tmpdir(), 'cindy-plugin-pr-diff-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: fixture, encoding: 'utf8' }).trim();
  const commit = () => {
    git('add', '.');
    git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  const write = (file, content) => {
    const target = path.join(fixture, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  };
  git('init', '-q', '-b', 'main');
  cpSync(new URL('../.github/scripts', import.meta.url), path.join(fixture, '.github/scripts'), { recursive: true });
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.test');
  write('base-only/ghost.json', '{}');
  write('pr-changed/ghost.json', '{}');
  write('LICENSE', 'fixture license');
  const staleBase = commit();
  git('checkout', '-qb', 'feature');
  write('README.md', 'documentation-only PR');
  const head = commit();
  git('checkout', '-q', 'main');
  write('base-only/main.js', '// upstream-only change');
  const base = commit();
  git('checkout', '-q', 'feature');

  const step = prWorkflow.match(/      - name: Detect changed plugin directories\n([\s\S]*?)(?=\n      - name:)/)?.[1];
  assert.ok(step, 'workflow must contain the changed-plugin detector');
  const source = step.split('        run: |\n')[1];
  assert.ok(source, 'detector must contain an executable shell script');
  const script = source.split('\n').map((line) => line.replace(/^          /, '')).join('\n');
  let mergeNumber = 0;
  const detect = (prHead) => {
    git('checkout', '-qb', `merge-${++mergeNumber}`, base);
    git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'merge', '--no-ff', '-qm', 'PR merge result', prHead);
    const run = mkdtempSync(path.join(os.tmpdir(), 'cindy-plugin-pr-output-'));
    t.after(() => rmSync(run, { recursive: true, force: true }));
    const output = path.join(run, 'output');
    const scriptPath = path.join(run, 'detect.sh');
    writeFileSync(scriptPath, script);
    execFileSync('bash', [scriptPath], {
      cwd: fixture,
      encoding: 'utf8',
      env: { ...process.env, BASE_SHA: staleBase, HEAD_SHA: prHead, RUNNER_TEMP: run, GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: path.join(run, 'summary') },
    });
    git('checkout', '-q', 'feature');
    return JSON.parse(readFileSync(output, 'utf8').trim().replace(/^plugins=/, ''));
  };

  assert.deepEqual(detect(head), [], 'a documentation-only PR must not include a base-only plugin change');
  write('TRADEMARKS.md', 'plugin icon');
  write('TRADEMARKS.zh-CN.md', '插件图标');
  assert.deepEqual(detect(commit()), [], 'trademark updates alone must not select any plugins');
  write('pr-changed/main.js', '// PR plugin change');
  assert.deepEqual(detect(commit()), [{ directory: 'pr-changed' }], 'a PR plugin change must still require verification');
  write('LICENSE', 'changed shared package license');
  write('NOTICE', 'new notice');
  assert.deepEqual(detect(commit()), [{ directory: 'pr-changed' }], 'root files must not expand verification to unrelated plugins');

  const contractStep = prWorkflow.match(/      - name: Validate official plugin publish contract\n([\s\S]*?)(?=\n      - name:)/)?.[1];
  assert.ok(contractStep, 'workflow must contain the package contract gate');
  assert.ok(contractStep.includes('test "$(git rev-parse HEAD^2)" = "${HEAD_SHA}"'));
  assert.ok(contractStep.includes('export BASE_SHA="$(git rev-parse HEAD^1)"'));
  assert.doesNotMatch(prWorkflow, /github\.event\.pull_request\.base\.sha/);
});

test('technical PR checks do not depend on editable prose or contributor identity', () => {
  // Retargeting emits edited: keep validation for the new merge result.
  // Required jobs must not turn green merely because prose was edited.
  assert.match(prWorkflow, /^      - edited$/m);
  assert.doesNotMatch(prWorkflow, /pull_request\.(?:body|author_association|user\.login)/);
  assert.doesNotMatch(prWorkflow, /Require Cindy device verification|Skipping Cindy device/);
  assert.match(prWorkflow, /node --test \.tests\/plugin-contract\.test\.mjs/);
  assert.match(prWorkflow, /name: Dry-run plugin packaging/);
});

test('PR verification artifacts are scoped, pinned and available for runtime review', () => {
  const upload = prWorkflow.split('      - name: Upload PR verification packages\n')[1]?.split('\n      - name: ')[0];
  assert.ok(upload);
  assert.match(upload, /if: \$\{\{ steps\.changes\.outputs\.plugins != '\[\]' \}\}/);
  assert.match(upload, /actions\/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02/);
  assert.match(upload, /path: \$\{\{ steps\.packages\.outputs\.directory \}\}\//);
  assert.match(upload, /name: pr-plugins-.*pull_request\.number.*pull_request\.head\.sha.*github\.run_id.*github\.run_attempt/);
  assert.match(upload, /if-no-files-found: error/);
  assert.match(upload, /retention-days: 7/);
  assert.match(upload, /compression-level: 0/);
  assert.doesNotMatch(upload, /always\(|continue-on-error/);
  assert.ok(prWorkflow.indexOf('name: Dry-run plugin packaging') < prWorkflow.indexOf('name: Upload PR verification packages'));
  assert.doesNotMatch(prWorkflow, /pull_request_target|id-token: write|secrets\./);
  for (const publisher of [globalWorkflow]) {
    assert.doesNotMatch(publisher, /pr-plugins-|workflow_run:/);
  }
});

test('PR packaging stages only complete packages with matching hash and merge identity', (t) => {
  const fixture = mkdtempSync(path.join(os.tmpdir(), 'cindy-pr-artifact-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const build = path.join(fixture, 'build');
  mkdirSync(build);
  cpSync(new URL('../.github/scripts', import.meta.url), path.join(build, '.github/scripts'), { recursive: true });
  for (const name of ['LICENSE', 'NOTICE', 'TRADEMARKS.md', 'TRADEMARKS.zh-CN.md']) {
    writeFileSync(path.join(build, name), 'fixture legal text');
  }
  for (const directory of ['first-plugin', 'second-plugin']) {
    mkdirSync(path.join(build, directory));
    writeFileSync(path.join(build, directory, 'ghost.json'), JSON.stringify({ id: directory, entry: 'main.js' }));
    writeFileSync(path.join(build, directory, 'main.js'), '// base');
  }
  const git = (...args) => execFileSync('git', args, { cwd: build, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.test');
  const commit = () => {
    git('add', '.');
    git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  const base = commit();
  git('checkout', '-qb', 'feature');
  writeFileSync(path.join(build, 'first-plugin/main.js'), '// changed');
  const head = commit();
  git('checkout', '-q', 'main');
  git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'merge', '--no-ff', '-qm', 'merge fixture', head);
  const merge = git('rev-parse', 'HEAD');
  const step = prWorkflow.split('      - name: Dry-run plugin packaging\n')[1].split('\n      - name: ')[0];
  const script = step.split('        run: |\n')[1].split('\n').map(line => line.replace(/^          /, '')).join('\n');
  // A similarly named unrelated temp file must never be included in the upload root.
  writeFileSync(path.join(fixture, 'unrelated.cindy'), 'unrelated');
  const output = path.join(fixture, 'output');
  const env = { ...process.env, RUNNER_TEMP: fixture, GITHUB_OUTPUT: output, HEAD_SHA: head,
    PLUGINS: JSON.stringify([{ directory: 'first-plugin' }, { directory: 'second-plugin' }]) };
  const scriptPath = path.join(fixture, 'package.sh');
  writeFileSync(scriptPath, script);
  const run = () => spawnSync('bash', ['-e', '-o', 'pipefail', scriptPath], { cwd: build, env, encoding: 'utf8' });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const staged = readFileSync(output, 'utf8').trim().replace(/^directory=/, '');
  assert.deepEqual(readdirSync(staged).sort(), ['first-plugin', 'second-plugin']);
  for (const directory of ['first-plugin', 'second-plugin']) {
    const dir = path.join(staged, directory);
    assert.deepEqual(readdirSync(dir).sort(), ['plugin.cindy', 'plugin.cindy.sha256', 'source.json']);
    const hash = createHash('sha256').update(readFileSync(path.join(dir, 'plugin.cindy'))).digest('hex');
    assert.ok([`${hash}  plugin.cindy\n`, `${hash} *plugin.cindy\n`].includes(
      readFileSync(path.join(dir, 'plugin.cindy.sha256'), 'utf8'),
    ));
    assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'source.json'), 'utf8')), {
      pluginDirectory: directory, prHeadSha: head, baseSha: base, buildCommit: merge,
    });
    const packed = execFileSync('unzip', ['-p', path.join(dir, 'plugin.cindy'), 'main.js'], { encoding: 'utf8' });
    assert.equal(packed, directory === 'first-plugin' ? '// changed' : '// base');
  }
  env.GITHUB_OUTPUT = path.join(fixture, 'failed-output');
  env.PLUGINS = JSON.stringify([{ directory: 'first-plugin' }, { directory: 'missing-plugin' }]);
  assert.notEqual(run().status, 0);
  assert.equal(existsSync(env.GITHUB_OUTPUT), false, 'partial packaging must not expose an upload directory');
  env.HEAD_SHA = base;
  assert.notEqual(run().status, 0, 'wrong PR head must be rejected');
});

test('CN publishing stays removed and Global publishing is enabled only from main', () => {
  assert.equal(existsSync(new URL('publish-cindy-plugins.yml', workflowRoot)), false);
  for (const file of readdirSync(workflowRoot).filter(name => /\.ya?ml$/.test(name))) {
    assert.doesNotMatch(readFileSync(new URL(file, workflowRoot), 'utf8'), /CINDY_PLUGIN_(?:PLATFORM|SERVER)_URL_CN|cindy-plugin-publish-cn-prod/);
  }
  const detection = globalWorkflow.split('\n  detect:\n')[1].split('\n  package:\n')[0];
  const publishing = globalWorkflow.split('\n  publish:\n')[1];
  assert.match(detection, /^    if: \$\{\{ github\.ref == 'refs\/heads\/main' \}\}$/m);
  assert.match(publishing, /^    if: \$\{\{ !cancelled\(\) && needs\.detect\.result == 'success' && needs\.detect\.outputs\.plugins != '\[\]' \}\}$/m);
  assert.doesNotMatch(globalWorkflow, /^  maintenance:|false &&/m);
  const packaging = globalWorkflow.split('\n  package:\n')[1].split('\n  publish:\n')[0];
  assert.match(packaging, /^    needs: detect$/m);
  assert.doesNotMatch(packaging, /always\(|!cancelled\(/);
  assert.match(globalWorkflow, /secrets\.CINDY_PLUGIN_PLATFORM_URL_GLOBAL/);
});

test('the retained Global publisher routes through protected Platform endpoints', () => {
  for (const workflow of [globalWorkflow]) {
    assert.doesNotMatch(workflow, /CINDY_PLUGIN_SERVER_URL_/);
    assert.doesNotMatch(workflow, /api\/publisher\/releases/);
    assert.doesNotMatch(workflow, /https:\/\/(?:plugin|platform)\./);
  }
});

test('the Global publisher supports main pushes and full manual republish', () => {
  for (const workflow of [globalWorkflow]) {
    assert.match(workflow, /push:\n    branches:\n      - main/);
    assert.match(workflow, /workflow_dispatch:/);
    assert.match(workflow, /if: \$\{\{ github\.ref == 'refs\/heads\/main' \}\}/);
    assert.match(workflow, /plugins:\n\s+description:.*\n\s+type: string\n\s+default: ''/);
    assert.match(workflow, /publish_all:\n\s+description:.*\n\s+type: boolean\n\s+default: false/);
    assert.match(workflow, /PUBLISH_ALL: \$\{\{ inputs\.publish_all \}\}/);
    assert.match(workflow, /PUBLISH_PLUGINS: \$\{\{ inputs\.plugins \}\}/);
    assert.match(workflow, /plugins: \$\{\{ steps\.changes\.outputs\.plugins \}\}/);
    assert.match(workflow, /run: node \.github\/scripts\/plugin-release-scope\.mjs/);
    assert.match(workflow, /id-token: write/);
    assert.match(workflow, /audience=cindy-plugin/);
    assert.match(workflow, /node --test \.tests\/plugin-contract\.test\.mjs/);
    assert.doesNotMatch(workflow, /repository: (?:makecindy\/cindy|xindong\/cindy-server)/);
    assert.doesNotMatch(workflow, /\.ci-contracts/);

    // Workflow-level concurrency must not serialize unrelated plugins into one
    // GitHub Actions queue (which evicts the pending run on a 3rd rapid push).
    const header = workflow.split('\njobs:\n')[0];
    assert.doesNotMatch(header, /^concurrency:/m);
    const publishing = workflow.split('\n  publish:\n')[1];
    assert.match(
      publishing,
      /^    concurrency:\n      group: cindy-plugin-publish-global-prod-\$\{\{ github\.repository \}\}-\$\{\{ github\.ref \}\}-\$\{\{ matrix\.plugin\.directory \}\}\n      cancel-in-progress: false$/m,
    );
  }
});

test('Global submits the official Antigravity package and leaves the personal ID alone', (t) => {
  const fixture = mkdtempSync(path.join(os.tmpdir(), 'cindy-antigravity-publish-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: fixture, encoding: 'utf8' }).trim();
  git('init', '-q');
  const commit = () => {
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgsign=false',
      '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  const addPlugin = (id) => {
    mkdirSync(path.join(fixture, id));
    writeFileSync(path.join(fixture, id, 'ghost.json'), JSON.stringify({ id }));
  };
  addPlugin('agy-acp');
  addPlugin('another-plugin');
  writeFileSync(path.join(fixture, 'another-plugin/.gitattributes'), 'tooling export-ignore\n');
  const base = commit();
  writeFileSync(path.join(fixture, 'TRADEMARKS.md'), 'plugin icon');
  writeFileSync(path.join(fixture, 'TRADEMARKS.zh-CN.md'), '插件图标');
  const trademarks = commit();
  addPlugin('cindy-antigravity-acp');
  const added = commit();
  writeFileSync(path.join(fixture, 'agy-acp/main.js'), '// historical source');
  const oldChanged = commit();
  writeFileSync(path.join(fixture, 'LICENSE'), 'fixture');
  const sharedChanged = commit();
  writeFileSync(path.join(fixture, 'NOTICE'), 'fixture');
  const noticeChanged = commit();
  mkdirSync(path.join(fixture, 'another-plugin/tooling'));
  writeFileSync(path.join(fixture, 'another-plugin/tooling/build.mjs'), '// not packaged');
  const tooling = commit();
  writeFileSync(path.join(fixture, 'another-plugin/main.js'), '// shipped');
  const shipped = commit();
  const detect = (event, before, after, publishAll) =>
    runScope(t, fixture, event, before, after, publishAll).directories;
  assert.deepEqual(detect('push', base, trademarks), []);
  assert.deepEqual(detect('push', base, added), ['cindy-antigravity-acp'], 'adding trademark rows must not publish unrelated plugins');
  assert.deepEqual(detect('push', trademarks, added), ['cindy-antigravity-acp']);
  assert.deepEqual(detect('push', added, oldChanged), []);
  const active = ['another-plugin', 'cindy-antigravity-acp'];
  assert.deepEqual(detect('push', oldChanged, sharedChanged), []);
  assert.deepEqual(detect('push', sharedChanged, noticeChanged), []);
  assert.deepEqual(detect('push', base, noticeChanged), ['cindy-antigravity-acp']);
  assert.deepEqual(detect('workflow_dispatch', base, sharedChanged), []);
  assert.deepEqual(detect('workflow_dispatch', base, sharedChanged, 'true'), active);
  const ignored = runScope(t, fixture, 'push', noticeChanged, tooling);
  assert.deepEqual(ignored.directories, []);
  assert.match(ignored.log, /::warning/);
  assert.match(ignored.summary, /another-plugin/);
  assert.deepEqual(detect('pull_request', noticeChanged, tooling), ['another-plugin'], 'still test changes to tooling');
  assert.deepEqual(detect('push', noticeChanged, shipped), ['another-plugin']);
});

test('package comparison ignores when each archive was created', (t) => {
  const fixture = mkdtempSync(path.join(os.tmpdir(), 'cindy-package-clock-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const cwd = path.join(fixture, 'repo');
  mkdirSync(path.join(cwd, 'plugin/tooling'), { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const commit = () => {
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgsign=false',
      '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q');
  writeFileSync(path.join(cwd, 'plugin/.gitattributes'), 'tooling export-ignore\n');
  writeFileSync(path.join(cwd, 'plugin/main.js'), '// base');
  const base = commit();
  writeFileSync(path.join(cwd, 'plugin/tooling/build.mjs'), '// not packaged');
  const tooling = commit();
  writeFileSync(path.join(cwd, 'plugin/main.js'), '// shipped');
  const shipped = commit();
  assert.equal(packageChanged('plugin', tooling, shipped, cwd), true, 'a shipped change must still be detected');

  // Delay every archive by more than a second, so the two sides never share a timestamp by luck.
  const bin = path.join(fixture, 'bin');
  const calls = path.join(fixture, 'calls');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'git'), `#!/bin/sh
case " $* " in *" archive "*) echo archive >> "$ARCHIVE_CALLS"; sleep 1.1 ;; esac
PATH="\${PATH#*:}" exec git "$@"
`);
  chmodSync(path.join(bin, 'git'), 0o755);
  const { PATH } = process.env;
  t.after(() => { process.env.PATH = PATH; delete process.env.ARCHIVE_CALLS; });
  process.env.PATH = `${bin}:${PATH}`;
  process.env.ARCHIVE_CALLS = calls;
  assert.equal(packageChanged('plugin', base, tooling, cwd), false, 'identical packages must match at any time');
  assert.equal(readFileSync(calls, 'utf8'), 'archive\narchive\n', 'both archives must go through the delay');
});

test('bulk warnings leave partial releases alone and require explicit dispatch for a full release', (t) => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'cindy-bulk-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const commit = () => {
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgsign=false',
      '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  const ids = ['alpha', 'beta', 'delta', 'epsilon', 'gamma', 'last'];
  git('init', '-q');
  for (const id of ids) {
    mkdirSync(path.join(cwd, id));
    writeFileSync(path.join(cwd, id, 'ghost.json'), JSON.stringify({ id }));
  }
  const base = commit();
  const change = id => writeFileSync(path.join(cwd, id, 'main.js'), '// updated');
  ids.slice(0, 4).forEach(change);
  const four = commit();
  change(ids[4]);
  const five = commit();
  change(ids[5]);
  const all = commit();
  const push = (before, after) => runScope(t, cwd, 'push', before, after, 'true');
  assert.doesNotMatch(push(base, four).log, /::warning/);
  for (const event of ['push', 'pull_request']) {
    const batch = runScope(t, cwd, event, base, five);
    assert.deepEqual(batch.directories, ids.slice(0, 5));
    assert.match(batch.log, /::warning.*5/);
    assert.match(batch.summary, /alpha.*beta.*delta.*epsilon.*gamma/s);
  }
  assert.deepEqual(runScope(t, cwd, 'push', base, five, '', true).directories, ids.slice(0, 5));
  assert.deepEqual(push(five, all).directories, ['last']);
  assert.deepEqual(push(base, all).directories, [], 'push cannot opt into publishing all');
  assert.match(push(base, all).log, /::warning.*publish_all/);
  assert.deepEqual(runScope(t, cwd, 'pull_request', base, all).directories, ids, 'full PR verification remains enabled');
  for (const missing of ['', '0'.repeat(40), 'f'.repeat(40), all]) {
    const skipped = push(missing, four);
    assert.deepEqual(skipped.directories, []);
    assert.match(skipped.log, /::warning/);
  }
  for (const unconfirmed of ['', 'false', '1', 'TRUE']) {
    assert.deepEqual(runScope(t, cwd, 'workflow_dispatch', '', all, unconfirmed).directories, []);
  }
  assert.deepEqual(runScope(t, cwd, 'workflow_dispatch', '', all, 'true').directories, ids);
});

test('the retained Global publisher pins actions in the OIDC publishing chain', () => {
  const checkoutRef = '3d3c42e5aac5ba805825da76410c181273ba90b1';
  for (const workflow of [globalWorkflow]) {
    assert.match(workflow, new RegExp(`actions/checkout@${checkoutRef}`));
    assert.doesNotMatch(workflow, /actions\/checkout@v\d+/);
    for (const [, ref] of workflow.matchAll(/uses: [^\s@]+@(\S+)/g)) assert.match(ref, /^[a-f0-9]{40}$/);
  }
});

test('dependency collection cannot use the publishing job credentials', () => {
  for (const workflow of [globalWorkflow]) {
    const packaging = workflow.split('\n  package:\n')[1]?.split('\n  publish:\n')[0];
    const publishing = workflow.split('\n  publish:\n')[1];
    assert.ok(packaging && publishing);
    assert.match(packaging, /contents: read/);
    assert.match(packaging, /fetch-depth: 0/);
    assert.match(packaging, /persist-credentials: false/);
    assert.match(packaging, /package-plugin\.sh/);
    assert.match(packaging, /actions\/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02/);
    assert.doesNotMatch(packaging, /id-token: write|secrets\./);
    assert.match(publishing, /needs: \[detect, package\]/);
    assert.match(publishing, /actions\/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093/);
    assert.match(publishing, /sha256sum plugin\.cindy/);
    assert.match(publishing, /cat commit\.txt/);
    assert.match(publishing, /cat plugin\.txt/);
    assert.doesNotMatch(publishing, /actions\/checkout@|package-plugin\.sh|binary-dependencies\.py/);
    assert.ok(publishing.indexOf('name: Verify package identity') < publishing.indexOf('name: Publish plugin'));
  }
  assert.match(prWorkflow, /node --test \.tests\/binary-dependencies\.test\.mjs/);
  assert.match(prWorkflow, /node \.github\/scripts\/check-source-size\.mjs/);
});

test('retained Global workflow scripts package, transfer, verify and publish the same bytes locally', (t) => {
  const fixture = mkdtempSync(path.join(os.tmpdir(), 'cindy-publish-local-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const build = path.join(fixture, 'build');
  mkdirSync(path.join(build, 'fixture'), { recursive: true });
  cpSync(new URL('../.github/scripts', import.meta.url), path.join(build, '.github/scripts'), { recursive: true });
  writeFileSync(path.join(build, 'fixture/ghost.json'), JSON.stringify({ id: 'fixture', entry: 'main.js' }));
  writeFileSync(path.join(build, 'fixture/main.js'), '// fixture');
  for (const name of ['LICENSE', 'NOTICE', 'TRADEMARKS.md', 'TRADEMARKS.zh-CN.md']) {
    writeFileSync(path.join(build, name), 'fixture legal text');
  }
  const git = (...args) => execFileSync('git', args, { cwd: build, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'core.hooksPath=/dev/null',
    '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
  const sha = git('rev-parse', 'HEAD');
  const bin = path.join(fixture, 'bin');
  mkdirSync(bin);
  // Replace only network calls; execute the actual YAML run scripts with real
  // git/archive/hash tools. No external endpoint or real credential is used.
  writeFileSync(path.join(bin, 'curl'), `#!/usr/bin/env node
const fs = require('node:fs');
const assert = require('node:assert/strict');
const args = process.argv.slice(2);
const url = args.at(-1);
if (url === 'https://oidc.example.test/token?request=1&audience=cindy-plugin') {
  assert.ok(args.includes('Authorization: bearer fixture-request-token'));
  process.stdout.write(JSON.stringify({ value: 'fixture-oidc-token' }));
} else {
  assert.equal(url, 'https://platform.example.test/publish');
  assert.ok(args.includes('Authorization: Bearer fixture-oidc-token'));
  const file = args[args.indexOf('--data-binary') + 1];
  assert.equal(file, '@' + process.env.RUNNER_TEMP + '/plugin.cindy');
  fs.copyFileSync(file.slice(1), process.env.DELIVERED_PACKAGE);
  process.stdout.write('{}');
}
`, { mode: 0o755 });
  const script = (workflow, name) => {
    const step = workflow.split('      - name: ' + name + '\n')[1]?.split('\n      - name: ')[0];
    const run = step?.split('        run: |\n')[1];
    assert.ok(run, 'missing workflow script: ' + name);
    return run.split('\n').map(line => line.replace(/^          /, '')).join('\n');
  };
  for (const [region, workflow] of [['GLOBAL', globalWorkflow]]) {
    const built = path.join(fixture, region + '-built');
    const publish = path.join(fixture, region + '-publish');
    mkdirSync(built);
    mkdirSync(publish);
    const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH,
      GITHUB_SHA: sha, PLUGIN_DIRECTORY: 'fixture', RUNNER_TEMP: built,
      GITHUB_OUTPUT: path.join(built, 'output'), ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'fixture-request-token',
      ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example.test/token?request=1',
      ['CINDY_PLUGIN_PLATFORM_URL_' + region]: 'https://platform.example.test/publish',
      DELIVERED_PACKAGE: path.join(fixture, region + '-delivered.cindy'), FIXTURE_BIN: bin };
    const run = (name, cwd = build) => {
      const scriptPath = path.join(fixture, 'workflow.sh');
      writeFileSync(scriptPath, 'export PATH="$(cd "$FIXTURE_BIN" && pwd):$PATH"\n' + script(workflow, name));
      return execFileSync('bash', ['-e', '-o', 'pipefail', scriptPath], { cwd, env, encoding: 'utf8', stdio: 'pipe' });
    };
    run('Package plugin');
    run('Record package identity');
    const recorded = readFileSync(env.GITHUB_OUTPUT, 'utf8');
    // Model upload/download artifact hand-off into a job without a checkout.
    for (const name of ['plugin.cindy', 'plugin.cindy.sha256', 'commit.txt', 'plugin.txt']) {
      cpSync(path.join(built, name), path.join(publish, name));
    }
    env.RUNNER_TEMP = publish;
    env.GITHUB_OUTPUT = path.join(publish, 'output');
    run("Select this run's package", publish);
    assert.equal(readFileSync(env.GITHUB_OUTPUT, 'utf8'), recorded);
    run('Verify package identity', publish);
    run('Publish plugin', publish);
    assert.deepEqual(readFileSync(env.DELIVERED_PACKAGE), readFileSync(path.join(built, 'plugin.cindy')));
    for (const [file, bad] of [['commit.txt', 'wrong-commit'], ['plugin.txt', 'wrong-plugin'], ['plugin.cindy', 'corrupt-package'], ['plugin.cindy.sha256', 'invalid-digest']]) {
      const target = path.join(publish, file);
      const original = readFileSync(target);
      writeFileSync(target, bad);
      assert.throws(() => run('Verify package identity', publish), undefined, file + ' must reject mismatches');
      writeFileSync(target, original);
    }
  }
});

const GUIDANCE_HEAD = 'c'.repeat(40);
const GUIDANCE_UNSIGNED = 'a'.repeat(40);
const GUIDANCE_REMEDIATE = 'b'.repeat(40);

function extractGuidanceScript() {
  const source = guidanceWorkflow.split('        run: |\n')[1];
  assert.ok(source, 'pr-guidance.yml must contain an executable shell script');
  return source.split('\n').map((line) => line.replace(/^          /, '')).join('\n');
}

function signedCommit(sha, message = 'feat: change') {
  return {
    sha,
    parents: [{ sha: '0'.repeat(40) }],
    author: { login: 'alice', type: 'User' },
    commit: {
      message: `${message}\n\nSigned-off-by: Alice <alice@example.test>\n`,
      author: { name: 'Alice', email: 'alice@example.test' },
    },
  };
}

function runGuidance(t, overrides = {}) {
  const fixture = mkdtempSync(path.join(os.tmpdir(), 'cindy-pr-guidance-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const work = path.join(fixture, 'work');
  const data = path.join(fixture, 'data');
  const bin = path.join(fixture, 'bin');
  mkdirSync(work);
  mkdirSync(data);
  mkdirSync(bin);
  const files = {
    'pull.json': {
      draft: false,
      body: '',
      user: { login: 'alice' },
      author_association: 'FIRST_TIMER',
      head: { sha: GUIDANCE_HEAD },
    },
    'files.json': [],
    'tree.json': { tree: [{ path: 'qq-mail/ghost.json' }, { path: 'LICENSE' }] },
    'commits.json': [signedCommit(GUIDANCE_HEAD)],
    'check-runs.json': { check_runs: [] },
    'runs.json': { workflow_runs: [{ head_repository: { id: 42 }, status: 'completed', conclusion: 'success' }] },
    'comments.json': [],
    'frozen-plugins.json': { plugins: {} },
    ...overrides,
  };
  const pull = files['pull.json'];
  files['pulls.json'] ??= [{
    number: 161, state: 'open', base: { ref: 'main' }, ...pull,
    head: { repo: { id: 42 }, ref: 'fix/a+b', ...pull.head },
  }];
  for (const [name, value] of Object.entries(files)) {
    if (value === null) continue;
    writeFileSync(path.join(data, name), typeof value === 'string' ? value : JSON.stringify(value));
  }
  writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env node
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2).filter((a) => a !== 'api' && a !== '--paginate' && a !== '--silent');
const fixture = process.env.GUIDANCE_FIXTURE;
const jqIdx = args.indexOf('--jq');
let filter = null;
if (jqIdx >= 0) {
  filter = args[jqIdx + 1];
  args.splice(jqIdx, 2);
}
const methodIdx = args.indexOf('-X');
const method = methodIdx >= 0 ? args[methodIdx + 1] : 'GET';
const bodyIdx = args.indexOf('-F');
const bodyArg = bodyIdx >= 0 ? args[bodyIdx + 1] : null;
const endpoint = args.find((a) => typeof a === 'string' && a.startsWith('repos/')) || '';
if (method === 'PATCH' || method === 'POST') {
  const target = method === 'PATCH' ? 'comments/99' : '161/comments';
  if (endpoint !== 'repos/' + process.env.REPO + '/issues/' + target) process.exit(1);
  const dest = path.join(fixture, method === 'PATCH' ? 'patched.md' : 'posted.md');
  const src = bodyArg && bodyArg.startsWith('body=@') ? bodyArg.slice(6) : null;
  if (src) fs.copyFileSync(src, dest);
  else fs.writeFileSync(dest, '');
  process.exit(0);
}
if (endpoint.includes('/contents/.github/frozen-plugins.json')) {
  const target = path.join(fixture, 'frozen-plugins.json');
  if (!fs.existsSync(target)) {
    process.exit(1);
  }
  const raw = fs.readFileSync(target, 'utf8');
  const json = JSON.stringify({ content: Buffer.from(raw, 'utf8').toString('base64') });
  if (filter) {
    process.stdout.write(execFileSync('jq', ['-r', filter], { input: json, encoding: 'utf8' }));
  } else {
    process.stdout.write(json + '\\n');
  }
  process.exit(0);
}
let file = 'pull.json';
if (endpoint.endsWith('/pulls')) {
  if (!['head=alice:fix/a+b', 'base=main', 'state=open'].every(arg => args.includes(arg))) process.exit(1);
  file = 'pulls.json';
} else if (endpoint.includes('/files')) file = 'files.json';
else if (endpoint.includes('check-runs')) file = 'check-runs.json';
else if (endpoint.includes('/commits')) file = 'commits.json';
else if (filter === '.head.sha' && fs.existsSync(path.join(fixture, 'latest.json'))) file = 'latest.json';
else if (endpoint.includes('/git/trees')) file = 'tree.json';
else if (endpoint.endsWith('/actions/workflows/pr-verify.yml/runs')) {
  const filters = ['event=pull_request', 'branch=fix/a+b', 'head_sha=' + process.env.HEAD_SHA];
  if (!filters.every(arg => args.includes(arg))) process.exit(1);
  file = 'runs.json';
} else if (endpoint.includes('/comments')) file = 'comments.json';
const json = fs.readFileSync(path.join(fixture, file), 'utf8');
if (filter) {
  process.stdout.write(execFileSync('jq', ['-r', filter], { input: json, encoding: 'utf8' }));
} else {
  process.stdout.write(json.endsWith('\\n') ? json : json + '\\n');
}
`, { mode: 0o755 });
  const scriptPath = path.join(fixture, 'guidance.sh');
  writeFileSync(scriptPath, 'export PATH="$(cd "$FIXTURE_BIN" && pwd):$PATH"\n' + extractGuidanceScript());
  const result = spawnSync('bash', [scriptPath], {
    cwd: work,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: bin + path.delimiter + process.env.PATH,
      GH_TOKEN: 'fixture',
      REPO: 'makecindy/cindy-official-plugins',
      RUN_OWNER: 'alice',
      RUN_REPO_ID: '42',
      RUN_BRANCH: 'fix/a+b',
      HEAD_SHA: pull.head.sha,
      GUIDANCE_FIXTURE: data,
      FIXTURE_BIN: bin,
    },
  });
  const posted = existsSync(path.join(data, 'posted.md'))
    ? readFileSync(path.join(data, 'posted.md'), 'utf8')
    : existsSync(path.join(data, 'patched.md'))
      ? readFileSync(path.join(data, 'patched.md'), 'utf8')
      : '';
  return { result, posted, fixture: data, work };
}

test('contributor guidance never checks out PR code and refreshes when Verify completes', () => {
  assert.match(guidanceWorkflow, /^name: PR contributor guidance$/m);
  assert.doesNotMatch(guidanceWorkflow, /pull_request_target:|workflow_run\.pull_requests\[0\]/);
  assert.match(guidanceWorkflow, /github\.event\.workflow_run\.event == 'pull_request'/);
  assert.match(guidanceWorkflow, /workflow_run:/);
  assert.match(guidanceWorkflow, /workflows: \["Verify pull request"\]/);
  assert.match(guidanceWorkflow, /types: \[requested, completed\]/);
  assert.doesNotMatch(guidanceWorkflow, /actions\/checkout/);
  assert.doesNotMatch(guidanceWorkflow, /github\.event\.pull_request\.body/);
  assert.doesNotMatch(guidanceWorkflow, /id-token: write|secrets\./);
  assert.match(guidanceWorkflow, /contents: read/);
  assert.match(guidanceWorkflow, /checks: read/);
  assert.match(guidanceWorkflow, /jq -s 'add \/\/ \[\]'/);
  assert.match(guidanceWorkflow, /MUST NEVER check out/);
  for (const publisher of [globalWorkflow]) {
    assert.doesNotMatch(publisher, /pr-guidance|workflow_run:/);
  }
});

test('contributor guidance resolves a fork without a PR number and updates only the matching PR', (t) => {
  const head = { repo: { id: 42 }, ref: 'fix/a+b', sha: GUIDANCE_HEAD };
  const pr = { number: 161, state: 'open', draft: false, base: { ref: 'main' }, user: { login: 'alice' }, head };
  const otherFork = { ...pr, number: 162, head: { ...head, repo: { id: 43 } } };
  const check = runGuidance(t, {
    'pulls.json': [otherFork, pr],
    'runs.json': { workflow_runs: [
      { head_repository: { id: 43 }, status: 'completed', conclusion: 'success' },
      { head_repository: { id: 42 }, status: 'completed', conclusion: 'action_required' },
    ] },
    'comments.json': [{ id: 99, user: { login: 'github-actions[bot]' }, body: '<!-- cindy-pr-guidance -->' }],
  });
  assert.equal(check.result.status, 0, check.result.stderr);
  assert.ok(existsSync(path.join(check.fixture, 'patched.md')));
  assert.match(check.posted, /waiting for a maintainer to approve/);

  for (const pulls of [
    [], [otherFork], [{ ...pr, head: { ...head, sha: GUIDANCE_UNSIGNED } }],
    [{ ...pr, head: { ...head, ref: 'other' } }], [{ ...pr, draft: true }],
    [{ ...pr, base: { ref: 'release' } }], [{ ...pr, state: 'closed' }],
    [pr, { ...pr, number: 163 }],
  ]) {
    const skipped = runGuidance(t, { 'pulls.json': pulls });
    assert.equal(skipped.result.status, 0, skipped.result.stderr);
    assert.equal(skipped.posted, '');
  }
});

test('contributor guidance treats verification equally and recomputes DCO each run', (t) => {
  // Old unchecked/checked/contradictory templates and prose must not turn a
  // guidance comment into approval or make an external author fix a checkbox.
  for (const association of ['OWNER', 'MEMBER', 'COLLABORATOR', 'FIRST_TIMER', 'NONE']) {
    for (const body of ['', '- [ ] **Cindy device verification / Cindy 实机验证**',
      '- [x] **Cindy device verification / Cindy 实机验证**\nNot yet verified']) {
      const check = runGuidance(t, {
        'files.json': [{ status: 'modified', filename: 'LICENSE' }],
        'pull.json': { draft: false, body, user: { login: 'alice' },
          author_association: association, head: { sha: GUIDANCE_HEAD } },
      });
      assert.equal(check.result.status, 0, check.result.stderr);
      assert.doesNotMatch(check.posted, /is unchecked|check the box|已实测|可安全合并/);
      assert.match(check.posted, /this comment is not merge approval/);
      assert.match(check.posted, /Runtime evidence and applicable approvals are assessed in review/);
    }
  }

  const unsigned = runGuidance(t, {
    'commits.json': [{
      sha: GUIDANCE_UNSIGNED,
      parents: [{ sha: '0'.repeat(40) }],
      author: { login: 'alice', type: 'User' },
      commit: { message: 'feat: unsigned\n', author: { name: 'Alice', email: 'alice@example.test' } },
    }],
    'pull.json': {
      draft: false,
      body: '',
      user: { login: 'alice' },
      author_association: 'FIRST_TIMER',
      head: { sha: GUIDANCE_UNSIGNED },
    },
  });
  assert.equal(unsigned.result.status, 0, unsigned.result.stderr);
  assert.match(unsigned.posted, /Commits without DCO sign-off/);
  assert.match(unsigned.posted, new RegExp(GUIDANCE_UNSIGNED.slice(0, 7)));

  const remediated = runGuidance(t, {
    'commits.json': [
      {
        sha: GUIDANCE_UNSIGNED,
        parents: [{ sha: '0'.repeat(40) }],
        author: { login: 'alice', type: 'User' },
        commit: { message: 'feat: unsigned\n', author: { name: 'Alice', email: 'alice@example.test' } },
      },
      {
        sha: GUIDANCE_REMEDIATE,
        parents: [{ sha: GUIDANCE_UNSIGNED }],
        author: { login: 'alice', type: 'User' },
        commit: {
          message:
            `I, Alice <alice@example.test>, hereby add my Signed-off-by to this commit: ${GUIDANCE_UNSIGNED}\n\n`
            + 'Signed-off-by: Alice <alice@example.test>\n',
          author: { name: 'Alice', email: 'alice@example.test' },
        },
      },
    ],
    'pull.json': {
      draft: false,
      body: '',
      user: { login: 'alice' },
      author_association: 'FIRST_TIMER',
      head: { sha: GUIDANCE_REMEDIATE },
    },
  });
  assert.equal(remediated.result.status, 0, remediated.result.stderr || remediated.result.stdout);
  assert.doesNotMatch(remediated.posted, /Commits without DCO sign-off/);

  const wrongRemediation = runGuidance(t, {
    'commits.json': [
      {
        sha: GUIDANCE_UNSIGNED,
        parents: [{ sha: '0'.repeat(40) }],
        author: { login: 'alice', type: 'User' },
        commit: { message: 'feat: unsigned\n', author: { name: 'Alice', email: 'alice@example.test' } },
      },
      {
        sha: GUIDANCE_REMEDIATE,
        parents: [{ sha: GUIDANCE_UNSIGNED }],
        author: { login: 'alice', type: 'User' },
        commit: {
          message:
            `I, Alice <wrong@example.test>, hereby add my Signed-off-by to this commit: ${GUIDANCE_UNSIGNED}\n\n`
            + 'Signed-off-by: Alice <alice@example.test>\n',
          author: { name: 'Alice', email: 'alice@example.test' },
        },
      },
    ],
    'pull.json': {
      draft: false,
      body: '',
      user: { login: 'alice' },
      author_association: 'FIRST_TIMER',
      head: { sha: GUIDANCE_REMEDIATE },
    },
  });
  assert.equal(wrongRemediation.result.status, 0, wrongRemediation.result.stderr || wrongRemediation.result.stdout);
  assert.match(wrongRemediation.posted, /Commits without DCO sign-off/);
  assert.match(wrongRemediation.posted, new RegExp(GUIDANCE_UNSIGNED.slice(0, 7)));

  const pagedRemediation = runGuidance(t, {
    'commits.json': `${JSON.stringify([{
      sha: GUIDANCE_UNSIGNED,
      parents: [{ sha: '0'.repeat(40) }],
      author: { login: 'alice', type: 'User' },
      commit: { message: 'feat: unsigned\n', author: { name: 'Alice', email: 'alice@example.test' } },
    }])}\n${JSON.stringify([{
      sha: GUIDANCE_REMEDIATE,
      parents: [{ sha: GUIDANCE_UNSIGNED }],
      author: { login: 'alice', type: 'User' },
      commit: {
        message:
          `I, Alice <alice@example.test>, hereby add my Signed-off-by to this commit: ${GUIDANCE_UNSIGNED}\n\n`
          + 'Signed-off-by: Alice <alice@example.test>\n',
        author: { name: 'Alice', email: 'alice@example.test' },
      },
    }])}\n`,
    'pull.json': {
      draft: false,
      body: '',
      user: { login: 'alice' },
      author_association: 'FIRST_TIMER',
      head: { sha: GUIDANCE_REMEDIATE },
    },
  });
  assert.equal(pagedRemediation.result.status, 0, pagedRemediation.result.stderr || pagedRemediation.result.stdout);
  assert.doesNotMatch(pagedRemediation.posted, /Commits without DCO sign-off/);

  const waiting = runGuidance(t, {
    'runs.json': { workflow_runs: [{ head_repository: { id: 42 }, status: 'waiting', conclusion: null }] },
  });
  assert.equal(waiting.result.status, 0, waiting.result.stderr);
  assert.match(waiting.posted, /waiting for a maintainer to approve/);

  const afterApproval = runGuidance(t, {
    'runs.json': { workflow_runs: [
      { head_repository: { id: 42 }, status: 'completed', conclusion: 'success' },
      { head_repository: { id: 42 }, status: 'completed', conclusion: 'action_required' },
    ] },
  });
  assert.equal(afterApproval.result.status, 0, afterApproval.result.stderr);
  assert.doesNotMatch(afterApproval.posted, /waiting for a maintainer to approve/);
});

const FROZEN_PLUGIN_FIXTURE = {
  plugins: {
    'google-gmail': {
      issue: 'https://example.test/issues/446',
      reasonZh: 'google-gmail 插件新增的 Google OAuth 权限尚未通过 Google 官方审核，当前无法向插件市场发布新版本。',
      reasonEn: 'The google-gmail plugin added new Google OAuth scopes that have not yet passed Google verification.',
      guidanceZh: '你仍可继续在该 PR / 分支上推进功能开发，待相关 Google 权限申请通过后将自动重新 open 相关 PR 协助合并。',
      guidanceEn: 'You can still continue feature development; affected PRs will be automatically reopened once approved.',
    },
  },
};

test('frozen-plugin CI gate blocks updates, prevents same-PR bypass, and preserves feature feedback', (t) => {
  const freezeStep = prWorkflow.split('      - name: Block updates to frozen plugins\n')[1]?.split('\n  changed-plugins:')[0];
  assert.ok(freezeStep, 'pr-verify.yml gate job must contain Block updates to frozen plugins');
  assert.match(freezeStep, /test "\$\(git rev-parse HEAD\^2\)" = "\$\{HEAD_SHA\}"/);
  assert.match(freezeStep, /node \.github\/scripts\/check-frozen-plugins\.mjs "\$\(git rev-parse HEAD\^1\)"/);

  // Validate only the schema of the live config so clearing `plugins` to `{}`
  // in a future unfreeze PR always passes Repository-wide gates.
  const repoFrozen = JSON.parse(
    readFileSync(new URL('../.github/frozen-plugins.json', import.meta.url), 'utf8'),
  );
  assert.ok(
    repoFrozen && typeof repoFrozen === 'object' && !Array.isArray(repoFrozen)
    && repoFrozen.plugins && typeof repoFrozen.plugins === 'object' && !Array.isArray(repoFrozen.plugins),
    '.github/frozen-plugins.json must contain a "plugins" object',
  );

  const fixture = mkdtempSync(path.join(os.tmpdir(), 'cindy-frozen-plugin-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const scriptPath = path.resolve(import.meta.dirname, '../.github/scripts/check-frozen-plugins.mjs');
  const git = (...args) => execFileSync('git', args, { cwd: fixture, encoding: 'utf8' }).trim();
  const write = (file, content) => {
    const target = path.join(fixture, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  };
  const commit = (message = 'fixture') => {
    git('add', '-A');
    git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  const runCheck = (baseSha, summaryPath) => spawnSync(
    process.execPath,
    [scriptPath, baseSha],
    {
      cwd: fixture,
      encoding: 'utf8',
      env: summaryPath ? { ...process.env, GITHUB_STEP_SUMMARY: summaryPath } : { ...process.env, GITHUB_STEP_SUMMARY: '' },
    },
  );

  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.test');
  write('google-gmail/ghost.json', JSON.stringify({ id: 'google-gmail' }));
  write('google-gmail/main.js', '// v1\n');
  write('qq-mail/ghost.json', JSON.stringify({ id: 'qq-mail' }));
  write('qq-mail/main.js', '// v1\n');
  write('LICENSE', 'license\n');
  const initialBase = commit('initial');

  // Bootstrap PR adding .github/frozen-plugins.json without touching google-gmail passes.
  git('checkout', '-qb', 'add-freeze', initialBase);
  write('.github/frozen-plugins.json', JSON.stringify(FROZEN_PLUGIN_FIXTURE, null, 2));
  commit('add freeze');
  const bootstrap = runCheck(initialBase);
  assert.equal(bootstrap.status, 0, bootstrap.stderr);

  // Merge freeze into main.
  git('checkout', '-q', 'main');
  git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'merge', '--no-ff', '-qm', 'merge freeze', 'add-freeze');
  const frozenBase = git('rev-parse', 'HEAD');

  // Updating another plugin or root LICENSE passes.
  git('checkout', '-qb', 'other-plugin', frozenBase);
  write('qq-mail/main.js', '// v2\n');
  write('LICENSE', 'updated license\n');
  commit('update qq-mail');
  assert.equal(runCheck(frozenBase).status, 0);

  // Modifying google-gmail is blocked with clear bilingual output and summary.
  git('checkout', '-qb', 'gmail-update', frozenBase);
  write('google-gmail/main.js', '// v2\n');
  commit('update gmail');
  const summaryPath = path.join(fixture, 'summary.md');
  const blocked = runCheck(frozenBase, summaryPath);
  assert.equal(blocked.status, 1, 'updating a frozen plugin must fail CI');
  assert.match(blocked.stderr, /::error title=Frozen plugin update blocked \(google-gmail\)::/);
  assert.match(blocked.stderr, /google-gmail\/main\.js/);
  assert.match(blocked.stderr, /Google OAuth/);
  assert.match(blocked.stderr, /推进功能/);
  assert.match(blocked.stderr, /reopen/i);
  const summary = readFileSync(summaryPath, 'utf8');
  assert.match(summary, /google-gmail/);
  assert.match(summary, /Google OAuth/);

  // Attempting to delete .github/frozen-plugins.json in the same PR cannot bypass the gate.
  rmSync(path.join(fixture, '.github/frozen-plugins.json'));
  commit('attempt bypass');
  const bypass = runCheck(frozenBase);
  assert.equal(bypass.status, 1, 'deleting frozen-plugins.json in a gmail PR must not bypass');

  // Dedicated unfreeze PR that only removes google-gmail from frozen-plugins.json passes.
  git('checkout', '-qb', 'unfreeze-gmail', frozenBase);
  write('.github/frozen-plugins.json', JSON.stringify({ plugins: {} }, null, 2));
  commit('unfreeze gmail');
  assert.equal(runCheck(frozenBase).status, 0, 'dedicated unfreeze PR must pass');

  // Malformed .github/frozen-plugins.json fails validation.
  git('checkout', '-qb', 'malformed-freeze', frozenBase);
  write('.github/frozen-plugins.json', JSON.stringify({ plugins: { 'google-gmail': { reasonZh: '' } } }));
  commit('malformed freeze');
  const malformed = runCheck(frozenBase);
  assert.notEqual(malformed.status, 0, 'malformed frozen-plugins.json must fail');
});

test('Global publisher skips frozen plugins on push and manual workflow_dispatch', (t) => {
  const fixture = mkdtempSync(path.join(os.tmpdir(), 'cindy-frozen-publish-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: fixture, encoding: 'utf8' }).trim();
  const write = (file, content) => {
    const target = path.join(fixture, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  };
  const commit = () => {
    git('add', '-A');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgsign=false',
      '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q');
  write('google-gmail/ghost.json', JSON.stringify({ id: 'google-gmail' }));
  write('qq-mail/ghost.json', JSON.stringify({ id: 'qq-mail' }));
  write('LICENSE', 'v1');
  write('.github/frozen-plugins.json', JSON.stringify(FROZEN_PLUGIN_FIXTURE, null, 2));
  const base = commit();
  write('google-gmail/main.js', '// change');
  const gmailChanged = commit();
  write('LICENSE', 'v2');
  const sharedChanged = commit();
  write('.github/frozen-plugins.json', JSON.stringify({ plugins: {} }, null, 2));
  const unfrozen = commit();
  write('google-gmail/main.js', '// resumed');
  const gmailResumed = commit();

  const detect = (event, before, after, publishAll) =>
    runScope(t, fixture, event, before, after, publishAll).directories;

  assert.deepEqual(detect('push', base, gmailChanged), []);
  assert.deepEqual(detect('push', gmailChanged, sharedChanged), []);
  assert.deepEqual(detect('workflow_dispatch', base, sharedChanged), []);
  assert.deepEqual(detect('workflow_dispatch', base, sharedChanged, 'true'), ['qq-mail']);
  assert.deepEqual(detect('push', unfrozen, gmailResumed), ['google-gmail']);
  assert.deepEqual(detect('workflow_dispatch', unfrozen, gmailResumed, 'true'), ['google-gmail', 'qq-mail']);
});

test('Global publisher supports targeted manual plugin republish and fails closed on invalid inputs', (t) => {
  const fixture = mkdtempSync(path.join(os.tmpdir(), 'cindy-manual-plugins-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: fixture, encoding: 'utf8' }).trim();
  const write = (file, content) => {
    const target = path.join(fixture, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  };
  const commit = () => {
    git('add', '-A');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgsign=false',
      '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q');
  write('cindy-herdr/ghost.json', JSON.stringify({ id: 'cindy-herdr' }));
  write('cindy-antigravity-acp/ghost.json', JSON.stringify({ id: 'cindy-antigravity-acp' }));
  write('taptap-cli/ghost.json', JSON.stringify({ id: 'taptap-cli' }));
  write('agy-acp/ghost.json', JSON.stringify({ id: 'agy-acp' }));
  write('google-gmail/ghost.json', JSON.stringify({ id: 'google-gmail' }));
  write('.github/frozen-plugins.json', JSON.stringify(FROZEN_PLUGIN_FIXTURE, null, 2));
  const base = commit();
  write('taptap-cli/main.js', '// push change');
  const next = commit();

  // Targeted single and multi-plugin dispatch (mixed delimiters, trailing slashes, duplicates)
  const single = runScope(t, fixture, 'workflow_dispatch', '', next, 'false', false, 'cindy-herdr');
  assert.deepEqual(single.directories, ['cindy-herdr']);
  assert.match(single.summary, /cindy-herdr/);

  const multi = runScope(
    t, fixture, 'workflow_dispatch', '', next, '', false,
    ' cindy-herdr/，cindy-antigravity-acp;\n cindy-herdr , taptap-cli ',
  );
  assert.deepEqual(multi.directories, ['cindy-antigravity-acp', 'cindy-herdr', 'taptap-cli']);

  // Blank or delimiter-only input without publish_all skips cleanly
  const blank = runScope(t, fixture, 'workflow_dispatch', '', next, 'false', false, '  , ； \n ');
  assert.deepEqual(blank.directories, []);

  // Push and PR events strictly ignore PUBLISH_PLUGINS
  assert.deepEqual(
    runScope(t, fixture, 'push', base, next, '', false, 'cindy-herdr').directories,
    ['taptap-cli'],
  );
  assert.deepEqual(
    runScope(t, fixture, 'pull_request', base, next, '', false, 'cindy-herdr').directories,
    ['taptap-cli'],
  );

  // Fail closed on conflicting flags, unknown/traversal names, withdrawn plugins, and frozen plugins
  const failCases = [
    ['both plugins and publish_all', 'true', 'cindy-herdr', /Cannot set both plugins and publish_all/],
    ['unknown plugin', 'false', 'non-existent', /Unknown plugin directory/],
    ['path traversal', 'false', '../cindy-herdr', /Unknown plugin directory/],
    ['slash only', 'false', '/', /Unknown plugin directory/],
    ['withdrawn plugin', 'false', 'agy-acp', /withdrawn plugin/],
    ['frozen plugin', 'false', 'google-gmail', /frozen plugin/],
    ['mixed valid and frozen', 'false', 'cindy-herdr, google-gmail', /frozen plugin/],
  ];
  for (const [label, publishAll, pluginsInput, pattern] of failCases) {
    const res = runScopeRaw(t, fixture, 'workflow_dispatch', '', next, publishAll, pluginsInput);
    assert.notEqual(res.status, 0, `${label} must fail closed`);
    assert.match(res.stderr, pattern, `${label} error message mismatch`);
  }
});

test('PR guidance warns once for five publishable plugins and updates the same comment when scope shrinks', (t) => {
  const ids = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'untouched', 'google-gmail', 'agy-acp', 'herdr'];
  const input = {
    'frozen-plugins.json': FROZEN_PLUGIN_FIXTURE,
    'tree.json': { tree: ids.map(id => ({ path: id + '/ghost.json' })) },
    'files.json': [
      ...['alpha', 'beta', 'gamma', 'google-gmail', 'agy-acp', 'herdr'].map(id => ({ filename: id + '/main.js' })),
      { filename: 'alpha/icon.png' }, { filename: 'NOTICE' },
      { filename: 'delta/new.js', previous_filename: 'epsilon/old.js' },
    ],
  };
  const first = runGuidance(t, input);
  assert.equal(first.result.status, 0, first.result.stderr);
  assert.match(first.posted, /批量提审.*5/);
  assert.match(first.posted, /无需回复|不阻止合并/);
  assert.match(first.posted, /alpha.*beta.*delta.*epsilon.*gamma/);
  assert.match(first.posted, /alpha\/main\.js/);
  assert.match(first.posted, /epsilon\/old\.js/);
  assert.doesNotMatch(first.posted, /NOTICE/);
  assert.doesNotMatch(first.posted, /untouched|agy-acp|herdr/);
  assert.match(first.posted, new RegExp(GUIDANCE_HEAD.slice(0, 7)));
  const smaller = runGuidance(t, {
    ...input,
    'files.json': input['files.json'].slice(0, -1).concat({ filename: 'delta/new.js' }),
    'comments.json': [{ id: 99, user: { login: 'github-actions[bot]' }, body: first.posted }],
  });
  assert.equal(smaller.result.status, 0, smaller.result.stderr);
  assert.ok(existsSync(path.join(smaller.fixture, 'patched.md')));
  assert.match(smaller.posted, /批量提审提醒已解除/);
  assert.doesNotMatch(smaller.posted, /epsilon/);

  const unknown = runGuidance(t, { ...input, 'tree.json': { truncated: true, tree: [] } });
  assert.equal(unknown.result.status, 0, unknown.result.stderr);
  assert.match(unknown.posted, /无法确认提审范围/);
  const stale = runGuidance(t, { ...input, 'latest.json': { head: { sha: GUIDANCE_UNSIGNED } } });
  assert.equal(stale.result.status, 0, stale.result.stderr);
  assert.equal(stale.posted, '', 'a superseded run cannot overwrite newer guidance');
  const all = runGuidance(t, {
    ...input, 'files.json': [...input['files.json'], { filename: 'untouched/`@everyone`.md' }],
    'comments.json': [{ id: 99, user: { login: 'github-actions[bot]' }, body: first.posted }],
  });
  assert.equal(all.result.status, 0, all.result.stderr);
  assert.ok(existsSync(path.join(all.fixture, 'patched.md')));
  assert.match(all.posted, /publish_all/);
  assert.doesNotMatch(all.posted, /@everyone/);
});

test('contributor guidance posts bilingual freeze notice when PR updates a frozen plugin', (t) => {
  const frozenPr = runGuidance(t, {
    'frozen-plugins.json': FROZEN_PLUGIN_FIXTURE,
    'files.json': `${JSON.stringify([{ status: 'modified', filename: 'README.md' }])}\n${JSON.stringify([{ status: 'modified', filename: 'google-gmail/main.js' }])}\n`,
  });
  assert.equal(frozenPr.result.status, 0, frozenPr.result.stderr);
  assert.match(frozenPr.posted, /Plugin update temporarily frozen \/ 插件更新暂已冻结：`google-gmail`/);
  assert.match(frozenPr.posted, /Google OAuth/);
  assert.match(frozenPr.posted, /推进功能/);
  assert.match(frozenPr.posted, /自动重新 open/);
  assert.match(frozenPr.posted, /Repository-wide gates/);
  assert.doesNotMatch(frozenPr.posted, /No DCO or fork-run action detected/);

  const renamedPr = runGuidance(t, {
    'frozen-plugins.json': FROZEN_PLUGIN_FIXTURE,
    'files.json': [{ status: 'renamed', previous_filename: 'google-gmail/old.js', filename: 'docs/moved.js' }],
  });
  assert.equal(renamedPr.result.status, 0, renamedPr.result.stderr);
  assert.match(renamedPr.posted, /Plugin update temporarily frozen \/ 插件更新暂已冻结：`google-gmail`/);

  const unrelatedPr = runGuidance(t, {
    'frozen-plugins.json': FROZEN_PLUGIN_FIXTURE,
    'files.json': [{ status: 'modified', filename: 'qq-mail/main.js' }],
  });
  assert.equal(unrelatedPr.result.status, 0, unrelatedPr.result.stderr);
  assert.doesNotMatch(unrelatedPr.posted, /Plugin update temporarily frozen/);
  assert.match(unrelatedPr.posted, /No DCO or fork-run action detected/);

  const missingConfig = runGuidance(t, {
    'frozen-plugins.json': null,
    'files.json': [{ status: 'modified', filename: 'google-gmail/main.js' }],
  });
  assert.equal(missingConfig.result.status, 0, missingConfig.result.stderr);
  assert.doesNotMatch(missingConfig.posted, /Plugin update temporarily frozen/);
});

test('eval-bank sync workflow stays least-privilege, pinned, validates auth before push, supports zero-secret handoff, and recovers missing PRs', (t) => {
  const syncWorkflow = readFileSync(new URL('sync-eval-bank.yml', workflowRoot), 'utf8');
  const checkoutRef = '3d3c42e5aac5ba805825da76410c181273ba90b1';
  assert.match(syncWorkflow, new RegExp(`actions/checkout@${checkoutRef}`));
  assert.doesNotMatch(syncWorkflow, /actions\/checkout@v\d+/);
  assert.doesNotMatch(syncWorkflow, /pull_request_target|id-token: write|CINDY_PLUGIN_(?:PLATFORM|SERVER)_URL_CN/);
  assert.match(syncWorkflow, /repository_dispatch:/);
  assert.match(syncWorkflow, /eval-bank-release/);
  assert.match(syncWorkflow, /schedule:/);
  assert.match(syncWorkflow, /workflow_dispatch:/);
  assert.match(syncWorkflow, /pull-requests:\s*read/);
  assert.doesNotMatch(syncWorkflow, /pull-requests:\s*write/);
  assert.match(syncWorkflow, /git -c "http\.https:\/\/github\.com\/\.extraheader=\$\{auth_header\}" diff --quiet "refs\/remotes\/origin\/\$\{branch\}" -- eval-lab\/|git diff --quiet "refs\/remotes\/origin\/\$\{branch\}" -- eval-lab\//);
  assert.match(syncWorkflow, /node \.github\/scripts\/sync-eval-bank\.mjs/);
  assert.match(syncWorkflow, /\.github\/scripts\/package-plugin\.sh eval-lab/);
  assert.ok(
    syncWorkflow.indexOf('node .github/scripts/check-frozen-plugins.mjs') < syncWorkflow.indexOf('push --force-with-lease'),
    'sync workflow must verify repository gates before pushing',
  );
  assert.match(syncWorkflow, /BASE_SHA="\$\{base_sha\}" HEAD_SHA="\$\(git rev-parse HEAD\)" node --test \.tests\/plugin-contract\.test\.mjs/);

  // Extract the `Commit, verify, and open PR or emit handoff` bash step and execute its
  // real shell logic against a local bare git remote and stub gh/node shims.
  const stepScript = syncWorkflow
    .split('      - name: Commit, verify, and open PR or emit handoff\n')[1]
    .split('        run: |\n')[1]
    .replace(/^ {10}/gm, '');

  const runSyncStep = ({ customToken, repoPushPerm = 'true', openPrNumber = '', branchExists = false, dirtyMatchRemote = false, failPrCreate = false } = {}) => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'cindy-sync-workflow-step-'));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    const remoteDir = path.join(tmp, 'origin.git');
    const repoDir = path.join(tmp, 'repo');
    const binDir = path.join(tmp, 'bin');
    const runnerTemp = path.join(tmp, 'runner-temp');
    const summaryFile = path.join(tmp, 'step-summary.md');
    const ghLog = path.join(tmp, 'gh.log');
    mkdirSync(remoteDir, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    mkdirSync(runnerTemp, { recursive: true });
    writeFileSync(summaryFile, '', 'utf8');
    writeFileSync(ghLog, '', 'utf8');

    execFileSync('git', ['init', '--bare', '-q', remoteDir]);
    execFileSync('git', ['clone', '-q', remoteDir, repoDir]);
    const git = (...args) => execFileSync('git', args, { cwd: repoDir, encoding: 'utf8' }).trim();
    git('config', 'user.name', 'Fixture');
    git('config', 'user.email', 'fixture@example.test');
    const writeRepoFile = (rel, content) => {
      const target = path.join(repoDir, rel);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, content, 'utf8');
    };
    writeRepoFile('eval-lab/bank/catalog.json', '[]\n');
    writeRepoFile('eval-lab/test/core.test.cjs', '// stub\n');
    writeRepoFile('.tests/plugin-contract.test.mjs', '// stub\n');
    writeRepoFile('.tests/localization.test.mjs', '// stub\n');
    writeRepoFile('.tests/publish-workflows.test.mjs', '// stub\n');
    writeRepoFile('.github/scripts/check-source-size.mjs', '// stub\n');
    writeRepoFile('.github/scripts/check-frozen-plugins.mjs', '// stub\n');
    writeRepoFile('.github/scripts/package-plugin.sh', '#!/usr/bin/env bash\nexit 0\n');
    chmodSync(path.join(repoDir, '.github/scripts/package-plugin.sh'), 0o755);
    git('add', '.');
    git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'init');
    git('branch', '-M', 'main');
    git('push', '-q', '-u', 'origin', 'main');

    const syncTag = 'cindy-eval-v99-20261231';
    const branch = `chore/sync-eval-bank-${syncTag}`;
    if (branchExists) {
      git('checkout', '-qb', branch);
      writeRepoFile('eval-lab/bank/catalog.json', '[{"key":"q@v1"}]\n');
      git('add', 'eval-lab/');
      git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'prior sync');
      git('push', '-q', 'origin', branch);
      git('checkout', '-q', 'main');
      git('branch', '-D', branch);
    }
    if (dirtyMatchRemote || !branchExists) {
      writeRepoFile('eval-lab/bank/catalog.json', dirtyMatchRemote ? '[{"key":"q@v1"}]\n' : '[{"key":"q@v2"}]\n');
    }

    const ghShim = path.join(binDir, 'gh');
    writeFileSync(ghShim, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const token = process.env.GH_TOKEN || '';
fs.appendFileSync(${JSON.stringify(ghLog)}, JSON.stringify({ token, args }) + '\\n');
if (args[0] === 'api' && args[1]?.startsWith('repos/')) {
  if (token === 'invalid-token') { process.stderr.write('401 Unauthorized\\n'); process.exit(1); }
  console.log(${JSON.stringify(repoPushPerm)});
  process.exit(0);
}
if (args[0] === 'pr' && args[1] === 'list') {
  if (token === 'no-pr-perm') { process.stderr.write('403 Forbidden\\n'); process.exit(1); }
  console.log(${JSON.stringify(openPrNumber)});
  process.exit(0);
}
if (args[0] === 'pr' && args[1] === 'create') {
  if (${failPrCreate ? 'true' : 'false'}) { process.stderr.write('502 Bad Gateway\\n'); process.exit(1); }
  console.log('https://github.com/makecindy/cindy-official-plugins/pull/999');
  process.exit(0);
}
if (args[0] === 'pr' && args[1] === 'edit') {
  process.exit(0);
}
process.exit(1);
`, 'utf8');
    chmodSync(ghShim, 0o755);

    const nodeShim = path.join(binDir, 'node');
    writeFileSync(nodeShim, `#!${process.execPath}
const { execFileSync } = require('node:child_process');
const args = process.argv.slice(2);
if (args[0] === '-e') {
  execFileSync(${JSON.stringify(process.execPath)}, args, { stdio: 'inherit' });
  process.exit(0);
}
if (args.includes('.tests/plugin-contract.test.mjs')) {
  if (!/^[0-9a-f]{40}$/i.test(process.env.BASE_SHA || '') || !/^[0-9a-f]{40}$/i.test(process.env.HEAD_SHA || '')) {
    process.stderr.write('Missing BASE_SHA or HEAD_SHA\\n');
    process.exit(1);
  }
}
process.exit(0);
`, 'utf8');
    chmodSync(nodeShim, 0o755);

    const res = spawnSync('bash', ['-c', stepScript], {
      cwd: repoDir,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        RUNNER_TEMP: runnerTemp,
        GITHUB_STEP_SUMMARY: summaryFile,
        CUSTOM_PR_TOKEN: customToken ?? '',
        BUILTIN_TOKEN: 'builtin-gh-token',
        GITHUB_REPOSITORY: 'makecindy/cindy-official-plugins',
        SYNC_TAG: syncTag,
        PREV_TAG: 'cindy-eval-v4-20261212',
        INDEX_URL: `https://github.com/makecindy/eval-bank/releases/download/${syncTag}/index.json`,
        INDEX_SHA256: 'a'.repeat(64),
        SUMMARY_JSON: JSON.stringify({
          changed: true,
          previousTag: 'cindy-eval-v4-20261212',
          tag: syncTag,
          indexUrl: `https://github.com/makecindy/eval-bank/releases/download/${syncTag}/index.json`,
          indexSha256: 'a'.repeat(64),
          questionCount: 1,
          addedQuestions: ['q@v1'],
          removedQuestions: [],
          updatedQuestions: [],
        }),
      },
    });
    const ghCalls = readFileSync(ghLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const remoteHeads = execFileSync('git', ['ls-remote', '--heads', remoteDir, branch], { encoding: 'utf8' }).trim();
    return { res, ghCalls, remoteHeads, summary: readFileSync(summaryFile, 'utf8') };
  };

  // 1) Invalid EVAL_BANK_SYNC_TOKEN fails before pushing.
  const invalidToken = runSyncStep({ customToken: 'invalid-token' });
  assert.equal(invalidToken.res.status, 1);
  assert.match(invalidToken.res.stdout, /EVAL_BANK_SYNC_TOKEN cannot access/);
  assert.equal(invalidToken.remoteHeads, '', 'invalid token must abort before pushing branch');

  // 2) Read-only Contents PAT fails before pushing.
  const readOnlyToken = runSyncStep({ customToken: 'ro-token', repoPushPerm: 'false' });
  assert.equal(readOnlyToken.res.status, 1);
  assert.match(readOnlyToken.res.stdout, /lacks Contents write permission/);
  assert.equal(readOnlyToken.remoteHeads, '', 'read-only token must abort before pushing branch');

  // 3) Zero-secret mode warns before pushing, pushes verified branch, never calls gh pr create, and emits executable handoff.
  const zeroSecret = runSyncStep({ customToken: '' });
  assert.equal(zeroSecret.res.status, 0, zeroSecret.res.stderr);
  assert.match(zeroSecret.res.stdout, /::warning::secrets\.EVAL_BANK_SYNC_TOKEN is not configured/);
  assert.match(zeroSecret.res.stdout, /::notice title=Eval Bank Sync Handoff/);
  assert.ok(zeroSecret.remoteHeads.includes('refs/heads/chore/sync-eval-bank-cindy-eval-v99-20261231'));
  assert.equal(zeroSecret.ghCalls.some((c) => c.args[0] === 'pr' && (c.args[1] === 'create' || c.args[1] === 'edit')), false);
  assert.match(zeroSecret.summary, /https:\/\/github\.com\/makecindy\/cindy-official-plugins\/compare\/main\.\.\.chore\/sync-eval-bank-cindy-eval-v99-20261231\?expand=1/);
  assert.match(zeroSecret.summary, /gh pr create -R makecindy\/cindy-official-plugins/);
  assert.match(zeroSecret.summary, /EVAL_BANK_SYNC_TOKEN/);

  // 4) Zero-secret mode when an open PR already exists and branch matches exits cleanly with no noisy warning.
  const zeroSecretExistingPr = runSyncStep({ customToken: '', branchExists: true, dirtyMatchRemote: true, openPrNumber: '777' });
  assert.equal(zeroSecretExistingPr.res.status, 0, zeroSecretExistingPr.res.stderr);
  assert.doesNotMatch(zeroSecretExistingPr.res.stdout, /::warning::/);
  assert.match(zeroSecretExistingPr.res.stdout, /Open PR #777/);

  // 5) Token mode recovers missing PR when previous run pushed the branch but failed before gh pr create.
  const recoverPr = runSyncStep({ customToken: 'valid-sync-token', branchExists: true, dirtyMatchRemote: true, openPrNumber: '' });
  assert.equal(recoverPr.res.status, 0, recoverPr.res.stderr);
  assert.match(recoverPr.res.stdout, /skipping commit and push/);
  const createCall = recoverPr.ghCalls.find((c) => c.args[0] === 'pr' && c.args[1] === 'create');
  assert.ok(createCall, 'token mode must create missing PR even when commit/push was skipped');
  assert.equal(createCall.token, 'valid-sync-token');
});

test('sync-eval-bank.mjs updates default bank, preview fixture across upgrades, preserves old pins, is idempotent, and fails closed on repin', async (t) => {
  const { syncEvalBank } = await import('../.github/scripts/sync-eval-bank.mjs');
  const fixture = mkdtempSync(path.join(os.tmpdir(), 'cindy-sync-eval-bank-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  cpSync(new URL('../eval-lab', import.meta.url), path.join(fixture, 'eval-lab'), { recursive: true });

  const oldOnline = readFileSync(path.join(fixture, 'eval-lab/node/online.cjs'), 'utf8');
  const oldDefaultUrl = oldOnline.match(/const DEFAULT_INDEX_URL='([^']+)';/)[1];
  const oldDefaultSha = oldOnline.match(/\[DEFAULT_INDEX_URL\]:'([a-f0-9]{64})'/)[1];
  const oldTag = oldDefaultUrl.split('/').slice(-2, -1)[0];

  const nextTag = 'cindy-eval-v99-20261231';
  const artName = `${'a'.repeat(64)}.zip`;
  const fakeIndex = {
    format: 'eval-lab-online-v1',
    platform: 'any',
    suite: nextTag,
    questions: [
      {
        key: 'sample-opt@v1',
        title: 'Sample Optimization Question',
        revision: 'v1',
        environment: 'any',
        path: 'questions/sample-opt/v1',
        sourceManifestSha256: 'b'.repeat(64),
        files: { 'question.json': 'c'.repeat(64) },
        layers: [{ artifact: artName, mount: '' }],
      },
    ],
    artifacts: {
      [artName]: {
        url: `https://github.com/makecindy/eval-bank/releases/download/${nextTag}/${artName}`,
        sha256: 'd'.repeat(64),
        bytes: 1234,
        expandedBytes: 4567,
      },
    },
  };
  const indexFile = path.join(fixture, 'next-index.json');
  const rawIndex = JSON.stringify(fakeIndex);
  writeFileSync(indexFile, rawIndex, 'utf8');
  const wantSha = createHash('sha256').update(rawIndex, 'utf8').digest('hex');

  const res1 = await syncEvalBank({ tag: nextTag, indexFile, repoRoot: fixture });
  assert.equal(res1.changed, true);
  assert.equal(res1.previousTag, oldTag);
  assert.equal(res1.tag, nextTag);
  assert.equal(res1.indexSha256, wantSha);

  const newOnline = readFileSync(path.join(fixture, 'eval-lab/node/online.cjs'), 'utf8');
  assert.ok(newOnline.includes(`const DEFAULT_INDEX_URL='https://github.com/makecindy/eval-bank/releases/download/${nextTag}/index.json';`));
  assert.ok(newOnline.includes(`[DEFAULT_INDEX_URL]:'${wantSha}'`));
  assert.ok(newOnline.includes(`'${oldDefaultUrl}':'${oldDefaultSha}'`), 'previous default pin must be preserved');
  assert.ok(readFileSync(path.join(fixture, 'eval-lab/main.js'), 'utf8').includes(`const DEFAULT_INDEX='https://github.com/makecindy/eval-bank/releases/download/${nextTag}/index.json';`));

  const catalog = JSON.parse(readFileSync(path.join(fixture, 'eval-lab/bank/catalog.json'), 'utf8'));
  assert.equal(catalog.length, 1);
  assert.equal(catalog[0].key, 'sample-opt@v1');
  assert.equal(catalog[0].releaseHash, 'b'.repeat(64));

  const readmeEn = readFileSync(path.join(fixture, 'eval-lab/README.md'), 'utf8');
  assert.ok(readmeEn.includes(`/releases/tag/${nextTag}`));
  assert.ok(readmeEn.includes(wantSha));
  assert.ok(readmeEn.includes(`(older \`${oldTag}\`, `));
  assert.doesNotMatch(readmeEn, /folder `cindy-eval-/);

  const preview1 = readFileSync(path.join(fixture, 'eval-lab/dev/preview-fixture.js'), 'utf8');
  assert.match(preview1, /const questions=\[\{"key":"sample-opt@v1","title":"Sample Optimization Question","revision":"v1"\}\]\.map\(q=>\(\{\.\.\.q,sourceKey:'preview-default'\}\)\);/);
  assert.doesNotMatch(preview1, /opt-orca-dag-scheduler/);
  assert.ok(preview1.includes('runs:[{sourceKey:\'preview-default\',runId:\'example1\',question:"Sample Optimization Question",questionId:"sample-opt",revision:"v1"'));

  // Second consecutive upgrade updates both the question list and double-quoted example run
  // (including embedded quotes, apostrophes, and $ tokens) and stays valid JS.
  const nextTag2 = 'cindy-eval-v100-20270105';
  const artName2 = `${'e'.repeat(64)}.zip`;
  const title2 = 'Second "Quoted" & O\'Reilly $1 Question';
  const fakeIndex2 = {
    format: 'eval-lab-online-v1',
    platform: 'any',
    suite: nextTag2,
    questions: [
      {
        key: 'second-opt@v2',
        title: title2,
        revision: 'v2',
        environment: 'any',
        path: 'questions/second-opt/v2',
        sourceManifestSha256: 'f'.repeat(64),
        files: { 'question.json': '0'.repeat(64) },
        layers: [{ artifact: artName2, mount: '' }],
      },
      {
        key: 'third-opt@v1',
        title: 'Third Question',
        revision: 'v1',
        environment: 'any',
        path: 'questions/third-opt/v1',
        sourceManifestSha256: '1'.repeat(64),
        files: { 'question.json': '2'.repeat(64) },
        layers: [{ artifact: artName2, mount: '' }],
      },
    ],
    artifacts: {
      [artName2]: {
        url: `https://github.com/makecindy/eval-bank/releases/download/${nextTag2}/${artName2}`,
        sha256: '3'.repeat(64),
        bytes: 2345,
        expandedBytes: 5678,
      },
    },
  };
  const indexFile2 = path.join(fixture, 'next-index-2.json');
  const rawIndex2 = JSON.stringify(fakeIndex2);
  writeFileSync(indexFile2, rawIndex2, 'utf8');
  const wantSha2 = createHash('sha256').update(rawIndex2, 'utf8').digest('hex');

  const resUpgrade2 = await syncEvalBank({ tag: nextTag2, indexFile: indexFile2, repoRoot: fixture });
  assert.equal(resUpgrade2.changed, true);
  assert.equal(resUpgrade2.previousTag, nextTag);
  assert.equal(resUpgrade2.tag, nextTag2);

  const online2 = readFileSync(path.join(fixture, 'eval-lab/node/online.cjs'), 'utf8');
  assert.ok(online2.includes(`[DEFAULT_INDEX_URL]:'${wantSha2}'`));
  assert.ok(online2.includes(`'https://github.com/makecindy/eval-bank/releases/download/${nextTag}/index.json':'${wantSha}'`));
  assert.ok(online2.includes(`'${oldDefaultUrl}':'${oldDefaultSha}'`));

  const preview2 = readFileSync(path.join(fixture, 'eval-lab/dev/preview-fixture.js'), 'utf8');
  assert.doesNotMatch(preview2, /sample-opt@v1/);
  assert.ok(preview2.includes(`runs:[{sourceKey:'preview-default',runId:'example1',question:${JSON.stringify(title2)},questionId:"second-opt",revision:"v2"`));
  const previewWindow = {};
  new Function('window', preview2)(previewWindow);
  assert.deepEqual(
    previewWindow.__previewState.banks[0].questions.map((q) => q.key),
    ['second-opt@v2', 'third-opt@v1'],
  );
  assert.equal(previewWindow.__previewState.runs[0].question, title2);
  assert.equal(previewWindow.__previewState.runs[0].questionId, 'second-opt');
  assert.equal(previewWindow.__previewState.runs[0].revision, 'v2');

  // Re-running with the same index is a no-op.
  const res2 = await syncEvalBank({ tag: nextTag2, indexFile: indexFile2, repoRoot: fixture });
  assert.equal(res2.changed, false);

  // Downgrading to an older tag without --allow-downgrade is skipped.
  const resDown = await syncEvalBank({ tag: nextTag, indexFile, repoRoot: fixture });
  assert.equal(resDown.changed, false);
  assert.match(resDown.skippedReason, /older than current/);

  // Attempting to silently repin an already-pinned immutable release fails closed.
  const tamperedFile = path.join(fixture, 'tampered-index.json');
  writeFileSync(tamperedFile, JSON.stringify({ ...fakeIndex2, suite: `${nextTag2}-tampered` }), 'utf8');
  await assert.rejects(
    syncEvalBank({ tag: nextTag2, indexFile: tamperedFile, repoRoot: fixture }),
    /Refusing to overwrite pinned SHA-256/,
  );

  // Unrecognized preview-fixture.js structure fails closed rather than leaving stale questions/runs.
  const { updatePreviewFixture } = await import('../.github/scripts/sync-eval-bank.mjs');
  assert.throws(
    () => updatePreviewFixture('const other=[];', [{ key: 'a@v1', title: 'A', revision: 'v1' }]),
    /Could not locate questions array/,
  );
  assert.throws(
    () => updatePreviewFixture('const questions=[];', [{ key: 'a@v1', title: 'A', revision: 'v1' }]),
    /Could not locate preview example1 run/,
  );
});


test('kiro-acp cross-platform matrix runs only for kiro changes and stays read-only', (t) => {
  const step = prWorkflow.match(/      - name: Detect kiro-acp cross-platform changes\n([\s\S]*?)(?=\n      - name:)/)?.[1];
  assert.ok(step, 'workflow must contain the kiro-acp cross-platform detector');
  assert.match(prWorkflow, /    outputs:\n      kiro: \$\{\{ steps\.kiro\.outputs\.changed \}\}/);
  const source = step.split('        run: |\n')[1];
  assert.ok(source, 'kiro detector must contain an executable shell script');
  const script = source.split('\n').map((line) => line.replace(/^          /, '')).join('\n');

  const job = prWorkflow.split('\n  kiro-cross-platform:\n')[1];
  assert.ok(job, 'workflow must define the kiro-cross-platform job');
  assert.match(job, /needs: changed-plugins/);
  assert.match(job, /if: needs\.changed-plugins\.outputs\.kiro == 'true'/);
  assert.match(job, /runs-on: \$\{\{ matrix\.os \}\}/);
  assert.match(job, /timeout-minutes: 20/);
  assert.match(job, /os:\n          - macos-latest\n          - windows-latest/);
  assert.match(job, /permissions:\n      contents: read/);
  assert.match(job, /actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1/);
  assert.match(job, /persist-credentials: false/);
  assert.doesNotMatch(job, /secrets\.|id-token: write|pull_request_target/);
  assert.match(job, /node --test \.tests\/kiro-acp\.test\.mjs/);

  const fixture = mkdtempSync(path.join(os.tmpdir(), 'cindy-kiro-ci-detector-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: fixture, encoding: 'utf8' }).trim();
  const write = (file, content = 'changed\n') => {
    const target = path.join(fixture, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  };
  const commit = () => {
    git('add', '-A');
    git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.test');
  write('kiro-acp/worker.js', '// base\n');
  write('.tests/kiro-acp.test.mjs', '// base\n');
  write('.tests/kiro-acp/worker.test.mjs', '// base\n');
  write('other-plugin/main.js', '// base\n');
  commit();

  let caseNumber = 0;
  const runDetect = (change) => {
    git('checkout', '-qb', `case-${++caseNumber}`);
    change();
    const head = commit();
    git('checkout', '-q', 'main');
    git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'merge', '--no-ff', '-qm', `merge ${caseNumber}`, `case-${caseNumber}`);
    const run = mkdtempSync(path.join(os.tmpdir(), 'cindy-kiro-ci-output-'));
    t.after(() => rmSync(run, { recursive: true, force: true }));
    const output = path.join(run, 'output');
    const scriptPath = path.join(run, 'detect.sh');
    writeFileSync(scriptPath, script);
    execFileSync('bash', [scriptPath], {
      cwd: fixture,
      encoding: 'utf8',
      env: { ...process.env, HEAD_SHA: head, GITHUB_OUTPUT: output },
    });
    return readFileSync(output, 'utf8').trim();
  };

  assert.equal(runDetect(() => write('kiro-acp/worker.js', '// kiro\n')), 'changed=true');
  assert.equal(runDetect(() => write('.tests/kiro-acp/platform-fixture.mjs', '// fixture\n')), 'changed=true');
  assert.equal(runDetect(() => write('.tests/kiro-acp.test.mjs', '// tests\n')), 'changed=true');
  assert.equal(runDetect(() => write('other-plugin/main.js', '// unrelated\n')), 'changed=false');
  assert.equal(runDetect(() => write('README.md', 'docs only\n')), 'changed=false');
});

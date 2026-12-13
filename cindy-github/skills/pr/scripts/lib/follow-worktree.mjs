// Explicitly registered linked worktree only. No worktree enumeration, fetch, index refresh or writes.
import { parseGitHubRemote } from './repo-target.mjs';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const QUIET_MS = 15 * 60_000;

function reader(root, repo) {
  const env = { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' };
  for (const key of Object.keys(env)) {
    if (/^GIT_(DIR|COMMON_DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$/i.test(key)) delete env[key];
  }
  const git = (...args) => execFileSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args],
    { cwd: root, env, encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trimEnd();
  const dir = git('rev-parse', '--absolute-git-dir');
  const origin = git('config', '--get', 'remote.origin.url');
  const remote = parseGitHubRemote(origin);
  if (!fs.lstatSync(path.join(root, '.git')).isFile() || git('rev-parse', '--show-toplevel') !== root
      || !fs.existsSync(path.join(dir, 'commondir')) || remote?.toLowerCase() !== repo.toLowerCase()) {
    throw new Error('not the linked worktree for this repository');
  }
  return { git, dir };
}

function branchName(dir, git) {
  for (const folder of ['rebase-merge', 'rebase-apply']) {
    const file = path.join(dir, folder, 'head-name');
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  }
  return git('symbolic-ref', 'HEAD');
}

export function bindWorktree(root, repo, state) {
  const { git, dir } = reader(root, repo);
  if (!state.followStartId || !state.ownedBranch || branchName(dir, git) !== 'refs/heads/' + state.ownedBranch) {
    throw new Error('requires the active schedule and its own same-repository PR branch');
  }
  return { root, dir, branch: state.ownedBranch };
}

export function observeWorktree(state, repo, now) {
  const { root, dir, branch, sample, since } = state.local;
  const local = { root, dir, branch };
  try {
    const read = reader(root, repo);
    const git = read.git;
    if (read.dir !== dir || state.ownedBranch !== branch || branchName(dir, git) !== 'refs/heads/' + branch
        || fs.existsSync(path.join(dir, 'index.lock'))) return local;
    const head = git('rev-parse', 'HEAD');
    const remote = state.headOid;
    if (!/^[a-f0-9]{40}$/.test(remote)) return local;
    const operation = ['MERGE_HEAD', 'rebase-merge', 'rebase-apply'].find(name => fs.existsSync(path.join(dir, name)));
    if (!operation && head === remote && !state.wait?.worktree) return local;
    const dirty = git('status', '--porcelain=v1', '-z', '--ignore-submodules=all');
    let reason, activity;
    if (state.wait?.worktree) {
      if (!operation && !dirty && head === remote) reason = 'registered worktree is clean and synced';
    } else if (operation && git('ls-files', '-u')) {
      // Editing a conflicted file need not touch the index.
      const paths = git('diff', '--name-only', '--diff-filter=U', '-z').split('\0').filter(Boolean);
      activity = paths.map(file => fs.existsSync(path.join(root, file))
        ? fs.lstatSync(path.join(root, file)).mtimeMs : 0).join(',');
      reason = operation === 'MERGE_HEAD' ? 'merge still has conflicts' : 'rebase still has conflicts';
    } else if (!operation && !dirty && head !== remote) {
      // A rewritten branch can contain local commits even when the published tip
      // is no longer its ancestor. Require a shared history and known local-only commits.
      const common = git('merge-base', remote, head);
      const email = git('config', 'user.email');
      const localCommitters = git('log', '--format=%ce', remote + '..HEAD');
      if (email && localCommitters && localCommitters.split('\n').every(e => e === email)) {
        reason = common === remote ? 'local commits ahead of the PR' : 'local commits diverged from the PR';
      }
    }
    if (!reason) return local;
    const key = createHash('sha256').update([reason, remote, head, activity, dirty,
      fs.statSync(path.join(dir, 'index')).mtimeMs].join(':')).digest('hex');
    const start = sample === key ? since : now;
    return { ...local, sample: key, since: start, ...(now - start >= QUIET_MS ? { reason } : { due: start + QUIET_MS }) };
  } catch {
    // Missing objects, detached/removed worktree or an unavailable Git never imply recovery.
    return local;
  }
}

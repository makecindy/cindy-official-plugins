#!/usr/bin/env node
/**
 * pr-preflight.mjs — read-only checks right before pushing and opening a pull request, plus the
 * repository context the agent must follow (rule files, PR template).
 *
 * Works in any Git repository: it only checks what the repository itself declares.
 *   - Never open a PR from the default branch or a detached HEAD (BLOCK).
 *   - DCO sign-off, only when the repository has a `DCO` file or `.github/dco.yml`: every non-merge
 *     commit on the branch needs a Signed-off-by matching its author (BLOCK).
 *   - Prettier on the files this branch changed, only when the repository configures Prettier
 *     and has it installed (WARN).
 *   - Uncommitted changes (WARN), behind the upstream branch (WARN), not pushed / base moved (NOTE).
 * It prints the rule files to re-read (AGENTS.md, CLAUDE.md, CONTRIBUTING.md) and the PR template.
 *
 * Usage: node pr-preflight.mjs [worktree] [--base <branch>] [--json]
 *   --base: compare against this branch instead of the default one (a PR that targets a release or feature branch).
 * Exit:  0 continue (handle WARN/NOTE), 1 a BLOCK to fix first, 2 not a usable Git repository.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

function git(root, args) {
  try {
    return { ok: true, out: execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd() };
  } catch (err) {
    return { ok: false, out: String(err.stdout ?? '').trimEnd(), err: String(err.stderr ?? err.message ?? '').trim() };
  }
}

const PRETTIER_CONFIGS = ['.prettierrc', '.prettierrc.json', '.prettierrc.yml', '.prettierrc.yaml', '.prettierrc.js',
  '.prettierrc.cjs', '.prettierrc.mjs', 'prettier.config.js', 'prettier.config.cjs', 'prettier.config.mjs'];

function readPackage(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch { return null; }
}

/** Prettier on this branch's committed changes, with the repository's own Prettier only. */
function checkPrettier(root, base, warns, notes) {
  if (!PRETTIER_CONFIGS.some((name) => fs.existsSync(path.join(root, name))) && !readPackage(root)?.prettier) return;
  const diff = git(root, ['diff', '--name-only', '--diff-filter=ACMR', `origin/${base}...HEAD`]);
  if (!diff.ok) return;
  const files = diff.out.split('\n')
    .filter((f) => f && /\.(mjs|cjs|jsx?|tsx?|json|md|ya?ml|css|scss|less|html)$/i.test(f) && fs.existsSync(path.join(root, f)))
    .slice(0, 200);
  if (!files.length) return;
  const bin = path.join(root, 'node_modules', '.bin', 'prettier');
  if (!fs.existsSync(bin)) {
    notes.push('The repository uses Prettier but its dependencies are not installed, so formatting was not checked.');
    return;
  }
  try {
    execFileSync(bin, ['--check', '--ignore-unknown', ...files], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    const bad = `${err.stdout ?? ''}${err.stderr ?? ''}`.split('\n')
      .map((line) => line.replace(/^\[warn\]\s*/, '').trim()).filter((line) => files.includes(line));
    warns.push(`Prettier fails on ${bad.length || 'some'} changed file(s)${bad.length ? `: ${bad.slice(0, 5).join(', ')}${bad.length > 5 ? ' …' : ''}` : ''}. Format them with the repository's Prettier and commit before pushing.`);
  }
}

export function findTemplate(root) {
  for (const rel of ['.github/pull_request_template.md', '.github/PULL_REQUEST_TEMPLATE.md', 'PULL_REQUEST_TEMPLATE.md',
    'docs/pull_request_template.md', 'docs/PULL_REQUEST_TEMPLATE.md']) {
    const file = path.join(root, rel);
    if (fs.existsSync(file)) return { path: rel, content: fs.readFileSync(file, 'utf8') };
  }
  return null;
}

const REMEDIATION_LINE = /^(?:On behalf of [^<\n]*<([^>\n]+)>,\s*)?I,\s*[^<\n]*<([^>\n]+)>,\s*hereby add my Signed-off-by to this commit:\s*([0-9a-f]{40})\s*$/gim;

/** Which remediation kinds `.github/dco.yml` turns on (block form: `individual:` / `thirdParty:` set to true). */
export function remediationPolicy(config) {
  const lines = String(config).split(/\r?\n/);
  const at = lines.findIndex((line) => /^allowRemediationCommits\s*:/.test(line));
  const policy = { individual: false, thirdParty: false };
  if (at < 0) return policy;
  for (const line of lines.slice(at + 1)) {
    if (/^\s*(#.*)?$/.test(line)) continue;
    if (!/^\s+/.test(line)) break;
    const flag = /^\s+(individual|thirdParty)\s*:\s*(true|false)\b/.exec(line);
    if (flag) policy[flag[1]] = flag[2] === 'true';
  }
  return policy;
}

/**
 * Commits an allowed remediation commit signs off, as a set of `sha|original author email`. Follows the DCO
 * app's rules: the repository must allow that kind; the remediation commit carries its own sign-off by its
 * author, who is the person the line names; an individual remediation signs the person's own commit, a
 * third-party one names the original author after "On behalf of".
 */
function remediatedCommits(root, base, defaultBranch) {
  let config = '';
  // Only the default branch's DCO configuration applies to a PR, so a branch cannot switch remediation on for itself.
  const onDefault = git(root, ['show', `origin/${defaultBranch ?? base}:.github/dco.yml`]);
  if (!onDefault.ok) return new Set();
  config = onDefault.out;
  const policy = remediationPolicy(config);
  const signed = new Set();
  if (!policy.individual && !policy.thirdParty) return signed;
  const log = git(root, ['log', '--no-merges', `origin/${base}..HEAD`, '--format=%ae%x00%B%x01']);
  if (!log.ok) return signed;
  for (const record of log.out.split('\x01')) {
    const [rawAuthor, body = ''] = record.trim().split('\x00');
    const author = String(rawAuthor ?? '').toLowerCase();
    for (const match of body.matchAll(REMEDIATION_LINE)) {
      const onBehalf = match[1]?.toLowerCase();
      const declarer = match[2].toLowerCase();
      // The person making the statement is the remediation commit's author, and signed it off.
      const signedOff = body.split('\n').some((line) => /^signed-off-by:/i.test(line) && line.toLowerCase().includes(`<${declarer}>`));
      if (!author || declarer !== author || !signedOff) continue;
      if (onBehalf ? !policy.thirdParty : !policy.individual) continue;
      signed.add(`${match[3].toLowerCase()}|${onBehalf ?? declarer}`);
    }
  }
  return signed;
}

/** DCO, only when the repository asks for it: each commit signed off by its own author. */
export function checkDco(root, base, defaultBranch) {
  // Whether the repository asks for DCO is decided by its default branch: a PR branch cannot opt out by deleting the file.
  const declared = (ref) => git(root, ['cat-file', '-e', `${ref}:DCO`]).ok || git(root, ['cat-file', '-e', `${ref}:.github/dco.yml`]).ok;
  const defaultRef = `origin/${defaultBranch ?? base}`;
  const hasDefaultRef = git(root, ['rev-parse', '--verify', defaultRef]).ok;
  const requires = hasDefaultRef ? declared(defaultRef) : fs.existsSync(path.join(root, 'DCO')) || fs.existsSync(path.join(root, '.github', 'dco.yml'));
  if (!requires) return { requires: false, missing: [] };
  // Merge commits are skipped, as the DCO check does.
  const list = git(root, ['log', '--no-merges', `origin/${base}..HEAD`, '--format=%H%x00%ae%x00%(trailers:key=Signed-off-by,valueonly)%x01']);
  if (!list.ok) return { requires: true, missing: [], error: list.err };
  const missing = [];
  const remediated = remediatedCommits(root, base, defaultBranch);
  for (const record of list.out.split('\x01')) {
    const text = record.trim();
    if (!text) continue;
    const [hash, email, trailers] = text.split('\x00');
    if (!trailers || !trailers.toLowerCase().includes(`<${String(email ?? '').toLowerCase()}>`)) {
      if (remediated.has(`${hash.toLowerCase()}|${String(email ?? '').toLowerCase()}`)) continue;
      missing.push(hash.slice(0, 8));
    }
  }
  return { requires: true, missing };
}

export function preflight(target, options = {}) {
  const top = git(target, ['rev-parse', '--show-toplevel']);
  if (!top.ok) return { error: `Not inside a Git repository: ${target}` };
  const root = top.out;
  if (!git(root, ['remote', 'get-url', 'origin']).ok) return { error: 'This repository has no origin remote.' };
  const head = git(root, ['symbolic-ref', 'refs/remotes/origin/HEAD', '--short']);
  // A PR that targets another branch (release, a feature branch) is compared against that branch.
  if (options.base && !git(root, ['rev-parse', '--verify', `origin/${options.base}`]).ok)
    return { error: `origin/${options.base} does not exist. Run git fetch origin first.` };
  const base = options.base ?? (head.ok ? head.out.replace(/^origin\//, '')
    : ['main', 'master'].find((name) => git(root, ['rev-parse', '--verify', `origin/${name}`]).ok));
  if (!base) return { error: 'Cannot tell the default branch (origin/HEAD is unset and origin/main|master is missing). Run git fetch origin first.' };

  // The default branch is where work must not start; the target branch is what the PR is compared against.
  const defaultBranch = head.ok ? head.out.replace(/^origin\//, '')
    : ['main', 'master'].find((name) => git(root, ['rev-parse', '--verify', `origin/${name}`]).ok) ?? base;
  const blocks = [], warns = [], notes = [];
  const branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).out;
  if (branch === 'HEAD') blocks.push('Detached HEAD: work on a branch made for this change.');
  else if (branch === defaultBranch || branch === base) blocks.push(`On the default branch ${branch}: move the work to a branch made for this change.`);

  const dco = checkDco(root, base, defaultBranch);
  if (dco.error) warns.push(`Could not check DCO sign-offs (${dco.error}); check Signed-off-by by hand before pushing.`);
  else if (dco.missing.length) blocks.push(`The repository requires DCO sign-off; these commits lack a Signed-off-by matching their author: ${dco.missing.join(', ')}. Add it (git rebase --signoff origin/${base}, or git commit --amend -s for the last one).`);

  const upstream = git(root, ['rev-parse', '--abbrev-ref', '@{u}']);
  if (!upstream.ok) notes.push(`Branch ${branch} is not pushed yet.`);
  else {
    const counts = git(root, ['rev-list', '--left-right', '--count', '@{u}...HEAD']);
    if (counts.ok) {
      const [behind, ahead] = counts.out.split(/\s+/).map(Number);
      if (behind > 0) warns.push(`${behind} commit(s) on the remote branch are not here. Someone else may have pushed: merge them before pushing, never force-push.`);
      if (ahead > 0) notes.push(`${ahead} local commit(s) are not pushed yet.`);
    }
  }
  const dirty = git(root, ['status', '--porcelain']).out;
  if (dirty) warns.push(`${dirty.split('\n').length} uncommitted change(s): commit what belongs to this PR, remove scratch files you created in the worktree, and leave user changes or reusable build/editor outputs alone until merge.`);
  const gap = git(root, ['rev-list', '--count', `HEAD..origin/${base}`]);
  if (gap.ok && Number(gap.out) > 0) notes.push(`origin/${base} is ${gap.out} commit(s) ahead. If the repository wants branches current, merge it in before the final checks.`);
  checkPrettier(root, base, warns, notes);

  const ruleFiles = ['AGENTS.md', 'CLAUDE.md', 'CONTRIBUTING.md', '.github/CONTRIBUTING.md'].filter((f) => fs.existsSync(path.join(root, f)));
  const template = findTemplate(root);
  return { root, branch, base, blocks, warns, notes, ruleFiles, template: template?.path ?? null, templateContent: template?.content ?? null };
}

function main() {
  const argv = process.argv.slice(2);
  const at = argv.indexOf('--base');
  const baseOption = at >= 0 ? argv[at + 1] : undefined;
  if (at >= 0 && (!baseOption || baseOption.startsWith('-'))) {
    process.stderr.write('[pr-preflight] --base needs a branch name.\n');
    process.exit(2);
  }
  const positional = argv.filter((arg, index) => !arg.startsWith('-') && !(at >= 0 && index === at + 1));
  const result = preflight(positional[0] ?? process.cwd(), baseOption ? { base: baseOption } : {});
  if (result.error) {
    process.stderr.write(`[pr-preflight] ${result.error}\n`);
    process.exit(2);
  }
  if (argv.includes('--json')) {
    const { templateContent, ...rest } = result;
    process.stdout.write(`${JSON.stringify(rest, null, 2)}\n`);
    process.exit(result.blocks.length ? 1 : 0);
  }
  const lines = [`[pr-preflight] ${result.root} branch=${result.branch} base=origin/${result.base}`];
  for (const item of result.blocks) lines.push(`BLOCK: ${item}`);
  for (const item of result.warns) lines.push(`WARN: ${item}`);
  for (const item of result.notes) lines.push(`NOTE: ${item}`);
  lines.push('', result.ruleFiles.length
    ? `Re-read the commit, test and PR rules in: ${result.ruleFiles.join(', ')} (your earlier read may have been compacted away).`
    : 'No AGENTS.md, CLAUDE.md or CONTRIBUTING.md at the repository root.');
  lines.push(result.templateContent
    ? `\n── PR template (${result.template}); fill it truthfully ──\n${result.templateContent.trimEnd()}`
    : '\nNo PR template: describe what changed and why, how it was verified, and the risks.');
  lines.push(
    '',
    '── After publishing or pushing (required before final reply) ──',
    '- New PR: read back the published body, then check follow-up ownership BEFORE the first `pr_card` call:',
    '  1. Group chat or unrelated source task: show the source card with `published: false`, read its settings and hand off enabled follow-up to the dedicated PR task (`references/follow-up-setup.md`) instead of calling `pr_card(published: true)` in the source session.',
    '  2. Owning PR task: call cindy-github `pr_card` with `repo`, `pr`, and `published: true` (plus `card_id` if one exists; omit `following` — never pass `following: false` to suppress saved `auto_follow`, hand off to a dedicated task if this session should not own it; also show the Cindy task card for X and IM; use `pr_follow_settings` only if the card call returned no preferences).',
    '- Existing PR update: refresh `pr_card` and verify follow-up state. Report the actual follow-up state alongside the PR link (never end with only "waiting for CI/review").',
  );
  process.stdout.write(`${lines.join('\n')}\n`);
  process.exit(result.blocks.length ? 1 : 0);
}

function realpathOrSelf(target) {
  try { return fs.realpathSync(target); } catch { return target; }
}
// Run only when executed directly (tests import the functions). Compare real paths: the Skill
// directory may be reached through a link.
const entry = process.argv[1] ? realpathOrSelf(process.argv[1]) : null;
if (entry && entry === realpathOrSelf(fileURLToPath(import.meta.url))) main();

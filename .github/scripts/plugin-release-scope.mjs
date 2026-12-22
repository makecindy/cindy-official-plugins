// PR verification and Global publishing must agree on the impact of the same diff.
// Only the read-only jobs run this script. The publishing job consumes the matrix.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const frozenPath = '.github/frozen-plugins.json';
const withdrawn = new Set(['agy-acp', 'herdr']);
const bulkThreshold = 5;
const isSha = value => /^[0-9a-f]{40}$/i.test(value ?? '') && !/^0{40}$/.test(value);
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const paths = (...args) => git(...args).split('\0').filter(Boolean);

function readFrozen(after, files) {
  if (!files.includes(frozenPath)) return new Set();
  const plugins = JSON.parse(git('show', `${after}:${frozenPath}`))?.plugins;
  if (!plugins || typeof plugins !== 'object' || Array.isArray(plugins)) {
    throw new Error('.github/frozen-plugins.json must contain a "plugins" object');
  }
  return new Set(Object.keys(plugins));
}

function validBase(before, after) {
  if (!isSha(before)) return false;
  try {
    // Both workflows check out full history. A missing or unrelated base is not an empty tree.
    execFileSync('git', ['merge-base', '--is-ancestor', before, after], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

// Match package-plugin.sh's subtree export, without the shared legal files or generated version.
// Most plugins have no export rules. Only compare archives when a subtree has attributes.
export function packageChanged(directory, before, after, cwd) {
  const tree = ref => execFileSync('git', ['ls-tree', '-rz', ref, '--', `:(literal)${directory}`],
    { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const previous = tree(before);
  const current = tree(after);
  if (previous === current) return false;
  if (!previous || !current) return true;
  const attributes = '/.gitattributes\0';
  if (!previous.includes(attributes) && !current.includes(attributes)) return true;
  // Git only reads "@<seconds>" as an epoch when a timezone follows. A bare "@0" means now.
  const archive = ref => execFileSync('git', [
    '-c', 'core.autocrlf=false', 'archive', '--format=tar', '--mtime=@0 +0000', `${ref}:${directory}`,
  ], { cwd, maxBuffer: 300 * 1024 * 1024 });
  return !archive(before).equals(archive(after));
}

function parseManualPlugins(raw) {
  if (!raw) return [];
  const items = String(raw)
    .split(/[\s,，;；]+/)
    .map(token => token.trim())
    .filter(Boolean)
    .map(token => token.replace(/\/+$/, '') || token);
  return [...new Set(items)].sort();
}

export function releaseScope({ EVENT_NAME: event, BEFORE_SHA: before, AFTER_SHA: after, PUBLISH_ALL: all, PUBLISH_PLUGINS: manualPluginsRaw = '' }) {
  if (!isSha(after)) throw new Error('Missing target SHA');
  const manual = event === 'workflow_dispatch';
  const requestedManual = manual ? parseManualPlugins(manualPluginsRaw) : [];
  if (manual && requestedManual.length > 0 && all === 'true') {
    throw new Error('Cannot set both plugins and publish_all in the same workflow_dispatch run.');
  }
  if (manual && requestedManual.length === 0 && all !== 'true') {
    return { plugins: [], warning: '未指定插件目录且未勾选 publish_all，跳过手动提审。' };
  }
  if (!manual && event !== 'pull_request' && event !== 'push') throw new Error('Unexpected event');
  if (!manual && !validBase(before, after)) {
    if (event === 'pull_request') throw new Error('Invalid PR merge base');
    return { plugins: [], warning: '无法确认提审范围，缺少有效的主干基线，本次不提审。' };
  }

  const files = paths('ls-tree', '-r', '--name-only', '-z', after);
  const frozen = readFrozen(after, files);
  const roots = files.filter(file => file.endsWith('/ghost.json'))
    .map(file => file.slice(0, -'/ghost.json'.length)).sort();
  const rootSet = new Set(roots);
  const eligible = roots.filter(root => !withdrawn.has(root) && !frozen.has(root));
  if (manual && requestedManual.length > 0) {
    const unknown = requestedManual.filter(dir => !rootSet.has(dir));
    if (unknown.length) throw new Error(`Unknown plugin directory in workflow_dispatch plugins input: ${unknown.join(', ')}`);
    const withdrawnReq = requestedManual.filter(dir => withdrawn.has(dir));
    if (withdrawnReq.length) throw new Error(`Cannot manually publish withdrawn plugin: ${withdrawnReq.join(', ')}`);
    const frozenReq = requestedManual.filter(dir => frozen.has(dir));
    if (frozenReq.length) throw new Error(`Cannot manually publish frozen plugin: ${frozenReq.join(', ')}`);
    return { plugins: requestedManual, warning: `手动指定提审 ${requestedManual.length} 个插件：${requestedManual.join(', ')}。` };
  }
  if (manual) return { plugins: eligible, warning: `publish_all 已确认，手动全量提审 ${eligible.length} 个插件。` };

  const changed = paths('diff', '--name-only', '--no-renames', '-z', before, after, '--');
  const deepestFirst = [...roots].sort((a, b) => b.length - a.length);
  const owners = new Set(changed.map(file => deepestFirst.find(root => file.startsWith(root + '/'))));
  const touched = roots.filter(root => owners.has(root));
  const requested = eligible.filter(root => owners.has(root));
  const candidates = requested.filter(root => packageChanged(root, before, after));
  const skipped = requested.filter(root => !candidates.includes(root));
  const full = candidates.length > 0 && candidates.length === eligible.length;
  let warning = full
    ? `覆盖全部 ${candidates.length} 个可发插件，不自动提审。请在 main 手动运行并勾选 publish_all。`
    : candidates.length >= bulkThreshold
      ? `批量提审提醒：直接改动 ${candidates.length} 个可发插件，请确认范围。无需回复，不阻止合并。`
      : '';
  if (skipped.length) warning += `已排除 ${skipped.length} 个随包内容未变的插件。`;
  // PR tests also exercise frozen and withdrawn sources. Never use that list for production.
  const plugins = event === 'pull_request' ? touched : full ? [] : candidates;
  return { plugins, candidates, skipped, warning };
}

function main() {
  const { plugins, candidates = plugins, skipped = [], warning } = releaseScope(process.env);
  const matrix = plugins.map(directory => ({ directory }));
  appendFileSync(process.env.GITHUB_OUTPUT, `plugins=${JSON.stringify(matrix)}\n`);
  if (warning) console.log(`::warning title=Plugin release scope::${warning}`);
  if (!process.env.GITHUB_STEP_SUMMARY) return;
  try {
    const names = dirs => dirs.map(dir => '`' + dir.replace(/[^a-zA-Z0-9_./-]/g, '?') + '`').join(', ');
    appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      `### Global · ${process.env.AFTER_SHA.slice(0, 8)}\n\n${warning}\n\n候选插件（${candidates.length}） ${names(candidates) || '无'}\n` +
      (skipped.length ? `\n随包内容未变（${skipped.length}） ${names(skipped)}\n` : ''));
  } catch {
    console.log('::warning::Could not write the release summary.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

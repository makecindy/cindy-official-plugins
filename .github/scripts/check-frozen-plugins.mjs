// Block pull requests that modify plugins listed in .github/frozen-plugins.json.
// Reads the enforced freeze list from the base commit (merged with HEAD) so a PR
// touching a frozen plugin cannot bypass the gate by editing frozen-plugins.json
// in the same PR, while a dedicated unfreeze PR that only edits frozen-plugins.json
// passes cleanly.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const CONFIG_PATH = '.github/frozen-plugins.json';
const REQUIRED_FIELDS = ['reasonZh', 'reasonEn', 'guidanceZh', 'guidanceEn'];

const base = process.argv[2];
if (!/^[0-9a-f]{40}$/i.test(base ?? '')) {
  throw new Error('Pass the verified base commit SHA');
}

const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });

function hasBlobAt(ref, filePath) {
  try {
    execFileSync('git', ['cat-file', '-e', `${ref}:${filePath}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function parseFrozenConfig(raw, label) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${error.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON object`);
  }
  const { plugins } = parsed;
  if (!plugins || typeof plugins !== 'object' || Array.isArray(plugins)) {
    throw new Error(`${label} must contain a "plugins" object`);
  }
  const entries = new Map();
  for (const [plugin, value] of Object.entries(plugins)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(plugin) || plugin.includes('..')) {
      throw new Error(`${label}: invalid plugin directory name ${JSON.stringify(plugin)}`);
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`${label}: entry for ${JSON.stringify(plugin)} must be an object`);
    }
    for (const field of REQUIRED_FIELDS) {
      if (typeof value[field] !== 'string' || value[field].trim().length === 0) {
        throw new Error(`${label}: ${JSON.stringify(plugin)}.${field} must be a non-empty string`);
      }
    }
    if (value.issue !== undefined) {
      if (typeof value.issue !== 'string' || !/^https:\/\/\S+$/.test(value.issue)) {
        throw new Error(`${label}: ${JSON.stringify(plugin)}.issue must be an https:// URL`);
      }
    }
    entries.set(plugin, {
      issue: value.issue ?? '',
      reasonZh: value.reasonZh.trim(),
      reasonEn: value.reasonEn.trim(),
      guidanceZh: value.guidanceZh.trim(),
      guidanceEn: value.guidanceEn.trim(),
    });
  }
  return entries;
}

function readFrozenConfigAt(ref) {
  if (!hasBlobAt(ref, CONFIG_PATH)) return new Map();
  return parseFrozenConfig(git('show', `${ref}:${CONFIG_PATH}`), `${ref}:${CONFIG_PATH}`);
}

function escapeWorkflowCommandValue(text) {
  return String(text)
    .replaceAll('%', '%25')
    .replaceAll('\r', '%0D')
    .replaceAll('\n', '%0A');
}

function escapeWorkflowCommandProperty(text) {
  return escapeWorkflowCommandValue(text)
    .replaceAll(':', '%3A')
    .replaceAll(',', '%2C');
}

const headFrozen = readFrozenConfigAt('HEAD');
const baseFrozen = readFrozenConfigAt(base);

// Enforce the union of HEAD and base entries, with base taking precedence so a
// PR touching a frozen plugin cannot bypass or dilute its own freeze rule.
const enforced = new Map(headFrozen);
for (const [plugin, entry] of baseFrozen) {
  enforced.set(plugin, entry);
}

if (enforced.size === 0) {
  process.exit(0);
}

const changedFiles = git('diff', '--name-only', '--no-renames', '-z', base, 'HEAD', '--')
  .split('\0')
  .filter(Boolean);

const hits = [];
for (const [plugin, entry] of [...enforced.entries()].sort(([a], [b]) => a.localeCompare(b))) {
  const matched = changedFiles.filter(
    (file) => file === plugin || file.startsWith(`${plugin}/`),
  );
  if (matched.length > 0) {
    hits.push({ plugin, entry, files: matched });
  }
}

if (hits.length === 0) {
  process.exit(0);
}

const summaryBlocks = [];
for (const { plugin, entry, files } of hits) {
  const listedFiles = files.slice(0, 20);
  const moreCount = files.length - listedFiles.length;
  const title = escapeWorkflowCommandProperty(`Frozen plugin update blocked (${plugin})`);
  const annotationMessage = escapeWorkflowCommandValue(
    `${entry.reasonZh} ${entry.guidanceZh} | ${entry.reasonEn} ${entry.guidanceEn}`,
  );
  console.error(`::error title=${title}::${annotationMessage}`);
  console.error('');
  console.error(`=== Frozen plugin update blocked / 插件更新暂已冻结: ${plugin} ===`);
  console.error(`原因: ${entry.reasonZh}`);
  console.error(`后续推进: ${entry.guidanceZh}`);
  console.error(`Reason: ${entry.reasonEn}`);
  console.error(`Next steps: ${entry.guidanceEn}`);
  if (entry.issue) {
    console.error(`参考 / Reference: ${entry.issue}`);
  }
  console.error('涉及文件 / Changed files:');
  for (const file of listedFiles) {
    console.error(`  - ${file}`);
  }
  if (moreCount > 0) {
    console.error(`  ... and ${moreCount} more file(s)`);
  }
  console.error('');

  const blockLines = [
    `### 🚫 Plugin update temporarily frozen / 插件更新暂已冻结: \`${plugin}\``,
    '',
    `- **原因**：${entry.reasonZh}`,
    `- **后续推进**：${entry.guidanceZh}`,
    `- **Reason**: ${entry.reasonEn}`,
    `- **Next steps**: ${entry.guidanceEn}`,
  ];
  if (entry.issue) {
    blockLines.push(`- **参考 / Reference**: ${entry.issue}`);
  }
  blockLines.push(
    `- **涉及文件 / Changed files (${files.length})**: ${listedFiles.map((file) => `\`${file}\``).join(', ')}${moreCount > 0 ? ` (+${moreCount} more)` : ''}`,
    '',
  );
  summaryBlocks.push(blockLines.join('\n'));
}

if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summaryBlocks.join('\n')}\n`, 'utf8');
}

process.exit(1);

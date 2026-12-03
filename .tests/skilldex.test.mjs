import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createSkillDexEngine, parseSkillMarkdown } = require('../skilldex/node/engine.cjs');

function writeSkill(dir, name, description, extraBody = '') {
  const folder = path.join(dir, name);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(
    path.join(folder, 'SKILL.md'),
    `---\nname: ${name}\ndescription: "${description}"\n---\n\n# ${name}\n\n## Usage\n- Run /${name} on the current project\n${extraBody}\n`,
  );
  return folder;
}

function setupSkillDexFixture(t) {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-skilldex-'));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));

  const cindySkills = path.join(homeDir, '.cindy', 'skills');
  const sharedSkills = path.join(homeDir, '.agents', 'skills');
  const claudeSkills = path.join(homeDir, '.claude', 'skills');
  const codexSessions = path.join(homeDir, '.codex', 'sessions', '2026', '12');

  fs.mkdirSync(cindySkills, { recursive: true });
  fs.mkdirSync(sharedSkills, { recursive: true });
  fs.mkdirSync(claudeSkills, { recursive: true });
  fs.mkdirSync(codexSessions, { recursive: true });

  const uiAudit = writeSkill(sharedSkills, 'ui-audit', 'Audit frontend accessibility and contrast with /ui-audit');
  const unusedSkill = writeSkill(cindySkills, 'unused-helper', 'A local workflow helper that has zero invocations');

  // Create a duplicate symlink in ~/.claude/skills pointing to shared ui-audit
  fs.symlinkSync(uiAudit, path.join(claudeSkills, 'ui-audit'));

  // Write an always-on rule file
  fs.writeFileSync(path.join(homeDir, '.claude', 'CLAUDE.md'), '# Global instructions\nAlways write concise tests.\n'.repeat(10));

  // Write a simulated session transcript invoking ui-audit
  fs.writeFileSync(
    path.join(codexSessions, 'session-1.jsonl'),
    JSON.stringify({
      type: 'function_call',
      arguments: JSON.stringify({ path: `${sharedSkills}/ui-audit/SKILL.md` }),
    }) + '\n',
  );

  const engine = createSkillDexEngine({ homeDir });
  return { homeDir, uiAudit, unusedSkill, claudeSkills, engine };
}

test('audits cross-agent skills, usage transcripts including >2 MiB logs, duplicate groups, and rule token overhead', (t) => {
  const { homeDir, engine } = setupSkillDexFixture(t);
  // Add a >2 MiB transcript to ensure streaming parser does not skip large session files
  const bigLog = path.join(homeDir, '.claude', 'projects', 'demo', 'large-session.jsonl');
  fs.mkdirSync(path.dirname(bigLog), { recursive: true });
  const padLine = JSON.stringify({ type: 'assistant', text: 'x'.repeat(2048) }) + '\n';
  fs.writeFileSync(bigLog, padLine.repeat(1200) + JSON.stringify({
    type: 'assistant',
    text: `Read ${homeDir}/.cindy/skills/unused-helper/SKILL.md`,
  }) + '\n');

  const res = engine.audit({ refreshUsage: true });

  assert.equal(res.ok, true);
  assert.equal(res.summary.activeCount, 3);
  assert.equal(res.summary.duplicateGroupCount, 1);
  assert.equal(res.summary.unobservedArchivableCount, 0);
  assert.equal(res.summary.usageCoverage, 'partial-local-logs');
  assert.ok(res.summary.alwaysOnRuleTokens > 50);

  const auditedUi = res.skills.find((s) => s.dirName === 'ui-audit' && s.source === 'Shared');
  assert.ok(auditedUi);
  assert.equal(auditedUi.totalUseCount, 1);
  assert.equal(auditedUi.usageObserved, true);
  assert.equal(auditedUi.triggers.includes('/ui-audit'), true);

  const largeHit = res.skills.find((s) => s.dirName === 'unused-helper');
  assert.ok(largeHit);
  assert.equal(largeHit.totalUseCount, 1);
  assert.equal(largeHit.usageObserved, true);
});

test('refuses auto-deduplicating different-content name collisions and preserves symlink dependency chains and plugin targets', (t) => {
  const { homeDir, uiAudit, claudeSkills, engine } = setupSkillDexFixture(t);

  // 1. Name collision: different contents in Codex vs Cursor must NOT be auto-deduplicated
  const codexReview = writeSkill(path.join(homeDir, '.codex', 'skills'), 'review', 'Codex PR reviewer');
  const cursorReview = writeSkill(path.join(homeDir, '.cursor', 'skills'), 'review', 'Cursor UI reviewer');
  assert.ok(codexReview && cursorReview);

  // 2. Chained symlink: Shared -> Claude -> real source (Claude must be preserved if Shared is kept)
  const externalReal = writeSkill(path.join(homeDir, 'custom-skills'), 'chained-skill', 'Chained skill');
  const claudeChain = path.join(claudeSkills, 'chained-skill');
  const sharedChain = path.join(homeDir, '.agents', 'skills', 'chained-skill');
  fs.symlinkSync(externalReal, claudeChain);
  fs.symlinkSync(claudeChain, sharedChain);

  // 3. Unarchivable AGY Plugin symlink pointing to a managed skill dir must protect that real dir
  const pluginSkillDir = path.join(homeDir, '.gemini', 'config', 'plugins', 'demo-plugin', 'skills');
  fs.mkdirSync(pluginSkillDir, { recursive: true });
  const sharedTarget = writeSkill(path.join(homeDir, '.agents', 'skills'), 'plugin-backed', 'Shared plugin-backed skill');
  fs.symlinkSync(sharedTarget, path.join(pluginSkillDir, 'plugin-backed'));
  const extraCodexLink = path.join(homeDir, '.codex', 'skills', 'plugin-backed');
  fs.symlinkSync(sharedTarget, extraCodexLink);

  const audited = engine.audit();
  const collisionGroup = audited.duplicates.find((d) => d.id === 'review');
  assert.ok(collisionGroup);
  assert.equal(collisionGroup.kind, 'name-collision');
  assert.equal(collisionGroup.canDeduplicate, false);

  assert.throws(() => engine.deduplicateGroup('review'), /different contents/);
  assert.equal(fs.existsSync(codexReview), true);
  assert.equal(fs.existsSync(cursorReview), true);

  const chainedGroup = audited.duplicates.find((d) => d.id === 'chained-skill');
  assert.ok(chainedGroup);
  assert.equal(chainedGroup.canDeduplicate, false);
  engine.deduplicateGroup('chained-skill');
  assert.equal(fs.existsSync(claudeChain), true);
  assert.equal(fs.existsSync(path.join(sharedChain, 'SKILL.md')), true);

  const pluginDedup = engine.deduplicateGroup('plugin-backed');
  assert.equal(pluginDedup.unlinkedSymlinks, 1);
  assert.equal(pluginDedup.archivedCopies, 0);
  assert.equal(fs.existsSync(path.join(sharedTarget, 'SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(pluginSkillDir, 'plugin-backed', 'SKILL.md')), true);
  assert.equal(fs.existsSync(extraCodexLink), false);
  assert.ok(uiAudit);
});

test('keeps relative symlinks visible and restorable in archive and refuses overwriting conflicts on restore', (t) => {
  const { homeDir, engine } = setupSkillDexFixture(t);
  const cindySkills = path.join(homeDir, '.cindy', 'skills');
  const realDir = writeSkill(cindySkills, 'real-base', 'Real base skill');
  const aliasLink = path.join(cindySkills, 'alias-base');
  fs.symlinkSync('real-base', aliasLink);

  const archived = engine.archiveOrRestore({ mode: 'archive', folderPaths: [aliasLink] });
  assert.equal(archived.moved, 1);
  assert.equal(fs.lstatSync(aliasLink, { throwIfNoEntry: false }), undefined);
  const archivedEntry = archived.audit.archivedSkills.find((s) => s.dirName === 'alias-base');
  assert.ok(archivedEntry);
  assert.equal(fs.existsSync(path.join(archivedEntry.folderPath, 'SKILL.md')), true);

  // Also test name conflict during archive -> restore preserves original name & refuses clobbering active
  const restored = engine.archiveOrRestore({ mode: 'restore', folderPaths: [archivedEntry.folderPath] });
  assert.equal(restored.moved, 1);
  assert.equal(fs.lstatSync(aliasLink).isSymbolicLink(), true);
  assert.equal(fs.existsSync(path.join(realDir, 'SKILL.md')), true);

  // Archive unused-helper twice to verify slot rename + restore refusal when active name exists
  const helper = path.join(cindySkills, 'unused-helper');
  const firstArch = engine.archiveOrRestore({ mode: 'archive', folderPaths: [helper] });
  const slotPath = firstArch.movedPaths[0].to;
  writeSkill(cindySkills, 'unused-helper', 'New conflicting skill');
  assert.throws(
    () => engine.archiveOrRestore({ mode: 'restore', folderPaths: [slotPath] }),
    /already exists/,
  );
});

test('deduplication compares large attachments through the last byte before archiving a copy', (t) => {
  const { unusedSkill, claudeSkills, engine } = setupSkillDexFixture(t);
  const name = path.basename(unusedSkill);
  const copy = path.join(claudeSkills, name);
  const originalAsset = path.join(unusedSkill, 'asset.bin');
  const copiedAsset = path.join(copy, 'asset.bin');
  const bytes = Buffer.alloc(2 * 1024 * 1024 + 1, 0x41);
  fs.writeFileSync(originalAsset, bytes);
  fs.cpSync(unusedSkill, copy, { recursive: true });
  assert.equal(engine.audit().duplicates.find((group) => group.id === name).canDeduplicate, true);

  bytes[bytes.length - 1] = 0x42;
  fs.writeFileSync(copiedAsset, bytes);
  const group = engine.audit().duplicates.find((entry) => entry.id === name);
  assert.equal(group.kind, 'name-collision');
  assert.equal(group.canDeduplicate, false);
  assert.throws(() => engine.deduplicateGroup(name), /Refused to auto-deduplicate/);
  assert.deepEqual(fs.readFileSync(copiedAsset), bytes);

  fs.copyFileSync(originalAsset, copiedAsset);
  assert.equal(engine.deduplicateGroup(name).archivedCopies, 1);
  assert.ok(fs.existsSync(originalAsset));
});

test('deduplication leaves both copies active when attachment reads fail', (t) => {
  const { unusedSkill, claudeSkills, engine } = setupSkillDexFixture(t);
  const name = path.basename(unusedSkill);
  const copy = path.join(claudeSkills, name);
  fs.writeFileSync(path.join(unusedSkill, 'unreadable.bin'), 'attachment');
  fs.cpSync(unusedSkill, copy, { recursive: true });

  const open = fs.openSync;
  t.mock.method(fs, 'openSync', (file, ...args) => {
    if (path.basename(file) === 'unreadable.bin') throw new Error('simulated read failure');
    return open(file, ...args);
  });
  const group = engine.audit().duplicates.find((entry) => entry.id === name);
  assert.equal(group.canDeduplicate, false);
  assert.throws(() => engine.deduplicateGroup(name), /Refused to auto-deduplicate/);
  assert.ok(fs.existsSync(copy));
  assert.ok(fs.existsSync(unusedSkill));
});

test('deduplication preserves linked entries when the directory scan reaches its limit', (t) => {
  const { uiAudit, claudeSkills, engine } = setupSkillDexFixture(t);
  const assets = path.join(uiAudit, 'assets');
  fs.mkdirSync(assets);
  for (let i = 0; i < 2001; i += 1) {
    fs.writeFileSync(path.join(assets, String(i)), '');
  }

  const group = engine.audit().duplicates.find((entry) => entry.id === 'ui-audit');
  assert.equal(group.canDeduplicate, false);
  assert.throws(() => engine.deduplicateGroup('ui-audit'), /Refused to auto-deduplicate/);
  assert.ok(fs.lstatSync(path.join(claudeSkills, 'ui-audit')).isSymbolicLink());
});

test('archives and restores managed skills non-destructively and rejects outside paths', (t) => {
  const { homeDir, unusedSkill, engine } = setupSkillDexFixture(t);

  const outsideSecret = path.join(homeDir, 'Documents', 'not-a-skill');
  fs.mkdirSync(outsideSecret, { recursive: true });
  fs.writeFileSync(path.join(outsideSecret, 'SKILL.md'), '---\nname: fake\ndescription: fake\n---\n');

  assert.throws(
    () => engine.archiveOrRestore({ mode: 'archive', folderPaths: [outsideSecret] }),
    /outside managed user skill directories/,
  );
  assert.throws(
    () => engine.inspectSkill(outsideSecret),
    /not in the scanned local skill catalog/,
  );

  const archived = engine.archiveOrRestore({ mode: 'archive', folderPaths: [unusedSkill] });
  assert.equal(archived.moved, 1);
  assert.equal(archived.audit.summary.archivedCount, 1);
  assert.equal(fs.existsSync(unusedSkill), false);

  const archivedFolder = archived.audit.archivedSkills[0].folderPath;
  const restored = engine.archiveOrRestore({ mode: 'restore', folderPaths: [archivedFolder] });
  assert.equal(restored.moved, 1);
  assert.equal(restored.audit.summary.archivedCount, 0);
  assert.equal(fs.existsSync(unusedSkill), true);
});

test('deduplicates redundant symlink without deleting real target skill directory', (t) => {
  const { uiAudit, claudeSkills, engine } = setupSkillDexFixture(t);
  const res = engine.deduplicateGroup('ui-audit');

  assert.equal(res.ok, true);
  assert.equal(res.unlinkedSymlinks, 1);
  assert.equal(fs.existsSync(path.join(uiAudit, 'SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(claudeSkills, 'ui-audit')), false);
  assert.equal(res.audit.summary.duplicateGroupCount, 0);
});

test('parses YAML frontmatter, triggers, and sample prompts accurately', () => {
  const parsed = parseSkillMarkdown(
    '---\nname: swift-review\ndescription: Review Swift concurrency with /swift-review\n---\n# Examples\n- Check actor isolation in Sources/\n',
    'fallback',
  );
  assert.equal(parsed.name, 'swift-review');
  assert.equal(parsed.triggers.includes('/swift-review'), true);
  assert.equal(parsed.samplePrompts[0], 'Check actor isolation in Sources/');
});

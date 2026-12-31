import assert from 'node:assert/strict';
// The workflow is shared source outside plugin directories. Run its behavioral
// and bundled-source checks even when no plugin-prefixed test was selected.
import './mail-compose.test.mjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolvePluginVersion } from '../.github/scripts/resolve-plugin-version.mjs';
import { validateGhostManifest } from './contracts/plugin-manifest.bcdea7e27f97.mjs';

const root = path.resolve(import.meta.dirname, '..');

const MAX_BASIC_UNCOMPRESSED_BYTES = 32 * 1024 * 1024;
const MAX_SERVER_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_ICON_BYTES = 512 * 1024;
const MAX_LOCALE_BYTES = 64 * 1024;
const MAX_SKILL_MD_BYTES = 64 * 1024;
const MAX_MANUAL_MD_BYTES = 64 * 1024;
const ROOT_PACKAGE_FILES = ['LICENSE', 'NOTICE', 'TRADEMARKS.md', 'TRADEMARKS.zh-CN.md'];
const RESERVED_CLIENT_FILES = new Set(['.disabled', '.cindy-trust.json']);
const RESERVED_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const pluginDirs = pluginRootsAt('HEAD');

function readUtf8(file, maxBytes = Number.POSITIVE_INFINITY) {
  const bytes = fs.readFileSync(file);
  assert.ok(bytes.byteLength <= maxBytes, `${path.relative(root, file)} exceeds ${maxBytes} bytes`);
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

function readJson(file, maxBytes) {
  return JSON.parse(readUtf8(file, maxBytes));
}

function git(args, cwd = root) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

function trackedFiles(pluginDir) {
  const output = execFileSync(
    'git',
    ['ls-tree', '-r', '-z', 'HEAD', '--', pluginDir],
    { cwd: root, encoding: 'buffer', maxBuffer: 32 * 1024 * 1024 },
  );
  const files = new Map();
  for (const record of output.toString('utf8').split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    assert.ok(tab > 0, `unexpected git ls-tree record for ${pluginDir}`);
    const [mode] = record.slice(0, tab).split(' ');
    const fullPath = record.slice(tab + 1);
    const relativePath = fullPath.slice(pluginDir.length + 1);
    files.set(relativePath, { mode, fullPath, absolutePath: path.join(root, fullPath) });
  }
  return files;
}

function requireTrackedFile(files, pluginDir, relativePath, maxBytes) {
  const entry = files.get(relativePath);
  assert.ok(entry, `${pluginDir}: declared file is not tracked: ${relativePath}`);
  assert.ok(entry.mode === '100644' || entry.mode === '100755', `${pluginDir}: not a regular file: ${relativePath}`);
  const size = fs.statSync(entry.absolutePath).size;
  if (maxBytes !== undefined) {
    assert.ok(size <= maxBytes, `${pluginDir}/${relativePath} exceeds ${maxBytes} bytes`);
  }
  return entry.absolutePath;
}

function isSafePackagePath(value) {
  if (!value || value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) return false;
  const segments = value.split('/');
  return segments.every((segment) =>
    segment !== '' &&
    segment !== '.' &&
    segment !== '..' &&
    segment !== '__MACOSX' &&
    !/[\u0000-\u001f<>:"|?*]/.test(segment) &&
    !/[ .]$/.test(segment) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(segment));
}

function jsonPointerEscape(value) {
  return value.replaceAll('~', '~0').replaceAll('/', '~1');
}

function collectSchemaTextPointers(schema, pointer = '', result = new Map()) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return result;
  const fields = new Set();
  if (typeof schema.title === 'string') fields.add('title');
  if (typeof schema.description === 'string') fields.add('description');
  if (fields.size > 0) result.set(pointer, fields);
  for (const keyword of ['$defs', 'definitions', 'properties', 'patternProperties', 'dependentSchemas']) {
    const children = schema[keyword];
    if (!children || typeof children !== 'object' || Array.isArray(children)) continue;
    for (const [key, child] of Object.entries(children)) {
      collectSchemaTextPointers(child, `${pointer}/${jsonPointerEscape(keyword)}/${jsonPointerEscape(key)}`, result);
    }
  }
  for (const keyword of ['items', 'additionalProperties', 'contains', 'propertyNames', 'if', 'then', 'else', 'not']) {
    collectSchemaTextPointers(schema[keyword], `${pointer}/${jsonPointerEscape(keyword)}`, result);
  }
  for (const keyword of ['allOf', 'anyOf', 'oneOf', 'prefixItems']) {
    const children = schema[keyword];
    if (!Array.isArray(children)) continue;
    children.forEach((child, index) =>
      collectSchemaTextPointers(child, `${pointer}/${jsonPointerEscape(keyword)}/${index}`, result));
  }
  return result;
}

function assertText(value, label, max) {
  assert.equal(typeof value, 'string', `${label} must be a string`);
  assert.ok(value.trim().length > 0 && value.length <= max, `${label} must contain 1-${max} characters`);
}

function validateOfficialManifest(pluginDir, manifest) {
  assert.ok(manifest && typeof manifest === 'object' && !Array.isArray(manifest), `${pluginDir}/ghost.json must be an object`);
  const protocolResult = validateGhostManifest(manifest);
  assert.ok(protocolResult.ok, `${pluginDir}/ghost.json is rejected by Cindy: ${protocolResult.reason}`);
  assert.ok(manifest.schemaVersion === 2 || manifest.schemaVersion === 3, `${pluginDir}: unsupported ghost.json schemaVersion`);
  assert.match(manifest.id ?? '', /^[a-z0-9][a-z0-9-]{0,31}$/, `${pluginDir}: invalid plugin id`);
  stableSemver(manifest.version, pluginDir);
  assertText(manifest.name, `${pluginDir}.name`, 64);
  assertText(manifest.description, `${pluginDir}.description`, 300);
  assertText(manifest.whenToUse, `${pluginDir}.whenToUse`, 300);
  if (manifest.author !== undefined) assertText(manifest.author, `${pluginDir}.author`, 64);
  assert.ok(isSafePackagePath(manifest.entry), `${pluginDir}.entry must be a safe relative path`);
  assert.ok(manifest.launch === undefined || manifest.launch === 'on-demand' || manifest.launch === 'resident', `${pluginDir}.launch must be on-demand or resident`);
  if (manifest.schemaVersion === 2) {
    assert.ok(Array.isArray(manifest.slots), `${pluginDir}.slots must be an array`);
    assert.equal(new Set(manifest.slots).size, manifest.slots.length, `${pluginDir}.slots contains duplicates`);
    // Identifier syntax belongs to the protocol; this repository is not a Host capability allowlist.
  } else {
    assert.equal(Object.hasOwn(manifest, 'slots'), false, `${pluginDir}: Manifest v3 must not contain slots`);
    assertManifestV3MinCindyVersion(pluginDir, manifest);
  }
  if (manifest.tools !== undefined) {
    assert.ok(Array.isArray(manifest.tools) && manifest.tools.length > 0 && manifest.tools.length <= 16, `${pluginDir}.tools must contain 1-16 entries`);
    const toolNames = new Set();
    for (const tool of manifest.tools) {
      assert.ok(tool && typeof tool === 'object' && !Array.isArray(tool), `${pluginDir}.tools entries must be objects`);
      assert.match(tool.name ?? '', /^[a-z][a-z0-9_-]{0,63}$/, `${pluginDir}: invalid tool name`);
      assert.ok(!toolNames.has(tool.name), `${pluginDir}: duplicate tool name ${tool.name}`);
      toolNames.add(tool.name);
      assertText(tool.description, `${pluginDir}.tools.${tool.name}.description`, 1024);
      if (tool.parameters !== undefined) {
        assert.ok(tool.parameters && typeof tool.parameters === 'object' && !Array.isArray(tool.parameters), `${pluginDir}.tools.${tool.name}.parameters must be an object`);
        assert.ok(JSON.stringify(tool.parameters).length <= 16_384, `${pluginDir}.tools.${tool.name}.parameters exceeds 16KB`);
      }
    }
  }
  if (manifest.schemaVersion === 2) {
    assert.equal(manifest.slots.includes('tool'), manifest.tools !== undefined, `${pluginDir}: tool slot and tools declarations must appear together`);
  }
  return manifest;
}

function validateLocalizedLabels(raw, declarations, label) {
  if (raw === undefined) return;
  assert.ok(declarations.length > 0, `${label} is present but the manifest declares no matching items`);
  assert.ok(raw && typeof raw === 'object' && !Array.isArray(raw), `${label} must be an object`);
  const expected = new Map(declarations.map((item) => [item.key, item]));
  for (const [key, localized] of Object.entries(raw)) {
    const declaration = expected.get(key);
    assert.ok(declaration, `${label} contains unknown key ${key}`);
    assert.ok(localized && typeof localized === 'object' && !Array.isArray(localized), `${label}.${key} must be an object`);
    const allowed = new Set(declaration.hint === undefined ? ['label'] : ['label', 'hint']);
    for (const field of Object.keys(localized)) assert.ok(allowed.has(field), `${label}.${key} contains unknown field ${field}`);
    assertText(localized.label, `${label}.${key}.label`, 64);
    if (localized.hint !== undefined) assertText(localized.hint, `${label}.${key}.hint`, 200);
  }
}

function validateLocaleResource(pluginDir, locale, raw, manifest) {
  const label = `${pluginDir}/locales.${locale}`;
  assert.ok(raw && typeof raw === 'object' && !Array.isArray(raw), `${label} must be an object`);
  const allowed = new Set(['name', 'description', 'whenToUse', 'tools', 'panel', 'mainView', 'taskView', 'network', 'node', 'setup']);
  for (const field of Object.keys(raw)) assert.ok(allowed.has(field), `${label} contains unknown field ${field}`);
  assertText(raw.name, `${label}.name`, 64);
  assertText(raw.description, `${label}.description`, 300);
  assertText(raw.whenToUse, `${label}.whenToUse`, 300);

  const expectedTools = new Map((manifest.tools ?? []).map((tool) => [tool.name, tool]));
  const actualTools = raw.tools ?? {};
  assert.ok(actualTools && typeof actualTools === 'object' && !Array.isArray(actualTools), `${label}.tools must be an object`);
  assert.deepEqual(Object.keys(actualTools).sort(), [...expectedTools.keys()].sort(), `${label}.tools keys`);
  for (const [name, localized] of Object.entries(actualTools)) {
    const tool = expectedTools.get(name);
    assert.ok(tool, `${label}.tools contains unknown tool ${name}`);
    assert.ok(localized && typeof localized === 'object' && !Array.isArray(localized), `${label}.tools.${name} must be an object`);
    for (const field of Object.keys(localized)) {
      assert.ok(field === 'description' || field === 'parameters', `${label}.tools.${name} contains unknown field ${field}`);
    }
    assertText(localized.description, `${label}.tools.${name}.description`, 1024);
    if (localized.parameters !== undefined) {
      assert.ok(localized.parameters && typeof localized.parameters === 'object' && !Array.isArray(localized.parameters), `${label}.tools.${name}.parameters must be an object`);
      const expectedPointers = collectSchemaTextPointers(tool.parameters);
      assert.ok(expectedPointers.size > 0, `${label}.tools.${name}.parameters is present but the schema has no localizable text`);
      for (const [pointer, text] of Object.entries(localized.parameters)) {
        assert.ok(expectedPointers.has(pointer), `${label}.tools.${name}.parameters contains unknown pointer ${pointer}`);
        assert.ok(text && typeof text === 'object' && !Array.isArray(text), `${label}.tools.${name}.parameters.${pointer} must be an object`);
        const allowedFields = expectedPointers.get(pointer);
        for (const field of Object.keys(text)) assert.ok(allowedFields.has(field), `${label}.tools.${name}.parameters.${pointer} contains unknown field ${field}`);
        if (text.title !== undefined) assertText(text.title, `${label}.tools.${name}.parameters.${pointer}.title`, 256);
        if (text.description !== undefined) assertText(text.description, `${label}.tools.${name}.parameters.${pointer}.description`, 1024);
      }
    }
  }

  // Host contract: a page title may be translated only when the manifest declares one.
  for (const field of ['mainView', 'taskView']) {
    if (raw[field] === undefined) continue;
    assert.ok(manifest[field]?.title, `${label}.${field} is present but manifest.${field}.title is absent`);
    assert.ok(raw[field] && typeof raw[field] === 'object' && !Array.isArray(raw[field]), `${label}.${field} must be an object`);
    assert.deepEqual(Object.keys(raw[field]), ['title'], `${label}.${field} fields`);
    assertText(raw[field].title, `${label}.${field}.title`, 64);
  }

  if (raw.panel !== undefined) {
    assert.ok(manifest.panel?.title, `${label}.panel is present but manifest.panel.title is absent`);
    assert.ok(raw.panel && typeof raw.panel === 'object' && !Array.isArray(raw.panel), `${label}.panel must be an object`);
    assert.deepEqual(Object.keys(raw.panel), ['title'], `${label}.panel fields`);
    assertText(raw.panel.title, `${label}.panel.title`, 64);
  }
  if (raw.network !== undefined) {
    assert.ok(raw.network && typeof raw.network === 'object' && !Array.isArray(raw.network), `${label}.network must be an object`);
    assert.ok((manifest.network?.secrets?.length ?? 0) + (manifest.network?.connections?.length ?? 0) > 0, `${label}.network is present but the manifest declares no credentials or connections`);
    const allowedNetwork = new Set(['secrets', 'connections']);
    for (const field of Object.keys(raw.network)) assert.ok(allowedNetwork.has(field), `${label}.network contains unknown field ${field}`);
    validateLocalizedLabels(raw.network.secrets, manifest.network?.secrets ?? [], `${label}.network.secrets`);
    validateLocalizedLabels(raw.network.connections, manifest.network?.connections ?? [], `${label}.network.connections`);
  }
  if (raw.node !== undefined) {
    assert.ok(raw.node && typeof raw.node === 'object' && !Array.isArray(raw.node), `${label}.node must be an object`);
    assert.ok((manifest.node?.secretBindings?.length ?? 0) > 0, `${label}.node is present but the manifest declares no secret bindings`);
    assert.deepEqual(Object.keys(raw.node), ['secretBindings'], `${label}.node fields`);
    validateLocalizedLabels(raw.node.secretBindings, manifest.node?.secretBindings ?? [], `${label}.node.secretBindings`);
  }
  if (raw.setup !== undefined) {
    assert.ok(raw.setup && typeof raw.setup === 'object' && !Array.isArray(raw.setup), `${label}.setup must be an object`);
    assert.deepEqual(Object.keys(raw.setup), ['kv'], `${label}.setup fields`);
    const declarations = [];
    for (const group of manifest.setup?.requires ?? []) {
      for (const requirement of group.anyOf) {
        if (requirement.kind === 'kv') declarations.push({ key: requirement.key });
      }
    }
    validateLocalizedLabels(raw.setup.kv, declarations, `${label}.setup.kv`);
  }
}

function parseFrontmatterScalar(raw, label) {
  const value = raw.trim();
  if (value.startsWith("'")) {
    assert.ok(value.endsWith("'"), `${label} must be a single-line YAML scalar without a trailing comment`);
    return value.slice(1, -1).replaceAll("''", "'");
  }
  if (value.startsWith('"')) {
    assert.ok(value.endsWith('"'), `${label} must be a single-line YAML scalar without a trailing comment`);
    try {
      return JSON.parse(value);
    } catch {
      assert.fail(`${label} must use valid JSON-compatible escapes when double quoted`);
    }
  }
  const comment = value.startsWith('#') ? 0 : value.search(/\s+#/);
  const plain = (comment === -1 ? value : value.slice(0, comment)).trimEnd();
  assert.doesNotMatch(plain, /:\s/, `${label} containing ": " must be quoted`);
  return plain;
}

function validateSkillFrontmatter(pluginDir, file, item) {
  const source = readUtf8(file, MAX_SKILL_MD_BYTES).replaceAll('\r\n', '\n');
  assert.ok(source.startsWith('---\n'), `${pluginDir}/${item.dir}/SKILL.md must start with YAML frontmatter`);
  const end = source.indexOf('\n---\n', 4);
  assert.ok(end > 4, `${pluginDir}/${item.dir}/SKILL.md has unterminated YAML frontmatter`);
  const values = new Map();
  for (const line of source.slice(4, end).split('\n')) {
    const match = /^(name|description):\s*(.+)$/.exec(line);
    if (!match) continue;
    assert.ok(!values.has(match[1]), `${pluginDir}/${item.dir}/SKILL.md repeats ${match[1]}`);
    values.set(match[1], parseFrontmatterScalar(match[2], `${pluginDir}/${item.dir}/SKILL.md ${match[1]}`));
  }
  assert.equal(values.get('name'), item.name, `${pluginDir}/${item.dir}/SKILL.md frontmatter name must match ghost.json`);
  assert.equal(values.get('description'), item.description, `${pluginDir}/${item.dir}/SKILL.md frontmatter description must match ghost.json`);
}

function validateSetup(pluginDir, raw, manifest) {
  if (raw.setup === undefined) return undefined;
  const label = `${pluginDir}/ghost.json.setup`;
  assert.ok(raw.setup && typeof raw.setup === 'object' && !Array.isArray(raw.setup), `${label} must be an object`);
  assert.ok(Array.isArray(raw.setup.requires) && raw.setup.requires.length <= 8, `${label}.requires must contain 0-8 groups`);
  const secrets = new Map([
    ...(manifest.network?.secrets ?? []).map((item) => [item.key, item]),
    ...(manifest.node?.secretBindings ?? []).map((item) => [item.key, item]),
  ]);
  const connections = new Set((manifest.network?.connections ?? []).map((item) => item.key));
  const groups = [];
  for (const [groupIndex, group] of raw.setup.requires.entries()) {
    assert.ok(group && typeof group === 'object' && !Array.isArray(group), `${label}.requires[${groupIndex}] must be an object`);
    assert.ok(Array.isArray(group.anyOf) && group.anyOf.length > 0 && group.anyOf.length <= 8, `${label}.requires[${groupIndex}].anyOf must contain 1-8 items`);
    const seen = new Set();
    const items = [];
    for (const requirement of group.anyOf) {
      let normalized;
      if (typeof requirement === 'string') {
        const match = /^(secret|connection):(.+)$/.exec(requirement);
        assert.ok(match, `${label}: invalid requirement ${JSON.stringify(requirement)}`);
        const [, kind, key] = match;
        if (kind === 'secret') {
          const declaration = secrets.get(key);
          assert.ok(declaration, `${label}: secret ${key} is not declared`);
          assert.notEqual(declaration.source, 'login-email', `${label}: login-email secrets are always ready and cannot be setup requirements`);
        } else {
          assert.ok(connections.has(key), `${label}: connection ${key} is not declared`);
        }
        normalized = { kind, key };
      } else {
        assert.ok(requirement && typeof requirement === 'object' && !Array.isArray(requirement), `${label}: requirements must be secret/connection references or kv objects`);
        assert.match(requirement.kv ?? '', /^[A-Za-z0-9_.-]{1,64}$/, `${label}: invalid kv key`);
        assert.ok(!RESERVED_RECORD_KEYS.has(requirement.kv), `${label}: reserved kv key ${requirement.kv}`);
        assertText(requirement.label, `${label}: kv ${requirement.kv} label`, 64);
        assert.ok(manifest.settingsHtml, `${label}: kv requirements need settingsHtml`);
        normalized = { kind: 'kv', key: requirement.kv, label: requirement.label };
      }
      const ref = `${normalized.kind}:${normalized.key}`;
      assert.ok(!seen.has(ref), `${label}: duplicate requirement ${ref} in one group`);
      seen.add(ref);
      items.push(normalized);
    }
    groups.push({ anyOf: items });
  }
  return { requires: groups };
}

function validatePluginSource(pluginDir, manifest, files = trackedFiles(pluginDir)) {
  // Only exact declared outputs may defer entry/resource existence to packaging.
  // The collector validates the complete declaration and all final references;
  // locale/Skill/Manual contents still receive the existing source validation.
  const dependencyConfig = files.get('binary-dependencies.json');
  const collectedTargets = dependencyConfig
    ? new Set(readJson(dependencyConfig.absolutePath, 256 * 1024).dependencies.flatMap(
      (dependency) => dependency.assets.flatMap(
        (asset) => asset.files.map((file) => file.target),
      ),
    ))
    : new Set();
  assert.ok(files.size > 0, `${pluginDir}: no tracked package files`);
  const seenFolded = new Map();
  let totalBytes = 0;
  for (const [relativePath, entry] of files) {
    assert.ok(isSafePackagePath(relativePath), `${pluginDir}: unsafe package path ${relativePath}`);
    assert.ok(entry.mode === '100644' || entry.mode === '100755', `${pluginDir}: symlinks and special files are forbidden: ${relativePath}`);
    const folded = relativePath.normalize('NFC').toLowerCase();
    assert.ok(!seenFolded.has(folded), `${pluginDir}: case-insensitive path conflict: ${seenFolded.get(folded)} / ${relativePath}`);
    seenFolded.set(folded, relativePath);
    totalBytes += fs.statSync(entry.absolutePath).size;
  }
  for (const [folded, relativePath] of seenFolded) {
    const segments = folded.split('/');
    for (let index = 1; index < segments.length; index += 1) {
      const ancestor = segments.slice(0, index).join('/');
      assert.ok(!seenFolded.has(ancestor), `${pluginDir}: file/directory path conflict: ${seenFolded.get(ancestor)} / ${relativePath}`);
    }
  }
  for (const rootFile of ROOT_PACKAGE_FILES) {
    const foldedRootFile = rootFile.toLowerCase();
    for (const [folded, relativePath] of seenFolded) {
      assert.ok(
        folded !== foldedRootFile && !folded.startsWith(`${foldedRootFile}/`),
        `${pluginDir}: ${relativePath} conflicts with the repository ${rootFile} added during packaging`,
      );
    }
    totalBytes += fs.statSync(path.join(root, rootFile)).size;
  }
  for (const reserved of RESERVED_CLIENT_FILES) {
    assert.ok(!seenFolded.has(reserved), `${pluginDir}: package contains client-reserved file ${reserved}`);
  }
  assert.ok(!seenFolded.has('cindy-signatures.json'), `${pluginDir}: source signatures become invalid when legal files are added during packaging`);
  const maxTotal = manifest.node ? MAX_SERVER_UNCOMPRESSED_BYTES : MAX_BASIC_UNCOMPRESSED_BYTES;
  assert.ok(totalBytes <= maxTotal, `${pluginDir}: uncompressed package exceeds ${maxTotal} bytes`);

  requireTrackedFile(files, pluginDir, 'ghost.json', MAX_MANIFEST_BYTES);
  const declaredFiles = [manifest.entry, manifest.panel?.html, manifest.mainView?.html, manifest.settingsHtml, manifest.icon]
    .filter(Boolean);
  if (manifest.node) declaredFiles.push(manifest.node.entry, ...(manifest.node.entries ?? []));
  for (const relativePath of declaredFiles) {
    if (!files.has(relativePath) && collectedTargets.has(relativePath)) continue;
    requireTrackedFile(files, pluginDir, relativePath, relativePath === manifest.icon ? MAX_ICON_BYTES : undefined);
  }
  if (manifest.icon && files.has(manifest.icon)) {
    assert.ok(fs.statSync(files.get(manifest.icon).absolutePath).size > 0, `${pluginDir}: icon is empty`);
  }

  assert.deepEqual(Object.keys(manifest.locales ?? {}).sort(), ['en', 'ja', 'ko', 'zh-CN'].sort(), `${pluginDir}: official plugins require four locales`);
  for (const [locale, relativePath] of Object.entries(manifest.locales ?? {})) {
    const localeFile = requireTrackedFile(files, pluginDir, relativePath, MAX_LOCALE_BYTES);
    validateLocaleResource(pluginDir, locale, readJson(localeFile, MAX_LOCALE_BYTES), manifest);
  }

  for (const item of manifest.skill?.items ?? []) {
    const skillFile = requireTrackedFile(files, pluginDir, `${item.dir}/SKILL.md`, MAX_SKILL_MD_BYTES);
    validateSkillFrontmatter(pluginDir, skillFile, item);
  }
  for (const item of manifest.manual?.items ?? []) {
    requireTrackedFile(files, pluginDir, `${item.dir}/MANUAL.md`, MAX_MANUAL_MD_BYTES);
    const prefix = `${item.dir}/`;
    const manualFiles = [...files.keys()].filter((name) => name.startsWith(prefix));
    assert.ok(manualFiles.length > 0, `${pluginDir}: manual directory is empty: ${item.dir}`);
    for (const relativePath of manualFiles) {
      assert.ok(relativePath.toLowerCase().endsWith('.md'), `${pluginDir}: manual directories may contain only Markdown: ${relativePath}`);
      const manualFile = requireTrackedFile(files, pluginDir, relativePath, MAX_MANUAL_MD_BYTES);
      const manualText = readUtf8(manualFile, MAX_MANUAL_MD_BYTES);
      assert.doesNotMatch(manualText, /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/, `${pluginDir}/${relativePath} contains forbidden control characters`);
    }
  }
}

function pluginRootsAt(revision, cwd = root) {
  return git(['ls-tree', '-r', '--name-only', revision], cwd)
    .split('\n')
    .filter((name) => name.endsWith('/ghost.json'))
    .map((name) => path.posix.dirname(name))
    .sort();
}

function stableSemver(version, pluginDir, field = 'ghost.json.version') {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(version);
  assert.ok(match, `${pluginDir}: ${field} must use major.minor.patch SemVer`);
  return match.slice(1).map(BigInt);
}

function assertManifestV3MinCindyVersion(pluginDir, manifest) {
  const parts = stableSemver(manifest.minCindyVersion, pluginDir, 'minCindyVersion');
  assert.ok(
    parts.some((part) => part > 0n),
    `${pluginDir}: minCindyVersion must name a released stable Cindy version, not 0.0.0`,
  );
}

function assertChangedPluginUsesManifestV3(pluginDir, manifest) {
  assert.equal(manifest.schemaVersion, 3, `${pluginDir}: changed plugin packages must migrate to schemaVersion 3`);
  assert.equal(Object.hasOwn(manifest, 'slots'), false, `${pluginDir}: Manifest v3 must not contain slots`);
  assertManifestV3MinCindyVersion(pluginDir, manifest);
}

function compareStableSemver(left, right, pluginDir) {
  const leftParts = stableSemver(left, pluginDir);
  const rightParts = stableSemver(right, pluginDir);
  for (let index = 0; index < leftParts.length; index += 1) {
    if (leftParts[index] > rightParts[index]) return 1;
    if (leftParts[index] < rightParts[index]) return -1;
  }
  return 0;
}

function validateIdMigrations(entries) {
  assert.ok(Array.isArray(entries), 'plugin-id-migrations.json must be an array');
  const fromIds = new Set();
  const toIds = new Set();
  for (const entry of entries) {
    assert.ok(entry && typeof entry === 'object' && !Array.isArray(entry), 'migration must be an object');
    assert.deepEqual(Object.keys(entry).sort(), ['from', 'serverPr', 'to'], 'migration needs exactly from, to and serverPr');
    for (const field of ['from', 'to']) {
      assert.match(entry[field], /^[a-z0-9][a-z0-9-]{0,31}$/, `migration ${field} must be a plugin id`);
    }
    assert.notEqual(entry.from, entry.to, 'migration must change the plugin id');
    assert.ok(!fromIds.has(entry.from) && !toIds.has(entry.to), 'migration IDs must be one-to-one');
    assert.match(entry.serverPr, /^https:\/\/github\.com\/xindong\/cindy-server\/pull\/[1-9]\d*$/, 'migration needs a Server PR URL');
    fromIds.add(entry.from);
    toIds.add(entry.to);
  }
  return entries;
}

function isRejectedUnpublishedSubmission(pluginDir, lastChange) {
  const rejectedSubmissions = new Map([
    // #356: only the official submission from #312 was rejected.
    ['misakanet', 'bfadffb3de352576d431a3279409cca82ad20dbc'],
    // #466: the official submission from #455 was rejected and archived before listing.
    ['grok-agent', 'd3ee8d1c287ee135ee7729a1ac859d5d36c5a5d1'],
  ]);
  return rejectedSubmissions.get(pluginDir) === lastChange;
}

function validateReleaseDiff({ cwd = root, base = process.env.BASE_SHA, head = process.env.HEAD_SHA } = {}) {
  const gitAt = (args) => git(args, cwd);
  if (!base && !head) return;
  assert.match(base ?? '', /^[0-9a-f]{40}$/i, 'BASE_SHA must be a commit SHA');
  assert.match(head ?? '', /^[0-9a-f]{40}$/i, 'HEAD_SHA must be a commit SHA');
  const target = gitAt(['rev-parse', 'HEAD']).trim();
  gitAt(['merge-base', '--is-ancestor', head, target]);
  const baseRoots = pluginRootsAt(base, cwd);
  const targetRoots = new Set(pluginRootsAt(target, cwd));
  const baseRootSet = new Set(baseRoots);
  // Only registrations already reviewed into the base may authorize a rename.
  // Older bases without a registry retain the original deny-all behavior.
  const registry = 'plugin-id-migrations.json';
  const migrations = gitAt(['ls-tree', '--name-only', base, '--', registry]).trim()
    ? validateIdMigrations(JSON.parse(gitAt(['show', `${base}:${registry}`]))) : [];
  const renamedRoots = new Map();
  for (const { from, to } of migrations) {
    if (!baseRootSet.has(from) || !targetRoots.has(to)) continue;
    assert.ok(!targetRoots.has(from) && !baseRootSet.has(to), `${from} -> ${to}: migration requires paired deletion and addition`);
    renamedRoots.set(from, to);
  }
  for (const pluginDir of baseRoots) {
    const afterDir = renamedRoots.get(pluginDir) ?? pluginDir;
    if (!targetRoots.has(afterDir)) {
      const lastChange = gitAt(['log', '-1', '--format=%H', base, '--', pluginDir]).trim();
      assert.ok(isRejectedUnpublishedSubmission(pluginDir, lastChange),
        `${pluginDir}: deleting or renaming an official plugin requires an explicit Server migration`);
      continue;
    }
    const before = JSON.parse(gitAt(['show', `${base}:${pluginDir}/ghost.json`]));
    const after = readJson(path.join(cwd, afterDir, 'ghost.json'), MAX_MANIFEST_BYTES);
    if (renamedRoots.has(pluginDir)) {
      assert.ok(before.id === pluginDir && after.id === afterDir, `${pluginDir}: migration manifest IDs must match the registered pair`);
    } else {
      assert.equal(after.id, before.id, `${pluginDir}: changing a published plugin id requires an explicit Server migration`);
    }
    const changed = gitAt(['diff', '--name-only', '--no-renames', base, target, '--', pluginDir]).trim();
    if (changed) {
      assert.ok(
        compareStableSemver(after.version, before.version, pluginDir) >= 0,
        `${pluginDir}: ghost.json.version cannot be lower than ${before.version}`,
      );
      assertChangedPluginUsesManifestV3(pluginDir, after);
    }
  }
  for (const pluginDir of targetRoots) {
    if (baseRootSet.has(pluginDir)) continue;
    const manifest = readJson(path.join(cwd, pluginDir, 'ghost.json'), MAX_MANIFEST_BYTES);
    stableSemver(manifest.version, pluginDir);
    assertChangedPluginUsesManifestV3(pluginDir, manifest);
  }
}

// Exercise the same Git-tree comparison as CI, without touching this checkout.
function releaseDiffFixture(t, { before, after, baseMigrations = [], headMigrations = baseMigrations, sharedChange }) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-id-migration-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const run = (args) => git(['-c', 'user.name=Contract fixture', '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], cwd).trim();
  run(['init', '--quiet']);
  const write = (plugins, migrations) => {
    for (const [id, overrides] of Object.entries(plugins)) {
      fs.mkdirSync(path.join(cwd, id), { recursive: true });
      fs.writeFileSync(path.join(cwd, id, 'ghost.json'), JSON.stringify({
        id, schemaVersion: 3, minCindyVersion: '0.1.0', version: '1.0.0', ...overrides,
      }));
    }
    if (migrations !== null) fs.writeFileSync(path.join(cwd, 'plugin-id-migrations.json'), JSON.stringify(migrations));
  };
  write(before, baseMigrations);
  run(['add', '.']);
  run(['commit', '--quiet', '-m', 'Base']);
  const base = run(['rev-parse', 'HEAD']);
  for (const id of Object.keys(before)) fs.rmSync(path.join(cwd, id), { recursive: true });
  fs.rmSync(path.join(cwd, 'plugin-id-migrations.json'), { force: true });
  write(after, headMigrations);
  if (sharedChange) fs.writeFileSync(path.join(cwd, sharedChange), 'Updated shared document');
  run(['add', '-A']);
  run(['commit', '--quiet', '--allow-empty', '-m', 'Target']);
  return () => validateReleaseDiff({ cwd, base, head: run(['rev-parse', 'HEAD']) });
}

const fixtureMigration = {
  from: 'old-plugin', to: 'new-plugin', serverPr: 'https://github.com/xindong/cindy-server/pull/1048',
};

test('migration registrations require unambiguous IDs and a traceable Server PR', () => {
  assert.doesNotThrow(() => validateIdMigrations(readJson(path.join(root, 'plugin-id-migrations.json'))));
  for (const invalid of [
    {}, [null], [{ ...fixtureMigration, from: '../old-plugin' }],
    [{ ...fixtureMigration, to: fixtureMigration.from }],
    [{ ...fixtureMigration, serverPr: 'https://example.test/pull/1048' }],
    [{ from: fixtureMigration.from, to: fixtureMigration.to }],
    [fixtureMigration, { ...fixtureMigration, to: 'another-target' }],
    [fixtureMigration, { ...fixtureMigration, from: 'another-source' }],
  ]) assert.throws(() => validateIdMigrations(invalid));
});

test('release diff permits a previously registered paired rename and unbumped routine updates', async (t) => {
  for (const [label, before, after, extra = {}] of [
    ['paired rename with bump', { 'old-plugin': {} }, { 'new-plugin': { version: '1.0.1' } }],
    ['paired rename without manual bump', { 'old-plugin': {} }, { 'new-plugin': {} }],
    ['registration alone', { 'old-plugin': {} }, { 'old-plugin': {} }],
    ['later update with bump', { 'new-plugin': {} }, { 'new-plugin': { version: '1.0.1' } }],
    ['ordinary update without manual bump', { 'old-plugin': {} }, { 'old-plugin': { name: 'Changed' } }],
    ['shared package change without manual bump', { 'old-plugin': {} }, { 'old-plugin': {} }, { sharedChange: 'NOTICE' }],
  ]) {
    await t.test(label, (t) => assert.doesNotThrow(releaseDiffFixture(t, {
      before, after, baseMigrations: [fixtureMigration], ...extra,
    })));
  }
});

test('root documents do not require unrelated legacy plugins to migrate', (t) => {
  const plugins = { 'old-plugin': { schemaVersion: 2 } };
  const check = (sharedChange) => releaseDiffFixture(t, { before: plugins, after: plugins, sharedChange });
  assert.doesNotThrow(check('TRADEMARKS.md'));
  assert.doesNotThrow(check('TRADEMARKS.zh-CN.md'));
  assert.doesNotThrow(check('NOTICE'));
  assert.doesNotThrow(check('LICENSE'));
});

test('only the exact rejected and unpublished submissions may be removed without migration', () => {
  const misakanet = 'bfadffb3de352576d431a3279409cca82ad20dbc';
  const grok = 'd3ee8d1c287ee135ee7729a1ac859d5d36c5a5d1';
  assert.equal(isRejectedUnpublishedSubmission('misakanet', misakanet), true);
  assert.equal(isRejectedUnpublishedSubmission('grok-agent', grok), true);
  assert.equal(isRejectedUnpublishedSubmission('misakanet', grok), false);
  assert.equal(isRejectedUnpublishedSubmission('grok-agent', misakanet), false);
  assert.equal(isRejectedUnpublishedSubmission('other-plugin', grok), false);
});

test('release diff rejects unregistered or incomplete migrations and retains package gates', async (t) => {
  const before = { 'old-plugin': {} };
  const after = { 'new-plugin': { version: '1.0.1' } };
  const cases = [
    ['unregistered rename', { baseMigrations: [] }, /explicit Server migration/],
    ['registration only in the rename PR', { baseMigrations: null, headMigrations: [fixtureMigration] }, /explicit Server migration/],
    ['deletion without replacement', { after: {} }, /explicit Server migration/],
    ['same MisakaNet ID introduced in a different commit', { before: { misakanet: {} }, after: {} }, /misakanet: deleting or renaming/],
    ['same Grok Agent ID introduced in a different commit', { before: { 'grok-agent': {} }, after: {} }, /grok-agent: deleting or renaming/],
    ['replacement without deletion', { after: { ...before, ...after } }, /paired deletion and addition/],
    ['target already existed', { before: { ...before, 'new-plugin': {} } }, /paired deletion and addition/],
    ['different target', { after: { 'other-plugin': { version: '1.0.1' } } }, /explicit Server migration/],
    ['different manifest id', { after: { 'new-plugin': { id: 'other-plugin', version: '1.0.1' } } }, /migration manifest IDs/],
    ['same-directory id change', { after: { 'old-plugin': { id: 'new-plugin', version: '1.0.1' } } }, /changing a published plugin id/],
    ['another plugin deleted alongside rename', { before: { ...before, 'unrelated-plugin': {} } }, /explicit Server migration/],
    ['lower version on rename', { after: { 'new-plugin': { version: '0.9.0' } } }, /cannot be lower/],
    ['lower version on update', { after: { 'old-plugin': { version: '0.9.0' } } }, /cannot be lower/],
    ['legacy replacement', { after: { 'new-plugin': { version: '1.0.1', schemaVersion: 2 } } }, /schemaVersion 3/],
    ['invalid minimum client', { after: { 'new-plugin': { version: '1.0.1', minCindyVersion: '0.0.0' } } }, /released stable Cindy version/],
  ];
  for (const [label, overrides, expected] of cases) {
    await t.test(label, (t) => assert.throws(releaseDiffFixture(t, {
      before, after, baseMigrations: [fixtureMigration], ...overrides,
    }), expected));
  }
});

test('version replay preserves the releases already submitted by #622', (t) => {
  if (git(['rev-parse', '--is-shallow-repository']).trim() === 'true') return t.skip('requires main history');
  const ref = '83b895f1f4dcf4999ff6c2b6dcd748a2ba464155';
  assert.equal(resolvePluginVersion('cindy-github', { ref: ref + '^' }).effective, '1.7.34');
  assert.equal(resolvePluginVersion('cindy-github', { ref }).effective, '1.7.35');
  assert.equal(resolvePluginVersion('cindy-figma', { ref }).effective, '1.0.0');
});

test('packaging auto-resolves strictly monotonic patch versions without manual PR bumps', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-auto-version-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const run = (args) => git([
    '-c', 'user.name=Version fixture',
    '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgsign=false',
    '-c', 'core.hooksPath=/dev/null',
    ...args,
  ], cwd).trim();
  const write = (rel, content) => {
    const dest = path.join(cwd, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content);
  };
  const commit = (msg) => {
    run(['add', '.']);
    run(['commit', '--quiet', '-m', msg]);
    return run(['rev-parse', 'HEAD']);
  };
  const writePlugin = (id, version, code = '// v1') => {
    write(`${id}/ghost.json`, JSON.stringify({ id, schemaVersion: 3, minCindyVersion: '0.1.0', version, entry: 'main.js' }, null, 2));
    write(`${id}/main.js`, code);
  };

  run(['init', '--quiet', '-b', 'main']);
  for (const file of ['LICENSE', 'NOTICE', 'TRADEMARKS.md', 'TRADEMARKS.zh-CN.md']) {
    write(file, `${file} text\n`);
  }
  writePlugin('alpha', '1.2.3', '// initial');
  writePlugin('beta', '0.5.0', '// initial');
  write('beta/.gitattributes', 'tooling export-ignore\n');
  const epoch = commit('epoch');
  assert.equal(resolvePluginVersion('alpha', { cwd, epoch }).effective, '1.2.3');
  assert.equal(resolvePluginVersion('alpha', { cwd, epoch }).changed, false);

  write('beta/tooling/build.mjs', '// not in the package');
  commit('chore(beta): adjust tooling only');
  assert.equal(resolvePluginVersion('beta', { cwd, epoch }).effective, '0.5.0');

  write('TRADEMARKS.md', 'Updated attribution');
  commit('docs: update trademarks');
  assert.equal(resolvePluginVersion('alpha', { cwd, epoch }).effective, '1.2.3');

  // Two unbumped fixes to alpha advance patch monotonically while beta stays at 0.5.0.
  write('TRADEMARKS.zh-CN.md', '更新图标归属');
  write('alpha/main.js', '// fix 1');
  commit('fix(alpha): 1');
  assert.equal(resolvePluginVersion('alpha', { cwd, epoch }).effective, '1.2.4');
  assert.equal(resolvePluginVersion('beta', { cwd, epoch }).effective, '0.5.0');

  write('alpha/main.js', '// fix 2');
  commit('fix(alpha): 2');
  assert.equal(resolvePluginVersion('alpha', { cwd, epoch }).effective, '1.2.5');

  // Stale manual bump (1.2.4 <= 1.2.5) still advances to 1.2.6 instead of colliding.
  writePlugin('alpha', '1.2.4', '// stale manual bump');
  commit('fix(alpha): stale manual bump');
  assert.equal(resolvePluginVersion('alpha', { cwd, epoch }).effective, '1.2.6');

  // Explicit minor jump is respected, and subsequent unbumped commits advance from it.
  writePlugin('alpha', '1.3.0', '// minor release');
  commit('feat(alpha): minor');
  assert.equal(resolvePluginVersion('alpha', { cwd, epoch }).effective, '1.3.0');
  assert.equal(resolvePluginVersion('alpha', { cwd, epoch }).changed, false);

  write('LICENSE', 'updated license\n');
  commit('chore: license');
  write('NOTICE', 'updated notice\n');
  commit('chore: notice');
  assert.equal(resolvePluginVersion('alpha', { cwd, epoch }).effective, '1.3.0');
  assert.equal(resolvePluginVersion('beta', { cwd, epoch }).effective, '0.5.0');

  write('beta/main.js', '// real fix');
  write('NOTICE', 'another notice\n');
  commit('fix(beta): update the plugin and notice together');
  assert.equal(resolvePluginVersion('alpha', { cwd, epoch }).effective, '1.3.0');
  assert.equal(resolvePluginVersion('beta', { cwd, epoch }).effective, '0.5.1');

  // End-to-end package-plugin.sh injects the resolved effective version into plugin.cindy.
  const outPkg = path.join(cwd, 'beta.cindy');
  execFileSync('bash', [path.join(root, '.github/scripts/package-plugin.sh'), 'beta', outPkg], {
    cwd,
    encoding: 'utf8',
  });
  const packagedManifest = JSON.parse(execFileSync('unzip', ['-p', outPkg, 'ghost.json'], { encoding: 'utf8' }));
  assert.equal(packagedManifest.version, '0.5.1');
  assert.equal(execFileSync('unzip', ['-p', outPkg, 'LICENSE'], { encoding: 'utf8' }), 'updated license\n');
  assert.equal(execFileSync('unzip', ['-p', outPkg, 'NOTICE'], { encoding: 'utf8' }), 'another notice\n');
  assert.equal(execFileSync('unzip', ['-p', outPkg, 'TRADEMARKS.md'], { encoding: 'utf8' }), 'Updated attribution');
  assert.equal(execFileSync('unzip', ['-p', outPkg, 'TRADEMARKS.zh-CN.md'], { encoding: 'utf8' }), '更新图标归属');

  // Registered plugin ID rename inherits the old directory's effective version so version never regresses.
  write('plugin-id-migrations.json', JSON.stringify([{ from: 'alpha', to: 'alpha-v2', serverPr: 'https://github.com/xindong/cindy-server/pull/1' }]));
  fs.rmSync(path.join(cwd, 'alpha'), { recursive: true, force: true });
  writePlugin('alpha-v2', '1.3.0', '// renamed with stale declared version');
  commit('feat(alpha-v2): migrate id from alpha');
  assert.equal(resolvePluginVersion('alpha-v2', { cwd, epoch }).effective, '1.3.1');
});

test('the pinned Cindy manifest contract rejects invalid manifest shapes', () => {
  const legacy = {
    schemaVersion: 2,
    id: 'legacy-contract-fixture',
    name: 'Legacy contract fixture',
    version: '1.0.0',
    entry: 'main.js',
    slots: ['tool'],
    tools: [{ name: 'run', description: 'Run the fixture' }],
  };
  assert.equal(validateGhostManifest(legacy).ok, true, 'legacy fixture must be valid');
  assert.equal(validateGhostManifest({ ...legacy, kind: 'declaration' }).ok, false, 'legacy kind must be rejected');
  assert.equal(
    validateGhostManifest({ ...legacy, panel: { html: legacy.entry } }).ok,
    false,
    'panel declaration without the panel slot must be rejected',
  );
  const direct = {
    schemaVersion: 3,
    minCindyVersion: '0.1.0',
    id: 'direct-contract-fixture',
    name: 'Direct contract fixture',
    version: '1.0.0',
    entry: 'main.js',
    tools: [{ name: 'run', description: 'Run the fixture' }],
    notify: true,
    futureCapability: { mode: 'preserved' },
  };
  const directResult = validateGhostManifest(direct);
  assert.equal(directResult.ok, true, 'Manifest v3 direct declarations must be accepted');
  assert.equal(Object.hasOwn(directResult.manifest, 'slots'), false, 'Manifest v3 output must not contain slots');
  assert.deepEqual(directResult.manifest.futureCapability, { mode: 'preserved' }, 'unknown v3 fields must survive normalization');
  assert.equal(validateGhostManifest({ ...direct, slots: ['tool'] }).ok, false, 'Manifest v3 slots must be rejected');
  assert.equal(validateGhostManifest({ ...direct, notify: false }).ok, false, 'Manifest v3 boolean capabilities must be literal true');
  assert.equal(
    validateGhostManifest({ ...direct, minCindyVersion: '0.0.1' }).ok,
    true,
    'Manifest v3 must not impose a repository-wide Cindy version floor',
  );
  assert.throws(
    () => assertManifestV3MinCindyVersion('direct-contract-fixture', { minCindyVersion: '0.0.0' }),
    /released stable Cindy version/,
    'official releases must not use the versionless development sentinel',
  );
});

test('releaseNotes remains optional and preserves complete text in both manifest formats', () => {
  for (const schemaVersion of [2, 3]) {
    const base = { schemaVersion, id: 'release-notes-fixture', name: 'Release notes',
      version: '1.0.0', entry: 'main.js', description: 'Fixture', whenToUse: 'Fixture',
      ...(schemaVersion === 2 ? { slots: [] } : { minCindyVersion: '0.1.0' }) };
    assert.doesNotThrow(() => validateOfficialManifest('release-notes-fixture', base));
    const omitted = validateGhostManifest(base);
    assert.equal(omitted.ok, true);
    assert.equal(Object.hasOwn(omitted.manifest, 'releaseNotes'), false,
      'omission must not create a summary or block an existing manifest');
    for (const releaseNotes of ['', '  ', '新增功能。\n修复问题。\n<script>plain text</script>', '完整说明。'.repeat(1200)]) {
      const manifest = { ...base, releaseNotes };
      assert.doesNotThrow(() => validateOfficialManifest('release-notes-fixture', manifest));
      const result = validateGhostManifest(manifest);
      assert.equal(result.ok, true);
      assert.equal(result.manifest.releaseNotes, releaseNotes, 'normalization must not trim or truncate text');
      assert.deepEqual(validateGhostManifest(result.manifest), result,
        'repeated normalization must preserve the same release notes');
    }
    for (const releaseNotes of [null, false, 42, [], { text: 'summary' }]) {
      const manifest = { ...base, releaseNotes };
      const result = validateGhostManifest(manifest);
      assert.equal(result.ok, false, `invalid releaseNotes: ${JSON.stringify(releaseNotes)}`);
      assert.match(result.reason, /releaseNotes/);
      assert.throws(() => validateOfficialManifest('release-notes-fixture', manifest), /releaseNotes/);
    }
  }
});

test('releaseNotes is optional in the standalone validator and invalid types fail early', (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-release-notes-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const manifestPath = path.join(temp, 'ghost.json');
  const base = { schemaVersion: 3, minCindyVersion: '0.1.0', id: 'release-notes-fixture',
    name: 'Release notes', version: '1.0.0', entry: 'main.js' };
  const validate = () => execFileSync(process.execPath,
    [path.join(root, 'scripts', 'validate-plugin-manifest.mjs'), manifestPath],
    { cwd: root, encoding: 'utf8', stdio: 'pipe' });
  for (const fields of [{}, { releaseNotes: '' }, { releaseNotes: '新增功能。\n修复问题。' }]) {
    fs.writeFileSync(manifestPath, JSON.stringify({ ...base, ...fields }));
    assert.match(validate(), /valid Cindy plugin manifest/);
  }
  fs.writeFileSync(manifestPath, JSON.stringify({ ...base, releaseNotes: 42 }));
  assert.throws(validate, (error) => error.status === 1 && /releaseNotes/.test(error.stderr));
});

test('showTaskPreferences is an optional card visibility flag in both manifest formats', () => {
  for (const schemaVersion of [2, 3]) {
    const base = { schemaVersion, id: 'task-preferences-fixture', name: 'Task preferences',
      version: '1.0.0', entry: 'main.js', description: 'Fixture', whenToUse: 'Fixture',
      ...(schemaVersion === 2 ? { slots: ['tool'] } : { minCindyVersion: '0.1.0' }),
      tools: [{ name: 'run', description: 'Run the fixture' }] };
    const omitted = validateGhostManifest(base);
    assert.equal(omitted.ok, true);
    assert.equal(Object.hasOwn(omitted.manifest, 'showTaskPreferences'), false,
      'omission must not insert a new field into existing normalized manifests');
    for (const showTaskPreferences of [true, false]) {
      const manifest = { ...base, showTaskPreferences };
      assert.doesNotThrow(() => validateOfficialManifest('task-preferences-fixture', manifest));
      const result = validateGhostManifest(manifest);
      assert.equal(result.ok, true);
      assert.equal(result.manifest.showTaskPreferences, showTaskPreferences);
      assert.deepEqual(validateGhostManifest(result.manifest), result,
        'repeated normalization must retain the explicit policy');
    }
    for (const showTaskPreferences of [null, 'false', 0, {}, []]) {
      assert.equal(validateGhostManifest({ ...base, showTaskPreferences }).ok, false,
        `invalid showTaskPreferences: ${JSON.stringify(showTaskPreferences)}`);
    }
  }
});

test('repository admission does not depend on the current Host capability catalog', () => {
  const base = { schemaVersion: 3, minCindyVersion: '0.1.0', id: 'future-contract',
    name: 'Future', version: '1.0.0', entry: 'main.js', description: 'Fixture', whenToUse: 'Fixture' };
  const extension = { mode: 'future', options: [1, null, { enabled: true }] };
  const declarations = {
    futureCapability: extension,
    mainView: { html: 'view.html', future: { enabled: true } },
    panel: { html: 'panel.html', future: extension },
    card: { future: extension },
    agent: { future: extension },
    preview: { hosts: ['example.test'], future: extension },
    skill: { items: [{ dir: 'skills/demo', name: 'demo', description: 'Demo', future: extension }], future: extension },
    manual: { items: [{ dir: 'manual/demo', name: 'demo', description: 'Demo', future: extension }], future: extension },
    node: { entry: 'worker.cjs', protocol: 'json-rpc-stdio', future: true,
      secretBindings: [{ key: 'token', label: 'Token', methods: ['run'], oauthSecret: 'future_account', future: true }] },
    cindy: { image: ['future-action'], future: { enabled: true } },
    subscribe: { topics: ['future-topic'], hooks: ['future-hook'], future: true },
    settingsHtml: 'settings.html',
  };
  const manifest = { ...base, ...declarations };
  assert.doesNotThrow(() => validateOfficialManifest('future-contract', manifest));
  const result = validateGhostManifest(manifest);
  assert.equal(result.ok, true);
  for (const [key, value] of Object.entries(declarations)) assert.deepEqual(result.manifest[key], value);
  assert.deepEqual(validateGhostManifest(result.manifest), result, 'repeated normalization must preserve extensions');
  assert.doesNotThrow(() => validateOfficialManifest('future-contract', {
    ...base, schemaVersion: 2, slots: ['future-slot', 'main-view'], mainView: { html: 'view.html' },
  }));
  assert.equal(validateGhostManifest({ ...manifest, node: { ...manifest.node, entry: '../escape.cjs' } }).ok, false);
  assert.equal(validateGhostManifest({ ...manifest, cindy: { image: [42] } }).ok, false);
  for (const invalid of [
    { panel: { html: '../escape.html', future: extension } },
    { card: { externalLinks: 'yes', future: extension } },
    { agent: { background: 'yes', future: extension } },
    { preview: { hosts: ['https://example.test/path'], future: extension } },
    { skill: { items: [{ dir: '../escape', name: 'demo', description: 'Demo' }], future: extension } },
    { manual: { items: [{ dir: '../escape', name: 'demo', description: 'Demo' }], future: extension } },
  ]) {
    assert.equal(validateGhostManifest({ ...base, ...invalid }).ok, false, JSON.stringify(invalid));
  }
});

test('mainView HTML must exist among tracked package files', () => {
  const pluginDir = 'cindy-github';
  const fixture = {
    ...readJson(path.join(root, pluginDir, 'ghost.json'), MAX_MANIFEST_BYTES),
    schemaVersion: 3,
    minCindyVersion: '1.0.0',
  };
  delete fixture.slots;
  assert.doesNotThrow(() => validatePluginSource(pluginDir, fixture), 'mainView remains optional');

  const present = { ...fixture, mainView: { html: 'settings.html' } };
  assert.doesNotThrow(() => validateOfficialManifest(pluginDir, present));
  assert.doesNotThrow(() => validatePluginSource(pluginDir, present));

  const missing = { ...fixture, mainView: { html: 'missing-main-view.html' } };
  assert.doesNotThrow(() => validateOfficialManifest(pluginDir, missing), 'a safe path is valid at the manifest layer');
  assert.throws(
    () => validatePluginSource(pluginDir, missing),
    /declared file is not tracked: missing-main-view\.html/,
    'package validation must reject a missing mainView HTML file',
  );
});

test('source checks defer only exact declared dependency outputs to final packaging', (t) => {
  const pluginDir = 'cindy-github';
  const fixture = readJson(path.join(root, pluginDir, 'ghost.json'), MAX_MANIFEST_BYTES);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-source-dependencies-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const configPath = path.join(temp, 'binary-dependencies.json');
  fs.writeFileSync(configPath, JSON.stringify({ schemaVersion: 1, dependencies: [{
    name: 'fixture', version: '1.0.0', license: 'LICENSE',
    assets: [{
        url: 'https://downloads.example.com/v1.0.0/fixture.zip', sha256: '0'.repeat(64), format: 'zip',
        files: [{ source: 'view.html', target: 'vendor/fixture/view.html' }],
    }],
  }] }));
  const files = trackedFiles(pluginDir);
  files.set('binary-dependencies.json', { mode: '100644', absolutePath: configPath });
  const collected = { ...fixture, mainView: { html: 'vendor/fixture/view.html' } };
  assert.doesNotThrow(() => validatePluginSource(pluginDir, collected, files));
  assert.throws(() => validatePluginSource(pluginDir, collected), /declared file is not tracked/);
  assert.throws(() => validatePluginSource(pluginDir, {
    ...fixture, mainView: { html: 'vendor/fixture/linux-x64/undeclared.html' },
  }, files), /declared file is not tracked/);
});

test('authoring docs provide a harness-independent Manifest-v3 path', () => {
  const docs = new Map([
    ['README.md', readUtf8(path.join(root, 'README.md'))],
    ['README.zh-CN.md', readUtf8(path.join(root, 'README.zh-CN.md'))],
    ['CONTRIBUTING.md', readUtf8(path.join(root, 'CONTRIBUTING.md'))],
    ['CONTRIBUTING.zh-CN.md', readUtf8(path.join(root, 'CONTRIBUTING.zh-CN.md'))],
  ]);

  for (const [file, contents] of docs) {
    for (const required of ['ghost.json', '.cindy', 'scripts/validate-plugin-manifest.mjs']) {
      assert.ok(contents.includes(required), `${file} must document ${required}`);
    }
    assert.match(contents, /harness/i, `${file} must make the authoring flow harness-independent`);
    assert.doesNotMatch(contents, /ghost_forge_guide/, `${file} must not require a Cindy-only guide tool`);
    assert.match(contents, /\bv2\b/i, `${file} must identify the legacy manifest version`);
    if (file.endsWith('.zh-CN.md')) {
      assert.ok(contents.includes('不要复制'), `${file} must warn against copying an existing ghost.json`);
    } else {
      assert.match(contents, /do \*\*not\*\* copy/i, `${file} must warn against copying an existing ghost.json`);
    }
  }

  for (const file of ['README.md', 'README.zh-CN.md']) {
    const contents = docs.get(file);
    assert.ok(
      contents.includes('.github/scripts/package-plugin.sh'),
      `${file} must use the tracked-content package script`,
    );
    assert.doesNotMatch(
      contents,
      /zip\s+-r\b/,
      `${file} must not recommend recursively packaging a working directory`,
    );
    for (const runtimeContract of ['cindy.onHostMessage', 'cindy.send', 'tool-result']) {
      assert.ok(contents.includes(runtimeContract), `${file} must document ${runtimeContract}`);
    }
    const jsonBlocks = [...contents.matchAll(/```json\n([\s\S]*?)\n```/g)].map((match) => match[1]);
    const manifestSource = jsonBlocks.find((block) => block.includes('"schemaVersion": 3'));
    assert.ok(manifestSource, `${file} must contain a minimal Manifest-v3 example`);
    const manifest = JSON.parse(manifestSource);
    const result = validateGhostManifest(manifest);
    assert.ok(result.ok, `${file} Manifest-v3 example is rejected by Cindy: ${result.reason}`);
    assert.equal(Object.hasOwn(manifest, 'slots'), false, `${file} Manifest-v3 example must not contain slots`);
  }

  const validatorOutput = execFileSync(
    process.execPath,
    [path.join(root, 'scripts', 'validate-plugin-manifest.mjs'), path.join(root, 'cindy-art')],
    { cwd: root, encoding: 'utf8' },
  );
  assert.match(validatorOutput, /valid Cindy plugin manifest/, 'the documented validator command must be executable');

  const pullRequestTemplate = readUtf8(path.join(root, '.github/PULL_REQUEST_TEMPLATE.md'));
  assert.doesNotMatch(pullRequestTemplate, /\bslots?\b/i, 'the PR template must use Manifest-v3 direct capability language');
  assert.match(pullRequestTemplate, /direct capability\s+fields/, 'the PR template must review direct capability declarations');
});

// Every settings page either exposes its preferences to agents or states why it does not.
// `connectionOnly` pages hold nothing but sign-in and credentials, which stay in the protected connection flow.
// `pending` is the debt that existed when this check was added: remove entries, never add one for a new plugin.
const AGENT_SETTINGS_PENDING_MAX = 21;

function agentSettingsProblems(manifests, coverage) {
  const problems = [];
  const connectionOnly = new Set(coverage.connectionOnly);
  const pending = new Set(Object.keys(coverage.pending));
  for (const id of new Set([...connectionOnly, ...pending])) {
    if (connectionOnly.has(id) && pending.has(id)) problems.push(`${id}: listed as both connectionOnly and pending`);
    if (!manifests.get(id)?.settingsHtml) problems.push(`${id}: listed without a settings page`);
  }
  if (pending.size > AGENT_SETTINGS_PENDING_MAX) problems.push('pending must not grow; declare agentSettings instead');
  for (const [id, manifest] of manifests) {
    const listed = connectionOnly.has(id) || pending.has(id);
    if (manifest.agentSettings === undefined) {
      if (manifest.settingsHtml && !listed) problems.push(`${id}: settings page needs agentSettings (or a connectionOnly entry)`);
      continue;
    }
    if (listed) problems.push(`${id}: declares agentSettings; remove its coverage entry`);
    // The Host drops an invalid declaration silently, so an agent would see no settings at all.
    const tools = new Map((manifest.tools ?? []).map((tool) => [tool.name, tool]));
    const settings = Array.isArray(manifest.agentSettings) ? manifest.agentSettings : [];
    if (settings.length < 1 || settings.length > 64) problems.push(`${id}: agentSettings must list 1-64 settings`);
    if (new Set(settings.map((item) => item?.key)).size !== settings.length) problems.push(`${id}: duplicate agentSettings key`);
    const readers = new Set(settings.map((item) => item?.readTool));
    for (const item of settings) {
      const at = `${id}: agentSettings ${item?.key}`;
      if (!/^[a-z][a-z0-9_-]{0,63}$/.test(item?.key ?? '')) problems.push(`${at} has an invalid key`);
      if (item?.scope !== 'device' && item?.scope !== 'account') problems.push(`${at} needs scope device or account`);
      if (!tools.has(item?.readTool)) problems.push(`${at} reads through an undeclared tool`);
      if (item?.updateTool === undefined) continue;
      if (!tools.has(item.updateTool)) problems.push(`${at} updates through an undeclared tool`);
      if (readers.has(item.updateTool)) problems.push(`${at} must not reuse a read tool for updates`);
      if (tools.get(item.updateTool)?.approval !== 'each-call') problems.push(`${at} needs approval "each-call" on its update tool`);
    }
  }
  return problems;
}

test('every plugin settings page is open to agents or listed with a reason', () => {
  const coverage = readJson(path.join(root, '.tests/fixtures/agent-settings-coverage.json'), 64 * 1024);
  const manifests = new Map(pluginDirs.map((dir) => [dir, readJson(path.join(root, dir, 'ghost.json'), MAX_MANIFEST_BYTES)]));
  assert.deepEqual(agentSettingsProblems(manifests, coverage), []);
});

test('agent settings coverage rejects undeclared pages and declarations the Host would drop', () => {
  const none = { connectionOnly: [], pending: {} };
  const tools = [{ name: 'read_settings', approval: 'auto' }, { name: 'update_settings', approval: 'each-call' }];
  const setting = { key: 'digest', scope: 'device', readTool: 'read_settings', updateTool: 'update_settings' };
  const check = (manifest, coverage = none) => agentSettingsProblems(new Map([['demo', { settingsHtml: 'settings.html', tools, ...manifest }]]), coverage);
  assert.deepEqual(check({ agentSettings: [setting] }), []);
  assert.deepEqual(check({}, { connectionOnly: ['demo'], pending: {} }), []);
  assert.match(check({})[0], /needs agentSettings/);
  assert.match(check({ agentSettings: [setting] }, { connectionOnly: [], pending: { demo: 'x' } })[0], /remove its coverage entry/);
  assert.match(check({ settingsHtml: undefined }, { connectionOnly: ['demo'], pending: {} })[0], /without a settings page/);
  for (const [change, problem] of [
    [{ key: 'Digest' }, /invalid key/], [{ scope: 'task' }, /needs scope/], [{ readTool: 'gone' }, /undeclared tool/],
    [{ updateTool: 'gone' }, /undeclared tool/], [{ updateTool: 'read_settings' }, /must not reuse/],
  ]) assert.match(check({ agentSettings: [{ ...setting, ...change }] }).join('\n'), problem);
  assert.match(check({ agentSettings: [setting], tools: [tools[0], { name: 'update_settings', approval: 'auto' }] })[0], /each-call/);
  assert.match(check({ agentSettings: [] })[0], /1-64/);
  const many = Object.fromEntries(Array.from({ length: AGENT_SETTINGS_PENDING_MAX + 1 }, (_, i) => [`p${i}`, 'x']));
  assert.ok(check({ agentSettings: [setting] }, { connectionOnly: [], pending: many }).includes('pending must not grow; declare agentSettings instead'));
});

test('all official plugins satisfy the repository publish contract', () => {
  assert.ok(pluginDirs.length > 0, 'no official plugins found');
  for (const pluginDir of pluginDirs) {
    assert.equal(pluginDir.includes('/'), false, `${pluginDir}: official plugin directories must be at repository root`);
  }
  const ids = new Map();
  const commands = new Map();
  for (const pluginDir of pluginDirs) {
    const raw = readJson(path.join(root, pluginDir, 'ghost.json'), MAX_MANIFEST_BYTES);
    const validated = validateOfficialManifest(pluginDir, raw);
    const manifest = {
      ...validated,
      ...(raw.setup !== undefined ? { setup: validateSetup(pluginDir, raw, validated) } : {}),
    };
    assert.equal(manifest.id, pluginDir, `${pluginDir}: directory name must equal ghost.json.id`);
    assert.ok(!ids.has(manifest.id), `${pluginDir}: duplicate plugin id also used by ${ids.get(manifest.id)}`);
    ids.set(manifest.id, pluginDir);
    if (manifest.command) {
      const folded = manifest.command.toLowerCase();
      assert.ok(!commands.has(folded), `${pluginDir}: command /${manifest.command} conflicts with ${commands.get(folded)}`);
      commands.set(folded, pluginDir);
    }
    const usesOidcToken = (manifest.network?.secrets ?? []).some((secret) => secret.source === 'oidc-token');
    assert.equal(usesOidcToken, false, `${pluginDir}: public releases cannot declare oidc-token`);
    if (manifest.manual) {
      assert.ok(manifest.minCindyVersion, `${pluginDir}: Manual requires minCindyVersion`);
    }
    validatePluginSource(pluginDir, manifest);
  }
  validateReleaseDiff();
});

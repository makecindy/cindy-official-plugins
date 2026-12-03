'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { reviewContent } = require('./content-review.cjs');

const USAGE_CACHE_TTL_MS = 60_000;
const MAX_SKILL_MARKDOWN_CHARS = 40_000;
const MAX_RETURNED_SKILLS = 350;
const ARCHIVE_MANIFEST_FILE = '.skilldex-archive.json';
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

function safeLstat(target) {
  try {
    return fs.lstatSync(target);
  } catch (_) {
    return null;
  }
}

function safeStat(target) {
  try {
    return fs.statSync(target);
  } catch (_) {
    return null;
  }
}

function safeRealpath(target) {
  try {
    return fs.realpathSync(target);
  } catch (_) {
    const resolved = path.resolve(target);
    try {
      const parentReal = fs.realpathSync(path.dirname(resolved));
      return path.join(parentReal, path.basename(resolved));
    } catch (__) {
      return resolved;
    }
  }
}

function readJsonSafe(filePath, fallback = null) {
  try {
    const st = safeStat(filePath);
    if (!st || !st.isFile() || st.size > 1024 * 1024) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function stripQuotes(raw) {
  let out = String(raw || '').trim();
  if ((out.startsWith('"') && out.endsWith('"')) || (out.startsWith("'") && out.endsWith("'"))) {
    if (out.length >= 2) out = out.slice(1, -1);
  }
  return out;
}

function parseFrontmatter(md) {
  const source = String(md || '');
  if (!source.startsWith('---')) return { fm: {}, body: source };
  const lines = source.split(/\r?\n/);
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '---') {
      end = i;
      break;
    }
  }
  if (end === -1) return { fm: {}, body: source };
  const fm = {};
  let curKey = null;
  for (let i = 1; i < end; i += 1) {
    const line = lines[i];
    const kv = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line);
    if (kv && !/^\s/.test(line)) {
      curKey = kv[1];
      let val = kv[2].trim();
      if (val === '>' || val === '>-' || val === '|' || val === '|-') val = '';
      fm[curKey] = stripQuotes(val);
    } else if (curKey && /^\s+/.test(line)) {
      const piece = line.trim();
      if (piece) fm[curKey] = fm[curKey] ? `${fm[curKey]} ${piece}` : piece;
    }
  }
  return { fm, body: lines.slice(end + 1).join('\n') };
}

function categorizeSkill(name, desc) {
  const n = String(name || '').toLowerCase();
  const d = String(desc || '').toLowerCase();
  if (
    n.startsWith('asc-') ||
    n.startsWith('swift') ||
    n.startsWith('xcode') ||
    n.startsWith('ios-') ||
    d.includes('swiftui') ||
    d.includes('app store')
  ) {
    return 'mobile';
  }
  if (
    ['design', 'ui', 'ux', 'figma', 'stitch', 'polish', 'animate', 'critique', 'a11y', 'shadcn', 'css'].some(
      (k) => n.includes(k),
    )
  ) {
    return 'design';
  }
  if (['video', 'audio', 'music', 'remotion', 'flow-', 'invideo', 'image', 'media'].some((k) => n.includes(k))) {
    return 'media';
  }
  if (['social', 'wechat', 'x-', 'trend', 'influencer', 'audience', 'comment', 'article'].some((k) => n.includes(k))) {
    return 'writing';
  }
  if (['data', 'sql', 'dbt', 'bigquery', 'gcp-', 'colab', 'notebook', 'analytics'].some((k) => n.includes(k))) {
    return 'data';
  }
  if (['prd', 'product', 'competitor', 'pricing', 'roadmap', 'strategy', 'research'].some((k) => n.includes(k))) {
    return 'product';
  }
  return 'engineering';
}

function hashFileContents(hash, filePath, stat, buffer) {
  const fd = fs.openSync(filePath, 'r');
  try {
    let total = 0;
    let read;
    while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      total += read;
      if (total > stat.size) return false;
      hash.update(buffer.subarray(0, read));
    }
    const after = fs.fstatSync(fd);
    return total === stat.size && after.size === stat.size &&
      after.mtimeMs === stat.mtimeMs && after.dev === stat.dev && after.ino === stat.ino;
  } finally {
    fs.closeSync(fd);
  }
}

// A null hash means the tree could not be compared in full.
function computeSkillTreeHash(folderPath) {
  try {
    const rootReal = fs.realpathSync(folderPath);
    const hash = crypto.createHash('sha256');
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let visited = 0;

    function walk(dir, relPrefix) {
      const names = fs.readdirSync(dir).sort((a, b) => a.localeCompare(b));
      for (const name of names) {
        if (name === '.DS_Store') continue;
        visited += 1;
        if (visited > 2000) return false;
        const full = path.join(dir, name);
        const rel = relPrefix ? `${relPrefix}/${name}` : name;
        const stat = fs.lstatSync(full);
        if (stat.isSymbolicLink()) {
          hash.update(`L:${rel}->${fs.readlinkSync(full)}\0`);
        } else if (stat.isDirectory()) {
          const subReal = fs.realpathSync(full);
          if (!subReal.startsWith(rootReal + path.sep)) return false;
          hash.update(`D:${rel}\0`);
          if (!walk(subReal, rel)) return false;
        } else if (stat.isFile()) {
          hash.update(`F:${rel}:${stat.size}\0`);
          if (!hashFileContents(hash, full, stat, buffer)) return false;
          hash.update('\0');
        } else {
          return false;
        }
      }
      return true;
    }

    return walk(rootReal, '') ? hash.digest('hex').slice(0, 24) : null;
  } catch {
    return null;
  }
}

function parseSkillMarkdown(md, fallbackName) {
  const { fm, body } = parseFrontmatter(md);
  const name = (fm.name || fallbackName || '').replace(/\s+/g, ' ').trim() || fallbackName;
  const rawDesc = (fm.description || '').replace(/\s+/g, ' ').trim();

  let summary = rawDesc.replace(/\*\*/g, '');
  if (!summary) {
    for (const line of body.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith('#') || t.startsWith('```')) continue;
      summary = t.replace(/\*\*/g, '');
      break;
    }
  }
  if (!summary) summary = name;
  if (summary.length > 140) summary = `${summary.slice(0, 138)}…`;

  const triggers = [];
  const combined = `${rawDesc}\n${body.slice(0, 1600)}`;
  const pushTrigger = (val) => {
    const clean = String(val || '').trim();
    if (!clean || clean.includes('http:') || clean.includes('https:')) return;
    if (clean.includes('/') && !clean.startsWith('/')) return;
    if (!triggers.includes(clean) && triggers.length < 6) triggers.push(clean);
  };
  const slashRe = new RegExp('(?:^|\\s)(/[a-zA-Z0-9_-]{2,28})(?=\\s|$|[.,;:)`"\'])', 'g');
  let match;
  while ((match = slashRe.exec(combined)) !== null) pushTrigger(match[1]);
  for (const m of combined.matchAll(/「([^」]{2,24})」/g)) pushTrigger(m[1]);
  if (triggers.length === 0) pushTrigger(`/${name}`);

  const samplePrompts = [];
  let inExample = false;
  for (const line of body.split(/\r?\n/)) {
    const t = line.trim();
    if (t.startsWith('#')) {
      const low = t.toLowerCase();
      inExample =
        low.includes('example') ||
        low.includes('usage') ||
        low.includes('trigger') ||
        low.includes('示例') ||
        low.includes('用法') ||
        low.includes('触发');
      continue;
    }
    if (inExample && /^[-*>]\s+/.test(t)) {
      const item = t.replace(/^[-*>]\s+/, '').replace(/[`"]/g, '').trim();
      if (item.length >= 6 && item.length <= 100 && !samplePrompts.includes(item)) {
        samplePrompts.push(item);
        if (samplePrompts.length >= 3) break;
      }
    }
  }
  if (samplePrompts.length === 0) {
    const slash = triggers.find((x) => x.startsWith('/')) || `/${name}`;
    samplePrompts.push(`${slash}`);
    if (summary && summary !== name) {
      samplePrompts.push(`Use the ${name} skill: ${summary.slice(0, 64)}`);
    }
  }

  const estimatedPromptTokens = Math.max(18, Math.ceil((name.length + rawDesc.length + 72) / 3.2));
  const contentHash = crypto.createHash('sha256').update(md).digest('hex').slice(0, 16);

  return {
    name,
    summary,
    rawDescription: rawDesc || summary,
    triggers,
    samplePrompts: samplePrompts.slice(0, 3),
    estimatedPromptTokens,
    contentHash,
  };
}

function discoverBundledAssets(folderPath) {
  const images = [];
  const files = [];
  for (const sub of ['', 'assets', 'examples', 'images', 'scripts', 'references']) {
    const full = sub ? path.join(folderPath, sub) : folderPath;
    let entries = [];
    try {
      entries = fs.readdirSync(full).sort();
    } catch (_) {
      continue;
    }
    for (const entryName of entries) {
      if (entryName.startsWith('.') || entryName === 'SKILL.md') continue;
      const abs = path.join(full, entryName);
      const st = safeLstat(abs);
      if (!st || !st.isFile() || st.isSymbolicLink()) continue;
      const ext = path.extname(entryName).toLowerCase();
      if (IMAGE_EXTS.has(ext) && images.length < 4) images.push(abs);
      if (files.length < 16) files.push(sub ? `${sub}/${entryName}` : entryName);
    }
  }
  return { images, files };
}

function managedSourceDefs(homeDir) {
  return [
    {
      source: 'Cindy',
      activeDir: path.join(homeDir, '.cindy', 'skills'),
      archiveDir: path.join(homeDir, '.cindy', 'skills-archive'),
    },
    {
      source: 'Shared',
      activeDir: path.join(homeDir, '.agents', 'skills'),
      archiveDir: path.join(homeDir, '.agents', 'skills-archive'),
    },
    {
      source: 'Claude',
      activeDir: path.join(homeDir, '.claude', 'skills'),
      archiveDir: path.join(homeDir, '.claude', 'skills-archive'),
    },
    {
      source: 'Codex',
      activeDir: path.join(homeDir, '.codex', 'skills'),
      archiveDir: path.join(homeDir, '.codex', 'skills-archive'),
    },
    {
      source: 'Cursor',
      activeDir: path.join(homeDir, '.cursor', 'skills'),
      archiveDir: path.join(homeDir, '.cursor', 'skills-archive'),
    },
    {
      source: 'Antigravity',
      activeDir: path.join(homeDir, '.gemini', 'config', 'skills'),
      archiveDir: path.join(homeDir, '.gemini', 'config', 'skills-archive'),
    },
  ];
}

// An alias can traverse a managed directory or link before reaching a nested skill.
// Record each component as the filesystem resolves it, including intermediate links.
function walkSymlinkDependencies(startPath, visit) {
  const absolute = path.resolve(startPath);
  const separator = path.sep === '\\' ? /[\\/]/ : '/';
  let parent = path.parse(absolute).root;
  const pending = absolute.slice(parent.length).split(separator).reverse();
  let hops = 0;
  try {
    while (pending.length) {
      const part = pending.pop();
      if (!part || part === '.') continue;
      if (part === '..') {
        parent = path.dirname(parent);
        continue;
      }
      const entry = path.join(parent, part);
      const stat = fs.lstatSync(entry, { bigint: true });
      visit(entry, stat);
      if (stat.isSymbolicLink()) {
        if (++hops > 64) return false;
        const target = fs.readlinkSync(entry);
        const root = path.parse(target).root;
        if (root) parent = path.parse(path.resolve(parent, target)).root;
        pending.push(...target.slice(root.length).split(separator).reverse());
      } else {
        parent = entry;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function collectSymlinkDependencyChain(startPath) {
  const paths = new Set([path.resolve(startPath)]);
  walkSymlinkDependencies(startPath, (entry) => paths.add(entry));
  paths.add(safeRealpath(startPath));
  return paths;
}

// lstat identifies the link itself, keeping independent aliases to the same skill removable.
function entryKey(entry, stat) {
  if (stat.ino) return `${stat.dev}:${stat.ino}`;
  const pathname = path.join(fs.realpathSync.native(path.dirname(entry)), path.basename(entry));
  // When the filesystem has no file IDs, conservatively protect alternate spellings.
  return pathname.normalize('NFC').toLowerCase();
}

function addDependencyKeys(folderPath, keys) {
  const complete = walkSymlinkDependencies(folderPath, (entry, stat) => keys.add(entryKey(entry, stat)));
  return complete ? keys : null;
}

function isProtectedEntry(keys, folderPath) {
  try {
    return keys.has(entryKey(folderPath, fs.lstatSync(folderPath, { bigint: true })));
  } catch {
    return true;
  }
}

// Stream-scan JSONL files of any size (including >2 MiB long sessions) in 64 KiB chunks.
function scanJsonlLinesStreaming(filePath, onLine) {
  let fd = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(64 * 1024);
    let carry = '';
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      carry += buf.toString('utf8', 0, bytesRead);
      let nlIndex = carry.indexOf('\n');
      while (nlIndex !== -1) {
        const line = carry.slice(0, nlIndex);
        carry = carry.slice(nlIndex + 1);
        onLine(line);
        nlIndex = carry.indexOf('\n');
      }
      // Prevent unbounded memory on single-line multi-megabyte blobs while keeping tail overlap
      if (carry.length > 256 * 1024) {
        onLine(carry);
        carry = carry.slice(-1024);
      }
    }
    if (carry) onLine(carry);
    return true;
  } catch (_) {
    return false;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch (_) {}
    }
  }
}

function statArchiveManifest(filePath) {
  const archiveDir = path.dirname(filePath);
  if (!fs.lstatSync(archiveDir).isDirectory()) {
    throw new Error('Destination archive directory cannot be a symbolic link');
  }
  const stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) {
    throw new Error(`Archive manifest must be a regular file: ${filePath}`);
  }
  return stat;
}

function readArchiveManifest(archiveDir) {
  const filePath = path.join(archiveDir, ARCHIVE_MANIFEST_FILE);
  let fd;
  try {
    const expected = statArchiveManifest(filePath);
    if (!expected) return { entries: {} };
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);
    fd = fs.openSync(filePath, flags);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.dev !== expected.dev || stat.ino !== expected.ino) {
      throw new Error(`Archive manifest changed while opening: ${filePath}`);
    }
    if (stat.size <= 1024 * 1024) {
      const data = JSON.parse(fs.readFileSync(fd, 'utf8'));
      if (data?.entries && typeof data.entries === 'object' && !Array.isArray(data.entries)) return data;
    }
  } catch (err) {
    if (err.code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  return { entries: {} };
}

function writeArchiveManifest(archiveDir, manifest) {
  const filePath = path.join(archiveDir, ARCHIVE_MANIFEST_FILE);
  statArchiveManifest(filePath);
  const tmp = `${filePath}.${crypto.randomUUID()}.tmp`;
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    statArchiveManifest(filePath);
    fs.renameSync(tmp, filePath);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

// Move a directory or symbolic link while rewriting relative symlink targets so they continue
// resolving to the exact same filesystem destination from the new parent directory.
function relocateSkillEntry(srcPath, dstPath) {
  const lst = fs.lstatSync(srcPath);
  const dstDir = path.dirname(dstPath);
  fs.mkdirSync(dstDir, { recursive: true });
  if (lst.isSymbolicLink()) {
    const rawTarget = fs.readlinkSync(srcPath);
    const srcParentReal = safeRealpath(path.dirname(srcPath));
    const dstParentReal = safeRealpath(dstDir);
    const nextTarget = path.isAbsolute(rawTarget)
      ? rawTarget
      : path.relative(dstParentReal, path.resolve(srcParentReal, rawTarget));
    const linkType = process.platform === 'win32' ? 'junction' : undefined;
    fs.symlinkSync(nextTarget, path.join(dstParentReal, path.basename(dstPath)), linkType);
    fs.unlinkSync(srcPath);
    return;
  }
  fs.renameSync(srcPath, dstPath);
}

function createSkillDexEngine(options = {}) {
  const homeDir = options.homeDir || os.homedir();
  const sources = options.sources || managedSourceDefs(homeDir);
  let usageCache = null;
  let usageCachedAt = 0;

  function verifyManagedSkillEntry(rawFolderPath, expectedMode) {
    if (typeof rawFolderPath !== 'string' || !rawFolderPath.trim() || rawFolderPath.trim().startsWith('-')) {
      throw new Error('Invalid skill folder path');
    }
    const resolved = path.resolve(rawFolderPath.trim());
    const base = path.basename(resolved);
    if (!base || base === '.' || base === '..' || base.startsWith('.')) {
      throw new Error(`Invalid skill directory name: ${base}`);
    }
    const parentRaw = path.dirname(resolved);
    const parentStat = safeLstat(parentRaw);
    if (!parentStat || !parentStat.isDirectory() || parentStat.isSymbolicLink()) {
      throw new Error('Skill parent directory does not exist or is a symbolic link');
    }
    const parentReal = safeRealpath(parentRaw);

    for (const def of sources) {
      const candidateParent = expectedMode === 'restore' ? def.archiveDir : def.activeDir;
      const siblingDir = expectedMode === 'restore' ? def.activeDir : def.archiveDir;
      if (safeRealpath(candidateParent) === parentReal) {
        const entryPath = path.join(parentReal, base);
        const entryLstat = safeLstat(entryPath);
        if (!entryLstat) {
          throw new Error(`Skill entry not found: ${entryPath}`);
        }
        return {
          source: def.source,
          entryName: base,
          entryPath,
          entryLstat,
          currentDir: parentReal,
          siblingDir,
        };
      }
    }

    throw new Error(`Path is outside managed user skill directories: ${resolved}`);
  }

  function scanSkillDirectory(rootDir, source, options = {}) {
    const { pluginName = null, canArchive = true, isArchived = false, onPluginFolder } = options;
    const rootStat = pluginName ? safeStat(rootDir) : safeLstat(rootDir);
    if (!rootStat || !rootStat.isDirectory()) return [];
    let dirNames = [];
    try {
      dirNames = fs.readdirSync(rootDir).sort();
    } catch (_) {
      return [];
    }
    // 只读列表不因异常清单失败；归档、恢复、去重在移动前仍会拒绝异常清单。
    let archiveManifest = null;
    if (isArchived) {
      try {
        archiveManifest = readArchiveManifest(rootDir);
      } catch (_) {
        archiveManifest = null;
      }
    }
    const out = [];

    for (const dirName of dirNames) {
      if (dirName.startsWith('.')) continue;
      const folderPath = path.join(rootDir, dirName);
      const lst = safeLstat(folderPath);
      if (!lst) continue;
      const isSymlink = lst.isSymbolicLink();
      const targetStat = isSymlink ? safeStat(folderPath) : lst;
      // A plugin can depend on this folder even when its markdown cannot be indexed.
      if (onPluginFolder && targetStat?.isDirectory()) onPluginFolder(folderPath);
      const originalDirName = (archiveManifest && archiveManifest.entries[dirName]?.originalName) || dirName;

      let symlinkTarget = null;
      if (isSymlink) {
        try {
          symlinkTarget = fs.readlinkSync(folderPath);
        } catch (_) {
          symlinkTarget = null;
        }
      }

      const skillMdPath = path.join(folderPath, 'SKILL.md');
      const mdStat = targetStat && targetStat.isDirectory() ? safeStat(skillMdPath) : null;

      // Keep archived symlinks visible and restorable even when their target was moved/archived separately.
      if (!mdStat || !mdStat.isFile() || mdStat.size > 512 * 1024) {
        if (isArchived && isSymlink) {
          const treeHash = computeSkillTreeHash(folderPath);
          out.push({
            id: `${source}||arch|${folderPath}`,
            dirName: originalDirName,
            slotName: dirName,
            name: originalDirName,
            summary: symlinkTarget ? `Archived symbolic link -> ${symlinkTarget}` : 'Archived symbolic link',
            rawDescription: symlinkTarget ? `Symbolic link to ${symlinkTarget}` : 'Archived symbolic link',
            source,
            pluginName: null,
            category: 'engineering',
            folderPath,
            realFolderPath: safeRealpath(folderPath),
            skillMdPath,
            isSymlink: true,
            danglingSymlink: true,
            symlinkTarget,
            isArchived: true,
            canArchive: true,
            fileBytes: 0,
            estimatedPromptTokens: 18,
            triggers: [`/${originalDirName}`],
            samplePrompts: [`/${originalDirName}`],
            bundledFiles: [],
            contentHash: treeHash ?? crypto.createHash('sha256')
              .update(`dangling:${symlinkTarget || dirName}`).digest('hex').slice(0, 24),
            treeHash,
            totalUseCount: 0,
            usageObserved: false,
            usageCoverage: 'partial-local-logs',
            lastUsedAt: null,
          });
        }
        continue;
      }

      let mdText = '';
      try {
        mdText = fs.readFileSync(skillMdPath, 'utf8');
      } catch (_) {
        continue;
      }

      const parsed = parseSkillMarkdown(mdText, originalDirName);
      const { files } = discoverBundledAssets(folderPath);
      const realFolder = safeRealpath(folderPath);
      const treeHash = computeSkillTreeHash(folderPath);

      out.push({
        id: `${source}|${pluginName || ''}|${isArchived ? 'arch' : 'act'}|${folderPath}`,
        dirName: originalDirName,
        slotName: dirName,
        name: parsed.name,
        summary: parsed.summary,
        rawDescription: parsed.rawDescription,
        source,
        pluginName,
        category: categorizeSkill(parsed.name, parsed.rawDescription),
        folderPath,
        realFolderPath: realFolder,
        skillMdPath,
        isSymlink,
        danglingSymlink: false,
        symlinkTarget,
        isArchived,
        canArchive,
        fileBytes: Buffer.byteLength(mdText, 'utf8'),
        estimatedPromptTokens: parsed.estimatedPromptTokens,
        triggers: parsed.triggers,
        samplePrompts: parsed.samplePrompts,
        bundledFiles: files,
        contentHash: parsed.contentHash,
        treeHash,
        totalUseCount: 0,
        usageObserved: false,
        usageCoverage: 'partial-local-logs',
        lastUsedAt: null,
      });
    }
    return out;
  }

  function inspectRuleFile(filePath, { title, scopeLabel }) {
    const st = safeStat(filePath);
    if (!st || !st.isFile() || st.size === 0 || st.size > 512 * 1024) return null;
    let content = '';
    try {
      content = fs.readFileSync(filePath, 'utf8');
    } catch (_) {
      return null;
    }
    const base = path.basename(filePath).toUpperCase();
    let triggerMode = 'always_on';
    if (base === 'AGENTS.MD' || base === 'CLAUDE.MD' || base === 'GEMINI.MD') {
      triggerMode = 'always_on';
    } else if (content.startsWith('---') && /trigger:\s*model_decision/i.test(content)) {
      triggerMode = 'on_demand';
    }
    const bytes = Buffer.byteLength(content, 'utf8');
    return {
      id: filePath,
      title,
      filePath,
      scopeLabel,
      bytes,
      estimatedTokens: Math.max(1, Math.ceil(bytes / 3.2)),
      triggerMode,
    };
  }

  function analyzeUsageTranscripts() {
    let sessionsScanned = 0;
    const hits = new Map();
    const skillRefRe = new RegExp(
      '/(?:\\.cindy|\\.agents|\\.claude|\\.codex|\\.cursor|\\.gemini/config(?:/plugins/[^/\\s"\'\\\\]+)?)/skills/([^/\\s"\'\\\\]+)/SKILL\\.md',
      'g',
    );

    const recordHit = (skillDirName, mtimeMs) => {
      const prev = hits.get(skillDirName) || { count: 0, lastUsedAt: 0 };
      prev.count += 1;
      if (mtimeMs > prev.lastUsedAt) prev.lastUsedAt = mtimeMs;
      hits.set(skillDirName, prev);
    };

    const scanJsonlFile = (fp) => {
      const st = safeStat(fp);
      if (!st || !st.isFile()) return;
      const seenInSession = new Set();
      const ok = scanJsonlLinesStreaming(fp, (line) => {
        if (!line.includes('SKILL.md')) return;
        if (line.includes('Available skills') || line.includes('"role":"system"')) return;
        skillRefRe.lastIndex = 0;
        let m;
        while ((m = skillRefRe.exec(line)) !== null) {
          seenInSession.add(m[1]);
        }
      });
      if (!ok) return;
      sessionsScanned += 1;
      for (const name of seenInSession) recordHit(name, Math.round(st.mtimeMs));
    };

    const walkJsonlDir = (dir, maxDepth, depth = 0) => {
      if (depth > maxDepth) return;
      const dst = safeLstat(dir);
      if (!dst || !dst.isDirectory() || dst.isSymbolicLink()) return;
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch (_) {
        return;
      }
      for (const ent of entries) {
        if (ent.isSymbolicLink()) continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          walkJsonlDir(full, maxDepth, depth + 1);
        } else if (ent.isFile() && ent.name.endsWith('.jsonl')) {
          scanJsonlFile(full);
        }
      }
    };

    walkJsonlDir(path.join(homeDir, '.cindy'), 4);
    walkJsonlDir(path.join(homeDir, '.codex', 'sessions'), 4);
    walkJsonlDir(path.join(homeDir, '.claude', 'projects'), 3);
    walkJsonlDir(path.join(homeDir, '.cursor'), 3);

    for (const brainDir of [
      path.join(homeDir, '.gemini', 'antigravity-insiders', 'brain'),
      path.join(homeDir, '.gemini', 'antigravity', 'brain'),
    ]) {
      const bst = safeLstat(brainDir);
      if (!bst || !bst.isDirectory()) continue;
      let convs = [];
      try {
        convs = fs.readdirSync(brainDir);
      } catch (_) {
        continue;
      }
      for (const conv of convs) {
        scanJsonlFile(path.join(brainDir, conv, '.system_generated', 'logs', 'transcript.jsonl'));
      }
    }

    return { sessionsScanned, hits };
  }

  function getUsage(force = false) {
    if (!force && usageCache && Date.now() - usageCachedAt < USAGE_CACHE_TTL_MS) {
      return usageCache;
    }
    usageCache = analyzeUsageTranscripts();
    usageCachedAt = Date.now();
    return usageCache;
  }

  function activeSkillRoots() {
    const roots = sources.map((def) => ({ dir: def.activeDir, source: def.source }));
    const agyPluginsDir = path.join(homeDir, '.gemini', 'config', 'plugins');
    const agyConfig = readJsonSafe(path.join(homeDir, '.gemini', 'config', 'config.json'), {}) || {};
    const agyEnabledMap = (agyConfig && agyConfig.plugins) || {};
    if (safeLstat(agyPluginsDir)?.isDirectory()) {
      let pluginNames = [];
      try {
        pluginNames = fs.readdirSync(agyPluginsDir).sort();
      } catch (_) {
        pluginNames = [];
      }
      for (const pName of pluginNames) {
        const pDir = path.join(agyPluginsDir, pName);
        if (!safeStat(pDir)?.isDirectory()) continue;
        const explicitEnabled = agyEnabledMap[pName]?.enabled;
        if (explicitEnabled === false) continue;
        roots.push({ dir: path.join(pDir, 'skills'), source: 'Plugin', pluginName: pName });
      }
    }

    return roots;
  }

  function buildFullCatalog({ refreshUsage = false } = {}) {
    let pluginDependencies = new Set();
    const protectPluginFolder = (folderPath) => {
      if (pluginDependencies) pluginDependencies = addDependencyKeys(folderPath, pluginDependencies);
    };
    const activeSkills = activeSkillRoots().flatMap(({ dir, source, pluginName }) =>
      scanSkillDirectory(dir, source, {
        pluginName,
        canArchive: !pluginName,
        onPluginFolder: pluginName ? protectPluginFolder : undefined,
      }));
    const archivedSkills = sources.flatMap((def) =>
      scanSkillDirectory(def.archiveDir, def.source, { isArchived: true }));
    const rules = [];
    const ruleCandidates = [
      [path.join(homeDir, '.claude', 'CLAUDE.md'), '~/.claude/CLAUDE.md', 'Claude'],
      [path.join(homeDir, '.codex', 'AGENTS.md'), '~/.codex/AGENTS.md', 'Codex'],
      [path.join(homeDir, '.agents', 'AGENTS.md'), '~/.agents/AGENTS.md', 'Shared'],
      [path.join(homeDir, '.gemini', 'config', 'GEMINI.md'), '~/.gemini/config/GEMINI.md', 'Antigravity'],
      [path.join(homeDir, '.gemini', 'GEMINI.md'), '~/.gemini/GEMINI.md', 'Antigravity'],
    ];
    for (const [fp, title, scopeLabel] of ruleCandidates) {
      const r = inspectRuleFile(fp, { title, scopeLabel });
      if (r) rules.push(r);
    }
    for (const [rDir, scopeLabel] of [
      [path.join(homeDir, '.agents', 'rules'), 'Shared Rules'],
      [path.join(homeDir, '.claude', 'rules'), 'Claude Rules'],
      [path.join(homeDir, '.gemini', 'config', 'rules'), 'Antigravity Rules'],
    ]) {
      if (!safeLstat(rDir)?.isDirectory()) continue;
      let files = [];
      try {
        files = fs.readdirSync(rDir).sort();
      } catch (_) {
        continue;
      }
      for (const rf of files) {
        if (!rf.endsWith('.md') && !rf.endsWith('.mdc')) continue;
        const r = inspectRuleFile(path.join(rDir, rf), { title: rf, scopeLabel });
        if (r) rules.push(r);
      }
    }

    const usage = getUsage(refreshUsage);
    const applyUsage = (items) => {
      for (const item of items) {
        const hit = usage.hits.get(item.dirName) || usage.hits.get(item.name);
        if (hit) {
          item.totalUseCount = hit.count;
          item.usageObserved = hit.count > 0;
          item.lastUsedAt = hit.lastUsedAt || null;
        }
      }
    };
    applyUsage(activeSkills);
    applyUsage(archivedSkills);

    const byKey = new Map();
    for (const s of activeSkills) {
      const key = s.dirName.toLowerCase();
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(s);
    }

    const duplicates = [];
    for (const [key, group] of byKey.entries()) {
      if (group.length <= 1) continue;
      const sameTarget = new Set(group.map((x) => x.realFolderPath)).size === 1;
      const firstHash = group[0].treeHash;
      let kind = 'name-collision';
      if (firstHash && group.every((entry) => entry.treeHash === firstHash)) {
        kind = sameTarget ? 'same-target-symlink' : 'identical-copy';
      }

      const protectedEntries = protectedGroupEntries(group, pluginDependencies);
      const canDeduplicate = kind !== 'name-collision' && protectedEntries !== null &&
        group.some((entry) => entry.canArchive && !isProtectedEntry(protectedEntries, entry.folderPath));

      duplicates.push({
        id: key,
        name: group[0].dirName,
        kind,
        canDeduplicate,
        entries: group.map((e) => ({
          id: e.id,
          source: e.source,
          folderPath: e.folderPath,
          realFolderPath: e.realFolderPath,
          canArchive: e.canArchive,
          isSymlink: e.isSymlink,
          treeHash: e.treeHash,
        })),
      });
    }

    rules.sort((a, b) => b.estimatedTokens - a.estimatedTokens);

    const alwaysOnRuleTokens = rules
      .filter((r) => r.triggerMode === 'always_on')
      .reduce((sum, r) => sum + r.estimatedTokens, 0);
    const catalogIndexTokens = activeSkills.reduce((sum, s) => sum + s.estimatedPromptTokens, 0);
    // Local transcript scanning cannot observe every client/cloud conversation, so zero hits
    // means "unobserved in scanned local JSONL logs", never "confirmed unused everywhere".
    const unobservedArchivableCount = activeSkills.filter((s) => s.canArchive && !s.usageObserved).length;

    return {
      sessionsScanned: usage.sessionsScanned,
      alwaysOnRuleTokens,
      catalogIndexTokens,
      unobservedArchivableCount,
      activeSkills,
      archivedSkills,
      pluginDependencies,
      rules,
      duplicates,
    };
  }

  function keeperPriority(entry) {
    if (!entry.canArchive) return 100;
    if (!entry.isSymlink && entry.source === 'Shared') return 80;
    if (!entry.isSymlink && entry.source === 'Cindy') return 75;
    if (!entry.isSymlink) return 60;
    if (entry.source === 'Shared') return 40;
    return 20;
  }

  function protectedGroupEntries(entries, pluginDependencies) {
    if (!pluginDependencies || entries.some((entry) => !entry.canArchive)) return pluginDependencies;
    const keeper = [...entries].sort((a, b) => keeperPriority(b) - keeperPriority(a))[0];
    return addDependencyKeys(keeper.folderPath, new Set(pluginDependencies));
  }

  function audit({ sourceFilter = '', query = '', refreshUsage = false } = {}) {
    const full = buildFullCatalog({ refreshUsage });
    const sf = String(sourceFilter || '').trim().toLowerCase();
    const q = String(query || '').trim().toLowerCase();

    let skills = sf === 'archived' ? full.archivedSkills : full.activeSkills;
    if (sf && sf !== 'all' && sf !== 'archived') {
      skills = skills.filter((s) => s.source.toLowerCase() === sf);
    }
    if (q) {
      skills = skills.filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.dirName.toLowerCase().includes(q) ||
          s.summary.toLowerCase().includes(q) ||
          s.category.toLowerCase().includes(q) ||
          s.triggers.some((t) => t.toLowerCase().includes(q)),
      );
    }

    return {
      ok: true,
      summary: {
        activeCount: full.activeSkills.length,
        archivedCount: full.archivedSkills.length,
        unobservedArchivableCount: full.unobservedArchivableCount,
        usageCoverage: 'partial-local-logs',
        duplicateGroupCount: full.duplicates.filter((d) => d.canDeduplicate).length,
        collisionGroupCount: full.duplicates.filter((d) => d.kind === 'name-collision').length,
        alwaysOnRuleTokens: full.alwaysOnRuleTokens,
        catalogIndexTokens: full.catalogIndexTokens,
        sessionsScanned: full.sessionsScanned,
      },
      truncated: skills.length > MAX_RETURNED_SKILLS,
      skills: skills.slice(0, MAX_RETURNED_SKILLS),
      archivedSkills: full.archivedSkills.slice(0, MAX_RETURNED_SKILLS),
      rules: full.rules.slice(0, 80),
      duplicates: full.duplicates.slice(0, 80),
    };
  }

  function inspectSkill(rawSkillPath) {
    if (typeof rawSkillPath !== 'string' || !rawSkillPath.trim() || rawSkillPath.trim().startsWith('-')) {
      throw new Error('skill_path is required');
    }
    const candidate = path.resolve(rawSkillPath.trim());
    const candidateParent = path.basename(candidate) === 'SKILL.md' ? path.dirname(candidate) : candidate;

    const full = buildFullCatalog({ refreshUsage: false });
    const allKnown = [...full.activeSkills, ...full.archivedSkills];
    const matched = allKnown.find(
      (item) =>
        path.resolve(item.folderPath) === candidateParent ||
        (safeLstat(item.skillMdPath) && safeRealpath(item.skillMdPath) === safeRealpath(path.join(candidateParent, 'SKILL.md'))),
    );
    if (!matched) {
      throw new Error('Requested skill path is not in the scanned local skill catalog');
    }

    if (matched.danglingSymlink) {
      return {
        ok: true,
        skill: matched,
        markdown: `# ${matched.name}\n\nSymbolic link target: \`${matched.symlinkTarget || 'unknown'}\``,
      };
    }

    const content = fs.readFileSync(matched.skillMdPath, 'utf8');
    return {
      ok: true,
      skill: matched,
      markdown: content.length > MAX_SKILL_MARKDOWN_CHARS
        ? `${content.slice(0, MAX_SKILL_MARKDOWN_CHARS)}\n\n... (truncated)`
        : content,
    };
  }

  function archiveSingleVerifiedEntry(verified) {
    const archiveDir = verified.siblingDir;
    fs.mkdirSync(archiveDir, { recursive: true });
    const manifest = readArchiveManifest(archiveDir);

    const originalName = verified.entryName;
    let slotName = originalName;
    if (safeLstat(path.join(archiveDir, slotName))) {
      slotName = `${originalName}--${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    }
    const dst = path.join(archiveDir, slotName);
    relocateSkillEntry(verified.entryPath, dst);

    manifest.entries[slotName] = { originalName, archivedAt: Date.now() };
    writeArchiveManifest(archiveDir, manifest);
    return dst;
  }

  function archiveOrRestore({ mode, folderPaths = [] }) {
    if (mode !== 'archive' && mode !== 'restore') {
      throw new Error(`Invalid mode: ${mode}`);
    }
    const list = Array.isArray(folderPaths) ? folderPaths.filter((p) => typeof p === 'string' && p.trim()) : [];
    if (list.length === 0) {
      throw new Error('folder_paths must contain at least one path');
    }

    const verifiedList = list.map((rawPath) => verifyManagedSkillEntry(rawPath, mode));
    const archiveDirs = new Set(mode === 'archive' ? verifiedList.map((item) => item.siblingDir) : []);
    // The audit returned after the moves also reads manifests outside this batch.
    for (const { archiveDir } of sources) {
      if (safeLstat(archiveDir)?.isDirectory()) archiveDirs.add(archiveDir);
    }
    for (const dir of archiveDirs) readArchiveManifest(dir);

    if (mode === 'restore') {
      const plannedRestores = verifiedList.map((item) => {
        const manifest = readArchiveManifest(item.currentDir);
        const originalName = manifest.entries[item.entryName]?.originalName || item.entryName;
        if (!originalName || originalName.includes('/') || originalName.includes('\\') || originalName.startsWith('.')) {
          throw new Error(`Invalid recorded original skill name: ${originalName}`);
        }
        const activeDir = item.siblingDir;
        fs.mkdirSync(activeDir, { recursive: true });
        const destParentStat = safeLstat(activeDir);
        if (!destParentStat || !destParentStat.isDirectory() || destParentStat.isSymbolicLink()) {
          throw new Error('Destination active skills directory cannot be a symbolic link');
        }
        const dst = path.join(activeDir, originalName);
        if (safeLstat(dst)) {
          throw new Error(`Cannot restore "${originalName}": an active skill with the same name already exists at ${dst}`);
        }
        return { item, originalName, dst };
      });

      const seenTargets = new Set();
      for (const plan of plannedRestores) {
        if (seenTargets.has(plan.dst)) {
          throw new Error(`Cannot restore multiple archived entries onto the same destination: ${plan.dst}`);
        }
        seenTargets.add(plan.dst);
      }

      const movedPaths = [];
      let moved = 0;
      for (const { item, dst } of plannedRestores) {
        if (!safeLstat(item.entryPath)) continue;
        const manifest = readArchiveManifest(item.currentDir);
        relocateSkillEntry(item.entryPath, dst);
        if (Object.hasOwn(manifest.entries, item.entryName)) {
          delete manifest.entries[item.entryName];
          writeArchiveManifest(item.currentDir, manifest);
        }
        movedPaths.push({ from: item.entryPath, to: dst });
        moved += 1;
      }

      return { ok: true, mode, moved, movedPaths, audit: audit() };
    }

    const movedPaths = [];
    let moved = 0;
    for (const item of verifiedList) {
      if (!safeLstat(item.entryPath)) continue;
      const dst = archiveSingleVerifiedEntry(item);
      movedPaths.push({ from: item.entryPath, to: dst });
      moved += 1;
    }

    return {
      ok: true,
      mode,
      moved,
      movedPaths,
      audit: audit(),
    };
  }

  function deduplicateGroup(groupId) {
    const cleanId = String(groupId || '').trim().toLowerCase();
    if (!cleanId) throw new Error('group_id is required');
    const full = buildFullCatalog({ refreshUsage: false });
    const group = full.duplicates.find((g) => g.id === cleanId);
    if (!group) {
      return { ok: true, unlinkedSymlinks: 0, archivedCopies: 0, audit: audit() };
    }

    if (group.kind === 'name-collision') {
      throw new Error(
        `Refused to auto-deduplicate "${group.name}" because the entries have different contents or could not be fully compared. Inspect the copies before archiving.`,
      );
    }

    const sorted = [...group.entries].sort((a, b) => keeperPriority(b) - keeperPriority(a));
    const keeper = sorted[0];
    const protectedEntries = protectedGroupEntries(group.entries, full.pluginDependencies);
    if (!protectedEntries) throw new Error('Refused to auto-deduplicate because active skill links could not be verified.');

    const plannedEntries = [];
    for (const candidate of sorted) {
      if (!candidate.canArchive) continue;
      const verified = verifyManagedSkillEntry(candidate.folderPath, 'archive');
      if (isProtectedEntry(protectedEntries, verified.entryPath)) continue;
      if (!verified.entryLstat.isSymbolicLink()) readArchiveManifest(verified.siblingDir);
      plannedEntries.push(verified);
    }

    let unlinkedSymlinks = 0;
    let archivedCopies = 0;
    for (const verified of plannedEntries) {
      if (verified.entryLstat.isSymbolicLink()) {
        fs.unlinkSync(verified.entryPath);
        unlinkedSymlinks += 1;
      } else {
        // Real directory not in any keeper's chain (e.g. a second identical physical copy)
        archiveSingleVerifiedEntry(verified);
        archivedCopies += 1;
      }
    }

    return {
      ok: true,
      kept: keeper.folderPath,
      unlinkedSymlinks,
      archivedCopies,
      audit: audit(),
    };
  }

  function revealSkillPath(rawSkillPath) {
    const detail = inspectSkill(rawSkillPath);
    const folder = detail.skill.folderPath;
    if (process.platform === 'darwin') {
      spawn('open', [folder], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'win32') {
      spawn('explorer.exe', [folder], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else {
      spawn('xdg-open', [folder], { detached: true, stdio: 'ignore' }).unref();
    }
    return { ok: true, openedPath: folder };
  }

  async function dispatch(method, params = {}) {
    if (method === 'skilldex/reviewContent') {
      return reviewContent(activeSkillRoots(), {
        cursor: typeof params.cursor === 'string' ? params.cursor : '',
        excerpts: params.excerpts === true,
      });
    }
    if (method === 'skilldex/audit') {
      return audit({
        sourceFilter: params.source_filter || params.sourceFilter || '',
        query: params.query || '',
        refreshUsage: Boolean(params.refresh_usage ?? params.refreshUsage),
      });
    }
    if (method === 'skilldex/inspect') {
      return inspectSkill(params.skill_path || params.skillPath);
    }
    if (method === 'skilldex/verifyPaths') {
      const mode = params.mode === 'restore' ? 'restore' : 'archive';
      const list = Array.isArray(params.folder_paths) ? params.folder_paths : [];
      const verified = list.map((p) => verifyManagedSkillEntry(p, mode));
      if (mode === 'restore') {
        const seen = new Set();
        for (const item of verified) {
          const manifest = readArchiveManifest(item.currentDir);
          const originalName = manifest.entries[item.entryName]?.originalName || item.entryName;
          const dst = path.join(item.siblingDir, originalName);
          if (safeLstat(dst)) {
            throw new Error(`Cannot restore "${originalName}": an active skill already exists at ${dst}`);
          }
          if (seen.has(dst)) {
            throw new Error(`Cannot restore multiple archived entries onto ${dst}`);
          }
          seen.add(dst);
        }
      }
      return { ok: true, count: verified.length };
    }
    if (method === 'skilldex/archive') {
      return archiveOrRestore({
        mode: params.mode,
        folderPaths: params.folder_paths || params.folderPaths || [],
      });
    }
    if (method === 'skilldex/deduplicate') {
      return deduplicateGroup(params.group_id || params.groupId);
    }
    if (method === 'skilldex/reveal') {
      return revealSkillPath(params.skill_path || params.skillPath);
    }
    const err = new Error(`Unknown method: ${method}`);
    err.code = -32601;
    throw err;
  }

  return {
    audit,
    inspectSkill,
    archiveOrRestore,
    deduplicateGroup,
    revealSkillPath,
    dispatch,
  };
}

module.exports = {
  createSkillDexEngine,
  parseSkillMarkdown,
  collectSymlinkDependencyChain,
};

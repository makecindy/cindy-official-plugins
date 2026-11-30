'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

const UNAMBIGUOUS_CACHE_DIRS = new Set([
  'node_modules',
  '.next',
  '.nuxt',
  '.build',
  'DerivedData',
  '.codex-derived-data',
  'target',
  '.venv',
  'venv',
  '__pycache__',
  '.gradle',
  '.turbo',
  '.parcel-cache',
  '.svelte-kit',
  'Pods',
]);

// Generic output folder names like `dist` and `build` often hold tracked or un-ignored
// user scripts/sources; only treat them as regenerable caches when Git tracks zero files
// inside them AND Git ignores them (zero un-ignored untracked files).
const GENERIC_BUILD_DIRS = new Set(['dist', 'build']);
const CACHE_DIR_NAMES = new Set([...UNAMBIGUOUS_CACHE_DIRS, ...GENERIC_BUILD_DIRS]);

const PRECIOUS_PATTERNS = [
  /^\.env(\..+)?$/i,
  /^secrets?\.json$/i,
  /^local\.properties$/i,
  /^dev\.vars$/i,
  /^\.dev\.vars$/i,
];

const MAX_RETURNED_ITEMS = 200;
const MAX_DIFF_LINES = 200;
const MAX_DIFF_CHARS = 32_000;

function isPreciousName(name) {
  if (!name) return false;
  const lower = name.toLowerCase();
  if (lower === '.env.example' || lower === '.env.sample' || lower === '.env.template' || lower === '.env.test') {
    return false;
  }
  return PRECIOUS_PATTERNS.some((re) => re.test(name));
}

function safeLstat(target) {
  try {
    return fs.lstatSync(target);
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

function isStrictSubpath(parentReal, childReal) {
  if (!parentReal || !childReal || parentReal === childReal) return false;
  const rel = path.relative(parentReal, childReal);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function assertSafePathArg(rawPath, label = 'path') {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new Error(`${label} is required`);
  }
  const trimmed = rawPath.trim();
  if (trimmed.startsWith('-') || trimmed.includes('\0')) {
    throw new Error(`Invalid ${label}`);
  }
  return path.resolve(trimmed);
}

function assertSafeRefName(ref, label = 'branch') {
  if (typeof ref !== 'string' || !ref.trim()) {
    throw new Error(`${label} is required`);
  }
  const trimmed = ref.trim();
  if (
    trimmed.startsWith('-') ||
    trimmed.includes('\0') ||
    trimmed.includes('..') ||
    trimmed.includes('@{') ||
    /[\s~^:?*\[\\]/.test(trimmed)
  ) {
    throw new Error(`Unsafe Git ${label}: ${trimmed}`);
  }
  return trimmed;
}

async function runGit(args, cwd, timeout = 8000, gitBinary = 'git') {
  try {
    const { stdout } = await execFileAsync(gitBinary, args, {
      cwd,
      timeout,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    return { ok: true, code: 0, stdout: String(stdout || '') };
  } catch (err) {
    return {
      ok: false,
      code: typeof err?.code === 'number' ? err.code : 1,
      stdout: String((err && err.stdout) || ''),
      stderr: String((err && (err.stderr || err.message)) || ''),
    };
  }
}

function detectSource(wtPath) {
  const norm = String(wtPath || '').replace(/\\/g, '/').toLowerCase();
  if (norm.includes('/.cindy/') || norm.includes('/cindy/worktrees')) return 'Cindy';
  if (norm.includes('/.codex/worktrees')) return 'Codex';
  if (norm.includes('/.claude/worktrees')) return 'Claude Code';
  if (norm.includes('/.cursor/worktrees')) return 'Cursor';
  if (norm.includes('/.trae-cn/worktrees') || norm.includes('/.trae/worktrees')) return 'Trae';
  if (norm.includes('/.gemini/') || norm.includes('/antigravity')) return 'Antigravity';
  return 'Git';
}

function defaultAgentWorktreeRoots(homeDir) {
  return [
    path.join(homeDir, '.cindy', 'worktrees'),
    path.join(homeDir, '.codex', 'worktrees'),
    path.join(homeDir, '.claude', 'worktrees'),
    path.join(homeDir, '.cursor', 'worktrees'),
    path.join(homeDir, '.trae-cn', 'worktrees'),
    path.join(homeDir, '.trae', 'worktrees'),
  ];
}

function defaultProjectParentRoots(homeDir) {
  return [
    path.join(homeDir, 'Projects'),
    path.join(homeDir, 'Workspace'),
    path.join(homeDir, 'Developer'),
    path.join(homeDir, 'Code'),
    path.join(homeDir, 'Desktop'),
    path.join(homeDir, 'Desktop', 'Gemini'),
  ];
}

function hasTrackedPathUnder(trackedPaths, relDir) {
  if (!Array.isArray(trackedPaths)) return true;
  const prefix = `${relDir}/`;
  for (const p of trackedPaths) {
    if (p === relDir || p.startsWith(prefix)) return true;
  }
  return false;
}

function calcDirBytes(dirPath, rootReal, maxEntries = 25000) {
  let bytes = 0;
  let seen = 0;
  const stack = [dirPath];
  while (stack.length > 0 && seen < maxEntries) {
    const cur = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    for (const ent of entries) {
      seen += 1;
      if (seen >= maxEntries) break;
      if (ent.isSymbolicLink()) continue;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        const real = safeRealpath(full);
        if (rootReal && !isStrictSubpath(rootReal, real)) continue;
        stack.push(full);
      } else if (ent.isFile()) {
        const st = safeLstat(full);
        if (st && st.isFile()) bytes += st.size;
      }
    }
  }
  return bytes;
}

// Only mark a directory as a slimmable build cache when `trackedPaths` (and `unignoredPaths`
// for generic `dist`/`build` folders) are known AND zero tracked/un-ignored paths live inside it.
function inspectWorktreeFs(wtPath, trackedPaths = null, unignoredPaths = null) {
  const caches = [];
  const precious = [];
  let totalBytes = 0;

  const rootStat = safeLstat(wtPath);
  if (!rootStat || !rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    return { totalBytes: 0, cacheBytes: 0, caches: [], precious: [] };
  }
  const rootReal = safeRealpath(wtPath);
  const trackedSet = Array.isArray(trackedPaths) ? new Set(trackedPaths) : null;

  const isEligibleCacheDir = (name, rel) => {
    if (trackedPaths === null || hasTrackedPathUnder(trackedPaths, rel)) return false;
    if (UNAMBIGUOUS_CACHE_DIRS.has(name)) return true;
    if (GENERIC_BUILD_DIRS.has(name)) {
      return unignoredPaths !== null && !hasTrackedPathUnder(unignoredPaths, rel);
    }
    return false;
  };

  const walk = (dir, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const ent of entries) {
      if (ent.name === '.git' || ent.isSymbolicLink()) continue;
      const full = path.join(dir, ent.name);
      const real = safeRealpath(full);
      if (!isStrictSubpath(rootReal, real)) continue;
      const rel = path.relative(wtPath, full).split(path.sep).join('/');

      if (ent.isDirectory()) {
        if (CACHE_DIR_NAMES.has(ent.name) && isEligibleCacheDir(ent.name, rel)) {
          const sz = calcDirBytes(full, rootReal);
          totalBytes += sz;
          caches.push({ name: ent.name, relPath: rel, bytes: sz });
          continue;
        }
        if (depth < 3) {
          walk(full, depth + 1);
        } else {
          totalBytes += calcDirBytes(full, rootReal, 6000);
        }
      } else if (ent.isFile()) {
        const st = safeLstat(full);
        const sz = st && st.isFile() ? st.size : 0;
        totalBytes += sz;
        if (depth <= 2 && isPreciousName(ent.name)) {
          if (trackedSet && !trackedSet.has(rel)) {
            precious.push({ name: ent.name, relPath: rel, bytes: sz });
          }
        }
      }
    }
  };

  walk(wtPath, 0);
  const cacheBytes = caches.reduce((sum, item) => sum + item.bytes, 0);
  caches.sort((a, b) => b.bytes - a.bytes);
  return { totalBytes, cacheBytes, caches: caches.slice(0, 24), precious: precious.slice(0, 24) };
}

function parsePorcelainWorktrees(stdout) {
  const blocks = String(stdout || '')
    .split(/\r?\n\r?\n/)
    .map((b) => b.trim())
    .filter(Boolean);
  const out = [];
  for (const block of blocks) {
    const item = { path: '', head: '', branch: '', detached: false, prunable: false, bare: false, locked: false };
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('worktree ')) item.path = line.slice(9).trim();
      else if (line.startsWith('HEAD ')) item.head = line.slice(5).trim();
      else if (line.startsWith('branch ')) item.branch = line.slice(7).trim().replace(/^refs\/heads\//, '');
      else if (line === 'detached') item.detached = true;
      else if (line === 'bare') item.bare = true;
      else if (line.startsWith('prunable')) item.prunable = true;
      else if (line.startsWith('locked')) item.locked = true;
    }
    if (item.path) out.push(item);
  }
  return out;
}

// Cross-device copy that preserves symbolic links verbatim without following them,
// and aborts before deleting the source if any entry cannot be faithfully copied.
function copyTreePreservingSymlinks(src, dst) {
  const st = fs.lstatSync(src);
  if (st.isSymbolicLink()) {
    const linkTarget = fs.readlinkSync(src);
    const linkType = process.platform === 'win32' ? 'junction' : undefined;
    fs.symlinkSync(linkTarget, dst, linkType);
    return;
  }
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true, mode: st.mode & 0o777 });
    for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
      copyTreePreservingSymlinks(path.join(src, ent.name), path.join(dst, ent.name));
    }
    return;
  }
  if (st.isFile()) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    fs.chmodSync(dst, st.mode & 0o777);
    return;
  }
  throw new Error(`Refused cross-device Trash copy for unsupported file type: ${src}`);
}

function moveIntoTrashDir(absTarget, trashFilesDir, trashInfoDir = null, forceCrossDeviceCopy = false) {
  fs.mkdirSync(trashFilesDir, { recursive: true });
  const base = path.basename(absTarget);
  let entryName = base;
  let dest = path.join(trashFilesDir, entryName);
  if (safeLstat(dest)) {
    entryName = `${base}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    dest = path.join(trashFilesDir, entryName);
  }
  try {
    if (forceCrossDeviceCopy) {
      const exdev = new Error('Simulated cross-device link');
      exdev.code = 'EXDEV';
      throw exdev;
    }
    fs.renameSync(absTarget, dest);
  } catch (err) {
    if (err && err.code === 'EXDEV') {
      try {
        copyTreePreservingSymlinks(absTarget, dest);
      } catch (copyErr) {
        fs.rmSync(dest, { recursive: true, force: true });
        throw copyErr;
      }
      fs.rmSync(absTarget, { recursive: true, force: true });
    } else {
      throw err;
    }
  }
  if (trashInfoDir) {
    try {
      fs.mkdirSync(trashInfoDir, { recursive: true });
      const deletionDate = new Date().toISOString().slice(0, 19);
      const encodedPath = absTarget.split('/').map(encodeURIComponent).join('/');
      const info = `[Trash Info]\nPath=${encodedPath}\nDeletionDate=${deletionDate}\n`;
      fs.writeFileSync(path.join(trashInfoDir, `${entryName}.trashinfo`), info, { flag: 'wx' });
    } catch (_) {
      /* best-effort metadata */
    }
  }
  return { ok: true, dest };
}

async function moveToSystemTrash(targetPath, options = {}) {
  const abs = assertSafePathArg(targetPath);
  const rootPath = path.parse(abs).root;
  const homeDir = options.homeDir || os.homedir();
  if (abs === rootPath || abs === path.resolve(homeDir)) {
    throw new Error('Refused to trash a root or home directory');
  }
  const st = safeLstat(abs);
  if (!st) return { ok: true, method: 'absent' };
  if (st.isSymbolicLink()) {
    throw new Error('Refused to trash a symbolic link target');
  }

  const forceExdev = Boolean(options.forceCrossDeviceCopy);

  if (options.trashDir) {
    const res = moveIntoTrashDir(abs, options.trashDir, null, forceExdev);
    return { ok: true, method: 'custom-trash', dest: res.dest };
  }

  if (process.platform === 'darwin') {
    const macTrash = path.join(homeDir, '.Trash');
    const res = moveIntoTrashDir(abs, macTrash, null, forceExdev);
    return { ok: true, method: 'macos-trash', dest: res.dest };
  }

  if (process.platform === 'win32') {
    const psScript = st.isDirectory()
      ? 'Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:CINDY_TRASH_TARGET, "OnlyErrorDialogs", "SendToRecycleBin")'
      : 'Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($env:CINDY_TRASH_TARGET, "OnlyErrorDialogs", "SendToRecycleBin")';
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      {
        timeout: 20000,
        windowsHide: true,
        env: { ...process.env, CINDY_TRASH_TARGET: abs },
      },
    );
    return { ok: true, method: 'windows-recycle-bin' };
  }

  const dataHome = process.env.XDG_DATA_HOME || path.join(homeDir, '.local', 'share');
  const xdgFiles = path.join(dataHome, 'Trash', 'files');
  const xdgInfo = path.join(dataHome, 'Trash', 'info');
  const res = moveIntoTrashDir(abs, xdgFiles, xdgInfo, forceExdev);
  return { ok: true, method: 'xdg-trash', dest: res.dest };
}

function parseStrictNonNegativeInt(raw) {
  const trimmed = String(raw || '').trim();
  if (!/^\d+$/.test(trimmed)) return null;
  return Number.parseInt(trimmed, 10);
}

function createWorktreeCleanerEngine(options = {}) {
  const homeDir = options.homeDir || os.homedir();
  const agentRoots = options.agentRoots || defaultAgentWorktreeRoots(homeDir);
  const projectParents = options.projectParents || defaultProjectParentRoots(homeDir);
  const gitExec = (args, cwd, timeout = 8000) => {
    if (typeof options.gitRunner === 'function') {
      return options.gitRunner(args, cwd, timeout, (a, c, t) => runGit(a, c, t));
    }
    return runGit(args, cwd, timeout);
  };
  const knownRepos = new Set();

  async function resolveMainRepoFromGitCheckout(dirPath) {
    const res = await gitExec(['rev-parse', '--git-common-dir'], dirPath, 4000);
    if (!res.ok) return null;
    const commonRaw = res.stdout.trim();
    if (!commonRaw) return null;
    const commonAbs = path.isAbsolute(commonRaw) ? commonRaw : path.resolve(dirPath, commonRaw);
    const mainRoot = path.basename(commonAbs) === '.git' ? path.dirname(commonAbs) : commonAbs;
    if (!safeLstat(mainRoot)) return null;
    return safeRealpath(mainRoot);
  }

  async function discoverMainRepos(extraRepoPaths = []) {
    const repoSet = new Set(knownRepos);
    const candidates = [];

    for (const rawExtra of Array.isArray(extraRepoPaths) ? extraRepoPaths : []) {
      if (typeof rawExtra !== 'string' || !rawExtra.trim() || rawExtra.trim().startsWith('-')) continue;
      const abs = path.resolve(rawExtra.trim());
      if (safeLstat(abs)) candidates.push(abs);
    }

    for (const rootDir of agentRoots) {
      const rootStat = safeLstat(rootDir);
      if (!rootStat || !rootStat.isDirectory()) continue;
      let level1 = [];
      try {
        level1 = fs.readdirSync(rootDir, { withFileTypes: true });
      } catch (_) {
        continue;
      }
      for (const e1 of level1) {
        if (!e1.isDirectory() || e1.isSymbolicLink() || e1.name.startsWith('.')) continue;
        const p1 = path.join(rootDir, e1.name);
        if (safeLstat(path.join(p1, '.git'))) {
          candidates.push(p1);
          continue;
        }
        let level2 = [];
        try {
          level2 = fs.readdirSync(p1, { withFileTypes: true });
        } catch (_) {
          continue;
        }
        for (const e2 of level2) {
          if (!e2.isDirectory() || e2.isSymbolicLink() || e2.name.startsWith('.')) continue;
          const p2 = path.join(p1, e2.name);
          if (safeLstat(path.join(p2, '.git'))) {
            candidates.push(p2);
          }
        }
      }
    }

    for (const parent of projectParents) {
      const parentStat = safeLstat(parent);
      if (!parentStat || !parentStat.isDirectory()) continue;
      let entries = [];
      try {
        entries = fs.readdirSync(parent, { withFileTypes: true });
      } catch (_) {
        continue;
      }
      for (const ent of entries) {
        if (!ent.isDirectory() || ent.isSymbolicLink() || ent.name.startsWith('.')) continue;
        const repoCandidate = path.join(parent, ent.name);
        if (safeLstat(path.join(repoCandidate, '.git', 'worktrees'))) {
          const real = safeRealpath(repoCandidate);
          repoSet.add(real);
          knownRepos.add(real);
        }
      }
    }

    for (const cand of candidates) {
      const mainRoot = await resolveMainRepoFromGitCheckout(cand);
      if (mainRoot) {
        repoSet.add(mainRoot);
        knownRepos.add(mainRoot);
      }
    }

    return [...repoSet];
  }

  // Count commits on HEAD (named branch OR detached HEAD) that are not reachable from remotes.
  // Returns { ok: true, count } or { ok: false, error }.
  async function checkUnpushedReachability(wtPath, mainRepo, mainHead) {
    const upRes = await gitExec(['rev-list', '--count', '@{u}..HEAD'], wtPath, 5000);
    if (upRes.ok) {
      const parsed = parseStrictNonNegativeInt(upRes.stdout);
      if (parsed === null) return { ok: false, error: 'Malformed upstream rev-list count' };
      return { ok: true, count: parsed };
    }

    // No upstream configured (including detached HEAD). Check whether remote tracking refs exist.
    const remoteRefRes = await gitExec(
      ['for-each-ref', '--count=1', '--format=%(refname)', 'refs/remotes'],
      wtPath,
      5000,
    );
    if (!remoteRefRes.ok) {
      return { ok: false, error: remoteRefRes.stderr || 'Failed to inspect remote refs' };
    }

    if (remoteRefRes.stdout.trim().length > 0) {
      const fallbackRes = await gitExec(['rev-list', '--count', 'HEAD', '--not', '--remotes'], wtPath, 5000);
      if (!fallbackRes.ok) {
        return { ok: false, error: fallbackRes.stderr || 'Failed to count commits not on remotes' };
      }
      const parsed = parseStrictNonNegativeInt(fallbackRes.stdout);
      if (parsed === null) return { ok: false, error: 'Malformed remote rev-list count' };
      return { ok: true, count: parsed };
    }

    // Repository has zero remote refs at all: only treat as 0 unpushed if HEAD is already
    // merged into / an ancestor of the primary checkout's HEAD.
    if (!mainHead) {
      return { ok: false, error: 'No remote refs and primary repository HEAD is unknown' };
    }
    const ancRes = await gitExec(['merge-base', '--is-ancestor', 'HEAD', mainHead], mainRepo, 5000);
    if (ancRes.ok) {
      return { ok: true, count: 0 };
    }
    if (ancRes.code === 1) {
      const localAhead = await gitExec(['rev-list', '--count', `${mainHead}..HEAD`], wtPath, 5000);
      const count = localAhead.ok ? (parseStrictNonNegativeInt(localAhead.stdout) || 1) : 1;
      return { ok: true, count: Math.max(1, count) };
    }
    return { ok: false, error: ancRes.stderr || 'Failed to verify commit reachability' };
  }

  async function inspectSingleWorktreeEntry(mainRepo, entry, mainHead = '') {
    const repoName = path.basename(mainRepo);
    const st = safeLstat(entry.path);
    const exists = Boolean(st && st.isDirectory() && !st.isSymbolicLink());
    const source = detectSource(entry.path);
    const mtimeMs = st ? Math.round(st.mtimeMs) : 0;

    let dirtyCount = 0;
    let untrackedCount = 0;
    let unpushedCount = 0;
    let lastCommitMsg = '';
    let checkError = null;
    let fsInfo = { totalBytes: 0, cacheBytes: 0, caches: [], precious: [] };

    if (exists) {
      const [trackedRes, unignoredRes] = await Promise.all([
        gitExec(['ls-files'], entry.path, 6000),
        gitExec(['ls-files', '--others', '--exclude-standard'], entry.path, 6000),
      ]);
      const trackedPaths = trackedRes.ok
        ? trackedRes.stdout.split(/\r?\n/).filter(Boolean)
        : null;
      const unignoredPaths = unignoredRes.ok
        ? unignoredRes.stdout.split(/\r?\n/).filter(Boolean)
        : null;
      if (!trackedRes.ok) {
        checkError = trackedRes.stderr.trim() || 'git ls-files failed';
      } else if (!unignoredRes.ok) {
        checkError = unignoredRes.stderr.trim() || 'git ls-files --others failed';
      }

      fsInfo = inspectWorktreeFs(entry.path, trackedPaths, unignoredPaths);

      const stRes = await gitExec(['status', '--porcelain'], entry.path, 8000);
      if (!stRes.ok) {
        checkError = checkError || stRes.stderr.trim() || 'git status failed';
      } else if (stRes.stdout.trim()) {
        for (const line of stRes.stdout.split(/\r?\n/).filter(Boolean)) {
          if (line.startsWith('?? ')) {
            const untrackRel = line.slice(3).trim().replace(/\/+$/, '');
            const topSeg = untrackRel.split('/')[0];
            if (UNAMBIGUOUS_CACHE_DIRS.has(topSeg) && !hasTrackedPathUnder(trackedPaths, topSeg)) {
              continue;
            }
            untrackedCount += 1;
          } else if (line.startsWith('??')) {
            untrackedCount += 1;
          } else {
            dirtyCount += 1;
          }
        }
      }

      const reachRes = await checkUnpushedReachability(entry.path, mainRepo, mainHead);
      if (!reachRes.ok) {
        checkError = checkError || reachRes.error || 'Failed to verify unpushed commits';
      } else {
        unpushedCount = reachRes.count;
      }

      const logRes = await gitExec(['log', '-1', '--pretty=%s'], entry.path, 4000);
      if (logRes.ok) lastCommitMsg = logRes.stdout.trim().slice(0, 200);
    }

    // Fail closed: any failed Git inspection yields 'unknown', never 'safe'.
    let status = 'safe';
    if (!exists || entry.prunable) status = 'missing';
    else if (checkError) status = 'unknown';
    else if (dirtyCount > 0 || untrackedCount > 0) status = 'dirty';
    else if (unpushedCount > 0) status = 'unpushed';

    return {
      id: path.resolve(entry.path),
      path: entry.path,
      folderName: path.basename(entry.path),
      mainRepo,
      repoName,
      source,
      branch: entry.branch || (entry.detached ? `detached@${entry.head.slice(0, 7)}` : '(unknown)'),
      rawBranch: entry.branch || null,
      headShort: entry.head.slice(0, 7),
      detached: entry.detached,
      locked: entry.locked,
      exists,
      status,
      checkError,
      dirtyCount,
      untrackedCount,
      unpushedCount,
      lastCommitMsg,
      mtimeMs,
      totalBytes: fsInfo.totalBytes,
      cacheBytes: fsInfo.cacheBytes,
      caches: fsInfo.caches,
      precious: fsInfo.precious,
    };
  }

  async function verifyLinkedWorktree(rawTargetPath, extraRepoPaths = []) {
    const absTarget = assertSafePathArg(rawTargetPath, 'worktree path');
    const targetReal = safeRealpath(absTarget);

    const candidateRepos = new Set();
    if (safeLstat(absTarget)) {
      const directMain = await resolveMainRepoFromGitCheckout(absTarget);
      if (directMain) candidateRepos.add(directMain);
    }
    const discovered = await discoverMainRepos(extraRepoPaths);
    for (const r of discovered) candidateRepos.add(r);

    for (const mainRepo of candidateRepos) {
      const mainReal = safeRealpath(mainRepo);
      const listRes = await gitExec(['worktree', 'list', '--porcelain'], mainReal, 6000);
      if (!listRes.ok) continue;
      const entries = parsePorcelainWorktrees(listRes.stdout);
      const mainHead = entries[0]?.head || '';
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i];
        const entryResolved = path.resolve(entry.path);
        const entryReal = safeRealpath(entry.path);
        const isMain = i === 0 || entryResolved === path.resolve(mainRepo) || entryReal === mainReal;
        if (entryResolved === absTarget || entryReal === targetReal) {
          if (isMain || entry.bare) {
            throw new Error('Primary repository checkout cannot be modified or removed by Worktree Cleaner');
          }
          return await inspectSingleWorktreeEntry(mainReal, entry, mainHead);
        }
      }
    }

    throw new Error(`Path is not a registered linked Git worktree: ${absTarget}`);
  }

  async function scanAll({ repoPaths = [], statusFilter = 'all' } = {}) {
    const mainRepos = await discoverMainRepos(repoPaths);
    const allItems = [];
    const seen = new Set();

    for (const mainRepo of mainRepos) {
      const mainReal = safeRealpath(mainRepo);
      const listRes = await gitExec(['worktree', 'list', '--porcelain'], mainReal, 6000);
      if (!listRes.ok) continue;
      const entries = parsePorcelainWorktrees(listRes.stdout);
      const mainHead = entries[0]?.head || '';

      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i];
        const entryReal = safeRealpath(entry.path);
        const isMain = i === 0 || path.resolve(entry.path) === path.resolve(mainReal) || entryReal === mainReal;
        if (isMain || entry.bare) continue;

        const key = entryReal;
        if (seen.has(key)) continue;
        seen.add(key);

        const inspected = await inspectSingleWorktreeEntry(mainReal, entry, mainHead);
        allItems.push(inspected);
      }
    }

    allItems.sort((a, b) => {
      if (a.status === 'missing' && b.status !== 'missing') return -1;
      if (b.status === 'missing' && a.status !== 'missing') return 1;
      return b.totalBytes - a.totalBytes || b.mtimeMs - a.mtimeMs;
    });

    const summary = {
      totalCount: allItems.length,
      safeCount: allItems.filter((x) => x.status === 'safe').length,
      dirtyCount: allItems.filter((x) => x.status === 'dirty').length,
      unpushedCount: allItems.filter((x) => x.status === 'unpushed').length,
      unknownCount: allItems.filter((x) => x.status === 'unknown').length,
      missingCount: allItems.filter((x) => x.status === 'missing').length,
      totalBytes: allItems.reduce((s, x) => s + x.totalBytes, 0),
      cacheBytes: allItems.reduce((s, x) => s + x.cacheBytes, 0),
      safeBytes: allItems.filter((x) => x.status === 'safe').reduce((s, x) => s + x.totalBytes, 0),
      repoCount: mainRepos.length,
    };

    const filtered = statusFilter && statusFilter !== 'all'
      ? allItems.filter((x) => x.status === statusFilter)
      : allItems;

    return {
      ok: true,
      scannedAt: Date.now(),
      summary,
      truncated: filtered.length > MAX_RETURNED_ITEMS,
      items: filtered.slice(0, MAX_RETURNED_ITEMS),
    };
  }

  async function inspectDiff(rawTargetPath) {
    const item = await verifyLinkedWorktree(rawTargetPath);
    if (!item.exists) {
      return {
        ok: true,
        worktree: item,
        statusLines: [],
        commits: [],
        diffText: '',
        inspectError: null,
        missingDirectory: true,
      };
    }

    const headVerify = await gitExec(['rev-parse', '--verify', 'HEAD'], item.path, 4000);
    const diffPromise = headVerify.ok
      ? gitExec(['diff', 'HEAD', '--stat', '--patch', '--unified=2'], item.path, 8000)
      : Promise.all([
          gitExec(['diff', '--cached', '--stat', '--patch', '--unified=2'], item.path, 6000),
          gitExec(['diff', '--stat', '--patch', '--unified=2'], item.path, 6000),
        ]).then(([staged, unstaged]) => ({
          ok: staged.ok && unstaged.ok,
          stdout: [staged.stdout, unstaged.stdout].filter(Boolean).join('\n'),
          stderr: staged.stderr || unstaged.stderr,
        }));

    const [stRes, logRes, diffRes] = await Promise.all([
      gitExec(['status', '--short'], item.path, 6000),
      gitExec(['log', '-8', '--pretty=%h %cr · %s'], item.path, 5000),
      diffPromise,
    ]);

    const errors = [];
    if (!stRes.ok) errors.push(stRes.stderr.trim() || 'git status failed');
    if (!diffRes.ok) errors.push(diffRes.stderr.trim() || 'git diff failed');

    const statusLines = stRes.ok ? stRes.stdout.split(/\r?\n/).filter(Boolean).slice(0, 80) : [];
    const commits = logRes.ok ? logRes.stdout.split(/\r?\n/).filter(Boolean).slice(0, 12) : [];
    const rawDiff = diffRes.ok ? diffRes.stdout : '';
    const diffLines = rawDiff.split(/\r?\n/);
    let diffText = diffLines.length > MAX_DIFF_LINES
      ? `${diffLines.slice(0, MAX_DIFF_LINES).join('\n')}\n\n... (${diffLines.length} lines total, truncated)`
      : rawDiff;
    if (diffText.length > MAX_DIFF_CHARS) {
      diffText = `${diffText.slice(0, MAX_DIFF_CHARS)}\n\n... (truncated)`;
    }

    return {
      ok: true,
      worktree: item,
      statusLines,
      commits,
      diffText,
      inspectError: errors.length > 0 ? errors.join('; ') : null,
      missingDirectory: false,
    };
  }

  async function slimCaches(rawTargetPath) {
    const item = await verifyLinkedWorktree(rawTargetPath);
    if (!item.exists) {
      return { ok: true, count: 0, reclaimedBytes: 0, scan: await scanAll() };
    }
    if (item.status === 'unknown') {
      throw new Error(`Cannot slim caches while Git inspection failed for ${item.folderName}: ${item.checkError}`);
    }
    const wtReal = safeRealpath(item.path);
    let reclaimedBytes = 0;
    let count = 0;

    for (const cache of item.caches || []) {
      const fullPath = path.resolve(item.path, cache.relPath);
      const st = safeLstat(fullPath);
      if (!st || !st.isDirectory() || st.isSymbolicLink()) continue;
      const cacheReal = safeRealpath(fullPath);
      if (!isStrictSubpath(wtReal, cacheReal)) continue;

      // Double-check against live Git index (and ignore status for generic dist/build) right before moving to Trash.
      const trackedCheck = await gitExec(['ls-files', '--', cache.relPath], item.path, 5000);
      if (!trackedCheck.ok || trackedCheck.stdout.trim().length > 0) {
        continue;
      }
      if (GENERIC_BUILD_DIRS.has(cache.name)) {
        const unignoredCheck = await gitExec(
          ['ls-files', '--others', '--exclude-standard', '--', cache.relPath],
          item.path,
          5000,
        );
        if (!unignoredCheck.ok || unignoredCheck.stdout.trim().length > 0) {
          continue;
        }
      }

      await moveToSystemTrash(fullPath, options);
      reclaimedBytes += cache.bytes;
      count += 1;
    }

    const scan = await scanAll();
    return { ok: true, count, reclaimedBytes, scan };
  }

  async function backupPreciousFiles(rawTargetPath) {
    const item = await verifyLinkedWorktree(rawTargetPath);
    if (!item.exists) {
      return { ok: true, copied: 0, skipped: 0, files: [] };
    }
    const wtReal = safeRealpath(item.path);
    const mainReal = safeRealpath(item.mainRepo);
    let copied = 0;
    let skipped = 0;
    const copiedFiles = [];

    for (const p of item.precious || []) {
      const srcFull = path.resolve(item.path, p.relPath);
      const srcStat = safeLstat(srcFull);
      if (!srcStat || !srcStat.isFile() || srcStat.isSymbolicLink()) continue;
      const srcReal = safeRealpath(srcFull);
      if (!isStrictSubpath(wtReal, srcReal)) continue;

      const destFull = path.resolve(mainReal, p.relPath);
      if (!isStrictSubpath(mainReal, destFull)) continue;
      if (safeLstat(destFull)) {
        skipped += 1;
        continue;
      }
      const destParent = path.dirname(destFull);
      fs.mkdirSync(destParent, { recursive: true });
      const destParentReal = safeRealpath(destParent);
      if (destParentReal !== mainReal && !isStrictSubpath(mainReal, destParentReal)) {
        skipped += 1;
        continue;
      }
      fs.copyFileSync(srcFull, destFull, fs.constants.COPYFILE_EXCL);
      copied += 1;
      copiedFiles.push(p.relPath);
    }

    return { ok: true, copied, skipped, files: copiedFiles };
  }

  async function pushBranch(rawTargetPath) {
    const item = await verifyLinkedWorktree(rawTargetPath);
    if (!item.exists) throw new Error('Worktree directory does not exist');
    if (item.detached || !item.rawBranch) {
      throw new Error('Worktree is on a detached HEAD; check out a named branch before pushing');
    }
    const safeBranch = assertSafeRefName(item.rawBranch);
    const res = await gitExec(['push', '-u', 'origin', `refs/heads/${safeBranch}`], item.path, 45000);
    if (!res.ok) {
      throw new Error(res.stderr.trim() || 'git push failed');
    }
    const scan = await scanAll();
    return { ok: true, branch: safeBranch, scan };
  }

  async function cleanWorktrees({ paths = [], pruneOnly = false, allowDirtyOrUnpushed = false } = {}) {
    if (pruneOnly) {
      const repos = await discoverMainRepos();
      for (const repo of repos) {
        await gitExec(['worktree', 'prune'], repo, 8000);
      }
      const scan = await scanAll();
      return { ok: true, removed: 0, prunedRepos: repos.length, reclaimedBytes: 0, scan };
    }

    const targets = Array.isArray(paths) ? paths.filter((p) => typeof p === 'string' && p.trim()) : [];
    if (targets.length === 0) {
      throw new Error('Provide at least one worktree path, or set prune_only to true');
    }

    const verified = [];
    for (const rawPath of targets) {
      const item = await verifyLinkedWorktree(rawPath);
      if (item.locked) {
        throw new Error(`Worktree is locked and cannot be removed: ${item.path}`);
      }
      if (item.status === 'unknown') {
        throw new Error(
          `Refused to clean ${item.folderName}: Git status or commit reachability could not be verified (${item.checkError || 'unknown error'}).`,
        );
      }
      if (!allowDirtyOrUnpushed && (item.status === 'dirty' || item.status === 'unpushed')) {
        throw new Error(
          `Refused to clean ${item.folderName} (${item.status}: ${item.dirtyCount + item.untrackedCount} uncommitted, ${item.unpushedCount} unpushed). Enable allow_dirty_or_unpushed to override.`,
        );
      }
      verified.push(item);
    }

    let removed = 0;
    let reclaimedBytes = 0;
    const touchedRepos = new Set();

    for (const item of verified) {
      touchedRepos.add(item.mainRepo);
      if (item.exists && safeLstat(item.path)) {
        reclaimedBytes += item.totalBytes;
        await moveToSystemTrash(item.path, options);
      }
      removed += 1;
    }

    for (const repo of touchedRepos) {
      await gitExec(['worktree', 'prune'], repo, 8000);
    }

    const scan = await scanAll();
    return { ok: true, removed, prunedRepos: touchedRepos.size, reclaimedBytes, scan };
  }

  async function revealInFileManager(rawTargetPath) {
    const item = await verifyLinkedWorktree(rawTargetPath);
    const openTarget = item.exists ? item.path : item.mainRepo;
    if (process.platform === 'darwin') {
      spawn('open', [openTarget], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'win32') {
      spawn('explorer.exe', [openTarget], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else {
      spawn('xdg-open', [openTarget], { detached: true, stdio: 'ignore' }).unref();
    }
    return { ok: true, openedPath: openTarget };
  }

  async function dispatch(method, params = {}) {
    if (method === 'worktree/scan') {
      return await scanAll({
        repoPaths: params.repo_paths || params.repoPaths || [],
        statusFilter: params.status_filter || params.statusFilter || 'all',
      });
    }
    if (method === 'worktree/inspect') {
      return await inspectDiff(params.path);
    }
    if (method === 'worktree/verify') {
      return { ok: true, worktree: await verifyLinkedWorktree(params.path) };
    }
    if (method === 'worktree/slim') {
      return await slimCaches(params.path);
    }
    if (method === 'worktree/backupEnv') {
      return await backupPreciousFiles(params.path);
    }
    if (method === 'worktree/push') {
      return await pushBranch(params.path);
    }
    if (method === 'worktree/clean') {
      return await cleanWorktrees({
        paths: params.paths,
        pruneOnly: Boolean(params.prune_only ?? params.pruneOnly),
        allowDirtyOrUnpushed: Boolean(params.allow_dirty_or_unpushed ?? params.allowDirtyOrUnpushed),
      });
    }
    if (method === 'worktree/reveal') {
      return await revealInFileManager(params.path);
    }
    const err = new Error(`Unknown method: ${method}`);
    err.code = -32601;
    throw err;
  }

  return {
    scanAll,
    inspectDiff,
    verifyLinkedWorktree,
    slimCaches,
    backupPreciousFiles,
    pushBranch,
    cleanWorktrees,
    revealInFileManager,
    dispatch,
  };
}

module.exports = {
  createWorktreeCleanerEngine,
  parsePorcelainWorktrees,
  isPreciousName,
  copyTreePreservingSymlinks,
};

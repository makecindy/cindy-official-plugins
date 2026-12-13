#!/usr/bin/env node
/**
 * Syncs `eval-lab` default bank metadata, pinned SHA-256 index, catalog, docs,
 * and preview fixture to a published `makecindy/eval-bank` GitHub Release.
 *
 * Usage:
 *   node .github/scripts/sync-eval-bank.mjs [--tag <tag>] [--expected-sha256 <hex64>]
 *     [--index-file <path>] [--repo-root <dir>] [--allow-downgrade]
 *
 * Prints a single JSON summary line to stdout:
 *   { changed, previousTag, tag, indexUrl, indexSha256, questionCount,
 *     addedQuestions, removedQuestions, updatedQuestions }
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const EVAL_BANK_REPO = 'makecindy/eval-bank';
const TAG_RE = /^cindy-eval-v(\d+)-(\d{8})$/;
const HEX64_RE = /^[a-f0-9]{64}$/;
const MAX_INDEX_BYTES = 16 * 1024 * 1024;

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function candidateHash(files) {
  if (!files || typeof files !== 'object') return undefined;
  const entries = Object.entries(files)
    .filter(([name]) => name.startsWith('candidate/'))
    .sort(([a], [b]) => a.localeCompare(b));
  if (!entries.length) return undefined;
  return sha256(Buffer.from(JSON.stringify(Object.fromEntries(entries)), 'utf8'));
}

function parseArgs(argv) {
  const opts = {
    tag: '',
    expectedSha256: '',
    indexFile: '',
    repoRoot: DEFAULT_REPO_ROOT,
    allowDowngrade: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--tag') opts.tag = argv[++i] ?? '';
    else if (arg === '--expected-sha256') opts.expectedSha256 = argv[++i] ?? '';
    else if (arg === '--index-file') opts.indexFile = argv[++i] ?? '';
    else if (arg === '--repo-root') opts.repoRoot = path.resolve(argv[++i] ?? DEFAULT_REPO_ROOT);
    else if (arg === '--allow-downgrade') opts.allowDowngrade = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

function parseTagVersion(tag) {
  const m = TAG_RE.exec(tag);
  if (!m) return null;
  return { major: Number(m[1]), date: Number(m[2]) };
}

function compareTagVersion(a, b) {
  const va = parseTagVersion(a);
  const vb = parseTagVersion(b);
  if (!va || !vb) return 0;
  if (va.major !== vb.major) return va.major - vb.major;
  return va.date - vb.date;
}

function tagFromIndexUrl(url) {
  const m = /\/releases\/download\/([^/]+)\/index\.json$/.exec(url);
  return m ? m[1] : '';
}

async function fetchText(url, headers = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Cindy-Official-Plugins-Eval-Bank-Sync', ...headers },
    redirect: 'follow',
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  const ab = await res.arrayBuffer();
  if (ab.byteLength > MAX_INDEX_BYTES) {
    throw new Error(`Response from ${url} exceeds ${MAX_INDEX_BYTES} bytes`);
  }
  return Buffer.from(ab).toString('utf8');
}

async function resolveLatestTag() {
  const headers = { Accept: 'application/vnd.github+json' };
  if (process.env.GH_TOKEN || process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GH_TOKEN || process.env.GITHUB_TOKEN}`;
  }
  const body = await fetchText(`https://api.github.com/repos/${EVAL_BANK_REPO}/releases?per_page=20`, headers);
  const releases = JSON.parse(body);
  if (!Array.isArray(releases)) {
    throw new Error('Unexpected GitHub releases response');
  }
  const candidates = releases
    .filter((r) => r && !r.draft && !r.prerelease && typeof r.tag_name === 'string' && TAG_RE.test(r.tag_name))
    .filter((r) => Array.isArray(r.assets) && r.assets.some((a) => a && a.name === 'index.json'))
    .map((r) => r.tag_name)
    .sort(compareTagVersion);
  if (candidates.length === 0) {
    throw new Error(`No published cindy-eval-v*-YYYYMMDD release with index.json found in ${EVAL_BANK_REPO}`);
  }
  return candidates[candidates.length - 1];
}

function parseOnlineFile(src) {
  const defaultMatch = src.match(/const DEFAULT_INDEX_URL='([^']+)';/);
  if (!defaultMatch) throw new Error('Could not locate DEFAULT_INDEX_URL in eval-lab/node/online.cjs');
  const currentUrl = defaultMatch[1];

  const blockMatch = src.match(/const PINNED_INDICES=Object\.freeze\(\{([\s\S]*?)\n\}\);/);
  if (!blockMatch) throw new Error('Could not locate PINNED_INDICES block in eval-lab/node/online.cjs');

  const pins = new Map();
  for (const line of blockMatch[1].split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const defEntry = trimmed.match(/^\[DEFAULT_INDEX_URL\]:'([a-f0-9]{64})',?$/);
    if (defEntry) {
      pins.set(currentUrl, defEntry[1]);
      continue;
    }
    const urlEntry = trimmed.match(/^'([^']+)':'([a-f0-9]{64})',?$/);
    if (urlEntry) {
      pins.set(urlEntry[1], urlEntry[2]);
      continue;
    }
    throw new Error(`Unrecognized PINNED_INDICES line: ${trimmed}`);
  }
  return { currentUrl, pins, blockMatch };
}

function renderOnlineFile(src, newUrl, newSha, pins) {
  const orderedOld = [...pins.entries()].filter(([u]) => u !== newUrl);
  const lines = [` [DEFAULT_INDEX_URL]:'${newSha}',`];
  for (const [u, h] of orderedOld) {
    lines.push(` '${u}':'${h}',`);
  }
  const updatedUrl = src.replace(
    /const DEFAULT_INDEX_URL='[^']+';/,
    () => `const DEFAULT_INDEX_URL='${newUrl}';`,
  );
  return updatedUrl.replace(
    /const PINNED_INDICES=Object\.freeze\(\{[\s\S]*?\n\}\);/,
    () => `const PINNED_INDICES=Object.freeze({\n${lines.join('\n')}\n});`,
  );
}

function updateReadme(text, oldTag, oldSha, newTag, newSha, isZh) {
  let out = text;
  if (oldTag && oldTag !== newTag) {
    out = out.replaceAll(`/releases/tag/${oldTag}`, `/releases/tag/${newTag}`);
    out = out.replaceAll(`(\`${oldTag}\`)`, `(\`${newTag}\`)`);
    out = out.replaceAll(`（\`${oldTag}\`）`, `（\`${newTag}\`）`);
    if (isZh) {
      if (!out.includes(`（同时保留 \`${oldTag}\``) && out.includes('（同时保留 `')) {
        out = out.replace('（同时保留 `', () => `（同时保留 \`${oldTag}\`、\``);
      }
    } else if (!out.includes(`(older \`${oldTag}\``) && out.includes('(older `')) {
      out = out.replace('(older `', () => `(older \`${oldTag}\`, \``);
    }
  }
  if (oldSha && oldSha !== newSha) {
    out = out.replaceAll(oldSha, newSha);
  }
  return out;
}

const JS_STRING_LITERAL_PATTERN = `(?:'(?:\\\\.|[^'\\\\])*'|"(?:\\\\.|[^"\\\\])*")`;

export function updatePreviewFixture(text, catalog) {
  const minimal = catalog.map(({ key, title, revision }) => ({ key, title, revision }));
  const nextQuestionsLine = `const questions=${JSON.stringify(minimal)}.map(q=>({...q,sourceKey:'preview-default'}));`;
  const questionsRe = /^const questions=\[[^\n]*\](?:\.map\([^\n]*\))?;$/m;
  if (!questionsRe.test(text)) {
    throw new Error('Could not locate questions array in eval-lab/dev/preview-fixture.js');
  }
  let out = text.replace(questionsRe, () => nextQuestionsLine);
  if (minimal.length > 0) {
    const first = minimal[0];
    const qid = first.key.split('@')[0];
    const runRe = new RegExp(
      `runs:\\[\\{sourceKey:'preview-default',runId:'example1',question:${JS_STRING_LITERAL_PATTERN},questionId:${JS_STRING_LITERAL_PATTERN},revision:${JS_STRING_LITERAL_PATTERN}`,
    );
    if (!runRe.test(out)) {
      throw new Error('Could not locate preview example1 run in eval-lab/dev/preview-fixture.js');
    }
    const nextRunPrefix = `runs:[{sourceKey:'preview-default',runId:'example1',question:${JSON.stringify(first.title)},questionId:${JSON.stringify(qid)},revision:${JSON.stringify(first.revision)}`;
    out = out.replace(runRe, () => nextRunPrefix);
  }
  return out;
}

export async function syncEvalBank(opts) {
  const repoRoot = opts.repoRoot;
  const evalLabDir = path.join(repoRoot, 'eval-lab');
  const onlinePath = path.join(evalLabDir, 'node', 'online.cjs');
  const mainPath = path.join(evalLabDir, 'main.js');
  const catalogPath = path.join(evalLabDir, 'bank', 'catalog.json');
  const readmeEnPath = path.join(evalLabDir, 'README.md');
  const readmeZhPath = path.join(evalLabDir, 'README.zh-CN.md');
  const previewPath = path.join(evalLabDir, 'dev', 'preview-fixture.js');

  const onlineSrc = fs.readFileSync(onlinePath, 'utf8');
  const { currentUrl, pins } = parseOnlineFile(onlineSrc);
  const previousTag = tagFromIndexUrl(currentUrl);
  const previousSha = pins.get(currentUrl) || '';

  const targetTag = opts.tag || await resolveLatestTag();
  if (!TAG_RE.test(targetTag)) {
    throw new Error(`Release tag must match cindy-eval-v<N>-<YYYYMMDD>: got ${targetTag}`);
  }
  if (opts.expectedSha256 && !HEX64_RE.test(opts.expectedSha256)) {
    throw new Error(`Invalid --expected-sha256: ${opts.expectedSha256}`);
  }

  const indexUrl = `https://github.com/${EVAL_BANK_REPO}/releases/download/${targetTag}/index.json`;
  if (!opts.allowDowngrade && previousTag && compareTagVersion(targetTag, previousTag) < 0) {
    return {
      changed: false,
      skippedReason: `target ${targetTag} is older than current ${previousTag}`,
      previousTag,
      tag: targetTag,
      indexUrl,
      indexSha256: '',
      questionCount: 0,
    };
  }

  const rawIndex = opts.indexFile
    ? fs.readFileSync(path.resolve(opts.indexFile), 'utf8')
    : await fetchText(indexUrl);
  const indexSha256 = sha256(Buffer.from(rawIndex, 'utf8'));
  if (opts.expectedSha256 && indexSha256 !== opts.expectedSha256) {
    throw new Error(`Index SHA-256 mismatch: expected ${opts.expectedSha256}, got ${indexSha256}`);
  }

  const { validate } = require(onlinePath);
  const parsed = validate(JSON.parse(rawIndex), indexUrl);

  // Never allow silently repinning an already-pinned immutable release tag.
  if (pins.has(indexUrl) && pins.get(indexUrl) !== indexSha256) {
    throw new Error(
      `Refusing to overwrite pinned SHA-256 for immutable release ${targetTag} `
      + `(pinned=${pins.get(indexUrl)}, fetched=${indexSha256})`,
    );
  }

  const nextCatalog = parsed.questions.map((q) => {
    const candidateSha256 = candidateHash(q.files);
    return {
      key: q.key,
      title: q.title,
      revision: q.revision,
      releaseHash: q.sourceManifestSha256,
      distributionHash: sha256(Buffer.from(JSON.stringify(q.files), 'utf8')),
      ...(candidateSha256 ? { candidateSha256 } : {}),
      installedKey: `online:${sha256(Buffer.from(JSON.stringify(q), 'utf8'))}:${q.key}`,
    };
  });

  const prevCatalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  const prevCatalogStr = `${JSON.stringify(prevCatalog, null, 2)}\n`;
  const nextCatalogStr = `${JSON.stringify(nextCatalog, null, 2)}\n`;

  if (currentUrl === indexUrl && previousSha === indexSha256 && prevCatalogStr === nextCatalogStr) {
    return {
      changed: false,
      previousTag,
      tag: targetTag,
      indexUrl,
      indexSha256,
      questionCount: nextCatalog.length,
      addedQuestions: [],
      removedQuestions: [],
      updatedQuestions: [],
    };
  }

  const prevById = new Map(prevCatalog.map((q) => [q.key.split('@')[0], q]));
  const nextById = new Map(nextCatalog.map((q) => [q.key.split('@')[0], q]));
  const addedQuestions = nextCatalog.filter((q) => !prevById.has(q.key.split('@')[0])).map((q) => q.key);
  const removedQuestions = prevCatalog.filter((q) => !nextById.has(q.key.split('@')[0])).map((q) => q.key);
  const updatedQuestions = nextCatalog
    .filter((q) => {
      const old = prevById.get(q.key.split('@')[0]);
      return old && (old.key !== q.key || old.releaseHash !== q.releaseHash);
    })
    .map((q) => `${prevById.get(q.key.split('@')[0]).key} -> ${q.key}`);

  const nextOnlineSrc = renderOnlineFile(onlineSrc, indexUrl, indexSha256, pins);
  const mainSrc = fs.readFileSync(mainPath, 'utf8');
  if (!/const DEFAULT_INDEX='[^']+';/.test(mainSrc)) {
    throw new Error('Could not locate DEFAULT_INDEX in eval-lab/main.js');
  }
  const nextMainSrc = mainSrc.replace(
    /const DEFAULT_INDEX='[^']+';/,
    () => `const DEFAULT_INDEX='${indexUrl}';`,
  );

  fs.writeFileSync(onlinePath, nextOnlineSrc, 'utf8');
  fs.writeFileSync(mainPath, nextMainSrc, 'utf8');
  fs.writeFileSync(catalogPath, nextCatalogStr, 'utf8');

  if (fs.existsSync(readmeEnPath)) {
    fs.writeFileSync(
      readmeEnPath,
      updateReadme(fs.readFileSync(readmeEnPath, 'utf8'), previousTag, previousSha, targetTag, indexSha256, false),
      'utf8',
    );
  }
  if (fs.existsSync(readmeZhPath)) {
    fs.writeFileSync(
      readmeZhPath,
      updateReadme(fs.readFileSync(readmeZhPath, 'utf8'), previousTag, previousSha, targetTag, indexSha256, true),
      'utf8',
    );
  }
  if (fs.existsSync(previewPath)) {
    fs.writeFileSync(
      previewPath,
      updatePreviewFixture(fs.readFileSync(previewPath, 'utf8'), nextCatalog),
      'utf8',
    );
  }

  return {
    changed: true,
    previousTag,
    tag: targetTag,
    indexUrl,
    indexSha256,
    questionCount: nextCatalog.length,
    addedQuestions,
    removedQuestions,
    updatedQuestions,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  const summary = await syncEvalBank(opts);
  process.stdout.write(`${JSON.stringify(summary)}\n`);
}

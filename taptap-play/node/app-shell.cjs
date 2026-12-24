'use strict';

// Studio previews a game inside the App's own interface: the package that play.taptap.com builds from
// the App source on every release. Studio adds the device, the local platform services and its controls.
const fs = require('node:fs');
const path = require('node:path');

const PACKAGE_URL = process.env.TAPTAP_PLAY_APP_SHELL_URL || 'https://play.taptap.com/create/app-preview-v1.json';
const MARKER = '__STUDIO_CONFIG__';
const MAX_BYTES = 16 * 1024 * 1024;
const FRESH_MS = 5 * 60 * 1000;
const FIRST_WAIT_MS = 8000; // on a slow network the simplified interface opens and the download carries on

const inline = value => JSON.stringify(value).replace(/</g, '\\u003c');

// null when the package cannot simulate a device yet, or is not the package we expect.
function parsePackage(text) {
  try {
    const { version, workbench, feed } = JSON.parse(text);
    return version === 1 && workbench === 1 && typeof feed === 'string' && feed.split(MARKER).length === 2 && feed.includes('</body>') ? feed : null;
  } catch {
    return null;
  }
}

function createAppShell(cacheFile) {
  let feed = null, etag = '', checkedAt = 0, loading = null;
  try {
    const saved = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (saved.url === PACKAGE_URL) { feed = parsePackage(saved.body); if (feed) etag = String(saved.etag || ''); }
  } catch {}

  async function refresh() {
    const res = await fetch(PACKAGE_URL, { headers: feed && etag ? { 'If-None-Match': etag } : {}, redirect: 'error', signal: AbortSignal.timeout(60000) });
    if (res.status === 304) { checkedAt = Date.now(); return; }
    if (!res.ok || Number(res.headers.get('content-length')) > MAX_BYTES) throw new Error(`HTTP ${res.status}`);
    const body = await res.text();
    const next = body.length <= MAX_BYTES && parsePackage(body);
    if (!next) throw new Error('unsupported package');
    feed = next;
    etag = res.headers.get('etag') || '';
    checkedAt = Date.now();
    try {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      const tmp = `${cacheFile}.${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify({ url: PACKAGE_URL, etag, body }));
      fs.renameSync(tmp, cacheFile);
    } catch {}
  }

  return {
    // A saved copy shows at once and updates for the next reload. Only the first preview waits for the download.
    async load() {
      if (Date.now() - checkedAt > FRESH_MS) {
        loading ||= refresh().catch(err => process.stderr.write(`[taptap-play] app shell: ${err?.message || err}\n`)).finally(() => { loading = null; });
        if (!feed) await Promise.race([loading, new Promise(done => setTimeout(done, FIRST_WAIT_MS).unref())]);
      }
      return feed;
    },
  };
}

function renderAppFeed(feed, config, extra = '') {
  return feed.replace(MARKER, () => inline(config)).replace(/<\/body>/i, () => extra + '</body>');
}

// The interface runs from this one document. It may only show the game and local images, and calls no server.
function appFeedHeaders({ contentOrigin, studioOrigin }) {
  return {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': [
      "default-src 'none'", "script-src 'unsafe-inline' data:", "style-src 'unsafe-inline' data:", 'font-src data:',
      `img-src data: blob: ${contentOrigin}`, 'media-src data: blob:', `frame-src ${contentOrigin}`, "base-uri 'none'", "form-action 'none'",
      `frame-ancestors ${studioOrigin}`,
    ].join('; '),
  };
}

module.exports = { createAppShell, parsePackage, renderAppFeed, appFeedHeaders, PACKAGE_URL };

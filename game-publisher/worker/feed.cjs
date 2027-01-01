'use strict';
const path = require('node:path');
const { dataHome } = require('./tools.cjs');
const { createAppShell, renderAppFeed, appFeedHeaders } = require('./play/app-shell.cjs');
const { renderFeedHostHtml, renderFirstPartySdk } = require('./play/mock-sdk.cjs');
const policy = require('./play/policy.cjs');
const shell = createAppShell(path.join(dataHome(), 'app-preview-v1.json'));

function relay(frame, events, full) {
  const game = () => window.xdWorkbench?.frame() || document.getElementById('fr');
  function report(type, payload = {}) {
    parent.postMessage({ ...payload, __gamePublisher: 1, frame, type }, '*');
  }
  let current=null;
  function syncGame() {
    const next=game();
    if(next===current)return;
    current=next;
    report('switchFrame',{data:{}});
  }
  if(full){
    addEventListener('message',syncGame,true);
    const watch=new MutationObserver(syncGame);
    watch.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['class']});
    syncGame();
  }
  addEventListener('message', (e) => {
    if (e.source === parent && e.data?.__gamePublisher === 1 && e.data.type === 'capture') {
      game()?.contentWindow?.postMessage(e.data, '*');
    } else if (e.source && e.source === game()?.contentWindow && e.data?.__gamePublisher === 1 &&
      ['captured', 'tick', 'report', 'log', 'focus'].includes(e.data.type)) report(e.data.type, e.data);
  });
  if (events) new EventSource(events).addEventListener('change', () => report('refresh'));
  report('shell', { full });
}

function parse(files, key) {
  try { return JSON.parse(files.get(key).toString('utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}

async function feed(preview, url, key, files) {
  const q = url.searchParams;
  const frame = q.get('frame') || '';
  const device = q.get('preset')==='fit' ? {} : Object.hasOwn(policy.STUDIO_DEVICES, q.get('preset')) ? policy.STUDIO_DEVICES[q.get('preset')] : policy.STUDIO_DEVICES.iphone;
  const lang = q.get('lang') === 'en' ? 'en' : 'zh-CN';
  const sdk = q.get('sdk') === '1';
  const mode = sdk ? 'mock-sdk' : 'sandbox';
  const raw = parse(files, 'game.json') || {};
  const saveKey = key + '-' + mode + '-' + (q.has('wall') ? q.get('preset') : 'single');
  const title = /<title[^>]*>([^<]+)<\/title>/i.exec(files.get('index.html')?.toString('utf8'))?.[1];
  const game = { ...raw, id: raw.id || key, title: raw.title || title || '本地试玩', raw };
  const book = parse(files, 'achievements.json') || parse(files, 'dev/achievements.json') || raw.achievements || [];
  const items = book.achievements || book.items || book;
  const initialAchievements = Array.isArray(items) ? items.filter(Boolean).slice(0, 24).map((a, i) => ({
    ...a, id: String(a.id || a.key || i), key: String(a.key || a.metric || a.id || i),
    name: String(a.name || a.title || a.id || i), kind: a.kind || 'event', target: Number(a.target) || 1,
  })) : [];
  const guides = q.has('safe'), rail = !q.has('noRail');
  const base = preview.base(key, 'taptap');
  const entry = new URL(base + 'index.html');
  entry.searchParams.set('quiet', '1');
  entry.searchParams.set('play', mode);
  entry.searchParams.set('frame', frame);
  if (device.touch !== false) entry.searchParams.set('touch', '1');
  const events = q.has('quiet') ? '' : preview.origin + '/' + preview.token + '/events/' + key + '/taptap';
  const full = q.has('simple') ? null : await shell.load();
  const bridge = '<script>(' + relay + ')(' + JSON.stringify([frame, events, !!full]).slice(1,-1).replace(/</g, '\\u003c') + ')</script>';
  let local = '';
  if (!sdk) {
    const { devPlayHostScript, normalizeOpenPlay } = await import('./play/play-host.mjs');
    const { features } = normalizeOpenPlay(raw, Array.from(files, ([path, data]) => ({ path, bytes: data.length })));
    local = devPlayHostScript(features, saveKey, raw.inputs, raw.gamepadKeys);
  }
  const headers = appFeedHeaders({ contentOrigin: preview.origin, studioOrigin: preview.origin });
  headers['Content-Security-Policy'] = headers['Content-Security-Policy'].replace(/; frame-ancestors .+$/, '') +
    (events ? '; connect-src ' + events : '');
  const cover = raw.cover || 'cover.webp';
  const config = {
    entry: entry.href, meta: { ...raw, title: game.title }, lang, labels: {},
    ...(typeof cover === 'string' && files.has(cover) ? { cover: base + cover.split('/').map(encodeURIComponent).join('/') } : {}),
    workbench: { id: 'studio-' + saveKey, viewport: frame, device, lang, guides, rail, sameOrigin: sdk, saveMaxBytes: policy.SAVE_MAX_BYTES },
  };
  const body = full ? renderAppFeed(full, config, (sdk ? renderFirstPartySdk({ game, lang, initialAchievements }) : local) + bridge)
    : renderFeedHostHtml({ game, saveKey, entryUrl: entry.href, runtimeMode: mode, viewportId: frame, lang,
      showSafe: guides, showRail: rail, keepRail: !!raw.keepRail, initialAchievements }).replace(/<\/body>/i, () => local + bridge + '</body>');
  return { headers, body };
}
module.exports = { feed, policy };

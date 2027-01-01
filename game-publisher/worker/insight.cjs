'use strict';
const number = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const text = (v, max = 200) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max) : '');
const ratio = (a, b) => (number(a) !== null && b > 0 ? a / b : null);
const TOTALS = ['impressions', 'skips', 'took', 'takeovers', 'players', 'back', 'actors', 'rounds', 'effectivePlayers', 'deepPlayers', 'longPlayers', 'heavyPlayers',
  'sharers', 'shareInvites', 'shareSystem', 'shareCopies', 'shareOpened', 'sharePlayed', 'shareLong',
  'commentOpens', 'likeClicks', 'unlikeClicks', 'medianPlayerPlay', 'corePlayerPlay', 'medianVisitPlay', 'playSec', 'fails', 'preReadySkips', 'loadP50Ms', 'loadP90Ms', 'likes', 'bookmarks', 'comments', 'shareOpens', 'live'];

const listOf = x => Array.isArray(x) ? x.filter(v => v && typeof v === 'object') : [];
function trendSeries(overview) {
  const current = overview?.current;
  const hourly = Array.isArray(current?.hours);
  const rows = listOf(current?.hours ?? current?.points ?? current?.series ?? current);
  const day = Date.parse(overview?.today + 'T00:00:00Z');
  const rowsWithLabels = rows.map((r, index) => {
    const date = !hourly && Number.isFinite(day) ? new Date(day - (rows.length - index - 1) * 86400000).toISOString().slice(5, 10) : null;
    const label = r.day ?? r.date ?? r.hour ?? r.at ?? date ?? (hourly ? String(index).padStart(2, '0') + ':00' : index + 1);
    return { label: text(String(label), 24), impressions: number(r.impressions), players: number(r.players), takeovers: number(r.takeovers) };
  });
  return rowsWithLabels.some(r => r.impressions !== null || r.players !== null || r.takeovers !== null) ? rowsWithLabels.slice(-48) : null;
}

function breakdown(raw) {
  return Object.entries(raw || {}).filter(([, item]) => number(item?.impressions) !== null).slice(0, 16)
    .map(([name, v]) => ({ name: text(name, 40), views: v.impressions, take: ratio(v.took, v.impressions) }));
}

const totalsOf = (raw) => (raw ? Object.fromEntries(TOTALS.map((k) => [k, number(raw[k])])) : null);

function normalizeStats(json) {
  if (!json || (!Array.isArray(json.games) && !json.totals && !Array.isArray(json.comments) && json.metricsAvailable !== false)) return null;
  // Permission-denied sections must not contribute zeros or stale values.
  if (json.metricsAvailable === false) json = {
    days: json.days, games: [{ title: json.games?.[0]?.title }], metricsAvailable: false,
    comments: json.comments, commentsAvailable: json.commentsAvailable,
  };
  const game = json.games?.[0] || {};
  const totals = totalsOf({ ...json.totals, ...game });
  if (totals.playSec === null) totals.playSec = number(json.totals?.play);
  const overview = json.trends?.overview;
  const previous = overview?.previous?.sameTime || overview?.previous?.totals || null;
  const share = (x) => (x && number(x.samples) ? { samples: x.samples, slow: ratio(x.slow, x.samples), stall: ratio(x.stall, x.samples) } : null);
  const buckets = json.frames?.totals?.buckets;
  const replay = json.replays?.current?.replay;
  const first = json.replays?.firstPlay;
  const levels = listOf(json.levels?.rows ?? json.levels?.levels ?? json.levels?.items ?? json.levels);
  const live = Object.values(json.trends?.live || {}).filter(Number.isFinite);
  const places = game.byPlace || json.totals?.byPlace || {};
  return {
    days: json.days, title: text(game.title, 60), totals,
    current: totalsOf(overview?.current?.totals), previous: totalsOf(previous),
    online: live.length ? live.reduce((a, n) => a + n, 0) : totals.live,
    series: trendSeries(overview),
    reference: Object.fromEntries(['take', 'play', 'back'].filter((k) => json.reference?.[k]).map((k) => [k, { good: number(json.reference[k].good), top: number(json.reference[k].top) }])),
    sources: breakdown(json.bySrc).sort((a, b) => b.views - a.views).slice(0, 8),
    positions: breakdown(json.byPos),
    places: breakdown(places).map(p => ({ ...p, players: number(places[p.name]?.players), play: number(places[p.name]?.medianPlayerPlay) })),
    search: { clicks: number(json.search?.totals?.clicked), people: number(json.search?.totals?.uniqueActors) },
    languages: listOf(json.byLang).map((l) => ({ name: text(l.lang, 20), players: number(l.players), views: number(l.impressions) })).slice(0, 8),
    missingLanguages: json.languageCoverage?.complete === false || !Array.isArray(json.languageCoverage?.missing) ? [] : json.languageCoverage.missing.slice(0, 14).map((v) => text(v, 20)),
    platforms: ['mobile', 'desktop'].filter((k) => game.byPlatform?.[k]?.impressions).map((k) => {
      const p = game.byPlatform[k];
      return { id: k, views: p.impressions, take: ratio(p.took, p.impressions), play: number(p.medianPlayerPlay), load: p.rates?.avgLoadMs ?? ratio(p.loadSum, p.loadN), fail: ratio(p.fails, p.impressions) };
    }),
    retention: {
      repeat: ratio(replay?.repeatPairs, replay?.pairs), repeatBase: number(replay?.pairs),
      d1: ratio(first?.d1?.current?.returned, first?.d1?.current?.base), d1Base: number(first?.d1?.current?.base),
      week: ratio(first?.week?.current?.returned, first?.week?.current?.base), weekBase: number(first?.week?.current?.base),
    },
    frames: json.frames?.totals?.samples ? { samples: json.frames.totals.samples, buckets: ['lt20', 'lt28', 'lt45', 'lt55', 'full'].map((k) => buckets?.[k] || 0) } : null,
    smoothness: { early: share(json.smoothness?.play), late: share(json.smoothness?.late), devices: [...listOf(json.smoothness?.systems), ...listOf(json.smoothness?.models)].map((x) => ({ name: text(x.name || x.os, 40), ...share(x) })).filter((x) => x.samples).slice(0, 8) },
    diagnostics: listOf(json.diagnostics).slice(0, 8).map((d) => ({ count: d.n, kind: text(d.data?.kind, 20), error: text(d.data?.error, 200), file: text(d.data?.file, 80), line: number(d.data?.line), stage: text(d.data?.stage, 30) })),
    levels: levels.filter((l) => number(l.entrants) && number(l.level) !== null).slice(0, 40).map((l) => ({ level: number(l.level), entrants: l.entrants, clear: ratio(l.clears, l.entrants), first: ratio(l.firsts, l.entrants), seconds: number(l.p50) === null ? null : l.p50 / 1000 })),
    comments: (json.commentsAvailable === false ? [] : listOf(json.comments)).slice(0, 20).map((c) => ({ id: text(String(c.id), 30), body: text(c.body, 400), at: text(c.createdAt, 40), name: text(c.nickname, 30), likes: number(c.likes), replies: number(c.replies) })),
    commentsAvailable: json.commentsAvailable !== false, metricsAvailable: json.metricsAvailable !== false,
  };
}

function normalizeToyStats(json, days) {
  const body = json?.data && typeof json.data === 'object' && !Array.isArray(json.data) ? json.data : json;
  const list = [body?.list, body?.items, body?.stats, json?.data].find(Array.isArray);
  if (!list) return null;
  const rows = list.filter((r) => r && (number(r.pv) !== null || number(r.uv) !== null)).map((r) => ({ label: text(String(r.date ?? ''), 24), views: number(r.pv), visitors: number(r.uv), returned: number(r.uv_retained_1d) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  if (list.length && !rows.length) return null;
  const visits = rows.filter(r => r.views !== null);
  const visitors = rows.filter(r => r.visitors !== null);
  const settled = rows.filter((r) => r.returned !== null && r.visitors > 0);
  const sum = (items, key) => items.reduce((a, r) => a + (r[key] || 0), 0);
  const dyn = body.dyn_stat;
  return {
    kind: 'bilibili', days, rows, views: visits.length ? sum(visits, 'views') : null,
    dailyVisitors: visitors.length ? sum(visitors, 'visitors') / visitors.length : null,
    nextDay: settled.length ? sum(settled, 'returned') / sum(settled, 'visitors') : null, nextDayDays: settled.length,
    social: dyn ? { likes: number(dyn.like), favorites: number(dyn.favorite), comments: number(dyn.comment), shares: number(dyn.share) } : null,
  };
}

function sampleToyStats(days) {
  const list = Array.from({ length: days }, (_, i) => {
    const uv = Math.round(820 + 240 * Math.sin(i / 1.6) + i * 9);
    const day = { date: `第 ${String(i + 1).padStart(2, '0')} 天`, pv: Math.round(uv * 1.7), uv };
    return i < days - 2 ? { ...day, uv_retained_1d: Math.round(uv * 0.11) } : day;
  });
  return { ...normalizeToyStats({ list, dyn_stat: { like: 1260, favorite: 418, comment: 96, share: 204 } }, days), demo: true };
}

function sampleStats(days) {
  const scale = days === 1 ? 0.13 : days === 30 ? 3.9 : 1;
  const n = (v) => Math.round(v * scale);
  const shape = [0.72, 0.8, 0.77, 0.92, 1.08, 1.32, 1.39];
  const count = days === 1 ? 24 : days;
  const row = (label, k) => ({ label, impressions: Math.round((12480 * scale * k) / count), players: Math.round((3904 * scale * k) / count), takeovers: Math.round((4742 * scale * k) / count) });
  const totals = { impressions: n(12480), skips: n(5242), took: n(4368), takeovers: n(4742), players: n(3904), back: n(811), actors: n(9210), rounds: n(11020), effectivePlayers: n(3318), deepPlayers: n(2566), longPlayers: n(1170), heavyPlayers: n(214), medianPlayerPlay: 74, corePlayerPlay: 612, medianVisitPlay: 51, playSec: n(498000), fails: n(86), preReadySkips: n(702), loadP50Ms: 1180, loadP90Ms: 3460, likes: n(638), bookmarks: n(292), comments: n(47), shareOpens: n(96), live: 17 };
  return {
    demo: true, days, title: '接星星', totals, current: totals, online: 17,
    previous: Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, Math.round(v * 0.86)])),
    series: Array.from({ length: count }, (_, i) => row(days === 1 ? `${i} 时` : `第 ${i + 1} 天`, days === 1 ? 0.4 + 1.2 * Math.max(0, Math.sin(((i - 5) / 19) * Math.PI)) : shape[i % 7])),
    reference: { take: { good: 32, top: 41 }, play: { good: 90, top: 180 }, back: { good: 11, top: 18 } },
    sources: [['推荐', 7820, 0.36], ['发现', 2140, 0.31], ['分享链接', 1290, 0.52], ['搜索', 780, 0.44], ['创作者主页', 450, 0.39]].map(([name, v, take]) => ({ name, views: n(v), take })),
    languages: [['zh-CN', 2910, 9030], ['en', 512, 1810], ['ja', 268, 920], ['zh-TW', 214, 720]].map(([name, p, v]) => ({ name, players: n(p), views: n(v) })),
    missingLanguages: ['ko', 'th', 'id'],
    platforms: [{ id: 'mobile', views: n(10360), take: 0.36, play: 71, load: 1390, fail: 0.008 }, { id: 'desktop', views: n(2120), take: 0.3, play: 96, load: 820, fail: 0.002 }],
    retention: { repeat: 0.27, repeatBase: n(3904), d1: 0.12, d1Base: n(2480), week: 0.21, weekBase: n(1960) },
    frames: { samples: n(6120), buckets: [n(118), n(214), n(690), n(1108), n(3990)] },
    smoothness: { early: { samples: n(4980), slow: 0.051, stall: 0.012 }, late: { samples: n(420), slow: 0.094, stall: 0.031 }, devices: [{ name: 'Android 12', samples: n(610), slow: 0.112, stall: 0.03 }, { name: 'iOS 26', samples: n(1920), slow: 0.018, stall: 0.004 }] },
    diagnostics: [{ count: n(38), kind: 'error', error: "Cannot read properties of undefined (reading 'x')", file: 'game.js', line: 52, stage: 'play' }],
    levels: [],
    comments: [
      { id: '1', body: '手感不错，但是右上角的重来按钮老是误触。', at: '', name: '示例玩家甲', likes: 12, replies: 0 },
      { id: '2', body: '希望能有难一点的模式，玩到 40 分以后有点重复。', at: '', name: '示例玩家乙', likes: 8, replies: 1 },
    ],
    commentsAvailable: true, metricsAvailable: true,
  };
}

function normalizeQuality(report, urlFor) {
  const shots = [];
  const add = (file, label) => { if (typeof file === 'string' && /^[\w@.-]+\.jpe?g$/i.test(file) && !shots.some((s) => s.file === file)) shots.push({ file, label, url: urlFor(file) }); };
  for (const size of report.sizes || []) for (const shot of size.shots || []) add(shot.file, `${size.width || ''}×${size.height || ''}`);
  for (const shot of report.demoCheck?.shots || []) add(shot.file, '演示与接手');
  for (const l of report.review?.languages || []) add(l.shot?.file, l.lang || '语言');
  return {
    at: report.generatedAt, browser: Boolean(report.browser?.used), reason: text(report.browser?.reason, 300),
    counts: { fix: 0, consider: 0, note: 0, ...Object.fromEntries(['fix', 'consider', 'note'].map((k) => [k, (report.observations || []).filter((o) => o.level === k).length])) },
    sendBack: report.review ? (report.observations || []).filter((o) => o.gate === 'recommend').length : null,
    items: (report.observations || []).slice(0, 40).map((o) => ({ level: o.level, title: text(o.title || o.id, 160), finding: text(o.finding, 400), suggestion: text(o.suggestion, 400), gate: o.gate === 'recommend' })),
    demo: (report.demoCheck?.items || []).map((i) => ({ title: text(i.title || i.id, 100), status: i.status, ms: number(i.measuredMs), target: number(i.targetMs) })),
    shots: shots.slice(0, 24),
  };
}

module.exports = { normalizeToyStats, sampleToyStats, normalizeStats, sampleStats, normalizeQuality };

'use strict';

// Creator dashboards export different columns. Only keep recognized daily
// counters for a single work. Never retain arbitrary cells or evaluate formulas.
const { UserError } = require('./files.cjs');
const fail = (message) => { throw new UserError(message, 'BAD_REPORT'); };
const headers = {
  date: ['日期', '时间', '统计日期', '数据日期', 'date', 'day'],
  work: ['作品id', '笔记id', '小工具id', '小站id', '视频id', 'workid', 'itemid', 'noteid', 'gameid', 'appid'],
  title: ['作品标题', '笔记标题', '视频标题', '作品名称', 'title'],
  impressions: ['曝光', '曝光量', '曝光次数', '展示量', '展示次数', 'impressions'],
  views: ['浏览', '阅读', '浏览量', '阅读量', '浏览次数', '观看量', '观看次数', '访问次数', '访问量', 'pv', 'views'],
  plays: ['播放', '播放量', '播放次数', 'plays'],
  gamePlays: ['游玩次数', '开玩次数', '游戏次数', '使用次数', 'browserplays', 'gameplays'],
  downloads: ['下载', '下载量', '下载次数', 'downloads'],
  purchases: ['购买', '购买量', '购买次数', 'purchases', 'sales'],
  payments: ['付款次数', 'payments'],
  visitors: ['访客', '访客数', '访问人数', '播放人数', '浏览人数', '阅读人数', '观看人数', 'uv', 'visitors'],
  players: ['玩家', '游玩人数', '开玩人数', '玩家人数', '玩家数', '使用人数', '使用人数(去重)', '使用人数（去重）', 'players'],
  cumulativeUsers: ['累计使用人数'],
  nextDayRetention: ['次日留存率', '次日留存'],
  clicks: ['点击量', '点击次数', '点击数', 'clicks'],
  likes: ['获赞', '点赞', '点赞量', '点赞数', '点赞次数', '赞', 'likes'],
  comments: ['评论', '评论量', '评论数', '评论次数', 'comments'],
  favorites: ['收藏', '收藏量', '收藏数', '收藏次数', 'favorites', 'bookmarks'],
  shares: ['转发', '转发量', '转发数', '分享', '分享量', '分享数', '分享次数', 'shares'],
  follows: ['涨粉量', '涨粉', '新增粉丝', '新增粉丝数', '新增关注', 'follows'],
};
const names = new Map(Object.entries(headers).flatMap(([key, aliases]) => aliases.map(name => [name, key])));
const dimensions = new Set(['date', 'work', 'title']);
const day = 86_400_000;

function cells(line, delimiter) {
  const row = [];
  let s = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') { s += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && ch === delimiter) { row.push(s.trim()); s = ''; }
    else s += ch;
  }
  if (quoted) fail('请检查报表中的引号和换行。');
  return [...row, s.trim()];
}

function parseDay(value) {
  const m = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(value);
  if (!m) fail('请使用年、月、日完整的日期，例如 2026-12-01。');
  const iso = [m[1], m[2].padStart(2, '0'), m[3].padStart(2, '0')].join('-');
  const time = Date.parse(iso + 'T00:00:00Z');
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== iso) fail('报表中有无效日期。');
  return iso;
}

function metricValue(key, s) {
  if (/^(?:[-—–]+|n\/a|暂无|未结算)?$/i.test(s)) return null;
  if (key === 'nextDayRetention') {
    if (!/^\d{1,3}(?:\.\d+)?\s*%$/.test(s) || Number.parseFloat(s) > 100) fail('次日留存率需要使用 0% 到 100% 之间的百分比。');
    return Number.parseFloat(s) / 100;
  }
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(s)) fail('统计列需要非负整数，缺失项请留空。');
  const n = Number(s.replaceAll(',', ''));
  if (!Number.isSafeInteger(n)) fail('统计值超出可读取的范围。');
  return n;
}

function parseReport(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 512 * 1024) fail('请使用不超过 512 KB 的 CSV 或 TSV 报表。');
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n?|\n/).filter(line => line.trim());
  if (lines.length < 2 || lines.length > 3661) fail('请提供表头和 1 到 3660 行每日明细。');
  const delim = lines[0].includes('\t') ? '\t' : ',';
  const cols = cells(lines.shift(), delim).map(s => names.get(s.toLowerCase().replace(/[\s_]/g, '').replace(/[（(](?:次|人|个)[）)]$/, '')));
  const known = cols.filter(Boolean);
  if (!known.includes('date') || !known.some(k => !dimensions.has(k))) fail('报表需要日期和至少一列支持的指标。');
  if (known.length !== new Set(known).size) fail('报表有重复指标，请每个指标保留一列。');
  const dates = new Set(), works = new Set();
  const rows = lines.map(line => {
    const values = cells(line, delim);
    if (values.length !== cols.length) fail('请检查报表列数，带千分位的数字需要用双引号括起来。');
    const id = values[cols.indexOf('work')] || values[cols.indexOf('title')];
    if (id) works.add(id);
    if (works.size > 1) fail('请先筛选一款作品，再导入每日明细。');
    const date = parseDay(values[cols.indexOf('date')]);
    if (dates.has(date)) fail('日期重复，请按单款作品每天一行导入。');
    dates.add(date);
    const row = { date };
    cols.forEach((key, i) => { if (key && !dimensions.has(key)) row[key] = metricValue(key, values[i]); });
    return row;
  }).sort((a, b) => a.date.localeCompare(b.date));
  if (!rows.some(row => Object.values(row).some(Number.isFinite))) fail('报表没有可用的统计值。');
  return rows;
}

function reportData(rows, platform, days) {
  const end = rows.at(-1).date;
  const start = new Date(Date.parse(end) - (days - 1) * day).toISOString().slice(0, 10);
  const selected = rows.filter(r => r.date >= start);
  const metrics = [];
  for (const key of Object.keys(headers)) {
    if (dimensions.has(key) || !(key in selected[0])) continue;
    const values = selected.map(row => row[key]).filter(Number.isFinite);
    if (key === 'cumulativeUsers' || key === 'nextDayRetention') {
      metrics.push({ key, aggregation: key === 'cumulativeUsers' ? 'latest' : 'dailyOnly', samples: values.length,
        value: key === 'cumulativeUsers' ? values.at(-1) ?? null : null });
      continue;
    }
    const sum = values.reduce((s, n) => s + n, 0);
    if (!Number.isSafeInteger(sum)) fail('统计值超出可读取的范围。');
    const daily = key === 'visitors' || key === 'players';
    metrics.push({ key, aggregation: daily ? 'dailyMean' : 'sum', samples: values.length,
      value: !values.length ? null : daily ? sum / values.length : sum });
  }
  return { kind: 'report', source: 'import', platform, days, start, end, metrics, rows: selected };
}

module.exports = { parseReport, reportData };

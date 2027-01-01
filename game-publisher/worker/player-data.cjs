'use strict';

const path = require('node:path');
const { UserError } = require('./files.cjs');
const { readConfig } = require('./variants.cjs');
const T = require('./tools.cjs');
const { normalizeStats, normalizeToyStats, sampleStats, sampleToyStats } = require('./insight.cjs');
const { parseReport, reportData } = require('./player-report.cjs');

const MAX_AGE = 180_000;
const reportPlatforms = new Set(['xiaohongshu', 'douyin']);
const validId = s => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(s);
const info = (state, message, extra = {}) => ({ state, message, ...extra });

function repositoryWork(service, game) {
  // Local project metadata is only a lookup hint, never a publishing binding.
  const bytes = service.previewOriginal(game).get('game.json');
  if (!bytes || bytes.length > 512 * 1024) return null;
  try {
    const meta = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
    const inRepo = path.basename(path.dirname(game.root)) === 'games' && path.basename(game.root) === meta.id;
    return validId(meta.id) && (inRepo || meta.firstParty === true) ? meta.id : null;
  } catch { return null; }
}

function itchQuery(service, game, workId, listWorks) {
  if (listWorks) return { state: 'itch-query', listWorks: true };
  const last = !workId && game && service.attempts(game, 'itch').findLast(a => a.step === 'itchPush' && a.state === 'done');
  const raw = workId || last?.dest?.project || last?.receipt?.workId;
  if (!raw) return info('unpublished', '请输入 itch.io 作品网址或从账号中选择作品。');
  const target = /^\d{1,16}$/.test(raw) ? raw : require('./itch-session.cjs').target({ project: raw }).project;
  return { state: 'itch-query', target };
}

function failure(service, platform, result) {
  const reason = result.json?.error?.code || result.json?.error || result.json?.code;
  const message = T.messageOf(result);
  if (platform === 'bilibili' && (reason === 'TOY_AUTH_DENIED' || /TOY_AUTH_DENIED|白名单|未开通/.test(message))) {
    return info('blocked', '当前账号未开通 B 站 Toy 查询权限。', { consoleUrl: service.platform(platform).consoleUrl });
  }
  if (['login_required', 'authorization_pending', 'token_invalid'].includes(reason) ||
      service.platform(platform).loginPattern?.test(message)) {
    service.statuses.delete(service.statusKey(platform));
    return info('login', '登录已失效，请重新登录后查询。');
  }
  if (reason === 'no_game' || reason === 'forbidden' || reason === 'token_scope_required' || reason === 'work_lookup_unavailable') {
    return info('unavailable', '当前账号找不到此作品或没有查看权限，请核对作品编号和账号。');
  }
  if (reason === 'ambiguous_game') return info('unavailable', '存在同名作品，请使用作品编号。');
  return info('error', message || '没有取到数据，请稍后再试。');
}

async function works(service, platform, tool, page) {
  const toy = platform === 'bilibili';
  const args = toy ? ['mylist', '--page', String(page), '--size', '20', '--json'] : ['list', '--all', '--json'];
  const r = await T.run(tool, args, { timeoutMs: 60_000 });
  if (r.code !== 0 || r.json?.ok === false || r.json?.error) return failure(service, platform, r);
  const body = r.json?.data ?? r.json;
  const list = toy ? (Array.isArray(body) ? body : body?.items ?? body?.list ?? body?.toys) : body?.games;
  if (!Array.isArray(list)) return info('error', '无法读取作品列表，请直接输入编号。');
  const start = toy ? 0 : (page - 1) * 20;
  const items = list.slice(start, start + 20).map(item => ({
    id: String(item?.id ?? item?.toy_id ?? item?.toyId ?? ''),
    title: String(item?.title || item?.name || '').slice(0, 80),
  })).filter(w => validId(w.id));
  const more = toy ? (Number.isFinite(body?.total) ? page * 20 < body.total : list.length === 20) : list.length > start + 20;
  return { state: 'works', items, page, more };
}

class PlayerData {
  constructor(service) {
    this.service = service;
    this.reports = new Map();
  }

  report(session, { platform, gameKey, report, clear }) {
    if (!reportPlatforms.has(platform) || !gameKey) throw new UserError('请选择报表对应的作品和平台。');
    const game = this.service.requireGame(session, gameKey);
    const key = JSON.stringify([session, game.key, platform]);
    if (clear === true) this.reports.delete(key);
    else {
      const rows = parseReport(report);
      this.reports.delete(key);
      this.reports.set(key, rows);
      if (this.reports.size > 24) this.reports.delete(this.reports.keys().next().value);
    }
    return { ok: true };
  }

  async read(session, { platform = 'taptap', days = 7, demo = false, refresh = false, gameKey, workId, listWorks = false, page = 1, report } = {}) {
    const s = this.service;
    const toy = platform === 'bilibili';
    if (!['bilibili', 'taptap', 'itch'].includes(platform) && !reportPlatforms.has(platform)) throw new UserError('不支持这个数据来源。', 'NO_DATA');
    if (![1, 7, 30].includes(days) && !(toy && days === 90)) throw new UserError('请检查统计天数。');
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000) throw new UserError('请检查页码。');
    if (workId != null && (typeof workId !== 'string' || !workId.trim() || workId.length > 200)) throw new UserError('请检查作品编号。');
    const explicit = workId?.trim();
    const needsGame = gameKey || !(explicit || listWorks || report !== undefined);
    const game = needsGame ? s.requireGame(session, gameKey) : null;
    if (reportPlatforms.has(platform)) {
      if (explicit || listWorks || demo) throw new UserError('此平台请导入单款作品的每日明细。');
      const rows = report !== undefined ? parseReport(report) : this.reports.get(JSON.stringify([session, game.key, platform]));
      if (rows) return { state: 'ready', data: reportData(rows, platform, days) };
      return info('external', '当前没有可用的玩家统计接口，可在数据页导入单款作品的每日 CSV 或 TSV。', {
        platform, consoleUrl: s.platform(platform).consoleUrl, supportsImport: true,
      });
    }
    if (report !== undefined) throw new UserError('此平台支持直接查询，无需导入报表。');
    if (platform === 'itch') return { ...itchQuery(s, game, explicit, listWorks), page };
    if (demo) return { state: 'ready', data: toy ? sampleToyStats(days) : sampleStats(days) };
    const status = await s.status(platform, refresh);
    if (!status.installed) return { state: 'install' };
    if (status.blocked) return info('blocked', status.blocked.text, { consoleUrl: s.platform(platform).consoleUrl });
    if (status.loggedIn === false) return { state: 'login' };
    if (status.loggedIn !== true) return info('error', status.detail || '暂时查不到登录状态。');
    if (listWorks) return works(s, platform, status.tool, page);
    const bound = !explicit && (toy ? readConfig(game).platforms?.bilibili?.workId : s.workState(game)?.id);
    const id = String(explicit || bound || (!toy && repositoryWork(s, game)) || '');
    if (!id) return { state: 'unpublished' };
    if (!validId(id)) throw new UserError('请使用有效的作品编号。');
    const source = explicit ? 'selected' : bound ? 'binding' : 'repository';
    const account = status.accountId ?? status.account;
    const key = JSON.stringify([session, platform, account, id, days, source]);
    const hit = s.stats.get(key);
    if (account && !refresh && hit && hit.status === status && s.now() - hit.at < MAX_AGE) return hit.value;
    const args = toy ? ['stats', id] : ['stats', '--game', id];
    args.push('--days', String(days), ...(toy ? [] : ['--all']), '--json');
    const result = await T.run(status.tool, args, { timeoutMs: 90_000 });
    const raw = result.json;
    if (result.code !== 0 || !raw || raw.ok === false || raw.error) return { ...failure(s, platform, result), workId: id, source };
    const toyWork = raw.data?.toy_id ?? raw.toy_id ?? raw.data?.toyId ?? raw.toyId;
    const wrongPlayWork = (raw.game && raw.game !== id) || raw.games?.length > 1 ||
      (raw.games?.[0]?.id && raw.games[0].id !== id);
    if (toy ? toyWork != null && String(toyWork) !== id : wrongPlayWork) {
      return info('error', '返回的作品编号与查询不符，请重新选择作品。');
    }
    const data = toy ? normalizeToyStats(raw, days) : normalizeStats(raw);
    if (!data) return info('error', '平台返回的数据格式和预期不同，暂时无法显示。');
    const value = { state: 'ready', data: { ...data, days, platform, workId: id, source, at: new Date(s.now()).toISOString() } };
    if (account) {
      if (s.stats.size >= 64) s.stats.delete(s.stats.keys().next().value);
      s.stats.set(key, { at: s.now(), value, status, platform });
    }
    return value;
  }
}

module.exports = { PlayerData };

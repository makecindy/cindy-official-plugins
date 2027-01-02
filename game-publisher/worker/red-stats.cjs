'use strict';
const { UserError } = require('./files.cjs');
const { parseReport, reportData } = require('./player-report.cjs');

const url = 'https://creator.xiaohongshu.com/new/red-app';
const isAppId = id => typeof id === 'string' && /^[0-9a-f]{24}$/i.test(id);
const columns = ['日期', '次日留存率', '使用次数', '使用人数', '累计使用人数'];

async function readCreatorPage(stage, appId, days, columns) {
  if (location.origin !== 'https://creator.xiaohongshu.com' || location.pathname.replace(/\/$/, '') !== '/new/red-app') {
    return { state: 'login' };
  }
  const app = card => ({
    id: card.querySelector('.app-card__app-id-value')?.textContent.trim(),
    title: card.querySelector('.app-card__name-container')?.textContent.trim().slice(0, 80),
  });
  const detail = () => document.querySelector('.dashboard-detail');
  const wait = async read => {
    for (let i = 0; i < 48; i++) {
      const found = read();
      if (found) return found;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    return null;
  };
  const home = () => document.querySelector('.app-home');
  if (await wait(home) === null) {
    return { state: document.querySelector('input[type=password]') || /扫码登录|手机号登录/.test(document.body.innerText) ? 'login' : 'unavailable' };
  }
  await wait(() => home()?.querySelector('.app-card, .d-empty, .app-home__empty'));
  const cards = [...home().querySelectorAll('.app-card')];
  const statsButton = card => card.querySelector('button.app-card__meta-link[aria-label$="的详细数据"]');
  if (stage === 'list') return { state: 'works', items: cards.filter(statsButton).slice(0, 200).map(app) };
  const card = cards.find(card => app(card).id === appId);
  const button = card && statsButton(card);
  if (!button) return { state: 'missing' };
  button.click();

  const projectTable = () => {
    const view = detail();
    if (!view || app(view).id !== appId) return null;
    const container = view.querySelector('.dashboard-table');
    return container?.querySelector('.d-table-loading') ? null : container?.querySelector('table');
  };
  let table = await wait(projectTable);
  if (!table) return { state: 'unavailable' };
  if (days === 30) {
    const range = [...detail().querySelectorAll('.dashboard-range button')].find(b => b.textContent.trim() === '近30日');
    if (!range) return { state: 'unavailable' };
    if (!range.classList.contains('selected')) {
      const container = table.closest('.table-section');
      if (!container) return { state: 'unavailable' };
      let changed = false;
      const observer = new MutationObserver(() => { changed = true; });
      observer.observe(container, { childList: true, subtree: true });
      try {
        range.click();
        table = await wait(() => (
          changed && range.classList.contains('selected') && projectTable()?.tBodies.length ? projectTable() : null
        ));
      } finally {
        observer.disconnect();
      }
      if (!table) return { state: 'unavailable' };
    }
  }
  const heading = [...table.querySelectorAll('th')].map(cell => cell.textContent.trim());
  const indices = columns.map(name => heading.indexOf(name));
  if (indices[0] < 0 || indices.slice(1).every(index => index < 0) || new Set(heading).size !== heading.length) return { state: 'unavailable' };
  const rows = [...table.tBodies[0]?.rows ?? []]
    .filter(row => row.cells.length === heading.length)
    .map(row => indices.map(index => row.cells[index]?.textContent.trim() ?? ''));
  return { state: 'ready', id: app(detail()).id, title: app(detail()).title, rows };
}

function redStatsQuery({ workId, listWorks, days = 7, page = 1 }) {
  if (![1, 7, 30].includes(days) || page !== 1) throw new UserError('请选择小红书支持的统计周期和页码。');
  if (!listWorks && !isAppId(workId)) throw new UserError('请输入有效的小红书 AppID。');
  return { url, expression: `(${readCreatorPage})(${JSON.stringify(listWorks ? 'list' : 'stats')}, ${JSON.stringify(listWorks ? null : workId.toLowerCase())}, ${days}, ${JSON.stringify(columns)})` };
}

function redStatsResult({ result, days = 7, workId, listWorks }) {
  if (listWorks && result?.state === 'works' && Array.isArray(result.items)) {
    return { state: 'works', items: result.items.slice(0, 200).filter(item => isAppId(item?.id)).map(item => ({
      id: item.id, title: typeof item.title === 'string' ? item.title.slice(0, 80) : item.id,
    })), page: 1, more: false };
  }
  if (result?.state === 'login') return { state: 'external', message: '请在 Cindy 当前连接的浏览器登录小红书创作服务平台，再重试。', consoleUrl: url };
  if (result?.state === 'missing') return { state: 'unavailable', message: '当前账号找不到这个小工具的核心数据。', consoleUrl: url };
  const unavailable = { state: 'unavailable', message: '小红书后台没有返回可读取的每日明细。', consoleUrl: url };
  if (!isAppId(workId) || result?.state !== 'ready' || result.id !== workId.toLowerCase() || !Array.isArray(result.rows) ||
      result.rows.length === 0 || result.rows.length > 30 ||
      !result.rows.every(row => Array.isArray(row) && row.length === columns.length && row.every(cell => typeof cell === 'string' && cell.length <= 64 && !/[\r\n]/.test(cell)))) {
    return unavailable;
  }
  let rows;
  try {
    const csv = [columns, ...result.rows].map(row => row.map(cell => '"' + cell.replaceAll('"', '""') + '"').join(',')).join('\n');
    rows = parseReport(csv);
  } catch (error) {
    if (error.code !== 'BAD_REPORT') throw error;
    return unavailable;
  }
  return { state: 'ready', data: {
    ...reportData(rows, 'xiaohongshu', days), source: 'creator', workId: result.id,
    title: typeof result.title === 'string' ? result.title.slice(0, 80) : result.id, at: new Date().toISOString(),
  } };
}

module.exports = { redStatsQuery, redStatsResult };

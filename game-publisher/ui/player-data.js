'use strict';

// A selected work is a query override, never an upload destination.
const dataTargets = new Map();
let dataSequence = 0;
const usesReport = source => source === 'xiaohongshu' || source === 'douyin' || source === 'itch';
const rangeFor = source => view.days === 90 && source !== 'bilibili' ? 30 : view.days;
const scopeFor = source => JSON.stringify([state.game.key, source]);
function loadInsight(refresh = false) {
  const source = dataSource(), platform = platformOf(source);
  const workId = view.tab === 'data' ? dataTargets.get(scopeFor(source)) : undefined;
  const days = rangeFor(source);
  const key = JSON.stringify([state.game.key, source, platform.workId, platform.account, workId, days]);
  if (!refresh && insightKey === key) return;
  const request = ++dataSequence;
  insightKey = key;
  insight = { state: 'loading' };
  const creator = source === 'xiaohongshu' && Boolean(workId);
  call('data', { gameKey: state.game.key, platform: source, days, workId, refresh, ...(creator ? { creator } : {}) }, { timeout: 130_000 })
    .catch(error => ({ state: 'error', message: error.message }))
    .then(value => {
      if (request !== dataSequence || insightKey !== key) return;
      insight = value?.data?.demo === true ? { state: 'error', message: '没有取到数据，请稍后再试。' } : value;
      render();
    });
}

function dataDialog(title) {
  const close = button('关闭', () => dialog.close());
  const dialog = el('dialog', { class: 'data-dialog', 'aria-label': title }, heading(title, close));
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  $('work').append(dialog);
  return dialog;
}

function chooseDataWork(source) {
  const gameKey = state.game.key, key = scopeFor(source);
  const creator = source === 'xiaohongshu';
  const dialog = dataDialog('选择线上作品');
  const apply = id => {
    if (state.game?.key !== gameKey || dataSource() !== source) return dialog.close();
    if (id) dataTargets.set(key, id);
    else dataTargets.delete(key);
    dialog.close();
    loadInsight(true);
    render(true);
  };
  const hint = '作品编号';
  const field = el('input', { placeholder: hint, 'aria-label': hint, maxlength: 200, autocomplete: 'off' });
  const query = () => { if (field.value.trim()) apply(field.value.trim()); else field.focus(); };
  field.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) query(); };
  const results = el('div', { class: 'data-works', 'aria-live': 'polite' });
  async function show(page) {
    results.replaceChildren(el('p', { class: 'soft' }, '正在读取作品…'));
    try {
      const r = await call('data', { platform: source, gameKey, listWorks: true, page, refresh: true, ...(creator ? { creator } : {}) }, { timeout: 130_000 });
      if (!dialog.open) return;
      if (r.state !== 'works') {
        results.replaceChildren(el('p', { class: 'soft' }, r.message || (r.state === 'login' ? '请先登录。' : '暂时无法读取作品列表。')),
          creator ? el('a', { class: 'button', href: 'https://creator.xiaohongshu.com/new/red-app', rel: 'noopener noreferrer' }, '打开创作后台 ↗') : '');
        return;
      }
      const entries = r.items.map(item => el('button', { class: 'data-entry', onclick: () => apply(item.id) },
        el('b', {}, item.title || item.id), el('small', {}, item.project || item.id)));
      if (!entries.length) entries.push(el('p', { class: 'soft' }, '没有可选作品，可直接输入编号。'));
      results.replaceChildren(...entries, el('div', { class: 'actions' },
        page > 1 ? button('上一页', () => show(page - 1)) : '',
        r.more ? button('下一页', () => show(page + 1)) : ''));
    } catch (e) { results.textContent = e.message; }
  }
  dialog.append(el('p', { class: 'soft' }, '仅查看数据，不会更改发布目标。'),
    el('div', { class: 'data-line' }, field, button('查询', query, { kind: 'primary' })),
    creator ? el('small', {}, '使用 Cindy 当前连接的浏览器读取你已登录的小红书创作后台。') : '',
    source === 'taptap' ? el('small', {}, '列表显示开放作品，第一方游戏可直接输入编号。') : '',
    results);
  if (dataTargets.has(key)) dialog.append(button('返回当前项目', () => apply(null), { kind: 'link' }));
  dialog.showModal();
  show(1);
}

function readItchDailyHtml(html) {
  const template = document.createElement('template');
  template.innerHTML = html;
  const title = template.content.querySelector('title')?.textContent.trim().match(/^(.+) analytics - itch\.io$/i)?.[1];
  if (!title) throw new Error('请选择 itch.io 单款作品的 Analytics 页面。');
  const frequency = template.content.querySelector('select[name=group_by]');
  if (frequency && frequency.value !== 'daily') throw new Error('itch.io 页面没有精确日数据。请选择 Daily 和较短的日期范围，再保存网页。');
  const fields = ['Views', 'Downloads', 'Browser Plays', 'Payments'];
  const daily = new Map();
  for (const graph of template.content.querySelectorAll('.graph_container')) {
    const name = graph.querySelector('g.label')?.textContent.trim();
    if (!fields.includes(name)) continue;
    for (const point of graph.querySelectorAll('rect.column_dot.hitbox[data-popup]')) {
      if (daily.size > 3660) throw new Error('请缩短 itch.io 明细的日期范围。');
      const data = JSON.parse(point.getAttribute('data-popup'));
      if (!/^\d{4}-\d{2}-\d{2}$/.test(data?.date) || typeof data.label !== 'string' || !data.label.startsWith(name + ':')) continue;
      const count = data.label.slice(name.length + 1).trim();
      if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(count)) continue;
      const row = daily.get(data.date) ?? {};
      const value = count.replaceAll(',', '');
      if (Object.hasOwn(row, name) && row[name] !== value) throw new Error('itch.io 页面中有互相冲突的统计值。');
      row[name] = value;
      daily.set(data.date, row);
    }
  }
  if (!daily.size) throw new Error('itch.io 页面没有精确日数据。请选择 Daily 和较短的日期范围，再保存网页。');
  return { title, csv: [['Date', ...fields], ...[...daily].sort(([a], [b]) => a.localeCompare(b))
    .map(([date, row]) => [date, ...fields.map(name => row[name] ?? '')])].map(row => row.join(',')).join('\n') };
}

function importDataReport(source) {
  const gameKey = state.game.key;
  const dialog = dataDialog('导入每日明细');
  const itch = source === 'itch';
  const input = el('input', { type: 'file', accept: itch ? '.csv,.tsv,.txt,.html,.htm' : '.csv,.tsv,.txt', 'aria-label': '选择报表' });
  const field = el('textarea', { rows: 5, placeholder: '日期,曝光量,浏览量,点赞,评论,分享', 'aria-label': '粘贴表格', spellcheck: 'false' });
  const problem = el('p', { role: 'alert', class: 'poor' });
  const reportTitle = el('p', { class: 'soft', 'aria-live': 'polite' });
  input.onchange = async () => {
    problem.textContent = '';
    reportTitle.textContent = '';
    const file = input.files[0];
    if (!file) return;
    field.value = '';
    if (itch && /\.html?$/i.test(file.name)) {
      if (file.size > 4 * 1024 * 1024) { problem.textContent = '请使用不超过 4 MB 的 itch.io Analytics 网页文件。'; return; }
      try {
        const parsed = readItchDailyHtml(await file.text());
        if (input.files[0] !== file || !dialog.open) return;
        field.value = parsed.csv;
        reportTitle.textContent = parsed.title;
      } catch (e) {
        if (input.files[0] === file && dialog.open) problem.textContent = e.message;
      }
      return;
    }
    if (file.size > 512 * 1024) { problem.textContent = '请使用不超过 512 KB 的 CSV 或 TSV 报表。'; return; }
    try { field.value = await file.text(); } catch { problem.textContent = '无法读取文件。'; }
  };
  const load = async () => {
    if (!field.value.trim()) { problem.textContent = '请选择文件或粘贴表格。'; return; }
    try {
      await call('playerReport', { gameKey, platform: source, report: field.value });
      dataTargets.delete(JSON.stringify([gameKey, source]));
      dialog.close();
      if (state.game?.key === gameKey && dataSource() === source) { loadInsight(true); render(true); }
    } catch (e) { problem.textContent = e.message; }
  };
  dialog.append(el('p', {}, platformOf(source).name, ' · ', state.game.title),
    el('p', { class: 'soft' }, '选择单款作品的 UTF-8 CSV、TSV 或粘贴表格。每日一行，日期格式为 YYYY-MM-DD。'),
    itch ? el('p', { class: 'soft' }, '也可导入保存的 itch.io 单款作品 Analytics 网页，只读取平台给出的精确日数据。') : '',
    input, reportTitle, field, el('small', {}, '支持曝光、浏览、播放、游玩、下载、购买、访客、玩家、点击、点赞、评论、收藏、分享和涨粉。'),
    el('small', {}, '只在本次任务的本机插件内存中保留日期和指标，重启后清除。导入将替换之前的报表。'),
    problem, button('导入', load, { kind: 'primary' }));
  dialog.showModal();
}

function dataPage() {
  const source = dataSource(), manual = usesReport(source);
  const creator = source === 'xiaohongshu';
  const pickSource = id => {
    if (view.source === id) return;
    view.source = id;
    view.metric = 'impressions';
    view.days = rangeFor(id);
    loadInsight();
    render(true);
  };
  const pickDays = days => { view.days = days; loadInsight(); render(true); };
  const ready = insight?.state === 'ready', d = insight?.data;
  const sources = segmented(['taptap','bilibili','xiaohongshu','douyin','itch'].map(id => [id, platformOf(id).name, glyph(id)]), source, pickSource, '平台');
  const ranges = [[1, source === 'bilibili' ? '昨天' : manual ? '最后一天' : '今天'], [7, '7 天'], [30, '30 天']];
  if (source === 'bilibili') ranges.push([90, '90 天']);
  const imported = d?.source === 'import';
  const manage = manual ? button(imported ? '替换报表' : '导入每日明细', () => importDataReport(source), { kind: ready || creator ? '' : 'primary' })
    : button('选择线上作品', () => chooseDataWork(source));
  const clear = async () => {
    await call('playerReport', { gameKey: state.game.key, platform: source, clear: true });
    loadInsight(true);
    render(true);
  };
  const selection = { workId: d?.workId, days: d?.days, source: d?.source };
  return [
    ['bar', [source, view.days, insight?.state, d?.workId, d?.title, d?.at, insight?.workId], () => el('div', { class: 'data-controls' },
      sources,
      el('div', { class: 'data-line' },
        manual && !creator && !ready ? el('b', { class: 'data-tag' }, '本地报表') : segmented(ranges, rangeFor(source), pickDays, '时间'),
        el('span', { class: 'grow' }), manage,
        creator ? button('读取小红书后台', () => chooseDataWork(source), { kind: ready ? '' : 'primary' }) : '',
        imported ? button('清除报表', clear, { kind: 'link' }) : '',
        ready ? button('让 Cindy 分析', () => askCindy(source, 'insights', null, selection), { kind: 'primary', image: 'chat' }) : '',
        manual && !dataTargets.has(scopeFor(source)) ? '' : button('', () => { loadInsight(true); render(); }, { image: 'reload', title: '刷新数据' })),
      d?.workId || insight?.workId ? el('div', { class: 'data-line soft data-target' },
        el('span', {}, [d?.title, d?.project || d?.workId || insight.workId].filter(Boolean).join(' · ')),
        dataTargets.has(scopeFor(source)) ? button('返回当前项目', () => { dataTargets.delete(scopeFor(source)); loadInsight(true); render(true); }, { kind: 'link' }) : '') : '')],
    ['body', [source, insight, view.metric], () => !ready ? [insightGate(false)]
      : d.kind === 'bilibili' ? toyDashboard(d) : d.kind === 'report' ? reportDashboard(d) : dashboard(d)],
  ];
}

const reportLabels = {
  impressions: '曝光量', views: '浏览量', plays: '播放量', gamePlays: '游玩次数', downloads: '下载量', purchases: '购买次数', payments: '付款次数',
  visitors: '访问人数', players: '玩家人数', cumulativeUsers: '累计使用人数', nextDayRetention: '次日留存率',
  clicks: '点击量', likes: '点赞', comments: '评论', favorites: '收藏', shares: '分享', follows: '新增粉丝',
};
const dailyMean = value => value == null ? count(null) : value.toLocaleString(undefined, { maximumFractionDigits: 1 });
const displayReportMetric = (key, value) => key === 'nextDayRetention' ? percent(value, 1) : count(value);
function extraKpis(d) {
  return d.metrics.filter(m => m.aggregation !== 'dailyOnly').map(m => {
    const label = m.key === 'visitors' ? '日均访问人数' : m.key === 'players' ? '日均玩家人数' : reportLabels[m.key];
    const card = gauge(label, m.value, m.aggregation === 'dailyMean' ? dailyMean : count);
    card.append(el('small', {}, m.samples + ' / ' + d.days, ' ', el('span', {}, '天有记录')));
    return card;
  });
}

function reportDashboard(d) {
  const metric = d.metrics.find(m => m.key === view.metric && m.samples) || d.metrics.find(m => m.samples);
  const points = metric ? d.rows.filter(r => r[metric.key] != null).map(r => ({ name: r.date.slice(5), value: metric.key === 'nextDayRetention' ? r[metric.key] * 100 : r[metric.key], tip: [reportLabels[metric.key] + ' ' + displayReportMetric(metric.key, r[metric.key])] })) : [];
  return [
    el('p', { class: 'notice' }, el('b', {}, d.source === 'creator' ? '小红书创作者后台' : '本地报表'), ' · ', d.start, ' – ', d.end),
    el('p', { class: 'soft gap' }, '按最后一个有记录的日期向前统计。累计人数取最后一个已知值。'),
    el('div', { class: 'gauges large' }, ...extraKpis(d)),
    !metric ? '' : el('section', {}, heading('趋势'),
      segmented(d.metrics.filter(m => m.samples).map(m => [m.key, reportLabels[m.key]]), metric.key, v => { view.metric = v; render(); }, '指标'),
      columns(points, { height: 190, width: 460 })),
    el('section', {}, heading('每日明细'), table(['日期', ...d.metrics.map(m => reportLabels[m.key])],
      [...d.rows].reverse().map(r => [r.date, ...d.metrics.map(m => displayReportMetric(m.key, r[m.key]))]))),
    el('a', { class: 'button gap', href: platformOf(d.platform).consoleUrl, rel: 'noopener noreferrer' }, '打开创作后台 ↗'),
  ];
}

// Only render breakdowns the creator service actually sent for this work.
function playBreakdowns(d) {
  const result = [];
  const grouped = (title, items) => {
    const present = items.filter(([, value]) => Number.isFinite(value));
    if (present.length) result.push(el('section', {}, heading(title),
      el('div', { class: 'gauges' }, ...present.map(([name, value]) => gauge(name, value, count)))));
  };
  const t = d.totals;
  grouped('分享带来的玩家', [['分享人数', t.sharers], ['邀请次数', t.shareInvites], ['系统分享', t.shareSystem],
    ['复制链接', t.shareCopies], ['打开分享链接', t.shareOpened], ['游玩至少 8 秒', t.sharePlayed], ['游玩至少 2 分钟', t.shareLong]]);
  grouped('搜索与互动', [['搜索点击', d.search?.clicks], ['搜索人数', d.search?.people],
    ['打开评论', t.commentOpens], ['点击点赞', t.likeClicks], ['取消点赞', t.unlikeClicks], ['打开分享', t.shareOpens]]);
  const names = { 'web-mobile': '手机网页', 'web-desktop': '电脑网页', app: '手机应用', macos: 'Mac App',
    top: '前 3 个', mid: '第 4–10 个', deep: '第 11 个起', x: '其他' };
  if (d.places?.length) result.push(el('section', {}, heading('各端表现'),
    table(['客户端', '展示', '玩家', '看到后开始玩', '时长中位数'], d.places.map(p =>
      [Object.hasOwn(names, p.name) ? names[p.name] : p.name, count(p.views), count(p.players), percent(p.take, 1), span(p.play)]))));
  if (d.positions?.length) result.push(el('section', {}, heading('展示位置'),
    table(['位置', '展示', '看到后开始玩'], d.positions.map(p =>
      [Object.hasOwn(names, p.name) ? names[p.name] : p.name, count(p.views), percent(p.take, 1)]))));
  return result;
}

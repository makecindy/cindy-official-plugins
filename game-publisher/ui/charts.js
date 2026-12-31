'use strict';
function tip(node, lines) {
  const show = (x, y) => {
    $('tip').replaceChildren(...lines.map((l, i) => el(i ? 'span' : 'b', {}, l)));
    $('tip').hidden = false;
    const box = $('tip').getBoundingClientRect();
    $('tip').style.left = `${Math.max(8, Math.min(innerWidth - box.width - 8, x - box.width / 2))}px`;
    $('tip').style.top = `${y - box.height - 12 < 8 ? y + 16 : y - box.height - 12}px`;
  };
  node.addEventListener('pointermove', (e) => show(e.clientX, e.clientY));
  node.addEventListener('pointerleave', () => { $('tip').hidden = true; });
  node.addEventListener('focus', () => { const r = node.getBoundingClientRect(); show(r.left + r.width / 2, r.top); });
  node.addEventListener('blur', () => { $('tip').hidden = true; });
  return node;
}

function bars(items, { max = Math.max(1, ...items.map((i) => i.value)) } = {}) {
  return el('div', { class: 'bars' }, ...items.map((i) => {
    const row = el('div', { class: 'bar-row' }, el('span', { class: 'bar-name' }, i.name),
      el('span', { class: 'bar-track' }, el('span', { class: 'bar-fill', style: `width:${Math.max(i.value ? 1 : 0, (i.value / max) * 100)}%` })),
      el('span', { class: 'bar-value' }, i.text), i.note ? el('span', { class: 'bar-note' }, i.note) : null);
    return i.tip ? tip(row, [i.name, ...i.tip]) : row;
  }));
}

function columns(items, { height = 170, format = count } = {}) {
  const box = el('div', { class: 'chart', style: `height:${height}px` });
  let drawn = 0;
  new ResizeObserver(([entry]) => {
    const width = Math.round(entry.contentRect.width);
    if (width < 80 || width === drawn) return;
    drawn = width;
    box.replaceChildren(plot(items, { height, width, format }));
  }).observe(box);
  return box;
}

function plot(items, { height, width, format }) {
  const top = 10;
  const base = height - 22;
  const max = Math.max(1, ...items.map((i) => i.value));
  const unit = 10 ** Math.floor(Math.log10(max));
  const ceiling = [1, 2, 2.5, 5, 10].map((n) => n * unit).find((n) => n >= max);
  const slot = (width - 44) / items.length;
  const wide = Math.min(24, Math.max(slot * 0.66, slot - 2));
  const y = (v) => base - (v / ceiling) * (base - top);
  const every = Math.max(1, Math.ceil(46 / slot));
  const chart = svg('svg', { viewBox: `0 0 ${width} ${height}`, class: 'columns', role: 'img', 'aria-label': items.map((i) => `${i.name} ${format(i.value)}`).join('，') });
  for (const v of [0, ceiling / 2, ceiling].filter((n) => format !== count || Number.isInteger(n))) {
    chart.append(svg('line', { x1: 44, x2: width, y1: y(v), y2: y(v), class: v ? 'grid' : 'axis' }), Object.assign(svg('text', { x: 38, y: y(v) + 4, 'text-anchor': 'end' }), { textContent: format(v) }));
  }
  items.forEach((item, i) => {
    const x = 44 + slot * i + (slot - wide) / 2;
    const h = base - y(item.value);
    const r = Math.min(4, h, wide / 2);
    const group = svg('g', { class: 'column', tabindex: 0 }, svg('rect', { x: 44 + slot * i, y: top, width: slot, height: base - top, fill: 'transparent' }),
      svg('path', { d: `M${x},${base}V${base - h + r}q0,${-r} ${r},${-r}H${x + wide - r}q${r},0 ${r},${r}V${base}Z` }));
    tip(group, [item.name, ...(item.tip || [format(item.value)])]);
    chart.append(group);
    if (i % every === 0) chart.append(Object.assign(svg('text', { x: 44 + slot * i + slot / 2, y: height - 5, 'text-anchor': 'middle' }), { textContent: item.name }));
  });
  return chart;
}

function gauge(label, value, format, reference, scale, change) {
  const node = el('div', { class: 'gauge' }, el('span', { class: 'soft' }, label), num(value, format));
  if (change !== null && change !== undefined && Number.isFinite(change)) node.append(el('small', { class: change >= 0 ? 'up' : 'down' }, `${change >= 0 ? '↑' : '↓'} ${Math.abs(change * 100).toFixed(0)}%，比上一时段`));
  if (reference?.good && value !== null) {
    const max = Math.max(value * scale, (reference.top || reference.good) * 1.25);
    const at = (v) => `${Math.min(100, (v / max) * 100)}%`;
    node.append(el('span', { class: 'meter' }, el('i', { style: `width:${at(value * scale)}` }), el('u', { style: `left:${at(reference.good)}` })),
      el('small', {}, value * scale >= reference.good ? '已达到同类前 25%' : `同类前 25% 是 ${scale === 100 ? `${reference.good}%` : span(reference.good)}`));
  }
  return node;
}

function flow(steps) {
  const list = steps.filter((s) => s[1] !== null);
  const top = list[0]?.[1];
  if (!top) return el('p', { class: 'soft' }, '还没有记录。');
  const n = list.length;
  const half = (v) => Math.max(1.5, (v / top) * 48);
  const lost = list.map(([, v], i) => (i ? list[i - 1][1] - v : 0));
  const worst = lost.indexOf(Math.max(...lost));
  let upper = '';
  let lower = '';
  list.forEach(([, v], i) => {
    const next = half(list[Math.min(i + 1, n - 1)][1]);
    const [x, w, h] = [i * 100, 100, half(v)];
    upper += `${i ? 'L' : 'M'}${x},${50 - h}L${x + w * 0.55},${50 - h}C${x + w * 0.8},${50 - h} ${x + w * 0.8},${50 - next} ${x + w},${50 - next}`;
    lower = `L${x + w},${50 + next}C${x + w * 0.8},${50 + next} ${x + w * 0.8},${50 + h} ${x + w * 0.55},${50 + h}L${x},${50 + h}${lower}`;
  });
  const cells = list.map(([name, v], i) => tip(el('div', { class: `flow-step ${i === worst && lost[i] ? 'worst' : ''}`, tabindex: 0 }, el('span', {}, name), num(v, count), el('small', {}, i ? `留下 ${percent(list[i - 1][1] ? v / list[i - 1][1] : null)}` : '全部')),
    [name, count(v), i ? `这一步走掉 ${count(lost[i])}` : '从这里开始', i ? `占最开始的 ${percent(v / top)}` : ''].filter(Boolean)));
  return el('div', { class: 'flow', style: `--n:${n}` }, svg('svg', { viewBox: `0 0 ${n * 100} 100`, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, svg('path', { d: `${upper}${lower}Z` })), el('div', { class: 'flow-steps' }, ...cells),
    worst > 0 && lost[worst] ? el('p', { class: 'flow-note' }, `走掉最多的一步：${list[worst - 1][0]} → ${list[worst][0]}，少了 ${count(lost[worst])}`) : '');
}

const table = (head, rows) => el('div', { class: 'table' }, el('table', {}, el('thead', {}, el('tr', {}, ...head.map((h) => el('th', {}, h)))),
  el('tbody', {}, ...rows.map((r) => el('tr', {}, ...r.map((c) => el('td', {}, c)))))));

function qrCode(rows) {
  const n = rows.length + 8;
  const d = rows.flatMap((row, y) => [...row].map((v, x) => (v === '1' ? `M${x + 4},${y + 4}h1v1h-1z` : ''))).join('');
  return svg('svg', { viewBox: `0 0 ${n} ${n}`, class: 'qr', role: 'img', 'aria-label': '手机试玩二维码' }, svg('rect', { width: n, height: n, fill: '#fff' }), svg('path', { d, fill: '#000', 'shape-rendering': 'crispEdges' }));
}

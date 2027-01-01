'use strict';
const path = require('node:path');

const MB = 1024 * 1024;
const issue = (level, id, title, detail, file) => ({ level, id, title, detail, ...(file ? { file } : {}) });
const sizeText = (bytes) => (bytes >= MB ? `${(bytes / MB).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const totalBytes = (files) => [...files.values()].reduce((sum, data) => sum + data.length, 0);

const stripComments = (html) => html.replace(/<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>/gi, (part) => (part.startsWith('<!--') ? '' : part));

function htmlRefs(html) {
  const refs = [];
  const markup = stripComments(html).replace(/(<script\b[^>]*>)[\s\S]*?<\/script>/gi, '$1');
  const tag = /<(script|link|img|audio|video|source|iframe|image)\b([^>]*)>/gi;
  for (let m = tag.exec(markup); m; m = tag.exec(markup)) {
    const name = m[1].toLowerCase();
    if (name === 'link' && !/rel\s*=\s*["']?[^"'>]*(stylesheet|icon|preload|manifest)/i.test(m[2])) continue;
    const attr = /(?:^|\s)(?:src|href|xlink:href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(m[2]);
    const url = attr && (attr[1] ?? attr[2] ?? attr[3]);
    if (url) refs.push({ tag: name, url: url.trim() });
  }
  return refs;
}

const cssRefs = (css) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)|@import\s+["']([^"']+)["']/gi)]
  .map((m) => ({ tag: 'css', url: (m[1] ?? m[2]).trim() }));

function inspect(files) {
  const refs = [];
  for (const [rel, data] of files) {
    if (/\.html?$/i.test(rel)) {
      const html = data.toString('utf8');
      refs.push(...htmlRefs(html).map((r) => ({ ...r, file: rel })));
      for (const style of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) refs.push(...cssRefs(style[1]).map((r) => ({ ...r, file: rel })));
    } else if (/\.css$/i.test(rel)) {
      refs.push(...cssRefs(data.toString('utf8')).map((r) => ({ ...r, file: rel })));
    }
  }
  return refs;
}

function commonChecks(files, { offline = false, allowExternal = null } = {}) {
  const issues = [];
  const entry = files.get('index.html');
  if (!entry) return [issue('error', 'no-index', '缺少 index.html', '游戏的入口文件必须叫 index.html，并放在最外层。')];
  const lower = new Map([...files.keys()].map((rel) => [rel.toLowerCase(), rel]));
  const seen = new Set();
  for (const ref of inspect(files)) {
    const key = `${ref.file}|${ref.url}`;
    if (seen.has(key) || /^(data:|blob:|#|javascript:|about:|mailto:)/i.test(ref.url)) continue;
    seen.add(key);
    if (/^(https?:)?\/\//i.test(ref.url)) {
      if (allowExternal && (typeof allowExternal === 'function' ? allowExternal(ref.url) : allowExternal.test(ref.url))) continue;
      issues.push(issue(offline ? 'error' : 'warn', 'external', '用了网上的文件', `${ref.url.slice(0, 140)}。${offline ? '这个平台不允许访问外部地址' : '网络不稳时会加载失败'}，应下载到游戏里使用。`, ref.file));
    } else if (ref.url.startsWith('/')) {
      issues.push(issue('error', 'root-path', '文件路径会失效', `${ref.url.slice(0, 140)} 以“/”开头，发布后会找不到，应改成相对路径。`, ref.file));
    } else {
      let clean = ref.url.split(/[?#]/)[0];
      try { clean = decodeURIComponent(clean); } catch { clean = ref.url; }
      if (!clean) continue;
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(ref.file), clean));
      if (files.has(target)) continue;
      const actual = lower.get(target.toLowerCase());
      issues.push(actual
        ? issue('error', 'case', '文件名大小写不一致', `代码里写的是 ${target}，实际是 ${actual}，发布后会找不到。`, ref.file)
        : issue('error', 'missing', '缺少文件', `找不到 ${target}。`, ref.file));
    }
  }
  const html = entry.toString('utf8');
  if (!/<meta[^>]+name\s*=\s*["']?viewport/i.test(html)) {
    issues.push(issue('warn', 'viewport', '没有适配手机宽度', '缺少 viewport 设置，手机上画面会缩得很小。', 'index.html'));
  }
  const hosts = new Set();
  for (const [rel, data] of files) {
    if (!/\.(m?js|html?)$/i.test(rel)) continue;
    const calls = data.toString('utf8').matchAll(/(?:fetch|importScripts|WebSocket|EventSource|sendBeacon|\.open)\s*\(\s*(?:["'`](?:GET|POST)["'`]\s*,\s*)?["'`]((?:https?|wss?):\/\/[^"'`\s]+)/gi);
    for (const match of calls) {
      const fullUrl = match[1];
      if (allowExternal && (typeof allowExternal === 'function' ? allowExternal(fullUrl) : allowExternal.test(fullUrl))) continue;
      const originMatch = /^((?:https?|wss?):\/\/[^"'`/\s]+)/i.exec(fullUrl);
      if (originMatch) hosts.add(`${originMatch[1]}|${rel}`);
    }
  }
  for (const entryHost of hosts) {
    const [host, file] = entryHost.split('|');
    issues.push(issue(offline ? 'error' : 'warn', 'network', '游戏会联网', `代码会访问 ${host}。${offline ? '这个平台会拦截' : '发布平台可能会拦截'}。`, file));
  }
  return issues;
}

function playFeatures(files) {
  let code = '';
  for (const [rel, data] of files) if (/\.(m?js|html?)$/i.test(rel) && !/(^|\/)xd-play\.js$/.test(rel)) code += `${data.toString('utf8')}\n`;
  let game = {};
  try { game = JSON.parse(files.get('game.json')?.toString('utf8') || '{}'); } catch { game = {}; }
  const usesSdk = /\bxdPlay\b/.test(code);
  const names = [];
  if (usesSdk && (game.leaderboards || /leaderboard/i.test(code))) names.push('排行榜');
  if (usesSdk && (game.achievements || /achievement/i.test(code))) names.push('成就');
  if (usesSdk && /friend/i.test(code)) names.push('好友目标');
  if (usesSdk && (game.multiplayer || /\brooms?\b/i.test(code))) names.push('联机');
  return { usesSdk, names, usesHost: /__g\s*:\s*1/.test(code) && /__h\b/.test(code) };
}

function awayFromPlay(files) {
  const { usesSdk, names, usesHost } = playFeatures(files);
  const out = [];
  if (usesSdk) out.push(issue('warn', 'play-sdk', 'TapTap 专属功能在这里不能用', `${names.length ? names.join('、') : 'TapTap 平台功能'}离开 TapTap Play 后没有数据。可以让 Cindy 隐藏入口，或换成本机版本。`));
  if (usesHost) out.push(issue('warn', 'play-host', '在当前平台可能卡在起点不动', '游戏仍在等待 TapTap Play 的启动信号（__h），在 B 站、小红书和抖音小站的容器或预览里不会收到，应改成打开就能玩。'));
  return out;
}

function platformAdaptationChecks(files, platform) {
  let code = '';
  for (const [rel, data] of files) if (/\.(m?js|html?|css)$/i.test(rel)) code += `${data.toString('utf8')}\n`;
  const hasCssSafe = /safe-area-inset/i.test(code);
  if (platform === 'bilibili') {
    const hasToySafe = /\btoy\b[\s\S]{0,80}\b(?:getContainerState|onContainerChange)\b|\b(?:getContainerState|onContainerChange)\b/.test(code);
    if (!hasToySafe) {
      return [issue('warn', 'bili-safe-area', '还没适配 B 站容器安全区', `${hasCssSafe ? '仅靠 CSS safe-area-inset 无法准确避让 B 站沉浸顶栏与胶囊。' : ''}建议读取 window.toy.getContainerState() / onContainerChange() 的 safeArea，避免沉浸模式顶栏和底部手势区遮挡画面。`)];
    }
  }
  if (platform === 'xiaohongshu') {
    const hasXhsSafe = /\bgetWindowInfo\b|\bmenuButtons\b/.test(code);
    if (!hasXhsSafe) {
      return [issue('warn', 'xhs-safe-area', '还没适配小红书胶囊与安全区', `${hasCssSafe ? '仅靠 CSS safe-area-inset 无法感知小红书右上角胶囊与左滑热区。' : ''}建议读取 window.xhs.miniTool.getWindowInfo() 的 safeArea 和 menuButtons，避免右上角胶囊与刘海遮挡顶部界面。`)];
    }
  }
  if (platform === 'douyin') {
    const hasDySafe = /\bdy\b[\s\S]{0,80}\b(?:watchSafeArea|getSafeArea|onSafeAreaChange)\b|\b(?:watchSafeArea|getSafeArea|onSafeAreaChange)\b/.test(code);
    if (!hasDySafe) {
      return [issue('warn', 'dy-safe-area', '还没适配抖音小站安全区', `${hasCssSafe ? '仅靠 CSS safe-area-inset 无法避让抖音 Feed 右侧互动栏和底部文案区。' : ''}建议调用 dy.watchSafeArea() 避让 Feed 顶部栏、右侧赞藏评转热区（≥ 44pt）和底部文案区。`)];
    }
  }
  return [];
}

function limit(files, { maxBytes, maxFiles, entryBytes }) {
  const out = [];
  const total = totalBytes(files);
  if (maxBytes && total > maxBytes) out.push(issue('error', 'size', '游戏太大', `现在 ${sizeText(total)}，平台上限 ${sizeText(maxBytes)}。`));
  if (maxFiles && files.size > maxFiles) out.push(issue('error', 'count', '文件太多', `现在 ${files.size} 个，平台上限 ${maxFiles} 个。`));
  const entry = files.get('index.html');
  if (entryBytes && entry && entry.length > entryBytes) out.push(issue('error', 'entry-size', 'index.html 太大', `现在 ${sizeText(entry.length)}，平台上限 ${sizeText(entryBytes)}。应把内嵌的脚本和图片拆成单独文件。`, 'index.html'));
  return out;
}

module.exports = { MB, issue, sizeText, totalBytes, commonChecks, playFeatures, awayFromPlay, platformAdaptationChecks, limit, htmlRefs, inspect };

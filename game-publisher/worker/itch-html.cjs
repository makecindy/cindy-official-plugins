'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {issue, awayFromPlay, inspect} = require('./checks.cjs');

// A feed flag is safe to change only if the file also implements the host
// protocol and uses that very flag for its initial run state.
const gate = /^([ \t]*)const\s+(embedded|IN_FEED|inFeed|EMBEDDED|inIframe)\s*=\s*(?:(?:window\.)?parent\s*!==\s*window|window\s*!==\s*(?:window\.)?parent)\s*;/gm;
const localGate = /^\s*const (embedded|IN_FEED|inFeed|EMBEDDED|inIframe)=false; \/\* itch\.io standalone \*\//m;
const controlsRun = (code, flag) => new RegExp('\\b(?:running|run)\\s*[:=]\\s*!\\s*'+flag+'\\b').test(code);
const sdkTag = /(<script\b[^>]*?\s+src\s*=\s*["'])\.\.\/\.\.\/sdk\/i18n\.js(?=["'?#])/gi;

function transform(input) {
  const files=new Map(input), notes=[];
  const html=files.get('index.html')?.toString('utf8');
  if (html && html.search(sdkTag)>=0) {
    // Only copy the shipped dependency. Never follow paths out of a game.
    let dir='itch-i18n', i=1;
    const taken=[...files.keys()].map(k=>k.toLowerCase());
    while (taken.some(k=>k===dir || k.startsWith(dir+'/'))) dir='itch-i18n-'+(++i);
    for (const name of ['game-i18n.js','LICENSE','NOTICE']) {
      files.set(dir+'/'+name,fs.readFileSync(path.join(__dirname,'play',name)));
    }
    files.set('index.html',Buffer.from(html.replace(sdkTag,'$1./'+dir+'/game-i18n.js')));
    notes.push('已将共享语言脚本及许可放入 '+dir+'，无需访问游戏目录外的文件。');
  }
  for (const [rel, bytes] of files) {
    if (!/\.(m?js|html?)$/i.test(rel)) continue;
    const code=bytes.toString('utf8');
    if (!/\b__h\b/.test(code) || !/\b__g\s*:\s*1\b/.test(code)) continue;
    const matches=[...code.matchAll(gate)];
    if (matches.length!==1 || !controlsRun(code,matches[0][2])) continue;
    const [,indent,flag]=matches[0];
    files.set(rel,Buffer.from(code.replace(gate,indent+'const '+flag+'=false; /* itch.io standalone */')));
    notes.push(rel+' 已在 itch.io 副本中切换到独立启动，嵌入网页时无需等待 TapTap 消息。');
  }
  return {files,notes};
}

function htmlChecks(files) {
  const out=[], inspectHost=new Map();
  for (const [file,bytes] of files) {
    if (!/\.(?:m?js|html?)$/i.test(file)) continue;
    const code=bytes.toString('utf8');
    const resolved=localGate.exec(code);
    if (!resolved || !controlsRun(code,resolved[1])) inspectHost.set(file,bytes);
    if (/\bparent\s*\.\s*xdGame\b/.test(code) && !out.some(i=>i.id==='itch-sdk'))
      out.push(issue('warn','itch-sdk','核对平台专属功能','检测到第一方 SDK。请核对排行榜、好友、成就和存档在独立运行时的替代行为。',file));
    if (/\b(?:SharedArrayBuffer|crossOriginIsolated)\b/.test(code))
      out.push(issue('warn','itch-isolation','检查跨域隔离','如需多线程，在项目嵌入设置核对 SharedArrayBuffer 支持及外部资源的跨域响应头，并在草稿中验证。',file));
    if (/\b(?:fetch|importScripts|WebSocket|EventSource|sendBeacon|\.open)\s*\(\s*(?:["'\x60](?:GET|POST)["'\x60]\s*,\s*)?["'\x60](?:http|ws):\/\//i.test(code))
      out.push(issue('warn','itch-http','检查不安全的网络请求','线上为 HTTPS，改用 HTTPS 或 WSS，并确认跨域许可。',file));
    if (/<base\b[^>]*\shref\s*=\s*["']?\/(?!\/)/i.test(code))
      out.push(issue('warn','itch-base','检查网页基准路径','游戏位于 CDN 子目录，根路径会令相对资源失效。',file));
  }
  for (const item of awayFromPlay(files)) if (item.id!=='play-host') out.push(item);
  if (awayFromPlay(inspectHost).some(i=>i.id==='play-host'))
    out.push(issue('warn','play-host','检查内嵌启动','检测到 TapTap 启动协议，itch.io 不发送启动消息。请在普通 iframe 中实测。'));
  for (const {url,file} of inspect(files)) {
    if (/^http:\/\//i.test(url)) out.push(issue('error','itch-http','外部资源需要 HTTPS','请将 HTTP 资源改成 HTTPS 或打入 ZIP。',file));
    if (/^(?![a-z]+:|\/\/)[^?#]+\/(?:[?#]|$)/i.test(url)) out.push(issue('error','itch-directory','资源指向目录','请指定文件名，线上 CDN 不会自动查找目录首页。',file));
  }
  return out;
}

// itch detects gzip by its magic bytes, and Brotli by file extension.
function resource(rel,data,types) {
  const encoding=data[0]===0x1f && data[1]===0x8b ? 'gzip' : /\.br$/i.test(rel) ? 'br' : '';
  const name=encoding ? rel.replace(encoding==='br'?/\.br$/i:/\.gz$/i,'') : rel;
  const type=types[path.extname(name).slice(1).toLowerCase()] || 'application/octet-stream';
  return {type,headers:encoding?{'content-encoding':encoding}:{}};
}
module.exports={transform,htmlChecks,resource};

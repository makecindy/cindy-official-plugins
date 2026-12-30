'use strict';
const trialDevices = [
  ['fit','自适应',0,0,'fit'], ['phone','常见手机',390,844,'iphone'], ['small','小屏手机',320,568,'se'], ['large','大屏手机',430,932,'pro-max'],
  ['land','手机横屏',844,390,'iphone-land'], ['closed','折叠屏合起',382,678,'duo-closed',84],
  ['fold','折叠屏展开',626,890,'duo-open'], ['wide','折叠屏横放',890,626,'duo-land',84],
  ['tablet','平板',768,1024,'ipad-p'], ['pad','平板横放',1024,768,'ipad-l'], ['desktop','电脑',1280,800,'desktop']
].map(([id,name,w,h,preset,strip=0]) => ({id,name,w,h,preset,strip}));
const DEVICES = trialDevices.filter(d=>d.w>0);
const waiting = new Map();
const telemetry = new Map();
const captures = new Map();
function safeFor(mode,id) {
  const device=DEVICES.find(d=>d.id===id)||DEVICES[0];
  const {top,bottom}=trialViewport.insets(device.id,device.w,device.h);
  if(device.strip)return {top:52,bottom:id==='wide'?97:110,right:0};
  if(id==='desktop')return {top:52,bottom:76,right:0};
  return {top:id==='fold'?82:52+top,bottom:id==='fold'?110:76+bottom,right:mode==='ai'?60:0};
}

function screen(variant, device, { width, checking = false, quiet = false, frameId = crypto.randomUUID() }) {
  const scale = Math.min(1, width / device.w);
  const url = new URL(`${variant.url}index.html`);
  url.searchParams.set('frame', frameId);
  if (checking) url.searchParams.set('check', '1');
  url.searchParams.set('device',device.id);
  url.searchParams.set('width',device.w);
  url.searchParams.set('height',device.h);
  const layout=trialViewport.resolveLayout(variant.id,device.id,device.w,device.h,trialPrefs.layouts[variant.id]);
  const height=trialViewport.windowHeight(variant.id,device.id,device.w,device.h,layout,trialPrefs.halfRatio);
  if(layout)url.searchParams.set('layout',layout);
  if (quiet) url.searchParams.set('quiet', '1');
  if (device.w < 700 || device.h < 500) url.searchParams.set('touch', '1');
  const frame = el('iframe', { title: `${variant.name} ${device.name}`, src: url.href, allow: 'autoplay; fullscreen', sandbox: variant.sandbox || 'allow-scripts allow-same-origin allow-pointer-lock allow-forms', style: `width:${device.w}px;height:${height}px;transform:scale(${scale})` });
  frame.dataset.frame = frameId;
  frame.dataset.host = variant.host || '';
  Object.assign(frame.dataset, { w: device.w, h: height, scale });
  frame.dataset.device = device.id;
  const glass = el('div', { class: 'glass', style: `width:${Math.round(device.w * scale)}px;height:${Math.round(height * scale)}px` }, frame);
  return el('figure', { class: `screen ${device.w < 700 || device.h < 500 ? 'handset' : ''}` }, glass, el('figcaption', {}, `${device.name} ${device.w}×${height}`));
}

const send = (frame, message) => frame.contentWindow?.postMessage({ __h: 1, ...message }, '*');
function startHost(frame, mode) {
  const safe = safeFor(mode, frame.dataset.device);
  send(frame, { type: 'init', mode, safe, muted: false, aiSkill: 0.8, seed: 7 });
  send(frame, { type: 'run', on: true, visit: frame.dataset.frame });
  send(frame, { type: 'mode', mode });
  send(frame, { type: 'safe', safe });
}

const messageFrames = new WeakMap();
addEventListener('message', (event) => {
  const data = event.data;
  if (!data || !event.source || !(data.__tpStudio === 1 || data.__gamePublisher === 1 || data.__g === 1)) return;
  let frame = messageFrames.get(event.source);
  if (!frame?.isConnected || frame.contentWindow !== event.source) {
    frame = [...document.querySelectorAll('iframe')].find((f) => f.contentWindow === event.source);
    if (!frame) return;
    messageFrames.set(event.source, frame);
  }
  const id = frame.dataset.frame;
  if (frame.receiveTrial) {
    if (event.origin !== (frame.sandbox.contains('allow-same-origin') ? new URL(frame.src).origin : 'null')) return;
    if (data.__tpStudio === 1 && data.viewportId === id) frame.receiveTrial(data.kind, data.data, true);
    if (data.__g === 1 && frame.dataset.host !== 'taptap') frame.receiveTrial('playProtocol', data, false);
    if (data.__gamePublisher === 1 && data.frame === id) {
      if (data.type === 'captured') captures.get(id)?.(data.image);
      else frame.receiveTrial(data.type, data.data ?? data, false);
    }
    return;
  }
  if (data.__g === 1 && waiting.has(id)) {
    if (data.type === 'ready') waiting.get(id).host.ready = true;
    if (data.type === 'state') waiting.get(id).host.beats += 1;
  }
  if (data.__gamePublisher !== 1 || data.frame !== id) return;
  if (data.type === 'refresh') for (const other of frame.closest('.stage')?.querySelectorAll('iframe') || []) if (other !== frame) other.src = other.getAttribute('src');
  if (data.type === 'loaded' && frame.dataset.host === 'taptap') startHost(frame, 'ai');
  if (data.type === 'geometry'&&data.data?.safeArea&&waiting.has(id))waiting.get(id).host.geo=data.data;
  if (data.type === 'report') waiting.get(id)?.done(data);
  if (data.type === 'tick') { if (waiting.has(id)) telemetry.set(id, data); }
  if (data.type === 'captured') captures.get(id)?.(data.image);
});

function capture(frame) {
  const id = frame?.dataset.frame;
  const target=frame?.contentWindow;
  if (!id||!target) return Promise.resolve(null);
  const pending=captures.get(id);
  if(pending)return pending.promise;
  let done;
  const promise=new Promise(resolve=>{
    done=image=>{captures.delete(id);clearTimeout(timer);resolve(image);};
    const timer = setTimeout(() => done(null), 3000);
    captures.set(id, done);
    target.postMessage({ __gamePublisher: 1, type: 'capture' }, '*');
  });
  done.promise=promise;
  return promise;
}

function runtimeIssues(report, device, host, taptap) {
  if (!report) return [{ level: 'error', device: device.name, title: '游戏没有打开', detail: '等了 15 秒还没有加载完，可能卡住了或缺少文件。' }];
  const out = [];
  const add = (level, title, detail) => out.push({ level, device: device.name, title, detail });
  const { view } = report;
  if (view.collapsed) add('error', '画布大小是 0', '游戏打开时读到的屏幕宽或高是 0。需要在屏幕大小变化时重新设置画布。');
  else if (view.blank) add('error', '画面是空白的', '打开后没有看到任何内容。');
  else if (view.unsure) add('warn', '没能判断画面', '这个游戏的画面无法自动读取，请在“试玩”里看一眼。');
  if (view.overflowX > 2) add('error', '画面超出屏幕', `比屏幕宽 ${Math.round(view.overflowX)} 像素，右边会看不到。`);
  if (view.overflowY > 2) add('warn', '画面比屏幕高', `多出 ${Math.round(view.overflowY)} 像素，玩的时候可能会滚动。`);
  const label = { error: '运行时报错', resource: '文件加载失败', blocked: '平台规则会拦截' };
  for (const item of report.found) add('error', label[item.kind], item.text);
  if (taptap && !host.ready) add('error', '没有告诉 TapTap 已准备好', '平台会一直显示加载中。');
  else if (taptap && !host.beats) add('error', '没有持续回报状态', 'TapTap 会认为游戏卡住并重新加载。');
  return out;
}

function mergeIssues(list, total) {
  const groups = new Map();
  for (const item of list) {
    const key = ['运行时报错', '文件加载失败', '平台规则会拦截'].includes(item.title) ? `${item.title}|${item.detail}` : item.title;
    if (!groups.has(key)) groups.set(key, { level: item.level, title: item.title, seen: [] });
    groups.get(key).seen.push(item);
  }
  return [...groups.values()].map((g) => {
    const same = g.seen.every((v) => v.detail === g.seen[0].detail);
    const where = g.seen.length === total ? '所有屏幕' : g.seen.map((v) => v.device).join('、');
    return { level: g.level, id: 'runtime', devices: [...new Set(g.seen.map((v) => v.device))], title: g.title, detail: same ? `${g.seen[0].detail}（${where}）` : g.seen.map((v) => `${v.device}：${v.detail}`).join(' ') };
  });
}

async function inspect(variant, root) {
  const devices = DEVICES.filter((d) => ['small', 'phone', 'land', 'tablet'].includes(d.id));
  const results = await Promise.all(devices.map(async (device) => {
    const frameId = crypto.randomUUID();
    const host = { ready: false, beats: 0 };
    const promise = new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 15_000);
      waiting.set(frameId, { host, done: (report) => { clearTimeout(timer); resolve(report); } });
    });
    const figure = screen(variant, device, { width: device.w > device.h ? 210 : device.w > 700 ? 122 : 104, checking: true, frameId });
    figure.dataset.device = device.name;
    figure.classList.add('scan');
    root.append(figure);
    const report = await promise;
    waiting.delete(frameId);
    const issues = runtimeIssues(report, device, host, variant.host === 'taptap');
    if(report?.view&&['bilibili','xiaohongshu','douyin'].includes(variant.id)){
      const regions=trialViewport.overlaps(variant.id,host.geo,report.view.controls);
      if(regions.length)issues.push({level:'warn',device:device.name,title:'可点击控件可能被遮挡',detail:regions.join('、')+'与页面控件重叠，请用 App 实测。'});
      if(!host.geo)issues.push({level:'warn',device:device.name,title:'未收到平台窗口数据',detail:'本次无法判断安全区遮挡。'});
    }
    const tick = telemetry.get(frameId);
    telemetry.delete(frameId);
    figure.classList.remove('scan');
    figure.classList.add(issues.some((i) => i.level === 'error') ? 'bad' : 'good');
    figure.querySelector('figcaption').textContent = tick?.fps > 1 ? `${device.name}，${tick.fps} 帧` : device.name;
    return { device: device.name, issues, tick, frame: figure.querySelector('iframe') };
  }));
  const image = await capture(results.find((r) => r.device === '常见手机')?.frame);
  return { issues: mergeIssues(results.flatMap((r) => r.issues), devices.length), image, rows: results.map((r) => ({ device: r.device, tick: r.tick, ok: !r.issues.some((i) => i.level === 'error') })) };
}

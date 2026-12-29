(() => {
  'use strict';
  const q = new URL(document.currentScript.src).searchParams;
  const frame = q.get('frame'), red = q.get('platform') === 'xiaohongshu';
  const key = ['gp', q.get('game'), q.get('platform'), q.has('wall') ? q.get('device') : 'single'].join('/');
  const emit = (type, data) => parent.postMessage({ __gamePublisher: 1, type, frame, data }, '*');
  const log = text => emit('log', text);
  const bytes = value => new TextEncoder().encode(JSON.stringify(value)).length;
  const record = v => !!v && typeof v === 'object' && !Array.isArray(v);
  const invalid = (message = '参数无效', code = 10001) => { throw Object.assign(new Error(message), { code }); };
  const empty = () => ({ cache: {}, cloud: {}, rows: [], boards: {} });
  let db = empty();
  try { db = JSON.parse(localStorage.getItem(key)) || db; } catch { log('本地存储不可用'); }
  let denied = q.has('denied'), offline = q.has('offline'), layout = q.get('layout');
  let muted = q.has('muted'), moving = false, background = false;
  const persist = (next) => {
    if (!record(next) || !record(next.cache) || !record(next.cloud) || !record(next.boards) || !Array.isArray(next.rows)) invalid('存档结构无效');
    const text = JSON.stringify(next);
    localStorage.setItem(key, text);
    db = JSON.parse(text);
    emit('store', db);
  };
  const cloud = (rank = false) => {
    if (denied) invalid('未授权', rank ? 1005 : 1006);
    if (offline) invalid('模拟离线', rank ? 2002 : 2001);
  };
  const listeners = { container: new Set(), player: new Set(), close: new Set(), motion: new Set() };
  function subscribe(name, fn, current) {
    if (typeof fn !== 'function') throw new TypeError('需要回调函数');
    listeners[name].add(fn);
    if (current) queueMicrotask(() => { if (listeners[name].has(fn)) fn({ ...current, changedFields: Object.keys(current).filter(k => !['changedFields','timestamp'].includes(k)) }); });
    return () => listeners[name].delete(fn);
  }
  function notify(name, value) {
    for (const fn of listeners[name]) fn(value);
  }
  function rank(api, opts = {}) {
    cloud(true);
    const { board = 1, period = 'all', score, scoreNote = '' } = opts;
    if (!Number.isInteger(board) || board < 1 || board > 5 || !['all','month','week','day'].includes(period)) invalid();
    const prev = db.boards[board];
    if (api === 'submitScore') {
      if (red && (!Number.isFinite(score) || Math.abs(score) > 1000000)) invalid('分数超出范围', 1004);
      if (!red && (!Number.isInteger(score) || score < -16777216 || score > 16777215 || typeof scoreNote !== 'string' || [...scoreNote].length > 200)) invalid();
      if (!prev || score > prev.score) persist({ ...db, boards: { ...db.boards, [board]: { score, scoreNote } } });
      return { score: db.boards[board].score };
    }
    const list = prev ? [{ rank: 1, nickname: '试玩玩家', score: prev.score, ...(!red && { avatar: '', scoreNote: opts.withScoreNote ? prev.scoreNote : '' }) }] : [];
    if (api === 'getRankInfo') return { list, total: list.length };
    if (api === 'getRankList') return red ? { data: list } : list;
    return red ? { status: prev ? 'EXACT' : 'NO_SCORE', rank: prev ? 1 : null, score: prev?.score ?? null }
      : { ranked: !!prev, rank: prev ? 1 : 0, score: prev?.score ?? 0, scoreNote: list[0]?.scoreNote || '' };
  }

  const device=q.get('device') || 'phone';
  let screenHeight=Number(q.get('height'));
  const profile=q.has('profile')?trialViewport.readProfile(red,q.get('profile')):null;
  function geometry() {
    return profile?structuredClone(profile):trialViewport.xhs(device,innerWidth,innerHeight,layout,screenHeight,devicePixelRatio);
  }
  const container=()=>profile&&!red?structuredClone(profile):trialViewport.bilibili(device,innerWidth,innerHeight,layout,screenHeight||innerHeight);
  const desktop=!red && container().deviceType==='desktop';
  const nativeOnly=new Set(['getContainerState','onContainerChange','setContainerMode','onPlayerChange','getPlayerState','setPlayerState','onPageClose']);
  function requireApp() {
    if (desktop) invalid('unsupported · 仅 B 站 App 支持');
  }
  let lastContainer = container();
  function resize() {
    const next = container(), fields = Object.keys(next).filter(k => JSON.stringify(next[k]) !== JSON.stringify(lastContainer[k]));
    lastContainer = next;
    emit('geometry', red ? geometry() : next);
    if (fields.length) notify('container', { ...next, changedFields:fields });
  }
  let video = { position:0, duration:120000, playing:false, muted, rate:0, timestamp:Date.now() };
  function player() {
    const timestamp = Date.now();
    const position = Math.min(video.duration,video.position + (timestamp-video.timestamp)*video.rate);
    return { ...video, position, timestamp, ...(position >= video.duration && {playing:false,rate:0}), changedFields:[] };
  }
  function setPlayer(p) {
    const fields = ['position','playing','muted'].filter(k => Object.hasOwn(p,k));
    if (!fields.length || fields.some(k => k === 'position' ? !Number.isInteger(p[k]) || p[k]<0 : typeof p[k] !== 'boolean')) invalid();
    const next = player();
    for (const k of fields) next[k] = p[k];
    next.position = Math.min(next.position,next.duration);
    if (next.position === next.duration) next.playing = false;
    next.rate = next.playing ? 1 : 0;
    if (next.rate !== video.rate) fields.push('rate');
    video = next;
    notify('player', { ...video, changedFields:fields });
    emit('video', video);
  }
  setInterval(() => {
    if (video.playing && player().position >= video.duration) setPlayer({ position:video.duration, playing:false });
  },250);
  const mockAction = name => { log(name + ' · 仅预览，未发送'); };
  const toy = {
    isSupport: name => !(desktop && nativeOnly.has(name)) && (Object.hasOwn(sdk, name) || name === 'getUserProfile.level'),
    getUserProfile() { cloud(); return { nickname:'试玩玩家', avatar:'', level:4 }; },
    getContainerState:container,
    setContainerMode(p) {
      if (!record(p)||Object.keys(p).some(k=>!['orientation','immersive'].includes(k))||
        (p.orientation===undefined && p.immersive===undefined)||
        (p.immersive!==undefined && typeof p.immersive!=='boolean')||
        (p.orientation!==undefined&&!['portrait','landscape','auto'].includes(p.orientation))) invalid('invalid_param');
      if(profile) invalid('请先退出真机参数回放');
      const before=container();
      const orientation=p.orientation==='auto'?Number(q.get('width'))>Number(q.get('height'))?'landscape':'portrait':p.orientation||before.orientation;
      const immersive=p.immersive??before.immersive;
      if (before.deviceType==='phone' && orientation==='landscape' && !immersive) invalid('手机横屏仅支持沉浸模式');
      layout=immersive?'immersive':'normal';
      emit('layout',{layout,orientation:p.orientation});
      if(orientation===before.orientation) resize();
    },
    getPlayerState:player, setPlayerState:setPlayer,
    getCloudStorage(keys) { cloud(); if (keys !== undefined && !Array.isArray(keys)) invalid(); return Object.fromEntries(Object.entries(db.cloud).filter(([k]) => !keys || keys.includes(k))); },
    setCloudStorage(items) {
      cloud();
      if (!record(items) || Object.entries(items).some(([k,v]) => !/^[a-zA-Z0-9_-]{1,128}$/.test(k) || typeof v !== 'string')) invalid();
      persist({ ...db, cloud:{ ...db.cloud, ...items } });
    },
    removeCloudStorage(keys) { cloud(); if (!Array.isArray(keys)) invalid(); persist({ ...db, cloud:Object.fromEntries(Object.entries(db.cloud).filter(([k]) => !keys.includes(k))) }); },
    clearScore({ boards } = {}) { cloud(true); persist({ ...db, boards:Object.fromEntries(Object.entries(db.boards).filter(([k]) => boards && !boards.includes(+k))) }); },
    share:() => mockAction('分享'), sharePicture:() => mockAction('分享图片'), navigate:() => mockAction('跳转'),
    closeBrowser:() => notify('close'),
  };
  const launchOptions = { miniToolEnv:{ buildVersion:layout === 'legacy' ? 9540001 : 9550001, ...(red && {windowInfo:geometry()}) } };
  const mini = {
    getLaunchOptions:() => structuredClone(launchOptions), getWindowInfo:geometry,
    setStorage({ key, data, encrypt = false }) {
      if (!key || typeof data !== 'string' || bytes(data) > 1048576) invalid();
      const cache = { ...db.cache, [key]:{ data, encrypt } };
      if (bytes(cache)>10485760) invalid('缓存超限');
      persist({ ...db, cache });
    },
    getStorage({ key, encrypt = false }) { const v = db.cache[key]; return { data:v?.encrypt === encrypt ? v.data : '' }; },
    getStorageInfo:() => ({ keys:Object.keys(db.cache), usedBytes:bytes(db.cache), limitBytes:10485760 }),
    removeStorage({ key }) { const cache = { ...db.cache }; delete cache[key]; persist({ ...db, cache }); },
    clearStorage:() => persist({ ...db, cache:{} }),
    queryCloudStorage({ collection, ids, cursor, limit = 20 }) {
      cloud();
      if (ids && (!collection || !Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length)) invalid();
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) invalid();
      const rows = db.rows.filter(r => (!collection || collection === r.collection) && (!ids || ids.includes(r.id)));
      if (ids) return { items:structuredClone(rows) };
      const start = Number(cursor || 0), end = start + limit, hasMore = rows.length > end;
      return { items:structuredClone(rows.slice(start,end)), hasMore, ...(hasMore && { nextCursor:String(end) }) };
    },
    vibrateShort({ type }) { if (!['heavy','medium','light'].includes(type)) invalid(); emit('haptic', type); },
    vibrateLong() { emit('haptic', '长振动'); },
    startGyroscope() { moving = true; }, stopGyroscope() { moving = false; },
    share({ type, image_resource }) {
      if (layout === 'half') invalid('半屏不可分享',15502);
      if (!['card','image'].includes(type) || (type === 'image' && typeof image_resource !== 'string')) invalid();
      mockAction(type === 'card' ? '分享卡片' : '分享图片');
    },
    postNote:() => mockAction('笔记草稿'), interactionOpenApi:() => mockAction('评论草稿'),
    setKeepScreenOn:({ keepScreenOn }) => log(keepScreenOn ? '屏幕常亮' : '取消常亮'),
  };
  for (const op of ['add','update','remove']) mini[op+'CloudStorage'] = ({ collection, items, ids }) => {
    cloud();
    const remove = op === 'remove', add = op === 'add';
    if (remove && Array.isArray(ids)) items = ids.map(id => ({id}));
    if (!collection || !Array.isArray(items) || !items.length || (!add && new Set(items.map(i => i.id)).size !== items.length)) invalid();
    const rows = [...db.rows];
    const data = items.map(item => {
      if (!remove && !record(item.content)) invalid();
      if (!remove && bytes(item.content)>65536) invalid('单条内容过大',1003);
      const id = add ? crypto.randomUUID().replaceAll('-','').slice(0,24) : item.id;
      if (!/^[a-f0-9]{24}$/.test(id)) invalid();
      const index = rows.findIndex(r => r.collection === collection && r.id === id);
      if (remove) { if (index !== -1) rows.splice(index,1); }
      else if (add) rows.push({ id, collection, content:item.content });
      else if (index !== -1) rows[index] = { id, collection, content:item.content };
      else return { id, status:'FAILED' };
      return { id, status:'SUCCESS' };
    });
    persist({ ...db, rows });
    return { data };
  };
  const api = red ? mini : toy;
  for (const name of ['submitScore','getRankList','getMyRank',...(!red ? ['getRankInfo'] : [])]) api[name] = opts => rank(name,opts);
  const sdk = {};
  for (const [name, fn] of Object.entries(api)) sdk[name] = (options = red ? {} : undefined) => {
    const job = Promise.resolve().then(() => {
      if (!red && nativeOnly.has(name)) requireApp();
      return fn(options);
    }).then(data => {
      log(name + ' ✓');
      return red ? { ...data, errMsg:name+':ok' } : data;
    }, error => {
      log(name + ' · 失败 · ' + error.message);
      if (!red) throw new Error('[ToySDK] ' + error.message);
      throw { errMsg:name+':fail '+error.message, errCode:error.code || 10001 };
    });
    if (!red || !['success','fail','complete'].some(k => typeof options?.[k] === 'function')) return job;
    const done = (k,r) => { try { options[k]?.(r); } finally { options.complete?.(r); } };
    job.then(v => done('success',v), e => done('fail',e));
  };
  if (red) {
    sdk.onGyroscopeChange = fn => { subscribe('motion',fn); };
    sdk.offGyroscopeChange = fn => {
      if (fn !== undefined && typeof fn !== 'function') throw new TypeError('需要回调函数');
      if (fn) listeners.motion.delete(fn); else listeners.motion.clear();
    };
    window.xhs = { ...window.xhs, launchOptions, miniTool:sdk };
  } else {
    sdk.onPlayerChange = fn => {requireApp();return subscribe('player',fn,player());};
    sdk.onContainerChange = fn => {requireApp();return subscribe('container',fn,container());};
    sdk.onPageClose = fn => {requireApp();return subscribe('close',fn);};
    window.toy = sdk;
  }
  addEventListener('resize',resize);
  addEventListener('message', e => {
    const m = e.data;
    if (e.source !== parent || m?.__trial !== 1) return;
    if (m.cmd === 'env') {
      denied=m.denied;offline=m.offline;
      if (Number.isFinite(m.screenHeight))screenHeight=m.screenHeight;
      if (!profile)layout=m.layout;
      if(!profile) launchOptions.miniToolEnv.buildVersion = layout === 'legacy' ? 9540001 : 9550001;
      resize();
      if (red) dispatchEvent(new Event('resize'));
    }
    if (m.cmd === 'close') notify('close');
    if (m.cmd === 'video') setPlayer(m.value);
    if (m.cmd === 'motion') {
      if (moving && !background && listeners.motion.size) { notify('motion',m.value); log('陀螺仪 · 已送达'); }
      else log('游戏尚未订阅或正在后台');
    }
    if (m.cmd === 'background') {
      background = m.on;
      for (const [prop,val] of [['hidden',background],['visibilityState',background ? 'hidden':'visible']]) Object.defineProperty(document,prop,{ configurable:true,value:val });
      document.dispatchEvent(new Event('visibilitychange'));
      log(background ? '进入后台' : '回到前台');
    }
    if (m.cmd === 'save') {
      try { persist(m.value || empty()); location.reload(); } catch (err) { log(err.message); emit('failure',err.message); }
    }
    if (m.cmd === 'test') {
      const tries = red ? ['getLaunchOptions','getWindowInfo','getStorageInfo','queryCloudStorage','getMyRank'] : ['getContainerState','getPlayerState','getUserProfile','getCloudStorage','getMyRank'];
      Promise.allSettled(tries.map(k => sdk[k]())).then(results => emit('result',results.map((v,i) => [tries[i],v.status === 'fulfilled' ? '通过' : v.reason?.errMsg || v.reason?.message])));
    }
  });
  resize();
  emit('store', db);
  emit('video',video);
})();

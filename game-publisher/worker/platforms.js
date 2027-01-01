(() => {
  'use strict';
  const q = new URL(document.currentScript.src).searchParams;
  const platformId = q.get('platform');
  const frame = q.get('frame'), red = platformId === 'xiaohongshu', dy = platformId === 'douyin';
  const key = ['gp', q.get('game'), platformId, q.has('wall') ? q.get('device') : 'single'].join('/');
  const emit = (type, data) => parent.postMessage({ __gamePublisher: 1, type, frame, data }, '*');
  const log = text => emit('log', text);
  const bytes = value => new TextEncoder().encode(JSON.stringify(value)).length;
  const record = v => !!v && typeof v === 'object' && !Array.isArray(v);
  const invalid = (message = '参数无效', code = 10001) => { throw Object.assign(new Error(message), { code }); };
  const empty = () => ({ cache: {}, cloud: {}, rows: [], boards: {}, ...(red ? { imRank: {} } : {}), ...(dy ? { archive: null } : {}) });
  let db = empty();
  try { db = JSON.parse(localStorage.getItem(key)) || db; } catch { log('本地存储不可用'); }
  let denied = q.has('denied'), offline = q.has('offline'), layout = q.get('layout');
  let muted = q.has('muted'), moving = false, background = false;
  const persist = (next) => {
    if (!record(next) || !record(next.cache) || !record(next.cloud) || !record(next.boards) || !Array.isArray(next.rows) || (next.imRank !== undefined && !record(next.imRank))) invalid('存档结构无效');
    const text = JSON.stringify(next);
    localStorage.setItem(key, text);
    db = JSON.parse(text);
    emit('store', db);
  };
  const cloud = (rank = false) => {
    if (denied) invalid('未授权', rank ? 1005 : 1006);
    if (offline) invalid('模拟离线', rank ? 2002 : 2001);
  };
  const listeners = { container: new Set(), player: new Set(), close: new Set(), motion: new Set(), lifecycle: new Set(), safeArea: new Set(), windowResize: new Set() };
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
  let dyScene = layout === 'detail' ? 'detail' : 'feed';
  const profile=q.has('profile')?trialViewport.readProfile(dy ? 'douyin' : red,q.get('profile')):null;
  function geometry() {
    return profile?structuredClone(profile):trialViewport.xhs(device,innerWidth,innerHeight,layout,screenHeight,devicePixelRatio);
  }
  function dyGeometry() {
    return profile?structuredClone(profile):trialViewport.douyin(device,innerWidth,innerHeight,dyScene,screenHeight||innerHeight);
  }
  const dySafeSnapshot = () => {
    const g = dyGeometry();
    return { safeArea: g.safeArea, avoidAreas: g.avoidAreas || [], hasAvoidAreas: Boolean(g.hasAvoidAreas) };
  };
  const container=()=>profile&&!red&&!dy?structuredClone(profile):trialViewport.bilibili(device,innerWidth,innerHeight,layout,screenHeight||innerHeight);
  const desktop=!red && !dy && container().deviceType==='desktop';
  const nativeOnly=new Set(['getContainerState','onContainerChange','setContainerMode','onPlayerChange','getPlayerState','setPlayerState','onPageClose']);
  function requireApp() {
    if (desktop) invalid('unsupported · 仅 B 站 App 支持');
  }
  let lastContainer = container();
  function resize() {
    if (dy) {
      const g = dyGeometry();
      emit('geometry', g);
      notify('safeArea', { safeArea: g.safeArea, avoidAreas: g.avoidAreas || [], hasAvoidAreas: Boolean(g.hasAvoidAreas) });
      notify('windowResize', { windowWidth: innerWidth, windowHeight: innerHeight });
      return;
    }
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
  const launchOptions = { miniToolEnv:{ buildVersion:layout === 'legacy' ? 9540001 : 9610001, ...(red && {windowInfo:geometry()}) } };
  const mini = {
    getLaunchOptions:() => structuredClone(launchOptions), getWindowInfo:geometry,
    setImRankData({ dataType = 0, value, priority = 0, extra = '' } = {}) {
      cloud(true);
      if (![0, 1].includes(Number(dataType)) || value === undefined || value === null || String(value).trim() === '') invalid('参数无效');
      const text = String(value).slice(0, 64);
      const numeric = Number(text);
      const imRank = { ...(db.imRank || {}), [dataType]: { value: text, numeric: Number.isFinite(numeric) ? numeric : 0, priority: Number(priority) || 0, extra: String(extra || '').slice(0, 128), updatedAt: Date.now() } };
      persist({ ...db, imRank });
      return {};
    },
    getImRankList({ dataType = 0, rankType = 'all', relationType = 'friend', rankTitle = '好友榜', suffix = '' } = {}) {
      cloud(true);
      if (![0, 1].includes(Number(dataType)) || !['day', 'week', 'month', 'all'].includes(rankType) || !['friend', 'default'].includes(relationType)) invalid('参数无效');
      const entry = db.imRank?.[dataType];
      const list = entry ? [{ rank: 1, nickname: '试玩玩家', score: entry.numeric, value: entry.value, suffix: String(suffix || '') }] : [];
      log(`好友榜 · ${String(rankTitle).slice(0, 24)}（${entry ? entry.value + String(suffix || '') : '暂无成绩'} · 仅预览）`);
      return { data: list };
    },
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
  if (dy) {
    let feedReadyFired = false;
    const switchDyScene = (next) => {
      if (next !== 'feed' && next !== 'detail') return;
      if (dyScene === next) return;
      dyScene = next;
      layout = next;
      emit('layout', { layout: next });
      resize();
      notify('lifecycle', { type: 'scene', visible: !background, scene: dyScene });
    };
    window.dy = {
      deferFeedReady() {
        return () => {
          if (feedReadyFired) return;
          feedReadyFired = true;
          log('deferFeedReady ✓');
          emit('ready', { ms: Math.round(performance.now()) });
        };
      },
      onLifecycleChange(fn) {
        if (typeof fn !== 'function') throw new TypeError('需要回调函数');
        listeners.lifecycle.add(fn);
        fn({ type: 'init', visible: !background, scene: dyScene });
      },
      offLifecycleChange(fn) {
        if (fn) listeners.lifecycle.delete(fn); else listeners.lifecycle.clear();
      },
      getSafeArea: dySafeSnapshot,
      onSafeAreaChange(fn) { if (typeof fn === 'function') listeners.safeArea.add(fn); },
      offSafeAreaChange(fn) { if (fn) listeners.safeArea.delete(fn); else listeners.safeArea.clear(); },
      watchSafeArea(fn) {
        if (typeof fn !== 'function') {
          const noop = () => {};
          noop.unsubscribe = noop;
          return noop;
        }
        listeners.safeArea.add(fn);
        fn(dySafeSnapshot());
        const off = () => { listeners.safeArea.delete(fn); };
        off.unsubscribe = off;
        return off;
      },
      refreshSafeArea() { notify('safeArea', dySafeSnapshot()); },
      onWindowResize(fn) { if (typeof fn === 'function') listeners.windowResize.add(fn); },
      offWindowResize(fn) { if (fn) listeners.windowResize.delete(fn); else listeners.windowResize.clear(); },
      enterDetail(opts) {
        log('enterDetail ✓');
        switchDyScene('detail');
        const r = { errMsg: 'enterDetail:ok' };
        opts?.success?.(r);
        opts?.complete?.(r);
      },
      exitDetail(opts) {
        log('exitDetail ✓');
        switchDyScene('feed');
        const r = { errMsg: 'exitDetail:ok' };
        opts?.success?.(r);
        opts?.complete?.(r);
      },
      setBtnVisibility(show) { const visible = Boolean(show); emit('btnVisibility', visible); log(visible ? '显示进入详情按钮' : '隐藏进入详情按钮'); return Promise.resolve(); },
      setEnterDetailButtonVisibility(show) { const visible = Boolean(show); emit('btnVisibility', visible); log(visible ? '显示进入详情按钮' : '隐藏进入详情按钮'); return Promise.resolve(); },
      vibrateShort(opts) { emit('haptic', '轻振'); log('vibrateShort ✓'); const r = { errMsg: 'vibrateShort:ok' }; opts?.success?.(r); opts?.complete?.(r); },
      vibrateLong(opts) { emit('haptic', '长振'); log('vibrateLong ✓'); const r = { errMsg: 'vibrateLong:ok' }; opts?.success?.(r); opts?.complete?.(r); },
      loadArchive() {
        return Promise.resolve().then(() => {
          cloud();
          const exist = typeof db.archive === 'string';
          log('loadArchive ✓');
          return exist
            ? { ok: true, code: 0, exist: true, archive: db.archive, updateTime: db.updateTime || Date.now(), logid: 'local-mock' }
            : { ok: true, code: 0, exist: false, archive: '', updateTime: 0, logid: 'local-mock' };
        }).catch((error) => {
          log('loadArchive · 失败 · ' + error.message);
          return { ok: false, code: error.code || 10001, logid: 'local-mock', error: error.message };
        });
      },
      saveArchive(text) {
        return Promise.resolve().then(() => {
          cloud();
          const value = String(text ?? '');
          if (new TextEncoder().encode(value).length > 500 * 1024) invalid('云存档超过 500 KB 上限');
          persist({ ...db, archive: value, updateTime: Date.now() });
          log('saveArchive ✓');
          return { ok: true, code: 0, logid: 'local-mock' };
        }).catch((error) => {
          log('saveArchive · 失败 · ' + error.message);
          return { ok: false, code: error.code || 10001, logid: 'local-mock', error: error.message };
        });
      },
    };
  } else if (red) {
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
      if (!profile) {
        const nextLayout = m.layout;
        layout = nextLayout;
        if (dy && (nextLayout === 'feed' || nextLayout === 'detail') && nextLayout !== dyScene) {
          dyScene = nextLayout;
          notify('lifecycle', { type: 'scene', visible: !background, scene: dyScene });
        }
      }
      if(!profile) launchOptions.miniToolEnv.buildVersion = layout === 'legacy' ? 9540001 : 9610001;
      resize();
      if (red || dy) dispatchEvent(new Event('resize'));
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
      if (dy) notify('lifecycle', { type: background ? 'hide' : 'show', visible: !background, scene: dyScene, ...(!background ? { showOptions: {} } : {}) });
      log(background ? '进入后台' : '回到前台');
    }
    if (m.cmd === 'save') {
      try { persist(m.value || empty()); location.reload(); } catch (err) { log(err.message); emit('failure',err.message); }
    }
    if (m.cmd === 'test') {
      if (dy) {
        Promise.allSettled([Promise.resolve(window.dy.getSafeArea()), window.dy.loadArchive().then((r) => { if (!r?.ok) throw new Error(r?.error || '失败'); return r; })])
          .then((results) => emit('result', [['getSafeArea', results[0].status === 'fulfilled' ? '通过' : results[0].reason?.message], ['loadArchive', results[1].status === 'fulfilled' ? '通过' : results[1].reason?.message]]));
        return;
      }
      const tries = red ? ['getLaunchOptions','getWindowInfo','getStorageInfo','queryCloudStorage','getMyRank'] : ['getContainerState','getPlayerState','getUserProfile','getCloudStorage','getMyRank'];
      Promise.allSettled(tries.map(k => sdk[k]())).then(results => emit('result',results.map((v,i) => [tries[i],v.status === 'fulfilled' ? '通过' : v.reason?.errMsg || v.reason?.message])));
    }
  });
  resize();
  if (dy && q.get('customBtn') === '1') emit('btnVisibility', false);
  emit('store', db);
  emit('video',video);
})();

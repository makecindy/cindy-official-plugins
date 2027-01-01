(() => {
  const params = new URL(document.currentScript.src).searchParams;
  const frame = params.get('frame') || '';
  const events = params.get('events');
  if (params.get('platform')==='itch') {
    addEventListener('keydown',e=>{
      if (e.key==='Escape' && !document.fullscreenElement && !document.pointerLockElement)
        parent.postMessage({__gamePublisher:1,type:'exitEmbed',frame},'*');
    });
  }
  addEventListener('pointerdown',()=>parent.postMessage({__gamePublisher:1,type:'focus',frame},'*'),true);
  if (params.get('touch')) {
    const match = window.matchMedia.bind(window);
    const media = q => String(q).replace(/\((?:any-)?pointer:\s*(coarse|fine)\)|\((?:any-)?hover:\s*hover\)/g, (_, k) => k === 'coarse' ? '(min-width:0px)' : '(max-width:0px)');
    window.matchMedia = query => match(media(query));
    Object.defineProperty(navigator, 'maxTouchPoints', { configurable:true, get:() => 5 });
    if (params.get('scroll')!=='1') {
      const bare = document.createElement('style');
      bare.textContent = '::-webkit-scrollbar{display:none}';
      document.documentElement.append(bare);
    }
  }
  parent.postMessage({ __gamePublisher:1, type:'starting', frame }, '*');
  const found = [];
  let logBudget = 24;
  setInterval(() => { logBudget = 24; }, 1000);
  const log = (text, issue=false) => {
    if (issue || logBudget-- > 0) parent.postMessage({ __gamePublisher:1, type:'log', frame, data:String(text).slice(0,400).replace(/https?:\/\/127\.0\.0\.1:\d+\/[^/]+\//g, './') }, '*');
  };
  for (const level of ['log','warn','error']) {
    const output = console[level].bind(console);
    console[level] = (...args) => {
      output(...args);
      log(level + ' · ' + args.map(a => typeof a === 'string' || typeof a === 'number' ? a : '[对象]').join(' '));
    };
  }
  const add = (kind, text) => {
    const value = String(text || '').slice(0, 300);
    if (found.length < 40 && !found.some((f) => f.kind === kind && f.text === value)) { found.push({ kind, text: value }); log(kind + ' · ' + value,true); }
  };
  const local = (url) => String(url || '').replace(/^https?:\/\/127\.0\.0\.1:\d+\/[^/]+\/(?:g|html)\/[^/]+\/[^/]+\//, '').split('?')[0];

  addEventListener('error', (event) => {
    if (event.target && event.target !== window && (event.target.src || event.target.href)) {
      add('resource', local(event.target.src || event.target.href));
    } else if (event.message) {
      add('error', `${event.message}${event.filename ? `（${local(event.filename)}:${event.lineno}）` : ''}`);
    }
  }, true);
  addEventListener('unhandledrejection', (event) => add('error', event.reason?.message || event.reason));
  addEventListener('securitypolicyviolation', (event) => add('blocked', `${event.effectiveDirective} ${event.blockedURI}`));

  const started = performance.now();
  let frames = 0;
  let worst = 0, slow = 0;
  const intervals = [];
  let before = 0;
  let firstFrame = null;
  const beat = (now) => {
    if (before) {
      const gap=now-before;
      if(gap>33.5) slow++;
      if(intervals.length<512) intervals.push(gap);
      worst=Math.max(worst,gap);
    }
    before = now;
    frames += 1;
    requestAnimationFrame(beat);
  };
  requestAnimationFrame(beat);
  document.addEventListener('visibilitychange', () => {
    before=frames=worst=slow=intervals.length=0;
    mark=performance.now();
  });
  try {
    new PerformanceObserver((list) => { for (const e of list.getEntries()) if (e.name === 'first-contentful-paint') firstFrame = Math.round(e.startTime); }).observe({ type: 'paint', buffered: true });
  } catch {
    firstFrame = null;
  }
  let mark = started;
  setInterval(() => {
    const now = performance.now();
    if (document.hidden) return;
    const nav = performance.getEntriesByType('navigation')[0];
    let pixels=0;
    if(params.get('platform')==='xiaohongshu')for(const c of document.getElementsByTagName('canvas'))pixels=Math.max(pixels,c.width*c.height);
    intervals.sort((a,b)=>a-b);
    const p95=intervals.length?Math.round(intervals[Math.ceil(intervals.length*.95)-1]*10)/10:null;
    parent.postMessage({
      __gamePublisher: 1, type: 'tick', frame, fps: Math.round((frames * 1000) / (now - mark)), gap: Math.round(worst), p95, slow, pixels, errors: found.length, last: found.at(-1) || null,
      load: nav?.loadEventEnd ? Math.round(nav.loadEventEnd) : null, paint: firstFrame, memory: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
      requests: performance.getEntriesByType('resource').filter((r) => !r.name.includes('/probe.js')).length,
    }, '*');
    frames = 0;
    worst = slow = intervals.length = 0;
    mark = now;
  }, 1000);

  if (params.has('check')) {
    const context = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function getContext(kind, options) {
      return context.call(this, kind, /^(webgl2?|experimental-webgl)$/.test(kind) ? { ...options, preserveDrawingBuffer: true } : options);
    };
  }

  addEventListener('message', (event) => {
    if (event.source !== parent || event.data?.__gamePublisher !== 1 || event.data.type !== 'capture') return;
    requestAnimationFrame(() => {
      let image = null;
      try {
        const source = [...document.querySelectorAll('canvas')].filter(visible).sort((a, b) => b.width * b.height - a.width * a.height)[0];
        const scale = Math.min(1, 480 / Math.max(source.width, source.height));
        const copy = document.createElement('canvas');
        copy.width = Math.max(1, Math.round(source.width * scale));
        copy.height = Math.max(1, Math.round(source.height * scale));
        const ctx = copy.getContext('2d');
        ctx.fillStyle = getComputedStyle(document.body).backgroundColor;
        ctx.fillRect(0, 0, copy.width, copy.height);
        ctx.drawImage(source, 0, 0, copy.width, copy.height);
        image = copy.toDataURL('image/jpeg', 0.82);
      } catch {
        image = null;
      }
      parent.postMessage({ __gamePublisher: 1, type: 'captured', frame, image }, '*');
    });
  });

  const sample = (canvas) => {
    try {
      const small = document.createElement('canvas');
      small.width = 24;
      small.height = 24;
      const ctx = small.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(canvas, 0, 0, 24, 24);
      const data = ctx.getImageData(0, 0, 24, 24).data;
      for (let i = 4; i < data.length; i += 4) {
        if (Math.abs(data[i] - data[0]) + Math.abs(data[i + 1] - data[1]) + Math.abs(data[i + 2] - data[2]) + Math.abs(data[i + 3] - data[3]) > 12) return 'drawn';
      }
      return 'flat';
    } catch {
      return 'unknown';
    }
  };

  const visible = (element) => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return box.width > 2 && box.height > 2 && style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.02;
  };

  const look = async () => {
    const canvases = [...document.querySelectorAll('canvas')].filter(visible);
    let canvas = canvases.length ? 'flat' : 'none';
    for (let i = 0; i < 12 && canvases.length && canvas !== 'drawn'; i += 1) {
      await new Promise((resolve) => { requestAnimationFrame(resolve); setTimeout(resolve, 200); });
      const states = canvases.map(sample);
      canvas = states.includes('drawn') ? 'drawn' : states.includes('unknown') ? 'unknown' : 'flat';
    }
    const text = (document.body?.innerText || '').trim().length;
    const media = [...document.querySelectorAll('img,svg,video')].some(visible);
    const root = document.documentElement;
    const wide = Math.max(root.scrollWidth, ...canvases.map((c) => Math.round(c.getBoundingClientRect().right)));
    const tall = Math.max(root.scrollHeight, ...canvases.map((c) => Math.round(c.getBoundingClientRect().bottom)));
    const collapsed = !canvases.length && [...document.querySelectorAll('canvas')].some((c) => c.isConnected && getComputedStyle(c).display !== 'none' && (!c.width || !c.height));
    return {
      controls:!params.has('platform')?[]:[...document.querySelectorAll('button,a[href],input,select,textarea,[role=button]')].slice(0,150)
        .filter(n=>!n.disabled&&visible(n)&&getComputedStyle(n).visibility!=='hidden'&&getComputedStyle(n).pointerEvents!=='none')
        .map(n=>{const {left,top,right,bottom}=n.getBoundingClientRect();return {left,top,right,bottom};}),
      collapsed,
      blank: canvas !== 'drawn' && canvas !== 'unknown' && !text && !media,
      unsure: canvas === 'unknown' && !text && !media,
      overflowX: Math.max(0, wide - innerWidth),
      overflowY: Math.max(0, tall - innerHeight),
      width: innerWidth,
      height: innerHeight,
    };
  };

  const report = async () => {
    const view = await look();
    parent.postMessage({ __gamePublisher: 1, type: 'report', frame, found, view }, '*');
  };
  addEventListener('load', () => {
    parent.postMessage({ __gamePublisher: 1, type: 'loaded', frame }, '*');
    if (params.has('check')) setTimeout(report, 2200);
  });

  if (events) {
    const source = new EventSource(events);
    source.addEventListener('change', () => { parent.postMessage({ __gamePublisher: 1, type: 'refresh', frame }, '*'); location.reload(); });
  }
})();

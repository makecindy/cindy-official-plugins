// XD Games 公共游戏多语言 SDK（零依赖，独立页 / 外壳 iframe / 离线快照均可用）。
// 用法：在游戏 index.html 引入 <script src="../../sdk/i18n.js"></script>，再调用 xdI18n.ready / xdI18n.t(...)。
(function (root) {
  'use strict';

  var SUPPORTED_LOCALES = [
    'zh-CN', 'zh-TW', 'en', 'ja', 'ko', 'es', 'fr', 'de',
    'pt-BR', 'ru', 'id', 'th', 'vi', 'ar',
  ];
  var SUPPORTED_SET = Object.create(null);
  for (var i = 0; i < SUPPORTED_LOCALES.length; i++) {
    SUPPORTED_SET[SUPPORTED_LOCALES[i].toLowerCase()] = SUPPORTED_LOCALES[i];
  }
  var RTL_LANGS = { ar: true, he: true, fa: true, ur: true };
  var OPTIONAL_FETCH_TIMEOUT_MS = 2300;
  var BASE_FETCH_TIMEOUT_MS = 3000;
  // 基础语种（en / zh-CN）请求暂时失败（超时、断网、5xx）时：
  // - 慢请求到 3 秒时不立即中止首包，而是并发补发一次对冲请求，总计最多等 5.5 秒（与外壳一致），谁先到用谁；
  // - 快速失败（断网 / 5xx）仍按短退避重试一次；
  // - 仍拿不到就先用另一种基础语种顶着，并在后台按 HEAL_DELAYS_MS 继续重试，拿到后换回正确词表。404 不重试。
  var BASE_RETRY_DELAY_MS = 250;
  var BASE_RETRY_TIMEOUT_MS = 2500;
  var HEAL_DELAYS_MS = [1000, 3000, 8000, 20000];

  function isBaseLocale(lang) {
    return lang === 'en' || lang === 'zh-CN';
  }

  function normalizeTag(raw) {
    if (typeof raw !== 'string') return '';
    var cleaned = raw.trim().replace(/_/g, '-');
    if (!cleaned || !/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(cleaned)) return '';
    var parts = cleaned.split('-');
    var out = [parts[0].toLowerCase()];
    for (var j = 1; j < parts.length; j++) {
      var p = parts[j];
      if (p.length === 4) out.push(p[0].toUpperCase() + p.slice(1).toLowerCase());
      else if (p.length === 2 || /^\d{3}$/.test(p)) out.push(p.toUpperCase());
      else out.push(p.toLowerCase());
    }
    return out.join('-');
  }

  function resolveChain(raw) {
    var tag = normalizeTag(raw);
    if (!tag) return ['en'];
    var lower = tag.toLowerCase();
    var parts = lower.split('-');
    var base = parts[0];

    if (base === 'zh') {
      if (parts.indexOf('hans') >= 0) return ['zh-CN'];
      if (parts.indexOf('tw') >= 0 || parts.indexOf('hk') >= 0 || parts.indexOf('mo') >= 0 || parts.indexOf('hant') >= 0) {
        return ['zh-TW', 'en'];
      }
      return ['zh-CN'];
    }
    if (base === 'pt') return ['pt-BR', 'en'];
    if (base === 'en') return ['en'];
    if (base === 'in') return ['id', 'en'];
    if (SUPPORTED_SET[lower]) {
      var exact = SUPPORTED_SET[lower];
      return exact === 'en' ? ['en'] : [exact, 'en'];
    }
    if (SUPPORTED_SET[base]) {
      var canon = SUPPORTED_SET[base];
      return canon === 'en' ? ['en'] : [canon, 'en'];
    }
    return ['en'];
  }

  function resolveLocaleFromList(list) {
    if (!Array.isArray(list)) return 'en';
    for (var idx = 0; idx < list.length; idx++) {
      var tag = normalizeTag(list[idx]);
      if (!tag) continue;
      var chain = resolveChain(tag);
      // 如果列表里第一个有效项能命中支持的非英语语种或明确英语，直接返回；未识别语种则继续看列表后续
      var base = tag.toLowerCase().split('-')[0];
      if (base === 'zh' || base === 'pt' || base === 'en' || base === 'in' || SUPPORTED_SET[tag.toLowerCase()] || SUPPORTED_SET[base]) {
        return chain[0];
      }
    }
    return 'en';
  }

  function getQueryLang(search) {
    try {
      if (!search) return '';
      var v = new URLSearchParams(search).get('lang');
      return normalizeTag(v);
    } catch (e) {
      return '';
    }
  }

  function detectLang(win, explicit) {
    if (explicit) return resolveChain(explicit)[0];
    var w = win || (typeof window !== 'undefined' ? window : null);
    if (!w) return 'en';

    // 1. URL ?lang=
    try {
      var q = getQueryLang(w.location && w.location.search);
      if (q) return resolveChain(q)[0];
    } catch (e) {}

    // 2. 外壳 parent.xdI18n?.lang（或同源外壳 URL ?lang= 兼容兜底）
    try {
      if (w.parent && w.parent !== w) {
        var pLang = w.parent.xdI18n && w.parent.xdI18n.lang;
        if (typeof pLang === 'string' && pLang.trim()) return resolveChain(pLang)[0];
        var pq = getQueryLang(w.parent.location && w.parent.location.search);
        if (pq) return resolveChain(pq)[0];
      }
    } catch (e) {}

    // 3. navigator.languages / navigator.language
    try {
      var nav = w.navigator;
      if (nav) {
        var langs = Array.isArray(nav.languages) && nav.languages.length ? nav.languages : (nav.language ? [nav.language] : []);
        if (langs.length) return resolveLocaleFromList(langs);
      }
    } catch (e) {}

    return 'en';
  }

  function inferGameId(win) {
    try {
      var pathname = (win && win.location && win.location.pathname) || '';
      var m = /\/games\/([a-z0-9][a-z0-9-]{0,31}|_template)(?:\/|$)/i.exec(pathname);
      return m ? m[1] : '';
    } catch (e) {
      return '';
    }
  }

  function lookup(dict, key) {
    if (!dict || typeof dict !== 'object' || typeof key !== 'string') return undefined;
    if (Object.prototype.hasOwnProperty.call(dict, key) && typeof dict[key] === 'string') return dict[key];
    var parts = key.split('.');
    var cur = dict;
    for (var idx = 0; idx < parts.length; idx++) {
      if (!cur || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, parts[idx])) return undefined;
      cur = cur[parts[idx]];
    }
    return typeof cur === 'string' ? cur : undefined;
  }

  function interpolate(template, params) {
    if (!params || typeof params !== 'object') return template;
    return template.replace(/\{([a-zA-Z0-9_.-]+)\}/g, function (match, name) {
      return Object.prototype.hasOwnProperty.call(params, name) && params[name] !== undefined && params[name] !== null
        ? String(params[name])
        : match;
    });
  }

  function isRtl(lang) {
    var base = String(lang || '').toLowerCase().split('-')[0];
    return !!RTL_LANGS[base];
  }

  // ---------- Canvas 文本防爆框辅助 ----------
  function parseFontSpec(fontStr) {
    var str = String(fontStr || '16px sans-serif');
    var m = /^(.*?)(\d+(?:\.\d+)?)px\s+(.+)$/.exec(str.trim());
    if (!m) return { prefix: '', size: 16, family: str };
    return { prefix: m[1].trim(), size: parseFloat(m[2]), family: m[3].trim() };
  }

  function buildFont(weight, size, family) {
    var sz = Math.max(1, Math.round(size * 10) / 10);
    return (weight ? weight + ' ' : '') + sz + 'px ' + family;
  }

  function ellipsize(ctx, text, maxWidth) {
    var str = String(text ?? '');
    if (!Number.isFinite(maxWidth) || maxWidth <= 0) return str;
    if (ctx.measureText(str).width <= maxWidth) return str;
    var ell = '…';
    var chars = Array.from(str);
    var lo = 0, hi = chars.length;
    while (lo < hi) {
      var mid = (lo + hi + 1) >> 1;
      if (ctx.measureText(chars.slice(0, mid).join('') + ell).width <= maxWidth) lo = mid;
      else hi = mid - 1;
    }
    return lo > 0 ? chars.slice(0, lo).join('') + ell : ell;
  }

  /**
   * 按 maxWidth 自动缩小字号并设置 ctx.font；若降到 minSize 仍超宽则末尾加省略号。
   * 返回 { font, size, text, width, truncated }。
   */
  function fitText(ctx, text, maxWidth, opts) {
    opts = opts || {};
    var str = String(text ?? '');
    var parsed = parseFontSpec(ctx && ctx.font);
    var maxSize = Number.isFinite(opts.maxSize) ? opts.maxSize : parsed.size;
    var minSize = Number.isFinite(opts.minSize) ? opts.minSize : Math.max(10, Math.round(maxSize * 0.55));
    var weight = opts.fontWeight !== undefined ? String(opts.fontWeight) : parsed.prefix;
    var family = opts.fontFamily !== undefined ? String(opts.fontFamily) : parsed.family;
    var step = Number.isFinite(opts.step) && opts.step > 0 ? opts.step : 0.5;

    var size = maxSize;
    var font = buildFont(weight, size, family);
    ctx.font = font;
    var width = ctx.measureText(str).width;
    if (Number.isFinite(maxWidth) && maxWidth > 0 && width > maxWidth && maxSize > minSize) {
      // 先按比例估算，再微调保证不超宽
      var ratio = maxWidth / Math.max(1, width);
      size = Math.max(minSize, Math.min(maxSize, Math.floor((size * ratio) / step) * step));
      font = buildFont(weight, size, family);
      ctx.font = font;
      width = ctx.measureText(str).width;
      while (width > maxWidth && size > minSize) {
        size = Math.max(minSize, size - step);
        font = buildFont(weight, size, family);
        ctx.font = font;
        width = ctx.measureText(str).width;
      }
    }
    var outText = str;
    var truncated = false;
    if (Number.isFinite(maxWidth) && maxWidth > 0 && width > maxWidth && opts.ellipsis !== false) {
      outText = ellipsize(ctx, str, maxWidth);
      width = ctx.measureText(outText).width;
      truncated = outText !== str;
    }
    return { font: font, size: size, text: outText, width: width, truncated: truncated };
  }

  var CJK_RE = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;

  /**
   * 兼容 CJK 按字换行 + 拉丁文按词换行，可选限制 maxLines（超出行末尾加省略号）。
   */
  function wrapText(ctx, text, maxWidth, maxLines) {
    var str = String(text ?? '');
    if (!str) return [''];
    if (!Number.isFinite(maxWidth) || maxWidth <= 0) return str.split('\n');
    var paragraphs = str.split('\n');
    var lines = [];

    for (var p = 0; p < paragraphs.length; p++) {
      var para = paragraphs[p];
      if (!para) { lines.push(''); continue; }
      var tokens = [];
      var buf = '';
      var chars = Array.from(para);
      for (var c = 0; c < chars.length; c++) {
        var ch = chars[c];
        if (CJK_RE.test(ch)) {
          if (buf) { tokens.push(buf); buf = ''; }
          tokens.push(ch);
        } else if (/\s/.test(ch)) {
          if (buf) { tokens.push(buf); buf = ''; }
          tokens.push(ch);
        } else {
          buf += ch;
        }
      }
      if (buf) tokens.push(buf);

      var line = '';
      for (var t = 0; t < tokens.length; t++) {
        var tok = tokens[t];
        if (!line && /^\s+$/.test(tok)) continue;
        var cand = line + tok;
        if (ctx.measureText(cand).width <= maxWidth) {
          line = cand;
          continue;
        }
        if (line) {
          lines.push(line.replace(/\s+$/, ''));
          line = /^\s+$/.test(tok) ? '' : tok;
        } else {
          line = tok;
        }
        // 单个超长拉丁词硬折行
        while (line && ctx.measureText(line).width > maxWidth) {
          var lChars = Array.from(line);
          if (lChars.length <= 1) break;
          var cut = 1;
          while (cut < lChars.length && ctx.measureText(lChars.slice(0, cut + 1).join('')).width <= maxWidth) cut++;
          lines.push(lChars.slice(0, cut).join(''));
          line = lChars.slice(cut).join('');
        }
      }
      if (line) lines.push(line.replace(/\s+$/, ''));
    }

    if (Number.isInteger(maxLines) && maxLines > 0 && lines.length > maxLines) {
      var kept = lines.slice(0, maxLines);
      kept[maxLines - 1] = ellipsize(ctx, kept[maxLines - 1] + '…', maxWidth);
      return kept;
    }
    return lines.length ? lines : [''];
  }

  function drawFitText(ctx, text, x, y, maxWidth, opts) {
    opts = opts || {};
    var prevFont = ctx.font;
    var res = fitText(ctx, text, maxWidth, opts);
    if (opts.stroke) ctx.strokeText(res.text, x, y);
    ctx.fillText(res.text, x, y);
    if (opts.restoreFont) ctx.font = prevFont;
    return res;
  }

  // ---------- 实例创建 ----------
  function createI18n(options) {
    options = options || {};
    var win = options.window || (typeof window !== 'undefined' ? window : null);
    var doc = options.document || (win && win.document) || null;
    var fetchFn = options.fetch || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    var basePath = typeof options.basePath === 'string' ? options.basePath.replace(/\/?$/, '/') : 'locales/';
    var autoBasePath = typeof options.autoBasePath === 'string'
      ? options.autoBasePath.replace(/\/?$/, '/')
      : null;
    var gameId = typeof options.gameId === 'string' ? options.gameId : inferGameId(win);
    var inlineFallback = options.fallback && typeof options.fallback === 'object' ? options.fallback : null;

    var currentLang = detectLang(win, options.lang);
    var requestedLang = currentLang;
    var dictionaryLang = '';
    var primaryDict = null;
    var fallbackDicts = [];
    var cache = Object.create(null);
    var listeners = [];
    var loadSeq = 0;
    var activeLoad = null;
    var unloading = false;
    var destroyed = false;
    var activeControllers = [];
    var healLang = '';
    var healStep = 0;
    var healTimer = null;

    function readPresenceMap() {
      try {
        if (options.presenceMap && typeof options.presenceMap === 'object') return options.presenceMap;
        var el = doc && doc.querySelector && doc.querySelector('script[data-xd-i18n-map]');
        return el ? JSON.parse(el.textContent || '') : null;
      } catch (e) { return null; }
    }
    var presence = readPresenceMap();

    function canUsePresenceMap() {
      if (basePath !== 'locales/' || autoBasePath || !presence || presence.g !== gameId ||
          typeof presence.v !== 'string' || !/^[a-f0-9]{12}$/.test(presence.v) ||
          !Array.isArray(presence.h) || !Array.isArray(presence.a)) return false;
      try {
        var cards = win?.parent?.__feed?.cards;
        if (!cards) return true;
        var list = Array.from(cards.values());
        var card = list.find(c => c.fr?.contentWindow === win) || list.find(c => c.item?.game?.id === gameId);
        var bundle = card?.item?.game?.bundle;
        if (bundle?.i18nV && bundle.i18nV !== presence.v) return false;
        var pv = new URLSearchParams(win.location?.search).get('_xd_pv');
        if (pv !== null && bundle?.version && pv !== bundle.version) return false;
      } catch (e) { return false; }
      return true;
    }

    function abortInFlight() {
      ++loadSeq;
      if (activeLoad) readyPromise = null;
      var list = activeControllers.slice();
      activeControllers.length = 0;
      for (var c = 0; c < list.length; c++) {
        try { list[c].abort(); } catch (e) {}
      }
    }

    function autoUrlFor(lang) {
      if (autoBasePath) return autoBasePath + lang + '.json';
      if (!gameId || isBaseLocale(lang)) return null;
      return '../locales-auto/' + gameId + '/' + lang + '.json';
    }

    // transient: 请求没有拿到确定的答案（超时、断网、5xx / 408 / 429、响应读到一半断开），稍后重试可能成功；
    // 404 等明确的「没有这个文件」不算，词表文件本身不是合法 JSON 也不算。
    async function fetchJson(url, timeout) {
      if (unloading || destroyed) return { data: null, aborted: true };
      if (!url || !fetchFn) return { data: null, aborted: false };
      var controller = new AbortController();
      var timedOut = false;
      activeControllers.push(controller);
      var timer = setTimeout(function () {
        timedOut = true;
        controller.abort();
      }, timeout);
      try {
        var res = await fetchFn(url, { cache: 'default', signal: controller.signal });
        if (!res || !res.ok) {
          var status = res && Number(res.status);
          return { data: null, aborted: false, transient: status >= 500 || status === 408 || status === 429 };
        }
        var data = await res.json();
        return {
          data: data && typeof data === 'object' && !Array.isArray(data) ? data : null,
          aborted: false,
        };
      } catch (e) {
        var isAbort = !timedOut && (
          unloading ||
          destroyed ||
          (e && (e.name === 'AbortError' || e.code === 20))
        );
        return { data: null, aborted: isAbort, transient: !isAbort && !(e && e.name === 'SyntaxError') };
      } finally {
        clearTimeout(timer);
        var idx = activeControllers.indexOf(controller);
        if (idx >= 0) activeControllers.splice(idx, 1);
      }
    }

    async function loadSingleLang(lang, seq, timeoutMs) {
      if (Object.prototype.hasOwnProperty.call(cache, lang)) {
        return { data: cache[lang], aborted: false };
      }
      if (unloading || destroyed) return { data: null, aborted: true };
      var timeout = timeoutMs || (isBaseLocale(lang) ? BASE_FETCH_TIMEOUT_MS : OPTIONAL_FETCH_TIMEOUT_MS);
      var directUrl;
      if (!isBaseLocale(lang) && canUsePresenceMap() && presence.h.indexOf(lang) < 0 && presence.a.indexOf(lang) >= 0 &&
          (directUrl = autoUrlFor(lang))) {
        var direct = await fetchJson(directUrl, timeout);
        if (seq !== loadSeq) return { data: null, aborted: true };
        if (direct.data) { cache[lang] = direct.data; return direct; }
        if (direct.aborted || unloading || destroyed) return { data: null, aborted: true };
        if (!direct.transient) {
          var retryHand = await fetchJson(basePath + lang + '.json', timeout);
          if (seq !== loadSeq || unloading || destroyed) return { data: null, aborted: true };
          if (retryHand.data) { cache[lang] = retryHand.data; return retryHand; }
          return { data: null, aborted: !!retryHand.aborted, transient: !!retryHand.transient };
        }
        return { data: null, aborted: false, transient: true };
      }
      // 游戏手写词表优先，非基础语种缺失时走部署期自动翻译产物
      var hand = await fetchJson(basePath + lang + '.json', timeout);
      if (seq !== loadSeq) return { data: null, aborted: true };
      if (hand.data) {
        cache[lang] = hand.data;
        return hand;
      }
      if (hand.aborted || unloading || destroyed) return { data: null, aborted: true };
      var autoUrl = autoUrlFor(lang);
      if (autoUrl) {
        var auto = await fetchJson(autoUrl, timeout);
        if (seq !== loadSeq) return { data: null, aborted: true };
        if (auto.data) {
          cache[lang] = auto.data;
          return auto;
        }
        if (auto.aborted) return { data: null, aborted: true };
        return { data: null, aborted: false, transient: !!(hand.transient || auto.transient) };
      }
      return { data: null, aborted: false, transient: !!hand.transient };
    }

    // 基础主语种（zh-CN / en）慢请求超过 3 秒时不立即中止首包，而是并发补发一次对冲请求，
    // 总计最多等 5.5 秒（与外壳一致），谁先返回用谁并取消另一路；快速瞬时失败仍短退避重试一次。
    function loadPrimaryBaseLang(lang, seq) {
      if (Object.prototype.hasOwnProperty.call(cache, lang)) {
        return Promise.resolve({ data: cache[lang], aborted: false });
      }
      if (unloading || destroyed) return Promise.resolve({ data: null, aborted: true });
      if (!fetchFn) return Promise.resolve({ data: null, aborted: false });
      var url = basePath + lang + '.json';
      var totalTimeout = BASE_FETCH_TIMEOUT_MS + BASE_RETRY_TIMEOUT_MS;
      return new Promise(function (resolve) {
        var settled = false;
        var pending = 0;
        var hedged = false;
        var hedgeTimer = null;
        var retryTimer = null;
        var controllers = [];
        var anyTransient = false;

        function cleanup(winner) {
          if (hedgeTimer) { clearTimeout(hedgeTimer); hedgeTimer = null; }
          if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
          for (var c = 0; c < controllers.length; c++) {
            var ctrl = controllers[c];
            if (ctrl !== winner) {
              try { ctrl.abort(); } catch (e) {}
            }
            var idx = activeControllers.indexOf(ctrl);
            if (idx >= 0) activeControllers.splice(idx, 1);
          }
          controllers.length = 0;
        }

        function finish(res, winner) {
          if (settled) return;
          settled = true;
          cleanup(winner);
          resolve(res);
        }

        function startAttempt(timeoutMs, isFirst) {
          if (settled || seq !== loadSeq || unloading || destroyed) {
            if (!settled) finish({ data: null, aborted: true });
            return;
          }
          var controller = new AbortController();
          var timedOut = false;
          controllers.push(controller);
          activeControllers.push(controller);
          pending++;
          var timer = setTimeout(function () {
            timedOut = true;
            controller.abort();
          }, timeoutMs);
          Promise.resolve().then(function () {
            return fetchFn(url, { cache: 'default', signal: controller.signal });
          }).then(async function (res) {
            if (!res || !res.ok) {
              var status = res && Number(res.status);
              return { data: null, aborted: false, transient: status >= 500 || status === 408 || status === 429 };
            }
            var data = await res.json();
            return {
              data: data && typeof data === 'object' && !Array.isArray(data) ? data : null,
              aborted: false,
            };
          }).catch(function (e) {
            var isAbort = !timedOut && (
              unloading ||
              destroyed ||
              (e && (e.name === 'AbortError' || e.code === 20))
            );
            return { data: null, aborted: isAbort, transient: !isAbort && !(e && e.name === 'SyntaxError') };
          }).then(function (result) {
            clearTimeout(timer);
            pending--;
            if (settled) return;
            if (seq !== loadSeq) return finish({ data: null, aborted: true });
            if (result.data) {
              cache[lang] = result.data;
              return finish(result, controller);
            }
            if (result.transient) anyTransient = true;
            if (result.aborted || unloading || destroyed) {
              if (pending === 0) return finish({ data: null, aborted: true });
              return;
            }
            if (isFirst && !hedged && result.transient) {
              if (hedgeTimer) { clearTimeout(hedgeTimer); hedgeTimer = null; }
              hedged = true;
              retryTimer = setTimeout(function () {
                retryTimer = null;
                startAttempt(BASE_RETRY_TIMEOUT_MS, false);
              }, BASE_RETRY_DELAY_MS);
              return;
            }
            if (pending === 0) {
              finish({ data: null, aborted: false, transient: anyTransient });
            }
          });
        }

        hedgeTimer = setTimeout(function () {
          hedgeTimer = null;
          if (settled || hedged || seq !== loadSeq || unloading || destroyed) return;
          hedged = true;
          startAttempt(BASE_RETRY_TIMEOUT_MS, false);
        }, BASE_FETCH_TIMEOUT_MS);

        startAttempt(totalTimeout, true);
      });
    }

    async function loadLocale(targetLang, notify) {
      var seq = ++loadSeq;
      if (destroyed) return api;
      clearHealTimer();   // 新的加载接手；healLang 先留着：切换被取消、又回到这个语言时还要继续要
      var pendingLoad = { notify: notify };
      activeLoad = pendingLoad;
      if (unloading) return api;
      var chain = resolveChain(targetLang);
      var resolved = chain[0];
      // 依次准备：当前语种链 + 最终兜底 en / zh-CN
      var candidates = chain.slice();
      if (candidates.indexOf('en') < 0) candidates.push('en');
      if (candidates.indexOf('zh-CN') < 0) candidates.push('zh-CN');

      var loaded = [];
      var loadedLang = '';
      var aborted = false;
      var healTarget = '';
      if (isBaseLocale(resolved)) {
        // 基础语种优先仅请求主语种，命中后不再多发另一基础语种请求（避免单语游戏触发 en.json 404）。
        for (var b = 0; b < candidates.length; b++) {
          var baseRes = b === 0 ? await loadPrimaryBaseLang(candidates[b], seq) : await loadSingleLang(candidates[b], seq);
          if (seq !== loadSeq) return readyPromise || api;
          if (b === 0 && !baseRes.data && !baseRes.aborted && !unloading && !destroyed) {
            var autoUrl = autoUrlFor(candidates[b]);
            if (autoUrl) {
              var autoRes = await fetchJson(autoUrl, BASE_FETCH_TIMEOUT_MS);
              if (seq !== loadSeq) return readyPromise || api;
              if (autoRes.data) {
                cache[candidates[b]] = autoRes.data;
                baseRes = autoRes;
              } else if (autoRes.aborted) {
                baseRes = { data: null, aborted: true };
              } else {
                baseRes = { data: null, aborted: false, transient: !!(baseRes.transient || autoRes.transient) };
              }
            }
          }
          if (b === 0 && !baseRes.data && baseRes.transient) healTarget = resolved;
          if (baseRes.data) {
            loadedLang = candidates[b];
            loaded.push(baseRes.data);
            break;
          }
          if (baseRes.aborted || unloading || destroyed) {
            aborted = true;
            break;
          }
        }
      } else {
        // 非基础语种并行请求候选链，网络等待最多是单个语言的两次请求。
        var startedAt = Date.now();
        var pending = candidates.map(function (lang) { return loadSingleLang(lang, seq); });
        for (var k = 0; k < candidates.length; k++) {
          var res = await pending[k];
          if (seq !== loadSeq) return readyPromise || api;
          if (!k && !res.data && res.transient) {
            if (Date.now() - startedAt < OPTIONAL_FETCH_TIMEOUT_MS) res = await loadSingleLang(resolved, seq, BASE_RETRY_TIMEOUT_MS);
            if (seq !== loadSeq) return readyPromise || api;
            if (!res.data && res.transient) healTarget = resolved;
          }
          if (res.data) {
            if (!loaded.length) loadedLang = candidates[k];
            loaded.push(res.data);
            if (isBaseLocale(candidates[k])) break;
          } else if (res.aborted) {
            aborted = true;
          }
        }
      }

      activeLoad = null;
      if (!loaded.length) {
        readyPromise = null;
        if (aborted || unloading || destroyed) return api;
        if (!inlineFallback || primaryDict) throw new Error('Game locale dictionaries unavailable');
      }
      currentLang = resolved;
      dictionaryLang = loadedLang;
      primaryDict = loaded[0] || null;
      fallbackDicts = loaded.slice(1);
      syncDocument();
      // 想要的语种暂时没拿到、先用了另一种基础语种：后台继续要，拿到后换回来。
      healLang = healTarget;   // 这次提交的词表是借来的就记下要补的语种，不是就清掉
      healStep = 0;
      if (healTarget) scheduleHeal();
      if (pendingLoad.notify) notifyListeners();
      return api;
    }

    function notifyListeners() {
      var snapshot = listeners.slice();
      for (var idx = 0; idx < snapshot.length; idx++) {
        try { snapshot[idx](api.lang, api); } catch (e) {}
      }
    }

    function clearHealTimer() {
      if (healTimer) { clearTimeout(healTimer); healTimer = null; }
    }

    function stopHeal() {
      healLang = '';
      healStep = 0;
      clearHealTimer();
    }

    // 外部事件（联网、页面重新显示、外壳再次确认语言）：立即试一次，失败后重新按间隔继续试。
    function kickHeal() {
      healStep = 0;
      scheduleHeal(0);
    }

    function scheduleHeal(delay) {
      clearHealTimer();
      if (!healLang || destroyed) return;
      if (delay === undefined) {
        // 自动重试用完就不再排定时器，但 healLang 留着：后面联网、页面重新显示等事件还能触发恢复。
        if (healStep >= HEAL_DELAYS_MS.length) return;
        delay = HEAL_DELAYS_MS[healStep++];
      }
      healTimer = setTimeout(healLocale, delay);
    }

    async function healLocale() {
      healTimer = null;
      var lang = healLang;
      if (!lang || destroyed || unloading || activeLoad) return;
      var seq = loadSeq;
      var res = await loadSingleLang(lang, seq);
      // 期间有新的加载 / 切换 / 页面隐藏：那边会自己处理，这里不再插手。
      if (seq !== loadSeq || destroyed || lang !== healLang || lang !== currentLang) return;
      if (res.data) {
        healLang = '';
        healStep = 0;
        var previous = primaryDict;
        primaryDict = res.data;
        dictionaryLang = lang;
        if (isBaseLocale(lang)) fallbackDicts = [];
        else if (previous) fallbackDicts = [previous].concat(fallbackDicts);
        syncDocument();
        notifyListeners();
      } else if (res.transient) {
        scheduleHeal();
      } else if (!res.aborted) {
        stopHeal();
      }
    }

    function syncDocument() {
      if (!doc || !doc.documentElement) return;
      try {
        doc.documentElement.lang = currentLang;
        doc.documentElement.dir = isRtl(currentLang) ? 'rtl' : 'ltr';
      } catch (e) {}
    }

    function t(key, params) {
      var val = lookup(primaryDict, key);
      if (val === undefined) {
        for (var idx = 0; idx < fallbackDicts.length; idx++) {
          val = lookup(fallbackDicts[idx], key);
          if (val !== undefined) break;
        }
      }
      if (val === undefined && inlineFallback) {
        val = lookup(inlineFallback, key);
      }
      if (val === undefined) return String(key);
      return interpolate(val, params);
    }

    var numFormats = new Map();
    function fmtNum(n, fmtOpts) {
      var num = Number(n);
      if (!Number.isFinite(num)) return String(n ?? '');
      try {
        var key = currentLang + JSON.stringify(fmtOpts);
        var fmt = numFormats.get(key);
        if (fmt) numFormats.delete(key);
        else fmt = new Intl.NumberFormat(currentLang, fmtOpts);
        numFormats.set(key, fmt);
        if (numFormats.size > 16) numFormats.delete(numFormats.keys().next().value);
        return fmt.format(num);
      } catch (e) {
        return String(num);
      }
    }

    function onLocaleChange(fn) {
      if (typeof fn !== 'function') return function () {};
      listeners.push(fn);
      return function unsubscribe() {
        var idx = listeners.indexOf(fn);
        if (idx >= 0) listeners.splice(idx, 1);
      };
    }

    function applyDom(container) {
      var rootEl = container || doc;
      if (!rootEl || typeof rootEl.querySelectorAll !== 'function') return;
      syncDocument();
      var nodes = rootEl.querySelectorAll('[data-i18n]');
      for (var n = 0; n < nodes.length; n++) {
        var el = nodes[n];
        var key = el.getAttribute('data-i18n');
        if (key) el.textContent = t(key);
      }
      var arias = rootEl.querySelectorAll('[data-i18n-aria]');
      for (var a = 0; a < arias.length; a++) {
        var ael = arias[a];
        var akey = ael.getAttribute('data-i18n-aria');
        if (akey) ael.setAttribute('aria-label', t(akey));
      }
      var phs = rootEl.querySelectorAll('[data-i18n-placeholder]');
      for (var p = 0; p < phs.length; p++) {
        var pel = phs[p];
        var pkey = pel.getAttribute('data-i18n-placeholder');
        if (pkey) pel.setAttribute('placeholder', t(pkey));
      }
    }

    var readyPromise = null;
    function ensureReady() {
      if (!readyPromise) readyPromise = loadLocale(requestedLang, false);
      return readyPromise;
    }

    function setLocale(nextLang) {
      var resolved = resolveChain(nextLang)[0];
      // SDK 已经在取首屏词表时，宿主的同语言 init / locale 只需订阅本次结果。
      if (resolved === requestedLang && activeLoad && readyPromise) {
        activeLoad.notify = true;
        return readyPromise;
      }
      requestedLang = resolved;
      if (resolved === currentLang && primaryDict) {
        ++loadSeq;
        activeLoad = null;
        readyPromise = Promise.resolve(api);
        syncDocument();
        // 眼下用的是另一种语言顶着的词表（想要的还没拿到）：外壳再次确认语言时顺手立刻重试一次。
        if (healLang === resolved) kickHeal();
        return readyPromise;
      }
      readyPromise = loadLocale(resolved, true);
      return readyPromise;
    }

    function init(initOpts) {
      initOpts = initOpts || {};
      if (typeof initOpts.basePath === 'string' || typeof initOpts.autoBasePath === 'string' ||
          typeof initOpts.gameId === 'string') cache = Object.create(null);
      if (typeof initOpts.basePath === 'string') basePath = initOpts.basePath.replace(/\/?$/, '/');
      if (typeof initOpts.autoBasePath === 'string') autoBasePath = initOpts.autoBasePath.replace(/\/?$/, '/');
      if (typeof initOpts.gameId === 'string') gameId = initOpts.gameId;
      if (initOpts.fallback && typeof initOpts.fallback === 'object') inlineFallback = initOpts.fallback;
      if (initOpts.lang) requestedLang = resolveChain(initOpts.lang)[0];
      readyPromise = loadLocale(requestedLang, false);
      return readyPromise;
    }

    // 监听外壳发来的语言切换 / 初始化消息：postMessage({ __h: 1, type: 'locale', lang })
    var onMessage = function (e) {
      var m = e && e.data;
      if (!m || typeof m !== 'object') return;
      var fromHost = !!m.__h || (win && win.parent && win.parent !== win && e.source === win.parent);
      if (!fromHost) return;
      if (m.type === 'locale') {
        var next = m.lang || m.locale;
        if (typeof next === 'string' && next.trim()) setLocale(next).catch(function () {});
      } else if (m.type === 'init') {
        var initLang = m.lang || m.locale;
        if (typeof initLang === 'string' && initLang.trim()) setLocale(initLang).catch(function () {});
      }
    };
    var onOnline = function () {
      if (!readyPromise && !unloading && !destroyed) setLocale(requestedLang).catch(function () {});
      else if (healLang && !unloading && !destroyed) kickHeal();
    };
    var onPageHide = function () {
      unloading = true;
      abortInFlight();
    };
    var onPageShow = function () {
      if (!unloading) return;
      unloading = false;
      if (healLang) kickHeal();
      if (activeLoad || (!primaryDict && !readyPromise && options.autoLoad !== false && fetchFn)) {
        // 恢复首次加载或未完成的切换，刷新已渲染的文案。
        readyPromise = loadLocale(requestedLang, true);
        readyPromise.catch(function () {});
      }
    };
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('message', onMessage);
      win.addEventListener('online', onOnline);
      win.addEventListener('pagehide', onPageHide);
      win.addEventListener('pageshow', onPageShow);
    }

    var api = {
      // 作者用 lang 选内联中英文时，跟随实际加载的词表。格式化和方向仍按用户偏好。
      get lang() { return dictionaryLang === 'en' ? 'en' : currentLang; },
      get requestedLang() { return requestedLang; },
      get dictionaryLang() { return dictionaryLang; },
      get dir() { return isRtl(currentLang) ? 'rtl' : 'ltr'; },
      get ready() { return ensureReady(); },
      SUPPORTED_LOCALES: SUPPORTED_LOCALES.slice(),
      init: init,
      t: t,
      fmtNum: fmtNum,
      setLocale: setLocale,
      onLocaleChange: onLocaleChange,
      applyDom: applyDom,
      fitText: fitText,
      wrapText: wrapText,
      drawFitText: drawFitText,
      resolveChain: resolveChain,
      create: createI18n,
      destroy: function () {
        destroyed = true;
        stopHeal();
        abortInFlight();
        if (win && typeof win.removeEventListener === 'function') {
          win.removeEventListener('message', onMessage);
          win.removeEventListener('online', onOnline);
          win.removeEventListener('pagehide', onPageHide);
          win.removeEventListener('pageshow', onPageShow);
        }
        listeners.length = 0;
      },
    };

    if (options.autoLoad !== false && fetchFn) {
      ensureReady().catch(function () {});
    }
    return api;
  }

  var exported = {
    SUPPORTED_LOCALES: SUPPORTED_LOCALES.slice(),
    normalizeTag: normalizeTag,
    resolveChain: resolveChain,
    resolveLocaleFromList: resolveLocaleFromList,
    detectLang: detectLang,
    fitText: fitText,
    wrapText: wrapText,
    drawFitText: drawFitText,
    create: createI18n,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
  if (root && typeof root === 'object') {
    if (typeof window !== 'undefined' && root === window) {
      var instance = createI18n({ window: window, document: typeof document !== 'undefined' ? document : null });
      root.xdGameI18n = instance;
      if (!root.xdI18n) root.xdI18n = instance;
    } else {
      root.__xdGameI18n = exported;
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);

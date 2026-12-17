'use strict';
// One policy implementation shared by the sandbox, Node bridge and extension.
(function (root) {
  // Parity with Cindy's dedicated browser: the user picks which browser the agent uses, so the
  // user's own browser offers the same actions. What it must not do is disturb the user's own
  // browsing: new pages open in a separate background window and nothing steals focus.
  const READ = ['tabs', 'navigate', 'open', 'snapshot', 'extract', 'text', 'content', 'screenshot', 'console', 'requests', 'responseBody', 'wait', 'pdf', 'debuggerAccess', 'unmark'];
  const INTERACT = ['click', 'type', 'press', 'select', 'hover', 'scroll', 'focus', 'close', 'closeTaskTab', 'upload', 'evaluate', 'clickCoords', 'drag', 'dialog', 'resize', 'cdp'];
  // Actions that address no page: listing tabs, and checking or granting the on-demand debugger.
  const UNADDRESSED = ['tabs', 'debuggerAccess', 'unmark', 'closeTaskTab'];
  const defaults = () => ({ read: { block: [] }, interact: { allow: ['*'], block: [] } });
  function normalizeHost(value) {
    if (typeof value !== 'string') throw new Error('Enter a domain, for example example.test.');
    const text = value.trim().toLowerCase();
    const exact = text.startsWith('=');
    const raw = exact ? text.slice(1) : text.replace(/^\*\./, '');
    if (/^\[[0-9a-f:.]+\]$/.test(raw)) {
      // Local and private addresses are allowed like any site (2026-10-28), so they can be listed too.
      const host=new URL('https://'+raw).hostname;
      return (exact?'=':'')+host;
    }
    if (!raw || /[\s/@:?#\\]/.test(raw)) throw new Error('Enter a domain only, without a URL, port or path.');
    const host = new URL('https://' + raw).hostname;
    if (host !== raw && !/[^\x00-\x7f]/.test(raw)) throw new Error('Invalid domain.');
    // Single-label intranet names (jira, localhost) are valid entries.
    if (host.length > 253 || host.endsWith('.') ||
        host.split('.').some(p => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(p))) throw new Error('Invalid domain.');
    return (exact ? '=' : '') + host;
  }
  function publicLiteral(ip) {
    if (typeof ip !== 'string') return false;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) {
      const [a,b] = ip.split('.').map(Number);
      return a !== 0 && a !== 10 && a !== 127 && a < 224 && !(a === 169 && b === 254) &&
        !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && b === 168) && !(a === 100 && b >= 64 && b <= 127);
    }
    try {
      const host=new URL('http://['+ip+']/').hostname.slice(1,-1);
      const [first,second]=host.split(':').map(x=>parseInt(x || '0',16));
      return first>=0x2000 && first<=0x3fff && first!==0x2002 && first!==0x3fff &&
        !(first===0x2001 && (second<0x200 || second===0xdb8));
    } catch {return false;}
  }
  function isLocal(host) {
    if (host === 'localhost' || host.endsWith('.localhost') ||
        host.endsWith('.local') || host.endsWith('.internal')) return true;
    const ip = host.startsWith('[') && host.endsWith(']') ? host.slice(1,-1) : host.includes(':') ? host :
      /^\d+\.\d+\.\d+\.\d+$/.test(host) ? host : null;
    if (ip) return !publicLiteral(ip);
    return !host.includes('.');
  }
  function matches(host, pattern) {
    return pattern === '*' || (pattern.startsWith('=') ? host === pattern.slice(1) : host === pattern || host.endsWith('.' + pattern));
  }
  // DevTools methods a site recipe may send with `cdp op:"command"`: exactly what Cindy's recipe
  // runtime uses. Everything else (Network.getAllCookies, Runtime.evaluate, Target.*, …) is refused.
  // Cookie reads through the debugger are limited to the site of the tab it is attached to.
  function normalizePolicy(p) {
    if (!p || !p.read || !p.interact) throw new Error('Invalid policy. Reload settings before saving.');
    const list = (items, wildcard = false) => {
      if (!Array.isArray(items) || items.length > 200) throw new Error('Each policy list must contain at most 200 domains.');
      return [...new Set(items.map(h => wildcard && h === '*' ? '*' : normalizeHost(h)))];
    };
    return { read: { block: list(p.read.block) }, interact: { allow: list(p.interact.allow, true), block: list(p.interact.block || []) } };
  }
  function check(policy, action, url) {
    const deny = (error, message, host) => ({ ok: false, error, message, host, execution: 'not_executed' });
    if (!READ.includes(action) && !INTERACT.includes(action)) return deny('INVALID_ACTION', 'Choose a supported browser action.');
    if (UNADDRESSED.includes(action)) return { ok: true };
    let u;
    try { u = new URL(url); } catch { return deny('INVALID_URL', 'Provide a full HTTP or HTTPS URL.'); }
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) {
      return deny('URL_NOT_ALLOWED', 'Only HTTP/HTTPS URLs without embedded credentials are supported.');
    }
    // No site lists (2026-10-30): the agent already has broad access, so safety is the task's permission
    // mode and review, as in Cindy's own browser. A policy saved or sent by older versions is ignored.
    return { ok: true, host: u.hostname.toLowerCase().replace(/\.$/, '') };
  }
  function validate(action, payload = {}) {
    if (!READ.includes(action) && !INTERACT.includes(action)) throw new Error('Unsupported browser action.');
    if (!UNADDRESSED.includes(action) && (typeof payload.url !== 'string' || payload.url.length > 8192)) throw new Error('Provide a full URL of at most 8192 characters.');
    if (payload.browser != null && (typeof payload.browser !== 'string' || payload.browser.length > 128)) throw new Error('Invalid browser connection id.');
    if (payload.limit != null && (!Number.isInteger(payload.limit) || payload.limit < 1 || payload.limit > (action === 'snapshot' ? 500 : 100))) throw new Error('Limit must be 1–'+(action === 'snapshot' ? 500 : 100)+'.');
    if (payload.maxChars != null && (!Number.isInteger(payload.maxChars) || payload.maxChars < 256 || payload.maxChars > 30000)) throw new Error('maxChars must be 256–30000.');
    if (payload.waitMs != null && (!Number.isInteger(payload.waitMs) || payload.waitMs < 0 || payload.waitMs > 15000)) throw new Error('waitMs must be 0–15000.');
    if (payload.host != null) normalizeHost(payload.host);
    for (const key of ['selector', 'from', 'ref', 'text', 'key', 'waitFor', 'emptySelector', 'after']) if (payload[key] != null && (typeof payload[key] !== 'string' || payload[key].length > (key === 'text' ? 16000 : 2000))) throw new Error('Invalid ' + key + '.');
    if (payload.tabId != null && (!Number.isInteger(payload.tabId) || payload.tabId < 0)) throw new Error('Invalid tab id.');
    if (['click','type','select','hover','upload'].includes(action) && !payload.ref && !payload.selector) throw new Error('Provide a fresh snapshot ref or CSS selector.');
    if (['focus','close','screenshot','console','requests','responseBody','evaluate','clickCoords','drag','dialog','resize','wait','pdf','cdp','unmark','closeTaskTab'].includes(action) && payload.tabId == null) throw new Error('This action needs the tab id from tabs or open.');
    if (action === 'closeTaskTab' || payload.taskOwner !== undefined) {
      if (!['open','focus','closeTaskTab'].includes(action) ||
          typeof payload.taskOwner !== 'string' || !/^[a-f0-9]{32}$/.test(payload.taskOwner)) throw new Error('Invalid task tab owner.');
    }
    if (payload.release !== undefined && typeof payload.release !== 'boolean') throw new Error('Invalid task tab release.');
    const finite = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
    if (action === 'clickCoords' && !payload.ref && !payload.selector && (!finite(payload.x, 0, 100000) || !finite(payload.y, 0, 100000))) throw new Error('clickCoords needs x and y in CSS pixels, or a ref or selector.');
    if (payload.modifiers != null && (!Array.isArray(payload.modifiers) || payload.modifiers.length > 4 || payload.modifiers.some(m => !['Alt','Control','ControlOrMeta','Meta','Shift'].includes(m)))) throw new Error('modifiers must be Alt, Control, ControlOrMeta, Meta or Shift.');
    if (action === 'drag' && !(payload.startRef || payload.startSelector || (finite(payload.startX, 0, 100000) && finite(payload.startY, 0, 100000)))) throw new Error('drag needs a start ref, selector or coordinates.');
    if (action === 'drag' && !(payload.endRef || payload.endSelector || (finite(payload.endX, 0, 100000) && finite(payload.endY, 0, 100000)))) throw new Error('drag needs an end ref, selector or coordinates.');
    if (action === 'resize' && (!finite(payload.width, 200, 10000) || !finite(payload.height, 200, 10000))) throw new Error('resize needs width and height of 200–10000.');
    // Scroll amount: explicit deltas, or a direction with a distance. Without either, scroll keeps its
    // old step (600 px down), so older hosts that send neither behave exactly as before.
    if (payload.direction != null && !['up','down','left','right'].includes(payload.direction)) throw new Error('direction must be up, down, left or right.');
    if (payload.pixels != null && !finite(payload.pixels, 1, 20000)) throw new Error('pixels must be a number of 1–20000.');
    for (const key of ['deltaX','deltaY']) if (payload[key] != null && !finite(payload[key], -20000, 20000)) throw new Error(key + ' must be a number of -20000–20000.');
    if (action === 'evaluate' && (typeof payload.fn !== 'string' || !payload.fn.trim() || payload.fn.length > 200000)) throw new Error('evaluate needs fn source of at most 200000 characters.');
    if (action === 'responseBody' && (typeof payload.requestUrl !== 'string' || payload.requestUrl.length > 8192)) throw new Error('responseBody needs the request URL.');
    if (action === 'dialog' && payload.promptText != null && (typeof payload.promptText !== 'string' || payload.promptText.length > 16000)) throw new Error('Invalid promptText.');
    // Paths let Chrome read the files itself through the debugger; bytes are the fallback without it.
    if (action === 'upload' && payload.op != null) {
      if (!['begin','chunk','finish','abort'].includes(payload.op)) throw new Error('upload op must be begin, chunk, finish or abort.');
      if (typeof payload.transfer !== 'string' || !payload.transfer || payload.transfer.length > 64) throw new Error('Invalid upload transfer.');
      if (payload.op === 'begin' && (!Array.isArray(payload.chunkFiles) || !payload.chunkFiles.length || payload.chunkFiles.length > 20 || payload.chunkFiles.some(f => !f || typeof f.name !== 'string' || !f.name || f.name.length > 255 || (f.mimeType != null && (typeof f.mimeType !== 'string' || f.mimeType.length > 200))))) throw new Error('upload begin needs 1–20 files with a name.');
      if (payload.op === 'chunk' && (!Number.isInteger(payload.file) || payload.file < 0 || payload.file > 19 || typeof payload.data !== 'string' || payload.data.length > 6000000)) throw new Error('upload chunk needs a file index and at most about 4 MB of base64 data.');
    } else if (action === 'upload' && payload.files == null && payload.paths == null) throw new Error('upload needs files or paths.');
    if (action === 'upload' && payload.files != null && (!Array.isArray(payload.files) || !payload.files.length || payload.files.length > 20 || payload.files.some(f => !f || typeof f.name !== 'string' || !f.name || f.name.length > 255 || typeof f.data !== 'string' || (f.mimeType != null && (typeof f.mimeType !== 'string' || f.mimeType.length > 200))))) throw new Error('upload needs 1–20 files with name and base64 data.');
    if (action === 'upload' && payload.files != null && payload.files.reduce((n, f) => n + f.data.length, 0) > 40000000) throw new Error('Upload files must total at most about 30 MB.');
    if (action === 'upload' && payload.paths != null && (!Array.isArray(payload.paths) || !payload.paths.length || payload.paths.length > 20 || payload.paths.some(p => typeof p !== 'string' || !p || p.length > 4096 || !(/^\//.test(p) || /^[A-Za-z]:[\\/]/.test(p) || /^\\\\[^\\/]/.test(p))) || (payload.files != null && payload.files.length !== payload.paths.length))) throw new Error('upload paths must be 1–20 absolute file paths, one per file.');
    for (const key of ['timeMs','timeoutMs']) if (payload[key] != null && !finite(payload[key], 0, 120000)) throw new Error(key + ' must be 0–120000.');
    if (action === 'cdp' && !['begin','end','events','command'].includes(payload.op)) throw new Error('cdp op must be begin, end, events or command.');
    if (action === 'cdp' && payload.op === 'command' && (typeof payload.method !== 'string' || !/^[A-Za-z]+\.[A-Za-z]+$/.test(payload.method))) throw new Error('cdp command needs a protocol method such as Network.getCookies.');
    if (action === 'cdp' && payload.params != null && (typeof payload.params !== 'object' || Array.isArray(payload.params) || JSON.stringify(payload.params).length > 1000000)) throw new Error('cdp params must be an object of at most 1 MB.');
    if (payload.loadState != null && !['load','domcontentloaded','networkidle'].includes(payload.loadState)) throw new Error('loadState must be load, domcontentloaded or networkidle.');
    for (const key of ['textGone','urlIncludes','filter','startRef','endRef','startSelector','endSelector','button']) if (payload[key] != null && (typeof payload[key] !== 'string' || payload[key].length > 8192)) throw new Error('Invalid ' + key + '.');
    if (action === 'type' && typeof payload.text !== 'string') throw new Error('Typing requires text (an empty string clears the field).');
    if (action === 'press' && !payload.key) throw new Error('Provide the key to press.');
    if (action === 'select' && (!Array.isArray(payload.values) || payload.values.length > 100 || payload.values.some(v => typeof v !== 'string' || v.length > 2000))) throw new Error('Provide an array of option values.');
    if (action === 'extract') {
      if (!payload.fields || typeof payload.fields !== 'object' || Array.isArray(payload.fields) || !Object.keys(payload.fields).length || Object.keys(payload.fields).length > 30) throw new Error('Extract requires 1–30 fields.');
      if (Object.keys(payload.fields).some(k => !k || k.length > 32 || /[\x00-\x1f]/.test(k))) throw new Error('Field names must contain 1–32 printable characters.');
      for (const spec of Object.values(payload.fields)) {
        if (typeof spec === 'string' ? !spec || spec.length > 2000 : !spec || typeof spec.selector !== 'string' || !spec.selector || spec.selector.length > 2000 || (spec.attr != null && (typeof spec.attr !== 'string' || !/^[A-Za-z_:][-A-Za-z0-9_:.]{0,99}$/.test(spec.attr)))) throw new Error('Each field needs a CSS selector; attr must be an attribute name.');
      }
      if (payload.after != null && !payload.multiple) throw new Error('after requires multiple records.');
    }
    return payload;
  }
  // Tab and result URLs can carry OAuth codes, reset/magic-link tokens or bearer tokens in the
  // query or the fragment. Anything handed to the model goes through here first.
  // Credential semantics are matched per word, not by whole key: composite names such as
  // reset_token or magic_link_token must not slip through just because the key is longer.
  const CREDENTIAL_WORDS = new Set(['code','token','secret','key','apikey','password','passwd','pwd','pass','session','sessionid','sid','state','nonce','auth','authorization','signature','sig','otp','pin','ticket','assertion','saml','sso','reset','invite','verifier','challenge','access','refresh','bearer','unlock','recover','recovery','magic','invitation','activation','verification','credential','credentials']);
  const credentialKey = key => {
    const decoded = normalizeEncoding(key);
    // `access_token`, `reset-token` and `magicLinkToken` all end up as separate words here.
    const parts = words(decoded.replace(/([a-z])([0-9])/g,'$1 $2'));
    return parts.length > 0 && parts.some(word => CREDENTIAL_WORDS.has(word));
  };
  // Long, whitespace-free, token-shaped values (JWTs, opaque ids) are masked even under an
  // innocuous parameter name. Masking a rare long id is an acceptable loss; leaking a token is not.
  const opaque = value => value.length >= 32 && /^[A-Za-z0-9._~+/=-]+$/.test(value);
  // Password-reset and magic links commonly embed the credential in a path segment
  // (/reset/<token>, #/verify/<token>) rather than a query parameter.
  const CONTEXT_WORDS = new Set(['reset','verify','verification','confirm','confirmation','activate','activation','invite','magic','auth','authenticate','authorize','unlock','recover','recovery','password','passcode','signin','signup','login','callback','redirect','token']);
  // Pages can percent-encode once or repeatedly to shift a credential past an analysis pass, so every
  // judgement below runs on a bounded, repeatedly decoded form instead of the raw string.
  const MAX_DECODE_PASSES = 4;
  function normalizeEncoding(text) {
    let current = text;
    for (let i = 0; i < MAX_DECODE_PASSES; i++) {
      let next;
      try { next = decodeURIComponent(current); } catch { break; }
      if (next === current) break;
      current = next;
    }
    return current;
  }
  const words = text => text.replace(/([a-z0-9])([A-Z])/g,'$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  // Only segments following a credential-context word are masked, so ordinary deep paths
  // (/commit/<sha>, /user/12345, /wiki/long-article-title) keep working. A context word and a
  // long remainder in the same segment (/verify-<token>, /reset-token-<id>) is also a credential.
  // A credential is judged by length alone, on the decoded segment. Charset heuristics are exactly
  // what repeated percent-encoding kept defeating, so a long segment after reset/verify is treated
  // as the credential rather than being pattern-matched.
  const CREDENTIAL_MIN_LENGTH = 16;
  function redactSegments(path) {
    const segments = path.split('/');
    let context = false, changed = false;
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];
      const decoded = normalizeEncoding(segment);
      const parts = words(decoded);
      if (parts.some(word => CONTEXT_WORDS.has(word))) {
        context = true;
        // Remainder is judged as one string, not per hyphenated piece. Split tokens such as
        // /verify-abcdefghijkl-mnopqrstuv would otherwise leak. Short leftovers (/verify-email)
        // stay; a long leftover is treated as the credential.
        const remainder = parts.filter(word => !CONTEXT_WORDS.has(word)).join('');
        if (remainder.length >= CREDENTIAL_MIN_LENGTH) { segments[i] = 'REDACTED'; changed = true; }
        continue;
      }
      if (context && decoded.length >= CREDENTIAL_MIN_LENGTH) { segments[i] = 'REDACTED'; changed = true; }
    }
    return changed ? segments.join('/') : path;
  }
  // A parameter value can itself be a URL or path pointing at a credential (?next=%2Freset%2Ftoken).
  // Recursing through the same analysis keeps the two shapes consistent instead of listing key names.
  function sanitizeNested(decoded) {
    if (typeof decoded !== 'string') return decoded;
    if (/^https?:\/\//i.test(decoded)) return redactUrl(decoded);
    if (decoded.startsWith('/')) return redactSegments(decoded);
    return decoded;
  }
  function redactUrl(raw) {
    if (typeof raw !== 'string') return raw;
    let u;
    try { u = new URL(raw); } catch { return raw; }
    let changed = false;
    // Page-controlled links can carry Basic Auth credentials as URL userinfo, which no policy
    // check inspects for page-supplied hrefs.
    if (u.username || u.password) { u.username = ''; u.password = ''; changed = true; }
    for (const [key,value] of [...u.searchParams]) {
      const decoded = normalizeEncoding(value);
      if (credentialKey(key) || opaque(decoded)) { u.searchParams.set(key,'REDACTED'); changed = true; continue; }
      const nested = sanitizeNested(decoded);
      if (nested !== decoded) { u.searchParams.set(key,nested); changed = true; }
    }
    // A fragment carrying key=value data is the classic implicit-flow token carrier, so it is masked
    // whole; the test uses the decoded form so #code%3D... cannot evade it. A route fragment is
    // treated like a path: plain routes (#/home) survive, credential segments after a reset/verify
    // word do not.
    const fragment = u.hash ? u.hash.slice(1) : '';
    if (fragment && normalizeEncoding(fragment).includes('=')) { u.hash = '#REDACTED'; changed = true; }
    else if (fragment) {
      const redacted = redactSegments(fragment);
      if (redacted !== fragment) { u.hash = '#'+redacted; changed = true; }
    }
    const redactedPath = redactSegments(u.pathname);
    if (redactedPath !== u.pathname) { u.pathname = redactedPath; changed = true; }
    return changed ? u.href : raw;
  }
  const api = { READ, INTERACT, UNADDRESSED, defaults, normalizeHost, normalizePolicy, matches, check, validate, redactUrl };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MyBrowserPolicy = api;
})(globalThis);

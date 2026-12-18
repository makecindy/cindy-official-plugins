(function () {
  'use strict';

  const origGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, attrs) {
    if (type === 'webgl2' || type === 'webgl') {
      return origGetContext.call(this, type, Object.assign({}, attrs || {}, { preserveDrawingBuffer: true }));
    }
    return origGetContext.call(this, type, attrs);
  };

  let token = '';
  try {
    const hashParams = new URLSearchParams(location.hash.replace(/^#/, ''));
    token = hashParams.get('cindyBridge') || '';
    if (token) {
      hashParams.delete('cindyBridge');
      const nextHash = hashParams.toString();
      history.replaceState(null, '', location.pathname + location.search + (nextHash ? '#' + nextHash : ''));
    }
  } catch {}
  const shouldAutoStart = new URLSearchParams(location.search).get('autostart') !== '0';
  let autoStartAttempted = false;
  let ws = null;
  let shellQueue = Promise.resolve();

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  function findButton(label) {
    const buttons = Array.from(document.querySelectorAll('button'));
    return buttons.find(b => (b.textContent || '').trim() === label) || null;
  }

  function findCanvas() {
    const canvases = Array.from(document.querySelectorAll('canvas'));
    return canvases.find(c => c.width >= 300 && c.height >= 300 && !c.hidden) || canvases[0] || null;
  }

  function readBootState() {
    const text = document.body ? document.body.innerText || '' : '';
    if (findButton('Start')) return 'landing';
    if (/\bRunning\b/.test(text)) return 'running';
    if (/\bStarting\b/.test(text)) return 'starting';
    if (/no WebGL2|not supported|failed/i.test(text)) return 'error';
    return 'unknown';
  }

  function detectCapabilities() {
    let webgl2 = false;
    try {
      const c = document.createElement('canvas');
      webgl2 = !!origGetContext.call(c, 'webgl2');
    } catch {}
    const jspi = typeof WebAssembly !== 'undefined'
      && typeof WebAssembly.Suspending === 'function'
      && typeof WebAssembly.promising === 'function';
    return {
      crossOriginIsolated: Boolean(self.crossOriginIsolated),
      sharedArrayBuffer: typeof SharedArrayBuffer === 'function',
      webgl2,
      jspi,
    };
  }

  function readStatus() {
    const canvas = findCanvas();
    const termTextarea = document.querySelector('textarea[aria-label="Terminal"], textarea');
    const bodyText = document.body ? document.body.innerText || '' : '';
    return {
      bootState: readBootState(),
      ...detectCapabilities(),
      terminalReady: Boolean(termTextarea && /root@wasmdroid:/.test(bodyText)),
      canvasWidth: canvas ? canvas.width : 0,
      canvasHeight: canvas ? canvas.height : 0,
    };
  }

  async function ensureStarted(timeoutMs = 30000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const state = readBootState();
      if (state === 'running') return readStatus();
      if (state === 'landing') {
        const startBtn = findButton('Start');
        if (startBtn && !startBtn.disabled) startBtn.click();
      }
      await sleep(250);
    }
    return readStatus();
  }

  function readTerminalText() {
    const pre = Array.from(document.querySelectorAll('pre, [role="log"], .wterm, [class*="term"]'));
    let best = '';
    for (const el of pre) {
      const t = el.innerText || el.textContent || '';
      if (t.includes('root@wasmdroid:') && t.length > best.length) best = t;
    }
    if (best) return best;
    return document.body ? document.body.innerText || '' : '';
  }

  async function ensureTerminalReady(timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    let clicked = false;
    while (Date.now() < deadline) {
      const ta = document.querySelector('textarea[aria-label="Terminal"], textarea');
      if (ta && readTerminalText().includes('root@wasmdroid:')) return ta;
      if (!clicked) {
        const btn = findButton('Terminal');
        if (btn && !btn.disabled) { btn.click(); clicked = true; }
      }
      await sleep(250);
    }
    throw new Error('Built-in Android root terminal did not become ready in time.');
  }

  function sendTerminalLine(ta, text) {
    ta.focus();
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (nativeSetter) nativeSetter.call(ta, text);
    else ta.value = text;
    ta.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    ta.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
  }

  function runShell(command, timeoutMs = 20000) {
    const task = shellQueue.then(async () => {
      const ta = await ensureTerminalReady(Math.min(15000, timeoutMs));
      const id = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');
      const startMark = `__CS_${id}__`;
      const endMark = `__CE_${id}__`;
      const b64Cmd = btoa(unescape(encodeURIComponent(command)));
      const line = `printf '${startMark}'; (echo '${b64Cmd}' | base64 -d | sh) 2>&1 | base64 | tr -d '\\n'; printf '${endMark}\\n'`;
      sendTerminalLine(ta, line);

      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const raw = readTerminalText().replace(/\r?\n/g, '');
        const idxEnd = raw.lastIndexOf(endMark);
        if (idxEnd > 0) {
          const idxStart = raw.lastIndexOf(startMark, idxEnd);
          if (idxStart >= 0 && !raw.slice(idxStart, idxEnd).includes("printf '")) {
            const b64Out = raw.slice(idxStart + startMark.length, idxEnd).replace(/[^A-Za-z0-9+/=]/g, '');
            let stdout = '';
            if (b64Out) {
              try {
                const bin = atob(b64Out);
                const bytes = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                stdout = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
              } catch {
                stdout = b64Out;
              }
            }
            return { stdout };
          }
        }
        await sleep(150);
      }
      throw new Error('Shell command timed out inside lightweight Android.');
    });
    shellQueue = task.catch(() => {});
    return task;
  }

  async function captureScreenshot() {
    const canvas = findCanvas();
    if (!canvas) throw new Error('Android screen canvas is not ready.');
    await new Promise(resolve => requestAnimationFrame(() => resolve()));
    const dataUrl = canvas.toDataURL('image/png');
    const comma = dataUrl.indexOf(',');
    if (comma < 0) throw new Error('Failed to capture PNG from Android canvas.');
    return {
      pngBase64: dataUrl.slice(comma + 1),
      width: canvas.width,
      height: canvas.height,
    };
  }

  async function installStagedApk({ stageUrl, filename, timeoutMs = 90000 }) {
    const res = await fetch(stageUrl);
    if (!res.ok) throw new Error(`Failed to fetch staged APK (HTTP ${res.status}).`);
    const blob = await res.blob();
    const file = new File([blob], filename || 'app.apk', { type: 'application/vnd.android.package-archive' });
    const input = document.getElementById('apkfile');
    if (!input) throw new Error('wasmdroid #apkfile input not found.');
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));

    const deadline = Date.now() + timeoutMs;
    const initialText = document.body?.innerText || '';
    let sawInstalling = false;
    while (Date.now() < deadline) {
      const installingBtn = findButton('Installing…');
      if (installingBtn) sawInstalling = true;
      else if (sawInstalling) return { submitted: true, size: blob.size };
      const bodyText = document.body ? document.body.innerText || '' : '';
      if (bodyText !== initialText && /Installed and opened:|Installed:/i.test(bodyText)) return { submitted: true, size: blob.size };
      await sleep(250);
    }
    throw new Error('Installation result unknown. Check package info before retrying.');
  }

  async function uploadStagedFile({ stageUrl, filename, timeoutMs = 45000 }) {
    const res = await fetch(stageUrl);
    if (!res.ok) throw new Error(`Failed to fetch staged file (HTTP ${res.status}).`);
    const blob = await res.blob();
    const file = new File([blob], filename || 'media.bin');
    const input = document.getElementById('filesinput');
    if (!input) throw new Error('wasmdroid #filesinput input not found.');
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(Math.min(2000, timeoutMs));
    return { uploaded: true, size: blob.size };
  }

  async function savePhone(timeoutMs = 30000) {
    const btn = findButton('Save my phone');
    if (!btn) return { saved: false, reason: 'not-running' };
    btn.click();
    const startDeadline = Date.now() + Math.min(2000, timeoutMs);
    while (Date.now() < startDeadline) {
      if (findButton('Saving…') || btn.disabled) break;
      await sleep(50);
    }
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const doneBtn = findButton('Save my phone');
      if (!findButton('Saving…') && doneBtn && !doneBtn.disabled) return { saved: true };
      await sleep(250);
    }
    return { saved: false, timedOut: true };
  }

  async function handleRequest(msg) {
    const { method, params = {} } = msg;
    if (method === 'status') return readStatus();
    if (method === 'autostart') return ensureStarted(params.timeoutMs || 30000);
    if (method === 'screenshot') return captureScreenshot();
    if (method === 'shell') return runShell(params.command || '', params.timeoutMs || 20000);
    if (method === 'install_apk') return installStagedApk(params);
    if (method === 'upload_file') return uploadStagedFile(params);
    if (method === 'save_phone') return savePhone(params.timeoutMs || 30000);
    throw new Error(`Unknown bridge method: ${method}`);
  }

  function connect() {
    if (!token) return;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(`${proto}//${location.host}/cindy-bridge?token=${encodeURIComponent(token)}`);
    ws = socket;
    socket.addEventListener('open', () => {
      socket.send(JSON.stringify({ type: 'hello', status: readStatus() }));
    });
    socket.addEventListener('message', async ev => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (!msg || typeof msg.id !== 'string') return;
      try {
        const result = await handleRequest(msg);
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'reply', id: msg.id, ok: true, result }));
        }
      } catch (err) {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'reply', id: msg.id, ok: false, error: err?.message || String(err) }));
        }
      }
    });
    socket.addEventListener('close', () => {
      if (ws === socket) ws = null;
      setTimeout(connect, 1000);
    });
    socket.addEventListener('error', () => {
      try { socket.close(); } catch {}
    });
  }

  window.addEventListener('DOMContentLoaded', () => {
    connect();
    if (shouldAutoStart && !autoStartAttempted) {
      autoStartAttempted = true;
      const poll = setInterval(() => {
        const state = readBootState();
        if (state === 'running' || state === 'starting') { clearInterval(poll); return; }
        const btn = findButton('Start');
        if (btn && !btn.disabled) {
          btn.click();
          clearInterval(poll);
        }
      }, 300);
      setTimeout(() => clearInterval(poll), 15000);
    }
  });
})();

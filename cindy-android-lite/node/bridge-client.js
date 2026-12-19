(function () {
  'use strict';

  let token = '';
  try {
    const hashParams = new URLSearchParams(location.hash.replace(/^#/, ''));
    token = hashParams.get('cindyBridge') || '';
    const key = 'lite-bridge-' + new URLSearchParams(location.search).get('device');
    try {
      if (token) sessionStorage.setItem(key, token);
      else token = sessionStorage.getItem(key) || '';
    } catch {}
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
  let runCommand;
  let lastReport;
  let touching = false;
  let manualPointer = false;
  const capabilities = {
    crossOriginIsolated: Boolean(self.crossOriginIsolated),
    sharedArrayBuffer: typeof SharedArrayBuffer === 'function',
    jspi: typeof WebAssembly.Suspending === 'function' && typeof WebAssembly.promising === 'function',
  };
  globalThis.cindyAndroidReady = run => {
    runCommand = run;
    report();
  };

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  function findButton(label) {
    const buttons = Array.from(document.querySelectorAll('button'));
    return buttons.find(b => (b.textContent || '').trim() === label) || null;
  }

  function findCanvas() {
    return document.getElementById('fb');
  }

  function readBootState() {
    const runtime = globalThis.android;
    const stage = runtime?.state?.stage || '';
    if (runtime?.error || /failed|exited|stopped/i.test(stage)) return 'error';
    if (runtime?.marks?.touchable != null && runCommand) return 'running';
    if (findButton('Start')) return 'landing';
    return 'starting';
  }

  function readStatus() {
    const canvas = findCanvas();
    const facts = globalThis.android?.facts;
    const renderer = facts?.gpu?.renderer;
    return {
      ...capabilities, bootState: readBootState(), visible: !document.hidden,
      renderer, softwareRendering: renderer ? /swiftshader|llvmpipe|software/i.test(renderer) : undefined,
      cpus: facts?.cpus?.cpus, canvasWidth: canvas?.width, canvasHeight: canvas?.height,
    };
  }

  function report() {
    if (ws?.readyState !== WebSocket.OPEN) return;
    const status = readStatus();
    const serialized = JSON.stringify(status);
    if (lastReport === serialized) return;
    ws.send(JSON.stringify({ type: lastReport ? 'status' : 'hello', status }));
    lastReport = serialized;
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

  function runShell(command, timeoutMs = 20000) {
    const task = shellQueue.then(async () => {
      if (!runCommand) throw new Error('Android command channel is not ready.');
      const result = await runCommand(command, timeoutMs);
      return { stdout: String(result.stdout ?? ''), exitCode: result.exitCode };
    });
    shellQueue = task.catch(() => {});
    return task;
  }

  async function touch({ from, to = from, durationMs = 45 }) {
    const canvas = findCanvas();
    if (!canvas || touching || manualPointer || document.hidden) throw new Error('Bring the idle Android tab to the foreground before sending input.');
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) throw new Error('Android screen is hidden.');
    for (const [x, y] of [from, to]) {
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) {
        throw new Error('Coordinates are outside the Android screen.');
      }
    }
    const send = (type, progress) => {
      const x = from[0] + (to[0] - from[0]) * progress;
      const y = from[1] + (to[1] - from[1]) * progress;
      canvas.dispatchEvent(new PointerEvent(type, {
        pointerId: 781, pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true,
        button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1,
        clientX: rect.left + canvas.clientLeft + (x + 0.5) * canvas.clientWidth / canvas.width,
        clientY: rect.top + canvas.clientTop + (y + 0.5) * canvas.clientHeight / canvas.height,
      }));
    };
    touching = true;
    try {
      send('pointerdown', 0);
      const start = performance.now();
      if (to === from) await sleep(45);
      else {
        let fraction = 0;
        while (fraction < 1) {
          await sleep(16);
          fraction = Math.min(1, (performance.now() - start) / durationMs);
          send('pointermove', fraction);
        }
      }
    } finally {
      touching = false;
      send('pointerup', 1);
    }
    return { delivered: true };
  }

  function encode(canvas, type) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(blob => {
        if (!blob) return reject(new Error('Empty Android screenshot.'));
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Could not encode screenshot.'));
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.readAsDataURL(blob);
      }, type, 0.82);
    });
  }

  async function captureScreenshot({ compact }) {
    const canvas = findCanvas();
    if (!canvas?.width || !canvas.height) throw new Error('Android screen canvas is not ready.');
    let output = canvas;
    if (compact) {
      output = document.createElement('canvas');
      output.width = Math.min(540, canvas.width);
      output.height = Math.round(canvas.height * output.width / canvas.width);
      output.getContext('2d', { alpha: false }).drawImage(canvas, 0, 0, output.width, output.height);
    }
    const mimeType = compact ? 'image/jpeg' : 'image/png';
    return { data: await encode(output, mimeType), mimeType, width: output.width, height: output.height,
      screenWidth: canvas.width, screenHeight: canvas.height };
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
    const initialText = globalThis.android?.apk?.length ?? 0;
    let sawInstalling = false;
    while (Date.now() < deadline) {
      const installingBtn = findButton('Installing…');
      if (installingBtn) sawInstalling = true;
      else if (sawInstalling) return { submitted: true, size: blob.size };
      if (globalThis.android?.apk?.length > initialText && !installingBtn) return { submitted: true, size: blob.size };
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
    if (method === 'screenshot') return captureScreenshot(params);
    if (method === 'touch') return touch(params);
    if (method === 'button') {
      const key = params.button === 'home' ? 'row-home' : 'row-back';
      const button = document.getElementById(key);
      if (!button || button.disabled) throw new Error('Android navigation unavailable.');
      button.click();
      return { delivered: true };
    }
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
      lastReport = null;
      report();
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
    socket.addEventListener('close', event => {
      if (ws === socket) ws = null;
      if (event.code !== 1000 && event.code !== 1008) setTimeout(connect, 3000);
    });
    socket.addEventListener('error', () => {
      try { socket.close(); } catch {}
    });
  }

  window.addEventListener('DOMContentLoaded', () => {
    connect();
    const screen = findCanvas();
    screen?.addEventListener('pointerdown', e => { if (e.isTrusted) manualPointer = true; }, true);
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      screen?.addEventListener(type, e => { if (e.isTrusted) manualPointer = false; }, true);
    }
    document.addEventListener('visibilitychange', report);
    const log = document.getElementById('log');
    if (log) new MutationObserver(report).observe(log, { childList: true, characterData: true, subtree: true });
    const bootTimer = setInterval(() => {
      report();
      if (readBootState() === 'running' || readBootState() === 'error') clearInterval(bootTimer);
    }, 500);
    setTimeout(() => clearInterval(bootTimer), 90000);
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

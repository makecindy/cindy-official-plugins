/* CLI one-click installer, update check & safe self-upgrade controls (v0.5.0). */
(function () {
  'use strict';

  var CHANNEL_NAME = 'kimi-code-bridge';
  var channel = new BroadcastChannel(CHANNEL_NAME);
  var root = document.getElementById('cli-maintenance');
  var mirrorSel = document.getElementById('cli-mirror');
  var actionBtn = document.getElementById('cli-action');
  var statusEl = document.getElementById('cli-status');
  var progressBox = document.getElementById('cli-progress');
  var progressStep = document.getElementById('cli-progress-step');
  var progressPct = document.getElementById('cli-progress-percent');
  var progressBar = document.getElementById('cli-progress-bar');
  var progressFill = document.getElementById('cli-progress-fill');
  var progressDetail = document.getElementById('cli-progress-detail');
  var logBox = document.getElementById('cli-log');
  var logTitle = document.getElementById('cli-log-title');
  var logLines = document.getElementById('cli-log-lines');
  if (!root || !actionBtn) return;

  var WIN_ID = (typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function')
    ? crypto.randomUUID().slice(0, 8)
    : (Math.random().toString(36).slice(2, 10) + '-' + Date.now().toString(36));

  var COPY = {
    en: {
      install: 'Install Kimi CLI',
      installing: 'Installing…',
      installed: 'Installed {v}',
      mirrorCn: 'China (code.kimi.com)',
      mirrorGlobal: 'Global (code.kimi.ai)',
      check: 'Check updates',
      checking: 'Checking updates…',
      updateTo: 'Update to {v}',
      upgrading: 'Updating…',
      upToDate: 'Up to date',
      updated: 'Updated to {v}',
      npmHint: 'npm install — update with: {cmd}',
      installGuide: 'Manual install: {cmd}',
      logTitle: 'Details ({n})',
      failed: 'Failed: {msg}',
    },
    'zh-CN': {
      install: '一键安装 Kimi CLI',
      installing: '正在安装…',
      installed: '已安装 {v}',
      mirrorCn: '国内源（code.kimi.com）',
      mirrorGlobal: '国际源（code.kimi.ai）',
      check: '检查更新',
      checking: '正在检查更新…',
      updateTo: '更新到 {v}',
      upgrading: '正在更新…',
      upToDate: '已是最新',
      updated: '已更新到 {v}',
      npmHint: 'npm 安装，请运行：{cmd}',
      installGuide: '手动安装命令：{cmd}',
      logTitle: '日志详情（{n}）',
      failed: '失败：{msg}',
    },
  };

  var state = {
    phase: 'idle',
    currentVersion: null,
    latestVersion: null,
    updateAvailable: false,
    canSelfUpgrade: false,
    installHint: '',
    error: null,
    progress: null,
    logs: [],
  };
  var detectedKnown = false;
  var detectedAvailable = false;
  var detectedVersion = null;
  var detectedKind = null;
  var userPickedMirror = false;
  var mirrorVal = /^zh/i.test(document.documentElement.lang || '') ? 'mainland-cn' : 'global';
  var seq = 1;

  function lang() {
    return /^zh/i.test(document.documentElement.lang || '') ? 'zh-CN' : 'en';
  }
  function t(key, vars) {
    var s = (COPY[lang()] && COPY[lang()][key]) || COPY.en[key] || key;
    if (!vars) return s;
    return s.replace(/\{(\w+)\}/g, function (_, k) { return vars[k] !== undefined ? String(vars[k]) : ''; });
  }

  function syncMirrorOptions() {
    if (!mirrorSel) return;
    if (!userPickedMirror) {
      mirrorVal = lang() === 'zh-CN' ? 'mainland-cn' : 'global';
    }
    mirrorSel.replaceChildren();
    [
      ['mainland-cn', t('mirrorCn')],
      ['global', t('mirrorGlobal')],
    ].forEach(function (pair) {
      var opt = document.createElement('option');
      opt.value = pair[0];
      opt.textContent = pair[1];
      mirrorSel.appendChild(opt);
    });
    mirrorSel.value = mirrorVal;
  }

  function isInstallMode() {
    if (state.phase === 'installed') return false;
    if (detectedKnown) return !detectedAvailable;
    return false;
  }

  function render() {
    var isNpm = detectedKind === 'npm-mjs';
    var canUpgrade = !isNpm && (state.canSelfUpgrade || detectedAvailable);
    var curVersion = state.currentVersion || detectedVersion;
    root.hidden = false;
    syncMirrorOptions();

    var showInstall = isInstallMode();
    var waitingDetect = !detectedKnown && state.phase === 'idle';
    if (mirrorSel) {
      mirrorSel.hidden = (!showInstall && state.phase !== 'installing');
      mirrorSel.disabled = state.phase === 'installing';
    }

    if (state.phase === 'installing') {
      actionBtn.hidden = false;
      actionBtn.disabled = true;
      actionBtn.textContent = t('installing');
      statusEl.textContent = '';
    } else if (state.phase === 'checking') {
      actionBtn.hidden = false;
      actionBtn.disabled = true;
      actionBtn.textContent = t('checking');
      statusEl.textContent = '';
    } else if (state.phase === 'upgrading') {
      actionBtn.hidden = false;
      actionBtn.disabled = true;
      actionBtn.textContent = t('upgrading');
      statusEl.textContent = '';
    } else if (waitingDetect) {
      actionBtn.hidden = false;
      actionBtn.disabled = true;
      actionBtn.textContent = t('check');
      statusEl.textContent = '';
    } else if (showInstall) {
      actionBtn.hidden = false;
      actionBtn.disabled = false;
      actionBtn.textContent = t('install');
      if (state.phase === 'error' && state.error) {
        statusEl.textContent = t('failed', { msg: state.error }) + (state.installHint ? ' · ' + t('installGuide', { cmd: state.installHint }) : '');
      } else {
        statusEl.textContent = '';
      }
    } else if (isNpm) {
      actionBtn.hidden = false;
      actionBtn.disabled = false;
      actionBtn.textContent = t('check');
      statusEl.textContent = state.phase === 'error' && state.error
        ? t('failed', { msg: state.error })
        : (state.updateAvailable && state.installHint
          ? t('npmHint', { cmd: state.installHint })
          : (state.latestVersion && !state.updateAvailable ? t('upToDate') : ''));
    } else if (state.updateAvailable && canUpgrade && state.latestVersion) {
      actionBtn.hidden = false;
      actionBtn.disabled = false;
      actionBtn.textContent = t('updateTo', { v: state.latestVersion });
      // Keep error visible even while updateAvailable stays true.
      statusEl.textContent = (state.phase === 'error' && state.error) ? t('failed', { msg: state.error }) : '';
    } else if (canUpgrade) {
      actionBtn.hidden = false;
      actionBtn.disabled = false;
      actionBtn.textContent = t('check');
      statusEl.textContent = state.phase === 'installed'
        ? t('installed', { v: curVersion || state.latestVersion || '' })
        : state.phase === 'updated'
          ? t('updated', { v: curVersion || state.latestVersion || '' })
          : (state.phase === 'error' && state.error
            ? t('failed', { msg: state.error })
            : (state.latestVersion && !state.updateAvailable ? t('upToDate') : ''));
    } else {
      actionBtn.hidden = false;
      actionBtn.disabled = false;
      actionBtn.textContent = t('check');
      statusEl.textContent = state.phase === 'error' && state.error ? t('failed', { msg: state.error }) : '';
    }

    var showProgress = state.phase === 'upgrading' || state.phase === 'installing' || ((state.phase === 'updated' || state.phase === 'installed') && state.progress);
    progressBox.hidden = !showProgress;
    if (showProgress && state.progress) {
      progressStep.textContent = state.phase === 'installed'
        ? t('installed', { v: curVersion || '' })
        : state.phase === 'updated'
          ? t('updated', { v: curVersion || '' })
          : state.phase === 'installing'
            ? t('installing')
            : t('upgrading');
      var pct = typeof state.progress.percent === 'number' ? state.progress.percent : null;
      progressPct.textContent = pct !== null ? pct + '%' : '';
      progressBar.hidden = pct === null;
      if (pct !== null) {
        progressFill.style.width = Math.max(0, Math.min(100, pct)) + '%';
        progressBar.setAttribute('aria-valuenow', String(pct));
      }
      progressDetail.textContent = state.progress.detail || '';
    }

    var logs = Array.isArray(state.logs) ? state.logs : [];
    logBox.hidden = logs.length === 0;
    if (logs.length) {
      logTitle.textContent = t('logTitle', { n: logs.length });
      logLines.textContent = logs.join('\n');
    }
  }

  function request(op, extra) {
    channel.postMessage(Object.assign({
      type: 'cli-maintenance-request',
      op: op,
      reqId: 'cli-' + WIN_ID + '-' + Date.now() + '-' + (seq++),
    }, extra || {}));
  }

  if (mirrorSel) {
    mirrorSel.addEventListener('change', function () {
      userPickedMirror = true;
      mirrorVal = mirrorSel.value === 'global' ? 'global' : 'mainland-cn';
    });
  }

  actionBtn.addEventListener('click', function () {
    if (state.phase === 'checking' || state.phase === 'upgrading' || state.phase === 'installing') return;
    if (isInstallMode()) {
      request('install', { mirror: mirrorVal });
    } else if (detectedKind !== 'npm-mjs' && state.updateAvailable && (state.canSelfUpgrade || detectedAvailable)) {
      request('upgrade');
    } else {
      request('check');
    }
  });

  channel.onmessage = function (ev) {
    var msg = ev && ev.data;
    if (!msg) return;
    if (msg.type === 'locale-changed') {
      render();
      return;
    }
    if (msg.type === 'cli-state' && msg.state && typeof msg.state === 'object') {
      state = Object.assign({}, msg.state, {
        canSelfUpgrade: detectedKind === 'npm-mjs' ? false : Boolean(msg.state.canSelfUpgrade || detectedAvailable),
        currentVersion: msg.state.currentVersion || detectedVersion,
      });
      render();
      return;
    }
    if ((msg.type === 'detect-result' || msg.type === 'init-result') && msg.snapshot && msg.snapshot.result) {
      detectedKnown = true;
      detectedAvailable = Boolean(msg.snapshot.result.available);
      detectedVersion = msg.snapshot.result.version || null;
      detectedKind = msg.snapshot.result.kind || null;
      render();
    }
  };

  new MutationObserver(render).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  render();
  request('get');
})();

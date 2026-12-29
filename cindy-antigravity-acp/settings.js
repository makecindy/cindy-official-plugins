/*
 * Antigravity - settings page.
 * Shows the detection result and asks the logic page (main.js) to check again when
 * the page opens, becomes visible again, or the user clicks "Check again".
 * Detection and publishing live in main.js; this page only displays the result.
 * Accounts are added and managed in Cindy's Model Providers; this page only points there, with a
 * button that opens that page where Cindy offers it (POST /harnesses/open-settings).
 */
(function () {
  'use strict';

  var CHANNEL_NAME = 'cindy-antigravity-acp';
  var RESEND_INTERVAL_MS = 500;
  var MAX_SENDS = 20;
  var RESULT_TIMEOUT_MS = 45000;

  var STRINGS = {
    'zh-CN': {
      checking: '检测中…',
      ready: '可以使用',
      notInstalled: '未安装',
      notRunnable: '无法运行',
      customPathUnavailable: '路径不可用',
      notSignedIn: '未登录',
      checkFailed: '检测失败',
      version: '版本',
      path: '位置',
      unsupported: '当前版本的 Cindy 还不能使用插件提供的执行引擎，请更新 Cindy。',
      notEnabled: 'Cindy 还没有启用这个执行引擎。请在插件详情中确认插件权限后再检测。',
      publishFailed: function (status) {
        return '检测结果没能同步给 Cindy' + (status ? '（HTTP ' + status + '）' : '') + '，请稍后重新检测。';
      },
      backgroundOff: '插件后台没有运行，请确认插件已启用后再检测。',
      timeout: '检测没有完成，请重新检测。',
      detectFailed: function (text) { return '无法完成检测' + (text ? '：' + text : '。'); },
      foot: '模型、思考深度与工作模式来自 Antigravity。订阅额度用完时不会使用付费的 Google AI 积分。',
      accountsTitle: '账号',
      gatewayLabel: '通过 Enterprise Gateway 使用 Cindy 的 Gemini 连接',
      gatewayGuide: '需 agy 1.5.29 或更高版本。在模型供应商中为每个账号分别添加 Gemini 原生连接，填写地址和 API 密钥。新建任务时选对应供应商、型号和 Antigravity 引擎。关闭后使用 Gemini API 认证。此开关不改变本机 Google 登录。',
      gatewayManaged: '检测到系统管理配置。独立网关连接会被阻止，请使用原有的受管账号。',
      gatewayError: '认证模式未保存，请重新打开设置后重试。',
      accountsGuide: '账号在 Cindy 的「设置 → 模型供应商 → Antigravity」里添加和管理：可以登录多个 Google 账号，查看各自的用量，并设置任务怎样在账号之间分配。',
      accountsGuideSignedOut: '还没有已登录的账号。请到 Cindy 的「设置 → 模型供应商 → Antigravity」添加账号。',
      accountsLegacyLoginWarning: function (version) {
        return '当前 agy 版本（' + version + '）低于 1.6.0，添加或登录 Google 账号可能出现登录页黑屏或白屏，建议先在上方更新到 1.6.0 及以上版本。';
      },
      accountsOpen: '在模型供应商里管理',
      accountsOpenFailed: '没能直接打开，请按上面的路径在 Cindy 的设置里找到它。',
      customPath: '自定义路径',
      customPathPlaceholder: '留空自动检测 agy 可执行文件',
      customPathSave: '保存',
      customPathSaving: '保存中…',
      customPathReset: '恢复自动',
      customPathSaved: '已保存自定义路径。',
      customPathCleared: '已恢复自动检测。',
      customPathUnavailableNote: '当前自定义路径不可用，请修改路径或点「恢复自动」。',
      customPathErrors: {
        busy: '请等 CLI 安装或更新完成后再修改路径。',
        'not-absolute': '请填写有效的绝对路径。',
        'not-found': '找不到这个文件，请检查路径。',
        'not-executable': '这个文件不可执行，请检查权限。',
        'not-runnable': '找到了这个文件，但无法运行 agy --version。',
        'unsafe-path': '路径包含 Windows 批处理无法安全执行的字符。',
        'write-failed': '无法保存路径配置，请检查目录权限。',
        failed: '保存路径失败，请稍后重试。',
      },
    },
    en: {
      checking: 'Checking…',
      ready: 'Ready',
      notInstalled: 'Not installed',
      notRunnable: 'Can’t run',
      customPathUnavailable: 'Path unavailable',
      notSignedIn: 'Not signed in',
      checkFailed: 'Check failed',
      version: 'Version',
      path: 'Location',
      unsupported: 'This version of Cindy can’t use engines provided by plugins yet. Update Cindy to use Antigravity.',
      notEnabled: 'Cindy hasn’t enabled this engine yet. Confirm the plugin’s permissions in its details, then check again.',
      publishFailed: function (status) {
        return 'The result couldn’t be passed to Cindy' + (status ? ' (HTTP ' + status + ')' : '') + '. Check again later.';
      },
      backgroundOff: 'The plugin’s background page isn’t running. Make sure the plugin is enabled, then check again.',
      timeout: 'The check didn’t finish. Check again.',
      detectFailed: function (text) { return 'Couldn’t check' + (text ? ': ' + text : '.'); },
      foot: 'Models, reasoning levels and working modes come from Antigravity. Paid Google AI credits are never used when the subscription quota runs out.',
      accountsTitle: 'Accounts',
      gatewayLabel: 'Use Enterprise Gateway for Cindy Gemini connections',
      gatewayGuide: 'Requires agy 1.5.29 or later. Add a native Gemini connection with its URL and API key for each account in Model Providers. Select the provider, model and Antigravity engine for a new task. Turn off to use Gemini API authentication. This does not change Google sign-in.',
      gatewayManaged: 'System settings are present. Independent gateway connections are blocked. Use the managed account.',
      gatewayError: 'Could not save authentication mode. Reopen settings and try again.',
      accountsGuide: 'Add and manage accounts in Cindy under Settings → Model Providers → Antigravity: sign in to several Google accounts, see each one’s usage, and choose how tasks are shared between them.',
      accountsGuideSignedOut: 'No account is signed in yet. Add one in Cindy under Settings → Model Providers → Antigravity.',
      accountsLegacyLoginWarning: function (version) {
        return 'Installed agy ' + version + ' is older than 1.6.0. Signing in to a Google account may open a blank browser page; update to 1.6.0 or newer above first.';
      },
      accountsOpen: 'Manage in Model Providers',
      accountsOpenFailed: 'Couldn’t open it from here. Follow the path above in Cindy’s settings.',
      customPath: 'Custom path',
      customPathPlaceholder: 'Leave blank to auto-detect agy',
      customPathSave: 'Save',
      customPathSaving: 'Saving…',
      customPathReset: 'Auto-detect',
      customPathSaved: 'Custom path saved.',
      customPathCleared: 'Switched back to auto-detect.',
      customPathUnavailableNote: 'The configured custom path is unavailable. Update it or switch back to auto-detect.',
      customPathErrors: {
        busy: 'Wait for the CLI install or update to finish before changing the path.',
        'not-absolute': 'Enter a valid absolute path to the agy executable.',
        'not-found': 'File not found. Check the path and try again.',
        'not-executable': 'This file is not executable. Check its permissions.',
        'not-runnable': 'This file was found, but agy --version could not run.',
        'unsafe-path': 'This path contains characters cmd.exe cannot run safely.',
        'write-failed': 'Could not save the path configuration.',
        failed: 'Could not save the custom path. Try again.',
      },
    },
  };

  var locale = 'en';
  var t = STRINGS.en;
  var channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null;
  var renderMaintenance = window.createCliMaintenance(channel, requestDetect, 'recheck');
  var snapshot = null;
  var error = null;
  var pending = null;
  var customPathPending = null;
  var customPathDirty = false;
  var customPathNote = null;
  var cliBusy = false;
  /** Cindy can open the engine's page in Model Providers for this page (see probeOpenProviders). */
  var canOpenProviders = false;
  var openProvidersFailed = false;

  function $(id) {
    return document.getElementById(id);
  }

  function show(id, visible) {
    $(id).hidden = !visible;
  }

  function loadLocale() {
    return fetch('/app-context')
      .then(function (response) { return response.ok ? response.json() : null; })
      .then(function (body) {
        var context = body && body.context;
        locale = context && (context.uiLocale || context.locale) === 'zh-CN' ? 'zh-CN' : 'en';
      })
      .catch(function () { /* keep the current language */ })
      .then(function () {
        t = STRINGS[locale];
        document.documentElement.lang = locale;
        render();
      });
  }

  function wake() {
    return fetch('/wake')
      .then(function (response) { return response.ok ? response.json() : null; })
      .then(function (body) { return body && typeof body.state === 'string' ? body.state : null; })
      .catch(function () { return null; });
  }

  function noteFor(currentError, publish) {
    if (currentError) {
      if (currentError.key === 'detectFailed') return t.detectFailed(currentError.text);
      return t[currentError.key];
    }
    if (!publish || publish.status === 'published') return '';
    if (publish.status === 'unsupported') return t.unsupported;
    if (publish.status === 'not-enabled') return t.notEnabled;
    return t.publishFailed(publish.httpStatus);
  }

  function render() {
    var result = snapshot && snapshot.result;
    renderMaintenance(error ? null : result, locale, !!pending);
    var badge = $('badge');
    var label = t.checking;
    var tone = 'neutral';
    // No signed-in account could list the models: accounts are added in Cindy's Model Providers.
    var signIn = Boolean(result && result.available && snapshot.signInRequired);
    if (result) {
      if (signIn) {
        label = t.notSignedIn;
        tone = 'warning';
      } else if (result.available) {
        label = t.ready;
        tone = 'success';
      } else if (result.reason === 'not-runnable') {
        label = t.notRunnable;
        tone = 'error';
      } else if (result.reason === 'custom-path-unavailable') {
        label = t.customPathUnavailable;
        tone = 'error';
      } else {
        label = t.notInstalled;
      }
    } else if (!pending && error) {
      label = t.checkFailed;
      tone = 'error';
    }
    badge.textContent = label;
    badge.setAttribute('data-tone', tone);

    var hasPath = Boolean(result && result.path);
    $('label-version').textContent = t.version;
    $('version').textContent = (result && result.version) || '—';
    $('label-path').textContent = t.path;
    $('path').textContent = (result && result.path) || '';
    show('label-path', hasPath);
    show('path', hasPath);

    var needsInstall = Boolean(result && !result.available);

    $('detail').textContent = (result && !result.available && result.detail) || '';
    show('detail', Boolean(needsInstall && result.detail));

    var note = noteFor(error, snapshot && snapshot.publish);
    $('note').textContent = note || '';
    $('note').setAttribute('data-tone', error ? 'error' : 'neutral');
    show('note', Boolean(note));

    $('foot').textContent = t.foot;
    renderCustomPath();
    renderAccountsGuide(signIn);
  }

  function customPathNoteText(note) {
    if (!note) return '';
    if (note.key === 'saved') return t.customPathSaved;
    if (note.key === 'cleared') return t.customPathCleared;
    if (note.key === 'unavailable') return t.customPathUnavailableNote;
    var base = t.customPathErrors[note.key] || t[note.key] || t.customPathErrors.failed;
    return note.detail ? base + ' (' + note.detail + ')' : base;
  }

  function renderCustomPath() {
    var result = snapshot && snapshot.result;
    var activeCustom = (result && result.customPath) || '';
    var configured = Boolean(result && (result.customPath || result.customPathConfigured));
    $('label-custom-path').textContent = t.customPath;
    var input = $('custom-path-input');
    input.placeholder = t.customPathPlaceholder;
    if (!customPathDirty && !customPathPending) input.value = activeCustom;
    var locked = Boolean(customPathPending) || cliBusy;
    input.disabled = locked;
    var currentVal = (input.value || '').trim();
    var unchanged = currentVal === activeCustom && !(configured && !activeCustom);
    var saveBtn = $('custom-path-save');
    saveBtn.textContent = customPathPending ? t.customPathSaving : t.customPathSave;
    saveBtn.disabled = locked || unchanged;
    var resetBtn = $('custom-path-reset');
    resetBtn.textContent = t.customPathReset;
    resetBtn.disabled = locked;
    show('custom-path-reset', configured);
    var activeNote = customPathNote || (result && result.reason === 'custom-path-unavailable' ? { key: 'unavailable', tone: 'error' } : null);
    var noteEl = $('custom-path-note');
    noteEl.textContent = customPathNoteText(activeNote);
    noteEl.setAttribute('data-tone', activeNote && activeNote.tone === 'error' ? 'error' : 'neutral');
    show('custom-path-note', Boolean(activeNote));
  }

  function isLegacyLoginVersion(version) {
    if (typeof version !== 'string') return false;
    var match = /(\d+)\.(\d+)\.(\d+)/.exec(version);
    if (!match) return false;
    var major = Number(match[1]);
    var minor = Number(match[2]);
    return major < 1 || (major === 1 && minor < 6);
  }

  /** Accounts live in Cindy's Model Providers; shown only while agy is installed and runs. */
  function renderAccountsGuide(signInRequired) {
    var available = Boolean(snapshot && snapshot.result && snapshot.result.available);
    show('accounts-guide', available);
    if (!available) return;
    $('accounts-guide-title').textContent = t.accountsTitle;
    $('accounts-guide-text').textContent = signInRequired ? t.accountsGuideSignedOut : t.accountsGuide;
    if ($('accounts-legacy-note')) {
      var version = snapshot.result.version;
      var legacy = isLegacyLoginVersion(version);
      $('accounts-legacy-note').textContent = legacy ? t.accountsLegacyLoginWarning(version) : '';
      show('accounts-legacy-note', legacy);
    }
    if ($('gateway-mode')) {
      $('gateway-label').textContent = t.gatewayLabel;
      $('gateway-guide').textContent = t.gatewayGuide;
      if (!gatewayPending) {
        $('gateway-mode').disabled = !channel;
        $('gateway-mode').checked = snapshot.result.gatewayMode === 'gateway';
        $('gateway-status').textContent = gatewayFailed ? t.gatewayError
          : snapshot.result.systemSettings ? t.gatewayManaged : '';
        show('gateway-status', Boolean($('gateway-status').textContent));
      }
    }
    $('accounts-guide-text').setAttribute('data-tone', signInRequired ? 'warning' : 'neutral');
    $('accounts-open').textContent = t.accountsOpen;
    show('accounts-open', canOpenProviders);
    $('accounts-open-note').textContent = t.accountsOpenFailed;
    show('accounts-open-note', openProvidersFailed);
  }

  var OPEN_PROVIDERS_PATH = '/harnesses/open-settings';

  /**
   * A Cindy that opens the engine's settings answers a GET here with 405 (it only takes POST); an
   * older one, a phone or a remote view has no such path (404), and the page keeps the text alone.
   */
  function probeOpenProviders() {
    return fetch(OPEN_PROVIDERS_PATH)
      .then(function (response) { canOpenProviders = Boolean(response) && response.status === 405; })
      .catch(function () { canOpenProviders = false; })
      .then(render);
  }

  /** Asks Cindy to show Antigravity in Settings → Model Providers; Cindy only does so right after a click. */
  function openProviders() {
    fetch(OPEN_PROVIDERS_PATH, { method: 'POST', body: JSON.stringify({ id: 'agy' }) })
      .then(function (response) { return Boolean(response) && response.ok === true; }, function () { return false; })
      .then(function (opened) {
        openProvidersFailed = !opened;
        render();
      });
  }

  function settle(state, nextSnapshot, errorKey) {
    if (pending !== state) return;
    pending = null;
    clearInterval(state.resend);
    clearTimeout(state.deadline);
    if (nextSnapshot) {
      snapshot = nextSnapshot.result || !snapshot ? nextSnapshot : { ...snapshot, checkedAt: nextSnapshot.checkedAt };
      error = nextSnapshot.ok ? null : { key: 'detectFailed', text: nextSnapshot.error };
    } else {
      error = { key: errorKey };
    }
    render();
  }

  function requestDetect() {
    if (pending) return;
    var state = {
      reqId: 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10),
      acked: false,
      sends: 0,
      resend: null,
      deadline: null,
    };
    pending = state;
    render();
    if (!channel) {
      settle(state, null, 'backgroundOff');
      return;
    }
    state.deadline = setTimeout(function () { settle(state, null, 'timeout'); }, RESULT_TIMEOUT_MS);
    var send = function () {
      if (pending !== state || state.acked) return;
      if (state.sends >= MAX_SENDS) {
        settle(state, null, 'backgroundOff');
        return;
      }
      state.sends += 1;
      channel.postMessage({ type: 'detect-request', reqId: state.reqId });
    };
    // The logic page is resident, but wake it in case it was restarted; /wake is idempotent.
    wake().then(function (wakeState) {
      if (pending !== state) return;
      if (wakeState === 'off' || wakeState === 'fused') {
        settle(state, null, 'backgroundOff');
        return;
      }
      send();
      // Bounded resend until main.js acknowledges (it may still be loading); not polling.
      state.resend = setInterval(send, RESEND_INTERVAL_MS);
    });
  }

  function settleCustomPath(state, message, fallbackErrorKey) {
    if (customPathPending !== state) return;
    customPathPending = null;
    clearInterval(state.resend);
    clearTimeout(state.deadline);
    if (message && message.ok && message.snapshot && typeof message.snapshot === 'object') {
      snapshot = message.snapshot;
      error = message.snapshot.ok ? null : { key: 'detectFailed', text: message.snapshot.error };
      customPathDirty = false;
      var saved = Boolean(message.snapshot.result && message.snapshot.result.customPath);
      customPathNote = { key: saved ? 'saved' : 'cleared', tone: 'neutral' };
      render();
      return;
    }
    var code = (message && message.error) || fallbackErrorKey || 'failed';
    customPathNote = { key: code, detail: message && message.detail, tone: 'error' };
    renderCustomPath();
  }

  function requestCustomPath(rawPath) {
    if (customPathPending) return;
    var state = {
      reqId: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10),
      path: typeof rawPath === 'string' ? rawPath : '',
      acked: false,
      sends: 0,
      resend: null,
      deadline: null,
    };
    customPathPending = state;
    customPathNote = null;
    renderCustomPath();
    if (!channel) {
      settleCustomPath(state, null, 'backgroundOff');
      return;
    }
    state.deadline = setTimeout(function () { settleCustomPath(state, null, 'timeout'); }, RESULT_TIMEOUT_MS);
    var send = function () {
      if (customPathPending !== state || state.acked) return;
      if (state.sends >= MAX_SENDS) {
        settleCustomPath(state, null, 'backgroundOff');
        return;
      }
      state.sends += 1;
      channel.postMessage({ type: 'custom-path-request', reqId: state.reqId, path: state.path });
    };
    wake().then(function (wakeState) {
      if (customPathPending !== state) return;
      if (wakeState === 'off' || wakeState === 'fused') {
        settleCustomPath(state, null, 'backgroundOff');
        return;
      }
      send();
      state.resend = setInterval(send, RESEND_INTERVAL_MS);
    });
  }

  if (channel) {
    channel.onmessage = function (event) {
      var data = event && event.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'detect-ack') {
        if (pending && data.reqId === pending.reqId) {
          pending.acked = true;
          clearInterval(pending.resend);
        }
        return;
      }
      if (data.type === 'detect-result' && data.snapshot && typeof data.snapshot === 'object') {
        if (pending && data.reqId === pending.reqId) {
          settle(pending, data.snapshot);
        } else if (!pending && data.snapshot.result) {
          // Another open settings view asked; its fresh result is valid here too.
          snapshot = data.snapshot;
          error = data.snapshot.ok ? null : { key: 'detectFailed', text: data.snapshot.error };
          render();
        }
        return;
      }
      if (data.type === 'gateway-mode-ack' && gatewayPending && data.reqId === gatewayPending.id) {
        clearInterval(gatewayPending.resend);
        return;
      }
      if (data.type === 'gateway-mode-result' && gatewayPending && data.reqId === gatewayPending.id) {
        clearInterval(gatewayPending.resend);
        clearTimeout(gatewayPending.timer);
        gatewayPending = null;
        gatewayFailed = !data.ok;
        if (data.ok && snapshot?.result) snapshot.result.gatewayMode = data.mode;
        render();
        return;
      }
      if (data.type === 'custom-path-ack') {
        if (customPathPending && data.reqId === customPathPending.reqId) {
          customPathPending.acked = true;
          clearInterval(customPathPending.resend);
        }
        return;
      }
      if (data.type === 'cli-state') {
        cliBusy = Boolean(data.active && data.action !== 'check');
        renderCustomPath();
        return;
      }
      if (data.type === 'custom-path-result') {
        if (customPathPending && data.reqId === customPathPending.reqId) {
          settleCustomPath(customPathPending, data);
        } else if (data.ok && data.snapshot && data.snapshot.result) {
          // Saved from another window: that is the current state, even while a save of our own waits for its answer.
          snapshot = data.snapshot;
          error = data.snapshot.ok ? null : { key: 'detectFailed', text: data.snapshot.error };
          if (!customPathPending) customPathDirty = false;
          render();
        }
        return;
      }
      if (data.type === 'locale-changed') loadLocale();
    };
  }

  $('custom-path-input').addEventListener('input', function () {
    customPathDirty = true;
    customPathNote = null;
    renderCustomPath();
  });
  $('custom-path-input').addEventListener('keydown', function (event) {
    if (event && event.key === 'Enter' && !event.isComposing && !$('custom-path-save').disabled) {
      requestCustomPath($('custom-path-input').value || '');
    }
  });
  $('custom-path-save').addEventListener('click', function () {
    if (!$('custom-path-save').disabled) requestCustomPath($('custom-path-input').value || '');
  });
  $('custom-path-reset').addEventListener('click', function () {
    if ($('custom-path-reset').disabled) return;
    $('custom-path-input').value = '';
    customPathDirty = false;
    requestCustomPath('');
  });

  var gatewayPending = null;
  var gatewayFailed = false;
  if ($('gateway-mode')) $('gateway-mode').addEventListener('change', function () {
    if (!channel || gatewayPending) return;
    $('gateway-mode').disabled = true;
    var id = crypto.randomUUID();
    var mode = $('gateway-mode').checked ? 'gateway' : 'api';
    var state = { id: id, sends: 0 };
    gatewayPending = state;
    function fail() {
      if (gatewayPending !== state) return;
      clearInterval(state.resend);
      clearTimeout(state.timer);
      gatewayPending = null;
      gatewayFailed = true;
      render();
    }
    function send() {
      if (gatewayPending !== state) return;
      if (state.sends++ >= MAX_SENDS) return fail();
      channel.postMessage({ type: 'gateway-mode-request', reqId: id, mode: mode });
    }
    state.timer = setTimeout(fail, 12000);
    wake().then(function (status) {
      if (gatewayPending !== state) return;
      if (status === 'off' || status === 'fused') return fail();
      state.resend = setInterval(send, RESEND_INTERVAL_MS);
      send();
    }).catch(fail);
  });

  $('accounts-open').addEventListener('click', openProviders);

  loadLocale().then(requestDetect);
  probeOpenProviders();
})();

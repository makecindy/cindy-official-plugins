/* Proxy & TLS certificate environment variables section (v0.3.1). */
(function () {
  'use strict';

  var CHANNEL_NAME = 'kimi-code-bridge';
  var channel = new BroadcastChannel(CHANNEL_NAME);
  var input = document.getElementById('env-input');
  var saveBtn = document.getElementById('env-save');
  var noteEl = document.getElementById('env-note');
  var labelEl = document.getElementById('label-env');
  if (!input || !saveBtn || !noteEl || !labelEl) return;

  var WIN_ID = (typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function')
    ? crypto.randomUUID().slice(0, 8)
    : (Math.random().toString(36).slice(2, 10) + '-' + Date.now().toString(36));

  var COPY = {
    en: {
      label: 'Environment',
      placeholder: '# One KEY=VALUE per line\nHTTPS_PROXY=http://127.0.0.1:7890',
      save: 'Save',
      saving: 'Saving…',
      saved: 'Saved. Applies to newly started Kimi CLI processes.',
      savedWithDraft: 'Previous edit saved. Newer unsaved edits remain in the box.',
      cleared: 'Cleared. Using default Cindy environment.',
      invalidFile: 'Saved env file could not be read. Save again to overwrite.',
      conflict: 'Settings were updated in another window. Your draft is preserved; latest saved value: {latest}',
      loadLatest: 'Load latest',
      line: function (n, msg) { return 'Line ' + n + ': ' + msg; },
      errors: {
        'missing-equals': 'Missing "=" (expected KEY=VALUE).',
        'invalid-name': 'Invalid variable name.',
        'unsupported-name': 'Unsupported variable. Allowed: HTTPS_PROXY, HTTP_PROXY, ALL_PROXY, NO_PROXY, SSL_CERT_FILE, SSL_CERT_DIR, NODE_EXTRA_CA_CERTS.',
        'credentials-in-url': 'Proxy URL must not include a username or password.',
        'invalid-value': 'Invalid value or proxy URL (check port, syntax, and control characters).',
        'too-large': 'Total size exceeds 64 KB.',
        'write-failed': 'Could not write env settings file.',
        'invalid-file': 'Saved env file could not be parsed.',
        timeout: 'Background page did not respond. Retry.',
        failed: 'Operation failed.',
      },
    },
    'zh-CN': {
      label: '环境变量',
      placeholder: '# 每行一个 KEY=VALUE\nHTTPS_PROXY=http://127.0.0.1:7890',
      save: '保存',
      saving: '保存中…',
      saved: '已保存，对新启动的 Kimi CLI 生效。',
      savedWithDraft: '前一次修改已保存，输入框内较新的未保存更改已保留。',
      cleared: '已清空，将沿用 Cindy 默认环境。',
      invalidFile: '环境变量文件无法读取，重新保存即可覆盖。',
      conflict: '其他窗口已更新环境变量，已保留你的草稿。最新已保存值：{latest}',
      loadLatest: '载入最新',
      line: function (n, msg) { return '第 ' + n + ' 行：' + msg; },
      errors: {
        'missing-equals': '缺少「=」，请写成 KEY=VALUE。',
        'invalid-name': '变量名只能包含字母、数字和下划线，且不能以数字开头。',
        'unsupported-name': '暂不支持这个变量。可设置：HTTPS_PROXY、HTTP_PROXY、ALL_PROXY、NO_PROXY、SSL_CERT_FILE、SSL_CERT_DIR、NODE_EXTRA_CA_CERTS。',
        'credentials-in-url': '代理地址不能包含账号或密码。',
        'invalid-value': '值或代理地址格式无效（请检查端口、格式与控制字符）。',
        'too-large': '内容过多，总大小不能超过 64 KB。',
        'write-failed': '无法保存，请检查配置目录权限。',
        'invalid-file': '环境变量文件无法解析。',
        timeout: '插件后台未响应，请稍后重试。',
        failed: '操作失败，请稍后重试。',
      },
    },
  };

  var seq = 1;
  var active = null;
  var loaded = false;
  var editRev = 0;
  var savedRev = 0;
  var statusKey = '';
  var statusTone = '';
  var statusError = null;
  var conflictLatestText = null;
  var conflictBtn = null;

  function ensureConflictButton() {
    if (conflictBtn || typeof document.createElement !== 'function' || !saveBtn.parentNode) return conflictBtn;
    conflictBtn = document.createElement('button');
    conflictBtn.type = 'button';
    conflictBtn.hidden = true;
    conflictBtn.addEventListener('click', function () {
      if (conflictLatestText === null) return;
      input.value = conflictLatestText;
      editRev += 1;
      conflictLatestText = null;
      statusKey = '';
      render();
    });
    saveBtn.parentNode.appendChild(conflictBtn);
    return conflictBtn;
  }

  function lang() {
    return /^zh/i.test(document.documentElement.lang || '') ? 'zh-CN' : 'en';
  }
  function dict() {
    return COPY[lang()] || COPY.en;
  }

  function render() {
    var d = dict();
    labelEl.textContent = d.label;
    input.placeholder = d.placeholder;
    saveBtn.textContent = active && active.op === 'set' ? d.saving : d.save;
    saveBtn.disabled = !loaded || Boolean(active && active.op === 'set');

    if (statusError) {
      var errText = d.errors[statusError.error] || d.errors.failed;
      if (statusError.line) errText = d.line(statusError.line, errText);
      noteEl.textContent = errText;
      noteEl.dataset.tone = 'error';
      noteEl.hidden = false;
    } else if (statusKey) {
      var msgText = d[statusKey] || '';
      if (statusKey === 'conflict') {
        msgText = msgText.replace('{latest}', conflictLatestText ? conflictLatestText.replace(/\n/g, ' | ') : '—');
      }
      noteEl.textContent = msgText;
      noteEl.dataset.tone = statusTone || '';
      noteEl.hidden = !noteEl.textContent;
    } else {
      noteEl.hidden = true;
    }
    var btn = ensureConflictButton();
    if (btn) {
      btn.textContent = d.loadLatest;
      btn.hidden = statusKey !== 'conflict' || conflictLatestText === null;
    }
  }

  function send(op, text) {
    if (active) {
      clearInterval(active.resendTimer);
      clearTimeout(active.timeoutTimer);
    }
    var reqId = 'env-' + WIN_ID + '-' + Date.now() + '-' + (seq++);
    var startEditRev = editRev;
    var post = function () {
      channel.postMessage(op === 'set'
        ? { type: 'env-request', reqId: reqId, op: 'set', text: text, expectedRev: savedRev }
        : { type: 'env-request', reqId: reqId, op: 'get' });
    };
    active = {
      reqId: reqId,
      op: op,
      startEditRev: startEditRev,
      acked: false,
      sends: 1,
      resendTimer: setInterval(function () {
        if (!active || active.reqId !== reqId || active.acked || active.sends >= 10) {
          if (active && active.reqId === reqId) clearInterval(active.resendTimer);
          return;
        }
        active.sends += 1;
        post();
      }, 500),
      timeoutTimer: setTimeout(function () {
        if (!active || active.reqId !== reqId) return;
        clearInterval(active.resendTimer);
        active = null;
        if (op === 'get') loaded = true;
        statusError = { error: 'timeout' };
        statusKey = '';
        render();
      }, 15000),
    };
    render();
    post();
  }

  input.addEventListener('input', function () {
    editRev += 1;
  });

  saveBtn.addEventListener('click', function () {
    statusError = null;
    statusKey = '';
    send('set', input.value);
  });

  channel.onmessage = function (ev) {
    var msg = ev && ev.data;
    if (!msg) return;
    if (msg.type === 'locale-changed') {
      render();
      return;
    }
    if (msg.type === 'env-ack' && active && msg.reqId === active.reqId) {
      active.acked = true;
      clearInterval(active.resendTimer);
      return;
    }
    if (msg.type === 'env-result' && active && msg.reqId === active.reqId) {
      var op = active.op;
      var startEditRev = active.startEditRev;
      var editedDuringFlight = editRev !== startEditRev;
      clearInterval(active.resendTimer);
      clearTimeout(active.timeoutTimer);
      active = null;
      if (typeof msg.rev === 'number' && msg.rev >= savedRev) {
        savedRev = msg.rev;
      }
      if (op === 'get') {
        loaded = true;
        if (!editedDuringFlight) {
          input.value = typeof msg.text === 'string' ? msg.text : '';
        }
        if (msg.invalid) {
          statusKey = 'invalidFile';
          statusTone = 'warning';
          statusError = null;
        } else if (!msg.ok) {
          statusError = { error: msg.error || 'failed' };
        }
      } else {
        if (msg.ok) {
          if (!editedDuringFlight) {
            input.value = typeof msg.text === 'string' ? msg.text : '';
            statusKey = input.value.trim() ? 'saved' : 'cleared';
            statusTone = 'success';
          } else {
            statusKey = 'savedWithDraft';
            statusTone = 'warning';
          }
          statusError = null;
        } else if (msg.error === 'conflict') {
          // Always preserve user's draft; display latest server text separately for explicit reload/merge.
          conflictLatestText = typeof msg.text === 'string' ? msg.text : '';
          statusKey = 'conflict';
          statusTone = 'warning';
          statusError = null;
        } else {
          conflictLatestText = null;
          statusError = { error: msg.error || 'failed', line: msg.line };
          statusKey = '';
        }
      }
      render();
    }
  };

  new MutationObserver(render).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  render();
  send('get');
})();

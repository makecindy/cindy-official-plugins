/*
 * Antigravity - settings page section for extra environment variables passed to agy.
 * Runs next to settings.js and talks to the logic page (main.js) on the same BroadcastChannel
 * with its own message types: env-request { op: 'get' | 'set' } -> env-ack, env-result.
 */
(function () {
  'use strict';

  var CHANNEL_NAME = 'cindy-antigravity-acp';
  var RESEND_INTERVAL_MS = 500;
  var MAX_SENDS = 20;
  var RESULT_TIMEOUT_MS = 15000;

  var STRINGS = {
    'zh-CN': {
      label: '环境变量',
      placeholder: '# 每行一个 KEY=VALUE\nHTTPS_PROXY=http://127.0.0.1:7890',
      save: '保存',
      saving: '保存中…',
      saved: '已保存，对新启动的 agy 生效。',
      cleared: '已清空，将使用默认环境。',
      invalidFile: '环境变量文件无法读取，重新保存即可覆盖。',
      atLine: function (line, text) { return '第 ' + line + ' 行：' + text; },
      errors: {
        'missing-equals': '缺少「=」，请写成 KEY=VALUE。',
        'invalid-name': '变量名只能包含字母、数字和下划线，且不能以数字开头。',
        'unsupported-name': '暂不支持这个变量。可设置：HTTPS_PROXY、HTTP_PROXY、NO_PROXY、GODEBUG、SSL_CERT_FILE、SSL_CERT_DIR。',
        'credentials-in-url': '代理地址不能包含账号或密码。',
        'invalid-value': '值过长或包含控制字符。',
        'too-large': '内容过多，总大小不能超过 64 KB。',
        'write-failed': '无法保存，请检查配置目录权限。',
        backgroundOff: '插件后台未运行，请确认插件已启用。',
        timeout: '插件后台未响应，请稍后重试。',
        failed: '操作失败，请稍后重试。',
      },
    },
    en: {
      label: 'Environment',
      placeholder: '# One KEY=VALUE per line\nHTTPS_PROXY=http://127.0.0.1:7890',
      save: 'Save',
      saving: 'Saving…',
      saved: 'Saved. Applies to newly started agy processes.',
      cleared: 'Cleared. Using the default environment.',
      invalidFile: 'Saved variables file can’t be read. Save again to replace it.',
      atLine: function (line, text) { return 'Line ' + line + ': ' + text; },
      errors: {
        'missing-equals': 'Missing “=”. Write it as KEY=VALUE.',
        'invalid-name': 'Names use letters, digits and underscores only, and can’t start with a digit.',
        'unsupported-name': 'This variable isn’t supported. You can set HTTPS_PROXY, HTTP_PROXY, NO_PROXY, GODEBUG, SSL_CERT_FILE or SSL_CERT_DIR.',
        'credentials-in-url': 'Proxy addresses can’t include a username or password.',
        'invalid-value': 'Value is too long or contains control characters.',
        'too-large': 'Too much content. The total size can’t exceed 64 KB.',
        'write-failed': 'Couldn’t save. Check config folder permissions.',
        backgroundOff: 'Plugin background isn’t running. Make sure the plugin is enabled.',
        timeout: 'Plugin background didn’t respond. Try again later.',
        failed: 'Something went wrong. Try again later.',
      },
    },
  };

  var locale = 'en';
  var t = STRINGS.en;
  var channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null;
  var pending = null;
  var dirty = false;
  var note = null;

  function $(id) {
    return document.getElementById(id);
  }

  function render() {
    $('label-env').textContent = t.label;
    var input = $('env-input');
    input.placeholder = t.placeholder;
    var saving = Boolean(pending && pending.op === 'set');
    input.disabled = saving;
    var button = $('env-save');
    button.textContent = saving ? t.saving : t.save;
    button.disabled = saving || !dirty;
    var el = $('env-note');
    el.textContent = noteText();
    if (note && note.tone) el.dataset.tone = note.tone;
    else delete el.dataset.tone;
    el.hidden = !note;
  }

  function noteText() {
    if (!note) return '';
    if (note.key === 'saved' || note.key === 'cleared' || note.key === 'invalidFile') return t[note.key];
    var text = t.errors[note.key] || t.errors.failed;
    return note.line ? t.atLine(note.line, text) : text;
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
        render();
      });
  }

  function wake() {
    return fetch('/wake')
      .then(function (response) { return response.ok ? response.json() : null; })
      .then(function (body) { return body && typeof body.state === 'string' ? body.state : null; })
      .catch(function () { return null; });
  }

  function settle(state, message, failure) {
    if (pending !== state) return;
    pending = null;
    clearInterval(state.resend);
    clearTimeout(state.deadline);
    if (failure) {
      if (state.op === 'set') note = { key: failure, tone: 'error' };
    } else if (state.op === 'get') {
      if (message.ok && !dirty) $('env-input').value = message.text || '';
      if (message.ok && message.invalid) note = { key: 'invalidFile', tone: 'error' };
    } else if (message.ok) {
      dirty = false;
      $('env-input').value = message.text || '';
      note = { key: message.text ? 'saved' : 'cleared' };
    } else {
      note = { key: message.error, line: message.line, tone: 'error' };
    }
    render();
  }

  function request(op, text) {
    if (pending && !(op === 'set' && pending.op === 'get')) return;
    if (pending) {
      clearInterval(pending.resend);
      clearTimeout(pending.deadline);
      pending = null;
    }
    var state = {
      op: op,
      reqId: 'e' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10),
      acked: false,
      sends: 0,
      resend: null,
      deadline: null,
    };
    pending = state;
    if (op === 'set') note = null;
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
      var message = { type: 'env-request', reqId: state.reqId, op: op };
      if (op === 'set') message.text = text;
      channel.postMessage(message);
    };
    wake().then(function (wakeState) {
      if (pending !== state) return;
      if (wakeState === 'off' || wakeState === 'fused') {
        settle(state, null, 'backgroundOff');
        return;
      }
      send();
      state.resend = setInterval(send, RESEND_INTERVAL_MS);
    });
  }

  if (channel) {
    channel.addEventListener('message', function (event) {
      var data = event && event.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'locale-changed') {
        loadLocale();
        return;
      }
      if (!pending || data.reqId !== pending.reqId) return;
      if (data.type === 'env-ack') {
        pending.acked = true;
        clearInterval(pending.resend);
        return;
      }
      if (data.type === 'env-result') settle(pending, data, null);
    });
  }

  $('env-input').addEventListener('input', function () {
    dirty = true;
    note = null;
    render();
  });
  $('env-save').addEventListener('click', function () {
    request('set', $('env-input').value);
  });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && !dirty) request('get');
  });

  render();
  loadLocale().then(function () { request('get'); });
})();

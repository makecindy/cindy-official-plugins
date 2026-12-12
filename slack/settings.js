(function () {
  'use strict';

  var KEY = 'slack_account';
  var loadGeneration = 0;
  var bc = new BroadcastChannel('slack');

  var MESSAGES = {
    'zh-CN': {
      title: 'Slack 工作区',
      intro: '连接一个或多个 Slack 工作区后，即可在任意电脑上搜索、阅读频道与线程、收发消息与附件。令牌由 Cindy 加密保管并自动刷新，插件代码不会接触令牌明文。',
      multiNote: '此插件与「设置 → IM 机器人 → Slack」相互独立，不会抢占其他电脑的 Bot 对话接收权。要添加其他工作区，可在 Slack 授权页右上角切换工作区后同意授权。',
      noAccount: '尚未连接 Slack 工作区',
      connect: '连接工作区',
      addAnother: '添加其他工作区',
      test: '测试连接',
      accountFallback: 'Slack 工作区',
      expired: '需重新授权',
      scopeStale: '权限已更新，建议重新授权',
      isDefault: '默认',
      makeDefault: '设为默认',
      reauth: '重新授权',
      disconnect: '断开',
      disconnected: '已断开 ',
      disconnectFailed: '断开连接失败：',
      setDefaultFailed: '切换默认工作区失败：',
      loadFailed: '状态加载失败，请稍后重试',
      browserOpened: '已打开浏览器，请在 Slack 页面完成授权…',
      connectFailed: '连接失败',
      connected: '已连接 ',
      testing: '正在验证 Slack 连接…',
      testTimeout: '验证超时——插件未响应，请稍后重试',
      testOk: '连接正常：',
      testFailed: '连接验证失败：',
      BROKER_FORBIDDEN: '当前安装来源无权使用官方 Slack 授权服务，请从 Cindy 官方插件市场安装',
      SERVICE_UNAVAILABLE: 'Slack 授权服务暂不可用，请稍后重试',
      TIMEOUT: '授权超时，请重试',
      CANCELLED: '授权已取消',
      CALLBACK_INVALID: '授权回调校验失败，请重试',
      EXCHANGE_FAILED: '令牌交换失败，请确认已登录 Cindy 账号后重试',
      NETWORK: '网络连接失败，请检查网络后重试',
      ACCOUNT_LIMIT: '工作区连接数量已达上限（8 个）',
      VAULT_WRITE_FAILED: '本机加密存储不可用，保存失败',
      LISTEN_FAILED: '本机 53689 端口被占用且无法自动释放，请关闭占用该端口的程序后重试',
      INVALID_CONFIG: '授权配置异常，请更新 Cindy 或插件后重试'
    },
    en: {
      title: 'Slack workspaces',
      intro: 'Connect one or more Slack workspaces to search, read channels and threads, transfer files, and post from any computer. Tokens stay in Cindy encrypted storage and refresh automatically; plugin code never sees token bytes.',
      multiNote: 'This plugin is independent of Settings -> IM bots -> Slack and never takes over Bot chat reception on another computer. To add another workspace, switch workspaces in the top-right corner of the Slack consent page.',
      noAccount: 'No Slack workspace connected',
      connect: 'Connect workspace',
      addAnother: 'Add workspace',
      test: 'Test connection',
      accountFallback: 'Slack workspace',
      expired: 'Reauthorization required',
      scopeStale: 'Permissions updated; reconnect recommended',
      isDefault: 'Default',
      makeDefault: 'Set as default',
      reauth: 'Reconnect',
      disconnect: 'Disconnect',
      disconnected: 'Disconnected ',
      disconnectFailed: 'Failed to disconnect: ',
      setDefaultFailed: 'Failed to set default workspace: ',
      loadFailed: 'Failed to load status; try again later',
      browserOpened: 'Browser opened; finish authorization in Slack...',
      connectFailed: 'Connection failed',
      connected: 'Connected ',
      testing: 'Verifying Slack connection...',
      testTimeout: 'Verification timed out; try again later',
      testOk: 'Connected: ',
      testFailed: 'Verification failed: ',
      BROKER_FORBIDDEN: 'This installation source is not authorized for the official Slack broker; install Slack from the Cindy public marketplace',
      SERVICE_UNAVAILABLE: 'Slack authorization service is temporarily unavailable; try again later',
      TIMEOUT: 'Authorization timed out; try again',
      CANCELLED: 'Authorization cancelled',
      CALLBACK_INVALID: 'Authorization callback validation failed; try again',
      EXCHANGE_FAILED: 'Token exchange failed; make sure you are signed in to Cindy and try again',
      NETWORK: 'Network error; check your connection and try again',
      ACCOUNT_LIMIT: 'Workspace limit reached (8)',
      VAULT_WRITE_FAILED: 'Local encrypted storage is unavailable; saving failed',
      LISTEN_FAILED: 'Local port 53689 is in use and could not be released; close the program using it and try again',
      INVALID_CONFIG: 'Invalid authorization configuration; update Cindy or this plugin and try again'
    }
  };

  var locale = 'en';
  function t(key) {
    return (MESSAGES[locale] && MESSAGES[locale][key]) || MESSAGES.en[key] || key;
  }

  function $(id) {
    return document.getElementById(id);
  }

  function applyLocale() {
    document.documentElement.lang = locale;
    var nodes = document.querySelectorAll('[data-i18n]');
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].textContent = t(nodes[i].getAttribute('data-i18n'));
    }
  }

  async function resolveLocale() {
    try {
      var result = await (await fetch('/app-context')).json();
      var requested = result && result.context && result.context.locale;
      if (requested === 'zh-CN') locale = 'zh-CN';
    } catch (_err) {
      locale = 'en';
    }
    applyLocale();
  }

  var statusTimer = null;
  function showStatus(text, sticky) {
    $('status').textContent = text;
    if (statusTimer) clearTimeout(statusTimer);
    if (!sticky) {
      statusTimer = setTimeout(function () {
        $('status').textContent = '';
      }, 5000);
    }
  }

  function setBusy(busy) {
    $('connect').disabled = busy;
    $('test').disabled = busy;
    var buttons = $('accounts').querySelectorAll('button');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].disabled = busy;
    }
  }

  function renderAccounts(entry) {
    var box = $('accounts');
    box.textContent = '';
    var accounts = (entry && Array.isArray(entry.accounts)) ? entry.accounts : [];
    $('accounts-empty').hidden = accounts.length > 0;
    $('connect').textContent = accounts.length > 0 ? t('addAnother') : t('connect');
    $('test').hidden = accounts.length === 0;

    accounts.forEach(function (account) {
      var row = document.createElement('div');
      row.className = 'account';
      row.dataset.accountId = account.id;

      var avatar = document.createElement('span');
      avatar.className = 'avatar-fallback';
      avatar.textContent = account.label ? String(account.label).trim().slice(0, 1).toUpperCase() : 'S';
      row.appendChild(avatar);

      var who = document.createElement('span');
      who.className = 'who';
      who.textContent = account.label || t('accountFallback');
      row.appendChild(who);

      if (account.status === 'expired') {
        var expiredTag = document.createElement('span');
        expiredTag.className = 'tag expired';
        expiredTag.textContent = t('expired');
        row.appendChild(expiredTag);
      } else if (account.scopeStale) {
        var staleTag = document.createElement('span');
        staleTag.className = 'tag expired';
        staleTag.textContent = t('scopeStale');
        row.appendChild(staleTag);
      } else if (account.isDefault && accounts.length > 1) {
        var defTag = document.createElement('span');
        defTag.className = 'tag';
        defTag.textContent = t('isDefault');
        row.appendChild(defTag);
      }

      if (account.status === 'expired' || account.scopeStale) {
        var reauthBtn = document.createElement('button');
        reauthBtn.type = 'button';
        reauthBtn.className = 'mini';
        reauthBtn.textContent = t('reauth');
        reauthBtn.addEventListener('click', function () {
          void connectWorkspace();
        });
        row.appendChild(reauthBtn);
      } else if (!account.isDefault && accounts.length > 1) {
        var defBtn = document.createElement('button');
        defBtn.type = 'button';
        defBtn.className = 'mini';
        defBtn.textContent = t('makeDefault');
        defBtn.addEventListener('click', function () {
          void setDefaultAccount(account.id);
        });
        row.appendChild(defBtn);
      }

      var disconnectBtn = document.createElement('button');
      disconnectBtn.type = 'button';
      disconnectBtn.className = 'mini';
      disconnectBtn.textContent = t('disconnect');
      disconnectBtn.addEventListener('click', function () {
        void disconnectAccount(account.id, account.label || t('accountFallback'));
      });
      row.appendChild(disconnectBtn);

      box.appendChild(row);
    });
  }

  async function refresh() {
    var gen = ++loadGeneration;
    try {
      var res = await fetch('/oauth');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      var list = await res.json();
      if (gen !== loadGeneration) return;
      var entry = Array.isArray(list)
        ? list.find(function (item) { return item && item.key === KEY; })
        : null;
      renderAccounts(entry || null);
    } catch (_err) {
      if (gen === loadGeneration) showStatus(t('loadFailed'), true);
    }
  }

  async function connectWorkspace() {
    setBusy(true);
    showStatus(t('browserOpened'), true);
    try {
      var res = await fetch('/oauth/' + KEY + '/connect', { method: 'POST' });
      var data = await res.json();
      if (data && data.ok) {
        var label = (data.account && data.account.label) || t('accountFallback');
        showStatus(t('connected') + label, false);
      } else {
        var code = data && data.error;
        var msg = (code && MESSAGES[locale] && MESSAGES[locale][code]) ||
          (code && MESSAGES.en[code]) ||
          (data && data.detail) ||
          t('connectFailed');
        showStatus(msg, true);
      }
    } catch (_err) {
      showStatus(t('connectFailed'), true);
    } finally {
      setBusy(false);
      await refresh();
    }
  }

  async function readErrorDetail(res, fallback) {
    try {
      var data = await res.json();
      if (data && typeof data.detail === 'string' && data.detail.trim()) return data.detail.trim();
      if (data && typeof data.error === 'string' && data.error.trim()) {
        return (MESSAGES[locale] && MESSAGES[locale][data.error]) || MESSAGES.en[data.error] || data.error;
      }
    } catch (_err) {
    }
    return fallback + ' (HTTP ' + res.status + ')';
  }

  async function setDefaultAccount(accountId) {
    setBusy(true);
    try {
      var res = await fetch('/oauth/' + KEY + '/default', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: accountId })
      });
      if (!res.ok) {
        var detail = await readErrorDetail(res, t('connectFailed'));
        showStatus(t('setDefaultFailed') + detail, true);
      }
    } catch (_err) {
      showStatus(t('setDefaultFailed') + t('NETWORK'), true);
    } finally {
      setBusy(false);
      await refresh();
    }
  }

  async function disconnectAccount(accountId, label) {
    setBusy(true);
    try {
      var res = await fetch('/oauth/' + KEY + '/accounts/' + encodeURIComponent(accountId), {
        method: 'DELETE'
      });
      if (!res.ok) {
        var detail = await readErrorDetail(res, t('connectFailed'));
        showStatus(t('disconnectFailed') + detail, true);
      } else {
        showStatus(t('disconnected') + label, false);
      }
    } catch (_err) {
      showStatus(t('disconnectFailed') + t('NETWORK'), true);
    } finally {
      setBusy(false);
      await refresh();
    }
  }

  function randomRequestId() {
    var bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }

  async function testConnection() {
    setBusy(true);
    showStatus(t('testing'), true);
    var reqId = randomRequestId();
    try {
      await fetch('/wake', { method: 'POST' });
      var result = await new Promise(function (resolve) {
        var settled = false;
        var timer = setTimeout(function () {
          if (settled) return;
          settled = true;
          bc.removeEventListener('message', onMsg);
          resolve({ ok: false, error: t('testTimeout') });
        }, 15000);
        function onMsg(ev) {
          var msg = ev && ev.data;
          if (!msg || msg.type !== 'test-result' || msg.reqId !== reqId) return;
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          bc.removeEventListener('message', onMsg);
          resolve(msg);
        }
        bc.addEventListener('message', onMsg);
        bc.postMessage({ type: 'test', reqId: reqId });
      });
      if (result && result.ok) {
        showStatus(t('testOk') + (result.summary || 'OK'), false);
      } else {
        showStatus(t('testFailed') + ((result && result.error) || t('connectFailed')), true);
      }
    } catch (_err) {
      showStatus(t('connectFailed'), true);
    } finally {
      setBusy(false);
      await refresh();
    }
  }

  $('connect').addEventListener('click', function () {
    void connectWorkspace();
  });
  $('test').addEventListener('click', function () {
    void testConnection();
  });

  resolveLocale().then(refresh);
})();

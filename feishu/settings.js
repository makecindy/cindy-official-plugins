/**
 * Feishu settings page script (CSP forbids inline scripts, so it is loaded externally).
 * Data plane: the host /oauth channel (protocol-reserved paths) —
 *   GET  /oauth                                 → [{ key, clientConfigured, clientCustom, accounts }]
 *     (zero token bytes; account = { id, label, status, isDefault, avatarDataUrl })
 *   PUT  /oauth/feishu_account/client           → { clientId, clientSecret } write-only (204)
 *   POST /oauth/feishu_account/connect          → host runs the browser authorization
 *   DELETE /oauth/feishu_account/accounts/<id>  → disconnect
 *   POST /oauth/feishu_account/default          → { accountId }
 *   GET  /app-context                           → { context: { locale } } (only language source)
 * Copy follows the host locale only; anything but zh-CN falls back to English.
 * "Test connection" and organization-app discovery go through BroadcastChannel('feishu')
 * to the plugin runtime (the page itself has no network access).
 * Organization mode stores only an opaque org handle as the OAuth client id; the
 * App ID / App Secret of the organization app never reach this device.
 *   GET/PUT /kv                                 → plugin key-value store ({ authMode, orgHandle, orgName })
 */
(function () {
  'use strict';

  var KEY = 'feishu_account';
  var loadGeneration = 0;
  var avatarCleanups = [];

  var bc = new BroadcastChannel('feishu');

  var REDIRECT_URI = 'http://127.0.0.1:53684/callback';
  var MESSAGES = {
    'zh-CN': {
      title: '飞书账号',
      intro: '连接飞书账号后即可使用。组织已提供飞书应用时直接点「连接账号」;否则先填入你自己的飞书自建应用凭证。令牌保存在本机 Cindy 的加密存储里,插件代码读不到。',
      orgSection: '组织的飞书应用',
      orgAvailable: '你的组织「{name}」已提供飞书应用,无需填写任何凭证。',
      orgActive: '正在使用组织「{name}」的飞书应用。应用凭证保存在服务端,本机不保存。',
      orgFallbackName: '当前组织',
      useOrg: '使用组织的飞书应用',
      orgHint: '在组织里使用?请组织管理员在 Cindy 组织后台的「集成 → 飞书」里填写本组织的飞书应用并开启「飞书插件」授权,之后以该组织身份登录 Cindy 就能直接授权,不用填写凭证。',
      orgApplyFailed: '切换失败',
      orgApplied: '已切换为组织的飞书应用,请点「连接账号」',
      switchReconnect: '切换应用后,原来连接的账号需要重新授权。',
      appSection: '使用自己的飞书应用',
      clientMissing: '尚未保存应用凭证。',
      saveClient: '保存凭证',
      guideTitle: '如何创建飞书应用',
      guide1: '打开飞书开放平台(open.feishu.cn/app),创建「企业自建应用」,在「凭证与基础信息」复制 App ID 和 App Secret。',
      guide2: '在「安全设置 → 重定向 URL」添加下面的回调地址(必须完全一致)。',
      guide3: '点击「复制权限 JSON」，粘贴到飞书开放平台「权限管理 → 批量导入/导出权限 → 导入」。请开通 JSON 中列出的全部用户身份权限（含邮箱）。mail:user_mailbox 仅支持应用身份，未列入 JSON。如遇错误 20027，请核对应用已开通的权限。',
      guide4: '创建版本并发布;需要管理员审批的权限,等审批通过后再回来点「连接账号」。',
      copyRedirect: '复制回调地址',
      copyScopes: '复制权限 JSON',
      copied: '已复制',
      copyFailed: '未能复制，请用系统复制快捷键复制选中的文字。',
      accountSection: '飞书账号',
      noAccount: '尚未连接账号',
      connect: '连接账号',
      test: '测试连接',
      needBoth: '请同时填写 App ID 和 App Secret',
      badAppId: 'App ID 格式不对,应以 cli_ 开头',
      clientSaveOk: '应用凭证已保存,现在可以连接账号',
      clientSaveFailed: '保存失败',
      needClientFirst: '请先保存飞书应用的 App ID 和 App Secret',
      personalActive: '正在使用你自己的飞书应用。凭证不回显;如需更换,重新填写两项后保存。',
      accountFallback: '账号',
      expired: '需重新授权',
      isDefault: '默认',
      makeDefault: '设为默认',
      reauth: '重新授权',
      disconnect: '断开',
      disconnected: '已断开 ',
      loadFailed: '状态加载失败,请稍后重试',
      browserOpened: '已打开浏览器,请完成飞书授权…',
      connectFailed: '连接失败',
      retry: ',请重试',
      connected: '已连接 ',
      testing: '正在连接飞书验证…',
      testTimeout: '测试超时——插件未响应,请稍后重试',
      NO_CLIENT_CONFIG: '请先保存飞书应用的 App ID 和 App Secret',
      TIMEOUT: '授权超时,请重试',
      CANCELLED: '授权已取消',
      CALLBACK_INVALID: '授权回调校验失败,请重试',
      EXCHANGE_FAILED: '令牌交换失败:使用自己的应用时请检查 App ID / App Secret 与重定向 URL;使用组织应用时请联系组织管理员确认飞书应用配置',
      NETWORK: '网络失败,请稍后重试',
      ACCOUNT_LIMIT: '账号数量已达上限(8 个)',
      VAULT_WRITE_FAILED: '本机加密存储不可用,保存失败',
      LISTEN_FAILED: '本机 53684 端口被占用且无法自动释放,请手动关闭占用它的程序后重试',
      INVALID_CONFIG: '授权配置不合法,请更新插件后重试'
    },
    en: {
      title: 'Feishu account',
      intro: 'Connect a Feishu account to get started. If your organization provides a Feishu app, just click "Connect account"; otherwise enter the credentials of your own Feishu custom app first. Tokens stay in Cindy\'s encrypted local storage; plugin code cannot read them.',
      orgSection: 'Your organization\'s Feishu app',
      orgAvailable: 'Your organization "{name}" provides a Feishu app. No credentials are needed.',
      orgActive: 'Using the Feishu app of "{name}". The app credentials stay on the server and are not stored on this device.',
      orgFallbackName: 'your organization',
      useOrg: 'Use the organization\'s Feishu app',
      orgHint: 'Using Cindy with your organization? Ask an organization admin to enter the organization\'s Feishu app and turn on Feishu plugin authorization under "Integrations → Feishu" in the Cindy organization console. Then sign in to Cindy as that organization to authorize without entering credentials.',
      orgApplyFailed: 'Switch failed',
      orgApplied: 'Switched to the organization\'s Feishu app. Click "Connect account"',
      switchReconnect: 'After switching apps, previously connected accounts must be reauthorized.',
      appSection: 'Use your own Feishu app',
      clientMissing: 'No app credentials saved yet.',
      saveClient: 'Save credentials',
      guideTitle: 'How to create a Feishu app',
      guide1: 'Open the Feishu Open Platform (open.feishu.cn/app), create a custom app, and copy the App ID and App Secret from "Credentials & Basic Info".',
      guide2: 'Under "Security Settings → Redirect URLs", add the callback address below (it must match exactly).',
      guide3: 'Click "Copy scope JSON" and paste it into "Permissions & Scopes → Batch import/export scopes → Import" in the Feishu developer console. Enable all listed user scopes, including mail. The JSON omits mail:user_mailbox because it only supports app identity. If you see error 20027, check the enabled scopes.',
      guide4: 'Create a version and publish it. If some scopes need admin approval, come back and click "Connect account" once approved.',
      copyRedirect: 'Copy callback URL',
      copyScopes: 'Copy scope JSON',
      copied: 'Copied',
      copyFailed: 'Could not copy. Use your system copy shortcut to copy the selected text.',
      accountSection: 'Feishu account',
      noAccount: 'No account connected',
      connect: 'Connect account',
      test: 'Test connection',
      needBoth: 'Enter both the App ID and the App Secret',
      badAppId: 'The App ID should start with cli_',
      clientSaveOk: 'App credentials saved. You can connect an account now',
      clientSaveFailed: 'Save failed',
      needClientFirst: 'Save the App ID and App Secret of your Feishu app first',
      personalActive: 'Using your own Feishu app. Credentials are never shown again; to replace them, fill in both fields and save.',
      accountFallback: 'Account',
      expired: 'Reauthorization required',
      isDefault: 'Default',
      makeDefault: 'Set as default',
      reauth: 'Reauthorize',
      disconnect: 'Disconnect',
      disconnected: 'Disconnected ',
      loadFailed: 'Failed to load status; try again later',
      browserOpened: 'Browser opened; finish the Feishu authorization…',
      connectFailed: 'Connection failed',
      retry: '; try again',
      connected: 'Connected ',
      testing: 'Verifying the Feishu connection…',
      testTimeout: 'Test timed out: the plugin did not respond; try again later',
      NO_CLIENT_CONFIG: 'Save the App ID and App Secret of your Feishu app first',
      TIMEOUT: 'Authorization timed out; try again',
      CANCELLED: 'Authorization cancelled',
      CALLBACK_INVALID: 'Authorization callback validation failed; try again',
      EXCHANGE_FAILED: 'Token exchange failed. With your own app, check the App ID, App Secret and redirect URL; with the organization app, ask your organization admin to check the Feishu app configuration',
      NETWORK: 'Network error; try again later',
      ACCOUNT_LIMIT: 'Account limit reached (8)',
      VAULT_WRITE_FAILED: 'Local encrypted storage is unavailable; saving failed',
      LISTEN_FAILED: 'Local port 53684 is in use and could not be released; close the program using it and try again',
      INVALID_CONFIG: 'Invalid authorization configuration; update the plugin and try again'
    }
  };
  var locale = 'en';
  function t(key) { return (MESSAGES[locale] && MESSAGES[locale][key]) || MESSAGES.en[key] || key; }
  function applyLocale() {
    document.documentElement.lang = locale;
    var nodes = document.querySelectorAll('[data-i18n]');
    for (var i = 0; i < nodes.length; i++) nodes[i].textContent = t(nodes[i].getAttribute('data-i18n'));
  }
  async function resolveLocale() {
    try {
      var result = await (await fetch('/app-context')).json();
      var requested = result && result.context && result.context.locale;
      if (requested === 'zh-CN') locale = 'zh-CN';
    } catch (e) { /* English fallback */ }
    applyLocale();
  }

  function $(id) { return document.getElementById(id); }

  var statusTimer = null;
  function showStatus(text, sticky) {
    $('status').textContent = text;
    if (statusTimer) clearTimeout(statusTimer);
    if (!sticky) statusTimer = setTimeout(function () { $('status').textContent = ''; }, 4000);
  }

  var CONNECT_ERRORS = ['NO_CLIENT_CONFIG', 'TIMEOUT', 'CANCELLED', 'CALLBACK_INVALID', 'EXCHANGE_FAILED', 'NETWORK', 'ACCOUNT_LIMIT', 'VAULT_WRITE_FAILED', 'LISTEN_FAILED', 'INVALID_CONFIG'];

  /** 头像:有 data URL 用 <img>,没有回落姓名首字圆片(同尺寸,布局不跳)。 */
  function renderAvatar(account) {
    if (account.avatarDataUrl && typeof account.avatarDataUrl === 'string') {
      var img = document.createElement('img');
      img.className = 'avatar';
      img.alt = '';
      img.src = account.avatarDataUrl;
      return img;
    }
    var fallback = document.createElement('span');
    fallback.className = 'avatar-fallback';
    fallback.textContent = account.label ? String(account.label).slice(0, 1) : 'F';
    return fallback;
  }

  function renderAccounts(entry) {
    var box = $('accounts');
    box.textContent = '';
    var accounts = (entry && entry.accounts) || [];
    $('accounts-empty').hidden = accounts.length > 0;
    accounts.forEach(function (a) {
      var row = document.createElement('div');
      row.className = 'account';
      row.dataset.accountId = a.id;
      row.appendChild(renderAvatar(a));
      var who = document.createElement('span');
      who.className = 'who';
      who.textContent = a.label || t('accountFallback') + ' ' + a.id.slice(0, 8);
      row.appendChild(who);
      var tag = document.createElement('span');
      if (a.status === 'expired') {
        tag.className = 'tag expired';
        tag.textContent = t('expired');
      } else {
        tag.className = 'tag';
        tag.textContent = a.isDefault ? t('isDefault') : '';
      }
      row.appendChild(tag);
      if (!a.isDefault && a.status !== 'expired') {
        var mkDefault = document.createElement('button');
        mkDefault.className = 'mini';
        mkDefault.type = 'button';
        mkDefault.textContent = t('makeDefault');
        mkDefault.addEventListener('click', function () {
          void fetch('/oauth/' + KEY + '/default', {
            method: 'POST',
            body: JSON.stringify({ accountId: a.id }),
          }).then(function () { void load(); });
        });
        row.appendChild(mkDefault);
      }
      // 重新授权 = 再跑一次 connect:同身份(union_id)合并语义,主机只换
      // 令牌、复活状态、顺带刷新姓名与头像,不会堆出新账号行。
      var reauth = document.createElement('button');
      reauth.className = 'mini';
      reauth.type = 'button';
      reauth.textContent = t('reauth');
      reauth.addEventListener('click', function () { void connect(); });
      row.appendChild(reauth);
      var disconnect = document.createElement('button');
      disconnect.className = 'mini';
      disconnect.type = 'button';
      disconnect.textContent = t('disconnect');
      disconnect.addEventListener('click', function () {
        void fetch('/oauth/' + KEY + '/accounts/' + encodeURIComponent(a.id), { method: 'DELETE' }).then(function () {
          showStatus(t('disconnected') + (a.label || t('accountFallback')));
          void load();
        });
      });
      row.appendChild(disconnect);
      box.appendChild(row);
    });
  }

  async function load() {
    var generation = ++loadGeneration;
    avatarCleanups.forEach(function (cleanup) { cleanup(); });
    avatarCleanups = [];
    try {
      var r = await fetch('/oauth');
      var list = await r.json();
      if (generation !== loadGeneration) return;
      var entry = null;
      for (var i = 0; i < list.length; i++) if (list[i] && list[i].key === KEY) entry = list[i];
      lastEntry = entry;
      renderAccounts(entry);
      renderClientState(entry);
      if (supportsHttpsAvatar()) {
        ((entry && entry.accounts) || []).forEach(function (account) {
          if (account.status === 'connected') void requestAvatar(account, generation);
        });
      }
    } catch (e) {
      showStatus(t('loadFailed'));
    }
  }

  // Electron 默认 UA 带应用名/版本；未知、开发版或被覆盖的 UA 保留 Host 路径。
  function supportsHttpsAvatar() {
    var ua = typeof navigator === 'object' && navigator.userAgent;
    var match = typeof ua === 'string' && /(?:^|\s)Cindy\/(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[0-9A-Za-z.-]+)?(?:\s|$)/i.exec(ua);
    if (!match) return false;
    var major = Number(match[1]), minor = Number(match[2]), patch = Number(match[3]);
    return major > 0 || minor > 1 || (minor === 1 && patch >= 74);
  }

  async function requestAvatar(account, generation) {
    try { await fetch('/wake'); } catch (e) { return; }
    if (generation !== loadGeneration) return;
    var reqId = 'avatar-' + Date.now() + '-' + generation + '-' + account.id;
    var timer;
    var deadline;
    var done = false;
    function cleanup() {
      done = true;
      clearInterval(timer);
      clearTimeout(deadline);
      bc.removeEventListener('message', onMessage);
    }
    async function onMessage(ev) {
      var m = ev && ev.data;
      if (!m || m.type !== 'account-avatar-result' || m.reqId !== reqId || m.accountId !== account.id || done) return;
      cleanup();
      try {
        var url = new URL(m.avatarUrl);
        if (url.protocol !== 'https:' || url.username || url.password) return;
        // 回读账号列表，避免账号已断开或过期后把旧结果贴回来。
        var list = await (await fetch('/oauth')).json();
        var entry = list.find(function (item) { return item.key === KEY; });
        if (generation !== loadGeneration || !entry || !entry.accounts.some(function (a) { return a.id === account.id && a.status === 'connected'; })) return;
        var rows = $('accounts').querySelectorAll('.account');
        for (var i = 0; i < rows.length; i++) {
          var row = rows[i];
          if (row.dataset.accountId !== account.id) continue;
          var fallback = row.firstChild;
          var img = document.createElement('img');
          img.className = 'avatar';
          img.alt = '';
          img.referrerPolicy = 'no-referrer';
          img.addEventListener('error', function () {
            if (img.parentNode === row) row.replaceChild(fallback, img);
          });
          img.src = url.href;
          row.replaceChild(img, fallback);
          break;
        }
      } catch (e) { /* 失败保留原有 Host 头像或首字。 */ }
    }
    avatarCleanups.push(cleanup);
    bc.addEventListener('message', onMessage);
    var send = function () { bc.postMessage({ type: 'account-avatar', reqId: reqId, accountId: account.id }); };
    timer = setInterval(send, 400);
    deadline = setTimeout(cleanup, 10000);
    send();
  }


  var ORG_HANDLE_RE = /^org_[A-Za-z0-9_-]{16,64}$/;
  var clientConfigured = false;
  var lastEntry = null;
  var orgs = [];
  // Set once discovery has answered, so the hint for organizations does not flash while it is still running.
  var orgsResolved = false;
  var pref = { authMode: '', orgHandle: '', orgName: '' };

  async function readPref() {
    try {
      var kv = await (await fetch('/kv')).json();
      if (kv && typeof kv === 'object') {
        pref.authMode = kv.authMode === 'org' || kv.authMode === 'personal' ? kv.authMode : '';
        pref.orgHandle = typeof kv.orgHandle === 'string' && ORG_HANDLE_RE.test(kv.orgHandle) ? kv.orgHandle : '';
        pref.orgName = typeof kv.orgName === 'string' ? kv.orgName.slice(0, 80) : '';
      }
    } catch (e) { /* defaults */ }
  }
  async function writePref(next) {
    var kv = {};
    try {
      var current = await (await fetch('/kv')).json();
      if (current && typeof current === 'object') kv = current;
    } catch (e) { /* start from empty */ }
    kv.authMode = next.authMode;
    kv.orgHandle = next.orgHandle || '';
    kv.orgName = next.orgName || '';
    await fetch('/kv', { method: 'PUT', body: JSON.stringify(kv) });
    pref = { authMode: next.authMode, orgHandle: next.orgHandle || '', orgName: next.orgName || '' };
  }

  function orgLabel(name) { return name || t('orgFallbackName'); }
  function renderClientState(entry) {
    clientConfigured = !!(entry && entry.clientConfigured);
    var usingOrg = clientConfigured && pref.authMode === 'org' && !!pref.orgHandle;
    var showOrg = orgs.length > 0 || usingOrg;
    $('org-panel').hidden = !showOrg;
    var orgHint = $('org-hint');
    if (orgHint) orgHint.hidden = showOrg || !orgsResolved;
    if (showOrg) {
      var select = $('org-select');
      select.textContent = '';
      orgs.forEach(function (org) {
        var option = document.createElement('option');
        option.value = org.handle;
        option.textContent = orgLabel(org.name);
        if (org.handle === pref.orgHandle) option.selected = true;
        select.appendChild(option);
      });
      select.hidden = orgs.length < 2;
      var selected = orgs.length ? (select.value || orgs[0].handle) : '';
      var selectedName = '';
      orgs.forEach(function (org) { if (org.handle === selected) selectedName = org.name; });
      var activeHere = usingOrg && (!selected || selected === pref.orgHandle);
      $('org-state').textContent = (activeHere ? t('orgActive') : t('orgAvailable'))
        .replace('{name}', orgLabel(activeHere ? (pref.orgName || selectedName) : selectedName));
      $('org-actions').hidden = orgs.length === 0 || (activeHere && orgs.length < 2);
      $('use-org').hidden = activeHere;
    }
    $('personal-panel').open = !showOrg || (clientConfigured && !usingOrg);
    $('client-state').textContent = usingOrg ? t('switchReconnect') : t(clientConfigured ? 'personalActive' : 'clientMissing');
  }

  var applyingOrg = false;
  async function applyOrg(silent) {
    if (applyingOrg || orgs.length === 0) return false;
    var handle = $('org-select').value || orgs[0].handle;
    var chosen = null;
    orgs.forEach(function (org) { if (org.handle === handle) chosen = org; });
    if (!chosen) return false;
    applyingOrg = true;
    $('use-org').disabled = true;
    try {
      // Client id = opaque org handle, no secret: the server holds the real app credentials.
      var r = await fetch('/oauth/' + KEY + '/client', { method: 'PUT', body: JSON.stringify({ clientId: chosen.handle }) });
      if (r.status !== 204 && r.status !== 200) {
        if (!silent) showStatus(t('orgApplyFailed') + ' (' + r.status + ')', true);
        return false;
      }
      await writePref({ authMode: 'org', orgHandle: chosen.handle, orgName: chosen.name });
      if (!silent) showStatus(t('orgApplied'));
      return true;
    } catch (e) {
      if (!silent) showStatus(t('orgApplyFailed'), true);
      return false;
    } finally {
      applyingOrg = false;
      $('use-org').disabled = false;
    }
  }

  // Ask the plugin runtime which organizations provide a Feishu app for the signed-in Cindy account.
  async function discoverOrgs() {
    try { await fetch('/wake'); } catch (e) { /* resend loop covers a slow wake */ }
    return new Promise(function (resolve) {
      var reqId = 'org-' + Date.now() + '-' + Math.random().toString(36).slice(2);
      var timer = null;
      var done = false;
      function finish(list) {
        if (done) return;
        done = true;
        clearInterval(timer);
        clearTimeout(deadline);
        bc.removeEventListener('message', onMessage);
        resolve(list);
      }
      function onMessage(ev) {
        var m = ev && ev.data;
        if (!m || m.type !== 'org-discover-result' || m.reqId !== reqId) return;
        var list = [];
        (Array.isArray(m.orgs) ? m.orgs : []).forEach(function (org) {
          if (org && typeof org.handle === 'string' && ORG_HANDLE_RE.test(org.handle)) {
            list.push({ handle: org.handle, name: typeof org.name === 'string' ? org.name : '' });
          }
        });
        finish(list);
      }
      var deadline = setTimeout(function () { finish([]); }, 12000);
      bc.addEventListener('message', onMessage);
      var send = function () { bc.postMessage({ type: 'org-discover', reqId: reqId }); };
      timer = setInterval(send, 400);
      send();
    });
  }

  var savingClient = false;
  async function saveClient() {
    if (savingClient) return;
    var clientId = $('app-id').value.trim();
    var clientSecret = $('app-secret').value.trim();
    if (!clientId || !clientSecret) { showStatus(t('needBoth'), true); return; }
    if (!/^cli_[A-Za-z0-9]+$/.test(clientId)) { showStatus(t('badAppId'), true); return; }
    savingClient = true;
    $('save-client').disabled = true;
    try {
      var r = await fetch('/oauth/' + KEY + '/client', {
        method: 'PUT',
        body: JSON.stringify({ clientId: clientId, clientSecret: clientSecret }),
      });
      if (r.status === 204 || r.status === 200) {
        $('app-secret').value = '';
        await writePref({ authMode: 'personal', orgHandle: '', orgName: '' });
        showStatus(t('clientSaveOk'));
      } else {
        showStatus(t('clientSaveFailed') + ' (' + r.status + ')', true);
      }
    } catch (e) {
      showStatus(t('clientSaveFailed'), true);
    } finally {
      savingClient = false;
      $('save-client').disabled = false;
      void load();
    }
  }

  // Mirrors ghost.json oauth.scopes; .tests/feishu.test.mjs keeps the two in sync.
  var SCOPES = [
      "offline_access",
      "docx:document",
      "bitable:app",
      "wiki:wiki",
      "drive:drive",
      "sheets:spreadsheet:read",
      "sheets:spreadsheet:write_only",
      "im:message",
      "im:message.send_as_user",
      "im:message:readonly",
    "im:message.group_msg:get_as_user",
    "im:message.p2p_msg:get_as_user",
      "im:chat:readonly",
      "im:resource",
      "search:message",
      "calendar:calendar",
      "contact:user.base:readonly",
      "contact:contact.base:readonly",
      "contact:user.email:readonly",
      "contact:user.department:readonly",
      "contact:user.department_path:readonly",
      "contact:department.base:readonly",
      "contact:user:search",
      "minutes:minutes:readonly",
      "minutes:minutes.artifacts:read",
      "minutes:minutes.search:read",
      "vc:meeting.meetingevent:read",
      "vc:meeting.meetingid:read",
      "vc:record:readonly",
      "vc:reserve:readonly",
      "vc:room:readonly",
      "task:task:read",
      "task:tasklist:read",
      "task:section:read",
      "task:custom_field:read",
      "task:comment:read",
      "task:attachment:read",
      "docs:document:import",
      "docx:document.block:convert",
      "im:message.reactions:read",
      "im:message.reactions:write_only",
      "approval:instance:read",
      "approval:instance:write",
      "approval:approval:read",
      "approval:task:read",
      "approval:task:write",
      "vc:meeting.search:read",
      "mail:user_mailbox:readonly",
      "mail:user_mailbox",
      "mail:user_mailbox.message:readonly",
      "mail:user_mailbox.message.address:read",
      "mail:user_mailbox.message.body:read",
      "mail:user_mailbox.message.subject:read",
      "mail:user_mailbox.message:send",
      "mail:user_mailbox.message:modify",
      "mail:user_mailbox.folder:read",
      "mail:user_mailbox.folder:write",
      "mail:user_mailbox.rule:read",
      "mail:user_mailbox.rule:write",
      "mail:user_mailbox.mail_contact:read",
      "mail:user_mailbox.mail_contact:write",
      "mail:user_mailbox.mail_contact.mail_address:read",
      "mail:user_mailbox.mail_contact.phone:read",
      "mail:event",
      "mail:public_mailbox:readonly"
  ];
  // Feishu lists mail:user_mailbox only for app identity. Do not request tenant access.
  var scopeText = JSON.stringify({
    scopes: { tenant: [], user: SCOPES.filter(function (scope) { return scope !== 'mail:user_mailbox'; }) }
  });
  function loadScopes() { $('scope-preview').textContent = scopeText; }
  async function copyText(source, status) {
    if (!source.textContent) return;
    status.textContent = '';
    var selection = window.getSelection();
    var range = document.createRange();
    range.selectNodeContents(source);
    selection.removeAllRanges();
    selection.addRange(range);

    // Use the normal selection copy command during the click. Cindy's settings
    // sandbox can deny the asynchronous Clipboard API.
    var copied = false;
    try {
      copied = document.execCommand('copy');
    } catch (_) {
      // Some hosts do not implement the editing command.
    }
    if (!copied) {
      try {
        await navigator.clipboard.writeText(source.textContent);
        copied = true;
      } catch (_) {
        // Leave the full text selected for keyboard copy.
      }
    }
    if (copied && selection.rangeCount === 1 && selection.getRangeAt(0) === range) {
      selection.removeAllRanges();
    }
    status.textContent = t(copied ? 'copied' : 'copyFailed');
  }

  var connecting = false;
  async function connect() {
    if (connecting) return;
    if (!clientConfigured) { showStatus(t('needClientFirst'), true); return; }
    connecting = true;
    var btn = $('connect');
    btn.disabled = true;
    showStatus(t('browserOpened'), true);
    try {
      var r = await fetch('/oauth/' + KEY + '/connect', { method: 'POST' });
      if (r.status !== 200) {
        showStatus(t('connectFailed') + ' (' + r.status + ')' + t('retry'));
        return;
      }
      var result = await r.json();
      if (result.ok) {
        showStatus(t('connected') + (result.account && result.account.label ? result.account.label : t('accountFallback')));
      } else {
        var text = CONNECT_ERRORS.indexOf(result.error) >= 0 ? t(result.error) : t('connectFailed') + ' (' + result.error + ')' + t('retry');
        if (result.detail) text += ': ' + result.detail;
        showStatus(text, true);
      }
    } catch (e) {
      showStatus(t('connectFailed') + t('retry'));
    } finally {
      connecting = false;
      btn.disabled = false;
      void load();
    }
  }

  var testSeq = 0;
  async function test() {
    var reqId = 'test-' + Date.now() + '-' + (++testSeq);
    var btn = $('test');
    btn.disabled = true;
    showStatus(t('testing'), true);
    try {
      await fetch('/wake');
    } catch (e) { /* 叫不醒也让重发兜底 */ }
    var settled = false;
    var timer = null;
    var deadline = setTimeout(function () {
      if (settled) return;
      settled = true;
      if (timer) clearInterval(timer);
      btn.disabled = false;
      showStatus(t('testTimeout'), true);
      void load();
    }, 15000);
    bc.addEventListener('message', function onMsg(ev) {
      var m = ev && ev.data;
      if (!m || m.type !== 'test-connection-result' || m.reqId !== reqId) return;
      if (settled) return;
      settled = true;
      bc.removeEventListener('message', onMsg);
      clearTimeout(deadline);
      if (timer) clearInterval(timer);
      btn.disabled = false;
      if (m.ok) {
        // 成功由系统提示(notify)宣告,页内不重复挂灰字,只清掉「正在连接…」。
        showStatus('');
      } else {
        // 失败保留页内:toast 几秒就消失,失败原因要留在页上照着修。
        showStatus(m.message || t('connectFailed'), true);
      }
      void load();
    });
    var send = function () { bc.postMessage({ type: 'test-connection', reqId: reqId }); };
    send();
    timer = setInterval(function () {
      if (settled) { clearInterval(timer); return; }
      send();
    }, 400);
  }

  $('connect').addEventListener('click', function () { void connect(); });
  $('test').addEventListener('click', function () { void test(); });
  $('save-client').addEventListener('click', function () { void saveClient(); });
  $('use-org').addEventListener('click', function () { void applyOrg(false).then(function () { void load(); }); });
  $('org-select').addEventListener('change', function () { renderClientState(lastEntry); });
  $('copy-redirect').addEventListener('click', function () { return copyText($('redirect-uri'), $('copy-redirect-status')); });
  $('copy-scopes').addEventListener('click', function () { return copyText($('scope-preview'), $('copy-scopes-status')); });
  $('redirect-uri').textContent = REDIRECT_URI;
  // Resolve the locale before any copy is shown: rows and status lines use it too.
  void resolveLocale().then(async function () {
    loadScopes();
    await readPref();
    await load();
    orgs = await discoverOrgs();
    orgsResolved = true;
    // First run with an organization app available: select it so the user only has to click "Connect account".
    if (orgs.length > 0 && !clientConfigured && !pref.authMode && await applyOrg(true)) {
      await load();
      return;
    }
    // Discovery only changes which authorization option is shown; the account list stays as loaded.
    renderClientState(lastEntry);
  });
})();

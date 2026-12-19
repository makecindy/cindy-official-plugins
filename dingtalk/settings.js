/**
 * DingTalk settings page. Data plane (host, same origin):
 *   GET  /oauth                                   → [{ key, clientConfigured, accounts }]
 *   PUT  /oauth/dingtalk_account/client           → { clientId, clientSecret? } write-only
 *   POST /oauth/dingtalk_account/connect          → host runs the browser authorization
 *   DELETE /oauth/dingtalk_account/accounts/<id>  → disconnect
 *   POST /oauth/dingtalk_account/default          → { accountId }
 *   GET/PUT /kv                                   → { authMode, handle, name, clientId }
 *   GET  /app-context                             → { context: { locale } } (only language source)
 * clientId in /kv is the app's public AppKey, used to subscribe to the user's
 * own message events; the AppSecret is written only to the host.
 */
(function () {
  'use strict';

  var KEY = 'dingtalk_account';
  var REDIRECT_URI = 'https://feishu-hook.cindy.app/dingtalk/plugin/oauth/callback';
  var CONNECT_ERRORS = ['NO_CLIENT_CONFIG', 'TIMEOUT', 'CANCELLED', 'CALLBACK_INVALID', 'EXCHANGE_FAILED', 'NETWORK', 'ACCOUNT_LIMIT', 'VAULT_WRITE_FAILED', 'LISTEN_FAILED', 'INVALID_CONFIG'];
  var APP_KEY = /^[A-Za-z0-9_.-]{4,128}$/;
  var bc = new BroadcastChannel('dingtalk');
  var locale = 'en';
  var pref = {};
  var apps = { orgs: [], official: null, reachable: true };
  var entry = null;
  var seq = 0;
  var statusTimer = null;

  function $(id) { return document.getElementById(id); }
  function t(key, values) { return dtText(locale, key, values) || key; }
  function applyLocale() {
    document.documentElement.lang = locale;
    document.querySelectorAll('[data-i18n]').forEach(function (node) { node.textContent = t(node.getAttribute('data-i18n')); });
  }
  function showStatus(text, sticky) {
    $('status').textContent = text;
    if (statusTimer) clearTimeout(statusTimer);
    if (!sticky) statusTimer = setTimeout(function () { $('status').textContent = ''; }, 4000);
  }

  async function resolveLocale() {
    try {
      var result = await (await fetch('/app-context')).json();
      locale = dtLocale(result && result.context && result.context.locale);
    } catch (e) { locale = 'en'; }
    applyLocale();
  }

  async function readPref() {
    try {
      var kv = await (await fetch('/kv')).json();
      pref = kv && typeof kv === 'object' ? kv : {};
    } catch (e) { pref = {}; }
  }

  async function writePref(next) {
    var current = {};
    try { current = await (await fetch('/kv')).json() || {}; } catch (e) { /* Start fresh. */ }
    var changed = current.authMode !== next.authMode || current.handle !== next.handle || current.clientId !== next.clientId;
    pref = Object.assign({}, current, next);
    await fetch('/kv', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(pref) });
    // Follow-ups subscribed with the previous app stop when the app changes.
    if (changed && current.authMode) void ask('account-changed', {}, 8000);
  }

  // Ask the plugin runtime; resend until it wakes up and answers once.
  function ask(type, payload, timeoutMs) {
    return new Promise(function (resolve) {
      var reqId = type + '-' + Date.now() + '-' + (++seq);
      var done = false;
      var timer = null;
      var deadline = null;
      function finish(value) {
        if (done) return;
        done = true;
        clearInterval(timer);
        clearTimeout(deadline);
        bc.removeEventListener('message', onMessage);
        resolve(value);
      }
      function onMessage(ev) {
        var m = ev && ev.data;
        if (m && m.type === type + '-result' && m.reqId === reqId) finish(m.result);
      }
      bc.addEventListener('message', onMessage);
      var send = function () { bc.postMessage(Object.assign({ type: type, reqId: reqId }, payload || {})); };
      fetch('/wake').catch(function () {}).then(function () {
        if (done) return;
        send();
        timer = setInterval(send, 400);
      });
      deadline = setTimeout(function () { finish(null); }, timeoutMs || 15000);
    });
  }

  function connectedAccounts() {
    return ((entry && entry.accounts) || []).filter(function (a) { return a.status === 'connected'; });
  }

  function renderAccounts() {
    var box = $('accounts');
    box.textContent = '';
    var accounts = (entry && entry.accounts) || [];
    $('accounts-empty').hidden = accounts.length > 0;
    accounts.forEach(function (a) {
      var row = document.createElement('div');
      row.className = 'account';
      var avatar = document.createElement('span');
      avatar.className = 'avatar-fallback';
      avatar.textContent = a.label ? String(a.label).slice(0, 1) : 'D';
      if (typeof a.avatarDataUrl === 'string' && a.avatarDataUrl.indexOf('data:image/') === 0) {
        avatar = document.createElement('img');
        avatar.className = 'avatar';
        avatar.alt = '';
        avatar.src = a.avatarDataUrl;
      }
      row.appendChild(avatar);
      var who = document.createElement('span');
      who.className = 'who';
      who.textContent = a.label || t('accountFallback') + ' ' + String(a.id).slice(0, 8);
      row.appendChild(who);
      var tag = document.createElement('span');
      tag.className = a.status === 'expired' ? 'tag expired' : 'tag';
      tag.textContent = a.status === 'expired' ? t('expired') : a.isDefault ? t('isDefault') : '';
      row.appendChild(tag);
      function mini(label, onClick) {
        var b = document.createElement('button');
        b.className = 'mini';
        b.type = 'button';
        b.textContent = label;
        b.addEventListener('click', onClick);
        row.appendChild(b);
      }
      if (!a.isDefault && a.status !== 'expired') {
        mini(t('makeDefault'), function () {
          void (async function () {
            // Follow-ups run on the current default account; stop them while its token still applies.
            await ask('account-changed', {}, 8000);
            await fetch('/oauth/' + KEY + '/default', { method: 'POST', body: JSON.stringify({ accountId: a.id }) });
            await load();
          })();
        });
      }
      mini(t('reauth'), function () { void connect(); });
      mini(t('disconnect'), function () {
        void fetch('/oauth/' + KEY + '/accounts/' + encodeURIComponent(a.id), { method: 'DELETE' }).then(function () {
          showStatus(t('disconnected') + (a.label || t('accountFallback')));
          void ask('account-changed', {}, 8000);
          void load();
        });
      });
      box.appendChild(row);
    });
  }

  function chosenOrg() {
    var handle = $('org-select').value;
    return apps.orgs.find(function (org) { return org.handle === handle; }) || apps.orgs[0] || null;
  }

  function renderApps() {
    var configured = !!(entry && entry.clientConfigured);
    var mode = configured ? pref.authMode : '';
    var orgs = apps.orgs;
    $('org-panel').hidden = orgs.length === 0;
    if (orgs.length) {
      var select = $('org-select');
      if (select.options.length !== orgs.length) {
        select.textContent = '';
        orgs.forEach(function (org) {
          var option = document.createElement('option');
          option.value = org.handle;
          option.textContent = org.name || t('orgFallbackName');
          select.appendChild(option);
        });
        if (pref.handle) select.value = pref.handle;
      }
      select.hidden = orgs.length < 2;
      var org = chosenOrg();
      var name = (org && org.name) || t('orgFallbackName');
      $('org-state').textContent = mode === 'org' && pref.handle === (org && org.handle) ? t('usingOrg', { name: name }) : t('orgAvailable', { name: name });
    }
    $('official-panel').hidden = !apps.official;
    if (apps.official) $('official-state').textContent = mode === 'official' ? t('usingOfficial') : t('officialAvailable');
    var noApp = !orgs.length && !apps.official;
    $('no-app').hidden = !noApp;
    $('no-app').textContent = apps.reachable ? t('noAppHint') : t('discoveryFailed');
    $('personal-panel').open = noApp || mode === 'personal';
    $('client-state').textContent = mode === 'personal' ? t('usingPersonal') : mode ? t('switchReconnect') : t('clientMissing');
    if (mode === 'personal' && pref.clientId && !$('app-key').value) $('app-key').value = pref.clientId;
  }

  async function load() {
    try {
      var list = await (await fetch('/oauth')).json();
      entry = (Array.isArray(list) ? list : []).find(function (item) { return item && item.key === KEY; }) || null;
    } catch (e) {
      showStatus(t('loadFailed'), true);
    }
    renderAccounts();
    renderApps();
  }

  async function useApp(mode, app) {
    if (!app) return false;
    var r = await fetch('/oauth/' + KEY + '/client', { method: 'PUT', body: JSON.stringify({ clientId: app.handle }) });
    if (r.status !== 200 && r.status !== 204) { showStatus(t('switchFailed') + ' (' + r.status + ')', true); return false; }
    await writePref({ authMode: mode, handle: app.handle, name: app.name || '', clientId: app.clientId || '' });
    return true;
  }

  async function saveClient() {
    var clientId = $('app-key').value.trim();
    var clientSecret = $('app-secret').value.trim();
    if (!clientId || !clientSecret) { showStatus(t('needBoth'), true); return; }
    if (!APP_KEY.test(clientId) || /^(?:dorg_|official$)/.test(clientId)) { showStatus(t('badAppKey'), true); return; }
    $('save-client').disabled = true;
    try {
      var r = await fetch('/oauth/' + KEY + '/client', { method: 'PUT', body: JSON.stringify({ clientId: clientId, clientSecret: clientSecret }) });
      if (r.status === 200 || r.status === 204) {
        $('app-secret').value = '';
        await writePref({ authMode: 'personal', handle: '', name: '', clientId: clientId });
        showStatus(t('clientSaveOk'));
      } else {
        showStatus(t('clientSaveFailed') + ' (' + r.status + ')', true);
      }
    } catch (e) {
      showStatus(t('clientSaveFailed'), true);
    } finally {
      $('save-client').disabled = false;
      void load();
    }
  }

  var connecting = false;
  async function connect() {
    if (connecting) return;
    if (!(entry && entry.clientConfigured)) { showStatus(t('NO_CLIENT_CONFIG'), true); return; }
    connecting = true;
    $('connect').disabled = true;
    showStatus(t('browserOpened'), true);
    try {
      var r = await fetch('/oauth/' + KEY + '/connect', { method: 'POST' });
      if (r.status !== 200) { showStatus(t('connectFailed') + ' (' + r.status + ')' + t('retry'), true); return; }
      var result = await r.json();
      if (result.ok) {
        showStatus(t('connected') + ((result.account && result.account.label) || t('accountFallback')));
        void checkAccess();
      } else {
        var text = CONNECT_ERRORS.indexOf(result.error) >= 0 ? t(result.error) : t('connectFailed') + ' (' + result.error + ')' + t('retry');
        showStatus(text, true);
      }
    } catch (e) {
      showStatus(t('connectFailed') + t('retry'), true);
    } finally {
      connecting = false;
      $('connect').disabled = false;
      void load();
    }
  }

  async function connectWith(mode) {
    var ok = await useApp(mode, mode === 'org' ? chosenOrg() : apps.official);
    await load();
    if (ok) await connect();
  }

  function renderAccess(access) {
    if (!access || typeof access.reason !== 'string') { $('access-panel').hidden = true; return; }
    $('access-panel').hidden = false;
    var key = 'access_' + access.reason;
    $('access-state').textContent = t(key) + (access.applied ? ' ' + t('accessApplied') : '');
    $('access-state').className = access.enabled ? 'note' : 'note warn';
    $('access-console').hidden = access.enabled;
    $('apply-row').hidden = true;
    if (access.canApply) void loadAdmins();
  }

  async function loadAdmins() {
    var result = await ask('access-admins', {}, 15000);
    var admins = result && Array.isArray(result.admins) ? result.admins : [];
    var select = $('admin-select');
    select.textContent = '';
    admins.forEach(function (admin) {
      var option = document.createElement('option');
      option.value = admin.staffId;
      option.textContent = admin.name || admin.staffId;
      select.appendChild(option);
    });
    $('apply-row').hidden = admins.length === 0;
  }

  async function checkAccess() {
    if (!connectedAccounts().length) return;
    renderAccess(await ask('access-status', {}, 15000));
  }

  async function test() {
    $('test').disabled = true;
    showStatus(t('testing'), true);
    var result = await ask('test-connection', {}, 20000);
    $('test').disabled = false;
    if (!result) { showStatus(t('testTimeout'), true); return; }
    if (result.ok === false) {
      showStatus(result.message || t('connectFailed'), true);
      if (result.access) renderAccess(result.access);
      return;
    }
    showStatus(t('testOk', { name: result.name || t('accountFallback') }));
    renderAccess(result.access);
  }

  async function apply() {
    var admin = $('admin-select').value;
    if (!admin) return;
    $('apply').disabled = true;
    var result = await ask('access-apply', { adminStaffId: admin }, 15000);
    $('apply').disabled = false;
    if (result && result.applied) { showStatus(t('applySent'), true); $('apply-row').hidden = true; }
    else showStatus(t('applyFailed') + (result && result.message ? ': ' + result.message : ''), true);
  }

  function renderIm(im) {
    $('im-panel').hidden = !(im && im.enabled);
    if (!im || !im.enabled) return;
    $('im-state').textContent = im.linked ? t('orgImLinked', { bot: im.botName || '' }) : t('orgImLink');
    $('im-open').dataset.connect = im.linked ? '' : '1';
  }

  async function copyRedirect() {
    var source = $('redirect-uri');
    var selection = window.getSelection();
    var range = document.createRange();
    range.selectNodeContents(source);
    selection.removeAllRanges();
    selection.addRange(range);
    var copied = false;
    try { copied = document.execCommand('copy'); } catch (e) { /* Not supported. */ }
    if (!copied) {
      try { await navigator.clipboard.writeText(source.textContent); copied = true; } catch (e) { /* Leave it selected. */ }
    }
    $('copy-status').textContent = t(copied ? 'copied' : 'copyFailed');
  }

  $('use-org').addEventListener('click', function () { void connectWith('org'); });
  $('use-official').addEventListener('click', function () { void connectWith('official'); });
  $('org-select').addEventListener('change', renderApps);
  $('save-client').addEventListener('click', function () { void saveClient(); });
  $('connect').addEventListener('click', function () { void connect(); });
  $('test').addEventListener('click', function () { void test(); });
  $('apply').addEventListener('click', function () { void apply(); });
  $('copy-redirect').addEventListener('click', function () { void copyRedirect(); });
  $('im-open').addEventListener('click', function () { void ask('org-open-im', { connect: $('im-open').dataset.connect === '1' }, 8000); });
  $('redirect-uri').textContent = REDIRECT_URI;
  bc.addEventListener('message', function (ev) {
    if (ev && ev.data && ev.data.type === 'host-context-changed') void start();
  });

  async function start() {
    await resolveLocale();
    await readPref();
    await load();
    var found = await ask('org-discover', {}, 12000);
    apps = found && Array.isArray(found.orgs) ? found : { orgs: [], official: null, reachable: false };
    renderApps();
    renderIm(found && found.im);
    void checkAccess();
  }
  void start();
})();

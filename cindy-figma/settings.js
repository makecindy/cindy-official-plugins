(function () {
  'use strict';

  var SECRET_KEY = 'figma_token';
  var bc = new BroadcastChannel('cindy-figma');
  var saved = false;
  var tail = '';
  var identity = null;
  var stepsExpanded = true;
  var openStepId = 'step-create';
  var rebindMode = false;
  var statusTimer = null;
  var testSeq = 0;
  var cancelActiveTest = null;
  var locale = 'en';

  var COPY = {
    en: {
      subtitle: 'Paste a Figma link in chat to inspect designs, write UI code, export slices, and reply to comments.',
      notConnected: 'Not connected',
      notConnectedMeta: 'Complete the two steps below to start using Figma in Cindy.',
      rebindTitle: 'Replace Figma token',
      rebindMeta: 'Paste a new Personal Access Token and click Save & Verify.',
      savedUnchecked: 'Token saved',
      savedUncheckedMeta: 'Click Verify to confirm your Figma account connection.',
      connectedPrefix: 'Connected as ',
      connectedFallback: 'Figma account',
      tokenTailPrefix: 'Token ending in ',
      summaryPending: 'Not configured',
      summaryRebind: 'Updating token',
      summaryWaitVerify: 'Ready to verify',
      summaryDone: 'Connected',
      clear: 'Clear',
      connect: 'I have a token',
      verify: 'Verify',
      replace: 'Replace token',
      setupSteps: 'Setup steps',
      hideSteps: 'Hide steps',
      showSteps: 'Show steps',
      step1Title: 'Create a personal access token',
      step1Desc: 'Figma Settings → Security → Personal access tokens',
      step1Body: 'Select Generate new token and name it Cindy. For design links and exports, select these two read permissions.',
      scopeAccount: 'Verify account',
      scopeDesign: 'Read and export',
      scopeMore: 'Search, comments and other optional permissions',
      step1Copy: 'Copy the token before leaving Figma. It is shown only once. Paste it in step 2, never in chat.',
      search: 'Search team folders by name',
      lookup: 'Find a component by key',
      viewComments: 'Read comments',
      editComments: 'Post, reply or delete comments',
      versions: 'Version history',
      fileLibrary: 'File components and styles',
      teamLibrary: 'Team libraries',
      devLinks: 'Dev Mode links',
      variables: 'Variables (Enterprise)',
      projects: 'List legacy projects',
      openFigmaSettings: 'Open Figma Settings ↗',
      step2Title: 'Save & verify token',
      step2Desc: 'Paste the token starting with figd_',
      tokenPlaceholderNew: 'Paste figd_…',
      tokenPlaceholderReplace: 'Paste a new figd_… token to replace',
      show: 'Show',
      hide: 'Hide',
      saveAndVerify: 'Save & Verify',
      vaultHelper: "Encrypted in Cindy's vault and sent only as X-Figma-Token to api.figma.com.",
      done: 'Done',
      current: 'Current',
      pending: 'Pending',
      pasteFirst: 'Paste a Figma Personal Access Token first.',
      saving: 'Saving token securely…',
      saveFailed: 'Could not save token. Please try again.',
      verifying: 'Verifying token against Figma (/v1/me)…',
      verifyOk: 'Account verified. Try a Figma design link in chat to check file access.',
      verifyTimeout: 'Verification timed out. Try clicking Verify again.',
      clearing: 'Removing saved token…',
      cleared: 'Figma token cleared.',
      clearFailed: 'Could not clear token. Please try again.',
      loadFailed: 'Could not load connection status.',
    },
    'zh-CN': {
      subtitle: '把 Figma 链接发给 Cindy，即可看设计稿、照着写页面代码、导出切图和回复评论。',
      notConnected: '尚未连接',
      notConnectedMeta: '完成下面 2 个步骤后即可在 Cindy 中使用 Figma。',
      rebindTitle: '更换 Figma 令牌',
      rebindMeta: '粘贴新的 Personal Access Token 后点击保存并检查。',
      savedUnchecked: '令牌已保存',
      savedUncheckedMeta: '点击「验证连接」确认当前 Figma 账号状态。',
      connectedPrefix: '已连接：',
      connectedFallback: 'Figma 账号',
      tokenTailPrefix: '令牌尾号 ',
      summaryPending: '尚未完成',
      summaryRebind: '正在更换令牌',
      summaryWaitVerify: '待验证',
      summaryDone: '已完成配置',
      clear: '清除',
      connect: '已有令牌，去填写',
      verify: '验证连接',
      replace: '更换令牌',
      setupSteps: '配置步骤',
      hideSteps: '收起步骤',
      showSteps: '展开步骤',
      step1Title: '创建个人访问令牌',
      step1Desc: 'Figma Settings → Security → Personal access tokens',
      step1Body: '点击「Generate new token」，名称可填 Cindy。用链接看稿、导出素材，只需勾选下面两项。',
      scopeAccount: '验证账号',
      scopeDesign: '读稿和导出',
      scopeMore: '按需加选搜文件、评论等权限',
      step1Copy: '生成后立即复制，令牌只显示一次。回到第 2 步粘贴，请勿发到聊天里。',
      search: '按名称搜团队文件',
      lookup: '按 Key 查组件来源',
      viewComments: '查看评论',
      editComments: '发表、回复或删除评论',
      versions: '历史版本',
      fileLibrary: '文件组件和样式',
      teamLibrary: '团队组件库',
      devLinks: 'Dev Mode 链接',
      variables: '变量（企业套餐）',
      projects: '列出旧版项目',
      openFigmaSettings: '打开 Figma 账号设置 ↗',
      step2Title: '粘贴令牌并验证账号',
      step2Desc: '粘贴以 figd_ 开头的访问令牌',
      tokenPlaceholderNew: '粘贴 figd_…',
      tokenPlaceholderReplace: '粘贴新的 figd_… 令牌以替换',
      show: '显示',
      hide: '隐藏',
      saveAndVerify: '保存并检查',
      vaultHelper: '令牌保存在 Cindy 加密保险库，只以 X-Figma-Token 发往 api.figma.com。',
      done: '已完成',
      current: '当前步骤',
      pending: '待完成',
      pasteFirst: '请先粘贴 Figma Personal Access Token。',
      saving: '正在安全保存令牌…',
      saveFailed: '保存失败，请重试。',
      verifying: '正在向 Figma (/v1/me) 验证令牌…',
      verifyOk: '账号验证成功。发一条设计稿链接给 Cindy 试试能否读稿。',
      verifyTimeout: '验证超时，请再次点击验证连接。',
      clearing: '正在清除已保存的令牌…',
      cleared: '已清除 Figma 令牌。',
      clearFailed: '清除失败，请重试。',
      loadFailed: '连接状态加载失败，请稍后重试。',
    },
  };

  function $(id) {
    return document.getElementById(id);
  }

  function t(key) {
    var table = COPY[locale] || COPY.en;
    return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : COPY.en[key];
  }

  function randomId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return 'figma-test-' + crypto.randomUUID();
    }
    var bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    var hex = '';
    for (var i = 0; i < bytes.length; i++) {
      var h = bytes[i].toString(16);
      hex += h.length === 1 ? '0' + h : h;
    }
    return 'figma-test-' + hex;
  }

  function showStatus(text, sticky) {
    $('status').textContent = text || '';
    if (statusTimer) clearTimeout(statusTimer);
    if (!sticky && text) {
      statusTimer = setTimeout(function () {
        $('status').textContent = '';
      }, 6000);
    }
  }

  function applyStaticCopy() {
    document.documentElement.lang = locale;
    $('page-subtitle').textContent = t('subtitle');
    $('clear').textContent = t('clear');
    $('steps-title').textContent = t('setupSteps');
    $('step1-title').textContent = t('step1Title');
    $('step1-desc').textContent = t('step1Desc');
    $('step1-body').textContent = t('step1Body');
    $('scope-account').textContent = t('scopeAccount');
    $('scope-design').textContent = t('scopeDesign');
    $('scope-more').textContent = t('scopeMore');
    $('step1-copy').textContent = t('step1Copy');
    var list = $('scope-list');
    list.textContent = '';
    [
      ['search', 'folders:read'],
      ['lookup', 'library_assets:read'],
      ['viewComments', 'file_comments:read'],
      ['editComments', 'file_comments:write'],
      ['versions', 'file_versions:read'],
      ['fileLibrary', 'library_content:read'],
      ['teamLibrary', 'team_library_content:read'],
      ['devLinks', 'file_dev_resources:read'],
      ['variables', 'file_variables:read'],
      ['projects', 'projects:read'],
    ].forEach(function (pair) {
      var row = document.createElement('div');
      var label = document.createElement('dt');
      var value = document.createElement('dd');
      var code = document.createElement('code');
      label.textContent = t(pair[0]);
      code.textContent = pair[1];
      value.appendChild(code);
      row.append(label, value);
      list.appendChild(row);
    });
    $('open-figma-settings').textContent = t('openFigmaSettings');
    $('step2-title').textContent = t('step2Title');
    $('step2-desc').textContent = t('step2Desc');
    $('save').textContent = t('saveAndVerify');
    $('test').textContent = t('verify');
    $('vault-helper').textContent = t('vaultHelper');
    syncEye();
  }

  function currentState() {
    if (!saved) {
      return {
        status: t('notConnected'),
        meta: t('notConnectedMeta'),
        complete: false,
        summary: t('summaryPending'),
      };
    }
    if (rebindMode) {
      return {
        status: t('rebindTitle'),
        meta: t('rebindMeta'),
        complete: false,
        summary: t('summaryRebind'),
      };
    }
    if (identity && (identity.handle || identity.email)) {
      var label = identity.handle || identity.email || t('connectedFallback');
      var parts = [];
      if (identity.email && identity.email !== label) parts.push(identity.email);
      if (tail) parts.push(t('tokenTailPrefix') + tail);
      return {
        status: t('connectedPrefix') + label,
        meta: parts.join(' · ') || t('summaryDone'),
        complete: true,
        summary: t('summaryDone'),
      };
    }
    return {
      status: t('savedUnchecked'),
      meta: tail ? t('tokenTailPrefix') + tail + ' · ' + t('savedUncheckedMeta') : t('savedUncheckedMeta'),
      complete: false,
      summary: t('summaryWaitVerify'),
    };
  }

  function setStep(stepEl, stateClass, resultText, expanded) {
    stepEl.classList.remove('is-complete', 'is-active', 'is-pending', 'is-open');
    stepEl.classList.add(stateClass);
    stepEl.querySelector('.step-result').textContent = resultText;
    stepEl.querySelector('.step-head').setAttribute('aria-expanded', expanded ? 'true' : 'false');
    stepEl.querySelector('.chevron').textContent = expanded ? '⌃' : '⌄';
    if (expanded) stepEl.classList.add('is-open');
  }

  function render() {
    var state = currentState();
    $('connection-row').classList.toggle('needs-attention', !state.complete);
    $('hero-status').textContent = state.status;
    $('account-meta').textContent = state.meta;
    $('steps-summary').textContent = state.summary;
    $('clear').hidden = !saved;
    $('clear').disabled = !saved;
    $('rebind').textContent = state.complete ? t('replace') : (saved ? t('verify') : t('connect'));
    $('test').disabled = !saved;
    $('token').placeholder = saved ? t('tokenPlaceholderReplace') : t('tokenPlaceholderNew');

    var step1State = saved ? ['is-complete', t('done')] : ['is-active', t('current')];
    var step2State = state.complete
      ? ['is-complete', t('done')]
      : (saved || rebindMode ? ['is-active', t('current')] : ['is-pending', t('pending')]);

    setStep($('step-create'), step1State[0], step1State[1], openStepId === 'step-create');
    setStep($('step-token'), step2State[0], step2State[1], openStepId === 'step-token');

    var section = $('steps-section');
    section.classList.toggle('expanded', stepsExpanded);
    $('steps-toggle').setAttribute('aria-expanded', stepsExpanded ? 'true' : 'false');
    $('toggle-copy').textContent = stepsExpanded ? t('hideSteps') : t('showSteps');
    section.querySelector('.toggle-chevron').textContent = stepsExpanded ? '⌃' : '⌄';
  }

  function syncEye() {
    var input = $('token');
    var eye = $('eye');
    var empty = input.value.length === 0;
    eye.hidden = empty;
    if (empty) {
      input.type = 'password';
      eye.textContent = t('show');
    } else {
      eye.textContent = input.type === 'password' ? t('show') : t('hide');
    }
  }

  async function detectHostLocale() {
    try {
      var res = await fetch('/app-context');
      if (res.ok) {
        var payload = await res.json();
        var hostLocale = payload && payload.context && payload.context.locale;
        if (typeof hostLocale === 'string' && hostLocale.toLowerCase().indexOf('zh') === 0) {
          locale = 'zh-CN';
        } else {
          locale = 'en';
        }
      }
    } catch (e) {
      locale = 'en';
    }
    applyStaticCopy();
  }

  async function load() {
    try {
      var nextSaved = false;
      var nextTail = '';
      var secrets = await (await fetch('/secrets')).json();
      if (Array.isArray(secrets)) {
        for (var i = 0; i < secrets.length; i++) {
          if (secrets[i] && secrets[i].key === SECRET_KEY) {
            nextSaved = Boolean(secrets[i].saved);
            nextTail = secrets[i].tail || '';
          }
        }
      }
      saved = nextSaved;
      tail = nextTail;
      identity = null;
      if (saved) {
        try {
          var kv = await (await fetch('/kv')).json();
          if (kv && kv.figmaIdentity && typeof kv.figmaIdentity === 'object') {
            identity = kv.figmaIdentity;
          }
        } catch (e) {
          /* Ignore cached identity read errors. */
        }
      }
      if (!saved) {
        rebindMode = false;
        stepsExpanded = true;
        openStepId = 'step-create';
      } else if (!rebindMode && identity && (identity.handle || identity.email)) {
        stepsExpanded = false;
        openStepId = '';
      } else {
        stepsExpanded = true;
        openStepId = 'step-token';
      }
      render();
    } catch (e) {
      showStatus(t('loadFailed'), true);
    }
  }

  async function clearCachedIdentity() {
    try { localStorage.removeItem('figma.folderIndex.v1'); } catch (e) { /* Optional storage. */ }
    bc.postMessage({ type: 'clear-folder-index' });
    try {
      var kv = await (await fetch('/kv')).json();
      if (kv && typeof kv === 'object' && Object.prototype.hasOwnProperty.call(kv, 'figmaIdentity')) {
        delete kv.figmaIdentity;
        await fetch('/kv', { method: 'PUT', body: JSON.stringify(kv) });
      }
    } catch (e) {
      /* Non-fatal cache cleanup error. */
    }
  }

  async function save() {
    var value = $('token').value.trim();
    if (!value) {
      showStatus(t('pasteFirst'));
      return;
    }
    ++testSeq;
    if (cancelActiveTest) cancelActiveTest();
    $('save').disabled = true;
    showStatus(t('saving'), true);
    try {
      var res = await fetch('/secrets/' + SECRET_KEY, {
        method: 'PUT',
        body: JSON.stringify({ value: value }),
      });
      if (res.status !== 204) {
        showStatus(t('saveFailed') + ' (HTTP ' + res.status + ')', true);
        return;
      }
      $('token').value = '';
      syncEye();
      identity = null;
      rebindMode = false;
      await clearCachedIdentity();
      await load();
      await verify();
    } catch (e) {
      showStatus(t('saveFailed'), true);
    } finally {
      $('save').disabled = false;
    }
  }

  async function verify() {
    var generation = ++testSeq;
    var reqId = randomId();
    if (cancelActiveTest) cancelActiveTest();
    $('test').disabled = true;
    showStatus(t('verifying'), true);

    try {
      await fetch('/wake');
    } catch (e) {
      /* Broadcast resend handles waking main.js. */
    }
    if (generation !== testSeq) return;

    var settled = false;
    var resendTimer = null;
    var deadline = null;

    function cleanup() {
      bc.removeEventListener('message', onMessage);
      if (deadline) clearTimeout(deadline);
      if (resendTimer) clearInterval(resendTimer);
      if (cancelActiveTest === cancel) cancelActiveTest = null;
    }

    function cancel() {
      if (settled) return;
      settled = true;
      cleanup();
    }

    function onMessage(event) {
      var data = event && event.data;
      if (!data || data.type !== 'test-connection-result' || data.reqId !== reqId) return;
      if (settled) return;
      settled = true;
      cleanup();
      $('test').disabled = !saved;
      if (data.ok) {
        identity = data.identity || null;
        rebindMode = false;
        stepsExpanded = false;
        openStepId = '';
        render();
        showStatus(t('verifyOk'));
      } else {
        identity = null;
        stepsExpanded = true;
        openStepId = 'step-token';
        render();
        showStatus(data.message || t('saveFailed'), true);
      }
    }

    cancelActiveTest = cancel;
    bc.addEventListener('message', onMessage);
    bc.postMessage({ type: 'test-connection', reqId: reqId });
    resendTimer = setInterval(function () {
      if (!settled) bc.postMessage({ type: 'test-connection', reqId: reqId });
    }, 800);
    deadline = setTimeout(function () {
      if (settled) return;
      settled = true;
      cleanup();
      $('test').disabled = !saved;
      showStatus(t('verifyTimeout'), true);
    }, 15000);
  }

  async function clearToken() {
    ++testSeq;
    if (cancelActiveTest) cancelActiveTest();
    $('clear').disabled = true;
    showStatus(t('clearing'), true);
    try {
      var res = await fetch('/secrets/' + SECRET_KEY, { method: 'DELETE' });
      if (res.status !== 204 && res.status !== 404) {
        showStatus(t('clearFailed') + ' (HTTP ' + res.status + ')', true);
        return;
      }
      await clearCachedIdentity();
      identity = null;
      rebindMode = false;
      await load();
      showStatus(t('cleared'));
    } catch (e) {
      showStatus(t('clearFailed'), true);
    } finally {
      $('clear').disabled = !saved;
    }
  }

  $('steps-toggle').addEventListener('click', function () {
    stepsExpanded = !stepsExpanded;
    if (stepsExpanded && !openStepId) {
      openStepId = saved ? 'step-token' : 'step-create';
    }
    render();
  });

  ['step-create', 'step-token'].forEach(function (stepId) {
    $(stepId).querySelector('.step-head').addEventListener('click', function () {
      stepsExpanded = true;
      openStepId = openStepId === stepId ? '' : stepId;
      render();
    });
  });

  $('token').addEventListener('input', syncEye);
  $('token').addEventListener('keydown', function (event) {
    if (event.key === 'Enter') {
      event.preventDefault();
      void save();
    }
  });
  $('eye').addEventListener('click', function () {
    var input = $('token');
    input.type = input.type === 'password' ? 'text' : 'password';
    syncEye();
  });
  $('save').addEventListener('click', function () { void save(); });
  $('test').addEventListener('click', function () { void verify(); });
  $('clear').addEventListener('click', function () { void clearToken(); });
  $('rebind').addEventListener('click', function () {
    if (!saved) {
      stepsExpanded = true;
      openStepId = 'step-token';
      render();
      $('token').focus();
      return;
    }
    if (identity && (identity.handle || identity.email)) {
      rebindMode = !rebindMode;
      stepsExpanded = rebindMode;
      openStepId = rebindMode ? 'step-token' : '';
      render();
      if (rebindMode) $('token').focus();
      return;
    }
    void verify();
  });

  void detectHostLocale().then(load);
})();

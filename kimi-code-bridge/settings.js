(function () {
  'use strict';

  var CHANNEL_NAME = 'kimi-code-bridge';
  var HARNESS_ID = 'kimi-code';
  var KAP_ADV_KEYS = ['kapAutoStart', 'defaultPermissionMode', 'defaultModel', 'defaultCwd', 'kapAccountDir'];
  var WIN_ID = (typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function')
    ? crypto.randomUUID().slice(0, 8)
    : (Math.random().toString(36).slice(2, 10) + '-' + Date.now().toString(36));
  var channel = new BroadcastChannel(CHANNEL_NAME);
  var $ = function (id) { return document.getElementById(id); };

  var COPY = {
    en: {
      title: 'Kimi Code',
      checking: 'Checking…',
      ready: 'Ready',
      notInstalled: 'CLI not found',
      notRunnable: 'CLI failed',
      error: 'Error',
      initTimeout: 'Could not reach the Kimi Code plugin background page. Reopen Settings or reload the plugin.',
      reqTimeout: 'Request timed out waiting for plugin response. Please try again.',
      version: 'CLI version',
      path: 'CLI path',
      caps: 'Capabilities',
      capsFull: 'Mid-turn steering · Remote workspace · Multi-protocol routing',
      capsOld: 'Upgrade Kimi CLI to ≥ 2.11.0 for mid-turn steering & remote workspace',
      unknown: '—',
      customPath: 'Custom CLI path',
      pathPlaceholder: 'Path to kimi, kimi.exe, kimi.cmd, or dist/main.mjs',
      pathSave: 'Save',
      pathReset: 'Use auto',
      pathSaved: 'Custom path saved and verified.',
      pathCleared: 'Switched back to automatic discovery.',
      pathErrEmpty: 'Enter the full path to the kimi executable or dist/main.mjs.',
      pathErrMissing: 'File does not exist or is not executable.',
      pathErrShim: 'Could not locate @moonshot-ai/kimi-code/dist/main.mjs next to this wrapper. Choose kimi.exe or dist/main.mjs directly.',
      pathErrRun: 'Could not run `--version` from that path.',
      accountsTitle: 'Accounts & models',
      accountsText: 'Recommended: run `kimi login` once in your terminal to reuse a single local login (~/.kimi-code or KIMI_CODE_HOME) with one device_id. Models load dynamically from CLI, Free accounts may have no quota windows, and the 7 `$kimi` session tools are off by default. Isolated-account probing is off by default.',
      regionHint: 'Mainland China (kimi.com) and Global (kimi.ai) accounts are separate. Check your selected region if login or model loading fails.',
      isoEnable: 'Enable isolated-account probing',
      isoDisable: 'Disable isolated-account probing',
      isoPrinciple: 'How it works: isolated accounts added in Cindy Model Providers always stay in their own KIMI_CODE_HOME and device_id. When enabled, this plugin launches a short-lived temporary `kimi web --json` server to probe real identity & quota (in-memory Bearer token, no persistent server.token; runtime metadata stays inside that account dir). When off, already-running scoped KAP services can still be borrowed and ACP can still list models (0 temporary `kimi web` spawns).',
      isoLimits: 'Limitations & risk notice: clicking "Add account" repeatedly in Cindy creates a brand-new UUID directory and device_id each time (do not add the same account multiple times, as multiple device_ids refreshing tokens may trigger risk control). Cross-session `$kimi` tools do not auto-switch to isolated accounts — set "KAP account dir" below manually if needed.',
      isoEnabledNote: 'Isolated-account probing enabled.',
      isoDisabledNote: 'Isolated-account probing disabled (0 temporary `kimi web` spawns; local `kimi login` recommended).',
      signedInCli: 'Default CLI/KAP login: signed in',
      signedInUnverified: 'Default CLI login: credentials file present (unverified via KAP)',
      signedOut: 'Default CLI login (~/.kimi-code or KIMI_CODE_HOME): no credentials file — Cindy Model Providers logins use separate isolated directories',
      authRejected: 'Default CLI/KAP login: KAP rejected authentication — run `kimi login` or restart kimi web',
      openProviders: 'Open Model Providers',
      openProvidersFail: 'Could not open Model Providers automatically. Open Settings → Model Providers → Kimi Code manually.',
      kapConnect: 'Start local KAP',
      kapConnecting: 'Starting KAP…',
      kapConnected: 'Connected to local KAP service — quota updated.',
      kapConnectedTarget: 'Connected to configured KAP target ({target}).',
      kapConnectedNoUsage: 'Connected to local KAP service, but quota data is currently unavailable.',
      kapConnectFail: 'Could not connect to local KAP.',
      kapTitle: 'Cross-surface session tools',
      kapToggleLabel: 'Enable $kimi session tools',
      kapToolsDesc: 'Optional. Turn on to let Cindy inspect, hand off, follow up, steer, approve, and cancel persistent `kimi web` / Kimi Desktop sessions. Off by default; read-only `kimi_usage` remains available and only probes an already-running local KAP service while this switch is off.',
      kapToggleOn: 'Cross-surface session tools enabled.',
      kapToggleOff: 'Cross-surface session tools disabled.',
      unsaved: 'Unsaved',
      kapAutoStart: 'Auto-start local `kimi web` during active session tool calls',
      kapPerm: 'Permission ceiling',
      permManual: 'manual — Ask before edits and commands',
      permAuto: 'auto — Auto-approve routine actions',
      permYolo: 'yolo — Full autonomy (caution)',
      kapModel: 'Default handoff model',
      kapModelPh: 'e.g. kimi-code/k3.2-flash (optional)',
      kapCwd: 'Default working dir',
      kapCwdPh: 'Optional absolute local directory',
      kapAccountDir: 'KAP account dir',
      kapAccountDirPh: 'Optional absolute Kimi home (blank = default ~/.kimi-code)',
      kapAccountSave: 'Apply',
      kapAccountReset: 'Use default',
      kapTargetHelp: 'Controls which Kimi home is used by `kimi_usage`, "Start local KAP", diagnostics, and session tools. Isolated Model Providers accounts read their own identity & quota only when isolated-account probing is enabled or that account already has a running KAP service.',
      kapTargetSaved: 'KAP account target saved.',
      kapTargetReset: 'KAP account target reset to default.',
      kapTargetInvalid: 'Configured KAP account directory is invalid; reset or replace it before using KAP tools.',
      kapSave: 'Save rules',
      kapHelp: 'All 5 mutating tools (handoff, send, steer, approve, cancel) always require per-call confirmation. Auto-start for `kimi_usage` requires session tools, auto-start, and credentials in the target directory (configured KAP account dir or default ~/.kimi-code / KIMI_CODE_HOME); while session tools are off, `kimi_usage` only probes an already-running local KAP.',
      kapSaved: 'Session rules saved.',
      kapNoChanges: 'No pending changes.',
      kapFailed: 'Failed to save settings.',
      diagTitle: 'Environment self-check',
      diagDesc: 'Generate a redacted summary of CLI version, Git Bash (Windows), region marker, proxy key names, and KAP status.',
      diagRun: 'Run self-check',
      diagRunning: 'Checking…',
      diagCopy: 'Copy report',
      diagCopied: 'Diagnostics copied.',
      diagCopyFail: 'Could not copy automatically — select the text above.',
    },
    'zh-CN': {
      title: 'Kimi Code',
      checking: '检测中…',
      ready: '已就绪',
      notInstalled: '未找到 CLI',
      notRunnable: 'CLI 不可用',
      error: '出错',
      initTimeout: '未能连接 Kimi Code 插件后台页，请重新打开设置或重载插件。',
      reqTimeout: '等待插件响应超时，请重试。',
      version: 'CLI 版本',
      path: 'CLI 路径',
      caps: '核心能力',
      capsFull: '原生轮中插话 · 远程工作区隔离 · 四协议模型路由',
      capsOld: '升级 Kimi CLI 至 ≥ 2.11.0 可启用原生插话与远程工作区隔离',
      unknown: '—',
      customPath: '自定义路径',
      pathPlaceholder: 'kimi、kimi.exe、kimi.cmd 或 dist/main.mjs 完整路径',
      pathSave: '保存',
      pathReset: '恢复自动',
      pathSaved: '已校验并保存自定义路径。',
      pathCleared: '已恢复自动查找。',
      pathErrEmpty: '请输入 kimi 可执行文件或 dist/main.mjs 的完整路径。',
      pathErrMissing: '文件不存在或不可执行。',
      pathErrShim: '未在该包装脚本旁找到 @moonshot-ai/kimi-code/dist/main.mjs，请直接选择 kimi.exe 或 dist/main.mjs。',
      pathErrRun: '该路径无法运行 `--version`。',
      accountsTitle: '账号与模型供应商',
      accountsText: '推荐：在终端执行一次 `kimi login`，沿用本机默认登录态（~/.kimi-code 或 KIMI_CODE_HOME，单一 device_id，最不容易触发风控）。模型列表由 CLI 动态加载，Free 账号可能暂无额度窗口，7 个 `$kimi` 会话工具默认关闭。隔离账号临时探测默认关闭。',
      regionHint: '国内账号（kimi.com）与国际账号（kimi.ai）相互独立；如登录或模型加载异常，请先核对所选区域。',
      isoEnable: '启用隔离账号临时探测',
      isoDisable: '关闭隔离账号临时探测',
      isoPrinciple: '原理：Cindy「模型供应商」中的隔离账号始终各自使用独立的 KIMI_CODE_HOME 与 device_id。开启后，插件按需启动短命临时 `kimi web --json` 读取真实身份与额度（仅内存临时令牌、不写持久 server.token，运行元数据仅保存在对应账号目录内）；关闭时仍可借用已在运行的 scoped KAP 并通过 ACP 列出模型（0 次临时 `kimi web` 启动）。',
      isoLimits: '局限与风控提醒：在 Cindy 中每点一次「添加账号」都会新建随机 UUID 目录与新的 device_id 并各自刷新 OAuth token；请勿重复添加同一账号以免触发风控。`$kimi` 跨会话工具不会自动跟随隔离账号，如需定向请在下方手动填写「KAP 账号目录」。',
      isoEnabledNote: '已启用隔离账号临时探测。',
      isoDisabledNote: '已关闭隔离账号临时探测（0 次临时 `kimi web` 启动；推荐沿用本机 `kimi login`）。',
      signedInCli: '默认 CLI/KAP 登录：已登录',
      signedInUnverified: '默认 CLI 登录：检测到凭据文件（尚未经 KAP 核验）',
      signedOut: '默认 CLI 登录（~/.kimi-code 或 KIMI_CODE_HOME）：未检测到凭据文件（模型供应商中添加的账号保存在独立隔离目录）',
      authRejected: '默认 CLI/KAP 登录：KAP 认证被拒绝 —— 请运行 kimi login 或重启 kimi web',
      openProviders: '在模型供应商中管理',
      openProvidersFail: '无法自动跳转，请手动前往「设置 → 模型供应商 → Kimi Code」。',
      kapConnect: '启动本机 KAP 读额度',
      kapConnecting: '正在启动 KAP…',
      kapConnected: '已连接本机 KAP 服务并刷新额度。',
      kapConnectedTarget: '已连接所选 KAP 目标（{target}）。',
      kapConnectedNoUsage: '已连接本机 KAP 服务，但暂未获取到额度数据。',
      kapConnectFail: '连接本机 KAP 失败。',
      kapTitle: '跨端会话工具（可选）',
      kapToggleLabel: '启用 $kimi 会话工具',
      kapToolsDesc: '默认关闭。开启后可在 Cindy 中查看、交棒、续聊、插话、审批与取消 kimi web / Desktop 持久会话；关闭时只读 `kimi_usage` 仍可使用，但仅探测已在运行的本机 KAP，不会自动启动 `kimi web`。',
      kapToggleOn: '已开启跨端会话工具。',
      kapToggleOff: '已关闭跨端会话工具。',
      unsaved: '有未保存更改',
      kapAutoStart: '主动调用会话工具时自动后台启动 `kimi web`',
      kapPerm: '交棒权限上限',
      permManual: 'manual — 写文件和命令均需确认',
      permAuto: 'auto — 自动批准常规操作',
      permYolo: 'yolo — 完全自主执行（谨慎）',
      kapModel: '默认交棒模型',
      kapModelPh: '如 kimi-code/k3.2-flash（可选）',
      kapCwd: '默认交棒目录',
      kapCwdPh: '可选，本机绝对路径',
      kapAccountDir: 'KAP 账号目录',
      kapAccountDirPh: '可选，绝对路径（留空 = 默认 ~/.kimi-code）',
      kapAccountSave: '应用',
      kapAccountReset: '恢复默认',
      kapTargetHelp: '指定 `kimi_usage`、「启动本机 KAP」、诊断与会话工具使用的 Kimi 目录。模型供应商中的隔离账号仅在开启「隔离账号临时探测」或该账号已有运行中的 KAP 服务时才会读取身份与额度。',
      kapTargetSaved: '已保存 KAP 账号目标。',
      kapTargetReset: '已恢复为默认 KAP 账号目标。',
      kapTargetInvalid: '已配置的 KAP 账号目录无效，请重置或重新填写后再使用 KAP 工具。',
      kapSave: '保存规则',
      kapHelp: '所有写/执行类工具（交棒、续聊、插话、审批、取消）始终要求逐次人工确认。`kimi_usage` 的自动启动还要求目标目录（设置的 KAP 账号目录，或默认 ~/.kimi-code / KIMI_CODE_HOME）存在凭据；会话工具关闭时仅探测已在运行的本机 KAP。',
      kapSaved: '会话规则已保存。',
      kapNoChanges: '没有需要保存的更改。',
      kapFailed: '保存设置失败。',
      diagTitle: '环境自检与诊断',
      diagDesc: '生成脱敏自检报告（不含任何令牌、代理密码或账号 ID），涵盖 CLI 版本、Windows Git Bash、区域标记、代理键名与 KAP 状态。',
      diagRun: '运行自检',
      diagRunning: '自检中…',
      diagCopy: '复制报告',
      diagCopied: '已复制脱敏诊断报告。',
      diagCopyFail: '无法自动复制，请手动选中上方文本。',
    },
  };

  var locale = /^zh/i.test(document.documentElement.lang || '') ? 'zh-CN' : 'en';
  var state = null;
  var savedConfig = { kapToolsEnabled: false, kapAutoStart: true, defaultPermissionMode: 'manual', defaultModel: '', defaultCwd: '', kapAccountDir: '', isolatedAccountProbeEnabled: false };
  var draftConfig = Object.assign({}, savedConfig);
  var lastEditRev = { kapAutoStart: 0, defaultPermissionMode: 0, defaultModel: 0, defaultCwd: 0, kapAccountDir: 0 };
  var draftRev = 0;
  var savedConfigRev = 0;
  var savedTargetRev = 0;
  var configLoaded = false;
  var kapAccountDirInvalid = false;
  var lastDiagText = '';
  var initFailed = false;
  var seq = 1;
  var active = { init: null, detect: null, path: null, kap: null, config: null, toggle: null, iso: null, target: null, diag: null };

  function t(key) {
    return (COPY[locale] && COPY[locale][key]) || COPY.en[key] || key;
  }

  function showNote(id, text, tone) {
    var el = $(id);
    if (!el) return;
    if (!text) { el.hidden = true; el.textContent = ''; el.removeAttribute('data-tone'); return; }
    el.hidden = false;
    el.textContent = text;
    if (tone) el.dataset.tone = tone;
    else el.removeAttribute('data-tone');
  }

  function versionAtLeast211(ver) {
    var m = /(\d+)\.(\d+)\.(\d+)/.exec(String(ver || ''));
    if (!m) return false;
    var maj = Number(m[1]), min = Number(m[2]);
    return maj > 2 || (maj === 2 && min >= 11);
  }

  function isDirty(k) { return draftConfig[k] !== savedConfig[k]; }
  function anyDirty() { return KAP_ADV_KEYS.some(function (k) { return k !== 'kapAccountDir' && isDirty(k); }); }

  function applyConfigFromHost(nextConfig, nextRev, ackedKeys, reqStartRev) {
    if (!nextConfig || typeof nextConfig !== 'object') return;
    if (typeof nextRev === 'number' && nextRev && nextRev < savedConfigRev) return;
    if (typeof nextRev === 'number' && nextRev) savedConfigRev = nextRev;
    var wasLoaded = configLoaded;
    configLoaded = true;
    var ackMap = {};
    if (Array.isArray(ackedKeys)) ackedKeys.forEach(function (k) { ackMap[k] = true; });
    if (typeof nextConfig.kapToolsEnabled === 'boolean') {
      savedConfig.kapToolsEnabled = nextConfig.kapToolsEnabled;
      draftConfig.kapToolsEnabled = nextConfig.kapToolsEnabled;
    }
    if (typeof nextConfig.isolatedAccountProbeEnabled === 'boolean') {
      savedConfig.isolatedAccountProbeEnabled = nextConfig.isolatedAccountProbeEnabled;
      draftConfig.isolatedAccountProbeEnabled = nextConfig.isolatedAccountProbeEnabled;
    }
    kapAccountDirInvalid = Boolean(nextConfig.kapAccountDirInvalid);
    KAP_ADV_KEYS.forEach(function (k) {
      var val = k === 'kapAutoStart' ? Boolean(nextConfig[k]) : (typeof nextConfig[k] === 'string' ? nextConfig[k] : '');
      var wasDirty = wasLoaded && isDirty(k);
      savedConfig[k] = val;
      var editedAfter = ackMap[k] && typeof reqStartRev === 'number' && lastEditRev[k] > reqStartRev;
      if (!editedAfter && (!wasDirty || ackMap[k])) draftConfig[k] = val;
    });
    syncKapInputs();
  }

  function syncKapInputs() {
    if (!$('kap-tools-enabled')) return;
    $('kap-tools-enabled').checked = Boolean(savedConfig.kapToolsEnabled);
    $('kap-tools-enabled').disabled = !configLoaded || Boolean(active.toggle);
    $('kap-advanced').hidden = !savedConfig.kapToolsEnabled;
    $('kap-autostart').checked = Boolean(draftConfig.kapAutoStart);
    $('kap-perm').value = draftConfig.defaultPermissionMode || 'manual';
    $('kap-model').value = draftConfig.defaultModel || '';
    $('kap-cwd').value = draftConfig.defaultCwd || '';
    if ($('kap-account-dir')) {
      $('kap-account-dir').value = draftConfig.kapAccountDir || '';
      $('kap-account-save').disabled = !configLoaded || Boolean(active.target);
      $('kap-account-reset').hidden = !savedConfig.kapAccountDir && !kapAccountDirInvalid;
      $('kap-account-reset').disabled = !configLoaded || Boolean(active.target);
      if (kapAccountDirInvalid) showNote('kap-target-note', t('kapTargetInvalid'), 'warning');
    }
    if ($('kap-target-row')) {
      var showTarget = Boolean(savedConfig.isolatedAccountProbeEnabled || savedConfig.kapAccountDir || kapAccountDirInvalid);
      $('kap-target-row').hidden = !showTarget;
      if ($('kap-target-help')) $('kap-target-help').hidden = !showTarget;
    }
    if ($('btn-isolation-toggle')) {
      $('btn-isolation-toggle').textContent = savedConfig.isolatedAccountProbeEnabled ? t('isoDisable') : t('isoEnable');
      $('btn-isolation-toggle').disabled = !configLoaded || Boolean(active.iso);
    }
    if ($('isolation-panel')) {
      $('isolation-panel').hidden = !savedConfig.isolatedAccountProbeEnabled;
    }
    if ($('isolation-principle')) $('isolation-principle').textContent = t('isoPrinciple');
    if ($('isolation-limits')) $('isolation-limits').textContent = t('isoLimits');
    $('kap-dirty').hidden = !anyDirty();
    $('kap-dirty').textContent = t('unsaved');
    $('kap-save').disabled = !configLoaded || Boolean(active.config);
  }

  function render() {
    $('title').textContent = t('title');
    $('label-version').textContent = t('version');
    $('label-path').textContent = t('path');
    $('label-caps').textContent = t('caps');
    $('label-custom-path').textContent = t('customPath');
    $('custom-path-input').placeholder = t('pathPlaceholder');
    $('custom-path-save').textContent = t('pathSave');
    $('custom-path-reset').textContent = t('pathReset');
    $('accounts-guide-title').textContent = t('accountsTitle');
    $('accounts-guide-text').textContent = t('accountsText');
    $('providers-region-hint').textContent = t('regionHint');
    $('btn-open-providers').textContent = t('openProviders');
    $('btn-kap-connect').textContent = active.kap ? t('kapConnecting') : t('kapConnect');
    $('btn-kap-connect').disabled = Boolean(active.kap);
    $('recheck').disabled = Boolean(active.detect || active.init);

    $('kap-title').textContent = t('kapTitle');
    $('kap-tools-label').textContent = t('kapToggleLabel');
    $('kap-tools-desc').textContent = t('kapToolsDesc');
    $('kap-autostart-label').textContent = t('kapAutoStart');
    $('kap-perm-label').textContent = t('kapPerm');
    $('kap-model-label').textContent = t('kapModel');
    $('kap-model').placeholder = t('kapModelPh');
    $('kap-cwd-label').textContent = t('kapCwd');
    $('kap-cwd').placeholder = t('kapCwdPh');
    if ($('kap-account-dir-label')) $('kap-account-dir-label').textContent = t('kapAccountDir');
    if ($('kap-account-dir')) $('kap-account-dir').placeholder = t('kapAccountDirPh');
    if ($('kap-account-save')) $('kap-account-save').textContent = t('kapAccountSave');
    if ($('kap-account-reset')) $('kap-account-reset').textContent = t('kapAccountReset');
    if ($('kap-target-help')) $('kap-target-help').textContent = t('kapTargetHelp');
    $('kap-save').textContent = t('kapSave');
    $('kap-help').textContent = t('kapHelp');

    var sel = $('kap-perm');
    var cur = draftConfig.defaultPermissionMode || 'manual';
    sel.replaceChildren();
    [['manual', t('permManual')], ['auto', t('permAuto')], ['yolo', t('permYolo')]].forEach(function (pair) {
      var o = document.createElement('option');
      o.value = pair[0];
      o.textContent = pair[1];
      sel.appendChild(o);
    });
    sel.value = cur;
    syncKapInputs();

    $('diag-title').textContent = t('diagTitle');
    $('diag-desc').textContent = t('diagDesc');
    $('btn-diag-run').textContent = active.diag ? t('diagRunning') : t('diagRun');
    $('btn-diag-run').disabled = Boolean(active.diag);
    $('btn-diag-copy').textContent = t('diagCopy');
    $('btn-diag-copy').hidden = !lastDiagText;

    var badge = $('badge');
    var r = state && state.result;
    if (state && state.error && !r) {
      badge.textContent = t('error');
      badge.dataset.tone = 'error';
      $('version').textContent = t('unknown');
      $('path').textContent = t('unknown');
      $('caps').textContent = t('unknown');
      $('providers-account-line').textContent = '';
      $('custom-path-reset').hidden = true;
      $('btn-kap-connect').hidden = true;
      showNote('kap-note', '');
      showNote('note', state.error, 'error');
      return;
    }
    if (!state && initFailed) {
      badge.textContent = t('error');
      badge.dataset.tone = 'error';
      showNote('note', t('initTimeout'), 'error');
      return;
    }
    if (!r) {
      badge.textContent = t('checking');
      badge.removeAttribute('data-tone');
      $('version').textContent = t('unknown');
      $('path').textContent = t('unknown');
      $('caps').textContent = t('unknown');
      $('providers-account-line').textContent = '';
      $('custom-path-reset').hidden = true;
      $('btn-kap-connect').hidden = true;
      showNote('kap-note', '');
      return;
    }

    $('version').textContent = r.version ? (r.version + (r.kind === 'npm-mjs' ? ' (npm)' : '')) : t('unknown');
    $('path').textContent = r.path || r.chosen || t('unknown');
    $('caps').textContent = r.available ? (versionAtLeast211(r.version) ? t('capsFull') : t('capsOld')) : t('unknown');
    $('custom-path-reset').hidden = r.source !== 'chosen';
    if (document.activeElement !== $('custom-path-input')) {
      $('custom-path-input').value = r.source === 'chosen' ? (r.chosen || r.path || '') : '';
    }
    var targetOnline = r.kapTargetOnline !== undefined ? Boolean(r.kapTargetOnline) : Boolean(r.kapOnline);
    $('btn-kap-connect').hidden = !r.available || Boolean(r.kapAccountDirInvalid) || targetOnline;

    if (!r.available) {
      badge.textContent = r.reason === 'not-runnable' ? t('notRunnable') : t('notInstalled');
      badge.dataset.tone = 'warning';
      showNote('note', (r.messages && (r.messages[locale] || r.messages.en)) || r.message || '', 'warning');
    } else if (r.authRejected) {
      badge.textContent = t('ready');
      badge.dataset.tone = 'warning';
      showNote('note', t('authRejected'), 'warning');
    } else {
      badge.textContent = t('ready');
      badge.dataset.tone = 'success';
      showNote('note', '');
    }

    var acct = r.account;
    if (r.authRejected) $('providers-account-line').textContent = t('authRejected');
    else if (acct && acct.state === 'signed-in') {
      var info = (acct.identity && (acct.identity.name || acct.identity.detail)) || '';
      $('providers-account-line').textContent = t('signedInCli') + (info ? ' — ' + info : '') + (acct.plan ? ' (' + acct.plan + ')' : '');
    } else if (r.hasLocalCredentials) {
      $('providers-account-line').textContent = t('signedInUnverified');
    } else {
      $('providers-account-line').textContent = t('signedOut');
    }
  }

  function startReq(slot, msg, timeoutMs, onTimeout) {
    if (active[slot]) {
      clearInterval(active[slot].resendTimer);
      clearTimeout(active[slot].timeoutTimer);
    }
    var reqId = slot + '-' + WIN_ID + '-' + Date.now() + '-' + (seq++);
    var payload = Object.assign({}, msg, { reqId: reqId });
    var sends = 1;
    active[slot] = {
      reqId: reqId,
      acked: false,
      startRev: draftRev,
      patchKeys: msg.patch ? Object.keys(msg.patch) : [],
      resendTimer: setInterval(function () {
        if (!active[slot] || active[slot].reqId !== reqId || active[slot].acked || sends >= 10) {
          if (active[slot] && active[slot].reqId === reqId) clearInterval(active[slot].resendTimer);
          return;
        }
        sends += 1;
        channel.postMessage(payload);
      }, 500),
      timeoutTimer: setTimeout(function () {
        if (!active[slot] || active[slot].reqId !== reqId) return;
        clearInterval(active[slot].resendTimer);
        active[slot] = null;
        if (onTimeout) onTimeout();
        render();
      }, timeoutMs),
    };
    channel.postMessage(payload);
    render();
  }

  function clearSlot(slot) {
    if (!active[slot]) return null;
    var r = active[slot];
    clearInterval(r.resendTimer);
    clearTimeout(r.timeoutTimer);
    active[slot] = null;
    return r;
  }

  function markEdit(k, v) { draftConfig[k] = v; draftRev += 1; lastEditRev[k] = draftRev; syncKapInputs(); }
  $('kap-autostart').addEventListener('change', function () { markEdit('kapAutoStart', $('kap-autostart').checked); });
  $('kap-perm').addEventListener('change', function () { markEdit('defaultPermissionMode', $('kap-perm').value); });
  $('kap-model').addEventListener('input', function () { markEdit('defaultModel', $('kap-model').value); });
  $('kap-cwd').addEventListener('input', function () { markEdit('defaultCwd', $('kap-cwd').value); });
  if ($('kap-account-dir')) {
    $('kap-account-dir').addEventListener('input', function () { markEdit('kapAccountDir', $('kap-account-dir').value); });
  }
  if ($('kap-account-save')) {
    $('kap-account-save').addEventListener('click', function () {
      if (!configLoaded) return;
      showNote('kap-target-note', '');
      var dirVal = $('kap-account-dir') ? $('kap-account-dir').value.trim() : '';
      startReq('target', { type: 'config-request', patch: { kapAccountDir: dirVal } }, 15000, function () {
        showNote('kap-target-note', t('reqTimeout'), 'error');
      });
    });
  }
  if ($('kap-account-reset')) {
    $('kap-account-reset').addEventListener('click', function () {
      if (!configLoaded) return;
      showNote('kap-target-note', '');
      startReq('target', { type: 'config-request', patch: { kapAccountDir: '' } }, 15000, function () {
        showNote('kap-target-note', t('reqTimeout'), 'error');
      });
    });
  }

  if ($('btn-isolation-toggle')) {
    $('btn-isolation-toggle').addEventListener('click', function () {
      if (!configLoaded) return;
      var nextEnabled = !savedConfig.isolatedAccountProbeEnabled;
      showNote('isolation-note', '');
      startReq('iso', { type: 'config-request', patch: { isolatedAccountProbeEnabled: nextEnabled } }, 15000, function () {
        showNote('isolation-note', t('reqTimeout'), 'error');
      });
    });
  }

  $('kap-tools-enabled').addEventListener('change', function () {
    if (!configLoaded) return;
    var enabled = $('kap-tools-enabled').checked;
    showNote('kap-toggle-note', '');
    startReq('toggle', { type: 'config-request', patch: { kapToolsEnabled: enabled } }, 15000, function () {
      showNote('kap-toggle-note', t('reqTimeout'), 'error');
    });
  });

  $('kap-save').addEventListener('click', function () {
    if (!configLoaded) return;
    var patch = {};
    // kapAccountDir is saved/reset strictly through its own dedicated buttons so hidden drafts never leak into rule saves.
    KAP_ADV_KEYS.forEach(function (k) { if (k !== 'kapAccountDir' && isDirty(k)) patch[k] = draftConfig[k]; });
    if (!Object.keys(patch).length) { showNote('kap-cfg-note', t('kapNoChanges')); return; }
    startReq('config', { type: 'config-request', patch: patch }, 15000, function () {
      showNote('kap-cfg-note', t('reqTimeout'), 'error');
    });
  });

  $('recheck').addEventListener('click', function () {
    startReq('detect', { type: 'detect-request' }, 35000, function () { showNote('note', t('reqTimeout'), 'error'); });
  });

  $('path-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var p = $('custom-path-input').value.trim();
    if (!p) { showNote('custom-path-note', t('pathErrEmpty'), 'error'); return; }
    showNote('custom-path-note', '');
    startReq('path', { type: 'path-request', op: 'set', path: p }, 30000, function () { showNote('custom-path-note', t('reqTimeout'), 'error'); });
  });

  $('custom-path-reset').addEventListener('click', function () {
    showNote('custom-path-note', '');
    startReq('path', { type: 'path-request', op: 'clear' }, 30000, function () { showNote('custom-path-note', t('reqTimeout'), 'error'); });
  });

  $('btn-kap-connect').addEventListener('click', function () {
    showNote('kap-note', '');
    startReq('kap', { type: 'kap-connect-request' }, 45000, function () { showNote('kap-note', t('reqTimeout'), 'error'); });
  });

  $('btn-open-providers').addEventListener('click', function () {
    showNote('providers-note', '');
    fetch('/harnesses/open-settings', { method: 'POST', body: JSON.stringify({ id: HARNESS_ID }) })
      .then(function (res) { if (!res.ok) showNote('providers-note', t('openProvidersFail'), 'warning'); })
      .catch(function () { showNote('providers-note', t('openProvidersFail'), 'warning'); });
  });

  $('btn-diag-run').addEventListener('click', function () {
    showNote('diag-note', '');
    startReq('diag', { type: 'diagnostics-request' }, 20000, function () { showNote('diag-note', t('reqTimeout'), 'error'); });
  });

  $('btn-diag-copy').addEventListener('click', function () {
    if (!lastDiagText) return;
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(lastDiagText)
        .then(function () { showNote('diag-note', t('diagCopied'), 'success'); })
        .catch(function () { showNote('diag-note', t('diagCopyFail'), 'warning'); });
    } else {
      showNote('diag-note', t('diagCopyFail'), 'warning');
    }
  });

  channel.onmessage = function (ev) {
    var msg = ev && ev.data;
    if (!msg) return;
    if (msg.type === 'locale-changed') {
      locale = msg.locale === 'zh-CN' ? 'zh-CN' : 'en';
      document.documentElement.lang = locale;
      render();
      return;
    }
    if (msg.type === 'init-ack' && active.init && msg.reqId === active.init.reqId) { active.init.acked = true; clearInterval(active.init.resendTimer); return; }
    if (msg.type === 'detect-ack' && active.detect && msg.reqId === active.detect.reqId) { active.detect.acked = true; clearInterval(active.detect.resendTimer); return; }
    if (msg.type === 'path-ack' && active.path && msg.reqId === active.path.reqId) { active.path.acked = true; clearInterval(active.path.resendTimer); return; }
    if (msg.type === 'kap-connect-ack' && active.kap && msg.reqId === active.kap.reqId) { active.kap.acked = true; clearInterval(active.kap.resendTimer); return; }
    if (msg.type === 'config-ack') {
      if (active.config && msg.reqId === active.config.reqId) { active.config.acked = true; clearInterval(active.config.resendTimer); }
      if (active.toggle && msg.reqId === active.toggle.reqId) { active.toggle.acked = true; clearInterval(active.toggle.resendTimer); }
      if (active.iso && msg.reqId === active.iso.reqId) { active.iso.acked = true; clearInterval(active.iso.resendTimer); }
      if (active.target && msg.reqId === active.target.reqId) { active.target.acked = true; clearInterval(active.target.resendTimer); }
      return;
    }
    if (msg.type === 'diagnostics-ack' && active.diag && msg.reqId === active.diag.reqId) { active.diag.acked = true; clearInterval(active.diag.resendTimer); return; }

    if (msg.type === 'init-result' && active.init && msg.reqId === active.init.reqId) {
      clearSlot('init');
      initFailed = false;
      if (msg.snapshot && (msg.snapshot.result || msg.snapshot.error)) state = msg.snapshot;
      if (msg.snapshot && msg.snapshot.config) applyConfigFromHost(msg.snapshot.config, msg.snapshot.configRev);
      if (state && state.locale) {
        locale = state.locale === 'zh-CN' ? 'zh-CN' : 'en';
        document.documentElement.lang = locale;
      }
      render();
      return;
    }
    if (msg.type === 'detect-result') {
      if (msg.reqId && active.detect && msg.reqId === active.detect.reqId) clearSlot('detect');
      else if (msg.reqId) return;
      if (!msg.snapshot || (!msg.snapshot.result && !msg.snapshot.error)) return;
      if (active.init) clearSlot('init');
      initFailed = false;
      state = msg.snapshot;
      if (state.config) applyConfigFromHost(state.config, state.configRev);
      render();
      return;
    }
    if (msg.type === 'path-result' && active.path && msg.reqId === active.path.reqId) {
      clearSlot('path');
      var pr = msg.result || {};
      if (pr.ok) {
        if (msg.snapshot) state = msg.snapshot;
        showNote('custom-path-note', pr.path ? t('pathSaved') : t('pathCleared'), 'success');
      } else {
        var map = { empty: 'pathErrEmpty', 'empty-path': 'pathErrEmpty', 'not-found': 'pathErrMissing', 'shim-unsupported': 'pathErrShim', 'not-runnable': 'pathErrRun' };
        showNote('custom-path-note', t(map[pr.error] || 'pathErrRun'), 'error');
      }
      render();
      return;
    }
    if (msg.type === 'config-result') {
      var recCfg = (msg.reqId && active.config && msg.reqId === active.config.reqId) ? clearSlot('config') : null;
      var recTog = (msg.reqId && active.toggle && msg.reqId === active.toggle.reqId) ? clearSlot('toggle') : null;
      var recIso = (msg.reqId && active.iso && msg.reqId === active.iso.reqId) ? clearSlot('iso') : null;
      var recTgt = (msg.reqId && active.target && msg.reqId === active.target.reqId) ? clearSlot('target') : null;
      var rec = recCfg || recTog || recIso || recTgt;
      if (msg.ok && msg.config) {
        applyConfigFromHost(msg.config, msg.configRev, rec ? rec.patchKeys : [], rec ? rec.startRev : undefined);
        if (recTog) showNote('kap-toggle-note', msg.config.kapToolsEnabled ? t('kapToggleOn') : t('kapToggleOff'), 'success');
        else if (recIso) showNote('isolation-note', msg.config.isolatedAccountProbeEnabled ? t('isoEnabledNote') : t('isoDisabledNote'), 'success');
        else if (recTgt) showNote('kap-target-note', msg.config.kapAccountDir ? t('kapTargetSaved') : t('kapTargetReset'), 'success');
        else if (recCfg) showNote('kap-cfg-note', t('kapSaved'), 'success');
      } else if (recTog) {
        showNote('kap-toggle-note', msg.error || t('kapFailed'), 'error');
      } else if (recIso) {
        showNote('isolation-note', msg.error || t('kapFailed'), 'error');
      } else if (recTgt) {
        showNote('kap-target-note', msg.error || t('kapFailed'), 'error');
      } else if (recCfg) {
        showNote('kap-cfg-note', msg.error || t('kapFailed'), 'error');
      }
      render();
      return;
    }
    if (msg.type === 'target-status-result') {
      if (typeof msg.targetRev === 'number') {
        if (msg.targetRev < savedTargetRev) return;
        savedTargetRev = msg.targetRev;
      } else if (typeof msg.configRev === 'number' && msg.configRev < savedConfigRev) {
        return;
      }
      if (state && state.result && typeof state.result === 'object') {
        state.result.kapTargetOnline = Boolean(msg.kapTargetOnline);
        state.result.kapTargetLabel = msg.kapTargetLabel || state.result.kapTargetLabel;
        state.result.kapAccountDirInvalid = Boolean(msg.kapAccountDirInvalid);
      }
      render();
      return;
    }
    if (msg.type === 'kap-connect-result' && active.kap && msg.reqId === active.kap.reqId) {
      clearSlot('kap');
      var kr = msg.result || {};
      var hasQuota = Boolean(kr.usage && Array.isArray(kr.usage.windows) && kr.usage.windows.length);
      var isNonDefaultTarget = Boolean(kr.targetLabel && kr.targetLabel !== 'default');
      var okMsg = isNonDefaultTarget
        ? t('kapConnectedTarget').replace('{target}', String(kr.targetLabel))
        : (hasQuota ? t('kapConnected') : t('kapConnectedNoUsage'));
      showNote('kap-note', kr.ok ? okMsg : (kr.message || t('kapConnectFail')), kr.ok ? (isNonDefaultTarget || hasQuota ? 'success' : 'warning') : 'error');
      render();
      return;
    }
    if (msg.type === 'diagnostics-result' && active.diag && msg.reqId === active.diag.reqId) {
      clearSlot('diag');
      var dr = msg.result || {};
      if (dr.ok !== false && dr.reportText) {
        lastDiagText = String(dr.reportText);
        $('diag-output').textContent = lastDiagText;
        $('diag-output').hidden = false;
        showNote('diag-note', '');
      } else {
        showNote('diag-note', dr.message || t('error'), 'error');
      }
      render();
    }
  };

  fetch('/harnesses/open-settings', { method: 'GET' })
    .then(function (res) { $('btn-open-providers').hidden = res.status !== 405; })
    .catch(function () { $('btn-open-providers').hidden = true; });

  render();
  startReq('init', { type: 'init-request' }, 15000, function () { initFailed = true; });
})();

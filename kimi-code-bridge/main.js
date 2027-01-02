'use strict';

/*
 * Kimi Code logic page (browser sandbox, launch: resident, v0.5.0).
 *
 * Responsibilities:
 *  - Detect local Kimi Code CLI and publish harness status, models/efforts/modes,
 *    `reportsUsage: true`, 4-protocol `hostModelRouting`, `accounts.methods`, and
 *    version-gated `remoteWorkspace`/`guestWorkspace` via `PUT /harnesses`.
 *  - Keep read-only KAP quota & usage active by default (passive checks never
 *    launch `kimi web`; only the explicit manual Connect button starts it).
 *  - Relay BroadcastChannel messages for settings.html, cli-settings.js,
 *    env-settings.js, and usage-view.js.
 *  - Host 7 optional `$kimi` cross-surface KAP session tools behind a
 *    default-off runtime toggle (`config.kapToolsEnabled`, no startup exposure);
 *    read-only `kimi_usage` remains available and only probes running KAP while off.
 */
(function () {
  'use strict';

  var CHANNEL_NAME = 'kimi-code-bridge';
  var HARNESS_ID = 'kimi-code';
  var DETECT_TIMEOUT_MS = 30000;
  var MODELS_TIMEOUT_MS = 75000;
  var MODELS_MIN_INTERVAL_MS = 60000;
  var USAGE_CACHE_MS = 60000;
  var FORCE_USAGE_FLOOR_MS = 5000;
  var MAX_MODELS = 200;
  var MAX_SEEN_REQ_IDS = 128;
  var MAX_CLI_LOGS = 80;
  var EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  var MODES = ['default', 'acceptEdits', 'auto', 'plan'];
  var REMOTE_WORKSPACE_MIN_VERSION = [2, 11, 0];
  var HOST_ROUTING_PROTOCOLS = ['openai-responses', 'openai-chat', 'anthropic-messages', 'google-generative-ai'];
  var VALID_PERM_MODES = ['manual', 'auto', 'yolo'];
  var VALID_DECISIONS = ['approved', 'rejected', 'cancelled'];
  var VALID_SCOPES = ['single', 'session'];
  var TOOL_MAP = {
    kimi_usage: 'kapUsage',
    kimi_list: 'kapListSessions',
    kimi_status: 'kapSessionStatus',
    kimi_handoff: 'kapHandoff',
    kimi_send: 'kapSend',
    kimi_steer: 'kapSteer',
    kimi_approve: 'kapApprove',
    kimi_cancel: 'kapCancel',
  };
  var ACCOUNT_METHOD_LABELS = {
    'kimi-cn': { en: 'Kimi Account (China · kimi.com)', 'zh-CN': 'Kimi 账号（国内 · kimi.com）' },
    'kimi-global': { en: 'Kimi Account (Global · kimi.ai)', 'zh-CN': 'Kimi 账号（国际 · kimi.ai）' },
  };

  var locale = 'en';
  var lastResult = null;
  var lastPublish = null;
  var lastError = null;
  var lastConfig = null;
  var configRev = 0;
  var lastCheckedAt = 0;
  var lastCliSignature = '';
  var autoCheckedCliSig = '';
  var lastAccountFingerprint = '';
  var lastAccountVerified = false;
  var hasSeenAccountState = false;
  var cachedCliSignature = '';
  var cachedAccountFingerprint = '';
  var detectInflight = null;
  var detectPending = false;
  var detectPendingForceModels = false;

  var models = null;
  var modes = null;
  var defaultMode = null;
  var modelsListedAt = 0;
  var modelsInflight = null;
  var modelsGeneration = 0;
  var modelsPending = false;
  var modelsPendingForce = false;

  var lastUsage = null;
  var lastUsageVerified = false;
  var usageCheckAt = 0;
  var mismatchRetryBudget = 1;
  var usageInflight = null;
  var usagePending = false;
  var usagePendingForce = false;

  var cliState = {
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
  var cliUpgradeInflight = false;
  var cliInstallInflight = false;

  var seenReqIds = [];
  var seenReqMap = {};
  var channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null;

  function shortString(v, max) {
    return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;
  }

  function pickLocale(ctx) {
    var raw = ctx && (ctx.uiLocale || ctx.locale || ctx.language);
    if (typeof raw === 'string' && raw.toLowerCase().indexOf('zh') === 0) return 'zh-CN';
    return 'en';
  }

  function rememberReqId(key) {
    if (!key) return false;
    if (seenReqMap[key]) return true;
    seenReqMap[key] = true;
    seenReqIds.push(key);
    while (seenReqIds.length > MAX_SEEN_REQ_IDS) {
      delete seenReqMap[seenReqIds.shift()];
    }
    return false;
  }

  function refreshLocale() {
    if (typeof cindy === 'undefined' || !cindy.request) return Promise.resolve();
    return cindy
      .request({ kind: 'app-context' })
      .then(function (res) {
        var ctx = res && res.ok && res.context ? res.context : res;
        if (ctx) {
          var next = pickLocale(ctx);
          if (next !== locale) {
            locale = next;
            if (channel) channel.postMessage({ type: 'locale-changed', locale: locale });
          }
        }
      })
      .catch(function () { /* keep previous locale */ });
  }

  function sanitizeModels(rawList) {
    if (!Array.isArray(rawList)) return [];
    var out = [];
    var seen = {};
    for (var i = 0; i < rawList.length && out.length < MAX_MODELS; i++) {
      var item = rawList[i];
      if (!item || typeof item !== 'object') continue;
      var id = shortString(item.id, 256);
      var name = shortString(item.name, 200) || id;
      if (!id || !name || seen[id]) continue;
      seen[id] = true;
      var entry = { id: id, name: name };
      var desc = shortString(item.description, 200);
      var group = shortString(item.group, 200);
      if (desc) entry.description = desc;
      if (group) entry.group = group;
      if (Array.isArray(item.efforts)) {
        var efforts = item.efforts.filter(function (e) { return EFFORTS.indexOf(e) !== -1; });
        if (efforts.length) {
          entry.efforts = efforts;
          if (typeof item.defaultEffort === 'string' && efforts.indexOf(item.defaultEffort) !== -1) {
            entry.defaultEffort = item.defaultEffort;
          }
        }
      }
      out.push(entry);
    }
    return out;
  }

  function sanitizeModes(rawModes, rawDefault) {
    var clean = Array.isArray(rawModes)
      ? rawModes.filter(function (m, idx, arr) { return MODES.indexOf(m) !== -1 && arr.indexOf(m) === idx; })
      : [];
    var def = typeof rawDefault === 'string' && clean.indexOf(rawDefault) !== -1
      ? rawDefault
      : (clean.indexOf('default') !== -1 ? 'default' : (clean[0] || null));
    return { modes: clean, defaultMode: def };
  }

  function loadKvState() {
    return fetch('/kv')
      .then(function (res) { return res.ok ? res.json() : {}; })
      .then(function (data) {
        if (!data || typeof data !== 'object') return;
        cachedCliSignature = typeof data.cliSignature === 'string' ? data.cliSignature : '';
        cachedAccountFingerprint = typeof data.accountFingerprint === 'string' ? data.accountFingerprint : '';
        if (!cachedCliSignature) {
          models = null; modes = null; defaultMode = null; modelsListedAt = 0;
          return;
        }
        var cachedModels = sanitizeModels(data.models);
        if (cachedModels.length) models = cachedModels;
        if (Array.isArray(data.modes)) {
          var sm = sanitizeModes(data.modes, data.defaultMode);
          if (sm.modes.length) { modes = sm.modes; defaultMode = sm.defaultMode; }
        }
        if (typeof data.modelsListedAt === 'number' && data.modelsListedAt > 0) {
          modelsListedAt = data.modelsListedAt;
        }
      })
      .catch(function () { /* start clean */ });
  }

  function saveKvState() {
    return fetch('/kv', {
      method: 'PUT',
      body: JSON.stringify({
        models: models || [],
        modes: modes || [],
        defaultMode: defaultMode || '',
        modelsListedAt: modelsListedAt || 0,
        cliSignature: cachedCliSignature || '',
        accountFingerprint: cachedAccountFingerprint || '',
      }),
    }).catch(function () { /* best effort */ });
  }

  function clearCachedModels() {
    models = null; modes = null; defaultMode = null; modelsListedAt = 0;
    return saveKvState();
  }

  function clearCachedUsage() {
    lastUsage = null; lastUsageVerified = false; usageCheckAt = 0;
    broadcastUsage(false);
  }

  function supportsRemoteWorkspace(version) {
    var m = /(\d+)\.(\d+)\.(\d+)/.exec(typeof version === 'string' ? version : '');
    if (!m) return false;
    for (var i = 0; i < 3; i += 1) {
      var part = Number(m[i + 1]);
      if (part !== REMOTE_WORKSPACE_MIN_VERSION[i]) return part > REMOTE_WORKSPACE_MIN_VERSION[i];
    }
    return true;
  }

  function harnessEntry(result) {
    var entry = { id: HARNESS_ID, available: Boolean(result && result.available === true) };
    if (entry.available) {
      entry.reportsUsage = true;
      entry.hostModelRouting = { protocols: HOST_ROUTING_PROTOCOLS };
      entry.accounts = {
        methods: [
          { id: 'kimi-cn', label: ACCOUNT_METHOD_LABELS['kimi-cn'][locale] || ACCOUNT_METHOD_LABELS['kimi-cn'].en, kind: 'browser' },
          { id: 'kimi-global', label: ACCOUNT_METHOD_LABELS['kimi-global'][locale] || ACCOUNT_METHOD_LABELS['kimi-global'].en, kind: 'browser' },
        ],
      };
      var version = shortString(result.version, 64);
      if (version) entry.version = version;
      if (supportsRemoteWorkspace(version)) {
        entry.remoteWorkspace = true;
        entry.guestWorkspace = true;
      }
      if (modes && modes.length) {
        entry.modes = modes;
        if (defaultMode && modes.indexOf(defaultMode) !== -1) entry.defaultMode = defaultMode;
      }
      if (models && models.length) entry.models = models;
    } else {
      entry.reason = result && result.reason === 'not-runnable' ? 'not-runnable' : 'not-installed';
      var msgs = result && result.messages;
      var msg = (msgs && shortString(msgs[locale], 200)) || (msgs && shortString(msgs.en, 200)) || shortString(result && result.message, 200);
      if (msg) entry.message = msg;
    }
    return entry;
  }

  function publish(result) {
    return fetch('/harnesses', {
      method: 'PUT',
      body: JSON.stringify({ harnesses: [harnessEntry(result)] }),
    }).then(
      function (response) {
        if (response.ok) return { status: 'published' };
        if (response.status === 404 || response.status === 405 || response.status === 501) return { status: 'unsupported', httpStatus: response.status };
        if (response.status === 403) return { status: 'not-enabled', httpStatus: 403 };
        return { status: 'failed', httpStatus: response.status };
      },
      function () { return { status: 'failed' }; },
    );
  }

  function snapshot() {
    return {
      ok: lastError === null && lastResult !== null,
      locale: locale,
      result: lastResult,
      publish: lastPublish,
      error: lastError,
      checkedAt: lastCheckedAt,
      models: models || [],
      config: lastConfig,
      configRev: configRev,
    };
  }

  function broadcastConfig(extra) {
    if (channel) {
      channel.postMessage(Object.assign({
        type: 'config-result',
        ok: true,
        config: lastConfig,
        configRev: configRev,
      }, extra || {}));
    }
  }

  function refreshConfig() {
    return cindy.node.request({ method: 'getConfig', params: {}, timeoutMs: 10000 })
      .then(function (res) {
        if (res && res.ok && res.result && typeof res.result === 'object') {
          lastConfig = res.result;
          configRev += 1;
          broadcastConfig();
        }
        return lastConfig;
      })
      .catch(function () { return lastConfig; });
  }

  function parseTaggedError(message, fallbackCode) {
    var text = String(message || '');
    var m = text.match(/\[code=([A-Z0-9_]+)(?:,\s*([^\]]*))?\]/);
    if (!m) return { errorCode: fallbackCode || 'KAP_ERROR', message: text };
    return { errorCode: m[1] || fallbackCode || 'KAP_ERROR', message: text };
  }

  function failTool(callId, errorCode, message, data) {
    var code = (data && data.errorCode) || errorCode || 'KAP_ERROR';
    var msg = String(message || 'Kimi session tool failed');
    if (data && typeof data === 'object' && msg.indexOf('[code=') === -1) {
      var extras = ['code=' + code];
      if (data.kapCode !== undefined && data.kapCode !== null) extras.push('kapCode=' + data.kapCode);
      if (data.expired === true) extras.push('expired=true');
      if (data.unknownOutcome === true) extras.push('unknownOutcome=true');
      if (data.meta && typeof data.meta === 'object') {
        ['sessionId', 'promptId', 'interactionId', 'status', 'actualMode', 'requestedMode'].forEach(function (k) {
          if (data.meta[k]) extras.push(k + '=' + String(data.meta[k]).slice(0, 64));
        });
      }
      msg = '[' + extras.join(', ') + '] ' + msg;
    }
    return cindy.send({ type: 'tool-result', callId: callId, ok: false, errorCode: code, message: msg.slice(0, 600) });
  }

  function isNonEmptyStr(v) { return typeof v === 'string' && v.trim().length > 0; }

  function validateToolArgs(tool, args) {
    var a = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
    if ((tool === 'kimi_status' || tool === 'kimi_send' || tool === 'kimi_steer' || tool === 'kimi_approve' || tool === 'kimi_cancel') && !isNonEmptyStr(a.sessionId)) {
      return { error: 'Parameter `sessionId` must be a non-empty string.' };
    }
    if ((tool === 'kimi_handoff' || tool === 'kimi_send' || tool === 'kimi_steer') && !isNonEmptyStr(a.text)) {
      return { error: 'Parameter `text` must be a non-empty string.' };
    }
    if (tool === 'kimi_handoff' && a.permissionMode !== undefined && VALID_PERM_MODES.indexOf(a.permissionMode) === -1) {
      return { error: 'Parameter `permissionMode` must be one of: manual, auto, yolo.' };
    }
    if (tool === 'kimi_approve') {
      if (!isNonEmptyStr(a.interactionId)) return { error: 'Parameter `interactionId` must be a non-empty string.' };
      if (VALID_DECISIONS.indexOf(a.decision) === -1) return { error: 'Parameter `decision` must be one of: approved, rejected, cancelled.' };
      if (a.scope !== undefined && VALID_SCOPES.indexOf(a.scope) === -1) return { error: 'Parameter `scope` must be one of: single, session.' };
      if (a.scope === 'session' && a.decision !== 'approved') return { error: 'Parameter `scope: "session"` is only valid when `decision` is "approved".' };
    }
    if ((tool === 'kimi_handoff' || tool === 'kimi_send') && a.timeoutMs !== undefined) {
      if (typeof a.timeoutMs !== 'number' || !Number.isFinite(a.timeoutMs) || a.timeoutMs < 1000 || a.timeoutMs > 600000) {
        return { error: 'Parameter `timeoutMs` must be a number between 1000 and 600000.' };
      }
    }
    return { args: a };
  }

  function handleToolCall(msg) {
    var method = TOOL_MAP[msg.tool];
    if (!method) { failTool(msg.callId, 'UNKNOWN_TOOL', 'Unsupported tool: ' + msg.tool); return; }
    var checked = validateToolArgs(msg.tool, msg.args);
    if (checked.error) { failTool(msg.callId, 'INVALID_PARAMS', checked.error); return; }
    // Ensure config is loaded and enforce default-off switch before dispatching.
    var ensureCfg = lastConfig ? Promise.resolve(lastConfig) : refreshConfig();
    ensureCfg.then(function (cfg) {
      if (msg.tool !== 'kimi_usage' && (!cfg || !cfg.kapToolsEnabled)) {
        failTool(msg.callId, 'KAP_DISABLED', '[code=KAP_DISABLED] Cross-surface session tools are turned off. Enable "Cross-surface session tools" in Kimi Code plugin settings to use this tool.');
        return;
      }
      var isWait = (msg.tool === 'kimi_handoff' || msg.tool === 'kimi_send') && checked.args.wait === true;
      var waitMs = isWait ? Math.max(1000, Math.min(600000, Number(checked.args.timeoutMs) || 120000)) : 0;
      var reqOpts = { method: method, params: checked.args, callId: msg.callId, cancelWithCall: true, timeoutMs: 60000 };
      if (isWait) reqOpts.maxTotalMs = Math.min(900000, Math.max(120000, waitMs + 45000));
      else if (msg.tool === 'kimi_handoff') reqOpts.maxTotalMs = 120000;

      cindy.node.request(reqOpts).then(
        function (response) {
          if (!response || response.ok !== true) {
            var rawData = (response && (response.data || response.errorData)) || null;
            var parsed = parseTaggedError(response && response.message, (response && response.errorCode) || 'KAP_ERROR');
            failTool(msg.callId, (rawData && rawData.errorCode) || parsed.errorCode, parsed.message || 'Kimi session call failed.', rawData);
            return;
          }
          return cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result: response.result });
        },
        function (error) {
          var parsed = parseTaggedError(error && error.message, 'KAP_ERROR');
          failTool(msg.callId, parsed.errorCode, parsed.message || 'Kimi session request failed.');
        },
      );
    });
  }

  function broadcastState() {
    if (channel) channel.postMessage({ type: 'detect-result', snapshot: snapshot() });
  }

  function broadcastUsage(checking, error) {
    if (!channel) return;
    var msg = { type: 'harness-usage', usage: lastUsage, checking: Boolean(checking) };
    if (error) msg.error = error;
    channel.postMessage(msg);
  }

  function broadcastCliState() {
    if (!channel) return;
    channel.postMessage({ type: 'cli-state', state: Object.assign({}, cliState, { logs: cliState.logs.slice() }) });
  }

  function addCliLog(line) {
    var text = shortString(line, 300);
    if (!text) return;
    cliState.logs.push(text);
    if (cliState.logs.length > MAX_CLI_LOGS) cliState.logs.shift();
  }

  function isSignedOut(result) {
    if (!result) return true;
    if (result.authRejected === true) return true;
    if (result.hasLocalCredentials === false) return true;
    if (result.account && result.account.state === 'signed-out') return true;
    return false;
  }

  function refreshUsage(force) {
    if (!lastResult || !lastResult.available) {
      broadcastUsage(false);
      return Promise.resolve(null);
    }
    if (usageInflight) {
      usagePending = true;
      usagePendingForce = usagePendingForce || Boolean(force);
      return usageInflight;
    }
    var age = Date.now() - usageCheckAt;
    if (lastUsage && lastUsageVerified && (force ? age < FORCE_USAGE_FLOOR_MS : age < USAGE_CACHE_MS)) {
      broadcastUsage(false);
      return Promise.resolve(lastUsage);
    }
    usageCheckAt = Date.now();
    broadcastUsage(true);
    var gen = modelsGeneration;
    usageInflight = cindy.node
      .request({ method: 'usageWithOwner', params: { force: Boolean(force) }, timeoutMs: 15000 })
      .then(function (res) {
        if (gen !== modelsGeneration) {
          usagePending = true; usagePendingForce = true;
          return null;
        }
        if (res && res.ok && res.result && typeof res.result === 'object') {
          var payload = res.result;
          var nextAcct = payload.account && typeof payload.account === 'object' ? payload.account : { state: 'unknown' };
          var nextFp = (nextAcct.state === 'signed-in' && typeof nextAcct.fingerprint === 'string') ? nextAcct.fingerprint : '';
          var nextVerified = Boolean(nextFp);
          var ownerMismatch = Boolean(payload.authRejected) ||
            (nextVerified !== lastAccountVerified) ||
            (nextFp !== lastAccountFingerprint);
          if (ownerMismatch) {
            // Never endorse fresh quota with an outdated detect() account, and never
            // publish a named signed-in account while lastAccountVerified is false.
            // Clear usage BEFORE broadcasting the updated identity.
            var willRetry = mismatchRetryBudget > 0;
            if (willRetry) mismatchRetryBudget -= 1;
            modelsGeneration += 1;
            lastUsage = null;
            lastUsageVerified = false;
            usageCheckAt = 0;
            lastAccountVerified = false;
            lastAccountFingerprint = '';
            cachedAccountFingerprint = '';
            if (lastResult) {
              lastResult = Object.assign({}, lastResult, {
                authRejected: Boolean(payload.authRejected),
                account: payload.authRejected ? { state: 'signed-out' } : { state: 'unknown' },
              });
            }
            broadcastUsage(false);
            broadcastState();
            if (willRetry) {
              clearCachedModels().then(function () { return detectFresh({ forceModels: true }); });
            } else {
              // Retry budget exhausted for this external action (e.g. flapping userinfo).
              // Stay cleanly in unknown/null (or signed-out/null on 401) until next explicit action.
              clearCachedModels();
            }
            return null;
          }
          var snap = payload.usage;
          var uiAcct = lastResult && lastResult.account;
          var uiFp = (uiAcct && uiAcct.state === 'signed-in' && typeof uiAcct.fingerprint === 'string') ? uiAcct.fingerprint : '';
          if (uiFp !== lastAccountFingerprint || Boolean(uiFp) !== lastAccountVerified) {
            lastUsage = null;
            lastUsageVerified = false;
            broadcastUsage(false);
            return null;
          }
          if (snap && Array.isArray(snap.windows) && snap.windows.length) {
            lastUsage = snap;
            lastUsageVerified = nextVerified;
            broadcastUsage(false);
          } else {
            lastUsage = null;
            lastUsageVerified = false;
            broadcastUsage(false);
          }
          return lastUsage;
        }
        lastUsage = null;
        lastUsageVerified = false;
        broadcastUsage(false, res && !res.ok ? shortString(res.message || res.errorCode, 200) : undefined);
        return null;
      })
      .catch(function (err) {
        if (gen !== modelsGeneration) return null;
        lastUsage = null;
        lastUsageVerified = false;
        broadcastUsage(false, shortString(err && err.message, 200));
        return null;
      })
      .finally(function () {
        usageInflight = null;
        if (usagePending) {
          var nf = usagePendingForce; usagePending = false; usagePendingForce = false;
          refreshUsage(nf);
        }
      });
    return usageInflight;
  }

  function refreshModels(force) {
    if (!lastResult || !lastResult.available || isSignedOut(lastResult)) return Promise.resolve(null);
    if (modelsInflight) {
      modelsPending = true; modelsPendingForce = modelsPendingForce || Boolean(force);
      return modelsInflight;
    }
    if (!force && models && models.length && Date.now() - modelsListedAt < MODELS_MIN_INTERVAL_MS) {
      return Promise.resolve(models);
    }
    var gen = modelsGeneration;
    modelsInflight = cindy.node
      .request({ method: 'listModels', params: {}, timeoutMs: MODELS_TIMEOUT_MS })
      .then(function (response) {
        if (gen !== modelsGeneration) {
          modelsPending = true; modelsPendingForce = true;
          return null;
        }
        var r = response && response.ok && response.result ? response.result : null;
        if (r && r.supported === true && Array.isArray(r.models)) {
          var cleanModels = sanitizeModels(r.models);
          var cleanModes = sanitizeModes(r.modes, r.defaultMode);
          models = cleanModels.length ? cleanModels : null;
          modes = cleanModes.modes.length ? cleanModes.modes : null;
          defaultMode = cleanModes.modes.length ? cleanModes.defaultMode : null;
          modelsListedAt = cleanModels.length ? Date.now() : 0;
          cachedCliSignature = lastCliSignature;
          cachedAccountFingerprint = lastAccountFingerprint;
          return saveKvState().then(function () { return publish(lastResult); }).then(function (pub) {
            lastPublish = pub; broadcastState(); return models;
          });
        }
        if (r && r.error === 'not-signed-in') {
          return clearCachedModels().then(function () { return publish(lastResult); }).then(function (pub) {
            lastPublish = pub; broadcastState(); return null;
          });
        }
        return null;
      })
      .catch(function () { return null; })
      .finally(function () {
        modelsInflight = null;
        if (modelsPending) {
          var nf = modelsPendingForce; modelsPending = false; modelsPendingForce = false;
          refreshModels(nf);
        }
      });
    return modelsInflight;
  }

  var targetRev = 0;
  var targetProbeSeq = 0;
  var targetProbeInflightRev = -1;
  var lastTargetState = null;
  function refreshTargetStatus(reqTargetRev, onlyIfIdle) {
    if (onlyIfIdle && targetProbeInflightRev === reqTargetRev) return Promise.resolve();
    var reqSeq = ++targetProbeSeq;
    targetProbeInflightRev = reqTargetRev;
    return cindy.node.request({ method: 'kapTargetStatus', params: {}, timeoutMs: DETECT_TIMEOUT_MS })
      .then(function (res) {
        if (targetProbeInflightRev === reqTargetRev && reqSeq === targetProbeSeq) targetProbeInflightRev = -1;
        if (reqTargetRev !== targetRev || reqSeq !== targetProbeSeq) return;
        if (!res || !res.ok || !res.result) return;
        var tr = res.result;
        lastTargetState = {
          targetRev: reqTargetRev,
          kapTargetOnline: Boolean(tr.kapTargetOnline),
          kapTargetLabel: tr.kapTargetLabel || 'default',
          kapAccountDirInvalid: Boolean(tr.kapAccountDirInvalid),
        };
        if (lastResult && typeof lastResult === 'object') {
          lastResult = Object.assign({}, lastResult, {
            kapTargetOnline: lastTargetState.kapTargetOnline,
            kapTargetLabel: lastTargetState.kapTargetLabel,
            kapAccountDirInvalid: lastTargetState.kapAccountDirInvalid,
          });
        }
        channel.postMessage({
          type: 'target-status-result',
          targetRev: reqTargetRev,
          configRev: configRev,
          kapTargetOnline: lastTargetState.kapTargetOnline,
          kapTargetLabel: lastTargetState.kapTargetLabel,
          kapAccountDirInvalid: lastTargetState.kapAccountDirInvalid,
        });
      })
      .catch(function () {
        if (targetProbeInflightRev === reqTargetRev && reqSeq === targetProbeSeq) targetProbeInflightRev = -1;
      });
  }

  function detect(opts) {
    var forceModels = Boolean(opts && opts.forceModels);
    if (detectInflight) {
      if (opts && opts.fresh) {
        detectPending = true; detectPendingForceModels = detectPendingForceModels || forceModels;
      }
      return detectInflight;
    }
    var startGen = modelsGeneration;
    var startConfigRev = configRev;
    var startTargetRev = targetRev;
    detectInflight = refreshLocale()
      .then(function () {
        return cindy.node.request({ method: 'detect', params: { locale: locale }, timeoutMs: DETECT_TIMEOUT_MS });
      })
      .catch(function (error) {
        return { ok: false, message: String((error && error.message) || error) };
      })
      .then(function (response) {
        lastCheckedAt = Date.now();
        if (startGen !== modelsGeneration) {
          return { superseded: true, snapshot: snapshot() };
        }
        if (!response || response.ok !== true || !response.result || typeof response.result !== 'object') {
          lastError = shortString(response && (response.message || response.errorCode), 300) || 'detect failed';
          lastResult = null;
          modelsGeneration += 1;
          clearCachedUsage();
          return clearCachedModels()
            .then(function () { return publish({ available: false, reason: 'not-runnable', message: lastError }); })
            .then(function (pub) { lastPublish = pub; broadcastState(); return { superseded: false, snapshot: snapshot() }; });
        }

        lastError = null;
        if (startTargetRev !== targetRev) {
          if (lastTargetState && lastTargetState.targetRev === targetRev) {
            lastResult = Object.assign({}, response.result, {
              kapTargetOnline: lastTargetState.kapTargetOnline,
              kapTargetLabel: lastTargetState.kapTargetLabel,
              kapAccountDirInvalid: lastTargetState.kapAccountDirInvalid,
            });
          } else {
            // Target changed mid-detect and no newer target probe completed yet; avoid publishing stale A fields.
            lastResult = Object.assign({}, response.result, {
              kapTargetOnline: false,
              kapTargetLabel: '',
              kapAccountDirInvalid: Boolean(lastConfig && lastConfig.kapAccountDirInvalid),
            });
            refreshTargetStatus(targetRev, true);
          }
        } else {
          lastResult = response.result;
        }
        if (lastResult.config && typeof lastResult.config === 'object' && startConfigRev === configRev) {
          lastConfig = lastResult.config;
          configRev += 1;
        }
        var cliSig = [lastResult.path || lastResult.chosen || '', lastResult.version || ''].join('|');
        var cliChanged = (lastCliSignature !== '' && cliSig !== lastCliSignature) ||
          (lastCliSignature === '' && cachedCliSignature !== '' && cliSig !== cachedCliSignature);
        lastCliSignature = cliSig;
        cachedCliSignature = cliSig;

        var acctFp = (lastResult.account && typeof lastResult.account.fingerprint === 'string') ? lastResult.account.fingerprint : '';
        var accountKnown = Boolean(lastResult.account && lastResult.account.state === 'signed-in' && acctFp);
        var verifiedTransition = hasSeenAccountState && lastAccountVerified !== accountKnown;
        var accountChanged =
          verifiedTransition ||
          (lastAccountFingerprint !== '' && acctFp !== '' && acctFp !== lastAccountFingerprint) ||
          (lastAccountFingerprint === '' && cachedAccountFingerprint !== '' && acctFp !== '' && acctFp !== cachedAccountFingerprint);
        hasSeenAccountState = true;
        lastAccountVerified = accountKnown;
        if (accountKnown) {
          lastAccountFingerprint = acctFp;
          cachedAccountFingerprint = acctFp;
        } else {
          lastAccountFingerprint = '';
          cachedAccountFingerprint = '';
        }

        var signedOut = isSignedOut(lastResult);
        var hasOnlineVerifiedKap = Boolean(lastResult.kapOnline && !lastResult.authRejected && accountKnown);
        var unavailable = lastResult.available !== true;
        var shouldClear = unavailable || signedOut || cliChanged || accountChanged;
        var shouldClearUsage = unavailable || (signedOut && !hasOnlineVerifiedKap) || cliChanged || accountChanged;
        if (shouldClearUsage) { modelsGeneration += 1; clearCachedUsage(); }
        else if (shouldClear) { modelsGeneration += 1; }
        return (shouldClear ? clearCachedModels() : Promise.resolve())
          .then(function () { return publish(lastResult); })
          .then(function (pub) {
            lastPublish = pub;
            broadcastState();
            if (!unavailable && !signedOut) {
              refreshModels(forceModels || cliChanged || accountChanged);
            }
            if (!unavailable && (!signedOut || hasOnlineVerifiedKap)) {
              refreshUsage(accountChanged || !accountKnown);
            }
            if (!unavailable && lastResult.version && !supportsRemoteWorkspace(lastResult.version) && cliSig !== autoCheckedCliSig && cliState.phase === 'idle') {
              autoCheckedCliSig = cliSig;
              runCliCheckUpdate();
            }
            return { superseded: false, snapshot: snapshot() };
          });
      })
      .finally(function () {
        detectInflight = null;
        if (detectPending) {
          var nf = detectPendingForceModels; detectPending = false; detectPendingForceModels = false;
          detect({ forceModels: nf });
        }
      });
    return detectInflight;
  }

  function detectFresh(opts) {
    modelsGeneration += 1;
    var waitNext = function (res) {
      if (detectInflight) return detectInflight.then(waitNext);
      if (res && res.superseded) return detect({ forceModels: Boolean(opts && opts.forceModels) }).then(waitNext);
      return res && res.snapshot ? res.snapshot : snapshot();
    };
    return detect({ forceModels: Boolean(opts && opts.forceModels), fresh: true }).then(waitNext);
  }

  function handleEnvRequest(msg) {
    var reqId = msg.reqId;
    channel.postMessage({ type: 'env-ack', reqId: reqId });
    if (rememberReqId('env:' + reqId)) return;
    var isSet = msg.op === 'set';
    var params = isSet
      ? {
          text: typeof msg.text === 'string' ? msg.text : '',
          ...(typeof msg.expectedRev === 'number' ? { expectedRev: msg.expectedRev } : {}),
        }
      : {};
    cindy.node
      .request({ method: isSet ? 'setEnv' : 'getEnv', params: params, timeoutMs: 10000 })
      .then(function (res) {
        var r = res && res.ok && res.result ? res.result : { ok: false, error: 'failed' };
        channel.postMessage({
          type: 'env-result',
          reqId: reqId,
          ok: Boolean(r.ok),
          rev: typeof r.rev === 'number' ? r.rev : undefined,
          ...(r.ok || r.error === 'conflict' ? { text: typeof r.text === 'string' ? r.text : '' } : {}),
          ...(r.invalid ? { invalid: true } : {}),
          ...(r.error ? { error: r.error } : {}),
          ...(r.line ? { line: r.line } : {}),
        });
      })
      .catch(function () {
        channel.postMessage({ type: 'env-result', reqId: reqId, ok: false, error: 'failed' });
      });
  }

  function runCliCheckUpdate() {
    if (cliState.phase === 'upgrading' || cliState.phase === 'installing' || cliState.phase === 'checking') {
      broadcastCliState();
      return;
    }
    cliState.phase = 'checking'; cliState.error = null; broadcastCliState();
    cindy.node
      .request({ method: 'cliCheckUpdate', params: {}, timeoutMs: 20000 })
      .then(function (res) {
        var r = res && res.ok && res.result ? res.result : null;
        if (!r) {
          cliState.phase = 'error'; cliState.error = shortString(res && res.message, 200) || 'check-failed';
        } else {
          cliState.phase = 'idle';
          cliState.currentVersion = r.currentVersion || null;
          cliState.latestVersion = r.latestVersion || null;
          cliState.updateAvailable = Boolean(r.updateAvailable);
          cliState.canSelfUpgrade = Boolean(r.canSelfUpgrade);
          cliState.installHint = r.installHint || '';
        }
        broadcastCliState();
      })
      .catch(function (err) {
        cliState.phase = 'error'; cliState.error = shortString(err && err.message, 200) || 'check-failed';
        broadcastCliState();
      });
  }

  function handleCliMaintenanceRequest(msg) {
    var op = msg.op;
    if (op === 'get') { broadcastCliState(); return; }
    if (op === 'check') { runCliCheckUpdate(); return; }
    if (op === 'install') {
      if (cliInstallInflight || cliUpgradeInflight) { broadcastCliState(); return; }
      if (lastResult && lastResult.available) { broadcastCliState(); return; }
      if (rememberReqId('cli-install:' + msg.reqId)) return;
      cliInstallInflight = true;
      cliState.phase = 'installing'; cliState.error = null; cliState.logs = [];
      cliState.progress = { step: 'installing', percent: 0, detail: '' };
      broadcastCliState();
      var mirror = msg.mirror === 'global' || msg.mirror === 'mainland-cn' ? msg.mirror : undefined;
      cindy.node
        .request({ method: 'cliInstall', params: { mirror: mirror, locale: locale }, timeoutMs: 60000, maxTotalMs: 660000 })
        .then(function (res) {
          var r = res && res.ok && res.result ? res.result : null;
          if (r && r.ok) {
            cliState.phase = 'installed';
            cliState.currentVersion = r.version || cliState.currentVersion;
            cliState.updateAvailable = false;
            cliState.progress = { step: 'done', percent: 100, detail: '' };
            if (Array.isArray(r.logs) && !cliState.logs.length) cliState.logs = r.logs.slice(-MAX_CLI_LOGS);
            broadcastCliState();
            detectFresh({ forceModels: true });
          } else {
            cliState.phase = 'error';
            cliState.error = shortString((r && r.message) || (res && res.message), 240) || 'install-failed';
            if (r && Array.isArray(r.logs) && r.logs.length) cliState.logs = r.logs.slice(-MAX_CLI_LOGS);
            broadcastCliState();
          }
        })
        .catch(function (err) {
          cliState.phase = 'error'; cliState.error = shortString(err && err.message, 240) || 'install-failed';
          broadcastCliState();
        })
        .finally(function () { cliInstallInflight = false; });
      return;
    }
    if (op === 'upgrade') {
      if (cliUpgradeInflight || cliInstallInflight) { broadcastCliState(); return; }
      if (rememberReqId('cli-upgrade:' + msg.reqId)) return;
      cliUpgradeInflight = true;
      cliState.phase = 'upgrading'; cliState.error = null; cliState.logs = [];
      cliState.progress = { step: 'upgrading', percent: 0, detail: '' };
      broadcastCliState();
      cindy.node
        .request({ method: 'cliUpgrade', params: {}, timeoutMs: 60000, maxTotalMs: 660000 })
        .then(function (res) {
          var r = res && res.ok && res.result ? res.result : null;
          if (r && r.ok) {
            cliState.phase = 'updated';
            cliState.currentVersion = r.version || cliState.latestVersion || cliState.currentVersion;
            cliState.updateAvailable = false;
            cliState.progress = { step: 'done', percent: 100, detail: '' };
            if (Array.isArray(r.logs) && !cliState.logs.length) cliState.logs = r.logs.slice(-MAX_CLI_LOGS);
            broadcastCliState();
            detectFresh({ forceModels: true });
          } else {
            cliState.phase = 'error';
            cliState.error = shortString((r && r.message) || (res && res.message), 240) || 'upgrade-failed';
            if (r && Array.isArray(r.logs) && r.logs.length) cliState.logs = r.logs.slice(-MAX_CLI_LOGS);
            broadcastCliState();
          }
        })
        .catch(function (err) {
          cliState.phase = 'error'; cliState.error = shortString(err && err.message, 240) || 'upgrade-failed';
          broadcastCliState();
        })
        .finally(function () { cliUpgradeInflight = false; });
    }
  }

  if (channel) {
    channel.onmessage = function (ev) {
      var msg = ev && ev.data;
      if (!msg || typeof msg.type !== 'string') return;
      var reqId = msg.reqId;

      if (msg.type === 'init-request') {
        channel.postMessage({ type: 'init-ack', reqId: reqId });
        refreshLocale().then(function () {
          channel.postMessage({ type: 'locale-changed', locale: locale });
          channel.postMessage({ type: 'init-result', reqId: reqId, snapshot: snapshot() });
          if (lastResult || lastError) broadcastUsage(Boolean(usageInflight));
          else if (!detectInflight) detect({ forceModels: false });
        });
        return;
      }
      if (msg.type === 'detect-request') {
        mismatchRetryBudget = 1;
        channel.postMessage({ type: 'detect-ack', reqId: reqId });
        detectFresh({ forceModels: true }).then(function (snap) {
          channel.postMessage({ type: 'detect-result', reqId: reqId, snapshot: snap });
        });
        return;
      }
      if (msg.type === 'harness-usage-request') {
        mismatchRetryBudget = 1;
        refreshUsage(Boolean(msg.force));
        return;
      }
      if (msg.type === 'path-request') {
        mismatchRetryBudget = 1;
        channel.postMessage({ type: 'path-ack', reqId: reqId });
        if (rememberReqId('path:' + reqId)) return;
        cindy.node
          .request({
            method: msg.op === 'clear' ? 'clearCliPath' : 'setCliPath',
            params: msg.op === 'clear' ? {} : { path: String(msg.path || '') },
            timeoutMs: 15000,
          })
          .then(function (res) {
            var r = res && res.ok ? res.result : { ok: false, error: (res && res.message) || 'failed' };
            if (r && r.ok) {
              modelsGeneration += 1; clearCachedUsage();
              clearCachedModels()
                .then(function () { return detectFresh({ forceModels: true }); })
                .then(function (snap) { channel.postMessage({ type: 'path-result', reqId: reqId, result: r, snapshot: snap }); });
            } else {
              channel.postMessage({ type: 'path-result', reqId: reqId, result: r });
            }
          })
          .catch(function (error) {
            channel.postMessage({ type: 'path-result', reqId: reqId, result: { ok: false, error: 'failed', detail: String((error && error.message) || error) } });
          });
        return;
      }
      if (msg.type === 'config-request') {
        channel.postMessage({ type: 'config-ack', reqId: reqId });
        if (rememberReqId('config:' + reqId)) return;
        var patch = msg.patch && typeof msg.patch === 'object' ? msg.patch : {};
        cindy.node.request({ method: 'setConfig', params: patch, timeoutMs: 10000 })
          .then(function (res) {
            if (res && res.ok && res.result) {
              lastConfig = res.result;
              configRev += 1;
              broadcastConfig({ reqId: reqId });
              if (Object.prototype.hasOwnProperty.call(patch, 'kapAccountDir')) {
                targetRev += 1;
                refreshTargetStatus(targetRev, true);
              }
            } else {
              var parsed = parseTaggedError(res && res.message, 'SAVE_FAILED');
              channel.postMessage({ type: 'config-result', reqId: reqId, ok: false, errorCode: parsed.errorCode, error: parsed.message || 'save failed', configRev: configRev });
            }
          })
          .catch(function (err) {
            channel.postMessage({ type: 'config-result', reqId: reqId, ok: false, error: String((err && err.message) || err), configRev: configRev });
          });
        return;
      }
      if (msg.type === 'diagnostics-request') {
        channel.postMessage({ type: 'diagnostics-ack', reqId: reqId });
        if (rememberReqId('diag:' + reqId)) return;
        cindy.node.request({ method: 'diagnostics', params: { locale: locale }, timeoutMs: 15000 })
          .then(function (res) {
            if (res && res.ok && res.result) {
              channel.postMessage({ type: 'diagnostics-result', reqId: reqId, result: res.result });
            } else {
              channel.postMessage({ type: 'diagnostics-result', reqId: reqId, result: { ok: false, message: (res && res.message) || 'diagnostics failed' } });
            }
          })
          .catch(function (err) {
            channel.postMessage({ type: 'diagnostics-result', reqId: reqId, result: { ok: false, message: String((err && err.message) || err) } });
          });
        return;
      }
      if (msg.type === 'env-request') { handleEnvRequest(msg); return; }
      if (msg.type === 'cli-maintenance-request') { handleCliMaintenanceRequest(msg); return; }
      if (msg.type === 'kap-connect-request') {
        mismatchRetryBudget = 1;
        channel.postMessage({ type: 'kap-connect-ack', reqId: reqId });
        if (rememberReqId('kap:' + reqId)) return;
        cindy.node
          .request({ method: 'kapConnect', params: {}, timeoutMs: 40000 })
          .then(function (res) {
            var r = res && res.ok ? res.result : { ok: false, message: (res && res.message) || 'connect failed' };
            channel.postMessage({ type: 'kap-connect-result', reqId: reqId, result: r });
            // Refresh only target status for non-default target; only refresh default card/quota for default target.
            if (r && r.ok) {
              if (r.targetLabel === 'default') {
                detect({ forceModels: false });
                refreshUsage(true);
              } else {
                targetRev += 1;
                refreshTargetStatus(targetRev, true);
              }
            }
          })
          .catch(function (error) {
            channel.postMessage({ type: 'kap-connect-result', reqId: reqId, result: { ok: false, message: String((error && error.message) || error) } });
          });
      }
    };
  }

  cindy.onHostMessage(function (msg) {
    if (!msg) return;
    if (msg.type === 'tool-call') {
      handleToolCall(msg);
      return;
    }
    if (msg.type === 'event' && msg.name === 'node-notification' && msg.method === 'progress' && msg.params) {
      var p = msg.params;
      if (p.stage === 'upgrading' || p.stage === 'installing') {
        if (typeof p.logLine === 'string') addCliLog(p.logLine);
        cliState.progress = {
          step: p.stage,
          percent: typeof p.percent === 'number' ? p.percent : (cliState.progress && cliState.progress.percent) || null,
          detail: shortString(p.detail, 80) || (cliState.progress && cliState.progress.detail) || '',
        };
        broadcastCliState();
      }
      return;
    }
    if (msg.type === 'harnesses-refresh-requested') {
      mismatchRetryBudget = 1;
      detect({ forceModels: false });
    }
  });

  loadKvState().then(refreshConfig).then(function () { return detect({ forceModels: false }); });
})();

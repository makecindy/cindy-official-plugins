/*
 * Kiro Harness - logic page (browser sandbox, launch: resident).
 *
 * Detects the locally installed Kiro CLI (`kiro-cli`) and its authentication state
 * via worker.js, probes available models and modes over ACP when signed in, and
 * publishes engine status via `PUT /harnesses`.
 *
 * Settings page protocol (BroadcastChannel 'kiro-acp'):
 *   page -> { type: 'detect-request', reqId, refreshModels?: boolean }
 *   main -> { type: 'detect-ack', reqId }
 *   main -> { type: 'detect-result', reqId, snapshot }
 *   main -> { type: 'snapshot-updated', snapshot }
 *   main -> { type: 'locale-changed' }
 *   page -> { type: 'path-request', reqId, op: 'set' | 'clear', path? }
 *   page -> { type: 'engine-mode-request', reqId, mode }
 *   main -> { type: 'engine-mode-ack', reqId }
 *   main -> { type: 'engine-mode-result', reqId, result, snapshot? }
 *   main -> { type: 'path-ack', reqId }
 *   main -> { type: 'path-result', reqId, result, snapshot? }
 *   page -> { type: 'diagnostics-request', reqId }
 *   main -> { type: 'diagnostics-ack', reqId }
 *   main -> { type: 'diagnostics-result', reqId, diagnostics }
 *   page -> { type: 'cli-maintenance-request', reqId, action: 'check'|'update'|'cancel' }
 *   main -> { type: 'cli-maintenance-ack', reqId }
 *   main -> { type: 'cli-state', cliState, reqId? }
 */
(function () {
  'use strict';

  var CHANNEL_NAME = 'kiro-acp';
  var HARNESS_ID = 'kiro';
  var DETECT_TIMEOUT_MS = 30000;
  var MODELS_TIMEOUT_MS = 90000;
  var USAGE_DETAIL_TIMEOUT_MS = 55000;
  var DIAGNOSTICS_TIMEOUT_MS = 20000;
  var ENGINE_MODE_TIMEOUT_MS = 10000;
  var CLI_CHECK_TIMEOUT_MS = 40000;
  var CLI_UPDATE_TIMEOUT_MS = 30000;
  var CLI_UPDATE_MAX_TOTAL_MS = 300000;
  var MAX_CLI_LOGS = 200;
  var CLI_STATES = ['newer', 'current', 'installed', 'missing', 'unsupported', 'cancelled', 'unknown'];
  var MODELS_MIN_INTERVAL_MS = 60000;
  var MODELS_RETRY_MS = 4000;
  var MAX_REMEMBERED_REQUESTS = 32;
  var MAX_MODELS = 200;
  var LOCALES = ['zh-CN', 'en', 'ja', 'ko'];
  var SOURCES = ['chosen', 'auto'];
  var REASONS = ['not-installed', 'not-runnable', 'not-signed-in'];
  var EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  var MODES = ['default', 'acceptEdits', 'auto', 'plan'];
  var PATH_METHODS = { set: 'setKiroPath', clear: 'clearKiroPath' };
  var PATH_ERRORS = ['invalid-path', 'not-found', 'not-kiro', 'not-executable', 'not-runnable', 'store-failed'];
  var ENGINE_MODES = ['auto', 'v3', 'v2'];

  var ACCOUNT_METHODS = [
    {
      id: 'kiro-google',
      labels: {
        'zh-CN': 'Google 登录',
        en: 'Google sign-in',
        ja: 'Google サインイン',
        ko: 'Google 로그인',
      },
    },
    {
      id: 'kiro-github',
      labels: {
        'zh-CN': 'GitHub 登录',
        en: 'GitHub sign-in',
        ja: 'GitHub サインイン',
        ko: 'GitHub 로그인',
      },
    },
  ];
  var SIGN_IN_MESSAGES = {
    'zh-CN': 'kiro-cli 尚未登录。请先在终端运行 `kiro-cli login`（或 `kiro-cli login --use-device-flow`）完成登录后重新检测。',
    en: 'kiro-cli is not signed in. Run `kiro-cli login` (or `kiro-cli login --use-device-flow`) in a terminal, then check again.',
    ja: 'kiro-cli にサインインしていません。ターミナルで `kiro-cli login`（または `--use-device-flow`）を実行してから再確認してください。',
    ko: 'kiro-cli에 로그인되어 있지 않습니다. 터미널에서 `kiro-cli login`(또는 `--use-device-flow`) 실행 후 다시 확인하세요.',
  };

  var locale = 'en';
  var lastResult = null;
  var lastPublish = null;
  var lastError = null;
  var lastCheckedAt = 0;
  var lastUsageDetail = null;
  var engineMode = 'auto';
  var lastCliState = {
    busy: false,
    state: 'unknown',
    op: null,
    currentVersion: null,
    latestVersion: null,
    detail: null,
    error: null,
    installUrl: null,
    installCommand: null,
    checkedAt: null,
    stage: null,
    logs: [],
    cliPath: null,
  };
  var inflightCliMaintenance = null;
  var usageGeneration = 0;
  var usageRequestSeq = 0;
  var inflight = null;
  var seenRequests = [];

  var models = null;
  var modes = null;
  var defaultMode = null;
  var modelSessionId = null;
  var modelsListedAt = 0;
  var modelsInflight = null;
  var pendingModelRefreshMode = null;
  var poolModels = false;
  var modelsGeneration = 0;
  // 'idle'   - nothing read yet for the current engine,
  // 'probing' - a model probe is running (Cindy's picker may show only Default),
  // 'ready'  - the probe finished and the list was published,
  // 'failed' - the probe ran but produced no usable list (retry once, then ask the user),
  // 'not-signed-in' - the probe was refused because kiro-cli is signed out.
  var modelsState = 'idle';
  var modelsError = null;
  var modelsRetried = false;

  var channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null;

  function shortString(value, max) {
    return typeof value === 'string' && value ? value.slice(0, max) : undefined;
  }

  // Defense in depth for logs shown in the settings page: the worker already
  // sanitizes output, but never forward raw credentials or control characters.
  function cleanCliLine(value) {
    if (typeof value !== 'string') return '';
    // eslint-disable-next-line no-control-regex
    var text = value.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
    if (!text) return '';
    text = text
      .replace(/(https?:\/\/)([^:@/\s]+):([^@/\s]+)@/gi, '$1***:***@')
      .replace(/\b(authorization\s*[:=]\s*)(bearer|basic)\s+\S+/gi, '$1$2 [REDACTED]')
      .replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi, '$1 [REDACTED]')
      .replace(/\b(token|api[_-]?key|secret|password)\s*[:=]\s*\S+/gi, '$1=[REDACTED]')
      .replace(/\b(sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|npm_[A-Za-z0-9_]{12,})/g, '[REDACTED]');
    return text.slice(0, 240);
  }

  function broadcastCliState(reqId) {
    if (!channel) return;
    var state = Object.assign({}, lastCliState, {
      logs: Array.isArray(lastCliState.logs) ? lastCliState.logs.slice() : [],
    });
    var message = { type: 'cli-state', cliState: state };
    if (reqId) message.reqId = reqId;
    channel.postMessage(message);
  }

  function resetCliStateForPathChange() {
    if (inflightCliMaintenance || (lastCliState && lastCliState.busy)) return;
    lastCliState = Object.assign({}, lastCliState, {
      busy: false,
      state: 'unknown',
      op: null,
      currentVersion: null,
      latestVersion: null,
      detail: null,
      error: null,
      installUrl: null,
      installCommand: null,
      checkedAt: null,
      stage: null,
      logs: [],
      cliPath: null,
    });
    broadcastCliState();
  }

  function pickLocale(context) {
    var value = context && (context.uiLocale || context.locale);
    return LOCALES.indexOf(value) !== -1 ? value : 'en';
  }

  function refreshLocale() {
    return Promise.resolve()
      .then(function () { return cindy.request({ kind: 'app-context' }); })
      .then(function (response) {
        if (response && response.ok && response.context) locale = pickLocale(response.context);
      })
      .catch(function () { /* keep previous locale */ });
  }

  function sanitizeModels(raw) {
    if (!Array.isArray(raw)) return [];
    var out = [];
    var seen = {};
    for (var i = 0; i < raw.length && out.length < MAX_MODELS; i++) {
      var item = raw[i] || {};
      var id = shortString(item.id, 256);
      var name = shortString(item.name, 200);
      if (!id || !name || seen[id]) continue;
      seen[id] = true;
      var model = { id: id, name: name };
      var description = shortString(item.description, 200);
      var group = shortString(item.group, 200);
      if (description) model.description = description;
      if (group) model.group = group;
      var efforts = Array.isArray(item.efforts)
        ? EFFORTS.filter(function (level) { return item.efforts.indexOf(level) !== -1; })
        : [];
      if (efforts.length) {
        model.efforts = efforts;
        if (efforts.indexOf(item.defaultEffort) !== -1) model.defaultEffort = item.defaultEffort;
      }
      out.push(model);
    }
    return out;
  }

  function sanitizeModes(raw) {
    if (!Array.isArray(raw)) return [];
    var out = [];
    for (var i = 0; i < raw.length; i++) {
      var item = raw[i];
      if (MODES.indexOf(item) !== -1 && out.indexOf(item) === -1) out.push(item);
    }
    return out;
  }

  var modelOwner = null;
  var modelEpoch = null;
  var pathGeneration = 0;
  var savedCatalog = null;
  var writes = {};
  var stateLoaded = fetch('/kv')
    .then(function (response) { return response.ok ? response.json() : null; })
    .then(function (saved) { savedCatalog = saved; })
    .catch(function () { /* start without cached list */ });

  function bindModels(raw) {
    var saved = savedCatalog;
    savedCatalog = null;
    if (!lastResult.available && lastResult.installed) {
      modelOwner = null;
      modelEpoch = null;
      if (saved && saved.poolModels === true && Array.isArray(saved.models)) {
        models = sanitizeModels(saved.models);
        modes = sanitizeModes(saved.modes);
        defaultMode = modes.indexOf(saved.defaultMode) !== -1 ? saved.defaultMode : null;
        modelsListedAt = typeof saved.modelsListedAt === 'number' ? saved.modelsListedAt : 0;
        poolModels = true;
        return;
      }
      if (!poolModels) forgetModels();
      return;
    }
    var auth = lastResult.auth;
    var owner = lastResult.available && auth && auth.state === 'signed-in' && auth.identity && raw.modelOwner || null;
    var epoch = owner && raw.modelEpoch || null;
    if (modelOwner !== owner || modelEpoch !== epoch || !epoch) {
      if (modelEpoch || !epoch || (saved && saved.modelOwner !== owner)) forgetModels();
      modelOwner = owner;
      modelEpoch = epoch;
    }
    poolModels = false;
    if (!epoch || !saved || saved.modelOwner !== owner) return;
    models = sanitizeModels(saved.models);
    modes = sanitizeModes(saved.modes);
    if (modes.indexOf(saved.defaultMode) !== -1) defaultMode = saved.defaultMode;
    if (typeof saved.modelsListedAt === 'number') modelsListedAt = saved.modelsListedAt;
  }

  // A PUT already sent cannot be recalled. Queue its replacement behind it.
  function put(url, body) {
    var generation = modelsGeneration;
    var request = (writes[url] || Promise.resolve()).then(function () {
      if (generation !== modelsGeneration) return { ok: false };
      return fetch(url, { method: 'PUT', body: JSON.stringify(body) });
    });
    writes[url] = request.catch(function () { /* allow the next write */ });
    return request;
  }

  function saveState() {
    var state = {
      modelOwner: modelOwner,
      models: models || [],
      modes: modes || [],
      modelsListedAt: modelsListedAt,
      poolModels: poolModels,
    };
    if (defaultMode) state.defaultMode = defaultMode;
    return put('/kv', state).catch(function () { /* best effort */ });
  }

  function forgetModels() {
    modelOwner = null;
    modelEpoch = null;
    poolModels = false;
    pendingModelRefreshMode = null;
    modelsGeneration += 1;
    models = null;
    modes = null;
    defaultMode = null;
    modelSessionId = null;
    modelsListedAt = 0;
    modelsInflight = null;
    modelsState = 'idle';
    modelsError = null;
    modelsRetried = false;
    saveState();
  }

  function remember(reqId) {
    if (typeof reqId !== 'string' || !reqId) return false;
    if (seenRequests.indexOf(reqId) !== -1) return false;
    seenRequests.push(reqId);
    if (seenRequests.length > MAX_REMEMBERED_REQUESTS) seenRequests.shift();
    return true;
  }

  /** Only safe metadata leaves the plugin via PUT /harnesses: never paths or credentials. */
  function harnessEntry(result) {
    // Keep the engine and its account pool available whenever kiro-cli is installed and runnable,
    // even if the default login is signed out, so isolated accounts remain usable and can be added.
    var defaultSignedOut = result.available !== true && result.installed === true && result.reason === 'not-signed-in';
    var engineAvailable = result.available === true || defaultSignedOut;
    var entry = { id: HARNESS_ID, available: engineAvailable };
    if (!engineAvailable) {
      entry.reason = REASONS.indexOf(result.reason) !== -1 ? result.reason : 'not-installed';
      var messages = result.messages || {};
      var message = shortString(messages[locale], 200) || shortString(messages.en, 200) || shortString(result.message, 200);
      if (message) entry.message = message;
    }
    var version = shortString(result.version, 64);
    if (version) entry.version = version;
    if (engineAvailable) {
      entry.reportsUsage = true;
      entry.remoteWorkspace = true;
      entry.hostToolsOnly = true;
      entry.accounts = {
        methods: ACCOUNT_METHODS.map(function (method) {
          return {
            id: method.id,
            label: method.labels[locale] || method.labels.en,
            kind: 'browser',
          };
        }),
      };
    }
    if (engineAvailable && models && models.length) entry.models = models;
    if (engineAvailable && modes && modes.length) {
      entry.modes = modes;
      if (defaultMode) entry.defaultMode = defaultMode;
    }
    return entry;
  }

  function publish(result) {
    return put('/harnesses', { harnesses: [harnessEntry(result)] }).then(function (response) {
      if (response.ok) return { status: 'published' };
      if (response.status === 404 || response.status === 405 || response.status === 501) {
        return { status: 'unsupported', httpStatus: response.status };
      }
      if (response.status === 403) return { status: 'not-enabled', httpStatus: 403 };
      return { status: 'failed', httpStatus: response.status };
    }, function () {
      return { status: 'failed' };
    });
  }

  function sanitizeAuth(raw) {
    if (!raw || typeof raw !== 'object') return undefined;
    var state = raw.state === 'signed-in' || raw.state === 'signed-out' ? raw.state : 'unknown';
    var out = { state: state };
    if (raw.method === 'cli') out.method = raw.method;
    var identity = shortString(raw.identity, 120);
    if (identity) out.identity = identity;
    var detail = shortString(raw.detail, 200);
    if (detail) out.detail = detail;
    return out;
  }

  function sanitizeResult(raw) {
    var result = {
      available: raw.available === true,
      installed: raw.installed === true || raw.available === true,
      path: shortString(raw.path, 1024),
      version: shortString(raw.version, 64),
      source: SOURCES.indexOf(raw.source) !== -1 ? raw.source : undefined,
      auth: sanitizeAuth(raw.auth),
      engineMode: ENGINE_MODES.indexOf(raw.engineMode) !== -1 ? raw.engineMode : 'auto',
    };
    if (!result.available) {
      result.reason = REASONS.indexOf(raw.reason) !== -1 ? raw.reason : 'not-installed';
      result.message = shortString(raw.message, 200);
      if (raw.messages && typeof raw.messages === 'object') {
        result.messages = {};
        LOCALES.forEach(function (key) {
          var text = shortString(raw.messages[key], 200);
          if (text) result.messages[key] = text;
        });
      }
      result.detail = shortString(raw.detail, 300);
    }
    return result;
  }

  function engineUsable(result) {
    return Boolean(result && (result.available === true
      || (result.installed === true && result.reason === 'not-signed-in')));
  }

  function snapshot() {
    return {
      ok: lastError === null && lastResult !== null,
      result: lastResult,
      modelsCount: models ? models.length : 0,
      modelsState: modelsState,
      modelsError: modelsError,
      modes: modes || [],
      publish: lastPublish,
      error: lastError,
      checkedAt: lastCheckedAt,
      usageDetail: lastUsageDetail,
      engineMode: engineMode,
      cliState: lastCliState,
    };
  }

  function scheduleModelsRetry() {
    if (modelsRetried) return;
    modelsRetried = true;
    var generation = modelsGeneration;
    setTimeout(function () {
      if (generation === modelsGeneration && modelsState === 'failed' && engineUsable(lastResult)) {
        refreshModels(true);
      }
    }, MODELS_RETRY_MS);
  }

  function scheduleModelRefresh(mode) {
    var nextMode = mode === 'force' ? 'force' : 'incremental';
    if (!lastResult || !engineUsable(lastResult) || modelsInflight) {
      if (nextMode === 'force' || pendingModelRefreshMode !== 'force') {
        pendingModelRefreshMode = nextMode;
      }
      return modelsInflight || Promise.resolve();
    }
    return refreshModels(nextMode);
  }

  function setModelsState(next, error) {
    modelsState = next;
    modelsError = error || null;
    announceSnapshot();
  }

  function announceSnapshot() {
    if (channel) channel.postMessage({ type: 'snapshot-updated', snapshot: snapshot() });
  }

  function refreshModels(mode) {
    var force = mode === true || mode === 'force';
    var incremental = mode === 'incremental';
    if (!lastResult || !engineUsable(lastResult)) return Promise.resolve();
    if (lastResult.available === true && !modelEpoch) return Promise.resolve();
    if (modelsInflight) return modelsInflight;
    if (!force && !incremental && models && models.length > 0 && Date.now() - modelsListedAt < MODELS_MIN_INTERVAL_MS) {
      if (modelsState !== 'ready') setModelsState('ready');
      return Promise.resolve();
    }
    var generation = modelsGeneration;
    setModelsState('probing');
    modelsInflight = Promise.resolve()
      .then(function () {
        if (generation !== modelsGeneration) return;
        var params = {};
        if (modelSessionId) params.sessionId = modelSessionId;
        if (modelEpoch) params.modelEpoch = modelEpoch;
        if (incremental) params.incremental = true;
        return cindy.node.request({
          method: 'listModels',
          params: params,
          timeoutMs: MODELS_TIMEOUT_MS,
        });
      })
      .then(function (response) {
        if (generation !== modelsGeneration) return;
        if (!response || response.ok !== true || !response.result || typeof response.result !== 'object') {
          setModelsState('failed', 'worker-failed');
          scheduleModelsRetry();
          return;
        }
        var res = response.result;
        if (res.supported === false && res.reason === 'not-signed-in') {
          forgetModels();
          forgetUsage();
          setModelsState('not-signed-in');
          if (lastResult && lastResult.installed) {
            lastResult = Object.assign({}, lastResult, {
              available: false,
              reason: 'not-signed-in',
              auth: { state: 'signed-out' },
              message: SIGN_IN_MESSAGES[locale] || SIGN_IN_MESSAGES.en,
              messages: SIGN_IN_MESSAGES,
            });
            var signedOutGeneration = modelsGeneration;
            return publish(lastResult).then(function (published) {
              if (signedOutGeneration !== modelsGeneration) return;
              lastPublish = published;
              announceSnapshot();
            });
          }
          return;
        }
        var defaultSignedOut = res.defaultSignedOut === true && res.supported === true;
        if (defaultSignedOut && (!Array.isArray(res.models) || !res.models.length)) {
          setModelsState('failed', 'empty-catalog');
          scheduleModelsRetry();
          return;
        }
        if (defaultSignedOut) {
          modelOwner = null;
          modelEpoch = null;
          poolModels = true;
          forgetUsage();
          if (lastResult && lastResult.installed) {
            lastResult = Object.assign({}, lastResult, {
              available: false,
              reason: 'not-signed-in',
              auth: { state: 'signed-out' },
              message: SIGN_IN_MESSAGES[locale] || SIGN_IN_MESSAGES.en,
              messages: SIGN_IN_MESSAGES,
            });
          }
        } else if ((res.supported && (res.modelOwner !== modelOwner || res.modelEpoch !== modelEpoch)) ||
            ['account-changed', 'auth-unverified', 'account-unverified', 'not-installed'].indexOf(res.reason) !== -1) {
          forgetModels();
          setModelsState('failed', res.reason || 'account-changed');
          return publish(lastResult);
        } else if (res.supported !== true) {
          setModelsState('failed', shortString(res.reason, 60) || 'unsupported');
          scheduleModelsRetry();
          return;
        } else {
          poolModels = false;
        }
        models = sanitizeModels(res.models);
        modes = sanitizeModes(res.modes);
        defaultMode = modes.indexOf(res.defaultMode) !== -1 ? res.defaultMode : null;
        modelSessionId = null;
        if (!defaultSignedOut && typeof res.sessionId === 'string' && res.sessionId) {
          modelSessionId = res.sessionId.slice(0, 128);
        }
        modelsListedAt = Date.now();
        modelsRetried = false;
        setModelsState('ready');
        saveState();
        if (lastResult && engineUsable(lastResult)) {
          return publish(lastResult).then(function (published) {
            if (generation !== modelsGeneration) return;
            lastPublish = published;
            announceSnapshot();
          });
        }
      })
      .catch(function () {
        if (generation !== modelsGeneration) return;
        setModelsState('failed', 'probe-failed');
        scheduleModelsRetry();
      })
      .then(function () {
        if (generation === modelsGeneration) modelsInflight = null;
        if (generation === modelsGeneration && pendingModelRefreshMode && engineUsable(lastResult)) {
          var followUp = pendingModelRefreshMode;
          pendingModelRefreshMode = null;
          return refreshModels(followUp);
        }
      });
    return modelsInflight;
  }

  function forgetUsage() {
    usageGeneration += 1;
    lastUsageDetail = null;
  }

  function usageScopeChanged(previous, next) {
    if (!previous || !previous.available || !next.available || previous.path !== next.path) return true;
    var before = previous.auth;
    var after = next.auth;
    return !before || !after || before.state !== 'signed-in' || after.state !== 'signed-in'
      || !before.identity || before.identity !== after.identity;
  }

  function detect(options) {
    var forceModels = Boolean(options && options.refreshModels);
    var skipModels = Boolean(options && options.skipModels);
    if (inflight) return inflight;
    var requestedPath = pathGeneration;
    inflight = stateLoaded
      .then(function () {
        return cindy.node.request({ method: 'detect', params: { locale: locale }, timeoutMs: DETECT_TIMEOUT_MS });
      })
      .catch(function (error) {
        return { ok: false, message: String((error && error.message) || error) };
      })
      .then(function (response) {
        if (requestedPath !== pathGeneration) return snapshot();
        lastCheckedAt = Date.now();
        if (!response || response.ok !== true || !response.result || typeof response.result !== 'object') {
          lastError = shortString(response && (response.message || response.errorCode), 300) || 'detect failed';
          savedCatalog = null;
          forgetModels();
          return lastResult ? publish(lastResult).then(snapshot) : snapshot();
        }
        lastError = null;
        var previousPath = lastResult && lastResult.path;
        var previous = lastResult;
        lastResult = sanitizeResult(response.result);
        var defaultSignedOut = Boolean(previous && previous.available === true && lastResult.available !== true);
        engineMode = lastResult.engineMode;
        if (usageScopeChanged(previous, lastResult)) forgetUsage();
        bindModels(response.result);
        if ((previousPath && lastResult.path !== previousPath)
          || (lastCliState.cliPath && lastResult.path !== lastCliState.cliPath)) {
          resetCliStateForPathChange();
        }
        modelsRetried = false;
        if (!lastResult.available) {
          modelsState = poolModels && models && models.length ? 'ready'
            : (lastResult.reason === 'not-signed-in' ? 'not-signed-in' : 'idle');
          modelsError = null;
        } else if (!modelEpoch) {
          modelsState = 'failed';
          modelsError = 'auth-unverified';
        }
        var generation = modelsGeneration;
        return publish(lastResult).then(function (published) {
          if (generation !== modelsGeneration) return snapshot();
          lastPublish = published;
          if (!skipModels && engineUsable(lastResult) && (lastResult.available || forceModels || defaultSignedOut)) {
            refreshModels(forceModels);
          }
          return snapshot();
        });
      })
      .then(function (value) {
        inflight = null;
        return value;
      }, function (error) {
        inflight = null;
        lastError = String((error && error.message) || error);
        return snapshot();
      });
    return inflight;
  }

  function detectFresh(options) {
    return (inflight || Promise.resolve()).then(function () { return detect(options); });
  }

  function runPathRequest(op, targetPath) {
    var method = PATH_METHODS[op];
    return Promise.resolve()
      .then(function () {
        return cindy.node.request({
          method: method,
          params: op === 'set' ? { path: targetPath || '' } : {},
          timeoutMs: DETECT_TIMEOUT_MS,
        });
      })
      .catch(function (error) {
        return { ok: false, message: String((error && error.message) || error) };
      })
      .then(function (response) {
        if (!response || response.ok !== true || !response.result || typeof response.result !== 'object') {
          return {
            ok: false,
            error: 'worker-failed',
            detail: shortString(response && (response.message || response.errorCode), 300),
          };
        }
        var raw = response.result;
        if (raw.ok === true) {
          return { ok: true, path: shortString(raw.path, 1024), version: shortString(raw.version, 64) };
        }
        return {
          ok: false,
          error: PATH_ERRORS.indexOf(raw.error) !== -1 ? raw.error : 'store-failed',
          detail: shortString(raw.detail, 300),
        };
      });
  }

  function runEngineModeRequest(mode) {
    if (ENGINE_MODES.indexOf(mode) === -1) {
      return Promise.resolve({ ok: false, error: 'invalid-mode' });
    }
    return Promise.resolve()
      .then(function () {
        return cindy.node.request({
          method: 'setEngineMode',
          params: { mode: mode },
          timeoutMs: ENGINE_MODE_TIMEOUT_MS,
        });
      })
      .catch(function (error) {
        return { ok: false, error: 'rpc-error', message: String((error && error.message) || error) };
      })
      .then(function (response) {
        if (!response || response.ok !== true || !response.result || typeof response.result !== 'object') {
          return {
            ok: false,
            error: 'worker-failed',
            message: shortString(response && (response.message || response.errorCode), 200),
          };
        }
        var raw = response.result;
        if (raw.ok === true && ENGINE_MODES.indexOf(raw.mode) !== -1) {
          return { ok: true, mode: raw.mode };
        }
        return {
          ok: false,
          error: raw.error === 'invalid-mode' || raw.error === 'store-failed' ? raw.error : 'store-failed',
          message: shortString(raw.detail || raw.message, 200),
        };
      });
  }

  function runUsageDetailRequest(force) {
    var generation = usageGeneration;
    var seq = ++usageRequestSeq;
    return Promise.resolve()
      .then(function () {
        return cindy.node.request({
          method: 'usageDetail',
          params: { force: force === true },
          timeoutMs: USAGE_DETAIL_TIMEOUT_MS,
        });
      })
      .catch(function (error) {
        return { ok: false, error: 'rpc-error', message: String((error && error.message) || error) };
      })
      .then(function (response) {
        if (generation !== usageGeneration || seq !== usageRequestSeq) {
          return lastUsageDetail || { ok: false, error: 'account-changed', usage: null, detail: null };
        }
        if (!response || response.ok !== true || !response.result || typeof response.result !== 'object') {
          var rpcFail = {
            ok: false,
            error: 'rpc-error',
            message: response && (response.message || response.errorCode) ? String(response.message || response.errorCode) : undefined,
          };
          lastUsageDetail = rpcFail;
          return rpcFail;
        }
        lastUsageDetail = response.result;
        return response.result;
      });
  }

  function runDiagnosticsRequest() {
    return Promise.resolve()
      .then(function () {
        return cindy.node.request({
          method: 'diagnostics',
          params: { locale: locale },
          timeoutMs: DIAGNOSTICS_TIMEOUT_MS,
        });
      })
      .catch(function (error) {
        return { ok: false, message: String((error && error.message) || error) };
      })
      .then(function (response) {
        if (!response || response.ok !== true || !response.result || typeof response.result !== 'object') {
          return {
            ok: false,
            error: shortString(response && (response.message || response.errorCode), 200) || 'worker-failed',
          };
        }
        return response.result;
      });
  }

  function cancelCliMaintenance() {
    return Promise.resolve()
      .then(function () {
        return cindy.node.request({ method: 'cliMaintenanceCancel', params: {}, timeoutMs: 5000 });
      })
      .catch(function () { /* best effort: the active operation still settles via cli-state */ });
  }

  function handleCliMaintenance(action, reqId) {
    if (inflightCliMaintenance) {
      broadcastCliState(reqId);
      return inflightCliMaintenance;
    }
    var isUpdate = action === 'update';
    var expectedCliPath = isUpdate ? shortString(lastCliState.cliPath, 1024) : null;
    if (isUpdate && (!expectedCliPath || lastCliState.state !== 'newer')) {
      broadcastCliState(reqId);
      return Promise.resolve(lastCliState);
    }
    lastCliState = Object.assign({}, lastCliState, {
      busy: true,
      state: 'unknown',
      op: action,
      error: null,
      detail: null,
      stage: isUpdate ? 'prepare' : 'checking',
      logs: isUpdate ? [] : (Array.isArray(lastCliState.logs) ? lastCliState.logs.slice() : []),
    });
    broadcastCliState(reqId);

    inflightCliMaintenance = Promise.resolve()
      .then(function () {
        return cindy.node.request({
          method: 'cliMaintenance',
          params: {
            action: action,
            op: action,
            ...(isUpdate ? { expectedCliPath: expectedCliPath } : {}),
          },
          timeoutMs: isUpdate ? CLI_UPDATE_TIMEOUT_MS : CLI_CHECK_TIMEOUT_MS,
          ...(isUpdate ? { maxTotalMs: CLI_UPDATE_MAX_TOTAL_MS } : {}),
        });
      })
      .catch(function (error) {
        return { ok: false, message: String((error && error.message) || error) };
      })
      .then(function (response) {
        var result = response && response.ok === true && response.result && typeof response.result === 'object'
          ? response.result
          : {
            ok: false,
            state: 'unknown',
            error: 'worker-error',
            detail: shortString(response && (response.message || response.errorCode), 200),
          };
        var state = CLI_STATES.indexOf(result.state) !== -1 ? result.state : 'unknown';
        var logs = Array.isArray(lastCliState.logs) ? lastCliState.logs.slice() : [];
        lastCliState = Object.assign({}, lastCliState, {
          busy: false,
          state: state,
          op: action,
          error: result.ok === true ? null : (shortString(result.error, 64) || 'failed'),
          currentVersion: shortString(result.version || result.currentVersion || (lastResult && lastResult.version), 64) || null,
          latestVersion: shortString(result.latestVersion || result.version, 64) || null,
          detail: shortString(cleanCliLine(result.detail), 300) || null,
          installUrl: shortString(result.installUrl, 200) || null,
          installCommand: shortString(cleanCliLine(result.installCommand), 200) || null,
          checkedAt: Date.now(),
          logs: logs,
          cliPath: shortString(result.cliPath, 1024) || null,
        });
        broadcastCliState(reqId);
        if (isUpdate && result.ok === true && (state === 'installed' || state === 'current')) {
          detectFresh({ refreshModels: true }).then(function () { announceSnapshot(); });
        }
        return lastCliState;
      })
      .then(function (state) {
        inflightCliMaintenance = null;
        return state;
      }, function (error) {
        inflightCliMaintenance = null;
        lastCliState = Object.assign({}, lastCliState, {
          busy: false,
          state: 'unknown',
          op: action,
          error: 'failed',
          detail: shortString(cleanCliLine(error && error.message), 300) || null,
          checkedAt: Date.now(),
          cliPath: null,
        });
        broadcastCliState(reqId);
        return lastCliState;
      });
    return inflightCliMaintenance;
  }

  if (channel) {
    channel.onmessage = function (event) {
      var data = event && event.data;
      if (!data || typeof data !== 'object' || typeof data.reqId !== 'string') return;

      if (data.type === 'detect-request') {
        channel.postMessage({ type: 'detect-ack', reqId: data.reqId });
        if (!remember(data.reqId)) return;
        detectFresh({ refreshModels: data.refreshModels === true }).then(function (snap) {
          channel.postMessage({ type: 'detect-result', reqId: data.reqId, snapshot: snap });
        });
        return;
      }

      if (data.type === 'path-request' && Object.prototype.hasOwnProperty.call(PATH_METHODS, data.op)) {
        channel.postMessage({ type: 'path-ack', reqId: data.reqId });
        if (!remember(data.reqId)) return;
        var targetPath = data.op === 'set' && typeof data.path === 'string' ? data.path.slice(0, 1024) : undefined;
        runPathRequest(data.op, targetPath).then(function (result) {
          if (result && result.ok) {
            pathGeneration += 1;
            forgetModels();
            forgetUsage();
            resetCliStateForPathChange();
            return detectFresh({ refreshModels: true }).then(function (snap) {
              channel.postMessage({ type: 'path-result', reqId: data.reqId, result: result, snapshot: snap });
            });
          }
          channel.postMessage({ type: 'path-result', reqId: data.reqId, result: result });
        });
        return;
      }

      if (data.type === 'engine-mode-request') {
        channel.postMessage({ type: 'engine-mode-ack', reqId: data.reqId });
        if (!remember(data.reqId)) return;
        var requestedMode = typeof data.mode === 'string' ? data.mode : '';
        runEngineModeRequest(requestedMode).then(function (result) {
          if (result && result.ok) {
            engineMode = result.mode;
            if (lastResult) lastResult = Object.assign({}, lastResult, { engineMode: result.mode });
          }
          var reply = { type: 'engine-mode-result', reqId: data.reqId, result: result };
          if (lastResult) reply.snapshot = snapshot();
          channel.postMessage(reply);
        });
        return;
      }

      if (data.type === 'usage-request') {
        channel.postMessage({ type: 'usage-ack', reqId: data.reqId });
        if (!remember(data.reqId)) return;
        runUsageDetailRequest(data.force === true).then(function (usageDetail) {
          channel.postMessage({
            type: 'usage-result',
            reqId: data.reqId,
            usageDetail: usageDetail,
            snapshot: snapshot(),
          });
        });
        return;
      }

      if (data.type === 'diagnostics-request') {
        channel.postMessage({ type: 'diagnostics-ack', reqId: data.reqId });
        if (!remember(data.reqId)) return;
        runDiagnosticsRequest().then(function (diagnostics) {
          channel.postMessage({
            type: 'diagnostics-result',
            reqId: data.reqId,
            diagnostics: diagnostics,
          });
        });
        return;
      }

      if (data.type === 'cli-maintenance-request'
        && (data.action === 'check' || data.action === 'update' || data.action === 'cancel')) {
        channel.postMessage({ type: 'cli-maintenance-ack', reqId: data.reqId });
        if (!remember(data.reqId)) return;
        if (data.action === 'cancel') {
          cancelCliMaintenance();
          return;
        }
        handleCliMaintenance(data.action, data.reqId);
      }
    };
  }

  cindy.onHostMessage(function (message) {
    if (message && message.type === 'event' && message.name === 'node-notification'
      && (message.method === 'account-ready' || message.method === 'model-sources-changed')) {
      stateLoaded.then(function () {
        return detectFresh({ skipModels: true });
      }).then(function () {
        return scheduleModelRefresh('incremental');
      });
      return;
    }
    if (message && message.type === 'event' && message.name === 'node-notification'
      && message.method === 'cli-progress' && message.params && Array.isArray(message.params.events)) {
      var logs = Array.isArray(lastCliState.logs) ? lastCliState.logs.slice() : [];
      var stage = lastCliState.stage || null;
      var detail = lastCliState.detail || null;
      for (var i = 0; i < message.params.events.length; i++) {
        var event = message.params.events[i];
        if (!event || typeof event !== 'object') continue;
        if (event.kind === 'step' && typeof event.message === 'string') {
          var cleanedStep = cleanCliLine(event.message);
          if (!cleanedStep) continue;
          stage = shortString(event.stage, 40) || stage;
          detail = cleanedStep;
          logs.push(cleanedStep);
        } else if (event.kind === 'log' && typeof event.line === 'string') {
          var cleanedLine = cleanCliLine(event.line);
          if (cleanedLine) logs.push(cleanedLine);
        }
      }
      if (logs.length > MAX_CLI_LOGS) logs = logs.slice(logs.length - MAX_CLI_LOGS);
      lastCliState = Object.assign({}, lastCliState, { stage: stage, detail: detail, logs: logs });
      broadcastCliState();
      return;
    }
    if (message && message.type === 'harnesses-refresh-requested') {
      detect({ refreshModels: true });
      return;
    }
    if (!message || message.type !== 'host-context-changed' || !message.context) return;
    var next = pickLocale(message.context);
    if (channel) channel.postMessage({ type: 'locale-changed' });
    if (next === locale) return;
    locale = next;
    if (lastResult) {
      publish(lastResult).then(function (published) { lastPublish = published; });
    }
  });

  refreshLocale().then(function () { return detect(); });
})();

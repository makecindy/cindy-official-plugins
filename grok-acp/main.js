/*
 * Grok Harness - logic page (browser sandbox, launch: resident).
 *
 * Detects the locally installed official Grok CLI via worker.js and publishes its
 * availability with `PUT /harnesses` so Cindy's model picker can pair Grok Harness
 * with any compatible Cindy model provider (xAI/SuperGrok OAuth or OpenAI Responses
 * providers) via Cindy's single-session host model proxy.
 *
 * When Grok CLI is missing on first detection (and no custom path is configured),
 * automatically installs the official binary into this plugin's managed directory
 * once per session, streaming live install progress to settings.html.
 *
 * Settings page protocol (BroadcastChannel 'grok-acp'):
 *   page -> { type: 'detect-request', reqId }
 *   main -> { type: 'detect-ack', reqId }
 *   main -> { type: 'detect-result', reqId, snapshot }
 *   main -> { type: 'locale-changed' }
 *   page -> { type: 'path-request', reqId, op: 'set' | 'clear', path? }
 *   main -> { type: 'path-ack', reqId }
 *   main -> { type: 'path-result', reqId, result, snapshot? }
 *   page -> { type: 'cli-state-request' }
 *   page -> { type: 'cli-maintenance', reqId, action: 'check' | 'install' | 'update' | 'reinstall', version? }
 *   main -> { type: 'cli-state', active?, reqId?, action?, result?, progress? }
 */
(function () {
  'use strict';

  var CHANNEL_NAME = 'grok-acp';
  var HARNESS_ID = 'grok';
  var DETECT_TIMEOUT_MS = 30000;
  var MAX_REMEMBERED_REQUESTS = 32;
  var LOCALES = ['zh-CN', 'en', 'ja', 'ko'];
  var SOURCES = ['chosen', 'managed', 'auto'];
  var PATH_METHODS = { set: 'setGrokPath', clear: 'clearGrokPath' };
  var PATH_ERRORS = ['busy', 'invalid-path', 'not-found', 'not-grok', 'not-executable', 'not-runnable', 'store-failed'];
  var GROK_MODES = ['default', 'acceptEdits', 'auto', 'plan'];

  var CLI_STEPS = ['resolve', 'download', 'extract', 'probe', 'activate', 'confirm'];
  var CLI_NOTES = ['versions', 'downloaded', 'probe', 'done', 'current', 'failed'];
  var CLI_LOG_LIMIT = 300;

  var locale = 'en';
  var lastResult = null;
  var lastPublish = null;
  var lastError = null;
  var lastCheckedAt = 0;
  var inflight = null;
  var pathGeneration = 0;
  var pathPending = 0;
  var autoInstallAttempted = false;
  var seenRequests = [];
  var cliRequests = new Set();
  var cliState = {};
  var cliProgress = null;
  var cliAnnounceTimer;
  var channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null;

  function newReqId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    var bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, function (b) { return b.toString(16).padStart(2, '0'); }).join('');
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

  function shortString(value, max) {
    return typeof value === 'string' && value ? value.slice(0, max) : undefined;
  }

  function remember(reqId) {
    if (typeof reqId !== 'string' || !reqId) return false;
    if (seenRequests.indexOf(reqId) !== -1) return false;
    seenRequests.push(reqId);
    if (seenRequests.length > MAX_REMEMBERED_REQUESTS) seenRequests.shift();
    return true;
  }

  /** Only metadata leaves the plugin: never the executable path or user credentials. */
  function harnessEntry(result) {
    var entry = { id: HARNESS_ID, available: result.available === true };
    if (entry.available) {
      entry.remoteWorkspace = true;
      entry.guestWorkspace = true;
      entry.hostModelRouting = { protocols: ['openai-responses'] };
      entry.modes = GROK_MODES;
      entry.defaultMode = 'default';
    } else {
      entry.reason = result.reason === 'not-runnable' ? 'not-runnable' : 'not-installed';
      var messages = result.messages || {};
      var message = shortString(messages[locale], 200) || shortString(messages.en, 200) || shortString(result.message, 200);
      if (message) entry.message = message;
    }
    var version = shortString(result.version, 64);
    if (version) entry.version = version;
    return entry;
  }

  function publish(result) {
    return fetch('/harnesses', {
      method: 'PUT',
      body: JSON.stringify({ harnesses: [harnessEntry(result)] }),
    }).then(function (response) {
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

  function sanitizeResult(raw) {
    var result = {
      available: raw.available === true,
      path: shortString(raw.path, 1024),
      version: shortString(raw.version, 64),
      source: SOURCES.indexOf(raw.source) !== -1 ? raw.source : undefined,
    };
    if (!result.available) {
      result.reason = raw.reason === 'not-runnable' ? 'not-runnable' : 'not-installed';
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

  function snapshot() {
    return {
      ok: lastError === null && lastResult !== null,
      result: lastResult,
      publish: lastPublish,
      error: lastError,
      checkedAt: lastCheckedAt,
    };
  }

  function announceCliState() {
    clearTimeout(cliAnnounceTimer);
    cliAnnounceTimer = undefined;
    if (!channel) return;
    var progress;
    if (cliProgress) {
      progress = {
        reqId: cliProgress.reqId,
        action: cliProgress.action,
        step: cliProgress.step,
        index: cliProgress.index,
        count: cliProgress.count,
        loaded: cliProgress.loaded,
        total: cliProgress.total,
        speed: cliProgress.speed,
        dropped: cliProgress.dropped,
        log: cliProgress.log.slice(),
        elapsedMs: (cliProgress.endedAt || Date.now()) - cliProgress.startedAt,
      };
    }
    var msg = Object.assign({ type: 'cli-state' }, cliState);
    if (progress) msg.progress = progress;
    channel.postMessage(msg);
  }

  function announceCliStateSoon() {
    if (!cliAnnounceTimer) cliAnnounceTimer = setTimeout(announceCliState, 250);
  }

  function cliCount(value) {
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  }

  function cliVars(vars) {
    var clean = {};
    if (!vars || typeof vars !== 'object') return clean;
    ['version', 'latest', 'current', 'size', 'code'].forEach(function (key) {
      var value = vars[key];
      if (typeof value === 'string' && value.length <= 64) clean[key] = value;
      else if (cliCount(value) !== undefined) clean[key] = value;
    });
    return clean;
  }

  function addCliLog(entry) {
    if (!cliProgress) return;
    cliProgress.log.push(Object.assign({ at: Date.now() - cliProgress.startedAt }, entry));
    if (cliProgress.log.length > CLI_LOG_LIMIT) {
      cliProgress.log.shift();
      cliProgress.dropped = (cliProgress.dropped || 0) + 1;
    }
  }

  function applyCliProgress(params) {
    if (!cliProgress || !params || params.op !== cliProgress.reqId || !Array.isArray(params.events)) return;
    var running = cliState.active && cliState.reqId === cliProgress.reqId;
    var events = params.events.slice(0, 200);
    for (var i = 0; i < events.length; i++) {
      var event = events[i];
      if (!event || typeof event !== 'object') continue;
      if (CLI_STEPS.indexOf(event.step) !== -1) {
        if (!running) continue;
        cliProgress.step = event.step;
        cliProgress.index = cliCount(event.index);
        cliProgress.count = cliCount(event.count);
        cliProgress.loaded = undefined;
        cliProgress.total = undefined;
        cliProgress.speed = undefined;
        cliProgress.rateAt = undefined;
        cliProgress.rateFrom = undefined;
      } else if (cliCount(event.loaded) !== undefined) {
        if (!running) continue;
        var now = Date.now();
        if (!cliProgress.rateAt || event.loaded < cliProgress.rateFrom) {
          cliProgress.rateAt = now;
          cliProgress.rateFrom = event.loaded;
          cliProgress.speed = undefined;
        } else if (now - cliProgress.rateAt >= 500) {
          var rate = (event.loaded - cliProgress.rateFrom) * 1000 / (now - cliProgress.rateAt);
          cliProgress.speed = Math.round(cliProgress.speed === undefined ? rate : cliProgress.speed * 0.6 + rate * 0.4);
          cliProgress.rateAt = now;
          cliProgress.rateFrom = event.loaded;
        }
        cliProgress.loaded = event.loaded;
        cliProgress.total = cliCount(event.total) || undefined;
      } else if (CLI_NOTES.indexOf(event.note) !== -1) {
        addCliLog({ note: event.note, vars: cliVars(event.vars) });
      } else if (typeof event.log === 'string' && event.log) {
        addCliLog({ text: event.log.slice(0, 240) });
      }
    }
    announceCliStateSoon();
  }

  function handleCliProgress(message) {
    if (!message || message.type !== 'event' || message.name !== 'node-notification' || message.method !== 'cli-progress') {
      return false;
    }
    applyCliProgress(message.params);
    return true;
  }

  function startCliMaintenance(reqId, action, version) {
    if (cliState.active || cliRequests.has(reqId)) {
      announceCliState();
      return;
    }
    if (action !== 'check' && pathPending > 0) {
      if (channel) channel.postMessage({ type: 'cli-state', reqId: reqId, action: action, result: { error: 'busy' } });
      return;
    }
    cliRequests.add(reqId);
    if (cliRequests.size > 64) cliRequests.delete(cliRequests.values().next().value);
    var gen = pathGeneration;
    cliState = { active: true, reqId: reqId, action: action };
    if (action !== 'check') {
      cliProgress = { reqId: reqId, action: action, startedAt: Date.now(), log: [] };
    }
    announceCliState();
    Promise.resolve()
      .then(function () {
        var req = {
          method: 'cliMaintenance',
          params: { action: action, version: version, op: reqId },
          timeoutMs: action === 'check' ? 50000 : 60000,
        };
        if (action !== 'check') req.maxTotalMs = 840000;
        return cindy.node.request(req);
      })
      .then(function (response) {
        return response && response.ok === true ? response.result : undefined;
      }, function () {
        return undefined;
      })
      .then(function (result) {
        if (gen !== pathGeneration) {
          cliState = {};
          if (action !== 'check' && cliProgress && cliProgress.reqId === reqId) cliProgress = null;
          announceCliState();
          return;
        }
        var outcome = result || { error: 'operation' };
        var afterDetect = outcome.state === 'installed' ? detectFresh() : Promise.resolve();
        return afterDetect.then(function () {
          if (gen !== pathGeneration) {
            cliState = {};
            if (action !== 'check' && cliProgress && cliProgress.reqId === reqId) cliProgress = null;
            announceCliState();
            return;
          }
          cliState = { reqId: reqId, action: action, result: outcome };
          if (action !== 'check' && cliProgress && cliProgress.reqId === reqId) {
            if (outcome.state === 'installed') addCliLog({ note: 'done', vars: cliVars({ version: outcome.version }) });
            else if (outcome.state === 'current') addCliLog({ note: 'current', vars: cliVars({ version: outcome.version }) });
            else if (outcome.error) addCliLog({ note: 'failed', vars: cliVars({ code: outcome.error }) });
            cliProgress.endedAt = Date.now();
          }
          announceCliState();
        });
      });
  }

  function handleCliMaintenance(data) {
    if (data && data.type === 'cli-state-request') {
      announceCliState();
      return true;
    }
    if (!data || data.type !== 'cli-maintenance') return false;
    if (typeof data.reqId !== 'string' || data.reqId.length > 64 ||
        ['check', 'install', 'update', 'reinstall'].indexOf(data.action) === -1) {
      return true;
    }
    var version = typeof data.version === 'string' ? data.version.slice(0, 64) : undefined;
    startCliMaintenance(data.reqId, data.action, version);
    return true;
  }

  function maybeAutoInstall(result) {
    if (autoInstallAttempted) return;
    if (!result || result.available || result.reason !== 'not-installed' || result.source === 'chosen') return;
    if (cliState.active || pathPending > 0) return;
    autoInstallAttempted = true;
    startCliMaintenance(newReqId(), 'install', undefined);
  }

  function detect() {
    if (inflight) return inflight;
    var gen = pathGeneration;
    var run = Promise.resolve()
      .then(function () {
        return cindy.node.request({ method: 'detect', params: { locale: locale }, timeoutMs: DETECT_TIMEOUT_MS });
      })
      .catch(function (error) {
        return { ok: false, message: String((error && error.message) || error) };
      })
      .then(function (response) {
        if (gen !== pathGeneration) return snapshot();
        lastCheckedAt = Date.now();
        if (!response || response.ok !== true || !response.result || typeof response.result !== 'object') {
          lastError = shortString(response && (response.message || response.errorCode), 300) || 'detect failed';
          return snapshot();
        }
        lastError = null;
        lastResult = sanitizeResult(response.result);
        return publish(lastResult).then(function (published) {
          if (gen !== pathGeneration) return snapshot();
          lastPublish = published;
          return snapshot();
        });
      })
      .then(function (value) {
        if (inflight === run) inflight = null;
        return value;
      }, function (error) {
        if (inflight === run) inflight = null;
        if (gen === pathGeneration) lastError = String((error && error.message) || error);
        return snapshot();
      });
    inflight = run;
    return run;
  }

  function detectFresh() {
    return (inflight || Promise.resolve()).then(function () { return detect(); });
  }

  function runPathRequest(op, targetPath) {
    if (cliState.active && cliState.action !== 'check') {
      return Promise.resolve({ ok: false, error: 'busy' });
    }
    var method = PATH_METHODS[op];
    pathPending += 1;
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
        pathPending -= 1;
        if (!response || response.ok !== true || !response.result || typeof response.result !== 'object') {
          return {
            ok: false,
            error: 'worker-failed',
            detail: shortString(response && (response.message || response.errorCode), 300),
          };
        }
        var raw = response.result;
        if (raw.ok === true) {
          pathGeneration += 1;
          inflight = null;
          if (!cliState.active) {
            cliState = {};
            cliProgress = null;
            announceCliState();
          }
          return { ok: true, path: shortString(raw.path, 1024), version: shortString(raw.version, 64) };
        }
        return {
          ok: false,
          error: PATH_ERRORS.indexOf(raw.error) !== -1 ? raw.error : 'store-failed',
          detail: shortString(raw.detail, 300),
        };
      }, function (error) {
        pathPending -= 1;
        throw error;
      });
  }

  if (channel) {
    channel.onmessage = function (event) {
      var data = event && event.data;
      if (handleCliMaintenance(data)) return;
      if (!data || typeof data !== 'object' || typeof data.reqId !== 'string') return;

      if (data.type === 'detect-request') {
        channel.postMessage({ type: 'detect-ack', reqId: data.reqId });
        if (!remember(data.reqId)) return;
        detectFresh().then(function (snap) {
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
            return detectFresh().then(function (snap) {
              channel.postMessage({ type: 'path-result', reqId: data.reqId, result: result, snapshot: snap });
            });
          }
          channel.postMessage({ type: 'path-result', reqId: data.reqId, result: result });
        });
      }
    };
  }

  cindy.onHostMessage(function (message) {
    if (handleCliProgress(message)) return;
    if (message && message.type === 'harnesses-refresh-requested') {
      detect();
      return;
    }
    if (!message || message.type !== 'host-context-changed' || !message.context) return;
    var next = pickLocale(message.context);
    if (channel) channel.postMessage({ type: 'locale-changed' });
    if (next === locale) return;
    locale = next;
    if (lastResult && !lastResult.available) {
      publish(lastResult).then(function (published) { lastPublish = published; });
    }
  });

  refreshLocale().then(detect).then(function (snap) {
    if (snap && snap.result) maybeAutoInstall(snap.result);
  });
})();

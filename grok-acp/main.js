/*
 * Grok Harness - logic page (browser sandbox, launch: resident).
 *
 * Detects the locally installed official Grok CLI via worker.js and publishes its
 * availability with `PUT /harnesses` so Cindy's model picker can pair Grok Harness
 * with any compatible Cindy model provider (xAI/SuperGrok OAuth or OpenAI Responses
 * providers) via Cindy's single-session host model proxy.
 *
 * Settings page protocol (BroadcastChannel 'grok-acp'):
 *   page -> { type: 'detect-request', reqId }
 *   main -> { type: 'detect-ack', reqId }
 *   main -> { type: 'detect-result', reqId, snapshot }
 *   main -> { type: 'locale-changed' }
 *   page -> { type: 'path-request', reqId, op: 'set' | 'clear', path? }
 *   main -> { type: 'path-ack', reqId }
 *   main -> { type: 'path-result', reqId, result, snapshot? }
 */
(function () {
  'use strict';

  var CHANNEL_NAME = 'grok-acp';
  var HARNESS_ID = 'grok';
  var DETECT_TIMEOUT_MS = 30000;
  var MAX_REMEMBERED_REQUESTS = 32;
  var LOCALES = ['zh-CN', 'en', 'ja', 'ko'];
  var SOURCES = ['chosen', 'auto'];
  var PATH_METHODS = { set: 'setGrokPath', clear: 'clearGrokPath' };
  var PATH_ERRORS = ['invalid-path', 'not-found', 'not-grok', 'not-executable', 'not-runnable', 'store-failed'];
  var GROK_MODES = ['default', 'acceptEdits', 'auto', 'plan'];

  var locale = 'en';
  var lastResult = null;
  var lastPublish = null;
  var lastError = null;
  var lastCheckedAt = 0;
  var inflight = null;
  var seenRequests = [];
  var channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null;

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

  function detect() {
    if (inflight) return inflight;
    inflight = Promise.resolve()
      .then(function () {
        return cindy.node.request({ method: 'detect', params: { locale: locale }, timeoutMs: DETECT_TIMEOUT_MS });
      })
      .catch(function (error) {
        return { ok: false, message: String((error && error.message) || error) };
      })
      .then(function (response) {
        lastCheckedAt = Date.now();
        if (!response || response.ok !== true || !response.result || typeof response.result !== 'object') {
          lastError = shortString(response && (response.message || response.errorCode), 300) || 'detect failed';
          return snapshot();
        }
        lastError = null;
        lastResult = sanitizeResult(response.result);
        return publish(lastResult).then(function (published) {
          lastPublish = published;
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

  function detectFresh() {
    return (inflight || Promise.resolve()).then(function () { return detect(); });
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

  if (channel) {
    channel.onmessage = function (event) {
      var data = event && event.data;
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

  refreshLocale().then(detect);
})();

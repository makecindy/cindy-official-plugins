/*
 * cindy-opencode-acp - logic page (browser sandbox, launch: resident).
 *
 * Detects the local OpenCode CLI, probes models/efforts/modes via a fast zero-token
 * handshake, applies provider-grouped selection (defaulting to the first 5 models
 * per provider so all providers appear cleanly within Cindy's 200-model limit, while
 * supporting model-level checkboxes and per-group N presets), and publishes the
 * result with `PUT /harnesses`.
 */
(function () {
  'use strict';

  var CHANNEL_NAME = 'cindy-opencode-acp';
  var HARNESS_ID = 'opencode';
  var DETECT_TIMEOUT_MS = 20000;
  var MODELS_TIMEOUT_MS = 45000;
  var MODELS_MIN_INTERVAL_MS = 60000;
  var MAX_MODELS = 200;
  var DEFAULT_PER_PROVIDER_LIMIT = 5;
  var CACHE_SCHEMA_VERSION = 3;
  var MAX_KV_BYTES = 56 * 1024;
  var MAX_REMEMBERED_REQUESTS = 32;
  var EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  var VALID_MODES = ['default', 'acceptEdits', 'auto', 'plan'];
  var LOCALES = ['zh-CN', 'en', 'ja', 'ko'];
  var SOURCES = ['env', 'auto'];
  var USAGE_PROVIDER_KEYS = ['opencode-go', 'kimi-code', 'zhipu-glm', 'minimax', 'github-copilot'];

  var locale = 'en';
  var lastResult = null;
  var lastPublish = null;
  var lastError = null;
  var lastProbeError = null;
  var lastCheckedAt = 0;
  var inflight = null;
  var modelsInflight = null;
  var seenRequests = [];
  var channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null;

  var selectionMode = 'auto';
  var selectedProviders = [];
  var selectedModelIds = null;
  var perProviderLimit = DEFAULT_PER_PROVIDER_LIMIT;
  var cachedModels = null;
  var cachedProviders = null;
  var cachedModes = null;
  var cachedDefaultMode = null;
  var modelsListedAt = 0;
  var needsCacheUpgrade = false;
  var uiState = { expandedProviders: {}, searchCollapsedProviders: {}, searchQuery: '' };
  var uiSaveChain = Promise.resolve();
  var usageSettings = {
    enabled: true,
    providers: {
      'opencode-go': true,
      'kimi-code': true,
      'zhipu-glm': true,
      'minimax': true,
      'github-copilot': true,
    },
  };
  var lastUsageStatus = null;
  var usageStatusInflight = null;

  function shortString(value, max) {
    return typeof value === 'string' && value ? value.slice(0, max) : undefined;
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

  function clusterModelsByProvider(models) {
    if (!Array.isArray(models) || models.length === 0) return [];
    var byProvider = {};
    var order = [];
    for (var i = 0; i < models.length; i++) {
      var m = models[i];
      var pid = m.providerId || 'opencode';
      if (!byProvider[pid]) {
        byProvider[pid] = [];
        order.push(pid);
      }
      byProvider[pid].push(m);
    }
    var clustered = [];
    for (var j = 0; j < order.length; j++) {
      var list = byProvider[order[j]];
      list.sort(function (a, b) {
        var cmp = a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
        return cmp !== 0 ? cmp : a.id.localeCompare(b.id, 'en');
      });
      for (var k = 0; k < list.length; k++) clustered.push(list[k]);
    }
    return clustered;
  }

  function sanitizeCachedModels(raw) {
    if (!Array.isArray(raw)) return [];
    var out = [];
    var seen = {};
    for (var i = 0; i < raw.length; i++) {
      var item = raw[i] || {};
      var id = shortString(item.id, 256);
      var name = shortString(item.name, 200);
      if (!id || !name || seen[id]) continue;
      seen[id] = true;
      var slashIdx = id.indexOf('/');
      var providerId = shortString(item.providerId, 128) || (slashIdx > 0 ? id.slice(0, slashIdx) : 'opencode');
      var model = { id: id, name: name, providerId: providerId };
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
    return clusterModelsByProvider(out);
  }

  function sanitizeProviders(raw, models) {
    if (Array.isArray(raw) && raw.length) {
      var out = [];
      var seen = {};
      for (var i = 0; i < raw.length; i++) {
        var item = raw[i] || {};
        var id = shortString(item.id, 128);
        var name = shortString(item.name, 200) || id;
        var count = Number.isInteger(item.modelCount) && item.modelCount >= 0 ? item.modelCount : 0;
        if (!id || seen[id]) continue;
        seen[id] = true;
        out.push({ id: id, name: name, modelCount: count });
      }
      if (out.length) return out;
    }
    if (!Array.isArray(models)) return [];
    var map = {};
    var list = [];
    for (var j = 0; j < models.length; j++) {
      var m = models[j];
      var pid = m.providerId || 'opencode';
      if (!map[pid]) {
        map[pid] = { id: pid, name: m.group || pid, modelCount: 0 };
        list.push(map[pid]);
      }
      map[pid].modelCount += 1;
    }
    return list;
  }

  function sanitizeModes(rawModes, rawDefault) {
    var modes = Array.isArray(rawModes)
      ? rawModes.filter(function (m, idx, arr) { return VALID_MODES.indexOf(m) !== -1 && arr.indexOf(m) === idx; })
      : [];
    if (!modes.length) return { modes: null, defaultMode: null };
    var def = VALID_MODES.indexOf(rawDefault) !== -1 && modes.indexOf(rawDefault) !== -1 ? rawDefault : modes[0];
    return { modes: modes, defaultMode: def };
  }

  function sanitizeLimit(value) {
    if (value === null) return null;
    if (Number.isInteger(value) && value >= 1 && value <= MAX_MODELS) return value;
    return DEFAULT_PER_PROVIDER_LIMIT;
  }

  function sanitizeProviderFlagMap(raw) {
    var out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    var keys = Object.keys(raw);
    var count = 0;
    for (var i = 0; i < keys.length && count < 100; i++) {
      var key = shortString(keys[i], 128);
      if (key && raw[keys[i]] === true) {
        out[key] = true;
        count += 1;
      }
    }
    return out;
  }

  function sanitizeUiState(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { expandedProviders: {}, searchCollapsedProviders: {}, searchQuery: '' };
    }
    return {
      expandedProviders: sanitizeProviderFlagMap(raw.expandedProviders),
      searchCollapsedProviders: sanitizeProviderFlagMap(raw.searchCollapsedProviders),
      searchQuery: typeof raw.searchQuery === 'string' ? raw.searchQuery.slice(0, 200) : '',
    };
  }

  function sanitizeUsageSettings(raw) {
    var input = raw && typeof raw === 'object' ? raw : {};
    var rawProvs = input.providers && typeof input.providers === 'object' ? input.providers : {};
    var providers = {};
    for (var i = 0; i < USAGE_PROVIDER_KEYS.length; i++) {
      var key = USAGE_PROVIDER_KEYS[i];
      providers[key] = rawProvs[key] !== false;
    }
    return {
      enabled: input.enabled !== false,
      providers: providers,
    };
  }

  function sanitizeUsageStatus(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.statuses)) return null;
    var statuses = [];
    for (var i = 0; i < raw.statuses.length && statuses.length < 16; i++) {
      var row = raw.statuses[i];
      if (!row || typeof row !== 'object' || typeof row.id !== 'string') continue;
      var windows = [];
      if (Array.isArray(row.windows)) {
        for (var j = 0; j < row.windows.length && windows.length < 4; j++) {
          var w = row.windows[j];
          if (!w || typeof w !== 'object' || typeof w.label !== 'string' || typeof w.remainingPercent !== 'number') continue;
          var item = {
            label: w.label.slice(0, 120),
            remainingPercent: w.remainingPercent,
          };
          if (typeof w.resetsAt === 'number' && Number.isFinite(w.resetsAt)) item.resetsAt = w.resetsAt;
          if (typeof w.windowMinutes === 'number' && Number.isFinite(w.windowMinutes)) item.windowMinutes = w.windowMinutes;
          windows.push(item);
        }
      }
      var statusItem = {
        id: row.id.slice(0, 64),
        internal: Boolean(row.internal),
        status: typeof row.status === 'string' ? row.status.slice(0, 32) : 'network-error',
        windows: windows,
      };
      if (typeof row.httpStatus === 'number' && Number.isInteger(row.httpStatus)) statusItem.httpStatus = row.httpStatus;
      statuses.push(statusItem);
    }
    return {
      updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : Date.now(),
      statuses: statuses,
    };
  }

  function selectFirstNPerProvider(providers, allModels, limitPerGroup) {
    var provList = Array.isArray(providers) ? providers : [];
    var modelList = Array.isArray(allModels) ? allModels : [];
    if (!limitPerGroup) return modelList.slice();
    var counts = {};
    var picked = [];
    for (var i = 0; i < modelList.length; i++) {
      var m = modelList[i];
      var pid = m.providerId || 'opencode';
      var seenCount = counts[pid] || 0;
      if (seenCount < limitPerGroup) {
        counts[pid] = seenCount + 1;
        picked.push(m);
      }
    }
    // Preserve provider order check (provList already aligns with clustered modelList)
    void provList;
    return picked;
  }

  /**
   * Computes active providers & models under Cindy's 200-model cap.
   * In 'auto' mode: takes up to DEFAULT_PER_PROVIDER_LIMIT (5) models per provider
   * so all providers stay represented cleanly, capped at MAX_MODELS (200).
   * In 'manual' mode: respects explicit selectedModelIds when present, or falls back
   * to legacy selectedProviders for 0.1.0-0.1.2 manual configs.
   */
  function computeSelection(providers, allModels, mode, chosenProviders, chosenModelIds) {
    var provList = Array.isArray(providers) ? providers : [];
    var modelList = Array.isArray(allModels) ? allModels : [];
    var totalAll = modelList.length;

    var matched;
    var autoTruncated = false;

    if (mode === 'manual') {
      if (Array.isArray(chosenModelIds)) {
        var idSet = {};
        for (var i = 0; i < chosenModelIds.length; i++) {
          if (typeof chosenModelIds[i] === 'string' && chosenModelIds[i]) idSet[chosenModelIds[i]] = true;
        }
        matched = modelList.filter(function (m) { return Boolean(idSet[m.id]); });
      } else {
        var provSet = {};
        var pList = Array.isArray(chosenProviders) ? chosenProviders : [];
        for (var j = 0; j < pList.length; j++) {
          if (typeof pList[j] === 'string' && pList[j]) provSet[pList[j]] = true;
        }
        matched = modelList.filter(function (m) { return Boolean(provSet[m.providerId]); });
      }
    } else {
      matched = selectFirstNPerProvider(provList, modelList, DEFAULT_PER_PROVIDER_LIMIT);
      autoTruncated = matched.length < totalAll || matched.length > MAX_MODELS;
    }

    var effectiveSet = {};
    var selectedIds = [];
    for (var k = 0; k < matched.length; k++) {
      effectiveSet[matched[k].providerId] = true;
      selectedIds.push(matched[k].id);
    }

    var effectiveProviders = provList.filter(function (p) { return Boolean(effectiveSet[p.id]); }).map(function (p) { return p.id; });
    var omittedProviders = provList.filter(function (p) { return !effectiveSet[p.id]; });

    return {
      effectiveProviders: effectiveProviders,
      omittedProviders: omittedProviders,
      selectedModels: matched.slice(0, MAX_MODELS),
      selectedModelIds: selectedIds,
      rawSelectedCount: matched.length,
      totalModelCount: totalAll,
      overLimit: matched.length > MAX_MODELS,
      autoTruncated: autoTruncated,
    };
  }

  /** Strips internal fields like providerId before publishing to PUT /harnesses. */
  function toPublishedModels(models) {
    if (!Array.isArray(models)) return [];
    var out = [];
    var seen = {};
    for (var i = 0; i < models.length && out.length < MAX_MODELS; i++) {
      var item = models[i] || {};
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
    return clusterModelsByProvider(out);
  }

  function saveState() {
    var state = {
      cacheVersion: CACHE_SCHEMA_VERSION,
      selectionMode: selectionMode,
      selectedProviders: selectedProviders,
      selectedModelIds: Array.isArray(selectedModelIds) ? selectedModelIds : null,
      perProviderLimit: perProviderLimit,
      modelsListedAt: modelsListedAt,
      uiState: sanitizeUiState(uiState),
      usageSettings: sanitizeUsageSettings(usageSettings),
    };
    if (cachedProviders) state.cachedProviders = cachedProviders;
    if (cachedModes) state.cachedModes = cachedModes;
    if (cachedDefaultMode) state.cachedDefaultMode = cachedDefaultMode;
    if (cachedModels) state.cachedModels = cachedModels;

    var encoded = JSON.stringify(state);
    if (encoded.length > MAX_KV_BYTES && Array.isArray(cachedModels)) {
      state.cachedModels = cachedModels.map(function (m) {
        var compact = { id: m.id, name: m.name, providerId: m.providerId };
        if (m.group) compact.group = m.group;
        if (m.efforts) compact.efforts = m.efforts;
        if (m.defaultEffort) compact.defaultEffort = m.defaultEffort;
        return compact;
      });
      encoded = JSON.stringify(state);
    }
    if (encoded.length > MAX_KV_BYTES) {
      delete state.cachedModels;
    }
    return fetch('/kv', { method: 'PUT', body: JSON.stringify(state) }).catch(function () { /* best effort */ });
  }

  var stateLoaded = fetch('/kv')
    .then(function (response) { return response.ok ? response.json() : null; })
    .then(function (saved) {
      if (!saved || typeof saved !== 'object') return;
      if (saved.selectionMode === 'manual' || saved.selectionMode === 'auto') {
        selectionMode = saved.selectionMode;
      }
      if (Array.isArray(saved.selectedProviders)) {
        selectedProviders = saved.selectedProviders.filter(function (x) { return typeof x === 'string' && x; });
      }
      if (Array.isArray(saved.selectedModelIds)) {
        selectedModelIds = saved.selectedModelIds.filter(function (x) { return typeof x === 'string' && x; });
      }
      if (Object.prototype.hasOwnProperty.call(saved, 'perProviderLimit')) {
        perProviderLimit = sanitizeLimit(saved.perProviderLimit);
      } else if (selectionMode === 'manual') {
        perProviderLimit = null;
      }
      if (Array.isArray(saved.cachedModels)) {
        cachedModels = sanitizeCachedModels(saved.cachedModels);
      }
      if (cachedModels || Array.isArray(saved.cachedProviders)) {
        cachedProviders = sanitizeProviders(saved.cachedProviders, cachedModels);
      }
      var mInfo = sanitizeModes(saved.cachedModes, saved.cachedDefaultMode);
      cachedModes = mInfo.modes;
      cachedDefaultMode = mInfo.defaultMode;
      if (typeof saved.modelsListedAt === 'number') modelsListedAt = saved.modelsListedAt;
      if (saved.uiState && typeof saved.uiState === 'object') {
        uiState = sanitizeUiState(saved.uiState);
      }
      if (saved.usageSettings && typeof saved.usageSettings === 'object') {
        usageSettings = sanitizeUsageSettings(saved.usageSettings);
      }

      // Migrate legacy 0.1.2 manual provider-level selection to explicit selectedModelIds
      if (selectionMode === 'manual' && !Array.isArray(selectedModelIds) && Array.isArray(cachedModels) && cachedModels.length) {
        var legacySet = {};
        for (var i = 0; i < selectedProviders.length; i++) legacySet[selectedProviders[i]] = true;
        selectedModelIds = cachedModels
          .filter(function (m) { return Boolean(legacySet[m.providerId]); })
          .map(function (m) { return m.id; });
      }

      var missingPrefix = Array.isArray(cachedModels) && cachedModels.some(function (m) {
        return typeof m.name === 'string' && m.name.indexOf(' / ') === -1;
      });
      if (saved.cacheVersion !== CACHE_SCHEMA_VERSION || missingPrefix) {
        needsCacheUpgrade = true;
      }
    })
    .catch(function () { /* start with empty state */ });

  function harnessEntry(result) {
    var entry = { id: HARNESS_ID, available: result.available === true };
    if (entry.available && usageSettings.enabled) {
      entry.reportsUsage = true;
    }
    if (!entry.available) {
      entry.reason = result.reason === 'not-runnable' ? 'not-runnable' : 'not-installed';
      var messages = result.messages || {};
      var message = shortString(messages[locale], 200) || shortString(messages.en, 200) || shortString(result.message, 200);
      if (message) entry.message = message;
    }
    var version = shortString(result.version, 64);
    if (version) entry.version = version;
    if (entry.available) {
      if (cachedModes && cachedModes.length) {
        entry.modes = cachedModes;
        if (cachedDefaultMode) entry.defaultMode = cachedDefaultMode;
      }
      if (cachedModels && cachedModels.length) {
        var selection = computeSelection(cachedProviders, cachedModels, selectionMode, selectedProviders, selectedModelIds);
        var published = toPublishedModels(selection.selectedModels);
        if (published.length) entry.models = published;
      }
    }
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
    var selection = computeSelection(cachedProviders || [], cachedModels || [], selectionMode, selectedProviders, selectedModelIds);
    var compactModels = Array.isArray(cachedModels)
      ? cachedModels.map(function (m) {
        var item = { id: m.id, name: m.name, providerId: m.providerId };
        if (m.efforts && m.efforts.length) item.efforts = m.efforts;
        return item;
      })
      : [];
    return {
      ok: lastError === null && lastResult !== null,
      result: lastResult,
      publish: lastPublish,
      error: lastError,
      probeError: lastProbeError,
      probing: Boolean(modelsInflight),
      checkedAt: lastCheckedAt,
      modelsListedAt: modelsListedAt,
      selectionMode: selectionMode,
      perProviderLimit: selectionMode === 'auto' ? DEFAULT_PER_PROVIDER_LIMIT : perProviderLimit,
      defaultPerProviderLimit: DEFAULT_PER_PROVIDER_LIMIT,
      selectedProviders: selection.effectiveProviders,
      selectedModelIds: selection.selectedModelIds,
      providers: cachedProviders ? cachedProviders.slice() : [],
      models: compactModels,
      effectiveProviders: selection.effectiveProviders,
      omittedProviders: selection.omittedProviders,
      selectedModelCount: selection.rawSelectedCount,
      totalModelCount: selection.totalModelCount,
      limit: MAX_MODELS,
      overLimit: selection.overLimit,
      autoTruncated: selection.autoTruncated,
      uiState: sanitizeUiState(uiState),
      usageSettings: sanitizeUsageSettings(usageSettings),
      usageStatus: lastUsageStatus,
    };
  }

  function modelsByProviderForUsage() {
    var byPid = {};
    if (!Array.isArray(cachedModels) || cachedModels.length === 0) return byPid;
    var selection = computeSelection(cachedProviders || [], cachedModels, selectionMode, selectedProviders, selectedModelIds);
    var selectedSet = {};
    for (var s = 0; s < selection.selectedModelIds.length; s++) selectedSet[selection.selectedModelIds[s]] = true;
    var i;
    for (i = 0; i < cachedModels.length; i++) {
      var m1 = cachedModels[i];
      if (!selectedSet[m1.id]) continue;
      var pid1 = m1.providerId || 'opencode';
      if (!byPid[pid1]) byPid[pid1] = [];
      if (byPid[pid1].length < MAX_MODELS && byPid[pid1].indexOf(m1.id) === -1) byPid[pid1].push(m1.id);
    }
    for (i = 0; i < cachedModels.length; i++) {
      var m2 = cachedModels[i];
      var pid2 = m2.providerId || 'opencode';
      if (!byPid[pid2]) byPid[pid2] = [];
      if (byPid[pid2].length < MAX_MODELS && byPid[pid2].indexOf(m2.id) === -1) byPid[pid2].push(m2.id);
    }
    return byPid;
  }

  function syncUsageConfigToWorker() {
    if (!cindy || !cindy.node || typeof cindy.node.request !== 'function') return Promise.resolve(null);
    return Promise.resolve()
      .then(function () {
        return cindy.node.request({
          method: 'setUsageConfig',
          params: {
            settings: sanitizeUsageSettings(usageSettings),
            modelsByProvider: modelsByProviderForUsage(),
          },
          timeoutMs: 5000,
        });
      })
      .catch(function () { return null; });
  }

  function refreshUsageStatus(force) {
    if (!lastResult || !lastResult.available) return Promise.resolve(null);
    if (!force && usageStatusInflight) return usageStatusInflight;
    var job = Promise.resolve()
      .then(function () { return syncUsageConfigToWorker(); })
      .then(function () {
        return cindy.node.request({
          method: 'usageStatus',
          params: { refresh: Boolean(force) },
          timeoutMs: 12000,
        });
      })
      .then(function (response) {
        var result = response && response.ok === true ? response.result : null;
        var parsed = sanitizeUsageStatus(result);
        if (parsed) lastUsageStatus = parsed;
        return lastUsageStatus;
      })
      .catch(function () { return null; })
      .then(function (value) {
        if (usageStatusInflight === job) usageStatusInflight = null;
        return value;
      });
    usageStatusInflight = job;
    return job;
  }

  function broadcastModelsUpdated() {
    if (channel) channel.postMessage({ type: 'models-updated', snapshot: snapshot() });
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

  function refreshModels(mode) {
    if (!lastResult || !lastResult.available) return Promise.resolve(snapshot());
    if (modelsInflight) return modelsInflight;
    if (mode === 'if-missing' && cachedModels && cachedModels.length && !needsCacheUpgrade) return Promise.resolve(snapshot());
    if (mode === 'if-stale' && !needsCacheUpgrade && cachedModels && cachedModels.length && Date.now() - modelsListedAt < MODELS_MIN_INTERVAL_MS) {
      return Promise.resolve(snapshot());
    }

    var job = Promise.resolve()
      .then(function () {
        return cindy.node.request({ method: 'listModels', params: {}, timeoutMs: MODELS_TIMEOUT_MS });
      })
      .then(function (response) {
        var result = response && response.ok === true ? response.result : null;
        if (!result || result.supported !== true || result.error || !Array.isArray(result.models)) {
          // Keep previously published models on probe failure; never overwrite with [].
          lastProbeError = shortString(result && (result.detail || result.error), 300)
            || shortString(response && response.message, 300)
            || 'probe-failed';
          return snapshot();
        }
        var nextModels = sanitizeCachedModels(result.models);
        if (nextModels.length === 0) {
          lastProbeError = 'no-models-returned';
          return snapshot();
        }
        lastProbeError = null;
        needsCacheUpgrade = false;
        var nextProviders = sanitizeProviders(result.providers, nextModels);
        var mInfo = sanitizeModes(result.modes, result.defaultMode);
        cachedModels = nextModels;
        cachedProviders = nextProviders;
        if (mInfo.modes) {
          cachedModes = mInfo.modes;
          cachedDefaultMode = mInfo.defaultMode;
        }
        if (result.version && !lastResult.version) {
          lastResult.version = shortString(result.version, 64);
        }
        // Migrate legacy manual provider selection if fresh models arrive after upgrade
        if (selectionMode === 'manual' && !Array.isArray(selectedModelIds) && selectedProviders.length) {
          var legacySet = {};
          for (var i = 0; i < selectedProviders.length; i++) legacySet[selectedProviders[i]] = true;
          selectedModelIds = nextModels
            .filter(function (m) { return Boolean(legacySet[m.providerId]); })
            .map(function (m) { return m.id; });
        }
        modelsListedAt = Date.now();
        return syncUsageConfigToWorker()
          .then(function () { return saveState(); })
          .then(function () { return lastResult ? publish(lastResult) : null; })
          .then(function (published) {
            if (published) lastPublish = published;
            return snapshot();
          });
      })
      .catch(function (error) {
        lastProbeError = shortString((error && error.message) || String(error), 300) || 'probe-failed';
        return snapshot();
      })
      .then(function (snap) {
        modelsInflight = null;
        broadcastModelsUpdated();
        return snap;
      });

    modelsInflight = job;
    return job;
  }

  function remember(reqId) {
    if (seenRequests.indexOf(reqId) !== -1) return false;
    seenRequests.push(reqId);
    if (seenRequests.length > MAX_REMEMBERED_REQUESTS) seenRequests.shift();
    return true;
  }

  function handleSaveSelection(data) {
    if (data && data.uiState && typeof data.uiState === 'object') {
      uiState = sanitizeUiState(data.uiState);
    }
    var mode = data.selectionMode === 'manual' ? 'manual' : 'auto';
    if (mode === 'auto') {
      selectionMode = 'auto';
      selectedProviders = [];
      selectedModelIds = null;
      perProviderLimit = DEFAULT_PER_PROVIDER_LIMIT;
      return saveState()
        .then(function () { return lastResult ? publish(lastResult) : null; })
        .then(function (published) {
          if (published) lastPublish = published;
          return { ok: true, snapshot: snapshot() };
        });
    }

    var nextModelIds = Array.isArray(data.selectedModelIds)
      ? data.selectedModelIds.filter(function (id, idx, arr) { return typeof id === 'string' && id && arr.indexOf(id) === idx; })
      : null;
    var nextProviders = Array.isArray(data.selectedProviders)
      ? data.selectedProviders.filter(function (id, idx, arr) { return typeof id === 'string' && id && arr.indexOf(id) === idx; })
      : [];
    var nextLimit = Object.prototype.hasOwnProperty.call(data, 'perProviderLimit')
      ? sanitizeLimit(data.perProviderLimit)
      : null;

    var check = computeSelection(cachedProviders || [], cachedModels || [], 'manual', nextProviders, nextModelIds);
    if (check.rawSelectedCount > MAX_MODELS) {
      return Promise.resolve({
        ok: false,
        error: 'over-limit',
        count: check.rawSelectedCount,
        limit: MAX_MODELS,
      });
    }

    selectionMode = 'manual';
    selectedModelIds = check.selectedModelIds;
    selectedProviders = check.effectiveProviders;
    perProviderLimit = nextLimit;

    return syncUsageConfigToWorker()
      .then(function () { return saveState(); })
      .then(function () { return lastResult ? publish(lastResult) : null; })
      .then(function (published) {
        if (published) lastPublish = published;
        return { ok: true, snapshot: snapshot() };
      });
  }

  function handleSaveUsageSettings(data) {
    usageSettings = sanitizeUsageSettings(data && data.usageSettings);
    return syncUsageConfigToWorker()
      .then(function () { return saveState(); })
      .then(function () { return lastResult ? publish(lastResult) : null; })
      .then(function (published) {
        if (published) lastPublish = published;
        return { ok: true, snapshot: snapshot() };
      });
  }

  if (channel) {
    channel.onmessage = function (event) {
      var data = event && event.data;
      if (!data || typeof data !== 'object') return;
      if (typeof data.reqId !== 'string' || data.reqId.length > 64) return;

      if (data.type === 'detect-request') {
        channel.postMessage({ type: 'detect-ack', reqId: data.reqId });
        if (!remember(data.reqId)) return;
        stateLoaded
          .then(detect)
          .then(function (snap) {
            channel.postMessage({ type: 'detect-result', reqId: data.reqId, snapshot: snap });
            refreshModels(!needsCacheUpgrade && cachedModels && cachedModels.length ? 'if-stale' : 'force');
          });
        return;
      }

      if (data.type === 'refresh-request') {
        channel.postMessage({ type: 'refresh-ack', reqId: data.reqId });
        if (!remember(data.reqId)) return;
        stateLoaded
          .then(detectFresh)
          .then(function () { return refreshModels('force'); })
          .then(function (snap) {
            channel.postMessage({ type: 'refresh-result', reqId: data.reqId, snapshot: snap });
            channel.postMessage({ type: 'detect-result', reqId: data.reqId, snapshot: snap });
          });
        return;
      }

      if (data.type === 'ui-state-update') {
        if (!remember(data.reqId)) return;
        uiSaveChain = uiSaveChain
          .then(function () { return stateLoaded; })
          .then(function () {
            uiState = sanitizeUiState(data.uiState);
            return saveState();
          })
          .then(function () {
            channel.postMessage({ type: 'ui-state-ack', reqId: data.reqId });
          });
        return;
      }

      if (data.type === 'save-usage-settings-request') {
        channel.postMessage({ type: 'save-usage-settings-ack', reqId: data.reqId });
        if (!remember(data.reqId)) return;
        stateLoaded
          .then(function () { return handleSaveUsageSettings(data); })
          .then(function (outcome) {
            channel.postMessage({
              type: 'save-usage-settings-result',
              reqId: data.reqId,
              result: outcome,
              snapshot: outcome.snapshot || snapshot(),
            });
            broadcastModelsUpdated();
            refreshUsageStatus(true).then(function (st) {
              if (st) channel.postMessage({ type: 'usage-status-updated', usageStatus: st });
            });
          });
        return;
      }

      if (data.type === 'refresh-usage-request') {
        channel.postMessage({ type: 'refresh-usage-ack', reqId: data.reqId });
        if (!remember(data.reqId)) return;
        stateLoaded
          .then(function () { return refreshUsageStatus(true); })
          .then(function (st) {
            channel.postMessage({
              type: 'usage-status-result',
              reqId: data.reqId,
              ok: Boolean(st),
              usageStatus: st,
            });
          });
        return;
      }

      if (data.type === 'save-providers-request') {
        channel.postMessage({ type: 'save-providers-ack', reqId: data.reqId });
        if (!remember(data.reqId)) return;
        stateLoaded
          .then(function () { return handleSaveSelection(data); })
          .then(function (outcome) {
            channel.postMessage({
              type: 'save-providers-result',
              reqId: data.reqId,
              result: outcome,
              snapshot: outcome.snapshot || snapshot(),
            });
            if (outcome.ok) broadcastModelsUpdated();
          });
      }
    };
  }

  cindy.onHostMessage(function (message) {
    if (message && message.type === 'harnesses-refresh-requested') {
      stateLoaded.then(detect).then(function () { return refreshModels('if-stale'); });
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

  stateLoaded
    .then(refreshLocale)
    .then(syncUsageConfigToWorker)
    .then(detect)
    .then(function () { return refreshModels(needsCacheUpgrade ? 'force' : 'if-missing'); });
})();

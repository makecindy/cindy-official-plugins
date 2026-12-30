(function () {
  'use strict';

  var COPY = {
    zh: {
      title: 'Cindy 能力',
      desc: '分别为出图、改图、生成视频和图生视频选择模型，配置保存在 Art 插件内。',
      refresh: '刷新',
      imageGenerate: '出图',
      imageEdit: '改图',
      videoGenerate: '生成视频',
      videoEdit: '图生视频',
      notConfigured: '未配置模型',
      clearToAsk: '恢复未配置（每次询问）',
      unavailableBadge: '不可用',
      groupPersonal: '个人渠道',
      groupShared: '共享渠道',
      groupCindy: 'Cindy AI',
      searchPlaceholder: '搜索模型或来源…',
      railAll: '全',
      railAllTitle: '全部来源（{count}）',
      sourceCount: '{count} 个来源',
      modelCount: '{count} 个模型',
      noMatches: '没有匹配的模型',
      useImageGen: '同出图模型',
      useVideoGen: '同视频模型',
      backupLabel: '备用模型',
      backupNone: '无（不设备用）',
      noModels: '暂无可用模型',
      loading: '正在读取模型目录…',
      loadFailed: '模型配置加载失败，请点击刷新或重新打开设置页',
      saving: '正在保存…',
      saved: '已保存',
      saveFailed: '模型配置保存失败，请重试'
    },
    en: {
      title: 'Cindy abilities',
      desc: 'Choose a model for image generation, image editing, video generation and image-to-video. These settings are saved in the Art plugin.',
      refresh: 'Refresh',
      imageGenerate: 'Image generation',
      imageEdit: 'Image editing',
      videoGenerate: 'Video generation',
      videoEdit: 'Image to video',
      notConfigured: 'No model configured',
      clearToAsk: 'Reset to ask every time',
      unavailableBadge: 'Unavailable',
      groupPersonal: 'Personal',
      groupShared: 'Shared',
      groupCindy: 'Cindy AI',
      searchPlaceholder: 'Search models or sources…',
      railAll: 'All',
      railAllTitle: 'All sources ({count})',
      sourceCount: '{count} sources',
      modelCount: '{count} models',
      noMatches: 'No matching models',
      useImageGen: 'Use image model',
      useVideoGen: 'Use video model',
      backupLabel: 'Backup model',
      backupNone: 'None',
      noModels: 'No models available',
      loading: 'Loading model catalog…',
      loadFailed: 'Could not load model settings. Click Refresh or reopen this page.',
      saving: 'Saving…',
      saved: 'Saved',
      saveFailed: 'Could not save model settings. Try again.'
    },
    ja: {
      title: 'Cindy 機能',
      desc: '画像生成、画像編集、動画生成、画像から動画のモデルを個別に選択できます。設定は Art プラグイン内に保存されます。',
      refresh: '更新',
      imageGenerate: '画像生成',
      imageEdit: '画像編集',
      videoGenerate: '動画生成',
      videoEdit: '画像から動画',
      notConfigured: 'モデル未設定',
      clearToAsk: '未設定に戻す（毎回確認）',
      unavailableBadge: '利用不可',
      groupPersonal: '個人チャネル',
      groupShared: '共有チャネル',
      groupCindy: 'Cindy AI',
      searchPlaceholder: 'モデルや提供元を検索…',
      railAll: '全',
      railAllTitle: 'すべての提供元（{count}）',
      sourceCount: '{count} 件の提供元',
      modelCount: '{count} モデル',
      noMatches: '一致するモデルがありません',
      useImageGen: '画像生成と同じ',
      useVideoGen: '動画生成と同じ',
      backupLabel: '予備モデル',
      backupNone: 'なし',
      noModels: '利用可能なモデルがありません',
      loading: 'モデル一覧を読み込み中…',
      loadFailed: 'モデル設定を読み込めませんでした。更新を押すか設定ページを開き直してください。',
      saving: '保存中…',
      saved: '保存しました',
      saveFailed: 'モデル設定を保存できませんでした。再試行してください。'
    },
    ko: {
      title: 'Cindy 기능',
      desc: '이미지 생성, 이미지 편집, 동영상 생성, 이미지에서 동영상 생성에 사용할 모델을 각각 선택하세요. 설정은 Art 플러그인에 저장됩니다.',
      refresh: '새로고침',
      imageGenerate: '이미지 생성',
      imageEdit: '이미지 편집',
      videoGenerate: '동영상 생성',
      videoEdit: '이미지에서 동영상',
      notConfigured: '모델 미설정',
      clearToAsk: '미설정으로 초기화(매번 확인)',
      unavailableBadge: '사용 불가',
      groupPersonal: '개인 채널',
      groupShared: '공유 채널',
      groupCindy: 'Cindy AI',
      searchPlaceholder: '모델 또는 소스 검색…',
      railAll: '전체',
      railAllTitle: '모든 소스 ({count})',
      sourceCount: '{count}개 소스',
      modelCount: '{count}개 모델',
      noMatches: '일치하는 모델이 없습니다',
      useImageGen: '이미지 생성과 동일',
      useVideoGen: '동영상 생성과 동일',
      backupLabel: '예비 모델',
      backupNone: '없음',
      noModels: '사용 가능한 모델이 없습니다',
      loading: '모델 목록을 불러오는 중…',
      loadFailed: '모델 설정을 불러오지 못했습니다. 새로고침하거나 설정 페이지를 다시 열어 주세요.',
      saving: '저장 중…',
      saved: '저장됨',
      saveFailed: '모델 설정을 저장하지 못했습니다. 다시 시도해 주세요.'
    }
  };

  async function loadLocale() {
    var locale = 'en';
    var controller = new AbortController();
    var timeout = setTimeout(function () { controller.abort(); }, 2000);
    try {
      var response = await fetch('/app-context', { signal: controller.signal });
      if (!response.ok) throw new Error('app-context read failed');
      var result = await response.json();
      var requested = result && result.ok === true && result.context && result.context.locale;
      if (['zh-CN', 'en', 'ja', 'ko'].indexOf(requested) !== -1) locale = requested;
    } catch (error) {
      locale = 'en';
    } finally {
      clearTimeout(timeout);
    }
    copy = COPY[locale === 'zh-CN' ? 'zh' : locale];
    document.documentElement.lang = locale;
    document.getElementById('capability-card').setAttribute('aria-label', t('title'));
    document.getElementById('card-title').textContent = t('title');
    document.getElementById('card-desc').textContent = t('desc');
    var refreshButton = document.getElementById('refresh-btn');
    if (refreshButton) refreshButton.textContent = t('refresh');
  }

  var copy = COPY.en;
  function t(key, vars) {
    var value = copy[key] || COPY.en[key] || key;
    return vars ? value.replace(/\{(\w+)\}/g, function (_, name) { return String(vars[name] == null ? '' : vars[name]); }) : value;
  }

  var CAPABILITIES = [
    { key: 'image.generate', type: 'image', label: 'imageGenerate', input: ['text'], output: 'image' },
    { key: 'image.edit', type: 'image', label: 'imageEdit', input: ['text', 'image'], output: 'image' },
    { key: 'video.generate', type: 'video', label: 'videoGenerate', input: ['text'], output: 'video' },
    { key: 'video.edit', type: 'video', label: 'videoEdit', input: ['text', 'image'], output: 'video' }
  ];
  var SIBLING_SOURCE = {
    'image.edit': { key: 'image.generate', labelKey: 'useImageGen' },
    'video.edit': { key: 'video.generate', labelKey: 'useVideoGen' }
  };
  var MAX_FALLBACKS = 3;

  var providerMark = artSettingsIcons.providerMark;

  var root = document.getElementById('capabilities');
  var status = document.getElementById('status');
  var refreshBtn = document.getElementById('refresh-btn');
  var catalogs = { image: { models: [], defaultModelId: null }, video: { models: [], defaultModelId: null } };
  var state = {};
  var overrides = {};
  var lastSavedOverrides = {};
  var fallbacks = {};
  var lastSavedFallbacks = {};
  var pendingEdits = {};
  var writeQueue = Promise.resolve();
  var editRevision = 0;
  var loadRevision = 0;

  function setStatus(message, isError) {
    status.textContent = message || '';
    status.classList.toggle('is-error', Boolean(isError));
  }

  function readCatalog(path) {
    return fetch(path)
      .then(function (response) {
        if (!response.ok) throw new Error('request failed');
        return response.json();
      })
      .then(function (value) {
        if (!value || value.ok !== true || !Array.isArray(value.models)) throw new Error('catalog invalid');
        return value;
      });
  }

  async function readKvForWrite() {
    var response = await fetch('/kv');
    if (!response.ok) throw new Error('kv read failed');
    var value = await response.json();
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('kv state invalid');
    return value;
  }

  function normalizeOverride(value) {
    if (typeof value === 'string' && value.trim()) return { modelId: value.trim() };
    if (value && typeof value === 'object' && typeof value.modelId === 'string' && value.modelId.trim()) {
      return {
        modelId: value.modelId.trim(),
        ...(typeof value.providerId === 'string' && value.providerId.trim()
          ? { providerId: value.providerId.trim() }
          : {})
      };
    }
    return null;
  }

  function sameTuple(left, right) {
    if (!left || !right) return false;
    return left.modelId === right.modelId &&
      (left.providerId || 'xd') === (right.providerId || 'xd');
  }

  function legacyOverride(capability) {
    var id = state[capability.type + 'ModelId'];
    var providerId = state[capability.type + 'ModelProviderId'];
    return typeof id === 'string' && id.trim()
      ? { modelId: id.trim(), ...(typeof providerId === 'string' && providerId.trim() ? { providerId: providerId.trim() } : {}) }
      : null;
  }

  function configuredOverrideFromState(capability) {
    var map = state.modelOverrides && typeof state.modelOverrides === 'object' && !Array.isArray(state.modelOverrides)
      ? state.modelOverrides
      : null;
    if (map && Object.prototype.hasOwnProperty.call(map, capability.key)) {
      var normalized = normalizeOverride(map[capability.key]);
      if (normalized) return normalized;
    }
    return legacyOverride(capability);
  }

  function configuredFallbacksFromState(capability, primary) {
    var map = state.fallbackModels && typeof state.fallbackModels === 'object' && !Array.isArray(state.fallbackModels)
      ? state.fallbackModels
      : null;
    if (!map || !Object.prototype.hasOwnProperty.call(map, capability.key)) return [];
    var raw = map[capability.key];
    var entries = Array.isArray(raw) ? raw : [raw];
    var list = [];
    var seen = [];
    for (var i = 0; i < entries.length; i += 1) {
      var item = normalizeOverride(entries[i]);
      if (!item) continue;
      if (primary && sameTuple(item, primary)) continue;
      var key = (item.providerId || '') + '\0' + item.modelId;
      if (seen.indexOf(key) !== -1) continue;
      seen.push(key);
      list.push(item);
      if (list.length >= MAX_FALLBACKS) break;
    }
    return list;
  }

  function supportsCapability(model, capability) {
    var modalities = model && model.modalities;
    if (!modalities || !Array.isArray(modalities.input) || !Array.isArray(modalities.output)) return false;
    return capability.input.every(function (input) { return modalities.input.indexOf(input) !== -1; }) &&
      modalities.output.indexOf(capability.output) !== -1;
  }

  function availableModels(capability) {
    return catalogs[capability.type].models.filter(function (model) {
      return model && typeof model.id === 'string' && supportsCapability(model, capability);
    });
  }

  function defaultModel(capability, models) {
    var catalog = catalogs[capability.type];
    return models.find(function (model) {
      return model.id === catalog.defaultModelId &&
        (!catalog.defaultProviderId || model.providerId === catalog.defaultProviderId);
    }) || models[0] || null;
  }

  function isSharedModel(model) {
    if (!model || typeof model !== 'object') return false;
    if (model.shared === true || model.source === 'shared' || model.routing === 'shared') return true;
    return typeof model.providerId === 'string' && /^shared?:/i.test(model.providerId.trim());
  }

  function channelGroup(model) {
    if (model && model.providerId === 'xd') return 'cindy';
    return isSharedModel(model) ? 'shared' : 'personal';
  }

  function channelRank(model) {
    if (model && model.stale) return -1;
    var group = channelGroup(model);
    return group === 'personal' ? 0 : group === 'shared' ? 1 : 2;
  }

  function groupLabelKey(group) {
    if (group === 'shared') return 'groupShared';
    if (group === 'cindy') return 'groupCindy';
    return 'groupPersonal';
  }

  function escapeHtml(value) {
    return String(value || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  }

  function providerLabel(model) {
    return model.providerName && model.providerId
      ? model.providerName + ' / ' + model.providerId
      : model.providerName || model.providerId || '';
  }

  function sourceBadgeText(model) {
    if (!model) return '';
    if (model.providerId === 'xd') return model.providerName || 'Cindy AI';
    return model.providerName || model.providerId || '';
  }

  function railIconHtml(provider) {
    var mark = providerMark(provider);
    if (mark) return mark;
    var raw = (provider.providerName || provider.providerId || '?').trim();
    var letter = raw ? raw.charAt(0).toUpperCase() : '?';
    return '<span class="provider-monogram" aria-hidden="true">' + escapeHtml(letter) + '</span>';
  }

  function distinctSourceLabel(model, peers) {
    var base = sourceBadgeText(model);
    if (!base) return model.providerId || '';
    var sameBase = Array.isArray(peers) && peers.some(function (other) {
      return other && other.providerId !== model.providerId && sourceBadgeText(other) === base;
    });
    return sameBase && model.providerId ? base + ' / ' + model.providerId : base;
  }

  function modelLabel(model, models) {
    var label = model.name || model.id;
    var sameNamePeers = models.filter(function (other) {
      return (other.name || other.id) === label && other.providerId !== model.providerId;
    });
    return sameNamePeers.length > 0
      ? label + ' (' + distinctSourceLabel(model, sameNamePeers.concat([model])) + ')'
      : label;
  }

  function collectProviders(options) {
    var list = [];
    var byId = {};
    options.forEach(function (option) {
      if (option.stale) return;
      var pid = option.providerId || '';
      if (!Object.prototype.hasOwnProperty.call(byId, pid)) {
        byId[pid] = {
          providerId: pid,
          providerName: option.providerName,
          routing: option.routing,
          shared: option.shared,
          source: option.source,
          label: sourceBadgeText(option) || pid,
          fullLabel: providerLabel(option) || pid,
          count: 0,
          hasSelected: false
        };
        list.push(byId[pid]);
      }
      byId[pid].count += 1;
      if (option.selected) byId[pid].hasSelected = true;
    });
    list.forEach(function (provider) {
      provider.label = distinctSourceLabel(provider, list) || provider.providerId;
    });
    return list;
  }

  function searchHaystack(option) {
    return [
      option.baseName || option.label,
      option.modelId,
      option.providerName,
      option.providerId,
      sourceBadgeText(option)
    ].filter(Boolean).join(' ').toLowerCase();
  }

  function optionRow(option, selected, capability, className, labelOverride, flatLabel, providerPeers) {
    var btnClass = className || 'model-option';
    var displayLabel = labelOverride || option.label;
    var sourceText = option.stale || labelOverride
      ? ''
      : distinctSourceLabel(option, providerPeers);
    return '<button class="' + btnClass + '" type="button" role="option" aria-selected="' + Boolean(selected) + '"' +
      ' data-capability="' + capability.key + '"' +
      ' data-model-id="' + escapeHtml(option.modelId) + '"' +
      ' data-provider-id="' + escapeHtml(option.providerId) + '"' +
      ' data-search="' + escapeHtml(searchHaystack(option)) + '"' +
      ' title="' + escapeHtml(providerLabel(option)) + '"' +
      ' data-default="' + String(Boolean(option.isDefault)) + '">' +
      (option.stale ? '' : providerMark(option)) +
      '<span class="option-label">' + escapeHtml(displayLabel) + '</span>' +
      (flatLabel ? '<span class="option-flat-label">' + escapeHtml(flatLabel) + '</span>' : '') +
      (option.stale
        ? '<span class="stale-badge">' + escapeHtml(t('unavailableBadge')) + '</span>'
        : (sourceText ? '<span class="option-source">' + escapeHtml(sourceText) + '</span>' : '')) +
      (selected ? artSettingsIcons.icon('check', 'check') : '') +
      '</button>';
  }

  function aggregateEntries(options) {
    var entries = [];
    var byModelKey = {};
    options.forEach(function (option) {
      if (option.stale) {
        entries.push({ kind: 'stale', option: option });
        return;
      }
      var key = (option.baseName || option.modelId).trim().toLowerCase();
      if (!Object.prototype.hasOwnProperty.call(byModelKey, key)) {
        byModelKey[key] = {
          kind: 'model',
          key: key,
          name: option.baseName || option.modelId,
          group: channelGroup(option),
          options: []
        };
        entries.push(byModelKey[key]);
      }
      byModelKey[key].options.push(option);
    });
    return entries;
  }

  function renderAggregatedOptions(options, capability, className, isUnified, providers) {
    if (!isUnified) {
      return options.map(function (option) {
        return optionRow(option, option.selected, capability, className, null, null, providers);
      }).join('');
    }
    var entries = aggregateEntries(options);
    var html = [];
    var currentGroup = null;
    entries.forEach(function (entry) {
      if (entry.kind === 'stale') {
        html.push(optionRow(entry.option, entry.option.selected, capability, className, null, null, providers));
        return;
      }
      var group = entry.group;
      if (group !== currentGroup) {
        currentGroup = group;
        html.push(
          '<div class="model-group-label" role="presentation" data-group-label="' + group + '">' +
          escapeHtml(t(groupLabelKey(group))) + '</div>'
        );
      }
      if (entry.options.length === 1) {
        var single = entry.options[0];
        html.push(optionRow(single, single.selected, capability, className, null, null, providers));
        return;
      }
      var activeOpt = entry.options.find(function (item) { return item.selected; }) || null;
      var lead = activeOpt || entry.options[0];
      var expandedClass = activeOpt ? ' expanded has-selected' : '';
      var metaText = activeOpt
        ? distinctSourceLabel(activeOpt, entry.options)
        : t('sourceCount', { count: entry.options.length });
      var providerIds = entry.options.map(function (item) { return item.providerId || ''; }).join(',');
      html.push(
        '<div class="model-agg-card' + expandedClass + '"' +
        ' data-model-key="' + escapeHtml(entry.key) + '"' +
        ' data-providers="' + escapeHtml(providerIds) + '">' +
        '<button class="model-agg-head" type="button" aria-expanded="' + String(Boolean(activeOpt)) + '">' +
        providerMark(lead) +
        '<span class="agg-name">' + escapeHtml(entry.name) + '</span>' +
        '<span class="agg-meta">' + escapeHtml(metaText) + '</span>' +
        artSettingsIcons.icon('chevron-down', 'agg-chevron') +
        '</button>' +
        '<div class="model-sources-tray">' +
        entry.options.map(function (opt) {
          var subLabel = distinctSourceLabel(opt, entry.options) || opt.label;
          return optionRow(opt, opt.selected, capability, className, subLabel, entry.name, providers);
        }).join('') +
        '</div></div>'
      );
    });
    return html.join('');
  }

  function renderRailHtml(providers, totalCount) {
    var items = [
      '<button class="rail-item" type="button" data-rail="all" aria-pressed="true" title="' +
      escapeHtml(t('railAllTitle', { count: totalCount })) + '">' +
      '<span class="rail-all-glyph">' + escapeHtml(t('railAll')) + '</span>' +
      '</button>',
      '<div class="rail-sep" role="presentation"></div>'
    ];
    providers.forEach(function (provider) {
      var title = provider.fullLabel + ' (' + provider.count + ')';
      items.push(
        '<button class="rail-item" type="button" data-rail="' + escapeHtml(provider.providerId) + '"' +
        ' data-rail-label="' + escapeHtml(provider.label) + '"' +
        ' data-rail-count="' + provider.count + '"' +
        ' aria-pressed="false" title="' + escapeHtml(title) + '">' +
        railIconHtml(provider) +
        (provider.hasSelected ? '<span class="rail-dot" aria-hidden="true"></span>' : '') +
        '</button>'
      );
    });
    return '<div class="picker-rail" role="toolbar" aria-label="Sources">' + items.join('') + '</div>';
  }

  function buildSortedOptions(models, fallback, selected, stale) {
    var options = models.filter(function (model) {
      return !fallback || model.id !== fallback.id || model.providerId !== fallback.providerId;
    }).map(function (model) {
      return {
        modelId: model.id,
        baseName: model.name || model.id,
        providerId: model.providerId,
        providerName: model.providerName,
        routing: model.routing,
        shared: model.shared,
        source: model.source,
        label: modelLabel(model, models),
        isDefault: false,
        selected: Boolean(selected && selected.id === model.id && selected.providerId === model.providerId)
      };
    });
    if (fallback) options.unshift({
      modelId: fallback.id,
      baseName: fallback.name || fallback.id,
      providerId: fallback.providerId,
      providerName: fallback.providerName,
      routing: fallback.routing,
      shared: fallback.shared,
      source: fallback.source,
      label: modelLabel(fallback, models),
      isDefault: false,
      selected: Boolean(selected && selected.id === fallback.id && selected.providerId === fallback.providerId)
    });
    if (stale) options.push({
      modelId: stale.modelId,
      baseName: stale.modelId,
      providerId: stale.providerId || '',
      label: stale.modelId,
      stale: true,
      isDefault: false,
      selected: true
    });
    options.sort(function (left, right) {
      return channelRank(left) - channelRank(right);
    });
    return options;
  }

  function matchConfigured(configured, models) {
    if (!configured) return null;
    return models.find(function (model) {
      return model.id === configured.modelId &&
        model.providerId === (configured.providerId || 'xd');
    }) || (!configured.providerId
      ? models.find(function (model) { return model.id === configured.modelId; })
      : null) || null;
  }

  function findSiblingReuse(capability, models) {
    var info = SIBLING_SOURCE[capability.key];
    if (!info) return null;
    var sibling = overrides[info.key];
    if (!sibling) return null;
    var matched = matchConfigured(sibling, models);
    if (!matched) return null;
    return {
      labelKey: info.labelKey,
      modelId: matched.id,
      providerId: matched.providerId || ''
    };
  }

  function closeAllPopovers() {
    document.querySelectorAll('.model-popover.open').forEach(function (item) { item.classList.remove('open'); });
    document.querySelectorAll('[aria-expanded="true"]').forEach(function (item) {
      if (item.classList && (item.classList.contains('model-trigger') || item.classList.contains('backup-trigger'))) {
        item.setAttribute('aria-expanded', 'false');
      }
    });
  }

  function bindPopoverTrigger(trigger, popover) {
    if (popover && popover.addEventListener) {
      popover.addEventListener('click', function (event) {
        event.stopPropagation();
      });
    }
    trigger.addEventListener('click', function (event) {
      event.stopPropagation();
      var open = !popover.classList.contains('open');
      closeAllPopovers();
      popover.classList.toggle('open', open);
      trigger.setAttribute('aria-expanded', String(open));
      if (open) {
        if (typeof popover.__resetUnified === 'function') popover.__resetUnified();
        positionPopover(trigger, popover);
        var searchInput = popover.querySelector && popover.querySelector('.model-search-input');
        if (searchInput && typeof searchInput.focus === 'function') searchInput.focus();
      }
    });
  }

  function bindUnifiedControls(popover, optionClass) {
    if (!popover || !popover.querySelectorAll) return;
    var activeRail = 'all';
    var pickerBody = popover.querySelector ? popover.querySelector('.picker-body') : null;
    var listEl = popover.querySelector ? popover.querySelector('.model-list') : null;
    var searchInput = popover.querySelector ? popover.querySelector('.model-search-input') : null;
    var filterHeader = popover.querySelector ? popover.querySelector('.rail-filter-header') : null;
    var emptyNotice = popover.querySelector ? popover.querySelector('.picker-empty') : null;
    var railItems = popover.querySelectorAll('.rail-item');
    var aggCards = popover.querySelectorAll('.model-agg-card');
    var groupLabels = popover.querySelectorAll('.model-group-label');
    var allOptions = popover.querySelectorAll('.' + optionClass);

    function applyFilter() {
      var query = searchInput ? String(searchInput.value || '').trim().toLowerCase() : '';
      var isSingleProvider = activeRail !== 'all';
      var visibleCount = 0;

      if (pickerBody && pickerBody.classList) {
        pickerBody.classList.toggle('is-provider-filtered', isSingleProvider);
      }

      if (filterHeader) {
        if (isSingleProvider) {
          var activeBtn = Array.prototype.find.call(railItems, function (btn) {
            return btn.dataset && btn.dataset.rail === activeRail;
          });
          filterHeader.textContent = activeBtn
            ? (activeBtn.dataset.railLabel + ' · ' + t('modelCount', { count: activeBtn.dataset.railCount }))
            : activeRail;
          filterHeader.classList.add('visible');
        } else {
          filterHeader.classList.remove('visible');
        }
      }

      groupLabels.forEach(function (label) {
        if (label.classList) label.classList.toggle('is-hidden', isSingleProvider || Boolean(query));
      });

      var handledByCard = [];
      aggCards.forEach(function (card) {
        var cardOptions = card.querySelectorAll ? card.querySelectorAll('.' + optionClass) : [];
        var cardMatches = 0;
        cardOptions.forEach(function (opt) {
          handledByCard.push(opt);
          var providerMatch = !isSingleProvider || (opt.dataset && opt.dataset.providerId === activeRail);
          var queryMatch = !query || ((opt.dataset && opt.dataset.search) || '').indexOf(query) !== -1;
          var show = providerMatch && queryMatch;
          if (opt.classList) opt.classList.toggle('is-hidden', !show);
          if (show) cardMatches += 1;
        });
        if (card.classList) {
          card.classList.toggle('is-hidden', cardMatches === 0);
          card.classList.toggle('flat-provider', isSingleProvider);
          if (query && cardMatches > 0) {
            card.classList.add('expanded');
            var cardHead = card.querySelector ? card.querySelector('.model-agg-head') : null;
            if (cardHead && cardHead.setAttribute) cardHead.setAttribute('aria-expanded', 'true');
          }
        }
        visibleCount += cardMatches;
      });

      allOptions.forEach(function (opt) {
        if (handledByCard.indexOf(opt) !== -1) return;
        if (opt.dataset && opt.dataset.clear === 'true') {
          if (opt.classList) opt.classList.toggle('is-hidden', Boolean(query));
          if (!query) visibleCount += 1;
          return;
        }
        var providerMatch = !isSingleProvider || (opt.dataset && opt.dataset.providerId === activeRail);
        var queryMatch = !query || ((opt.dataset && opt.dataset.search) || '').indexOf(query) !== -1;
        var show = providerMatch && queryMatch;
        if (opt.classList) opt.classList.toggle('is-hidden', !show);
        if (show) visibleCount += 1;
      });

      if (emptyNotice && emptyNotice.classList) {
        emptyNotice.classList.toggle('visible', visibleCount === 0);
      }
    }

    popover.__resetUnified = function () {
      activeRail = 'all';
      if (searchInput) searchInput.value = '';
      railItems.forEach(function (btn) {
        btn.setAttribute('aria-pressed', String(btn.dataset && btn.dataset.rail === 'all'));
      });
      aggCards.forEach(function (card) {
        if (!card.classList) return;
        var keepOpen = card.classList.contains('has-selected');
        card.classList.toggle('expanded', keepOpen);
        var head = card.querySelector ? card.querySelector('.model-agg-head') : null;
        if (head && head.setAttribute) head.setAttribute('aria-expanded', String(keepOpen));
      });
      applyFilter();
      if (listEl) listEl.scrollTop = 0;
    };

    if (searchInput && searchInput.addEventListener) {
      searchInput.addEventListener('click', function (event) { event.stopPropagation(); });
      searchInput.addEventListener('input', applyFilter);
    }

    railItems.forEach(function (btn) {
      btn.addEventListener('click', function (event) {
        event.stopPropagation();
        activeRail = (btn.dataset && btn.dataset.rail) || 'all';
        railItems.forEach(function (other) {
          other.setAttribute('aria-pressed', String(other === btn));
        });
        applyFilter();
        if (listEl) listEl.scrollTop = 0;
      });
    });

    aggCards.forEach(function (card) {
      var head = card.querySelector ? card.querySelector('.model-agg-head') : null;
      if (!head || !head.addEventListener) return;
      head.addEventListener('click', function (event) {
        event.stopPropagation();
        var nextExpanded = !card.classList.contains('expanded');
        card.classList.toggle('expanded', nextExpanded);
        head.setAttribute('aria-expanded', String(nextExpanded));
      });
    });
  }

  function renderPopoverContent(options, capability, optionClass, extraTopHtml, footerHtml) {
    var providers = collectProviders(options);
    var nonStaleCount = options.filter(function (item) { return !item.stale; }).length;
    var isUnified = providers.length >= 2 || nonStaleCount >= 7;
    var listHtml =
      (isUnified ? '<div class="rail-filter-header" role="presentation"></div>' : '') +
      (extraTopHtml || '') +
      renderAggregatedOptions(options, capability, optionClass, isUnified, providers) +
      (isUnified ? '<div class="picker-empty">' + escapeHtml(t('noMatches')) + '</div>' : '');

    if (!isUnified) {
      return {
        isUnified: false,
        html:
          '<div class="model-list" role="listbox" aria-label="' + escapeHtml(t(capability.label)) + '">' +
          listHtml +
          '</div>' +
          (footerHtml || '')
      };
    }

    return {
      isUnified: true,
      html:
        '<div class="picker-search">' +
        '<input class="model-search-input" type="search" placeholder="' + escapeHtml(t('searchPlaceholder')) + '" aria-label="' + escapeHtml(t('searchPlaceholder')) + '" autocomplete="off">' +
        '</div>' +
        '<div class="picker-body">' +
        renderRailHtml(providers, nonStaleCount) +
        '<div class="picker-list-pane">' +
        '<div class="model-list" role="listbox" aria-label="' + escapeHtml(t(capability.label)) + '">' +
        listHtml +
        '</div>' +
        '</div></div>' +
        (footerHtml || '')
    };
  }

  function renderRow(capability) {
    var models = availableModels(capability);
    var fallback = defaultModel(capability, models);
    var configured = overrides[capability.key] || null;
    var selected = matchConfigured(configured, models);
    var stale = configured && !selected ? configured : null;
    var triggerLabel = selected
      ? modelLabel(selected, models)
      : stale
        ? stale.modelId
        : t('notConfigured');
    var options = buildSortedOptions(models, fallback, selected, stale);
    var providers = collectProviders(options);
    var showTriggerSource = Boolean(
      selected &&
      providers.length >= 2 &&
      triggerLabel === (selected.name || selected.id)
    );
    var siblingReuse = !configured ? findSiblingReuse(capability, models) : null;

    var primaryFooter = configured
      ? '<div class="model-popover-footer"><button class="model-clear-btn" type="button" data-capability="' + capability.key + '" data-default="true">' +
        escapeHtml(t('clearToAsk')) + '</button></div>'
      : '';
    var primaryPopover = renderPopoverContent(options, capability, 'model-option', '', primaryFooter);

    var backupCandidates = configured
      ? models.filter(function (model) {
          if (selected) {
            return !(model.id === selected.id && model.providerId === selected.providerId);
          }
          return !(model.id === configured.modelId &&
            model.providerId === (configured.providerId || 'xd'));
        })
      : [];
    var currentBackup = (fallbacks[capability.key] && fallbacks[capability.key][0]) || null;
    var selectedBackup = matchConfigured(currentBackup, backupCandidates);
    var staleBackup = currentBackup && !selectedBackup ? currentBackup : null;
    var showBackupRow = Boolean(configured && (backupCandidates.length > 0 || currentBackup));
    var backupHtml = '';
    if (showBackupRow) {
      var backupFallback = defaultModel(capability, backupCandidates);
      var backupOptions = buildSortedOptions(backupCandidates, backupFallback, selectedBackup, staleBackup);
      var backupTriggerLabel = selectedBackup
        ? modelLabel(selectedBackup, models)
        : staleBackup
          ? staleBackup.modelId
          : t('backupNone');
      var backupNoneOption =
        '<button class="backup-option" type="button" role="option" aria-selected="' + String(!currentBackup) + '" data-capability="' + capability.key + '" data-clear="true" data-model-id="" data-provider-id="">' +
        '<span class="option-label">' + escapeHtml(t('backupNone')) + '</span>' +
        (!currentBackup ? artSettingsIcons.icon('check', 'check') : '') +
        '</button>';
      var backupPopover = renderPopoverContent(backupOptions, capability, 'backup-option', backupNoneOption, '');
      backupHtml =
        '<div class="backup-row" data-capability="' + capability.key + '">' +
        '<span class="backup-label">' + escapeHtml(t('backupLabel')) + '</span>' +
        '<div class="backup-picker" data-capability="' + capability.key + '">' +
        '<button class="backup-trigger" type="button" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-label="' + escapeHtml(t('backupLabel')) + '" title="' + escapeHtml(providerLabel(selectedBackup || staleBackup || {})) + '">' +
        (staleBackup || !selectedBackup ? '' : providerMark(selectedBackup)) +
        '<span class="model-name">' + escapeHtml(backupTriggerLabel) + '</span>' +
        (staleBackup ? '<span class="stale-badge">' + escapeHtml(t('unavailableBadge')) + '</span>' : '') +
        artSettingsIcons.icon('chevron-down', 'chevron') +
        '</button>' +
        '<div class="model-popover backup-popover' + (backupPopover.isUnified ? ' is-unified' : '') + '">' +
        backupPopover.html +
        '</div></div></div>';
    }

    var row = document.createElement('div');
    row.className = 'cap-row';
    row.dataset.capability = capability.key;
    row.innerHTML =
      '<div class="cap-main">' +
      '<div class="cap-label-wrap">' +
      '<span class="cap-label">' + escapeHtml(t(capability.label)) + '</span>' +
      (siblingReuse
        ? '<button class="sync-sibling-btn" type="button" data-capability="' + capability.key + '"' +
          ' data-model-id="' + escapeHtml(siblingReuse.modelId) + '"' +
          ' data-provider-id="' + escapeHtml(siblingReuse.providerId) + '">' +
          escapeHtml(t(siblingReuse.labelKey)) + '</button>'
        : '') +
      '</div>' +
      (models.length === 0 && !stale
        ? '<span class="no-models">' + escapeHtml(t('noModels')) + '</span>'
        : '<div class="model-picker" data-capability="' + capability.key + '">' +
          '<button class="model-trigger" type="button" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-label="' + escapeHtml(t(capability.label)) + '" title="' + escapeHtml(providerLabel(selected || stale || {})) + '">' +
          (stale || !selected ? '' : providerMark(selected)) +
          '<span class="model-name">' + escapeHtml(triggerLabel) + '</span>' +
          (showTriggerSource ? '<span class="trigger-source">' + escapeHtml(distinctSourceLabel(selected, providers)) + '</span>' : '') +
          (stale ? '<span class="stale-badge">' + escapeHtml(t('unavailableBadge')) + '</span>' : '') +
          artSettingsIcons.icon('chevron-down', 'chevron') +
          '</button>' +
          '<div class="model-popover' + (primaryPopover.isUnified ? ' is-unified' : '') + '">' +
          primaryPopover.html +
          '</div></div>') +
      '</div>' +
      backupHtml;
    root.appendChild(row);

    var syncBtn = row.querySelector('.sync-sibling-btn');
    if (syncBtn) {
      syncBtn.addEventListener('click', function (event) {
        event.stopPropagation();
        overrides[capability.key] = {
          modelId: syncBtn.dataset.modelId,
          ...(syncBtn.dataset.providerId ? { providerId: syncBtn.dataset.providerId } : {})
        };
        persistPreferences(capability.key);
      });
    }

    var picker = row.querySelector('.model-picker');
    if (picker) {
      var trigger = picker.querySelector('.model-trigger');
      var popover = picker.querySelector('.model-popover');
      bindPopoverTrigger(trigger, popover);
      bindUnifiedControls(popover, 'model-option');
      popover.querySelectorAll('.model-option').forEach(function (option) {
        option.addEventListener('click', function (event) {
          event.stopPropagation();
          closeAllPopovers();
          if (option.dataset.default === 'true') {
            delete overrides[capability.key];
            delete fallbacks[capability.key];
          } else {
            var nextPrimary = {
              modelId: option.dataset.modelId,
              ...(option.dataset.providerId ? { providerId: option.dataset.providerId } : {})
            };
            overrides[capability.key] = nextPrimary;
            if (fallbacks[capability.key]) {
              var filtered = fallbacks[capability.key].filter(function (item) {
                return !sameTuple(item, nextPrimary);
              });
              if (filtered.length > 0) fallbacks[capability.key] = filtered;
              else delete fallbacks[capability.key];
            }
          }
          persistPreferences(capability.key);
        });
      });
      var clearBtn = popover.querySelector && popover.querySelector('.model-clear-btn');
      if (clearBtn) {
        clearBtn.addEventListener('click', function (event) {
          event.stopPropagation();
          closeAllPopovers();
          delete overrides[capability.key];
          delete fallbacks[capability.key];
          persistPreferences(capability.key);
        });
      }
    }

    var backupPicker = row.querySelector('.backup-picker');
    if (backupPicker) {
      var backupTrigger = backupPicker.querySelector('.backup-trigger');
      var backupPopoverEl = backupPicker.querySelector('.backup-popover');
      bindPopoverTrigger(backupTrigger, backupPopoverEl);
      bindUnifiedControls(backupPopoverEl, 'backup-option');
      backupPopoverEl.querySelectorAll('.backup-option').forEach(function (option) {
        option.addEventListener('click', function (event) {
          event.stopPropagation();
          closeAllPopovers();
          if (option.dataset.clear === 'true') {
            delete fallbacks[capability.key];
          } else {
            var chosen = {
              modelId: option.dataset.modelId,
              ...(option.dataset.providerId ? { providerId: option.dataset.providerId } : {})
            };
            var rest = (fallbacks[capability.key] || []).slice(1).filter(function (item) {
              return !sameTuple(item, chosen);
            });
            fallbacks[capability.key] = [chosen].concat(rest).slice(0, MAX_FALLBACKS);
          }
          persistPreferences(capability.key);
        });
      });
    }
  }

  function positionPopover(trigger, popover) {
    var bounds = trigger.getBoundingClientRect();
    var list = popover.querySelector('.model-list');
    var search = popover.querySelector('.picker-search');
    var footer = popover.querySelector('.model-popover-footer');
    var rail = popover.querySelector('.picker-rail');
    var chrome =
      (search && search !== list ? (search.offsetHeight || 42) : 0) +
      (footer && footer !== list ? (footer.offsetHeight || 42) : 0);
    var below = Math.max(0, window.innerHeight - bounds.bottom - 6);
    var above = Math.max(0, bounds.top - 6);
    var desired = Math.min(300, list.scrollHeight) + 10 + chrome;
    var placeAbove = desired > below && above > below;
    popover.dataset.side = placeAbove ? 'top' : 'bottom';
    popover.style.top = placeAbove ? 'auto' : '38px';
    popover.style.bottom = placeAbove ? '38px' : 'auto';
    var maxList = Math.max(0, Math.min(300, (placeAbove ? above : below) - 10 - chrome));
    list.style.maxHeight = maxList + 'px';
    if (rail && rail !== list && rail.style) rail.style.maxHeight = maxList + 'px';
  }

  function render() {
    root.textContent = '';
    CAPABILITIES.forEach(renderRow);
  }

  function legacyOverrideFromKv(kv, capability) {
    var id = kv[capability.type + 'ModelId'];
    var providerId = kv[capability.type + 'ModelProviderId'];
    return typeof id === 'string' && id.trim()
      ? { modelId: id.trim(), ...(typeof providerId === 'string' && providerId.trim() ? { providerId: providerId.trim() } : {}) }
      : null;
  }

  function snapshotSavedFromState() {
    var savedOverrides = {};
    var savedFallbacks = {};
    CAPABILITIES.forEach(function (capability) {
      var configured = configuredOverrideFromState(capability);
      if (configured) {
        savedOverrides[capability.key] = configured;
        var list = configuredFallbacksFromState(capability, configured);
        if (list.length > 0) savedFallbacks[capability.key] = list;
      }
    });
    return { overrides: savedOverrides, fallbacks: savedFallbacks };
  }

  function persistPreferences(changedKey) {
    var revision = ++editRevision;
    var keysToRecord = changedKey ? [changedKey] : CAPABILITIES.map(function (c) { return c.key; });
    keysToRecord.forEach(function (key) {
      var value = overrides[key];
      var fb = fallbacks[key];
      pendingEdits[key] = {
        override: value ? JSON.parse(JSON.stringify(value)) : null,
        fallback: value && Array.isArray(fb) && fb.length > 0
          ? JSON.parse(JSON.stringify(fb.slice(0, MAX_FALLBACKS)))
          : null
      };
    });
    var editsSnapshot = JSON.parse(JSON.stringify(pendingEdits));
    writeQueue = writeQueue.then(async function () {
      setStatus(t('saving'), false);
      var kv = await readKvForWrite();
      var mergedOverrides = kv.modelOverrides && typeof kv.modelOverrides === 'object' && !Array.isArray(kv.modelOverrides)
        ? JSON.parse(JSON.stringify(kv.modelOverrides))
        : {};
      CAPABILITIES.forEach(function (capability) {
        if (!Object.prototype.hasOwnProperty.call(mergedOverrides, capability.key)) {
          var legacy = legacyOverrideFromKv(kv, capability);
          if (legacy) mergedOverrides[capability.key] = legacy;
        }
      });
      var mergedFallbacks = kv.fallbackModels && typeof kv.fallbackModels === 'object' && !Array.isArray(kv.fallbackModels)
        ? JSON.parse(JSON.stringify(kv.fallbackModels))
        : {};
      Object.keys(editsSnapshot).forEach(function (key) {
        var edit = editsSnapshot[key];
        if (edit.override) mergedOverrides[key] = edit.override;
        else delete mergedOverrides[key];
        if (edit.override && Array.isArray(edit.fallback) && edit.fallback.length > 0) {
          mergedFallbacks[key] = edit.fallback;
        } else {
          delete mergedFallbacks[key];
        }
      });
      kv.modelOverrides = mergedOverrides;
      if (Object.keys(mergedFallbacks).length > 0) kv.fallbackModels = mergedFallbacks;
      else delete kv.fallbackModels;
      delete kv.imageModelId;
      delete kv.imageModelProviderId;
      delete kv.videoModelId;
      delete kv.videoModelProviderId;
      var response = await fetch('/kv', { method: 'PUT', body: JSON.stringify(kv) });
      if (!response.ok) throw new Error('kv write failed');
      state = kv;
      var synced = snapshotSavedFromState();
      lastSavedOverrides = JSON.parse(JSON.stringify(synced.overrides));
      lastSavedFallbacks = JSON.parse(JSON.stringify(synced.fallbacks));
      if (revision !== editRevision) return;
      pendingEdits = {};
      overrides = JSON.parse(JSON.stringify(synced.overrides));
      fallbacks = JSON.parse(JSON.stringify(synced.fallbacks));
      render();
      setStatus('', false);
    }).catch(function () {
      if (revision !== editRevision) return;
      pendingEdits = {};
      overrides = JSON.parse(JSON.stringify(lastSavedOverrides));
      fallbacks = JSON.parse(JSON.stringify(lastSavedFallbacks));
      render();
      setStatus(t('saveFailed'), true);
    });
  }

  function load() {
    var currentLoad = ++loadRevision;
    var startEditRevision = editRevision;
    if (refreshBtn) refreshBtn.disabled = true;
    setStatus(t('loading'), false);
    writeQueue.catch(function () {}).then(function () {
      return Promise.all([
        readKvForWrite(),
        readCatalog('/media-models?type=image'),
        readCatalog('/media-models?type=video')
      ]);
    }).then(function (values) {
      if (currentLoad !== loadRevision) return;
      catalogs.image = values[1];
      catalogs.video = values[2];
      if (editRevision === startEditRevision) {
        state = values[0] && typeof values[0] === 'object' && !Array.isArray(values[0]) ? values[0] : {};
        overrides = {};
        fallbacks = {};
        CAPABILITIES.forEach(function (capability) {
          var configured = configuredOverrideFromState(capability);
          if (configured) {
            overrides[capability.key] = configured;
            var list = configuredFallbacksFromState(capability, configured);
            if (list.length > 0) fallbacks[capability.key] = list;
          }
        });
        lastSavedOverrides = JSON.parse(JSON.stringify(overrides));
        lastSavedFallbacks = JSON.parse(JSON.stringify(fallbacks));
      }
      render();
      var noModels = CAPABILITIES.every(function (capability) { return availableModels(capability).length === 0; });
      setStatus(noModels ? t('noModels') : '', noModels);
    }).catch(function () {
      if (currentLoad !== loadRevision) return;
      setStatus(t('loadFailed'), true);
    }).finally(function () {
      if (currentLoad === loadRevision && refreshBtn) refreshBtn.disabled = false;
    });
  }

  document.getElementById('card-icon').innerHTML = artSettingsIcons.icon('sparkles');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', function (event) {
      event.stopPropagation();
      closeAllPopovers();
      load();
    });
  }
  document.addEventListener('click', function () {
    closeAllPopovers();
  });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') {
      var expandedTriggers = [];
      document.querySelectorAll('.model-trigger[aria-expanded="true"], .backup-trigger[aria-expanded="true"]').forEach(function (item) {
        expandedTriggers.push(item);
      });
      closeAllPopovers();
      expandedTriggers.forEach(function (item) {
        if (typeof item.focus === 'function') item.focus();
      });
    }
  });
  loadLocale().then(load);
})();

/**
 * GitLab 意识设置页脚本(CSP 禁内联,外挂加载)。
 * 多连接管理经 /connections 通道;跟进模型选择优先调用宿主统一模型选择器
 * window.cindyUI.pickModel，无本地桥接时经 BroadcastChannel('cindy-gitlab') 交由电子脑调用
 * cindy.pickModel。MR 全局默认设置、按项目单独配置及连接测试经 BroadcastChannel 串行执行。
 */
var MESSAGES = {
  'zh-CN': {
    instancesTitle: 'GitLab 实例',
    instancesBadge: '自建 / 多实例',
    hostPlaceholder: '实例地址，如 git.example.com 或 https://git.example.com',
    tokenPlaceholder: 'glpat-…（api scope 的 Personal Access Token）',
    eyeTitle: '显示或隐藏',
    add: '添加',
    noInstances: '尚未添加 GitLab 实例',
    glabAuto: '本机 glab 已登录 · 自动使用',
    tail: '尾号 {tail}',
    defaultBadge: '默认',
    setDefault: '设为默认',
    test: '测试',
    remove: '删除',
    globalSectionTitle: '所有任务（全局默认）',
    globalSectionHint: '对未单独设置的项目与 MR 生效。',
    followLabel: '发完自动跟进',
    followHint: '发布正式 MR 后，自动跟进 CI 和评审。',
    followPending: '已提交，等待其他 MR 操作完成后保存…',
    followModelLabel: '跟进模型',
    followModelHint: '后台自动跟进 MR 时使用的模型',
    followModelTask: '跟随当前任务',
    followModelClear: '恢复为「跟随当前任务」',
    followModelPickFailed: '没能打开模型选择：{detail}',
    effortMinimal: '最低',
    effortLow: '低',
    effortMedium: '中',
    effortHigh: '高',
    effortXhigh: '超高',
    effortMax: '最高',
    fastMode: '快速',
    ultrafastMode: '超快',
    autoRenameLabel: '发完自动改名',
    autoRenameHint: '任务标题改成 !编号 简短主题',
    autoArchiveLabel: '合并后自动归档',
    autoArchiveHint: '看过已合并卡片、离开任务后自动归档；有未提交改动时保留',
    repoSectionTitle: '按项目单独配置',
    repoSectionEmpty: '暂无单独配置的项目。可在任意 MR 卡片的设置中切到「本项目」单独调整。',
    repoCount: '{count} 个项目',
    repoResetAll: '恢复默认',
    repoResetField: '恢复继承全局',
    badgeRepoOverride: '本项目',
    badgeInheritedGlobal: '继承全局',
    stateOn: '开',
    stateOff: '关',
    loadFailed: '状态加载失败，请稍后重试',
    saveFailed: '保存失败，请重试',
  },
  en: {
    instancesTitle: 'GitLab instances',
    instancesBadge: 'Self-hosted / multi-instance',
    hostPlaceholder: 'Instance URL, e.g. git.example.com or https://git.example.com',
    tokenPlaceholder: 'glpat-… (Personal Access Token with api scope)',
    eyeTitle: 'Show or hide',
    add: 'Add',
    noInstances: 'No GitLab instances added yet',
    glabAuto: 'Local glab login · used automatically',
    tail: 'ending in {tail}',
    defaultBadge: 'Default',
    setDefault: 'Set default',
    test: 'Test',
    remove: 'Remove',
    globalSectionTitle: 'All tasks (global defaults)',
    globalSectionHint: 'Applies to all projects and MRs without overrides.',
    followLabel: 'Follow after opening an MR',
    followHint: 'Automatically follow CI and reviews for new non-draft MRs.',
    followPending: 'Submitted. It will be saved after another MR action finishes…',
    followModelLabel: 'Follow model',
    followModelHint: 'Model used for background MR follow-up rounds',
    followModelTask: 'Follow this task',
    followModelClear: 'Reset to "Follow this task"',
    followModelPickFailed: 'Could not open the model picker: {detail}',
    effortMinimal: 'Minimal',
    effortLow: 'Low',
    effortMedium: 'Medium',
    effortHigh: 'High',
    effortXhigh: 'Extra high',
    effortMax: 'Max',
    fastMode: 'Fast',
    ultrafastMode: 'Ultra fast',
    autoRenameLabel: 'Rename after opening',
    autoRenameHint: 'Retitle the task as !number short topic',
    autoArchiveLabel: 'Archive after merge',
    autoArchiveHint: 'Archive after viewing the merged card and moving on; kept while uncommitted',
    repoSectionTitle: 'Per-project overrides',
    repoSectionEmpty: 'No project overrides yet. Switch to "This project" in any MR card settings to customize one.',
    repoCount: '{count} projects',
    repoResetAll: 'Reset to default',
    repoResetField: 'Reset to global',
    badgeRepoOverride: 'Project',
    badgeInheritedGlobal: 'Global',
    stateOn: 'On',
    stateOff: 'Off',
    loadFailed: 'Could not load the status. Try again later.',
    saveFailed: 'Save failed. Try again.',
  },
  ja: {
    instancesTitle: 'GitLab インスタンス',
    instancesBadge: 'セルフホスト / 複数対応',
    hostPlaceholder: 'インスタンス URL（例: git.example.com）',
    tokenPlaceholder: 'glpat-…（api スコープのアクセストークン）',
    eyeTitle: '表示/非表示',
    add: '追加',
    noInstances: 'GitLab インスタンスはまだ追加されていません',
    glabAuto: 'ローカル glab ログイン・自動使用',
    tail: '末尾 {tail}',
    defaultBadge: '既定',
    setDefault: '既定にする',
    test: 'テスト',
    remove: '削除',
    globalSectionTitle: 'すべてのタスク（既定値）',
    globalSectionHint: '個別設定のないプロジェクトと MR に適用されます。',
    followLabel: 'MR 作成後に自動フォロー',
    followHint: 'ドラフト以外の MR 作成後、CI とレビューを自動フォローします。',
    followPending: '送信しました。ほかの MR 操作が終わると保存されます…',
    followModelLabel: 'フォローモデル',
    followModelHint: 'バックグラウンドフォローで使うモデル',
    followModelTask: 'タスクに合わせる',
    followModelClear: '「タスクに合わせる」に戻す',
    followModelPickFailed: 'モデルの選択を開けませんでした：{detail}',
    effortMinimal: '最小',
    effortLow: '低',
    effortMedium: '中',
    effortHigh: '高',
    effortXhigh: '超高',
    effortMax: '最高',
    fastMode: '高速',
    ultrafastMode: '超高速',
    autoRenameLabel: '作成後に自動で改名',
    autoRenameHint: 'タスク名を「!番号 短いテーマ」に変更します',
    autoArchiveLabel: 'マージ後に自動でアーカイブ',
    autoArchiveHint: 'マージ済みカードを見て離れたらアーカイブ（未コミット変更がある場合は保持）',
    repoSectionTitle: 'プロジェクト別の個別設定',
    repoSectionEmpty: '個別設定のあるプロジェクトはまだありません。MR カードの設定で「このプロジェクト」に切り替えて設定できます。',
    repoCount: '{count} 件',
    repoResetAll: '既定値に戻す',
    repoResetField: '全体設定に戻す',
    badgeRepoOverride: '個別',
    badgeInheritedGlobal: '全体継承',
    stateOn: 'オン',
    stateOff: 'オフ',
    loadFailed: '状態を読み込めませんでした。しばらくしてから再試行してください',
    saveFailed: '保存に失敗しました。再試行してください',
  },
  ko: {
    instancesTitle: 'GitLab 인스턴스',
    instancesBadge: '자체 호스팅 / 다중 인스턴스',
    hostPlaceholder: '인스턴스 URL(예: git.example.com)',
    tokenPlaceholder: 'glpat-…(api 범위의 Personal Access Token)',
    eyeTitle: '표시 또는 숨기기',
    add: '추가',
    noInstances: '아직 추가된 GitLab 인스턴스가 없습니다',
    glabAuto: '로컬 glab 로그인 · 자동 사용',
    tail: '끝자리 {tail}',
    defaultBadge: '기본',
    setDefault: '기본으로 설정',
    test: '테스트',
    remove: '삭제',
    globalSectionTitle: '모든 작업(전역 기본값)',
    globalSectionHint: '개별 설정이 없는 프로젝트와 MR에 적용됩니다.',
    followLabel: 'MR 생성 후 자동 팔로우',
    followHint: '초안이 아닌 MR 게시 후 CI와 리뷰를 자동으로 추적합니다.',
    followPending: '제출했습니다. 다른 MR 작업이 끝나면 저장됩니다…',
    followModelLabel: '팔로우 모델',
    followModelHint: '백그라운드 MR 팔로우에 사용할 모델',
    followModelTask: '현재 작업 따르기',
    followModelClear: "'현재 작업 따르기'로 복원",
    followModelPickFailed: '모델 선택을 열지 못했습니다: {detail}',
    effortMinimal: '최소',
    effortLow: '낮음',
    effortMedium: '중간',
    effortHigh: '높음',
    effortXhigh: '매우 높음',
    effortMax: '최대',
    fastMode: '빠름',
    ultrafastMode: '초고속',
    autoRenameLabel: '만든 뒤 자동으로 이름 변경',
    autoRenameHint: '작업 제목을 !번호 짧은 주제로 바꿉니다',
    autoArchiveLabel: '병합 후 자동 보관',
    autoArchiveHint: '병합된 카드를 보고 떠나면 자동 보관(미커밋 변경이 있으면 유지)',
    repoSectionTitle: '프로젝트별 개별 설정',
    repoSectionEmpty: '개별 설정된 프로젝트가 아직 없습니다. MR 카드 설정에서 "이 프로젝트"로 전환해 설정할 수 있습니다.',
    repoCount: '{count}개 프로젝트',
    repoResetAll: '기본값 복원',
    repoResetField: '전역 상속으로 복원',
    badgeRepoOverride: '프로젝트',
    badgeInheritedGlobal: '전역 상속',
    stateOn: '켜짐',
    stateOff: '꺼짐',
    loadFailed: '상태를 불러오지 못했습니다. 잠시 후 다시 시도하세요',
    saveFailed: '저장하지 못했습니다. 다시 시도하세요',
  },
};

(function () {
  'use strict';

  var KEY = 'gitlab_conn';
  var bc = new BroadcastChannel('cindy-gitlab');
  var hasOwn = Object.prototype.hasOwnProperty;
  var locale = 'en';
  var currentMrSettings = null;
  var mrSaving = false;
  var pickingModel = false;
  var openRepos = Object.create(null);

  function $(id) { return document.getElementById(id); }

  function t(key, vars) {
    var table = MESSAGES[locale] || MESSAGES.en;
    var template = hasOwn.call(table, key) ? table[key] : MESSAGES.en[key];
    if (!vars) return template;
    return template.replace(/\{(\w+)\}/g, function (match, name) {
      return hasOwn.call(vars, name) ? String(vars[name]) : match;
    });
  }

  async function loadLocale() {
    var next = 'en';
    var controller = new AbortController();
    var timeout = setTimeout(function () { controller.abort(); }, 2000);
    try {
      var response = await fetch('/app-context', { signal: controller.signal });
      if (!response.ok) throw new Error('app-context read failed');
      var result = await response.json();
      var requested = result && result.context && result.context.locale;
      if (typeof requested === 'string' && hasOwn.call(MESSAGES, requested)) next = requested;
    } catch (e) {
      next = 'en';
    } finally {
      clearTimeout(timeout);
    }
    locale = next;
  }

  function applyStaticCopy() {
    document.documentElement.lang = locale;
    var bindings = [
      ['data-i18n', function (el, text) { el.textContent = text; }],
      ['data-i18n-title', function (el, text) { el.setAttribute('title', text); }],
      ['data-i18n-placeholder', function (el, text) { el.setAttribute('placeholder', text); }],
    ];
    for (var b = 0; b < bindings.length; b++) {
      var nodes = document.querySelectorAll('[' + bindings[b][0] + ']');
      for (var n = 0; n < nodes.length; n++) {
        bindings[b][1](nodes[n], t(nodes[n].getAttribute(bindings[b][0])));
      }
    }
  }

  var statusTimer = null;
  function showStatus(text, sticky) {
    $('status').textContent = text;
    if (statusTimer) clearTimeout(statusTimer);
    if (!sticky) statusTimer = setTimeout(function () { $('status').textContent = ''; }, 4000);
  }

  var ADD_ERRORS = {
    INVALID_HOST: '实例地址无效——只填域名(如 git.example.com),不带 https://、端口与路径;仅支持 https 默认端口(443)',
    INVALID_TOKEN: 'token 为空或形态不对,请重新粘贴',
    TOKEN_TOO_LONG: 'token 过长,请确认粘贴内容',
    INVALID_LABEL: '备注名不合法(最长 64 字)',
    LIMIT: '连接数已达上限(最多 8 个实例),请先删除不用的',
    CONFIRM_DENIED: '已取消——未在系统弹窗中确认添加',
    VAULT_WRITE_FAILED: 'token 保存失败,请重试',
  };

  var currentConns = [];

  function renderList(conns, users) {
    var box = $('list');
    box.textContent = '';
    if (!conns.length) {
      var empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = t('noInstances');
      box.appendChild(empty);
      return;
    }
    conns.forEach(function (cn) {
      var row = document.createElement('div');
      row.className = 'account';

      var who = document.createElement('span');
      who.className = 'who';
      who.textContent = cn.host;
      var login = users && users[cn.id];
      if (login) {
        var user = document.createElement('span');
        user.className = 'user';
        user.textContent = ' @' + login;
        who.appendChild(user);
      }
      row.appendChild(who);

      var fromGlab = cn.source === 'glab-cli';
      var tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = fromGlab ? t('glabAuto') : (cn.tail ? t('tail', { tail: cn.tail }) : '');
      row.appendChild(tag);

      if (cn.isDefault) {
        var badge = document.createElement('span');
        badge.className = 'default-badge';
        badge.textContent = t('defaultBadge');
        row.appendChild(badge);
      } else if (!fromGlab) {
        var mkDefault = document.createElement('button');
        mkDefault.className = 'mini';
        mkDefault.type = 'button';
        mkDefault.textContent = t('setDefault');
        mkDefault.addEventListener('click', function () { void setDefault(cn.id); });
        row.appendChild(mkDefault);
      }

      var testBtn = document.createElement('button');
      testBtn.className = 'mini';
      testBtn.type = 'button';
      testBtn.textContent = t('test');
      testBtn.addEventListener('click', function () { void test(cn.id, testBtn); });
      row.appendChild(testBtn);

      if (!fromGlab) {
        var delBtn = document.createElement('button');
        delBtn.className = 'mini';
        delBtn.type = 'button';
        delBtn.textContent = t('remove');
        delBtn.addEventListener('click', function () { void remove(cn.id); });
        row.appendChild(delBtn);
      }

      box.appendChild(row);
    });
  }

  /* ── MR 全局默认设置与按项目单独配置 ──────────────────────────────── */

  function normalizeMrSettingsFromKv(kv) {
    var s = kv && kv.prCard && typeof kv.prCard === 'object' ? kv.prCard : {};
    var repoOverrides = {};
    if (s.repoOverrides && typeof s.repoOverrides === 'object') {
      var rk = Object.keys(s.repoOverrides);
      for (var i = 0; i < rk.length; i++) {
        if (s.repoOverrides[rk[i]] && typeof s.repoOverrides[rk[i]] === 'object' && Object.keys(s.repoOverrides[rk[i]]).length > 0) {
          repoOverrides[rk[i].toLowerCase()] = Object.assign({}, s.repoOverrides[rk[i]]);
        }
      }
    }
    return {
      autoRename: s.autoRename === true,
      autoFollow: s.autoFollow === true,
      autoArchive: s.autoArchive === true,
      followModel: s.followModel && s.followModel.route ? s.followModel : null,
      repoOverrides: repoOverrides,
    };
  }

  function getPageModelPicker() {
    if (typeof window === 'undefined' || !window) return null;
    var ui = window.cindyUI;
    return ui && typeof ui.pickModel === 'function' ? ui : null;
  }

  function supportsPageClearOption() {
    var ui = getPageModelPicker();
    return Boolean(ui && ui.supportsClearOption === true);
  }

  function splitModelLabel(label) {
    var raw = typeof label === 'string' ? label.trim() : '';
    var sep = raw.indexOf(' · ');
    if (sep > 0) {
      var primary = raw.slice(0, sep).trim();
      var secondary = raw.slice(sep + 3).trim();
      if (primary && secondary) return { primary: primary, secondary: secondary };
    }
    return { primary: raw, secondary: '' };
  }

  function routeExtras(route) {
    if (!route || typeof route !== 'object') return [];
    var effortMap = {
      minimal: t('effortMinimal'),
      low: t('effortLow'),
      medium: t('effortMedium'),
      high: t('effortHigh'),
      xhigh: t('effortXhigh'),
      max: t('effortMax'),
    };
    var effort = route.effort ? (effortMap[route.effort] || route.effort) : '';
    var parts = effort ? [effort] : [];
    if (route.fastMode === 'ultrafast') parts.push(t('ultrafastMode'));
    else if (route.fastMode === true) parts.push(t('fastMode'));
    return parts;
  }

  function renderModelTrigger(btn, model, hintEl, defaultHintText) {
    btn.textContent = '';
    var fullLabel = model && (model.label || (model.route && model.route.model)) ? (model.label || model.route.model) : '';
    var parts = fullLabel ? splitModelLabel(fullLabel) : null;
    var primary = parts && parts.primary ? parts.primary : t('followModelTask');
    var labelSpan = document.createElement('span');
    labelSpan.className = 'model-trigger-label';
    labelSpan.textContent = primary;
    btn.appendChild(labelSpan);
    if (model && model.route) {
      var extras = routeExtras(model.route);
      for (var i = 0; i < extras.length; i++) {
        var metaSpan = document.createElement('span');
        metaSpan.className = 'model-trigger-meta';
        metaSpan.textContent = extras[i];
        btn.appendChild(metaSpan);
      }
    }
    var chevron = document.createElement('span');
    chevron.className = 'model-trigger-chevron';
    if (typeof chevron.setAttribute === 'function') chevron.setAttribute('aria-hidden', 'true');
    btn.appendChild(chevron);
    btn.title = fullLabel || t('followModelTask');
    if (hintEl) {
      var subtitle = parts && parts.secondary ? parts.secondary : (defaultHintText || '');
      hintEl.textContent = subtitle;
      hintEl.hidden = !subtitle;
    }
  }

  function readAnchorRect(btn) {
    var r = btn && typeof btn.getBoundingClientRect === 'function' ? btn.getBoundingClientRect() : null;
    if (r && Number.isFinite(r.x) && Number.isFinite(r.y) && Number.isFinite(r.width) && Number.isFinite(r.height)) {
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    }
    return { x: 0, y: 0, width: 160, height: 30 };
  }

  async function pickFollowModel(triggerBtn, scope, repo, currentModel) {
    if (mrSaving || pickingModel) return;
    var ui = getPageModelPicker();
    if (ui) {
      pickingModel = true;
      setGlobalMrDisabled(true);
      if (currentMrSettings) renderRepoOverrides(currentMrSettings);
      $('mr-status').textContent = '';
      var opts = { anchor: readAnchorRect(triggerBtn), allowRemote: true };
      if (currentModel && currentModel.route) opts.initial = currentModel.route;
      if (ui.supportsClearOption === true) {
        opts.clearOption = { label: t('followModelTask'), selected: !currentModel };
      }
      var result = null;
      try {
        result = await ui.pickModel(opts);
      } catch (err) {
        result = { ok: false, errorCode: 'UNAVAILABLE', message: String(err && err.message || err) };
      } finally {
        pickingModel = false;
      }
      if (result && result.ok === true) {
        var nextValue = result.cleared === true ? null : (result.route || null);
        if (result.cleared === true || result.route) {
          var upd = { op: 'set', scope: scope, key: 'followModel', value: nextValue };
          if (scope === 'repo' && repo) upd.repo = repo;
          void sendMrSettingsUpdate(upd);
          return;
        }
      }
      if (currentMrSettings) renderMrSettings(currentMrSettings);
      else setGlobalMrDisabled(mrSaving);
      if (result && result.ok === false && result.errorCode && result.errorCode !== 'CANCELLED') {
        $('mr-status').textContent = t('followModelPickFailed', { detail: result.message || result.errorCode });
      }
      return;
    }

    var payload = { type: 'pr-settings-pick-model', scope: scope };
    if (scope === 'repo' && repo) payload.repo = repo;
    if (currentModel && currentModel.route) payload.initial = currentModel.route;
    void sendMrChannelRequest(payload, 95000);
  }

  function setGlobalMrDisabled(disabled) {
    $('global-auto-follow').disabled = disabled;
    $('global-follow-model').disabled = disabled;
    $('global-follow-model-clear').disabled = disabled;
    $('global-auto-rename').disabled = disabled;
    $('global-auto-archive').disabled = disabled;
  }

  function renderGlobalMrSettings(s) {
    $('global-auto-follow').checked = s.autoFollow === true;
    renderModelTrigger($('global-follow-model'), s.followModel, $('global-follow-model-hint'), t('followModelHint'));
    $('global-follow-model-clear').hidden = !s.followModel;
    $('global-auto-rename').checked = s.autoRename === true;
    $('global-auto-archive').checked = s.autoArchive === true;
    setGlobalMrDisabled(mrSaving || pickingModel);
  }

  function repoOverrideSummary(repoOv) {
    var tags = [];
    if (hasOwn.call(repoOv, 'autoFollow')) {
      tags.push(t('followLabel') + ': ' + (repoOv.autoFollow ? t('stateOn') : t('stateOff')));
    }
    if (hasOwn.call(repoOv, 'followModel')) {
      tags.push(t('followModelLabel') + ': ' + (repoOv.followModel && repoOv.followModel.label ? repoOv.followModel.label : t('followModelTask')));
    }
    if (hasOwn.call(repoOv, 'autoRename')) {
      tags.push(t('autoRenameLabel') + ': ' + (repoOv.autoRename ? t('stateOn') : t('stateOff')));
    }
    if (hasOwn.call(repoOv, 'autoArchive')) {
      tags.push(t('autoArchiveLabel') + ': ' + (repoOv.autoArchive ? t('stateOn') : t('stateOff')));
    }
    return tags;
  }

  function makeRepoBadge(overridden) {
    var span = document.createElement('span');
    span.className = overridden ? 'override-pill' : 'inherited-tag';
    span.textContent = overridden ? t('badgeRepoOverride') : t('badgeInheritedGlobal');
    return span;
  }

  function makeRepoResetBtn(repo, key, overridden) {
    if (!overridden) {
      var sp = document.createElement('span');
      sp.className = 'reset-spacer';
      return sp;
    }
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'reset-icon';
    btn.textContent = '↺';
    btn.title = t('repoResetField');
    btn.disabled = mrSaving || pickingModel;
    btn.addEventListener('click', function () {
      void sendMrSettingsUpdate({ op: 'reset-repo-key', repo: repo, key: key });
    });
    return btn;
  }

  function makeRepoToggleRow(repo, key, labelKey, hintKey, checked, overridden) {
    var row = document.createElement('div');
    row.className = 'row';
    var text = document.createElement('div');
    text.className = 'row-text';
    var title = document.createElement('div');
    title.className = 'row-title';
    title.textContent = t(labelKey);
    var hint = document.createElement('div');
    hint.className = 'row-hint';
    hint.textContent = t(hintKey);
    text.appendChild(title);
    text.appendChild(hint);
    var ctrl = document.createElement('div');
    ctrl.className = 'row-ctrl';
    ctrl.appendChild(makeRepoBadge(overridden));
    var input = document.createElement('input');
    input.type = 'checkbox';
    if (typeof input.setAttribute === 'function') input.setAttribute('role', 'switch');
    input.checked = Boolean(checked);
    input.disabled = mrSaving || pickingModel;
    input.addEventListener('change', function () {
      void sendMrSettingsUpdate({ op: 'set', scope: 'repo', repo: repo, key: key, value: Boolean(input.checked) });
    });
    ctrl.appendChild(input);
    ctrl.appendChild(makeRepoResetBtn(repo, key, overridden));
    row.appendChild(text);
    row.appendChild(ctrl);
    return row;
  }

  function renderRepoOverrides(s) {
    var listEl = $('repo-overrides-list');
    var countEl = $('repo-overrides-count');
    listEl.textContent = '';
    var repos = Object.keys(s.repoOverrides || {}).sort();
    countEl.hidden = repos.length === 0;
    if (repos.length > 0) countEl.textContent = t('repoCount', { count: repos.length });
    if (repos.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'repo-empty';
      empty.textContent = t('repoSectionEmpty');
      listEl.appendChild(empty);
      return;
    }
    for (var i = 0; i < repos.length; i++) {
      (function (repo) {
        var repoOv = s.repoOverrides[repo] || {};
        var item = document.createElement('details');
        item.className = 'repo-item';
        item.open = Boolean(openRepos[repo]);
        item.addEventListener('toggle', function () {
          if (item.open) openRepos[repo] = true;
          else delete openRepos[repo];
        });

        var summary = document.createElement('summary');
        summary.className = 'repo-summary';
        var meta = document.createElement('div');
        meta.className = 'repo-meta';
        var name = document.createElement('div');
        name.className = 'repo-name';
        name.textContent = repo;
        meta.appendChild(name);
        var tagsWrap = document.createElement('div');
        tagsWrap.className = 'repo-tags';
        var tags = repoOverrideSummary(repoOv);
        for (var k = 0; k < tags.length; k++) {
          var tag = document.createElement('span');
          tag.className = 'repo-tag';
          tag.textContent = tags[k];
          tagsWrap.appendChild(tag);
        }
        meta.appendChild(tagsWrap);
        summary.appendChild(meta);

        var resetAll = document.createElement('button');
        resetAll.type = 'button';
        resetAll.className = 'repo-reset-btn';
        resetAll.textContent = t('repoResetAll');
        resetAll.disabled = mrSaving || pickingModel;
        resetAll.addEventListener('click', function (ev) {
          if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
          if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
          void sendMrSettingsUpdate({ op: 'reset-repo', repo: repo });
        });
        summary.appendChild(resetAll);
        item.appendChild(summary);

        var body = document.createElement('div');
        body.className = 'repo-body';

        var hasFollowOv = hasOwn.call(repoOv, 'autoFollow');
        var followVal = hasFollowOv ? Boolean(repoOv.autoFollow) : s.autoFollow;
        body.appendChild(makeRepoToggleRow(repo, 'autoFollow', 'followLabel', 'followHint', followVal, hasFollowOv));

        var sub = document.createElement('div');
        sub.className = 'sub-group';
        var hasModelOv = hasOwn.call(repoOv, 'followModel');
        var modelVal = hasModelOv ? (repoOv.followModel || null) : s.followModel;
        var modelRow = document.createElement('div');
        modelRow.className = 'row';
        var modelText = document.createElement('div');
        modelText.className = 'row-text';
        var modelTitle = document.createElement('div');
        modelTitle.className = 'row-title';
        modelTitle.textContent = t('followModelLabel');
        var modelHint = document.createElement('div');
        modelHint.className = 'row-hint';
        modelText.appendChild(modelTitle);
        modelText.appendChild(modelHint);
        var modelCtrl = document.createElement('div');
        modelCtrl.className = 'row-ctrl';
        modelCtrl.appendChild(makeRepoBadge(hasModelOv));
        var modelBtn = document.createElement('button');
        modelBtn.type = 'button';
        modelBtn.className = 'model-trigger';
        renderModelTrigger(modelBtn, modelVal, modelHint, '');
        modelBtn.disabled = mrSaving || pickingModel;
        modelBtn.addEventListener('click', function () {
          void pickFollowModel(modelBtn, 'repo', repo, modelVal);
        });
        modelCtrl.appendChild(modelBtn);
        if (!supportsPageClearOption() && modelVal) {
          var clearBtn = document.createElement('button');
          clearBtn.type = 'button';
          clearBtn.className = 'model-clear-btn';
          clearBtn.textContent = t('followModelTask');
          clearBtn.title = t('followModelClear');
          clearBtn.disabled = mrSaving || pickingModel;
          clearBtn.addEventListener('click', function () {
            void sendMrSettingsUpdate({ op: 'set', scope: 'repo', repo: repo, key: 'followModel', value: null });
          });
          modelCtrl.appendChild(clearBtn);
        }
        modelCtrl.appendChild(makeRepoResetBtn(repo, 'followModel', hasModelOv));
        modelRow.appendChild(modelText);
        modelRow.appendChild(modelCtrl);
        sub.appendChild(modelRow);
        body.appendChild(sub);

        var hasRenameOv = hasOwn.call(repoOv, 'autoRename');
        var renameVal = hasRenameOv ? Boolean(repoOv.autoRename) : s.autoRename;
        body.appendChild(makeRepoToggleRow(repo, 'autoRename', 'autoRenameLabel', 'autoRenameHint', renameVal, hasRenameOv));

        var hasArchiveOv = hasOwn.call(repoOv, 'autoArchive');
        var archiveVal = hasArchiveOv ? Boolean(repoOv.autoArchive) : s.autoArchive;
        body.appendChild(makeRepoToggleRow(repo, 'autoArchive', 'autoArchiveLabel', 'autoArchiveHint', archiveVal, hasArchiveOv));

        item.appendChild(body);
        listEl.appendChild(item);
      })(repos[i]);
    }
  }

  function renderMrSettings(s) {
    currentMrSettings = s;
    renderGlobalMrSettings(s);
    renderRepoOverrides(s);
  }

  async function loadMrSettings() {
    setGlobalMrDisabled(true);
    try {
      var res = await fetch('/kv');
      if (!res.ok) throw new Error();
      var kv = await res.json();
      renderMrSettings(normalizeMrSettingsFromKv(kv));
    } catch (e) {
      $('mr-status').textContent = t('loadFailed');
    }
  }

  async function sendMrChannelRequest(payload, timeoutMs) {
    mrSaving = true;
    setGlobalMrDisabled(true);
    if (currentMrSettings) renderRepoOverrides(currentMrSettings);
    $('mr-status').textContent = '';
    var reqId = crypto.randomUUID();
    var sent = false;
    var ping = function () { bc.postMessage({ type: 'pr-settings-ping', reqId: reqId }); };
    var timer;
    var timeout;
    function finish(ok, msg) {
      clearInterval(timer);
      clearTimeout(timeout);
      bc.removeEventListener('message', onReply);
      mrSaving = false;
      $('mr-status').textContent = ok ? '' : ((msg && msg.message) || t('saveFailed'));
      if (ok && msg && msg.cancelled) {
        if (currentMrSettings) renderMrSettings(currentMrSettings);
        else void loadMrSettings();
      } else if (ok && msg && msg.settings) {
        renderMrSettings(normalizeMrSettingsFromKv({ prCard: msg.settings }));
      } else {
        void loadMrSettings();
      }
    }
    function onReply(event) {
      var msg = event.data;
      if (!msg || msg.reqId !== reqId) return;
      if (msg.type === 'pr-settings-ready' && !sent) {
        sent = true;
        clearInterval(timer);
        bc.postMessage(Object.assign({ reqId: reqId }, payload));
      } else if (msg.type === 'pr-settings-updated') {
        finish(msg.ok === true, msg);
      }
    }
    bc.addEventListener('message', onReply);
    timer = setInterval(ping, 400);
    timeout = setTimeout(function () {
      if (!sent) { finish(false); return; }
      clearInterval(timer);
      $('mr-status').textContent = t('followPending');
    }, timeoutMs || 15000);
    ping();
    void fetch('/wake').catch(function () {});
  }

  async function sendMrSettingsUpdate(update) {
    return sendMrChannelRequest(Object.assign({ type: 'pr-settings-update' }, update), 15000);
  }

  async function load() {
    try {
      var conns = [];
      var list = await (await fetch('/connections')).json();
      if (Array.isArray(list)) {
        for (var i = 0; i < list.length; i++) {
          if (list[i] && list[i].key === KEY) {
            conns = Array.isArray(list[i].connections) ? list[i].connections : [];
            break;
          }
        }
      }
      currentConns = conns;
      var users = null;
      try {
        var kv = await (await fetch('/kv')).json();
        if (kv && typeof kv.connectedUsers === 'object') users = kv.connectedUsers;
        renderMrSettings(normalizeMrSettingsFromKv(kv));
      } catch (e) { /* kv 读失败只影响用户名与 MR 设置展示 */ }
      renderList(conns, users);
    } catch (e) {
      showStatus(t('loadFailed'));
    }
  }

  function normalizeHost(raw) {
    var host = String(raw || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();
    if (host.indexOf(':') >= 0) return null;
    return host;
  }

  function findByHost(host) {
    for (var i = 0; i < currentConns.length; i++) {
      if (currentConns[i].host === host && currentConns[i].source !== 'glab-cli') return currentConns[i];
    }
    return null;
  }

  function syncEye() {
    var input = $('token');
    var eye = $('eye');
    var empty = input.value.length === 0;
    eye.classList.toggle('hidden', empty);
    if (empty) {
      input.type = 'password';
      eye.classList.remove('revealed');
    }
  }

  async function add() {
    var host = normalizeHost($('host').value);
    var token = $('token').value.trim();
    if (host === null) { showStatus('暂不支持带端口的实例——出网通道仅支持 https 默认端口(443)', true); return; }
    if (!host) { showStatus('请先填实例地址(如 git.example.com)'); return; }
    if (!token) { showStatus('请先粘贴 token'); return; }
    var replacing = findByHost(host);
    $('add').disabled = true;
    showStatus(replacing ? '该实例已存在,将更换其 token——请在系统弹窗中确认…' : '请在系统弹窗中确认添加…', true);
    try {
      var r = await fetch('/connections/' + KEY, { method: 'POST', body: JSON.stringify({ host: host, token: token }) });
      var d = null;
      try { d = await r.json(); } catch (e) {}
      if (d && d.ok === true) {
        $('host').value = '';
        $('token').value = '';
        syncEye();
        showStatus(replacing ? '已更换 ' + host + ' 的 token' : '已添加 ' + host);
        await load();
        var added = findByHost(host);
        if (added) void test(added.id, null);
        return;
      }
      var code = (d && (d.error || d.errorCode)) || '';
      showStatus(ADD_ERRORS[code] || ('添加失败(' + (code || r.status) + '),请重试'), true);
    } catch (e) {
      showStatus('添加失败,请重试', true);
    } finally {
      $('add').disabled = false;
    }
  }

  var testSeq = 0;
  async function test(connectionId, btn) {
    var reqId = 'test-' + Date.now() + '-' + (++testSeq);
    if (btn) btn.disabled = true;
    showStatus('正在连接 GitLab 验证…', true);
    try {
      await fetch('/wake');
    } catch (e) {}
    var settled = false;
    var timer = null;
    var deadline = setTimeout(function () {
      if (settled) return;
      settled = true;
      if (timer) clearInterval(timer);
      showStatus('测试超时——电子脑未响应,请稍后重试', true);
      if (btn) btn.disabled = false;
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
      if (btn) btn.disabled = false;
      if (m.ok) showStatus('');
      else showStatus(m.message || '连接失败', true);
      void load();
    });
    var send = function () { bc.postMessage({ type: 'test-connection', reqId: reqId, connectionId: connectionId }); };
    send();
    timer = setInterval(function () {
      if (settled) { clearInterval(timer); return; }
      send();
    }, 400);
  }

  async function remove(connectionId) {
    try {
      await fetch('/connections/' + KEY + '/' + encodeURIComponent(connectionId), { method: 'DELETE' });
      try {
        var kv = await (await fetch('/kv')).json();
        if (kv && typeof kv === 'object' && kv.connectedUsers && typeof kv.connectedUsers === 'object') {
          delete kv.connectedUsers[connectionId];
          await fetch('/kv', { method: 'PUT', body: JSON.stringify(kv) });
        }
      } catch (e) {}
      showStatus('已删除');
    } catch (e) {
      showStatus('删除失败,请重试');
    } finally {
      void load();
    }
  }

  async function setDefault(connectionId) {
    try {
      await fetch('/connections/' + KEY + '/default', {
        method: 'POST',
        body: JSON.stringify({ connectionId: connectionId }),
      });
    } catch (e) {
      showStatus('设默认失败,请重试');
    } finally {
      void load();
    }
  }

  $('global-auto-follow').addEventListener('change', function () {
    void sendMrSettingsUpdate({ op: 'set', scope: 'global', key: 'autoFollow', value: Boolean($('global-auto-follow').checked) });
  });
  $('global-follow-model').addEventListener('click', function () {
    void pickFollowModel($('global-follow-model'), 'global', '', currentMrSettings ? currentMrSettings.followModel : null);
  });
  $('global-follow-model-clear').addEventListener('click', function () {
    void sendMrSettingsUpdate({ op: 'set', scope: 'global', key: 'followModel', value: null });
  });
  $('global-auto-rename').addEventListener('change', function () {
    void sendMrSettingsUpdate({ op: 'set', scope: 'global', key: 'autoRename', value: Boolean($('global-auto-rename').checked) });
  });
  $('global-auto-archive').addEventListener('change', function () {
    void sendMrSettingsUpdate({ op: 'set', scope: 'global', key: 'autoArchive', value: Boolean($('global-auto-archive').checked) });
  });

  $('eye').addEventListener('click', function () {
    var input = $('token');
    var reveal = input.type === 'password';
    input.type = reveal ? 'text' : 'password';
    $('eye').classList.toggle('revealed', reveal);
  });
  $('token').addEventListener('input', syncEye);
  $('add').addEventListener('click', function () { void add(); });
  $('token').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { ev.preventDefault(); void add(); }
  });
  $('host').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { ev.preventDefault(); $('token').focus(); }
  });
  syncEye();
  void loadLocale().then(function () {
    applyStaticCopy();
    void load();
  });
})();

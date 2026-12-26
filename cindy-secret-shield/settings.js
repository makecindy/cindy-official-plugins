(function () {
  'use strict';

  var CHANNEL_NAME = 'cindy-secret-shield';
  var bc = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null;
  var Redactor = globalThis.SecretShieldRedactor;

  var I18N = {
    en: {
      enableTitle: 'Enable Secret Shield',
      enableDesc: 'Mask secrets before model requests leave your machine and restore placeholders locally during tool calls.',
      taskMenuHint: 'Active automatically on local tasks once enabled. Plaintext secrets stay in memory only and are never saved here.',
      builtinTitle: 'Built-in Detectors',
      secretsLabel: 'Passwords, API keys & tokens',
      secretsDesc: 'Private keys, vendor API keys, JWTs, URL passwords, Authorization/Cookie headers, and English/Chinese password assignments.',
      personalLabel: 'Personal information (PII)',
      personalDesc: 'Optional masking for email addresses, phone numbers, ID cards, and Luhn-verified bank cards.',
      kindEmail: 'Email',
      kindPhone: 'Phone',
      kindIdCard: 'ID Card',
      kindBankCard: 'Bank Card',
      customRulesTitle: 'Custom Pattern Rules',
      customRulesDesc: 'Define token prefixes or regular expressions (use capturing group 1 to mask only the value). Never store real passwords here.',
      modePrefix: 'Prefix',
      modeRegex: 'Regex',
      addRule: 'Add',
      remove: 'Remove',
      noRules: 'No custom rules yet.',
      allowlistTitle: 'Allowlist (Ignore False Positives)',
      allowlistDesc: 'One exact non-sensitive value per line (case-insensitive) that should never be masked.',
      saveBtn: 'Save settings',
      saved: 'Saved',
      saveFailed: 'Save failed',
      errEmptyPattern: 'Enter a prefix or regular expression.',
      errShortPrefix: 'Prefix must be 2–64 characters.',
      errBadRegex: 'Invalid regular expression: ',
      errEmptyMatch: 'Regular expression must not match empty strings.',
      errMaxRules: 'At most 32 custom rules are allowed.'
    },
    zh: {
      enableTitle: '启用密盾脱敏',
      enableDesc: '在请求发往 AI 厂商前替换为占位符，并在本地工具调用时还原真实值。',
      taskMenuHint: '启用后自动对本机所有任务生效（含新对话首条消息）。明文密码仅留在内存，绝不保存在设置中。',
      builtinTitle: '内置检测规则',
      secretsLabel: '密码、API Key 与令牌',
      secretsDesc: '私钥块、主流 API Key、JWT、连接串密码、Authorization/Cookie 头，以及中英文密码赋值语句。',
      personalLabel: '个人信息（PII）',
      personalDesc: '按需开启邮箱、手机号、校验通过的身份证号与 Luhn 校验银行卡号脱敏。',
      kindEmail: '邮箱',
      kindPhone: '手机号',
      kindIdCard: '身份证号',
      kindBankCard: '银行卡号',
      customRulesTitle: '自定义匹配规则',
      customRulesDesc: '支持前缀匹配或正则表达式（正则含捕获组 1 时仅脱敏组 1）。请勿在此填写密码明文。',
      modePrefix: '前缀',
      modeRegex: '正则',
      addRule: '添加',
      remove: '删除',
      noRules: '暂无自定义规则。',
      allowlistTitle: '白名单（忽略误报）',
      allowlistDesc: '每行填写一个非敏感的放行值（不区分大小写），命中时不脱敏。',
      saveBtn: '保存设置',
      saved: '已保存并热生效',
      saveFailed: '保存失败',
      errEmptyPattern: '请填写前缀或正则表达式。',
      errShortPrefix: '前缀长度需为 2–64 个字符。',
      errBadRegex: '正则表达式无效：',
      errEmptyMatch: '正则表达式不能匹配空字符串。',
      errMaxRules: '最多支持 32 条自定义规则。'
    }
  };

  var lang = 'en';
  var state = Redactor.normalizeConfig(Redactor.DEFAULT_CONFIG);

  function $(id) { return document.getElementById(id); }

  function pickLang(localeStr) {
    var s = String(localeStr || '').toLowerCase();
    return s.startsWith('zh') ? 'zh' : 'en';
  }

  function t(key) {
    return (I18N[lang] && I18N[lang][key]) || I18N.en[key] || key;
  }

  function applyTranslations() {
    var nodes = document.querySelectorAll('[data-i18n]');
    for (var i = 0; i < nodes.length; i++) {
      var k = nodes[i].getAttribute('data-i18n');
      nodes[i].textContent = t(k);
    }
    renderRules();
  }

  async function detectLocale() {
    try {
      var r = await fetch('/app-context');
      if (r.ok) {
        var json = await r.json();
        var ctx = json && json.context ? json.context : {};
        lang = pickLang(ctx.uiLocale || ctx.locale);
      }
    } catch {}
    applyTranslations();
  }

  function renderPersonalKindsState() {
    var box = $('personal-kinds');
    if ($('opt-personal').checked) {
      box.classList.remove('is-disabled');
    } else {
      box.classList.add('is-disabled');
    }
  }

  function renderRules() {
    var list = $('rules-list');
    list.textContent = '';
    var rules = Array.isArray(state.customRules) ? state.customRules : [];
    if (rules.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'ss-desc';
      empty.textContent = t('noRules');
      list.appendChild(empty);
      return;
    }
    rules.forEach(function (rule, idx) {
      var row = document.createElement('div');
      row.className = 'ss-rule-item';

      var meta = document.createElement('div');
      meta.className = 'ss-rule-meta';

      var badge = document.createElement('span');
      badge.className = 'ss-badge';
      badge.textContent = rule.kind || 'CUSTOM';

      var modeTag = document.createElement('span');
      modeTag.className = 'ss-desc';
      modeTag.textContent = rule.prefix ? t('modePrefix') : t('modeRegex');

      var code = document.createElement('span');
      code.className = 'ss-code';
      code.textContent = rule.prefix || rule.regex || '';

      meta.appendChild(badge);
      meta.appendChild(modeTag);
      meta.appendChild(code);

      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'ss-btn ss-btn-danger';
      del.textContent = t('remove');
      del.addEventListener('click', function () {
        state.customRules.splice(idx, 1);
        renderRules();
      });

      row.appendChild(meta);
      row.appendChild(del);
      list.appendChild(row);
    });
  }

  function renderForm() {
    $('opt-enabled').checked = state.enabled !== false;
    $('opt-secrets').checked = state.secrets !== false;
    $('opt-personal').checked = state.personal === true;
    $('kind-EMAIL').checked = state.personalKinds.EMAIL !== false;
    $('kind-PHONE').checked = state.personalKinds.PHONE !== false;
    $('kind-ID_CARD').checked = state.personalKinds.ID_CARD !== false;
    $('kind-BANK_CARD').checked = state.personalKinds.BANK_CARD !== false;
    $('opt-allowlist').value = (state.allowlist || []).join('\n');
    renderPersonalKindsState();
    renderRules();
  }

  function showRuleError(msg) {
    var el = $('rule-error');
    if (!msg) {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    el.hidden = false;
    el.textContent = msg;
  }

  function addCustomRule() {
    showRuleError('');
    if (state.customRules.length >= 32) {
      showRuleError(t('errMaxRules'));
      return;
    }
    var kind = Redactor.sanitizeKind($('rule-kind').value || 'CUSTOM');
    var mode = $('rule-mode').value;
    var pattern = $('rule-pattern').value.trim();
    if (!pattern) {
      showRuleError(t('errEmptyPattern'));
      return;
    }
    var item = { kind: kind, enabled: true };
    if (mode === 'prefix') {
      if (pattern.length < 2 || pattern.length > 64) {
        showRuleError(t('errShortPrefix'));
        return;
      }
      item.prefix = pattern;
    } else {
      try {
        var re = new RegExp(pattern, 'g');
        if (re.test('')) {
          showRuleError(t('errEmptyMatch'));
          return;
        }
      } catch (err) {
        showRuleError(t('errBadRegex') + (err && err.message ? err.message : 'invalid'));
        return;
      }
      item.regex = pattern;
    }
    state.customRules.push(item);
    $('rule-kind').value = '';
    $('rule-pattern').value = '';
    renderRules();
  }

  async function loadKv() {
    try {
      var res = await fetch('/kv');
      if (res.ok) {
        var raw = await res.json();
        state = Redactor.normalizeConfig(raw);
      }
    } catch {}
    renderForm();
  }

  async function saveKv() {
    var allowlist = $('opt-allowlist').value
      .split(/\r?\n/)
      .map(function (s) { return s.trim(); })
      .filter(Boolean);

    var next = {
      enabled: $('opt-enabled').checked,
      secrets: $('opt-secrets').checked,
      personal: $('opt-personal').checked,
      personalKinds: {
        EMAIL: $('kind-EMAIL').checked,
        PHONE: $('kind-PHONE').checked,
        ID_CARD: $('kind-ID_CARD').checked,
        BANK_CARD: $('kind-BANK_CARD').checked
      },
      customRules: state.customRules,
      allowlist: allowlist,
      salt: state.salt
    };

    var status = $('save-status');
    try {
      var res = await fetch('/kv', {
        method: 'PUT',
        body: JSON.stringify(next)
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      state = Redactor.normalizeConfig(next);
      status.textContent = t('saved');
      if (bc) bc.postMessage({ type: 'settings-updated' });
      setTimeout(function () {
        if (status.textContent === t('saved')) status.textContent = '';
      }, 2500);
    } catch {
      status.textContent = t('saveFailed');
    }
  }

  $('opt-personal').addEventListener('change', renderPersonalKindsState);
  $('btn-add-rule').addEventListener('click', addCustomRule);
  $('btn-save').addEventListener('click', saveKv);

  if (bc) {
    bc.addEventListener('message', function (ev) {
      if (ev.data && ev.data.type === 'locale-changed' && ev.data.context) {
        lang = pickLang(ev.data.context.uiLocale || ev.data.context.locale);
        applyTranslations();
      }
    });
  }

  detectLocale();
  loadKv();
})();

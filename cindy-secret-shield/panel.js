(function () {
  'use strict';

  var CHANNEL_NAME = 'cindy-secret-shield';
  var bc = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null;

  var I18N = {
    en: {
      statVault: 'In-Memory Secrets',
      statMasked: 'Values Masked',
      statRestored: 'Tool Restores',
      disabledBanner: 'Secret Shield is paused in plugin settings. Requests and tools are currently untouched.',
      vaultTitle: 'In-Memory Secret Vault',
      vaultDesc: 'Add unstructured passwords or tokens for this session. Kept in memory only—never written to disk.',
      vaultPlaceholder: 'Enter sensitive value...',
      show: 'Show',
      hide: 'Hide',
      add: 'Add',
      copy: 'Copy',
      copied: 'Copied',
      remove: 'Remove',
      clearAuto: 'Clear auto',
      clearAll: 'Clear all',
      vaultCount: '{n} tracked placeholder(s)',
      vaultEmpty: 'No secrets tracked yet. Send a message with a password/API key or add one above.',
      addedFeedback: 'Registered placeholder: ',
      tryTitle: 'Redaction Playground',
      loadSample: 'Sample',
      tryPlaceholder: 'Paste sample text (e.g. password: MySecret!99) to preview what AI vendors see...',
      tryRun: 'Preview Masking',
      tryVendorLabel: 'Sent to AI vendor:',
      tryHitsNone: 'No sensitive values detected with current rules.',
      tryHitsSome: 'Matched {n} sensitive value(s).',
      logTitle: 'Recent Activity',
      clearLogs: 'Clear',
      logEmpty: 'No redaction or tool restoration events yet.',
      sourceManual: 'manual',
      sourceAuto: 'auto',
      stageLabels: {
        'request-mask': 'Request Masked',
        'tool-restore': 'Pi Tool Restored',
        'tool-redirect': 'CC Redirected',
        'tool-exec': 'Command Exec',
        'tool-write': 'File Write',
        'result-mask': 'Output Re-masked',
        'manual-add': 'Vault Added'
      }
    },
    zh: {
      statVault: '内存敏感值',
      statMasked: '已脱敏次数',
      statRestored: '工具还原次数',
      disabledBanner: '密盾脱敏已在插件设置中暂停，当前不会脱敏请求或还原工具参数。',
      vaultTitle: '内存敏感值保险箱',
      vaultDesc: '手动录入无明显特征的纯密码或内部代号。明文仅留存内存，重启即清、绝不落盘。',
      vaultPlaceholder: '输入敏感值…',
      show: '显示',
      hide: '隐藏',
      add: '添加',
      copy: '复制',
      copied: '已复制',
      remove: '移除',
      clearAuto: '清自动项',
      clearAll: '清空全部',
      vaultCount: '当前跟踪 {n} 个占位符',
      vaultEmpty: '尚未跟踪任何敏感值。可在对话中发送密码/密钥，或在上方手动添加。',
      addedFeedback: '已生成占位符：',
      tryTitle: '脱敏试测台',
      loadSample: '填入示例',
      tryPlaceholder: '粘贴测试文本（如：我的密码是 MySecret!99）预览发往 AI 厂商的脱敏结果…',
      tryRun: '预览脱敏',
      tryVendorLabel: '发往 AI 厂商的内容：',
      tryHitsNone: '当前规则未命中敏感内容。',
      tryHitsSome: '共命中 {n} 处敏感内容。',
      logTitle: '最近活动日志',
      clearLogs: '清空',
      logEmpty: '暂无请求脱敏或工具还原记录。',
      sourceManual: '手动',
      sourceAuto: '自动',
      stageLabels: {
        'request-mask': '请求脱敏',
        'tool-restore': 'Pi 参数还原',
        'tool-redirect': 'CC 引导工具',
        'tool-exec': '密盾执行命令',
        'tool-write': '密盾写入文件',
        'result-mask': '结果重脱敏',
        'manual-add': '手动录入'
      }
    }
  };

  var lang = 'en';
  var latestState = {
    config: { enabled: true },
    stats: { secretsMasked: 0, toolCallsRestored: 0 },
    entries: [],
    logs: []
  };
  var pendingReq = new Map();

  function $(id) { return document.getElementById(id); }

  function pickLang(localeStr) {
    return String(localeStr || '').toLowerCase().startsWith('zh') ? 'zh' : 'en';
  }

  function t(key) {
    return (I18N[lang] && I18N[lang][key]) || I18N.en[key] || key;
  }

  function applyTranslations() {
    var nodes = document.querySelectorAll('[data-i18n]');
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].textContent = t(nodes[i].getAttribute('data-i18n'));
    }
    var phNodes = document.querySelectorAll('[data-i18n-placeholder]');
    for (var j = 0; j < phNodes.length; j++) {
      phNodes[j].setAttribute('placeholder', t(phNodes[j].getAttribute('data-i18n-placeholder')));
    }
    var visBtn = $('btn-toggle-vis');
    visBtn.textContent = $('vault-value').type === 'password' ? t('show') : t('hide');
    renderState();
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

  async function wakeAndRequest(payload) {
    try { await fetch('/wake'); } catch {}
    if (!bc) return null;
    var reqId = 'req-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    payload.reqId = reqId;
    return new Promise(function (resolve) {
      var attempts = 0;
      var timer = null;
      var done = function (data) {
        if (timer) clearInterval(timer);
        pendingReq.delete(reqId);
        resolve(data);
      };
      pendingReq.set(reqId, done);
      bc.postMessage(payload);
      timer = setInterval(function () {
        attempts++;
        if (attempts > 8) {
          done(null);
          return;
        }
        bc.postMessage(payload);
      }, 250);
    });
  }

  function formatTime(ts) {
    try {
      var d = new Date(ts);
      return d.toTimeString().slice(0, 8);
    } catch {
      return '';
    }
  }

  function renderState() {
    var s = latestState;
    $('stat-vault').textContent = String((s.entries || []).length);
    $('stat-masked').textContent = String((s.stats && s.stats.secretsMasked) || 0);
    $('stat-restored').textContent = String((s.stats && s.stats.toolCallsRestored) || 0);

    var banner = $('status-banner');
    if (s.config && s.config.enabled === false) {
      banner.hidden = false;
      banner.textContent = t('disabledBanner');
    } else {
      banner.hidden = true;
    }

    var entries = s.entries || [];
    $('vault-count-label').textContent = t('vaultCount').replace('{n}', String(entries.length));

    var list = $('vault-list');
    list.textContent = '';
    if (entries.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'ss-desc';
      empty.textContent = t('vaultEmpty');
      list.appendChild(empty);
    } else {
      entries.forEach(function (entry) {
        var row = document.createElement('div');
        row.className = 'ss-entry';

        var main = document.createElement('div');
        main.className = 'ss-entry-main';

        var ph = document.createElement('div');
        ph.className = 'ss-ph';
        ph.textContent = entry.placeholder;

        var meta = document.createElement('div');
        meta.className = 'ss-meta';
        meta.textContent = entry.preview + ' · ' + entry.length + ' chars · ' +
          (entry.source === 'manual' ? t('sourceManual') : t('sourceAuto')) +
          ' · M:' + (entry.maskHits || 0) + ' / R:' + (entry.restoreHits || 0);

        main.appendChild(ph);
        main.appendChild(meta);

        var actions = document.createElement('div');
        actions.className = 'ss-actions';

        var copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'ss-btn ss-btn-xs';
        copyBtn.textContent = t('copy');
        copyBtn.addEventListener('click', async function () {
          try {
            await navigator.clipboard.writeText(entry.placeholder);
            copyBtn.textContent = t('copied');
            setTimeout(function () { copyBtn.textContent = t('copy'); }, 1200);
          } catch {}
        });

        var rmBtn = document.createElement('button');
        rmBtn.type = 'button';
        rmBtn.className = 'ss-btn ss-btn-xs ss-btn-danger';
        rmBtn.textContent = t('remove');
        rmBtn.addEventListener('click', function () {
          if (bc) bc.postMessage({ type: 'vault-remove', placeholder: entry.placeholder });
        });

        actions.appendChild(copyBtn);
        actions.appendChild(rmBtn);
        row.appendChild(main);
        row.appendChild(actions);
        list.appendChild(row);
      });
    }

    var logList = $('log-list');
    logList.textContent = '';
    var logs = s.logs || [];
    if (logs.length === 0) {
      var noLog = document.createElement('div');
      noLog.className = 'ss-desc';
      noLog.textContent = t('logEmpty');
      logList.appendChild(noLog);
    } else {
      var labels = t('stageLabels');
      logs.forEach(function (item) {
        var row = document.createElement('div');
        row.className = 'ss-entry';

        var main = document.createElement('div');
        main.className = 'ss-entry-main';

        var top = document.createElement('div');
        var pill = document.createElement('span');
        pill.className = 'ss-pill';
        if (item.stage === 'tool-restore' || item.stage === 'tool-exec' || item.stage === 'tool-write') {
          pill.className += ' ss-pill-ok';
        } else if (item.stage === 'tool-redirect') {
          pill.className += ' ss-pill-warn';
        }
        pill.textContent = (labels && labels[item.stage]) || item.stage;
        top.appendChild(pill);

        if (item.tool) {
          var toolSpan = document.createElement('span');
          toolSpan.className = 'ss-meta';
          toolSpan.textContent = item.tool + ' ';
          top.appendChild(toolSpan);
        }

        var timeSpan = document.createElement('span');
        timeSpan.className = 'ss-meta';
        timeSpan.textContent = formatTime(item.ts);
        top.appendChild(timeSpan);

        var detail = document.createElement('div');
        detail.className = 'ss-meta';
        detail.textContent = (item.placeholders && item.placeholders.length > 0)
          ? item.placeholders.join(', ')
          : (item.note || '');

        main.appendChild(top);
        main.appendChild(detail);
        row.appendChild(main);
        logList.appendChild(row);
      });
    }
  }

  $('btn-toggle-vis').addEventListener('click', function () {
    var inp = $('vault-value');
    var isPw = inp.type === 'password';
    inp.type = isPw ? 'text' : 'password';
    $('btn-toggle-vis').textContent = isPw ? t('hide') : t('show');
  });

  $('btn-vault-add').addEventListener('click', async function () {
    var inp = $('vault-value');
    var val = inp.value;
    if (!val) return;
    var kind = $('vault-kind').value;
    var res = await wakeAndRequest({ type: 'vault-add-manual', value: val, kind: kind });
    inp.value = '';
    if (res && res.ok && res.entry) {
      var fb = $('vault-feedback');
      fb.hidden = false;
      fb.textContent = t('addedFeedback') + res.entry.placeholder;
      if (res.state) {
        latestState = res.state;
        renderState();
      }
    }
  });

  $('btn-clear-auto').addEventListener('click', function () {
    if (bc) bc.postMessage({ type: 'vault-clear', onlyAuto: true });
  });

  $('btn-clear-all').addEventListener('click', function () {
    if (bc) bc.postMessage({ type: 'vault-clear', onlyAuto: false });
  });

  $('btn-clear-logs').addEventListener('click', function () {
    if (bc) bc.postMessage({ type: 'vault-clear-logs' });
  });

  $('btn-try-sample').addEventListener('click', function () {
    $('try-input').value = lang === 'zh'
      ? '我的数据库密码是 SuperPass#2026，API Key: sk-proj-9a8b7c6d5e4f3a2b1c0d9e8f，请用 curl -H "Authorization: Bearer tok_live_8899aabbccdd" 测试接口。'
      : 'My password is SuperPass#2026 and key is sk-proj-9a8b7c6d5e4f3a2b1c0d9e8f. Run curl -H "Authorization: Bearer tok_live_8899aabbccdd" https://api.local';
  });

  $('btn-try-run').addEventListener('click', async function () {
    var text = $('try-input').value || '';
    var res = await wakeAndRequest({ type: 'vault-dry-run', text: text });
    if (!res) return;
    $('try-result').hidden = false;
    $('try-output').textContent = res.masked || '';
    var n = Array.isArray(res.hits) ? res.hits.length : 0;
    $('try-hits').textContent = n === 0
      ? t('tryHitsNone')
      : t('tryHitsSome').replace('{n}', String(n));
  });

  if (bc) {
    bc.addEventListener('message', function (ev) {
      var d = ev && ev.data;
      if (!d || typeof d !== 'object') return;
      if (d.reqId && pendingReq.has(d.reqId)) {
        pendingReq.get(d.reqId)(d);
      }
      if (d.type === 'state-update' && d.state) {
        latestState = d.state;
        renderState();
      } else if (d.type === 'locale-changed' && d.context) {
        lang = pickLang(d.context.uiLocale || d.context.locale);
        applyTranslations();
      }
    });
  }

  detectLocale();
  wakeAndRequest({ type: 'panel-get-state' }).then(function (res) {
    if (res && res.state) {
      latestState = res.state;
      renderState();
    }
  });
})();

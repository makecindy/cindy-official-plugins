(function () {
  'use strict';

  var panel = document.getElementById('harness-usage');
  if (!panel) return;
  var channel = new BroadcastChannel(panel.dataset.channel);
  var title = document.getElementById('usage-title');
  var refreshBtn = document.getElementById('btn-usage-refresh');
  var rows = panel.querySelector('dl');
  var note = panel.querySelector('small');

  var usage = undefined;
  var lastError = '';
  var expiryTimer = null;
  var waitTimer = null;
  var refreshResetTimer = null;

  var LABEL_ZH = {
    '5h Quota': '5 小时额度',
    '7d Quota': '7 天额度',
    'Monthly Code': '月度编程额度',
    'Monthly Total': '月度总额度',
  };

  function isZh() {
    return /^zh/i.test(document.documentElement.lang || '');
  }

  function requestRefresh(force) {
    channel.postMessage({ type: 'harness-usage-request', force: Boolean(force) });
  }

  function releaseRefreshBtn() {
    refreshBtn.disabled = false;
    if (refreshResetTimer) {
      clearTimeout(refreshResetTimer);
      refreshResetTimer = null;
    }
  }

  function render() {
    var locale = document.documentElement.lang || 'en';
    var zh = isZh();
    title.textContent = zh ? '账号用量' : 'Account usage';
    refreshBtn.textContent = zh ? '刷新' : 'Refresh';
    rows.replaceChildren();

    var now = Date.now();
    var nextReset = Infinity;
    var windows = usage && Array.isArray(usage.windows) ? usage.windows : [];
    for (var i = 0; i < windows.length; i++) {
      var item = windows[i];
      var dt = document.createElement('dt');
      var dd = document.createElement('dd');
      dt.textContent = (zh && LABEL_ZH[item.label]) || item.label;
      var reset = item.resetsAt;
      if (reset && reset <= now) {
        dd.textContent = zh ? '等待额度刷新' : 'Awaiting refresh';
      } else {
        var pct = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(item.remainingPercent / 100);
        var deadline = reset ? new Date(reset).toLocaleString(locale) : '';
        dd.textContent = (zh ? '剩余 ' + pct : pct + ' left') + (deadline ? (zh ? ' · 重置于 ' : ' · Resets ') + deadline : '');
        if (reset) nextReset = Math.min(nextReset, reset);
      }
      rows.append(dt, dd);
    }

    rows.hidden = rows.childElementCount === 0;
    if (usage && usage.updatedAt) {
      note.textContent = (zh ? '更新于 ' : 'Updated ') + new Date(usage.updatedAt).toLocaleString(locale);
    } else if (usage === undefined) {
      note.textContent = zh ? '正在读取额度…' : 'Checking quota…';
    } else if (lastError) {
      note.textContent = (zh ? '读取额度失败：' : 'Failed to load quota: ') + lastError;
    } else {
      note.textContent = zh
        ? '暂时没有可读的额度数据。推荐在终端运行 `kimi login` 沿用本机默认登录态（单一 device_id）；若已登录且上方显示「启动本机 KAP 读额度」按钮可点击开启。隔离账号临时探测默认关闭，需在设置页手动开启。'
        : 'Quota is currently unavailable. Recommended: run `kimi login` once to reuse the default local login (one device_id), then click "Start local KAP" above if shown. Isolated-account probing is off by default and can be enabled in plugin settings.';
    }

    clearTimeout(expiryTimer);
    if (Number.isFinite(nextReset)) {
      expiryTimer = setTimeout(function () {
        render();
        if (!document.hidden) requestRefresh(true);
      }, Math.min(2147483647, Math.max(1000, nextReset - now + 200)));
    }
  }

  refreshBtn.addEventListener('click', function () {
    refreshBtn.disabled = true;
    lastError = '';
    requestRefresh(true);
    if (refreshResetTimer) clearTimeout(refreshResetTimer);
    refreshResetTimer = setTimeout(releaseRefreshBtn, 16000);
  });

  channel.onmessage = function (ev) {
    var data = ev && ev.data;
    if (!data) return;
    if (data.type === 'locale-changed') {
      if (data.locale) document.documentElement.lang = data.locale === 'zh-CN' ? 'zh-CN' : 'en';
      render();
      return;
    }
    if (data.type === 'detect-result') {
      render();
      return;
    }
    if (data.type !== 'harness-usage') return;
    if (!data.checking) {
      clearTimeout(waitTimer);
      releaseRefreshBtn();
    }
    lastError = typeof data.error === 'string' ? data.error : '';
    usage = data.checking && !data.usage ? undefined : data.usage;
    render();
  };

  new MutationObserver(render).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) requestRefresh(false); });
  render();
  requestRefresh(false);
  waitTimer = setTimeout(function () {
    if (usage === undefined) {
      usage = null;
      releaseRefreshBtn();
      render();
    }
  }, 15000);
})();

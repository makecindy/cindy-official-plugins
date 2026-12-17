/* CLI maintenance controls for Grok Harness settings page. */
window.createCliMaintenance = function (channel, refresh, refreshId, onBusyChange) {
  const root = document.getElementById('cli-maintenance');
  const action = document.getElementById('cli-action');
  const status = document.getElementById('cli-status');
  const refreshButton = document.getElementById(refreshId);
  const meter = {
    box: document.getElementById('cli-progress'),
    step: document.getElementById('cli-progress-step'),
    percent: document.getElementById('cli-progress-percent'),
    bar: document.getElementById('cli-progress-bar'),
    fill: document.getElementById('cli-progress-fill'),
    detail: document.getElementById('cli-progress-detail'),
    rate: document.getElementById('cli-progress-rate'),
    log: document.getElementById('cli-log'),
    logTitle: document.getElementById('cli-log-title'),
    logLines: document.getElementById('cli-log-lines'),
  };
  const strings = {
    'zh-CN': {
      install: '从官方安装', check: '检测 CLI 版本和更新', update: '更新到 {version}', installing: '正在安装…',
      updating: '正在更新…', checking: '正在检查更新…', installed: '已安装 {version}',
      reinstall: '从官方重装', reinstalling: '正在重装…',
      current: '已是最新版本', newer: '官方版本 {version} 可用', unknown: '官方版本 {version}，无法比较本机版本。',
      missing: '本机尚未安装。', source: '无法连接官方发布源，请稍后重试。',
      'package-too-large': '安装包超过 512 MiB 的下载上限。',
      integrity: '下载文件校验失败，请重试。', unsupported: '官方源不提供适用于这台电脑的安装包。',
      busy: '操作正在另一处进行，请稍后重试。', verify: '安装后仍未检测到目标版本，请重新检测。',
      operation: '安装或更新未完成，请重试。', timeout: '未收到操作结果，请先重新检测。',
      'custom-path': '已配置自定义路径，请先恢复自动查找后再从官方安装或更新。',
      steps: {
        resolve: '获取官方最新版本', download: '下载安装包', extract: '解压可执行文件',
        probe: '检查新版本能否运行', activate: '启用新版本', confirm: '确认安装结果',
      },
      stepOf: '第 {index}/{count} 步 · {step}',
      notes: {
        versions: '官方最新版本 {latest}，本机版本 {current}', versionsMissing: '官方最新版本 {latest}，本机尚未安装',
        downloaded: '已下载 {size}，校验通过', probe: '新版本 {version} 可以运行',
        done: '已安装 {version}', current: '本机已是最新版本 {version}', failed: '未完成：{message}',
      },
      bytes: '已下载 {loaded} / {total}', bytesUnknown: '已下载 {loaded}', eta: '剩余 {time}', elapsed: '已用 {time}',
      log: '安装日志', logCount: '安装日志（{count} 行）', logRecent: '安装日志（最近 {count} 行）',
    },
    en: {
      install: 'Install from official source', check: 'Check CLI version and updates', update: 'Update to {version}', installing: 'Installing…',
      updating: 'Updating…', checking: 'Checking for updates…', installed: 'Installed {version}',
      reinstall: 'Reinstall from official source', reinstalling: 'Reinstalling…',
      current: 'Up to date', newer: 'Official version {version} is available', unknown: 'Official version: {version}. Could not compare the installed version.',
      missing: 'Not installed on this computer.', source: 'Could not reach the official release source. Try again.',
      'package-too-large': 'The package exceeds the 512 MiB download limit.',
      integrity: 'The download failed verification. Try again.', unsupported: 'The official source has no installer for this computer.',
      busy: 'An operation is already running. Try again later.', verify: 'The expected version was not detected after installation. Check again.',
      operation: 'Installation or update did not finish. Try again.', timeout: 'No result was received. Check the local CLI again.',
      'custom-path': 'A custom path is configured. Switch back to automatic search before installing or updating from the official source.',
      steps: {
        resolve: 'Getting the latest official version', download: 'Downloading the package', extract: 'Extracting the binary',
        probe: 'Checking that the new version runs', activate: 'Switching to the new version', confirm: 'Confirming the installation',
      },
      stepOf: 'Step {index} of {count} · {step}',
      notes: {
        versions: 'Latest official version {latest}; installed {current}', versionsMissing: 'Latest official version {latest}; not installed yet',
        downloaded: 'Downloaded {size} and verified it', probe: 'New version {version} runs',
        done: 'Installed {version}', current: 'Already up to date ({version})', failed: 'Did not finish: {message}',
      },
      bytes: '{loaded} of {total}', bytesUnknown: '{loaded} downloaded', eta: '{time} left', elapsed: '{time} elapsed',
      log: 'Install log', logCount: 'Install log ({count} lines)', logRecent: 'Install log (last {count} lines)',
    },
    ja: {
      install: '公式からインストール', check: 'CLI のバージョンと更新を確認', update: '{version} に更新', installing: 'インストール中…',
      updating: '更新中…', checking: '更新を確認中…', installed: '{version} をインストールしました',
      reinstall: '公式から再インストール', reinstalling: '再インストール中…',
      current: '最新バージョンです', newer: '公式バージョン {version} が利用可能です', unknown: '公式バージョン {version}。ローカル版と比較できませんでした。',
      missing: 'このコンピューターにはまだインストールされていません。', source: '公式リリース元に接続できませんでした。再試行してください。',
      'package-too-large': 'パッケージが 512 MiB の上限を超えています。',
      integrity: 'ダウンロードファイルの検証に失敗しました。再試行してください。', unsupported: 'このコンピューター向けの公式インストーラーがありません。',
      busy: '別の場所で操作が進行中です。しばらくしてから再試行してください。', verify: 'インストール後に期待したバージョンを検出できませんでした。再確認してください。',
      operation: 'インストールまたは更新が完了しませんでした。再試行してください。', timeout: '結果を受信できませんでした。もう一度確認してください。',
      'custom-path': 'カスタムパスが設定されています。公式からインストール・更新する前に自動検出に戻してください。',
      steps: {
        resolve: '公式の最新バージョンを取得', download: 'パッケージをダウンロード', extract: '実行ファイルを展開',
        probe: '新バージョンの動作を確認', activate: '新バージョンを有効化', confirm: 'インストール結果を確認',
      },
      stepOf: 'ステップ {index}/{count} · {step}',
      notes: {
        versions: '公式最新版 {latest}、インストール済み {current}', versionsMissing: '公式最新版 {latest}、未インストール',
        downloaded: '{size} をダウンロードして検証しました', probe: '新バージョン {version} の動作を確認しました',
        done: '{version} をインストールしました', current: 'すでに最新版（{version}）です', failed: '未完了: {message}',
      },
      bytes: '{loaded} / {total}', bytesUnknown: '{loaded} ダウンロード済み', eta: '残り {time}', elapsed: '経過 {time}',
      log: 'インストールログ', logCount: 'インストールログ（{count} 行）', logRecent: 'インストールログ（最新 {count} 行）',
    },
    ko: {
      install: '공식 소스에서 설치', check: 'CLI 버전 및 업데이트 확인', update: '{version}(으)로 업데이트', installing: '설치 중…',
      updating: '업데이트 중…', checking: '업데이트 확인 중…', installed: '{version} 설치 완료',
      reinstall: '공식 소스에서 재설치', reinstalling: '재설치 중…',
      current: '최신 버전입니다', newer: '공식 버전 {version} 사용 가능', unknown: '공식 버전 {version}. 설치된 버전과 비교할 수 없습니다.',
      missing: '이 컴퓨터에 아직 설치되지 않았습니다.', source: '공식 배포 소스에 연결할 수 없습니다. 다시 시도하세요.',
      'package-too-large': '패키지가 512 MiB 다운로드 한도를 초과합니다.',
      integrity: '다운로드 파일 검증에 실패했습니다. 다시 시도하세요.', unsupported: '이 컴퓨터용 공식 설치 패키지가 없습니다.',
      busy: '다른 곳에서 작업이 진행 중입니다. 잠시 후 다시 시도하세요.', verify: '설치 후 예상 버전을 감지하지 못했습니다. 다시 확인하세요.',
      operation: '설치 또는 업데이트가 완료되지 않았습니다. 다시 시도하세요.', timeout: '작업 결과를 받지 못했습니다. 다시 확인하세요.',
      'custom-path': '사용자 지정 경로가 설정되어 있습니다. 공식 소스에서 설치하거나 업데이트하려면 먼저 자동 검색으로 되돌리세요.',
      steps: {
        resolve: '공식 최신 버전 확인', download: '패키지 다운로드', extract: '실행 파일 압축 해제',
        probe: '새 버전 실행 확인', activate: '새 버전 활성화', confirm: '설치 결과 확인',
      },
      stepOf: '{index}/{count}단계 · {step}',
      notes: {
        versions: '공식 최신 버전 {latest}, 설치된 버전 {current}', versionsMissing: '공식 최신 버전 {latest}, 미설치',
        downloaded: '{size} 다운로드 및 검증 완료', probe: '새 버전 {version} 실행 확인됨',
        done: '{version} 설치 완료', current: '이미 최신 버전({version})입니다', failed: '완료되지 않음: {message}',
      },
      bytes: '{loaded} / {total}', bytesUnknown: '{loaded} 다운로드됨', eta: '{time} 남음', elapsed: '{time} 경과',
      log: '설치 로그', logCount: '설치 로그({count}줄)', logRecent: '설치 로그(최근 {count}줄)',
    },
  };
  const busyLabels = { install: 'installing', check: 'checking', update: 'updating', reinstall: 'reinstalling' };

  let local = null;
  let locale = 'en';
  let result;
  let pending;
  let synchronized = false;
  let settledRequest;
  let retry;
  let timer;
  let detecting = true;
  let detected = false;
  let checkRequested = true;
  let progress = null;
  let progressAt = 0;
  let ticker;
  let shownLog = '';
  let lastBusy = false;

  const fill = (template, values) => template.replace(/\{(\w+)\}/g, (match, key) => (values[key] ?? match));
  const pickLocale = (language) => {
    if (Object.prototype.hasOwnProperty.call(strings, language)) return language;
    if (/^zh\b/i.test(language)) return 'zh-CN';
    if (/^ja\b/i.test(language)) return 'ja';
    if (/^ko\b/i.test(language)) return 'ko';
    return 'en';
  };

  function formatBytes(bytes) {
    if (!(bytes > 0)) return '0 KB';
    const units = [[1024 * 1024 * 1024, 'GB'], [1024 * 1024, 'MB'], [1024, 'KB']];
    for (const [size, unit] of units) {
      const value = bytes / size;
      if (value >= 1 || unit === 'KB') return (value >= 10 ? Math.round(value) : Math.max(value, 0.1).toFixed(1)) + ' ' + unit;
    }
  }
  function formatClock(ms) {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  }
  function formatEta(seconds) {
    const total = Math.max(1, Math.round(seconds));
    const parts = total >= 3600 ? [[Math.floor(total / 3600), 'hour'], [Math.round((total % 3600) / 60), 'minute']] :
      total >= 600 ? [[Math.round(total / 60), 'minute']] :
        total >= 60 ? [[Math.floor(total / 60), 'minute'], [total % 60, 'second']] : [[total, 'second']];
    return parts.filter(([value], index) => index === 0 || value > 0)
      .map(([value, unit]) => new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'narrow' }).format(value))
      .join(' ');
  }
  function noteText(entry) {
    const text = strings[locale];
    const vars = { ...entry.vars };
    if (entry.note === 'downloaded') vars.size = formatBytes(vars.size);
    if (entry.note === 'failed') vars.message = text[vars.code] || text.operation;
    const key = entry.note === 'versions' && !vars.current ? 'versionsMissing' : entry.note;
    return fill(text.notes[key] || '', vars);
  }
  const entryText = entry => (entry.note ? noteText(entry) : entry.text || '');

  function renderProgress() {
    if (!meter.box) return;
    const text = strings[locale];
    const live = pending && pending.action !== 'check' && progress?.reqId === pending.reqId ? progress : null;
    meter.box.hidden = !live;
    if (live) {
      const elapsed = live.elapsedMs + (Date.now() - progressAt);
      const stepName = text.steps[live.step];
      meter.step.textContent = !stepName ? text[busyLabels[live.action]] :
        live.index && live.count ? fill(text.stepOf, { index: live.index, count: live.count, step: stepName }) : stepName;
      const sized = live.loaded !== undefined && live.total > 0;
      const percent = sized ? Math.min(99, Math.floor((live.loaded / live.total) * 100)) : null;
      meter.percent.textContent = sized ? percent + '%' : '';
      meter.bar.hidden = !sized;
      if (sized) {
        if (meter.fill.style) meter.fill.style.width = percent + '%';
        meter.bar.setAttribute('aria-valuenow', String(percent));
        meter.bar.setAttribute('aria-valuetext', fill(text.bytes, { loaded: formatBytes(live.loaded), total: formatBytes(live.total) }));
      }
      const latest = live.log[live.log.length - 1];
      meter.detail.textContent = live.loaded !== undefined ?
        fill(sized ? text.bytes : text.bytesUnknown, { loaded: formatBytes(live.loaded), total: formatBytes(live.total) }) :
        latest ? entryText(latest) : '';
      const rate = live.loaded !== undefined && live.speed > 0 ? [formatBytes(live.speed) + '/s'] : [];
      if (rate.length && sized && live.total > live.loaded) rate.push(fill(text.eta, { time: formatEta((live.total - live.loaded) / live.speed) }));
      meter.rate.textContent = rate.length ? rate.join(' · ') : fill(text.elapsed, { time: formatClock(elapsed) });
    }
    if (live && !ticker) ticker = setInterval(renderProgress, 1000);
    if (!live && ticker) ticker = void clearInterval(ticker);

    const entries = progress?.log || [];
    meter.log.hidden = !entries.length;
    if (!entries.length) return;
    meter.logTitle.textContent = fill(progress.dropped ? text.logRecent : text.logCount, { count: entries.length });
    const lines = entries.map(entry => formatClock(entry.at) + '  ' + entryText(entry)).join('\n');
    if (lines === shownLog) return;
    const box = meter.logLines;
    const pinned = !(box.scrollHeight > 0) || box.scrollHeight - box.scrollTop - box.clientHeight < 24;
    box.textContent = shownLog = lines;
    if (pinned && box.scrollHeight > 0) box.scrollTop = box.scrollHeight;
  }

  function render() {
    const text = strings[locale];
    const isChosen = local?.source === 'chosen';
    const missing = !isChosen && (local?.reason === 'not-installed' || (!local && result?.state === 'missing'));
    const broken = !isChosen && local?.reason === 'not-runnable';
    let next = 'check';
    if (missing || broken) next = 'install';
    else if (!isChosen && ['newer', 'unknown'].includes(result?.state)) next = 'update';
    else if (!isChosen && local?.available) next = 'reinstall';
    const key = pending ? busyLabels[pending.action] : result?.error || result?.state;
    const offer = !detecting && !pending && next !== 'check';
    const message = (pending ? text[key] : key === 'missing' || key === 'newer' || ((missing || broken) && !result?.error) ? '' : text[key] || '').replace('{version}', result?.version || '');
    action.dataset.action = next;
    action.textContent = text[next].replace('{version}', result?.version || '');
    action.hidden = !offer;
    action.disabled = !channel || !synchronized || detecting || !!pending;
    refreshButton.title = text.check;
    refreshButton.setAttribute('aria-label', text.check);
    refreshButton.disabled = detecting || !!pending || !synchronized || !channel;
    status.textContent = message;
    root.hidden = !offer && !message;
    const busyNow = Boolean(pending && pending.action !== 'check');
    if (busyNow !== lastBusy) {
      lastBusy = busyNow;
      if (typeof onBusyChange === 'function') onBusyChange(busyNow);
    }
    renderProgress();
  }

  function sendUntilState(message) {
    const send = () => channel.postMessage(message);
    void fetch('/wake').catch(() => {});
    send();
    retry = setInterval(send, 650);
    timer = setTimeout(() => {
      clearInterval(retry);
      pending = undefined;
      synchronized = true;
      result = { error: 'timeout' };
      render();
    }, 10000);
  }

  channel?.addEventListener('message', ({ data }) => {
    if (data?.type !== 'cli-state') return;
    clearInterval(retry);
    clearTimeout(timer);
    synchronized = true;
    if (data.progress && Array.isArray(data.progress.log)) {
      progress = data.progress;
      progressAt = Date.now();
    } else if (!data.active && !data.result) {
      progress = null;
      shownLog = '';
    }
    pending = data.active ? data : undefined;
    if (pending) checkRequested = false;
    if (data.reqId !== settledRequest && !data.active) {
      settledRequest = data.reqId;
      result = data.result;
      render();
      if (result?.state === 'installed' || (data.action !== 'check' && result?.state === 'current')) refresh();
    } else render();
    checkWhenReady();
  });

  function start(operation) {
    pending = { type: 'cli-maintenance', reqId: crypto.randomUUID(), action: operation, version: result?.version };
    render();
    sendUntilState(pending);
  }
  function checkWhenReady() {
    if (!checkRequested || !synchronized || detecting || pending || !detected) return;
    checkRequested = false;
    if (local.source !== 'chosen' && local.reason !== 'not-installed') start('check');
  }
  function checkAgain() {
    if (pending || !channel) return;
    checkRequested = true;
    refresh();
  }
  action.addEventListener('click', () => {
    if (!action.disabled && !action.hidden) start(action.dataset.action);
  });
  refreshButton.addEventListener('click', checkAgain);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkAgain();
  });
  if (channel) sendUntilState({ type: 'cli-state-request' });

  return function renderMaintenance(statusSnapshot, language, checking) {
    detecting = checking;
    detected = Boolean(statusSnapshot);
    const changed = Boolean(statusSnapshot && local && (
      statusSnapshot.version !== local.version || statusSnapshot.reason !== local.reason ||
      statusSnapshot.path !== local.path || statusSnapshot.source !== local.source
    ));
    const sameInstalled = result?.state === 'installed'
      && Boolean(statusSnapshot && statusSnapshot.available && statusSnapshot.version === result.version)
      && statusSnapshot.source === 'managed';
    if (changed && !sameInstalled) {
      result = undefined;
      if (statusSnapshot.available && statusSnapshot.source !== 'chosen') checkRequested = true;
    }
    if (statusSnapshot) local = statusSnapshot;
    locale = pickLocale(language);
    render();
    checkWhenReady();
  };
};

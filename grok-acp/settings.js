(function () {
  'use strict';

  var CHANNEL_NAME = 'grok-acp';
  var ACK_RETRY_MS = 400;
  var ACK_MAX_ATTEMPTS = 8;
  var RESULT_TIMEOUT_MS = 32000;

  var COPY = {
    en: {
      checking: 'Checking…',
      ready: 'Ready',
      unavailable: 'Not available',
      labelVersion: 'Grok CLI',
      labelPath: 'Location',
      unknown: '—',
      pathTitle: 'Grok CLI location',
      pathPlaceholder: 'Paste the full path from `which grok` or `where grok`',
      pathSave: 'Use this path',
      pathClear: 'Find automatically',
      pathAuto: 'Found automatically',
      pathManaged: 'Installed by plugin',
      pathChosen: 'Custom path',
      pathHelp: 'Optional. By default, this plugin automatically installs and uses the official Grok CLI (or detects an existing installation). Paste an executable path here only if you want to override it; it is verified with `grok --version` before saving.',
      pathSaved: 'Saved. Using this Grok CLI.',
      pathCleared: 'Switched back to automatic search.',
      errBusy: 'Wait for the CLI installation or update to finish before changing the path.',
      errInvalidPath: 'Enter an absolute path to the grok executable.',
      errNotGrok: 'That file does not look like the grok executable.',
      errNotFound: 'No file was found at that path.',
      errNotExecutable: 'That file is not executable.',
      errNotRunnable: 'Found the file, but `grok --version` failed.',
      errStoreFailed: 'Could not save the setting.',
      errTimeout: 'Timed out waiting for the plugin worker.',
      foot: 'Grok Harness reuses your Cindy model providers and account pools (such as xAI / SuperGrok or OpenAI Responses providers). No separate API key is stored in this plugin.',
    },
    'zh-CN': {
      checking: '正在检测…',
      ready: '已就绪',
      unavailable: '不可用',
      labelVersion: 'Grok CLI',
      labelPath: '路径',
      unknown: '—',
      pathTitle: 'Grok CLI 路径',
      pathPlaceholder: '粘贴终端 `which grok`（Windows 为 `where grok`）输出的完整路径',
      pathSave: '使用此路径',
      pathClear: '恢复自动查找',
      pathAuto: '自动查找',
      pathManaged: '由插件自动安装',
      pathChosen: '已自定义路径',
      pathHelp: '可选。默认由插件从官方源自动安装并使用 Grok CLI（或复用本机已有安装）。仅需覆盖时在此粘贴可执行文件完整路径；保存前会通过 `grok --version` 校验。',
      pathSaved: '已保存，将使用该 Grok CLI。',
      pathCleared: '已恢复自动查找。',
      errBusy: '请等 CLI 安装或更新完成后再修改路径。',
      errInvalidPath: '请输入 grok 可执行文件的完整绝对路径。',
      errNotGrok: '该文件名不是 grok 可执行文件。',
      errNotFound: '该路径下未找到文件。',
      errNotExecutable: '该文件没有可执行权限。',
      errNotRunnable: '找到了该文件，但运行 `grok --version` 失败。',
      errStoreFailed: '保存设置失败。',
      errTimeout: '等待插件后台响应超时。',
      foot: 'Grok Harness 直接复用你在 Cindy 中配置的模型供应商与账号池（如 xAI / SuperGrok 或 OpenAI Responses 供应商），插件本身不单独保存密钥或账号。',
    },
    ja: {
      checking: '確認中…',
      ready: '準備完了',
      unavailable: '利用不可',
      labelVersion: 'Grok CLI',
      labelPath: '場所',
      unknown: '—',
      pathTitle: 'Grok CLI の場所',
      pathPlaceholder: '`which grok` または `where grok` のフルパスを入力',
      pathSave: 'このパスを使用',
      pathClear: '自動検出に戻す',
      pathAuto: '自動検出',
      pathManaged: 'プラグインで自動インストール済み',
      pathChosen: 'カスタムパス',
      pathHelp: '任意。通常はプラグインが公式 Grok CLI を自動インストールまたは自動検出します。別の実行ファイルを使いたい場合のみフルパスを貼り付けてください（保存前に `grok --version` で検証します）。',
      pathSaved: '保存しました。この Grok CLI を使用します。',
      pathCleared: '自動検出に戻しました。',
      errBusy: 'CLI のインストールまたは更新が完了してからパスを変更してください。',
      errInvalidPath: 'grok 実行ファイルの絶対パスを入力してください。',
      errNotGrok: 'grok 実行ファイルではありません。',
      errNotFound: 'そのパスにファイルが見つかりません。',
      errNotExecutable: 'ファイルに実行権限がありません。',
      errNotRunnable: 'ファイルは見つかりましたが `grok --version` が失敗しました。',
      errStoreFailed: '設定を保存できませんでした。',
      errTimeout: 'プラグインワーカーの応答がタイムアウトしました。',
      foot: 'Grok Harness は Cindy のモデルプロバイダーとアカウントプール（xAI / SuperGrok や OpenAI Responses など）を再利用します。このプラグインに個別の API キーは保存されません。',
    },
    ko: {
      checking: '확인 중…',
      ready: '준비됨',
      unavailable: '사용 불가',
      labelVersion: 'Grok CLI',
      labelPath: '위치',
      unknown: '—',
      pathTitle: 'Grok CLI 위치',
      pathPlaceholder: '`which grok` 또는 `where grok`의 전체 경로를 붙여넣으세요',
      pathSave: '이 경로 사용',
      pathClear: '자동 검색으로 되돌리기',
      pathAuto: '자동 검색',
      pathManaged: '플러그인에서 자동 설치됨',
      pathChosen: '사용자 지정 경로',
      pathHelp: '선택 사항. 기본적으로 플러그인이 공식 Grok CLI를 자동 설치하거나 기존 설치를 감지합니다. 다른 실행 파일을 지정할 때만 전체 경로를 붙여넣으세요(저장 전 `grok --version`으로 확인).',
      pathSaved: '저장되었습니다. 이 Grok CLI를 사용합니다.',
      pathCleared: '자동 검색으로 전환했습니다.',
      errBusy: 'CLI 설치 또는 업데이트가 끝난 뒤 경로를 변경하세요.',
      errInvalidPath: 'grok 실행 파일의 절대 경로를 입력하세요.',
      errNotGrok: 'grok 실행 파일이 아닙니다.',
      errNotFound: '해당 경로에서 파일을 찾을 수 없습니다.',
      errNotExecutable: '실행 권한이 없는 파일입니다.',
      errNotRunnable: '파일을 찾았지만 `grok --version` 실행에 실패했습니다.',
      errStoreFailed: '설정을 저장할 수 없습니다.',
      errTimeout: '플러그인 워커 응답 시간이 초과되었습니다.',
      foot: 'Grok Harness는 Cindy의 모델 공급자와 계정 풀(xAI / SuperGrok 또는 OpenAI Responses 등)을 그대로 사용합니다. 이 플러그인에는 별도의 API 키가 저장되지 않습니다.',
    },
  };

  var locale = 'en';
  var lastSnapshot = null;
  var busy = false;
  var redetectRequested = false;
  var cliBusy = false;
  var channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null;
  var pending = {};

  var el = {
    badge: document.getElementById('badge'),
    labelVersion: document.getElementById('label-version'),
    labelPath: document.getElementById('label-path'),
    version: document.getElementById('version'),
    path: document.getElementById('path'),
    recheck: document.getElementById('recheck'),
    detail: document.getElementById('detail'),
    note: document.getElementById('note'),
    pathTitle: document.getElementById('path-title'),
    pathStatus: document.getElementById('path-status'),
    pathForm: document.getElementById('path-form'),
    pathInput: document.getElementById('path-input'),
    pathSave: document.getElementById('path-save'),
    pathClear: document.getElementById('path-clear'),
    pathHelp: document.getElementById('path-help'),
    pathFeedback: document.getElementById('path-feedback'),
    foot: document.getElementById('foot'),
  };

  var renderMaintenance = typeof window.createCliMaintenance === 'function'
    ? window.createCliMaintenance(channel, runDetect, 'recheck', function (active) {
      cliBusy = active;
      syncPathControls();
    })
    : function () {};

  function t() {
    return COPY[locale] || COPY.en;
  }

  function newReqId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    var bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }

  function syncPathControls() {
    var locked = busy || cliBusy;
    el.pathInput.disabled = locked;
    el.pathSave.disabled = locked;
    el.pathClear.disabled = locked;
  }

  function applyCopy() {
    var c = t();
    document.documentElement.lang = locale;
    el.labelVersion.textContent = c.labelVersion;
    el.labelPath.textContent = c.labelPath;
    el.pathTitle.textContent = c.pathTitle;
    el.pathInput.placeholder = c.pathPlaceholder;
    el.pathSave.textContent = c.pathSave;
    el.pathClear.textContent = c.pathClear;
    el.pathHelp.textContent = c.pathHelp;
    el.foot.textContent = c.foot;
    renderSnapshot(lastSnapshot);
  }

  function setControlsDisabled(disabled) {
    busy = disabled;
    syncPathControls();
    renderMaintenance(lastSnapshot && lastSnapshot.result ? lastSnapshot.result : null, locale, busy);
  }

  function showPathFeedback(text, isError) {
    if (!text) {
      el.pathFeedback.hidden = true;
      el.pathFeedback.textContent = '';
      el.pathFeedback.removeAttribute('data-tone');
      return;
    }
    el.pathFeedback.hidden = false;
    el.pathFeedback.textContent = text;
    if (isError) el.pathFeedback.setAttribute('data-tone', 'error');
    else el.pathFeedback.removeAttribute('data-tone');
  }

  function renderSnapshot(snap) {
    var c = t();
    var res = snap && snap.result ? snap.result : null;
    renderMaintenance(res, locale, busy);
    if (!snap) {
      el.badge.textContent = c.checking;
      el.badge.removeAttribute('data-tone');
      el.version.textContent = c.unknown;
      el.path.textContent = c.unknown;
      el.pathStatus.textContent = '';
      el.pathClear.hidden = true;
      el.note.hidden = true;
      el.detail.hidden = true;
      return;
    }
    if (res && res.available) {
      el.badge.textContent = c.ready;
      el.badge.setAttribute('data-tone', 'success');
      el.version.textContent = res.version ? 'v' + res.version : c.unknown;
      el.path.textContent = res.path || c.unknown;
      el.note.hidden = true;
      el.detail.hidden = true;
    } else {
      el.badge.textContent = c.unavailable;
      el.badge.setAttribute('data-tone', 'error');
      el.version.textContent = c.unknown;
      el.path.textContent = (res && res.path) || c.unknown;
      var msg = (res && res.messages && (res.messages[locale] || res.messages.en))
        || (res && res.message)
        || snap.error
        || '';
      el.note.hidden = !msg;
      el.note.textContent = msg;
      el.note.setAttribute('data-tone', 'error');
      var det = (res && res.detail) || '';
      el.detail.hidden = !det;
      el.detail.textContent = det;
    }

    var isChosen = !!(res && res.source === 'chosen');
    var isManaged = !!(res && res.source === 'managed');
    el.pathStatus.textContent = isChosen ? c.pathChosen : isManaged ? c.pathManaged : c.pathAuto;
    el.pathClear.hidden = !isChosen;
    if (isChosen && res.path && document.activeElement !== el.pathInput) {
      el.pathInput.value = res.path;
    }
  }

  function sendChannelRequest(payload, ackType, resultType) {
    return new Promise(function (resolve) {
      if (!channel) {
        resolve({ timeout: true });
        return;
      }
      var reqId = newReqId();
      var message = Object.assign({ reqId: reqId }, payload);
      var attempts = 0;
      var acked = false;
      var retryTimer = null;
      var timeoutTimer = setTimeout(function () {
        clearInterval(retryTimer);
        delete pending[reqId];
        resolve({ timeout: true });
      }, RESULT_TIMEOUT_MS);

      pending[reqId] = {
        ackType: ackType,
        resultType: resultType,
        onAck: function () {
          acked = true;
          clearInterval(retryTimer);
        },
        onResult: function (data) {
          clearInterval(retryTimer);
          clearTimeout(timeoutTimer);
          delete pending[reqId];
          resolve(data);
        },
      };

      channel.postMessage(message);
      retryTimer = setInterval(function () {
        if (acked || attempts >= ACK_MAX_ATTEMPTS) {
          clearInterval(retryTimer);
          return;
        }
        attempts++;
        channel.postMessage(message);
      }, ACK_RETRY_MS);
    });
  }

  function refreshLocale() {
    return Promise.resolve()
      .then(function () { return cindy.request({ kind: 'app-context' }); })
      .then(function (response) {
        var next = response && response.ok && response.context && (response.context.uiLocale || response.context.locale);
        if (next && Object.prototype.hasOwnProperty.call(COPY, next)) locale = next;
        else locale = 'en';
        applyCopy();
      })
      .catch(function () { applyCopy(); });
  }

  function runDetect() {
    if (busy) {
      redetectRequested = true;
      return;
    }
    redetectRequested = false;
    setControlsDisabled(true);
    el.badge.textContent = t().checking;
    el.badge.removeAttribute('data-tone');
    sendChannelRequest({ type: 'detect-request' }, 'detect-ack', 'detect-result').then(function (data) {
      setControlsDisabled(false);
      if (data && data.snapshot) {
        lastSnapshot = data.snapshot;
        renderSnapshot(lastSnapshot);
      } else {
        renderSnapshot({ ok: false, result: null, error: t().errTimeout });
      }
      if (redetectRequested) {
        redetectRequested = false;
        runDetect();
      }
    });
  }

  function errorMessageFor(code, detail) {
    var c = t();
    var base = code === 'busy' ? c.errBusy
      : code === 'invalid-path' ? c.errInvalidPath
      : code === 'not-grok' ? c.errNotGrok
      : code === 'not-found' ? c.errNotFound
      : code === 'not-executable' ? c.errNotExecutable
      : code === 'not-runnable' ? c.errNotRunnable
      : c.errStoreFailed;
    return detail ? base + ' (' + detail + ')' : base;
  }

  function submitPath(op, value) {
    if (busy || cliBusy) return;
    setControlsDisabled(true);
    showPathFeedback('', false);
    sendChannelRequest(
      { type: 'path-request', op: op, path: value },
      'path-ack',
      'path-result',
    ).then(function (data) {
      setControlsDisabled(false);
      if (!data || data.timeout || !data.result) {
        showPathFeedback(t().errTimeout, true);
        return;
      }
      if (data.snapshot) {
        lastSnapshot = data.snapshot;
        renderSnapshot(lastSnapshot);
      }
      if (data.result.ok) {
        if (op === 'clear') el.pathInput.value = '';
        showPathFeedback(op === 'clear' ? t().pathCleared : t().pathSaved, false);
      } else {
        showPathFeedback(errorMessageFor(data.result.error, data.result.detail), true);
      }
    });
  }

  if (channel) {
    channel.addEventListener('message', function (event) {
      var data = event && event.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'locale-changed') {
        refreshLocale();
        return;
      }
      var entry = data.reqId && pending[data.reqId];
      if (!entry) return;
      if (data.type === entry.ackType) entry.onAck();
      else if (data.type === entry.resultType) entry.onResult(data);
    });
  }

  el.pathForm.addEventListener('submit', function (event) {
    event.preventDefault();
    submitPath('set', el.pathInput.value.trim());
  });
  el.pathClear.addEventListener('click', function () {
    submitPath('clear', '');
  });

  if (typeof cindy !== 'undefined' && typeof cindy.onHostMessage === 'function') {
    cindy.onHostMessage(function (message) {
      if (message && message.type === 'host-context-changed') refreshLocale();
    });
  }

  refreshLocale().then(runDetect);
})();

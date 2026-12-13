(function () {
  'use strict';

  var CHANNEL_NAME = 'kiro-acp';
  var HARNESS_ID = 'kiro';
  var ACK_RETRY_MS = 400;
  var ACK_MAX_ATTEMPTS = 8;
  var RESULT_TIMEOUT_MS = 32000;

  var COPY = {
    en: {
      checking: 'Checking…',
      ready: 'Ready',
      signInRequired: 'Sign-in required',
      unavailable: 'Not available',
      labelVersion: 'Kiro CLI',
      labelPath: 'Location',
      labelAuth: 'Sign-in',
      labelModels: 'Models',
      recheck: 'Check again',
      unknown: '—',
      authSignedIn: 'Signed in',
      authApiKey: 'Authenticated via KIRO_API_KEY',
      authSignedOut: 'Not signed in',
      authUnknown: 'Could not verify (will check on launch)',
      modelsCount: function (n) { return n + ' discovered'; },
      modelsProbing: 'Reading model list…',
      modelsProbeNote: 'Until the list is read, the model picker may show only Default.',
      modelsFailed: 'Could not read models',
      modelsFailedNote: 'The model list could not be read. Make sure kiro-cli is signed in, then check again.',
      guideInstall: 'curl -fsSL https://cli.kiro.dev/install | bash',
      guideLogin: 'kiro-cli login\n# or device code flow:\nkiro-cli login --use-device-flow',
      openProviders: 'Open in Model Providers',
      providersHint: 'Manage Kiro Harness models and display settings in Settings → Model Providers → Kiro Harness.',
      pathTitle: 'Kiro CLI location',
      pathPlaceholder: 'Paste the full path from `which kiro-cli` or `where kiro-cli`',
      pathSave: 'Use this path',
      pathClear: 'Find automatically',
      pathAuto: 'Found automatically',
      pathChosen: 'Custom path',
      pathHelp: 'Optional. If a kiro-cli binary you installed yourself is not found automatically, paste its full executable path here. It is verified with `kiro-cli --version` before saving.',
      pathSaved: 'Saved. Using this kiro-cli.',
      pathCleared: 'Switched back to automatic search.',
      errInvalidPath: 'Enter an absolute path to the kiro-cli executable.',
      errNotKiro: 'That file does not look like the kiro-cli executable.',
      errNotFound: 'No file was found at that path.',
      errNotExecutable: 'That file is not executable.',
      errNotRunnable: 'Found the file, but `kiro-cli --version` failed.',
      errStoreFailed: 'Could not save the setting.',
      errTimeout: 'Timed out waiting for the plugin worker.',
      foot: 'Kiro Harness uses your local kiro-cli login session or KIRO_API_KEY environment variable. No credentials are stored in this plugin.',
    },
    'zh-CN': {
      checking: '正在检测…',
      ready: '已就绪',
      signInRequired: '需要登录',
      unavailable: '不可用',
      labelVersion: 'Kiro CLI',
      labelPath: '路径',
      labelAuth: '登录状态',
      labelModels: '已发现模型',
      recheck: '重新检测',
      unknown: '—',
      authSignedIn: '已登录',
      authApiKey: '已通过 KIRO_API_KEY 认证',
      authSignedOut: '未登录',
      authUnknown: '暂无法确认（启动任务时验证）',
      modelsCount: function (n) { return '共 ' + n + ' 个'; },
      modelsProbing: '正在读取模型列表…',
      modelsProbeNote: '读取完成前，模型选择器可能只显示 Default。',
      modelsFailed: '读取模型失败',
      modelsFailedNote: '未能读取模型列表。请确认 kiro-cli 已登录后重新检测。',
      guideInstall: 'curl -fsSL https://cli.kiro.dev/install | bash',
      guideLogin: 'kiro-cli login\n# 或使用设备码登录：\nkiro-cli login --use-device-flow',
      openProviders: '在模型供应商中查看',
      providersHint: '可在「设置 → 模型供应商 → Kiro Harness」管理引擎与模型选项。',
      pathTitle: 'Kiro CLI 路径',
      pathPlaceholder: '粘贴终端 `which kiro-cli`（Windows 为 `where kiro-cli`）输出的完整路径',
      pathSave: '使用此路径',
      pathClear: '恢复自动查找',
      pathAuto: '自动查找',
      pathChosen: '已自定义路径',
      pathHelp: '可选。如果你自行安装的 kiro-cli 未被自动发现，可在此粘贴可执行文件完整路径；保存前会通过 `kiro-cli --version` 校验。',
      pathSaved: '已保存，将使用该 kiro-cli。',
      pathCleared: '已恢复自动查找。',
      errInvalidPath: '请输入 kiro-cli 可执行文件的完整绝对路径。',
      errNotKiro: '该文件名不是 kiro-cli 可执行文件。',
      errNotFound: '该路径下未找到文件。',
      errNotExecutable: '该文件没有可执行权限。',
      errNotRunnable: '找到了该文件，但运行 `kiro-cli --version` 失败。',
      errStoreFailed: '保存设置失败。',
      errTimeout: '等待插件后台响应超时。',
      foot: 'Kiro Harness 直接使用本机 `kiro-cli login` 登录会话或 `KIRO_API_KEY` 环境变量，插件本身不保存任何凭证。',
    },
    ja: {
      checking: '確認中…',
      ready: '準備完了',
      signInRequired: 'サインインが必要',
      unavailable: '利用不可',
      labelVersion: 'Kiro CLI',
      labelPath: '場所',
      labelAuth: 'サインイン',
      labelModels: 'モデル',
      recheck: '再確認',
      unknown: '—',
      authSignedIn: 'サインイン済み',
      authApiKey: 'KIRO_API_KEY で認証済み',
      authSignedOut: '未サインイン',
      authUnknown: '確認できませんでした（起動時に検証）',
      modelsCount: function (n) { return n + ' 件検出'; },
      modelsProbing: 'モデル一覧を読み込み中…',
      modelsProbeNote: '読み込みが終わるまで、モデル選択肢に Default しか表示されない場合があります。',
      modelsFailed: 'モデルを読み込めませんでした',
      modelsFailedNote: 'モデル一覧を取得できませんでした。kiro-cli のサインインを確認して、もう一度確認してください。',
      guideInstall: 'curl -fsSL https://cli.kiro.dev/install | bash',
      guideLogin: 'kiro-cli login\n# デバイスコード認証の場合:\nkiro-cli login --use-device-flow',
      openProviders: 'モデルプロバイダーで開く',
      providersHint: '「設定 → モデルプロバイダー → Kiro Harness」でモデルと表示設定を管理できます。',
      pathTitle: 'Kiro CLI の場所',
      pathPlaceholder: '`which kiro-cli` または `where kiro-cli` のフルパスを入力',
      pathSave: 'このパスを使用',
      pathClear: '自動検出に戻す',
      pathAuto: '自動検出',
      pathChosen: 'カスタムパス',
      pathHelp: '任意。手動でインストールした kiro-cli が自動検出されない場合は、実行ファイルのフルパスを貼り付けてください。保存前に `kiro-cli --version` で検証します。',
      pathSaved: '保存しました。この kiro-cli を使用します。',
      pathCleared: '自動検出に戻しました。',
      errInvalidPath: 'kiro-cli 実行ファイルの絶対パスを入力してください。',
      errNotKiro: 'kiro-cli 実行ファイルではありません。',
      errNotFound: 'そのパスにファイルが見つかりません。',
      errNotExecutable: 'ファイルに実行権限がありません。',
      errNotRunnable: 'ファイルは見つかりましたが `kiro-cli --version` が失敗しました。',
      errStoreFailed: '設定を保存できませんでした。',
      errTimeout: 'プラグインワーカーの応答がタイムアウトしました。',
      foot: 'Kiro Harness はローカルの `kiro-cli login` セッションまたは `KIRO_API_KEY` 環境変数を使用します。このプラグインには認証情報を保存しません。',
    },
    ko: {
      checking: '확인 중…',
      ready: '준비됨',
      signInRequired: '로그인 필요',
      unavailable: '사용 불가',
      labelVersion: 'Kiro CLI',
      labelPath: '위치',
      labelAuth: '로그인',
      labelModels: '모델',
      recheck: '다시 확인',
      unknown: '—',
      authSignedIn: '로그인됨',
      authApiKey: 'KIRO_API_KEY로 인증됨',
      authSignedOut: '로그인되지 않음',
      authUnknown: '확인할 수 없음(실행 시 확인)',
      modelsCount: function (n) { return n + '개 감지됨'; },
      modelsProbing: '모델 목록을 읽는 중…',
      modelsProbeNote: '목록을 다 읽을 때까지 모델 선택기에 Default만 표시될 수 있습니다.',
      modelsFailed: '모델을 읽지 못했습니다',
      modelsFailedNote: '모델 목록을 가져오지 못했습니다. kiro-cli 로그인을 확인한 뒤 다시 확인하세요.',
      guideInstall: 'curl -fsSL https://cli.kiro.dev/install | bash',
      guideLogin: 'kiro-cli login\n# 또는 디바이스 코드 로그인:\nkiro-cli login --use-device-flow',
      openProviders: '모델 공급자에서 열기',
      providersHint: '설정 → 모델 공급자 → Kiro Harness에서 모델과 표시 설정을 관리할 수 있습니다.',
      pathTitle: 'Kiro CLI 위치',
      pathPlaceholder: '`which kiro-cli` 또는 `where kiro-cli`의 전체 경로를 붙여넣으세요',
      pathSave: '이 경로 사용',
      pathClear: '자동 검색으로 되돌리기',
      pathAuto: '자동 검색',
      pathChosen: '사용자 지정 경로',
      pathHelp: '선택 사항. 직접 설치한 kiro-cli가 자동으로 감지되지 않으면 실행 파일의 전체 경로를 붙여넣으세요. 저장 전 `kiro-cli --version`으로 확인합니다.',
      pathSaved: '저장되었습니다. 이 kiro-cli를 사용합니다.',
      pathCleared: '자동 검색으로 전환했습니다.',
      errInvalidPath: 'kiro-cli 실행 파일의 절대 경로를 입력하세요.',
      errNotKiro: 'kiro-cli 실행 파일이 아닙니다.',
      errNotFound: '해당 경로에서 파일을 찾을 수 없습니다.',
      errNotExecutable: '실행 권한이 없는 파일입니다.',
      errNotRunnable: '파일을 찾았지만 `kiro-cli --version` 실행에 실패했습니다.',
      errStoreFailed: '설정을 저장할 수 없습니다.',
      errTimeout: '플러그인 워커 응답 시간이 초과되었습니다.',
      foot: 'Kiro Harness는 로컬 `kiro-cli login` 세션 또는 `KIRO_API_KEY` 환경 변수를 사용합니다. 이 플러그인에는 별도의 자격 증명이 저장되지 않습니다.',
    },
  };

  var locale = 'en';
  var lastSnapshot = null;
  var busy = false;
  var channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null;
  var pending = {};

  var el = {
    badge: document.getElementById('badge'),
    labelVersion: document.getElementById('label-version'),
    labelPath: document.getElementById('label-path'),
    labelAuth: document.getElementById('label-auth'),
    labelModels: document.getElementById('label-models'),
    version: document.getElementById('version'),
    path: document.getElementById('path'),
    auth: document.getElementById('auth'),
    models: document.getElementById('models'),
    recheck: document.getElementById('recheck'),
    detail: document.getElementById('detail'),
    note: document.getElementById('note'),
    guide: document.getElementById('guide'),
    providersRow: document.getElementById('providers-row'),
    openProviders: document.getElementById('open-providers'),
    providersHint: document.getElementById('providers-hint'),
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

  function applyCopy() {
    var c = t();
    document.documentElement.lang = locale;
    el.labelVersion.textContent = c.labelVersion;
    el.labelPath.textContent = c.labelPath;
    el.labelAuth.textContent = c.labelAuth;
    el.labelModels.textContent = c.labelModels;
    el.recheck.textContent = c.recheck;
    el.openProviders.textContent = c.openProviders;
    el.providersHint.textContent = c.providersHint;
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
    el.recheck.disabled = disabled;
    el.pathSave.disabled = disabled;
    el.pathClear.disabled = disabled;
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

  function formatAuth(res, c) {
    if (!res || !res.installed) return c.unknown;
    var auth = res.auth;
    if (!auth) return c.authUnknown;
    if (auth.state === 'signed-in') {
      if (auth.method === 'api-key') return c.authApiKey;
      return auth.identity ? c.authSignedIn + ' (' + auth.identity + ')' : c.authSignedIn;
    }
    if (auth.state === 'signed-out') return c.authSignedOut;
    return c.authUnknown;
  }

  function renderSnapshot(snap) {
    var c = t();
    if (!snap) {
      el.badge.textContent = c.checking;
      el.badge.removeAttribute('data-tone');
      el.version.textContent = c.unknown;
      el.path.textContent = c.unknown;
      el.auth.textContent = c.unknown;
      el.labelModels.hidden = true;
      el.models.hidden = true;
      el.pathStatus.textContent = '';
      el.pathClear.hidden = true;
      el.note.hidden = true;
      el.detail.hidden = true;
      el.guide.hidden = true;
      return;
    }

    var res = snap.result;
    el.version.textContent = (res && res.version) ? 'v' + res.version : c.unknown;
    el.path.textContent = (res && res.path) || c.unknown;
    el.auth.textContent = formatAuth(res, c);

    if (res && res.available) {
      el.badge.textContent = c.ready;
      el.badge.setAttribute('data-tone', 'success');
      el.detail.hidden = true;
      el.guide.hidden = true;
      el.note.removeAttribute('data-tone');
      el.note.hidden = true;
      var modelsState = snap.modelsState || (snap.modelsCount > 0 ? 'ready' : 'idle');
      var modelsCount = snap.modelsCount || 0;
      if (modelsState === 'ready' && modelsCount > 0) {
        el.labelModels.hidden = false;
        el.models.hidden = false;
        el.models.textContent = c.modelsCount(modelsCount);
      } else if (modelsState === 'failed') {
        el.labelModels.hidden = false;
        el.models.hidden = false;
        el.models.textContent = c.modelsFailed;
        var failure = c.modelsFailedNote + (snap.modelsError ? ' (' + snap.modelsError + ')' : '');
        el.note.hidden = false;
        el.note.textContent = failure;
        el.note.setAttribute('data-tone', 'warning');
      } else if (modelsState === 'not-signed-in') {
        el.badge.textContent = c.signInRequired;
        el.badge.setAttribute('data-tone', 'warning');
        el.labelModels.hidden = true;
        el.models.hidden = true;
        el.note.hidden = false;
        el.note.textContent = c.authSignedOut;
        el.note.setAttribute('data-tone', 'warning');
        el.guide.hidden = false;
        el.guide.textContent = c.guideLogin;
      } else {
        // 'idle' or 'probing': the engine is usable, the model list is still being read.
        el.labelModels.hidden = false;
        el.models.hidden = false;
        el.models.textContent = c.modelsProbing;
        el.note.hidden = false;
        el.note.textContent = c.modelsProbeNote;
      }
    } else if (res && res.reason === 'not-signed-in') {
      el.badge.textContent = c.signInRequired;
      el.badge.setAttribute('data-tone', 'warning');
      el.labelModels.hidden = true;
      el.models.hidden = true;
      var signMsg = (res.messages && (res.messages[locale] || res.messages.en)) || res.message || '';
      el.note.hidden = !signMsg;
      el.note.textContent = signMsg;
      el.note.setAttribute('data-tone', 'warning');
      el.detail.hidden = true;
      el.guide.hidden = false;
      el.guide.textContent = c.guideLogin;
    } else {
      el.badge.textContent = c.unavailable;
      el.badge.setAttribute('data-tone', 'error');
      el.labelModels.hidden = true;
      el.models.hidden = true;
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
      el.guide.hidden = !(res && res.reason === 'not-installed');
      if (!el.guide.hidden) el.guide.textContent = c.guideInstall;
    }

    var isChosen = !!(res && res.source === 'chosen');
    el.pathStatus.textContent = isChosen ? c.pathChosen : c.pathAuto;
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
      fetch('/wake').catch(function () { /* best effort */ });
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

  function probeOpenSettings() {
    fetch('/harnesses/open-settings', { method: 'GET' })
      .then(function (response) {
        el.providersRow.hidden = response.status !== 405;
      })
      .catch(function () {
        el.providersRow.hidden = true;
      });
  }

  function runDetect(forceModels) {
    if (busy) return;
    setControlsDisabled(true);
    el.badge.textContent = t().checking;
    el.badge.removeAttribute('data-tone');
    sendChannelRequest(
      { type: 'detect-request', refreshModels: forceModels === true },
      'detect-ack',
      'detect-result',
    ).then(function (data) {
      setControlsDisabled(false);
      if (data && data.snapshot) {
        lastSnapshot = data.snapshot;
        renderSnapshot(lastSnapshot);
      } else {
        renderSnapshot({ ok: false, result: null, error: t().errTimeout });
      }
    });
  }

  function errorMessageFor(code, detail) {
    var c = t();
    var base = code === 'invalid-path' ? c.errInvalidPath
      : code === 'not-kiro' ? c.errNotKiro
      : code === 'not-found' ? c.errNotFound
      : code === 'not-executable' ? c.errNotExecutable
      : code === 'not-runnable' ? c.errNotRunnable
      : c.errStoreFailed;
    return detail ? base + ' (' + detail + ')' : base;
  }

  function submitPath(op, value) {
    if (busy) return;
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
    channel.onmessage = function (event) {
      var data = event && event.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'locale-changed') {
        refreshLocale();
        return;
      }
      if (data.type === 'snapshot-updated' && data.snapshot) {
        lastSnapshot = data.snapshot;
        renderSnapshot(lastSnapshot);
        return;
      }
      var entry = data.reqId && pending[data.reqId];
      if (!entry) return;
      if (data.type === entry.ackType) entry.onAck();
      else if (data.type === entry.resultType) entry.onResult(data);
    };
  }

  el.recheck.addEventListener('click', function () { runDetect(true); });
  el.openProviders.addEventListener('click', function () {
    fetch('/harnesses/open-settings', {
      method: 'POST',
      body: JSON.stringify({ id: HARNESS_ID }),
    }).catch(function () { /* fallback text hint is always visible */ });
  });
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

  probeOpenSettings();
  refreshLocale().then(function () { runDetect(false); });
})();

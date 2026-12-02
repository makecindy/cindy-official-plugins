/*
 * DeepSeek Harness - settings page.
 * Shows the detection result and asks the logic page (main.js) to check again when
 * the page opens, becomes visible again, or the user clicks "Check again".
 * Detection and publishing live in main.js; this page only displays the result.
 */
(function () {
  'use strict';

  var CHANNEL_NAME = 'dsh-acp';
  var RESEND_INTERVAL_MS = 500;
  var MAX_SENDS = 20;
  var RESULT_TIMEOUT_MS = 45000;

  var STRINGS = {
    'zh-CN': {
      checking: '检测中…',
      ready: '可以使用',
      notInstalled: '未安装',
      notRunnable: '无法运行',
      checkFailed: '检测失败',
      version: '版本',
      path: '位置',
      unsupported: '当前版本的 Cindy 还不能使用插件提供的执行引擎，请更新 Cindy。',
      notEnabled: 'Cindy 还没有启用这个执行引擎。请在插件详情中确认插件权限后再检测。',
      publishFailed: function (status) {
        return '检测结果没能同步给 Cindy' + (status ? '（HTTP ' + status + '）' : '') + '，请稍后重新检测。';
      },
      backgroundOff: '插件后台没有运行，请确认插件已启用后再检测。',
      timeout: '检测没有完成，请重新检测。',
      detectFailed: function (text) { return '无法完成检测' + (text ? '：' + text : '。'); },
      foot: 'DeepSeek 的模型由 DSH 自己的配置决定。',
      keyTitle: 'DeepSeek API Key',
      keyReading: '读取中…',
      keyMissing: '未配置',
      keyFile: '已保存',
      keyEnv: '来自环境变量',
      keyDotenv: '来自 .env 文件',
      keyUnreadable: '无法读取',
      keySave: '保存',
      keySaving: '保存中…',
      keyClear: '清除',
      keyClearing: '清除中…',
      keyPlaceholder: 'sk-…',
      keyPlaceholderReplace: '输入新的 Key 替换当前的',
      keyHelp: 'Key 保存在 DSH 自己的凭证文件（~/.dsh/.credentials.yaml）里，保存后立即生效，终端里的 dsh 也会用它。Cindy 不保存这个 Key。',
      keyHelpMissing: '还没有 Key？可以在 DeepSeek 开放平台（platform.deepseek.com）创建。',
      keyHelpEnv: '现在用的是环境变量或 .env 文件里的 Key。在这里保存的 Key 会优先使用。',
      keySaved: '已保存，从下一条消息开始生效。',
      keyCleared: '已清除。',
      keyClearedFallback: '已清除保存的 Key，现在用的是环境变量或 .env 文件里的 Key。',
      keyInvalid: 'Key 不能为空，也不能包含空格。',
      keyStoreFailed: function (detail) { return '没能读写 DSH 的凭证文件' + (detail ? '：' + detail : '。'); },
      keyWorkerFailed: '插件后台没有响应，请稍后重试。',
      keyUnsupported: '这个版本的 DSH 不支持在这里设置 Key，请按 DSH 自己的说明配置。',
      keyTimeout: '操作没有完成，请重试。',
    },
    en: {
      checking: 'Checking…',
      ready: 'Ready',
      notInstalled: 'Not installed',
      notRunnable: 'Can’t run',
      checkFailed: 'Check failed',
      version: 'Version',
      path: 'Location',
      unsupported: 'This version of Cindy can’t use engines provided by plugins yet. Update Cindy to use DeepSeek Harness.',
      notEnabled: 'Cindy hasn’t enabled this engine yet. Review the plugin’s permissions in its details, then check again.',
      publishFailed: function (status) {
        return 'The result couldn’t be shared with Cindy' + (status ? ' (HTTP ' + status + ')' : '') + '. Try checking again later.';
      },
      backgroundOff: 'The plugin isn’t running in the background. Make sure it’s enabled, then check again.',
      timeout: 'The check didn’t finish. Try again.',
      detectFailed: function (text) { return 'Couldn’t check' + (text ? ': ' + text : '.'); },
      foot: 'DeepSeek models come from DSH’s own configuration.',
      keyTitle: 'DeepSeek API key',
      keyReading: 'Reading…',
      keyMissing: 'Not set',
      keyFile: 'Saved',
      keyEnv: 'From an environment variable',
      keyDotenv: 'From a .env file',
      keyUnreadable: 'Couldn’t read',
      keySave: 'Save',
      keySaving: 'Saving…',
      keyClear: 'Clear',
      keyClearing: 'Clearing…',
      keyPlaceholder: 'sk-…',
      keyPlaceholderReplace: 'Enter a new key to replace the current one',
      keyHelp: 'The key is saved in DSH’s own credential file (~/.dsh/.credentials.yaml). It takes effect right away, and dsh in your terminal uses it too. Cindy doesn’t store it.',
      keyHelpMissing: 'No key yet? Create one on the DeepSeek Platform (platform.deepseek.com).',
      keyHelpEnv: 'DSH is using a key from an environment variable or a .env file. A key saved here takes priority.',
      keySaved: 'Saved. It applies from your next message.',
      keyCleared: 'Cleared.',
      keyClearedFallback: 'The saved key was cleared. DSH now uses the key from an environment variable or a .env file.',
      keyInvalid: 'The key can’t be empty or contain spaces.',
      keyStoreFailed: function (detail) { return 'Couldn’t read or write DSH’s credential file' + (detail ? ': ' + detail : '.'); },
      keyWorkerFailed: 'The plugin’s background process didn’t respond. Try again later.',
      keyUnsupported: 'This version of DSH can’t have its key set here. Set it up as described in DSH’s own instructions.',
      keyTimeout: 'That didn’t finish. Try again.',
    },
  };

  /** The "dsh location" section, in all four plugin languages (other host languages use English). */
  var PATH_STRINGS = {
    'zh-CN': {
      title: 'dsh 位置',
      auto: '自动查找',
      chosen: '使用你指定的路径',
      placeholder: '粘贴 dsh 的完整路径',
      use: '使用',
      checking: '检查中…',
      clear: '恢复自动查找',
      clearing: '恢复中…',
      help: '已经装了 dsh，这里却没找到？在终端运行 which dsh（Windows 上运行 where dsh），把显示的路径粘贴到这里。插件会先运行 dsh --version 确认能用，再改用它。',
      helpChosen: '现在使用你指定的 dsh。恢复自动查找后，优先使用从官方安装的版本，其次是在这台电脑上找到的 dsh。',
      saved: '已改用这个 dsh。',
      cleared: '已恢复自动查找。',
      broken: '你指定的 dsh 现在无法使用。请重新指定路径，或恢复自动查找。',
      'invalid-path': '请输入 dsh 的完整路径（macOS 和 Linux 以 / 或 ~ 开头，Windows 以盘符开头）。',
      'not-found': '这个位置找不到 dsh。',
      'not-dsh': '这不是 dsh。请填写名为 dsh 的文件（Windows 上是 dsh.cmd 或 dsh.exe），或它所在的文件夹。',
      'not-executable': '这个 dsh 文件没有运行权限。',
      'not-runnable': function (detail) { return '运行 dsh --version 失败' + (detail ? '：' + detail : '。'); },
      'store-failed': function (detail) { return '没能保存设置' + (detail ? '：' + detail : '。'); },
      'worker-failed': '插件后台没有响应，请稍后重试。',
      timeout: '操作没有完成，请重试。',
    },
    en: {
      title: 'dsh location',
      auto: 'Found automatically',
      chosen: 'Chosen by you',
      placeholder: 'Paste the full path to dsh',
      use: 'Use',
      checking: 'Checking…',
      clear: 'Find automatically',
      clearing: 'Switching…',
      help: 'Installed dsh but it isn’t found here? Run which dsh in a terminal (where dsh on Windows) and paste the path here. The plugin runs dsh --version to make sure it works before switching to it.',
      helpChosen: 'The dsh you chose is in use. When you switch back to finding it automatically, the copy installed from the official source comes first, then any dsh found on this computer.',
      saved: 'Now using this dsh.',
      cleared: 'dsh is found automatically again.',
      broken: 'The dsh you chose can’t be used right now. Enter its path again, or switch back to finding it automatically.',
      'invalid-path': 'Enter the full path to dsh (starting with / or ~ on macOS and Linux, or a drive letter on Windows).',
      'not-found': 'No dsh was found at that location.',
      'not-dsh': 'That isn’t dsh. Enter the file named dsh (dsh.cmd or dsh.exe on Windows) or the folder that contains it.',
      'not-executable': 'That dsh file isn’t allowed to run (no execute permission).',
      'not-runnable': function (detail) { return 'dsh --version didn’t run' + (detail ? ': ' + detail : '.'); },
      'store-failed': function (detail) { return 'Couldn’t save the setting' + (detail ? ': ' + detail : '.'); },
      'worker-failed': 'The plugin’s background process didn’t respond. Try again later.',
      timeout: 'That didn’t finish. Try again.',
    },
    ja: {
      title: 'dsh の場所',
      auto: '自動検出',
      chosen: '指定したパスを使用',
      placeholder: 'dsh のフルパスを貼り付け',
      use: '使用',
      checking: '確認中…',
      clear: '自動検出に戻す',
      clearing: '切り替え中…',
      help: 'dsh をインストール済みなのにここで見つからない場合は、ターミナルで which dsh（Windows では where dsh）を実行し、表示されたパスをここに貼り付けてください。プラグインは dsh --version で動作を確認してから切り替えます。',
      helpChosen: '指定した dsh を使用しています。自動検出に戻すと、公式ソースからインストールしたものが優先され、次にこのコンピューターで見つかった dsh が使われます。',
      saved: 'この dsh に切り替えました。',
      cleared: '自動検出に戻しました。',
      broken: '指定した dsh を現在使用できません。パスを指定し直すか、自動検出に戻してください。',
      'invalid-path': 'dsh のフルパスを入力してください（macOS と Linux では / または ~、Windows ではドライブ文字から始まるパス）。',
      'not-found': 'この場所に dsh が見つかりません。',
      'not-dsh': 'これは dsh ではありません。dsh という名前のファイル（Windows では dsh.cmd または dsh.exe）か、それを含むフォルダーを指定してください。',
      'not-executable': 'この dsh ファイルには実行権限がありません。',
      'not-runnable': function (detail) { return 'dsh --version を実行できませんでした' + (detail ? '：' + detail : '。'); },
      'store-failed': function (detail) { return '設定を保存できませんでした' + (detail ? '：' + detail : '。'); },
      'worker-failed': 'プラグインのバックグラウンド処理が応答しません。しばらくしてからもう一度お試しください。',
      timeout: '完了しませんでした。もう一度お試しください。',
    },
    ko: {
      title: 'dsh 위치',
      auto: '자동 검색',
      chosen: '직접 지정한 경로 사용',
      placeholder: 'dsh 전체 경로 붙여넣기',
      use: '사용',
      checking: '확인 중…',
      clear: '자동 검색으로 되돌리기',
      clearing: '전환 중…',
      help: 'dsh를 설치했는데 여기서 찾지 못하나요? 터미널에서 which dsh(Windows에서는 where dsh)를 실행하고 표시된 경로를 여기에 붙여넣으세요. 플러그인이 dsh --version으로 실행되는지 확인한 뒤 전환합니다.',
      helpChosen: '직접 지정한 dsh를 사용하고 있습니다. 자동 검색으로 되돌리면 공식 소스에서 설치한 버전을 먼저 사용하고, 그다음 이 컴퓨터에서 찾은 dsh를 사용합니다.',
      saved: '이 dsh로 전환했습니다.',
      cleared: '자동 검색으로 되돌렸습니다.',
      broken: '지정한 dsh를 지금 사용할 수 없습니다. 경로를 다시 지정하거나 자동 검색으로 되돌리세요.',
      'invalid-path': 'dsh 전체 경로를 입력하세요(macOS와 Linux는 / 또는 ~, Windows는 드라이브 문자로 시작).',
      'not-found': '이 위치에서 dsh를 찾을 수 없습니다.',
      'not-dsh': 'dsh가 아닙니다. 이름이 dsh인 파일(Windows에서는 dsh.cmd 또는 dsh.exe)이나 그 파일이 있는 폴더를 지정하세요.',
      'not-executable': '이 dsh 파일에는 실행 권한이 없습니다.',
      'not-runnable': function (detail) { return 'dsh --version을 실행하지 못했습니다' + (detail ? ': ' + detail : '.'); },
      'store-failed': function (detail) { return '설정을 저장하지 못했습니다' + (detail ? ': ' + detail : '.'); },
      'worker-failed': '플러그인 백그라운드 프로세스가 응답하지 않습니다. 잠시 후 다시 시도하세요.',
      timeout: '완료되지 않았습니다. 다시 시도하세요.',
    },
  };

  var locale = 'en';
  var t = STRINGS.en;
  var tp = PATH_STRINGS.en;
  /** Last path operation: { op, reqId, acked, sends, resend, deadline } while it runs. */
  var pathPending = null;
  var pathNote = null;
  var channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null;
  var renderMaintenance = window.createCliMaintenance(channel, requestDetect, 'recheck');
  var snapshot = null;
  var error = null;
  var pending = null;
  /** Last key status from the worker: { supported, configured, source?, writable } or { supported: false, reason }. */
  var keyStatus = null;
  var keyPending = null;
  var keyNote = null;

  function $(id) {
    return document.getElementById(id);
  }

  function show(id, visible) {
    $(id).hidden = !visible;
  }

  function loadLocale() {
    return fetch('/app-context')
      .then(function (response) { return response.ok ? response.json() : null; })
      .then(function (body) {
        var context = body && body.context;
        var value = context && (context.uiLocale || context.locale);
        locale = Object.prototype.hasOwnProperty.call(PATH_STRINGS, value) ? value : 'en';
      })
      .catch(function () { /* keep the current language */ })
      .then(function () {
        // Older parts of this page have zh-CN and English only; the dsh location has all four.
        t = STRINGS[locale] || STRINGS.en;
        tp = PATH_STRINGS[locale];
        document.documentElement.lang = locale;
        render();
      });
  }

  function wake() {
    return fetch('/wake')
      .then(function (response) { return response.ok ? response.json() : null; })
      .then(function (body) { return body && typeof body.state === 'string' ? body.state : null; })
      .catch(function () { return null; });
  }

  function noteFor(currentError, publish) {
    if (currentError) {
      if (currentError.key === 'detectFailed') return t.detectFailed(currentError.text);
      return t[currentError.key];
    }
    if (!publish || publish.status === 'published') return '';
    if (publish.status === 'unsupported') return t.unsupported;
    if (publish.status === 'not-enabled') return t.notEnabled;
    return t.publishFailed(publish.httpStatus);
  }

  function render() {
    var result = snapshot && snapshot.result;
    renderMaintenance(error ? null : result, locale, !!pending);
    var badge = $('badge');
    var label = t.checking;
    var tone = 'neutral';
    if (result) {
      if (result.available) {
        label = t.ready;
        tone = 'success';
      } else if (result.reason === 'not-runnable') {
        label = t.notRunnable;
        tone = 'error';
      } else {
        label = t.notInstalled;
      }
    } else if (!pending && error) {
      label = t.checkFailed;
      tone = 'error';
    }
    badge.textContent = label;
    badge.setAttribute('data-tone', tone);

    var hasPath = Boolean(result && result.path);
    $('label-version').textContent = t.version;
    $('version').textContent = (result && result.version) || '—';
    $('label-path').textContent = t.path;
    $('path').textContent = (result && result.path) || '';
    show('label-path', hasPath);
    show('path', hasPath);

    var needsInstall = Boolean(result && !result.available);

    $('detail').textContent = (result && !result.available && result.detail) || '';
    show('detail', Boolean(needsInstall && result.detail));

    var note = noteFor(error, snapshot && snapshot.publish);
    $('note').textContent = note || '';
    $('note').setAttribute('data-tone', error ? 'error' : 'neutral');
    show('note', Boolean(note));

    $('foot').textContent = t.foot;
    renderPath();
    renderKey();
  }

  /** Where dsh comes from, with the box to enter a path that automatic search misses. */
  function renderPath() {
    var result = snapshot && snapshot.result;
    var chosen = Boolean(result && result.source === 'chosen');
    var broken = Boolean(chosen && !result.available);
    $('path-title').textContent = tp.title;
    $('path-mode').textContent = result ? (chosen ? tp.chosen : tp.auto) : '';
    $('path-mode').setAttribute('data-tone', broken ? 'error' : 'neutral');
    var busy = Boolean(pathPending);
    var input = $('path-input');
    input.disabled = busy;
    input.placeholder = tp.placeholder;
    input.setAttribute('aria-label', tp.title);
    $('path-use').textContent = pathPending && pathPending.op === 'set' ? tp.checking : tp.use;
    $('path-use').disabled = busy;
    $('path-clear').textContent = pathPending && pathPending.op === 'clear' ? tp.clearing : tp.clear;
    $('path-clear').disabled = busy;
    show('path-clear', chosen);
    $('path-help').textContent = chosen ? tp.helpChosen : tp.help;
    // A failed attempt explains itself; otherwise a chosen dsh that stopped working outranks an
    // older "Now using this dsh".
    var failed = pathNote && pathNote.tone === 'error';
    var note = failed ? pathNote : broken && !busy ? { text: tp.broken, tone: 'error' } : pathNote;
    $('path-note').textContent = note ? note.text : '';
    $('path-note').setAttribute('data-tone', note && note.tone === 'error' ? 'error' : 'neutral');
    show('path-note', Boolean(note));
  }

  function pathFailureText(result) {
    var text = tp[result && result.error] || tp['worker-failed'];
    return typeof text === 'function' ? text(result.detail) : text;
  }

  function settlePath(state, message, errorKey) {
    if (pathPending !== state) return;
    pathPending = null;
    clearInterval(state.resend);
    clearTimeout(state.deadline);
    var result = message && message.result;
    if (!result) {
      pathNote = { text: tp[errorKey], tone: 'error' };
    } else if (!result.ok) {
      pathNote = { text: pathFailureText(result), tone: 'error' };
    } else {
      if (state.op === 'set') $('path-input').value = '';
      pathNote = { text: state.op === 'set' ? tp.saved : tp.cleared, tone: 'neutral' };
      if (message.snapshot && typeof message.snapshot === 'object') {
        snapshot = message.snapshot.result || !snapshot ? message.snapshot : snapshot;
        error = message.snapshot.ok ? null : { key: 'detectFailed', text: message.snapshot.error };
      }
    }
    render();
    if (result && result.ok && snapshot && snapshot.result && snapshot.result.available) requestKey('status');
  }

  /** Same bounded resend-until-acknowledged handshake as detection; `value` only for 'set'. */
  function requestPath(op, value) {
    if (pathPending) return;
    var state = {
      reqId: 'p' + crypto.randomUUID(),
      op: op,
      acked: false,
      sends: 0,
      resend: null,
      deadline: null,
    };
    pathPending = state;
    pathNote = null;
    renderPath();
    if (!channel) {
      settlePath(state, null, 'worker-failed');
      return;
    }
    state.deadline = setTimeout(function () { settlePath(state, null, 'timeout'); }, RESULT_TIMEOUT_MS);
    var send = function () {
      if (pathPending !== state || state.acked) return;
      if (state.sends >= MAX_SENDS) {
        settlePath(state, null, 'worker-failed');
        return;
      }
      state.sends += 1;
      var message = { type: 'path-request', reqId: state.reqId, op: op };
      if (op === 'set') message.path = value;
      channel.postMessage(message);
    };
    wake().then(function (wakeState) {
      if (pathPending !== state) return;
      if (wakeState === 'off' || wakeState === 'fused') {
        settlePath(state, null, 'worker-failed');
        return;
      }
      send();
      state.resend = setInterval(send, RESEND_INTERVAL_MS);
    });
  }

  function keyStatusLabel() {
    if (!keyStatus) return { text: t.keyReading, tone: 'neutral' };
    if (keyStatus.supported === false) return { text: t.keyUnreadable, tone: 'neutral' };
    if (!keyStatus.configured) return { text: t.keyMissing, tone: 'warning' };
    if (keyStatus.source === 'file') return { text: t.keyFile, tone: 'success' };
    if (keyStatus.source === 'env') return { text: t.keyEnv, tone: 'success' };
    return { text: t.keyDotenv, tone: 'success' };
  }

  /** The key section exists only once dsh was found; the key itself is never shown. */
  function renderKey() {
    var available = Boolean(snapshot && snapshot.result && snapshot.result.available);
    show('key-section', available);
    if (!available) return;
    $('key-title').textContent = t.keyTitle;
    var label = keyStatusLabel();
    $('key-status').textContent = label.text;
    $('key-status').setAttribute('data-tone', label.tone);
    var unsupported = Boolean(keyStatus && keyStatus.supported === false);
    show('key-form', !unsupported);
    var busy = Boolean(keyPending);
    var input = $('key-input');
    input.disabled = busy;
    input.placeholder = keyStatus && keyStatus.configured ? t.keyPlaceholderReplace : t.keyPlaceholder;
    input.setAttribute('aria-label', t.keyTitle);
    $('key-save').textContent = keyPending && keyPending.op === 'set' ? t.keySaving : t.keySave;
    $('key-save').disabled = busy;
    $('key-clear').textContent = keyPending && keyPending.op === 'clear' ? t.keyClearing : t.keyClear;
    $('key-clear').disabled = busy;
    show('key-clear', Boolean(keyStatus && keyStatus.source === 'file'));
    var help = unsupported ? t.keyUnsupported : t.keyHelp;
    if (!unsupported && keyStatus) {
      if (!keyStatus.configured) help += ' ' + t.keyHelpMissing;
      else if (keyStatus.source !== 'file') help += ' ' + t.keyHelpEnv;
    }
    $('key-help').textContent = help;
    $('key-note').textContent = keyNote ? keyNote.text : '';
    $('key-note').setAttribute('data-tone', keyNote && keyNote.tone === 'error' ? 'error' : 'neutral');
    show('key-note', Boolean(keyNote));
  }

  function keyFailureText(result) {
    if (result.error === 'invalid-key') return t.keyInvalid;
    if (result.error === 'store-failed') return t.keyStoreFailed(result.detail);
    return t.keyWorkerFailed;
  }

  function settleKey(state, result, errorKey) {
    if (keyPending !== state) return;
    keyPending = null;
    clearInterval(state.resend);
    clearTimeout(state.deadline);
    if (!result) {
      keyNote = { text: t[errorKey], tone: 'error' };
    } else if (result.supported === false) {
      keyStatus = result;
      keyNote = null;
    } else if (result.error) {
      // Keep the last known status; only this attempt failed.
      keyNote = { text: keyFailureText(result), tone: 'error' };
    } else {
      keyStatus = result;
      if (state.op === 'set') {
        $('key-input').value = '';
        keyNote = { text: t.keySaved, tone: 'neutral' };
      } else if (state.op === 'clear') {
        keyNote = { text: result.configured ? t.keyClearedFallback : t.keyCleared, tone: 'neutral' };
      }
    }
    renderKey();
  }

  /** Same bounded resend-until-acknowledged handshake as detection; `key` only for 'set'. */
  function requestKey(op, key) {
    if (keyPending) return;
    var state = {
      reqId: 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10),
      op: op,
      acked: false,
      sends: 0,
      resend: null,
      deadline: null,
    };
    keyPending = state;
    if (op !== 'status') keyNote = null;
    renderKey();
    if (!channel) {
      settleKey(state, null, 'keyWorkerFailed');
      return;
    }
    state.deadline = setTimeout(function () { settleKey(state, null, 'keyTimeout'); }, RESULT_TIMEOUT_MS);
    var send = function () {
      if (keyPending !== state || state.acked) return;
      if (state.sends >= MAX_SENDS) {
        settleKey(state, null, 'keyWorkerFailed');
        return;
      }
      state.sends += 1;
      var message = { type: 'key-request', reqId: state.reqId, op: op };
      if (op === 'set') message.key = key;
      channel.postMessage(message);
    };
    wake().then(function (wakeState) {
      if (keyPending !== state) return;
      if (wakeState === 'off' || wakeState === 'fused') {
        settleKey(state, null, 'keyWorkerFailed');
        return;
      }
      send();
      state.resend = setInterval(send, RESEND_INTERVAL_MS);
    });
  }

  function settle(state, nextSnapshot, errorKey) {
    if (pending !== state) return;
    pending = null;
    clearInterval(state.resend);
    clearTimeout(state.deadline);
    if (nextSnapshot) {
      snapshot = nextSnapshot.result || !snapshot ? nextSnapshot : { ...snapshot, checkedAt: nextSnapshot.checkedAt };
      error = nextSnapshot.ok ? null : { key: 'detectFailed', text: nextSnapshot.error };
    } else {
      error = { key: errorKey };
    }
    render();
    // Each check also re-reads where the key comes from (it may have been set in a terminal).
    if (snapshot && snapshot.result && snapshot.result.available) requestKey('status');
  }

  function requestDetect() {
    if (pending) return;
    var state = {
      reqId: 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10),
      acked: false,
      sends: 0,
      resend: null,
      deadline: null,
    };
    pending = state;
    render();
    if (!channel) {
      settle(state, null, 'backgroundOff');
      return;
    }
    state.deadline = setTimeout(function () { settle(state, null, 'timeout'); }, RESULT_TIMEOUT_MS);
    var send = function () {
      if (pending !== state || state.acked) return;
      if (state.sends >= MAX_SENDS) {
        settle(state, null, 'backgroundOff');
        return;
      }
      state.sends += 1;
      channel.postMessage({ type: 'detect-request', reqId: state.reqId });
    };
    // The logic page is resident, but wake it in case it was restarted; /wake is idempotent.
    wake().then(function (wakeState) {
      if (pending !== state) return;
      if (wakeState === 'off' || wakeState === 'fused') {
        settle(state, null, 'backgroundOff');
        return;
      }
      send();
      // Bounded resend until main.js acknowledges (it may still be loading); not polling.
      state.resend = setInterval(send, RESEND_INTERVAL_MS);
    });
  }

  if (channel) {
    channel.onmessage = function (event) {
      var data = event && event.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'detect-ack') {
        if (pending && data.reqId === pending.reqId) {
          pending.acked = true;
          clearInterval(pending.resend);
        }
        return;
      }
      if (data.type === 'detect-result' && data.snapshot && typeof data.snapshot === 'object') {
        if (pending && data.reqId === pending.reqId) {
          settle(pending, data.snapshot);
        } else if (!pending && data.snapshot.result) {
          // Another open settings view asked; its fresh result is valid here too.
          snapshot = data.snapshot;
          error = data.snapshot.ok ? null : { key: 'detectFailed', text: data.snapshot.error };
          render();
        }
        return;
      }
      if (data.type === 'key-ack') {
        if (keyPending && data.reqId === keyPending.reqId) {
          keyPending.acked = true;
          clearInterval(keyPending.resend);
        }
        return;
      }
      if (data.type === 'key-result' && data.result && typeof data.result === 'object') {
        if (keyPending && data.reqId === keyPending.reqId) settleKey(keyPending, data.result);
        return;
      }
      if (data.type === 'path-ack') {
        if (pathPending && data.reqId === pathPending.reqId) {
          pathPending.acked = true;
          clearInterval(pathPending.resend);
        }
        return;
      }
      if (data.type === 'path-result' && data.result && typeof data.result === 'object') {
        if (pathPending && data.reqId === pathPending.reqId) settlePath(pathPending, data);
        return;
      }
      if (data.type === 'locale-changed') loadLocale();
    };
  }

  $('key-form').addEventListener('submit', function (event) {
    event.preventDefault();
    var value = $('key-input').value.trim();
    if (!value || /\s/.test(value)) {
      keyNote = { text: t.keyInvalid, tone: 'error' };
      renderKey();
      return;
    }
    requestKey('set', value);
  });
  $('key-clear').addEventListener('click', function () { requestKey('clear'); });
  $('path-form').addEventListener('submit', function (event) {
    event.preventDefault();
    var value = $('path-input').value.trim();
    if (!value) {
      pathNote = { text: tp['invalid-path'], tone: 'error' };
      renderPath();
      return;
    }
    requestPath('set', value);
  });
  $('path-clear').addEventListener('click', function () { requestPath('clear'); });

  loadLocale().then(requestDetect);
})();

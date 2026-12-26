(function () {
  'use strict';

  var CHANNEL_NAME = 'kiro-acp';
  var HARNESS_ID = 'kiro';
  var ACK_RETRY_MS = 400;
  var ACK_MAX_ATTEMPTS = 8;
  var RESULT_TIMEOUT_MS = 32000;
  var USAGE_RESULT_TIMEOUT_MS = 60000;
  var CLI_CHECK_PAGE_TIMEOUT_MS = 45000;
  var ENGINE_MODE_TIMEOUT_MS = 10000;
  var ENGINE_MODES = ['auto', 'v3', 'v2'];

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
      usageTitle: 'Credits & quota',
      usageRefresh: 'Refresh credits',
      usageRefreshing: 'Checking credits…',
      usageEmpty: 'Click "Refresh credits" to query your current Kiro plan balance.',
      usageError: 'Could not load Kiro credit balance.',
      usageStale: 'Showing cached balance (latest refresh failed).',
      usageReset: function (date) { return 'Resets on ' + date; },
      usageRemaining: function (rem, total, pct) { return rem + ' / ' + total + ' credits left (' + pct + '%)'; },
      engineTitle: 'Engine mode',
      engineStatus: 'New tasks only',
      engineAuto: 'Auto (prefer v3)',
      engineV3: 'v3 engine',
      engineV2: 'v2 engine',
      engineHelp: 'Applies to new tasks only. Remote workspaces require v3 and will not start in v2 mode.',
      engineSaving: 'Saving…',
      engineSaved: 'Saved. New tasks will use this mode.',
      engineError: 'Could not save engine mode.',
      engineInvalid: 'Unsupported engine mode.',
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
      diagTitle: 'Health diagnostics',
      diagDesc: 'Checks the local kiro-cli version, sign-in state, cached credit status, runtime, and proxy settings. The report is sanitized (no email addresses, paths, or credentials) and can be copied for support.',
      diagRun: 'Run diagnostics',
      diagRunning: 'Running diagnostics…',
      diagCopy: 'Copy report',
      diagCopied: 'Sanitized diagnostic report copied.',
      diagCopyFailed: 'Could not copy automatically. Select the report text below to copy it.',
      diagDone: function (passed, total) { return 'Diagnostics complete (' + passed + '/' + total + ' checks passed).'; },
      diagFailed: function (detail) { return detail ? 'Diagnostics failed: ' + detail : 'Diagnostics failed.'; },
      cliTitle: 'CLI updates',
      cliDesc: 'Check for a newer kiro-cli and run an in-place update only when you click. Running tasks and their kiro-cli processes are not interrupted.',
      checkUpdate: 'Check for updates',
      checkingUpdate: 'Checking for updates…',
      runUpdate: function (version) { return 'Update to v' + version; },
      runUpdateGeneric: 'Update kiro-cli',
      updatingCli: 'Updating kiro-cli…',
      cancelUpdate: 'Cancel',
      cancellingUpdate: 'Cancelling…',
      cliUpToDate: function (version) { return 'kiro-cli is up to date' + (version ? ' (v' + version + ')' : '') + '.'; },
      cliNewerAvailable: function (current, latest) { return 'Update available: ' + (current ? 'v' + current : '?') + ' → v' + latest; },
      cliUpdated: function (version) { return 'kiro-cli updated to v' + version + '.'; },
      cliCancelled: 'Operation cancelled.',
      cliMissingHint: function (cmd) { return 'kiro-cli is not installed. Install it first: ' + cmd; },
      cliManualUpdate: function (url, cmd) { return 'In-place update is not supported for this installation. Update manually from ' + url + ' or run: ' + cmd; },
      cliError: function (detail) { return detail ? 'CLI update failed: ' + detail : 'CLI update failed.'; },
      cliLogLabel: 'CLI update log',
      languageLabel: 'Language',
      languageAuto: 'Auto',
      languageZhCN: '中文',
      languageEn: 'EN',
      languageJa: '日本語',
      languageKo: '한국어',
      foot: 'Kiro Harness uses your local kiro-cli login session. No credentials are stored in this plugin.',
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
      usageTitle: '额度和余量',
      usageRefresh: '刷新额度',
      usageRefreshing: '正在查询额度…',
      usageEmpty: '点击「刷新额度」即可查询当前 Kiro 套餐与赠送额度余量。',
      usageError: '暂时无法读取 Kiro 额度余量。',
      usageStale: '当前显示缓存结果（最新刷新失败）。',
      usageReset: function (date) { return '重置日期：' + date; },
      usageRemaining: function (rem, total, pct) { return '剩余 ' + rem + ' / ' + total + ' 额度（' + pct + '%）'; },
      engineTitle: '引擎模式',
      engineStatus: '仅新任务生效',
      engineAuto: '自动（优先 v3）',
      engineV3: 'v3 引擎',
      engineV2: 'v2 引擎',
      engineHelp: '仅影响新任务。远程工作区需要 v3，选择 v2 时会被拒绝启动。',
      engineSaving: '正在保存…',
      engineSaved: '已保存，新任务将使用该模式。',
      engineError: '保存引擎模式失败。',
      engineInvalid: '不支持该引擎模式。',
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
      diagTitle: '健康诊断',
      diagDesc: '检查本机 kiro-cli 版本、登录状态、额度缓存、运行环境与代理设置。报告已自动脱敏（不含邮箱、路径或凭据），可直接复制用于报障。',
      diagRun: '运行诊断',
      diagRunning: '正在诊断…',
      diagCopy: '复制报告',
      diagCopied: '已复制脱敏诊断报告。',
      diagCopyFailed: '无法自动复制，请手动选中下方报告文本复制。',
      diagDone: function (passed, total) { return '诊断完成（' + passed + '/' + total + ' 项通过）。'; },
      diagFailed: function (detail) { return detail ? '诊断失败：' + detail : '诊断失败。'; },
      cliTitle: 'CLI 更新',
      cliDesc: '检查 kiro-cli 是否有新版本，且只在你点击后原地升级。不会中断正在运行的任务或其 kiro-cli 进程。',
      checkUpdate: '检查更新',
      checkingUpdate: '正在检查更新…',
      runUpdate: function (version) { return '升级到 v' + version; },
      runUpdateGeneric: '升级 kiro-cli',
      updatingCli: '正在升级 kiro-cli…',
      cancelUpdate: '取消',
      cancellingUpdate: '正在取消…',
      cliUpToDate: function (version) { return 'kiro-cli 已是最新版本' + (version ? '（v' + version + '）' : '') + '。'; },
      cliNewerAvailable: function (current, latest) { return '发现新版本：' + (current ? 'v' + current : '?') + ' → v' + latest; },
      cliUpdated: function (version) { return 'kiro-cli 已升级至 v' + version + '。'; },
      cliCancelled: '已取消操作。',
      cliMissingHint: function (cmd) { return '尚未安装 kiro-cli，请先安装：' + cmd; },
      cliManualUpdate: function (url, cmd) { return '当前安装方式不支持原地升级，请从 ' + url + ' 手动更新，或运行：' + cmd; },
      cliError: function (detail) { return detail ? 'CLI 更新失败：' + detail : 'CLI 更新失败。'; },
      cliLogLabel: 'CLI 更新日志',
      languageLabel: '语言',
      languageAuto: '自动',
      languageZhCN: '中文',
      languageEn: 'EN',
      languageJa: '日本語',
      languageKo: '한국어',
      foot: 'Kiro Harness 直接使用本机 `kiro-cli login` 登录会话，插件本身不保存任何凭证。',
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
      usageTitle: 'クレジットと残高',
      usageRefresh: '残高を更新',
      usageRefreshing: '残高を確認中…',
      usageEmpty: '「残高を更新」をクリックすると現在の Kiro プラン残高を取得します。',
      usageError: 'Kiro クレジット残高を取得できませんでした。',
      usageStale: 'キャッシュ済み残高を表示中（最新の更新に失敗しました）。',
      usageReset: function (date) { return 'リセット日: ' + date; },
      usageRemaining: function (rem, total, pct) { return '残り ' + rem + ' / ' + total + ' クレジット (' + pct + '%)'; },
      engineTitle: 'エンジンモード',
      engineStatus: '新規タスクのみ',
      engineAuto: '自動（v3 を優先）',
      engineV3: 'v3 エンジン',
      engineV2: 'v2 エンジン',
      engineHelp: '新規タスクにのみ適用されます。リモートワークスペースは v3 が必要で、v2 では起動を拒否します。',
      engineSaving: '保存中…',
      engineSaved: '保存しました。新しいタスクはこのモードを使用します。',
      engineError: 'エンジンモードを保存できませんでした。',
      engineInvalid: 'サポートされていないエンジンモードです。',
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
      diagTitle: 'ヘルス診断',
      diagDesc: 'ローカルの kiro-cli バージョン、サインイン状態、クレジットキャッシュ、実行環境、プロキシ設定を確認します。レポートは自動でマスクされ（メール、パス、認証情報を含みません）、サポート用にコピーできます。',
      diagRun: '診断を実行',
      diagRunning: '診断中…',
      diagCopy: 'レポートをコピー',
      diagCopied: 'マスク済みの診断レポートをコピーしました。',
      diagCopyFailed: '自動でコピーできませんでした。下のレポートテキストを選択してコピーしてください。',
      diagDone: function (passed, total) { return '診断完了（' + passed + '/' + total + ' 項目が正常）。'; },
      diagFailed: function (detail) { return detail ? '診断に失敗しました: ' + detail : '診断に失敗しました。'; },
      cliTitle: 'CLI の更新',
      cliDesc: 'kiro-cli の新しいバージョンを確認し、クリックした場合のみインプレース更新を実行します。実行中のタスクや kiro-cli プロセスは中断しません。',
      checkUpdate: '更新を確認',
      checkingUpdate: '更新を確認中…',
      runUpdate: function (version) { return 'v' + version + ' に更新'; },
      runUpdateGeneric: 'kiro-cli を更新',
      updatingCli: 'kiro-cli を更新中…',
      cancelUpdate: 'キャンセル',
      cancellingUpdate: 'キャンセル中…',
      cliUpToDate: function (version) { return 'kiro-cli は最新です' + (version ? '（v' + version + '）' : '') + '。'; },
      cliNewerAvailable: function (current, latest) { return '更新が利用可能です：' + (current ? 'v' + current : '?') + ' → v' + latest; },
      cliUpdated: function (version) { return 'kiro-cli を v' + version + ' に更新しました。'; },
      cliCancelled: '操作をキャンセルしました。',
      cliMissingHint: function (cmd) { return 'kiro-cli がインストールされていません。先にインストールしてください：' + cmd; },
      cliManualUpdate: function (url, cmd) { return 'このインストールではインプレース更新を利用できません。' + url + ' から手動で更新するか、次を実行してください：' + cmd; },
      cliError: function (detail) { return detail ? 'CLI の更新に失敗しました：' + detail : 'CLI の更新に失敗しました。'; },
      cliLogLabel: 'CLI 更新ログ',
      languageLabel: '言語',
      languageAuto: '自動',
      languageZhCN: '中文',
      languageEn: 'EN',
      languageJa: '日本語',
      languageKo: '한국어',
      foot: 'Kiro Harness はローカルの `kiro-cli login` セッションを使用します。このプラグインには認証情報を保存しません。',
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
      usageTitle: '크레딧 및 잔액',
      usageRefresh: '잔액 새로고침',
      usageRefreshing: '잔액 확인 중…',
      usageEmpty: '"잔액 새로고침"을 클릭하면 현재 Kiro 플랜 잔액을 조회합니다.',
      usageError: 'Kiro 크레딧 잔액을 불러올 수 없습니다.',
      usageStale: '캐시된 잔액을 표시 중입니다(최근 새로고침 실패).',
      usageReset: function (date) { return '초기화 날짜: ' + date; },
      usageRemaining: function (rem, total, pct) { return '남은 크레딧 ' + rem + ' / ' + total + ' (' + pct + '%)'; },
      engineTitle: '엔진 모드',
      engineStatus: '새 작업에만 적용',
      engineAuto: '자동(v3 우선)',
      engineV3: 'v3 엔진',
      engineV2: 'v2 엔진',
      engineHelp: '새 작업에만 적용됩니다. 원격 작업 공간은 v3가 필요하며 v2에서는 시작을 거부합니다.',
      engineSaving: '저장 중…',
      engineSaved: '저장했습니다. 새 작업은 이 모드를 사용합니다.',
      engineError: '엔진 모드를 저장하지 못했습니다.',
      engineInvalid: '지원되지 않는 엔진 모드입니다.',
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
      diagTitle: '상태 진단',
      diagDesc: '로컬 kiro-cli 버전, 로그인 상태, 크레딧 캐시, 실행 환경 및 프록시 설정을 확인합니다. 보고서는 자동으로 마스킹되어(이메일, 경로, 자격 증명 미포함) 지원 요청용으로 복사할 수 있습니다.',
      diagRun: '진단 실행',
      diagRunning: '진단 중…',
      diagCopy: '보고서 복사',
      diagCopied: '마스킹된 진단 보고서를 복사했습니다.',
      diagCopyFailed: '자동으로 복사하지 못했습니다. 아래 보고서 텍스트를 선택하여 복사하세요.',
      diagDone: function (passed, total) { return '진단 완료 (' + passed + '/' + total + '개 통과).'; },
      diagFailed: function (detail) { return detail ? '진단 실패: ' + detail : '진단 실패.'; },
      cliTitle: 'CLI 업데이트',
      cliDesc: 'kiro-cli의 새 버전을 확인하고 클릭할 때만 제자리 업데이트를 실행합니다. 실행 중인 작업과 kiro-cli 프로세스는 중단하지 않습니다.',
      checkUpdate: '업데이트 확인',
      checkingUpdate: '업데이트 확인 중…',
      runUpdate: function (version) { return 'v' + version + '(으)로 업데이트'; },
      runUpdateGeneric: 'kiro-cli 업데이트',
      updatingCli: 'kiro-cli 업데이트 중…',
      cancelUpdate: '취소',
      cancellingUpdate: '취소 중…',
      cliUpToDate: function (version) { return 'kiro-cli가 최신 버전입니다' + (version ? ' (v' + version + ')' : '') + '.'; },
      cliNewerAvailable: function (current, latest) { return '업데이트 가능: ' + (current ? 'v' + current : '?') + ' → v' + latest; },
      cliUpdated: function (version) { return 'kiro-cli가 v' + version + '(으)로 업데이트되었습니다.'; },
      cliCancelled: '작업을 취소했습니다.',
      cliMissingHint: function (cmd) { return 'kiro-cli가 설치되어 있지 않습니다. 먼저 설치하세요: ' + cmd; },
      cliManualUpdate: function (url, cmd) { return '이 설치 방식은 제자리 업데이트를 지원하지 않습니다. ' + url + '에서 수동으로 업데이트하거나 다음을 실행하세요: ' + cmd; },
      cliError: function (detail) { return detail ? 'CLI 업데이트 실패: ' + detail : 'CLI 업데이트에 실패했습니다.'; },
      cliLogLabel: 'CLI 업데이트 로그',
      languageLabel: '언어',
      languageAuto: '자동',
      languageZhCN: '中文',
      languageEn: 'EN',
      languageJa: '日本語',
      languageKo: '한국어',
      foot: 'Kiro Harness는 로컬 `kiro-cli login` 세션을 사용합니다. 이 플러그인에는 별도의 자격 증명이 저장되지 않습니다.',
    },
  };

  var hostLocale = 'en';
  var previewLocale = 'auto';
  var locale = 'en';
  var lastSnapshot = null;
  var lastUsageDetail = null;
  var usageBusy = false;
  var autoUsageRequested = false;
  var busy = false;
  var diagBusy = false;
  var engineBusy = false;
  var lastDiagnostics = null;
  var pathFeedbackState = null;
  var engineFeedbackState = null;
  var diagNoteState = null;
  var latestCliState = null;
  var cliBusy = false;
  var cliCancelBusy = false;
  var activeCliReqId = null;
  var cliRetryTimer = null;
  var cliTimeoutTimer = null;
  var cliCancelRetryTimer = null;
  var cliCancelStopTimer = null;
  var activeCliCancelReqId = null;
  var channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null;
  var pending = {};

  var el = {
    badge: document.getElementById('badge'),
    languageLabel: document.getElementById('language-label'),
    languageSelect: document.getElementById('language-select'),
    languageOptionAuto: document.getElementById('language-option-auto'),
    languageOptionZhCN: document.getElementById('language-option-zh-cn'),
    languageOptionEn: document.getElementById('language-option-en'),
    languageOptionJa: document.getElementById('language-option-ja'),
    languageOptionKo: document.getElementById('language-option-ko'),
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
    usageSection: document.getElementById('usage-section'),
    usageTitle: document.getElementById('usage-title'),
    usageStatus: document.getElementById('usage-status'),
    usageRefresh: document.getElementById('usage-refresh'),
    usageBars: document.getElementById('usage-bars'),
    usageNote: document.getElementById('usage-note'),
    pathTitle: document.getElementById('path-title'),
    pathStatus: document.getElementById('path-status'),
    pathForm: document.getElementById('path-form'),
    pathInput: document.getElementById('path-input'),
    pathSave: document.getElementById('path-save'),
    pathClear: document.getElementById('path-clear'),
    pathHelp: document.getElementById('path-help'),
    pathFeedback: document.getElementById('path-feedback'),
    diagTitle: document.getElementById('diag-title'),
    diagDesc: document.getElementById('diag-desc'),
    diagStatus: document.getElementById('diag-status'),
    diagRun: document.getElementById('diag-run'),
    diagOutput: document.getElementById('diag-output'),
    diagCopyRow: document.getElementById('diag-copy-row'),
    diagCopy: document.getElementById('diag-copy'),
    diagNote: document.getElementById('diag-note'),
    engineTitle: document.getElementById('engine-title'),
    engineStatus: document.getElementById('engine-status'),
    engineSelect: document.getElementById('engine-select'),
    engineOptionAuto: document.getElementById('engine-option-auto'),
    engineOptionV3: document.getElementById('engine-option-v3'),
    engineOptionV2: document.getElementById('engine-option-v2'),
    engineHelp: document.getElementById('engine-help'),
    engineFeedback: document.getElementById('engine-feedback'),
    cliTitle: document.getElementById('cli-title'),
    cliDesc: document.getElementById('cli-desc'),
    cliCheck: document.getElementById('cli-check'),
    cliUpdate: document.getElementById('cli-update'),
    cliCancel: document.getElementById('cli-cancel'),
    cliFeedback: document.getElementById('cli-feedback'),
    cliLog: document.getElementById('cli-log'),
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

  function hasCopyLocale(code) {
    return typeof code === 'string' && Object.prototype.hasOwnProperty.call(COPY, code);
  }

  function resolveLocale() {
    if (previewLocale !== 'auto' && hasCopyLocale(previewLocale)) return previewLocale;
    return hasCopyLocale(hostLocale) ? hostLocale : 'en';
  }

  function applyLocale() {
    locale = resolveLocale();
    if (el.languageSelect) el.languageSelect.value = previewLocale;
    applyCopy();
  }

  function applyCopy() {
    var c = t();
    document.documentElement.lang = locale;
    if (el.languageLabel) el.languageLabel.textContent = c.languageLabel;
    if (el.languageSelect) el.languageSelect.setAttribute('aria-label', c.languageLabel);
    if (el.languageOptionAuto) el.languageOptionAuto.textContent = c.languageAuto;
    if (el.languageOptionZhCN) el.languageOptionZhCN.textContent = c.languageZhCN;
    if (el.languageOptionEn) el.languageOptionEn.textContent = c.languageEn;
    if (el.languageOptionJa) el.languageOptionJa.textContent = c.languageJa;
    if (el.languageOptionKo) el.languageOptionKo.textContent = c.languageKo;
    el.labelVersion.textContent = c.labelVersion;
    el.labelPath.textContent = c.labelPath;
    el.labelAuth.textContent = c.labelAuth;
    el.labelModels.textContent = c.labelModels;
    el.recheck.textContent = c.recheck;
    el.openProviders.textContent = c.openProviders;
    el.providersHint.textContent = c.providersHint;
    if (el.usageTitle) el.usageTitle.textContent = c.usageTitle;
    if (el.usageRefresh) el.usageRefresh.textContent = usageBusy ? c.usageRefreshing : c.usageRefresh;
    el.pathTitle.textContent = c.pathTitle;
    el.pathInput.placeholder = c.pathPlaceholder;
    el.pathSave.textContent = c.pathSave;
    el.pathClear.textContent = c.pathClear;
    el.pathHelp.textContent = c.pathHelp;
    if (el.diagTitle) el.diagTitle.textContent = c.diagTitle;
    if (el.diagDesc) el.diagDesc.textContent = c.diagDesc;
    if (el.diagRun) {
      el.diagRun.textContent = diagBusy ? c.diagRunning : c.diagRun;
      el.diagRun.disabled = diagBusy;
    }
    if (el.diagCopy) el.diagCopy.textContent = c.diagCopy;
    if (el.engineTitle) el.engineTitle.textContent = c.engineTitle;
    if (el.engineStatus && !engineBusy) el.engineStatus.textContent = c.engineStatus;
    if (el.engineOptionAuto) el.engineOptionAuto.textContent = c.engineAuto;
    if (el.engineOptionV3) el.engineOptionV3.textContent = c.engineV3;
    if (el.engineOptionV2) el.engineOptionV2.textContent = c.engineV2;
    if (el.engineHelp) el.engineHelp.textContent = c.engineHelp;
    if (el.engineSelect) el.engineSelect.setAttribute('aria-label', c.engineTitle);
    if (el.foot) el.foot.textContent = c.foot;
    renderSnapshot(lastSnapshot, { preserveForms: true });
    if (lastDiagnostics) renderDiagnostics(lastDiagnostics);
    renderCliState();
    renderPathFeedback();
    renderEngineFeedback();
    renderDiagNote();
  }

  function isCliRunning() {
    return Boolean(cliBusy || (latestCliState && latestCliState.busy));
  }

  function setControlsDisabled(disabled) {
    busy = disabled;
    var locked = disabled || isCliRunning();
    el.recheck.disabled = locked;
    el.pathSave.disabled = locked;
    el.pathClear.disabled = locked;
    if (el.usageRefresh) el.usageRefresh.disabled = locked || usageBusy;
    if (el.engineSelect) el.engineSelect.disabled = locked || engineBusy;
    if (el.diagRun) el.diagRun.disabled = locked || diagBusy;
    renderCliState();
  }

  function applyCliControlAvailability() {
    var locked = busy || isCliRunning();
    if (el.recheck) el.recheck.disabled = locked;
    if (el.pathSave) el.pathSave.disabled = locked;
    if (el.pathClear) el.pathClear.disabled = locked;
    if (el.usageRefresh) el.usageRefresh.disabled = locked || usageBusy;
    if (el.engineSelect) el.engineSelect.disabled = locked || engineBusy;
    if (el.diagRun) el.diagRun.disabled = locked || diagBusy;
  }

  function clearCliTimers() {
    if (cliRetryTimer) {
      clearInterval(cliRetryTimer);
      cliRetryTimer = null;
    }
    if (cliTimeoutTimer) {
      clearTimeout(cliTimeoutTimer);
      cliTimeoutTimer = null;
    }
  }

  function clearCliCancelTimers() {
    if (cliCancelRetryTimer) {
      clearInterval(cliCancelRetryTimer);
      cliCancelRetryTimer = null;
    }
    if (cliCancelStopTimer) {
      clearTimeout(cliCancelStopTimer);
      cliCancelStopTimer = null;
    }
  }

  function formatCompactCount(val) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return '0';
    if (Math.abs(val - Math.round(val)) < 0.05) return String(Math.round(val));
    return val.toFixed(1).replace(/\.0$/, '');
  }

  function renderUsage(snap) {
    if (!el.usageSection || !el.usageBars || !el.usageStatus || !el.usageNote) return;
    var res = snap && snap.result;
    var available = Boolean(res && res.available);
    if (!available) {
      el.usageSection.hidden = true;
      return;
    }
    el.usageSection.hidden = false;
    var c = t();
    if (snap && Object.prototype.hasOwnProperty.call(snap, 'usageDetail')) {
      lastUsageDetail = snap.usageDetail || null;
    }

    var state = lastUsageDetail;
    el.usageBars.textContent = '';

    if (usageBusy && (!state || !state.detail)) {
      el.usageStatus.textContent = c.usageRefreshing;
      el.usageNote.hidden = true;
      return;
    }

    var detail = state && state.detail;
    if (detail && (detail.planCredits || (Array.isArray(detail.bonusCredits) && detail.bonusCredits.length > 0))) {
      var metaParts = [];
      if (detail.plan) metaParts.push(detail.plan);
      if (detail.resetsOn) metaParts.push(c.usageReset(detail.resetsOn));
      el.usageStatus.textContent = metaParts.join(' · ');

      var rows = [];
      if (detail.planCredits) {
        rows.push({
          title: detail.plan || 'Plan credits',
          remaining: detail.planCredits.remaining,
          total: detail.planCredits.total,
          pct: detail.planCredits.remainingPercent,
        });
      }
      if (Array.isArray(detail.bonusCredits)) {
        for (var i = 0; i < detail.bonusCredits.length; i++) {
          var bonus = detail.bonusCredits[i];
          if (!bonus) continue;
          rows.push({
            title: bonus.title,
            remaining: bonus.remaining,
            total: bonus.total,
            pct: bonus.remainingPercent,
          });
        }
      }

      for (var j = 0; j < rows.length; j++) {
        var row = rows[j];
        var item = document.createElement('div');
        item.className = 'usage-item';
        var header = document.createElement('div');
        header.className = 'usage-row';
        var lbl = document.createElement('span');
        lbl.className = 'usage-label';
        lbl.textContent = row.title;
        var meta = document.createElement('span');
        meta.className = 'usage-meta';
        meta.textContent = c.usageRemaining(formatCompactCount(row.remaining), formatCompactCount(row.total), row.pct);
        header.appendChild(lbl);
        header.appendChild(meta);
        var track = document.createElement('div');
        track.className = 'usage-track';
        var fill = document.createElement('div');
        fill.className = 'usage-fill';
        var clamped = Math.max(0, Math.min(100, Number(row.pct) || 0));
        fill.style.width = clamped + '%';
        track.appendChild(fill);
        item.appendChild(header);
        item.appendChild(track);
        el.usageBars.appendChild(item);
      }

      if (state.stale) {
        el.usageNote.hidden = false;
        el.usageNote.setAttribute('data-tone', 'warning');
        el.usageNote.textContent = c.usageStale;
      } else {
        el.usageNote.hidden = true;
      }
      return;
    }

    if (state && state.ok === false) {
      el.usageStatus.textContent = '';
      el.usageNote.hidden = false;
      el.usageNote.setAttribute('data-tone', 'warning');
      var usageDetail = state.messageKey ? (c[state.messageKey] || '') : state.message;
      el.usageNote.textContent = usageDetail ? c.usageError + ' (' + usageDetail + ')' : c.usageError;
      return;
    }

    el.usageStatus.textContent = '';
    el.usageNote.hidden = false;
    el.usageNote.removeAttribute('data-tone');
    el.usageNote.textContent = c.usageEmpty;
  }

  function feedbackMessage(key, detail, joinDetail) {
    return {
      key: key,
      detail: detail == null ? '' : String(detail),
      joinDetail: Boolean(joinDetail),
    };
  }

  function feedbackText(message) {
    if (!message) return '';
    var c = t();
    var copy = c[message.key];
    if (typeof copy === 'function') return String(copy(message.detail) || '');
    if (typeof copy !== 'string') return '';
    return message.joinDetail && message.detail ? copy + ' (' + message.detail + ')' : copy;
  }

  function applyFeedback(target, state) {
    if (!target) return;
    if (!state) {
      target.hidden = true;
      target.textContent = '';
      target.removeAttribute('data-tone');
      return;
    }
    var text = feedbackText(state.message);
    if (!text) {
      target.hidden = true;
      target.textContent = '';
      target.removeAttribute('data-tone');
      return;
    }
    target.hidden = false;
    target.textContent = text;
    if (state.isError) target.setAttribute('data-tone', 'error');
    else target.removeAttribute('data-tone');
  }

  function setPathFeedback(message, isError) {
    pathFeedbackState = message ? { message: message, isError: Boolean(isError) } : null;
    renderPathFeedback();
  }

  function renderPathFeedback() {
    applyFeedback(el.pathFeedback, pathFeedbackState);
  }

  function setEngineFeedback(message, isError) {
    engineFeedbackState = message ? { message: message, isError: Boolean(isError) } : null;
    renderEngineFeedback();
  }

  function renderEngineFeedback() {
    applyFeedback(el.engineFeedback, engineFeedbackState);
  }

  function setDiagNote(message, isError) {
    diagNoteState = message ? { message: message, isError: Boolean(isError) } : null;
    renderDiagNote();
  }

  function renderDiagNote() {
    applyFeedback(el.diagNote, diagNoteState);
  }

  function engineErrorMessage(code, detail) {
    var key = code === 'invalid-mode' ? 'engineInvalid'
      : code === 'timeout' ? 'errTimeout'
      : 'engineError';
    return feedbackMessage(key, detail, true);
  }

  function showCliFeedback(text, tone) {
    if (!el.cliFeedback) return;
    if (!text) {
      el.cliFeedback.hidden = true;
      el.cliFeedback.textContent = '';
      el.cliFeedback.removeAttribute('data-tone');
      return;
    }
    el.cliFeedback.hidden = false;
    el.cliFeedback.textContent = text;
    if (tone) el.cliFeedback.setAttribute('data-tone', tone);
    else el.cliFeedback.removeAttribute('data-tone');
  }

  function clearCliStateForPathChange() {
    if (!latestCliState || isCliRunning()) return;
    latestCliState = Object.assign({}, latestCliState, {
      busy: false,
      state: 'unknown',
      op: null,
      currentVersion: null,
      latestVersion: null,
      detail: null,
      error: null,
      installUrl: null,
      installCommand: null,
      checkedAt: null,
      stage: null,
      logs: [],
      cliPath: null,
    });
    renderCliState();
  }

  function renderCliState() {
    if (!el.cliCheck || !el.cliUpdate || !el.cliCancel) return;
    var c = t();
    if (el.cliTitle) el.cliTitle.textContent = c.cliTitle;
    if (el.cliDesc) el.cliDesc.textContent = c.cliDesc;
    if (el.cliLog) el.cliLog.setAttribute('aria-label', c.cliLogLabel);
    var st = latestCliState;
    var running = isCliRunning();
    var op = st && st.op ? st.op : '';
    var otherBusy = busy || diagBusy || engineBusy;
    var active = Boolean(st && st.busy);
    el.cliCheck.disabled = !channel || running || otherBusy;
    el.cliCheck.textContent = (running && op === 'check') ? c.checkingUpdate : c.checkUpdate;
    var hasNewer = Boolean(st && !st.busy && st.state === 'newer' && st.cliPath);
    var showUpdate = hasNewer || (running && op === 'update');
    el.cliUpdate.hidden = !showUpdate;
    el.cliUpdate.disabled = !channel || running || otherBusy;
    el.cliUpdate.textContent = (running && op === 'update')
      ? c.updatingCli
      : (st && st.latestVersion ? c.runUpdate(st.latestVersion) : c.runUpdateGeneric);
    el.cliCancel.hidden = !(running && (op === 'update' || op === 'check'));
    el.cliCancel.disabled = !channel || !active || cliCancelBusy;
    el.cliCancel.textContent = cliCancelBusy ? c.cancellingUpdate : c.cancelUpdate;

    var text = '';
    var tone = '';
    if (st) {
      if (st.busy) {
        text = op === 'update' ? c.updatingCli : c.checkingUpdate;
      } else if (st.state === 'cancelled' || st.error === 'cancelled') {
        text = c.cliCancelled;
      } else if (st.state === 'unsupported' || st.error === 'unsupported') {
        text = c.cliManualUpdate(st.installUrl || 'https://kiro.dev/cli/', st.installCommand || '');
        tone = 'warning';
      } else if (st.error) {
        text = c.cliError(st.detail || (st.error === 'timeout' ? c.errTimeout : st.error));
        tone = 'error';
      } else if (st.state === 'newer') {
        text = c.cliNewerAvailable(st.currentVersion || '?', st.latestVersion || '?');
      } else if (st.state === 'installed') {
        text = c.cliUpdated(st.currentVersion || st.latestVersion || '');
      } else if (st.state === 'current' && st.checkedAt) {
        text = c.cliUpToDate(st.currentVersion || '');
      } else if (st.state === 'missing') {
        text = c.cliMissingHint(st.installCommand || st.installUrl || 'https://kiro.dev/cli/');
        tone = 'warning';
      } else if (st.detail) {
        text = st.detail;
      }
    }
    showCliFeedback(text, tone);
    var logs = st && Array.isArray(st.logs) ? st.logs : [];
    if (el.cliLog) {
      if (logs.length > 0) {
        el.cliLog.hidden = false;
        el.cliLog.textContent = logs.join('\n');
        el.cliLog.scrollTop = el.cliLog.scrollHeight;
      } else {
        el.cliLog.hidden = true;
        el.cliLog.textContent = '';
      }
    }
    applyCliControlAvailability();
  }

  function cancelCliMaintenance() {
    if (!channel || cliCancelBusy || !isCliRunning()) return;
    cliCancelBusy = true;
    activeCliCancelReqId = newReqId();
    var payload = { type: 'cli-maintenance-request', reqId: activeCliCancelReqId, action: 'cancel' };
    var send = function () {
      fetch('/wake').catch(function () { /* best effort */ });
      channel.postMessage(payload);
    };
    clearCliCancelTimers();
    send();
    cliCancelRetryTimer = setInterval(send, 600);
    cliCancelStopTimer = setTimeout(function () {
      clearCliCancelTimers();
      cliCancelBusy = false;
      activeCliCancelReqId = null;
      renderCliState();
    }, 5000);
    renderCliState();
  }

  function requestCliMaintenance(action) {
    if (!channel || (action !== 'check' && action !== 'update')) return;
    if (cliBusy || isCliRunning() || busy || diagBusy || engineBusy) return;
    if (action === 'update' && !(latestCliState && latestCliState.state === 'newer' && latestCliState.cliPath)) return;
    clearCliTimers();
    clearCliCancelTimers();
    cliBusy = true;
    cliCancelBusy = false;
    activeCliCancelReqId = null;
    activeCliReqId = newReqId();
    latestCliState = Object.assign({}, latestCliState || {}, {
      busy: true,
      state: 'unknown',
      op: action,
      error: null,
      detail: null,
      stage: action === 'update' ? 'prepare' : 'checking',
      logs: action === 'update'
        ? []
        : ((latestCliState && Array.isArray(latestCliState.logs)) ? latestCliState.logs.slice() : []),
    });
    renderCliState();
    var payload = { type: 'cli-maintenance-request', reqId: activeCliReqId, action: action };
    var send = function () {
      fetch('/wake').catch(function () { /* best effort */ });
      channel.postMessage(payload);
    };
    send();
    cliRetryTimer = setInterval(send, 600);
    cliTimeoutTimer = setTimeout(function () {
      clearCliTimers();
      cliBusy = false;
      activeCliReqId = null;
      latestCliState = Object.assign({}, latestCliState || {}, {
        busy: false,
        state: 'unknown',
        op: action,
        error: 'timeout',
        detail: null,
      });
      renderCliState();
    }, action === 'update' ? 300000 : CLI_CHECK_PAGE_TIMEOUT_MS);
  }

  function submitEngineMode() {
    if (engineBusy || !el.engineSelect) return;
    var mode = el.engineSelect.value;
    if (ENGINE_MODES.indexOf(mode) === -1) {
      setEngineFeedback(feedbackMessage('engineInvalid'), true);
      return;
    }
    var previousMode = lastSnapshot && (lastSnapshot.engineMode || (lastSnapshot.result && lastSnapshot.result.engineMode));
    if (ENGINE_MODES.indexOf(previousMode) === -1) previousMode = 'auto';
    engineBusy = true;
    el.engineSelect.disabled = true;
    el.engineStatus.textContent = t().engineSaving;
    setEngineFeedback(null, false);
    renderCliState();
    sendChannelRequest(
      { type: 'engine-mode-request', mode: mode },
      'engine-mode-ack',
      'engine-mode-result',
      ENGINE_MODE_TIMEOUT_MS,
    ).then(function (data) {
      engineBusy = false;
      el.engineSelect.disabled = busy || isCliRunning();
      renderCliState();
      el.engineStatus.textContent = t().engineStatus;
      if (data && !data.timeout && data.result && data.result.ok && ENGINE_MODES.indexOf(data.result.mode) !== -1) {
        var saved = data.result.mode;
        if (data.snapshot) {
          lastSnapshot = data.snapshot;
        } else if (lastSnapshot && typeof lastSnapshot === 'object') {
          lastSnapshot = Object.assign({}, lastSnapshot, {
            engineMode: saved,
            result: lastSnapshot.result ? Object.assign({}, lastSnapshot.result, { engineMode: saved }) : lastSnapshot.result,
          });
        } else {
          lastSnapshot = { engineMode: saved };
        }
        el.engineSelect.value = saved;
        setEngineFeedback(feedbackMessage('engineSaved'), false);
        return;
      }
      var result = data && data.result;
      var code = result ? result.error : (data && data.timeout ? 'timeout' : 'worker-failed');
      var detail = result && (result.message || result.detail);
      el.engineSelect.value = previousMode;
      setEngineFeedback(engineErrorMessage(code, detail), true);
    });
  }

  function formatAuth(res, c) {
    if (!res || !res.installed) return c.unknown;
    var auth = res.auth;
    if (!auth) return c.authUnknown;
    if (auth.state === 'signed-in') {
      return auth.identity ? c.authSignedIn + ' (' + auth.identity + ')' : c.authSignedIn;
    }
    if (auth.state === 'signed-out') return c.authSignedOut;
    return c.authUnknown;
  }

  function renderSnapshot(snap, options) {
    var c = t();
    var preserveForms = Boolean(options && options.preserveForms);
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
      if (el.engineSelect && !engineBusy && !preserveForms) el.engineSelect.value = 'auto';
      renderUsage(null);
      return;
    }

    if (snap.cliState && typeof snap.cliState === 'object' && !latestCliState) {
      latestCliState = snap.cliState;
    }
    var res = snap.result;
    var mode = snap.engineMode || (res && res.engineMode);
    if (ENGINE_MODES.indexOf(mode) === -1) mode = 'auto';
    if (el.engineSelect && !engineBusy && !preserveForms && document.activeElement !== el.engineSelect) {
      el.engineSelect.value = mode;
    }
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
        || (snap.errorKey ? (c[snap.errorKey] || '') : snap.error)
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
    if (isChosen && res.path && !preserveForms && document.activeElement !== el.pathInput) {
      el.pathInput.value = res.path;
    }
    renderUsage(snap);
    renderCliState();
    if (snap.usageDetail === null) autoUsageRequested = false;
    if (res && res.available && !usageBusy && !autoUsageRequested && (!snap.usageDetail || !snap.usageDetail.ok)) {
      autoUsageRequested = true;
      refreshUsage(false);
    }
  }

  function renderDiagnostics(diagnostics) {
    if (!el.diagOutput || !el.diagStatus || !el.diagCopyRow) return;
    lastDiagnostics = diagnostics || null;
    var c = t();
    var report = diagnostics && diagnostics.ok === true && typeof diagnostics.summaryText === 'string'
      ? diagnostics.summaryText
      : '';
    if (!report) {
      el.diagStatus.textContent = '';
      el.diagOutput.hidden = true;
      el.diagOutput.textContent = '';
      el.diagCopyRow.hidden = true;
      var detail = diagnostics && (diagnostics.error || diagnostics.message);
      if (detail === 'timeout') detail = c.errTimeout;
      setDiagNote(feedbackMessage('diagFailed', detail ? String(detail).slice(0, 200) : ''), true);
      return;
    }
    var checks = Array.isArray(diagnostics.checks) ? diagnostics.checks : [];
    var passed = checks.filter(function (check) { return check && check.ok === true; }).length;
    el.diagStatus.textContent = c.diagDone(passed, checks.length);
    el.diagOutput.textContent = report;
    el.diagOutput.hidden = false;
    el.diagCopyRow.hidden = false;
  }

  function requestDiagnostics() {
    if (diagBusy || isCliRunning()) return;
    diagBusy = true;
    lastDiagnostics = null;
    el.diagRun.disabled = true;
    el.diagRun.textContent = t().diagRunning;
    renderCliState();
    el.diagStatus.textContent = '';
    el.diagOutput.hidden = true;
    el.diagOutput.textContent = '';
    el.diagCopyRow.hidden = true;
    setDiagNote(null, false);
    sendChannelRequest(
      { type: 'diagnostics-request' },
      'diagnostics-ack',
      'diagnostics-result',
    ).then(function (data) {
      diagBusy = false;
      el.diagRun.disabled = busy || isCliRunning();
      el.diagRun.textContent = t().diagRun;
      renderCliState();
      if (data && !data.timeout && data.diagnostics) {
        renderDiagnostics(data.diagnostics);
      } else {
        renderDiagnostics({
          ok: false,
          error: data && data.timeout ? 'timeout' : 'worker-failed',
        });
      }
    });
  }

  function copyDiagnostics() {
    var report = lastDiagnostics && lastDiagnostics.ok === true
      ? lastDiagnostics.summaryText
      : '';
    if (!report) return;
    if (typeof navigator !== 'undefined' && navigator.clipboard
      && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(report).then(
        function () { setDiagNote(feedbackMessage('diagCopied'), false); },
        function () { setDiagNote(feedbackMessage('diagCopyFailed'), true); },
      );
    } else {
      setDiagNote(feedbackMessage('diagCopyFailed'), true);
    }
  }

  function sendChannelRequest(payload, ackType, resultType, timeoutMs) {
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
      var waitMs = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : RESULT_TIMEOUT_MS;
      var timeoutTimer = setTimeout(function () {
        clearInterval(retryTimer);
        delete pending[reqId];
        resolve({ timeout: true });
      }, waitMs);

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
        hostLocale = hasCopyLocale(next) ? next : 'en';
        applyLocale();
      })
      .catch(function () { applyLocale(); });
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
        renderSnapshot({ ok: false, result: null, errorKey: 'errTimeout' });
      }
    });
  }

  function errorMessageFor(code, detail) {
    var key = code === 'invalid-path' ? 'errInvalidPath'
      : code === 'not-kiro' ? 'errNotKiro'
      : code === 'not-found' ? 'errNotFound'
      : code === 'not-executable' ? 'errNotExecutable'
      : code === 'not-runnable' ? 'errNotRunnable'
      : 'errStoreFailed';
    return feedbackMessage(key, detail, true);
  }

  function refreshUsage(force) {
    if (usageBusy) return;
    usageBusy = true;
    if (el.usageRefresh) {
      el.usageRefresh.disabled = true;
      el.usageRefresh.textContent = t().usageRefreshing;
    }
    renderUsage(lastSnapshot);
    sendChannelRequest(
      { type: 'usage-request', force: force === true },
      'usage-ack',
      'usage-result',
      USAGE_RESULT_TIMEOUT_MS,
    ).then(function (data) {
      usageBusy = false;
      if (el.usageRefresh) {
        el.usageRefresh.disabled = busy || isCliRunning();
        el.usageRefresh.textContent = t().usageRefresh;
      }
      if (data && data.usageDetail) {
        lastUsageDetail = data.usageDetail;
      } else if (!data || data.timeout) {
        lastUsageDetail = {
          ok: false,
          error: 'timeout',
          messageKey: 'errTimeout',
          // A transport timeout cannot establish that the old account is still active.
          usage: null,
          detail: null,
        };
      }
      if (data && data.snapshot) {
        lastSnapshot = data.snapshot;
      } else if (lastSnapshot && typeof lastSnapshot === 'object') {
        lastSnapshot = Object.assign({}, lastSnapshot, { usageDetail: lastUsageDetail });
      }
      renderSnapshot(lastSnapshot);
    });
  }

  function submitPath(op, value) {
    if (busy) return;
    setControlsDisabled(true);
    setPathFeedback(null, false);
    sendChannelRequest(
      { type: 'path-request', op: op, path: value },
      'path-ack',
      'path-result',
    ).then(function (data) {
      setControlsDisabled(false);
      if (!data || data.timeout || !data.result) {
        setPathFeedback(feedbackMessage('errTimeout'), true);
        return;
      }
      if (data.snapshot) {
        lastSnapshot = data.snapshot;
        renderSnapshot(lastSnapshot);
      }
      if (data.result.ok) {
        clearCliStateForPathChange();
        if (op === 'clear') el.pathInput.value = '';
        setPathFeedback(feedbackMessage(op === 'clear' ? 'pathCleared' : 'pathSaved'), false);
      } else {
        setPathFeedback(errorMessageFor(data.result.error, data.result.detail), true);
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
      if (data.type === 'cli-maintenance-ack') {
        if (data.reqId === activeCliReqId && cliRetryTimer) {
          clearInterval(cliRetryTimer);
          cliRetryTimer = null;
        }
        if (data.reqId === activeCliCancelReqId && cliCancelRetryTimer) {
          clearInterval(cliCancelRetryTimer);
          cliCancelRetryTimer = null;
        }
        return;
      }
      if (data.type === 'cli-state' && data.cliState && typeof data.cliState === 'object') {
        latestCliState = data.cliState;
        if (!data.cliState.busy
          && (cliBusy || (data.reqId && data.reqId === activeCliReqId) || cliCancelBusy)) {
          clearCliTimers();
          clearCliCancelTimers();
          cliBusy = false;
          activeCliReqId = null;
          cliCancelBusy = false;
          activeCliCancelReqId = null;
        }
        renderCliState();
        return;
      }
      var entry = data.reqId && pending[data.reqId];
      if (!entry) return;
      if (data.type === entry.ackType) entry.onAck();
      else if (data.type === entry.resultType) entry.onResult(data);
    };
  }

  if (el.languageSelect) {
    el.languageSelect.addEventListener('change', function () {
      var next = el.languageSelect.value;
      previewLocale = (next === 'auto' || hasCopyLocale(next)) ? next : 'auto';
      applyLocale();
    });
  }
  el.recheck.addEventListener('click', function () {
    autoUsageRequested = false;
    runDetect(true);
  });
  if (el.usageRefresh) {
    el.usageRefresh.addEventListener('click', function () { refreshUsage(true); });
  }
  if (el.diagRun) {
    el.diagRun.addEventListener('click', function () { requestDiagnostics(); });
  }
  if (el.diagCopy) {
    el.diagCopy.addEventListener('click', function () { copyDiagnostics(); });
  }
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
  if (el.engineSelect) {
    el.engineSelect.addEventListener('change', function () {
      submitEngineMode();
    });
  }
  if (el.cliCheck) {
    el.cliCheck.addEventListener('click', function () { requestCliMaintenance('check'); });
  }
  if (el.cliUpdate) {
    el.cliUpdate.addEventListener('click', function () { requestCliMaintenance('update'); });
  }
  if (el.cliCancel) {
    el.cliCancel.addEventListener('click', function () { cancelCliMaintenance(); });
  }

  if (typeof cindy !== 'undefined' && typeof cindy.onHostMessage === 'function') {
    cindy.onHostMessage(function (message) {
      if (message && message.type === 'host-context-changed') refreshLocale();
    });
  }

  probeOpenSettings();
  refreshLocale().then(function () { runDetect(false); });
})();

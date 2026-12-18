/*
 * cindy-opencode-acp - settings page.
 * Displays local OpenCode CLI status/path, per-group expand/collapse provider
 * headers, per-group top-N presets (default 5 per provider), and multi-term
 * search filtering with batch actions within Cindy's 200-model limit.
 * Host language is strictly driven by `/app-context` (never navigator.language).
 */
(function () {
  'use strict';

  var CHANNEL_NAME = 'cindy-opencode-acp';
  var RESEND_INTERVAL_MS = 400;
  var MAX_SENDS = 25;
  var RESULT_TIMEOUT_MS = 45000;
  var MAX_MODELS = 200;
  var DEFAULT_PER_PROVIDER_LIMIT = 5;

  var STRINGS = {
    'zh-CN': {
      title: 'OpenCode (自研)',
      subtitle: '插件 ID：cindy-opencode-acp（本机运行，区别于市场版 opencode-acp）',
      checking: '检测中…',
      ready: '可以使用',
      notInstalled: '未安装',
      notRunnable: '无法运行',
      checkFailed: '检测失败',
      version: '版本',
      path: '路径',
      sourceEnv: 'CINDY_OPENCODE_PATH',
      sourceAuto: '自动发现',
      refreshAria: '重新检测并刷新模型列表',
      unsupported: '当前版本的 Cindy 尚不支持插件执行引擎，请更新 Cindy。',
      notEnabled: 'Cindy 尚未启用此执行引擎，请先在插件详情确认权限后重试。',
      publishFailed: function (status) {
        return '检测结果未能同步给 Cindy' + (status ? '（HTTP ' + status + '）' : '') + '，请稍后刷新重试。';
      },
      backgroundOff: '插件后台未运行，请确认插件已启用后重试。',
      timeout: '检测超时，请重试。',
      detectFailed: function (text) { return '检测失败' + (text ? '：' + text : '。'); },
      probeFailedKeepCache: function (detail) {
        return '最近一次模型探测未成功（' + detail + '），当前继续保留上一次成功的模型列表。';
      },
      providersTitle: '模型与供应商筛选',
      counterText: function (selected, limit, total) {
        return '已选 ' + selected + ' / ' + limit + ' 上限（共探测 ' + total + ' 个）';
      },
      probingNotice: '正在后台快速探测 OpenCode 模型与供应商列表…',
      autoBalancedNotice: function (selected, total, perGroup) {
        return '默认每组保留前 ' + perGroup + ' 个模型（当前 ' + selected + ' / ' + total + ' 个），避免列表过长；点击下方供应商分组可展开/折叠，或通过搜索过滤快速增删模型。';
      },
      overLimitError: function (selected, limit) {
        return '已选模型总数（' + selected + '）超过 Cindy ' + limit + ' 个模型上限，请取消部分模型后再保存。';
      },
      presetLabel: '快速预设：',
      preset3: '每组前 3 个',
      preset5: '每组前 5 个（默认）',
      preset10: '每组前 10 个',
      presetAll: '全选',
      expandAll: '全部展开',
      collapseAll: '全部折叠',
      searchPlaceholder: '搜索过滤模型或供应商（支持多词，如 copilot claude）…',
      searchSummary: function (matched, matchedSelected) {
        return '匹配 ' + matched + ' 个模型（已选 ' + matchedSelected + ' 个）';
      },
      matchesExceedLimit: function (nextCount, limit) {
        return '加入全部匹配项后将达 ' + nextCount + ' 个，超过 ' + limit + ' 上限';
      },
      selectMatches: '全选匹配',
      onlyMatches: '仅留匹配',
      deselectMatches: '取消匹配',
      clearSearch: '清空',
      wouldExceedTag: '全选将超 200',
      groupCount: function (selected, total) { return '已选 ' + selected + ' / 共 ' + total + ' 个'; },
      expandGroup: '展开',
      collapseGroup: '收起',
      save: '保存筛选',
      saving: '保存中…',
      resetAuto: '恢复默认',
      refreshModels: '刷新模型列表',
      refreshing: '刷新中…',
      savedNote: '已保存并同步到 Cindy 模型选择器。',
      autoResetNote: '已恢复默认（每组前 5 个）并同步到 Cindy 模型选择器。',
      saveFailed: '保存失败，请重试。',
      noProvidersYet: '尚未探测到供应商，点击「刷新模型列表」重试。',
      noSearchMatches: '没有匹配的供应商或模型。',
      usageTitle: '订阅剩余额度查询',
      usageEnabledLabel: '启用外部订阅额度查询',
      usageRefresh: '刷新额度',
      usageRefreshing: '查询中…',
      usageHint: '仅在 Node 后台只读读取本机 OpenCode 凭据并并发查询（单家 5 秒超时降级），密钥绝不离开后台进程或写入缓存。',
      usageInternalTag: '非公开内部接口',
      usageXiaomiName: 'Xiaomi Token Plan',
      usageXiaomiNote: '暂不支持（官方暂未提供 API Key 额度接口）',
      usageMagpieName: 'Magpie',
      usageMagpieNote: '请使用 Magpie Usage 插件查看',
      usageProviderNames: {
        'opencode-go': 'OpenCode Go',
        'kimi-code': 'Kimi Code',
        'zhipu-glm': '智谱 GLM',
        'minimax': 'MiniMax',
        'github-copilot': 'GitHub Copilot',
      },
      usageNotChecked: '尚未查询',
      usageDisabled: '已关闭',
      usageMasterOff: '总开关已关闭',
      usageNoCred: '无本机凭据',
      usageTimeout: '请求超时（已降级）',
      usageAuthError: function (code) { return '认证失败（HTTP ' + code + '）'; },
      usageApiError: '接口返回错误',
      usageParseError: '响应格式异常',
      usageNetworkError: '网络异常（已降级）',
      usageHttpError: function (code) { return 'HTTP ' + (code || '错误'); },
      usageSavedNote: '订阅额度开关已保存。',
      usageUpdatedNote: function (timeStr) { return '最近刷新：' + timeStr; },
      foot: 'OpenCode 模型通过轻量握手 + 本地配置秒级发现，仅在当前电脑本机运行。可通过环境变量 CINDY_OPENCODE_PATH 指定自定义二进制路径。',
    },
    en: {
      title: 'OpenCode',
      subtitle: 'Plugin ID: cindy-opencode-acp (local only, distinct from opencode-acp)',
      checking: 'Checking…',
      ready: 'Ready',
      notInstalled: 'Not installed',
      notRunnable: 'Can’t run',
      checkFailed: 'Check failed',
      version: 'Version',
      path: 'Location',
      sourceEnv: 'CINDY_OPENCODE_PATH',
      sourceAuto: 'Auto-detected',
      refreshAria: 'Re-check CLI and refresh models',
      unsupported: 'This version of Cindy doesn’t support plugin harnesses yet. Update Cindy first.',
      notEnabled: 'Cindy hasn’t enabled this harness yet. Confirm plugin permissions and check again.',
      publishFailed: function (status) {
        return 'Could not sync status with Cindy' + (status ? ' (HTTP ' + status + ')' : '') + '. Try refreshing.';
      },
      backgroundOff: 'The plugin background worker is not running. Make sure the plugin is enabled.',
      timeout: 'The check timed out. Try again.',
      detectFailed: function (text) { return 'Check failed' + (text ? ': ' + text : '.'); },
      probeFailedKeepCache: function (detail) {
        return 'Latest model probe failed (' + detail + '). Keeping the previous published model list.';
      },
      providersTitle: 'Filter models by provider',
      counterText: function (selected, limit, total) {
        return 'Selected ' + selected + ' / ' + limit + ' max (' + total + ' total)';
      },
      probingNotice: 'Probing OpenCode providers and models…',
      autoBalancedNotice: function (selected, total, perGroup) {
        return 'Default mode keeps up to ' + perGroup + ' models per provider (' + selected + ' / ' + total + ') to keep the picker concise. Click any provider row to expand/collapse, or use search filtering below.';
      },
      overLimitError: function (selected, limit) {
        return 'Selected total (' + selected + ') exceeds Cindy’s ' + limit + '-model limit. Uncheck some models before saving.';
      },
      presetLabel: 'Presets:',
      preset3: 'Top 3 / group',
      preset5: 'Top 5 (default)',
      preset10: 'Top 10 / group',
      presetAll: 'Select all',
      expandAll: 'Expand all',
      collapseAll: 'Collapse all',
      searchPlaceholder: 'Filter models or providers (e.g. copilot claude)…',
      searchSummary: function (matched, matchedSelected) {
        return matched + ' matching (' + matchedSelected + ' selected)';
      },
      matchesExceedLimit: function (nextCount, limit) {
        return 'Adding all matches would reach ' + nextCount + ' / ' + limit + ' max';
      },
      selectMatches: 'Select matches',
      onlyMatches: 'Keep only matches',
      deselectMatches: 'Clear matches',
      clearSearch: 'Reset',
      wouldExceedTag: 'Exceeds 200 cap',
      groupCount: function (selected, total) { return selected + ' / ' + total; },
      expandGroup: 'Expand',
      collapseGroup: 'Collapse',
      save: 'Save filter',
      saving: 'Saving…',
      resetAuto: 'Reset default',
      refreshModels: 'Refresh models',
      refreshing: 'Refreshing…',
      savedNote: 'Saved and synced to Cindy’s model picker.',
      autoResetNote: 'Reset to default (top 5 per provider) and synced to Cindy’s model picker.',
      saveFailed: 'Could not save filter. Try again.',
      noProvidersYet: 'No providers discovered yet. Click "Refresh models" to probe.',
      noSearchMatches: 'No matching providers or models.',
      usageTitle: 'Subscription quota lookup',
      usageEnabledLabel: 'Enable external quota lookup',
      usageRefresh: 'Refresh quota',
      usageRefreshing: 'Checking…',
      usageHint: 'Reads local OpenCode credentials read-only in Node and queries enabled providers concurrently (5s per-provider timeout). Credentials never leave the worker.',
      usageInternalTag: 'Undocumented internal API',
      usageXiaomiName: 'Xiaomi Token Plan',
      usageXiaomiNote: 'Not supported (no official API key quota endpoint)',
      usageMagpieName: 'Magpie',
      usageMagpieNote: 'Check via the Magpie Usage plugin',
      usageProviderNames: {
        'opencode-go': 'OpenCode Go',
        'kimi-code': 'Kimi Code',
        'zhipu-glm': 'Zhipu GLM',
        'minimax': 'MiniMax',
        'github-copilot': 'GitHub Copilot',
      },
      usageNotChecked: 'Not queried yet',
      usageDisabled: 'Disabled',
      usageMasterOff: 'Master switch off',
      usageNoCred: 'No local credential',
      usageTimeout: 'Timed out (degraded)',
      usageAuthError: function (code) { return 'Auth failed (HTTP ' + code + ')'; },
      usageApiError: 'API error',
      usageParseError: 'Unexpected response',
      usageNetworkError: 'Network error (degraded)',
      usageHttpError: function (code) { return 'HTTP ' + (code || 'error'); },
      usageSavedNote: 'Subscription quota settings saved.',
      usageUpdatedNote: function (timeStr) { return 'Last updated: ' + timeStr; },
      foot: 'OpenCode models are discovered in seconds with zero LLM tokens and run locally on this computer. Set CINDY_OPENCODE_PATH to override the binary path.',
    },
    ja: {
      title: 'OpenCode',
      subtitle: 'プラグイン ID: cindy-opencode-acp（ローカル実行専用、opencode-acp とは別プラグイン）',
      checking: '確認中…',
      ready: '利用可能',
      notInstalled: '未インストール',
      notRunnable: '実行不可',
      checkFailed: '確認失敗',
      version: 'バージョン',
      path: '場所',
      sourceEnv: 'CINDY_OPENCODE_PATH',
      sourceAuto: '自動検出',
      refreshAria: 'CLI とモデル一覧を更新',
      unsupported: 'このバージョンの Cindy はプラグインエンジンに対応していません。Cindy を更新してください。',
      notEnabled: 'このエンジンはまだ有効化されていません。プラグイン権限を確認してから再試行してください。',
      publishFailed: function (status) {
        return 'Cindy への同期に失敗しました' + (status ? '（HTTP ' + status + '）' : '') + '。後ほど再試行してください。';
      },
      backgroundOff: 'プラグインのバックグラウンド処理が動作していません。有効化を確認してください。',
      timeout: '確認がタイムアウトしました。再試行してください。',
      detectFailed: function (text) { return '確認に失敗しました' + (text ? '：' + text : '。'); },
      probeFailedKeepCache: function (detail) {
        return '最新のモデル取得に失敗しました（' + detail + '）。前回の公開済みモデル一覧を保持します。';
      },
      providersTitle: 'プロバイダー別モデル絞り込み',
      counterText: function (selected, limit, total) {
        return '選択中 ' + selected + ' / 上限 ' + limit + '（合計 ' + total + ' 件）';
      },
      probingNotice: 'OpenCode のプロバイダーとモデルを取得中…',
      autoBalancedNotice: function (selected, total, perGroup) {
        return '既定では各プロバイダーの上位 ' + perGroup + ' 件（合計 ' + selected + ' / ' + total + ' 件）を保持します。グループ見出しで展開・折りたたみ、検索フィルターで絞り込みできます。';
      },
      overLimitError: function (selected, limit) {
        return '選択モデル数（' + selected + '）が上限（' + limit + '）を超えています。保存する前にモデルを減らしてください。';
      },
      presetLabel: 'プリセット:',
      preset3: '各組上位 3 件',
      preset5: '各組上位 5 件（既定）',
      preset10: '各組上位 10 件',
      presetAll: 'すべて選択',
      expandAll: 'すべて展開',
      collapseAll: 'すべて折りたたむ',
      searchPlaceholder: 'モデル・プロバイダーを検索フィルター（例: copilot claude）…',
      searchSummary: function (matched, matchedSelected) {
        return matched + ' 件一致（選択中 ' + matchedSelected + ' 件）';
      },
      matchesExceedLimit: function (nextCount, limit) {
        return '一致項目をすべて選択すると ' + nextCount + ' 件になり、上限 ' + limit + ' を超えます';
      },
      selectMatches: '一致を全選択',
      onlyMatches: '一致のみ残す',
      deselectMatches: '一致を解除',
      clearSearch: 'クリア',
      wouldExceedTag: '上限 200 超過',
      groupCount: function (selected, total) { return selected + ' / ' + total; },
      expandGroup: '展開',
      collapseGroup: '折りたたむ',
      save: '絞り込みを保存',
      saving: '保存中…',
      resetAuto: '既定に戻す',
      refreshModels: 'モデルを更新',
      refreshing: '更新中…',
      savedNote: '保存して Cindy のモデルピッカーに同期しました。',
      autoResetNote: '既定（各プロバイダー上位 5 件）に戻して同期しました。',
      saveFailed: '保存に失敗しました。再試行してください。',
      noProvidersYet: 'プロバイダーがまだ検出されていません。「モデルを更新」を押してください。',
      noSearchMatches: '一致するプロバイダーまたはモデルがありません。',
      usageTitle: 'サブスクリプション残量照会',
      usageEnabledLabel: '外部サブスクリプション照会を有効化',
      usageRefresh: '残量を更新',
      usageRefreshing: '照会中…',
      usageHint: 'Node ワーカー内で OpenCode の認証情報を読み取り専用で参照し、各社 5 秒タイムアウトで並列照会します。認証情報は外部に送信されません。',
      usageInternalTag: '非公開内部 API',
      usageXiaomiName: 'Xiaomi Token Plan',
      usageXiaomiNote: '非対応（公式 API キー残量 API が未提供）',
      usageMagpieName: 'Magpie',
      usageMagpieNote: 'Magpie Usage プラグインで確認してください',
      usageProviderNames: {
        'opencode-go': 'OpenCode Go',
        'kimi-code': 'Kimi Code',
        'zhipu-glm': 'Zhipu GLM',
        'minimax': 'MiniMax',
        'github-copilot': 'GitHub Copilot',
      },
      usageNotChecked: '未照会',
      usageDisabled: '無効',
      usageMasterOff: '全体スイッチ無効',
      usageNoCred: 'ローカル認証情報なし',
      usageTimeout: 'タイムアウト（縮退）',
      usageAuthError: function (code) { return '認証エラー（HTTP ' + code + '）'; },
      usageApiError: 'API エラー',
      usageParseError: '応答形式エラー',
      usageNetworkError: '通信エラー（縮退）',
      usageHttpError: function (code) { return 'HTTP ' + (code || 'エラー'); },
      usageSavedNote: '残量照会設定を保存しました。',
      usageUpdatedNote: function (timeStr) { return '最終更新: ' + timeStr; },
      foot: 'OpenCode モデルはゼロトークンの軽量ハンドシェイクで数秒以内に取得され、このコンピューター上でローカル実行されます。CINDY_OPENCODE_PATH でバイナリを指定できます。',
    },
    ko: {
      title: 'OpenCode',
      subtitle: '플러그인 ID: cindy-opencode-acp (로컬 실행 전용, opencode-acp와 별개)',
      checking: '확인 중…',
      ready: '사용 가능',
      notInstalled: '미설치',
      notRunnable: '실행 불가',
      checkFailed: '확인 실패',
      version: '버전',
      path: '위치',
      sourceEnv: 'CINDY_OPENCODE_PATH',
      sourceAuto: '자동 검색',
      refreshAria: 'CLI 및 모델 목록 새로고침',
      unsupported: '현재 버전의 Cindy는 플러그인 엔진을 지원하지 않습니다. Cindy를 업데이트하세요.',
      notEnabled: 'Cindy에서 이 엔진을 아직 활성화하지 않았습니다. 권한을 확인한 뒤 다시 시도하세요.',
      publishFailed: function (status) {
        return 'Cindy와 상태를 동기화하지 못했습니다' + (status ? ' (HTTP ' + status + ')' : '') + '. 다시 시도하세요.';
      },
      backgroundOff: '플러그인 백그라운드 작업자가 실행 중이 아닙니다. 플러그인이 활성화되어 있는지 확인하세요.',
      timeout: '확인 시간이 초과되었습니다. 다시 시도하세요.',
      detectFailed: function (text) { return '확인 실패' + (text ? ': ' + text : '.'); },
      probeFailedKeepCache: function (detail) {
        return '최근 모델 조회에 실패했습니다(' + detail + '). 이전 모델 목록을 유지합니다.';
      },
      providersTitle: '공급자별 모델 필터',
      counterText: function (selected, limit, total) {
        return '선택됨 ' + selected + ' / ' + limit + ' 상한 (총 ' + total + '개)';
      },
      probingNotice: 'OpenCode 공급자 및 모델 목록을 빠르게 조회하는 중…',
      autoBalancedNotice: function (selected, total, perGroup) {
        return '기본 모드에서는 각 공급자당 상위 ' + perGroup + '개 모델(' + selected + ' / ' + total + '개)을 유지합니다. 아래 그룹 헤더를 눌러 펼치거나 접고 검색 필터로 빠르게 추려 보세요.';
      },
      overLimitError: function (selected, limit) {
        return '선택한 모델 수(' + selected + ')가 상한(' + limit + '개)을 초과했습니다. 저장하기 전에 일부 모델을 해제하세요.';
      },
      presetLabel: '프리셋:',
      preset3: '그룹당 3개',
      preset5: '그룹당 5개(기본)',
      preset10: '그룹당 10개',
      presetAll: '전체 선택',
      expandAll: '모두 펼치기',
      collapseAll: '모두 접기',
      searchPlaceholder: '모델 또는 공급자 검색 필터(예: copilot claude)…',
      searchSummary: function (matched, matchedSelected) {
        return matched + '개 일치 (' + matchedSelected + '개 선택됨)';
      },
      matchesExceedLimit: function (nextCount, limit) {
        return '일치 항목을 모두 선택하면 ' + nextCount + '개가 되어 상한(' + limit + '개)을 초과합니다';
      },
      selectMatches: '일치 항목 선택',
      onlyMatches: '일치 항목만 유지',
      deselectMatches: '일치 항목 해제',
      clearSearch: '지우기',
      wouldExceedTag: '200 상한 초과',
      groupCount: function (selected, total) { return selected + ' / ' + total; },
      expandGroup: '펼치기',
      collapseGroup: '접기',
      save: '필터 저장',
      saving: '저장 중…',
      resetAuto: '기본값 복원',
      refreshModels: '모델 새로고침',
      refreshing: '새로고침 중…',
      savedNote: '저장하고 Cindy 모델 선택기에 동기화했습니다.',
      autoResetNote: '기본값(공급자당 상위 5개)으로 되돌리고 동기화했습니다.',
      saveFailed: '저장에 실패했습니다. 다시 시도하세요.',
      noProvidersYet: '감지된 공급자가 없습니다. "모델 새로고침"을 눌러 보세요.',
      noSearchMatches: '일치하는 공급자 또는 모델이 없습니다.',
      usageTitle: '구독 잔여 한도 조회',
      usageEnabledLabel: '외부 구독 한도 조회 사용',
      usageRefresh: '한도 새로고침',
      usageRefreshing: '조회 중…',
      usageHint: 'Node 백그라운드에서 로컬 OpenCode 자격 증명을 읽기 전용으로 확인해 공급자별 5초 제한으로 병렬 조회합니다. 자격 증명은 외부로 유출되지 않습니다.',
      usageInternalTag: '비공개 내부 API',
      usageXiaomiName: 'Xiaomi Token Plan',
      usageXiaomiNote: '미지원(공식 API 키 한도 조회 미제공)',
      usageMagpieName: 'Magpie',
      usageMagpieNote: 'Magpie Usage 플러그인에서 확인하세요',
      usageProviderNames: {
        'opencode-go': 'OpenCode Go',
        'kimi-code': 'Kimi Code',
        'zhipu-glm': 'Zhipu GLM',
        'minimax': 'MiniMax',
        'github-copilot': 'GitHub Copilot',
      },
      usageNotChecked: '조회 전',
      usageDisabled: '비활성화됨',
      usageMasterOff: '전체 스위치 꺼짐',
      usageNoCred: '로컬 자격 증명 없음',
      usageTimeout: '시간 초과(저하 처리)',
      usageAuthError: function (code) { return '인증 실패 (HTTP ' + code + ')'; },
      usageApiError: 'API 오류',
      usageParseError: '응답 형식 오류',
      usageNetworkError: '네트워크 오류(저하 처리)',
      usageHttpError: function (code) { return 'HTTP ' + (code || '오류'); },
      usageSavedNote: '구독 한도 조회 설정을 저장했습니다.',
      usageUpdatedNote: function (timeStr) { return '최근 갱신: ' + timeStr; },
      foot: 'OpenCode 모델은 토큰 소모 없이 몇 초 만에 조회되며 이 컴퓨터에서 로컬로 실행됩니다. CINDY_OPENCODE_PATH로 경로를 지정할 수 있습니다.',
    },
  };

  var locale = 'en';
  var t = STRINGS.en;
  var channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null;
  var snapshot = null;
  var detectError = null;
  var pendingDetect = null;
  var pendingSave = null;
  var saveNote = null;

  var draftModelIds = null;
  var draftPerGroupLimit = DEFAULT_PER_PROVIDER_LIMIT;
  var draftDirty = false;
  var expandedProviders = {};
  var searchCollapsedProviders = {};
  var searchQuery = '';
  var currentMatchedModelIds = [];
  var uiStateHydrated = false;
  var uiStateDirty = false;
  var uiSaveTimer = null;
  var lastWakeAt = 0;

  var USAGE_PROVIDER_LIST = [
    { key: 'opencode-go', internal: false },
    { key: 'kimi-code', internal: false },
    { key: 'zhipu-glm', internal: false },
    { key: 'minimax', internal: false },
    { key: 'github-copilot', internal: true },
  ];
  var usageSettings = {
    enabled: true,
    providers: {
      'opencode-go': true,
      'kimi-code': true,
      'zhipu-glm': true,
      'minimax': true,
      'github-copilot': true,
    },
  };
  var usageStatus = null;
  var usageNote = null;
  var pendingUsageSave = null;
  var pendingUsageRefresh = null;
  var usageAutoRequested = false;

  function nextReqId(prefix) {
    return (prefix || 'r') + (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36));
  }

  function copyTrueFlags(raw) {
    var out = {};
    if (!raw || typeof raw !== 'object') return out;
    var keys = Object.keys(raw);
    for (var i = 0; i < keys.length; i++) {
      if (raw[keys[i]] === true) out[keys[i]] = true;
    }
    return out;
  }

  function buildUiState() {
    return {
      expandedProviders: copyTrueFlags(expandedProviders),
      searchCollapsedProviders: copyTrueFlags(searchCollapsedProviders),
      searchQuery: typeof searchQuery === 'string' ? searchQuery.slice(0, 200) : '',
    };
  }

  function sendUiStateUpdate() {
    if (!channel) return;
    var payload = {
      type: 'ui-state-update',
      reqId: nextReqId('u'),
      uiState: buildUiState(),
    };
    channel.postMessage(payload);
    if (Date.now() - lastWakeAt > 10000) {
      wake().then(function (wakeState) {
        if (wakeState && wakeState !== 'off' && wakeState !== 'fused') {
          lastWakeAt = Date.now();
          channel.postMessage({
            type: 'ui-state-update',
            reqId: nextReqId('u'),
            uiState: buildUiState(),
          });
        }
      });
    }
  }

  function persistUiState(immediate) {
    uiStateDirty = true;
    uiStateHydrated = true;
    if (uiSaveTimer) {
      clearTimeout(uiSaveTimer);
      uiSaveTimer = null;
    }
    if (immediate) {
      sendUiStateUpdate();
      return;
    }
    uiSaveTimer = setTimeout(function () {
      uiSaveTimer = null;
      sendUiStateUpdate();
    }, 180);
  }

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
        locale = Object.prototype.hasOwnProperty.call(STRINGS, value) ? value : 'en';
      })
      .catch(function () { /* keep current locale */ })
      .then(function () {
        t = STRINGS[locale] || STRINGS.en;
        document.documentElement.lang = locale;
        render();
      });
  }

  function wake() {
    return fetch('/wake')
      .then(function (response) { return response.ok ? response.json() : null; })
      .then(function (body) {
        var st = body && typeof body.state === 'string' ? body.state : null;
        if (st && st !== 'off' && st !== 'fused') lastWakeAt = Date.now();
        return st;
      })
      .catch(function () { return null; });
  }

  function sanitizeUsageSettingsLocal(raw) {
    var input = raw && typeof raw === 'object' ? raw : {};
    var rawProvs = input.providers && typeof input.providers === 'object' ? input.providers : {};
    var providers = {};
    for (var i = 0; i < USAGE_PROVIDER_LIST.length; i++) {
      var k = USAGE_PROVIDER_LIST[i].key;
      providers[k] = rawProvs[k] !== false;
    }
    return {
      enabled: input.enabled !== false,
      providers: providers,
    };
  }

  function syncDraftFromSnapshot(snap, forceReset) {
    if (!snap) return;
    if (snap.usageSettings && !pendingUsageSave) {
      usageSettings = sanitizeUsageSettingsLocal(snap.usageSettings);
    }
    if (snap.usageStatus && (!usageStatus || snap.usageStatus.updatedAt >= (usageStatus.updatedAt || 0))) {
      usageStatus = snap.usageStatus;
    }
    if (snap.uiState && !uiStateHydrated && !uiStateDirty) {
      uiStateHydrated = true;
      expandedProviders = copyTrueFlags(snap.uiState.expandedProviders);
      searchCollapsedProviders = copyTrueFlags(snap.uiState.searchCollapsedProviders);
      searchQuery = typeof snap.uiState.searchQuery === 'string' ? snap.uiState.searchQuery : '';
      var searchInputEl = $('search-input');
      if (searchInputEl) searchInputEl.value = searchQuery;
    }
    if (forceReset || !draftDirty || draftModelIds === null) {
      draftModelIds = Array.isArray(snap.selectedModelIds) ? snap.selectedModelIds.slice() : [];
      draftPerGroupLimit = snap.selectionMode === 'auto'
        ? (snap.defaultPerProviderLimit || DEFAULT_PER_PROVIDER_LIMIT)
        : (Object.prototype.hasOwnProperty.call(snap, 'perProviderLimit') ? snap.perProviderLimit : null);
      draftDirty = false;
    }
  }

  function groupModelsByProvider() {
    var providers = (snapshot && Array.isArray(snapshot.providers)) ? snapshot.providers : [];
    var models = (snapshot && Array.isArray(snapshot.models)) ? snapshot.models : [];
    var byPid = {};
    for (var i = 0; i < models.length; i++) {
      var m = models[i];
      var pid = m.providerId || 'opencode';
      if (!byPid[pid]) byPid[pid] = [];
      byPid[pid].push(m);
    }
    return providers.map(function (p) {
      return {
        id: p.id,
        name: p.name || p.id,
        modelCount: p.modelCount,
        models: byPid[p.id] || [],
      };
    });
  }

  function computeDraftStats() {
    var groups = groupModelsByProvider();
    var selectedSet = {};
    var list = Array.isArray(draftModelIds) ? draftModelIds : [];
    for (var i = 0; i < list.length; i++) selectedSet[list[i]] = true;
    var selectedCount = 0;
    for (var g = 0; g < groups.length; g++) {
      var gModels = groups[g].models;
      for (var m = 0; m < gModels.length; m++) {
        if (selectedSet[gModels[m].id]) selectedCount += 1;
      }
    }
    return { groups: groups, selectedSet: selectedSet, selectedCount: selectedCount };
  }

  function applyPerGroupPreset(limitPerGroup) {
    saveNote = null;
    var groups = groupModelsByProvider();
    var nextIds = [];
    for (var i = 0; i < groups.length; i++) {
      var gModels = groups[i].models;
      var take = limitPerGroup === null ? gModels.length : Math.min(limitPerGroup, gModels.length);
      for (var j = 0; j < take; j++) nextIds.push(gModels[j].id);
    }
    draftModelIds = nextIds;
    draftPerGroupLimit = limitPerGroup;
    draftDirty = true;
    renderProviders();
  }

  function displayModelLabel(model, groupName) {
    var raw = model.name || model.id;
    var prefix = (groupName || '') + ' / ';
    if (groupName && raw.indexOf(prefix) === 0 && raw.length > prefix.length) {
      return raw.slice(prefix.length);
    }
    var sep = raw.indexOf(' / ');
    if (sep > 0 && raw.length > sep + 3) {
      return raw.slice(sep + 3);
    }
    return raw;
  }

  function noteFor(err, snap) {
    if (err) {
      if (err.key === 'detectFailed') return { text: t.detectFailed(err.text), tone: 'error' };
      return { text: t[err.key], tone: 'error' };
    }
    var publish = snap && snap.publish;
    if (publish && publish.status !== 'published') {
      if (publish.status === 'unsupported') return { text: t.unsupported, tone: 'error' };
      if (publish.status === 'not-enabled') return { text: t.notEnabled, tone: 'warning' };
      return { text: t.publishFailed(publish.httpStatus), tone: 'error' };
    }
    if (snap && snap.probeError) {
      return { text: t.probeFailedKeepCache(snap.probeError), tone: 'warning' };
    }
    return null;
  }

  function render() {
    $('title').textContent = t.title;
    $('subtitle').textContent = t.subtitle;
    $('foot').textContent = t.foot;
    $('refresh-btn').setAttribute('aria-label', t.refreshAria);

    var result = snapshot && snapshot.result;
    var busyDetect = Boolean(pendingDetect);
    $('refresh-btn').disabled = busyDetect || Boolean(snapshot && snapshot.probing);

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
    } else if (!busyDetect && detectError) {
      label = t.checkFailed;
      tone = 'error';
    }
    badge.textContent = label;
    badge.setAttribute('data-tone', tone);

    $('label-version').textContent = t.version;
    $('version').textContent = (result && result.version) || '—';

    var hasPath = Boolean(result && result.path);
    $('label-path').textContent = t.path;
    $('path').textContent = (result && result.path) || '';
    show('label-path', hasPath);
    show('path-wrap', hasPath);
    if (hasPath && result.source) {
      $('source-tag').textContent = result.source === 'env' ? t.sourceEnv : t.sourceAuto;
      show('source-tag', true);
    } else {
      show('source-tag', false);
    }

    var detailText = result && !result.available ? (result.detail || result.message || '') : '';
    $('detail').textContent = detailText;
    show('detail', Boolean(detailText));

    var topNote = noteFor(detectError, snapshot);
    $('note').textContent = topNote ? topNote.text : '';
    $('note').setAttribute('data-tone', topNote ? topNote.tone : 'neutral');
    show('note', Boolean(topNote));

    renderProviders();
    renderUsage();
  }

  function formatUsageRowStatus(row, providerEnabled) {
    if (!usageSettings.enabled) return { text: t.usageMasterOff, tone: 'neutral' };
    if (!providerEnabled) return { text: t.usageDisabled, tone: 'neutral' };
    if (!row) return { text: t.usageNotChecked, tone: 'neutral' };
    if (row.status === 'ok' && Array.isArray(row.windows) && row.windows.length > 0) {
      var minPct = 100;
      var parts = [];
      for (var i = 0; i < row.windows.length; i++) {
        var w = row.windows[i];
        var pct = Math.round(Math.max(0, Math.min(100, w.remainingPercent)));
        if (pct < minPct) minPct = pct;
        var sep = typeof w.label === 'string' ? w.label.lastIndexOf(' · ') : -1;
        var shortPeriod = sep > 0 ? w.label.slice(sep + 3) : (w.label || '');
        parts.push((shortPeriod ? shortPeriod + ' ' : '') + pct + '%');
      }
      var tone = minPct <= 10 ? 'error' : (minPct <= 30 ? 'warning' : 'success');
      return { text: parts.join(' · '), tone: tone };
    }
    if (row.status === 'disabled') return { text: t.usageDisabled, tone: 'neutral' };
    if (row.status === 'no-credential') return { text: t.usageNoCred, tone: 'neutral' };
    if (row.status === 'timeout') return { text: t.usageTimeout, tone: 'warning' };
    if (row.status === 'http-401' || row.status === 'http-403') {
      return { text: t.usageAuthError(row.httpStatus || (row.status === 'http-401' ? 401 : 403)), tone: 'warning' };
    }
    if (row.status === 'http-error') return { text: t.usageHttpError(row.httpStatus), tone: 'warning' };
    if (row.status === 'api-error') return { text: t.usageApiError, tone: 'warning' };
    if (row.status === 'parse-error') return { text: t.usageParseError, tone: 'warning' };
    return { text: t.usageNetworkError, tone: 'warning' };
  }

  function renderUsage() {
    var sectionEl = $('usage-section');
    if (!sectionEl) return;
    var available = Boolean(snapshot && snapshot.result && snapshot.result.available);
    sectionEl.hidden = !available;
    if (!available) return;

    $('usage-title').textContent = t.usageTitle;
    $('usage-enabled-label').textContent = t.usageEnabledLabel;
    $('usage-hint').textContent = t.usageHint;

    var masterToggle = $('usage-enabled-toggle');
    masterToggle.checked = Boolean(usageSettings.enabled);
    masterToggle.disabled = Boolean(pendingUsageSave);

    var refreshBtn = $('usage-refresh-btn');
    refreshBtn.textContent = pendingUsageRefresh ? t.usageRefreshing : t.usageRefresh;
    refreshBtn.disabled = Boolean(pendingUsageRefresh) || Boolean(pendingUsageSave) || !usageSettings.enabled;

    var statusById = {};
    var statusRows = (usageStatus && Array.isArray(usageStatus.statuses)) ? usageStatus.statuses : [];
    for (var s = 0; s < statusRows.length; s++) {
      statusById[statusRows[s].id] = statusRows[s];
    }

    var listEl = $('usage-providers-list');
    listEl.textContent = '';

    for (var i = 0; i < USAGE_PROVIDER_LIST.length; i++) {
      (function (spec) {
        var row = document.createElement('div');
        row.className = 'usage-row';
        row.setAttribute('data-usage-provider', spec.key);

        var left = document.createElement('label');
        left.className = 'usage-left';

        var cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = Boolean(usageSettings.providers[spec.key]);
        cb.disabled = Boolean(pendingUsageSave) || !usageSettings.enabled;
        cb.addEventListener('change', function () {
          usageNote = null;
          var next = sanitizeUsageSettingsLocal(usageSettings);
          next.providers[spec.key] = Boolean(cb.checked);
          usageSettings = next;
          requestSaveUsageSettings(next);
        });

        var nameSpan = document.createElement('span');
        nameSpan.className = 'usage-name';
        nameSpan.textContent = (t.usageProviderNames && t.usageProviderNames[spec.key]) || spec.key;

        left.appendChild(cb);
        left.appendChild(nameSpan);

        if (spec.internal) {
          var tag = document.createElement('span');
          tag.className = 'usage-tag';
          tag.textContent = t.usageInternalTag;
          left.appendChild(tag);
        }

        var statusInfo = formatUsageRowStatus(statusById[spec.key], Boolean(usageSettings.providers[spec.key]));
        var statusSpan = document.createElement('span');
        statusSpan.className = 'usage-status';
        statusSpan.setAttribute('data-tone', statusInfo.tone);
        statusSpan.textContent = statusInfo.text;

        row.appendChild(left);
        row.appendChild(statusSpan);
        listEl.appendChild(row);
      })(USAGE_PROVIDER_LIST[i]);
    }

    var staticRows = [
      { key: 'xiaomi', name: t.usageXiaomiName, note: t.usageXiaomiNote },
      { key: 'magpie', name: t.usageMagpieName, note: t.usageMagpieNote },
    ];
    for (var j = 0; j < staticRows.length; j++) {
      var stRow = document.createElement('div');
      stRow.className = 'usage-row';
      stRow.setAttribute('data-muted', 'true');
      stRow.setAttribute('data-usage-provider', staticRows[j].key);

      var stLeft = document.createElement('span');
      stLeft.className = 'usage-left';
      var stName = document.createElement('span');
      stName.className = 'usage-name';
      stName.textContent = staticRows[j].name;
      stLeft.appendChild(stName);

      var stStatus = document.createElement('span');
      stStatus.className = 'usage-status';
      stStatus.textContent = staticRows[j].note;

      stRow.appendChild(stLeft);
      stRow.appendChild(stStatus);
      listEl.appendChild(stRow);
    }

    var noteEl = $('usage-note');
    if (usageNote) {
      noteEl.textContent = usageNote.text;
      noteEl.setAttribute('data-tone', usageNote.tone || 'neutral');
      noteEl.hidden = false;
    } else if (usageStatus && usageStatus.updatedAt && usageSettings.enabled) {
      var ts = new Date(usageStatus.updatedAt);
      var timeText = Number.isFinite(ts.getTime()) ? ts.toTimeString().slice(0, 8) : '';
      noteEl.textContent = timeText ? t.usageUpdatedNote(timeText) : '';
      noteEl.setAttribute('data-tone', 'neutral');
      noteEl.hidden = !timeText;
    } else {
      noteEl.textContent = '';
      noteEl.hidden = true;
    }
  }

  function renderProviders() {
    var available = Boolean(snapshot && snapshot.result && snapshot.result.available);
    show('providers-section', available);
    if (!available) return;

    var stats = computeDraftStats();
    var groups = stats.groups;
    var selectedSet = stats.selectedSet;
    var selectedCount = stats.selectedCount;
    var totalCount = snapshot.totalModelCount || 0;
    var limit = snapshot.limit || MAX_MODELS;
    var overLimit = selectedCount > limit;
    var probing = Boolean(snapshot.probing || (pendingDetect && pendingDetect.type === 'refresh-request'));

    $('providers-title').textContent = t.providersTitle;
    var counter = $('model-counter');
    counter.textContent = t.counterText(selectedCount, limit, totalCount);
    counter.setAttribute('data-tone', overLimit ? 'error' : selectedCount > 0 ? 'success' : 'neutral');

    var banner = $('providers-banner');
    if (probing && groups.length === 0) {
      banner.textContent = t.probingNotice;
      banner.setAttribute('data-tone', 'neutral');
      show('providers-banner', true);
    } else if (overLimit) {
      banner.textContent = t.overLimitError(selectedCount, limit);
      banner.setAttribute('data-tone', 'error');
      show('providers-banner', true);
    } else if (!draftDirty && snapshot.selectionMode === 'auto' && totalCount > selectedCount) {
      banner.textContent = t.autoBalancedNotice(selectedCount, totalCount, snapshot.defaultPerProviderLimit || DEFAULT_PER_PROVIDER_LIMIT);
      banner.setAttribute('data-tone', 'neutral');
      show('providers-banner', true);
    } else if (!probing && groups.length === 0) {
      banner.textContent = t.noProvidersYet;
      banner.setAttribute('data-tone', 'neutral');
      show('providers-banner', true);
    } else {
      show('providers-banner', false);
    }

    $('preset-label').textContent = t.presetLabel;
    $('preset-3').textContent = t.preset3;
    $('preset-5').textContent = t.preset5;
    $('preset-10').textContent = t.preset10;
    $('preset-all').textContent = t.presetAll;
    $('preset-3').setAttribute('data-active', draftPerGroupLimit === 3 ? 'true' : 'false');
    $('preset-5').setAttribute('data-active', draftPerGroupLimit === 5 ? 'true' : 'false');
    $('preset-10').setAttribute('data-active', draftPerGroupLimit === 10 ? 'true' : 'false');
    $('preset-all').setAttribute('data-active', draftPerGroupLimit === null && selectedCount === totalCount && totalCount > 0 ? 'true' : 'false');
    $('preset-3').disabled = Boolean(pendingSave) || groups.length === 0;
    $('preset-5').disabled = Boolean(pendingSave) || groups.length === 0;
    $('preset-10').disabled = Boolean(pendingSave) || groups.length === 0;
    $('preset-all').disabled = Boolean(pendingSave) || groups.length === 0 || totalCount > limit;

    var q = searchQuery.trim().toLowerCase();
    var terms = q ? q.split(/\s+/).filter(Boolean) : [];
    var matchingGroups = [];
    var matchedModelIds = [];
    var matchedIdSet = {};
    var matchedSelectedCount = 0;

    for (var gi = 0; gi < groups.length; gi++) {
      var grp = groups[gi];
      var grpModels = terms.length === 0
        ? grp.models
        : grp.models.filter(function (m) {
          var haystack = (grp.name + ' ' + grp.id + ' ' + m.name + ' ' + m.id).toLowerCase();
          for (var ti = 0; ti < terms.length; ti++) {
            if (haystack.indexOf(terms[ti]) === -1) return false;
          }
          return true;
        });
      if (terms.length > 0 && grpModels.length === 0) continue;
      matchingGroups.push({ group: grp, visibleModels: grpModels });
      if (terms.length > 0) {
        for (var mi = 0; mi < grpModels.length; mi++) {
          var mId = grpModels[mi].id;
          if (!matchedIdSet[mId]) {
            matchedIdSet[mId] = true;
            matchedModelIds.push(mId);
            if (selectedSet[mId]) matchedSelectedCount += 1;
          }
        }
      }
    }
    currentMatchedModelIds = matchedModelIds;

    var anyExpanded = terms.length > 0
      ? matchingGroups.some(function (entry) { return !searchCollapsedProviders[entry.group.id]; })
      : groups.some(function (g) { return Boolean(expandedProviders[g.id]); });
    $('toggle-all-btn').textContent = anyExpanded ? t.collapseAll : t.expandAll;
    $('toggle-all-btn').disabled = groups.length === 0 || (terms.length > 0 && matchingGroups.length === 0);

    var searchEl = $('search-input');
    searchEl.placeholder = t.searchPlaceholder;
    searchEl.setAttribute('aria-label', t.searchPlaceholder);

    var addMatchedDelta = matchedModelIds.length - matchedSelectedCount;
    var addWouldExceed = addMatchedDelta > 0 && (selectedCount + addMatchedDelta > limit);
    var onlyWouldExceed = matchedModelIds.length > limit;
    var alreadyOnlyMatches = matchedModelIds.length > 0 &&
      selectedCount === matchedModelIds.length &&
      matchedSelectedCount === matchedModelIds.length;
    show('search-actions', terms.length > 0 && groups.length > 0);
    if (terms.length > 0 && groups.length > 0) {
      var summaryEl = $('search-summary');
      summaryEl.textContent = addWouldExceed
        ? t.matchesExceedLimit(selectedCount + addMatchedDelta, limit)
        : t.searchSummary(matchedModelIds.length, matchedSelectedCount);
      summaryEl.setAttribute('data-tone', addWouldExceed ? 'warning' : 'neutral');

      var selectMatchesBtn = $('select-matches-btn');
      selectMatchesBtn.textContent = t.selectMatches;
      selectMatchesBtn.disabled = Boolean(pendingSave) || addMatchedDelta === 0 || addWouldExceed;

      var onlyMatchesBtn = $('only-matches-btn');
      onlyMatchesBtn.textContent = t.onlyMatches;
      onlyMatchesBtn.disabled = Boolean(pendingSave) || matchedModelIds.length === 0 || onlyWouldExceed || alreadyOnlyMatches;

      var deselectMatchesBtn = $('deselect-matches-btn');
      deselectMatchesBtn.textContent = t.deselectMatches;
      deselectMatchesBtn.disabled = Boolean(pendingSave) || matchedSelectedCount === 0;

      var clearSearchBtn = $('clear-search-btn');
      clearSearchBtn.textContent = t.clearSearch;
      clearSearchBtn.disabled = Boolean(pendingSave);
    }

    var listEl = $('provider-list');
    listEl.textContent = '';
    var renderedGroups = matchingGroups.length;

    for (var i = 0; i < matchingGroups.length; i++) {
      (function (entry) {
        var group = entry.group;
        var visibleModels = entry.visibleModels;

        var groupSelectedCount = 0;
        for (var k = 0; k < group.models.length; k++) {
          if (selectedSet[group.models[k].id]) groupSelectedCount += 1;
        }
        var allChecked = group.models.length > 0 && groupSelectedCount === group.models.length;
        var partialChecked = groupSelectedCount > 0 && groupSelectedCount < group.models.length;
        var addAllDelta = group.models.length - groupSelectedCount;
        var wouldExceedAll = !allChecked && !partialChecked && (selectedCount + addAllDelta > limit);
        var groupCheckboxDisabled = Boolean(pendingSave) || group.models.length === 0 || wouldExceedAll;
        var expanded = terms.length > 0
          ? !searchCollapsedProviders[group.id]
          : Boolean(expandedProviders[group.id]);

        var card = document.createElement('div');
        card.className = 'provider-group';
        card.setAttribute('data-provider-id', group.id);

        var header = document.createElement('div');
        header.className = 'provider-header';

        var checkWrap = document.createElement('label');
        checkWrap.className = 'provider-check-wrap';

        var groupCb = document.createElement('input');
        groupCb.type = 'checkbox';
        groupCb.checked = allChecked;
        groupCb.indeterminate = partialChecked;
        groupCb.disabled = groupCheckboxDisabled;
        groupCb.setAttribute('aria-label', group.name);
        groupCb.addEventListener('change', function () {
          saveNote = null;
          var next = (draftModelIds || []).slice();
          var groupIdSet = {};
          for (var j = 0; j < group.models.length; j++) groupIdSet[group.models[j].id] = true;
          next = next.filter(function (id) { return !groupIdSet[id]; });
          if (groupCb.checked) {
            for (var j2 = 0; j2 < group.models.length; j2++) next.push(group.models[j2].id);
          }
          draftModelIds = next;
          draftPerGroupLimit = null;
          draftDirty = true;
          renderProviders();
        });
        checkWrap.appendChild(groupCb);

        var toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'provider-toggle';
        toggleBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        toggleBtn.setAttribute('aria-label', (expanded ? t.collapseGroup : t.expandGroup) + ' ' + group.name);
        toggleBtn.addEventListener('click', function () {
          if (terms.length > 0) {
            searchCollapsedProviders[group.id] = !searchCollapsedProviders[group.id];
          } else {
            expandedProviders[group.id] = !expandedProviders[group.id];
          }
          persistUiState(true);
          renderProviders();
        });

        var left = document.createElement('span');
        left.className = 'provider-left';

        var chevron = document.createElement('span');
        chevron.className = 'provider-chevron';
        chevron.setAttribute('aria-hidden', 'true');
        chevron.textContent = expanded ? '▾' : '▸';

        var nameSpan = document.createElement('span');
        nameSpan.className = 'provider-name';
        nameSpan.textContent = group.name;

        var idSpan = document.createElement('span');
        idSpan.className = 'provider-id mono';
        idSpan.textContent = group.id;

        left.appendChild(chevron);
        left.appendChild(nameSpan);
        left.appendChild(idSpan);

        var right = document.createElement('span');
        right.className = 'provider-right';
        if (wouldExceedAll) {
          var tag = document.createElement('span');
          tag.className = 'provider-limit-tag';
          tag.textContent = t.wouldExceedTag;
          right.appendChild(tag);
        }
        var countSpan = document.createElement('span');
        countSpan.textContent = t.groupCount(groupSelectedCount, group.models.length);
        right.appendChild(countSpan);

        toggleBtn.appendChild(left);
        toggleBtn.appendChild(right);

        header.appendChild(checkWrap);
        header.appendChild(toggleBtn);
        card.appendChild(header);

        var sublist = document.createElement('div');
        sublist.className = 'model-sublist';
        sublist.hidden = !expanded;

        if (expanded) {
          for (var mIdx = 0; mIdx < visibleModels.length; mIdx++) {
            (function (model) {
              var mChecked = Boolean(selectedSet[model.id]);
              var mWouldExceed = !mChecked && (selectedCount + 1 > limit);
              var mDisabled = Boolean(pendingSave) || mWouldExceed;

              var mRow = document.createElement('label');
              mRow.className = 'model-row';
              mRow.setAttribute('data-disabled', mDisabled ? 'true' : 'false');

              var mLeft = document.createElement('span');
              mLeft.className = 'model-left';

              var mCb = document.createElement('input');
              mCb.type = 'checkbox';
              mCb.checked = mChecked;
              mCb.disabled = mDisabled;
              mCb.addEventListener('change', function () {
                saveNote = null;
                var next = (draftModelIds || []).slice();
                var pos = next.indexOf(model.id);
                if (mCb.checked) {
                  if (pos === -1) next.push(model.id);
                } else if (pos !== -1) {
                  next.splice(pos, 1);
                }
                draftModelIds = next;
                draftPerGroupLimit = null;
                draftDirty = true;
                renderProviders();
              });

              var mName = document.createElement('span');
              mName.className = 'model-name';
              mName.textContent = displayModelLabel(model, group.name);

              mLeft.appendChild(mCb);
              mLeft.appendChild(mName);

              var mId = document.createElement('span');
              mId.className = 'model-id mono';
              mId.textContent = model.id;

              mRow.appendChild(mLeft);
              mRow.appendChild(mId);
              sublist.appendChild(mRow);
            })(visibleModels[mIdx]);
          }
        }

        card.appendChild(sublist);
        listEl.appendChild(card);
      })(matchingGroups[i]);
    }

    if (terms.length > 0 && renderedGroups === 0 && groups.length > 0) {
      var emptyMsg = document.createElement('p');
      emptyMsg.className = 'note';
      emptyMsg.textContent = t.noSearchMatches;
      listEl.appendChild(emptyMsg);
    }

    var saveBtn = $('save-btn');
    saveBtn.textContent = pendingSave && pendingSave.mode === 'manual' ? t.saving : t.save;
    saveBtn.disabled = Boolean(pendingSave) || overLimit || !draftDirty || groups.length === 0;

    var autoBtn = $('auto-btn');
    autoBtn.textContent = pendingSave && pendingSave.mode === 'auto' ? t.saving : t.resetAuto;
    autoBtn.disabled = Boolean(pendingSave) || groups.length === 0 || (snapshot.selectionMode === 'auto' && !draftDirty);

    var probeBtn = $('probe-btn');
    probeBtn.textContent = probing ? t.refreshing : t.refreshModels;
    probeBtn.disabled = probing || Boolean(pendingSave);

    $('save-note').textContent = saveNote ? saveNote.text : '';
    $('save-note').setAttribute('data-tone', saveNote ? saveNote.tone : 'neutral');
    show('save-note', Boolean(saveNote));
  }

  function settleDetect(state, nextSnapshot, errorKey) {
    if (pendingDetect !== state) return;
    pendingDetect = null;
    clearInterval(state.resend);
    clearTimeout(state.deadline);
    if (nextSnapshot) {
      snapshot = nextSnapshot;
      detectError = nextSnapshot.ok ? null : { key: 'detectFailed', text: nextSnapshot.error };
      syncDraftFromSnapshot(nextSnapshot, false);
    } else {
      detectError = { key: errorKey };
    }
    render();
    if (nextSnapshot && nextSnapshot.ok && nextSnapshot.result && nextSnapshot.result.available &&
        usageSettings.enabled && !usageStatus && !usageAutoRequested) {
      usageAutoRequested = true;
      requestRefreshUsage();
    }
  }

  function sendCommand(type) {
    if (pendingDetect) return;
    var state = {
      type: type,
      reqId: 'r' + (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36)),
      acked: false,
      sends: 0,
      resend: null,
      deadline: null,
    };
    pendingDetect = state;
    render();
    if (!channel) {
      settleDetect(state, null, 'backgroundOff');
      return;
    }
    state.deadline = setTimeout(function () { settleDetect(state, null, 'timeout'); }, RESULT_TIMEOUT_MS);
    var send = function () {
      if (pendingDetect !== state || state.acked) return;
      if (state.sends >= MAX_SENDS) {
        settleDetect(state, null, 'backgroundOff');
        return;
      }
      state.sends += 1;
      channel.postMessage({ type: type, reqId: state.reqId });
    };
    wake().then(function (wakeState) {
      if (pendingDetect !== state) return;
      if (wakeState === 'off' || wakeState === 'fused') {
        settleDetect(state, null, 'backgroundOff');
        return;
      }
      send();
      state.resend = setInterval(send, RESEND_INTERVAL_MS);
    });
  }

  function settleSave(state, message, errorText) {
    if (pendingSave !== state) return;
    pendingSave = null;
    clearInterval(state.resend);
    clearTimeout(state.deadline);
    if (message && message.result && message.result.ok) {
      if (message.snapshot) snapshot = message.snapshot;
      syncDraftFromSnapshot(snapshot, true);
      saveNote = { text: state.mode === 'auto' ? t.autoResetNote : t.savedNote, tone: 'success' };
    } else if (message && message.result && message.result.error === 'over-limit') {
      saveNote = { text: t.overLimitError(message.result.count, message.result.limit || MAX_MODELS), tone: 'error' };
    } else {
      saveNote = { text: errorText || t.saveFailed, tone: 'error' };
    }
    render();
    if (nextSnapshot && nextSnapshot.ok && nextSnapshot.result && nextSnapshot.result.available &&
        usageSettings.enabled && !usageStatus && !usageAutoRequested) {
      usageAutoRequested = true;
      requestRefreshUsage();
    }
  }

  function requestSave(mode) {
    if (pendingSave) return;
    var stats = computeDraftStats();
    if (mode === 'manual' && stats.selectedCount > ((snapshot && snapshot.limit) || MAX_MODELS)) {
      saveNote = { text: t.overLimitError(stats.selectedCount, (snapshot && snapshot.limit) || MAX_MODELS), tone: 'error' };
      renderProviders();
      return;
    }
    var state = {
      mode: mode,
      reqId: 's' + (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36)),
      acked: false,
      sends: 0,
      resend: null,
      deadline: null,
    };
    pendingSave = state;
    saveNote = null;
    renderProviders();
    if (!channel) {
      settleSave(state, null, t.backgroundOff);
      return;
    }
    state.deadline = setTimeout(function () { settleSave(state, null, t.timeout); }, RESULT_TIMEOUT_MS);
    var send = function () {
      if (pendingSave !== state || state.acked) return;
      if (state.sends >= MAX_SENDS) {
        settleSave(state, null, t.backgroundOff);
        return;
      }
      state.sends += 1;
      channel.postMessage({
        type: 'save-providers-request',
        reqId: state.reqId,
        selectionMode: mode,
        perProviderLimit: mode === 'manual' ? draftPerGroupLimit : DEFAULT_PER_PROVIDER_LIMIT,
        selectedModelIds: mode === 'manual' ? (draftModelIds || []).slice() : [],
        uiState: buildUiState(),
      });
    };
    wake().then(function (wakeState) {
      if (pendingSave !== state) return;
      if (wakeState === 'off' || wakeState === 'fused') {
        settleSave(state, null, t.backgroundOff);
        return;
      }
      send();
      state.resend = setInterval(send, RESEND_INTERVAL_MS);
    });
  }

  function settleUsageSave(state, message, errorText) {
    if (pendingUsageSave !== state) return;
    pendingUsageSave = null;
    clearInterval(state.resend);
    clearTimeout(state.deadline);
    if (message && message.result && message.result.ok) {
      if (message.snapshot) snapshot = message.snapshot;
      if (snapshot && snapshot.usageSettings) usageSettings = sanitizeUsageSettingsLocal(snapshot.usageSettings);
      usageNote = { text: t.usageSavedNote, tone: 'success' };
    } else {
      usageNote = { text: errorText || t.saveFailed, tone: 'error' };
    }
    renderUsage();
  }

  function requestSaveUsageSettings(nextSettings) {
    var reqId = nextReqId('us');
    var prev = pendingUsageSave;
    if (prev) {
      clearInterval(prev.resend);
      clearTimeout(prev.deadline);
    }
    var state = {
      reqId: reqId,
      settings: sanitizeUsageSettingsLocal(nextSettings),
      acked: false,
      sends: 0,
      resend: null,
      deadline: null,
    };
    pendingUsageSave = state;
    renderUsage();
    if (!channel) {
      settleUsageSave(state, null, t.backgroundOff);
      return;
    }
    state.deadline = setTimeout(function () { settleUsageSave(state, null, t.timeout); }, RESULT_TIMEOUT_MS);
    var send = function () {
      if (pendingUsageSave !== state || state.acked) return;
      if (state.sends >= MAX_SENDS) {
        settleUsageSave(state, null, t.backgroundOff);
        return;
      }
      state.sends += 1;
      channel.postMessage({
        type: 'save-usage-settings-request',
        reqId: state.reqId,
        usageSettings: state.settings,
      });
    };
    wake().then(function (wakeState) {
      if (pendingUsageSave !== state) return;
      if (wakeState === 'off' || wakeState === 'fused') {
        settleUsageSave(state, null, t.backgroundOff);
        return;
      }
      send();
      state.resend = setInterval(send, RESEND_INTERVAL_MS);
    });
  }

  function settleUsageRefresh(state, message) {
    if (pendingUsageRefresh !== state) return;
    pendingUsageRefresh = null;
    clearInterval(state.resend);
    clearTimeout(state.deadline);
    if (message && message.usageStatus) {
      usageStatus = message.usageStatus;
      usageNote = null;
    }
    renderUsage();
  }

  function requestRefreshUsage() {
    if (pendingUsageRefresh) return;
    var state = {
      reqId: nextReqId('ur'),
      acked: false,
      sends: 0,
      resend: null,
      deadline: null,
    };
    pendingUsageRefresh = state;
    renderUsage();
    if (!channel) {
      settleUsageRefresh(state, null);
      return;
    }
    state.deadline = setTimeout(function () { settleUsageRefresh(state, null); }, RESULT_TIMEOUT_MS);
    var send = function () {
      if (pendingUsageRefresh !== state || state.acked) return;
      if (state.sends >= MAX_SENDS) {
        settleUsageRefresh(state, null);
        return;
      }
      state.sends += 1;
      channel.postMessage({ type: 'refresh-usage-request', reqId: state.reqId });
    };
    wake().then(function (wakeState) {
      if (pendingUsageRefresh !== state) return;
      if (wakeState === 'off' || wakeState === 'fused') {
        settleUsageRefresh(state, null);
        return;
      }
      send();
      state.resend = setInterval(send, RESEND_INTERVAL_MS);
    });
  }

  if (channel) {
    channel.onmessage = function (event) {
      var data = event && event.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'detect-ack' || data.type === 'refresh-ack') {
        if (pendingDetect && data.reqId === pendingDetect.reqId) {
          pendingDetect.acked = true;
          clearInterval(pendingDetect.resend);
        }
        return;
      }
      if ((data.type === 'detect-result' || data.type === 'refresh-result') && data.snapshot) {
        if (pendingDetect && data.reqId === pendingDetect.reqId) {
          settleDetect(pendingDetect, data.snapshot);
        } else if (!pendingDetect) {
          snapshot = data.snapshot;
          detectError = data.snapshot.ok ? null : { key: 'detectFailed', text: data.snapshot.error };
          syncDraftFromSnapshot(data.snapshot, false);
          render();
        }
        return;
      }
      if (data.type === 'models-updated' && data.snapshot) {
        snapshot = data.snapshot;
        syncDraftFromSnapshot(data.snapshot, false);
        render();
        return;
      }
      if (data.type === 'save-providers-ack') {
        if (pendingSave && data.reqId === pendingSave.reqId) {
          pendingSave.acked = true;
          clearInterval(pendingSave.resend);
        }
        return;
      }
      if (data.type === 'save-providers-result') {
        if (pendingSave && data.reqId === pendingSave.reqId) {
          settleSave(pendingSave, data);
        }
        return;
      }
      if (data.type === 'save-usage-settings-ack') {
        if (pendingUsageSave && data.reqId === pendingUsageSave.reqId) {
          pendingUsageSave.acked = true;
          clearInterval(pendingUsageSave.resend);
        }
        return;
      }
      if (data.type === 'save-usage-settings-result') {
        if (pendingUsageSave && data.reqId === pendingUsageSave.reqId) {
          settleUsageSave(pendingUsageSave, data);
        }
        return;
      }
      if (data.type === 'refresh-usage-ack') {
        if (pendingUsageRefresh && data.reqId === pendingUsageRefresh.reqId) {
          pendingUsageRefresh.acked = true;
          clearInterval(pendingUsageRefresh.resend);
        }
        return;
      }
      if (data.type === 'usage-status-result') {
        if (pendingUsageRefresh && data.reqId === pendingUsageRefresh.reqId) {
          settleUsageRefresh(pendingUsageRefresh, data);
        }
        return;
      }
      if (data.type === 'usage-status-updated' && data.usageStatus) {
        usageStatus = data.usageStatus;
        renderUsage();
        return;
      }
      if (data.type === 'locale-changed') loadLocale();
    };
  }

  $('refresh-btn').addEventListener('click', function () {
    saveNote = null;
    sendCommand('refresh-request');
  });
  $('probe-btn').addEventListener('click', function () {
    saveNote = null;
    sendCommand('refresh-request');
  });
  $('save-btn').addEventListener('click', function () {
    requestSave('manual');
  });
  $('auto-btn').addEventListener('click', function () {
    requestSave('auto');
  });
  $('preset-3').addEventListener('click', function () { applyPerGroupPreset(3); });
  $('preset-5').addEventListener('click', function () { applyPerGroupPreset(5); });
  $('preset-10').addEventListener('click', function () { applyPerGroupPreset(10); });
  $('preset-all').addEventListener('click', function () { applyPerGroupPreset(null); });
  $('toggle-all-btn').addEventListener('click', function () {
    var groups = groupModelsByProvider();
    var q = searchQuery.trim().toLowerCase();
    var terms = q ? q.split(/\s+/).filter(Boolean) : [];
    var i;
    if (terms.length > 0) {
      var matching = groups.filter(function (grp) {
        return grp.models.some(function (m) {
          var haystack = (grp.name + ' ' + grp.id + ' ' + m.name + ' ' + m.id).toLowerCase();
          for (var ti = 0; ti < terms.length; ti++) {
            if (haystack.indexOf(terms[ti]) === -1) return false;
          }
          return true;
        });
      });
      var anySearchExpanded = matching.some(function (g) { return !searchCollapsedProviders[g.id]; });
      for (i = 0; i < matching.length; i++) {
        searchCollapsedProviders[matching[i].id] = anySearchExpanded;
      }
    } else {
      var anyExpanded = groups.some(function (g) { return Boolean(expandedProviders[g.id]); });
      for (i = 0; i < groups.length; i++) {
        expandedProviders[groups[i].id] = !anyExpanded;
      }
    }
    persistUiState(true);
    renderProviders();
  });
  $('search-input').addEventListener('input', function (event) {
    searchQuery = (event.target && event.target.value) || '';
    searchCollapsedProviders = {};
    persistUiState(false);
    renderProviders();
  });
  $('select-matches-btn').addEventListener('click', function () {
    if (currentMatchedModelIds.length === 0) return;
    var limit = (snapshot && snapshot.limit) || MAX_MODELS;
    var next = (draftModelIds || []).slice();
    var existing = {};
    for (var i = 0; i < next.length; i++) existing[next[i]] = true;
    for (var j = 0; j < currentMatchedModelIds.length; j++) {
      if (!existing[currentMatchedModelIds[j]]) {
        next.push(currentMatchedModelIds[j]);
        existing[currentMatchedModelIds[j]] = true;
      }
    }
    if (next.length > limit) return;
    saveNote = null;
    draftModelIds = next;
    draftPerGroupLimit = null;
    draftDirty = true;
    renderProviders();
  });
  $('only-matches-btn').addEventListener('click', function () {
    var limit = (snapshot && snapshot.limit) || MAX_MODELS;
    if (currentMatchedModelIds.length === 0 || currentMatchedModelIds.length > limit) return;
    saveNote = null;
    draftModelIds = currentMatchedModelIds.slice();
    draftPerGroupLimit = null;
    draftDirty = true;
    renderProviders();
  });
  $('deselect-matches-btn').addEventListener('click', function () {
    if (currentMatchedModelIds.length === 0) return;
    var removeSet = {};
    for (var i = 0; i < currentMatchedModelIds.length; i++) removeSet[currentMatchedModelIds[i]] = true;
    saveNote = null;
    draftModelIds = (draftModelIds || []).filter(function (id) { return !removeSet[id]; });
    draftPerGroupLimit = null;
    draftDirty = true;
    renderProviders();
  });
  $('clear-search-btn').addEventListener('click', function () {
    searchQuery = '';
    searchCollapsedProviders = {};
    var inputEl = $('search-input');
    inputEl.value = '';
    if (typeof inputEl.focus === 'function') inputEl.focus();
    persistUiState(true);
    renderProviders();
  });

  if (typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden' && uiSaveTimer) persistUiState(true);
    });
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', function () {
      if (uiSaveTimer) persistUiState(true);
    });
  }

  if ($('usage-enabled-toggle')) {
    $('usage-enabled-toggle').addEventListener('change', function (event) {
      usageNote = null;
      var next = sanitizeUsageSettingsLocal(usageSettings);
      next.enabled = Boolean(event.target && event.target.checked);
      usageSettings = next;
      requestSaveUsageSettings(next);
    });
  }
  if ($('usage-refresh-btn')) {
    $('usage-refresh-btn').addEventListener('click', function () {
      usageNote = null;
      requestRefreshUsage();
    });
  }

  loadLocale().then(function () {
    sendCommand('detect-request');
  });
})();

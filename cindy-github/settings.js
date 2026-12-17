/**
 * GitHub 意识设置页脚本(CSP 禁内联,外挂加载)。
 * 数据面:
 *   GET  /secrets                → [{ key, saved, tail?, hostSource?, hostAvailable? }]
 *                                  (永远拿不回 gh/PAT 值)
 *   PUT  /secrets/github_pat     → { value } 一次性入库(204)
 *   DELETE /secrets/github_pat   → 清除
 *   GET  /kv                     → 读取 PR 全局默认与按仓库覆盖配置
 *   GET  /wake                   → 叫醒电子脑(幂等)
 * 跟进模型选择优先调用宿主统一模型选择器 window.cindyUI.pickModel，无本地桥接时经
 * BroadcastChannel('cindy-github') 交由电子脑调用 cindy.pickModel。
 * PR 设置写入与测试连接均经 BroadcastChannel('cindy-github') 递活给电子脑串行执行。
 */
var MESSAGES = {
  'zh-CN': {
    globalSectionTitle: '所有任务（全局默认）',
    globalSectionHint: '对未单独设置的仓库与 PR 生效。',
    readyActionLabel: '可合并时',
    readyActionMerge: '合并',
    readyActionNotify: '通知',
    readyActionSilent: '静默',
    readyActionMergeHint: 'CI、评审与分支规则全部通过后自动合并',
    readyActionNotifyHint: 'CI、评审与分支规则全部通过后发通知提醒合并',
    readyActionSilentHint: 'CI、评审与分支规则全部通过后静默等待，不发合并提醒',
    autoMergeConfirmText: '设为「合并」后，所有仓库中已启用后台跟进的 PR 均会在可合并时自动合并。',
    autoMergeConfirmBtn: '确认开启',
    cancel: '取消',
    followLabel: '发完自动跟进',
    followHint: '本机任务发布正式 PR 后，自动跟进检查和评审。',
    followPending: '已提交，等待其他 PR 操作完成后保存…',
    followModeLabel: '跟进位置',
    followModeHint: '在独立任务中隔离运行，不打断当前对话',
    followModeCurrent: '当前任务',
    followModeIndependent: '独立任务',
    followModelLabel: '跟进模型',
    followModelHint: '后台自动跟进 PR 时使用的模型',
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
    autoRenameHint: '任务标题改成 #编号 简短主题',
    autoArchiveLabel: '合并后自动归档',
    autoArchiveHint: '看过已合并卡片、离开任务后自动归档；有未提交改动时保留',
    repoSectionTitle: '按仓库单独配置',
    repoSectionEmpty: '暂无单独配置的仓库。可在任意 PR 卡片的设置中切到「本仓库」单独调整。',
    actionsGlobalSectionTitle: 'Actions 进度与通知（全局默认）',
    actionsGlobalSectionHint: '对未单独设置的仓库生效。',
    actionsCardEnabledLabel: '启用 Actions 进度卡',
    actionsCardEnabledHint: '关闭后不再主动展示进度卡或自动开启通知，改用简短文字回复',
    actionsPending: '已提交，等待其他 Actions 操作完成后保存…',
    actionsAutoNotifyLabel: '发版/部署时自动开启状态通知',
    actionsAutoNotifyHint: '触发发版、发布或部署后自动订阅只读状态通知，不修改运行',
    actionsNotifyRuleLabel: '通知时机',
    actionsNotifyRuleHint: '选择哪些运行变化触发后台通知',
    actionsNotifyRuleExceptions: '异常与结果',
    actionsNotifyRuleFinal: '仅最终结果',
    actionsNotifyModelLabel: '通知模型',
    actionsNotifyModelHint: '后台发送 Actions 状态通知时使用的模型',
    actionsRepoSectionTitle: 'Actions 按仓库单独配置',
    actionsRepoSectionEmpty: '暂无单独配置的仓库。可在任意 Actions 进度卡的设置中切到「本仓库」单独调整。',
    repoCount: '{count} 个仓库',
    repoResetAll: '恢复默认',
    repoResetField: '恢复继承全局',
    badgeRepoOverride: '本仓库',
    stateOn: '开',
    stateOff: '关',
    accountTitle: 'GitHub 账号',
    accountHint: '优先使用本机 GitHub 登录，也可以展开下方的其他连接方式。',
    otherMethods: '其他连接方式',
    fallbackHint: '备用 Token 仅在本机 GitHub 登录不可用时使用。',
    eyeTitle: '显示或隐藏',
    tokenFormat: 'ghp_… 或 github_pat_…',
    tokenLink: '获取备用 Token ↗',
    test: '测试当前连接',
    clear: '清除',
    save: '保存',
    replace: '更换',
    hostConnected: '已连接 GitHub，可直接使用',
    hostNotConnected: '尚未连接 GitHub',
    hostPreferred: '优先使用',
    fallbackUsable: '可使用备用 Token',
    fallbackSaved: '已保存备用 Token',
    tail: '尾号 {tail}',
    placeholderReplace: '粘贴新的备用 Token 以更换(覆盖当前)',
    placeholderNew: '粘贴备用 Token',
    loadFailed: '状态加载失败,请稍后重试',
    pasteFirst: '请先粘贴 token',
    saveFailedStatus: '保存失败({status}),请重试',
    savedGhPreferred: '备用 Token 已保存；当前仍优先使用本机 GitHub 登录',
    savedManaged: '备用 Token 已保存，连接状态见上方。',
    savedTestHint: '备用 Token 已保存；点击“测试连接”可检查当前 GitHub 连接',
    saveFailed: '保存失败,请重试',
    testing: '正在检查当前 GitHub 连接…',
    testTimeout: '测试超时——电子脑未响应,请稍后重试',
    testFailed: '连接失败',
    cleared: '已清除',
    clearFailed: '清除失败,请重试',
  },
  en: {
    globalSectionTitle: 'All tasks (global defaults)',
    globalSectionHint: 'Applies to all repos and PRs without overrides.',
    readyActionLabel: 'When mergeable',
    readyActionMerge: 'Merge',
    readyActionNotify: 'Notify',
    readyActionSilent: 'Silent',
    readyActionMergeHint: 'Merge automatically once CI, reviews and rules pass',
    readyActionNotifyHint: 'Notify you to merge once CI, reviews and rules pass',
    readyActionSilentHint: 'Stay silent once ready to merge; still fixes issues and alerts if stuck',
    autoMergeConfirmText: 'When set to Merge, any followed PR in any repo will auto-merge once all checks, reviews and rules pass.',
    autoMergeConfirmBtn: 'Confirm',
    cancel: 'Cancel',
    followLabel: 'Follow after opening a PR',
    followHint: 'Automatically follow checks and reviews for new non-draft PRs published from this computer.',
    followPending: 'Submitted. It will be saved after another PR action finishes…',
    followModeLabel: 'Follow in',
    followModeHint: 'Use an isolated task so this chat stays unblocked',
    followModeCurrent: 'This task',
    followModeIndependent: 'Separate task',
    followModelLabel: 'Follow model',
    followModelHint: 'Model used for background PR follow-up rounds',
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
    autoRenameHint: 'Retitle the task as #number short topic',
    autoArchiveLabel: 'Archive after merge',
    autoArchiveHint: 'Archive after viewing the merged card and moving on; kept while uncommitted',
    repoSectionTitle: 'Per-repository overrides',
    repoSectionEmpty: 'No repository overrides yet. Switch to "This repo" in any PR card settings to customize one.',
    actionsGlobalSectionTitle: 'Actions progress & notifications (global defaults)',
    actionsGlobalSectionHint: 'Applies to repositories without Actions overrides.',
    actionsCardEnabledLabel: 'Show Actions progress cards',
    actionsCardEnabledHint: 'When off, skip cards and auto-notifications for new runs and reply in plain text',
    actionsPending: 'Submitted. It will be saved after another Actions operation finishes…',
    actionsAutoNotifyLabel: 'Auto-notify on releases & deployments',
    actionsAutoNotifyHint: 'Automatically subscribe to read-only status notifications after triggering a release or deploy',
    actionsNotifyRuleLabel: 'Notify when',
    actionsNotifyRuleHint: 'Choose which run events trigger background notifications',
    actionsNotifyRuleExceptions: 'Errors & result',
    actionsNotifyRuleFinal: 'Final result only',
    actionsNotifyModelLabel: 'Notification model',
    actionsNotifyModelHint: 'Model used for background Actions notification rounds',
    actionsRepoSectionTitle: 'Actions per-repository overrides',
    actionsRepoSectionEmpty: 'No Actions repository overrides yet. Switch to "This repo" in any Actions card settings to customize one.',
    repoCount: '{count} repos',
    repoResetAll: 'Reset to default',
    repoResetField: 'Reset to global',
    badgeRepoOverride: 'Repo',
    stateOn: 'On',
    stateOff: 'Off',
    accountTitle: 'GitHub account',
    accountHint: "This computer's GitHub login is used first. You can also expand the other connection methods below.",
    otherMethods: 'Other connection methods',
    fallbackHint: "The fallback token is used only when this computer's GitHub login is unavailable.",
    eyeTitle: 'Show or hide',
    tokenFormat: 'ghp_… or github_pat_…',
    tokenLink: 'Get a fallback token ↗',
    test: 'Test current connection',
    clear: 'Clear',
    save: 'Save',
    replace: 'Replace',
    hostConnected: 'GitHub is connected and ready to use',
    hostNotConnected: 'GitHub is not connected yet',
    hostPreferred: 'Used first',
    fallbackUsable: 'Fallback token available',
    fallbackSaved: 'Fallback token saved',
    tail: 'ending in {tail}',
    placeholderReplace: 'Paste a new fallback token to replace the current one',
    placeholderNew: 'Paste a fallback token',
    loadFailed: 'Could not load the status. Try again later.',
    pasteFirst: 'Paste a token first',
    saveFailedStatus: 'Save failed ({status}). Try again.',
    savedGhPreferred: "Fallback token saved. This computer's GitHub login is still used first.",
    savedManaged: 'Fallback token saved. See the connection status above.',
    savedTestHint: 'Fallback token saved. Click "Test current connection" to check the current GitHub connection.',
    saveFailed: 'Save failed. Try again.',
    testing: 'Checking the current GitHub connection…',
    testTimeout: 'Test timed out: the plugin did not respond. Try again later.',
    testFailed: 'Connection failed',
    cleared: 'Cleared',
    clearFailed: 'Clear failed. Try again.',
  },
  ja: {
    globalSectionTitle: 'すべてのタスク（既定値）',
    globalSectionHint: '個別設定のないリポジトリと PR に適用されます。',
    readyActionLabel: 'マージ可能時',
    readyActionMerge: 'マージ',
    readyActionNotify: '通知',
    readyActionSilent: 'サイレント',
    readyActionMergeHint: 'CI・レビュー・ルール通過後に自動マージ',
    readyActionNotifyHint: 'CI・レビュー・ルール通過後に通知してお知らせ',
    readyActionSilentHint: 'マージ可能になっても通知せず静かに待機（修正や停滞時は通知）',
    autoMergeConfirmText: '「マージ」にすると、すべてのリポジトリでフォロー中の PR がマージ可能時に自動マージされます。',
    autoMergeConfirmBtn: '有効にする',
    cancel: 'キャンセル',
    followLabel: 'PR 作成後に自動フォロー',
    followHint: 'この端末から作成したドラフト以外の PR のチェックとレビューを自動でフォローします。',
    followPending: '送信しました。ほかの PR 操作が終わると保存されます…',
    followModeLabel: 'フォロー場所',
    followModeHint: '独立タスクで実行し、現在の会話を止めません',
    followModeCurrent: 'このタスク',
    followModeIndependent: '独立タスク',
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
    autoRenameHint: 'タスク名を「#番号 短いテーマ」に変更します',
    autoArchiveLabel: 'マージ後に自動でアーカイブ',
    autoArchiveHint: 'マージ済みカードを見て離れたらアーカイブ（未コミット変更がある場合は保持）',
    repoSectionTitle: 'リポジトリ別の個別設定',
    repoSectionEmpty: '個別設定のあるリポジトリはまだありません。PR カードの設定で「このリポジトリ」に切り替えて設定できます。',
    actionsGlobalSectionTitle: 'Actions 進捗と通知（既定値）',
    actionsGlobalSectionHint: '個別設定のないリポジトリに適用されます。',
    actionsCardEnabledLabel: 'Actions 進捗カードを表示',
    actionsCardEnabledHint: 'オフにすると新しい実行のカード表示と自動通知を抑止し、簡潔なテキストで返信します',
    actionsPending: '送信しました。ほかの Actions 操作が終わると保存されます…',
    actionsAutoNotifyLabel: 'リリース・デプロイ時に自動で状態通知をオン',
    actionsAutoNotifyHint: 'リリース・公開・デプロイ開始後に読み取り専用の状態通知を自動でオンにします',
    actionsNotifyRuleLabel: '通知タイミング',
    actionsNotifyRuleHint: 'バックグラウンド通知を送るイベントを選びます',
    actionsNotifyRuleExceptions: '異常と結果',
    actionsNotifyRuleFinal: '最終結果のみ',
    actionsNotifyModelLabel: '通知モデル',
    actionsNotifyModelHint: 'バックグラウンドの Actions 通知で使うモデル',
    actionsRepoSectionTitle: 'Actions リポジトリ別の個別設定',
    actionsRepoSectionEmpty: 'Actions の個別設定があるリポジトリはまだありません。Actions カードの設定で「このリポジトリ」に切り替えて設定できます。',
    repoCount: '{count} 件',
    repoResetAll: '既定値に戻す',
    repoResetField: '全体設定に戻す',
    badgeRepoOverride: '個別',
    stateOn: 'オン',
    stateOff: 'オフ',
    accountTitle: 'GitHub アカウント',
    accountHint: 'このコンピュータの GitHub ログインを優先して使います。下のほかの接続方法を開いて使うこともできます。',
    otherMethods: 'ほかの接続方法',
    fallbackHint: '予備トークンは、このコンピュータの GitHub ログインが使えないときだけ使われます。',
    eyeTitle: '表示/非表示',
    tokenFormat: 'ghp_… または github_pat_…',
    tokenLink: '予備トークンを取得 ↗',
    test: '現在の接続をテスト',
    clear: '消去',
    save: '保存',
    replace: '差し替え',
    hostConnected: 'GitHub に接続済みで、そのまま使えます',
    hostNotConnected: 'GitHub にまだ接続していません',
    hostPreferred: '優先して使用',
    fallbackUsable: '予備トークンを使用可能',
    fallbackSaved: '予備トークンを保存済み',
    tail: '末尾 {tail}',
    placeholderReplace: '新しい予備トークンを貼り付けて差し替え(現在のものを上書き)',
    placeholderNew: '予備トークンを貼り付け',
    loadFailed: '状態を読み込めませんでした。しばらくしてから再試行してください',
    pasteFirst: '先にトークンを貼り付けてください',
    saveFailedStatus: '保存に失敗しました({status})。再試行してください',
    savedGhPreferred: '予備トークンを保存しました。引き続きこのコンピュータの GitHub ログインが優先されます',
    savedManaged: '予備トークンを保存しました。接続状態は上に表示されています。',
    savedTestHint: '予備トークンを保存しました。「現在の接続をテスト」をクリックすると、現在の GitHub 接続を確認できます',
    saveFailed: '保存に失敗しました。再試行してください',
    testing: '現在の GitHub 接続を確認しています…',
    testTimeout: 'テストがタイムアウトしました。プラグインが応答しません。しばらくしてから再試行してください',
    testFailed: '接続に失敗しました',
    cleared: '消去しました',
    clearFailed: '消去に失敗しました。再試行してください',
  },
  ko: {
    globalSectionTitle: '모든 작업(전역 기본값)',
    globalSectionHint: '개별 설정이 없는 저장소와 PR에 적용됩니다.',
    readyActionLabel: '병합 가능 시',
    readyActionMerge: '병합',
    readyActionNotify: '알림',
    readyActionSilent: '무음',
    readyActionMergeHint: 'CI·리뷰·규칙 통과 후 자동 병합',
    readyActionNotifyHint: 'CI·리뷰·규칙 통과 후 병합 알림 전송',
    readyActionSilentHint: '병합 가능 상태가 되어도 알리지 않고 대기(수정·지연 시 알림)',
    autoMergeConfirmText: "'병합'으로 설정하면 모든 저장소에서 추적 중인 PR이 병합 가능 시 자동 병합됩니다.",
    autoMergeConfirmBtn: '켜기 확인',
    cancel: '취소',
    followLabel: 'PR 생성 후 자동 팔로우',
    followHint: '이 기기에서 새로 게시한 초안이 아닌 PR의 검사와 리뷰를 자동으로 추적합니다.',
    followPending: '제출했습니다. 다른 PR 작업이 끝나면 저장됩니다…',
    followModeLabel: '팔로우 위치',
    followModeHint: '독립 작업에서 실행해 현재 대화를 막지 않습니다',
    followModeCurrent: '현재 작업',
    followModeIndependent: '독립 작업',
    followModelLabel: '팔로우 모델',
    followModelHint: '백그라운드 PR 팔로우에 사용할 모델',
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
    autoRenameHint: '작업 제목을 #번호 짧은 주제로 바꿉니다',
    autoArchiveLabel: '병합 후 자동 보관',
    autoArchiveHint: '병합된 카드를 보고 떠나면 자동 보관(미커밋 변경이 있으면 유지)',
    repoSectionTitle: '저장소별 개별 설정',
    repoSectionEmpty: '개별 설정된 저장소가 아직 없습니다. PR 카드 설정에서 "이 저장소"로 전환해 설정할 수 있습니다.',
    actionsGlobalSectionTitle: 'Actions 진행 및 알림(전역 기본값)',
    actionsGlobalSectionHint: '개별 설정이 없는 저장소에 적용됩니다.',
    actionsCardEnabledLabel: 'Actions 진행 카드 표시',
    actionsCardEnabledHint: '끄면 새 실행의 카드 표시와 자동 알림을 건너뛰고 간단한 텍스트로 답변합니다',
    actionsPending: '제출했습니다. 다른 Actions 작업이 끝나면 저장됩니다…',
    actionsAutoNotifyLabel: '릴리스·배포 시 자동으로 상태 알림 켜기',
    actionsAutoNotifyHint: '릴리스·게시·배포를 시작한 뒤 읽기 전용 상태 알림을 자동으로 켭니다',
    actionsNotifyRuleLabel: '알림 시점',
    actionsNotifyRuleHint: '백그라운드 알림을 보낼 이벤트를 선택합니다',
    actionsNotifyRuleExceptions: '오류 및 결과',
    actionsNotifyRuleFinal: '최종 결과만',
    actionsNotifyModelLabel: '알림 모델',
    actionsNotifyModelHint: '백그라운드 Actions 알림에 사용할 모델',
    actionsRepoSectionTitle: 'Actions 저장소별 개별 설정',
    actionsRepoSectionEmpty: 'Actions 개별 설정이 있는 저장소가 아직 없습니다. Actions 카드 설정에서 "이 저장소"로 전환해 설정할 수 있습니다.',
    repoCount: '{count}개 저장소',
    repoResetAll: '기본값 복원',
    repoResetField: '전역 상속으로 복원',
    badgeRepoOverride: '저장소',
    stateOn: '켜짐',
    stateOff: '꺼짐',
    accountTitle: 'GitHub 계정',
    accountHint: '이 컴퓨터의 GitHub 로그인을 우선 사용합니다. 아래의 다른 연결 방법을 펼쳐 사용할 수도 있습니다.',
    otherMethods: '다른 연결 방법',
    fallbackHint: '예비 토큰은 이 컴퓨터의 GitHub 로그인을 사용할 수 없을 때만 사용됩니다.',
    eyeTitle: '표시 또는 숨기기',
    tokenFormat: 'ghp_… 또는 github_pat_…',
    tokenLink: '예비 토큰 받기 ↗',
    test: '현재 연결 테스트',
    clear: '지우기',
    save: '저장',
    replace: '교체',
    hostConnected: 'GitHub에 연결되어 바로 사용할 수 있습니다',
    hostNotConnected: '아직 GitHub에 연결되지 않았습니다',
    hostPreferred: '우선 사용',
    fallbackUsable: '예비 토큰 사용 가능',
    fallbackSaved: '예비 토큰 저장됨',
    tail: '끝자리 {tail}',
    placeholderReplace: '새 예비 토큰을 붙여넣어 교체(현재 토큰을 덮어씀)',
    placeholderNew: '예비 토큰 붙여넣기',
    loadFailed: '상태를 불러오지 못했습니다. 잠시 후 다시 시도하세요',
    pasteFirst: '먼저 토큰을 붙여넣으세요',
    saveFailedStatus: '저장하지 못했습니다({status}). 다시 시도하세요',
    savedGhPreferred: '예비 토큰을 저장했습니다. 지금은 여전히 이 컴퓨터의 GitHub 로그인을 우선 사용합니다',
    savedManaged: '예비 토큰을 저장했습니다. 연결 상태는 위에서 확인하세요.',
    savedTestHint: '예비 토큰을 저장했습니다. ‘현재 연결 테스트’를 누르면 현재 GitHub 연결을 확인할 수 있습니다',
    saveFailed: '저장하지 못했습니다. 다시 시도하세요',
    testing: '현재 GitHub 연결을 확인하는 중…',
    testTimeout: '테스트 시간이 초과되었습니다. 플러그인이 응답하지 않습니다. 잠시 후 다시 시도하세요',
    testFailed: '연결 실패',
    cleared: '지웠습니다',
    clearFailed: '지우지 못했습니다. 다시 시도하세요',
  },
};

(function () {
  'use strict';

  var KEY = 'github_pat';
  var bc = new BroadcastChannel('cindy-github');
  var ghAvailable = false;
  var hostManagedSetup = false;
  var currentPrSettings = null;
  var currentActionsSettings = null;
  var prSaving = false;
  var pickingModel = false;
  var openRepos = Object.create(null);
  var openActionsRepos = Object.create(null);

  function $(id) { return document.getElementById(id); }

  var hasOwn = Object.prototype.hasOwnProperty;
  var locale = 'en';

  function t(key, vars) {
    var table = MESSAGES[locale];
    var template = hasOwn.call(table, key) ? table[key] : MESSAGES.en[key];
    if (!vars) return template;
    return template.replace(/\{(\w+)\}/g, function (match, name) {
      return hasOwn.call(vars, name) ? String(vars[name]) : match;
    });
  }

  async function loadLocale() {
    var next = 'en';
    var controller = new AbortController();
    var timeout = setTimeout(function abortLocaleRequest() {
      controller.abort();
    }, 2000);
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

  /** 宿主状态卡只展示可用布尔；不缓存展示账号，避免本机切号后的旧身份误导。 */
  function renderHostAccount(available) {
    var box = $('host-account');
    box.textContent = '';
    var row = document.createElement('div');
    row.className = 'account';
    var who = document.createElement('span');
    who.className = 'who';
    who.textContent = available ? t('hostConnected') : t('hostNotConnected');
    row.appendChild(who);
    var tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = available ? t('hostPreferred') : t('fallbackUsable');
    row.appendChild(tag);
    box.appendChild(row);
  }

  /** 渲染备用 PAT 保存状态(saved + tail 指纹)。 */
  function renderFallbackAccount(saved, tail) {
    var box = $('fallback-account');
    box.textContent = '';
    if (!saved) return;
    var row = document.createElement('div');
    row.className = 'account';
    var who = document.createElement('span');
    who.className = 'who';
    who.textContent = t('fallbackSaved');
    row.appendChild(who);
    var tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = tail ? t('tail', { tail: tail }) : '';
    row.appendChild(tag);
    box.appendChild(row);
  }

  async function load() {
    try {
      var saved = false;
      var tail = '';
      var hostAvailable = false;
      var managedSetup = false;
      var list = await (await fetch('/secrets')).json();
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].key === KEY) {
          saved = Boolean(list[i].saved);
          tail = list[i].tail || '';
          hostAvailable = list[i].hostSource === 'gh-cli' && Boolean(list[i].hostAvailable);
          managedSetup = Boolean(list[i].hostManagedSetup);
        }
      }
      ghAvailable = hostAvailable;
      hostManagedSetup = managedSetup;
      $('legacy-account').hidden = managedSetup;
      $('test').hidden = managedSetup;
      if (!hostAvailable && saved) $('other-methods').open = true;
      renderHostAccount(hostAvailable);
      renderFallbackAccount(saved, tail);
      $('token').placeholder = saved ? t('placeholderReplace') : t('placeholderNew');
      $('save').textContent = saved ? t('replace') : t('save');
      $('test').disabled = !hostAvailable && !saved;
      $('clear').disabled = !saved;
    } catch (e) {
      showStatus(t('loadFailed'));
    }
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

  async function save() {
    var input = $('token');
    var value = input.value.trim();
    if (!value) { showStatus(t('pasteFirst')); return; }
    $('save').disabled = true;
    try {
      var r = await fetch('/secrets/' + KEY, { method: 'PUT', body: JSON.stringify({ value: value }) });
      if (r.status !== 204) { showStatus(t('saveFailedStatus', { status: r.status }), true); return; }
      if (bc && typeof bc.postMessage === 'function') bc.postMessage({ type: 'auth-changed' });
      input.value = '';
      syncEye();
      await load();
      if (ghAvailable) showStatus(t('savedGhPreferred'));
      else if (hostManagedSetup) showStatus(t('savedManaged'));
      else showStatus(t('savedTestHint'));
    } catch (e) {
      showStatus(t('saveFailed'), true);
    } finally {
      $('save').disabled = false;
    }
  }

  /* ── PR 全局默认设置与按仓库单独配置 ──────────────────────────────── */

  function readyActionFromEntry(entry) {
    if (!entry || typeof entry !== 'object') return null;
    if (entry.readyAction === 'silent') return 'silent';
    if (entry.readyAction === 'notify') return 'notify';
    if (entry.enabled === false) return 'notify';
    if (entry.enabled === true && entry.actor) return 'merge';
    return null;
  }

  function readyActionChoiceLabel(action) {
    if (action === 'merge') return t('readyActionMerge');
    if (action === 'silent') return t('readyActionSilent');
    return t('readyActionNotify');
  }

  function readyActionHintText(action) {
    if (action === 'merge') return t('readyActionMergeHint');
    if (action === 'silent') return t('readyActionSilentHint');
    return t('readyActionNotifyHint');
  }

  function normalizePrSettingsFromKv(kv) {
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
    if (s.autoMergeRepos && typeof s.autoMergeRepos === 'object') {
      var ak = Object.keys(s.autoMergeRepos);
      for (var j = 0; j < ak.length; j++) {
        var k = ak[j].toLowerCase();
        var am = s.autoMergeRepos[ak[j]];
        if (am && am.enabled === true && am.actor && !(repoOverrides[k] && repoOverrides[k].autoMerge)) {
          repoOverrides[k] = Object.assign({}, repoOverrides[k], { autoMerge: am });
        }
      }
    }
    var autoMergeGlobal = s.autoMergeGlobal && s.autoMergeGlobal.enabled === true && s.autoMergeGlobal.actor ? s.autoMergeGlobal : null;
    var readyAction = autoMergeGlobal ? 'merge' : (s.readyAction === 'silent' ? 'silent' : 'notify');
    return {
      autoRename: s.autoRename === true,
      autoFollow: s.autoFollow === true,
      autoArchive: s.autoArchive === true,
      independentFollow: s.independentFollow === true,
      readyAction: readyAction,
      autoMergeGlobal: autoMergeGlobal,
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
    if (prSaving || pickingModel) return;
    var ui = getPageModelPicker();
    if (ui) {
      pickingModel = true;
      setGlobalControlsDisabled(true);
      if (currentPrSettings) renderRepoOverrides(currentPrSettings);
      if (currentActionsSettings) renderActionsRepoOverrides(currentActionsSettings);
      $('follow-status').textContent = '';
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
          void sendPrSettingsUpdate(upd);
          return;
        }
      }
      if (currentPrSettings) renderPrSettings(currentPrSettings);
      if (currentActionsSettings) renderActionsSettings(currentActionsSettings);
      else if (!currentPrSettings) setGlobalControlsDisabled(prSaving);
      if (result && result.ok === false && result.errorCode && result.errorCode !== 'CANCELLED') {
        $('follow-status').textContent = t('followModelPickFailed', { detail: result.message || result.errorCode });
      }
      return;
    }

    var payload = { type: 'pr-settings-pick-model', scope: scope };
    if (scope === 'repo' && repo) payload.repo = repo;
    if (currentModel && currentModel.route) payload.initial = currentModel.route;
    sendChannelRequest(payload, 'pr-settings-updated', function (ok, msg) {
      if (ok && msg && msg.cancelled) {
        if (currentPrSettings) renderPrSettings(currentPrSettings);
        if (currentActionsSettings) renderActionsSettings(currentActionsSettings);
        else if (!currentPrSettings) void loadFollowSetting();
      } else if (ok && msg && msg.settings) {
        renderPrSettings(normalizePrSettingsFromKv({ prCard: msg.settings }));
        if (currentActionsSettings) renderActionsSettings(currentActionsSettings);
      } else {
        void loadFollowSetting();
      }
    }, 95000);
  }

  function setGlobalControlsDisabled(disabled) {
    $('global-ready-merge').disabled = disabled;
    $('global-ready-notify').disabled = disabled;
    $('global-ready-silent').disabled = disabled;
    $('follow-after-open').disabled = disabled;
    $('global-mode-current').disabled = disabled;
    $('global-mode-independent').disabled = disabled;
    $('global-follow-model').disabled = disabled;
    $('global-follow-model-clear').disabled = disabled;
    $('global-auto-rename').disabled = disabled;
    $('global-auto-archive').disabled = disabled;
    $('global-actions-card-enabled').disabled = disabled;
    $('global-actions-auto-notify').disabled = disabled;
    $('global-actions-rule-exceptions').disabled = disabled;
    $('global-actions-rule-final').disabled = disabled;
    $('global-actions-notify-model').disabled = disabled;
    $('global-actions-notify-model-clear').disabled = disabled;
  }

  function renderGlobalSettings(s) {
    var globalRa = s.readyAction || (s.autoMergeGlobal && s.autoMergeGlobal.enabled === true ? 'merge' : 'notify');
    var globalRaIds = [
      ['global-ready-merge', 'merge'],
      ['global-ready-notify', 'notify'],
      ['global-ready-silent', 'silent'],
    ];
    for (var gi = 0; gi < globalRaIds.length; gi++) {
      var gBtn = $(globalRaIds[gi][0]);
      var gActive = globalRa === globalRaIds[gi][1];
      gBtn.classList.toggle('active', gActive);
      gBtn.setAttribute('aria-pressed', gActive ? 'true' : 'false');
    }
    $('global-ready-action-hint').textContent = readyActionHintText(globalRa);
    if (globalRa === 'merge') $('global-auto-merge-confirm').hidden = true;
    var followSwitch = $('follow-after-open');
    followSwitch.checked = s.autoFollow === true;
    followSwitch.indeterminate = false;
    $('global-mode-current').classList.toggle('active', !s.independentFollow);
    $('global-mode-independent').classList.toggle('active', s.independentFollow === true);
    renderModelTrigger($('global-follow-model'), s.followModel, $('global-follow-model-hint'), t('followModelHint'));
    $('global-follow-model-clear').hidden = !s.followModel;
    $('global-auto-rename').checked = s.autoRename === true;
    $('global-auto-archive').checked = s.autoArchive === true;
    setGlobalControlsDisabled(prSaving || pickingModel);
  }

  function repoOverrideSummary(repoOv) {
    var tags = [];
    var repoRa = readyActionFromEntry(repoOv.autoMerge);
    if (repoRa) {
      tags.push(t('readyActionLabel') + ': ' + readyActionChoiceLabel(repoRa));
    }
    if (hasOwn.call(repoOv, 'autoFollow')) {
      tags.push(t('followLabel') + ': ' + (repoOv.autoFollow ? t('stateOn') : t('stateOff')));
    }
    if (hasOwn.call(repoOv, 'independentFollow')) {
      tags.push(t('followModeLabel') + ': ' + (repoOv.independentFollow ? t('followModeIndependent') : t('followModeCurrent')));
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
    if (!overridden) return null;
    var span = document.createElement('span');
    span.className = 'override-pill';
    span.textContent = t('badgeRepoOverride');
    return span;
  }

  function makeRepoResetBtn(repo, key, overridden) {
    if (!overridden) return null;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'reset-icon';
    btn.textContent = '↺';
    btn.title = t('repoResetField');
    btn.disabled = prSaving || pickingModel;
    btn.addEventListener('click', function () {
      void sendPrSettingsUpdate({ op: 'reset-repo-key', repo: repo, key: key });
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
    var badge = makeRepoBadge(overridden);
    if (badge) ctrl.appendChild(badge);
    var resetBtn = makeRepoResetBtn(repo, key, overridden);
    if (resetBtn) ctrl.appendChild(resetBtn);
    var input = document.createElement('input');
    input.type = 'checkbox';
    if (typeof input.setAttribute === 'function') input.setAttribute('role', 'switch');
    input.checked = Boolean(checked);
    input.disabled = prSaving || pickingModel;
    input.addEventListener('change', function () {
      void sendPrSettingsUpdate({ op: 'set', scope: 'repo', repo: repo, key: key, value: Boolean(input.checked) });
    });
    ctrl.appendChild(input);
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
    var globalRa = s.readyAction || (s.autoMergeGlobal && s.autoMergeGlobal.enabled === true ? 'merge' : 'notify');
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
        resetAll.disabled = prSaving || pickingModel;
        resetAll.addEventListener('click', function (ev) {
          if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
          if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
          void sendPrSettingsUpdate({ op: 'reset-repo', repo: repo });
        });
        summary.appendChild(resetAll);
        item.appendChild(summary);

        var body = document.createElement('div');
        body.className = 'repo-body';
        var repoRaOv = readyActionFromEntry(repoOv.autoMerge);
        var hasRaOv = Boolean(repoRaOv);
        var raVal = hasRaOv ? repoRaOv : globalRa;
        var raRow = document.createElement('div');
        raRow.className = 'row';
        var raText = document.createElement('div');
        raText.className = 'row-text';
        var raTitle = document.createElement('div');
        raTitle.className = 'row-title';
        raTitle.textContent = t('readyActionLabel');
        var raHint = document.createElement('div');
        raHint.className = 'row-hint';
        raHint.textContent = readyActionHintText(raVal);
        raText.appendChild(raTitle);
        raText.appendChild(raHint);
        var raCtrl = document.createElement('div');
        raCtrl.className = 'row-ctrl';
        var raBadge = makeRepoBadge(hasRaOv);
        if (raBadge) raCtrl.appendChild(raBadge);
        var raReset = makeRepoResetBtn(repo, 'readyAction', hasRaOv);
        if (raReset) raCtrl.appendChild(raReset);
        var raSeg = document.createElement('div');
        raSeg.className = 'seg';
        var raChoices = [
          { val: 'merge', label: t('readyActionMerge') },
          { val: 'notify', label: t('readyActionNotify') },
          { val: 'silent', label: t('readyActionSilent') },
        ];
        for (var rc = 0; rc < raChoices.length; rc++) {
          (function (choice) {
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'seg-btn' + (raVal === choice.val ? ' active' : '');
            btn.setAttribute('aria-pressed', raVal === choice.val ? 'true' : 'false');
            btn.textContent = choice.label;
            btn.disabled = prSaving || pickingModel;
            btn.addEventListener('click', function () {
              if (raVal === choice.val) return;
              void sendPrSettingsUpdate({ op: 'set', scope: 'repo', repo: repo, key: 'readyAction', value: choice.val });
            });
            raSeg.appendChild(btn);
          })(raChoices[rc]);
        }
        raCtrl.appendChild(raSeg);
        raRow.appendChild(raText);
        raRow.appendChild(raCtrl);
        body.appendChild(raRow);

        var hasFollowOv = hasOwn.call(repoOv, 'autoFollow');
        var followVal = hasFollowOv ? Boolean(repoOv.autoFollow) : s.autoFollow;
        body.appendChild(makeRepoToggleRow(repo, 'autoFollow', 'followLabel', 'followHint', followVal, hasFollowOv));

        var sub = document.createElement('div');
        sub.className = 'sub-group';

        var hasIndOv = hasOwn.call(repoOv, 'independentFollow');
        var indVal = hasIndOv ? Boolean(repoOv.independentFollow) : s.independentFollow;
        var modeRow = document.createElement('div');
        modeRow.className = 'row';
        var modeText = document.createElement('div');
        modeText.className = 'row-text';
        var modeTitle = document.createElement('div');
        modeTitle.className = 'row-title';
        modeTitle.textContent = t('followModeLabel');
        modeText.appendChild(modeTitle);
        var modeCtrl = document.createElement('div');
        modeCtrl.className = 'row-ctrl';
        var modeBadge = makeRepoBadge(hasIndOv);
        if (modeBadge) modeCtrl.appendChild(modeBadge);
        var modeReset = makeRepoResetBtn(repo, 'independentFollow', hasIndOv);
        if (modeReset) modeCtrl.appendChild(modeReset);
        var seg = document.createElement('div');
        seg.className = 'seg';
        var btnCur = document.createElement('button');
        btnCur.type = 'button';
        btnCur.className = 'seg-btn' + (!indVal ? ' active' : '');
        btnCur.textContent = t('followModeCurrent');
        btnCur.disabled = prSaving || pickingModel;
        btnCur.addEventListener('click', function () {
          void sendPrSettingsUpdate({ op: 'set', scope: 'repo', repo: repo, key: 'independentFollow', value: false });
        });
        var btnInd = document.createElement('button');
        btnInd.type = 'button';
        btnInd.className = 'seg-btn' + (indVal ? ' active' : '');
        btnInd.textContent = t('followModeIndependent');
        btnInd.disabled = prSaving || pickingModel;
        btnInd.addEventListener('click', function () {
          void sendPrSettingsUpdate({ op: 'set', scope: 'repo', repo: repo, key: 'independentFollow', value: true });
        });
        seg.appendChild(btnCur);
        seg.appendChild(btnInd);
        modeCtrl.appendChild(seg);
        modeRow.appendChild(modeText);
        modeRow.appendChild(modeCtrl);
        sub.appendChild(modeRow);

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
        var modelBadge = makeRepoBadge(hasModelOv);
        if (modelBadge) modelCtrl.appendChild(modelBadge);
        var modelReset = makeRepoResetBtn(repo, 'followModel', hasModelOv);
        if (modelReset) modelCtrl.appendChild(modelReset);
        if (!supportsPageClearOption() && modelVal) {
          var clearBtn = document.createElement('button');
          clearBtn.type = 'button';
          clearBtn.className = 'model-clear-btn';
          clearBtn.textContent = t('followModelTask');
          clearBtn.title = t('followModelClear');
          clearBtn.disabled = prSaving || pickingModel;
          clearBtn.addEventListener('click', function () {
            void sendPrSettingsUpdate({ op: 'set', scope: 'repo', repo: repo, key: 'followModel', value: null });
          });
          modelCtrl.appendChild(clearBtn);
        }
        var modelBtn = document.createElement('button');
        modelBtn.type = 'button';
        modelBtn.className = 'model-trigger';
        renderModelTrigger(modelBtn, modelVal, modelHint, '');
        modelBtn.disabled = prSaving || pickingModel;
        modelBtn.addEventListener('click', function () {
          void pickFollowModel(modelBtn, 'repo', repo, modelVal);
        });
        modelCtrl.appendChild(modelBtn);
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

  function renderPrSettings(s) {
    currentPrSettings = s;
    renderGlobalSettings(s);
    renderRepoOverrides(s);
  }

  /* ── Actions 全局默认设置与按仓库单独配置 ────────────────────────── */

  function normalizeActionsSettingsFromKv(kv) {
    var s = kv && kv.actionsCard && typeof kv.actionsCard === 'object' ? kv.actionsCard : {};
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
      cardEnabled: s.cardEnabled !== false,
      autoNotify: s.autoNotify === true,
      notifyRule: s.notifyRule === 'final' ? 'final' : 'exceptions',
      notifyModel: s.notifyModel && s.notifyModel.route ? s.notifyModel : null,
      repoOverrides: repoOverrides,
    };
  }

  function renderGlobalActionsSettings(s) {
    $('global-actions-card-enabled').checked = s.cardEnabled !== false;
    $('global-actions-auto-notify').checked = s.autoNotify === true;
    $('global-actions-rule-exceptions').classList.toggle('active', s.notifyRule !== 'final');
    $('global-actions-rule-final').classList.toggle('active', s.notifyRule === 'final');
    renderModelTrigger($('global-actions-notify-model'), s.notifyModel, $('global-actions-notify-model-hint'), t('actionsNotifyModelHint'));
    $('global-actions-notify-model-clear').hidden = !s.notifyModel;
    setGlobalControlsDisabled(prSaving || pickingModel);
  }

  function actionsRepoOverrideSummary(repoOv) {
    var tags = [];
    if (hasOwn.call(repoOv, 'cardEnabled')) {
      tags.push(t('actionsCardEnabledLabel') + ': ' + (repoOv.cardEnabled ? t('stateOn') : t('stateOff')));
    }
    if (hasOwn.call(repoOv, 'autoNotify')) {
      tags.push(t('actionsAutoNotifyLabel') + ': ' + (repoOv.autoNotify ? t('stateOn') : t('stateOff')));
    }
    if (hasOwn.call(repoOv, 'notifyRule')) {
      tags.push(t('actionsNotifyRuleLabel') + ': ' + (repoOv.notifyRule === 'final' ? t('actionsNotifyRuleFinal') : t('actionsNotifyRuleExceptions')));
    }
    if (hasOwn.call(repoOv, 'notifyModel')) {
      var modelName = repoOv.notifyModel && (repoOv.notifyModel.label || (repoOv.notifyModel.route && repoOv.notifyModel.route.model));
      tags.push(t('actionsNotifyModelLabel') + ': ' + (modelName || t('followModelTask')));
    }
    return tags;
  }

  function makeActionsRepoResetBtn(repo, key, overridden) {
    if (!overridden) return null;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'reset-icon';
    btn.textContent = '↺';
    btn.title = t('repoResetField');
    btn.disabled = prSaving || pickingModel;
    btn.addEventListener('click', function () {
      void sendActionsSettingsUpdate({ op: 'reset-repo-key', repo: repo, key: key });
    });
    return btn;
  }

  function makeActionsRepoToggleRow(repo, key, labelKey, hintKey, checked, overridden) {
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
    var badge = makeRepoBadge(overridden);
    if (badge) ctrl.appendChild(badge);
    var resetBtn = makeActionsRepoResetBtn(repo, key, overridden);
    if (resetBtn) ctrl.appendChild(resetBtn);
    var input = document.createElement('input');
    input.type = 'checkbox';
    if (typeof input.setAttribute === 'function') input.setAttribute('role', 'switch');
    input.checked = Boolean(checked);
    input.disabled = prSaving || pickingModel;
    input.addEventListener('change', function () {
      void sendActionsSettingsUpdate({ op: 'set', scope: 'repo', repo: repo, key: key, value: Boolean(input.checked) });
    });
    ctrl.appendChild(input);
    row.appendChild(text);
    row.appendChild(ctrl);
    return row;
  }

  function renderActionsRepoOverrides(s) {
    var listEl = $('actions-repo-overrides-list');
    var countEl = $('actions-repo-overrides-count');
    listEl.textContent = '';
    var repos = Object.keys(s.repoOverrides || {}).sort();
    countEl.hidden = repos.length === 0;
    if (repos.length > 0) countEl.textContent = t('repoCount', { count: repos.length });
    if (repos.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'repo-empty';
      empty.textContent = t('actionsRepoSectionEmpty');
      listEl.appendChild(empty);
      return;
    }
    for (var i = 0; i < repos.length; i++) {
      (function (repo) {
        var repoOv = s.repoOverrides[repo] || {};
        var item = document.createElement('details');
        item.className = 'repo-item';
        item.open = Boolean(openActionsRepos[repo]);
        item.addEventListener('toggle', function () {
          if (item.open) openActionsRepos[repo] = true;
          else delete openActionsRepos[repo];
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
        var tags = actionsRepoOverrideSummary(repoOv);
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
        resetAll.disabled = prSaving || pickingModel;
        resetAll.addEventListener('click', function (ev) {
          if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
          if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
          void sendActionsSettingsUpdate({ op: 'reset-repo', repo: repo });
        });
        summary.appendChild(resetAll);
        item.appendChild(summary);

        var body = document.createElement('div');
        body.className = 'repo-body';

        var hasCardOv = hasOwn.call(repoOv, 'cardEnabled');
        var cardVal = hasCardOv ? Boolean(repoOv.cardEnabled) : s.cardEnabled;
        body.appendChild(makeActionsRepoToggleRow(repo, 'cardEnabled', 'actionsCardEnabledLabel', 'actionsCardEnabledHint', cardVal, hasCardOv));

        var hasAutoOv = hasOwn.call(repoOv, 'autoNotify');
        var autoVal = hasAutoOv ? Boolean(repoOv.autoNotify) : s.autoNotify;
        body.appendChild(makeActionsRepoToggleRow(repo, 'autoNotify', 'actionsAutoNotifyLabel', 'actionsAutoNotifyHint', autoVal, hasAutoOv));

        var sub = document.createElement('div');
        sub.className = 'sub-group';

        var hasRuleOv = hasOwn.call(repoOv, 'notifyRule');
        var ruleVal = hasRuleOv ? (repoOv.notifyRule === 'final' ? 'final' : 'exceptions') : s.notifyRule;
        var ruleRow = document.createElement('div');
        ruleRow.className = 'row';
        var ruleText = document.createElement('div');
        ruleText.className = 'row-text';
        var ruleTitle = document.createElement('div');
        ruleTitle.className = 'row-title';
        ruleTitle.textContent = t('actionsNotifyRuleLabel');
        ruleText.appendChild(ruleTitle);
        var ruleCtrl = document.createElement('div');
        ruleCtrl.className = 'row-ctrl';
        var ruleBadge = makeRepoBadge(hasRuleOv);
        if (ruleBadge) ruleCtrl.appendChild(ruleBadge);
        var ruleReset = makeActionsRepoResetBtn(repo, 'notifyRule', hasRuleOv);
        if (ruleReset) ruleCtrl.appendChild(ruleReset);
        var seg = document.createElement('div');
        seg.className = 'seg';
        var btnExc = document.createElement('button');
        btnExc.type = 'button';
        btnExc.className = 'seg-btn' + (ruleVal !== 'final' ? ' active' : '');
        btnExc.textContent = t('actionsNotifyRuleExceptions');
        btnExc.disabled = prSaving || pickingModel;
        btnExc.addEventListener('click', function () {
          void sendActionsSettingsUpdate({ op: 'set', scope: 'repo', repo: repo, key: 'notifyRule', value: 'exceptions' });
        });
        var btnFin = document.createElement('button');
        btnFin.type = 'button';
        btnFin.className = 'seg-btn' + (ruleVal === 'final' ? ' active' : '');
        btnFin.textContent = t('actionsNotifyRuleFinal');
        btnFin.disabled = prSaving || pickingModel;
        btnFin.addEventListener('click', function () {
          void sendActionsSettingsUpdate({ op: 'set', scope: 'repo', repo: repo, key: 'notifyRule', value: 'final' });
        });
        seg.appendChild(btnExc);
        seg.appendChild(btnFin);
        ruleCtrl.appendChild(seg);
        ruleRow.appendChild(ruleText);
        ruleRow.appendChild(ruleCtrl);
        sub.appendChild(ruleRow);

        var hasModelOv = hasOwn.call(repoOv, 'notifyModel');
        var modelVal = hasModelOv ? (repoOv.notifyModel || null) : s.notifyModel;
        var modelRow = document.createElement('div');
        modelRow.className = 'row';
        var modelText = document.createElement('div');
        modelText.className = 'row-text';
        var modelTitle = document.createElement('div');
        modelTitle.className = 'row-title';
        modelTitle.textContent = t('actionsNotifyModelLabel');
        var modelHint = document.createElement('div');
        modelHint.className = 'row-hint';
        modelText.appendChild(modelTitle);
        modelText.appendChild(modelHint);
        var modelCtrl = document.createElement('div');
        modelCtrl.className = 'row-ctrl';
        var modelBadge = makeRepoBadge(hasModelOv);
        if (modelBadge) modelCtrl.appendChild(modelBadge);
        var modelReset = makeActionsRepoResetBtn(repo, 'notifyModel', hasModelOv);
        if (modelReset) modelCtrl.appendChild(modelReset);
        if (!supportsPageClearOption() && modelVal) {
          var clearBtn = document.createElement('button');
          clearBtn.type = 'button';
          clearBtn.className = 'model-clear-btn';
          clearBtn.textContent = t('followModelTask');
          clearBtn.title = t('followModelClear');
          clearBtn.disabled = prSaving || pickingModel;
          clearBtn.addEventListener('click', function () {
            void sendActionsSettingsUpdate({ op: 'set', scope: 'repo', repo: repo, key: 'notifyModel', value: null });
          });
          modelCtrl.appendChild(clearBtn);
        }
        var modelBtn = document.createElement('button');
        modelBtn.type = 'button';
        modelBtn.className = 'model-trigger';
        renderModelTrigger(modelBtn, modelVal, modelHint, '');
        modelBtn.disabled = prSaving || pickingModel;
        modelBtn.addEventListener('click', function () {
          void pickActionsNotifyModel(modelBtn, 'repo', repo, modelVal);
        });
        modelCtrl.appendChild(modelBtn);
        modelRow.appendChild(modelText);
        modelRow.appendChild(modelCtrl);
        sub.appendChild(modelRow);

        body.appendChild(sub);
        item.appendChild(body);
        listEl.appendChild(item);
      })(repos[i]);
    }
  }

  function renderActionsSettings(s) {
    currentActionsSettings = s;
    renderGlobalActionsSettings(s);
    renderActionsRepoOverrides(s);
  }

  async function pickActionsNotifyModel(triggerBtn, scope, repo, currentModel) {
    if (prSaving || pickingModel) return;
    var ui = getPageModelPicker();
    if (ui) {
      pickingModel = true;
      setGlobalControlsDisabled(true);
      if (currentPrSettings) renderRepoOverrides(currentPrSettings);
      if (currentActionsSettings) renderActionsRepoOverrides(currentActionsSettings);
      $('actions-status').textContent = '';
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
          var upd = { op: 'set', scope: scope, key: 'notifyModel', value: nextValue };
          if (scope === 'repo' && repo) upd.repo = repo;
          void sendActionsSettingsUpdate(upd);
          return;
        }
      }
      if (currentPrSettings) renderPrSettings(currentPrSettings);
      if (currentActionsSettings) renderActionsSettings(currentActionsSettings);
      else setGlobalControlsDisabled(prSaving);
      if (result && result.ok === false && result.errorCode && result.errorCode !== 'CANCELLED') {
        $('actions-status').textContent = t('followModelPickFailed', { detail: result.message || result.errorCode });
      }
      return;
    }

    var payload = { type: 'actions-settings-pick-model', scope: scope };
    if (scope === 'repo' && repo) payload.repo = repo;
    if (currentModel && currentModel.route) payload.initial = currentModel.route;
    sendChannelRequest(payload, 'actions-settings-updated', function (ok, msg) {
      if (ok && msg && msg.cancelled) {
        if (currentActionsSettings) renderActionsSettings(currentActionsSettings);
        if (currentPrSettings) renderPrSettings(currentPrSettings);
        else if (!currentActionsSettings) void loadFollowSetting();
      } else if (ok && msg && msg.settings) {
        renderActionsSettings(normalizeActionsSettingsFromKv({ actionsCard: msg.settings }));
        if (currentPrSettings) renderPrSettings(currentPrSettings);
      } else {
        void loadFollowSetting();
      }
    }, 95000, 'actions-status', 'actionsPending');
  }

  var followSwitch = $('follow-after-open');
  async function loadFollowSetting() {
    setGlobalControlsDisabled(true);
    try {
      var response = await fetch('/kv');
      if (!response.ok) throw new Error();
      var kv = await response.json();
      renderPrSettings(normalizePrSettingsFromKv(kv));
      renderActionsSettings(normalizeActionsSettingsFromKv(kv));
    } catch (e) {
      followSwitch.indeterminate = true;
      $('follow-status').textContent = t('loadFailed');
    }
  }

  function sendChannelRequest(payload, replyType, onDone, timeoutMs, statusId, pendingKey) {
    var statusEl = $(statusId || 'follow-status');
    prSaving = true;
    setGlobalControlsDisabled(true);
    if (currentPrSettings) renderRepoOverrides(currentPrSettings);
    if (currentActionsSettings) renderActionsRepoOverrides(currentActionsSettings);
    statusEl.textContent = '';
    var reqId = crypto.randomUUID();
    var sent = false;
    var ping = function () { bc.postMessage({ type: 'pr-settings-ping', reqId: reqId }); };
    var timer;
    var timeout;
    function finish(ok, msg) {
      clearInterval(timer);
      clearTimeout(timeout);
      bc.removeEventListener('message', onReply);
      prSaving = false;
      statusEl.textContent = ok ? '' : ((msg && msg.message) || t('saveFailed'));
      onDone(ok, msg);
    }
    function onReply(event) {
      var msg = event.data;
      if (!msg || msg.reqId !== reqId) return;
      if (msg.type === 'pr-settings-ready' && !sent) {
        sent = true;
        clearInterval(timer);
        bc.postMessage(Object.assign({ reqId: reqId }, payload));
      } else if (msg.type === replyType) {
        finish(msg.ok === true, msg);
      }
    }
    bc.addEventListener('message', onReply);
    timer = setInterval(ping, 400);
    timeout = setTimeout(function () {
      if (!sent) { finish(false); return; }
      clearInterval(timer);
      statusEl.textContent = pendingKey === 'actionsPending' ? t('actionsPending') : t('followPending');
    }, timeoutMs || 15000);
    ping();
    void fetch('/wake').catch(function () { /* timeout reports the failure */ });
  }

  async function sendPrSettingsUpdate(update) {
    sendChannelRequest(Object.assign({ type: 'pr-settings-update' }, update), 'pr-settings-updated', function (ok, msg) {
      if (ok && msg && msg.settings) {
        renderPrSettings(normalizePrSettingsFromKv({ prCard: msg.settings }));
        if (currentActionsSettings) renderActionsSettings(currentActionsSettings);
      } else {
        void loadFollowSetting();
      }
    });
  }

  async function sendActionsSettingsUpdate(update) {
    sendChannelRequest(Object.assign({ type: 'actions-settings-update' }, update), 'actions-settings-updated', function (ok, msg) {
      if (ok && msg && msg.settings) {
        renderActionsSettings(normalizeActionsSettingsFromKv({ actionsCard: msg.settings }));
        if (currentPrSettings) renderPrSettings(currentPrSettings);
      } else {
        void loadFollowSetting();
      }
    }, 15000, 'actions-status', 'actionsPending');
  }

  followSwitch.addEventListener('change', async function () {
    var enabled = followSwitch.checked;
    sendChannelRequest({ type: 'pr-settings-save', enabled: enabled }, 'pr-settings-saved', function () {
      void loadFollowSetting();
    });
  });

  $('global-ready-merge').addEventListener('click', function () {
    var cur = currentPrSettings ? currentPrSettings.readyAction : 'notify';
    if (cur === 'merge') return;
    $('global-auto-merge-confirm').hidden = false;
  });
  $('global-ready-notify').addEventListener('click', function () {
    $('global-auto-merge-confirm').hidden = true;
    var cur = currentPrSettings ? currentPrSettings.readyAction : 'notify';
    if (cur === 'notify') return;
    void sendPrSettingsUpdate({ op: 'set', scope: 'global', key: 'readyAction', value: 'notify' });
  });
  $('global-ready-silent').addEventListener('click', function () {
    $('global-auto-merge-confirm').hidden = true;
    var cur = currentPrSettings ? currentPrSettings.readyAction : 'notify';
    if (cur === 'silent') return;
    void sendPrSettingsUpdate({ op: 'set', scope: 'global', key: 'readyAction', value: 'silent' });
  });
  $('global-auto-merge-cancel').addEventListener('click', function () {
    $('global-auto-merge-confirm').hidden = true;
  });
  $('global-auto-merge-confirm-btn').addEventListener('click', function () {
    $('global-auto-merge-confirm').hidden = true;
    void sendPrSettingsUpdate({ op: 'set', scope: 'global', key: 'readyAction', value: 'merge' });
  });
  $('global-mode-current').addEventListener('click', function () {
    void sendPrSettingsUpdate({ op: 'set', scope: 'global', key: 'independentFollow', value: false });
  });
  $('global-mode-independent').addEventListener('click', function () {
    void sendPrSettingsUpdate({ op: 'set', scope: 'global', key: 'independentFollow', value: true });
  });
  $('global-follow-model').addEventListener('click', function () {
    void pickFollowModel($('global-follow-model'), 'global', '', currentPrSettings ? currentPrSettings.followModel : null);
  });
  $('global-follow-model-clear').addEventListener('click', function () {
    void sendPrSettingsUpdate({ op: 'set', scope: 'global', key: 'followModel', value: null });
  });
  $('global-auto-rename').addEventListener('change', function () {
    void sendPrSettingsUpdate({ op: 'set', scope: 'global', key: 'autoRename', value: Boolean($('global-auto-rename').checked) });
  });
  $('global-auto-archive').addEventListener('change', function () {
    void sendPrSettingsUpdate({ op: 'set', scope: 'global', key: 'autoArchive', value: Boolean($('global-auto-archive').checked) });
  });
  $('global-actions-card-enabled').addEventListener('change', function () {
    void sendActionsSettingsUpdate({ op: 'set', scope: 'global', key: 'cardEnabled', value: Boolean($('global-actions-card-enabled').checked) });
  });
  $('global-actions-auto-notify').addEventListener('change', function () {
    void sendActionsSettingsUpdate({ op: 'set', scope: 'global', key: 'autoNotify', value: Boolean($('global-actions-auto-notify').checked) });
  });
  $('global-actions-rule-exceptions').addEventListener('click', function () {
    void sendActionsSettingsUpdate({ op: 'set', scope: 'global', key: 'notifyRule', value: 'exceptions' });
  });
  $('global-actions-rule-final').addEventListener('click', function () {
    void sendActionsSettingsUpdate({ op: 'set', scope: 'global', key: 'notifyRule', value: 'final' });
  });
  $('global-actions-notify-model').addEventListener('click', function () {
    void pickActionsNotifyModel($('global-actions-notify-model'), 'global', '', currentActionsSettings ? currentActionsSettings.notifyModel : null);
  });
  $('global-actions-notify-model-clear').addEventListener('click', function () {
    void sendActionsSettingsUpdate({ op: 'set', scope: 'global', key: 'notifyModel', value: null });
  });

  var testSeq = 0;
  async function test() {
    var reqId = 'test-' + Date.now() + '-' + (++testSeq);
    var btn = $('test');
    btn.disabled = true;
    showStatus(t('testing'), true);
    try {
      await fetch('/wake');
    } catch (e) { /* 叫不醒也让重发兜底 */ }
    var settled = false;
    var timer = null;
    var deadline = setTimeout(function () {
      if (settled) return;
      settled = true;
      if (timer) clearInterval(timer);
      showStatus(t('testTimeout'), true);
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
      if (m.ok) {
        showStatus('');
      } else {
        showStatus(m.message || t('testFailed'), true);
      }
      void load();
    });
    var send = function () { bc.postMessage({ type: 'test-connection', reqId: reqId }); };
    send();
    timer = setInterval(function () {
      if (settled) { clearInterval(timer); return; }
      send();
    }, 400);
  }

  async function clearToken() {
    $('clear').disabled = true;
    try {
      var response = await fetch('/secrets/' + KEY, { method: 'DELETE' });
      if (response.status !== 204) throw new Error('clear-failed');
      if (bc && typeof bc.postMessage === 'function') bc.postMessage({ type: 'auth-changed' });
      showStatus(t('cleared'));
    } catch (e) {
      showStatus(t('clearFailed'));
    } finally {
      void load();
    }
  }

  $('eye').addEventListener('click', function () {
    var input = $('token');
    var reveal = input.type === 'password';
    input.type = reveal ? 'text' : 'password';
    $('eye').classList.toggle('revealed', reveal);
  });
  $('token').addEventListener('input', syncEye);
  $('save').addEventListener('click', function () { void save(); });
  $('test').addEventListener('click', function () { void test(); });
  $('clear').addEventListener('click', function () { void clearToken(); });
  $('token').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { ev.preventDefault(); void save(); }
  });
  syncEye();
  void loadLocale().then(function renderLocalized() {
    applyStaticCopy();
    void loadFollowSetting();
    void load();
  });
})();

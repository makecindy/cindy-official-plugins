/**
 * GitHub · 电子脑 —— 内置的 GitHub 服务意识(PAT 模式,仅 github.com)。
 *
 * id/指令保留 cindy- 官方命名空间；显示名直接使用 GitHub。
 *
 * 工作方式:
 * - 域名白名单代发:cindy.fetch 只能到 ghost.json 声明的域名,请求由主机代发,
 *   沙箱零直连;PAT 由主机保险库保管,只注入 api.github.com 的 Authorization,
 *   本文件没有也不可能有任何 token 字节;
 * - 工具面 = 两段式目录(FORGE_GUIDE §3.5):只声明 list_tools / call_tool 两个
 *   元工具,118 个操作按 15 个类目放在本文件的 OPS 表里——与老 lizi_github MCP
 *   的渐进式外形一致,主 agent 零学习成本;改工具只更新意识、不发应用版本;
 * - repo 级操作必须显式传 owner/repo:沙箱无文件系统,不能像老 MCP 那样从会话
 *   workdir 的 git remote 推导,由主 agent 自己推导后传入;
 * - 交卷护栏:默认递归剥掉 GitHub 响应里的 API 链接字段(保留 html_url)压体量;
 *   仅在调用方显式传 out_file 时经 fs 槽把完整 JSON 写进会话工作目录并返回路径,
 *   未传 out_file 且超 50KB 时直接截断并提示分页/缩小范围或显式传 out_file,避免
 *   在只读查询时静默污染用户的 Git 工作区;call_tool 传 raw=true 拿原样 JSON;
 * - Actions 产物 / 日志 zip:老 MCP 只返回 302 签名地址,这里升级为真下载落盘
 *   (as:'file' + save_dir 票据;GitHub 的下载跳转域已进白名单)。
 */

/* global cindy */

var API = 'https://api.github.com';
/** 交卷体量护栏(与 xd-atlassian 同款)。 */
var RESULT_MAX_CHARS = 50 * 1000;

/* ── 宿主语言(只跟随宿主 app-context / host-context-changed)──────────────
 * 运行时文案与 list_tools 第二段目录按宿主语言输出:zh-CN / en / ja / ko;不读浏览器
 * 或操作系统语言,宿主语言不在表内或取不到时回退英文(docs/localization.md)。
 * 操作名、类目名、参数名、枚举值是稳定协议,不翻译。
 * ──────────────────────────────────────────────────────────────────── */

var LOCALE_FALLBACK = 'en';
/* null = 尚未从宿主拿到语言;此时按英文回退,下次调用再取。 */
var hostLocale = null;
var localeRequest = null;

function normalizeLocale(value) {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(MESSAGES, value) ? value : LOCALE_FALLBACK;
}

function currentLocale() {
  return hostLocale || LOCALE_FALLBACK;
}

async function requestHostLocale() {
  if (typeof cindy.request !== 'function') return null;
  var timer = null;
  try {
    // 宿主不回应时不能卡住工具调用:3 秒取不到就按英文,下次调用再试。
    var r = await Promise.race([
      cindy.request({ kind: 'app-context' }),
      new Promise(function (resolve) { timer = setTimeout(function () { resolve(null); }, 3000); }),
    ]);
    var locale = r && r.ok && r.context && r.context.locale;
    return typeof locale === 'string' ? normalizeLocale(locale) : null;
  } catch (e) {
    return null;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/* 并发的 tool-call 共享同一个请求;成功后缓存,之后靠 host-context-changed 更新。 */
function ensureLocale() {
  if (hostLocale) return Promise.resolve(hostLocale);
  if (!localeRequest) {
    localeRequest = requestHostLocale().then(function (locale) {
      localeRequest = null;
      // 请求途中若已收到 host-context-changed,以事件里的新语言为准。
      if (!hostLocale && locale) hostLocale = locale;
      return currentLocale();
    });
  }
  return localeRequest;
}

var MESSAGES = {
  'zh-CN': {
    actionsInvalid: "Actions 目标或发布证据无效",
    actionsUnavailable: "暂时无法读取当前数据，可刷新重试",
    actionsScheduleUnavailable: "无法核实状态通知调度，请在自动化中检查后重试",
    actionsScheduleUnverified: "无法核实状态通知调度「{task}」；未开启新的通知。",
    actionsSameTask: "本会话已有另一张卡开启通知",
    actionsOtherTask: "已展示只读 Actions 进度卡。跳转入口已在卡片内，不要在回复中重复显示 task_url；不要在当前会话开启通知或操作原卡片。",
    actionsSameTaskNext: "本会话的另一张卡已开启通知；不要重复开启或操作原卡片。",
    actionsFollowApprovalNotice: "默认权限下，后台轮次可能需要在当前会话批准 GitHub 插件的 Actions 进度检查。未获批准时，待确认消息会保留。",
    actionsStateNotifying: "已开启通知",
    actionsNotifyUnverified: "通知状态待核实",
    actionsOtherTaskOwner: "其他任务已开启通知",
    actionsNotifyPaused: "通知已暂停",
    actionsSettings: "Actions 设置",
    actionsHideSettings: "收起设置",
    actionsSettingsUnknown: "暂时无法读取 Actions 设置，当前状态未知。请刷新后核对。",
    actionsRefreshSettings: "刷新 Actions 设置",
    actionsSettingsReadFailed: "无法读取 Actions 设置，请稍后重试；当前不能判断进度卡或自动通知是否开启。",
    actionsScopeHintRepo: "仅覆盖 {repo} 仓库的 Actions 进度卡与通知设置",
    actionsScopeHintGlobal: "作为所有仓库和任务的 Actions 默认设置",
    actionsCardEnabledTitle: "启用 Actions 进度卡",
    actionsCardEnabledHint: "关闭后不再主动展示进度卡或自动开启通知，改用简短文字回复",
    actionsAutoNotifyTitle: "发版/部署时自动开启状态通知",
    actionsAutoNotifyHint: "触发发版、发布或部署后自动订阅状态通知（只读，不修改运行）",
    actionsNotifyRuleTitle: "通知时机",
    actionsNotifyRuleHint: "选择哪些运行变化触发后台通知",
    actionsNotifyRuleExceptions: "异常与结果",
    actionsNotifyRuleFinal: "仅最终结果",
    actionsNotifyModelShort: "通知模型",
    actionsNotifyModelTaskShort: "跟随当前任务模型",
    actionsViewList: "列表",
    actionsViewDag: "依赖图",
    actionsCardDisabledNext: "用户已关闭 Actions 进度卡，未展示卡片也未开启后台通知。请仅用简短文字汇报当前状态并附运行链接，不要再次调用 actions_card。",
    actionsAttempt: "第 {attempt} 次尝试",
    actionsStepProgress: "已结束 {finished}/{total} 个步骤",
    actionsStepUnknown: "步骤总数尚未核实",
    actionsStepsHidden: "另有 {count} 个步骤未显示",
    actionsJobsHidden: "另有 {count} 个作业未显示",
    actionsFailedStep: "失败步骤：{step}",
    actionsObservedProgress: "已结束 {finished} / {total} 个作业",
    actionsProgressMayGrow: "运行期间，作业总数可能增加。",
    actionsRuleDecision: "最近一次规则判定：{result}",
    actionsRuleIdle: "没有需要通知的新变化",
    actionsRuleFiltered: "规则未选中本次事件",
    actionsRuleAllowed: "已发现需要通知的事件",
    actionsRuleAwaitingReceipt: "正在等待送达回执",
    actionsRuleDeliveryUncertain: "无法确定是否送达",
    actionsRuleRetryDeferred: "等待下次重试",
    actionsRuleRateLimited: "GitHub 请求受限，暂缓检查",
    actionsRuleScriptFailed: "规则脚本未能完成检查",
    actionsRuleCheckFailed: "暂时无法完成检查",
    actionsRunResult: "运行{state}",
    actionsJobProgress: "{finished}/{total} 个作业已结束",
    actionsGraphMinutes: "{minutes} 分 {seconds} 秒",
    actionsGraphSeconds: "{seconds} 秒",
    actionsCurrentCount: "当前 {count} 个作业",
    actionsCountUnknown: "作业总数暂不可读",
    actionsRunStart: "开始",
    actionsRunUpdate: "最后更新",
    actionsGraphJobs: "{count} 个作业",
    actionsGraphWaitingFor: "等待 {jobs}",
    actionsMatrixPending: "矩阵数量待定",
    actionsGraphNotStarted: "尚未开始",
    actionsExpanded: "已展开",
    actionsGraphPrev: "上一页",
    actionsGraphNext: "下一页",
    actionsOriginalTitle: "原始运行标题",
    actionsFollowPrompt: "检查运行进度",
    actionsFollowReport: "用原会话内的普通消息简短报告 pending_notices，只附上每项返回的 marker。先确认同一 marker 尚未出现在本会话的助手消息中，禁止重复投递、修改运行或部署。没有待处理消息时保持静默。",
    actionsAllJobs: "全部作业",
    actionsApproval: "正在等待环境批准",
    actionsPartial: "仅显示已读取的作业",
    actionsFailedJobs: "失败作业：{jobs}",
    actionsMore: "详情",
    actionsLastChecked: "最后检查",
    actionsPending: "已发现，等待送达回执",
    actionsAck: "确认已收到",
    actionsFollow: "开启通知",
    actionsStop: "关闭通知",
    actionsViewLog: "查看失败日志",
    actionsApproveOnGitHub: "去 GitHub 审批",
    actionsState_queued: "排队中",
    actionsState_requested: "已请求",
    actionsState_waiting: "等待中",
    actionsState_pending: "待开始",
    actionsState_in_progress: "运行中",
    actionsState_completed: "已结束",
    actionsState_success: "已通过",
    actionsState_failure: "失败",
    actionsState_timed_out: "超时",
    actionsState_cancelled: "已取消",
    actionsState_skipped: "已跳过",
    actionsState_neutral: "中性",
    actionsState_action_required: "需要处理",
    actionsState_stale: "已失效",
    actionsState_startup_failure: "启动失败",
    actionsState_blocked: "受阻",
    actionsState_unknown: "未知",
    actionsCancelledJob: "作业已取消：{job}",
    actionsCheckpointFailed: "未能保存本机通知记录，状态通知未开启。",
    actionsGhAuth: "后台无法读取此运行。请在运行调度的电脑上检查 gh 登录和仓库访问权限；插件备用 Token 不用于后台。",
    actionsDeliveryRetry: "本轮未发出，等待重试",
    actionsDeliveryUncertain: "无法确定是否送达；以下通知已停止自动重试。",
    status401: 'GitHub 授权未配置或已失效，请到「插件」→「GitHub」详情页重新连接账号，或更换备用 Token',
    status403RateLimit: 'GitHub 接口限流(HTTP 403 rate limit),请稍后重试',
    status403SamlSso: '组织 {org} 要求 SAML SSO 授权(HTTP 403 SAML_SSO_REQUIRED)，当前 GitHub 登录凭证尚未授权给该组织。授权链接：{url}。请调用 connect_account({kind:"plugin", id:"cindy-github", reauthorize:true, organization:"{org}"}) 刷新授权（或在终端运行 gh auth refresh -h github.com），并在 GitHub 授权页点击 {org} 旁的 Authorize；切勿只访问裸 /orgs/{org}/sso 页面或 Authorized OAuth Apps 列表页（那里的已授权勾不代表当前 token 已通过 SAML SSO）。',
    status403SamlSsoNoUrl: '组织 {org} 要求 SAML SSO 授权(HTTP 403 SAML_SSO_REQUIRED)，当前 GitHub 登录凭证尚未授权给该组织。请调用 connect_account({kind:"plugin", id:"cindy-github", reauthorize:true, organization:"{org}"}) 刷新授权（或在终端运行 gh auth refresh -h github.com），并在 GitHub 授权页点击 {org} 旁的 Authorize；切勿只访问裸 /orgs/{org}/sso 页面或 Authorized OAuth Apps 列表页。',
    status403SamlSsoGeneric: '目标组织要求 SAML SSO 授权(HTTP 403 SAML_SSO_REQUIRED)，当前 GitHub 登录凭证尚未授权给该组织。请调用 connect_account({kind:"plugin", id:"cindy-github", reauthorize:true}) 刷新授权（或在终端运行 gh auth refresh -h github.com），并在 GitHub 授权页点击对应组织旁的 Authorize。',
    samlPartialResults: 'GitHub 因 SAML SSO 限制隐藏了部分受保护组织的私有资源（X-GitHub-SSO partial-results: {orgs}）。若缺少预期私有仓库，请调用 connect_account({kind:"plugin", id:"cindy-github", reauthorize:true}) 刷新组织授权。',
    status403: '此操作没有权限(HTTP 403)，请检查仓库访问权及授权范围；账号的其他功能可能仍可使用：{detail}',
    status404: '对象不存在或无访问权(HTTP 404)',
    status422: 'GitHub 拒绝了请求参数(HTTP 422):{detail}',
    status429: 'GitHub 接口限流(HTTP 429),请稍后重试',
    statusOther: 'GitHub API 返回 HTTP {status}:{detail}',
    graphqlError: 'GitHub GraphQL 错误:{detail}',
    graphqlNoData: 'GitHub GraphQL 响应缺少 data',
    spillSaved: '完整结果已写入会话工作目录的该相对路径,用文件工具读取或交给脚本处理',
    spillFailedWithReason: '落盘未成功({reason})',
    spillFailed: '落盘未成功',
    truncated: '响应过大已截断——用 per_page / page 分页、换更窄的操作(如 get 单条),或在需要落盘时显式传 out_file',
    truncatedAfterNote: '{note};响应过大已截断——用 per_page / page 分页,或换更窄的操作(如 get 单条)',
    repoRequired: 'repo 级操作必须显式传 owner 与 repo(在 git 仓库里工作时,主 agent 可用 `git remote get-url origin` 推导后传入)',
    saveDirRequired: '下载需要落盘目录——请主 agent 调 ghost_call 时把目标目录绝对路径放在顶层 save_dir 参数',
    downloadedTo: '已存到 {path}',
    required: '需要 {fields}',
    requiredTreeEntries: '需要 tree(条目数组)',
    requiredThreadId: '需要 thread_id(list_pull_request_review_threads 可查)',
    requiredRefExample: '需要 ref(如 heads/main)',
    requiredNamesNonEmpty: '需要 names(至少一个)',
    requiredNamesArray: '需要 names(数组,可为空)',
    requiredLine: 'LINE 级评论需要 line',
    noDefaultBranch: '取不到仓库默认分支',
    noStartSha: '取不到起点分支的 sha',
    noHeadSha: '取不到分支 head sha',
    noBaseTree: '取不到 head commit 的 base tree,拒绝继续(避免建出丢失其余文件的孤儿树)',
    filesEntryFields: 'files 每项需要 path / content',
    filesEncoding: 'files[].encoding 只认 utf-8 / base64,收到:{value}',
    overviewHint: '传 category 看该类目下的操作明细;执行用 call_tool({name, args})。repo 级操作必须显式传 owner/repo。',
    categoryHint: '执行用 call_tool({name, args});参数记法:* 必填,pp = per_page/page。',
    unknownCategory: '未知类目:{category}(可用:{available})',
    requiredName: '需要 name(list_tools 可查)',
    briefScope: '请提供 1 到 10 个明确的 owner/repo。可选日期用 YYYY-MM-DD，代发项限范围内的 owner/repo#编号，简报只读，不支持 out_file。',
    briefUnavailable: '未能生成贡献简报，无法确认待办。',
    unknownOperation: '未知操作:{name}——用 list_tools 查目录(类目:{categories})',
    withOperationParams: '{error}\n该操作参数:{params}',
    unknownTool: '未知工具:{tool}',
    agentSettingsChanged: '设置刚被改过，请重新读取后再改',
    agentSettingsNeedsUser: '{setting}：开启自动合并或改写提交重推，需要你本人在 GitHub 插件设置页确认。其他设置没有改动',
    agentSettingsModelMissing: '所选位置没有提供 {model}（{provider}），设置没有改动。请从可用模型里重新选择',
    agentSettingsModelUnverified: '读不到模型列表，无法确认所选模型可用，设置没有改动。请稍后再试',
    agentSettingsGroupMissing: '找不到智能路由 {group}，设置没有改动',
    toolFailed: 'GitHub 工具执行失败:{detail}',
    testFailedNotify: 'GitHub 连接测试失败:{detail}',
    testSucceededNotify: '连接成功:@{login}',
    prAskTitle: '要发 PR 吗？',
    prCommitOne: '1 个提交',
    prCommitMany: '{count} 个提交',
    prFileOne: '1 个文件',
    prFileMany: '{count} 个文件',
    prPublish: '发 PR',
    prPublishDraft: '发成草稿',
    prBusyPublish: '提交中…',
    prBusyDraft: '草稿提交中…',
    prBusyFollow: '开启中…',
    prBusyPause: '暂停中…',
    prBusyStop: '停止中…',
    prBusyReady: '转换中…',
    prBusyResume: '恢复中…',
    prBusyMerge: '合并中…',
    prPublishingTitle: '正在发 PR',
    prPublishingDraftTitle: '正在发草稿 PR',
    prPublishingMeta: '完成后会在这里显示 PR',
    prQueuedMeta: '已排队，当前回复结束后开始',
    prStateOpen: '已发布',
    prStateDraft: '草稿',
    prStateUnverified: '状态待同步',
    prRefresh: '刷新状态',
    prRateLimitPending: 'GitHub 接口已达上限，暂未同步最新状态，请稍后点击刷新',
    prRateLimitPendingEta: 'GitHub 接口已达上限，暂未同步最新状态（预计 {eta} 恢复），可稍后点击刷新',
    prGraphqlDegraded: 'GitHub GraphQL 接口限流，已改用基础接口显示卡片，部分检查与评审详情暂不可用',
    prGraphqlDegradedEta: 'GitHub GraphQL 接口限流（预计 {eta} 恢复），已改用基础接口显示卡片，部分检查与评审详情暂不可用',
    prNextUnverified: 'PR 卡片已以待同步状态展示（未丢失）。配额恢复后会自动或点击卡片「刷新状态」补全最新状态与跟进；不要绕过卡片重复创建定时任务。',
    prFollowPaused: '跟进已暂停',
    prStateFollowing: '跟进中',
    prStateMerged: '已合并',
    prStateClosed: '已关闭',
    prFollowEnded: '跟进已结束',
    prFollow: '自动跟进到合并',
    prFollowStarting: '正在开启跟进',
    prResumeFollow: '继续跟进',
    prFollowResuming: '正在恢复跟进',
    prPauseFollow: '暂停跟进',
    prFollowPausing: '正在暂停跟进',
    prMarkReady: '转为正式 PR',
    prMerge: '合并',
    prMergeConfirm: '确认合并',
    prMergeCancel: '取消',
    prMergePrompt: '将提交 {sha} 合并到 {base}？',
    prMergeMethod_merge: '创建合并提交',
    prMergeMethod_squash: '压缩合并',
    prMergeMethod_rebase: '变基合并',
    prMergeMethod_merge_queue: '加入合并队列',
    prMergeChanged: '未发送合并请求：提交、目标分支、账号或可合并状态已变化，或现在无法核实。',
    prMergeRejected: '平台拒绝了合并，本次未合并。请在原站查看状态。',
    prMergeUnknown: '无法确认上次合并结果，请核对状态。不会自动重试。',
    prMergeRecheck: '核对状态',
    prMarkingReady: '正在转为正式 PR',
    prCheckPermission: '请在 GitHub 插件中允许自动化运行前检查，再开启跟进。',
    prCheckAccess: '无法通过 GitHub 插件读取此 PR。请检查账号授权、仓库访问权限和网络后重试。',
    prScheduleFailed: '未能确认后台跟进状态（{detail}）',
    prLegacyHookRepair: '旧版前置检查未自动修改。请在自动化设置中改用新版启动器，保留原超时。',
    prFollowNeedsRepair: '跟进待修复',
    prFollowUnverified: '跟进待核实',
    prManualStopEntry: '查看调度',
    prScheduleCustomGuidance: "这条跟进使用自定义检查，卡片不管理。请在自动化设置中查看（ID：{id}）。",
    prScheduleHookUnverifiedGuidance: '无法确认这条调度仍使用插件生成的前置检查，未自动暂停。如需停用请在自动化设置处理（ID：{id}）。',
    prWakeRuleTruncated: "讨论较多，部分行内回复读不到；跟进会保留上次读到的位置。",
    prRepairSchedule: '调度 ID：{id}。选中复制下方完整命令：',
    prWakeRule: "唤醒规则：{rule}",
    prWakeRule_default: "默认",
    prWakeRule_author_replies: "作者回复或被 @",
    prWakeRule_final: "合并、关闭或被 @",
    prWakeRule_custom: "自定义",
    prWakeRuleFailed: "规则脚本未能完成检查，请在自动化设置中核对脚本。",
    prWakeRuleSelf: "GitHub 登录账号就是 PR 作者，不能选择「作者回复或被 @」。",
    prWakeRuleIdentity: "无法核实 GitHub 登录账号和 PR 作者，请完成登录后重试。",
    prWakeRuleManual: "这条跟进不是卡片创建的，或已在自动化中编辑。请到自动化设置中修改规则。",
    prScheduleHookUnknown: '无法确认这条调度仍使用插件生成的前置检查，请在自动化设置中查看或停止它。',
    prReadyFailed: '没能转为正式 PR：{detail}',
    prReadyUnknown: '不确定是否已转为正式 PR，请先到 GitHub 核对，不要重复点',
    prSaveFailed: '卡片状态没能保存，请稍后重试',
    prSettingsLater: '卡片设置暂时读不到，改名和跟进的待办留到下次调用 pr_card 时再给',
    prSettingsReadFailed: "无法读取 PR 跟进设置，请稍后重试；当前不能判断自动跟进是否开启。",
    prSettingsUnreadable: '卡片设置暂时读不到，没有发出。请稍后再点一次',
    prCardRecordsUnreadable: '暂时读不到 PR 卡片记录。请稍后在当前任务刷新本卡，不要新建自动跟进。',
    prFollowOtherTask: '关联这个 PR 的自动化（ID：{id}）属于别的任务。请到那个任务继续；如果不再需要，先在自动化设置中删除它，再回来刷新本卡。',
    prOwnershipUnknown: '无法确认 PR 卡片所属任务，请先回原任务刷新已有卡片，不要新建自动跟进。',
    prOtherTask: '已展示只读 PR 状态卡片。跳转入口已在卡片内，不要在回复中重复显示 task_url；不要改名、操作原卡片或在当前任务启动自动跟进。',
    prReadOnly: '其他任务正在跟进',
    prReadOnlyRemote: '{device} 上的任务正在跟进',
    prOtherStarting: '其他任务正在开启跟进',
    prOtherStopping: '其他任务正在停止跟进',
    prOpenTask: '打开跟进任务',
    prCardNotDelivered: '卡片没能显示到对话里，请用同一个 card_id 再调用一次 pr_card',
    prCardNotShown: '卡片没能显示（例如 IM 渠道），状态已保存；跟进申请、开启和停止的报告仍然有效',
    prThreadsTruncated: '评审线程太多，未能读完，无法确认未解决数量',
    prHandedOffSaveFailed: '已交给 Agent，但卡片状态没能保存。请先看对话，不要重复点',
    prStop: '停止',
    prStopping: '正在停止跟进',
    prSettings: 'PR 设置',
    prSettingsUnknown: '设置状态未知，无法确认重推授权已关闭。请刷新后核对。',
    prRefreshSettings: '刷新 PR 设置',
    prCopyLink: '复制链接',
    prHideSettings: '收起 PR 设置',
    prAutoRename: '发完自动改名',
    prAutoRenameHint: '任务标题改成 #编号 简短主题',
    prAutoFollow: '发完自动跟进',
    prAutoFollowHint: '后台修 CI 和 review 意见，需要你时再通知',
    prCiRetry: 'CI 无重跑权限时重推重试',
    prCiRetryScope: '本机所有仓库 / PR 共用',
    prCiRetryHint: '仅确认临时故障且重跑被权限拒绝时，可改写独占分支的提交 SHA 并受限重推',
    prAutoArchive: '合并后自动归档',
    prAutoArchiveHint: '你看过已合并的卡片、离开这个任务后归档；有未提交的改动时保留',
    prAutoMergeActive: '已设全绿自动合并',
    prAutoMergeRepoActive: '本仓库已开启全绿自动合并',
    prAutoMergeGlobalActive: '全局已开启全绿自动合并',
    prReadySilentActive: '已设可合并时静默等待',
    prReadySilentRepoActive: '本仓库已设可合并时静默等待',
    prReadySilentGlobalActive: '全局已设可合并时静默等待',
    prReadyActionTitle: '可合并时',
    prReadyActionMerge: '合并',
    prReadyActionNotify: '通知',
    prReadyActionSilent: '静默',
    prReadyActionMergeHint: 'CI、评审与分支规则全部通过后自动合并',
    prReadyActionNotifyHint: 'CI、评审与分支规则全部通过后发通知提醒合并',
    prReadyActionSilentHint: 'CI、评审与分支规则全部通过后静默等待，不发合并提醒',
    prAutoMergeDraftHint: '草稿 PR 不可自动合并，转为正式后可用',
    prAutoMergeIneligibleHint: '当前账号无合并权限或受分支规则限制',
    prAutoMergeGlobalConfirmText: '设为「合并」后，所有仓库中已启用后台跟进的 PR 均会在可合并时自动合并。',
    prAutoMergeGlobalConfirmBtn: '确认开启',
    prAutoMergeGlobalCancelBtn: '取消',
    prScopeLabel: '生效范围',
    prScopePr: '本 PR',
    prScopePublish: '本次发布',
    prScopeRepo: '本仓库',
    prScopeGlobal: '所有任务',
    prScopeHintPr: '仅对 #{number} 生效，优先于 {repo}',
    prScopeHintPublish: '仅对本次发布生效，优先于 {repo}',
    prScopeHintRepo: '对 {repo} 生效，优先于所有任务',
    prScopeHintGlobal: '对所有未单独设置的仓库与 PR 生效',
    prResetAll: '恢复继承 ({count})',
    prResetField: '恢复「{name}」继承',
    prResetModelTask: '恢复跟随当前任务',
    prFollowModeTitle: '跟进位置',
    prFollowModeHint: '在独立任务中隔离运行，不打断当前对话',
    prFollowModeCurrent: '当前任务',
    prFollowModeIndependent: '独立任务',
    prFollowModelShort: '跟进模型',
    prFollowModelTaskShort: '使用任务当前模型',
    prAutoMergeFailed: '未能保存自动合并策略，请稍后再试',
    prAutoMergeActorUnknown: '无法确认当前 GitHub 账号或合并权限，未开启自动合并',
    prAutoMergeReconfirm: 'GitHub 账号已变化或无法确认一致，未开启自动合并；普通跟进不受影响，请用当前账号重新确认',
    prAutoMergeNeedsFollow: '请先开启并确认 PR 后台跟进，再开启全绿自动合并',
    prTodoDecoupleFollow: '为 {url} 新建独立跟进任务（避免与当前任务串行阻塞）：用 cindy_helper 的 send_to_session（use_worktree: true，标题「{title}」）交接给独立任务建立并核实后台跟进（按 pr 技能第 4 节），完成后再刷新当前任务卡片使其显示只读状态与跳转入口',
    prFollowPrompt: '使用 PR 技能跟进 {url}（后台轮次）。先阅读 {dir}/SKILL.md 并按第 5 节执行。PR 卡片：{cardId}。遵守本任务中的用户指示，并保持使用本任务与用户的语言回复和通知，不要因技能文档或检查器输出为英文而切换成英文。',
    prPublishedFollowPrompt: '使用 PR 技能跟进 {url}（后台轮次）。先阅读 {dir}/SKILL.md 并按第 5 节执行。PR 卡片：{cardId}。本任务发布了该 PR，已有对该 PR 分支常规修复与推送、基于事实回复评审意见以及标记已处理或已过时评审线程为已解决的授权（不含强推与合并）。遵守本任务中的用户指示，并保持使用本任务与用户的语言回复和通知，不要因技能文档或检查器输出为英文而切换成英文。',
    prDedicatedFollowPrompt: '使用 PR 技能跟进 {url}（后台轮次）。先阅读 {dir}/SKILL.md 并按第 5 节执行。首次运行时用 pr_card 接管本 PR 卡片。遵守本任务中的用户指示，并保持使用本任务与用户的语言回复和通知，不要因技能文档或检查器输出为英文而切换成英文。',
    prDedicatedPublishedFollowPrompt: '使用 PR 技能跟进 {url}（后台轮次）。先阅读 {dir}/SKILL.md 并按第 5 节执行。首次运行时用 pr_card 接管本 PR 卡片。本任务由原发布任务解耦而来，已继承对该 PR 分支常规修复与推送、基于事实回复评审意见以及标记已处理或已过时评审线程为已解决的授权（不含强推与合并）。遵守本任务中的用户指示，并保持使用本任务与用户的语言回复和通知，不要因技能文档或检查器输出为英文而切换成英文。',
    // Persisted schedules use these exact pre-upgrade strings.
    prLegacyPublishedFollowPrompt: '使用 PR 技能跟进 {url}（后台轮次）。先阅读 {dir}/SKILL.md 并按第 5 节执行。PR 卡片：{cardId}。本任务发布了该 PR，已有对该 PR 分支常规修复与推送的授权（不含强推与合并）。遵守本任务中的用户指示，并保持使用本任务与用户的语言回复和通知，不要因技能文档或检查器输出为英文而切换成英文。',
    prLegacyDedicatedPublishedFollowPrompt: '使用 PR 技能跟进 {url}（后台轮次）。先阅读 {dir}/SKILL.md 并按第 5 节执行。首次运行时用 pr_card 接管本 PR 卡片。本任务由原发布任务解耦而来，已继承对该 PR 分支常规修复与推送的授权（不含强推与合并）。遵守本任务中的用户指示，并保持使用本任务与用户的语言回复和通知，不要因技能文档或检查器输出为英文而切换成英文。',
    prArchiveTask: '归档任务',
    prTurnOn: '开启「{name}」',
    prFollowModelTask: '跟随当前任务',
    prChoiceCurrent: '{name}（当前）',
    prFollowModelChangeTo: '更换模型（当前：{name}）',
    prEffortMinimal: '最低',
    prEffortLow: '低',
    prEffortMedium: '中',
    prEffortHigh: '高',
    prEffortXhigh: '超高',
    prEffortMax: '最高',
    prFastMode: '快速',
    prUltrafastMode: '超快',
    prFollowModelFailed: '没能打开模型选择：{detail}',
    prFollowModelFallback: '当前宿主不支持为绑定任务指定该插件引擎，本次跟进已沿用当前任务模型',
    prTurnOff: '关闭「{name}」',
    prCiPassed: 'CI 通过',
    prCiFailed: 'CI 未通过',
    prCiRunning: 'CI 运行中',
    prThreadsOpen: '{count} 条意见待处理',
    prThreadsNone: '没有待处理意见',
    prMergeReady: '可以合并',
    prMergeConflict: '有冲突',
    prMergeBehind: '需要同步 {base}',
    prMergeApproval: '等待审批',
    prMergeChanges: '需要修改',
    prMergeWaiting: '等待合并',
    prMergeQueued: '已在合并队列中',
    prHandoffFailed: '没能交给 Agent，请直接在对话里告诉它',
    prHandoffUnknown: '不确定是否已交给 Agent，请先看对话，不要重复点',
    prSettingFailed: '设置保存结果未确认，请先核对当前状态，不要重复操作',
    prNeedRepo: '需要 repo(owner/repo 形式)',
    prNeedHead: '询问卡片需要 head(改动所在的分支)',
    prBadPr: 'pr 需要是 GitHub PR 链接或编号',
    prBadCardId: 'card_id 无效',
    prBadWorkingDir: 'working_dir 需要是本机目录的绝对路径',
    prCardNotFound: '找不到 card_id 对应的卡片，已新建一张',
    prCardExpired: '这张 PR 卡片的本地状态已过期，请让 Agent 刷新卡片，或直接在 GitHub 操作',
    prCardReadFailed: '暂时读不到这张 PR 卡片的状态，请稍后再试',
    prMovedBelow: '最新状态在下方',
    prFetchFailed: '读取 PR 信息失败({detail})，卡片按已知信息显示',
    prNextAsk: '卡片已显示。等用户点击或在对话里明确说要发，不要再用文字重复询问；点击会以本插件代发的消息送达。创建 PR 后用 card_id 和 pr 再调用 pr_card，renamed / following 只填已经完成的动作。',
    prNextApply: '卡片设置要求发完后做 todo 里的事。做完还没做的，再用 card_id 调用 pr_card，带上 renamed / following。',
    prNextUpdated: '卡片已更新。',
    prNextClaimed: '已为本任务认领跟进，但后台跟进还没有开启（auto_follow 只是偏好）。现在按 pr 技能创建定时任务，确认运行后用 card_id 和 following=true 回报；决定不跟进时用 following=false 释放认领。回报或释放之前，认领一直保留，卡片显示正在开启跟进。',
    prNextFollowMissing: '没有找到调度。按 follow_workflow 读取随包 pr 技能的 references/follow-up-setup.md。若未认领，先认领；去重后用 follow_schedule_setup 的 preRunHook 和 prTrigger 建原跟进。不要自写检查脚本或改触发条件（change 必须是 any）。schedule_get 回读核对后，再用 card_id 和 following=true 报告。',
    prNextFollowTrigger: '找到了日程，但触发条件不对。先把它改成当前 PR 的链接、change=any，并使用下方随包检查命令；或删掉它后按下方标准配置重建。不要自写检查脚本，也不要重复建日程。schedule_get 回读核对后，再用 card_id 和 following=true 报告。',
    prClaimExpired: '认领后 {minutes} 分钟内没有开启跟进，已恢复为未跟进',
    prTodoRename: '根据「{title}」提炼简短主题，用 cindy_helper 的 set_current_session_title 把当前任务改名为「#编号 简短主题」；保留编号和核心含义，去掉 PR、跟进等流程前缀及冗余描述，不照搬完整 PR 标题',
    prTodoRenameTagGuard: '；改名前先用 cindy_helper 的 get_task_tags 检查当前任务，如果已被用户打过标签则跳过改名',
    prTodoFollow: '按 pr 技能开始后台跟进 {url}',
    prFollowWorkflowRead: 'entry 和 checker 是插件包内相对路径。从当前会话可用 Skills 中找到同一 namespace 的 cindy-github 插件 pr 技能，按列出的实际文件路径读取 SKILL.md；checker 位于该技能目录的 scripts/pr-heartbeat-gate.mjs。',
    prFollowWorkflowFallback: '若 ghost_manual 仅返回未声明手册，仍按上述入口读取随包技能和跟进检查器。不要在业务仓库搜索，不要另写、复制或内联实现跟进脚本。若技能入口不可用，报告具体缺口；本回执只提供读取入口，不代表已获跟进或合并授权。',
    prClickPublish: '用户在 PR 卡片上点了「发 PR」。按 pr 技能现在提交、推送并创建这个 PR；创建后按事件里的 settings 处理改名和跟进，再用 card_id 调用 pr_card 更新卡片。',
    prClickPublishDraft: '用户在 PR 卡片上点了「发成草稿」。按 pr 技能现在提交、推送并创建 draft PR；创建后按事件里的 settings 处理改名，再用 card_id 调用 pr_card 更新卡片。',
    prClickFollow: '用户在 PR 卡片上点了「自动跟进到合并」。按 pr 技能开始后台跟进 {url}（第 4 节），核实归属和调度后用 card_id 调用 pr_card，following=true。已有失败也必须接手：按第 4 节安排首次检查，由归属任务处理并汇报实际结果或具体阻塞，不要只创建调度等待 GitHub 新事件。',
    prReadyFollow: '用户在 PR 卡片上把草稿转成了正式 PR，卡片设置是发完自动跟进。按 pr 技能开始后台跟进 {url}（第 4 节），核实归属和调度后用 card_id 调用 pr_card，following=true。已有失败也必须接手：按第 4 节安排首次检查，由归属任务处理并汇报实际结果或具体阻塞，不要只创建调度等待 GitHub 新事件。',
    prClickOpenTask: "用户点击了旧版卡片的任务入口。请仅在当前回复中显示一个 Markdown 链接：[打开跟进任务]({url})。这是导航请求，不要启动、停止或转移跟进，不要改名、修改卡片或创建定时任务。",
    prClickResume: '用户在 PR 卡片上点了「继续跟进」。核实调度 ID {id} 仍是当前任务中 {url} 的插件跟进调度（核对完整检查命令）且为 paused，再恢复并确认运行后用 card_id 调用 pr_card，following=true。无法核实时不要改动。',
    prClickPause: '用户在 PR 卡片上点了「暂停跟进」。用 schedule_list 找到 {url} 在当前任务中唯一的插件跟进调度，再用 schedule_get 核对目标任务和完整插件检查命令。只调用 schedule_pause，不要删除或重建。再次用 schedule_get 确认同一调度为 paused 后，用 card_id 和 paused_schedule_id 调用 pr_card，不传 following。无法核实时不要改动调度或报告成功。',
  },
  en: {
    actionsInvalid: "Invalid Actions target or release evidence",
    actionsUnavailable: "Could not read the current data. Refresh to retry.",
    actionsScheduleUnavailable: "Could not verify the status notification schedule. Check Automations and try again.",
    actionsScheduleUnverified: "Could not verify the status notification schedule “{task}”; notifications were not enabled.",
    actionsSameTask: "Notifications are already enabled on another card in this conversation",
    actionsOtherTask: "A read-only Actions card is shown. The task link is on the card; do not repeat task_url, enable notifications here, or operate the original card.",
    actionsSameTaskNext: "Another card in this conversation already has notifications enabled. Do not enable a second subscription or operate the original card.",
    actionsFollowApprovalNotice: "With default permissions, a background run may ask you to approve the GitHub plugin’s Actions check in this conversation. Pending notices are kept while approval is outstanding.",
    actionsStateNotifying: "Notifications on",
    actionsNotifyUnverified: "Notification status unverified",
    actionsOtherTaskOwner: "Notifications enabled in another task",
    actionsNotifyPaused: "Notifications paused",
    actionsSettings: "Actions settings",
    actionsHideSettings: "Hide settings",
    actionsSettingsUnknown: "Could not read Actions settings; current state is unknown. Refresh to check.",
    actionsRefreshSettings: "Refresh Actions settings",
    actionsSettingsReadFailed: "Could not read Actions settings. Try again later; card and auto-notify state are unknown.",
    actionsScopeHintRepo: "Overrides Actions card and notification defaults for {repo} only",
    actionsScopeHintGlobal: "Default Actions card and notification settings across all repos and tasks",
    actionsCardEnabledTitle: "Show Actions progress cards",
    actionsCardEnabledHint: "When off, skip cards and auto-notifications for new runs and reply in plain text",
    actionsAutoNotifyTitle: "Auto-notify on releases & deployments",
    actionsAutoNotifyHint: "Automatically subscribe to read-only status notifications after triggering a release or deploy",
    actionsNotifyRuleTitle: "Notify when",
    actionsNotifyRuleHint: "Choose which run events trigger background notifications",
    actionsNotifyRuleExceptions: "Errors & result",
    actionsNotifyRuleFinal: "Final result only",
    actionsNotifyModelShort: "Notification model",
    actionsNotifyModelTaskShort: "Uses this task’s model",
    actionsViewList: "List",
    actionsViewDag: "Graph",
    actionsCardDisabledNext: "Actions progress cards are turned off in user settings; no card was shown and notifications were not started. Reply concisely in plain text with the run link, and do not call actions_card again.",
    actionsAttempt: "Attempt {attempt}",
    actionsStepProgress: "{finished}/{total} steps finished",
    actionsStepUnknown: "Step total unavailable",
    actionsStepsHidden: "{count} more steps not shown",
    actionsJobsHidden: "{count} more jobs not shown",
    actionsFailedStep: "Failed step: {step}",
    actionsObservedProgress: "{finished} of {total} jobs finished",
    actionsProgressMayGrow: "The total may increase while the run is in progress.",
    actionsRuleDecision: "Last rule decision: {result}",
    actionsRuleIdle: "No new changes to report",
    actionsRuleFiltered: "The rule excluded these events",
    actionsRuleAllowed: "Found events to report",
    actionsRuleAwaitingReceipt: "Waiting for delivery confirmation",
    actionsRuleDeliveryUncertain: "Delivery could not be confirmed",
    actionsRuleRetryDeferred: "Waiting to retry",
    actionsRuleRateLimited: "Checking paused due to GitHub rate limits",
    actionsRuleScriptFailed: "The rule script could not complete the check",
    actionsRuleCheckFailed: "Could not complete the check",
    actionsRunResult: "Run result: {state}",
    actionsJobProgress: "{finished}/{total} jobs finished",
    actionsGraphMinutes: "{minutes}m {seconds}s",
    actionsGraphSeconds: "{seconds}s",
    actionsCurrentCount: "Currently {count} jobs",
    actionsCountUnknown: "Job total unavailable",
    actionsRunStart: "Started",
    actionsRunUpdate: "Last updated",
    actionsGraphJobs: "{count} jobs",
    actionsGraphWaitingFor: "Waiting for {jobs}",
    actionsMatrixPending: "Matrix size pending",
    actionsGraphNotStarted: "Not started",
    actionsExpanded: "Expanded",
    actionsGraphPrev: "Previous",
    actionsGraphNext: "Next",
    actionsOriginalTitle: "Original run title",
    actionsFollowPrompt: "Check run progress",
    actionsFollowReport: "Report pending_notices briefly in the original conversation and include each returned marker. Skip markers already posted by the assistant in this conversation. Do not change the run or deploy. Stay silent when there are no pending notices.",
    actionsAllJobs: "All jobs",
    actionsApproval: "Waiting for environment approval",
    actionsPartial: "Only the available jobs are shown",
    actionsFailedJobs: "Failed jobs: {jobs}",
    actionsMore: "Details",
    actionsLastChecked: "Last checked",
    actionsPending: "Found; waiting for a delivery receipt",
    actionsAck: "Confirm receipt",
    actionsFollow: "Enable notifications",
    actionsStop: "Turn off notifications",
    actionsViewLog: "View failed log",
    actionsApproveOnGitHub: "Review on GitHub",
    actionsState_queued: "Queued",
    actionsState_requested: "Requested",
    actionsState_waiting: "Waiting",
    actionsState_pending: "Pending",
    actionsState_in_progress: "In progress",
    actionsState_completed: "Completed",
    actionsState_success: "Passed",
    actionsState_failure: "Failed",
    actionsState_timed_out: "Timed out",
    actionsState_cancelled: "Cancelled",
    actionsState_skipped: "Skipped",
    actionsState_neutral: "Neutral",
    actionsState_action_required: "Action required",
    actionsState_stale: "Stale",
    actionsState_startup_failure: "Failed to start",
    actionsState_blocked: "Blocked",
    actionsState_unknown: "Unknown",
    actionsCancelledJob: "Job cancelled: {job}",
    actionsCheckpointFailed: "Could not save the local notification record. Notifications were not enabled.",
    actionsGhAuth: "The background check could not read this run. Check gh sign-in and repository access on the scheduling computer; the plugin fallback token is not used.",
    actionsDeliveryRetry: "This round did not send; waiting to retry",
    actionsDeliveryUncertain: "Delivery could not be confirmed; automatic retries have stopped for these notices.",
    status401: 'GitHub authorization is missing or expired. Open Plugins > GitHub details to reconnect your account, or replace the fallback token.',
    status403RateLimit: 'GitHub API rate limit hit (HTTP 403 rate limit). Try again later.',
    status403SamlSso: 'Organization {org} enforces SAML SSO (HTTP 403 SAML_SSO_REQUIRED), and the current GitHub token is not authorized for this organization. Authorization URL: {url}. Call connect_account({kind:"plugin", id:"cindy-github", reauthorize:true, organization:"{org}"}) to refresh authorization (or run `gh auth refresh -h github.com`) and click Authorize next to {org} on the GitHub page. Do not just visit the bare /orgs/{org}/sso page or the Authorized OAuth Apps list (the app checkmark there does not authorize this token for SAML SSO).',
    status403SamlSsoNoUrl: 'Organization {org} enforces SAML SSO (HTTP 403 SAML_SSO_REQUIRED), and the current GitHub token is not authorized for this organization. Call connect_account({kind:"plugin", id:"cindy-github", reauthorize:true, organization:"{org}"}) to refresh authorization (or run `gh auth refresh -h github.com`) and click Authorize next to {org} on the GitHub page. Do not just visit the bare /orgs/{org}/sso page or the Authorized OAuth Apps list.',
    status403SamlSsoGeneric: 'The target organization enforces SAML SSO (HTTP 403 SAML_SSO_REQUIRED), and the current GitHub token is not authorized for it. Call connect_account({kind:"plugin", id:"cindy-github", reauthorize:true}) to refresh authorization (or run `gh auth refresh -h github.com`) and click Authorize next to that organization on the GitHub page.',
    samlPartialResults: 'GitHub hid some private resources due to SAML SSO enforcement (X-GitHub-SSO partial-results: {orgs}). If an expected private repository is missing, call connect_account({kind:"plugin", id:"cindy-github", reauthorize:true}) to refresh organization authorization.',
    status403: 'No permission for this operation (HTTP 403). Check repository access and authorization scopes; other features of the account may still work: {detail}',
    status404: 'Not found or no access (HTTP 404)',
    status422: 'GitHub rejected the request parameters (HTTP 422): {detail}',
    status429: 'GitHub API rate limit hit (HTTP 429). Try again later.',
    statusOther: 'GitHub API returned HTTP {status}: {detail}',
    graphqlError: 'GitHub GraphQL error: {detail}',
    graphqlNoData: 'GitHub GraphQL response has no data',
    spillSaved: 'Full result written to this path relative to the session work directory; read it with a file tool or hand it to a script',
    spillFailedWithReason: 'Writing to disk failed ({reason})',
    spillFailed: 'Writing to disk failed',
    truncated: 'Response too large and truncated. Paginate with per_page / page, use a narrower operation (such as a single-item get), or pass out_file explicitly to save the full JSON',
    truncatedAfterNote: '{note}; response too large and truncated. Paginate with per_page / page, or use a narrower operation (such as a single-item get)',
    repoRequired: 'Repo-level operations require explicit owner and repo (when working in a git repository, the main agent can derive them from `git remote get-url origin` and pass them in)',
    saveDirRequired: 'Download needs a destination directory: the main agent must pass the absolute path of the target directory in the top-level save_dir parameter of ghost_call',
    downloadedTo: 'Saved to {path}',
    required: 'Required: {fields}',
    requiredTreeEntries: 'Required: tree (array of entries)',
    requiredThreadId: 'Required: thread_id (see list_pull_request_review_threads)',
    requiredRefExample: 'Required: ref (e.g. heads/main)',
    requiredNamesNonEmpty: 'Required: names (at least one)',
    requiredNamesArray: 'Required: names (array, may be empty)',
    requiredLine: 'Required for LINE-level comments: line',
    noDefaultBranch: 'Could not get the repo default branch',
    noStartSha: 'Could not get the sha of the starting branch',
    noHeadSha: 'Could not get the branch head sha',
    noBaseTree: 'Could not get the base tree of the head commit; refusing to continue (to avoid an orphan tree that drops every other file)',
    filesEntryFields: 'Each files entry requires path / content',
    filesEncoding: 'files[].encoding accepts only utf-8 / base64, got: {value}',
    overviewHint: 'Pass category to see the operations in it; run one with call_tool({name, args}). Repo-level operations require explicit owner/repo.',
    categoryHint: 'Run with call_tool({name, args}); parameter notation: * = required, pp = per_page/page.',
    unknownCategory: 'Unknown category: {category} (available: {available})',
    requiredName: 'Required: name (see list_tools)',
    briefScope: 'Specify 1 to 10 owner/repo names, optional YYYY-MM-DD and explicit owner/repo#number references in scope. This read-only brief does not support out_file.',
    briefUnavailable: 'Contribution brief unavailable. Outstanding work could not be verified.',
    unknownOperation: 'Unknown operation: {name}. Use list_tools to browse the catalog (categories: {categories})',
    withOperationParams: '{error}\nParameters for this operation: {params}',
    unknownTool: 'Unknown tool: {tool}',
    agentSettingsChanged: 'The settings just changed. Read them again before updating.',
    agentSettingsNeedsUser: '{setting}: turning on auto-merge or rewriting commits to retry CI needs your own confirmation in the GitHub plugin settings. Nothing was changed.',
    agentSettingsModelMissing: '{model} ({provider}) is not offered at the selected location. Nothing was changed. Choose one of the available models.',
    agentSettingsModelUnverified: 'Could not read the model list to confirm the selected model. Nothing was changed. Try again later.',
    agentSettingsGroupMissing: 'Smart route {group} was not found. Nothing was changed.',
    toolFailed: 'GitHub tool failed: {detail}',
    testFailedNotify: 'GitHub connection test failed: {detail}',
    testSucceededNotify: 'Connected: @{login}',
    prAskTitle: 'Open a pull request?',
    prCommitOne: '1 commit',
    prCommitMany: '{count} commits',
    prFileOne: '1 file',
    prFileMany: '{count} files',
    prPublish: 'Open PR',
    prPublishDraft: 'Open as draft',
    prBusyPublish: 'Opening…',
    prBusyDraft: 'Opening draft…',
    prBusyFollow: 'Starting…',
    prBusyPause: 'Pausing…',
    prBusyStop: 'Stopping…',
    prBusyReady: 'Marking ready…',
    prBusyResume: 'Resuming…',
    prBusyMerge: 'Merging…',
    prPublishingTitle: 'Opening the pull request',
    prPublishingDraftTitle: 'Opening a draft pull request',
    prPublishingMeta: 'The pull request will appear here when it is ready.',
    prQueuedMeta: 'Queued. It starts after the current reply.',
    prStateOpen: 'Open',
    prStateDraft: 'Draft',
    prStateUnverified: 'Status pending',
    prRefresh: 'Refresh status',
    prRateLimitPending: 'GitHub API rate limit reached; status not synced yet. Refresh later.',
    prRateLimitPendingEta: 'GitHub API rate limit reached; status not synced yet (resets around {eta}). Refresh later.',
    prGraphqlDegraded: 'GitHub GraphQL rate limit reached; showing basic PR details via REST until it resets.',
    prGraphqlDegradedEta: 'GitHub GraphQL rate limit reached (resets around {eta}); showing basic PR details via REST.',
    prNextUnverified: 'The PR card is shown in a pending-sync state so it is not lost. Once quota resets it will refresh automatically or when the user clicks "Refresh status"; do not bypass the card to create duplicate schedules.',
    prFollowPaused: 'Follow-up paused',
    prStateFollowing: 'Following',
    prStateMerged: 'Merged',
    prStateClosed: 'Closed',
    prFollowEnded: 'Following ended',
    prFollow: 'Auto-follow until merged',
    prFollowStarting: 'Starting to follow',
    prResumeFollow: 'Resume follow-up',
    prFollowResuming: 'Resuming follow-up',
    prPauseFollow: 'Pause follow-up',
    prFollowPausing: 'Pausing follow-up',
    prMarkReady: 'Mark ready for review',
    prMerge: 'Merge',
    prMergeConfirm: 'Confirm merge',
    prMergeCancel: 'Cancel',
    prMergePrompt: 'Merge commit {sha} into {base}?',
    prMergeMethod_merge: 'Create a merge commit',
    prMergeMethod_squash: 'Squash and merge',
    prMergeMethod_rebase: 'Rebase and merge',
    prMergeMethod_merge_queue: 'Add to merge queue',
    prMergeChanged: 'Merge not sent: the commit, target branch, account or eligibility changed or could not be verified.',
    prMergeRejected: 'The platform rejected the merge. Check the status on the original site.',
    prMergeUnknown: 'Could not confirm the merge result. Check the status. No automatic retry.',
    prMergeRecheck: 'Check status',
    prMarkingReady: 'Marking ready for review',
    prCheckPermission: 'Allow automation pre-run checks for the GitHub plugin before following.',
    prCheckAccess: 'Could not read this PR through the GitHub plugin. Check account access, repository permissions and connectivity.',
    prScheduleFailed: 'Could not verify background follow-up ({detail})',
    prLegacyHookRepair: 'The old pre-run hook was left unchanged. Switch to the new launcher in Automation settings, keeping the timeout.',
    prFollowNeedsRepair: 'Follow-up needs repair',
    prFollowUnverified: 'Follow-up unverified',
    prManualStopEntry: 'View schedule',
    prScheduleCustomGuidance: "This follow-up uses a custom check. The card does not manage it. View it in Automation settings (ID: {id}).",
    prScheduleHookUnverifiedGuidance: 'Cannot confirm this schedule still uses the plugin-generated pre-run hook, so it was left untouched. Review or stop it in Automation settings (ID: {id}).',
    prWakeRuleTruncated: "Some inline replies could not be read because there are too many review threads. The last confirmed position is preserved.",
    prRepairSchedule: 'Schedule ID: {id}. Select and copy the full command below:',
    prWakeRule: "Wake rule: {rule}",
    prWakeRule_default: "Default",
    prWakeRule_author_replies: "Author replies or @mentions",
    prWakeRule_final: "Merge, close or @mentions",
    prWakeRule_custom: "Custom",
    prWakeRuleFailed: "The rule script could not complete the check. Review it in Automation settings.",
    prWakeRuleSelf: "The GitHub account is the PR author and cannot use the author-replies rule.",
    prWakeRuleIdentity: "Could not verify the GitHub account and PR author. Sign in and try again.",
    prWakeRuleManual: "This follow-up was not created by the card or was edited in Automation. Change its rule in Automation settings.",
    prScheduleHookUnknown: 'Cannot confirm this schedule still uses the plugin-generated pre-run hook. View or stop it in Automation settings.',
    prReadyFailed: 'Could not mark it ready for review: {detail}',
    prReadyUnknown: 'Not sure the PR was marked ready. Check it on GitHub before clicking again.',
    prSaveFailed: 'Could not save the card state. Try again in a moment.',
    prSettingsLater: 'The card settings could not be read, so the rename and follow to-do list will come with the next pr_card call.',
    prSettingsReadFailed: "Could not read PR follow-up settings. Try again later; whether auto-follow is enabled is currently unknown.",
    prSettingsUnreadable: 'The card settings could not be read, so nothing was sent. Try again in a moment.',
    prCardRecordsUnreadable: 'PR card records cannot be read right now. Refresh this card in this task later. Do not create another follow-up.',
    prFollowOtherTask: 'Automation {id} for this PR belongs to another task. Continue there, or delete it in Automation settings and refresh this card.',
    prOwnershipUnknown: 'Cannot verify the PR card task. Refresh the existing card in its original task before starting any follow-up.',
    prOtherTask: 'A read-only PR status card is shown. The card contains the task link; do not repeat task_url in your reply; do not rename, operate the original card, or start following here.',
    prReadOnly: 'Following in another task',
    prReadOnlyRemote: 'Following in a task on {device}',
    prOtherStarting: 'Starting follow-up in another task',
    prOtherStopping: 'Stopping follow-up in another task',
    prOpenTask: 'Open follow-up task',
    prCardNotDelivered: 'The card could not be shown in the conversation. Call pr_card again with the same card_id.',
    prCardNotShown: 'The card could not be shown (for example in an IM channel); the state is saved, so follow claims and start/stop reports still count.',
    prThreadsTruncated: 'Too many review threads to read them all, so the unresolved count is unknown',
    prHandedOffSaveFailed: 'Handed to the agent, but the card state could not be saved. Check the conversation and do not click again.',
    prStop: 'Stop',
    prStopping: 'Stopping',
    prSettings: 'PR settings',
    prSettingsUnknown: 'Settings are unknown; repush permission is not confirmed off. Refresh to check.',
    prRefreshSettings: 'Refresh PR settings',
    prCopyLink: 'Copy link',
    prHideSettings: 'Hide PR settings',
    prAutoRename: 'Rename after opening',
    prAutoRenameHint: 'Retitle the task as #number short topic',
    prAutoFollow: 'Follow after opening',
    prAutoFollowHint: 'Fix CI and review feedback in the background and notify you only when needed',
    prCiRetry: 'Repush CI when rerun permission is denied',
    prCiRetryScope: 'Shared by all repos / PRs on this computer',
    prCiRetryHint: 'Only for confirmed transient failures and permission-denied reruns: rewrite the commit SHA on an exclusive branch and repush with safeguards',
    prAutoArchive: 'Archive after merge',
    prAutoArchiveHint: 'Archive the task after you have seen it merged and moved on; kept while anything is uncommitted',
    prAutoMergeActive: 'Auto-merge when green is on',
    prAutoMergeRepoActive: 'Repo auto-merge when green is on',
    prAutoMergeGlobalActive: 'Global auto-merge when green is on',
    prReadySilentActive: 'Silent when mergeable is on',
    prReadySilentRepoActive: 'Repo silent when mergeable is on',
    prReadySilentGlobalActive: 'Global silent when mergeable is on',
    prReadyActionTitle: 'When mergeable',
    prReadyActionMerge: 'Merge',
    prReadyActionNotify: 'Notify',
    prReadyActionSilent: 'Silent',
    prReadyActionMergeHint: 'Merge automatically once CI, reviews and rules pass',
    prReadyActionNotifyHint: 'Notify you to merge once CI, reviews and rules pass',
    prReadyActionSilentHint: 'Stay silent once ready to merge; still fixes issues and alerts if stuck',
    prAutoMergeDraftHint: 'Unavailable for draft PRs; mark ready first',
    prAutoMergeIneligibleHint: 'Blocked by repo permissions or branch rules',
    prAutoMergeGlobalConfirmText: 'When set to Merge, any followed PR in any repo will auto-merge once all checks, reviews and rules pass.',
    prAutoMergeGlobalConfirmBtn: 'Confirm',
    prAutoMergeGlobalCancelBtn: 'Cancel',
    prScopeLabel: 'Scope',
    prScopePr: 'This PR',
    prScopePublish: 'This publish',
    prScopeRepo: 'This repo',
    prScopeGlobal: 'All tasks',
    prScopeHintPr: 'Applies only to #{number}; overrides {repo}',
    prScopeHintPublish: 'Applies only to this publish; overrides {repo}',
    prScopeHintRepo: 'Applies to {repo}; overrides all tasks',
    prScopeHintGlobal: 'Default for all repos and PRs without overrides',
    prResetAll: 'Reset ({count})',
    prResetField: 'Reset "{name}" to inherited',
    prResetModelTask: 'Reset to task model',
    prFollowModeTitle: 'Follow in',
    prFollowModeHint: 'Use an isolated task so this chat stays unblocked',
    prFollowModeCurrent: 'This task',
    prFollowModeIndependent: 'Separate task',
    prFollowModelShort: 'Follow model',
    prFollowModelTaskShort: "Uses this task's current model",
    prAutoMergeFailed: 'Could not save the auto-merge policy. Try again later.',
    prAutoMergeActorUnknown: 'Could not verify your GitHub account or merge eligibility; auto-merge was not enabled.',
    prAutoMergeReconfirm: 'GitHub account changed or could not be verified to match; auto-merge was not enabled (normal follow-up remains active). Re-confirm with the current account.',
    prAutoMergeNeedsFollow: 'Start and verify PR background follow-up before enabling auto-merge.',
    prTodoDecoupleFollow: 'Hand off follow-up for {url} to a dedicated PR task (to avoid serial queue blocking): call cindy_helper send_to_session (use_worktree: true, title "{title}") to set up and verify background follow-up per section 4 of the pr Skill, then refresh this source card so it displays the read-only status and task link',
    prFollowPrompt: 'Follow {url} with the PR Skill (background round). Read {dir}/SKILL.md and follow section 5. PR card: {cardId}. Respect the user’s instructions in this task and keep replies and notifications in this task’s language.',
    prPublishedFollowPrompt: 'Follow {url} with the PR Skill (background round). Read {dir}/SKILL.md and follow section 5. PR card: {cardId}. This task published this PR and holds authorization for ordinary (non-force-push) fix commits and pushes to this PR’s branch, factual review replies, and resolving handled or outdated review threads on this PR (not force-push or merge). Respect the user’s instructions in this task and keep replies and notifications in this task’s language.',
    prDedicatedFollowPrompt: 'Follow {url} with the PR Skill (background round). Read {dir}/SKILL.md and follow section 5. On the first round, call pr_card to adopt this PR card in this task. Respect the user’s instructions in this task and keep replies and notifications in this task’s language.',
    prDedicatedPublishedFollowPrompt: 'Follow {url} with the PR Skill (background round). Read {dir}/SKILL.md and follow section 5. On the first round, call pr_card to adopt this PR card in this task. This task was decoupled from the publishing task and inherits authorization for ordinary (non-force-push) fix commits and pushes to this PR’s branch, factual review replies, and resolving handled or outdated review threads on this PR (not force-push or merge). Respect the user’s instructions in this task and keep replies and notifications in this task’s language.',
    // Persisted schedules use these exact pre-upgrade strings.
    prLegacyPublishedFollowPrompt: 'Follow {url} with the PR Skill (background round). Read {dir}/SKILL.md and follow section 5. PR card: {cardId}. This task published this PR and holds authorization for ordinary (non-force-push) fix commits and pushes to this PR’s branch (not force-push or merge). Respect the user’s instructions in this task and keep replies and notifications in this task’s language.',
    prLegacyDedicatedPublishedFollowPrompt: 'Follow {url} with the PR Skill (background round). Read {dir}/SKILL.md and follow section 5. On the first round, call pr_card to adopt this PR card in this task. This task was decoupled from the publishing task and inherits authorization for ordinary (non-force-push) fix commits and pushes to this PR’s branch (not force-push or merge). Respect the user’s instructions in this task and keep replies and notifications in this task’s language.',
    prArchiveTask: 'Archive task',
    prTurnOn: 'Turn on "{name}"',
    prFollowModelTask: 'Follow this task',
    prChoiceCurrent: '{name} (current)',
    prFollowModelChangeTo: 'Change model (now {name})',
    prEffortMinimal: 'Minimal',
    prEffortLow: 'Low',
    prEffortMedium: 'Medium',
    prEffortHigh: 'High',
    prEffortXhigh: 'Extra high',
    prEffortMax: 'Max',
    prFastMode: 'Fast',
    prUltrafastMode: 'Ultra fast',
    prFollowModelFailed: 'Could not open the model picker: {detail}',
    prFollowModelFallback: 'This host does not support an explicit plugin-engine override on a bound task; follow-up started with this task\'s current model',
    prTurnOff: 'Turn off "{name}"',
    prCiPassed: 'CI passed',
    prCiFailed: 'CI failed',
    prCiRunning: 'CI running',
    prThreadsOpen: 'Open review threads: {count}',
    prThreadsNone: 'No open review threads',
    prMergeReady: 'Ready to merge',
    prMergeConflict: 'Has conflicts',
    prMergeBehind: 'Behind {base}',
    prMergeApproval: 'Waiting for approval',
    prMergeChanges: 'Changes requested',
    prMergeWaiting: 'Waiting to merge',
    prMergeQueued: 'In merge queue',
    prHandoffFailed: 'Could not hand this to the agent. Tell it in the conversation instead.',
    prHandoffUnknown: 'Not sure the agent received this. Check the conversation before clicking again.',
    prSettingFailed: 'The save outcome is unconfirmed. Check the current state before acting again.',
    prNeedRepo: 'repo is required (owner/repo)',
    prNeedHead: 'An ask card needs head (the branch with the changes)',
    prBadPr: 'pr must be a GitHub pull request URL or number',
    prBadCardId: 'Invalid card_id',
    prBadWorkingDir: 'working_dir must be an absolute local directory path',
    prCardNotFound: 'No card matches card_id, so a new one was created',
    prCardExpired: 'This PR card’s saved state has expired. Ask the agent to refresh the card, or use GitHub directly.',
    prCardReadFailed: 'Could not read this PR card’s state right now. Try again in a moment.',
    prMovedBelow: 'Latest status is below',
    prFetchFailed: 'Could not read the pull request ({detail}); the card shows what is known',
    prNextAsk: 'The card is shown. Wait for the user to click or explicitly ask to open it, and do not ask again in text; clicks arrive as messages sent by this plugin. After creating the PR, call pr_card again with card_id and pr; set renamed / following only for actions already done.',
    prNextApply: 'The card settings ask for the todo items after opening. Do any not done yet, then call pr_card with card_id, renamed and following.',
    prNextUpdated: 'Card updated.',
    prNextClaimed: 'Follow-up is claimed for this task but not running yet (auto_follow is only a preference). Create the schedule with the pr skill now, confirm it is running, then report following=true with card_id; if you decide not to follow, release the claim with following=false. Until you report or release it, the claim stays and the card shows that following is starting.',
    prNextFollowMissing: 'No schedule found. Use follow_workflow to read references/follow-up-setup.md in the bundled pr skill. Claim if needed and check for duplicates, then create the follow-up with preRunHook and prTrigger from follow_schedule_setup. Do not write a checker or change the trigger (keep change=any). Verify via schedule_get before reporting following=true with card_id.',
    prNextFollowTrigger: 'The schedule was found, but its trigger is incorrect. Set it to this PR with change=any and use the bundled checker below, or delete it before recreating it with the setup below. Do not write a checker or create a duplicate. Verify via schedule_get before reporting following=true with card_id.',
    prClaimExpired: 'Follow-up was not started within {minutes} minutes of the claim, so the card is back to not following',
    prTodoRename: 'Condense "{title}" into "#number short topic" and rename the current task with cindy_helper set_current_session_title; preserve the number and core meaning, omit workflow prefixes such as PR or Follow and redundant wording, and do not copy the full PR title',
    prTodoRenameTagGuard: '; before renaming, check the current task with cindy_helper get_task_tags and skip renaming if the task already has any tag',
    prTodoFollow: 'Start following {url} in the background with the pr Skill',
    prFollowWorkflowRead: 'entry and checker are relative to the plugin package. Find the pr Skill of the cindy-github plugin with the same namespace in this session\'s available Skills and read SKILL.md at its listed file path; checker is scripts/pr-heartbeat-gate.mjs inside that Skill directory.',
    prFollowWorkflowFallback: 'If ghost_manual only reports that no manual is declared, use the bundled Skill and follow-up checker through the entry above. Do not search the business repository or write, copy or inline a replacement follow-up script. If the Skill entry is unavailable, report the specific gap. This receipt provides reading locations only, not authorization to follow or merge.',
    prClickPublish: 'The user clicked "Open PR" on the PR card. Commit, push and open this pull request now with the pr Skill; afterwards handle renaming and following as the event settings say, then call pr_card with card_id to update the card.',
    prClickPublishDraft: 'The user clicked "Open as draft" on the PR card. Commit, push and open a draft pull request now with the pr Skill; afterwards handle renaming as the event settings say, then call pr_card with card_id to update the card.',
    prClickFollow: 'The user clicked "Auto-follow until merged" on the PR card. Start following {url} with section 4 of the pr Skill, verify ownership and the schedule, then call pr_card with card_id and following=true. Take over existing failures too: follow the initial-round rule in section 4 so the owning task handles and reports current results or the specific blocker; do not merely create a schedule and wait for a new GitHub event.',
    prReadyFollow: 'The user marked the draft ready for review on the PR card, and the card setting says to follow it automatically. Start following {url} with section 4 of the pr Skill, verify ownership and the schedule, then call pr_card with card_id and following=true. Take over existing failures too: follow the initial-round rule in section 4 so the owning task handles and reports current results or the specific blocker; do not merely create a schedule and wait for a new GitHub event.',
    prClickOpenTask: "The user clicked the legacy task entry. Reply only with one Markdown link: [Open follow-up task]({url}). This is navigation only: do not start, stop or transfer following, rename tasks, modify cards, or create schedules.",
    prClickResume: 'The user clicked "Resume follow-up" on the PR card. Verify schedule ID {id} is still the paused plugin follow-up for {url} in this task (check the exact check command). Then resume it and verify it is active before calling pr_card with card_id and following=true. Do not change it if verification fails.',
    prClickPause: 'The user clicked "Pause follow-up" on the PR card. Use schedule_list to find the unique plugin follow-up schedule for {url} in this task, then verify the target task and exact plugin check command with schedule_get. Only call schedule_pause; do not delete or recreate it. Read the same schedule back with schedule_get and, only after confirming it is paused, call pr_card with card_id and paused_schedule_id, without following. If verification fails, do not change the schedule or report success.',
  },
  ja: {
    actionsInvalid: "Actions 対象またはリリースの証跡が無効です",
    actionsUnavailable: "現在のデータを読み取れません。再読み込みしてください",
    actionsScheduleUnavailable: "状態通知の自動化を確認できません。自動化の設定を確認して再試行してください",
    actionsScheduleUnverified: "状態通知の自動化「{task}」を確認できなかったため、新しい通知はオンにしませんでした。",
    actionsSameTask: "この会話の別のカードで通知がオンになっています",
    actionsOtherTask: "読み取り専用の Actions カードを表示しました。タスクへのリンクはカード内にあります。返信で task_url を繰り返したり、ここで通知をオンにしたり、元のカードを操作したりしないでください。",
    actionsSameTaskNext: "この会話の別のカードで通知がオンになっています。重複してオンにしたり、元のカードを操作したりしないでください。",
    actionsFollowApprovalNotice: "既定の権限では、バックグラウンド実行で GitHub プラグインの Actions 確認の承認をこの会話で求められる場合があります。承認待ちの間も未確認の通知は保持されます。",
    actionsStateNotifying: "通知オン",
    actionsNotifyUnverified: "通知状態は未確認",
    actionsOtherTaskOwner: "別のタスクで通知オン",
    actionsNotifyPaused: "通知を一時停止中",
    actionsSettings: "Actions 設定",
    actionsHideSettings: "設定を閉じる",
    actionsSettingsUnknown: "Actions 設定を読み取れないため、現在の状態は不明です。更新して確認してください。",
    actionsRefreshSettings: "Actions 設定を更新",
    actionsSettingsReadFailed: "Actions 設定を読み取れません。しばらくしてから再試行してください。進捗カードと自動通知の状態は不明です。",
    actionsScopeHintRepo: "{repo} リポジトリの Actions カードと通知の既定値のみ上書きします",
    actionsScopeHintGlobal: "すべてのリポジトリとタスクの Actions 既定設定",
    actionsCardEnabledTitle: "Actions 進捗カードを表示",
    actionsCardEnabledHint: "オフにすると新しい実行のカード表示と自動通知を抑止し、簡潔なテキストで返信します",
    actionsAutoNotifyTitle: "リリース・デプロイ時に自動で状態通知をオン",
    actionsAutoNotifyHint: "リリース・公開・デプロイ開始後に読み取り専用の状態通知を自動でオンにします",
    actionsNotifyRuleTitle: "通知タイミング",
    actionsNotifyRuleHint: "バックグラウンド通知を送るイベントを選びます",
    actionsNotifyRuleExceptions: "異常と結果",
    actionsNotifyRuleFinal: "最終結果のみ",
    actionsNotifyModelShort: "通知モデル",
    actionsNotifyModelTaskShort: "現在のタスクのモデルを使用",
    actionsViewList: "リスト",
    actionsViewDag: "依存グラフ",
    actionsCardDisabledNext: "ユーザー設定で Actions 進捗カードがオフのため、カードは表示せず通知も開始していません。実行リンクを添えて簡潔なテキストで報告し、actions_card を再呼び出ししないでください。",
    actionsAttempt: "試行 {attempt}",
    actionsStepProgress: "完了したステップ {finished}/{total}",
    actionsStepUnknown: "ステップ総数は未確認",
    actionsStepsHidden: "ほかに {count} 件のステップ（非表示）",
    actionsJobsHidden: "ほかに {count} 件のジョブ（非表示）",
    actionsFailedStep: "失敗したステップ：{step}",
    actionsObservedProgress: "{total} 件中 {finished} 件のジョブが終了",
    actionsProgressMayGrow: "実行中はジョブの総数が増える場合があります。",
    actionsRuleDecision: "ルールの最終判定：{result}",
    actionsRuleIdle: "通知する新しい変更はありません",
    actionsRuleFiltered: "今回のイベントはルールの対象外です",
    actionsRuleAllowed: "通知するイベントが見つかりました",
    actionsRuleAwaitingReceipt: "配信の確認を待っています",
    actionsRuleDeliveryUncertain: "配信を確認できませんでした",
    actionsRuleRetryDeferred: "再試行を待っています",
    actionsRuleRateLimited: "GitHub の利用制限により確認を一時停止しています",
    actionsRuleScriptFailed: "ルールスクリプトで確認を完了できませんでした",
    actionsRuleCheckFailed: "確認を完了できませんでした",
    actionsRunResult: "実行結果：{state}",
    actionsJobProgress: "{finished}/{total} 件のジョブが完了",
    actionsGraphMinutes: "{minutes}分{seconds}秒",
    actionsGraphSeconds: "{seconds}秒",
    actionsCurrentCount: "現在 {count} 件のジョブ",
    actionsCountUnknown: "ジョブ総数は未確認",
    actionsRunStart: "開始",
    actionsRunUpdate: "最終更新",
    actionsGraphJobs: "{count} 件のジョブ",
    actionsGraphWaitingFor: "{jobs} を待機中",
    actionsMatrixPending: "ジョブ数は未確定",
    actionsGraphNotStarted: "未開始",
    actionsExpanded: "展開済み",
    actionsGraphPrev: "前のページ",
    actionsGraphNext: "次のページ",
    actionsOriginalTitle: "実行の元のタイトル",
    actionsFollowPrompt: "実行状況を確認",
    actionsFollowReport: "pending_notices をこの会話に短く報告し、各 marker を添えます。すでにアシスタントが投稿した marker は再送しません。実行やデプロイは変更せず、未処理通知がなければ応答しません。",
    actionsAllJobs: "すべてのジョブ",
    actionsApproval: "環境の承認待ち",
    actionsPartial: "取得できたジョブのみ表示",
    actionsFailedJobs: "失敗したジョブ：{jobs}",
    actionsMore: "詳細",
    actionsLastChecked: "最終確認",
    actionsPending: "このタスクで確認待ち",
    actionsAck: "受信を確認",
    actionsFollow: "通知をオン",
    actionsStop: "通知をオフ",
    actionsViewLog: "失敗したログを見る",
    actionsApproveOnGitHub: "GitHub で承認",
    actionsState_queued: "キュー内",
    actionsState_requested: "要求済み",
    actionsState_waiting: "待機中",
    actionsState_pending: "保留",
    actionsState_in_progress: "実行中",
    actionsState_completed: "完了",
    actionsState_success: "成功",
    actionsState_failure: "失敗",
    actionsState_timed_out: "タイムアウト",
    actionsState_cancelled: "キャンセル済み",
    actionsState_skipped: "スキップ",
    actionsState_neutral: "中立",
    actionsState_action_required: "操作が必要",
    actionsState_stale: "期限切れ",
    actionsState_startup_failure: "起動失敗",
    actionsState_blocked: "ブロック中",
    actionsState_unknown: "不明",
    actionsCancelledJob: "ジョブがキャンセルされました：{job}",
    actionsCheckpointFailed: "ローカルの通知記録を保存できなかったため、状態通知はオンになりませんでした。",
    actionsGhAuth: "バックグラウンドで実行を読み取れません。スケジュールを実行する端末の gh ログインとリポジトリ権限を確認してください。プラグインの予備トークンは使用されません。",
    actionsDeliveryRetry: "この回は未送信。再試行を待っています",
    actionsDeliveryUncertain: "以下の通知の配信を確認できなかったため、自動再試行を終了しました。",
    status401: 'GitHub の認証が未設定か期限切れです。「プラグイン」→「GitHub」の詳細ページでアカウントを再接続するか、予備トークンを差し替えてください。',
    status403RateLimit: 'GitHub API のレート制限に達しました(HTTP 403 rate limit)。しばらくしてから再試行してください。',
    status403SamlSso: '組織 {org} は SAML SSO を必須としており(HTTP 403 SAML_SSO_REQUIRED)、現在の GitHub トークンはこの組織に認可されていません。認可 URL: {url}。connect_account({kind:"plugin", id:"cindy-github", reauthorize:true, organization:"{org}"}) で認可を更新するか `gh auth refresh -h github.com` を実行し、GitHub の画面で {org} の横にある Authorize をクリックしてください。/orgs/{org}/sso のみを開いたり Authorized OAuth Apps 一覧の確認だけではトークンの SAML SSO 認可は完了しません。',
    status403SamlSsoNoUrl: '組織 {org} は SAML SSO を必須としており(HTTP 403 SAML_SSO_REQUIRED)、現在の GitHub トークンはこの組織に認可されていません。connect_account({kind:"plugin", id:"cindy-github", reauthorize:true, organization:"{org}"}) で認可を更新するか `gh auth refresh -h github.com` を実行し、GitHub の画面で {org} の横にある Authorize をクリックしてください。/orgs/{org}/sso のみを開いたり Authorized OAuth Apps 一覧の確認だけでは認可は完了しません。',
    status403SamlSsoGeneric: '対象組織は SAML SSO を必須としており(HTTP 403 SAML_SSO_REQUIRED)、現在の GitHub トークンは認可されていません。connect_account({kind:"plugin", id:"cindy-github", reauthorize:true}) で認可を更新するか `gh auth refresh -h github.com` を実行し、GitHub の画面で対象組織の横にある Authorize をクリックしてください。',
    samlPartialResults: 'SAML SSO 制限により一部のプライベートリソースが除外されています(X-GitHub-SSO partial-results: {orgs})。対象のプライベートリポジトリが見つからない場合は connect_account({kind:"plugin", id:"cindy-github", reauthorize:true}) で組織認可を更新してください。',
    status403: 'この操作の権限がありません(HTTP 403)。リポジトリへのアクセス権と認可スコープを確認してください。アカウントのほかの機能は引き続き使える場合があります: {detail}',
    status404: '対象が存在しないか、アクセス権がありません(HTTP 404)',
    status422: 'GitHub がリクエストのパラメータを拒否しました(HTTP 422): {detail}',
    status429: 'GitHub API のレート制限に達しました(HTTP 429)。しばらくしてから再試行してください。',
    statusOther: 'GitHub API が HTTP {status} を返しました: {detail}',
    graphqlError: 'GitHub GraphQL エラー: {detail}',
    graphqlNoData: 'GitHub GraphQL のレスポンスに data がありません',
    spillSaved: '完全な結果をセッション作業ディレクトリのこの相対パスに書き込みました。ファイルツールで読むか、スクリプトに渡してください',
    spillFailedWithReason: 'ディスクへの書き込みに失敗しました({reason})',
    spillFailed: 'ディスクへの書き込みに失敗しました',
    truncated: 'レスポンスが大きすぎるため切り詰めました。per_page / page でページングするか、より範囲の狭い操作(1 件だけの get など)を使うか、完全な JSON を保存したい場合は out_file を明示指定してください',
    truncatedAfterNote: '{note}。レスポンスが大きすぎるため切り詰めました。per_page / page でページングするか、より範囲の狭い操作(1 件だけの get など)を使ってください',
    repoRequired: 'リポジトリ単位の操作では owner と repo を明示的に渡す必要があります(git リポジトリ内で作業している場合、メイン agent は `git remote get-url origin` から導出して渡せます)',
    saveDirRequired: 'ダウンロードには保存先ディレクトリが必要です。メイン agent が ghost_call を呼ぶとき、保存先ディレクトリの絶対パスをトップレベルの save_dir パラメータに入れてください',
    downloadedTo: '{path} に保存しました',
    required: '必須パラメータ: {fields}',
    requiredTreeEntries: '必須パラメータ: tree(エントリの配列)',
    requiredThreadId: '必須パラメータ: thread_id(list_pull_request_review_threads で確認できます)',
    requiredRefExample: '必須パラメータ: ref(例: heads/main)',
    requiredNamesNonEmpty: '必須パラメータ: names(1 つ以上)',
    requiredNamesArray: '必須パラメータ: names(配列。空でも可)',
    requiredLine: 'LINE 単位のコメントには line が必要です',
    noDefaultBranch: 'リポジトリの既定ブランチを取得できませんでした',
    noStartSha: '起点ブランチの sha を取得できませんでした',
    noHeadSha: 'ブランチの head sha を取得できませんでした',
    noBaseTree: 'head commit の base tree を取得できないため、処理を中止しました(ほかのファイルがすべて失われる孤立した tree を作らないため)',
    filesEntryFields: 'files の各項目には path / content が必要です',
    filesEncoding: 'files[].encoding は utf-8 / base64 のみ対応しています。受け取った値: {value}',
    overviewHint: 'category を渡すとそのカテゴリの操作の詳細を確認できます。実行は call_tool({name, args}) で行います。リポジトリ単位の操作では owner/repo を明示的に渡してください。',
    categoryHint: '実行は call_tool({name, args}) で行います。パラメータ表記: * は必須、pp = per_page/page。',
    unknownCategory: '不明なカテゴリ: {category}(利用可能: {available})',
    requiredName: '必須パラメータ: name(list_tools で確認できます)',
    briefScope: 'owner/repo を 1〜10 件指定してください。日付は YYYY-MM-DD、代理投稿は範囲内の owner/repo#番号です。読み取り専用のため out_file は使えません。',
    briefUnavailable: '貢献の概要を取得できず、対応が必要な項目を確認できませんでした。',
    unknownOperation: '不明な操作: {name}。list_tools でカタログを確認してください(カテゴリ: {categories})',
    withOperationParams: '{error}\nこの操作のパラメータ: {params}',
    unknownTool: '不明なツール: {tool}',
    agentSettingsChanged: '設定が変更されたばかりです。読み直してから更新してください。',
    agentSettingsNeedsUser: '{setting}：自動マージまたはコミットを書き換えて CI を再試行する設定をオンにするには、GitHub プラグインの設定画面でご自身の確認が必要です。設定は変更されていません。',
    agentSettingsModelMissing: '選択した場所では {model}（{provider}）を利用できません。設定は変更されていません。利用可能なモデルから選び直してください。',
    agentSettingsModelUnverified: 'モデル一覧を読み取れず、選択したモデルを確認できませんでした。設定は変更されていません。後で再試行してください。',
    agentSettingsGroupMissing: 'スマートルート {group} が見つかりません。設定は変更されていません。',
    toolFailed: 'GitHub ツールの実行に失敗しました: {detail}',
    testFailedNotify: 'GitHub 接続テストに失敗しました: {detail}',
    testSucceededNotify: '接続しました: @{login}',
    prAskTitle: 'PR を作成しますか？',
    prCommitOne: '1 件のコミット',
    prCommitMany: '{count} 件のコミット',
    prFileOne: '1 個のファイル',
    prFileMany: '{count} 個のファイル',
    prPublish: 'PR を作成',
    prPublishDraft: '下書きで作成',
    prBusyPublish: '作成中…',
    prBusyDraft: '下書きを作成中…',
    prBusyFollow: '開始中…',
    prBusyPause: '一時停止中…',
    prBusyStop: '停止しています…',
    prBusyReady: '切り替え中…',
    prBusyResume: '再開中…',
    prBusyMerge: 'マージ中…',
    prPublishingTitle: 'PR を作成しています',
    prPublishingDraftTitle: '下書き PR を作成しています',
    prPublishingMeta: '作成が完了すると、ここに PR が表示されます',
    prQueuedMeta: 'キューに追加しました。現在の返信が終わると始まります',
    prStateOpen: '公開済み',
    prStateDraft: '下書き',
    prStateUnverified: '状態同期待ち',
    prRefresh: '状態を更新',
    prRateLimitPending: 'GitHub API のレート制限に達したため最新状態を同期できていません。しばらくしてから更新してください',
    prRateLimitPendingEta: 'GitHub API のレート制限に達したため最新状態を同期できていません（{eta} ごろ回復予定）。しばらくしてから更新してください',
    prGraphqlDegraded: 'GitHub GraphQL がレート制限中のため基本 API で表示しています。一部のチェックとレビュー詳細は一時的に利用できません',
    prGraphqlDegradedEta: 'GitHub GraphQL がレート制限中（{eta} ごろ回復予定）のため基本 API で表示しています。一部のチェックとレビュー詳細は一時的に利用できません',
    prNextUnverified: 'PR カードを状態同期待ちで表示しました（カードは失われていません）。レート制限の回復後に自動または「状態を更新」ボタンで最新状態とフォローを補完します。カードを迂回して重複スケジュールを作成しないでください。',
    prFollowPaused: 'フォローを一時停止中',
    prStateFollowing: 'フォロー中',
    prStateMerged: 'マージ済み',
    prStateClosed: 'クローズ済み',
    prFollowEnded: 'フォロー終了',
    prFollow: 'マージまで自動フォロー',
    prFollowStarting: 'フォローを開始しています',
    prResumeFollow: 'フォローを再開',
    prFollowResuming: 'フォローを再開しています',
    prPauseFollow: 'フォローを一時停止',
    prFollowPausing: 'フォローを一時停止しています',
    prMarkReady: '正式な PR にする',
    prMerge: 'マージ',
    prMergeConfirm: 'マージを確認',
    prMergeCancel: 'キャンセル',
    prMergePrompt: 'コミット {sha} を {base} にマージしますか？',
    prMergeMethod_merge: 'マージコミットを作成',
    prMergeMethod_squash: 'スカッシュしてマージ',
    prMergeMethod_rebase: 'リベースしてマージ',
    prMergeMethod_merge_queue: 'マージキューに追加',
    prMergeChanged: 'コミット、対象ブランチ、アカウントまたはマージ可否が変わったか確認できないため、マージを要求しませんでした。',
    prMergeRejected: 'プラットフォームがマージを拒否しました。元のサイトで状態を確認してください。',
    prMergeUnknown: 'マージ結果を確認できません。状態を確認してください。自動再試行は行いません。',
    prMergeRecheck: '状態を確認',
    prMarkingReady: '正式な PR に切り替えています',
    prCheckPermission: 'GitHub プラグインの自動化実行前チェックを許可してください。',
    prCheckAccess: 'GitHub プラグインから PR を取得できません。認証、リポジトリ権限、接続を確認してください。',
    prScheduleFailed: 'バックグラウンドフォローを確認できませんでした（{detail}）',
    prLegacyHookRepair: '旧版の事前チェックは変更していません。自動化設定でタイムアウトを維持したまま新しいランチャーに切り替えてください。',
    prFollowNeedsRepair: 'フォローの修復が必要',
    prFollowUnverified: 'フォロー未確認',
    prManualStopEntry: 'スケジュール確認',
    prScheduleCustomGuidance: "このフォローはカスタムチェックを使っています。カードからは管理できません。自動化設定で確認してください（ID：{id}）。",
    prScheduleHookUnverifiedGuidance: 'プラグイン生成の事前チェックを使用しているか確認できないため自動停止していません。自動化設定で確認してください（ID：{id}）。',
    prWakeRuleTruncated: "レビュースレッドが多いため、一部の行コメントを読み取れません。最後に確認した位置を保持します。",
    prRepairSchedule: 'スケジュール ID：{id}。下のコマンド全体を選択してコピーしてください：',
    prWakeRule: "通知ルール：{rule}",
    prWakeRule_default: "標準",
    prWakeRule_author_replies: "作成者の返信または @メンション",
    prWakeRule_final: "マージ・終了または @メンション",
    prWakeRule_custom: "カスタム",
    prWakeRuleFailed: "ルールスクリプトで確認できませんでした。自動化設定を確認してください。",
    prWakeRuleSelf: "GitHub アカウントは PR 作成者本人なので、このルールは使えません。",
    prWakeRuleIdentity: "GitHub アカウントと PR 作成者を確認できません。ログインして再試行してください。",
    prWakeRuleManual: "カードが作成したフォローではないか、自動化で編集されています。ルールは自動化設定で変更してください。",
    prScheduleHookUnknown: 'このスケジュールがプラグインの事前チェックを使っているか確認できません。自動化設定で確認または停止してください。',
    prReadyFailed: '正式な PR にできませんでした：{detail}',
    prReadyUnknown: 'PR が正式になったか分かりません。もう一度押す前に GitHub で確認してください',
    prSaveFailed: 'カードの状態を保存できませんでした。しばらくしてからもう一度お試しください',
    prSettingsLater: 'カードの設定を読み込めなかったため、改名とフォローの作業は次回の pr_card 呼び出しでお知らせします',
    prSettingsReadFailed: "PR のフォロー設定を読み取れません。後で再試行してください。自動フォローが有効かどうかは現在不明です。",
    prSettingsUnreadable: 'カードの設定を読み込めなかったため、何も送信していません。しばらくしてからもう一度お試しください',
    prCardRecordsUnreadable: 'PR カードの記録を一時的に読み取れません。後でこのタスクのカードを更新してください。新しいフォローは作成しないでください。',
    prFollowOtherTask: 'この PR の自動化（ID：{id}）は別のタスクのものです。そのタスクで続けるか、不要なら自動化設定で削除してからこのカードを更新してください。',
    prOwnershipUnknown: 'PR カードの所属タスクを確認できません。元のタスクで既存カードを更新してからフォローしてください。',
    prOtherTask: '読み取り専用の PR 状態カードを表示しました。タスクへのリンクはカード内にあるため返信で task_url を繰り返さず、改名・元のカードの操作・ここでのフォローは行わないでください。',
    prReadOnly: '別のタスクでフォロー中',
    prReadOnlyRemote: '{device} のタスクでフォロー中',
    prOtherStarting: '別のタスクでフォロー開始中',
    prOtherStopping: '別のタスクでフォロー停止中',
    prOpenTask: 'フォロー中のタスクを開く',
    prCardNotDelivered: 'カードを会話に表示できませんでした。同じ card_id でもう一度 pr_card を呼んでください',
    prCardNotShown: 'カードを表示できませんでした（IM チャンネルなど）。状態は保存済みで、フォローの申請と開始・停止の報告は有効です',
    prThreadsTruncated: 'レビュースレッドが多すぎて読み切れず、未解決の数を確認できません',
    prHandedOffSaveFailed: 'エージェントに渡しましたが、カードの状態を保存できませんでした。会話を確認し、もう一度押さないでください',
    prStop: 'フォロー停止',
    prStopping: 'フォローを停止しています',
    prSettings: 'PR 設定',
    prSettingsUnknown: '設定は不明で、再プッシュ許可がオフとは確認できません。更新して確認してください。',
    prRefreshSettings: 'PR 設定を更新',
    prCopyLink: 'リンクをコピー',
    prHideSettings: 'PR 設定を閉じる',
    prAutoRename: '作成後に自動で改名',
    prAutoRenameHint: 'タスク名を「#番号 短いテーマ」に変更します',
    prAutoFollow: '作成後に自動でフォロー',
    prAutoFollowHint: 'バックグラウンドで CI とレビュー指摘を直し、必要なときだけ通知します',
    prCiRetry: 'CI の再実行権限がない場合に再プッシュ',
    prCiRetryScope: 'この端末の全リポジトリ・PR で共用',
    prCiRetryHint: '一時的な障害と再実行の権限拒否を確認した場合のみ、専用ブランチのコミット SHA を書き換え、安全条件の下で再プッシュします',
    prAutoArchive: 'マージ後に自動でアーカイブ',
    prAutoArchiveHint: 'マージ済みのカードを見てこのタスクを離れたらアーカイブします。未コミットの変更があるときは残します',
    prAutoMergeActive: '全通過後の自動マージ有効',
    prAutoMergeRepoActive: 'リポジトリ自動マージ有効',
    prAutoMergeGlobalActive: '全体で自動マージ有効',
    prReadySilentActive: 'マージ可能時はサイレント待機',
    prReadySilentRepoActive: 'リポジトリでマージ可能時サイレント',
    prReadySilentGlobalActive: '全体でマージ可能時サイレント',
    prReadyActionTitle: 'マージ可能時',
    prReadyActionMerge: 'マージ',
    prReadyActionNotify: '通知',
    prReadyActionSilent: 'サイレント',
    prReadyActionMergeHint: 'CI・レビュー・ルール通過後に自動マージ',
    prReadyActionNotifyHint: 'CI・レビュー・ルール通過後に通知してお知らせ',
    prReadyActionSilentHint: 'マージ可能になっても通知せず静かに待機（修正や停滞時は通知）',
    prAutoMergeDraftHint: 'ドラフト PR では無効です。正式化後に使えます',
    prAutoMergeIneligibleHint: '権限またはブランチ規則により自動マージ不可',
    prAutoMergeGlobalConfirmText: '「マージ」にすると、すべてのリポジトリでフォロー中の PR がマージ可能時に自動マージされます。',
    prAutoMergeGlobalConfirmBtn: '有効にする',
    prAutoMergeGlobalCancelBtn: 'キャンセル',
    prScopeLabel: '適用範囲',
    prScopePr: 'この PR',
    prScopePublish: '今回の作成',
    prScopeRepo: 'このリポジトリ',
    prScopeGlobal: 'すべてのタスク',
    prScopeHintPr: '#{number} のみに適用（{repo} より優先）',
    prScopeHintPublish: '今回の作成のみに適用（{repo} より優先）',
    prScopeHintRepo: '{repo} に適用（すべてのタスクより優先）',
    prScopeHintGlobal: '個別設定のないすべてのリポジトリと PR の既定値',
    prResetAll: '継承に戻す ({count})',
    prResetField: '「{name}」を継承に戻す',
    prResetModelTask: 'タスクのモデルに戻す',
    prFollowModeTitle: 'フォロー場所',
    prFollowModeHint: '独立タスクで実行し、現在の会話を止めません',
    prFollowModeCurrent: 'このタスク',
    prFollowModeIndependent: '独立タスク',
    prFollowModelShort: 'フォローモデル',
    prFollowModelTaskShort: 'このタスクの現在のモデルを使用',
    prAutoMergeFailed: '自動マージ設定を保存できませんでした。しばらくしてから再試行してください',
    prAutoMergeActorUnknown: 'GitHub アカウントまたはマージ権限を確認できないため、自動マージを有効にしませんでした',
    prAutoMergeReconfirm: 'GitHub アカウントが変更されたか一致を確認できないため、自動マージを有効にしませんでした（通常のフォローは継続します）。現在のアカウントで再確認してください',
    prAutoMergeNeedsFollow: '先に PR のバックグラウンドフォローを開始・確認してから自動マージを有効にしてください',
    prTodoDecoupleFollow: '{url} のフォローを専用タスクへ引き継ぐ（現在のセッションとの直列詰まりを防ぐため）：cindy_helper の send_to_session（use_worktree: true、タイトル「{title}」）で pr スキル第 4 節に沿ってフォローを作成・確認し、完了後にこの元カードを更新して読み取り専用リンクを表示する',
    prFollowPrompt: 'PR スキルで {url} をフォローします（バックグラウンドラウンド）。{dir}/SKILL.md を読み、セクション 5 に従って実行してください。PR カード：{cardId}。このタスクのユーザー指示を尊重し、スキル文書やチェッカー出力が英語であってもこのタスクとユーザーの言語で応答・通知してください。',
    prPublishedFollowPrompt: 'PR スキルで {url} をフォローします（バックグラウンドラウンド）。{dir}/SKILL.md を読み、セクション 5 に従って実行してください。PR カード：{cardId}。このタスクはこの PR を公開しており、この PR ブランチへの通常の修正コミットとプッシュ、レビューコメントへの事実に基づく返信、および対応済みまたは古いレビュースレッドの解決権限を持っています（強制プッシュとマージは除く）。このタスクのユーザー指示を尊重し、スキル文書やチェッカー出力が英語であってもこのタスクとユーザーの言語で応答・通知してください。',
    prDedicatedFollowPrompt: 'PR スキルで {url} をフォローします（バックグラウンドラウンド）。{dir}/SKILL.md を読み、セクション 5 に従って実行してください。初回実行時は pr_card でこの PR カードを引き継いでください。このタスクのユーザー指示を尊重し、スキル文書やチェッカー出力が英語であってもこのタスクとユーザーの言語で応答・通知してください。',
    prDedicatedPublishedFollowPrompt: 'PR スキルで {url} をフォローします（バックグラウンドラウンド）。{dir}/SKILL.md を読み、セクション 5 に従って実行してください。初回実行時は pr_card でこの PR カードを引き継いでください。このタスクは元の公開タスクから分離されており、この PR ブランチへの通常の修正コミットとプッシュ、レビューコメントへの事実に基づく返信、および対応済みまたは古いレビュースレッドの解決権限を引き継いでいます（強制プッシュとマージは除く）。このタスクのユーザー指示を尊重し、スキル文書やチェッカー出力が英語であってもこのタスクとユーザーの言語で応答・通知してください。',
    // Persisted schedules use these exact pre-upgrade strings.
    prLegacyPublishedFollowPrompt: 'PR スキルで {url} をフォローします（バックグラウンドラウンド）。{dir}/SKILL.md を読み、セクション 5 に従って実行してください。PR カード：{cardId}。このタスクはこの PR を公開しており、この PR ブランチへの通常の修正コミットとプッシュの権限を持っています（強制プッシュとマージは除く）。このタスクのユーザー指示を尊重し、スキル文書やチェッカー出力が英語であってもこのタスクとユーザーの言語で応答・通知してください。',
    prLegacyDedicatedPublishedFollowPrompt: 'PR スキルで {url} をフォローします（バックグラウンドラウンド）。{dir}/SKILL.md を読み、セクション 5 に従って実行してください。初回実行時は pr_card でこの PR カードを引き継いでください。このタスクは元の公開タスクから分離されており、この PR ブランチへの通常の修正コミットとプッシュの権限を引き継いでいます（強制プッシュとマージは除く）。このタスクのユーザー指示を尊重し、スキル文書やチェッカー出力が英語であってもこのタスクとユーザーの言語で応答・通知してください。',
    prArchiveTask: 'タスクをアーカイブ',
    prTurnOn: '「{name}」をオン',
    prFollowModelTask: 'タスクに合わせる',
    prChoiceCurrent: '{name}（現在）',
    prFollowModelChangeTo: 'モデルを変更（現在：{name}）',
    prEffortMinimal: '最小',
    prEffortLow: '低',
    prEffortMedium: '中',
    prEffortHigh: '高',
    prEffortXhigh: '超高',
    prEffortMax: '最高',
    prFastMode: '高速',
    prUltrafastMode: '超高速',
    prFollowModelFailed: 'モデルの選択を開けませんでした：{detail}',
    prFollowModelFallback: 'このホストは紐付け済みタスクへのプラグインエンジン指定に対応していないため、現在のタスクのモデルでフォローを開始しました',
    prTurnOff: '「{name}」をオフ',
    prCiPassed: 'CI 成功',
    prCiFailed: 'CI 失敗',
    prCiRunning: 'CI 実行中',
    prThreadsOpen: '未解決のレビュー {count} 件',
    prThreadsNone: '未解決のレビューなし',
    prMergeReady: 'マージ可能',
    prMergeConflict: 'コンフリクトあり',
    prMergeBehind: '{base} との同期が必要',
    prMergeApproval: '承認待ち',
    prMergeChanges: '修正依頼あり',
    prMergeWaiting: 'マージ待ち',
    prMergeQueued: 'マージキュー待機中',
    prHandoffFailed: 'エージェントに渡せませんでした。会話で直接伝えてください',
    prHandoffUnknown: 'エージェントに届いたか分かりません。もう一度押す前に会話を確認してください',
    prSettingFailed: '保存結果を確認できません。操作を繰り返す前に現在の状態を確認してください。',
    prNeedRepo: 'repo(owner/repo 形式)が必要です',
    prNeedHead: '確認カードには head(変更のあるブランチ)が必要です',
    prBadPr: 'pr には GitHub の PR URL か番号を指定してください',
    prBadCardId: 'card_id が無効です',
    prBadWorkingDir: 'working_dir にはローカルディレクトリの絶対パスを指定してください',
    prCardNotFound: 'card_id に対応するカードがないため、新しく作成しました',
    prCardExpired: 'この PR カードの保存状態は期限切れです。エージェントにカードの更新を依頼するか、GitHub で直接操作してください',
    prCardReadFailed: 'この PR カードの状態を読み込めませんでした。しばらくしてからもう一度お試しください',
    prMovedBelow: '最新の状態は下にあります',
    prFetchFailed: 'PR 情報を取得できませんでした({detail})。分かっている情報でカードを表示します',
    prNextAsk: 'カードを表示しました。ユーザーのクリックか会話での明確な依頼を待ち、テキストで重ねて確認しないでください。クリックはこのプラグインが送るメッセージとして届きます。PR を作成したら card_id と pr を付けて pr_card を再度呼び、renamed / following には完了済みの操作だけを指定してください。',
    prNextApply: 'カード設定により、作成後に todo の操作が必要です。未完了のものを済ませてから、card_id・renamed・following を付けて pr_card を呼んでください。',
    prNextUpdated: 'カードを更新しました。',
    prNextClaimed: 'このタスクでフォローを確保しましたが、バックグラウンドフォローはまだ開始していません（auto_follow は設定値にすぎません）。pr スキルでスケジュールを作成し、実行中であることを確認してから card_id と following=true で報告してください。フォローしない場合は following=false で確保を解除してください。報告または解除するまで確保は維持され、カードはフォロー開始中と表示されます。',
    prNextFollowMissing: 'スケジュールが見つかりません。follow_workflow から同梱 pr スキルの references/follow-up-setup.md を読み、未確保なら確保し、重複を確認してから follow_schedule_setup の preRunHook と prTrigger で作成してください。独自のチェックを作ったりトリガーを変えたりせず change=any を維持し、schedule_get で確認してから card_id と following=true を報告してください。',
    prNextFollowTrigger: 'スケジュールは見つかりましたが、トリガーが正しくありません。この PR のリンクと change=any を設定して下記の同梱チェックを使うか、削除してから下記の設定で作成し直してください。独自のチェックや重複するスケジュールは作らず、schedule_get で確認してから card_id と following=true を報告してください。',
    prClaimExpired: '確保から {minutes} 分以内にフォローが開始されなかったため、未フォローに戻しました',
    prTodoRename: '「{title}」から短いテーマをまとめ、cindy_helper の set_current_session_title で現在のタスク名を「#番号 短いテーマ」に変更する。番号と核心を保ち、PR・フォローなどの手順の接頭辞や冗長な説明を省き、PR タイトル全体をそのまま使わない',
    prTodoRenameTagGuard: '。改名前の確認として cindy_helper の get_task_tags で現在のタスクを確認し、既にタグが付いている場合は改名しない',
    prTodoFollow: 'pr スキルで {url} のバックグラウンドフォローを開始する',
    prFollowWorkflowRead: 'entry と checker はプラグインパッケージ内の相対パスです。この会話の利用可能な Skills から同じ namespace の cindy-github プラグインの pr スキルを探し、表示された実際のファイルパスで SKILL.md を読んでください。checker はそのスキル内の scripts/pr-heartbeat-gate.mjs です。',
    prFollowWorkflowFallback: 'ghost_manual がマニュアル未宣言のみを返した場合も、上記の入口から同梱スキルとフォロー用チェックを読んでください。作業対象リポジトリを検索したり、代替フォロースクリプトを新規作成・コピー・インライン実装したりしないでください。スキル入口が利用できない場合は具体的な不足を報告してください。この応答は読み取り先だけを示し、フォローやマージの許可を意味しません。',
    prClickPublish: 'ユーザーが PR カードの「PR を作成」を押しました。pr スキルに従って今すぐコミット・プッシュし、この PR をレビュー可能な状態で作成してください。作成後はイベントの settings に従って改名とフォローを処理し、card_id を付けて pr_card でカードを更新してください。',
    prClickPublishDraft: 'ユーザーが PR カードの「下書きで作成」を押しました。pr スキルに従って今すぐコミット・プッシュし、下書き PR を作成してください。作成後はイベントの settings に従って改名を処理し、card_id を付けて pr_card でカードを更新してください。',
    prClickFollow: 'ユーザーが PR カードの「マージまで自動フォロー」を押しました。pr スキルの第 4 節に従い {url} のフォローを開始し、担当タスクとスケジュールを確認したうえで card_id と following=true を付けて pr_card を呼んでください。既存の失敗も引き継ぎ、第 4 節の初回確認に従って担当タスクで対応・報告するか、具体的な障害を説明してください。GitHub の新しいイベントを待つだけにしないでください。',
    prReadyFollow: 'ユーザーが PR カードで下書きを正式な PR にしました。カードの設定は作成後に自動フォローです。pr スキルの第 4 節に従い {url} のフォローを開始し、担当タスクとスケジュールを確認したうえで card_id と following=true を付けて pr_card を呼んでください。既存の失敗も引き継ぎ、第 4 節の初回確認に従って担当タスクで対応・報告するか、具体的な障害を説明してください。GitHub の新しいイベントを待つだけにしないでください。',
    prClickOpenTask: "旧版カードのタスク入口が押されました。返信には Markdown リンク [フォロー中のタスクを開く]({url}) を1つだけ表示してください。移動のみの要求です。フォローの開始・停止・移管、名前やカードの変更、スケジュールの作成はしないでください。",
    prClickResume: 'ユーザーが PR カードの「フォローを再開」を押しました。ID {id} がこのタスクの {url} の一時停止中のフォロー用スケジュールであることと、プラグインのチェックコマンド全体を確認してください。再開後に稼働を確認し、card_id と following=true を付けて pr_card を呼び出してください。確認できない場合は変更しないでください。',
    prClickPause: 'ユーザーが PR カードの「フォローを一時停止」を押しました。schedule_list でこのタスクの {url} のフォロー用スケジュールが一つだけあることを確認し、schedule_get で対象タスクとプラグインのチェックコマンド全体を照合してください。schedule_pause のみを実行し、削除や再作成はしないでください。同じスケジュールを schedule_get で再取得し、paused を確認してから card_id と paused_schedule_id を付けて pr_card を呼び出してください。following は渡さないでください。確認できない場合は、スケジュールを変更したり成功を報告したりしないでください。',
  },
  ko: {
    actionsInvalid: "Actions 대상 또는 릴리스 증거가 올바르지 않습니다",
    actionsUnavailable: "현재 데이터를 읽을 수 없습니다. 새로 고침하여 다시 시도하세요",
    actionsScheduleUnavailable: "상태 알림 자동화를 확인할 수 없습니다. 자동화 설정을 확인한 뒤 다시 시도하세요",
    actionsScheduleUnverified: "상태 알림 자동화 ‘{task}’을 확인할 수 없어 새 알림을 켜지 않았습니다.",
    actionsSameTask: "이 대화의 다른 카드에서 이미 알림이 켜져 있습니다",
    actionsOtherTask: "읽기 전용 Actions 카드를 표시했습니다. 작업 링크는 카드에 있으므로 task_url을 답변에 다시 쓰거나, 여기서 알림을 켜거나, 원래 카드를 조작하지 마세요.",
    actionsSameTaskNext: "이 대화의 다른 카드에 이미 알림이 켜져 있습니다. 중복으로 켜거나 원래 카드를 조작하지 마세요.",
    actionsFollowApprovalNotice: "기본 권한에서는 백그라운드 실행이 이 대화에서 GitHub 플러그인의 Actions 확인 승인을 요청할 수 있습니다. 승인 대기 중에도 미확인 알림은 보존됩니다.",
    actionsStateNotifying: "알림 켜짐",
    actionsNotifyUnverified: "알림 상태 미확인",
    actionsOtherTaskOwner: "다른 작업에서 알림 켜짐",
    actionsNotifyPaused: "알림 일시 중지됨",
    actionsSettings: "Actions 설정",
    actionsHideSettings: "설정 접기",
    actionsSettingsUnknown: "Actions 설정을 읽을 수 없어 현재 상태를 알 수 없습니다. 새로고침해 확인하세요.",
    actionsRefreshSettings: "Actions 설정 새로고침",
    actionsSettingsReadFailed: "Actions 설정을 읽을 수 없습니다. 잠시 후 다시 시도하세요. 진행 카드와 자동 알림 상태를 알 수 없습니다.",
    actionsScopeHintRepo: "{repo} 저장소의 Actions 카드 및 알림 기본값만 재정의합니다",
    actionsScopeHintGlobal: "모든 저장소와 작업의 Actions 기본 설정",
    actionsCardEnabledTitle: "Actions 진행 카드 표시",
    actionsCardEnabledHint: "끄면 새 실행의 카드 표시와 자동 알림을 건너뛰고 간단한 텍스트로 답변합니다",
    actionsAutoNotifyTitle: "릴리스·배포 시 자동으로 상태 알림 켜기",
    actionsAutoNotifyHint: "릴리스·게시·배포를 시작한 뒤 읽기 전용 상태 알림을 자동으로 켭니다",
    actionsNotifyRuleTitle: "알림 시점",
    actionsNotifyRuleHint: "백그라운드 알림을 보낼 이벤트를 선택합니다",
    actionsNotifyRuleExceptions: "오류 및 결과",
    actionsNotifyRuleFinal: "최종 결과만",
    actionsNotifyModelShort: "알림 모델",
    actionsNotifyModelTaskShort: "현재 작업 모델 사용",
    actionsViewList: "목록",
    actionsViewDag: "의존성 그래프",
    actionsCardDisabledNext: "사용자 설정에서 Actions 진행 카드가 꺼져 있어 카드를 표시하지 않았고 알림도 시작하지 않았습니다. 실행 링크와 함께 간단한 텍스트로만 보고하고 actions_card를 다시 호출하지 마세요.",
    actionsAttempt: "시도 {attempt}",
    actionsStepProgress: "완료된 단계 {finished}/{total}",
    actionsStepUnknown: "단계 수 미확인",
    actionsStepsHidden: "표시되지 않은 단계 {count}개",
    actionsJobsHidden: "표시되지 않은 작업 {count}개",
    actionsFailedStep: "실패한 단계: {step}",
    actionsObservedProgress: "작업 {total}개 중 {finished}개 종료",
    actionsProgressMayGrow: "실행 중에는 전체 작업 수가 늘어날 수 있습니다.",
    actionsRuleDecision: "최근 규칙 결과: {result}",
    actionsRuleIdle: "알릴 새 변경 사항 없음",
    actionsRuleFiltered: "규칙에서 이 이벤트를 제외함",
    actionsRuleAllowed: "알릴 이벤트를 찾음",
    actionsRuleAwaitingReceipt: "전송 확인을 기다리는 중",
    actionsRuleDeliveryUncertain: "전송 여부를 확인할 수 없음",
    actionsRuleRetryDeferred: "재시도 대기 중",
    actionsRuleRateLimited: "GitHub 요청 제한으로 확인을 잠시 쉬는 중",
    actionsRuleScriptFailed: "규칙 스크립트가 확인을 완료하지 못함",
    actionsRuleCheckFailed: "확인을 완료할 수 없음",
    actionsRunResult: "실행 결과: {state}",
    actionsJobProgress: "작업 {finished}/{total}개 완료",
    actionsGraphMinutes: "{minutes}분 {seconds}초",
    actionsGraphSeconds: "{seconds}초",
    actionsCurrentCount: "현재 작업 {count}개",
    actionsCountUnknown: "작업 수 미확인",
    actionsRunStart: "시작",
    actionsRunUpdate: "마지막 업데이트",
    actionsGraphJobs: "작업 {count}개",
    actionsGraphWaitingFor: "{jobs} 대기 중",
    actionsMatrixPending: "작업 수 미정",
    actionsGraphNotStarted: "아직 시작하지 않음",
    actionsExpanded: "펼쳐짐",
    actionsGraphPrev: "이전 페이지",
    actionsGraphNext: "다음 페이지",
    actionsOriginalTitle: "원래 실행 제목",
    actionsFollowPrompt: "실행 진행 확인",
    actionsFollowReport: "pending_notices를 원래 대화에 간단히 보고하고 각 marker를 넣습니다. 이미 이 대화의 어시스턴트 메시지에 있는 marker는 재전송하지 않습니다. 실행이나 배포를 변경하지 않고 대기 알림이 없으면 응답하지 않습니다.",
    actionsAllJobs: "모든 작업",
    actionsApproval: "환경 승인 대기 중",
    actionsPartial: "확인된 작업만 표시됩니다",
    actionsFailedJobs: "실패한 작업: {jobs}",
    actionsMore: "세부 정보",
    actionsLastChecked: "마지막 확인",
    actionsPending: "이 작업의 확인 대기 메시지",
    actionsAck: "수신 확인",
    actionsFollow: "알림 켜기",
    actionsStop: "알림 끄기",
    actionsViewLog: "실패 로그 보기",
    actionsApproveOnGitHub: "GitHub에서 승인",
    actionsState_queued: "대기열",
    actionsState_requested: "요청됨",
    actionsState_waiting: "대기 중",
    actionsState_pending: "보류 중",
    actionsState_in_progress: "실행 중",
    actionsState_completed: "완료",
    actionsState_success: "성공",
    actionsState_failure: "실패",
    actionsState_timed_out: "시간 초과",
    actionsState_cancelled: "취소됨",
    actionsState_skipped: "건너뜀",
    actionsState_neutral: "중립",
    actionsState_action_required: "조치 필요",
    actionsState_stale: "만료됨",
    actionsState_startup_failure: "시작 실패",
    actionsState_blocked: "차단됨",
    actionsState_unknown: "알 수 없음",
    actionsCancelledJob: "작업 취소됨: {job}",
    actionsCheckpointFailed: "로컬 알림 기록을 저장하지 못해 상태 알림을 켜지 않았습니다.",
    actionsGhAuth: "백그라운드에서 실행을 읽지 못했습니다. 예약을 실행하는 컴퓨터의 gh 로그인과 저장소 권한을 확인하세요. 플러그인의 대체 토큰은 사용되지 않습니다.",
    actionsDeliveryRetry: "이번 회차 미전송: 다시 시도 대기 중",
    actionsDeliveryUncertain: "다음 알림의 전송을 확인하지 못해 자동 재시도를 종료했습니다.",
    status401: 'GitHub 인증이 설정되지 않았거나 만료되었습니다. ‘플러그인’ > ‘GitHub’ 상세 페이지에서 계정을 다시 연결하거나 예비 토큰을 교체하세요.',
    status403RateLimit: 'GitHub API 요청 한도에 도달했습니다(HTTP 403 rate limit). 잠시 후 다시 시도하세요.',
    status403SamlSso: '조직 {org}은(는) SAML SSO 인증을 요구하며(HTTP 403 SAML_SSO_REQUIRED), 현재 GitHub 토큰은 이 조직에 승인되지 않았습니다. 인증 URL: {url}. connect_account({kind:"plugin", id:"cindy-github", reauthorize:true, organization:"{org}"})로 인증을 갱신하거나 `gh auth refresh -h github.com`을 실행해 GitHub 화면에서 {org} 옆의 Authorize를 클릭하세요. 단순 /orgs/{org}/sso 접속이나 Authorized OAuth Apps 목록의 체크만으로는 현재 토큰의 SAML SSO 인증이 완료되지 않습니다.',
    status403SamlSsoNoUrl: '조직 {org}은(는) SAML SSO 인증을 요구하며(HTTP 403 SAML_SSO_REQUIRED), 현재 GitHub 토큰은 이 조직에 승인되지 않았습니다. connect_account({kind:"plugin", id:"cindy-github", reauthorize:true, organization:"{org}"})로 인증을 갱신하거나 `gh auth refresh -h github.com`을 실행해 GitHub 화면에서 {org} 옆의 Authorize를 클릭하세요. 단순 /orgs/{org}/sso 접속이나 Authorized OAuth Apps 목록 확인만으로는 완료되지 않습니다.',
    status403SamlSsoGeneric: '대상 조직은 SAML SSO 인증을 요구하며(HTTP 403 SAML_SSO_REQUIRED), 현재 GitHub 토큰은 승인되지 않았습니다. connect_account({kind:"plugin", id:"cindy-github", reauthorize:true})로 인증을 갱신하거나 `gh auth refresh -h github.com`을 실행해 GitHub 화면에서 해당 조직 옆의 Authorize를 클릭하세요.',
    samlPartialResults: 'SAML SSO 제한으로 일부 비공개 리소스가 제외되었습니다(X-GitHub-SSO partial-results: {orgs}). 예상한 비공개 저장소가 보이지 않으면 connect_account({kind:"plugin", id:"cindy-github", reauthorize:true})로 조직 인증을 갱신하세요.',
    status403: '이 작업에 대한 권한이 없습니다(HTTP 403). 저장소 접근 권한과 인증 범위를 확인하세요. 계정의 다른 기능은 계속 사용할 수 있을 수 있습니다: {detail}',
    status404: '대상이 없거나 접근 권한이 없습니다(HTTP 404)',
    status422: 'GitHub가 요청 파라미터를 거부했습니다(HTTP 422): {detail}',
    status429: 'GitHub API 요청 한도에 도달했습니다(HTTP 429). 잠시 후 다시 시도하세요.',
    statusOther: 'GitHub API가 HTTP {status}를 반환했습니다: {detail}',
    graphqlError: 'GitHub GraphQL 오류: {detail}',
    graphqlNoData: 'GitHub GraphQL 응답에 data가 없습니다',
    spillSaved: '전체 결과를 세션 작업 디렉터리의 이 상대 경로에 기록했습니다. 파일 도구로 읽거나 스크립트에 넘기세요',
    spillFailedWithReason: '디스크에 기록하지 못했습니다({reason})',
    spillFailed: '디스크에 기록하지 못했습니다',
    truncated: '응답이 너무 커서 잘렸습니다. per_page / page로 페이지를 나누거나 범위가 더 좁은 작업(단건 get 등)을 사용하거나, 전체 JSON을 저장하려면 out_file을 명시적으로 전달하세요',
    truncatedAfterNote: '{note}. 응답이 너무 커서 잘렸습니다. per_page / page로 페이지를 나누거나 범위가 더 좁은 작업(단건 get 등)을 사용하세요',
    repoRequired: '저장소 단위 작업에는 owner와 repo를 명시적으로 전달해야 합니다(git 저장소에서 작업 중이면 메인 agent가 `git remote get-url origin`으로 알아내 전달할 수 있음)',
    saveDirRequired: '다운로드하려면 저장할 디렉터리가 필요합니다. 메인 agent가 ghost_call을 호출할 때 대상 디렉터리의 절대 경로를 최상위 save_dir 파라미터에 넣어야 합니다',
    downloadedTo: '{path}에 저장했습니다',
    required: '필수 파라미터: {fields}',
    requiredTreeEntries: '필수 파라미터: tree(항목 배열)',
    requiredThreadId: '필수 파라미터: thread_id(list_pull_request_review_threads로 확인 가능)',
    requiredRefExample: '필수 파라미터: ref(예: heads/main)',
    requiredNamesNonEmpty: '필수 파라미터: names(하나 이상)',
    requiredNamesArray: '필수 파라미터: names(배열, 비어 있어도 됨)',
    requiredLine: 'LINE 단위 댓글에는 line이 필요합니다',
    noDefaultBranch: '저장소 기본 브랜치를 가져오지 못했습니다',
    noStartSha: '시작 브랜치의 sha를 가져오지 못했습니다',
    noHeadSha: '브랜치 head sha를 가져오지 못했습니다',
    noBaseTree: 'head commit의 base tree를 가져오지 못해 진행을 중단했습니다(나머지 파일이 모두 사라지는 고아 tree 생성을 막기 위해)',
    filesEntryFields: 'files의 각 항목에는 path / content가 필요합니다',
    filesEncoding: 'files[].encoding은 utf-8 / base64만 허용합니다. 받은 값: {value}',
    overviewHint: 'category를 전달하면 해당 카테고리의 작업 상세를 볼 수 있습니다. 실행은 call_tool({name, args})로 합니다. 저장소 단위 작업에는 owner/repo를 명시적으로 전달해야 합니다.',
    categoryHint: '실행은 call_tool({name, args})로 합니다. 파라미터 표기: * = 필수, pp = per_page/page.',
    unknownCategory: '알 수 없는 카테고리: {category}(사용 가능: {available})',
    requiredName: '필수 파라미터: name(list_tools로 확인 가능)',
    briefScope: 'owner/repo 1~10개를 지정하세요. 날짜는 YYYY-MM-DD, 대리 등록 항목은 범위 내 owner/repo#번호 형식입니다. 읽기 전용이므로 out_file은 사용할 수 없습니다.',
    briefUnavailable: '기여 요약을 만들 수 없어 처리할 항목을 확인하지 못했습니다.',
    unknownOperation: '알 수 없는 작업: {name}. list_tools로 목록을 확인하세요(카테고리: {categories})',
    withOperationParams: '{error}\n이 작업의 파라미터: {params}',
    unknownTool: '알 수 없는 도구: {tool}',
    agentSettingsChanged: '설정이 방금 변경되었습니다. 다시 읽은 후 수정하세요.',
    agentSettingsNeedsUser: '{setting}: 자동 병합이나 커밋을 다시 써서 CI를 재시도하는 설정을 켜려면 GitHub 플러그인 설정에서 직접 확인해야 합니다. 변경된 내용은 없습니다.',
    agentSettingsModelMissing: '선택한 위치에서 {model}({provider})을 제공하지 않습니다. 변경된 내용은 없습니다. 사용 가능한 모델에서 다시 선택하세요.',
    agentSettingsModelUnverified: '모델 목록을 읽지 못해 선택한 모델을 확인할 수 없습니다. 변경된 내용은 없습니다. 나중에 다시 시도하세요.',
    agentSettingsGroupMissing: '스마트 라우팅 {group}을(를) 찾을 수 없습니다. 변경된 내용은 없습니다.',
    toolFailed: 'GitHub 도구 실행에 실패했습니다: {detail}',
    testFailedNotify: 'GitHub 연결 테스트에 실패했습니다: {detail}',
    testSucceededNotify: '연결되었습니다: @{login}',
    prAskTitle: 'PR을 만들까요?',
    prCommitOne: '커밋 1개',
    prCommitMany: '커밋 {count}개',
    prFileOne: '파일 1개',
    prFileMany: '파일 {count}개',
    prPublish: 'PR 만들기',
    prPublishDraft: '초안으로 만들기',
    prBusyPublish: '만드는 중…',
    prBusyDraft: '초안 만드는 중…',
    prBusyFollow: '시작하는 중…',
    prBusyPause: '일시 중지하는 중…',
    prBusyStop: '중지하는 중…',
    prBusyReady: '전환하는 중…',
    prBusyResume: '다시 시작하는 중…',
    prBusyMerge: '병합하는 중…',
    prPublishingTitle: 'PR을 만드는 중',
    prPublishingDraftTitle: '초안 PR을 만드는 중',
    prPublishingMeta: '생성이 완료되면 여기에 PR이 표시됩니다',
    prQueuedMeta: '대기열에 추가했습니다. 현재 응답이 끝나면 시작합니다',
    prStateOpen: '게시됨',
    prStateDraft: '초안',
    prStateUnverified: '상태 동기화 대기',
    prRefresh: '상태 새로 고침',
    prRateLimitPending: 'GitHub API 요청 한도에 도달해 상태를 아직 동기화하지 못했습니다. 잠시 후 새로 고치세요',
    prRateLimitPendingEta: 'GitHub API 요청 한도에 도달해 상태를 아직 동기화하지 못했습니다({eta}경 복구 예정). 잠시 후 새로 고치세요',
    prGraphqlDegraded: 'GitHub GraphQL 요청 한도에 도달해 기본 REST 정보로 표시하고 있습니다',
    prGraphqlDegradedEta: 'GitHub GraphQL 요청 한도에 도달했습니다({eta}경 복구 예정). 기본 REST 정보로 표시하고 있습니다',
    prNextUnverified: 'PR 카드를 동기화 대기 상태로 표시했습니다. 한도 복구 후 자동으로 갱신되거나 "상태 새로 고침"을 눌러 최신 상태와 팔로우를 이어갈 수 있습니다. 카드를 우회해 중복 일정을 만들지 마세요.',
    prFollowPaused: '팔로우 일시 중지됨',
    prStateFollowing: '팔로우 중',
    prStateMerged: '병합됨',
    prStateClosed: '닫힘',
    prFollowEnded: '팔로우 종료됨',
    prFollow: '병합까지 자동 팔로우',
    prFollowStarting: '팔로우 시작 중',
    prResumeFollow: '팔로우 재개',
    prFollowResuming: '팔로우 재개 중',
    prPauseFollow: '팔로우 일시 중지',
    prFollowPausing: '팔로우 일시 중지 중',
    prMarkReady: '정식 PR로 전환',
    prMerge: '병합',
    prMergeConfirm: '병합 확인',
    prMergeCancel: '취소',
    prMergePrompt: '커밋 {sha}을(를) {base}에 병합할까요?',
    prMergeMethod_merge: '병합 커밋 생성',
    prMergeMethod_squash: '스쿼시 후 병합',
    prMergeMethod_rebase: '리베이스 후 병합',
    prMergeMethod_merge_queue: '병합 대기열에 추가',
    prMergeChanged: '커밋, 대상 브랜치, 계정 또는 병합 가능 여부가 변경되었거나 확인되지 않아 병합을 요청하지 않았습니다.',
    prMergeRejected: '플랫폼에서 병합을 거부했습니다. 원본 사이트에서 상태를 확인하세요.',
    prMergeUnknown: '병합 결과를 확인할 수 없습니다. 상태를 확인하세요. 자동으로 재시도하지 않습니다.',
    prMergeRecheck: '상태 확인',
    prMarkingReady: '정식 PR로 전환 중',
    prCheckPermission: 'GitHub 플러그인의 자동화 실행 전 검사를 허용하세요.',
    prCheckAccess: 'GitHub 플러그인에서 PR을 읽지 못했습니다. 인증, 저장소 권한 및 네트워크를 확인하세요.',
    prScheduleFailed: '백그라운드 팔로우를 확인하지 못했습니다 ({detail})',
    prLegacyHookRepair: '이전 사전 실행 검사는 변경하지 않았습니다. 자동화 설정에서 제한 시간을 유지한 채 새 실행기로 변경하세요.',
    prFollowNeedsRepair: '팔로우 복구 필요',
    prFollowUnverified: '팔로우 미확인',
    prManualStopEntry: '일정 확인',
    prScheduleCustomGuidance: "이 팔로우는 사용자 지정 검사를 사용하며 카드에서 관리하지 않습니다. 자동화 설정에서 확인하세요 (ID: {id}).",
    prScheduleHookUnverifiedGuidance: '플러그인이 생성한 사전 실행 검사를 사용 중인지 확인할 수 없어 자동 중지하지 않았습니다. 자동화 설정에서 확인하세요 (ID: {id}).',
    prWakeRuleTruncated: "리뷰 스레드가 많아 일부 인라인 답글을 읽을 수 없습니다. 마지막으로 확인한 위치를 유지합니다.",
    prRepairSchedule: '자동화 ID: {id}. 아래 전체 명령을 선택하여 복사하세요:',
    prWakeRule: "알림 규칙: {rule}",
    prWakeRule_default: "기본",
    prWakeRule_author_replies: "작성자 답글 또는 @멘션",
    prWakeRule_final: "병합·닫힘 또는 @멘션",
    prWakeRule_custom: "사용자 지정",
    prWakeRuleFailed: "규칙 스크립트가 확인을 완료하지 못했습니다. 자동화 설정에서 확인하세요.",
    prWakeRuleSelf: "GitHub 계정이 PR 작성자이므로 작성자 답글 규칙을 사용할 수 없습니다.",
    prWakeRuleIdentity: "GitHub 계정과 PR 작성자를 확인할 수 없습니다. 로그인 후 다시 시도하세요.",
    prWakeRuleManual: "카드가 만든 팔로우가 아니거나 자동화에서 편집되었습니다. 자동화 설정에서 규칙을 바꾸세요.",
    prScheduleHookUnknown: '이 자동화가 플러그인이 생성한 사전 실행 검사를 사용 중인지 확인할 수 없습니다. 자동화 설정에서 확인하거나 중지하세요.',
    prReadyFailed: '정식 PR로 전환하지 못했습니다: {detail}',
    prReadyUnknown: '정식 PR로 전환됐는지 확실하지 않습니다. 다시 누르기 전에 GitHub에서 확인하세요',
    prSaveFailed: '카드 상태를 저장하지 못했습니다. 잠시 후 다시 시도하세요',
    prSettingsLater: '카드 설정을 읽지 못해 이름 변경과 팔로우 할 일은 다음 pr_card 호출 때 알려 드립니다',
    prSettingsReadFailed: "PR 팔로우 설정을 읽을 수 없습니다. 나중에 다시 시도하세요. 자동 팔로우 활성화 여부는 현재 알 수 없습니다.",
    prSettingsUnreadable: '카드 설정을 읽지 못해 아무것도 보내지 않았습니다. 잠시 후 다시 시도하세요',
    prCardRecordsUnreadable: 'PR 카드 기록을 일시적으로 읽을 수 없습니다. 나중에 이 작업에서 카드를 새로 고치세요. 새 팔로우를 만들지 마세요.',
    prFollowOtherTask: '이 PR의 자동화(ID: {id})는 다른 작업에 속합니다. 그 작업에서 계속하거나, 필요 없으면 자동화 설정에서 삭제한 뒤 이 카드를 새로 고치세요.',
    prOwnershipUnknown: 'PR 카드의 작업을 확인할 수 없습니다. 팔로우를 시작하기 전에 원래 작업에서 기존 카드를 새로 고치세요.',
    prOtherTask: '읽기 전용 PR 상태 카드가 표시되었습니다. 작업 링크는 카드 안에 있으므로 답변에 task_url을 반복하지 마세요. 이름 변경, 원래 카드 조작 또는 여기서 팔로우를 시작하지 마세요.',
    prReadOnly: '다른 작업에서 팔로우 중',
    prReadOnlyRemote: '{device}의 작업에서 팔로우 중',
    prOtherStarting: '다른 작업에서 팔로우 시작 중',
    prOtherStopping: '다른 작업에서 팔로우 중지 중',
    prOpenTask: '팔로우 작업 열기',
    prCardNotDelivered: '카드를 대화에 표시하지 못했습니다. 같은 card_id로 pr_card를 다시 호출하세요',
    prCardNotShown: '카드를 표시하지 못했습니다(예: IM 채널). 상태는 저장되었으며 팔로우 신청과 시작·중지 보고는 유효합니다',
    prThreadsTruncated: '리뷰 스레드가 너무 많아 모두 읽지 못했고 미해결 수를 확인할 수 없습니다',
    prHandedOffSaveFailed: '에이전트에게 전달했지만 카드 상태를 저장하지 못했습니다. 대화를 확인하고 다시 누르지 마세요',
    prStop: '중지',
    prStopping: '팔로우 중지 중',
    prSettings: 'PR 설정',
    prSettingsUnknown: '설정 상태가 알 수 없으며 다시 푸시 권한이 꺼졌는지 확인되지 않았습니다. 새로고침하여 확인하세요.',
    prRefreshSettings: 'PR 설정 새로고침',
    prCopyLink: '링크 복사',
    prHideSettings: 'PR 설정 닫기',
    prAutoRename: '만든 뒤 자동으로 이름 변경',
    prAutoRenameHint: '작업 제목을 #번호 짧은 주제로 바꿉니다',
    prAutoFollow: '만든 뒤 자동으로 팔로우',
    prAutoFollowHint: '백그라운드에서 CI와 리뷰 의견을 고치고 필요할 때만 알립니다',
    prCiRetry: 'CI 재실행 권한이 없으면 다시 푸시',
    prCiRetryScope: '이 컴퓨터의 모든 저장소 / PR에 공통 적용',
    prCiRetryHint: '일시적 장애와 재실행 권한 거부를 확인한 경우에만 전용 브랜치의 커밋 SHA를 바꾸고 안전 조건에 따라 다시 푸시합니다',
    prAutoArchive: '병합 후 자동 보관',
    prAutoArchiveHint: '병합된 카드를 보고 이 작업을 떠나면 보관합니다. 커밋하지 않은 변경이 있으면 남겨 둡니다',
    prAutoMergeActive: '통과 시 자동 병합 켜짐',
    prAutoMergeRepoActive: '저장소 자동 병합 켜짐',
    prAutoMergeGlobalActive: '전역 자동 병합 켜짐',
    prReadySilentActive: '병합 가능 시 무음 대기 켜짐',
    prReadySilentRepoActive: '저장소 병합 가능 시 무음 대기 켜짐',
    prReadySilentGlobalActive: '전역 병합 가능 시 무음 대기 켜짐',
    prReadyActionTitle: '병합 가능 시',
    prReadyActionMerge: '병합',
    prReadyActionNotify: '알림',
    prReadyActionSilent: '무음',
    prReadyActionMergeHint: 'CI·리뷰·규칙 통과 후 자동 병합',
    prReadyActionNotifyHint: 'CI·리뷰·규칙 통과 후 병합 알림 전송',
    prReadyActionSilentHint: '병합 가능 상태가 되어도 알리지 않고 대기(수정·지연 시 알림)',
    prAutoMergeDraftHint: '초안 PR에서는 사용할 수 없으며 정식 전환 후 사용 가능합니다',
    prAutoMergeIneligibleHint: '권한 또는 브랜치 규칙으로 자동 병합 불가',
    prAutoMergeGlobalConfirmText: "'병합'으로 설정하면 모든 저장소에서 추적 중인 PR이 병합 가능 시 자동 병합됩니다.",
    prAutoMergeGlobalConfirmBtn: '켜기 확인',
    prAutoMergeGlobalCancelBtn: '취소',
    prScopeLabel: '적용 범위',
    prScopePr: '이 PR',
    prScopePublish: '이번 게시',
    prScopeRepo: '이 저장소',
    prScopeGlobal: '모든 작업',
    prScopeHintPr: '#{number}에만 적용({repo}보다 우선)',
    prScopeHintPublish: '이번 게시에만 적용({repo}보다 우선)',
    prScopeHintRepo: '{repo}에 적용(모든 작업보다 우선)',
    prScopeHintGlobal: '개별 설정이 없는 모든 저장소와 PR의 기본값',
    prResetAll: '상속 복원 ({count})',
    prResetField: '"{name}" 상속으로 복원',
    prResetModelTask: '현재 작업 모델로 복원',
    prFollowModeTitle: '팔로우 위치',
    prFollowModeHint: '독립 작업에서 실행해 현재 대화를 막지 않습니다',
    prFollowModeCurrent: '현재 작업',
    prFollowModeIndependent: '독립 작업',
    prFollowModelShort: '팔로우 모델',
    prFollowModelTaskShort: '현재 작업의 모델 사용',
    prAutoMergeFailed: '자동 병합 정책을 저장하지 못했습니다. 잠시 후 다시 시도하세요',
    prAutoMergeActorUnknown: '현재 GitHub 계정이나 병합 권한을 확인할 수 없어 자동 병합을 켜지 않았습니다',
    prAutoMergeReconfirm: 'GitHub 계정이 변경되었거나 일치를 확인할 수 없어 자동 병합을 켜지 않았습니다(일반 추적은 유지됩니다). 현재 계정으로 다시 확인하세요',
    prAutoMergeNeedsFollow: 'PR 백그라운드 추적을 시작하고 확인한 후 자동 병합을 켜세요',
    prTodoDecoupleFollow: '{url} 팔로우를 전용 PR 작업으로 인계하세요(현재 작업의 직렬 대기열 차단 방지): cindy_helper send_to_session(use_worktree: true, 제목 "{title}")으로 pr 스킬 4절에 따라 팔로우를 설정·확인한 뒤 이 원본 카드를 새로 고쳐 읽기 전용 상태와 작업 링크를 표시하세요',
    prFollowPrompt: 'PR 스킬로 {url} 을(를) 추적합니다(백그라운드 라운드). {dir}/SKILL.md 를 읽고 섹션 5에 따라 진행하세요. PR 카드: {cardId}. 이 작업의 사용자 지시를 존중하고, 스킬 문서나 체커 출력이 영어라도 이 작업과 사용자의 언어로 응답 및 알림을 보내세요.',
    prPublishedFollowPrompt: 'PR 스킬로 {url} 을(를) 추적합니다(백그라운드 라운드). {dir}/SKILL.md 를 읽고 섹션 5에 따라 진행하세요. PR 카드: {cardId}. 이 작업은 이 PR을 게시했으며 이 PR 브랜치에 대한 일반 수정 커밋 및 푸시, 리뷰 코멘트에 대한 사실 기반 답글 작성, 처리되었거나 오래된 리뷰 스레드 해결 권한을 보유합니다(강제 푸시 및 병합 제외). 이 작업의 사용자 지시를 존중하고, 스킬 문서나 체커 출력이 영어라도 이 작업과 사용자의 언어로 응답 및 알림을 보내세요.',
    prDedicatedFollowPrompt: 'PR 스킬로 {url} 을(를) 추적합니다(백그라운드 라운드). {dir}/SKILL.md 를 읽고 섹션 5에 따라 진행하세요. 첫 실행 시 pr_card로 이 PR 카드를 이 작업으로 인수하세요. 이 작업의 사용자 지시를 존중하고, 스킬 문서나 체커 출력이 영어라도 이 작업과 사용자의 언어로 응답 및 알림을 보내세요.',
    prDedicatedPublishedFollowPrompt: 'PR 스킬로 {url} 을(를) 추적합니다(백그라운드 라운드). {dir}/SKILL.md 를 읽고 섹션 5에 따라 진행하세요. 첫 실행 시 pr_card로 이 PR 카드를 이 작업으로 인수하세요. 이 작업은 원래 게시 작업에서 분리되었으며 이 PR 브랜치에 대한 일반 수정 커밋 및 푸시, 리뷰 코멘트에 대한 사실 기반 답글 작성, 처리되었거나 오래된 리뷰 스레드 해결 권한을 상속합니다(강제 푸시 및 병합 제외). 이 작업의 사용자 지시를 존중하고, 스킬 문서나 체커 출력이 영어라도 이 작업과 사용자의 언어로 응답 및 알림을 보내세요.',
    // Persisted schedules use these exact pre-upgrade strings.
    prLegacyPublishedFollowPrompt: 'PR 스킬로 {url} 을(를) 추적합니다(백그라운드 라운드). {dir}/SKILL.md 를 읽고 섹션 5에 따라 진행하세요. PR 카드: {cardId}. 이 작업은 이 PR을 게시했으며 이 PR 브랜치에 대한 일반 수정 커밋 및 푸시 권한을 보유합니다(강제 푸시 및 병합 제외). 이 작업의 사용자 지시를 존중하고, 스킬 문서나 체커 출력이 영어라도 이 작업과 사용자의 언어로 응답 및 알림을 보내세요.',
    prLegacyDedicatedPublishedFollowPrompt: 'PR 스킬로 {url} 을(를) 추적합니다(백그라운드 라운드). {dir}/SKILL.md 를 읽고 섹션 5에 따라 진행하세요. 첫 실행 시 pr_card로 이 PR 카드를 이 작업으로 인수하세요. 이 작업은 원래 게시 작업에서 분리되었으며 이 PR 브랜치에 대한 일반 수정 커밋 및 푸시 권한을 상속합니다(강제 푸시 및 병합 제외). 이 작업의 사용자 지시를 존중하고, 스킬 문서나 체커 출력이 영어라도 이 작업과 사용자의 언어로 응답 및 알림을 보내세요.',
    prArchiveTask: '작업 보관',
    prTurnOn: '"{name}" 켜기',
    prFollowModelTask: '현재 작업 따르기',
    prChoiceCurrent: '{name} (현재)',
    prFollowModelChangeTo: '모델 변경 (현재: {name})',
    prEffortMinimal: '최소',
    prEffortLow: '낮음',
    prEffortMedium: '중간',
    prEffortHigh: '높음',
    prEffortXhigh: '매우 높음',
    prEffortMax: '최대',
    prFastMode: '빠름',
    prUltrafastMode: '초고속',
    prFollowModelFailed: '모델 선택을 열지 못했습니다: {detail}',
    prFollowModelFallback: '이 호스트는 연결된 작업에 플러그인 엔진 지정을 지원하지 않아 현재 작업의 모델로 팔로우를 시작했습니다',
    prTurnOff: '"{name}" 끄기',
    prCiPassed: 'CI 통과',
    prCiFailed: 'CI 실패',
    prCiRunning: 'CI 실행 중',
    prThreadsOpen: '처리할 리뷰 의견 {count}개',
    prThreadsNone: '처리할 리뷰 의견 없음',
    prMergeReady: '병합 가능',
    prMergeConflict: '충돌 있음',
    prMergeBehind: '{base} 동기화 필요',
    prMergeApproval: '승인 대기 중',
    prMergeChanges: '수정 요청됨',
    prMergeWaiting: '병합 대기 중',
    prMergeQueued: '병합 대기열에 있음',
    prHandoffFailed: '에이전트에게 전달하지 못했습니다. 대화에서 직접 말해 주세요',
    prHandoffUnknown: '에이전트에게 전달됐는지 확실하지 않습니다. 다시 누르기 전에 대화를 확인하세요',
    prSettingFailed: '저장 결과를 확인하지 못했습니다. 다시 조작하기 전에 현재 상태를 확인하세요.',
    prNeedRepo: 'repo(owner/repo 형식)가 필요합니다',
    prNeedHead: '확인 카드에는 head(변경이 있는 브랜치)가 필요합니다',
    prBadPr: 'pr은 GitHub PR URL이나 번호여야 합니다',
    prBadCardId: 'card_id가 올바르지 않습니다',
    prBadWorkingDir: 'working_dir는 로컬 디렉터리의 절대 경로여야 합니다',
    prCardNotFound: 'card_id에 해당하는 카드가 없어 새로 만들었습니다',
    prCardExpired: '이 PR 카드의 저장 상태가 만료되었습니다. 에이전트에게 카드 새로 고침을 요청하거나 GitHub에서 직접 작업하세요',
    prCardReadFailed: '지금 이 PR 카드의 상태를 읽을 수 없습니다. 잠시 후 다시 시도하세요',
    prMovedBelow: '최신 상태는 아래에 있습니다',
    prFetchFailed: 'PR 정보를 읽지 못했습니다({detail}). 알고 있는 정보로 카드를 표시합니다',
    prNextAsk: '카드를 표시했습니다. 사용자가 클릭하거나 대화에서 분명히 요청할 때까지 기다리고, 텍스트로 다시 묻지 마세요. 클릭은 이 플러그인이 보낸 메시지로 도착합니다. PR을 만든 뒤 card_id와 pr로 pr_card를 다시 호출하고, renamed / following에는 이미 완료한 작업만 넣으세요.',
    prNextApply: '카드 설정에 따라 PR을 만든 뒤 todo 항목을 처리해야 합니다. 아직 하지 않은 항목을 마친 뒤 card_id, renamed, following으로 pr_card를 호출하세요.',
    prNextUpdated: '카드를 업데이트했습니다.',
    prNextClaimed: '이 작업에서 팔로우를 확보했지만 백그라운드 팔로우는 아직 시작되지 않았습니다(auto_follow는 설정값일 뿐입니다). pr 스킬로 예약 작업을 만들고 실행 중인지 확인한 뒤 card_id와 following=true로 보고하세요. 팔로우하지 않기로 했다면 following=false로 확보를 해제하세요. 보고하거나 해제할 때까지 확보가 유지되며 카드에는 팔로우 시작 중으로 표시됩니다.',
    prNextFollowMissing: '예약 작업이 없습니다. follow_workflow로 번들 pr 스킬의 references/follow-up-setup.md를 읽으세요. 필요하면 먼저 팔로우를 확보하고 중복을 확인한 뒤 follow_schedule_setup의 preRunHook과 prTrigger로 만드세요. 검사 스크립트를 직접 쓰거나 트리거를 바꾸지 말고 change=any를 유지하세요. schedule_get으로 확인한 다음 card_id와 following=true로 보고하세요.',
    prNextFollowTrigger: '예약 작업을 찾았지만 트리거가 올바르지 않습니다. 이 PR 링크와 change=any를 지정하고 아래 번들 검사를 사용하거나, 삭제한 뒤 아래 설정으로 다시 만드세요. 검사 스크립트를 직접 쓰거나 예약 작업을 중복 생성하지 말고, schedule_get으로 확인한 다음 card_id와 following=true로 보고하세요.',
    prClaimExpired: '확보 후 {minutes}분 안에 팔로우가 시작되지 않아 팔로우하지 않는 상태로 되돌렸습니다',
    prTodoRename: '"{title}"을 "#번호 짧은 주제"로 요약하고 cindy_helper의 set_current_session_title로 현재 작업 이름을 변경하세요. 번호와 핵심 의미를 유지하고 PR·팔로우 등의 절차 접두사와 중복 설명은 빼며 전체 PR 제목을 그대로 복사하지 마세요',
    prTodoRenameTagGuard: '. 이름을 바꾸기 전에 cindy_helper의 get_task_tags로 현재 작업을 확인하고 이미 태그가 붙어 있으면 이름 변경을 건너뛰세요',
    prTodoFollow: 'pr 스킬로 {url} 백그라운드 팔로우 시작',
    prFollowWorkflowRead: 'entry와 checker는 플러그인 패키지 내 상대 경로입니다. 이 대화의 사용 가능한 Skills에서 같은 namespace의 cindy-github 플러그인 pr 스킬을 찾고, 표시된 실제 파일 경로에서 SKILL.md를 읽으세요. checker는 해당 스킬 디렉터리의 scripts/pr-heartbeat-gate.mjs입니다.',
    prFollowWorkflowFallback: 'ghost_manual이 매뉴얼 미선언만 보고해도 위 진입점에서 번들 스킬과 팔로우 검사기를 읽으세요. 작업 대상 저장소를 검색하거나 대체 팔로우 스크립트를 새로 작성·복사·인라인 구현하지 마세요. 스킬 진입점을 사용할 수 없으면 구체적인 부족 사항을 보고하세요. 이 응답은 읽기 위치만 제공하며 팔로우나 병합을 허가하지 않습니다.',
    prClickPublish: '사용자가 PR 카드에서 "PR 만들기"를 눌렀습니다. pr 스킬에 따라 지금 커밋·푸시하고 이 PR을 리뷰 가능한 상태로 만드세요. 만든 뒤 이벤트의 settings에 따라 이름 변경과 팔로우를 처리하고, card_id로 pr_card를 호출해 카드를 업데이트하세요.',
    prClickPublishDraft: '사용자가 PR 카드에서 "초안으로 만들기"를 눌렀습니다. pr 스킬에 따라 지금 커밋·푸시하고 초안 PR을 만드세요. 만든 뒤 이벤트의 settings에 따라 이름 변경을 처리하고, card_id로 pr_card를 호출해 카드를 업데이트하세요.',
    prClickFollow: '사용자가 PR 카드에서 "병합까지 자동 팔로우"를 눌렀습니다. pr 스킬의 4절에 따라 {url} 팔로우를 시작하고 담당 작업과 일정을 확인한 뒤 card_id와 following=true로 pr_card를 호출하세요. 기존 실패도 인계받아 4절의 첫 확인에 따라 담당 작업에서 처리·보고하거나 구체적인 장애물을 설명하세요. GitHub의 새 이벤트를 기다리기만 하지 마세요.',
    prReadyFollow: '사용자가 PR 카드에서 초안을 정식 PR로 전환했고, 카드 설정은 만든 뒤 자동 팔로우입니다. pr 스킬의 4절에 따라 {url} 팔로우를 시작하고 담당 작업과 일정을 확인한 뒤 card_id와 following=true로 pr_card를 호출하세요. 기존 실패도 인계받아 4절의 첫 확인에 따라 담당 작업에서 처리·보고하거나 구체적인 장애물을 설명하세요. GitHub의 새 이벤트를 기다리기만 하지 마세요.',
    prClickOpenTask: "사용자가 이전 버전 카드의 작업 진입점을 눌렀습니다. 답변에 Markdown 링크 [팔로우 작업 열기]({url}) 하나만 표시하세요. 이동 요청일 뿐이므로 팔로우 시작·중지·이전, 이름·카드 변경 또는 일정 생성을 하지 마세요.",
    prClickResume: '사용자가 PR 카드에서 "팔로우 재개"를 눌렀습니다. ID {id}가 현재 작업에서 일시 중지된 {url}의 플러그인 팔로우 일정인지 정확한 확인 명령과 함께 검증하세요. 재개 후 실행을 확인한 뒤 card_id와 following=true로 pr_card를 호출하세요. 확인할 수 없다면 변경하지 마세요.',
    prClickPause: '사용자가 PR 카드에서 "팔로우 일시 중지"를 눌렀습니다. schedule_list로 현재 작업의 {url} 플러그인 팔로우 일정이 하나뿐인지 확인한 뒤 schedule_get으로 대상 작업과 정확한 플러그인 확인 명령을 대조하세요. schedule_pause만 호출하고 삭제하거나 다시 만들지 마세요. schedule_get으로 같은 일정이 paused인지 확인한 뒤 card_id와 paused_schedule_id를 사용해 pr_card를 호출하세요. following은 전달하지 마세요. 확인할 수 없다면 일정을 변경하거나 성공했다고 보고하지 마세요.',
  },
};

/** 按指定或当前宿主语言取文案,{name} 占位一次性替换(替换值不会再被展开)。 */
function tForLocale(locale, key, vars) {
  var table = MESSAGES[locale] || MESSAGES[LOCALE_FALLBACK];
  var text = Object.prototype.hasOwnProperty.call(table, key) ? table[key] : MESSAGES[LOCALE_FALLBACK][key];
  return String(text).replace(/\{(\w+)\}/g, function (match, name) {
    return vars && Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match;
  });
}

function t(key, vars) {
  return tForLocale(currentLocale(), key, vars);
}

/** 缺参报错:fields 是稳定参数名(不翻译),如 'issue_number / body'。 */
function need(fields) {
  return t('required', { fields: fields });
}

/* ── 基础工具 ───────────────────────────────────────────────────────── */

function fail(message) {
  return { ok: false, message: message };
}

function qs(params) {
  var parts = [];
  for (var k in params) {
    if (!Object.prototype.hasOwnProperty.call(params, k)) continue;
    var v = params[k];
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) {
      for (var i = 0; i < v.length; i++) parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v[i])));
    } else {
      parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v)));
    }
  }
  return parts.length ? '?' + parts.join('&') : '';
}

/** 分页参数透传(GitHub 通用 per_page / page)。 */
function pg(a) {
  return { per_page: a.per_page, page: a.page };
}

/** path 里的多段路径逐段编码(get_contents 等 path 含 / 的场景)。 */
function encPath(p) {
  return String(p)
    .split('/')
    .map(function (seg) { return encodeURIComponent(seg); })
    .join('/');
}

/** HTTP 状态 → 人话(401 到这里 = token 没填或已失效)。 */
function classifyStatus(status, bodySnippet) {
  if (status === 401) return t('status401');
  if (status === 403) {
    if (bodySnippet && bodySnippet.indexOf('rate limit') >= 0) return t('status403RateLimit');
    return t('status403', { detail: bodySnippet });
  }
  if (status === 404) return t('status404');
  if (status === 422) return t('status422', { detail: bodySnippet });
  if (status === 429) return t('status429');
  return t('statusOther', { status: status, detail: bodySnippet });
}

var SAML_ORG_LOGIN_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/;
var SAML_BODY_URL_RE = /https:\/\/github\.com\/orgs\/([a-zA-Z0-9-]+)\/sso\?authorization_request=[A-Za-z0-9_=-]+/;
var SAML_BODY_ORG_RE = /The ['"]([a-zA-Z0-9-]+)['"] organization has enabled or enforced SAML SSO/i;

function safeSamlOrg(value) {
  if (typeof value !== 'string') return '';
  var s = value.trim();
  return SAML_ORG_LOGIN_RE.test(s) ? s : '';
}

function parseSamlUrl(raw) {
  if (typeof raw !== 'string') return null;
  var m = /^https:\/\/github\.com\/orgs\/([a-zA-Z0-9-]+)\/sso(?:\?authorization_request=[A-Za-z0-9_=-]+)?$/.exec(raw.trim());
  if (!m) return null;
  var org = safeSamlOrg(m[1]);
  if (!org) return null;
  return { org: org, url: m[0] };
}

/**
 * 解析 GitHub SAML SSO 响应头（X-GitHub-SSO）与完整错误体（截断前），
 * 确保 authorization_request 链接不被 300 字截断破坏，同时兼容尚未透传该头的旧宿主。
 */
function parseSamlSso(headers, rawBody) {
  var header = headerValue(headers, 'x-github-sso');
  var org = '';
  var url = '';
  var required = false;
  if (header) {
    var parts = String(header).split(';').map(function (p) { return p.trim(); }).filter(Boolean);
    var kind = parts[0] ? parts[0].toLowerCase() : '';
    if (kind === 'required') {
      required = true;
      for (var i = 1; i < parts.length; i++) {
        var eq = parts[i].indexOf('=');
        if (eq < 0) continue;
        if (parts[i].slice(0, eq).trim().toLowerCase() === 'url') {
          var parsedHeaderUrl = parseSamlUrl(parts[i].slice(eq + 1));
          if (parsedHeaderUrl) {
            org = parsedHeaderUrl.org;
            url = parsedHeaderUrl.url;
          }
        }
      }
    } else if (kind === 'partial-results') {
      var orgs = [];
      for (var j = 1; j < parts.length; j++) {
        var peq = parts[j].indexOf('=');
        if (peq < 0) continue;
        if (parts[j].slice(0, peq).trim().toLowerCase() === 'organizations') {
          parts[j].slice(peq + 1).split(',').forEach(function (item) {
            var clean = item.trim();
            if (clean) orgs.push(clean);
          });
        }
      }
      if (orgs.length > 0) return { kind: 'partial-results', organizations: orgs };
    }
  }
  if (typeof rawBody === 'string' && rawBody) {
    var bodyHasSaml = /organization SAML enforcement|enabled or enforced SAML SSO/i.test(rawBody);
    if (required || bodyHasSaml) {
      required = true;
      if (!url) {
        var urlMatch = SAML_BODY_URL_RE.exec(rawBody);
        if (urlMatch) {
          url = urlMatch[0];
          if (!org) org = safeSamlOrg(urlMatch[1]);
        }
      }
      if (!org) {
        var orgMatch = SAML_BODY_ORG_RE.exec(rawBody);
        if (orgMatch) org = safeSamlOrg(orgMatch[1]);
      }
    }
  }
  if (!required) return null;
  return { kind: 'required', org: org, url: url };
}

function formatSamlSsoError(saml) {
  if (saml && saml.org && saml.url) {
    return t('status403SamlSso', { org: saml.org, url: saml.url });
  }
  if (saml && saml.org) {
    return t('status403SamlSsoNoUrl', { org: saml.org });
  }
  return t('status403SamlSsoGeneric');
}

/* ── 限流感知、分桶共享退避、条件 ETag 与慢变合并策略 TTL 缓存 ── */

var ETAG_CACHE_MAX = 200;
var etagCache = new Map();
var PR_MERGE_POLICY_TTL_MS = 5 * 60 * 1000;
var PR_MERGE_POLICY_NEGATIVE_TTL_MS = 60 * 1000;
var PR_MERGE_POLICY_CACHE_MAX = 128;
var PR_RULESET_BYPASS_TTL_MS = 5 * 60 * 1000;
var PR_RULESET_BYPASS_NEGATIVE_TTL_MS = 60 * 1000;
var PR_RULESET_BYPASS_CACHE_MAX = 128;
// 慢变仓库/目标分支合并策略与 UPDATE ruleset 豁免的有界短 TTL 内存缓存与 single-flight 去重表。
// 所有合并确认/执行路径（readPrMergeStatus）显式传 freshMergePolicy: true 绕过本缓存。
var prMergePolicyCache = new Map();
var prMergePolicyInflight = new Map();
var prRulesetBypassCache = new Map();
var prRulesetBypassInflight = new Map();
var authCacheGen = 0;
var repoCacheGen = 0;
var cacheSeq = 0;
var observedAuthActor = { id: null, login: null };
var SHARED_RL_CACHE_TTL_MS = 5000;
var DEFAULT_RL_BACKOFF_MS = 60 * 1000;
var MAX_RL_BACKOFF_MS = 2 * 60 * 60 * 1000;
var LOW_QUOTA_THRESHOLD = 100;
var bucketRateLimit = {
  graphql: { until: 0, remaining: null, limit: null, resetAt: 0 },
  rest: { until: 0, remaining: null, limit: null, resetAt: 0 },
};
var lastSharedRlSyncAt = 0;

function headerValue(headers, name) {
  if (!headers || typeof headers !== 'object') return null;
  var lower = String(name).toLowerCase();
  for (var k in headers) {
    if (!Object.prototype.hasOwnProperty.call(headers, k)) continue;
    if (String(k).toLowerCase() === lower) {
      var val = headers[k];
      if (val === undefined || val === null) return null;
      return Array.isArray(val) ? String(val[0]) : String(val);
    }
  }
  return null;
}

function parseRetryAfterHeader(raw, now) {
  if (!raw) return null;
  var trimmed = String(raw).trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    var sec = Number(trimmed);
    return Number.isFinite(sec) && sec > 0 ? now + sec * 1000 : null;
  }
  var parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) && parsed > now ? parsed : null;
}

function parseRateLimitMeta(headers, fallbackBucket, now) {
  var resource = (headerValue(headers, 'x-ratelimit-resource') || '').trim().toLowerCase();
  var bucket = resource === 'graphql' ? 'graphql' : resource === 'core' ? 'rest' : (fallbackBucket === 'graphql' ? 'graphql' : 'rest');
  var rawRemaining = headerValue(headers, 'x-ratelimit-remaining');
  var rawLimit = headerValue(headers, 'x-ratelimit-limit');
  var rawReset = headerValue(headers, 'x-ratelimit-reset');
  var remaining = rawRemaining !== null && /^\d+$/.test(rawRemaining.trim()) ? Number(rawRemaining.trim()) : null;
  var limit = rawLimit !== null && /^\d+$/.test(rawLimit.trim()) ? Number(rawLimit.trim()) : null;
  var resetSec = rawReset !== null && /^\d+$/.test(rawReset.trim()) ? Number(rawReset.trim()) : null;
  var resetAt = resetSec && resetSec > 0 ? Math.min(resetSec * 1000, now + MAX_RL_BACKOFF_MS) : 0;
  var retryAfter = parseRetryAfterHeader(headerValue(headers, 'retry-after'), now);
  if (retryAfter) retryAfter = Math.min(retryAfter, now + MAX_RL_BACKOFF_MS);
  var retryAt = null;
  if (retryAfter && remaining !== 0) {
    retryAt = retryAfter;
  } else {
    var primaryReset = resetAt > now && (remaining === 0 || remaining === null) ? resetAt : 0;
    var best = Math.max(retryAfter || 0, primaryReset);
    if (best > now) retryAt = best;
  }
  return { bucket: bucket, remaining: remaining, limit: limit, resetAt: resetAt, retryAt: retryAt };
}

function formatRateLimitEta(resetAt) {
  var ts = Number(resetAt);
  if (!Number.isFinite(ts) || ts <= 0) return '';
  try {
    var d = new Date(ts);
    var hh = String(d.getHours()).padStart(2, '0');
    var mm = String(d.getMinutes()).padStart(2, '0');
    return hh + ':' + mm;
  } catch (e) {
    return '';
  }
}

function formatRateLimitNote(resetAt) {
  var eta = formatRateLimitEta(resetAt);
  return eta ? t('prRateLimitPendingEta', { eta: eta }) : t('prRateLimitPending');
}

function formatGraphqlDegradedNote(resetAt) {
  var eta = formatRateLimitEta(resetAt);
  return eta ? t('prGraphqlDegradedEta', { eta: eta }) : t('prGraphqlDegraded');
}

function activeBucketRateLimitUntil(bucket, now) {
  var entry = bucketRateLimit[bucket === 'rest' ? 'rest' : 'graphql'];
  if (!entry || !entry.until || entry.until <= now) return 0;
  return entry.until;
}

function isBucketQuotaLow(bucket, now) {
  var entry = bucketRateLimit[bucket === 'rest' ? 'rest' : 'graphql'];
  if (!entry) return false;
  if (entry.until > now) return true;
  if (entry.remaining === null || !entry.resetAt || entry.resetAt <= now) return false;
  return entry.remaining <= LOW_QUOTA_THRESHOLD;
}

function syncSharedRateLimitToDisk(bucket, entry, summary) {
  if (!cindy.node || typeof cindy.node.request !== 'function') return;
  try {
    Promise.resolve(cindy.node.request({
      method: 'recordRateLimitState',
      params: {
        bucket: bucket,
        until: entry.until || 0,
        ...(entry.remaining !== null ? { remaining: entry.remaining } : {}),
        ...(entry.limit !== null ? { limit: entry.limit } : {}),
        ...(entry.resetAt > 0 ? { resetAt: entry.resetAt } : {}),
        reportedBy: 'cindy-github',
        ...(summary ? { summary: summary } : {}),
      },
    })).catch(function () {});
  } catch (e) {}
}

async function syncSharedRateLimitFromDisk(now) {
  if (!cindy.node || typeof cindy.node.request !== 'function') return;
  if (now - lastSharedRlSyncAt < SHARED_RL_CACHE_TTL_MS) return;
  lastSharedRlSyncAt = now;
  try {
    var resp = await cindy.node.request({ method: 'readRateLimitState' });
    var state = resp && resp.ok && resp.result;
    if (!state || typeof state !== 'object') return;
    var buckets = state.buckets && typeof state.buckets === 'object' ? state.buckets : {};
    ['graphql', 'rest'].forEach(function (name) {
      var ext = buckets[name];
      if (!ext || typeof ext !== 'object') return;
      var cur = bucketRateLimit[name];
      var extUntil = Number(ext.until) || 0;
      if (extUntil > now && extUntil > cur.until) cur.until = Math.min(extUntil, now + MAX_RL_BACKOFF_MS);
      var extReset = Number(ext.resetAt) || 0;
      if (extReset > now && typeof ext.remaining === 'number' && (!cur.resetAt || extReset >= cur.resetAt)) {
        cur.remaining = ext.remaining;
        if (typeof ext.limit === 'number') cur.limit = ext.limit;
        cur.resetAt = Math.min(extReset, now + MAX_RL_BACKOFF_MS);
      }
    });
  } catch (e) {}
}

function observeRateLimit(meta, rateLimited, summary, now) {
  if (!meta) return;
  var cur = bucketRateLimit[meta.bucket];
  if (!cur) return;
  var prevLow = isBucketQuotaLow(meta.bucket, now);
  if (meta.remaining !== null) cur.remaining = meta.remaining;
  if (meta.limit !== null) cur.limit = meta.limit;
  if (meta.resetAt > now) cur.resetAt = meta.resetAt;
  var becameExhausted = false;
  if (rateLimited && meta.retryAt && meta.retryAt > now) {
    if (meta.retryAt > cur.until) {
      cur.until = meta.retryAt;
      becameExhausted = true;
    }
  } else if (meta.remaining === 0 && meta.resetAt > now) {
    if (meta.resetAt > cur.until) {
      cur.until = meta.resetAt;
      becameExhausted = true;
    }
  }
  var nowLow = isBucketQuotaLow(meta.bucket, now);
  if (becameExhausted || (!prevLow && nowLow)) {
    syncSharedRateLimitToDisk(meta.bucket, cur, summary);
  }
}

function putEtagCache(key, entry) {
  var existing = etagCache.get(key);
  if (existing && existing.gen === entry.gen &&
      existing.repoGen === entry.repoGen &&
      typeof existing.seq === 'number' && typeof entry.seq === 'number' &&
      existing.seq > entry.seq) {
    return;
  }
  etagCache.delete(key);
  while (etagCache.size >= ETAG_CACHE_MAX) {
    etagCache.delete(etagCache.keys().next().value);
  }
  etagCache.set(key, entry);
}

function getLruTtlEntry(map, key, now) {
  var entry = map.get(key);
  if (!entry) return null;
  if (entry.gen !== authCacheGen || now >= entry.expiresAt) {
    map.delete(key);
    return null;
  }
  map.delete(key);
  map.set(key, entry);
  return entry;
}

function putLruTtlEntry(map, maxEntries, key, entry) {
  var existing = map.get(key);
  if (existing && existing.gen === entry.gen &&
      existing.repoGen === entry.repoGen &&
      typeof existing.seq === 'number' && typeof entry.seq === 'number' &&
      existing.seq > entry.seq) {
    return;
  }
  map.delete(key);
  while (map.size >= maxEntries) {
    map.delete(map.keys().next().value);
  }
  map.set(key, entry);
}

function invalidateOlderInflight(map, key, startSeq) {
  var existing = map.get(key);
  if (existing && existing.startSeq < startSeq) {
    existing.invalidated = true;
    map.delete(key);
  }
}

/** 凭证变更、401/403/SAML 或检测到账号切换时，立即作废全部鉴权相关缓存并递增代次阻止在途旧结果回填。 */
function invalidateAuthCaches() {
  authCacheGen += 1;
  repoCacheGen += 1;
  observedAuthActor = { id: null, login: null };
  etagCache.clear();
  prMergePolicyCache.clear();
  prRulesetBypassCache.clear();
  prMergePolicyInflight.forEach(function (entry) { entry.invalidated = true; });
  prMergePolicyInflight.clear();
  prRulesetBypassInflight.forEach(function (entry) { entry.invalidated = true; });
  prRulesetBypassInflight.clear();
}

/** 合并或入队被拒绝时，立即作废该仓库的合并策略、ruleset 豁免与 ruleset ETag 缓存。 */
function invalidateRepoMergeCaches(repo) {
  if (typeof repo !== 'string') return;
  var trimmed = repo.trim();
  var slash = trimmed.indexOf('/');
  if (slash <= 0 || slash >= trimmed.length - 1) return;
  repoCacheGen += 1;
  var repoKey = trimmed.toLowerCase();
  var prefix = repoKey + '\0';
  Array.from(prMergePolicyCache.keys()).forEach(function (k) {
    if (k.startsWith(prefix)) prMergePolicyCache.delete(k);
  });
  Array.from(prMergePolicyInflight.entries()).forEach(function (pair) {
    if (pair[0].startsWith(prefix)) {
      pair[1].invalidated = true;
      prMergePolicyInflight.delete(pair[0]);
    }
  });
  Array.from(prRulesetBypassCache.keys()).forEach(function (k) {
    if (k.startsWith(prefix)) prRulesetBypassCache.delete(k);
  });
  Array.from(prRulesetBypassInflight.entries()).forEach(function (pair) {
    if (pair[0].startsWith(prefix)) {
      pair[1].invalidated = true;
      prRulesetBypassInflight.delete(pair[0]);
    }
  });
  var owner = trimmed.slice(0, slash);
  var name = trimmed.slice(slash + 1);
  var rulesetUrlPrefix = (API + '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(name) + '/rulesets/').toLowerCase();
  Array.from(etagCache.keys()).forEach(function (url) {
    if (typeof url === 'string' && url.toLowerCase().startsWith(rulesetUrlPrefix)) etagCache.delete(url);
  });
}

function observeAuthViewer(rawId, rawLogin) {
  var id = typeof rawId === 'string' && rawId.trim() ? rawId.trim() : null;
  var login = typeof rawLogin === 'string' && rawLogin.trim() ? rawLogin.trim().toLowerCase() : null;
  if (!id && !login) return false;
  var changed = Boolean(
    (id && observedAuthActor.id && observedAuthActor.id !== id) ||
    (login && observedAuthActor.login && observedAuthActor.login !== login)
  );
  if (changed) {
    invalidateAuthCaches();
  }
  if (id) observedAuthActor.id = id;
  if (login) observedAuthActor.login = login;
  return changed;
}

/**
 * 统一的 GitHub REST 调用。凭证由主机注入,这里只管 URL / 方法 / 体。
 * 成功 { data, status, headers, rateLimitMeta },失败 { err, status, rateLimited, rateLimitBucket, retryAt }。
 */
async function api(opts) {
  var method = opts.method || 'GET';
  var useEtag = opts.etagCache === true && method === 'GET';
  var bypassEtagRead = opts.bypassEtagRead === true;
  var requestAuthGen = authCacheGen;
  var requestRepoGen = repoCacheGen;
  var requestSeq = useEtag ? ++cacheSeq : 0;
  var cached = useEtag && !bypassEtagRead ? etagCache.get(opts.url) : null;
  var req = {
    url: opts.url,
    method: method,
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  };
  if (opts.callId != null) req.callId = opts.callId;
  if (cached && cached.etag) {
    req.headers['If-None-Match'] = cached.etag;
  }
  if (opts.body !== undefined) {
    req.headers['Content-Type'] = 'application/json';
    req.body = JSON.stringify(opts.body);
  }
  var r = await cindy.fetch(req);
  var authStale = requestAuthGen !== authCacheGen;
  if (!r.ok) return authStale ? { err: r.message, authStale: true } : { err: r.message };
  var now = Date.now();
  var fallbackBucket = opts.rateLimitBucket || (opts.url === API + '/graphql' ? 'graphql' : 'rest');
  var meta = parseRateLimitMeta(r.headers, fallbackBucket, now);
  if (useEtag && r.status === 304 && cached) {
    if (!authStale && requestRepoGen === repoCacheGen) {
      putEtagCache(opts.url, {
        etag: cached.etag,
        data: cached.data,
        gen: requestAuthGen,
        repoGen: requestRepoGen,
        seq: requestSeq,
      });
    }
    var notModOut = { data: cached.data, status: 200, headers: r.headers || {}, notModified: true, rateLimitMeta: meta };
    if (authStale) notModOut.authStale = true;
    return notModOut;
  }
  var data = null;
  if (r.body) {
    try {
      data = JSON.parse(r.body);
    } catch (e) {
      data = r.body;
    }
  }
  if (r.status < 200 || r.status >= 300) {
    var saml = r.status === 403 ? parseSamlSso(r.headers, typeof r.body === 'string' ? r.body : '') : null;
    if (saml && saml.kind === 'required') {
      invalidateAuthCaches();
      if (!opts.memoryOnly) observeRateLimit(meta, false, null, now);
      return {
        err: formatSamlSsoError(saml),
        status: r.status,
        samlSso: saml,
        rateLimited: false,
        rateLimitBucket: meta.bucket,
        retryAt: null,
        authStale: true,
      };
    }
    var snippet = typeof r.body === 'string' ? r.body.slice(0, 300) : '';
    if (r.status === 403 && opts.url === API + '/graphql' && (meta.limit === 0 ||
        (meta.limit === null && /authenticated requests get a higher rate limit/i.test(snippet)))) {
      invalidateAuthCaches();
      return { err: t('status401'), status: r.status, rateLimited: false, rateLimitBucket: meta.bucket, retryAt: null, authStale: true };
    }
    var rateLimited = r.status === 429 ||
      (r.status === 403 && (/rate limit/i.test(snippet) || meta.remaining === 0 || Boolean(meta.retryAt)));
    if (r.status === 401 || (r.status === 403 && !rateLimited)) {
      invalidateAuthCaches();
    }
    if (rateLimited && !meta.retryAt) meta.retryAt = now + DEFAULT_RL_BACKOFF_MS;
    if (!opts.memoryOnly) observeRateLimit(meta, rateLimited, rateLimited ? classifyStatus(r.status, snippet) : null, now);
    var errOut = {
      err: classifyStatus(r.status, snippet),
      status: r.status,
      rateLimited: rateLimited,
      rateLimitBucket: meta.bucket,
      retryAt: meta.retryAt,
    };
    if (opts.memoryOnly) errOut.rateLimitMeta = meta;
    if (authStale || requestAuthGen !== authCacheGen) errOut.authStale = true;
    return errOut;
  }
  if (!opts.memoryOnly) observeRateLimit(meta, false, null, now);
  if (useEtag && !authStale && requestRepoGen === repoCacheGen) {
    var etag = headerValue(r.headers, 'etag');
    if (etag && data !== null && typeof data === 'object') {
      putEtagCache(opts.url, {
        etag: etag,
        data: data,
        gen: requestAuthGen,
        repoGen: requestRepoGen,
        seq: requestSeq,
      });
    }
  }
  if (opts.url === API + '/user' && !authStale && data && typeof data === 'object') {
    observeAuthViewer(data.node_id || null, data.login || null);
  }
  var partialSso = parseSamlSso(r.headers, null);
  var out = { data: data, status: r.status, headers: r.headers || {}, rateLimitMeta: meta };
  // A partial response is incomplete even if the SSO header omits organization IDs.
  if (opts.memoryOnly && /^\s*(partial-results|required)\b/i.test(headerValue(r.headers, 'x-github-sso'))) out.partialAccess = true;
  if (authStale) out.authStale = true;
  if (partialSso && partialSso.kind === 'partial-results' && partialSso.organizations.length > 0) {
    out.ssoPartialOrgs = partialSso.organizations;
  }
  return out;
}

/** GraphQL 调用(github.com 固定 /graphql;errors 非空视为失败)。 */
async function gql(query, variables, callId, memoryOnly) {
  var requestAuthGen = authCacheGen;
  var r = await api({ url: API + '/graphql', method: 'POST', body: { query: query, variables: variables || {} }, callId: callId, rateLimitBucket: 'graphql', memoryOnly: memoryOnly });
  if (r.err) {
    var gqlErr = {
      err: r.err,
      status: r.status,
      retryable: isTransientPrRead(r.status),
      rateLimited: Boolean(r.rateLimited),
      rateLimitBucket: r.rateLimitBucket || 'graphql',
      retryAt: r.retryAt || null,
    };
    if (memoryOnly) gqlErr.rateLimitMeta = r.rateLimitMeta;
    if (r.authStale || requestAuthGen !== authCacheGen) gqlErr.authStale = true;
    return gqlErr;
  }
  var d = r.data;
  if (d && Array.isArray(d.errors) && d.errors.length) {
    // errors 加上 data 是 GraphQL 允许的部分成功:data 里有内容时写操作可能已执行,不能当作确定拒绝。
    var hasData = d.data !== null && typeof d.data === 'object' &&
      Object.keys(d.data).some(function (k) { return d.data[k] !== null; });
    // Without data it is still not proof the write did not happen: a resolver can fail after the change was
    // made. Only errors GitHub raises before running a mutation (access, missing object, invalid input) count.
    var beforeRun = d.errors.every(function (e) {
      return e && typeof e === 'object' && /^(FORBIDDEN|NOT_FOUND|UNPROCESSABLE|INSUFFICIENT_SCOPES|VALIDATION|BAD_USER_INPUT|UNAUTHENTICATED)$/.test(String(e.type || (e.extensions && e.extensions.code) || ''));
    });
    var isGraphqlRateLimit = d.errors.some(function (e) {
      if (!e || typeof e !== 'object') return false;
      var kind = String(e.type || (e.extensions && e.extensions.code) || '').toUpperCase();
      var code = String(e.code || '').toLowerCase();
      return kind === 'RATE_LIMITED' || kind === 'RATE_LIMIT' || code === 'graphql_rate_limit' ||
        /rate limit/i.test(String(e.message || ''));
    });
    var samlGql = d.errors.some(function (e) {
      if (!e || typeof e !== 'object') return false;
      var msg = String(e.message || '');
      var kind = String(e.type || (e.extensions && e.extensions.code) || '').toUpperCase();
      return (!kind || kind === 'FORBIDDEN') && /organization SAML enforcement|enabled or enforced SAML SSO/i.test(msg);
    }) ? parseSamlSso(r.headers, d.errors.map(function (e) { return e && e.message ? String(e.message) : ''; }).join('\n')) : null;
    var isAuthError = Boolean(samlGql && samlGql.kind === 'required') ||
      (!isGraphqlRateLimit && d.errors.some(function (e) {
        if (!e || typeof e !== 'object') return false;
        var kind = String(e.type || (e.extensions && e.extensions.code) || '').toUpperCase();
        return kind === 'UNAUTHENTICATED' || kind === 'FORBIDDEN' || kind === 'INSUFFICIENT_SCOPES';
      }));
    if (isAuthError) {
      invalidateAuthCaches();
    }
    var errText = samlGql && samlGql.kind === 'required'
      ? formatSamlSsoError(samlGql)
      : t('graphqlError', { detail: JSON.stringify(d.errors).slice(0, 500) });
    var retryAt = null;
    if (isGraphqlRateLimit) {
      var now = Date.now();
      var meta = r.rateLimitMeta || { bucket: 'graphql', remaining: null, limit: null, resetAt: 0 };
      retryAt = meta.retryAt || now + DEFAULT_RL_BACKOFF_MS;
      if (!memoryOnly) observeRateLimit(Object.assign({}, meta, { retryAt: retryAt }), true, errText, now);
    }
    var failure = {
      err: errText,
      rejected: !hasData && beforeRun,
      rateLimited: isGraphqlRateLimit,
      rateLimitBucket: isGraphqlRateLimit ? 'graphql' : undefined,
      retryAt: retryAt,
    };
    if (hasData) failure.data = d.data;
    // An INTERNAL error can spend the final request just like a successful page.
    if (memoryOnly) failure.rateLimitMeta = r.rateLimitMeta;
    if (memoryOnly && isAuthError && (samlGql || d.errors.some(e =>
        /^(FORBIDDEN|INSUFFICIENT_SCOPES)$/i.test(e?.type || e?.extensions?.code)))) failure.accessDenied = true;
    if (r.authStale || requestAuthGen !== authCacheGen) failure.authStale = true;
    return failure;
  }
  if (!d || d.data === undefined || (memoryOnly && d.data === null)) {
    var noData = { err: t('graphqlNoData') };
    if (memoryOnly) noData.rateLimitMeta = r.rateLimitMeta;
    if (r.authStale || requestAuthGen !== authCacheGen) noData.authStale = true;
    return noData;
  }
  var authStale = Boolean(r.authStale) || requestAuthGen !== authCacheGen;
  var viewerSwitched = false;
  if (!authStale && d.data && d.data.viewer && typeof d.data.viewer === 'object') {
    viewerSwitched = observeAuthViewer(d.data.viewer.id, d.data.viewer.login);
  }
  var gqlOut = { data: d.data, effectiveAuthGen: authCacheGen };
  if (memoryOnly) {
    gqlOut.rateLimitMeta = r.rateLimitMeta;
    if (r.partialAccess || r.ssoPartialOrgs) gqlOut.partialAccess = true;
  }
  if (authStale) gqlOut.authStale = true;
  if (viewerSwitched) gqlOut.viewerSwitched = true;
  return gqlOut;
}

/**
 * 瘦身:GitHub 响应约一半体量是 API 链接字段,对 LLM 无用——递归剥掉 url /
 * *_url 与 gravatar_id。保留三个有真实用途的链接:html_url(人看的页面)、
 * download_url / browser_download_url(get_contents 大文件与 release 资产的
 * 下载地址,剥了操作自述就成空话)。raw=true 时跳过。
 */
var SLIM_KEEP_URLS = { html_url: 1, download_url: 1, browser_download_url: 1 };

function slim(value) {
  if (Array.isArray(value)) return value.map(slim);
  if (value && typeof value === 'object') {
    var out = {};
    for (var k in value) {
      if (!Object.prototype.hasOwnProperty.call(value, k)) continue;
      if (k === 'gravatar_id') continue;
      if (k === 'url' || (k.length > 4 && k.slice(-4) === '_url' && !SLIM_KEEP_URLS[k])) continue;
      out[k] = slim(value[k]);
    }
    return out;
  }
  return value;
}

/**
 * 交卷:默认瘦身;仅在调用方显式传 out_file 时经 fs 槽把完整 JSON 写进会话
 * 工作目录并返回文件路径(写盘跟随会话权限模式,被拒/失败/远程工作区时回落)。
 * 未传 out_file 且超长时不自动写工作目录(避免在只读查询时静默污染 Git 工作区),
 * 直接返回截断预览与分页/显式 out_file 提示。
 */
async function deliver(data, raw, outFile, callId, ssoPartialOrgs) {
  var payload = raw ? data : slim(data === undefined ? null : data);
  var text = JSON.stringify(payload === undefined ? null : payload);
  var targetFile = typeof outFile === 'string' && outFile.trim() ? outFile.trim() : null;
  var withSsoNotice = function (res) {
    if (Array.isArray(ssoPartialOrgs) && ssoPartialOrgs.length > 0) {
      res.saml_sso_partial_organizations = ssoPartialOrgs;
      res.saml_sso_partial_notice = t('samlPartialResults', { orgs: ssoPartialOrgs.join(', ') });
    }
    return { ok: true, result: res };
  };
  if (!targetFile && text.length <= RESULT_MAX_CHARS) return withSsoNotice({ data: payload });
  var spillNote = null;
  if (targetFile) {
    if (callId) {
      var w = await cindy.send({
        type: 'fs-request', op: 'write', root: 'workdir',
        path: targetFile, content: text, callId: callId,
      });
      if (w && w.ok) {
        return withSsoNotice({
          saved_to: w.path,
          bytes: w.bytes,
          hint: t('spillSaved'),
        });
      }
      spillNote = w && w.message ? t('spillFailedWithReason', { reason: w.message }) : t('spillFailed');
    } else {
      spillNote = t('spillFailed');
    }
  }
  if (text.length <= RESULT_MAX_CHARS) {
    // 点名 out_file 但写盘被拒/失败,体量本身不超:内联交卷并如实附注。
    return withSsoNotice({ data: payload, note: spillNote });
  }
  return withSsoNotice({
    truncated: true,
    total_chars: text.length,
    hint: spillNote ? t('truncatedAfterNote', { note: spillNote }) : t('truncated'),
    preview: text.slice(0, RESULT_MAX_CHARS),
  });
}

/** repo 级操作的 owner/repo 校验与 base 拼装。 */
function repoBase(a) {
  if (!a.owner || !a.repo) {
    return { err: t('repoRequired') };
  }
  return { base: API + '/repos/' + encodeURIComponent(a.owner) + '/' + encodeURIComponent(a.repo) };
}

/** 下载 zip(Actions 产物 / 日志)到用户目录:须 save_dir 票据。 */
async function downloadZip(url, a, callId, suggestedName) {
  if (!a.save_deposit || !a.save_deposit.token) {
    return { err: t('saveDirRequired') };
  }
  var r = await cindy.fetch({
    url: url,
    as: 'file',
    saveTo: { token: a.save_deposit.token, filename: a.filename || suggestedName },
    timeoutMs: 300000,
    callId: callId,
  });
  if (!r.ok) return { err: r.message };
  if (!r.file) {
    var samlZip = r.status === 403 ? parseSamlSso(r.headers, typeof r.body === 'string' ? r.body : '') : null;
    if (samlZip && samlZip.kind === 'required') return { err: formatSamlSsoError(samlZip) };
    var snippet = typeof r.body === 'string' ? r.body.slice(0, 300) : '';
    return { err: classifyStatus(r.status, snippet) };
  }
  return {
    result: {
      downloaded: true,
      dir_name: a.save_deposit.dir_name,
      file_name: r.file.file_name,
      bytes: r.file.bytes,
      note: t('downloadedTo', { path: a.save_deposit.dir_name + '/' + r.file.file_name }),
    },
  };
}

/* ── 操作目录 ───────────────────────────────────────────────────────────
 * 每个操作:{ cat, desc, params(参数说明,给 list_tools 与纠错回显), run }。
 * run(a, callId) 返回 { err } | { data } | { result }(result = 已定型交卷体)。
 * 参数记法:* = 必填;[repo] = owner 与 repo 成对必填;pp = per_page?/page?。
 * ──────────────────────────────────────────────────────────────────── */

var REPO_DOC = 'owner*:string, repo*:string({{pairRequired}})';
var PP_DOC = 'per_page?:1-100, page?:int';

var CATEGORIES = {
  issues: 'issue 与评论 / label / assignee / 子 issue',
  pulls: 'PR 全生命周期:创建 / 文件与 commit / review 与行评 / 线程 / 合并',
  repo: '仓库元数据 / 分支 / 文件内容读写 / 协作者 / topics / 建仓',
  meta: '当前用户与 GraphQL 逃生口',
  events: '用户 / org / 仓库事件流',
  commits: 'commit 列表 / 详情 / 比较 / check runs',
  search: '全站搜索:仓库 / issue / commit / 代码 / 用户',
  users: '用户资料 / org / 可访问仓库',
  actions: 'GitHub Actions:workflow / run / job / artifact / 日志下载',
  releases: 'release 与资产',
  notifications: '通知',
  orgs: 'org 成员 / 团队',
  gists: 'gist',
  git_data: '底层 git 对象:ref / tree / commit / 原子多文件提交',
  reactions: 'issue / 评论 / 行评 reaction',
};

var OPS = {};

function op(name, cat, desc, params, run) {
  OPS[name] = { cat: cat, desc: desc, params: params, run: run };
}

/* ── issues(14) ────────────────────────────────────────────────────── */

op('list_issues', 'issues', '列 issue(注意 PR 也会出现在结果里,带 pull_request 字段)',
  REPO_DOC + ', state?:open|closed|all, labels?:string({{commaSeparated}}), sort?:created|updated|comments, direction?:asc|desc, ' + PP_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    return api({ url: r.base + '/issues' + qs({ state: a.state, labels: a.labels, sort: a.sort, direction: a.direction, per_page: a.per_page, page: a.page }), callId: c });
  });

op('get_issue', 'issues', '读单条 issue', REPO_DOC + ', issue_number*:int',
  async function (a, c, memoryOnly) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.issue_number) return { err: need('issue_number') };
    return api({ url: r.base + '/issues/' + a.issue_number, callId: c, memoryOnly: memoryOnly });
  });

op('create_issue', 'issues', '建 issue(写操作,内容先给用户确认)',
  REPO_DOC + ', title*:string, body?:string, labels?:string[], assignees?:string[]',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.title) return { err: need('title') };
    return api({ url: r.base + '/issues', method: 'POST', body: { title: a.title, body: a.body, labels: a.labels, assignees: a.assignees }, callId: c });
  });

op('list_issue_comments', 'issues', '列 issue/PR 的评论', REPO_DOC + ', issue_number*:int',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.issue_number) return { err: need('issue_number') };
    return api({ url: r.base + '/issues/' + a.issue_number + '/comments?per_page=100', callId: c });
  });

op('add_issue_comment', 'issues', '给 issue/PR 加评论(写操作)', REPO_DOC + ', issue_number*:int, body*:string',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.issue_number || !a.body) return { err: need('issue_number / body') };
    return api({ url: r.base + '/issues/' + a.issue_number + '/comments', method: 'POST', body: { body: a.body }, callId: c });
  });

op('update_issue_labels', 'issues', '增量增删 label(先读现有再合并写回)',
  REPO_DOC + ', issue_number*:int, add_labels?:string[], remove_labels?:string[]',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.issue_number) return { err: need('issue_number') };
    var cur = await api({ url: r.base + '/issues/' + a.issue_number, callId: c });
    if (cur.err) return cur;
    var names = {};
    var labels = (cur.data && cur.data.labels) || [];
    for (var i = 0; i < labels.length; i++) names[typeof labels[i] === 'string' ? labels[i] : labels[i].name] = 1;
    (a.add_labels || []).forEach(function (n) { names[n] = 1; });
    (a.remove_labels || []).forEach(function (n) { delete names[n]; });
    return api({ url: r.base + '/issues/' + a.issue_number, method: 'PATCH', body: { labels: Object.keys(names) }, callId: c });
  });

op('update_issue', 'issues', '改 issue(标题/正文/开关/label/assignee;写操作)',
  REPO_DOC + ', issue_number*:int, title?, body?, state?:open|closed, state_reason?:completed|not_planned|reopened, labels?:string[], assignees?:string[]',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.issue_number) return { err: need('issue_number') };
    return api({
      url: r.base + '/issues/' + a.issue_number, method: 'PATCH',
      body: { title: a.title, body: a.body, state: a.state, state_reason: a.state_reason, labels: a.labels, assignees: a.assignees },
      callId: c,
    });
  });

op('add_issue_assignees', 'issues', '加 assignee', REPO_DOC + ', issue_number*:int, assignees*:string[]',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.issue_number || !Array.isArray(a.assignees) || !a.assignees.length) return { err: need('issue_number / assignees') };
    return api({ url: r.base + '/issues/' + a.issue_number + '/assignees', method: 'POST', body: { assignees: a.assignees }, callId: c });
  });

op('remove_issue_assignees', 'issues', '移除 assignee', REPO_DOC + ', issue_number*:int, assignees*:string[]',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.issue_number || !Array.isArray(a.assignees) || !a.assignees.length) return { err: need('issue_number / assignees') };
    return api({ url: r.base + '/issues/' + a.issue_number + '/assignees', method: 'DELETE', body: { assignees: a.assignees }, callId: c });
  });

op('add_issue_labels', 'issues', '加 label(不动现有的)', REPO_DOC + ', issue_number*:int, labels*:string[]',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.issue_number || !Array.isArray(a.labels) || !a.labels.length) return { err: need('issue_number / labels') };
    return api({ url: r.base + '/issues/' + a.issue_number + '/labels', method: 'POST', body: { labels: a.labels }, callId: c });
  });

op('remove_issue_label', 'issues', '删单个 label', REPO_DOC + ', issue_number*:int, name*:string',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.issue_number || !a.name) return { err: need('issue_number / name') };
    return api({ url: r.base + '/issues/' + a.issue_number + '/labels/' + encodeURIComponent(a.name), method: 'DELETE', callId: c });
  });

op('get_label', 'issues', '取仓库里单个 label 定义', REPO_DOC + ', name*:string',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.name) return { err: need('name') };
    return api({ url: r.base + '/labels/' + encodeURIComponent(a.name), callId: c });
  });

op('list_sub_issues', 'issues', '列子 issue', REPO_DOC + ', issue_number*:int, ' + PP_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.issue_number) return { err: need('issue_number') };
    return api({ url: r.base + '/issues/' + a.issue_number + '/sub_issues' + qs(pg(a)), callId: c });
  });

op('add_sub_issue', 'issues', '挂子 issue(sub_issue_id 是 issue 的全局 id,不是 number)',
  REPO_DOC + ', issue_number*:int, sub_issue_id*:int, replace_parent?:bool',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.issue_number || !a.sub_issue_id) return { err: need('issue_number / sub_issue_id') };
    return api({ url: r.base + '/issues/' + a.issue_number + '/sub_issues', method: 'POST', body: { sub_issue_id: a.sub_issue_id, replace_parent: a.replace_parent }, callId: c });
  });

/* ── pulls(25) ─────────────────────────────────────────────────────── */

op('list_pull_requests', 'pulls', '列 PR',
  REPO_DOC + ', state?:open|closed|all, base?:string, head?:string, sort?:created|updated|popularity|long-running, direction?, ' + PP_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    return api({ url: r.base + '/pulls' + qs({ state: a.state, base: a.base, head: a.head, sort: a.sort, direction: a.direction, per_page: a.per_page, page: a.page }), callId: c });
  });

op('get_pull_request', 'pulls', '读单条 PR(含 merged / draft / mergeable 状态)', REPO_DOC + ', pr_number*:int',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.pr_number) return { err: need('pr_number') };
    return api({ url: r.base + '/pulls/' + a.pr_number, callId: c });
  });

op('create_pull_request', 'pulls', '建 PR(写操作;跨 fork 的 head 写 "owner:branch")',
  REPO_DOC + ', title*:string, head*:string, base*:string, body?:string, draft?:bool',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.title || !a.head || !a.base) return { err: need('title / head / base') };
    return api({ url: r.base + '/pulls', method: 'POST', body: { title: a.title, head: a.head, base: a.base, body: a.body, draft: a.draft }, callId: c });
  });

op('list_pull_request_files', 'pulls', '列 PR 变更文件(含 patch,大 PR 记得分页)',
  REPO_DOC + ', pr_number*:int, per_page?:1-100({{default100}}), page?',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.pr_number) return { err: need('pr_number') };
    return api({ url: r.base + '/pulls/' + a.pr_number + '/files' + qs({ per_page: a.per_page || 100, page: a.page }), callId: c });
  });

op('list_pull_request_commits', 'pulls', '列 PR 的 commit', REPO_DOC + ', pr_number*:int, per_page?({{default100}}), page?',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.pr_number) return { err: need('pr_number') };
    return api({ url: r.base + '/pulls/' + a.pr_number + '/commits' + qs({ per_page: a.per_page || 100, page: a.page }), callId: c });
  });

op('list_pull_request_reviews', 'pulls', '列 review(approve / request_changes / comment;node_id 供 pending review 行评用)',
  REPO_DOC + ', pr_number*:int',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.pr_number) return { err: need('pr_number') };
    return api({ url: r.base + '/pulls/' + a.pr_number + '/reviews?per_page=100', callId: c });
  });

op('list_pull_request_review_comments', 'pulls', '列 inline 代码评论', REPO_DOC + ', pr_number*:int',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.pr_number) return { err: need('pr_number') };
    return api({ url: r.base + '/pulls/' + a.pr_number + '/comments?per_page=100', callId: c });
  });

op('merge_pull_request', 'pulls', '合并 PR(写操作,先给用户确认)',
  REPO_DOC + ', pr_number*:int, merge_method?:merge|squash|rebase, commit_title?, commit_message?, sha?:string({{headCheck}})',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.pr_number) return { err: need('pr_number') };
    var res = await api({
      url: r.base + '/pulls/' + a.pr_number + '/merge', method: 'PUT',
      body: { commit_title: a.commit_title, commit_message: a.commit_message, sha: a.sha, merge_method: a.merge_method },
      callId: c,
    });
    if ((res.data && res.data.merged === false) || (res.err && /^(400|401|403|404|405|409|422)$/.test(String(res.status || '')))) {
      invalidateRepoMergeCaches(a.owner + '/' + a.repo);
    }
    return res;
  });

op('update_pull_request', 'pulls', '改 PR(标题/正文/开关/base;写操作)',
  REPO_DOC + ', pr_number*:int, title?, body?, state?:open|closed, base?:string',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.pr_number) return { err: need('pr_number') };
    return api({ url: r.base + '/pulls/' + a.pr_number, method: 'PATCH', body: { title: a.title, body: a.body, state: a.state, base: a.base }, callId: c });
  });

op('create_pull_request_review', 'pulls', '一次性提交 review(可带 inline comments;写操作)',
  REPO_DOC + ', pr_number*:int, event*:APPROVE|REQUEST_CHANGES|COMMENT, body?, commit_id?, comments?:[{path*, line?, side?:LEFT|RIGHT, position?, body*}]',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.pr_number || !a.event) return { err: need('pr_number / event') };
    return api({
      url: r.base + '/pulls/' + a.pr_number + '/reviews', method: 'POST',
      body: { event: a.event, body: a.body, commit_id: a.commit_id, comments: a.comments },
      callId: c,
    });
  });

op('create_pull_request_review_comment', 'pulls', '建单条 inline 评论(写操作)',
  REPO_DOC + ', pr_number*:int, body*, commit_id*, path*, line*:int, side?:LEFT|RIGHT, start_line?:int, start_side?',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.pr_number || !a.body || !a.commit_id || !a.path || !a.line) return { err: need('pr_number / body / commit_id / path / line') };
    return api({
      url: r.base + '/pulls/' + a.pr_number + '/comments', method: 'POST',
      body: { body: a.body, commit_id: a.commit_id, path: a.path, line: a.line, side: a.side, start_line: a.start_line, start_side: a.start_side },
      callId: c,
    });
  });

op('reply_pull_request_review_comment', 'pulls', '回复某条 inline 评论(自动定位线程根)',
  REPO_DOC + ', pr_number*:int, comment_id*:int, body*:string',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.pr_number || !a.comment_id || !a.body) return { err: need('pr_number / comment_id / body') };
    var got = await api({ url: r.base + '/pulls/comments/' + a.comment_id, callId: c });
    if (got.err) return got;
    var rootId = (got.data && got.data.in_reply_to_id) || a.comment_id;
    return api({ url: r.base + '/pulls/' + a.pr_number + '/comments/' + rootId + '/replies', method: 'POST', body: { body: a.body }, callId: c });
  });

op('request_pull_request_reviewers', 'pulls', '请求 reviewer', REPO_DOC + ', pr_number*:int, reviewers?:string[], team_reviewers?:string[]',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.pr_number) return { err: need('pr_number') };
    return api({ url: r.base + '/pulls/' + a.pr_number + '/requested_reviewers', method: 'POST', body: { reviewers: a.reviewers, team_reviewers: a.team_reviewers }, callId: c });
  });

op('remove_pull_request_reviewers', 'pulls', '移除已请求的 reviewer', REPO_DOC + ', pr_number*:int, reviewers?:string[], team_reviewers?:string[]',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.pr_number) return { err: need('pr_number') };
    return api({ url: r.base + '/pulls/' + a.pr_number + '/requested_reviewers', method: 'DELETE', body: { reviewers: a.reviewers, team_reviewers: a.team_reviewers }, callId: c });
  });

op('list_pull_request_requested_reviewers', 'pulls', '列已请求还没 review 的 reviewer', REPO_DOC + ', pr_number*:int',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.pr_number) return { err: need('pr_number') };
    return api({ url: r.base + '/pulls/' + a.pr_number + '/requested_reviewers', callId: c });
  });

op('create_pending_pull_request_review', 'pulls', '开一个 pending review(之后用 add_pending_pull_request_review_comment 攒行评,最后 submit)',
  REPO_DOC + ', pr_number*:int, body?, commit_id?',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.pr_number) return { err: need('pr_number') };
    return api({ url: r.base + '/pulls/' + a.pr_number + '/reviews', method: 'POST', body: { body: a.body, commit_id: a.commit_id }, callId: c });
  });

op('add_pending_pull_request_review_comment', 'pulls', '往 pending review 加 inline 评论(GraphQL;review_node_id 是 review 的 node_id,PRR_ 开头)',
  REPO_DOC + ', review_node_id*:string, body*, path*, line*:int, side?:LEFT|RIGHT, start_line?, start_side?, subject_type?:LINE|FILE',
  async function (a, c) {
    if (!a.review_node_id || !a.body || !a.path) return { err: need('review_node_id / body / path') };
    if (a.subject_type !== 'FILE' && !a.line) return { err: t('requiredLine') };
    var input = {
      pullRequestReviewId: a.review_node_id,
      body: a.body,
      path: a.path,
    };
    if (a.subject_type) input.subjectType = a.subject_type;
    if (a.line) input.line = a.line;
    if (a.side) input.side = a.side;
    if (a.start_line) input.startLine = a.start_line;
    if (a.start_side) input.startSide = a.start_side;
    return gql(
      'mutation($input: AddPullRequestReviewThreadInput!) { addPullRequestReviewThread(input: $input) { thread { id } } }',
      { input: input }, c,
    );
  });

op('submit_pending_pull_request_review', 'pulls', '提交 pending review(写操作)',
  REPO_DOC + ', pr_number*:int, review_id*:int, event*:APPROVE|REQUEST_CHANGES|COMMENT, body?',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.pr_number || !a.review_id || !a.event) return { err: need('pr_number / review_id / event') };
    return api({ url: r.base + '/pulls/' + a.pr_number + '/reviews/' + a.review_id + '/events', method: 'POST', body: { event: a.event, body: a.body }, callId: c });
  });

op('delete_pending_pull_request_review', 'pulls', '删 pending review', REPO_DOC + ', pr_number*:int, review_id*:int',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.pr_number || !a.review_id) return { err: need('pr_number / review_id') };
    return api({ url: r.base + '/pulls/' + a.pr_number + '/reviews/' + a.review_id, method: 'DELETE', callId: c });
  });

op('dismiss_pull_request_review', 'pulls', 'dismiss 一条已提交的 review(写操作)',
  REPO_DOC + ', pr_number*:int, review_id*:int, message*:string',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.pr_number || !a.review_id || !a.message) return { err: need('pr_number / review_id / message') };
    return api({ url: r.base + '/pulls/' + a.pr_number + '/reviews/' + a.review_id + '/dismissals', method: 'PUT', body: { message: a.message }, callId: c });
  });

op('list_pull_request_review_threads', 'pulls', '列 review 线程(GraphQL;含 resolved/outdated、path/line、每线程前 50 条评论、分页 cursor)',
  REPO_DOC + ', pr_number*:int, first?:int({{default50Max100}}), after?:string({{previousEndCursor}})',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.pr_number) return { err: need('pr_number') };
    var first = Math.min(100, Math.max(1, a.first || 50));
    var out = await gql(
      'query($owner: String!, $repo: String!, $number: Int!, $first: Int!, $after: String) {' +
      ' repository(owner: $owner, name: $repo) { pullRequest(number: $number) {' +
      '  reviewThreads(first: $first, after: $after) {' +
      '   pageInfo { hasNextPage endCursor }' +
      '   nodes { id isResolved isOutdated path line startLine diffSide' +
      '    comments(first: 50) { totalCount nodes { id databaseId author { login } body createdAt url } } } } } } }',
      { owner: a.owner, repo: a.repo, number: a.pr_number, first: first, after: a.after || null }, c,
    );
    if (out.err) return out;
    var repo = out.data && out.data.repository;
    var pr = repo && repo.pullRequest;
    if (!pr) return { err: t('status404') };
    return { data: pr.reviewThreads };
  });

op('resolve_review_thread', 'pulls', 'resolve 一条 review 线程(GraphQL;thread_id 是 PRRT_ 开头的 node id)', 'thread_id*:string',
  async function (a, c) {
    if (!a.thread_id) return { err: t('requiredThreadId') };
    return gql('mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { id isResolved } } }', { id: a.thread_id }, c);
  });

op('unresolve_review_thread', 'pulls', 'unresolve 一条 review 线程(GraphQL)', 'thread_id*:string',
  async function (a, c) {
    if (!a.thread_id) return { err: need('thread_id') };
    return gql('mutation($id: ID!) { unresolveReviewThread(input: { threadId: $id }) { thread { id isResolved } } }', { id: a.thread_id }, c);
  });

op('update_pull_request_branch', 'pulls', '把 base 最新代码合入 PR head 分支(202 受理)',
  REPO_DOC + ', pr_number*:int, expected_head_sha?:string',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.pr_number) return { err: need('pr_number') };
    var out = await api({ url: r.base + '/pulls/' + a.pr_number + '/update-branch', method: 'PUT', body: a.expected_head_sha ? { expected_head_sha: a.expected_head_sha } : {}, callId: c });
    if (out.err) return out;
    return { data: out.data || { updated: true } };
  });

op('request_copilot_review', 'pulls', '把 Copilot bot 加为 reviewer', REPO_DOC + ', pr_number*:int',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.pr_number) return { err: need('pr_number') };
    return api({
      url: r.base + '/pulls/' + a.pr_number + '/requested_reviewers', method: 'POST',
      body: { reviewers: ['copilot-pull-request-reviewer[bot]'] }, callId: c,
    });
  });

/* ── repo(22) ──────────────────────────────────────────────────────── */

op('list_branches', 'repo', '列分支(单页 100)', REPO_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    return api({ url: r.base + '/branches?per_page=100', callId: c });
  });

op('list_labels', 'repo', '列仓库 label(单页 100)', REPO_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    return api({ url: r.base + '/labels?per_page=100', callId: c });
  });

op('ensure_labels', 'repo', '确保 label 存在(缺的按默认色创建,已有的跳过)', REPO_DOC + ', names*:string[]',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!Array.isArray(a.names) || !a.names.length) return { err: t('requiredNamesNonEmpty') };
    var cur = await api({ url: r.base + '/labels?per_page=100', callId: c });
    if (cur.err) return cur;
    var have = {};
    (cur.data || []).forEach(function (l) { have[l.name] = 1; });
    var created = [];
    for (var i = 0; i < a.names.length; i++) {
      var n = a.names[i];
      if (have[n]) continue;
      var made = await api({ url: r.base + '/labels', method: 'POST', body: { name: n, color: '428BCA' }, callId: c });
      // 422 = 并发下已存在,视同成功跳过;其它错误如实反馈。
      if (made.err && made.err.indexOf('422') < 0) return made;
      if (!made.err) created.push(n);
    }
    return { data: { ensured: a.names, created: created } };
  });

op('get_repo', 'repo', '仓库元信息(默认分支/可见性/权限等)', REPO_DOC,
  async function (a, c, memoryOnly) {
    var r = repoBase(a); if (r.err) return r;
    return api({ url: r.base, callId: c, memoryOnly: memoryOnly });
  });

op('list_tags', 'repo', '列 tag', REPO_DOC + ', ' + PP_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    return api({ url: r.base + '/tags' + qs(pg(a)), callId: c });
  });

op('get_readme', 'repo', '读 README(content 为 base64)', REPO_DOC + ', ref?:string',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    return api({ url: r.base + '/readme' + qs({ ref: a.ref }), callId: c });
  });

op('list_deployments', 'repo', '列 deployment', REPO_DOC + ', sha?, ref?, task?, environment?, ' + PP_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    return api({ url: r.base + '/deployments' + qs({ sha: a.sha, ref: a.ref, task: a.task, environment: a.environment, per_page: a.per_page, page: a.page }), callId: c });
  });

op('get_contents', 'repo', '读文件内容(base64)或目录列表;大文件(>1MB)只回 download_url 元数据',
  REPO_DOC + ', path?:string({{defaultRepoRoot}}), ref?:string',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    return api({ url: r.base + '/contents/' + (a.path ? encPath(a.path) : '') + qs({ ref: a.ref }), callId: c });
  });

op('list_repo_topics', 'repo', '列 topics', REPO_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    return api({ url: r.base + '/topics', callId: c });
  });

op('replace_repo_topics', 'repo', '整表替换 topics(写操作,传空数组=清空)', REPO_DOC + ', names*:string[]({{emptyArrayAllowed}})',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!Array.isArray(a.names)) return { err: t('requiredNamesArray') };
    return api({ url: r.base + '/topics', method: 'PUT', body: { names: a.names }, callId: c });
  });

op('list_repo_contributors', 'repo', '列贡献者', REPO_DOC + ', anon?:bool, ' + PP_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    return api({ url: r.base + '/contributors' + qs({ anon: a.anon, per_page: a.per_page, page: a.page }), callId: c });
  });

op('list_repo_languages', 'repo', '语言字节统计', REPO_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    return api({ url: r.base + '/languages', callId: c });
  });

op('list_stargazers', 'repo', '列 star 用户', REPO_DOC + ', ' + PP_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    return api({ url: r.base + '/stargazers' + qs(pg(a)), callId: c });
  });

op('list_forks', 'repo', '列 fork', REPO_DOC + ', sort?:newest|oldest|stargazers|watchers, ' + PP_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    return api({ url: r.base + '/forks' + qs({ sort: a.sort, per_page: a.per_page, page: a.page }), callId: c });
  });

op('create_fork', 'repo', 'fork 仓库(写操作)', REPO_DOC + ', organization?, name?, default_branch_only?:bool',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    return api({ url: r.base + '/forks', method: 'POST', body: { organization: a.organization, name: a.name, default_branch_only: a.default_branch_only }, callId: c });
  });

op('list_repo_collaborators', 'repo', '列协作者', REPO_DOC + ', affiliation?:outside|direct|all, permission?:pull|triage|push|maintain|admin, ' + PP_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    return api({ url: r.base + '/collaborators' + qs({ affiliation: a.affiliation, permission: a.permission, per_page: a.per_page, page: a.page }), callId: c });
  });

op('list_repo_hooks', 'repo', '列 webhook(单页 100)', REPO_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    return api({ url: r.base + '/hooks?per_page=100', callId: c });
  });

op('list_branch_protection', 'repo', '读分支保护设置(未保护返回 404)', REPO_DOC + ', branch*:string',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.branch) return { err: need('branch') };
    return api({ url: r.base + '/branches/' + encodeURIComponent(a.branch) + '/protection', callId: c });
  });

op('create_or_update_file_contents', 'repo', '建/改单文件(content 必须是 base64;改文件必须带当前 blob sha;写操作)',
  REPO_DOC + ', path*, message*, content*:base64, sha?({{requiredWhenUpdating}}), branch?, committer?:{name*,email*}, author?:{name*,email*}',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.path || !a.message || !a.content) return { err: need('path / message / content(base64)') };
    return api({
      url: r.base + '/contents/' + encPath(a.path), method: 'PUT',
      body: { message: a.message, content: a.content, sha: a.sha, branch: a.branch, committer: a.committer, author: a.author },
      callId: c,
    });
  });

op('delete_file', 'repo', '删单文件(必须带当前 blob sha;写操作)',
  REPO_DOC + ', path*, message*, sha*, branch?, committer?, author?',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.path || !a.message || !a.sha) return { err: need('path / message / sha') };
    return api({
      url: r.base + '/contents/' + encPath(a.path), method: 'DELETE',
      body: { message: a.message, sha: a.sha, branch: a.branch, committer: a.committer, author: a.author },
      callId: c,
    });
  });

op('create_repository', 'repo', '建仓库(写操作;org 参数存在时建在该 org 下)',
  'name*, description?, private?:bool, auto_init?:bool, org?, homepage?, has_issues?, has_projects?, has_wiki?, gitignore_template?, license_template?',
  async function (a, c) {
    if (!a.name) return { err: need('name') };
    var body = {
      name: a.name, description: a.description, private: a.private, auto_init: a.auto_init,
      homepage: a.homepage, has_issues: a.has_issues, has_projects: a.has_projects, has_wiki: a.has_wiki,
      gitignore_template: a.gitignore_template, license_template: a.license_template,
    };
    var url = a.org ? API + '/orgs/' + encodeURIComponent(a.org) + '/repos' : API + '/user/repos';
    return api({ url: url, method: 'POST', body: body, callId: c });
  });

op('get_tag', 'repo', '取 tag 的 ref 对象', REPO_DOC + ', tag*:string',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.tag) return { err: need('tag') };
    // 与 get_ref/create_branch 同口径用 encPath:tag 名带 / 时逐段编码才打得到。
    return api({ url: r.base + '/git/ref/tags/' + encPath(a.tag), callId: c });
  });

/* ── meta(2) ───────────────────────────────────────────────────────── */

op('get_current_user', 'meta', '当前 token 对应的用户(login / id / 主页)', '{{noParameters}}',
  async function (a, c, memoryOnly) {
    return api({ url: API + '/user', callId: c, memoryOnly: memoryOnly });
  });

op('graphql', 'meta', '通用 GraphQL 逃生口(REST 覆盖不到的查询/变更用它)', 'query*:string, variables?:object',
  async function (a, c) {
    if (!a.query) return { err: need('query') };
    return gql(a.query, a.variables, c);
  });

/* ── events(5) ─────────────────────────────────────────────────────── */

op('list_user_events', 'events', '某用户的事件(认证用户可见范围,含自己的私有事件)', 'username*:string, ' + PP_DOC,
  async function (a, c) {
    if (!a.username) return { err: need('username') };
    return api({ url: API + '/users/' + encodeURIComponent(a.username) + '/events' + qs(pg(a)), callId: c });
  });

op('list_user_public_events', 'events', '某用户的公开事件', 'username*:string, ' + PP_DOC,
  async function (a, c) {
    if (!a.username) return { err: need('username') };
    return api({ url: API + '/users/' + encodeURIComponent(a.username) + '/events/public' + qs(pg(a)), callId: c });
  });

op('list_org_events', 'events', 'org 的公开事件流', 'org*:string, ' + PP_DOC,
  async function (a, c) {
    if (!a.org) return { err: need('org') };
    return api({ url: API + '/orgs/' + encodeURIComponent(a.org) + '/events' + qs(pg(a)), callId: c });
  });

op('list_authenticated_user_org_events', 'events', '认证用户在某 org 内可见的事件(含私有仓库)', 'org*:string, ' + PP_DOC,
  async function (a, c) {
    if (!a.org) return { err: need('org') };
    var me = await api({ url: API + '/user', callId: c });
    if (me.err) return me;
    return api({
      url: API + '/users/' + encodeURIComponent(me.data.login) + '/events/orgs/' + encodeURIComponent(a.org) + qs(pg(a)),
      callId: c,
    });
  });

op('list_repo_events', 'events', '仓库事件', REPO_DOC + ', ' + PP_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    return api({ url: r.base + '/events' + qs(pg(a)), callId: c });
  });

/* ── commits(4) ────────────────────────────────────────────────────── */

op('list_commits', 'commits', '列 commit(可按作者/路径/时间过滤)',
  REPO_DOC + ', sha?:string({{branchOrStart}}), path?, author?, committer?, since?:ISO, until?:ISO, ' + PP_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    return api({
      url: r.base + '/commits' + qs({ sha: a.sha, path: a.path, author: a.author, committer: a.committer, since: a.since, until: a.until, per_page: a.per_page, page: a.page }),
      callId: c,
    });
  });

op('get_commit', 'commits', '读单个 commit(含 stats 与 files diff)', REPO_DOC + ', sha*:string',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.sha) return { err: need('sha') };
    return api({ url: r.base + '/commits/' + encodeURIComponent(a.sha), callId: c });
  });

op('compare_commits', 'commits', '比较两个 ref(base...head)', REPO_DOC + ', base*:string, head*:string',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.base || !a.head) return { err: need('base / head') };
    return api({ url: r.base + '/compare/' + encodeURIComponent(a.base) + '...' + encodeURIComponent(a.head), callId: c });
  });

op('list_check_runs_for_ref', 'commits', '列某 ref 的 check runs(CI 状态)',
  REPO_DOC + ', ref*:string, check_name?, status?:queued|in_progress|completed, filter?:latest|all, ' + PP_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.ref) return { err: need('ref') };
    return api({
      url: r.base + '/commits/' + encodeURIComponent(a.ref) + '/check-runs' + qs({ check_name: a.check_name, status: a.status, filter: a.filter, per_page: a.per_page, page: a.page }),
      callId: c,
    });
  });

/* ── search(6) ─────────────────────────────────────────────────────── */

op('search_repos', 'search', '搜仓库(GitHub search 语法)', 'q*:string, sort?:stars|forks|help-wanted-issues|updated, order?:asc|desc, ' + PP_DOC,
  async function (a, c) {
    if (!a.q) return { err: need('q') };
    return api({ url: API + '/search/repositories' + qs({ q: a.q, sort: a.sort, order: a.order, per_page: a.per_page, page: a.page }), callId: c });
  });

op('search_issues_and_prs', 'search', '搜 issue 与 PR(q 里用 is:pr / is:issue / repo:owner/name 收窄)',
  'q*:string, sort?, order?:asc|desc, ' + PP_DOC,
  async function (a, c, memoryOnly) {
    if (!a.q) return { err: need('q') };
    return api({ url: API + '/search/issues' + qs({ q: a.q, sort: a.sort, order: a.order, per_page: a.per_page, page: a.page }), callId: c, memoryOnly: memoryOnly });
  });

// A one-shot read. Use the plugin's authenticated queries (including PAT fallback),
// never the CLI identity, the PR card's merge-policy probe or its follow-up gate.
op('get_contribution_brief', 'search', '按需只读汇总当前账号在指定仓库的 PR 和 Issue。只用完整同范围快照比较，明确代发项另列，不启动跟进。',
  'repos*:owner/repo[1..10], closed_since?:YYYY-MM-DD (UTC), delegated?:owner/repo#number[0..10], previous?:snapshot',
  getContributionBrief);

function contributionScope(args) {
  if (!Array.isArray(args.repos) || !args.repos.length || args.repos.length > 10 ||
      Object.keys(args).some(k => !['repos', 'closed_since', 'delegated', 'previous'].includes(k))) return null;
  const repos = new Set();
  for (const repo of args.repos) {
    if (typeof repo !== 'string' || !/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i.test(repo) ||
        /\/\.{1,2}$/.test(repo)) return null;
    repos.add(repo.toLowerCase());
  }
  const delegated = new Set();
  const refs = args.delegated === undefined ? [] : args.delegated;
  if (!Array.isArray(refs) || refs.length > 10) return null;
  for (const ref of refs) {
    const match = typeof ref === 'string' && /^([^#]+)#([1-9]\d*)$/.exec(ref);
    if (!match || !repos.has(match[1].toLowerCase()) || !Number.isSafeInteger(Number(match[2]))) return null;
    delegated.add(ref.toLowerCase());
  }
  const since = args.closed_since === undefined ? new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10) : args.closed_since;
  if (typeof since !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(since) ||
      !Number.isFinite(Date.parse(since)) || new Date(since).toISOString().slice(0, 10) !== since) return null;
  return { repos: [...repos].sort(), closed_since: since, delegated: [...delegated].sort() };
}

// Check both protected connections without fetching other contributors' items.
const CONTRIBUTION_ACCESS_QUERY = `query ContributionBriefAccess($ids:[ID!]!) {
  viewer { databaseId login }
  nodes(ids:$ids) { ... on Repository {
    id nameWithOwner issues(first:1) { totalCount } pullRequests(first:1) { totalCount }
  } }
}`;

const CONTRIBUTION_QUERY = `query ContributionBrief($ids:[ID!]!, $checks:String, $reviews:String, $threads:String) {
  viewer { databaseId login }
  nodes(ids:$ids) { ... on PullRequest {
    id number repository { nameWithOwner } author { login ... on User { databaseId } }
    state headRefOid isDraft mergeable reviewDecision updatedAt
    latestOpinionatedReviews(first:100, after:$reviews) {
      totalCount pageInfo { hasNextPage endCursor }
      nodes { id state author { __typename login } commit { oid } }
    }
    reviewThreads(first:100, after:$threads) {
      totalCount pageInfo { hasNextPage endCursor }
      nodes { id isResolved isOutdated comments(last:1) { nodes { id author { login __typename } } } }
    }
    commits(last:1) { nodes { commit { oid statusCheckRollup {
      contexts(first:100, after:$checks) {
        totalCount pageInfo { hasNextPage endCursor }
        nodes { __typename
          ... on CheckRun { id databaseId name status conclusion startedAt completedAt
            checkSuite { app { databaseId } workflowRun { databaseId runAttempt workflow { databaseId name } } } }
          ... on StatusContext { id context state createdAt }
        }
      }
    } } } }
  } }
}`;

function contributionItem(data, repo, viewer, delegated) {
  if (!data || !Number.isSafeInteger(data.number) || data.number <= 0 ||
      data.repository_url?.toLowerCase() !== (API + '/repos/' + repo).toLowerCase() ||
      !Number.isSafeInteger(data.user?.id) || typeof data.user.login !== 'string' || !data.user.login ||
      !['open', 'closed'].includes(data.state) ||
      typeof data.title !== 'string' || !Number.isFinite(Date.parse(data.updated_at))) return null;
  const own = data.user.id === viewer.id && data.user.login.toLowerCase() === viewer.login.toLowerCase();
  if (delegated ? data.user.id === viewer.id : !own) return null;
  const pull = data.pull_request;
  let state = data.state;
  if (state === 'closed') {
    if (pull && !Object.hasOwn(pull, 'merged_at')) return null;
    if (pull) state = pull.merged_at ? 'merged' : 'closed_unmerged';
    else if (['completed', 'not_planned', 'duplicate'].includes(data.state_reason)) state = data.state_reason;
  }
  if (pull && state === 'open' && !data.node_id) return null;
  return {
    key: repo + '#' + data.number, kind: pull ? 'pr' : 'issue', state,
    title: data.title.slice(0, 120), updated_at: data.updated_at,
    html_url: 'https://github.com/' + repo + (pull ? '/pull/' : '/issues/') + data.number,
    author: data.user.login, delegated, nodeId: data.node_id,
    assigned: Array.isArray(data.assignees) && data.assignees.every(u => Number.isSafeInteger(u?.id) && u.id > 0)
      ? data.assignees.some(u => u.id === viewer.id) : null,
  };
}

// Explicit references bypass GitHub's search filters. Apply the same inclusive
// UTC boundary and distinguish an older item from a missing closure timestamp.
function contributionWindow(row, since) {
  if (row.state === 'open') return 'included';
  const closed = typeof row.closed_at === 'string' ? Date.parse(row.closed_at) : NaN;
  if (!Number.isFinite(closed)) return 'unknown';
  return closed >= Date.parse(since) ? 'included' : 'expired';
}

// Keep the search and detail budgets independent. Every gap disqualifies
// the whole comparison, including displaced rows and incomplete SSO results.
async function readContributionSearch(ctx, repo, state) {
  const filter = state === 'open' ? 'is:open' : 'is:closed closed:>=' + ctx.scope.closed_since;
  const q = 'repo:' + repo + ' author:@me ' + filter;
  let total, seen = 0;
  for (let page = 1; ; page++) {
    const reply = await ctx.read('search', repo, () => OPS.search_issues_and_prs.run({
      q, sort: 'updated', order: 'desc', per_page: 30, page,
    }, ctx.callId, true));
    if (!reply) return;
    if (!Array.isArray(reply.items) || !Number.isSafeInteger(reply.total_count) || reply.total_count < 0 ||
        reply.incomplete_results !== false || (page > 1 && total !== reply.total_count)) {
      return ctx.warn(repo, 'incomplete_search');
    }
    total = reply.total_count;
    if (seen + reply.items.length > total) return ctx.warn(repo, 'incomplete_search');
    for (const row of reply.items) {
      const item = contributionItem(row, repo, ctx.viewer, false);
      if (!item || row.state !== state || ctx.items.has(item.key)) return ctx.warn(repo, 'inconsistent_search');
      if (contributionWindow(row, ctx.scope.closed_since) !== 'included') {
        return ctx.warn(repo, 'inconsistent_search');
      }
      if (ctx.items.size >= 60) return ctx.warn(repo, 'item_limit');
      ctx.items.set(item.key, item);
    }
    seen += reply.items.length;
    if (seen === total) return;
    if (!reply.items.length) return ctx.warn(repo, 'incomplete_search');
    if (ctx.items.size >= 60 || total > 1000) return ctx.warn(repo, 'item_limit');
  }
}

function contributionConnections(pr) {
  const commit = pr.commits?.nodes?.[0]?.commit;
  if (!pr.headRefOid || commit?.oid !== pr.headRefOid) return null;
  return {
    checks: commit.statusCheckRollup === null
      ? { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] }
      : commit.statusCheckRollup?.contexts,
    threads: pr.reviewThreads,
    reviews: pr.latestOpinionatedReviews,
  };
}

// Only the initial read is batched. Continue a truncated connection with
// that PR's own cursor, checking the head and totals again on each page.
async function readContributionPull(ctx, item, pr) {
  const skip = code => { item.problem = code; ctx.warn(item.key, code); };
  const facts = { checks: [], threads: [], reviews: [] };
  const totals = {};
  const seenCursors = new Set();
  let firstPage;
  let cursors = { checks: null, threads: null, reviews: null };
  while (true) {
    if (!pr || pr.id !== item.nodeId || pr.repository?.nameWithOwner?.toLowerCase() + '#' + pr.number !== item.key ||
        pr.author?.databaseId !== ctx.viewer.id || pr.state !== 'OPEN' ||
        typeof pr.isDraft !== 'boolean' || !pr.mergeable || !Number.isFinite(Date.parse(pr.updatedAt))) return skip('details_unavailable');
    if (facts.headRefOid && (pr.headRefOid !== facts.headRefOid || pr.updatedAt !== facts.updatedAt)) return skip('head_changed');
    const connections = contributionConnections(pr);
    if (!connections) return skip('head_changed');
    const next = {};
    firstPage ??= connections;
    for (const name of Object.keys(connections)) {
      const part = connections[name];
      if (!Array.isArray(part?.nodes) || !Number.isSafeInteger(part.totalCount) ||
          typeof part.pageInfo?.hasNextPage !== 'boolean' || part.nodes.some(n => !n) ||
          (totals[name] !== undefined && totals[name] !== part.totalCount)) return skip('incomplete_details');
      totals[name] = part.totalCount;
      if (!Object.hasOwn(cursors, name)) {
        // GitHub re-sends page one of connections without an after cursor.
        // Do not mix stale checks with a newer page of reviews or threads.
        if (JSON.stringify(part.nodes) !== JSON.stringify(firstPage[name].nodes)) return skip('incomplete_details');
        continue;
      }
      facts[name].push(...part.nodes);
      if (part.pageInfo.hasNextPage) {
        const cursor = part.pageInfo.endCursor;
        const key = name + ':' + cursor;
        if (typeof cursor !== 'string' || !cursor || seenCursors.has(key) ||
            !part.nodes.length || facts[name].length >= part.totalCount) return skip('incomplete_details');
        seenCursors.add(key);
        next[name] = cursor;
      } else if (facts[name].length !== part.totalCount) return skip('incomplete_details');
    }
    const { headRefOid, updatedAt, isDraft, mergeable, reviewDecision } = pr;
    Object.assign(facts, { headRefOid, updatedAt, isDraft, mergeable, reviewDecision });
    if (!Object.keys(next).length) break;
    cursors = next;
    const rows = await ctx.pulls([item.nodeId], cursors);
    if (!rows) return skip('incomplete_details');
    pr = rows[0];
  }
  // A changing connection can repeat a row while still meeting totalCount.
  for (const rows of [facts.checks, facts.threads, facts.reviews]) {
    if (rows.some(row => !row.id) || new Set(rows.map(row => row.id)).size !== rows.length) return skip('incomplete_details');
  }
  if (facts.threads.some(t => typeof t.isResolved !== 'boolean' || typeof t.isOutdated !== 'boolean' ||
        (!t.isResolved && !t.isOutdated && !t.comments?.nodes?.[0]?.id)) ||
      facts.reviews.some(r => !r.state) || facts.checks.some(c => c.__typename === 'CheckRun'
        ? !c.name || !c.status || (c.status === 'COMPLETED' && !c.conclusion)
        : c.__typename !== 'StatusContext' || !c.context || !c.state)) return skip('incomplete_details');
  item.pr = facts;
  item.updated_at = facts.updatedAt;
}

async function getContributionBrief(args, callId) {
  const scope = contributionScope(args);
  if (!scope) return { err: t('briefScope') };
  // A search allowance is not the core REST allowance. Keep per-call quota
  // observations separate from the shared PR-gate state and its disk cache.
  const limits = {};
  const warnings = [], items = new Map();
  const warn = (where, code) => { warnings.push({ where, code }); };
  let stopped, generation, viewer, queries = 0;
  function stop(code, extra) {
    stopped = { where: 'viewer', code, ...extra };
    return null;
  }
  // Even prior warning locations may contain private PR numbers. Keep only
  // the reason the read stopped when the final account cannot be verified.
  const unavailable = () => ({ result: { data: { complete: false, comparison: 'incomplete', changes: null,
    snapshot: null, warnings: [stopped || { where: 'viewer', code: 'identity_unverified' }] } } });
  function identityProblem(id, login) {
    if (!Number.isSafeInteger(id) || id <= 0 || typeof login !== 'string' || !login) return 'identity_unverified';
    if (viewer && (id !== viewer.id || login.toLowerCase() !== viewer.login.toLowerCase())) return 'identity_changed';
  }
  async function read(bucket, where, request) {
    if (stopped) return null;
    if (generation !== undefined && authCacheGen !== generation) return stop('identity_unverified');
    const until = activeBucketRateLimitUntil(bucket === 'search' ? 'rest' : bucket, Date.now()) || limits[bucket];
    let res;
    try { res = until ? { rateLimited: true, retryAt: until } : await request(); }
    catch (_) { warn(where, 'read_failed'); return null; }
    if (res.rateLimitMeta?.remaining === 0) limits[bucket] = res.rateLimitMeta.retryAt || Date.now() + DEFAULT_RL_BACKOFF_MS;
    if (res.rateLimited) return stop('rate_limited', { where: bucket, retry_at: res.retryAt || null });
    if (res.viewerSwitched) return stop('identity_changed');
    if (res.status === 403 || res.accessDenied) return stop('partial_access', { where: bucket });
    // A failed GraphQL request can still carry a viewer in partial data.
    if (where === 'viewer' || bucket === 'graphql') {
      const actor = bucket === 'graphql' ? res.data?.viewer : res.data;
      if (actor || !res.err) {
        const problem = identityProblem(bucket === 'graphql' ? actor?.databaseId : actor?.id, actor?.login);
        if (problem) return stop(problem);
      }
    }
    if (res.authStale || (generation !== undefined && authCacheGen !== generation)) return stop('identity_unverified');
    if (res.partialAccess || res.ssoPartialOrgs) {
      if (where === 'viewer') return stop('partial_access');
      warn(where, 'partial_access');
      return null;
    }
    if (res.err || !res.data) {
      warn(where, 'read_failed');
      return null;
    }
    return res.data;
  }
  const current = () => read('rest', 'viewer', () => OPS.get_current_user.run({}, callId, true));
  const user = await current();
  if (!user) return unavailable();
  viewer = { id: user.id, login: user.login };
  generation = authCacheGen;
  async function nodes(query, where, ids, cursors) {
    if (++queries > 18) { warn(where, 'query_limit'); return null; }
    const data = await read('graphql', where, () => gql(query, { ids, ...cursors }, callId, true));
    if (!data) return null;
    if (!Array.isArray(data.nodes) || data.nodes.length !== ids.length) { warn(where, 'incomplete_details'); return null; }
    return data.nodes;
  }
  const pulls = (ids, cursors) => nodes(CONTRIBUTION_QUERY, 'pr', ids, cursors);
  const ctx = { callId, scope, viewer, items, warn, read, pulls };
  for (const state of ['open', 'closed']) {
    for (const repo of scope.repos) {
      if (stopped) return unavailable();
      await readContributionSearch(ctx, repo, state);
    }
  }
  // Search can omit an entire item type hidden by a fine-grained token.
  // Public repos need only a name check. Batch non-public access probes.
  const protectedRepos = [];
  for (const name of scope.repos) {
    if (stopped) return unavailable();
    const kinds = new Set([...items.values()].filter(i => i.key.startsWith(name + '#')).map(i => i.kind));
    if (kinds.size === 2 || warnings.some(w => w.where === name)) continue;
    const [owner, repo] = name.split('/');
    const meta = await read('rest', name, () => OPS.get_repo.run({ owner, repo }, callId, true));
    if (!meta) continue;
    if (meta.full_name?.toLowerCase() !== name) warn(name, 'unverified_repository');
    else if (meta.private !== false || meta.visibility === 'internal') {
      if (!meta.node_id) warn(name, 'unverified_repository');
      else protectedRepos.push({ name, id: meta.node_id });
    }
  }
  if (protectedRepos.length && !stopped) {
    const access = await nodes(CONTRIBUTION_ACCESS_QUERY, 'scope', protectedRepos.map(r => r.id));
    protectedRepos.forEach(({ name, id }, i) => {
      const repo = access?.[i];
      if (!repo || repo.id !== id || repo.nameWithOwner?.toLowerCase() !== name ||
          ![repo.issues, repo.pullRequests].every(c => Number.isSafeInteger(c?.totalCount) && c.totalCount >= 0)) {
        warn(name, 'partial_access');
      }
    });
  }
  for (const ref of scope.delegated) {
    if (stopped) return unavailable();
    if (items.has(ref)) continue;
    const [name, number] = ref.split('#');
    const [owner, repo] = name.split('/');
    const data = await read('rest', ref, () => OPS.get_issue.run({ owner, repo, issue_number: Number(number) }, callId, true));
    if (!data) continue;
    const item = contributionItem(data, name, viewer, true);
    if (!item || item.key !== ref) { warn(ref, 'unverified_reference'); continue; }
    const windowStatus = contributionWindow(data, scope.closed_since);
    if (windowStatus === 'unknown') warn(ref, 'unverified_reference');
    if (windowStatus === 'included') items.set(ref, item);
  }
  const entries = [...items.values()];
  const open = entries.filter(i => !i.delegated && i.kind === 'pr' && i.state === 'open');
  for (let i = 0; i < open.length && !stopped; i += 6) {
    const batch = open.slice(i, i + 6);
    const rows = await pulls(batch.map(item => item.nodeId));
    if (!rows) continue;
    for (let j = 0; j < batch.length && !stopped; j++) await readContributionPull(ctx, batch[j], rows[j]);
  }
  // Never expose another account's rows, even if the token changed during a
  // REST-only scan, the tail request was throttled, or the worker is delayed.
  if (stopped || !(await current())) return unavailable();
  let result;
  try {
    result = await cindy.node.request({ method: 'contributionBrief',
      params: { viewer, scope, items: entries, warnings, previous: args.previous } });
  } catch (_) { return { err: t('briefUnavailable') }; }
  if (generation !== authCacheGen) return unavailable();
  if (!result?.ok || !result.result) return { err: t('briefUnavailable') };
  const brief = result.result;
  if (JSON.stringify(brief).length > RESULT_MAX_CHARS) {
    // Keep the useful current state ahead of history or an unparseable JSON preview.
    Object.assign(brief, { complete: false, comparison: 'incomplete', changes: null, snapshot: null });
    brief.warnings.push({ where: 'scope', code: 'narrow_scope' });
    for (const item of brief.delegated) delete item.change;
    for (const group of ['ended', 'waiting', 'delegated', 'verify', 'needs_me']) {
      while (brief[group].length && JSON.stringify(brief).length > RESULT_MAX_CHARS) brief[group].pop();
    }
  }
  // A pre-shaped result bypasses deliver(), including its optional file sink.
  return { result: { data: brief } };
}

op('search_commits', 'search', '搜 commit', 'q*:string, sort?:author-date|committer-date, order?, ' + PP_DOC,
  async function (a, c) {
    if (!a.q) return { err: need('q') };
    return api({ url: API + '/search/commits' + qs({ q: a.q, sort: a.sort, order: a.order, per_page: a.per_page, page: a.page }), callId: c });
  });

op('search_code', 'search', '搜代码(q 里用 repo: / path: / language: 收窄)', 'q*:string, ' + PP_DOC,
  async function (a, c) {
    if (!a.q) return { err: need('q') };
    return api({ url: API + '/search/code' + qs({ q: a.q, per_page: a.per_page, page: a.page }), callId: c });
  });

op('search_users', 'search', '搜用户', 'q*:string, sort?:followers|repositories|joined, order?, ' + PP_DOC,
  async function (a, c) {
    if (!a.q) return { err: need('q') };
    return api({ url: API + '/search/users' + qs({ q: a.q, sort: a.sort, order: a.order, per_page: a.per_page, page: a.page }), callId: c });
  });

/* ── users(4) ──────────────────────────────────────────────────────── */

op('get_user', 'users', '用户公开资料', 'username*:string',
  async function (a, c) {
    if (!a.username) return { err: need('username') };
    return api({ url: API + '/users/' + encodeURIComponent(a.username), callId: c });
  });

op('list_user_orgs', 'users', '用户的公开 org(单页 100)', 'username*:string',
  async function (a, c) {
    if (!a.username) return { err: need('username') };
    return api({ url: API + '/users/' + encodeURIComponent(a.username) + '/orgs?per_page=100', callId: c });
  });

op('list_authenticated_user_repos', 'users', '认证用户可访问的仓库',
  'visibility?:all|public|private, type?:all|owner|public|private|member, sort?:created|updated|pushed|full_name, direction?, ' + PP_DOC,
  async function (a, c) {
    return api({
      url: API + '/user/repos' + qs({ visibility: a.visibility, type: a.type, sort: a.sort, direction: a.direction, per_page: a.per_page, page: a.page }),
      callId: c,
    });
  });

op('list_org_repos', 'users', 'org 的仓库', 'org*:string, type?:all|public|private|forks|sources|member, sort?, direction?, ' + PP_DOC,
  async function (a, c) {
    if (!a.org) return { err: need('org') };
    return api({
      url: API + '/orgs/' + encodeURIComponent(a.org) + '/repos' + qs({ type: a.type, sort: a.sort, direction: a.direction, per_page: a.per_page, page: a.page }),
      callId: c,
    });
  });

/* ── actions(10) ───────────────────────────────────────────────────── */

op('list_workflow_runs', 'actions', '列 workflow run',
  REPO_DOC + ', branch?, event?, status?:completed|success|failure|in_progress|queued|…, actor?, ' + PP_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    return api({
      url: r.base + '/actions/runs' + qs({ branch: a.branch, event: a.event, status: a.status, actor: a.actor, per_page: a.per_page, page: a.page }),
      callId: c,
    });
  });

op('get_workflow_run', 'actions', '读单个 run', REPO_DOC + ', run_id*:int',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.run_id) return { err: need('run_id') };
    return api({ url: r.base + '/actions/runs/' + a.run_id, callId: c });
  });

op('list_workflow_run_jobs', 'actions', '列 run 里的 job(含 steps 状态)', REPO_DOC + ', run_id*:int, filter?:latest|all, ' + PP_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.run_id) return { err: need('run_id') };
    return api({ url: r.base + '/actions/runs/' + a.run_id + '/jobs' + qs({ filter: a.filter, per_page: a.per_page, page: a.page }), callId: c });
  });

op('list_workflows', 'actions', '列 workflow 定义', REPO_DOC + ', ' + PP_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    return api({ url: r.base + '/actions/workflows' + qs(pg(a)), callId: c });
  });

op('dispatch_workflow', 'actions', '触发 workflow_dispatch(写操作;workflow 可传文件名或数字 id)',
  REPO_DOC + ', workflow*:string|int, ref*:string, inputs?:object({{stringValues}})',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.workflow || !a.ref) return { err: need('workflow / ref') };
    var out = await api({
      url: r.base + '/actions/workflows/' + encodeURIComponent(String(a.workflow)) + '/dispatches',
      method: 'POST', body: { ref: a.ref, inputs: a.inputs }, callId: c,
    });
    if (out.err) return out;
    return { data: { dispatched: true } };
  });

op('rerun_workflow_run', 'actions', '重跑 run(写操作)', REPO_DOC + ', run_id*:int',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.run_id) return { err: need('run_id') };
    var out = await api({ url: r.base + '/actions/runs/' + a.run_id + '/rerun', method: 'POST', callId: c });
    if (out.err) return out;
    return { data: { rerun: true } };
  });

op('cancel_workflow_run', 'actions', '取消 run(写操作)', REPO_DOC + ', run_id*:int',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.run_id) return { err: need('run_id') };
    var out = await api({ url: r.base + '/actions/runs/' + a.run_id + '/cancel', method: 'POST', callId: c });
    if (out.err) return out;
    return { data: { cancelled: true } };
  });

op('list_workflow_run_artifacts', 'actions', '列 run 的 artifact', REPO_DOC + ', run_id*:int, ' + PP_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.run_id) return { err: need('run_id') };
    return api({ url: r.base + '/actions/runs/' + a.run_id + '/artifacts' + qs(pg(a)), callId: c });
  });

op('download_artifact', 'actions', '下载 artifact zip 到用户本地目录(需要主 agent 调 ghost_call 时把目标目录绝对路径放在顶层 save_dir 参数)',
  REPO_DOC + ', artifact_id*:int, filename?:string',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.artifact_id) return { err: need('artifact_id') };
    var done = await downloadZip(r.base + '/actions/artifacts/' + a.artifact_id + '/zip', a, c, 'artifact-' + a.artifact_id + '.zip');
    if (done.err) return done;
    return { result: done.result };
  });

op('download_run_logs', 'actions', '下载 run 全量日志 zip 到用户本地目录(需要 ghost_call 顶层 save_dir 参数)',
  REPO_DOC + ', run_id*:int, filename?:string',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.run_id) return { err: need('run_id') };
    var done = await downloadZip(r.base + '/actions/runs/' + a.run_id + '/logs', a, c, 'run-' + a.run_id + '-logs.zip');
    if (done.err) return done;
    return { result: done.result };
  });

/* ── releases(5) ───────────────────────────────────────────────────── */

op('list_releases', 'releases', '列 release', REPO_DOC + ', ' + PP_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    return api({ url: r.base + '/releases' + qs(pg(a)), callId: c });
  });

op('get_release_by_tag', 'releases', '按 tag 读 release', REPO_DOC + ', tag*:string',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.tag) return { err: need('tag') };
    return api({ url: r.base + '/releases/tags/' + encodeURIComponent(a.tag), callId: c });
  });

op('create_release', 'releases', '建 release(写操作)',
  REPO_DOC + ', tag_name*, target_commitish?, name?, body?, draft?:bool, prerelease?:bool, generate_release_notes?:bool',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.tag_name) return { err: need('tag_name') };
    return api({
      url: r.base + '/releases', method: 'POST',
      body: { tag_name: a.tag_name, target_commitish: a.target_commitish, name: a.name, body: a.body, draft: a.draft, prerelease: a.prerelease, generate_release_notes: a.generate_release_notes },
      callId: c,
    });
  });

op('get_latest_release', 'releases', '最新已发布 release', REPO_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    return api({ url: r.base + '/releases/latest', callId: c });
  });

op('list_release_assets', 'releases', '列 release 的资产', REPO_DOC + ', release_id*:int, ' + PP_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.release_id) return { err: need('release_id') };
    return api({ url: r.base + '/releases/' + a.release_id + '/assets' + qs(pg(a)), callId: c });
  });

/* ── notifications(2) ──────────────────────────────────────────────── */

op('list_notifications', 'notifications', '列通知', 'all?:bool, participating?:bool, since?:ISO, before?:ISO, ' + PP_DOC,
  async function (a, c) {
    return api({
      url: API + '/notifications' + qs({ all: a.all, participating: a.participating, since: a.since, before: a.before, per_page: a.per_page, page: a.page }),
      callId: c,
    });
  });

op('mark_notification_read', 'notifications', '标记某条通知线程为已读', 'thread_id*:string',
  async function (a, c) {
    if (!a.thread_id) return { err: need('thread_id') };
    var out = await api({ url: API + '/notifications/threads/' + encodeURIComponent(a.thread_id), method: 'PATCH', callId: c });
    if (out.err) return out;
    return { data: { marked_read: true } };
  });

/* ── orgs(4) ───────────────────────────────────────────────────────── */

op('list_org_members', 'orgs', 'org 成员', 'org*:string, filter?:2fa_disabled|all, role?:all|admin|member, ' + PP_DOC,
  async function (a, c) {
    if (!a.org) return { err: need('org') };
    return api({ url: API + '/orgs/' + encodeURIComponent(a.org) + '/members' + qs({ filter: a.filter, role: a.role, per_page: a.per_page, page: a.page }), callId: c });
  });

op('list_org_teams', 'orgs', 'org 团队', 'org*:string, ' + PP_DOC,
  async function (a, c) {
    if (!a.org) return { err: need('org') };
    return api({ url: API + '/orgs/' + encodeURIComponent(a.org) + '/teams' + qs(pg(a)), callId: c });
  });

op('list_team_members', 'orgs', '团队成员', 'org*:string, team_slug*:string, ' + PP_DOC,
  async function (a, c) {
    if (!a.org || !a.team_slug) return { err: need('org / team_slug') };
    return api({ url: API + '/orgs/' + encodeURIComponent(a.org) + '/teams/' + encodeURIComponent(a.team_slug) + '/members' + qs(pg(a)), callId: c });
  });

op('list_team_repos', 'orgs', '团队可访问的仓库', 'org*:string, team_slug*:string, ' + PP_DOC,
  async function (a, c) {
    if (!a.org || !a.team_slug) return { err: need('org / team_slug') };
    return api({ url: API + '/orgs/' + encodeURIComponent(a.org) + '/teams/' + encodeURIComponent(a.team_slug) + '/repos' + qs(pg(a)), callId: c });
  });

/* ── gists(2) ──────────────────────────────────────────────────────── */

op('list_gists', 'gists', '列认证用户的 gist', 'since?:ISO, ' + PP_DOC,
  async function (a, c) {
    return api({ url: API + '/gists' + qs({ since: a.since, per_page: a.per_page, page: a.page }), callId: c });
  });

op('get_gist', 'gists', '读单个 gist(含文件内容)', 'id*:string',
  async function (a, c) {
    if (!a.id) return { err: need('id') };
    return api({ url: API + '/gists/' + encodeURIComponent(a.id), callId: c });
  });

/* ── git_data(7) ───────────────────────────────────────────────────── */

op('get_ref', 'git_data', '取单个 ref(如 heads/main、tags/v1.0.0)', REPO_DOC + ', ref*:string',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.ref) return { err: t('requiredRefExample') };
    return api({ url: r.base + '/git/ref/' + encPath(a.ref), callId: c });
  });

op('create_branch', 'git_data', '建分支(from_sha 或 from_ref 二选一,都省略时从仓库默认分支拉)',
  REPO_DOC + ', branch*:string, from_sha?:string, from_ref?:string({{defaultBranchDefault}})',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.branch) return { err: need('branch') };
    var sha = a.from_sha;
    if (!sha) {
      var fromRef = a.from_ref;
      if (!fromRef) {
        var repo = await api({ url: r.base, callId: c });
        if (repo.err) return repo;
        fromRef = repo.data && repo.data.default_branch;
        if (!fromRef) return { err: t('noDefaultBranch') };
      }
      var got = await api({ url: r.base + '/git/ref/heads/' + encPath(fromRef), callId: c });
      if (got.err) return got;
      sha = got.data && got.data.object && got.data.object.sha;
      if (!sha) return { err: t('noStartSha') };
    }
    return api({ url: r.base + '/git/refs', method: 'POST', body: { ref: 'refs/heads/' + a.branch, sha: sha }, callId: c });
  });

op('create_ref', 'git_data', '建原始 ref(refs/heads/… 或 refs/tags/…)', REPO_DOC + ', ref*:string, sha*:string',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.ref || !a.sha) return { err: need('ref / sha') };
    return api({ url: r.base + '/git/refs', method: 'POST', body: { ref: a.ref, sha: a.sha }, callId: c });
  });

op('get_tree', 'git_data', '取 git tree(recursive=true 拉全树,注意 truncated 标记)', REPO_DOC + ', tree_sha*:string, recursive?:bool',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.tree_sha) return { err: need('tree_sha') };
    return api({ url: r.base + '/git/trees/' + encodeURIComponent(a.tree_sha) + qs({ recursive: a.recursive ? 1 : undefined }), callId: c });
  });

op('create_tree', 'git_data', '建 git tree', REPO_DOC + ', base_tree?, tree*:[{path*, mode*:100644|100755|040000|160000|120000, type*:blob|tree|commit, sha?, content?}]',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!Array.isArray(a.tree) || !a.tree.length) return { err: t('requiredTreeEntries') };
    return api({ url: r.base + '/git/trees', method: 'POST', body: { base_tree: a.base_tree, tree: a.tree }, callId: c });
  });

op('create_commit', 'git_data', '建 commit 对象(不动 ref;要更新分支再用 create_ref / push_files)',
  REPO_DOC + ', message*, tree*:string, parents*:string[], author?:{name*,email*,date?}, committer?',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.message || !a.tree || !Array.isArray(a.parents)) return { err: need('message / tree / parents') };
    return api({
      url: r.base + '/git/commits', method: 'POST',
      body: { message: a.message, tree: a.tree, parents: a.parents, author: a.author, committer: a.committer },
      callId: c,
    });
  });

op('push_files', 'git_data', '原子多文件单 commit 推到分支(读 head → 建 blob/tree/commit → 快进 ref;写操作)',
  REPO_DOC + ', branch*, message*, files*:[{path*, content*, encoding?:utf-8|base64}]',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.branch || !a.message || !Array.isArray(a.files) || !a.files.length) return { err: need('branch / message / files') };
    var head = await api({ url: r.base + '/git/ref/heads/' + encPath(a.branch), callId: c });
    if (head.err) return head;
    var headSha = head.data && head.data.object && head.data.object.sha;
    if (!headSha) return { err: t('noHeadSha') };
    var headCommit = await api({ url: r.base + '/git/commits/' + headSha, callId: c });
    if (headCommit.err) return headCommit;
    var baseTree = headCommit.data && headCommit.data.tree && headCommit.data.tree.sha;
    // base_tree 缺失时不能继续:GitHub 会建出只含本次文件的孤儿树,等效删光分支其余文件。
    if (!baseTree) return { err: t('noBaseTree') };
    var entries = [];
    for (var i = 0; i < a.files.length; i++) {
      var f = a.files[i];
      if (!f || !f.path || typeof f.content !== 'string') return { err: t('filesEntryFields') };
      // 拼错的 encoding(如 'Base64')按 utf-8 提交会静默写坏文件,收严成枚举。
      if (f.encoding !== undefined && f.encoding !== 'utf-8' && f.encoding !== 'base64') {
        return { err: t('filesEncoding', { value: f.encoding }) };
      }
      if (f.encoding === 'base64') {
        var blob = await api({ url: r.base + '/git/blobs', method: 'POST', body: { content: f.content, encoding: 'base64' }, callId: c });
        if (blob.err) return blob;
        entries.push({ path: f.path, mode: '100644', type: 'blob', sha: blob.data.sha });
      } else {
        entries.push({ path: f.path, mode: '100644', type: 'blob', content: f.content });
      }
    }
    var tree = await api({ url: r.base + '/git/trees', method: 'POST', body: { base_tree: baseTree, tree: entries }, callId: c });
    if (tree.err) return tree;
    var commit = await api({
      url: r.base + '/git/commits', method: 'POST',
      body: { message: a.message, tree: tree.data.sha, parents: [headSha] }, callId: c,
    });
    if (commit.err) return commit;
    var moved = await api({
      url: r.base + '/git/refs/heads/' + encPath(a.branch), method: 'PATCH',
      body: { sha: commit.data.sha, force: false }, callId: c,
    });
    if (moved.err) return moved;
    return { data: { pushed: true, commit_sha: commit.data.sha, files: a.files.length } };
  });

/* ── reactions(6) ──────────────────────────────────────────────────── */

var REACTION_DOC = '{{contentEnum}}:+1|-1|laugh|confused|heart|hooray|rocket|eyes';

op('list_issue_reactions', 'reactions', '列 issue 的 reaction(' + REACTION_DOC + ')', REPO_DOC + ', issue_number*:int, content?, ' + PP_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.issue_number) return { err: need('issue_number') };
    return api({ url: r.base + '/issues/' + a.issue_number + '/reactions' + qs({ content: a.content, per_page: a.per_page, page: a.page }), callId: c });
  });

op('add_issue_reaction', 'reactions', '给 issue 加 reaction', REPO_DOC + ', issue_number*:int, content*(' + REACTION_DOC + ')',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.issue_number || !a.content) return { err: need('issue_number / content') };
    return api({ url: r.base + '/issues/' + a.issue_number + '/reactions', method: 'POST', body: { content: a.content }, callId: c });
  });

op('list_issue_comment_reactions', 'reactions', '列 issue 评论的 reaction', REPO_DOC + ', comment_id*:int, content?, ' + PP_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.comment_id) return { err: need('comment_id') };
    return api({ url: r.base + '/issues/comments/' + a.comment_id + '/reactions' + qs({ content: a.content, per_page: a.per_page, page: a.page }), callId: c });
  });

op('add_issue_comment_reaction', 'reactions', '给 issue 评论加 reaction', REPO_DOC + ', comment_id*:int, content*',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.comment_id || !a.content) return { err: need('comment_id / content') };
    return api({ url: r.base + '/issues/comments/' + a.comment_id + '/reactions', method: 'POST', body: { content: a.content }, callId: c });
  });

op('list_pull_request_review_comment_reactions', 'reactions', '列 PR 行评的 reaction', REPO_DOC + ', comment_id*:int, content?, ' + PP_DOC,
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.comment_id) return { err: need('comment_id') };
    return api({ url: r.base + '/pulls/comments/' + a.comment_id + '/reactions' + qs({ content: a.content, per_page: a.per_page, page: a.page }), callId: c });
  });

op('add_pull_request_review_comment_reaction', 'reactions', '给 PR 行评加 reaction', REPO_DOC + ', comment_id*:int, content*',
  async function (a, c) {
    var r = repoBase(a); if (r.err) return r;
    if (!a.comment_id || !a.content) return { err: need('comment_id / content') };
    return api({ url: r.base + '/pulls/comments/' + a.comment_id + '/reactions', method: 'POST', body: { content: a.content }, callId: c });
  });

/* ── 目录多语言(list_tools 第二段目录 + 参数说明)──────────────────────
 * zh-CN 原文保留在上面每个 op() / CATEGORIES 旁边,作为目录的源;en / ja / ko 在下面
 * 按稳定的操作名 / 类目名对照。参数说明里的中文注释写成 {{key}} 占位,按语言从
 * PARAM_NOTES 取;参数名、枚举值、操作名都是稳定协议,不翻译。
 * 键集合必须与 OPS / CATEGORIES 完全一致(.tests/cindy-github.test.mjs 校验)。
 * ──────────────────────────────────────────────────────────────────── */

var PARAM_NOTES = {
  'zh-CN': {
    pairRequired: '成对必填',
    commaSeparated: '逗号分隔',
    default100: '默认100',
    headCheck: 'head 校验',
    default50Max100: '默认50,≤100',
    previousEndCursor: '上一页 endCursor',
    defaultRepoRoot: '默认仓库根',
    emptyArrayAllowed: '可空数组',
    requiredWhenUpdating: '改文件必填',
    noParameters: '无参数',
    branchOrStart: '分支或起点',
    stringValues: '值须 string',
    defaultBranchDefault: '默认仓库 default_branch',
    contentEnum: 'content 枚举',
  },
  en: {
    pairRequired: 'required together',
    commaSeparated: 'comma-separated',
    default100: 'default 100',
    headCheck: 'head check',
    default50Max100: 'default 50, <=100',
    previousEndCursor: 'endCursor of the previous page',
    defaultRepoRoot: 'default: repo root',
    emptyArrayAllowed: 'may be an empty array',
    requiredWhenUpdating: 'required when updating a file',
    noParameters: 'no parameters',
    branchOrStart: 'branch or starting point',
    stringValues: 'values must be strings',
    defaultBranchDefault: 'default: the repo default_branch',
    contentEnum: 'content enum',
  },
  ja: {
    pairRequired: 'ペアで必須',
    commaSeparated: 'カンマ区切り',
    default100: '既定値 100',
    headCheck: 'head の照合',
    default50Max100: '既定値 50、100 以下',
    previousEndCursor: '前のページの endCursor',
    defaultRepoRoot: '既定値: リポジトリのルート',
    emptyArrayAllowed: '空配列も可',
    requiredWhenUpdating: '既存ファイルの更新時は必須',
    noParameters: 'パラメータなし',
    branchOrStart: 'ブランチまたは起点',
    stringValues: '値は string であること',
    defaultBranchDefault: '既定値: リポジトリの default_branch',
    contentEnum: 'content の列挙値',
  },
  ko: {
    pairRequired: '쌍으로 필수',
    commaSeparated: '쉼표로 구분',
    default100: '기본값 100',
    headCheck: 'head 확인',
    default50Max100: '기본값 50, 100 이하',
    previousEndCursor: '이전 페이지의 endCursor',
    defaultRepoRoot: '기본값: 저장소 루트',
    emptyArrayAllowed: '빈 배열 가능',
    requiredWhenUpdating: '기존 파일 수정 시 필수',
    noParameters: '파라미터 없음',
    branchOrStart: '브랜치 또는 시작점',
    stringValues: '값은 string이어야 함',
    defaultBranchDefault: '기본값: 저장소의 default_branch',
    contentEnum: 'content 열거값',
  },
};

var CATEGORY_DESC = {
  en: {
    issues: 'issues and comments / labels / assignees / sub-issues',
    pulls: 'full PR lifecycle: create / files and commits / reviews and line comments / threads / merge',
    repo: 'repo metadata / branches / read and write file contents / collaborators / topics / create repo',
    meta: 'current user and the GraphQL escape hatch',
    events: 'user / org / repo event streams',
    commits: 'commit list / details / compare / check runs',
    search: 'site-wide search: repos / issues / commits / code / users',
    users: 'user profiles / orgs / accessible repos',
    actions: 'GitHub Actions: workflows / runs / jobs / artifacts / log download',
    releases: 'releases and assets',
    notifications: 'notifications',
    orgs: 'org members / teams',
    gists: 'gists',
    git_data: 'low-level git objects: refs / trees / commits / atomic multi-file commit',
    reactions: 'reactions on issues / comments / review comments',
  },
  ja: {
    issues: 'issue とコメント / label / assignee / サブ issue',
    pulls: 'PR のライフサイクル全体: 作成 / ファイルと commit / review と行コメント / スレッド / マージ',
    repo: 'リポジトリのメタデータ / ブランチ / ファイル内容の読み書き / コラボレーター / topics / リポジトリ作成',
    meta: '現在のユーザーと GraphQL の逃げ道',
    events: 'ユーザー / org / リポジトリのイベントストリーム',
    commits: 'commit 一覧 / 詳細 / 比較 / check runs',
    search: 'GitHub 全体の検索: リポジトリ / issue / commit / コード / ユーザー',
    users: 'ユーザープロフィール / org / アクセス可能なリポジトリ',
    actions: 'GitHub Actions: workflow / run / job / artifact / ログのダウンロード',
    releases: 'release とアセット',
    notifications: '通知',
    orgs: 'org メンバー / チーム',
    gists: 'gist',
    git_data: '低レベルの git オブジェクト: ref / tree / commit / 複数ファイルのアトミックなコミット',
    reactions: 'issue / コメント / 行コメントの reaction',
  },
  ko: {
    issues: 'issue와 댓글 / label / assignee / 하위 issue',
    pulls: 'PR 전체 수명 주기: 생성 / 파일과 commit / review와 라인 댓글 / 스레드 / 병합',
    repo: '저장소 메타데이터 / 브랜치 / 파일 내용 읽기·쓰기 / 협업자 / topics / 저장소 생성',
    meta: '현재 사용자와 GraphQL 우회 수단',
    events: '사용자 / org / 저장소 이벤트 스트림',
    commits: 'commit 목록 / 상세 / 비교 / check runs',
    search: 'GitHub 전체 검색: 저장소 / issue / commit / 코드 / 사용자',
    users: '사용자 프로필 / org / 접근 가능한 저장소',
    actions: 'GitHub Actions: workflow / run / job / artifact / 로그 다운로드',
    releases: 'release와 자산',
    notifications: '알림',
    orgs: 'org 멤버 / 팀',
    gists: 'gist',
    git_data: '저수준 git 객체: ref / tree / commit / 여러 파일 원자적 커밋',
    reactions: 'issue / 댓글 / 라인 댓글의 reaction',
  },
};

var OP_DESC = {
  en: {
    list_issues: 'List issues (note: PRs also show up in the results, with a pull_request field)',
    get_issue: 'Get a single issue',
    create_issue: 'Create an issue (write; confirm the content with the user first)',
    list_issue_comments: 'List comments on an issue/PR',
    add_issue_comment: 'Add a comment to an issue/PR (write)',
    update_issue_labels: 'Add/remove labels incrementally (reads the current labels, merges, writes back)',
    update_issue: 'Update an issue (title/body/open-close/labels/assignees; write)',
    add_issue_assignees: 'Add assignees',
    remove_issue_assignees: 'Remove assignees',
    add_issue_labels: 'Add labels (keeps the existing ones)',
    remove_issue_label: 'Remove a single label',
    get_label: 'Get a single label definition from the repo',
    list_sub_issues: 'List sub-issues',
    add_sub_issue: 'Add a sub-issue (sub_issue_id is the global issue id, not the number)',
    list_pull_requests: 'List PRs',
    get_pull_request: 'Get a single PR (with merged / draft / mergeable state)',
    create_pull_request: 'Create a PR (write; for a cross-fork head use "owner:branch")',
    list_pull_request_files: 'List files changed in a PR (with patch; paginate for large PRs)',
    list_pull_request_commits: 'List commits in a PR',
    list_pull_request_reviews: 'List reviews (approve / request_changes / comment; node_id is what line comments on a pending review need)',
    list_pull_request_review_comments: 'List inline code comments',
    merge_pull_request: 'Merge a PR (write; confirm with the user first)',
    update_pull_request: 'Update a PR (title/body/open-close/base; write)',
    create_pull_request_review: 'Submit a review in one call (may include inline comments; write)',
    create_pull_request_review_comment: 'Create a single inline comment (write)',
    reply_pull_request_review_comment: 'Reply to an inline comment (finds the thread root automatically)',
    request_pull_request_reviewers: 'Request reviewers',
    remove_pull_request_reviewers: 'Remove requested reviewers',
    list_pull_request_requested_reviewers: 'List requested reviewers who have not reviewed yet',
    create_pending_pull_request_review: 'Start a pending review (then collect line comments with add_pending_pull_request_review_comment and submit at the end)',
    add_pending_pull_request_review_comment: 'Add an inline comment to a pending review (GraphQL; review_node_id is the node_id of the review, starting with PRR_)',
    submit_pending_pull_request_review: 'Submit a pending review (write)',
    delete_pending_pull_request_review: 'Delete a pending review',
    dismiss_pull_request_review: 'Dismiss a submitted review (write)',
    list_pull_request_review_threads: 'List review threads (GraphQL; with resolved/outdated, path/line, the first 50 comments of each thread, pagination cursor)',
    resolve_review_thread: 'Resolve a review thread (GraphQL; thread_id is the node id starting with PRRT_)',
    unresolve_review_thread: 'Unresolve a review thread (GraphQL)',
    update_pull_request_branch: 'Merge the latest base code into the PR head branch (202 accepted)',
    request_copilot_review: 'Add the Copilot bot as a reviewer',
    list_branches: 'List branches (single page of 100)',
    list_labels: 'List repo labels (single page of 100)',
    ensure_labels: 'Ensure labels exist (missing ones are created with the default color, existing ones are skipped)',
    get_repo: 'Repo metadata (default branch/visibility/permissions, etc.)',
    list_tags: 'List tags',
    get_readme: 'Get the README (content is base64)',
    list_deployments: 'List deployments',
    get_contents: 'Get file contents (base64) or a directory listing; large files (>1MB) return only download_url metadata',
    list_repo_topics: 'List topics',
    replace_repo_topics: 'Replace all topics (write; an empty array clears them)',
    list_repo_contributors: 'List contributors',
    list_repo_languages: 'Language byte counts',
    list_stargazers: 'List stargazers',
    list_forks: 'List forks',
    create_fork: 'Fork the repo (write)',
    list_repo_collaborators: 'List collaborators',
    list_repo_hooks: 'List webhooks (single page of 100)',
    list_branch_protection: 'Get branch protection settings (404 when unprotected)',
    create_or_update_file_contents: 'Create/update a single file (content must be base64; updating an existing file requires its current blob sha; write)',
    delete_file: 'Delete a single file (requires the current blob sha; write)',
    create_repository: 'Create a repository (write; created under that org when org is given)',
    get_tag: 'Get the ref object of a tag',
    get_current_user: 'User behind the current token (login / id / profile page)',
    graphql: 'Generic GraphQL escape hatch (for queries/mutations that REST does not cover)',
    list_user_events: 'Events of a user (as visible to the authenticated user, including your own private events)',
    list_user_public_events: 'Public events of a user',
    list_org_events: 'Public event stream of an org',
    list_authenticated_user_org_events: 'Events in an org visible to the authenticated user (including private repos)',
    list_repo_events: 'Repo events',
    list_commits: 'List commits (filter by author/path/time)',
    get_commit: 'Get a single commit (with stats and file diffs)',
    compare_commits: 'Compare two refs (base...head)',
    list_check_runs_for_ref: 'List check runs for a ref (CI status)',
    search_repos: 'Search repositories (GitHub search syntax)',
    search_issues_and_prs: 'Search issues and PRs (narrow with is:pr / is:issue / repo:owner/name in q)',
    get_contribution_brief: 'Read the signed-in user’s PRs and issues in named repos on demand. Compare only complete matching snapshots. List explicit proxy submissions separately. No follow-up.',
    search_commits: 'Search commits',
    search_code: 'Search code (narrow with repo: / path: / language: in q)',
    search_users: 'Search users',
    get_user: 'Public user profile',
    list_user_orgs: 'Public orgs of a user (single page of 100)',
    list_authenticated_user_repos: 'Repos the authenticated user can access',
    list_org_repos: 'Repos of an org',
    list_workflow_runs: 'List workflow runs',
    get_workflow_run: 'Get a single run',
    list_workflow_run_jobs: 'List jobs in a run (with step status)',
    list_workflows: 'List workflow definitions',
    dispatch_workflow: 'Trigger workflow_dispatch (write; workflow can be a file name or a numeric id)',
    rerun_workflow_run: 'Re-run a run (write)',
    cancel_workflow_run: 'Cancel a run (write)',
    list_workflow_run_artifacts: 'List artifacts of a run',
    download_artifact: 'Download an artifact zip to a local user directory (the main agent must pass the absolute path of the target directory in the top-level save_dir parameter of ghost_call)',
    download_run_logs: 'Download the full log zip of a run to a local user directory (requires the top-level save_dir parameter of ghost_call)',
    list_releases: 'List releases',
    get_release_by_tag: 'Get a release by tag',
    create_release: 'Create a release (write)',
    get_latest_release: 'Latest published release',
    list_release_assets: 'List release assets',
    list_notifications: 'List notifications',
    mark_notification_read: 'Mark a notification thread as read',
    list_org_members: 'Org members',
    list_org_teams: 'Org teams',
    list_team_members: 'Team members',
    list_team_repos: 'Repos a team can access',
    list_gists: 'List gists of the authenticated user',
    get_gist: 'Get a single gist (with file contents)',
    get_ref: 'Get a single ref (e.g. heads/main, tags/v1.0.0)',
    create_branch: 'Create a branch (from_sha or from_ref, pick one; when both are omitted, branch from the repo default branch)',
    create_ref: 'Create a raw ref (refs/heads/... or refs/tags/...)',
    get_tree: 'Get a git tree (recursive=true fetches the whole tree; watch the truncated flag)',
    create_tree: 'Create a git tree',
    create_commit: 'Create a commit object (does not move any ref; to update a branch use create_ref / push_files)',
    push_files: 'Push several files atomically as one commit to a branch (read head -> create blob/tree/commit -> fast-forward ref; write)',
    list_issue_reactions: 'List reactions on an issue (' + REACTION_DOC + ')',
    add_issue_reaction: 'Add a reaction to an issue',
    list_issue_comment_reactions: 'List reactions on an issue comment',
    add_issue_comment_reaction: 'Add a reaction to an issue comment',
    list_pull_request_review_comment_reactions: 'List reactions on a PR review comment',
    add_pull_request_review_comment_reaction: 'Add a reaction to a PR review comment',
  },
  ja: {
    list_issues: 'issue を一覧表示(PR も pull_request フィールド付きで結果に含まれる点に注意)',
    get_issue: 'issue を 1 件取得',
    create_issue: 'issue を作成(書き込み操作。内容は先にユーザーに確認する)',
    list_issue_comments: 'issue/PR のコメントを一覧表示',
    add_issue_comment: 'issue/PR にコメントを追加(書き込み操作)',
    update_issue_labels: 'label を差分で追加・削除(現在の label を読み、マージして書き戻す)',
    update_issue: 'issue を更新(タイトル/本文/オープン・クローズ/label/assignee。書き込み操作)',
    add_issue_assignees: 'assignee を追加',
    remove_issue_assignees: 'assignee を削除',
    add_issue_labels: 'label を追加(既存の label はそのまま)',
    remove_issue_label: 'label を 1 つ削除',
    get_label: 'リポジトリの label 定義を 1 件取得',
    list_sub_issues: 'サブ issue を一覧表示',
    add_sub_issue: 'サブ issue を追加(sub_issue_id は issue のグローバル id で、number ではない)',
    list_pull_requests: 'PR を一覧表示',
    get_pull_request: 'PR を 1 件取得(merged / draft / mergeable の状態を含む)',
    create_pull_request: 'PR を作成(書き込み操作。fork をまたぐ head は "owner:branch" と書く)',
    list_pull_request_files: 'PR の変更ファイルを一覧表示(patch を含む。大きな PR はページングすること)',
    list_pull_request_commits: 'PR の commit を一覧表示',
    list_pull_request_reviews: 'review を一覧表示(approve / request_changes / comment。node_id は pending review への行コメントで使う)',
    list_pull_request_review_comments: 'インラインのコードコメントを一覧表示',
    merge_pull_request: 'PR をマージ(書き込み操作。先にユーザーに確認する)',
    update_pull_request: 'PR を更新(タイトル/本文/オープン・クローズ/base。書き込み操作)',
    create_pull_request_review: 'review を一度に提出(インラインコメントも付けられる。書き込み操作)',
    create_pull_request_review_comment: 'インラインコメントを 1 件作成(書き込み操作)',
    reply_pull_request_review_comment: 'インラインコメントに返信(スレッドの起点は自動で特定)',
    request_pull_request_reviewers: 'reviewer をリクエスト',
    remove_pull_request_reviewers: 'リクエスト済みの reviewer を取り消す',
    list_pull_request_requested_reviewers: 'リクエスト済みでまだ review していない reviewer を一覧表示',
    create_pending_pull_request_review: 'pending review を開始(その後 add_pending_pull_request_review_comment で行コメントをためて、最後に submit)',
    add_pending_pull_request_review_comment: 'pending review にインラインコメントを追加(GraphQL。review_node_id は review の node_id で PRR_ から始まる)',
    submit_pending_pull_request_review: 'pending review を提出(書き込み操作)',
    delete_pending_pull_request_review: 'pending review を削除',
    dismiss_pull_request_review: '提出済みの review を dismiss(書き込み操作)',
    list_pull_request_review_threads: 'review スレッドを一覧表示(GraphQL。resolved/outdated、path/line、各スレッドの先頭 50 件のコメント、ページング用 cursor を含む)',
    resolve_review_thread: 'review スレッドを resolve(GraphQL。thread_id は PRRT_ から始まる node id)',
    unresolve_review_thread: 'review スレッドを unresolve(GraphQL)',
    update_pull_request_branch: 'base の最新コードを PR の head ブランチに取り込む(202 で受理)',
    request_copilot_review: 'Copilot bot を reviewer に追加',
    list_branches: 'ブランチを一覧表示(1 ページ 100 件)',
    list_labels: 'リポジトリの label を一覧表示(1 ページ 100 件)',
    ensure_labels: 'label の存在を保証(ないものは既定色で作成、既存のものはスキップ)',
    get_repo: 'リポジトリのメタ情報(既定ブランチ/公開範囲/権限など)',
    list_tags: 'tag を一覧表示',
    get_readme: 'README を取得(content は base64)',
    list_deployments: 'deployment を一覧表示',
    get_contents: 'ファイル内容(base64)またはディレクトリ一覧を取得。大きなファイル(>1MB)は download_url のメタデータのみ返す',
    list_repo_topics: 'topics を一覧表示',
    replace_repo_topics: 'topics をまとめて置き換え(書き込み操作。空配列を渡すとすべて消去)',
    list_repo_contributors: 'コントリビューターを一覧表示',
    list_repo_languages: '言語ごとのバイト数',
    list_stargazers: 'star したユーザーを一覧表示',
    list_forks: 'fork を一覧表示',
    create_fork: 'リポジトリを fork(書き込み操作)',
    list_repo_collaborators: 'コラボレーターを一覧表示',
    list_repo_hooks: 'webhook を一覧表示(1 ページ 100 件)',
    list_branch_protection: 'ブランチ保護設定を取得(保護されていなければ 404)',
    create_or_update_file_contents: 'ファイルを 1 つ作成/更新(content は base64 必須。既存ファイルの更新には現在の blob sha が必要。書き込み操作)',
    delete_file: 'ファイルを 1 つ削除(現在の blob sha が必要。書き込み操作)',
    create_repository: 'リポジトリを作成(書き込み操作。org を指定するとその org の下に作成)',
    get_tag: 'tag の ref オブジェクトを取得',
    get_current_user: '現在の token に対応するユーザー(login / id / プロフィールページ)',
    graphql: '汎用の GraphQL 逃げ道(REST でカバーできないクエリ/ミューテーションに使う)',
    list_user_events: 'ユーザーのイベント(認証ユーザーから見える範囲。自分の非公開イベントを含む)',
    list_user_public_events: 'ユーザーの公開イベント',
    list_org_events: 'org の公開イベントストリーム',
    list_authenticated_user_org_events: 'org 内で認証ユーザーから見えるイベント(非公開リポジトリを含む)',
    list_repo_events: 'リポジトリのイベント',
    list_commits: 'commit を一覧表示(作成者/パス/期間で絞り込み可)',
    get_commit: 'commit を 1 件取得(stats とファイルの diff を含む)',
    compare_commits: '2 つの ref を比較(base...head)',
    list_check_runs_for_ref: 'ref の check runs を一覧表示(CI の状態)',
    search_repos: 'リポジトリを検索(GitHub の検索構文)',
    search_issues_and_prs: 'issue と PR を検索(q で is:pr / is:issue / repo:owner/name を使って絞り込む)',
    get_contribution_brief: '指定リポジトリでログイン中のユーザーの PR と Issue を読み取り専用で集計。同一範囲の完全な記録だけを比較し、指定された代理投稿は別に表示。自動フォローなし。',
    search_commits: 'commit を検索',
    search_code: 'コードを検索(q で repo: / path: / language: を使って絞り込む)',
    search_users: 'ユーザーを検索',
    get_user: 'ユーザーの公開プロフィール',
    list_user_orgs: 'ユーザーの公開 org(1 ページ 100 件)',
    list_authenticated_user_repos: '認証ユーザーがアクセスできるリポジトリ',
    list_org_repos: 'org のリポジトリ',
    list_workflow_runs: 'workflow run を一覧表示',
    get_workflow_run: 'run を 1 件取得',
    list_workflow_run_jobs: 'run 内の job を一覧表示(steps の状態を含む)',
    list_workflows: 'workflow 定義を一覧表示',
    dispatch_workflow: 'workflow_dispatch を実行(書き込み操作。workflow にはファイル名か数値 id を渡せる)',
    rerun_workflow_run: 'run を再実行(書き込み操作)',
    cancel_workflow_run: 'run をキャンセル(書き込み操作)',
    list_workflow_run_artifacts: 'run の artifact を一覧表示',
    download_artifact: 'artifact の zip をユーザーのローカルディレクトリにダウンロード(メイン agent が ghost_call を呼ぶとき、保存先ディレクトリの絶対パスをトップレベルの save_dir パラメータに入れる必要がある)',
    download_run_logs: 'run の全ログ zip をユーザーのローカルディレクトリにダウンロード(ghost_call のトップレベル save_dir パラメータが必要)',
    list_releases: 'release を一覧表示',
    get_release_by_tag: 'tag から release を取得',
    create_release: 'release を作成(書き込み操作)',
    get_latest_release: '最新の公開済み release',
    list_release_assets: 'release のアセットを一覧表示',
    list_notifications: '通知を一覧表示',
    mark_notification_read: '通知スレッドを既読にする',
    list_org_members: 'org のメンバー',
    list_org_teams: 'org のチーム',
    list_team_members: 'チームのメンバー',
    list_team_repos: 'チームがアクセスできるリポジトリ',
    list_gists: '認証ユーザーの gist を一覧表示',
    get_gist: 'gist を 1 件取得(ファイル内容を含む)',
    get_ref: 'ref を 1 件取得(例: heads/main、tags/v1.0.0)',
    create_branch: 'ブランチを作成(from_sha と from_ref はどちらか一方。両方省略するとリポジトリの既定ブランチから作成)',
    create_ref: '生の ref を作成(refs/heads/… または refs/tags/…)',
    get_tree: 'git tree を取得(recursive=true でツリー全体を取得。truncated フラグに注意)',
    create_tree: 'git tree を作成',
    create_commit: 'commit オブジェクトを作成(ref は動かさない。ブランチを更新するには create_ref / push_files を使う)',
    push_files: '複数ファイルを 1 つの commit としてアトミックにブランチへ push(head を読む → blob/tree/commit を作成 → ref を fast-forward。書き込み操作)',
    list_issue_reactions: 'issue の reaction を一覧表示(' + REACTION_DOC + ')',
    add_issue_reaction: 'issue に reaction を追加',
    list_issue_comment_reactions: 'issue コメントの reaction を一覧表示',
    add_issue_comment_reaction: 'issue コメントに reaction を追加',
    list_pull_request_review_comment_reactions: 'PR の行コメントの reaction を一覧表示',
    add_pull_request_review_comment_reaction: 'PR の行コメントに reaction を追加',
  },
  ko: {
    list_issues: 'issue 목록 조회(PR도 pull_request 필드와 함께 결과에 포함되니 주의)',
    get_issue: 'issue 1건 조회',
    create_issue: 'issue 생성(쓰기 작업. 내용은 먼저 사용자에게 확인)',
    list_issue_comments: 'issue/PR 댓글 목록 조회',
    add_issue_comment: 'issue/PR에 댓글 추가(쓰기 작업)',
    update_issue_labels: 'label을 증분으로 추가·삭제(현재 label을 읽고 병합해 다시 기록)',
    update_issue: 'issue 수정(제목/본문/열기·닫기/label/assignee. 쓰기 작업)',
    add_issue_assignees: 'assignee 추가',
    remove_issue_assignees: 'assignee 제거',
    add_issue_labels: 'label 추가(기존 label은 유지)',
    remove_issue_label: 'label 1개 삭제',
    get_label: '저장소의 label 정의 1건 조회',
    list_sub_issues: '하위 issue 목록 조회',
    add_sub_issue: '하위 issue 추가(sub_issue_id는 issue의 전역 id이며 number가 아님)',
    list_pull_requests: 'PR 목록 조회',
    get_pull_request: 'PR 1건 조회(merged / draft / mergeable 상태 포함)',
    create_pull_request: 'PR 생성(쓰기 작업. fork 간 head는 "owner:branch" 형식)',
    list_pull_request_files: 'PR 변경 파일 목록 조회(patch 포함. 큰 PR은 페이지를 나눠 조회)',
    list_pull_request_commits: 'PR의 commit 목록 조회',
    list_pull_request_reviews: 'review 목록 조회(approve / request_changes / comment. node_id는 pending review 라인 댓글에 사용)',
    list_pull_request_review_comments: '인라인 코드 댓글 목록 조회',
    merge_pull_request: 'PR 병합(쓰기 작업. 먼저 사용자에게 확인)',
    update_pull_request: 'PR 수정(제목/본문/열기·닫기/base. 쓰기 작업)',
    create_pull_request_review: 'review를 한 번에 제출(인라인 댓글 포함 가능. 쓰기 작업)',
    create_pull_request_review_comment: '인라인 댓글 1건 작성(쓰기 작업)',
    reply_pull_request_review_comment: '인라인 댓글에 답글(스레드 루트를 자동으로 찾음)',
    request_pull_request_reviewers: 'reviewer 요청',
    remove_pull_request_reviewers: '요청한 reviewer 제거',
    list_pull_request_requested_reviewers: '요청했지만 아직 review하지 않은 reviewer 목록',
    create_pending_pull_request_review: 'pending review 시작(이후 add_pending_pull_request_review_comment로 라인 댓글을 모은 뒤 마지막에 submit)',
    add_pending_pull_request_review_comment: 'pending review에 인라인 댓글 추가(GraphQL. review_node_id는 review의 node_id로 PRR_로 시작)',
    submit_pending_pull_request_review: 'pending review 제출(쓰기 작업)',
    delete_pending_pull_request_review: 'pending review 삭제',
    dismiss_pull_request_review: '제출된 review를 dismiss(쓰기 작업)',
    list_pull_request_review_threads: 'review 스레드 목록 조회(GraphQL. resolved/outdated, path/line, 스레드별 처음 50개 댓글, 페이지 cursor 포함)',
    resolve_review_thread: 'review 스레드 resolve(GraphQL. thread_id는 PRRT_로 시작하는 node id)',
    unresolve_review_thread: 'review 스레드 unresolve(GraphQL)',
    update_pull_request_branch: 'base의 최신 코드를 PR head 브랜치에 병합(202로 접수)',
    request_copilot_review: 'Copilot bot을 reviewer로 추가',
    list_branches: '브랜치 목록 조회(한 페이지 100개)',
    list_labels: '저장소 label 목록 조회(한 페이지 100개)',
    ensure_labels: 'label이 존재하도록 보장(없는 것은 기본 색으로 생성, 있는 것은 건너뜀)',
    get_repo: '저장소 메타 정보(기본 브랜치/공개 범위/권한 등)',
    list_tags: 'tag 목록 조회',
    get_readme: 'README 조회(content는 base64)',
    list_deployments: 'deployment 목록 조회',
    get_contents: '파일 내용(base64) 또는 디렉터리 목록 조회. 큰 파일(>1MB)은 download_url 메타데이터만 반환',
    list_repo_topics: 'topics 목록 조회',
    replace_repo_topics: 'topics 전체 교체(쓰기 작업. 빈 배열을 넘기면 모두 삭제)',
    list_repo_contributors: '기여자 목록 조회',
    list_repo_languages: '언어별 바이트 통계',
    list_stargazers: 'star한 사용자 목록 조회',
    list_forks: 'fork 목록 조회',
    create_fork: '저장소 fork(쓰기 작업)',
    list_repo_collaborators: '협업자 목록 조회',
    list_repo_hooks: 'webhook 목록 조회(한 페이지 100개)',
    list_branch_protection: '브랜치 보호 설정 조회(보호되지 않았으면 404)',
    create_or_update_file_contents: '파일 1개 생성/수정(content는 반드시 base64. 기존 파일 수정 시 현재 blob sha 필요. 쓰기 작업)',
    delete_file: '파일 1개 삭제(현재 blob sha 필요. 쓰기 작업)',
    create_repository: '저장소 생성(쓰기 작업. org를 지정하면 해당 org 아래에 생성)',
    get_tag: 'tag의 ref 객체 조회',
    get_current_user: '현재 token에 해당하는 사용자(login / id / 프로필 페이지)',
    graphql: '범용 GraphQL 우회 수단(REST로 처리할 수 없는 쿼리/뮤테이션에 사용)',
    list_user_events: '사용자 이벤트(인증된 사용자에게 보이는 범위. 자신의 비공개 이벤트 포함)',
    list_user_public_events: '사용자의 공개 이벤트',
    list_org_events: 'org의 공개 이벤트 스트림',
    list_authenticated_user_org_events: 'org 안에서 인증된 사용자에게 보이는 이벤트(비공개 저장소 포함)',
    list_repo_events: '저장소 이벤트',
    list_commits: 'commit 목록 조회(작성자/경로/기간으로 필터 가능)',
    get_commit: 'commit 1건 조회(stats와 파일 diff 포함)',
    compare_commits: '두 ref 비교(base...head)',
    list_check_runs_for_ref: 'ref의 check runs 목록 조회(CI 상태)',
    search_repos: '저장소 검색(GitHub 검색 문법)',
    search_issues_and_prs: 'issue와 PR 검색(q에 is:pr / is:issue / repo:owner/name으로 범위 축소)',
    get_contribution_brief: '지정한 저장소에서 현재 계정의 PR과 이슈를 요청 시 읽기 전용으로 요약합니다. 범위가 같은 전체 스냅샷만 비교하고 지정된 대리 등록 항목은 따로 표시합니다. 자동 추적 없음.',
    search_commits: 'commit 검색',
    search_code: '코드 검색(q에 repo: / path: / language:로 범위 축소)',
    search_users: '사용자 검색',
    get_user: '사용자 공개 프로필',
    list_user_orgs: '사용자의 공개 org(한 페이지 100개)',
    list_authenticated_user_repos: '인증된 사용자가 접근할 수 있는 저장소',
    list_org_repos: 'org의 저장소',
    list_workflow_runs: 'workflow run 목록 조회',
    get_workflow_run: 'run 1건 조회',
    list_workflow_run_jobs: 'run의 job 목록 조회(steps 상태 포함)',
    list_workflows: 'workflow 정의 목록 조회',
    dispatch_workflow: 'workflow_dispatch 실행(쓰기 작업. workflow에는 파일 이름 또는 숫자 id 전달 가능)',
    rerun_workflow_run: 'run 재실행(쓰기 작업)',
    cancel_workflow_run: 'run 취소(쓰기 작업)',
    list_workflow_run_artifacts: 'run의 artifact 목록 조회',
    download_artifact: 'artifact zip을 사용자 로컬 디렉터리로 다운로드(메인 agent가 ghost_call을 호출할 때 저장할 디렉터리의 절대 경로를 최상위 save_dir 파라미터에 넣어야 함)',
    download_run_logs: 'run 전체 로그 zip을 사용자 로컬 디렉터리로 다운로드(ghost_call 최상위 save_dir 파라미터 필요)',
    list_releases: 'release 목록 조회',
    get_release_by_tag: 'tag로 release 조회',
    create_release: 'release 생성(쓰기 작업)',
    get_latest_release: '최신 게시 release',
    list_release_assets: 'release 자산 목록 조회',
    list_notifications: '알림 목록 조회',
    mark_notification_read: '알림 스레드를 읽음으로 표시',
    list_org_members: 'org 멤버',
    list_org_teams: 'org 팀',
    list_team_members: '팀 멤버',
    list_team_repos: '팀이 접근할 수 있는 저장소',
    list_gists: '인증된 사용자의 gist 목록 조회',
    get_gist: 'gist 1건 조회(파일 내용 포함)',
    get_ref: 'ref 1건 조회(예: heads/main, tags/v1.0.0)',
    create_branch: '브랜치 생성(from_sha와 from_ref 중 하나만. 둘 다 생략하면 저장소 기본 브랜치에서 생성)',
    create_ref: '원시 ref 생성(refs/heads/… 또는 refs/tags/…)',
    get_tree: 'git tree 조회(recursive=true면 전체 트리. truncated 플래그 주의)',
    create_tree: 'git tree 생성',
    create_commit: 'commit 객체 생성(ref는 움직이지 않음. 브랜치를 갱신하려면 create_ref / push_files 사용)',
    push_files: '여러 파일을 하나의 commit으로 브랜치에 원자적으로 push(head 읽기 → blob/tree/commit 생성 → ref fast-forward. 쓰기 작업)',
    list_issue_reactions: 'issue의 reaction 목록 조회(' + REACTION_DOC + ')',
    add_issue_reaction: 'issue에 reaction 추가',
    list_issue_comment_reactions: 'issue 댓글의 reaction 목록 조회',
    add_issue_comment_reaction: 'issue 댓글에 reaction 추가',
    list_pull_request_review_comment_reactions: 'PR 라인 댓글의 reaction 목록 조회',
    add_pull_request_review_comment_reaction: 'PR 라인 댓글에 reaction 추가',
  },
};

/** 把目录文本里的 {{key}} 注释按当前语言展开;缺的注释回退英文。 */
function renderCatalogText(text) {
  var notes = PARAM_NOTES[currentLocale()];
  return String(text).replace(/\{\{(\w+)\}\}/g, function (match, key) {
    if (Object.prototype.hasOwnProperty.call(notes, key)) return notes[key];
    return Object.prototype.hasOwnProperty.call(PARAM_NOTES[LOCALE_FALLBACK], key) ? PARAM_NOTES[LOCALE_FALLBACK][key] : match;
  });
}

/** zh-CN 用 op() 旁的原文,其余语言查对照表,缺项回退英文。 */
function localizedCatalog(table, zhText, key) {
  if (currentLocale() === 'zh-CN') return renderCatalogText(zhText);
  var own = table[currentLocale()];
  if (own && Object.prototype.hasOwnProperty.call(own, key)) return renderCatalogText(own[key]);
  return renderCatalogText(table[LOCALE_FALLBACK][key]);
}

function categoryDesc(cat) {
  return localizedCatalog(CATEGORY_DESC, CATEGORIES[cat], cat);
}

function opDesc(name) {
  return localizedCatalog(OP_DESC, OPS[name].desc, name);
}

function opParams(name) {
  return renderCatalogText(OPS[name].params);
}

/* ── list_tools / call_tool 元工具 ─────────────────────────────────── */

function listTools(args) {
  var category = args && args.category ? String(args.category) : '';
  if (!category) {
    var overview = {};
    for (var cat in CATEGORIES) {
      if (!Object.prototype.hasOwnProperty.call(CATEGORIES, cat)) continue;
      overview[cat] = { count: 0, description: categoryDesc(cat) };
    }
    for (var name in OPS) {
      if (!Object.prototype.hasOwnProperty.call(OPS, name)) continue;
      overview[OPS[name].cat].count++;
    }
    return {
      ok: true,
      result: {
        categories: overview,
        hint: t('overviewHint'),
      },
    };
  }
  if (!CATEGORIES[category]) {
    return { ok: false, message: t('unknownCategory', { category: category, available: Object.keys(CATEGORIES).join(' / ') }) };
  }
  var tools = [];
  for (var n in OPS) {
    if (!Object.prototype.hasOwnProperty.call(OPS, n)) continue;
    if (OPS[n].cat !== category) continue;
    tools.push({ name: n, description: opDesc(n), params: opParams(n) });
  }
  return {
    ok: true,
    result: { category: category, tools: tools, hint: t('categoryHint') },
  };
}

async function callTool(args, callId) {
  var name = args && args.name ? String(args.name) : '';
  if (name === 'get_contribution_brief' && args.out_file) return fail(t('briefScope'));
  if (!name) return fail(t('requiredName'));
  var entry = OPS[name];
  if (!entry) {
    return fail(t('unknownOperation', { name: name, categories: Object.keys(CATEGORIES).join(' / ') }));
  }
  var inner = args.args && typeof args.args === 'object' ? args.args : {};
  // save_dir / dir 票据由主机注入在 call_tool 这一层,下传给具体操作。
  if (args.save_deposit) inner.save_deposit = args.save_deposit;
  if (args.dir_deposit) inner.dir_deposit = args.dir_deposit;
  var out = await entry.run(inner, callId);
  if (out.err) {
    // 失败带上参数说明,供 AI 自纠重试(两段式约定)。
    return fail(t('withOperationParams', { error: out.err, params: opParams(name) }));
  }
  if (out.result) return { ok: true, result: out.result };
  var outFile = typeof args.out_file === 'string' && args.out_file.trim() ? args.out_file.trim() : null;
  return deliver(out.data, Boolean(args.raw), outFile, callId, out.ssoPartialOrgs);
}

/* ── PR 卡片(pr_card)─────────────────────────────────────────────────
 * Agent 想问用户要不要发 PR 时调用;发出后同一张卡片接着显示 PR 状态和后续操作。
 * - 宿主卡片沙箱没有脚本、SVG 和 class:图标用 CSS 画,按钮文字由 aria-label 经
 *   ::before 生成——手机端只投影纯文本 + 原生按钮,正文里不会混进按钮字;
 * - 发 PR / 跟进 / 停止:凭点击票据让本任务的 Agent 接着做(agent.run
 *   continue;[UI_ACTION_TRIGGER] 前缀让这条代发消息不在对话里显示,卡片本身
 *   显示进度);查看改动与设置开关只在本地重画卡片;
 * - 卡片状态按 card_id(首次调用的 callId)存在私有数据目录,两项设置存 /kv;
 *   之后的 pr_card 调用带 sourceCallId 原地更新原卡片;
 * - to_latest:卡片挪到当前这次调用(本轮末尾)显示,card_id 不变。显示位置记在
 *   card.anchor,新位置另存一份指回 card_id 的别名,点击新位置时据此找回状态;
 *   旧位置声明 supersededBy 由 Cindy 藏起,不认得的旧版缩成一行「最新状态在下方」。
 * ──────────────────────────────────────────────────────────────────── */

var PR_CARD_DIR = 'pr-cards';
/**
 * 私有目录保留策略:
 * - 超出 PR_CARD_KEEP 时先清理失效/过期别名与较早的已结束(merged / closed)卡片(同时保留最近 PR_CARD_ENDED_MIN 张便于改设置);
 * - 仍开放(含草稿)与待确认(ask)的卡片不会被已结束卡片挤掉,仅在总数超出 PR_CARD_MAX(低于宿主 2000 文件配额)时合并按最近使用时间兜底淘汰(同时间优先淘汰 ask);
 * - 进行中操作、活跃跟进以及指向真实存活调度的卡片及其当前锚点别名永不淘汰;调度已被删的陈旧记录不再永久占位。
 */
var PR_CARD_KEEP = 200;
var PR_CARD_ENDED_MIN = 50;
var PR_CARD_MAX = 1000;
var PR_CARD_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
var PR_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
var PR_FILES_KEPT = 50;
var PR_TITLE_MAX = 120;
var PR_TRIGGER = '[UI_ACTION_TRIGGER]';

/*
 * PR 域单一同步 FIFO 到达序列器：
 * - card 按到达顺序启动。只有已保存预约、正等宿主创建调度的卡可以暂让执行位给独立 PR；
 * - settings-read（pr_follow_settings）仅受早于自身到达或在途的 settings-write 约束，
 *   不等待慢速 card 网络 I/O，彻底消除队头阻塞；
 * - settings-write 等待全部先到在途/排队条目（含在途只读），保证先到读取看到写前状态且写不饥饿。
 */
var prSequencerQueue = [];
var prSequencerActiveReads = 0;
var prSequencerActiveCard = false;
var prSequencerActiveWrite = false;
var prPendingCreates = [];
var PR_WAIT_FOR_EXCLUSIVE = {};

// Keep one execution slot for all card state, directory scans and GitHub work.
// At most two cards (including the slot holder) can be in flight. A receipt
// must regain the slot BEFORE reconciliation or even a compatibility fallback.
async function sendPrScheduleCreate(card, input, callId) {
  var request = prSchedule('schedule_create', input);
  if (!callId || input.targetSessionId !== card.sessionId || card.scheduleId ||
      card.scheduleTargetSessionId || !Number.isSafeInteger(card.pr.number) || card.pr.number <= 0) return request;
  var pending = {
    url: followUrl(card), sessionId: card.sessionId, cardId: card.id,
    ids: [card.id, prAnchor(card), callId], resume: null,
  };
  prPendingCreates.push(pending);
  prSequencerActiveCard = false;
  drainPrSequencer();
  try {
    return await request;
  } finally {
    await new Promise(function (resume) {
      pending.resume = resume;
      drainPrSequencer();
    });
  }
}

function canStartPrCard(entry) {
  if (!prPendingCreates.length) return true;
  var a = entry.cardArgs;
  if (prPendingCreates.length > 1 || !a || a.card_id != null || a.to_latest ||
      a.claim_follow || a.following !== undefined || a.paused_schedule_id !== undefined ||
      (typeof a.pr !== 'string' && typeof a.pr !== 'number')) return false;
  var pending = prPendingCreates[0];
  var ref = parsePrRef(a.pr, prText(a.repo));
  var session = a.session_context && a.session_context.session_id;
  return typeof session === 'string' && session && session !== pending.sessionId &&
    ref && PR_REPO_RE.test(ref.repo) && Number.isSafeInteger(ref.number) && ref.number > 0 &&
    prFollowUrl(ref.repo, ref.number) !== pending.url;
}

// Even without card_id a tool can adopt a peer or reconcile an old schedule.
// Reuse its strict directory scan to prove disjoint ownership before any effects.
function independentPrCard(snapshot, candidates, pending, sessionId, callId) {
  var saved = snapshot.items.find(function (item) { return item.id === pending.cardId; });
  if (snapshot.truncated || !saved || saved.record.scheduleAction !== 'start' ||
      saved.record.sessionId !== pending.sessionId || !saved.record.pr ||
      followUrl(saved.record) !== pending.url || !PR_CARD_ID_RE.test(callId) ||
      pending.ids.includes(callId)) return false;
  if (snapshot.items.some(function (item) {
    return item.record.id !== item.id || item.id === callId ||
      item.record.anchor === callId || item.record.alias === callId;
  })) return false;
  return candidates.every(function (c) {
    return c.sessionId === sessionId && !c.scheduleId && !c.scheduleTargetSessionId &&
      !c.pending && !c.scheduleAction && !c.following && !c.scheduleError && !c.scheduleStatus &&
      !pending.ids.includes(c.id) && !pending.ids.includes(prAnchor(c));
  });
}

function dispatchPrSequencerEntry(entry) {
  if (entry.kind === 'settings-read') prSequencerActiveReads++;
  else if (entry.kind === 'settings-write') prSequencerActiveWrite = true;
  else prSequencerActiveCard = true;

  var released = false;
  function release() {
    if (released) return;
    released = true;
    if (entry.kind === 'settings-read') prSequencerActiveReads--;
    else if (entry.kind === 'settings-write') prSequencerActiveWrite = false;
    else prSequencerActiveCard = false;
    drainPrSequencer();
  }

  // Locale initialization must wait inside the reserved position too.
  Promise.resolve()
    .then(ensureLocale)
    .then(function () { return entry.fn(); })
    .then(
      function (val) {
        if (val === PR_WAIT_FOR_EXCLUSIVE) {
          // The read-only scan found a conflict. Keep this card ahead of all
          // later work and re-read under exclusive ownership, without spinning.
          entry.cardArgs = null;
          prSequencerQueue.unshift(entry);
          release();
          return;
        }
        release();
        entry.resolve(val);
      },
      function (err) {
        release();
        entry.reject(err);
      }
    );
}

function drainPrSequencer() {
  // A queued write waits for these cards, so their continuations must never
  // queue behind it. Restoring the slot is synchronous, as for a new arrival.
  if (!prSequencerActiveCard && !prSequencerActiveWrite) {
    var ready = prPendingCreates.findIndex(function (pending) { return pending.resume; });
    if (ready !== -1) {
      prSequencerActiveCard = true;
      prPendingCreates.splice(ready, 1)[0].resume();
    }
  }
  var blockedWrite = false;
  var blockedCardOrWrite = false;
  var i = 0;
  while (i < prSequencerQueue.length) {
    var entry = prSequencerQueue[i];
    if (entry.kind === 'settings-read') {
      if (!prSequencerActiveWrite && !blockedWrite) {
        prSequencerQueue.splice(i, 1);
        dispatchPrSequencerEntry(entry);
        continue;
      }
      i++;
      continue;
    }
    if (entry.kind === 'card') {
      if (!prSequencerActiveCard && !prSequencerActiveWrite && !blockedCardOrWrite && canStartPrCard(entry)) {
        prSequencerQueue.splice(i, 1);
        dispatchPrSequencerEntry(entry);
        continue;
      }
      blockedCardOrWrite = true;
      i++;
      continue;
    }
    if (
      i === 0 &&
      prSequencerActiveReads === 0 &&
      prPendingCreates.length === 0 &&
      !prSequencerActiveCard &&
      !prSequencerActiveWrite
    ) {
      prSequencerQueue.splice(i, 1);
      dispatchPrSequencerEntry(entry);
      break;
    }
    blockedWrite = true;
    blockedCardOrWrite = true;
    i++;
  }
}

function enqueuePr(fn, kind, options) {
  var normalizedKind =
    kind === 'settings-read' || kind === 'card' || kind === 'settings-write'
      ? kind
      : 'settings-write';
  var userClick = !!(options && options.userClick);
  return new Promise(function (resolve, reject) {
    var entry = {
      kind: normalizedKind,
      fn: fn,
      resolve: resolve,
      reject: reject,
      background: !!(options && options.background),
      cardArgs: options && options.cardArgs,
    };
    // A user's click goes ahead of background work queued at the end that has not started yet
    // (timer refreshes, the wake-up scan), so on a slow network it does not wait for them. It never
    // passes tool calls, settings writes or earlier clicks: their FIFO order is a write barrier.
    var at = prSequencerQueue.length;
    if (userClick) {
      while (at > 0 && prSequencerQueue[at - 1].background) at--;
    }
    prSequencerQueue.splice(at, 0, entry);
    drainPrSequencer();
  });
}

/* ── 点击回执 ──
 * 新版宿主在 card-action 里带 clickId,并在这一下得到答复前让按钮一直显示「处理中」。
 * 开始处理时回 accepted;处理完回 done，即使卡片更新未送达;操作本身出错回 rejected。
 * 旧版宿主不带 clickId,什么都不发。 */
class ActionsCardDeliveryError extends Error {}

async function sendCardUpdate(msg) {
  try {
    var receipt = await cindy.send(msg);
    return !receipt || receipt.ok !== false;
  } catch (e) { return false; }
}

function ackCardClick(msg, status) {
  if (!msg || typeof msg.clickId !== 'string' || !msg.clickId) return;
  Promise.resolve()
    .then(function () { return cindy.send({ type: 'card-action-ack', clickId: msg.clickId, status: status }); })
    .catch(function () {});
}

async function runCardClick(msg, fn) {
  var started = Date.now();
  ackCardClick(msg, 'accepted');
  try {
    var result = await fn();
    ackCardClick(msg, 'done');
    return result;
  } catch (err) {
    ackCardClick(msg, err instanceof ActionsCardDeliveryError ? 'done' : 'rejected');
    throw err;
  } finally {
    var spent = Date.now() - started;
    if (spent >= 4000 && typeof console !== 'undefined' && console.info) {
      console.info('[cindy-github] card action ' + String(msg.actionId || '') + ' took ' + spent + 'ms');
    }
  }
}

function prEsc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

/* ── 卡片状态(私有数据目录)与设置(/kv) ── */

var PR_CARD_READ_BATCH = 16;
var prCardFileCache = Object.create(null);

function prHasStatMeta(entry) {
  return Boolean(
    entry &&
    typeof entry.mtime === 'number' && entry.mtime >= 1e9 &&
    typeof entry.bytes === 'number' && entry.bytes > 1
  );
}

function prCloneRecord(record) {
  return record ? JSON.parse(JSON.stringify(record)) : null;
}

function prCardPath(id) {
  return PR_CARD_DIR + '/' + id + '.json';
}

async function deletePrCardFile(path) {
  delete prCardFileCache[path];
  try {
    var r = await cindy.send({ type: 'fs-request', root: 'data', op: 'delete', path: path });
    return Boolean(r && r.ok && r.existed !== false);
  } catch (e) {
    return false;
  }
}

async function repairPrCardAlias(anchorId, cardId) {
  var path = prCardPath(anchorId);
  delete prCardFileCache[path];
  try {
    await cindy.send({
      type: 'fs-request', root: 'data', op: 'write',
      path: path, content: JSON.stringify({ id: anchorId, alias: cardId }),
    });
  } catch (e) {}
}

/**
 * Scan pr-cards/ using a single list IPC + stat-validated in-memory cache.
 * Unchanged files (matching real mtime + bytes) require 0 read IPCs; new or
 * modified files are read in bounded parallel batches instead of serially.
 */
async function syncPrCardDir(options) {
  var opts = options || {};
  var strict = opts.strict === true;
  var listing;
  try {
    listing = await cindy.send({ type: 'fs-request', root: 'data', op: 'list', path: PR_CARD_DIR });
  } catch (e) {
    if (strict) throw new Error(t('prCardRecordsUnreadable'));
    return { ok: false, items: [], truncated: false, readFailed: true, unreadIds: Object.create(null) };
  }
  if (listing && !listing.ok && listing.errorCode === 'NOT_FOUND') {
    prCardFileCache = Object.create(null);
    return { ok: true, missing: true, entryCount: 0, items: [], truncated: false, readFailed: false, unreadIds: Object.create(null) };
  }
  if (!listing || !listing.ok || !Array.isArray(listing.entries)) {
    if (strict) throw new Error(t('prCardRecordsUnreadable'));
    return { ok: false, items: [], truncated: false, readFailed: true, unreadIds: Object.create(null) };
  }
  var present = Object.create(null);
  var items = [];
  var toRead = [];
  for (var i = 0; i < listing.entries.length; i++) {
    var entry = listing.entries[i];
    var path = entry && entry.path;
    var match = typeof path === 'string' && /^pr-cards\/([A-Za-z0-9_-]{1,64})\.json$/.exec(path);
    if (!match) continue;
    present[path] = true;
    var mtime = typeof entry.mtime === 'number' ? entry.mtime : 0;
    var cached = prCardFileCache[path];
    if (cached && prHasStatMeta(entry) && cached.mtime === entry.mtime && cached.bytes === entry.bytes) {
      items.push({ id: match[1], path: path, mtime: mtime, record: prCloneRecord(cached.record) });
    } else {
      toRead.push({ id: match[1], path: path, mtime: mtime, entry: entry });
    }
  }
  var cachedPaths = Object.keys(prCardFileCache);
  for (var c = 0; c < cachedPaths.length; c++) {
    if (!present[cachedPaths[c]]) delete prCardFileCache[cachedPaths[c]];
  }
  var unreadIds = Object.create(null);
  var readFailed = false;
  for (var start = 0; start < toRead.length; start += PR_CARD_READ_BATCH) {
    var chunk = toRead.slice(start, start + PR_CARD_READ_BATCH);
    var results = await Promise.all(chunk.map(async function (task) {
      var saved;
      try {
        saved = await cindy.send({ type: 'fs-request', root: 'data', op: 'read', path: task.path });
      } catch (e) {
        return { task: task, err: e };
      }
      return { task: task, saved: saved };
    }));
    for (var j = 0; j < results.length; j++) {
      var res = results[j];
      var task = res.task;
      var saved = res.saved;
      if (res.err || !saved || !saved.ok) {
        if (strict) throw new Error(t('prCardRecordsUnreadable'));
        if (res.err || !saved || saved.errorCode !== 'NOT_FOUND') {
          readFailed = true;
          unreadIds[task.id] = true;
        }
        continue;
      }
      var record;
      try {
        record = JSON.parse(saved.content);
      } catch (e) {
        if (strict) throw new Error(t('prCardRecordsUnreadable'));
        unreadIds[task.id] = true;
        continue;
      }
      if (!record || typeof record !== 'object') {
        if (strict) throw new Error(t('prCardRecordsUnreadable'));
        unreadIds[task.id] = true;
        continue;
      }
      if (prHasStatMeta(task.entry)) {
        prCardFileCache[task.path] = {
          mtime: task.entry.mtime,
          bytes: task.entry.bytes,
          record: prCloneRecord(record),
        };
      }
      items.push({ id: task.id, path: task.path, mtime: task.mtime, record: record });
    }
  }
  return {
    ok: true,
    missing: false,
    entryCount: listing.entries.length,
    items: items,
    truncated: Boolean(listing.truncated),
    readFailed: readFailed,
    unreadIds: unreadIds,
  };
}

async function findPrCardByAnchor(anchorId) {
  var scan = await syncPrCardDir({ strict: false });
  if (!scan.ok) return { card: null, status: 'error' };
  if (scan.missing) return { card: null, status: 'missing' };
  for (var i = 0; i < scan.items.length; i++) {
    var item = scan.items[i];
    var record = item.record;
    if (!record || record.alias || record.id !== item.id) continue;
    if (record.anchor === anchorId) {
      return { card: record, status: 'ok', missingAlias: true };
    }
  }
  return { card: null, status: scan.readFailed || scan.truncated ? 'error' : 'missing' };
}

async function lookupPrCard(id, viaAlias) {
  var r;
  try {
    r = await cindy.send({ type: 'fs-request', root: 'data', op: 'read', path: prCardPath(id) });
  } catch (e) {
    return { card: null, status: 'error' };
  }
  if (!r || !r.ok) {
    if (r && r.errorCode === 'NOT_FOUND') {
      return viaAlias ? { card: null, status: 'missing' } : findPrCardByAnchor(id);
    }
    return { card: null, status: 'error' };
  }
  var card;
  try {
    card = JSON.parse(r.content);
  } catch (e) {
    return { card: null, status: 'error' };
  }
  if (!card || card.id !== id) return { card: null, status: 'error' };
  // 挪过位置的卡片:新位置的点击带的是别名,只跟一层。
  if (card.alias) {
    return !viaAlias && PR_CARD_ID_RE.test(card.alias)
      ? lookupPrCard(card.alias, true)
      : { card: null, status: 'error' };
  }
  return { card: card, status: 'ok' };
}

async function readPrCard(id, viaAlias) {
  return (await lookupPrCard(id, viaAlias)).card;
}

/** 卡片现在显示在哪次调用上:挪过位置的是 anchor,否则是 card_id 本身。 */
function prAnchor(card) {
  return card.anchor || card.id;
}

async function savePrCard(card) {
  // The claim clock lives with the record, so no path that saves a claim can leave it untimed.
  if (!prPendingTimed(card)) { delete card.claimedAt; delete card.claimKind; delete card.claimReported; }
  else if (typeof card.claimedAt !== 'number') card.claimedAt = Date.now();
  var path = prCardPath(card.id);
  delete prCardFileCache[path];
  var r = await cindy.send({
    type: 'fs-request', root: 'data', op: 'write',
    path: path, content: JSON.stringify(card),
  });
  var saved = Boolean(r && r.ok);
  if (saved && prPendingTimed(card) && !prClaimTimers[card.id] && prClaimRearm(card)) armPrClaimTimer(card.id, prClaimDelay(card));
  return saved;
}

/** The record must stop saying "following is starting" once the handoff clearly failed: try a few times. */
async function savePrCardRetry(card) {
  for (var attempt = 0; attempt < 3; attempt++) {
    if (await savePrCard(card)) return true;
  }
  return false;
}

// Runs inside enqueuePr: reserving a follow-up and saving its card are serialized.
// An idle card never permanently owns a PR; active reservations survive restarts.
function unverifiedLegacyFollow(card) {
  // A retryable read failure keeps the old claim without granting Stop or a
  // new start. The next ordinary refresh reconciles it with host facts.
  return !card.scheduleId && card.scheduleStatus === 'unverified';
}

function canPausePrFollow(card) {
  return hasCardScheduler() &&
    card.stage === 'open' &&
    !!card.scheduleId &&
    card.scheduleStatus !== 'expired' &&
    (card.following === true || isBoundStopRetryableError(card)) &&
    !card.pending &&
    !unverifiedLegacyFollow(card) &&
    !boundHookUnverified(card);
}

function canHandoffPrPause(card) {
  return !hasCardScheduler() && card.stage === 'open' && card.following &&
    (!card.scheduleId || !card.managedFollow) && !card.pending && !boundFollowUnverified(card) && !unverifiedLegacyFollow(card);
}

function canDeleteBoundPrSchedule(card) {
  return hasCardScheduler() &&
    !!card.scheduleId &&
    (card.stage === 'merged' || card.stage === 'closed' || (card.stage === 'open' && card.scheduleStatus === 'expired')) &&
    !card.pending &&
    !unverifiedLegacyFollow(card) &&
    !boundHookUnverified(card);
}

function showManualScheduleInfo(card) {
  return !!card && !hasCustomPrHook(card) && boundHookUnverified(card);
}

function manualStopPanelText(card) {
  if (!showManualScheduleInfo(card)) return '';
  return t('prScheduleHookUnverifiedGuidance', { id: card.scheduleId });
}

function canResumePrFollow(card) {
  return card.stage === 'open' && !!(card.pr && !card.pr.draft) && !card.following &&
    !!card.scheduleId && card.scheduleStatus === 'paused' && !card.pending &&
    !unverifiedLegacyFollow(card) && !boundFollowUnverified(card);
}

function isBoundStopError(card) {
  return !!card.scheduleId && !!card.scheduleError && card.scheduleErrorSource === 'stop';
}

function isBoundStopRetryableError(card) {
  return !!card.scheduleId && !!card.scheduleError && (card.scheduleErrorSource === 'stop' || card.scheduleErrorSource === 'read');
}

function boundHookUnverified(card) {
  return !!card.scheduleId && !!card.scheduleError && !isBoundStopRetryableError(card);
}

function boundFollowUnverified(card) {
  return !!card.scheduleId && (card.scheduleStatus === 'unverified' || !!card.scheduleError);
}

function prFollowActive(card) {
  return unverifiedLegacyFollow(card) || card.following === true || !!card.scheduleId || card.pending === 'follow' || card.pending === 'resume' || card.pending === 'pause' || card.pending === 'stop';
}

function prAutoMergeHasFollow(card) {
  return card.following === true && !!card.scheduleId && !boundFollowUnverified(card) && !card.pending;
}

async function verifiedAutoMergeFollow(card) {
  if (!prAutoMergeHasFollow(card)) return false;
  try {
    var row = await prSchedule('schedule_get', { id: card.scheduleId });
    if (!row || row.status !== 'active' || !ownedFollowSchedule(row, card)) return false;
    return !!exactFollowHook(row, card, await cardFollowSkillEnv());
  } catch (_) {
    return false;
  }
}

function prCardInFlightProtected(card) {
  return card.stage === 'publishing' || card.stage === 'unverified' || card.publishPending === true ||
    !!card.pending || !!card.scheduleAction || card.readyUncertain === true;
}

async function readLiveScheduleIdsForPrune() {
  if (!hasSchedulerQuery()) return null;
  var rows;
  try {
    rows = await prSchedule('schedule_list', { compact: true });
  } catch (err) {
    if (err && (err.errorCode === 'INVALID_ARGS' || err.errorCode === 'INVALID_PARAMS')) {
      try {
        rows = await prSchedule('schedule_list', {});
      } catch (_) {
        return null;
      }
    } else {
      return null;
    }
  }
  if (!Array.isArray(rows)) return null;
  var live = Object.create(null);
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!row || typeof row.id !== 'string' || !row.id) return null;
    live[row.id] = true;
  }
  return live;
}

function prCardProtected(card, liveScheduleIds) {
  if (prCardInFlightProtected(card)) return true;
  if (unverifiedLegacyFollow(card)) {
    if (liveScheduleIds && card.scheduleCustomId && (card.stage === 'merged' || card.stage === 'closed')) {
      return !!liveScheduleIds[card.scheduleCustomId];
    }
    return true;
  }
  if (card.scheduleId) {
    if (liveScheduleIds) return !!liveScheduleIds[card.scheduleId];
    if (!hasSchedulerQuery() && (card.stage === 'merged' || card.stage === 'closed') &&
        card.following !== true && !card.scheduleError) {
      return false;
    }
    return true;
  }
  return prFollowActive(card);
}

async function listPrCardCandidates(repo, number, head, snapshot) {
  var scan = snapshot || await syncPrCardDir({ strict: true });
  if (scan.missing) return [];
  var repoLower = repo.toLowerCase();
  var candidates = [];
  for (var i = 0; i < scan.items.length; i++) {
    var record = scan.items[i].record;
    if (record.alias) continue;
    if (String(record.repo).toLowerCase() !== repoLower) continue;
    if (number ? record.pr && record.pr.number === number : !record.pr && record.head === head) candidates.push(record);
  }
  return candidates;
}

function prFollowOwnerSessionId(card) {
  return (card && card.scheduleTargetSessionId) || (card && card.sessionId) || '';
}

function clearCardScheduleTarget(card, preserveSource) {
  if (!card) return;
  if (preserveSource && card.scheduleTargetSessionId) {
    card.dedicatedFollowSource = true;
  }
  delete card.scheduleTargetSessionId;
}

function selectPrCardOwner(candidates, explicitId, sessionId, localOnly) {
  // Only an active (or starting/stopping) follow-up excludes other tasks.
  // A task's own active record wins, so records duplicated before this rule existed can still be stopped by their own task.
  return (!localOnly && (candidates.find(function (c) { return prFollowActive(c) && c.sessionId === sessionId; }) ||
    candidates.find(function (c) { return prFollowActive(c) && c.scheduleTargetSessionId === sessionId; }) ||
    candidates.find(prFollowActive))) || candidates.find(function (c) { return c.sessionId === sessionId; }) ||
    candidates.find(function (c) { return !c.sessionId && c.id === explicitId; }) || null;
}

async function findPrCardOwner(repo, number, head, explicitId, sessionId, localOnly) {
  var candidates = await listPrCardCandidates(repo, number, head);
  return selectPrCardOwner(candidates, explicitId, sessionId, localOnly);
}

function isReconcilableStalePeer(card, sessionId) {
  return !!card && !!card.sessionId && card.sessionId !== sessionId &&
    !prFollowActive(card) && !card.scheduleId && !card.scheduleAction && !card.pending &&
    Boolean(card.scheduleError) && !isPreservedCreateError(card);
}

function buildOtherTaskOwner(row, peerCard, repo, number, pr, stage, head, base) {
  if (peerCard) {
    return Object.assign({}, peerCard, {
      sessionId: row.targetSessionId,
      prNumber: number,
      scheduleId: peerCard.scheduleId || row.id,
      scheduleStatus: peerCard.scheduleStatus || (row.status === 'active' ? null : row.status),
    });
  }
  return {
    id: null,
    sessionId: row.targetSessionId,
    repo: repo,
    prNumber: number,
    pr: pr || null,
    stage: stage || (pr ? pr.state : 'open'),
    head: head || (pr ? pr.head : ''),
    base: base || (pr ? pr.base : ''),
    pending: null,
    scheduleId: row.id,
    scheduleStatus: row.status === 'active' ? null : row.status,
  };
}

/**
 * Resolve another task's sole live PR follow-up schedule when card files alone
 * do not show an active owner (for example after a pre-upgrade verification
 * error on the owning card, a custom hook on another task, or a pruned/missing
 * peer card). If that peer card had a stale verification error, reconcile it in
 * place so both tasks converge cleanly.
 */
async function resolveLiveOtherTaskOwner(repo, number, sessionId, candidates, fallback, opts) {
  if (!repo || !number || !hasSchedulerQuery()) return null;
  var options = opts || {};
  var rows = options.rows;
  if (!rows) {
    try { rows = await schedulesForPrRef(repo, number); }
    catch (_) { return null; }
  }
  var otherRow = otherTaskFollowSchedule(rows, repo, number, sessionId);
  if (!otherRow) {
    // On a fresh read-only card, recognize a custom same-task check without
    // claiming it or creating a second schedule.
    var candidate = options.reportOwnCustom && fallback && rows.length === 1 && rows[0];
    if (candidate && candidate.id && ownedFollowSchedule(candidate, fallback) &&
        (candidate.status === 'active' || candidate.status === 'paused')) {
      try {
        var env = await cardFollowSkillEnv();
        if (exactFollowHook(candidate, fallback, env)) return null;
        var confirmed = await prSchedule('schedule_get', { id: candidate.id });
        if (confirmed && confirmed.id === candidate.id && ownedFollowSchedule(confirmed, fallback) &&
            (confirmed.status === 'active' || confirmed.status === 'paused') &&
            isCustomPrHook(confirmed, fallback) && !exactFollowHook(confirmed, fallback, env)) {
          setCustomPrHook(fallback, confirmed);
        }
      } catch (_) {} // Not enough evidence to classify as custom.
    }
    return null;
  }
  var live;
  try { live = await prSchedule('schedule_get', { id: otherRow.id }); }
  catch (err) {
    if (options.throwOnReadError) throw err;
    return null;
  }
  if (!otherTaskFollowSchedule(live ? [live] : [], repo, number, sessionId)) return null;
  var peerCard = (candidates || []).find(function (c) { return c.sessionId === live.targetSessionId; }) || null;
  if (hasCardScheduler() && peerCard && isReconcilableStalePeer(peerCard, sessionId)) {
    var before = JSON.stringify(peerCard);
    await reconcileLegacyFollow(peerCard, null, false, false, false, [live]);
    if (JSON.stringify(peerCard) !== before && await savePrCard(peerCard)) {
      await deliverPrCard(peerCard, options.settings || await readPrSettings(), null, null);
    }
    // If reconciliation's final schedule_get saw the schedule vanish or change owner,
    // do not return a stale owner snapshot from the earlier read.
    if (!peerCard.scheduleId && (!peerCard.scheduleError ||
        (peerCard.scheduleErrorSource === 'verify' &&
          [t('prOwnershipUnknown'), t('prFollowOtherTask', { id: live.id })].some(function (detail) {
            return peerCard.scheduleError === t('prScheduleFailed', { detail: detail });
          })))) {
      return null;
    }
  }
  var base = fallback || {};
  return buildOtherTaskOwner(live, peerCard, repo, number, base.pr, base.stage, base.head, base.base);
}

/**
 * Verify a peer card's bound schedule against the live scheduler before letting
 * it block the current task as `existing_task`. If the bound schedule was
 * deleted, expired, retargeted to another PR, or rebound to another session
 * (for example after the original follow-up task was deleted), clear the stale
 * peer card or hand back the rebound schedule so the new owner can adopt it.
 * Fails closed on scheduler read errors or failed persistence.
 */
async function reconcileStalePeerOwner(owner, sessionId, settings) {
  if (!owner || !owner.sessionId || owner.sessionId === sessionId ||
      owner.scheduleTargetSessionId === sessionId ||
      !owner.scheduleId || owner.scheduleAction || !owner.pr || !owner.pr.number ||
      !hasSchedulerQuery()) {
    return null;
  }
  var live;
  try {
    live = await prSchedule('schedule_get', { id: owner.scheduleId });
  } catch (_) {
    return null;
  }
  if (live !== null) {
    var unverified = { kind: 'unverified', owner: Object.assign({}, owner, { scheduleStatus: 'unverified' }) };
    if (!live || live.id !== owner.scheduleId) return unverified;
    if (live.status !== 'expired') {
      if (live.status !== 'active' && live.status !== 'paused') return unverified;
      var url = followUrl(owner);
      var trigger = live.prTrigger && live.prTrigger.url;
      var triggerPr = typeof trigger === 'string' ? parsePrRef(trigger.toLowerCase(), '') : null;
      if (!triggerPr || prFollowUrl(triggerPr.repo, triggerPr.number) === url) {
        if (!live.targetSessionId || !isFollowScheduleForUrl(live, url)) return unverified;
        if (live.targetSessionId === prFollowOwnerSessionId(owner)) return null;
        if (hasCardScheduler() && live.targetSessionId === sessionId) return { kind: 'rebound-to-self', live: live };
      }
    }
  }
  var hadPendingFollow = owner.pending === 'follow' || owner.pending === 'resume' ||
    owner.pending === 'pause' || owner.pending === 'stop';
  if (hadPendingFollow) {
    owner.pending = null;
    delete owner.claimedAt;
    delete owner.claimKind;
  }
  owner.legacyHookRepair = null;
  await reconcileBoundSchedule(owner, null);
  owner.note = deriveCardNote(owner);
  if (!(await savePrCard(owner))) return null;
  await deliverPrCard(owner, settings || await readPrSettings(), null, null);
  return { kind: 'cleared' };
}

async function prOtherTask(owner, callId, sessionId, localCard, toLatest, stateOp, prefetchedStatus) {
  var local = localCard && localCard.sessionId === sessionId ? localCard : newPrCard(callId, owner.repo);
  var updating = local.id !== callId;
  local.sessionId = sessionId;
  if (owner.pr) local.pr = owner.pr;
  if (owner.stage) local.stage = owner.stage;
  if (owner.head) local.head = owner.head;
  if (owner.base) local.base = owner.base;
  local.settingsApplied = true;
  delete local.publishPending;
  local.pending = null;
  local.scheduleAction = null;
  local.followNotice = null;
  clearCardScheduleError(local);
  clearLegacyScheduleNotice(local);
  rememberRemoteFollowOwner(local, owner);
  // Never copy the other task's pending or following state into this task.
  var prNumber = local.pr ? local.pr.number : owner.prNumber || null;
  if (prNumber) {
    var status = prefetchedStatus || await fetchPrStatus(local.repo, prNumber, callId);
    if (status.err) {
      if (!local.pr || local.pr.number !== prNumber) {
        if (!status.rateLimited) return fail(t('prFetchFailed', { detail: status.err }));
        local.pr = {
          number: prNumber, title: '', url: 'https://github.com/' + local.repo + '/pull/' + prNumber,
          state: 'unknown', draft: null, base: local.base || '', head: local.head || '',
          ci: null, openThreads: null, mergeState: null, review: null, merge: null, mergeEligible: false, statusPending: true,
        };
        local.stage = 'unverified';
      }
      local.note = status.rateLimited ? formatRateLimitNote(status.retryAt) : t('prFetchFailed', { detail: status.err });
    } else if (status.pr) {
      local.pr = status.pr;
      local.stage = status.pr.state;
      local.note = status.degradedNote || null;
    }
  }
  // The read-only card moves like any other card; its local card_id stays.
  var movedFrom = updating && toLatest && prAnchor(local) !== callId ? await movePrCard(local, callId) : null;
  if (!(await savePrCard(local))) {
    if (movedFrom) await deletePrCardFile(prCardPath(callId));
    return fail(t('prSaveFailed'));
  }
  if (movedFrom) {
    if (movedFrom !== local.id) await deletePrCardFile(prCardPath(movedFrom));
    await sendPrMovedStub(local, movedFrom, callId);
  }
  var shown = await deliverPrCard(local, await readPrSettings(), updating && !movedFrom ? callId : null, owner);
  if (!updating || movedFrom === local.id) await prunePrCards(local.id);
  // A claim or stop report still needs the answer when no card can be shown (IM).
  if (!shown && !stateOp) return fail(t('prCardNotDelivered'));
  var ownerSessionId = prFollowOwnerSessionId(owner);
  var other = {
    disposition: 'existing_task', card_id: local.id, owner_session_id: ownerSessionId,
    task_url: prTaskUrl(ownerSessionId), follow_claimed: false, todo: [], next: t('prOtherTask'),
  };
  if (owner.id) other.owner_card_id = owner.id;
  if (owner.remote) {
    other.owner_device_id = owner.deviceId;
    if (owner.deviceName) other.owner_device_name = owner.deviceName;
  }
  if (!shown) { other.card_shown = false; other.note = t('prCardNotShown'); }
  return { ok: true, result: other };
}

async function prunePrCards(keepId) {
  var scan = await syncPrCardDir({ strict: false });
  if (!scan.ok || scan.missing || scan.entryCount <= PR_CARD_KEEP) return;
  var cards = Object.create(null);
  var cardList = [];
  var aliases = [];
  var unreadIds = scan.unreadIds;
  for (var i = 0; i < scan.items.length; i++) {
    var entry = scan.items[i];
    var entryId = entry.id;
    var record = entry.record;
    if (!record || record.id !== entryId) { unreadIds[entryId] = true; continue; }
    if (record.alias) {
      aliases.push({ id: entryId, path: entry.path, mtime: entry.mtime, targetId: String(record.alias) });
    } else {
      var unit = { id: entryId, path: entry.path, mtime: entry.mtime, record: record, liveAlias: null };
      cards[entryId] = unit;
      cardList.push(unit);
    }
  }
  var deadAliases = [];
  for (var j = 0; j < aliases.length; j++) {
    var alias = aliases[j];
    var owner = cards[alias.targetId];
    if (owner) {
      if (owner.record.anchor === alias.id) owner.liveAlias = alias;
      else deadAliases.push(alias);
    } else if (!scan.truncated && !unreadIds[alias.targetId]) {
      deadAliases.push(alias);
    }
  }
  var remaining = scan.entryCount;
  async function deleteEntry(path) {
    if (prPendingCreates.some(function (p) {
      return p.ids.some(function (id) { return prCardPath(id) === path; });
    })) return false;
    if (!(await deletePrCardFile(path))) return false;
    remaining--;
    return true;
  }
  async function evictUnit(unit) {
    if (!(await deleteEntry(unit.path))) return;
    if (unit.liveAlias) await deleteEntry(unit.liveAlias.path);
  }
  deadAliases.sort(function (a, b) { return a.mtime - b.mtime; });
  for (var d = 0; d < deadAliases.length; d++) {
    await deleteEntry(deadAliases[d].path);
  }
  if (remaining <= PR_CARD_KEEP) return;
  var needsScheduleCheck = false;
  for (var s = 0; s < cardList.length; s++) {
    var checkRec = cardList[s].record;
    if (cardList[s].id === keepId || prCardInFlightProtected(checkRec)) continue;
    if (checkRec.scheduleId ||
        (unverifiedLegacyFollow(checkRec) && checkRec.scheduleCustomId &&
         (checkRec.stage === 'merged' || checkRec.stage === 'closed'))) {
      needsScheduleCheck = true;
      break;
    }
  }
  var liveScheduleIds = needsScheduleCheck ? await readLiveScheduleIdsForPrune() : null;
  var finished = [];
  var idle = [];
  for (var k = 0; k < cardList.length; k++) {
    var item = cardList[k];
    // Never prune the card just created/moved by this call, active ownership, live bound schedules, in-flight publish/ready/schedule operations, or unconfirmed ready writes (plus their live anchor aliases).
    if (item.id === keepId || prCardProtected(item.record, liveScheduleIds)) continue;
    item.effectiveMtime = item.liveAlias ? Math.max(item.mtime, item.liveAlias.mtime) : item.mtime;
    if (item.record.stage === 'merged' || item.record.stage === 'closed') finished.push(item);
    else idle.push(item);
  }
  var byMtime = function (a, b) { return a.effectiveMtime - b.effectiveMtime; };
  finished.sort(byMtime);
  while (remaining > PR_CARD_KEEP && finished.length > PR_CARD_ENDED_MIN) {
    await evictUnit(finished.shift());
  }
  if (remaining <= PR_CARD_MAX) return;
  while (remaining > PR_CARD_MAX && finished.length) {
    await evictUnit(finished.shift());
  }
  if (remaining <= PR_CARD_MAX) return;
  idle.sort(function (a, b) {
    var diff = a.effectiveMtime - b.effectiveMtime;
    if (diff !== 0) return diff;
    return (a.record.stage === 'ask' ? 0 : 1) - (b.record.stage === 'ask' ? 0 : 1);
  });
  while (remaining > PR_CARD_MAX && idle.length) {
    await evictUnit(idle.shift());
  }
}

/* 读失败时不写:/kv 是整体替换,读不到就写会抹掉别的键。 */
async function readKv() {
  var r = await fetch('/kv');
  if (!r || r.ok === false) throw new Error('kv unavailable');
  var kv = await r.json();
  if (!kv || typeof kv !== 'object' || Array.isArray(kv)) throw new Error('invalid kv');
  return kv;
}

// Keep this in sync with the Host scheduler routes accepted by the model picker.
var PR_AGENT_KINDS = { acp: 1, cc: 1, codex: 1, pi: 1 };
var PR_ACP_PROVIDER_PREFIX = 'acp-plugin:';

/**
 * 宿主选择器返回的完整组合(引擎、来源、模型、档位、速度),只认合法形状。卡内下拉框还可能带运行位置
 * agentDeviceId:同账号另一台电脑,或分享来的供应商(share:<id>);没有 = 插件运行的这台电脑。
 */
function prFollowModelFrom(value) {
  var v = value && typeof value === 'object' ? value : null;
  var r = v && v.route && typeof v.route === 'object' ? v.route : null;
  if (!r || !PR_AGENT_KINDS[r.agentKind] || typeof r.providerId !== 'string' || typeof r.model !== 'string' || !r.model ||
      typeof r.effort !== 'string' || !(typeof r.fastMode === 'boolean' || r.fastMode === 'ultrafast')) return null;
  if (r.agentKind === 'acp' && (
    r.providerId.indexOf(PR_ACP_PROVIDER_PREFIX) !== 0 ||
    r.providerId.length <= PR_ACP_PROVIDER_PREFIX.length ||
    r.fastMode !== false
  )) return null;
  var device = typeof r.agentDeviceId === 'string' && r.agentDeviceId && r.agentDeviceId.length <= 128 && r.agentDeviceId !== 'local'
    ? r.agentDeviceId : null;
  if (r.agentDeviceId !== undefined && !device) return null;
  var group = typeof r.modelGroup === 'string' && r.modelGroup.trim() && r.modelGroup.length <= 128
    ? r.modelGroup.trim() : null;
  if (r.modelGroup !== undefined && !group) return null;
  return {
    route: Object.assign({ agentKind: r.agentKind, providerId: r.providerId, model: r.model, effort: r.effort, fastMode: r.fastMode },
      device ? { agentDeviceId: device } : {},
      group ? { modelGroup: group } : {}),
    label: typeof v.label === 'string' && v.label ? v.label.slice(0, 120) : r.model,
  };
}

var PR_ACTOR_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
var PR_BOOL_SETTING_KEYS = ['autoRename', 'autoFollow', 'autoArchive', 'independentFollow'];
var PR_READY_ACTIONS = { merge: 1, notify: 1, silent: 1 };

function prReadyActionFrom(value) {
  return typeof value === 'string' && PR_READY_ACTIONS[value] ? value : 'notify';
}

function prNormalizeActor(value) {
  var actor = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return actor && PR_ACTOR_RE.test(actor) ? actor : null;
}

function prAutoMergeGlobalFrom(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.enabled !== true) return null;
  var actor = prNormalizeActor(raw.actor);
  if (!actor) return null;
  return { enabled: true, readyAction: 'merge', actor: actor, authorizedAt: Number(raw.authorizedAt) || 0 };
}

function prAutoMergeRepoEntryFrom(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  if (v.enabled === false) {
    var readyAction = v.readyAction === 'silent' ? 'silent' : 'notify';
    var entry = { enabled: false, readyAction: readyAction, updatedAt: Number(v.updatedAt || v.authorizedAt) || 0 };
    if (Number.isFinite(Number(v.authorizedAt)) && Number(v.authorizedAt) > 0) {
      entry.authorizedAt = Number(v.authorizedAt);
    }
    return entry;
  }
  if (v.enabled === true) {
    var actor = prNormalizeActor(v.actor);
    if (!actor) return null;
    return { enabled: true, readyAction: 'merge', actor: actor, authorizedAt: Number(v.authorizedAt) || 0 };
  }
  return null;
}

function prRepoEntryReadyAction(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (entry.readyAction === 'silent') return 'silent';
  if (entry.readyAction === 'notify') return 'notify';
  if (entry.enabled === false) return 'notify';
  if (entry.enabled === true && entry.actor) return 'merge';
  return null;
}

function prGlobalReadyAction(settings) {
  if (isGlobalAutoMergeEnabled(settings)) return 'merge';
  if (settings && settings.readyAction === 'silent') return 'silent';
  return 'notify';
}

function prAutoMergeReposFrom(raw) {
  var out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  var keys = Object.keys(raw);
  for (var i = 0; i < keys.length; i++) {
    var k = String(keys[i] || '').trim().toLowerCase();
    var entry = prAutoMergeRepoEntryFrom(raw[keys[i]]);
    if (!PR_REPO_RE.test(k) || !entry || entry.enabled !== true) continue;
    out[k] = entry;
  }
  return out;
}

function prRepoOverridesFrom(rawOverrides, legacyAutoMergeRepos) {
  var out = {};
  if (rawOverrides && typeof rawOverrides === 'object' && !Array.isArray(rawOverrides)) {
    var keys = Object.keys(rawOverrides);
    for (var i = 0; i < keys.length; i++) {
      var repo = String(keys[i] || '').trim().toLowerCase();
      var src = rawOverrides[keys[i]];
      if (!PR_REPO_RE.test(repo) || !src || typeof src !== 'object' || Array.isArray(src)) continue;
      var clean = {};
      for (var b = 0; b < PR_BOOL_SETTING_KEYS.length; b++) {
        var bk = PR_BOOL_SETTING_KEYS[b];
        if (typeof src[bk] === 'boolean') clean[bk] = src[bk];
      }
      if (Object.prototype.hasOwnProperty.call(src, 'followModel')) {
        if (src.followModel === null) clean.followModel = null;
        else {
          var fm = prFollowModelFrom(src.followModel);
          if (fm) clean.followModel = fm;
        }
      }
      if (Object.prototype.hasOwnProperty.call(src, 'autoMerge')) {
        var am = prAutoMergeRepoEntryFrom(src.autoMerge);
        if (am) clean.autoMerge = am;
      }
      if (Object.keys(clean).length > 0) out[repo] = clean;
    }
  }
  var legacy = prAutoMergeReposFrom(legacyAutoMergeRepos);
  var legacyKeys = Object.keys(legacy);
  for (var j = 0; j < legacyKeys.length; j++) {
    var lk = legacyKeys[j];
    if (!out[lk]) out[lk] = {};
    if (!Object.prototype.hasOwnProperty.call(out[lk], 'autoMerge')) {
      out[lk].autoMerge = legacy[lk];
    }
  }
  return out;
}

function syncLegacyAutoMergeRepos(repoOverrides) {
  var out = {};
  var keys = Object.keys(repoOverrides || {});
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    var entry = repoOverrides[k] && repoOverrides[k].autoMerge;
    if (entry && entry.enabled === true && entry.actor) {
      out[k] = { enabled: true, actor: entry.actor, authorizedAt: Number(entry.authorizedAt) || 0 };
    }
  }
  return out;
}

function isGlobalAutoMergeEnabled(settings) {
  return Boolean(settings && settings.autoMergeGlobal && settings.autoMergeGlobal.enabled === true && settings.autoMergeGlobal.actor);
}

function isRepoAutoMergeEnabled(settings, repo) {
  if (!settings || !repo) return false;
  var key = String(repo).toLowerCase();
  var repoOv = settings.repoOverrides && settings.repoOverrides[key];
  if (repoOv && repoOv.autoMerge && typeof repoOv.autoMerge.enabled === 'boolean') {
    return repoOv.autoMerge.enabled === true && Boolean(repoOv.autoMerge.actor);
  }
  var entry = settings.autoMergeRepos && settings.autoMergeRepos[key];
  return Boolean(entry && entry.enabled === true && entry.actor);
}

function isCardAutoMergeEnabled(card) {
  var entry = (card && card.overrides && card.overrides.autoMerge) || (card && card.autoMerge);
  if (!entry || entry.enabled !== true || entry.revokePending) return false;
  if (card.stage === 'ask') {
    return Boolean(entry.pendingPublish === true && typeof entry.actor === 'string' && entry.actor);
  }
  return Boolean(
    card.pr && card.stage === 'open' && !card.pr.draft &&
    typeof entry.actor === 'string' && entry.actor &&
    entry.base === card.pr.base
  );
}

function isCardAutoMergeDenied(card) {
  var entry = card && card.overrides && card.overrides.autoMerge;
  return Boolean(entry && entry.enabled === false);
}

function prCardReadyActionOverride(card) {
  if (isCardAutoMergeDenied(card)) {
    var entry = card.overrides.autoMerge;
    return entry.readyAction === 'silent' ? 'silent' : 'notify';
  }
  if (isCardAutoMergeEnabled(card)) return 'merge';
  return null;
}

function sameFollowModel(a, b) {
  if (!a && !b) return true;
  if (!a || !b || !a.route || !b.route) return false;
  return a.route.agentKind === b.route.agentKind &&
    a.route.providerId === b.route.providerId &&
    a.route.model === b.route.model &&
    a.route.effort === b.route.effort &&
    a.route.fastMode === b.route.fastMode &&
    (a.route.agentDeviceId || '') === (b.route.agentDeviceId || '') &&
    (a.route.modelGroup || '') === (b.route.modelGroup || '');
}

function sameSettingValue(key, a, b) {
  if (key === 'followModel') return sameFollowModel(a, b);
  if (key === 'readyAction') return prReadyActionFrom(a) === prReadyActionFrom(b);
  return Boolean(a) === Boolean(b);
}

function prCardActiveScope(card) {
  var scope = card && card.settingsScope;
  if (scope === 'global') return 'global';
  if (scope === 'repo' && card && card.repo) return 'repo';
  if (scope === 'pr') return 'pr';
  return 'pr';
}

function resolvePrSetting(card, settings, viewScope, key) {
  if (key === 'autoMerge') {
    var ra = resolvePrSetting(card, settings, viewScope, 'readyAction');
    var outAm = {
      value: ra.value === 'merge',
      source: ra.source,
      overridden: ra.overridden,
    };
    if (Object.prototype.hasOwnProperty.call(ra, 'parentValue')) {
      outAm.parentValue = ra.parentValue === 'merge';
    }
    return outAm;
  }
  var s = settings || prSettingsFrom(null);
  var globalVal = key === 'readyAction'
    ? prGlobalReadyAction(s)
    : key === 'followModel'
      ? (s.followModel || null)
      : Boolean(s[key]);

  var repoKey = card && card.repo ? String(card.repo).toLowerCase() : '';
  var repoOv = (repoKey && s.repoOverrides && s.repoOverrides[repoKey]) || null;
  var hasRepoOv = false;
  var repoVal = globalVal;
  if (repoOv) {
    if (key === 'readyAction') {
      var repoRa = prRepoEntryReadyAction(repoOv.autoMerge);
      if (repoRa) {
        hasRepoOv = true;
        repoVal = repoRa;
      }
    } else if (Object.prototype.hasOwnProperty.call(repoOv, key)) {
      hasRepoOv = true;
      repoVal = key === 'followModel' ? (repoOv.followModel || null) : Boolean(repoOv[key]);
    }
  }

  var prOv = (card && card.overrides) || null;
  var hasPrOv = false;
  var prVal = repoVal;
  if (key === 'readyAction') {
    var cardRa = prCardReadyActionOverride(card);
    if (cardRa) {
      hasPrOv = true;
      prVal = cardRa;
    }
  } else if (prOv && Object.prototype.hasOwnProperty.call(prOv, key)) {
    hasPrOv = true;
    prVal = key === 'followModel' ? (prOv.followModel || null) : Boolean(prOv[key]);
  }

  if (viewScope === 'global') {
    return { value: globalVal, source: 'global', overridden: false };
  }
  if (viewScope === 'repo') {
    return { value: repoVal, source: hasRepoOv ? 'repo' : 'global', overridden: hasRepoOv, parentValue: globalVal };
  }
  return {
    value: prVal,
    source: hasPrOv ? 'pr' : (hasRepoOv ? 'repo' : 'global'),
    overridden: hasPrOv,
    parentValue: repoVal,
  };
}

function effectivePrSettings(card, settings) {
  var s = settings || prSettingsFrom(null);
  var ra = resolvePrSetting(card, s, 'pr', 'readyAction');
  return {
    autoRename: resolvePrSetting(card, s, 'pr', 'autoRename').value,
    autoFollow: resolvePrSetting(card, s, 'pr', 'autoFollow').value,
    autoArchive: resolvePrSetting(card, s, 'pr', 'autoArchive').value,
    ciRetryRepush: s.ciRetryRepush === true,
    independentFollow: resolvePrSetting(card, s, 'pr', 'independentFollow').value,
    followModel: resolvePrSetting(card, s, 'pr', 'followModel').value,
    lastFollowModel: s.lastFollowModel || null,
    readyAction: ra.value,
    readyActionSource: ra.source,
    autoMerge: ra.value === 'merge',
    autoMergeSource: ra.source,
    unreadable: Boolean(s.unreadable),
  };
}

function prScopeKeysForCard() {
  var all = ['autoFollow', 'independentFollow', 'autoRename', 'autoArchive'];
  if (hasCardScheduler()) all.unshift('readyAction');
  if (typeof cindy.pickModel === 'function') all.push('followModel');
  return all;
}

function countScopeOverrides(card, settings, scope) {
  if (scope === 'global') return 0;
  var keys = prScopeKeysForCard(card, scope);
  var count = 0;
  for (var i = 0; i < keys.length; i++) {
    if (resolvePrSetting(card, settings, scope, keys[i]).overridden) count++;
  }
  return count;
}

function cleanPrCardOverrides(card) {
  if (card && card.overrides && Object.keys(card.overrides).length === 0) {
    delete card.overrides;
  }
}

function prSettingsFrom(kv) {
  var s = kv && kv.prCard && typeof kv.prCard === 'object' ? kv.prCard : {};
  var repoOverrides = prRepoOverridesFrom(s.repoOverrides, s.autoMergeRepos);
  var autoMergeGlobal = prAutoMergeGlobalFrom(s.autoMergeGlobal);
  var readyAction = autoMergeGlobal ? 'merge' : (s.readyAction === 'silent' ? 'silent' : 'notify');
  // lastFollowModel:切回「跟随当前任务」时记住上次指定的模型,再切回「指定模型」直接用它。
  return {
    autoRename: s.autoRename === true,
    autoFollow: s.autoFollow === true,
    autoArchive: s.autoArchive === true,
    ciRetryRepush: s.ciRetryRepush === true,
    independentFollow: s.independentFollow === true,
    readyAction: readyAction,
    autoMergeGlobal: autoMergeGlobal,
    autoMergeRepos: syncLegacyAutoMergeRepos(repoOverrides),
    repoOverrides: repoOverrides,
    followModel: prFollowModelFrom(s.followModel),
    lastFollowModel: prFollowModelFrom(s.lastFollowModel),
  };
}

/** 交给 Agent 的设置:跟进模型按定时任务参数的写法给出,没选就不带(沿用当前任务)。 */
function prSettingsForAgent(settings, autoFollow) {
  if (settings.unreadable) return { unreadable: true };
  var readyAction = prReadyActionFrom(settings.readyAction || (isGlobalAutoMergeEnabled(settings) ? 'merge' : 'notify'));
  var out = { auto_rename: settings.autoRename, auto_follow: autoFollow, ci_retry_repush: settings.ciRetryRepush };
  if (readyAction !== 'notify') out.ready_action = readyAction;
  if (settings.repoOverrides && typeof settings.repoOverrides === 'object') {
    var repoReadyActions = {};
    var repoKeys = Object.keys(settings.repoOverrides).sort();
    for (var ri = 0; ri < repoKeys.length; ri++) {
      var rk = repoKeys[ri];
      var ov = settings.repoOverrides[rk];
      if (ov && ov.autoMerge) {
        var repoAction = prRepoEntryReadyAction(ov.autoMerge);
        if (repoAction) repoReadyActions[rk] = repoAction;
      }
    }
    if (Object.keys(repoReadyActions).length > 0) out.repo_ready_actions = repoReadyActions;
  }
  if (settings.independentFollow) out.independent_follow = true;
  var m = settings.followModel;
  if (m) {
    out.follow_model = {
      model_agent_kind: m.route.agentKind === 'cc' ? 'claude-code' : m.route.agentKind,
      provider_id: m.route.providerId, model: m.route.model, effort: m.route.effort, fast_mode: m.route.fastMode, label: m.label,
    };
    if (m.route.agentDeviceId) out.follow_model.agent_device_id = m.route.agentDeviceId;
    if (m.route.modelGroup) out.follow_model.model_group = m.route.modelGroup;
  }
  return out;
}

/* 串行化 /kv 的读改写，避免 PR 设置与 Actions 设置并发写互相覆盖；绝不包裹远端网络请求。 */
var kvQueue = Promise.resolve();
function enqueueKv(fn) {
  var next = kvQueue.then(fn);
  kvQueue = next.catch(function () {});
  return next;
}

async function readPrSettings() {
  try {
    return prSettingsFrom(await readKv());
  } catch (e) {
    // Unreadable is not the same as "everything off": callers that hand settings to the agent must not use these.
    return Object.assign(prSettingsFrom(null), { unreadable: true });
  }
}

async function writePrSettings(change, guard) {
  return enqueueKv(async function () {
    var kv = await readKv();
    if (guard) guard(kv);
    var next = prSettingsFrom(kv);
    change(next);
    next.repoOverrides = prRepoOverridesFrom(next.repoOverrides, null);
    next.autoMergeRepos = syncLegacyAutoMergeRepos(next.repoOverrides);
    next.autoMergeGlobal = prAutoMergeGlobalFrom(next.autoMergeGlobal);
    next.readyAction = next.autoMergeGlobal ? 'merge' : (next.readyAction === 'silent' ? 'silent' : 'notify');
    kv.prCard = Object.assign({}, kv.prCard && typeof kv.prCard === 'object' ? kv.prCard : {}, { autoRename: next.autoRename, autoFollow: next.autoFollow });
    // Preserve unknown preferences; explicitly remove the optional values that were turned off.
    delete kv.prCard.autoArchive;
    delete kv.prCard.independentFollow;
    delete kv.prCard.readyAction;
    delete kv.prCard.autoMergeGlobal;
    delete kv.prCard.autoMergeRepos;
    delete kv.prCard.repoOverrides;
    delete kv.prCard.followModel;
    delete kv.prCard.lastFollowModel;
    delete kv.prCard.ciRetryRepush;
    if (next.ciRetryRepush) kv.prCard.ciRetryRepush = true;
    if (next.autoArchive) kv.prCard.autoArchive = true;
    if (next.independentFollow) kv.prCard.independentFollow = true;
    if (next.autoMergeGlobal) kv.prCard.autoMergeGlobal = next.autoMergeGlobal;
    else if (next.readyAction === 'silent') kv.prCard.readyAction = 'silent';
    if (Object.keys(next.autoMergeRepos).length > 0) {
      kv.prCard.autoMergeRepos = next.autoMergeRepos;
    }
    if (Object.keys(next.repoOverrides).length > 0) {
      kv.prCard.repoOverrides = next.repoOverrides;
    }
    if (next.followModel) kv.prCard.followModel = next.followModel;
    if (next.lastFollowModel) kv.prCard.lastFollowModel = next.lastFollowModel;
    var r = await fetch('/kv', { method: 'PUT', body: JSON.stringify(kv) });
    if (!r || r.ok === false) throw new Error('kv write failed');
    return next;
  });
}

/* ── Actions 进度卡与通知偏好（/kv.actionsCard，两层生效范围：本仓库 > 所有任务） ── */

var ACTIONS_NOTIFY_RULES = { exceptions: 1, final: 1 };
var ACTIONS_SETTING_KEYS = ['cardEnabled', 'autoNotify', 'notifyRule', 'notifyModel'];

function actionsNotifyRuleFrom(value) {
  return typeof value === 'string' && ACTIONS_NOTIFY_RULES[value] ? value : 'exceptions';
}

function actionsRepoOverridesFrom(rawOverrides) {
  var out = {};
  if (!rawOverrides || typeof rawOverrides !== 'object' || Array.isArray(rawOverrides)) return out;
  var keys = Object.keys(rawOverrides);
  for (var i = 0; i < keys.length; i++) {
    var repo = String(keys[i] || '').trim().toLowerCase();
    var src = rawOverrides[keys[i]];
    if (!PR_REPO_RE.test(repo) || !src || typeof src !== 'object' || Array.isArray(src)) continue;
    var clean = {};
    if (typeof src.cardEnabled === 'boolean') clean.cardEnabled = src.cardEnabled;
    if (typeof src.autoNotify === 'boolean') clean.autoNotify = src.autoNotify;
    if (typeof src.notifyRule === 'string' && ACTIONS_NOTIFY_RULES[src.notifyRule]) clean.notifyRule = src.notifyRule;
    if (Object.prototype.hasOwnProperty.call(src, 'notifyModel')) {
      if (src.notifyModel === null) clean.notifyModel = null;
      else {
        var nm = prFollowModelFrom(src.notifyModel);
        if (nm) clean.notifyModel = nm;
      }
    }
    if (Object.keys(clean).length > 0) out[repo] = clean;
  }
  return out;
}

function actionsSettingsFrom(kv) {
  var s = kv && kv.actionsCard && typeof kv.actionsCard === 'object' ? kv.actionsCard : {};
  return {
    cardEnabled: s.cardEnabled !== false,
    autoNotify: s.autoNotify === true,
    notifyRule: actionsNotifyRuleFrom(s.notifyRule),
    notifyModel: prFollowModelFrom(s.notifyModel),
    lastNotifyModel: prFollowModelFrom(s.lastNotifyModel),
    repoOverrides: actionsRepoOverridesFrom(s.repoOverrides),
  };
}

async function readActionsSettings() {
  try {
    return actionsSettingsFrom(await readKv());
  } catch (e) {
    return Object.assign(actionsSettingsFrom(null), { unreadable: true });
  }
}

async function writeActionsSettings(change, guard) {
  return enqueueKv(async function () {
    var kv = await readKv();
    if (guard) guard(kv);
    var next = actionsSettingsFrom(kv);
    change(next);
    next.cardEnabled = next.cardEnabled !== false;
    next.autoNotify = next.autoNotify === true;
    next.notifyRule = actionsNotifyRuleFrom(next.notifyRule);
    next.notifyModel = next.notifyModel ? prFollowModelFrom(next.notifyModel) : null;
    next.lastNotifyModel = next.lastNotifyModel ? prFollowModelFrom(next.lastNotifyModel) : null;
    next.repoOverrides = actionsRepoOverridesFrom(next.repoOverrides);
    kv.actionsCard = Object.assign({}, kv.actionsCard && typeof kv.actionsCard === 'object' && !Array.isArray(kv.actionsCard) ? kv.actionsCard : {}, {
      cardEnabled: next.cardEnabled,
      autoNotify: next.autoNotify,
      notifyRule: next.notifyRule,
    });
    delete kv.actionsCard.notifyModel;
    delete kv.actionsCard.lastNotifyModel;
    delete kv.actionsCard.repoOverrides;
    if (next.notifyModel) kv.actionsCard.notifyModel = next.notifyModel;
    if (next.lastNotifyModel) kv.actionsCard.lastNotifyModel = next.lastNotifyModel;
    if (Object.keys(next.repoOverrides).length > 0) kv.actionsCard.repoOverrides = next.repoOverrides;
    var r = await fetch('/kv', { method: 'PUT', body: JSON.stringify(kv) });
    if (!r || r.ok === false) throw new Error('kv write failed');
    return next;
  });
}

function sameActionsSettingValue(key, a, b) {
  if (key === 'notifyModel') return sameFollowModel(a, b);
  if (key === 'notifyRule') return actionsNotifyRuleFrom(a) === actionsNotifyRuleFrom(b);
  return Boolean(a) === Boolean(b);
}

function actionsCardActiveScope(card) {
  var scope = card && card.settingsScope;
  if (scope === 'global') return 'global';
  if (scope === 'repo' && card && card.repo) return 'repo';
  return card && card.repo ? 'repo' : 'global';
}

function resolveActionsSetting(repo, settings, viewScope, key) {
  var s = settings || actionsSettingsFrom(null);
  var globalVal = key === 'notifyModel'
    ? (s.notifyModel || null)
    : key === 'notifyRule'
      ? actionsNotifyRuleFrom(s.notifyRule)
      : key === 'cardEnabled'
        ? (s.cardEnabled !== false)
        : (s.autoNotify === true);
  if (viewScope === 'global') {
    return { value: globalVal, source: 'global', overridden: false, parentValue: globalVal };
  }
  var repoKey = repo ? String(repo).toLowerCase() : '';
  var repoOv = (repoKey && s.repoOverrides && s.repoOverrides[repoKey]) || null;
  var hasRepoOv = Boolean(repoOv && Object.prototype.hasOwnProperty.call(repoOv, key));
  var repoVal = hasRepoOv
    ? (key === 'notifyModel' ? (repoOv.notifyModel || null)
      : key === 'notifyRule' ? actionsNotifyRuleFrom(repoOv.notifyRule)
        : Boolean(repoOv[key]))
    : globalVal;
  return {
    value: repoVal,
    source: hasRepoOv ? 'repo' : 'global',
    overridden: hasRepoOv,
    parentValue: globalVal,
  };
}

function effectiveActionsSettings(repo, settings) {
  var s = settings || actionsSettingsFrom(null);
  if (s.unreadable) {
    return {
      cardEnabled: true,
      autoNotify: false,
      notifyRule: 'exceptions',
      notifyModel: null,
      unreadable: true,
    };
  }
  return {
    cardEnabled: resolveActionsSetting(repo, s, 'repo', 'cardEnabled').value,
    autoNotify: resolveActionsSetting(repo, s, 'repo', 'autoNotify').value,
    notifyRule: resolveActionsSetting(repo, s, 'repo', 'notifyRule').value,
    notifyModel: resolveActionsSetting(repo, s, 'repo', 'notifyModel').value,
    unreadable: false,
  };
}

function countActionsScopeOverrides(repo, settings) {
  var s = settings || actionsSettingsFrom(null);
  var repoKey = repo ? String(repo).toLowerCase() : '';
  var repoOv = (repoKey && s.repoOverrides && s.repoOverrides[repoKey]) || null;
  if (!repoOv) return 0;
  var count = 0;
  for (var i = 0; i < ACTIONS_SETTING_KEYS.length; i++) {
    if (Object.prototype.hasOwnProperty.call(repoOv, ACTIONS_SETTING_KEYS[i])) count++;
  }
  return count;
}

function setActionsRepoOverrideKey(next, repoKey, key, value) {
  next.repoOverrides = next.repoOverrides || {};
  var globalVal = key === 'notifyModel'
    ? (next.notifyModel || null)
    : key === 'notifyRule'
      ? actionsNotifyRuleFrom(next.notifyRule)
      : key === 'cardEnabled'
        ? (next.cardEnabled !== false)
        : (next.autoNotify === true);
  if (sameActionsSettingValue(key, value, globalVal)) {
    if (next.repoOverrides[repoKey]) {
      delete next.repoOverrides[repoKey][key];
      if (Object.keys(next.repoOverrides[repoKey]).length === 0) delete next.repoOverrides[repoKey];
    }
  } else {
    next.repoOverrides[repoKey] = next.repoOverrides[repoKey] || {};
    next.repoOverrides[repoKey][key] = value;
  }
}

function actionsModelForSchedule(m) {
  if (!m || !m.route) return null;
  var out = {
    model_agent_kind: m.route.agentKind === 'cc' ? 'claude-code' : m.route.agentKind,
    provider_id: m.route.providerId,
    model: m.route.model,
    effort: m.route.effort,
    fast_mode: m.route.fastMode,
    label: m.label,
  };
  if (m.route.agentDeviceId) out.agent_device_id = m.route.agentDeviceId;
  if (m.route.modelGroup) out.model_group = m.route.modelGroup;
  return out;
}

function actionsSettingsForAgent(eff) {
  if (!eff || eff.unreadable) return { unreadable: true };
  var out = {
    card_enabled: eff.cardEnabled !== false,
    auto_notify: eff.autoNotify === true,
    notify_rule: actionsNotifyRuleFrom(eff.notifyRule),
  };
  var m = actionsModelForSchedule(eff.notifyModel);
  if (m) out.notify_model = m;
  return out;
}

async function syncCardAutoMergePolicy(params) {
  if (!cindy.node || typeof cindy.node.request !== 'function') {
    return { ok: false, error: 'node unavailable' };
  }
  try {
    var response = await cindy.node.request({ method: 'syncAutoMergePolicy', params: params });
    if (response && response.ok === true) return { ok: true };
    return { ok: false, error: (response && response.error && response.error.message) || 'sync failed' };
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
}

async function syncPendingAutoMergeDenial(card) {
  var override = card.overrides && card.overrides.autoMerge;
  if (!card.pr || card.stage !== 'open' || !override || override.enabled !== false || override.pendingSync !== true) return true;
  var pendingOp = override.readyAction === 'silent' ? 'silent-pr' : 'deny-pr';
  var result = await syncCardAutoMergePolicy({
    op: pendingOp, repo: card.repo, number: card.pr.number, authorizedAt: Number(override.authorizedAt) || Date.now(),
  });
  if (result.ok) delete override.pendingSync;
  return result.ok;
}

async function fetchViewerLoginWithGen(callId) {
  var startGen = authCacheGen;
  var res = await gql('query{viewer{login}}', {}, callId);
  if (!res || res.err || res.authStale) return null;
  var expectedGen = res.viewerSwitched ? res.effectiveAuthGen : startGen;
  if (authCacheGen !== expectedGen) return null;
  var login = prNormalizeActor(res.data && res.data.viewer && res.data.viewer.login);
  if (!login) return null;
  return { login: login, authGen: expectedGen };
}

async function fetchViewerLogin(callId) {
  var r = await fetchViewerLoginWithGen(callId);
  return r && authCacheGen === r.authGen ? r.login : null;
}

async function setPrAutoFollow(enabled) {
  if (typeof enabled !== 'boolean') {
    await ensureLocale();
    return fail(t('required', { fields: 'auto_follow (boolean)' }));
  }
  return enqueuePr(async function () {
    return enqueueKv(async function () {
      var kv = await readKv(true);
      kv.prCard = Object.assign({}, kv.prCard, { autoFollow: enabled });
      var response = await fetch('/kv', { method: 'PUT', body: JSON.stringify(kv) });
      if (!response || response.ok === false) throw new Error('kv write failed');
      return { ok: true, result: { settings: prSettingsForAgent(prSettingsFrom(kv), enabled) } };
    });
  }, 'settings-write');
}

async function setPrFollowSettings(args) {
  var a = args && typeof args === 'object' ? args : {};
  var hasAutoFollow = Object.prototype.hasOwnProperty.call(a, 'auto_follow') && a.auto_follow !== undefined;
  var hasReadyAction = Object.prototype.hasOwnProperty.call(a, 'ready_action') && a.ready_action !== undefined;
  var hasRepo = Object.prototype.hasOwnProperty.call(a, 'repo') && a.repo !== undefined;
  if (!hasAutoFollow && !hasReadyAction) {
    await ensureLocale();
    return fail(t('required', { fields: 'auto_follow (boolean) or ready_action ("notify"|"silent")' }));
  }
  if (hasAutoFollow && typeof a.auto_follow !== 'boolean') {
    await ensureLocale();
    return fail(t('required', { fields: 'auto_follow (boolean)' }));
  }
  if (hasReadyAction && a.ready_action !== 'notify' && a.ready_action !== 'silent') {
    await ensureLocale();
    return fail(t('required', { fields: 'ready_action ("notify" or "silent"; auto-merge can only be enabled in the UI)' }));
  }
  var repoKey = null;
  if (hasRepo) {
    if (!hasReadyAction) {
      await ensureLocale();
      return fail(t('required', { fields: 'ready_action ("notify"|"silent") when repo is specified' }));
    }
    var trimmedRepo = typeof a.repo === 'string' ? a.repo.trim().toLowerCase() : '';
    if (!PR_REPO_RE.test(trimmedRepo)) {
      await ensureLocale();
      return fail(t('required', { fields: 'repo (owner/repo)' }));
    }
    repoKey = trimmedRepo;
  }
  if (!hasReadyAction) {
    return setPrAutoFollow(a.auto_follow);
  }
  return enqueuePr(async function () {
    var prevSettings = await readPrSettings();
    if (prevSettings.unreadable) {
      await ensureLocale();
      return fail(t('prSettingsReadFailed'));
    }
    var now = Date.now();
    var targetAction = a.ready_action;
    var syncOp;
    if (repoKey) {
      syncOp = targetAction === 'silent'
        ? { op: 'silent-repo', repo: repoKey, authorizedAt: now }
        : { op: 'deny-repo', repo: repoKey, authorizedAt: now };
    } else {
      syncOp = targetAction === 'silent'
        ? { op: 'silent-global', authorizedAt: now }
        : { op: 'clear-global' };
    }
    var syncRes = await syncCardAutoMergePolicy(syncOp);
    if (!syncRes.ok) {
      await ensureLocale();
      return fail(t('prAutoMergeFailed'));
    }
    try {
      var saved = await enqueueKv(async function () {
        var kv = await readKv(true);
        var next = prSettingsFrom(kv);
        if (hasAutoFollow) next.autoFollow = a.auto_follow;
        if (repoKey) {
          next.repoOverrides = next.repoOverrides || {};
          next.repoOverrides[repoKey] = next.repoOverrides[repoKey] || {};
          next.repoOverrides[repoKey].autoMerge = {
            enabled: false, readyAction: targetAction, authorizedAt: now, updatedAt: now,
          };
        } else {
          next.autoMergeGlobal = null;
          next.readyAction = targetAction;
        }
        next.repoOverrides = prRepoOverridesFrom(next.repoOverrides, null);
        next.autoMergeRepos = syncLegacyAutoMergeRepos(next.repoOverrides);
        next.autoMergeGlobal = prAutoMergeGlobalFrom(next.autoMergeGlobal);
        next.readyAction = next.autoMergeGlobal ? 'merge' : (next.readyAction === 'silent' ? 'silent' : 'notify');
        kv.prCard = Object.assign({}, kv.prCard && typeof kv.prCard === 'object' ? kv.prCard : {}, {
          autoRename: next.autoRename,
          autoFollow: next.autoFollow,
        });
        delete kv.prCard.readyAction;
        delete kv.prCard.autoMergeGlobal;
        delete kv.prCard.autoMergeRepos;
        delete kv.prCard.repoOverrides;
        if (next.autoMergeGlobal) kv.prCard.autoMergeGlobal = next.autoMergeGlobal;
        else if (next.readyAction === 'silent') kv.prCard.readyAction = 'silent';
        if (Object.keys(next.autoMergeRepos).length > 0) kv.prCard.autoMergeRepos = next.autoMergeRepos;
        if (Object.keys(next.repoOverrides).length > 0) kv.prCard.repoOverrides = next.repoOverrides;
        var response = await fetch('/kv', { method: 'PUT', body: JSON.stringify(kv) });
        if (!response || response.ok === false) throw new Error('kv write failed');
        return prSettingsFrom(kv);
      });
      return { ok: true, result: { settings: prSettingsForAgent(saved, saved.autoFollow) } };
    } catch (e) {
      if (repoKey) await restoreRepoReadyPolicy(repoKey, prevSettings).catch(function () {});
      else await restoreGlobalReadyPolicy(prevSettings).catch(function () {});
      await ensureLocale();
      return fail(t('prSettingFailed'));
    }
  }, 'settings-write');
}

function setRepoOverrideKey(next, repoKey, key, value) {
  next.repoOverrides = next.repoOverrides || {};
  var globalVal = key === 'followModel' ? (next.followModel || null) : Boolean(next[key]);
  if (sameSettingValue(key, value, globalVal)) {
    if (next.repoOverrides[repoKey]) {
      delete next.repoOverrides[repoKey][key];
      if (Object.keys(next.repoOverrides[repoKey]).length === 0) delete next.repoOverrides[repoKey];
    }
  } else {
    next.repoOverrides[repoKey] = next.repoOverrides[repoKey] || {};
    next.repoOverrides[repoKey][key] = value;
  }
}

function setCardOverrideKey(card, settings, key, value) {
  var resolved = resolvePrSetting(card, settings, 'pr', key);
  if (sameSettingValue(key, value, resolved.parentValue)) {
    if (card.overrides) {
      delete card.overrides[key];
      cleanPrCardOverrides(card);
    }
  } else {
    card.overrides = card.overrides || {};
    card.overrides[key] = value;
  }
}

async function resolveFollowModelValue(route) {
  var label = '';
  var device = route && typeof route.agentDeviceId === 'string' ? route.agentDeviceId : '';
  var groupId = route && typeof route.modelGroup === 'string' ? route.modelGroup.trim() : '';
  try {
    var localData = null;
    if (groupId || !device) {
      var localRes = await fetch('/agent-models');
      if (localRes && localRes.ok !== false) localData = await localRes.json();
    }
    if (groupId && localData && Array.isArray(localData.modelGroups)) {
      var group = localData.modelGroups.find(function (g) { return g && g.id === groupId; });
      if (group && typeof group.name === 'string' && group.name.trim()) label = group.name.trim();
    }
    if (!label) {
      var catalogData = device ? null : localData;
      if (device) {
        var res = await fetch('/agent-models?agent_device_id=' + encodeURIComponent(device));
        if (res && res.ok !== false) catalogData = await res.json();
      }
      var list = catalogData ? catalogData.models : null;
      var hit = Array.isArray(list) && list.find(function (m) { return m && m.id === route.model && m.providerId === route.providerId; });
      if (hit) label = hit.name + (hit.providerName ? ' · ' + hit.providerName : '');
      if (hit && device) {
        // 写上在哪里运行:电脑名;分享的位置名本身就是「供应商 · 分享者」,替换掉供应商那一段
        if (!localData) {
          var where = await fetch('/agent-models');
          if (where && where.ok !== false) localData = await where.json();
        }
        var locations = localData ? localData.locations : null;
        var place = Array.isArray(locations) && locations.find(function (l) { return l && l.agentDeviceId === device; });
        if (place && place.name) label = device.indexOf('share:') === 0 ? hit.name + ' · ' + place.name : label + ' · ' + place.name;
      }
    }
  } catch (e) { /* 名字只是展示,取不到用模型 id */ }
  return prFollowModelFrom({ route: route, label: label });
}

/** 同步单张卡片的已启动跟进调度模型（复用安全校验与兜底逻辑）。 */
async function syncLiveScheduleModel(card, settings) {
  return syncLiveFollowModelSchedules(card, settings, { onlyCurrentCard: true });
}

/** 用宿主统一的模型选择器选跟进模型;名字从同源模型目录取,取不到就显示模型 id。 */
async function pickPrFollowModel(card, settings, scope, msg) {
  var current = resolvePrSetting(card, settings, scope, 'followModel').value;
  // 通用选择器只认本机组合:带运行位置的旧选择不作为初始值。
  var initial = current && !current.route.agentDeviceId ? current.route : null;
  var picked = await cindy.pickModel(Object.assign(
    initial ? { initial: initial } : {},
    msg.mobilePageId ? { mobilePageId: msg.mobilePageId } : {}
  ));
  if (!picked || picked.ok !== true) {
    return picked && picked.errorCode === 'CANCELLED' ? { settings: settings } : { settings: settings, error: (picked && picked.message) || 'UNAVAILABLE' };
  }
  return savePrFollowModelForScope(card, settings, scope, picked.route);
}

/** 记下选中的跟进模型(按当前生效范围写入 pr / repo / global)，并同步受影响的活跃/暂停调度。 */
async function savePrFollowModelForScope(card, settings, scope, route) {
  var value = await resolveFollowModelValue(route);
  if (!value) return { settings: settings, error: 'INVALID_ROUTE' };
  if (scope === 'pr') {
    setCardOverrideKey(card, settings, 'followModel', value);
    var nextSettings = await writePrSettings(function (next) { next.lastFollowModel = value; }).catch(function () { return settings; });
    await syncLiveFollowModelSchedules(card, nextSettings, { onlyCurrentCard: true });
    return { settings: nextSettings, saved: true };
  }
  if (scope === 'repo' && card && card.repo) {
    var repoKey = String(card.repo).toLowerCase();
    var savedRepo = await writePrSettings(function (next) {
      setRepoOverrideKey(next, repoKey, 'followModel', value);
      next.lastFollowModel = value;
    });
    await syncLiveFollowModelSchedules(card, savedRepo, { repo: repoKey });
    return { settings: savedRepo, saved: true };
  }
  var savedGlobal = await writePrSettings(function (next) {
    next.followModel = value;
    next.lastFollowModel = value;
  });
  await syncLiveFollowModelSchedules(card, savedGlobal);
  return { settings: savedGlobal, saved: true };
}

/* ── PR 状态(GitHub GraphQL,一次取齐卡片要显示的字段) ── */

var PR_STATUS_QUERY =
  'query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){' +
  'number id title url author{login} state isDraft merged mergeable mergeStateStatus headRefOid reviewDecision baseRefName headRefName ' +
  'isCrossRepository headRepository{nameWithOwner} ' +
  'mergeQueueEntry{id state} ' +
  'commits(last:1){nodes{commit{statusCheckRollup{state}}}} reviewThreads(first:100){pageInfo{hasNextPage endCursor} nodes{isResolved}}}}}';

/** Later pages of a PR's review threads (the status query reads the first 100). */
var PR_THREADS_QUERY =
  'query($owner:String!,$name:String!,$number:Int!,$after:String){repository(owner:$owner,name:$name){pullRequest(number:$number){' +
  'reviewThreads(first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{isResolved}}}}}';
var PR_THREAD_PAGES_MAX = 20;

var PR_MERGE_QUERY =
  'query($owner:String!,$name:String!,$number:Int!){viewer{id login} repository(owner:$owner,name:$name){' +
  'id viewerPermission viewerDefaultMergeMethod mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed ' +
  'pullRequest(number:$number){id state isDraft mergeable mergeStateStatus headRefOid mergeQueue{id} mergeQueueEntry{id state} ' +
  'baseRef{name branchProtectionRule{restrictsPushes lockBranch requiresLinearHistory} ' +
  'rules(first:100){pageInfo{hasNextPage} nodes{type repositoryRuleset{databaseId} parameters{... on PullRequestParameters{allowedMergeMethods}}}}}}}}';

var PR_ENQUEUE_MUTATION =
  'mutation($pullRequestId:ID!,$expectedHeadOid:GitObjectID!){enqueuePullRequest(input:{pullRequestId:$pullRequestId,expectedHeadOid:$expectedHeadOid}){' +
  'mergeQueueEntry{id state position}}}';

function extractUpdateRulesetIds(ruleNodes) {
  var ids = [];
  for (var i = 0; i < ruleNodes.length; i++) {
    var rule = ruleNodes[i];
    if (!rule || rule.type !== 'UPDATE') continue;
    var id = rule.repositoryRuleset && rule.repositoryRuleset.databaseId;
    if (!Number.isInteger(id) || id <= 0) return null;
    if (ids.indexOf(id) < 0) ids.push(id);
  }
  return ids;
}

async function canBypassSingleUpdateRuleset(variables, id, callId, freshMergePolicy) {
  var repoKey = String(variables.owner).toLowerCase() + '/' + String(variables.name).toLowerCase();
  var cacheKey = repoKey + '\0' + id;
  var now = Date.now();
  if (!freshMergePolicy) {
    var cached = getLruTtlEntry(prRulesetBypassCache, cacheKey, now);
    if (cached) return cached.bypass === true;
    var inflight = prRulesetBypassInflight.get(cacheKey);
    if (inflight && !inflight.invalidated && inflight.gen === authCacheGen) {
      return await inflight.promise;
    }
  }
  var startGen = authCacheGen;
  var startRepoGen = repoCacheGen;
  var startSeq = ++cacheSeq;
  var flight = { gen: startGen, startSeq: startSeq, invalidated: false, promise: null };
  var run = (async function () {
    var res = await api({
      url: API + '/repos/' + encodeURIComponent(variables.owner) + '/' + encodeURIComponent(variables.name) + '/rulesets/' + id,
      callId: callId,
      etagCache: true,
      bypassEtagRead: freshMergePolicy === true,
      rateLimitBucket: 'rest',
    });
    if (res.authStale || startGen !== authCacheGen) {
      return false;
    }
    if (freshMergePolicy) {
      invalidateOlderInflight(prRulesetBypassInflight, cacheKey, startSeq);
    }
    if (res.err || !res.data || typeof res.data !== 'object') {
      if (freshMergePolicy) prRulesetBypassCache.delete(cacheKey);
      return false;
    }
    var rawBypass = res.data.current_user_can_bypass;
    var allowed = /^(always|pull_requests_only|exempt)$/.test(rawBypass);
    var definitivelyDenied = rawBypass === 'never';
    if (!flight.invalidated && startGen === authCacheGen && startRepoGen === repoCacheGen) {
      if (allowed) {
        putLruTtlEntry(prRulesetBypassCache, PR_RULESET_BYPASS_CACHE_MAX, cacheKey, {
          gen: startGen,
          repoGen: startRepoGen,
          seq: startSeq,
          bypass: true,
          expiresAt: Date.now() + PR_RULESET_BYPASS_TTL_MS,
        });
      } else if (definitivelyDenied) {
        putLruTtlEntry(prRulesetBypassCache, PR_RULESET_BYPASS_CACHE_MAX, cacheKey, {
          gen: startGen,
          repoGen: startRepoGen,
          seq: startSeq,
          bypass: false,
          expiresAt: Date.now() + PR_RULESET_BYPASS_NEGATIVE_TTL_MS,
        });
      } else {
        prRulesetBypassCache.delete(cacheKey);
      }
    } else if (freshMergePolicy && !allowed) {
      prRulesetBypassCache.delete(cacheKey);
    }
    return allowed;
  })();
  flight.promise = run;
  if (!freshMergePolicy && prRulesetBypassInflight.size < PR_RULESET_BYPASS_CACHE_MAX) {
    prRulesetBypassInflight.set(cacheKey, flight);
  }
  try {
    return await run;
  } finally {
    if (!freshMergePolicy && prRulesetBypassInflight.get(cacheKey) === flight) {
      prRulesetBypassInflight.delete(cacheKey);
    }
  }
}

async function canBypassUpdateRulesets(variables, ruleNodesOrIds, callId, options) {
  var freshMergePolicy = Boolean(options && options.freshMergePolicy === true);
  var ids = Array.isArray(ruleNodesOrIds) && ruleNodesOrIds.every(function (v) { return Number.isInteger(v) && v > 0; })
    ? ruleNodesOrIds
    : extractUpdateRulesetIds(ruleNodesOrIds);
  if (!ids) return false;
  for (var j = 0; j < ids.length; j++) {
    if (!await canBypassSingleUpdateRuleset(variables, ids[j], callId, freshMergePolicy)) return false;
  }
  return true;
}

function isTransientPrRead(status) {
  return !status || status === 408 || status >= 500;
}

function mapRestMergeState(mergeableState, mergeable) {
  if (mergeable === false) return 'DIRTY';
  var s = typeof mergeableState === 'string' ? mergeableState.trim().toUpperCase() : '';
  if (s === 'CLEAN' || s === 'DIRTY' || s === 'BEHIND' || s === 'BLOCKED' || s === 'UNSTABLE' || s === 'DRAFT') return s;
  return null;
}

async function fetchPrStatusRest(repo, number, callId) {
  var slash = repo.indexOf('/');
  var owner = repo.slice(0, slash);
  var name = repo.slice(slash + 1);
  var url = API + '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(name) + '/pulls/' + number;
  var beforeRestGen = authCacheGen;
  var res;
  try {
    res = await api({ url: url, callId: callId, etagCache: true, rateLimitBucket: 'rest' });
  } catch (err) {
    return { err: String(err && err.message || err), retryable: true, ...(authCacheGen !== beforeRestGen ? { authStale: true } : {}) };
  }
  var restAuthStale = Boolean(res.authStale || authCacheGen !== beforeRestGen);
  if (res.err) {
    var restErr = {
      err: res.err, status: res.status, rateLimited: Boolean(res.rateLimited),
      retryAt: res.retryAt || null, retryable: isTransientPrRead(res.status),
    };
    if (restAuthStale) restErr.authStale = true;
    return restErr;
  }
  var pr = res.data;
  if (!pr || typeof pr !== 'object' || typeof pr.state !== 'string') {
    return restAuthStale ? { err: t('status404'), authStale: true } : { err: t('status404') };
  }
  var merged = Boolean(pr.merged || pr.merged_at);
  var restHeadRepo = pr.head && pr.head.repo && typeof pr.head.repo.full_name === 'string' && PR_REPO_RE.test(pr.head.repo.full_name.trim())
    ? pr.head.repo.full_name.trim()
    : null;
  var restCrossRepo = restHeadRepo
    ? restHeadRepo.toLowerCase() !== repo.toLowerCase()
    : (pr.head && pr.head.repo === null ? true : null);
  var restOut = {
    pr: {
      number: typeof pr.number === 'number' ? pr.number : number,
      title: typeof pr.title === 'string' ? pr.title : '',
      author: pr.user && pr.user.login || null,
      url: typeof pr.html_url === 'string' && pr.html_url ? pr.html_url : ('https://github.com/' + repo + '/pull/' + number),
      state: merged ? 'merged' : pr.state === 'closed' ? 'closed' : 'open',
      draft: pr.draft === true,
      base: pr.base && typeof pr.base.ref === 'string' ? pr.base.ref : '',
      head: pr.head && typeof pr.head.ref === 'string' ? pr.head.ref : '',
      ...(restHeadRepo ? { headRepo: restHeadRepo } : {}),
      ...(typeof restCrossRepo === 'boolean' ? { crossRepo: restCrossRepo } : {}),
      ci: null,
      openThreads: null,
      mergeState: mapRestMergeState(pr.mergeable_state, pr.mergeable),
      review: null,
      merge: null,
      mergeEligible: false,
      degraded: true,
    },
    authGen: restAuthStale ? authCacheGen : beforeRestGen,
  };
  if (restAuthStale) restOut.authStale = true;
  return restOut;
}

function evaluatePrMergePolicyData(result, expectedBaseRefName) {
  var data = result && result.data;
  var repository = data && data.repository;
  var viewer = data && data.viewer;
  var pr = repository && repository.pullRequest;
  var actorLogin = viewer && typeof viewer.login === 'string' && viewer.login.trim()
    ? viewer.login.trim().toLowerCase() : null;
  if (!result || result.err || !viewer || !viewer.id || !repository || !repository.id || !pr || !pr.id) {
    return { kind: 'error' };
  }
  if (typeof repository.viewerPermission !== 'string' || !repository.viewerPermission) {
    return { kind: 'denied', cacheable: false };
  }
  if (!/^(WRITE|MAINTAIN|ADMIN)$/.test(repository.viewerPermission)) {
    return { kind: 'denied', cacheable: true };
  }
  if (pr.state !== 'OPEN' || pr.isDraft !== false || !pr.baseRef || !pr.baseRef.name || pr.baseRef.name !== expectedBaseRefName) {
    return { kind: 'pr-race', enqueued: false, actorLogin: actorLogin };
  }
  if (pr.mergeQueueEntry != null) {
    return { kind: 'pr-race', enqueued: true, actorLogin: actorLogin };
  }
  if (pr.mergeQueue !== null && !(pr.mergeQueue && typeof pr.mergeQueue.id === 'string' && pr.mergeQueue.id)) {
    return { kind: 'denied', cacheable: false };
  }
  var protection = pr.baseRef.branchProtectionRule;
  var rules = pr.baseRef.rules;
  if (protection !== null) {
    if (!protection || typeof protection.restrictsPushes !== 'boolean' || typeof protection.lockBranch !== 'boolean') {
      return { kind: 'denied', cacheable: false };
    }
    if (protection.restrictsPushes !== false || protection.lockBranch !== false) {
      return { kind: 'denied', cacheable: true };
    }
  }
  if (!rules || !rules.pageInfo || rules.pageInfo.hasNextPage !== false || !Array.isArray(rules.nodes)) {
    return { kind: 'denied', cacheable: false };
  }
  if (rules.nodes.some(function (rule) { return !rule || !rule.type; })) {
    return { kind: 'denied', cacheable: false };
  }
  if (rules.nodes.some(function (rule) { return /^(LOCK_BRANCH|MERGE_QUEUE_LOCKED_REF)$/.test(rule.type); })) {
    return { kind: 'denied', cacheable: true };
  }
  var updateRulesetIds = extractUpdateRulesetIds(rules.nodes);
  if (!updateRulesetIds) {
    return { kind: 'denied', cacheable: false };
  }
  var hasMergeQueueRule = rules.nodes.some(function (rule) { return rule.type === 'MERGE_QUEUE'; });
  var hasMergeQueue = Boolean(pr.mergeQueue && pr.mergeQueue.id);
  if (hasMergeQueueRule && !hasMergeQueue) {
    return { kind: 'denied', cacheable: true };
  }
  if (hasMergeQueue) {
    return {
      kind: 'eligible',
      pr: pr,
      policy: {
        repositoryId: repository.id,
        viewerId: viewer.id,
        actorLogin: actorLogin,
        hasMergeQueue: true,
        method: 'merge_queue',
        updateRulesetIds: updateRulesetIds,
      },
    };
  }
  var methods = [
    repository.mergeCommitAllowed === true && !(protection && protection.requiresLinearHistory) &&
      !rules.nodes.some(function (rule) { return rule.type === 'REQUIRED_LINEAR_HISTORY'; }) ? 'MERGE' : null,
    repository.squashMergeAllowed === true ? 'SQUASH' : null,
    repository.rebaseMergeAllowed === true ? 'REBASE' : null,
  ].filter(function (method) {
    return method && rules.nodes.every(function (rule) {
      var allowed = rule.type === 'PULL_REQUEST' && rule.parameters && rule.parameters.allowedMergeMethods;
      return !Array.isArray(allowed) || allowed.includes(method);
    });
  });
  var method = methods.includes(repository.viewerDefaultMergeMethod) ? repository.viewerDefaultMergeMethod : methods[0];
  if (!method) return { kind: 'denied', cacheable: true };
  return {
    kind: 'eligible',
    pr: pr,
    policy: {
      repositoryId: repository.id,
      viewerId: viewer.id,
      actorLogin: actorLogin,
      hasMergeQueue: false,
      method: method.toLowerCase(),
      updateRulesetIds: updateRulesetIds,
    },
  };
}

function buildPrMergeResult(policy, snapshot, livePr) {
  var prId = (livePr && livePr.id) || (typeof snapshot.id === 'string' && snapshot.id ? snapshot.id : null);
  var clean = snapshot.mergeable === 'MERGEABLE' && snapshot.mergeStateStatus === 'CLEAN' &&
    /^[a-f0-9]{40}$/.test(snapshot.headRefOid) &&
    (!livePr || (livePr.mergeable === 'MERGEABLE' && livePr.mergeStateStatus === 'CLEAN' && livePr.headRefOid === snapshot.headRefOid));
  if (clean && !prId) return null;
  if (policy.hasMergeQueue) {
    return {
      eligible: true,
      actorLogin: policy.actorLogin,
      target: clean ? {
        id: policy.repositoryId + ':' + prId,
        prId: prId,
        actor: policy.viewerId,
        base: snapshot.baseRefName,
        sha: snapshot.headRefOid,
        method: 'merge_queue',
      } : null,
    };
  }
  return {
    eligible: true,
    actorLogin: policy.actorLogin,
    target: clean ? {
      id: policy.repositoryId + ':' + prId,
      actor: policy.viewerId,
      base: snapshot.baseRefName,
      sha: snapshot.headRefOid,
      method: policy.method,
    } : null,
  };
}

async function fetchPrMergePolicyLive(variables, snapshot, callId, freshMergePolicy, policyKey) {
  var startGen = authCacheGen;
  var startRepoGen = repoCacheGen;
  var startSeq = ++cacheSeq;
  var flight = { gen: startGen, startSeq: startSeq, invalidated: false, promise: null };
  var run = (async function () {
    var result = await gql(PR_MERGE_QUERY, variables, callId);
    var expectedGen = result && result.viewerSwitched ? result.effectiveAuthGen : startGen;
    if ((result && result.authStale) || authCacheGen !== expectedGen) {
      return { evaluated: { kind: 'error' }, leaderNumber: variables.number, authStale: true, authGen: authCacheGen };
    }
    var evaluated = evaluatePrMergePolicyData(result, snapshot.baseRefName);
    if (freshMergePolicy) {
      invalidateOlderInflight(prMergePolicyInflight, policyKey, startSeq);
    }
    if (!flight.invalidated && startGen === authCacheGen && startRepoGen === repoCacheGen) {
      if (evaluated.kind === 'eligible') {
        putLruTtlEntry(prMergePolicyCache, PR_MERGE_POLICY_CACHE_MAX, policyKey, {
          gen: startGen,
          repoGen: startRepoGen,
          seq: startSeq,
          kind: 'eligible',
          policy: evaluated.policy,
          expiresAt: Date.now() + PR_MERGE_POLICY_TTL_MS,
        });
      } else if (evaluated.kind === 'denied' && evaluated.cacheable) {
        putLruTtlEntry(prMergePolicyCache, PR_MERGE_POLICY_CACHE_MAX, policyKey, {
          gen: startGen,
          repoGen: startRepoGen,
          seq: startSeq,
          kind: 'denied',
          expiresAt: Date.now() + PR_MERGE_POLICY_NEGATIVE_TTL_MS,
        });
      } else if (freshMergePolicy) {
        prMergePolicyCache.delete(policyKey);
      }
    } else if (freshMergePolicy && evaluated.kind !== 'eligible') {
      prMergePolicyCache.delete(policyKey);
    }
    return { evaluated: evaluated, leaderNumber: variables.number, authStale: false, authGen: expectedGen };
  })();
  flight.promise = run;
  if (!freshMergePolicy && prMergePolicyInflight.size < PR_MERGE_POLICY_CACHE_MAX) {
    prMergePolicyInflight.set(policyKey, flight);
  }
  try {
    return await run;
  } finally {
    if (!freshMergePolicy && prMergePolicyInflight.get(policyKey) === flight) {
      prMergePolicyInflight.delete(policyKey);
    }
  }
}

async function fetchPrMergeInfo(variables, snapshot, callId, options) {
  var entryAuthGen = authCacheGen;
  var deniedAt = function (gen) { return { eligible: false, target: null, authGen: gen }; };
  var stale = function () { return { eligible: false, target: null, authStale: true, authGen: authCacheGen }; };
  var freshMergePolicy = Boolean(options && options.freshMergePolicy === true);
  if (snapshot.state !== 'OPEN' || snapshot.isDraft !== false || snapshot.merged ||
      !/^[a-f0-9]{40}$/.test(snapshot.headRefOid)) return deniedAt(entryAuthGen);
  var baseRefName = typeof snapshot.baseRefName === 'string' && snapshot.baseRefName ? snapshot.baseRefName : '';
  if (!baseRefName) return deniedAt(entryAuthGen);
  if (snapshot.mergeQueueEntry != null && !freshMergePolicy) {
    return {
      eligible: false,
      target: null,
      enqueued: true,
      ...(observedAuthActor.login ? { actorLogin: observedAuthActor.login } : {}),
      authGen: entryAuthGen,
    };
  }
  var policyKey = String(variables.owner).toLowerCase() + '/' + String(variables.name).toLowerCase() + '\0' + baseRefName;
  if (!freshMergePolicy) {
    var cached = getLruTtlEntry(prMergePolicyCache, policyKey, Date.now());
    if (cached) {
      if (cached.kind === 'denied') return deniedAt(cached.gen);
      if (cached.kind === 'eligible' && cached.policy) {
        var cachedResult = buildPrMergeResult(cached.policy, snapshot, null);
        if (cachedResult) {
          var cachedPolicyGen = cached.gen;
          if (!await canBypassUpdateRulesets(variables, cached.policy.updateRulesetIds, callId, { freshMergePolicy: false })) {
            return authCacheGen !== cachedPolicyGen ? stale() : deniedAt(cachedPolicyGen);
          }
          if (authCacheGen !== cachedPolicyGen) return stale();
          return Object.assign({}, cachedResult, { authGen: cachedPolicyGen });
        }
      }
    }
  }
  var outcome = null;
  if (!freshMergePolicy) {
    var inflight = prMergePolicyInflight.get(policyKey);
    if (inflight && !inflight.invalidated && inflight.gen === authCacheGen) {
      outcome = await inflight.promise;
    }
  }
  if (!outcome) {
    outcome = await fetchPrMergePolicyLive(variables, snapshot, callId, freshMergePolicy, policyKey);
  } else if (!outcome.authStale && authCacheGen === outcome.authGen && outcome.leaderNumber !== variables.number && outcome.evaluated.kind === 'pr-race') {
    outcome = await fetchPrMergePolicyLive(variables, snapshot, callId, freshMergePolicy, policyKey);
  }
  if (outcome.authStale || authCacheGen !== outcome.authGen) return stale();
  var effectiveGen = outcome.authGen;
  var evaluated = outcome.evaluated;
  if (evaluated.kind === 'pr-race') {
    return evaluated.enqueued
      ? { eligible: false, target: null, enqueued: true, actorLogin: evaluated.actorLogin, authGen: effectiveGen }
      : deniedAt(effectiveGen);
  }
  if (evaluated.kind !== 'eligible' || !evaluated.policy) return deniedAt(effectiveGen);
  var livePr = outcome.leaderNumber === variables.number ? evaluated.pr : null;
  var built = buildPrMergeResult(evaluated.policy, snapshot, livePr);
  if (!built) {
    // 兼容未在 PR_STATUS_QUERY 中返回 pullRequest.id 的旧夹具：回退到当前 PR 实查一次拿 id。
    var ownOutcome = await fetchPrMergePolicyLive(variables, snapshot, callId, true, policyKey);
    if (ownOutcome.authStale || authCacheGen !== ownOutcome.authGen) return stale();
    effectiveGen = ownOutcome.authGen;
    if (ownOutcome.evaluated.kind !== 'eligible' || !ownOutcome.evaluated.policy) return deniedAt(effectiveGen);
    evaluated = ownOutcome.evaluated;
    built = buildPrMergeResult(evaluated.policy, snapshot, evaluated.pr);
    if (!built) return deniedAt(effectiveGen);
  }
  if (!await canBypassUpdateRulesets(variables, evaluated.policy.updateRulesetIds, callId, { freshMergePolicy: freshMergePolicy })) {
    return authCacheGen !== effectiveGen ? stale() : deniedAt(effectiveGen);
  }
  if (authCacheGen !== effectiveGen) return stale();
  return Object.assign({}, built, { authGen: effectiveGen });
}

async function fetchPrStatus(repo, number, callId, options) {
  var opts = options || {};
  var bypassBackoff = opts.bypassBackoff === true;
  var freshMergePolicy = opts.freshMergePolicy === true;
  var slash = repo.indexOf('/');
  var variables = { owner: repo.slice(0, slash), name: repo.slice(slash + 1), number: number };
  var now = Date.now();
  await syncSharedRateLimitFromDisk(now);
  var statusBeforeAuthGen = authCacheGen;
  var gqlBackoffUntil = bypassBackoff ? 0 : activeBucketRateLimitUntil('graphql', now);
  var r;
  if (gqlBackoffUntil > now) {
    r = {
      err: t('status403RateLimit'),
      status: 403,
      rateLimited: true,
      rateLimitBucket: 'graphql',
      retryAt: gqlBackoffUntil,
    };
  } else {
    r = await gql(PR_STATUS_QUERY, variables, callId).catch(function (err) {
      return { err: String(err && err.message || err), retryable: true };
    });
  }
  if (r.err) {
    var errAuthStale = Boolean(r.authStale || authCacheGen !== statusBeforeAuthGen);
    if (r.status === 401 || r.status === 404) {
      return { err: r.err, status: r.status, ...(errAuthStale ? { authStale: true } : {}) };
    }
    var restBackoffUntil = bypassBackoff ? 0 : activeBucketRateLimitUntil('rest', Date.now());
    if (restBackoffUntil <= Date.now()) {
      var rest = await fetchPrStatusRest(repo, number, callId);
      var restAuthStale = Boolean(errAuthStale || rest.authStale || authCacheGen !== statusBeforeAuthGen);
      if (rest.pr) {
        return {
          pr: rest.pr,
          degraded: true,
          rateLimited: Boolean(r.rateLimited),
          retryAt: r.retryAt || null,
          retryable: r.retryable,
          degradedNote: r.rateLimited ? formatGraphqlDegradedNote(r.retryAt) : null,
          authGen: authCacheGen,
          ...(restAuthStale ? { authStale: true } : {}),
        };
      }
      if (rest.status === 401 || rest.status === 404) {
        return { err: rest.err, status: rest.status, ...(restAuthStale ? { authStale: true } : {}) };
      }
      var mergedRetryAt = Math.max(Number(r.retryAt) || 0, Number(rest.retryAt) || 0) || null;
      return {
        err: r.err,
        status: r.status || rest.status,
        rateLimited: Boolean(r.rateLimited || rest.rateLimited),
        retryAt: mergedRetryAt,
        retryable: r.retryable || rest.retryable,
        ...(restAuthStale ? { authStale: true } : {}),
      };
    }
    return {
      err: r.err,
      status: r.status,
      rateLimited: Boolean(r.rateLimited || restBackoffUntil > Date.now()),
      retryAt: Math.max(Number(r.retryAt) || 0, restBackoffUntil) || null,
      ...(errAuthStale ? { authStale: true } : {}),
    };
  }
  var pr = r.data.repository && r.data.repository.pullRequest;
  if (!pr) return { err: t('status404'), status: 404 };
  var last = pr.commits && pr.commits.nodes && pr.commits.nodes[0];
  var rollup = last && last.commit && last.commit.statusCheckRollup;
  var threads = ((pr.reviewThreads && pr.reviewThreads.nodes) || []).slice();
  // More than 100 threads: read the rest, so unresolved ones on later pages are not counted as none.
  var page = pr.reviewThreads && pr.reviewThreads.pageInfo;
  var threadsAuthStale = false;
  for (var pages = 1; page && page.hasNextPage && page.endCursor && pages < PR_THREAD_PAGES_MAX; pages++) {
    var more = await gql(PR_THREADS_QUERY, { owner: repo.slice(0, slash), name: repo.slice(slash + 1), number: number, after: page.endCursor }, callId);
    // A page that cannot be read leaves the count unknown, so the whole status is an error rather than a green zero.
    if (more.err) {
      return {
        err: more.err,
        status: more.status,
        rateLimited: Boolean(more.rateLimited),
        retryAt: more.retryAt || null,
        retryable: more.retryable,
        ...((more.authStale || r.authStale || threadsAuthStale || authCacheGen !== statusBeforeAuthGen) ? { authStale: true } : {}),
      };
    }
    if (more.authStale) threadsAuthStale = true;
    var next = more.data.repository && more.data.repository.pullRequest && more.data.repository.pullRequest.reviewThreads;
    if (!next) return { err: t('status404'), status: 404 };
    threads = threads.concat(next.nodes || []);
    page = next.pageInfo;
  }
  if (page && page.hasNextPage) return { err: t('prThreadsTruncated') };
  var statusAuthStale = Boolean(r.authStale || threadsAuthStale || authCacheGen !== statusBeforeAuthGen);
  var beforeMergeInfoGen = authCacheGen;
  var mergeInfo = (statusAuthStale || isBucketQuotaLow('graphql', Date.now()))
    ? { eligible: false, target: null, authGen: beforeMergeInfoGen, ...(statusAuthStale ? { authStale: true } : {}) }
    : await fetchPrMergeInfo(variables, pr, callId, { freshMergePolicy: freshMergePolicy }).catch(function () {
      return { eligible: false, target: null, authGen: beforeMergeInfoGen, ...(authCacheGen !== beforeMergeInfoGen ? { authStale: true } : {}) };
    });
  var mergeAuthGen = typeof mergeInfo.authGen === 'number' ? mergeInfo.authGen : beforeMergeInfoGen;
  var totalAuthStale = Boolean(statusAuthStale || mergeInfo.authStale || authCacheGen !== mergeAuthGen);
  var gqlHeadRepo = pr.headRepository && typeof pr.headRepository.nameWithOwner === 'string' && PR_REPO_RE.test(pr.headRepository.nameWithOwner.trim())
    ? pr.headRepository.nameWithOwner.trim()
    : (pr.isCrossRepository === false ? repo : null);
  var gqlCrossRepo = typeof pr.isCrossRepository === 'boolean'
    ? pr.isCrossRepository
    : (gqlHeadRepo ? gqlHeadRepo.toLowerCase() !== repo.toLowerCase() : null);
  var out = {
    pr: {
      number: pr.number,
      title: pr.title || '',
      author: pr.author && pr.author.login || null,
      url: pr.url || '',
      state: pr.merged ? 'merged' : pr.state === 'CLOSED' ? 'closed' : 'open',
      draft: pr.isDraft === true,
      base: pr.baseRefName || '',
      head: pr.headRefName || '',
      ...(gqlHeadRepo ? { headRepo: gqlHeadRepo } : {}),
      ...(typeof gqlCrossRepo === 'boolean' ? { crossRepo: gqlCrossRepo } : {}),
      ci: rollup ? rollup.state : null,
      openThreads: threads.filter(function (n) { return n && n.isResolved === false; }).length,
      mergeState: pr.mergeStateStatus || null,
      review: pr.reviewDecision || null,
      merge: totalAuthStale ? null : mergeInfo.target,
      mergeEligible: totalAuthStale ? false : mergeInfo.eligible,
      mergeQueued: Boolean(pr.mergeQueueEntry != null || mergeInfo.enqueued === true),
      ...(!totalAuthStale && mergeInfo.actorLogin ? { mergeActorLogin: mergeInfo.actorLogin } : {}),
    },
    authGen: totalAuthStale ? authCacheGen : mergeAuthGen,
  };
  if (totalAuthStale) out.authStale = true;
  return out;
}

/* ── 参数整理 ── */

function parsePrRef(value, repo) {
  var s = String(value).trim();
  var m = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)(?:[/?#].*)?$/.exec(s);
  if (m) return { repo: m[1] + '/' + m[2], number: Number(m[3]) };
  m = /^#?(\d+)$/.exec(s);
  return m && repo ? { repo: repo, number: Number(m[1]) } : null;
}

function prCount(value) {
  var n = Number(value);
  return value !== null && value !== '' && Number.isInteger(n) && n >= 0 && n < 1e7 ? n : null;
}

function prFiles(list) {
  if (!Array.isArray(list)) return null;
  var out = [];
  for (var i = 0; i < list.length && out.length < PR_FILES_KEPT; i++) {
    var f = list[i];
    var p = f && typeof f === 'object' ? f.path : f;
    if (typeof p !== 'string' || !p.trim()) continue;
    out.push({
      path: p.trim().slice(0, 300),
      additions: f && typeof f === 'object' ? prCount(f.additions) : null,
      deletions: f && typeof f === 'object' ? prCount(f.deletions) : null,
    });
  }
  return out;
}

function prText(value) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 255) : '';
}

/** 提供给 Agent 精简的标题素材；最终任务名遵循 #编号 简短主题。 */
function prTaskTitle(card) {
  return ('#' + card.pr.number + ' ' + (card.pr.title || card.repo)).slice(0, PR_TITLE_MAX);
}

function newPrCard(id, repo) {
  return {
    id: id, repo: repo, head: '', base: '', commits: null, files: null, filesTotal: null,
    stage: 'ask', publishingDraft: false, queued: false, pr: null,
    renamed: false, following: false, followedEver: false, followDeclined: false, pending: null,
    settingsOpen: false, note: null, followNotice: null, settingsApplied: false,
  };
}

/* ── 渲染 ───────────────────────────────────────────────────────────────
 * 颜色全部取宿主注入的主题变量;PR 状态色不在宿主变量里,用 light-dark() 按
 * 宿主声明的 color-scheme 取浅/深两套值(与客户端 PR 状态色一致)。
 * ──────────────────────────────────────────────────────────────────── */

var PR_GREEN = 'light-dark(#2ea043,#3fb950)';
var PR_BLUE = '#417cdd';
var PR_HOVER = 'color-mix(in srgb,transparent,var(--text-primary) 7%)';
var PR_BASE_CSS =
  '*{box-sizing:border-box}' +
  'button{font:inherit;color:inherit;margin:0;padding:0;border:0;background:var(--bg,transparent);cursor:pointer;' +
  '-webkit-user-select:none;user-select:none;transition:background-color var(--motion-fast,120ms) var(--motion-ease-out,ease-out)}' +
  'button:hover:not(:disabled){background:var(--hover,var(--bg,transparent))}' +
  'button:disabled{cursor:default;opacity:.5}' +
  'button:focus-visible{outline:2px solid var(--focus-ring,#417cdd);outline-offset:2px}' +
  // 宿主在 PR 于卡片之外合并或关闭时按同一份状态重画头部图标并加底色；新外观的图标不带底色（引用卡同样适用）。
  '[style*="--pr-ic"]{background:transparent!important}';
var PR_CSS = '<style>' + PR_BASE_CSS +
  'button[data-ghost-action^="pr:"]::before,button[data-ghost-task-archive]::before{content:attr(aria-label)}' +
  'a{color:inherit;text-decoration:none}a:hover{text-decoration:underline;text-underline-offset:2px}' +
  'div[style*="flex-direction"]>div[style*="order:0"],div[style*="flex-direction"]>div[style*="order: 0"]{display:none}' +
  'div[data-ghost-width="full"]>div[style*="flex-direction"]>div[style*="order:0"],div[data-ghost-width="full"]>div[style*="flex-direction"]>div[style*="order: 0"]{display:block}' +
  '@keyframes prspin{to{transform:rotate(360deg)}}' +
  '</style>';

function prSpan(style) {
  return '<span style="position:absolute;' + style + '"></span>';
}

function prRing(cx, cy) {
  return prSpan('left:' + (cx - 2.4) + 'px;top:' + (cy - 2.4) + 'px;width:4.8px;height:4.8px;border:1.6px solid currentColor;border-radius:50%');
}

function prVLine(x, y1, y2) {
  return prSpan('left:' + (x - 0.8) + 'px;top:' + y1 + 'px;width:1.6px;height:' + (y2 - y1) + 'px;border-radius:1px;background:currentColor');
}

function prHLine(y, x1, x2) {
  return prSpan('left:' + x1 + 'px;top:' + (y - 0.8) + 'px;width:' + (x2 - x1) + 'px;height:1.6px;border-radius:1px;background:currentColor');
}

/** 16px 的 git 图形(分支 / PR / 草稿 / 已合并 / 已关闭 / 进行中),按 Lucide 的几何画。 */
function prGlyph(kind) {
  var stroke = '1.6px solid currentColor';
  var parts;
  if (kind === 'branch') {
    parts = prVLine(4, 2, 9.6) + prRing(12, 4) + prRing(4, 12) +
      prSpan('left:6.4px;top:6.4px;width:6.4px;height:6.4px;border-right:' + stroke + ';border-bottom:' + stroke + ';border-bottom-right-radius:6px');
  } else if (kind === 'spinner') {
    parts = prSpan('left:1px;top:1px;width:14px;height:14px;border:' + stroke + ';border-top-color:transparent;border-radius:50%;animation:prspin var(--motion-spinner-cycle,900ms) linear infinite');
  } else if (kind === 'merged') {
    parts = prRing(4, 4) + prVLine(4, 6.4, 14.4) + prRing(12, 12) +
      prSpan('left:3.2px;top:6px;width:6.4px;height:6.8px;border-left:' + stroke + ';border-bottom:' + stroke + ';border-bottom-left-radius:6px');
  } else {
    parts = prRing(4, 4) + prVLine(4, 6.4, 14.4) + prRing(12, 12);
    if (kind === 'draft') {
      parts += prVLine(12, 2.2, 4) + prVLine(12, 5.8, 7.6);
    } else if (kind === 'closed') {
      parts += prVLine(12, 6.8, 9.6) +
        prSpan('left:11.2px;top:0.8px;width:1.6px;height:4.6px;border-radius:1px;background:currentColor;transform:rotate(45deg)') +
        prSpan('left:11.2px;top:0.8px;width:1.6px;height:4.6px;border-radius:1px;background:currentColor;transform:rotate(-45deg)');
    } else {
      parts += prSpan('left:7.6px;top:3.2px;width:5.2px;height:6.4px;border-top:' + stroke + ';border-right:' + stroke + ';border-top-right-radius:2.4px');
    }
  }
  return '<span style="position:relative;display:block;width:16px;height:16px">' + parts + '</span>';
}

/**
 * 设置按钮的齿轮。新版宿主认 data-ghost-icon="settings",换成 App 里同一个设置图标;
 * 旧版宿主显示里面用 CSS 拼的兜底齿轮(描边外圈 + 中心孔,8 个齿绕中心旋转排布)。
 */
function prGearGlyph() {
  var teeth = '';
  for (var i = 0; i < 8; i++) {
    teeth += prSpan('left:6.8px;top:0.6px;width:2.4px;height:2.8px;border-radius:0.6px;background:currentColor;' +
      'transform-origin:1.2px 7.4px;transform:rotate(' + (i * 45) + 'deg)');
  }
  return '<span data-ghost-icon="settings" style="position:relative;display:block;width:16px;height:16px">' + teeth +
    prSpan('left:2.6px;top:2.6px;width:10.8px;height:10.8px;border:1.6px solid currentColor;border-radius:50%') +
    prRing(8, 8) + '</span>';
}

function prCheckGlyph() {
  return '<span style="display:inline-block;width:5px;height:9px;margin:-3px 3px 0 2px;' +
    'border-right:1.6px solid currentColor;border-bottom:1.6px solid currentColor;transform:rotate(45deg)"></span>';
}

function prMiniSpinner() {
  return '<span style="display:inline-block;width:11px;height:11px;margin-right:2px;border:1.5px solid currentColor;' +
    'border-top-color:transparent;border-radius:50%;animation:prspin var(--motion-spinner-cycle,900ms) linear infinite"></span>';
}

/** 头部的状态图标：开放绿色、已合并蓝色、草稿与关闭为次级色，与 Actions 卡的状态图标同一位置。 */
function prTile(glyph, tone) {
  var color = tone === 'open' ? PR_GREEN : tone === 'merged' ? PR_BLUE : tone === 'muted' ? 'var(--text-tertiary)' : 'var(--text-secondary)';
  return '<div style="--pr-ic:1;display:grid;flex:none;place-items:center;width:20px;height:20px;margin-top:1px;color:' + color + '">' +
    prGlyph(glyph) + '</div>';
}

var PR_SEP = '<span style="color:var(--text-tertiary)"> · </span>';

/** 头部：状态图标、标题（是链接时后面跟外链图标）和仓库一行，设置按钮靠右。与 Actions 卡同一套。 */
function prHeader(tile, titleHtml, metaParts, pr, gear, linked) {
  return '<div style="display:flex;align-items:flex-start;gap:10px;padding:14px 12px 0 16px">' +
    tile +
    '<div style="flex:1;min-width:0">' +
    '<div style="display:flex;align-items:center;gap:2px;min-width:0">' +
    '<span style="min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:15px;line-height:22px;font-weight:600">' + titleHtml + '</span>' +
    (linked ? '<span style="display:inline-flex;flex:none;margin:0 2px 0 4px;color:var(--text-tertiary)">' + actionsIconSlot('external-link', 13) + '</span>' : '') +
    prCopyButton(pr) + '</div>' +
    '<div style="overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:12px;line-height:18px;color:var(--text-secondary)">' +
    metaParts.join(PR_SEP) + '</div>' +
    '</div>' + (gear || '') + '</div>';
}

/** 头部下面的状态区：分支与改动、实时检查状态、提示。 */
function prStatusArea(html) {
  return html ? '<div style="padding:8px 16px 0;font-size:12px;line-height:18px;color:var(--text-secondary)">' + html + '</div>' : '';
}

/**
 * 底栏：左边是跟进状态（跟进中、正在开启…），右边是按钮，每张卡最多一个主按钮。
 * 状态和按钮在同一个 open-only 组里(标题栏 PR 浮窗取的就是这一组,跟进中的状态点也在里面);
 * 常驻入口和归档按钮不在组里,PR 在卡片之外合并后照常显示。
 */
function prFooter(leftHtml, actionsHtml, openOnly, archiveHtml, persistentHtml) {
  if (!leftHtml && !actionsHtml && !archiveHtml && !persistentHtml) return '<div style="height:14px"></div>';
  var group = leftHtml || actionsHtml
    // margin-left:auto: 标题栏浮窗在组里没有按钮时(需手动停止的跟进)靠它认出这一组。
    ? '<div' + (openOnly || '') + ' style="display:flex;flex:1 1 auto;flex-wrap:wrap;align-items:center;gap:8px;min-width:0;margin-left:auto">' +
      leftHtml + '<span style="flex:1 1 0"></span>' + actionsHtml + '</div>'
    : '';
  var rest = (persistentHtml || '') + (archiveHtml || '');
  return '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:12px 16px 14px">' + group +
    // 归档按钮不放进 open-only 的那一组:PR 在卡片之外合并后,那一组被藏起,这颗正好露出来。
    (rest ? '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-left:auto">' + rest + '</div>' : '') +
    '</div>';
}

/**
 * 归档任务按钮(data-ghost-task-archive):点击由 Cindy 走标准归档流程,插件收不到这次点击。
 * 写成 display:none,新版 Cindy 在 PR 已合并或关闭时把它露出来(包括在卡片之外合并的情况),
 * 旧版 Cindy 和手机不认这个标记,一直藏着。开了「合并后自动归档」时加 -auto,由 Cindy 自己确认
 * 已合并、用户看过并离开、归档不会丢东西后才归档。
 */
function prArchiveButton(card, settings) {
  if (!card.pr || card.scheduleTargetSessionId || card.dedicatedFollowSource) return '';
  var eff = effectivePrSettings(card, settings);
  var ended = card.stage === 'merged' || card.stage === 'closed';
  return '<button data-ghost-task-archive="' + prEsc(card.repo + '#' + card.pr.number) + '"' +
    (ended ? ' data-ghost-task-archive-state="' + card.stage + '"' : '') +
    (eff.autoArchive ? ' data-ghost-task-archive-auto' : '') +
    ' aria-label="' + prEsc(t('prArchiveTask')) + '" style="' + PR_PILL.replace('display:inline-flex;', 'display:none;') +
    'border:1px solid var(--border-default);--bg:var(--surface-elevated);--hover:color-mix(in srgb,var(--surface-elevated),var(--text-primary) 8%)"></button>';
}

/**
 * data-ghost-pr-open-only:只在 PR 还开着时成立的部分(跟进中、操作按钮、「开放中」)。
 * 卡片是调用时的快照;PR 在卡片之外被合并或关闭时(有人在 GitHub 上手动合并,Agent 没被叫醒),
 * 宿主按标题栏同一份状态把这些藏起来,卡片不会继续说「跟进中」。旧版宿主不认这个属性,照常显示。
 */
function prOpenOnly(card) {
  return card.pr ? ' data-ghost-pr-open-only="' + prEsc(card.repo + '#' + card.pr.number) + '"' : '';
}

var PR_PILL = 'display:inline-flex;align-items:center;height:32px;padding:0 12px;border-radius:9999px;font-size:13px;font-weight:500;white-space:nowrap;';

// 点击后按钮上显示的「处理中」文字:新版宿主据此转圈并一直保持到插件答复(新卡片或回执),
// 旧版宿主忽略这个属性。只给会交给 Agent 或要等网络的按钮加。
function prBusyLabel(action) {
  switch (action) {
    case 'pr:publish': return t('prBusyPublish');
    case 'pr:draft': return t('prBusyDraft');
    case 'pr:follow': return t('prBusyFollow');
    case 'pr:pause': return t('prBusyPause');
    case 'pr:stop': return t('prBusyStop');
    case 'pr:ready': return t('prBusyReady');
    case 'pr:resume': return t('prBusyResume');
    case 'pr:merge': return t('prBusyMerge');
    default: return action.indexOf('pr:merge-confirm:') === 0 ? t('prBusyMerge') : '';
  }
}

function prBusyLabelAttr(action) {
  var label = prBusyLabel(action);
  return label ? ' data-ghost-pending-label="' + prEsc(label) + '"' : '';
}

function prButton(action, label, style, inner, extraAttrs) {
  return '<button data-ghost-action="' + action + '" aria-label="' + prEsc(label) + '"' + (extraAttrs || '') + prBusyLabelAttr(action) + ' style="' + style + '">' + (inner || '') + '</button>';
}

// data-ghost-primary:手机端把它画成主按钮(电脑端靠这里的样式)。
var PR_CTA_STYLE = 'border:1px solid transparent;color:var(--accent-pure-cta-fg,#fff);' +
  '--bg:var(--accent-cta-bg,#000);--hover:color-mix(in srgb,var(--accent-cta-bg,#000),var(--surface-elevated) 18%)';

function prCtaButton(action, label, extraAttrs) {
  return prButton(action, label, PR_PILL + PR_CTA_STYLE, '', ' data-ghost-primary' + (extraAttrs || ''));
}

/**
 * 合并按钮:当前快照已可合并时直接露出;账号与分支规则已核实允许、仅在等 CI/评审变 CLEAN 时
 * 写成 display:none 并用 data-ghost-pr-merge-action 声明动作——新版宿主在同源状态变为 CLEAN
 * 时露出并激活点击(旧版宿主和旧手机丢掉未知属性,始终隐藏)。
 */
function prMergeButton(card, visible) {
  var slot = ' data-ghost-pr-merge-ready="' + prEsc(card.repo + '#' + card.pr.number) + '"';
  if (visible) return prCtaButton('pr:merge', t('prMerge'), slot);
  return '<button' + slot + ' data-ghost-pr-merge-action="pr:merge" data-ghost-primary aria-label="' +
    prEsc(t('prMerge')) + '" style="' + PR_PILL.replace('display:inline-flex;', 'display:none;') + PR_CTA_STYLE + '"></button>';
}

function prPillButton(action, label, primary) {
  return primary ? prCtaButton(action, label) : prButton(action, label, PR_PILL + ACTIONS_CHIP);
}

function prQuietButton(action, label, extra, inner) {
  return prButton(action, label, 'display:inline-flex;align-items:center;height:32px;padding:0 10px;border-radius:9999px;' +
    'font-size:12px;font-weight:500;color:var(--text-secondary);--hover:' + PR_HOVER + (extra || ''), inner);
}

/** 跟进中:按钮原地换成一行安静的状态(小绿点 + 次级文字),圆点由宿主播呼吸光环(data-ghost-live)。 */
function prFollowingPill() {
  // data-ghost-live-label:手机端据此把这一项画成带呼吸点的状态。
  return '<div data-ghost-live-label="' + prEsc(t('prStateFollowing')) + '" style="display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 4px;font-size:13px;color:var(--text-secondary);white-space:nowrap">' +
    '<span style="position:relative;flex:none;width:6px;height:6px">' +
    // 宿主按 data-ghost-live 给这层播呼吸光环;旧版宿主不认这个属性时它只是叠在圆点下的同色圆。
    '<span data-ghost-live style="position:absolute;inset:0;border-radius:50%;background:' + PR_GREEN + '"></span>' +
    '<span style="position:absolute;inset:0;border-radius:50%;background:' + PR_GREEN + '"></span></span>' +
    prEsc(t('prStateFollowing')) + '</div>';
}

function prChip(label, tone) {
  var icon = tone === true || tone === 'pending'
    ? prMiniSpinner()
    : tone === 'warn'
      ? '<span style="display:inline-block;width:7px;height:7px;margin-right:2px;border-radius:50%;background:var(--error-fg,#d93025)"></span>'
      : tone === 'wait'
        ? '<span style="display:inline-block;width:7px;height:7px;margin-right:2px;border-radius:50%;border:1.5px solid var(--text-tertiary)"></span>'
        : prCheckGlyph();
  return '<div style="display:inline-flex;align-items:center;height:32px;padding:0 2px;font-size:13px;color:var(--text-secondary);white-space:nowrap">' +
    '<span style="display:inline-flex;align-items:center;color:var(--text-tertiary)">' + icon + '</span>' +
    '<span style="margin-left:4px">' + prEsc(label) + '</span></div>';
}

function prStatusItem(tone, label) {
  var dot = tone === 'good'
    ? 'background:' + PR_GREEN
    : tone === 'bad'
      ? 'background:var(--error-fg,#d93025)'
      : 'border:1.5px solid var(--text-tertiary)';
  return '<div style="display:inline-flex;align-items:center;gap:6px;' + (tone === 'good' ? 'color:var(--text-primary)' : '') + '">' +
    '<span style="flex:none;width:7px;height:7px;border-radius:50%;' + dot + '"></span>' + prEsc(label) + '</div>';
}

function prStatusStrip(pr) {
  var items = '';
  if (pr.ci === 'SUCCESS') items += prStatusItem('good', t('prCiPassed'));
  else if (pr.ci === 'FAILURE' || pr.ci === 'ERROR') items += prStatusItem('bad', t('prCiFailed'));
  else if (pr.ci) items += prStatusItem('wait', t('prCiRunning'));
  if (typeof pr.openThreads === 'number') {
    items += pr.openThreads > 0
      ? prStatusItem('wait', t('prThreadsOpen', { count: pr.openThreads }))
      : prStatusItem('good', t('prThreadsNone'));
  }
  if (pr.mergeQueued) items += prStatusItem('wait', t('prMergeQueued'));
  else if (pr.mergeState === 'DIRTY') items += prStatusItem('bad', t('prMergeConflict'));
  else if (pr.mergeState === 'BEHIND') items += prStatusItem('wait', t('prMergeBehind', { base: pr.base || 'base' }));
  else if (pr.mergeState === 'CLEAN' && !(pr.openThreads > 0) && (!pr.ci || pr.ci === 'SUCCESS')) items += prStatusItem('good', t('prMergeReady'));
  else if (pr.review === 'CHANGES_REQUESTED') items += prStatusItem('wait', t('prMergeChanges'));
  else if (pr.review === 'REVIEW_REQUIRED') items += prStatusItem('wait', t('prMergeApproval'));
  else if (pr.mergeState !== null || pr.review !== null || pr.ci !== null || typeof pr.openThreads === 'number') items += prStatusItem('wait', t('prMergeWaiting'));
  return '<div style="display:flex;flex-wrap:wrap;gap:6px 16px">' + items + '</div>';
}

/** 分支与改动概况(下层左边)。 */
function prContextLine(card) {
  var head = card.head || (card.pr && card.pr.head) || '';
  var base = card.base || (card.pr && card.pr.base) || '';
  var parts = head ? [prEsc(head) + (base ? ' → ' + prEsc(base) : '')] : [];
  parts = parts.concat(prStatsParts(card));
  return parts.length ? '<div style="overflow:hidden;white-space:nowrap;text-overflow:ellipsis">' + parts.join(PR_SEP) + '</div>' : '';
}

function prSettingRow(action, label, hint, on, scope) {
  // data-ghost-toggle:手机端把这一行画成原生开关(文字取按钮里的标题和说明)。
  var accessibleLabel = scope ? label + ' (' + scope + ')' : label;
  return '<button data-ghost-action="' + action + '" data-ghost-toggle="' + (on ? 'on' : 'off') + '" aria-label="' + prEsc(on ? t('prTurnOff', { name: accessibleLabel }) : t('prTurnOn', { name: accessibleLabel })) + '" ' +
    'style="display:flex;width:100%;align-items:center;justify-content:space-between;gap:12px;padding:8px;border-radius:8px;text-align:left;--hover:' + PR_HOVER + '">' +
    '<div style="min-width:0"><div style="font-size:13px;line-height:18px;font-weight:500">' + prEsc(label) +
    (scope ? '<span style="display:inline-block;margin-left:6px;font-size:11px;font-weight:400;color:var(--text-secondary)">' + prEsc(scope) + '</span>' : '') + '</div>' +
    '<div style="font-size:12px;line-height:16px;color:var(--text-secondary)">' + prEsc(hint) + '</div></div>' +
    '<span style="position:relative;flex:none;width:36px;height:20px;border-radius:9999px;background:' + (on ? PR_BLUE : 'light-dark(#808080,#787878)') + '">' +
    '<span style="position:absolute;top:2px;left:' + (on ? 18 : 2) + 'px;width:16px;height:16px;border-radius:50%;background:#fcfcfc"></span></span></button>';
}

function prRotateGlyph() {
  return '<span data-ghost-icon="rotate-ccw" style="display:inline-flex;align-items:center;justify-content:center;width:13px;height:13px;font-size:13px;line-height:1">↺</span>';
}

function prResetIconButton(action, label, extraStyle) {
  return prButton(action, label,
    'display:grid;flex:none;place-items:center;width:24px;height:24px;border-radius:9999px;color:var(--text-tertiary);--hover:' + PR_HOVER +
    (extraStyle ? ';' + extraStyle : ''),
    prRotateGlyph());
}

function prScopeSourceBadge(scope, resolved, isAsk) {
  if (scope === 'global' || !resolved.overridden) return '';
  var badgeText = scope === 'pr' ? (isAsk ? t('prScopePublish') : t('prScopePr')) : t('prScopeRepo');
  return '<span style="flex:none;padding:1px 6px;border-radius:9999px;font-size:11px;line-height:15px;font-weight:500;' +
    'background:color-mix(in srgb,' + PR_BLUE + ' 14%,transparent);color:' + PR_BLUE + ';white-space:nowrap">' + prEsc(badgeText) + '</span>';
}

function prScopedToggleRow(action, resetKey, label, hint, scope, resolved, opts) {
  var o = opts || {};
  var on = Boolean(resolved.value);
  var disabled = o.disabled === true;
  var showReset = scope !== 'global' && resolved.overridden;
  var badgeHtml = prScopeSourceBadge(scope, resolved, o.isAsk);
  var switchHtml = '<span style="position:relative;flex:none;width:36px;height:20px;border-radius:9999px;background:' +
    (on ? PR_BLUE : 'light-dark(#808080,#787878)') + '">' +
    '<span style="position:absolute;top:2px;left:' + (on ? 18 : 2) + 'px;width:16px;height:16px;border-radius:50%;background:#fcfcfc"></span></span>';
  var resetSlot = showReset ? '<span style="flex:none;width:24px;height:24px"></span>' : '';
  var toggleBtn = '<button data-ghost-action="' + action + '" data-ghost-toggle="' + (on ? 'on' : 'off') + '" aria-label="' +
    prEsc(on ? t('prTurnOff', { name: label }) : t('prTurnOn', { name: label })) + '"' + (disabled ? ' disabled' : '') +
    ' style="display:flex;flex:1;min-width:0;align-items:center;justify-content:space-between;gap:12px;padding:7px 6px;border-radius:8px;text-align:left;--hover:' + PR_HOVER + '">' +
    '<div style="min-width:0">' +
      '<div style="font-size:13px;line-height:18px;font-weight:500">' + prEsc(label) + '</div>' +
      (hint ? '<div style="font-size:12px;line-height:16px;color:var(--text-secondary)">' + prEsc(hint) + '</div>' : '') +
    '</div>' +
    '<span style="display:inline-flex;flex:none;align-items:center;gap:6px">' + badgeHtml + resetSlot + switchHtml + '</span></button>';
  // 重置按钮位于开关左侧:避免 <button> 嵌套且兼容手机端 data-ghost-toggle 解析,叠在 24px 占位槽上(6px 右边距 + 36px 开关 + 6px 间距 = 48px)。
  var resetBtn = showReset
    ? prResetIconButton('prset:reset:' + resetKey, t('prResetField', { name: label }),
      'position:absolute;right:48px;top:50%;transform:translateY(-50%);z-index:1')
    : '';
  return '<div style="position:relative;display:flex;align-items:center">' + toggleBtn + resetBtn + '</div>';
}

// 手机端只看得到按钮的名字(aria-label),选中的那一段在名字里注明「当前」并附 data-ghost-selected;电脑端显示里面的文字。
function prSegment(action, label, active, inner, extraAttrs) {
  return prButton(action, active ? t('prChoiceCurrent', { name: label }) : label, 'display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 10px;border-radius:9999px;' +
    'font-size:12px;font-weight:500;white-space:nowrap;' + (active
      ? 'color:var(--text-primary);--bg:var(--surface-elevated);box-shadow:0 0 0 1px var(--border-default)'
      : 'color:var(--text-secondary);--hover:' + PR_HOVER), inner, (active ? ' data-ghost-selected' : '') + (extraAttrs || ''));
}

/** 推理档位与速度的显示名(和输入框旁的模型选择器一样跟在模型名后面)。 */
function prRouteExtras(route) {
  var effort = { minimal: t('prEffortMinimal'), low: t('prEffortLow'), medium: t('prEffortMedium'), high: t('prEffortHigh'),
    xhigh: t('prEffortXhigh'), max: t('prEffortMax') }[route.effort] || route.effort;
  var parts = effort ? [effort] : [];
  if (route.fastMode === 'ultrafast') parts.push(t('prUltrafastMode'));
  else if (route.fastMode === true) parts.push(t('prFastMode'));
  return parts;
}

/** 下拉箭头(卡内没有 SVG,用描边拼)。 */
function prChevron() {
  return '<span style="flex:none;display:inline-block;width:6px;height:6px;margin:0 2px -1px 8px;' +
    'border-right:1.5px solid var(--text-tertiary);border-bottom:1.5px solid var(--text-tertiary);transform:translateY(-2px) rotate(45deg)"></span>';
}

function prSplitModelLabel(label) {
  var raw = typeof label === 'string' ? label.trim() : '';
  var sep = raw.indexOf(' · ');
  if (sep > 0) {
    var primary = raw.slice(0, sep).trim();
    var secondary = raw.slice(sep + 3).trim();
    if (primary && secondary) return { primary: primary, secondary: secondary };
  }
  return { primary: raw, secondary: '' };
}

/** 单行跟进模型选择器:左侧标题与供应商/任务说明,右侧紧凑下拉触发器(含顶部「跟随当前任务」清晰项)。 */
function prScopedModelRow(scope, resolved, opts) {
  if (typeof cindy.pickModel !== 'function') return '';
  var o = opts || {};
  var m = resolved.value;
  var parts = m ? prSplitModelLabel(m.label) : null;
  var subtitle = m ? (parts.secondary || '') : t('prFollowModelTaskShort');
  var displayTitle = m ? parts.primary : t('prFollowModelTask');
  var ariaLabel = t('prFollowModelChangeTo', { name: m ? m.label : t('prFollowModelTask') });
  var triggerAttrs = ' data-ghost-model-select="' + (m ? prEsc(JSON.stringify(m.route)) : '') + '"' +
    ' data-ghost-model-clear-action="prset:modelTask" data-ghost-model-clear-label="' + prEsc(t('prFollowModelTask')) + '"';
  var trigger = prButton('prset:modelPick', ariaLabel,
    'display:inline-flex;align-items:center;min-width:0;max-width:220px;height:30px;padding:0 10px;border-radius:8px;font-size:12px;' +
    'border:1px solid var(--border-default);--bg:var(--surface-elevated);--hover:color-mix(in srgb,var(--surface-elevated),var(--text-primary) 6%)',
    '<span style="overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-weight:500">' + prEsc(displayTitle) + '</span>' +
    (m ? prRouteExtras(m.route).map(function (x) { return '<span style="flex:none;margin-left:6px;color:var(--text-secondary)">' + prEsc(x) + '</span>'; }).join('') : '') +
    prChevron(), triggerAttrs);
  var badgeHtml = prScopeSourceBadge(scope, resolved, o.isAsk);
  var resetBtn = '';
  if (scope !== 'global' && resolved.overridden) {
    resetBtn = prResetIconButton('prset:reset:followModel', t('prResetField', { name: t('prFollowModelShort') }));
  } else if (scope === 'global' && m) {
    // 兼容旧版桌面宿主与手机端:全局已指定模型时提供一键恢复跟随当前任务按钮。
    resetBtn = prResetIconButton('prset:modelTask', t('prResetModelTask'));
  }
  return '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;padding:7px 6px">' +
    '<div style="flex:1 1 120px;min-width:0">' +
      '<div style="font-size:13px;line-height:18px;font-weight:500">' + prEsc(t('prFollowModelShort')) + '</div>' +
      (subtitle ? '<div style="overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:12px;line-height:16px;color:var(--text-secondary)">' + prEsc(subtitle) + '</div>' : '') +
    '</div>' +
    '<div style="display:inline-flex;flex:none;align-items:center;gap:6px;max-width:100%">' + badgeHtml + resetBtn + trigger + '</div>' +
  '</div>';
}

function prScopedFollowModeRow(scope, resolved, opts) {
  var o = opts || {};
  var independent = Boolean(resolved.value);
  var badgeHtml = prScopeSourceBadge(scope, resolved, o.isAsk);
  var seg = '<div style="display:inline-flex;flex:none;gap:2px;padding:2px;border-radius:9999px;background:var(--surface-chip)">' +
    prSegment('prset:followMode:current', t('prFollowModeCurrent'), !independent, prEsc(t('prFollowModeCurrent'))) +
    prSegment('prset:followMode:independent', t('prFollowModeIndependent'), independent, prEsc(t('prFollowModeIndependent'))) +
    '</div>';
  var resetBtn = scope !== 'global' && resolved.overridden
    ? prResetIconButton('prset:reset:independentFollow', t('prResetField', { name: t('prFollowModeTitle') }))
    : '';
  return '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;padding:7px 6px">' +
    '<div style="flex:1 1 120px;min-width:0">' +
      '<div style="font-size:13px;line-height:18px;font-weight:500">' + prEsc(t('prFollowModeTitle')) + '</div>' +
      '<div style="font-size:12px;line-height:16px;color:var(--text-secondary)">' + prEsc(t('prFollowModeHint')) + '</div>' +
    '</div>' +
    '<div style="display:inline-flex;flex:none;align-items:center;gap:6px">' + badgeHtml + resetBtn + seg + '</div>' +
  '</div>';
}

function prReadyActionHintText(action) {
  if (action === 'merge') return t('prReadyActionMergeHint');
  if (action === 'silent') return t('prReadyActionSilentHint');
  return t('prReadyActionNotifyHint');
}

function prScopedReadyActionRow(scope, resolved, opts) {
  var o = opts || {};
  var val = prReadyActionFrom(resolved.value);
  var allDisabled = o.allDisabled === true;
  var mergeDisabled = allDisabled || o.mergeDisabled === true;
  var hint = o.hint || prReadyActionHintText(val);
  var badgeHtml = prScopeSourceBadge(scope, resolved, o.isAsk);
  var resetBtn = scope !== 'global' && resolved.overridden
    ? prResetIconButton('prset:reset:readyAction', t('prResetField', { name: t('prReadyActionTitle') }))
    : '';
  var seg = '<div style="display:inline-flex;flex:none;gap:2px;padding:2px;border-radius:9999px;background:var(--surface-chip)">' +
    prSegment('prset:readyAction:merge', t('prReadyActionMerge'), val === 'merge', prEsc(t('prReadyActionMerge')), mergeDisabled ? ' disabled' : '') +
    prSegment('prset:readyAction:notify', t('prReadyActionNotify'), val === 'notify', prEsc(t('prReadyActionNotify')), allDisabled ? ' disabled' : '') +
    prSegment('prset:readyAction:silent', t('prReadyActionSilent'), val === 'silent', prEsc(t('prReadyActionSilent')), allDisabled ? ' disabled' : '') +
    '</div>';
  return '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;padding:7px 6px">' +
    '<div style="flex:1 1 120px;min-width:0">' +
      '<div style="font-size:13px;line-height:18px;font-weight:500">' + prEsc(t('prReadyActionTitle')) + '</div>' +
      (hint ? '<div style="font-size:12px;line-height:16px;color:var(--text-secondary)">' + prEsc(hint) + '</div>' : '') +
    '</div>' +
    '<div style="display:inline-flex;flex:none;align-items:center;gap:6px">' + badgeHtml + resetBtn + seg + '</div>' +
  '</div>';
}

function prAutoMergeNotice(card, settings) {
  if (!card || !card.pr || card.stage !== 'open' || card.pr.draft) return '';
  var eff = effectivePrSettings(card, settings);
  if (eff.readyAction === 'merge') {
    if (!prAutoMergeHasFollow(card)) {
      return '<div style="margin-top:4px;color:var(--text-secondary)">' + prEsc(t('prAutoMergeNeedsFollow')) + '</div>';
    }
    var label = eff.readyActionSource === 'pr'
      ? t('prAutoMergeActive')
      : eff.readyActionSource === 'repo'
        ? t('prAutoMergeRepoActive')
        : t('prAutoMergeGlobalActive');
    return '<div style="margin-top:4px;color:var(--text-secondary)">' + prEsc(label) + '</div>';
  }
  if (eff.readyAction === 'silent' && prAutoMergeHasFollow(card)) {
    var silentLabel = eff.readyActionSource === 'pr'
      ? t('prReadySilentActive')
      : eff.readyActionSource === 'repo'
        ? t('prReadySilentRepoActive')
        : t('prReadySilentGlobalActive');
    return '<div style="margin-top:4px;color:var(--text-secondary)">' + prEsc(silentLabel) + '</div>';
  }
  return '';
}

function prScopeTabDot(activeCount) {
  return activeCount > 0
    ? '<span style="display:inline-block;width:5px;height:5px;border-radius:50%;background:' + PR_BLUE + ';flex:none"></span>'
    : '';
}

function prSettingsPanel(settings, card) {
  if (settings.unreadable) {
    return '<div data-ghost-pr-settings="' + prEsc(t('prSettings')) + '" style="padding:10px 10px 12px;border-top:1px solid var(--border-default)">' +
      '<div style="padding:4px 8px;font-size:12px;line-height:16px;font-weight:600;color:var(--text-tertiary)">' + prEsc(t('prSettings')) + '</div>' +
      '<div role="status" style="padding:8px;color:var(--text-secondary)">' + prEsc(t('prSettingsUnknown')) + '</div>' +
      prPillButton('prui:settingsRefresh', t('prRefreshSettings')) + '</div>';
  }
  var isAsk = !card || card.stage === 'ask';
  var isPublished = !isAsk;
  var hasRepo = Boolean(card && card.repo);
  var scope = prCardActiveScope(card);
  if (scope === 'repo' && !hasRepo) scope = 'pr';
  var prCount = countScopeOverrides(card, settings, 'pr');
  var repoCount = hasRepo ? countScopeOverrides(card, settings, 'repo') : 0;
  var activeOverrides = scope === 'pr' ? prCount : scope === 'repo' ? repoCount : 0;

  var prTabLabel = isAsk ? t('prScopePublish') : t('prScopePr');
  var tabs = prSegment('prset:scope:pr', prTabLabel, scope === 'pr', prEsc(prTabLabel) + prScopeTabDot(prCount)) +
    (hasRepo ? prSegment('prset:scope:repo', t('prScopeRepo'), scope === 'repo', prEsc(t('prScopeRepo')) + prScopeTabDot(repoCount)) : '') +
    prSegment('prset:scope:global', t('prScopeGlobal'), scope === 'global', prEsc(t('prScopeGlobal')));

  var contextHint = scope === 'global'
    ? t('prScopeHintGlobal')
    : scope === 'repo'
      ? t('prScopeHintRepo', { repo: card.repo })
      : isAsk
        ? t('prScopeHintPublish', { repo: card && card.repo ? card.repo : '' })
        : t('prScopeHintPr', { number: card && card.pr ? card.pr.number : '', repo: card && card.repo ? card.repo : '' });

  var resetAllBtn = activeOverrides > 0
    ? prButton('prset:resetAll', t('prResetAll', { count: activeOverrides }),
      'display:inline-flex;align-items:center;flex:none;height:24px;padding:0 8px;border-radius:9999px;font-size:12px;font-weight:500;' +
      'color:var(--text-secondary);--hover:' + PR_HOVER, prEsc(t('prResetAll', { count: activeOverrides })))
    : '';

  var scopeHeader =
    '<div style="padding:2px 4px 10px;border-bottom:1px solid var(--border-default)">' +
      '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px">' +
        '<span style="font-size:12px;line-height:16px;font-weight:500;color:var(--text-tertiary)">' + prEsc(t('prScopeLabel')) + '</span>' +
        '<div style="display:inline-flex;flex:none;gap:2px;padding:2px;border-radius:9999px;background:var(--surface-chip)">' + tabs + '</div>' +
      '</div>' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px">' +
        '<div style="min-width:0;font-size:12px;line-height:16px;color:var(--text-secondary)">' + prEsc(contextHint) + '</div>' +
        resetAllBtn +
      '</div>' +
    '</div>';

  var rows = '';
  var rowOpts = { isAsk: isAsk };

  // 1) 可合并时（合并 / 通知 / 静默）
  var showReadyAction = hasCardScheduler();
  if (showReadyAction) {
    var raResolved = resolvePrSetting(card, settings, scope, 'readyAction');
    var raAllDisabled = false;
    var raMergeDisabled = false;
    var raHint = '';
    if (scope === 'pr' && isPublished) {
      if (card.stage === 'merged' || card.stage === 'closed') {
        raAllDisabled = true;
        raMergeDisabled = true;
      } else if (card.stage === 'unverified') {
        if (raResolved.value !== 'merge') {
          raMergeDisabled = true;
          raHint = t('prAutoMergeIneligibleHint');
        }
      } else if (card.pr && card.pr.draft) {
        if (raResolved.value !== 'merge') {
          raMergeDisabled = true;
          raHint = t('prAutoMergeDraftHint');
        }
      } else if (card.pr && card.pr.mergeQueued && raResolved.value !== 'merge') {
        raMergeDisabled = true;
        raHint = t('prMergeQueued');
      } else if (card.pr && raResolved.value !== 'merge' && (card.mergeUncertain || !(card.pr.mergeEligible === true || !!card.pr.merge))) {
        raMergeDisabled = true;
        raHint = t('prAutoMergeIneligibleHint');
      }
    }
    rows += prScopedReadyActionRow(scope, raResolved,
      Object.assign({}, rowOpts, { allDisabled: raAllDisabled, mergeDisabled: raMergeDisabled, hint: raHint }));
    if (scope === 'global' && card && card.confirmGlobalAutoMerge === true && raResolved.value !== 'merge') {
      rows += '<div style="margin:4px 6px 8px;padding:10px 12px;border:1px solid var(--border-default);border-radius:10px;background:var(--surface-chip)">' +
        '<div style="font-size:12px;line-height:18px;color:var(--text-primary)">' + prEsc(t('prAutoMergeGlobalConfirmText')) + '</div>' +
        '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px">' +
          prButton('prset:autoMergeCancel', t('prAutoMergeGlobalCancelBtn'),
            'display:inline-flex;align-items:center;height:28px;padding:0 12px;border-radius:9999px;font-size:12px;font-weight:500;' +
            'border:1px solid var(--border-default);--bg:var(--surface-elevated);--hover:' + PR_HOVER, prEsc(t('prAutoMergeGlobalCancelBtn'))) +
          prButton('prset:autoMergeConfirm', t('prAutoMergeGlobalConfirmBtn'),
            'display:inline-flex;align-items:center;height:28px;padding:0 12px;border-radius:9999px;font-size:12px;font-weight:500;' + PR_CTA_STYLE,
            prEsc(t('prAutoMergeGlobalConfirmBtn')), ' data-ghost-primary') +
        '</div></div>';
    }
  }

  // 2) 所有生效范围（本 PR / 本次发布 / 本仓库 / 所有任务）展示完整选项，支持在当前 PR 直接覆盖任意一项。
  var followResolved = resolvePrSetting(card, settings, scope, 'autoFollow');
  rows += prScopedToggleRow('prset:follow', 'autoFollow', t('prAutoFollow'), t('prAutoFollowHint'), scope, followResolved, rowOpts);
  rows += '<div style="margin:2px 0 4px 12px;padding-left:10px;border-left:2px solid var(--border-default)">' +
    prScopedFollowModeRow(scope, resolvePrSetting(card, settings, scope, 'independentFollow'), rowOpts) +
    prScopedModelRow(scope, resolvePrSetting(card, settings, scope, 'followModel'), rowOpts) +
  '</div>';
  rows += prScopedToggleRow('prset:rename', 'autoRename', t('prAutoRename'), t('prAutoRenameHint'),
    scope, resolvePrSetting(card, settings, scope, 'autoRename'), rowOpts);
  rows += prScopedToggleRow('prset:archive', 'autoArchive', t('prAutoArchive'), t('prAutoArchiveHint'),
    scope, resolvePrSetting(card, settings, scope, 'autoArchive'), rowOpts);
  rows += prSettingRow('prset:ciRetry:' + (settings.ciRetryRepush ? 'off' : 'on'), t('prCiRetry'), t('prCiRetryHint'), settings.ciRetryRepush, t('prCiRetryScope'));

  var manualInfo = showManualScheduleInfo(card)
    ? '<div style="margin-top:8px;padding:8px 6px 2px;border-top:1px solid var(--border-default)">' +
        '<div style="font-size:12px;line-height:16px;font-weight:600;color:var(--text-tertiary)">' + prEsc(t('prManualStopEntry')) + '</div>' +
        '<div style="margin-top:4px;font-size:12px;line-height:1.5;color:var(--text-secondary);user-select:text;overflow-wrap:anywhere">' +
        prEsc(manualStopPanelText(card)) + '</div></div>'
    : '';

  return '<div data-ghost-pr-settings="' + prEsc(t('prSettings')) + '" style="padding:10px 10px 12px;border-top:1px solid var(--border-default)">' +
    scopeHeader +
    '<div style="padding-top:6px">' + rows + '</div>' +
    manualInfo +
    '</div>';
}

function prGearButton(open, keepSettingsLabel) {
  return prButton('prui:settings', open && !keepSettingsLabel ? t('prHideSettings') : t('prSettings'),
    'display:grid;flex:none;align-self:flex-start;place-items:center;width:32px;height:32px;border-radius:9999px;' +
    'color:' + (open ? 'var(--text-primary);--bg:' + PR_HOVER : 'var(--text-tertiary)') + ';--hover:' + PR_HOVER,
    prGearGlyph());
}

/** 两张叠放的圆角方块,与 App 的复制图标同形;新版宿主按 data-ghost-icon="copy" 换成 App 图标。 */
function prCopyGlyph() {
  return '<span data-ghost-icon="copy" style="position:relative;display:block;width:14px;height:14px">' +
    prSpan('left:5px;top:5px;width:8px;height:8px;border:1.4px solid currentColor;border-radius:2px') +
    prSpan('left:1px;top:1px;width:8px;height:8px;border-top:1.4px solid currentColor;border-left:1.4px solid currentColor;border-top-left-radius:2px') +
    '</span>';
}

/**
 * 复制 PR 链接按钮(data-ghost-copy-link),与标题栏 PR 浮窗里的复制按钮对应:点击由 Cindy 写剪贴板,
 * 插件收不到这次点击。写成 display:none,新版 Cindy 认得才露出来;旧版和手机一直藏着。
 */
function prCopyButton(pr) {
  if (!pr || !/^https:\/\/github\.com\//.test(pr.url || '')) return '';
  return '<button data-ghost-copy-link="' + prEsc(pr.url) + '" aria-label="' + prEsc(t('prCopyLink')) + '"' +
    ' style="display:none;flex:none;align-items:center;justify-content:center;width:24px;height:24px;border-radius:4px;' +
    'color:var(--text-tertiary);--hover:' + PR_HOVER + '">' + prCopyGlyph() + '</button>';
}

function prStatsParts(card) {
  var parts = [];
  // 改动还没提交时只报文件数,不显示「0 个提交」。
  if (card.commits) parts.push(prEsc(card.commits === 1 ? t('prCommitOne') : t('prCommitMany', { count: card.commits })));
  var files = card.filesTotal != null ? card.filesTotal : card.files ? card.files.length : null;
  if (files != null && files > 0) parts.push(prEsc(files === 1 ? t('prFileOne') : t('prFileMany', { count: files })));
  return parts;
}

function prReferenceRetry(settings) {
  if (settings.unreadable) return {
    html: '<div role="status" style="padding:8px;color:var(--text-secondary)">' + prEsc(t('prSettingsUnknown')) + '</div>' +
      prPillButton('prui:settingsRefresh', t('prRefreshSettings')),
    height: 120,
  };
  return settings.ciRetryRepush ? {
    html: prSettingRow('prset:ciRetry:off', t('prCiRetry'), t('prCiRetryHint'), true, t('prCiRetryScope')),
    height: 100,
  } : { html: '', height: 0 };
}

function prOpenTaskButton(sessionId, action) {
  // Newer hosts navigate natively to both local and cross-device task links;
  // older hosts strip the device-qualified attribute and fall back to pr:open-task.
  var nativeLink = sessionId ? ' data-ghost-session-link="' + prEsc(prTaskUrl(sessionId)) + '"' : '';
  return '<button data-ghost-action="' + (action || 'pr:open-task') + '"' + nativeLink +
    ' style="display:inline-flex;align-items:center;padding:5px 10px;border:1px solid var(--border-default);' +
    'border-radius:9999px;background:transparent;color:var(--text-primary);font:inherit;font-size:12px;white-space:nowrap;cursor:pointer">' +
    prEsc(t('prOpenTask')) + ' ↗</button>';
}

function renderPrReference(card, owner, settings) {
  owner = owner || card;
  var pr = card.pr;
  var title = pr ? '#' + pr.number + ' ' + (pr.title || card.repo) : t('prAskTitle');
  var tile = !pr ? prTile('branch') : card.stage === 'merged' ? prTile('merged', 'merged') :
    card.stage === 'closed' ? prTile('closed', 'muted') : card.stage === 'unverified' ? prTile('pr', 'muted') : pr.draft ? prTile('draft', 'muted') : prTile('pr', 'open');
  var status = !pr ? prContextLine(card) :
    '<div data-ghost-pr-status="' + prEsc(card.repo + '#' + pr.number) + '">' +
    (card.stage === 'merged' ? prEsc(t('prStateMerged')) : card.stage === 'closed' ? prEsc(t('prStateClosed')) : card.stage === 'unverified' ? prEsc(t('prStateUnverified')) : prStatusStrip(pr)) + '</div>';
  if (card.note) status += '<div style="margin-top:4px;color:var(--text-secondary)">' + prEsc(card.note) + '</div>';
  var taskLink = prOpenTaskButton(prFollowOwnerSessionId(owner));
  return '<style>' + PR_BASE_CSS + '</style><div data-ghost-width="full" style="overflow:hidden;border:1px solid var(--border-default);border-radius:12px;' +
    'background:var(--surface-elevated);color:var(--text-primary);font-family:Inter,system-ui,sans-serif;font-size:14px;line-height:1.5">' +
    prHeader(tile, prEsc(title), [prEsc(card.repo), prEsc(owner.scheduleStatus === 'unverified' ? t('prFollowUnverified') : owner.pending === 'follow' || owner.pending === 'resume' ? t('prOtherStarting') : owner.pending === 'stop' || owner.pending === 'pause' ? t('prOtherStopping') : owner.remote && owner.deviceName ? t('prReadOnlyRemote', { device: owner.deviceName }) : t('prReadOnly'))], pr) +
    prStatusArea(status) + prFooter('', taskLink, '', '') + prReferenceRetry(settings).html + '</div>';
}

function prHasSettings(card) {
  return card.stage === 'ask' || card.stage === 'open' || card.stage === 'unverified' || card.stage === 'merged' || card.stage === 'closed';
}


function prMayMerge(card) {
  return card.stage === 'open' && card.pr && !card.pr.draft && card.pr.merge && !card.pending && !card.mergeUncertain;
}

function prMayMergeWhenClean(card) {
  return card.stage === 'open' && card.pr && !card.pr.draft && card.pr.mergeEligible === true && !card.pending && !card.mergeUncertain;
}

function samePrMerge(left, right) {
  return !!left && !!right && JSON.stringify(left) === JSON.stringify(right);
}

function updatePrMergeStatus(card, status) {
  if (status.pr) card.pr = status.pr;
  else if (card.pr) {
    card.pr.merge = null;
    card.pr.mergeEligible = false;
    delete card.pr.mergeActorLogin;
  }
  if (card.mergeConfirmation && !samePrMerge(card.mergeConfirmation.target, card.pr.merge)) card.mergeConfirmation = null;
  if (status.pr && (status.pr.state !== 'open' || status.pr.mergeQueued === true)) card.mergeUncertain = false;
}

async function readPrMergeStatus(card) {
  var latest = await fetchPrStatus(card.repo, card.pr.number, null, { freshMergePolicy: true }).catch(function () { return {}; });
  var latestGen = typeof latest.authGen === 'number' ? latest.authGen : null;
  if (latest.authStale || (latestGen !== null && authCacheGen !== latestGen)) {
    updatePrMergeStatus(card, {});
    return { ok: false, authStale: true, authGen: authCacheGen };
  }
  updatePrMergeStatus(card, latest);
  if (latest.pr) card.stage = latest.pr.state;
  return {
    ok: Boolean(latest.pr),
    authStale: false,
    authGen: latestGen !== null ? latestGen : authCacheGen,
  };
}

/** 写入全局/仓库级自动合并授权前实时复核当前 GitHub 账号，绝不复用缓存中的旧 mergeActorLogin。 */
async function resolveFreshMergeActor(card) {
  if (card && card.pr && card.repo && card.pr.number && card.stage === 'open' && !card.pr.draft) {
    var st = await readPrMergeStatus(card);
    if (st.authStale || authCacheGen !== st.authGen) return null;
    if (card.pr && card.pr.mergeActorLogin) {
      return { actor: card.pr.mergeActorLogin, authGen: st.authGen };
    }
    var fallback = await fetchViewerLoginWithGen().catch(function () { return null; });
    if (!fallback || authCacheGen !== fallback.authGen || (st.ok && authCacheGen !== st.authGen)) return null;
    return { actor: fallback.login, authGen: fallback.authGen };
  }
  var viewer = await fetchViewerLoginWithGen().catch(function () { return null; });
  if (!viewer || authCacheGen !== viewer.authGen) return null;
  return { actor: viewer.login, authGen: viewer.authGen };
}

async function settleTerminalCardSchedule(card) {
  if (!card || (card.stage !== 'merged' && card.stage !== 'closed')) return;
  var hasCardAm = Boolean(card.autoMerge || (card.overrides && card.overrides.autoMerge));
  if (hasCardAm && hasCardScheduler()) {
    try {
      var clearMergedAuto = await syncCardAutoMergePolicy({ op: 'clear-pr', repo: card.repo, number: card.pr.number });
      if (clearMergedAuto && clearMergedAuto.ok) {
        delete card.autoMerge;
        if (card.overrides) {
          delete card.overrides.autoMerge;
          cleanPrCardOverrides(card);
        }
      }
    } catch (_) {}
  }
  if (!hasCardScheduler() || !card.scheduleId || card.pending || card.scheduleAction || boundHookUnverified(card)) return;
  var errorSource = 'read';
  try {
    var env = await cardFollowSkillEnv();
    var owned = await prSchedule('schedule_get', { id: card.scheduleId });
    if (!owned) {
      card.scheduleId = null;
      clearCardScheduleTarget(card, true);
      delete card.manualStop;
      delete card.manualStopOpen;
      delete card.scheduleDefaults;
      card.scheduleStatus = null;
      card.following = false;
      card.followNotice = null;
      card.legacyHookRepair = null;
      clearCardScheduleError(card);
      clearLegacyScheduleNotice(card);
      return;
    }
    if (!ownedFollowSchedule(owned, card) || owned.id !== card.scheduleId) {
      card.following = false;
      card.legacyHookRepair = null;
      card.scheduleStatus = 'unverified';
      setCardScheduleError(card, ownershipErrorText([owned], card), 'verify');
      card.note = card.scheduleError;
      return;
    }
    if (!exactFollowHook(owned, card, env)) {
      if (isCustomPrHook(owned, card)) {
        setCustomPrHook(card, owned);
        card.note = card.scheduleError;
        return;
      }
      card.following = false;
      card.legacyHookRepair = null;
      card.scheduleStatus = 'unverified';
      setCardScheduleError(card, t('prScheduleHookUnknown'), 'verify');
      card.note = card.scheduleError;
      return;
    }
    errorSource = 'stop';
    await prSchedule('schedule_delete', { id: owned.id });
    if (!(await prSchedule('schedule_get', { id: owned.id }))) {
      card.scheduleId = null;
      clearCardScheduleTarget(card, true);
      delete card.manualStop;
      delete card.manualStopOpen;
      delete card.scheduleDefaults;
      card.scheduleStatus = null;
      card.following = false;
      card.followNotice = null;
      card.legacyHookRepair = null;
      clearCardScheduleError(card);
      clearLegacyScheduleNotice(card);
    } else {
      card.following = false;
      card.legacyHookRepair = null;
      card.scheduleStatus = 'unverified';
      setCardScheduleError(card, 'schedule_delete', 'stop');
      card.note = card.scheduleError;
    }
  } catch (err) {
    if (card.scheduleId) {
      card.following = false;
      card.legacyHookRepair = null;
      card.scheduleStatus = 'unverified';
      setCardScheduleError(card, String(err && err.message || err).slice(0, 160), errorSource);
      card.note = card.scheduleError;
    }
  }
}

async function prMergeAction(card, settings, msg, action) {
  if (!msg.userActionToken || !card.pr || card.stage !== 'open') return;
  var confirmation = card.mergeConfirmation;
  var attempted = false;
  if (action === 'pr:merge' && !confirmation && (prMayMerge(card) || prMayMergeWhenClean(card))) {
    var mergeBeforeAuthGen = authCacheGen;
    var mergeCheck = await readPrMergeStatus(card);
    if (!mergeCheck.authStale && authCacheGen === mergeBeforeAuthGen && authCacheGen === mergeCheck.authGen && prMayMerge(card)) {
      card.mergeRevision = (card.mergeRevision || 0) + 1;
      card.mergeConfirmation = { revision: card.mergeRevision, target: card.pr.merge };
      card.note = null;
    } else if (card.stage === 'open') {
      card.note = t('prMergeChanged');
    }
  } else if (confirmation && action === 'pr:merge-cancel:' + confirmation.revision) {
    card.mergeConfirmation = null;
  } else if (confirmation && prMayMerge(card) && action === 'pr:merge-confirm:' + confirmation.revision) {
    card.mergeConfirmation = null;
    var confirmBeforeAuthGen = authCacheGen;
    var confirmCheck = await readPrMergeStatus(card);
    if (confirmCheck.authStale || authCacheGen !== confirmBeforeAuthGen || authCacheGen !== confirmCheck.authGen || !prMayMerge(card) || !samePrMerge(confirmation.target, card.pr.merge)) {
      if (card.stage === 'open') card.note = t('prMergeChanged');
    } else {
      card.mergeUncertain = true;
      if (!await savePrCard(card)) {
        card.mergeUncertain = false;
        card.note = t('prSaveFailed');
      } else if (authCacheGen !== confirmBeforeAuthGen) {
        card.mergeUncertain = false;
        card.pr.merge = null;
        card.pr.mergeEligible = false;
        delete card.pr.mergeActorLogin;
        card.note = t('prMergeChanged');
      } else {
        attempted = true;
        if (confirmation.target.method === 'merge_queue') {
          var enqueueResult = await gql(PR_ENQUEUE_MUTATION, {
            pullRequestId: confirmation.target.prId,
            expectedHeadOid: confirmation.target.sha,
          }).catch(function () { return {}; });
          var entry = enqueueResult.data && enqueueResult.data.enqueuePullRequest && enqueueResult.data.enqueuePullRequest.mergeQueueEntry;
          if (!enqueueResult.err && entry && entry.id) {
            card.pr.mergeQueued = true;
            card.pr.merge = null;
            card.pr.mergeEligible = false;
            card.mergeUncertain = false;
            card.note = null;
          } else if (enqueueResult.rejected === true || /^(400|401|403|404|405|409|422|429)$/.test(enqueueResult.status)) {
            invalidateRepoMergeCaches(card.repo);
            card.mergeUncertain = false;
            card.pr.merge = null;
            card.pr.mergeEligible = false;
            card.note = t('prMergeRejected');
          } else {
            await readPrMergeStatus(card);
            if (card.stage === 'merged' || card.stage === 'closed') await settleTerminalCardSchedule(card);
          }
        } else {
          var result = await OPS.merge_pull_request.run({
              owner: card.repo.split('/')[0], repo: card.repo.split('/')[1], pr_number: card.pr.number,
              sha: confirmation.target.sha, merge_method: confirmation.target.method,
            }).catch(function () { return {}; });
          if (result.data && result.data.merged === true) {
            card.stage = card.pr.state = 'merged';
            card.pr.merge = null;
            card.pr.mergeEligible = false;
            card.mergeUncertain = false;
            card.note = null;
            await settleTerminalCardSchedule(card);
          } else if ((result.data && result.data.merged === false) || /^(400|401|403|404|405|409|422|429)$/.test(result.status)) {
            invalidateRepoMergeCaches(card.repo);
            card.mergeUncertain = false;
            card.pr.merge = null;
            card.pr.mergeEligible = false;
            card.note = t('prMergeRejected');
          } else {
            await readPrMergeStatus(card);
            if (card.stage === 'merged' || card.stage === 'closed') await settleTerminalCardSchedule(card);
          }
        }
      }
    }
  } else if (action === 'pr:merge-recheck' && card.mergeUncertain) {
    await readPrMergeStatus(card);
    if (card.stage === 'merged' || card.stage === 'closed') await settleTerminalCardSchedule(card);
  } else {
    return;
  }
  if (await savePrCardRetry(card) || attempted) await sendPrCard(card, settings, null);
}

function renderPrCard(card, settings) {
  var tile, title, meta, left, footLeft = '', actions = '', persistentActions = '', linked = false;
  var gear = prHasSettings(card);
  if (card.stage === 'ask') {
    tile = prTile('branch');
    title = prEsc(t('prAskTitle'));
    meta = [prEsc(card.repo)];
    left = prContextLine(card);
    // 看改动交给宿主的审查面板(真实 diff、可撤销),卡片只管发不发。
    actions = prPillButton('pr:draft', t('prPublishDraft')) + prCtaButton('pr:publish', t('prPublish'));
  } else if (card.stage === 'publishing') {
    tile = prTile('spinner');
    title = prEsc(card.publishingDraft ? t('prPublishingDraftTitle') : t('prPublishingTitle'));
    meta = [prEsc(card.queued ? t('prQueuedMeta') : t('prPublishingMeta'))];
    left = prContextLine(card);
  } else {
    var pr = card.pr;
    title = '<span style="margin-right:2px;color:var(--text-secondary);font-weight:500">#' + pr.number + '</span> ' + prEsc(pr.title || card.repo);
    // 标题即 PR 链接:宿主确认后用系统浏览器打开(需 card.externalLinks)。
    if (/^https:\/\/github\.com\//.test(pr.url)) {
      title = '<a href="' + prEsc(pr.url) + '">' + title + '</a>';
      linked = true;
    }
    if (card.stage === 'open') {
      tile = pr.draft ? prTile('draft', 'muted') : prTile('pr', 'open');
      var followingLive = card.following && !boundFollowUnverified(card);
      // 跟进中由下层的「● 跟进中」表达,标题行不再重复。
      meta = followingLive
        ? [prEsc(card.repo)]
        : [prEsc(card.repo), '<span' + prOpenOnly(card) + '>' + prEsc(pr.draft ? t('prStateDraft') : t('prStateOpen')) + '</span>'];
      // 跟进中的检查状态交给宿主按标题栏同一份数据实时填写;这里画的是兜底快照
      // (旧版宿主、手机,或宿主还没查到这条 PR 时显示)。
      left = followingLive
        ? '<div data-ghost-pr-status="' + prEsc(card.repo + '#' + pr.number) + '">' + prStatusStrip(pr) + '</div>'
        : prContextLine(card) + (pr.mergeQueued ? '<div style="margin-top:4px">' + prStatusItem('wait', t('prMergeQueued')) + '</div>' : '');
      // 跟进状态在底栏左边，按钮在右边；草稿不提供自动跟进(还在改,Agent 后台推提交会撞车),主操作是转为正式。
      var pendingLabel = card.pending === 'follow' ? t('prFollowStarting') : card.pending === 'resume' ? t('prFollowResuming') :
        card.pending === 'pause' ? t('prFollowPausing') : card.pending === 'stop' ? t('prStopping') : card.pending === 'ready' ? t('prMarkingReady') : '';
      // 没有合并按钮时「自动跟进到合并」就是这张卡的主按钮。
      var mergeOffered = card.mergeUncertain || prMayMerge(card) || prMayMergeWhenClean(card);
      if (hasCustomPrHook(card)) {
        // The neutral explanation below is the only follow-up status.
      } else if (pendingLabel) {
        footLeft = prChip(pendingLabel, true);
      } else if (unverifiedLegacyFollow(card)) {
        footLeft = prChip(t('prFollowUnverified'), 'wait');
      } else if (followingLive) {
        footLeft = card.legacyHookRepair ? prChip(t('prFollowNeedsRepair'), 'warn') : prFollowingPill();
        actions = (canPausePrFollow(card) || canHandoffPrPause(card))
          ? prPillButton('pr:stop', t('prPauseFollow'))
          : '';
      } else if (card.scheduleId) {
        footLeft = prChip(card.scheduleStatus === 'paused' ? t('prFollowPaused') : boundFollowUnverified(card) ? t('prFollowUnverified') : t('prFollowEnded'),
          card.scheduleStatus === 'paused' || boundFollowUnverified(card) ? 'wait' : undefined);
        actions = (canPausePrFollow(card)
          ? prPillButton('pr:stop', t('prPauseFollow'))
          : canDeleteBoundPrSchedule(card) ? prPillButton('pr:stop', t('prStop')) : '') +
          (canResumePrFollow(card)
            ? prPillButton('pr:resume', t('prResumeFollow'), !mergeOffered)
            : (pr.draft && card.scheduleStatus === 'paused' && !boundFollowUnverified(card) && !card.readyUncertain
              ? prCtaButton('pr:ready', t('prMarkReady'))
              : ''));
      } else if (pr.draft) {
        actions = card.readyUncertain ? '' : prCtaButton('pr:ready', t('prMarkReady'));
      } else {
        actions = prPillButton('pr:follow', t('prFollow'), !mergeOffered);
      }
      if (card.mergeUncertain) {
        left += '<div>' + prEsc(t('prMergeUnknown')) + '</div>';
        actions += prPillButton('pr:merge-recheck', t('prMergeRecheck'));
      } else if (prMayMerge(card)) {
        var confirmation = card.mergeConfirmation;
        if (confirmation) {
          var target = confirmation.target;
          left += '<div style="overflow-wrap:anywhere">' + prEsc(t('prMergePrompt', { base: target.base, sha: target.sha.slice(0, 12) })) +
            ' · ' + prEsc(target.method === 'merge_queue' ? t('prMergeMethod_merge_queue') :
              target.method === 'squash' ? t('prMergeMethod_squash') :
                target.method === 'rebase' ? t('prMergeMethod_rebase') : t('prMergeMethod_merge')) + '</div>';
          actions = prPillButton('pr:merge-cancel:' + confirmation.revision, t('prMergeCancel')) +
            prCtaButton('pr:merge-confirm:' + confirmation.revision, t('prMergeConfirm'));
        } else {
          left += prAutoMergeNotice(card, settings);
          actions += prMergeButton(card, true);
        }
      } else if (prMayMergeWhenClean(card)) {
        left += prAutoMergeNotice(card, settings);
        actions += prMergeButton(card, false);
      }
      if (!card.mergeConfirmation) {
        if (!hasCustomPrHook(card) && !card.pending && !unverifiedLegacyFollow(card) && boundHookUnverified(card)) {
          persistentActions = prQuietButton('pr:manual-stop', t('prManualStopEntry'));
        }
        if (card.scheduleTargetSessionId) {
          persistentActions = prOpenTaskButton(card.scheduleTargetSessionId) + persistentActions;
        }
      }
      if (!card.mergeConfirmation && !card.pending && !card.mergeUncertain && (pr.degraded || card.statusError)) {
        actions += prQuietButton('pr:refresh', t('prRefresh'));
      }
    } else if (card.stage === 'unverified') {
      tile = pr.draft === true ? prTile('draft', 'muted') : prTile('pr', 'muted');
      meta = [prEsc(card.repo), prEsc(t('prStateUnverified'))];
      left = prContextLine(card) +
        '<div data-ghost-pr-status="' + prEsc(card.repo + '#' + pr.number) + '"></div>';
      actions = prPillButton('pr:refresh', t('prRefresh'));
    } else {
      tile = card.stage === 'merged' ? prTile('merged', 'merged') : prTile('closed', 'muted');
      meta = [prEsc(card.repo), prEsc(card.stage === 'merged' ? t('prStateMerged') : t('prStateClosed'))];
      if (card.followedEver && !hasCustomPrHook(card)) {
        if (card.scheduleId && card.following && !boundFollowUnverified(card)) {
          meta.push(prEsc(t('prStateFollowing')));
        } else if ((card.scheduleId && card.scheduleStatus !== 'paused' && card.scheduleStatus !== 'expired') ||
            unverifiedLegacyFollow(card) || card.scheduleError) {
          meta.push(prEsc(t('prFollowUnverified')));
        }
      }
      left = prContextLine(card);
      if (card.pending === 'pause') {
        persistentActions = prChip(t('prFollowPausing'), true);
      } else if (card.pending === 'stop') {
        persistentActions = prChip(t('prStopping'), true);
      } else if (canDeleteBoundPrSchedule(card)) {
        persistentActions = prPillButton('pr:stop', t('prStop'));
      } else if (!hasCustomPrHook(card) && card.scheduleId && !card.pending && boundHookUnverified(card)) {
        persistentActions = prQuietButton('pr:manual-stop', t('prManualStopEntry'));
      }
      if (card.scheduleTargetSessionId) {
        persistentActions = prOpenTaskButton(card.scheduleTargetSessionId) + persistentActions;
      }
    }
  }
  if (card.followRule && card.stage === 'open' && !hasCustomPrHook(card)) {
    var ruleLabel = card.followRule === 'author_replies' ? t('prWakeRule_author_replies') :
      card.followRule === 'final' ? t('prWakeRule_final') :
        card.followRule === 'custom' ? t('prWakeRule_custom') : t('prWakeRule_default');
    left += '<div style="margin-top:4px;color:var(--text-secondary)">' +
      prEsc(t('prWakeRule', { rule: ruleLabel })) + '</div>';
    if (card.followRuleIssue && card.scheduleId && !boundFollowUnverified(card)) {
      left += '<div style="margin-top:4px;color:var(--error-fg,#d93025)">' + prEsc(
        card.followRuleIssue === 'author-is-viewer' ? t('prWakeRuleSelf') :
          card.followRuleIssue === 'author-unverified' ? t('prWakeRuleIdentity') :
            card.followRuleIssue === 'snapshot-truncated' ? t('prWakeRuleTruncated') : t('prWakeRuleFailed')) + '</div>';
    }
  }
  if (card.followNotice && card.stage === 'open' && card.following && !boundFollowUnverified(card) && !card.note) {
    left += '<div style="margin-top:4px;color:var(--text-secondary)">' + prEsc(card.followNotice) + '</div>';
  }
  if (hasCustomPrHook(card)) {
    left += '<div style="margin-top:4px;color:var(--text-secondary)">' + prEsc(t('prScheduleCustomGuidance', { id: card.scheduleCustomId })) + '</div>';
  }
  if (card.note && (!hasCustomPrHook(card) || card.note !== card.scheduleError)) {
    left += '<div style="margin-top:4px;color:var(--error-fg,#d93025)">' + prEsc(card.note) + '</div>';
  }
  var openOnly = card.stage === 'open' ? prOpenOnly(card) : '';
  var body = prHeader(tile, title, meta, card.pr, gear ? prGearButton(card.settingsOpen, showManualScheduleInfo(card)) : '', linked) +
    prStatusArea(left) + prFooter(footLeft, actions, openOnly, prArchiveButton(card, settings), persistentActions);
  // Host copy-link accepts only HTTP(S) URLs. Keep the repair guidance and
  // command together in one panel so ordinary card clicks (e.g. settings) never
  // wipe the explanation while leaving an orphaned command box.
  if (card.stage === 'open' && card.legacyHookRepair) {
    body += '<div' + openOnly + ' style="padding:10px 16px;border-top:1px solid var(--border-default);font-size:12px;line-height:1.5;user-select:text">' +
      '<div style="color:var(--error-fg,#d93025)">' + prEsc(t('prLegacyHookRepair')) + '</div>' +
      '<div style="margin-top:4px;overflow-wrap:anywhere">' + prEsc(t('prRepairSchedule', { id: card.legacyHookRepair.schedule_id })) + '</div>' +
      '<pre style="margin:4px 0 0;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text">' +
      prEsc(card.legacyHookRepair.command) + '</pre></div>';
  }
  var manualPanelText = manualStopPanelText(card);
  var showManualStopPanel = showManualScheduleInfo(card) && !hasCustomPrHook(card) && card.manualStopOpen === true &&
    !(gear && card.settingsOpen) && card.note !== manualPanelText;
  if (showManualStopPanel) {
    body += '<div style="padding:10px 16px;border-top:1px solid var(--border-default);font-size:12px;line-height:1.5;color:var(--text-secondary);user-select:text;overflow-wrap:anywhere">' +
      prEsc(manualPanelText) + '</div>';
  }
  // Settings remain available after merge/close, including when the host updates an open snapshot.
  if (gear && card.settingsOpen) body += prSettingsPanel(settings, card);
  // 排到本轮末尾、铺满消息列:宿主把卡放在「已更改 N 个文件」卡之后,与它同宽。
  return PR_CSS +
    '<div data-ghost-placement="turn-end" data-ghost-width="full" style="display:flex;flex-direction:column;justify-content:space-between;' +
    'overflow:hidden;border:1px solid var(--border-default);border-radius:12px;background:var(--surface-elevated);' +
    'color:var(--text-primary);font-family:Inter,system-ui,-apple-system,Segoe UI,sans-serif;font-size:14px;line-height:1.5">' +
    body + '</div>';
}

/** 声明高度宁低勿高:宿主按实际内容量高只会往上调,声明偏高会在卡片下方留白。 */
function prCardHeight(card, settings, reference) {
  // 头部 54 + 底栏 58;已合并 / 关闭的卡可能没有底栏(只剩头部和底边距)。
  var h = !reference && (card.stage === 'merged' || card.stage === 'closed') ? 68 : 112;
  if (card.note || (!reference && card.followNotice && card.stage === 'open' && card.following && !boundFollowUnverified(card))) h += 22;
  if (reference) h += prReferenceRetry(settings).height;
  if (!reference) {
    if (card.stage === 'open' && card.legacyHookRepair) h += 68;
    var settingsShown = card.settingsOpen && prHasSettings(card);
    var manualPanelText = manualStopPanelText(card);
    if (showManualScheduleInfo(card) && card.manualStopOpen === true && !settingsShown && card.note !== manualPanelText) h += 40;
    if (settingsShown) {
      if (settings && settings.unreadable) {
        h += 120;
      } else {
        var scope = prCardActiveScope(card);
        h += 300 + (scope === 'global' && card.confirmGlobalAutoMerge ? 72 : 0) + (showManualScheduleInfo(card) ? 48 : 0);
      }
    }
  }
  return Math.min(900, h);
}

async function sendPrCard(card, settings, sourceCallId) {
  var active = await findPrCardOwner(card.repo, card.pr && card.pr.number, card.head, card.id, card.sessionId);
  var other = active && prFollowActive(active) && active.sessionId !== card.sessionId ? active : null;
  if (!other) other = rememberedRemoteFollowOwner(card);
  return deliverPrCard(card, settings, sourceCallId, other);
}

async function deliverPrCard(card, settings, sourceCallId, other) {
  var msg = {
    // 正在发、正在开启或停止跟进时报 working:宿主才播卡内转圈(静态版会剥掉动画),
    // Agent 用 pr_card 更新结果时换回 done。
    type: 'card-update', callId: prAnchor(card), v: 2,
    state: !other && (card.stage === 'publishing' || card.pending) ? 'working' : 'done',
    html: other ? renderPrReference(card, other, settings) : renderPrCard(card, settings), height: prCardHeight(card, settings, other),
  };
  // 后续工具调用改的是之前那张卡片:带上当前调用作凭证,宿主才会重开旧卡片。
  if (sourceCallId) msg.sourceCallId = sourceCallId;
  // Resolves true when the host took the update, false when it refused it (so the caller can say so).
  return sendCardUpdate(msg);
}

/** 挪走后留在原处的一行:PR 号和标题,提示最新状态在下方。没有按钮,点击不会落到这里。 */
function renderPrMovedStub(card) {
  var label = card.pr ? '#' + card.pr.number + ' ' + (card.pr.title || card.repo) : card.repo;
  return '<div data-ghost-placement="turn-end" data-ghost-width="full" style="display:flex;align-items:center;gap:6px;' +
    'padding:10px 14px;border:1px solid var(--border-default);border-radius:12px;color:var(--text-secondary);' +
    'font-family:Inter,system-ui,-apple-system,Segoe UI,sans-serif;font-size:13px;line-height:1.5">' +
    '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + prEsc(label) + '</span> ' +
    '<span style="flex:none">· ' + prEsc(t('prMovedBelow')) + '</span></div>';
}

/** 挪卡第一步:新位置记别名并改 anchor(卡片状态保存成功后再用 sendPrMovedStub 收口旧位置)。返回旧位置,别名写不进去时返回 null。 */
async function movePrCard(card, callId) {
  var from = prAnchor(card);
  var aliasPath = prCardPath(callId);
  delete prCardFileCache[aliasPath];
  var alias = await cindy.send({
    type: 'fs-request', root: 'data', op: 'write',
    path: aliasPath, content: JSON.stringify({ id: callId, alias: card.id }),
  });
  // 别名写不进去时不挪:新位置的按钮会找不回卡片。
  if (!alias || !alias.ok) return null;
  card.anchor = callId;
  return from;
}

/** 收口旧位置(凭这次调用重开旧卡片):supersededBy 让认得它的 Cindy 整张藏起旧卡,旧版 Cindy 和手机显示这一行提示。 */
function sendPrMovedStub(card, from, callId) {
  return Promise.resolve(cindy.send({
    type: 'card-update', callId: from, v: 2, state: 'done',
    html: renderPrMovedStub(card), height: 44, sourceCallId: callId, supersededBy: callId,
  })).catch(function () {});
}

/* ── pr_card 工具 ── */

function hasCardScheduler() {
  return !!(cindy.host && typeof cindy.host.call === 'function' && cindy.node && typeof cindy.node.request === 'function');
}

function formatScheduleValidationIssue(verr) {
  if (!verr || typeof verr !== 'object') return '';
  var vpath = Array.isArray(verr.path) && verr.path.length ? verr.path.join('.') + ': ' : '';
  if (verr.code === 'unrecognized_keys' && Array.isArray(verr.keys) && verr.keys.length) {
    var msg = typeof verr.message === 'string' ? verr.message : '';
    var mentionsKey = verr.keys.some(function (k) { return typeof k === 'string' && k && msg.indexOf(k) >= 0; });
    if (!mentionsKey) {
      return vpath + 'Unrecognized key' + (verr.keys.length > 1 ? 's' : '') + ': ' + verr.keys.join(', ');
    }
  }
  return verr.message ? vpath + verr.message : '';
}

async function prSchedule(tool, args) {
  var result = await cindy.host.call('cindy_scheduler', tool, Object.assign({ device: 'local' }, args));
  var block = result && result.content && result.content.find(function (item) { return item.type === 'text'; });
  var body = block && JSON.parse(block.text);
  if (!body || result.isError || body.ok !== true) {
    var code = body && (body.code || body.errorCode);
    var detail = body && (body.message || code);
    if (code && detail && detail.indexOf(code) < 0) detail = code + ': ' + detail;
    var validationErrors = body && body.data && Array.isArray(body.data.validation_errors)
      ? body.data.validation_errors
      : null;
    var verr = validationErrors && validationErrors[0];
    var verrText = formatScheduleValidationIssue(verr);
    if (verrText) {
      detail = (detail ? detail + ': ' : '') + verrText;
    }
    var err = new Error(detail || tool);
    if (code) err.errorCode = code;
    if (validationErrors) err.validationErrors = validationErrors;
    if (body && body.data && body.data.schema && typeof body.data.schema === 'object') {
      err.schema = body.data.schema;
    }
    throw err;
  }
  return body.data;
}

function prFollowUrl(repo, number) {
  return 'https://github.com/' + String(repo).toLowerCase() + '/pull/' + number;
}

function followUrl(card) {
  return prFollowUrl(card.repo, card.pr.number);
}

function mentionsPr(row, url) {
  if (row.prTrigger) return String(row.prTrigger.url).toLowerCase() === url;
  var links = (String(row.prompt || '') + ' ' + String(row.preRunHook && row.preRunHook.command || ''))
    .toLowerCase().match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g) || [];
  return links.indexOf(url) >= 0;
}

// A one-shot automation (such as a temporary CI check) can name the PR but is never its
// follow-up. Rows without the field stay candidates, so an unknown record still blocks.
function isFollowCandidate(row) {
  return !!row && row.recurring !== false;
}

function isFollowScheduleForUrl(row, url) {
  if (!row || !row.recurring || !row.preRunHook) return false;
  var command = String(row.preRunHook.command).replace(/\\/g, '/').toLowerCase();
  return /(?:^|\s)node\s+["']?[^\r\n]+\/scripts\/(?:pr-heartbeat-gate\.mjs["']?|pr-node\.cjs["']?\s+pr-heartbeat-gate\.mjs)\s+/.test(command) &&
    command.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+(?= |$)/)?.[0] === url && mentionsPr(row, url);
}

/** 是否为任意一条 GitHub PR 自动跟进调度（用于检测同一会话已挂其它活跃 PR 跟进）。 */
function isAnyPrFollowSchedule(row) {
  if (!row || row.status !== 'active' || !row.recurring) return false;
  if (row.prTrigger && typeof row.prTrigger.url === 'string' && /\/pull\/\d+/.test(row.prTrigger.url)) return true;
  if (!row.preRunHook || typeof row.preRunHook.command !== 'string') return false;
  var command = String(row.preRunHook.command).replace(/\\/g, '/').toLowerCase();
  return /(?:^|\s)node\s+["']?[^\r\n]+\/scripts\/(?:pr-heartbeat-gate\.mjs["']?|pr-node\.cjs["']?\s+pr-heartbeat-gate\.mjs)\s+https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/.test(command);
}

async function fetchSessionAndPrSchedules(sessionId, currentUrl) {
  var rows = await prSchedule('schedule_list', {});
  if (!Array.isArray(rows)) throw new Error('schedule_list');
  var prRows = [];
  var otherActivePrSchedules = 0;
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!isFollowCandidate(row)) continue;
    if (currentUrl && mentionsPr(row, currentUrl)) {
      prRows.push(row);
      continue;
    }
    if (sessionId && row.targetSessionId === sessionId && isAnyPrFollowSchedule(row)) {
      otherActivePrSchedules++;
    }
  }
  return { prRows: prRows, otherActivePrSchedules: otherActivePrSchedules };
}

function ownedFollowSchedule(row, card) {
  return !!row && row.recurring && row.targetSessionId === prFollowOwnerSessionId(card) &&
    (card.scheduleId === row.id && !row.prTrigger || mentionsPr(row, followUrl(card)));
}

/** Why these schedules were refused: all owned by other tasks, or not enough evidence to tell. */
function ownershipErrorText(rows, card) {
  var ownerId = prFollowOwnerSessionId(card);
  var foreign = rows.filter(function (row) {
    // A dedicated follow-up rebound to the card's own task is not another task's.
    return row && row.id && row.targetSessionId && row.targetSessionId !== ownerId && row.targetSessionId !== card.sessionId;
  });
  return foreign.length && foreign.length === rows.length
    ? t('prFollowOtherTask', { id: foreign[0].id })
    : t('prOwnershipUnknown');
}

function mentionsHandoffPr(row, card) {
  var url = followUrl(card);
  return mentionsPr(row, url) || (row.targetSessionId === prFollowOwnerSessionId(card) &&
    mentionsPr({ prompt: row.prompt, preRunHook: row.preRunHook }, url));
}

async function schedulesForPrRef(repo, number, handoffCard) {
  var url = prFollowUrl(repo, number);
  var rows = await prSchedule('schedule_list', { query: url });
  if (!Array.isArray(rows)) throw new Error('schedule_list');
  return rows.filter(function (row) {
    return isFollowCandidate(row) && (handoffCard ? mentionsHandoffPr(row, handoffCard) : mentionsPr(row, url));
  });
}

async function schedulesForPr(card, confirmHandoff) {
  return schedulesForPrRef(card.repo, card.pr.number, confirmHandoff ? card : null);
}

function otherTaskFollowSchedule(rows, repo, number, sessionId) {
  if (!Array.isArray(rows) || rows.length !== 1) return null;
  var row = rows[0];
  if (!row || !row.id || typeof row.targetSessionId !== 'string' || !row.targetSessionId || row.targetSessionId === sessionId) {
    return null;
  }
  if (row.status !== 'active' && row.status !== 'paused') return null;
  if (!isFollowScheduleForUrl(row, prFollowUrl(repo, number))) return null;
  return row;
}

// Card files and the default schedule reads only cover this computer. A follow-up
// running on the user's other computer is found with one bounded, read-only lookup;
// only a confirmed active schedule counts, so a slow or offline computer never blocks.
var PR_REMOTE_OWNER_WAIT_MS = 5000;
var PR_REMOTE_OWNER_VIEW_AGE_MS = 60 * 1000;
var PR_REMOTE_OWNER_ACTION_AGE_MS = 10 * 1000;
var prRemoteOwnerCache = Object.create(null);

function remoteSessionRef(sessionId) {
  var at = typeof sessionId === 'string' ? sessionId.indexOf('::') : -1;
  return at > 0 && at + 2 < sessionId.length ? { deviceId: sessionId.slice(0, at), sessionId: sessionId.slice(at + 2) } : null;
}

/** Task links for another computer carry its device, the same form as Cindy's own task links. */
function prTaskUrl(sessionId) {
  var ref = remoteSessionRef(sessionId);
  return ref
    ? 'cindy://session/' + encodeURIComponent(ref.sessionId) + '?device=' + encodeURIComponent(ref.deviceId)
    : 'cindy://session/' + encodeURIComponent(sessionId);
}

function remoteFollowOwnerFromRow(row, group, repo, number) {
  var ref = remoteSessionRef(row.targetSessionId);
  if (!ref || ref.deviceId !== group.deviceId) return null;
  return {
    id: null, remote: true, sessionId: row.targetSessionId, deviceId: group.deviceId,
    deviceName: typeof group.deviceName === 'string' ? group.deviceName.slice(0, 80) : '',
    repo: repo, prNumber: number, pr: null, stage: '', head: '', base: '',
    pending: null, scheduleId: row.id, scheduleStatus: null,
  };
}

async function findRemoteFollowOwner(repo, number, maxAgeMs) {
  if (!repo || !number || !hasSchedulerQuery()) return null;
  var url = prFollowUrl(repo, number);
  var cached = prRemoteOwnerCache[url];
  if (cached && Date.now() - cached.at < maxAgeMs) return cached.owner;
  var timer = null;
  var body = null;
  try {
    var result = await Promise.race([
      cindy.host.call('cindy_scheduler', 'schedule_list', { device: 'all', status: 'active', query: url }),
      new Promise(function (resolve) { timer = setTimeout(function () { resolve(null); }, PR_REMOTE_OWNER_WAIT_MS); }),
    ]);
    var block = result && !result.isError && Array.isArray(result.content) &&
      result.content.find(function (item) { return item && item.type === 'text'; });
    body = block ? JSON.parse(block.text) : null;
  } catch (_) {
    body = null;
  } finally {
    if (timer) clearTimeout(timer);
  }
  var owner = null;
  var groups = body && body.ok === true && Array.isArray(body.groups) ? body.groups : [];
  for (var i = 0; i < groups.length && !owner; i++) {
    var group = groups[i];
    if (!group || group.local === true || group.ok !== true || typeof group.deviceId !== 'string' ||
        !group.deviceId || group.deviceId === 'local' || !Array.isArray(group.data)) continue;
    for (var j = 0; j < group.data.length && !owner; j++) {
      var row = group.data[j];
      if (row && row.id && row.status === 'active' && isFollowScheduleForUrl(row, url)) {
        owner = remoteFollowOwnerFromRow(row, group, repo, number);
      }
    }
  }
  prRemoteOwnerCache[url] = { at: Date.now(), owner: owner };
  return owner;
}

/** Keep the confirmed remote follower on this task's card so later renders stay read-only. */
function rememberRemoteFollowOwner(card, owner) {
  var next = owner && owner.remote
    ? { sessionId: owner.sessionId, deviceId: owner.deviceId, deviceName: owner.deviceName || '', scheduleId: owner.scheduleId }
    : null;
  var before = card.remoteFollowOwner ? JSON.stringify(card.remoteFollowOwner) : '';
  if (next) card.remoteFollowOwner = next;
  else delete card.remoteFollowOwner;
  return before !== (next ? JSON.stringify(next) : '');
}

function rememberedRemoteFollowOwner(card) {
  var saved = card && card.remoteFollowOwner;
  if (!saved || prFollowActive(card) || card.scheduleId || card.pending || card.stage !== 'open' ||
      !remoteSessionRef(saved.sessionId)) return null;
  return {
    id: null, remote: true, sessionId: saved.sessionId, deviceId: saved.deviceId, deviceName: saved.deviceName || '',
    repo: card.repo, prNumber: card.pr ? card.pr.number : null, pending: null,
    scheduleId: saved.scheduleId, scheduleStatus: null,
  };
}

async function cardFollowSkillEnv() {
  var response = await cindy.node.request({ method: 'followSkillDir' });
  var raw = response && response.ok && response.result;
  var dir = typeof raw === 'string' ? raw : raw && typeof raw.dir === 'string' ? raw.dir : null;
  var platform = raw && typeof raw === 'object' && typeof raw.platform === 'string' ? raw.platform : null;
  // Double quoting is portable for these paths. Reject shell interpolation and
  // Windows command expansion even in host-generated directory names.
  if (typeof dir !== 'string' || /["$`%!\r\n]/.test(dir)) throw new Error('PR Skill unavailable');
  return { dir: dir, platform: platform, pluginId: raw && raw.pluginId };
}

async function checkFollowAccess(card, env, run) {
  if (!env.pluginId) {
    var legacy = await cindy.node.request({ method: 'prRuleViewer', timeoutMs: 12000,
      params: { repo: card.repo, number: card.pr.number } }).catch(function () { return null; });
    if (!legacy || !legacy.ok || !legacy.result || !legacy.result.login) throw new Error(t('prCheckAccess'));
    return;
  }
  if (!run) {
    var points = await cindy.request({ kind: 'control-points' }).catch(function () { return null; });
    if (!points || !Array.isArray(points.points) || !points.points.some(function (point) {
      return point.id === 'will-schedule-run' && point.active === true;
    })) throw new Error(t('prCheckPermission'));
  }
  var result = await cindy.node.request({
    method: 'readFollowSnapshot', timeoutMs: 25000,
    params: { repo: card.repo.toLowerCase(), number: card.pr.number,
      ...(run && { scheduleId: run.scheduleId, runId: run.runId }) },
  }).catch(function () { return null; });
  if (!result?.ok || !(result.result?.login || (run && result.result?.gatePending))) throw new Error(t('prCheckAccess'));
  return { pluginId: env.pluginId, onFailure: 'block' };
}

async function checkScheduledPr(msg) {
  var action = 'allow';
  try {
    var run = msg.data;
    var row = await prSchedule('schedule_get', { id: run.scheduleId });
    if (!row || row.id !== run.scheduleId) throw new Error('schedule_get');
    var target = row.prTrigger && /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/i.exec(row.prTrigger.url);
    if (target && row.preRunHook && row.preRunPlugin && isFollowScheduleForUrl(row, row.prTrigger.url.toLowerCase())) {
      var env = await cardFollowSkillEnv();
      var card = { repo: target[1], pr: { number: Number(target[2]) } };
      if (!run.runId || !env.pluginId || !exactFollowHook(row, card, env)?.plugin) throw new Error('invalid schedule');
      await checkFollowAccess(card, env, run);
    }
  } catch (_) { action = 'block'; }
  await cindy.send({ type: 'event-verdict', hookId: msg.hookId, action: action,
    ...(action === 'block' && { reason: t('prCheckAccess') }) });
}

var PR_FOLLOW_RULES = ['default', 'author_replies', 'final', 'custom'];

function cardFollowCommand(dir, url, rule) {
  return 'node "' + dir + '/scripts/pr-node.cjs" pr-heartbeat-gate.mjs ' + url + (rule && rule !== 'default' ? ' --rule ' + rule : '');
}

function prRuleReplacementSafe(hook, card) {
  return hook && hook.rule === (card.followRule || 'default') && !hook.ruleFile;
}

async function validatePrAuthorRule(card) {
  if (!card.pr || !card.pr.author || !hasCardScheduler()) throw new Error(t('prWakeRuleIdentity'));
  var env = await cardFollowSkillEnv();
  var result = env.pluginId ? null : await cindy.node.request({ method: 'prRuleViewer' }).catch(function () { return null; });
  var viewer = env.pluginId ? await fetchViewerLogin() : result && result.ok && result.result && result.result.login;
  if (!viewer) throw new Error(t('prWakeRuleIdentity'));
  if (String(viewer).toLowerCase() === String(card.pr.author).toLowerCase()) throw new Error(t('prWakeRuleSelf'));
}

function adoptPrHookRule(card, hook) {
  if (hook.explicit) card.followRule = hook.rule;
  else delete card.followRule;
}

async function readPrHookRuleIssue(card) {
  if (!card.scheduleId || !card.followRule || card.followRule === 'default' || !hasCardScheduler()) return null;
  try {
    var reply = await cindy.node.request({ method: 'readPrRuleIssue', params: {
      repo: card.repo.toLowerCase(), number: card.pr.number, rule: card.followRule, scheduleId: card.scheduleId,
    } });
    return reply && reply.ok && reply.result && reply.result.issue || null;
  } catch (_) { return null; }
}


// Cindy's scheduler stabilizes skill-snapshot paths with POSIX single quotes on
// macOS/Linux (shellQuotePath), while card-created and Windows hooks use double quotes.
function posixSingleQuoted(filePath) {
  return "'" + filePath.replace(/'/g, "'\\''") + "'";
}

// Only exact generated commands from this approved Skill confer native
// schedule ownership. URL owner/repo case is immaterial, not shell syntax.
function exactFollowHook(row, card, skillEnv) {
  var url = followUrl(card);
  var command = row && row.preRunHook && row.preRunHook.command;
  var plugin = !!(row && row.preRunPlugin && skillEnv && skillEnv.pluginId &&
    row.preRunPlugin.pluginId === skillEnv.pluginId && row.preRunPlugin.onFailure === 'block');
  var match = typeof command === 'string' && /^(.*) (https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+)(?: --rule (default|author_replies|final|custom)(?: --rule-file (.+))?)?$/.exec(command);
  var dir = typeof skillEnv === 'string' ? skillEnv : skillEnv && skillEnv.dir;
  var platform = skillEnv && typeof skillEnv === 'object' && typeof skillEnv.platform === 'string' ? skillEnv.platform : null;
  if (!dir || !match || match[2].toLowerCase() !== url) return null;
  // Windows schedules run under cmd.exe where POSIX single quotes are not path quotes.
  // Fail closed when the scheduler host platform is Windows or unknown.
  var isWin32 = platform === 'win32';
  var allowPosixSingle = platform === 'darwin' || platform === 'linux';
  function matchesQuoted(scriptName, suffix) {
    var posixPath = dir + '/scripts/' + scriptName;
    if (match[1] === 'node "' + posixPath + '"' + suffix) return true;
    if (isWin32 && match[1] === 'node "' + dir + '\\scripts\\' + scriptName + '"' + suffix) return true;
    if (allowPosixSingle && match[1] === 'node ' + posixSingleQuoted(posixPath) + suffix) return true;
    return false;
  }
  var legacy = matchesQuoted('pr-heartbeat-gate.mjs', '');
  if (legacy ? plugin || Boolean(match[3]) : !matchesQuoted('pr-node.cjs', ' pr-heartbeat-gate.mjs')) return null;
  if (match[4] && (match[3] !== 'custom' || !isQuotedRuleFile(match[4], isWin32))) return null;
  // The public scheduler API has no caller-supplied compare-and-update guard:
  // report a replacement for the old command, never write it automatically.
  return { plugin: plugin, rule: match[3] || 'default', explicit: Boolean(match[3]), ruleFile: Boolean(match[4]),
    repair: legacy ? { schedule_id: row.id, command: cardFollowCommand(dir, url) } : null };
}

async function legacyHookConfirmedSupported(row) {
  if (!row || !row.id || typeof row.updatedAt !== 'number') return false;
  var runs;
  try {
    runs = await prSchedule('schedule_list_runs', { scheduleId: row.id, limit: 2 });
  } catch (_) {
    return false;
  }
  if (!Array.isArray(runs) || !runs.length) return false;
  var latest = runs[0];
  if (!latest || latest.scheduleId !== row.id || typeof latest.firedAt !== 'number') return false;
  if (typeof row.lastFiredAt === 'number' && latest.firedAt < row.lastFiredAt) return false;
  // If the newest firing is mid-flight before its pre-run hook finishes,
  // inspect the immediately preceding completed run for this same schedule.
  if (latest.status === 'running' && !latest.preRunHookResult) {
    latest = runs[1];
    if (!latest || latest.scheduleId !== row.id || typeof latest.firedAt !== 'number') return false;
  }
  if (latest.firedAt <= row.updatedAt) return false;
  var hook = latest.preRunHookResult;
  if (!hook || hook.checkSucceeded !== true || hook.stdoutTruncated === true ||
      (hook.status !== 'passed' && hook.status !== 'skipped') ||
      (hook.exitCode !== 0 && hook.exitCode !== 2) ||
      typeof hook.stdout !== 'string') return false;
  var lines = hook.stdout.split(/\r?\n/).filter(function (line) { return line.length > 0; });
  if (lines.length < 3) return false;
  if (!/^\[pr-heartbeat-gate\] (?:PASS|SKIP) /.test(lines[0])) return false;
  if (lines[lines.length - 2] !== 'CINDY_PRECHECK_OK') return false;
  var match = /^CINDY_PR_NODE=(\d+)$/.exec(lines[lines.length - 1]);
  return Boolean(match && Number(match[1]) >= 18);
}

async function resolveLegacyHookRepair(hook, row) {
  if (!hook || !hook.repair) return null;
  // Only hide manual launcher repair when this schedule's latest post-update
  // hook run actually completed on Node 18+ in the scheduler's own shell and
  // task working directory (never infer from the plugin worker's temp env).
  return (await legacyHookConfirmedSupported(row)) ? null : hook.repair;
}

async function legacyFollowRepair(row, card) {
  if (!row.preRunHook || typeof row.preRunHook.command !== 'string' ||
    !/[\\/]scripts[\\/]pr-heartbeat-gate\.mjs["'] /.test(row.preRunHook.command)) return null;
  var env;
  try { env = await cardFollowSkillEnv(); } catch (_) { return null; }
  return resolveLegacyHookRepair(exactFollowHook(row, card, env), row);
}

function hasCustomPrHook(card) {
  return card.scheduleErrorSource === 'custom-hook' && !!card.scheduleCustomId;
}

function isCustomPrHook(row, card) {
  var command = row && row.preRunHook && row.preRunHook.command;
  return typeof command === 'string' && !!command.trim() && row.targetSessionId === card.sessionId && mentionsPr(row, followUrl(card));
}

function setCustomPrHook(card, row) {
  setCardScheduleError(card, t('prScheduleCustomGuidance', { id: row.id }), 'custom-hook');
  card.scheduleCustomId = row.id;
  card.managedFollow = true;
  card.following = false;
  card.scheduleStatus = 'unverified';
  card.followNotice = null;
  card.legacyHookRepair = null;
}

async function saveCustomPrHook(card, row) {
  setCustomPrHook(card, row);
  card.pending = card.scheduleAction = null;
  card.note = card.scheduleError;
  await savePrCardRetry(card);
}

function clearCardScheduleError(card) {
  delete card.scheduleCustomId;
  card.scheduleError = null;
  card.scheduleErrorSource = null;
}

function clearLegacyScheduleNotice(card) {
  card.legacyScheduleNotice = null;
}

function preserveUnsourcedLegacyNotice(card) {
  if (card.scheduleError && !card.scheduleErrorSource && !isLegacyVerificationErrorText(card.scheduleError)) {
    card.legacyScheduleNotice = card.scheduleError;
  }
}

function setCardScheduleError(card, detail, source) {
  delete card.scheduleCustomId;
  if (source === 'read') preserveUnsourcedLegacyNotice(card);
  else card.legacyScheduleNotice = null;
  card.scheduleError = source === 'custom-hook' ? detail : t('prScheduleFailed', { detail: detail });
  card.scheduleErrorSource = source;
}

function isLegacyVerificationErrorText(text) {
  if (!text) return false;
  var locales = Object.keys(MESSAGES);
  for (var i = 0; i < locales.length; i++) {
    var table = MESSAGES[locales[i]];
    var wrap = String(table.prScheduleFailed || '');
    if (text === wrap.replace('{detail}', String(table.prOwnershipUnknown || '')) ||
        text === wrap.replace('{detail}', String(table.prScheduleHookUnknown || ''))) {
      return true;
    }
  }
  return false;
}

// Pre-upgrade records had no scheduleErrorSource: once live reads recover,
// clear known verification messages completely, and demote other unsourced
// errors to non-blocking last-operation feedback so status and claims recover
// without erasing why the earlier create/delete failed.
function settleUnsourcedLegacyError(card) {
  preserveUnsourcedLegacyNotice(card);
  clearCardScheduleError(card);
}

function deriveCardNote(card) {
  return card.scheduleError || card.legacyScheduleNotice || card.statusNote || null;
}

function isPreservedCreateError(card) {
  return !!card.scheduleError && card.scheduleErrorSource === 'create';
}

// Reconcile all ID-less legacy follow fields in one place, using only the
// final read of a unique, same-PR schedule. No user configuration is changed.
// Returns the source of the error this read found, or null.
async function reconcileLegacyFollow(card, readError, fromStop, hadClaim, clearOnStop, prefetchedRows, confirmHandoff) {
  // A same-task custom check is a hook mismatch, not an ownership mismatch.
  function verifiesOwner(candidate) {
    return confirmHandoff
      ? candidate && candidate.recurring && candidate.targetSessionId === prFollowOwnerSessionId(card) &&
        mentionsHandoffPr(candidate, card)
      : ownedFollowSchedule(candidate, card);
  }
  var row = null, hook = null, error = null, errorSource = null, unverified = false, customRow = null;
  try {
    if (readError) throw new Error(readError);
    var rows = Array.isArray(prefetchedRows) ? prefetchedRows : await schedulesForPr(card, confirmHandoff);
    if (rows.length) {
      var candidate = rows.length === 1 && rows[0];
      if (!candidate || !candidate.id || !verifiesOwner(candidate)) {
        error = ownershipErrorText(rows, card);
        errorSource = 'verify';
      } else {
        // An unavailable approved directory is not evidence of a custom
        // command. Keep the reservation for the next ordinary refresh.
        var env = await cardFollowSkillEnv();
        var saved = await prSchedule('schedule_get', { id: candidate.id });
        if (saved) {
          if (saved.id !== candidate.id || !verifiesOwner(saved)) {
            error = ownershipErrorText([saved], card);
            errorSource = 'verify';
          } else if (confirmHandoff && (!saved.prTrigger || saved.prTrigger.change !== 'any' ||
              String(saved.prTrigger.url).toLowerCase() !== followUrl(card))) {
            error = t('prNextFollowTrigger');
            errorSource = 'handoff-trigger';
          } else {
            hook = exactFollowHook(saved, card, env);
            if (!hook) {
              // A handoff must land on the generated checker; a custom command keeps the claim.
              if (!confirmHandoff && isCustomPrHook(saved, card)) customRow = saved;
              else {
                error = t('prScheduleHookUnknown');
                errorSource = 'verify';
              }
            } else {
              row = saved;
            }
          }
        }
      }
    }
  } catch (err) {
    // A handoff check keeps the claim instead, so the looser legacy path never takes over.
    unverified = hadClaim !== false && !confirmHandoff;
    error = String(err && err.message || err).slice(0, 160);
    errorSource = 'read';
  }
  // The old agent handoff could persist Stop without a schedule ID. Its
  // intent is settled by this same read; an unavailable read still reserves
  // the follow-up through the unverified status, not a perpetual Stop spinner.
  if (card.pending === 'stop' || card.pending === 'pause') card.pending = null;
  delete card.pendingStopNotice;
  card.managedFollow = true;
  if (hadClaim !== false || row) card.followedEver = true;
  card.scheduleId = row ? row.id : null;
  if (hook) adoptPrHookRule(card, hook);
  delete card.manualStop;
  delete card.manualStopOpen;
  delete card.scheduleDefaults;
  card.following = !!row && row.status === 'active';
  card.scheduleStatus = unverified ? 'unverified' : row && !card.following ? row.status : null;
  if (!card.following || (row && row.modelAgentKind)) card.followNotice = null;
  card.legacyHookRepair = card.stage === 'open' && card.following ? await resolveLegacyHookRepair(hook, row) : null;
  if (customRow) {
    setCustomPrHook(card, customRow);
  } else if (!row && hadClaim === false && isPreservedCreateError(card) &&
      ((!error && !clearOnStop) || errorSource === 'read')) {
    // Keep a failed-creation error across passive empty or transient-read
    // refreshes until retried, adopted, replaced by a verification conflict,
    // or explicitly stopped on a healthy read.
  } else if (error) {
    setCardScheduleError(card, error, errorSource);
  } else if (row || clearOnStop) {
    clearCardScheduleError(card);
    clearLegacyScheduleNotice(card);
  } else {
    settleUnsourcedLegacyError(card);
  }
  card.note = deriveCardNote(card);
  return errorSource;
}

function legacyCardFollowPrompt(card, dir) {
  return 'Follow ' + followUrl(card) + ' with the PR Skill (background round). Read ' + dir +
    '/SKILL.md and follow section 5. PR card: ' + card.id + '. Respect the user’s instructions in this task.';
}

function cardFollowPrompt(card, dir, locale) {
  var vars = { url: followUrl(card), dir: dir, cardId: card.id };
  return locale ? tForLocale(locale, 'prFollowPrompt', vars) : t('prFollowPrompt', vars);
}

function cardPublishedFollowPrompt(card, dir, locale) {
  var vars = { url: followUrl(card), dir: dir, cardId: card.id };
  return locale ? tForLocale(locale, 'prPublishedFollowPrompt', vars) : t('prPublishedFollowPrompt', vars);
}

function cardDedicatedFollowPrompt(card, dir, locale) {
  var vars = { url: followUrl(card), dir: dir };
  return locale ? tForLocale(locale, 'prDedicatedFollowPrompt', vars) : t('prDedicatedFollowPrompt', vars);
}

function cardDedicatedPublishedFollowPrompt(card, dir, locale) {
  var vars = { url: followUrl(card), dir: dir };
  return locale ? tForLocale(locale, 'prDedicatedPublishedFollowPrompt', vars) : t('prDedicatedPublishedFollowPrompt', vars);
}

function isCardFollowPrompt(prompt, card, dir) {
  if (typeof prompt !== 'string' || !prompt) return false;
  if (prompt === legacyCardFollowPrompt(card, dir)) return true;
  var legacyVars = { url: followUrl(card), dir: dir, cardId: card.id };
  var locales = Object.keys(MESSAGES);
  for (var i = 0; i < locales.length; i++) {
    if (prompt === cardFollowPrompt(card, dir, locales[i])) return true;
    if (prompt === cardPublishedFollowPrompt(card, dir, locales[i])) return true;
    if (prompt === cardDedicatedFollowPrompt(card, dir, locales[i])) return true;
    if (prompt === cardDedicatedPublishedFollowPrompt(card, dir, locales[i])) return true;
    if (prompt === tForLocale(locales[i], 'prLegacyPublishedFollowPrompt', legacyVars)) return true;
    if (prompt === tForLocale(locales[i], 'prLegacyDedicatedPublishedFollowPrompt', legacyVars)) return true;
  }
  return false;
}

function hasDefaultCardNotify(notify) {
  if (!notify || typeof notify !== 'object' || Array.isArray(notify)) return false;
  if (notify.desktop !== true || notify.feishu !== false) return false;
  var keys = Object.keys(notify);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (k !== 'desktop' && k !== 'feishu' && notify[k]) return false;
  }
  return true;
}

function normScheduleStr(v) {
  return typeof v === 'string' ? v : '';
}

function normFastMode(v) {
  return v === undefined || v === null || v === false || v === '' ? false : v;
}

function scheduleConfigSnapshot(src) {
  return {
    timezone: normScheduleStr(src && src.timezone),
    agentKind: normScheduleStr(src && src.agentKind) || 'codex',
    modelAgentKind: normScheduleStr(src && src.modelAgentKind),
    model: normScheduleStr(src && src.model),
    providerId: normScheduleStr(src && src.providerId),
    modelAgentDeviceId: normScheduleStr(src && src.modelAgentDeviceId),
    fastMode: normFastMode(src && src.fastMode),
    effort: normScheduleStr(src && src.effort),
    modelGroup: normScheduleStr(src && src.modelGroup),
  };
}

function sameScheduleConfig(a, b) {
  if (!a || !b) return false;
  return a.timezone === b.timezone &&
    a.agentKind === b.agentKind &&
    a.modelAgentKind === b.modelAgentKind &&
    a.model === b.model &&
    a.providerId === b.providerId &&
    a.modelAgentDeviceId === b.modelAgentDeviceId &&
    a.fastMode === b.fastMode &&
    a.effort === b.effort &&
    normScheduleStr(a.modelGroup) === normScheduleStr(b.modelGroup);
}

// Verify the live schedule still matches every setting written by
// createCardSchedule (including model routing and timezone) before granting
// Stop authority so adopted or user-edited schedules stay protected.
function isCardCreatedSchedule(row, card, skillEnv, expectedConfig) {
  var dir = typeof skillEnv === 'string' ? skillEnv : skillEnv && skillEnv.dir;
  if (!row || !card || !card.pr || !dir || !expectedConfig) return false;
  var url = followUrl(card);
  var trigger = row.prTrigger;
  var hook = exactFollowHook(row, card, skillEnv);
  return ownedFollowSchedule(row, card) &&
    !!hook &&
    !hook.repair && prRuleReplacementSafe(hook, card) &&
    row.name === 'PR #' + card.pr.number &&
    isCardFollowPrompt(row.prompt, card, dir) &&
    row.cronExpr === '*/5 * * * *' &&
    row.intervalMs === 300000 &&
    row.preRunHook.timeoutMs === 180000 &&
    row.silentWhenIdle === true &&
    hasDefaultCardNotify(row.notify) &&
    sameScheduleConfig(scheduleConfigSnapshot(row), expectedConfig) &&
    !!(trigger && typeof trigger === 'object' && String(trigger.url || '').toLowerCase() === url && trigger.change === 'any') &&
    !row.manual &&
    !row.useWorktree &&
    !row.persistentSession &&
    !row.workingDir &&
    !row.agentDeviceId &&
    (!row.preRunPlugin || hook.plugin) &&
    !row.webhookTrigger &&
    !row.expireAt &&
    (row.jobType === undefined || row.jobType === 'prompt') &&
    (row.executionMode === undefined || row.executionMode === 'agent') &&
    (row.kind === undefined || row.kind === 'cron');
}

// Keep the card-created baseline only while the live schedule still matches it,
// so global follow-model sync updates card-managed schedules without overwriting
// custom model or prompt edits made in Automation.
function syncCardScheduleDefaults(card, row, env, baseline) {
  delete card.manualStop;
  delete card.manualStopOpen;
  if (baseline && isCardCreatedSchedule(row, card, env, baseline)) {
    card.scheduleDefaults = baseline;
    return true;
  }
  delete card.scheduleDefaults;
  return false;
}

// Single-owner bound schedule read reconciliation used by pr_card refresh,
// stale pr:resume clicks on draft/terminal PRs, and expired resume handoffs.
async function reconcileBoundSchedule(card, row, options) {
  var opts = options || {};
  if (!row) {
    card.following = false;
    card.scheduleStatus = null;
    delete card.manualStop;
    delete card.manualStopOpen;
    delete card.scheduleDefaults;
    clearCardScheduleTarget(card, true);
    card.scheduleId = null;
    card.followNotice = null;
    clearCardScheduleError(card);
    clearLegacyScheduleNotice(card);
    return;
  }
  if (!ownedFollowSchedule(row, card) || row.id !== card.scheduleId) {
    card.following = false;
    card.legacyHookRepair = null;
    card.followNotice = null;
    card.scheduleStatus = 'unverified';
    setCardScheduleError(card, ownershipErrorText([row], card), 'verify');
    return;
  }
  var checkEnv = null;
  var checkErr = null;
  var needsHookCheck = !!(opts.verifyHook || card.scheduleError || card.scheduleStatus === 'unverified');
  var needsModelBaseline = !opts.skipProvenance && !!card.scheduleDefaults;
  // A normal refresh also detects a hook edited outside the card.
  try { checkEnv = await cardFollowSkillEnv(); }
  catch (err) { checkErr = err; }
  var verifiedHook = checkEnv ? exactFollowHook(row, card, checkEnv) : null;
  if (verifiedHook && (!isBoundStopError(card) || (card.stage === 'open' && row.status === 'paused'))) {
    settleUnsourcedLegacyError(card);
  } else if (checkEnv && !verifiedHook) {
    if (isCustomPrHook(row, card)) setCustomPrHook(card, row);
    else setCardScheduleError(card, t('prScheduleHookUnknown'), 'verify');
  } else if (!checkEnv && needsHookCheck && (!card.scheduleError || hasCustomPrHook(card))) {
    setCardScheduleError(card, String(checkErr && checkErr.message || checkErr || 'PR Skill unavailable').slice(0, 160), 'read');
  }
  if (card.scheduleError) {
    card.following = false;
    card.scheduleStatus = 'unverified';
  } else {
    card.following = row.status === 'active';
    card.scheduleStatus = card.following ? null : row.status;
  }
  if (!card.following || row.modelAgentKind) card.followNotice = null;
  delete card.manualStop;
  if (!showManualScheduleInfo(card)) delete card.manualStopOpen;
  if (needsModelBaseline && verifiedHook) {
    syncCardScheduleDefaults(card, row, checkEnv, card.scheduleDefaults);
  }
  if (verifiedHook) adoptPrHookRule(card, verifiedHook);
}

function isLocalAbsolutePathInput(value) {
  if (typeof value !== 'string') return false;
  var trimmed = value.trim();
  if (!trimmed || trimmed.length > 4096 || trimmed.indexOf('\0') >= 0) return false;
  return /^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/.test(trimmed);
}

function isWritableLocalSessionContext(sessionCtx) {
  return Boolean(
    sessionCtx &&
    typeof sessionCtx === 'object' &&
    sessionCtx.workdir_is_local === true &&
    sessionCtx.workdir_is_read_only === false
  );
}

function syncCardWorkspaceContext(card, sessionCtx, explicitWorkingDir, fromLegacyStop) {
  if (!card || fromLegacyStop) return;
  if (!isWritableLocalSessionContext(sessionCtx)) {
    delete card.workingDir;
    delete card.sourceWorkdir;
    return;
  }
  var prevSourceWorkdir = isLocalAbsolutePathInput(card.sourceWorkdir) ? card.sourceWorkdir.trim() : '';
  var nextSourceWorkdir = isLocalAbsolutePathInput(sessionCtx.workdir) ? sessionCtx.workdir.trim() : '';
  if (nextSourceWorkdir) {
    card.sourceWorkdir = nextSourceWorkdir;
  } else {
    delete card.sourceWorkdir;
  }
  if (explicitWorkingDir) {
    card.workingDir = explicitWorkingDir;
  } else if (prevSourceWorkdir && prevSourceWorkdir !== nextSourceWorkdir) {
    delete card.workingDir;
  }
}

async function resolveCardDedicatedTarget(card) {
  if (!card || !card.repo || !cindy.node || typeof cindy.node.request !== 'function') return null;
  var workingDir = isLocalAbsolutePathInput(card.workingDir) ? card.workingDir.trim() : '';
  var sourceWorkdir = isLocalAbsolutePathInput(card.sourceWorkdir) ? card.sourceWorkdir.trim() : '';
  if (!workingDir && !sourceWorkdir) return null;
  var prObj = card.pr && typeof card.pr === 'object' ? card.pr : null;
  var headRef = (prObj && typeof prObj.head === 'string' && prObj.head.trim()) ||
    (typeof card.head === 'string' && card.head.trim()) || '';
  var baseRef = (prObj && typeof prObj.base === 'string' && prObj.base.trim()) ||
    (typeof card.base === 'string' && card.base.trim()) || '';
  try {
    var resp = await cindy.node.request({
      method: 'resolveDedicatedFollowTarget',
      params: {
        repo: card.repo,
        ...(prObj && typeof prObj.headRepo === 'string' && prObj.headRepo ? { headRepo: prObj.headRepo } : {}),
        ...(prObj && typeof prObj.crossRepo === 'boolean' ? { crossRepo: prObj.crossRepo } : {}),
        ...(headRef ? { headRef: headRef } : {}),
        ...(baseRef ? { baseRef: baseRef } : {}),
        publishedHere: card.publishedHere === true,
        ...(workingDir ? { workingDir: workingDir } : {}),
        ...(sourceWorkdir ? { sourceWorkdir: sourceWorkdir } : {}),
      },
    });
    var res = resp && resp.ok !== false ? (resp.result || null) : null;
    if (!res || typeof res !== 'object') return null;
    var resolvedDir = isLocalAbsolutePathInput(res.workingDir) ? res.workingDir.trim() : '';
    if (!resolvedDir) return null;
    var resolvedBaseRef = typeof res.baseRef === 'string' && res.baseRef.trim() ? res.baseRef.trim() : '';
    return {
      workingDir: resolvedDir,
      ...(resolvedBaseRef ? { baseRef: resolvedBaseRef } : {}),
    };
  } catch (_) {
    return null;
  }
}

function buildCardScheduleInput(card, dir, model, dedicated, dedicatedTarget, plugin) {
  var url = followUrl(card);
  var input = {
    name: 'PR #' + card.pr.number,
    prompt: dedicated
      ? (card && card.publishFixAuth === true ? cardDedicatedPublishedFollowPrompt(card, dir) : cardDedicatedFollowPrompt(card, dir))
      : (card && card.publishFixAuth === true ? cardPublishedFollowPrompt(card, dir) : cardFollowPrompt(card, dir)),
    // The bound session supplies its live engine unless a model override is present.
    agentKind: model ? model.model_agent_kind : 'codex',
    recurring: true, cronExpr: '*/5 * * * *', intervalMs: 300000,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    prTrigger: { url: url, change: 'any' }, silentWhenIdle: true, notify: { desktop: true, feishu: false },
    ...(plugin && { preRunPlugin: plugin }),
    preRunHook: { command: cardFollowCommand(dir, url, card.followRule), timeoutMs: 180000 },
  };
  if (dedicated) {
    input.dedicatedSession = {
      sourceSessionId: card.sessionId,
      title: prTaskTitle(card),
      useWorktree: 'auto',
      ...(dedicatedTarget && dedicatedTarget.workingDir ? { workingDir: dedicatedTarget.workingDir } : {}),
      ...(dedicatedTarget && dedicatedTarget.baseRef ? { baseRef: dedicatedTarget.baseRef } : {}),
    };
  } else {
    input.targetSessionId = prFollowOwnerSessionId(card);
  }
  if (model) {
    input.modelAgentKind = model.model_agent_kind;
    input.model = model.model;
    input.providerId = model.provider_id;
    input.modelAgentDeviceId = model.agent_device_id || '';
    input.fastMode = model.fast_mode;
    if (model.effort) input.effort = model.effort;
    if (typeof model.model_group === 'string' && model.model_group && model.model_group.length <= 64) {
      input.modelGroup = model.model_group;
    }
  }
  return input;
}

function hasUnrecognizedScheduleKey(err, keyName) {
  var issues = err && Array.isArray(err.validationErrors) ? err.validationErrors : null;
  if (!issues || !issues.length) return false;
  var schemaProps = err && err.schema && err.schema.properties && typeof err.schema.properties === 'object'
    ? err.schema.properties
    : null;
  var schemaMissingKey = Boolean(
    schemaProps &&
    Object.keys(schemaProps).length > 0 &&
    !Object.prototype.hasOwnProperty.call(schemaProps, keyName)
  );
  for (var i = 0; i < issues.length; i++) {
    var issue = issues[i];
    if (!issue || issue.code !== 'unrecognized_keys') continue;
    if (Array.isArray(issue.keys) && issue.keys.indexOf(keyName) >= 0) return true;
    if ((!Array.isArray(issue.keys) || !issue.keys.length) && schemaMissingKey) return true;
  }
  return false;
}

function isUnsupportedScheduleModelGroup(err) {
  if (hasUnrecognizedScheduleKey(err, 'modelGroup')) return true;
  var msg = String(err && (err.message || err) || '');
  return /unrecognized key[^\n]*\bmodelGroup\b|INVALID_ARGS[^\n]*\bmodelGroup\b|\bmodelGroup\b[^\n]*(?:not supported|unsupported|unknown|unrecognized)/i.test(msg);
}

function isUnsupportedDedicatedSession(err) {
  if (hasUnrecognizedScheduleKey(err, 'dedicatedSession')) return true;
  var msg = String(err && (err.message || err) || '');
  return /\bUNSUPPORTED_CAPABILITY\b|unrecognized key[^\n]*\bdedicatedSession\b|INVALID_ARGS[^\n]*\bdedicatedSession\b|\bdedicatedSession\b[^\n]*(?:not supported|unsupported|unknown|unrecognized)/i.test(msg);
}

function isUnsupportedBoundPluginEngineOverride(err) {
  var issues = err && Array.isArray(err.validationErrors) ? err.validationErrors : null;
  if (issues) {
    for (var i = 0; i < issues.length; i++) {
      var issue = issues[i];
      var field = issue && Array.isArray(issue.path) && issue.path.length === 1 ? issue.path[0] : '';
      if ((field === 'modelAgentKind' || field === 'agentKind') &&
          (issue.code === 'invalid_value' || issue.code === 'invalid_enum_value')) {
        return true;
      }
    }
  }
  var msg = String(err && (err.message || err) || '');
  return /A plugin engine schedule starts a new task each run|Plugin engines run on the automation host only|Explicit scheduled model Harness requires a supported Harness and model|A plugin engine schedule must choose the plugin engine as its model|SSH automation targets must keep their current Harness|Collaborative tasks cannot switch to or from a plugin engine|This task cannot switch to or from a plugin engine|INVALID_ARGS[^\n]*\b(?:modelAgentKind|agentKind)\b|Invalid (?:enum value|option)[^\n]*\bacp\b/i.test(msg);
}

function isDedicatedBaseRefFailure(err) {
  if (hasUnrecognizedScheduleKey(err, 'baseRef')) return true;
  var issues = err && Array.isArray(err.validationErrors) ? err.validationErrors : null;
  if (issues) {
    for (var i = 0; i < issues.length; i++) {
      var issue = issues[i];
      if (issue && Array.isArray(issue.path) && issue.path.indexOf('baseRef') >= 0) return true;
    }
  }
  var code = String(err && err.errorCode || '');
  var msg = String(err && (err.message || err) || '');
  if (code === 'WORKTREE_UNAVAILABLE' || /\bWORKTREE_UNAVAILABLE\b/.test(msg)) return true;
  return /\bbase_ref\b|\bbaseRef\b|not-on-remote|no such branch/i.test(msg);
}

function isDedicatedWorkingDirFailure(err) {
  if (hasUnrecognizedScheduleKey(err, 'workingDir')) return true;
  var issues = err && Array.isArray(err.validationErrors) ? err.validationErrors : null;
  if (issues) {
    for (var i = 0; i < issues.length; i++) {
      var issue = issues[i];
      if (issue && Array.isArray(issue.path) && issue.path.indexOf('workingDir') >= 0) return true;
    }
  }
  var msg = String(err && (err.message || err) || '');
  return /\bworking_dir\b|unrecognized key[^\n]*\bworkingDir\b|dedicatedSession\.workingDir\b/i.test(msg);
}

async function createCardSchedule(card, settings, options) {
  var dedicated = Boolean(options && options.dedicated);
  var createCallId = options && options.createCallId;
  await ensureLocale();
  var env = await cardFollowSkillEnv();
  var dir = env.dir;
  var plugin = await checkFollowAccess(card, env);
  var model = prSettingsForAgent(effectivePrSettings(card, settings), true).follow_model;
  var dedicatedTarget = dedicated ? await resolveCardDedicatedTarget(card) : null;
  var effectiveModel = model;
  var effectiveTarget = dedicatedTarget;
  var usedTaskModelFallback = false;
  var input = buildCardScheduleInput(card, dir, effectiveModel, dedicated, effectiveTarget, plugin);
  var defaults = scheduleConfigSnapshot(input);
  try {
    var created = await sendPrScheduleCreate(card, input, createCallId);
    return { created: created, defaults: defaults, usedTaskModelFallback: false };
  } catch (err) {
    var retryErr = err;
    if (input.modelGroup && isUnsupportedScheduleModelGroup(retryErr)) {
      var existingBeforeGroupFallback = await schedulesForPr(card);
      if (existingBeforeGroupFallback.length > 0) throw retryErr;
      // Older hosts reject unknown modelGroup on strict schedule_create schemas;
      // fall back to the concrete 6-field model route that accompanied it.
      effectiveModel = Object.assign({}, effectiveModel);
      delete effectiveModel.model_group;
      var withoutGroupInput = buildCardScheduleInput(card, dir, effectiveModel, dedicated, effectiveTarget, plugin);
      var withoutGroupDefaults = scheduleConfigSnapshot(withoutGroupInput);
      try {
        return {
          created: await sendPrScheduleCreate(card, withoutGroupInput, createCallId),
          defaults: withoutGroupDefaults,
          usedTaskModelFallback: false,
        };
      } catch (nextErr) {
        retryErr = nextErr;
      }
    }
    if (effectiveModel && effectiveModel.model_agent_kind === 'acp' && isUnsupportedBoundPluginEngineOverride(retryErr)) {
      var existing = await schedulesForPr(card);
      if (existing.length > 0) throw retryErr;
      // Older hosts or tasks that disallow explicit bound ACP overrides still accept
      // a bound schedule without model override fields, using the task's current model.
      effectiveModel = null;
      usedTaskModelFallback = true;
      var fallbackInput = buildCardScheduleInput(card, dir, null, dedicated, effectiveTarget, plugin);
      var fallbackDefaults = scheduleConfigSnapshot(fallbackInput);
      try {
        return { created: await sendPrScheduleCreate(card, fallbackInput, createCallId), defaults: fallbackDefaults, usedTaskModelFallback: true };
      } catch (acpFallbackErr) {
        retryErr = acpFallbackErr;
      }
    }
    if (dedicated && effectiveTarget && effectiveTarget.baseRef && isDedicatedBaseRefFailure(retryErr)) {
      var existingBeforeBaseRefFallback = await schedulesForPr(card);
      if (existingBeforeBaseRefFallback.length > 0) throw retryErr;
      effectiveTarget = { workingDir: effectiveTarget.workingDir };
      var withoutBaseRefInput = buildCardScheduleInput(card, dir, effectiveModel, dedicated, effectiveTarget, plugin);
      var withoutBaseRefDefaults = scheduleConfigSnapshot(withoutBaseRefInput);
      try {
        return {
          created: await sendPrScheduleCreate(card, withoutBaseRefInput, createCallId),
          defaults: withoutBaseRefDefaults,
          usedTaskModelFallback: usedTaskModelFallback,
        };
      } catch (baseRefErr) {
        retryErr = baseRefErr;
      }
    }
    if (dedicated && effectiveTarget && effectiveTarget.workingDir && isDedicatedWorkingDirFailure(retryErr)) {
      var existingBeforeWorkingDirFallback = await schedulesForPr(card);
      if (existingBeforeWorkingDirFallback.length > 0) throw retryErr;
      effectiveTarget = null;
      var withoutWorkingDirInput = buildCardScheduleInput(card, dir, effectiveModel, dedicated, null, plugin);
      var withoutWorkingDirDefaults = scheduleConfigSnapshot(withoutWorkingDirInput);
      try {
        return {
          created: await sendPrScheduleCreate(card, withoutWorkingDirInput, createCallId),
          defaults: withoutWorkingDirDefaults,
          usedTaskModelFallback: usedTaskModelFallback,
        };
      } catch (workingDirErr) {
        retryErr = workingDirErr;
      }
    }
    if (dedicated && isUnsupportedDedicatedSession(retryErr)) {
      var existingBeforeDedicatedFallback = await schedulesForPr(card);
      if (existingBeforeDedicatedFallback.length === 0) {
        retryErr.dedicatedSessionUnsupported = true;
      }
    }
    throw retryErr;
  }
}

function extractCardIdFromFollowPrompt(prompt) {
  if (typeof prompt !== 'string' || !prompt) return '';
  var legacy = /PR card:\s*([A-Za-z0-9_-]{1,64})(?:\.|$)/.exec(prompt);
  if (legacy && PR_CARD_ID_RE.test(legacy[1])) return legacy[1];
  var locales = Object.keys(MESSAGES);
  var templateKeys = ['prFollowPrompt', 'prPublishedFollowPrompt'];
  for (var i = 0; i < locales.length; i++) {
    for (var j = 0; j < templateKeys.length; j++) {
      var tpl = MESSAGES[locales[i]] && MESSAGES[locales[i]][templateKeys[j]];
      if (typeof tpl !== 'string') continue;
      var marker = tpl.indexOf('{cardId}');
      if (marker < 0) continue;
      var before = tpl.slice(0, marker);
      var after = tpl.slice(marker + '{cardId}'.length);
      var prefixMatch = /(?:^|[\s.\u3002])([^\s.\u3002]{1,24}(?:\s+[^\s.\u3002]{1,24})?\s*)$/.exec(before);
      var prefix = prefixMatch ? prefixMatch[1] : '';
      var nextChar = after ? after.charAt(0) : '';
      if (!prefix) continue;
      var idx = prompt.indexOf(prefix);
      if (idx < 0) continue;
      var rest = prompt.slice(idx + prefix.length);
      var end = nextChar ? rest.indexOf(nextChar) : rest.length;
      var candidate = end >= 0 ? rest.slice(0, end).trim() : '';
      if (PR_CARD_ID_RE.test(candidate)) return candidate;
    }
  }
  return '';
}

function buildCardScheduleModelPatch(scheduleId, model, currentRow) {
  var patch = { id: scheduleId };
  if (model) {
    patch.agentKind = model.model_agent_kind;
    patch.modelAgentKind = model.model_agent_kind;
    patch.model = model.model;
    patch.providerId = model.provider_id;
    patch.modelAgentDeviceId = model.agent_device_id || '';
    patch.fastMode = model.fast_mode;
    patch.effort = model.effort || null;
    if (typeof model.model_group === 'string' && model.model_group && model.model_group.length <= 64) {
      patch.modelGroup = model.model_group;
    } else if (currentRow && currentRow.modelGroup) {
      patch.modelGroup = null;
    }
  } else {
    patch.agentKind = 'codex';
    patch.modelAgentKind = null;
    patch.model = null;
    patch.providerId = null;
    patch.modelAgentDeviceId = null;
    patch.fastMode = false;
    patch.effort = null;
    if (currentRow && currentRow.modelGroup) {
      patch.modelGroup = null;
    }
  }
  return patch;
}

async function updateCardScheduleModel(scheduleId, model, currentRow) {
  var patch = buildCardScheduleModelPatch(scheduleId, model, currentRow);
  try {
    await prSchedule('schedule_update', patch);
    return { appliedPatch: patch, usedTaskModelFallback: false };
  } catch (err) {
    var retryErr = err;
    if (Object.prototype.hasOwnProperty.call(patch, 'modelGroup') && isUnsupportedScheduleModelGroup(err)) {
      var withoutGroupPatch = Object.assign({}, patch);
      delete withoutGroupPatch.modelGroup;
      try {
        await prSchedule('schedule_update', withoutGroupPatch);
        return { appliedPatch: withoutGroupPatch, usedTaskModelFallback: false };
      } catch (nextErr) {
        retryErr = nextErr;
      }
    }
    if (!model || model.model_agent_kind !== 'acp' || !isUnsupportedBoundPluginEngineOverride(retryErr)) {
      throw retryErr;
    }
    var fallbackPatch = buildCardScheduleModelPatch(scheduleId, null, currentRow);
    var fallbackConfig = scheduleConfigSnapshot(Object.assign({}, currentRow, fallbackPatch, { modelGroup: '' }));
    if (sameScheduleConfig(scheduleConfigSnapshot(currentRow), fallbackConfig)) {
      return { appliedPatch: fallbackPatch, usedTaskModelFallback: true };
    }
    try {
      await prSchedule('schedule_update', fallbackPatch);
      return { appliedPatch: fallbackPatch, usedTaskModelFallback: true };
    } catch (fbErr) {
      if (Object.prototype.hasOwnProperty.call(fallbackPatch, 'modelGroup') && isUnsupportedScheduleModelGroup(fbErr)) {
        var fbNoGroup = Object.assign({}, fallbackPatch);
        delete fbNoGroup.modelGroup;
        await prSchedule('schedule_update', fbNoGroup);
        return { appliedPatch: fbNoGroup, usedTaskModelFallback: true };
      }
      throw fbErr;
    }
  }
}

/** 同步所有未手动改过的卡片管理活跃/暂停跟进调度到各自当前生效的跟进模型。 */
async function syncLiveFollowModelSchedules(currentCard, settings, opts) {
  if (!hasCardScheduler()) return;
  var o = opts || {};
  var onlyCurrentCard = o.onlyCurrentCard === true;
  var filterRepo = typeof o.repo === 'string' && o.repo ? o.repo.toLowerCase() : '';
  if (onlyCurrentCard && (!currentCard || !currentCard.scheduleId)) return;
  var skillEnv;
  try { skillEnv = await cardFollowSkillEnv(); }
  catch (_) { return; }
  var rows = null;
  if (!onlyCurrentCard) {
    try {
      var listed = await prSchedule('schedule_list', {});
      if (Array.isArray(listed)) rows = listed;
    } catch (_) {
      rows = null;
    }
  }
  var candidates = [];
  var seenScheduleIds = {};
  var seenCardIds = {};
  var addCandidate = function (targetCard, row) {
    if (!targetCard || !row || !row.id || seenScheduleIds[row.id] || seenCardIds[targetCard.id]) return;
    if (filterRepo && String(targetCard.repo || '').toLowerCase() !== filterRepo) return;
    if (row.status !== 'active' && row.status !== 'paused') return;
    if (targetCard.stage !== 'open' || targetCard.scheduleId !== row.id) return;
    if (boundFollowUnverified(targetCard) || targetCard.pending || targetCard.scheduleAction || !targetCard.scheduleDefaults) return;
    seenScheduleIds[row.id] = true;
    seenCardIds[targetCard.id] = true;
    candidates.push({ card: targetCard, row: row });
  };

  if (rows !== null) {
    var liveById = {};
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (r && r.id && (r.status === 'active' || r.status === 'paused')) liveById[r.id] = r;
    }
    if (currentCard && currentCard.scheduleId && liveById[currentCard.scheduleId]) {
      addCandidate(currentCard, liveById[currentCard.scheduleId]);
    }
    for (var j = 0; j < rows.length; j++) {
      var row = rows[j];
      if (!row || !row.id || seenScheduleIds[row.id] || (row.status !== 'active' && row.status !== 'paused')) continue;
      var promptCardId = extractCardIdFromFollowPrompt(row.prompt);
      if (promptCardId) {
        if (seenCardIds[promptCardId]) continue;
        if (currentCard && promptCardId === currentCard.id) {
          addCandidate(currentCard, row);
          continue;
        }
        var otherCard = null;
        try { otherCard = await readPrCard(promptCardId); } catch (_) {}
        if (otherCard) addCandidate(otherCard, row);
        continue;
      }
      var triggerUrl = row.prTrigger && typeof row.prTrigger.url === 'string' ? row.prTrigger.url : '';
      var urlMatch = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/i.exec(triggerUrl);
      if (!urlMatch) continue;
      var prCandidates = [];
      try { prCandidates = await listPrCardCandidates(urlMatch[1], Number(urlMatch[2])); } catch (_) {}
      var matchedCard = prCandidates.find(function (c) { return c && c.scheduleId === row.id; }) || null;
      if (matchedCard) addCandidate(matchedCard, row);
    }
  } else if (currentCard && currentCard.scheduleId && !boundFollowUnverified(currentCard) &&
      !currentCard.pending && !currentCard.scheduleAction && currentCard.scheduleDefaults) {
    try {
      var singleRow = await prSchedule('schedule_get', { id: currentCard.scheduleId });
      if (singleRow) addCandidate(currentCard, singleRow);
    } catch (_) {}
  }

  if (!candidates.length) return;
  for (var k = 0; k < candidates.length; k++) {
    var targetCard = candidates[k].card;
    var liveRow = candidates[k].row;
    if (!isCardCreatedSchedule(liveRow, targetCard, skillEnv, targetCard.scheduleDefaults)) continue;
    var model = prSettingsForAgent(effectivePrSettings(targetCard, settings), true).follow_model || null;
    var desiredPatch = buildCardScheduleModelPatch(liveRow.id, model, liveRow);
    var desiredDefaults = scheduleConfigSnapshot(Object.assign({}, targetCard.scheduleDefaults, desiredPatch, {
      modelGroup: typeof desiredPatch.modelGroup === 'string' ? desiredPatch.modelGroup : '',
    }));
    if (sameScheduleConfig(scheduleConfigSnapshot(liveRow), desiredDefaults)) {
      if (targetCard.followNotice && (!model || model.model_agent_kind !== 'acp')) {
        targetCard.followNotice = null;
        if (targetCard !== currentCard) await savePrCardRetry(targetCard).catch(function () {});
      }
      continue;
    }
    try {
      var updated = await updateCardScheduleModel(liveRow.id, model, liveRow);
      targetCard.scheduleDefaults = scheduleConfigSnapshot(Object.assign({}, targetCard.scheduleDefaults, updated.appliedPatch, {
        modelGroup: typeof updated.appliedPatch.modelGroup === 'string' ? updated.appliedPatch.modelGroup : '',
      }));
      targetCard.followNotice = (liveRow.status === 'active' && updated.usedTaskModelFallback) ? t('prFollowModelFallback') : null;
      if (targetCard !== currentCard) {
        await savePrCardRetry(targetCard).catch(function () {});
      }
    } catch (_) {
      // 宿主不支持或单条调度拒绝直接改模型时跳过，不影响设置保存与其他调度同步。
    }
  }
}

// Save the intent first. After a lost receipt or a restart, look up the schedule
// before creating one. All local card operations already share the same queue.
async function syncCardSchedule(card, settings, mode, options) {
  var opts = options || {};
  var action = mode === true ? 'start' : mode === false ? 'stop' : mode;
  var prevPending = card.pending;
  var prevAction = card.scheduleAction;
  var prevManaged = card.managedFollow;
  var prevTargetSessionId = card.scheduleTargetSessionId;
  var dedicated = action === 'start' && Boolean(opts.dedicated);
  var committedTargetSessionId = false;
  card.pending = action === 'start' ? 'follow' : action;
  card.scheduleAction = action;
  card.managedFollow = true;
  if (!(await savePrCard(card))) {
    card.pending = prevPending;
    card.scheduleAction = prevAction;
    card.managedFollow = prevManaged;
    card.note = t('prSaveFailed');
    return;
  }
  var errorSource = action === 'stop' ? 'stop' : 'read';
  var resumeSent = false;
  var resumeReadBack = false;
  var ownedToResume = null;
  var pauseSent = false;
  var pauseReadBack = false;
  var ownedToPause = null;
  try {
    var repair = null;
    if (action === 'start') {
      if (opts.prefetchedError) throw opts.prefetchedError;
      var replacementRow = null;
      var replacementDefaults = null;
      if (opts.replaceRule) {
        // A switch is still the same follow-up. Keep its schedule ID so the
        // checker preserves registered waits and the host keeps its history.
        var replaceEnv = await cardFollowSkillEnv();
        var replacementRows = await schedulesForPr(card);
        var original = await prSchedule('schedule_get', { id: card.scheduleId });
        if (!original || original.id !== card.scheduleId || !['active', 'paused'].includes(original.status) ||
            replacementRows.length !== 1 || replacementRows[0].id !== original.id ||
            !isCardCreatedSchedule(original, card, replaceEnv, card.scheduleDefaults)) {
          errorSource = 'verify';
          card.pending = card.scheduleAction = null;
          throw new Error(t('prWakeRuleManual'));
        }
        await prSchedule('schedule_update', { id: original.id, preRunHook: {
          command: cardFollowCommand(replaceEnv.dir, followUrl(card), opts.replaceRule),
          timeoutMs: original.preRunHook.timeoutMs,
        } });
        replacementRow = original;
        replacementDefaults = card.scheduleDefaults;
      }
      var rows = replacementRow ? [replacementRow] : Array.isArray(opts.prefetchedRows) ? opts.prefetchedRows : await schedulesForPr(card);
      var requestedModel = prSettingsForAgent(effectivePrSettings(card, settings), true).follow_model;
      var usedTaskModelFallback = false;
      var createdId = null;
      var createdTargetSessionId = null;
      var createdDefaults = null;
      if (rows.length === 0) {
        var creationError;
        try {
          var createdResult = await createCardSchedule(card, settings, { dedicated: dedicated, createCallId: opts.createCallId });
          var created = createdResult && createdResult.created;
          createdId = created && typeof created.id === 'string' ? created.id : null;
          createdTargetSessionId = created && typeof created.targetSessionId === 'string' && created.targetSessionId
            ? created.targetSessionId
            : created && created.dedicatedSession && typeof created.dedicatedSession.sessionId === 'string' && created.dedicatedSession.sessionId
              ? created.dedicatedSession.sessionId
              : null;
          createdDefaults = createdId && createdResult.defaults ? createdResult.defaults : null;
          usedTaskModelFallback = Boolean(createdResult && createdResult.usedTaskModelFallback);
        } catch (err) { creationError = err; }
        rows = await schedulesForPr(card);
        if (!rows.length) {
          if (dedicated && creationError && creationError.dedicatedSessionUnsupported === true) {
            card.pending = prevPending;
            card.scheduleAction = prevAction;
            card.managedFollow = prevManaged;
            if (prevTargetSessionId === undefined) delete card.scheduleTargetSessionId;
            else card.scheduleTargetSessionId = prevTargetSessionId;
            clearCardScheduleError(card);
            clearLegacyScheduleNotice(card);
            card.note = deriveCardNote(card);
            await savePrCardRetry(card);
            return { dedicatedUnsupported: true };
          }
          errorSource = 'create';
          throw creationError || new Error('schedule_create');
        }
      }
      var expectedOwnerSessionId = (dedicated && createdId && createdTargetSessionId && createdTargetSessionId !== card.sessionId)
        ? createdTargetSessionId
        : prFollowOwnerSessionId(card);
      var otherRow = otherTaskFollowSchedule(rows, card.repo, card.pr.number, expectedOwnerSessionId);
      if (otherRow) {
        errorSource = 'read';
        var peerCandidates = [];
        try { peerCandidates = await listPrCardCandidates(card.repo, card.pr.number, card.head); } catch (_) {}
        var otherOwner = await resolveLiveOtherTaskOwner(card.repo, card.pr.number, card.sessionId, peerCandidates, card, {
          rows: rows, settings: settings, throwOnReadError: true,
        });
        if (otherOwner) {
          card.pending = card.scheduleAction = null;
          card.managedFollow = prevManaged;
          if (prevTargetSessionId === undefined) delete card.scheduleTargetSessionId;
          else card.scheduleTargetSessionId = prevTargetSessionId;
          card.followNotice = null;
          clearCardScheduleError(card);
          clearLegacyScheduleNotice(card);
          card.note = null;
          await savePrCardRetry(card);
          return { otherOwner: otherOwner };
        }
      }
      var row = rows.length === 1 && rows[0];
      if (dedicated && createdId && createdTargetSessionId && createdTargetSessionId !== card.sessionId &&
          row && row.id === createdId && row.targetSessionId === createdTargetSessionId) {
        card.scheduleTargetSessionId = createdTargetSessionId;
      }
      if (!ownedFollowSchedule(row, card) || !row.id || (row.status !== 'active' && row.status !== 'paused')) {
        card.pending = card.scheduleAction = null;
        errorSource = 'verify';
        throw new Error(ownershipErrorText(rows, card));
      }
      errorSource = 'read';
      var env = await cardFollowSkillEnv();
      var saved = await prSchedule('schedule_get', { id: row.id });
      if (!ownedFollowSchedule(saved, card) || (saved.status !== 'active' && saved.status !== 'paused') || saved.id !== row.id) {
        errorSource = 'verify';
        throw new Error('schedule_get');
      }
      var hook = exactFollowHook(saved, card, env);
      if (createdId === saved.id && env.pluginId && !hook?.plugin) throw new Error(t('prCheckPermission'));
      if (!hook) {
        card.pending = card.scheduleAction = null;
        if (isCustomPrHook(saved, card)) {
          await saveCustomPrHook(card, saved);
          return;
        }
        errorSource = 'verify';
        throw new Error(t('prScheduleHookUnknown'));
      }
      if (replacementRow && (hook.rule !== opts.replaceRule || hook.ruleFile)) {
        errorSource = 'verify';
        throw new Error(t('prWakeRuleManual'));
      }
      repair = saved.status === 'active' ? await resolveLegacyHookRepair(hook, saved) : null;
      card.scheduleId = row.id;
      if (saved.targetSessionId && saved.targetSessionId !== card.sessionId) {
        card.scheduleTargetSessionId = saved.targetSessionId;
        card.dedicatedFollowSource = true;
        committedTargetSessionId = true;
      } else {
        delete card.scheduleTargetSessionId;
        delete card.dedicatedFollowSource;
        committedTargetSessionId = true;
      }
      adoptPrHookRule(card, hook);
      syncCardScheduleDefaults(card, saved, env, replacementDefaults || (createdId === saved.id ? createdDefaults : null));
      card.followedEver = true;
      card.following = saved.status === 'active';
      card.scheduleStatus = card.following ? null : saved.status;
      card.followDeclined = false;
      card.followNotice = (card.following && (usedTaskModelFallback ||
        (requestedModel && requestedModel.model_agent_kind === 'acp' && !saved.modelAgentKind && !saved.model)))
        ? t('prFollowModelFallback')
        : null;
    } else if (action === 'resume') {
      errorSource = 'read';
      ownedToResume = await prSchedule('schedule_get', { id: card.scheduleId });
      if (!ownedToResume) {
        card.scheduleId = null;
        clearCardScheduleTarget(card, true);
        delete card.manualStop;
        delete card.manualStopOpen;
        delete card.scheduleDefaults;
        card.scheduleStatus = null;
        card.following = false;
        card.followNotice = null;
      } else {
        if (!ownedFollowSchedule(ownedToResume, card) || ownedToResume.id !== card.scheduleId) {
          card.following = false;
          card.legacyHookRepair = null;
          card.scheduleStatus = 'unverified';
          card.pending = card.scheduleAction = null;
          errorSource = 'verify';
          throw new Error(ownershipErrorText([ownedToResume], card));
        }
        errorSource = 'read';
        var resumeEnv = await cardFollowSkillEnv();
        var resumeHook = exactFollowHook(ownedToResume, card, resumeEnv);
        if (!resumeHook) {
          if (isCustomPrHook(ownedToResume, card)) {
            await saveCustomPrHook(card, ownedToResume);
            return;
          }
          card.following = false;
          card.legacyHookRepair = null;
          card.scheduleStatus = 'unverified';
          card.pending = card.scheduleAction = null;
          errorSource = 'verify';
          throw new Error(t('prScheduleHookUnknown'));
        }
        var finalSchedule = ownedToResume;
        if (ownedToResume.status === 'paused') {
          var plugin = await checkFollowAccess(card, resumeEnv);
          if (plugin && !resumeHook.plugin) {
            if (!isCardCreatedSchedule(ownedToResume, card, resumeEnv, card.scheduleDefaults)) throw new Error(t('prWakeRuleManual'));
            await prSchedule('schedule_update', { id: ownedToResume.id, preRunPlugin: plugin });
            var updated = await prSchedule('schedule_get', { id: ownedToResume.id });
            if (!updated || updated.status !== 'paused' || updated.id !== ownedToResume.id ||
                !isCardCreatedSchedule(updated, card, resumeEnv, card.scheduleDefaults) || !updated.preRunPlugin) throw new Error(t('prOwnershipUnknown'));
          }
          resumeSent = true;
          errorSource = 'read';
          await prSchedule('schedule_resume', { id: ownedToResume.id });
          finalSchedule = await prSchedule('schedule_get', { id: ownedToResume.id });
          resumeReadBack = true;
          if (!finalSchedule) {
            card.scheduleId = null;
            clearCardScheduleTarget(card, true);
            delete card.manualStop;
            delete card.manualStopOpen;
            delete card.scheduleDefaults;
            card.scheduleStatus = null;
            card.following = false;
            card.followNotice = null;
          } else if (!ownedFollowSchedule(finalSchedule, card) || finalSchedule.id !== ownedToResume.id) {
            card.following = false;
            card.legacyHookRepair = null;
            card.scheduleStatus = 'unverified';
            card.pending = card.scheduleAction = null;
            errorSource = 'verify';
            throw new Error(ownershipErrorText([finalSchedule], card));
          } else if (finalSchedule.status !== 'active') {
            card.following = false;
            card.legacyHookRepair = null;
            card.scheduleStatus = finalSchedule.status;
            card.pending = card.scheduleAction = null;
            errorSource = 'read';
            throw new Error('schedule_resume');
          }
        } else if (ownedToResume.status !== 'active') {
          card.following = false;
          card.legacyHookRepair = null;
          card.scheduleStatus = ownedToResume.status;
          card.pending = card.scheduleAction = null;
          errorSource = 'verify';
          throw new Error(ownedToResume.status || 'schedule_resume');
        }
        if (finalSchedule) {
          var finalHook = exactFollowHook(finalSchedule, card, resumeEnv);
          if (!finalHook) {
            if (isCustomPrHook(finalSchedule, card)) {
              await saveCustomPrHook(card, finalSchedule);
              return;
            }
            card.following = false;
            card.legacyHookRepair = null;
            card.scheduleStatus = 'unverified';
            card.pending = card.scheduleAction = null;
            errorSource = 'verify';
            throw new Error(t('prScheduleHookUnknown'));
          }
          repair = await resolveLegacyHookRepair(finalHook, finalSchedule);
          if (card.scheduleDefaults) syncCardScheduleDefaults(card, finalSchedule, resumeEnv, card.scheduleDefaults);
          card.following = true;
          card.followDeclined = false;
          card.scheduleStatus = null;
          card.followedEver = true;
          if (finalSchedule.modelAgentKind) card.followNotice = null;
        }
      }
    } else if (action === 'pause') {
      errorSource = 'read';
      // Read the approved skill dir BEFORE schedule_get so edits to ownership or
      // hook while waiting for the dir lookup are observed before pausing.
      var pauseEnv = await cardFollowSkillEnv();
      ownedToPause = await prSchedule('schedule_get', { id: card.scheduleId });
      if (!ownedToPause) {
        card.scheduleId = null;
        clearCardScheduleTarget(card, true);
        delete card.manualStop;
        delete card.manualStopOpen;
        delete card.scheduleDefaults;
        card.scheduleStatus = null;
        card.following = false;
        card.followNotice = null;
      } else {
        if (!ownedFollowSchedule(ownedToPause, card) || ownedToPause.id !== card.scheduleId) {
          card.following = false;
          card.legacyHookRepair = null;
          card.scheduleStatus = 'unverified';
          card.pending = card.scheduleAction = null;
          errorSource = 'verify';
          throw new Error(ownershipErrorText([ownedToPause], card));
        }
        if (!exactFollowHook(ownedToPause, card, pauseEnv)) {
          if (isCustomPrHook(ownedToPause, card)) {
            await saveCustomPrHook(card, ownedToPause);
            return;
          }
          card.following = false;
          card.legacyHookRepair = null;
          card.scheduleStatus = 'unverified';
          card.pending = card.scheduleAction = null;
          errorSource = 'verify';
          throw new Error(t('prScheduleHookUnknown'));
        }
        var finalPaused = ownedToPause;
        if (ownedToPause.status === 'active') {
          pauseSent = true;
          errorSource = 'stop';
          await prSchedule('schedule_pause', { id: ownedToPause.id });
          finalPaused = await prSchedule('schedule_get', { id: ownedToPause.id });
          pauseReadBack = true;
          if (!finalPaused) {
            card.scheduleId = null;
            clearCardScheduleTarget(card, true);
            delete card.manualStop;
            delete card.manualStopOpen;
            delete card.scheduleDefaults;
            card.scheduleStatus = null;
            card.following = false;
            card.followNotice = null;
          } else if (!ownedFollowSchedule(finalPaused, card) || finalPaused.id !== ownedToPause.id) {
            card.following = false;
            card.legacyHookRepair = null;
            card.scheduleStatus = 'unverified';
            card.pending = card.scheduleAction = null;
            errorSource = 'verify';
            throw new Error(ownershipErrorText([finalPaused], card));
          } else if (finalPaused.status !== 'paused') {
            card.following = false;
            card.legacyHookRepair = null;
            card.scheduleStatus = 'unverified';
            card.pending = card.scheduleAction = null;
            errorSource = 'stop';
            throw new Error('schedule_pause');
          }
        } else if (ownedToPause.status !== 'paused') {
          card.following = false;
          card.legacyHookRepair = null;
          card.scheduleStatus = ownedToPause.status;
          card.pending = card.scheduleAction = null;
          errorSource = 'verify';
          throw new Error(ownedToPause.status || 'schedule_pause');
        }
        if (finalPaused) {
          if (card.scheduleDefaults) syncCardScheduleDefaults(card, finalPaused, pauseEnv, card.scheduleDefaults);
          card.following = false;
          card.followDeclined = true;
          card.scheduleStatus = 'paused';
          card.followNotice = null;
          delete card.manualStop;
          delete card.manualStopOpen;
        }
      }
    } else {
      errorSource = 'read';
      // Read the approved skill dir BEFORE the final schedule_get so edits to
      // ownership or hook while waiting for the dir lookup are observed before delete.
      var stopEnv = await cardFollowSkillEnv();
      var owned = await prSchedule('schedule_get', { id: card.scheduleId });
      if (owned) {
        if (!ownedFollowSchedule(owned, card) || owned.id !== card.scheduleId) {
          errorSource = 'verify';
          throw new Error(ownershipErrorText([owned], card));
        }
        if (!exactFollowHook(owned, card, stopEnv)) {
          if (isCustomPrHook(owned, card)) {
            await saveCustomPrHook(card, owned);
            return;
          }
          errorSource = 'verify';
          throw new Error(t('prScheduleHookUnknown'));
        }
        errorSource = 'stop';
        await prSchedule('schedule_delete', { id: owned.id });
        if (await prSchedule('schedule_get', { id: owned.id })) throw new Error('schedule_delete');
      }
      card.scheduleId = null;
      clearCardScheduleTarget(card, true);
      delete card.manualStop;
      delete card.manualStopOpen;
      delete card.scheduleDefaults;
      card.scheduleStatus = null;
      card.followNotice = null;
      card.following = false;
      card.followDeclined = true;
    }
    card.pending = card.scheduleAction = null;
    clearCardScheduleError(card);
    clearLegacyScheduleNotice(card);
    card.legacyHookRepair = repair;
    card.note = deriveCardNote(card);
  } catch (err) {
    if (action === 'start' && !committedTargetSessionId) {
      if (prevTargetSessionId === undefined) delete card.scheduleTargetSessionId;
      else card.scheduleTargetSessionId = prevTargetSessionId;
    }
    setCardScheduleError(card, String(err.message || err).slice(0, 160), errorSource);
    card.note = card.scheduleError;
    card.followNotice = null;
    if ((action === 'stop' || action === 'pause') && card.scheduleId) {
      card.following = false;
      card.scheduleStatus = 'unverified';
    }
    if ((action === 'stop' || action === 'pause') && (errorSource === 'read' || errorSource === 'verify')) {
      // Before any write runs (read/verify failure), clear the in-flight state
      // so the card does not stay stuck spinning and read errors remain retryable.
      card.pending = card.scheduleAction = null;
    } else {
      // A confirmed absence releases the reservation. An unreadable scheduler
      // keeps it until a refresh reconciles the operation.
      try {
        if (action === 'resume') {
          if (!resumeSent) {
            if (ownedToResume && ownedToResume.status === 'active') {
              card.following = false;
              card.legacyHookRepair = null;
              card.scheduleStatus = 'unverified';
            } else if (errorSource !== 'verify' && (ownedToResume ? ownedToResume.status === 'paused' : card.scheduleStatus === 'paused')) {
              card.following = false;
              card.legacyHookRepair = null;
              card.scheduleStatus = 'paused';
              clearCardScheduleError(card);
            }
            card.pending = card.scheduleAction = null;
          } else if (!resumeReadBack) {
            var afterResume = await prSchedule('schedule_get', { id: card.scheduleId });
            if (!afterResume) {
              card.scheduleId = null;
              clearCardScheduleTarget(card, true);
              delete card.manualStop;
              delete card.manualStopOpen;
              delete card.scheduleDefaults;
              card.scheduleStatus = null;
              card.following = false;
              card.legacyHookRepair = null;
              card.pending = card.scheduleAction = null;
              clearCardScheduleError(card);
              clearLegacyScheduleNotice(card);
              card.note = null;
            } else if (ownedFollowSchedule(afterResume, card) && afterResume.id === card.scheduleId) {
              if (afterResume.status === 'active') {
                var afterEnv;
                try { afterEnv = await cardFollowSkillEnv(); } catch (_) {}
                var afterHook = exactFollowHook(afterResume, card, afterEnv);
                if (!afterHook) {
                  card.following = false;
                  card.legacyHookRepair = null;
                  card.scheduleStatus = 'unverified';
                  if (afterEnv) {
                    if (isCustomPrHook(afterResume, card)) setCustomPrHook(card, afterResume);
                    else setCardScheduleError(card, t('prScheduleHookUnknown'), 'verify');
                    card.note = card.scheduleError;
                  }
                  card.pending = card.scheduleAction = null;
                } else {
                  card.following = true;
                  card.followDeclined = false;
                  card.scheduleStatus = null;
                  card.pending = card.scheduleAction = null;
                  card.followedEver = true;
                  clearCardScheduleError(card);
                  clearLegacyScheduleNotice(card);
                  card.legacyHookRepair = await resolveLegacyHookRepair(afterHook, afterResume);
                  if (card.scheduleDefaults) syncCardScheduleDefaults(card, afterResume, afterEnv, card.scheduleDefaults);
                  card.note = null;
                }
              } else if (afterResume.status === 'paused') {
                card.following = false;
                card.legacyHookRepair = null;
                card.scheduleStatus = 'paused';
                card.pending = card.scheduleAction = null;
                clearCardScheduleError(card);
              } else {
                card.following = false;
                card.legacyHookRepair = null;
                card.scheduleStatus = afterResume.status;
                card.pending = card.scheduleAction = null;
              }
            } else {
              card.following = false;
              card.legacyHookRepair = null;
              card.scheduleStatus = 'unverified';
              card.pending = card.scheduleAction = null;
              setCardScheduleError(card, ownershipErrorText([afterResume], card), 'verify');
              card.note = card.scheduleError;
            }
          }
        } else if (action === 'pause') {
          if (pauseSent && !pauseReadBack) {
            var afterPause = await prSchedule('schedule_get', { id: card.scheduleId });
            if (!afterPause) {
              card.scheduleId = null;
              clearCardScheduleTarget(card, true);
              delete card.manualStop;
              delete card.manualStopOpen;
              delete card.scheduleDefaults;
              card.scheduleStatus = null;
              card.following = false;
              card.legacyHookRepair = null;
              card.pending = card.scheduleAction = null;
              clearCardScheduleError(card);
              clearLegacyScheduleNotice(card);
              card.note = null;
            } else if (ownedFollowSchedule(afterPause, card) && afterPause.id === card.scheduleId) {
              if (afterPause.status === 'paused') {
                card.following = false;
                card.followDeclined = true;
                card.legacyHookRepair = null;
                card.scheduleStatus = 'paused';
                card.pending = card.scheduleAction = null;
                delete card.manualStop;
                delete card.manualStopOpen;
                clearCardScheduleError(card);
                clearLegacyScheduleNotice(card);
                card.note = null;
              } else if (afterPause.status === 'active') {
                card.following = false;
                card.scheduleStatus = 'unverified';
                card.pending = card.scheduleAction = null;
              } else {
                card.following = false;
                card.legacyHookRepair = null;
                card.scheduleStatus = afterPause.status;
                card.pending = card.scheduleAction = null;
              }
            } else {
              card.following = false;
              card.legacyHookRepair = null;
              card.scheduleStatus = 'unverified';
              card.pending = card.scheduleAction = null;
              setCardScheduleError(card, ownershipErrorText([afterPause], card), 'verify');
              card.note = card.scheduleError;
            }
          } else {
            card.pending = card.scheduleAction = null;
          }
        } else {
          var remaining = await schedulesForPr(card);
          var ownerSid = prFollowOwnerSessionId(card);
          if (action === 'start' && !remaining.some(function (s) { return s.targetSessionId === ownerSid; })) {
            card.pending = card.scheduleAction = null;
          }
          if (action === 'stop' && remaining.some(function (s) { return s.id === card.scheduleId; })) {
            card.pending = card.scheduleAction = null;
          }
        }
      } catch (_) {}
    }
  }
  await savePrCardRetry(card);
}

/* ── Unconfirmed follow claims ──
 * A follow click handed to the agent waits for it to claim; a claim (claim_follow) grants it permission to create
 * the schedule and report following=true. A hand-off nobody answers must not spin "starting to follow" forever or
 * keep other tasks out, so it is released after the deadline when no schedule exists. A granted claim is never
 * released by time (the generic scheduler cannot check who holds it); a running schedule is adopted for both.
 * Card-managed starts (scheduleAction) are reconciled by syncCardSchedule instead. */
var PR_CLAIM_TTL = 10 * 60 * 1000;
var PR_CLAIM_RETRY = 5 * 60 * 1000;
var prClaimTimers = Object.create(null);

function prClaimWaiting(card) {
  return !!card && !card.alias && card.pending === 'follow' && !card.scheduleAction && !card.following && !card.scheduleId;
}

function prResumeWaiting(card) {
  return !!card && !card.alias && card.pending === 'resume' && !card.scheduleAction && !card.following && !!card.scheduleId;
}

function legacyPauseWaiting(card) {
  return !!card && !card.alias && card.pending === 'pause' && !card.scheduleAction;
}

function prPendingTimed(card) {
  return prClaimWaiting(card) || prResumeWaiting(card) || legacyPauseWaiting(card);
}

/** Listing schedules needs only the host tool bridge (creating one also needs the node worker). */
function hasSchedulerQuery() {
  return !!(cindy.host && typeof cindy.host.call === 'function');
}

function prClaimExpired(card) {
  return typeof card.claimedAt === 'number' && Date.now() - card.claimedAt >= PR_CLAIM_TTL;
}

function prClaimMinutes() {
  return { minutes: Math.round(PR_CLAIM_TTL / 60000) };
}

/** Starts (or restarts) the claim clock. Call wherever a claim sets or re-asserts pending 'follow' or 'resume'. */
function stampPrClaim(card) {
  if (prPendingTimed(card)) card.claimedAt = Date.now();
}

/**
 * Settle an expired, unconfirmed claim or old-host resume handoff. Returns 'following' when a running schedule of this
 * task was found and reconciled; 'kept' when such a schedule could not be confirmed; 'released' for an unanswered
 * follow hand-off when the scheduler confirmed no schedule; 'settled' for an expired old-host resume handoff;
 * 'stamped' for a record saved before claims were timed; or null when nothing changed.
 */
async function expirePrClaim(card, now) {
  if (legacyPauseWaiting(card)) {
    if (typeof card.claimedAt !== 'number') { card.claimedAt = now; return 'stamped'; }
    if (now - card.claimedAt < PR_CLAIM_TTL) return null;
    if (hasCardScheduler() && !card.scheduleId) {
      await reconcileLegacyFollow(card, null, false, true, false);
    } else {
      card.pending = null;
      card.following = false;
      card.scheduleStatus = 'unverified';
      card.managedFollow = true;
      setCardScheduleError(card, t('prHandoffUnknown'), 'read');
      card.note = deriveCardNote(card);
    }
    delete card.claimedAt;
    return 'settled';
  }
  if (prResumeWaiting(card)) {
    if (typeof card.claimedAt !== 'number') { card.claimedAt = now; return 'stamped'; }
    if (now - card.claimedAt < PR_CLAIM_TTL) return null;
    card.pending = null;
    delete card.claimedAt;
    if (hasCardScheduler()) {
      try {
        var live = await prSchedule('schedule_get', { id: card.scheduleId });
        await reconcileBoundSchedule(card, live, { verifyHook: true });
      } catch (err) {
        card.following = false;
        card.legacyHookRepair = null;
        card.scheduleStatus = 'unverified';
        setCardScheduleError(card, String(err && err.message || err).slice(0, 160), 'read');
      }
    } else if (hasSchedulerQuery()) {
      try {
        var queried = await prSchedule('schedule_get', { id: card.scheduleId });
        if (!queried) {
          card.following = false;
          card.scheduleStatus = null;
          card.scheduleId = null;
          delete card.manualStop;
          delete card.manualStopOpen;
          delete card.scheduleDefaults;
          clearCardScheduleError(card);
          clearLegacyScheduleNotice(card);
        } else if (ownedFollowSchedule(queried, card) && queried.id === card.scheduleId && queried.status === 'paused') {
          card.following = false;
          card.scheduleStatus = 'paused';
          clearCardScheduleError(card);
        } else {
          card.following = false;
          card.legacyHookRepair = null;
          card.scheduleStatus = 'unverified';
          setCardScheduleError(card,
            ownedFollowSchedule(queried, card) && queried.id === card.scheduleId ? t('prScheduleHookUnknown') : ownershipErrorText([queried], card),
            'verify');
        }
      } catch (err) {
        card.following = false;
        card.legacyHookRepair = null;
        card.scheduleStatus = 'unverified';
        setCardScheduleError(card, String(err && err.message || err).slice(0, 160), 'read');
      }
    } else {
      card.following = false;
      card.legacyHookRepair = null;
      card.scheduleStatus = 'unverified';
      setCardScheduleError(card, t('prHandoffUnknown'), 'read');
    }
    card.note = deriveCardNote(card);
    return 'settled';
  }
  if (!prClaimWaiting(card)) return null;
  if (typeof card.claimedAt !== 'number') { card.claimedAt = now; return 'stamped'; }
  if (now - card.claimedAt < PR_CLAIM_TTL) return null;
  // Only a hand-off the task never answered may be released: no permission was granted, so any later claim is
  // checked again. A granted claim (or a record from before claims were marked, whose permission is unknown) lets
  // the task call the generic scheduler at any time, which no release can revoke: it stays until the task reports
  // or returns it, and a running schedule is still adopted.
  var mayRelease = prClaimReleasable(card);
  if (card.stage === 'open' && card.pr) {
    if (!hasSchedulerQuery()) return null;
    var rows;
    var reported = card.claimReported === true;
    try { rows = await schedulesForPr(card, reported); } catch (_) { return null; }
    var mine = rows.filter(function (row) { return row.targetSessionId === card.sessionId; });
    if (mine.some(function (row) { return ownedFollowSchedule(row, card) && row.status === 'active'; })) {
      // Adopt it through the same verification as any unreported follow-up (ownership, the exact hook, the repair
      // hint for an old launch command), tried on a copy. Only a result that still reserves the PR is taken: a
      // running schedule that cannot be confirmed (another Skill directory, several schedules) keeps the claim,
      // so no other task can start a second follow-up while it runs.
      var probe = JSON.parse(JSON.stringify(card));
      probe.pending = null;
      delete probe.claimedAt;
      await reconcileLegacyFollow(probe, null, false, undefined, false, reported ? rows : undefined, reported);
      if (!prFollowActive(probe)) {
        var reason = probe.scheduleError || null;
        if (card.note === reason) return null;
        card.note = reason;
        return 'kept';
      }
      Object.keys(card).forEach(function (key) { if (!(key in probe)) delete card[key]; });
      Object.assign(card, probe);
      return 'following';
    }
    // A paused or unrecognised schedule for this task is not ours to judge: keep the reservation.
    if (mine.length) return null;
  }
  if (!mayRelease) return null;
  card.pending = null;
  delete card.claimedAt;
  delete card.claimKind;
  if (card.claimReported) clearCardScheduleError(card);
  delete card.claimReported;
  card.note = t('prClaimExpired', prClaimMinutes());
  return 'released';
}

/** Runs inside enqueuePr. Saves and redraws a settled claim; keeps the clock running while it still waits. */
async function settlePrClaim(card) {
  var outcome = await expirePrClaim(card, Date.now());
  if (outcome && !(await savePrCardRetry(card))) {
    armPrClaimTimer(card.id, PR_CLAIM_RETRY);
    return null;
  }
  // A granted claim stays until the task reports; one check at the deadline is enough (ordinary refreshes still
  // adopt a schedule). An unanswered hand-off keeps being checked until it can be released.
  if (prPendingTimed(card) && prClaimRearm(card)) armPrClaimTimer(card.id, prClaimDelay(card));
  if (outcome) await sendPrCard(card, await readPrSettings(), null);
  return outcome;
}

function prClaimReleasable(card) {
  return card.claimKind === 'handoff';
}

function prClaimRearm(card) {
  if (prResumeWaiting(card) || legacyPauseWaiting(card)) return true;
  return (prClaimReleasable(card) && hasSchedulerQuery()) || !prClaimExpired(card);
}

function prClaimDelay(card) {
  if (typeof card.claimedAt !== 'number') return 0;
  var remaining = card.claimedAt + PR_CLAIM_TTL - Date.now();
  return remaining > 0 ? remaining : ((prResumeWaiting(card) || legacyPauseWaiting(card)) ? 0 : PR_CLAIM_RETRY);
}

function armPrClaimTimer(id, delay) {
  if (prClaimTimers[id]) clearTimeout(prClaimTimers[id]);
  prClaimTimers[id] = setTimeout(function () {
    delete prClaimTimers[id];
    enqueuePr(async function () {
      await ensureLocale();
      var current = await readPrCard(id);
      if (current && current.id === id && prPendingTimed(current)) await settlePrClaim(current);
    }, 'card', { background: true }).catch(function () {});
  }, delay);
}

var PR_REFRESH_MIN_DELAY = 5 * 1000;
var PR_REFRESH_BUFFER_MS = 2 * 1000;
var PR_REFRESH_TRANSIENT_RETRY_LIMIT = 3;
var prRefreshTimers = Object.create(null);

function clearPrRefreshTimer(id) {
  if (prRefreshTimers[id]) {
    clearTimeout(prRefreshTimers[id]);
    delete prRefreshTimers[id];
  }
}

function recordPrStatusRetry(card, status) {
  var recovering = card.stage === 'unverified' || card.rateLimitResetAt > 0;
  var now = Date.now();
  // Preserve the persisted timer timestamp used by existing cards.
  card.rateLimitResetAt = null;
  if (card.stage !== 'open' && card.stage !== 'unverified') {
    delete card.statusRetryCount;
  } else if (status.retryAt > now) {
    card.rateLimitResetAt = status.retryAt;
  } else if (status.retryable && recovering) {
    var count = card.statusRetryCount || 0;
    if (count < PR_REFRESH_TRANSIENT_RETRY_LIMIT) {
      card.rateLimitResetAt = now + DEFAULT_RL_BACKOFF_MS * Math.pow(2, count);
      card.statusRetryCount = count + 1;
    }
  } else {
    delete card.statusRetryCount;
  }
}

function syncPrRefreshTimer(card) {
  if (card.pr && (card.stage === 'open' || card.stage === 'unverified') && card.rateLimitResetAt > 0) {
    armPrRefreshTimer(card.id, card.rateLimitResetAt);
  } else {
    clearPrRefreshTimer(card.id);
  }
}

function canAutoFollowPublishedPr(card) {
  return !card.pr.draft && !card.followDeclined && !card.following &&
    !card.followedEver && !card.scheduleId && !card.pending;
}

function shouldDecouplePrFollow(card, eff) {
  return Boolean(eff && eff.independentFollow && (card.publishedHere || (card.overrides && card.overrides.independentFollow === true)));
}

function buildFollowHandoffPayload(card, reason, otherActivePrSchedules) {
  var payload = {
    recommended: true,
    reason: reason,
    pr_url: card.pr.url,
    repo: card.repo,
    pr_number: card.pr.number,
    title: prTaskTitle(card),
  };
  if (card.followRule) payload.follow_rule = card.followRule;
  if (otherActivePrSchedules > 0) payload.active_session_pr_schedules = otherActivePrSchedules;
  return payload;
}

async function planPublishedPrFollow(card, settings, goalActive) {
  var eff = effectivePrSettings(card, settings);
  if (eff.independentFollow) return { reason: 'setting' };
  if (goalActive) return { reason: 'goal_active' };
  if (!card.sessionId || !hasSchedulerQuery()) return {};
  try {
    var scan = await fetchSessionAndPrSchedules(card.sessionId, followUrl(card));
    if (!scan.prRows.length && scan.otherActivePrSchedules > 0) {
      return { reason: 'multi_pr_session', otherActivePrSchedules: scan.otherActivePrSchedules };
    }
    return { prefetchedRows: scan.prRows };
  } catch (err) {
    return { prefetchedError: err };
  }
}

function armPrRefreshTimer(id, resetAt) {
  clearPrRefreshTimer(id);
  var target = Number(resetAt);
  if (!Number.isFinite(target) || target <= 0) return;
  var delay = Math.max(PR_REFRESH_MIN_DELAY, Math.min(MAX_RL_BACKOFF_MS, target - Date.now() + PR_REFRESH_BUFFER_MS));
  var timer = setTimeout(function () {
    delete prRefreshTimers[id];
    enqueuePr(async function () {
      await ensureLocale();
      var current = await readPrCard(id);
      if (!current || current.id !== id || !current.pr) return;
      if ((current.stage !== 'open' && current.stage !== 'unverified') || !current.rateLimitResetAt) return;
      if (current.rateLimitResetAt > Date.now()) {
        syncPrRefreshTimer(current);
        return;
      }
      await refreshDegradedPrCard(current, await readPrSettings());
    }, 'card', { background: true }).catch(function () {});
  }, delay);
  if (timer && typeof timer.unref === 'function') timer.unref();
  prRefreshTimers[id] = timer;
}

async function refreshDegradedPrCard(card, settings, click) {
  var fresh;
  try { fresh = await fetchPrStatus(card.repo, card.pr.number, click && click.spawnCallId, { bypassBackoff: Boolean(click), freshMergePolicy: Boolean(click) }); }
  catch (err) { fresh = { err: String(err && err.message || err), retryable: true }; }
  var handoffPlan = null;
  var policyNote = null;
  updatePrMergeStatus(card, fresh);
  if (fresh.pr) card.stage = card.pr.state;
  recordPrStatusRetry(card, fresh);
  if (!fresh.pr) {
    card.statusError = fresh.err || 'status';
    card.statusNote = fresh.rateLimited
      ? formatRateLimitNote(fresh.retryAt)
      : t('prFetchFailed', { detail: card.statusError });
  } else {
    card.readyUncertain = false;
    card.statusError = null;
    card.statusNote = fresh.degradedNote || null;
    if (card.stage !== 'open') {
      card.pending = null;
      delete card.publishPending;
      delete card.publishGoalActive;
      if (card.stage === 'merged' || card.stage === 'closed') await settleTerminalCardSchedule(card);
    } else if (!(await syncPendingAutoMergeDenial(card))) {
      // Leave publication pending so a refresh can retry before following.
      policyNote = t('prAutoMergeFailed');
    } else if (card.publishPending && !settings.unreadable) {
      var eff = effectivePrSettings(card, settings);
      var wantsFollow = eff.autoFollow && canAutoFollowPublishedPr(card);
      var prevGoalActive = card.publishGoalActive;
      var plan = wantsFollow ? await planPublishedPrFollow(card, settings, prevGoalActive) : {};
      if (wantsFollow && !hasCardScheduler()) {
        // A timer has no click token. Leave publication pending so the Follow
        // button or a tool refresh can hand off without binding the source task.
        handoffPlan = plan;
      } else {
        delete card.publishPending;
        delete card.publishGoalActive;
        card.settingsApplied = true;
        card.publishedHere = true;
        card.publishFixAuth = true;
        if (wantsFollow) {
          var syncOpts = plan.reason ? Object.assign({}, plan, { dedicated: true }) : plan;
          var result = await syncCardSchedule(card, settings, 'start', syncOpts);
          if (result && result.otherOwner) {
            await deliverPrCard(card, settings, null, result.otherOwner);
            return;
          }
          if (result && result.dedicatedUnsupported) {
            card.publishPending = true;
            if (prevGoalActive) card.publishGoalActive = true;
            handoffPlan = plan;
          }
        }
      }
    }
  }
  card.note = deriveCardNote(card, policyNote);
  if (await savePrCardRetry(card)) {
    syncPrRefreshTimer(card);
    if (click && handoffPlan) {
      var handoff = await handOffPr(card, 'pr:follow', settings, Object.assign({}, click, {
        afterRecovery: true,
        independentRecovery: Boolean(handoffPlan.reason),
      }));
      if (handoff.unknown) card.note = t('prHandoffUnknown');
      else if (!handoff.ok) card.note = t('prHandoffFailed');
    }
    await sendPrCard(card, settings, null);
  }
}

// Manual discovery and bundled Skills are separate host surfaces. Keep the recovery
// route in tool receipts and click handoffs, where an agent without the Skill can see it.
function prFollowWorkflow() {
  return {
    skill: 'pr',
    entry: 'skills/pr/SKILL.md',
    checker: 'skills/pr/scripts/pr-heartbeat-gate.mjs',
    read: t('prFollowWorkflowRead'),
    on_manual_failure: t('prFollowWorkflowFallback'),
  };
}

async function prCardTool(args, callId, fromLegacyStop) {
  var a = args && typeof args === 'object' ? args : {};
  var sessionId = a.session_context && a.session_context.session_id;
  if (typeof sessionId !== 'string' || !sessionId) return fail(t('prOwnershipUnknown'));
  if (a.follow_rule !== undefined && !PR_FOLLOW_RULES.includes(a.follow_rule)) return fail(t('prWakeRuleManual'));
  var repo = prText(a.repo);
  if (repo && !PR_REPO_RE.test(repo)) return fail(t('prNeedRepo'));
  var cardId = a.card_id !== undefined && a.card_id !== null && a.card_id !== '' ? String(a.card_id) : '';
  if (cardId && !PR_CARD_ID_RE.test(cardId)) return fail(t('prBadCardId'));
  var explicitWorkingDir = '';
  if (a.working_dir !== undefined && a.working_dir !== null && a.working_dir !== '') {
    if (!isLocalAbsolutePathInput(a.working_dir)) return fail(t('prBadWorkingDir'));
    explicitWorkingDir = a.working_dir.trim();
  }
  var sessionCtx = a.session_context && typeof a.session_context === 'object' ? a.session_context : null;

  var notes = [];
  var card = cardId ? await readPrCard(cardId) : null;
  if (cardId && !card) notes.push(t('prCardNotFound'));
  var updating = Boolean(card);
  var ref = null;
  if (a.pr !== undefined && a.pr !== null && a.pr !== '') {
    // 只给编号时,仓库取参数或卡片上记的那个。
    ref = parsePrRef(a.pr, repo || (card ? card.repo : ''));
    if (!ref) return fail(t('prBadPr'));
  }
  // A saved PR card's identity is immutable, including refreshes that pass
  // only repo. Validate before even looking up another task's ownership.
  if (card && card.pr) {
    var savedRepo = card.repo.toLowerCase();
    if ((repo && repo.toLowerCase() !== savedRepo) ||
        (ref && (ref.repo.toLowerCase() !== savedRepo || ref.number !== card.pr.number)))
      return fail(t('prBadCardId'));
    ref = { repo: card.repo, number: card.pr.number };
    repo = card.repo;
  }
  if (card && card.sessionId && card.sessionId !== sessionId) {
    if (!ref && card.pr) ref = { repo: card.repo, number: card.pr.number };
    if (!repo) repo = card.repo;
    card = null;
    updating = false;
  }
  if (card && ref && card.pr && (card.repo.toLowerCase() !== ref.repo.toLowerCase() || card.pr.number !== ref.number)) {
    return fail(t('prBadCardId'));
  }
  var targetRepo = ref ? ref.repo : repo || (card && card.repo) || '';
  var targetNumber = ref ? ref.number : card && card.pr ? card.pr.number : null;
  var targetHead = prText(a.head) || (card && card.head);
  var stateOp = a.claim_follow === true || typeof a.following === 'boolean';
  var pendingCreate = prPendingCreates[0];
  var snapshot = pendingCreate ? await syncPrCardDir({ strict: true }) : null;
  var candidates = targetRepo ? await listPrCardCandidates(targetRepo, targetNumber, targetHead, snapshot) : [];
  if (pendingCreate && !independentPrCard(snapshot, candidates, pendingCreate, sessionId, callId)) {
    return PR_WAIT_FOR_EXCLUSIVE;
  }
  var owner = selectPrCardOwner(candidates, card && card.id, sessionId, false);
  // Another task's claim that was never confirmed must not keep this task out.
  if (owner && owner.sessionId && owner.sessionId !== sessionId && prClaimWaiting(owner) &&
      await settlePrClaim(owner) && !prFollowActive(owner)) {
    candidates = targetRepo ? await listPrCardCandidates(targetRepo, targetNumber, targetHead) : [];
    owner = selectPrCardOwner(candidates, card && card.id, sessionId, false);
  }
  // A peer card whose bound schedule was deleted, expired, or rebound away
  // (e.g. after its original task was deleted) must not keep this task locked out.
  var reboundFromPeer = null;
  var reconciledPeerIds = Object.create(null);
  while (owner && owner.sessionId && owner.sessionId !== sessionId &&
         owner.scheduleTargetSessionId !== sessionId &&
         owner.scheduleId && !owner.scheduleAction && !reconciledPeerIds[owner.id]) {
    reconciledPeerIds[owner.id] = true;
    var peerCheck = await reconcileStalePeerOwner(owner, sessionId, null);
    if (!peerCheck) break;
    if (peerCheck.kind === 'unverified') {
      owner = peerCheck.owner;
      break;
    }
    if (peerCheck.kind === 'rebound-to-self') {
      reboundFromPeer = peerCheck;
      break;
    }
    candidates = targetRepo ? await listPrCardCandidates(targetRepo, targetNumber, targetHead) : [];
    owner = selectPrCardOwner(candidates, card && card.id, sessionId, false);
    if (owner && owner.sessionId && owner.sessionId !== sessionId && prClaimWaiting(owner) &&
        await settlePrClaim(owner) && !prFollowActive(owner)) {
      candidates = targetRepo ? await listPrCardCandidates(targetRepo, targetNumber, targetHead) : [];
      owner = selectPrCardOwner(candidates, card && card.id, sessionId, false);
    }
  }
  var hasPeerCard = candidates.some(function (c) { return c.sessionId && c.sessionId !== sessionId; });
  var checkedLiveOwner = false;
  if ((!owner || !prFollowActive(owner)) && targetRepo && targetNumber &&
      (hasPeerCard || a.claim_follow === true ||
       (owner && owner.sessionId === sessionId && Boolean(owner.scheduleError) && !isPreservedCreateError(owner)))) {
    checkedLiveOwner = true;
    var earlyLiveOwner = await resolveLiveOtherTaskOwner(targetRepo, targetNumber, sessionId, candidates, owner || card);
    if (earlyLiveOwner) owner = earlyLiveOwner;
  }
  // A claim must also respect a follow-up already running on another computer.
  if (a.claim_follow === true && targetRepo && targetNumber && !(card && card.scheduleId) &&
      (!owner || (owner.sessionId === sessionId && !prFollowActive(owner) && !owner.scheduleId))) {
    var claimRemoteOwner = await findRemoteFollowOwner(targetRepo, targetNumber, PR_REMOTE_OWNER_ACTION_AGE_MS);
    if (claimRemoteOwner) owner = claimRemoteOwner;
  }
  var adoptedFromProxy = null;
  if (owner) {
    if (!owner.sessionId && (!card || card.id !== owner.id)) return fail(t('prOwnershipUnknown'));
    if (owner.sessionId && owner.sessionId !== sessionId && (owner.scheduleTargetSessionId === sessionId || reboundFromPeer)) {
      // Dedicated follow-up task waking up for the first time (or a task taking over
      // a rebound schedule) adopts the peer card's bound schedule and preferences
      // cleanly, clearing the stale peer card after this task's card is saved.
      var isProxyHandoff = owner.scheduleTargetSessionId === sessionId;
      adoptedFromProxy = owner;
      var localForAdopt = card || selectPrCardOwner(candidates, null, sessionId, true);
      card = localForAdopt || newPrCard(callId, targetRepo || owner.repo);
      updating = Boolean(localForAdopt);
      card.sessionId = sessionId;
      card.repo = owner.repo;
      if (owner.pr) card.pr = owner.pr;
      if (owner.stage) card.stage = owner.stage;
      if (owner.head) card.head = owner.head;
      if (owner.base) card.base = owner.base;
      card.settingsApplied = true;
      if (isProxyHandoff) {
        card.publishedHere = true;
        if (owner.publishFixAuth === true) card.publishFixAuth = true;
        else delete card.publishFixAuth;
        card.renamed = true;
        card.scheduleId = owner.scheduleId;
        card.scheduleStatus = owner.scheduleStatus || null;
        card.following = Boolean(owner.following);
      } else {
        card.scheduleId = reboundFromPeer.live.id;
        card.following = reboundFromPeer.live.status === 'active';
        card.scheduleStatus = card.following ? null : reboundFromPeer.live.status;
      }
      card.followedEver = true;
      card.managedFollow = Boolean(owner.managedFollow);
      delete card.manualStop;
      delete card.manualStopOpen;
      if (owner.scheduleDefaults && !card.scheduleDefaults) card.scheduleDefaults = Object.assign({}, owner.scheduleDefaults);
      if (owner.followNotice) card.followNotice = owner.followNotice;
      if (owner.autoMerge && !card.autoMerge) card.autoMerge = Object.assign({}, owner.autoMerge);
      if (owner.overrides && !card.overrides) card.overrides = JSON.parse(JSON.stringify(owner.overrides));
      delete card.scheduleTargetSessionId;
      delete card.dedicatedFollowSource;
      delete card.workingDir;
      delete card.sourceWorkdir;
    } else if (owner.sessionId && owner.sessionId !== sessionId) {
      // Reuse a local card even when a different task currently holds the follow-up.
      var local = card || selectPrCardOwner(candidates, null, sessionId, true);
      syncCardWorkspaceContext(local, sessionCtx, explicitWorkingDir, fromLegacyStop);
      return prOtherTask(owner, callId, sessionId, local, a.to_latest === true, stateOp);
    } else {
      card = owner;
      updating = true;
    }
  }
  if (card && !card.pr && ref && card.repo.toLowerCase() !== ref.repo.toLowerCase()) return fail(t('prBadCardId'));
  if (!card) {
    if (!repo && !ref) return fail(t('prNeedRepo'));
    if (!ref && !prText(a.head)) return fail(t('prNeedHead'));
    card = newPrCard(callId, repo);
    if (ref && a.published !== true) card.settingsApplied = true;
  }
  // A dispatcher may already have an ask card. Show the PR there while the
  // dedicated task handles publication preferences and owns the schedule.
  if (ref && a.published === false) card.settingsApplied = true;
  card.sessionId = sessionId;
  if (ref) card.repo = ref.repo;
  else if (repo) card.repo = repo;
  if (prText(a.head)) card.head = prText(a.head);
  if (prText(a.base)) card.base = prText(a.base);
  if (a.commits !== undefined) card.commits = prCount(a.commits);
  if (a.files !== undefined) card.files = prFiles(a.files);
  if (a.files_total !== undefined) card.filesTotal = prCount(a.files_total);
  if (typeof a.renamed === 'boolean') {
    card.renamed = a.renamed;
  }
  // Enforce Host §4.13: only persist or retain workspace paths when the current context is confirmed local and writable.
  syncCardWorkspaceContext(card, sessionCtx, explicitWorkingDir, fromLegacyStop);
  // Before native card-managed schedules, following=true or a persisted Stop
  // intent was the whole saved follow record. Both permit read-only discovery.
  var legacyPendingStop = updating && !card.scheduleId && !card.scheduleAction && card.pending === 'stop';
  var legacyPendingPause = updating && legacyPauseWaiting(card);
  var legacyFollow = updating && !card.scheduleId && !card.scheduleAction &&
    (legacyPendingStop || legacyPendingPause || (!card.pending && (card.following === true || unverifiedLegacyFollow(card))));
  var pausedScheduleId = prText(a.paused_schedule_id);
  if (a.paused_schedule_id !== undefined && (!pausedScheduleId || !legacyPendingPause ||
      (card.scheduleId && card.scheduleId !== pausedScheduleId) ||
      typeof a.following === 'boolean' || a.claim_follow === true)) return fail(t('prHandoffUnknown'));
  var retryScheduleError = updating && !legacyFollow && !card.scheduleId && !card.scheduleAction &&
    !card.pending && (Boolean(card.scheduleError) || (a.following === true && card.managedFollow));
  var wasDraft = Boolean(card.pr && card.pr.draft);
  var number = ref ? ref.number : card.pr ? card.pr.number : null;
  var needsFreshPublishPolicy = Boolean(
    card.overrides && card.overrides.autoMerge &&
    card.overrides.autoMerge.pendingPublish === true && card.overrides.autoMerge.enabled === true
  );
  if (number) {
    var status;
    try { status = await fetchPrStatus(card.repo, number, callId, needsFreshPublishPolicy ? { freshMergePolicy: true } : undefined); }
    catch (err) { status = { err: String(err && err.message || err), retryable: true }; }
    if (pendingCreate && status.pr && status.pr.number !== number) return fail(t('prOwnershipUnknown'));
    if (status.err) {
      var isFatalLookup = status.status === 401 || status.status === 404;
      if (!card.pr || card.pr.number !== number) {
        // 鉴权/404 或非限流的普通查询仍 fail-closed；限流或刚发布确认的 PR 绝不吞卡，改用待同步态保留。
        if (isFatalLookup || (!status.rateLimited && a.published !== true)) {
          return fail(t('prFetchFailed', { detail: status.err }));
        }
        card.pr = {
          number: number,
          title: prText(a.title) || '',
          url: 'https://github.com/' + card.repo + '/pull/' + number,
          state: 'unknown',
          draft: typeof a.draft === 'boolean' ? a.draft : null,
          base: card.base || '',
          head: card.head || '',
          ci: null,
          openThreads: null,
          mergeState: null,
          review: null,
          merge: null,
          mergeEligible: false,
          statusPending: true,
        };
        card.stage = 'unverified';
        card.statusError = status.err;
        card.statusNote = status.rateLimited
          ? formatRateLimitNote(status.retryAt)
          : t('prFetchFailed', { detail: status.err });
      } else {
        card.statusError = status.err;
        if (card.stage === 'unverified' || card.pr.statusPending) {
          if (prText(a.title) && !card.pr.title) card.pr.title = prText(a.title);
          if (typeof a.draft === 'boolean' && card.pr.draft === null) card.pr.draft = a.draft;
          if (card.base && !card.pr.base) card.pr.base = card.base;
          if (card.head && !card.pr.head) card.pr.head = card.head;
          card.stage = 'unverified';
          card.statusNote = status.rateLimited
            ? formatRateLimitNote(status.retryAt)
            : t('prFetchFailed', { detail: status.err });
        } else {
          if (status.rateLimited) {
            card.statusNote = formatRateLimitNote(status.retryAt);
          }
          notes.push(t('prFetchFailed', { detail: status.err }));
        }
      }
    }
    updatePrMergeStatus(card, status);
    if (status.pr) {
      card.readyUncertain = false;
      card.statusError = null;
      card.statusNote = status.degradedNote || null;
      // The PR was read: a 'ready' left by a mark-ready flow whose last save was lost is over (nothing runs concurrently).
      if (card.pending === 'ready') card.pending = null;
      card.stage = card.pr.state === 'merged' ? 'merged' : card.pr.state === 'closed' ? 'closed' : 'open';
    } else if (card.stage !== 'unverified') {
      card.stage = card.pr.state === 'merged' ? 'merged' : card.pr.state === 'closed' ? 'closed' : 'open';
    }
    recordPrStatusRetry(card, status);
    card.queued = false;
    if (card.stage !== 'open') {
      card.pending = null;
    }
    // PR 已结束、转回草稿或目标分支变更时自动撤销单 PR 自动合并授权。
    var activePrAm = (card.overrides && card.overrides.autoMerge && card.overrides.autoMerge.enabled === true && !card.overrides.autoMerge.pendingPublish)
      ? card.overrides.autoMerge
      : card.autoMerge;
    if (activePrAm && (activePrAm.revokePending || card.stage !== 'open' || card.pr.draft ||
        (activePrAm.base && card.pr.base && activePrAm.base !== card.pr.base))) {
      activePrAm.revokePending = true;
      if (card.autoMerge) card.autoMerge.revokePending = true;
      if (hasCardScheduler()) {
        var clearInvalidPrRes = await syncCardAutoMergePolicy({ op: 'clear-pr', repo: card.repo, number: card.pr.number });
        if (clearInvalidPrRes.ok) {
          delete card.autoMerge;
          if (card.overrides && card.overrides.autoMerge && card.overrides.autoMerge.enabled === true) {
            delete card.overrides.autoMerge;
            cleanPrCardOverrides(card);
          }
        } else {
          card.note = t('prAutoMergeFailed');
        }
      } else {
        card.note = t('prAutoMergeFailed');
      }
    } else if ((card.stage === 'closed' || card.stage === 'merged') && card.overrides && card.overrides.autoMerge) {
      if (card.overrides.autoMerge.enabled === false && hasCardScheduler()) {
        await syncCardAutoMergePolicy({ op: 'clear-pr', repo: card.repo, number: card.pr.number }).catch(function () {});
      }
      delete card.overrides.autoMerge;
      cleanPrCardOverrides(card);
    }
  } else if (card.stage === 'publishing') {
    // 发布没成功,Agent 不带 pr 再调一次:卡片回到询问。
    card.stage = 'ask';
  }

  // The PR fetch can take time. Read the bound schedule after it, so a
  // user pause, deletion, or change of ownership during refresh is reflected
  // in the receipt and no stale hook is used for a repair suggestion.
  var settings = await readPrSettings();
  if (legacyPendingPause && card.stage === 'open' && typeof a.following === 'boolean') return fail(t('prHandoffUnknown'));
  var staleOpenStop = card.scheduleAction === 'stop' && card.stage === 'open';
  var terminalResume = card.scheduleAction === 'resume' && (card.stage !== 'open' || (card.pr && card.pr.draft));
  var terminalPendingPause = card.scheduleAction === 'pause' && (card.stage === 'merged' || card.stage === 'closed');
  var hadBoundSchedule = Boolean(card.scheduleId);
  if (card.scheduleId && hasCardScheduler() && (!card.scheduleAction || staleOpenStop || terminalResume || terminalPendingPause)) {
    try {
      var currentSchedule = await prSchedule('schedule_get', { id: card.scheduleId });
      if ((stateOp || !hasCustomPrHook(card)) && currentSchedule &&
          (!ownedFollowSchedule(currentSchedule, card) || currentSchedule.id !== card.scheduleId))
        return fail(t('prScheduleFailed', { detail: ownershipErrorText([currentSchedule], card) }));
      if (currentSchedule && a.following === false) return fail(t('prScheduleFailed', { detail: currentSchedule.status }));
      if (currentSchedule && a.following === true && currentSchedule.status !== 'active')
        return fail(t('prScheduleFailed', { detail: currentSchedule.status }));
      if (!currentSchedule && a.following === true)
        return fail(t('prScheduleFailed', { detail: 'schedule_get' }));
      var pendingResume = card.pending === 'resume' && !card.scheduleAction;
      var pendingLegacyPause = legacyPauseWaiting(card);
      if (staleOpenStop) {
        // A persisted pre-upgrade Stop on an open PR must not delete the schedule.
        // Converge through the ordinary bound read instead.
        card.pending = card.scheduleAction = null;
        card.managedFollow = true;
        clearCardScheduleError(card);
        clearLegacyScheduleNotice(card);
      } else if (terminalResume || terminalPendingPause) {
        // Never resume or pause a schedule after the PR became merged, closed, or draft.
        card.pending = card.scheduleAction = null;
        card.managedFollow = true;
        clearCardScheduleError(card);
      } else if (pendingResume || pendingLegacyPause) {
        card.pending = null;
        delete card.claimedAt;
      }
      await reconcileBoundSchedule(card, currentSchedule, {
        verifyHook: terminalResume || terminalPendingPause || pendingResume || pendingLegacyPause || Boolean(reboundFromPeer),
        skipProvenance: staleOpenStop,
      });
    } catch (err) {
      if (!hasCustomPrHook(card) || stateOp) return fail(t('prScheduleFailed', { detail: String(err.message || err) }));
      setCardScheduleError(card, String(err.message || err), 'read');
      card.following = false;
      card.scheduleStatus = 'unverified';
    }
  }
  if (pausedScheduleId && !hasCardScheduler()) {
    if (hasSchedulerQuery()) {
      try {
        var pausedSchedule = await prSchedule('schedule_get', { id: pausedScheduleId });
        if (!pausedSchedule || pausedSchedule.id !== pausedScheduleId || pausedSchedule.status !== 'paused' ||
            !ownedFollowSchedule(pausedSchedule, card)) return fail(t('prHandoffUnknown'));
      } catch (err) { return fail(t('prScheduleFailed', { detail: String(err.message || err) })); }
    }
    card.pending = null;
    card.following = false;
    card.scheduleId = pausedScheduleId;
    card.scheduleStatus = 'paused';
    card.followNotice = null;
    clearCardScheduleError(card);
  }
  // A handoff receipt is not proof that a schedule exists. Treat it like a
  // legacy adoption, without changing the old-host flow without a scheduler.
  var confirmHandoff = hasCardScheduler() && updating && !!card.pr && a.following === true &&
    !card.scheduleId && !card.scheduleAction && card.pending === 'follow';
  var deferFollowing = confirmHandoff || (hasCardScheduler() && status && (legacyFollow || retryScheduleError));
  var wasPendingStop = card.pending === 'stop';
  var hadFollowedBefore = Boolean(card.followedEver || card.following);
  if (typeof a.following === 'boolean') {
    if (!a.following) {
      if (unverifiedLegacyFollow(card) || !deferFollowing) {
        clearCardScheduleError(card);
        clearLegacyScheduleNotice(card);
      }
      card.following = false;
      card.scheduleId = card.scheduleStatus = null;
      clearCardScheduleTarget(card, true);
      card.followNotice = null;
      delete card.manualStop;
      delete card.manualStopOpen;
      delete card.pendingStopNotice;
      delete card.scheduleDefaults;
    } else if (!unverifiedLegacyFollow(card) && (!boundFollowUnverified(card) || !hasCardScheduler()) && !deferFollowing) {
      card.following = true;
      card.followedEver = true;
      if (!hasCardScheduler() || !card.scheduleId) {
        card.scheduleStatus = null;
        clearCardScheduleError(card);
        clearLegacyScheduleNotice(card);
      }
    }
    card.scheduleAction = null;
    if (a.following) card.followDeclined = false;
    else if (wasPendingStop || hadFollowedBefore) card.followDeclined = true;
    if (!confirmHandoff && (card.pending === 'follow' || card.pending === 'resume' || card.pending === 'pause' || card.pending === 'stop')) card.pending = null;
  }
  card.legacyHookRepair = null;
  card.note = deriveCardNote(card);
  if (a.claim_follow !== true && typeof a.following !== 'boolean') await expirePrClaim(card, Date.now());

  // A blocked old Node cannot start the agent that would inspect its hook.
  // The owning task's card can identify the exact old command and report the
  // manual repair when the default Node on PATH is unsupported, never rewriting
  // a user configuration without a guard.
  if (hasCardScheduler() && status && (legacyFollow || retryScheduleError || (card.pending !== 'stop' && a.following !== false))) {
    try {
      if (card.stage === 'open' && !status.err && currentSchedule && currentSchedule.status === 'active' && !card.scheduleError) {
        card.legacyHookRepair = await legacyFollowRepair(currentSchedule, card);
      } else if (confirmHandoff || legacyFollow || (retryScheduleError && !status.err)) {
        var rejected = await reconcileLegacyFollow(card, status.err, fromLegacyStop || legacyPendingStop,
          legacyFollow || confirmHandoff, a.following === false, undefined, confirmHandoff);
        // Keep a reported claim until the strict check passes or finds nothing, so a
        // read failure or a conflict never falls back to the looser legacy adoption.
        if (confirmHandoff) {
          if (rejected) card.claimReported = true;
          else card.pending = null;
        }
      }
    } catch (err) { return fail(t('prScheduleFailed', { detail: String(err.message || err) })); }
  }

  // A claim is permission to create a schedule, not a report that one already exists.
  // Keep stop reservations until deletion is confirmed; contradictory requests never reacquire.
  var prFresh = Boolean(status && !status.err);
  if (prFresh && (card.stage === 'merged' || card.stage === 'closed') && card.scheduleId &&
      hasCardScheduler() && !card.pending && !card.scheduleAction && !boundHookUnverified(card) &&
      a.following !== true) {
    await settleTerminalCardSchedule(card);
    card.note = deriveCardNote(card);
  }
  // The scheduler reads the policy file directly, so install the deny before
  // starting follow-up or handing it off to another task.
  var publishPolicyReady = card.stage !== 'open' || !prFresh || await syncPendingAutoMergeDenial(card);
  if (!publishPolicyReady) card.note = t('prAutoMergeFailed');
  if (a.follow_rule !== undefined && (!card.scheduleId || a.follow_rule !== (card.followRule || 'default'))) {
    if (a.follow_rule === 'author_replies') {
      try { await validatePrAuthorRule(card); } catch (err) { return fail(err.message); }
    }
    if (card.scheduleId) {
      if (card.scheduleAction || card.pending || !publishPolicyReady || !prFresh || settings.unreadable ||
          card.stage !== 'open' || card.pr.draft || !hasCardScheduler() || card.manualStop || !card.scheduleDefaults ||
          boundFollowUnverified(card)) return fail(t('prWakeRuleManual'));
      await syncCardSchedule(card, settings, 'start', { replaceRule: a.follow_rule });
    } else if (legacyFollow || card.scheduleAction || unverifiedLegacyFollow(card)) {
      return fail(t('prWakeRuleManual'));
    } else {
      card.followRule = a.follow_rule;
    }
  }
  var pendingBefore = card.pending;
  if (!legacyFollow && publishPolicyReady && prFresh && a.claim_follow === true && a.following !== false && card.stage === 'open' && card.pending !== 'stop' && !card.following && !card.scheduleId && !card.scheduleError) {
    card.pending = 'follow';
    clearLegacyScheduleNotice(card);
    card.note = deriveCardNote(card);
    stampPrClaim(card);
    // A granted permission: the task may call the generic scheduler at any time, so no deadline can revoke it.
    card.claimKind = 'granted';
  }

  var todo = [];
  var nativeStart = false;
  var nativeDedicated = false;
  var decoupleFallbackPlan = null;
  var followHandoff = null;
  var prefetchedPrRows = null;
  var prefetchedListError = null;
  var settingsAppliedBefore = card.settingsApplied;
  var publishedHereBefore = card.publishedHere;
  var publishFixAuthBefore = card.publishFixAuth;
  var publishPendingBefore = Boolean(card.publishPending);
  var readyFollowPendingBefore = Boolean(card.readyFollowPending);
  var readyAfterPublish = updating && prFresh && wasDraft &&
    Boolean(card.pr && !card.pr.draft) && card.publishedHere === true && !card.followedEver;
  if (card.stage !== 'open' || (card.pr && card.pr.draft) || wasPendingStop || card.followedEver || card.followDeclined) {
    card.readyFollowPending = false;
  } else if (readyAfterPublish && settings.unreadable) {
    card.readyFollowPending = true;
  }
  // A prior lookup or `published: false` display marks `settingsApplied = true` without
  // claiming publication here. A subsequent `published: true` in the same session still
  // applies post-publish preferences once, provided follow-up was never started or declined.
  // Keep pending publish intent across unreadable-settings, transient-fetch, or delivery retries
  // so recovery still runs independent-task decoupling checks on ordinary refreshes.
  var canPromotePublished = (card.stage === 'open' || card.stage === 'unverified') && !card.publishedHere &&
    !wasPendingStop && !card.followedEver && !card.followDeclined && !card.following &&
    !card.scheduleId && !card.pending && !legacyFollow && a.published !== false;
  if (!canPromotePublished) {
    delete card.publishPending;
    delete card.publishGoalActive;
  }
  var publishIntent = a.published === true || card.publishPending === true;
  var promoteToPublished = publishIntent && canPromotePublished && Boolean(card.settingsApplied);
  var needPublishSettings = (card.stage === 'open' || card.stage === 'unverified') && (!card.settingsApplied || promoteToPublished);
  var needReadyFollow = card.stage === 'open' && !card.followDeclined && !needPublishSettings &&
    (readyAfterPublish || card.readyFollowPending === true) && !card.followedEver;
  if (needPublishSettings && publishIntent && canPromotePublished && (!prFresh || settings.unreadable || !publishPolicyReady)) {
    card.publishPending = true;
    if (a.session_context && a.session_context.goal_active === true) card.publishGoalActive = true;
  }
  if ((needPublishSettings || needReadyFollow) && prFresh && settings.unreadable) {
    // Unreadable settings are not "all off": keep the one-time to-do list for the next call.
    notes.push(t('prSettingsLater'));
  }
  if (needPublishSettings && prFresh && !settings.unreadable && publishPolicyReady) {
    var effPublish = effectivePrSettings(card, settings);
    var goalActiveForPublish = Boolean((a.session_context && a.session_context.goal_active === true) || card.publishGoalActive === true);
    delete card.publishPending;
    delete card.publishGoalActive;
    card.settingsApplied = true;
    card.publishedHere = true;
    card.publishFixAuth = true;
    var wantsAutoFollow = !legacyFollow && effPublish.autoFollow && !wasPendingStop && canAutoFollowPublishedPr(card);
    var followPlan = wantsAutoFollow && publishIntent ? await planPublishedPrFollow(card, settings, goalActiveForPublish) : {};
    var decoupleReason = followPlan.reason;
    var otherActivePrSchedules = followPlan.otherActivePrSchedules;
    prefetchedPrRows = followPlan.prefetchedRows || null;
    prefetchedListError = followPlan.prefetchedError || null;
    // 命中独立任务解耦（设置开启 / 活跃 Goal / 同会话已挂其它活跃 PR 跟进）时：
    // 不给来源会话改名，直接经 schedule_create({ dedicatedSession }) 原子建独立任务并绑定调度；
    // 旧宿主不支持 dedicatedSession 时平滑回落到 follow_handoff + todo。
    // 当前任务已被用户打过标签（session_context.has_tags === true）时同样跳过自动改名；
    // 旧宿主未透出布尔值 has_tags 时，在 todo 中提醒 Agent 先查 get_task_tags 兜底。
    var hasTagsForPublish = Boolean(a.session_context && a.session_context.has_tags === true);
    if (!decoupleReason && !hasTagsForPublish && effPublish.autoRename && !card.renamed) {
      var renameTodo = t('prTodoRename', { title: prTaskTitle(card) });
      if (!(a.session_context && typeof a.session_context.has_tags === 'boolean')) {
        renameTodo += t('prTodoRenameTagGuard');
      }
      todo.push(renameTodo);
    }
    if (wantsAutoFollow) {
      if (decoupleReason) {
        if (hasCardScheduler()) {
          card.pending = 'follow';
          nativeStart = true;
          nativeDedicated = true;
          decoupleFallbackPlan = { reason: decoupleReason, otherActivePrSchedules: otherActivePrSchedules };
        } else {
          followHandoff = buildFollowHandoffPayload(card, decoupleReason, otherActivePrSchedules);
          todo.push(t('prTodoDecoupleFollow', { url: card.pr.url, title: prTaskTitle(card) }));
        }
      } else {
        card.pending = 'follow';
        nativeStart = hasCardScheduler();
        if (!nativeStart) todo.push(t('prTodoFollow', { url: card.pr.url }));
      }
    }
  } else if (needReadyFollow && prFresh && !settings.unreadable && publishPolicyReady) {
    var effReady = effectivePrSettings(card, settings);
    card.readyFollowPending = false;
    if (!legacyFollow && effReady.autoFollow && !card.followDeclined && !wasPendingStop && card.pending !== 'stop' &&
        !card.following && !card.followedEver && !card.scheduleId && !card.pr.draft) {
      var readyGoalActive = Boolean(a.session_context && a.session_context.goal_active === true);
      var readyPlan = shouldDecouplePrFollow(card, effReady)
        ? { reason: 'setting' }
        : await planPublishedPrFollow(card, settings, readyGoalActive);
      prefetchedPrRows = readyPlan.prefetchedRows || null;
      prefetchedListError = readyPlan.prefetchedError || null;
      if (readyPlan.reason) {
        if (hasCardScheduler()) {
          card.pending = 'follow';
          nativeStart = true;
          nativeDedicated = true;
          decoupleFallbackPlan = { reason: readyPlan.reason, otherActivePrSchedules: readyPlan.otherActivePrSchedules };
        } else {
          followHandoff = buildFollowHandoffPayload(card, readyPlan.reason, readyPlan.otherActivePrSchedules);
          todo.push(t('prTodoDecoupleFollow', { url: card.pr.url, title: prTaskTitle(card) }));
        }
      } else {
        card.pending = 'follow';
        nativeStart = Boolean(card.publishedHere) && hasCardScheduler();
        if (!nativeStart) todo.push(t('prTodoFollow', { url: card.pr.url }));
      }
    }
  }

  if (nativeStart || (card.scheduleAction && hasCardScheduler())) {
    var syncAction = nativeStart ? 'start' : card.scheduleAction;
    if ((syncAction === 'start' && (card.stage !== 'open' || card.pr.draft)) ||
        ((syncAction === 'resume' || syncAction === 'pause') && !card.scheduleId)) {
      card.scheduleAction = card.pending = null;
    } else if ((syncAction === 'start' || syncAction === 'resume') && (!publishPolicyReady || (syncAction === 'start' && settings.unreadable) || status && status.err)) {
      card.note = !publishPolicyReady ? t('prAutoMergeFailed') : syncAction === 'start' && settings.unreadable ? t('prSettingsUnreadable') : t('prFetchFailed', { detail: status.err });
      notes.push(card.note);
      card.scheduleAction = syncAction;
    } else {
      var syncResult = await syncCardSchedule(card, settings, syncAction,
        syncAction === 'start'
          ? { dedicated: nativeDedicated, prefetchedRows: prefetchedPrRows, prefetchedError: prefetchedListError,
              createCallId: !adoptedFromProxy && !stateOp && !fromLegacyStop ? callId : null }
          : undefined);
      if (syncResult && syncResult.otherOwner) {
        if (publishedHereBefore === undefined) delete card.publishedHere; else card.publishedHere = publishedHereBefore;
        if (publishFixAuthBefore === undefined) delete card.publishFixAuth; else card.publishFixAuth = publishFixAuthBefore;
        return prOtherTask(syncResult.otherOwner, callId, sessionId, updating ? card : null, a.to_latest === true, stateOp, status);
      }
      if (syncResult && syncResult.dedicatedUnsupported && decoupleFallbackPlan) {
        nativeStart = false;
        nativeDedicated = false;
        card.pending = pendingBefore;
        followHandoff = buildFollowHandoffPayload(card, decoupleFallbackPlan.reason, decoupleFallbackPlan.otherActivePrSchedules);
        todo.push(t('prTodoDecoupleFollow', { url: card.pr.url, title: prTaskTitle(card) }));
      }
    }
  } else if (!checkedLiveOwner && !hadBoundSchedule && !legacyFollow && !retryScheduleError &&
      status && !status.err && card.stage === 'open' && card.pr && !card.pr.draft &&
      !prFollowActive(card) && !card.scheduleAction && !card.followDeclined && typeof a.following !== 'boolean') {
    checkedLiveOwner = true;
    var openLiveOwner = await resolveLiveOtherTaskOwner(card.repo, card.pr.number, sessionId, candidates, card,
      Array.isArray(prefetchedPrRows) ? { settings: settings, rows: prefetchedPrRows, reportOwnCustom: true } : { settings: settings, reportOwnCustom: true });
    if (openLiveOwner) {
      if (publishedHereBefore === undefined) delete card.publishedHere; else card.publishedHere = publishedHereBefore;
      if (publishFixAuthBefore === undefined) delete card.publishFixAuth; else card.publishFixAuth = publishFixAuthBefore;
      return prOtherTask(openLiveOwner, callId, sessionId, updating ? card : null, a.to_latest === true, stateOp, status);
    }
  }
  // Not followed on this computer: a follow-up on another computer shows the same read-only card.
  // Publishing skips the lookup; a PR opened just now has no follower elsewhere yet.
  if (!hadBoundSchedule && !legacyFollow && !retryScheduleError && a.published !== true && a.claim_follow !== true &&
      typeof a.following !== 'boolean' && status && !status.err && card.stage === 'open' && card.pr && !card.pr.draft &&
      !card.scheduleId && !prFollowActive(card) && !card.pending && !card.scheduleAction && !card.followDeclined) {
    var openRemoteOwner = await findRemoteFollowOwner(card.repo, card.pr.number, PR_REMOTE_OWNER_VIEW_AGE_MS);
    if (openRemoteOwner) {
      if (publishedHereBefore === undefined) delete card.publishedHere; else card.publishedHere = publishedHereBefore;
      if (publishFixAuthBefore === undefined) delete card.publishFixAuth; else card.publishFixAuth = publishFixAuthBefore;
      return prOtherTask(openRemoteOwner, callId, sessionId, updating ? card : null, a.to_latest === true, stateOp, status);
    }
    rememberRemoteFollowOwner(card, null);
  }
  if (card.stage !== 'open') card.followNotice = null;
  // 发布前选择开启自动合并时，验证跟进已启动、当前 GitHub 账号与确认时一致，并经实时策略核验后再写入授权。
  if (card.pr && card.overrides && card.overrides.autoMerge && hasCardScheduler()) {
    var pendingAm = card.overrides.autoMerge;
    if (pendingAm.pendingPublish === true && pendingAm.enabled === true &&
        status && !status.err && status.pr && needsFreshPublishPolicy &&
        card.stage === 'open' && !card.pr.draft) {
      var pendingActor = prNormalizeActor(pendingAm.actor);
      var liveMergeActor = prNormalizeActor(card.pr && card.pr.mergeActorLogin);
      var rejectPendingAutoMerge = function () {
        delete card.autoMerge;
        if (card.overrides) {
          delete card.overrides.autoMerge;
          cleanPrCardOverrides(card);
        }
        var reconfirmMsg = t('prAutoMergeReconfirm');
        if (!card.note) card.note = reconfirmMsg;
        else if (!notes.includes(reconfirmMsg)) notes.push(reconfirmMsg);
      };
      if (status.authStale || authCacheGen !== status.authGen || !pendingActor ||
          (liveMergeActor && liveMergeActor !== pendingActor)) {
        rejectPendingAutoMerge();
      } else if (await verifiedAutoMergeFollow(card)) {
        if (authCacheGen !== status.authGen) {
          rejectPendingAutoMerge();
        } else {
          var promoteActor = liveMergeActor;
          if (!promoteActor) {
            var promoteFallback = await fetchViewerLoginWithGen().catch(function () { return null; });
            if (promoteFallback && authCacheGen === promoteFallback.authGen) {
              promoteActor = prNormalizeActor(promoteFallback.login);
            }
          }
          if (!promoteActor || authCacheGen !== status.authGen || promoteActor !== pendingActor) {
            rejectPendingAutoMerge();
          } else if ((card.pr.mergeEligible === true || card.pr.merge) && card.pr.base) {
            var promoteAuthAt = Number(pendingAm.authorizedAt) || Date.now();
            var promoteMethod = card.pr.merge && card.pr.merge.method && card.pr.merge.method !== 'merge_queue' ? card.pr.merge.method : undefined;
            var promoteRes = await syncCardAutoMergePolicy({
              op: 'set-pr', repo: card.repo, number: card.pr.number, actor: promoteActor, base: card.pr.base,
              ...(promoteMethod ? { method: promoteMethod } : {}), authorizedAt: promoteAuthAt,
            });
            if (promoteRes.ok) {
              var promotedEntry = {
                enabled: true, readyAction: 'merge', actor: promoteActor, base: card.pr.base, repo: card.repo.toLowerCase(),
                ...(promoteMethod ? { method: promoteMethod } : {}), authorizedAt: promoteAuthAt,
              };
              card.autoMerge = promotedEntry;
              card.overrides.autoMerge = Object.assign({}, promotedEntry);
            }
          }
        }
      }
    }
  }
  card.followRuleIssue = await readPrHookRuleIssue(card);
  var activeFollowNotice = card.stage === 'open' && card.following && !boundFollowUnverified(card) ? card.followNotice : null;
  if (activeFollowNotice && !notes.includes(activeFollowNotice)) notes.push(activeFollowNotice);
  if (card.note && !notes.includes(card.note)) notes.push(card.note);
  if (card.legacyHookRepair && !notes.includes(t('prLegacyHookRepair'))) notes.push(t('prLegacyHookRepair'));
  var movedFrom = updating && a.to_latest === true && prAnchor(card) !== callId ? await movePrCard(card, callId) : null;
  // 状态没存上时按钮点了找不到记录:不显示卡片,让 Agent 稍后重试。
  if (!(await savePrCard(card))) {
    if (movedFrom) await deletePrCardFile(prCardPath(callId));
    return fail(t('prSaveFailed'));
  }
  if (adoptedFromProxy) {
    adoptedFromProxy.scheduleId = null;
    clearCardScheduleTarget(adoptedFromProxy, true);
    adoptedFromProxy.following = false;
    adoptedFromProxy.managedFollow = false;
    adoptedFromProxy.scheduleStatus = null;
    adoptedFromProxy.pending = null;
    delete adoptedFromProxy.claimedAt;
    delete adoptedFromProxy.claimKind;
    delete adoptedFromProxy.manualStop;
    delete adoptedFromProxy.manualStopOpen;
    delete adoptedFromProxy.scheduleDefaults;
    adoptedFromProxy.followNotice = null;
    adoptedFromProxy.legacyHookRepair = null;
    clearCardScheduleError(adoptedFromProxy);
    clearLegacyScheduleNotice(adoptedFromProxy);
    adoptedFromProxy.note = null;
    if (card.pr) adoptedFromProxy.pr = card.pr;
    if (card.stage) adoptedFromProxy.stage = card.stage;
    if (await savePrCardRetry(adoptedFromProxy)) {
      await deliverPrCard(adoptedFromProxy, settings, null, card);
    }
  }
  syncPrRefreshTimer(card);
  if (movedFrom) {
    if (movedFrom !== card.id) await deletePrCardFile(prCardPath(movedFrom));
    await sendPrMovedStub(card, movedFrom, callId);
  }
  var delivered = await sendPrCard(card, settings, updating && !movedFrom ? callId : null);
  if (!updating || movedFrom === card.id) await prunePrCards(card.id);
  // The state is saved but the card did not reach the conversation: do not report a card the user cannot see.
  if (!delivered && !stateOp && !nativeStart && !card.managedFollow) {
    // The retry must produce the same to-do list again, so the one-time settings are not used up by this call.
    // No permission to follow was handed out either, so a reservation added by this call must not keep other tasks out.
    var released = card.pending !== pendingBefore;
    if (released) card.pending = pendingBefore;
    var nextReadyPending = needReadyFollow ? true : readyFollowPendingBefore;
    var readyRestored = Boolean(card.readyFollowPending) !== nextReadyPending;
    if (readyRestored) card.readyFollowPending = nextReadyPending;
    var nextPublishPending = (needPublishSettings && publishIntent && canPromotePublished) ? true : publishPendingBefore;
    var publishPendingRestored = Boolean(card.publishPending) !== nextPublishPending;
    if (publishPendingRestored) {
      if (nextPublishPending) card.publishPending = true;
      else delete card.publishPending;
    }
    var publishedHereChanged = card.publishedHere !== publishedHereBefore;
    var publishFixAuthChanged = card.publishFixAuth !== publishFixAuthBefore;
    if (card.settingsApplied !== settingsAppliedBefore || publishedHereChanged || publishFixAuthChanged || publishPendingRestored || released || readyRestored) {
      card.settingsApplied = settingsAppliedBefore;
      if (publishedHereBefore === undefined) delete card.publishedHere; else card.publishedHere = publishedHereBefore;
      if (publishFixAuthBefore === undefined) delete card.publishFixAuth; else card.publishFixAuth = publishFixAuthBefore;
      await savePrCardRetry(card);
    }
    return fail(t('prCardNotDelivered'));
  }

  var effReceipt = effectivePrSettings(card, settings);
  var result = {
    card_id: card.id,
    stage: card.stage === 'open' && card.pr.draft ? 'draft' : card.stage,
    settings: prSettingsForAgent(effReceipt, effReceipt.autoFollow),
  };
  if (card.stage === 'unverified') {
    result.status_pending = true;
    if (status && status.rateLimited) result.rate_limited = true;
    if (card.rateLimitResetAt && card.rateLimitResetAt > Date.now()) {
      result.retry_at = new Date(card.rateLimitResetAt).toISOString();
    }
  } else if (status && status.degraded) {
    result.status_degraded = true;
    if (status.rateLimited) result.rate_limited = true;
    if (card.rateLimitResetAt && card.rateLimitResetAt > Date.now()) {
      result.retry_at = new Date(card.rateLimitResetAt).toISOString();
    }
  }
  if (nativeStart || card.scheduleId || card.scheduleAction || card.managedFollow) {
    if (card.scheduleAction || card.legacyHookRepair || unverifiedLegacyFollow(card) || boundFollowUnverified(card)) result.follow_state = 'unverified';
    else if (card.following) result.follow_state = 'active';
    else if (card.scheduleStatus === 'paused') result.follow_state = 'paused';
    else result.follow_state = card.scheduleError ? 'failed' : 'stopped';
  }
  if (card.followRule) {
    result.follow_rule = card.followRule;
    result.rule_guide = 'skills/pr/references/pr-notifications.md';
  }
  if (card.followRuleIssue) result.follow_rule_issue = card.followRuleIssue;
  if (card.legacyHookRepair) result.legacy_hook_repair = card.legacyHookRepair;
  if (activeFollowNotice) result.follow_model_fallback = true;
  if (card.scheduleTargetSessionId) {
    result.follow_session_id = card.scheduleTargetSessionId;
    result.task_url = prTaskUrl(card.scheduleTargetSessionId);
  }
  if (followHandoff) result.follow_handoff = followHandoff;
  if (!delivered) { result.card_shown = false; notes.push(t('prCardNotShown')); }
  if (a.claim_follow === true) result.follow_claimed = publishPolicyReady && prFresh && a.following !== false && card.stage === 'open' &&
    card.pending !== 'stop' && card.pending !== 'pause' && !card.scheduleId && !unverifiedLegacyFollow(card) && !(legacyFollow && hasCardScheduler()) && prFollowActive(card);
  if (card.pr) {
    result.pr = { number: card.pr.number, title: card.pr.title, url: card.pr.url, state: card.pr.state, draft: card.pr.draft };
  }
  if (todo.length) {
    result.todo = todo;
    result.next = t('prNextApply');
  } else if (card.stage === 'unverified') {
    result.next = t('prNextUnverified');
  } else if (confirmHandoff && card.stage === 'open' && !card.pr.draft && !card.scheduleId &&
      (!card.scheduleError || card.scheduleErrorSource === 'handoff-trigger')) {
    result.next = card.scheduleError ? t('prNextFollowTrigger') : t('prNextFollowMissing');
    // Use the same command builder as native creation. The rule-aware version
    // takes the saved preset as its third argument (default has no flag).
    try {
      var setupEnv = await cardFollowSkillEnv();
      var setupUrl = followUrl(card);
      var setupPlugin = await checkFollowAccess(card, setupEnv);
      result.follow_schedule_setup = {
        ...(setupPlugin && { preRunPlugin: setupPlugin }),
        preRunHook: { command: cardFollowCommand(setupEnv.dir, setupUrl, card.followRule), timeoutMs: 180000 },
        prTrigger: { url: setupUrl, change: 'any' },
      };
    } catch (err) {
      result.follow_state = 'failed';
      result.next = String(err.message || err).slice(0, 160);
    }
  } else if (confirmHandoff && card.scheduleError) {
    result.next = card.scheduleError;
  } else if (!result.follow_state && prClaimWaiting(card)) {
    // Say plainly that the claim is not a running follow-up, and what finishes it.
    result.next = t('prNextClaimed', prClaimMinutes());
  } else {
    result.next = card.stage === 'ask' ? t('prNextAsk') : t('prNextUpdated');
  }
  if (notes.length) result.note = notes.join(' ');
  return { ok: true, result: result };
}

/* ── 卡片按钮 ── */

var PR_AGENT_ACTIONS = {
  'pr:publish': function (card) { return card.stage === 'ask'; },
  'pr:draft': function (card) { return card.stage === 'ask'; },
  'pr:follow': function (card) { return card.stage === 'open' && !card.pr.draft && !card.following && !card.scheduleId && !card.pending && !unverifiedLegacyFollow(card); },
  'pr:resume': canResumePrFollow,
  'pr:pause': canHandoffPrPause,
  'pr:stop': canHandoffPrPause,
};

/**
 * 把点击交给本任务的 Agent。返回 ok=true 已交出;ok=false 未交出;
 * unknown=true 宿主没给明确结果(可能已交出),卡片据此提示用户先看对话、别重复点。
 */
async function handOffPr(card, action, settings, msg, taskUrl) {
  if (!msg.userActionToken || !cindy.agent || typeof cindy.agent.run !== 'function') return { ok: false };
  var url = card.pr ? card.pr.url : '';
  var text;
  if (action === 'pr:publish') text = t('prClickPublish');
  else if (action === 'pr:draft') text = t('prClickPublishDraft');
  else if (action === 'pr:follow') {
    if (msg.independentRecovery) text = t('prTodoDecoupleFollow', { url: url, title: prTaskTitle(card) });
    else text = msg.afterReady ? t('prReadyFollow', { url: url }) : t('prClickFollow', { url: url });
  }
  else if (action === 'pr:resume') text = t('prClickResume', { url: url, id: card.scheduleId || '' });
  else if (action === 'pr:open-task') text = t('prClickOpenTask', { url: taskUrl });
  else if (action === 'pr:pause') text = t('prClickPause', { url: url });
  else return { ok: false };
  var eff = effectivePrSettings(card, settings);
  var event = { card_id: card.id, action: action.slice(3), repo: card.repo };
  if (action !== 'pr:open-task') event.settings = prSettingsForAgent(eff, eff.autoFollow && action === 'pr:publish');
  if (action === 'pr:publish' || action === 'pr:draft' || action === 'pr:follow' || action === 'pr:pause' || action === 'pr:resume') {
    event.follow_workflow = prFollowWorkflow();
  }
  if (action === 'pr:open-task') event.task_url = taskUrl;
  if ((action === 'pr:pause' || action === 'pr:resume') && card.scheduleId) event.schedule_id = card.scheduleId;
  if (card.pr) {
    event.pr_number = card.pr.number;
    event.pr_url = url;
    // 插件替用户把草稿转了正式:告诉 Agent,免得它以为是用户在 GitHub 上改的。
    if (card.markedReady) event.marked_ready_on_card = true;
    if (msg.afterRecovery) event.recovered_publish = true;
    if (msg.independentRecovery) event.independent_follow = true;
    if (action === 'pr:follow' && eff.followModel) event.follow_model = prSettingsForAgent(eff, true).follow_model;
  } else {
    event.head = card.head;
    if (card.base) event.base = card.base;
  }
  var r;
  try {
    r = await cindy.agent.run({
      mode: 'continue',
      userActionToken: msg.userActionToken,
      promptTemplate: PR_TRIGGER + '{{user_message}}\n{{event_json}}',
      userMessage: text,
      event: event,
    });
  } catch (e) {
    return { ok: false, unknown: true };
  }
  if (r && r.ok === true) return { ok: true, queued: r.disposition === 'queued' };
  return r && r.ok === false ? { ok: false } : { ok: false, unknown: true };
}

/**
 * 草稿转正式:插件直接调 GitHub,不经过 Agent。成功后按卡片设置决定是否把跟进交给 Agent。
 * 写操作失败时重读一次状态,以 GitHub 上的实际结果为准(请求可能已生效、只是回包丢了)。
 */
async function markPrReady(card, settings, msg) {
  var progress = { sent: false, rejected: false, handedOff: false };
  try {
    await markPrReadyInner(card, settings, msg, progress);
  } catch (e) {
    // An exception after the write went out (network, re-read, save) says nothing about whether GitHub did it.
    // If the follow-up was already handed to the agent, the card stays in that in-progress state.
    card.pending = progress.handedOff ? 'follow' : null;
    card.readyUncertain = !progress.handedOff && progress.sent && !progress.rejected;
    card.note = progress.handedOff ? t('prHandedOffSaveFailed') : progress.sent && !progress.rejected
      ? t('prReadyUnknown')
      : t('prReadyFailed', { detail: String(e && e.message ? e.message : e).slice(0, 160) });
    try { await savePrCard(card); } catch (e2) { /* the card is redrawn below either way */ }
    await sendPrCard(card, settings, null);
  }
}

async function markPrReadyInner(card, settings, msg, progress) {
  card.pending = 'ready';
  // 记不下「进行中」就不发外部写操作:之后无从核对结果。
  if (!(await savePrCard(card))) {
    card.pending = null;
    card.note = t('prSaveFailed');
    await sendPrCard(card, settings, null);
    return;
  }
  await sendPrCard(card, settings, null);
  var slash = card.repo.indexOf('/');
  var owner = card.repo.slice(0, slash);
  var name = card.repo.slice(slash + 1);
  var idRes = await gql('query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){id}}}',
    { owner: owner, name: name, number: card.pr.number });
  var id = idRes.data && idRes.data.repository && idRes.data.repository.pullRequest && idRes.data.repository.pullRequest.id;
  var err = idRes.err || (id ? null : t('status404'));
  // 写请求的结果分三态:确定没执行(没发出,或服务端已拒绝)/ 确定已执行(回包 isDraft=false)/ 不确定。
  var sent = false, confirmedReady = false, rejected = false;
  if (!err) {
    sent = true;
    progress.sent = true;
    var mut = await gql('mutation($id:ID!){markPullRequestReadyForReview(input:{pullRequestId:$id}){pullRequest{isDraft}}}', { id: id });
    err = mut.err || null;
    rejected = mut.rejected === true;
    progress.rejected = rejected;
    var done = mut.data && mut.data.markPullRequestReadyForReview && mut.data.markPullRequestReadyForReview.pullRequest;
    confirmedReady = Boolean(done) && done.isDraft === false;
  }
  var fresh = await fetchPrStatus(card.repo, card.pr.number);
  if (fresh.pr) {
    card.pr = fresh.pr;
    card.stage = card.pr.state === 'merged' ? 'merged' : card.pr.state === 'closed' ? 'closed' : 'open';
  } else if (confirmedReady) {
    // 重读失败,但写请求的回包已经确认转成了正式:按回包记下,不沿用旧的草稿快照。
    card.pr.draft = false;
  }
  card.pending = null;
  card.readyUncertain = false;
  if (!card.pr.draft) card.markedReady = true;
  var otherOwner = null;
  var eff = effectivePrSettings(card, settings);
  if (card.pr.draft) {
    // 重读到的状态才算准;读不到时,写请求发出过又没被服务端明确拒绝就是不确定,要用户先核对。
    var uncertain = !fresh.pr && sent && !rejected;
    // Not sure whether GitHub did it: no button to press again until the PR has been read successfully.
    card.readyUncertain = uncertain;
    card.note = uncertain
      ? t('prReadyUnknown')
      : t('prReadyFailed', { detail: String(err || fresh.err || '').slice(0, 160) });
  } else if (card.stage === 'merged' || card.stage === 'closed') {
    await settleTerminalCardSchedule(card);
  } else if (card.stage === 'open' && !card.followDeclined && !card.followedEver && (settings.unreadable || (eff.autoFollow && !fresh.pr))) {
    // Mutation only confirmed leaving draft; defer follow-up until fresh PR status confirms it is still open and non-draft.
    card.readyFollowPending = true;
    card.note = !fresh.pr ? t('prFetchFailed', { detail: fresh.err || '' }) : t('prSettingsLater');
  } else if (eff.autoFollow && card.stage === 'open' && !card.followDeclined && !card.followedEver) {
    var readyFollowPlan = shouldDecouplePrFollow(card, eff)
      ? { reason: 'setting' }
      : (card.publishedHere && hasCardScheduler() ? await planPublishedPrFollow(card, settings, false) : {});
    var needReadyHandoff = false;
    var readyIndependentHandoff = Boolean(readyFollowPlan.reason);
    if (readyFollowPlan.reason && hasCardScheduler()) {
      var readyDecoupledSync = await syncCardSchedule(card, settings, 'start', Object.assign({}, readyFollowPlan, { dedicated: true }));
      if (readyDecoupledSync && readyDecoupledSync.otherOwner) otherOwner = readyDecoupledSync.otherOwner;
      else if (readyDecoupledSync && readyDecoupledSync.dedicatedUnsupported) needReadyHandoff = true;
    } else if (!readyFollowPlan.reason && card.publishedHere && hasCardScheduler()) {
      var readySync = await syncCardSchedule(card, settings, 'start', readyFollowPlan);
      if (readySync && readySync.otherOwner) otherOwner = readySync.otherOwner;
    } else {
      needReadyHandoff = true;
    }
    if (needReadyHandoff) {
      // Record "following is starting" before handing it to the agent, as the first step does for "ready":
      // if that cannot be saved, nothing is sent, so a later click can never send it a second time.
      var beforeReadyClaimedAt = card.claimedAt;
      var beforeReadyClaimKind = card.claimKind;
      card.pending = 'follow';
      stampPrClaim(card);
      card.claimKind = 'handoff';
      if (!(await savePrCard(card))) {
        card.pending = null;
        card.claimedAt = beforeReadyClaimedAt;
        card.claimKind = beforeReadyClaimKind;
        card.note = t('prSaveFailed');
      } else {
        var handoffOpts = readyIndependentHandoff
          ? Object.assign({}, msg, { afterReady: true, independentRecovery: true })
          : Object.assign({}, msg, { afterReady: true });
        var handoff = await handOffPr(card, 'pr:follow', settings, handoffOpts);
        // An unclear result may still have been delivered: treat it as handed off, never as "not sent".
        progress.handedOff = handoff.ok || handoff.unknown === true;
        if (!progress.handedOff) {
          // A clear refusal: the saved 'follow' is wrong now, so write it back before anything else can fail.
          card.pending = null;
          card.claimedAt = beforeReadyClaimedAt;
          card.claimKind = beforeReadyClaimKind;
          await savePrCardRetry(card);
        }
        if (handoff.unknown) card.note = t('prHandoffUnknown');
        else if (!handoff.ok) card.note = t('prHandoffFailed');
      }
    }
  }
  if (!(await savePrCard(card))) {
    // The record may still say 'ready' or 'follow'. 'ready' is stale (nothing runs concurrently) and is refreshed
    // from GitHub at the next click or update; a 'follow' that was handed off is cleared by the agent's update.
    card.note = t('prSaveFailed');
  }
  if (otherOwner) await deliverPrCard(card, settings, null, otherOwner);
  else await sendPrCard(card, settings, null);
}

async function notifyPrCardUnavailable(msg, status) {
  var text = status === 'error' ? t('prCardReadFailed') : t('prCardExpired');
  var payload = {
    type: 'notify',
    text: text.slice(0, 200),
    tone: status === 'error' ? 'error' : 'warning',
  };
  if (typeof msg.mobilePageId === 'string' && msg.mobilePageId) payload.mobilePageId = msg.mobilePageId;
  try { await cindy.send(payload); } catch (e) {}
}

var PR_BOOL_SETTING_KEY_SET = { autoRename: 1, autoFollow: 1, autoArchive: 1, independentFollow: 1 };
var PR_RESETTABLE_KEYS = { readyAction: 1, autoMerge: 1, autoFollow: 1, independentFollow: 1, autoRename: 1, autoArchive: 1, followModel: 1 };

async function applyScopedBoolSetting(card, settings, scope, key, value) {
  var nextVal = Boolean(value);
  if (scope === 'pr') {
    setCardOverrideKey(card, settings, key, nextVal);
    return settings;
  }
  if (scope === 'repo' && card && card.repo) {
    var repoKey = String(card.repo).toLowerCase();
    return writePrSettings(function (next) {
      setRepoOverrideKey(next, repoKey, key, nextVal);
    });
  }
  return writePrSettings(function (next) {
    next[key] = nextVal;
  });
}

async function applyScopedModelTask(card, settings, scope) {
  if (scope === 'pr') {
    setCardOverrideKey(card, settings, 'followModel', null);
    await syncLiveFollowModelSchedules(card, settings, { onlyCurrentCard: true });
    return settings;
  }
  if (scope === 'repo' && card && card.repo) {
    var repoKey = String(card.repo).toLowerCase();
    var savedRepo = await writePrSettings(function (next) {
      setRepoOverrideKey(next, repoKey, 'followModel', null);
    });
    await syncLiveFollowModelSchedules(card, savedRepo, { repo: repoKey });
    return savedRepo;
  }
  var savedGlobal = await writePrSettings(function (next) {
    next.followModel = null;
  });
  await syncLiveFollowModelSchedules(card, savedGlobal);
  return savedGlobal;
}

function restoreGlobalReadyPolicy(prevSettings) {
  if (isGlobalAutoMergeEnabled(prevSettings)) {
    return syncCardAutoMergePolicy({
      op: 'set-global',
      actor: prevSettings.autoMergeGlobal.actor,
      authorizedAt: Number(prevSettings.autoMergeGlobal.authorizedAt) || Date.now(),
    });
  }
  if (prevSettings && prevSettings.readyAction === 'silent') {
    return syncCardAutoMergePolicy({ op: 'silent-global', authorizedAt: Date.now() });
  }
  return syncCardAutoMergePolicy({ op: 'clear-global' });
}

function restoreRepoReadyPolicy(repo, prevSettings) {
  var rk = String(repo || '').toLowerCase();
  var prevEntry = prevSettings && prevSettings.repoOverrides && prevSettings.repoOverrides[rk] && prevSettings.repoOverrides[rk].autoMerge;
  var prevAction = prRepoEntryReadyAction(prevEntry);
  if (prevAction === 'merge' && prevEntry && prevEntry.actor) {
    return syncCardAutoMergePolicy({
      op: 'set-repo',
      repo: repo,
      actor: prevEntry.actor,
      authorizedAt: Number(prevEntry.authorizedAt) || Date.now(),
    });
  }
  if (prevAction === 'silent') {
    return syncCardAutoMergePolicy({ op: 'silent-repo', repo: repo, authorizedAt: Number(prevEntry.updatedAt || prevEntry.authorizedAt) || Date.now() });
  }
  if (prevAction === 'notify') {
    return syncCardAutoMergePolicy({ op: 'deny-repo', repo: repo, authorizedAt: Number(prevEntry.updatedAt || prevEntry.authorizedAt) || Date.now() });
  }
  return syncCardAutoMergePolicy({ op: 'clear-repo', repo: repo });
}

async function applyScopedReadyAction(card, settings, scope, targetVal, msg, opts) {
  var o = opts || {};
  var targetAction = prReadyActionFrom(targetVal === true ? 'merge' : targetVal === false ? 'notify' : targetVal);
  if (!msg || !msg.userActionToken || !hasCardScheduler()) {
    card.note = t('prAutoMergeFailed');
    return { settings: settings, ok: false };
  }
  if (settings && settings.unreadable) {
    card.note = t('prSettingsReadFailed');
    return { settings: settings, ok: false };
  }
  if (scope === 'global') {
    var curGlobal = prGlobalReadyAction(settings);
    if (targetAction === 'notify' || targetAction === 'silent') {
      card.confirmGlobalAutoMerge = false;
      if (curGlobal === targetAction) return { settings: settings, ok: true };
      var gSyncOp = targetAction === 'silent' ? { op: 'silent-global', authorizedAt: Date.now() } : { op: 'clear-global' };
      var gSyncRes = await syncCardAutoMergePolicy(gSyncOp);
      if (!gSyncRes.ok) {
        card.note = t('prAutoMergeFailed');
        return { settings: settings, ok: false };
      }
      try {
        settings = await writePrSettings(function (next) {
          next.autoMergeGlobal = null;
          next.readyAction = targetAction;
        });
        return { settings: settings, ok: true };
      } catch (e) {
        await restoreGlobalReadyPolicy(settings).catch(function () {});
        card.note = t('prSettingFailed');
        return { settings: settings, ok: false };
      }
    }
    if (curGlobal === 'merge') {
      card.confirmGlobalAutoMerge = false;
      return { settings: settings, ok: true };
    }
    if (!o.confirmed) {
      card.confirmGlobalAutoMerge = true;
      return { settings: settings, ok: true };
    }
    card.confirmGlobalAutoMerge = false;
    var globalResolved = await resolveFreshMergeActor(card);
    if (!globalResolved || !globalResolved.actor || authCacheGen !== globalResolved.authGen) {
      card.note = t('prAutoMergeActorUnknown');
      return { settings: settings, ok: false };
    }
    var globalActor = globalResolved.actor;
    var globalAuthAt = Date.now();
    var setGlobalRes = await syncCardAutoMergePolicy({ op: 'set-global', actor: globalActor, authorizedAt: globalAuthAt });
    if (!setGlobalRes.ok) {
      card.note = t('prAutoMergeFailed');
      return { settings: settings, ok: false };
    }
    try {
      settings = await writePrSettings(function (next) {
        next.autoMergeGlobal = { enabled: true, readyAction: 'merge', actor: globalActor, authorizedAt: globalAuthAt };
        next.readyAction = 'merge';
      });
      return { settings: settings, ok: true };
    } catch (e) {
      await restoreGlobalReadyPolicy(settings).catch(function () {});
      card.note = t('prSettingFailed');
      return { settings: settings, ok: false };
    }
  }

  if (scope === 'repo') {
    if (!card.repo) return { settings: settings, ok: false };
    var repoKey = String(card.repo).toLowerCase();
    var globalAction = prGlobalReadyAction(settings);
    var curRepo = resolvePrSetting(card, settings, 'repo', 'readyAction');
    if (o.reset || targetAction === globalAction) {
      if (!o.reset && !curRepo.overridden && curRepo.value === targetAction) {
        return { settings: settings, ok: true };
      }
      var clearRepoRes = await syncCardAutoMergePolicy({ op: 'clear-repo', repo: card.repo });
      if (!clearRepoRes.ok) {
        card.note = t('prAutoMergeFailed');
        return { settings: settings, ok: false };
      }
      try {
        settings = await writePrSettings(function (next) {
          if (next.repoOverrides && next.repoOverrides[repoKey]) {
            delete next.repoOverrides[repoKey].autoMerge;
            if (Object.keys(next.repoOverrides[repoKey]).length === 0) delete next.repoOverrides[repoKey];
          }
        });
        return { settings: settings, ok: true };
      } catch (e) {
        await restoreRepoReadyPolicy(card.repo, settings).catch(function () {});
        card.note = t('prSettingFailed');
        return { settings: settings, ok: false };
      }
    }
    if (curRepo.overridden && curRepo.value === targetAction) {
      return { settings: settings, ok: true };
    }
    if (targetAction === 'notify' || targetAction === 'silent') {
      var repoOffAt = Date.now();
      var repoOffOp = targetAction === 'silent' ? 'silent-repo' : 'deny-repo';
      var repoOffRes = await syncCardAutoMergePolicy({ op: repoOffOp, repo: card.repo, authorizedAt: repoOffAt });
      if (!repoOffRes.ok) {
        card.note = t('prAutoMergeFailed');
        return { settings: settings, ok: false };
      }
      try {
        settings = await writePrSettings(function (next) {
          next.repoOverrides = next.repoOverrides || {};
          next.repoOverrides[repoKey] = next.repoOverrides[repoKey] || {};
          next.repoOverrides[repoKey].autoMerge = { enabled: false, readyAction: targetAction, authorizedAt: repoOffAt, updatedAt: repoOffAt };
        });
        return { settings: settings, ok: true };
      } catch (e) {
        await restoreRepoReadyPolicy(card.repo, settings).catch(function () {});
        card.note = t('prSettingFailed');
        return { settings: settings, ok: false };
      }
    }
    var repoResolved = await resolveFreshMergeActor(card);
    if (!repoResolved || !repoResolved.actor || authCacheGen !== repoResolved.authGen) {
      card.note = t('prAutoMergeActorUnknown');
      return { settings: settings, ok: false };
    }
    var repoActor = repoResolved.actor;
    var repoAuthAt = Date.now();
    var setRepoRes = await syncCardAutoMergePolicy({
      op: 'set-repo', repo: card.repo, actor: repoActor, authorizedAt: repoAuthAt,
    });
    if (!setRepoRes.ok) {
      card.note = t('prAutoMergeFailed');
      return { settings: settings, ok: false };
    }
    try {
      settings = await writePrSettings(function (next) {
        next.repoOverrides = next.repoOverrides || {};
        next.repoOverrides[repoKey] = next.repoOverrides[repoKey] || {};
        next.repoOverrides[repoKey].autoMerge = { enabled: true, readyAction: 'merge', actor: repoActor, authorizedAt: repoAuthAt };
      });
      return { settings: settings, ok: true };
    } catch (e) {
      await restoreRepoReadyPolicy(card.repo, settings).catch(function () {});
      card.note = t('prSettingFailed');
      return { settings: settings, ok: false };
    }
  }

  // scope === 'pr'
  var parentAction = resolvePrSetting(card, settings, 'repo', 'readyAction').value;
  var curPr = resolvePrSetting(card, settings, 'pr', 'readyAction');
  if (card.stage === 'ask') {
    if (o.reset || targetAction === parentAction) {
      if (card.overrides) {
        delete card.overrides.autoMerge;
        cleanPrCardOverrides(card);
      }
      delete card.autoMerge;
      return { settings: settings, ok: true };
    }
    if (targetAction === 'notify' || targetAction === 'silent') {
      card.overrides = card.overrides || {};
      card.overrides.autoMerge = { enabled: false, readyAction: targetAction, pendingSync: true, authorizedAt: Date.now() };
      delete card.autoMerge;
      return { settings: settings, ok: true };
    }
    var askResolved = await fetchViewerLoginWithGen().catch(function () { return null; });
    if (!askResolved || !askResolved.login || authCacheGen !== askResolved.authGen) {
      card.note = t('prAutoMergeActorUnknown');
      return { settings: settings, ok: false };
    }
    var askActor = askResolved.login;
    card.overrides = card.overrides || {};
    card.overrides.autoMerge = { enabled: true, readyAction: 'merge', pendingPublish: true, actor: askActor, authorizedAt: Date.now() };
    return { settings: settings, ok: true };
  }

  if (!card.pr) return { settings: settings, ok: false };
  if (o.reset || (card.stage === 'open' || card.stage === 'unverified') && targetAction === parentAction) {
    if (!o.reset && !curPr.overridden && curPr.value === targetAction) {
      return { settings: settings, ok: true };
    }
    var clearPrRes = await syncCardAutoMergePolicy({ op: 'clear-pr', repo: card.repo, number: card.pr.number });
    if (!clearPrRes.ok) {
      card.note = t('prAutoMergeFailed');
      return { settings: settings, ok: false };
    }
    delete card.autoMerge;
    if (card.overrides) {
      delete card.overrides.autoMerge;
      cleanPrCardOverrides(card);
    }
    return { settings: settings, ok: true };
  }
  if (card.stage !== 'open' && card.stage !== 'unverified') return { settings: settings, ok: false };
  if (targetAction === 'notify' || targetAction === 'silent') {
    if (curPr.overridden && curPr.value === targetAction) {
      return { settings: settings, ok: true };
    }
    var prOffAt = Date.now();
    var prOffOp = targetAction === 'silent' ? 'silent-pr' : 'deny-pr';
    var prOffRes = await syncCardAutoMergePolicy({ op: prOffOp, repo: card.repo, number: card.pr.number, authorizedAt: prOffAt });
    if (!prOffRes.ok) {
      card.note = t('prAutoMergeFailed');
      return { settings: settings, ok: false };
    }
    delete card.autoMerge;
    card.overrides = card.overrides || {};
    card.overrides.autoMerge = { enabled: false, readyAction: targetAction, authorizedAt: prOffAt };
    return { settings: settings, ok: true };
  }
  if (card.stage !== 'open') return { settings: settings, ok: false };
  if (!o.noAutoStartFollow && curPr.overridden && curPr.value === 'merge' && isCardAutoMergeEnabled(card)) {
    return { settings: settings, ok: true };
  }
  // 本 PR 设为可合并时自动合并:若尚未跟进且本卡可原生拉起/恢复跟进,自动联动开启。
  if (!o.noAutoStartFollow && !prAutoMergeHasFollow(card) && !card.pr.draft &&
      card.publishedHere && !card.pending && !card.scheduleAction && !boundFollowUnverified(card) && !settings.unreadable) {
    if (canResumePrFollow(card)) {
      await syncCardSchedule(card, settings, 'resume');
    } else if (!card.scheduleId && !unverifiedLegacyFollow(card)) {
      var amPlan = await planPublishedPrFollow(card, settings, false);
      var amSyncOpts = amPlan.reason ? Object.assign({}, amPlan, { dedicated: true }) : amPlan;
      var startRes = await syncCardSchedule(card, settings, 'start', amSyncOpts);
      if (startRes && startRes.otherOwner) {
        return { settings: settings, ok: false, otherOwner: startRes.otherOwner };
      }
      if (startRes && startRes.dedicatedUnsupported) {
        var amBeforeHandoff = { pending: card.pending, claimedAt: card.claimedAt, claimKind: card.claimKind };
        var restoreAmHandoff = function () {
          card.pending = amBeforeHandoff.pending;
          if (amBeforeHandoff.claimedAt === undefined) delete card.claimedAt; else card.claimedAt = amBeforeHandoff.claimedAt;
          if (amBeforeHandoff.claimKind === undefined) delete card.claimKind; else card.claimKind = amBeforeHandoff.claimKind;
        };
        card.pending = 'follow';
        stampPrClaim(card);
        card.claimKind = 'handoff';
        if (!(await savePrCard(card))) {
          restoreAmHandoff();
          card.note = t('prSaveFailed');
          return { settings: settings, ok: false };
        }
        var amHandoffRes = await handOffPr(card, 'pr:follow', settings, Object.assign({}, msg, { independentRecovery: true }));
        var amHandedOff = amHandoffRes.ok || amHandoffRes.unknown === true;
        if (!amHandedOff) {
          restoreAmHandoff();
          await savePrCardRetry(card);
        }
        card.note = amHandoffRes.unknown
          ? t('prHandoffUnknown')
          : !amHandoffRes.ok
            ? t('prHandoffFailed')
            : t('prAutoMergeNeedsFollow');
        return { settings: settings, ok: false, handedOff: amHandedOff };
      }
    }
  }
  if (!(await verifiedAutoMergeFollow(card))) {
    card.note = t('prAutoMergeNeedsFollow');
    return { settings: settings, ok: false };
  }
  var prMergeCheck = await readPrMergeStatus(card);
  if (prMergeCheck.authStale || authCacheGen !== prMergeCheck.authGen) {
    card.note = t('prAutoMergeActorUnknown');
    return { settings: settings, ok: false };
  }
  var prActor = card.pr && card.pr.mergeActorLogin;
  if (!prActor) {
    var prFallback = await fetchViewerLoginWithGen().catch(function () { return null; });
    if (prFallback && authCacheGen === prFallback.authGen) prActor = prFallback.login;
  }
  if (card.stage !== 'open' || card.pr.draft || !(card.pr.mergeEligible === true || card.pr.merge) || !prActor || !card.pr.base || authCacheGen !== prMergeCheck.authGen) {
    card.note = t('prAutoMergeActorUnknown');
    return { settings: settings, ok: false };
  }
  var prAuthAt = Date.now();
  var prMethod = card.pr.merge && card.pr.merge.method && card.pr.merge.method !== 'merge_queue' ? card.pr.merge.method : undefined;
  var setPrRes = await syncCardAutoMergePolicy({
    op: 'set-pr', repo: card.repo, number: card.pr.number, actor: prActor, base: card.pr.base,
    ...(prMethod ? { method: prMethod } : {}), authorizedAt: prAuthAt,
  });
  if (!setPrRes.ok) {
    card.note = t('prAutoMergeFailed');
    return { settings: settings, ok: false };
  }
  var prEntry = {
    enabled: true, readyAction: 'merge', actor: prActor, base: card.pr.base, repo: card.repo.toLowerCase(),
    ...(prMethod ? { method: prMethod } : {}), authorizedAt: prAuthAt,
  };
  card.autoMerge = prEntry;
  card.overrides = card.overrides || {};
  card.overrides.autoMerge = Object.assign({}, prEntry);
  return { settings: settings, ok: true };
}

async function applyScopedResetKey(card, settings, scope, key, msg) {
  if (scope === 'global' || !PR_RESETTABLE_KEYS[key]) return { settings: settings };
  if (key === 'readyAction' || key === 'autoMerge') {
    return applyScopedReadyAction(card, settings, scope, 'notify', msg, { reset: true });
  }
  if (scope === 'pr') {
    if (card.overrides && Object.prototype.hasOwnProperty.call(card.overrides, key)) {
      delete card.overrides[key];
      cleanPrCardOverrides(card);
      if (key === 'followModel') await syncLiveScheduleModel(card, settings);
    }
    return { settings: settings };
  }
  if (scope === 'repo' && card && card.repo) {
    var repoKey = String(card.repo).toLowerCase();
    var hadKey = Boolean(settings.repoOverrides && settings.repoOverrides[repoKey] && Object.prototype.hasOwnProperty.call(settings.repoOverrides[repoKey], key));
    if (hadKey) {
      settings = await writePrSettings(function (next) {
        if (next.repoOverrides && next.repoOverrides[repoKey]) {
          delete next.repoOverrides[repoKey][key];
          if (Object.keys(next.repoOverrides[repoKey]).length === 0) delete next.repoOverrides[repoKey];
        }
      });
      if (key === 'followModel') {
        await syncLiveFollowModelSchedules(card, settings, { repo: repoKey });
      }
    }
  }
  return { settings: settings };
}

async function applyScopedResetAll(card, settings, scope, msg) {
  if (scope === 'global') return { settings: settings };
  var keys = prScopeKeysForCard(card, scope);
  if (scope === 'pr') {
    var raOverridden = (keys.indexOf('readyAction') >= 0 || keys.indexOf('autoMerge') >= 0) &&
      resolvePrSetting(card, settings, 'pr', 'readyAction').overridden;
    if (raOverridden) {
      var raRes = await applyScopedReadyAction(card, settings, 'pr', 'notify', msg, { reset: true });
      settings = raRes.settings;
      if (!raRes.ok) return { settings: settings };
    }
    var hadModel = Boolean(card.overrides && Object.prototype.hasOwnProperty.call(card.overrides, 'followModel') && keys.indexOf('followModel') >= 0);
    if (card.overrides) {
      for (var i = 0; i < keys.length; i++) {
        if (keys[i] !== 'readyAction' && keys[i] !== 'autoMerge') delete card.overrides[keys[i]];
      }
      cleanPrCardOverrides(card);
    }
    if (hadModel) await syncLiveFollowModelSchedules(card, settings, { onlyCurrentCard: true });
    return { settings: settings };
  }
  if (scope === 'repo' && card && card.repo) {
    var repoKey = String(card.repo).toLowerCase();
    var repoOv = settings.repoOverrides && settings.repoOverrides[repoKey];
    if (!repoOv) return { settings: settings };
    var hadRepoRa = Boolean(prRepoEntryReadyAction(repoOv.autoMerge));
    if (hadRepoRa) {
      var repoRaRes = await applyScopedReadyAction(card, settings, 'repo', 'notify', msg, { reset: true });
      settings = repoRaRes.settings;
      if (!repoRaRes.ok) return { settings: settings };
    }
    var hadRepoModel = Object.prototype.hasOwnProperty.call(repoOv, 'followModel');
    settings = await writePrSettings(function (next) {
      if (next.repoOverrides) delete next.repoOverrides[repoKey];
    });
    if (hadRepoModel) {
      await syncLiveFollowModelSchedules(card, settings, { repo: repoKey });
    }
  }
  return { settings: settings };
}

async function prCardAction(msg) {
  var id = String(msg.callId || '');
  if (!PR_CARD_ID_RE.test(id)) return;
  var initial = await Promise.all([lookupPrCard(id), readPrSettings()]);
  var lookup = initial[0];
  var settings = initial[1];
  var card = lookup.card;
  if (!card) {
    await notifyPrCardUnavailable(msg, lookup.status);
    return;
  }
  if (card.sessionId && card.sessionId !== msg.sessionId) return;
  var clickSessionCtx = (msg.session_context && typeof msg.session_context === 'object' ? msg.session_context : null) ||
    (msg.sessionContext && typeof msg.sessionContext === 'object' ? msg.sessionContext : null);
  if (clickSessionCtx && ('workdir_is_local' in clickSessionCtx || 'workdir_is_read_only' in clickSessionCtx)) {
    syncCardWorkspaceContext(card, clickSessionCtx, '', false);
  }
  // 旧版淘汰可能误删过活跃卡的锚点别名:校验归属后再补回,避免跨会话点击写盘。
  if (lookup.missingAlias) await repairPrCardAlias(id, card.id);
  var action = String(msg.actionId || '');
  // Revoking this computer-wide permission never needs ownership of a PR follow-up.
  // Use the same queued write and read-back as ordinary cards; a stale Off stays Off.
  if (action === 'prset:ciRetry:off') {
    card.note = null;
    try { await writePrSettings(function (next) { next.ciRetryRepush = false; }); }
    catch (e) { card.note = t('prSettingFailed'); }
    settings = await readPrSettings();
    await savePrCard(card);
    await sendPrCard(card, settings, null);
    return;
  }
  var candidates = card.repo ? await listPrCardCandidates(card.repo, card.pr && card.pr.number, card.head) : [];
  var active = selectPrCardOwner(candidates, card.id, card.sessionId, false);
  var reconciledActionPeers = Object.create(null);
  while (active && active.sessionId && active.sessionId !== card.sessionId &&
         active.scheduleTargetSessionId !== card.sessionId &&
         active.scheduleId && !active.scheduleAction && !reconciledActionPeers[active.id]) {
    reconciledActionPeers[active.id] = true;
    var actionPeerCheck = await reconcileStalePeerOwner(active, card.sessionId, settings);
    if (!actionPeerCheck) break;
    if (actionPeerCheck.kind === 'unverified') {
      active = actionPeerCheck.owner;
      break;
    }
    if (actionPeerCheck.kind === 'rebound-to-self') {
      var liveRebound = actionPeerCheck.live;
      card.scheduleId = liveRebound.id;
      card.following = liveRebound.status === 'active';
      card.scheduleStatus = card.following ? null : liveRebound.status;
      card.followedEver = true;
      card.managedFollow = Boolean(active.managedFollow);
      delete card.manualStop;
      delete card.manualStopOpen;
      if (active.scheduleDefaults && !card.scheduleDefaults) card.scheduleDefaults = Object.assign({}, active.scheduleDefaults);
      if (active.autoMerge && !card.autoMerge) card.autoMerge = Object.assign({}, active.autoMerge);
      if (active.overrides && !card.overrides) card.overrides = JSON.parse(JSON.stringify(active.overrides));
      card.pending = null;
      card.scheduleAction = null;
      clearCardScheduleError(card);
      clearLegacyScheduleNotice(card);
      await reconcileBoundSchedule(card, liveRebound, { verifyHook: true });
      card.note = deriveCardNote(card);
      if (await savePrCard(card)) {
        active.pending = null;
        delete active.claimedAt;
        delete active.claimKind;
        active.legacyHookRepair = null;
        await reconcileBoundSchedule(active, null);
        active.note = deriveCardNote(active);
        if (await savePrCardRetry(active)) {
          await deliverPrCard(active, settings, null, card);
        }
        syncPrRefreshTimer(card);
        await deliverPrCard(card, settings, null, null);
        return;
      }
      break;
    }
    candidates = card.repo ? await listPrCardCandidates(card.repo, card.pr && card.pr.number, card.head) : [];
    active = selectPrCardOwner(candidates, card.id, card.sessionId, false);
  }
  if ((!active || !prFollowActive(active)) && card.pr &&
      (action === 'pr:follow' || action === 'pr:open-task' || action === 'pr:ready')) {
    var liveOther = await resolveLiveOtherTaskOwner(card.repo, card.pr.number, card.sessionId, candidates, card, { settings: settings });
    if (liveOther) active = liveOther;
  }
  // Re-check other computers at click time: a follow-up there keeps this card read-only,
  // and one that has ended there must not keep the card read-only here.
  if (card.pr && !card.scheduleId && !prFollowActive(card) &&
      (action === 'pr:follow' || action === 'pr:open-task' || action === 'pr:ready') &&
      !(active && (prFollowActive(active) || active.scheduleId) && active.sessionId && active.sessionId !== card.sessionId)) {
    var remoteOther = await findRemoteFollowOwner(card.repo, card.pr.number, PR_REMOTE_OWNER_ACTION_AGE_MS);
    if (remoteOther) {
      active = remoteOther;
    } else if (rememberRemoteFollowOwner(card, null) && action === 'pr:open-task') {
      await savePrCard(card);
      await sendPrCard(card, settings, null);
      return;
    }
  }
  if (active && (prFollowActive(active) || active.scheduleId) && active.sessionId && active.sessionId !== card.sessionId) {
    if (action === 'prui:settingsRefresh') {
      await deliverPrCard(card, settings, null, active);
      return;
    }
    var clearedLocalError = rememberRemoteFollowOwner(card, active);
    if (card.scheduleError || card.legacyScheduleNotice || card.followNotice || card.pending || card.scheduleAction || card.settingsOpen) {
      card.pending = null;
      card.scheduleAction = null;
      card.settingsOpen = false;
      card.confirmGlobalAutoMerge = false;
      card.followNotice = null;
      clearCardScheduleError(card);
      clearLegacyScheduleNotice(card);
      card.note = null;
      clearedLocalError = true;
    }
    // Legacy clients use the existing click handoff to provide a normal task link.
    // Re-resolve the active task at click time; never start/stop or transfer follow-up.
    var activeOwnerSessionId = prFollowOwnerSessionId(active);
    if (action === 'pr:open-task' && activeOwnerSessionId) {
      var navigation = await handOffPr(card, action, settings, msg, prTaskUrl(activeOwnerSessionId));
      card.note = navigation.unknown ? t('prHandoffUnknown') : navigation.ok ? null : t('prHandoffFailed');
      await savePrCard(card);
    } else if (clearedLocalError) {
      await savePrCard(card);
    }
    await deliverPrCard(card, settings, null, active);
    return;
  }
  if (action.startsWith('pr:merge')) return prMergeAction(card, settings, msg, action);
  // An upgrade can leave a legacy Stop button visible before the first card
  // refresh. Route that click through the same read-only verification, never
  // through the old agent deletion handoff.
  if (action === 'pr:stop' && hasCardScheduler() && card.pr && !card.scheduleId && !hasCustomPrHook(card) &&
      (card.following || unverifiedLegacyFollow(card)) && !card.pending && !card.scheduleAction) {
    await prCardTool({ card_id: card.id, session_context: { session_id: msg.sessionId } }, id, true);
    return;
  }
  // Card actions run one at a time, so a mark-ready flow cannot be running now: a 'ready' left in the record
  // means its final save was lost. Read the PR again to find the real state before acting.
  if (card.pending === 'ready' && card.pr) {
    var current = await fetchPrStatus(card.repo, card.pr.number);
    if (current.pr) {
      card.pr = current.pr;
      card.stage = card.pr.state === 'merged' ? 'merged' : card.pr.state === 'closed' ? 'closed' : 'open';
      card.pending = null;
      card.readyUncertain = false;
    }
  }
  var hadManualStopNote = !!(showManualScheduleInfo(card) && card.note === manualStopPanelText(card));
  card.note = null;
  if (action !== 'prset:readyAction:merge' && action !== 'prset:autoMerge' && action !== 'prset:autoMergeConfirm') {
    card.confirmGlobalAutoMerge = false;
  }
  // Any click on a card stuck on an abandoned claim also settles it (the click itself then sees the real state).
  await expirePrClaim(card, Date.now());
  var scope = prCardActiveScope(card);
  var handedOff = false;
  var nextUpdateAt = 0;
  if (action === 'prui:settings' && prHasSettings(card)) {
    card.settingsOpen = !card.settingsOpen;
    if (!card.settingsOpen) card.confirmGlobalAutoMerge = false;
  } else if (action === 'prui:settingsRefresh' && prHasSettings(card)) {
    // The settings were read at entry. Refresh is read-only, not a retry of a save.
    card.settingsOpen = true;
  } else if (action === 'prset:ciRetry:on') {
    try {
      settings = await writePrSettings(function (next) { next.ciRetryRepush = true; });
    } catch (e) {
      card.note = t('prSettingFailed');
    }
  } else if (action === 'prset:ciRetry') {
    // An old card has no explicit target. Refresh it, never infer new rewrite consent.
  } else if (action === 'prset:scope:pr' || action === 'prset:scope:repo' || action === 'prset:scope:global') {
    var nextScope = action.slice('prset:scope:'.length);
    if (nextScope !== 'repo' || card.repo) card.settingsScope = nextScope;
    card.confirmGlobalAutoMerge = false;
  } else if (action === 'prset:resetAll') {
    try {
      var resetAllRes = await applyScopedResetAll(card, settings, scope, msg);
      settings = resetAllRes.settings;
    } catch (e) {
      card.note = t('prSettingFailed');
    }
  } else if (action.indexOf('prset:reset:') === 0) {
    try {
      var resetKey = action.slice('prset:reset:'.length);
      var resetOneRes = await applyScopedResetKey(card, settings, scope, resetKey, msg);
      settings = resetOneRes.settings;
    } catch (e) {
      card.note = t('prSettingFailed');
    }
  } else if (action === 'prset:rename' || action === 'prset:follow' || action === 'prset:archive' || action === 'prset:independent') {
    try {
      var settingKey = action === 'prset:rename' ? 'autoRename'
        : action === 'prset:follow' ? 'autoFollow'
          : action === 'prset:independent' ? 'independentFollow'
            : 'autoArchive';
      var curBool = resolvePrSetting(card, settings, scope, settingKey).value;
      settings = await applyScopedBoolSetting(card, settings, scope, settingKey, !curBool);
    } catch (e) {
      card.note = t('prSettingFailed');
    }
  } else if (action === 'prset:followMode:current' || action === 'prset:followMode:independent') {
    try {
      settings = await applyScopedBoolSetting(card, settings, scope, 'independentFollow', action === 'prset:followMode:independent');
    } catch (e) {
      card.note = t('prSettingFailed');
    }
  } else if (action === 'prset:autoMergeCancel') {
    card.confirmGlobalAutoMerge = false;
  } else if (action === 'prset:autoMergeConfirm') {
    var confirmRes = await applyScopedReadyAction(card, settings, 'global', 'merge', msg, { confirmed: true });
    settings = confirmRes.settings;
  } else if (action === 'prset:readyAction:merge' || action === 'prset:readyAction:notify' || action === 'prset:readyAction:silent') {
    var nextReadyAction = action.slice('prset:readyAction:'.length);
    var raRes = await applyScopedReadyAction(card, settings, scope, nextReadyAction, msg, {});
    settings = raRes.settings;
    if (raRes.handedOff) handedOff = true;
    if (raRes.otherOwner) {
      await deliverPrCard(card, settings, null, raRes.otherOwner);
      return;
    }
  } else if (action === 'prset:autoMerge') {
    var curAm = resolvePrSetting(card, settings, scope, 'autoMerge').value;
    var amRes = await applyScopedReadyAction(card, settings, scope, !curAm ? 'merge' : 'notify', msg, {});
    settings = amRes.settings;
    if (amRes.handedOff) handedOff = true;
    if (amRes.otherOwner) {
      await deliverPrCard(card, settings, null, amRes.otherOwner);
      return;
    }
  } else if (action === 'prset:repo-auto-merge' && card.repo) {
    var legacyRepoCur = resolvePrSetting(card, settings, 'repo', 'autoMerge').value;
    var legacyRepoRes = await applyScopedReadyAction(card, settings, 'repo', !legacyRepoCur ? 'merge' : 'notify', msg, {});
    settings = legacyRepoRes.settings;
  } else if ((action === 'prset:pr-auto-merge' || action === 'pr:auto-merge-on' || action === 'pr:auto-merge-off') && card.pr && card.stage === 'open') {
    var legacyPrTarget = action === 'pr:auto-merge-on'
      ? 'merge'
      : action === 'pr:auto-merge-off'
        ? 'notify'
        : (!resolvePrSetting(card, settings, 'pr', 'autoMerge').value ? 'merge' : 'notify');
    var legacyPrRes = await applyScopedReadyAction(card, settings, 'pr', legacyPrTarget, msg, {
      noAutoStartFollow: action === 'pr:auto-merge-on',
    });
    settings = legacyPrRes.settings;
    if (legacyPrRes.handedOff) handedOff = true;
    if (legacyPrRes.otherOwner) {
      await deliverPrCard(card, settings, null, legacyPrRes.otherOwner);
      return;
    }
  } else if ((action === 'prset:model' || action === 'prset:modelPick') && msg.modelSelection) {
    // 新版宿主在卡内下拉框里已选好(并核对过可用),按当前生效范围写入并同步受影响调度。
    try {
      var chosen = await savePrFollowModelForScope(card, settings, scope, msg.modelSelection);
      settings = chosen.settings;
      if (chosen.error) card.note = t('prFollowModelFailed', { detail: chosen.error });
    } catch (e) {
      card.note = t('prSettingFailed');
    }
  } else if (action === 'prset:model' && resolvePrSetting(card, settings, scope, 'followModel').value) {
    // 兼容旧卡片按钮:已经是「指定模型」时不重复打开选择器。
  } else if (action === 'prset:model' && settings.lastFollowModel) {
    try {
      var reused = await savePrFollowModelForScope(card, settings, scope, settings.lastFollowModel.route);
      settings = reused.settings;
    } catch (e) {
      card.note = t('prSettingFailed');
    }
  } else if ((action === 'prset:model' || action === 'prset:modelPick') && typeof cindy.pickModel === 'function') {
    try {
      var picked = await pickPrFollowModel(card, settings, scope, msg);
      settings = picked.settings;
      if (picked.error) card.note = t('prFollowModelFailed', { detail: String(picked.error).slice(0, 120) });
    } catch (e) {
      card.note = t('prSettingFailed');
    }
  } else if (action === 'prset:modelTask') {
    try {
      settings = await applyScopedModelTask(card, settings, scope);
    } catch (e) {
      card.note = t('prSettingFailed');
    }
  } else if ((action === 'pr:refresh' && card.pr && !card.pending) ||
      (action === 'pr:follow' && card.publishPending && effectivePrSettings(card, settings).autoFollow && PR_AGENT_ACTIONS[action](card))) {
    await refreshDegradedPrCard(card, settings, msg);
    return;
  } else if ((action === 'pr:ready' ||
      ((action === 'pr:follow' || action === 'pr:resume') && PR_AGENT_ACTIONS[action](card))) &&
      !(await syncPendingAutoMergeDenial(card))) {
    card.note = t('prAutoMergeFailed');
  } else if (action === 'pr:ready' && card.stage === 'open' && card.pr.draft && !card.following && !card.pending && !card.readyUncertain && !unverifiedLegacyFollow(card) &&
      (!card.scheduleId || (card.scheduleStatus === 'paused' && !boundFollowUnverified(card)))) {
    await markPrReady(card, settings, msg);
    return;
  } else if (action === 'pr:resume' && PR_AGENT_ACTIONS[action](card)) {
    if (!msg.userActionToken) {
      card.note = t('prHandoffFailed');
    } else {
      // Re-check live PR state before resuming: a stale paused card must never
      // re-activate follow-up after the PR turned draft, closed, or merged.
      var freshPr;
      try { freshPr = await fetchPrStatus(card.repo, card.pr.number); }
      catch (e) { freshPr = { err: String(e && e.message || e) }; }
      if (freshPr.err || !freshPr.pr) {
        card.note = t('prFetchFailed', { detail: freshPr.err || 'status' });
      } else {
        card.pr = freshPr.pr;
        card.stage = card.pr.state === 'merged' ? 'merged' : card.pr.state === 'closed' ? 'closed' : 'open';
        if (card.stage === 'merged' || card.stage === 'closed') {
          if (hasCardScheduler() && card.scheduleId) {
            await settleTerminalCardSchedule(card);
            card.note = deriveCardNote(card);
          }
        } else if (card.stage !== 'open' || card.pr.draft) {
          if (hasCardScheduler() && card.scheduleId) {
            try {
              var currentPaused = await prSchedule('schedule_get', { id: card.scheduleId });
              await reconcileBoundSchedule(card, currentPaused, { verifyHook: true });
            } catch (err) {
              card.following = false;
              card.legacyHookRepair = null;
              card.scheduleStatus = 'unverified';
              setCardScheduleError(card, String(err && err.message || err).slice(0, 160), 'read');
            }
            card.note = deriveCardNote(card);
          }
        } else if (hasCardScheduler() && card.scheduleId) {
          await syncCardSchedule(card, settings, 'resume');
        } else {
          var resumeBefore = { pending: card.pending, claimedAt: card.claimedAt };
          card.pending = 'resume';
          stampPrClaim(card);
          if (!(await savePrCard(card))) {
            card.pending = resumeBefore.pending;
            if (resumeBefore.claimedAt === undefined) delete card.claimedAt; else card.claimedAt = resumeBefore.claimedAt;
            card.note = t('prSaveFailed');
          } else {
            var resumeHandoff = await handOffPr(card, action, settings, msg);
            handedOff = resumeHandoff.ok || resumeHandoff.unknown === true;
            if (!handedOff) {
              card.pending = resumeBefore.pending;
              if (resumeBefore.claimedAt === undefined) delete card.claimedAt; else card.claimedAt = resumeBefore.claimedAt;
              await savePrCardRetry(card);
            }
            if (resumeHandoff.unknown) card.note = t('prHandoffUnknown');
            else if (!resumeHandoff.ok) card.note = t('prHandoffFailed');
          }
        }
      }
    }
  } else if ((action === 'pr:pause' || action === 'pr:stop') && hasCardScheduler() && card.scheduleId &&
      (canPausePrFollow(card) || canDeleteBoundPrSchedule(card))) {
    if (!msg.userActionToken) {
      card.note = t('prHandoffFailed');
    } else if (canPausePrFollow(card)) {
      await syncCardSchedule(card, settings, 'pause');
    } else {
      var stopSync = await syncCardSchedule(card, settings, 'stop');
      if (stopSync && stopSync.otherOwner) {
        await deliverPrCard(card, settings, null, stopSync.otherOwner);
        return;
      }
    }
  } else if (action === 'pr:manual-stop' && showManualScheduleInfo(card) && !card.pending) {
    if (card.settingsOpen && !card.manualStopOpen && !hadManualStopNote) {
      card.settingsOpen = false;
      card.manualStopOpen = true;
    } else {
      card.manualStopOpen = hadManualStopNote ? false : !card.manualStopOpen;
    }
  } else if (action === 'pr:open-task' && card.scheduleTargetSessionId) {
    var proxyNav = await handOffPr(card, action, settings, msg, prTaskUrl(card.scheduleTargetSessionId));
    card.note = proxyNav.unknown ? t('prHandoffUnknown') : proxyNav.ok ? null : t('prHandoffFailed');
  } else if (action === 'pr:follow' && PR_AGENT_ACTIONS[action](card)) {
    if (settings.unreadable) {
      card.note = t('prSettingsUnreadable');
    } else {
      var effFollow = effectivePrSettings(card, settings);
      var decoupleBySetting = shouldDecouplePrFollow(card, effFollow);
      var followActionPlan = decoupleBySetting
        ? { reason: 'setting' }
        : (card.publishedHere && hasCardScheduler() ? await planPublishedPrFollow(card, settings, false) : {});
      var needFollowHandoff = false;
      var followIndependentHandoff = Boolean(followActionPlan.reason);
      if (followActionPlan.reason) {
        if (msg.userActionToken && hasCardScheduler()) {
          var decActionSync = await syncCardSchedule(card, settings, 'start', Object.assign({}, followActionPlan, { dedicated: true }));
          if (decActionSync && decActionSync.otherOwner) {
            await deliverPrCard(card, settings, null, decActionSync.otherOwner);
            return;
          }
          if (decActionSync && decActionSync.dedicatedUnsupported) {
            needFollowHandoff = true;
          }
        } else {
          needFollowHandoff = true;
        }
      } else if (msg.userActionToken && hasCardScheduler() && card.publishedHere) {
        var actionSync = await syncCardSchedule(card, settings, 'start', followActionPlan);
        if (actionSync && actionSync.otherOwner) {
          await deliverPrCard(card, settings, null, actionSync.otherOwner);
          return;
        }
      } else {
        needFollowHandoff = true;
      }
      if (needFollowHandoff) {
        // Persist in-progress follow state before sending the handoff so repeated clicks or
        // uncertain outcomes cannot spawn duplicate follow tasks.
        var beforeFollowHandoff = { pending: card.pending, claimedAt: card.claimedAt, claimKind: card.claimKind };
        var restoreFollowHandoff = function () { Object.assign(card, beforeFollowHandoff); };
        card.pending = 'follow';
        stampPrClaim(card);
        card.claimKind = 'handoff';
        if (!(await savePrCard(card))) {
          restoreFollowHandoff();
          card.note = t('prSaveFailed');
        } else {
          var followHandoffOpts = followIndependentHandoff
            ? Object.assign({}, msg, { independentRecovery: true })
            : msg;
          var followHandoffRes = await handOffPr(card, 'pr:follow', settings, followHandoffOpts);
          handedOff = followHandoffRes.ok || followHandoffRes.unknown === true;
          if (!handedOff) {
            restoreFollowHandoff();
            await savePrCardRetry(card);
          }
          if (followHandoffRes.unknown) card.note = t('prHandoffUnknown');
          else if (!followHandoffRes.ok) card.note = t('prHandoffFailed');
        }
      }
    }
  } else if (PR_AGENT_ACTIONS[action] && PR_AGENT_ACTIONS[action](card)) {
    var publishing = action === 'pr:publish' || action === 'pr:draft';
    if ((publishing || action === 'pr:follow') && settings.unreadable) {
      // The settings (and the chosen follow model) travel with the request; sending "everything off" for a read
      // that failed would be wrong.
      card.note = t('prSettingsUnreadable');
    } else {
      // Record the in-progress state before handing the click to the agent: if it cannot be saved nothing is sent,
      // and if the handoff then goes through and a later save is lost, the record already blocks a second send.
      var before = { stage: card.stage, publishingDraft: card.publishingDraft, queued: card.queued, settingsOpen: card.settingsOpen, pending: card.pending };
      var restoreCard = function () { Object.assign(card, before); };
      if (publishing) {
        card.stage = 'publishing';
        card.publishingDraft = action === 'pr:draft';
        card.settingsOpen = false;
      } else {
        card.pending = action === 'pr:follow' ? 'follow' : 'pause';
        stampPrClaim(card);
        // Handed to the task, no permission granted yet: the only kind of wait a deadline may release.
        if (card.pending === 'follow') card.claimKind = 'handoff';
      }
      if (!(await savePrCard(card))) {
        restoreCard();
        card.note = t('prSaveFailed');
      } else {
        // The phone's delivery receipt only covers dispatch to this plugin. Show the saved
        // state while the task is waking up. Ownership was checked in this serialized action.
        if (publishing && await deliverPrCard(card, settings, null, null)) {
          // The host accepts one update per second on the same click.
          nextUpdateAt = Date.now() + 1000;
        }
        var handoff = await handOffPr(card, card.pending === 'pause' ? 'pr:pause' : action, settings, msg);
        // An unclear result (the call threw, or no verdict) may still have reached the agent: keep the in-progress
        // state with its note, so the same action cannot be sent twice. Only a clear refusal restores the buttons.
        handedOff = handoff.ok || handoff.unknown === true;
        if (!handedOff) {
          restoreCard();
          await savePrCardRetry(card);
        } else if (publishing) {
          card.queued = handoff.queued === true;
        }
        if (handoff.unknown) card.note = t('prHandoffUnknown');
        else if (!handoff.ok) card.note = t('prHandoffFailed');
      }
    }
  }
  // Reconcile every preference action, including a PUT whose response was lost.
  // Never render pre-write values as the result or repeat an uncertain mutation.
  if (action.indexOf('prset:') === 0) settings = await readPrSettings();
  if (!card.note && card.stage === 'unverified' && card.statusNote) {
    card.note = card.statusNote;
  }
  var recorded = await savePrCard(card);
  // A normal handoff leaves the working card exactly as shown.
  if (recorded && nextUpdateAt && handedOff && !card.queued && !card.note) return;
  var wait = nextUpdateAt - Date.now();
  if (wait > 0) await new Promise(function (resolve) { setTimeout(resolve, wait); });
  if (!recorded) {
    if (handedOff) {
      // 点击已经交给 Agent:卡片不能退回有按钮的旧状态,否则用户会把同一件事再派一遍。
      // 画交出后的进行中状态(没有操作按钮)并提示先看对话;Agent 之后用 card_id 回写时仍读到旧记录,照常更新。
      card.note = t('prHandedOffSaveFailed');
      await deliverPrCard(card, settings, null, null);
      return;
    }
    // 没存上就不显示新状态(按钮会和记录对不上):重画已保存的那一版并提示。
    var savedLookup = await lookupPrCard(id);
    if (!savedLookup.card) {
      await notifyPrCardUnavailable(msg, savedLookup.status);
      return;
    }
    savedLookup.card.note = t('prSaveFailed');
    await deliverPrCard(savedLookup.card, settings, null, null);
    return;
  }
  // 原地更新被点的卡片:归属已在本轮序列化动作开头核实,无需再扫整目录。
  await deliverPrCard(card, settings, null, null);
}

async function applySettingsPageUpdate(m) {
  return enqueuePr(async function () {
    await ensureLocale();
    var op = m.op || 'set';
    var scope = m.scope || 'global';
    var key = m.key;
    var repo = typeof m.repo === 'string' ? m.repo.trim() : '';
    var settings = await readPrSettings();
    if (settings.unreadable) return { ok: false, message: t('prSettingsReadFailed') };

    if (op === 'reset-repo') {
      if (!PR_REPO_RE.test(repo)) return { ok: false, message: t('prNeedRepo') };
      var rk = repo.toLowerCase();
      var hadAm = Boolean(settings.repoOverrides && settings.repoOverrides[rk] && settings.repoOverrides[rk].autoMerge);
      var hadRepoModelReset = Boolean(settings.repoOverrides && settings.repoOverrides[rk] &&
        Object.prototype.hasOwnProperty.call(settings.repoOverrides[rk], 'followModel'));
      if (hadAm) {
        if (!hasCardScheduler()) return { ok: false, message: t('prAutoMergeFailed') };
        var clr = await syncCardAutoMergePolicy({ op: 'clear-repo', repo: repo });
        if (!clr.ok) return { ok: false, message: t('prAutoMergeFailed') };
      }
      var nextAfterReset;
      try {
        nextAfterReset = await writePrSettings(function (next) {
          if (next.repoOverrides) delete next.repoOverrides[rk];
        });
      } catch (e) {
        if (hadAm) await restoreRepoReadyPolicy(repo, settings).catch(function () {});
        return { ok: false, message: t('prSettingFailed') };
      }
      if (hadRepoModelReset) await syncLiveFollowModelSchedules(null, nextAfterReset, { repo: rk });
      return { ok: true, settings: nextAfterReset };
    }

    if (op === 'reset-repo-key') {
      if (!PR_REPO_RE.test(repo) || !PR_RESETTABLE_KEYS[key]) return { ok: false, message: t('prSettingFailed') };
      var rk2 = repo.toLowerCase();
      var storageKey = key === 'readyAction' ? 'autoMerge' : key;
      if (storageKey === 'autoMerge') {
        if (!hasCardScheduler()) return { ok: false, message: t('prAutoMergeFailed') };
        var clrKey = await syncCardAutoMergePolicy({ op: 'clear-repo', repo: repo });
        if (!clrKey.ok) return { ok: false, message: t('prAutoMergeFailed') };
      }
      var nextAfterKey;
      try {
        nextAfterKey = await writePrSettings(function (next) {
          if (next.repoOverrides && next.repoOverrides[rk2]) {
            delete next.repoOverrides[rk2][storageKey];
            if (Object.keys(next.repoOverrides[rk2]).length === 0) delete next.repoOverrides[rk2];
          }
        });
      } catch (e) {
        if (storageKey === 'autoMerge') await restoreRepoReadyPolicy(repo, settings).catch(function () {});
        return { ok: false, message: t('prSettingFailed') };
      }
      if (storageKey === 'followModel') await syncLiveFollowModelSchedules(null, nextAfterKey, { repo: rk2 });
      return { ok: true, settings: nextAfterKey };
    }

    if (op !== 'set') return { ok: false, message: t('prSettingFailed') };

    if (scope === 'global') {
      if (key === 'readyAction' || key === 'autoMerge') {
        if (!hasCardScheduler()) return { ok: false, message: t('prAutoMergeFailed') };
        var targetGlobalAction = key === 'autoMerge'
          ? (m.value ? 'merge' : 'notify')
          : (typeof m.value === 'string' && PR_READY_ACTIONS[m.value] ? m.value : null);
        if (!targetGlobalAction) return { ok: false, message: t('prSettingFailed') };
        if (targetGlobalAction === 'notify' || targetGlobalAction === 'silent') {
          var gSync = targetGlobalAction === 'silent'
            ? { op: 'silent-global', authorizedAt: Date.now() }
            : { op: 'clear-global' };
          var cg = await syncCardAutoMergePolicy(gSync);
          if (!cg.ok) return { ok: false, message: t('prAutoMergeFailed') };
          try {
            var sgOff = await writePrSettings(function (next) {
              next.autoMergeGlobal = null;
              next.readyAction = targetGlobalAction;
            });
            return { ok: true, settings: sgOff };
          } catch (e) {
            await restoreGlobalReadyPolicy(settings).catch(function () {});
            return { ok: false, message: t('prSettingFailed') };
          }
        }
        var gResolved = await fetchViewerLoginWithGen().catch(function () { return null; });
        if (!gResolved || !gResolved.login || authCacheGen !== gResolved.authGen) return { ok: false, message: t('prAutoMergeActorUnknown') };
        var gActor = gResolved.login;
        var gAt = Date.now();
        var sgRes = await syncCardAutoMergePolicy({ op: 'set-global', actor: gActor, authorizedAt: gAt });
        if (!sgRes.ok) return { ok: false, message: t('prAutoMergeFailed') };
        try {
          var sgOn = await writePrSettings(function (next) {
            next.autoMergeGlobal = { enabled: true, readyAction: 'merge', actor: gActor, authorizedAt: gAt };
            next.readyAction = 'merge';
          });
          return { ok: true, settings: sgOn };
        } catch (e) {
          await restoreGlobalReadyPolicy(settings).catch(function () {});
          return { ok: false, message: t('prSettingFailed') };
        }
      }
      if (key === 'followModel') {
        var gm = m.value === null ? null : (prFollowModelFrom(m.value) || await resolveFollowModelValue(m.value));
        if (m.value !== null && !gm) return { ok: false, message: t('prSettingFailed') };
        var savedGm = await writePrSettings(function (next) {
          next.followModel = gm;
          if (gm) next.lastFollowModel = gm;
        });
        await syncLiveFollowModelSchedules(null, savedGm);
        return { ok: true, settings: savedGm };
      }
      if (!PR_BOOL_SETTING_KEY_SET[key]) return { ok: false, message: t('prSettingFailed') };
      var savedGb = await writePrSettings(function (next) { next[key] = Boolean(m.value); });
      return { ok: true, settings: savedGb };
    }

    if (scope === 'repo') {
      if (!PR_REPO_RE.test(repo)) return { ok: false, message: t('prNeedRepo') };
      var rKey = repo.toLowerCase();
      if (key === 'readyAction' || key === 'autoMerge') {
        if (!hasCardScheduler()) return { ok: false, message: t('prAutoMergeFailed') };
        var targetRepoAction = key === 'autoMerge'
          ? (m.value ? 'merge' : 'notify')
          : (typeof m.value === 'string' && PR_READY_ACTIONS[m.value] ? m.value : null);
        if (!targetRepoAction) return { ok: false, message: t('prSettingFailed') };
        var gAction = prGlobalReadyAction(settings);
        if (targetRepoAction === gAction) {
          var cr = await syncCardAutoMergePolicy({ op: 'clear-repo', repo: repo });
          if (!cr.ok) return { ok: false, message: t('prAutoMergeFailed') };
          try {
            var srClr = await writePrSettings(function (next) {
              if (next.repoOverrides && next.repoOverrides[rKey]) {
                delete next.repoOverrides[rKey].autoMerge;
                if (Object.keys(next.repoOverrides[rKey]).length === 0) delete next.repoOverrides[rKey];
              }
            });
            return { ok: true, settings: srClr };
          } catch (e) {
            await restoreRepoReadyPolicy(repo, settings).catch(function () {});
            return { ok: false, message: t('prSettingFailed') };
          }
        }
        if (targetRepoAction === 'notify' || targetRepoAction === 'silent') {
          var drAt = Date.now();
          var drOp = targetRepoAction === 'silent' ? 'silent-repo' : 'deny-repo';
          var dr = await syncCardAutoMergePolicy({ op: drOp, repo: repo, authorizedAt: drAt });
          if (!dr.ok) return { ok: false, message: t('prAutoMergeFailed') };
          try {
            var srDeny = await writePrSettings(function (next) {
              next.repoOverrides = next.repoOverrides || {};
              next.repoOverrides[rKey] = next.repoOverrides[rKey] || {};
              next.repoOverrides[rKey].autoMerge = { enabled: false, readyAction: targetRepoAction, authorizedAt: drAt, updatedAt: drAt };
            });
            return { ok: true, settings: srDeny };
          } catch (e) {
            await restoreRepoReadyPolicy(repo, settings).catch(function () {});
            return { ok: false, message: t('prSettingFailed') };
          }
        }
        var rResolved = await fetchViewerLoginWithGen().catch(function () { return null; });
        if (!rResolved || !rResolved.login || authCacheGen !== rResolved.authGen) return { ok: false, message: t('prAutoMergeActorUnknown') };
        var rActor = rResolved.login;
        var rAt = Date.now();
        var srRes = await syncCardAutoMergePolicy({ op: 'set-repo', repo: repo, actor: rActor, authorizedAt: rAt });
        if (!srRes.ok) return { ok: false, message: t('prAutoMergeFailed') };
        try {
          var srOn = await writePrSettings(function (next) {
            next.repoOverrides = next.repoOverrides || {};
            next.repoOverrides[rKey] = next.repoOverrides[rKey] || {};
            next.repoOverrides[rKey].autoMerge = { enabled: true, readyAction: 'merge', actor: rActor, authorizedAt: rAt };
          });
          return { ok: true, settings: srOn };
        } catch (e) {
          await restoreRepoReadyPolicy(repo, settings).catch(function () {});
          return { ok: false, message: t('prSettingFailed') };
        }
      }
      if (key === 'followModel') {
        var rm = m.value === null ? null : (prFollowModelFrom(m.value) || await resolveFollowModelValue(m.value));
        if (m.value !== null && !rm) return { ok: false, message: t('prSettingFailed') };
        var savedRm = await writePrSettings(function (next) {
          setRepoOverrideKey(next, rKey, 'followModel', rm);
          if (rm) next.lastFollowModel = rm;
        });
        await syncLiveFollowModelSchedules(null, savedRm, { repo: rKey });
        return { ok: true, settings: savedRm };
      }
      if (!PR_BOOL_SETTING_KEY_SET[key]) return { ok: false, message: t('prSettingFailed') };
      var savedRb = await writePrSettings(function (next) {
        setRepoOverrideKey(next, rKey, key, Boolean(m.value));
      });
      return { ok: true, settings: savedRb };
    }

    return { ok: false, message: t('prSettingFailed') };
  }, 'settings-write');
}

async function pickSettingsPageFollowModel(m) {
  await ensureLocale();
  var scope = m.scope === 'repo' ? 'repo' : 'global';
  var repo = typeof m.repo === 'string' ? m.repo.trim() : '';
  if (scope === 'repo' && !PR_REPO_RE.test(repo)) return { ok: false, message: t('prNeedRepo') };
  if (typeof cindy.pickModel !== 'function') {
    return { ok: false, message: t('prFollowModelFailed', { detail: 'UNAVAILABLE' }) };
  }
  var initialParsed = m.initial ? prFollowModelFrom({ route: m.initial }) : null;
  var initial = initialParsed ? initialParsed.route : null;
  if (!initial) {
    var currentSettings = await readPrSettings();
    if (!currentSettings.unreadable) {
      var currentModel = scope === 'repo'
        ? (currentSettings.repoOverrides && currentSettings.repoOverrides[repo.toLowerCase()] &&
          Object.prototype.hasOwnProperty.call(currentSettings.repoOverrides[repo.toLowerCase()], 'followModel')
          ? currentSettings.repoOverrides[repo.toLowerCase()].followModel
          : currentSettings.followModel)
        : currentSettings.followModel;
      initial = currentModel && currentModel.route ? currentModel.route : null;
    }
  }
  var mobilePageId = typeof m.mobilePageId === 'string' && m.mobilePageId ? m.mobilePageId : '';
  var reqOpts = Object.assign(
    { allowRemote: true },
    initial ? { initial: initial } : {},
    mobilePageId ? { mobilePageId: mobilePageId } : {}
  );
  var picked = await cindy.pickModel(reqOpts);
  if (picked && !picked.ok && picked.errorCode === 'INVALID_REQUEST' && !(initial && initial.agentDeviceId)) {
    // Legacy Desktop hosts whose cindy.pickModel predates allowRemote reject the unknown key;
    // retry without allowRemote only when initial is local (never strip initial.agentDeviceId).
    var legacyOpts = Object.assign(
      initial ? { initial: initial } : {},
      mobilePageId ? { mobilePageId: mobilePageId } : {}
    );
    picked = await cindy.pickModel(legacyOpts);
  }
  if (!picked || picked.ok !== true) {
    if (picked && picked.errorCode === 'CANCELLED') return { ok: true, cancelled: true };
    var detail = String((picked && (picked.message || picked.errorCode)) || 'UNAVAILABLE').slice(0, 120);
    return { ok: false, message: t('prFollowModelFailed', { detail: detail }) };
  }
  return applySettingsPageUpdate({
    op: 'set',
    scope: scope,
    repo: repo,
    key: 'followModel',
    value: picked.cleared === true ? null : picked.route,
  });
}

async function applyActionsSettingsPageUpdate(m) {
  return enqueueActions(async function () {
    await ensureLocale();
    var op = m.op;
    var scope = m.scope === 'repo' ? 'repo' : 'global';
    var repo = typeof m.repo === 'string' ? m.repo.trim() : '';
    var key = typeof m.key === 'string' ? m.key : '';
    var settings = await readActionsSettings();
    if (settings.unreadable) return { ok: false, message: t('actionsSettingsReadFailed') };

    if (op === 'reset-repo') {
      if (!PR_REPO_RE.test(repo)) return { ok: false, message: t('prNeedRepo') };
      var rrKey = repo.toLowerCase();
      var savedReset = await writeActionsSettings(function (next) {
        if (next.repoOverrides) delete next.repoOverrides[rrKey];
      });
      await syncLiveActionsModelSchedules(null, savedReset, { repo: rrKey });
      return { ok: true, settings: savedReset };
    }

    if (op === 'reset-repo-key') {
      if (!PR_REPO_RE.test(repo)) return { ok: false, message: t('prNeedRepo') };
      if (ACTIONS_SETTING_KEYS.indexOf(key) < 0) return { ok: false, message: t('prSettingFailed') };
      var rkKey = repo.toLowerCase();
      var savedRk = await writeActionsSettings(function (next) {
        if (next.repoOverrides && next.repoOverrides[rkKey]) {
          delete next.repoOverrides[rkKey][key];
          if (Object.keys(next.repoOverrides[rkKey]).length === 0) delete next.repoOverrides[rkKey];
        }
      });
      if (key === 'notifyModel') await syncLiveActionsModelSchedules(null, savedRk, { repo: rkKey });
      return { ok: true, settings: savedRk };
    }

    if (op !== 'set') return { ok: false, message: t('prSettingFailed') };

    if (scope === 'global') {
      if (key === 'cardEnabled' || key === 'autoNotify') {
        var savedGb = await writeActionsSettings(function (next) { next[key] = Boolean(m.value); });
        return { ok: true, settings: savedGb };
      }
      if (key === 'notifyRule') {
        if (typeof m.value !== 'string' || !ACTIONS_NOTIFY_RULES[m.value]) return { ok: false, message: t('prSettingFailed') };
        var savedGr = await writeActionsSettings(function (next) { next.notifyRule = m.value; });
        return { ok: true, settings: savedGr };
      }
      if (key === 'notifyModel') {
        var gm = m.value === null ? null : (prFollowModelFrom(m.value) || await resolveFollowModelValue(m.value));
        if (m.value !== null && !gm) return { ok: false, message: t('prSettingFailed') };
        var savedGm = await writeActionsSettings(function (next) {
          next.notifyModel = gm;
          if (gm) next.lastNotifyModel = gm;
        });
        await syncLiveActionsModelSchedules(null, savedGm);
        return { ok: true, settings: savedGm };
      }
      return { ok: false, message: t('prSettingFailed') };
    }

    if (scope === 'repo') {
      if (!PR_REPO_RE.test(repo)) return { ok: false, message: t('prNeedRepo') };
      var rKey = repo.toLowerCase();
      if (key === 'cardEnabled' || key === 'autoNotify') {
        var savedRb = await writeActionsSettings(function (next) {
          setActionsRepoOverrideKey(next, rKey, key, Boolean(m.value));
        });
        return { ok: true, settings: savedRb };
      }
      if (key === 'notifyRule') {
        if (typeof m.value !== 'string' || !ACTIONS_NOTIFY_RULES[m.value]) return { ok: false, message: t('prSettingFailed') };
        var savedRr = await writeActionsSettings(function (next) {
          setActionsRepoOverrideKey(next, rKey, 'notifyRule', m.value);
        });
        return { ok: true, settings: savedRr };
      }
      if (key === 'notifyModel') {
        var rm = m.value === null ? null : (prFollowModelFrom(m.value) || await resolveFollowModelValue(m.value));
        if (m.value !== null && !rm) return { ok: false, message: t('prSettingFailed') };
        var savedRm = await writeActionsSettings(function (next) {
          setActionsRepoOverrideKey(next, rKey, 'notifyModel', rm);
          if (rm) next.lastNotifyModel = rm;
        });
        await syncLiveActionsModelSchedules(null, savedRm, { repo: rKey });
        return { ok: true, settings: savedRm };
      }
      return { ok: false, message: t('prSettingFailed') };
    }

    return { ok: false, message: t('prSettingFailed') };
  });
}

async function pickActionsSettingsPageModel(m) {
  await ensureLocale();
  var scope = m.scope === 'repo' ? 'repo' : 'global';
  var repo = typeof m.repo === 'string' ? m.repo.trim() : '';
  if (scope === 'repo' && !PR_REPO_RE.test(repo)) return { ok: false, message: t('prNeedRepo') };
  if (typeof cindy.pickModel !== 'function') {
    return { ok: false, message: t('prFollowModelFailed', { detail: 'UNAVAILABLE' }) };
  }
  var initialParsed = m.initial ? prFollowModelFrom({ route: m.initial }) : null;
  var initial = initialParsed ? initialParsed.route : null;
  if (!initial) {
    var currentSettings = await readActionsSettings();
    if (!currentSettings.unreadable) {
      var currentModel = resolveActionsSetting(scope === 'repo' ? repo : '', currentSettings, scope, 'notifyModel').value;
      initial = currentModel && currentModel.route ? currentModel.route : null;
    }
  }
  var mobilePageId = typeof m.mobilePageId === 'string' && m.mobilePageId ? m.mobilePageId : '';
  var reqOpts = Object.assign(
    { allowRemote: true },
    initial ? { initial: initial } : {},
    mobilePageId ? { mobilePageId: mobilePageId } : {}
  );
  var picked = await cindy.pickModel(reqOpts);
  if (picked && !picked.ok && picked.errorCode === 'INVALID_REQUEST' && !(initial && initial.agentDeviceId)) {
    var legacyOpts = Object.assign(
      initial ? { initial: initial } : {},
      mobilePageId ? { mobilePageId: mobilePageId } : {}
    );
    picked = await cindy.pickModel(legacyOpts);
  }
  if (!picked || picked.ok !== true) {
    if (picked && picked.errorCode === 'CANCELLED') return { ok: true, cancelled: true };
    var detail = String((picked && (picked.message || picked.errorCode)) || 'UNAVAILABLE').slice(0, 120);
    return { ok: false, message: t('prFollowModelFailed', { detail: detail }) };
  }
  return applyActionsSettingsPageUpdate({
    op: 'set',
    scope: scope,
    repo: repo,
    key: 'notifyModel',
    value: picked.cleared === true ? null : picked.route,
  });
}

/* ── Agent 可读写的插件设置（ghost.json agentSettings） ──
 * 与设置页共用存储和保存函数。新增设置项时同时补进这里,否则 Agent 看得到界面却改不了。
 * 边界:开启自动合并、开启改写提交重推是用户授权,只能由用户在界面确认;Agent 可读、可关闭。 */

var AGENT_PR_BOOLS = { auto_follow: 'autoFollow', auto_rename: 'autoRename', auto_archive: 'autoArchive', independent_follow: 'independentFollow' };
var AGENT_ACTIONS_BOOLS = { card_enabled: 'cardEnabled', auto_notify: 'autoNotify' };
var AGENT_INHERIT = 'inherit';
var AGENT_MODEL_FIELDS = ['model_agent_kind', 'provider_id', 'model', 'effort', 'fast_mode', 'agent_device_id', 'model_group', 'label'];
var hasOwnKey = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); };

function isPlainRecord(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function agentSettingError(code, message) {
  var err = new Error(message);
  err.agentCode = code;
  return err;
}

function agentNeedsUser(setting) {
  return agentSettingError('USER_CONFIRMATION_REQUIRED', t('agentSettingsNeedsUser', { setting: setting }));
}

function agentPrSettingsValue(settings) {
  var defaults = {};
  Object.keys(AGENT_PR_BOOLS).forEach(function (field) { defaults[field] = settings[AGENT_PR_BOOLS[field]] === true; });
  defaults.ready_action = prGlobalReadyAction(settings);
  defaults.ci_retry_repush = settings.ciRetryRepush === true;
  defaults.follow_model = actionsModelForSchedule(settings.followModel);
  var repos = {};
  Object.keys(settings.repoOverrides || {}).sort().forEach(function (repo) {
    var ov = settings.repoOverrides[repo];
    var out = {};
    Object.keys(AGENT_PR_BOOLS).forEach(function (field) {
      if (typeof ov[AGENT_PR_BOOLS[field]] === 'boolean') out[field] = ov[AGENT_PR_BOOLS[field]];
    });
    var ready = prRepoEntryReadyAction(ov.autoMerge);
    if (ready) out.ready_action = ready;
    if (hasOwnKey(ov, 'followModel')) out.follow_model = actionsModelForSchedule(ov.followModel);
    if (Object.keys(out).length) repos[repo] = out;
  });
  return { defaults: defaults, repos: repos };
}

function agentActionsSettingsValue(settings) {
  var repos = {};
  Object.keys(settings.repoOverrides || {}).sort().forEach(function (repo) {
    var ov = settings.repoOverrides[repo];
    var out = {};
    Object.keys(AGENT_ACTIONS_BOOLS).forEach(function (field) {
      if (typeof ov[AGENT_ACTIONS_BOOLS[field]] === 'boolean') out[field] = ov[AGENT_ACTIONS_BOOLS[field]];
    });
    if (ov.notifyRule) out.notify_rule = ov.notifyRule;
    if (hasOwnKey(ov, 'notifyModel')) out.notify_model = actionsModelForSchedule(ov.notifyModel);
    if (Object.keys(out).length) repos[repo] = out;
  });
  return {
    defaults: {
      card_enabled: settings.cardEnabled !== false,
      auto_notify: settings.autoNotify === true,
      notify_rule: actionsNotifyRuleFrom(settings.notifyRule),
      notify_model: actionsModelForSchedule(settings.notifyModel),
    },
    repos: repos,
  };
}

/** 内容指纹 + 写入序号:界面改动会变指纹,Agent 每次提交会变序号,所以重复提交同一个值也有新版本。 */
function agentSettingRevision(value, count) {
  var text = JSON.stringify(value);
  var a = 0x811c9dc5, b = 0x1b873593;
  for (var i = 0; i < text.length; i++) {
    var c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x5bd1e995) >>> 0;
    b = (b ^ (b >>> 15)) >>> 0;
  }
  return count + '-' + a.toString(16) + b.toString(16);
}

function agentRevisionCount(section) {
  var n = isPlainRecord(section) ? Number(section.agentRevision) : 0;
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

/** Agent 传来的模型换成宿主选择器的组合,并向所选运行位置核对确实提供,避免存下一个跑不起来的组合。 */
async function agentModelRoute(value, current, field) {
  if (value === null) return null;
  var shape = field + ' (null, or {model_agent_kind: "claude-code"|"codex"|"pi"|"acp", provider_id, model, effort?, fast_mode?, agent_device_id?, model_group?})';
  var invalid = function () { return agentSettingError('SETTING_VALUE_INVALID', t('required', { fields: shape })); };
  if (!isPlainRecord(value) || Object.keys(value).some(function (k) { return AGENT_MODEL_FIELDS.indexOf(k) < 0; })) throw invalid();
  var kind = value.model_agent_kind;
  var device = value.agent_device_id === undefined || value.agent_device_id === null || value.agent_device_id === 'local' ? '' : value.agent_device_id;
  var group = value.model_group === undefined || value.model_group === null ? '' : value.model_group;
  if ((kind !== 'claude-code' && kind !== 'codex' && kind !== 'pi' && kind !== 'acp') || typeof device !== 'string' || typeof group !== 'string' ||
      typeof value.provider_id !== 'string' || !value.provider_id || typeof value.model !== 'string' || !value.model) throw invalid();
  group = group.trim();
  var route = {
    agentKind: kind === 'claude-code' ? 'cc' : kind, providerId: value.provider_id, model: value.model,
    effort: value.effort === undefined || value.effort === null ? '' : value.effort,
    fastMode: value.fast_mode === undefined || value.fast_mode === null ? false : value.fast_mode,
  };
  if (device) route.agentDeviceId = device;
  if (group) route.modelGroup = group;
  if (!prFollowModelFrom({ route: route })) throw invalid();
  // 原样写回当前值不算重新选择,来源暂时离线也不该挡住对其他项的修改。
  if (current && sameFollowModel(current, { route: route })) return current;

  var readCatalog = async function (path) {
    try {
      var res = await fetch(path);
      var data = res && res.ok !== false ? await res.json() : null;
      return data && Array.isArray(data.models) ? data : null;
    } catch (e) { return null; }
  };
  var groupKnown = false;
  if (group) {
    var local = await readCatalog('/agent-models');
    if (!local) throw agentSettingError('MODEL_CATALOG_UNAVAILABLE', t('agentSettingsModelUnverified'));
    groupKnown = Array.isArray(local.modelGroups) && local.modelGroups.some(function (g) { return g && g.id === group; });
    // src: 是选择器给合并来源的内部编号,不在路由列表里,只能靠下面的具体模型核对。
    if (!groupKnown && group.indexOf('src:') !== 0) {
      throw agentSettingError('MODEL_GROUP_NOT_FOUND', t('agentSettingsGroupMissing', { group: group }));
    }
  }
  var catalog = await readCatalog(device ? '/agent-models?agent_device_id=' + encodeURIComponent(device) : '/agent-models');
  if (!catalog && !groupKnown) throw agentSettingError('MODEL_CATALOG_UNAVAILABLE', t('agentSettingsModelUnverified'));
  var hit = catalog && catalog.models.find(function (m) {
    return m && m.id === route.model && m.providerId === route.providerId && (m.agent === undefined || m.agent === kind);
  });
  if (!hit && !groupKnown) {
    throw agentSettingError('MODEL_NOT_OFFERED', t('agentSettingsModelMissing', { model: route.model, provider: route.providerId }));
  }
  if (hit && !route.effort && typeof hit.defaultEffort === 'string') route.effort = hit.defaultEffort;
  if (hit && route.effort && Array.isArray(hit.efforts) && hit.efforts.length && hit.efforts.indexOf(route.effort) < 0) {
    throw agentSettingError('SETTING_VALUE_INVALID', t('required', { fields: field + '.effort (' + hit.efforts.join('|') + ')' }));
  }
  return resolveFollowModelValue(route);
}

/** 只收本项声明过的字段;repos 的值为 null 表示清掉该仓库的全部单独设置。 */
function agentSettingPatchShape(value, defaultFields, repoFields) {
  var bad = function (fields) { return agentSettingError('SETTING_VALUE_INVALID', t('required', { fields: fields })); };
  var only = function (record, allowed) { return Object.keys(record).every(function (k) { return allowed.indexOf(k) >= 0; }); };
  if (!isPlainRecord(value) || !only(value, ['defaults', 'repos']) || !Object.keys(value).length) throw bad('value ({defaults?, repos?})');
  var defaults = value.defaults === undefined ? {} : value.defaults;
  if (!isPlainRecord(defaults) || !only(defaults, defaultFields)) throw bad('defaults {' + defaultFields.join(', ') + '}');
  var rawRepos = value.repos === undefined ? {} : value.repos;
  if (!isPlainRecord(rawRepos)) throw bad('repos {"owner/repo": {...}}');
  var repos = {};
  Object.keys(rawRepos).forEach(function (name) {
    var repo = name.trim().toLowerCase();
    var fields = rawRepos[name];
    if (!PR_REPO_RE.test(repo) || hasOwnKey(repos, repo)) throw bad('repos {"owner/repo": {...}}');
    if (fields !== null && (!isPlainRecord(fields) || !only(fields, repoFields))) throw bad('repos["' + repo + '"] {' + repoFields.join(', ') + '}');
    repos[repo] = fields;
  });
  return { defaults: defaults, repos: repos };
}

function agentBool(value, field) {
  if (typeof value !== 'boolean') throw agentSettingError('SETTING_VALUE_INVALID', t('required', { fields: field + ' (boolean)' }));
  return value;
}

function dropRepoOverride(next, repo, key) {
  var ov = next.repoOverrides && next.repoOverrides[repo];
  if (!ov) return;
  delete ov[key];
  if (Object.keys(ov).length === 0) delete next.repoOverrides[repo];
}

/** 把补丁解析成一组改动函数:预演和真正落盘用同一组,结果必然一致。 */
async function agentPrSettingsChanges(patch, settings, now) {
  var changes = [];
  var modelScopes = [];
  var readyValue = function (value, field) {
    if (typeof value !== 'string' || !PR_READY_ACTIONS[value]) {
      throw agentSettingError('SETTING_VALUE_INVALID', t('required', { fields: field + ' ("notify"|"silent"|"merge")' }));
    }
    return value;
  };
  var d = patch.defaults;
  Object.keys(AGENT_PR_BOOLS).forEach(function (field) {
    if (!hasOwnKey(d, field)) return;
    var on = agentBool(d[field], 'defaults.' + field);
    changes.push(function (next) { next[AGENT_PR_BOOLS[field]] = on; });
  });
  if (hasOwnKey(d, 'ci_retry_repush')) {
    var retry = agentBool(d.ci_retry_repush, 'defaults.ci_retry_repush');
    changes.push(function (next) { next.ciRetryRepush = retry; });
  }
  if (hasOwnKey(d, 'ready_action')) {
    var globalReady = readyValue(d.ready_action, 'defaults.ready_action');
    changes.push(function (next) {
      if (prGlobalReadyAction(next) === globalReady) return;
      if (globalReady === 'merge') throw agentNeedsUser('ready_action');
      next.autoMergeGlobal = null;
      next.readyAction = globalReady;
    });
  }
  if (hasOwnKey(d, 'follow_model')) {
    var globalModel = await agentModelRoute(d.follow_model, settings.followModel, 'defaults.follow_model');
    if (!sameFollowModel(globalModel, settings.followModel)) modelScopes.push('');
    changes.push(function (next) {
      next.followModel = globalModel;
      if (globalModel) next.lastFollowModel = globalModel;
    });
  }
  var repoNames = Object.keys(patch.repos);
  for (var i = 0; i < repoNames.length; i++) {
    await (async function (repo, fields) {
      var prev = (settings.repoOverrides && settings.repoOverrides[repo]) || {};
      if (fields === null) {
        if (hasOwnKey(prev, 'followModel')) modelScopes.push(repo);
        changes.push(function (next) { if (next.repoOverrides) delete next.repoOverrides[repo]; });
        return;
      }
      Object.keys(AGENT_PR_BOOLS).forEach(function (field) {
        if (!hasOwnKey(fields, field)) return;
        var key = AGENT_PR_BOOLS[field];
        if (fields[field] === AGENT_INHERIT) { changes.push(function (next) { dropRepoOverride(next, repo, key); }); return; }
        var on = agentBool(fields[field], 'repos["' + repo + '"].' + field);
        changes.push(function (next) { setRepoOverrideKey(next, repo, key, on); });
      });
      if (hasOwnKey(fields, 'ready_action')) {
        var ready = fields.ready_action === AGENT_INHERIT ? null : readyValue(fields.ready_action, 'repos["' + repo + '"].ready_action');
        changes.push(function (next) {
          var entry = next.repoOverrides && next.repoOverrides[repo] && next.repoOverrides[repo].autoMerge;
          if (ready && prRepoEntryReadyAction(entry) === ready) return;
          if (!ready || ready === prGlobalReadyAction(next)) { dropRepoOverride(next, repo, 'autoMerge'); return; }
          // 授权记录(谁、何时同意)只能来自用户本人的确认,这里从不代为生成。
          if (ready === 'merge') throw agentNeedsUser(repo + ' ready_action');
          next.repoOverrides = next.repoOverrides || {};
          next.repoOverrides[repo] = next.repoOverrides[repo] || {};
          next.repoOverrides[repo].autoMerge = { enabled: false, readyAction: ready, authorizedAt: now, updatedAt: now };
        });
      }
      if (hasOwnKey(fields, 'follow_model')) {
        var prevModel = hasOwnKey(prev, 'followModel') ? prev.followModel : settings.followModel;
        if (fields.follow_model === AGENT_INHERIT) {
          changes.push(function (next) { dropRepoOverride(next, repo, 'followModel'); });
        } else {
          var model = await agentModelRoute(fields.follow_model, prevModel, 'repos["' + repo + '"].follow_model');
          changes.push(function (next) {
            setRepoOverrideKey(next, repo, 'followModel', model);
            if (model) next.lastFollowModel = model;
          });
        }
        modelScopes.push(repo);
      }
    })(repoNames[i], patch.repos[repoNames[i]]);
  }
  return { apply: function (next) { changes.forEach(function (change) { change(next); }); }, modelScopes: modelScopes };
}

/** 任何范围从「不自动合并」变成「自动合并」,或打开改写提交重推,都需要用户本人在界面确认。 */
function agentPrWideningScope(before, after) {
  if (after.ciRetryRepush && !before.ciRetryRepush) return 'ci_retry_repush';
  if (prGlobalReadyAction(after) === 'merge' && prGlobalReadyAction(before) !== 'merge') return 'ready_action';
  var action = function (settings, repo) {
    var ov = settings.repoOverrides && settings.repoOverrides[repo];
    return prRepoEntryReadyAction(ov && ov.autoMerge) || prGlobalReadyAction(settings);
  };
  var repos = Object.keys(Object.assign({}, before.repoOverrides, after.repoOverrides));
  var widened = repos.find(function (repo) { return action(after, repo) === 'merge' && action(before, repo) !== 'merge'; });
  return widened ? widened + ' ready_action' : '';
}

/** 自动合并策略另有一份给后台检查读取,设置落盘前先同步;返回需要同步的步骤。 */
function agentPrPolicySteps(before, after, now) {
  var steps = [];
  var globalAfter = prGlobalReadyAction(after);
  if (globalAfter !== prGlobalReadyAction(before)) {
    steps.push({
      params: globalAfter === 'silent' ? { op: 'silent-global', authorizedAt: now } : { op: 'clear-global' },
      undo: function () { return restoreGlobalReadyPolicy(before); },
    });
  }
  var entryAction = function (settings, repo) {
    var ov = settings.repoOverrides && settings.repoOverrides[repo];
    return prRepoEntryReadyAction(ov && ov.autoMerge);
  };
  Object.keys(Object.assign({}, before.repoOverrides, after.repoOverrides)).forEach(function (repo) {
    var target = entryAction(after, repo);
    if (target === entryAction(before, repo)) return;
    steps.push({
      params: target === null ? { op: 'clear-repo', repo: repo }
        : { op: target === 'silent' ? 'silent-repo' : 'deny-repo', repo: repo, authorizedAt: now },
      undo: function () { return restoreRepoReadyPolicy(repo, before); },
    });
  });
  return steps;
}

/** 在 /kv 事务里再核对一次版本并推进写入序号。 */
function agentRevisionGuard(section, read, revision) {
  return function (kv) {
    var count = agentRevisionCount(kv[section]);
    if (agentSettingRevision(read(kv), count) !== revision) throw agentSettingError('SETTING_REVISION_CHANGED', t('agentSettingsChanged'));
    kv[section] = Object.assign({}, isPlainRecord(kv[section]) ? kv[section] : {}, { agentRevision: count + 1 });
  };
}

var AGENT_SETTINGS = {
  pr_follow: {
    section: 'prCard',
    read: function (kv) { return agentPrSettingsValue(prSettingsFrom(kv)); },
    enqueue: function (fn, write) { return enqueuePr(fn, write ? 'settings-write' : 'settings-read'); },
    update: async function (value, kv, guard) {
      var now = Date.now();
      var before = prSettingsFrom(kv);
      var patch = agentSettingPatchShape(value,
        Object.keys(AGENT_PR_BOOLS).concat(['ready_action', 'ci_retry_repush', 'follow_model']),
        Object.keys(AGENT_PR_BOOLS).concat(['ready_action', 'follow_model']));
      var plan = await agentPrSettingsChanges(patch, before, now);
      var after = prSettingsFrom(kv);
      plan.apply(after);
      var widened = agentPrWideningScope(before, after);
      if (widened) throw agentNeedsUser(widened);
      var steps = agentPrPolicySteps(before, after, now);
      if (steps.length && !hasCardScheduler()) throw agentSettingError('SETTING_UPDATE_FAILED', t('prAutoMergeFailed'));
      var started = [];
      var undo = async function () {
        for (var u = started.length - 1; u >= 0; u--) await started[u].undo().catch(function () {});
      };
      for (var i = 0; i < steps.length; i++) {
        started.push(steps[i]);
        var synced = await syncCardAutoMergePolicy(steps[i].params);
        if (!synced.ok) {
          await undo();
          throw agentSettingError('SETTING_UPDATE_FAILED', t('prAutoMergeFailed'));
        }
      }
      var saved;
      try { saved = await writePrSettings(plan.apply, guard); }
      catch (e) { await undo(); throw e; }
      if (plan.modelScopes.length) {
        var onlyRepo = plan.modelScopes.length === 1 ? plan.modelScopes[0] : '';
        await syncLiveFollowModelSchedules(null, saved, onlyRepo ? { repo: onlyRepo } : {});
      }
    },
  },
  actions_card: {
    section: 'actionsCard',
    read: function (kv) { return agentActionsSettingsValue(actionsSettingsFrom(kv)); },
    enqueue: function (fn) { return enqueueActions(fn); },
    update: async function (value, kv, guard) {
      var before = actionsSettingsFrom(kv);
      var fields = Object.keys(AGENT_ACTIONS_BOOLS).concat(['notify_rule', 'notify_model']);
      var patch = agentSettingPatchShape(value, fields, fields);
      var changes = [];
      var modelScopes = [];
      var ruleValue = function (rule, field) {
        if (typeof rule !== 'string' || !ACTIONS_NOTIFY_RULES[rule]) {
          throw agentSettingError('SETTING_VALUE_INVALID', t('required', { fields: field + ' ("' + Object.keys(ACTIONS_NOTIFY_RULES).join('"|"') + '")' }));
        }
        return rule;
      };
      var scopes = [''].concat(Object.keys(patch.repos));
      for (var i = 0; i < scopes.length; i++) {
        await (async function (repo) {
          var src = repo ? patch.repos[repo] : patch.defaults;
          var label = repo ? 'repos["' + repo + '"].' : 'defaults.';
          var prev = (repo && before.repoOverrides[repo]) || {};
          if (src === null) {
            if (hasOwnKey(prev, 'notifyModel')) modelScopes.push(repo);
            changes.push(function (next) { delete next.repoOverrides[repo]; });
            return;
          }
          var put = function (key, v) {
            changes.push(function (next) {
              if (!repo) next[key] = v;
              else if (v === AGENT_INHERIT) dropRepoOverride(next, repo, key);
              else setActionsRepoOverrideKey(next, repo, key, v);
            });
          };
          Object.keys(AGENT_ACTIONS_BOOLS).forEach(function (field) {
            if (!hasOwnKey(src, field)) return;
            put(AGENT_ACTIONS_BOOLS[field], repo && src[field] === AGENT_INHERIT ? AGENT_INHERIT : agentBool(src[field], label + field));
          });
          if (hasOwnKey(src, 'notify_rule')) {
            put('notifyRule', repo && src.notify_rule === AGENT_INHERIT ? AGENT_INHERIT : ruleValue(src.notify_rule, label + 'notify_rule'));
          }
          if (hasOwnKey(src, 'notify_model')) {
            var current = hasOwnKey(prev, 'notifyModel') ? prev.notifyModel : before.notifyModel;
            var model = repo && src.notify_model === AGENT_INHERIT ? AGENT_INHERIT : await agentModelRoute(src.notify_model, current, label + 'notify_model');
            put('notifyModel', model);
            if (model && model !== AGENT_INHERIT) changes.push(function (next) { next.lastNotifyModel = model; });
            if (repo || !sameFollowModel(model, before.notifyModel)) modelScopes.push(repo);
          }
        })(scopes[i]);
      }
      var saved = await writeActionsSettings(function (next) { changes.forEach(function (change) { change(next); }); }, guard);
      if (modelScopes.length) {
        var onlyRepo = modelScopes.length === 1 ? modelScopes[0] : '';
        await syncLiveActionsModelSchedules(null, saved, onlyRepo ? { repo: onlyRepo } : {});
      }
    },
  },
};

function agentSettingSnapshot(setting, kv) {
  var value = setting.read(kv);
  return { value: value, revision: agentSettingRevision(value, agentRevisionCount(kv[setting.section])) };
}

async function readAgentSetting(args) {
  await ensureLocale();
  var key = args && args.key;
  if (typeof key !== 'string' || !hasOwnKey(AGENT_SETTINGS, key)) return fail(t('required', { fields: 'key (' + Object.keys(AGENT_SETTINGS).join('|') + ')' }));
  var setting = AGENT_SETTINGS[key];
  return setting.enqueue(async function () {
    var kv;
    try { kv = await readKv(); } catch (e) { return fail(t('prSettingsReadFailed')); }
    return { ok: true, result: agentSettingSnapshot(setting, kv) };
  }, false);
}

async function updateAgentSetting(args) {
  await ensureLocale();
  var a = isPlainRecord(args) ? args : {};
  if (typeof a.key !== 'string' || !hasOwnKey(AGENT_SETTINGS, a.key)) return fail(t('required', { fields: 'key (' + Object.keys(AGENT_SETTINGS).join('|') + ')' }));
  if (typeof a.revision !== 'string' || !a.revision) return fail(t('required', { fields: 'revision' }));
  var setting = AGENT_SETTINGS[a.key];
  return setting.enqueue(async function () {
    var kv;
    try { kv = await readKv(); } catch (e) { return fail(t('prSettingsReadFailed')); }
    var refused = function (err) {
      return { ok: true, result: { ok: false, errorCode: err.agentCode, message: err.message } };
    };
    if (agentSettingSnapshot(setting, kv).revision !== a.revision) {
      return refused(agentSettingError('SETTING_REVISION_CHANGED', t('agentSettingsChanged')));
    }
    var committed = null;
    var guard = agentRevisionGuard(setting.section, setting.read, a.revision);
    try {
      await setting.update(a.value, kv, function (fresh) {
        guard(fresh);
        committed = fresh;
      });
    } catch (e) {
      if (e && e.agentCode) return refused(e);
      return fail(t('prSettingFailed'));
    }
    return { ok: true, result: Object.assign({ ok: true }, agentSettingSnapshot(setting, committed)) };
  }, true);
}

/* ── 设置页测试连接(BroadcastChannel;settings.js 先 /wake 再广播) ── */

var bc = new BroadcastChannel('cindy-github');
var seenTestReqs = {};

bc.onmessage = function (ev) {
  var m = ev && ev.data;
  if (m && m.type === 'auth-changed') {
    invalidateAuthCaches();
    return;
  }
  if (m && m.type === 'pr-settings-ping') {
    bc.postMessage({ type: 'pr-settings-ready', reqId: m.reqId });
    return;
  }
  if (m && m.type === 'pr-settings-save') {
    void setPrAutoFollow(m.enabled).then(function (r) {
      bc.postMessage({ type: 'pr-settings-saved', reqId: m.reqId, ok: r.ok });
    }, function () {
      bc.postMessage({ type: 'pr-settings-saved', reqId: m.reqId, ok: false });
    });
    return;
  }
  if (m && m.type === 'pr-settings-update' && m.reqId) {
    void applySettingsPageUpdate(m).then(function (r) {
      bc.postMessage({
        type: 'pr-settings-updated', reqId: m.reqId, ok: Boolean(r && r.ok),
        settings: r && r.settings, message: r && r.message,
      });
    }, function (err) {
      bc.postMessage({
        type: 'pr-settings-updated', reqId: m.reqId, ok: false,
        message: String(err && err.message || err),
      });
    });
    return;
  }
  if (m && m.type === 'pr-settings-pick-model' && m.reqId) {
    void pickSettingsPageFollowModel(m).then(function (r) {
      bc.postMessage({
        type: 'pr-settings-updated', reqId: m.reqId, ok: Boolean(r && r.ok),
        cancelled: Boolean(r && r.cancelled),
        settings: r && r.settings, message: r && r.message,
      });
    }, function (err) {
      bc.postMessage({
        type: 'pr-settings-updated', reqId: m.reqId, ok: false,
        message: String(err && err.message || err),
      });
    });
    return;
  }
  if (m && m.type === 'actions-settings-update' && m.reqId) {
    void applyActionsSettingsPageUpdate(m).then(function (r) {
      bc.postMessage({
        type: 'actions-settings-updated', reqId: m.reqId, ok: Boolean(r && r.ok),
        settings: r && r.settings, message: r && r.message,
      });
    }, function (err) {
      bc.postMessage({
        type: 'actions-settings-updated', reqId: m.reqId, ok: false,
        message: String(err && err.message || err),
      });
    });
    return;
  }
  if (m && m.type === 'actions-settings-pick-model' && m.reqId) {
    void pickActionsSettingsPageModel(m).then(function (r) {
      bc.postMessage({
        type: 'actions-settings-updated', reqId: m.reqId, ok: Boolean(r && r.ok),
        cancelled: Boolean(r && r.cancelled),
        settings: r && r.settings, message: r && r.message,
      });
    }, function (err) {
      bc.postMessage({
        type: 'actions-settings-updated', reqId: m.reqId, ok: false,
        message: String(err && err.message || err),
      });
    });
    return;
  }
  if (!m || m.type !== 'test-connection' || !m.reqId) return;
  if (seenTestReqs[m.reqId]) return;
  // 去重表只为吸收 settings 页的重发风暴,超量直接清零重来(常驻期不泄漏)。
  if (Object.keys(seenTestReqs).length > 200) seenTestReqs = {};
  seenTestReqs[m.reqId] = 1;
  void (async function () {
    // 失败原因会回显到设置页并走系统提示,先对齐宿主当前语言。
    await ensureLocale();
    invalidateAuthCaches();
    var r = await api({ url: API + '/user' });
    if (r.err) {
      bc.postMessage({ type: 'test-connection-result', reqId: m.reqId, ok: false, message: r.err });
      // 结果同时走系统提示(notify 槽,主机画壳带身份头):失败也报,tone 区分。
      // 限速 5 秒内的重复点击会被主机拒(ok:false),页面内 status 仍在,不补救。
      void cindy.send({ type: 'notify', text: t('testFailedNotify', { detail: String(r.err).slice(0, 150) }), tone: 'error' });
      return;
    }
    // 注:scope 信息在 X-OAuth-Scopes 响应头里,但主机响应头白名单不透传
    // 自定义头,沙箱拿不到——只报用户名,不做 scope 展示。
    var login = (r.data && r.data.login) || '';
    bc.postMessage({
      type: 'test-connection-result', reqId: m.reqId, ok: true,
      login: login, name: (r.data && r.data.name) || '',
    });
    void cindy.send({ type: 'notify', text: t('testSucceededNotify', { login: login }), tone: 'success' });
  })();
};

/* ── Actions progress cards ── */

var ACTIONS_CARD_ID = /^[A-Za-z0-9_:-]{1,160}$/;
var ACTIONS_SHA = /^[a-f0-9]{40}$/i;

function actionsRepo(value) {
  var repo = prText(value).toLowerCase();
  return PR_REPO_RE.test(repo) && repo.split('/').every(function (part) {
    return part !== '.' && part !== '..';
  }) ? repo : '';
}

function actionsUrl(card) {
  return 'https://github.com/' + card.repo + '/actions/runs/' + card.runId;
}

function actionsCardPath(id) {
  return 'actions-cards/' + id.replace(/_/g, '_u').replace(/:/g, '_c') + '.json';
}

// Actions cards share discovery and receipt state with other Actions entries only.
var actionsQueue = Promise.resolve();
function enqueueActions(fn) {
  var next = actionsQueue.then(fn);
  actionsQueue = next.catch(function () {});
  return next;
}

async function actionsCardFile(id, card) {
  if (typeof id !== 'string' || !ACTIONS_CARD_ID.test(id)) throw new Error(t('actionsInvalid'));
  // Preserve the filename encoding used by older Actions cards.
  // Escape underscores to keep the mapping unique.
  var request = { type: 'fs-request', root: 'data', path: actionsCardPath(id) };
  var receipt = await cindy.send(card
    ? Object.assign(request, { op: 'write', content: JSON.stringify(card) })
    : Object.assign(request, { op: 'read' }));
  if (!card && receipt && receipt.errorCode === 'NOT_FOUND') return null;
  if (!receipt || !receipt.ok) throw new Error(t('actionsUnavailable'));
  return card || JSON.parse(receipt.content);
}

async function actionsFindCard(target) {
  var listing = await cindy.send({ type: 'fs-request', root: 'data', op: 'list', path: 'actions-cards' });
  if (listing && listing.errorCode === 'NOT_FOUND') return null;
  if (!listing || !listing.ok || listing.truncated || !Array.isArray(listing.entries)) throw new Error(t('actionsUnavailable'));
  var matches = [];
  for (var entry of listing.entries) {
    var file = /^actions-cards\/([\w-]+)\.json$/.exec(entry.path);
    if (!file) continue;
    var id = file[1].replace(/_([uc])/g, function (_, code) { return code === 'u' ? '_' : ':'; });
    if (!ACTIONS_CARD_ID.test(id) || actionsCardPath(id) !== entry.path) continue;
    var saved = await actionsCardFile(id);
    if (!saved) continue;
    if (saved.id !== id) throw new Error(t('actionsInvalid'));
    if (saved.sessionId !== target.sessionId || saved.repo !== target.repo || saved.runId !== target.runId) continue;
    if (target.sha && saved.sha && target.sha.toLowerCase() !== saved.sha.toLowerCase()) throw new Error(t('actionsInvalid'));
    matches.push(saved);
  }
  if (matches.length < 2) return matches[0] || null;
  var bound = matches.filter(function (card) { return card.scheduleId; });
  if (bound.length === 1) return bound[0];
  throw new Error(t('actionsScheduleUnavailable'));
}

function actionsState(value) {
  return ['queued', 'requested', 'waiting', 'pending', 'in_progress', 'completed', 'success',
    'failure', 'timed_out', 'cancelled', 'skipped', 'neutral', 'action_required', 'stale',
    'startup_failure', 'blocked'].indexOf(value) >= 0 ? value : 'unknown';
}

function actionsLabel(value) {
  var labels = {
    queued: t('actionsState_queued'),
    requested: t('actionsState_requested'),
    waiting: t('actionsState_waiting'),
    pending: t('actionsState_pending'),
    in_progress: t('actionsState_in_progress'),
    completed: t('actionsState_completed'),
    success: t('actionsState_success'),
    failure: t('actionsState_failure'),
    timed_out: t('actionsState_timed_out'),
    cancelled: t('actionsState_cancelled'),
    skipped: t('actionsState_skipped'),
    neutral: t('actionsState_neutral'),
    action_required: t('actionsState_action_required'),
    stale: t('actionsState_stale'),
    startup_failure: t('actionsState_startup_failure'),
    blocked: t('actionsState_blocked'),
    unknown: t('actionsState_unknown'),
  };
  return labels[actionsState(value)];
}

function actionsResult(row) {
  return actionsState(row.status === 'completed' ? row.conclusion : row.status);
}

function actionsFailed(status) {
  return ['failure', 'timed_out', 'startup_failure', 'cancelled', 'stale'].indexOf(status) >= 0;
}

function actionsItem(row) {
  return { name: prText(row.name).slice(0, 120), state: actionsResult(row) };
}

async function actionsRead(path, callId) {
  var now = Date.now();
  await syncSharedRateLimitFromDisk(now);
  var until = activeBucketRateLimitUntil('rest', now);
  var result = until ? { err: true, rateLimited: true, retryAt: until } :
    await api({ url: API + path, callId: callId, etagCache: true });
  if (result.err) {
    var error = new Error(result.rateLimited ? formatRateLimitNote(result.retryAt) : t('actionsUnavailable'));
    error.retryAt = result.retryAt;
    throw error;
  }
  return result.data;
}

async function actionsReadRun(card, callId) {
  var path = '/repos/' + card.repo + '/actions/runs/' + card.runId;
  var run = await actionsRead(path, callId);
  if (!run || run.id !== card.runId || !Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1 ||
      !ACTIONS_SHA.test(run.head_sha) || (card.sha && run.head_sha.toLowerCase() !== card.sha.toLowerCase())) {
    throw new Error(t('actionsInvalid'));
  }
  if (card.snapshot && run.run_attempt < card.snapshot.attempt) throw new Error(t('actionsUnavailable'));
  return run;
}

var actionsWorkflowCache = new Map();

function actionsWorkflowIdentity(repo, run) {
  // For events whose workflow can come from another ref, a run's head
  // commit alone does not pin the workflow definition.
  var match = /^(\.github\/workflows\/[\w.-]{1,120}\.ya?ml)(?:@([a-f0-9]{40}))?$/.exec(run.path || '');
  if (!match || (!match[2] && !['workflow_dispatch', 'push', 'schedule'].includes(run.event))) return null;
  return { repo: repo, path: match[1], sha: (match[2] || run.head_sha).toLowerCase() };
}

function actionsReferencedWorkflow(parent, uses, refs) {
  var local = /^\.\/(\.github\/workflows\/[\w.-]{1,120}\.ya?ml)$/.exec(uses);
  var external = /^([\w.-]+\/[\w.-]+)\/(\.github\/workflows\/[\w.-]{1,120}\.ya?ml)@([^\s@]{1,255})$/.exec(uses);
  if (!local && !external) return null;
  var repo = local ? parent.repo : actionsRepo(external[1]);
  if (!repo) return null;
  var path = local ? local[1] : external[2];
  var ref = local ? parent.sha : external[3];
  var prefix = repo + '/' + path + '@';
  var shas = new Set(refs.filter(function (row) {
    if (!row || !ACTIONS_SHA.test(row.sha) || typeof row.path !== 'string' || !row.path.startsWith(prefix)) return false;
    var suffix = row.path.slice(prefix.length);
    return local ? row.sha.toLowerCase() === parent.sha :
      suffix === ref || row.ref === ref || row.ref === 'refs/heads/' + ref || row.ref === 'refs/tags/' + ref;
  }).map(function (row) { return row.sha.toLowerCase(); }));
  return shas.size === 1 ? { repo: repo, path: path, sha: shas.values().next().value } : null;
}

async function actionsWorkflowDefinition(source, callId) {
  var key = source.repo + '/' + source.path + '@' + source.sha;
  if (actionsWorkflowCache.has(key)) return actionsWorkflowCache.get(key);
  var file = await actionsRead('/repos/' + source.repo + '/contents/' + source.path + '?ref=' + source.sha, callId);
  if (!file || file.encoding !== 'base64' || typeof file.content !== 'string' || file.content.length > 180000) return null;
  var parsed = await cindy.node.request({ method: 'parseActionsWorkflow', params: { content: file.content } });
  if (!parsed || !parsed.ok || !Array.isArray(parsed.result)) return null;
  if (actionsWorkflowCache.size >= 48) actionsWorkflowCache.delete(actionsWorkflowCache.keys().next().value);
  actionsWorkflowCache.set(key, parsed.result);
  return parsed.result;
}

async function actionsLoadGraph(card, run, callId, allowRead) {
  var source = actionsWorkflowIdentity(card.repo, run);
  var refs = Array.isArray(run.referenced_workflows) ? run.referenced_workflows.slice(0, 40) : [];
  var key = JSON.stringify([2, source, refs.map(function (row) { return row && [row.path, row.sha, row.ref]; })]);
  if (card.graph && card.graph.key !== key) delete card.graph;
  if (!allowRead || (card.graph && card.graph.complete)) return;
  var graph = { key: key, nodes: [], edges: [], complete: Boolean(source) };
  var remaining = 8;
  async function visit(file, scope, depth) {
    if (!file || remaining-- <= 0 || depth > 3) return null;
    var defs;
    try { defs = await actionsWorkflowDefinition(file, callId); } catch (_) { return null; }
    if (!defs || defs.length === 0 || graph.nodes.length + defs.length > 100) return null;
    var boundaries = new Map();
    for (var job of defs) {
      var id = (scope && scope.id + '/' || '') + job.id;
      var name = job.name.includes('${{') ? job.id : job.name;
      var prefix = (scope && scope.prefix || '') + name + ' / ';
      var child = job.uses && !job.matrix && job.names.length === 1 &&
        await visit(actionsReferencedWorkflow(file, job.uses, refs), { id: id, prefix: prefix }, depth + 1);
      if (child) {
        boundaries.set(job.id, child);
        continue;
      }
      if (job.uses || (!job.names.length && !job.template)) graph.complete = false;
      graph.nodes.push({ id: id, matrix: job.matrix,
        template: job.template && [(scope && scope.prefix || '') + job.template[0], job.template[1]],
        names: job.uses ? [] : job.names.map(function (label) { return (scope && scope.prefix || '') + label; }) });
      boundaries.set(job.id, { starts: [id], ends: [id] });
    }
    var used = new Set();
    for (var job of defs) {
      for (var need of job.needs) {
        if (!boundaries.has(need) || need === job.id) { graph.complete = false; continue; }
        used.add(need);
        for (var from of boundaries.get(need).ends) {
          for (var to of boundaries.get(job.id).starts) {
            if (graph.edges.length < 160) graph.edges.push([from, to]);
            else graph.complete = false;
          }
        }
      }
    }
    return {
      starts: defs.filter(function (job) { return !job.needs.some(function (need) { return boundaries.has(need); }); })
        .flatMap(function (job) { return boundaries.get(job.id).starts; }),
      ends: defs.filter(function (job) { return !used.has(job.id); })
        .flatMap(function (job) { return boundaries.get(job.id).ends; }),
    };
  }
  if (!await visit(source, null, 0)) graph.complete = false;
  card.graph = graph;
}

function actionsBindGraph(card) {
  var graph = card.graph || { nodes: [], edges: [], complete: false };
  var jobs = actionsJobsInOrder(card.snapshot);
  var assignments = new Map();
  var used = new Set();
  var hasOpaqueNames = graph.nodes.some(function (node) { return !node.names.length && !node.template; });
  for (var job of jobs) {
    var candidates = graph.nodes.filter(function (node) {
      if (node.names.includes(job.name)) return true;
      if (!node.template) return false;
      var prefix = node.template[0], suffix = node.template[1];
      return job.name.startsWith(prefix) && job.name.endsWith(suffix) &&
        job.name.length > prefix.length + suffix.length;
    });
    if (candidates.length !== 1 || (hasOpaqueNames && candidates[0].template)) continue;
    var key = candidates[0].id;
    if (!assignments.has(key)) assignments.set(key, []);
    assignments.get(key).push(job);
  }
  var nodes = [];
  // Only a full, nonterminal jobs read can establish that a declared job
  // has no API instance yet. Keep declarations out of the event snapshot.
  var showDeclarations = graph.complete && card.snapshot.complete && !card.snapshot.terminal;
  for (var node of graph.nodes) {
    var children = assignments.get(node.id) || [];
    if (!children.length) {
      var matrixPending = node.matrix && Boolean(node.template);
      if (!showDeclarations || (!matrixPending && (node.matrix || node.names.length !== 1))) continue;
      var name = matrixPending ? node.id : node.names[0];
      var incoming = graph.edges.filter(function (edge) { return edge[1] === node.id; });
      if (jobs.some(function (job) { return job.name === name; }) ||
          graph.nodes.some(function (other) { return other !== node && other.names.includes(name); })) continue;
      // Within a workflow scope the first path component of an incoming
      // endpoint is the declared need (including a reusable workflow call).
      var scope = node.id.slice(0, node.id.lastIndexOf('/') + 1);
      var waiting = new Set();
      for (var edge of incoming) {
        if (edge[0].startsWith(scope) && (assignments.get(edge[0]) || []).some(function (job) {
          return ['in_progress', 'waiting', 'queued', 'pending'].includes(job.state);
        })) waiting.add(edge[0].slice(scope.length).split('/')[0]);
      }
      var declaration = waiting.size ? t('actionsGraphWaitingFor', {jobs:Array.from(waiting).join(', ')}) : t('actionsGraphNotStarted');
      if (matrixPending) declaration = t('actionsMatrixPending');
      nodes.push({id:node.id,name:name,jobs:[],declaration:declaration, matrixPending:matrixPending});
      continue;
    }
    if (!node.matrix && children.length !== 1) continue;
    children.forEach(function (job) { used.add(job.id); });
    var group = children.length > 1;
    nodes.push({ id: node.id, name: group ? t('actionsGraphJobs', { count: children.length }) : children[0].name,
      matrix: group, jobs: children });
  }
  var bound = new Set(nodes.map(function (node) { return node.id; }));
  var ungrouped = jobs.filter(function (job) { return !used.has(job.id); });
  for (var job of ungrouped) nodes.push({ id: '@' + job.id, name: job.name, jobs: [job] });
  return { nodes: nodes, edges: graph.edges.filter(function (edge) { return bound.has(edge[0]) && bound.has(edge[1]); }),
    partial: !graph.complete || ungrouped.length > 0 || (!card.snapshot.terminal && bound.size !== graph.nodes.length) };

}

// Use the run metadata before requesting job rows. A PR check or test workflow
// needs only its count. A release with a pinned graph retains its graph path.
function actionsUsesCountCard(run, card) {
  var workflow = String(run.path || '').split('/').pop().split('@')[0].replace(/\.ya?ml$/i, '');
  return /^(pull_request|pull_request_target|merge_group)$/.test(run.event) ||
    /(^|[-_. ])(ci|tests?|unittests?)([-_. ]|$)/i.test(workflow || run.name || '');
}

async function actionsFirstAttemptCounts(run, callId) {
  if (run.run_attempt !== 1 || !run.check_suite_node_id || !run.node_id) return null;
  var query = 'query ActionsJobCounts($id:ID!){node(id:$id){...on CheckSuite{id workflowRun{id runAttempt} ' +
    'all:checkRuns(first:1){totalCount} done:checkRuns(first:1,filterBy:{status:COMPLETED}){totalCount}}}}';
  var reply = await gql(query, {id:run.check_suite_node_id}, callId);
  var suite = reply.data && reply.data.node;
  if (!suite || suite.id !== run.check_suite_node_id || !suite.workflowRun ||
      suite.workflowRun.id !== run.node_id || suite.workflowRun.runAttempt !== 1) return null;
  var total = suite.all && suite.all.totalCount, done = suite.done && suite.done.totalCount;
  return Number.isSafeInteger(total) && Number.isSafeInteger(done) && done >= 0 && done <= total
    ? {total:total, done:done} : null;
}

function actionsJobMatchesAttempt(job, run) {
  return job && Number.isSafeInteger(job.id) &&
    (job.run_id === undefined || job.run_id === run.id) &&
    (job.run_attempt === undefined || job.run_attempt === run.run_attempt);
}

function actionsJobFromApi(job) {
  var steps = Array.isArray(job.steps) ? job.steps.map(function (step) {
    return Object.assign(actionsItem(step), { startedAt: Date.parse(step.started_at), completedAt: Date.parse(step.completed_at) });
  }) : null;
  var detailSteps = steps ? steps.slice(0, 25) : [];
  var focus = steps && actionsJobStep({steps:steps});
  if (focus && !detailSteps.includes(focus)) detailSteps = actionsStepWindow({steps:steps}, 25);
  return Object.assign(actionsItem(job), { name: typeof job.name === 'string' ? job.name : '', id: job.id, environment: typeof job.environment === 'string' ? job.environment : job.environment && job.environment.name || null, failedStep: (Array.isArray(job.steps) && job.steps.find(function (step) { return actionsJobFailed(actionsResult(step)); }) || {}).name, startedAt: Date.parse(job.started_at), completedAt: Date.parse(job.completed_at),
    stepTotal: steps ? steps.length : null,
    stepsDone: steps ? job.steps.filter(function (step) { return step.status === 'completed'; }).length : null,
    stepSegments: steps && steps.length > detailSteps.length ? actionsFitSegments(steps.map(function (step) { return actionsGhostStatus(step.state); })) : undefined,
    steps: detailSteps });
}

async function actionsSnapshot(card, callId, loadGraph, startingFollow) {
  var run = await actionsReadRun(card, callId);
  var path = '/repos/' + card.repo + '/actions/runs/' + card.runId;
  // This presentation record never substitutes for the full observation used
  // by rules and receipts. Its only jobs field is GitHub's total_count.
  var countView = actionsUsesCountCard(run, card);
  if (countView) {
    var attemptPath = path + '/attempts/' + run.run_attempt;
    var needJobs = (startingFollow || card.following) && card.followRule !== 'final';
    var view = {attempt:run.run_attempt, name:run.name || run.display_title, state:actionsResult(run),
      terminal:run.status === 'completed', startedAt:run.run_started_at, updatedAt:run.updated_at, total:null};
    if (!needJobs) {
      try {
        var aggregate = await actionsFirstAttemptCounts(run, callId).catch(function () { return null; });
        if (aggregate) Object.assign(view, aggregate);
        if (!aggregate || aggregate.total === 1) {
          var counts = await actionsRead(attemptPath + '/jobs?per_page=1', callId);
          if (Number.isSafeInteger(counts.total_count) && counts.total_count >= 0) {
            if (counts.total_count !== view.total) delete view.done;
            view.total = counts.total_count;
          }
          if (counts.total_count === 1 && Array.isArray(counts.jobs) && counts.jobs.length === 1 &&
              actionsJobMatchesAttempt(counts.jobs[0], run)) {
            view.job = actionsJobFromApi(counts.jobs[0]);
            view.checkedAt = Date.now();
          }
        }
      } catch (error) {
        if (error.retryAt) card.retryAt = error.retryAt;
      }
      card.countView = view;
      card.sha = run.head_sha;
      return;
    }
    card.countView = view;
  } else delete card.countView;
  var jobs = [];
  var complete = false;
  var reportedTotal = null;
  for (var page = 1; page <= 4; page++) {
    var data = await actionsRead(path + '/attempts/' + run.run_attempt + '/jobs?per_page=100&page=' + page, callId);
    if (!data || !Array.isArray(data.jobs)) throw new Error(t('actionsUnavailable'));
    jobs = jobs.concat(data.jobs);
    if (Number.isSafeInteger(data.total_count) && data.total_count >= 0) reportedTotal = data.total_count;
    if (data.jobs.length < 100 || (reportedTotal !== null && jobs.length >= reportedTotal)) {
      complete = reportedTotal === null || jobs.length === reportedTotal;
      break;
    }
  }
  var approval = false;
  if (run.status === 'waiting') {
    // A waiting runner alone is not evidence of an environment approval.
    try {
      var waiting = await actionsRead(path + '/pending_deployments', callId);
      approval = Array.isArray(waiting) && waiting.some(function (item) {
        return item.environment && item.reviewers && item.reviewers.length;
      });
    } catch (error) {
      if (error.retryAt) card.retryAt = error.retryAt;
    }
  }
  var changedAttempt = card.snapshot && card.snapshot.attempt !== run.run_attempt;
  if (changedAttempt) {
    card.previousAttempt = { attempt: card.snapshot.attempt, state: card.snapshot.state };
  }
  card.sha = run.head_sha;
  card.snapshot = {
    attempt: run.run_attempt, name: prText(run.name || run.display_title),
    branch: prText(run.head_branch).slice(0, 120), state: actionsResult(run), terminal: run.status === 'completed',
    approval: approval, complete: complete, reportedTotal: reportedTotal, checkedAt: Date.now(),
    startedAt: Date.parse(run.run_started_at), updatedAt: Date.parse(run.updated_at),
    jobs: jobs.filter(function (job) { return actionsJobMatchesAttempt(job, run); }).map(actionsJobFromApi),
  };
  if (new Set(card.snapshot.jobs.map(function (job) { return job.id; })).size !== jobs.length) card.snapshot.complete = false;
  if (countView) {
    card.countView.total = reportedTotal;
    if (card.snapshot.complete && card.snapshot.jobs.length === 1) {
      card.countView.job = card.snapshot.jobs[0];
      card.countView.checkedAt = card.snapshot.checkedAt;
    }
  } else await actionsLoadGraph(card, run, callId, loadGraph);
}

function actionsDeliveryMarker(card, event) {
  return '[actions:' + card.id + ':' + event.id + ']';
}

async function actionsReadDecision(card) {
  var reply = await cindy.node.request({method:'readActionsDecision',params:{cardId:card.id,scheduleId:card.scheduleId}});
  var record = reply && reply.result;
  return record && record.scheduleId === card.scheduleId ? record : null;
}

function actionsApplyDecision(card, record) {
  if (!record) return;
  card.ruleLastResult = record.lastResult || null;
  card.ruleFiltered = record.filtered || [];
  var handled = new Set(card.notified || []);
  var uncertain = new Map((card.uncertain || []).map(function (event) { return [event.id,event]; }));
  for (var event of record.uncertain || []) {
    if (!handled.has(event.id)) uncertain.set(event.id, {id:event.id,text:actionsEventText(event)});
  }
  card.uncertain = Array.from(uncertain.values());
  var pending = new Map((card.pending || []).filter(function (event) {
    return !uncertain.has(event.id);
  }).map(function (event) { return [event.id,event]; }));
  for (var event of record.allowed || []) {
    if (!handled.has(event.id) && !uncertain.has(event.id)) pending.set(event.id, {id:event.id,text:actionsEventText(event)});
  }
  card.pending = Array.from(pending.values());
}

async function actionsReconcileDelivery(card) {
  if (!card.following || !card.scheduleId) return false;
  var before = JSON.stringify([card.pending,card.uncertain,card.deliveryIssue]);
  try {
    if (!(card.pending || []).length && !(card.uncertain || []).length) return false;
    var runs = await prSchedule('schedule_list_runs', {scheduleId:card.scheduleId,limit:40});
    if (!Array.isArray(runs)) return false;
    runs = runs.filter(function (row) { return row.scheduleId === card.scheduleId; });
    var texts = runs.filter(function (row) {
      return row.sessionId === card.sessionId && row.status === 'success' && typeof row.resultText === 'string';
    }).map(function (row) { return row.resultText; });
    var delivered = [];
    for (var key of ['pending','uncertain']) card[key] = (card[key] || []).filter(function (event) {
      if (!texts.some(function (body) { return body.includes(actionsDeliveryMarker(card,event)); })) return true;
      delivered.push(event.id);
      return false;
    });
    card.notified = (card.notified || []).concat(delivered);
    // A skipped precheck is not a delivery attempt. Only an explicit
    // pre-dispatch refusal proves that the model could not send this time.
    var latest = runs.find(function (row) { return row.preRunHookResult && row.preRunHookResult.exitCode === 0; });
    var refused = latest && latest.status === 'failed' && !latest.resultText &&
      (!latest.sessionId || latest.sessionId === card.sessionId) &&
      /REMOTE_AGENT_(?:SHARE_UNAVAILABLE|UNAVAILABLE|SHARE_PAUSED|SHARE_REMOVED)/.test(latest.errorMsg || '');
    card.deliveryIssue = (card.pending || []).length && refused ? 'retry' : null;
  } catch (_) {
    // A failed receipt lookup leaves the report pending, not delivered.
  }
  return before !== JSON.stringify([card.pending,card.uncertain,card.deliveryIssue]);
}

async function actionsPublishCheckpoint(card) {
  if (!card.following || !card.scheduleId) return;
  var saved = await cindy.node.request({ method: 'saveActionsGate', params: {
    cardId: card.id, repo: card.repo, runId: card.runId, sha: card.sha,
    scheduleId: card.scheduleId, rule: card.followRule, knownNotices: card.notified || [],
    pendingEvents:card.ruleCandidates || [],
  } });
  if (!saved || !saved.ok) throw new Error(t('actionsCheckpointFailed'));
}

function actionsFollowPrompt(card) {
  return t('actionsFollowPrompt') + '\n[Actions card] ' + actionsUrl(card) + ' card=' + card.id;
}

// Repository events from the Cindy GitHub App ring the existing precheck early.
// The timer remains: five minutes until this computer confirms App delivery,
// then a 30-minute fallback for missed events and approval waits.
var ACTIONS_PUSH_EVENTS = ['workflow_run.completed', 'check_run.completed'];
var ACTIONS_POLL_MS = 300000;
var ACTIONS_FALLBACK_MS = 1800000;

function actionsCadence(ms) {
  return { cronExpr: '*/' + Math.round(ms / 60000) + ' * * * *', intervalMs: ms };
}

function actionsPushTrigger(card) {
  return { source: { preset: 'github-app', repositories: [card.repo] }, events: ACTIONS_PUSH_EVENTS.slice() };
}

function actionsHasPushTrigger(row, card) {
  var source = row && row.webhookTrigger && row.webhookTrigger.source;
  return Boolean(source && source.preset === 'github-app' && Array.isArray(source.repositories) &&
    source.repositories.some(function (repo) { return String(repo).toLowerCase() === card.repo; }));
}

// Hosts before repository events reject the trigger during validation, before
// anything is stored, so creating the timed schedule alone is safe there.
function isUnsupportedActionsPushTrigger(err) {
  if (hasUnrecognizedScheduleKey(err, 'webhookTrigger')) return true;
  if (!err || (err.errorCode !== 'INVALID_ARGS' && err.errorCode !== 'INVALID_PARAMS')) return false;
  var issues = Array.isArray(err.validationErrors) ? err.validationErrors : [];
  return issues.some(function (issue) { return issue && Array.isArray(issue.path) && issue.path[0] === 'webhookTrigger'; }) ||
    /webhook|github app/i.test(String(err.message || ''));
}

// Relax the timer only while the host reports App delivery for this schedule's
// repository, a background check has succeeded (it reads GitHub with this
// computer's gh sign-in, unlike the card) and no notice awaits a delivery retry.
// Once the interval is seen edited in Automation, this card stops managing it.
async function actionsSyncCadence(card, row) {
  if (card.cadenceManual || !actionsHasPushTrigger(row, card)) return;
  var pendingMs = card.cadencePendingMs;
  if (pendingMs) delete card.cadencePendingMs;
  if (row.intervalMs !== (card.cadenceMs || ACTIONS_POLL_MS)) {
    // An update this card started can land without its reply (timeout or restart).
    if (row.intervalMs === pendingMs) card.cadenceMs = pendingMs;
    else card.cadenceManual = true;
    await actionsCardFile(card.id, card);
    if (card.cadenceManual) return;
  } else if (pendingMs) {
    await actionsCardFile(card.id, card);
  }
  var delivered = Boolean(row.webhookStatus && row.webhookStatus.connected === true);
  var healthy = Boolean(card.ruleLastResult) && card.ruleLastResult.code !== 1;
  var wanted = delivered && healthy && !(card.pending || []).length ? ACTIONS_FALLBACK_MS : ACTIONS_POLL_MS;
  if (row.intervalMs === wanted) return;
  card.cadencePendingMs = wanted;
  await actionsCardFile(card.id, card);
  try {
    await prSchedule('schedule_update', Object.assign({ id: row.id }, actionsCadence(wanted)));
  } catch (_) {
    return; // The current timer keeps working; the next observation settles the outcome.
  }
  card.cadenceMs = wanted;
  delete card.cadencePendingMs;
  await actionsCardFile(card.id, card);
}

async function ownsActionsSchedule(row, card, id) {
  return Boolean(row && id && row.id === id && row.recurring && row.targetSessionId === card.sessionId &&
    row.preRunHook && typeof row.preRunHook.command === 'string' &&
    exactActionsHook(row.preRunHook.command, card.id, card.followRule === 'custom', await cardFollowSkillEnv()));
}

function isQuotedRuleFile(tail, windows) {
  return windows ? /^"[a-z]:[\\/][^"$`%!\r\n]*\.cjs"$/i.test(tail) :
      (/^"\/[^"$`\\\r\n]*\.cjs"$/.test(tail) || /^'\/[^'\r\n]*\.cjs'$/.test(tail) ||
        /^\/[\w.\/-]+\.cjs$/.test(tail));
}

function exactActionsHook(command, cardId, allowRuleFile, env) {
  var windows = env.platform === 'win32';
  var file = env.dir + '/scripts/pr-node.cjs';
  var launchers = ['node "' + file + '"'];
  if (windows) launchers.push('node "' + file.replace(/\//g, '\\') + '"');
  if (env.platform === 'darwin' || env.platform === 'linux') launchers.push('node ' + posixSingleQuoted(file));
  return launchers.some(function (launcher) {
    var prefix = launcher + ' actions-heartbeat-gate.mjs ' + cardId + ' --subscription';
    if (command === prefix) return true;
    if (!allowRuleFile || !command.startsWith(prefix + ' --rule-file ')) return false;
    var tail = command.slice(prefix.length + ' --rule-file '.length);
    return isQuotedRuleFile(tail, windows);
  });
}

function liveActionsSchedule(row) {
  return row && (row.status === 'active' || row.status === 'paused');
}

function actionsScheduleConflict(rows) {
  var tasks = rows.map(function (row) { return prText(row.name) || prText(row.id); }).filter(Boolean);
  return new Error(tasks.length ? t('actionsScheduleUnverified', { task: tasks.slice(0, 3).join(', ').slice(0, 100) }) :
    t('actionsScheduleUnavailable'));
}

async function actionsOtherOwner(row, card, id) {
  if (!liveActionsSchedule(row) || !id || row.id !== id || !row.recurring ||
      typeof row.targetSessionId !== 'string' || !row.targetSessionId.trim() ||
      !row.preRunHook || typeof row.preRunHook.command !== 'string') return null;
  // The stable reference and exact launcher must name the same other card.
  // A matching URL in an arbitrary prompt does not confer ownership.
  var refs = String(row.prompt || '').split(/\r?\n/).filter(function (line) { return line.startsWith('[Actions card] '); });
  var ref = refs.length === 1 && /^\[Actions card\] (https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+) card=(.+)$/.exec(refs[0]);
  if (!ref || ref[1].toLowerCase() !== actionsUrl(card).toLowerCase() || !ACTIONS_CARD_ID.test(ref[2]) || ref[2] === card.id ||
      !exactActionsHook(row.preRunHook.command, ref[2], true, await cardFollowSkillEnv())) return null;
  return { scheduleId: id, cardId: ref[2], sessionId: row.targetSessionId, status: row.status };
}

async function actionsRefreshOwner(card) {
  var saved = card.followOwner;
  if (!saved) return;
  delete card.followOwner;
  try {
    var row = await prSchedule('schedule_get', { id: saved.scheduleId });
    if (!liveActionsSchedule(row)) return;
    var owner = await actionsOtherOwner(row, card, saved.scheduleId);
    if (!owner || owner.sessionId !== saved.sessionId || owner.cardId !== saved.cardId) throw actionsScheduleConflict([row]);
    card.followOwner = owner;
  } catch (error) {
    card.followUnknown = true;
    card.note = String(error.message || t('actionsScheduleUnavailable')).slice(0, 200);
  }
}

async function actionsPause(card, id) {
  var row = await prSchedule('schedule_get', {id:id});
  if (!await ownsActionsSchedule(row, card, id) || !['active','paused'].includes(row.status)) {
    throw new Error(t('actionsScheduleUnavailable'));
  }
  if (row.status === 'active') await prSchedule('schedule_pause', {id:id});
  var saved = await prSchedule('schedule_get', {id:id});
  if (!await ownsActionsSchedule(saved, card, id) || saved.status !== 'paused') throw new Error(t('actionsScheduleUnavailable'));
  card.following = false;
}

function buildActionsScheduleInput(card, dir, model, withPush) {
  var input = Object.assign({
    name: 'Actions #' + card.runId, targetSessionId: card.sessionId,
    prompt: actionsFollowPrompt(card), agentKind: model ? model.model_agent_kind : 'codex', recurring: true,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    silentWhenIdle: true, notify: { desktop: true, feishu: false },
    preRunHook: { command: 'node "' + dir + '/scripts/pr-node.cjs" actions-heartbeat-gate.mjs ' + card.id + ' --subscription', timeoutMs: 45000 },
  }, actionsCadence(ACTIONS_POLL_MS));
  if (withPush) input.webhookTrigger = actionsPushTrigger(card);
  if (model) {
    input.modelAgentKind = model.model_agent_kind;
    input.model = model.model;
    input.providerId = model.provider_id;
    input.modelAgentDeviceId = model.agent_device_id || '';
    input.fastMode = model.fast_mode;
    if (model.effort) input.effort = model.effort;
    if (typeof model.model_group === 'string' && model.model_group && model.model_group.length <= 64) {
      input.modelGroup = model.model_group;
    }
  }
  return input;
}

async function createActionsSchedule(card, dir, model) {
  var withPush = true;
  var activeModel = model ? Object.assign({}, model) : null;
  while (true) {
    var input = buildActionsScheduleInput(card, dir, activeModel, withPush);
    try {
      return await prSchedule('schedule_create', input);
    } catch (err) {
      if (withPush && isUnsupportedActionsPushTrigger(err)) {
        withPush = false;
        continue;
      }
      if (activeModel && activeModel.model_group && isUnsupportedScheduleModelGroup(err)) {
        delete activeModel.model_group;
        continue;
      }
      if (activeModel && activeModel.model_agent_kind === 'acp' && isUnsupportedBoundPluginEngineOverride(err)) {
        activeModel = null;
        continue;
      }
      throw err;
    }
  }
}

function actionsScheduleModelMatches(row, model) {
  if (!row) return false;
  if (!model) {
    return !row.modelAgentKind && !row.model && !row.providerId && !row.modelGroup;
  }
  return row.modelAgentKind === model.model_agent_kind &&
    row.model === model.model &&
    row.providerId === model.provider_id &&
    (row.modelAgentDeviceId || '') === (model.agent_device_id || '') &&
    Boolean(row.fastMode === model.fast_mode) &&
    (row.effort || '') === (model.effort || '') &&
    (row.modelGroup || '') === (model.model_group || '');
}

async function syncLiveActionsModelSchedules(currentCard, settings, opts) {
  if (!hasCardScheduler() || !settings || settings.unreadable) return;
  var o = opts || {};
  var filterRepo = typeof o.repo === 'string' && o.repo ? o.repo.toLowerCase() : '';
  var candidates = [];
  var seenIds = Object.create(null);
  function addCandidate(c) {
    if (!c || !c.id || !c.scheduleId || !c.repo || seenIds[c.scheduleId]) return;
    if (filterRepo && String(c.repo).toLowerCase() !== filterRepo) return;
    seenIds[c.scheduleId] = true;
    candidates.push(c);
  }
  if (currentCard) addCandidate(currentCard);
  try {
    var listing = await cindy.send({ type: 'fs-request', root: 'data', op: 'list', path: 'actions-cards' });
    if (listing && listing.ok && Array.isArray(listing.entries)) {
      for (var i = 0; i < listing.entries.length; i++) {
        var entry = listing.entries[i];
        var match = /^actions-cards\/([\w-]+)\.json$/.exec(entry && entry.path || '');
        if (!match) continue;
        var id = match[1].replace(/_([uc])/g, function (_, code) { return code === 'u' ? '_' : ':'; });
        if (!ACTIONS_CARD_ID.test(id) || actionsCardPath(id) !== entry.path) continue;
        var saved = await actionsCardFile(id).catch(function () { return null; });
        if (saved && saved.id === id) addCandidate(saved);
      }
    }
  } catch (_) {}
  for (var j = 0; j < candidates.length; j++) {
    var cand = candidates[j];
    try {
      var row = await prSchedule('schedule_get', { id: cand.scheduleId });
      if (!await ownsActionsSchedule(row, cand, cand.scheduleId) || !liveActionsSchedule(row)) continue;
      var eff = effectiveActionsSettings(cand.repo, settings);
      var model = actionsModelForSchedule(eff.notifyModel);
      if (actionsScheduleModelMatches(row, model)) continue;
      await updateCardScheduleModel(cand.scheduleId, model, row);
    } catch (_) {
      // Active/paused schedule keeps working with its existing model if host rejects the live patch.
    }
  }
}

async function actionsFollow(card, start, notifyModel) {
  if (!hasCardScheduler()) throw new Error(t('actionsScheduleUnavailable'));
  var row;
  var created = false;
  if (card.scheduleId) {
    row = await prSchedule('schedule_get', {id:card.scheduleId});
    if (!await ownsActionsSchedule(row, card, card.scheduleId)) throw new Error(t('actionsScheduleUnavailable'));
  } else if (start) {
    var byUrl = await prSchedule('schedule_list', {query:actionsUrl(card)});
    var byId = await prSchedule('schedule_list', {query:card.id});
    if (!Array.isArray(byUrl) || !Array.isArray(byId)) throw new Error(t('actionsScheduleUnavailable'));
    var rows = Array.from(new Map(byUrl.concat(byId).filter(function (item) {
      if (!liveActionsSchedule(item)) return false;
      var command = item.preRunHook && item.preRunHook.command || '';
      var prompt = String(item.prompt || '');
      var links = (prompt + ' ' + command).toLowerCase().match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+(?=$|[/?#\s"'\],).])/g);
      return (links && links.includes(actionsUrl(card).toLowerCase())) || command.split(/\s+/).includes(card.id);
    }).map(function (item) { return [item.id,item]; })).values());
    if (rows.length > 1) throw actionsScheduleConflict(rows);
    row = rows[0];
    if (row) {
      var listed = row;
      var discoveredId = row.id;
      if (!discoveredId) throw actionsScheduleConflict([listed]);
      row = await prSchedule('schedule_get', {id:discoveredId});
      if (!await ownsActionsSchedule(row, card, discoveredId)) {
        var owner = await actionsOtherOwner(row, card, discoveredId);
        if (owner) return owner;
        throw actionsScheduleConflict([row || listed]);
      }
    }
  }
  if (!start) {
    if (!row) throw new Error(t('actionsScheduleUnavailable'));
    await actionsPause(card, row.id);
    return;
  }
  if (!row) {
    var dir = (await cardFollowSkillEnv()).dir;
    row = await createActionsSchedule(card, dir, actionsModelForSchedule(notifyModel));
    created = true;
    // A new schedule starts at five minutes and has no background check yet.
    delete card.cadenceMs;
    delete card.cadencePendingMs;
    delete card.cadenceManual;
    card.ruleLastResult = null;
  }
  var id = row && row.id;
  var latest = id && await prSchedule('schedule_get', {id:id});
  if (!await ownsActionsSchedule(latest, card, id) || !['active','paused'].includes(latest.status)) {
    throw new Error(t('actionsScheduleUnavailable'));
  }
  card.scheduleId = id;
  card.following = true; // Provisional until the checkpoint and host readback both succeed.
  try {
    await actionsPublishCheckpoint(card);
    await actionsCardFile(card.id, card);
  } catch (_) {
    if (created) await actionsPause(card, id);
    throw Object.assign(new Error(t('actionsCheckpointFailed')), {followState:'checkpoint_failed'});

  }
  if (latest.status === 'paused') {
    if (notifyModel !== undefined) {
      var desiredModel = actionsModelForSchedule(notifyModel);
      if (!actionsScheduleModelMatches(latest, desiredModel)) {
        await updateCardScheduleModel(id, desiredModel, latest).catch(function () {});
      }
    }
    await prSchedule('schedule_resume', {id:id});
  }
  var saved = await prSchedule('schedule_get', {id:id});
  if (!await ownsActionsSchedule(saved, card, id) || saved.status !== 'active') throw new Error(t('actionsScheduleUnavailable'));
}

/** 上层：状态图标、标题（运行页链接）与「仓库 · 分支」，设置按钮靠右。 */
function actionsHeader(statusIcon, titleHtml, metaParts, gearHtml) {
  return '<div style="display:flex;align-items:flex-start;gap:10px;padding:14px 12px 0 16px">' +
    '<span style="display:flex;flex:none;margin-top:1px">' + statusIcon + '</span>' +
    '<div style="flex:1;min-width:0">' +
      '<div style="font-size:15px;line-height:22px;font-weight:600;overflow-wrap:anywhere">' + titleHtml + '</div>' +
      (metaParts.length ? '<div style="font-size:12px;line-height:18px;color:var(--text-secondary)">' + metaParts.join(PR_SEP) + '</div>' : '') +
    '</div>' + (gearHtml || '') + '</div>';
}

function actionsGearButton(open) {
  return prButton('actions:settings', open ? t('actionsHideSettings') : t('actionsSettings'),
    'display:grid;flex:none;align-self:flex-start;place-items:center;width:32px;height:32px;border-radius:9999px;' +
    'color:' + (open ? 'var(--text-primary);--bg:' + PR_HOVER : 'var(--text-tertiary)') + ';--hover:' + PR_HOVER,
    prGearGlyph(), ' data-ghost-disclosure="' + (open ? 'open' : 'closed') + '" aria-expanded="' + open + '"');
}

/** 已开启通知：与 PR 卡跟进中一致的安静状态（呼吸绿点 + 次级文案）。 */
function actionsNotifyingPill() {
  return '<div data-ghost-live-label="' + prEsc(t('actionsStateNotifying')) + '" style="display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 4px;font-size:13px;color:var(--text-secondary);white-space:nowrap">' +
    '<span style="position:relative;flex:none;width:6px;height:6px">' +
    '<span data-ghost-live style="position:absolute;inset:0;border-radius:50%;background:' + PR_GREEN + '"></span>' +
    '<span style="position:absolute;inset:0;border-radius:50%;background:' + PR_GREEN + '"></span></span>' +
    prEsc(t('actionsStateNotifying')) + '</div>';
}

/** 底部：左侧是刷新或通知状态，右侧最多一个主按钮；什么都没有时只留底部间距。 */
function actionsFooter(leftHtml, actionsHtml) {
  if (!leftHtml && !actionsHtml) return '<div style="height:14px"></div>';
  return '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:12px 16px 14px">' +
    '<div style="display:flex;align-items:center;gap:8px;min-width:0">' + leftHtml + '</div>' +
    (actionsHtml ? '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:8px;margin-left:auto">' + actionsHtml + '</div>' : '') +
    '</div>';
}

function actionsFrame(body, extraStyle) {
  return '<div data-ghost-placement="turn-end" data-ghost-width="full" style="display:flex;flex-direction:column;justify-content:space-between;' +
    'min-height:114px;overflow:hidden;border:1px solid var(--border-default);border-radius:12px;background:var(--surface-elevated);' +
    'color:var(--text-primary);font-family:Inter,system-ui,-apple-system,Segoe UI,sans-serif;font-size:14px;line-height:1.5' +
    (extraStyle || '') + '">' + body + '</div>';
}

function actionsProgressTitle() {
  return ' title="' + prEsc(t('actionsProgressMayGrow')) + '"';
}

function actionsCountRows(view) {
  var rows = [view.total === null ? t('actionsCountUnknown') : (view.terminal ? t('actionsGraphJobs', {count:view.total}) : t('actionsCurrentCount', {count:view.total}))];
  if (Number.isSafeInteger(view.done)) rows[0] = t('actionsObservedProgress', {finished:view.done,total:view.total});
  var format = new Intl.DateTimeFormat(currentLocale(), {year:'numeric',month:'short',day:'numeric',
    hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false,timeZoneName:'short'});
  for (var field of [[view.startedAt, t('actionsRunStart')], [view.updatedAt, t('actionsRunUpdate')]]) {
    var time = Date.parse(field[0]);
    if (Number.isFinite(time)) rows.push(field[1] + ' · ' + format.format(time));
  }
  return rows;
}

function actionsCountSummary(view) {
  return actionsCountRows(view).map(function (row, index) {
    return '<div' + (!index && !view.terminal && view.total !== null ? actionsProgressTitle() : '') + '>' + prEsc(row) + '</div>';
  }).join('');
}

function actionsSingleJob(card) {
  if (card.countView) return card.countView.job;
  var run = card.snapshot;
  // A complete page can still be the leading edge of an in-flight workflow.
  if (!run || !run.complete || run.jobs.length !== 1) return null;
  if (!run.terminal && card.graph && (card.graph.nodes.length > 1 ||
      card.graph.nodes.some(function (node) { return node.matrix; }))) return null;
  return run.jobs[0];
}

/** 宿主通用的状态词（data-ghost-status / data-ghost-progress）：新版手机据此画原生状态图标和分段进度。 */
function actionsGhostStatus(state) {
  if (state === 'success' || state === 'neutral' || state === 'completed') return 'success';
  if (state === 'cancelled') return 'cancelled';
  if (state === 'skipped') return 'skipped';
  if (actionsFailed(state)) return 'failure';
  if (state === 'in_progress') return 'running';
  if (state === 'waiting' || state === 'action_required') return 'waiting';
  return 'queued';
}

var ACTIONS_MAX_SEGMENTS = 60;
var ACTIONS_SEGMENT_ORDER = ['success', 'failure', 'cancelled', 'skipped', 'running', 'waiting', 'queued'];

/** 进度条最多 60 段：作业更多时按状态比例压缩，出现过的状态至少留一段。 */
function actionsFitSegments(list) {
  if (list.length <= ACTIONS_MAX_SEGMENTS) return list;
  var counts = {};
  list.forEach(function (state) { counts[state] = (counts[state] || 0) + 1; });
  var states = ACTIONS_SEGMENT_ORDER.filter(function (state) { return counts[state]; });
  states.forEach(function (state) {
    counts[state] = Math.max(1, Math.round(counts[state] * ACTIONS_MAX_SEGMENTS / list.length));
  });
  var total = function () { return states.reduce(function (sum, state) { return sum + counts[state]; }, 0); };
  while (total() > ACTIONS_MAX_SEGMENTS) {
    counts[states.reduce(function (a, b) { return counts[b] > counts[a] ? b : a; })] -= 1;
  }
  var out = [];
  states.forEach(function (state) { for (var i = 0; i < counts[state]; i++) out.push(state); });
  return out;
}

/** 一个作业画它的步骤，多个作业每段一个作业；计数视图只知道结束了几个，结束的画成中性。 */
function actionsProgressSegments(card, single) {
  var run = card.countView || card.snapshot;
  if (!run) return null;
  if (single) {
    var total = Number.isInteger(single.stepTotal) ? single.stepTotal : single.steps.length;
    if (single.stepSegments) return single.stepSegments;
    if (!total || total > single.steps.length) return [actionsGhostStatus(single.state)];
    return actionsFitSegments(single.steps.map(function (step) { return actionsGhostStatus(step.state); }));
  }
  if (card.countView) {
    var view = card.countView;
    if (view.terminal || !Number.isSafeInteger(view.total) || view.total < 1 || !Number.isSafeInteger(view.done)) {
      return [actionsGhostStatus(view.state)];
    }
    var counted = [];
    for (var j = 0; j < view.total; j++) counted.push(j < view.done ? 'skipped' : j === view.done ? 'running' : 'queued');
    return actionsFitSegments(counted);
  }
  var jobs = actionsJobsInOrder(run).map(function (job) { return actionsGhostStatus(job.state); });
  var expected = run.complete ? jobs.length : Math.max(jobs.length, Number.isSafeInteger(run.reportedTotal) ? run.reportedTotal : 0);
  while (jobs.length < expected) jobs.push('queued');
  return jobs.length ? actionsFitSegments(jobs) : [actionsGhostStatus(run.approval ? 'waiting' : run.state)];
}

function actionsSpan(start, end) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '';
  var seconds = Math.floor((end - start) / 1000);
  return seconds >= 60 ? t('actionsGraphMinutes', { minutes: Math.floor(seconds / 60), seconds: seconds % 60 }) :
    t('actionsGraphSeconds', { seconds: seconds });
}

function actionsStrong(text) {
  return '<strong style="color:var(--text-primary);font-weight:500;white-space:pre-wrap;overflow-wrap:anywhere">' + prEsc(text) + '</strong>';
}

/** 进度说明：首行是状态与计数，右侧是用时；运行中再补当前作业，未读全时提示。 */
function actionsProgressInfo(card, single) {
  var run = card.countView || card.snapshot;
  if (!run) return null;
  var info = { lines: [], end: '' };
  if (single) {
    var current = single.state === 'in_progress' && (single.steps.find(function (step) { return step.state === 'in_progress'; }) || {}).name;
    info.lines.push({ html: actionsStrong(single.name) + PR_SEP + prEsc(actionsLabel(single.state)) + (current ? PR_SEP + prEsc(current) : '') });
    info.end = [Number.isInteger(single.stepTotal) && Number.isInteger(single.stepsDone) ? actionsStepCount(single) : '',
      actionsJobDuration(single, run.checkedAt)].filter(Boolean).join(' · ');
    return info;
  }
  if (card.countView) {
    var view = card.countView;
    info.lines.push({ html: prEsc(actionsCountRows(view)[0]), title: !view.terminal && view.total !== null });
    info.end = actionsSpan(Date.parse(view.startedAt), view.terminal ? Date.parse(view.updatedAt) : Number.isFinite(view.checkedAt) ? view.checkedAt : Date.now());
    return info;
  }
  var failures = run.jobs.filter(function (job) { return actionsJobFailed(job.state); });
  var cancelled = run.jobs.filter(function (job) { return job.state === 'cancelled'; }).length;
  var skipped = run.jobs.filter(function (job) { return job.state === 'skipped'; }).length;
  var finished = run.jobs.filter(function (job) {
    return ['success','failure','cancelled','skipped','timed_out','startup_failure','stale','neutral','action_required'].includes(job.state);
  }).length;
  var running = run.jobs.filter(function (job) { return job.state === 'in_progress'; }).length;
  var counts = [running && (actionsLabel('in_progress') + ' ' + running), failures.length && (actionsLabel('failure') + ' ' + failures.length),
    cancelled && (actionsLabel('cancelled') + ' ' + cancelled), skipped && (actionsLabel('skipped') + ' ' + skipped)].filter(Boolean);
  var total = run.complete ? run.jobs.length : run.reportedTotal;
  var values = { finished: finished, total: Number.isSafeInteger(total) ? total : '?' };
  var overview = run.complete && run.terminal ? t('actionsJobProgress', values) : t('actionsObservedProgress', values);
  if (counts.length) overview += ' · ' + counts.join(' · ');
  if (run.jobs.length === 1 && !failures.length) {
    var onlyJob = run.jobs[0];
    var onlyDur = actionsJobDuration(onlyJob, run.checkedAt);
    overview += ' · ' + onlyJob.name + (onlyDur ? ' · ' + onlyDur : '');
  }
  if (run.approval) {
    var gate = run.jobs.find(function (job) { return job.state === 'waiting' && job.environment; });
    info.lines.push({ html: prEsc(t('actionsApproval') + (gate ? ' · ' + gate.environment : '')) });
  }
  info.lines.push({ html: prEsc(overview), title: !run.terminal });
  var active = running && run.jobs.length > 1 && actionsJobsInOrder(run).find(function (job) { return job.state === 'in_progress'; });
  if (active) {
    var step = actionsJobStep(active);
    info.lines.push({ html: actionsStrong(active.name) + (step && step.name ? PR_SEP + prEsc(step.name) : '') });
  }
  if (!run.complete) info.lines.push({ html: '<span style="color:var(--text-tertiary)">' + prEsc(t('actionsPartial')) + '</span>' });
  info.end = actionsSpan(run.startedAt, run.terminal ? run.updatedAt : run.checkedAt);
  return info;
}

/** 需要用户注意的一段说明：失败的作业与步骤，以及通知送达异常。 */
function actionsCallout(card, single) {
  var run = card.countView || card.snapshot;
  var lines = [];
  if (single && actionsJobFailed(single.state)) {
    var failedStep = single.failedStep || (actionsJobStep(single) || {}).name;
    if (failedStep) lines.push(t('actionsFailedStep', { step: failedStep }));
  } else if (!single && run && !card.countView) {
    var first = run.jobs.find(function (job) { return actionsJobFailed(job.state); });
    if (first) {
      var step = first.failedStep || (first.steps.find(function (item) { return actionsJobFailed(item.state); }) || {}).name;
      lines.push(t('actionsFailedJobs', { jobs: first.name }) + (step ? ' · ' + step : ''));
    }
  }
  var delivery = card.deliveryIssue === 'retry' ? t('actionsDeliveryRetry') : (card.uncertain || []).length ? t('actionsDeliveryUncertain') : '';
  if (delivery) lines.push(delivery);
  return lines;
}

var ACTIONS_SEGMENT_COLORS = {
  success: 'light-dark(#2aae5b,#3fb950)', failure: 'light-dark(#d91f37,#ff6b78)', running: 'light-dark(#ea6b17,#f08a4b)',
  waiting: 'light-dark(#13a99b,#3fd6c6)', cancelled: 'color-mix(in srgb,var(--text-tertiary) 70%,transparent)',
  skipped: 'color-mix(in srgb,var(--text-tertiary) 70%,transparent)', queued: 'var(--surface-chip)',
};

function actionsDisclosureButton(open) {
  return '<button data-ghost-action="actions:more" data-ghost-disclosure="' + (open ? 'open' : 'closed') + '" aria-expanded="' + open +
    '" aria-label="' + prEsc(actionsDisclosureLabel(t('actionsMore'), open)) + '" style="position:absolute;inset:-6px -8px;display:flex;' +
    'align-items:flex-start;justify-content:flex-end;padding:20px 10px 0;border-radius:8px;--hover:' + PR_HOVER + '">' +
    actionsChevron(open) + '</button>';
}

/** 分段进度条和说明；有详情时整块就是展开按钮（按钮叠在上面，文字不进按钮，旧手机照样读得到）。 */
function actionsProgressBlock(segments, info, disclosure) {
  var bar = '<div aria-hidden="true" style="display:flex;gap:' + (segments.length > 24 ? 1 : 3) + 'px;height:4px">' +
    segments.map(function (state) {
      return '<span style="flex:1;min-width:0;border-radius:9999px;background:' + ACTIONS_SEGMENT_COLORS[state] + '"></span>';
    }).join('') + '</div>';
  var lines = (info && info.lines) || [];
  var first = lines[0];
  var caption = first || (info && info.end) ? '<div style="display:flex;align-items:baseline;gap:12px;' + (disclosure ? 'padding-right:18px;' : '') + '">' +
    '<span style="flex:1;min-width:0"' + (first && first.title ? actionsProgressTitle() : '') + '>' + (first ? first.html : '') + '</span>' +
    actionsRowEnd(info.end) + '</div>' : '';
  var rest = lines.slice(1).map(function (line) {
    return '<div' + (line.title ? actionsProgressTitle() : '') + '>' + line.html + '</div>';
  }).join('');
  return '<div style="position:relative;margin:12px 16px 0">' +
    '<div data-ghost-progress="' + segments.join(',') + '" style="display:flex;flex-direction:column;gap:8px;font-size:12px;line-height:18px;color:var(--text-secondary)">' +
    bar + caption + (rest ? '<div style="margin-top:-6px">' + rest + '</div>' : '') + '</div>' + (disclosure || '') + '</div>';
}

/** An open arc with an arrowhead for hosts that do not fill the refresh icon slot. */
var ACTIONS_REFRESH_GLYPH = '<span style="position:relative;display:block;width:11px;height:11px;border:1.5px solid currentColor;border-top-color:transparent;border-radius:50%;transform:rotate(30deg)">' +
  '<span style="position:absolute;top:-3px;right:-2px;border-left:4px solid currentColor;border-top:3px solid transparent;border-bottom:3px solid transparent;transform:rotate(-10deg)"></span></span>';

/** Drawn with borders, not characters, so hosts without these icon slots show a small picture and no stray text. */
var ACTIONS_BELL_GLYPH = '<span style="position:relative;display:block;width:9px;height:9px;margin-top:-2px;border:1.5px solid currentColor;border-bottom:none;border-radius:5px 5px 0 0">' +
  '<span style="position:absolute;left:-3px;right:-3px;bottom:0;border-top:1.5px solid currentColor"></span>' +
  '<span style="position:absolute;left:50%;bottom:-4px;width:3px;height:2px;margin-left:-1.5px;border-radius:0 0 2px 2px;background:currentColor"></span></span>';
var ACTIONS_FILE_GLYPH = '<span style="display:flex;flex-direction:column;justify-content:center;gap:2px;width:10px;height:12px;padding:0 2px;border:1.5px solid currentColor;border-radius:2px;box-sizing:border-box">' +
  '<span style="border-top:1.5px solid currentColor"></span><span style="border-top:1.5px solid currentColor"></span></span>';
var ACTIONS_EXTERNAL_GLYPH = '<span style="position:relative;display:block;width:10px;height:10px">' +
  '<span style="position:absolute;left:0;bottom:0;width:8px;height:8px;border:1.5px solid currentColor;border-radius:2px;box-sizing:border-box;clip-path:polygon(0 0,40% 0,40% 60%,100% 60%,100% 100%,0 100%)"></span>' +
  '<span style="position:absolute;top:0;right:0;width:4.5px;height:4.5px;border-top:1.5px solid currentColor;border-right:1.5px solid currentColor;box-sizing:border-box"></span>' +
  '<span style="position:absolute;left:3px;top:3.5px;width:7px;height:1.5px;background:currentColor;transform:rotate(-45deg)"></span></span>';
var ACTIONS_GLYPHS = { bell: ACTIONS_BELL_GLYPH, 'file-text': ACTIONS_FILE_GLYPH, 'external-link': ACTIONS_EXTERNAL_GLYPH, 'refresh-cw': '' };

var ACTIONS_CHIP = '--bg:var(--surface-chip);--hover:color-mix(in srgb,var(--surface-chip),var(--text-primary) 8%);color:var(--text-primary);';

function actionsIconSlot(name, size, fallback) {
  return '<span data-ghost-icon="' + name + '" aria-hidden="true" style="display:inline-flex;flex:none;align-items:center;justify-content:center;width:' +
    size + 'px;height:' + size + 'px;font-size:' + size + 'px;line-height:1">' + (fallback || ACTIONS_GLYPHS[name] || '') + '</span>';
}

function actionsPillButton(action, label, primary, icon) {
  return prButton(action, label, PR_PILL + 'gap:6px;' + (primary ? PR_CTA_STYLE : ACTIONS_CHIP),
    (icon ? actionsIconSlot(icon, 14) : '') + prEsc(label), primary ? ' data-ghost-primary' : '');
}

function actionsLinkButton(url, label, icon, primary) {
  var lead = icon !== 'external-link' ? actionsIconSlot(icon, 14) : '';
  var trail = icon === 'external-link' ? actionsIconSlot(icon, 13) : '';
  return '<button data-ghost-link="' + prEsc(url) + '" aria-label="' + prEsc(label) + '"' + (primary ? ' data-ghost-primary' : '') +
    ' style="' + PR_PILL + 'gap:6px;' + (primary ? PR_CTA_STYLE : ACTIONS_CHIP) + '">' + lead + prEsc(label) + trail + '</button>';
}

function actionsIconButton(action, label, icon, fallback) {
  return prButton(action, label, 'display:grid;flex:none;place-items:center;width:32px;height:32px;border-radius:9999px;' + ACTIONS_CHIP,
    actionsIconSlot(icon, 16, fallback));
}

function actionsScopedToggleRow(action, resetKey, label, hint, scope, resolved) {
  var on = Boolean(resolved.value);
  var showReset = scope !== 'global' && resolved.overridden;
  var badgeHtml = prScopeSourceBadge(scope, resolved, false);
  var switchHtml = '<span style="position:relative;flex:none;width:36px;height:20px;border-radius:9999px;background:' +
    (on ? PR_BLUE : 'light-dark(#808080,#787878)') + '">' +
    '<span style="position:absolute;top:2px;left:' + (on ? 18 : 2) + 'px;width:16px;height:16px;border-radius:50%;background:#fcfcfc"></span></span>';
  var resetSlot = showReset ? '<span style="flex:none;width:24px;height:24px"></span>' : '';
  var toggleBtn = '<button data-ghost-action="' + action + '" data-ghost-toggle="' + (on ? 'on' : 'off') + '" aria-label="' +
    prEsc(on ? t('prTurnOff', { name: label }) : t('prTurnOn', { name: label })) + '"' +
    ' style="display:flex;flex:1;min-width:0;align-items:center;justify-content:space-between;gap:12px;padding:7px 6px;border-radius:8px;text-align:left;--hover:' + PR_HOVER + '">' +
    '<div style="min-width:0">' +
      '<div style="font-size:13px;line-height:18px;font-weight:500">' + prEsc(label) + '</div>' +
      (hint ? '<div style="font-size:12px;line-height:16px;color:var(--text-secondary)">' + prEsc(hint) + '</div>' : '') +
    '</div>' +
    '<span style="display:inline-flex;flex:none;align-items:center;gap:6px">' + badgeHtml + resetSlot + switchHtml + '</span></button>';
  var resetBtn = showReset
    ? prResetIconButton('actions:set:reset:' + resetKey, t('prResetField', { name: label }),
      'position:absolute;right:48px;top:50%;transform:translateY(-50%);z-index:1')
    : '';
  return '<div style="position:relative;display:flex;align-items:center">' + toggleBtn + resetBtn + '</div>';
}

function actionsScopedRuleRow(scope, resolved) {
  var rule = actionsNotifyRuleFrom(resolved.value);
  var badgeHtml = prScopeSourceBadge(scope, resolved, false);
  var seg = '<div style="display:inline-flex;flex:none;gap:2px;padding:2px;border-radius:9999px;background:var(--surface-chip)">' +
    prSegment('actions:set:rule:exceptions', t('actionsNotifyRuleExceptions'), rule === 'exceptions', prEsc(t('actionsNotifyRuleExceptions'))) +
    prSegment('actions:set:rule:final', t('actionsNotifyRuleFinal'), rule === 'final', prEsc(t('actionsNotifyRuleFinal'))) +
    '</div>';
  var resetBtn = scope !== 'global' && resolved.overridden
    ? prResetIconButton('actions:set:reset:notifyRule', t('prResetField', { name: t('actionsNotifyRuleTitle') }))
    : '';
  // The label sits right before its choices (newer phones pair them); the hint follows as its own line.
  return '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:4px 12px;padding:7px 6px">' +
    '<div style="display:flex;align-items:center;gap:6px;flex:1 1 120px;min-width:0;font-size:13px;line-height:18px;font-weight:500">' +
      prEsc(t('actionsNotifyRuleTitle')) + actionsInlineBadge(badgeHtml) + '</div>' +
    '<div style="display:inline-flex;flex:none;align-items:center;gap:6px">' + seg + resetBtn + '</div>' +
    actionsSettingCaption(t('actionsNotifyRuleHint')) +
  '</div>';
}

/** A setting's explanation on its own line under the label and control. */
function actionsSettingCaption(text) {
  return text ? '<div style="flex-basis:100%;min-width:0;font-size:12px;line-height:16px;color:var(--text-secondary)">' + prEsc(text) + '</div>' : '';
}

function actionsScopedModelRow(scope, resolved) {
  if (typeof cindy.pickModel !== 'function') return '';
  var m = resolved.value;
  var parts = m ? prSplitModelLabel(m.label) : null;
  var subtitle = m ? (parts.secondary || '') : t('actionsNotifyModelTaskShort');
  var displayTitle = m ? parts.primary : t('prFollowModelTask');
  var ariaLabel = t('prFollowModelChangeTo', { name: m ? m.label : t('prFollowModelTask') });
  var triggerAttrs = ' data-ghost-model-select="' + (m ? prEsc(JSON.stringify(m.route)) : '') + '"' +
    ' data-ghost-model-clear-action="actions:set:modelTask" data-ghost-model-clear-label="' + prEsc(t('prFollowModelTask')) + '"';
  var trigger = prButton('actions:set:modelPick', ariaLabel,
    'display:inline-flex;align-items:center;min-width:0;max-width:220px;height:30px;padding:0 10px;border-radius:8px;font-size:12px;' +
    'border:1px solid var(--border-default);--bg:var(--surface-elevated);--hover:color-mix(in srgb,var(--surface-elevated),var(--text-primary) 6%)',
    '<span style="overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-weight:500">' + prEsc(displayTitle) + '</span>' +
    (m ? prRouteExtras(m.route).map(function (x) { return '<span style="flex:none;margin-left:6px;color:var(--text-secondary)">' + prEsc(x) + '</span>'; }).join('') : '') +
    prChevron(), triggerAttrs);
  var badgeHtml = prScopeSourceBadge(scope, resolved, false);
  var resetBtn = '';
  if (scope !== 'global' && resolved.overridden) {
    resetBtn = prResetIconButton('actions:set:reset:notifyModel', t('prResetField', { name: t('actionsNotifyModelShort') }));
  } else if (scope === 'global' && m) {
    resetBtn = prResetIconButton('actions:set:modelTask', t('prResetModelTask'));
  }
  return '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:4px 12px;padding:7px 6px">' +
    '<div style="display:flex;align-items:center;gap:6px;flex:1 1 120px;min-width:0;font-size:13px;line-height:18px;font-weight:500">' +
      prEsc(t('actionsNotifyModelShort')) + actionsInlineBadge(badgeHtml) + '</div>' +
    '<div style="display:inline-flex;flex:none;align-items:center;gap:6px;max-width:100%">' + trigger + resetBtn + '</div>' +
    actionsSettingCaption(subtitle) +
  '</div>';
}

/** A scope badge beside a label; the hidden separator keeps the phone's text "label · badge". */
function actionsInlineBadge(badgeHtml) {
  return badgeHtml ? ACTIONS_HIDDEN_SEP + badgeHtml : '';
}

function actionsSettingsPanel(settings, card) {
  if (!settings || settings.unreadable) {
    return '<div role="region" aria-label="' + prEsc(t('actionsSettings')) + '" data-ghost-details style="margin-top:12px;padding:10px 10px 0;border-top:1px solid var(--border-default)">' +
      '<div style="padding:4px 8px;font-size:12px;line-height:16px;font-weight:600;color:var(--text-tertiary)">' + prEsc(t('actionsSettings')) + '</div>' +
      '<div role="status" style="padding:8px;color:var(--text-secondary)">' + prEsc(t('actionsSettingsUnknown')) + '</div>' +
      prButton('actions:set:refresh', t('actionsRefreshSettings'),
        PR_PILL + 'border:1px solid var(--border-default);--bg:var(--surface-elevated);--hover:color-mix(in srgb,var(--surface-elevated),var(--text-primary) 8%)',
        prEsc(t('actionsRefreshSettings'))) + '</div>';
  }
  var hasRepo = Boolean(card && card.repo);
  var scope = actionsCardActiveScope(card);
  if (scope === 'repo' && !hasRepo) scope = 'global';
  var repoCount = hasRepo ? countActionsScopeOverrides(card.repo, settings) : 0;
  var tabs = (hasRepo ? prSegment('actions:set:scope:repo', t('prScopeRepo'), scope === 'repo', prEsc(t('prScopeRepo')) + prScopeTabDot(repoCount)) : '') +
    prSegment('actions:set:scope:global', t('prScopeGlobal'), scope === 'global', prEsc(t('prScopeGlobal')));
  var contextHint = scope === 'global'
    ? t('actionsScopeHintGlobal')
    : t('actionsScopeHintRepo', { repo: card.repo });
  var resetAllBtn = scope === 'repo' && repoCount > 0
    ? prButton('actions:set:resetAll', t('prResetAll', { count: repoCount }),
      'display:inline-flex;align-items:center;flex:none;height:24px;padding:0 8px;border-radius:9999px;font-size:12px;font-weight:500;' +
      'color:var(--text-secondary);--hover:' + PR_HOVER, prEsc(t('prResetAll', { count: repoCount })))
    : '';
  var scopeHeader =
    '<div style="padding:2px 4px 10px;border-bottom:1px solid var(--border-default)">' +
      '<div style="--actions-tabs:1;display:grid;grid-template-columns:repeat(' + (hasRepo ? 2 : 1) + ',1fr);gap:2px;padding:2px;border-radius:9999px;background:var(--surface-chip)">' + tabs + '</div>' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px">' +
        '<div style="min-width:0;font-size:12px;line-height:16px;color:var(--text-secondary)">' + prEsc(contextHint) + '</div>' +
        resetAllBtn +
      '</div>' +
    '</div>';

  var rows = '';
  rows += actionsScopedToggleRow('actions:set:toggle:cardEnabled', 'cardEnabled',
    t('actionsCardEnabledTitle'), t('actionsCardEnabledHint'),
    scope, resolveActionsSetting(card && card.repo, settings, scope, 'cardEnabled'));
  rows += actionsScopedToggleRow('actions:set:toggle:autoNotify', 'autoNotify',
    t('actionsAutoNotifyTitle'), t('actionsAutoNotifyHint'),
    scope, resolveActionsSetting(card && card.repo, settings, scope, 'autoNotify'));
  rows += '<div style="margin:2px 0 4px 12px;padding-left:10px;border-left:2px solid var(--border-default)">' +
    actionsScopedRuleRow(scope, resolveActionsSetting(card && card.repo, settings, scope, 'notifyRule')) +
    actionsScopedModelRow(scope, resolveActionsSetting(card && card.repo, settings, scope, 'notifyModel')) +
  '</div>';

  return '<div role="region" aria-label="' + prEsc(t('actionsSettings')) + '" data-ghost-details style="margin-top:12px;padding:10px 10px 0;border-top:1px solid var(--border-default)">' +
    scopeHeader +
    '<div style="padding-top:6px">' + rows + '</div>' +
    '</div>';
}

function actionsRender(card, settings) {
  var run = card.countView || card.snapshot;
  var state = run && (run.approval ? 'waiting' : run.state);
  var heading = run && actionsShortTitle(run.name) || 'GitHub Actions';
  var source = run && /\s+[·–—]\s*([a-f0-9]{40})$/i.exec(run.name || '');
  if (source) heading = actionsShortTitle(run.name.slice(0, source.index));
  var single = actionsSingleJob(card);
  var canExpand = Boolean(card.runId && (single || !card.countView || card.scheduleId || card.deliveryIssue));
  var drawer = card.settingsOpen
    ? actionsSettingsPanel(settings, card)
    : card.more ? actionsDetails(card, 0) : '';
  var failedJobs = single ? (actionsJobFailed(single.state) ? [single] : []) :
    !card.countView && run ? run.jobs.filter(function (job) { return actionsJobFailed(job.state); }) : [];
  var logJob = failedJobs.length === 1 && Number.isSafeInteger(failedJobs[0].id) ? failedJobs[0] : null;
  var title = prEsc(heading);
  var finished = actionsTargetFinished(card);
  var approve = card.runId && run && run.approval && !finished;
  // The title opens the run; the failed log and the approval have their own buttons, so no two links lead to the same page.
  if (card.runId && !approve) {
    var destination = actionsUrl(card) + (card.countView ? '/attempts/' + card.countView.attempt : '');
    title = '<a href="' + prEsc(destination) + '">' + title + '</a>' +
      '<span style="display:inline-flex;margin-left:6px;vertical-align:-1px;color:var(--text-tertiary)">' + actionsIconSlot('external-link', 13) + '</span>';
  }
  var meta = [card.repo, run && run.branch, source && source[1].slice(0, 8)].filter(Boolean).map(prEsc);
  // The icon is the picture; the state in words rides after the title for screen readers and older phones.
  if (state) title += '<span data-ghost-status="' + actionsGhostStatus(state) + '" style="--ar-sep:1"> · ' +
    prEsc(actionsLabel(state)) + '</span>';
  var content = actionsHeader(actionsStatusIcon(state || 'queued', false, 20, true), title, meta, actionsGearButton(Boolean(card.settingsOpen)));
  var notice = card.note !== t('actionsFollowApprovalNotice') && card.note;
  var owner = card.followOwner;
  var ownerLabel = owner ? (owner.sessionId === card.sessionId ? t('actionsSameTask') : t('actionsOtherTaskOwner')) +
    (owner.status === 'paused' ? ' · ' + t('actionsNotifyPaused') : '') : '';
  if (ownerLabel || notice) {
    content += '<div style="padding:8px 16px 0;font-size:12px;line-height:18px;color:var(--text-secondary)">' +
      (ownerLabel ? '<div>' + prEsc(ownerLabel) + '</div>' : '') + (notice ? '<div>' + prEsc(notice) + '</div>' : '') + '</div>';
  }
  var segments = actionsProgressSegments(card, single);
  if (segments) content += actionsProgressBlock(segments, actionsProgressInfo(card, single), canExpand ? actionsDisclosureButton(Boolean(card.more)) : '');
  var callout = actionsCallout(card, single);
  if (callout.length) {
    content += '<div style="padding:12px 16px 0"><div data-ghost-callout style="padding:9px 12px;border:1px solid var(--border-default);border-radius:8px;' +
      'background:color-mix(in srgb,var(--surface-elevated),var(--text-primary) 4%);font-size:13px;line-height:18px">' +
      callout.map(function (line, index) {
        return '<div style="' + (index ? 'color:var(--text-secondary)' : 'font-weight:500') + ';white-space:pre-wrap;overflow-wrap:anywhere">' + prEsc(line) + '</div>';
      }).join('') + '</div></div>';
  }

  var left = '';
  var right = '';
  // Open details carry their own refresh beside the last check.
  if (card.runId && !card.more) left += actionsIconButton('actions:refresh', t('prRefresh'), 'refresh-cw', ACTIONS_REFRESH_GLYPH);
  if (!segments && canExpand) left += actionsButton('actions:more', t('actionsMore'), 'secondary', Boolean(card.more));
  if (owner) {
    if (owner.sessionId !== card.sessionId) right += prOpenTaskButton(owner.sessionId, 'actions:open-task');
  } else if (card.following || card.followUnknown) {
    left += card.followUnknown ? prChip(t('actionsNotifyUnverified'), 'wait') : actionsNotifyingPill();
  }
  // One main step per card: approve the run, read the failed log, or turn notifications on.
  var follow = !owner && card.runId && (card.following || card.followUnknown || (run && !finished));
  if (follow) {
    right += card.following
      ? actionsPillButton('actions:stop', t('actionsStop'), false)
      : actionsPillButton('actions:follow', t('actionsFollow'), !card.followUnknown && !approve && !logJob, 'bell');
  }
  if (logJob && card.runId) right += actionsLinkButton(actionsUrl(card) + '/job/' + logJob.id, t('actionsViewLog'), 'file-text', !approve);
  if (approve) right += actionsLinkButton(actionsUrl(card), t('actionsApproveOnGitHub'), 'external-link', true);
  function frame(details, footLeft) {
    return ACTIONS_CARD_STYLE + actionsFrame(content + details + actionsFooter(footLeft === undefined ? left : footLeft, right), ';overflow-wrap:anywhere');
  }
  var html = frame(drawer);
  if (card.settingsOpen || !card.more) return html;
  // The host refuses cards over its size limit and the card would freeze. The dependency graph is offered
  // only when its view fits the whole card (otherwise its toggle goes and the list shows).
  var noDag = /data-ghost-action="actions:view:dag"/.test(html) &&
    actionsApproxBytes(frame(actionsDetails(Object.assign({}, card, { viewMode: 'dag' }), 0))) > 30000;
  if (noDag) html = frame(actionsDetails(card, 0, true));
  // Then the details shrink step by step.
  for (var level = 1; level < ACTIONS_DETAIL_LEVELS.length && actionsApproxBytes(html) > 30000; level++) {
    html = frame(actionsDetails(card, level, noDag));
  }
  // Still too big: no details, but the refresh stays in the footer.
  if (actionsApproxBytes(html) > 31500) {
    html = frame('', (card.runId ? actionsIconButton('actions:refresh', t('prRefresh'), 'refresh-cw', ACTIONS_REFRESH_GLYPH) : '') + left);
  }
  return html;
}

var ACTIONS_SECONDARY = 'color:var(--text-secondary,#555);font-size:12px';
function actionsNarrowGraphStyle(columns) {
  return '@media(max-width:' + (columns * 126 + 28) + 'px){div[style*="--actions-columns:' + columns + ';"]{height:var(--small-height)}' +
  'div[style*="--actions-columns:' + columns + ';"]>[style*="--actions-graph-node:"]{left:calc(var(--small-x) + 4px);top:var(--small-y);width:calc(var(--small-w) - 8px)}' +
  'div[style*="--actions-columns:' + columns + ';"]>span[style*="--actions-wire-wide"]{display:none}' +
  'div[style*="--actions-columns:' + columns + ';"]>span[style*="--actions-wire-small"]{display:block}' +
  'div[style*="--actions-columns:' + columns + ';"]>[style*="--actions-graph-node:"]>[style*="--actions-node-label:"]{margin:auto}' +
  'div[style*="--actions-columns:' + columns + ';"]>[style*="--actions-graph-node:"]{text-align:center;height:90px}' +
  'div[style*="--actions-columns:' + columns + ';"]>[style*="--actions-graph-node:"]>[style*="--actions-node-stem:"]{display:block;position:absolute;bottom:0;left:50%;height:18px;border-left:1px solid var(--wire-color);pointer-events:none}' +
  'div[style*="--actions-columns:' + columns + ';"]>[style*="--actions-graph-node:"]>[style*="--actions-stem-dashed:"]{border-left-style:dashed}}';
}

var ACTIONS_CARD_STYLE = '<style>' + PR_BASE_CSS +
  'a{color:inherit;text-decoration:none}a:hover{text-decoration:underline;text-underline-offset:2px}' +
  'div[style*="--actions-graph:1"]{position:relative;max-width:880px;height:var(--wide-height);margin-top:10px}' +
  '[style*="--actions-graph-node:"]{display:block;min-width:0;min-height:44px;color:var(--text-primary);text-align:start;font-size:13px;line-height:16px}' +
  '[style*="--actions-graph-node:"]>[style*="--actions-node-label:"]{display:flex;flex-direction:column;align-items:center;gap:4px;max-width:100%;padding:8px 3px 0;text-align:center;overflow-wrap:anywhere}' +
  'button[style*="--actions-graph-node:"]:hover strong{text-decoration:underline;text-underline-offset:2px}' +
  'div[style*="--actions-graph:1"]>[style*="--actions-graph-node:"]{position:absolute;z-index:1;left:var(--wide-x);top:var(--wide-y);width:var(--wide-w)}' +
  'span[style*="--actions-wire-"]{position:absolute;display:block;color:var(--wire-color);pointer-events:none}' +
  'span[style*="--actions-wire-small"],span[style*="--actions-node-stem:"]{display:none}' +
  '@keyframes actionsRunSpin{to{transform:rotate(1turn)}}' +
  'span[style*="--actions-run-arc:1"]{animation:actionsRunSpin 1.2s linear infinite;transform-origin:center}' +
  '@media(prefers-reduced-motion:reduce){span[style*="--actions-run-arc:1"]{animation:none}}' +
  'div[style*="--actions-tabs:1"]>button{justify-content:center}' +
  // Row and icon pieces repeat for every job and step; their layout lives here so long runs stay within the card size limit.
  '[style*="--ar-sep:1"]{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}' +
  '[style*="--ar-end:1"]{flex:none;color:var(--text-tertiary);font-variant-numeric:tabular-nums;white-space:nowrap}' +
  '[style*="--ar-body:1"]{flex:1;min-width:0}' +
  '[style*="--ar-line:1"]{display:flex;align-items:baseline;gap:8px}' +
  '[style*="--ar-name:1"]{flex:1;min-width:0;white-space:pre-wrap;overflow-wrap:anywhere}' +
  '[style*="--ar-detail:1"]{color:var(--text-secondary);overflow-wrap:anywhere}' +
  '[style*="--ar-step:"]{display:flex;align-items:flex-start;gap:10px;padding:6px 0;font-size:13px;line-height:18px;color:var(--text-primary)}' +
  '[style*="--ar-step:2"]{gap:8px;padding:3px 0;font-size:12px;color:var(--text-secondary)}' +
  '[style*="--ar-ic:1"]{display:flex;margin-top:1px}' +
  '[style*="--ar-step:2"]>[style*="--ar-ic:1"]{margin-top:2px}' +
  '[style*="--ai-box:1"]{display:inline-grid;place-items:center;flex:none}' +
  '[style*="--ai-ring:1"]{display:inline-grid;place-items:center;flex:none;width:16px;height:16px;background:var(--surface-elevated);border:1.5px solid currentColor;border-radius:50%}' +
  '[style*="--ai-check:1"]{display:block;width:7px;height:4px;border-left:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:translateY(-1px) rotate(-45deg)}' +
  [3, 4, 5, 6].map(actionsNarrowGraphStyle).join('') +
  '</style>';

function actionsTone(state) {
  if (state === 'success') return 'light-dark(#247448,#6bc48d)';
  if (actionsFailed(state)) return 'light-dark(#ac302d,#ff8d85)';
  if (state === 'waiting') return 'light-dark(#0f8a7f,#3fd6c6)';
  if (state === 'in_progress') return 'light-dark(#c2560f,#f08a4b)';
  return 'var(--text-secondary,#555)';
}

function actionsShortTitle(name) {
  return (name || '').replace(/\b[0-9a-f]{40}\b/gi, function (sha) { return sha.slice(0, 8); });
}

// A cancellation can matter to a follow-up rule without being a failed job.
function actionsJobFailed(state) {
  return state === 'failure' || state === 'timed_out' || state === 'startup_failure';
}

function actionsJobStep(job) {
  return job.steps.find(function (step) { return actionsJobFailed(step.state); }) ||
    job.steps.find(function (step) { return step.state === 'in_progress'; });
}

function actionsJobLine(job) {
  var step = actionsJobStep(job);
  return '<strong style="white-space:pre-wrap">' + prEsc(job.name) + '</strong> · ' + prEsc(actionsLabel(job.state)) +
    (step && step.name ? ' · ' + prEsc(step.name) : '');
}

function actionsJobsInOrder(run) {
  return run.jobs.slice().sort(function (a, b) { return a.id - b.id; });
}

function actionsJobDuration(job, checkedAt) {
  if (!job || !Number.isFinite(job.startedAt) || job.state === 'skipped') return '';
  var end = Number.isFinite(job.completedAt) ? job.completedAt : job.state === 'in_progress' ? checkedAt : null;
  return actionsSpan(job.startedAt, end);
}

function actionsGraphState(node) {
  var jobs = node.jobs;
  if (!node.matrix) return jobs[0] && jobs[0].state || 'unknown';
  var failure = jobs.find(function (job) { return actionsJobFailed(job.state); });
  if (failure) return failure.state;
  if (jobs.length && jobs.every(function (job) { return job.state === jobs[0].state; })) return jobs[0].state;
  return jobs.some(function (job) { return job.state === 'in_progress'; }) ? 'in_progress' : 'unknown';
}

function actionsGraphWireColor(state) {
  return state === 'skipped' ? 'var(--text-tertiary,#888)' :
    'color-mix(in srgb,var(--text-tertiary,#888) 70%,light-dark(#4b8566,#75a591))';
}

function actionsDisclosureLabel(label, expanded) {
  // Hosts that retain aria-label but strip aria-expanded still announce the state.
  return expanded ? label + ' · ' + t('actionsExpanded') : label;
}

function actionsChevron(expanded) {
  return '<span aria-hidden="true" style="display:inline-block;flex:none;width:6px;height:6px;margin:4px 4px 3px 1px;' +
    'border-right:1.5px solid var(--text-tertiary);border-bottom:1.5px solid var(--text-tertiary);transform:rotate(' +
    (expanded ? '45deg' : '-45deg') + ')"></span>';
}

var ACTIONS_ROW = 'display:flex;align-items:baseline;gap:5px;width:100%;min-height:28px;text-align:start;padding:3px 0;color:var(--text-primary);';

function actionsStepCount(job) {
  return Number.isInteger(job.stepTotal) && Number.isInteger(job.stepsDone)
    ? t('actionsStepProgress', {finished:job.stepsDone, total:job.stepTotal})
    : t('actionsStepUnknown');
}

function actionsSteps(job) {
  return '<div style="margin-inline-start:16px">' + prEsc(actionsStepCount(job)) + '</div>';
}

function actionsJobRow(job, action, openId) {
  var duration = actionsJobDuration(job);
  var line = actionsJobLine(job) + (duration ? ' · ' + prEsc(duration) : '');
  if (!job.steps.length) return '<div style="padding:4px 0;color:var(--text-primary)">' + line + '</div>';
  var open = openId === job.id;
  return prButton(action + job.id, actionsDisclosureLabel(job.name + ' · ' + actionsLabel(job.state), open), ACTIONS_ROW,
    actionsChevron(open) + '<span>' + line + '</span>', ' aria-expanded="' + open + '"') + (open ? actionsSteps(job) : '');
}

function actionsStatusIcon(state, declaration, size, unmarked) {
  var tone = actionsTone(state === 'cancelled' ? null : state);
  var stroke = '<span style="width:8px;border-top:1.5px solid currentColor;transform:rotate(-45deg)"></span>';
  var mark = state === 'skipped' || state === 'cancelled' ? stroke : '';
  if (actionsJobFailed(state)) mark = '<span style="display:grid;place-items:center"><span style="grid-area:1/1;width:8px;border-top:1.5px solid;transform:rotate(45deg)"></span><span style="grid-area:1/1;width:8px;border-top:1.5px solid;transform:rotate(-45deg)"></span></span>';
  var iconStyle = '--ai-ring:1;color:' + tone + ';';
  if (state === 'success') mark = '<span style="--ai-check:1"></span>';
  // Waiting on an approval or a deployment gate reads as paused, like the phone's icon.
  if (state === 'waiting' || state === 'action_required') mark = '<span style="display:flex;gap:2px"><span style="width:1.5px;height:6px;background:currentColor"></span>' +
    '<span style="width:1.5px;height:6px;background:currentColor"></span></span>';
  if (state === 'in_progress' || declaration) mark = '';

  if (declaration) iconStyle += 'border-style:dashed;';
  var icon = '<span aria-hidden="true" style="' + iconStyle + '">' + mark + '</span>';
  if (state === 'in_progress') {
    icon = '<span aria-hidden="true" style="display:inline-grid;place-items:center;flex:none;width:16px;height:16px;background:var(--surface-elevated);color:' + tone + '">' +
      '<span style="--actions-run-arc:1;display:block;width:16px;height:16px;border:1.5px solid currentColor;border-right-color:transparent;border-radius:50%"></span></span>';
  }
  // data-ghost-status lets newer phones draw the same state with native icons.
  var px = size || 16;
  return '<span' + (unmarked ? '' : ' data-ghost-status="' + actionsGhostStatus(declaration ? 'queued' : state) + '"') + ' style="--ai-box:1;width:' +
    px + 'px;height:' + px + 'px">' + (px === 16 ? icon : '<span style="display:inline-grid;transform:scale(' + (px / 16) + ')">' + icon + '</span>') + '</span>';
}

function actionsGraphNode(node, css, outgoing, expanded) {
  var job = node.jobs[0];
  var state = actionsGraphState(node);
  var duration = !node.matrix && actionsJobDuration(job);
  var counts = new Map();
  node.jobs.forEach(function (item) { counts.set(item.state, (counts.get(item.state) || 0) + 1); });
  var detail = node.matrix ? Array.from(counts, function (entry) { return actionsLabel(entry[0]) + ' ' + entry[1]; }).join(' · ') :
    [actionsLabel(state), duration].filter(Boolean).join(' · ');
  var labelTone = state === 'skipped' ? 'var(--text-secondary)' : 'var(--text-primary)';
  if (node.declaration) detail = node.declaration;
  var caption = node.declaration ? (node.declaration === t('actionsGraphNotStarted') ? '' : node.declaration) : (node.matrix ? detail : state === 'success' ? duration : actionsLabel(state));
  var expandable = job && (node.jobs.length > 1 || job.steps.length);
  var title = '<span style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;white-space:pre-wrap;' +
    (state === 'skipped' ? '' : 'font-weight:600') + '">' + (expandable ? actionsChevron(expanded) : '') + prEsc(node.name) + '</span>';
  var icon = actionsStatusIcon(state, node.declaration);
  var inner = '<span style="--actions-node-label:1;color:' + labelTone + '">' + icon + title +
    (caption ? '<span style="color:var(--text-secondary);font-size:11px;' + (duration ? 'white-space:nowrap' : '') + '">' +
      prEsc(caption) + '</span>' : '') + '</span>';
  if (outgoing) inner += '<span style="--actions-node-stem:1;--wire-color:' + actionsGraphWireColor(state) +
    (state === 'skipped' ? ';--actions-stem-dashed:1' : '') + '"></span>';
  var style = '--actions-graph-node:1;' + css;
  var label = node.name + ' · ' + (expandable && node.matrix && counts.size > 1 ? actionsLabel(state) : detail);
  if (!expandable) return '<div role="img" aria-label="' + prEsc(label) + '" title="' + prEsc(label) + '" style="' + style + '">' + inner + '</div>';
  return prButton('actions:graph:' + job.id, actionsDisclosureLabel(label, expanded), style, inner, ' aria-expanded="' + expanded + '"');
}

function actionsGraphLayout(graph) {
  var depth = new Map();
  var pending = graph.nodes.slice();
  while (pending.length) {
    var ready = pending.filter(function (node) {
      return graph.edges.every(function (edge) { return edge[1] !== node.id || depth.has(edge[0]); });
    });
    if (!ready.length) return null;
    for (var node of ready) {
      var incoming = graph.edges.filter(function (edge) { return edge[1] === node.id; });
      depth.set(node.id, Math.max(0, ...incoming.map(function (edge) { return depth.get(edge[0]) + 1; })));
    }
    pending = pending.filter(function (node) { return !depth.has(node.id); });
  }
  var layers = [];
  for (var node of graph.nodes) (layers[depth.get(node.id)] ||= []).push(node);
  if (layers.length > 6 || layers.some(function (layer) { return layer.length > 4; })) return null;
  var columns = layers.length;
  var points = new Map();
  layers.forEach(function (layer, col) {
    layer.sort(function (a, b) { return Number(actionsGraphState(a) === 'skipped') - Number(actionsGraphState(b) === 'skipped'); });
    var left = col * 100 / columns;
    var width = 100 / columns;
    layer.forEach(function (node, row) {
      points.set(node.id, { col: col, row: row, count: layer.length, left: left, width: width, state: actionsGraphState(node) });
    });
  });
  // A shared corner denotes a fork or join. Label verified dependencies
  // explicitly when overlapping diagonal routes could imply a false join.
  var wires = new Map();
  var bypasses = [];
  for (var edge of graph.edges) {
    var from = points.get(edge[0]);
    var to = points.get(edge[1]);
    if (to.col !== from.col + 1) {
      if (layers.some(function (layer) { return layer.length !== 1; }) ||
          bypasses.some(function (span) { return from.col < span[1] && to.col > span[0]; })) return null;
      bypasses.push([from.col, to.col]);
      continue;
    }
    if (!wires.has(from.col)) wires.set(from.col, []);
    wires.get(from.col).push(edge);
  }
  for (var routes of wires.values()) {
    if (new Set(routes.map(function (edge) { return edge[0]; })).size > 1 &&
        new Set(routes.map(function (edge) { return edge[1]; })).size > 1 &&
        routes.some(function (edge) {
          var from = points.get(edge[0]);
          var to = points.get(edge[1]);
          return from.row !== to.row || from.count !== to.count;
        })) return null;
  }
  return { layers: layers, points: points, bypass: bypasses.length > 0 };
}

function actionsGraphWire(from, to) {
  var stroke = '1px ' + (from.state === 'skipped' ? 'dashed' : 'solid') + ' currentColor';
  var common = ';--wire-color:' + actionsGraphWireColor(from.state);
  function piece(variant, css) {
    return '<span style="--actions-wire-' + variant + ':1' + common + ';' + css + '"></span>';
  }
  var fromY = from.row * 90 + 16;
  var toY = to.row * 90 + 16;
  var fromCenter = from.left + from.width / 2;
  var toCenter = to.left + to.width / 2;
  var width = toCenter - fromCenter;
  if (to.col > from.col + 1) {
    // Route a nonadjacent prerequisite outside the row. Distinct endpoints
    // at a shared job keep incoming and outgoing arcs visibly separate.
    var startX = fromCenter;
    var endX = toCenter;
    var startY = from.col * 104 + 16;
    var endY = to.col * 104 + 16;
    return piece('wide', 'left:' + startX + '%;top:-4px;width:' + (endX - startX) +
      '%;height:20px;border:1px solid currentColor;border-bottom:0;border-radius:6px 6px 0 0') +
      piece('small', 'right:0;top:' + startY + 'px;width:50%;height:' + (endY - startY) +
      'px;border:1px solid currentColor;border-left:0;border-radius:0 6px 6px 0');
  }
  var wide;
  if (fromY === toY) {
    wide = piece('wide', 'left:calc(' + fromCenter + '% + 8px);top:' + fromY + 'px;width:' + 'calc(' + width + '% - 16px);border-top:' + stroke);
  } else {
    // Two rounded bends turn a lower branch smoothly into the main line.
    var bottom = Math.max(fromY, toY);
    var top = Math.min(fromY, toY);
    var middle = (top + bottom) / 2;
    var up = fromY > toY;
    var sourceSide = up ? 'bottom' : 'top';
    var targetSide = up ? 'top' : 'bottom';
    wide = piece('wide', 'left:calc(' + fromCenter + '% + 8px);top:' + fromY +
      'px;width:calc(' + (width / 2) + '% - 24px);border-top:' + stroke) +
      piece('wide', 'left:calc(' + (fromCenter + width / 2) + '% - 8px);top:' + (up ? middle : top) +
        'px;width:16px;height:' + (middle - top + 1) + 'px;border-' + sourceSide + ':' + stroke +
        ';border-right:' + stroke + ';border-' + sourceSide + '-right-radius:16px') +
      piece('wide', 'left:calc(' + (fromCenter + width / 2) + '% + 7px);top:' + (up ? top : middle) +
        'px;width:calc(' + (width / 2) + '% - 15px);height:' + (middle - top + 1) + 'px;border-' + targetSide + ':' + stroke +
        ';border-left:' + stroke + ';border-' + targetSide + '-left-radius:16px');
  }
  var fromX = (from.row + 0.5) * 100 / from.count;
  var toX = (to.row + 0.5) * 100 / to.count;
  var start = from.col * 104 + 90;
  var end = to.col * 104 + 7;
  var bend = (start + end) / 2;
  return wide + piece('small', 'left:' + fromX + '%;top:' + start + 'px;height:' + (bend - start) + 'px;border-left:' + stroke) +
    piece('small', 'left:' + Math.min(fromX, toX) + '%;top:' + bend + 'px;width:calc(' +
      Math.abs(toX - fromX) + '% + 1px);border-top:' + stroke) +
    piece('small', 'left:' + toX + '%;top:' + bend + 'px;height:' + (end - bend) + 'px;border-left:' + stroke);
}

function actionsGraphView(card, graph, layout) {
  var columns = layout.layers.length;
  var rows = Math.max(...layout.layers.map(function (layer) { return layer.length; }));
  var wires = graph.edges.map(function (edge) {
    return actionsGraphWire(layout.points.get(edge[0]), layout.points.get(edge[1]));
  }).join('');
  var content = '<div style="--actions-graph:1;' + (columns > 2 ? '--actions-stacks:1;--actions-columns:' + columns + ';' : '') + '--wide-height:' +
    (rows * 90) + 'px;--small-height:' + (columns * 104 - 8) + 'px">' + wires + graph.nodes.map(function (node) {
    var point = layout.points.get(node.id);
    return actionsGraphNode(node, '--wide-x:' + point.left + '%;--wide-y:' + (point.row * 90) +
      'px;--wide-w:' + point.width + '%;--small-x:' + (point.row * 100 / point.count) + '%;--small-y:' +
      (point.col * 104) + 'px;--small-w:' + (100 / point.count) + '%',
    graph.edges.some(function (edge) { return edge[0] === node.id; }), card.graphSelection === node.id);
  }).join('') + '</div>';
  var selected = graph.nodes.find(function (node) { return node.id === card.graphSelection; });
  if (selected && selected.jobs.length && (selected.jobs.length > 1 || selected.jobs[0].steps.length)) {
    var first = selected.jobs[0];
    var header = '<strong style="white-space:pre-wrap">' + prEsc(selected.name) + '</strong>';
    var page = card.graphMemberPage || 0;
    content += '<div style="margin:8px 0;padding:8px 10px;border:1px solid var(--border-default);border-radius:8px;' +
      ACTIONS_SECONDARY + '">' + header + (selected.jobs.length === 1 ? actionsSteps(first) :
      selected.jobs.slice(page * 12, (page + 1) * 12).map(function (job) {
        return actionsJobRow(job, 'actions:membersteps:', card.graphOpenJob);
      }).join('')) + (page > 0 ? actionsButton('actions:member:' + (page - 1), t('actionsGraphPrev'), 'secondary') : '') +
      ((page + 1) * 12 < selected.jobs.length ? actionsButton('actions:member:' + (page + 1), t('actionsGraphNext'), 'secondary') : '') + '</div>';
  }
  return content;
}

function actionsClipLabel(text, max) {
  var s = String(text || '');
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function actionsApproxBytes(html) {
  return html.replace(/[^\x00-\x7f]/g, '...').length;
}

/** Read only by screen readers and older phones, which show the row end in the same line ("Lint · 1 分"). */
var ACTIONS_HIDDEN_SEP = '<span style="--ar-sep:1"> · </span>';

function actionsRowEnd(text) {
  return text ? '<span data-ghost-row-end style="--ar-end:1">' + ACTIONS_HIDDEN_SEP + prEsc(text) + '</span>' : '';
}

/** 行内容：第一行是名字和行尾文字，第二行是说明；名字和说明各自成行，手机上也分行显示。 */
function actionsRowContent(name, detail, end, nameStyle) {
  return '<div style="--ar-body:1"><div style="--ar-line:1"><span style="--ar-name:1;' + (nameStyle || '') + '">' + prEsc(name) + '</span>' + actionsRowEnd(end) + '</div>' +
    (detail ? '<div style="--ar-detail:1">' + prEsc(detail) + '</div>' : '') + '</div>';
}

var ACTIONS_LIST_ROW = 'display:flex;align-items:flex-start;gap:10px;width:calc(100% + 16px);min-height:32px;margin:0 -8px;padding:7px 8px;' +
  'border-radius:8px;text-align:start;font-size:13px;line-height:18px;color:var(--text-primary);';

/**
 * 显示哪几步：最多 limit 步，围绕失败或进行中的那一步（前面留两步）；都结束了就显示最后几步。
 * 步骤再多，卡片也不会超过宿主的大小上限。
 */
function actionsStepWindow(job, limit) {
  var steps = job.steps;
  if (steps.length <= limit) return steps;
  var focus = steps.indexOf(actionsJobStep(job));
  if (focus < 0) focus = steps.findIndex(function (step) { return !Number.isFinite(step.completedAt) && step.state !== 'skipped'; });
  if (focus < 0) focus = steps.length - 1;
  var start = Math.max(0, Math.min(focus - 2, steps.length - limit));
  return steps.slice(start, start + limit);
}

/** 步骤行：状态、名字和用时；当前步骤用主文字色。level 2 是作业下面缩进的一层。 */
function actionsStepRows(job, checkedAt, level, limit) {
  var nested = level === 2;
  var shown = actionsStepWindow(job, limit || (nested ? 8 : 10));
  var rows = shown.map(function (step) {
    var duration = actionsJobDuration(step, checkedAt);
    return '<div data-ghost-row="' + (nested ? '2' : '') + '" style="--ar-step:' + (nested ? '2' : '1') + ';' +
      (nested && step.state === 'in_progress' ? 'color:var(--text-primary)' : '') + '">' +
      '<span style="--ar-ic:1">' + actionsStatusIcon(step.state, false, nested ? 14 : 16) + '</span>' +
      actionsRowContent(actionsClipLabel(step.name, 120), '', duration) + '</div>';
  }).join('');
  var hidden = Math.max(Number.isInteger(job.stepTotal) ? job.stepTotal : 0, job.steps.length) - shown.length;
  var more = hidden > 0
    ? '<div style="padding:3px 0;font-size:12px;line-height:18px;color:var(--text-tertiary)">' + prEsc(t('actionsStepsHidden', {count:hidden})) + '</div>' : '';
  return nested
    ? '<div style="margin:0 0 6px 7px;padding-left:16px;border-left:1px solid var(--border-default)">' + rows + more + '</div>'
    : rows + more;
}

function actionsCompactJobRow(job, checkedAt, openId, stepLimit) {
  var duration = actionsJobDuration(job, checkedAt);
  var step = actionsJobStep(job);
  var displayName = actionsClipLabel(job.name, 120);
  var attention = actionsJobFailed(job.state) || job.state === 'in_progress' || job.state === 'waiting' || job.state === 'action_required';
  var detail = attention ? [actionsLabel(job.state), step && step.name && actionsClipLabel(step.name, 120)].filter(Boolean).join(' · ') : '';
  var end = duration || (attention ? '' : actionsLabel(job.state));
  var rowBody = '<span style="display:flex;margin-top:1px">' + actionsStatusIcon(job.state) + '</span>' +
    actionsRowContent(displayName, detail, end, 'font-weight:500');
  if (!job.steps.length) return '<div data-ghost-row style="' + ACTIONS_LIST_ROW + '">' + rowBody + '</div>';
  var open = openId === job.id;
  var aria = actionsClipLabel(actionsDisclosureLabel(displayName + ' · ' + actionsLabel(job.state), open), 120);
  return prButton('actions:detailsteps:' + job.id, aria, ACTIONS_LIST_ROW + '--hover:' + PR_HOVER,
    rowBody + '<span style="display:flex;align-self:center">' + actionsChevron(open) + '</span>',
    ' data-ghost-row data-ghost-disclosure="' + (open ? 'open' : 'closed') + '" aria-expanded="' + open + '"') +
    (open ? actionsStepRows(job, checkedAt, 2, stepLimit) : '');
}

/** 工作流里声明了、但运行里还没出现的作业。 */
function actionsDeclaredNodeRow(node) {
  return '<div data-ghost-row style="' + ACTIONS_LIST_ROW + '"><span style="display:flex;margin-top:1px">' + actionsStatusIcon('unknown', node.declaration) + '</span>' +
    actionsRowContent(actionsClipLabel(node.name, 120), node.declaration || '', '', 'font-weight:500') + '</div>';
}

function actionsBoundedCompactList(jobs, declaredNodes, checkedAt, openId, budget, stepLimit) {
  var openJob = null;
  for (var k = 0; k < jobs.length; k++) if (jobs[k].id === openId) openJob = jobs[k];
  // The open job always stays and its steps are bounded on their own: opening a job never hides it or the rows before it.
  var bytes = openJob ? actionsApproxBytes(actionsCompactJobRow(openJob, checkedAt, null)) : 0;
  var out = '';
  var hidden = 0;
  for (var i = 0; i < jobs.length; i++) {
    if (jobs[i] === openJob) { out += actionsCompactJobRow(jobs[i], checkedAt, openId, stepLimit); continue; }
    var rowHtml = hidden ? '' : actionsCompactJobRow(jobs[i], checkedAt, openId);
    if (!hidden) bytes += actionsApproxBytes(rowHtml);
    // Even the leanest list keeps its first row.
    if (hidden || (bytes > budget && out)) { hidden++; continue; }
    out += rowHtml;
  }
  for (var j = 0; j < declaredNodes.length; j++) {
    var nodeHtml = hidden ? '' : actionsDeclaredNodeRow(declaredNodes[j]);
    if (!hidden) bytes += actionsApproxBytes(nodeHtml);
    if (hidden || bytes > budget) { hidden++; continue; }
    out += nodeHtml;
  }
  return out + (hidden ? '<div style="padding:3px 0;font-size:12px;line-height:18px;color:var(--text-tertiary)">' + prEsc(t('actionsJobsHidden', {count:hidden})) + '</div>' : '');
}

function actionsJobSelection(run, selection, page, openId, budget) {
  var jobs = actionsJobsInOrder(run);
  if (selection !== 'all' && selection !== 'more') {
    jobs = jobs.filter(function (job) { return String(job.id) === selection; });
  }
  var size = 12;
  var offset = Math.max(0, Math.min((page || 0) * size, Math.floor((jobs.length - 1) / size) * size));
  var lines = '';
  var bytes = 0;
  var hidden = 0;
  // The page shrinks with the card: rows past the budget are counted, the first row always shows.
  jobs.slice(offset, offset + size).forEach(function (job) {
    var row = hidden ? '' : actionsJobRow(job, 'actions:detailsteps:', openId);
    if (!hidden) bytes += actionsApproxBytes(row);
    if (hidden || (budget && bytes > budget && lines)) { hidden++; return; }
    lines += row;
  });
  if (hidden) lines += '<div style="padding:3px 0;font-size:12px;line-height:18px;color:var(--text-tertiary)">' + prEsc(t('actionsJobsHidden', {count:hidden})) + '</div>';
  return lines + (jobs.length > size ? '<div>' + (offset + 1) + '–' + Math.min(offset + size, jobs.length) + '/' + jobs.length +
    (offset > 0 ? actionsButton('actions:jobpage:' + (offset / size - 1), '‹', 'secondary') : '') +
    (offset + size < jobs.length ? actionsButton('actions:jobpage:' + (offset / size + 1), '›', 'secondary') : '') + '</div>' : '');
}

function actionsDetailsJobs(run, budget) {
  var groups = new Map();
  var attention = [];
  for (var job of run.jobs) {
    if (actionsJobFailed(job.state) || job.state === 'in_progress' || job.state === 'waiting' || job.state === 'action_required') {
      attention.push(job);
    } else {
      if (!groups.has(job.state)) groups.set(job.state, []);
      groups.get(job.state).push(job.name);
    }
  }
  var lines = '';
  var bytes = 0;
  function appendLine(html) {
    bytes += html.replace(/[^\x00-\x7f]/g, '...').length;
    if (bytes > budget) return false;
    lines += '<div style="padding:3px 0">' + html + '</div>';
    return true;
  }
  var partial = !run.complete;
  var sortedAttention = attention.sort(function (a, b) { return Number(actionsJobFailed(b.state)) - Number(actionsJobFailed(a.state)); });
  if (sortedAttention.length > 8) partial = true;
  for (var job of sortedAttention.slice(0, 8)) {
    var steps = job.steps.filter(function (step) { return actionsJobFailed(step.state) || step.state === 'in_progress'; });
    var html = '<strong style="color:var(--text-primary)">' + prEsc(job.name) + '</strong> · ' + prEsc(actionsLabel(job.state));
    for (var step of steps.slice(0, 3)) html += '<div style="margin-inline-start:12px">' + prEsc(step.name) + ' · ' + prEsc(actionsLabel(step.state)) + '</div>';
    if (!appendLine(html)) { partial = true; break; }
  }
  for (var pair of groups) {
    var names = pair[1];
    var preview = names.slice(0, 8).map(prEsc).join(' / ') + (names.length > 8 ? ' …' : '');
    if (!appendLine('<strong style="color:var(--text-primary)">' + prEsc(actionsLabel(pair[0])) + ' (' + names.length + ')</strong>　' + preview)) {
      partial = true;
      break;
    }
  }
  return lines + (partial ? '<div>' + prEsc(t('actionsPartial')) + '</div>' : '');
}

function actionsRuleReason(reason) {
  switch (reason) {
    case 'idle': return t('actionsRuleIdle');
    case 'filtered': return t('actionsRuleFiltered');
    case 'allowed': return t('actionsRuleAllowed');
    case 'awaiting receipt': return t('actionsRuleAwaitingReceipt');
    case 'delivery uncertain': return t('actionsRuleDeliveryUncertain');
    case 'retry deferred': return t('actionsRuleRetryDeferred');
    case 'gh-auth': return t('actionsGhAuth');
  }
  if (typeof reason === 'string' && /^REST backoff(?: |$)/.test(reason)) return t('actionsRuleRateLimited');
  if (typeof reason === 'string' && /^(Rule |Choose a local rule|Custom rule requires)/.test(reason)) return t('actionsRuleScriptFailed');
  return t('actionsRuleCheckFailed');
}

/**
 * level：整张卡快超出宿主上限时逐级精简。先少显示几步，再减少作业列表的行数（展开的作业保留），
 * 然后（lean）去掉步骤、展开的作业步骤，通知只留前几条；最后只留通知、确认和刷新。
 */
var ACTIONS_DETAIL_LEVELS = [
  { list: 13500, steps: 10, nested: 8 },
  { list: 13500, steps: 6, nested: 4 },
  { list: 8000, steps: 6, nested: 4 },
  { list: 4000, steps: 6, nested: 4 },
  { list: 1500, lean: true },
  // Minimal: only the notices (and their acknowledgement) and the refresh at the bottom.
  { list: 0, lean: true, minimal: true },
];
function actionsDetails(card, level, noDag) {
  var budget = ACTIONS_DETAIL_LEVELS[level || 0];
  var lean = Boolean(budget.lean);
  var run = card.countView || card.snapshot;
  var single = actionsSingleJob(card);
  var lines = '';
  if (single && single.steps.length && !lean) lines += actionsStepRows(single, run.checkedAt, 1, budget.steps);
  if (card.countView) lines += actionsCountRows(card.countView).slice(1).map(function (row) { return '<div>' + prEsc(row) + '</div>'; }).join('');
  if (run && !card.countView) {
    if (run.name && actionsShortTitle(run.name) !== run.name) {
      lines += '<div style="margin-bottom:8px">' + prEsc(t('actionsOriginalTitle')) + ' ' + prEsc(run.name) + '</div>';
    }
    if (!single) {
      var graph = actionsBindGraph(card);
      var declaredNodes = graph.nodes.filter(function (node) { return node.declaration && !node.jobs.length; });
      // Only offer DAG layout when at least 2 verified nodes exist (never a 1x1 graph void).
      var dagLayout = graph.nodes.length >= 2 && !graph.partial ? actionsGraphLayout(graph) : null;
      var dagHtml = dagLayout && !noDag ? actionsGraphView(card, graph, dagLayout) : '';
      if (!dagHtml || actionsApproxBytes(dagHtml) > 14500) {
        dagLayout = null;
        dagHtml = '';
      }
      var isDag = Boolean(dagLayout && card.viewMode === 'dag');
      var showAllJobs = !isDag && run.jobs.length > 12;
      if (dagLayout || showAllJobs) {
        lines += '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px">' +
          (dagLayout ? '<div style="display:inline-flex;flex:none;gap:2px;padding:2px;border-radius:9999px;background:var(--surface-chip)">' +
            prSegment('actions:view:list', t('actionsViewList'), !isDag, prEsc(t('actionsViewList'))) +
            prSegment('actions:view:dag', t('actionsViewDag'), isDag, prEsc(t('actionsViewDag'))) +
          '</div>' : '') +
          (showAllJobs ? actionsButton('actions:jobs:all', t('actionsAllJobs'), 'secondary', card.jobSelection === 'all') : '') +
        '</div>';
      }
      if (isDag) {
        lines += dagHtml;
      } else if (card.jobSelection) {
        lines += actionsJobSelection(run, card.jobSelection, card.jobPage, lean ? null : card.detailOpenJob, budget.list + 6500);
      } else if (run.jobs.length > 12) {
        lines += actionsDetailsJobs(run, budget.list + 6500);
      } else if (run.jobs.length > 0 || declaredNodes.length > 0) {
        lines += actionsBoundedCompactList(actionsJobsInOrder(run), declaredNodes, run.checkedAt, lean ? null : card.detailOpenJob, budget.list, budget.nested);
      }
    }
    if (run.attempt > 1 || card.previousAttempt) {
      var history = [t('actionsAttempt', { attempt: run.attempt }), actionsLabel(run.state)];
      if (card.previousAttempt) history.push(t('actionsAttempt', { attempt: card.previousAttempt.attempt }), actionsLabel(card.previousAttempt.state));
      lines += '<div style="margin-top:8px">' + prEsc(history.join(' · ')) + '</div>';
    }
  }
  if (budget.minimal) lines = '';
  if (card.ruleLastResult) lines += '<div>' + prEsc(t('actionsRuleDecision', {result:actionsRuleReason(card.ruleLastResult.reason)})) + '</div>';
  // Lean details keep the first few notices, each to one or two lines.
  var noticeLimit = lean ? 3 : 8;
  function noticeText(event) { return lean ? actionsClipLabel(event.text, 120) : event.text; }
  var uncertain = card.uncertain || [];
  if (uncertain.length) lines += '<div style="margin-top:8px">' + prEsc(t('actionsDeliveryUncertain')) + '</div>' +
    uncertain.slice(0, noticeLimit).map(function (event) { return '<div>' + prEsc(noticeText(event)) + '</div>'; }).join('');
  var pending = card.pending || [];
  if (pending.length) lines += '<div style="margin-top:11px;color:var(--text-primary,#191919);font-weight:600">' + prEsc(card.deliveryIssue === 'retry' ? t('actionsDeliveryRetry') : t('actionsPending')) + '</div>' +
    pending.slice(0, noticeLimit).map(function (event) { return '<div style="padding:3px 0">' + prEsc(noticeText(event)) + '</div>'; }).join('') +
    '<div style="margin-top:4px">' + prEsc(t('actionsFollowApprovalNotice')) + '</div>' +
    actionsButton('actions:ack', t('actionsAck'), 'secondary');
  // Run number, commit and the last check sit with a refresh at the bottom of the details.
  var metadata = [card.runId && '#' + card.runId, card.sha && card.sha.slice(0, 8), run && run.checkedAt && t('actionsLastChecked') + ' ' +
    new Date(run.checkedAt).toLocaleString(currentLocale(), { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false })].filter(Boolean);
  var footer = '<div style="display:flex;align-items:center;gap:8px;margin-top:6px;padding:6px 0 0;border-top:1px solid var(--border-default)">' +
    '<div style="flex:1;min-width:0;color:var(--text-tertiary)">' + prEsc(metadata.join(' · ')) + '</div>' +
    prButton('actions:refresh', t('prRefresh'), 'display:inline-flex;flex:none;align-items:center;gap:5px;height:28px;padding:0 8px;border-radius:9999px;' +
      'font-size:12px;font-weight:500;color:var(--text-primary);--hover:' + PR_HOVER, actionsIconSlot('refresh-cw', 13, ACTIONS_REFRESH_GLYPH) + prEsc(t('prRefresh'))) + '</div>';
  return '<div data-ghost-details style="margin-top:12px;padding:8px 16px 0;border-top:1px solid var(--border-default,#ddd);' + ACTIONS_SECONDARY + ';line-height:18px">' +
    // Rows reach 8px past each side for their hover background; the padding keeps them inside the scroll box.
    '<div style="max-height:360px;margin:0 -8px;padding:0 8px;overflow:auto;overscroll-behavior:contain">' + lines + '</div>' + footer + '</div>';
}

function actionsButton(action, label, appearance, expanded) {
  var inner = prEsc(label);
  var attributes = typeof expanded === 'boolean' ? ' aria-expanded="' + expanded + '"' : '';
  if (appearance === 'primary') return prButton(action, label, PR_PILL + PR_CTA_STYLE, inner, ' data-ghost-primary');
  return prButton(action, attributes ? actionsDisclosureLabel(label, expanded) : label, 'display:inline-flex;align-items:center;height:32px;padding:0 7px;gap:4px;border-radius:9999px;font-size:12px;font-weight:500;color:var(--text-secondary);--hover:' + PR_HOVER, (attributes ? actionsChevron(expanded) : '') + inner, attributes);
}

/** 声明高度宁低勿高，宿主按内容量高只会往上调，避免卡片底部留白。 */
function actionsCardHeight(card, settings) {
  var h = 118;
  var hasBanner = Boolean(card.followOwner || (card.note && card.note !== t('actionsFollowApprovalNotice')) ||
    card.deliveryIssue === 'retry' || (card.uncertain || []).length);
  if (hasBanner) h += 26;
  if (card.settingsOpen) {
    h += (!settings || settings.unreadable) ? 120 : 280;
  } else if (card.more) {
    var hasDagView = card.viewMode === 'dag' && !actionsSingleJob(card) && card.snapshot && !card.countView;
    h += hasDagView ? 240 : 180;
  }
  return Math.min(640, h);
}

async function actionsDraw(card, sourceCallId, settings) {
  await actionsCardFile(card.id, card);
  await actionsPublishCheckpoint(card).catch(function () {});
  actionsWatchDecision(card);
  var activeSettings = settings;
  if (!activeSettings && card.settingsOpen) {
    activeSettings = await readActionsSettings();
  }
  var html = actionsRender(card, activeSettings);
  // Ghost v2 displays the compositor-safe animated document only while the
  // card is working. Terminal reads and pages without running icons stay static.
  var working = card.snapshot && !card.snapshot.terminal && html.includes('style="--actions-run-arc:1;');
  var msg = { type: 'card-update', callId: card.id, v: 2, state: working ? 'working' : 'done', html: html,
    height: actionsCardHeight(card, activeSettings) };
  if (sourceCallId && sourceCallId !== card.id) msg.sourceCallId = sourceCallId;
  if (!await sendCardUpdate(msg)) throw new ActionsCardDeliveryError(t('actionsUnavailable'));
}

async function actionsRefresh(card, callId, loadGraph, startingFollow) {
  card.note = '';
  await actionsRefreshOwner(card);
  var ownedSchedule = null;
  if (card.scheduleId) {
    try {
      var schedule = await prSchedule('schedule_get', { id: card.scheduleId });
      if (await ownsActionsSchedule(schedule, card, card.scheduleId)) {
        card.following = schedule.status === 'active';
        card.followUnknown = false;
        ownedSchedule = schedule;
      } else {
        card.following = false;
        card.followUnknown = Boolean(schedule);
      }
    } catch (_) {
      card.followUnknown = true;
    }
  }
  if (card.following) {
    try { actionsApplyDecision(card, await actionsReadDecision(card)); } catch (_) {}
    await actionsReconcileDelivery(card);
  }
  var fresh = false;
  try {
    if (!card.retryAt || Date.now() >= card.retryAt) {
      card.retryAt = null;
      await actionsSnapshot(card, callId, loadGraph, startingFollow);
      fresh = true;
    } else {
      card.note = formatRateLimitNote(card.retryAt);
    }
  } catch (error) {
    card.note = String(error.message || t('actionsUnavailable')).slice(0, 240);
    if (error.retryAt) card.retryAt = error.retryAt;
  }
  if (card.following && fresh) await actionsCollectNotices(card);
  if (card.following && ownedSchedule) await actionsSyncCadence(card, ownedSchedule);
  return fresh;
}

function actionsEventText(event) {
  if (event.kind === 'approval') return t('actionsApproval');
  if (event.kind === 'job_failure') {
    if (event.state === 'cancelled') return t('actionsCancelledJob', {job:event.jobName});
    return t('actionsFailedJobs', {jobs:event.jobName}) + (event.step ? ' · ' + event.step : '');
  }
  if (event.kind === 'run_finished') return t('actionsRunResult', {state:actionsLabel(event.state)});
  return actionsLabel(event.state);
}

async function actionsCollectNotices(card) {
  var observed = card.followRule === 'final' && card.countView
    ? Object.assign({jobs:[]}, card.countView) : card.snapshot;
  if (!card.followRule || !observed) return;
  var result = await cindy.node.request({method:'actionsEvents',params:{run:observed}});
  if (!result || !Array.isArray(result.result)) throw new Error(t('actionsUnavailable'));
  var record = await actionsReadDecision(card);
  actionsApplyDecision(card, record);
  card.ruleFinal = result.result.find(function (event) { return event.final; }) || null;
  var stored = new Set((card.notified || []).concat((card.pending || []).map(function (event) { return event.id; }),
    (card.uncertain || []).map(function (event) { return event.id; }), card.ruleFiltered || []));
  var candidates = new Map();
  for (var event of (card.ruleCandidates || []).concat(result.result)) {
    if (!stored.has(event.id) && (card.followRule !== 'final' || event.final)) candidates.set(event.id,event);
  }
  card.ruleCandidates = Array.from(candidates.values());
  if (card.followRule !== 'custom') {
    card.pending = (card.pending || []).concat(result.result.filter(function (event) {
      return !stored.has(event.id) && (card.followRule === 'exceptions' || event.final);
    }).map(function (event) { return {id:event.id,text:actionsEventText(event)}; }));
  }
}

function actionsTargetFinished(card) {
  return Boolean((card.countView || card.snapshot || {}).terminal);
}

async function actionsStart(card, fresh, eff) {
  if (card.following && !card.followUnknown) return 'active';
  if (card.followOwner) return 'existing_task';
  if (!fresh) return 'unverified';
  if (actionsTargetFinished(card)) return 'finished';
  card.followRule = card.followRule || (eff && !eff.unreadable && eff.notifyRule) || 'exceptions';
  await actionsCardFile(card.id, card);
  try {
    var owner = await actionsFollow(card, true, eff && !eff.unreadable ? eff.notifyModel : undefined);
    card.followUnknown = false;
    if (owner) {
      card.followOwner = owner;
      card.note = '';
      return 'existing_task';
    }
    await actionsCollectNotices(card);
    return 'active';
  } catch (error) {
    card.following = false;
    card.followUnknown = error.followState !== 'checkpoint_failed';
    card.note = String(error.message || t('actionsScheduleUnavailable')).slice(0, 200);
    return error.followState || 'unverified';
  }
}

function shouldFinishActionsFollow(card) {
  if (!card.following || card.followUnknown || !card.scheduleId || (card.pending || []).length) return false;
  var terminal = card.ruleFinal;
  return Boolean(terminal && (card.notified || []).concat(card.ruleFiltered || [],
    (card.uncertain || []).map(function (event) { return event.id; })).includes(terminal.id));
}

async function actionsFinishFollow(card, callId, fresh) {
  if (!fresh || !shouldFinishActionsFollow(card)) return true;
  // A rerun can start before settlement. Check its attempt and conclusion,
  // then re-read this card's exact schedule before pausing it.
  try {
    var latest = await actionsReadRun(card, callId);
    if (latest.status !== 'completed' || latest.run_attempt + ':final:' + actionsResult(latest) !== card.ruleFinal.id) return true;
    await actionsPause(card, card.scheduleId);
    return true;
  } catch (_) {
    // The checkpoint leaves this round eligible if pause could not be verified.
    return false;
  }
}

// Decisions can change without an Agent turn (filtered final, route
// refusal, or exhausted delivery retries). Observe only local state on idle.
var actionsRuleTimers = new Map();
// App delivery can start or stop without any check running, so the idle watch
// also rereads the schedule's delivery state, at most once per five minutes.
var actionsCadenceChecks = new Map();
function actionsWatchDecision(card) {
  if (!card.following || card.followUnknown || !card.scheduleId) {
    if (actionsRuleTimers.has(card.id)) clearTimeout(actionsRuleTimers.get(card.id));
    actionsRuleTimers.delete(card.id);
    actionsCadenceChecks.delete(card.id);
    return;
  }
  if (actionsRuleTimers.has(card.id)) return;
  var id = card.id, scheduleId = card.scheduleId, sessionId = card.sessionId;
  var timer = setTimeout(function () {
    enqueueActions(async function () {
      var saved = await actionsCardFile(id);
      if (!saved || !saved.following || saved.scheduleId !== scheduleId || saved.sessionId !== sessionId) return null;
      var record = await actionsReadDecision(saved);
      if (!record || !record.lastResult || record.lastResult.at === (saved.observedDecisionAt || 0)) {
        if (Date.now() - (actionsCadenceChecks.get(id) || 0) >= ACTIONS_POLL_MS) {
          actionsCadenceChecks.set(id, Date.now());
          var current = await prSchedule('schedule_get', {id:scheduleId});
          if (await ownsActionsSchedule(current,saved,scheduleId) && current.status === 'active') await actionsSyncCadence(saved,current);
        }
        return saved;
      }
      var row = await prSchedule('schedule_get', {id:scheduleId});
      if (!await ownsActionsSchedule(row,saved,scheduleId) || row.status !== 'active') return null;
      var before = JSON.stringify([saved.pending,saved.uncertain,saved.ruleLastResult && saved.ruleLastResult.reason,saved.deliveryIssue]);
      actionsApplyDecision(saved,record);
      var delivered = await actionsReconcileDelivery(saved);
      if (record.terminal) saved.ruleFinal = {id:record.terminal};
      var settle = shouldFinishActionsFollow(saved);
      if (settle) {
        // Refresh terminal status for display before pausing, without
        // dropping the retained outcome if GitHub is temporarily unavailable.
        var fresh = await actionsRefresh(saved);
        if (fresh) await actionsFinishFollow(saved,undefined,true);
        if (!fresh || saved.following && shouldFinishActionsFollow(saved)) return saved;
      } else {
        // The refresh above already did this for a settling follow.
        await actionsSyncCadence(saved,row);
      }
      saved.observedDecisionAt = record.lastResult.at;
      await actionsCardFile(id,saved);
      if (settle || delivered || before !== JSON.stringify([saved.pending,saved.uncertain,saved.ruleLastResult && saved.ruleLastResult.reason,saved.deliveryIssue])) {
        await actionsDraw(saved);
      }
      return saved;
    }).then(function (saved) {
      actionsRuleTimers.delete(id);
      if (saved) actionsWatchDecision(saved);
    }, function () {
      actionsRuleTimers.delete(id);
      actionsWatchDecision(card);
    });
  }, 60000);
  if (timer && typeof timer.unref === 'function') timer.unref();
  actionsRuleTimers.set(id,timer);
}

var actionsReceiptChecks = new Set();
var ACTIONS_RECEIPT_DELAYS = [2000, 4000, 8000, 16000, 30000, 60000];

// The host finalizes a schedule receipt after the reporting tool has returned.
// Recheck only this subscription, for a bounded window, using the same public
// scheduler calls as manual refresh. The persisted gate still covers restarts.
function actionsWatchReceipts(card) {
  if (!card.following || card.followUnknown || !card.scheduleId ||
      !(card.pending || []).length || actionsReceiptChecks.has(card.id)) return;
  var id = card.id;
  var scheduleId = card.scheduleId;
  var sessionId = card.sessionId;
  actionsReceiptChecks.add(id);
  function check(index) {
    if (index === ACTIONS_RECEIPT_DELAYS.length) {
      actionsReceiptChecks.delete(id);
      return;
    }
    var timer = setTimeout(function () {
      enqueueActions(async function () {
        var current = await actionsCardFile(id);
        if (!current || !current.following || current.followUnknown ||
            current.scheduleId !== scheduleId || current.sessionId !== sessionId) return true;
        var schedule = await prSchedule('schedule_get', { id: scheduleId });
        if (!await ownsActionsSchedule(schedule, current, scheduleId)) return true;
        if (schedule.status === 'paused') {
          current.following = false;
          await actionsDraw(current);
          return true;
        }
        if (schedule.status !== 'active') return true;
        var delivered = await actionsReconcileDelivery(current);
        // Persist receipt before pausing, then publish only the final card
        // state. The host rate-limits two consecutive card updates.
        if (delivered) await actionsCardFile(id, current);
        var done = !(current.pending || []).length && await actionsFinishFollow(current, undefined, true);
        if (delivered || !current.following) await actionsDraw(current);
        return done;
      }).then(function (done) {
        if (done) actionsReceiptChecks.delete(id);
        else check(index + 1);
      }, function () { check(index + 1); });
    }, ACTIONS_RECEIPT_DELAYS[index]);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }
  check(0);
}

function actionsPlainSummary(card) {
  var run = card.countView || card.snapshot;
  if (!run) return card.note || '';
  var heading = actionsShortTitle(run.name) || 'GitHub Actions';
  var stateText = actionsLabel(run.approval ? 'waiting' : run.state);
  var parts = [heading, stateText];
  if (run.approval) parts.push(t('actionsApproval'));
  var single = actionsSingleJob(card);
  if (single) {
    var seg = [single.name, actionsLabel(single.state), actionsStepCount(single), actionsJobDuration(single, run.checkedAt)].filter(Boolean);
    parts.push(seg.join(' · '));
    if (actionsJobFailed(single.state)) {
      var fStep = single.failedStep || (actionsJobStep(single) || {}).name;
      if (fStep) parts.push(t('actionsFailedStep', { step: fStep }));
    }
  } else if (card.countView) {
    if (Number.isSafeInteger(card.countView.done)) {
      parts.push(t('actionsObservedProgress', { finished: card.countView.done, total: card.countView.total }));
    } else if (card.countView.total !== null) {
      parts.push(card.countView.terminal
        ? t('actionsGraphJobs', { count: card.countView.total })
        : t('actionsCurrentCount', { count: card.countView.total }));
    }
  } else if (Array.isArray(run.jobs)) {
    var finished = run.jobs.filter(function (job) {
      return ['success', 'failure', 'cancelled', 'skipped', 'timed_out', 'startup_failure', 'stale', 'neutral', 'action_required'].includes(job.state);
    }).length;
    var total = run.complete ? run.jobs.length : run.reportedTotal;
    var vals = { finished: finished, total: Number.isSafeInteger(total) ? total : '?' };
    parts.push(run.complete && run.terminal ? t('actionsJobProgress', vals) : t('actionsObservedProgress', vals));
    var failed = run.jobs.filter(function (job) { return actionsJobFailed(job.state); });
    if (failed.length) {
      var step = failed[0].failedStep || (actionsJobStep(failed[0]) || {}).name;
      parts.push(t('actionsFailedJobs', { jobs: failed[0].name }) + (step ? ' · ' + step : ''));
    }
  }
  return parts.filter(Boolean).join(' · ');
}

async function actionsCardTool(args, callId) {
  var sessionId = args.session_context && args.session_context.session_id;
  if (!sessionId || typeof callId !== 'string' || !ACTIONS_CARD_ID.test(callId) ||
      (args.follow !== undefined && typeof args.follow !== 'boolean') ||
      (args.triggered !== undefined && typeof args.triggered !== 'boolean')) return fail(t('actionsInvalid'));
  var card;
  var existingCard = null;
  if (args.card_id) {
    card = await actionsCardFile(args.card_id);
    if (!card || card.sessionId !== sessionId || !card.runId ||
        args.run_url || args.repo || args.run_id || args.head_sha) return fail(t('actionsInvalid'));
    existingCard = card;
  } else {
    var repo = actionsRepo(args.repo);
    var runId = args.run_id;
    if (args.run_url !== undefined) {
      var match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/actions\/runs\/([1-9]\d*)\/?(?:[?#][^\s]*)?$/i.exec(prText(args.run_url));
      if (!match || args.repo !== undefined || runId !== undefined) return fail(t('actionsInvalid'));
      repo = actionsRepo(match[1]);
      runId = Number(match[2]);
    }
    if (!repo || !Number.isSafeInteger(runId) || runId < 1 ||
        (args.head_sha && !ACTIONS_SHA.test(args.head_sha))) return fail(t('actionsInvalid'));
    card = { id: callId, sessionId: sessionId, repo: repo, runId: runId, sha: args.head_sha || '', following: false };
    existingCard = await actionsFindCard(card);
    if (existingCard) card = existingCard;
  }
  if (args.follow_rule !== undefined) {
    if (args.follow === false || (args.follow !== true && args.triggered !== true) ||
        !['exceptions', 'final', 'custom'].includes(args.follow_rule)) return fail(t('actionsInvalid'));
  }
  var settings = await readActionsSettings();
  var eff = effectiveActionsSettings(card.repo, settings);
  var hasOwnedSubscription = Boolean(existingCard && (existingCard.following || existingCard.followUnknown || existingCard.scheduleId));
  if (!args.card_id && !hasOwnedSubscription && !settings.unreadable && eff.cardEnabled === false) {
    var probeCard = { id: callId, sessionId: sessionId, repo: card.repo, runId: card.runId, sha: card.sha, following: false };
    await actionsRefresh(probeCard, callId, false, false);
    var disabledRun = probeCard.countView || probeCard.snapshot;
    return {
      ok: true,
      result: {
        card_disabled: true,
        card_shown: false,
        repo: probeCard.repo,
        run_id: probeCard.runId,
        url: actionsUrl(probeCard),
        state: disabledRun ? disabledRun.state : undefined,
        following: false,
        follow_state: actionsTargetFinished(probeCard) ? 'finished' : 'inactive',
        summary: actionsPlainSummary(probeCard),
        settings: actionsSettingsForAgent(eff),
        next: t('actionsCardDisabledNext'),
        read_error: probeCard.note || undefined,
      },
    };
  }
  var wantNotify = args.follow === true || (args.triggered === true && args.follow !== false && !settings.unreadable && eff.autoNotify === true);
  if (wantNotify) {
    if (args.follow_rule !== undefined) {
      if (card.scheduleId && card.followRule !== args.follow_rule) return fail(t('actionsInvalid'));
      card.followRule = args.follow_rule;
    } else if (!card.followRule && !settings.unreadable) {
      card.followRule = eff.notifyRule || 'exceptions';
    }
  }
  var fresh = await actionsRefresh(card, callId, !args.card_id, wantNotify);
  var followState = wantNotify ? await actionsStart(card, fresh, eff) : null;
  await actionsFinishFollow(card, callId, fresh);
  await actionsDraw(card, callId, settings);
  actionsWatchReceipts(card);
  var active = card.following && !card.followUnknown;
  var owner = card.followOwner;
  var otherTask = owner && owner.sessionId !== card.sessionId;
  return { ok: true, result: { card_id: card.id, run_id: card.runId, following: Boolean(active),
    follow_state: owner ? 'existing_task' : active ? 'active' : card.followUnknown || followState === 'unverified' ? 'unverified' : actionsTargetFinished(card) ? 'finished' : 'inactive',
    disposition: owner ? 'existing_task' : undefined,
    owner_card_id: owner ? owner.cardId : undefined,
    owner_session_id: owner ? owner.sessionId : undefined,
    task_url: otherTask ? 'cindy://session/' + encodeURIComponent(owner.sessionId) : undefined,
    next: owner ? (otherTask ? t('actionsOtherTask') : t('actionsSameTaskNext')) : undefined,
    state: (card.countView || card.snapshot || {}).state,
    settings: actionsSettingsForAgent(eff),
    pending_notices: (card.pending || []).map(function (event) {
      return Object.assign({ marker: actionsDeliveryMarker(card, event) }, event);
    }),
    delivery: card.pending && card.pending.length ? (card.deliveryIssue === 'retry' ? 'retrying' : 'unconfirmed') :
      (card.uncertain || []).length ? 'unknown' : 'no_pending_notice',
    rule_guide: active && card.followRule ? 'skills/pr/references/actions-notifications.md' : undefined,
    follow_up: active ? t('actionsFollowReport') : undefined,
    read_error: card.note || undefined } };
}

async function saveActionsNotifyModelForScope(card, settings, scope, route) {
  var resolved = route === null ? null : (prFollowModelFrom(route) || await resolveFollowModelValue(route));
  if (route !== null && !resolved) return { settings: settings, error: t('prSettingFailed') };
  var repoKey = card.repo ? String(card.repo).toLowerCase() : '';
  var saved = await writeActionsSettings(function (next) {
    if (scope === 'repo' && repoKey) {
      setActionsRepoOverrideKey(next, repoKey, 'notifyModel', resolved);
    } else {
      next.notifyModel = resolved;
    }
    if (resolved) next.lastNotifyModel = resolved;
  });
  await syncLiveActionsModelSchedules(card, saved, scope === 'repo' && repoKey ? { repo: repoKey } : {});
  return { settings: saved };
}

async function pickActionsNotifyModel(card, settings, scope, msg) {
  var current = resolveActionsSetting(card.repo, settings, scope, 'notifyModel').value;
  var initial = current && !current.route.agentDeviceId ? current.route : null;
  var picked = await cindy.pickModel(Object.assign(
    initial ? { initial: initial } : {},
    msg.mobilePageId ? { mobilePageId: msg.mobilePageId } : {}
  ));
  if (!picked || picked.ok !== true) {
    if (picked && picked.errorCode === 'CANCELLED') return { settings: settings };
    return { settings: settings, error: (picked && (picked.message || picked.errorCode)) || 'UNAVAILABLE' };
  }
  return saveActionsNotifyModelForScope(card, settings, scope, picked.cleared === true ? null : picked.route);
}

async function actionsCardAction(msg) {
  if (!msg.sessionId || typeof msg.callId !== 'string' || !ACTIONS_CARD_ID.test(msg.callId)) return;
  var action = msg.actionId;
  var graphAction = /^actions:(graph:(\d+)|graphpage:(\d+)|member:(\d+))$/.exec(action);
  var jobAction = /^actions:(jobs:(all|more|[0-9]+)|jobpage:([0-9]+))$/.exec(action);
  var stepsAction = /^actions:(membersteps|detailsteps):([0-9]+)$/.exec(action);
  var setAction = /^actions:set:(scope:(repo|global)|toggle:(cardEnabled|autoNotify)|rule:(exceptions|final)|reset:(cardEnabled|autoNotify|notifyRule|notifyModel)|resetAll|modelPick|modelTask|refresh)$/.exec(action);
  var viewAction = /^actions:view:(list|dag)$/.exec(action);
  if (!jobAction && !graphAction && !stepsAction && !setAction && !viewAction &&
      !['actions:ack', 'actions:more', 'actions:settings', 'actions:follow', 'actions:stop', 'actions:refresh', 'actions:open-task'].includes(action)) return;
  var card = await actionsCardFile(msg.callId);
  if (!card || card.sessionId !== msg.sessionId || !card.runId) return;
  if (action === 'actions:settings') {
    card.settingsOpen = !card.settingsOpen;
    if (card.settingsOpen) card.more = false;
    var toggleSettings = card.settingsOpen ? await readActionsSettings() : null;
    return actionsDraw(card, undefined, toggleSettings);
  }
  if (setAction) {
    var curSettings = await readActionsSettings();
    var scope = actionsCardActiveScope(card);
    if (scope === 'repo' && !card.repo) scope = 'global';
    var repoKey = card.repo ? String(card.repo).toLowerCase() : '';
    card.note = '';
    if (action === 'actions:set:refresh') {
      return actionsDraw(card, undefined, curSettings);
    }
    if (setAction[2]) {
      card.settingsScope = setAction[2] === 'repo' && card.repo ? 'repo' : 'global';
      return actionsDraw(card, undefined, curSettings);
    }
    if (curSettings.unreadable) {
      card.note = t('actionsSettingsReadFailed');
      return actionsDraw(card, undefined, curSettings);
    }
    try {
      if (setAction[3]) {
        var toggleKey = setAction[3];
        var curVal = resolveActionsSetting(card.repo, curSettings, scope, toggleKey).value;
        curSettings = await writeActionsSettings(function (next) {
          if (scope === 'repo' && repoKey) setActionsRepoOverrideKey(next, repoKey, toggleKey, !curVal);
          else next[toggleKey] = !curVal;
        });
      } else if (setAction[4]) {
        var nextRule = setAction[4];
        curSettings = await writeActionsSettings(function (next) {
          if (scope === 'repo' && repoKey) setActionsRepoOverrideKey(next, repoKey, 'notifyRule', nextRule);
          else next.notifyRule = nextRule;
        });
      } else if (setAction[5]) {
        var resetKey = setAction[5];
        if (scope === 'repo' && repoKey) {
          curSettings = await writeActionsSettings(function (next) {
            if (next.repoOverrides && next.repoOverrides[repoKey]) {
              delete next.repoOverrides[repoKey][resetKey];
              if (Object.keys(next.repoOverrides[repoKey]).length === 0) delete next.repoOverrides[repoKey];
            }
          });
          if (resetKey === 'notifyModel') await syncLiveActionsModelSchedules(card, curSettings, { repo: repoKey });
        }
      } else if (action === 'actions:set:resetAll') {
        if (scope === 'repo' && repoKey) {
          curSettings = await writeActionsSettings(function (next) {
            if (next.repoOverrides) delete next.repoOverrides[repoKey];
          });
          await syncLiveActionsModelSchedules(card, curSettings, { repo: repoKey });
        }
      } else if (action === 'actions:set:modelTask') {
        var cleared = await saveActionsNotifyModelForScope(card, curSettings, scope, null);
        curSettings = cleared.settings;
      } else if (action === 'actions:set:modelPick') {
        if (msg.modelSelection) {
          var chosen = await saveActionsNotifyModelForScope(card, curSettings, scope, msg.modelSelection);
          curSettings = chosen.settings;
          if (chosen.error) card.note = t('prFollowModelFailed', { detail: chosen.error });
        } else if (typeof cindy.pickModel === 'function') {
          var picked = await pickActionsNotifyModel(card, curSettings, scope, msg);
          curSettings = picked.settings;
          if (picked.error) card.note = t('prFollowModelFailed', { detail: String(picked.error).slice(0, 120) });
        }
      }
    } catch (e) {
      card.note = t('prSettingFailed');
    }
    return actionsDraw(card, undefined, curSettings);
  }
  if (viewAction) {
    card.viewMode = viewAction[1];
    card.more = true;
    card.settingsOpen = false;
    return actionsDraw(card);
  }
  if (action === 'actions:open-task') {
    if (!card.followOwner || card.followOwner.sessionId === card.sessionId) return;
    card.note = '';
    await actionsRefreshOwner(card);
    if (card.followOwner) {
      var navigation = await handOffPr(card, 'pr:open-task', null, msg, prTaskUrl(card.followOwner.sessionId));
      card.note = navigation.unknown ? t('prHandoffUnknown') : navigation.ok ? '' : t('prHandoffFailed');
    }
    return actionsDraw(card);
  }
  if (card.followOwner && (action === 'actions:ack' || action === 'actions:stop')) return;
  if (action === 'actions:follow' && card.following && !card.followUnknown) return;
  if (stepsAction) {
    if (!card.snapshot) return;
    var id = Number(stepsAction[2]);
    var rows = card.snapshot.jobs;
    var field = 'detailOpenJob';
    if (stepsAction[1] === 'membersteps') {
      var parent = actionsBindGraph(card).nodes.find(function (node) { return node.id === card.graphSelection; });
      if (!parent || parent.jobs.length < 2) return;
      rows = parent.jobs;
      field = 'graphOpenJob';
    } else if (!card.more) return;
    if (!rows.some(function (job) { return job.id === id && job.steps.length; })) return;
    card[field] = card[field] === id ? null : id;
    return actionsDraw(card);
  }
  if (graphAction) {
    if (!card.snapshot) return;
    if (graphAction[2]) {
      var selected = actionsBindGraph(card).nodes.find(function (node) {
        return node.jobs.length && String(node.jobs[0].id) === graphAction[2];
      });
      if (!selected || (selected.jobs.length === 1 && !selected.jobs[0].steps.length)) return;
      card.graphSelection = card.graphSelection === selected.id ? null : selected.id;
      card.graphMemberPage = 0;
      delete card.graphOpenJob;
    } else if (graphAction[4]) {
      var group = actionsBindGraph(card).nodes.find(function (node) { return node.id === card.graphSelection; });
      if (!group || Number(graphAction[4]) * 12 >= group.jobs.length) return;
      card.graphMemberPage = Number(graphAction[4]);
      delete card.graphOpenJob;
    } else {
      card.graphPage = Math.min(100, Number(graphAction[3]));
    }
    return actionsDraw(card);
  }
  if (jobAction) {
    if (!card.snapshot) return;
    if (jobAction[2]) {
      if (jobAction[2] !== 'all' && jobAction[2] !== 'more' &&
          !card.snapshot.jobs.some(function (job) { return String(job.id) === jobAction[2]; })) return;
      card.jobSelection = card.jobSelection === 'all' && jobAction[2] === 'all' ? null : jobAction[2];
      card.jobPage = 0;
    } else {
      if (!card.jobSelection || !card.more) return;
      card.jobPage = Number(jobAction[3]);
    }
    delete card.detailOpenJob;
    card.more = true;
    card.settingsOpen = false;
    return actionsDraw(card);
  }
  if (action === 'actions:ack') {
    card.notified = (card.notified || []).concat((card.pending || []).map(function (event) { return event.id; }));
    card.pending = [];
  } else if (action === 'actions:more') {
    card.more = !card.more;
    if (card.more) card.settingsOpen = false;
    delete card.detailOpenJob;
    delete card.jobSelection;
    delete card.jobPage;
    return actionsDraw(card);
  } else if (action === 'actions:stop') {
    if (!card.followUnknown && !card.following) return;
    card.followUnknown = true;
    await actionsCardFile(card.id, card);
    try {
      await actionsFollow(card, false);
      card.followUnknown = false;
    } catch (error) {
      card.note = String(error.message || t('actionsScheduleUnavailable')).slice(0, 200);
      return actionsDraw(card);
    }
  }
  var actionSettings = action === 'actions:follow' ? await readActionsSettings() : null;
  var actionEff = actionSettings ? effectiveActionsSettings(card.repo, actionSettings) : null;
  if (action === 'actions:follow' && actionSettings && !actionSettings.unreadable && !card.followRule) {
    card.followRule = actionEff.notifyRule || 'exceptions';
  }
  var fresh = await actionsRefresh(card, undefined, action === 'actions:refresh', action === 'actions:follow');
  if (action === 'actions:follow') await actionsStart(card, fresh, actionEff);
  await actionsFinishFollow(card, undefined, fresh);
  await actionsDraw(card, undefined, actionSettings);
}

async function prGateFinishTool(args) {
  var a = args && typeof args === 'object' ? args : {};
  var repo = typeof a.repo === 'string' ? a.repo.trim() : '';
  var pr = Number(a.pr);
  var action = typeof a.action === 'string' ? a.action.trim() : '';
  if (!PR_REPO_RE.test(repo)) return fail('repo must be in owner/repo format');
  if (!Number.isSafeInteger(pr) || pr <= 0) return fail('pr must be a positive integer');
  if (action !== 'last_result' && action !== 'ack' && action !== 'resume' && action !== 'wait') {
    return fail('action must be one of last_result, ack, resume, or wait');
  }
  if (!cindy.node || typeof cindy.node.request !== 'function') {
    return fail('Plugin worker unavailable for pr_gate_finish; fall back to pr-heartbeat-gate.mjs CLI');
  }
  var params = { repo: repo, pr: pr, action: action };
  if (action === 'resume') {
    if (typeof a.reason !== 'string' || !a.reason.trim()) return fail('resume requires a non-empty reason');
    params.reason = a.reason.trim();
  } else if (action === 'wait') {
    if (!a.plan || typeof a.plan !== 'object' || Array.isArray(a.plan)) return fail('wait requires a plan object');
    params.plan = a.plan;
  }
  var res = await cindy.node.request({ method: 'prGateAction', params: params });
  if (!res || res.ok !== true) {
    return fail((res && res.error) ? String(res.error) : 'pr_gate_finish failed');
  }
  return { ok: true, result: res.receipt || { ok: true, output: res.output || '' } };
}

/* ── 派单 ──────────────────────────────────────────────────────────── */

cindy.onHostMessage(async function (msg) {
  if (msg && msg.type === 'event' && msg.name === 'will-schedule-run') return checkScheduledPr(msg);
  if (msg && msg.type === 'host-context-changed') {
    hostLocale = normalizeLocale(msg.context && msg.context.locale);
    return;
  }
  if (msg && msg.type === 'event' && msg.name === 'card-action') {
    try {
      var actionId = String(msg.actionId || '');
      if (actionId.startsWith('actions:')) {
        await ensureLocale();
        await enqueueActions(function () { return runCardClick(msg, function () { return actionsCardAction(msg); }); });
      } else {
        var prActionKind = actionId.indexOf('prset:') === 0 ? 'settings-write' : 'card';
        await enqueuePr(function () { return runCardClick(msg, function () { return prCardAction(msg); }); }, prActionKind, { userClick: true });
      }
    } catch (e) {
      // runCardClick 已发送结束回执;旧版宿主由超时兜底收口。
    }
    return;
  }
  if (!msg || msg.type !== 'tool-call') return;
  try {
    if (msg.tool !== 'pr_follow_settings' && msg.tool !== 'set_pr_follow_settings' && msg.tool !== 'pr_card' && msg.tool !== 'pr_gate_finish') await ensureLocale();
    var r;
    if (msg.tool === 'list_tools') {
      r = listTools(msg.args || {});
    } else if (msg.tool === 'call_tool') {
      r = await callTool(msg.args || {}, msg.callId);
    } else if (msg.tool === 'set_pr_follow_settings') {
      r = await setPrFollowSettings(msg.args || {});
    } else if (msg.tool === 'read_settings') {
      r = await readAgentSetting(msg.args || {});
    } else if (msg.tool === 'update_settings') {
      r = await updateAgentSetting(msg.args || {});
    } else if (msg.tool === 'pr_follow_settings') {
      var settings = await enqueuePr(readPrSettings, 'settings-read');
      r = settings.unreadable
        ? fail(t('prSettingsReadFailed'))
        : { ok: true, result: { settings: prSettingsForAgent(settings, settings.autoFollow) } };
    } else if (msg.tool === 'pr_gate_finish') {
      r = await prGateFinishTool(msg.args || {});
    } else if (msg.tool === 'actions_card') {
      r = await enqueueActions(function () { return actionsCardTool(msg.args || {}, msg.callId); });
    } else if (msg.tool === 'pr_card') {
      r = await enqueuePr(function () { return prCardTool(msg.args || {}, msg.callId); }, 'card', { cardArgs: msg.args });
    } else {
      r = fail(t('unknownTool', { tool: msg.tool }));
    }
    if (r.ok) {
      if (msg.tool === 'pr_card' || msg.tool === 'pr_follow_settings') r.result.follow_workflow = prFollowWorkflow();
      cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result: r.result });
    } else {
      cindy.send({ type: 'tool-result', callId: msg.callId, ok: false, message: r.message });
    }
  } catch (err) {
    cindy.send({
      type: 'tool-result',
      callId: msg.callId,
      ok: false,
      message: t('toolFailed', { detail: err && err.message ? err.message : String(err) }),
    });
  }
});

// On wake, warm prCardFileCache in parallel batches and restart active follow/refresh clocks.
void enqueuePr(async function () {
  var scan = await syncPrCardDir({ strict: false });
  if (!scan.ok || scan.missing) return;
  for (var i = 0; i < scan.items.length; i++) {
    var item = scan.items[i];
    var record = item.record;
    if (record && record.id === item.id && prPendingTimed(record) && prClaimRearm(record)) {
      if (prResumeWaiting(record) && prClaimExpired(record)) {
        try {
          await ensureLocale();
          await settlePrClaim(record);
        } catch (_) {}
      } else {
        armPrClaimTimer(record.id, prClaimDelay(record));
      }
    }
    if (record && record.id === item.id) syncPrRefreshTimer(record);
  }
}, 'card', { background: true }).catch(function () {});


// Restore only Actions lifecycle observers. No GitHub request or new schedule is
// needed to resume reading the decision for an explicitly subscribed card.
void enqueueActions(async function () {
  var listing = await cindy.send({type:'fs-request',root:'data',op:'list',path:'actions-cards'});
  if (!listing || !listing.ok || !Array.isArray(listing.entries)) return;
  for (var entry of listing.entries) {
    var match = /^actions-cards\/([\w-]+)\.json$/.exec(entry.path);
    if (!match) continue;
    var id = match[1].replace(/_([uc])/g, function (_, c) { return c === 'u' ? '_' : ':'; });
    if (!ACTIONS_CARD_ID.test(id) || actionsCardPath(id) !== entry.path) continue;
    var saved = await actionsCardFile(id);
    if (saved && saved.id === id && saved.followRule && saved.following) {
      actionsWatchDecision(saved);
      actionsWatchReceipts(saved);
    }
  }
}).catch(function () {});

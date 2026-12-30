/**
 * Web Search · 电子脑 —— Cindy 内置网页搜索意识(cindy + network 槽)。
 *
 * 各 Provider 路径严格分账:
 * - cindy:Cindy Desktop 主机代办 -> LiteLLM /v1/messages -> 模型原生 Web Search，
 *   使用 Cindy AI 额度；
 * - brave:network 槽 -> Brave，使用用户自己的 Brave Key；
 * - tavily:network 槽 -> Tavily，使用用户自己的 Tavily Key；
 * - deepseek:network 槽 -> DeepSeek Search API，使用用户自己的 DeepSeek Key。
 *
 * 未指定 Provider 时只读取普通偏好:
 * - cindyAiEnabled 缺省 true -> cindy；
 * - 显式关闭后 -> byoDefaultProvider(缺省 brave)。
 * 任一路失败都原样返回，不跨 Provider fallback，避免静默消耗另一套凭证。
 */

/* global cindy */

var BRAVE_URL = 'https://api.search.brave.com/res/v1/web/search';
var TAVILY_URL = 'https://api.tavily.com/search';
var DEEPSEEK_URL = 'https://api.deepseek.com/v1/tools/search';
var TAVILY_EXTRACT_URL = 'https://api.tavily.com/extract';
var DEEPSEEK_FETCH_URL = 'https://api.deepseek.com/v1/tools/fetch';
var FETCH_PAGE_MAX_URL_CHARS = 2048;
var FETCH_PAGE_MAX_CONTENT_CHARS = 50000;
var FETCH_PAGE_MAX_RESPONSE_CHARS = 1000000;
var FETCH_PAGE_HOST_TIMEOUT_MS = 55000;

/*
 * 运行时文案只跟随宿主语言(cindy.request app-context / host-context-changed),
 * 不读浏览器或操作系统语言;宿主语言不在表内或取不到时回退英文。
 * errorCode 是稳定协议,不翻译;只翻译 message / note。
 */
var MESSAGES = {
  'zh-CN': {
    cindyUnavailable: 'Cindy AI 搜索服务暂时不可用，请稍后再试',
    httpError: '{provider} 返回 HTTP {status}:{body}',
    deepSeek_NOT_CONFIGURED: '请在「插件」→「Web Search」详情页配置 DeepSeek API Key。',
    deepSeek_AUTH_REJECTED: 'DeepSeek API Key 无效，请在「插件」→「Web Search」详情页更新 Key。',
    deepSeek_PERMISSION_DENIED: 'DeepSeek 搜索请求未获授权，请检查 Cindy 授权及 DeepSeek 账号的接口权限。',
    deepSeek_QUOTA_EXHAUSTED: 'DeepSeek 账户余额不足，请充值后再搜索。',
    deepSeek_RATE_LIMITED: 'DeepSeek 搜索请求过于频繁，请稍后重试（每账户最多 5 次/秒）。',
    deepSeek_INVALID_INPUT: 'DeepSeek 搜索参数无效，请使用 1–128 个 Unicode 字符的查询后重试。',
    deepSeek_UPSTREAM_UNAVAILABLE: 'DeepSeek 搜索服务暂时不可用，请检查网络连接后稍后重试。',
    deepSeek_UPSTREAM_REJECTED: 'DeepSeek 未接受搜索请求，请检查账号权限或更新 Web Search 插件后再试。',
    deepSeek_RESPONSE_INVALID: 'DeepSeek 返回的搜索结果格式无效或过大，请缩小结果条数后重试。',
    deepSeekFallback: 'DeepSeek 搜索请求未完成，请检查网络连接、Cindy 授权，并确认「插件」→「Web Search」详情页已配置有效的 DeepSeek API Key。',
    queryEmpty: 'query 不能为空',
    queryTooLong: 'query 过长(上限 2000 字符)',
    providerUnsupported: 'provider 只支持 cindy / brave / tavily / deepseek',
    prefsUnavailable: '搜索偏好读取失败，请稍后重试或显式选择搜索源',
    unknownTool: '未知工具:{tool}',
    pageUrlInvalid: 'url 必须是最多 2048 字符且不含凭证的公开 HTTP(S) 绝对地址',
    pageConfirmRequired: '发送前必须请用户明确确认：该 URL 是公开页面，完整路径和查询参数不含会话、重置、签名或 webhook 凭证，并允许将完整 URL 发送给 Tavily；确认后传 confirm_public_url:true 且 provider:"tavily" 一起重试，确认后不要省略 provider',
    pageConfirmRequiredDeepSeek: '发送前必须请用户明确确认：该 URL 是公开页面，完整路径和查询参数不含会话、重置、签名或 webhook 凭证，并允许将完整 URL 发送给 DeepSeek；确认后传 confirm_public_url:true 且 provider:"deepseek" 一起重试，确认后不要省略 provider',
    pageProviderUnsupported: 'provider 只支持 tavily / deepseek',
    pageDepthOnlyTavily: 'extract_depth 只适用于 Tavily，DeepSeek 正文读取只有一种深度',
    pageDeepSeekKeyMissing: 'DeepSeek API Key 未配置或未就绪，请在主界面侧边栏「插件」→「Web Search」详情页填写 Key',
    pageDeepSeekAuthRejected: 'DeepSeek API Key 无效，请在主界面侧边栏「插件」→「Web Search」详情页更新 Key',
    pageDeepSeekPolicyDenied: 'DeepSeek 安全策略拒绝了这次网页读取，请换一个公开页面后再试',
    pageDeepSeekUnreadable: 'DeepSeek 无法读取这个网页（不可用、被站点拦截、内容类型不支持或没有可提取正文），请确认页面可公开访问后重试',
    pageDeepSeekRateLimited: 'DeepSeek 网页读取请求过于频繁，请稍后重试',
    pageDeepSeekQuotaExhausted: 'DeepSeek 账户余额不足，请充值后再读取网页',
    pageDeepSeekUnavailable: 'DeepSeek 网页读取服务暂时不可用，请稍后再试',
    pageDeepSeekRejected: 'DeepSeek 未接受这次网页读取请求，请检查账号权限后重试',
    pageDeepSeekTooLarge: 'DeepSeek 返回的数据过大，无法安全解析，请换一个更具体的网页',
    pageDeepSeekMalformed: 'DeepSeek 返回的网页数据无法解析，请稍后再试',
    pageDeepSeekTransportFailed: '无法连接 DeepSeek 网页读取服务，请检查网络后再试',
    pageDepthUnsupported: 'extract_depth 只支持 basic / advanced',
    pageTavilyKeyRejected: 'Tavily API Key 无效或未配置，请在主界面侧边栏「插件」→「Web Search」详情页检查 Key',
    pageTavilyPermissionDenied: 'Tavily 拒绝了正文读取请求，请检查 API Key 权限或账户状态',
    pageTavilyRateLimited: 'Tavily 请求过于频繁，请等待限流恢复后再试',
    pageTavilyQuotaExhausted: 'Tavily 额度不足或账户不可用，请在 Tavily 控制台检查额度与账户状态',
    pageTavilyUnavailable: 'Tavily 正文读取服务暂时不可用，请稍后再试',
    pageTavilyRejected: 'Tavily 无法处理这个网页，请确认 URL 可公开访问后再试',
    pageReadTimedOut: '网页正文读取超时，请稍后重试或改用 basic 模式',
    pageTavilyKeyMissing: 'Tavily API Key 未配置，请在主界面侧边栏「插件」→「Web Search」详情页填写 Key',
    pageReadTransportFailed: '无法连接 Tavily 正文读取服务，请检查网络后再试',
    pageResponseTooLarge: 'Tavily 返回的数据过大，无法安全解析，请换一个更具体的网页',
    pageResponseUnparsable: 'Tavily 返回了无法解析的数据，请稍后再试',
    pageResponseMalformed: 'Tavily 返回的数据格式异常，请稍后再试',
    pageUnreadable: 'Tavily 无法读取这个网页，请确认页面可公开访问后再试',
    pageNoContent: '这个网页没有可读取的正文内容',
    pageFetchFailed: '网页正文读取失败，请稍后重试',
    pageReaderKeyMissing: '尚未配置网页正文读取所需的 API Key，请在主界面侧边栏「插件」→「Web Search」详情页填写 Tavily 或 DeepSeek API Key',
    quotaExhaustedNote: '本次未返回结果，请勿自动重试或切换搜索源。请将 message 转告用户，待用户充值或在「插件」→「Web Search」详情页配置其他搜索渠道后再试。',
    notConfiguredNote: '当前搜索或正文读取渠道尚未配置就绪，请勿自动重试或切换搜索源。请将 message 转告用户，完成登录或配置对应 Key 后再试。',
    resultNote: '经 {provider} 搜索到 {count} 条结果',
    searchFailed: '搜索失败:{detail}',
  },
  en: {
    cindyUnavailable: 'Cindy AI search is temporarily unavailable. Please try again later.',
    httpError: '{provider} returned HTTP {status}: {body}',
    deepSeek_NOT_CONFIGURED: 'Configure a DeepSeek API Key in "Plugins" > "Web Search" details.',
    deepSeek_AUTH_REJECTED: 'The DeepSeek API Key is invalid. Update the key in "Plugins" > "Web Search" details.',
    deepSeek_PERMISSION_DENIED: 'The DeepSeek search request was not authorized. Check the Cindy authorization and the API permissions of your DeepSeek account.',
    deepSeek_QUOTA_EXHAUSTED: 'Your DeepSeek account balance is insufficient. Top up before searching again.',
    deepSeek_RATE_LIMITED: 'Too many DeepSeek search requests. Please try again later (at most 5 requests per second per account).',
    deepSeek_INVALID_INPUT: 'Invalid DeepSeek search parameters. Retry with a query of 1 to 128 Unicode characters.',
    deepSeek_UPSTREAM_UNAVAILABLE: 'DeepSeek search is temporarily unavailable. Check your network connection and try again later.',
    deepSeek_UPSTREAM_REJECTED: 'DeepSeek did not accept the search request. Check your account permissions or update the Web Search plugin, then try again.',
    deepSeek_RESPONSE_INVALID: 'DeepSeek returned search results with an invalid format or that are too large. Lower the number of results and try again.',
    deepSeekFallback: 'The DeepSeek search request did not complete. Check your network connection and the Cindy authorization, and make sure a valid DeepSeek API Key is configured in "Plugins" > "Web Search" details.',
    queryEmpty: 'query must not be empty',
    queryTooLong: 'query is too long (max 2000 characters)',
    providerUnsupported: 'provider only supports cindy / brave / tavily / deepseek',
    prefsUnavailable: 'Failed to read search preferences. Try again later or choose a provider explicitly.',
    unknownTool: 'Unknown tool: {tool}',
    pageUrlInvalid: 'url must be a public HTTP(S) absolute address of at most 2048 characters and must not contain credentials',
    pageConfirmRequired: 'Ask the user for explicit confirmation before sending: the URL is a public page, its full path and query contain no session, reset, signature or webhook credential, and the full URL may be sent to Tavily; then retry with confirm_public_url:true and provider:"tavily", keeping provider explicit after confirmation',
    pageConfirmRequiredDeepSeek: 'Ask the user for explicit confirmation before sending: the URL is a public page, its full path and query contain no session, reset, signature or webhook credential, and the full URL may be sent to DeepSeek; then retry with confirm_public_url:true and provider:"deepseek", keeping provider explicit after confirmation',
    pageProviderUnsupported: 'provider only supports tavily / deepseek',
    pageDepthOnlyTavily: 'extract_depth only applies to Tavily; DeepSeek page reading has a single depth',
    pageDeepSeekKeyMissing: 'No DeepSeek API Key is configured or ready. Paste one in "Plugins" > "Web Search" details.',
    pageDeepSeekAuthRejected: 'The DeepSeek API Key is invalid. Update the key in "Plugins" > "Web Search" details.',
    pageDeepSeekPolicyDenied: 'DeepSeek security policy rejected this page reading request. Try another public page.',
    pageDeepSeekUnreadable: 'DeepSeek could not read this page (unavailable, blocked by site policy, unsupported content type, or no extractable body). Confirm the page is publicly reachable and try again.',
    pageDeepSeekRateLimited: 'Too many DeepSeek page reading requests. Please try again later.',
    pageDeepSeekQuotaExhausted: 'Your DeepSeek account balance is insufficient. Top up before reading pages again.',
    pageDeepSeekUnavailable: 'DeepSeek page reading is temporarily unavailable. Please try again later.',
    pageDeepSeekRejected: 'DeepSeek did not accept this page reading request. Check your account permissions and try again.',
    pageDeepSeekTooLarge: 'DeepSeek returned too much data to parse safely. Try a more specific page.',
    pageDeepSeekMalformed: 'DeepSeek returned page data that could not be parsed. Please try again later.',
    pageDeepSeekTransportFailed: 'Could not reach the DeepSeek page reading service. Check your network and try again.',
    pageDepthUnsupported: 'extract_depth only supports basic / advanced',
    pageTavilyKeyRejected: 'The Tavily API Key is invalid or missing. Check the key in "Plugins" > "Web Search" details.',
    pageTavilyPermissionDenied: 'Tavily rejected the page reading request. Check the API Key permissions and account status.',
    pageTavilyRateLimited: 'Tavily requests are too frequent. Wait for the rate limit to reset and try again.',
    pageTavilyQuotaExhausted: 'The Tavily quota is exhausted or the account is unusable. Check your quota and account status in the Tavily console.',
    pageTavilyUnavailable: 'Tavily page reading is temporarily unavailable. Please try again later.',
    pageTavilyRejected: 'Tavily could not handle this page. Confirm the URL is publicly reachable and try again.',
    pageReadTimedOut: 'Reading the page timed out. Retry later or use basic mode.',
    pageTavilyKeyMissing: 'No Tavily API Key is configured. Paste one in "Plugins" > "Web Search" details.',
    pageReadTransportFailed: 'Could not reach the Tavily page reading service. Check your network and try again.',
    pageResponseTooLarge: 'Tavily returned too much data to parse safely. Try a more specific page.',
    pageResponseUnparsable: 'Tavily returned data that could not be parsed. Please try again later.',
    pageResponseMalformed: 'Tavily returned data in an unexpected format. Please try again later.',
    pageUnreadable: 'Tavily could not read this page. Confirm the page is publicly reachable and try again.',
    pageNoContent: 'This page has no readable body content',
    pageFetchFailed: 'Failed to read the page content. Please try again later.',
    pageReaderKeyMissing: 'No API Key is configured for page reading. Paste a Tavily or DeepSeek API Key in "Plugins" > "Web Search" details.',
    quotaExhaustedNote: 'No results were returned. Do not retry automatically or switch providers. Relay message to the user so they can top up or configure another search provider in "Plugins" > "Web Search" details.',
    notConfiguredNote: 'The selected search or page reader provider is not configured yet. Do not retry automatically or switch providers. Relay message to the user so they can sign in or configure the required key first.',
    resultNote: 'Found {count} results via {provider}',
    searchFailed: 'Search failed: {detail}',
  },
  ja: {
    cindyUnavailable: 'Cindy AI 検索は一時的に利用できません。しばらくしてから再試行してください。',
    httpError: '{provider} が HTTP {status} を返しました: {body}',
    deepSeek_NOT_CONFIGURED: '「プラグイン」→「Web Search」の詳細画面で DeepSeek API キーを設定してください。',
    deepSeek_AUTH_REJECTED: 'DeepSeek API キーが無効です。「プラグイン」→「Web Search」の詳細画面でキーを更新してください。',
    deepSeek_PERMISSION_DENIED: 'DeepSeek 検索リクエストが承認されていません。Cindy の認可と DeepSeek アカウントの API 権限を確認してください。',
    deepSeek_QUOTA_EXHAUSTED: 'DeepSeek アカウントの残高が不足しています。チャージしてから再度検索してください。',
    deepSeek_RATE_LIMITED: 'DeepSeek 検索リクエストが多すぎます。しばらくしてから再試行してください（1 アカウントあたり毎秒最大 5 回）。',
    deepSeek_INVALID_INPUT: 'DeepSeek 検索パラメータが無効です。1～128 文字（Unicode 文字単位）のクエリで再試行してください。',
    deepSeek_UPSTREAM_UNAVAILABLE: 'DeepSeek 検索サービスは一時的に利用できません。ネットワーク接続を確認し、しばらくしてから再試行してください。',
    deepSeek_UPSTREAM_REJECTED: 'DeepSeek が検索リクエストを受け付けませんでした。アカウントの権限を確認するか、Web Search プラグインを更新してから再試行してください。',
    deepSeek_RESPONSE_INVALID: 'DeepSeek から返された検索結果の形式が無効か、サイズが大きすぎます。結果の件数を減らして再試行してください。',
    deepSeekFallback: 'DeepSeek 検索リクエストが完了しませんでした。ネットワーク接続と Cindy の認可を確認し、「プラグイン」→「Web Search」の詳細画面に有効な DeepSeek API キーが設定されていることを確認してください。',
    queryEmpty: 'query は空にできません',
    queryTooLong: 'query が長すぎます（上限 2000 文字）',
    providerUnsupported: 'provider は cindy / brave / tavily / deepseek のみ対応しています',
    prefsUnavailable: '検索設定を読み込めませんでした。しばらくしてから再試行するか、検索元を明示的に指定してください。',
    unknownTool: '不明なツール: {tool}',
    pageUrlInvalid: 'url は 2048 文字以内の公開 HTTP(S) 絶対アドレスで、認証情報を含まない形式で指定してください',
    pageConfirmRequired: '送信前にユーザーへ明示的な確認を求めてください:その URL は公開ページであり、パスとクエリにセッション、リセット、署名、webhook の認証情報を含まず、完全な URL を Tavily へ送信してよいことの確認です。確認後は confirm_public_url:true と provider:"tavily" を一緒に指定して再試行し、provider を省略しないでください',
    pageConfirmRequiredDeepSeek: '送信前にユーザーへ明示的な確認を求めてください:その URL は公開ページであり、パスとクエリにセッション、リセット、署名、webhook の認証情報を含まず、完全な URL を DeepSeek へ送信してよいことの確認です。確認後は confirm_public_url:true と provider:"deepseek" を一緒に指定して再試行し、provider を省略しないでください',
    pageProviderUnsupported: 'provider は tavily / deepseek のみ対応しています',
    pageDepthOnlyTavily: 'extract_depth は Tavily 専用です。DeepSeek の本文読み取りには深さの指定はありません',
    pageDeepSeekKeyMissing: 'DeepSeek API キーが未設定か準備できていません。メイン画面サイドバーの「プラグイン」→「Web Search」詳細画面でキーを入力してください',
    pageDeepSeekAuthRejected: 'DeepSeek API キーが無効です。メイン画面サイドバーの「プラグイン」→「Web Search」詳細画面でキーを更新してください',
    pageDeepSeekPolicyDenied: 'DeepSeek の安全ポリシーがこの本文読み取りを拒否しました。別の公開ページで再試行してください',
    pageDeepSeekUnreadable: 'DeepSeek はこのページを読み取れませんでした（利用不可、サイトによるブロック、未対応のコンテンツ種別、抽出できる本文なし）。公開アクセス可能か確認して再試行してください',
    pageDeepSeekRateLimited: 'DeepSeek への本文読み取りリクエストが多すぎます。しばらくしてから再試行してください',
    pageDeepSeekQuotaExhausted: 'DeepSeek アカウントの残高が不足しています。チャージしてから再度お試しください',
    pageDeepSeekUnavailable: 'DeepSeek の本文読み取りサービスは一時的に利用できません。しばらくしてから再試行してください',
    pageDeepSeekRejected: 'DeepSeek が本文読み取りリクエストを受け付けませんでした。アカウントの権限を確認して再試行してください',
    pageDeepSeekTooLarge: 'DeepSeek の応答が大きすぎて安全に解析できません。より具体的なページを指定してください',
    pageDeepSeekMalformed: 'DeepSeek が解析できないページデータを返しました。しばらくしてから再試行してください',
    pageDeepSeekTransportFailed: 'DeepSeek の本文読み取りサービスに接続できません。ネットワークを確認して再試行してください',
    pageDepthUnsupported: 'extract_depth は basic / advanced のみ対応しています',
    pageTavilyKeyRejected: 'Tavily API キーが無効または未設定です。メイン画面サイドバーの「プラグイン」→「Web Search」詳細画面でキーを確認してください',
    pageTavilyPermissionDenied: 'Tavily が本文の読み取りリクエストを拒否しました。API キーの権限とアカウント状態を確認してください',
    pageTavilyRateLimited: 'Tavily へのリクエストが多すぎます。制限が解除されるまで待ってから再試行してください',
    pageTavilyQuotaExhausted: 'Tavily の残高が不足しているか、アカウントが利用できません。Tavily コンソールで残高とアカウント状態を確認してください',
    pageTavilyUnavailable: 'Tavily の本文読み取りサービスは一時的に利用できません。しばらくしてから再試行してください',
    pageTavilyRejected: 'Tavily はこのページを処理できませんでした。URL が公開アクセス可能か確認して再試行してください',
    pageReadTimedOut: 'ページ本文の読み取りがタイムアウトしました。しばらくしてから再試行するか、basic モードを使用してください',
    pageTavilyKeyMissing: 'Tavily API キーが未設定です。メイン画面サイドバーの「プラグイン」→「Web Search」詳細画面でキーを入力してください',
    pageReadTransportFailed: 'Tavily の本文読み取りサービスに接続できません。ネットワークを確認して再試行してください',
    pageResponseTooLarge: 'Tavily の応答が大きすぎて安全に解析できません。より具体的なページを指定してください',
    pageResponseUnparsable: 'Tavily が解析できないデータを返しました。しばらくしてから再試行してください',
    pageResponseMalformed: 'Tavily の応答データの形式が異常です。しばらくしてから再試行してください',
    pageUnreadable: 'Tavily はこのページを読み取れませんでした。ページが公開アクセス可能か確認して再試行してください',
    pageNoContent: 'このページには読み取れる本文がありません',
    pageFetchFailed: 'ページ本文の読み取りに失敗しました。しばらくしてから再試行してください',
    pageReaderKeyMissing: 'ページ本文読み取り用の API キーが未設定です。メイン画面サイドバーの「プラグイン」→「Web Search」詳細画面で Tavily または DeepSeek API キーを入力してください',
    quotaExhaustedNote: '結果は返されていません。自動再試行や検索元の切り替えは行わず、message をユーザーに伝えてください。チャージ後、または「プラグイン」→「Web Search」の詳細画面で別の検索元を設定した後に再試行してください。',
    notConfiguredNote: '選択された検索または本文読み取りチャネルは未設定です。自動再試行や検索元の切り替えは行わず、message をユーザーに伝え、ログインまたは必要なキーを設定した後に再試行してください。',
    resultNote: '{provider} で {count} 件の結果が見つかりました',
    searchFailed: '検索に失敗しました: {detail}',
  },
  ko: {
    cindyUnavailable: 'Cindy AI 검색을 일시적으로 사용할 수 없습니다. 잠시 후 다시 시도하세요.',
    httpError: '{provider}이(가) HTTP {status} 응답을 반환했습니다: {body}',
    deepSeek_NOT_CONFIGURED: '"플러그인" → "Web Search" 상세 화면에서 DeepSeek API 키를 설정하세요.',
    deepSeek_AUTH_REJECTED: 'DeepSeek API 키가 유효하지 않습니다. "플러그인" → "Web Search" 상세 화면에서 키를 업데이트하세요.',
    deepSeek_PERMISSION_DENIED: 'DeepSeek 검색 요청이 승인되지 않았습니다. Cindy 권한과 DeepSeek 계정의 API 권한을 확인하세요.',
    deepSeek_QUOTA_EXHAUSTED: 'DeepSeek 계정 잔액이 부족합니다. 충전한 후 다시 검색하세요.',
    deepSeek_RATE_LIMITED: 'DeepSeek 검색 요청이 너무 많습니다. 잠시 후 다시 시도하세요(계정당 초당 최대 5회).',
    deepSeek_INVALID_INPUT: 'DeepSeek 검색 매개변수가 잘못되었습니다. Unicode 문자 기준 1~128자의 검색어로 다시 시도하세요.',
    deepSeek_UPSTREAM_UNAVAILABLE: 'DeepSeek 검색 서비스를 일시적으로 사용할 수 없습니다. 네트워크 연결을 확인한 후 잠시 후 다시 시도하세요.',
    deepSeek_UPSTREAM_REJECTED: 'DeepSeek이 검색 요청을 받아들이지 않았습니다. 계정 권한을 확인하거나 Web Search 플러그인을 업데이트한 후 다시 시도하세요.',
    deepSeek_RESPONSE_INVALID: 'DeepSeek이 반환한 검색 결과의 형식이 잘못되었거나 너무 큽니다. 결과 수를 줄여서 다시 시도하세요.',
    deepSeekFallback: 'DeepSeek 검색 요청이 완료되지 않았습니다. 네트워크 연결과 Cindy 권한을 확인하고 "플러그인" → "Web Search" 상세 화면에 유효한 DeepSeek API 키가 설정되어 있는지 확인하세요.',
    queryEmpty: 'query는 비워 둘 수 없습니다',
    queryTooLong: 'query가 너무 깁니다(최대 2000자)',
    providerUnsupported: 'provider는 cindy / brave / tavily / deepseek만 지원합니다',
    prefsUnavailable: '검색 설정을 읽지 못했습니다. 잠시 후 다시 시도하거나 검색 공급자를 직접 지정하세요.',
    unknownTool: '알 수 없는 도구: {tool}',
    pageUrlInvalid: 'url은 2048자 이하의 공개 HTTP(S) 절대 주소여야 하며 자격 증명을 포함할 수 없습니다',
    pageConfirmRequired: '전송 전에 사용자에게 명시적으로 확인을 받으세요: 해당 URL은 공개 페이지이고, 전체 경로와 쿼리에 세션, 재설정, 서명, webhook 자격 증명이 없으며 전체 URL을 Tavily로 보내도 된다는 확인입니다. 확인 후에는 confirm_public_url:true와 provider:"tavily"를 함께 지정해 다시 시도하고 provider를 생략하지 마세요',
    pageConfirmRequiredDeepSeek: '전송 전에 사용자에게 명시적으로 확인을 받으세요: 해당 URL은 공개 페이지이고, 전체 경로와 쿼리에 세션, 재설정, 서명, webhook 자격 증명이 없으며 전체 URL을 DeepSeek로 보내도 된다는 확인입니다. 확인 후에는 confirm_public_url:true와 provider:"deepseek"를 함께 지정해 다시 시도하고 provider를 생략하지 마세요',
    pageProviderUnsupported: 'provider는 tavily / deepseek만 지원합니다',
    pageDepthOnlyTavily: 'extract_depth는 Tavily 전용입니다. DeepSeek 본문 읽기에는 깊이 지정이 없습니다',
    pageDeepSeekKeyMissing: 'DeepSeek API 키가 설정되지 않았거나 준비되지 않았습니다. 기본 화면 사이드바의 "플러그인" → "Web Search" 상세 화면에 키를 입력하세요',
    pageDeepSeekAuthRejected: 'DeepSeek API 키가 유효하지 않습니다. 기본 화면 사이드바의 "플러그인" → "Web Search" 상세 화면에서 키를 업데이트하세요',
    pageDeepSeekPolicyDenied: 'DeepSeek 보안 정책이 이 본문 읽기 요청을 거부했습니다. 다른 공개 페이지로 다시 시도하세요',
    pageDeepSeekUnreadable: 'DeepSeek이 이 페이지를 읽지 못했습니다(사용 불가, 사이트 차단, 지원되지 않는 콘텐츠 유형 또는 추출할 본문 없음). 공개 접근이 가능한지 확인하고 다시 시도하세요',
    pageDeepSeekRateLimited: 'DeepSeek 본문 읽기 요청이 너무 많습니다. 잠시 후 다시 시도하세요',
    pageDeepSeekQuotaExhausted: 'DeepSeek 계정 잔액이 부족합니다. 충전한 후 다시 시도하세요',
    pageDeepSeekUnavailable: 'DeepSeek 본문 읽기 서비스를 일시적으로 사용할 수 없습니다. 잠시 후 다시 시도하세요',
    pageDeepSeekRejected: 'DeepSeek이 이 본문 읽기 요청을 받아들이지 않았습니다. 계정 권한을 확인하고 다시 시도하세요',
    pageDeepSeekTooLarge: 'DeepSeek 응답이 너무 커서 안전하게 파싱할 수 없습니다. 더 구체적인 페이지를 지정하세요',
    pageDeepSeekMalformed: 'DeepSeek이 파싱할 수 없는 페이지 데이터를 반환했습니다. 잠시 후 다시 시도하세요',
    pageDeepSeekTransportFailed: 'DeepSeek 본문 읽기 서비스에 연결할 수 없습니다. 네트워크를 확인하고 다시 시도하세요',
    pageDepthUnsupported: 'extract_depth는 basic / advanced만 지원합니다',
    pageTavilyKeyRejected: 'Tavily API 키가 유효하지 않거나 설정되지 않았습니다. 기본 화면 사이드바의 "플러그인" → "Web Search" 상세 화면에서 키를 확인하세요',
    pageTavilyPermissionDenied: 'Tavily가 페이지 읽기 요청을 거부했습니다. API 키 권한과 계정 상태를 확인하세요',
    pageTavilyRateLimited: 'Tavily 요청이 너무 많습니다. 요청 제한이 해제될 때까지 기다린 후 다시 시도하세요',
    pageTavilyQuotaExhausted: 'Tavily 크레딧이 부족하거나 계정을 사용할 수 없습니다. Tavily 콘솔에서 크레딧과 계정 상태를 확인하세요',
    pageTavilyUnavailable: 'Tavily 페이지 읽기 서비스를 일시적으로 사용할 수 없습니다. 잠시 후 다시 시도하세요',
    pageTavilyRejected: 'Tavily가 이 페이지를 처리하지 못했습니다. URL이 공개적으로 접근 가능한지 확인하고 다시 시도하세요',
    pageReadTimedOut: '페이지 본문 읽기 시간이 초과되었습니다. 잠시 후 다시 시도하거나 basic 모드를 사용하세요',
    pageTavilyKeyMissing: 'Tavily API 키가 설정되지 않았습니다. 기본 화면 사이드바의 "플러그인" → "Web Search" 상세 화면에 키를 입력하세요',
    pageReadTransportFailed: 'Tavily 페이지 읽기 서비스에 연결할 수 없습니다. 네트워크를 확인하고 다시 시도하세요',
    pageResponseTooLarge: 'Tavily가 반환한 데이터가 너무 커서 안전하게 분석할 수 없습니다. 더 구체적인 페이지를 지정하세요',
    pageResponseUnparsable: 'Tavily가 분석할 수 없는 데이터를 반환했습니다. 잠시 후 다시 시도하세요',
    pageResponseMalformed: 'Tavily 응답 데이터의 형식이 비정상입니다. 잠시 후 다시 시도하세요',
    pageUnreadable: 'Tavily가 이 페이지를 읽지 못했습니다. 페이지가 공개적으로 접근 가능한지 확인하고 다시 시도하세요',
    pageNoContent: '이 페이지에는 읽을 수 있는 본문이 없습니다',
    pageFetchFailed: '페이지 본문을 읽지 못했습니다. 잠시 후 다시 시도하세요',
    pageReaderKeyMissing: '페이지 본문 읽기에 필요한 API 키가 설정되지 않았습니다. 기본 화면 사이드바의 "플러그인" → "Web Search" 상세 화면에서 Tavily 또는 DeepSeek API 키를 입력하세요',
    quotaExhaustedNote: '결과가 반환되지 않았습니다. 자동으로 다시 시도하거나 검색 공급자를 전환하지 말고 message를 사용자에게 전달하세요. 충전하거나 "플러그인" → "Web Search" 상세 화면에서 다른 검색 공급자를 설정한 뒤 다시 시도하세요.',
    notConfiguredNote: '선택한 검색 또는 본문 읽기 채널이 아직 설정되지 않았습니다. 자동으로 다시 시도하거나 공급자를 전환하지 말고 message를 사용자에게 전달해 로그인하거나 필요한 키를 설정한 뒤 다시 시도하세요.',
    resultNote: '{provider}에서 검색 결과 {count}개를 찾았습니다',
    searchFailed: '검색 실패: {detail}',
  },
};

var hasOwn = Object.prototype.hasOwnProperty;
/* null = 尚未从宿主拿到语言;此时按英文回退,下次调用再取。 */
var hostLocale = null;
var localeRequest = null;

function resolveLocale(value) {
  return typeof value === 'string' && hasOwn.call(MESSAGES, value) ? value : 'en';
}

async function requestHostLocale() {
  if (typeof cindy.request !== 'function') return null;
  var timer = null;
  try {
    // 宿主不回应时不能卡住搜索:3 秒取不到就按英文,下次调用再试。
    var r = await Promise.race([
      cindy.request({ kind: 'app-context' }),
      new Promise(function (resolve) { timer = setTimeout(function () { resolve(null); }, 3000); }),
    ]);
    var locale = r && r.ok && r.context && r.context.locale;
    return typeof locale === 'string' ? resolveLocale(locale) : null;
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
      return hostLocale || 'en';
    });
  }
  return localeRequest;
}

function t(key, vars) {
  var table = MESSAGES[hostLocale || 'en'];
  var template = hasOwn.call(table, key) ? table[key] : MESSAGES.en[key];
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, function (match, name) {
    return hasOwn.call(vars, name) ? String(vars[name]) : match;
  });
}

function clampLimit(n) {
  var v = typeof n === 'number' && isFinite(n) ? Math.floor(n) : 5;
  return Math.min(10, Math.max(1, v));
}

function isByoProvider(value) {
  return value === 'brave' || value === 'tavily' || value === 'deepseek';
}

async function readSearchPrefs() {
  var prefs = {
    cindyAiEnabled: true,
    byoDefaultProvider: 'brave',
  };
  var response = await fetch('/kv');
  if (!response.ok) throw new Error('search preferences read failed');
  var kv = await response.json();
  if (!kv || typeof kv !== 'object' || Array.isArray(kv)) {
    throw new Error('search preferences invalid');
  }
  if (typeof kv.cindyAiEnabled === 'boolean') prefs.cindyAiEnabled = kv.cindyAiEnabled;
  if (isByoProvider(kv.byoDefaultProvider)) {
    prefs.byoDefaultProvider = kv.byoDefaultProvider;
  }
  return prefs;
}

/**
 * 将余额不足 / 未配置这类用户态前置条件转为结构化引导（ok: true），
 * 避免宿主将非故障业务拦截计入插件调用失败率，并明确告知 Agent 不要自动重试。
 */
function searchGuidanceResult(provider, errorCode, message) {
  if (errorCode === 'QUOTA_EXHAUSTED') {
    return {
      ok: true,
      guidance: true,
      result: {
        status: 'quota_exhausted',
        errorCode: 'QUOTA_EXHAUSTED',
        provider: provider,
        results: [],
        action: 'notify_user_no_retry',
        message: message,
        note: t('quotaExhaustedNote'),
      },
    };
  }
  if (errorCode === 'NOT_CONFIGURED') {
    return {
      ok: true,
      guidance: true,
      result: {
        status: 'not_configured',
        errorCode: 'NOT_CONFIGURED',
        provider: provider,
        results: [],
        action: 'configure_provider_or_sign_in',
        message: message,
        note: t('notConfiguredNote'),
      },
    };
  }
  return null;
}

function pageGuidanceResult(status, provider, action, message, errorCode, note) {
  var payload = {
    status: status,
    action: action,
    message: message,
  };
  if (provider) payload.provider = provider;
  if (errorCode) payload.errorCode = errorCode;
  if (note) payload.note = note;
  return { ok: true, guidance: true, result: payload };
}

function isMissingKeyText(message) {
  var text = typeof message === 'string' ? message : '';
  return /\u51ed\u8bc1|credential|secret|api\s*key|\u672a\u914d\u7f6e|not configured/i.test(text);
}

/**
 * Cindy AI 宿主的 NOT_CONFIGURED 既用于「用户未登录/本地未就绪」，
 * 也用于网关返回 404/模型未配置或宿主能力未接线。后一类属于服务端/宿主故障，
 * 必须保留 ok: false 以便告警感知，不能吞成引导用户登录。
 */
function isServerSideCindyNotConfigured(message) {
  var text = typeof message === 'string' ? message : '';
  return /\u641c\u7d22(?:\u670d\u52a1|\u6a21\u578b)\u5c1a\u672a\u914d\u7f6e|\u80fd\u529b\u672a\u63a5\u7ebf|search\s+(?:service|model)\s+(?:is\s+)?not\s+configured/i.test(text);
}

function byoSearchTransportGuidance(provider, error) {
  var code = error && error.errorCode;
  var msg = error && typeof error.message === 'string' ? error.message : '';
  if (!code && isMissingKeyText(msg)) code = 'NOT_CONFIGURED';
  return searchGuidanceResult(provider, code, msg);
}

/** Cindy AI:主机固定搜索模型、工具与托管凭证，插件只递查询意图。 */
async function searchCindy(query, limit, callId, callerTool) {
  try {
    var res = await cindy.send({
      type: 'cindy-request',
      kind: 'search_web',
      query: query,
      limit: limit,
      provider: 'cindy',
      callId: callId,
      callerTool: callerTool,
    });
    if (res && !res.ok) {
      if (!(res.errorCode === 'NOT_CONFIGURED' && isServerSideCindyNotConfigured(res.message))) {
        var guidance = searchGuidanceResult('cindy', res.errorCode, res.message);
        if (guidance) return guidance;
      }
    }
    return res;
  } catch (e) {
    var code = e && e.errorCode ? e.errorCode : 'INTERNAL';
    var msg = e && e.errorCode && typeof e.message === 'string'
      ? e.message
      : t('cindyUnavailable');
    if (!(code === 'NOT_CONFIGURED' && isServerSideCindyNotConfigured(msg))) {
      var caughtGuidance = searchGuidanceResult('cindy', code, msg);
      if (caughtGuidance) return caughtGuidance;
    }
    return {
      ok: false,
      errorCode: code,
      message: msg,
    };
  }
}

/** Brave:GET + query 参数，Key 由主机注入 X-Subscription-Token。 */
async function searchBrave(query, limit) {
  var url = BRAVE_URL + '?q=' + encodeURIComponent(query) + '&count=' + limit;
  var r;
  try {
    r = await cindy.fetch({ url: url, headers: { Accept: 'application/json' } });
  } catch (e) {
    var caughtGuidance = byoSearchTransportGuidance('brave', e);
    if (caughtGuidance) return caughtGuidance;
    throw e;
  }
  if (!r.ok) {
    var guidance = byoSearchTransportGuidance('brave', r);
    if (guidance) return guidance;
    return r;
  }
  if (r.status !== 200) {
    var bodyText = typeof r.body === 'string' ? r.body : '';
    var httpMessage = t('httpError', { provider: 'Brave', status: r.status, body: bodyText.slice(0, 200) });
    if (r.status === 402) return searchGuidanceResult('brave', 'QUOTA_EXHAUSTED', httpMessage);
    return { ok: false, message: httpMessage };
  }
  var data = JSON.parse(r.body);
  var items = (data.web && data.web.results) || [];
  return {
    ok: true,
    provider: 'brave',
    results: items.slice(0, limit).map(function (it) {
      return { title: it.title, url: it.url, snippet: it.description || '' };
    }),
  };
}

/** Tavily BYO:POST JSON，Key 由主机注入 Authorization:Bearer。 */
async function searchTavily(query, limit) {
  var r;
  try {
    r = await cindy.fetch({
      url: TAVILY_URL,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: query,
        max_results: limit,
        search_depth: 'basic',
        include_answer: false,
        include_raw_content: false,
        include_images: false,
      }),
    });
  } catch (e) {
    var caughtGuidance = byoSearchTransportGuidance('tavily', e);
    if (caughtGuidance) return caughtGuidance;
    throw e;
  }
  if (!r.ok) {
    var guidance = byoSearchTransportGuidance('tavily', r);
    if (guidance) return guidance;
    return r;
  }
  if (r.status !== 200) {
    var bodyText = typeof r.body === 'string' ? r.body : '';
    var httpMessage = t('httpError', { provider: 'Tavily', status: r.status, body: bodyText.slice(0, 200) });
    if (r.status === 402 || r.status === 432 || r.status === 433) {
      return searchGuidanceResult('tavily', 'QUOTA_EXHAUSTED', httpMessage);
    }
    return { ok: false, message: httpMessage };
  }
  var data = JSON.parse(r.body);
  var items = data.results || [];
  return {
    ok: true,
    provider: 'tavily',
    results: items.slice(0, limit).map(function (it) {
      return { title: it.title, url: it.url, snippet: it.content || '' };
    }),
  };
}

function deepSeekFailure(errorCode) {
  var code = typeof errorCode === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(errorCode)
    ? errorCode : 'INTERNAL';
  var key = 'deepSeek_' + code;
  var msg = hasOwn.call(MESSAGES.en, key) ? t(key) : t('deepSeekFallback');
  var guidance = searchGuidanceResult('deepseek', code, msg);
  if (guidance) return guidance;
  return {
    ok: false,
    errorCode: code,
    message: msg,
  };
}

/** Independent Search API; the Host alone injects the Bearer credential. */
async function searchDeepSeek(query, limit, callId) {
  // Count Unicode code points, not UTF-16 units (e.g. emoji count as one).
  if (Array.from(query).length > 128) return deepSeekFailure('INVALID_INPUT');
  var r;
  try {
    r = await cindy.fetch({
      url: DEEPSEEK_URL,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: query, count: limit, need_content: false }),
      callId: callId,
    });
  } catch (e) {
    var caughtCode = e && e.errorCode;
    if (!caughtCode && isMissingKeyText(e && e.message)) caughtCode = 'NOT_CONFIGURED';
    return deepSeekFailure(caughtCode);
  }
  if (!r || !r.ok) {
    var transportCode = r && r.errorCode;
    if (!transportCode && isMissingKeyText(r && r.message)) transportCode = 'NOT_CONFIGURED';
    return deepSeekFailure(transportCode);
  }
  if (r.status !== 200) {
    var codes = {
      400: 'INVALID_INPUT',
      401: 'AUTH_REJECTED',
      402: 'QUOTA_EXHAUSTED',
      403: 'PERMISSION_DENIED',
      408: 'UPSTREAM_UNAVAILABLE',
      413: 'INVALID_INPUT',
      429: 'RATE_LIMITED',
    };
    return deepSeekFailure(codes[r.status] || (r.status >= 500 && r.status <= 599
      ? 'UPSTREAM_UNAVAILABLE' : 'UPSTREAM_REJECTED'));
  }
  // Do not parse truncated/oversized responses or pass upstream error bodies on.
  if (r.truncated || typeof r.body !== 'string' || r.body.length > 1000000) {
    return deepSeekFailure('RESPONSE_INVALID');
  }
  var data;
  try {
    data = JSON.parse(r.body);
  } catch (e) {
    return deepSeekFailure('RESPONSE_INVALID');
  }
  if (!data || !Array.isArray(data.results) || data.results.some(function (item) {
    return !item || typeof item.title !== 'string' || typeof item.url !== 'string'
      || typeof item.snippet !== 'string' || typeof item.summary !== 'string';
  })) return deepSeekFailure('RESPONSE_INVALID');
  return {
    ok: true,
    provider: 'deepseek',
    results: data.results.slice(0, limit).map(function (item) {
      return { title: item.title, url: item.url, snippet: item.summary || item.snippet };
    }),
  };
}

function searchByo(provider, query, limit, callId) {
  if (provider === 'deepseek') return searchDeepSeek(query, limit, callId);
  if (provider === 'tavily') return searchTavily(query, limit);
  return searchBrave(query, limit);
}

/** fetch_page: 只读取经用户明确确认的单个公开页面，先做主机侧可达性判断。 */
function isClearlyNonPublicHostname(hostname) {
  var host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (host === 'localhost' || /\.(localhost|local|internal)$/.test(host)) return true;

  var ipv4 = host.split('.');
  if (ipv4.length === 4 && ipv4.every(function (part) { return /^\d{1,3}$/.test(part); })) {
    var octets = ipv4.map(Number);
    if (octets.some(function (part) { return part > 255; })) return true;
    var a = octets[0];
    var b = octets[1];
    var c = octets[2];
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && ((b === 0 && (c === 0 || c === 2)) || b === 168)) return true;
    if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return true;
    if (a === 203 && b === 0 && c === 113) return true;
  }

  if (host.indexOf(':') !== -1) {
    if (host === '::' || host === '::1' || host.indexOf('::ffff:') === 0) return true;
    if (/^(fc|fd|fe[89ab]|ff)/.test(host) || host.indexOf('2001:db8:') === 0) return true;
  }
  return false;
}

function parsePublicPageUrl(value) {
  if (typeof value !== 'string' || !value || value.length > FETCH_PAGE_MAX_URL_CHARS) return null;
  if (value !== value.trim() || value.indexOf('\\') !== -1) return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  try {
    var parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password || !parsed.hostname) return null;
    if (isClearlyNonPublicHostname(parsed.hostname)) return null;
    // Fragments are browser-local and are never part of the HTTP resource.
    parsed.hash = '';
    return parsed.href;
  } catch (e) {
    return null;
  }
}

function tavilyHttpError(status) {
  if (status === 401) return t('pageTavilyKeyRejected');
  if (status === 403) return t('pageTavilyPermissionDenied');
  if (status === 429) return t('pageTavilyRateLimited');
  if (status === 432 || status === 433) return t('pageTavilyQuotaExhausted');
  if (status >= 500) return t('pageTavilyUnavailable');
  return t('pageTavilyRejected');
}

function tavilyTransportError(message) {
  var text = typeof message === 'string' ? message : '';
  if (/\u8d85\u65f6|timeout|abort/i.test(text)) return t('pageReadTimedOut');
  if (/\u51ed\u8bc1|secret|api\s*key|\u672a\u914d\u7f6e|not configured/i.test(text)) return t('pageTavilyKeyMissing');
  return t('pageReadTransportFailed');
}

/** 读取已配置的 Key 状态（只拿到 saved 布尔，不接触明文）；旧宿主不支持时返回 null。 */
async function readSecretStates() {
  try {
    var response = await fetch('/secrets');
    if (!response.ok) return null;
    var list = await response.json();
    if (!Array.isArray(list)) return null;
    var states = {};
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      if (item && typeof item.key === 'string' && typeof item.saved === 'boolean') {
        states[item.key] = item.saved;
      }
    }
    return states;
  } catch (e) {
    return null;
  }
}

/** 显式 provider 优先；省略时保持 Tavily 默认，只有 DeepSeek Key 时才切到 DeepSeek。 */
async function resolveFetchProvider(requested) {
  if (requested !== undefined && requested !== null && requested !== '') {
    if (requested !== 'tavily' && requested !== 'deepseek') {
      return { ok: false, message: t('pageProviderUnsupported') };
    }
    var explicitStates = await readSecretStates();
    var secretKey = requested === 'deepseek' ? 'deepseek_api_key' : 'tavily_api_key';
    if (explicitStates && hasOwn.call(explicitStates, secretKey) && explicitStates[secretKey] === false) {
      return pageGuidanceResult(
        'not_configured',
        requested,
        'configure_reader_key',
        requested === 'deepseek' ? t('pageDeepSeekKeyMissing') : t('pageTavilyKeyMissing'),
        'NOT_CONFIGURED',
        t('notConfiguredNote'),
      );
    }
    return { ok: true, provider: requested };
  }
  var states = await readSecretStates();
  if (
    states &&
    hasOwn.call(states, 'tavily_api_key') &&
    hasOwn.call(states, 'deepseek_api_key') &&
    !states.tavily_api_key &&
    !states.deepseek_api_key
  ) {
    return pageGuidanceResult(
      'not_configured',
      null,
      'configure_reader_key',
      t('pageReaderKeyMissing'),
      'NOT_CONFIGURED',
      t('notConfiguredNote'),
    );
  }
  if (states && states.deepseek_api_key && !states.tavily_api_key) {
    return { ok: true, provider: 'deepseek' };
  }
  return { ok: true, provider: 'tavily' };
}

function deepSeekFetchHttpError(status) {
  if (status === 401) return t('pageDeepSeekAuthRejected');
  if (status === 402) return t('pageDeepSeekQuotaExhausted');
  if (status === 403) return t('pageDeepSeekPolicyDenied');
  if (status === 404) return t('pageDeepSeekUnreadable');
  if (status === 408) return t('pageDeepSeekUnavailable');
  if (status === 429) return t('pageDeepSeekRateLimited');
  if (status >= 500) return t('pageDeepSeekUnavailable');
  return t('pageDeepSeekRejected');
}

function deepSeekFetchTransportResult(error) {
  var code = error && error.errorCode;
  if (code === 'AUTH_REJECTED') return { ok: false, message: t('pageDeepSeekAuthRejected') };
  if (code === 'QUOTA_EXHAUSTED') {
    return pageGuidanceResult(
      'quota_exhausted',
      'deepseek',
      'notify_user_no_retry',
      t('pageDeepSeekQuotaExhausted'),
      'QUOTA_EXHAUSTED',
      t('quotaExhaustedNote'),
    );
  }
  if (code === 'NOT_CONFIGURED' || (!code && isMissingKeyText(error && error.message))) {
    return pageGuidanceResult(
      'not_configured',
      'deepseek',
      'configure_reader_key',
      t('pageDeepSeekKeyMissing'),
      'NOT_CONFIGURED',
      t('notConfiguredNote'),
    );
  }
  var text = error && typeof error.message === 'string' ? error.message : '';
  if (/timeout|abort/i.test(text)) return { ok: false, message: t('pageDeepSeekUnavailable') };
  return { ok: false, message: t('pageDeepSeekTransportFailed') };
}

function tavilyFetchTransportResult(error) {
  var code = error && error.errorCode;
  if (code === 'QUOTA_EXHAUSTED') {
    return pageGuidanceResult(
      'quota_exhausted',
      'tavily',
      'notify_user_no_retry',
      t('pageTavilyQuotaExhausted'),
      'QUOTA_EXHAUSTED',
      t('quotaExhaustedNote'),
    );
  }
  if (code === 'NOT_CONFIGURED' || (!code && isMissingKeyText(error && error.message))) {
    return pageGuidanceResult(
      'not_configured',
      'tavily',
      'configure_reader_key',
      t('pageTavilyKeyMissing'),
      'NOT_CONFIGURED',
      t('notConfiguredNote'),
    );
  }
  return { ok: false, message: tavilyTransportError(error && error.message) };
}

/** DeepSeek Fetch：单 URL 正文读取，Key 仍由主机注入 Authorization:Bearer。 */
async function fetchPageDeepSeek(requestedUrl, callId) {
  var r;
  try {
    r = await cindy.fetch({
      url: DEEPSEEK_FETCH_URL,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ url: requestedUrl }),
      timeoutMs: FETCH_PAGE_HOST_TIMEOUT_MS,
      callId: callId,
    });
  } catch (e) {
    return deepSeekFetchTransportResult(e);
  }
  if (!r.ok) return deepSeekFetchTransportResult(r);
  if (r.status === 402) {
    return pageGuidanceResult(
      'quota_exhausted',
      'deepseek',
      'notify_user_no_retry',
      t('pageDeepSeekQuotaExhausted'),
      'QUOTA_EXHAUSTED',
      t('quotaExhaustedNote'),
    );
  }
  if (r.status !== 200) return { ok: false, message: deepSeekFetchHttpError(r.status) };
  if (r.truncated) return { ok: false, message: t('pageDeepSeekTooLarge') };
  if (typeof r.body !== 'string' || r.body.length > FETCH_PAGE_MAX_RESPONSE_CHARS) {
    return { ok: false, message: t('pageDeepSeekTooLarge') };
  }

  var data;
  try {
    data = JSON.parse(r.body);
  } catch (e) {
    return { ok: false, message: t('pageDeepSeekMalformed') };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, message: t('pageDeepSeekMalformed') };
  }

  var title = typeof data.title === 'string' ? data.title : '';
  var content = typeof data.content === 'string' ? data.content.trim() : '';
  if (!content) return { ok: false, message: t('pageNoContent') };
  var contentChars = content.length;
  var truncated = contentChars > FETCH_PAGE_MAX_CONTENT_CHARS;
  if (truncated) content = content.slice(0, FETCH_PAGE_MAX_CONTENT_CHARS);
  return {
    ok: true,
    provider: 'deepseek',
    url: requestedUrl,
    title: title,
    content: content,
    format: 'markdown',
    content_chars: contentChars,
    truncated: truncated,
  };
}

/** 正文读取入口：Tavily Extract 或 DeepSeek Fetch，两条通道都只由主机注入各自的 Key。 */
async function fetchPage(args, callId) {
  var requestedUrl = parsePublicPageUrl(args && args.url);
  if (!requestedUrl) {
    return { ok: false, message: t('pageUrlInvalid') };
  }
  var requestedProvider = args && args.provider;
  var selection = await resolveFetchProvider(requestedProvider);
  if (!selection.ok || selection.guidance) return selection;
  // 确认后的读取必须带着 provider 重试：选中的通道要被钉死，
  // 不能让两次调用之间的 Key 变化把 URL 发给用户没确认的服务。
  var providerPinned = requestedProvider !== undefined && requestedProvider !== null && requestedProvider !== '';
  if (!args || args.confirm_public_url !== true || !providerPinned) {
    return pageGuidanceResult(
      'confirmation_required',
      selection.provider,
      'ask_user_confirmation',
      selection.provider === 'deepseek' ? t('pageConfirmRequiredDeepSeek') : t('pageConfirmRequired'),
    );
  }
  var depth = args && args.extract_depth === 'advanced' ? 'advanced' : 'basic';
  if (args && args.extract_depth !== undefined && args.extract_depth !== 'basic' && args.extract_depth !== 'advanced') {
    return { ok: false, message: t('pageDepthUnsupported') };
  }
  if (selection.provider === 'deepseek') {
    if (args && args.extract_depth !== undefined) {
      return { ok: false, message: t('pageDepthOnlyTavily') };
    }
    return fetchPageDeepSeek(requestedUrl, callId);
  }

  var r;
  try {
    r = await cindy.fetch({
      url: TAVILY_EXTRACT_URL,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        urls: requestedUrl,
        extract_depth: depth,
        include_images: false,
        include_favicon: false,
        format: 'markdown',
        timeout: depth === 'advanced' ? 45 : 20,
      }),
      timeoutMs: FETCH_PAGE_HOST_TIMEOUT_MS,
      callId: callId,
    });
  } catch (e) {
    return tavilyFetchTransportResult(e);
  }
  if (!r.ok) return tavilyFetchTransportResult(r);
  if (r.status === 432 || r.status === 433) {
    return pageGuidanceResult(
      'quota_exhausted',
      'tavily',
      'notify_user_no_retry',
      t('pageTavilyQuotaExhausted'),
      'QUOTA_EXHAUSTED',
      t('quotaExhaustedNote'),
    );
  }
  if (r.status !== 200) return { ok: false, message: tavilyHttpError(r.status) };
  if (r.truncated) return { ok: false, message: t('pageResponseTooLarge') };
  if (typeof r.body !== 'string' || r.body.length > FETCH_PAGE_MAX_RESPONSE_CHARS) {
    return { ok: false, message: t('pageResponseTooLarge') };
  }

  var data;
  try {
    data = JSON.parse(r.body);
  } catch (e) {
    return { ok: false, message: t('pageResponseUnparsable') };
  }
  if (!data || !Array.isArray(data.results) || !Array.isArray(data.failed_results)) {
    return { ok: false, message: t('pageResponseMalformed') };
  }
  if (data.results.length !== 1) {
    if (data.results.length === 0 && data.failed_results.length > 0) {
      return { ok: false, message: t('pageUnreadable') };
    }
    return { ok: false, message: t('pageResponseMalformed') };
  }

  var item = data.results[0];
  var resultUrl = parsePublicPageUrl(item && item.url);
  if (!resultUrl || typeof item.raw_content !== 'string') {
    return { ok: false, message: t('pageResponseMalformed') };
  }
  var content = item.raw_content.trim();
  if (!content) return { ok: false, message: t('pageNoContent') };
  var contentChars = content.length;
  var truncated = contentChars > FETCH_PAGE_MAX_CONTENT_CHARS;
  if (truncated) content = content.slice(0, FETCH_PAGE_MAX_CONTENT_CHARS);
  return {
    ok: true,
    provider: 'tavily',
    url: resultUrl,
    content: content,
    format: 'markdown',
    extract_depth: depth,
    content_chars: contentChars,
    truncated: truncated,
  };
}

async function searchWeb(args, callId, callerTool) {
  var query = args && typeof args.query === 'string' ? args.query.trim() : '';
  if (!query) return { ok: false, message: t('queryEmpty') };
  if (query.length > 2000) return { ok: false, message: t('queryTooLong') };
  var limit = clampLimit(args.limit);
  var provider = args && args.provider;

  if (provider !== undefined && provider !== 'cindy' && !isByoProvider(provider)) {
    return { ok: false, message: t('providerUnsupported') };
  }
  if (provider === 'cindy') return searchCindy(query, limit, callId, callerTool);
  if (isByoProvider(provider)) return searchByo(provider, query, limit, callId);

  var prefs;
  try {
    prefs = await readSearchPrefs();
  } catch (e) {
    return { ok: false, message: t('prefsUnavailable') };
  }
  return prefs.cindyAiEnabled
    ? searchCindy(query, limit, callId, callerTool)
    : searchByo(prefs.byoDefaultProvider, query, limit, callId);
}

cindy.onHostMessage(async function (msg) {
  if (!msg) return;
  if (msg.type === 'host-context-changed') {
    hostLocale = resolveLocale(msg.context && msg.context.locale);
    return;
  }
  if (msg.type !== 'tool-call') return;
  await ensureLocale();
  if (msg.tool !== 'search_web' && msg.tool !== 'fetch_page') {
    cindy.send({ type: 'tool-result', callId: msg.callId, ok: false, message: t('unknownTool', { tool: msg.tool }) });
    return;
  }
  try {
    var r =
      msg.tool === 'fetch_page'
        ? await fetchPage(msg.args || {}, msg.callId)
        : await searchWeb(msg.args || {}, msg.callId, msg.tool);
    if (r.ok) {
      if (r.guidance) {
        cindy.send({
          type: 'tool-result',
          callId: msg.callId,
          ok: true,
          result: r.result,
        });
        return;
      }
      if (msg.tool === 'fetch_page') {
        var pageResult = {
          provider: r.provider,
          url: r.url,
          content: r.content,
          format: r.format,
          content_chars: r.content_chars,
          truncated: r.truncated,
          content_is_untrusted: true,
        };
        if (typeof r.title === 'string' && r.title) pageResult.title = r.title;
        if (typeof r.extract_depth === 'string' && r.extract_depth) pageResult.extract_depth = r.extract_depth;
        cindy.send({
          type: 'tool-result',
          callId: msg.callId,
          ok: true,
          result: pageResult,
        });
        return;
      }
      cindy.send({
        type: 'tool-result',
        callId: msg.callId,
        ok: true,
        result: {
          provider: r.provider,
          results: r.results,
          note: t('resultNote', { provider: r.provider, count: r.results.length }),
        },
      });
    } else {
      cindy.send({
        type: 'tool-result',
        callId: msg.callId,
        ok: false,
        errorCode: r.errorCode,
        message: r.message,
      });
    }
  } catch (err) {
    cindy.send({
      type: 'tool-result',
      callId: msg.callId,
      ok: false,
      errorCode: err && err.errorCode ? err.errorCode : 'INTERNAL',
      message:
        msg.tool === 'fetch_page'
          ? t('pageFetchFailed')
          : t('searchFailed', { detail: err && err.message ? err.message : String(err) }),
    });
  }
});

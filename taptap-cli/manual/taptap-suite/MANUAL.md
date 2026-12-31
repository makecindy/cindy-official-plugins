# TapTap CLI 插件:共享执行规范

本插件是 TapTap 官方 CLI(taptap-cli)的 Cindy 封装:所有业务通过 `list_tools`(查目录)与 `call_tool`(执行操作)两个工具完成,执行体是**用户本机已安装的官方 taptap-cli**,插件不随包分发也不下载任何二进制;登录态、凭证、风险门禁与 JSON 输出契约都以该 CLI 自身为准,插件不读取、不保存凭证。本手册是所有业务手册的共享执行规范与总入口。

> **前置条件**:本机必须已安装并登录 taptap-cli。以下三条**由用户在终端执行,插件不代跑**(安装与升级不属于业务操作):`npm install -g @taptap/cli` 全局安装(包约 37MB);`taptap-cli update --skills-layout suite` 安装 AI Skills 并合并为单个 taptap-suite;`taptap-cli auth login` 补做授权。调用返回 `CLI_NOT_INSTALLED` 时,把其中的安装指引原样告诉用户;若 CLI 装在非标准位置,让用户在插件设置页填写其绝对路径。不要改用 Shell、npx 或其它方式绕过本插件去执行 TapTap 业务命令。

> **手册名对照(必读)**:各手册正文里出现的 `taptap-app-edit`、`taptap-materials` 等名称,沿用自 CLI 自带的同名 Agent Skill。在本插件里它们不是 Skill,而是随包手册,按下表读取:
>
> | 正文中的名称 | 本插件手册(`ghost_manual` 的 path) |
> | --- | --- |
> | `taptap-cli` | `taptap-suite`(即本手册,总入口) |
> | `taptap-identity` | `taptap-suite/references/taptap-identity` |
> | `taptap-app-edit` | `taptap-suite/references/taptap-app-edit` |
> | `taptap-publish-game` | `taptap-suite/references/taptap-app-edit`,详见其 `references/publish-game-creation.md` |
> | `taptap-materials` | `taptap-suite/references/taptap-materials` |
> | `taptap-asset-library` | `taptap-suite/references/taptap-materials`,详见其 `references/asset-library-*.md` |
> | `taptap-qualification` | `taptap-suite/references/taptap-qualification` |
> | `taptap-package-management` | `taptap-suite/references/taptap-package-management` |
> | `taptap-test-plan` | `taptap-suite/references/taptap-test-plan` |
> | `taptap-reserve-milestone` | `taptap-suite/references/taptap-reserve-milestone/MANUAL.md` |
> | `taptap-new-version` | `taptap-suite/references/taptap-new-version/MANUAL.md` |
> | `taptap-image-gallery` | `taptap-suite/references/taptap-image-gallery/MANUAL.md` |
> | `taptap-dashboard-stats` | `taptap-suite/references/taptap-dashboard-stats` |
> | `taptap-player-feedback` | `taptap-suite/references/taptap-player-feedback` |
> | `taptap-community-management` | `taptap-suite/references/taptap-community-management/MANUAL.md` |
> | `taptap-whats-new` | `taptap-suite/references/taptap-whats-new/MANUAL.md` |
> | `taptap-official-message-push` | `taptap-suite/references/taptap-official-message-push/MANUAL.md` |
> | `taptap-game-sign` | `taptap-suite/references/taptap-game-sign/MANUAL.md` |
> | `taptap-member` | `taptap-suite/references/taptap-member/MANUAL.md` |
> | `taptap-development` | `taptap-suite/references/taptap-development/MANUAL.md` |
> | `taptap-game-service` | `taptap-suite/references/taptap-game-service/MANUAL.md` |
> | `taptap-activity` | `taptap-suite/references/taptap-activity/MANUAL.md` |
> | `taptap-game-content-review` | `taptap-suite/references/taptap-game-content-review/MANUAL.md` |
> | `taptap-trial` | `taptap-suite/references/taptap-trial/MANUAL.md` |
>
> **两层手册**:本插件的手册是**执行纪律层**——它规定怎么经 `call_tool` 调、写门禁怎么走、失败三态怎么读,冲突时一律以它为准。
> 需要 CLI 自带的官方原文(安装 CLI 时内置,随 CLI 版本更新)作为**深入参考**时,用:
> `call_tool(name:"skills", args:{_positional:["list"]})` 看清单,`call_tool(name:"skills", args:{_positional:["read","<手册名>"]})` 读取单个;
> 读到的是 CLI 的命令行写法,执行前仍要按下方映射表转成 `call_tool`。
>
> 读法:`ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-app-edit/MANUAL.md"})`。`path` 必须是**以 `.md` 结尾的完整文件路径**:传目录会返回 MANUAL_PATH_NOT_FOUND,路径里也不允许出现 `..`。**本手册内所有链接的目标已经是 `ghost_manual` 的 path,原样传入即可**(例如 `[shared execution](taptap-suite/references/shared-execution.md)` 就读 `taptap-suite/references/shared-execution.md`),不需要再按当前文件位置换算。
>
> **在 Cindy 里处理 TapTap 业务,一律以本插件的手册为准。**
>
> 本机可能因为安装 CLI 而存在官方 Skill,形态取决于 CLI 的 skills 布局:
> - **separate 布局**(默认):多个独立 skill,名字是 `taptap-app-edit`、`taptap-trial` 等;
> - **suite 布局**:只有 1 个 `taptap-suite`,子能力收在它的 `references/taptap-xxx/SKILL.md`。
>
> 两种布局描述的都是同一套流程,但其中的命令示例必须按上方映射表经 `call_tool` 执行,**不要照着它用 Bash 直接跑 taptap-cli**——那会绕过本插件的写门禁、只读限制和失败三态。遇到正文里的 `taptap-xxx` 名称时,一律按本表转成本插件手册,不要去查找或改读这些 Skill。

> **命令行示例映射(所有手册通用)**
> 各业务手册中保留的 `taptap-cli ...` 命令行示例,一律按下面映射转成 `call_tool` 调用,不要在终端运行:
>
> | CLI 命令行示例 | call_tool 等价调用 |
> | --- | --- |
> | `taptap-cli app get-app-module --dev-id 1 --app-id 2 --data '{"module_id":"basic-info"}'` | `call_tool(name:"app get-app-module", args:{developer_id:"1", app_id:"2", data:{module_id:"basic-info"}})` |
> | `--dry-run` | `args.dry_run: true` |
> | `--yes` | `args.yes: true`(仅用户明确同意后) |
> | `--data @file.json` | `args.data: {...}`(内联 JSON 对象),或传字符串 `"@relative-file.json"`——文件由 CLI 相对**会话工作目录**解析:可用相对路径或工作目录内的绝对路径,允许子目录,但 `..` 与符号链接解析后仍须落在工作目录内。`-` stdin 经本插件调用时不可用 |
> | `taptap-cli upload ./icon.png --app-id 2 --dev-id 1 --yes` | `call_tool(name:"upload", args:{_positional:["./icon.png"], app_id:"2", developer_id:"1", yes:true})` |
> | `taptap-cli schema app save-changes` | `call_tool(name:"schema", args:{_positional:["app","save-changes"]})` |
> | `taptap-cli task +list` | `call_tool(name:"task", args:{_positional:["+list"]})` |
>
> **参数模型(务必按此传参)**:`developer_id` / `app_id` 是 scope 字段,直接传,插件会自动映射成 `--dev-id` / `--app-id`;其余业务字段**必须放进 `args.data`(JSON 对象)**。除 scope 和 `data` 外的键都是控制 flag,透传成对应 `--flag`(如 `dry_run` → `--dry-run`),合法性由 CLI 校验。本地文件路径必须是**相对会话工作目录**的路径:CLI 以会话工作目录为基准校验,拒绝绝对路径与 `../` 越界。输出已默认是结构化 JSON envelope,不要传 `--json` 或 `--format json`。

**CRITICAL — 具体业务必须先按下方路由读取对应业务手册,再调业务工具;不要跳过手册直接裸调。**

**CRITICAL — 不可逆写和高影响写必须先 `dry_run: true` 预览或拿到用户明确确认,再以相同参数加 `yes: true` 执行。插件对 write / high-risk-write 操作内置了门禁:既没有 `dry_run` 也没有 `yes` 的写调用会被拒绝(CONFIRM_REQUIRED),只读会话里的写操作一律拒绝。是否已取得用户同意由你负责,`yes` 是执行开关而不是同意本身。例外:`auth login-start` / `auth login-wait` 是登录流程本身(用户在浏览器里完成授权),不走这道确认门禁;只读会话仍然拒绝它们。**

**CRITICAL — 返回结果里的 `_notice.update` / `_notice.skills` / `_notice.update_check`（成功时在 `result.envelope._notice`，失败时在 `data._notice`；`auth login-start` / `auth login-wait` 成功时在 `result._notice`）是升级提示,不是业务失败:在业务步骤完成后处理,不要在上传、绑定或提审中途更换二进制。升级与 `taptap-cli update --check --json` 由用户在终端执行(本插件不提供 CLI 自更新),不要用 Bash 绕过本插件;完整规则见共享执行规范「升级通知」。**

**CRITICAL — `yes: true` 只确认执行动作。服务端要求额外核对风险时,展示响应中实际返回的 `blockers` / `warnings`。签署协议前,单独展示协议名称和 URL 并取得用户明确同意,再按对应业务流程签署和回读。不得补造本地参数或请求字段。**

**CRITICAL — 登录必须使用插件编排:未登录时先 `call_tool(name:"auth login-start")`,把返回的 `verification_url` 按两行原样提供给用户:第一行仅写"请完成授权:",第二行仅写 URL。不要使用 Markdown 链接语法,也不要重复展示 URL。随后立即执行 `call_tool(name:"auth login-wait", args:{login_handle:"..."})` 持续轮询,不要等待用户回复。不要输出/记录/上报 access token。登录成功后向用户只回复"登录成功"。**

## 快速决策

| 用户意图 | 读手册 | 起手动作 |
| --- | --- | --- |
| 查询能力、查看某域有哪些操作 | 本手册 | `list_tools()` 看顶层命令,再用 `list_tools(category:"<命令路径>")` 逐层下钻;不确定名字时传前缀搜索 |
| 登录、当前身份、找 developerId/appId | `identity` | 已有适用的调用 scope 不重复查；先区分目标资源 ID，否则查候选 |
| 查看或切换 TapTap 账号 profile | `identity` | 用户明确要求才切换;单次命令可传 `profile:"<name>"` |
| 查厂商成员、核对某人的单游戏权限、调整角色或追溯权限变更 | `member` | 定位厂商和目标账号,按需导出、核权或预览变更 |
| 创建新游戏、选择游戏类型或包体方向 | `app-edit`(新游戏创建一节) | 先收集并确认创建字段 |
| 帮我发布游戏、把这个游戏上架到 TapTap | `app-edit`(带包发布) | 已有目标游戏和唯一 H5 构建或 APK 时按[带包发布](taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md#带包发布)执行 `app +publish-game` |
| 改资料、素材、主包体、整版提审/撤审/发布 | `app-edit` | 先 read-before-write |
| 配置小游戏简称、服务器域名、自测白名单、基础库、屏幕方向或送审广告开关 | `app-edit` | 先读模块现状,预览确认后写 |
| 查整版能否提审、缺哪些资料或资质 | `app-edit`(整版准备情况) | 用 `app +readiness`;完整预检加 `with_precheck:true` |
| 关卡游戏升级为独立游戏(创意工坊升级) | `app-edit`(level upgrade) | 先查升级条件，隐私声明与升级分别确认 |
| 本地图片收录到素材库、准备资料视频或上传包体(单个文件或目录/zip 盘点) | `materials`(第一部分) | 先盘点和确认用途,再逐项上传和交接 |
| 查资质缺口、补资质材料、资质增量提审/撤回 | `qualification` | 先确认发布意图,再分析 |
| 检索、生成或收录游戏图片素材 | `materials`(第二部分) | 先本地素材后生图;上传执行在第一部分 |
| 查包体库、线上/待处理包、自测入口 | `packages` | 先读 overview |
| 查下载、PV、转化、订单、评分统计等数据 | `dashboard-stats` | 先确认指标、维度和时间范围 |
| 列出 TapTap 商店公开榜单、查游戏所选榜单名次或采集排名日报 | `dashboard-stats`(public rank) | 用 `rank list-boards` 查可选榜,用 `rank app` 查名次;普通 TapTap 账号即可 |
| 游戏内玩家排行榜、成就、小游戏内购、分享模板、广告配置、云存档、调试反馈 | `game-service` | 先读状态再确认写入 |
| 接入、优化、排查或构建检查、本地预览（H5 浏览器预览、安全区与截屏、小游戏局域网扫码调试）、跨端能力与错误码 | `development` | 先选场景,再按证据要求执行 |
| 查论坛访问量、活跃用户、内容发布/删除/移动、区间回复新增等论坛数据 | `dashboard-stats`(forum stats) | 用 `get-forum-stats`,先确认 `type`、维度和时间范围 |
| 查玩家评价正文、差评、官方回复、筛选及批量投诉评价 | `player-feedback` | 查评价先明确范围；投诉先看逐条候选清单，最多 100 条一次确认，按理由自动分组，每批最多 50 条 |
| 查论坛帖子、子版块、帖子正文、一级回复和子回复,或发帖/回帖 | `community-management` | 先确认帖子意图、子版块和时间范围;发帖先给预览再发布 |
| 上传帖子配图或帖子视频(发帖用),或给一级回复配图 | `community-management`(帖子素材上传) | 帖子:图片 `+upload-image`、视频 `+upload-video`;一级回复只用图片 `+upload-image`;子回复只支持文字,回复都不支持视频;按帖子素材类型选择上传入口,别走素材库 `upload` / `upload-video` |
| 管理玩家测试计划（小范围邀请测试 CBT / 公开测试 OBT）、资格批次、用户资格、激活码 | `test-plan` | 先区分状态层级;不得改 `region_flag_*` |
| 预约里程碑、预约档位奖励(含奖励图上传) | `reserve-milestone` | 按「快速决策」选当前场景;已生效档位不可改 |
| 新版本运营详情页、运营活动草稿 | `new-version` | 查询、编辑、配置预览、审核及发布排期 |
| 玩家图文投稿作品、一组图集内容图、图集活动、活动页素材或审核 | `image-gallery` | 玩家作品按阅读顺序本地交付；活动页素材、草稿和审核走各自流程 |
| 活动/公告位、置顶、排期、上下线、失效巡检 | `whats-new` | 先看容量与置顶占用 |
| 推送额度、预览、创建/取消官方消息推送 | `push` | 创建前重读额度+预览 |
| 导入签到每日奖励或集卡兑换码 | `sign` | 按「导入兑换码／恢复任务」核对目标和文件 |
| 签到主体、奖励、集卡、提审/撤回 | `sign` | 提审前跑 readiness |
| 明确要求串联签到 → 公告位 → 推送 | `interactive-operations-flow` | 只串联用户要求的域，按数据依赖顺序执行 |
| 报名 TapTap 国内平台活动、按游戏投稿/改稿/撤回或查审核结果 | `activity` | 先看活动要求与问题，预览确认后提交 |
| 自查游戏内容/题材/物料审核风险，或发行前题材预审 | `game-content-review` | 先读[取证边界](taptap-suite/references/game-content-review.md)，再查[专项自查指引](taptap-suite/references/review-topics.md) |
| 制作、验包、本地预览、上传、扫码自测或提审 H5 试玩包 | `trial` | 见 [H5 试玩](taptap-suite/references/taptap-trial/MANUAL.md)；完整版包体走 packages 手册 |

## call_tool 返回解读

- 成功返回 `ok:true`,`result.envelope` 是 CLI 的 JSON envelope:顶层 `ok` / `data` / `error`。顶层成功看 `envelope.ok === true`。
- 业务失败返回 `ok:false`,`errorCode` 取值:`CONFIRM_REQUIRED`(写门禁/exit 10)、`BUSINESS_ERROR`(envelope.ok=false)、`CLI_FAILED`(非零退出)、`TIMEOUT`(超时,大文件可用 `_timeout_seconds` 放宽至 870)、`RESULT_TOO_LARGE`(输出超限,收窄查询)、`LOGIN_HANDLE_INVALID`(重新 login-start)、`WORKDIR_REQUIRED`(调用带本地文件参数但会话没有工作目录)、`UNKNOWN_TOOL` / `UNKNOWN_CATEGORY`。
- 失败时 `message` 已拼入 `error.type` / `error.subtype` / `error.message` / `error.hint`,按 hint 自纠后重试。
- 业务工具 `data.result.ok` 之类的字段只表示业务结果,不是顶层 envelope。

## 执行规则

- 判断请求是否属于 TapTap 开发者后台;不是就不要强行套插件。复杂流程和写操作先读 references 里的 shared execution。
- 读取长手册或 reference 时先按标题定位需要的章节再读对应段落，不要把整篇长文档或大段原始 JSON 一次性读入上下文；标为「开始前先读」的共享规范本会话尚未完整读过时先读完整。阅读技巧见 [reading tips](taptap-suite/references/reading-tips.md)。
- 游戏内容预审或自查先读[取证边界](taptap-suite/references/game-content-review.md)，再按[专项自查指引](taptap-suite/references/review-topics.md)选择业务入口；预审只提示风险与依据，不承诺过审。
- 先区分调用 scope 与目标资源 ID；跨论坛列表的目标 App 使用 `args.data.forum_app_id`，`args.developer_id` / `args.app_id` 仍用已确认可用的厂商与游戏，详见 [社区管理](taptap-suite/references/taptap-community-management/MANUAL.md)。缺调用 scope 时转 `identity` 手册；多候选让用户选择，不猜 ID，也不复用可能过期的历史 ID。交接调用显式带 `developer_id` 和 `app_id`。
- 发现命令:`list_tools()` 给顶层命令;`list_tools(category:"<命令路径>")` 下钻某个服务的操作(如 `"asset-library"`);传一个没有子命令的命令路径会返回它接受的 flag。不确定命令名时直接传前缀搜索(如 `category:"up"`)。只查服务名用 `call_tool(name:"schema", args:{names:true})`,只查 Skill 名称用 `call_tool(name:"skills", args:{_positional:["list"], names:true})`。
- 参数不确定时先查目录:`list_tools` 下钻返回 schema 操作的参数 schema 与 use_when/avoid_when;也可以 `call_tool(name:"schema", args:{_positional:["<service>","<method>"]})` 或带资源层级时 `["<service>","<resource>","<method>"]` 查完整输入输出,或对任意命令传 `args._help:true` 查看完整帮助。不猜字段或枚举。
- 优先使用目录已列出的操作;当前能力缺失时说明 CLI 暂不支持,并给可执行替代路径。
- 需要用户转到网页继续时,遵循 shared execution 的人工页面交接规范:已知可靠入口必须首轮提供,URL 单独占一行且只展示一次;不要使用 Markdown 链接包装、追加追踪参数或猜测页面路径。
- 写操作先读取最新状态和 `expected`,再 dry-run 或展示影响;`CONFIRM_REQUIRED` 是确认门禁,不是普通失败。
- `dry_run: true` 只用于 write / create / delete 变更预览;`prepare-*` 类操作如果目录标记为 `risk: read`,它本身就是只读预览,直接调用,不要追加 dry-run。
- 业务字段统一放 `args.data`,只有 `developer_id` / `app_id` 是独立 scope 字段(映射为 `--dev-id` / `--app-id`)。除 scope 和 `data` 外的键都是控制 flag,透传成 `--flag`,合法性由 CLI 按各命令自己的 schema 校验(未知 flag 由 CLI 拒绝);不确定可用 flag 时先对目标命令传 `args._help:true` 看完整帮助。typed 命令的 `data` 是完整 tool input。
- 默认输出就是 JSON,不要追加冗余的 `--format json`。
- 面向用户回复时先给业务结论,再给风险和下一步;把字段 ID、camelCase key、数值状态和内部工具名翻译成可读标签。除非用户明确要求调试信息,不粘贴完整 raw JSON、schema 或底层请求。
- 准备度查询用 `app analyze-status` 和资料、版本、包体、资质的只读查询。只有用户明确说出“提交审核”或“提审”后,才进入 `prepare-review-snapshot` → `precheck-review` → 单独最终确认 → `submit-review`。预检按顶层 `ok` 判断是否执行成功,再分别核对 `preaudit_status`、`blockers` 和 `warnings`;只在阻断项明确为空时说“阻塞项:无”,`preaudit_status === "unavailable"`(机审没跑成)不是卡点。涉及 SCE 等协议时,先展示协议名称与 URL,用户在当前对话明确同意后签署并重查确认阻断项消失;继续提审的授权不能代替协议同意。提审明确拒绝后停止,结果不明先查询版本状态,不循环提交或更换幂等键。不得回传任何 token,也不能补造本地参数或请求字段。
- `auth status` 只在用户询问当前身份、登录失败或错误要求重登时调用,不作为每个任务的固定前置。唯一额外场景是人工页面交接需要区分当前构建环境且上下文中没有 `serverUrl`:此时只调用 `call_tool(name:"auth status", args:{offline:true})` 读取环境地址,不检查 Token 或访问网络。
- CLI 自身的问题(报错看不懂、行为不合预期、缺能力)用 `feedback` 上报一次,三种触发:用户明确表达受阻;错误信封带 `_notice.feedback` 或同一 `error.subtype` 连续失败;你能说清复现命令和期望 vs 实际的差异。上报前先确认不是自己的输入、登录或权限问题,先修好输入和 auth/scope 重试;条件与话术见 [feedback](taptap-suite/references/feedback.md);它是写操作,同样先 `dry_run: true` 预览再 `yes: true`。
- 长任务(上传大文件)超时返回 `TIMEOUT` 时,可加大 `_timeout_seconds`(最大 870)重试,或用 `task` 类命令查看/恢复已有上传任务,不要盲目重发完整上传。

## References

| Reference | 什么时候读 | 读取方式 |
| --- | --- | --- |
| shared execution | 复杂流程、写操作、确认门禁、错误处理和输出边界 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/shared-execution.md"})` |
| 前置条件与账号状态恢复 | 无开发者账号、多开发者未指定 scope、包体类型未声明、发布额度不足、独立隐私声明暂不可用、资质材料域等「服务端状态拒绝」的分流与下一步 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/prerequisite-recovery.md"})` |
| development 手册 | 接入、跨端能力与错误码、本地预览、性能、联机、构建与排障场景 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-development/MANUAL.md"})` |
| game-service 手册 | 排行榜、成就、小游戏内购、分享模板、广告配置、云存档、调试反馈、聚合工作流 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-game-service/MANUAL.md"})` |
| 新版本运营手册 | 版本预约运营页、专项礼包、审核、展示排期与标记上线 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-new-version/MANUAL.md"})` |
| 图集活动手册 | 图集活动、玩家投稿作品、活动页素材、奖品库存与审核 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-image-gallery/MANUAL.md"})` |
| CLI command patterns | 命令树、上传命令与快捷命令的具体形态 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/cli-command-patterns.md"})` |
| feedback | CLI 问题反馈的触发条件、脱敏和回执话术 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/feedback.md"})` |
| business routing | 请求横跨多个业务域或路由不确定 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/business-routing.md"})` |
| 运营阶段识别与官方手册 | 提审、测试、首次上线或版本更新完成后的状态识别与运营手册交接 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/operation-handbooks.md"})` |
| 互动运营跨域流程 | 用户明确要求串联签到、公告位和推送 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/interactive-operations-flow.md"})` |
| 游戏物料要求 | 回答图片、视频、Windows 素材规格或判断素材是否合规 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/material-requirements.md"})` |
| 固定包体类型边界 | 判断能否上传/绑定某类包体、包体类型与关卡属性冲突、创建类型未保存时如何恢复 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/package-type-boundary.md"})` |
| TapTap 上架规则目录 v4 | 资料填写提示、审核规则溯源,以及区分官方规则与历史审核 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/official-review-rules-v4.md"})` |
| 取证边界 | 题材预审、内容自查的取证范围、授权边界和禁止动作 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/game-content-review.md"})` |
| 专项自查指引 | 题材预审、小游戏追加检查、条款引用方式 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/review-topics.md"})` |
| 阅读技巧 | 长文档和较大 JSON 的阅读方法 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/reading-tips.md"})` |
| 平台活动手册 | 平台招募活动、厂商报名、游戏投稿/改稿/撤回与审核结果 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-activity/MANUAL.md"})` |
| 游戏题材预审手册 | 题材、玩法、关卡或奖励的内容风险提示与自查 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-game-content-review/MANUAL.md"})` |
| H5 试玩手册 | 制作、验包、本地预览、上传、扫码自测与提审 H5 试玩包 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-trial/MANUAL.md"})` |

## 不在本插件范围

- 命令能力一律以 `list_tools` 的实时目录为准(它直接读本机 CLI 的命令树,含 `+` 子命令);某个命令的完整帮助用 `args._help:true`。
- 未开放的服务端能力不做承诺;存在可靠官方入口时按 shared execution 的页面交接规范提供。

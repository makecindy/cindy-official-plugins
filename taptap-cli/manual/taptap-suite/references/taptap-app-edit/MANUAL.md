# TapTap CLI 插件:新游戏创建与资料维护(app-edit)

本手册合并两个业务域:**新游戏创建**(创建草稿、收集厂商/名称/类型/包体方向)与**资料维护**(字段修改、素材规格、包体槽位、带包发布、审核提交/撤审/发布/定时、草稿重置、创意工坊升级、小游戏基础配置与 Spark 项目绑定、版本历史)。命令行示例按 taptap-suite 手册的映射表转成 call_tool 调用。

## 第一部分:新游戏创建

只负责"创建新游戏草稿"。创建成功后的资料字段、包体绑定、提审、玩家测试计划走本手册第二部分或对应手册。

用户说"帮我发布游戏"且已有目标游戏时,直接转本手册第二部分的带包发布流程(`app +publish-game`),不要另建游戏。创建后原请求仍是发布游戏时,沿用目标和本次构建继续,缺项汇总告知。

**CRITICAL — 创建前先确定游戏归属厂商（`developerId`）、游戏名、游戏类型和包体方向。普通创建不询问厂商类型，省略 `developer_role`，默认 `developer`，即“开发商和发行商（厂商）”。先给出预览，用户明确确认后才能创建。**

创建预览前按[题材预审](taptap-suite/references/game-content-review.md)检查已知名称和玩法,不增加必答项;有风险只提示依据和调整建议。

**CRITICAL — 创建流程不得因为缺少图片或视频而自动生成 AI 素材。创建成功并列出缺失物料和动态规格后,先询问用户是否有可用的本地素材或真实游戏截图;用户确认没有本地素材后,再询问是否需要为图标、宣传图或 Windows 素材生成本地候选图。只有用户明确同意 AI 生成时,才能转 materials 手册处理允许生图的场景;不得生成虚构游戏截图或实机录屏。**

**素材 handoff — 创建后按图标、简介、开发者的话、截图、宣传图、视频和首页推荐逐项列出状态;本地候选每个文件单独输出实际绝对路径。宿主能返回图片时逐张展示并保留路径,不能返回图片时明确说明并逐行输出路径。**

**确认节奏 — 每轮只确认一个字段,并按宿主能力使用选择组件。**

**CRITICAL — 禁止从名称、题材词、版本词或"极速"等字样猜游戏类型、H5 或其他包体方向。创建后必须读取真实 `platform-status` 和包体能力,不得把不可用方式列成选项或声称可通过其它入口创建。`TOOL_NOT_IN_SCOPE` 表示当前 CLI 服务执行范围未开放创建工具,必须立即停止并报告当前不可用;不得提供、猜测或打开网页入口,也不得改用浏览器自动化。**

**内部模式展示 — `publishMode=quick|regular` 只在工具内部使用,不能面向用户展示。**

**首轮素材说明 — 用户首次询问新游戏创建流程或所需资料时,在当前唯一确认问题之外主动说明后续素材类别,并直接提供 TapTap 官方素材规范;官方入口为 `https://developer.taptap.cn/docs/store/release/publish/material/`,面向用户时按共享规范单独一行输出。规范来源、appId 前后处理和冲突口径统一按游戏物料要求(`ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/material-requirements.md"})`)执行。**

**创建后素材提醒 — 创建成功拿到 `appId` 后,必须在同一轮 handoff 主动提示用户按规范完善游戏图标、简介、开发者的话、游戏截图、宣传图、实机视频及当前页面可见且适用的首页推荐素材选项。系统默认图标仅用于完成游戏创建,不代表已通过素材审核。是否构成提审 blocker 必须按当前字段 `state="required"`、服务端预检结果或适用的官方物料要求判断,不得把整张清单无条件标为必填。**

### 创建快速决策

| 用户意图 / 缺失字段 | 处理 |
| --- | --- |
| 游戏归属不明 | 转 identity 手册查厂商候选，有多个匹配时让用户选择 |
| 缺游戏名 | 确认正式名称;若像玩法/版本描述,本轮只澄清该字段 |
| 缺游戏类型 | 先问玩法,再给不超过 3 个候选和依据 |
| 缺包体方向 | 始终在 APK / Tap 小游戏 / PC / H5 四项中确认,不因"休闲小游戏"等描述删减选项,也不从名称推断 |
| "先看看 / 能不能创建" | 只检查字段并输出预览 |
| 用户明确确认创建 | 复用预览时的 `developer_id`、`data` 和 `idempotency_key`，把 `dry_run:true` 换成 `yes:true` |
| 已有 appId,想补资料、素材或包体 | 走本手册第二部分 |
| 查包体库、自测二维码或包状态 | 转 packages 手册 |

### 创建执行规则

- 确定归属厂商后，按“游戏名称 → 游戏类型 → 包体方向”只补齐缺项。`package_type` 取 `apk`、`mini_app`、`windows` 或 `h5`。H5 另按 [publish-game creation](taptap-suite/references/taptap-app-edit/references/publish-game-creation.md) 明确传入 `is_level`。完整字段判断读 `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-app-edit/references/publish-game-creation.md"})`。
- 用户主动说明分工时，仅开发用 `author`，仅发行用 `publisher`。分工不清才追问，不猜另一方名称。见[开发和发行分工](taptap-suite/references/taptap-app-edit/references/publish-game-creation.md#11-开发和发行分工)。
- `developer_id` 用 `dev_id`；其余创建字段统一放入 `data`，使用当前 schema 的 snake_case 字段，不再包一层 `{"data": ...}`。创建示例:

  ```text
  call_tool(name:"app create-app", args:{
    dev_id:"<developerId>",
    data:{ title:"<title>", category:"<category>", package_type:"<package_type>" },
    idempotency_key:"<create-key>", dry_run:true
  })
  ```

- 预览中列出归属厂商、游戏名、游戏类型和包体方向，简述来源或依据。用户明确指定分工时一并列出，不展示发布模式、icon 缺失或系统默认图标。
- 参数不确定时先 `call_tool(name:"schema", args:{_positional:["app","create-app"]})`；预览时生成稳定的 `idempotency_key`。明确确认后，复用相同厂商、`data` 和幂等键，把 `dry_run:true` 换成 `yes:true` 创建一次。
- 创建成功后给 appId、资料页入口和首批物料状态;此时才说明系统默认图标仅用于完成游戏创建,不代表已通过素材审核,并建议替换为符合要求的正式图标。
- 创建成功拿到 appId 后,按[游戏物料要求](`ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/material-requirements.md"})`)在同一轮报告当前字段、动态规格和缺失项,并主动提示用户完善素材;不要让用户再次追问尺寸。
- 创建成功同轮给出 `appId` 和资料页入口,并完成交接检查:用 `app analyze-status` 区分必填缺项、风险和建议;交给 `app-edit` 核对[发布范围](taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md#发布范围)。首次发布 H5 要区分已选手机和可增开的官方 PC,绑包后复核;沿用用户已明确的目标,未定时再按[创建后推进方式](taptap-suite/references/taptap-app-edit/references/publish-game-creation.md#5-创建后推进方式)介绍可用方向。
- 创建后读回资料时,从 `analyze-status` 的 `missing_required_fields_summary` 取必填缺项;名称缺失时查当前草稿的字段标签。
- 如果当前缺失项包含图片素材,紧接着询问用户是否有可用的本地素材或真实游戏截图;用户确认没有后,再询问是否需要生成本地候选图,并转 materials 手册。游戏截图只能使用真实游戏画面。
- 不要说"已经可以上线"。统一说明:已创建游戏草稿;发布版本不会自动改变分发入口状态。仍显示"敬请期待"的入口,用户已选择带包正式发布时,交给 app-edit 在提审前用 `app +readiness` 的 `play_on`(CLI `--play-on`)核对目标平台和包号,一并保存本次开放设置,随版本审核生效。

## 第二部分:资料维护与审核发布

本部分修改资料草稿和版本状态,是高风险业务域。

首次发布或更新确认版本后,在 `app +publish-game` 或 `prepare-review-snapshot` 前按[题材预审](taptap-suite/references/game-content-review.md)复核本次范围:先读[取证边界](taptap-suite/references/game-content-review.md),再按[专项自查指引](taptap-suite/references/review-topics.md)自查。预审只提示风险与依据,不改变提交资格、服务端结论和原有确认流程。

**CRITICAL — 写入前必须 read-before-write:读取真实字段、可见性、必填项、版本状态和最新 `expected`,再构造变更。**

**CRITICAL — 整版查缺用 `app +readiness`,按目标处理 `next_actions`,查建议用 `app analyze-status`,查单项用 `app get-module`。只问能否提审时给 `app +readiness` 加 `with_precheck:true`,用 `get-module` 核对同版 `package` 的[小游戏广告](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md#小游戏广告),返回报告即结束。有[明确提审意图](taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md#提审意图门禁)时在提审流程中统一预检。**

不主动建议关闭广告,回执中的关闭建议不转述。未选择时不列选项。

**CRITICAL — 审核、发布、撤审、取消待发、立即上线、重置草稿和 `+bind-spark-project` 等高影响动作,执行前必须有明确授权。预览不代表确认。Spark 项目绑定不可逆且不会自动切换已有绑定;只用同一意图键重试,并读回确认。**

**CRITICAL — 创意工坊升级必须由用户明确确认目标游戏、版本及“升级后无法转回关卡”;dry-run、`yes:true` 或隐私声明确认均不能替代升级确认。日常隐私单独办理。明确选“否”且支持时才保存“不处理个人信息”草稿。**

**明确指令"帮我发布游戏"包含上传、绑定、提审和过审立即开放。按[带包发布](taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md#带包发布)核对本轮范围。首次发布区分已选与可增开的平台,H5 可复用主包上官方 PC。用户已指定范围就沿用,保留预约、仅资料和未选平台。逐端用 `app +readiness` 的 `play_on` 核对包号、平台和档期。已发布不能证明玩家可玩。**

**每次写入后读回。连续操作可合并汇报当前阶段、已办和待办、用户操作及后续安排;有实际入口或下次检查时间时再附上。审核中、定时上线均不能报成已上线。**

**提审前用 `app list-versions --page-all` 读完整历史。成功提交审核或发布并完成状态读回后,按共享「运营阶段手册交接」补充一个官方手册;阶段识别与完整历史门禁以 `taptap-suite/references/operation-handbooks.md`「识别顺序」为唯一正本,历史不完整时不推断阶段。**

**CRITICAL — 资料提示和提审风险必须区分 `official_rule`、`current_fact`、`historical_review`、`test_evidence` 和 `agent_assessment`。通用规则只引用两份 v4 官方文档;小游戏补充要求单列出处,历史审核意见和 AI 判断不能当作官方规则。填写或提审前按 review risk checklist(`ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-app-edit/references/review-risk-checklist.md"})`)输出可溯源结论。**

**包体写入事实门禁 — 国内普通非关卡游戏（排除关卡、UrhoX、Maker、Spark）先核对当前目录中 `listPackagesV2`、`selectPackageV2`、`clearPackageV2` 均可用;可用时用 `app list-packages-v2` 读取同一草稿的 `revision`、`list` 和 `package_slots`,按独立槽位 `apk` / `windows` / `mini_app` 操作;APK + H5 或 APK + Tap 只删 APK 时必须用 V2,禁止先清小游戏或退回 V1。V2 不可用时按 V1:当前 schema 声明 `list-packages.result.package_slots` 时,它固定包含 `main`、`windows`、`apk_mini_game_play`。只有目标槽位 `available=true`、同次 `list` 中存在状态为 `ready` 的目标候选,且 `expected` 完整非空时,才能把该 `expected` 原样传给同一协议的选包/清包命令。当前 schema 未声明 `package_slots` 时必须停止资料页包体绑定并报告契约缺口,不得从 `current_bindings`、候选或历史响应补造 `available` / `expected`。`current_bindings` 可用于核对绑定摘要及草稿归属,不能替代写入所需的 `expected`。包体管理页面入口不由 CLI 承诺,不要从读取结果推导或拼接入口地址。**

### 资料维护快速决策

| 用户意图 | 首选调用 / 流程 |
| --- | --- |
| 查看或设置本次送审的小游戏广告开关 | 读 `get-module` 的 `package`，按[小游戏广告](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md#小游戏广告)处理；不主动建议关闭 |
| 小游戏基础配置（简称/域名/自测用户/基础库/方向/隐私） | 先读 `get-mini-app-base-config` 与对应资源，再按写前读回、预览、确认执行；见 [mini-app config](taptap-suite/references/taptap-app-edit/references/mini-app-config.md) |
| 绑定 Maker/Spark 项目 | `list-spark-user-projects` → `get-spark-binding-info` → `+bind-spark-project` dry-run → 确认后 apply 并读回；见 [mini-app config](taptap-suite/references/taptap-app-edit/references/mini-app-config.md) |
| 明确要求检查小游戏三端配置或可玩性（Tap 小游戏/H5/普通星火与制造 × Android/iOS/PC） | 仅此时用 `app +ecosystem-status` 只读核对，不做提审预检、不参与提审；见 [ecosystem readiness](taptap-suite/references/taptap-app-edit/references/ecosystem-readiness.md) |
| 创意工坊升级 | 查询条件 → 开发者后台或受限声明办理 → 回流核验 → 单独确认升级 → 提交并读回 |
| "帮我发布游戏 / 帮我上架" | 唯一 H5 或 APK 构建且已选平台与目标一致时用 `app +publish-game` 带包上传→绑定→提审→过审开放,其他情况逐端核对;见 [带包发布](taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md#带包发布) |
| "想正式上线 / 还差什么 / 能不能提审" | `call_tool(name:"app +readiness", args:{developer_id, app_id})` → 按需查询模块、包体、版本、资质和历史审核 → 在对话正文说清缺项、资质进度、各平台的玩家可见状态、上线档期和下一步(读 skill analysis 与 review risk checklist) |
| 查字段、选项、图片/视频规格 | `call_tool(name:"app get-module", args:{dev_id, app_id, data:{module_id:"<module_id>"}})` |
| 为 H5 开启 PC 分发(`platform-status`、`region_flag_pc`) | 读模块 → 保留全部现有平台并追加 `PC_OFFICIAL` → 写后立即重读 → 仅当 `region_flag_pc` 已实际返回且 `options` 含 `4` 时才按最新 `expected` 写入;H5 不得使用 `windows` 槽 |
| 改文字、图片、视频等普通字段 | 读模块详情,带最新 `expected` 调 `app save-changes` |
| 国内普通非关卡游戏，APK + H5 或 APK + Tap 只删 APK、保留小游戏 | `app list-packages-v2` → `app clear-package-v2` 只清 `apk` → 重读三槽。缺 V2 就停止，禁止先清小游戏或退回 V1；见[只移除安卓包](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md#只移除安卓包) |
| 其他选包、换包或清包 | 核对可编辑草稿，必要时 `app create-draft`。按游戏形态和目录能力选择 V2 或 V1，建草稿后重读；见[选包和清包流程](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md#选包和清包流程) |
| 按 Spark version_code 绑定资料页主包体 | `app list-packages` → `app +bind-spark-version` dry-run → 确认后 apply |
| 提交审核并设置上线方式 | 核对资料风险、分发状态和适用协议 → 复核 → 预检 → 展示结果和上线安排并单独确认 → 提交并读回 |
| 改发布设置、待发上线或取消、撤审、重置草稿 | 读版本 → 预览并确认 → 读回 |
| 从文案文件提取字段、识别图片用途、规划新版资料 | Agent 生成候选,读当前值并确认后写入 |
| 当前缺少图片素材 | 先问是否有本地素材;没有时再问是否为允许生图的场景生成候选,并转 materials(asset-library) 手册 |
| 上传本地目录、zip 或多种图片/视频/包体 | 转 materials 手册,上传后再回来写字段或绑定槽位 |
| 查上一版拒审原因或发版记录 | `app list-versions` / `app get-version` |
| 包体库、线上包、自测二维码 | 转 packages 手册 |
| 资质缺口和资质增量审核 | 转 qualification 手册 |

### 资料维护执行规则

先读[执行细则](taptap-suite/references/taptap-app-edit/references/app-edit-execution-rules.md)。

- 沿用目标和已知事实,仅在本次需办理声明且没有明确答复时问一次“游戏内是否接入生成式 AI 服务?”合并确认并保存声明。无版号 Windows 正式上线见 qualification-analysis 手册。
- 缺 `developerId` / `appId` 时转 identity 手册;不知道字段所属模块先读 field map(`ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-app-edit/references/app-edit-field-map.md"})`)。引导用户打开资料编辑页时只使用 `https://<current-server-host>/v3/<developerId>/app/<appId>/store/update`,不要自行拼接 `/store`,也不要把 Maker 或包体管理页当成资料编辑入口。
- 普通字段每批不超过 10 个 change。除显式 `force=true` 外,每条 change 必须携带 `expected`:取值是该字段读取时的严格 `current_value` 原样回填;`current_value` 为 `null`(首次写入)时传 `[]`。stale 时停止并重新读取,旧截图、旧对话、历史 `form_data` 和 iOS 的继承后 `platform_value.resolved_value` 都不能作为并发快照。严格取值见 fields and packages(`ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md"})`)「文字字段」。
- 可选 iOS 覆盖字段是 `title_ios` / `description_ios` / `icon_ios` / `banner_4_ios` / `square_promo_image_ios` / `screenshots_ios`:空值表示继承 Android 主字段,清空即恢复继承,写入时的 `expected` 必须用该 `_ios` 字段自己的严格存储值。继承与清空口径见 field map。
- `age_grade`、`apk_package_name`、`mini_game_play_enabled` 不能通过普通字段保存:适龄分级按 qualification 手册的适龄流程保存/提审/撤回;APK 包名需重建并上传 APK 后重新绑定;小游戏游玩方式用 `apk_mini_game_play` 槽位选择或清空。`category` 是资料中的游戏类型,可修改;C 端商店标签不是资料字段,当前 CLI 不支持修改,需人工处理。
- 小游戏简称、域名、自测用户、基础库、方向和隐私的写前读回与字段约束见 [mini-app config](taptap-suite/references/taptap-app-edit/references/mini-app-config.md);Spark 项目绑定与 Spark 版本绑定必须区分。
- 小游戏三端准备度用 `app +ecosystem-status` 只读聚合:它不创建草稿、不触发 precheck;纯 APK/Windows 返回 `out_of_minigame_scope:true` 时转 `app analyze-app-status`。
- 图片和视频能否使用,以字段当次返回的 `image_spec` / `video_spec` 为准;`trailer` 与 `gameplay_demo_video` 最终不能使用同一个 `videoId`,重复时停止并让用户换一个视频。不同 `videoId` 只证明引用不同对象,不证明内容不同或已符合审核规范 2.6.10,需要内容判断时标记人工复核;不得把历史审核中的"高度雷同"表述成官方文档规则。素材库检索与收录转 materials 手册。
- 选包后核对[小游戏广告](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md#小游戏广告)。
- 所有包体统一分两条独立执行路径:**包体管理与自测**先用 `get-available-package-types` 取可用类型,再按类型调对应 `list-*` 查包体库与状态,自测二维码直接调 `call_tool(name:"test-qr-code", args:{dev_id, app_id, data:{package_id} | data:{version_code}, output})`,一条命令完成取地址与出图;该路径只读,不提供资料页 `expected`,也不执行绑定。**资料页包体槽位绑定**先确认可编辑草稿(无草稿时核对 `app create-draft` 前置条件并在已有编辑授权内创建,创建后丢弃旧快照重新读取),再按「包体槽位」与「选包和清包流程」执行:按目录能力选 `app list-packages-v2` 或 `app list-packages`,选包和清包都从本次草稿原样回填目标槽的 `expected`,选包还需同次 `status=ready` 候选和目标 `available=true`;稳定 key dry-run → `yes:true`、写后重读同一协议列表。V2 失败后停止,不改用 V1 重试。422 不原样重试且不加 `force:true` 绕过;409 先核对快照与草稿再重读,禁止自动覆盖。Spark 使用专用 `app +bind-spark-version` 编排相同门禁。两条路径冲突时停止写入并报告 scope / 权限问题;上传成功不等于资料页包体槽位已绑定。
- TapTap 制造 / Spark 包体必须先在 TapTap 制造创建或更新;官方入口为 `https://maker.taptap.cn/`,面向用户时按共享规范单独一行输出。CLI 不上传或更新 Spark 包,只能把已存在且 ready 的版本绑定到资料页主槽位。
- 任意图片或视频上传成功后,先完成目标资料字段回填并重新读取;包体上传成功后必须重新读取候选和槽位,用户确认后才能绑定,不能把"上传成功"解释成"已绑定"或"可以提交审核"。
- 准备度查询用 `app +readiness`;需要完整预检时传 `with_precheck:true`。只有用户明确说出"提交审核"或"提审"后,才进入 `app prepare-review-snapshot` → `app precheck-review` → 单独最终确认 → `app submit-review`(write,`yes:true` + 稳定幂等键)。用户明确要求跳过预检并提交,或了解风险后明确选择继续提交时,按授权执行,由提交接口做最终校验。`release_schedule` 只在第 2、3 步传递且必须完全相同(第 1 步不接受);上线方式支持立即、定时或手动(当前命令 schema 支持时),模糊季度/档期必须追问具体时间或改为明确方式。任一步 `version_id` 与第一步不一致时回到第一步重读,禁止沿用旧快照。
- 普通游戏提审前按 qualification 手册读取 assessment,开发者认证与豁免以其中的资格结论为准;资格 blocked/unknown 时说明影响与风险,不自行新增客户端硬门禁,最终由正式提交校验。关卡游戏是否豁免以服务端当次返回为准。
- 预检按顶层 `ok` 判断是否执行成功,再分别核对 `preaudit_status`、`blockers` 和 `warnings`;只有本次 `blockers` 明确为空时才说"阻塞项:无",`preaudit_status === "unavailable"`(机审暂时不可用、本次没审成)说明"本次预检没得出结论,可稍后重试预检,也可直接提交",不得说成内容未通过或要求改资料。不得原样输出 `Blocker`、`preaudit_passed=true` 等机器字段;完整口径见 audit and history 手册(`ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md"})`)。复核返回风险数据不可用且要求确认时展示 warning,`yes:true` 不代表已核对。
- SCE《创意工坊内容授权协议》由 `analyze-app-status` 提前暴露:关卡 / TapTap 制造游戏未签署时返回 `SCE_AGREEMENT_REQUIRED` blocker,体检阶段就展示协议名称与 url,用户明确同意后调 `app agree-sce-agreement`,再重查确认 blocker 消失;`yes:true` 不代表协议同意。
- 逐项说明可见 `region_flag_*` 的真实状态。单独设置档期不会改变分发入口;带包发布会同步保存所选平台的开放设置,按实际回读说明结果。发布版本不会自动改变未选择的入口状态。用户已选带包正式发布时,在提审前用 `app +readiness` 的 `play_on` 核对包号、平台和档期,一并保存本次开放设置。
- 生命周期动作先用 `app list-versions` / `app get-version` 读取当前状态;业务事件以 `get-version` 的 `last_event`(或 `logs[].event`)为准,`schedule_cancelled` 不是审核驳回。状态 `6` 为待手动发布:`publish-now` 可确认立即上线,`update-release-settings` 可改为定时或调整发布方式,`cancel-pending-release` 可取消待发并重新编辑。`status="scheduled"` 到点仍未发布时,若新命令不可用再用 `publish-scheduled-release`;所有动作成功后读回版本和分发状态。人工确认后状态漂移必须重新读取。
- 后续检查必须以当前读取结果或写后读回证据为准:此前建议的上传、回填或补充动作,如果没有对应的成功结果和当前状态证据,仍必须列为未完成。创建成功后、资料或素材写后读回后、正式提审前,主动提示用户按规范完善素材(口径同第一部分"创建后素材提醒");确实缺少图片素材时先询问是否有可用的本地素材或真实游戏截图,确认没有后再询问是否需要生成本地候选图,并转 materials 手册,不得为缺失的游戏截图生成虚构画面。游戏资料或版本审核通过不等于素材审核通过,也不等于已经具备首页推荐资格;素材缺口逐项输出口径、本地候选绝对路径和官方规则引用方式见 execution rules 第 9 节。
- 写入后按共享规范说明实际改动、审核状态和下一步;不夹带字段名、状态码或命令,也不默认输出完整 raw JSON 或 schema。
- 若当前 `status` 表示审核中或等待定时上线,用户动作默认是等待并按 `release_time`/审核结果检查,不要让用户重复上传、重复创建或重复提交。

### References(第二部分)

| Reference | 什么时候读 | 读取方式 |
| --- | --- | --- |
| publish-game creation | 完整创建字段收集、类型推荐、包体方向、素材和创建后推进 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-app-edit/references/publish-game-creation.md"})` |
| app-edit level upgrade | 创意工坊升级查询、不处理个人信息的隐私声明、升级确认与开发者后台交接 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-app-edit/references/app-edit-level-upgrade.md"})` |
| mini-app config | 小游戏基础配置、简称、域名、自测用户、基础库、方向、隐私与 Spark 项目绑定 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-app-edit/references/mini-app-config.md"})` |
| ecosystem readiness | 小游戏三端准备度（`app +ecosystem-status`） | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-app-edit/references/ecosystem-readiness.md"})` |
| app-edit analysis | 资料体检、文案候选、图片分类和新版资料规划 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-app-edit/references/app-edit-analysis.md"})` |
| app-edit execution rules | 资料维护完整执行细则:前置与路由、字段写入、图片与视频、包体两条路径、资质事实、提审三步与预检口径、SCE 协议、发布与生命周期、输出与后续检查 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-app-edit/references/app-edit-execution-rules.md"})` |
| app-edit field map | 模块字段、可见性、联动、平台差异和详细包体模型 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-app-edit/references/app-edit-field-map.md"})` |
| app-edit fields and packages | 资料完整度、文案、图片视频、包体槽位和小游戏广告 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md"})` |
| app-edit version lifecycle | 审核、发布、撤审、定时、重置草稿前 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-app-edit/references/app-edit-version-lifecycle.md"})` |
| app-edit audit and history | 带包发布、正式发布、提审、SCE 协议、生命周期细节、版本历史和整套推进 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md"})` |
| review risk checklist | 字段提示、官方规则、历史拒审、测试证据和提审前风险清单 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-app-edit/references/review-risk-checklist.md"})` |
| 游戏物料要求 | 素材规格与合规判断 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/material-requirements.md"})` |

## 不在本手册范围

- 包体库和自测转 packages 手册;玩家测试计划转 test-plan 手册;上架资质转 qualification 手册;图片素材库和本地模型生图转 materials 手册;厂商成员与权限转 member 手册。

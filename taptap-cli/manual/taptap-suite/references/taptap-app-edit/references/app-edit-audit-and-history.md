# App Edit Audit And History

## 内容导航

- 提交审核
- 字段回退（F）
- 版本生命周期：撤审 / 取消待发 / 改发布设置 / 确认上线 / 重置 / 恢复（G）
- 版本历史回溯（H）
- 整套推进：更新版本 / 补齐资料 / 帮我处理这一版（I）

### 提交审核

提审是不可逆的敏感操作（过审后游戏可能按选择的上线方式发布）。

#### 查看整版准备情况

用 `call_tool(name:"app +readiness", args:{developer_id:"<developerId>", app_id:"<appId>"})` 查看当前资料版本。结合发布目标和 `next_actions` 核对[资料与包体](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md)及[必需资质](taptap-suite/references/taptap-qualification/references/qualification-lifecycle.md#保存与跨端接续)。先收齐需要开发者准备或决定的内容，只问尚未明确的部分。绑包或调整分发后快速回读同版草稿，处理新增要求。需要完整预检时加 `with_precheck:true`；有本次拟用的档期时同时传 `release_schedule:"{\"kind\":\"immediate\"}"`。线上生效材料、本次申请、版本审核各自核对。

完整预检还要用 `get-module` 读取 `package`，按[小游戏广告](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md#小游戏广告)核对同一份资料，已有草稿也要检查。同次预检已读取同版包体模块时直接复用。仅预检时不追问、不保存、不提审。适用时报告「小游戏广告：开启」「小游戏广告：关闭」或「小游戏广告：未选择」。预检不列可选值。快查的 `review_miniapp_ad` 和预检的 `MINIAPP_AD_DISABLED` 是同一提醒，合并说明一次“本版「小游戏广告」开关已关闭，正式版将无法播放广告。”未选择时说明缺项和实际阻塞原因，保留其他阻塞项、风险、协议和上线安排。

Windows 资料页另有必填配置时，分别列出预检查到的缺项和资料页补查到的配置。提交阻塞数沿用服务端本次预检。

回答“能不能提审”时，若 `submission.can_submit` 为 `null`，用 `submission.unconfirmed_reason.message` 解释本次缺少的检查，并给出 `next_actions` 中对应的操作。例如只做过快速检查的草稿，可在原调用上加 `with_precheck:true`。完整预检已返回且没有提交阻塞时，即使宣传图预审未通过，也可发起审核，仍应转述具体修改意见。

宣传图的预审意见对应具体素材，`banner_4` 是横版宣传图，`square_promo_image` 是方形宣传图。隐私声明的 `effective_state=no_processing` 表示当前生效的声明为“不处理个人信息”；本次申请的审核结果以 `review_state` 为准。

逐条按 `submission.advisories[].category` 说明提醒来自哪里，保留原意见和涉及的字段。默认图标归素材，宣传图的本轮预审意见归内容预审，历史版本驳回意见归版本审核。资质提醒和厂商提审资格分别展示。遇到其他类别时转述原文。面向用户使用中文类别和材料名称。`review.mode` 汇总必填资质的进度，内容预审结果另见 `review.preaudit`。

脚本可使用 `json:true`、`fail_on_blocker:true`、`blocker_exit_code:12`。确认存在整版提交阻塞时，标准输出给出完整报告，进程退出码为 12。参数错误退出码为 2，原因在标准错误。旧脚本单用 `fail_on_blocker:true` 时，资料阻塞仍返回 2，可检查标准输出的 `ok` 和 `data.submission.blockers`。只有预审提醒、版本已在审核或资料查询不完整时，按实际状态报告。

阻塞明细中的必填字段名称取自同一资料修订。面向用户列出缺项和报告给出的办理入口。遇到资质是否必填待确认时，先核对资质事实。上线安排与各平台分发设置分别说明，按 `release.platform_status` 中已确认的标签复述“敬请期待”“正式上线”等当前配置。平台读取失败或标签只查到一部分时，说明哪些平台已知；最终发布资格按可核实的结果回答。

例如，自查发现四个资料字段未填、主包体未选，另有三项资质待办时，先列出四个缺项和要选的主包体，再说明三项资质各自的审核进度。只有本次检查明确阻止整版提交的事项才计入阻塞。提供多个办理入口时，在每个地址前写明页面名称和要完成的动作。

#### 提审意图门禁

“上传包体”“补资料”“绑定包体”“查询准备度”“处理这个版本”“更新版本”“发新版”按用户请求推进准备工作；“正式上线”或创建时选择“正式上线”只描述目标方向，先报告准备状态和可选的提审动作。用户明确说“帮我发布游戏 / 把这个游戏发布到 TapTap / 帮我上架”时按下方[带包发布](#带包发布)执行。仅上传、补资料、绑定、查询准备度或完整预检时，完成指定动作即停。

#### 发布范围

- 对照 `release.platform_status.app_platforms` 的 `current_value` 与 `options`，区分已选平台、可增开的入口和各端实际开放状态。字段不全、要改平台或首包绑定后，用 `app get-module` 读同版 `platform-status` 核对。首包前选项可能变化，不能据此承诺可发布或排除 iOS。
- 首次发布且范围未定时，把与本次包匹配的选择并入发布确认。例如已选手机且官方 PC 可选时，可问“当前已选 Android、iOS。还可复用 H5 包增开官方 PC，需核对竖版封面。本次只发手机，还是手机和 PC 一起发？” H5 不提供 Steam。已有明确范围就沿用，不自动扩端，未选平台不算本次缺项。
- 快捷发布按绑定后的包体和已选平台确定范围。H5 单包核对手机和官方 PC，APK 单包只核对 Android。双包在手机端核对 Android 的 APK 和 iOS 的 H5，V2 的 Windows 槽为空时可将已选官方 PC 纳入 H5 发布范围。已有 EXE 时保留原 Windows 分发。提审提交整版草稿，保留其他入口。若用户限制了平台，而另一已开放端共用本次要换的主包，先说明影响并确认范围。首包绑定后才可确定范围、需增开平台、限制目标、保留某端预约或同时处理独立 Windows 包时，直接走[逐端发布](#正式发布)，避免提前提交。有额外包时按[包体类型边界](taptap-suite/references/package-type-boundary.md)核对用途。

#### 带包发布

“帮我发布游戏”“把这个游戏发布到 TapTap”“帮我上架”表示现在执行带包提审并在过审后立即开放。优先按本节执行。用户已经授权本次发布，无需再要求说“提审”、选同一个包或审核后再发布。只问怎么发布、准备上线、检查、只上传、仅资料、自测、预约、定时或手动发布均不适用。

- 从项目绑定和本次构建记录确认厂商、游戏和唯一可交付产物。使用本轮实际生成的 H5 构建目录、ZIP 或 APK。不要按时间挑包，不上传源码目录。已有本次上传回执则直接沿用包号，按下方正式发布流程绑定和预检，禁止重传。目标不明确、存在多个候选或缺必填内容时，一次列出实际缺项。
- 核对同一游戏的 `app +readiness` 和发布历史。仅在确认无草稿、无在审和待发版本且需要新版本时，用 `app create-draft` 预览并用同一意图键执行，随后重读。保留预约、手动和定时选择。
- 按[发布范围](#发布范围)核对目标端，从构建配置获取 H5 方向，说明游戏、构建、预检提醒和过审后果。H5 在执行前按[包体设置](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md)处理 `review_miniapp_ad` 提醒；未选择时用已确认的 `miniapp_ad` 选项（`"on"` 或 `"off"`），修改已有选择需先用 `app save-changes` 保存并核对。预览仅检查本地构建和参数，不查草稿或模拟预检。仅在快捷发布覆盖范围与授权一致时先预览，再以相同参数将 `dry_run:true` 换成 `yes:true` 执行。将占位符替换为实际值。`draft_id` 取 `app.version_id` 数字字符串。APK 使用 `kind:"apk"` 并移除方向参数。单独签约和额外风险确认不在授权内。

```text
call_tool(name:"app +publish-game", args:{
  _positional:["<build>"], developer_id:"<developerId>", app_id:"<appId>",
  draft_id:"<draftId>", kind:"h5", screen_orientation:"<orientation>",
  idempotency_key:"<intentKey>", dry_run:true
})
```

- 每次只上传一个构建。命令按上传回执绑定对应槽位，保留另一包，保存开放状态，在预检和提审前核对两个版本。合并说明 `next_actions`、`precheck.blockers`、`precheck.advisories` 和 `review_warnings`，保留各自来源。
- `status=preaudit_confirmation_required` 时内容预审未通过，尚未提交。展示 `PREAUDIT` 原因，询问修改还是继续。确认继续后沿用已绑定的包和草稿，按[提审流程](#提审流程)复核并单独提审，不重跑 `+publish-game`。
- `status=blocked` 或 `not_confirmed` 时尚未提交。即使退出码为 12，包也可能已绑定。按回执的草稿和包号读回，已绑定就从补缺或核实预检继续，再走[提审流程](#提审流程)。同一产物不重传。写入结果不明先查同版记录、包体库和草稿绑定，不重发。
- `reviewing` 表示已提交，后续用 `app get-version` 查返回的 `version`。仅 `status=online` 且 `readback=confirmed` 可以报告该版本已上线。玩家实际启动版本单独核对。
- 仅上传、补资料、绑定、查询准备度或完整预检时，完成指定动作即停。单独提审按下方提审流程执行。

#### 提审流程

默认流程为 `prepare-review-snapshot` → `precheck-review` → 单独最终确认 → `submit-review --idempotency-key <submit-key> --yes`。已有本次明确提审授权时核对范围和风险是否变化，只补充确认变化的部分。三步使用同一游戏 scope。执行预检时，第 2、3 步的 `release_schedule` 必须完全相同。第 1 步只接受 scope（`additionalProperties: false`）。用 `version_id` 校验后两步与第 1 步为同一版本，`revision` 只在第 1 步返回，用于记录。

当前 metadata 把前两步标为 `read`，无需 `--yes` 与幂等键。`submit-review` 是写入，需要稳定幂等键与 `--yes`。`--dry-run` 只生成 HTTP 请求预览，获取复核和预审结果需实际执行对应只读命令。CLI 沿用服务端的风险分类。

#### 提审前检查

提审时用本轮相同协议的 `list-packages-v2` 或 `list-packages` 记录本次包体，按[小游戏广告](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md#小游戏广告)核对适用的广告选择，再复核和预检。即使用户跳过预检，`--yes` 也不能代替广告选择。

《创意工坊内容授权协议》由 `app analyze-status` 提前暴露，**不要在 precheck 时才处理**：

- 关卡 / TapTap 制造游戏（`isLevel || isTapMaker`）未签署时，`app analyze-status` 返回 `SCE_AGREEMENT_REQUIRED` blocker（含协议 url）。体检阶段就要引导签约，不要等到提审卡控。
- 展示协议：名称《创意工坊内容授权协议》，url `https://www.taptap.cn/doc/ugcgame-agreement`。
- 用户在当前对话明确同意后，调 `call_tool(name:"app agree-sce-agreement", args:{app_id:"<appId>", developer_id:"<developerId>", yes:true})` 签署，再重查 `app analyze-status` 确认 blocker 消失。
- 用户不愿用 CLI 签时，给协议 url 引导去开发者后台签约，签完回来重查。
- 继续提审的授权和 `--yes` 只覆盖各自的执行动作。签署前必须取得用户对协议的明确同意。
- 签署失败或协议状态无法确认时停止，不继续调用提审；向用户说明工具返回的错误。
- `submit-review` 仍会做最终卡控（未签署 → 拒绝提交）；签约后该卡控自动通过。

#### 正式发布

用户明确要求带包正式发布（含过审后立即发布），把本轮包、目标平台和生效方式作为同一个发布选择。用户只想上传、自测、仅展示资料、开放预约，或查询现状时不改平台。不要把旧草稿的默认档期当成用户指令。授权提审和协议签署仍遵循本页门禁。

1. 先[查看整版准备情况](#查看整版准备情况)，核对可编辑版本，沿用指定包或本次上传回执。只有本地文件时，按 `taptap-materials` 上传，再按[包体绑定](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md)绑定。绑定后立即核对同版[小游戏广告](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md#小游戏广告)，读回包号和平台选项后按[发布范围](#发布范围)补确认未定目标。H5 增开官方 PC 见下节。
2. 仅对本次需要开放的包体入口运行 `call_tool(name:"app +readiness", args:{developer_id:"<developerId>", app_id:"<appId>", play_on:["android","ios"]})`，替换为实际目标（android、ios、pc）。按 `release.play_targets` 核对类型、包号和状态。App Store、Steam 跳转、应用拉起按[对应字段](taptap-suite/references/taptap-app-edit/references/app-edit-field-map.md)和正式预检核对，不传给 `play_on`。合并说明包体、资料、资质缺口及影响的平台。未选入口不改值。
3. 对 `change_required`，把每个 `change` 原样放入同一份 `{"changes":[...]}`，用 `app save-changes` 传 `dry_run:true` 预览。一次说明本次包号、哪些平台会从敬请期待变成正式上线、哪些不变及发布时机。沿用用户对明确目标已有的授权，按照保存规则使用同一幂等键写入，禁止 force。已配置的入口不重复写，预约不自动改。工具仅做预览，未保存前不可宣称已生效。
4. 保存后用 `+readiness --play-on` 读回同版草稿、包号和各端状态。传入的包体目标都须为 `configured`，有漂移或缺项先处理，不丢弃任何目标端。正式提审按下方步骤先复核快照，再按本次档期统一预检，无需在此额外跑 `with_precheck:true`。手动发布保留确认，定时按指定时刻，立即发布无需过审后再操作。
5. 按同一轮和同一包核对包体与资料。游戏文字可供审核人员按需查看，提取到文字不会单独触发人工审核。不要要求开发者重复提交文本或报告。只有实际审核结果明确拒绝时，才列出对应原因。标敏、无 APK 或未开 PC 都不能作为文本被拒的依据。

#### H5 开通 PC 分发入口

V2 无 EXE 时复用 `mini_app` 的 H5 版本，独立 Windows 包按原规则处理。正式开放需要单独设置分发状态，首次开启时核对 Windows 素材中的竖版游戏封面 `cover_vertical`，以本次实际要求为准。

1. 读取 `platform-status`。若 `app_platforms.current_value` 尚无 `PC_OFFICIAL`，先确认平台可编辑且 `options` 包含该值，再保留 `current_value` 的全部平台并追加 `PC_OFFICIAL`；不得替换成仅 PC，也不得加入 `PC_STEAM`。按普通字段流程 dry-run、确认、写入并立即重读。
2. 以最新模块为准。仅添加平台时保持原分发状态。用户要求正式开放、`region_flag_pc` 可见且 `options` 含 `4` 时，按上节用 `--play-on pc` 核对。已开放不重写，预约须先明确同意结束。由敬请期待改为开放时，用本次 `current_value` 作 `expected`，预览并保存 `region_flag_pc=4`，随后读回。
3. 不把 `app_platforms` 与尚不可见的 `region_flag_pc` 放在同一批写入，不硬编码 `4`；任一步返回的字段或 options 不符合上述条件都停止并报告。H5 版本保留在原槽，不绑定到 Windows 槽。若预检仍要求 H5 提供 Windows 包，报告契约冲突并交接核查，不通过上传其它包体绕过。

#### 平台与包体冲突

普通 APK 形态的可编辑草稿中，仅当一条 `VALIDATION_ERROR` 的 `field_ids` 恰好是表中同一行的两个字段（顺序不限）时，按该行说明冲突。两条错误可分别命中两行。其他错误按原文说明。提交接口按草稿校验，冲突未解决时返回 422，不会自动过滤包体。

| 字段组合 | 保留包体 | 保持平台不变 |
| --- | --- | --- |
| `app_platforms` 和 `package` | 补选手机平台 `MOBILE` | 确认后解绑 `main` 槽的 APK，同时会移除关联的 Tap 小游戏游玩方式 |
| `app_platforms` 和 `pc_package_id` | 补选电脑端官方下载 `PC_OFFICIAL`，正式包和预下载包都可保留 | 移除冲突的 Windows 正式包（含分支包）和预下载包 |

先确认用户要保留哪些平台和包体。补选平台时保留 `platform-status` 中已有的 `app_platforms` 值。解绑前说明影响并取得确认，按[包体槽位](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md#包体槽位)操作。每次写入后读回，处理完再自查。

若保持平台不变，首次解绑前先核实两类 Windows 包及各自的处理权限。用 `list-packages` 核对同一草稿的 `package_slots.windows.expected`。CLI 无法查询或解绑预下载包，需在支持该操作的入口核实。任一绑定或处理条件无法确认时，保留草稿并说明缺少的依据。

两类包都需移除时，先处理预下载包，再重读正式包槽位，核对与已确认的绑定一致后使用最新 `expected` 解绑。任一步失败或结果不明时，停止写入，分别读回两类绑定，说明已完成和待处理项。仅对仍有冲突的绑定重新核对和预览。

#### 步骤 ① `prepare-review-snapshot`

进入步骤 ① 前，先按 [review risk checklist](taptap-suite/references/taptap-app-edit/references/review-risk-checklist.md) 输出本地风险清单，分开列出官方规则、当前事实、历史审核、测试证据和无法验证项；其中**资质确认**转 qualification 手册（见其「提审前资质确认」执行规则）。该清单不替代服务端 blocker，也不能把历史拒审写成官方规则。

读取 `release-settings` 的可用选项，再确定本次上线方式。立即用 `{"kind":"immediate"}`，精确定时用 `{"kind":"scheduled_exact","release_time":<Unix秒>}`，手动用 `{"kind":"manual"}`，取得发布资格后由开发者确认上线。沿用草稿设置时可省略。需要传入时，把该值放入 `review-release.json` 的 `release_schedule` 字段，从步骤 ② 开始使用该文件。

- 用 `prepare-review-snapshot` 返回的 `changes` 和 `warnings` 向用户复核资料、包体、资质和风险提示。若 `changes` 为空，仍按本次写入回执和字段读回说明已确认的修改。区分未填写与不适用。
- 合并展示本地风险清单与服务端结果时保留来源；服务端结果优先，不能静默删除其 blocker 或 warning。
- `prepare-review-snapshot` 返回的 `warnings` 非空时，展示尚无法确认的风险事实，让用户自行核对，未核实的风险标记为待核实。
- 原样保存本次返回的 `version_id` 和 `revision`。后续两步用 `version_id` 校验复核对象，`revision` 用于记录。（`preaudit_passed` / `blockers` 属于步骤 ② 的返回。）

#### 步骤 ② `precheck-review`

传入步骤 ① 确定的 `release_schedule`。沿用草稿设置且未填写该字段时省略 `--data`。

预检的 `blockers` 或保存、提交时的业务错误涉及小游戏广告时，按返回的原因码或说明处理。不主动建议关闭广告，不列出关闭选项。先解决对应问题，再重新复核。CLI 自动预检仅提供提示，最终由提交接口校验。

| 原因码 | 下一步 |
| --- | --- |
| `MINIAPP_AD_CHOICE_REQUIRED` | 重读包体模块。未选择且允许开启时，按[小游戏广告](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md#小游戏广告)指引处理。不可用或查询失败时按下两项提示。 |
| `MINIAPP_AD_UNAVAILABLE` | 暂无法开启小游戏广告，请前往开发者中心「广告变现」查看。无权限请联系厂商管理员。 |
| `MINIAPP_AD_STATUS_UNKNOWN` | 暂无法获取广告变现状态，请稍后重试。 |
| `MINIAPP_AD_GAME_NAME_REQUIRED` | 开启小游戏广告需进行前置广告备案，请修改为正式游戏名称后重新提审。 |

备案受理异常仅提示「暂无法提交前置广告备案，请稍后重试。」未经用户明确选择，不改开关，不重复提交。

##### 预检结果口径

HTTP 200 只表示 HTTP 请求成功。以顶层 `ok` 判断预检是否执行成功，再分别核对机审结论、阻断项和风险提示。机审通过时仍按实际返回的阻断项处理。仅在 `blockers` 明确为空时才报告「阻塞项：无」，缺少该字段时报告阻断项待核实。

向用户展示预检结果时保留业务语义，不直接回显字段名或布尔值。正式预检通过（`preaudit_status === "passed"`）、且没有阻断项（`blockers` 为空）时，固定输出：

- 阻塞项：无
- 提交状态：可提交审核

`preaudit_status === "rejected"`（机审未通过）且本次 `blockers` 明确为空时，仍输出「阻塞项：无」「提交状态：可提交审核」，但**必须同时说明「内容预审未通过：不阻断提交，但提交后可能被审核驳回」**并逐项展示 `PREAUDIT` warnings——「可提交」与「机审未过」两者要同时说清，不能只报其一。

`preaudit_status === "unavailable"`（机审服务暂时不可用，本次没得出预审结论；此时 `preaudit_passed` 为 `false`）**既不是「未通过」，也不是阻断项**：告诉用户本次预检没跑成，并给出两个选项——稍后重试 `precheck-review`，或直接提交（提交后仍会走内容审核）；展示 `PREAUDIT_UNAVAILABLE` 时不得表述成「内容预审未通过」，也不得因此要求用户修改资料。若本次 `blockers` 非空，仍按阻断项处理。

取值不在上述三态内（未来新增或拼写异常）时按「没有结论」处理：既不当作 `passed`，也不当作阻断项。

响应缺少 `preaudit_status` 时，说明无法确认机审结论。

下表中询问是否继续的步骤仅用于已明确要求提审的场景。只做预检时解释机审结论、具体阻断原因和风险提示，省去内部字段。存在阻断项时不得声称可提交。用户未明确要求继续时，先处理阻断项。用户了解风险后明确要求继续时，说明服务端仍可能拒绝，按既有前置条件、当前 schema 和授权执行，由提交接口校验。Agent 不自行增加本地硬门禁。

资料体检返回的资质缺口（`QUALIFICATION_INCOMPLETE`）按建议性 warning 展示。具体门禁以本次预检和服务端提交结果为准，说明继续提审可能被驳回的风险，由用户明确选择是否继续。

| 返回 | 含义 | 处理 |
| --- | --- | --- |
| `blockers` 含[平台与包体冲突](#平台与包体冲突) | 当前草稿会被拒绝 | 列出全部阻断项，先核对要保留的平台和包体，不提供「强制提交」选项 |
| `blockers` 非空且无平台与包体冲突 | 存在阻断项 | 小游戏广告问题按上表处理。其他问题逐项展示原因和提交可能被拒绝的风险，询问是否「强制提交」，用户确认时允许进入步骤 ③ |
| `preaudit_status === "rejected"` | 机审未通过 | 展示 `PREAUDIT` warnings，说明「不阻断提交，但提交后可能被审核驳回」；询问是否继续 |
| `preaudit_status === "unavailable"` | 机审没跑成，没有结论 | 展示 `PREAUDIT_UNAVAILABLE`，说明「本次预检未得出结论，可稍后重试预检，也可直接提交（提交后仍会审核）」；不要求修改资料 |
| `MINIAPP_AD_DISABLED` | 本版「小游戏广告」开关已关闭，正式版将无法播放广告。不阻断提交 | 按[小游戏广告](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md#小游戏广告)随提审确认处理，无需单独确认继续提交 |
| 有其他 `warnings` | 有风险提示 | 展示 `warnings`，询问"是否继续提交？" |
| `preaudit_status === "passed"` 且 `blockers` 为空 | 可提交 | 核实最终提交授权 |
| `version_id` 与步骤 ① 不一致 | 复核后版本已变化 | 回到步骤 ①重新生成快照并复核，禁止沿用旧快照 |
| 顶层 `ok: false` | 工具失败 | 按 `error.type` / `error.subtype` 告知失败，停止；业务成功或状态读取当前 operation 已声明字段 |

#### 步骤 ③ `submit-review`

最终确认时展示版本、[各槽位的送审包体](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md)、各端过审后状态、适用的小游戏广告选择、风险和上线安排。提交前重新读取并核对。若内容有变，或已选择开启广告但条件不再满足，请用户重新确认。

展示步骤 ② 的结果并取得最终提交确认。用户了解全部风险后已明确同意按本次方案提交的，不重复询问。协议签署和资质提审独立授权。用户明确要求跳过预检并提交，或了解风险后明确选择继续提交时，按授权执行，由提交接口做最终校验。预检跳过、调用失败或缺少结论时，如实说明当前结论未确认。用户拒绝提交时停在当前阶段。

参数：

- 已执行步骤 ② 时复用其中的 `release_schedule`。跳过预检时按用户确认的上线方式填写，沿用草稿设置时可省略。精确定时的 `release_time` 必须是 Unix 秒。`version_id` 与第一步不一致时回到步骤 ①。
- 提审选择精确定时时，时间须晚于当前时间 6 小时。OpenAPI 在预检和提交时校验此条件。
- `submit-review` 的业务输入只有 `release_schedule`。若复核返回风险数据不可用且仍要求额外确认，展示尚无法核实的风险。当前 schema 缺少服务端要求的确认输入时，说明无法完成该确认并停止提交。`--yes` 只确认执行动作，不补造 flag、风险确认字段或协议凭证。

按模块返回的可用选项询问上线方式。**草稿已有受支持的上线方式设置时优先沿用，不要重复询问**（从 `release-settings` 模块读取当前 `release_schedule`）。

**用户说"今晚 10 点发布 / 帮我定到明早 9 点 / X 时间上线"**——把换算后的 `release_schedule={"kind":"scheduled_exact","release_time":<Unix秒>}` 从步骤 ② 开始传入两步，不要先提审通过再去单独设时间。用户说"2026 年 Q4 / 暑期 / 春节前后"这类非精确档期时，请补充具体时间，或从当前可用的其他上线方式中选择。

**相对时间表达必须先取精确时间再换算**：当用户说"5 小时后 / N 小时后 / 明早 9 点 / 今晚 10 点"等相对时间或仅含时分的表达时，使用本地系统时间（Asia/Shanghai）换算成 Unix 秒传给 `submit-review`；如果无法可靠取得当前时分秒，就要求用户给绝对时间。不要凭空估算时分。

取得最终提交确认后执行 `submit-review`。沿用草稿设置且未填写 `release_schedule` 时省略 `--data`。用提审前已核对的 `version` 调用 `app get-version`，核对详情中的数字版本 ID（`version_id`）与提审回执一致，再报告该版状态。缺版本号时从 `list-versions` 定位，列表的 `version_id` 可能是版本名，不能直接拿它与提交回执的版本 ID 比较。

提交回执明确成功时，保留版本 ID 和已返回的审核单 ID。若后续读回失败或未查到本次版本，告知用户「已提交，当前审核状态待核实」。后续只读核对同一版本，不重复提交或更换幂等键。

按读回状态告知用户结果。审核中时告知"已成功提交审核，请耐心等待审核结果，通常 1-3 个工作日"，并附最新读回的各可见 `region_flag_*` 分发状态。仍为“敬请期待”的入口要说明：本次提交未调整该入口，发布后它仍会保持“敬请期待”；如需开放下载或游玩，请在下一轮提审前先调整对应分发状态。这不代表发布失败。

最后按 shared execution 的“运营阶段手册交接”补充一个后续运营入口和一句官方描述摘要；进入提审链路时先用 `list-versions --page-all` 读取完整发布历史并保存本次证据，作为后续阶段判定的输入。提审成功本身不能证明运营阶段，历史不完整或证据冲突时只给快速入门总入口。

### 提审失败与重复调用防护

- 正式提交明确拒绝时，原样说明服务端原因，不自动重复提交或换幂等键重放；不要用改包或重建草稿处理无关的业务拒绝。条件变化后按用户当前授权重新决策。
- 正式提交结果未知时，先用 `list-versions` / `get-version` 读回状态；已在审核中则不重复提交，无法确认时报告结果未知并停止自动重放。

### F. 撤销 / 回退（字段级）

> 注意：本节是**字段值的撤销**（再次 `save-changes` 改回旧值）。版本级的撤销审核 / 撤销定时 / 重置见下文 G 段（同 skill）。

查看之前 `save-changes` 返回的 `changes[].from` 值，再次调 `save-changes` 把字段恢复（`from` 为 `null` 时传 `value: null` 清空）。撤销同样要遵守 read-before-write —— 必须先重新读取该字段最新值（用户可能在中间又改了别的）。

**图片字段的回退**：`from` 对图片字段只给出纯 URL，直接把它写回去即可（服务端接受不带 info 的值；若该 URL 仍在当前字段里会沿用存量元数据）。但如果这张图本来就没有 info（例如本约定之前写入的老图），写回后 C 端仍会按 16:9 回落——要修渲染时，把该 URL 下载到会话工作目录、用 materials 手册的 `upload` 重新收录，再用新的 `{url, info}` 写入（图片内容一致、URL 会变）。历史值为 `null` 时传 `value: null` 清空。

### G. 版本生命周期（撤审 / 取消上线 / 改发布设置 / 重置 / 恢复）

> **背景**：unpublished Version 是一个有状态机的对象。除了“改字段 → 提交审核”主流程（上文 B-E），还有以下「状态机分支」需要 agent 介入。下文每个工具的前置/后置状态见 schema 注释，违反前置时工具会返回业务化错误。
>
> 生命周期写操作前，先用 `list-versions` 和 `get-version` 核对最新版本、状态和 `revision`。用 `logs` 判断取消或驳回等历史事件。修改普通资料时，另按字段写入流程读取最新 `expected`。

#### G-1. 撤销审核 → `withdraw-review`

用户场景："撤回审核 / 不上了 / 改一下再提"——当前 `status="reviewing"`（审核中）时。

先 `withdraw-review --dry-run` 或展示动作影响；用户明确确认后追加 `--yes` 执行。成功后版本回到 `status="draft"`（草稿），可继续 `save-changes`。

#### G-2. 取消待发

当前版本为 `manual_ready` 或 `scheduled` 时，读取 `get-version` 返回的 `revision`，用 `cancel-pending-release --data '{"revision":<revision>}' --dry-run` 预览。经用户确认，带同一幂等键和 `--yes` 执行。只提供旧命令时，定时版本可用 `cancel-scheduled-release`。

<critical>
告知用户时**禁止**复述"已变更为审核失败 / status=2"（原始值 2 与"审核失败"复用，归一化后表现为 `status="rejected"`）。按动作说明「已取消上线，可以修改后重新提审」。
用 `last_event='schedule_cancelled'` 和目标 `revision` 核对取消。取消后当前无自动上线安排。表单若仍有时间，供重新提审时沿用或修改；提交前说明本次采用的发布方式和时间。
通过当前版本的 `logs` 区分 `schedule_cancelled` 与 `review_rejected`；日志缺失或事件为 `unknown` 时才报告“审核历史无法确认”。
</critical>

#### G-3. 修改发布设置 → `update-release-settings`

先读 `get-version` 的 `status` 和 `revision`，以及 `get-module` 的 `release-settings` 当前值。核对是同一版本后，传 `revision` 和新的 `release_schedule`。

- `reviewing` 可以切换立即、定时和手动，沿用本轮审核。新定时时间须至少提前 6 小时。选择立即时，在确认前说明审核通过后会自动上线。
- `manual_ready` 可以改为定时，时间须晚于现在。
- `scheduled` 只支持改为另一个未来的定时时间。希望现在上线时，用 G-4 的 `publish-now` 确认。
- 草稿在提审时通过 `submit-review` 指定档期。

变更前用 `--dry-run` 预览，展示当前方式、目标方式和生效时机。经用户确认，带同一幂等键和 `--yes` 提交，再读回版本及发布设置。仅提供旧命令时，定时待发可用 `reschedule-release`，新时间须晚于当前时间 6 小时。

#### G-4. 确认上线

用户要求将最新的 `manual_ready` 或 `scheduled` 版本立即上线时，先读取 `get-version` 的 `revision` 和当前分发状态。用 `publish-now --data '{"revision":<revision>}' --dry-run` 预览，向用户展示目标和影响。用户确认后用同一幂等键和 `--yes` 执行，再读回目标版本与分发状态。

仅有旧命令的环境，按下文处理定时已到点的版本。

用户报告“定时到了还没上线”时：

1. 用 `list-versions` 重新读取当前版本；状态已经是 `online` 时说明资料版本已发布，再读取 `platform-status` 报告分发入口状态。
2. 只有当前仍为 `status="scheduled"` 且 `release_time <= 当前时间` 时，才可展示“将立即把待上线版本发布为线上版本”的影响，并用稳定 key 执行 `publish-scheduled-release --dry-run`。
3. 用户明确确认后复用同一 key，加 `--yes` 执行；成功后重新读取版本和 `platform-status`，确认状态为已上线并报告各分发入口。
   - 按 shared execution「运营阶段手册交接」用提审前保存的历史证据判定运营阶段；缺少前置快照时使用快速入门总入口。
4. `release_time` 尚未到、状态已变化或无法确认时间时停止；如需改变计划，按前置使用本节提供的改期或取消命令，不得绕过状态门禁。

⚠️ **HITL 不可逆动作（submit-review / reset-draft）返回 `stale`、`status` 或 `submitted=false` 等当前 schema 声明的漂移/失败字段时**，说明用户确认期间状态可能已变化。此时必须重新读取版本、目标模块与包体状态，完成复核和确认后再操作；不要读取未声明的 `data.result.ok` 或 `stale_reason`。

#### G-5. 重置为线上版本 → `reset-draft` ⚠️ 不可逆

用户场景："这一版改乱了 / 重来 / 回到线上那一版重新改"——当前 `status` 为 `"draft"` 或 `"rejected"` 且**存在线上版本**。

⚠️ **不可逆**：当前 draft 相对线上版本的所有未发布改动都会丢失（包括已保存到草稿但尚未发布的内容；用户的"草稿里改了一半"不会被保留）。底层实现是 `delete + create` 两步组合，**非原子**——第二步失败会留下无 unpublished 的中间态，由下方「幂等与失败恢复」段的回读 + `create-draft` 恢复路径兜底。

**前置条件警示**：

- 首版应用 / 无线上版本时，工具会直接返回错误"还没有线上版本，无法重置"——这种情况下用户的意图通常是"清空当前 draft 的字段"，引导用户用 `save-changes` 清空具体字段而不是 reset。
- 当前版本若处于 `1/3/4/5/6` 状态，不能 reset；先按 G-1 撤审或 G-2 取消待发让版本回到可编辑态。

**幂等与失败恢复**：预览和执行均必须显式传 `--idempotency-key`；同一操作的重试复用原 key，新的一次重置使用新 key。底层是 `delete + create` 两步，第二步失败可能已经删除旧草稿，不能假定自动重试或自动恢复：

- 收到错误时**不要**告诉用户"系统会自动新建"；先用 `list-app-versions` 重新确认是否仍有 unpublished。
- 仅当回读确认没有 unpublished 且存在线上版本时，才按已授权的恢复意图用新的 key 调 `create-draft` 基于线上版本重建；仍失败时明确说明 CLI 未能完成恢复。已有草稿时不得换 key 再次重置。该写错误不保证返回资料编辑 `page_path`；若 app scope 已明确，可提供 CLI 推导的规范资料页地址并标记来源，其它页面仍只有后续读取接口实际返回时才能作为人工入口，不得自行猜测。

#### G-6. 基于线上版本开新草稿 → `create-draft`

用户场景（**仅恢复用，不主动诱导**）：

1. `reset-draft` 失败后看到错误提示，主动调本工具把草稿建回来。
2. 当前状态分析显示 `has_unpublished=false && has_published=true`——常见于网页端误删草稿、上游瞬时故障、reset-draft 部分失败。

前置：`has_unpublished=false`（已有草稿时拒绝）且 `has_published=true`（首版应用无线上版本时拒绝——这种情况告知用户首版还没有可回退的基线，引导走开发者后台首版流程）。

预览、执行与同一意图的重试必须提供相同的显式 `--idempotency-key`；后续发布后再次开版是新意图，不能沿用旧创建 key。收到旧回执状态失效或幂等冲突时先回读版本，不能把换 key 当作自动恢复。

纯恢复路径通常不需要额外确认；但如果工具标记为不可逆或返回确认门禁，仍按 shared execution rules 处理。

### H. 版本历史回溯

多 App 轮询中，某个 App 的 `list-versions` 返回 403 时，只暂停该 App，继续查询其余目标。核对本次 `--dev-id` 与 `--app-id` 的归属，以及调用账号在该 App 的 `apply_update` 权限。修正目标或恢复权限后再查询该 App。

#### H-1. "上一版为什么被拒？" / "刚才那次提审什么结果？"

```text
call_tool(name:"app list-versions", args:{app_id:"<appId>", developer_id:"<developerId>", page:1, page_size:20})
```

- 按返回 `list` 顺序从新到旧扫描每个 item
- 对目标 item 的 `version` 调用 `get-app-version` 读取详情 `logs`，在 `event='review_rejected'` 的记录中按非空 `updated_time`
  取最大值；有 `reason` 或 `note` 时原样解释，没有时明确说明服务端未提供具体原因。
- 同一版本可能反复提审；不要把 `schedule_cancelled` 当作审核拒绝，也不要用第一条日志替代最近一次事件。

#### H-2. "最近发了几版？" / "这个月上了几次新版本？"

```text
call_tool(name:"app list-versions", args:{app_id:"<appId>", developer_id:"<developerId>", page:1, page_size:50})
```

- 按当前声明的 `status === 'online'` 过滤已上线版本，并使用 `version` 和 `release_time` 报告。
- 可以使用当前声明的 `created_time`；字段为 `null` 时保持未知，不自行补造时间。

#### H-3. "我想看下 X.Y.Z 版本当时改了什么字段"

```text
call_tool(name:"app get-version", args:{app_id:"<appId>", developer_id:"<developerId>", data:{version:"X.Y.Z"}})
```

- `version` 必须取自 `list-app-versions.result.list[].version`；列表项的 `version_id`
  当前只是兼容别名，不能作为另一个查询键。
- 当前 `get-app-version` 提供状态和日志，契约不承诺 `detail.form_data`；只按实际返回字段回答。用户要求历史资料差异但接口未提供快照时，明确无法确认，不能把缺失内容当作空值或声称已比较完成。
- 历史快照不是当前 draft 的并发控制值；任何修改仍要重新读取目标模块的最新 `current_value` / `expected`。

⚠️ 用户**不能**通过 `get-app-version` 修改字段——它是只读快照。要改当前 draft 走 `save-changes`。

### I. 整套推进（"更新版本" / "补齐资料" / "帮我处理这一版"）

按固定顺序连续推进，不要每步停下等用户：

1. 按 [skill analysis](taptap-suite/references/taptap-app-edit/references/app-edit-analysis.md) 读取当前状态与阻断项
2. 只处理当前可填字段（按 `get-app-module` 的 visibility 过滤）
3. 能批量的尽量一次 `save-changes`（每批 ≤10 字段）
4. 修改后重新读取受影响模块，并按 skill analysis 确认进度
5. 满足条件再进入预审

例外：缺用户必要输入（图片素材、文案选择）或到正式提交确认点时停下。

### I-1. 用户说"更新版本 / 发新版"

这类话术的真实意图通常不是"立刻提审"，而是"把这次版本要发的东西梳理清楚并发出去"。处理顺序：

1. 先按 [skill analysis](taptap-suite/references/taptap-app-edit/references/app-edit-analysis.md) 读取当前 draft 状态、是否可编辑、是否已有明显阻断项
2. 再判断**当前 draft 相对线上版是否已经有明确变化**
3. 如需理解最近线上版 / 历史版本语义，可用 `list-app-versions` 找最近 published，再用 `get-app-version` 做回溯辅助
4. **如果当前还看不出本次更新内容**（例如 draft 与线上版没有可识别差异，或只有很弱的零散改动），不要直接说"那就提审"；应明确告诉用户"我这边还看不出你这次准备更新哪些内容"，然后追问本次更新核心是什么：
   - 包体更新
   - 游戏名 / 简介 / 宣传文案更新
   - 截图 / 宣传图 / 视频更新
   - 开放预约 / 玩家测试（小范围邀请测试 / 公开测试）/ 正式上线
5. 用户补充目标后，再进入对应模块的 read-before-write 修改流
6. 修改完成后重新读取并分析；用户明确提审后，再由正式预审展示当前问题；用户明确继续提交时按步骤 ②、③ 处理

关键约束：

- **没有识别到"本次版本要发什么"之前，不要把流程机械推进到提审**
- 若用户只说"更个版本"，优先帮他澄清"本次变化是什么"，而不是只复述当前状态
- `get-app-version` 是**只读回溯**，不能直接拿历史 `form_data` 当当前 draft 的 `expected`

### I-2. 用户说"发布资料 / 帮我发布"

这类话术过于宽泛，必须先理解业务阶段，再决定要补什么资料。处理顺序：

1. 先按 [skill analysis](taptap-suite/references/taptap-app-edit/references/app-edit-analysis.md) 读取当前草稿、缺失项、发布设置和包体
2. 先识别本次发布目标属于哪一类：
   - **首曝**：重点通常是基础信息 + 素材展示 + 对外呈现文案
   - **开放预约**：除基础资料外，重点确认分发状态 / 发布时机 / 预约相关展示信息
   - **玩家测试**：不在本手册，转 test-plan 手册（小范围邀请测试 / 公开测试）；本手册只确认资料与包体准备，不得通过改 `region_flag_*` 代替测试
   - **版本更新**：重点确认这次相对线上版到底改了什么
   - **正式上线**：重点确认资料完整度、包体、上线方式（立即 / 定时）
   - **分发状态**：读取工具当次实际返回且可见的 `region_flag_*` 与各自 options，确认哪些入口保持“敬请期待”、哪些入口要切换到其他可用状态
3. 若用户没说清楚是哪一种，先追问**一个**高价值问题，不要连发问卷式问题：
   - "这次是想做首曝、开放预约、玩家测试、更新版本，还是正式上线？"
4. 目标明确后，再只围绕该目标需要的模块补资料；不要一上来把所有可选字段全盘罗列给用户
5. 资料与设置补齐后，已明确要求发布游戏时按上方带包发布执行。单独要求提审时使用 `prepare-review-snapshot` → `precheck-review` → 确认后 `submit-review`。仅要求准备时报告当前状态。

关键约束：

- **"发布资料" ≠ "直接提交审核"**
- **“正式上线” ≠ “提交审核”**：正式上线只确认目标阶段，不授权调用提审工具
- 先判断目标阶段，再决定要补哪些资料、是否需要调整 `release_schedule`
- 单独设置档期不会改变分发入口。带包发布会同步保存所选平台的开放设置，按实际回读说明结果。
- 用户未明确目标时，先做意图采集；不要让用户在不知道差异和目标的情况下直接过 approval

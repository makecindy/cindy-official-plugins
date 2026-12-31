# App Edit Field Map

## 内容导航

- [核心对象](#app--developer--draft)
- [模块与字段](#module--field)
- [字段可见性](#字段可见性与按平台--类型的条件渲染)
- [按平台发行时间](#按平台发行时间与-release_schedule-不是一回事)
- [字段联动](#字段联动写入前必知违反会被拒绝)
- [TapLink 边界](#taplink-下架与替代能力)
- [包体模型](#package包体)

### App / Developer / Draft
- **App**：开发者发布的一款游戏，由 `appId` 唯一标识。一个开发者（`developerId`）可以有多个 app。
- **Draft（草稿）**：本 skill 内 "draft" 是 taptap-cli 对 tds-dc 后端 **`unpublished` 版本**的简称（`/api/app/v2/upload-app/latest-two` 返回的未发布版本，含 `form_data`）。app 的资料字段在编辑期都存放在 unpublished 版本上。提交审核后，该版本进入审核流；审核通过后才会变成正式上线版本。
- **本 skill 字段编辑只操作 unpublished 版本（draft）**，不直接改线上数据；但版本生命周期 / 历史段会涉及"对所有 Version 的查询"与"对当前 unpublished 的状态机迁移"。
- 开发者后台网页端也是改的同一份数据；本 skill 与网页版互为可替代入口。

### Version / VersionHistory
- **Version** = 由 `version` 字符串（如 `1.2.0`）标识的提审 / 发布快照。
- **VersionHistory** = 一个 app 的全量历史 Version 列表，对应开发者后台版本记录页，由本 skill 的 `list-app-versions` / `get-app-version` 工具暴露。
- `AppEditSnapshot.latestTwo`（只含最新 published + unpublished 两条用于编辑现场）正交：历史查询是**回溯**视角，lifecycle 写动作面向**当前 unpublished**，字段编辑工具读写的是当前 unpublished 上的字段。

### Module / Field
资料按 9 个 module 分组。每个 module 有若干 field：

| module_id | 中文 | 主要 field |
|---|---|---|
| `basic-info` | 基础信息 | `title`(游戏名)、`description`(简介)、`icon`、`title_ios`/`description_ios`/`icon_ios`(iOS 可选覆盖)、`category`(游戏类型)、`level_game_launch_link`(关卡启动链接) |
| `assets-upload` | 素材展示 | `screenshots`、`banner_4`(横版宣传图)、`square_promo_image`(1:1 宣传图)、`trailer`、`gameplay_demo_video`、`banner_4_ios`/`square_promo_image_ios`/`screenshots_ios`(iOS 覆盖素材，留空跟随安卓) |
| `profile-promotion` | 首页推荐配置 | `promotion_material_type`(首页推荐素材)、`promotion_text`(首页推荐语) |
| `windows-exclusive` | Windows 素材 | `logo`、`cover`、`cover_vertical`、`library_hero`(游戏库背景壁纸)、`logoless_banner`、`logoless_vertical_banner` 以及 `min_*`/`rec_*` 系列硬件配置 |
| `platform-status` | 游戏类型与分发 | `app_platforms`、`itunes_id`(iOS)、`steam_id`(PC)、`region_flag_android/ios/pc`；状态 label 和可选值受游戏类型、平台与当前资料条件影响，必须使用字段返回的 `current_value` / `options`，不能硬编码 |
| `release-settings` | 发布设置 | `release_schedule`（立即 / 精确定时；优先使用）、兼容字段 `release_method` / `release_time`、按平台发行时间组（`expected_launch_time_exact_*`/`expected_launch_time_vague_*`，见下文「按平台发行时间」） |
| `package` | 游戏包体 | `package`（选择/切换主包体，结构化字段，详见"包体切换"流程）、[小游戏广告](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md#小游戏广告) `miniapp_ad_enabled`（按本次包体返回）、APK 包体配置：`apk_anti_addiction_status`、`apk_sandbox_authorized`、`apk_whatsnew`、`apk_update_mode`、`apk_force_update_in_app` |

| `developer-info` | 开发者信息 | `developer_type`(厂商类型)、`author_name`、`publisher_name`、`developer_message` |
| `other-settings` | 其他设置 | `download_site`(官网)、`chatting_*`(社群信息)、`is_proxy_required`(需网络工具)、`is_google_play_required`、`supported_vr`、`android_version`(Android 系统版本)、`pc_game_anti_addiction_status`(PC 防沉迷)、`pc_whatsnew`(Windows 包体更新日志) |

`module_id` 只能取上表这 9 个值，服务端不接受缩写或翻译：`other`、`others`、`settings`、`basic`、`store`、`assets`、`platform` 都会返回 400 `invalid_parameters`。「其他设置」的 id 是 `other-settings`，不是 `other`。

**重点**：游戏名 field_id 是 `title`，不是 `name`。简介 field_id 是 `description`。

### 字段可见性与按平台 / 类型的条件渲染
很多字段只在特定平台 / 游戏类型 / 包体状态下可见，受 `visibleWhen` 控制。`get-app-module` 返回的 fields 已按当前可见性投影——**永远以工具返回为准**，但你要能用下列规则向用户解释「为什么这一项不用填」：

- **平台维度**：平台和游戏类型只用于解释工具已经返回的字段，不能用于自行推导字段集合。每次读取 `platform-status`、`release-settings` 和目标模块，以字段实际 `visible`、`current_value`、`options`、`value_labels` 为准；`steam_id`、`itunes_id`、Windows 素材、Android 兼容性和 iOS 覆盖素材是否出现都以本次返回为准。
- **分发状态**。先看 `app_platforms` 已选平台和可选项，再核对可见的 `region_flag_*` 及各自的 `options`、`value_labels`。选择手机后核对 Android 和 iOS。选择官方 PC 后核对 `region_flag_pc`，该字段不要求已绑定 Windows 包。仅关联 Steam 时用 `steam_id` 展示和跳转。
  - `1` 敬请期待，`3` 预约，`0` 和 `4` 都可显示为正式上线。无版号游戏可能以试玩形式公开并展示【测试】标签，不要当成玩家测试计划。
  - **普通分发**。Android 和官方 PC 按版号或非游戏应用条件提供 `0` 或 `4`。iOS 核对 Apple ID 和 App Store 预订或上线状态，已绑小游戏包时核对实际豁免。APK 的 `play_on:["ios"]` 只核对附加小游戏，不能据此否定 App Store 入口。
  - **H5 和星火分发**在 Android 和官方 PC 用 `4` 开放，iOS 用 `0`。H5 和 TapTap 制造可选官方 PC。普通星火和 Tap 小游戏在非关卡时可选官方 PC，关卡只能保留已选或恢复已发布的官方 PC。Tap 小游戏包不能直接用于 PC 下载，需另核对 Windows 包体和权限。小游戏不加 Steam。H5 的 PC 平台只允许 `PC_OFFICIAL`，不允许 `PC_STEAM`。
  - **应用拉起型关卡**。按启动链接和实际返回的 `[1,0]` 核对，PC 不支持时无选项。分发类型未知时不推断开放值。

- **关卡身份**与游戏形态分开看。关卡的简介和素材为建议项，`level_game_launch_link` 仅应用拉起型关卡可见且必填。
- **官方 PC** 上 H5、普通星火和制造都复用主包，无需 EXE、启动器或 Windows 系统配置。按实际 `visible`、`state="required"` 补齐 PC 素材（`state="required"` 才是必填），制造需竖版封面 `cover_vertical`，其余 Windows 图片素材非必填，不要求填写首发时间，也不要追问用户为什么不填这些豁免项。不要自己给游戏归类，以各模块当次返回的字段为准。
- **包体状态维度**：PC 防沉迷状态 / PC 更新日志仅在已选 PC（EXE）包体时可见；根级上线方式优先读写 `release_schedule`，旧 `release_time` 仅 `release_method=1`（定时上线）时可见。

**Windows 系统配置要求**（`windows-exclusive` 的 `min_*` / `rec_*` 系列，共 16 个字段）：
- 分「最低配置」（`min_*`）与「推荐配置」（`rec_*`）两组，各 8 个字段：`os`（操作系统，select）、`processor`（处理器，text）、`memory`（内存，size）、`graphics`（显卡，text）、`storage`（存储空间，size）、`directx`（DirectX 版本，select）、`sound_card`（声卡，text）、`notes`（备注，textarea）。
- 可见性：非 TapMaker、非关卡、非 H5 PC 分发且有 Windows 包体槽时才展示。必填：最低配置前 5 项（`min_os`/`min_processor`/`min_memory`/`min_graphics`/`min_storage`）在「有 PC 包体」时 required，其余（最低配置的 directx/声卡/备注 + 全部推荐配置）选填。
- 写入用 `save-changes`（字段名 `min_os` / `rec_os` 等）；`os` / `directx` 的可选值以字段返回的 `options` / `value_labels` 为准。`memory` / `storage` 是 size，value 是字符串如 `4GB` / `512MB`（数字 + 单位 KB/MB/GB/TB，1~2048，单位大小写不敏感、会规范化为大写）；`processor` / `graphics` / `sound_card` 是文本型号；`notes` 是多行备注。
- **预设模板（web 端同款，用户没给具体型号时可直接套用）**：
  - **独立游戏**：最低 Win10 64位 / Intel i5-4460 / 8GB / GTX 750 Ti / 10GB / DX11；推荐 i5-8400 / 16GB / GTX 1060 / 20GB / DX11。
  - **跨端游戏**：最低 Win10 64位 / i3-6100 / 8GB / Intel UHD 630 或 GTX 750 Ti / 10GB / DX11；推荐 i5-8400 / 16GB / GTX 1050 Ti / 20GB / DX11。
  - **3A 大作**：最低 Win10 64位 / i5-8400 / 16GB / GTX 1060 6GB / 50GB / DX12；推荐 Win11 64位 / i7-9700 / 32GB / RTX 3060 / 100GB / DX12。

游戏库背景壁纸使用 `library_hero`。

### 按平台发行时间（与 release_schedule 不是一回事）
`release_schedule` 控制**整个版本的上线时机**，以模块返回的选项为准。「按平台发行时间」组填写**各平台在商店展示的档期**，安卓和 PC 各一套，落在 `info.*`，其中 `expected_launch_time_vague_*` 仍可表达平台展示用的模糊档期：

- 工具可能返回安卓 / PC 独立 field_id（`_android` / `_pc` 后缀）；是否可见始终以最新 `release-settings` 字段结果为准。对已返回字段可按各自平台的**发售状态**解释：
  - 发售状态=预约 → `expected_launch_time_exact_*`（精确时间，unix 秒）/ `expected_launch_time_vague_*`（模糊档期，如「2025年Q1」）。同平台二者**互斥，只能存在一个**：不要同批两条都传（会被拒绝）；要从精确切到模糊，须在同一次调用里把精确传 `value: null` 清空、同时设模糊（反之亦然）。
- 时间字段传 unix 秒；用户给相对时间（如「下周五」）时使用本地系统时间（Asia/Shanghai）换算，无法可靠取得当前时分秒时要求用户给绝对时间；向用户复述时转成可读日期，不要回报裸时间戳。

### 字段联动（写入前必知，违反会被拒绝）
除上文「按平台发行时间」的联动外，写入前还要知道这几组跨字段约束（违反时工具返回业务化中文 error，按文案引导用户取舍即可）：

- **社群三件套** `chatting_label` / `chatting_number` / `chatting_link`：即商店页「玩家交流群 / 社群信息」（群名 / 群号 / 群链接），**由本 skill 直接编辑写入**——用户在资料编辑语境说「玩家交流群 / 社群 / 交流群」就是改这三项，直接走字段写入、不要引导到别处手动配置。约束为 **allOrNone**——要么三个全填、要么全空。只填其中一两个会被拒绝（「玩家交流群信息需完整填写（群名、群号、群链接），或全部留空」）。用户只给群名时，要追问群号和链接，或提示三者需一起填。
- **同平台预约时间** `expected_launch_time_exact_*` 与 `expected_launch_time_vague_*`：互斥（见上）。
- **包体**：主包体 apk / mini_app / spark / h5 四选一互斥（见 Package 段）；Windows 包体是独立 `windows` 槽位，可能带分支。spark 专属约束见 Package 段。APK 包体配置中，未接入防沉迷时必须授权 TapPlay；`apk_force_update_in_app` 仅在 `apk_update_mode=force` 时可见。
- **关卡启动链接** `level_game_launch_link`：需全局唯一，重复会在写入时被拒（「该链接已存在对应游戏」），可提前提醒用户换一个。

### 需要专用流程的字段

- `age_grade`：按 qualification 手册的适龄流程保存、提审或撤回。
- `apk_package_name`：来自 APK 固有元数据；需要变更时重新构建并上传 APK，再绑定新包体。
- `mini_game_play_enabled` 为派生值。按本轮协议选择或清除对应小游戏槽，不能直接写此字段。

`category` 是资料页可编辑的游戏类型；C 端商店标签不是 App Edit 字段，当前 CLI 不支持修改，需人工处理。用户说“改标签”时先确认其指的是游戏类型还是商店标签。

### iOS 覆盖字段（可选，仅含移动端平台可见）

`title_ios`、`description_ios`、`icon_ios`、`banner_4_ios`、`square_promo_image_ios`、`screenshots_ios` 是 Android 主资料的可选 iOS 覆盖：

- iOS 槽为空（`current_value` 返回 null）→ iOS 商店继承 Android 主值（「安卓同步」）。
- 填写 iOS 覆盖字段 → iOS 独立展示，写入对应 iOS 槽；写 iOS 槽不会清掉 Android 主值，写 Android 主值也不会清掉 iOS 槽。
- 清空 iOS 覆盖字段（传 `value: null`）→ 恢复继承 Android。
- `expected` 使用该 iOS 字段自己的严格 `current_value`（iOS 槽值），null 表示当前继承 Android。

### 字段写入的并发凭证

除显式 `force=true` 外，每条 change 必须携带 `expected`，取值是该字段读取时的严格 `current_value` 原样回填；`current_value` 为 `null`（首次写入）时，`expected` 传 `null`（不要传 `[]` 或空字符串）；服务端要求 `expected` 与真值严格相等，空数组只适用于「真值就是空数组」的字段。

**图片字段的 `current_value` 是对象，不是字符串**：`get-app-module` 对 `icon`、`logo`、`banner_4`、`screenshots` 等图片字段返回 `{"url": ..., "info": {"size": ..., "format": ..., "width": ..., "height": ..., "image_ave": {"rgb": "0xRRGGBB"}}}`；老素材可能没有 `info`。`expected` 直接把这个对象原样回填（裸 URL 字符串服务端仍兼容，但对象是默认形态）；数组图片字段的 `current_value` 是这类对象的数组。

### TapLink 下架与替代能力
用户在资料编辑 / 基础信息语境里问 TapLink、Taplink、tap link、启动链接、跳转链接、现在还有没有 TapLink、是不是去掉了时，不能按 `basic-info`、`level_game_launch_link` 或当前字段可见性来解释，也不要说“这个游戏当前没有可用的链接类配置项”。TapLink 不是当前资料编辑字段。

正确口径：
- 用户问“现在还有吗 / 还能用吗 / 是不是没了”时，不要以“有”开头，也不要说“有，但已下架”。推荐开头是：“当前不能新开或配置 TapLink；只有历史存量活动可能还保留 TapLink 字段。”
- TapLink 已在新版开发者后台下架，当前开发者后台不再提供新增、编辑、开通或 Schema 配置入口。
- 历史签到活动里的 TapLink 字段只做存量兼容；当前应用资料里看不到 TapLink 字段是正常的。
- 如果用户目标是礼包领取 / 游戏内发奖 / 从 TapTap 领取后进游戏完成发放，推荐改用「直达礼包」作为替代能力。
- 有当前 app scope 时，告诉用户入口是「游戏服务 / 直达礼包」（路由：`/:developerId/app/:appId/service/code-direct-delivery`）。不要硬编码域名；前端会基于运行时配置生成页面地址。
- 直达礼包是否可用受 TapTap 登录、游戏角色查询、权限、白名单和开放状态影响；若入口不可见，只说明可能未开放或无权限，不要编造其它配置路径。

> **动态必填提示**：部分字段的必填会随状态变化，例如上传竖版实机录屏后 `square_promo_image`（1:1 宣传图）可能变必填、非关卡移动端在下载/试玩态可能要求 `gameplay_demo_video`（实机录屏）、urhox 引擎上 PC 时可能只有 `cover_vertical`（竖版游戏封面图）保留必填。判定一律以各模块当次返回的 `visible` / `state` 为准（`state="required"` 才是必填）；这些规律只用于解释，不用于补造 blocker。

### 素材池
应用粒度的素材池，存放历史上传 / AI 生成的图片。本 skill 内只关心：素材池里挑出的图，最终通过 `save-changes` 写入字段才算落地到 draft。

### Package（包体）
国内普通非关卡游戏的三项 V2 操作可用时，按[独立槽位规则](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md)使用 `app list-packages-v2` 及对应 V2 写命令。APK 用 `apk`，Windows 用 `windows`，Tap 小游戏或 H5 用 `mini_app`。V1 协议由资料页用 `select-package` 绑定包体，完整 input 必须包含 `slot`、同次读取的 `expected`，以及从 `list-packages` 候选原样取得的 `package.type` / `package.id`；以下示例说明原 V1 协议，地图仍用 `+bind-spark-version`：

- Android APK：`{"slot":"main","package":{"type":"apk","id":"<apk-id>"},"expected":<current-main>}`
- Tap 小游戏主包体：`{"slot":"main","package":{"type":"mini_app","id":"<mini-app-package-id>"},"expected":<current-main>}`
- TapTap 制造 / Spark：`{"slot":"main","package":{"type":"spark","id":"<spark-version-code>"},"expected":<current-main>}`。`<spark-version-code>` 取同次 `list-packages(["spark"])` 中 `status=ready` 候选的 `package_id`，并由 `+bind-spark-version` 在写前重查。
- H5 单包使用 `{"slot":"main","package":{"type":"h5","id":"<h5-version-id>"},"expected":<current-main>}`。即使已开启 `PC_OFFICIAL` 也不得改用 `windows` 槽。
- Windows：`{"slot":"windows","package":{"type":"windows","id":"<package-id>","branch":<optional-branch>},"expected":<current-windows>}`

读取 `package_slots`，按各槽位当次返回的 `available` 选择；缺少必要槽位信息时停止绑定。Spark 额外要求同次 ready 候选、稳定 idempotency key 和写后读回。V1 的 APK 附加槽为 `apk_mini_game_play`，不可通过替换或清除 `main` 实现 V2 组合。`package` 中不要使用旧的 `kind`、`apkId`、`miniAppPackageId`、`spark_version_code`、`h5VersionId` 或 `h5Package` 字段。H5 的 `package_slots.windows.available=false`，历史 Windows 绑定按最新 `expected` 调 `clear-package` 清理；若因该槽位 `available=false` 被拒绝，停止并报告契约缺口，不要改写其它槽位。

Windows 包体候选可通过 `list-packages` 的 `list` 读取，类型值为 `windows`，候选项可包含 `branch`。当前 schema 声明 `package_slots.windows` 时，写入前原样回传其中的 `expected`；字段未声明时按包体槽位契约停止。不要把候选 `package_id` 当作槽位当前值，也不要自行补 branch。

Windows 分支包体语义：**以接口返回为准，不要自己推断、也不要去问用户"要不要传启动器包"**。判据只看 `get-app-module` 的 `other-settings` 返回了哪些更新日志字段：返回 `pc_game_package_whatsnew`/`pc_launcher_package_whatsnew` = 分支模型（未上传时启动器包候选可能为空，不能因此判断"没有启动器包"）；只返回 `pc_whatsnew` = legacy 模型（唯一槽位 branch=0）。`list-packages` / `list-pc-packages` 的候选只用来挑**具体包体**，不用来判定角色。绑定一律走 `branch_pc_packages[<branch>]`；`pc_game_package_id` / `pc_whatsnew` 只作旧数据读兼容，换包体会清 `pc_game_anti_addiction_status`。不要因为当前值暂时为 `{ kind: "none" }` 就判断只能设置一个 Windows 包体槽位。

| branch | 角色 | 什么时候存在 | 更新日志字段 |
| --- | --- | --- | --- |
| `0` | 默认包体 | 应用**未命中** `pc_package_branch` 白名单（other-settings 只返回 `pc_whatsnew`） | `pc_whatsnew` |
| `1` | 游戏本体包 | 命中白名单（other-settings 返回 `pc_game_package_whatsnew`） | `pc_game_package_whatsnew` |
| `2` | 启动器包 | 命中白名单且存在启动器包角色 | `pc_launcher_package_whatsnew` |

上传侧同样按模型取值：命中白名单传 `1` / `2`（只有本体包时不用传，默认 1）；未命中的 legacy 应用传 `0`（不传 `windows_branch` 时由上游 CLI 读 `get-app-module` 自动判定，判定失败要求显式传 0/1/2）。分支与模型不符会被服务端 **422** 拒绝（`failed_precondition`）。
legacy 应用的 `DEFAULT(0)` 包会作为普通候选出现在 `list-packages` / `list-pc-packages` 里，`branch=0` 就是可绑定的正常值（不再是「历史存储位」）。

**按读取时的协议使用 `select-package-v2` / `clear-package-v2` 或 `select-package` / `clear-package`。APK 包体内部配置仍用 `save-changes`。**

APK 包体内部配置是普通字段，使用 `save-changes`，不是 `select-package`：
- `apk_anti_addiction_status`：`integrated`（已接入防沉迷）/ `not-integrated`（未接入防沉迷，使用 TapPlay）。写 `not-integrated` 时工具会同步设置 `apk_sandbox_authorized=true`。
  - `integrated`（已接入）= 游戏自行处理防沉迷。
  - `not-integrated`（未接入）= 游戏未处理防沉迷，通过 TapPlay 免安装上架，防沉迷由平台侧提供。
  - 「接入防沉迷」的细节（TapTap SDK / 其他 / 新规，及防沉迷材料字段）在 qualification 手册的 `anti-addiction` 资质；转入 qualification 手册后读取其 qualification materials reference。
- `apk_sandbox_authorized`：`true` / `false`，表示授权并同时提供 TapPlay 模式供玩家选择；未接入防沉迷时必须为 `true`。
  - TapPlay = 在 TapTap 客户端内通过「沙箱环境」运行游戏，实现免安装、即点即玩：① 更高新增转化率（免安装、即点即玩，降低获客成本）；② 游戏无需处理防沉迷（尚未接入防沉迷也可通过免安装上架）。
- `apk_whatsnew`：APK 更新日志，最多 5000 字。
- `apk_update_mode`：`normal`（普通更新）/ `force`（强制更新）。TapTap 内强更由 `force` 表达。
- `apk_force_update_in_app`：`true` / `false`，仅 `apk_update_mode=force` 时可见，表示游戏内强制更新；这是布尔开关，APK 包体下缺省按 `false` 处理，不要把隐藏态理解成 `null`。

⚠️ **spark 专属约束**：当 `list-packages` 或 package 模块返回 `sparkOnlyPackageSelection=true`（urhox 引擎 / spark 分发关卡）时，该应用主包体只能从包体库挑 TapTap 制造（spark）包——不要引导用户传 / 切换 apk / h5 包，写非 spark 主包体会被工具拒绝。以本次读取结果为准。

查包体管理页、APK 当前线上主包、云玩/TapPlay/模拟器使用主包还是分支包，走 `taptap-package-management`；不要用本 skill 的包体选择工具代替包体管理诊断。

# app-edit 执行规则（细则）

> 从 MANUAL.md 拆出，MANUAL 只做路由。字段与包体契约见
> [fields and packages](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md) / [field map](taptap-suite/references/taptap-app-edit/references/app-edit-field-map.md)。

## 1. 前置与路由

- 缺 `developerId` / `appId` 时转 identity 手册。不知道字段所属模块时先读 field map（[field map](taptap-suite/references/taptap-app-edit/references/app-edit-field-map.md)），再查模块详情。
- 需要引导用户打开资料编辑页时，只使用 `https://<current-server-host>/v3/<developerId>/app/<appId>/store/update`；地址推导规则按 [shared execution](taptap-suite/references/shared-execution.md)「人工页面交接和链接输出」执行，不要自行拼接 `/store`，也不要把 Maker 或包体管理页当成资料编辑入口。

## 2. 字段写入

- 普通字段每批不超过 10 个 change。
- 每条 change 先读取最新并发快照：除显式 `force=true` 外必须携带 `expected`，取值是该字段读取时的严格 `current_value` 原样回填；`current_value` 为 `null`（首次写入）时传 `[]`。
- `current_value` 为 `null`（首次写入）时，`expected` 传 `[]`；其余情况（string / 数组 / 数字 / 布尔）原样回填该字段读取时的严格 `current_value`。stale 时停止并重新读取；旧截图、旧对话、历史 `form_data` 和 iOS 的继承后 `platform_value.resolved_value` 都不能作为并发快照。严格取值细节见 [fields and packages](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md)「文字字段」。
- `title_ios`、`description_ios`、`icon_ios`、`banner_4_ios`、`square_promo_image_ios`、`screenshots_ios` 是可选 iOS 覆盖字段；空值表示继承 Android 主字段。清空 `_ios` 字段会恢复继承，写入时的 `expected` 必须使用该 `_ios` 字段自己的严格存储值，不能使用页面最终展示的继承值。继承、清空与 `expected` 口径见 [field map](taptap-suite/references/taptap-app-edit/references/app-edit-field-map.md)。
- `age_grade`、`apk_package_name`、`mini_game_play_enabled` 不能通过普通字段保存：适龄分级转资质人工流程；APK 包名需重建并上传 APK 后重新绑定；小游戏游玩方式用 `apk_mini_game_play` 槽位选择或清空。替代路径见 [field map](taptap-suite/references/taptap-app-edit/references/app-edit-field-map.md)。
- `category` 是资料中的游戏类型，可修改；C 端商店标签不是资料字段，当前 CLI 不支持修改，需人工处理。用户说「改标签」时先确认他指的是游戏类型还是商店标签。

## 3. 图片与视频

- 图片和视频能否使用，以字段当次返回的 `image_spec` / `video_spec` 为准；`trailer` 与 `gameplay_demo_video` 最终不能使用同一个 `videoId`，重复时停止并让用户换一个视频；素材库检索与收录转 materials 手册（[taptap-materials](taptap-suite/references/taptap-materials/MANUAL.md)）。
- 不同 `videoId` 只证明字段引用不同对象，不证明内容不同或已符合审核规范 2.6.10；需要内容判断时标记人工复核。不得把历史审核中的"高度雷同"表述成官方文档规则。
- 上传成功后先按 [skill analysis](taptap-suite/references/taptap-app-edit/references/app-edit-analysis.md) 完成字段回填并重新读取；**上传成功 ≠ 已绑定 ≠ 可提交审核**。

## 4. 包体

所有包体统一分两条独立执行路径，返回的候选或可见性冲突时停止写入并报告 scope / 权限问题：

| 路径 | 做什么 | 不做什么 |
| --- | --- | --- |
| **包体管理与自测** | `get-available-package-types` 取可用类型 → 对应 `list-*` 查包体库与线上/待处理状态；返回 `self_test_targets` 时直接调顶层 `test-qr-code`（靶标 `package_id` 或 `version_code`）一条命令取地址并出图。流程见 [taptap-package-management](taptap-suite/references/taptap-package-management/MANUAL.md) | 只读；不提供资料页 `expected`，不执行主包体绑定 |
| **资料页槽位绑定** | 先确认可编辑草稿（无草稿时核对 `app create-draft` 前置条件并在已有编辑授权内创建，创建后丢弃旧快照重新 `app list-packages`）→ 按 [fields and packages](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md)「包体槽位」契约执行（同次 `status=ready` 候选、目标 `available=true`、原样 `expected`、稳定 key dry-run → `yes:true`、写后读回；422 不原样重试且不加 `force:true`；409 先核对快照与草稿再重读，禁止自动覆盖） | — |

- 当前 schema 未声明 `package_slots` 时必须停止资料页包体绑定并报告契约缺口，不得从 `current_bindings`、候选或历史响应补造 `available` / `expected`；`current_bindings` 只用于展示，不能作为写入前置条件。无草稿时不要用 dry-run 成功当作草稿可编辑的证明；保存字段同前，创建草稿后旧 `expected` 全部作废。
- 普通星火和 TapTap 制造都用 `call_tool(name:"app +bind-spark-version", …)` 绑定[已有地图版本](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md)。dry-run 离线校验精确 `selectPackage` 输入并生成 apply 参数；`yes:true` 会重新读取实时 Spark 候选和主槽位，只有候选 `status=ready`、`available=true` 且传入 expected 与实时值严格一致时才写入，成功后必须读回目标 `spark_version_code`。契约见 [fields and packages](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md)「包体槽位」。
- CLI 不上传地图版本。只有制造项目才引导到 `https://maker.taptap.cn/`，面向用户时按共享规范单独一行输出。
- 上传后重读候选和槽位。已授权[带包发布](taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md#带包发布)且包号与唯一产物一致时沿用授权。单独绑定或范围有变时先确认，只有上传授权时不绑定。

## 5. 资质（编辑资料时收集判断事实）

先读 `get-assessment`，按需核对当前包体绑定。沿用本次明确的目标和事实，缺少时再看已保存值。只补问当前确实需要的未知或冲突项。关卡不补普通资质，预约等场景不问不适用项，读取失败不当作未填写。独立资质页的游戏情况只有联网、内购、IP 或代理发行。编辑资料办理 AI 声明时沿用同一答复。`assessment.declared_app_features` 回显已保存的判断依据，字段缺失时保留为待确认。旧版接口只回显 `declared_internet_required` 时，用它核对联网声明。开预约时先核对开发者实名认证或豁免，玩家测试和正式上线时再核对适用的材料。

| 判断依据 | 草稿字段 | 怎样确认 |
| --- | --- | --- |
| 发布目标 | `release_intent` | 先区分当前版本已选分发状态、历史计划与本轮目标。目标影响本次判断且仍未明确时，才问预约（`pre_registration`）、玩家测试（`testing`）或正式上线（`launch`）。只读试算不改变目标。明确要求保存时，按[发布目标](taptap-suite/references/taptap-qualification/references/qualification-analysis.md#发布目标)核对接口并保存。 |
| 运行形式 | `package_types` | 核对包体绑定和已保存的声明。支持 Android APK（`apk`）、Windows（`windows`）、TapTap 小游戏（`mini_app`）、H5（`h5`）、TapTap 制造（`spark`）。纠正其他事实时省略此字段。漏存包体声明时见[资质草稿](taptap-suite/references/taptap-qualification/references/qualification-draft.md)。 |
| 需要联网服务 | `is_internet_required` | 游戏是否需要登录、联机、服务端配置等联网服务？包含排行榜、云存档等弱联网功能也算联网。按[包体联网检测](taptap-suite/references/taptap-qualification/references/qualification-analysis.md#包体联网检测)核对扫描结果与声明。 |
| 有应用内付费 | `has_in_app_purchase` | 游戏是否有充值、内购、订阅等应用内付费？ |
| 使用 IP 或代理发行 | `has_ip_authorization` | 游戏是否涉及改编授权、独代、联合发行等？自行发行且涉及第三方授权内容时，建议上传相关授权证明。 |
| 接入生成式 AI 服务 | `has_ai_content` | 仅当前需要办理声明且无明确答复时问一次“游戏内是否接入生成式 AI 服务？”例如在游戏中调用 DeepSeek、豆包。开发者不确定时保留为待确认。 |

- 仅在开发时用 AI 制作素材或编写代码不算游戏内接入，不追问素材来源，也不用它推翻已有答复。转交资质流程时沿用同一答复，将[AI 接入声明](taptap-suite/references/taptap-qualification/references/qualification-materials.md#ai-接入声明)与本次要保存的判断依据合并预览，只确认一次，不先单独保存判断依据。
- 「资质认证 → 判断依据」没有文字剧情模拟选项，当前版号规则不以此为判断条件，不主动追问。只在用户明确要求纠正历史值时修改 `has_text_story_simulation`。版号要求按[资质分析](taptap-suite/references/taptap-qualification/references/qualification-analysis.md)中的实际原因说明。
- 缺失项保留为未确认（`unknown_facts` / `QUALIFICATION_FACTS_UNCONFIRMED`）。只读分析不写事实。用户确认变更后，转 `taptap-qualification` 通过 `save-draft` 的 `app_features` 保存并重新读取 assessment。
- **ICP 与防沉迷**。按当前清单核对 Tap 小游戏、联网 APK 和联网 H5 / Spark 的 ICP 要求。H5 / Spark 还取决于服务端开关。APK 的资料页防沉迷字段用 `apk_anti_addiction_status`，未接入时先询问是否授权 TapPlay，得到确认后再写 `apk_sandbox_authorized=true`。Windows 用 `pc_game_anti_addiction_status`。仅有 H5、Spark 或 Tap 小游戏包体时，跳过这两个客户端字段。TapPlay 豁免只按实际评估用于 APK，不覆盖 Windows 或含内购的 Tap 小游戏。小游戏材料按[小游戏专用材料流程](taptap-suite/references/taptap-qualification/references/material-handoff-resume.md)办理防沉迷。
- 核对已存预约的完整清单时按[发布目标](taptap-suite/references/taptap-qualification/references/qualification-analysis.md#发布目标)只读试算正式上线清单，不能写回目标或套用到预约预检。提审前结合 `app analyze-status` 和 assessment 逐项说明当前发布目标的待办、完整适用清单（含适龄、认证或豁免）、未知与冲突，再执行正式预检。`QUALIFICATION_INCOMPLETE` 仅反映部分材料缺口，仍需以实际预检确定提审阻塞项。

## 6. 提审

先按[提审意图门禁](taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md#提审意图门禁)确认当前请求。拿到预检回执后，按[预检结果口径](taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md#预检结果口径)解释结论并引导下一步。提审步骤、风险确认和提交失败恢复按同一文档中的流程处理。

## 7. SCE 协议

关卡 / TapTap 制造游戏会在 `app analyze-status` 报 `SCE_AGREEMENT_REQUIRED`（未签《创意工坊内容授权协议》）。**体检阶段就引导签约**，不要等 submit：

1. 展示协议名称与 url（`https://www.taptap.cn/doc/ugcgame-agreement`）；
2. 用户在当前对话**明确同意**后调 `call_tool(name:"app agree-sce-agreement", args:{app_id:"<appId>", developer_id:"<developerId>", yes:true})`；
3. 重查 `app analyze-status` 确认 blocker 消失。

`--yes` 不代表协议同意；不得自行声称已同意，也不得补造其它字段或 flag。用户不愿用 CLI 签时给 url 引导去后台签，签完回来重查。

## 8. 发布与生命周期

- 发布前按[正式发布](taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md#正式发布)核对目标端，说明各端过审后的实际状态。仅在仍有“敬请期待”入口时提醒用户，该端不会随版本发布自动开放。
- 生命周期动作先用 `app list-versions` / `app get-version` 读当前状态；业务事件以 `get-version` 的 `last_event`（或 `logs[].event`）为准：`schedule_cancelled` 不是审核驳回。
- 定时版本通常由平台自动发布；若 `status="scheduled"` 且 `release_time <= 当前时间` 仍未上线，可在展示影响并取得明确确认后调 `app publish-scheduled-release`，成功后重读版本与分发状态。人工确认后状态漂移必须重新读取。
- `app submit-review` / `publish-scheduled-release` 或其它发布动作成功并读回状态后，按共享"运营阶段手册交接"输出一个阶段匹配的官方手册：预约/首曝要求可见分发状态文案明确包含"预约"；首次上线要求完整历史无 `online` / `offline` / `published` 证据；已有任一发布历史的再次提审、版本更新或上线后运营用长线运营手册；状态冲突或历史不完整时只给快速入门总入口。识别正本见 [operation handbooks](taptap-suite/references/operation-handbooks.md)。
- 审核中用当前审核结果核对进度，定时待发用版本详情读取自动上线时间。用户只问进度时报告当前状态，有调整意图时按对应状态提供可用操作。

## 9. 输出与后续检查

- **以证据为准**：此前建议的上传/回填/补充动作，若没有成功结果和当前状态证据，仍列为未完成。
- 完成判据按用户目标和同一资源核对：dry-run 只支持预览；保存须核对目标字段写入回执或写后当前值；包体二维码只支持自测入口，绑定须核对目标槽位；提审受理看对应版本的提交回执/审核中状态，上线须有上线状态。无关读取、任意 ID 或 HTTP 200 不足以证明目标完成；缺证据说“未确认”，不等同业务失败。
- 创建成功后、资料或素材写后读回后、正式提审前，主动提示用户按规范完善素材：游戏图标、简介、开发者的话、游戏截图、宣传图、实机视频及当前页面可见且适用的首页推荐素材选项。系统默认图标仅用于完成游戏创建，不代表已通过素材审核；如未替换为符合要求的正式图标，可能导致素材审核不通过并影响首页或编辑推荐展示。是否构成提审 blocker 必须按当前字段 `state="required"`、服务端预检结果或适用的官方物料要求判断，不得把整张清单无条件标为必填。
- 首次汇总必补项和建议，写后只更新变化。新候选按场景逐项列实际绝对路径，宿主支持时逐张展示，否则说明无法展示并逐行列出路径。已确认且未变的素材不重复展示。
- 本次读取确实缺图片素材时，先问是否有可用的本地素材或真实游戏截图；确认没有后再问是否为图标/宣传图/Windows 素材生成本地候选，并转 materials 手册。**不得为缺失的游戏截图生成虚构画面，必须要求用户提供真实游戏截图。**
- 资料/版本审核通过 ≠ 素材审核通过 ≠ 具备首页推荐资格。非必填项只说明官方文档明确的展示/分发条件，或当前状态能直接证明的影响；首页编辑推荐图缺失时只说明官方要求的专属栏目展示限制，**不得**断言会导致只能搜索/分享访问、降流或确定流量处罚。
- 官方规则只引用 [游戏物料要求](taptap-suite/references/material-requirements.md) 列出的 TapTap 官方文档及对应章节；字段必填性、当前缺口和服务端阻断以本次 `app get-module` / `prepare-review-snapshot` / `app precheck-review` 的真实返回为准。
- 面向用户用业务名称说明修改前后的内容、保存结果、版本状态、风险和下一步；说明状态对当前操作的影响，不默认输出完整 raw JSON 或 schema，不展示字段名、状态码或数值枚举。

# Qualification analysis

## 读取与能力判断

确认开发者和游戏后，用 `qualification get-assessment --json` 查询本次资质要求和办理进度。一次评估覆盖这款游戏的各项材料。已有评估结果时，无需再调用 `get-status` 复核。部分结果也要保留，并指出具体哪些项目仍待确认。用户还问资料缺项时再查资料，问到绑定时再用 `app list-packages` 核对目标版本。审核中或待发布的版本仍按该版本分析。

沿用同一游戏及包体范围内已确认的答复和已保存的事实。当前说法与草稿不同，先说明差异，仅在用户要改时准备保存。独立资质页的“游戏情况”只有联网、应用内付费、使用 IP 或代理发行。关卡不补问普通游戏情况。只读试算、读取失败或当前目标不适用（`not_applicable`）时不追问。仅在本次实际办理 [AI 接入声明](taptap-suite/references/taptap-qualification/references/qualification-materials.md#ai-接入声明)且没有明确答复时问一次。

独立资质页优先按已声明的运行形式规划。`get-assessment` 的 `package_types` 优先取当前版本的实际绑定，缺少绑定时才可能来自声明。核对绑定看 `current_bindings`。两者不同时分列评估依据和 `declared_package_types`。需要复现独立页清单时才用后者作为 `preview-assessment` 的 `app_features.package_types` 试算，实际办理仍看原评估。

- 创建时已保存 H5 类型，首包上传前即可按实际声明查资质。同一游戏有多个 H5 版本时共用本次评估，扫描、绑定或提交指定包体时再核对具体版本。
- 已声明 APK 和 Windows、只绑定 APK 时，分别说明已声明的平台和已绑定的平台。资质缺项以本次评估为准。用户问“再上 Windows 会怎样”时，用 `preview-assessment` 按两种类型一起试算材料要求。办理渠道和已生效的材料仍按当前记录说明。
- 安卓商店页附带小游戏试玩时，保留 APK 主包，另用试玩槽位。`preview-assessment` 试算包体组合时可以指定类型，无法指定试玩槽位。规划阶段说明当前 APK 的资质，以及配置试玩后要重新查询的材料域。不要用 APK 加 `mini_app` 的类型试算断言试玩一定新增 ICP 备案、防沉迷或其他材料。
- 同时规划 Windows 和商店页试玩时，只用 APK 和 Windows 试算双端材料，把试玩的增量单独列为待确认。已配置试玩时，查实际评估，按返回的办理域逐项说明。
- 包体类型无法确认时仍可查询已知材料。只有本次创建回执明确为 `created:true`、`package_type_saved:false`，且保留了原选择时，才按[创建后补存流程](taptap-suite/references/taptap-qualification/references/qualification-draft.md)在同一游戏补存。只读查询不触发补存。

`assessment` 的解释：

| 字段 | 用法 |
| --- | --- |
| read_state | complete / partial；partial 保留成功域，失败域的状态为空并附 read_error，不变成 pending_upload |
| material_summary | 已保存材料摘要，含适龄、版号、软著、各包体 AI 证明和隐私政策。编辑前复核，不回显主体证件或联系人 |
| reviewing_material_summary | 仅含实际在审范围内的材料摘要。与已保存内容分开说明，旧接口缺少此字段时不从草稿推断在审值 |
| requirements | 当前目标的清单，含适龄。已存预约时另查[正式上线清单](#发布目标) |
| privacy_policy_modes | 只按 `allowed` 提供客户端隐私政策选项，见[客户端隐私](taptap-suite/references/taptap-qualification/references/qualification-materials.md#客户端隐私政策) |

| declared_app_features | 已保存的发布目标、运行形式和游戏情况。只使用实际返回的值，保留明确的 `false`，字段缺失时说明尚未确认。 |
| unknown_facts | 服务端列出的待确认事实。即使某项已从列表移除，也无法从列表推断它的布尔值。各项的含义见[资质判断依据](taptap-suite/references/taptap-app-edit/references/app-edit-execution-rules.md#5-资质编辑资料时收集判断事实)。 |
| package_types / declared_package_types / package_conflict | 展示分析依据与声明；仅按服务端 conflict 判定是否需要核对，声明内包体尚未全部绑定不算冲突 |
| target_source | unpublished 优先，再 published，再 declaration；可编辑性另判 |
| submission_eligibility | `state` 为 `eligible`（含豁免）、`blocked` 或 `unknown`。按 `reason` 说明原因，字段缺失不推断通过 |
| confirmation_guarantee | preflight_only_no_atomic_cas：仅检查执行前的变更，无法防止检查后其他操作者同时修改 |

逐项读取审核状态、是否已生效、是否已保存材料、办理渠道及提交/撤回阻塞项。混合包体按[材料域](taptap-suite/references/taptap-qualification/references/qualification-draft.md#小游戏域材料边界)分别说明，每项只判断对应范围。驳回原因取自 `reason` / `field_reject_reasons`；提交后用 `submitted_fields` 核对审核范围，适龄也按此处理。材料已经生效与修改申请被驳回可以同时成立，是否允许继续操作应根据阻塞项和服务端校验判断，不能只允许 `uploaded` 状态。

当前资质是否满足要求，以 required 项的 `effective_approved` 为准：true 表示已有生效材料，false 表示尚未生效，null 或缺失表示无法确认。`status` 描述申请进度，不能覆盖生效结论。

例如，`effective_approved=true` 且 `status=reviewing` 时，说明当前资质有效、修改申请审核中；`status=rejected` 时，说明当前资质仍有效、修改申请被驳回，应展示驳回原因，不把当前资质列为缺口。首次提交且 `effective_approved=false` 时，即使已保存或正在审核，也仍待完成。read_state=partial/unknown、未知事实、冲突、读取失败或资格 unknown 必须单独展示；非必须空槽不列入缺口。资质齐全、可提审、已发布、分发开放分别确认。

## 资质名称与审核进度

按下表核对 `requirements[].subject` 和材料。回复时使用开发者在表单上看到的材料名称，具体写法见[面向用户的回复](#面向用户的回复)。

| subject | 材料名称 | 需要的材料 / 下一步 |
| --- | --- | --- |
| `privacy-compliance` | 隐私合规 | 客户端按可用方式填写，小游戏单独声明 |
| `anti-addiction` | 防沉迷合规 | 防沉迷接入方式与对应材料 |
| `ai-declaration` | AI 接入声明 | 沿用游戏内是否接入生成式 AI 服务的答复。适用时未接入也须明确声明，见[合并保存](taptap-suite/references/taptap-qualification/references/qualification-materials.md#ai-接入声明) |
| `age_grade` | 适龄分级 | 适龄等级及审核 |
| `game-license` | 游戏版号 | 版号批文与扫描件 |
| `icp-filing` | ICP 备案 | 常规 APK 核对核准号、主办方信息和包名，无需核准截图。小游戏另查备案进度 |
| `software-copyright` | 软件著作权 | 登记号与证书 |
| `authorization-letters` | IP 授权书 | 授权书文件 |
| `security-assessment` | 安全评估 | 安全评估报告 |

只把必需或用户确认适用的材料列入待办。缺材料时说明要准备什么。草稿已保存且待提交时，说明还要提交审核。审核中说明已提交、正在等待结果。被驳回时说明原因和需要修改的内容。已有生效材料时，分别交代当前资质与修改申请的进度。

`status` 描述草稿或申请进度，`effective_status` 描述当前生效情况。`uploaded` 只代表已保存。`pending_upload` 单独不能证明没填过材料。

H5、Spark 和 Tap 小游戏的独立隐私声明保存后，资质汇总仍可能显示 `pending_upload`。已有 `app +readiness` 结果时核对 `review.privacy`。缺少进度或需核对 `submit_blockers` 时查 `qualification get-privacy-progress`。若 `review_state=draft`，说明草稿已保存、待提交审核。只按实际缺项提示补充，不要仅因预检提示“待补齐”要求重填。`effective_state=not_set` 时说明线上尚未生效，已有生效声明时单独说明。混合包体的普通应用材料另行核对。

保存 AI 声明或资质材料后，重新查询 assessment，按该项的 `material_summary`、`has_saved_material` 和 `status` 说明已保存内容及审核进度。快照变化只表示两次查询的状态有差异。

## 包体联网检测

直接使用同次 `get-assessment` 的 `data.result.assessment.package_network_status`，按类型和版本核对联网声明。声明未知时，服务端可根据适用的包体证据评估 ICP。检测结果不代表用户已作答，不据此写入声明，也不触发隐私扫描。

- `is_networked` 是汇总结果，`h5_networked` 和 `maker_networked` 分别是最新 H5 包和 TapTap 制造的检测结果。有多个 H5 版本时，只把这一信号归于最新 H5 包。当前绑定或拟提交的其他版本仍需单独核实。任一项为 `true` 就有联网检测依据。按实际返回的来源向用户说明，例如“最新 H5 包检测到联网功能”。只有汇总项为 `true` 时报告“包体检测到联网功能”。检测结果不能定位具体文件、域名或登录功能。没有任何一项为 `true` 时，区分以下两种结果。无论哪种，填“否”都需要开发者确认游戏运行可完全离线。

  | 汇总 | H5 | TapTap 制造 | 告知开发者 |
  | --- | --- | --- | --- |
  | `false` | 例如 `false` | 例如 `null` | 包体未检测到联网功能。某类包体没有结果时，保留已有的明确汇总结论。 |
  | 缺失或 `null` | `false` 或未知 | `false` 或未知 | 联网检测的汇总结果尚未确认。只说明已返回的分项结果。 |

- 扫描命中后先看 `icp_gate_enabled`。值为 `true` 或开关值缺失时，核对联网声明。值为 `false` 时，仅在运行形式含 APK 或原生 TapTap 小游戏时提醒。例如，TapTap 制造与 Windows 混合且开关关闭时，跳过提醒。运行形式优先取非空的 `declared_package_types`，否则看 `package_types`。包体冲突或类型待确认时，先请开发者核对运行形式。当前目标不适用时不追问，各项材料是否必需以本次资质清单为准。
- 按 `get-assessment` 的输出 schema 选取联网声明。schema 声明 `declared_app_features` 时，读取 `data.result.assessment.declared_app_features.is_internet_required`。保留明确的 `false`。字段缺失或为 `null` 时仍为未确认。仅当旧 schema 没有 `declared_app_features` 时，才读取 `data.result.assessment.declared_internet_required`。
- 适用的检测结果为联网且声明为 `true` 时无需补问。若声明为 `false` 或未知，说明检测来源。只读咨询不追问。正在编辑且确需核实联网功能（含弱联网）时，才询问是否更新声明。已明确维持原声明时沿用答复。
- 旧版接口没有 `package_network_status` 或本次读取失败时，说明扫描结果尚未确认。如果用户需要核实，给出该游戏[当前环境的资质认证页](taptap-suite/references/taptap-qualification/references/qualification-draft.md#敏感资质页面交接)。

开发者确认要追加联网声明时，取本次 `data.result.snapshot`，将以下两项写入 `qualification-correction.json`，按下节的 `save-draft --dry-run` 预览。同一游戏只更新联网一项。用户确认预览后用相同幂等键保存，快照过期则重读并重新预览。保存后回读同一游戏的 `get-assessment`，按上述 schema 选取联网声明。仅在读到 `true` 时确认已保存为联网，同时说明 `icp-filing` 要求与待确认项。未回显声明时，只报告保存回执和实际可查的资质结果。

```json
{
  "expected_snapshot": "<刚读取的 snapshot>",
  "app_features": {"is_internet_required": true}
}
```

## 纠正已填事实

文字剧情模拟不会单独触发当前资质试算中的版号要求，不主动追问。如果用户想先查看纠正历史值后的清单，调用 `qualification preview-assessment`，传入同一游戏的 `--app-id`、`--dev-id` 和 `--data @qualification-scenario.json`。以下示例按测试阶段试算，其他条件沿用当前资料。

```json
{
  "app_features": {"release_intent": "testing", "has_text_story_simulation": false}
}
```

用 `data.result.assumed_app_features` 说明假设，按 `data.result.assessment.requirements` 的 `requirement` 和 `requirement_reasons` 解释预计要求。`declared_app_features` 仍表示真实保存的值。办理域、材料进度、托管和提交资格仍属当前游戏，不能据此断言假设包体能否办理。试算不改草稿，也不用试算快照写入。旧版接口未提供试算时只报告当前评估，`save-draft --dry-run` 仅预览保存请求。

例如，开发者已明确确认游戏不含文字剧情模拟，并要求把历史误填的选项改为“否”时，只修改这一项。

1. 对同一游戏调用 `get-assessment`，记录待纠正的原值和 `data.result.snapshot`。
2. 将当次快照和要纠正的字段写入 `qualification-correction.json`，预览同一游戏的草稿变更。

   ```json
   {
     "expected_snapshot": "<刚读取的 snapshot>",
     "app_features": {"has_text_story_simulation": false}
   }
   ```

   ```text
   call_tool(name:"qualification save-draft", args:{
     developer_id:"<developerId>", app_id:"<appId>",
     data:"@qualification-correction.json", idempotency_key:"<draft-key>", dry_run:true})
   ```

3. 用户确认预览后，用同一输入和幂等键将 `dry_run` 换为 `yes` 保存。若快照冲突，重读后重新确认。
4. 重新调用同一游戏的 `get-assessment`，核对 `data.result.assessment.declared_app_features.has_text_story_simulation` 与用户确认的值。读到 `false` 才能确认已保存为“否”。值不符或缺失时说明实际读到什么，保留写入回执，不重复写。


解释版号要求时读取 `game-license` 的 `requirement` 和 `requirement_reasons[].because`。`source=rule` 可能是内购，`source=upstream` 表示上游审核要求。多项命中逐项说明。驳回原因仍读 `reason` 和 `field_reject_reasons`。

旧版接口没有回显剧情值或必需原因时，分别说明尚未确认的项目。可报告实际返回的版号要求、`unknown_facts` 和办理条件。快照变化或未知列表减少不能证明剧情已保存为“否”。

## 信息不完整时的处理

查询失败或缺少 assessment 时，说明无法完成资质核验，重新查询或前往开发者后台核实。不得把缺失字段或没有警告解释为资质齐全。

声明 APK+Windows、当前只绑定 APK 或 Windows 时，说明其余包体尚待准备，按包体流程继续；不要求仅为集合不相等而前往网页。无冲突不等于包体全部就绪，仍以包体状态及正式预检判断。

### H5 自身 ICP 与前置广告备案

资质卡优先使用小游戏域 `evidence.h5_self_icp_status` 展示自身 ICP。只在办理广告前置备案时另看 `h5_pre_filing_status`。不能把前置备案驳回当成游戏自身 ICP 驳回。证据缺失时查备案进度，不根据汇总状态猜测单项结果。混合包体同时列出客户端核准进度，实际发布和广告准入继续以对应预检为准。

## 发布目标

规划沿用用户本轮明确目标。核对资料编辑页时，先看当前版本 Android、iOS、PC 已选分发状态（`region_flag_android`、`region_flag_ios`、`region_flag_pc`），不把可选项当成已选值。跨平台按优先级取首个命中项，0 按正式上线，4 在资质规划中按测试，3 或 1 按预约。分发选项名称沿用页面原文，4 也可能显示“正式上线（试玩形式）”。没有对应状态再参考历史计划 `assessment.declared_app_features.release_intent`。均不明确时可预览完整清单，只有当前操作确需明确目标时才询问。当前分发、历史计划与本轮目标不同时分列说明，按需只读试算，不改写草稿。

- 开放预约（`pre_registration`）先核对开发者认证或豁免，按本次资料预检说明实际阻塞。
- 已保存预约目标的游戏，查独立资质页完整清单时用 `qualification preview-assessment` 只读试算 `{"app_features":{"release_intent":"launch"}}`。需同时核对运行形式时，把声明的 `package_types` 放进同一次试算。保留原评估，分列“本次预约还缺什么”和“正式上线还需准备什么”。试算失败时说明上线清单未确认。不得把试算结果、目标或快照用于写入、判断当前生效情况或阻断预约。
- 玩家测试（`testing`，小范围邀请测试或公开测试）和正式上线（`launch`）核对各自目标下的完整适用项。目标与已保存值不符时，试算只能说明预计要求。实际提审看对应版本、资格、分发条件和预检结果。

用户明确要求把发布目标保存为测试时，先检查 `schema qualification save-draft` 的 `app_features.release_intent`。支持时用同一游戏的最新快照预览以下变更，确认后按[纠正已填事实](#纠正已填事实)保存，再读 `declared_app_features.release_intent` 核对是否为 `testing`，说明本阶段的资质要求。预约和正式上线分别使用 `pre_registration` 和 `launch`。旧版接口缺少此字段时，说明当前只能按目标规划，跳过写入。

```json
{
  "expected_snapshot": "<刚读取的 snapshot>",
  "app_features": {"release_intent": "testing"}
}
```

普通 Windows 游戏免费、离线且没有版号时，可先规划预约或心愿单（PC 页面显示“敬请期待”），再按实际准入开展免费小范围邀请测试。游戏仍是草稿时先读该版本、包体和可选分发状态。尚无可用测试包或准入未确认时，把开测列作后续计划。

- 读 `platform-status` 的 `region_flag_pc` 可用选项。普通 Windows 游戏无已过审版号时，分发状态可选**正式上线（试玩形式，底层值 4，页面展示【测试】标签）**；无版号不能选 0（直接正式上线），0 需要版号通过审核。只想展示游戏时，核对开发者认证或豁免、当前可选的“预约”或“敬请期待”，以及资料审核状态。个人开发者也按当前游戏的实际条件判断。[分发字段与门槛](taptap-suite/references/taptap-app-edit/references/app-edit-field-map.md#字段可见性与按平台--类型的条件渲染)
- **免费小范围邀请测试或公开测试**使用独立的测试计划。PC 免费测试不要求版号，仍要核对防沉迷、测试环境、版本和已有计划。小范围邀请测试（CBT）先查 `get-test-plan-policy` 的准入、名额和时长，在发放资格时选择 Windows。公开测试（OBT）在创建计划时选择 Windows。付费测试另有版号和防沉迷要求。[测试计划流程](taptap-suite/references/taptap-test-plan/MANUAL.md) · [官方 PC 游戏上架指南](https://developer.taptap.cn/docs/pc-store/guide/document-guide/)

## H5 与创意工坊升级

身份以服务端保存的 is_level 为准，H5 不等于关卡。普通离线 H5 正式上线时仍需隐私、AI 声明和适龄；未知事实由服务端标识，不在手册里复制计算矩阵。关卡不适用普通上架资质。日常维护按[独立隐私声明](taptap-suite/references/taptap-qualification/references/material-handoff-resume.md#隐私声明办理流程)核对准入，可单独保存和提审，不触发升级。仅为创意工坊升级提交隐私声明时，需核对所选包体的完整扫描报告。


升级独立查询 `entry_enabled`、`can_apply`、目标包匹配及各 blocker。H5 自身 ICP 不是升级前置，隐私审核中不自行增加门槛；Maker 不能继承 H5 豁免。选包、备案、签约转开发者后台；有限“不处理个人信息”声明依 [创意工坊升级](taptap-suite/references/taptap-app-edit/references/app-edit-level-upgrade.md) 的独立确认流程。升级必须单独确认。成功后按 [升级后的资料与资质检查](taptap-suite/references/taptap-app-edit/references/app-edit-level-upgrade.md#升级后的资料与资质检查) 重新核对身份、资料及完整资质；已生效且仍适用的材料复用，审核中不重复提审。只处理实际缺项或需修改材料，升级成功不代表资料已提审或游戏已上线，不自动发布。

## 开发者后台交接

告诉用户要在哪个游戏、哪个资料版本中填写或核对哪项材料，为什么需要到开发者后台办理，以及完成后 CLI 将查询什么。按[资质页面交接](taptap-suite/references/taptap-qualification/references/qualification-draft.md#敏感资质页面交接)给出公开入口或后台菜单路径。

主体认证、证件、联系人、ICP 主体信息和复杂隐私正文由用户在开发者后台填写；CLI 不支持的材料保存、文件上传、升级选包/备案/签约或整单撤回，也由用户在对应页面办理。各类游戏的隐私、防沉迷和备案分工见 [全类型资料交接与接续](taptap-suite/references/taptap-qualification/references/material-handoff-resume.md)。完成页面操作后，CLI 查询对应资质、升级或版本状态，确认结果后再继续；尚未完成、没有权限、链接失效或查询失败时，明确保留待办，不能仅凭用户返回就认定成功。

## 面向用户的回复

提问和回复沿用表单名称（如 ICP 备案、IP 授权）和选项。用户问“要填哪些字段”时，列出材料名称、要填写的内容和可选值。保存后先回读，说清保存了什么、是否已经提交审核，再说明还要谁做什么。资料检查有提示时，按本次检查结果说明具体缺项及其影响。字段名、英文状态、布尔值、快照和检查代码留作执行核对。用户明确要求接口或调试细节时才按需提供。附查询说明或执行记录时使用能看懂的链接名称。[共享用语规范](taptap-suite/references/shared-execution.md#面向用户的用语)

以下示例适用于编辑资料且需要办理 AI 声明。只问本次缺少的信息，已有接入答复时跳过 AI 问题，否则只问一次。声明与本次资质判断依据一起预览和确认。按收集信息、确认保存和读回结果分步回复。

> 游戏是否需要联网？是否有内购？是否使用 IP 或代理发行？游戏内是否接入生成式 AI 服务？仅在开发时使用 AI 制作图片、音乐或编写代码不算接入。

> 这款 H5 游戏无需联网、无内购，不涉及 IP 授权或代理发行，游戏内未接入生成式 AI 服务。确认将这些信息和 AI 接入声明一起保存到草稿吗？

> 已保存 H5 游戏的资质判断依据和 AI 接入声明，还没提交审核。

已接入生成式 AI 服务时，草稿可暂缺截图。提审前每个接入的包体需一张带“AI 生成内容”标识的游戏内截图，限 JPG、JPEG 或 PNG，每张不超过 10 MB。APK、Windows 分别核对，H5、Tap 小游戏和 TapTap 制造共用一组截图，详见 [AI 接入声明](taptap-suite/references/taptap-qualification/references/qualification-materials.md#ai-接入声明)。删除已有证明时，在同一次保存预览中说明影响范围并取得明确同意。

适龄分级单独办理。用户已确认分级且读回保存结果后，可以这样回复。

> 已保存适龄分级（8 岁以上），还没提交审核。

**H5、Spark 和 Tap 小游戏的隐私声明**。缺少声明且用户正在办理时，说明两个选择的后果。游戏自身及接入的第三方服务都要算在内。已明确的选择直接沿用。下面的提问适用于当前环境支持保存首份草稿的情况。用户只问进度时，说明当前状态即可。

> 游戏或接入的第三方服务是否收集或处理玩家的个人信息？选“否”可以保存“不处理个人信息”的声明草稿，好友、昵称头像、相册等功能可能受限。选“是”请到开发者后台填写实际处理的信息、第三方服务、留存期限和联系人。

查询或保存后按独立隐私进度回复，明确说明当前声明为“处理个人信息”“不处理个人信息”，或“尚未确认”，再交代草稿或审核进度。只在实际需要时说明缺项。审核编号、快照、包体编号、报告标识、零值计数及命令留在执行过程。写入回执记录当次操作受理时的状态，重放同一请求仍可返回旧回执。用同一账号查询最新进度后，若草稿已保存且没有待补项、用户尚未授权提审时，回执可以这样写。

> “不处理个人信息”的声明草稿已保存。当前无需补填联系人或留存期限，还没提交审核。确认将这份声明提交审核吗？

普通独立隐私声明核对后可直接提审，不必选包或准备报告。仅用户明确要求扫描，或旧接口明确要求包体和报告时，按[隐私声明办理流程](taptap-suite/references/taptap-qualification/references/material-handoff-resume.md#隐私声明办理流程)办理。准备报告不会提交声明，提交受理后才说明正在审核。

需要解释耗时时，按 `_notice.privacy_timing` 说明。直接提审只说明提交耗时（`total_ms`），包体核对耗时（`package_check_ms`）为 0。涉及包体时可分别说明核对和请求耗时（`request_ms`）。请求包含通信和服务端处理，计时不含后续审核。缺少计时时不从对话时长推算。

本次申请的审核进度和线上正在生效的声明分别读回。生效状态未知时保留这个不确定性。仅有审核中写入回执时，可以这样回复。

> 本次提交受理时，“不处理个人信息”的声明已进入审核。最新进度和线上生效状态暂未查到。

询问整版能否提交、资质是否已经生效或版本是否上线时，可用 `app +readiness` 汇总当前事实。独立资质在审只说明本次申请进度；报告中的整版阻塞以提交层为准。

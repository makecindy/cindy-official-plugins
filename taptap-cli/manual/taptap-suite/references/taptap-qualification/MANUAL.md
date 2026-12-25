# TapTap CLI 插件:上架资质(qualification)

本手册用于查询游戏上架资质、补充非敏感材料和办理资质审核。资料版本的提审与发布由 app-edit 手册负责。命令行示例按 taptap-suite 手册的映射表转成 call_tool 调用。整版自查用 `app +readiness`。

**CRITICAL — 使用 `qualification get-assessment` 并传 `json:true` 读取资质要求、状态、材料摘要和确认标识。`read_state=partial/unknown` 或材料域返回 `read_error` 时,保留已查明的结果并列出无法确认项;不能凭游戏类型或经验补全结论。**

**CRITICAL — 敏感资质只转开发者后台页面填写。命中敏感资质类型或敏感字段时,不通过 CLI 直写,也不声称已保存。**

按[材料域](taptap-suite/references/taptap-qualification/references/qualification-draft.md#小游戏域材料边界)分别核对客户端、小游戏的隐私、ICP 和防沉迷。通用 `qualification submit` / `withdraw` 只办应用资质。关卡日常隐私走[独立声明](taptap-suite/references/taptap-qualification/references/material-handoff-resume.md#隐私声明办理流程)，仅[创意工坊升级](taptap-suite/references/taptap-app-edit/references/app-edit-level-upgrade.md#不处理个人信息的声明)走升级流程。

**CRITICAL — 从 `assessment.requirements` 读取完整清单,包含适龄。`required` 项以 `effective_approved` 判断当前资质是否有效:false 列为待完成,null 或缺失列为无法确认;`status` 单独说明本次申请的审核进度。存在未知事实、包体冲突或无法确认的提交资格时,不能总结为齐全。CLI 与插件手册不自行计算业务规则。**

**CRITICAL — 按[包体联网检测](taptap-suite/references/taptap-qualification/references/qualification-analysis.md#包体联网检测)核对检测与声明。沿用已知目标和事实,只补问当前适用且影响判断的未知或冲突项。关卡、预约中不适用的项目和读取失败的项目不追问。独立资质页的游戏情况只核对联网、内购、IP 或代理发行。包体冲突时展示绑定与声明,引导后台核对。**

提问、进度和回执用[业务用语](taptap-suite/references/taptap-qualification/references/qualification-analysis.md#面向用户的回复),如“我在查隐私声明是否已提审”。

仅当本次需要办理[AI 接入声明](taptap-suite/references/taptap-qualification/references/qualification-materials.md#ai-接入声明)且缺少明确答复时，问一次“游戏内是否接入生成式 AI 服务？”开发时用 AI 制作素材、写代码不算接入。沿用已有答复，声明与资质判断依据合并预览，一次确认后保存。

首次办理独立隐私声明时，未明确才问“游戏或接入的第三方服务是否收集或处理玩家的个人信息？”选“否”且允许首次保存时，把好友、头像、相册等功能可能受限的影响并入草稿保存确认。选“是”时由本人在开发者后台填写，关卡日常维护进“游戏包体”。纯 Windows 和普通 APK 走“应用资质 → 隐私合规”。混合包体按本次评估的材料域办理。

## 快速决策

| 用户意图 | 首选调用 / 流程 |
| --- | --- |
| 缺 `developerId` / `appId` | 转 identity 手册查候选,不猜 ID |
| 查资质缺项或进度 | 每款游戏查一次 `qualification get-assessment`。已保存包体类型即可在首包前查询;多包体按评估分域说明 |
| 查整版资料或提审条件 | 用 `app +readiness` 查缺项;确认可编辑草稿能否提交时加 `with_precheck:true` |
| 试算内购或联网影响、纠正误填的事实 | 只问影响时试算。明确要求更改时保存并回读 |
| 安卓商店页附带小游戏试玩 | 先报 APK 资质。类型试算无法指定试玩槽位,配置后再查新增材料 |
| 设置发布目标、核对 Windows 正式上线（试玩形式）或免费玩家测试条件 | 按预约、玩家测试（小范围邀请测试 / 公开测试）、正式上线目标核对;明确要求保存时更新目标 |
| 保存应用资质域的版号、备案、隐私、AI、软著等非敏感材料 | `qualification save-draft`,用本次 assessment 的 snapshot 作 expected_snapshot,先 dry_run |
| 办理 H5、Spark 或 Tap 小游戏的隐私声明 | 用 `qualification get-privacy-progress` 核对已保存声明，预览并确认后直接提审。仅用户要求或旧接口必需时扫描；见[隐私声明办理流程](taptap-suite/references/taptap-qualification/references/material-handoff-resume.md#隐私声明办理流程) |
| 工具要求人工填写或涉及主体/证件/联系人 | 停止 CLI 写入并按游戏身份和材料交接开发者后台 |
| 适龄保存、提审、撤回 | schema 支持时使用独立 age-grade 命令;命令不支持时由用户在开发者后台办理,完成后 CLI 查询确认 |
| 提交资质增量审核 | `qualification submit`,先 dry_run |
| 撤回资质审核 | `qualification withdraw`,先 dry_run |
| 修改简介、图标、截图、主包体或整版发布 | 转 app-edit 手册 |

## 常用调用

```text
# 仅在核对当前已绑定槽位时读取(只读事实)
call_tool(name:"app list-packages", args:{developer_id:"<developerId>", app_id:"<appId>"})

# 读取完整资质评估(只接受 scope,不接受资质事实输入)
call_tool(name:"qualification get-assessment", args:{developer_id:"<developerId>", app_id:"<appId>", json:true})
# 读取独立隐私声明进度(H5/Spark/Tap 小游戏)
call_tool(name:"qualification get-privacy-progress", args:{developer_id:"<developerId>", app_id:"<appId>", json:true})

# 保存非敏感材料草稿(先预览;expected_snapshot 用本次 assessment 的 snapshot)
call_tool(name:"qualification save-draft", args:{
  developer_id:"<developerId>", app_id:"<appId>",
  data:{ qualification:{ qualification_type:"<type>", ... }, expected_snapshot:"<snapshot>" },
  idempotency_key:"<draft-key>", dry_run:true })

# 读取当前 schema(按需逐个确认)
call_tool(name:"schema", args:{_positional:["qualification","get-assessment"]})
call_tool(name:"schema", args:{_positional:["qualification","save-draft"]})
```

适龄使用独立命令,先读 schema 再调用;命令不可用时转开发者后台,不通过普通资料字段写入:

```text
call_tool(name:"schema", args:{_positional:["qualification","save-age-grade-qualification"]})
call_tool(name:"schema", args:{_positional:["qualification","submit-age-grade-qualification"]})
call_tool(name:"schema", args:{_positional:["qualification","withdraw-age-grade-qualification"]})
```

## 执行规则

- **提审前资质确认**。按[发布目标](taptap-suite/references/taptap-qualification/references/qualification-analysis.md#发布目标)核对实际预检。查已存预约的完整清单时用 `launch` 只读试算，区分认证或豁免、本次阻塞和后续待办。测试、上线核对完整适用项。建议不作阻塞。
- 缺 `developerId` 或 `appId` 时转 identity 手册;不要猜 ID。
- 不确定输入字段、资质类型、枚举或副作用时,先 `call_tool(name:"schema", args:{_positional:["qualification","<method>"]})`;reference 中的字段示例不是服务端实时 schema。
- 仅在核对绑定时查 `app list-packages` 的 `data.result.current_bindings`。查询失败仍报告已知资质,绑定标为待确认。写包体另取快照。
- 遍历 `assessment.requirements`。`pending_upload` 需结合已保存材料和办理进度判断。独立隐私声明已有草稿时，按[资质分析](taptap-suite/references/taptap-qualification/references/qualification-analysis.md#资质名称与审核进度)说明待提交和线上生效情况，避免要求重复填写。`uploaded`=已保存、`reviewing`=审核中、`rejected`=驳回、`approved`=通过。`read_state=unknown` 时状态省略，不猜状态。驳回读 `reason` / `field_reject_reasons`，提交范围读 `submitted_fields`，适龄同样按这些字段处理。
- 按 `requirements[].requirement` 分层,解释审核状态、`effective_approved`、已保存材料和动作阻塞;不要仅凭单一状态阻止 approved/rejected 后的合法修改重提。
- `assessment.submission_eligibility.state=eligible` 表示提交资格检查通过（含豁免）。能否提审看当前资料版本预检，列出阻塞项。主体认证按服务端状态，需办理时转开发者后台。
- 无未知/冲突、全部 required 项 `effective_approved=true` 且资格 eligible 才能说当前资质已确认齐全;这仍不等于已发布或分发已开放。
- 先排除与在审字段重叠的变更。可合并的草稿一起预览、一次确认。逐次传最新 `expected_snapshot`，先 `dry_run:true`，执行后读回。变更重新确认，超时先核实，保留幂等键。提审、撤回另行确认。读回按[审核结果](taptap-suite/references/taptap-qualification/references/qualification-lifecycle.md#提交与撤回)区分自动通过、恢复生效和审核中。
- 读取顶层 `ok` 和 `error.type` / `error.subtype`，结合 `data.result.assessment` 与 `version` 判断。没有 `data.result.ok`。按[面向用户的回复](taptap-suite/references/taptap-qualification/references/qualification-analysis.md#面向用户的回复)说明哪些资质有效、哪些申请在审核或被驳回、哪些事项无法确认，以及下一步；不要展示 assessment 字段名或状态码，也不附英文枚举作为解释。

## References

| Reference | 什么时候读 | 读取方式 |
| --- | --- | --- |
| qualification analysis | 解释 assessment、资格、未知事实、包体冲突与发布目标待办 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-qualification/references/qualification-analysis.md"})` |
| qualification draft | 保存材料、核对仍缺材料或页面填写交接 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-qualification/references/qualification-draft.md"})` |
| qualification materials | 构造具体 `qualification_type` 和 `qualification` | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-qualification/references/qualification-materials.md"})` |
| qualification lifecycle | 提交、撤回、适龄办理、判断审核范围和材料保留 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-qualification/references/qualification-lifecycle.md"})` |
| material handoff resume | 小游戏隐私/备案办理域与后台草稿接续、原因码处置 | `ghost_manual({ghost_id:"taptap-cli", path:"taptap-suite/references/taptap-qualification/references/material-handoff-resume.md"})` |

## 不在本手册范围

- 普通资料字段、主包体、整版提审和发布:转 app-edit 手册。
- 厂商实名流程本身:敏感主体信息到开发者后台页面填写。
- 小范围邀请测试（CBT）/ 公开测试（OBT）的玩家资格、资格批次和激活码:转 test-plan 手册。

非关卡 H5 游戏不沿用关卡豁免;材料、签约、备案和升级资格分别判断,见 [analysis](taptap-suite/references/taptap-qualification/references/qualification-analysis.md)。

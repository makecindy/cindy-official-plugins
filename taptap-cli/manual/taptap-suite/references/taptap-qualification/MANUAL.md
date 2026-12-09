# TapTap CLI 插件:上架资质(qualification)

本手册用于查询游戏上架资质、补充非敏感材料和办理资质审核。资料版本的提审与发布由 app-edit 手册负责。命令行示例按 taptap-suite 手册的映射表转成 call_tool 调用。整版自查用 `app +readiness`。

**CRITICAL — 使用 `qualification get-assessment` 并传 `json:true` 读取资质要求、状态、材料摘要和确认标识。`read_state=partial/unknown` 或材料域返回 `read_error` 时,保留已查明的结果并列出无法确认项;不能凭游戏类型或经验补全结论。**

**CRITICAL — 敏感资质只转开发者后台页面填写。命中敏感资质类型或敏感字段时,不通过 CLI 直写,也不声称已保存。**

**资质审核路径**。H5、Spark、Tap 小游戏的隐私与 ICP,以及 Tap 小游戏的防沉迷,按服务端返回的专用材料流程办理。跳过不适用项;普通应用、小游戏同时适用时分开核对。隐私声明见[审核进度](taptap-suite/references/taptap-qualification/references/material-handoff-resume.md#隐私声明办理流程)。创意工坊升级使用 app-edit 手册的升级隐私流程。纯 H5 / Spark 的防沉迷分别读取需求和动作条件。其余增量审核用 `qualification submit` / `withdraw`。

**CRITICAL — 从 `assessment.requirements` 读取完整清单,包含适龄。`required` 项以 `effective_approved` 判断当前资质是否有效:false 列为待完成,null 或缺失列为无法确认;`status` 单独说明本次申请的审核进度。存在未知事实、包体冲突或无法确认的提交资格时,不能总结为齐全。CLI 与插件手册不自行计算业务规则。**

**CRITICAL — 每次评估按[包体联网检测](taptap-suite/references/taptap-qualification/references/qualification-analysis.md#包体联网检测)主动核对扫描与联网声明。只询问未知、冲突或需纠正的事实。包体冲突时展示绑定与声明,引导后台核对。确认后只保存对应字段并回读。**

提问、进度和回执用[业务用语](taptap-suite/references/taptap-qualification/references/qualification-analysis.md#面向用户的回复),如“我在查隐私声明是否已提审”。

H5、Spark 或 Tap 小游戏办理隐私声明时,首次声明先问“游戏或接入的第三方服务是否处理玩家的个人信息?”开发者确认选“否”且当前环境支持首次保存时,可用 CLI 保存“不处理个人信息”的声明草稿。选“是”时,请在开发者后台填写隐私详情。纯 Windows 和普通 APK 走“应用资质 → 隐私合规”。混合包体按本次评估的材料域办理。

## 快速决策

| 用户意图 | 首选调用 / 流程 |
| --- | --- |
| 缺 `developerId` / `appId` | 转 identity 手册查候选,不猜 ID |
| 查资质缺项或进度 | 每款游戏查一次 `qualification get-assessment`。已保存包体类型即可在首包前查询;多包体按评估分域说明 |
| 查整版资料或提审条件 | 用 `app +readiness` 查缺项;确认可编辑草稿能否提交时加 `with_precheck:true` |
| 试算或纠正文字剧情模拟、联网、内购 | 只问影响时试算;确认要改时保存并回读该值及材料必需原因 |
| 安卓商店页附带小游戏试玩 | 先报 APK 资质。类型试算无法指定试玩槽位,配置后再查新增材料 |
| 设置发布目标、核对 Windows 正式上线（试玩形式）或免费玩家测试条件 | 按预约、玩家测试（小范围邀请测试 / 公开测试）、正式上线目标核对;明确要求保存时更新目标 |
| 保存应用资质域的版号、备案、隐私、AI、软著等非敏感材料 | `qualification save-draft`,用本次 assessment 的 snapshot 作 expected_snapshot,先 dry_run |
| 办理 H5、Spark 或 Tap 小游戏的隐私声明 | 用 `qualification get-privacy-progress` 查独立隐私进度。首次声明按是否处理个人信息分流,已保存草稿按用户意图接续 | [隐私声明办理流程](taptap-suite/references/taptap-qualification/references/material-handoff-resume.md#隐私声明办理流程) |
| 工具要求人工填写或涉及主体/证件/联系人 | 停止 CLI 写入并交接开发者后台资质页 |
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

- **提审前资质确认**:读取 assessment、资料分析与预检,分别报告完整资质、本次发布目标待办和阻止提交的问题。预约规划当前确认认证/豁免,后续材料留在完整清单;测试/上线检查完整适用项。规划不豁免实际服务端门禁。资格 blocked/unknown 不承诺可提交,建议性材料缺口不自行升级为硬阻断;用户确认后仍执行正式预检/提交。
- 缺 `developerId` 或 `appId` 时转 identity 手册;不要猜 ID。
- 不确定输入字段、资质类型、枚举或副作用时,先 `call_tool(name:"schema", args:{_positional:["qualification","<method>"]})`;reference 中的字段示例不是服务端实时 schema。
- 仅在核对绑定时查 `app list-packages` 的 `data.result.current_bindings`。查询失败仍报告已知资质,绑定标为待确认。写包体另取快照。
- 遍历 `assessment.requirements`。状态 `pending_upload`=材料待补、`uploaded`=已保存、`reviewing`=审核中、`rejected`=驳回、`approved`=通过;`read_state=unknown` 时状态省略,不猜状态。驳回读 `reason` / `field_reject_reasons`,提交范围读 `submitted_fields`,适龄同样按这些字段处理。
- 按 `requirements[].requirement` 分层,解释审核状态、`effective_approved`、已保存材料和动作阻塞;不要仅凭单一状态阻止 approved/rejected 后的合法修改重提。
- `assessment.submission_eligibility` 以服务端资格判据为准,eligible 可含白名单/关卡豁免,不等于所有材料通过。开发者主体办理转开发者后台;不得自行否定已生效认证。
- 无未知/冲突、全部 required 项 `effective_approved=true` 且资格 eligible 才能说当前资质已确认齐全;这仍不等于已发布或分发已开放。
- 写入前读取最新 snapshot,通过 `expected_snapshot` 原样回传。先 dry_run,确认材料及影响后执行;每次保存后重新读取快照再提交。写前冲突重新确认,超时先读回,同一意图保留幂等键,不盲目换键。这项检查无法防止检查后其它操作者同时修改,操作完成后仍需核对结果。
- 读取 JSON envelope 的顶层 `ok` 和 `error.type` / `error.subtype`;资质业务结论优先读取 `data.result.assessment` 与 `version`,不能只依据单个状态字段。不把不存在的 `data.result.ok` 当作业务成功位。按[面向用户的回复](taptap-suite/references/taptap-qualification/references/qualification-analysis.md#面向用户的回复)说明哪些资质有效、哪些申请在审核或被驳回、哪些事项无法确认,以及下一步;不要展示 assessment 字段名或状态码,也不附英文枚举作为解释。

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

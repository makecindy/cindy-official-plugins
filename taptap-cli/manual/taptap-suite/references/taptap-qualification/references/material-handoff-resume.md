# 全类型资料交接与接续

## 先查能力和事实

APK、Windows、H5、Tap 小游戏、Spark 共用 `get-assessment` 判断要求。包体类型、分发平台和关卡身份是三个独立维度，不互相推断。APK + Windows 逐域核对；未知或冲突保留未知，不默认 false、不改类型。

先读取目标环境的命令说明（schema），确认下列操作是否可用。CLI 不支持的材料由用户在开发者后台办理。完成后，使用 CLI 查询保存情况、审核进度和生效状态，确认后继续后续流程。自动化调用仅使用 CLI 支持的接口，不直接请求网页内部接口，也不能用应用资质写接口替代小游戏专用接口。操作能力以目标环境返回的 schema 为准。

## 根据返回事实决定下一步

接口给出状态、能力限制与阻塞原因，不替用户选择办理页面。CLI/Skill 结合当前 schema、用户意图和敏感信息约定决定下一步；不能把一次拒绝操作直接解释为“必须去后台”，也不能从通用上游错误猜出具体缺少哪些材料。

| 返回事实 | CLI/Skill 的操作与接续 |
| --- | --- |
| `contacts_required` | 说明联系人未保存；按敏感信息约定请用户本人在开发者后台填写，不索取正文。保存后查询隐私进度，确认存在标记及剩余阻塞，再决定是否提审 |
| `PRIVACY_SUBMISSION_BLOCKED` | 查询隐私进度，逐项解释 `submit_blockers`；已有在审/生效材料不重复提交，需要补正文时由用户本人填写，保存后重新查询 |
| `INDEPENDENT_PRIVACY_WITHDRAWAL_UNAVAILABLE` | 查询审核状态；`version_review` 按下方整版撤回流程办理，不能代撤未知或不在审核的记录 |
| `ICP_RECORD_UPDATE_UNSUPPORTED` | 当前 H5 保存/提审入口不支持该记录，不代表 ICP 被驳回。查询独立进度；已通过不重复办理，需更新自身 ICP 时按实际能力和敏感信息约定交给用户本人办理，完成后查进度与 assessment |
| `QUALIFICATION_DOMAIN_UNSUPPORTED` / `QUALIFICATION_DOMAIN_UNKNOWN` | 先核对目标版本和实际包体，再查询对应材料命令的能力；隐私、备案优先使用支持的独立命令。通用资质入口不支持不代表 CLI 不支持，只有具体能力不足或涉及本人填写的敏感资料时才交接开发者后台 |
| 资质或适龄审核不支持单独撤回 | 先区分资质审核单与资料版本审核。只有确认属于可撤回的资料版本且用户明确确认整版影响后，才转 app-edit 的 `withdraw-review`；独立资质审核单不能套用资料版本撤回。当前 CLI 不支持对应整单撤回时，请用户在开发者后台确认处理，完成后查询资质审核状态；不把单项撤回自动扩大为整单撤回 |
| `H5_FILING_SCOPE_UNSUPPORTED` | 核对当前环境、归属、关卡身份和实际类目；先纠正选错的目标。确认该入口不支持但用户仍需办理时，再核实其他命令能力或交接开发者后台，不切换身份或场景绕过限制 |
| `FILING_STATE_NOT_EDITABLE` | 查询当前备案状态；在审等待、通过后不重复提审，不能将不可编辑解释为缺少材料 |
| `FILING_OWNERSHIP_MISMATCH` / `FILING_VERSION_MISMATCH` / `PRIVACY_SCAN_VERSION_MISMATCH` | 核对当前厂商、游戏、绑定和所选版本；有歧义先向用户确认，不自动改目标或发起写操作 |
| `MATERIAL_SNAPSHOT_MISMATCH` | 重新读取对应资料快照，展示变化并确认本次操作意图，再按当前条件准备操作，不重放旧快照 |
| `PRIVACY_DECLARATION_UNCONFIRMED`，或查询/上游调用失败 | 保留“尚未确认”，不当作正文缺失、不要求重新填写。只读核查状态和请求编号；写请求结果不确定时保留原幂等键，不盲目重试 |

用户完成交接后，由 CLI 重新查询保存、审核和生效状态，确认达到对应条件后再接续；用户口头确认不能代替读回结果。

## 每次开发者后台交接都交代清楚

告诉用户要在哪个厂商、哪款游戏的哪一版资料中填写或核对哪项材料，为什么需要本人办理，以及完成后如何确认结果。页面入口按[敏感资质页面交接](taptap-suite/references/taptap-qualification/references/qualification-draft.md#敏感资质页面交接)提供。交接记录只保留办理信息和查询命令。不要保存联系人、证件正文、签名下载链接、验证码或拒审原文。

原因分别说明：

- 用户选择：材料敏感，用户不愿交给 AI；即使有写接口也尊重选择。
- CLI 不支持：当前命令不支持该文件格式、材料类型或操作。
- 人工动作：主体认证、签约、短信/人脸核验、平台审核。
- 状态限制：资料冻结、随版本审核、不支持单独撤回等。

“已在网页填好”只触发重新查询，不直接认定已提交或通过。CLI 查询时分别确认是否已保存、是否在审核、是否已生效；修改申请被拒时，仍需单独核对已生效材料的状态。查询失败不能解释为未填写，不能自动补写。

<a id="小游戏隐私接续"></a>

## 隐私声明办理流程

支持独立隐私声明的 H5、Spark 和 Tap 小游戏可按此流程办理。纯 Windows 游戏和普通 APK 从“应用资质 → 隐私合规”办理。混合包体按本游戏本次评估列出的材料域办理。首次确认不处理个人信息后即可保存声明草稿。如果还没有包体，告知用户接下来的扫描和提审需要可用包体。

1. 读取 `schema` 中的 `qualification get-privacy-progress` 并查询目标游戏；使用返回的独立隐私 `snapshot`，不是 assessment 的快照。

   自动接续时运行 `call_tool(name:"qualification get-privacy-progress", args:{developer_id:"<developerId>", app_id:"<appId>", json:true})`，读取 `data.result.snapshot`。另需核对资质要求或材料时，读取 `qualification get-assessment` 的 `json:true` 结果。扫描报告标识来自扫描响应。告诉开发者本次声明是否已提交审核，以及线上哪一份声明已生效。
2. `review_state` 描述本次申请。`effective_state` 单独描述线上声明，`not_set` 表示“线上尚未设置隐私声明”，`unknown` 只表示“线上生效情况暂时无法确认”。即使本次申请正在审核，也不能推断线上尚未生效。若本次申请声明不处理个人信息且正在审核，而线上为 `declared`，说明“新的声明正在审核，线上仍有已生效的处理个人信息声明”。`contacts_saved` / `retention_saved` 与项目数量仅证明存在，不证明每项内容正确。首次办理时先确认“游戏或接入的第三方服务是否收集或处理玩家的个人信息？”。不能从包体、扫描结果或空计数推断答案。按以下选择继续。

   - 选“否”并要求办理时，先核对 `qualification --help` 和 `schema` 中的 `qualification save-mini-app-no-processing-draft`。已有相同草稿直接复用，审核中或已生效时说明实际进度。有其他声明时先核对。首次保存仅传 `{"expected_snapshot":"<本次独立隐私进度的 snapshot>","confirm_no_processing":true}`，按同一游戏、厂商和幂等键先 `dry_run:true`，再 `yes:true` 保存。回读独立隐私进度，仅在 `no_processing=true` 且 `review_state=draft` 时报告已保存待提交。旧环境缺少该保存命令时，给出当前游戏的开发者后台隐私入口，用户选“不处理个人信息”并保存后接续。
   - 选“是”时给出[当前游戏的资质认证页](taptap-suite/references/taptap-qualification/references/qualification-draft.md#敏感资质页面交接)，指明进入“隐私合规”，由用户填写实际个人信息项、第三方 SDK、数据留存及联系人。隐私政策按该表单的实际要求处理。用户不确定时请其核对游戏和集成服务。敏感正文仅在后台填写。

3. 草稿保存后重新查询。普通联系人保留在服务端；提交时复用完整原稿，不传空联系人、不清空已保存材料。已在审核中不重复提交；返回 `version_review` 时，说明隐私材料随资料版本一起审核；需要撤回时，转 `taptap-app-edit` 核对待撤回的资料版本及其关联隐私记录，说明整版撤回的影响，取得用户确认后使用 `app withdraw-review`；随后查询版本和隐私审核状态。命令不可用或无法确认对应版本时，再请用户到开发者后台核实办理。不能用独立隐私撤回命令代替整版撤回，也不能将资料版本撤回用于整份资质审核单。
4. 先核对本厂商及游戏的资料来源、修订和包体槽位。已发布资料绑定按线上标注；APK＋Tap 使用小游戏独立槽，Spark 地图版本码只有取得同一编号体系的映射时才能比较。无法比对时说明未核对。需要独立提审且用户已授权时，先确定 `prepare-privacy-scan` 要的包体版本 ID（`version_id`），按包体类型二选一：H5 用 `package-management list-h5-packages` 返回的 `package_id`，或 `upload-h5-package` 回执里的 `h5VersionId`；Tap 小游戏用 `list-mini-app-packages` 返回的 `package_id`（`user_package_version` 只是版本号，不是 ID）。`app get-version` 返回的是资料版本，不能当包体版本使用。读 `schema` 中的 `qualification prepare-privacy-scan`，以 `{"version_id":<包体版本ID>}` 准备报告。传错 ID 会返回 `api/not_found`（404，带 `VERSION_NOT_FOUND` 并点名 `version_id`）；该文案统一写「小游戏包体的 package_id」，H5 不要据此去查小游戏包体列表，核对包体版本后重试。准备是写操作，使用幂等键；不等于保存或提审。

   填入当前厂商、游戏和已核对的包体版本编号，再用本次扫描的幂等键预览请求。

   ```bash
   call_tool(name:"qualification prepare-privacy-scan", args:{developer_id:"<developerId>", app_id:"<appId>", data:{version_id:<packageVersionId>}, idempotency_key:"<scanKey>", dry_run:true})
   ```

   用户确认扫描后，将同一次调用的 `dry_run` 换为 `yes` 执行。

5. 准备结果按包体类型区分：
   - H5 / Tap 小游戏返回 `state_analyzed` 或 `state_partial` 且带同一包体版本的 `report_key` 时，可继续核对提交条件；`state_partial` 表示扫描覆盖有限，先结合 `limitations` 人工核对隐私声明与游戏实际处理的个人信息。
   - Spark（Maker）仅在 `state_analyzed` 且无任何 `limitations` 时返回 `report_key`；遇到 `state_partial` 或存在 `limitations` 时不会下发 `report_key`，须先按限制原因排查脚本/资源问题并重新扫描，不要直接提审。

   `state_unavailable` 或未返回 `report_key` 时，暂停提交并核对所选包体的归属、解析状态和 `limitations`。包体未就绪时先完成包体流程。包体已就绪但仍无报告时，向用户说明扫描服务尚未提供可用报告，请维护者核查该游戏、版本和请求记录；不要反复准备、重传包体或改隐私声明碰运气。接口未返回具体原因时明确“原因尚未确认”，不猜成网络故障或缺少联系人。扫描有局限不能推断不处理个人信息；报告过期或与包体不一致时，确认目标包体后再按需准备。实际提交还会由业务服务校验完整已保存声明与报告是否一致。
6. 再读隐私进度，核对 `submit_blockers`。提交用的 `expected_snapshot` 取自草稿保存后最新进度中的 `data.result.snapshot`。`version_id` 和 `report_key` 取自同一次扫描。按 `schema` 中的 `qualification submit-privacy-review` 用这三项和本次提交的幂等键先 `dry_run:true`，用户确认提审后用同一输入和幂等键执行 `yes:true`。
7. 提交成功即给出审核中回执及本游戏的只读查询命令。用户需要回读时查询隐私进度和 assessment，不自动等待。查询只能确认当时的审核与生效状态，实际提交包体以同次请求与成功回执为准。结果未知时先按原目标只读核实。需要判断能否提交整版资料时，以本次资料预检的阻塞项和提醒为准。隐私在审本身不能用来推断线上生效情况或整版提审资格。
8. 本次隐私审核被驳回时，原样展示隐私进度返回的 `reject_reason`；缺失或为空时，说明“本次隐私审核未通过，当前查不到具体原因”。若没有提交阻塞，说明可核对声明和包体，重新扫描后再提交；需要本人补填时，说明补什么、在哪里填。仅查询结果时停在回读，重新申请按第 4 至 6 步办理。
9. 撤回须有明确意图，读取 `schema` 中的 `qualification withdraw-mini-app-privacy`，传独立隐私快照。仅无 `withdraw_blockers` 的独立审核可撤回；操作后查询审核退出及存在标记，不声称已核对隐藏正文内容。

### 对照汇总与独立隐私进度

先确认环境、厂商、游戏相同，再区分应用资质审核单、独立隐私审核单和资料版本审核。先后查询之间可能发生审核变化；遇到不一致只读重查，不能拿不同审核对象的阻塞项互相替代。

- assessment 的 `has_saved_material=true` 只说明已确认存在材料，不代表填写完整或已生效；`pending_upload` 也不能单独解释为“从未保存”。独立隐私的当前申请看 `review_state`，线上生效情况看 `effective_state`。
- assessment 的 `submit_blockers` / `withdraw_blockers` 针对通用应用资质入口；`qualification_domain_unsupported` 表示该入口不能办理此材料，不表示独立隐私未在审核。独立隐私声明的办理条件以该声明的进度和对应命令为准。
- 独立隐私 `submit_blockers=[]` 仅表示已保存声明没有已知状态或内容阻塞，查询时尚未校验所选包体的扫描报告。仍需按上方步骤确认 `version_id` 和有效 `report_key`，不能跳过准备或提交时校验。
- `no_processing=true` 时不能仅凭 `contacts_saved=false` 或 `retention_saved=false` 要求补联系人和保存期限；按该声明实际阻塞项判断，不擅自改变用户声明。

下表用于内部核对。按[面向用户的回复](taptap-suite/references/taptap-qualification/references/qualification-analysis.md#面向用户的回复)说明具体原因及下一步。

| 原因码 | 说明与接续 |
| --- | --- |
| `saved_editable_draft_required` | 当前没有可提审的已保存草稿；先查当前申请，审核中等待，已生效不重复提交，确需修改时由用户保存正文后再查 |
| `declaration_items_required` | 当前声明缺少处理项目；请用户本人核对实际处理内容并保存，CLI 再查询，不从扫描结果替用户填写 |
| `contacts_required` / `retention_required` | 当前声明缺少联系人或保存期限；请用户本人补充对应内容，保存后再查阻塞项 |
| `independent_review_required` | 当前不是可单独撤回的隐私审核；草稿、已结束审核无需撤回，随版本审核按上方整版核对流程办理；未知状态先查清 |
| `qualification_domain_unsupported` | 当前通用资质入口不支持此材料域；查询对应专用命令及进度，不直接要求用户重新填材料 |
| `PRIVACY_SCAN_REPORT_EXPIRED_OR_MISMATCH` | 扫描报告过期或与目标包体不匹配；核对 `version_id` 并重跑 `prepare-privacy-scan` 取新 `report_key` 后再提交 |
| `PRIVACY_DECLARATION_PURPOSE_MISMATCH` / `PRIVACY_DECLARATION_ITEMS_INVALID` | 已保存隐私草稿中的个人信息条目或用途说明未通过校验（空项、重复、非法类型、超 50 字或不符合平台规则）；请用户在开发者后台核对并更新草稿，CLI 重查 `get-privacy-progress` 取新 `snapshot` 后再提交 |
| `PRIVACY_MAKER_SCAN_INCOMPLETE` / `PRIVACY_MAKER_SCRIPT_CHANGED` | Spark/Maker 扫描不完整（含 `state_partial` / `limitations`）或脚本在扫描后变更；排查限制后重跑 `prepare-privacy-scan`，确认 `state_analyzed` 且返回 `report_key` 后再提交 |
| `PRIVACY_MAKER_DECLARATION_MISMATCH` | Spark/Maker 已保存声明与扫描结果不一致（已检出个人信息时不能声明不处理）；请用户在开发者后台按扫描结果更新草稿，重查进度后再提交 |
| `PRIVACY_REVIEW_ALREADY_PENDING` / `PRIVACY_STATE_NOT_EDITABLE` | 已有待审隐私声明或当前状态不可提交；运行 `get-privacy-progress` 核对审核态，切勿重复提交 |
| `PRIVACY_SCAN_UNAVAILABLE` | 当前包体或引擎暂不支持扫描校验；核对包体列表 `version_id` 或前往开发者后台核查 |
| `PRIVACY_SUBMISSION_PRECONDITION_FAILED` / `PRIVACY_SUBMISSION_INVALID_ARGUMENT` 或无原因码的通用 400/422 | 切勿连续盲目重试；先只读查 `get-privacy-progress`、核对 `prepare-privacy-scan` 的 `state` / `limitations` 及后台草稿，保留 `log_id`（`request_id`）交维护者定位 |

只有创意工坊升级场景走 app-edit 的升级隐私办理流程。普通游戏单独保存声明，扫描和隐私提审按用户授权接续。

提交前会检查材料是否发生变化，但不能阻止其他人在检查后继续编辑。材料变化重新查询确认；请求超时先读回，保留原幂等键，不盲目新建审核。

## 备案、ICP 和主体

查 H5 备案进度时，空记录只说明“目前未查到备案记录”。是否必填以该游戏本次资质评估为准。

读取 `schema qualification get-mini-app-filing-progress`。查询按当前游戏归属返回实际记录及 scene、资料审核、备案、ICP 各状态，不回传主体、证件、附件、核验数据或拒审自由文本。

- `record_exists=false`：未查到当前记录，不代表豁免；回 assessment 判断是否需要。
- H5 备案与游戏自身 ICP 分开说明：`review_state` 表示备案总审核状态，`filing_state` 与 `icp_state` 分别表示备案和自身 ICP 进度。H5 备案完成不能说成自身 ICP 已通过。
- 自身 ICP 的 `icp_status_approved_icp` / `icp_status_processed_icp_result` 表示通过；`icp_status_pending` 表示准备资料，`icp_status_submitted_icp` / `icp_status_sms_verification` / `icp_status_under_review` 表示办理中，`icp_status_rejected` 表示驳回。向用户说明具体阶段，不把办理中当成已完成。
- `icp_status_not_required` 是 H5 自身 ICP 未启用的初始状态，不能据此断言不存在 ICP 记录、已经通过或永远不需要办理；有既存记录时请用户在开发者后台核对，不直接要求重新上传。`icp_status_unspecified` 或无法识别的值表示独立进度尚未确认，不能用 H5 总状态代替。
- 同时查询资质清单与独立备案进度：资质汇总保留 H5 前置备案在审/驳回的约束，因此自身 ICP 已通过时，整体仍可能未完成；独立状态缺失时，汇总可能依据服务端确认的已有 ICP 记录判定。两者不要求状态文字相同，应说明各自依据。汇总为 `pending_upload` 只表示尚未确认完成，不证明没有材料，不自动重新提审。若汇总与明确的独立状态矛盾，保留待办并核对服务端结果，不选择较乐观的一项继续。
- `requires_sms_verification=true`：本人在开发者后台或正式核验渠道完成，不要求验证码交给 AI。完成后重新查询，不能仅凭用户回复判定通过。
- `self_icp_pre_approval_ready` 只描述自身 ICP 的前置资料：为 true 不代表主体信息和核验全部完成，为 false 不能直接认定是 H5 游戏备案提审失败的原因。确需办理自身 ICP 时，请用户在开发者后台核对适用的版署回函或版号材料，完成后 CLI 重新查询；不能据此额外阻止 H5 游戏备案提审。
- 无法确认记录属于当前游戏、服务查询失败或返回无法识别的状态时，说明暂时无法核实并保留待办；不当作没有记录重新创建。

### 非关卡 H5_GAME 保存与提交

H5_GAME 保存与提审仅支持服务端认可的非关卡 H5/UrhoX 类目；Spark 必须按实际类目和准入条件判断，不能仅凭 Spark 名称宣称可办。关卡及其他备案场景由用户在开发者后台办理。已有记录的自身 ICP 已开启或状态尚未确认时，也由用户在开发者后台继续办理，不用 H5 简介保存/提审接口替代自身 ICP 表单。

先查询备案进度和真实包体列表，确认用户选定的 `version_id`。读取 `schema qualification save-h5-game-filing`，输入备案查询返回的 `expected_snapshot` 与版本；简介只有用户要求修改且已确认内容时才传，省略保留。著作权人由服务端按认证主体资料生成，不要求用户通过此命令填写或修改。主体与证件由服务端复用已保存材料，不传个人证件，不要求填写整个通用备案表。

备案记录的 `version_id` 与当前绑定的主包体版本可能不同，不自动选最新或主包体覆盖备案。继续已有备案时，先向用户说明备案版本与主包体的区别，核对备案版本仍属于该游戏并确认办理目标；确需换版本时，仅在记录可编辑且用户明确选择后保存。待审补提必须保留原版本和原简介。隐私扫描版本也不能直接当作备案版本。

遇到 `FILING_VERSION_UNAVAILABLE` 或 `FILING_VERSION_MISMATCH`，重新查询当前游戏包体列表并请用户确认实际版本；版本仍在但关联包体不可用时请维护者核查，不改游戏归属或随意换版本。仅有通用 404/400 时，先核对命令 schema、游戏作用域和所选版本；不能直接判为接口未部署。

保存成功后重新查询，确认记录、场景、版本，再用此次查询返回的快照按 `schema qualification submit-h5-game-filing` 提审。先 dry-run、明确确认、使用幂等键；之后读回状态。主体资料不齐时，说明缺少的材料并请用户在开发者后台补充，完成后 CLI 再查询备案进度并核对提交条件；包体不支持或不满足办理条件时，说明服务端返回的原因，不能承诺补填即可解决。不伪造资料、不换场景、不改类型。

提审只返回通用 422 时，先只读查询备案进度和所选包体，说明已确认的状态及仍未知的拒绝原因。`ICP_RECORD_UPDATE_UNSUPPORTED` 表示此接口不能安全更新现有 ICP 资料，请用户在开发者后台继续办理，回来后重新查询确认；其他明确原因按其含义处理。若没有明确原因，保留请求标识、游戏和版本供维护者核查，不把某个同时为 false 的字段当作根因，不自动补材料、换包或重复提交。

普通 ICP/通用前置备案、主体认证、签署与外部核验仍由用户直接办理；完成后 CLI 查询备案进度和资质清单，列出已完成、审核中及尚未确认的事项，再按实际提交条件继续。不得将备案保存回执当作资质已生效。

## 其他资料与包体

| 资料/类型 | 填写与接续 |
| --- | --- |
| APK | 普通展示资料及适用资质按对应命令办理；包上传解析、绑定、网页自测分别确认；安装包存在不等于已绑定或自测通过 |
| Windows | 核对版本、启动程序、完整/增量包及对应基础版本，展示素材/硬件配置按实际支持字段；不照搬 APK 的 ICP 要求 |
| APK + Windows | 按两端实际需求与 domains 核对；AI proof_files 完整替换前保留另一端证明 |
| Tap 小游戏 | 上传任务/产物、版本提交和资料提审分开；CLI 不支持的分包或小游戏防沉迷操作由用户在开发者后台办理，完成后 CLI 查询对应包体或材料状态 |
| Spark | Maker 出包后查询候选，再按真实 ready 候选绑定；不把候选列表当成已发布，不调用 H5 上传替代 Maker |
| 适龄 | 8/12/16 按实际内容选择，分别执行独立保存/提审/撤回，保存后重读 snapshot；不写普通版本字段冒充审核 |
| 版号/软著 | 编号与文件成对；已有已确认引用复用，不猜编号、不自动 OCR 私密证件 |
| 授权/安全评估 | 真实文件由用户提供或开发者后台填写，签署与评估不能由 AI 伪造 |
| AI 声明 | 游戏包含 AI 内容与提供 AIGC 服务分别确认；修改证明先读完整分端列表再保存 |
| 防沉迷 | 按实际域和要求；已读、接入事实及证明分别确认，不上传真实未成年人信息 |
| 附件 | 公开展示图片可走 materials；证件/合同/私密资质即便是图片也不得送入公开素材库。已有且获准使用的图片、PDF 或视频文件引用，按对应材料 schema 保存，再查询确认并按条件提审；不因格式要求用户重复上传。只有本地文件且 CLI 不支持其安全上传时，才请用户在开发者后台上传，完成后 CLI 查询材料保存与审核状态。DOC/DOCX 不在资质文件引用支持的 img/pdf/video 类型中，不能伪装成 PDF；宣传视频上传不能替代私密证明上传。已有引用也不在对话中回显签名 URL |

资料齐备后转 app-edit 执行版本快照、预检、提审、审核状态、发布调度和最终读回。最终核对目标版本、实际包体绑定及分发状态；不固定要求所有类型具有 H5 字段，不重放已完成的生产写入。

备案提交提示“备案主体所需的厂商认证姓名尚未取得”（原因码 `FILING_AUTHENTICATED_ENTITY_INCOMPLETE`）时，请用户本人在开发者后台核对厂商认证信息；不要在对话中索取姓名或证件。完成后 CLI 重新查询备案进度，确认目标版本和快照后再提审。提示“备案提交被上游状态条件拒绝”或“备案提交被上游参数校验拒绝”（原因码 `FILING_SUBMISSION_PRECONDITION_FAILED` / `FILING_SUBMISSION_INVALID_ARGUMENT`）时，只确认上游状态或参数拒绝，不代表已定位 ICP 或某项材料；先读回备案和包体，保留请求标识交维护者定位具体拒绝，确认前不反复提交。

# Qualification lifecycle

## 保存与跨端接续

先读取命令 schema，再调用 `call_tool(name:"qualification get-assessment", …)`，核对目标游戏、版本及已保存材料。查询可读取当前成员在开发者后台保存的资质草稿，因此应复用已有材料，只询问缺失或需要修改的内容。不得读取其他成员的私人草稿；材料来源存在冲突时，请用户在开发者后台核实后重新查询。

发布时按当前版本的必需材料逐项办理。已保存（`uploaded`）但尚未生效的，核对所在材料域和 `submit_blockers`，补齐缺项后按对应流程预览。已有本次单项提审授权就提交并读回，否则只确认该次提审。保存和版本发布授权不覆盖独立提审。在审或已生效的材料不重复提交，状态不明先核实。仅保存草稿或查询时不提审。

写请求的 `expected_snapshot` 必须使用本次查询返回的 `snapshot`。保存成功后再次查询，再用返回的确认标识提交审核。幂等键防止重复执行，确认标识用于检查材料是否在执行前发生变化。该检查不能阻止检查完成后的并发修改；多人同时编辑时，先协调编辑操作，再读取并确认材料。

## 提交与撤回

1. 按[材料域](taptap-suite/references/taptap-qualification/references/qualification-draft.md#小游戏域材料边界)分别核对保存和审核进度。通用命令只操作 `app_audit`，小游戏声明、备案和防沉迷单独办理。提审核对当前适用范围和 `submit_blockers`。即使包体已变，撤回也按原在审字段、目标审核单和 `withdraw_blockers` 判断，不能套用当前提审限制。已通过或已驳回的材料修改后可按实际条件申请重提。
2. 用材料的业务名称说明本次提交或撤回的范围，并明确目标游戏及版本；字段名只用于内部核对。按类型撤回只影响对应材料的审核；需要撤回整单审核时，引导用户在开发者后台确认影响并办理。
3. 构造请求：

   ```json
   {"qualification_type":"game-license","expected_snapshot":"<刚读取的 snapshot>"}
   ```

   分别执行 `qualification submit` / `qualification withdraw`（`call_tool(name:"qualification submit", args:{developer_id, app_id, data:{…}, idempotency_key:"<key>", dry_run:true})`），传稳定幂等键，先预览；用户确认后用相同参数加 `yes:true`。
4. 请求成功或结果未知时，查 `get-assessment` 核实操作范围和结果。`assessment.reviewing_material_summary` 仅列出在审字段的实际材料，`assessment.material_summary` 反映已保存内容。分别说明在审、已保存和已生效状态。旧接口缺少在审摘要时不猜在审值。结果未知时保留原幂等键，不重复提交。独立隐私按[专用流程](taptap-suite/references/taptap-qualification/references/material-handoff-resume.md#隐私声明办理流程)核实。

通用资质和独立适龄提审先看 `data.result.review_outcome`，再按本次字段及所在域读回。只有一致时才给出确定结论。

| 回执 | 向用户说明 |
| --- | --- |
| `reviewing` | 提交时已进入审核，另报读回的最新进度 |
| `auto_approved` | 该项自动通过，按读回结果说明是否已生效 |
| `restored` | 已恢复原有生效材料，说明恢复的范围 |
| `partially_restored` | 仅部分恢复，逐项核对已恢复、待办和审核中的内容，不把整项说成通过 |
| `unknown` 或缺失 | 只报告实际读到的状态，不能从接口成功或审核编号推断自动通过、恢复或审核中 |

混合游戏分别报告，例如“客户端隐私政策已提交审核。小游戏隐私声明已保存，还没有提交审核。”只提交客户端材料时不连带提交小游戏声明。读回与回执不同，分开说明受理时的结果和最新状态。读回失败时保留未核实项，不重复提审。

撤回是否成功，以本次撤回操作的结果为依据；随后读回确认目标材料已退出审核，并核对材料是否保留。操作成功、目标退出审核且材料保留均已核实后，可说明“已撤回审核，材料已保留。再次提交前需重新核对材料和提交条件”。不承诺撤回后查询一定显示已保存，也不把独立查询里的驳回状态解释为撤回成功。请求超时且结果不明确时，说明暂时无法确认；不要根据原因文字猜测，也不要自动再次撤回。部分撤回还需确认其他材料仍在审核。

最后一项撤回后，共享审核单仍可能显示为已结束的驳回状态，这是开发者后台与 CLI 共同使用的审核行为，不代表本次撤回失败。只依据本次明确的操作结果说明撤回成功，不把查询状态改写成已保存。

内部读回时，用对应材料的 `has_saved_material` 和 `material_summary` 核对材料是否存在及内容是否符合本次操作；适龄还需核对实际分级值。仅有存在标记不足以证明所有材料内容均已保留。若操作明确成功但材料未读到、内容不一致或读回失败，说明“已撤回审核，但暂未确认材料是否完整保留，请重新查询核对后再修改或提交”，不要声称材料丢失，也不要自动补写。

## 适龄分级

适龄使用独立的保存、提审和撤回命令。先读取以下 schema；命令不可用时，请用户在开发者后台填写实际适龄分级并保存，按其意图办理提审或撤回。完成后，CLI 查询 `get-assessment`，核对分级值和审核状态，再继续资料检查；不通过普通资料字段代替适龄审核：

```text
call_tool(name:"schema", args:{_positional:["qualification","save-age-grade-qualification"]})
call_tool(name:"schema", args:{_positional:["qualification","submit-age-grade-qualification"]})
call_tool(name:"schema", args:{_positional:["qualification","withdraw-age-grade-qualification"]})
```

保存输入为 `{"age_grade":12,"expected_snapshot":"<snapshot>"}`，适龄取值以 schema 为准。提审和撤回传入 `{"expected_snapshot":"<本次查询的 snapshot>"}`。这些写操作均须使用幂等键，先预览并取得确认。操作后查询 assessment，核对 `material_summary.age_grade` 及 `requirements` 中 `subject=age_grade` 的状态。

## 与资料发布的关系

材料补齐后，按 app-edit 手册重新检查资料。用户要求提审时，再依次读取版本快照、预检、确认、提交和查询结果。资质审核通过不代表资料已提审或已发布；建议性缺口应明确提示，阻断项或未知资格不能解释为通过。审核后的版本绑定由服务端处理，CLI 不自行回填审核结果或覆盖用户修改。

编辑 AI 证明前，分别读取 `assessment.material_summary` 的 `aigc_package_types` 和 `proof_files`。保留未改动包体的接入范围和文件引用，包括仍缺图的包体。按[修改或清除证明](taptap-suite/references/taptap-qualification/references/qualification-materials.md#修改或清除证明)预览替换影响，保存后逐项核对结果。文件类型等必要信息缺失时，请用户在开发者后台补齐，不自行猜测。

## H5、Spark 和 Tap 小游戏的隐私与备案

小游戏部分不调用通用 `submit` 或 `withdraw`，同一游戏的客户端部分按其自身条件办理。按 [全类型交接接续](taptap-suite/references/taptap-qualification/references/material-handoff-resume.md) 查询独立能力、使用对应进度快照，并在开发者后台保存敏感材料后接回。独立隐私快照、备案快照和 assessment 快照互不替换。

# App Edit Skill Analysis

资料体检由当前宿主 Agent 按本流程完成，不依赖单独的服务端 AI 分析工具。CLI 只负责返回最新、可验证的模块、包体、版本和资质状态。

## 读取证据

按当前目标选入口，同一游戏、同一版已有足够证据时直接沿用。写入、换包、切换目标或等待期间状态可能变化时，刷新受影响的部分。读取失败明确标记无法确认。

- **还差什么**。先用 `app +readiness --json` 看整版阻塞、提醒、资质进度、平台和档期。只查某个字段或素材规格时直接用 `app get-module` 读目标模块。需要解释具体缺项或准备写入时再补读相关模块。
- **能否提审**。对可编辑的目标草稿按[整版准备情况](taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md#查看整版准备情况)直接用 `with_precheck:true`，核对本次档期和广告。明确要求执行提审则走[提审流程](taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md#提审流程)，在那里统一预检。
- **首次准备资料或想听建议**。用 `app analyze-status` 读取 `blockers`、`warnings` 和 `suggestions`。把开发者的话、首页推荐语等适用建议随首次资料草案一起给出。遇到 `QUALIFICATION_FACTS_UNCONFIRMED` / `QUALIFICATION_STATUS_UNAVAILABLE` 先核实未知项，不能用空槽数量替代实际资质缺口。
- **查包体、历史或资质细节**。用 `app list-packages` 核对绑定，写入只用同次 `package_slots`（当前 schema 声明时）的 `available` 与 `expected`，schema 未声明时停止绑定（契约见 [fields and packages](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md)）。用 `app list-versions` 定位版本，查审核日志时将 `version` 传给 `app get-version`，读取该版本实际返回的 `logs`；列表项的 `version_id` 当前只是 `version` 的兼容别名。按 `taptap-qualification` 核对适用材料、适龄、主体认证或豁免及包体冲突。

完整资料审查按[字段表](taptap-suite/references/taptap-app-edit/references/app-edit-field-map.md)覆盖适用模块。填资料和提审前按[风险清单](taptap-suite/references/taptap-app-edit/references/review-risk-checklist.md)核对官方要求、当前事实、历史审核和测试证据，保留实际风险及来源。

## 确定性检查

按真实返回值执行以下检查：

- **版本状态**：以最新版本读取结果判断是否可编辑。审核中、定时待发、待手动发布、已上线或已下架时，普通资料只读。
- **字段完整度**：只检查本次返回且可见的字段；字段明确返回 `state="required"` 时，空值是缺失项；结合当次 `validation_error` 和总体分析判断阻断。隐藏字段和未返回字段不能按静态表补成必填。
- **素材规格**：使用字段当次返回的 `image_spec` / `video_spec`。规格不可用时标记未知，不凭记忆给尺寸结论。
- **字段**：`app get-module` 当前使用 `data.result.fields.<field_id>`；只检查字段对象当次实际返回的 `current_value`、`visible`、`state` 和规格字段。
- **包体**：候选必须来自同次 `list` 且 `status=ready`；槽位契约（`package_slots` 声明检查、`available`、`expected`）按 [fields and packages](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md)「包体槽位」执行，schema 未声明时停止绑定。字段缺失、空值、不可用或 stale 时标记“无法确认”并停止。
- **分发状态**：只报告 `platform-status` 中实际可见的 `region_flag_*`，使用当次 `options` / `value_labels`，说明各平台当前向玩家展示的状态；不展示原始字段、数字或整张枚举表。
- **资质与认证**：以 `taptap-qualification` 的当前结果为准。任何未完成或无法确认项都不能被 AI 文案判断覆盖。
- **审核历史**：先从 `app list-versions` 选择目标 `version`，再读取 `app get-version` 的 `result.logs` 中实际返回的事件、时间和原因。当前版本详情契约不承诺 `detail.form_data`，不能把缺失的历史资料内容当空值或声称已完成历史字段对比；接口未提供时说明无法确认。历史数据不能作为当前 draft 写入的 `expected`，也不能把审核原文改写成官方规范。

语义质量由宿主 AI 判断，包括简介是否清晰、宣传语是否可落库、截图是否真实表达玩法，以及字段之间是否存在明显内容冲突。AI 判断只能形成 warning 或建议，不能覆盖服务端字段约束。

## Agent 读取发布安排

- 用 `app +readiness --json` 读取发布安排。`data.release.schedule_context` 为 `form` 时表示已保存的提审设置，为 `precheck_input` 时表示本次预检输入。只有 `data.app.lifecycle=scheduled` 且 `data.release.release_time` 为正数时，才将该 Unix 秒值当作当前自动上线排期。到点后仍是 `scheduled`，先重查版本。
- 用 `data.next_actions[].id` 识别下一步，用 `label` 展示。遇到 `resolve_apk_platform_conflict` 或 `resolve_windows_platform_conflict` 时，按[平台与包体冲突](taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md#平台与包体冲突)核对发布意图。写操作按[版本生命周期](taptap-suite/references/taptap-app-edit/references/app-edit-version-lifecycle.md)执行。

## 输出结构

按问题选用以下内容，省略空栏目。读取 blockers、warnings、suggestions 后，按其实际影响组织“需要补齐的问题”“风险提醒”“建议完善的内容”，保留服务端的审核意见，不输出这些字段名或代码。资质缺口列出具体材料和审核状态，不能只说“资质不完整”；信息未确认时说清缺少什么依据，不推断为未通过。

1. `结论`：`可以继续准备提审`、`存在明确阻断项` 或 `关键信息无法确认`。
2. `当前版本`：版本状态、是否可编辑、是否有待发布版本和已发布版本。
3. `确定性阻断项`：包体、字段、资质或认证问题，说明已核实的原因及需要补充的内容，不复述查询接口名。
4. `官方规则人工复核项`：附规则名称、文档章节和链接；CLI 无法判断时明确写“无法验证”。
5. `历史审核风险`：保留版本和审核原文；说明相关对象是否变化，但不自动宣称问题已修复。
6. `已通过项`：只列有当前确定性证据的检查，空数据和未检查项不能列为通过。
7. `下一步`：优先补包体（按当前包体类型与 `package_slots` 能力给可执行动作），再逐项引导补充其余缺口；用户未明确要求提审时，不进入提审链路。

Skill 分析是资料准备建议，不生成服务端 `submitReadiness`。用户明确要求提审后，按本域提审流程使用服务端当次返回的 blocker、warning 和 stale 结果。

## 文案文件候选

用户提供文案文件时，Agent 直接读取；公共物料上传流程不识别、解析或交接文案。Agent 应：

1. 读取用户指定的文案文件。
2. 只从明确内容生成 `title`、`description`、`category`、`developer_message`、`developer_type`、`promotion_text` 候选。`age_grade` 使用 `taptap-qualification` 的适龄流程。
3. 为每个候选说明来源、置信度和理由；不明确内容保持未填写。
4. 调目标模块读取 `current_value` / `expected`，展示 `actualBefore → proposedAfter`。
5. 获得用户确认后才调用 `save-changes`；不得覆盖已有非空值或把建议当作用户确认。

## 图片分类与字段映射

图片内容由宿主视觉能力判断，CLI 不提供单独分类工具：

- 游戏图标 → `basic-info.icon`
- 横版宣传图 → `assets-upload.banner_4`
- 1:1 宣传图 → `assets-upload.square_promo_image`
- 游戏截图 → `assets-upload.screenshots`
- Windows 素材 → 读取 `windows-exclusive` 后，按透明背景、是否含 Logo、横竖比例映射到当次可见字段

视觉判断后必须读取目标字段的动态规格。低置信度、多个字段都可能匹配、包含文字但用途不清或 Windows 素材语义不明确时，让用户确认；不得自动落库。

## 新版本资料候选

用户要求“帮我规划新版资料”时，Agent 读取当前 draft 和最近 published 版本，基于用户明确的更新目标生成字段候选。候选仍按 read-before-write 流程写入；不要假装存在独立的新版本草稿提案工具，也不要把页面预填行为包装成 CLI 能力。

先确认预约 / 玩家测试（小范围邀请测试、公开测试）/ 正式上线目标：预约规划当前确认认证/豁免，完整材料留作后续待办，但不绕过实际预检；目标改变后重新分析。

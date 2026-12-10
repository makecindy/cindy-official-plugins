# Version 状态机（字段可编辑性 + lifecycle 前置约束）

状态码（与 tds-dc `AppApproveStatus` 枚举对齐）：

```
未发布(0) ──提交审核──> 审核中(1) ──通过──> 已上线(4)、定时上线(3) 或 待手动发布(6)
   ↑                       └──拒绝──> 审核失败(2) ──修改后再提交
   └────────────────────────────────────────────────────── 已下架(5)
```

> 过审时按版本当时的发布设置上线或进入待发。

> 注：`status_value === null` 表示后端未下发 status（草稿创建中或边缘态）。这种情况下 `isReadOnly = false`（与网页端资料编辑行为对齐），可继续走编辑/补资料路径——但要意识到这是非常规态，建议主动复查或刷新数据。BFF adapter 内部还存在历史 fallback 把缺失值表示为 `-1`，但 analysis 层已统一收敛为 `null`，模型不应再依赖 `-1` 这个值。

### 字段可编辑性

| 状态码 | 名称 | 普通资料编辑 | 版本操作 |
|---|---|---|---|
| `0` | 未发布 | 可编辑 | 可提审，发布档期随提审提交 |
| `2` | 退回可编辑 | 可编辑 | 根据最新事件说明退回原因，可修改后重新提审 |
| `1` | 审核中 | 只读 | 可切换发布方式或撤审 |
| `3` | 定时上线 | 只读 | 可改期、确认立即上线或取消上线 |
| `4` | 已上线 | 只读 | 如需更新，先检查可编辑草稿 |
| `5` | 已下架 | 只读 | 如需更新，先检查可编辑草稿 |
| `6` | 待手动发布 | 只读 | 可改为定时、确认立即上线或取消上线 |

判断依据：用 `list-versions` 找当前版本，并在需要时用 `get-version` 读取当前声明的 `status` 和 `revision`；字段是否可编辑同时以目标模块当次返回为准。业务判断使用 `status`。**永远以当前读取结果为准**，不要凭对话历史推断。

⚠️ 遇到无法由 `status` 判断的生命周期状态时一律停止并报告“无法确认”。游戏资料编辑页可在 app scope 已明确时使用 CLI 的规范固定地址；公开商店页只有在审核通过且已确认上线后才展示，未确认上线前即使能按 app scope 推导地址也不要输出或描述该入口；包体管理等其它页面不由 CLI 承诺入口地址，不要从读取结果推导或拼接。

### 状态值与业务事件

历史事件读取 `get-version.result.logs[]`（或 `list-versions.result.list[].last_event`）区分。不能仅凭当前 `status` 还原以下业务事件：
- 真的"被审核驳回"（`logs[].event === 'review_rejected'`，可能附 `reason` 或 `note`）
- 用户主动取消待发（`logs[].event === 'schedule_cancelled'`）

仅看当前 `status` 不能区分历史事件。用户询问具体拒审或取消上线原因时，先按
`updated_time` 选择对应 `event` 的最近记录；`updated_time` 缺失时保持服务端返回顺序，
不能假定数组尾部一定最新。日志缺失、原因为空或事件为 `unknown` 时明确说明无法确认。

| event | 业务事件 |
|---|---|---|
| `draft_created` | 创建新版本 |
| `review_submitted` | 提交审核；本次提审可一次性携带或沿用 `release_schedule` |
| `review_withdrawn` | 撤销审核 |
| `review_approved` | 审核通过 |
| `review_rejected` | 审核失败（真驳回，可能附 `reason` 或 `note`） |
| `schedule_changed` | 更改发布方式或定时时间（可能附 `release_time`） |
| `schedule_cancelled` | 取消手动或定时待发，版本可重新编辑 |
| `published` | 游戏上线 |
| `unknown` | 上游返回了尚未识别的新事件，不能自行解释 |

`logs` 的返回顺序不保证是时间正序。回溯"最近一次发生了
什么"时，对目标 `event` 的记录按非空 `updated_time` 取最大值；无法比较时间时只报告
候选事件和服务端顺序，不宣称哪条最新。同一版本可能反复提审被拒，"上一版为什么被拒"
应寻找最近的 `review_rejected`，读取它的 `reason` 或 `note`。找不到该事件说明无法证明
发生过真实驳回，不能把 `schedule_cancelled` 当成拒审。

### 发布档期与确认上线

提审时通过 `release_schedule` 指定发布方式。精确定时使用秒级 Unix 时间 `release_time`。

| 场景 | 用哪个工具 | 何时传发布档期 |
|---|---|---|
| 草稿首次发布且要精确定时上线 | `submit-review` | 在提审这一次调用里传 `release_schedule={kind:"scheduled_exact", release_time:<Unix秒>}`；先把用户给出的绝对或相对时间换算为 Unix 秒，审核通过后系统按它自动进入 `status="scheduled"`（定时上线） |
| 草稿首次发布且要立即上线 | `submit-review` | 传 `release_schedule={kind:"immediate"}`，审核通过后立即进入 `status="online"`（已上线） |
| 草稿过审后再确认上线 | `submit-review` | 当命令 Schema 包含 `manual` 时传 `release_schedule={kind:"manual"}`，过审后进入 `status="manual_ready"`（待手动发布） |
| `status="manual_ready"` 或 `status="scheduled"` 希望现在上线 | `publish-now` | 命令可用时，从 `get-version` 读取当前版本的 `revision`，预览请求，取得用户确认后带 `--yes` 发布，并读回版本状态 |
| 审核中想调整发布方式 | `update-release-settings` | 传 `revision` 和新的档期，可选立即、定时或手动。选定时时，新时间须至少提前 6 小时 |
| `status="manual_ready"` 改定时，或 `status="scheduled"` 改期 | `update-release-settings` | 传 `revision` 和新的定时档期，时间须晚于现在。定时待发只可调整定时时间 |
| 仅有旧命令，且 `status="scheduled"` 到点仍未发布 | `publish-scheduled-release` | 重新读取并确认 `release_time <= 当前时间`；展示立即上线影响，用户确认后执行并读回版本与分发状态 |
| `status="manual_ready"` 或 `status="scheduled"` 想取消上线 | `cancel-pending-release` | 传 `revision`，预览并确认后执行，可修改后重新提审。旧定时命令为 `cancel-scheduled-release` |

预检和提审使用同一份 `release_schedule`。用户只给季度、月份或节日前后等模糊档期时，请确认具体时间或其他上线方式。

执行前从当前 Catalog 核对命令和参数。旧的 `reschedule-release` 用于定时待发，要求新时间晚于当前时间 6 小时。

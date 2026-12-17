# 三引擎跨端发布准备度（`app +ecosystem-status`）

只读聚合 Instant（`mini_app`）、H5（`h5`）、UrhoX（`spark`）三类游戏在 Android / iOS / PC 三端的准备度。一次读取包体类型、主包体槽位、引擎版本、分发状态、资质与合规进度，输出 `runtime`、`platforms`、`blockers`、`warnings` 和可直接执行的 `next_commands`。

## 适用与边界

- 用户问“这个游戏三端能不能测 / 能不能发 / 还差什么配置”时使用。
- 纯原生 APK / Windows 游戏返回 `out_of_minigame_scope: true`，并路由到 `app analyze-app-status`；本命令不展开原生包体和 EXE 逻辑。
- 与 `app precheck-review` 严格区分：本命令不做提审意图确认、不创建草稿、不生成 prepare-review snapshot、不触发 `precheck-review`，全程只有 GET 读请求。
- 资料字段级的完整缺失清单仍由 `app analyze-app-status` 负责；本命令把资料级问题汇总到 `warnings`，不替代正式提审预检。

## 调用

参数：`--dev-id`（可选）、`--app-id`（可选）、`--format json|pretty`、`--json`。`--app-id` 缺失时依次使用 `.taptap/project.json` 绑定和当前 invocation profile 的已保存范围；都没有时返回标准 validation error。

命令是 `app` 下的扁平 `+` 叶子命令，风险等级固定为 `read`。不要把它写进提审链路。

## 输出怎么读

- `runtime`：`instant` / `h5` / `urhox` / `unknown`。优先看主包体已绑定类型，再看已声明/可用包体类型；`getMiniAppInfo` 的 `package_type` 只用于在包体信息缺失时补全。
- `is_level`：只在服务端明确返回时出现；缺失表示无法确认，不能当作 `false`。
- `package_state`：
  - `declared_types` / `available_types` 来自包体类型声明接口；`conflict=true` 表示服务端判定声明与当前应用形态冲突（`empty_reason=declared_not_applicable`），先按阻塞项处理，不要继续绑定包体。
  - `main_slot_bound`、`bound_kind`、`bound_version`、`bound_package_id` 来自同次 `listPackages` 的 `package_slots.main`；`bound_version` 优先使用候选的 `version_name`。
  - `testable_candidates_count` 和 `self_test_target` 来自当前引擎的版本列表；该接口不可用时回退到 `listPackages` 中同类型的 `status=ready` 候选。`self_test_target.kind` 为 `package_id`（Instant/H5）或 `version_code`（UrhoX）。
  - `spark_only_package_selection=true` 表示应用只能绑定 TapTap 制造（spark）主包体；信号同时从 `listPackages` 根字段和 `package` 模块读取。运行时按 UrhoX 处理，误绑 h5/apk/mini_app 主包体会报 `spark_only_package_selection_conflict`，且各端 `playable` 为 false。
- `platforms.<android|ios|pc>.playable`：同时要求主包体已绑定、无类型冲突（含 spark-only 冲突），且当前分发状态可玩。`region_flag_*` 优先按明确枚举判定：`0` / `4` 为提供游玩，其他数字（包括 `1` 预约、`3` 敬请期待及未知枚举）一律不可玩；仅在值不是数字时才回退到 `value_labels`，并先拦截“预约 / 敬请期待 / 未 / 暂不 / 不可 / 不提供 / 不开放 / 停止 / 下线 / unplayable”等否定文案。`distribution_status` 是服务端 `value_labels` 文案，`distribution_value` 是原始值。
- `platforms.pc.distribution_mode`：
  - `unsupported_for_instant`：TapTap PC 容器暂未启用 Instant，固定不可玩，不应上传 Windows 包或配置 PC 分发。
  - `h5_pc_official`：H5 只能走 `PC_OFFICIAL`；`exemptions` 固定包含 `windows_slot_forbidden`，禁止使用 Windows 槽或 `PC_STEAM`。
  - `spark_pc_managed`：UrhoX 的 PC 由制造容器管理；`exemptions` 说明无需普通 Windows EXE、启动器和硬件配置。
- `platform-status` 整体降级时，Android/iOS 报 `*_distribution_status_unavailable`，PC 报 `*_pc_distribution_status_unavailable`，不会误报“未开启 PC 分发”。
- `platforms.ios.ios_overrides_present`：`assets-upload` 中任一可见 `*_ios` 覆盖素材非空时为 `true`，仅表示存在覆盖素材，不代表完整。
- `compliance`：
  - `sce_agreement`：`agreed` / `required` / `not_applicable` / `unknown`。`required` 只来自 `analyzeAppStatus` 的 `SCE_AGREEMENT_REQUIRED`；关卡或 UrhoX 游戏未签时按阻塞项处理。`is_level` 依次取资料体检、小游戏信息、资质 `assessment.is_level`，都缺失时为未知。
  - `mini_app_privacy`：`approved` / `draft` / `missing` / `not_applicable` / `unknown`；查询失败或接口不可用为 `unknown`，不能当作缺失，也不能当作通过。`none` / `state_none` / `unspecified` 视为缺失；驳回态也归为 `missing`，并额外给出 `mini_app_privacy_rejected`。资质 `requirements` 中 `subject=privacy-compliance` 且 `requirement=not_applicable` 时为 `not_applicable`。
  - `filing`：`approved` / `pending` / `missing` / `not_applicable` / `unknown`；H5 备案与自身 ICP 分开判断：`record_exists=false` 为 `missing`；`filing_state` 与 `icp_state` 任一驳回都归为 `missing`（并给出 `mini_app_filing_rejected`）；只有 ICP 通过不能代表备案通过；`icp_status_processed_icp_result` 属于合法通过态；`icp_status_not_required` 不阻塞已通过的备案；状态未确认（如 `icp_status_unspecified`）为 `unknown`。资质 `requirements` 中 `subject=icp-filing` 且 `requirement=not_applicable` 时为 `not_applicable`，用于备案豁免的关卡/单机小游戏。
- `blockers` / `warnings`：`code` 是稳定分支标识；`severity` 为 `error` / `warning` / `info`；`action_type` 为 `cli` / `web` / `maker`。`next_command` 只放真实 CLI 命令（写命令一律是 `--dry-run` 预览或带明确 `--yes` 的协议签署），网页和 Maker 动作放 `url`。
- `modules`：每个辅助读取的 `available` / `unavailable`、operationId、稳定错误码和上游数字码。单个模块因未开通、无权限或业务错误返回时只降级该模块；登录失效（401）、网络失败和契约错误仍会让整条命令失败。
- `next_commands`：按 blockers/warnings 顺序去重后的 CLI 命令集合，可直接复制执行；网页动作不在其中。

## 三引擎分端规则

| 运行时 | Android / iOS | PC |
| --- | --- | --- |
| Instant (`mini_app`) | 依赖可见 `region_flag_android` / `region_flag_ios` 与主包体绑定 | 固定不可玩，`unsupported_for_instant` |
| H5 (`h5`) | 同上；iOS 覆盖素材单独标记 | 需要 `app_platforms` 含 `PC_OFFICIAL`，且 `region_flag_pc.options` 含 `4`；`windows` 槽不得有绑定 |
| UrhoX (`spark`) | 同上；SCE 协议按关卡/制造规则检查 | 同 H5 的 `PC_OFFICIAL` 检查，模式为 `spark_pc_managed`；竖版 `cover_vertical` 必填时缺失会报阻塞 |

## 典型阻塞项与接续

- `main_slot_unbound`：主包体未绑定。仅当槽位 `available=true` 且无声明冲突时，才给出 `app select-package --dry-run`（UrhoX 为 `app +bind-spark-version --dry-run`）；槽位不可用时改为开发者后台动作，声明冲突时改为 `package-management diagnose-package-type`，无候选时给出上传或创建版本命令。
- `mini_app_version_missing` / `h5_version_missing`：引擎版本列表为空，先上传并创建版本。`+create-mini-app-version` 预览命令包含必填的 `--artifact-id`、`--version-name`、`--task-id` 和 `--idempotency-key`。
- `spark_version_missing`：Maker 侧没有可绑定版本。先到 Maker 构建并发布，再回 CLI 绑定。
- `h5_pc_official_not_enabled` / `h5_pc_official_unavailable`：PC 平台未开启或 `region_flag_pc` 未返回 `4`，在开发者后台处理。
- `h5_windows_slot_forbidden`：H5 的 `windows` 槽存在历史绑定，用 `app clear-package --dry-run` 清理。
- `spark_cover_vertical_missing`：UrhoX 竖版封面缺失，在开发者后台补齐 Windows 素材。
- `spark_only_package_selection_conflict`：应用只接受 spark 主包体但当前绑定了其他类型；按 `next_command` 重新绑定 spark，必要时先诊断包体声明。
- `*_distribution_status_unavailable`：`platform-status` 读取失败或缺少平台字段，先恢复读取，不要直接判定“未开启”。
- `sce_agreement_required`：先展示协议名称和 `url`，用户在当前对话明确同意后才能执行带 `--yes` 的 `app agree-sce-agreement`。
- `mini_app_privacy_missing` / `mini_app_filing_missing`：在开发者后台办理；办理中降级为 warning。隐私或备案被驳回时分别报 `mini_app_privacy_rejected` / `mini_app_filing_rejected`。

任何 `unknown` 都不等于通过；报告结论时说明缺少哪项证据，不要用其他平台的乐观状态代替。

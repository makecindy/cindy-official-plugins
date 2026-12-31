# 小游戏跨端发布准备度（`app +ecosystem-status`）

只读核对 Tap 小游戏、H5、普通星火和 TapTap 制造在 Android、iOS 和 PC 上的包体、分发状态与合规进度。

## 适用与边界

- 仅在用户明确要求检查小游戏三端配置或可玩性时使用。
- 纯原生 APK / Windows 游戏返回 `out_of_minigame_scope: true`，并路由到 `app analyze-status`；本命令不展开原生包体和 EXE 逻辑。
- 与 `app precheck-review` 严格区分：本命令不做提审意图确认、不创建草稿、不生成 prepare-review snapshot、不触发 `precheck-review`，全程只有 GET 读请求。
- 资料字段级的完整缺失清单仍由 `app analyze-status` 负责；本命令把资料级问题汇总到 `warnings`，不替代正式提审预检。

## 调用

参数：`--dev-id`（可选）、`--app-id`（可选）、`--format json|pretty`、`--json`。`--app-id` 缺失时依次使用 `.taptap/project.json` 绑定和当前 invocation profile 的已保存范围；都没有时返回标准 validation error。

命令是 `app` 下的扁平 `+` 叶子命令，风险等级固定为 `read`。不要把它写进提审链路。

## 输出怎么读

- `runtime` 包括 `instant`、`h5`、`spark`、`urhox`、`unknown`。普通星火和 TapTap 制造（Maker）共用 `spark` 地图包。`app analyze-status` 返回的 `app_form=spark` 指普通星火，`app_form=urhox` 指使用 UrhoX 引擎的制造游戏。只知道包体类型时也会显示 `runtime=spark`，不能据此判断引擎。主槽为 APK 时按实际附加包判断是 H5 还是 Tap 小游戏，不能从可用类型推断绑定。
- `is_level`：只在服务端明确返回时出现；缺失表示无法确认，不能当作 `false`。
- `package_state`：
  - `declared_types` / `available_types` 来自包体类型声明接口；`conflict=true` 表示服务端判定声明与当前应用形态冲突（`empty_reason=declared_not_applicable`），先按阻塞项处理，不要继续绑定包体。
  - `main_slot_bound`、`bound_kind`、`bound_version`、`bound_package_id` 沿用主包展示。V1 读取 `package_slots.main`，V2 优先展示已选 APK，未选 APK 时展示小游戏。`bound_version` 优先使用候选的 `version_name`。
  - 已有 APK 时，`companion_kind` 和 `companion_package_id` 展示同一草稿的小游戏。H5 使用 `h5` 和版本 ID，Tap 小游戏使用 `mini_app` 和小游戏包 ID（V1 附加槽为 `tap_mini_app_play`）。写入以当次槽位快照为准。
  - `testable_candidates_count` 和 `self_test_target` 来自当前引擎的版本列表；该接口不可用时回退到 `listPackages` 中同类型的 `status=ready` 候选。`self_test_target.kind` 为 `package_id`（Instant/H5）或 `version_code`（普通星火和制造）。
  - `spark_only_package_selection=true` 表示主包只选地图版本。若已绑其他类型，会报 `spark_only_package_selection_conflict`。核对实际形态和主槽，勿自动换包。
- `platforms.<android|ios|pc>.playable` 要求主包已绑定、类型无冲突且该端已开放。核对 `distribution_value` 和 `distribution_status`。敬请期待（`1`）和预约（`3`）均不可玩。
- `platforms.pc.distribution_mode`：
  - `unsupported_for_instant`：TapTap PC 容器暂未启用 Instant，不能直接复用 Instant 包在 PC 游玩。独立 Windows 下载另查当前平台、声明、权限和槽位。
  - `h5_pc_official` 仅适用 `PC_OFFICIAL`。V2 无 EXE 时可直接复用 H5，已选 Windows 时保留其独立分发。V1 以实际返回的 `windows_slot_forbidden` 为准。
  - `spark_pc_managed` 表示普通星火或制造复用地图，无需另传 EXE 或配置启动器。
- `platform-status` 整体降级时，Android/iOS 报 `*_distribution_status_unavailable`，PC 报 `*_pc_distribution_status_unavailable`，不会误报“未开启 PC 分发”。
- `platforms.ios.ios_overrides_present`：`assets-upload` 中任一可见 `*_ios` 覆盖素材非空时为 `true`，仅表示存在覆盖素材，不代表完整。
- `compliance`：
  - `sce_agreement`：`agreed` / `required` / `not_applicable` / `unknown`。`required` 只来自 `analyzeAppStatus` 的 `SCE_AGREEMENT_REQUIRED`；关卡或 UrhoX 游戏未签时按阻塞项处理。`is_level` 依次取资料体检、小游戏信息、资质 `assessment.is_level`，都缺失时为未知。
  - `mini_app_privacy`：`approved` / `draft` / `missing` / `not_applicable` / `unknown`；查询失败或接口不可用为 `unknown`，不能当作缺失，也不能当作通过。`none` / `state_none` / `unspecified` 视为缺失；驳回态也归为 `missing`，并额外给出 `mini_app_privacy_rejected`。资质 `requirements` 中 `subject=privacy-compliance` 且 `requirement=not_applicable` 时为 `not_applicable`。
  - `filing`：`approved` / `pending` / `missing` / `not_applicable` / `unknown`；H5 备案与自身 ICP 分开判断：`record_exists=false` 为 `missing`；`filing_state` 与 `icp_state` 任一驳回都归为 `missing`（并给出 `mini_app_filing_rejected`）；只有 ICP 通过不能代表备案通过；`icp_status_processed_icp_result` 属于合法通过态；`icp_status_not_required` 不阻塞已通过的备案；状态未确认（如 `icp_status_unspecified`）为 `unknown`。资质 `requirements` 中 `subject=icp-filing` 且 `requirement=not_applicable` 时为 `not_applicable`，用于备案豁免的关卡/单机小游戏。
- `blockers` / `warnings`：`code` 是稳定分支标识；`severity` 为 `error` / `warning` / `info`；`action_type` 为 `cli` / `web` / `maker`。`next_command` 只放真实 CLI 命令（写命令一律是 `--dry-run` 预览或带明确 `--yes` 的协议签署），网页和 Maker 动作放 `url`。
- `modules`：每个辅助读取的 `available` / `unavailable`、operationId、稳定错误码和上游数字码。单个模块因未开通、无权限或业务错误返回时只降级该模块；登录失效（401）、网络失败和契约错误仍会让整条命令失败。
- `next_commands`：按 blockers/warnings 顺序去重后的 CLI 命令集合，可直接复制执行；网页动作不在其中。

## 分端规则

- 只核对已选平台。H5 和地图包在 Android、官方 PC 以 `4` 开放，iOS 以 `0` 开放。官方 PC 需已选 `PC_OFFICIAL`，且 `region_flag_pc` 的选项包含 `4`、当前值为 `4`。仅选手机时无需增开 PC。
- H5 和 TapTap 制造可选官方 PC。普通星火和 Tap 小游戏仅非关卡可新增官方 PC，关卡可保留已选或恢复已发布的官方 PC。非关卡普通星火不支持独立首发。
- 普通星火和制造已选端均为敬请期待或预约时，可暂不绑地图。可玩性提示不等于提审阻塞。

## 典型阻塞项与接续

- `main_slot_unbound` 表示主包未绑定。要开放游玩时，核对槽位 `available=true` 且无声明冲突后，用 `app select-package --dry-run` 预览绑定。普通星火和制造用 `app +bind-spark-version --dry-run`。槽位不可用时转开发者后台，声明冲突时用 `package-management diagnose-package-type`。
- `mini_app_version_missing` / `h5_version_missing`：引擎版本列表为空，先上传并创建版本。`+create-mini-app-version` 预览命令包含必填的 `--artifact-id`、`--version-name`、`--task-id` 和 `--idempotency-key`。
- `spark_version_missing` 时查 `package-management list-spark-versions`。只在确认是制造项目时引导到 Maker 构建。
- H5 需要增开 PC 时按[H5 开通 PC](taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md#h5-开通-pc-分发入口)处理。`h5_pc_official_unavailable` 和 `spark_pc_official_unavailable` 表示尚未确认可用的开放选项，先核对最新模块。
- 只在 V1 明确报告 `h5_windows_slot_forbidden` 且用户确认清理时预览 `app clear-package --dry-run`。V2 的 Windows 和 H5 可以共存。
- `spark_cover_vertical_missing`：UrhoX 竖版封面缺失，在开发者后台补齐 Windows 素材。
- `spark_only_package_selection_conflict` 表示地图主槽绑定了其他类型，按 `next_command` 核对候选或先诊断声明。
- `*_distribution_status_unavailable`：`platform-status` 读取失败或缺少平台字段，先恢复读取，不要直接判定“未开启”。
- `sce_agreement_required`：先展示协议名称和 `url`，用户在当前对话明确同意后才能执行带 `--yes` 的 `app agree-sce-agreement`。
- `mini_app_privacy_missing` / `mini_app_filing_missing`：在开发者后台办理；办理中降级为 warning。隐私或备案被驳回时分别报 `mini_app_privacy_rejected` / `mini_app_filing_rejected`。

任何 `unknown` 都不等于通过；报告结论时说明缺少哪项证据，不要用其他平台的乐观状态代替。

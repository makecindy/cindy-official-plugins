# 小游戏配置与 Spark 项目绑定

本页覆盖小游戏容器的基础信息、简称、服务器域名、自测白名单、基础库版本、屏幕方向、隐私声明，以及 `+bind-spark-project` 与 `+bind-spark-version` 的区别。资料类文字字段仍走 `app save-changes` 的 read-before-write 流程，字段 ID 以 `taptap-cli app get-module --dev-id <developerId> --app-id <appId> --data '{"module_id":"<module_id>"}'` 的当次返回和 [field map](taptap-suite/references/taptap-app-edit/references/app-edit-field-map.md) 为准。

## 基础信息与容器状态

```bash
# quality-gate: dry-run-skip=live-read
taptap-cli app get-mini-app-base-config --dev-id <developerId> --app-id <appId>
# quality-gate: dry-run-skip=live-read
taptap-cli app get-mini-app-info --dev-id <developerId> --app-id <appId>
```

- `get-mini-app-base-config` 返回 `miniapp_id`、`miniapp_category`、`privacy_status`、`region`、`secret_key_masked`；`miniapp_id` 为空表示该应用未开通小游戏容器。
- `privacy_status`：0 未生效、1 已声明不处理个人信息、2 已配置隐私协议；不要把 0 当作已配置。
- `get-mini-app-info.draft_version` 含简介、图标、横幅、截图、屏幕方向和审核状态；写入前先读当前草稿并保留最新 `expected`，不要用旧值覆盖并发修改。
- `get-mini-app-secret` 返回 AppSecret 明文且读取会写入审计日志。本插件不提供该命令，避免明文凭证进入模型上下文；用户需要服务端对接时，请用户在终端自行执行 `taptap-cli app get-mini-app-secret --dev-id <developerId> --app-id <appId>` 查看，不要通过插件读取、转述或写入文件。
- `ensure-intl-mini-app` 为写操作，仅在该应用确实需要海外小游戏容器时使用；先确认地域和现有配置。

## 简称

```bash
# quality-gate: dry-run-skip=live-read
taptap-cli game-service iap get-short-title --dev-id <developerId> --app-id <appId>
taptap-cli game-service iap save-short-title --dev-id <developerId> --app-id <appId> \
  --data '{"short_title":"<short-title>"}' --idempotency-key <short-title-key> --dry-run
```

简称最长 12 个字符，修改受剩余次数限制。读取结果区分当前生效 `short_title`、审核中 `requested_short_title` 和状态；审核中或驳回不等于已生效。iOS 直购（ACA）依赖简称审核通过，面板不可用原因见 [IAP 参考](taptap-suite/references/taptap-game-service/references/iap.md)。

## 服务器域名白名单

```bash
# quality-gate: dry-run-skip=live-read
taptap-cli game-service domain-config get --dev-id <developerId> --app-id <appId>
taptap-cli game-service domain-config save --dev-id <developerId> --app-id <appId> \
  --data '{"request":["https://api.example.com"],"socket":["wss://socket.example.com"],"upload":["https://cdn.example.com"],"download":["https://cdn.example.com"]}' \
  --idempotency-key <domain-key> --dry-run
```

- 先 `get` 读回完整白名单，以当前结果为底稿提交完整六类列表（`request` / `upload` / `download` / `socket` / `udp` / `tcp`），不要只传要新增的一类，避免覆盖其他域名。
- `request` / `upload` / `download` 只接受裸 `https://` origin；`socket` 只接受裸 `wss://` origin。不能带路径、查询串、通配符、localhost 或私网地址。
- 每个分类最多 200 条；域名条目必须是独立字符串，不要写成逗号分隔的一个字符串。

## 自测用户白名单

```bash
# quality-gate: dry-run-skip=live-read
taptap-cli package-management list-mini-app-test-users --dev-id <developerId> --app-id <appId>
taptap-cli package-management add-mini-app-test-users --dev-id <developerId> --app-id <appId> \
  --data '{"user_ids":["123456789"]}' --idempotency-key <test-user-key> --dry-run
taptap-cli package-management delete-mini-app-test-users --dev-id <developerId> --app-id <appId> \
  --data '{"user_ids":["123456789"]}' --idempotency-key <test-user-key> --dry-run
```

- `user_ids` 必须是非空数组，每项是正十进制 TapTap 用户 ID 字符串，无前导零或符号。
- 单次增删最多 90 人；超过上限先清理过期测试用户，再分批添加。
- 白名单只影响沙盒/自测可见性，不改变正式发布范围。

## 基础库版本

```bash
# quality-gate: dry-run-skip=live-read
taptap-cli package-management get-mini-app-runtime-versions --dev-id <developerId> --app-id <appId>
taptap-cli package-management save-mini-app-runtime-version --dev-id <developerId> --app-id <appId> \
  --data '{"scope":"DEFAULT","min_runtime_version":"1.2.3"}' --idempotency-key <runtime-key> --dry-run
taptap-cli package-management save-mini-app-runtime-version --dev-id <developerId> --app-id <appId> \
  --data '{"scope":"PN","pn":"tapapp_android","min_runtime_version":"1.2.3"}' --idempotency-key <runtime-key> --dry-run
```

- `scope=DEFAULT` 写默认最低基础库版本，必须省略 `pn`；`scope=PN` 必须带可配置的 `pn`，只覆盖该端。
- `min_runtime_version` 传空字符串表示清除该范围并继承默认；不要传未出现在 `runtime_version_list` / `runtime_version_options_by_pn` 的版本。
- `runtime_version_config_writable=false` 时服务端尚未支持分端配置，不要绕过。

## 屏幕方向

```bash
taptap-cli package-management update-mini-app-package-orientation --dev-id <developerId> --app-id <appId> \
  --data '{"package_id":"<package-id>","device_orientation":"portrait","expected_screen_orientation":1}' \
  --idempotency-key <orientation-key> --dry-run
taptap-cli package-management update-spark-orientation --dev-id <developerId> --app-id <appId> \
  --data '{"screen_orientation":1}' --idempotency-key <spark-orientation-key> --dry-run
```

- `device_orientation` 为 `portrait` 或 `landscape`；`expected_screen_orientation` 是本次读取到的当前值（0 横屏、1 竖屏），用于并发保护。
- `package_id` 用小游戏包列表中的真实包 ID；Spark 容器用 `update-spark-orientation`，不要混用资料页 Spark 版本绑定命令。

## 隐私声明

普通游戏和关卡的日常隐私维护按[独立声明流程](taptap-suite/references/taptap-qualification/references/material-handoff-resume.md#隐私声明办理流程)办理。先查进度。只有开发者明确确认游戏和第三方服务均不处理个人信息，且支持首次保存时，才预览“不处理个人信息”草稿，并在同一次保存确认中说明好友、昵称头像、相册等功能可能受限。

```bash
# quality-gate: dry-run-skip=live-read
taptap-cli qualification get-privacy-progress --dev-id <developerId> --app-id <appId> --json
taptap-cli qualification save-mini-app-no-processing-draft --dev-id <developerId> --app-id <appId> \
  --data '{"expected_snapshot":"<snapshot>","confirm_no_processing":true}' --idempotency-key <privacy-key> --dry-run
```

- `expected_snapshot` 来自独立隐私进度。确认保存后沿用原输入和幂等键执行并读回。已有声明先核对，不重复首次保存。涉及个人信息、联系人或历史正文修改时由用户在开发者后台办理。普通游戏进入“资质认证 → 隐私合规”，关卡进入“游戏包体”，提前说明后者保存可能直接送审，返回后先核对进度。
- 具备提交条件时，按最新独立声明快照预览 `submit-privacy-review`，获得提审确认后直接提交，无需选包或扫描。仅用户明确要求扫描或旧提审接口同时要求 `version_id` 和 `report_key` 时才[按需扫描](taptap-suite/references/taptap-qualification/references/material-handoff-resume.md#按需扫描)。失败时先核对，不自动补扫或重试。
- 只有办理[创意工坊升级](taptap-suite/references/taptap-app-edit/references/app-edit-level-upgrade.md)时才使用升级流程核对所选包体和扫描报告。

## Spark 项目绑定与版本绑定

```bash
# quality-gate: dry-run-skip=live-read
taptap-cli app list-spark-user-projects
# quality-gate: dry-run-skip=live-read
taptap-cli app get-spark-binding-info --dev-id <developerId> --app-id <appId>
taptap-cli app +bind-spark-project --dev-id <developerId> --app-id <appId> \
  --project-id <project-id> --collection-app-id <collection-app-id> --screen-orientation 1 \
  --idempotency-key <binding-key> --dry-run
taptap-cli app +bind-spark-project --dev-id <developerId> --app-id <appId> \
  --project-id <project-id> --collection-app-id <collection-app-id> --screen-orientation 1 \
  --idempotency-key <binding-key> --yes
taptap-cli app +bind-spark-version --dev-id <developerId> --app-id <appId> \
  --data @spark-binding.json --idempotency-key <version-binding-key> --dry-run
```

- `+bind-spark-project` 把当前应用绑定到一个 Maker/Spark **项目**，是不可逆的高风险写操作。`+bind-spark-version` 只把已存在的 Spark **版本**绑定到资料页主包体；两者不是同一件事，不能互相替代。
- 项目 ID 用 `list-spark-user-projects` 的返回值；绑定前用 `get-spark-binding-info` 确认当前未绑定或已绑定到同一项目。已绑定其他项目时工作流会拒绝切换，必须到开发者后台处理。
- `--dry-run` 只离线校验并预览，不发网络请求；应用时必须复用同一 `--idempotency-key` 并加 `--yes`。`--collection-app-id` / `--screen-orientation` 是否必填由当前发布 schema 决定，缺失时按错误提示补齐，不要猜。
- 绑定成功后工作流会读回 `get-spark-binding-info`；结果未知时先读回，不要重复绑定。

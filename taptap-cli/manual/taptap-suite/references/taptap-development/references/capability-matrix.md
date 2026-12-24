# 跨端能力矩阵与错误码

## 什么时候用

- 不确定某个生态能力在 Instant / H5 / UrhoX、Android / iOS / PC / macOS、国内 / 海外能否使用。
- 接入前需要确认裁剪后的可用形态（`supported_features`）与最低运行时版本。
- 需要解释一个客户端错误码，且它可能在不同通道含义不同。

数据来自 CLI 内嵌的 `capability_matrix.json` 与 `errno_catalog.json`（与官方文档 `/dev/engine/capability-matrix/` 和 `/dev/api/common-errors-auth/` 对齐），不需要阅读本 reference 重新抄写结论。

## capabilities

```bash
taptap-cli development capabilities ads --runtime h5 --platform pc --region cn
taptap-cli development capabilities iap
taptap-cli development capabilities update --runtime h5
taptap-cli development capabilities --runtime instant --platform pc
```

- 不传 capability 时列出过滤后的全部条目；region 默认 `cn`。
- `--runtime`：`instant` / `h5` / `urhox`（别名 `mini_app`、`tap` → instant；`spark`、`maker` → urhox）。
- `--platform`：`android` / `ios` / `pc` / `macos`（`windows` → pc，`osx` → macos）。
- `--region`：`cn` / `intl`。
- 输出含 `runtime_baseline`（容器版本与接入状态）、`catalog`（能力清单）和 `entries`（条目事实）。
- 版本更新（`update`，别名 `update-manager` / `get-update-manager` / `version-update`）：仅 Instant 运行时（Android CN / iOS CN/Intl）支持 `tap.getUpdateManager`；H5 全端与 UrhoX 全端均为 `unsupported`，版本更新由宿主容器管控，H5 同 TapTap 进程内刷新页面不会换整包，验收新版本需重启 TapTap 客户端进程。

status：`supported` 可用；`degraded` 形态裁剪；`gated` 实现就绪但受放量开关门控；`unsupported` 不支持。未命中任何规则的组合按 `unsupported` 且 notes 标注未验证范围。

## docs --errno

```bash
taptap-cli development docs --errno=100 --runtime h5 --platform pc
taptap-cli development docs --errno 80020
taptap-cli development docs --errno 1100003 --platform android
```

- `--errno` 不能与 `--sources` / `--coverage` / `--query` / `--api` 或 topic 同时使用（可加 `--offline` 禁用未命中时的官方搜索回退）。
- 负数错误码建议写成 `--errno=-4`；也支持 iOS JS 评价字符串码（如 `--errno=REVIEW_ALREADY_EXISTS`）。
- `matched:false` 时自动走官方文档检索并返回 `search_results` 与 `/dev/api/common-errors-auth/` 入口，不猜测语义。
- `precision:family` 表示该条目覆盖一组错误码；组内具体序号的语义以官方文档为准。

必须结合 channel 解读同一个数字：

| channel | 典型码 | 含义方向 |
| --- | --- | --- |
| `common` | 0 / 1 / 3-6 / 100-104 / 108-109 / 112 / 1000 / 1003 / 1025 / 510001 | 通用 JS Bridge 与服务端/隐私/频控错误码（如 100 接口不支持、108 网络异常、109 响应为空、510001 调用频繁） |
| `ad` | 1000-1009 / 2001-2006 / 10001 | 广告加载/展示错误与 H5 不支持的广告类型（iOS onError errCode 为字符串） |
| `tap-achievement` | 80010 / 80020 / 80030 / 80100 | 成就未初始化/未登录、参数/ID 非法、网络/服务端异常、内部错误 |
| `tap-review` | 1100001-1100007 / `REVIEW_ALREADY_EXISTS` 等 | Android/PC/UrhoX 数字码与 iOS JS 字符串码 |
| `tap-relation` | 1100017-1100020 | 好友关系授权、拒绝、环境不支持、隐私用途未声明 |
| `tap-widget` | 1518001-1518006 | 1518003 未获允许/海外不支持，1518006 OS_NOT_SUPPORT（如 macOS） |
| `tapdb` | 1001-1004 | TapDB 参数非法、未初始化、环境不支持、内部失败 |
| `tap-cloud-save` / `tap-leaderboard` | 400000-400009 / 500000-500201 | 云存档与排行榜错误码段 |
| `navigate` / `payment` / `urhox-bridge` / `intl-host` | -4 / -2 / -1 / -6 / 2 / 501 | 单会话互导超限、Android/iOS 支付码、UrhoX 桥未注入或能力未接入（501） |

## template

`template --runtime urhox` 会拒绝 JavaScript 模板（`FailedPrecondition`），并提示改用 `SDK.CreateRewardedVideoAd` 与 `UrhoXServer + GameLobby`；markdown 指南仍会返回。

## integrate

```bash
taptap-cli development integrate ads --runtime h5 --platform pc
taptap-cli development integrate iap --runtime urhox --platform pc
# quality-gate: dry-run-skip=live-read
taptap-cli development integrate achievement --check --dev-id <developerId> --app-id <appId>
# quality-gate: dry-run-skip=live-read
taptap-cli development integrate iap --check --dev-id <developerId> --app-id <appId>
```

传 `--runtime` / `--platform` 时结果包含 `runtime_matrix`：

- 目标组合 `unsupported`：`remediation.blocked=true`，跳过线上检查，并列出 `supported_combinations`。
- `degraded` / `gated`：给出警告、可用与不可用形态；按 `supported_features` 裁剪实现。
- `--check` 同时命中 gated / degraded 时，矩阵警告保留在 `remediation.matrix_warning`，不会被线上检查结果覆盖。
- `--runtime urhox` 的 `next_commands` 不包含 JS 模板与 `check-multiplayer`；榜单、广告、联机额外给出 Lua 原生接口提示。
- 不传两个 flag 时输出与旧版本一致，不含矩阵字段。

`achievement --check` 与 `iap --check` 的真实读取字段、`shop_present` 推导和 `reference_only` 回退语义见 [official docs and integrate](taptap-suite/references/taptap-development/references/official-docs-and-integrate.md)。

## 维护

- 官方入口统一来自 `content/docs_bindings.json` + `content/docs_index.json`，矩阵条目不重复写 URL。
- 修改事实后跑 `go test ./shortcuts/development/`，矩阵会校验每个组合都有 state、notes 和合法枚举。
- 同步或校验官方 URL 时跑 `node scripts/verify-development-docs.mjs --sync` 与 `node scripts/verify-development-docs.mjs`，不要编造 404 链接。

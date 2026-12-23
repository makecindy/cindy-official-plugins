# 接入检查与官方文档索引

## development docs

`development docs` 以 `developer.taptap.cn/minigameapidoc` 为唯一事实源（不再维护手写生态 `.md` 与旧 `official_docs.json`），内嵌全站索引元数据与 16 个主题绑定，按需 HTTPS 拉取官方页面正文（转 Markdown，含多引擎 tab 代码块标题，本地 `cache/docs/` 缓存 24h，断网或 `--offline`/`--no-fetch` 降级为 `index_only`）。参数、回调、错误码以官方文档页面为准。

```bash
taptap-cli development docs --query 支付 --category tutorial --limit 5
taptap-cli development docs --api tap.requestPaymentGameItem --no-fetch
taptap-cli development docs /dev/tutorial/open-capabilities/achievement/ --offline
taptap-cli development docs iap --offline
# quality-gate: dry-run-skip=live-read
taptap-cli development docs iap
taptap-cli development docs --sources leaderboard
taptap-cli development docs --errno=510001 --runtime urhox --platform pc
```

- `--query <keyword>`：先查离线全站索引（`apis` > `title` > `headings` > `path`/`section` > `keywords`），未命中时自动回退到官方文档站全文索引搜索（`search_source=site_fulltext`，附正文匹配片段 `snippet`，24h 本地缓存）；支持 `--category`、`--limit`、`--offline`/`--no-fetch`、`--refresh`。
- `--api <name>`：精准匹配官方 API 页（兼容大小写与 `tap.` 前缀，本地未命中时会同步检查官方站新上线页面）；默认按需拉取正文，`--no-fetch`/`--offline` 只返回索引元数据与 URL；未命中返回 `not_found` 并在 `hint` 中附带官方文档搜索建议。
- `<path>`：传入规范路径（如 `/dev/api/payment/tap.requestPaymentGameItem/`），默认按需拉取正文（`--refresh` 跳过 24h 缓存，`--offline`/`--no-fetch` 只返回元数据）。仅允许同源规范路径，禁止任意 URL。
- `<topic>`：全部 16 个能力主题（含 `review`、`relation`、`navigate`、`build`、`tapdb`）默认直接按需拉取绑定的官方主页面并附带关联官方链接（`--online` 保留为兼容别名）；未知 topic 会在报错 `hint` 中附带官方搜索建议。
- `--sources [topic]`：由 `docs_bindings.json` + `docs_index.json` 离线生成全部官方入口清单，不要编造链接。
- `--errno` 解释客户端错误码，可配合 `--runtime` / `--platform` / `--offline`；结构化目录未收录时自动走官方文档检索并在 `search_results` 中返回相关页面，同时附上 `/dev/api/common-errors-auth/` 权威入口。
- 可通过 `TAPTAP_CLI_DOCS_BASE_URL`（仅允许 `https://`）切换文档站源（如 RND `https://developer.xdrnd.cn/minigameapidoc`）。

官方入口统一以 `developer.taptap.cn/minigameapidoc` 为准；CLI 不再重复维护大段接口散文。H5 / UrhoX 是否复用同一 `tap` API，按 `development capabilities` 和官方页面确认。

## development integrate --check

```bash
# quality-gate: dry-run-skip=live-read
taptap-cli development integrate achievement --check --dev-id <developerId> --app-id <appId>
# quality-gate: dry-run-skip=live-read
taptap-cli development integrate iap --check --dev-id <developerId> --app-id <appId>
# quality-gate: dry-run-skip=live-read
taptap-cli development integrate iap --check --dev-id <developerId> --app-id <appId> \
  --runtime urhox --platform pc
```

### ads / share

- `ads --check`、`share --check` 与 `iap --check` 属于小游戏专属检查，先以 `get-available-package-types` / 主包体槽位校验应用形态（对齐 `app +ecosystem-status` 权威判据）：
  - 纯原生 APK / Windows 应用（未开通小游戏）直接返回 `check_status=not_applicable`、`can_generate_code=false`，清空小游戏文档与 `template ad-manager` 引导，并在 `remediation` 明确区分原生 SDK（如 TapADN / TapPayment，当前 CLI 能力缺口）与小游戏能力。
  - 若主包体为原生 APK 但服务端允许附加试玩小游戏槽（`available_package_types` 含 `mini_app`），默认仍返回 `not_applicable` 防止误向 APK 本体推荐 JS 模板；仅显式传 `--runtime instant` 时才按试玩小游戏放行检查。
  - 包体声明冲突（`declared_not_applicable`）时返回 `not_applicable` 并路由到 `package-management diagnose-package-type`。
- `ads --check` 对合法小游戏进一步区分 `ad_spaces_empty_reason`（`MINI_APP_NOT_ENABLED` / `NON_MAKER_MEDIA`）、`status_reason`（`INCENTIVE_AGREEMENT_REQUIRED` / `RISK_BLOCKED`）与屏幕方向缺失，不把未开容器错报为缺方向。
- `leaderboard --check` 与 `achievement --check` 后台配置与原生 TapSDK 共用，对纯原生应用保持后台检查并在 `remediation.platform_note` 提示客户端应接对应平台 TapSDK 而非小游戏 `tap` JS API。

### achievement

- 当前 Catalog 有 `listAchievements` 时执行真实读取，并用 `--page-all` 语义遍历所有页；结果 `config` 含 `total`、`published_count`、`display_ids`。
- `can_generate_code=true` 要求至少一个已发布成就的 `display_id`；`audit_status` 为 `PUBLISHED`、`PUBLISHED_MODIFIED_AUDITING`、`PUBLISHED_MODIFIED_AUDITED` 或 `PUBLISHED_REJECTED` 才算线上可见。
- 没有成就、只有未发布成就或列表不完整时给出对应 `remediation` 和 next steps；不要拿未发布成就生成客户端代码。
- 当前环境 Catalog 尚未提供该操作时返回 `check_status=reference_only` 和缺口原因，不伪称已完成线上检查。

### iap

- 当前 Catalog 有 `getMiniAppIapConfig` 时执行真实读取；`config` 是脱敏摘要，不含任何 key、token 或 AES Key。
- `shop_present` 是从 `status` 推导的依赖信号，不是独立接口：`enabled`、`settlement_missing`、`not_opened` 表示商户已存在；`mini_app_not_opened`、`shop_not_created` 表示还没有可用商户。先按 `status` 和 `shop_present` 判断是开通小游戏、创建商户、创建财务主体还是开通内购，再给出修复路径。
- `status=enabled` 时 `can_generate_code=true`；`delivery_configured=false` 时即使已开通也提示先配置发货回调，购买无法发货。
- 当前环境 Catalog 尚未提供该操作时返回 `reference_only`；这不表示能力永远不可用，重试前先确认 Catalog/CLI 版本。
- 传 `--runtime` / `--platform` 时，跨端矩阵警告保留在 `remediation.matrix_warning`，不会被线上检查结果覆盖；目标 `unsupported` 时直接跳过线上检查。

## 结果字段速查

| 字段 | 含义 |
| --- | --- |
| `check_supported` | 当前环境是否真的执行了线上检查 |
| `check_status` | `completed` / `partial` / `reference_only` / `skipped_unsupported` / `not_applicable` |
| `config` | 脱敏后的真实现场摘要 |
| `can_generate_code` | 是否具备生成客户端调用代码的最低条件 |
| `runtime_matrix` | 所选运行时/平台的真实支持矩阵 |
| `remediation.matrix_warning` | 与线上检查并存的门控/裁剪警告 |
| `next_commands` / `remediation.next` | 下一步可执行命令或开发者中心动作 |

## development template

```bash
taptap-cli development template leaderboard-manager --runtime instant --platform android
taptap-cli development template achievement-manager --runtime urhox --platform android
taptap-cli development template iap-manager --runtime instant --platform ios --region cn
```

- 除原有 `ad-manager` 与 `multiplayer-*` 外，内置 7 个生态模板：`leaderboard-manager`、`achievement-manager`、`iap-manager`、`cloud-save-manager`、`relation-manager`、`widget-manager`、`navigate-manager`。
- 支持 `--runtime instant|h5|urhox`、`--platform android|ios|pc|macos`、`--region cn|intl`（默认 `cn`）：命中矩阵 `unsupported` 时拒绝生成；`--runtime urhox` 输出 Lua 5.4 模板（`iap-manager` 在 `h5`/`urhox`/`instant+pc`/`intl` 被拒绝）。
- 模板不含硬编码假 ID，需搭配 `taptap-cli game-service +export-constants --lang ts|js|cs|lua` 导出的真实配置常量使用。

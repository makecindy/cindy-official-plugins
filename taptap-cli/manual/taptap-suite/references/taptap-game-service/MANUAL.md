# TapTap CLI 插件:游戏生态服务(game-service)

game-service 按服务资源组织查询和修改;同一个资源的读写在同一个入口下,不按读写拆域。开始前先读 [shared execution](taptap-suite/references/shared-execution.md)(身份、JSON 输出外壳、错误处理)。命令行示例按 [taptap-suite](taptap-suite/MANUAL.md) 的映射表转成 `call_tool` 调用。

缺少 `developerId` / `appId` 时按“显式参数 → 当前项目绑定 → profile scope”解析;仍缺失时转 identity 手册,不要猜。

**CRITICAL — 真实 ID。** 榜单、成就、商品、模板、反馈、版本 ID 都使用接口返回的真实值;不能用列表第一条、示例值或手填 ID 代替本次创建结果。

**CRITICAL — 高影响写操作。** 删除、清分、发布、提交审核、修改支付面板等先读回或预览,用户确认后再执行;部分成功时只重试失败步骤。

## 资源

| 资源 | 查询 | 修改 |
| --- | --- | --- |
| leaderboard | `list` / `get` / `list-scores` / `list-whitelist` | `+create`、`+publish`、`update`、`delete`、白名单、`clear-score`、`set-score-blocked` |
| achievement | `list` / `get` / `get-platinum` / `list-test-users` / `check-publish` | `+create`、`+update`、`+sync`、`create`、`update`、`set-order`、`delete`、`+publish`、白金与测试用户命令 |
| iap | `get-config` / `get-delivery-config` / `get-payment-panel` / `get-short-title` / `list-products` / `+check-readiness` | `+sync-products`、商品草稿/提交/上下架、发货回调、`save-payment-panel`、`save-short-title` |
| share-template | `list` / `get` | `create`、`update`、`delete` |
| ad-config | `get` | `create-rewarded-space`；自定义广告位为海外专属，当前环境不可用 |
| cloud-save | `list-player-saves` | 只读 |
| debug-feedback | `list` | `claim`（需稳定 key） |
| 聚合工作流 | `+export-constants` / `+test-users status` | `+test-users sync` |

## 常用入口

创建并发布榜单用 `game-service leaderboard +create`,单独发布用 `+publish`;资源查询与成就、内购、分享、广告、云存档、反馈命令以 `schema game-service <resource> --names` 和 `list_tools(category:"game-service <resource>")` 的实际命令树为准。资源操作细节见 references。

## 执行规则

- 成就：`is_step=true` 必须 `steps>=2`；`is_step=false` 或不传时省略 `steps` 或传 `1`。`display_id` 与 `achievement_id` 不能互换。
- 内购：`encrypt_type` 用 `PLAIN`/`SECURE`，`payment_panel_mode` 用 `TAP_COIN`/`DIRECT_PURCHASE`；回调 URL 必须公网 HTTPS；诊断先跑 `iap +check-readiness`，不读密钥明文。
- 排行榜：沿用接口返回的 `leaderboard_id`（18 位小写字母数字串，与客户端 SDK 共用，过渡期兼容旧 uint64）；新建默认 `whitelist_only=true`（需 `publish` 或 `+publish` 才对普通玩家可见）；`title` 1–10 字符、`display_limit` 1–1000；仅 `numeric` 可传 `score_unit`（≤3 字符）；`calc_type` 建后不可改，客户端需要重试上报时建榜选 `best`；`clear-score` 必须二选一（`user_id` 或 `clear_entire_period=true`）；白名单单批最多 100 人。
- 云存档：`list-player-saves` 必须且只能按 `user_id` 或 32 位 hex `uuid` 过滤。
- 分享：`contents` ≤21 UTF-8 字节，`remark` 必填 ≤100 Unicode；更新/删除用 `template_code`；未 `approved` 的模板不能给客户端使用。
- 广告：只有 `active` 且 `selected_space_id` 非空才可生成代码；接入流程转 development 手册；自定义广告位为海外专属，当前国内环境只有 `get` 与 `create-rewarded-space`。
- 调试反馈 GET 永远只读；只有明确领取处理时才用 POST，并带独立稳定幂等键。领取重试是同一批，不因附件下载失败再次领取。反馈 `total` 是查询过滤集合的统计，不是未处理剩余数；不要据此无限领取。
- 聚合工作流：`+export-constants`（`lang` 为 `ts|js|cs|lua`，可选 `services`、`published_only`、`include_skus`、`out`）；`+test-users status|sync`（仅增量添加，移除走对应资源命令）。本地导出时，新建目录权限为 `0700`，新文件及 `force:true` 替换的文件权限为 `0600`；其他账号需要读取时，按构建流程将副本发布到授权的共享目录。`--dry-run --offline` 仅校验本地输入，不查线上差异。
- 写操作需要用户确认；`dry_run:true` 只预览，不落任何业务状态（diff 命令支持 `offline:true`）。

## References

| Reference | 什么时候读 | 读取方式 |
| --- | --- | --- |
| [achievement](taptap-suite/references/taptap-game-service/references/achievement.md) | 成就创建、图标上传、声明式同步、审核、测试用户与发布 | `ghost_manual({ghost_id:"taptap-cli", path:...})` |
| [iap](taptap-suite/references/taptap-game-service/references/iap.md) | 内购商品、声明式批量同步、面板、简称、发货回调与沙盒联调 | `ghost_manual({ghost_id:"taptap-cli", path:...})` |
| [leaderboard](taptap-suite/references/taptap-game-service/references/leaderboard.md) | 创建、发布、更新、白名单、分数、清分与 18 位 ID 规则 | `ghost_manual({ghost_id:"taptap-cli", path:...})` |
| [share-template](taptap-suite/references/taptap-game-service/references/share-template.md) | 模板长度、审核、更新与删除 | `ghost_manual({ghost_id:"taptap-cli", path:...})` |
| [ad-config](taptap-suite/references/taptap-game-service/references/ad-config.md) | 广告接入渠道、方向与广告位来源。本次送审开关由 app-edit 手册查询 | `ghost_manual({ghost_id:"taptap-cli", path:...})` |
| [cloud-save](taptap-suite/references/taptap-game-service/references/cloud-save.md) | 玩家云存档记录的过滤与读取 | `ghost_manual({ghost_id:"taptap-cli", path:...})` |
| [debug-feedback](taptap-suite/references/taptap-game-service/references/debug-feedback.md) | 浏览、领取与附件边界 | `ghost_manual({ghost_id:"taptap-cli", path:...})` |

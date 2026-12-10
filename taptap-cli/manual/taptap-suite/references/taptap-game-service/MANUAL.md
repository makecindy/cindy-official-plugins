# TapTap CLI 插件:游戏生态服务(game-service)

game-service 按服务资源组织查询和修改;同一个资源的读写在同一个入口下,不按读写拆域。开始前先读 [shared execution](taptap-suite/references/shared-execution.md)(身份、JSON 输出外壳、错误处理)。命令行示例按 [taptap-suite](taptap-suite/MANUAL.md) 的映射表转成 `call_tool` 调用。

缺少 `developerId` / `appId` 时按“显式参数 → 当前项目绑定 → profile scope”解析;仍缺失时转 identity 手册,不要猜。

**CRITICAL — 真实 ID。** 榜单、模板、评价、反馈、版本 ID 都使用接口返回的真实值;不能用列表第一条、示例值或手填 ID 代替本次创建结果。

**CRITICAL — 部分成功。** 创建成功但发布失败时保留“创建成功、发布失败”和真实 `leaderboard_id`,只重试发布;创建结果未知时先读回,不重建。

## 资源

| 资源 | 查询 | 修改 |
| --- | --- | --- |
| leaderboard | `game-service leaderboard list` | `+create`、`+publish`、`set-whitelist-only` |
| share-template | `share-template list` / `get` | `share-template create` |
| ad-config | `ad-config get` | 本期只读;开通按 `activation_url` 办理 |
| debug-feedback | `debug-feedback list` | `debug-feedback claim`(标记已处理,需稳定 key) |

## 常用入口

创建并发布榜单用 `game-service leaderboard +create`,单独发布用 `+publish`;资源查询与分享、广告、反馈命令以 `schema game-service <resource> --names` 的实际命令树为准。资源操作细节见 references。

## 执行规则

- 排行榜默认 `always/numeric/desc/best/100`;永久榜拒绝 `period_time`,非永久榜省略时使用 08:00:00。
- `+create --publish` 是创建后发布;发布失败只重试发布。创建结果未知时先 list 读回,不猜 ID。
- 分享模板 `contents` ≤ 21 个 UTF-8 字节,`remark` 必填且 ≤ 100 个 Unicode 字符;未 `approved` 的模板不能给客户端使用。
- 广告只有 `active` 且 `selected_space_id` 非空才可生成代码;接入流程和代码生成转 development 手册。
- 调试反馈 GET 永远只读;只有明确领取处理时才用 POST,并带独立稳定幂等键。领取重试是同一批,不因附件下载失败再次领取。
- 反馈 `total` 是查询过滤集合的统计,不是未处理剩余数;不要据此无限领取。
- 写操作需要用户确认;`dry_run:true` 只预览,不落任何业务状态。

## References

| Reference | 什么时候读 | 读取方式 |
| --- | --- | --- |
| [leaderboard](taptap-suite/references/taptap-game-service/references/leaderboard.md) | 创建、发布、可见性与恢复 | `ghost_manual({ghost_id:"taptap-cli", path:...})` |
| [share-template](taptap-suite/references/taptap-game-service/references/share-template.md) | 模板长度、审核状态与使用条件 | `ghost_manual({ghost_id:"taptap-cli", path:...})` |
| [ad-config](taptap-suite/references/taptap-game-service/references/ad-config.md) | 广告状态、方向与广告位来源 | `ghost_manual({ghost_id:"taptap-cli", path:...})` |
| [debug-feedback](taptap-suite/references/taptap-game-service/references/debug-feedback.md) | 浏览、领取与附件边界 | `ghost_manual({ghost_id:"taptap-cli", path:...})` |

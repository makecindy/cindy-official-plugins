# 广告配置资源

查询或修改本次送审的「小游戏广告」开关，转 [游戏资料的小游戏广告](taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md#小游戏广告)。广告位配置不能代表本次版本的选择。广告变现不可用时引导查看开通情况，不主动建议关闭广告。

## 广告接入渠道

仅咨询时不查账号、不创建广告位。未说明包体时，问清游玩方式就停，不列接入渠道，不凭 ZIP 后缀判断。已知包体时只介绍对应渠道。

- H5、TapTap 制造（UrhoX）在开发者中心「广告变现」开通，在「游戏资料」选包并确认本次版本的广告开关。仅问开通时不要求创建广告位或获取 ID。技术接入才查 `taptap-cli development docs ads`，菜单名称以上述入口为准。
- Tap 小游戏（`mini_app`）走 [Dirichlet 接入指南](https://ssp.dirichlet.cn/docs/mini-program-guide/)，不适用版本广告开关，不调用下方命令。

不从版本开关推断广告位或线上展示情况，不从广告可用推断已签约。

## 开发者中心广告位

可使用对应的 game-service 资源命令（以 `taptap-cli schema game-service ad-config --names` 为准）：

```bash
taptap-cli game-service ad-config get --dev-id <developerId> --app-id <appId>
taptap-cli game-service ad-config create-rewarded-space --dev-id <developerId> --app-id <appId> \
  --idempotency-key <rewarded-space-key> --dry-run
```

- `inactive`：展示 `activation_url`，停止生成代码。
- `banned`：停止后续操作。
- `active`：只有 `selected_space_id` 非空才能生成接入代码。
- `create-rewarded-space` 为当前国内环境创建激励视频广告位；先读 `get` 确认当前配置，再预览和确认写入。
- 方向不匹配时先修正方向并重新查询；查询不会静默修改方向。
- 广告位唯一来源是当前应用最近一次配置；禁止手填或跨应用复用。
- 自定义广告位的 `create-space` / `update-space` / `set-space-status` / `list-spaces` 是海外 `intl` SSP 能力，在当前国内 Catalog 中默认关闭（`enabled=false`）且不会注册到命令树；国内环境仅提供 `get` 与 `create-rewarded-space`，不要把海外 SSP 命令写进国内接入流程，也不要据目录猜测参数。
- 本资源与 `development template ad-manager` 仅面向国内小游戏（Instant / H5 / UrhoX）广告变现；纯原生 APK / Windows 应用需走 TapADN / 原生 SDK（当前 CLI 未覆盖原生 APK 广告配置），不要为其生成小游戏 `AdManager.js`。
- 接入流程、真实广告位代码生成转 `taptap-cli development integrate ads --check` 和 `taptap-cli development template ad-manager`。
- 官方文档入口：`taptap-cli development docs --sources ads`（激励视频、插屏、Banner）。

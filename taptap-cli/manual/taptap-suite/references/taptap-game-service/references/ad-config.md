# 广告配置资源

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
- 接入流程、真实广告位代码生成转 `taptap-cli development integrate ads --check` 和 `taptap-cli development template ad-manager`。
- 官方文档入口：`taptap-cli development docs --sources ads`（激励视频、插屏、Banner）。

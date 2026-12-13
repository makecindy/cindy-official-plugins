# 广告配置资源

可使用对应的 game-service 资源命令（以 `taptap-cli schema game-service <resource> --names` 为准）：

- `taptap-cli game-service ad-config get --dev-id <id> --app-id <id>`

- `inactive`：展示 `activation_url`，停止生成代码。
- `banned`：停止后续操作。
- `active`：只有 `selected_space_id` 非空才能生成接入代码。
- 方向不匹配时先修正方向并重新查询；查询不会静默修改方向。
- 广告位唯一来源是当前应用最近一次配置；禁止手填或跨应用复用。
- 接入流程、真实广告位代码生成转 `taptap-cli development integrate ads --check` 和 `taptap-cli development template ad-manager`。
- 官方文档入口：`taptap-cli development docs --sources ads`（激励视频、插屏、Banner）。

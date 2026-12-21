# 成就配置与发布（v4）

命令树以 `taptap-cli schema game-service achievement --names` 为准。成就 ID 是服务端十进制 uint64 字符串；`display_id` 是开发者自定义的 1-40 位字母、数字、`-` 或 `_`，两者不能互换。

## 读取

```bash
# quality-gate: dry-run-skip=live-read
taptap-cli game-service achievement list --dev-id <developerId> --app-id <appId> --page-size 100
# quality-gate: dry-run-skip=live-read
taptap-cli game-service achievement get --dev-id <developerId> --app-id <appId> --data '{"achievement_id":"<achievement-id>"}'
# quality-gate: dry-run-skip=live-read
taptap-cli game-service achievement get-platinum --dev-id <developerId> --app-id <appId>
# quality-gate: dry-run-skip=live-read
taptap-cli game-service achievement list-test-users --dev-id <developerId> --app-id <appId> --page-size 100
```

- `list` 返回 `achievement_id`、`display_id`、`audit_status`、`is_step`、`steps`、`unlocked_num`、`unlocked_rate` 等；按返回的 `total` 逐页读取，不要只读第一页就判断“没有成就”。
- `audit_status` 只有 `PUBLISHED`、`PUBLISHED_MODIFIED_AUDITING`、`PUBLISHED_MODIFIED_AUDITED`、`PUBLISHED_REJECTED` 表示线上有可见版本；`AUDITING`、`AUDITED`、`REJECTED`、`CANCEL` 不能直接交给客户端使用。
- 驳回时读取 `reject_reason`，不要根据文案猜测审核结果。
- 白金成就的 `display_id` 为空、`list_order` 固定为 0；用 `get-platinum` 读取，不要从普通列表里挑选。

## 创建与更新

```bash
taptap-cli game-service achievement create --dev-id <developerId> --app-id <appId> \
  --data '{"display_id":"first_win","title":"首胜","icon":{"url":"https://cdn.example.com/achievement.png","info":{"format":"png","width":256,"height":256,"size":1024,"image_ave":{"rgb":"0xace9ed"}}}}' \
  --idempotency-key <create-key> --dry-run
```

```bash
taptap-cli game-service achievement update --dev-id <developerId> --app-id <appId> \
  --data '{"achievement_id":"<achievement-id>","sub_title":"首次赢得对局","icon":{"url":"https://cdn.example.com/achievement.png","info":{"format":"png","width":256,"height":256,"size":1024,"image_ave":{"rgb":"0xace9ed"}}}}' \
  --idempotency-key <update-key> --dry-run
```

- `create` 必须提供 `display_id`、`title`、`icon`；`update` 必须提供 `achievement_id` 和完整的 `icon`。
- `icon` 的 `url` 与 `info` 必须同时完整；`info` 需要 `format`、`width`、`height`、`size`、`image_ave.rgb`。
- `is_step=true` 时 `steps` 必须为大于等于 2 的整数。`is_step=false` 或不传时省略 `steps`，或传 `steps=1`；传大于 1 的 `steps` 会被拒绝，不会静默忽略。
- `update` 传空字符串 `display_id` 可清空显示标识；不要用空 `display_id` 创建成就。
- 排序用 `set-order`，`list_order` 是整数：

```bash
taptap-cli game-service achievement set-order --dev-id <developerId> --app-id <appId> \
  --data '{"achievement_id":"<achievement-id>","list_order":1}' \
  --idempotency-key <order-key> --dry-run
```

- `delete` 与 `reset` 是高影响写操作：先 `get` 确认目标，再 `--dry-run` 预览，用户明确确认后才 `--yes`。

## 本地自动上传图标与声明式批量同步

```bash
# quality-gate: dry-run-skip=requires-input-file
taptap-cli game-service achievement +create --dev-id <developerId> --app-id <appId> \
  --display-id first_win --title "首胜" --icon-file ./icons/first_win.png \
  --idempotency-key <create-key> --dry-run
# quality-gate: dry-run-skip=requires-input-file
taptap-cli game-service achievement +update --dev-id <developerId> --app-id <appId> \
  --achievement-id <achievement-id> --title "首胜" --icon-file ./icons/first_win.png \
  --idempotency-key <update-key> --dry-run
# quality-gate: dry-run-skip=requires-input-file
taptap-cli game-service achievement +sync --dev-id <developerId> --app-id <appId> \
  --file ./achievements.json --idempotency-key <sync-key> --dry-run --offline
```

- `+create` / `+update` 支持 `--icon-file`（PNG/JPEG/WebP ≤ 10MB，离线校验文件头与扩展名一致，自动调用上传接口并拼装完整 `icon` 对象，缺失 `image_ave.rgb` 时明确报错，不伪造默认值）；`+update` 不传 `--icon-file` 时自动读取线上已有 `icon`。
- `+sync` 支持 JSON/CSV 声明式配置，按 `display_id` 幂等 diff（创建/更新/跳过，默认不删除远端多余项），可配 `--sync-icons` 强制重传图标、`--sync-order` 同步排序、`--fail-fast` 遇错即停；发布请单独走 `achievement +publish`；`--dry-run` 默认只读 diff（不上传不写入），加 `--offline` 做零网络本地校验。

## 白金成就

```bash
taptap-cli game-service achievement create-platinum --dev-id <developerId> --app-id <appId> \
  --data '{"title":"全成就","icon":{"url":"https://cdn.example.com/platinum.png","info":{"format":"png","width":256,"height":256,"size":1024,"image_ave":{"rgb":"0xace9ed"}}}}' \
  --idempotency-key <platinum-create-key> --dry-run
taptap-cli game-service achievement check-publish-platinum --dev-id <developerId> --app-id <appId> --data '{"achievement_id":"<achievement-id>"}'
taptap-cli game-service achievement publish-platinum --dev-id <developerId> --app-id <appId> \
  --data '{"achievement_id":"<achievement-id>"}' --idempotency-key <platinum-publish-key> --yes
taptap-cli game-service achievement cancel-publish-platinum --dev-id <developerId> --app-id <appId> \
  --data '{"achievement_id":"<achievement-id>"}' --idempotency-key <cancel-key> --dry-run
```

- 白金发布前先查 `check-publish-platinum`；`publishable=false` 时不要发布。
- `cancel-publish-platinum` 只取消已提交的白金发布，不等于删除成就。

## 测试用户与联调

```bash
taptap-cli game-service achievement add-test-user --dev-id <developerId> --app-id <appId> \
  --data '{"user_ids":["123456789"]}' --idempotency-key <test-user-key> --dry-run
taptap-cli game-service achievement delete-test-user --dev-id <developerId> --app-id <appId> \
  --data '{"test_user_id":"<test-user-id>"}' --idempotency-key <test-user-key> --dry-run
taptap-cli game-service achievement reset-test-user --dev-id <developerId> --app-id <appId> \
  --data '{"user_id":"123456789"}' --idempotency-key <reset-key> --dry-run
```

- `user_ids`、`user_id`、`test_user_id` 都是十进制 uint64 字符串，不带前导零；`test_user_id` 用 `list-test-users` 返回的记录 ID。
- 测试用户只影响沙盒进度，不改变线上成就的解锁数据。

## 发布工作流

```bash
taptap-cli game-service achievement +publish --dev-id <developerId> --app-id <appId> \
  --idempotency-key <publish-key> --dry-run
taptap-cli game-service achievement +publish --dev-id <developerId> --app-id <appId> \
  --idempotency-key <publish-key> --yes
taptap-cli game-service achievement +publish --dev-id <developerId> --app-id <appId> \
  --include-platinum --platinum-achievement-id <achievement-id> \
  --idempotency-key <publish-key> --yes
```

- `+publish` 是两阶段流程：先读 `check-publish`，`publishable=false` 时拒绝发送任何写请求；再发布已审核的普通成就。
- `--include-platinum` 会在普通成就发布后重新检查白金条件，并用 `<publish-key>:platinum` 作为白金发布的独立幂等键；也可用 `--platinum-achievement-id` 直接指定白金 ID。
- 普通成就已发布但白金失败时，结果标记 `partial_success`，只重试白金，不能再次发布普通成就。
- 结果里的 `readback` 用于确认线上发布数量；`accepted` 表示服务端已受理但可能仍在处理，先等待再读回。
- 同一发布意图复用同一 `--idempotency-key`；新的发布意图才换 key。

客户端接入与官方文档：`taptap-cli development docs achievement`（直接拉取官方主页面并缓存 24h）；全部官方入口清单用 `taptap-cli development docs --sources achievement`。

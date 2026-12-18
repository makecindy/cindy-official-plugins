# 云存档玩家记录

## 读取玩家存档

```bash
# quality-gate: dry-run-skip=live-read
taptap-cli game-service cloud-save list-player-saves --dev-id <developerId> --app-id <appId> \
  --data '{"user_id":"123456789"}'
# quality-gate: dry-run-skip=live-read
taptap-cli game-service cloud-save list-player-saves --dev-id <developerId> --app-id <appId> \
  --data '{"uuid":"0123456789abcdef0123456789abcdef"}'
```

- 必须且只能按一个玩家过滤：`user_id`（正十进制 uint64 字符串，无前导零）或 `uuid`（32 位十六进制，不含连字符）。
- 两个都传或都不传都会被拒绝；不支持无过滤的全量扫描，避免一次读取所有玩家存档。
- `uuid` 来自客户端云存档记录，不要用玩家昵称、设备 ID 或自行拼接的值代替。
- 结果用于排查玩家存档记录；存档内容格式、压缩与加密（包括 XOR 类混淆）由运行时 SDK 负责，CLI 只按 `user_id` / `uuid` 过滤记录，不提供 XOR 开关或归档内容解密参数。

客户端接入与官方文档入口：`taptap-cli development docs cloud-save` 与 `taptap-cli development docs --sources cloud-save`。

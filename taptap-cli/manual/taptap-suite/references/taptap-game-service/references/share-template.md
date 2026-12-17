# 分享模板资源

可使用对应的 game-service 资源命令（以 `taptap-cli schema game-service share-template --names` 为准）：

```bash
taptap-cli game-service share-template create --dev-id <developerId> --app-id <appId> \
  --data '{"contents":"来玩游戏","remark":"邀请好友"}' --idempotency-key <create-key> --dry-run
taptap-cli game-service share-template list --dev-id <developerId> --app-id <appId> --page-size 20
taptap-cli game-service share-template get --dev-id <developerId> --app-id <appId> \
  --data '{"template_code":"<template-code>"}'
taptap-cli game-service share-template update --dev-id <developerId> --app-id <appId> \
  --data '{"template_code":"<template-code>","contents":"来玩新版本","remark":"版本邀请"}' \
  --idempotency-key <update-key> --dry-run
taptap-cli game-service share-template delete --dev-id <developerId> --app-id <appId> \
  --data '{"template_code":"<template-code>"}' --idempotency-key <delete-key> --dry-run
```

- `contents` 最多 21 个 UTF-8 字节；中文约 7 个字。纯空白拒绝。
- `remark` 最多 100 个 Unicode 字符，必填。
- 审核状态：`pending` / `approved` / `rejected` / `error`；只有 `approved` 可用于客户端。
- 更新必须同时传 `template_code`、`contents`、`remark`，会整体替换模板正文；修改后需要重新审核。
- 删除是高影响写操作：先 `get` 读回并确认模板码，再预览和确认；删除后客户端不能再使用该模板。
- 拒绝时读取 `audit_reason`，不要改写模板码或复用其他游戏的模板。

客户端接入与官方文档入口：`taptap-cli development docs --sources share`。

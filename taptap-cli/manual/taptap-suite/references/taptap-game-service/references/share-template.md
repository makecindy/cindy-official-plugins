# 分享模板资源

可使用对应的 game-service 资源命令（以 `taptap-cli schema game-service <resource> --names` 为准）：

- `taptap-cli game-service share-template create --data '{"contents":"来玩游戏","remark":"邀请好友"}' --idempotency-key "<key>" --yes`
- `taptap-cli game-service share-template list --page-size 20`
- `taptap-cli game-service share-template get --data '{"template_code":"<code>"}'`

- `contents` 最多 21 个 UTF-8 字节；中文约 7 个字。纯空白拒绝。
- `remark` 最多 100 个 Unicode 字符，必填。
- 审核状态：`pending` / `approved` / `rejected` / `error`；只有 `approved` 可用于客户端。
- 拒绝时读取 `audit_reason`，不要改写模板码或复用其他游戏的模板。

客户端接入与官方文档入口：`taptap-cli development docs --sources share`。

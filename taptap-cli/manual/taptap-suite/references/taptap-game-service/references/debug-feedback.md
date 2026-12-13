# 调试反馈资源

可使用对应的 game-service 资源命令（以 `taptap-cli schema game-service <resource> --names` 为准）：

- `taptap-cli game-service debug-feedback list --data '{"limit":3,"status":"unprocessed"}'`
- `taptap-cli game-service debug-feedback claim --data '{"limit":3}' --idempotency-key "<key>" --yes`

- GET `list` 永远只读，`marked_processed` 必须为 false。
- POST `claim` 领取并标记，`marked_processed` 必须为 true；重试同键返回同一批。
- `total` 是查询过滤集合的统计，不是未处理剩余数。
- `--moment` 只支持读路径；先本地解析链接为真实 moment ID。
- 附件下载和本地报告由 `development troubleshoot debug-feedback` 完成；下载失败只补下载，不再次领取。

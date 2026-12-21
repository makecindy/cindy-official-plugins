# 小游戏内购（IAP）

适用范围：Instant / H5 / UrhoX 小游戏的商品、支付面板、简称、发货回调与沙盒联调。原生 APK 的 TapPayment 不在本流程内。

## 就绪检查

```bash
# quality-gate: dry-run-skip=live-read
taptap-cli game-service iap +check-readiness --dev-id <developerId> --app-id <appId>
# quality-gate: dry-run-skip=live-read
taptap-cli game-service iap +check-readiness --dev-id <developerId> --app-id <appId> \
  --runtime h5 --platform android,pc
# quality-gate: dry-run-skip=live-read
taptap-cli game-service iap +check-readiness --dev-id <developerId> --app-id <appId> \
  --runtime urhox --platform pc
```

- 只读命令，不修改配置，也不会调用或输出 `get-sandbox-key` / `get-prod-key` 的密钥明文。
- `--runtime`：`instant` / `h5` / `urhox`；`--platform`：逗号分隔的 `android` / `ios` / `pc`。
- 结果按块给出 `payment`、`delivery`、`products`、`sandbox_test_users` 和逐条 `checks`；非鉴权/网络错误只把对应块标为 `unavailable`，401 或网络错误才会整体失败。
- `--platform` 含 `ios` 时检查简称审核状态与支付面板；按官方能力矩阵，当前仅中国大陆 Unity（`instant`）移动端开放虚拟支付，`h5`、`urhox` 及 `instant` PC 端均返回 `unsupported` 与 `ready=false`。

## 开通状态与配置

```bash
# quality-gate: dry-run-skip=live-read
taptap-cli game-service iap get-config --dev-id <developerId> --app-id <appId>
# quality-gate: dry-run-skip=live-read
taptap-cli game-service iap get-delivery-config --dev-id <developerId> --app-id <appId>
# quality-gate: dry-run-skip=live-read
taptap-cli game-service iap get-payment-panel --dev-id <developerId> --app-id <appId>
# quality-gate: dry-run-skip=live-read
taptap-cli game-service iap get-short-title --dev-id <developerId> --app-id <appId>
```

- `get-config.status`：`enabled` 已开通；`mini_app_not_opened` 未开通小游戏；`shop_not_created` 未创建商户；`settlement_missing` 未创建财务主体；`not_opened` 未开通内购。
- `get-config` 只返回脱敏 key；不要为了诊断调用密钥明文接口，也不要把任何 key、token 或 AES Key 写进日志、总结或提交。
- `shop` / 商户与财务主体状态决定修复路径：未创建商户先开通商户，缺少财务主体先创建结算主体，最后才是开通内购。
- 测试用户来自 `get-config.test_users`；沙盒回调地址来自 `test_url` 或 `delivery_config.sandbox_url`。

## 简称与支付面板

```bash
taptap-cli game-service iap save-short-title --dev-id <developerId> --app-id <appId> \
  --data '{"short_title":"<short-title>"}' --idempotency-key <short-title-key> --dry-run
taptap-cli game-service iap save-payment-panel --dev-id <developerId> --app-id <appId> \
  --data '{"payment_panel_mode":"DIRECT_PURCHASE"}' --idempotency-key <panel-key> --dry-run
```

- 简称最长 12 个字符；`get-short-title` 返回当前生效 `short_title`、审核中 `requested_short_title`、状态和剩余修改次数。审核中和驳回状态不能当作已生效，以服务端返回为准。
- `payment_panel_mode` 只能是 `TAP_COIN`（点券）或 `DIRECT_PURCHASE`（直购，iOS ACA）；`UNCONFIGURED` 只出现在读取结果中。
- 直购依赖简称和厂商信息：`apple_unavailable_reason` 为 `short_title_missing` 或 `developer_info_missing` 时先补齐对应前置；同时看 `can_edit` 与 `next_editable_at` 的冷却期。
- 支付面板修改是高影响写操作：先预览，用户确认后再 `--yes`。

## 发货回调与测试

```bash
taptap-cli game-service iap save-delivery-config --dev-id <developerId> --app-id <appId> \
  --data '{"url":"https://deliver.example.com/iap","token":"<callback-token>","encoding_aes_key":"<43-character-aes-key>","encrypt_type":"SECURE"}' \
  --idempotency-key <delivery-key> --dry-run
taptap-cli game-service iap save-test-delivery-url --dev-id <developerId> --app-id <appId> \
  --data '{"url":"https://sandbox.example.com/iap"}' --idempotency-key <sandbox-key> --dry-run
taptap-cli game-service iap test-delivery --dev-id <developerId> --app-id <appId> \
  --data '{"url":"https://deliver.example.com/iap","token":"<callback-token>","encoding_aes_key":"<43-character-aes-key>","encrypt_type":"SECURE"}' \
  --idempotency-key <delivery-test-key> --dry-run
```

- `url` 必须是公网 HTTPS 地址；CLI 会拒绝 localhost、环回地址、私网/链路本地地址和非法 URL。
- `encrypt_type` 为 `PLAIN`（明文）或 `SECURE`（安全模式）；当前命令只暴露这两个字符串枚举，不存在 `RSA` / `HMAC_SHA256` 等可选值，不要凭空传入。`token` 为 3-32 位字母、数字、`_` 或 `-`；`encoding_aes_key` 固定 43 位字母数字。
- 先配置生产回调，再配置沙盒回调；沙盒回调依赖生产配置已存在。
- `test-delivery` 使用请求中提供的配置拨测回调，返回逐条消息结果；它只证明本次回调可达，不代表真实订单发货成功。发货结果仍以服务端回调/查单为准。
- 修改回调配置是写操作；`test-delivery` 只发送测试请求，不落业务订单。

## 商品管理

```bash
# quality-gate: dry-run-skip=live-read
taptap-cli game-service iap list-products --dev-id <developerId> --app-id <appId> --page-size 100
# quality-gate: dry-run-skip=live-read
taptap-cli game-service iap get-product --dev-id <developerId> --app-id <appId> --data '{"product_id":"<product-id>"}'
# quality-gate: dry-run-skip=live-read
taptap-cli game-service iap get-product-draft --dev-id <developerId> --app-id <appId> --data '{"product_id":"<product-id>"}'
taptap-cli game-service iap create-product --dev-id <developerId> --app-id <appId> \
  --data '{"title":"金币包","category":1}' --idempotency-key <product-create-key> --dry-run
taptap-cli game-service iap save-product-draft --dev-id <developerId> --app-id <appId> \
  --data '{"product_id":"<product-id>","title":"金币包","category":1,"platform":[1,2,3],"sku_list":[{"sku_code":"coins_60","price":{"price":"6","original_price":"6"},"unlimited_inventory":true}]}' \
  --idempotency-key <draft-key> --dry-run
taptap-cli game-service iap submit-product --dev-id <developerId> --app-id <appId> \
  --data '{"product":{"product_id":"<product-id>","title":"金币包","category":1,"platform":[1,2,3],"sku_list":[{"sku_code":"coins_60","price":{"price":"6","original_price":"6"},"unlimited_inventory":true}]},"create_sandbox_product":true}' \
  --idempotency-key <submit-key> --dry-run
taptap-cli game-service iap update-product-status --dev-id <developerId> --app-id <appId> \
  --data '{"product_id":"<product-id>","status":1}' --idempotency-key <status-key> --dry-run
```

- 商品 ID 使用接口返回的十进制字符串；不要用标题或 SKU 编码代替 `product_id`。
- `list-products` 按返回的 `total` 逐页读取，不要只读第一页就判断“没有商品”。
- `platform` 为 `1` Android、`2` iOS、`3` PC；不传时保留原选择，传空数组会被拒绝。PC 购买要求商品包含 `3`。
- 商品名称最多 16 个显示字符，非 ASCII/CJK 字符按 2 个计算；草稿和提审中的 `product_id` 必须使用 `create-product` 或 `list-products` 返回的正十进制 uint64 字符串，不能自行构造字母或超范围 ID。
- SKU 价格字段为字符串（元），`sku_id` 仅更新已有 SKU 时传；库存用 `unlimited_inventory` 或 `stock` 表达。
- `submit-product` 是高影响写操作：先保存草稿并读回，再预览，用户确认后提交；`create_sandbox_product=true` 同时创建沙盒商品，便于沙盒联调。
- 审核与上架状态分开：`audit_status` 0 新建、1 审核中、2 已发布、3 未过审、4 已过审待发布；`status` 0 待提审、1 上架中、2 已下架、3 平台下架。未发布或未上架的商品不能用于正式收银台。
- `cancel-submit-product` 撤回提审，`delete-product` 是高影响删除；都要先读回商品并预览确认。
- 订单查询/退款不在当前 CLI 暴露范围内；不要在文档或代码中假设存在订单查询命令，以服务端订单与发货回调为准。

## 声明式批量同步商品

```bash
# quality-gate: dry-run-skip=requires-input-file
taptap-cli game-service iap +sync-products --dev-id <developerId> --app-id <appId> \
  --file ./products.json --idempotency-key <sync-key> --dry-run --offline
```

- `+sync-products` 支持 JSON/CSV 批量声明商品与 SKU（支持 `image_file` 本地图片上传）：先全量拉取 `list-products` 与 `get-product-draft` 做整单合并（保留已有 `sku_id` 及未声明远端 SKU，仅显式 `--prune-skus` 才裁剪）。
- 默认只建商品/保存草稿（跳过 `audit_status=1` 审核中商品）；显式传 `--submit`（可选 `--create-sandbox`）才在保存后读回并提审（高影响写操作，需确认并传 `--yes`）。`--dry-run` 默认只读 diff，加 `--offline` 做零网络本地校验。

## 白名单测试用户

```bash
taptap-cli game-service iap add-test-user --dev-id <developerId> --app-id <appId> \
  --data '{"user_id":"123456789"}' --idempotency-key <test-user-key> --dry-run
taptap-cli game-service iap delete-test-user --dev-id <developerId> --app-id <appId> \
  --data '{"user_id":"123456789"}' --idempotency-key <test-user-key> --dry-run
```

`user_id` 是正十进制 uint64 字符串，不能有前导零或符号；沙盒联调前先用 `+check-readiness` 确认测试用户和沙盒回调同时就绪。

官方文档：`taptap-cli development docs iap`（直接拉取官方主页面并缓存 24h）；全部官方入口清单用 `taptap-cli development docs --sources iap`。

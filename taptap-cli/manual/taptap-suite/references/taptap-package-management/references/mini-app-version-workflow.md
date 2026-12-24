# Instant（Tap 小游戏）目录上传与开发版本创建

这条链路只有两步：先把本地构建打成产物（artifact），再用产物创建开发版本（package）。产物本身不是版本，不能自测，也不能绑定包体槽位。

```bash
# 1. 上传已构建目录，拿到 artifactId 和 taskId
taptap-cli upload-mini-app-package <build-dir> --dev-id <id> --app-id <id> --dry-run
taptap-cli upload-mini-app-package <build-dir> --dev-id <id> --app-id <id> --yes

# 2. 预览创建开发版本（完全离线，不发网络请求）
taptap-cli package-management +create-mini-app-version \
  --dev-id <id> --app-id <id> \
  --artifact-id <artifactId> --task-id <taskId> \
  --version-name <x.y.z> --idempotency-key "<key>" --dry-run

# 3. 用户确认后用同一输入执行，并生成自测二维码 PNG
taptap-cli package-management +create-mini-app-version \
  --dev-id <id> --app-id <id> \
  --artifact-id <artifactId> --task-id <taskId> \
  --version-name <x.y.z> --idempotency-key "<key>" \
  --qr-output artifacts/mini-app-<x.y.z>.png --yes
```

## 目录打包规则

- 目录必须有根级 `game.json` 与非空 `game.js`；`game.json` 与 `game.js` 保持在 ZIP 根目录（不额外套一层目录）。
- 排除 `.env*`、`.secret*`、`.taptap*`、`.git`、`.gitignore`、`.DS_Store`、`node_modules`、`.tmp`、`.cache` 和符号链接；遇到符号链接直接报错。
- ZIP 时间戳和条目顺序固定，同一目录重复预览或重试得到相同 `sha256`。
- `--dry-run` 的 `directory_package` 报告文件数、字节数和哈希，`archive_preflight` 报告条目数、`entrypoint` 是否为 `game.json` 及 `warnings`（例如 `nested_game_json`、`missing_game_js`）；预检失败时不会创建远端产物。
- ZIP 输入保留单层包装目录兼容（但会在 `archive_preflight.warnings` 告警），多层嵌套直接拒绝，同时检查同级非空 `game.js`。

## 创建开发版本

`+create-mini-app-version` 只提交一次 `submitMiniAppPackage`，然后从 `list-mini-app-packages` 读回真实 `package_id`。它**不会**调用 `select-package` 绑定槽位。

- `--artifact-id` 和 `--task-id` 都来自 `upload-mini-app-package` 的结果；只给产物 ID 无法创建版本。
- `--version-name` 是用户可见版本号，形如 `1.2.3`（三段数字，每段不超过 999，无前导零）。
- 当前 `submitMiniAppPackage` 没有版本描述字段，CLI 不提供 `--version-description`；不要臆造该参数。
- `--dry-run`、`--yes` 都要求 `--idempotency-key`；预览和提交必须用同一个 key，重试也只复用这个 key。
- 分包固定关闭（`enable_split=false`）。需要分包请去开发者后台；CLI 不支持分包上传。
- `--qr-output` 只在读回成功后渲染 512×512 自测二维码 PNG；路径必须是当前工作目录内的相对路径，已存在且内容不同的文件会被拒绝，`--force-qr` 才覆盖。

## 结果状态与下一步

| `status` | 含义 | 下一步 |
| --- | --- | --- |
| `preview` | 请求体已在离线校验通过，`input` 就是将要提交的完整载荷 | 用户确认后加 `--yes` 执行，参数和 key 不变 |
| `applied` | 提交成功且 `list-mini-app-packages` 已读回该 `package_id`（`stage=dev`） | 用返回的 `qrCode` 图片给用户扫码自测 |
| `submitted_readback_pending` | 提交已受理，但包体库暂时还没返回新版本 | 先复查包体库，**不要重复提交同一产物** |

- 提交成功但读回失败时命令仍然成功返回，只把 `status` 换成 `submitted_readback_pending`，`readbackError` 给出归类原因，`submittedPackageId` 是提交响应里的包体 ID（未经读回确认，不能当已验证结果使用）。
- 读回待确认时不会生成二维码；先复查包体库拿到 `package_id`，再用 `test-qr-code` 单独取码。

```bash
taptap-cli package-management list-mini-app-packages --dev-id <id> --app-id <id> \
  --data '{"page":1,"page_size":20}'
taptap-cli test-qr-code --dev-id <id> --app-id <id> \
  --data '{"package_id":<packageId>}' --output artifacts/self-test.png --json
```

- 二维码必须把 PNG 作为图片附件展示给用户；只给路径或只给 URL 都不算交付。
- 设为资料页主包体不属于本流程，转到 `taptap-app-edit`：先 `taptap-cli app list-packages` 读当前槽位与 `expected`，再 `taptap-cli app select-package` 预览并确认绑定。

## 真机扫码白屏排查清单

开发版上传 `parseStatus=success` 或 `test-qr-code` 成功出码，并不代表包体在真机容器可正常渲染。扫码出现白屏或无法进入时按以下顺序排查：

1. **包体根级入口与结构**：运行 `taptap-cli development build check <build-dir>`，确认无 `game_json_invalid`、`game_js_missing` 等错误；上传 ZIP 时检查 `--dry-run` 输出的 `archive_preflight.warnings`，确认 `game.json` 与非空 `game.js` 直接位于 ZIP 根级（无多余外层目录）。
2. **开发版本与 `stage=dev` 核对**：确认已用 `package-management +create-mini-app-version` 把产物转成开发版本，且 `test-qr-code` 传入的是 `list-mini-app-packages` 中 `stage=dev` 的 `package_id`（仅上传产物 `artifact_only` 不能自测）。
3. **测试权限与客户端/运行时版本**：确认扫码的 TapTap 账号具备该小游戏的开发者或测试白名单权限；记录复现设备的系统版本、TapTap 客户端版本与小游戏运行时版本，便于对照兼容基线。
4. **开启真机调试与拉取反馈日志**：
   - 运行 `taptap-cli development troubleshoot mini-app-package` 获取完整白屏排查清单与下一步命令。
   - 运行 `taptap-cli development docs /dev/dev-support/debugging/` 查阅官方真机调试指引（vConsole / 调试面板 / 运行日志），定位首个未捕获报错。
   - 若已在客户端提交调试反馈，运行 `taptap-cli development troubleshoot debug-feedback --dev-id <id> --app-id <id>` 拉取真机截图与日志文件。

## 失败处理

| 报错 | 处理 |
| --- | --- |
| `param=--task-id` 缺失 | 从上传结果复制 `taskId`，不要猜测或复用别人的任务 |
| `param=--version-name` | 改成三段式版本号，例如 `1.2.3` |
| `subtype=confirmation_required` | 先 `--dry-run` 展示载荷，用户确认后再 `--yes` |
| `param=--idempotency-key` | 为这次版本意图选一个稳定 ASCII key；预览、提交、重试都用它 |
| `param=--qr-output` | 改成当前目录内的相对路径；版本已创建时只需重跑二维码步骤 |
| `status=submitted_readback_pending` | 复查包体库；确认没有再提交，绝不重复创建同名版本 |

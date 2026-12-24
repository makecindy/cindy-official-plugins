# H5 目录上传与方向

```bash
taptap-cli upload-h5-package dist --dev-id <id> --app-id <id> \
  --screen-orientation 0 --yes
taptap-cli package-management update-h5-package-orientation \
  --dev-id <id> --app-id <id> \
  --data '{"version_id":"<version_id>","screen_orientation":1,"expected_screen_orientation":0}' \
  --idempotency-key "<key>" --yes
```

- 目录必须有根级 `index.html`；CLI 生成确定性 ZIP（ZIP 根下一层游戏目录 / `index.html`）。
- 排除 `.secret`、`.taptap*`、`.git`、`.gitignore`、`.DS_Store`、`.env`、`node_modules`、`.tmp`、`.cache` 和符号链接。
- 目录上传必须显式传 `--screen-orientation`（0=横屏，1=竖屏）；未知方向在打包/上传前报错，不默认横屏。
- ZIP 输入保持原行为；预检仍要求根下只有一个游戏目录且包含 `index.html`。
- 方向更新只改当前可编辑 H5 开发版本，必须带 `expected_screen_orientation`；已发布/审核中版本用原始 `h5_package_id` 创建新开发版本，不重传字节。

## H5 发版生效与验证

区分**开发版二维码自测**与**正式上线版本验收**，两者走不同的包加载与缓存路径：

- **开发版自测（二维码入口）**：通过 `package-management list-h5-packages` 找到目标开发版本的 `package_id`，调用 `get-test-qr-code`（或 `test-qr-code` 渲染 PNG）扫码直达对应开发包，不依赖线上正式包入口。
- **正式上线版本与老进程缓存**：H5 Web 容器不提供 `tap.getUpdateManager` / `tap.miniApp.getUpdateManager` / `tt.getUpdateManager`，页面层无法触发整包替换，版本更新由宿主容器管控。当前已知同一 TapTap 客户端进程内仅刷新页面或重复进入仍可能停留在旧包，不会换整包；不要在 H5 中依赖 `getUpdateManager` 做强更兜底（跨端代码请仅对 Instant 运行时生效）。
- **发版后自查与验收步骤**：
  1. 先用 `package-management list-h5-packages` 核对目标新版本已经处于线上发布状态（确认已过审并生效为线上版本）。
  2. 建议在包内保留可观察的版本标识（例如构建版本号日志、包内 `version.json` 或界面角落版本号），便于区分当前加载的是新包还是旧包。
  3. 在测试设备上**完全关闭并清理 TapTap 客户端后台进程后重新启动**，再从线上入口进入游戏，核验包内版本标识已切换为新版本；不要仅在同一 TapTap 进程内反复刷新页面来判断新包是否生效。
  4. 如需排查跨端更新能力支持情况或检查 H5 代码是否误用了 `getUpdateManager`，可运行 `taptap-cli development capabilities update --runtime h5` 与 `taptap-cli development check --runtime h5`。

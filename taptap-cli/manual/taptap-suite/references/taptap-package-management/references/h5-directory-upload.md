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

# B 站（`bilibili` · Toy）适配与发布规范

## 核心适配要求

- **启动与控制**：打开即进入可玩态（或清晰的点击开始），同时支持触控与桌面键鼠，不依赖 TapTap `__h: 1` 消息。
- **容器与安全区避让**：通过 `window.toy?.getContainerState?.()` 读取初始状态，通过 `window.toy?.onContainerChange?.(cb)` 监听模式切换与旋转，依据 `safeArea`（`top/right/bottom/left`）和 `viewport` 调整 HUD 边距，确保普通模式上下栏、沉浸模式顶部悬浮工具栏与底部手势区、边看边玩半屏均不遮挡按钮与计分；无 `window.toy` 时回退到 CSS `env(safe-area-inset-*)` 或 `0`。
- **云存档与退出保存**：优先使用 `window.toy?.getCloudStorage / setCloudStorage`（捕获未授权/离线异常并降级到 `localStorage`）；注册 `window.toy?.onPageClose?.(cb)` 在离开前及时存档。
- **打包与资源限制**：入口 `index.html` 解压后 `≤ 1 MiB`（内嵌大脚本/图片拆成独立文件），总包 `≤ 50 MB`，资源全用相对路径，避免未经 B 站授权的外部请求域名。
- **素材规格**：4:3 横屏封面（推荐 1200×900 JPG/PNG，≤ 16 MiB）和 1:1 图标（推荐 500×500 JPG/PNG，≤ 512 KiB），通过 `set_platform_material({ platform: "bilibili", kind, path })` 绑定。

## 运行时验收

- 调用 `verify_runtime({ platform: "bilibili", layout: "immersive" })`（必要时加测 `normal` / `video`），确认无白屏、无 JS/404/CSP 报错且安全区零控件遮挡。

## 官方 CLI、发布与数据

- **工具安装、登录与白名单（优先走对话卡片）**：调用 `publish_game({ platform: "bilibili" })` 时，若未装 `toy`、未登录或账号未在 Toy CLI 白名单内（`TOY_AUTH_DENIED`），插件会自动在对话发送交互卡片（支持插件内确认一键安装、直跳官方 OAuth 授权页、前往 https://www.bilibili.com/toy/intro 申请权限或直接离线导出 Toy ZIP），无需优先让用户手敲 `curl` 或 `toy login`。
- **素材检查**：`get_publish_status({ platform: "bilibili" })` 返回 `materials: { cover, icon }`；绑定后 `preview` / `submit` 会自动附带 `--poster` 与 `--icon`。
- **发布与云端状态回查**：先 `publish_game({ platform: "bilibili", step: "preview" })` 生成预览链接，待用户确认后再 `publish_game({ platform: "bilibili", step: "submit" })` 送审；随时可调 `publish_game({ platform: "bilibili", step: "status" })` 拉取真实云端作品列表（`mylist`）、审核回执与驳回原因（`review-info`）、最新通知（`notify --peek`，只读不清空未读）和已绑定稿件视频（`video list`），并在对话发送云端状态卡片；也可调用 `export_platform_package({ platform: "bilibili" })` 离线导出 Toy ZIP。更新旧作品传 `workId`；可见性支持 `visibility: "link-only" | "public"`。
- **运营数据**：`get_game_data({ platform: "bilibili", days })` 读取每日 PV、UV、次日留存与互动量（数据截至昨天，次日留存晚 2 天结算）。

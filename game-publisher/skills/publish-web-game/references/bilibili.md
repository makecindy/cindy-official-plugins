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

- **工具安装**：官方 CLI 为 `toy`（征得同意并核对脚本后再安装）：
  - macOS / Linux：`curl -fsSL https://boss.hdslb.com/toy-cli/toy/install.sh | bash`
  - Windows：`irm https://boss.hdslb.com/toy-cli/toy/install.ps1 | iex`
- **登录与权限**：运行 `toy login` 完成登录；若提示无权限，引导用户前往 https://www.bilibili.com/toy/intro 申请开通。
- **发布步骤**：先 `publish_game({ platform: "bilibili", step: "preview" })` 生成预览链接，待用户确认后再 `publish_game({ platform: "bilibili", step: "submit" })` 送审。更新旧作品时传入 `workId`；可见性支持 `visibility: "link-only" | "public"`。
- **运营数据**：`get_game_data({ platform: "bilibili", days })` 读取每日 PV、UV、次日留存与互动量（数据截至昨天，次日留存晚 2 天结算）。

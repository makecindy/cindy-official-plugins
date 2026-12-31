# 抖音小站（`douyin` · DouBridge）适配与发布规范

## 核心适配要求

- **启动与双场景（Feed / Detail）**：竖屏 9:16（推荐 390×761 / 720×1560）设计，打开即玩，不等待 TapTap `__h: 1` 消息。区分 **Feed 推荐流**（轻量可交互首屏，调用 `dy.deferFeedReady()` 上报就绪）与 **详情页**（完整游玩态，通过 `dy.onLifecycleChange()` 监听 `scene: 'feed' | 'detail'` 及前后台 `show` / `hide`），无 `window.dy` 时安全降级。如在 Feed 自绘进入详情按钮，在根目录配置 `openplay.json`（`"customDetailEntryButton": true`、`orientation`、`feedOrientation`、`detailEntry`）或调用 `dy.setBtnVisibility(false)`。
- **Canvas UI 与音频兼容**：真机互动运行时以 Canvas 渲染为主，DOM 按钮/下拉框/弹窗可能不可点击或异常，HUD 与结算弹窗尽量用 Canvas 自绘；音效预烘焙为 44.1 kHz MP3，避免依赖 Web Audio 实时振荡器/滤波器合成。
- **安全区与右侧避让**：调用 `dy.watchSafeArea()` 读取安全区与避让区，避开 Feed 顶部栏、底部文案区与右侧赞藏评转区；详情页右侧预留 `≥ 44pt` 空白防止与「左滑进主页」手势冲突。
- **离线、输入、资源格式与体积限制**：严格离线无外链，零文本输入框（避免弹出系统键盘）；包内禁止使用 `.webp`（平台打包会剔除）、`.ogg`（iOS 无法解码）和 `.woff2`（平台禁用，改用 `.ttf`）；标题须 1–30 字；最终 ZIP 严格 `< 50 MB`、解压 `≤ 256 MiB`、文件数 `≤ 10,000`。
- **9:16 竖屏封面**：推荐 1080×1920 JPG/PNG（≤ 10 MB），调用 `set_platform_material({ platform: "douyin", kind: "cover", path })` 绑定，上传时自动附带 `--cover`。
- **云存档**：优先使用 `dy.loadArchive()` / `dy.saveArchive()`（单份上限 500 KB，先读档再保存），失败或未登录时降级到 `localStorage`。

## 运行时验收

- 分别运行 `verify_runtime({ platform: "douyin", layout: "feed" })` 与 `layout: "detail"`，确认 `dy.deferFeedReady()` 上报正常、无白屏/报错/404 且零安全区遮挡。

## 官方 CLI、白名单与发布流程

- **安装（先征得同意）**：官方 CLI 为 `douyin-interact-bridge-cli`（所有正式版命令**禁止传 `--lane`**）：
  - macOS / Linux：`curl -fsSL https://creator.douyin.com/doubridge/interact_bridge_cli/install.sh | bash`
  - Windows：`irm https://creator.douyin.com/doubridge/interact_bridge_cli/install.ps1 | iex`
- **登录与资格核验**：登录用 `douyin-interact-bridge-cli login --json`，核验用 `auth status --require-access --json`。若返回 `40380`（未开通资格），引导填写 https://wj.toutiao.com/q/v2/7714997696545046591/tq44Q4V1/414b/#/ 申请资格，期间仍可用插件导出合规 ZIP 到 https://creator.douyin.com/doubridge 手动上传。
- **两步发布**：
  1. 先调用 `publish_game({ platform: "douyin", step: "upload" })`（或省略 `step` 自动走下一步）上传调试包，引导用户在抖音 App 扫码真机验收。若缺 CLI、未登录或返回 `not-whitelisted`，工具会自动导出合规 ZIP 并返回门户链接与申请问卷链接。
  2. 验收无误后再调用 `publish_game({ platform: "douyin", step: "publish" })` 打开投稿页。**务必提前提醒用户：每个互动内容仅可投稿一次，投稿后不可覆盖更新。**
- **仅导出包**：可随时调用 `export_platform_package({ platform: "douyin" })`。

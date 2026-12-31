# 本地双引擎预览与调试（`development preview`）

补齐“改完代码 → 上传包体”之间的本地验证闭环，支持两种模式（`--mode auto|web|miniapp`），零授权启动：

- **`web` 模式（H5 / Unity WebGL 等含 `index.html` 的目录或合规 H5 ZIP）**：本地/局域网 HTTP 静态服务、SSE 文件热重载、21 款按比例与屏幕形态聚类的参考屏幕（含 Android 常见比例/阔屏直板/阔折叠 + 可调居中/左上挖孔、iOS 灵动岛/iPhone Duo 内外屏/刘海/非全面屏聚类、边界与平板/桌面，含自适应缩放与 TapTap iOS/Android 真机规范 81×32 右上角可拖拽小游戏悬浮球）、`window.__taptapPreviewReport` DOM 安全区与横向溢出启发式检查、控制台日志与异常抓取、Canvas2D/WebGL 单帧与连拍截屏，以及可选 `--headless` 本机 Chrome CDP 全自动闭环。
- **`miniapp` 模式（TapTap Instant 小游戏，含 Unity/Cocos/Laya 导出的 `game.json` 目录或 ZIP）**：复用平铺根 ZIP 打包、局域网 IPv4 HTTP 分发（`Cache-Control: no-store`）、生成 `taptap://taptap.com/miniapp` 调试链接与二维码、监听源码变化自动重打包并保持同端口与链接稳定。
- **UrhoX 工程**：纯 Go CLI 不内嵌 UrhoX Lua 渲染引擎，识别为 `urhox` 时返回 `validation/failed_precondition`，请改用 TapTap Maker 本地 Runtime 或云端预览。

**边界声明（必须转告用户）**：本地浏览器预览与 DOM 安全区启发式检查**不替代真机实测**（输出中固定携带 `device_check: "not_a_device"`）；桌面浏览器中 `env(safe-area-inset-*)` 恒为 0，且纯 `<canvas>` 内的 HUD 无法通过 DOM 选择器检测，需配合 `--with-safe-area-overlay` 视觉复核，并在上传前走 `package-management` / `test-qr-code` 完成真机验证。

## TapTap H5 全屏安全区统一适配规范

编写或修复 TapTap H5 页面与游戏布局时，统一遵循以下口径（避免顶部黑条或双倍留白）：

1. **画布全屏出血（零黑条）**：
   - 背景与 `<canvas>` 铺满全屏（推荐写法 `width: 100vw; height: 100vh; height: 100dvh;`，在 Chromium 108 之前或 iOS 15.4 之前的 WebView 中由 `100vh` 兜底），不要自加顶部黑条或缩小视口。
   - 在 `<meta name="viewport">` 中显式声明 `viewport-fit=cover`（TapTap 容器也会为未声明页面自动补齐）。
2. **UI 避让三选一（严禁叠加）**：
   - **默认推荐（零 SDK 依赖）**：顶/底/侧 HUD 与可点控件分别使用标准 CSS `env(safe-area-inset-top)`、`env(safe-area-inset-bottom)`、`env(safe-area-inset-left)`、`env(safe-area-inset-right)`。TapTap 真机容器（iOS + Android 10 / API 29+）已将「系统刘海/挖孔安全区 + 右上角胶囊底部」合并注入 `env(safe-area-inset-top)`。
   - **精细避让胶囊 / 兼容 Android 9（API 28）及以下**：使用 `tap.getMenuButtonBoundingClientRect()` 按全屏坐标系排布右上角控件；**不要与 `env(safe-area-inset-top)` 相加**（二选一或取 `Math.max`，相加会在真机产生双倍顶部留白）。
   - **TapTap Play `__h` 协议**：继续监听宿主下发的 `__h` `safe` 事件并只偏移 HUD（背景保持全屏出血），同包通用。
3. **本地预览口径提示**：
   - `development preview devices` 与 DOM 检查使用的是**设备物理安全区参考值**并另行叠加 81×32 px 右上角悬浮球以便目测；桌面浏览器中 `env(safe-area-inset-top)` 恒为 `0`，因此已按规范改为 `env(safe-area-inset-top)` 的页面在桌面本地复检时仍可能触发 `top_cutout` 提示，**切勿**为了消除桌面告警而写成 `calc(env(safe-area-inset-top) + 胶囊高度)` 或与 `tap.getMenuButtonBoundingClientRect()` 相加。如需在本地预览核对物理遮挡，可临时使用 `max(env(safe-area-inset-top, 0px), var(--taptap-safe-area-inset-top, 0px))`（真机无该预览变量会回退为 `0px`），最终以真机实测为准。

## 常用命令

```bash
# 查看内置参考视口与安全区预设（离线只读）
taptap-cli development preview devices

# quality-gate: dry-run-skip=live-read
taptap-cli development preview start ./dist --mode web --headless
# quality-gate: dry-run-skip=live-read
taptap-cli development preview inspect --device iphone-15-pro --orientation portrait
# quality-gate: dry-run-skip=live-read
taptap-cli development preview logs --level error,exception --filter "TypeError|ReferenceError" --lines 50
# quality-gate: dry-run-skip=live-read
taptap-cli development preview screenshot --burst --count 3 --interval 500ms --check-spec screenshot
# quality-gate: dry-run-skip=live-read
taptap-cli development preview start ./miniapp-dist --mode miniapp --qr-out .taptap/preview/qr.png
# quality-gate: dry-run-skip=live-read
taptap-cli development preview status
# quality-gate: dry-run-skip=live-read
taptap-cli development preview stop
```

## 模式路由与关键规则

1. **双入口歧义拒绝静默猜测**：若目录同时存在 `index.html` 与 `game.json`，`--mode auto` 返回 `validation/failed_precondition` 并在 hint 中列出可选模式（`available: web, miniapp`），需显式传 `--mode web` 或 `--mode miniapp`。
2. **默认方向与视口**：`--orientation auto` 优先读 `game.json` 的 `deviceOrientation`（支持 `portrait`/`landscape`/`landscapeLeft`/`landscapeRight`）；无 `game.json` 时默认 `portrait` 并在 JSON 中显式标注 `orientation_source: "default"`。
3. **截图格式与素材规则衔接**：
   - 使用 `--image-format png|jpg` 指定图片格式（不要使用 `--format`，它控制 CLI `json|pretty` 输出）。
   - 默认落盘至 `.taptap/preview/screenshots/`（已在 `.gitignore` 且被打包与 watcher 自动排除）。
   - `--with-safe-area-overlay` 会在输出图上叠加参考安全区红框并标记 `not_for_upload: true`，**严禁**与 `--check-spec` 同时使用，也不得上传至商店。
   - `--check-spec screenshot` 要求连拍至少 3 帧（`--burst --count 3`），调用 `asset-library` 真实 `screenshot` 规则校验；校验不通过时返回 `ok: false` 退出码 `2`。
4. **`miniapp` 模式边界**：
   - 必须具备 TapTap 开发者中心真实创建的 `tapm` 前缀 `miniapp_id`（来自 `game.json` 的 `appId` 或 `--miniapp-id`，无需先发布），且手机当前登录的 TapTap 账号需具备该小游戏的开发或测试白名单权限，否则扫码会提示「无测试权限」；同时需提供非回环局域网 IPv4（多网卡环境可用 `--lan-ip` 指定）。
   - 游戏运行在手机 TapTap 原生容器中，不经过本机浏览器；对 `miniapp` 会话执行 `logs`/`inspect`/`screenshot` 会返回 `validation/failed_precondition`。
   - 仅在显式传 `--sync-game-json --yes` 时才把缺失的 `appId`/`productName` 补写到目标 `game.json`（不覆盖已有字段，可先 `--dry-run` 查看 diff）。
5. **安全隔离**：控制面仅监听 `127.0.0.1` 且校验 Host 与会话独立密钥；`web` 业务面校验允许的 Host、屏蔽点文件（`.well-known` 除外，返回 `404`）并在请求时拦截越界符号链接（返回 `403`）；`miniapp` 打包前在启动/`--dry-run` 阶段即拒绝目录内符号链接并自动过滤敏感文件；`--host 0.0.0.0` 开启局域网访问时输出 `lan_exposed: true` 提示。

### 录制 H5 实机视频

先用 `development preview start` 启动可信本地游戏，将返回的游戏地址 `app_url`（以 `/app/` 结尾）传给录制命令。`url` 是带控制栏的预览首页，不能用于录制。需要 Chrome 或 Chromium 和带 libx264 的 ffmpeg。优先用标准入口，不要自行把物理像素当成浏览器窗口尺寸。

```sh
taptap-cli development preview record http://127.0.0.1:8080/app/ --duration 20s --out gameplay.mp4
```

需要点击或按键时追加 `--actions play.json`。操作文件按毫秒升序给出实际玩法操作，例如 `[{"ms":300,"tap":[270,480]},{"ms":900,"key":"1"}]`。点击坐标使用 CSS 像素。自动演示可省略操作文件。默认 540×960、DPR 2，输出 1080×1920、30 fps 的无声 MP4，横屏可指定 `--width 960 --height 540`。支持 `--dry-run`，不会覆盖已有文件。仅录浏览器预览，不代表物理设备测试。

逐帧检查录制尺寸，按秒检查页面与主画布，并对编码后的文件每秒抽两帧估算留边。上传实机视频时也会自动复检。请预览首段和后续关卡，确认展示真实玩法、界面完整、没有调试层。遇到缩小或降级先修正渲染再录，不能裁掉 UI 或放大小画面。录制不会上传、改草稿或提交审核。

# 小红书（`xiaohongshu` · 小工具）适配与发布规范

## 核心适配要求

- **启动与控制**：打开即进入可玩态，不等待 TapTap `__h: 1` 宿主消息。
- **窗口与胶囊避让**：调用 `window.xhs?.miniTool?.getWindowInfo?.()`（并在 `resize` 时刷新），读取 `safeArea`、`menuButtons`（右上角胶囊/独立按钮的 `bottom/left`）及 `gestureArea`（左滑返回热区）。顶部 HUD 避让到 `Math.max(safeArea.top, ...menuButtons.bottom)` 之下，左右避让左滑返回热区，兼容笔记半屏高度变化；无 `window.xhs` 时安全降级。
- **离线、CSP 与脚本强约束（必须全过）**：
  - 根目录只能保留一个 `index.html`，不能有子目录 `index.html`。
  - **禁止 `<script type="module">` 与 `importmap`**：若原版使用 ES Module，必须在小红书平台版本中合成为经典 `<script src="./bundle.js"></script>` 并保持资源相对路径正确。
  - **禁止行内事件**（如 `onclick="..."`），全部改为 `addEventListener`；禁止 `<base>` 标签；避免 `eval` / `new Function`。内联经典 `<script>` 插件打包时会自动外置。
  - **严格离线**：禁止访问外部 HTTP/HTTPS/WS 网址，所有库和资源打包进目录内并用相对路径引用。
  - **包体预算**：最终 ZIP 硬上限 `10 MiB`（建议 `≤ 2 MiB`），解压 `≤ 30 MiB`，文件数 `≤ 2000`。
- **存储与权限降级**：优先做好存储降级，拒绝授权时仍允许游玩核心内容；涉及相机、麦克风、头像昵称等敏感能力时，提醒用户在 https://creator.xiaohongshu.com/ 后台核对勾选权限。
- **素材绑定**：通过 `set_platform_material({ platform: "xiaohongshu", kind: "cover" | "icon", path })` 绑定 JPG/PNG 封面与图标。

## 对话内发布卡片流程（默认主路径）

- **直接开卡，不先开工作台**：调用 `publish_game({ platform: "xiaohongshu" })` 在当前对话展示发布卡片；工作台仅在用户主动要求时才打开。
- **卡片内一站式核对**：项目托管确认、小红书 App 扫码登录、账号/资料/素材核对、可选手机试玩与提审全部由对话卡片完成。
- **状态与回调边界**：
  - 返回 `awaiting_user` 时仅提示用户在卡片内操作，**绝不能声称已上传或已提审**。
  - 扫码成功后插件会自动回到原对话汇报核对结果和下一步，**不要让用户再说「扫完了」**，也不要重复开卡或重复提交。
  - 仅查询审核进度时调 `publish_game({ platform: "xiaohongshu", step: "status" })`（不发起扫码）。
  - 明确只上传包时用 `step: "upload"`（仅有文件编号仍未提审）；只要本地 ZIP 时用 `export_platform_package({ platform: "xiaohongshu" })`；仅对 30 分钟内明确被拒的新作原样重试时才用 `step: "retry"` + 原 `title` + `retryChoices`（不得更改定价或权限）。
  - 任何中断先核对作品状态避免重复提交；上线状态以小红书回读为准。
  - 禁止索取或转发登录二维码与授权码，绝不代用户同意条款、切换定价或开启赞赏。

## 官方 CLI 排障说明

- 官方工具为 `redminitool`（`@skillbuilder/minitool-cli`，需 Node 22.20+ 与 Git）。未装 CLI 时可在发布卡片内点击「一键安装官方工具」确认安装，或直接点「导出合规 ZIP」到 https://creator.xiaohongshu.com/ 手动导入。
- Windows 下若命中官方 CLI 的 `fchmod` 权限兼容报错，发布卡片会直接展示「导出合规 ZIP」主按钮，引导用户一键导包后到创作服务平台上传（切勿修改本机目录权限）。

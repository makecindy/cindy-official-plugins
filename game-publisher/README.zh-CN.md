# 游戏发行台（Game Publishing Studio）

在 Cindy 的对话或右侧工作台中，直接完成 HTML5 网页小游戏的试玩、多平台自动适配、打包预检与上传发布，支持 **B 站 Toy**、**TapTap Play**、**小红书小工具** 和 **抖音小站**，同时保持原始游戏文件不被覆盖。

## 主要能力

- **四端隔离适配与自动合并**：通过 `start_platform_edit` / `save_platform_edit` 为 B 站、TapTap Play、小红书、抖音小站分别维护独立平台版本；原版更新时自动合并，冲突时停下提示。
- **贴近真实 App 的多端试玩**：支持 B 站（普通 / 沉浸 / 边看边玩）、TapTap Play（真实 App 外壳与演示接手遥测）、小红书（胶囊 / 独立按钮 / 创作预览 / 半屏）、抖音小站（Feed 推荐流 / 详情页双场景与 `dy.*` SDK 模拟）的窗口与安全区模拟、四端并排对比以及局域网手机试玩。
- **对话内端到端发布**：无需切回工作台，可在当前对话直接调用 `check_game`、`build_platform_package`、`export_platform_package` 与 `publish_game`（逐次原生授权确认），完整记录回执、预览链接与作品/任务编号。
- **官方 CLI 衔接**：
  - **TapTap Play**：内置 `taptap-play` CLI 并通过 `binary-dependencies.json` 在打包期按 SHA-256 收集 `playwright-core`，支持官方检查、多屏实测报告、发布、版本历史与玩家数据。
  - **B 站 Toy**：衔接官方 `toy` CLI 完成预览链接生成、提交审核、白名单权限识别（`TOY_AUTH_DENIED`）与每日数据查询，同时支持本地 ZIP 导出。
  - **小红书小工具**：自动外置内联脚本、校验离线/CSP/经典脚本与包体预算，支持合规 ZIP 导出及官方 `redminitool` CLI 直传（按游戏目录传 `cwd` 识别 Agent 托管状态，并在命中 Windows `fchmod` 已知兼容问题时清晰降级导出 ZIP）。
  - **抖音小站**：校验离线零外链、文本输入、安全区适配与包体上限（ZIP < 50 MB / 解压 ≤ 256 MiB / 文件 ≤ 10,000），支持 9:16 竖屏封面素材、合规 ZIP 导出及官方 `douyin-interact-bridge-cli` 直传与打开投稿页（自动保留 `.douyin-interact-bridge-cli/state.json`，准确识别 `40380` 未开通白名单并降级导出）。
- **运营数据**：只读查看 TapTap Play 漏斗/留存/性能/玩家评论及 B 站每日 PV/UV/次日留存与互动量。

## 开发与测试

在仓库根目录执行插件单测：

```sh
node --test .tests/game-publisher.test.mjs
```

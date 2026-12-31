# TapTap Play（`taptap`）适配与发布规范

## 官方工具与登录（开箱即用）

- **无需手动下载**：本插件已内置官方 `taptap-play.mjs` 与 `vendor/playwright-core`（仅需本机 Node 18+，无需让用户手工下载单文件或另装 `playwright-core`）。若用户目录 `.cindy-game-publisher/tools/taptap-play.mjs` 存在更新版，插件会自动优先使用。
- **登录与创作者条款（优先走对话卡片）**：调用 `publish_game({ platform: "taptap" })` 时，若未登录或检测到 `termsRequired: true`（创作者条款未确认），插件会自动在对话发送交互卡片（直接提供官方 OAuth 链接、核对码、刷新按钮，或引导前往 https://play.taptap.com/works 顶部由用户亲自确认条款），无需优先手敲命令行。
- **离线查阅官方指南**：需要核对官方协议细节时，直接调用 `check_game({ platform: "taptap", guideTopic: "topics" | "port" | "takeover" | "design" })` 离线读取随包官方指南，无需强拉外网文档。

## 核心适配要求

- **开场演示与一键接管**：打开先进入自动演示（AI/attract 模式），玩家一碰即无缝接管；单独在浏览器打开时也能正常游玩。
- **宿主协议**：上报 `{ __g: 1, type: 'ready' }` 与至少每秒一次的 `{ __g: 1, type: 'state', ... }`；响应宿主 `{ __h: 1, type: 'run' | 'safe' | ... }` 消息，并按 `safe` 避让平台悬浮按钮。
- **严格离线与存档**：禁止外链，不使用浏览器本地存储（`localStorage` / `IndexedDB`），改用官方宿主存档协议。
- **`game.json` 与 `devModel`**：根目录须有合法 `game.json`（含标题、简介、玩法说明、标签等）；`devModel` 字段须先询问用户再填写。明确实际使用的主力模型，完全手写才填 `human-only`，不可使用 `undisclosed`。
- **封面自动裁切转换**：直接调用 `set_platform_material({ platform: "taptap", kind: "cover", path })`，支持任意本地 PNG / JPG / WebP，插件会自动居中裁切并压缩为 `600×800 WebP (≤ 300 KiB)` 写入平台版本（即使尚未创建 `game.json` 或处于 `start_platform_edit` 期间也直接可用）。
- **深度协议查阅（按需）**：常规适配直接按 `start_platform_edit` 返回的 `guide` 与上述要点即可，**无需每次改造前强拉外网文档**；仅在遇到罕见协议字段或存档 API 疑问时，再查阅 https://play.taptap.com/create/reference.md 或 https://play.taptap.com/create/port.md 。

## 实测、发布与版本同步

- **运行时冒烟与官方实测**：对话内直接调用 `verify_runtime({ platform: "taptap" })` 验证启动、无报错及 `__g: 1` `ready` 上报；需要完整官方质量实测时可打开工作台「检查」页启动（需本机 Chrome/Edge）。
- **发布与推荐评审**：发布前先明确提醒用户 **TapTap Play 没有草稿，发布即公开**。用户确认后调用 `publish_game({ platform: "taptap", step: "publish" })`；若用户明确希望同时提交推荐评审，传入 `submitForReview: true`（对应 `--submit-review`）。
- 调用 `manage_play({action:"status"})` 核对账号、作品、版本和当前轮次。后续调用带上返回的 `gameKey`。线上版 `live`、社区版 `community`、送审版 `reviewSnapshot` 可分别指向不同版本。
- 发现 `behind` 或 `stale_base` 时先保存本地适配，再用 `action:"sync"` 同步。遇到冲突，比较 `conflict.dir` 和 `conflict.incoming`，逐文件合并到前者，核对后用 `resolve_sync` 保存。禁止强制覆盖和直接更新基线。
- 推荐申请用 `apply`，传入当前社区版完整 `snapshot`。替换现有申请还要传旧版 `replace`，先说明会替换哪个版本。仅在用户确认后执行。等待检查时不要重复上传。
- 用 `shots` 和当前 `round` 查看截图。回复和复核分别使用 `reply`、`recheck`，传 `round`、`thread`、送审版 `snapshot` 和作者确认的 `message`。仅对允许的条目操作，复核理由至少 10 字。需要修改时用平台副本完成适配、验证和保存，由用户确认后再发新版并复查送审状态。
- 持续跟进用 `follow`，取消用 `unfollow`。仅在变化时通知当前任务，不自动提交。状态暂时不明时先刷新，禁止重发。确认官方后台的实际结果后才可用 `resolve` 和布尔值 `succeeded` 标记回复、复核、回退或送审的结果。
- 线上回退先在「线上版本」核对历史，用 `rollback` 和完整目标 `snapshot` 预检，确认推荐是否暂停。玩家存档和本地文件不会回退。
- **运营数据**：`get_game_data({ platform: "taptap", days })` 读取漏斗、时长、回访、加载、帧率、来源、语言、报错与玩家评论。

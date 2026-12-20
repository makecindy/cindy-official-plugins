# TapTap Play 创作工作台

这是官方 `taptap-play` CLI 在 Cindy 里的图形界面。输入 `/play`，或从聊天输入框下方的目录菜单打开「Play Studio」。插件自带 CLI，不用另装或使用 Git。

## 在工作台里做游戏

- **从项目或愿望开始**。打开已有目录，或从愿望板选一条原帖创建项目。项目概览显示账号、改动、愿望编号、上线和评审状态。
- **边改边玩**。侧栏可并排对比评审尺寸，改完自动刷新。点预览卡上的「试玩」，Cindy 会把游戏传到手机，不要求在同一网络。
- **看报告和封面**。用本机 Chrome 或 Edge 运行自检，查看证据、截图和前后变化。可用聊天附件、截图或项目图片预览和更换封面。
- **发布和分享**。在卡片里登录、确认待关联的愿望、查看发布进度、复制社区版链接。版本页能对比改动、试玩和确认回退。
- **跟进作品**。作品卡显示推荐评审进度，能逐条查看意见，开关自动跟进和本地修改。可按作品名或编号查询有权查看的评论和游玩数据。

[创作与发布指南](https://play.taptap.com/create/)由 CLI 维护。打开工作台「指南」页签可离线搜索。Cindy 通过 `manage_game` 的 `guide` 读取同一份随包指南，和新项目的 `AGENTS.md` 同源。工作台展示 CLI 的检查结果和下一步。

## 语言

卡片、提示和 Studio 跟着 Cindy 的界面语言：简体中文显示中文，其他语言显示英文。评审意见、游戏名等内容按原文显示。Studio 文案用中文写在 `node/studio-html.cjs`，英文对照表在 `node/studio-i18n.cjs`；英文版 Studio 里还留着中文时测试会失败。

## 和平台保持一致

- `node/policy.cjs`（预览规则）、`node/cover.cjs`（封面处理）、`node/taptap-play.mjs`（单文件 taptap-play CLI）、`node/play-host.mjs`（和 `taptap-play dev` 共用的本地平台能力模拟）、`node/game-i18n.js` 和 `node/categories.json` 都从 taptap-play CLI 源码生成，不要手改。要更新时，准备一份 CLI 源码，在本仓库根目录运行：

```sh
node taptap-play/scripts/sync-cli.mjs --repo <CLI源码目录>
node taptap-play/scripts/sync-cli.mjs --repo <CLI源码目录> --check
```

加 `--check` 只对比这六个文件，不写入或下载。创作和发布规则只在 CLI 源码里改。

- 自检和换封面要用的 `playwright-core` 不提交进仓库：`binary-dependencies.json` 锁定了 npm 上的确切版本包，CI 打包时把列出的文件收进 `vendor/playwright-core/`。本地开发运行 `node taptap-play/scripts/sync-cli.mjs --vendor-only` 准备同样的文件。
- 预览用到的平台常量（安全响应头、首屏压缩口径、运行限制、安全区、评审尺寸、存档上限）由 CLI 的 `preview-policy.mjs` 统一导出。测试指向 CLI 源码时会逐项对比平台源码（浏览器检查还需要本机有 Chrome）：

```sh
node --test .tests/taptap-play.test.mjs
TAPTAP_PLAY_REPO=<taptap-play CLI 源码目录> TAPTAP_PLAY_STUDIO_BROWSER=1 node --test .tests/taptap-play.test.mjs
```

## 仓库管理员值守

向 Cindy 提问「审核双机现在排队吗？」。只读服务启用后，Cindy 通过已连接的 GitHub 插件核对你是否是 `xindong/xd-games` 管理员。GitHub Actions 启动可能需要等一会，结果只回到原对话。其他操作如需确认，请核对编号，只确认本人发起的请求。结果未知时不要重复操作。

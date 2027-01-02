# TapTap Play 创作工作台

这是官方 `taptap-play` CLI 在 Cindy 里的图形界面。输入 `/play`，或从聊天输入框下方的目录菜单打开「Play Studio」。插件自带 CLI，不用另装或使用 Git。

## 在工作台里做游戏

- **从项目或愿望开始**。打开已有目录，或从愿望板选一条原帖创建项目。项目概览显示账号、改动、愿望编号、上线和评审状态。
- **看到的就是玩家看到的**。预览用的是 App 的真实界面：打开先看演示，点一下接手，左上角 ✕ 退出，还能接着玩。手机、iPhone Duo、iPad 和桌面的按钮、刘海、安全区都和 App 一致。
- **边改边玩**。侧栏可并排对比评审尺寸，改完自动刷新。同一任务里每款游戏只在第一次自动打开侧栏，之后从预览卡打开。在新版 Cindy 里，切到别的标签后预览会自动暂停，切回来接着玩。点预览卡上的「试玩」，Cindy 会把游戏传到手机，不要求在同一网络。在另一台电脑上远程使用时，点预览卡打开的是同一个 Studio，照样改完自动刷新；两台电脑都需要支持此功能的 Cindy，旧版仍打开简化页面。
- **复测指定进度**。游戏用 `window.xdPreview?.panel({ 重试: () => restartLevel() })` 注册动作后，开玩时可以点「调试」。桌面「存档」能备份游戏上报的进度、清空后再恢复。备份按项目和运行模式区分，保存在当前浏览器的预览地址下，不同步到手机或玩家账号。
- **看报告和封面**。用本机 Chrome 或 Edge 运行自检，查看证据、截图和前后变化。可用聊天附件、截图或项目图片预览和更换封面。
- **发布和分享**。在卡片里登录、确认待关联的愿望、查看发布进度、复制社区版链接。登录授权时可选择允许在此工具内确认新版创作者协议。开启后，协议更新时可直接在卡片上阅读并点「同意并发布」。未开启时，用发布账号在[我的社区作品](https://play.taptap.com/works)顶部确认，再回卡片点「继续发布」。版本页能对比改动、试玩和确认回退。
- **跟进作品**。作品卡左侧显示卡上那一版的封面，本地改过也不会换成草稿，右侧写明在发布、申请推荐还是更新评审，以及走到哪一步。能逐条查看意见，开关自动跟进和本地修改。评审等你答复建议时，AI 会写好草稿，等你确认再发送。可按作品名或编号查询有权查看的评论和游玩数据，也能把网页版和客户端、手机和电脑分开看。

只发布社区版时，原申请仍评审旧版。要继续复测，可以直接告诉 Cindy「发布这次修订版，并用它替换原申请的送审版本」。如果修订版已经公开，只需指定用它继续复测，无需重复上传。自动修改的内容在你同意发布前只保留在本地。

[创作与发布指南](https://play.taptap.com/create/)由 CLI 维护。打开工作台「指南」页签可离线搜索。Cindy 通过 `manage_game` 的 `guide` 读取同一份随包指南，和新项目的 `AGENTS.md` 同源。工作台展示 CLI 的检查结果和下一步。

## 从原帖到玩家回复

请 Cindy 从愿望原帖开始创作，或在尚未登记的项目里保存原帖编号。保存来源不会授权公开操作。对于已经上线的作品，可直接让 Cindy 核对原帖、关联的游戏和自己的评论。补绑无需重新发布。以前在原帖分享过这款游戏时，可以复用本人旧评，避免重复发帖。

如果原来只有链接，告诉 Cindy 一项亲自试过的具体玩法。工作台会按玩家的语言起草首版说明，附上正式链接，并邀请玩家到游戏评论区反馈。已有文字回复时可以只补邀请。请在卡片上核对账号、作品、原帖和全文，确认后才会发送。需要改稿就取消再预览。结果不明时先查原帖，不要重发。

[四语操作说明](manual/studio/MANUAL.md)介绍了 `manage_game` 的 `wishes_check`、`wishes_link` 和 `wishes_comment`。这些操作使用随包 CLI，不需要额外服务。旧版不支持时请更新工作台。从仓库根目录运行 `node --test --test-name-pattern="Wish Studio" .tests/taptap-play.test.mjs` 可重放模拟流程。

## 回复玩家

问 Cindy「我的游戏有哪些评论还没回？」，它会列出名下全部作品或某一款的待回复评论，并按玩家的语言起草回复。也可以让它写一条更新公告发在游戏页，同时通知收藏了游戏的玩家，一天最多一次。卡片上会显示玩家原话、要发的全文和账号，你点了才会公开。第一次使用时，在卡片上允许它查看和回复你自己作品的评论。

## 语言

愿望卡、评论卡、授权卡和创作者协议卡支持简体中文、英文、日文和韩文。工作台预览及其他卡片使用简体中文或英文。评审意见、游戏名等内容按原文显示。Studio 文案用中文写在 `node/studio-html.cjs`，英文对照表在 `node/studio-i18n.cjs`；英文版 Studio 里还留着中文时测试会失败。

## 和平台保持一致

- `node/app-shell.cjs` 从 `https://play.taptap.com/create/app-preview-v1.json` 下载 App 界面，在 Studio 状态文件旁存一份，之后在后台检查更新。App 界面变了，预览会跟着变，不用等插件发版。只下载这个公开文件，不会发送游戏内容。还没下载过又连不上时，工作台改用 `node/mock-sdk.cjs` 里的简化界面并注明。用 `TAPTAP_PLAY_APP_SHELL_URL` 可以试本地构建。
- `node/worker.cjs` 在发布时存下作品卡要用的封面。本地文件和卡上那一版对不上时，从 `https://games.tap.dev/<作品>/<快照>/` 读取那一版公开的 `game.json` 和封面，不用登录。只有封面取不到时，用那一版的底色和表情。
- `node/policy.cjs`（预览规则）、`node/cover.cjs`（封面处理）、`node/taptap-play.mjs`（单文件 taptap-play CLI）、`node/play-host.mjs`（和 `taptap-play dev` 共用的本地平台能力模拟）、`node/game-i18n.js` 和 `node/categories.json` 都从 taptap-play CLI 源码生成，不要手改。要更新时，准备一份 CLI 源码，在本仓库根目录运行：

```sh
node taptap-play/scripts/sync-cli.mjs --repo <CLI源码目录>
node taptap-play/scripts/sync-cli.mjs --repo <CLI源码目录> --check
```

加 `--check` 只对比这六个文件，不写入或下载。创作和发布规则只在 CLI 源码里改。

- macOS 上，自检使用插件保持打开的 Chrome。CLI 要的参数只在 Chrome 启动时生效，所以 `node/quality-browser.cjs` 里的 `chromeArgs` 必须和 CLI 要求的完全一致。同步后如果两边不一致，测试会失败。这时更新参数列表，不要放宽比较。
- 自检和换封面要用的 `playwright-core` 不提交进仓库：`binary-dependencies.json` 锁定了 npm 上的确切版本包，CI 打包时把列出的文件收进 `vendor/playwright-core/`。本地开发运行 `node taptap-play/scripts/sync-cli.mjs --vendor-only` 准备同样的文件。
- 预览用到的平台常量（安全响应头、首屏压缩口径、运行限制、安全区、评审尺寸、存档上限）由 CLI 的 `preview-policy.mjs` 统一导出。测试指向 CLI 源码时会逐项对比平台源码（浏览器检查还需要本机有 Chrome）：

```sh
node --test .tests/taptap-play.test.mjs
TAPTAP_PLAY_REPO=<taptap-play CLI 源码目录> TAPTAP_PLAY_STUDIO_BROWSER=1 node --test .tests/taptap-play.test.mjs
```

## 仓库管理员值守

向 Cindy 提问「审核双机现在排队吗？」。只读服务启用后，Cindy 通过已连接的 GitHub 插件核对你是否是 `xindong/xd-games` 管理员。GitHub Actions 启动可能需要等一会，结果只回到原对话。其他操作如需确认，请核对编号，只确认本人发起的请求。结果未知时不要重复操作。

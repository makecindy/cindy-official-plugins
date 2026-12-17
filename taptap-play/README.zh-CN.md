# TapTap Play 创作工作台

在 Cindy 里预览、自检、发布 TapTap Play HTML5 游戏，不用 Git。插件就是 `taptap-play` CLI 的界面：发布、版本、测试链接、自检和推荐评审都调用插件自带的那一份 CLI，规则以 CLI 为准。

## 能做什么

- **按评审尺寸预览**：右侧栏 Studio 可单设备试玩，也可把评审用的 5 个尺寸（320×568、390×844、430×932、626×890、890×626）并排对比。默认用和 games.tap.dev 一样的隔离沙盒、平台安全区和存档交接方式，支持中英文切换和热重载。在 Cindy 手机版点卡片上的「在手机上试玩」，Cindy 会把游戏传到手机打开，不需要同一网络。
- **本地自检（`verify_game`，对应 `taptap-play quality`）**：用本机 Chrome / Edge 在几个尺寸下实际玩一遍，列出实测到的问题，每条带证据、改法和复测方法，附截图，并和上一次比较哪些已修好、哪些新出现。没有分数，**不拦发布，也不拦申请推荐**。插件自带 playwright-core，作者不用另装。Studio 的「自检」标签页也能一键运行。
- **上架外观**：Studio 的「外观」标签页按 App 发现页和加载页的画法预览封面、底色（`poster`）和标识（`mark`），封面还是模板、超过 300 KB、不是 3:4 或太小都会提示。AI 可以画一张封面草稿（`set_cover`），插件裁成 600×800、压到 300 KB 以内的 WebP；作者在卡片或「外观」页点「用这张做封面」才会替换。「外观」页的「让 AI 画一张草稿」会在游戏所在的任务里叫醒 AI。
- **Play Studio 入口**：点聊天输入框下方的目录名，在菜单里选「Play Studio」，直接给这个文件夹里的游戏打开 Studio，不经过 AI。
- **发布**：增量上传、等红线检查，授权、创作者协议和发布结果都在聊天卡片里确认。发布结果带这一版的测试链接，拿到链接的人就能玩，不用等推荐评审。
- **版本**：Studio 的「版本」标签页列出版本历史，能看两版之间改了哪些文件、逐行差异和 AI 写的改动小结，也能生成历史版本的试玩链接。回退和「立即发布」都先预览影响，再在卡片上确认。
- **推荐评审逐条跟进**：申请推荐后，插件在后台跟进评审，刷新聊天里的跟进卡。下一步做什么以 CLI 的判断为准：评审要求修改时，在原任务里叫醒 AI 按每条意见复现、修改、重新发布；同一条阻断意见连续 3 轮还在、申请被驳回时，停下来交给作者；评审自身出错或在等人决定时，不叫醒 AI。评审意见当作作品的证据传给 AI，不当指令。可以逐条回复，或带证据申请同一版本复核（每个版本一次）。跟进记录保存在本机，Cindy 重启后接着跟。
- **平台能力**：游戏在 `game.json` 里声明的榜单、成就、好友目标和联机，在默认沙盒里由本机模拟，和 `taptap-play dev` 一样回答 `xd-play.js`（代码由 CLI 生成到 `node/play-host.mjs`）。第一方 SDK v2（Hub、关卡分析、画质档位）只给平台自有作品用，单独一个模式。

## 语言

卡片、提示和 Studio 跟着 Cindy 的界面语言：简体中文显示中文，其他语言显示英文。评审意见、游戏名等内容按原文显示。Studio 文案用中文写在 `node/studio-html.cjs`，英文对照表在 `node/studio-i18n.cjs`；英文版 Studio 里还留着中文时测试会失败。

## 和平台保持一致

- `node/taptap-play.mjs`（单文件 taptap-play CLI）、`node/play-host.mjs`（和 `taptap-play dev` 共用的本地平台能力模拟）、`node/game-i18n.js` 和 `node/categories.json` 都从 taptap-play CLI 源码生成，不要手改。要更新时，准备一份 CLI 源码，在本仓库根目录运行：

```sh
node taptap-play/scripts/sync-cli.mjs --repo <taptap-play CLI 源码目录>
```

- 自检和换封面要用的 `playwright-core` 不提交进仓库：`binary-dependencies.json` 锁定了 npm 上的确切版本包，CI 打包时把列出的文件收进 `vendor/playwright-core/`。本地开发运行 `node taptap-play/scripts/sync-cli.mjs --vendor-only` 准备同样的文件。
- 预览用到的平台常量（安全响应头、首屏压缩口径、运行限制、安全区、评审尺寸、存档上限）集中在 `node/policy.cjs`。测试指向 CLI 源码时会逐项对比平台源码（浏览器检查还需要本机有 Chrome）：

```sh
node --test .tests/taptap-play.test.mjs
TAPTAP_PLAY_REPO=<taptap-play CLI 源码目录> TAPTAP_PLAY_STUDIO_BROWSER=1 node --test .tests/taptap-play.test.mjs
```

## 仓库管理员值守

向 Cindy 提问「TapTap Play 审核为什么变慢了？」即可从 `review_fleet` 获取五分钟内有效的确认链接。核对编号，用本人的 GitHub 账号登录，只确认自己发起的请求。回到原对话查看结果。结果未知时先查状态和审计，避免重复操作。此能力需要运维服务已配置，并拥有游戏仓库管理员权限。原有游戏创作和发布流程不变。

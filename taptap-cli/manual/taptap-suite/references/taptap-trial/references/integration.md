# H5 试玩接入

选择一段不依赖登录、外网或正式存档的玩法。在独立构建中接入演示，保留玩家原有操作和胜负判定。

- 单文件用自包含的 `demo.html` 和同目录的 `demo.ai.js`，将制包命令的 `<buildDir>` 换成 `demo.html`。
- 目录以 `index.html`、`ai.js` 为根文件，保留资源相对路径。不要带上源码目录、密钥、软链接、嵌套压缩包或自带的 `manifest.json`。
- 目录项最多 8192 个，文件最多 4096 个（含生成的清单）。ZIP 和解包后总量均须小于 2,000,000 字节。

## 演示与接管

`pack` 自动注入演示控制器和策略，入口不要手写 `ai.js` 标签。下面的 `game` 由游戏提供，`demoStep` 复用游戏动作并用 `hand` 提示触点，`playerStep` 处理玩家输入。两者都按秒接收 `dt`。将方法名换成工程中的实际接口。

策略文件只注册一次，首个方法为三参数 `update`。用 `dt` 推进演示，不启动定时器或调用 `Trial`。

```js
TrialAI.define({
  update(dt, game, hand) {
    game.demoStep(dt, hand)
  }
})
```

在入口页、直接加载的脚本或固定路径导入的模块中调用 `TrialAI.start`。没有持续游戏循环时，用 `TrialAI.start(game)` 自动驱动演示，接管后沿用游戏的输入事件。

已有持续游戏循环时，选用下面的 Web 或 Play 接入，在原有每帧回调中调用 `frame(dt)`。每帧只推进演示或真人操作中的一种。

```js
let running = false
function frame(dt) {
  if (!running || !Trial.visible) return
  if (TrialAI.active) TrialAI.update(dt)
  else game.playerStep(dt)
}
```

## Web

默认使用 `--adapter web`。首帧已绘制、玩家输入已绑定后执行一次。

```js
TrialAI.start(game, {manual: true})
running = true
Trial.ready()
```

## Play

使用 Play 消息协议的游戏制包时传 `--adapter play`（经插件调用时传 `adapter:"play"`）。先监听宿主，再发 `ready`，收到 `init` 后初始化，按 `run` 暂停或继续。

```js
addEventListener('message', event => {
  const msg = event.data
  if (event.source !== parent || msg?.__h !== 1) return
  if (msg.type === 'init') TrialAI.start(game, {manual: true})
  if (msg.type === 'run') running = msg.on
})
parent.postMessage({__g: 1, type: 'ready'}, '*')
```

两种接入都要让首次真实操作直接生效。`trialtakeover` 时控制器会停掉演示，游戏释放模拟输入并保留当前局面。演示结束时重开演示，玩家接管并完成本局后才调用 `Trial.finish()`。

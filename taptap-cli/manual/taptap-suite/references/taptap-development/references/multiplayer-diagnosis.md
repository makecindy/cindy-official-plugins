# 联机诊断

## 官方文档

模板和本清单只是接入骨架；`tap.getOnlineBattleManager`、`registerListener`、`sendCustomMessage` 等方法的参数、事件名和返回结构，以 `taptap-cli development docs --sources multiplayer` 指向的官方页面为准。生成模板已使用 `registerListener(listener)`、`sendCustomMessage({ data })` 和 `matchRoom({ data })`；如与官方页面不一致，以官方页面为准。

## 调用顺序

1. `tap.getOnlineBattleManager()`
2. `registerListener({ onPlayerEntered, onPlayerLeft, onCustomMessageReceived, ... })`（必须在 `connect` 前）
3. `connect()` 拿到并保存 `playerId`
4. `matchRoom()` 进房
5. 属性同步 / 自定义消息
6. 事件回调
7. `leaveRoom()`

## 症状对照

| 症状 | 优先检查 |
| --- | --- |
| 看不到别人 | listener 注册时机、房间匹配、远端玩家初始化 |
| 位置不同步 | 发送限流、字段名、序号、远端插值 |
| 连不上 | 登录态、网络、房间状态、错误回调 |
| 收不到消息 | 消息类型、协议字段、注册/注销监听是否成对 |

## 静态检查边界

`development check-multiplayer` 只检查确定性规则：注册顺序、限流、playerId 保存、远端初始化、协议一致性。它不运行代码，也不验证真实连通性。

# Cindy Hooks · 全局事件通知

任务等待输入时，可以用本地脚本点亮指示灯、发桌面通知，或记录工具活动。Cindy Hooks 在 Windows、macOS 和 Linux 桌面端投递 Cindy 观察到的任务与引擎事件。投递采用 **async / observe-only** 语义。脚本慢、超时或出错时，Agent 继续执行。退出码只反映投递结果，命令输出会被丢弃。同步审批和请求改写由引擎原生 Hook 或宿主策略处理。

## 开始使用

启用插件后打开面板，在 Cindy 中切换一次会话，即可查看当前前台会话、近期事件和投递状态。默认位置没有 `hooks.json` 时，随包接收器会自动记录任务状态。

要运行自己的命令，可填入本机 `hooks.json` 路径，或选择它所在的文件夹，再保存设置。面板先校验文件，成功后才保存。以后修改文件，下次投递即会生效。注册的命令以当前桌面用户的权限运行，请选择可信的配置文件。

| 桌面系统 | 默认配置文件 |
| --- | --- |
| Windows | `%USERPROFILE%\.cindy-hooks\hooks.json` |
| macOS / Linux | `~/.cindy-hooks/hooks.json` |

## 记录一条事件

安装 Node.js 后，在本机可写的文件夹里创建以下 `hooks.json`。如果 Cindy 找不到 `node`，把 `command` 改为 Node 可执行文件的完整路径。

```json
{
  "hooks": {
    "HarnessEvent": [
      { "hooks": [{ "type": "command", "command": "node", "args": ["log.cjs"] }] }
    ]
  }
}
```

把下面的脚本存为同一文件夹里的 `log.cjs`。在面板保存配置，再切换一次会话，即可在同目录的 `events.log` 里查找 `did-session-switched`。

```javascript
const fs = require('node:fs');
const event = JSON.parse(fs.readFileSync(0, 'utf8'));
fs.appendFileSync('events.log', event.hostEvent + '\n');
```

每次投递时，命令从标准输入读取一个 UTF-8 JSON 对象。订阅 `HarnessEvent` 可接收 Cindy 观察到的 Codex、Claude Code 或 Pi 引擎事件，`TaskStateChanged` 对应任务状态更新，`SelectedSessionChanged` 表示 Cindy 前台当前选中会话发生变化。

## 升级后提示暂停投递

首次升级时，如果内置接收器的 `state.json` 已损坏，且还没有可信计数账本，面板会继续采样。若任务与会话选择命令全部使用已验证的原版 v1 接收器，插件可从其 `receiver-state.json` 中保存的有效轮次记录、正数任务版本及正数选择序号恢复。首次恢复时还须能由代次编号或开始时间识别已保存的轮次。只有不透明轮次 ID 时，无法区分重放和新轮次。在桌面安装版 Cindy 中，自动恢复会验证运行接收器的外部 Node.js 安装位置。支持 Windows 的 `Program Files\nodejs`、macOS 的 Homebrew 或 `/usr/local/bin/node`，以及 Linux 的 `/usr/bin/node` 或 `/usr/local/bin/node`。若命令经过包装脚本或安装位置无法验证，投递保持暂停。这组计数仅适用于该接收器。切换为混合或自定义注册时，投递会暂停，直到取得能覆盖所有接收端的基线。恢复时缺少任一计数或相应历史记录，也会暂停命令。暂停期间状态为 `observation-only`，错误码为 `COUNTER_RECEIVER_CORRUPT`。WebView 中的序号可能落后于接收端，单凭这些序号恢复投递可能重复触发动作。插件将损坏的原始字节保存在 `state.json.pre-ledger-corrupt` 中。

请使用本次安装的备份，并核实其中的数据涵盖**每个接收端**（含自定义命令）已收到的最高任务版本、会话选择序号及轮次历史。无法核实时请保持暂停。还原可信账本 `producer-counters.json` 后，若 `revisionHigh` 和 `selectionSeq` 均为正数，插件会自动恢复投递。如果只还原 `state.json`，请在核实后点击**确认已恢复可信状态并重载**。

恢复后，插件以当前状态的快照重新开始投递。暂停期间观察到的事件不会补发为命令。

状态目录在 Windows 上为 `%LOCALAPPDATA%\Cindy-Hooks`，在 macOS 上为 `~/Library/Application Support/Cindy-Hooks`，在 Linux 上为 `$XDG_STATE_HOME/cindy-hooks`（默认为 `~/.local/state/cindy-hooks`）。

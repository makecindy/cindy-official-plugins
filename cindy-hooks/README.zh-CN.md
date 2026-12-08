# Cindy Hooks · 全局事件通知

任务等待输入时，可以用本地脚本点亮指示灯、发桌面通知，或记录工具活动。Cindy Hooks 在 Windows、macOS 和 Linux 桌面端投递 Cindy 观察到的任务与引擎事件。投递采用 **async / observe-only** 语义。脚本慢、超时或出错时，Agent 继续执行。退出码只反映投递结果，命令输出会被丢弃。同步审批和请求改写由引擎原生 Hook 或宿主策略处理。

## 开始使用

启用插件后打开面板，在 Cindy 中切换一次会话，即可查看当前前台会话、近期事件和投递状态。默认位置没有 `hooks.json` 时，随包接收器会自动记录任务状态。

要运行自己的命令，可填入本机 `hooks.json` 路径，或选择它所在的文件夹，再保存设置。面板先校验文件，成功后才保存。以后修改文件，下次投递即会生效。注册的命令以当前桌面用户的权限运行，请选择可信的配置文件。

| 桌面系统 | 默认配置文件 |
| --- | --- |
| Windows | `%APPDATA%\Cindy-Hooks\hooks.json` |
| macOS | `~/Library/Application Support/Cindy-Hooks/hooks.json` |
| Linux | `$XDG_CONFIG_HOME/cindy-hooks/hooks.json` 或 `~/.config/cindy-hooks/hooks.json` |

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

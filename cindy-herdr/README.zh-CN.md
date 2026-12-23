# Herdr 控制台
![Herdr 控制台图标](assets/icon.png)

把本机 Herdr 终端工作区接进 Cindy：查看工作区、标签、分屏与 agent 状态，
读取终端画面，给 agent 派活，并把 Herdr 事件变成 Cindy 通知与自动化。同一套
插件也接管本机 tmux session 作为第二个后端，两种终端管理器用一个插件就够。
还可以按需查看 Herdr 已保存的 SSH 机器上的 agent 状态和终端画面。

## 查看远程机器

1. 让 Cindy 用 `herdr_machines` 列出已启用的档案。这个操作只读取本机配置，
   不探测连通性。状态来自本次 worker 运行期间最近一次观测，初始为 `unknown`。
2. 让 Cindy 查看指定机器上的 agent。调用 `herdr_state` 时将档案 ID 或唯一标签
   作为 `machine`。遇到同名标签或名为 `local` 的档案，请使用 ID。
   可用 `workspace_id` 限定工作区。
3. 调用 `herdr_read` 时保留相同的 `machine`，并指定 `pane_id` 或 agent 的 `target`。
   不同服务器可能有同名分屏，请结合机器、会话和终端 ID 识别目标。
   CLI 读屏返回纯文本，`truncated: null` 表示无法判断是否完整。

省略 `machine` 或指定 `local` 时使用本机。远程查询失败后不要去掉机器参数重试。
面板、写入、原始 RPC、等待、tmux、通知和自动化仍限本机。远程输入和机器管理请用 herdr-bridge。

远程查询需要 PATH 中的 Herdr CLI 支持机器转发，且远端对应会话的服务正在运行。
请先确认可以非交互式登录。插件未申请继承完整环境，终端里的 SSH agent 在 Cindy
中可能不可用。遇到 `auth_required` 时请在终端执行 `herdr machine reconnect <id>`，
遇到 `host_key` 时请先核对主机密钥。插件不会自动重试。Windows 远端存在
[上游已知问题](https://github.com/herdrdev/herdr/issues/5128)。

每台机器的并发快照请求共用一次查询，远程命令 30 秒超时。快照过大时省略部分条目，
读屏过长时保留末尾，均标记 `truncated: true`。可指定工作区或减少行数。
CLI 输出超过 8 MiB 时返回 `MACHINE_OUTPUT_LIMIT`。

## 边界

- 长等待（`herdr_wait`、`herdr_prompt` 带 `wait_until`）会在同一个 `timeout_ms`
  预算内拆成多段执行，预算用完仍未命中就报错。
- `tmux_send` 的 `keys` 只接受键名（`"Enter"`、`"C-c"`）：含分隔符或以 `-` 开头的
  值会被拒绝，按键不会变成另一条 tmux 命令。
- 面板文案跟随 Cindy 宿主语言，宿主语言插件不支持时回退英文。

## 能做什么

- **工具** —— AI 可以读 Herdr 状态、读分屏输出、给 agent 发提示、发送按键、
  等待状态变化、管理工作区/标签/分屏/worktree、在 Herdr 里弹通知，也能直接
  调用任意 Herdr socket 方法。对 tmux 则可以列出 session 与 pane、读取某个
  pane 的画面（当前可见屏，或回滚缓冲区里最近 N 行）、发送字面文本或命名按键。
- **面板** —— 右侧栏实时列出工作区、分屏与 agent 状态，点一下可看画面并直接
  输入。工具栏上的 Herdr / tmux 切换用同样的方式列出 tmux 的 session 与 pane。
- **事件桥** —— 订阅 Herdr 事件，agent 进入 blocked 或 done 时弹 Cindy 轻提示
  并点亮未读角标；同时请宿主调度器跑一次 Cindy 自动化，让 Cindy 不用再定时
  轮询。插件不持有也不外发任何 Webhook 地址，投递由宿主完成。

## 使用前提

- 操作本机 Herdr 时，需在同机运行 Herdr 0.9.5 或更新版本。
- Herdr socket 位于用户配置目录下（Windows 为 `%APPDATA%\herdr\herdr.sock`，
  Unix 为 `~/.config/herdr/herdr.sock`），或用 `HERDR_SOCKET_PATH` 指定。Windows 上
  插件会自动连接 Herdr 对应的命名管道；该 socket 路径只是 marker 文件。
- tmux 那半需要本机 `PATH` 里有 tmux。没装时 tmux 工具返回 `available: false`
  并带一句提示，面板也会写明，其余功能不受影响。

## 上手

装好插件后，直接说「看一下 Herdr 现在在跑什么」。如果希望 Cindy 在终端事件
发生时主动醒来而不用轮询，调一次 herdr_automation_setup 工具即可，它会创建
一条只在 Herdr 报告 agent blocked/done 时才运行的自动化（不按时间自己跑），
并返回 id。

## 权限说明

随包 Node 工作进程以当前用户身份运行。本机操作使用 Herdr socket 和 tmux。
仅在明确请求远程状态或画面时，插件才会调用 `herdr --machine <id>`，由 Herdr
和 OpenSSH 根据已有配置建立 SSH 连接。插件不保存凭证，不在后台轮询远端。
档案列表不返回 SSH 目标。返回给 Cindy 的状态和画面可能包含敏感路径和终端文本。
本机自动化仍由宿主调度器唤醒。

## 第三方标识

面板用各 agent 的官方图标来标识分屏里运行的是哪个 agent：Claude（`assets/agents/claude.svg`，Anthropic, PBC）、Codex（`assets/agents/codex.svg`，OpenAI, Inc.）、Cursor（`assets/agents/cursor.png`，Anysphere, Inc.）。图标未经修改，仅用于指认对应的 agent（指名使用），权利归各自所有者；同时已在仓库的 `herdr/THIRD-PARTY-MARKS.zh-CN.md` 登记。

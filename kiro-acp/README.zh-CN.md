# Kiro Harness for Cindy (Unofficial) (`kiro-acp`)

通过 Agent Client Protocol（ACP）把本机安装的 [Kiro CLI](https://kiro.dev/cli/)（`kiro-cli`）接入 Cindy，作为本地任务执行引擎。

本插件由社区独立开发，未经 Kiro 认可。

## 在 Mac 上跑通第一个任务

任务在安装插件的 Mac 上执行，模型请求由本机 Kiro CLI 使用你自己的 Kiro 账号发起。插件要求 Cindy 0.1.155 或更高版本。

1. 在执行任务的 Mac 上按 [Kiro CLI 官方说明](https://kiro.dev/cli/) 安装 CLI，在终端运行 `kiro-cli login` 完成登录。
2. 安装 Kiro Harness for Cindy (Unofficial)，打开插件设置，确认状态为「已就绪」，并看到读取到的模型数量。若未找到 CLI，将 `which kiro-cli` 返回的完整路径填入设置。
3. 在 Cindy 新建本地任务，从模型选择器的 **Kiro Harness** 分组选择一个模型。若只看到 **Default**，回到插件设置查看读取状态，必要时点「重新检测」。
4. 发送「只回复 OK，无需使用工具」。收到回复后，就可以在同一任务里继续工作。

## 权限与停止

Ask 模式下，我们用一条 shell 命令验证了审批流程。执行 `sleep` 前，Cindy 显示「等待权限确认」，此时可在任务里查看待执行的命令。

在流式回复期间取消，Kiro 已通过 ACP 返回 `stopReason: cancelled`。这条回执确认本轮回复结束。手机拒绝后的文件状态，以及中途停止能否回收已启动的 shell 子进程，仍待单独验收。一个任务可包含多轮回复，任务打开期间 `kiro-cli acp` 可以继续驻留。

## 实测范围

- macOS、Cindy 0.1.160、Kiro CLI 3.8.2。已有 Cindy 任务选用 `claude-opus-5.5`，同一 Kiro 会话记录了相同模型和四轮成功结果。本地 ACP 验证还确认切换到 `deepseek-3.2` 后，Kiro 保存了对应的模型 ID。
- 设置页支持读取目录、登录检测与重新检测。可选模型由本机 CLI 和账号决定。
- 当前支持本机工作区。远程及跨账号分享工作区会被拒绝启动。Windows、Linux、API Key 登录与 Kiro 完整工作模式映射尚待验证。

## 实现结构

- `kiro-acp.js` — Kiro 旧版会话通过 `models` 返回目录。转发层将其转换为 Cindy 可读的模型配置项，把切换请求转成 `session/set_model`，并传回 Kiro 的成功或错误回执。新版会话可直接使用原生配置项。等待窗口内仍无目录时，插件会报告启动错误。
- `worker.js` / `resolve-kiro.js` / `kiro-models.js`：检测 `kiro-cli` 可用性、版本与登录状态，并通过无 prompt 的 ACP 探测读取模型列表、思考深度与工作模式（兼容 V3 `configOptions` 与 V2 传统 `models`/`modes` 结构）；探测会跟随 Kiro 异步推送的 `config_option_update`、读取每个模型的思考深度元数据，并在结束后删除临时会话，避免污染 `kiro-cli` 的会话列表。
- `main.js`：浏览器沙箱后台逻辑，负责通过 `PUT /harnesses` 上报引擎状态与模型目录，并响应 `harnesses-refresh-requested` 刷新。
- 远程工作区与跨账号分享当前默认 fail-closed 拒绝启动，待确认 Kiro CLI 工具隔离方案后再按规范开启。

## 常见问题

- **建会话超时** —— 若看到 `LAZY_CREATE_FAILED`，在执行任务的 Mac 上运行 `kiro-cli whoami` 核对登录，再打开插件设置重新检测。反馈时请附 Cindy 和 Kiro CLI 版本、失败阶段，以及插件日志中的退出码或信号。
- **模型选择器只显示 Default** —— 模型目录仍在读取或读取失败；打开插件设置页可以看到具体状态，再点「重新检测」。
- **需要登录** —— 在终端运行 `kiro-cli login`（或 `kiro-cli login --use-device-flow`）后点「重新检测」。

## 开发与测试

```bash
node --test .tests/*.test.mjs
```

## 开源协议

Apache License 2.0，详见 [LICENSE](LICENSE)。

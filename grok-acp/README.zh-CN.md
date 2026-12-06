# Grok Harness

在 Cindy 的「插件」市场安装 Grok Harness 即可使用。若本机尚未安装官方 Grok CLI，插件会从 xAI 官方发布源（`https://x.ai/cli`，带 GCS 备用源）自动下载、校验并安装；你也可以随时在「设置 → 插件 → Grok Harness」查看安装进度、检查更新或一键重装。

如需在终端手动安装：

```bash
curl -fsSL https://x.ai/cli/install.sh | bash
```

Grok Harness 是账号无关的纯 ACP 执行引擎：它通过单会话环回代理直接复用你在 Cindy 中配置的既有模型供应商与账号池（如 xAI / SuperGrok OAuth 或 OpenAI Responses 供应商），无需在插件内重复登录或保存密钥。

如需指定自行安装的 `grok` 可执行文件，可在插件设置中粘贴其完整路径（终端运行 `which grok`，Windows 运行 `where grok`）。远程工作区与共享任务以 fail-closed 模式隔离本机工具与宿主配置，所有项目文件与命令操作均经 Cindy MCP 桥接路由至目标工作区。

# Grok Harness

在 Cindy 的「插件」市场安装 Grok Harness，并在本机安装官方 Grok CLI：

```bash
curl -fsSL https://grok.x.ai/install.sh | sh
```

Grok Harness 是账号无关的纯 ACP 执行引擎：它通过单会话环回代理直接复用你在 Cindy 中配置的既有模型供应商与账号池（如 xAI / SuperGrok OAuth 或 OpenAI Responses 供应商），无需在插件内重复登录或保存密钥。

如果自行安装的 `grok` 未被自动找到，可在插件设置中粘贴其完整路径（终端运行 `which grok`，Windows 运行 `where grok`）。远程工作区与共享任务以 fail-closed 模式隔离本机工具与宿主配置，所有项目文件与命令操作均经 Cindy MCP 桥接路由至目标工作区。

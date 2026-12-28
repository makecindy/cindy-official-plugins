# DeepSeek Harness

在 Cindy 0.1.143 或更高版本的「插件」市场安装 DeepSeek Harness。打开插件设置检测或安装 `dsh`，配置自己的 DeepSeek API Key；自己安装的 `dsh` 没有被自动找到时，可以把它的路径（终端运行 `which dsh`，Windows 运行 `where dsh`）粘贴到设置里的「dsh 位置」，再从模型选择器选择 DeepSeek Harness 运行任务。远程调用和分享需要支持插件引擎分享的宿主。

## 模型供应商

DeepSeek Harness 支持两种模型接入方式：

- **使用 Cindy 宿主模型（推荐）**：`dsh-acp` 已声明 `openai-responses`、`openai-chat`、`anthropic-messages`、`google-generative-ai` 四种 `hostModelRouting` 协议。在 Cindy 的「设置 → 模型供应商」中配置自定义网关或模型端点，然后在模型选择器中为该模型选择「DeepSeek Harness」执行引擎，由 Cindy 宿主代理把请求转发给该供应商。凭据只由 Cindy 注入当前任务进程，插件不需要也不保存第二套供应商配置或 API Key。该方式适用于本机任务；其他执行位置取决于宿主版本和任务类型。
- **手动配置 dsh 自己的供应商**：如果要在 DeepSeek Harness 的独立模型列表中直接使用自定义模型或端点，或需要 `hostModelRouting` 不支持的 `dsh` 专属 provider 参数，请按 [dsh providers 说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/providers.md) 编辑 `$DSH_HOME/profiles/acp/cordis.patch.yml`，并把引用的凭据写入 dsh 自己的 `$DSH_HOME/.credentials.yaml` 中对应的 `apiKeyEnv` 条目。插件设置页只管理 DeepSeek API Key、dsh 路径和 CLI 安装，不提供自定义供应商表单，也不会改写这些 dsh 配置文件。Cindy 启动 dsh 时使用精简环境，交互终端里 `export` 的环境变量通常不可用，建议使用 dsh 的凭据文件。新增模型未出现时，等刷新间隔过后重新打开模型选择器，或打开插件设置触发检查。使用宿主模型路由的任务会使用独立的临时 dsh profile，屏蔽内置 DeepSeek 路由，不会使用这里手动配置的供应商。

请勿把 API Key 写入 `ghost.json`、插件 KV、`cordis.patch.yml` 或仓库文件；手动编辑时保留已有内容，只合并自己的 `providers`。

[上游源码与 CLI 说明](https://github.com/makecindy/cindy-dsh-plugin/tree/5914993db61302cb7392abec5d08cc26161b515c)

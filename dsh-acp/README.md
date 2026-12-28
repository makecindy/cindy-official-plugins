# DeepSeek Harness

Install DeepSeek Harness in **Plugins → Marketplace** on Cindy 0.1.143 or later. Open the plugin settings to check or install `dsh` and configure your DeepSeek API key. If a `dsh` you installed yourself is not found automatically, paste its path (from `which dsh`, or `where dsh` on Windows) into **dsh location** in the settings. Select DeepSeek Harness in the model picker to run a task. Remote execution and sharing require a host with plugin engine sharing support.

## Model providers

DeepSeek Harness supports two ways to provide models:

- **Use a Cindy host model (recommended).** `dsh-acp` declares all four `hostModelRouting` protocols: `openai-responses`, `openai-chat`, `anthropic-messages`, and `google-generative-ai`. Configure a custom gateway or model endpoint under **Settings → Model providers** in Cindy, then choose DeepSeek Harness as the execution engine for that model in the model picker. Cindy's host proxy forwards requests to the provider and injects credentials into the task process only; the plugin does not need or store a second provider configuration or API key. This works for local tasks; other execution locations depend on the host version and task type.
- **Configure dsh's own providers manually.** To use custom models or endpoints directly in DeepSeek Harness's standalone model list, or when you need dsh-specific provider options that `hostModelRouting` does not support, follow the [dsh providers guide](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/providers.md), edit `$DSH_HOME/profiles/acp/cordis.patch.yml`, and store referenced credentials in dsh's own `$DSH_HOME/.credentials.yaml` under the `apiKeyEnv` entry. The plugin settings only manage the DeepSeek API key, the dsh path, and CLI installation; they do not provide a custom-provider form and do not rewrite these dsh configuration files. Cindy launches dsh with a minimal environment, so environment variables exported in an interactive shell are usually not available; prefer dsh's credential file. If a new model does not appear, wait for the refresh interval and then reopen the model picker, or open the plugin settings to trigger a check. Tasks using host model routing launch with a separate temporary dsh profile that disables built-in DeepSeek routes and does not use the manual provider configuration described here.

Never store API keys in `ghost.json`, plugin KV, `cordis.patch.yml`, or repository files. When editing manually, preserve existing content and merge only your own `providers`.

[Original source and CLI documentation](https://github.com/makecindy/cindy-dsh-plugin/tree/5914993db61302cb7392abec5d08cc26161b515c)

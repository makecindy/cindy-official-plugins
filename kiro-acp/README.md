# Kiro Harness for Cindy (Unofficial) (`kiro-acp`)

Run Cindy tasks using the local [Kiro CLI](https://kiro.dev/cli/) (`kiro-cli`) over the Agent Client Protocol (ACP).

This independent plugin is not endorsed by Kiro.

## Run your first task on macOS

The task runs on the Mac where the plugin is installed. Its Kiro CLI sends model requests through your Kiro account. The plugin requires Cindy 0.1.155 or later.

1. Install [Kiro CLI](https://kiro.dev/cli/) on the Mac that will run your tasks. Run `kiro-cli login` in a terminal and complete sign-in.
2. Install Kiro Harness for Cindy (Unofficial) and open its settings. Look for **Ready** and a model count. If the CLI is missing, enter the full path returned by `which kiro-cli`.
3. Create a local task in Cindy and choose a model under **Kiro Harness**. If the picker only shows **Default**, check the model discovery status in settings and choose **Check again** if needed.
4. Send “Reply only OK, without using tools.” Once you receive the reply, continue working in the same task.

## Permissions and cancellation

In an Ask-mode shell test, Cindy showed a permission request before Kiro executed `sleep`. Open the task to inspect the requested command.

Cancelling a streaming reply produced the ACP result `stopReason: cancelled`, confirming that the turn ended. File state after denial on a phone and termination of a running shell child after cancellation still need separate verification. The `kiro-cli acp` process can stay alive between turns while the task is open.

## Verified scope

- macOS, Cindy 0.1.160 and Kiro CLI 3.8.2. An existing Cindy task selected `claude-opus-5.5`. The matching Kiro session recorded that model and four successful turns. A separate local ACP run verified the persisted model ID after switching to `deepseek-3.2`.
- Settings support model discovery, sign-in detection and a manual refresh. The available models depend on the local CLI and account.
- Local workspaces are supported. Remote and cross-account shared workspaces are rejected at startup. Windows, Linux, API key authentication and full Kiro mode mapping still need verification.

## How It Works

- `kiro-acp.js` — Legacy Kiro sessions expose a model catalog in `models`. The relay presents it to Cindy as a model configuration option and translates model selections to `session/set_model`, preserving Kiro’s success or error reply. Native configuration options pass through. A session with no catalog after the discovery window reports an error.
- `worker.js` + `resolve-kiro.js` + `kiro-models.js` detect `kiro-cli`, verify version and login status, and probe available models, reasoning levels, and working modes over ACP (without sending any prompt). The probe follows Kiro's asynchronous `config_option_update`, reads per-model effort metadata, and deletes its temporary session so it does not clutter `kiro-cli`'s session list.
- `main.js` publishes engine metadata to Cindy via `PUT /harnesses` and handles `harnesses-refresh-requested` refreshes.
- Remote and shared workspaces are currently fail-closed until Kiro CLI tool-isolation flags are verified.

## Troubleshooting

- **Session creation timed out** — If you see `LAZY_CREATE_FAILED`, check `kiro-cli whoami` on the Mac running the task, then refresh detection in plugin settings. When reporting a failure, include the Cindy and Kiro CLI versions, the stage that failed, and any exit code or signal from the plugin log.
- **The model picker only shows Default** — the model catalog is still being read, or the read failed; open the plugin settings to see which, then press **Check again**.
- **Sign-in required** — run `kiro-cli login` (or `kiro-cli login --use-device-flow`) in a terminal, then press **Check again**.

## Development & Testing

```bash
node --test .tests/*.test.mjs
```

## License

Apache License 2.0. See [LICENSE](LICENSE).

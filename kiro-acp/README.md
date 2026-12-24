# Kiro Harness for Cindy (Unofficial) (`kiro-acp`)

Run Cindy tasks using the local [Kiro CLI](https://kiro.dev/cli/) (`kiro-cli`) over the Agent Client Protocol (ACP).

This independent plugin is not endorsed by Kiro.

## Run your first task on macOS

The task runs on the Mac where the plugin is installed. Its Kiro CLI sends model requests through your Kiro account. The plugin requires Cindy 0.1.155 or later.

1. Install [Kiro CLI](https://kiro.dev/cli/) on the Mac that will run your tasks. Run `kiro-cli login` in a terminal and complete sign-in.
2. Install Kiro Harness for Cindy (Unofficial) and open its settings. Look for **Ready** and a model count. If the CLI is missing, enter the full path returned by `which kiro-cli`.
3. Create a local task in Cindy and choose a model under **Kiro Harness**. If the picker only shows **Default**, check the model discovery status in settings and choose **Check again** if needed.
4. Send “Reply only OK, without using tools.” Once you receive the reply, continue working in the same task.

On Windows, the plugin also checks `%LOCALAPPDATA%\Kiro-Cli` when `kiro-cli.exe` is absent from `PATH`. A manually selected CLI still takes precedence.

## Permissions and cancellation

In an Ask-mode shell test, Cindy showed a permission request before Kiro executed `sleep`. Open the task to inspect the requested command.

Cancelling a streaming reply produced the ACP result `stopReason: cancelled`, confirming that the turn ended. File state after denial on a phone and termination of a running shell child after cancellation still need separate verification. The `kiro-cli acp` process can stay alive between turns while the task is open.

## Verified scope

- macOS, Cindy 0.1.160 and Kiro CLI 3.8.2. An existing Cindy task selected `claude-opus-5.5`. The matching Kiro session recorded that model and four successful turns. A separate local ACP run verified the persisted model ID after switching to `deepseek-3.2`.
- Settings support model discovery, sign-in detection, a manual refresh, and one-click sanitized health diagnostics (no emails, paths, or credentials) that can be copied for support. Slow `/usage` probes allow up to 45 seconds in the worker and 60 seconds in the settings page. The available models depend on the local CLI and account.
- Engine mode in settings can be set to Auto (prefer v3), v3, or v2. The saved mode applies to new local tasks only; remote and guest workspaces still require v3 and fail closed when v2 is selected. Missing or invalid saved values fall back to Auto.
- Local workspaces, remote workspaces (`--cindy-remote-workspace`, via an isolated `cindy-remote` Kiro agent that disables local built-in tools and only exposes attached Cindy remote MCP tools), and cross-account guest workspaces (`--cindy-guest-workspace`, via an isolated temporary `cindy-guest` sandbox) are supported. Same-account host-tools-only workspaces remain rejected at startup.
- Credits & quota polling (`usage` / `usageDetail`), live context usage ring (`usage_update` for both ACP V2 and V3), and native `/compact` are supported.
- Leaked tool-call XML fragments emitted by experimental models are stripped from streamed text and recovered automatically once per turn; transient ACP errors are retried with backoff. ACP errors carry structured `error.data._meta.cindy` metadata (`usage-limit` reset time/model, sanitized `network-error` proxy, `auth-required`, `overloaded`, and actionable `action-required` messages), and retries honor `Retry-After` with jitter while never replaying tool side effects of uncertain state.

## How It Works

- `kiro-acp.js` + `bridge.js` — Bridges ACP JSON-RPC between Cindy and `kiro-cli` across both V2 and V3 engines: merges inline or asynchronous model catalogs, maps `vibe` mode to `default`, emits live `usage_update` progress from V3 `session_info_update` or V2 `_kiro.dev/metadata`, bridges `/compact` to `_kiro/session/compact`, filters leaked tool XML, retries transient prompt failures, isolates `--cindy-remote-workspace` sessions in an ephemeral `cindy-remote` agent sandbox with `tools` locked to attached `@<mcp>` servers, and enforces `--cindy-account-dir` directory isolation without falling back to the default login.
- `kiro-account-dir.js` — Manages isolated per-account subdirectories (`HOME`, `KIRO_HOME`, `KIRO_DATA_DIR`, `KIRO_DAEMON_DIR`, XDG directories on Linux, `USERPROFILE`/`APPDATA`/`LOCALAPPDATA` on Windows), strips ambient `KIRO_API_KEY` / `KIRO_TEST_DB_PATH`, and guards sign-in verification with metadata-only checks.
- `worker.js` + `resolve-kiro.js` + `kiro-models.js` — Detect `kiro-cli`, verify version and login status, probe models/efforts/modes over ACP plus context-window and credit-multiplier metadata via `kiro-cli chat --list-models -f json` (without sending any prompt), and provide `usage` / `usageDetail` / `accountStatus` / `accountLogin` / `accountLoginCancel` RPCs scoped by `accountDir`, `setEngineMode` persistence with safe Auto fallback, plus sanitized `diagnostics` reports.
- `main.js` — Publishes engine metadata (`reportsUsage`, `remoteWorkspace`, `guestWorkspace`, `accounts`, models, modes) to Cindy via `PUT /harnesses`, handles `harnesses-refresh-requested`, and bridges settings UI requests (`detect`, `path`, `engine mode`, `usage`, `diagnostics`).
- Guest (`--cindy-guest-workspace`) sessions run in an isolated temporary `cindy-guest` sandbox with ephemeral `HOME`, XDG config/data/cache/state, `KIRO_HOME`, `KIRO_DATA_DIR`, and `KIRO_DAEMON_DIR` redirected away from the sharer's personal files, config, skills, and MCP settings; only the `auth_kv` credential rows are copied into a filtered per-guest `data.sqlite3` (using the validated `--cindy-account-dir` store when supplied), so conversations, history, and app state are not shared; the static CLI runtime directory may be symlinked read-only. They disable built-in local and web-fetch tools, block cross-session history/destructive methods (`session/list`, `session/load`, `session/resume`, `session/fork`, `session/delete`, and non-allowlisted RPCs), reject command-backed (`stdio`) MCP server definitions, strip `systemPrompt`, restore `cindy_exec` tool names and arguments, and detach runtime links and clean up on exit. Same-account host-tools-only (`--cindy-host-tools-only`) launches remain fail-closed at startup.

## Troubleshooting

- **Session creation timed out** — If you see `LAZY_CREATE_FAILED`, check `kiro-cli whoami` on the Mac running the task, then refresh detection in plugin settings. When reporting a failure, include the Cindy and Kiro CLI versions, the stage that failed, and any exit code or signal from the plugin log.
- **The model picker only shows Default** — the model catalog is still being read, or the read failed; open the plugin settings to see which, then press **Check again**.
- **Rate limit or throttling** — Wait before trying again. If Cindy still asks you to sign in, use **Re-login** to verify the existing Kiro session. The plugin will not log you out automatically.
- **Sign-in required** — run `kiro-cli login` (or `kiro-cli login --use-device-flow`) in a terminal, then press **Check again**.
- **Need a report for support** — open plugin settings and press **Run diagnostics**. The sanitized report checks the CLI version, sign-in state, cached credit status, runtime, and proxy settings without including emails, paths, or proxy credentials; press **Copy report** to share it.
- **Remote or guest task refused after choosing v2** — those isolated workspaces require the v3 engine. Switch Engine mode in plugin settings back to Auto or v3, then start a new task.

- **Credit balance after switching accounts** — Check again in settings. Quota probes only reuse a cache for the same identified account and CLI path; when the CLI cannot identify the login, usage is read live without caching. Late responses from an observed account switch are discarded. This is not multi-account session isolation.

## Development & Testing

```bash
node --test .tests/*.test.mjs
```

## License

Apache License 2.0. See [LICENSE](LICENSE).

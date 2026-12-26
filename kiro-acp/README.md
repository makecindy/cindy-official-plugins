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
- Settings support model discovery, sign-in detection, a manual refresh, and one-click sanitized health diagnostics (no emails, paths, or credentials) that can be copied for support. Slow `/usage` probes allow up to 45 seconds in the worker and 60 seconds in the settings page. The available models depend on the local CLI and account. The settings page also provides an in-memory page-language preview (`Auto / 中文 / EN / 日本語 / 한국어`): Auto strictly follows the host `app-context.uiLocale` (English fallback for unsupported values), while manual choices apply only to the current page in memory, reset to Auto when reopened, never alter the host language, never read the system or browser language, and are never persisted.
- Engine mode in settings can be set to Auto (prefer v3), v3, or v2. The saved mode applies to new local tasks only; remote workspaces still require v3 and fail closed when v2 is selected. Missing or invalid saved values fall back to Auto.
- Settings can check for CLI updates read-only with `kiro-cli update --check` and run `kiro-cli update` only after an explicit click. Update check results are tied to the resolved CLI path: switching paths clears stale results, and an update is refused if the resolved path no longer matches the checked one; post-update `--version` verification stays bound to the updated path and fails instead of falling back to another resolved installation. Maintenance operations are serialized, cancelable with timeout cleanup, redact ANSI/control characters, home paths, URL credentials, and common tokens from logs, verify the resulting version with `--version`, and show official manual-update guidance when in-place updates are unsupported. Running tasks and their `kiro-cli` processes are not interrupted.
- Local workspaces, remote workspaces (`--cindy-remote-workspace`, via an isolated `cindy-remote` Kiro agent that disables local built-in tools and only exposes attached Cindy remote MCP tools), same-account host-tools-only workspaces (`--cindy-remote-workspace --cindy-host-tools-only`), and isolated accounts (`--cindy-account-dir`) are supported. Cross-account guest workspaces (`--cindy-guest-workspace`) are temporarily disabled and refuse to start without falling back to a normal session.
- Credits & quota polling (`usage` / `usageDetail`), live context usage ring (`usage_update` for both ACP V2 and V3), and native `/compact` are supported.
- Leaked tool-call XML fragments emitted by experimental models are stripped from streamed text and recovered automatically once per turn; transient ACP errors are retried with backoff. ACP errors carry structured `error.data._meta.cindy` metadata (`usage-limit` reset time/model, sanitized `network-error` proxy, `auth-required`, `overloaded`, and actionable `action-required` messages), and retries honor `Retry-After` with jitter while never replaying tool side effects of uncertain state.
- On Kiro CLI v3, `_session/steering` injects mid-turn steering prompts while dropping superseded turn responses, `todo_list` / `todowrite` tool calls become ACP `plan` updates, and `_kiro/terminal/shell_type` requests are answered automatically for the host platform.
- V3 context updates report per-step `_meta.cindy.requestUsage.outputTokens` deltas from cumulative output tokens; `modelFallback` updates the active model and is logged to stderr. When the async `session/new` model catalog times out, a fallback `model` option is synthesized from the cached catalog. Verified linked Git worktree common directories are added to `additionalDirectories`, and unknown protocol fields and `_meta` extensions pass through unchanged.
- Remote workspaces negotiate `_meta.cindy.contextSnapshot` v1 (32 KiB UTF-8 limit, escaped `@[` rule expansion, and an idempotent `snapshotId` acknowledgement after the isolated agent locks) and support `systemPrompt` append blocks with the same 32 KiB limit, appending them once to the `cindy-remote` agent prompt. Unsupported, malformed, or oversized snapshots fall back to the legacy prompt flow without acknowledgement; invalid `systemPrompt` payloads return `-32602` instead of being silently dropped. Host-private snapshot and prompt fields are stripped before forwarding to Kiro. Guest, local, and host-tools-only workspaces do not enable these features, and guest workspaces keep stripping both fields.
- Host-tools-only workspaces require `_meta.cindy.hostToolsOnly: true` and an absolute host-authorized `_meta.cindy.storageDirectory` on explicit `session/new`. The plugin binds `sessions/`, `session-index/`, and `workspace/.kiro/agents/cindy-remote.json` under that directory, rejects history list/load/resume/fork/delete methods (history continuation is deferred), strips host-private fields, and pins `cwd` to the bound workspace. Exactly one HTTP MCP server is allowed; built-in tools, user MCP configuration, resources, and hooks are disabled while same-account model login is preserved through the existing account data store without copying credentials. Tool calls and permission requests are rewritten to `name: "mcp:<server>:<tool>"`; out-of-allowlist tool events terminate the entry with exit code 78. `_meta.cindy.hostToolsOnly: true` is returned only after session creation and the restricted agent mode lock succeed. Temporary sandbox links are detached during cleanup so the host `storageDirectory` is never deleted.

## How It Works

- `kiro-acp.js` + `bridge.js` — Bridges ACP JSON-RPC between Cindy and `kiro-cli` across both V2 and V3 engines: merges inline or asynchronous model catalogs, maps `vibe` mode to `default`, emits live `usage_update` progress from V3 `session_info_update` or V2 `_kiro.dev/metadata`, bridges `/compact` to `_kiro/session/compact`, advertises and handles V3 `_session/steering` with concurrent/superseded response handling, maps `todo_list` / `todowrite` to ACP `plan` updates, answers `_kiro/terminal/shell_type`, reports per-step `requestUsage`/`modelFallback`, falls back to cached model options on catalog timeouts, negotiates `contextSnapshot` v1 and appends/escapes `systemPrompt` in the isolated remote agent prompt, allows verified Git worktree directories, preserves unknown `_meta` fields, filters leaked tool XML, retries transient prompt failures, isolates `--cindy-remote-workspace` sessions in an ephemeral `cindy-remote` agent sandbox with `tools` locked to attached `@<mcp>` servers, enforces host-tools-only single-HTTP-MCP and `storageDirectory` isolation, and enforces `--cindy-account-dir` directory isolation without falling back to the default login.
- `kiro-account-dir.js` — Manages isolated per-account subdirectories (`HOME`, `KIRO_HOME`, `KIRO_DATA_DIR`, `KIRO_DAEMON_DIR`, XDG directories on Linux, `USERPROFILE`/`APPDATA`/`LOCALAPPDATA` on Windows), strips ambient `KIRO_API_KEY` / `KIRO_TEST_DB_PATH`, and guards sign-in verification with metadata-only checks.
- `worker.js` + `resolve-kiro.js` + `kiro-models.js` + `cli-maintenance.js` — Detect `kiro-cli`, verify version and login status, probe models/efforts/modes over ACP plus context-window and credit-multiplier metadata via `kiro-cli chat --list-models -f json` (without sending any prompt), and provide `usage` / `usageDetail` / `accountStatus` / `accountLogin` / `accountLoginCancel` RPCs scoped by `accountDir`, `setEngineMode` persistence with safe Auto fallback, sanitized `diagnostics` reports, and serialized, cancelable `cliMaintenance` / `cliMaintenanceCancel` operations for read-only update checks and explicit in-place updates.
- `main.js` — Publishes engine metadata (`reportsUsage`, `remoteWorkspace`, `hostToolsOnly`, `accounts`, models, modes) to Cindy via `PUT /harnesses`, handles `harnesses-refresh-requested`, and bridges settings UI requests (`detect`, `path`, `engine mode`, `usage`, `diagnostics`, `cli maintenance`) while forwarding sanitized `cli-progress` notifications.
- Cross-account guest (`--cindy-guest-workspace`) launches are temporarily disabled: the entry refuses to start (exit 78) without falling back to a normal session, so the plugin does not read or copy the sharer's `auth_kv` credentials. Local, remote, same-account host-tools-only, and isolated-account workspaces are unaffected. Guest workspaces can return once Cindy provides a credential-delivery path that does not copy long-lived credentials. Host-tools-only launches require both `--cindy-remote-workspace` and `--cindy-host-tools-only`; missing flags fail closed with exit 78.

## Troubleshooting

- **Session creation timed out** — If you see `LAZY_CREATE_FAILED`, check `kiro-cli whoami` on the Mac running the task, then refresh detection in plugin settings. When reporting a failure, include the Cindy and Kiro CLI versions, the stage that failed, and any exit code or signal from the plugin log.
- **The model picker only shows Default** — the model catalog is still being read, or the read failed; open the plugin settings to see which, then press **Check again**.
- **Rate limit or throttling** — Wait before trying again. If Cindy still asks you to sign in, use **Re-login** to verify the existing Kiro session. The plugin will not log you out automatically.
- **Sign-in required** — run `kiro-cli login` (or `kiro-cli login --use-device-flow`) in a terminal, then press **Check again**.
- **Need a report for support** — open plugin settings and press **Run diagnostics**. The sanitized report checks the CLI version, sign-in state, cached credit status, runtime, and proxy settings without including emails, paths, or proxy credentials; press **Copy report** to share it.
- **Remote task refused after choosing v2** — remote workspaces require the v3 engine. Switch Engine mode in plugin settings back to Auto or v3, then start a new task.
- **Guest task refused** — cross-account guest workspaces are temporarily disabled pending a credential-delivery mechanism that does not copy long-lived credentials. Use local, remote, or isolated-account workspaces instead.
- **CLI update unavailable or failed** — open plugin settings and press **Check for updates**. If the installation does not support in-place updates, follow the official command shown in the settings page (`https://kiro.dev/cli/`); otherwise check the sanitized update log for the failing step and retry.
- **Host-tools-only task refused** — verify the host passed both `--cindy-remote-workspace` and `--cindy-host-tools-only`, and authorized exactly one HTTP MCP server plus an absolute `storageDirectory` on `session/new`. This phase supports only explicit new sessions; history resume/load returns `-32602`.

- **Credit balance after switching accounts** — Check again in settings. Quota probes only reuse a cache for the same identified account and CLI path; when the CLI cannot identify the login, usage is read live without caching. Late responses from an observed account switch are discarded. This is not multi-account session isolation.

## Development & Testing

```bash
node --test .tests/*.test.mjs
```

## License

Apache License 2.0. See [LICENSE](LICENSE).

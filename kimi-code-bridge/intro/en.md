# Kimi Code (Unofficial)

Run Cindy tasks with Kimi Code CLI, manage China (`kimi.com`) and Global (`kimi.ai`) accounts, view 5h / 7d / monthly quota, or route through Cindy model providers. When you want to collaborate with persistent `kimi web` / Kimi Desktop sessions, flip one switch in plugin settings to enable the built-in session tools.

> This is an independent unofficial plugin and is not affiliated with or endorsed by Moonshot AI.

## Key Features

- **One-click CLI install & updates**: Install the official standalone Kimi Code binary directly from the settings page using either the China (`code.kimi.com`) or Global (`code.kimi.ai`) mirror with SHA-256 verification, live byte progress, cancellation, and proxy support. Existing global `@moonshot-ai/kimi-code` npm installations (`dist/main.mjs`) and custom paths are supported as well. Older CLI versions (`< 2.11.0`) automatically surface an update prompt.
- **Full task engine support**: Native mid-turn steering, strict multi-account isolation (`KIMI_CODE_HOME`), 4-protocol Cindy model provider routing (ephemeral tokens stay in memory only), and triple-layer remote / guest workspace isolation with verified pre-approval tool arguments.
- **Quota display & self-check**: Recommended: run `kimi login` once in your terminal to reuse a single local login (one `device_id`; models load dynamically from CLI, Free accounts may have no quota windows, and the 7 `$kimi` session tools are off by default). Passive default CLI/KAP detection only reads from an already-running local `kimi web` / Kimi Desktop service without auto-starting it (or click "Start local KAP" to launch manually). Read-only `kimi_usage` stays available while session tools are off and never auto-starts `kimi web` while disabled. Includes a one-click redacted self-check report you can copy when troubleshooting.
- **Optional cross-surface session tools (off by default)**: Includes 7 `$kimi` session tools (list, status, handoff, send, steer, approve, cancel) plus read-only `kimi_usage` with **zero startup tool-slot overhead** and a single on/off switch in settings. All 5 mutating tools require per-call user confirmation when enabled. Auto-start for `kimi_usage` applies only when session tools are enabled, auto-start is enabled, and credentials exist in the target directory (configured `KAP account dir`, or the default CLI home `~/.kimi-code` / `KIMI_CODE_HOME` when blank).

## Requirements & Known Limits

- **Windows**: Kimi Code CLI uses [Git for Windows](https://git-scm.com/) (Git Bash) for shell commands. Use the built-in self-check to confirm it is detected.
- **Account regions**: Mainland China (`kimi.com`) and Global (`kimi.ai`) accounts are separate. If sign-in or model loading fails, verify the selected region.
- **Isolated-account probing (off by default, opt-in)**: Isolated Cindy Model Providers accounts always keep their own `KIMI_CODE_HOME` and `device_id`. Click "Enable isolated-account probing" in plugin settings to let the plugin launch a short-lived ephemeral `kimi web --json` server for identity and quota (in-memory Bearer token, no persistent `server.token` file; runtime metadata such as `database/` and `logs/` is written only inside that account directory). When off, already-running scoped KAP services can still be borrowed and ACP can still list models (0 temporary `kimi web` spawns). **Limitations & risk notice**: clicking "Add account" in Cindy creates a brand-new UUID directory and `device_id` each time and refreshes OAuth tokens separately — avoid adding the same account repeatedly to reduce risk-control exposure. Cross-session `$kimi` tools target the default CLI home unless you explicitly configure a `KAP account dir` (existing sessions stay bound to their creating account target).
- **Upstream protocol notes**: `kimi acp 2.11.1` does not yet emit per-request token throughput or accept external `systemPrompt` / `contextSnapshot`. KAP 1.0.0 omits `agent_config.permission_mode` on session reads.

## Icon

The bundled icon (`assets/icon.png`) is an original geometric "K" monogram (512×512 PNG) created specifically for this plugin; it does not use Moonshot AI / Kimi official logo artwork.

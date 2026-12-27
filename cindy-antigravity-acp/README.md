# Antigravity

On agy 1.6.0 and later, Google sign-in opens directly through `agy login` to avoid a blank local onboarding page. Added accounts use their own home directories and file storage. Older versions keep the ACP sign-in flow.

On compatible Cindy hosts, a Google account verification error opens a scan card in the task. The link opens Google’s own page. The plugin compares the Google account recorded by the original ACP process with the account in each verification check. Switching accounts or a missing identity keeps a pending task waiting. Only a matching account can resume the native conversation. The plugin keeps the comparison local and removes its temporary diagnostics when the task ends.

Install Antigravity in **Plugins → Marketplace** on Cindy 0.1.148 or later. Open the plugin settings to check or install `agy`, or set proxy and network environment variables for it (`HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`, `GODEBUG`, `SSL_CERT_FILE`, `SSL_CERT_DIR`; proxy addresses can't include credentials; leave blank to keep Cindy's default environment). Accounts are added and managed in **Settings → Model Providers → Antigravity**: sign in to several Google accounts, see each one’s usage and share tasks between them. Each account only gets the models its plan offers; while the original login is signed out, the model list comes from the signed-in account that offers the most models. Then select Antigravity in the model picker to run a task; direct models are listed ahead of Antigravity's built-in Orchestrator modes (which do not expose reasoning levels). Remote execution and sharing require a host with plugin engine sharing support. In those tasks Antigravity can ask questions and show steps, and with agy 1.5.18 or later also start subagents and set timers; its own file, command and browser tools stay off there, and Cindy's tools on the task's computer take their place. With agy 1.5.19 or later on macOS, Windows and Linux, both the default account and added accounts run these tasks under Antigravity's default agent, held in by hooks and a private Gemini directory whose global `config/` stays empty while its `antigravity-cli` app data is linked in (so conversation history and file-based sign-in, including over SSH, keep working). When `agy` offloads an MCP media result (such as an image or video from `cindy_exec`'s `Read` or a screenshot tool) or a long tool output into the current session's `.system_generated/steps/` folder, a fail-closed `PreToolUse` gate lets `read_file` inspect only that verified file so multimodal viewing still works without exposing any other file on the host computer. This avoids the fourfold Gemini quota cost of a custom agent. Older agy versions retain the restricted custom agent. In either mode Antigravity still tells the model the names and descriptions of the skills in the home directory it runs with (for the default account, your own `~/.agents/skills`). Those tasks also take the instructions Cindy passes for the whole session (ACP `systemPrompt`, such as your custom instructions on Cindy versions that send them) and add them to the agent's instructions; tasks on this computer do not take them yet.

On macOS and Linux, agy 1.5.32 can open a blank sign-in page. Leave sign-in running in Cindy, close the blank tab and choose **Reopen** in Cindy. This uses HTTP for that local page only. If the page already works, choose **Dismiss** and keep signing in. Recovery requires `lsof` and the system URL opener (`open` or `xdg-open`).

Starting with agy 1.5.26, ACP servers default to lazy loading. For both local tasks and remote/shared tasks the plugin requests eager loading for the MCP servers registered for that task, so their compacted Cindy tools stay directly callable instead of going through `call_mcp_tool`. In remote and shared tasks, if agy still uses a lazy dispatcher, the hook checks that its target is registered for the task.

On Cindy versions that support `google-generative-ai` host model routing, Antigravity also appears in the harness picker for compatible Cindy Gemini API providers (such as Google Gemini API or custom `google-generative-ai` endpoints). Those local tasks run `agy` with `modelProvider: "gemini"` against Cindy's per-session loopback proxy using an ephemeral token and a separate app-data directory (`antigravity-cli-host-routed`), so your API keys never enter the plugin and your Google account sign-in pool stays untouched.

With agy 1.6.2 or later on macOS and Linux, tasks on this computer also answer messages that need every tool call confirmed, such as those from other members of a group chat connected to Cindy. For such a message Antigravity asks Cindy before each tool call, including the calls of its subagents, and Cindy applies the rules of that chat. Saved Antigravity allow rules do not skip this. If the check cannot run, the tool call is refused or the task stops. When a call is refused, Antigravity ends its turn, sometimes without a text reply. Messages without this requirement keep Antigravity's usual permission flow. Windows, remote and shared tasks do not offer this yet.

Images Antigravity generates are shown in Cindy as soon as they are saved, in tasks on this computer and in remote and shared tasks alike. In remote and shared tasks (agy 1.5.19 or later, under hooks) Antigravity can generate images and edit images of the same conversation: images the user attached, images read with `cindy_exec` `Read` and images it generated earlier. A fail-closed `PreToolUse` check refuses any other file of the computer agy runs on. When the Cindy on the task's computer supports it, the model saves a generated image into the project with `cindy_exec` `Write` and `media_url`; the plugin turns the image's path into its Cindy address, and Cindy writes the bytes it already holds for the task. Otherwise the image stays in the chat.

## Use a Cindy Gemini provider connection with a gateway

Use agy 1.5.29 or later. Turn on **Use Enterprise Gateway for Cindy Gemini connections** in plugin settings. Add a separate named connection under Cindy’s **Model Providers** for each account. Enter the base URL and API key in Cindy (prefer HTTPS), choose the Gemini native protocol (`google-generative-ai`), and enable the exact model IDs offered by that service. Select the desired provider, model and **Antigravity** engine. Switch providers to switch credentials. The existing Antigravity engine retains its Google login and Gemini API behavior.

This local engine receives only a short-lived session token. The upstream must accept Cindy’s Gemini API key authentication. A managed Antigravity configuration takes precedence and blocks independent connections. Ask your administrator before changing it. If model discovery falls back to the built-in catalog, the plugin stops the session instead of sending a prompt to another model.

Cindy stores the Gateway switch separately for each local profile and plugin source. When updating from a path-based version, open the plugin settings once before moving the installation. If the directory already changed, check the switch and enable it again if needed.

## System-managed Enterprise Gateway

When `agy` confirms Enterprise Gateway authentication during an account check, the plugin identifies the account as Enterprise Gateway. When the same check reports the discovery endpoint, the account name includes only its host, for example `Gateway · gateway.example.test`. The plugin omits paths, query strings and credentials and does not present Google subscription quota as a gateway balance. The enterprise configuration used by `agy` still controls the endpoint and key. Switching Google accounts cannot override administrator policy.

## Gemini quota readings

Cindy first asks `agy` for `/usage`. On macOS and Linux, if print mode reports that Antigravity is unavailable in the current location, Cindy can read the same account’s five-hour and weekly Gemini limits from the [CLI status line](https://antigravity.google/docs/cli/statusline/). This requires `/usr/bin/script`, `/usr/bin/mkfifo` and an `agy` version that reports quota in its status line. It does not require an open Gemini window.

This check starts a short-lived local terminal session without sending a prompt or saving CLI settings. Only the quota windows are returned to Cindy. If a reading is missing, it stays unknown. Google sign-in and account verification still use their normal flows.

## Windows 11: other apps also start to stutter

During long sessions that run many short shell commands, try dragging a window in another app on the Windows machine running `agy`. If dragging or scrolling there also stutters, even when overall CPU and GPU usage look low, the slowdown affects the whole desktop. In a report on Windows 11 build 26300.9974 with `agy` 1.5.20, each `run_command` created a temporary isolated desktop, and Windows Desktop Window Manager (`dwm.exe`) retained composition objects after those desktops closed. [AGY issue #1188 and the Windows 11 report](https://github.com/google-antigravity/antigravity-cli/issues/1188#issuecomment-7307597806)

To slow further accumulation, group related short commands that share the same approval requirements into one reviewable script. For example, check a list of files in a loop within one `run_command` call. Keep the usual isolation and approval checks, and run steps that need separate approval separately. Batching reduces new desktop creation. Objects already accumulated remain.

[Original source and CLI documentation](https://github.com/makecindy/cindy-antigravity-plugin/tree/768ffa8d26f2e5ea9f0e6e3476d0c49dc1b8681d)

## Recover one old task on macOS

After a crash, a stale hook can deny tools on every resume. Use the repository's offline tool only if a trace of the affected task identifies the exact old hook directory. Stop every plugin and agy process using that directory, including starting or suspended processes. Keep them stopped throughout the operation. A missing socket or a directory name cannot establish ownership. If uncertain, stop here.

From the repository root with Node 22, set `DIR` to that directory's canonical absolute path under the original system temporary directory. Do not override the temporary root or use wildcards. Check the candidate without changing files.

```sh
node scripts/recover-agy-gate.mjs inspect "$DIR"
```

Keep the printed candidate ID as `ID`. It identifies the files, not their owner. Once ownership and shutdown are independently confirmed, run `node scripts/recover-agy-gate.mjs isolate "$DIR" --verified-owner-and-stopped "$ID"`. This renames only `.agents/hooks.json` to `hooks.json.cindy-disabled` in place. Resume the same task and verify that restricted tools still ask every time. If the command fails, inspect both names before proceeding.

To undo, stop the same processes again and run `node scripts/recover-agy-gate.mjs restore "$DIR" --verified-owner-and-stopped "$ID"` with the original ID. Never overwrite a conflicting file.

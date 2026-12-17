# AReaL Harness for Cindy

[简体中文](README.zh-CN.md)

Run local tasks with [AReaL Harness](https://github.com/areal-project/AReaL-Harness) and an OpenAI Chat Completions connection configured in Cindy. Requires Cindy 0.1.166 or later.

1. Install the full CLI bundle with `brew install areal-project/tap/areal` or use the [release installer](https://github.com/areal-project/AReaL-Harness/releases/tag/v0.1.31). Use stable 0.1.31 or later. Keep `bin/areal` together with its `libexec/areal` helpers. macOS 15+ on Apple silicon requires Command Line Tools. Linux x86_64 requires glibc 2.35+, Bubblewrap and user namespaces for restricted execution.
2. Install the plugin for your Cindy profile. In **Settings → Plugins → AReaL Harness**, check the detected version. The plugin checks absolute PATH entries, `~/.local/bin` and standard Homebrew locations. Restart Cindy after changing its launch environment. No automatic downloads.
3. Choose **AReaL Harness** next to a compatible model in a local task. The CLI can read and modify project files and execute commands. New and resumed sessions start in Ask. Plan is read-only. Cindy can apply its own approval policy. Remote workspaces, guest execution, steering and separate provider login are unavailable.

## Command environment

The CLI receives a private per-session `HOME`, Cindy's `LANG` and `LC_ALL`, and existing absolute directories from Cindy's `PATH` followed by system directories. Paths inside the workspace, including symlinks into it, are excluded. Version managers that depend on shell startup files, other environment variables or a user-specific home may need their actual tool directories on Cindy's launch path. A shared Homebrew installation under `/opt/homebrew`, `/usr/local` or `/home/linuxbrew/.linuxbrew` must protect files and directories owned by another user against group and public writes.

## Session data

Each task runs one `areal acp` process. Cindy supplies a short-lived local proxy token. The generated connection file contains the credential variable name only. On resume, the bridge reselects the model even when its name is unchanged.

The installed module must be inside Cindy's owner-specific `cindy-brain` directory. The plugin keeps local conversation history under `owners/<owner key>/areal-acp/<namespace>` outside the plugin package. It refuses unrecognized layouts, a different workspace or a busy session. Closing a task or uninstalling the plugin can leave history on disk. To remove it permanently, stop all AReaL tasks first and remove only this plugin's state directory for the intended Cindy profile. Removed sessions cannot resume.

## Development

Run `node --test .tests/areal-acp.test.mjs` in the repository root. To also exercise the real bundle with a local mock model, set `AREAL_E2E_BINARY` to its absolute `bin/areal` path. This test requires Python 3 and uses no live model credentials.

The icon is the 128 px asset from [AReaL Harness](https://github.com/areal-project/AReaL-Harness/blob/v0.1.31/clients/gui/app/assets/icon.icns), Apache-2.0.

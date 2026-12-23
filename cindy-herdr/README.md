# Herdr Console

![Herdr Console icon](assets/icon.png)

Connect Cindy to a local Herdr terminal workspace: inspect workspaces, tabs,
panes and agents, read the terminal output, drive agents, and turn Herdr events
into Cindy notifications and automations. It also covers local tmux sessions as
a second backend, so one plugin is enough for both terminal managers.
You can also inspect Herdr agents and terminal output on saved SSH machines on demand.

## Read a saved machine

1. Ask Cindy to list saved Herdr machines (`herdr_machines`). This reads enabled
   profiles locally. Status is the last observation in this worker, initially
   `unknown`. Listing profiles does not check connectivity.
2. Ask for agent status on a specific machine. Pass its profile ID as `machine`
   to `herdr_state`. A unique label also works. Use an ID for duplicate labels or
   a machine named `local`. Optionally filter by `workspace_id`.
3. Pass the same `machine` to `herdr_read` with a `pane_id` or agent `target`.
   Keep machine, session and terminal ID together. Pane IDs can repeat across servers.
   CLI reads are plain text. `truncated: null` means completeness is unknown.

Omitting `machine` or using `local` selects the local backend. Never retry a failed
remote query without its selector. The panel, writes, raw RPC, waits, tmux,
notifications and automations remain local. Use herdr-bridge for remote input
and machine management.

Remote queries require a compatible Herdr CLI on PATH and a running server for
the saved session. Check noninteractive SSH access first. The worker does not
request full environment inheritance, so an SSH agent available in your shell
may be unavailable in Cindy. For `auth_required`, authenticate in a terminal with
`herdr machine reconnect <id>`. For `host_key`, verify the host key before reconnecting.
There is no automatic retry. Windows remote servers have a
[known upstream issue](https://github.com/herdrdev/herdr/issues/5128).

Concurrent snapshot requests share one command per machine. Remote commands
time out after 30 seconds. Oversized snapshots omit rows and oversized reads
keep the tail, both marked `truncated: true`. Narrow the workspace or request
fewer lines. CLI output over 8 MiB fails with `MACHINE_OUTPUT_LIMIT`.

## What it does

- **Tools** — the agent can read Herdr state, read pane output, prompt agents,
  send keys, wait for states, manage workspaces/tabs/panes/worktrees, show
  Herdr toasts, and call any raw Herdr socket method. For tmux it can list
  sessions and panes, read a pane's screen (visible or the last N lines of
  scrollback), and send literal text or named keys.
- **Panel** — a live list of workspaces, panes and agent states on the right
  side; click a pane to read its output and type back into it. A Herdr / tmux
  switcher in the toolbar shows tmux sessions and panes the same way.
- **Event bridge** — subscribes to Herdr events; blocked/done transitions raise a
  Cindy toast and an unread badge, and ask the host scheduler to run a Cindy
  automation once, so Cindy stops polling. The plugin never holds or posts to a
  webhook address; the host does the delivery. The subscription is rebuilt when
  panes are created or closed and reconnects on its own after Herdr restarts.

## Limits

- Long waits (`herdr_wait`, `herdr_prompt` with `wait_until`) run in bounded
  segments under one `timeout_ms` budget and fail when that budget runs out.
- `tmux_send` with `keys` accepts key names only (`"Enter"`, `"C-c"`); values
  containing separators or starting with `-` are rejected, so a key press can
  never turn into another tmux command.
- The panel follows the Cindy host language and falls back to English.

## Requirements

- For local Herdr operations, Herdr 0.9.5 or newer running on the same machine.
- The Herdr socket under the user config directory (`%APPDATA%\herdr\herdr.sock` on
  Windows, `~/.config/herdr/herdr.sock` on Unix), or the path given by
  `HERDR_SOCKET_PATH`. On Windows the plugin connects to Herdr's named pipe
  automatically; the socket path is only the marker file.
- tmux on the machine's `PATH` for the tmux half. If tmux is missing the tools
  return `available: false` with a hint instead of failing, and the panel says
  so — nothing else breaks.

## Setup

Install the plugin, then ask the agent to look at what Herdr is running now. To
let Cindy react to terminal events without polling, call the
herdr_automation_setup tool once; it creates an automation that only runs when
Herdr reports a blocked or done agent, and returns its id. The automation never
runs on a timer.

## Privacy

The bundled Node worker runs as your user. Local operations use the Herdr
socket and tmux. Only an explicit remote status or screen request runs
`herdr --machine <id>` to connect over SSH using Herdr and OpenSSH settings.
The plugin does not store credentials or poll remote machines. The discovery
tool omits SSH targets. Status and terminal output returned to Cindy can
contain sensitive paths and text. Local automation uses the Cindy host scheduler.

## Third-party marks

The panel shows official agent logos to identify which agent runs in a pane: Claude (`assets/agents/claude.svg`, Anthropic, PBC), Codex (`assets/agents/codex.svg`, OpenAI, Inc.) and Cursor (`assets/agents/cursor.png`, Anysphere, Inc.). The marks are used unmodified, only to identify the corresponding agent (nominative use); they remain the property of their owners. They are also registered in the repository's `herdr/THIRD-PARTY-MARKS.md`.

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
remote query without its selector. Writes, raw RPC, waits and all tmux operations remain local. Use the separate
community plugin herdr-bridge for remote input or machine management.

Remote queries require a compatible Herdr CLI on PATH and a running server for
the saved session. Check noninteractive SSH access first. The worker does not
request full environment inheritance, so an SSH agent available in your shell
may be unavailable in Cindy. For `auth_required`, authenticate in a terminal with
`herdr machine reconnect <id>`. For `host_key`, verify the host key before reconnecting.
Authentication and host-key failures need your attention; do not disable SSH host-key checking.
Windows remote servers are not a supported test target (upstream issues
[#5128](https://github.com/herdrdev/herdr/issues/5128) and [#6122](https://github.com/herdrdev/herdr/issues/6122)).

Concurrent snapshot requests share one command per machine. Remote commands
time out after 30 seconds. Oversized snapshots omit rows and oversized reads
keep the tail, both marked `truncated: true`. Narrow the workspace or request
fewer lines. CLI output over 8 MiB fails with `MACHINE_OUTPUT_LIMIT`.

## Use the machine panel

The Herdr tab shows **This computer** first. Each saved machine has its own
group. Refresh a single machine to fetch its current snapshot; listing groups
does not connect to all of them. Open a remote pane to read its screen. Remote
panes are labeled **read-only** and have no input box or send shortcut. Switching
to the tmux tab shows only local tmux sessions.

Use **Notifications** in a group to start or stop watching that machine.
**Refresh watched machines** refreshes only those you opted in to. An offline
group may show its last successful snapshot with a stale-data notice; use
**Diagnostics** in that group, not a similarly named local pane. Panel refresh
and the last background notification check can be different observations.

For watched machines, the panel can reuse an in-memory worker snapshot without
opening another SSH connection. This cache contains selected workspace, pane and
agent metadata (no screen contents, working directories or terminal titles),
expires after five minutes, and is limited to 128 KiB per machine. The displayed
update time is the actual snapshot observation time, not the time it was retrieved
from the cache. The panel itself may still display an older snapshot when offline.

## Remote notifications and automations

Remote monitoring is off by default. Enabling notifications for one saved
profile lets the worker read snapshots of that machine and session in the
background. The first successful snapshot is a baseline, not an alert about
everything already blocked or done. New blocked states and observed completions
then appear as Cindy notifications. A slow or offline machine backs off.
Polling can miss short-lived states; reconnecting does not replay a complete history.

Ask Cindy to read recent changes with `herdr_remote_changes`. It returns a
list of up to 128 status summaries from the last hour for currently watched
machines, not screen contents. Turning notifications off removes that machine’s summaries and stops
watching. After a worker restart or a profile rebind, enable the machine again.

Call `herdr_automation_setup` with `{"scope":"remote"}` and omit `prompt`. Then authorize each machine in the panel. The remote task uses a fixed read-only prompt, its own binding and a separate throttle. It leaves local subscriptions unchanged. After upgrading, configure the remote task explicitly. The previous shared task stays local. Omitting `scope` selects local setup. Changing the bound local task name requires explicit approval and `replaceLocal=true`. Enabling notifications alone creates no schedule. Treat remote labels and output as untrusted data.

Turning off notifications revokes the watch. Stale panels must reload the current settings. If discovery fails, stop an existing watch or click **Stop all remote watches**. For working agents, polling waits at least 5 seconds with a visible Herdr panel and 15 seconds in the background. Idle and live reconciliation wait at least 60 seconds. Slow responses increase the delay. A lost panel exit signal expires after 35 seconds.

## Optional real-time events

First enable **Notifications** for the saved machine, then **Real-time events**
in the same group. This is a separate opt-in. With a compatible server, the
worker uses a read-only SSH event stream to prompt earlier snapshot checks.
A live connection is not an event archive: notifications still depend on what
a snapshot can confirm. Turn real-time events off to keep snapshot polling;
turn notifications off to stop both.

The bridge uses local Linux/macOS OpenSSH and a simple saved host or SSH alias
(optionally `user@host`) and session name. It calls only Herdr at the POSIX
install location `$HOME/.local/bin/herdr` on the remote. The fixed capability
check must return exactly `herdr-api-bridge-v1`. A different path, unsupported
target or incompatible protocol leaves the machine on snapshot polling when
that is available. There is no remote path search or command prompt. A normal
disconnect can be retried; authentication and host-key errors pause monitoring
instead. Resolve the cause in your own terminal and explicitly retry.

## What it does

- **Tools** — the agent can read Herdr state, read pane output, prompt agents,
  send keys, wait for states, manage workspaces/tabs/panes/worktrees, show
  Herdr toasts, and call any raw Herdr socket method. For tmux it can list
  sessions and panes, read a pane's screen (visible or the last N lines of
  scrollback), and send literal text or named keys.
- **Panel** — inspect workspaces, panes and agent states on the right. Only
  local Herdr or tmux panes accept input; saved machines are listed separately.
- **Local event bridge** — subscribes to local Herdr events; blocked/done transitions raise a
  Cindy toast and an unread badge, and ask the host scheduler to run a Cindy
  automation once, so Cindy stops polling. The plugin never holds or posts to a
  webhook address; the host does the delivery. The subscription is rebuilt when
  panes are created or closed and reconnects on its own after Herdr restarts.

## Limits

- Write tools operate locally. Omit `machine` or set it to `"local"`.
  They reject other values with `MACHINE_NOT_SUPPORTED` before sending a local request.
- Set `workspace_id` on `herdr_state` to limit the results to that workspace and
  its tabs, panes and agents. An unknown ID returns empty lists. Omit the ID for all workspaces.
- After reconnecting, the plugin checks each pane and reports any new blocked
  or done state still present. It cannot recover states that came and went
  while disconnected.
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
let Cindy react to local terminal events, call the
herdr_automation_setup tool once; it creates an automation that only runs when
Herdr reports a blocked or done agent, and returns its id. The automation never
runs on a timer.

## Privacy

The bundled Node worker runs as your user. Local operations use the Herdr
socket and tmux. Discovery reads saved profiles without opening SSH. An explicit
status or screen request, or a per-machine notification grant, allows read-only
access using the existing Herdr and OpenSSH configuration. The plugin does
not store SSH credentials, accept arbitrary destinations or send remote input.
The machine list omits SSH targets. Notifications and change summaries contain
identifiers and state, not terminal contents. Labels, paths and output you
explicitly request can be sensitive. Automations use the Cindy host scheduler.

## Third-party marks

The panel shows official agent logos to identify which agent runs in a pane: Claude (`assets/agents/claude.svg`, Anthropic, PBC), Codex (`assets/agents/codex.svg`, OpenAI, Inc.) and Cursor (`assets/agents/cursor.png`, Anysphere, Inc.). The marks are used unmodified, only to identify the corresponding agent (nominative use); they remain the property of their owners. They are also registered in the repository's `herdr/THIRD-PARTY-MARKS.md`.

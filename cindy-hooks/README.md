# Cindy Hooks · Global Event Notifications

Use a local script to light an indicator when a task needs input, send a desktop notification, or keep a log of tool activity. Cindy Hooks delivers the task and engine events that Cindy Desktop observes on Windows, macOS, and Linux. Delivery is **async / observe-only**. The agent keeps running if a script is slow, times out, or fails. Exit codes report delivery status, and command output is discarded. The engine’s native hooks and Cindy’s host policies handle approvals and request changes.

## Get started

Enable the plugin, open its panel, and switch to a conversation in Cindy. The panel shows the selected conversation, recent events, and delivery status. If the default `hooks.json` is missing, the bundled receiver records task state without any setup.

To run your own commands, enter the path to a local `hooks.json` or choose its containing folder, then save. The panel checks the file before saving. Changes to the file take effect on the next delivery. Use a file you trust, since its commands run with your desktop user’s permissions.

| Desktop | Default configuration file |
| --- | --- |
| Windows | `%USERPROFILE%\.cindy-hooks\hooks.json` |
| macOS / Linux | `~/.cindy-hooks/hooks.json` |

## Log an event

With Node.js installed, save this as `hooks.json` in a writable local folder. If Cindy cannot find `node`, put the full path to the Node executable in `command`.

```json
{
  "hooks": {
    "HarnessEvent": [
      { "hooks": [{ "type": "command", "command": "node", "args": ["log.cjs"] }] }
    ]
  }
}
```

Save this as `log.cjs` beside it. After you save the configuration in the panel and switch conversations, look for `did-session-switched` in `events.log` in the same folder.

```javascript
const fs = require('node:fs');
const event = JSON.parse(fs.readFileSync(0, 'utf8'));
fs.appendFileSync('events.log', event.hostEvent + '\n');
```

A command receives one UTF-8 JSON object on standard input for each delivery. Subscribe to `HarnessEvent` for events Cindy observes from Codex, Claude Code, or Pi, `TaskStateChanged` for task updates, or `SelectedSessionChanged` when the active conversation in Cindy changes.

## When delivery pauses after an upgrade

If the built-in receiver’s `state.json` is damaged before a trusted counter ledger exists, the panel continues sampling. When all task and selection commands use the original published v1 receiver, the plugin can resume from its validated `receiver-state.json` if it records both a positive task revision and a positive selection sequence. On the first recovery each saved turn must be identifiable by its generation number or start timestamp. An opaque turn ID alone cannot distinguish a replay from a new turn. In packaged Cindy, automatic recovery recognizes the external Node.js installation at a standard system location, including `Program Files\nodejs` on Windows, Homebrew or `/usr/local/bin/node` on macOS, and `/usr/bin/node` or `/usr/local/bin/node` on Linux. A command wrapper or an unrecognized installation leaves delivery paused. Those counters apply only to that receiver. Switching to a mixed or custom registration pauses delivery until a baseline covering all receivers is available. If either counter or its supporting history is missing at recovery, commands remain paused. While delivery is paused, the status reports `observation-only` and `COUNTER_RECEIVER_CORRUPT`. WebView counters can lag behind receivers, so the plugin cannot use them alone to resume delivery safely. It preserves the damaged bytes in `state.json.pre-ledger-corrupt`.

Restore only a backup from this installation that covers the highest task revisions, selection sequence and turn history already seen by **every receiver**, including custom commands. If you cannot verify that history, leave delivery paused. The plugin resumes automatically when it finds a trusted `producer-counters.json` with positive values for both `revisionHigh` and `selectionSeq`. If you restore only `state.json`, select **Confirm restored state and reload** after you verify it.

After recovery, delivery resumes with snapshots of current state. Events observed during the pause are never replayed as commands.

The state directory is `%LOCALAPPDATA%\Cindy-Hooks` on Windows, `~/Library/Application Support/Cindy-Hooks` on macOS, and `$XDG_STATE_HOME/cindy-hooks` on Linux (default `~/.local/state/cindy-hooks`).

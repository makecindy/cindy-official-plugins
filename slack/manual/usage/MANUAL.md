# Slack Plugin Usage Manual

## Multi-Workspace Selection

- Call `slack_accounts` first when the user has multiple connected workspaces or mentions a specific workspace by name.
- Pass the returned `account` ID explicitly on subsequent tool calls whenever more than one workspace is connected.
- If a workspace is marked `expired`, ask the user to reconnect in **Plugins → Slack** (or via `connect_account`).
- Connecting Slack in this plugin is completely independent of **Settings → IM bots → Slack**: multiple computers can use this plugin concurrently without taking over Bot message reception.

## Opening Slack Links Directly

- When the user pastes a link such as `https://<workspace>.slack.com/archives/C01234567/p1700000000123456?thread_ts=1700000000.000100`, call `slack_open_url` directly.
- `slack_open_url` extracts `channel_id`, message `ts`, and optional `thread_ts`, then fetches the message, thread replies, channel metadata, and author display names in one call.

## Search Modifiers (`slack_search`)

Slack's `search.messages` and `search.files` support native query filters:
- `in:#channel-name` or `in:<@U12345>` — restrict to a channel or DM
- `from:@username` or `from:<@U12345>` — filter by author
- `after:YYYY-MM-DD`, `before:YYYY-MM-DD`, `on:YYYY-MM-DD` — date range
- `has:link`, `has:pin`, `has::thumbsup:` — presence modifiers
- `is:thread`, `is:saved` — message flags

## Viewing Images & Transferring Files

- **View an image inline**: call `slack_files` with `action: "view_image"` and `file_id` (or `url_private`). The Host fetches bytes from `files.slack.com` and deposits the image into Cindy media storage, returning a `cindy-media://` URL that can be displayed or inspected directly.
- **Download any attachment**: pass the local destination directory via `ghost_call`'s top-level `save_dir` parameter, and call `slack_files` with `action: "download"` and `file_id`.
- **Upload a local file**: pass the single local file's absolute path via `ghost_call`'s top-level `dir` parameter, and call `slack_upload_file` with `channel_id` (and optional `thread_ts`, `title`, `initial_comment`).

## Write Safety & Three-State Execution Outcomes

All state-changing calls (`slack_send_message`, `slack_react` with `add`/`remove`, `slack_upload_file`) MUST only be invoked with explicit user intent.

Every write response reports `execution`:
- `"executed"`: Slack confirmed the mutation succeeded.
- `"not_executed"`: The request failed before reaching Slack or Slack explicitly rejected it (safe to fix inputs and retry if the user still wants it).
- `"unknown"` (accompanied by `retry_prohibited: true`): Network/timeout/ambiguous response occurred after the write may have reached Slack. **Never retry automatically.** First inspect `slack_history` / `slack_files` / `slack_react(action="get")` to check whether the side effect already happened.

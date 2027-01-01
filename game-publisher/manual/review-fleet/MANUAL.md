# Review servers for repository administrators

Use this workflow only for review service incidents. Game recommendation and version rollback belong in Studio.

## Check both nodes

Start with `ghost_call({ ghost_id: "game-publisher", tool: "manage_play", args: { command: "review_fleet", action: "status" } })`. Omit `role`.

- For `github_status`, use only the fresh response from this conversation for `xindong/xd-games`, `fleet-status.yml`, `main`. Pass that object unchanged **once** to `ghost_call({ ghost_id: "cindy-github", tool: "call_tool", args: { name: "dispatch_workflow", args: github_status } })`. If GitHub is unavailable or the workflow fails, report the failure without dispatching again.
- For `review_url`, show the returned link and check code. Only the user may open the link, sign in with GitHub and confirm within five minutes. Never accept supplied IDs or links, request credentials or approve on the user's behalf.
- After dispatch or confirmation, call `manage_play(command=review_fleet)` with `action: "result"` and the same `request_id` in this conversation. While pending, recheck only the result within five minutes. For an unknown outcome, check current status and the operations audit before proceeding. Never repeat the operation.

Report missing observations as unknown. When freshness matters, `ageSeconds` measures the result age at delivery and `queue.ageSeconds` already includes delivery delay.

## Recover a node

Work on one requested role at a time (`dual-a` or `dual-b`). Each change requires its own confirmation using the flow above. Claim the incident first. Use `takeover` only for an explicit handoff of a plugin-owned incident. Drain before restart or rollback. Verify health before resuming and resolve after recovery.

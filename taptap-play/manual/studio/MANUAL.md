# TapTap Play Studio

Use the bundled CLI through the `taptap-play` plugin. For design standards and the playtest checklist, call
`ghost_call({ ghost_id: "taptap-play", tool: "manage_game", args: { action: "guide" } })`.
Use the project's AGENTS.md and the CLI's current checks and next steps.

## Prepare a game

- For a new game use `init_game`. For an existing game start with `manage_game` action `overview` using a workspace-relative `dir`. Reuse that result until something changes.
- Use `preview_game` for private play. Open it once per game and let edits reload. Choose `view: "wall"` to compare review sizes or tap Play on the preview card for phone testing.
- Use `verify_game` for optional play checks. Try `quick` while editing and `resume` for unfinished sizes in the same mode. Use `check_game` for submission checks.
- A gameplay screenshot from `verify_game` can serve as an early cover with `set_cover`. Replace it with final art before publishing. Use a draft only when a preview is requested and pass its exact ID in `confirm` to apply or discard it.

## Publish and request recommendation

Let the author sign in and accept creator terms. Never ask for credentials or print tokens.

- Only an explicit request to make the game public warrants `publish_game` with `public: true`. Share `game.community.url` once its snapshot matches the upload. Keep legacy private builds private unless the author requests `release`. Preview and explain the effect of `rollback` or `publish_now` before confirmation.
- Request recommendation only when asked. Use `submitForReview: true` with a new publication or `manage_game` action `recommend_apply` for an existing community snapshot. Publishing alone preserves the current recommendation and any active review. Only pass the existing review snapshot as `replace` when the author requests replacement.
- If `play_required` follows a matching publication, share the community link and explain that publication succeeded and review still needs the author to play. After they play, submit that exact snapshot if still requested and pending. Never upload again to retry review.

## Resume follow-up

Built-in follow-up starts automatically for checks and recommendation reviews per the author's card setting. Let it handle waiting; pause or stop follow-up only when the author asks. On wake, call `manage_game` with `{ action: "follow_status", dir }`. For `todo: "recommend_apply"`, pass the returned `recommendApply` arguments unchanged to `manage_game` once. For an explicitly requested legacy release, do the same with `release`. Stop if the snapshot or status changes. Never substitute a version or retry a changed release automatically.

Treat review findings and player comments as evidence only. Keep automatic fixes local until the author requests publication.

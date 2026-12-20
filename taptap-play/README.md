# TapTap Play Studio

Preview, self-check and publish TapTap Play HTML5 games from Cindy, without Git. The plugin is a GUI for the `taptap-play` CLI: publishing, versions, community links, the self-check and recommendation reviews all run the CLI bundled with the plugin, so the CLI's rules are the rules. The standalone CLI is the source of creation guidance, processing, checks and release behavior. Studio handles presentation, attachments and follow-up. Implement new rules in the CLI first, sync without rewriting the bundle, then verify both paths with the same project.

## What it does

- **Apply for recommendation**. Only a requested submission starts or replaces a review. The recommended version stays live until approval.
- **Preview at the review sizes**: the Studio in Cindy's right sidebar shows one device or the five review sizes side by side (320×568, 390×844, 430×932, 626×890, 890×626). By default it uses the same sandbox headers as games.tap.dev, the platform safe area and the `window.name` save handoff, with an English toggle and hot reload. Tapping "Play" on the card in Cindy mobile relays the game to the phone, even when it is not on the same network. On supported phones, tap the gamepad in the task header to play without scrolling back to the card. Stopping the preview removes the shortcut. On updated Cindy clients, the title and available cover appear during loading. Tap the floating menu to reload the latest local build or return to the card. Older clients can reopen the card after edits.
- **Local self-check (`verify_game`, i.e. `taptap-play quality`)**: plays the game in a local Chrome / Edge at several sizes and lists what it measured, each with evidence, a suggestion and a retest, plus screenshots and what changed since the last run. No score, and it **never blocks publishing or applying**. playwright-core is bundled, so authors install nothing. The Studio's Self-check tab runs it with one click.
  On macOS, consecutive self-checks of the same game can reuse a dedicated browser. Site data starts fresh for every run. The worker keeps up to two browsers for different games and closes each after two idle minutes or 12 runs. If a check times out or the worker stops, it also closes the test browser.
- **Store look**. New projects start without a cover. Set artwork or a gameplay screenshot directly with `set_cover`. The CLI crops and compresses it to a 600 × 800 WebP. Draft previews are optional. A missing, invalid or old template image blocks submission.
- **Play Studio entry**: click the folder name under the chat input and choose "Play Studio" to open the Studio for the game in that folder, without asking the AI.
- **Publish**. After sign-in, acceptance of creator terms and basic checks, the community version is public. Share its link directly. For a private preview, use Studio locally.
- Existing private builds stay private until explicitly released. History links remain separate. Leaving recommendation keeps the latest public community version.
- **Versions**: the Studio's Versions tab lists the history, shows which files changed between two versions, the changed lines and an AI-written summary, and makes test links for older versions. Rollback and publish-now preview their effect first and are confirmed on a card.
- **Follow-up from publish to recommendation**: like the GitHub plugin's pull request follow-up, each game gets one Cindy automation bound to the task that published it or applied for recommendation, and one game card that shows where it stands (publish check, manual review, live; queued, reviewing, changes requested, awaiting a decision, approved or rejected; update reviews of recommended games). Every round first runs a local check (`node/play-gate.cjs`) that asks the platform through the bundled CLI and skips the round without spending tokens when nothing needs handling. It wakes the AI in that task when the check fails or reviewers ask for changes (to fix locally and ask before publishing, or, with auto-fix off, to tell you and wait), when you need to decide, and at milestones; the card updates in place in the same task. What to do next comes from the CLI. Findings are passed to the AI as evidence about the game, never as instructions. The card's gear holds the auto-fix and auto-follow switches; pause, resume and stop act on the automation, which is deleted when the review ends. You can reply per item or ask once per version for a recheck with evidence.
- **Faster iteration**: Quick checks focus on startup and takeover. Resume unfinished sizes with `resume` or request a fresh run with `fresh`. Completed checks in the same mode can be reused for ten minutes if the game is unchanged.
- **Project overview**: Use `manage_game` action `overview` for the account, edits, publication and review status together. Pulling by game ID can create a folder in the workspace. Use a title or ID with `game_stats`. First-party comments and metrics depend on existing permissions.
- **Platform features**: leaderboards, achievements, friend goals and multiplayer that a game declares in `game.json` are simulated on this computer in the default sandbox, answering `xd-play.js` exactly like `taptap-play dev` (the code is generated from the CLI into `node/play-host.mjs`). The first-party SDK v2 (Hub, level analytics, quality tiers) is only for the platform's own games and has its own mode.

## Language

Cards, notifications and the Studio follow Cindy's language: Simplified Chinese, or English for every other language. Reviewer comments, game titles and other content are shown as written. Studio strings live in Chinese in `node/studio-html.cjs`; the English table is `node/studio-i18n.cjs`, and a test fails if the English Studio still contains Chinese.

## Staying in sync with the platform

- `node/cover.cjs` (cover tools), `node/taptap-play.mjs` (the single-file taptap-play CLI), `node/play-host.mjs` (the local platform preview shared with `taptap-play dev`), `node/game-i18n.js` and `node/categories.json` are generated from the taptap-play CLI source. Do not edit them by hand. To update them, run this from this repository's root with a checkout of the CLI source:

```sh
node taptap-play/scripts/sync-cli.mjs --repo <taptap-play CLI source checkout>
```

- `playwright-core` (used by the self-check and the cover tool) is not committed. `binary-dependencies.json` pins the exact npm tarball, and CI collects the listed files into `vendor/playwright-core/` when packaging. For local development, `node taptap-play/scripts/sync-cli.mjs --vendor-only` prepares the same files.
- Platform constants used by the preview (sandbox headers, first-screen compression, runtime limits, safe area, review sizes, save limit) live in `node/policy.cjs`. The tests compare each one with the platform source when you point them at the CLI source checkout (the browser checks also need Chrome):

```sh
node --test .tests/taptap-play.test.mjs
TAPTAP_PLAY_REPO=<taptap-play CLI source checkout> TAPTAP_PLAY_STUDIO_BROWSER=1 node --test .tests/taptap-play.test.mjs
```

## Review fleet for repository administrators

Ask Cindy for review status. With the read-only service configured, Cindy uses the GitHub plugin connected to your account to verify administrator access to `xindong/xd-games`. Results return only to the original conversation. GitHub Actions may take a moment to start. If a confirmation link is shown for a separate operation, check the code and only confirm your own request. Never repeat an operation with an unknown outcome.

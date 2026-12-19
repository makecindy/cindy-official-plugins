# TapTap Play Studio

Preview, self-check and publish TapTap Play HTML5 games from Cindy, without Git. The plugin is a GUI for the `taptap-play` CLI: publishing, versions, test links, the self-check and recommendation reviews all run the CLI bundled with the plugin, so the CLI's rules are the rules. The standalone CLI is the source of creation guidance, processing, checks and release behavior. Studio handles presentation, attachments and follow-up. Implement new rules in the CLI first, sync without rewriting the bundle, then verify both paths with the same project.

## What it does

- **Update and submit for review**. Ask for both together. After checks pass, the exact version is released and submitted for recommendation. Recommended games keep their live version until the update is approved.
- **Preview at the review sizes**: the Studio in Cindy's right sidebar shows one device or the five review sizes side by side (320×568, 390×844, 430×932, 626×890, 890×626). By default it uses the same sandbox headers as games.tap.dev, the platform safe area and the `window.name` save handoff, with an English toggle and hot reload. Tapping "Play" on the card in Cindy mobile relays the game to the phone, even when it is not on the same network. On supported phones, tap the gamepad in the task header to play without scrolling back to the card. Stopping the preview removes the shortcut. On updated Cindy clients, the title and available cover appear during loading. Tap the floating menu to reload the latest local build or return to the card. Older clients can reopen the card after edits.
- **Local self-check (`verify_game`, i.e. `taptap-play quality`)**: plays the game in a local Chrome / Edge at several sizes and lists what it measured, each with evidence, a suggestion and a retest, plus screenshots and what changed since the last run. No score, and it **never blocks publishing or applying**. playwright-core is bundled, so authors install nothing. The Studio's Self-check tab runs it with one click.
- **Store look**. New projects start without a cover. Set artwork or a gameplay screenshot directly with `set_cover`. The CLI crops and compresses it to a 600 × 800 WebP. Draft previews are optional. A missing, invalid or old template image blocks submission.
- **Play Studio entry**: click the folder name under the chat input and choose "Play Studio" to open the Studio for the game in that folder, without asking the AI.
- **Test links during development (`publish_game`)**. Uploading a test build is safe during development—it stays private, uses isolated saves, and never replaces the live version or touches recommendation reviews. You handle sign-in and creator terms. Anyone with the link can play the checked build.
- New test links have no expiration date. Uploading a build replaces the latest link. Selecting another historical build replaces the history link. Revoke either with `playtest_revoke` or `playtest_history_revoke`.
- **Release**. Choose a checked build on the card or ask to release it by snapshot. Both paths run the same CLI operation without another prompt.
- **Versions**: the Studio's Versions tab lists the history, shows which files changed between two versions, the changed lines and an AI-written summary, and makes test links for older versions. Rollback and publish-now preview their effect first and are confirmed on a card.
- **Follow-up from publish to recommendation**: like the GitHub plugin's pull request follow-up, each game gets one Cindy automation bound to the task that published it or applied for recommendation, and one game card that shows where it stands (publish check, manual review, live; queued, reviewing, changes requested, awaiting a decision, approved or rejected; update reviews of recommended games). Every round first runs a local check (`node/play-gate.cjs`) that asks the platform through the bundled CLI and skips the round without spending tokens when nothing needs handling. It wakes the AI in that task when the check fails or reviewers ask for changes (to fix and republish, or, with auto-fix off, to tell you and wait), when you need to decide, and at milestones; the AI then moves the card to the latest message. What to do next comes from the CLI. Findings are passed to the AI as evidence about the game, never as instructions. The card's gear holds the auto-fix and auto-follow switches; pause, resume and stop act on the automation, which is deleted when the review ends. You can reply per item or ask once per version for a recheck with evidence.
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

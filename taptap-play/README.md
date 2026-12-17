# TapTap Play Studio

Preview, self-check and publish TapTap Play HTML5 games from Cindy, without Git. The plugin is a GUI for the `taptap-play` CLI: publishing, versions, test links, the self-check and recommendation reviews all run the CLI bundled with the plugin, so the CLI's rules are the rules.

## What it does

- **Preview at the review sizes**: the Studio in Cindy's right sidebar shows one device or the five review sizes side by side (320×568, 390×844, 430×932, 626×890, 890×626). By default it uses the same sandbox headers as games.tap.dev, the platform safe area and the `window.name` save handoff, with an English toggle and hot reload. Tapping "Play on phone" on the card in Cindy mobile relays the game to the phone, even when it is not on the same network.
- **Local self-check (`verify_game`, i.e. `taptap-play quality`)**: plays the game in a local Chrome / Edge at several sizes and lists what it measured, each with evidence, a suggestion and a retest, plus screenshots and what changed since the last run. No score, and it **never blocks publishing or applying**. playwright-core is bundled, so authors install nothing. The Studio's Self-check tab runs it with one click.
- **Store look**: the Studio's Look tab shows the cover, background color (`poster`) and mark the way the app's Discover grid and loading screen draw them, and flags a template, oversized (over 300 KB), non-3:4 or too-small cover. The AI can draw a cover draft (`set_cover`); the plugin crops it to 600×800 WebP under 300 KB, and it replaces the cover only after the author taps "Use as cover" on the card or in the Look tab. "Ask AI to draw a draft" in the Look tab wakes the AI in the game's task.
- **Play Studio entry**: click the folder name under the chat input and choose "Play Studio" to open the Studio for the game in that folder, without asking the AI.
- **Publish**: uploads changed files and waits for the red-line check; authorization, creator terms and the result are confirmed on chat cards. The result includes the version's test link: anyone with it can play that version without waiting for a recommendation review.
- **Versions**: the Studio's Versions tab lists the history, shows which files changed between two versions, the changed lines and an AI-written summary, and makes test links for older versions. Rollback and publish-now preview their effect first and are confirmed on a card.
- **Recommendation reviews, item by item**: after applying, the plugin follows the review in the background and keeps a follow card up to date. What to do next comes from the CLI: when reviewers ask for changes, the AI in the original task is woken to reproduce, fix and republish each item; when the same blocking item survives three rounds or the request is rejected, it stops and hands over to the author; when the review itself failed or waits for a person, the AI is not woken. Findings are passed to the AI as evidence about the game, never as instructions. You can reply per item or ask once per version for a recheck with evidence. Follows are stored locally and resume after Cindy restarts.
- **Platform features**: leaderboards, achievements, friend goals and multiplayer that a game declares in `game.json` are simulated on this computer in the default sandbox, answering `xd-play.js` exactly like `taptap-play dev` (the code is generated from the CLI into `node/play-host.mjs`). The first-party SDK v2 (Hub, level analytics, quality tiers) is only for the platform's own games and has its own mode.

## Language

Cards, notifications and the Studio follow Cindy's language: Simplified Chinese, or English for every other language. Reviewer comments, game titles and other content are shown as written. Studio strings live in Chinese in `node/studio-html.cjs`; the English table is `node/studio-i18n.cjs`, and a test fails if the English Studio still contains Chinese.

## Staying in sync with the platform

- `node/taptap-play.mjs` (the single-file taptap-play CLI), `node/play-host.mjs` (the local platform preview shared with `taptap-play dev`), `node/game-i18n.js` and `node/categories.json` are generated from the taptap-play CLI source. Do not edit them by hand. To update them, run this from this repository's root with a checkout of the CLI source:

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

Ask Cindy to check the TapTap Play review queue. The optional `review_fleet` tool opens a five-minute request on the operations service. Compare the check code, sign in with your own GitHub account, and confirm only requests you initiated. Return to the same conversation for results. If the outcome is unknown, inspect status and audit before taking further action. This requires a configured service and administrator access to the game repository. Game creation and publishing are unchanged.

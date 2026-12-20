# TapTap Play Studio

Studio is the graphical interface to the official `taptap-play` CLI in Cindy. Type `/play` or open Play Studio from the folder menu below the chat box. The CLI comes with the plugin. You can work without Git.

## Working in Studio

- **Start a project.** Open a game folder or start from a Wish Board post. The overview shows the account, local changes, saved wish, publication and review status.
- **Play as you edit.** Compare review sizes side by side with live reload. Tap Play on the preview card to send the game to your phone, even on another network.
- **Inspect reports and covers.** Run a self-check with local Chrome or Edge, compare findings and screenshots, and try a cover from an attachment, screenshot or project image.
- **Share a game.** Sign in, confirm a wish reply, follow publication and copy the community link from cards. The Versions tab compares builds, opens playtests and previews rollbacks.
- **Stay up to date.** Review feedback on the game card and control automatic follow-up and local fixes. Look up comments and play data available to your account by title or game ID.

The CLI maintains the [creator and publishing guide](https://play.taptap.com/create/). Search the bundled guide offline in the Guide tab. Cindy reads it using `manage_game` with `guide`. It shares its source with the project's `AGENTS.md`. Studio displays the CLI's findings and next steps.

## Language

Cards, notifications and the Studio follow Cindy's language: Simplified Chinese, or English for every other language. Reviewer comments, game titles and other content are shown as written. Studio strings live in Chinese in `node/studio-html.cjs`; the English table is `node/studio-i18n.cjs`, and a test fails if the English Studio still contains Chinese.

## Staying in sync with the platform

- `node/policy.cjs` (preview policy), `node/cover.cjs` (cover tools), `node/taptap-play.mjs` (the single-file taptap-play CLI), `node/play-host.mjs` (the local platform preview shared with `taptap-play dev`), `node/game-i18n.js` and `node/categories.json` are generated from the taptap-play CLI source. Do not edit them by hand. To update them, run this from this repository's root with a checkout of the CLI source:

```sh
node taptap-play/scripts/sync-cli.mjs --repo <cli-source>
node taptap-play/scripts/sync-cli.mjs --repo <cli-source> --check
```

Use `--check` to compare all six files without writes or downloads. Change creator and publication rules in the CLI source.

- `playwright-core` (used by the self-check and the cover tool) is not committed. `binary-dependencies.json` pins the exact npm tarball, and CI collects the listed files into `vendor/playwright-core/` when packaging. For local development, `node taptap-play/scripts/sync-cli.mjs --vendor-only` prepares the same files.
- Platform constants used by the preview (sandbox headers, first-screen compression, runtime limits, safe area, review sizes, save limit) come from the CLI's `preview-policy.mjs`. The tests compare each one with the platform source when you point them at the CLI source checkout (the browser checks also need Chrome):

```sh
node --test .tests/taptap-play.test.mjs
TAPTAP_PLAY_REPO=<taptap-play CLI source checkout> TAPTAP_PLAY_STUDIO_BROWSER=1 node --test .tests/taptap-play.test.mjs
```

## Review fleet for repository administrators

Ask Cindy for review status. With the read-only service configured, Cindy uses the GitHub plugin connected to your account to verify administrator access to `xindong/xd-games`. Results return only to the original conversation. GitHub Actions may take a moment to start. If a confirmation link is shown for a separate operation, check the code and only confirm your own request. Never repeat an operation with an unknown outcome.

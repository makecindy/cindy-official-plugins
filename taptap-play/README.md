# TapTap Play Studio

Studio is the graphical interface to the official `taptap-play` CLI in Cindy. Type `/play` or open Play Studio from the folder menu below the chat box. The CLI comes with the plugin. You can work without Git.

## Working in Studio

- **Start a project.** Open a game folder or start from a Wish Board post. The overview shows the account, local changes, saved wish, publication and review status.
- **See it as players will.** The preview runs in the real App interface. It opens with the demo, a tap takes over, ✕ exits, and you can continue. Buttons, notch and safe area match phones, iPhone Duo, iPad and desktop.
- **Play as you edit.** Compare review sizes side by side with live reload. The sidebar opens by itself only the first time for each game in a task. Open it again from the preview card. On the latest Cindy, a preview pauses shortly after you switch to another tab and resumes when you return. Tap Play on the preview card to send the game to your phone, even on another network. Working from another computer? The preview card opens the same Studio there, with live reload. Both computers need a Cindy version that supports it; older versions keep the simplified page.
- **Revisit a checkpoint.** Register actions such as `window.xdPreview?.panel({ Retry: () => restartLevel() })` to show **Debug** during play. In desktop **Saves**, back up the progress reported by the game, clear it and restore it. Each project and runtime has its own backup in this browser at this preview address. Backups do not sync to phones or player accounts.
- **Inspect reports and covers.** Run a self-check with local Chrome or Edge, compare findings and screenshots, and try a cover from an attachment, screenshot or project image.
- **Share a game.** Sign in, confirm a wish reply, follow publication and copy the community link from cards. If you enabled creator terms confirmation when signing in, read updated terms on the card and select **Agree & publish**. Otherwise confirm at the top of [My community games](https://play.taptap.com/works) with the publishing account and select **Continue publishing**. The Versions tab compares builds, opens playtests and previews rollbacks.
- **Stay up to date.** The game card shows the cover for the version on the card, even after you change the local files, along with progress through publishing, applying for recommendation, or update review. Review feedback on the card and control automatic follow-up and local fixes. When a review waits for answers to its suggestions, AI drafts them and sends nothing until you confirm. Look up comments and play data available to your account by title or game ID, split by browser or app and by phone or computer.

Publishing alone keeps the original version under review. To update an open request, ask Cindy to “publish this fix and resubmit it for review.” If the fix is already public, ask to switch the review to that version without uploading it again. Automatic fixes stay local until you approve publication.

The CLI maintains the [creator and publishing guide](https://play.taptap.com/create/). Search the bundled guide offline in the Guide tab. Cindy reads it using `manage_game` with `guide`. It shares its source with the project's `AGENTS.md`. Studio displays the CLI's findings and next steps.

## From a wish to a player reply

Ask Cindy to start from an original Wish Board post, or save its ID in an unpublished project. Saving a source does not authorize a public action. If your game is live, ask Cindy to check the original post, the linked game and your own comments. You can associate a game without republishing. When you have already shared the game, reuse that comment to avoid a duplicate.

For a link-only reply, describe one feature you actually played. Studio previews a first-version note in the player's language with the live link and an invitation to leave feedback in the game's comments. If you already wrote a reply, you can send just the invitation. Check the game, account, original post and exact wording on the card. Only your approval sends it. Cancel to revise. If a result is uncertain, check the original post again before taking any further action.

[Wish Board instructions in four languages](manual/studio/MANUAL.md) cover the `manage_game` actions `wishes_check`, `wishes_link` and `wishes_comment`. They use the existing bundled CLI and require no installation or extra server. An outdated CLI needs a Studio update. To replay the simulated workflow locally, run `node --test --test-name-pattern="Wish Studio" .tests/taptap-play.test.mjs` at the repository root.

## Answering players

Ask Cindy which comments on your games still need a reply. It lists them across all your games or for one, and drafts an answer in the player's language. You can also have it write an update note for the game page, which notifies players who saved the game at most once a day. Each card shows the player's comment, the exact text and your account. Nothing is sent until you tap it. The first time, allow access to comments on your own games from the card.

## Language

Wish, comment, authorization and creator agreement cards support Simplified Chinese, English, Japanese and Korean. The Studio preview and remaining cards use Simplified Chinese or English. Reviewer comments, game titles and other content are shown as written. Studio strings live in Chinese in `node/studio-html.cjs`; the English table is `node/studio-i18n.cjs`, and a test fails if the English Studio still contains Chinese.

## Staying in sync with the platform

- `node/app-shell.cjs` downloads the App interface from `https://play.taptap.com/create/app-preview-v1.json`, keeps a copy beside the Studio state and checks for updates in the background. The preview therefore follows the App without a plugin release. Only this public file is fetched, and nothing about the game is sent. Until a copy exists, Studio shows the simplified interface in `node/mock-sdk.cjs` and says so. Set `TAPTAP_PLAY_APP_SHELL_URL` to try a local build.
- `node/worker.cjs` saves the cover for the game card when you publish. If the local files no longer match the version on the card, it reads that version's public `game.json` and cover from `https://games.tap.dev/<game>/<snapshot>/` without signing in. If only the cover is unavailable, the card uses that version's color and emoji.
- `node/policy.cjs` (preview policy), `node/cover.cjs` (cover tools), `node/taptap-play.mjs` (the single-file taptap-play CLI), `node/play-host.mjs` (the local platform preview shared with `taptap-play dev`), `node/game-i18n.js` and `node/categories.json` are generated from the taptap-play CLI source. Do not edit them by hand. To update them, run this from this repository's root with a checkout of the CLI source:

```sh
node taptap-play/scripts/sync-cli.mjs --repo <cli-source>
node taptap-play/scripts/sync-cli.mjs --repo <cli-source> --check
```

Use `--check` to compare all six files without writes or downloads. Change creator and publication rules in the CLI source.

- On macOS the self-check runs in a Chrome that the plugin keeps open. Chrome only accepts the CLI's switches at launch, so `chromeArgs` in `node/quality-browser.cjs` must list exactly the ones the CLI asks for. The tests fail after a sync if they differ. Update the list, and keep the comparison strict.
- `playwright-core` (used by the self-check and the cover tool) is not committed. `binary-dependencies.json` pins the exact npm tarball, and CI collects the listed files into `vendor/playwright-core/` when packaging. For local development, `node taptap-play/scripts/sync-cli.mjs --vendor-only` prepares the same files.
- Platform constants used by the preview (sandbox headers, first-screen compression, runtime limits, safe area, review sizes, save limit) come from the CLI's `preview-policy.mjs`. The tests compare each one with the platform source when you point them at the CLI source checkout (the browser checks also need Chrome):

```sh
node --test .tests/taptap-play.test.mjs
TAPTAP_PLAY_REPO=<taptap-play CLI source checkout> TAPTAP_PLAY_STUDIO_BROWSER=1 node --test .tests/taptap-play.test.mjs
```

## Review fleet for repository administrators

Ask Cindy for review status. With the read-only service configured, Cindy uses the GitHub plugin connected to your account to verify administrator access to `xindong/xd-games`. Results return only to the original conversation. GitHub Actions may take a moment to start. If a confirmation link is shown for a separate operation, check the code and only confirm your own request. Never repeat an operation with an unknown outcome.

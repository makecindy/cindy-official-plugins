# Game Publishing Studio (游戏发行台)

Playtest, adapt, package, and publish HTML5 web games to **Bilibili Toy**, **TapTap Play**, **Xiaohongshu MiniTool**, **Douyin Xiaozhan**, and **itch.io** directly inside Cindy—either from chat or from the side workbench—without mutating your original game files.

## Highlights

- **Play across devices.** The chat card and desktop workbench share the platform and preview mode within a task. Switch between five sizes on a phone or compare them side by side on a wide screen. Stop revokes the task’s mobile preview links.

- **Isolated per-platform variants**: `start_platform_edit` / `save_platform_edit` maintain separate overlays per platform (`bilibili`, `taptap`, `xiaohongshu`, `douyin`, `itch`) and automatically merge upstream updates from your original game while flagging conflicts.
- **Multi-platform preview & runtime smoke checks**: Preview games across realistic Bilibili (normal / immersive / video-split), TapTap Play (real App shell + demo takeover telemetry), Xiaohongshu (capsule / legacy / creator / half-screen), Douyin Xiaozhan (Feed / Detail dual-scene + `dy.*` mock SDK), and itch.io HTML5 viewports, including side-by-side comparison, 5-screen multi-device preview, and LAN mobile preview. Run `verify_runtime` against the built-in preview server (with platform CSP, safe areas, and SDK shims) to inspect blank screens, console/page errors, 404 assets, CSP blocks, and safe-area overlaps.
- **In-session end-to-end publishing & artwork binding**: Run `check_game`, `verify_runtime`, `set_platform_material`, `build_platform_package`, `export_platform_package`, and `publish_game` directly in chat with explicit per-call confirmation, receipts, preview/live links, and work IDs.
- **Light-default theme & 4-locale UI**: The workbench defaults to a bright porcelain light theme tinted per platform, with a Light / Dark / Follow-Host toggle and host-driven localization across `zh-CN`, `en`, `ja`, and `ko`.
- **Chat release cards**. In a writable task, ask for your game's release progress or choose a platform in the playtest card. The release card shows the available cover, work or task ID, recorded version, completed steps and available actions. The gear opens recent receipts and shortcuts to the existing settings, checks and full history on desktop. Local checks and platform preflight results are shown separately. Signed-in Bilibili and Douyin creators can refresh cloud progress. Xiaohongshu and itch.io keep their existing release forms.
- **Official CLI integration**:
  - **TapTap Play**: Bundled `taptap-play` CLI + `playwright-core` (collected via `binary-dependencies.json` into `vendor/playwright-core/` at package time) for official checks, self-check reports, public publishing (`--public`) with optional featured review submission (`submitForReview` / `--submit-review`), playtests, and analytics.
  - **Bilibili Toy**: Integrates with the official `toy` CLI for preview links, review submission, whitelist checks (`TOY_AUTH_DENIED`), and daily analytics, plus local ZIP export.
  - **Xiaohongshu MiniTool**: Extracts inline scripts, enforces offline/CSP/classic-script checks, supports local ZIP export, and integrates with the official `redminitool` CLI (per-project `cwd` & `agent-management` status detection, plus graceful fallback on the Windows `fchmod` compatibility issue).
  - **Douyin Xiaozhan**: Enforces offline/zero-external-link and text-input checks, supports 9:16 portrait cover materials, local compliant ZIP export (< 50 MB), and integrates with the official `douyin-interact-bridge-cli` (`auth status --require-access`, `40380` whitelist detection, `check`, `upload`, and single-shot `publish`, while preserving `.douyin-interact-bridge-cli/state.json`).
- **Published TapTap Play games**. Open Publish → TapTap Play → Review or Versions. Compare the live, community and submitted versions, sync changes into the platform copy, inspect queue position, feedback and screenshots, reply or request a recheck. Submit a public community snapshot directly. Confirm the target before replacing a submission or rolling back. Player saves stay intact. Optional read-only monitoring checks every three minutes for up to 30 days and reports changes to the current task.
- **Analytics**. Overview and Data show only statistics and comments from the platform or reports you import. Choose a platform, project and date range under Data. These choices leave the publishing destination unchanged. Missing and unsettled values are shown separately from zero.

## Analytics sources and coverage

- [TapTap Play](https://play.taptap.com/create/) reports impressions, starts, return visits, sources, search, sharing, clients, levels, performance and comments. Existing publishing links take priority. First-party projects can also use the ID in `games/<id>/game.json`. Access to metrics and comments is checked separately.
- [Bilibili Toy](https://github.com/bilibili/toy/blob/main/skills/toy/SKILL.md) uses the signed-in official CLI to read daily views, visitors and next-day retention through yesterday for up to 90 days, plus cumulative engagement.
- In **Data → Xiaohongshu → Read Xiaohongshu analytics**, choose a MiniTool or enter its AppID. The plugin uses the browser connected to Cindy to read daily uses, users, cumulative users and next-day retention from the signed-in [creator dashboard](https://creator.xiaohongshu.com/new/red-app). This requires browser access and starts when you request it. Cumulative users uses the latest available count. Retention is shown per day.
- For [Xiaohongshu MiniTool](https://miniapp-sandbox.xiaohongshu.com/minitool/guide), [Douyin Xiaozhan](https://creator.douyin.com/doubridge/portal/guide), and [itch.io](https://itch.io/dashboard), choose **Import daily data**. Use a UTF-8 CSV, TSV or pasted table with one project and one row per day. Include a YYYY-MM-DD date and at least one metric, for example `date,impressions,views,plays,gameplays,downloads,purchases,visitors,players,likes,comments,favorites,shares`. The range ends on the last date. People counts use daily averages over recorded days. Blank cells are excluded. Only dates and metrics stay in local plugin memory per task, project and platform until cleared or restarted. **Analyze with Cindy** lets the current conversation read those metrics.

- For itch.io, a saved single-project Analytics page also works. Select Daily and a short date range before saving it. The import reads exact daily points for views, downloads, browser plays and payments. Import Douyin creator dashboard video plays under `plays` and report actual game starts in a separate `gameplays` column.

Use `get_game_data` with `workId` for read-only queries or `listWorks: true` to page through available projects on TapTap Play and Bilibili. For the Xiaohongshu dashboard, add `creator: true` and an AppID or `listWorks: true`. Xiaohongshu, Douyin and itch.io can also read the current task’s imported report. Supplying `report` runs a one-off calculation.

## TapTap Play Studio

Open **Play Studio · Game Publisher** from the task folder menu or the TapTap Play check or publishing panel. The dashboard uses an isolated Play copy. Save the version back in the dashboard before packaging. The folder menu and explicit paths work on the selected project itself. Use a persistent directory for review tracking.

Start from a wish, verify its source, compare devices, debug saves, inspect reports and prepare covers. Sync cloud edits, compare versions, create and revoke playtests, preview rollbacks, read statistics, track reviews, answer player comments and post update notes. Publishing is public. Confirm wish replies, comment replies, update notes, creator terms and rollbacks on the card. Platform administrators can check review server status.

For chat publishing, call `publish_game({ platform: "taptap", step: "publish", public: true })` only after the creator explicitly agrees to make this version public immediately. Cindy handles authorization for each call without a second desktop prompt. Add `submitForReview: true` only if the creator also requests a recommendation review. Status checks and package exports do not require publication.

Use `manage_play` with `action` for workbench sync/review/rollback flows, or with `command` for full Play Studio (`command=describe` lists commands and `topic` shows parameters). Studio uses the local Play account and official CLI. Cindy automations check followed games and return to the original conversation when there is progress. Cards and follow records are separate from the standalone plugin.

## Xiaohongshu publishing

Ask to publish to Xiaohongshu in chat. The embedded card uses the official redminitool CLI and reuses a valid login. Scan sign-in or playtest codes directly in the card. Save basic edits and artwork explicitly, or when requesting preview or submission. After a successful QR sign-in, the plugin checks the current submission and requests one follow-up in the originating chat. If delivery is unavailable, the card still shows progress. The workbench is optional. Confirm project management once per project, sign in by QR when needed, and verify the creator, app, version, artwork, price and permissions. The panel suggests a short description and crops existing artwork. Basic drafts stay on this computer per game and creator. Images are kept per game. Phone preview does not require pricing or a complete listing. Confirm submission separately and use the review status button to check that exact version. Turning off project management preserves the CLI login.

## Development & Verification

Run the plugin test suite from the repository root:

```sh
node --test .tests/game-publisher.test.mjs
```

## itch.io HTML5

Ask Cindy to publish to itch.io. The chat card uses [butler](https://itch.io/docs/butler/) on this computer. It reuses local authorization or lets you approve access in your browser. On Unix, the integrated login uses Python 3 or Expect for a terminal. You can also run `butler login` manually and refresh. No credentials go into chat.

For a new project, edit and copy the suggested English title, URL slug, short description and full description in the card. Playwright and local Chrome or Edge run the game in isolation to create a cover and up to three distinct screenshots. Click a thumbnail to inspect the full image. If pasting is unavailable, reveal the folder and select the PNGs. Text remains available without the capture tools. Existing projects skip this step.

1. [Save an HTML project draft](https://itch.io/game/new) and enter its project URL in the card. The default channel is `html5`.
2. Check the project and channel, then confirm the upload. The plugin runs a local dry run, checks the remote channel again and uploads only changes. An update to an existing public channel can reach players immediately. If the result is uncertain, check the dashboard before trying again.
3. In the [dashboard](https://itch.io/dashboard), mark the uploaded file as playable in the browser, test the page and choose visibility. An upload receipt alone does not establish public access. See [HTML5 requirements](https://itch.io/docs/creators/html5).

Choose **itch.io → Playtest** in the workbench. Adjust the viewport, click-to-play, autostart, fullscreen button and scrolling. Phones and tablets start fullscreen on tap. Rotate or compare five screens. The Page tab previews the browse card, one- or two-column layout, English copy, cover and screenshots. Export a ZIP from Versions without butler or sign-in. These controls only change the local preview.

Preview, checks and packaging use the same platform variant. Recognized shared language scripts are bundled with their license. Recognized TapTap startup gates switch to standalone play. Check platform-specific features separately. Use `verify_runtime` to test desktop `embed`, `fullscreen`, `autostart` and mobile launch. Verify sound, storage, orientation and isolation on a real device with a draft before publishing. See the [checklist and official sources](skills/publish-web-game/references/itch.md).

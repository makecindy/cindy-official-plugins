# Game Publishing Studio (游戏发行台)

Playtest, adapt, package, and publish HTML5 web games to **Bilibili Toy**, **TapTap Play**, **Xiaohongshu MiniTool**, and **Douyin Xiaozhan** directly inside Cindy—either from chat or from the side workbench—without mutating your original game files.

## Highlights

- **Isolated per-platform variants**: `start_platform_edit` / `save_platform_edit` maintain separate overlays per platform (`bilibili`, `taptap`, `xiaohongshu`, `douyin`) and automatically merge upstream updates from your original game while flagging conflicts.
- **Multi-platform preview & safe-area simulation**: Preview games across realistic Bilibili (normal / immersive / video-split), TapTap Play (real App shell + demo takeover telemetry), Xiaohongshu (capsule / legacy / creator / half-screen), and Douyin Xiaozhan (Feed / Detail dual-scene + `dy.*` mock SDK) viewports, including side-by-side comparison and LAN mobile preview.
- **In-session end-to-end publishing**: Run `check_game`, `build_platform_package`, `export_platform_package`, and `publish_game` directly in chat with explicit per-call confirmation, receipts, preview links, and work IDs.
- **Official CLI integration**:
  - **TapTap Play**: Bundled `taptap-play` CLI + `playwright-core` (collected via `binary-dependencies.json` at package time) for official checks, self-check reports, publishing, playtests, and analytics.
  - **Bilibili Toy**: Integrates with the official `toy` CLI for preview links, review submission, whitelist checks (`TOY_AUTH_DENIED`), and daily analytics, plus local ZIP export.
  - **Xiaohongshu MiniTool**: Extracts inline scripts, enforces offline/CSP/classic-script checks, supports local ZIP export, and integrates with the official `redminitool` CLI (per-project `cwd` & `agent-management` status detection, plus graceful fallback on the Windows `fchmod` compatibility issue).
  - **Douyin Xiaozhan**: Enforces offline/zero-external-link and text-input checks, supports 9:16 portrait cover materials, local compliant ZIP export (< 50 MB), and integrates with the official `douyin-interact-bridge-cli` (`auth status --require-access`, `40380` whitelist detection, `check`, `upload`, and single-shot `publish`, while preserving `.douyin-interact-bridge-cli/state.json`).
- **Analytics**: Read-only player funnel, retention, performance, and comments for TapTap Play and daily PV/UV/retention/engagement for Bilibili.

## Xiaohongshu publishing

Ask to publish to Xiaohongshu in chat. The embedded card uses the official redminitool CLI and reuses a valid login. Scan sign-in or playtest codes directly in the card. Save basic edits and artwork explicitly, or when requesting preview or submission. After a successful QR sign-in, the plugin checks the current submission and requests one follow-up in the originating chat. If delivery is unavailable, the card still shows progress. The workbench is optional. Confirm project management once per project, sign in by QR when needed, and verify the creator, app, version, artwork, price and permissions. The panel suggests a short description and crops existing artwork. Basic drafts stay on this computer per game and creator. Images are kept per game. Phone preview does not require pricing or a complete listing. Confirm submission separately and use the review status button to check that exact version. Turning off project management preserves the CLI login.

## Development & Verification

Run the plugin test suite from the repository root:

```sh
node --test .tests/game-publisher.test.mjs
```

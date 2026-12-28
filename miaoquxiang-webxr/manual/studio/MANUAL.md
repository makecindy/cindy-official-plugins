# Miaoquxiang WebXR Studio

Studio is the Cindy interface to the bundled `webxr` CLI. For detailed WebXR layout, runtime-FOV, interaction, art direction, verification, HTTPS deployment and community catalog rules, call:

`ghost_call({ ghost_id: "miaoquxiang-webxr", tool: "manage_scene", args: { action: "guide", topic: "core" } })`

Available guide topics: `core`, `layout`, `interaction`, `art`, `verify`, `https`, `community`, `all`.

## Tool & CLI mapping

- `init_scene` → `webxr init`: Initialize a new scene in the current workspace (or relative `dir`) from `sandbox` (recommended reusable interactive sandbox with runtime-FOV fitting and XR pointer) or `blank`. Writes a project `AGENTS.md`.
- `manage_scene({ action: "checkpoint" | "seal" | "undo" | "status" | "diagnostics" | "guide" })` → Snapshot before edits, inspect state/runtime errors, undo cleanly, or read authoring rules.
- `check_scene` → `webxr check`: Run static checks + `esbuild` bundle + HTTPS/mixed-content validation.
- `verify_scene` → `webxr verify`: Run headless Chrome/Edge visual & interaction checks via bundled `playwright-core`. Returns screenshots (`cindy-media://`), target projection/click probe results, and console/pageerror status. Always report browser simulation and real-headset testing separately.
- `preview_scene` opens WebXR Studio in Cindy’s right sidebar. The folder menu reopens the last preview for this task and folder, then looks for a root project or a single direct child with WebXR project metadata. If multiple children match, specify `dir` in chat. The CLI command `webxr dev` serves the page locally.
- `stop_preview` → Stop the managed local preview, Studio and LAN servers for the current workspace (or `all: true`).
- `deliver_scene`:
  - `glasses` hands the current build to Miaoquxiang XR Browser on Windows for compatible RayNeo glasses. The user still clicks **Enter XR** on the page. Leave the standalone CLI running during playback and press Ctrl+C to stop it.
  - `lan_state` lists available interfaces. For `lan_start`, pass the private IPv4 `address` selected by the user. For `lan_stop`, supply the matching project directory and returned `shareId`. In the standalone CLI, stop the foreground server with Ctrl+C.
  - `export`: Use the default location or choose a new or empty folder. Export public static files (no `.webxr/` or `AGENTS.md`) ready for self-hosted HTTPS deployment (Cloudflare Pages, GitHub Pages, Caddy/Nginx) for Quest, PICO and other WebXR devices.
  - `community_check`: Check the build and HTTPS URL format offline. `publicReachability: "not_checked"` means public access is unverified. Open the deployed site from an external network before submitting to `miaoquxiang/webxr-community-catalog`.

## Standard authoring loop

Start from the plugin's Chat button or `$XR创作`. When delivering a scene, use `preview_scene` with the same relative directory to open the sidebar and leave a reusable card. Check the returned `card` status before referring to a card. The folder menu opens Studio without posting a card. The card's Stop action affects only the local preview. Use `deliver_scene` to stop LAN sharing.

1. For new work, call `init_scene` and read `manage_scene({ action: "guide", topic: "layout" })` / `"interaction"` as needed.
2. Before substantive edits, call `manage_scene({ action: "checkpoint" })`.
3. Keep all asset references relative and static; always compute XR distance from runtime `XRView.projectionMatrix` (never hardcode 45° for runtime).
4. After edits, run `check_scene`, then `verify_scene` to inspect screenshots and verify zero console/page errors.
5. Call `preview_scene` so the user can interact in the right sidebar, then `manage_scene({ action: "seal", checkpointId })`.

After stopping, select **Reopen XR Studio** on the original card. If source files have changed, call `preview_scene` with the original directory to rebuild.

### 简体中文

停止后，原卡保留「重新打开 XR Studio」。若源码已改动，用原目录调用 `preview_scene` 重新构建并预览。

用户可以在插件详情点「对话」，也可以输入「$XR创作 帮我做一个互动沙盘」。交付时对同一作品调用 `preview_scene`，检查返回的 `card`。首次预览会留下作品卡，重复预览复用原卡。目录菜单仅打开侧栏。卡片的「停止预览」只关闭本地预览，局域网分享需单独停止。

右侧栏会同步同一作品的新构建。修改源码后运行 `check_scene` 或点击「重建」。构建失败时，旧画面保留，点击「诊断」查看错误。模拟 XR 使用垂直视野 45° 和 64 mm 眼距，检查三个距离的双眼可见范围。旧作品可能只支持方形视口。实际设备以运行时投影为准。

1. 新建作品用 `init_scene`（默认 `sandbox` 通用互动沙盘基座），按需通过 `manage_scene({ action: "guide", topic })` 查空间布局、运行时 FOV、射线交互、视觉复验、HTTPS 部署与社区投稿规范。
2. 实质性修改前先 `checkpoint`，修改后依次运行 `check_scene` 与 `verify_scene`（核对自动截图与零运行报错），再通过 `preview_scene` 在右侧栏交付预览，确认后 `seal`。
3. 多端交付统一走 `deliver_scene`：Windows 雷鸟眼镜走 `glasses`，同网联调走 `lan_start`/`lan_stop`，Quest/PICO 自管 HTTPS 走 `export`，自定义导出目录须为空目录或新目录。社区目录离线预检走 `community_check`，未验证公网可达性，投稿前需另行核实。汇报验收时明确区分「浏览器模拟」与「实体眼镜/头显实测」。

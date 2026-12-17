# Maker SVG Canvas collaboration

Use this workflow when the user says “生成 SVG”, “用 SVG 编辑器 / SG 编辑器画一个”, “这张画板有问题修一下”, or “基于这张再做一版对比” in Maker. Use editable SVG and the Maker SVG canvas. An instruction to draw SVG does not authorize an image generation request, remote submission, or replacing the user's canvas.

## Resolve the target before authoring

1. Reuse the confirmed Maker project root from the workspace and user context. Use `--standalone` only for a confirmed standalone canvas. Check `taptap-maker svg capabilities --json`.
2. If the user refers to the open canvas, run `taptap-maker svg context SCOPE --json`. Open it with `maker_open_workbench(page="svg-editor")` when needed. Context reports live visible/focused editor views and selection. Use `status="active"` and its exact `canvasId`. For “this artboard”, use a single live `selectedNodeIds` entry, or a board already identified by the user. Multiple active targets, ambiguous selection, or a scope conflict require clarification if the conversation supplies no other evidence. The saved `activeCanvasId` and `svg selection` are historical.
3. If context is unavailable, use a verified open browser tab or the user's explicit deep link. Verify its loopback console, project key and canvas ID belong to the same project and Maker home before writing. Use a browser snapshot for live selection. With an explicitly identified canvas that is not open, `taptap-maker svg open SCOPE --canvas-id ID --json` opens its deep link. Use `--no-open` for the URL when opening through the host browser. Reuse an already open tab.
4. Run the CLI from the same Maker distribution and data directory as the active workbench. In source development, verify the running entry and `TAPTAP_MAKER_HOME` before invoking `node <entry> svg`.

## Choose by the user's intent

Reserve before creating, repair the original artboard in place, and reserve a linked branch when the user explicitly asks for a comparison.

- **“画一个” / “生成 SVG”**. Run `svg push SCOPE --canvas-id ID --placeholder --title TITLE --json` **before** drafting the SVG. Keep `node.id`, author and validate the SVG, then `svg update SCOPE --canvas-id ID --node-id NODE --complete-placeholder --file PATH --json`. If creation fails or stops, use `--cancel-placeholder` on that board.
- **“这张有问题，修一下”**. Inspect the exact existing artboard and read its SVG from `svg inspect --include-svg=true` or the verified local canvas path. Start on the original with `svg update SCOPE --canvas-id ID --node-id NODE --repair begin --base-content-hash HASH --json`. Use the inspected `node.contentHash`. Preserve the effective spec, layers, unchanged visuals and internal animations. Submit `--repair complete --task-id TASK --file PATH` with the returned `node.repairTask.id`. Stop with `--repair fail --task-id TASK` for failed work or `--repair cancel --task-id TASK` for cancellation. Both leave the valid SVG visible.
- **“再做一版给我对比” / explicit branch**. Read the source. Before authoring, use `svg push SCOPE --canvas-id ID --placeholder --link-from SOURCE --title TITLE --json`. This reserves a separate card in the same canvas and creates the source → draft wire atomically. Prefer automatic adjacent placement. Submit with the new node ID and normal placeholder completion.

Pass the confirmed scope and canvas ID throughout. A moved card keeps its current placement. For repairs use the task/content guard; only pass a document revision when you specifically intend whole-canvas compare-and-swap. On a changed hash, lost task, lock, deletion, unknown mutation outcome or mismatch, inspect before taking further action. Do not start a new board as a fallback for an ordinary repair. A completed SVG is ready for visual review. Delivery, remote submission and paid generation are separate operations.

Use the structured `nextAction`, `failAction` and `cancelAction` receipts as returned. The CLI provides `command` and `args`. Direct new artwork returns `PLACEHOLDER_REQUIRED`. Direct replacement returns `REPAIR_BEGIN_REQUIRED` with the current hash. Both errors supply a `nextAction` to start work. Use `--source import` or an existing project `assets/` path for existing SVG files. A repair can include `--summary` to describe the change. If a layer patch changes the SVG during a repair, reload the SVG, merge the patch and provide the latest hash when completing. Metadata and spec-only changes can be submitted directly to the existing node.

## Review simple motion on the artboard

Read `pendingReviews` in live context and use inspect for annotation bounds and layer hits. Follow the `nextAction` for each intended open review. Pass its `review_id` (CLI `--review-id`), use in-place repair or a branch as specified, and keep the branch link to the original. The store creates that link on reserve and marks completed reviews `revised`. The user approves in the editor. Use `asset_kind` (CLI `--asset-kind`) on reserve. Apply the returned `qualityChecklist`, then use `qualityHints` and `verifyAction` before reporting delivery.

Keep hidden portions of movable parts fully drawn. Separate back, main and front groups in paint order. Overlap joints around `data-pivot`. Check resting and extreme motion or interaction frames. Keep motion in the `viewBox` safe area and leave space between UI labels and icons.

For static or animated expressions, visibility, presets, hair sway, gaze position, blinking and short clips, keep the SVG and its `SvgAssetSpec` on the same node. Use a `pivot-sway` toggle with `data-pivot` for hair, a `transform` slider for eye translation, and `affine-clip` with `data-seal` plus an `auto-pulse` toggle for eyelids. Use SVG CSS/SMIL or bind a named timeline segment via an `action` and `targetSegmentId`. Use readable control labels. Tell the user which artboard to select, how to open 「验收与图层面板」 → 「验收」, which control to use and what changes.

When multiple sources fit one declarative artboard, prefer `svg compose` and the native panel. Use iframe when the user asks for it, or after identifying a specific capability absent from native review and composition, such as continuous external pointer/keyboard input, real-time IK or physics, or independent cross-asset state.

## V2 hybrid workflow: free 0→1 draft, frozen base, tracks & UrhoX delivery

1. **0→1 first draft stays unconstrained**: author pure standard SVG from the reference image first with zero forced track/rig schema so visual fidelity and aesthetic quality never regress. Existing native CSS/SMIL artboards remain 100% supported.
2. **Freeze base & micro-edit rig geometry**: after visual sign-off, freeze with `svg update --freeze-base=true` and use `svg inspect --geometry=true` (6-component 2D affine matrices + local/root bbox + neighbor anchors without dumping `<path d>`), batch `svg set-pivots` (`local`/`root` space), and `svg reparent-layer --preview=true` (default rest-pose matrix compensation; respects safety checks). For small visual fixes, use `svg patch-layer` with `--geometry=true` and verify with a 2×2 dual-frame `render --time-ms` check (rest frame + extreme motion frame). For an explicitly requested perspective, style or topology comparison, reserve a linked board.
3. **1→N declarative `timeline.tracks` (`timelineTracksV1`, `schema: 1`)**: start AI motion authoring with the rigid-pose + visibility/opacity subset (target ≤6 moving layers, 1–3 tracks/layer, 2–4 keys/segment, absolute millisecond `atMs`, explicit `data-pivot` before rotate/scale) so the base SVG stays byte-locked. Do not conflict with existing CSS/SMIL on the same element/property (`TRACK_PROPERTY_CONFLICT`).
4. **Honest three-tier delivery (UrhoX first)**:
   - **UrhoX animated assets (primary)**: use `svg export-urhox-sprite` to render transparent headless frames into `UI.Sprite`-compatible `spritesheet.{json,png}` (or multi-clip `sprite.json`) + official `.meta` (never crop `--strip`, never fabricate UUIDs).
   - **Standard single-file Web SVG**: use `svg bake --profile web-css` to compile tracks into pure JS-free CSS `@keyframes` SVG with `baked.compiledTrackIds` anti-double-animation metadata. Never claim a `web-css` file plays animations in UrhoX `UI.Svg`.
   - **UrhoX static vector precheck**: `urhox-svg` conservatively validates static vectors and flags `filter`/`mask`/CSS animations to route to `UI.Sprite`.

## Image & video cards, snapshot_diff, hot-reload & multi-agent concurrency

- **Discover pending image/video jobs & plugin versions**: `context` and `inspect` return `activeAgents`, `pendingImageJobs`, `pendingVideoJobs`, and `pluginVersions`.
- **Image cards**. Use `svg image reserve SCOPE --canvas-id ID --json` before external generation. Follow `nextAction` to run `svg image push` with `--file PATH` or `--data-base64 DATA --mime-type TYPE`. PNG/JPEG/WebP/GIF up to 12 MiB. Push existing files directly.
- **Video cards**. Use `svg video reserve SCOPE --canvas-id ID --json` and follow `nextAction` to fill it with `svg video push`. Supply `--file PATH`, `--source-url HTTPS_URL` or `--data-base64 DATA --mime-type TYPE`. MP4/WebM/MOV up to 120 MiB.
- **Fast visual diff & plugin hot-reload**: prefer `taptap-maker svg snapshot-diff` (up to 8 `--times-ms`, optional `--compare-node-id`, normalized `crop`, optional `--push-as-image-card=true`) instead of writing ad-hoc Python/Playwright contact-sheet scripts. When iterating on an iframe plugin, use `taptap-maker svg plugin watch --dir PATH --canvas-id ID [--plugin-id ID] [--bind-stage]` for automatic versioned hot-reload (`maker:prepare-reload` / `maker:state-snapshot` / `hotReloadState`).
- **Failure and local cancellation**. Reserve receipts include item, attempt and revision guards. Use `failAction` to record failure and `cancelAction` to stop local waiting. Confirm any paid external generation with that provider. Query the original task when its outcome is unknown.
- **Disjoint multi-agent writes**: multiple agents writing distinct SVG artboards, image cards, or video cards on the same canvas automatically merge on non-overlapping mutations while preserving per-card revision and `attempt_id` guards.

For timeline-targeted reviews, preserve the rest of the Spec on the same board. If `timelineTarget.animationId` is present, edit the selected tracks in that clip inside `spec.timeline.animations[]`. Submit with `svg update --spec SPEC.json --review-id ID --summary TEXT`, omitting SVG content.

## 画板权威源与插件验收

- **零副本**。插件从绑定画板读取 SVG 和 Spec，禁止内联美术或手绘回退。
- **缺则明报**。缺板、缺片段或缺宿主能力时，在舞台明确显示缺项。
- **同源实测**。在唯一正式控制台，用相同片段、时刻和控件值比较原生与插件帧，并验证编辑后的实时同步。
- **不动原稿骨架**。规范对齐时保留已定型的图层 ID、层级、变换和动作结构。

读取 `taptap-maker svg capabilities --json` 中的 `boardContracts` 获取四类标准预设。大窗需要回写时，由宿主明确展示目标与变更并确认，记录落在画板权威源。

If a full SVG replacement returns `BASE_FROZEN`, follow the current board’s `workflowHint`. A full replacement requires user approval, a repair task and `--allow-frozen-base-overwrite=true` when completing it. After a micro-edit reports `baseFrozenDrift`, verify the rest and extreme frames before asking the user to resynchronize the frozen base.

## CLI and protocol reference

The complete command and parameter contract is available from the installed Runtime with:

    taptap-maker svg capabilities --json

Use the same Maker data directory as the open workbench. Resolve the active target with svg context, then pass either --target-dir PROJECT_PATH or --standalone as the command scope. Read-only inspection should precede writes. Carry the current canvas revision with --expected-revision. Layer edits should also carry --base-content-hash when the command accepts it.

The main command groups are list, context, open, create, inspect, selection, link, unlink, lock, patch-layer, set-pivots, reparent-layer, validate, push, update, delete, duplicate, compose, stage, plugin, group, ungroup, deliver, bake, export-urhox-sprite, export-particle, snapshot-diff and render. Image and video cards use reserve, push, fail and cancel.

Common flows are:

    taptap-maker svg inspect SCOPE --canvas-id CANVAS_ID --node-id NODE_ID --include-svg=true --geometry=true --json
    taptap-maker svg patch-layer SCOPE --canvas-id CANVAS_ID --node-id NODE_ID --layer-id LAYER_ID --geometry=true --json
    taptap-maker svg update SCOPE --canvas-id CANVAS_ID --node-id NODE_ID --spec SPEC.json --json
    taptap-maker svg compose SCOPE --canvas-id CANVAS_ID --parts ASSEMBLY.json --json
    taptap-maker svg render SCOPE --canvas-id CANVAS_ID --node-id NODE_ID --out frame.png --time-ms 500 --json
    taptap-maker svg deliver --target-dir PROJECT_PATH --canvas-id CANVAS_ID --node-id NODE_ID --to assets/svg/name.svg --json

A new asset should use svg push with --placeholder before authoring. An existing asset replacement should use the repair flow returned by the command. A frozen base requires the explicit frozen-base overwrite option. On a revision or content-hash conflict, inspect again before retrying.

## SvgAssetSpec

A Spec uses schema 1. It may be supplied with --spec, a sibling <stem>.spec.json file, or SVG metadata with id maker-spec. The fields are title, controls, timeline and viewPresets.

Controls support select, toggle, slider and action. Select options may show or hide layer IDs and set affine-clip openness. Toggle and slider controls use bindings. Slider fields include min, max, defaultValue, optional step, unit and presets. Action may target a timeline segment and may define pulseMs.

The five binding kinds are:

- visibility with targetIds and mode show or hide
- transform with targetIds, translateX, translateY, rotate, scaleX, scaleY, opacity and pivot ranges
- affine-clip with targetSelector, crossfadeTargetGroup, crossfadeStart, crossfadeEnd and linkedSelectId
- pivot-sway with targetSelector, amplitude and speed
- auto-pulse with targetControlId, intervalSec and pulseSec

Timeline uses milliseconds. Segments have id, label, startMs, endMs, optional loop and nextSegmentId. Tracks use unique id, kind, property, targetId and increasing keys with atMs. Prefer transform.pose, appearance.visibility and appearance.opacity. Do not drive one element property from two animation systems. The Runtime reports TRACK_PROPERTY_CONFLICT when the sources conflict.

Useful SVG attributes are data-label, data-pivot="x,y" or data-pivot="x y", and data-seal="leftY,rightY" for path[data-seal]. IDs must be unique and must not contain two consecutive hyphens. Embedded raster images, script, foreignObject and inline event attributes are rejected or warned by validation.

## Composition and delivery

svg compose combines independent SVG boards by source, z-order and transform into a pure-vector board. The composed Spec scopes part control IDs and view presets to avoid collisions. Re-run composition after a source part changes, inspect the result, then deliver it. Use svg bake with web-css for a standalone Web SVG. Use svg export-urhox-sprite for UrhoX animated assets. Use svg deliver for raw or urhox-svg delivery.

Use an iframe plugin only when the native board lacks a required capability such as continuous external pointer or keyboard input, real-time IK or physics, or independent cross-asset state. Install it with the svg plugin commands and use the maker-svg-canvas-v1 host protocol. The iframe communicates through host messages and must not write the project filesystem directly.

## SVG editor keyboard shortcuts

These shortcuts apply when the canvas has focus. Inputs and text editing receive their own keyboard events first.

- V, H and F select the selection, hand and frame tools.
- R, T, S, P, A, E and C activate rectangle, text, note, pen, arrow, stamp and section annotation tools.
- G runs the grid or arrangement action. I toggles the inspector. L opens the layer inspector. Shift+L toggles the related lock action. M switches the canvas movement action. ? opens help.
- Delete or Backspace deletes selected objects. Arrow keys nudge the selection by 1 pixel. Shift plus an arrow nudges by 10 pixels.
- Ctrl or Command plus Z undoes. Ctrl or Command plus Shift plus Z, or Ctrl or Command plus Y, redoes. Ctrl or Command plus A selects all. Ctrl or Command plus D duplicates. Ctrl or Command plus G groups, and Ctrl or Command plus Shift plus G ungroups.
- Ctrl or Command plus 0 resets or fits the view. Ctrl or Command plus 1 selects a view preset. Ctrl or Command plus plus and minus zoom. Brackets change object order. Shift plus F focuses or frames the selection. Shift plus R marks a repair action. Shift plus H flips horizontally. Shift plus O toggles the overlay.
- Space plays or pauses an available animation. Home and End seek to the current segment boundaries. Alt plus the left or right arrow moves to the previous or next keyframe. Comma and period step frames when the animation panel is active.

If a shortcut has no applicable selection, animation or panel, the editor leaves the document unchanged.

## Validation and concurrency

Before delivery run svg validate and inspect both rest and extreme frames with svg render. Image or video work starts with reserve and ends with push, fail or cancel. A remote operation with unknown outcome must be inspected before any retry. Keep canvas revisions, node content hashes and attempt IDs from the latest receipt when multiple agents are active.

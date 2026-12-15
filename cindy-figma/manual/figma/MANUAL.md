# Figma Plugin Manual

## Recommended Design-to-Code Workflow

1. **Parse the user's Figma URL directly**: pass the full Figma URL (`design`, `file`, `board`, `slides`, `proto`, `buzz`, `site`, including `/branch/:branchKey` and `?node-id=...`) straight into `file`. The plugin extracts `file_key` (or `branch_key`) and normalizes URL-style `node-id=123-456` to REST-style `123:456`.
2. **Start with a shallow outline or targeted node**:
   - If the URL already includes `?node-id=...`, call `figma_get_nodes` and `figma_render_images` directly on that node.
   - If only a file URL is given, call `figma_get_file` with default `depth: 2` and `compact: true` to list pages and top-level frames, then inspect target frames with `figma_get_nodes`.
3. **Combine structure + visual preview**:
   - Call `figma_get_nodes` (`compact: true`) for exact auto-layout, spacing, padding, typography, hex/rgba fills, borders, shadows, radii, component properties, and bound variables.
   - Call `figma_render_images` (`format: "png"`, `scale: 2`) so Cindy receives `xdt_image_urls` and can visually verify alignment, icons, and hierarchy alongside the structured JSON.
4. **Pull design system tokens when needed**:
   - Call `figma_get_design_system` to inspect file/team components, component sets, styles, and (on Enterprise plans) local or published variables.
   - Call `figma_get_dev_resources` to discover attached Storybook, GitHub, or documentation links.

## Exporting Assets to Disk

- For PNG/JPG previews inside chat, omit `save_dir` and let `figma_render_images` deposit media into Cindy (`deliver_as: "auto"`).
- To export PNG, JPG, SVG, or PDF files into a local directory, pass the absolute destination directory via `ghost_call` top-level `save_dir`. Files are downloaded directly by Cindy Host with sanitized names.
- For SVG code inspection without saving to disk, pass `format: "svg"` (`deliver_as: "auto"` or `"svg_text"`). To write a large JSON or SVG output to the current workspace, pass an explicit relative `out_file`.
- For raw uploaded bitmap assets used inside image fills, call `figma_render_images` with `source: "image_fills"`.

## Token Scopes & Plan Diagnostics

Figma Personal Access Tokens use granular scopes configured in **Figma Settings → Security → Personal access tokens**:

- `current_user:read` — `figma_status` (`GET /v1/me`)
- `file_content:read` — `figma_get_file`, `figma_get_nodes`, `figma_render_images`
- `file_metadata:read` — file metadata & branches
- `file_versions:read` — `figma_get_versions`
- `file_comments:read` / `file_comments:write` — `figma_get_comments`, `figma_post_comment`, `figma_delete_comment`
- `file_dev_resources:read` — `figma_get_dev_resources`
- `library_content:read` — `figma_get_design_system` for file libraries (`/v1/files/:key/*`)
- `team_library_content:read` — `figma_get_design_system` for team libraries (`/v1/teams/:team_id/*`)
- `projects:read` — `figma_list_files`
- `file_variables:read` — Variables endpoints (Figma **Enterprise** plan + Full seat only; non-Enterprise plans return HTTP 403 on variables while components and styles still succeed).

## Safe Write Discipline

- `figma_post_comment` and `figma_delete_comment` always trigger a Cindy confirmation dialog before contacting Figma.
- Respect user cancellation — do not immediately re-prompt if the user declines.
- On failure, inspect `errorCode` (and on success, `result.execution_state`):
  - `errorCode: "NOT_EXECUTED"`: request was rejected before or by Figma (validation error, user declined, HTTP 4xx). Safe to fix inputs and retry.
  - `errorCode: "UNKNOWN"`: transport error, timeout, or HTTP 5xx after dispatch. **Never blindly retry**; call `figma_get_comments` first to verify whether the write landed.
  - `result.execution_state: "executed"`: write succeeded and returned Figma's receipt.

# Figma Plugin Manual

## Finding a file without a direct link

Use `find_files` with the team's URL or ID in `team`. Supply words from file or folder names in `keyword`. Omit it to list folders. Search covers nested folders, excludes layer content, prefers matches for all words and marks partial keyword matches. Narrow the search if there are more than 50 results.

The first search can require two Figma requests per folder. For up to 24 hours, a verified account can reuse names and folder IDs to select which folders to check. Even on a cache hit or resume, results and counts come only from live listings of the path and its files. Unverified entries are omitted. Use `refresh: true` for new or renamed files. If `remaining` is positive, check the error or rate-limit guidance, then repeat without refresh to resume. The index needs `current_user:read` to be reusable. Check `list_complete` and `note` before treating an empty result as conclusive. Verification can stop even if discovery has no folders remaining.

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

Use `detail: "outline"` with `figma_get_nodes` for an indented `tree` string with labels, dimensions and offsets from the parent's bounding box. Use `out_file` to save it in a JSON object. Switch to `detail: "full"` for structured `nodes` with styling. When `max_chars` limits the result, follow nodes with `more` (outline) or `omittedChildren` (full) by ID.

## Exporting Assets to Disk

- For PNG/JPG previews inside chat, omit `save_dir` and let `figma_render_images` deposit media into Cindy (`deliver_as: "auto"`).
- To export PNG, JPG, SVG, or PDF files into a local directory, pass the absolute destination directory via `ghost_call` top-level `save_dir`. Files are downloaded directly by Cindy Host with sanitized names.
- For SVG code inspection without saving to disk, pass `format: "svg"` (`deliver_as: "auto"` or `"svg_text"`). To write a large JSON or SVG output to the current workspace, pass an explicit relative `out_file`.
- For raw uploaded bitmap assets used inside image fills, call `figma_render_images` with `source: "image_fills"`.

## Exports for local scripts

Pass `url` or `file_key` to the three file-based export tools below. Put an existing absolute directory in the **top-level** `save_dir` of each `ghost_call`. The host chooses a unique filename on collision. Use the actual `file_name` in the receipt and check `renamed_from` before reusing a cache. Only the library lookup can run without a destination.

| Tool | Inputs and output |
| --- | --- |
| `export_nodes_json` | Supply up to 20 `node_ids` or a node URL. Saves the original file-nodes response including hidden layers, components and component sets. Default name is `figma-nodes.json`. Set `geometry: false` to omit vector paths. |
| `render_nodes` | Up to 16 nodes, PNG or JPG. Defaults to scale 1 and absolute bounds. Node `I1:2;3:4` becomes `I1-2_3-4@1.png`, or `I1-2_3-4@1r.png` with `use_absolute_bounds: false`. Check `saved`, `empty` and `failed`. |
| `download_image_fills` | Pass up to 16 `image_refs` from IMAGE fills. Original images are named by reference without an extension. Check `saved`, `not_found` and `failed`. |
| `lookup_library_components` | Pass up to 16 published keys in total from `componentSets` or `components` as `component_set_keys` or `component_keys`. Returns source files, nodes, links and containing frames. With `save_dir`, saves each successful raw response as `<key>.json`. Check individual `save_error` fields. |

For large JSON, the host downloads the response directly to disk. The second request uses the selected or detected version when available. If `nodes_checked` is false, verify that each requested `nodes[id].document` exists in the saved file. Reuse the same `version` when rendering the exported nodes.

A library lookup can return `not_found` (404), `unavailable` (403, access denied or removed), or `failed` for individual keys. A missing scope, invalid token or rate limit stops the batch. If `interrupted` is present, address the cause before requesting just the keys in `remaining`. Use `export_nodes_json` on the returned file key and node to inspect all variants.

## Token Scopes & Plan Diagnostics

For a first connection, use **Figma Settings → Security → Personal access tokens → Generate new token**. Select `current_user:read` and `file_content:read` for verification, design links and exports. Add other scopes only for the requested tasks. Enter the token in Cindy’s secure input, never in chat. A successful account check does not verify access to a particular file.

- `current_user:read` — `figma_status` (`GET /v1/me`)
- `file_content:read` — `figma_get_file`, `figma_get_nodes`, `figma_render_images`
- `file_versions:read` — `figma_get_versions`
- `file_comments:read` / `file_comments:write` — `figma_get_comments`, `figma_post_comment`, `figma_delete_comment`
- `file_dev_resources:read` — `figma_get_dev_resources`
- `library_content:read` — `figma_get_design_system` for file libraries (`/v1/files/:key/*`)
- `team_library_content:read` — `figma_get_design_system` for team libraries (`/v1/teams/:team_id/*`)
- `projects:read` — `figma_list_files` (legacy project endpoints)
- `folders:read` — `find_files` (team folders, subfolders and files)
- `library_assets:read` — `lookup_library_components` (individual published keys)
- `file_content:read` — `export_nodes_json`, `render_nodes`, `download_image_fills`
- `file_variables:read` — Variables endpoints (Figma **Enterprise** plan + Full seat only; non-Enterprise plans return HTTP 403 on variables while components and styles still succeed).

## Safe Write Discipline

- Use `node_id` to filter `figma_get_comments` by the thread's anchor. Set `limit` to keep the newest matching threads with their replies.
- To pin a new comment to the node in the supplied link, use `pin_to_link_node: true`. For a reply, pass only the parent `comment_id` and the message with the file instead.
- `figma_post_comment` and `figma_delete_comment` declare `approval: "each-call"` so Cindy's unified authorization layer governs execution without an extra plugin-level dialog.
- Respect user cancellation — do not immediately re-prompt if the user declines.
- On failure, inspect `errorCode` (and on success, `result.execution_state`):
  - `errorCode: "NOT_EXECUTED"`: request was rejected before or by Figma (validation error, user declined, HTTP 4xx). Safe to fix inputs and retry.
  - `errorCode: "UNKNOWN"`: transport error, timeout, or HTTP 5xx after dispatch. **Never blindly retry**; call `figma_get_comments` first to verify whether the write landed.
  - `result.execution_state: "executed"`: write succeeded and returned Figma's receipt.

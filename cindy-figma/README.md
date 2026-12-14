# Figma

Connect Cindy directly to your Figma files through the official Figma REST API — no manual screenshots or external MCP setup required.

## Capabilities

- **Design-to-Code Inspection**: Paste any Figma URL (`design`, `file`, `board`, `slides`, `proto`, `buzz`, `site`, including branch links and `node-id` links) to inspect file outlines and semantic node trees (auto-layout, spacing, padding, colors, typography, borders, shadows, components, and bound variables).
- **Visual Previews & Asset Export**: Render frames and components as PNG, JPG, SVG, or PDF, preview renders directly in chat, inspect SVG markup, download assets to a local folder, or fetch raw embedded image fills.
- **Design Systems & Context**: Read published components, component sets, styles, Enterprise variables/tokens, Dev Mode resources, file version history, and team projects/files.
- **Safe Comment Collaboration**: Read threaded comments, post replies or node-pinned comments, and delete comments with explicit Cindy confirmation dialogs.

## Setup

1. Open [Figma Account Settings](https://www.figma.com/settings) → **Security** → **Personal access tokens** → **Generate new token**.
2. Grant the read scopes you need (recommended: `current_user:read`, `file_content:read`, `file_metadata:read`, `file_comments:read`, `file_versions:read`, `library_content:read`, `team_library_content:read`, `file_dev_resources:read`, `projects:read`; add `file_comments:write` if you want Cindy to post or delete comments, and `file_variables:read` on Enterprise plans).
3. Open **Plugins → Figma** in Cindy, paste your `figd_…` token, and click **Save & Verify**.

Your token is stored in Cindy's encrypted vault and injected as `X-Figma-Token` strictly on `https://api.figma.com` requests.

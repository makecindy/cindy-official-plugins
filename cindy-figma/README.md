Send any Figma, FigJam, or Figma Slides link directly in chat, including specific frames, layers, and branch links.

- **Find a file** by giving Cindy a Figma team link or ID and words from the file or folder name. The first search scans subfolders. For verified accounts, a local index of names and folder IDs narrows the search for up to 24 hours. Each search uses current Figma listings to confirm access and build results. Ask for a refresh to discover new or renamed files.
- **Inspect a design** with a layer outline, relative positions, layout, colors, typography and a preview in chat.
- **Save assets** as PNG, JPG, SVG or PDF, or inspect SVG markup. Export complete node JSON with nested and hidden layers, batch render nodes, or save specific original image fills by ID. Choose a destination folder for local exports. Existing files are preserved.
- **Trace a component** to its source file and node using a published key. Inspect components, styles, versions, Dev Mode links and, on Enterprise plans, variables.
- **Review comments** on a file or layer with replies included. Cindy asks for confirmation each time you post, reply or delete.

Configure a Figma Personal Access Token (`figd_…`) in the settings section below. Cindy encrypts the token locally and sends it only to `api.figma.com`.

Use `current_user:read` to check your connection and `file_content:read` to read and export designs. Add `folders:read` for team search or `library_assets:read` for key lookup. Only comment changes require `file_comments:write`.

Send any Figma, FigJam, or Figma Slides link directly in chat, including specific frames, layers, and branch links.

- **Find a file** by giving Cindy a Figma team link or ID and words from the file or folder name. The first search scans subfolders. For verified accounts, a local index of names and folder IDs narrows the search for up to 24 hours. Each search uses current Figma listings to confirm access and build results. Ask for a refresh to discover new or renamed files.
- **Inspect a design** with a layer outline, relative positions, layout, colors, typography and a preview in chat.
- **Save assets** as PNG, JPG, SVG or PDF, or inspect SVG markup. Export complete node JSON with nested and hidden layers, batch render nodes, or save specific original image fills by ID. Choose a destination folder for local exports. Existing files are preserved.
- **Trace a component** to its source file and node using a published key. Inspect components, styles, versions, Dev Mode links and, on Enterprise plans, variables.
- **Review and manage comments** on a file or layer with replies included. Comment writes follow Cindy's unified tool approval policy.

### First connection

1. In Figma Settings, open **Security → Personal access tokens**, select **Generate new token** and name it Cindy.
2. For design links and exports, select `current_user:read` to verify your account and `file_content:read` to inspect and export designs. Add `folders:read` to search team files by name. Expand the optional permissions in the settings below for other tasks.
3. Copy the token while it is visible. Figma shows it only once. Paste it in step 2 below and select **Save & Verify**. Cindy encrypts the token locally and sends it only to `api.figma.com`. Never share it in chat.

After verifying your account, try a design link. If access fails, check that the same account can open the file in Figma and that the token includes `file_content:read`. Generate a replacement if the token has expired or lacks a required scope.

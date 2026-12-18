直接把 Figma、FigJam 或 Figma Slides 链接发给 Cindy 即可使用，支持定位到具体画板、图层和分支。

- **找文件**时，给出 Figma 团队链接或 ID，再说几个文件名或文件夹名里的关键词。首次搜索会遍历子文件夹。核实账号后，名称、ID 和日期会在本机缓存最多 24 小时。查找新文件时可以要求刷新。
- **看稿**时，可以先看图层大纲，再查看相对位置、自动布局、间距、色值、字体和画板预览图。
- **导出素材**时，可以导出 PNG、JPG、SVG 或 PDF，查看 SVG 源码，也可以保存含隐藏层的完整节点 JSON、批量切图或按编号下载指定原图。指定保存目录后，已有同名文件会保留。
- **查组件来源**时，用已发布的组件或组件集 key 直接定位文件和节点。也能查看样式、历史版本、Dev Mode 关联链接和企业版变量。
- **看评论**时，可以只看指定图层的讨论和回复。每次发表、回复或删除评论前，Cindy 都会请你确认。

在下方设置区填入 Figma Personal Access Token（`figd_…`）即可开始使用。令牌仅由 Cindy 本地加密保存并用于访问 `api.figma.com`。

验证账号需要 `current_user:read`，读稿和导出需要 `file_content:read`。搜团队文件加选 `folders:read`，按组件 key 查来源加选 `library_assets:read`。只有发表、回复或删除评论才需要 `file_comments:write`。

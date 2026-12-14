# Figma

通过 Figma 官方 REST API 直接接入你的设计稿，无需手动导出截图或单独配置远程 MCP。

## 核心能力

- **设计稿读取与还原（Design-to-Code）**：直接粘贴任意 Figma 链接（`design` / `file` / `board` / `slides` / `proto` / `buzz` / `site`，支持分支链接与 `node-id`），先获取页面大纲，再按节点深度提取 Auto Layout、间距、内边距、颜色、字号排版、边框、阴影、组件属性和绑定变量。
- **实时渲染预览与切图导出**：将任意画板/组件渲染为 PNG、JPG、SVG 或 PDF；PNG/JPG 默认直接进入 Cindy 对话预览，也可将切图保存到本地目录、直接查看 SVG 代码或获取文件内嵌原图。
- **设计系统与研发上下文**：读取组件（Components / Component Sets）、样式（Styles）、Enterprise 变量（Variables / Design Tokens）、Dev Mode 外部资源、版本历史以及团队项目与文件列表。
- **安全评论协作**：按线程读取评论，经 Cindy 确认弹窗后发表评论/回复或删除评论。

## 配置步骤

1. 打开 [Figma 账号设置](https://www.figma.com/settings) → **Security** → **Personal access tokens** → **Generate new token**。
2. 按需勾选权限范围（推荐只读权限：`current_user:read`、`file_content:read`、`file_metadata:read`、`file_comments:read`、`file_versions:read`、`library_content:read`、`team_library_content:read`、`file_dev_resources:read`、`projects:read`；如需发表或删除评论再勾选 `file_comments:write`；Enterprise 计划可勾选 `file_variables:read`）。
3. 在 Cindy 侧边栏打开 **插件 → Figma**，粘贴 `figd_…` 令牌并点击 **保存并检查**。

你的令牌保存在 Cindy 加密保险库中，只以 `X-Figma-Token` 请求头注入到 `https://api.figma.com`。

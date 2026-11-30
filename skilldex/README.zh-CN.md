# SkillDex 技能图鉴

跨端本地 Agent 技能图鉴与省额度体检工作台，统一扫描 Cindy、Claude Code、Codex、Cursor 与共享 `.agents` 技能目录。

## 核心特性

- **一屏图鉴画廊**：自动发现 `~/.cindy/skills`、`~/.agents/skills`、`~/.claude/skills`、`~/.codex/skills`、`~/.cursor/skills` 与 `~/.gemini/config/skills` 中的 `SKILL.md`，提取一句话用途、触发口令与示例提示词。
- **Token 水位与调用频次体检**：估算常驻规则（`AGENTS.md`、`CLAUDE.md`、`GEMINI.md`）每轮占用的 Token，并基于本地历史会话日志识别 `0 次调用` 的闲置技能。
- **无损收纳箱**：支持将闲置用户级技能安全移入同级 `skills-archive/` 目录，不删除任何源码，随时一键恢复。
- **安全去重**：针对跨目录重复挂载的同名技能，仅解除冗余符号链接或将重复副本移入收纳箱，保障真实源码文件安全。

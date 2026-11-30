# SkillDex

Visual catalog and token-budget auditor for local Agent Skills across Cindy, Claude Code, Codex, Cursor, and shared `.agents` skill directories.

## Features

- **Cross-agent skill gallery**: Discovers `SKILL.md` packages in `~/.cindy/skills`, `~/.agents/skills`, `~/.claude/skills`, `~/.codex/skills`, `~/.cursor/skills`, and `~/.gemini/config/skills`, extracting summaries, trigger commands, and sample prompts.
- **Token & usage audit**: Estimates per-turn token overhead from always-on rule files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) and counts historical skill invocations from local session transcripts.
- **Non-destructive archive**: Moves unused user-managed skills into a sibling `skills-archive/` directory and restores them anytime with one click.
- **Safe deduplication**: Resolves duplicate skill entries across agent folders by unlinking redundant symbolic links or archiving duplicate user copies without deleting real source files.

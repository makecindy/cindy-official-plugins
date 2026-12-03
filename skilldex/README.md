# SkillDex

Visual catalog and token-budget auditor for local Agent Skills across Cindy, Claude Code, Codex, Cursor, and shared `.agents` skill directories.

## Features

- **Cross-agent skill gallery**: Discovers `SKILL.md` packages in `~/.cindy/skills`, `~/.agents/skills`, `~/.claude/skills`, `~/.codex/skills`, `~/.cursor/skills`, and `~/.gemini/config/skills`, extracting summaries, trigger commands, and sample prompts.
- **Token & usage audit**: Estimates per-turn token overhead from always-on rule files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) and counts historical skill invocations from local session transcripts.
- **Non-destructive archive**: Moves unused user-managed skills into a sibling `skills-archive/` directory and restores them anytime with one click.
- **Safe deduplication**: Resolves duplicate skill entries across agent folders by unlinking redundant symbolic links or archiving duplicate user copies without deleting real source files.

## Content Review

Open **Content Review** to check active skill packages on this device. Filter for possible poisoning, prompt injection or promotion, then expand a skill to see its installation sources, the matching file and line, and a short plain-text excerpt. Examples and quotations have their own filter. Findings are cues for manual review. The scan only reads local files.

English and Chinese rules inspect `SKILL.md` and bundled text, configuration and script files. Aliases to the same package are scanned once. Hidden entries, vendor dependencies and binary assets are outside the scan. Unreadable files, package-internal symlinks and limits are shown as coverage gaps. Each package is limited to 256 entries and 1 MiB of text, with up to 256 KiB per file. One source location is shown for each matched rule.

The read-only `skilldex_review_content` tool returns categories, rule IDs, installation sources, file and line locations and coverage information. Follow `nextCursor` until it is null. Verbatim evidence stays in the local view.

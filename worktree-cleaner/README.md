# Worktree Cleaner

Inspect and safely clean up linked Git worktrees left behind by coding agents, reclaim build cache space, back up untracked `.env` files, and prune stale Git metadata.

## Features

- **Cross-agent discovery**: Scans linked Git worktrees created under `.cindy`, `.codex`, `.claude`, `.cursor`, `.trae`, and local project roots without ever modifying primary repository checkouts.
- **Safety classification**: Separates worktrees into `Safe`, `Modified`, `Unpushed`, and `Missing` before any cleanup action.
- **Cache slimming**: Moves regenerable build caches (`node_modules`, `.next`, `.build`, `DerivedData`, `target`, `dist`, `venv`, and more) to the system Trash while keeping source files and Git history intact.
- **Untracked config backup**: Copies untracked `.env` or `local.properties` files back to the main repository checkout without overwriting existing files.
- **Trash-first cleanup**: Moves worktree directories to the operating system Trash / Recycle Bin after user confirmation, then runs `git worktree prune`.

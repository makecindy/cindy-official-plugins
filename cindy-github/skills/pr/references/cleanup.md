# Cleanup After Merge or Close

Read this after a pull request is merged or closed (`SKILL.md` section 6).

Run `node "<skill-dir>/scripts/pr-node.cjs" pr-cleanup-plan.mjs <PR_URL> --worktree <checkout> --fetch` from the primary checkout and follow its read-only plan:

- Only remove a worktree or local branch the plan says is safe (`canCleanupLocal`). Never delete remote branches or long-lived branches.
- `cindy_managed_worktree`: the worktree belongs to a Cindy task (including one made by `create_task_worktree`); Cindy removes the folder when that task is archived, so never run `git worktree remove` on it. **Still check its dirty state after merge:** when `archiveBlockedByDirtyWorktree` is `true`, uncommitted files block Cindy auto-archiving (and manual archiving would warn or push noise into the shared stash).
- `canFastForwardPrimary` without `canCleanupLocal`: the plan's only command fast-forwards the primary checkout, which is clean and already on the base branch. Run it, so the next change does not start from code that lacks this one.
- **Dirty isolated PR worktree after merge** (only when `merged` is `true` and `canCleanDeclaredNoise` is `true` — i.e., `localWorkNotInPr` is `false` and the target is not the primary checkout):
  1. Check whether a repository preview/editor or build process is still holding that worktree open (e.g. a game engine or IDE that will immediately re-dirty files); follow the repository's rules before cleaning.
  2. Clean **only**: (a) scratch/temporary files created by the agent during this task (logs, temp JSON/scripts, PR drafts), and (b) generated build/editor noise explicitly covered by the repository's documented cleanup command or noise allowlist in `AGENTS.md` / `CLAUDE.md`. Re-check `git status --porcelain`: if clean, report what temp/generated noise was cleared and that the task is ready to archive (for a non-Cindy sibling worktree, re-run `pr-cleanup-plan.mjs` so the now-clean worktree and branch can be removed).
  3. **Never discard user or unknown uncommitted changes automatically.** If any file outside agent scratch files and repository-declared noise remains (or when `localWorkNotInPr` is `true` or the target is the primary checkout), leave those changes intact, report the non-noise files separately from any known generated noise counts, note that they block auto-archiving, and let the user decide. Never stash or force-delete user changes.
- Closed without merging: ask the user before removing or discarding anything.

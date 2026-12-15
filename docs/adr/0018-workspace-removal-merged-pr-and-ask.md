---
status: accepted 2026-12-15 (T-84), the building session's decision; for the lead and the person to overturn
---

# Workspace removal: a merged PR counts, and the person may discard changes with one click

Amends ADR 0015. The person asked (T-84) that a ticket's workspace go once its
PR is merged, squash merges included, and that a workspace whose only
blocker is uncommitted changes be put to them with one click ("Remove anyway"
or "Keep") rather than skipped silently. Both reverse text in 0015, so this
says so instead of quietly bending it.

## Decision

1. **A merged PR is a third way to pass `requireMerged`.** Besides "the
   branch is in its base" and "the branch has no commits of its own", the
   check passes when the ticket's PR is merged. Only PRs whose head branch is
   the workspace's branch count (none for a workspace with no branch); a PR
   from a fork, or a stacked PR merged into another branch, with the same
   head branch name counts too (a known limit). An open or draft PR on the branch wins over a
   merged one. The state is read under the per-ticket lock from pulls'
   copy (`pulls.forTicket`), with the same function `workspaces.list` uses
   for its `pull` and `mergeOk`, so the list and the check can't disagree.
   Commits made on the branch after the PR merged are not compared (pulls'
   copy carries no head commit; the PR's detail has one, but reading it would
   be a GitHub call under the lock); a worktree's branch stays on removal, and a
   custom command keeps its own refusals. This reverses 0015's "a squash
   merge never counts as merged" and makes a custom workspace removable with
   "require merged" on once its PR is merged.
2. **A forced removal exists only as the person's click on an ask.**
   `workspaces.remove` still never forces. With `ask`, when uncommitted
   changes are the only thing in the way, it records an ask (one per
   workspace) for Needs you. `workspaces.removeAnyway` (approve,
   `agents: false`, not `proposable`) answers it: under the lock it re-runs
   every other check and removes with `git worktree remove --force`, or the
   custom command's `remove` with `force: true` when its `status` says
   `removeForce: true`. No trigger action calls it; core can't tell a paired
   browser from a feature's `ctx.as("user")`, so a test pins that nothing
   outside `features/workspaces/ui` names the verb. This reverses 0015's
   "Add a `force` option: not offered" for the person's own click, and
   "uncommitted work is never removed automatically" stands.
3. **The fingerprint pin.** An ask carries a fingerprint of the changes
   (`git status` with untracked files, and each path's size and times).
   Remove anyway passes the fingerprint the card showed; different changes
   refuse and refresh the ask, so the person discards only what they saw,
   in the shape of ADR 0014's and 0016's pinned approvals. Keep stores the
   fingerprint, and no ask comes again until the changes differ.

4. **A removal never reaches past its own folder.** Every removal (plain,
   asked or forced) refuses unless the folder's real path is its stored place
   below the project's real root (a link swapped in for a moved-aside folder
   would otherwise delete another ticket's work) and unless no other git
   worktree stands inside it. With changes, an entry that is another repository
   or a submodule refuses (no ask, nothing forced), and a forced removal also
   refuses initialised submodules. A custom workspace that is a git checkout
   gets the detached-HEAD and in-progress checks (rebase, merge, cherry-pick,
   revert, bisect) a worktree gets.

## Known rest

- A repo's own config can run a program under `git status` and `git diff`
  (`filter.<name>.clean`); dev-hub's git switches off the fsmonitor and hooks
  only. Emptying the filters would make Git LFS files read as changed.
- A process that writes between the last check and git's delete can lose that
  write; the fingerprint pins what the person saw, not the next second.
- Ignored files (`.env`, `node_modules`) go with the folder, forced or not, a
  repository cloned into an ignored folder among them; so do edits to files
  marked `skip-worktree`, which git doesn't report.

## Alternatives considered

- **Let triggers decide "merged by PR" and pass it in.** The caller would
  assert what the lock must check (0015's check-then-act race).
- **Discard the changes in dev-hub inside a custom workspace, then call the
  normal remove.** The command owns its folder; dev-hub only asks it.
- **A `force` option on the trigger action.** Removing work unattended stays
  out; the ask costs one click.

## Consequences

- Approved triggers with "require merged" now also remove a worktree whose PR
  is merged (its branch stays) and, with "worktrees only" off, a custom
  workspace whose branch's PR is merged, which before always refused; the
  custom command's own remove keeps its refusals (an example adapter's refuses unpushed
  commits). No re-approval is asked; the lead or the person may want one.
- An example adapter needs `removeForce` in `status` and a `force` path in
  `remove` for Remove anyway to work there; without it the card says so.
- Spec: `docs/specs/workspace-cleanup-ask.md`.

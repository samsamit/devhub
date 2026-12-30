---
status: accepted 2026-12-16 (T-93), the building session's decision; for the person to overturn
---

# Branch sync: dev-hub moves a person's branch only by a checked transaction

With T-93 dev-hub updates a branch the person works on, with nobody watching.
Until now it made and removed worktrees of its own and never moved a branch.
What it may do there is hard to take back once people rely on it.

## Decision

1. **Two moves only**: a fast-forward to the remote's tip, and a replay of
   local-only commits on it when every one applies cleanly. Anything else is
   reported. Nothing is pushed, stashed, reset or discarded.
2. **The replay is computed away from the checkout** (`git merge-tree`,
   `git commit-tree`), so a conflict leaves nothing to abort.
3. **The move is one prepared ref transaction** with the old tip it expects,
   around git's two-way `read-tree`. It holds the branch and `HEAD` while the
   folder is checked, and refuses when the branch moved, a file was edited or a
   file is in the way. dev-hub checks ignored files itself:
   git overwrites those.
4. **Commits the remote once had and dropped are never replayed.**
5. **The setting pins how the repo connects** (the remote's URL and the
   repo-level config that names programs, proxies and credentials), because
   git runs unattended with the person's sign-in. What is pinned is shown.
6. **Off by default, the person's to switch on**; agents propose it.

## Alternatives considered

- **`git pull --rebase` in the folder.** A conflict leaves the person's folder
  mid-rebase; hooks run; an ignored file can be overwritten.
- **`git merge --ff-only` for the fast-forward.** It moves whatever branch is
  checked out at that instant, not the one compared, and the replay would need
  a second way.
- **A merge commit when both sides have new commits.** Keeps every hash, but
  fills a history that is kept linear, unasked. `rebase: false` leaves it to
  the person.
- **A temporary worktree for the replay.** A full checkout each time.

## Consequences

- A replay gives local commits new hashes. The old tip stays at
  `refs/dev-hub/before-sync/<branch>` and in the reflog.
- Workspaces' "merged" (ADR 0015, 0018) also accepts a branch whose commits are
  in the base by patch, since a replay changes their hashes. This amends ADR
  0015: a trigger approved before this with "require merged" now removes those
  worktrees too. The branch stays, and a branch with a merge commit of its own
  never counts by patch.
- Signed local commits and merges are left to the person.
- A repo whose connection settings change needs its sync setting saved again.
- Spec: `docs/specs/branch-sync.md`.

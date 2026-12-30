---
status: accepted 2026-12-14 (T-55), approved by the person; amended by ADR 0018 (T-84): a merged PR counts as merged, and the person may discard changes with one click; amended by ADR 0020 (T-93): the same commits under other hashes count as merged
---

# Automatic workspace removal, only with the person's approval

`workspaces.remove` is `approve` risk, and its code comment says "Deleting a
folder of work is the person's call, never an agent's or automatic"
(`features/workspaces/verbs/workspaces.ts`; `docs/specs/workspaces.md`,
section 3.4: "dev-hub offers it; never removes on its own"). Triggers
(`docs/specs/triggers.md`) can remove a workspace once its branch is merged,
and the person asked for that (T-55): a merged ticket's worktree is cleanup
the person would otherwise do by hand.

Removing a folder is hard to undo, so this amends the rule instead of
quietly bending it.

## Decision

1. **`workspaces.remove` takes `requireMerged`** (boolean, default false for a
   person's own call). When true, the merge check (`git merge-base
   --is-ancestor <branch> <base>`) runs inside `removeNow`, under the
   workspaces feature's per-ticket lock (`oneAtATime` in
   `features/workspaces/workspaces.ts`), together with the checks for
   uncommitted changes and live sessions. A branch with 0 commits ahead of its
   base passes; any other unknown merge state refuses. A squash merge, or a
   local base that is behind, never counts as merged (a known limitation). There is no check-then-act race
   between a trigger's earlier read and the removal.
2. **A trigger may remove a workspace only with the person's approval.** The
   action is class `yours`: only the person may switch on a trigger that holds
   it, and in an all-projects trigger only with the pinned opt-in (ADR 0014).
   The options are part of the definition hash, so changing them needs a new
   approval. An agent can still never call the verb (it is `approve`).
3. **The action's options:**
   - **require merged**, on by default;
   - **worktrees only**, on by default: a `custom` workspace (the person's own
     command) is left alone unless the person turns this off. With it off, a
     custom workspace is removed only if "require merged" is also off, since
     its merged state is unknown and unknown refuses;
   - **no uncommitted changes**, always: untracked files count, and the verb
     refuses without them being a setting.
4. **The branch stays.** Removal uses `git worktree remove` without `--force`,
   as now. The run's note, and the ticket comment if the trigger also
   comments, report what was removed.
5. **The rule is amended, not dropped.** "Never an agent's" stands. "Never
   automatic" becomes "automatic only through a trigger the person approved".
   The verb's description and `docs/specs/workspaces.md` say so when slice 6
   lands.

## Alternatives considered

- **A trigger only tells the person "T-41's workspace is ready to remove", with
  a Remove button on the card.** Safest, and nothing amends the rule, but it
  leaves the cleanup to a click each time, which is what the trigger was asked
  to take away.
- **Check `merged` in the trigger, then call `remove`.** The branch or folder
  can change between the read and the removal (a commit, a session starting).
  Only a check under the lock is sound.
- **Add a `force` option.** Not offered: uncommitted work is never removed
  automatically.
- **Let an agent configure removal in an all-projects trigger.** Refused;
  all-projects scope and `yours` actions are the person's alone.

## Consequences

- `workspaces.remove`'s input gains `requireMerged`; the existing UI call is
  unchanged.
- A removal that fails a check records the trigger's run as `failed` or
  `skipped` with the reason, and the item stays for the person.
- A custom workspace needs "worktrees only" off to be removed at all, and
  "require merged" off too, because its merged state is unknown
  (`docs/specs/workspaces.md`, section 3.4).
- A squash-merged branch is not seen as merged, so its workspace stays for the
  person.
- `git worktree remove` deletes the folder's ignored files too (`.env`, local
  config); only uncommitted tracked and untracked-not-ignored changes refuse. The
  action's text, the dry run and the editor say so.
- Under the same lock the removal also refuses a worktree whose HEAD is detached
  with commits no branch has, and one with a rebase or merge in progress: a
  branch that is merged says nothing about those.

## As built (slice 6)

Matches the decision. Details: `workspaces.remove` answers a `report`, which the trigger records
as the action's note and offers to later actions as `{workspace.report}`; a refused removal
makes the actions after it `skipped`; the verb's description carries the amended rule. A
branch's merge state is read once, by the code `workspaces.list` uses, so the check and the
list can't disagree.

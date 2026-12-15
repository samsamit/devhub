# Workspace cleanup: ask with one click, and a merged PR counts (spec)

T-84, asked for by the person on 2026-12-15. Builds on workspaces.md (3.4)
and triggers.md (slice 6, ADR 0015). In acme, once a ticket's PR is merged
the person needs neither its workspace nor its sessions,
even when it has uncommitted changes; asked how dev-hub should handle that,
they chose "ask me with one click". ADR 0018 amends ADR 0015 for both parts.

## 1. Part 2 first: "merged" knows about the PR

- **`pull`**: `workspaces.list` gives each workspace the state of its
  ticket's pull request: `merged`, `closed`, `open`, `draft` or `none`, or
  null when the pulls feature is off or can't be read. One
  `pulls.forProject {open: false}` per list (its PRs and ticket matches); one
  `pulls.forTicket` under the lock. Both go through one function,
  `pullStateOf(prs, branch)`. The PRs that count are those whose head branch
  is the workspace's branch, and only those (a workspace with no branch has
  none). The state is the best one's (open, draft, merged, closed), so a
  follow-up PR open on the same branch wins over a merged one. Known limit: a
  PR from a fork, or a stacked PR merged into another branch, with the same
  head branch name counts. `pull` reads `none` also before pulls has matched
  tickets (start-up), so a condition on `none` can fire early.
- **`mergeOk`**: `workspaces.list` also gives the verdict `requireMerged`
  uses, computed by the same code as the check under the lock: the branch is
  merged into its base (git), has no commits of its own, **or** its `pull`
  is `merged`. Triggers' `removalPlan` reads `mergeOk` and no longer rebuilds
  the rule. A squash-merged PR counts; a custom workspace whose PR is merged
  can be removed with "require merged" on. `merged` stays git's alone;
  `ready` is: done, nothing uncommitted, and not known to be unmerged, or its
  PR is merged. Commits made on the branch after its PR merged stay on the
  branch, which removal keeps: pulls' copy (`forTicket`'s `PrSchema`) carries
  no head commit to compare (the PR's detail has one, but reading it would be
  a GitHub call under the lock).
- **The trigger subject** `pull` ("Ticket's pull request"), enum
  `merged`/`closed`/`open`/`draft`/`none`, on the workspace kind. No value
  (pulls off) leaves it out of the facts, so a condition on it fails. No new
  feed: the 10-minute re-read and the existing events see a merge.
- **A preset**: "Remove a ticket's workspace once its PR is merged": `pull
  is merged`, `ticket.category is done`, `session is none`, 10 min → remove the workspace
  (`requireMerged` on, `worktreeOnly` off), comment the report. acme's
  trigger is this preset.

## 2. Part 1: ask when only uncommitted changes block it

### 2.1 Words

- **Ask**: a removal waiting for the person because uncommitted changes are
  the only thing in its way. One per workspace at most. Stored in
  `workspaces_asks` (migration): workspace, project, ticket, the files (at most
  50, with the count), the fingerprint, who asked (the trigger's name), the
  `requireMerged` it was asked with, when, and `kept` (null, or the
  fingerprint the person kept).
- **Fingerprint**: SHA-256 over `git status --porcelain=v1 -z
  --untracked-files=all --no-renames --ignore-submodules=none`, the staged
  blob ids (`git diff --cached --raw -z --no-abbrev --no-renames`) and, for each
  path in the status, `lstat`'s size, mtime, ctime (ns) and inode, so any edit
  after the person looked changes it, an index swapped under an unchanged file
  included. A path git lists that can't be `lstat`ed (and isn't a deletion), or
  a status that fails or warns it could not open a directory, is refused ("its
  changes can't be read"), never read as clean. More than 5,000 changed entries
  make no ask: the removal is refused with the count. The ask keeps its first
  `askedAt` while it is refreshed open (cards keep their place) and is new after
  a Keep.

### 2.2 Verbs (workspaces)

| Verb | Risk | Agents | Does |
| ---- | ---- | ------ | ---- |
| `workspaces.remove` | approve | no | Gains `ask` (default false) and `askedBy` (a label, the trigger's name; only the person or a trigger they approved can call it). With `ask`, when every other check passes and uncommitted changes are the only thing in the way, it stores or refreshes the ask and answers `{removed: false, asked: true, report}` instead of refusing. A kept ask with the same fingerprint answers `{removed: false, asked: false, report: "you chose to keep …"}` and posts nothing. |
| `workspaces.asks` | read | yes | The open asks, `{projects: [{id, name, asks}]}`, every project's or one's (`scope: {project: "projectId", lists: "projects"}`). |
| `workspaces.diff` | read | yes | The uncommitted changes of one workspace: per file (at most 500), its status, the patch and a note for the person's eyes ("Too large to show", "A binary file", "Symlink to <target>", "Can't be shown", "Its staged version differs and goes too"), a `truncated` flag, the `count` and the `fingerprint` of the changes it was read from (the ask's, when they match). Tracked files come from `git diff HEAD` with fixed flags (`--no-renames`, `a/` and `b/` prefixes, no external diff or textconv, submodules shown), the nth patch paired with the nth path of the same call's `--raw -z`, never by reading a header; 256 KB of patches in all. An untracked file is shown as added only when it is a regular file under 64 KB, opened without following a link, whose real path is inside the workspace; a symlink only as its link text. Git runs with the cut environment as every other call. |
| `workspaces.removeAnyway` | approve | **no** | `{projectId, workspaceId, fingerprint}`: answers an open ask by discarding the changes and removing the workspace. Not `proposable`. |
| `workspaces.keep` | write | **no** | `{projectId, workspaceId}`: the person keeps it. The ask leaves Needs you and is remembered by its fingerprint: no ask comes until the changes differ. |

Every one of them has `scope: {project: "projectId"}`.

Events: `workspaces.ask {ask}` (new or refreshed) and `workspaces.askGone
{projectId, workspaceId, how: "answered" | "withdrawn", answer?: "removed" |
"kept"}`. The ask goes
(`withdrawn`) when its workspace is removed or forgotten in any other way,
(`answered`) on Remove anyway or Keep.

### 2.3 Remove anyway, under the per-ticket lock

1. An open ask for that workspace in that project, else refused.
2. Every hard check of `removeNow` again, with the ask's `requireMerged`: a
   live session in it, a rebase or merge in progress, a detached HEAD with
   commits no branch has, not merged. Any of them refuses; the ask stays.
3. The workspace's real path is inside the project folder (as when made).
4. The changes now: none → a plain removal; the same fingerprint → a forced
   one; another → refused ("the changes differ from what you saw; look
   again") and the ask refreshed with the new files, so the card shows them.
5. Worktree: `git worktree remove --force -- <path>` (one `--force`: a locked
   worktree still refuses). Custom: see 2.4. The branch stays.
6. The ask and the workspace are forgotten; `workspaces.removed` as today.

Nothing else discards changes: `workspaces.remove` never forces, and an agent
can call neither `remove` (approve) nor `removeAnyway` (approve, agents no).
Core can't tell a paired browser from a feature's `ctx.as("user")`, so
`tests/architecture.test.ts` pins that no code outside
`features/workspaces/ui` and the verb's own file names `workspaces.removeAnyway`
(ADR 0018).

Refusals that hold for every removal, plain, asked or forced (T-84 review):

- **Where it stands**: the folder's real path must be its stored place below the
  project's real root; a link anywhere below the root (a folder moved aside
  and another ticket's put in its place) refuses `remove`, `removeAnyway` and
  `diff`. A folder that is gone still passes (the prune path).
- **Nested work**: another git worktree inside the folder (an ignored folder
  hides it from status) refuses, plain or forced. With changes, a status entry
  that is a directory (another repository or a submodule) refuses: no ask is
  made and nothing is forced ("it holds another git repository"). Forced, an
  initialised submodule (`<git-dir>/modules`) refuses.
- **In progress**: a rebase, merge, cherry-pick, revert or bisect, and a
  detached HEAD with commits no branch has, refuse for a custom workspace that
  is a git checkout too (not only a worktree).
- **Ignored files go**: a removal, forced or not, deletes the ignored files
  in the folder (`.env`, `node_modules`) with it.
- **A click is a fresh check**: Remove anyway re-reads a custom command's
  `status`. A `removeForce` that differs from the ask's refreshes the ask and
  refuses ("look again"); a status error refuses with that error; with no
  changes now it is a plain removal whatever the ask said. It checks for a live
  session again just before it deletes. Keep runs under the same lock and can't
  be overwritten by an ask made meanwhile.

### 2.4 Custom commands: the force contract

- `status` may answer `removeForce: true`: "my `remove` discards uncommitted
  changes when asked". Read when the ask is made (one `status` run under the
  lock; a status error counts as no) and stored on the ask, and read again on
  Remove anyway when there are changes.
- `remove` with force gets `"force": true` on its standard input (protocol
  stays 1; a command that ignores it refuses changes as before, which is
  safe). Its other refusals stay.
- Without `removeForce`, the card says "Your workspace command can't remove
  a workspace with changes" and Remove anyway is out of use; Keep works.
- An example adapter: the person's change (proposed in the docs and the report:
  answer `removeForce: true` in `status`; in `remove`, skip the dirty check
  when `.force` is true).

### 2.5 The trigger

`removeWorkspace` no longer skips for uncommitted changes. `removalPlan`
keeps its other early skips (custom with worktrees only, a live session, not
`mergeOk`). It calls `workspaces.remove` with `ask: true` and `askedBy` (the
trigger's name):
removed → `done`; asked → `skipped` "asked you in Needs you: N files with
uncommitted changes"; kept → `skipped` with the verb's report. The actions
after it are skipped as for any removal that didn't happen. No new option and
no hash change: asking removes nothing. The dry run says "Would ask you first:
N files have uncommitted changes" (it can't tell changes the person kept: those
read as an ask). A skipped removal is not retried until the item stops matching
and matches again, so the trigger asks again only when it fires again, and then
only if the changes differ from the ones kept. The run's notice folds as today's
(one per trigger).

### 2.6 The card (Needs you, `defineFeatureUi({ needsYou })`, kind `workspace`)

- Heading: the ticket's key and title, the project, the trigger that asked,
  and Open (the ticket).
- "Remove this workspace? It has uncommitted changes in N files, which would
  be lost.", the path, and that the folder goes with the files git ignores
  (`.env`), commits staying on the branch (worktree).
- The files: a word (New, Changed, Deleted, Conflict) and the path, the first
  8, then "and N more".
- "Show the changes": a collapsible that loads `workspaces.diff` and draws
  each file with core's `PatchView`.
- **Keep** (outline) and **Remove anyway** (destructive), one click each, in a
  foot that stays in view. The card is the question, so no second dialog asks
  it (`DESIGN.md`). Remove anyway passes the fingerprint of what is on screen.
- Other changes than the person first saw (a refusal, or a refreshed ask): the
  card says so and opens them, and Remove anyway is out of use until they have
  been on screen for a second. What was seen is kept per ask, so stepping to
  another card and back changes nothing. A refusal reads open changes again.
- A custom command without `removeForce`: Remove anyway is out of use with the
  reason; **Remove if clean** calls `workspaces.remove`, which never discards
  anything, for once the person has committed or discarded the changes.
- A refusal shows on the card, which stays. Decided elsewhere: the deck's own
  note, as for rooms' cards.
- No drag or arrow key answers it (needs-you.md 11).

## 3. Not in this

A Remove anyway on the ticket page or in Project settings; deleting the
branch; discarding changes by dev-hub inside a custom workspace (the command
owns its folder); the adapter's own refusals (unpushed commits, a process in
the folder).

## 4. Docs that change as it lands

workspaces.md (3.2 status/remove, 3.4, the verb table, decision 5),
triggers.md (the workspace subjects, the action's text, preset list),
needs-you.md 11 ("The kinds today"), CONTEXT.md (Ask, Fingerprint), ADR 0015
(points to 0018), the board's D28.

## 5. Slices

1. Part 2 (server): `pull` in `workspaces.list`, `requireMerged` by PR, the
   trigger subject, `mergeOk` in `removalPlan`, the preset.
2. Part 1 server: the ask table, `remove {ask}`, `asks`, `diff`,
   `removeAnyway`, `keep`, events, the custom force contract, the trigger's
   ask.
3. Part 1 UI: the card.

## 6. Tests (at the verb seam, real git in temp folders, never a real workspace)

- `pull`: only the branch's PRs count; open over merged; none; pulls off →
  null; no branch → none.
- `requireMerged`/`mergeOk`: a squash-merged PR (branch not an ancestor)
  passes; an open PR on the branch refuses; a merged PR from another branch
  doesn't count; custom with a merged PR passes.
- No code outside `features/workspaces/ui` and the verb's file names
  `workspaces.removeAnyway` (in `tests/architecture.test.ts`, which also asserts
  the definition is among the hits).
- `remove {ask}`: changes only → asked, ask stored, event; changes plus a
  session → refused, no ask; kept same fingerprint → not asked; kept then
  changed → asked again.
- `removeAnyway`: agents refused; no ask refused; changed fingerprint refused
  and the ask refreshed; same fingerprint removes a dirty worktree; clean
  removes; a session now in it refuses; custom without `removeForce`
  refused, with it the command gets `force: true`.
- `keep`: agents refused; the ask answered; after a Keep, Remove anyway on the
  stale card is refused and the folder stands.
- The refusals of 2.3: a link swapped into the stored place (remove, remove
  anyway and diff, the other folder intact); a nested repository (no ask); a
  worktree inside an ignored folder; a custom detached HEAD; `removeForce`
  changed since the ask (refreshed, refused); a custom workspace clean now
  removed plainly; a staged blob swapped under an unchanged file changes the
  fingerprint; 51+ files list 50 with the full count; more than the cap refuses.
- `diff`: a deleted file, staged and unstaged, an odd name, a file over 64 KB,
  the 256 KB cap (`truncated`), a repo config with `diff.noprefix` and an
  external diff that never runs; its fingerprint is the ask's.
- A removed project's asks go (`projects.removed`); a plain removal or a
  workspace made again withdraws an open ask.
- The trigger: asked → skipped with the note, later actions skipped; the
  `pull` subject fires a trigger.
- The card: renders files, Keep and Remove anyway call their verbs with the
  fingerprint; out of use without force.

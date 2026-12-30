# Branch sync: a project's main branch follows its remote (spec)

T-93, asked for by the person on 2026-12-16: dev-hub keeps a project's main
branch up to date by itself, as a switch in the project's settings; when it
can't, it asks the person or starts an agent to look into it. What dev-hub's
git may do to the person's branch is ADR 0020.

## 1. The words

- **Sync**: one pass over one project: fetch, compare, and move the local
  branch when that is safe. It never pushes.
- **Sync setting**: per project, off by default (section 3).
- **Local commits**: commits on the local branch the remote's doesn't have.
  Normal here: sessions merge tickets into local main and nobody pushes.
- **Problem**: what keeps a needed update from happening. At most one open
  per project.

## 2. The feature

`features/sync`, `requires: ["projects"]`, in the default set (it does nothing
until a project switches it on). It uses `sessions` when that runs, through
its verbs. Tables: `sync_projects` (setting, pin, last result) and
`sync_problems` (one row per project at most).

| Verb | Risk | Agents | Does |
| ---- | ---- | ------ | ---- |
| `sync.status` | read | yes | Per project (one or all): the setting, the last result, the open problem. `scope: {project, lists: "projects"}` |
| `sync.options` | read | yes | The repo's remotes and branches and what null resolves to, for the form |
| `sync.setSetting` | write | **no**, `proposable` | Sets it (section 3) |
| `sync.now` | write | yes | Runs a sync now and answers with the result. Refused while the setting is off. It can do no more than the timer does |
| `sync.skip` | write | **no** | The person skips the open problem (section 6) |
| `sync.investigate` | write | **no** | The person starts the agent session for the open problem (section 6) |

All have `scope: {project: "projectId"}`.

Events, each with the changed item: `sync.status {project}` (as `sync.status`
lists it, on any change: setting, result, problem), and `sync.moved
{projectId, branch, remote, from, to, how: "fastForward" | "rebase", commits}`
when the branch moved. Triggers have no item kind for it yet (section 9); the
lead reads `sync.status`.

## 3. The setting

| Field | Default | |
| ----- | ------- | - |
| `on` | false | |
| `remote` | as `pulls` picks: `gh repo set-default`'s, else `upstream`, `origin`, the only one | Any host, not only GitHub. Null resolves when saved |
| `branch` | the remote's HEAD branch, else `main`, else `master` | Must exist locally. Never "the current branch" |
| `everyMinutes` | 30 | 5 to 1440 |
| `rebase` | true | With new commits on both sides, replay the local ones on the remote's when that is clean (4.3). Off: that is a problem |
| `onProblem` | `ask` | `ask`: a card in Needs you. `agent`: a session looks first |

`remote` and `branch` are stored as names, so nothing later changes which
branch is moved. Only the person sets it. Agents propose it with
`settings.propose`; turning it on, `rebase` on and `onProblem: agent` are
marked as widening.

**The pin.** Sync runs git unattended with the person's sign-in, and a repo's
own config (which a session may edit) can name programs and proxies. Saving
stores a hash of the repo-level config (`local` and `worktree` scope, included
files too) that decides where git connects or what it runs: `url.*`, `http.*`,
`credential.*`, `protocol.*`, `filter.*`, `merge.*.driver`, `core.sshCommand`,
`core.gitProxy`, `core.askPass`, `fetch.bundleURI`, `extensions.partialClone`,
what names a program or host of git-lfs's, and the `url`, `proxy`,
`uploadpack`, `vcs`, `promisor` and filter of the remote and of any other one
git fetches missing objects from (a promisor). The person's global config isn't pinned. A different hash
stops sync before the fetch (problem `connection`) until the setting is saved
again.

What is pinned is shown, every key with its value, in the form and as a field
of a proposal (marked as a command and as widening when a key other than the
URL is set), so nobody approves a program they didn't see (ADR 0016). The
approval carries the pin back through an `internal` input (`withPins`) and the
verb refuses another one. The stored lines are the field's current value, so a
changed connection can be proposed again. A URL shows without its user and
password, and an `http.*.extraHeader` as "hidden, may hold a secret". When the
pin differs and something is hidden, the proposal says that the hidden part may
have changed.

## 4. A sync

One at a time per repo (its common git folder). Git runs through core's runner
with the cut environment plus what reaching a remote needs (`SSH_AUTH_SOCK`,
proxies, `gh`'s variables), no prompts, hooks, fsmonitor and
`core.alternateRefsCommand` off, replace refs off, submodules not followed,
and no program of the project's folder standing in for git. The prepared
transaction (4.4) needs a process whose input stays open, which core's runner
doesn't do: the feature starts that one `git update-ref` itself, in core's cut
environment. Every git of sync's that takes too long gets SIGTERM, on which it
removes its lock files, and SIGKILL only ten seconds later; dev-hub's own end
sends SIGTERM.

### 4.1 Fetch and compare

1. The folder is a git repo, the remote and the local branch exist, the pin
   holds. A branch that is a symbolic ref to another (an alias kept after a
   rename) is `missing`: moving it would move the other one.
2. `git fetch --no-tags --no-prune --no-write-fetch-head
   --no-auto-maintenance --refmap= <remote> +refs/heads/<b>:refs/remotes/<remote>/<b>`. One remote-tracking ref changes;
   the empty refmap keeps the repo's own refspecs (a mirror's) from writing
   local branches.
3. `ahead` and `behind` from `rev-list --left-right --count`.

### 4.2 What each state does

| State | What runs | Result |
| ----- | --------- | ------ |
| Same | nothing | `ok` |
| Ahead | nothing | `ok`, "3 local commits not on origin". Never a problem |
| Behind | fast-forward (4.4) | `ok`, moved |
| Both, `rebase` on, clean | replay (4.3), then 4.4 | `ok`, moved |
| Both, conflict | nothing is written but loose objects | problem `conflict` with the files |
| Both, `rebase` off, or 4.3 refuses | nothing | problem `diverged` with the reason |
| Both, and the remote dropped commits it had (a force push) that local still has | nothing | problem `rewritten` |

**What blocks the move** is looked at only when the branch has to move, so a
dirty folder that is up to date is no problem:

| Found | When the branch is checked out in the project's work tree | When it isn't |
| ----- | --------- | ----- |
| Uncommitted changes to tracked files (or an unmerged index); a submodule's own state doesn't count | problem `dirty` with the files | no matter |
| A merge, rebase, cherry-pick, revert or bisect in progress | problem `inProgress` | only a rebase or bisect of this branch, in any work tree |
| A file in the way: anything git doesn't track at a path the update adds, at a parent of one, or inside a directory the update replaces by a file; or an edit hidden from status | problem `inTheWay` with the files | no matter |
| A dev-hub session at work in the folder | `waiting`, no problem (4.5) | no matter |
| Another work tree has the branch checked out (a ticket's, say) | - | problem `elsewhere` with its path |

Untracked files elsewhere don't block. Detached HEAD or another branch in the
project folder: the branch's ref moves and no file is touched.

**Errors.** Can't sign in → problem `signIn` with git's line. Can't be
reached → `unreachable`: shown, tried again at the next interval, a problem
once it has lasted a day. Another git holds a lock (an editor, a terminal) →
`busy`: again in a minute, a problem after five in a row. The remote has no such branch, or the
local one, the remote or the repo is gone → `missing`. Anything else git says
→ `failed` with its line.

### 4.3 The replay (a rebase that can't stop halfway)

Local commits are replayed on the remote's tip one by one with `git merge-tree
--write-tree --merge-base=<parent>` and `git commit-tree`, keeping author, date
and message. It writes objects only: no work tree, no index, no ref. A conflict
ends it with nothing to abort. A commit the remote's history has as the same
change under another hash is left out, also when the remote changed or reverted
it since: that came later and counts. The match is exact, whitespace and
place in the file included, and one for one (`core/patches.ts`). An empty commit of the person's stays.

Workspaces tells a ticket's branch is merged by its commits being in local
main, and a replay gives those new hashes. So workspaces' check also counts a
branch as merged when each of its commits is in the base as the same change,
by the same match. A merge commit of the branch's own counts as not there.

It refuses (problem `diverged`, with the reason) when a local commit is a merge
or is signed (the replay would drop the signature), when there are more than
200, when the histories share no commit, when an author or message isn't valid text
(it would be garbled), or when git is older than 2.40.

**Rewritten remote.** Some local-only commits may be ones the remote once had:
those reachable from an earlier tip of the remote-tracking ref (its reflog and
the last tip sync stored). Replaying them would bring back what someone
removed. Any such commit makes the state `rewritten`, with `rebase` on or off.
With nothing new on the remote there is nothing to update, so it reads as
ahead; sync remembers the earlier tip while local has commits of it.

### 4.4 The move

The only step that changes the person's branch or files.

1. `git update-ref --stdin` prepares one transaction: the branch from exactly
   the tip that was compared to the new one, and for a replay the old tip kept
   at `refs/dev-hub/before-sync/<branch>`. Prepared, it holds the branch's lock
   and `HEAD`'s (through the branch when it is checked out, else by verifying
   `HEAD` in the same transaction): a commit or a branch switch someone makes
   now fails and is not lost. A branch that moved since the compare refuses
   here, and the sync ends as `busy`.
2. Under that lock, everything of 4.2 that blocks a move is checked again: which
   branch each work tree has, the folder's state, the sessions. This check is
   the one that counts; the earlier one only gives the reason sooner. A sync
   switched off, set anew or stopped meanwhile ends here too, with nothing moved.
3. If the branch is checked out: `git read-tree -m -u <old> <new>`, git's own
   two-way merge, which refuses rather than overwrite an edit or an untracked
   file (`inTheWay`). Git does overwrite ignored files, so step 2 looks for
   those itself.
4. Commit the transaction; or abort it, if step 2 or 3 refused.

**Why nothing is lost.** Never run: push, reset, checkout, clean, stash, merge
or rebase in the work tree, a forced ref without its expected old value,
anything in another work tree. The old tip stays in the branch's reflog, and
after a replay under its own ref.

### 4.5 A session in the folder

A session `starting`, `running` or `waiting` whose folder is in the work tree
(git's top level for it is the same; any project's; a subsession counts where
its top session runs) holds the move. A session in a ticket's own worktree
doesn't, though that lies inside the project folder. An idle session doesn't. The fetch still runs. The result is
`waiting`, naming the session; sync runs again when it stops working. No card:
a session waiting for the person has its own. `sync.now` from a session that
holds the move itself answers that it runs once the session stops working.

## 5. When it runs

- Ten seconds after start-up (sessions are back by then), when the last sync is
  older than the interval or didn't end well; and at once when the setting is
  saved.
- Every `everyMinutes`; every 15 minutes while something blocks it.
- When a session that held it, or one started for its problem, stops working or
  is removed; at most once a minute, later rather than not at all.
- `sync.now`, from the settings, the card, the CLI or an agent.

A removed project's setting and problem go with it. A hidden one syncs like any.

`stop` waits for a move under way and tells of it, not for a fetch; what a fetch
brings after it changes nothing.

## 6. A problem

`{kind, message, files (at most 50), count, since, state, session}`. `dirty`,
`inProgress` and `elsewhere` are often someone at work: they become a problem
once they have stood for 15 minutes. The rest are one at once.

- **One per project.** A later sync that finds another problem changes the open
  one in place. A sync that succeeds, or the setting switched off, removes it.
- **`key`**: what blocks it: the kind, the reason for `diverged`, the files for
  `conflict` and `inTheWay`. Not the files of `dirty` (someone at work) and not
  the tips, so more commits on either side don't ask again.
- **Skip** keeps the key: no card and no session for it until a sync has
  succeeded or the setting is switched off, also when something else blocked
  the sync in between. Another key is a new problem, with the 15 minutes again.
- **`ask`**: a card in Needs you.
- **`agent`**: dev-hub starts one session for the problem. When it stops
  working, a sync runs; only if that one is still blocked does the card come,
  with a link to the session: its last message is its report. `signIn`,
  `connection`, `missing` and `unreachable` are the person's to fix and go
  straight to a card. A problem gets one session, whatever it
  changes into; a project gets at most 3 in 24 hours. After that, or when the
  session can't start, the card comes straight away. None starts while the last
  one still works: the problem is given to that one.

**The session.** `sessions.start` as the person, in the project folder, in
the `default` mode, named outright so the start mode never loosens it: what it
does to files and git asks the person. Its prompt gives the branch, remote, state and counts, the files as
quoted data, and these rules:

- Find out why, and whose the changes or commits are, before changing anything.
- Resolve conflicts by rebasing the local commits on the remote's, on a new
  branch in a git worktree of its own, not in the project folder. No merge
  commit: it would stop every later sync.
- Never push, force, reset, clean, stash or discard; never rewrite or delete
  the branch, or touch another worktree.
- Moving the branch itself is the person's yes, by one command that first checks
  the branch is still where the session found it, so a commit made meanwhile
  isn't lost.
- dev-hub syncs again when the session stops working. End with a short report: what was
  wrong, what it did, what is left.

Text from git (paths, error lines) is data in the prompt and on the card:
quoted, control characters escaped, cut to a length.

## 7. What the person sees

- **Project settings → Branch sync** (group Git): the state in one line ("Up to
  date with origin/main, 3 commits not on origin", when it was checked), the
  problem when there is one, Sync now; then the form. When how the repo connects
  has changed, what was and what is now, and Accept the change. Without a repo
  or a remote it says so in place of the form.
- **The project's row in the sidebar** (a badge on `project`), only while sync
  is on and there is something to say: commits behind, or a mark for a problem
  or a remote not reached for a day. Local commits show in its label, not as a
  mark: they are normal. It opens the part above.
- **Needs you** (kind `sync`): the project and branch, what blocks it in a
  sentence, the files, what to do about it by hand, and **Skip**, **Look into
  it** (starts the session; or Open session, when there is one; or Open
  settings, where only those solve it) and **Try again**. The filled button is
  the one that helps for that kind. What Skip and Look into it do is written
  under them.

## 8. Slices

1. The engine: git, fast-forward, the setting and its pin, `status`, `options`,
   `setSetting`, `now`, the timer, the events. Both sides with new commits is
   `diverged`.
2. The replay, `rewritten`, and workspaces' merged check.
3. Problems: the row, the key, the 15 minutes, `skip`, `investigate`, the
   session.
4. UI: the settings part, the badge, the card; the default set.

## 9. Not in this

Pushing; syncing more than one branch; updating ticket branches after main
moved; stashing; creating a missing local branch; running on a merged PR or
git events; a trigger item kind for sync (the events are there when it is
missed).

## 10. Known limits

- With git older than 2.46 a branch switch in the project folder in the instant
  a branch that isn't checked out moves isn't held off. The same goes for a
  linked work tree with any git. The switched folder then shows the update as
  changes.
- A terminal `claude` or an editor in the folder isn't seen; git's locks and
  refusals still hold.
- Git can fail while writing files (a full disk, Git LFS offline): the branch
  stays, and files already written show as changes. The problem says so.
- Killed in the middle of a move (power loss), git may leave a `.lock` file,
  which the next sync reports, or files ahead of the branch, which show as
  changes. No commit is lost.
- A worktree made from local commits that were replayed keeps the old ones;
  its next rebase drops them as already there.

## 11. Tests (at the verb seam, real git in temp folders, a bare repo as remote)

- Each row of 4.2, and that refs, files and reflog are as they were when it
  refuses.
- Behind with the branch checked out, not checked out, detached; an untracked,
  an ignored and an `assume-unchanged` file in the way, their content intact.
- Replay: author and message kept, a change the remote has dropped, the old
  tip kept; workspaces reads a replayed ticket branch as merged; a merge, a signed commit, a force-pushed remote refused.
- A commit and a branch switch made during the move, and a branch moved since
  the compare. An ignored directory where a file arrives, an ignored file where
  a directory does, an ignored file in a tracked directory that becomes a file.
- A mirror refspec in the repo's config moves no branch; nothing is pushed.
- The pin: a changed URL or `core.sshCommand` stops before the fetch.
- Setting: agents refused, proposed and approved, defaults resolved.
- The timer with a hand-moved clock; a session holding and letting go.
- Problems: one per project, the 15 minutes, skip and its key, one session, the
  day's limit, the fallback card.

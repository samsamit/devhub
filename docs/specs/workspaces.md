# Workspaces: each project says how a ticket gets its own place (spec)

T-21, asked for by the owner on 2026-12-03. The board's "worktrees… later
(D9)" module, named for what it gives a ticket. Decisions in section 8; the
session host's side is ADR 0005.

## Goal

A project says once how a ticket gets its own place to work, and dev-hub
follows it whenever work starts on a ticket: `tickets.start`, and a room
linked to a ticket when the person OKs it. The session runs **inside** that
place. A later session on the same ticket reuses it. Removing it is the
person's call.

## 1. The words

- **Workspace**: the folder one ticket's work happens in, with its branch. One
  per ticket at most. _Avoid_: sandbox, environment.
- **Workspace setting** ("How a ticket gets its own place"): per project, one
  of three kinds.
  - `none`: sessions run in the project folder, as before.
  - `worktree`: a git worktree dev-hub makes.
  - `custom`: the person's own command makes, checks and removes it.

## 2. The feature

`features/workspaces/`, off by default, `requires: ["projects", "tickets"]`.
Off (or a project on `none`), tickets and rooms start sessions in the project
folder exactly as before. Storage: `workspaces_settings` (one row per
project) and `workspaces_workspaces` (one row per ticket that has one).

| Verb | Risk | Agents | Does |
| ---- | ---- | ------ | ---- |
| `workspaces.setting` | read | yes | The project's setting, the defaults, whether a pinned command changed |
| `workspaces.setSetting` | write | **no** | Sets the kind and its values; pins every command |
| `workspaces.ensure` | write | yes | Makes or reuses a ticket's workspace (by `ticketId`, or `roomId` for a room linked to one); null for `none` |
| `workspaces.get` | read | yes | The stored workspace of a ticket or at a path; no checks run |
| `workspaces.list` | read | yes | Every workspace of the project with its ticket, status, changes, merged, and its ticket's PR (`pull`), `mergeOk`, and whether it is ready to remove |
| `workspaces.remove` | **approve** | no | Removes one; refused with uncommitted changes or a live session in it; `requireMerged` also accepts a merged PR. With `ask` (and `askedBy`), changes as the only blocker become an ask for the person: `{removed, asked, report}` (workspace-cleanup-ask.md 2) |
| `workspaces.asks` | read | yes | The open asks per project (`{projects: [{id, name, asks}]}`) |
| `workspaces.diff` | read | yes | The uncommitted changes of one workspace, per file with its patch; a symlink only as its link text |
| `workspaces.removeAnyway` | **approve** | **no** | The person's answer to an ask: discards the changes (the fingerprint they saw) and removes the workspace; not proposable (ADR 0018) |
| `workspaces.keep` | write | **no** | The person's answer to an ask: it leaves Needs you and is remembered by its fingerprint, so no ask comes until the changes differ |
| `workspaces.app` | read | yes | What each custom workspace serves: its app's state, detail and URLs from `status`, kept in memory and asked again only when stale (workspace-app.md) |

`ensure` runs only what the person set: its input names a ticket, nothing
else. The ticket's text reaches a command only as data (standard input, or a
sanitised slug in a branch name).

## 3. The kinds

### 3.1 Git worktree

| Value | Default | Rule |
| ----- | ------- | ---- |
| `where` | `.claude/worktrees/{key}` | Relative to the project folder, must stay inside it (Claude Code's own subagent worktrees live there, and `.claude/worktrees/` is git-ignored in dev-hub) |
| `branch` | `{key}-{slug}` | Lowercased; must pass `git check-ref-format --branch` and not start with `-` |
| `base` | the repo's main branch | `origin/HEAD`'s branch, else `main`, else `master`, else the current branch |
| `setup` | none | A command and its arguments, run once inside the new worktree (e.g. `pnpm install --frozen-lockfile`) |

`{key}` is the ticket key (`T-21`), `{slug}` the title lowercased, runs of
anything but letters and digits made one `-`, at most 40 characters cut at a
`-`. Making one: `git worktree add -b <branch> <path> <base>`, or
`git worktree add <path> <branch>` when the branch exists. Git runs as
`git` with arguments (never a shell), the environment cut as in 3.3, 60
seconds a call.

### 3.2 Custom commands

As the Custom connector's command (connectors.md 9): one executable file
plus fixed arguments, run as `<command> <args…> <verb>`, one JSON object on
standard input, one on standard output.

| Verb | stdin (besides `protocol: 1`) | stdout | Time |
| ---- | ----------------------------- | ------ | ---- |
| `create` | `project {id, path}`, `ticket {id, key, title, slug}` | `{ path, branch? }` | 10 min |
| `status` | the same, plus `workspace {path, branch}` | `{ status: "ok" \| "missing" \| "broken", message?, removeForce?, app? }` (`app`: workspace-app.md 2) | 30 s |
| `remove` | the same as `status`, plus `force: true` only for a person's "Remove anyway" | any object | 5 min |

An error is `{ "error": { "message": "…" } }`, or a non-zero exit (the first
line of standard error, cut at 200 characters). The printed `path` must be an
absolute folder inside the project folder (3.4).

#### Custom command: the force contract

`status` may answer `removeForce: true`: "my `remove` discards uncommitted
changes when asked". dev-hub reads it when an ask is made and stores it on the
ask. Remove anyway then runs `remove` with `"force": true` on its standard
input (protocol stays 1; a command that ignores it refuses changes as before,
which is safe). Without `removeForce` the card says the command can't remove a
workspace with changes, Remove anyway is out of use and Keep works. The
command's other refusals stay.

The change proposed for an example adapter (`~/.local/bin/my-workspace`;
the person applies it, dev-hub does not edit it):

```diff
 INPUT=$(cat)
+FORCE=$(jq -r '.force // false' <<< "$INPUT")
@@
 status() {
@@
-    say ok "workspace $NAME ok"
+    jq -nc --arg m "workspace $NAME ok" '{status: "ok", message: $m, removeForce: true}'
+    exit 0
 }
@@ remove()
-        [ "$dirty" -eq 0 ] || fail "$DIR has $dirty uncommitted file(s); commit or discard them first"
+        [ "$dirty" -eq 0 ] || [ "$FORCE" = "true" ] ||
+            fail "$DIR has $dirty uncommitted file(s); commit or discard them first"
```

Only the `dirty` check is skipped; the unpushed-commits and process checks stay.
(The hunks are in the file's order: `FORCE` is read beside the other fields, then `status`, then `remove`.)

### 3.3 Safety (the same as Custom connectors)

- **The person's alone**: `setSetting` is `agents: false`; no verb an agent
  can call takes a command, an argument or an environment.
- **Where**: a script of the person's lives in dev-hub's scripts folder,
  `$DEV_HUB_HOME/scripts`, by default (`docs/specs/scripts.md`); Settings →
  Scripts lists what uses it, re-pins it and moves an outside one there.
- **Pinned**: each command (the custom command, the setup command) is resolved
  to an absolute file when set (a bare name through `PATH`) and its SHA-256
  kept, with any script an absolute argument names (connectors' rule). A
  changed file stops the kind until the person saves the setting again:
  "The command changed since you set it".
- **Cut environment**: only `PATH`, `HOME`, `LANG`, `TMPDIR` and
  `DEV_HUB_PROJECT`; nothing of dev-hub's or of a session's.
- **Arguments as arguments**: spawned without a shell; the UI splits a line at
  spaces and stores the list.
- **Time and size**: the limits above, then the process group is killed; 8 MB
  of output. The runner is core's (`core/commands.ts`), shared with
  connectors.
- **Kept to the project**: a workspace's folder must be inside the project
  folder (real paths compared). A session started there keeps its project:
  its tools, scopes and switches are the project's (ADR 0005).

### 3.4 Status, changes, merged

- **Status**: `ok`, `missing` (the folder is gone) or `broken` (it is there
  but not a git work tree; custom: what `status` says).
- **Changes**: `git status --porcelain` in the folder, untracked files
  included, ignored ones not.
- **Merged**: `git merge-base --is-ancestor <branch> <base>` in the project
  folder (custom: unknown, so removal is offered once the ticket is done).
  It is git's alone: a squash merge of several commits stays "not merged" here.
  A branch whose commits are all in the base as the same patches (`git cherry`,
  no merge among them) counts too: branch sync may have rebased local main
  since (ADR 0020).
- **Pull** and **mergeOk** (T-84, ADR 0018): `pull` is the state of the
  ticket's PR on the workspace's branch (only that branch's) (`merged`, `closed`, `open`, `draft`,
  `none`; null with pulls off), by one `pulls.forProject` per list. `mergeOk`
  is what `requireMerged` accepts: no commits of its own, merged, or `pull` is
  `merged`; the removal checks it again under the lock with `pulls.forTicket`.
- **Ready to remove**: the ticket is done, the branch is merged (worktree) or
  its PR is, and nothing is uncommitted. dev-hub offers it; removes on its own only through a trigger the person approved (ADR 0015).

## 4. Starting work

- `ensure`, per ticket one at a time: a stored workspace that is `ok` is
  reused; one `missing` is made again (worktree: on its branch); one `broken`
  refuses ("fix or remove it in Project settings"). A new one is stored, then
  `setup` runs once (a failed setup removes nothing and says why; the next
  `ensure` runs it again).
- `tickets.start` calls `ensure` when the verb is there and passes the path to
  `sessions.start` as `directory`; the first message names the folder and the
  branch. A failed `ensure` fails the start: work never silently lands in the
  project folder.
- `rooms.approve` calls `ensure` with the room's id: a room linked to a ticket
  before its OK starts every member in the workspace. One linked later keeps
  its folder.

## 5. Showing it

- **Provided fields** (provided-fields.md): `workspaces.path` "Workspace"
  and `workspaces.branch` "Branch", text, on every ticket while the feature
  runs, written with `tickets.provide` from the feature's own `on` handlers.
- **The ticket page** (`tickets.ticket` outlet): when the workspace is ready
  to remove, one line offering Remove.
- **Project settings → Workspaces**: the setting (kind, its values, the
  pinned command), and the list: each workspace with its ticket, state,
  status, branch, changes and Remove.

## 6. Not in this

Moving a running session into a workspace; deleting the branch on removal;
workspaces for sessions without a ticket; a chip for the path (T-20). A pull
request's code for reading is a checkout, not a workspace: `pr-session.md` 2.

## 7. Tests

- worktree: made at the default place on the default branch from the base;
  reused; made again when missing; a branch that exists is checked out; setup
  runs once, inside, with the cut environment; a `where` outside the project
  is refused.
- custom: create's path used; a path outside the project refused; a changed
  command stops it; agents can't set it; timeouts.
- remove: refused with uncommitted changes (or, with `ask`, put to the person as
  an ask) and while a session is live there; removes the worktree and forgets
  it; approve risk. Removing a worktree with changes happens only as Remove
  anyway on an ask (workspace-cleanup-ask.md 6).
- list: status, changes, merged, ready.
- sessions: `directory` inside the project and known to workspaces runs there
  (cwd) and on resume; anything else refused, for every caller.
- tickets.start and rooms.approve start in the workspace; provided fields
  written.

## 8. Decisions (2026-12-03, building agent)

1. **A feature of its own, not part of tickets.** Deleting the folder removes
   workspaces; tickets and rooms reach it only through `workspaces.ensure`.
   Its fields come through T-17's provided fields like `pulls`'.
2. **Not a customisation.** It holds commands, and no customisation may hold
   one (connectors.md 9.2); so Project settings gets a part of its own, as
   connectors' and pulls' do.
3. **Inside the project folder only.** Simpler to check than "a path the
   person approved", keeps Claude Code's reads unprompted, and fits both
   dev-hub (`.claude/worktrees`) and a project with `.worktrees`.
4. **`directory` checked the same for every caller**, so `tickets.start`
   needs no person's word to pass it: sessions accepts the project folder or a
   folder `workspaces.get` knows, nothing else (ADR 0005).
5. **The branch stays on removal.** `git worktree remove` without `--force`
   (except Remove anyway on an ask, which forces once, ADR 0018);
   deleting a branch is the person's own git.
6. **The setting is the person's only**, so the owner sets dev-hub's own
   default (git worktree) in Project settings; no agent can.

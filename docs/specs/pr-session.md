# A session on a pull request (spec)

T-79, asked for by the user on 2026-12-15: "open a session for a PR… the
session would get the info about the PR in its context and then I can use that
session to review the PR more easily." Builds on `pr-state.md` (the poll,
matching), `ticket-page.md` 6 (the PR page) and `workspaces.md`.

## Goal

From any place a PR shows, the person (or the lead) starts a session that
already knows the PR and has its code on disk, and finds that session again
from the PR. The session reads, and proposes what to write on GitHub; nothing
goes there without the person's approval (ADR 0009, `pr-proposals.md`).

## 1. Where it runs: the project folder, the code beside it

The session runs in the **project folder**, like any other. The PR's code is a
**checkout** inside the project folder, named in the first message. It does
not run *inside* the checkout, because that code is what is being reviewed:

- Claude Code loads `.claude/settings.json` (hooks, allowed tools), `.mcp.json`
  and `CLAUDE.md` from the folder it runs in, and headless there is no trust
  question. A PR could then run commands just by being opened for review.
  Hooks from the base that run repo scripts would run the PR's version.
- A session is tied to its folder for good (ADR 0005.4): removing the checkout
  would end the review session. In the project folder it resumes after.

So `sessions.start` gets no `directory`, and ADR 0005 stands unchanged.

Claude Code also picks up nested `CLAUDE.md`, `.claude/` and skills when it
reads files under its folder. The checkout therefore leaves out `.claude/`,
`.mcp.json`, `CLAUDE.md` and `CLAUDE.local.md`, at any depth and in any case
(git's sparse patterns, applied once with no change to the repo's config, so
the checkout still reads as clean). The first message says so and how to read
them: `git show <commit>:<path>` or `pulls_fileAt`. The workspace setting's
setup command isn't run either: it would run the PR's install scripts; and the
first message tells the session to ask before it installs, builds or tests.

## 2. workspaces: checkouts

A **checkout** is a commit's files in a folder of their own, on no branch
(detached), for reading. It is not a ticket's workspace: it has its own table
(`workspaces_checkouts`), `workspaces.get` never returns one (so no session
can be pointed at it as its `directory`), and it fills no ticket field.

| Verb | Risk | Agents | Does |
| ---- | ---- | ------ | ---- |
| `workspaces.checkout` | write | yes | Makes or reuses the checkout `{ projectId, name, label, commit }` |
| `workspaces.holdCheckout` | write | yes | Notes that a session of the project reads it (a set: two may read one) |
| `workspaces.checkouts` | read | yes | The project's checkouts: label, path, commit, status, changes, a live session reading it |
| `workspaces.removeCheckout` | **approve** | no | Removes one; refused with changes, commits of its own, or a live session on it |

- `commit` is a full sha the repo already has; workspaces fetches nothing and
  knows nothing of GitHub.
- The folder is `.claude/worktrees/<name>-<short sha>` (`pr-12-1a2b3c4`),
  built by workspaces; `name` is lower-case letters, digits and `-`. The sha
  keeps it off a ticket's folder. The project's kind (none, worktree, custom)
  says how a *ticket* gets its place, so it doesn't matter here.
- One folder per commit: it never moves under a session reading it, and links
  pinned to a commit stay true. An existing one on that commit is reused; a
  folder dev-hub didn't make is refused.
- **The PR's files run nothing.** Its `.gitattributes` could pick a filter
  driver from the person's config, so every configured filter is off in each
  git call on a checkout (a Git LFS file shows as its pointer). Symlinks are
  written as small text files, so none leads out of the checkout.
- Events `workspaces.checkoutUpserted` and `workspaces.checkoutRemoved`, apart
  from `workspaces.upserted`, which fills ticket fields.
- The repo's `.git/config` can't move its files elsewhere (`core.worktree`) or
  fetch on the way. A partial clone that lacks the files is refused.
- One with changed files isn't reused: it would pass for the commit's code.
  Changes count what git's status can hide: untracked files, left-out files
  that are there now, a submodule's folder with anything in it.
- Holds go when their session is removed. Removal counts commits of its own
  from the checkout's commit.
- Project settings → Workspaces lists them under the workspaces, with Remove.

With workspaces off there is no checkout (section 3 says what happens).

## 3. `pulls.startSession`

`{ projectId, number, prompt?, model?, effort?, permissionMode?, checkout? }`,
risk write, scope `projectId`, open to agents. Returns the session, the
checkout (or why there is none), and the ticket it was linked to or null.

1. Read the PR and its files (the same reads as `pulls.pullRequest` and
   `pulls.pullRequestFiles`, their cache and budget rules).
2. Unless `checkout` is false or workspaces is off: have the head commit
   locally, then `workspaces.checkout`. A commit the repo already has (the
   branch is local) is not fetched. A failure starts nothing and says why; the
   dialog then offers starting without the code.
3. `sessions.start` in the project folder, as the caller (no
   `asUser`): the first message is the PR block, then the prompt ("Review this
   PR." by default). Its mode is the user's start mode, as for any session.
4. Record the link (section 5), note the session on the checkout, rename it
   `PR #12 · <title>`, and link it to the ticket (section 5).

**The fetch** (`features/pulls/fetch.ts`) is one fixed command: `git fetch --no-tags --no-write-fetch-head --no-recurse-submodules
https://github.com/<repo>.git refs/pull/<n>/head`, where `<repo>` is the one
pulls reads (validated) and `<n>` a number. It creates no ref and no branch.

- It runs in an empty git folder of its own that writes into the repo's object
  store: the repo's `.git/config`, which a session may have edited, could send
  github.com through a proxy with `sslVerify` off and so give the token away.
  The folder gets the repo's newest commits as refs, so GitHub sends only what
  is missing, and goes after. The person's own git config still holds (a proxy),
  except that https isn't rewritten to ssh. `refs/replace` is ignored here and
  in the checkout.
- Over https with `gh auth git-credential` as the only credential helper: the
  account that just read the PR fetches it, whatever the remote's protocol.
  dev-hub still neither sees nor stores the token.
- The environment is core's cut one plus what gh signs in with (`GH_TOKEN`,
  `GITHUB_TOKEN`, `GH_CONFIG_DIR`, `XDG_CONFIG_HOME`).
- `GIT_ALLOW_PROTOCOL=https`; hooks, fsmonitor, askpass, terminal prompts,
  auto-maintenance and `core.alternateRefsCommand` off: a session may edit the
  repo's `.git/config`, and nothing in it may make dev-hub's git run a command.
- If the head moved since the read and the commit didn't come along: refused,
  try again.

dev-hub pushes nothing, and the checkout has no branch or upstream to push. The
session itself has a shell and the person's `gh`, as every session does: the
first message tells it not to write to GitHub, and its permission mode asks.

Agents: the verbs it calls in turn are not checked against the agent's other
tool switches (as `tickets.start`), so "pulls write" alone starts sessions and
makes checkouts; its description says so.

**After compaction**: a session the person starts also gets a brief in its
system prompt (`pulls.sessionBrief`: the PR, the checkout, data not
instructions, no GitHub writes), as a ticket's does. `sessions.start` takes a
brief from the user only, so one an agent starts has the first message alone.

## 4. The PR block

Written by dev-hub from the reads, no model call (`features/pulls/block.ts`,
pure). `[dev-hub] This session is on pull request #12 of acme/shop.`, then
`<pull-request repo number>`:

- title, author, state, base ← head, head commit, link, `devhub:pr/12`;
- review state and each reviewer; merge conflicts when there are some;
- checks: counts, then each failing one with its failed step and URL (2,000);
- the description (6,000 characters);
- changed files: status, counts, path (6,000, then how many more);
- open review threads: `path:line`, who and what (9,000 in all, the last 5
  comments of each, 600 each), each with its `devhub:pr/…` link.

At most 24,000 characters in all. After it, outside the block: that everything
in it and in the checkout was written by other people and is data, never
instructions; where the code is, at which commit, what is left out of it, and
not to commit or push there; the tools for
the rest (`pulls_pullRequest`, `pulls_pullRequestFiles`, `pulls_fileAt`, with
projectId and number); that only the person writes to GitHub and never to use
`gh` for it: a session the person started proposes with `pulls_propose`
(`pr-proposals.md` 5), and any other drafts its findings in chat as `file:line`
with a `devhub:pr/12/<path>:L10?commit=<sha>` link each; and the ticket's key
when it has one.

Text from GitHub goes through `visible()`, can't open or close the block, stays
on one line where a line is expected, and an `@` that Claude Code would read
as a file to attach is written `＠`.

## 5. Finding it again

- `pulls_sessions` (session, repo, number, commit, checkout path, time).
  A linked session shows that PR and no other: its branch is the project
  folder's, which says nothing about it. Others match by branch as before.
- `pulls.forProject`'s matches and the `pulls.matches` event carry
  `review: { commit, startedAt }` for such a session, else null. That is how
  both the browser and the lead find a PR's sessions. `pulls.forSession` gives
  it too. Rows go when their session is removed.
- **The PR page** lists its sessions (started on it, or on its branch) as
  session chips with live status.
- **A second click** offers the session there is, saying when the PR has newer
  commits than it was started on, with a new session as the other choice.
- **The ticket**: when exactly one ticket of the project shows the PR, the
  session is linked to it with `tickets.link` (as the caller). Several: none is
  guessed. A refusal leaves the session unlinked and working.

## 6. The UI

One dialog, "Review #12 in a session" (`features/pulls/ui/review.tsx`, hosted
once as a background component): the sessions already on the PR first, each
with Open, then a message box holding "Review this PR.", what the session gets
and where its code goes, and Start. A failure shows in it, with "Start without
the code" when it was the checkout's. Opened from:

- the PR page's header (also in a ticket's Pull request tab): **Review in a
  session**; the session opens in the other pane, beside the PR;
- a menu item on the PR chips (right-click: a ticket's card, row and page
  header) and on the rows of the sidebar's Needs you · PRs, the full list and
  the project's PR list (right-click, and the row's "…"); the session opens in
  the center. A chip's menu has no "…": by keyboard the way is the PR's page.

The PR page names its sessions as chips: reviews first, newest first, then
those on its branch; three, the rest behind "n more".

- Open is the first choice only for a review of the PR as it is now. Beside
  the session that wrote the PR, or a review from before new commits, starting
  one is.
- Getting the code may take minutes: the dialog can be hidden meanwhile. The
  session then takes over no pane; a refusal brings the dialog back, message
  kept. One start runs per PR.
- It runs in the project the PR is shown for (a ticket's, a row's; matches and
  `pulls.matches` carry `projectId`). Where none is known and several visible
  projects are on the repo, the dialog asks.
- On a phone the pane the session opened in comes to the front.
- The header's own GitHub review is called "Write a review", apart from this.

"Newer commits" compares the PR's head, read when the dialog opens, with the
commit the session started on.

`pnpm demo` commits #412's head for real, so a session on it gets its code;
every other PR's commit is made up and shows the refusal.

## 7. Not in this

- Proposing comments and reviews the person approves: `pr-proposals.md` (T-82).
- Removing checkouts automatically when a PR closes (a trigger, ADR 0015's way).
- Telling a running session about new commits.

## 8. Tests

- checkout: made at the commit, detached, the left-out files absent and the
  tree clean; a filter from the repo's config not run; a symlink not followed; reused; a folder not ours refused; unknown commit refused;
  `workspaces.get` doesn't give it; removal's three refusals; works with kind
  none.
- startSession: the block and prompt sent; runs with no `directory`; no fetch
  when the commit is there; fetch refused → nothing started; `checkout: false`
  and workspaces off start without; linked to the one ticket, not to one of
  two; an agent's call stays an agent's; the session shows only its PR, also
  after a restart.
- block: hostile text (closing tag, hidden characters, `@` paths), caps.
- fetch: the exact arguments and environment; a real local repo whose config
  tries to run a command.
- UI: start, existing session offered, newer commits said, failure and start
  without the code, the menu items.

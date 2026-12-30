# PR and CI state on tickets and sessions (spec)

LOCAL-72, asked for by the owner on 2026-12-01. It un-parks "PR and CI state"
from the board's Parked list (D23). This is the spec and the pre-build checks;
built in LOCAL-73 (see "As built" at the end).

## Goal

Show a pull request's state where the work is in dev-hub: on the ticket whose
key is in the PR's branch or title, and on the session whose branch the PR was
opened from. Read-only, through the person's own signed-in `gh`. (Since T-29 the
person, and only the person, can also comment, reply, resolve, review and merge
from a ticket's Pull request tab: docs/specs/ticket-page.md 8, ADR 0009.)

The owner's case: project acme, tickets from Linear team ENG, the repo
`acme/shop` (private, a large repo), branches such as
`eng-12-fix-login`. Ticket ENG-12 shows that PR's state,
checks and link.

**A feature of its own, not a connector.** A PR belongs to a branch, not to a
ticket's fields. The feature, `pulls` (folder `features/pulls`, verbs `pulls.*`),
owns no ticket fields, calls neither `tickets.adopt` nor a mapping, and imports
no other feature (D8). It reads tickets and sessions through their verbs and
events, and shows its data through the outlets they already offer. It does not
depend on connectors (LOCAL-70, LOCAL-71) and works the same with Linear,
connectors or neither.

## 1. The words

- **Repo**: the GitHub repository a project's folder pushes to, as
  `owner/name` on a host (github.com).
- **PR**: a pull request in that repo. dev-hub keeps a light copy (number, head
  branch, title, state, draft, updated, link) and, for the PRs something
  matches, their checks and review.
- **Match**: a PR shown on a ticket (its key in the PR's head branch or title)
  or on a session (its branch equal to the PR's head branch).
- **Watched repo**: a repo dev-hub polls now (section 6).

## 2. Pre-build checks (2026-12-01, read-only)

Run through `gh` on a large private repo. Only `gh api` GET requests and
GraphQL queries were sent; nothing was created, edited, commented on, labelled or
reviewed. Raw output stayed in `/tmp`. The rules below come from one pass over
the repo's PRs (number, state, draft, dates, head and base branch, title,
author), read into a temp file and checked by a local script.

### 2.1 Listing PRs changed since a time

| Way | Request | Cost | Notes |
| --- | --- | --- | --- |
| REST list | `GET /repos/{o}/{r}/pulls?state=all&sort=updated&direction=desc&per_page=100` | 1 core request per page | No `since` parameter: read pages until `updated_at` is older than the cursor. One request per 100 PRs for the whole repo. No checks, no review decision. |
| REST, conditional | the same with `If-None-Match: <ETag>` | **0**: a `304 Not Modified` didn't count against the limit | `Cache-Control: private, max-age=60`: GitHub refreshes the ETag at most once a minute. |
| REST search | `GET /search/issues?q=repo:o/r+is:pr+updated:>=T` | 1 of the **search** limit, 30 a minute | No checks or review. |
| GraphQL list | `repository.pullRequests(orderBy:{field:UPDATED_AT,direction:DESC}, first:100)` | **2 points** for 100 PRs with state, draft, review decision and the check rollup with counts; **1 point** with the rollup state only | No `since` argument: stop at the cursor, as with REST. No ETag, so every poll costs at least 1. |
| GraphQL search | `search(query:"repo:o/r is:pr updated:>=T", type:ISSUE, first:100)` | **1 point** with the rollup | `issueCount` says how many changed. |
| Whole repo, light fields | `pullRequests(first:100, after:…)`, paginated | One request and about one point per 100 PRs | The one-time index (section 6.1). |

**CI finishing doesn't change a PR's `updatedAt`.** On open PRs the
last check finished a few seconds after the PR's `updatedAt`, which stayed
where it was. "Changed since" therefore catches new PRs, pushes, edits,
reviews, merges and closes, but not checks moving from running to passed or
failed. Open matched PRs need their checks read on their own (section 6.2).

### 2.2 The data and what it maps to

From one GraphQL node, at no extra cost:

- `state`: `OPEN`, `CLOSED`, `MERGED`; `isDraft`; `mergedAt`, `closedAt`,
  `updatedAt`; `url`; `headRefName`, `baseRefName`, `headRefOid`;
  `isCrossRepository` (the head is in a fork).
- `statusCheckRollup.state` (GitHub's own roll-up of check runs and commit
  statuses): `SUCCESS`, `FAILURE`, `ERROR`, `PENDING`, `EXPECTED`, or null when
  the commit has none. `contexts { checkRunCountsByState, statusContextCountsByState }`
  gives the counts for "1 of 3 failing".
- `reviewDecision`: `APPROVED`, `CHANGES_REQUESTED`, `REVIEW_REQUIRED`, or null.
  **On a repo without such rules it is null for most open PRs**, including PRs with review
  requests outstanding: it is only set where branch rules require a review. So
  the review line falls back to `latestOpinionatedReviews` (any changes
  requested, else any approval) and then `reviewRequests.totalCount` ("review
  requested"). That is still 1 point for 100 PRs.
- `viewer { login }`: the signed-in account, free in the same query.

REST would need, per open PR, `GET /commits/{sha}/check-runs`,
`GET /commits/{sha}/status` and `GET /pulls/{n}/reviews` (3 requests, each
ETag-able), and dev-hub would compute the roll-up and the decision itself.
**GraphQL is chosen**: one `gh` call per poll, GitHub's own roll-up, and a
budget with plenty of room (section 6.3). REST with ETags stays the fallback if
the budget is ever tight.

### 2.3 The rate limit

- Headers on every response: `X-RateLimit-Limit`, `-Remaining`, `-Used`,
  `-Reset` (epoch seconds) and `-Resource` (`core`, `graphql` or `search`).
  GraphQL also answers `rateLimit { cost remaining resetAt }` in the query
  itself, which is the one dev-hub reads (no header parsing).
- Limits for this sign-in: core 5,000/hour, **graphql 5,000 points/hour**,
  search 30/minute. A refused request answers 403 or 429, with `Retry-After`
  for the secondary (burst) limit.
- **The budget is shared** with the person's other tools on the same token:
  GraphQL "used" can climb with no query of dev-hub's. dev-hub reads `remaining` on every answer and slows down
  well before zero (section 6.3).

### 2.4 Keys in branch names and titles

The rule: the key not touching a letter or digit on either side, any case.

Branch shapes that carry the key: `eng-12-fix-login`, `feature/eng-12-…`,
`ENG-12-…` upper case, `<user>/eng-12-…` (Linear's own "copy branch name"
form), `bot/ENG-12-…`, and `revert-<n>-eng-12-…` from GitHub's revert button.
So the rule needs both cases and a key after a `/` or `-` prefix, and must not
use `\b` (it treats `_` as part of a word).

PRs without a key are mostly people's own short branches (`fix-…`, `e2e-…`).
They match no ticket, only a session on the same branch. A key can appear in
the title only, and two keys can appear in one branch or title.

**Several PRs per key.** Most keys have one PR; some have several, because a PR
was closed and opened again on one branch or a follow-up branch was made. It is
rare for two to be open at once. So "all listed, the newest open first" fits:
the mark nearly always shows the one PR that matters.

### 2.5 Sign-in and remotes

- Signed out (`GH_CONFIG_DIR` an empty folder, no token in the environment):
  `gh api` exits **4** with "To get started with GitHub CLI, please run: gh auth
  login"; `gh auth status` exits 1.
- Missing: spawning `gh` fails with `ENOENT` (the shell's exit 127).
- **A token in the environment wins.** If the shell that started dev-hub has
  `GITHUB_TOKEN` set, `gh` uses it over its own keyring login. dev-hub runs `gh` with its
  own environment unchanged, so the account it reports is whichever `gh` picks
  in the shell that started dev-hub. The project page shows it (section 5.3).
- A project's folder may have one remote, `origin`, and no `gh repo set-default`
  record. A folder with no remote at all is the "no remote" case.
- Sessions may work in worktrees inside the project
  (`.worktrees/eng-12`, branch `eng-12-…`). Claude Code's transcript records
  `gitBranch` on every entry, and it changes within a session (a transcript
  can go from `main` to `eng-12-…` when it enters a worktree). The Agent SDK's
  `getSessionInfo(id).gitBranch` gives the latest. This is the session's branch
  (P1).

## 3. Which repo

From the project folder's own git remotes; nothing to connect.

1. `git -C <folder> remote -v` (fetch URLs only).
2. Keep the remotes on a GitHub host `gh` is signed in to: github.com in v1.
   Parsed forms: `https://github.com/o/r(.git)`, `git@github.com:o/r(.git)`,
   `ssh://git@github.com/o/r(.git)`.
3. Pick one: the remote `gh repo set-default` marked (`remote.<name>.gh-resolved`,
   gh's own choice, P1); else `upstream`; else `origin`; else the only one.
   Several left and none of those names: none is picked, and the project's
   status says which remotes there are and to run `gh repo set-default` in the
   folder.
4. Read again when the project is added or updated, at start and every 10
   minutes (a cheap local command), so a remote added later appears without a
   restart.

| Case | What shows |
| --- | --- |
| Not a git folder, or no remote | Nothing on tickets or sessions. The project's GitHub part: "No GitHub remote in this folder." No polling. |
| Several GitHub remotes, none chosen | "Several GitHub remotes (origin, fork); run `gh repo set-default` in the folder." |
| Remote not on github.com (GitLab, Bitbucket, GitHub Enterprise) | "This folder's remote isn't on github.com." No polling. GitHub Enterprise is a later option (gh supports `--hostname`). |
| Two projects on one repo (two worktrees added as projects) | One watched repo, polled once, matches shown in both. |

## 4. Sign-in

The person's own installed and signed-in `gh` (mirrors D6). dev-hub stores no
GitHub credential, never asks for one, never runs `gh auth login` and never
reads a token out of `gh` (`gh auth token` is never called). One git command
goes to GitHub too, for a session on a PR: a fixed, read-only `git fetch` of
the PR's head over https, which git signs in by asking `gh` itself
(`gh auth git-credential`); dev-hub sees no token (pr-session.md 3). Of `gh` it runs only
`gh api graphql` with read-only queries, two REST GETs (a PR's files,
ticket-page.md 7; a file's contents for media, pr-media.md 3), plus `gh auth status` when a call
fails or the account changes (to say where the sign-in comes from), as a child
process with no shell, a
20 s timeout and a cap of one call at a time per repo. A test checks that every
query the feature sends is a `query` and none a `mutation`. Media in a PR's
text (pr-media.md 3) is the one read outside `gh`: an anonymous `fetch`, with no
cookie or credential, of the short-lived signed link GitHub gave through `gh`
(or a public file), only on GitHub's media hosts.

| State | Found by | What shows (project's GitHub part, and once on a ticket page that would show PRs) |
| --- | --- | --- |
| `gh` missing | spawn `ENOENT` | "GitHub CLI isn't installed. Install it (`brew install gh`), then `gh auth login`." Checked again every 10 minutes and on `pulls.refresh`. |
| Signed out | exit 4 / 401 | "gh isn't signed in. Run `gh auth login` in a terminal." |
| No access to the repo | `NOT_FOUND` for the repo | "gh's account <login> can't read owner/name." |
| Org needs SSO for the token | 403 with `X-GitHub-SSO` / GraphQL `FORBIDDEN` | "owner's organisation needs this token authorised for SSO: `gh auth refresh`." |
| Rate limited | `rateLimit.remaining`, 403/429 | "GitHub's limit for <login> is used up; checking again at 14:05." |
| Network | spawn error, 5xx | Last known state stays, with "checked 12 min ago"; backoff. |

Sessions and ticket rows show nothing for these states: a missing mark is
quieter than a warning on every row. **A pasted token is not offered** until it
is missed (decided, question 2 below).

## 5. Matching and what is shown

### 5.1 Matching rules (fixed, no language)

- **Linked** (T-46, `pr-attention.md` 4): a PR made into a ticket with Make a
  ticket (`pulls.makeTicket`) shows on that ticket too, whatever its branch
  and title say.
- **Ticket**: a PR matches a ticket of the same project when the ticket's key
  appears in the PR's head branch or title, any case, with no letter or digit
  directly before or after it (`(?<![A-Za-z0-9])KEY(?![A-Za-z0-9])`, `i`). So
  `eng-12-…`, `feature/eng-12-…`, `ENG-12 Fix …` and `revert-5-eng-12-…`
  match ENG-12; `eng-121-…` and `eng-12x` don't. Any ticket key works:
  Linear's `ENG-12`, a local `T-12` (dev-hub's own branches `t-1-…` would
  match T-1 if dev-hub had a remote). Closed tickets match too.
- **Session**: a PR matches a session when the session's branch (its latest
  `gitBranch`) equals the PR's head branch and the head is in the same repo
  (not a fork). A session on the repo's default branch (`main`)
  matches nothing.
- **Several PRs** for one ticket or session: all are listed, in this order:
  open (ready before draft), then merged, then closed; newest first within each.
  The mark shows the first; the line says "+2 more".

### 5.2 What a PR shows: a mark plus one line

| Part | Values |
| --- | --- |
| State | open, draft, merged, closed |
| Checks | passing (`SUCCESS`), failing (`FAILURE`, `ERROR`), running (`PENDING`, `EXPECTED`), none (null) |
| Review | approved, changes requested, review requested, none (section 2.2's fallback) |
| Link | the PR's URL, opened in a new tab |

The **mark** is one small glyph in the state's tone (core's status tones, no
new colours) with a dot for checks when they fail or run. The **line**:
`#123 · open · checks failing (1 of 3) · changes requested`, or for a merged PR
`#123 · merged 2 days ago`. Details open in GitHub; the ticket chip's hover
card (below) names the failing checks and the reviewers.

**The ticket chip (T-69).** On tickets' card, row and the ticket page's header
the chip `#123 open` takes one colour for checks and review while the PR is
open or a draft (`statusOf` in `match.ts`, the field `pulls.status`): red when a
check fails or changes are requested, yellow while checks run or no one has
approved yet, green when checks pass (or there are none) and it is approved.
One approval is enough: a reviewer's latest review counts, and any reviewer's
changes requested wins. A draft keeps its outline, in that colour; merged
(success) and closed (muted) keep their own. An icon says the same (✕, clock,
✓; merge and closed glyphs), so colour is never the only signal. Hovering or
focusing the chip (Tab reaches it; Enter opens the PR) opens a hover card: the
number, title, state, author, base ← head, last update and why it has its
colour from dev-hub's copy, then the checks by outcome with the failing ones
named and each reviewer's latest state (teams too), read through
`pulls.pullRequest` (its `reviewers`) with a loading line. Everything from
GitHub there is plain text. A reviewer's comment after their approval or
changes requested doesn't hide it (the opinionated review wins, as for the
colour), and the PR's author is no reviewer. Teams' names need `read:org`,
which the timeline's review requests already needed. The chip sits inside the
ticket card's button, whose name a screen reader takes from it: the chip's
label carries the status and why (`…, failing: Checks: 1 failing · Review:
changes requested`), and the ticket page's header chip is a button of its own.

### 5.3 Where

All through outlets that exist; no new core slot.

| Where | Outlet | Shows |
| --- | --- | --- |
| Session row, sidebar tree | `badges { on: "session" }` (passive) | The mark only, with a tooltip of the line. |
| Ticket card on the board and sidebar | `tickets.card` | The mark and `#123`. Replaced by T-17: the card and row show PRs through the fields pulls provides (`provided-fields.md`). |
| Ticket page | `tickets.ticket` | One line per matched PR, each a link; "+ n closed" folds older ones. |
| Session view header | `badges { on: "session" }`, which the header already renders (not passive) | The mark and `#123` as a link. |
| Project settings, GitHub part | `projectSettings` | Repo, remote, account, state (section 4), last checked, the budget left, and a Check now button (`pulls.refresh`). |

Nothing shows for a ticket or session with no match. The feature adds no
sidebar section, no view of its own and no "New" command.

## 6. Freshness

### 6.1 The index

Per watched repo dev-hub keeps a light copy of every PR (number, head branch,
head repo, title, state, draft, updated, url) in its own SQLite tables, so a
ticket whose PR is two years old still matches without a search (GitHub's
search can't search branch names). The first fill pages through all PRs once
(one query per 100 PRs, in the background); after that only
what changed. Checks and review are kept only for matched PRs.

### 6.2 One poll

Each tick for a watched repo is **one GraphQL query** (1 to 3 points):

1. `pullRequests(orderBy: UPDATED_AT desc, first: 50)` with light fields,
   read until `updatedAt` is older than the cursor (the newest `updatedAt` seen,
   less two minutes for clock skew); more pages only when more changed.
2. `nodes(ids: [...])` for the **open matched PRs** and any matched PR whose
   checks were last seen running: state, draft, rollup with counts, review.
   That is how a check finishing is seen (2.1).

A newly matched PR (a new ticket or session, or a PR that just appeared) is
added to part 2 of the next tick. Closed and merged PRs are read once more
when they change state, then left.

### 6.3 Rhythm and budget

- **Watched**: a repo is polled while one of its projects has an open ticket
  (when tickets runs) or a session that is live or was active in the last 24
  hours. dev-hub's server can't see which views a browser has open, so "in
  view" is this rule plus Check now. Unwatched repos aren't polled; the index
  stays and catches up on the next tick.
- **Every 60 s** while a watched repo has a matched PR with checks running or a
  matched open PR updated in the last hour; **every 5 minutes** otherwise. That
  is at most about 180 points an hour for a busy repo, under 4% of 5,000.
- **Budget**: below 1,000 points remaining, every 5 minutes; below 250, stop
  until `resetAt` and say so. A 403/429 with `Retry-After` waits that long.
- **Backoff** on errors: 1, 2, 4, 8, then 15 minutes, back to normal after one
  good answer. Signed out or `gh` missing: every 10 minutes.
- Check now (`pulls.refresh`) runs a tick at once, at most once every 10 s per
  repo.

### 6.4 Pushing changes (D13)

The server compares each PR with its stored copy and emits only what changed:

- `pulls.pr` with the one PR (repo, number and its shown fields) when its
  state, checks or review changed;
- `pulls.matches` with `{ on: "ticket" | "session", id, prs: [numbers] }` when
  a ticket's or session's list changed;
- `pulls.repo` with a project's repo status when that changed.

The browser keeps one store entry per PR and per ticket or session; each mark
subscribes to its own item. There is no snapshot refetch; on reconnect the
store reads `pulls.forProject` once per project.

### 6.5 Reading tickets and sessions

Through their verbs and events only: `tickets.list` per project at start and
`tickets.upserted` / `tickets.removed`; `sessions.list` and `sessions.upserted`
/ `sessions.removed`. When tickets isn't running the feature matches sessions
only, and starts matching tickets on `hub.features`.

Sessions don't expose their branch today. **Slice 1 adds `gitBranch` to
sessions' `SessionSummary`** (the latest branch from Claude Code's transcript,
via the SDK's `getSessionInfo`, read after each turn), carried in
`sessions.upserted`. That is a small change to sessions, useful on its own (the
session header could show it), and it keeps P1: the branch comes from Claude's
own files.

## 7. Verbs (P4)

The first four, all read, open to agents, each with a scope (later ones:
pr-attention.md, ticket-page.md, pr-session.md):

| Verb | Input | Output | Scope |
| --- | --- | --- | --- |
| `pulls.forProject` | `projectId`, `open?` (only open PRs, default true) | The repo status (section 4: repo, account, state, checked at, budget left) and the project's PRs as shown, open first, at most 50; `counts` of the open ones over the whole repo, with how many have no checks read (T-126) | `{ project: "projectId" }` |
| `pulls.merged` | `from`, `to`, `projectIds` | Per project, the PRs merged in the range by GitHub's merge time, from every PR in the copy, and how far the copy is read (T-126; the dashboard's) | `{ lists: "projects" }` |
| `pulls.forTicket` | `projectId`, `ticket` (id or key) | The ticket's matched PRs, ordered as 5.1, each with state, checks (with counts), review, url, updated | `{ project: "projectId" }` |
| `pulls.forSession` | `sessionId` | The session's branch and its matched PRs | `{ session: "sessionId" }` |
| `pulls.refresh` | `projectId` | The repo status after one tick (refused within 10 s of the last, with when the next may run) | `{ project: "projectId" }` |

`pulls.refresh` reads GitHub and changes only dev-hub's copy, so it is `read`.
The manifest describes the matching rule, the order, the meaning of each value
and that agents can't write to GitHub through it, so the lead can say "ENG-12's PR is
open, 1 of 3 checks failing, changes requested".

## 8. A fake for tests

`createPullsFeature({ gh, clock })` takes the `gh` runner
(`(args: string[]) => Promise<{ code, stdout, stderr }>`) and the clock, as
linear takes its `fetch`. Tests and `pnpm demo` pass `fakeGitHub()`:

- an in-memory repo of PRs with the fields of 2.2, answering the three query
  shapes the feature sends (the paged list, `nodes(ids:)`, `viewer`) and
  `rateLimit` with a cost per query;
- knobs: `missing()`, `signedOut()`, `noAccess()`, `sso()`, `rateLimited(resetAt)`,
  `networkDown()`, and changes to PRs (`open`, `push`, `checks(state)`,
  `review`, `merge`, `close`) that bump `updatedAt` as GitHub does, except
  `checks`, which doesn't (2.1);
- it refuses any `mutation` and any `gh` subcommand other than `api graphql`
  and `auth status`.

The real runner is only built in `app/` for the daily and dev modes; a test
asserts that no test reaches the real `gh` (the runner throws when
`VITEST` is set), as linear's does for `fetch`. A small read-only script,
`features/pulls/check.ts`, runs the queries against a real repo for the owner,
as `linear/check.ts` does.

Behaviour tests at the verb seam: remote picking (each row of section 3), each
sign-in state, matching (cases, prefixes, near misses, the order, sessions on
the default branch, forks), the cursor and skew, a check finishing without
`updatedAt` moving, the watched rule, the rhythm and the budget steps, events
emitted only on change, tickets switched off and on.

## 9. Not in scope

Creating, merging, commenting on, labelling or reviewing PRs; re-running
checks; worktrees per ticket (still parked); GitLab, Bitbucket and GitHub
Enterprise; webhooks (need a public address, as for Linear); PR values as
mappable ticket fields (connectors' "Later: enrichment"); notifications on CI
results; a PR list view of its own; issues.

## 10. Estimate

About 1,800 lines of code and 1,000 of tests: the `gh` runner and remote
parsing (~200), queries and parsing (~250), the store and migrations (~150),
the poller with the rhythm and budget (~400), matching (~100), four verbs and
the manifest (~250), the fake (~300), and the UI: a store, three badges and the
project part (~450). Sessions' `gitBranch`: ~60 and a test. Past features ran
two to three times their estimates (D18), so plan for up to 4,000 in all.

## 11. Slices

1. **Sessions' branch**: `gitBranch` on `SessionSummary` from the SDK, carried
   in `sessions.upserted`; shown in the session header. Small, in `sessions`.
2. **Server, read-only**: the feature folder, the runner and fake, remote
   picking, sign-in states, the index, the poll, matching, the four verbs and
   the events; `pnpm demo` seeds the fake; `check.ts` for the owner. The lead
   can answer from here on.
3. **UI**: the store, the session mark, the ticket card mark, the ticket
   page lines and the project's GitHub part with Check now; `ui-check` on demo
   data.
4. **The owner's check**: `check.ts` against acme, then a day of daily use;
   the spec's "As built".

## Decisions (the owner, 2026-12-01)

The owner accepted all eight recommendations on 2026-12-01; these questions
are decided.

1. **Feature name and default.** Decided: the feature is `pulls`, an optional
   feature off by default like tickets and linear (it starts `gh` and reaches
   the network).
2. **A pasted token** for people without `gh`. Decided: none until it is
   missed; `gh` is one `brew install` away and keeps D6 intact.
3. **LOCAL-71's "GitHub PR enrichment"**. Decided: dropped from LOCAL-71 (done
   on the ticket, with its acceptance test "each ticket also shows the info of
   its GitHub PR"); this feature carries PRs, and connectors keeps "Later:
   enrichment" for ticket fields.
4. **Closed and merged PRs on a ticket**. Decided: open PRs first, then the
   newest merged one, the rest folded under "+ n closed".
5. **Title matches.** Decided: the key matches in the branch and in the title;
   a PR that names two keys shows on both tickets.
6. **The watched rule.** Decided: poll projects with open tickets or sessions
   active in the last 24 hours (the server can't see open views); for a
   large repo that is one query a minute at most, a small part of the budget.
7. **GitHub Enterprise** through `gh --hostname`. Decided: not now; github.com
   only until a real user hits the wall.
8. **The account `gh` uses** (it follows the shell that started dev-hub; a
   `GITHUB_TOKEN` there wins over `gh`'s own login). Decided: shown only on the
   project's GitHub settings part, with the hint "from GITHUB_TOKEN" when
   `gh auth status` says so.

## As built (LOCAL-73, 2026-12-01)

Slices 1 to 3 are built; slice 4's `check.ts` ran, and its day of daily use is the
owner's. The feature is `features/pulls`, off by default.

- **Slice 1**: `gitBranch` on `SessionSummary` (migration `021-session-git-branch`), read
  with the SDK's `getSessionInfo(claudeSessionId, { dir: project folder })` after each
  turn's result, saved and carried in `sessions.upserted` only when it changed; a
  transcript that can't be read keeps the stored branch. The session header shows it.
- **Slice 2**: as sections 3 to 8, with these differences, none of them a new behaviour:
  - `pulls.forProject` also gives `matches` (which of the project's tickets and sessions
    show which PR numbers) and `matched` (those PRs, any state): the badge outlets pass
    only an item's id, so the browser loads everything with one call per project, as 6.4
    says, rather than one `pulls.forTicket` per card.
  - A PR newly matched by a poll (a first fill, a new PR) has its checks read in the same
    poll, by a second `nodes(ids:)` query; one matched between polls (a ticket made, a
    session's branch arriving) brings the next poll to the 60 s rhythm. 6.2's "next tick"
    could otherwise leave a mark without checks for five minutes.
  - A matched PR that was already closed or merged when first matched isn't read by id (its
    line shows no checks or review; a ticket can match hundreds of old PRs), and ids go in
    batches of 100, GitHub's most per `nodes(ids:)`.
  - `pulls.matches` carries `repo` beside the numbers, since a PR is keyed by repo and
    number.
  - `pulls.refresh` while GitHub's limit is used up answers the status without asking.
  - The real runner is the manifest's default (it throws under Vitest), as linear's
    `fetch` is; `app/scratch.ts` swaps in the fake for `pnpm demo`. `git` is injected the
    same way; remote picking is tested on a fake and once on a real local folder.
  - `gh` runs as `gh api graphql -i`, so the status line and headers (`Retry-After`,
    `X-RateLimit-*`, `X-GitHub-SSO`) are read from stdout.
- **Slice 3**: the store keeps one entry per PR (`repo#number`), per ticket's or session's
  match and per project's status. Tickets drew its `tickets.card` and `tickets.ticket`
  outlets only for tickets with a `source`; they now draw for every ticket (each badge
  draws nothing for a ticket it doesn't mark), so local keys like `T-12` show PRs.
  ui-check ran on demo data (board, ticket page, session header, the GitHub part with a
  repo and without), 1280 and 420 wide, light and dark.
- **Slice 4**: `node features/pulls/check.ts <owner/repo> <KEY>` ran once on a real repo,
  read-only: account and `GITHUB_TOKEN` hint read; default branch read; the list page
  and the open PRs by id cost a few points; lines like `#123 · open · checks failing (1 of
  3) · review requested`; ENG-12 matched `#123 eng-12-fix-login`.

Not done, for the owner: a day of daily use on a work project. Open questions it may answer: a
session on a provider with its own config folder may get no branch (`getSessionInfo`
reads Claude's own folder; checked and fixed in LOCAL-74, below); the first fill of
a large repo runs in one poll at start-up (accepted).

Size: about 2,950 lines of code (pulls 2,760 with the fake 356 and `check.ts` 45;
sessions 64; demo and scratch 118; tickets 3) and 985 of tests, against the estimate's
1,800 and 1,000 and its ceiling of 4,000 in all. The poller is the outlier: 870 lines
against 400.

### Follow-ups (LOCAL-74, 2026-12-03)

- **Branches on a provider's own config folder.** Confirmed by a test: the SDK's
  `getSessionInfo` reads only the folder of dev-hub's own process (`CLAUDE_CONFIG_DIR` or
  `~/.claude`) and takes no folder option, so a session on a provider with a config folder
  of its own never got a `gitBranch` and never matched a PR. Sessions now read such a
  session's branch in its own `homeDirectory` (`features/sessions/transcript-branch.ts`):
  `<folder>/projects/<project path, non-alphanumerics as "-">/<id>.jsonl`, else any project
  folder holding that file (Claude shortens long paths with a hash), and the last
  `gitBranch` read from the file's end. Sessions on Claude's own folder still go through the
  SDK. On 16 real transcripts the reader and the SDK gave the same branch.
- **A matched PR GitHub no longer has.** GitHub answers a deleted PR's id in `nodes(ids:)`
  with `null` and a `NOT_FOUND` error at `["nodes", i]`. That error failed the whole poll as
  a network error (backoff, the status saying so), worse than the re-asking the ticket
  expected. Such an error is no longer a failure, and a PR whose id comes back `null` (or
  as something other than a PR) is forgotten: removed from the index and from its tickets'
  and sessions' lists (`pulls.matches` says so), so it is neither asked for again nor keeps
  the repo on the 60 s rhythm. Listed again later, it comes back. The fake answers unknown
  ids as GitHub does and gains `remove(repo, number)`.
- **The card's count** reads `#123 +1 PR` or `#123 +3 PRs`, not `#123 +3`.

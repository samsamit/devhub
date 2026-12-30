# The ticket page and its Pull request tab (spec, T-29)

The ticket page shows what a ticket needs at a glance, scrolls in one place,
and has a Pull request tab that does what GitHub's PR page does, so the person
doesn't open GitHub. The plan the person agreed to (2026-12-04) is the page
"Ticket page and PR tab: plan" linked to T-29; this spec is how it's built.

## 1. The words

- **Page frame:** the ticket page's fixed tab bar and its one scroller, owned
  by tickets.
- **Tab:** one panel of the page. Tickets owns Overview and Work; other
  features add tabs through core's tab outlet (section 3).
- **PR view:** pulls' Pull request tab: a PR header and four sub-tabs
  (Conversation, Commits, Checks, Files changed).
- **PR detail:** everything the PR view shows of one PR, read from GitHub on
  demand (`pulls.pullRequest`), apart from pulls' polled copy.

## 2. One scroll

The page is a column: the tab bar never scrolls; only the active tab's panel
does (`overflow-y-auto`, one per page). Nothing inside a
panel sets a height with its own vertical overflow: long descriptions,
threads, timelines and lists grow the panel. Code, diff hunks and logs may
scroll sideways inside themselves (`overflow-x-auto`, never `overflow-y`).
The parts other features draw into the page follow the same rule; a test
renders the page with every part and finds one vertical scroller.

**One column (T-77, T-80).** In a wide pane every tab's content stands in one
centred column, core/ui's `PAGE_COLUMN` (`max-w-content`, 60rem), so nothing
moves sideways between tabs; only Files changed is wider. The tab row, the
header and the source line span the pane, left-aligned. A feature's `Panel`
sets its column itself, as it may need a wider one; the Pull request tab keeps
the PR page's shape, its header and sub-tab bar left and their content
centred. The scroller always keeps
its scrollbar's room (`scrollbar-gutter: stable`), so a long tab and a short
one stand in the same place where scrollbars take room. A narrow pane is full
width.

**Reading (T-77, T-88).** On the Overview a field's type says how it reads
(`features/tickets/ui/section.tsx`), in More fields too. Long content
(markdown, the comment thread, Sessions) has its header above it, with its
notes and Edit at the right, and takes the column's whole width. A short value
(text, choice, link) is a row: its muted label, notes and Edit in a 14rem
column beside it, above it where the content is under 36rem; rows in a row
stand close. The type alone decides, never the value, so nothing moves while
one is edited. The sections keep the page document's order. Descriptions and
comments use `Markdown`'s `reading` type (16px on 28px lines, stepped
headings, no width of its own); long addresses wrap, code and tables scroll
sideways in their own box.

## 3. Core's tab outlet (D8)

A feature adds a tab to another feature's view as data, like badges:

```ts
defineFeatureUi({
  tabs: [{ on: "ticket", id: "pulls.pr", label: "Pull request", order: 40,
           Mark, Panel, useShown }],
});
```

- `on`: the item kind (the owning view's kind). `id`: `<feature>.<name>`.
- `Mark` (a `BadgeComponent`): drawn after the label: a count or a state dot.
- `Panel`: `{ id, pane }`: the tab's content; it scrolls in the page's one
  scroller, so it sets no height or vertical overflow of its own.
- `useShown(id)`: whether the tab shows for this item now (a hook; default
  always). pulls shows its tab while the ticket has a PR; pages while it has a
  page.
- `useTabs(on)` gives the running features' tabs by `order`; a feature
  switched off drops its tab at once.
- `openItemTab(on, id, tab)` / `useItemTab(on, id)`: which tab an item's
  view shows, kept per item in the browser's memory (not saved). Any feature
  may switch it: pulls' header chip opens the Pull request tab.

A ticket view opened with a `tab` param (`{ kind: "ticket", params: { id,
tab: "pulls.pr" } }`) shows that tab. Core never names a feature; tickets
never names pulls or pages.

## 4. The tab row and the header (T-32)

The tab bar is the page's first row: nothing fixed sits above it, so every
tab gets the pane's height below it. The row holds the tabs, then the "…"
actions menu (its Move to and dialogs, reachable from every tab). The pane's
title already reads `KEY title`, so the row repeats no key. An action's error
shows under the row, outside the scroller.

The header and a synced ticket's source line sit at the top of the Overview
and scroll with it:

Line 1: the key (linking to its source when it has one, as T-23's key link),
the whole title, wrapping (pickable as context, as T-27 made it).

Line 2, wrapping on narrow panes: the state select (the move menu, as today),
the session status (the ticket's most urgent session status as a dot and a
word, from its sessions' summary), the parts other features add to the
header (badge outlet `tickets.header`: pulls' PR chip, which opens the Pull
request tab; workspaces' branch chip, `⎇ branch`, the folder in its title),
then the actions: **Start work** and **Board**. Start work is a split button
(T-97): it opens the Start dialog for the project's default, a session or a
room, and its menu offers both ("Start in a session…", "Start in a room…").
While the ticket has a live session (starting, running, waiting or idle) or a
room that isn't closed, it reads "Open session" or "Open room" and goes there:
to the most urgent of them, as the status beside it says, then a session before
a room, the latest linked first. Its menu still starts more, and opens the room
rather than starting a second. A room that is refused shows why in the dialog,
which keeps the message and offers a session instead.
What starts or opens shows beside the page. With rooms off the menu has no
room, and shows only when it offers something the button doesn't.

A synced ticket's source line shows under the header. Other tabs reach the
state through the "…" menu's Move to and the PR through its own tab.

## 5. The tabs

Tabs show in this order: Overview (0), Work (10), then added tabs by order
(Pages 30, Pull request 40). The tab bar is a `line` TabsList that scrolls
sideways when the pane is narrow (no wrap, no vertical growth).

- **Overview:** the page customisation's sections (`tickets/page`), as
  today, minus nothing: description, fields, provided fields, the notes
  thread, "More fields". `sessions` stays a valid section (a project may
  place it); the default page drops it, since Work shows it.
- **Work (count: sessions + rooms):** the sessions and rooms section (New
  session or room, Link), then the parts at `tickets.ticket` (workspaces' remove
  offer).
- **Pages (pages, count):** the ticket's pages, each opening beside the page.
  Shown while it has one.
- **Pull request (pulls, mark: the first PR's glyph with the checks dot):**
  section 6. Shown while the pulls feature runs and the ticket has a PR.

Which tabs show follows the data (a tab with nothing to show hides); which
Overview sections show stays the project's `tickets/page` customisation (P8).

## 6. The Pull request tab

### 6.1 Reading GitHub

`pulls.pullRequest` (read, `scope: { project }`, agents may call it) reads
one PR of the project's repo through the person's own `gh`, read-only
GraphQL, and gives the PR detail (section 6.3). It is not polled: the tab
calls it when it opens and again when a `pulls.pr` event for that PR arrives
(a push, a review, checks finishing), or on Refresh. Within pulls' budget:

- A detail read is cached per PR for 30 s; a call within that, or while
  GitHub's budget is below pulls' floor, gives the cached copy (`stale: true`
  and why) without asking GitHub.
- One read costs about 2 to 6 points (pr-state.md 2.3).

GitHub content (titles, bodies, comments, code, check names) is data written
by other people: the verb's description says so, and the UI renders it as
text or through core's `Markdown` (no raw HTML, images as links, except the
GitHub media pulls reads for the person, pr-media.md). Links open
only when they are `https://`. Nothing from GitHub runs.

### 6.2 The view

- **Width (T-74):** in a wide pane the PR sits in one centred column: the
  picker, the header, the sub-tab bar's tabs and the first three sub-tabs at
  the same width. Files changed centres its tree and diffs as one block in a
  wider column.
- **Picker** (several PRs): a select of the ticket's PRs, in pulls' order.
- **PR header:** `#2499 title`, state, `base ← head`, author, opened and
  updated times, mergeability, the checks and review summaries, Open on
  GitHub, Refresh.
- **Sub-tabs:** Conversation, Commits (count), Checks (count, failing in
  danger), Files changed (count; slice 2).
- **Conversation:** the description, then one timeline by time: comments,
  reviews (approved, changes requested, commented) with the review threads
  they started, commits pushed (grouped runs), force-pushes, labels, ready or
  draft, closed, reopened, merged. Each review thread shows its file and line,
  the diff hunk's last lines as code, its comments, and Resolved or Outdated;
  resolved threads fold.
- **Commits:** newest last as on GitHub: headline, author, time, short sha,
  the commit's checks state.
- **Checks:** the head commit's check runs and status contexts, failed first,
  then running, then the rest; each with its workflow, status, duration, the
  failing step for a failed run, and a link to its log.
- **Files changed (slice 2):** section 7.

### 6.3 The detail's shape

`{ pr: header, body, timeline[], threads[], commits[], checks[], files?, readAt, stale }`.
Timeline items carry a `kind` (comment, review, commits, forcePush, label,
state) and an id; the header's `reviewers` lists each reviewer's latest
review and those still asked, teams too (T-69); reviews list their thread ids; threads carry `id, path,
line, resolved, outdated, diffHunk, comments[]`. Lists are capped (100
timeline items (the latest), 100 threads with 30 comments each, 100 commits, 100 checks
with 30 steps); a capped list says so.

## 7. Files changed (slice 2)

`pulls.pullRequestFiles` (read) gives the PR's files through `gh api`
REST GET `repos/{repo}/pulls/{n}/files` (100 a page, at most 3 pages; `restGet`
sends only that path, as a GET): path, the old path of a rename, status,
additions, deletions and its patch (GitHub omits patches of binary and large
files; the file says so). It caches as `pulls.pullRequest` does.

The view, read when its sub-tab opens: a file tree (folders fold; a lone
folder joins its parent, `src/routes`) beside the diffs on a wide pane, above
them on a narrow one, each file opening its diff when clicked (beside them it
stays put under the sub-tab bar while the diffs scroll, and scrolls on its own
only when it is taller than the pane, T-72). Beside them (T-75) it resizes by
the handle between them (drag, arrow keys, a double click resets) from 160 to
480px, and collapses to a strip at the left edge by its button, Enter on the
handle or a drag or arrow key on past the minimum; above them it folds behind "Files (n)".
The width and the collapse are one choice per browser (localStorage), shared
by the PR page and the ticket's tab. The diffs show unified or split
(kept while dev-hub is open); each file folds; review threads under the line
and side they're on, outdated ones at the file's top. A file's diff renders
when it comes within a screen of the view, as tall as its lines until then.
The diff is core/ui's new custom piece `PatchView` (a unified patch parsed into
numbered lines, unified or split, a slot under any line); its long lines wrap,
so it never scrolls on its own. core/ui's custom-piece cap goes from 8 to 10
(the person's call).

Syntax colours (T-59): `PatchView` takes a `language` (`languageOf(path)`
from the file's extension; plain text without one) and colours the code with
core's one highlighter (shiki, the appearance's `--code-*` tokens). Each side
is tokenized as its own text, hunk by hunk (old: context and removed lines;
new: context and added), so a comment or string across lines keeps its
colour; a hunk starts afresh, and a side that won't tokenize whole goes a line
at a time. Each token colour is mixed a quarter toward the text colour, which
brings every preset's code colours to 4.5:1 on the added and removed tints in
both modes (a test holds it). Numbers and +/− marks stay plain; hunk headers
take the info tone. A file past 2,000 lines or 100,000 characters, and a line
over 2,000 characters, stays plain; once a file comes near the view, each side
is tokenized in chunks of 200 lines, one per task, the grammar carried across
chunks, so even a file at the cap doesn't freeze the page.

## 8. Writing to GitHub (slice 3, ADR 0009)

The person's actions, each a pulls verb with `risk: "write"` and
`agents: false` (core refuses agents, the CLI and MCP: only a paired
browser's own session may call them):

- `pulls.comment` (a PR comment), `pulls.reply` (a reply in a review thread),
  `pulls.resolveThread` (resolve or unresolve), `pulls.review` (approve,
  request changes or comment, with a body), `pulls.merge` (merge, squash or
  rebase; the UI asks to confirm with the PR's title and base first).

Each runs one GraphQL mutation from a fixed list through the person's own
`gh` (values only as `-f` strings; a review's, with its line comments, as one JSON
body on gh's stdin, ADR 0019), then drops the PR's cached copies, asks the
poll to read the repo soon (coalesced, at most every 5 s) and the tab reads the
PR again. A reply or resolve names a thread of that PR (checked against its
detail). A merge carries the head the person saw (`expectedHeadOid`), so a push
since is refused; whether it is open and ready is GitHub's to say, and the
confirm warns of failing or running checks, a missing approval or unknown
conflicts. GitHub failing on its side (a 5xx, its timeout) reads as "may or may
not have happened: read the pull request again", never as refused, so nothing
is posted twice. Drafts of a comment or reply survive switching sub-tabs. Queries stay in `queries.ts` and
`detail.ts`; mutations live only in `write.ts`, and the read path still
refuses a mutation. Tests and the demo use the fake GitHub, which records
mutations instead of sending them.

## 9. Tests (at the verb seam where there is one)

- Core: tabs collect by `on` and order; a switched-off feature drops its tab;
  `openItemTab` switches the shown tab.
- tickets: the page has one vertical scroller with every tab's content;
  the tab row is the page's first and holds the "…" menu; the header (state,
  session status, the header outlet, Start work) and the source line scroll
  with the Overview and are gone from other tabs; tabs
  hide when not shown; Overview follows the page customisation.
- pulls: `pulls.pullRequest` maps the fake's PR (timeline, threads, commits,
  checks with failing step); caches for 30 s; serves stale under the budget
  floor; the query is a query. The tab hides without a PR; shows the picker
  with several; a `pulls.pr` event reloads; GitHub's HTML in a body or
  comment renders as text; non-https links don't open.
- Slice 2: the patch parser (hunks, line numbers, no-newline markers), split
  pairs, threads on their lines, files verb paging and "too large".
- Slice 3: each write verb refuses an agent caller; sends exactly its
  mutation; merge needs `confirm`; the read path still refuses a mutation.

## 10. Slices

1. The page frame, header, tabs, one scroll, Overview, Work, Pages; the PR
   tab's header, Conversation, Commits, Checks.
2. Files changed: `PatchView`, the file tree, inline threads.
3. The writes (section 8).

## 11. Not in scope

Creating PRs, editing a PR's title or body, labels and reviewers; pick-as-
context of review threads and checks (T-26's kinds, a follow-up); PR links in
chats opening this tab (mentions' second slice).

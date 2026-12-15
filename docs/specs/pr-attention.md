# PRs that need you (spec)

**Status:** decided 2026-12-11 (T-46) by the building session; the user asked
for the outcome, not the design. Builds on `pr-state.md` (the poll, the index,
matching) and `provided-fields.md` (ticket fields pulls provides).

PR reviews that need the person are priority work, yet today nothing says
*who* has to act on a PR, nothing rises to the top of the sidebar, and a PR
whose branch and title name no ticket shows nowhere but `pulls.forProject`.

## 1. Who must act: `attention`

Every PR gets `attention`, relative to gh's account (the viewer), most
urgent first:

| value              | when                                                                |
| ------------------ | ------------------------------------------------------------------- |
| `reviewRequested`  | open, not a draft, and a review is requested from the viewer or a team they are in |
| `changesRequested` | the viewer's PR, open or draft, its review is changes requested     |
| `checksFailing`    | the viewer's PR, open or draft, its checks fail                     |
| `readyToMerge`     | the viewer's PR, open (not a draft), approved, checks passing or none |
| `none`             | anything else, merged and closed PRs included                       |

Only one value holds: the table's order decides. `attentionOf` in `match.ts`
is pure.

### 1.1 Reading it (the budget)

The poll's first query of each tick (the light list, or the fill's page) also
carries two searches of the repo, as aliases in the same query:

- `mine`: `repo:<o/n> is:pr is:open author:@me sort:updated-desc`
- `asked`: `repo:<o/n> is:pr is:open draft:false review-requested:@me sort:updated-desc`

`review-requested:@me` is GitHub's own rule for "requested from me or a team
I'm in", so no team membership is read. Each search takes the first 50 and
reads each PR's light fields and the checks-and-review detail the matched PRs
already use, so the viewer's PRs and the PRs asked of them stay fresh every
poll without a `nodes(ids:)` read. The searches add about one point a poll.

The answer replaces the repo's two flags (`mine`, `asked`) for every PR: one
not in a search's results is no longer the viewer's or asked of them (a review
given removes the request). Below 1,000 points left (the slow rhythm) the
searches are left out and the flags stay as last read; the open flagged PRs are
then read by id with the matched ones, so their checks and review stay true.
A search GitHub fails on (null with an error at its place) spoils nothing
else: the flags stay. When gh's account changes and no search read the new
one, the flags are cleared. The flags are stored
(`pulls_prs.mine`, `pulls_prs.asked`), so a restart shows them before the
first poll. A repo is searched only while it is polled (pr-state.md's watched
rule: open tickets, or sessions active in the last day).

`PrView` and every verb's PR carry `attention`; `pulls.pr` is emitted for a
PR whose attention is or was other than `none` as well as for matched ones.

## 2. The ticket field `pulls.attention`

A fifth read-only provided field, a choice: `review requested`, `changes
requested`, `checks failing`, `ready to merge`, `none`. A ticket's value is
the most urgent attention among all its PRs (not only the first), so a
ticket whose second PR waits for your review says so. No PR: no value.

The card's default (the row follows it) gains four badges before the PR chip,
one per value but `none`, each shown only for its value:

- review requested: `waiting` tone; changes requested and checks failing:
  `danger`; ready to merge: `success`. Each is `medium` weight and `high`
  priority, so in a narrow sidebar row who must act outlasts the state and the
  chip.

A project's own card layout may place `field.pulls.attention` like any choice.

## 3. "Needs you · PRs" at the top of the sidebar

A `sidebarTop` row of pulls' (order 11: right under the Needs you count,
above the lead's chat). It lists every PR whose attention isn't `none`
across the projects not hidden, ordered by the table above, newest update
first within a value. Nothing needs you: it renders nothing.

- First a row (not a header: the top area has none) "Needs you · PRs" with
  the count ("7 · 2 more" past five), opening the full list as a center view
  (`pulls.needsYou`, grouped by value, also the palette's "Show pull requests
  that need you"); then up to 5 rows.
- A row: `#123` and the title, then the label ("Review requested",
  "Changes requested", "Checks failing", "Ready to merge") as a badge in its
  tone at the row's end, where truncation never reaches it; the icon takes
  the tone too. Hover gives the whole title, repo, branch, and the ticket's
  key or "No ticket" with the project.
- A click opens the ticket (`ticket` view) when a ticket of that project
  shows the PR, else the PR itself in the `pulls.pr` view (the ticket page's
  Pull request tab content, on its own). Both in the center.
- A PR shown in two projects (one repo, two folders) is listed once, under
  the first project whose ticket shows it, else the oldest project. A caller
  kept to some projects (a session's tools) sees only theirs, so it may miss
  a PR listed under another.

Data: `pulls.needsYou` (read, `lists: "projects"`) gives `{ projects: [{ id,
name, prs: [PR + ticket] }] }`; the event `pulls.needsYou` carries the same
list each time it changes (its PRs without the verb's `line`; a handful of
items; one browser store, where an event beats a read still under way).

## 4. A home for PRs without a ticket

- **View `pulls.project`** (`{ projectId }`, center): titled "Pull requests ·
  <repo>", headed "Pull requests without a ticket": the repo's open PRs
  (drafts included) that no ticket of the project shows, newest first, at
  most 100. A row: number and title, then its attention label, branch, state
  and checks; it opens the PR (`pulls.pr` view). "Make a ticket" makes one,
  and Open on GitHub. It reloads when the project's status changes (each
  poll). Reached from the project's menu in the sidebar tree ("Pull requests
  without a ticket"), and from Project settings → GitHub.
- **`pulls.unmatched`** (read, project scope) lists them.
- **`pulls.makeTicket`** (write, project scope) `{ projectId, number }`:
  makes a local dev-hub ticket through `tickets.create` (the caller's own
  call, so its permissions hold) titled with the PR's title (one line, cut to
  180), and links the PR to it. Never a Linear issue (it creates no source
  record; connectors push only edits of synced tickets) and never a GitHub
  write. Refused when the PR already shows on a ticket, while another call
  makes one for it, or when tickets isn't running.
- **Links**: `pulls_links (ticket_id, repo, number)`, dev-hub's own data. A
  linked PR shows on its ticket as a key match does (5.1 of pr-state.md
  gains "or linked with Make a ticket"). A removed ticket's links go with it,
  at the next start when it went while pulls was off.

## 4.1 Cards and the way back (T-48)

- **A PR's card** (`ui/pr-card.tsx`), in `pulls.project` and the full
  `pulls.needsYou` list (the sidebar rows stay one line): `#n` and the title,
  with the key the title or branch names (the matcher's key shape, upper
  case, leaving out version numbers such as `lodash-4.17.21` and words such
  as `utf-8` or `fix-123`) as a badge where no ticket shows the PR; then badges for who must act
  (not in the full list, whose group says it), the state (open, draft, merged,
  closed in the state's tone), the checks (passing, failing, running, with
  counts) and the review (approved, changes requested, review requested),
  leaving out a badge who must act already says (as a badge or as the
  group's heading; ready to merge implies approved and checks passing); then who opened it, `head →
  base` and "updated …". The full list's card leads with the ticket's key or
  "No ticket", and the project. Make a ticket and Open on GitHub stay beside
  the card in `pulls.project`.
- **Author and base** come from the poll's own light read: `author { login }`
  and `baseRefName` on the nodes it already reads, no call or connection of
  their own (no points). Stored as `pulls_prs.author` and `pulls_prs.base`
  (null for a deleted account, or for a PR not read since the columns came:
  it fills as the poll reads it again). `PrView` carries `author` and
  `baseBranch`.
- **Back**: a PR opened from either list gets `from` in its view's params
  (`pulls.needsYou` or `pulls.project:<projectId>`), and the `pulls.pr` view
  then starts with a back button named after that list ("Pull requests
  without a ticket", "Pull requests that need you"), opening it in the same
  pane, as Settings' drill-downs do. Opened from the sidebar, it has none; a
  sidebar row whose PR is already shown (with `from` or not) opens that view,
  so a PR never shows in both panes.
  No view goes back on Esc, so neither does this one; the pane's Back does
  (`pane-history.md`).

## 5. Rules kept

- Read-only towards GitHub: two more `search` reads in the poll's query, no
  mutation; the read-only tests still hold.
- No new person-only verbs; `pulls.makeTicket` calls `tickets.create` with the
  caller's own context.
- UI: one scroller per view, cursors on every clickable, Firefox.

## Tests

- `pulls.test.ts`: `attentionOf` table; the searches ride on the first query
  only and are dropped below 1,000 points; flags replace (a review given drops
  "review requested"); a team request; flags survive a restart; `pulls.pr` for
  an unmatched PR that needs you; the field's most-urgent value across PRs;
  the card's default badges; `pulls.needsYou` (hidden projects left out, a PR
  once, ticket named, event on change only); `pulls.unmatched`;
  `pulls.makeTicket` (link, refusal when shown, no GitHub call).
- UI tests: the block's labels, order, empty state, click targets; the
  project view's rows and Make a ticket.

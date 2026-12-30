# Linear tickets (spec, LOCAL-57)

**Status:** slices 1a and 1b (read-only sync) built 2026-11-30 on branch
`worktree-agent-a237cf554a7cdb209`; slice 2 (write-back) built 2026-12-01 on
`local-62`, as "Slice 2: write-back" near the end says, where it changes this
plan (an outbox of unsent edits); slice 3 not built. Board
decision D21 (`docs/plan.html`). What was built, where it differs from this
plan, and the owner's checklist are in "As built" at the end. The rest of
this document is the plan as decided.

**Note (2026-12-01, LOCAL-70, D24):** the owner asked for **connectors**:
`features/connectors` replaces `features/linear`, Linear becomes the first
kind of one engine, beside the person's own command (Custom). This reverses
section 1's "No shared tracker module is built" and section 15's "Not
planned: other trackers and a shared tracker layer". What Linear does stays
as this document says; where it lives and what its verbs are called change.
Spec: `docs/specs/connectors.md`.

**Built 2026-12-03 (LOCAL-71):** `features/linear` is gone. Linear is the
`linear` kind in `features/connectors/kinds/linear/` (client, catalogue, fake,
check script), on the engine in `features/connectors/engine/`. Verbs are
`connectors.*` (section 11 of connectors.md maps each `linear.*` verb to its
new name), a workspace is a **connection**, a project's connection is a
**link**, a team is its **target**, the key is the secret
`connectors/<connection id>`, and `errorKind` "linear" is "source". The
behaviour this document gives is unchanged: `app/connectors*.test.ts` are the
old app tests with renames only. Items 5 to 12 of 12.3 were not run before
the build (the owner's call); the owner runs them on main. The
read-only checklist (12.3 items 1 to 4) ran on team ENG on 2026-12-01; the
results are in that spec's section 18.

## In short

A project can be **connected** to one Linear team. Then:

- **Linear issues come in as tickets.** Issues of that team that match the
  connection's **entry rule** (everyone's or assigned to me, optionally one
  label) appear as tickets of the project: on the board, in the sidebar, on
  the ticket page, with sessions and rooms like any ticket. A synced ticket
  shows Linear's identifier (`ENG-123`) as its key; a local one keeps `T-12`.
- **Linear holds the truth.** A synced ticket's title, state, description and
  comments are Linear's. dev-hub keeps a copy to show and to hand to
  sessions. A project's other fields (the plan link, anything it added) stay
  dev-hub's own on a synced ticket, as on a local one.
- **An edit in dev-hub is made in Linear first.** Changing a synced ticket's
  title, state or description, or commenting, sends the change to Linear and
  shows it in dev-hub only once Linear has accepted it. When Linear can't be
  reached or refuses, or changed the same part meanwhile, the edit is kept
  as an **unsent edit** on the ticket, visible until it goes out or the
  person drops it (LOCAL-62; "Slice 2: write-back" below).
- **A change in Linear shows in dev-hub** within about a minute, by polling
  for what changed since the last look (Linear's webhooks need a public
  HTTPS address, which a local app has none of).
- **Local tickets are untouched.** They live in the same project and on the
  same board, and nothing about them changes.
- **Nothing is deleted for you.** An issue that is deleted in Linear, moves
  to another team, or whose project is disconnected leaves a **detached**
  ticket: it keeps its key, its sessions and its rooms, and works as a local
  ticket from then on.
- **Agents write to Linear only if you say so.** Each connection has one
  switch, off by default: "Agents may write to Linear".

It is a separate optional feature, `features/linear`, off by default. It
reaches `tickets` through two verbs: `tickets.adopt` (in) and `linear.push`
(out), which `tickets` calls by the name stored on the ticket.

## Scenarios

1. **Connect.** In Settings, Linear: pick the project, paste a personal API
   key (or pick a workspace whose key dev-hub already holds), pick the team,
   choose "Assigned to me" or "Everyone's", accept "Use ENG's states for this
   project", Connect. The open issues that match arrive on the board.
2. **Start work.** Open `ENG-123` on the board, Start work, in a session. The session's
   first message opens with the ticket block, which names `ENG-123`, its
   Linear URL, and what the session may write. The session is titled
   `ENG-123 · <title>` and its badge reads `ENG-123`.
3. **Move it.** Drag `ENG-123` to `in_review`. dev-hub sets the state in
   Linear, and the card moves when Linear has accepted it. A teammate looking
   at Linear sees the move under your name.
4. **A teammate edits.** Someone rewrites the description in Linear. Within a
   minute the ticket page shows the new text.
5. **Both edit.** You edit the description in dev-hub while a teammate has
   changed it in Linear since you loaded it. Your save is not sent: "Changed
   in Linear since you read it." The page now shows Linear's text, and your
   text is an unsent edit on the ticket: Send anyway, or Drop.
6. **Offline.** Linear can't be reached. Reading works. A save on a synced
   ticket is kept as an unsent edit, shown on the ticket page and counted on
   the project's Linear mark, and goes out with the next sync that reaches
   Linear. Local tickets work.
7. **Deleted in Linear.** `ENG-140`, which has a session, is deleted in
   Linear. The ticket stays, marked "No longer in Linear (deleted)", with its
   session; it is now edited locally.
8. **A local ticket.** "New ticket" still makes `T-13`, only in dev-hub.
   "New issue in Linear…" (the project's Linear menu) makes `ENG-141`.

## The words

Added to `CONTEXT.md` when built.

- **Connection**: the tie between one project and one Linear team, with its
  entry rule and its agents switch. A project has at most one.
- **Workspace**: a Linear workspace as one API key sees it; several
  connections may share one workspace and so one key.
- **Entry rule**: which of the team's issues become tickets. _Avoid_: filter
  (an issue that stops matching does not leave), scope (a verb's word).
- **Synced ticket**: a ticket whose title, state, description and comments
  are Linear's. **Local ticket**: one that lives only in dev-hub.
- **Source**: what a ticket says about where it comes from: the feature that
  owns it, the key and URL it shows, and whether it is still **live**.
  A local ticket has none.
- **Detached ticket**: a ticket that was synced and is no longer; it keeps
  its source's key and URL, and is edited locally.
- **Adopt**: to make or update a ticket from its source (`tickets.adopt`).
  **Push**: to make a dev-hub edit in the source (`linear.push`).

## 1. Where it lives, and the seam in tickets

### Options

| Option | For | Against |
| ------ | --- | ------- |
| **A. `features/linear`, a separate optional feature** (recommended) | D8: deleting the folder removes Linear; tickets stays usable without it; the Linear client, the poller and the key stay out of tickets, which is already 8,500 lines. | tickets must gain a seam, and the seam is a contract. |
| B. Inside `tickets` | No seam. | Every tickets user carries Linear's code, timers and credential use; it can't be switched off apart from tickets; tickets grows by half again. |

**Recommended: A**, `features/linear` with `requires: ["projects",
"tickets"]`, off by default and not in `features.json`.

### The seam: what tickets gains

Only what one tracker needs. tickets never names `linear`; it reads a feature
name from the ticket's stored source.

1. **A source on a ticket.** Stored with the ticket (section 10.2) and shown
   in the ticket item as `source`: `null` for a local ticket, else
   `{ feature, label, key, url, live, note, details, owns }`:
   - `feature`: the owning feature's name (`linear`); `label`: what people
     read (`Linear`);
   - `key` and `url`: the handle it shows and where it opens;
   - `live`: false once detached; `note`: one line saying why;
   - `details`: up to 8 `{ label, value }` pairs, display only (assignee,
     priority, labels, estimate);
   - `owns`: `{ fields: string[], comments: boolean }`: which of the
     project's fields and whether the thread are the source's. Title and
     state always are.
2. **`tickets.adopt`** (write, `agents: false`): the way in. It makes or
   updates the tickets of one project from a source, matched by the source's
   own id; it sets title, state, the owned fields, the source, and adds or
   updates comments by their external id; it can mark a ticket detached. It
   never calls push. Up to 100 items a call; more than 50 changed tickets go
   out as one `tickets.restructured`, as a structure change does.
3. **Push before write.** `tickets.update`, `tickets.setFields` and
   `tickets.comment`, on a ticket whose source is live, call
   `<source.feature>.push` for the parts the source owns, and write locally
   only what push returns. When that verb isn't registered (the feature is
   off) they refuse: "ENG-123 is Linear's; switch the linear feature on to
   change it." `tickets.create` takes an optional `in` naming a source
   feature and creates through the same verb.
4. **Lookup by source key.** A verb's `ticketId` takes the ticket's id, a
   local key (`T-12`) or a source key (`ENG-123`), any case.
5. **One more comment author**: `{ kind: "external", name }`.
6. **One badge outlet** for a project's tickets (the board header and the
   project's header in the Tickets section), `on: "tickets.project"`, where
   another feature shows a mark (section 11).

`tickets.removed` and `projects.removed` already exist and are what linear
hears.

### What a second tracker would cost

A second feature folder (say `features/github`) that calls `tickets.adopt`
and offers `github.push` with the same input. Nothing in tickets changes as
long as it needs only what Linear needed: one source per ticket, title and
state owned, a set of owned fields, a flat comment thread, display-only
details. Anything more (two sources on one ticket, editable details, per-field
conflict state) is a new seam decision. No shared tracker module is built:
the two features would each hold their own client and poller, and that
duplication is accepted until a third exists.

## 2. The connection

One row per project: the workspace (whose key it uses), the team, the entry
rule and the agents switch. One team per project; one project per team is not
enforced (two projects may follow the same team).

**The entry rule** decides which issues become tickets. It is two fixed
choices, not a filter language:

- **Whose**: "Assigned to me" (the key's user) or "Everyone's".
- **Label** (optional): one label name; only issues carrying it enter.

An issue enters when it is in the team, matches the rule, and is open (its
state's type is not `completed`, `canceled` or `duplicate`) and not archived
or in the trash.

**Once in, an issue is followed** until it is deleted, leaves the team, the
project is disconnected, or the person removes the ticket. An issue that
stops matching the rule (unassigned from you, the label removed, completed)
stays and keeps syncing: a completed issue must show as done, not vanish.
This is the lesson of guild, the owner's earlier tool: its "assigned to me"
scope dropped tickets as assignments changed, and many links ended "missing"
though Linear still had every one.

**Removing** a synced ticket (`tickets.delete`, the person's approve verb)
deletes dev-hub's copy only, never the Linear issue. linear hears
`tickets.removed` and remembers the issue as dropped, so the next change in
Linear doesn't bring it back.

## 3. The mapping

A fixed mapping, with one choice at connect time (the states) and none
written as configuration. **Since LOCAL-61 (2026-11-30)** this fixed mapping
is the default of a mapping each project may set: see
`docs/specs/ticket-integrations.md`. guild's mapping language (paths, value maps,
templates, per-field direction, a 674-line mapper UI) was used by nobody; its
one real connection was four lines.

| Linear | In dev-hub | Shown | Editable in dev-hub |
| ------ | ---------- | ----- | ------------------- |
| `identifier` | the ticket's key | card, page, badge, session title | no |
| `title` | title | everywhere | yes (slice 2) |
| `state` | state, by name (3.1) | board column, page | yes (slice 2) |
| `description` | the project's field named `description`, if it is a markdown field | page, ticket block | yes (slice 2) |
| comments | the project's comment thread, if it has one (3.3) | page, ticket block | add only (slice 2) |
| `url` | `source.url` | "Open in Linear" on the page | no |
| assignee, priority, labels, estimate | `source.details` | one line under the page's header | no |
| team | the connection | Settings | no |

### 3.1 States

A project has one ordered state list, shared by local and synced tickets
(they are on one board). The rule has no table:

> A Linear state corresponds to the project state whose name is the Linear
> state's name written as a dev-hub state name: lowercased, every run of
> other characters turned into `_`. "In Review" is `in_review`.

- **In.** A synced ticket's state is that name. If the project has no such
  state, the ticket shows in the board's Unknown column, which tickets
  already has (spec 2.4), and the connection says "Linear has a state this
  project lacks: in_qa" with a button to add it.
- **Out.** Moving a synced ticket to a state sends the team's state of that
  name. A project state the team lacks (a local `parked`) takes local
  tickets only; moving a synced ticket there is refused, naming the states
  it can take. Nothing is guessed from a category: guild once sent only a
  category and Linear picked "Validation" for "In Progress".
- **Categories** stay the project's. When dev-hub proposes states it reads
  Linear's state type: `completed`, `canceled` and `duplicate` are `done`,
  every other type (`triage`, `backlog`, `unstarted`, `started`, and any
  type not known) is `open`. The type is a plain string in Linear's schema,
  so an unknown one must not break anything.
- **The one choice at connect: "Use ENG's states for this project".** It
  sets the project's states to the team's, in workflow order (by type:
  triage, backlog, unstarted, started, completed, canceled; then Linear's
  position), followed by the project's own other states that still hold
  tickets. It is an ordinary `hub.customise` call from the Settings page,
  the person's own click; the lead can do the same with `hub.customise`.
  Declining it keeps the project's states, and synced tickets in other
  states show as Unknown.
- **Later changes in Linear** (a state added or renamed) are never written
  into the project's structure for you. The connection reports the
  difference and offers the same button.
- Two team states whose names give the same dev-hub name: the second, in
  workflow order, gets `_2`. Rare; noted on the connection.

State names have no display label in dev-hub (a known limit of tickets), so
"In Review" reads `in_review`. A label on states would fix that for every
project; it is not part of this plan.

### 3.2 Fields

- **Description** goes to the field named `description` when the project's
  structure has it as a markdown field (the default structure does). A
  project without it shows no description, and the connection says so. No
  choice of field.
- **Longer than dev-hub's limits.** A description over the markdown limit
  (30,000 characters as JSON) is shown cut, with a note and the link, and
  is read-only in dev-hub: saving a cut text would cut Linear's. A title
  over 180 characters is shown cut; renaming it in dev-hub replaces it.
- **The project's other fields** (`plan`, any custom field) are dev-hub's
  own on a synced ticket: stored only in dev-hub, edited as on a local
  ticket, never sent to Linear. This is where an agent's handoff goes while
  agents may not write to Linear (section 7).
- **Details** (assignee, priority when set, up to 10 labels, estimate) are
  read-only label and value pairs on the page. They are not project fields,
  so they are not card parts or condition subjects in this plan.
- **Images.** Linear stores uploads privately (`uploads.linear.app` needs
  the key), so images in a description don't render in dev-hub; the
  markdown shows a broken image and the link to Linear. No proxy is built.

### 3.3 Comments

Synced only when the project's structure has a comment thread (a `comments`
field, opt-in per project as D18 decided). The connection page offers "Add a
comment thread" when it has none.

- **In:** each Linear comment becomes a comment with author
  `{ kind: "external", name }`, Linear's time and its markdown. Replies are
  flat, in time order. An edit in Linear replaces the comment's text (the
  comment is Linear's). A comment deleted in Linear stays in dev-hub; the
  API gives no cheap way to notice. A body over 4,000 characters is cut with
  a note. On entry an issue brings its latest 20 comments; earlier ones stay
  in Linear, and the page says so.
- **Out:** a comment posted in dev-hub is created in Linear and stored with
  the id Linear gave it, so the next poll doesn't add it twice. (guild
  matched by equal text within five minutes and showed comments twice.)
- Comments stay append-only from dev-hub's side.

## 4. Keys and identity

- **Every ticket keeps a number.** A synced ticket takes the project's next
  number like any ticket, and shows its source key instead of `T-n`. The
  schema's `number NOT NULL` stays, and the ticket's identity (its id) never
  changes. The cost: local keys get gaps (after 80 issues arrive, the next
  local ticket is `T-93`). See "For the lead to decide".
- **No rekeying, ever.** guild rekeyed tickets when a tracker handed back a
  key, and four of its twelve sync fixes were for that (workspaces, runs,
  triggers and aliases lost on rekey). Here a ticket's id is stable and its
  shown key changes only by gaining a source.
- **Lookup.** `ticketId` in every tickets verb: the id, `T-12`, or
  `ENG-123`, any case, within the project. `linear.connect` refuses a team
  whose key is `T`, since its identifiers would read as local keys.
- **The ticket block** opens with the shown key and adds one sentence for a
  live synced ticket, written by tickets from the source: that it is kept
  in step with Linear (the URL), which parts are Linear's, and whether this
  session may change them (section 7).
- **Session title and badge** use the shown key: `ENG-123 · <title>`.
- **A team move** changes the issue's identifier in Linear. The issue has
  left the connection's team, so the ticket detaches and keeps the key it
  had (section 8).
- **Linking a local ticket to an existing Linear issue: not planned** until
  missed. **Sending a local ticket to Linear: later** (after slice 3).
  Because numbers are kept, a sent ticket would answer to both `T-12` and
  `ENG-130`, so it needs no rekeying; it is left out only to keep the first
  slices small.

## 5. How changes arrive

### 5.1 Polling

Linear's webhooks need "a publicly accessible HTTPS, non-localhost URL" and
an admin to create them, so a local app polls. Linear's rate-limiting page
discourages polling; this design polls politely and says so (Risks).

One timer for the feature (as `schedules` has), started in the manifest's
`start` and ended in `stop`; the clock and `fetch` are injected. For each
connection, every 60 seconds, two requests:

1. **Issues changed:** the team's issues with `updatedAt` after the
   connection's cursor, `includeArchived: true`, 50 a page, every page.
   The query is not narrowed by the entry rule, so followed issues that no
   longer match are still seen; the rule is applied in dev-hub to issues not
   yet followed.
2. **Comments changed** (only when the project has a thread): comments with
   `updatedAt` after their own cursor on issues of the team. Asked apart
   because the documentation doesn't say that a new comment changes its
   issue's `updatedAt`.

- **The cursor** is the latest `updatedAt` Linear returned, minus two
  seconds; it moves only after every page is applied. It is Linear's time,
  never the machine's. Re-reading the last change each time is harmless:
  adopting an unchanged issue changes nothing and emits nothing. The
  documentation doesn't state the sort direction of `orderBy: updatedAt`,
  so nothing depends on it.
- **First sync** asks with the entry rule in the query (so a team of 10,000
  issues isn't pulled), open issues only, 25 a page with each issue's latest
  20 comments.
- **A daily check** (and one after every reconnect) asks for the followed,
  not-done issues by id, and catches what the changed-since query can't
  show: an issue that left the team, or one Linear no longer returns.
- **Sync now**: `linear.sync`, a button on the project's Linear mark and in
  Settings; refused when the last one was under 5 seconds ago.
- **Cost.** Two requests a minute is 120 an hour per connection against
  2,500 an hour per key. Complexity is charged by page size, not by what
  comes back: about 1,000 points a poll, 60,000 an hour against 3,000,000.
  Ten connections on one key use about a fifth of both.

### 5.2 Backoff

| What happens | What the poller does |
| ------------ | -------------------- |
| HTTP 429 or `RATELIMITED` | Waits for `Retry-After`, else `X-RateLimit-Requests-Reset`; says "Linear's rate limit; next sync at 14:05". |
| Fewer than a fifth of the hour's requests left (`X-RateLimit-Requests-Remaining`) | Polls every 5 minutes until the hour resets. |
| Network error or 5xx | Retries after 1, 2, 4, 8 minutes, at most 15; back to 60 seconds on success. |
| Key refused (HTTP 401, or `AUTHENTICATION_ERROR` under any status) | Stops this workspace's connections; "Linear refused the key". No retries until the key is replaced. |
| Any `errors` in a 200 answer | Treated as a failed poll; the cursor doesn't move. |

A machine that slept just polls on waking; the cursor makes up the gap.

### 5.3 One at a time

Each connection has one queue: a poll and a push never run together, and
pushes run in order. A poll therefore can't apply an older reading of an
issue over a write that finished meanwhile. This replaces guild's outbox,
readback and "hold back" logic, where a readback once undid the next edit.

## 6. How changes leave, and conflicts

### 6.1 Options

| Option | For | Against |
| ------ | --- | ------- |
| **A. Confirm first** (recommended): the edit goes to Linear; dev-hub shows it when Linear accepts. | No second copy can drift: there is nothing unsent, so nothing to retry, show as pending, resolve or lose. The board already moves a card only when `tickets.upserted` arrives. | No edits to synced tickets while offline. A write waits for two Linear requests (well under a second, usually). |
| B. Optimistic with an outbox: the edit lands in dev-hub at once and is sent after. | Instant; works offline. | Needs per-field pending state, retries, a "discard" action, a stored three-way conflict and a UI to resolve it. This is where guild's sync bugs were, and in real use no conflict ever occurred and no send ever stayed failed. |

**Recommended: A.** It is what "an edit in dev-hub is the edit in Linear, not
a second copy" means, and it removes the machinery guild paid most for and
used least.

### 6.2 A push

`linear.push` is called by tickets with the change: a title, a state, owned
field values, a comment, or a new ticket. For one issue:

1. **Read** the issue's current title, state and description (one request).
2. **Compare** each part being changed with what dev-hub last received from
   Linear. If Linear's differs, stop: adopt Linear's values now, and fail
   with "Changed in Linear since you read it".
3. **Write** only the changed parts (`issueUpdate`, `commentCreate`,
   `issueCreate`).
4. **Return** what Linear's answer holds; tickets writes that locally in its
   one synchronous step and emits `tickets.upserted`.

- **The conflict rule** is therefore: Linear's last write stands; a dev-hub
  write that would overwrite something the writer hasn't seen is refused at
  that moment, and the writer (the person in the editor, or the agent, whose
  tool error tells it to read the ticket again) redoes it on the new value.
  Different parts never conflict, since a push names only what changed.
  Nothing is stored about a conflict and nobody resolves one later.
  A change that lands in Linear between steps 1 and 3 is overwritten; Linear
  offers no conditional update, and the window is milliseconds.
- **Refusals lose nothing.** A refused save leaves the draft in the editor
  with the reason; a refused board move leaves the card and shows the error
  above the board (as today); an agent gets the reason as its tool's error.
- **A failed request.** A network error on the write is retried once.
  `issueUpdate` is safe to repeat. A comment is created with an id dev-hub
  chose (`CommentCreateInput.id`), so a repeat can't post it twice.
- **Linear refuses** (a read-only key, a team the key can't reach, a state
  that no longer exists): the push fails with Linear's own message, and the
  connection remembers "this key can't write" to say so in Settings.
- **A crash between Linear's answer and dev-hub's write** leaves dev-hub
  behind by one edit; the next poll sees the issue's new `updatedAt` and
  adopts it.

## 7. What agents may do

A ticket's sessions have two bound verbs (rewrite its fields, comment), and
the lead has its tickets write switch. On a synced ticket those writes would
reach the team's tracker under the person's name, since a personal key acts
as its user.

| Option | For | Against |
| ------ | --- | ------- |
| A. Allowed | P4 in full; the handoff lands where the team reads. | Text an agent wrote appears to teammates as yours, unasked. |
| **B. A switch per connection, off by default** (recommended) | One clear grant, per team; off is safe; on is A. | With it off, an agent's handoff can't go in the description. |
| C. Each write waits for your OK | The most careful. | A queue of pending writes, an approve verb and a UI for it; sessions block on it. |

**Recommended: B.** "Agents may write to Linear", per connection, off by
default, set by the person only (`linear.connect` and `linear.configure` are
`agents: false`).

- **Off:** `linear.push` refuses a change made by an agent, saying that this
  ticket's title, state, description and comments are Linear's and that the
  project's other fields are open to it. The ticket block says the same, so
  a session writes its handoff to a dev-hub-only field (the default `plan`
  link, or a markdown field the project adds, such as `notes`).
- **On:** agents' writes go to Linear like the person's. A comment an agent
  posts starts with a line saying so: "Posted by a Claude session in
  dev-hub" (the lead: "by dev-hub's lead"). A description can't carry that.
- **How tickets tells push who is writing:** `linear.push` is
  `agents: false`; tickets calls it as the user (as it already does for
  `sessions.bind`) and passes `byAgent`. No agent can call push itself.
- **How it shows:** the switch on the connection in Settings; a line on a
  synced ticket's page ("Agents can't change this ticket in Linear"); the
  sentence in the ticket block.
- The lead's tickets write switch and a working session's limits (it can't
  change title or state) apply as before; this switch is on top.
- C can follow if B proves too coarse.

## 8. Leaving

Rule: **dev-hub deletes no ticket on its own.** A ticket that stops being
synced is **detached**: `source.live` is false, `source.note` says why, the
key and URL stay, sessions and rooms stay, and edits are local from then on.

| What happens | How dev-hub learns | What the ticket does |
| ------------ | ------------------ | -------------------- |
| Completed or canceled in Linear | The poll | Moves to that state; stays synced. |
| Stops matching the entry rule | Nothing to learn | Stays synced (section 2). |
| Archived in Linear (automatic, months after closing) | The poll (`archivedAt`) | Stays as it is; it is already done. Synced again if unarchived. |
| Deleted (in Linear's trash) | The poll (`trashed`), else the daily check | Detached: "Deleted in Linear". |
| Moved to another team | The daily check (the issue answers with another team) | Detached: "Moved to OPS as OPS-9". |
| No longer returned (permanently deleted, or the key lost access) | The daily check, then one read of that issue to confirm | Detached: "No longer in Linear". |
| Many issues stop being returned at once | The daily check | Nothing detaches; the connection shows "Linear no longer returns 37 issues; check the key's team access". Up to 10 a day are confirmed one by one. |
| The person removes the ticket | `tickets.removed` | Gone from dev-hub; the issue is untouched and doesn't come back. |
| The project is disconnected | `linear.disconnect` | Every synced ticket detaches: "Disconnected 2026-12-03". |
| The key is revoked | A refused request | Nothing detaches. Polling stops; reads work; writes are refused with the reason until the key is replaced. |
| The linear feature is switched off | The runtime | Tickets stay, marked synced; writes to Linear's parts are refused until it is on again. |
| The project is removed from dev-hub | `projects.removed` | The connection is dropped; tickets stay stored as tickets does today. |

- **Coming back.** Connecting the same team again, or an issue restored from
  the trash, re-attaches the ticket: adopt matches on the issue's id and
  sets it live.
- **Tidying.** The connection page lists detached tickets and has "Remove
  the ones without sessions or rooms" (the person's click, through
  `tickets.delete`).
- **The key** is deleted from the secret store when the last connection of
  its workspace is disconnected and the person confirms "Forget the key".

## 9. Credentials

A Linear **personal API key**, sent as `Authorization: <key>` (no `Bearer`).
The person creates it in Linear under Settings, Account, Security & Access;
a workspace's admins may have disallowed that for members, and a key may be
restricted to reading or to some teams, so "can't write" and "team not
listed" are ordinary outcomes to explain, not errors to hide.

**One key per workspace, not per connection** (the brief said per
connection): a person has one key per Linear workspace, and three projects
following three teams of one workspace would otherwise mean pasting the same
key three times and replacing it three times. A connection names its
workspace; `linear.setKey` validates a key (`viewer`, `organization`,
`teams`) and stores it under that workspace's id. See "For the lead to
decide".

**What linear needs from core's secret store (LOCAL-56):**

1. `set(name, value)`, `has(name)`, `delete(name)` and a server-only
   `read(name)`, reachable from a `VerbContext` and from a feature's `start`
   hook and timers (the poller reads the key with no verb call in progress).
2. Names in a feature's own space (`linear/<workspace id>`); a feature reads
   only its own.
3. A way to mark a verb input as secret (`linear.setKey`'s `key`), so no
   transport, log, transcript or agent tool listing ever holds it. linear
   also marks that verb `agents: false`.
4. No value in any verb output, event or log, which linear keeps on its side
   too: its client never puts the key in an error, and its verbs return only
   whether a key is held.
5. `read` may be asynchronous and may fail (a locked keychain); linear shows
   "The key can't be read" and stops polling that workspace.
6. An in-memory store for tests and `pnpm demo`.
7. Nothing else: no listing, no rotation, no sharing between features.

Connecting, disconnecting, setting and forgetting the key, and the agents
switch are the person's verbs (`agents: false`).

## 10. Verbs, events, storage

### 10.1 linear's verbs

| Verb | Risk | Agents | Scope | Does |
| ---- | ---- | ------ | ----- | ---- |
| `linear.workspaces` | read | yes | free | The workspaces dev-hub holds a key for: name, the key's user, whether the key works. Never the key. |
| `linear.setKey` | write | no | free | Checks a key with Linear, stores it under its workspace, returns the workspace and its teams. Replaces an earlier key of that workspace. |
| `linear.forgetKey` | write | no | free | Deletes a workspace's key; refused while a connection uses it. |
| `linear.teams` | read | no | free | A workspace's teams and each team's states, asked of Linear now (for the picker and the states step). |
| `linear.connect` | write | no | project | Connects a project to a team with an entry rule and the agents switch; starts the first sync. |
| `linear.configure` | write | no | project | Changes the entry rule or the agents switch. A wider rule brings more issues in; a narrower one removes none. |
| `linear.disconnect` | write | no | project | Stops syncing and detaches the project's synced tickets. Deletes nothing. |
| `linear.connections` | read | yes | project, lists | Each project's connection: team, rule, switch, when it last synced, its error, counts, and states the project lacks. |
| `linear.sync` | write | yes | project | Syncs one project now. |
| `linear.push` | write | no | project | The seam: makes one dev-hub change in Linear (section 6.2). Called by tickets. |

`linear.disconnect` and `linear.forgetKey` are not approve verbs: they
delete no work, and `agents: false` already keeps them the person's.

### 10.2 What changes in tickets

| Verb | Change |
| ---- | ------ |
| `tickets.adopt` | New (write, `agents: false`, scope project): section 1. |
| `tickets.create` | Optional `in` (a source feature's name): creates through `<in>.push` and stores the ticket with its source. |
| `tickets.update` | On a live synced ticket: title and state go through push first. |
| `tickets.setFields` | On a live synced ticket: owned fields go through push first; the others are written as before. |
| `tickets.comment` | On a live synced ticket whose source owns comments: through push first; the row keeps the external id. |
| `tickets.get`, `.list`, every `ticketId` | Also found by source key. The item carries `source`; `key` is the source's while it has one. |
| `tickets.delete` | Unchanged; its description says it never deletes the Linear issue. |
| `tickets.start` | Unchanged; the title and block use the shown key. |

The manifest's description tells the lead what a synced ticket is, which
parts are the source's, and that `tickets.create` takes `in`.

### 10.3 Events (D13: each carries its item)

- `tickets.upserted { ticket }`, with `source`; `tickets.commented`;
  `tickets.restructured` for a first sync of more than 50. No new tickets
  event.
- `linear.connection { connection }`: one project's connection item, after
  every sync and every change of status.
- `linear.disconnected { projectId }`.
- `linear.workspace { workspace }` and `linear.workspaceRemoved { id }`.

Heard by linear: `tickets.removed` (remember the issue as dropped),
`projects.removed` (drop the connection), `hub.customised` for tickets'
structure (recount the states the project lacks; start or stop asking for
comments).

### 10.4 Storage

Forward-only migrations, each feature's own tables.

**tickets**, one migration (`004-source`):

- `tickets_tickets` gains `source_feature`, `source_id`, `source_key` and
  `source` (JSON: label, url, live, note, details, owns), all nullable; a
  unique index on `(project_id, source_feature, source_id)` where set, and
  an index on `(project_id, source_key)` compared without case.
- `tickets_comments` gains `external_id`, unique per ticket where set.

**linear**:

| Table | Columns |
| ----- | ------- |
| `linear_workspaces` | `id` (Linear's organization id), `name`, `url_key`, `user_id`, `user_name`, `key_state` (ok, refused, unreadable), `can_write` (unknown, yes, no), `checked_at` |
| `linear_connections` | `project_id` (key), `workspace_id`, `team_id`, `team_key`, `team_name`, `whose` (me, anyone), `label`, `agents_write`, `issues_cursor`, `comments_cursor`, `checked_at` (the daily check), `synced_at`, `error`, `retry_at`, `created_at` |
| `linear_states` | `project_id`, `state_id`, `name`, `type`, `position`, `slug`; the team's states as last read, for both directions of 3.1 |
| `linear_issues` | `project_id`, `issue_id`, `ticket_id`, `identifier`, `updated_at` (Linear's), `seen` (JSON: the title, state id and a hash of the description last received, and whether it was cut), `dropped`, `gone` |

No key, and no part of one, is in any table.

## 11. UI

- **Settings, a "Linear" page** (`defineFeatureUi({ settings })`, group
  Work). A list of projects: connected ones with team, rule, "Synced 40 s
  ago · 42 tickets" or the error in plain words with its action (Replace the
  key, Sync now), and a row menu (Sync now, Change, Disconnect…). One
  connection on the page, as a form with steps: project; key (a password
  field, or a workspace already held: "Acme, as Ann"); team; entry rule; the
  states step (the team's states beside the project's, "Use ENG's states");
  the comment thread ("Add a comment thread" when the project has none); the
  agents switch with what it means; Connect. For an existing one: the same
  form, the states the project lacks, detached tickets with "Remove the ones
  without sessions or rooms", and Disconnect with a confirm that says what
  stays. The key field is never filled back in.
- **The project's Linear mark**, a badge on `tickets.project` (the board's
  header and the project's header in the Tickets section): quiet when all is
  well, a warning tone and "Not syncing" when not. On the board it is a
  small menu: Sync now, New issue in Linear… (slice 3), Linear settings. In
  the sidebar header it is passive.
- **A synced ticket** differs by its key (`ENG-123` against `T-12`)
  everywhere a key shows. On its page, under the header: "Linear" with "Open
  in Linear", the details line, and one muted line saying which parts are
  Linear's. A detached ticket's page says "No longer in Linear" with the
  note, and its card's key is muted. No new card part and no new condition
  subject until a project asks for one.
- **Writing.** A save or a move on a synced ticket shows as busy until
  Linear answers; a refusal shows where the edit was made and keeps the
  draft.
- **Creating** (slice 3). tickets' "New ticket" stays local and unchanged.
  The Linear mark's "New issue in Linear…" opens linear's own small dialog
  (title, description), which calls `tickets.create` with `in: "linear"`. A
  command in the palette does the same. tickets' dialog needs to know
  nothing about sources.
- Live data per `live-data-ui`: one store of connection items keyed by
  project and one of workspaces, each fed by its event; ticket data stays in
  tickets' stores.

## 12. Testing

### 12.1 A fake Linear

`features/linear/fake-linear.ts`: an in-memory Linear behind the `fetch`
signature the client takes, so tests and the demo run with no network. It is
not a GraphQL engine: it answers the fixed set of operations linear sends,
by operation name and variables, over teams, states, issues and comments it
holds, with its own clock. It models what the design depends on:

- the bare `Authorization` header (a `Bearer` key is refused);
- `updatedAt` moving on every change, paging by `first` and `after`, and
  `includeArchived`;
- archive, trash, restore and a move to another team;
- the rate-limit headers, a 429 with `Retry-After`, network failure, a 5xx,
  a refused key, a read-only key, and `errors` in a 200 answer.

Tests drive the feature at the verb seam with the fake, the injected clock
and the real `tickets` feature (as `app/tickets.test.ts` does with
sessions). `pnpm demo` composes linear with the fake and seeds one connected
project with synced, local and detached tickets, so `pnpm shots` and design
reviews cover them.

The fake holds this document's reading of Linear. Where the documentation is
silent it encodes a guess, and section 12.3 is how each guess is checked.

### 12.2 A read-only check script

`node features/linear/check.ts` (slice 1), run by the owner with their key
in an environment variable: it sends only the queries linear sends (never a
mutation), prints the shapes that came back against the ones expected, each
query's `X-Complexity`, and the state types the workspace uses.

### 12.3 The owner's checklist, on a real workspace

Reading (the script covers 1 to 5):

1. The key is accepted as `Authorization: <key>`; `viewer`, `organization`
   and `teams` answer.
2. The team's states and their `type` values, `triage` and `duplicate`
   among them if the team has them.
3. `issues` filtered by team and `updatedAt`, with `includeArchived`,
   returns what changed; note the order it comes in.
4. Each query's complexity is far below 10,000, and the rate-limit headers
   are present.
5. A restricted key: which teams it lists, and what a refused read looks
   like.

By hand, on a scratch team (these write):

6. Comment on an issue in Linear: does the issue's `updatedAt` change? (The
   design asks for comments apart either way.)
7. Delete an issue: does it come back from the changed-since query with
   `trashed: true`? Restore it: does it sync again?
8. Move an issue to another team: it leaves the team's query, and reading it
   by id shows the new team and identifier.
9. Edit a description in dev-hub that has a checklist, a mention, an image
   and a collapsed section: what does Linear keep?
10. Post a comment from dev-hub: it appears once, under your name, and not
    again at the next poll.
11. Write with a read-only key and with a revoked key: the status and error
    code Linear answers with.
12. Move a ticket in dev-hub right after a teammate moved it in Linear: the
    refusal, and the card landing where Linear has it.

## 13. Linear's API: the facts this rests on

Pages: [GraphQL](https://linear.app/developers/graphql),
[rate limiting](https://linear.app/developers/rate-limiting),
[pagination](https://linear.app/developers/pagination),
[filtering](https://linear.app/developers/filtering),
[webhooks](https://linear.app/developers/webhooks),
[OAuth actor authorization](https://linear.app/developers/oauth-actor-authorization),
[file storage authentication](https://linear.app/developers/file-storage-authentication),
[API and webhooks](https://linear.app/docs/api-and-webhooks),
[delete and archive issues](https://linear.app/docs/delete-archive-issues),
and the public schema,
[schema.graphql](https://github.com/linear/linear/blob/master/packages/sdk/src/schema.graphql).
"Schema" below means stated only there, not on a documentation page.

| Fact | Source |
| ---- | ------ |
| Endpoint `https://api.linear.app/graphql`. | GraphQL |
| A personal key is sent as `Authorization: <API_KEY>`; OAuth uses `Bearer`. | GraphQL |
| Keys are made under Settings, Account, Security & Access; admins may disallow members; a key may be limited to Read, Write, Admin, Create issues, Create comments, and to chosen teams. | API and webhooks |
| With a personal key, actions "appear to come from that user". | OAuth actor authorization |
| 2,500 requests an hour and 3,000,000 complexity points an hour per API key; one query at most 10,000 points. (A real check found a higher request limit than this; see `connectors.md` 18.) | Rate limiting |
| Complexity: 0.1 a property, 1 an object, a connection multiplies its children by the page size asked for (50 by default). | Rate limiting |
| Headers `X-RateLimit-Requests-Limit`, `-Remaining`, `-Reset`, `X-Complexity`, `X-RateLimit-Complexity-*`; a limited request answers 429 with code `RATELIMITED`. | Rate limiting |
| "One thing that we especially discourage is polling the API to fetch updates"; webhooks are the advised way. | Rate limiting |
| Relay cursors (`first`, `after`, `pageInfo.hasNextPage`, `endCursor`); 50 by default; `orderBy: updatedAt` exists. | Pagination |
| A page holds at most 250. | Schema |
| Archived resources are left out of lists unless `includeArchived: true`. | GraphQL |
| Filters: `eq`, `neq`, `in`, `nin`, `lt`, `lte`, `gt`, `gte`, string comparators, `or`; `state: { type: { eq: "started" } }`; labels by name. | Filtering |
| `IssueFilter` has `team` (by `id` or `key`), `updatedAt` (timestamps to the millisecond) and `assignee: { isMe }`; `comments` takes a filter with `updatedAt` and `issue`. | Schema |
| A workflow state has `id`, `name`, `type` (a plain string), `position`, `color`, and belongs to one team. | Schema |
| An issue has `identifier`, `title`, `description` (markdown), `url`, `priority` (0 none, 1 urgent, 2 high, 3 medium, 4 low), `priorityLabel`, `estimate`, `assignee`, `labels`, `state`, `team`, `updatedAt`, `archivedAt`, `trashed` (true or null), `previousIdentifiers`. | Schema |
| `issue(id:)` and `issueUpdate(id:)` take the UUID or the identifier (`BLA-123`). | GraphQL |
| `issueCreate`, `issueUpdate` answer `{ success, issue }`. | GraphQL |
| `commentCreate(input: { issueId, body, id? })`, `commentUpdate`, `commentDelete`; a comment has `body`, `user`, `externalUser`, `botActor`, `parent`, `createdAt`, `updatedAt`. | Schema |
| Issues are archived automatically some months after closing, never by hand; a deleted issue is kept 30 days, then removed for good. | Delete and archive issues |
| Webhooks need "a publicly accessible HTTPS, non-localhost URL", an answer within 5 seconds, and an admin to create them. | Webhooks |
| Uploaded files are private at `uploads.linear.app` and need the key. | File storage authentication |
| Errors come in a standard `errors` array, possibly with HTTP 200. | GraphQL |

**Not stated anywhere found** (each is on the checklist, and the design
doesn't depend on a particular answer):

- the list of state `type` values (the workflow page wouldn't load; `started`
  is confirmed by a filter example; `triage`, `backlog`, `unstarted`,
  `completed`, `canceled`, `duplicate` are from memory and guild's code);
- whether a new comment changes its issue's `updatedAt`;
- whether deleting an issue changes its `updatedAt`, and whether issues in
  the trash come back under `includeArchived`;
- the sort direction of `orderBy: updatedAt`, and how paging behaves while
  items change;
- what a team move does to `issue(id: "<old identifier>")`;
- the status and code for a refused key (others report 401 or 400 with
  `AUTHENTICATION_ERROR`), and for a write with a read-only key;
- what a repeated `commentCreate` with the same `id` answers;
- how much of a description's formatting survives a markdown round trip.

## 14. Slices

Sizes are code and tests, and already include what D18 taught: its pieces
came to two to three times their happy-path estimates, with tests at 50 to
200% of code. They are ranges, not promises.

| Slice | What | Code | Tests |
| ----- | ---- | ---- | ----- |
| 0 | Core's secret store (LOCAL-56; not this plan). | | |
| **1a** | **Read-only sync, server.** tickets: source, `tickets.adopt`, lookup by source key, the external author, the block's sentence, writes to a synced ticket refused ("change it in Linear" until slice 2). linear: the client (injected `fetch`), workspaces and the key, connect, configure, disconnect, connections, sync, the poller with cursors and backoff, states, the daily check, detaching. The fake Linear, the check script. Usable from the CLI and by the lead. | 1,700–2,400 | 1,300–1,900 |
| **1b** | **Read-only sync, UI.** The Settings page, the project badge outlet and Linear's mark, the synced and detached look on card and page, the demo seed, shots. | 800–1,200 | 350–600 |
| **2** | **Write-back.** `linear.push` for title, state and description with the changed-since check; comments in and out; the agents switch and the block's wording; busy and refused states in the views. | 900–1,300 | 700–1,100 |
| **3** | **Create and tidy.** `tickets.create` with `in`, "New issue in Linear…", bringing one issue in by its key whatever the rule, "Remove the ones without sessions or rooms". | 400–700 | 300–500 |
| | **Together** | **3,800–5,600** | **2,650–4,100** |

Slice 1 is useful alone: the team's tickets are on the board and sessions
start on them with the issue's text in their first message. Each slice is
used for some days before the next starts (P2, P6).

For scale: guild's Linear adapter was 518 lines, and the generic sync,
mapping and settings around it about 8,000.

## 15. Not planned

- **Later, once missed (P6):** sending a local ticket to Linear; assigning
  an issue to yourself and changing priority from dev-hub; a display label
  on states; details as card parts or condition subjects; showing Linear's
  images; each agent write waiting for your OK; sub-issues, relations,
  cycles and projects; more than one team per project.
- **Not planned:** linking an existing local ticket to an existing issue;
  editing or
  deleting comments; deleting or archiving issues in Linear from dev-hub;
  offline edits with a queue; webhooks (through a tunnel or a relay); OAuth
  and acting as an app; other trackers and a shared tracker layer; history
  of who changed what; syncing custom fields to Linear.
- **Reversed (2026-12-01, LOCAL-70, the owner's ask):** "other trackers and
  a shared tracker layer" is planned as connectors (D24,
  `docs/specs/connectors.md`): one engine, Linear and Custom as kinds, one
  source per project; GitHub issues and Jira on paper only.
- **Reversed (2026-11-30, LOCAL-61, the owner's ask):** "a mapping of fields
  or states written as configuration" was here. It is built as the
  customisation `linear.mapping`, with a live test and an undo
  (`docs/specs/ticket-integrations.md`).

## 16. What guild did, and what it cost

From reading guild's code and its one real project's store (read-only):

- **Size.** One generic sync engine with a Linear adapter: about 8,000 to
  9,000 lines for tracker sync with its settings UI, tests and documents, of
  which Linear's own part was a tenth. Four other tracker kinds rode the
  same layer.
- **Used.** Mostly state moves went out, with a few creates, comments and
  other edits. No conflict ever occurred, no send stayed failed, the field
  mapping and its editor were never used.
- **What broke** (12 fix commits): rekeying a ticket when the tracker handed
  back a key (4 fixes); records reaching tickets through eight hand-copied
  paths that had drifted; a readback undoing the next queued edit; a state
  sent as a category that Linear resolved to the wrong state; comments shown
  twice.
- **What churned.** Many links were "missing" while Linear still had the
  issue: the scope was "assigned to me" and a ticket left when it stopped
  matching. A full re-pull ran every 60 seconds, with no rate-limit
  handling; many pulls failed on the network.

What this design takes from it: one way in (adopt) and one way out (push);
ids never change; states go by exact name; comments match by id; an issue
stays once in; no mapping language; no outbox; changed-since polling with
backoff.

## 17. Risks

- **Polling is discouraged by Linear.** Two small requests a minute per
  connection is 5% of a key's hourly allowance, with backoff on every limit.
  If Linear objects or tightens limits, the interval is one constant; the
  design still works at five minutes.
- **The fake is this document's reading.** Eight facts are not documented
  (section 13). Each has a checklist item, and the design avoids depending
  on any single answer; the first real connection may still show a surprise.
- **Markdown round trips.** Saving a description from dev-hub replaces
  Linear's rich text with dev-hub's markdown. Mentions, images and collapsed
  sections may change. Until checklist item 9 is run, the page could warn
  before the first save of a description that holds any of them.
- **Writes wait on the network.** Each takes two requests. If that feels
  slow on the board, the views need a clear busy state before anyone wants
  an outbox.
- **State names without labels** read worse with Linear's multi-word states.
- **The seam is a contract.** `tickets.adopt` and `<feature>.push` are now
  things tickets promises. They are sized for Linear only; a second tracker
  will test them.
- **A key is the person's whole Linear access** unless they restrict it.
  dev-hub's guarantee is the secret store's, and D17's limit stands: a
  session that runs commands unasked has the user's own power.
- **Size.** About 6,500 to 9,700 lines with tests, more than half of what
  tickets itself took.

## 18. For the lead to decide

Each has a recommendation; these are the ones that are not clear-cut.

1. **Confirm first, or optimistic with an outbox** (section 6). Recommended:
   confirm first. The cost is no edits to synced tickets while offline and a
   short wait on each write.
2. **Agents and Linear** (section 7). Recommended: a switch per connection,
   off by default. This is the owner's call more than a technical one: with
   it off, a session's handoff on a synced ticket goes to a dev-hub-only
   field, not the description.
3. **One key per workspace, or per connection** (section 9). Recommended:
   per workspace; the brief said per connection.
4. **Numbers for synced tickets** (section 4). Recommended: they take the
   project's counter, leaving gaps in local keys. The alternative keeps
   local keys dense with a second counter and numbers that never show, at
   the cost of a special case in tickets.
5. **Once in, an issue stays** (section 2). Recommended. The alternative
   removes a ticket that stops matching when it has no sessions or rooms,
   which keeps "assigned to me" boards short and brings back guild's churn.
6. **Never deleting detached tickets automatically** (section 8).
   Recommended: the person tidies with one button. The alternative removes a
   detached ticket with no sessions, rooms or dev-hub-only values at once.
7. **States by name, with "Use the team's states"** (section 3.1).
   Recommended. It changes the project's state list on the person's click;
   the alternative is a state-to-state table per connection, which is the
   start of a mapping language.
8. **Creating in Linear from linear's own dialog** (section 11), leaving
   tickets' "New ticket" local. The alternative puts a "Create in" choice in
   tickets' dialog and needs tickets to know which sources a project has.
9. **Comments in slice 2, not slice 1.** Slice 1 is smaller without them;
   the ticket block then lacks the issue's discussion until slice 2.

**Only the owner can answer:**

- Whether Linear moves from Parked to planned now (P6), and after what use
  of slice 1 the next slice starts.
- Whether agents may write to the team's tracker under their name, and
  whether off is the right default (2 above).
- Whether their workspace lets members create personal keys, and whether
  they would use a restricted (read-only or per-team) key.
- Which team and entry rule their first connection would use, and whether
  that team's states can become the project's states.
- The checklist in section 12.3, on a scratch team.

**The owner's answers (2026-11-30):**

- Members of the workspace can create personal API keys (the owner's
  workspace allows it; others may not); no admin step is needed.
- The first connection is one team (here **ENG**), entry rule "Assigned to
  me", issues in any state. As built, an issue enters
  only while open (not `completed`, `canceled` or `duplicate`) and then
  stays whatever its state. **Closed 2026-11-30 (the owner): only open
  issues enter**; "any state" stays as built.
- Still open: whether a restricted key is used, whether ENG's states become
  the project's, agents writing (slice 2), and the checklist in section 12.3.

## Decided by the lead (2026-11-30)

The owner was away; all eight points under "For the lead to decide" follow
the spec's recommendation and are the owner's to overturn: confirm-first
writes; one key per Linear workspace; synced tickets share the project's
counter; an issue stays once in; detached tickets are never deleted by
dev-hub; states by name with "Use the team's states"; creating in Linear
from Linear's own dialog; comments in slice 2. Slices 1a and 1b (read-only
sync) are built first, on core's secret store (ADR 0001).

## Decided by the lead (2026-12-01, LOCAL-62)

For the owner to review; each is the owner's to overturn. Details in
"Slice 2: write-back" below.

1. **An outbox after all.** The brief asks that failed and offline writes
   stay queued and visible. Edits still go to Linear at once and show only
   once Linear took them; one that didn't go out is kept as an **unsent
   edit** (never applied locally) until a sync sends it or the person
   sends or drops it. This amends 6.1 and point 1 of 18.
2. **The conflict rule stays 6.2's**: Linear's last write stands; the
   conflicting edit is kept for the person to send anyway or drop.
3. **What goes back:** title, state and description always (when their
   link reads Linear's own title, state name, description), whatever the
   link's direction; any other link only when set to `both`, and only for
   a priority, an estimate or a due date. Assignee and labels stay
   read-only.
4. **Agents:** the per-connection switch (option B of section 7), off by
   default. An agent's write while it is off is refused and not kept.
5. **Re-attach:** local edits made while detached become unsent edits
   (`detached`) instead of being overwritten, on a reconnect and on a
   restore from the trash alike (the owner had accepted a silent restore;
   this is safer at no extra cost).
6. **Send anyway and Drop are the person's alone** (`agents: false`), each
   with a confirm.

## As built: slices 1a and 1b (2026-11-30)

Read-only: issues come in and stay in step; nothing is written to Linear.

- **tickets** (`9781781`, plus the UI): `source` on a ticket, `tickets.adopt`
  (write, `agents: false`), lookup by source key in every `ticketId`, the
  block's sentence for a live source, `tickets.update` and `tickets.setFields`
  refusing a live source's parts. UI: the source line on the ticket page
  ("Open in Linear", details, which parts are Linear's), the state select,
  Rename and Move to left out for a synced ticket, its card not draggable, a
  detached ticket's key in italics, and the `tickets.project` badge outlet on
  the board header and the sidebar's project header.
- **linear**: `linear.workspaces` (read, agents), `linear.setKey` (write,
  `secret: ["key"]` and `agents: false`), `linear.forgetKey`, `linear.teams`,
  `linear.connect`, `linear.configure`, `linear.disconnect` (each
  `agents: false`), `linear.connections` (read, agents) and `linear.sync`
  (write, agents). The poller (`sync.ts`), the client (`client.ts`), the
  fixed mapping (`mapping.ts`), the fake Linear (`fake-linear.ts`), the
  check script (`check.ts`). UI: Settings, Linear (connections, workspaces,
  the stepped connect form, one connection's page with its rule, missing
  states and Disconnect), the project's Linear mark, a palette command.
  `pnpm demo` seeds two fake workspaces (one connected project with synced
  and detached tickets, one whose key Linear refuses);
  `DEV_HUB_DEMO_LINEAR=live` makes a fake teammate edit WEB-2 every 90 s.
- **Tests**: `app/linear.test.ts` (36, end to end with real projects,
  sessions and tickets on the fake Linear and a hand-moved clock),
  `features/linear/linear.test.ts` (11), `features/linear/ui` (12),
  `features/tickets/ui/views.test.tsx` (2 more).

**Where it differs from the plan, and why:**

- The first sync starts the changed-since cursor no earlier than an hour
  before the machine's clock (otherwise old matching issues made the first
  poll read the team's whole history). Linear's time is the cursor after.
- Nothing detaches while the key no longer lists the team, however few
  issues are followed (a review found three followed issues all detached).
  In the mass case nothing detaches and none is confirmed one by one.
- Disconnecting keeps linear's list of the project's issues (detached, and
  removed by the person), so connecting again re-attaches every ticket,
  done ones too, and keeps removed ones away; the daily check also asks
  for detached issues, and runs at once after a connect.
- A rate limit holds every connection of the key, not only the one that met it.
- `linear.connect` refuses a second connection for a project (change the
  rule with `linear.configure`). `linear.connections` is scoped by
  `projectId` alone (its items carry no `id` for `lists`).
- Not built in slice 1, as not needed yet: the `external` comment author,
  the `can_write`, `agents_write`, `comments_cursor` and `seen` columns
  (slice 2 adds them by migration), the list of detached tickets with
  "Remove the ones without sessions or rooms" (slice 3), and the board
  mark's "New issue in Linear…" (slice 3).
- The sidebar's mark is an icon (a sync icon, or a warning triangle), with
  its state in its label and tooltip; text there crowded the project name.

**For the owner to check, on a real workspace (read-only first):**

1. Make a personal API key in Linear (Settings, Account, Security & Access;
   a read-only key is enough for slice 1). A workspace may disallow keys for
   members; the owner's did not (the owner's answer, 2026-11-30).
2. Run the check script, which sends only queries:
   `LINEAR_CHECK_KEY=<key> node features/linear/check.ts <TEAM_KEY>`. Every
   line should say "shape as expected"; note the state types, the order
   `updatedAt` came back in, and the complexity numbers (far below 10,000).
3. In a scratch dev-hub (`DEV_HUB_HOME=/tmp/dh-linear DEV_HUB_PORT=5480 pnpm
   start`, linear switched on in Settings, Features), connect one project to
   team ENG with "Assigned to me" (open issues only, the owner's answer,
   2026-11-30), and decide whether that team's states
   can become the project's ("Use the team's states").
4. In Linear, edit an issue's title and move it; within a minute the ticket
   follows. Delete an issue: does it detach as "Deleted in Linear" (spec 13's
   guess that the trash shows under `includeArchived`)? Restore it.
5. Revoke the key in Linear: the connection says "Linear refused the key"
   and stops; Replace the key resumes it.
6. Items 6 to 12 of section 12.3 belong to slice 2.


## Slice 2: write-back (LOCAL-62, 2026-12-01)

Edits made in dev-hub to a synced ticket go to Linear: title, state,
description, comments, and the fields the mapping marks for writing. The
brief (LOCAL-62) asks for one thing this plan had ruled out: **a write that
fails, or is made while Linear can't be reached, stays queued and visible
until it goes out or the person drops it.** Section 6's "confirm first, no
outbox" is therefore amended below; the rest of section 6 stands.

### What goes back

- **Title** when the mapping's title link reads Linear's `title`; **state**
  when the state link reads `state.name` (the project state is turned back
  into the team's state through the state map, then by name, 3.1; a state
  the team lacks is refused naming the ones it takes); **description** when
  a field's link reads `description`. These three go back whatever the
  link's direction says: the ticket names them.
- **Any other field** whose link has `direction: "both"`, the value the
  mapping's `direction` enum gains (ticket-integrations.md 3.1). Only values
  dev-hub can write take it: `priorityLabel` and `priority`, `estimate`,
  `dueDate`. A choice field's value map is applied backwards. A link set to
  `both` on a value dev-hub can't write (assignee, labels, cycle, …) stays
  read-only and `linear.test` names it as a problem.
- **Comments**, when the project has a comment thread: in (each Linear
  comment becomes a comment with author `{ kind: "external", name }`, its
  text replaced when edited in Linear, cut at 4,000 characters) and out
  (`commentCreate` with an id dev-hub chose, stored as the comment's
  external id, so the next poll doesn't add it twice and a retry can't post
  it twice). An issue that enters, or every followed issue when a thread is
  first added, brings its latest 20 comments.
- A description shown cut (over dev-hub's limit) is refused, not written:
  saving it would cut Linear's.
- Writable parts are named on the ticket's source (`source.writes`), so the
  views know what to offer: the state select, Rename, the board drag, a
  field's Edit and the thread's box.

### The way out: `linear.push`

`tickets.update`, `tickets.setFields` and `tickets.comment` call
`<source.feature>.push` as the user, passing who is writing, for the parts a
live source owns. `refuseSourceParts` becomes this call. The feature switched
off still refuses ("switch the linear feature on to change it"). In the
connection's queue (5.3), push:

1. refuses what can never go out, with nothing kept: an agent's write while
   the connection's agents switch is off, a part dev-hub can't write, a
   value Linear can't take, a cut description;
2. reads the issue, works out its values under the mapping in force, and
   compares the parts being changed with what the ticket showed when the
   edit was made (tickets passes them: a synced ticket's values are the ones
   last received from Linear);
3. writes only the changed parts (`issueUpdate`, `commentCreate`), retrying
   a network error once;
4. adopts the issue as Linear answers (`tickets.adopt`), so the ticket shows
   Linear's own values; a comment returns its external id and tickets stores
   it with that id under the person's (or agent's) own author.

### Unsent edits (the outbox)

**Decided by the lead (amends section 6.1 and decision 18.1, the brief's
ask):** an edit that didn't go out is kept, not refused and forgotten. It is
an **unsent edit**: one row of `linear_outbox` holding the ticket, the
parts and values, what the ticket showed then, who made it, when, and why it
didn't go out. Nothing of it is applied to the ticket: the ticket keeps
showing Linear's values, so there is still no second copy that can drift.

| Why it didn't go out | Status | What happens |
| -------------------- | ------ | ------------ |
| Linear can't be reached, a 5xx, its rate limit, the key can't be read | `waiting` | Sent again at the start of each sync of the connection, oldest first, before the changed-since read. |
| Linear refused it (the key, a read-only key, Linear's own error) | `refused` | Waits for the person: Send again, or Drop. |
| Changed in Linear since it was read (the conflict) | `conflict` | Waits for the person: Send anyway (no compare), or Drop. |
| Edited here while the ticket was detached (re-attach, below) | `detached` | As a conflict: Send anyway, or Drop. |

- **The conflict rule stays section 6.2's:** Linear's last write stands. The
  edit is never applied over a change the writer hadn't seen; the person
  sees both values and chooses. Different parts never conflict.
- **Who sees it.** The ticket page lists its unsent edits under the source
  line (what, the value, who, why, and Send / Drop); the project's Linear
  mark counts them ("2 unsent"); `linear.unsent` lists them for the lead and
  the CLI. The call that made the edit fails with a message that says it was
  kept, so an agent doesn't repeat it.
- **A newer edit of the same part** replaces an unsent one of that part (it
  holds the latest value). Comments never replace each other.
- **Send and Drop are the user's alone** (`linear.send`, `linear.drop`,
  `agents: false`): sending anyway overwrites a teammate's change, and
  dropping discards an edit.
- **Disconnecting** keeps a project's unsent edits; they can only be dropped
  while it is disconnected, and go out again once it reconnects. Removing
  the ticket or the project drops its unsent edits.
- **Events (D13).** `linear.unsent { projectId, ticketId, unsent }`: one
  ticket's unsent edits as they are now, after every change; the browser
  keeps them per ticket.

### What a ticket's own session may write (section 7)

**As decided (option B):** one switch per connection, "Agents may write to
Linear", off by default, the user's alone (`linear.connect` and
`linear.configure` take `agentsWrite`). Off: push refuses an agent's write
to a Linear part (the lead, a ticket's session, any MCP client), saying the
project's other fields are open to it; nothing is kept, since it was never
the person's edit. On: agents write like the person, and a comment an agent
posts starts with "Posted by a Claude session in dev-hub" (the lead: "by
dev-hub's lead"). The ticket block's sentence says which parts are Linear's
and whether this session may change them (`source.agents`).

### Re-attached tickets (the open issue, ticket-integrations.md 9.3)

**Fixed:** linear now keeps, per issue, the values it last adopted (`seen`).
When a detached ticket re-attaches (a reconnect, or an issue restored from
the trash), each part edited in dev-hub while it was detached (the ticket's
value differs from `seen`) and that Linear's value would replace becomes an
unsent edit with status `detached` ("Edited while detached"), before the
ticket takes Linear's values. Nothing is overwritten
without a way back, and the person sees each one on the ticket page. The
reconnect warning (9.3) now says that edits are kept to send or drop.

### Import

Only open issues enter (the owner, 2026-11-30); "any state" is gone from
this spec. An issue that entered stays, whatever its state later.

### Storage

`003-write-back` (linear): `linear_connections` gains `agents_write`
(0 by default) and `comments_cursor`; `linear_issues` gains `seen` (JSON:
title, state and the owned fields as last adopted); `linear_outbox` is new
(`id`, `project_id`, `ticket_id`, `issue_id`, `key`, `change`, `before`,
`by`, `status`, `reason`, `at`, `tried_at`). tickets: `006-external`,
`tickets_comments` gains `external_id`, unique per ticket where set.

### Verbs

| Verb | Risk | Agents | Does |
| ---- | ---- | ------ | ---- |
| `linear.push` | write | no | The seam (above); tickets' call, as the user, with who writes. |
| `linear.unsent` | read | yes | A project's (or one ticket's) unsent edits. |
| `linear.send` | write | no | Sends one unsent edit now; a conflict is sent without the compare. |
| `linear.drop` | write | no | Drops one unsent edit. |
| `linear.connect`, `linear.configure` | | | Take `agentsWrite`. |
| `tickets.adopt` | | | Items take `comments` (external id, author name, time, text), `writes` and `agents`; the source carries them. |

### Estimate

Lines of code and of tests, with the D18 rule (two to three times a happy
path) already in. Section 14 gave slice 2 900–1,300 and 700–1,100; the
outbox, the re-attach fix and the write-back of mapped fields add to it.

| Part | Code | Tests |
| ---- | ---- | ----- |
| tickets: push in the three verbs, `source.writes` and `agents`, external comments in adopt, the block's sentence | 250–350 | 200–300 |
| linear: push, the mapping run backwards, comments in and out, the outbox and its verbs, `seen` and re-attach, agents switch, fake Linear's mutations and comments | 900–1,250 | 700–1,000 |
| UI: editing a synced ticket (state, Rename, drag, fields, thread), unsent edits on the page and the mark, the agents switch, the reconnect wording | 350–500 | 150–250 |
| **Together** | **1,500–2,100** | **1,050–1,550** |

### Not in this slice

Creating issues in Linear (slice 3), other trackers, OAuth, webhooks,
editing or deleting comments, assignee and labels written back.

### As built (2026-12-01, branch `local-62`)

Built as above. Where it differs, or what it leaves:

- **Statuses.** Four: `waiting`, `refused`, `conflict`, and `detached` for
  an edit kept on re-attach (its own label, "Edited while detached", so the
  page doesn't say Linear changed something it didn't).
- **Disconnected.** A disconnected project's unsent edits stay as they
  were and show on their tickets: Drop works; Send is refused without
  changing the edit, and a waiting edit goes out with the first sync after a
  reconnect. Removing the ticket or the project (also while linear was off)
  drops them.
- **Self-conflict.** A part Linear already holds as the edit wants (an
  earlier answer was lost) is not a conflict: the edit is sent as is.
- **Comments.** A Linear comment loses control characters on the way in
  (tickets refuses them), and an issue that comes back brings the comments
  made while it was away.
- **Seam additions in tickets:** `source.writes` and `source.agents`; items
  of `tickets.adopt` take `writes`, `agents`, `ownsComments`, and the call
  takes `comments`; outlets `tickets.ticket` (the page, under the source
  line) and `tickets.card` (a line under a synced ticket's card).
- **Size:** about 2,130 lines of code, 200 more of fake Linear, and 930 of
  tests (estimate 1,500–2,100 and 1,050–1,550): code at the top of the
  range, mostly the review fixes in the outbox; tests inside it with the
  fake counted.

**Left for the owner (known limits, not built):**

1. **`before` is read when the verb runs**, not when an editor opened. A
   draft open for minutes while a poll adopts a teammate's change of the
   same field overwrites that change with no conflict. Fix when missed: the
   views pass what they showed as `before` (tickets' verbs take it).
2. **A comment sent from the outbox later** shows under the key user's
   Linear name (it arrives through the poll), not as "You" or the agent.
3. **A repeated `commentCreate` with the same id** is assumed to answer
   with the comment it made (section 13 lists it as unknown); the fake does
   so. Checklist item 10 checks it; if Linear refuses a duplicate id, a
   retried comment that did land becomes a refused unsent edit to drop.
4. **The unsent row** shows the field's name, not its label, and not
   Linear's current value beside the edit (the section below shows it).
5. Nothing here has run against a real Linear workspace: items 6 to 12 of
   section 12.3 are the owner's, with a scratch team.

# Ticket integrations: connections and field mapping in Settings (spec, LOCAL-61)

**Status:** built on `local-61` (2026-11-30), with the owner's answers of
2026-11-30 folded in (section 17). LOCAL-60 has landed, and section 10 says
how this fits its per-project settings. Where the answers changed this
spec, the text below says so ("**Owner, 2026-11-30**").

**Note (2026-12-01, LOCAL-70, D24):** connectors
(`docs/specs/connectors.md`; built 2026-12-03, LOCAL-71) moves this mapping
into one engine for every kind of source. As built: the customisation is
`connectors.mapping` ("Field mapping"), its `from` picks come from each
link's stored catalogue through core's new `offered` names, and the test verb
is `connectors.test` (with `refresh`, it writes the catalogue again). The document stays as section 3 gives it,
renamed `connectors.mapping`; section 1's option A ("in `linear`", "no shared
mapping layer") and section 14's "a shared mapping layer… before a second
tracker" are reversed, and section 3.2's fixed catalogue becomes one stored
per project link, refreshed only on Test, through one core change (a `pick`
whose names the feature offers per project; `connectors.md` 6).

**Builds on:** `docs/specs/linear.md` (D21, slices 1a and 1b built:
read-only sync with a fixed mapping), P8 Liquid UI (`core/customisation.ts`),
ADR 0001 (core's secret store).

**Marks.** "**Decided by the builder**" marks a choice this spec makes
where the ticket left it open, the owner's to overturn. The questions only
the owner can answer are at the end.

## In short

- **A project's Linear connection is set up, tested and removed in that
  project's settings**, next to how its incoming values are mapped. Settings,
  Linear keeps the keys (one per workspace) and a list of every project's
  connection.
- **The mapping is a customisation (P8)** that `linear` registers:
  `linear.mapping`, one document per project, kept by core and edited by
  core's one generic form. It says which Linear value feeds the title, the
  state and each of the project's fields, with an optional default and value
  map, and a direction on each link (read only, for now).
- **A project that sets nothing gets today's mapping**: title, state by
  name, description to the `description` field. Nothing changes for an
  existing connection until someone saves a mapping.
- **A live test** (`linear.test`, a read verb the lead can call) reads up to
  five real issues and returns every value dev-hub reads from them with
  examples, what each feeds now, the tickets the samples would become under
  a draft mapping, the problems, and a suggested first mapping. The generic
  form calls it while the person edits, so they pick a source from real
  values and see the result before saving.
- **Core gains one richer kind and one hook for this, both generic**: a
  `pick` value (a name from a list, which may come from another feature's
  customisation) and a registration's `try` verb, which the form calls with
  the draft to show samples, a preview, problems and a suggestion.
- **Saving a mapping re-reads every synced ticket at once.** Before saving,
  the form says what that does: how many tickets change and which dev-hub
  values Linear's will replace.
- **A save can be undone.** linear keeps the dev-hub values a save replaced,
  and `linear.undoMapping` puts the earlier mapping and those values back
  (section 9.2). Agents may save a mapping like any customisation.
- **No shared mapping layer.** The evaluator, the list of Linear's values
  and the test stay in `linear`; `tickets` doesn't change.

## What this changes in `linear.md`

LOCAL-61 asks for what `linear.md` section 15 put under "Not planned": "a
mapping of fields or states written as configuration". This spec replaces
that line. These parts of `linear.md` stand as written: the seam
(`tickets.adopt`, the source on a ticket), keys per workspace, polling,
leaving and detaching, and "states by name" as the rule when no value map
says otherwise. Two consequences that `linear.md` listed as later come for
free: details mapped into a project field become card parts and condition
subjects, like any field. When it is built, `linear.md`'s Not planned line
and the board's D21 entry get a note pointing here.

## 1. Where the mapping lives

| Option | For | Against |
| ------ | --- | ------- |
| **A. In `linear`** (recommended) | The mapping reads Linear's values, so it sits with the client that fetches them, the test that samples them and the poller that applies them. `tickets.adopt` stays what it is: named field values in, nothing about trackers. Deleting `features/linear` removes all of it (D8). | A second tracker writes its own evaluator, its own list of values and its own test verb. The generic parts (the form, the `pick` kind, `try`) are core's and are reused as they are. |
| B. A shared model in `tickets` | One evaluator for every tracker. | `tickets.adopt` would take raw tracker records plus a mapping instead of values. tickets would carry a path language and each tracker's list of values (registered with it somehow), and every tickets user carries mapping code whether or not they connect anything. The seam grows from "values for fields" to "records and how to read them", sized for one tracker. |
| C. In core | Any feature could map anything. | Core would grow a data-mapping engine for one feature. Generality before need, the board's lesson. |

**Decided by the builder: A.** It is the smaller choice and needs no change
to the seam.

**What B would cost, if a second integration comes:** about 300 to 500
lines moved and generalised in tickets (an evaluator over any JSON record,
a value catalogue each source registers, `tickets.adopt` taking records),
plus migrating `linear.mapping` documents to the new owner. Doing it then,
with two trackers to design against, costs about the same as doing it now
and gets the shape right. Until then a second tracker copies the about 150
lines of evaluator. That duplication is accepted, as `linear.md` section 1
accepts it for the client and the poller.

## 2. Connections

A **connection** stays what `linear.md` section 2 made it: one project, one
Linear team, the workspace whose key it uses, and the entry rule. A project
has at most one Linear connection. Its **kind** is the feature that owns it:
a connection is a row in that feature's own table, so there is no `kind`
column and no cross-feature list of integrations (core names no feature).
A second tracker would have its own table, its own part in a project's
settings and its own row in that project's list (section 11.1).

- **Credentials:** unchanged. One key per Linear workspace in core's secret
  store (ADR 0001), set with `linear.setKey` (the user's alone, `secret:
  ["key"]`), and never shown again.
- **The filter** is the entry rule: whose issues ("Assigned to me" or
  "Everyone's") and an optional label. **Decided by the builder:** no filter
  language. **Owner, 2026-11-30: only open issues enter.** The earlier "any
  state" is closed, and so is the optional slice that would have added it.
- **Table changes:** none for the connection. The mapping is a customisation
  stored by core (`hub_customisations`, feature `linear`, name `mapping`, the
  project), so it outlives a disconnect and is in force again on reconnect.

## 3. The mapping

### 3.1 The document

`linear.mapping`, registered in `linear`'s manifest. It has three lists of
flat records, so it fits core's `records` kind:

```json
{
  "links": [
    { "field": "title", "from": "title", "direction": "read", "default": "" },
    { "field": "state", "from": "state.name", "direction": "read", "default": "" },
    { "field": "field.description", "from": "description", "direction": "read", "default": "" },
    { "field": "field.priority", "from": "priorityLabel", "direction": "read", "default": "" }
  ],
  "states": [{ "from": "In Review", "to": "review" }],
  "values": [{ "field": "field.priority", "from": "Urgent", "to": "P1" }]
}
```

- **`links`**, keyed by `field`. Each is a **field link**:
  - `field` is a `pick` (section 4): `title`, `state`, or `field.<name>` for
    each of the project's structure fields of type markdown, text, link or
    choice. A comments field is not a target: comments are slice 2's,
    through the thread.
  - `from` is a `pick` from linear's fixed catalogue of values (3.2).
  - `direction` is an enum. Today it has one value, `read`. Write-back
    (`linear.md` slice 2) adds `both`, and the form shows the choice once
    it exists. A link made today keeps `read` and needs no migration.
  - `default` is a one-line text. Empty means none.
  - The list must have a `title` link and a `state` link (core's new
    `needs`, section 4).
- **`states`**, keyed by `from`: the **state map**. It holds a value the
  state link reads (a Linear state's name, or a state type when the state
  link reads `state.type`) and the project state it becomes. `to` is a
  `pick` from the project's states.
- **`values`**: **value maps** for choice fields. Each holds a field (a
  `pick` of the project's choice fields), a Linear value and the option it
  becomes. `to` is text that core can't check per field; the preview flags
  an option the field lacks (section 8).

**The default document** is today's fixed mapping: the three links above
without priority, and both maps empty. A project that sets nothing, or resets,
syncs exactly as slices 1a and 1b do.

**Decided by the builder:** three flat lists, not one nested link with its
map inside. Core's vocabulary has flat records only, and keeping it flat
lets core check a state map's `to` against the project's states, which a
map nested in a link would not.

### 3.2 What Linear sends: the catalogue

**Decided by the builder: a fixed catalogue, not free paths.** dev-hub reads
a fixed query (`client.ts`). A value outside the query can't be mapped
anyway, and with a closed list `from` is a name core can check, with no
path syntax. The catalogue is the query's leaves, each with a label for
people and the words the suggestion matches on:

| `from` | Label | Type | Note |
| ------ | ----- | ---- | ---- |
| `identifier` | Identifier | text | also always the ticket's key |
| `title` | Title | text | |
| `description` | Description | markdown | |
| `url` | Link | text | also always the source's URL |
| `state.name` | State | text | |
| `state.type` | State type | text | triage, backlog, unstarted, started, completed, canceled… |
| `assignee.name` | Assignee | text | |
| `creator.name` | Creator | text | new in the query |
| `priorityLabel` | Priority | text | "No priority" reads as empty |
| `priority` | Priority number | number | 0 reads as empty |
| `estimate` | Estimate | number | |
| `labels` | Labels | list | names joined with ", " |
| `project.name` | Project | text | new in the query |
| `cycle.name` | Cycle | text | new; falls back to "Cycle <number>" |
| `team.key` | Team key | text | |
| `team.name` | Team | text | new in the query |
| `parent.identifier` | Parent | text | new in the query |
| `dueDate` | Due date | date | new in the query |
| `branchName` | Branch | text | new in the query |
| `createdAt` | Created | date-time | |
| `updatedAt` | Updated | date-time | |

- The query gains the eight leaves marked new: about 1.5 complexity points
  an issue, under 100 a page of 50, against the 10,000 limit per query
  (`linear.md` section 13). `check.ts` prints their shapes for the owner's
  run. **To confirm on a real workspace:** these leaves are in Linear's
  public schema but not on a documentation page.
- No email or other personal detail beyond the names already shown.
- Adding a value later is a line in the catalogue and in the query.

### 3.3 How a value is worked out

For each link and each issue, a fixed rule with no expressions (P8):

1. Read the catalogue value. Numbers and dates become text, and a list is
   joined with ", ". Empty, null, "No priority" and priority 0 read as
   empty.
2. When it is empty, the `default` stands in (empty if none).
3. **The state link:** the state map's `to` when the map lists the value,
   else the value written as a dev-hub state name (`linear.md` 3.1's rule:
   "In Review" is `in_review`). **A choice field:** the value map's `to`
   when it lists the value for that field, else the value as it is.
4. Fit it to the target. Title: one line, at most 180 characters, and the
   identifier when empty (as today). A text, link or choice field: one
   line, at most 200 characters (tickets hides a multi-line value in these
   types). Markdown: as today, cut with the note past 30,000.
5. The values go to `tickets.adopt` as `fields`. Every field named there is
   the source's (`owns.fields`), so **a field a link fills is read-only in
   dev-hub** on a live synced ticket, as the description is today. An empty
   value goes as null, which clears it.

A link whose `field` names a field the project no longer has is **stale**
(core marks it): it feeds nothing, and the field's stored values stay, as
tickets keeps a removed field's values.

`details` (assignee, priority, labels, estimate on the page's source line)
stay fixed and display-only. A link may also put the same value into a
field.

## 4. Core: the richer kind (P8)

The ticket asks for the mapping to be edited by core's generic form with "a
richer field kind if needed". It is needed, and every piece below is
generic: core names no feature, and nothing here knows about trackers.
`customisation.ts` says widening the vocabulary is a board decision, so
these additions go on the board with the build.

1. **`pick`, a flat kind:** a name from a list, `{ kind: "pick", values:
   Names }`. On write an unknown name is refused, naming the choices. On
   read it is kept and marked stale, as a part's name is today. The form
   draws it as a shadcn Combobox (Popover + Command). `Names` may now hold
   fixed names **and** names read from records (today it is one or the
   other), so `field` can offer `title`, `state` and the fields:
   `{ fixed?, labels?, fromRecords? }`, where `labels` names fixed values
   for people ("state.name" → "State"). The item serves each pick's names
   in `picks`, keyed by where it sits (`links.field`).
2. **Names from another feature's customisation:** `FromRecords` gains an
   optional `feature`, allowed only for a feature the registering feature
   `requires` (checked when the feature joins). `linear` requires `tickets`,
   so its picks read `tickets.structure`'s `fields` and `states`. The one-step
   rule stays: the source must read nothing from records itself. When the
   source document changes, `hub.customise` now emits `hub.customised` again
   for the customisations in **any** running feature that read from it,
   not only in the same feature.
3. **`needs` on a records kind:** `{ key, values }`, every value of which
   must appear at least once under that key (the `title` and `state` links).
   It is `covers` for a key whose values aren't a fixed enum.
4. **A registration's `try`:** `{ verb }`, a read verb of the same feature.
   - **The form calls the verb.** It sends `{ project, document, refresh? }`:
     with the document in force when it opens, then with the draft after
     each edit (debounced, 400 ms), and with `refresh: true` from the form's
     "Read again" button.
   - **The verb answers with core's type `TryResult`** (and its zod schema
     `TryResultSchema`, so the verb's output is described for the lead):
     `{ error?, summary?, readAt?, hints?, suggestions?, proposed?,
     previewTitle?, preview?, problems?, confirm? }` (section 5.2). The form
     shows each part in a fixed place: the summary and error as the top
     line with "Read again", the hints beside each `pick` option, the
     suggestions under a text input, the preview beside the form, problems
     above Save, a proposal as a banner whose "Review" loads it into the
     draft, and `confirm` as an AlertDialog on Save.
   - **`try` never saves.** Saving is always `hub.customise`.

5. **Where a customisation sits in a project's settings:** a registration's
   optional `group` and `order`, served on the item. LOCAL-60 groups a
   customisation under its feature's name; `linear.mapping` sets `group:
   "Tickets"` so it sits beside the connection (section 10).

   **Owner, 2026-11-30: agents may save a mapping.** The `agents: false`
   flag this spec proposed is dropped. Saving is `hub.customise`, an
   ordinary write verb under the lead's tool switches, and every save can
   be undone (section 9.2).

The vocabulary note in `hub.customisations` and `hub.customise` gains one
sentence each for `pick` and `needs`, so the lead can write a document.

**What stays out:** paths, templates, expressions, computed values,
conditions over samples, per-feature editors, or a feature's own component
inside the form. The preview is drawn by core from plain label and value
rows, so the form stays generic.

## 5. The live test: `linear.test`

### 5.1 The verb

| | |
| --- | --- |
| Risk | read |
| Scope | `{ project: "project" }`: kept to the caller's projects |
| Agents | yes |
| Input | `project`; `document` (a mapping draft, else the one in force); `refresh` (read Linear again, else the cached samples) |
| Asks Linear | one `Issues` query of 5, only when there are no samples from the last 10 minutes or `refresh` is set |
| Writes | nothing: no table, no ticket, no customisation |
| Emits | nothing |

**Which issues it samples (decided by the builder):** the 5 most recently
updated issues the entry rule takes (open, in the team, whose and label).
When none match, it takes the team's 5 latest open issues and says so ("No
issue matches the entry rule now; these are ENG's latest open issues").
Picking a sample by its identifier is left for later (section 14).

**Decided by the builder: a connected project only.** The test needs the
connection (its team and key). Testing a team before connecting it is
dropped: connecting changes nothing in Linear, the first sync uses today's
mapping, and a mapping saved afterwards re-reads the tickets and can be
undone. A project that isn't connected gets the error "This project isn't
connected to Linear", and the form edits and saves as usual.

**Samples live in memory only**, per project, for 10 minutes, and are
dropped on `stop`, on disconnect and when the project is removed. They are
teammates' issue text, so they are never written to disk. guild kept them as
files.

### 5.2 What it returns

`TryResult`, core's type, filled as follows:

- **`error`:** `{ kind, message, action? }` when the test can't read,
  returned instead of thrown so the form can show it. `kind` is one of:
  - `key`: Linear refused the key, or it can't be read. The action is
    "Replace the key in Settings, Linear".
  - `team`: the key no longer lists the team.
  - `rate`: Linear's rate limit, with when to try again.
  - `network`: Linear can't be reached, or answered 5xx.
  - `linear`: Linear answered with an error, in its own words, scrubbed.
  - `connection`: the project isn't connected.

  An entry rule that matches nothing is not an error (5.1).
- **`summary` and `readAt`:** "Read from 5 of ENG's issues" and when.
- **`hints`** (the spec's "examples"): for `links.from`, each catalogue
  name's up to 3 distinct values the samples hold, then **what it feeds**
  under the draft ("Ann Lee, Bo Chen · feeds Owner"). A value no sample
  holds is muted, "empty in these samples". The form shows them beside
  every option, so the person picks from real values.
- **`suggestions`:** values for the form's free-text inputs: the team's
  state names for `states.from`, and the values the samples hold in the
  sources linked to choice fields, for `values.from`.
- **`proposed`:** a suggested whole document (section 6), when the project
  has no mapping set and the suggestion differs from the default.
- **`preview`:** one entry per sample (section 7).
- **`problems`:** what the draft would do wrong, each with where it is in
  the document and a tone (section 8).
- **`confirm`:** the warning a save of this draft needs (section 9), or
  none.

### 5.3 How the key stays out

- The key is read from core's secret store inside the verb's run, handed
  wrapped to the client (`reveal()` only in the Authorization header), and
  kept nowhere. The samples cache holds issues, not the key.
- The verb takes no secret input, so core's `secret` marking doesn't apply.
  Its guard is the client's: what `fetch` throws becomes a fixed sentence,
  and Linear's error text is scrubbed of the key.
- **New:** every string in the samples is also scrubbed of the key before it
  is cached. The key would only be there if someone pasted it into an issue.
- No log line holds a sample or the key. A test names neither in an error.
- Tests: a fake-Linear test pastes the key into an issue's description and
  checks that the output, the events and the error text never hold it.

## 6. The suggested first mapping

The test proposes it, and nothing saves it until the person does.

- **It starts from the document in force** (the default, for a new
  connection). It never removes or changes a link that exists.
- **Fields:** each of the project's fields that no link fills is matched
  against the catalogue on its name and its label, both lowercased with
  letters and digits only, against each catalogue entry's name, label and a
  short word list (`assignee`: owner, assigned; `priority`; `labels`: tags;
  `estimate`: points; `project`; `cycle`: sprint, iteration; `due`:
  deadline; `parent`: epic; `branch`). Only an exact word match counts, and
  only to a value at least one sample holds. A field that matches nothing
  stays unlinked: no guessing on part of a word.
- **States:** for each team state that doesn't already give a project state
  by name, it proposes a state-map entry when exactly one project state has
  the same name, ignoring case, spacing and punctuation ("In review" ↔
  `in_review` is already the rule, while "Review" ↔ `in_review` is not and
  isn't proposed). Nothing is matched by category (`linear.md` 3.1: guild
  once picked "Validation" for "In Progress"). The states left over are
  listed as problems, with the existing "Use ENG's states" button beside
  them.
- **Choice fields:** for a linked choice field, a value-map entry for each
  sample value that equals one of the field's options after the same
  normalising but not exactly.
- **New fields are not proposed** (guild offered record fields as new ticket
  fields). Adding a field is the structure's job, in tickets' own form.
- The form shows the proposal as a banner: "Suggested: link Priority to
  Linear's priority, Owner to assignee. Review". Review loads it into the
  draft, the preview shows it, and the person saves or discards it.

## 7. The preview

One entry per sample, worked out under the **draft**, the unsaved
document the form holds:

- **Title:** "ENG-12 · <title under the draft>".
- **Rows,** one per link in the draft, in its order:
  - the field's label;
  - the value under the draft, the first 120 characters for markdown;
  - when the board already has a ticket for this issue, what it shows now,
    and whether the draft changes it.

  A row has a tone when something is off: state Unknown, a value hidden
  because it isn't a choice's option, a title that fell back to the
  identifier.
- **One line for what stays dev-hub's:** the project's fields no link
  fills ("Plan stays dev-hub's").

Core's form draws these rows as plain label and value lists (shadcn Item,
Badge for tones). It draws no ticket card, so the preview needs nothing
from tickets' UI, and the form stays generic. **Decided by the builder:** a
list of rows, not the real card. The card would need core to render a
feature's component, which P8 rules out.

## 8. Validation

Two layers, so that only what core can know blocks a save:

**Refused on save (core, `hub.customise` in write mode):**

- a `field` that is not `title`, `state` or one of the project's linkable
  fields: "field.priority is no name here (one of: …)";
- a `from` outside the catalogue;
- a state map's `to` that is not one of the project's states: "maps to a
  state the project doesn't have";
- two links for one field, or two state-map entries for one value (`key`);
- no `title` link or no `state` link (`needs`);
- a `direction` other than `read`, today.

**Flagged before saving (the test's `problems`, shown above Save; Save
stays enabled):**

- **A required value empty in a sample:** title (falls back to the
  identifier) or state (the ticket would show as Unknown).
- **A Linear state that gives no project state:** "ENG's In QA → in_qa:
  this project has no such state; 3 synced tickets would show as Unknown",
  with "Add the state" and "Map it" (which adds a state-map row).
- **A choice value that isn't an option:** "Priority: Urgent isn't one of
  P1, P2, P3; it would be hidden", with "Map it".
- **A value map entry whose `to` isn't an option of its field.**
- **A link to a field that becomes read-only:** the first time a link
  targets a field, "Plan would be Linear's: sessions could no longer write
  their handoff there" (`linear.md` 7). This matters most for `plan`.
- **A source no sample holds:** "No sample has Due date; the field would
  stay empty".
- **A stale link** (its field was removed from the structure): it feeds
  nothing.

**Decided by the builder:** problems warn and don't block. A mapping can be
right even when today's five samples happen to be empty somewhere, and
only core's checks are certain.

## 9. When a mapping changes

### 9.1 What happens

- **Re-read at once, not "on the next sync".** The poller adopts only
  issues Linear says changed, so a saved mapping would otherwise reach a
  ticket only when its issue next changes in Linear. `linear` hears
  `hub.customised` for its own mapping, and for tickets' structure, in a
  connected project. In the connection's queue (one at a time, `linear.md`
  5.3) it then asks for every followed issue by id, 50 a request as the
  daily check does, and adopts each under the new mapping. 200 tickets
  take 4 requests. An unchanged ticket changes nothing and emits nothing.
  More than 50 changed go out as one `tickets.restructured`.
- **A field a link now fills** takes Linear's value. The dev-hub value it
  held is replaced, **and kept for an undo** (9.2). The field becomes
  read-only on synced tickets.
- **Only a change that matters re-reads.** linear keeps, per connection,
  the mapping it last applied as worked out against the structure (links to
  fields that exist, the maps). A `hub.customised` that leaves it the same
  (a card or page change, a label renamed) asks Linear nothing.
- **A field no link fills any more** keeps its last value and becomes
  dev-hub's own and editable.
- **Title and state** are worked out again for every synced ticket.
- **Detached tickets** are not touched (they are not synced).
- **Turning `linear` off** keeps the document. Resetting the document
  (`null`) is a change like any other: it re-reads with the default, and
  can be undone the same way.
- **Retried, not lost.** The re-read is applied before linear notes the new
  mapping as applied, so one that fails partway is tried again by the next
  sync, and the way back kept the first time stays (it is keyed by the
  change, `previous` to `next`). Without the structure (tickets can't be
  asked) nothing is re-read.

### 9.2 The warning first, and the way back

**Owner, 2026-11-30:** replacing dev-hub values with only a warning is not
OK. A save needs a way back: either keep the replaced values so the save
can be undone, or show a before and after per ticket for the person to
confirm.

**Decided by the builder: undo.** The reasons:

- **It protects every save.** Agents may save a mapping (owner's answer
  1), and they save through `hub.customise`, which never shows the form's
  dialog. A confirm step guards only the form. A record kept on the server
  guards the form, the lead, the CLI and MCP alike.
- **It is exact.** The undo writes back the values a save replaced. A
  before and after needs every synced issue read from Linear before the
  save (4 requests for 200 tickets, more as the board grows), and can be
  out of date by the time the person confirms.
- **It is smaller.** One table and one verb, against a per-ticket diff
  view in core's generic form, which would know about tickets.

How it works:

- **What is kept.** When a mapping change re-reads the tickets (9.1),
  linear first reads, for each synced ticket, the value of every field the
  change makes Linear's (a field no link filled before). It keeps them, with
  the mapping document in force before the change, in `linear_undo`, one row
  per project. The next mapping change replaces the row: there is one level
  of undo, for the last change. Disconnecting or removing the project drops
  it. It is dev-hub's own data in SQLite, so it holds across restarts.
- **`linear.undoMapping`** (write, scope project, agents may call it) puts
  the earlier document back with `hub.customise` (or resets to the default
  when none was set), waits for the re-read, then writes each kept value
  back with `tickets.setFields`. A field that is still Linear's under the
  earlier document can't be written and wasn't replaced, so it isn't in the
  row. A ticket that entered after the change has no kept value and keeps
  Linear's. A value its field no longer accepts (an option removed meanwhile)
  is skipped and counted. It returns how many values it restored and
  skipped. The undo is itself a mapping change: its re-read keeps its own
  way back, so it can be undone in turn (a redo).
- **Where the person sees it.** The connection item gains `undo: { at,
  fields, labels, replaced } | null` (how many synced tickets had a dev-hub
  value in those fields, which the change replaced).
  The project's Linear part shows "Mapping changed 2 minutes ago: 12 dev-hub
  values in Owner were replaced by Linear's. Undo", with an AlertDialog
  that says what the undo does.

The test still fills `confirm` when the draft would change synced tickets,
and the form's Save shows it in an AlertDialog:

> Saving re-reads ENG's 42 synced tickets now. Owner will be Linear's
> assignee: 12 tickets have a dev-hub value there, which Linear's will
> replace. You can undo this from the project's Linear settings. Save /
> Cancel

The counts come from `tickets.list` for the project: tickets whose stored
value in a field that becomes owned is not empty. That is an upper bound,
not a per-ticket comparison with Linear, and no request goes to Linear for
it.

### 9.3 The re-attach case (the open issue)

The open issue: a ticket detached (disconnected, or deleted in Linear) and
then edited in dev-hub gets Linear's values back, without a warning, when
it is re-attached (connecting the same team again, or the issue restored).
This spec covers the case the person causes:

- **Connecting again.** When the project has detached tickets from the same
  team, linear's connect form gets a confirm step before it connects: "14
  tickets from ENG were detached on 2026-12-03. Connecting brings them back
  in step: their title, state and <the fields the mapping fills> become
  Linear's again, replacing what was edited here since". `linear.connections`
  gains a `reattach` count, worked out from linear's own `linear_issues`
  rows, so the form can show it.
- **An issue restored from Linear's trash** re-attaches on the next poll
  with no warning. That is rare, and the person restored it on purpose in
  Linear. **Owner, 2026-11-30: the reconnect warning is enough, and the
  restore stays silent.**
- **Built as:** `linear.detached { projectId }` (read) lists, per team key,
  how many of the project's tickets are detached and would re-attach (from
  linear's own `linear_issues` rows, by the identifier's team key). The
  project's connect form shows the warning once a team with any is chosen,
  and Connect then asks in an AlertDialog.

### 9.4 Who may change a mapping

**Owner, 2026-11-30: agents may.** `linear.mapping` is a customisation like
any other: the lead reads it with `hub.customisations`, tests a draft with
`linear.test` and saves it with `hub.customise`, under its tool switches.
The undo (9.2) is the guard.

## 10. How it fits LOCAL-60

LOCAL-60 (`docs/specs/settings-projects.md`) gives each project its own
settings page, with a navigation of parts in groups: every customisation is
a part (core's generic form edits it), and a feature adds parts of its own
with `defineFeatureUi({ projectSettings })`. **Owner, 2026-11-30: the
connection moves into the project's settings, in the Tickets group, and
Settings, Linear keeps only the keys and the list.**

- **"Linear connection"** (`linear.connection`, group Tickets, order 10) is linear's
  own part: the connection row, the connect form, the undo (section 11.1).
- **"Linear field mapping"** (`linear.mapping`) is the customisation, in
  core's generic form. It registers `group: "Tickets"` and `order: 11`
  (section 4, item 5), so it sits right under Linear rather than in a group
  of its own. The Linear part links to it ("Field mapping"), and the
  form's top line names the team it reads from.
- **Settings, Linear** keeps the workspaces and their keys, and lists every
  project's connection. Each row opens that project's Linear part. Its
  "Connect a project" chooses a project and opens its part.

**The preview is drawn by core** from the `try` verb's rows (section 7),
not by LOCAL-60's `customisationPreviews` hook. That hook draws a document
with the feature's own views; here the result depends on Linear's samples,
which only the verb has, and the rows read the same for any tracker.

**shadcn only (as LOCAL-60 requires):**

- Combobox (Popover + Command) for `pick` and for text with suggestions;
- Select (not `native-select`) for small enums;
- Item, Badge, Alert, AlertDialog, Skeleton, Button, Input, Field, Empty,
  Tabs;
- no new custom component.

## 11. The screens, in words

### 11.1 The connection list (a project's settings, Linear)

- **The header** reads "Linear" under the project's name.
- **Not connected:** an Empty state, "This project's tickets aren't synced
  with Linear", with "Connect to Linear". It opens the stepped form that
  exists, in place, with the project already chosen: workspace or key,
  team, entry rule, "Use ENG's states", the re-attach confirm (9.3), then
  Connect.
- **The undo,** while there is one (9.2): an Alert above the row with what
  the last mapping change replaced, and "Undo".
- **Connected:** one row per connection, one today. Each row has:
  - the team ("ENG · Engineering, in Acme as Ann");
  - the entry rule in words ("Assigned to me, open issues");
  - the status ("Synced 40 s ago · 42 tickets · 3 detached", or the error
    in plain words with its action);
  - a **Test** button. It calls `linear.test` without a draft and shows its
    answer in the row: "Read 5 issues just now" with the identifiers, or the
    error with its kind's action (Replace the key, Check the team access,
    Try again at 14:05);
  - a row menu: Sync now, Change the entry rule, Disconnect… (the
    confirm that exists, which says what stays).

  The states the project lacks and the detached tickets stay as they are on
  today's connection page.
- **Below the row**, the mapping (11.2) under the heading "How Linear's
  issues become tickets".
- With a second tracker (not planned), its own part would add its own
  row. No shared list is built for that.

### 11.2 The mapping screen, with live samples

Core's generic form for `linear.mapping`, with its `try` parts:

- **The top line:** "Read from 5 of ENG's issues, 2 minutes ago · Read
  again", or the test's error in an Alert with its action. With an error the
  form still edits and saves, and only the examples and the preview are
  missing.
- **The suggestion banner,** when there is one (section 6).
- **Links**, one row per link:
  - **Ticket field:** a Combobox of Title, State and the project's fields by
    label.
  - **"←"**, then **From Linear:** a Combobox of the catalogue. Each option
    shows its label, its name in small text and up to three real values from
    the samples ("Assignee · assignee.name — Ann Lee, Bo Chen"). Options no
    sample holds sit at the end, muted, as "empty in these samples".
  - **Default:** a small input.
  - **Direction:** while "read" is its only value, it gets no column: one
    muted line under the list says "Direction: Read for each" (core's rule
    for any one-value enum in records).
  - Row controls to move and remove a row, and "Add a link" under the list.
  - A row whose field is gone shows the stale mark that exists.
- **State map:** rows of Linear's value (text with the team's state names
  as suggestions) → a project state (Combobox). Above them a line says what
  happens to unmapped states: "Other states go by name: In Review →
  in_review".
- **Value maps:** rows of field, Linear's value (with the sample values as
  suggestions) and option.
- **What the samples hold:** a Collapsible list under the links, closed by
  default, of every catalogue value with its examples and what it feeds.
  Each value a sample holds has "Use", which adds a link row with that
  source (core draws it for any pick with hints).
- **Problems** above Save, each with its action. Then Save (with the
  confirm of 9.2) and Reset to the default.

### 11.3 The preview

- **Placement:** beside the form at desktop width, in a second column of the
  settings page; under it at phone width. **Decided by the builder:** under
  the form rather than in Tabs, as LOCAL-60's card preview does, so the
  two previews in Settings behave alike.
- **Title:** "What these issues become".
- **One block per sample** (section 7):
  - the key and title;
  - the rows of label, value and "now: …" where the board has the ticket,
    with changed values marked;
  - a muted line for the fields that stay dev-hub's.
- It updates within half a second of an edit, from the cached samples,
  without asking Linear again. While the draft equals the saved document,
  it is titled "What these issues are now".

## 12. Testing

At the verb seam, on the fake Linear (`fake-linear.ts`) with the injected
clock and the real `tickets` feature, as `app/linear.test.ts` does:

- **Core:**
  - `pick` on write and on read;
  - names from another feature's customisation: only from a required
    feature, and the one-step rule;
  - `needs`;
  - `hub.customised` fanned out across features when the structure changes;
  - `agents: false` refusing an agent's `hub.customise`;
  - the form calling `try` and drawing each part (`web/src/shell`, with a
    fake verb).
- **The mapping:** the default document gives exactly slices 1a and 1b's
  tickets (the existing tests pass unchanged), plus each rule of 3.3:
  - lists joined, numbers and dates as text;
  - the default;
  - state map before the name rule;
  - the choice value map;
  - one-line fitting;
  - an empty value clearing an owned field;
  - a stale link.
- **The live test:**
  - samples under the entry rule, and the fallback;
  - the 10-minute cache and `refresh`;
  - each error kind (the fake already models a refused key, rate, network,
    5xx and errors in a 200);
  - agents refused with `workspaceId` and `teamId`;
  - the key pasted into an issue never in the output.
- **The proposal:**
  - name and label matches;
  - no partial-word matches;
  - a value no sample holds isn't proposed;
  - states only by equal normalised name;
  - existing links kept.
- **The preview:**
  - the draft's values;
  - "now" from the board;
  - tones for Unknown and hidden values.
- **A mapping change:**
  - a save re-reads every followed issue by id, in the connection's queue;
  - an owned field replaces a dev-hub value;
  - an un-linked field becomes editable with its value;
  - the `confirm` counts;
  - the re-attach count on connect.
- **UI:** `ui-check` screenshots of the connection list, the mapping screen
  with samples and the preview, at both widths, light and dark. `pnpm
  demo` seeds a connected project with a mapping that uses a value map, and
  the fake Linear serves the new catalogue leaves.
- **The owner's manual step:** `check.ts` with the owner's key, which now
  checks the new leaves too, then the live test on team ENG in a scratch
  home.

## 13. Build slices

Sizes are code and tests, with what D18 and `linear.md` taught already in
(two to three times a happy-path guess, tests at 50 to 200% of code). They
are ranges, not promises.

| Slice | What | Code | Tests |
| ----- | ---- | ---- | ----- |
| 0 | LOCAL-60's per-project parts (landed). | | |
| **1** | **Core's richer kind.** `pick`; `Names` with fixed and read names; `FromRecords.feature` for a required feature; records `needs`; a registration's `try`, `group` and `order`; `hub.customised` fan-out across features; `TryResult` type and schema; the vocabulary sentences. Server and the pure check only, no form yet. | 200–320 | 220–350 |
| **2** | **linear: the mapping and the test, server.** The `linear.mapping` registration and its default; the catalogue and the query's new leaves (fake Linear and `check.ts` too); the evaluator (3.3) replacing the fixed `toItem`; states missing worked out through the mapping; `linear.test` (samples cache, errors, hints, suggestions, preview, problems, proposal, confirm counts); re-read on a mapping or structure change; the undo (`linear_undo`, `linear.undoMapping`); `linear.detached`. Usable by the lead and the CLI at the end of this slice. | 650–950 | 550–850 |
| **3** | **The screens.** The generic form: Combobox for `pick` with hints, text with suggestions, the `try` parts (top line, banner, problems, preview column, confirm). linear's project part (connection row with Test, the connect form moved in, the re-attach step, the undo) and Settings, Linear reduced to keys and the list. Demo seed and shots. | 650–1,000 | 300–500 |
| | **Together** | **1,500–2,270** | **1,070–1,700** |

The owner's answers move the estimate little: the optional slice is gone
(open issues only), the value maps stay in, and the undo (about 120 lines
of code and 100 of tests) takes the place of the `agents: false` flag and
the pre-connect test.

- **Order:** 1, 2, 3, each landing on its own. Slice 1 changes nothing
  anyone sees. Slice 2 changes nothing until a mapping is saved, and
  `hub.customise` already saves one, so the lead and the CLI can use it
  before the screens exist.
- **The first cut, if the size is too much:** the value maps for choice
  fields (`values`), about 120 lines of code and 100 of tests across
  slices 2 and 3. The state map stays; it is what the ticket's own example
  needs.
- **For scale:** guild's version of this was about 2,100 lines of code
  without tests (field links 166, mapping 849, structure view 138, proposal
  87, connection test 192, mapper UI 674), and its one real project never
  used it (`linear.md` 16). This plan is about the same size in code. It
  is smaller in what it lets a person write: no paths, templates,
  constants, write targets or record filters.

## 14. Not in scope, and not planned

- **Not in scope (the ticket):** other trackers, write-back (`direction`
  waits for it), OAuth, webhooks.
- **Later, once missed:**
  - picking a sample by its identifier;
  - more catalogue values (Linear's customer requests, SLA, attachments);
  - a mapping for the `details` line;
  - a per-ticket comparison with Linear in the save warning;
  - a warning when an issue restored from the trash re-attaches;
  - more than one connection per project.
- **Not planned:**
  - free paths or a path language;
  - templates, constants or computed values;
  - proposing new ticket fields from samples;
  - storing samples on disk;
  - a shared mapping layer in `tickets` or core before a second tracker
    (section 1);
  - a feature component inside core's form.

## 15. What guild did, and what this takes

guild (read-only, D7; ideas only, no code) had "field links" on a connection:

- **What it had:**
  - `from`, `map`, `default`, `template`, `const`, `to` and `sync` (read,
    write, both) per field, over a path language (`labels.nodes[].name`,
    filters in brackets);
  - a connection test that ran every operation and kept the records as
    sample files;
  - a structure view of every path with up to three values and what it
    feeds;
  - a proposal by name and synonyms, which also offered new ticket fields;
  - a dry-run preview beside the board's ticket.
- **What it cost:** about 2,100 lines of code, and 17 commits touched its
  field-link, structure, proposal and mapper files. The plan's "Generality before need" names it, and LOCAL-41
  counts the configurable card beside it.
- **Taken:** the person-facing idea (pick from real values, see the tickets
  they become before saving, start from a suggestion), and the structure
  view's "values and what it feeds".
- **Left:** the path language, templates, constants, write targets,
  three-way sync state, sample files, new-field proposals, and a mapping
  editor of its own: here it is core's form.

## 16. Risks

- **Size.** About 2,600 to 4,000 lines with tests, for something no one
  has missed in use yet (P6). The ticket asks for it. Owner's question 7
  asks which links the owner's own team would use, as the check that it
  earns its place.
- **Core's vocabulary grows** by one kind, one rule and one hook. Each is
  small, but `try` is the first time core's form calls a feature's verb
  with a draft. A second customisation with a `try` would test whether
  `TryResult` is the right shape.
- **Read-only fields surprise.** Linking a field makes it Linear's, so
  sessions can't write it. The problem line and the confirm say so. A
  person may still link `plan` and lose the handoff field.
- **One level of undo.** A save that makes a field Linear's replaces
  dev-hub values on many tickets at once. The undo brings back the last
  change only: two changes in a row keep only the second's values.
- **The catalogue's new leaves** rest on Linear's public schema, not its
  documentation. `check.ts` covers them before the owner's first real run.

## 17. The owner's answers (2026-11-30)

1. **Agents may save a mapping.** The `agents: false` flag is dropped;
   saving is an ordinary write under the lead's tool switches (9.4).
2. **The connection moves into each project's settings** (Tickets group).
   Settings, Linear keeps only the keys and the list (section 10).
3. **The state map and the choice value maps** are both built now.
4. **Overwriting with only a warning is not OK.** Built: an undo of the
   last mapping change, with the replaced values kept (9.2, and why).
5. **A reconnect warning is enough**, and trash-restored issues re-attach
   silently (9.3).
6. **An example mapping for links:** title ("header"), description, state and labels.
   The catalogue covers them: labels go into a text field of the project
   (joined with ", "). The demo seeds such a mapping.
7. **Only open issues enter.** "Any state" is closed (section 2).
8. LOCAL-61 is the owner's ask; `linear.md` section 15's "Not planned" line
   on mappings written as configuration is reversed, with a note there.

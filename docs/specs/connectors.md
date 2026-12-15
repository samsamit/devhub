# Connectors: any ticket source, one engine (spec, LOCAL-70)

**Status:** built 2026-12-03 (LOCAL-71), before the owner's live Linear
checks (items 5 to 12, the owner's call; they run on main). The owner
accepted all eight open questions' recommendations on 2026-12-01 (section
20). Where the build differs from this plan: "As built" at the end.
**Board decision:** D24 (`docs/plan.html`). It reverses D21's "no shared
tracker layer" and `linear.md` section 15's "Not planned: other trackers and
a shared tracker layer".

**Builds on:** `docs/specs/linear.md` (D21: the seam in tickets, polling,
leaving, write-back with unsent edits), `docs/specs/ticket-integrations.md`
(the mapping as a customisation, P8), ADR 0001 (core's secret store), D22
(the person's own command as the way to run something).

**Scope as the owner set it (2026-12-01, the ticket's last comment):** v1
kinds are **Linear and Custom**, both as ticket **sources**, one source per
project. No GitHub kind, no enrichment role, no merging of records from two
connections. GitHub issues and Jira get paper pages (section 15) so either
can be added later without a redesign. PR state moves to a separate feature
with its own ticket.

## In short

- **`features/connectors` replaces `features/linear`.** The person adds a
  **connection** of some **kind** in Settings, Data connectors (a Linear
  workspace with its key, or their own command), links one project to it,
  and maps its records onto ticket properties. One engine syncs every kind.
- **A kind is a small interface** (section 3): its setup fields as data,
  check, targets, changed-since, by-ids, a catalogue, and optional push and
  comments. Kinds live in `features/connectors/kinds/`, since features may
  not import each other (D8).
- **Everything Linear does today stays**: polling with backoff, the entry
  rule, "once in, it stays", detaching, the daily check, the mapping with its
  live test and undo, write-back with unsent edits and the conflict rule,
  the agents switch. It moves from `linear`'s code into the engine, and
  Linear becomes the first kind.
- **Custom runs the person's own command** (`describe`, `check`, `targets`,
  `changed`, `get`, optional `push` and `comment`, JSON in and out), as D22's
  wrapper scripts run `claude`. Only the person sets it; agents can never set
  or change it.
- **tickets needs one change** (section 12.4, decided, section 20 item 1): `url` on
  an adopted item becomes optional, which a Custom source without links
  needs. Otherwise the seam (`tickets.adopt`, `<feature>.push`) is unchanged.
- **Core needs one change** (section 6): a `pick` whose names the feature
  supplies per project, so each link's catalogue can differ.
- **The risk to say plainly:** with one real kind, the engine's generality is
  proven only by Custom (section 17). So Custom is built as a real second
  kind, with a sample command that is not Linear-shaped run through the
  conformance suite (section 12), and the interface is kept small, so being
  wrong about GitHub or Jira later is cheap.

## The words

Added to `CONTEXT.md` when built.

- **Connector** (or **kind**): code that talks to one kind of system
  (`linear`, `custom`). _Avoid_: adapter, integration (too broad).
- **Connection**: the person's configured instance of a kind: a Linear
  workspace with its key, or one Custom command. Several projects may use one
  connection. Was "workspace" in `linear`.
- **Target**: what inside a connection a project follows: a Linear team, or
  whatever a Custom command lists (a file, a board, a queue).
- **Project link** (or **link**): one project following one target of one
  connection, with its entry rule, agents switch and mapping. A project has
  at most one. Was "connection" in `linear`.
- **Record**: one item as a kind returns it (section 3.2). It becomes a
  ticket.
- **Catalogue**: the values of a link's records a mapping may read, by name.
- **Source**, **synced ticket**, **detached ticket**, **adopt**, **push**,
  **unsent edit**, **entry rule**: as `linear.md` defines them.

## 1. What changes, and what doesn't

| Part | Today (`linear`) | With `connectors` |
| ---- | ---------------- | ----------------- |
| Feature | `features/linear`, off by default | `features/connectors`, off by default; `features/linear` is deleted |
| Systems | Linear | Linear and Custom; GitHub issues and Jira later as kinds |
| Credentials | one key per Linear workspace, `linear/<workspace id>` | one secret per connection, `connectors/<connection id>` (section 10) |
| Project ↔ source | `linear_connections`, one per project | `connectors_links`, one per project |
| Catalogue | `CATALOGUE_NAMES`, fixed at registration | per link, stored, refreshed only on Test (section 6) |
| Mapping | `linear.mapping` | `connectors.mapping`, same document shape |
| Seam in tickets | `tickets.adopt`, `linear.push` | `tickets.adopt`, `connectors.push`; `url` optional (12.4) |
| Verbs | 16 `linear.*` | 19 `connectors.*` (section 11) |
| Poller, outbox, undo, test | in `linear/sync.ts` | the engine, `connectors/engine/` |

Unchanged from `linear.md` and `ticket-integrations.md`: polling (no
webhooks), the per-link queue (a poll and a push never run together), the
entry rule applied to records not yet followed, "once in, it stays",
detaching instead of deleting, the daily check by id, the mass-missing
rule, states by name with a state map, the mapping document and its `try`
verb, the undo of a mapping change, confirm-first writes with unsent edits,
the agents switch per link, and the external comment author.

## 2. Where it lives

```
features/connectors/
  manifest.ts            verbs, migrations, the mapping customisation, start/stop
  contract.ts            items its verbs return and events carry (browser-safe)
  engine/
    kind.ts              the interface (section 3), the record, ConnectorError
    sync.ts              queue, poll loop, cursors, entry, apply, detach, daily check
    outbox.ts            push, the conflict compare, unsent edits
    mapping.ts           the evaluator, the state map, value maps (from linear/mapping.ts)
    try.ts               the live test (from linear/try.ts)
    store.ts             connectors_* tables
  kinds/
    index.ts             the list of kinds: [linear, custom]
    linear/              client.ts, catalogue.ts, kind.ts, fake-linear.ts, check.ts
    custom/              runner.ts, protocol.ts, kind.ts, sample/ (the sample command)
    conformance.ts       the suite every kind runs (section 12)
  verbs/                 connections, links, push and unsent, mapping
  ui/                    Settings, Data connectors; the project's link part; the mark
```

- `requires: ["projects", "tickets"]`, off by default, not in
  `features.json`, as `linear` is today.
- A kind is a module inside the feature, never a feature of its own: kinds
  share the engine's code, and D8 forbids features importing each other.
  Adding a kind is a folder under `kinds/` and a line in `kinds/index.ts`.
- **No kind registry in core.** Core names no feature, and nothing outside
  `connectors` knows about kinds.

## 3. The connector interface

### 3.1 The interface

```ts
type Connector = {
  kind: string; // "linear", "custom"; stored on the connection
  label: string; // "Linear"; Custom's label is the person's name for it
  /** The connection's form, as data; at most one field is `secret`. */
  setup: SetupField[];
  /** The link's entry rule fields (Linear: whose, label), as data. */
  rule: SetupField[];
  /** What dev-hub may write back: catalogue names, plus "comments". */
  writes: (conn: Conn) => Promise<string[]>;
  /** Who the credential acts as, and whether it can write. */
  check(conn: Conn): Promise<{ account: string; canWrite: boolean | null; note?: string }>;
  /** What a project may follow, each with its states. */
  targets(conn: Conn): Promise<Target[]>;
  /** Records changed since `cursor`; `cursor: null` is the first sync. */
  changed(conn: Conn, link: Link, cursor: string | null, page: string | null): Promise<Page>;
  /** Records by id; the ids it can't find are `missing`. */
  get(conn: Conn, link: Link, ids: string[]): Promise<{ records: SourceRecord[]; missing: string[] }>;
  /** The names a mapping may read, worked out from the link's records. */
  catalogue(conn: Conn, link: Link, samples: SourceRecord[]): CatalogueEntry[];
  /** Optional: write a change; answers the record as the source now holds it. */
  push?(conn: Conn, link: Link, id: string, change: Change): Promise<SourceRecord>;
  /** Optional: comments in and out. */
  comments?: {
    changed(conn: Conn, link: Link, cursor: string | null, page: string | null): Promise<CommentPage>;
    create(conn: Conn, link: Link, id: string, body: string, commentId: string): Promise<SourceComment>;
    /** Whether `create` honours `commentId`, so a retry can't post twice. */
    idempotent: boolean;
  };
};

type SetupField = {
  name: string; // a-z0-9_
  label: string;
  type: "text" | "secret" | "choice" | "boolean" | "path" | "args";
  help?: string;
  required?: boolean;
  choices?: { value: string; label: string }[];
};

type Conn = {
  id: string;
  values: Record<string, string | boolean | string[]>; // the non-secret setup values
  secret: () => Promise<{ reveal(): string } | null>; // read inside the call only
  fetch: Fetch; // injected, as linear's client takes it
  now: () => number;
};
type Link = { target: string; rule: Record<string, string | boolean> };
type Target = { id: string; key?: string; name: string; states?: KindState[] };
type KindState = { name: string; category: "open" | "done"; position?: number };
type Page = {
  records: SourceRecord[];
  next: string | null; // another page to ask for
  cursor: string | null; // stored once every page is applied; opaque to the engine
  complete?: boolean; // these pages hold every record the target has (12.3)
};
type Change = {
  title?: string;
  state?: string;
  values?: Record<string, string | null>; // catalogue names, worked out by the mapping run backwards
};
```

- **Errors** are one class, `ConnectorError`, with `linear`'s four kinds
  (`key`, `rate` with `retryAt`, `network`, `source`) and a message that
  never holds the secret. The engine owns backoff (`linear.md` 5.2) for
  every kind alike; a kind only says which kind of failure it met.
- **The secret** is read by the engine and handed wrapped, as `linear`'s
  client takes it today. A kind puts it in a header (Linear) or on the
  command's standard input (Custom), nowhere else.
- **Paging and cursors are the kind's.** The engine loops over `next` (at
  most 200 pages, as today) and stores `cursor` only after every page is
  applied. Linear's cursor is `updatedAt` minus two seconds; Custom's is
  whatever the command returns (a file's modification time, an API's
  token). Re-reading a record is harmless: adopting an unchanged record
  changes nothing and emits nothing.
- **What the interface leaves out on purpose:** webhooks, OAuth, creating
  records (slice 3 of `linear.md`, still not built), relations, attachments,
  deleting or editing comments, and any expression in a mapping.

### 3.2 The record

```ts
type SourceRecord = {
  id: string; // stable within the connection, never reused
  version: string; // changes whenever the record changes; compared for equality only
  key?: string; // the handle the ticket shows (ENG-123); else the engine's `<prefix>-<id>`
  url?: string; // where it opens; optional (12.4)
  title: string;
  state: { name: string; category: "open" | "done" };
  matches: boolean; // whether the link's entry rule takes it now
  gone?: { why: "deleted" | "moved" | "inaccessible"; note: string }; // detach with this note
  data: Record<string, Json>; // free-form; the catalogue's values are read from here
};
type SourceComment = { id: string; record: string; author: string; at: string; body: string };
```

- **`id`** is what tickets matches on. The engine hands it to
  `tickets.adopt` as `sourceId` prefixed with the connection's id
  (`<connection>:<id>`), so two connections in one project's history can't
  collide and a ticket always names the connection it came from.
- **`version`** is Linear's `updatedAt`; Custom's sample uses a hash of the
  item. Only equality matters, so a source with no clock still works.
- **`matches`** keeps the entry rule the kind's: Linear's "whose" and
  "label" become a flag the kind sets, and the engine applies "a record not
  yet followed enters when it matches and is open" for every kind. Linear's
  changed-since query stays unnarrowed by the rule, as today.
- **`gone`** is how a kind says "detach this": Linear's trash, a team move
  ("Moved to OPS as OPS-9"). A record that `get` no longer returns is
  `missing`, and the engine's "no longer returned" rule (confirm one by one,
  nothing detaches in the mass case) applies as today.
- **`data`** is the record as the kind read it, JSON. Linear's is the issue
  as `client.ts` reads it; Custom's is whatever the command printed. The
  catalogue reads values out of it; the engine never looks inside.

### 3.3 Records into tickets

For each record, the engine works out the ticket under the link's mapping
(`ticket-integrations.md` 3.3, unchanged): title, state, owned fields and
details, then calls `tickets.adopt` with `feature: "connectors"` and
`label` set to the connection's label (`Linear`, or Custom's name, e.g.
`Tasks`). `writes` and `agents` on each item come from the kind's `writes`
and the link's agents switch, as `linear` sets them today.

## 4. One source per project

- A project has at most one link. `connectors.link` refuses a second, as
  `linear.connect` does; changing the rule is `connectors.configure`.
- **Switching a project from one connection to another** is unlink, then
  link: the first link's tickets detach ("Unlinked 2026-12-03"), the new
  link's records arrive as new tickets. Nothing is merged: an issue that is
  in both systems is two tickets. Linking the first connection again
  re-attaches its tickets, as reconnecting does today.
- There is no role and no merge before `tickets.adopt`, and `connectors.push`
  sends every change to the one connection that owns the ticket. Section 16
  says what would change for a second connection that fills fields.

## 5. Open and done

Every kind supplies a category for its states: `open` or `done`.

- **Linear**: as today, `completed`, `canceled` and `duplicate` are `done`,
  every other type, known or not, is `open`. A Linear team uses the seven types
  `triage`, `backlog`, `unstarted`, `started`, `completed`, `canceled` and
  `duplicate` (the check, 2026-12-01).
- **Custom**: each record's `state.category`, and each target's `states`
  when the command lists them.
- The category decides what `linear.md` used Linear's state type for: only
  open records enter; the daily check asks for followed records that aren't
  done; "Use the team's states" proposes the project's states with these
  categories, in the target's order. A record's category is not a ticket's
  category: the project's structure decides that, as today.

## 6. The mapping, and the one core change

### 6.1 The document

`connectors.mapping` keeps `linear.mapping`'s document as it is (`links`,
`states`, `values`; `ticket-integrations.md` 3.1). A project that sets
nothing gets the kind's default mapping: Linear's is today's; Custom's is
title, state, and `description` when the catalogue has it.

### 6.2 A catalogue per link

Today `from` is a pick from a fixed list given at registration
(`CATALOGUE_NAMES` in `features/linear/mapping.ts`), and core refuses a name
outside it. With kinds, the names differ per kind, and for Custom per
command and per target. So:

- **The catalogue is stored per link** (`connectors_catalogue`: link, name,
  label, type, words), written only when the person or the lead runs
  **Test** (`connectors.test` with `refresh`, which reads up to five records
  and asks the kind's `catalogue` for the names), and when the link is
  first made.
- **It is never refreshed by a poll.** A saved mapping keeps working when
  the samples change: a name that a later Test no longer finds is kept in
  the catalogue, marked "not in the latest samples", until the mapping stops
  using it. A Test that would drop a name the mapping uses says so and keeps
  it.
- **Linear's catalogue** is today's fixed list (`catalogue.ts`), the same
  for every link. **Custom's** is what `describe` declares, or, when it
  declares none, the leaves of the samples' `data`: each top-level key, one
  level of nested objects as `a.b`, a list of scalars joined with ", ", a
  list of objects by their `name`. No path is typed by anyone: the names
  come from the data, and the person picks from them.

### 6.3 The core change

`ticket-integrations.md` 4 gave `pick` names that are fixed, or read from
records in a customisation document. Neither fits a list a feature keeps in
its own table per project. The one change, all generic:

1. **`Names` gains `offered: <name>`**: the names a registration supplies.
2. **A registration's `offers`**: `{ [name]: (project: string) => { name:
   string; label?: string }[] }`, synchronous (the feature reads its own
   SQLite table). Core calls it wherever it resolves a pick's names today:
   building the item's `picks` and `labels` for the form, and checking a
   document on write (an unknown name is refused, naming the choices) and on
   read (kept and marked stale).
3. **`ctx.reoffer(customisation, project)`**: the feature tells core its
   offered names changed, and core emits `hub.customised` for that
   customisation in that project, so an open form shows the new names.

About 60 to 90 lines in `core/customisation.ts` and `core/customisations.ts`,
and 80 to 120 of tests. It goes on the board with the build, as
`customisation.ts` asks of any change to the vocabulary.

**Rejected: the catalogue as a customisation document** that `from` reads
with `fromRecords`. It needs no core change, but it would show in the
project's settings as a form anyone can edit, and the lead could rewrite it
with `hub.customise`; the catalogue is what the source holds, not a choice.

## 7. Writes and conflicts

### 7.1 The write table

| Kind | Title | State | Description | Other values | Comments |
| ---- | ----- | ----- | ----------- | ------------ | -------- |
| **Linear** | yes | yes (by name through the state map; a state the team lacks is refused) | yes (not when shown cut) | priority, estimate, due date, when the link's direction is `both` | add, with an id dev-hub chose |
| **Custom** | when `describe` lists `title` in `writes` | when it lists `state` | when it lists the value the description link reads | each value it lists, when the link's direction is `both` | when it implements `comment` |
| GitHub issues (paper) | yes | open/closed, with a reason | body | labels and assignees (whole sets) | add; no client-chosen id |
| Jira (paper) | summary | through a transition, not a field | ADF, converted | editable fields per `editmeta` | add (ADF); no client-chosen id |

- Assignee and labels stay read-only for Linear, as decided for slice 2.
- A kind without `push` has `writes` of `[]`: every part is read-only,
  and tickets says where to change it, as for a read-only key today.

### 7.2 The conflict rule

Unchanged, and now the engine's for every kind: **the source's last write
stands; an edit that didn't go out is kept as an unsent edit**.

1. `connectors.push` refuses what can never go out (an agent's write with
   the switch off, a part the kind can't write, a cut description).
2. The engine reads the record (`get`), works out its values under the
   mapping, and compares each part being changed with `before`. A part the
   source changed since is a `conflict`, kept for Send anyway or Drop.
3. It calls the kind's `push` with only the changed parts, retrying a
   network error once. A comment is retried only when the kind's comments
   are `idempotent`; otherwise a network error keeps it as `waiting` with
   "may have been posted; check before sending again".
4. It adopts the record `push` answered with.

No source in reach has a conditional update (Linear, GitHub and Jira alike;
section 15), so the window between step 2 and step 3 stays, milliseconds
wide, as `linear.md` 6.2 accepts.

## 8. The engine

What moves from `features/linear/sync.ts` (1,784 lines) and how it splits:

| Today in `sync.ts` | Goes to |
| ------------------ | ------- |
| the queue per connection, the timer, `poll`, `arm`, `tick`, backoff, `failed`, slow polling near a rate limit | engine (a rate limit holds every link of the connection, as today every connection of a key) |
| `entrySync`, `changedSync`, `apply`, `detachAll`, `keepDetachedEdits`, `dailyCheck` | engine, over `changed` and `get` |
| `remap`, `undoMapping`, `mappingOf`, `structureOf` | engine |
| `commentsSync`, `adoptComments`, `entryComments` | engine, over `comments.changed` |
| `sendEdit`, `flush`, the outbox | engine (`outbox.ts`) |
| `samples` and `linear.test` | engine (`try.ts`), over `changed` with a sample size |
| `ask`, `issues` (pages), `readTeams`, `refreshStates`, the Linear filters | Linear kind |
| `checkKey`, `teams` | the kinds' `check` and `targets` |

- **The interval** is the engine's: 60 seconds for Linear as today; for
  Custom a choice on the connection of 1, 5 or 15 minutes, 5 by default
  (decided, section 20 item 4).
- **First sync**: `changed` with `cursor: null`. Linear asks with the entry
  rule in the query and open issues only, as today; the engine still checks
  `matches` and the category.
- **Missing records**: when a page set is `complete`, a followed record not
  in it is missing at once (confirmed by `get`, the mass rule applies);
  otherwise the daily check finds it, as today for Linear.

## 9. Custom: the person's own command

### 9.1 The protocol

The connection names an executable file (an absolute path) and fixed
arguments, as D22's provider names a binary. dev-hub runs it once per call:

```
<command> <args…> <verb>      stdin: one JSON object     stdout: one JSON object
```

| Verb | stdin (besides `protocol: 1`, `settings`, `secret?`) | stdout |
| ---- | --------------------------------------------------- | ------ |
| `describe` | — | `{ label, writes: string[], comments: boolean, rule: SetupField[], catalogue?: CatalogueEntry[] }` |
| `check` | — | `{ account, canWrite }` |
| `targets` | — | `{ targets: Target[] }` |
| `changed` | `link`, `cursor`, `page` | a `Page` |
| `get` | `link`, `ids` | `{ records, missing }` |
| `push` (optional) | `link`, `id`, `change` | `{ record }` |
| `comments` (optional) | `link`, `cursor`, `page` | `{ comments, next, cursor }` |
| `comment` (optional) | `link`, `id`, `body`, `commentId` | `{ comment }` |

- **Errors**: `{ "error": { "kind": "key" | "rate" | "network" | "source",
  "message": "…", "retryAt"?: "<ISO>" } }` on stdout, with any exit code. A
  non-zero exit without it, output that isn't JSON or doesn't fit the schema,
  is a `source` error with the first line of standard error, cut at 200
  characters and scrubbed of the secret.
- **Checked like any kind's answer**: one zod schema per verb
  (`protocol.ts`). A record that doesn't fit is skipped and counted on the
  link ("3 records the command returned couldn't be read"); a page that
  doesn't fit fails the poll.
- **Limits**: 30 seconds a call (then the process group is killed), 8 MB of
  output, 1,000 records a page, one call at a time per connection (the
  queue).

### 9.2 Security

- **Who may set the command: the person only.** `connectors.add`,
  `connectors.edit` and `connectors.remove` are `agents: false`. No verb an
  agent can call takes a command, an argument list or an environment, and
  no customisation holds one: the mapping names catalogue values only.
- **Agents can never set or change it**, nor any other setup value of any
  connection. The lead's tool switches can't grant it, since `agents: false`
  is core's refusal.
- **Its file is pinned.** dev-hub keeps the file's SHA-256 from when the
  person set or confirmed it, and runs it only while the file still has it.
  A changed file stops the connection: "The command changed since you set it
  (Settings, Data connectors, Confirm)". This catches a session editing the
  script; it doesn't follow what the script itself runs (decided, section 20 item 2).
- **What it gets**: the environment cut to `PATH`, `HOME`, `LANG`, `TMPDIR`
  and `DEV_HUB_CONNECTION` (the connection's id); no other variable of
  dev-hub's, none of a session's (`DEV_HUB_SESSION_ID` and the like). Its
  working folder is `$DEV_HUB_HOME/connectors/<id>/`, made for it. The
  secret, if the connection has one, goes on standard input only: never in
  arguments (other processes see them) or the environment.
- **What it is**: the person's own code, run as them, unsandboxed, as their
  `claude` wrapper is. dev-hub's guarantee is that nothing but the person
  chooses what runs; D17's limit stands for a session that runs commands
  unasked, and the pin narrows it.
- Output is data: dev-hub never runs or renders anything from it as code;
  markdown is shown as tickets shows markdown today.

## 10. Secrets, and what the rename leaves behind

- **One secret per connection**, at most one `secret` setup field per kind,
  stored as `connectors/<connection id>`. The verb that takes it
  (`connectors.add`, `connectors.setSecret`) names it in `secret`, so it is
  the user's alone and never in an output, event, error or log (ADR 0001).
  Core's `secret` marks top-level string fields; one top-level `secret`
  input keeps it so. Jira's email plus token is one non-secret and one
  secret field, which fits.
- **The rename orphans what `linear` stored**, since core keys a feature's
  data by its name:
  - secrets `linear/<workspace id>`;
  - tables `linear_*` (forward-only migrations leave them);
  - customisation rows of feature `linear` (`linear.mapping`);
  - tickets whose `source_feature` is `linear` (their pushes go to
    `linear.push`, which won't exist);
  - the lead's tool switches for `linear`, and `linear` in a person's
    `features.json`.
- **Free today: none is stored.** Checked read-only on 2026-12-01: in
  `~/.dev-hub` every `linear_*` table is empty, there is no customisation of
  `linear` and no ticket with a source; `~/.dev-hub-dev` doesn't exist. The
  owner's `features.json` lists `linear` as on: after the rename core warns
  "feature linear is in the enabled list but not installed; skipped", and the
  owner switches `connectors` on once in Settings. (Since T-87 the manifest's
  `replaces: ["linear"]` passes the saved choice on at the next start.)
- **So no migration of `linear`'s data is built.** If a real connection is
  made before the build lands, the build gains one migration step (copy the
  rows, move the secret, rewrite `source_feature`), about 150 lines. The
  owner decided to wait instead (section 20 item 6).

## 11. Verbs

Renamed from `linear.*`, so the existing tests move with renames (12.2).

| Verb | Was | Risk | Agents | Scope | Does |
| ---- | --- | ---- | ------ | ----- | ---- |
| `connectors.kinds` | | read | yes | free | The kinds and their setup and rule fields, as data. |
| `connectors.connections` | `linear.workspaces` | read | yes | free | Each connection: kind, label, account, state, links. Never a secret. |
| `connectors.add` | `linear.setKey` | write | no | free | Makes a connection from setup values and its secret; checks it first. |
| `connectors.edit` | (`setKey` again) | write | no | free | Changes setup values; for Custom, confirms a changed command file. |
| `connectors.setSecret` | `linear.setKey` | write | no | free | Replaces the secret; resumes stopped links. |
| `connectors.remove` | `linear.forgetKey` | write | no | free | Removes a connection and its secret; refused while a link uses it. |
| `connectors.targets` | `linear.teams` | read | no | free | A connection's targets with their states, asked now. |
| `connectors.link` | `linear.connect` | write | no | project | Links a project to a target with an entry rule and the agents switch. |
| `connectors.configure` | `linear.configure` | write | no | project | Changes the rule or the switch. |
| `connectors.unlink` | `linear.disconnect` | write | no | project | Stops syncing; detaches the tickets; deletes nothing. |
| `connectors.links` | `linear.connections` | read | yes | project, lists | Each project's link item. |
| `connectors.sync` | `linear.sync` | write | yes | project | Syncs one project now. |
| `connectors.test` | `linear.test` | read | yes | project | The mapping's `try` verb; with `refresh`, rewrites the link's catalogue. |
| `connectors.undoMapping` | `linear.undoMapping` | write | yes | project | As today. |
| `connectors.detached` | `linear.detached` | read | yes | project | As today, per target. |
| `connectors.push` | `linear.push` | write | no | project | The seam, called by tickets. |
| `connectors.unsent`, `.send`, `.drop` | `linear.*` | read, write, write | yes, no, no | project | As today. |

Events: `connectors.connection`, `connectors.connectionRemoved`,
`connectors.link`, `connectors.unlinked`, `connectors.unsent`, each carrying
its item (D13). Heard: `tickets.removed`, `projects.removed`,
`hub.customised`, as today. The manifest's description tells the lead what
a connection, a target and a link are, and that it can read, sync and test
but not set up a connection.

## 12. Tests

### 12.1 The conformance suite

`kinds/conformance.ts` exports one suite; each kind runs it against its own
fake (Linear: `fake-linear.ts`; Custom: the sample command, run as a real
child process). It checks the interface, not the source:

1. `setup` and `rule` are valid field lists with at most one secret.
2. `check` answers an account; a refused secret is a `key` error.
3. `targets` answers ids that `link` accepts; states carry categories.
4. `changed(null)` answers records whose ids, keys, titles and states are
   valid; paging ends; `cursor` comes back.
5. `changed(cursor)` right after answers nothing new, or only records whose
   `version` is unchanged (the engine adopts them as no-ops).
6. A changed record comes back with a new `version` and the same `id`.
7. `get` answers known ids and lists unknown ones as `missing`.
8. A deleted record is `gone` or `missing`; it is never answered as open.
9. `key`, when given, never reads as a local key (`T-12`).
10. `catalogue` over the samples gives valid names, and each mapped value
    reads back from `data`.
11. With `push`: a title change answers the new title and a new `version`;
    a change the kind doesn't list in `writes` is never sent (the engine
    refuses it first).
12. With `comments`: a created comment comes back once from
    `comments.changed`, and with `idempotent`, a repeated `create` with the
    same `commentId` posts once.
13. Failures: a rate limit carries `retryAt`; an unreachable source is
    `network`; no error message holds the secret.

The engine's own tests (the queue, backoff, entry, detaching, the outbox,
the undo) run once, on the Linear kind and the fake, as today.

### 12.2 The existing tests

`app/linear.test.ts`, `app/linear-mapping.test.ts`, `app/linear-write.test.ts`
and `app/linear-harness.ts` (2,037 lines) must pass after the extraction
with renames only: the verb and event names in section 11, `workspaceId` to
`connectionId`, `teamId` to `target`, "connection" to "link" in the items.
Three call shapes change (`setKey`, `teams`, `connect` take a kind's values),
and the harness's helpers absorb them, so no test body changes beyond names.
`features/linear/linear.test.ts` and `ui/linear-ui.test.tsx` move with their
code. A test that needs more than a rename is a finding to fix in the
engine, not a test to rewrite.

### 12.3 The sample command, on paper

The owner asked for a Custom command that is not Linear-shaped. This one
reads a to-do file the person keeps by hand:

```json
{ "tasks": [
  { "n": 7, "text": "Fix the login timeout", "done": false,
    "tags": ["auth", "web"], "due": "2026-12-10", "notes": "Seen on Safari." }
] }
```

What makes it unlike Linear: one file instead of teams; no per-item update
time; no URL; no comments; no state names beyond done; numbers as ids.

```ts
#!/usr/bin/env node
// tasks-source: a Custom connector over a JSON file (settings.file).
import { createHash } from "node:crypto";
import { readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
const verb = process.argv.at(-1);
const input = JSON.parse(readFileSync(0, "utf8"));
const file = input.settings.file;
const out = (value) => process.stdout.write(JSON.stringify(value));
const fail = (kind, message) => out({ error: { kind, message } });
const read = () => JSON.parse(readFileSync(file, "utf8")).tasks;
const record = (t) => ({
  id: String(t.n),
  version: createHash("sha256").update(JSON.stringify(t)).digest("hex"),
  key: `TODO-${t.n}`,
  title: t.text,
  state: t.done ? { name: "Done", category: "done" } : { name: "Open", category: "open" },
  matches: !input.link?.rule?.tag || (t.tags ?? []).includes(input.link.rule.tag),
  data: t,
});
try {
  if (verb === "describe")
    out({ label: "Tasks", writes: ["title", "state"], comments: false,
          rule: [{ name: "tag", label: "Only tasks tagged", type: "text" }] });
  else if (verb === "check") out({ account: file, canWrite: true });
  else if (verb === "targets")
    out({ targets: [{ id: "file", name: file,
      states: [{ name: "Open", category: "open" }, { name: "Done", category: "done" }] }] });
  else if (verb === "changed") {
    const mtime = String(statSync(file).mtimeMs);
    const records = input.cursor === mtime ? [] : read().map(record);
    out({ records, next: null, cursor: mtime, complete: records.length > 0 });
  } else if (verb === "get") {
    const all = new Map(read().map((t) => [String(t.n), t]));
    out({ records: input.ids.filter((i) => all.has(i)).map((i) => record(all.get(i))),
          missing: input.ids.filter((i) => !all.has(i)) });
  } else if (verb === "push") {
    const tasks = read();
    const t = tasks.find((x) => String(x.n) === input.id);
    if (!t) fail("source", `no task ${input.id}`);
    else {
      if (input.change.title !== undefined) t.text = input.change.title;
      if (input.change.state !== undefined) t.done = input.change.state === "Done";
      writeFileSync(`${file}.tmp`, JSON.stringify({ tasks }, null, 2));
      renameSync(`${file}.tmp`, file);
      out({ record: record(t) });
    }
  } else fail("source", `unknown verb ${verb}`);
} catch (e) {
  fail("source", `can't read ${file}: ${e.code ?? "not JSON"}`);
}
```

About 60 lines; the build keeps it in `kinds/custom/sample/` as the Custom
fake and as an example for people.

**The conformance suite on it, on paper:**

| # | Result | Note |
| - | ------ | ---- |
| 1 | passes | one `path` setup field, `file`; no secret. |
| 2 | passes | the file's path as the account; no secret to refuse, so the `key` case is skipped for a kind without one. |
| 3 | passes | one target, the file: Linear's "team" collapses to one, which the interface allows. |
| 4 | passes | all tasks, one page; `cursor` is the file's modification time. |
| 5 | passes | an unchanged file answers no records. A changed file answers **every** record (a full read); the engine adopts unchanged ones as no-ops. Fine for hundreds; the 1,000-a-page limit caps it. |
| 6 | passes | `version` is a hash of the task, so a source with no clock still marks a change. |
| 7 | passes | |
| 8 | passes | a removed task is `missing` from `get`, and absent from a `complete` read, so it detaches at the next poll instead of the next day. This case is why `complete` is in the interface. |
| 9 | passes | `TODO-7`. |
| 10 | passes | catalogue from the samples: `n`, `text`, `done`, `tags` (joined), `due`, `notes`. |
| 11 | passes | title and state; `notes` isn't in `writes`, so an edit of a field linked to it is refused before the command runs. |
| 12 | skipped | no comments: the project's thread stays dev-hub's. |
| 13 | partly | a missing file is a `source` error, retried at the next interval; there is no rate limit or network to fail. |

**What it found:**

- **`url` is required by `tickets.adopt`** (an http(s) URL), and a to-do
  file has none. Either every Custom record must invent one, or the seam
  makes it optional (12.4).
- **Full reads need `complete`**, or deletions wait a day.
- **The state map matters**: "Open" and "Done" land as `open` and `done`;
  a project with `todo` and `shipped` maps them with the existing state map.
- Nothing in the engine assumed teams, Linear's identifiers, `updatedAt`
  ordering or GraphQL.

### 12.4 The one change in tickets

`tickets.adopt`'s item `url` becomes optional; the ticket page shows "Open
in <label>" only when there is one, and the ticket block leaves the URL out.
About 15 lines in tickets and its page, and two tests. Without it, Custom
records need a URL (a `file://` link is refused by today's rule), which
rules out exactly the non-Linear sources Custom is there to prove.

### 12.5 Custom's own tests

The runner, with real child processes: the protocol per verb, a schema
mismatch, a non-zero exit with and without an error object, the 30-second
kill, the 8 MB cap, the environment holding only the five variables, the
secret on standard input and never in arguments, environment or errors, the
pinned file refused after a change, and agents refused on `add`, `edit`
and `remove`.

## 13. Settings

### 13.1 Settings, Data connectors

A page in Settings (`defineFeatureUi({ settings })`, group Work), replacing
Settings, Linear:

- **The list**: one row per connection: the kind's mark, its label ("Acme
  · Linear", "Tasks · Custom"), the account, its state in plain words
  ("Key refused", "The command changed since you set it"), how many
  projects use it, and a row menu (Test, Edit, Remove…).
- **Add**: a kind picker (Linear, Custom), then the kind's form, **drawn
  from its `setup` fields**: text, a password input for the secret, a
  choice, a switch, a file path, an argument list. Test runs `check` on the
  values before saving. A Custom command shows its full path and, after
  Test, the label and writes `describe` answered.
- **Edit**: the same form, filled, except the secret ("Replace the key").
  Remove is refused while a project uses it, saying which.
- shadcn only (Field, Input, Select, Switch, Item, Badge, Alert,
  AlertDialog); the form is the feature's own (core's generic form is for
  customisations, not for credentials).

### 13.2 A project's ticket source

The project's settings, Tickets group, keep two parts, as today:

- **"Ticket source"** (was "Linear connection", order 10): not linked: an
  Empty state with "Link a source", which offers the connections; then the
  target (from `targets`), the entry rule **drawn from the kind's `rule`
  fields**, the states step ("Use the target's states"), the agents switch,
  the re-attach confirm, Link. Linked: the row (target, rule in words,
  status, Test, Sync now, Change, Unlink…), the undo, missing states and
  detached tickets, as today.
- **"Field mapping"** (`connectors.mapping`, order 11): core's generic form,
  as today, with each link's catalogue as the `from` choices (section 6).
- The project's mark on the board and in the sidebar, and unsent edits on
  the ticket page and card, move as they are, with the connection's label
  in place of "Linear".

## 14. Size

Lines of code and of tests, with what D18 and `linear.md` taught already in.
Today `features/linear` is 8,310 lines (about 6,870 of code including UI,
640 of fake Linear, 800 of tests) and its app tests 2,037: about 10,350.

| Part | Code | Tests and fakes | From |
| ---- | ---- | --------------- | ---- |
| core: offered names, `reoffer` | 60–90 | 80–120 | new |
| tickets: optional `url` | 15–25 | 20–40 | new |
| interface, record, errors | 120–180 | | new |
| engine: queue, poll, entry, apply, detach, daily check, comments, outbox, remap, undo, test | 1,600–1,900 | | `sync.ts`, `try.ts` |
| store | 650–750 | | `store.ts` |
| mapping and the per-link catalogue | 600–700 | | `mapping.ts` |
| verbs | 700–850 | | `verbs/` |
| Linear kind: client, catalogue, queries, push, comments, check script | 800–1,000 | 640 (fake, moved) | `client.ts`, `catalogue.ts`, `check.ts`, parts of `sync.ts` |
| Custom kind: runner, protocol, pin, environment | 300–420 | 150–250 (sample command) | new |
| conformance suite | | 350–500 | new |
| Custom's tests | | 300–450 | new |
| UI: Data connectors, forms from fields, the project's part, mark, unsent | 2,100–2,500 | 550–700 | `ui/` |
| engine tests | | 300–400 | `linear.test.ts` |
| app tests, renamed | | 2,037–2,150 | `app/linear*` |
| **Together** | **6,950–8,400** | **4,430–5,260** | |

About **11,400 to 13,700 lines**, against about 10,350 today: 1,000 to 3,300
new. The ticket's first guess (14,000 to 18,000) was for three kinds; GitHub
is out. For scale (`linear.md` 16): guild's generic engine with five kinds
was 8,000 to 9,000 lines, of which Linear's own part was a tenth, and its
generality was never used. This plan's guard is that the interface stays
the size of section 3, and a kind that needs more is a design question
first, not a new option.

**First cuts if it runs over:** the pinned file (40 lines, question 2), the
catalogue from samples for Custom (Custom then must declare its catalogue in
`describe`, about 80 lines), and the 1/5/15 interval choice (fixed at 5
minutes).

## 15. Paper pages: GitHub issues and Jira

From the vendors' public docs (2026-12-01), read-only, nothing called.
Each says where section 3's interface would strain, so the kind can be
added later without a redesign.

### 15.1 GitHub issues

Pages: [Issues](https://docs.github.com/en/rest/issues/issues),
[Issue comments](https://docs.github.com/en/rest/issues/comments),
[Rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api),
[Best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api),
[Pagination](https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api),
[Transferring](https://docs.github.com/en/issues/tracking-your-work-with-issues/administering-issues/transferring-an-issue-to-another-repository),
[Deleting](https://docs.github.com/en/issues/tracking-your-work-with-issues/administering-issues/deleting-an-issue),
[Sub-issues](https://docs.github.com/en/rest/issues/sub-issues).

| Interface part | What GitHub does | Strain |
| -------------- | ---------------- | ------ |
| `setup` | A token (one secret); the repository as the target. | none. Using an installed `gh` belongs to the PR feature. |
| `targets` | Repositories the token reads. | none. |
| `changed` | `GET /repos/{o}/{r}/issues?state=all&since=…&sort=updated&direction=asc`, 100 a page, `Link` header. `since` means "last updated after"; inclusive isn't stated. | low: the cursor is the latest `updated_at` minus a second, re-reads harmless. `sort=updated` moves items between pages while they change; the cursor moves only after all pages, as for Linear. |
| …and pull requests | The list **returns pull requests too**, each with a `pull_request` key. | low: the kind drops entries with `pull_request`, so a page may hold fewer records than asked; the engine never assumes full pages. |
| …conditional requests | An `ETag` and `If-None-Match` answer 304, which doesn't count against the limit. | none: the ETag fits in the opaque `cursor`. |
| `get` | One request per issue; no batch by id in REST. | medium: the daily check of 200 followed issues is 200 requests (4% of an hour's 5,000). The interface allows it; GraphQL's `nodes(ids:)` would batch. |
| identity | `id`, `node_id`, `number`. A transferred issue's old URL answers **301**; deleted answers **410**, or 404 where the token can't read. Which ids a transfer changes isn't stated. | low: `id` as the record id; 301 is `gone: moved` with the new place, 410 `gone: deleted`, 404 `missing`. |
| states | `open`/`closed`, `state_reason` `completed`, `not_planned`, `duplicate`, `reopened`. | low for open/closed (closed is `done`). **Labels as states** need "the first label that names a project state", which the mapping can't say without an expression: left out, state from open/closed and the reason only. |
| `push` | `PATCH` title, body, state, `state_reason`, labels and assignees (whole sets), milestone, type. No conditional update. Without push access, some fields are "silently dropped". | low: labels go as a whole set (read, then write); a dropped field shows as a conflict-free no-op, so `check` must say "can't write" from the token's access. |
| `comments` | Repo-wide `GET …/issues/comments?since=` (issues and PRs). Create takes only `body`: **no client-chosen id**. Whether a comment moves the issue's `updated_at` isn't stated. | medium: `idempotent: false`, so a comment that met a network error isn't retried blindly (7.2). The repo-wide list is filtered to followed issues. |
| errors | 5,000 requests an hour for a token; limited answers are **403 or 429**; `x-ratelimit-*`, `retry-after`; secondary limits (900 points a minute per endpoint, 80 content-creating requests a minute). | low: maps to `rate` with `retryAt`; 403 must be told apart from "no access" by the headers. |
| text | Markdown. | none. |
| key | `#123` within the repository. | low: the key is `<prefix>-123` or `repo#123`, under 40 characters. |

**Verdict:** fits the interface. Two kind-local workarounds (dropping PRs,
one request per `get`), one flag that already exists (`idempotent`).
Labels as states would be the first thing to ask for, and it is a mapping
question (P8), not an interface one.

### 15.2 Jira (Cloud)

Pages: the REST v3 OpenAPI document
([swagger-v3.v3.json](https://developer.atlassian.com/cloud/jira/platform/swagger-v3.v3.json),
since the reference pages render only in a browser),
[ADF structure](https://developer.atlassian.com/cloud/jira/platform/apis/document/structure/),
[ADF libraries](https://developer.atlassian.com/cloud/jira/platform/apis/document/libs/),
[basic auth](https://developer.atlassian.com/cloud/jira/platform/basic-auth-for-rest-apis/),
[rate limiting](https://developer.atlassian.com/cloud/jira/platform/rate-limiting/),
[changelog](https://developer.atlassian.com/cloud/jira/platform/changelog/).
Search, transitions and Edit issue were read from a summary of the OpenAPI
document, not verbatim; JQL's date rules weren't reachable. Those are marked
"to confirm".

| Interface part | What Jira does | Strain |
| -------------- | -------------- | ------ |
| `setup` | Basic auth with the account's email and an API token; the site URL. | none: site and email are text fields, the token the one secret. |
| `targets` | Projects (or a saved filter). | none. |
| `changed` | `/rest/api/3/search/jql` with JQL `project = X AND updated >= "…"`, paged by `nextPageToken`; the old `/search` is removed. Results are **eventually consistent** ("recent updates might not be immediately visible"). | medium: JQL's date granularity and **time zone** (the user's profile zone, from memory) are to confirm, so the cursor must step back generously (minutes) and re-reads are relied on. The token goes in the opaque `cursor`/`next`. |
| `get` | Bulk fetch by id or key; `reconcileIssues` takes up to 50 ids for consistency. | none. |
| identity | `id` and `key`. A moved issue answers under its **old key with no redirect**, returning the issue with its new key. A deleted issue and one the user can't see are both **404**; no list of deleted issues. | low: `id` as the record id; a key change is `gone: moved` when the project differs, else just a new key on the ticket (the shown key may change; the ticket's id doesn't, `linear.md` 4). 404 is `missing`, and the mass rule matters more than for Linear, since a lost permission looks like a deletion. |
| states | Workflow statuses, each with a status category (the API's examples: `TODO`, `IN_PROGRESS`, `DONE`; whether every status has one is to confirm). | low: done category is `done`, others `open`. |
| `push` state | **A transition, not a field**: `GET …/transitions` lists what the issue can move to from its status; `POST …/transitions` may need fields from the transition's screen (400 if one is missing); Edit issue ignores status. | **high**: "move to In Review" can be impossible from the current status, or need a resolution. The kind looks up a transition whose target is the asked state and fails with Jira's own words when there is none or it needs fields. No transition with a screen is offered in v1 of such a kind. The interface holds: `push` answers the record or a `source` error. |
| `push` text | Description, comments and textarea fields are **ADF** (JSON), not markdown. No official markdown converter; a 2026-11 changelog says rich text can hold ADF or wiki markup. | **high**, but kind-local: the kind converts ADF to markdown on the way in and markdown to ADF on the way out (a library, or a few hundred lines), and loses what markdown can't hold (mentions, panels). Like Linear's item 9, a description round trip must be checked on a real site before writes go on. |
| other fields | Custom fields as `customfield_10016`; `editmeta` lists, per issue, which fields the user may edit, with a `schema` type. | low: the catalogue is built from field metadata with people's names (labels) and ids as names; `writes` per issue would differ, so the kind declares the fields any issue type may write and `push` refuses the rest. |
| `comments` | Per issue only (`startAt`, `maxResults` 100); no comments-changed-since across issues found; create takes only the body, **no client-chosen id**. Whether a comment changes the issue's `updated` is to confirm. | medium: `comments.changed` reads the comments of issues `changed` returned (if a comment changes `updated`) or of every followed issue (if not: costly). `idempotent: false`. |
| errors | 429 with `Retry-After`, `X-RateLimit-*`, `RateLimit-Reason`; per-issue write limits (20 a 2 s); token traffic is on burst limits, not the points quota. 409 on "a conflicting update". | low: `rate` with `retryAt`; a 409 is a `source` error, which the outbox keeps as refused. |
| conditional update | None documented (no version or `If-Match`). | none new: the same window as Linear and GitHub. |

**Verdict:** fits the interface; the strain is in the kind. The two hard
parts (transitions, ADF) are kind-local code and a real-site check, not
interface members. One thing to keep in mind for the engine: a source whose
changed-since is eventually consistent and minute-grained needs a larger
cursor step-back, which a kind already controls through its own `cursor`.

## 16. Later: enrichment

If a second connection should fill fields on tickets another connection
made (the owner's first ask: GitHub PR state on Linear tickets), these
would change, and nothing in v1 rules them out:

- **Roles on a link**: `source` (today, one per project) and `enrichment`
  (any number). The table gains a `role` column; v1's links are all sources.
- **Matching**: an enrichment record joins a ticket by a fixed rule, no
  language. For PRs: the ticket's key appears in the branch name or title.
  A real repo shows the data is there: branches start with the Linear key in
  lower case (`eng-12-fix-login`). The rule must match case-insensitively and
  on a word boundary (`eng-1` must not match `eng-12`).
- **The seam**: tickets keeps one `source` per ticket. Enrichment values go
  into fields the project names, through a second owner on the ticket
  (`tickets.adopt` gaining `enrich: { feature, fields, values }` per ticket)
  so tickets can say which feature owns which field; that is a seam decision
  (`linear.md` 1: "two sources on one ticket… is a new seam decision").
- **Push routing**: each edited field goes to the connection that owns it;
  enrichment would start read-only, so routing waits until it writes.
- **Several matches**: a list in the ticket's details, a mapped field taking
  the newest open one (the ticket's earlier recommendation).
- **What v1 does to keep this open**: records carry free `data` and a
  catalogue per link, so an enrichment link maps like a source link; the
  engine's apply step is one function, which a role would split.

The owner has moved PR state to a separate feature with its own ticket; it
may reach tickets through its own fields and never need this section.

## 17. Risks

- **Generality is proven only by Custom.** With one real kind, the engine
  could still be Linear-shaped where neither Linear nor the sample command
  shows it. Mitigations: the sample command is deliberately unlike Linear
  (12.3, which already found two gaps); the conformance suite is the
  interface's contract; the paper pages (15) check the interface against two
  real systems; the interface is small, so a wrong guess about GitHub or
  Jira later costs a kind-local workaround or one more optional member, not
  a redesign.
- **Linear has never synced a real issue.** The read-only checks pass
  (section 18), but `linear.md` 12.3's items 6 to 12 (comments and
  `updatedAt`, the trash, team moves, markdown round trips, a comment's
  repeated id, refused writes, a conflict) are still the fake's guesses.
  Moving guesses onto a new engine doubles the cost of each one being
  wrong (decided, section 20 item 5).
- **A move of 8,000 lines.** The app tests are the guard: they pass with
  renames only, or the engine is wrong.
- **Generic forms.** Settings drawn from field lists may read worse than
  `linear`'s stepped form. The kind's fields carry help text, and the states
  and agents steps stay hand-made.
- **Custom runs the person's code** as them, unsandboxed. The pin and the
  cut environment narrow what a session can do with it; they don't sandbox
  it.
- **Full reads.** A Custom source that answers everything on every change
  costs what its size costs; the per-page limit and the interval bound it.
- **The Teams query** is costly in complexity points (the check, 2026-12-01):
  under the 10,000 a query, and constant (Linear charges by page size asked,
  `teams(first: 100)` × `states(first: 50)`), but not "far below". It runs on
  a key change, a connect and the daily check only. Asking for 25 states
  would halve it; left as is, since nothing fails.
- **The rename** drops the owner's `linear` switch and lead tool switches;
  the owner switches `connectors` on once.

## 18. The pre-build checks

### 18.1 Linear, for real (`linear.md` 12.3, items 1 to 5)

Run 2026-12-01 against a real workspace (its team called ENG here), with the owner's personal
key from the environment (never printed), using `features/linear/check.ts`
(queries only, no mutation):

| Item | Result |
| ---- | ------ |
| 1. Key as `Authorization: <key>`; `viewer`, `organization`, `teams` | **Passes.** Bare key accepted; every answer "shape as expected". |
| 2. States and their types | **Passes.** The team uses the seven types the code knows, `triage` and `duplicate` included; none unknown. |
| 3. `issues` by team and `updatedAt`, `includeArchived` | **Passes.** Order is **unordered** with no `orderBy` (nothing depends on it). The trash under `includeArchived` is still unseen. By id and the label filter in capitals both work. |
| 4. Complexity far below 10,000; rate headers | **Partly.** Headers present. Issues, Comments and Viewer are far below the spec's estimate of about 1,000 a poll; **Teams is not** (section 17). The limit is **5,000 requests an hour**, not the 2,500 `linear.md` 13 cites. |
| 5. A restricted key | **Waits on the owner**: needs a second, restricted key. |

No fix was forced: every shape matched, and `features/` is unchanged.

**How the owner runs item 5** (one command, with a key restricted to reading
or to some teams in the variable):

```
LINEAR_CHECK_KEY=<restricted key> node features/linear/check.ts ENG
```

Expect `Teams` to list only the allowed teams; a team it can't reach gives
"the key lists no team" or a missing ENG. Note what a refused read looks like.

### 18.2 Items 6 to 12: the owner's, on a scratch team

These write in Linear, so they are the owner's, in a scratch dev-hub
(`DEV_HUB_HOME=/tmp/dh-linear DEV_HUB_PORT=5480 pnpm start`, linear switched
on, a project linked to a scratch team):

6. Comment on an issue in Linear: does its `updatedAt` change?
7. Delete an issue: does the changed-since query answer it with `trashed:
   true`? Restore it: does it sync again?
8. Move an issue to another team: it leaves the team's query, and by id it
   shows the new team and identifier.
9. Edit, in dev-hub, a description with a checklist, a mention, an image and
   a collapsed section: what does Linear keep?
10. Post a comment from dev-hub: it appears once, under the owner's name, and
    not again at the next poll; post the same id twice (a retry): what does
    Linear answer?
11. Write with a read-only key and with a revoked key: the status and code.
12. Move a ticket in dev-hub right after a teammate moved it in Linear: the
    refusal, and the card landing where Linear has it.

## 19. Build order, inside the one phase

1. **Core and tickets** (one small change each, test-first): offered names
   and `reoffer`; optional `url`. Lands on its own; changes nothing anyone
   sees.
2. **The engine and the interface, with Linear moved onto it**, server
   only: `features/connectors` with the Linear kind, the conformance suite
   on the fake Linear, the app tests renamed and green. `features/linear` is
   deleted in the same step, so there is never a second copy.
3. **In parallel worktrees once step 2's interface lands:**
   - **Custom**: the runner, the protocol, the pin, the sample command, the
     conformance suite on it, its own tests.
   - **The UI**: Settings, Data connectors, the project's ticket source part,
     the mark and unsent edits moved, the demo seed (a Linear connection on
     the fake and a Custom one on the sample), `ui-check`.
4. **The owner's run**: items 5 to 12 above on the new code, then a real ENG
   link in daily use.

Each step lands green on its own; a step that needs more than its row in
section 14 stops for a look before it grows.

## 20. Decisions (the owner, 2026-12-01)

The owner accepted all eight recommendations on 2026-12-01; these questions
are decided.

1. **`url` optional in `tickets.adopt`** (12.4), the one change in tickets.
   Decided: **yes**. The sample command needs it, and without it Custom could
   only front sources that have web pages, which is the Linear shape again.
2. **The Custom command's file pinned by its hash** (9.2). Decided: **yes**.
   About 40 lines; an edited script stops until the person confirms it. It
   doesn't cover what the script runs.
3. **Forms drawn from each kind's declared fields** (13) in place of
   `linear`'s stepped Settings, with the states and agents steps kept
   hand-made. Decided: **yes**; one form per kind would grow with every kind.
4. **Custom's interval.** Decided: a choice of **1, 5 or 15 minutes, 5 by
   default**; a command's cost is unknown to dev-hub, and Linear keeps its 60
   seconds.
5. **`linear.md` 12.3 items 6 to 12.** Decided: run **before** the build
   starts. Each one that differs from the fake is cheaper to fix in `linear`
   than after the move; the build ticket's checks include them.
6. **No migration of `linear`'s data** (10), since none is stored. Decided:
   **yes**, and no real Linear link is made in the daily instance until
   `connectors` lands.
7. **Verbs renamed to `connectors.*` with no aliases** (11). Decided:
   **yes**. Nothing outside dev-hub calls `linear.*`; aliases would be a
   second name for the lead to learn.
8. **At most one secret per connection in v1** (10). Decided: **yes**.
   Linear, GitHub, Jira and the sample all fit; a kind that needs two is a
   later, small change in the form and the store.

## As built (LOCAL-71, 2026-12-03)

Built as sections 1 to 14 say, in the order of section 19 (seams, then the
engine with Linear and the renamed app tests green, then Custom and the UI).
Where it differs:

- **The interface grew, each part optional or kind-local, where keeping
  Linear's behaviour unchanged needed it:** `samples(conn, link, count)` (Linear's
  samples query, ordered by `updatedAt`, with the rule-less fallback);
  `comments.of(conn, link, ids)` (an entering record's latest 20 comments) and
  `comments.changed` taking a cursor, without paging; `fingerprint(conn)` (the
  pin, which the engine checks before each use); `noun` ("issue") for people's
  words; `interval(conn)`, `rule(conn)` and `writes(conn)` as functions of the
  connection (Custom's come from `describe`, kept as what `check` learned);
  `check` answers `id`, `name` and `learned` (Linear: the workspace and the
  key's user, so a poll asks one query); a state's own `id` travels on
  `Link.states` (Linear writes a state by id); `SourceRecord.details` (the
  display lines); `Page.skipped` (Custom's unreadable records, counted on the
  link's note); and a fifth failure kind, `value`: a value the source can
  never take, refused with nothing kept, as Linear's priority labels were.
- **Custom's setup fields** are `command` (path), `args`, `interval` (1, 5 or
  15 minutes) and an optional `secret`. The sample command reads its file from
  `--file <path>` in the arguments (Custom has no per-command setup field), and
  names its target `TODO`.
- **Before a project has a link**, the mapping's `from` offers the fixed
  catalogues of the kinds (Linear's list), so a mapping can be saved first.
- **The pin** is taken when the person saves or edits the connection; Edit is
  the Confirm.
- **Words in tests:** besides the renames in 12.2, `connectors.configure`
  takes the rule as `rule: { whose, label }`, the undo's confirm says "the
  project's ticket source settings", and a few outputs are renamed
  (`forgotten` → `removed`, `disconnected` → `unlinked`, `teams` → `targets`).
- **Size:** engine (`sync.ts`, `outbox.ts`, `try.ts`) and interface together
  are about 2,530 lines against 1,720 to 2,080: over by about a fifth, most of
  it Linear's behaviour kept line for line (the old `sync.ts` was 1,784). Other
  parts are within their rows.
- **Not run:** Linear items 5 to 12 (section 18) against a real key; the
  owner runs them on main.

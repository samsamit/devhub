# Enrichment: fields a command fills on each ticket (spec)

Asked for by the owner on 2026-12-03, from the acme project: its Linear
tickets should show links to the ticket's page in a review tool, its triage,
plan and PR tabs, and later other values only a script can work out. The owner said
yes on 2026-12-03 (T-14); section 10 holds the decisions and the end what was
built. It builds the shape
`connectors.md` section 16 ("Later: enrichment") left open, and it does not
need what the board marks Not planned (P8: customisation expressions,
templates or computed values).

## Goal

A project can have fields whose values a command the person set works out for
each ticket, on a timer and when the ticket moves. The card, the sidebar row,
the ticket page and conditions show them as they show any field, with no change
to Liquid UI.

The owner's case: project acme, tickets from Linear team ENG. Each open ticket
gets three link fields, **Triage**, **Plan** and **PR**, each set only while the
review tool has published that tab:

| Field | Set when the review tool's command has | Value |
| ----- | -------------------------------------- | ----- |
| Triage | a triage | `https://review.example.app/p/<key>?tab=triage` |
| Plan | a plan | `https://review.example.app/p/<key>` |
| PR | a pull request | `https://review.example.app/p/<key>?tab=pr` |

The addresses are the review tool's own: a page's tabs are `triage`, `pr` and
others, and the plan is the page with no tab. An empty field hides its part, so the card shows
only the tabs that exist, with no new kind of condition.

## In short

- **An enrichment is a Custom link with a second role.** A project keeps one
  source link (connectors.md section 4) and may add enrichment links. An
  enrichment link runs a Custom command once per ticket with the new verb
  `enrich` and writes what it prints into the fields its mapping names.
- **No template language.** The command prints final values, URLs included.
  dev-hub runs nothing from a customisation and interprets nothing in a value,
  so P8's "no expressions, templates or computed values" stands. guild's
  `{{ticket.key}}` card templates are the
  path the board's guild lessons name ("the config became a language"), and
  this avoids it.
- **The values are stored fields.** They persist across restarts, the
  enrichment owns them (read-only to everyone else, as a source owns its mapped
  fields), and the ticket page says when each was last worked out and why it
  failed.
- **Everything else is the Custom kind's**: the pinned executable, the cut
  environment, the 30 s limit, the one-call-at-a-time queue, errors as data,
  setting the command as the person's alone (connectors.md section 9).

## 1. The words

- **Enrichment**: a link that fills named fields on a project's tickets from a
  Custom command asked about one ticket at a time. It neither makes nor closes
  tickets. _Avoid_: extra (guild's word), probe, computed field, role (a role
  is an agent file).
- **Source link**: the link a project's tickets come from (today's only kind
  of link). A project has at most one.
- **Enrichment rule**: the conditions that say which tickets an enrichment
  asks about, in the card's condition vocabulary (subjects state, category,
  sessions, fields).

## 2. Why a link and not a feature of its own

| | Enrichment as a link (proposed) | A feature of its own, like `pulls` |
| --- | --- | --- |
| Running the person's command safely | Custom's pin, environment and limits, already built and tested | written again |
| Values into fields | the mapping customisation, its catalogue and `connectors.test`, already built | a second mapping |
| Which feature owns a field | the seam connectors.md 16 already names (`tickets.adopt` with `enrich`) | the same seam |
| Settings | Data connectors, as today | a new page |

`pulls` is a feature of its own because it reads GitHub for every project with
one fixed rule. An enrichment is the person's own code per project, which is
what Custom already is.

## 3. The protocol

A Custom command opts in through `describe`, which gains `enriches: true`, and
answers one more verb:

```
<command> <args…> enrich      stdin: one JSON object     stdout: one JSON object
```

stdin, beside `protocol: 1`, `settings` and `secret?`:

```json
{ "ticket": { "key": "ENG-12", "number": 25, "title": "…", "state": "review",
              "category": "open", "fields": { "description": "…" },
              "source": { "key": "ENG-12", "url": "https://linear.app/…" } } }
```

stdout: `{ "values": { "<name>": "<string>" | null } }`. Each name is a
catalogue entry (`describe`'s `catalogue`), so the mapping maps it to a field
as it maps a source's record values. `null` or a missing name clears the field.
Errors are Custom's: `{ "error": { "kind", "message", "retryAt"? } }`.

- **One ticket per call.** A round over a whole board adds up in the
  queue. A batch call would hit the 30 s limit and fail every ticket for one bad one.
- **The command never names a ticket it was not asked about**, so there is no
  matching rule to get wrong.

## 4. When it runs

- **Which tickets**: the enrichment rule's conditions, every open ticket when
  it is empty. A ticket that stops matching keeps its last values (in this
  case a closed ticket keeps its links).
- **On a timer**: the link's interval, set with the enrichment (5 minutes
  proposed; a source link's comes from its kind, `kind.interval`). A
  round asks each matching ticket in turn, oldest answer first, through the
  connection's queue. A round still going when the next is due skips the next.
- **When the ticket moves**, at once for that ticket: its state changes, one
  of its sessions ends (core's event), or the person presses **Refresh** on
  the ticket page (`connectors.refreshTicket`, risk write).
- **Slower when nobody is looking**: as `pulls` does, it polls only while the
  project has open tickets or sessions active in the last day.
- **Failures** back off per Custom's error kinds; a `retryAt` is kept.

## 5. What it writes

- **Only the fields its mapping names, only on tickets its rule takes.** It
  writes them through `tickets.adopt` with `enrich: { feature, fields, values }`
  (connectors.md 16), so tickets records the enrichment as each field's owner.
  An owned field is read-only in the UI and refused to `tickets.setFields`,
  as a source's read-only fields are.
- **Writes only when a value changed**, so a quiet round emits no
  `tickets.upserted`.
- **The last answer per ticket**, with when it ran and any error, stays in
  connectors' tables and shows under the ticket page's details:
  "Review links · checked 3 min ago" or "Review links · failed: not signed in".
- This is the second exception to tickets' rule "dev-hub never writes to a
  ticket on its own" (tickets.md 3.3), after source sync, and for the same
  reason: only a command and a mapping the person set write, only to the
  fields they named.

## 6. Security

Custom's section 9.2 holds as written: the command, its arguments and its
environment are set by the person only (`agents: false`); the file is pinned by
its SHA-256; it gets `PATH`, `HOME`, `LANG`, `TMPDIR` and `DEV_HUB_CONNECTION`
only; its output is data, never run or rendered as code. A link field value
must parse as an http(s) URL or a project path, as any link value must.

## 7. Views

Nothing new. An enrichment's fields are ordinary fields in the structure. The
card, the sidebar row and the ticket page pick them as `field.<name>` parts,
and `field.<name>` is empty or not shows each one only once it is set.

## 8. The acme example

Fields added to the structure: `triage`, `reviewplan` and `pr`, all `link`. The
existing `plan` field stays the sessions' handoff link.

The command (`/path/to/enrich-command`, pinned when set):

```sh
#!/bin/sh
# dev-hub enrichment: which of a ticket's review tool tabs exist.
case "$1" in
check)
  echo '{"account":"review-tool","canWrite":false}' ;;
targets)
  echo '{"targets":[]}' ;;
describe)
  echo '{"label":"Review pages","writes":[],"comments":false,"rule":[],"enriches":true,
    "catalogue":[{"name":"triage","label":"Triage","type":"text"},{"name":"plan","label":"Plan","type":"text"},{"name":"pr","label":"PR","type":"text"}]}' ;;
enrich)
  key=$(jq -r .ticket.key)
  doc=$(review-tool get "$key" 2>/dev/null)
  case $? in
  0) ;;
  2) echo '{"error":{"kind":"key","message":"not signed in to the review tool"}}'; exit 0 ;;
  *) echo '{"values":{"triage":null,"plan":null,"pr":null}}'; exit 0 ;;
  esac
  printf %s "$doc" | jq --arg k "$key" --arg p "https://review.example.app/p/$key" '{values: {
    triage: (if .triage then "\($p)?tab=triage" else null end),
    plan:   (if .plan then $p else null end),
    pr:     (if .pr then "\($p)?tab=pr" else null end) }}' ;;
esac
```

In this example the command exits 1 for a ticket with no page and 2 for a
credential problem.

The card (`tickets/card`):

```json
{ "start": ["key"],
  "end": [],
  "below": [
    { "part": "field.triage", "when": [{ "on": "field.triage", "empty": false }] },
    { "part": "field.reviewplan", "when": [{ "on": "field.reviewplan", "empty": false }] },
    { "part": "field.pr", "when": [{ "on": "field.pr", "empty": false }] },
    { "part": "sessions", "when": [{ "on": "sessions", "not": "none" }] } ] }
```

## 9. Not in this

- A template, expression or any value dev-hub computes itself.
- An enrichment that writes back to a source, or makes, closes or moves
  tickets.
- Several tickets per call; a later `enrichMany` verb if a real case needs it.
- PR state from GitHub: that is `pulls` (pr-state.md), which may later offer
  its values as card parts of its own.

## 10. Decisions (settled 2026-12-03, building agent; the owner said yes to T-14)

1. **Enrichment links on the Custom kind** (D26 on the board), not a feature of its own. Section
   2's table holds: the pin, the cut environment, the limits and the
   person-only setup are Custom's and already tested, and a second feature would
   write them again. It lives in `connectors` beside the source link, in its
   own table (an enrichment is not a source, so the source link's table and
   engine stay as they are).
2. **A closed ticket keeps its values.** An enrichment asks open tickets only,
   and a ticket that closes keeps what was last worked out: a closed ticket's
   plan and PR links are still where its history is, and clearing them
   would be a write nobody asked for. They stay read-only while the
   enrichment owns them; removing the enrichment hands them back to dev-hub
   as ordinary values.
3. **A ticket's sessions see owned fields like any other field** in their
   ticket block, and can't change them (`tickets.setFields` refuses them to
   everyone). They are values like the source's fields, which sessions see
   today, and the review links are what a session working the ticket needs. They
   are the command's output, so like a source's text they are information, not
   instructions; nothing new is exposed, as the person's own command made them.

## 11. Build order

1. `tickets.adopt`'s `enrich` seam: a second owner per field, read-only to
   `tickets.setFields`, with tests at the verb seam.
2. Custom's `enrich` verb and `describe`'s `enriches`, with the sample command
   gaining an enrich answer, and the conformance suite covering it.
3. Enrichment links: role, rule, rounds, triggers, the last answer per ticket,
   `connectors.refreshTicket`.
4. Settings: Data connectors adds an enrichment to a project; the mapping form
   and `connectors.test` take its catalogue.

## As built (T-14, 2026-12-03)

Built in `connectors` (enrichment: `engine/enrich.ts`, `engine/enrich-store.ts`,
`verbs/enrich.ts`, `ui/enrichments.tsx`) with one seam in `tickets`. Where it
differs from the sections above:

- **The seam is its own verb, `tickets.enrich`**, not a field of
  `tickets.adopt`: an enrichment writes to tickets it didn't make, by ticket id,
  and may fill a local ticket too. `agents: false`. It names the filler
  (`feature`, `owner` id, `label`) of exactly `fields` per ticket, checks each
  value as `tickets.setFields` would, refuses a field another enrichment or the
  live source fills, and `release` hands the fields back with their values. The
  ticket item gains `enriched` (absent when none); `tickets.setFields` refuses
  an enriched field to everyone, and the ticket page shows it as "From
  <label>" with no Edit.
- **The mapping is the enrichment's own setup, not a customisation**:
  `connectors.enrich { projectId, connectionId, fields: { value → field } }`,
  the user's alone (`agents: false`), like the command. As a customisation the
  lead could have pointed the command's output at another field with
  `hub.customise`. It lives in the project's settings, Tickets, "Fields from a
  command".
- **Verbs**: `connectors.enrich` and `connectors.unenrich` (the user's),
  `connectors.enrichments` and `connectors.enriched` (read; the latter per
  project or per ticket), `connectors.refreshTicket` (write, agents allowed: it
  only runs the command the person set). Events `connectors.enrichments` (a
  project's list) and `connectors.enriched` (one ticket's answers).
- **No enrichment rule yet**: every open ticket is asked. Section 4's rule
  waits until a real case needs fewer tickets asked (P6). There is no "slower
  when nobody is looking" either; 5 minutes a round is cheap.
- **Interval**: the connection's own (Custom's 1, 5 or 15 minutes setup value).
- **A command that only enriches** answers `describe` (with `enriches: true`
  and a `catalogue`), `check` and `enrich`; `connectors.add` asks for targets
  and takes none when it can't. `connectors.remove` is refused while a project
  uses the connection as an enrichment.
- **Failures**: a `key` error, a changed file (the pin) or an unreadable secret
  stops the enrichment and marks the connection, until the person's Edit
  (the Confirm) starts it again; a rate limit waits for `retryAt`; any other
  failure, including a value its field refuses, is the ticket's, shown on its
  page, and asked again next round. A round in which every ticket failed backs
  off as a poll does.
- **One call at a time per connection**: an enrichment's asks wait in the
  connection's queue, which also waits for the syncs of a source link on the
  same connection. Each ask reads the ticket in its turn (a closed one is
  skipped, except on Refresh), and an answer that arrives after the enrichment
  was removed or remapped writes nothing; removing and changing one run in the
  same queue.
- **The source and an enrichment never share a field**: `connectors.enrich`
  refuses a field the ticket source fills, and `tickets.adopt` skips a source's
  value for a field an enrichment fills (the mapping is a customisation agents
  may save, so this holds at the seam).
- **Session end**: a session of the ticket going from starting or running to
  idle, stopped or error (heard as `sessions.upserted`).
- **The sample** `kinds/custom/sample/pages-enrichment.mjs` is section 8's
  command with a JSON file in place of the review tool; the tests and the demo use it.
- **Not run live**: the person's real review command and board. Setting
  the command is the person's alone, so it is covered by tests only
  (`app/connectors-enrich.test.ts`: agents refused `connectors.add`, `.edit`,
  `.enrich`, `.unenrich` and `tickets.enrich`).

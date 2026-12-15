# Provided fields: features add read-only ticket fields (spec)

T-17, asked for by the owner on 2026-12-03. Decisions in section 7; the seam
between features is ADR 0004.

## Goal

While a feature runs it can add read-only fields to every project's tickets,
beside the project's own structure. They work as any field does: the card, the
sidebar row, the ticket page, the Sidebar filter's rules and the card's
conditions all name them as `field.<name>`. Only the providing feature writes
them. Switching the feature off removes them from every view, and their stored
values return when it runs again.

`pulls` is the first provider. Its four fields replace the PR line it drew under
each ticket's card and sidebar row through the `tickets.card` outlet.

## 1. The words

- **Provided field**: a ticket field a running feature adds to every project's
  structure. Its name is the provider's name, a dot and its own name
  (`pulls.pr`), so it can't clash with a project's field (whose names have no
  dot) or another provider's. _Avoid_: plugin field, virtual field, computed
  field (it is stored, not computed by tickets).
- **Contribution** (core): what a running feature adds to another feature's
  customisation: records in one of its records fields, entries in its default.

## 2. The seam (core: contributions)

A manifest may list `contributes`, each naming another feature's
customisation (`feature`, `customisation`) and adding:

- `records`: per records field, records added after the document's own, while
  the contributor runs. They are not part of the document: the form never
  shows them and a save never stores them. Each record's key (the records
  field's `key`) must start with `<contributor>.`; one that doesn't, or doesn't
  fit the record's fields, is left out (and logged).
- `defaults`: per conditions field, entries added at the end of the default
  while the contributor runs. A project's saved document wins whole.

Core applies them in `hub.customisations` and `hub.customised`: a
customisation reading records from the target (the card reading the
structure's fields) offers the added names as parts and subjects, and the
target's item carries the records as `added` (each with the contributing
feature). A contribution to a feature that isn't running does nothing.

When features start or stop, the parts and subjects change without a
`hub.customised`, so the browser reloads the customisations it holds on
`hub.features`, and tickets re-reads every project's structure on
`hub.features` and sends the tickets that read differently (as it does for a
structure change).

## 3. Tickets: reading and writing provided fields

- The structure in force is the project's document plus the records added to
  its `fields` (`structureFrom(document, added)`); each added field carries its
  `provider`. Everything that reads the structure (the ticket item's `fields`,
  the views, the ticket block a session gets) sees provided fields as fields.
- Values are stored in the ticket's field values under their full name, so
  they stay while the provider is off (hidden, as a removed field's are) and
  return with it.
- **Writing: `tickets.provide`** (write, `agents: false`). Takes
  `{ projectId, tickets: [{ ticketId, values }] }` (up to 100). Refused unless
  the call comes from a feature's own context (its `start` hook or `on`
  handlers, core's `ctx.from`), and only for fields that feature provides.
  No transport sets `ctx.from`, so no person (UI, CLI) and no agent can call it
  successfully. Values are checked against the field's type. A ticket that
  reads as before emits nothing; it doesn't move `updatedAt` (a PR's checks
  finishing is not activity on the ticket).
- **Everyone else is refused**: `tickets.setFields` and `tickets.create`
  refuse a provided field, saying which feature provides it;
  `tickets.adopt` (a source's mapping) and `tickets.enrich` take only names
  without a dot, so their input refuses one. The ticket page shows it as
  "From <provider>" with no Edit.
- **Only tickets' own views name them.** Core adds contributed records only
  to a `fromRecords` that asks (`added: true`): tickets' card, row, page and
  sidebar filter do; connectors' Field mapping, which writes into fields,
  doesn't offer them, so no mapping can point a source's value at one.

## 4. pulls' fields

| Field | Type | Value |
| ----- | ---- | ----- |
| `pulls.pr` "PR" | link | The URL of the ticket's first PR (`pulls.forTicket`'s order) |
| `pulls.state` "PR state" | choice: open, draft, merged, closed | Its state |
| `pulls.checks` "Checks" | choice: passing, failing, pending, none | Its checks (`running` reads pending); empty until read |
| `pulls.review` "Review" | choice: approved, changes requested, waiting, none | Its review (`reviewRequested` reads waiting); approved once one reviewer's latest review approves and none asks for changes, whatever branch protection needs (T-69); empty until read |
| `pulls.status` "PR status" | choice: failing, waiting, ok | Checks and review in one word, the chip's colour (T-69): failing (a check fails or changes are asked), waiting (checks run or no approval yet), ok (checks pass or none, and approved); empty when merged, closed or not read |
| `pulls.attention` "PR needs you" | choice: review requested, changes requested, checks failing, ready to merge, none | Who must act for gh's account, the most urgent of all the ticket's PRs (T-46, `pr-attention.md` 2) |

A ticket with no PR has none of them. pulls writes a ticket's values whenever
its match or one of its PRs changes (the `pulls.matches` and `pulls.pr` it emits
anyway), and once for every ticket when it starts, so values left from before
are put right. It writes only what differs from the ticket item it holds.

pulls' default contributions to the card (and so the sidebar row, which
follows the card until a project sets its own). Since T-24 the default is one
item, the PR chip (`{ "part": "pulls.pr", "element": "chip", "when": [{ "on":
"field.pulls.pr", "empty": false }] }`, ticket-layouts.md 3); the fields stay
for conditions and for a project that places them. Before T-24 it was:

```json
{ "below": [
  { "part": "field.pulls.pr", "when": [{ "on": "field.pulls.pr", "empty": false }] },
  { "part": "field.pulls.checks", "when": [{ "on": "field.pulls.checks", "is": "failing" }], "tone": "danger" },
  { "part": "field.pulls.checks", "when": [{ "on": "field.pulls.checks", "is": "pending" }], "tone": "warning" } ] }
```

The `tickets.card` badge goes from pulls; the PR lines on the ticket page
(`tickets.ticket`) and the session marks stay.

## 5. Not in this

- Provided fields per project (a provider adds to every project's tickets).
- Writing provided values from a verb a person or agent calls
  (`pulls.refresh` only makes pulls read GitHub sooner).
- A provider other than pulls; enrichment stays as T-14 built it.

## 6. Tests

- core: contributions add records and default entries only while the
  contributor runs; a misnamed record is left out; the form's document never
  holds them; `ctx.from` is set only for a feature context's direct calls.
- tickets: provided fields appear in items, parts and subjects; `provide`
  refused to the user, an agent and another feature; `setFields`, `create`,
  `enrich` refuse them; values hide and return across a switch.
- pulls: values for each PR state, checks and review; written on match and PR
  changes; nothing written when unchanged.
- UI: the card and row draw provided fields; no `tickets.card` PR line.

## 7. Decisions (2026-12-03, building agent)

1. **Contributions in core, not a tickets registry.** Tickets keeping its own
   table of providers would need core changes anyway (parts and subjects come
   from customisation records), and would have to track which providers run.
   Core already knows that; a contribution counts exactly while its feature
   runs.
2. **Ownership by namespace, not by record.** T-14's `enriched` records an
   owner per ticket because an enrichment is set per project. A provided
   field's owner is in its name, so nothing is recorded per ticket, and no
   switch leaves an owner behind.
3. **`ctx.from`, not an input field.** `tickets.enrich` trusts a `feature`
   input, which the person could fake from the CLI. A provider is identified
   by core from the context it handed the feature, which no transport can set.
4. **No PR mark of pulls' own on cards.** The defaults above keep today's look
   (a PR link, and the checks when they fail or run) while pulls runs; a
   project's saved card wins.

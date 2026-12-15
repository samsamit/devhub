---
status: accepted for T-66, 2026-12-14 (approved by the person with the T-66 plan)
---

# A `tree` kind in the customisation vocabulary

Liquid UI (P8) documents are objects of a fixed set of kinds
(`core/customisation.ts`; widening it is a board decision). The ticket board
needs nested containers: rows and columns that hold either more containers or
the cards of the tickets one rule takes (T-66). No existing kind holds a
nested value, and a records list can't say "a node holds nodes".

## Decision

Add one generic kind, `tree`: a list of nodes that may hold `children`.

- A node with a `children` list is a **branch**: the schema's common
  `fields` plus its `branch` fields. Any other node is a **leaf**: `fields`
  plus `leaf` fields, and no `children` key. The same name may be in `branch`
  and `leaf` with different kinds, but not as a pick. Every field is
  required and keys are exact, as in records.
- `depth` (levels, checked as each node is entered, before going deeper),
  `max` (nodes in all) and a 64 KiB document keep trees small; `key`, when
  set, is unique among siblings when not empty; `add` lists whole nodes the
  form offers, checked against the schema when the feature registers.
- Picks inside nodes are named `<field>.<nodeField>`, like a records field's
  `<field>.<key>`. Stale names on read and refusal on write work as in records.
- Problems name the path twice: `containers[1].children[0].tone: …` for the
  form to put in words, and `(in containers › Other › 2nd entry (no
  name))` for people and agents.
  The schema's optional `noun` (default "entry") is the word for a node
  without a name.
- A `rules` field may carry `always` and `never` labels, the words a form
  uses for `[[]]` and `[]`. Display only.
- Display-only hints for the form, all optional: an enum's `valueLabels`
  (what to call its values), the tree's `unnamed` (what the outline calls a
  node without a name), `lastTakesRest` (an added node stays before a last
  sibling whose first rules field is `[[]]`; moves go where asked) and, on a
  node field, `disabledWhile: { field, is, why? }` (the input is off while
  another field of the node holds one of the values). The board's tree uses
  them for "Side by side" and "Stacked", "No header", its catch-all list and
  Descending while Sort is the board's.
- The draft check in the generic form counts bytes, so a document over the
  cap is reported before Save.

The kind names nothing of the board: any feature may use it.

## Consequences

- Hard to reverse: stored documents and agents' calls rely on the node shape
  and on the pick path scheme; a change needs an `upgrade` or `reshape`.
- Core's form and every customisation reader must handle the kind: the
  generic tree editor (`web/src/shell/TreeEditor.tsx`) edits it, and documents
  stay editable through `hub.customise` too. `outline` names the node fields
  the editor shows as chips on a node's line; a node without a name shows them
  as its summary.
- The board keeps the earlier shape readable through `reshape` (tickets'
  `migrate`). A later one-time rewrite of stored board rows (keeping the old
  JSON) lets `Legacy`, `migrate` and the frozen fixture be deleted.
- Features keep the meaning of a node (how tickets reach a leaf, what a
  branch lays out); core checks only shape, limits and names.
- No contributions (ADR 0004) into a tree.

## Alternatives considered

- **A flat list with parent ids.** Moves are easy, but the shape can hide
  cycles and orphans, and the lead can't read or write it as one nested
  value.
- **A board-only kind in tickets.** Core's form could not edit it, against P8.

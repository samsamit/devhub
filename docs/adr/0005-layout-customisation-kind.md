---
status: accepted 2026-12-03 (T-19), with the ticket layouts plan agreed with the person
---

# A `layout` customisation kind, and a registration's `reshape`

Liquid UI (P8) lets a project shape a feature's views as data that core's one
generic form edits. Until T-19 a view's places were fixed by the feature:
`conditions` fields, one per slot (the ticket card's start, end and below).
The person wants to choose the row an item sits on, its alignment, the
element that draws it and that element's options, for the card and the
sidebar row alike, and the plan asks for a kind every feature can reuse.

This is hard to reverse: stored documents in every project take the new
shape, the lead writes them through `hub.customise`, and features will build
views on the kind.

## Decision

1. **Core gains a `layout` kind** (`core/customisation.ts`): a list of rows,
   each with `left`, `center` and `right` lists of items and an optional
   `when`; an item names a part, an element (`text`, `badge`, `chip`, `dot`,
   `icon`, `link`) and that element's options (size, weight, tone, style,
   mono, label, lines), plus `when` and `priority`. Which options an element
   supports is fixed in core. The registration declares, as data, the part
   required exactly once (`title`) and the elements each part, or each type
   of part read from records, may use. Tones are core's semantic tokens plus
   `auto` and `muted`, never free colours; there are no templates,
   expressions or free CSS (the board's Not planned list).
2. **Core's generic form gets one layout editor** for every `layout` field,
   offering only what the kind allows: the elements a part may use, the
   options its element supports, the title exactly once.
3. **A registration may declare `reshape`**, a pure function reading a stored
   document in an older shape as the current one, run before `upgrade` when a
   stored document is read. T-13's per-field `upgrade` map can't turn the old
   `{ start, end, below }` into `{ rows }`. The function must return a current
   document unchanged; the registration check runs it on the default. Rows in
   the table are never rewritten.

## Consequences

- Old card and row documents read as layouts that draw exactly as before;
  the stored rows change only when the person or the lead saves.
- A feature drawing a `layout` field draws it itself (tickets'
  `TicketLayout`); core evaluates which rows and items show (`shownLayout`).
- Widening the element or option vocabulary is a change to core, as for
  every kind.

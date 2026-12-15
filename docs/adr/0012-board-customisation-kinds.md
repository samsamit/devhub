---
status: accepted 2026-12-11 (T-51), decided by the builder for the person to review
---

# Rules inside records, `tone` and `number` kinds, `only`, and `presets`

The person asked for a board per project whose columns and rows each take
tickets by rules, with a colour, a WIP limit and a sort of their own, edited
in Settings with an intuitive editor: drag to reorder, the sidebar filter's
rule builder, colour swatches, presets, inline errors (T-51). P8 says a
feature never builds a settings editor of its own, and core's vocabulary
held records of flat values only, with no number and no colour.

This is hard to reverse: stored documents take the shapes, the lead writes
them through `hub.customise`, and every feature may use them.

## Decision

1. **A records field may hold a `rules` field** (`RecordField`), checked as
   a top-level filter, its gone names stale on read like any rule's. Core's
   form draws records holding a rule as cards (flat values, then the rule
   builder), reordered by dragging a handle or by arrows. Contributed
   records (ADR 0004) stay flat: one holding a rule never fits.
2. **Two flat kinds:** `tone` (`""`, core's six status tones, or `accent`,
   the theme's `--primary`), drawn as named swatches, and `number`
   (`min`, `max`, whole numbers).
3. **`only: { field, is }` on a top-level field:** the form shows it only
   while that other field holds one of those values. While hidden, its
   names are checked as on read (stale, not refused), even on an agent's
   write, so a field the person can't see never blocks a save.
4. **A registration's `presets: { verb }`:** a read verb of the same
   feature answering `{ presets: [{ name, label, description, document }] }`
   for a project. The form's Presets menu starts the draft from one, asking
   first when there is a draft.
5. **The form checks the draft as it is edited** with core's own
   `checkDocument` (write mode) and words the path for people ("Columns 2
   (Review), rule 1, condition 1: …"), on the record's card and above Save,
   which waits until it fits.
6. A feature's preview shows above the fields for a customisation with no
   conditions or layout field.

## Consequences

- `tickets/board` is the first user; any feature can now offer ordered,
  rule-based sections (lanes, groups, alerts) without its own editor.
- The schema vocabulary is still fixed and data only: no expressions, no
  free colours or CSS.
- Not done: core doesn't check that a `try` or `presets` verb is a read
  verb (the registration check knows verb names, not their risk).

## Note (T-66)

The board became a tree (ADR 0017) and stopped using these kinds: its
`columns`, `lanes` and group fields are gone. No feature used `only` or a
`rules` field inside a records field any more, so they were removed from core
(P2): `only`, the record cards with a rule builder, and the records check of a
rules field. `rules` stays a top-level kind and a field of a tree's nodes.
`tone`, `number` and `presets` stay.

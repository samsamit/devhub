---
status: accepted by the lead for T-26, 2026-12-04, for the owner to review
---

# Attached context travels as a tagged block in the message text

The person attaches dev-hub items (tickets, sessions, rooms, pages) to a chat
message (T-26, `docs/specs/context-picker.md`). Where that context lives is
hard to reverse: every transcript written from now on carries it.

## Decision

- The context is plain text appended to the message: one
  `<context source="dev-hub" note="…">` block of `<item kind id link mode
  title>` elements. Claude Code's own transcript stays the only record (P1);
  dev-hub stores nothing beside it. The chat UI recognises the block and shows
  chips in its place.
- Core owns the block's format (`core/context-block.ts`) and one verb,
  `hub.context`, the person's alone, which runs each kind's provider. A
  feature registers a provider per kind it owns in its manifest (`context`)
  and a picker entry in its UI (`defineFeatureUi({ context })`). No feature
  names another (D8).
- Files are not providers: a picked file is Claude Code's own `@path`.

## Why not a structured field on `sessions.send`

Sending items as structured input would make the sessions feature, rooms and
every future composer resolve them, and the transcript would still need text
for Claude. Composing in one core verb before the send keeps every composer
the same and keeps the sending verbs unchanged.

## Consequences

- An agent can write a lookalike block; it shows as that agent's message, so
  the chips never pass for the person's.
- Changing the block's format later leaves old transcripts in the old one;
  `splitContext` must keep reading it.

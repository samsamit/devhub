---
status: accepted by the lead for T-28, 2026-12-04, for the owner to review
---

# Pinned context, the `changes` mode, and section boxes measured by dev-hub's frame script

T-28 (`docs/specs/page-context.md`) keeps a page linked to a chat in that
chat's context and lets the person pick a section of a page. Two core rules
change: what a context item can be (ADR 0007), and what dev-hub's script in a
page's frame does (ADR 0003).

## Decision

1. **Pinned context is a context kind's, shown by core.** A `ContextKind`
   in the browser may offer `pinned: { subscribe, get(chat), pin, unpin }`.
   A composer passes its chat (`{ kind: "session" | "room", id }`) to
   `useContextDraft`, which shows the kind's items for that chat as pinned
   chips and sends them with every message. Core knows chats, not pages (D8).
2. **A fourth mode, `changes`**: what changed since this chat last got the
   item. `hub.context` gains `chat` and `sending`, passed to providers; a
   provider may record what a chat got only on a `sending` read. The record
   lives with the feature that owns the item (pages keeps it beside the
   link). Old transcripts keep the three earlier modes; `splitContext` reads
   all four.
3. **Section boxes come from dev-hub's own nonced script** in the frame,
   which now also reports the box of each element dev-hub stamped with
   `data-dh-section`. The view draws the pick targets itself, over the frame
   and outside it. The sandbox, the CSP, the nonce and the message checks are
   unchanged; the stored HTML stays as written (the stamps are added when the
   page is drawn, by a scanner shared with the server).

## Why

- A pin as a kind's offer keeps every composer the same and lets another
  feature pin its items later without a core change.
- `changes` keeps a long page from being resent every turn; recording only on
  a sending read keeps sizing a chip free of side effects.
- Measuring in the frame is the only way to box what the person sees without
  page code: the frame's origin is opaque, so the view can't read its layout.
  dev-hub's script already runs there with the nonce; page markup still runs
  nothing.

## Rejected

- **An outline beside the page only**: safe, but the person can't click the
  chart they see.
- **Anchors written into the stored HTML on save**: agents' `edits` find the
  text they wrote; stamped tags would stop matching.
- **Clicks inside the frame**: dev-hub's script would have to report what was
  clicked under page CSS the page controls, and it would turn the frame into
  an input surface. Boxes drawn outside keep every click in dev-hub's DOM.

## Consequences

- A page's CSS can stack an element over another, so a box can cover a
  different drawing than its section; the chip's title says what goes.
- A failed send after a sending read leaves the record ahead: the next
  Changes can miss that diff (it still gives the revision).

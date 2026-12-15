---
status: accepted by the person for T-33, 2026-12-07
---

# The appearance is a typed token catalogue, open to agents

dev-hub's look was fixed in `core/ui/theme.css`. T-33 lets the person and
agents change it while dev-hub runs (D27, `docs/specs/appearance.md`). What
an appearance may hold is hard to reverse: stored documents, exported themes
and agents' habits all rely on the token names and value kinds. Widening the
catalogue later is easy; narrowing it, or opening it to free CSS, breaks
themes people have and lets agent text into the app's stylesheet.

## Decision

- An appearance is a document over a **fixed catalogue** of tokens, each with
  a kind (colour, length, enum, font) and a range. The schema is strict:
  unknown names are refused. The catalogue lives in `core/appearance/` and a
  test keeps it equal to `core/ui/theme.css`, which stays the one source of
  defaults.
- **No value text reaches CSS.** A colour in any accepted format (oklch,
  oklab, hex, rgb, hsl, alpha allowed) is parsed to numbers and stored and
  written as `oklch(L C H / A)`. Enums map to fixed strings. An installed
  font's family must match a narrow name pattern and dev-hub quotes it and
  adds the fallback stack. There are no selectors, no free CSS and no URLs.
- **Seeds derive the rest**; an explicit value pins a token, and `null`
  unpins it. The Neutral preset resolves to today's theme.css.
- **Agents may set it.** `hub.setAppearance` and `hub.undoAppearance` are
  `risk: "write"` without `agents: false`. Guards: an agent's change is
  refused when a text pair falls below WCAG AA (4.5:1; 3:1 for the ring);
  every change is a revision with its author, and every window shows an
  agent's change with Undo.
- **One appearance per instance**, stored in core's `hub_appearance` tables,
  pushed as `hub.appearance` (D13), and served as `/api/appearance.css` so the
  first paint is themed.

## Consequences

- Adding a token is a catalogue entry plus a theme.css variable; removing one
  needs a document migration.
- Pages (ADR 0003) get the resolved values through the parent, never DOM text,
  so the frame's `safeValue` stays strict.
- A prompt-injected agent can change the look, but not make it unreadable, and
  the person can undo it in one step.

---
name: dev-hub-ui
description: "Builds dev-hub UI from core/ui's shadcn components and tokens (D14). Use for any UI work: a screen, a component, styling, or files in web/ or a feature's ui/ folder."
---

# dev-hub UI

dev-hub's UI kit is `@dev-hub/core/ui` (`core/ui/index.ts`): stock shadcn
components, the tokens in `core/ui/theme.css`, and at most 11 custom pieces.
Features compose these; they never fork them. guild's audit failures were
custom pieces copied many ways.

## 1. Look up every element

For each element the screen needs, in this order:

1. **Already in the kit**: the exports of `core/ui/index.ts`, and
   `core/ui/custom/inventory.json` for the custom pieces.
2. **In the shadcn registry**: search with the `shadcn` skill or
   `pnpm dlx shadcn@4.23.0 search <query>`, and read usage with
   `pnpm dlx shadcn@4.23.0 docs <component>`. Compose several (a settings page is Tabs + Card +
   form controls). shadcn's chat and AI components serve the session view.
3. **Add it**: `node core/ui/add.ts <name...>` (the only way components enter
   `core/ui/components/`), then export it from `core/ui/index.ts`.
4. **Nothing fits**: propose a custom piece to the user: its name, which
   shadcn components you checked, and why they fall short. The board expects
   these: StatusBadge, RowActions, PageHeader, ListRow, DiffView,
   PermissionPrompt, EmptyState, SessionTreeItem. On a yes, add
   `core/ui/custom/<Name>.tsx` and its one-line reason in `inventory.json`
   (`inventory.test.ts` enforces the list and the cap of 11).

Done when every element of the screen is an export of `@dev-hub/core/ui` or
a proposal waiting on the user.

## 2. Build to the rules

The design system is written down in `DESIGN.md`; read it before styling.

Lint enforces the first three (`dev-hub/ui-from-core`,
`dev-hub/token-classes`), in `features/` and `web/`:

1. Feature UI imports components from `@dev-hub/core/ui` only, and uses its
   `Button`, `Input`, `Dialog`, `Table` and so on for interactive elements.
2. Colours come from semantic tokens: `bg-primary`, `text-muted-foreground`,
   `border-border`, and the status tones `text-status-<tone>` on
   `bg-status-<tone>-soft`, with tones `success`, `warning`, `danger`, `info`,
   `waiting`, `neutral` (contrast checked by `core/ui/tokens.test.ts`).
3. Sizes come from Tailwind's scale; light and dark come from the theme
   variables alone.

Layout rules, each from a real guild defect:

4. Long text (paths, branch names, titles) truncates in one line
   (`truncate` with `min-w-0` on its flex parent) and shows in full on hover.
5. Status shows as a label plus a status tone; colour is never its only
   signal.
6. Page headers wrap: at ~420px the title and its actions stack and every
   action stays reachable.
7. Destructive actions take two steps: a confirming `AlertDialog`, or undo.
   A Needs you card that is itself the question, names what is lost and pins
   it (ADR 0018) counts as the confirmation.
8. Every screen shows its loading, empty and error states: a skeleton, an
   empty state naming the next action, an error with its message and a retry.
9. A view scrolls in one place (T-36): its root fills the pane's box
   (`h-full`/`size-full`, `min-h-0` down each flex column) and one element
   of it has `overflow-y-auto`; fixed rows (tabs, a composer) sit outside
   it. Regions side by side may each scroll (board columns), but nothing
   scrolls inside a scroller except a `max-h-*` code block or a text field.
   The pane frame never scrolls down, so a view without its own scroller is
   cut off. `pnpm shots` fails on a nested scroller (`DESIGN.md` Layout).

The list is capped at 10 rules; adding one means removing one.

Done when `pnpm exec vp check` is green and each screen meets rules 4–9.

### Shown directly vs. on hover

- **Direct:** what the user acts on or scans for: titles, status that needs
  them (needs you, running, error), the active session's model, a compact
  context meter, an account warning in the sidebar (the account itself is a
  Settings page), short relative times.
- **Tooltip:** detail looked up now and then: full paths, exact timestamps,
  token counts behind a meter, plan and organization, Claude session ids,
  agent types, cost estimates, icon-button labels.
- **Never only in a tooltip:** anything needed to decide (a permission's
  details, an error message). Touch has no hover.

### Row actions

Rows with actions get a shadcn `ContextMenu` (right-click) and the same
actions in a `DropdownMenu` behind a "…" button shown on hover and focus, so
they stay reachable by keyboard and touch. One action list per row type feeds
both menus.

## 3. Wire live data

Data comes through verbs and the per-item store: `live-data-ui`.

## 4. Quality passes (when layout or type needs work)

Use impeccable's calm commands (`.claude/skills/impeccable`): `layout` for
spacing and hierarchy, `typeset` for type, `distill` to strip clutter, and
`harden`, `adapt`, `clarify` for edge cases, small screens and copy. Run
`polish` sparingly. These are the commands dev-hub uses: the others either
push bold aesthetics or spawn impeccable subagents dev-hub did not install,
and live mode stays off (`IMPECCABLE_LIVE_COPY_AGENT=off`).

dev-hub is a dense tool (impeccable's Operate mode): scanability and
consistency come before expression.

## 5. Check

Before calling the change done, run `ui-check`.

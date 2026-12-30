---
name: dev-hub
description: The one app a developer opens to work with Claude across all their projects.
colors:
  background: "oklch(1 0 0)"
  foreground: "oklch(0.145 0 0)"
  primary: "oklch(0.205 0 0)"
  primary-foreground: "oklch(0.985 0 0)"
  muted: "oklch(0.97 0 0)"
  muted-foreground: "oklch(0.556 0 0)"
  border: "oklch(0.922 0 0)"
  ring: "oklch(0.708 0 0)"
  sidebar: "oklch(0.985 0 0)"
  destructive: "oklch(0.577 0.245 27.325)"
  status-success: "oklch(0.5 0.13 150)"
  status-success-soft: "oklch(0.96 0.03 150)"
  status-warning: "oklch(0.52 0.12 70)"
  status-warning-soft: "oklch(0.96 0.04 85)"
  status-danger: "oklch(0.52 0.19 27)"
  status-danger-soft: "oklch(0.96 0.03 27)"
  status-info: "oklch(0.5 0.14 250)"
  status-info-soft: "oklch(0.96 0.03 250)"
  status-waiting: "oklch(0.5 0.16 300)"
  status-waiting-soft: "oklch(0.96 0.03 300)"
  status-neutral: "oklch(0.5 0 0)"
  status-neutral-soft: "oklch(0.96 0 0)"
typography:
  title:
    fontFamily: "ui-sans-serif, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 500
  body:
    fontFamily: "ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    lineHeight: 1.43
  label:
    fontFamily: "ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.75rem"
  code:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: "0.75rem"
rounded:
  sm: "6px"
  md: "8px"
  lg: "10px"
  xl: "14px"
spacing:
  "1": "4px"
  "2": "8px"
  "3": "12px"
  "4": "16px"
  "6": "24px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    rounded: "{rounded.md}"
  status-badge-waiting:
    backgroundColor: "{colors.status-waiting-soft}"
    textColor: "{colors.status-waiting}"
---

# Design System: dev-hub

Recorded from the code as built. The tokens live in
`core/ui/theme.css`; this file describes them and never overrides them. The
`dev-hub-ui` skill holds the rules agents build to.

## Overview

**Creative North Star: "The quiet workbench"**

dev-hub is a working tool open all day beside the editor (impeccable's
Operate mode). It is stock shadcn on a neutral grey scale with no brand hue:
the only colour on screen is status, so a session that needs you, runs or
failed stands out at a glance. Dense, calm, consistent; expression lives in
precise details, not decoration.

**Key Characteristics:**

- Neutral greys, one primary (near-black in light, near-white in dark).
- Six status tones, each a text colour on a soft fill, always with a label.
- Small type (14px body, 12px labels), tight 4px-step spacing.
- Flat surfaces separated by borders, not shadows (the board's cards have a small one).
- Light and dark from the same variables, in the person's mode (Settings →
  Appearance: system by default, or light or dark).
- The person, or an agent, may change the tokens (docs/specs/appearance.md,
  D27). The defaults here are the Neutral preset, theme.css itself. Build
  screens on the semantic tokens and Tailwind's scale, so they follow any
  appearance: diffs on `bg-diff-*`, charts on `chart-1…5`, code on the
  highlighter's `--code-*`.

## Colors

Semantic tokens only: `bg-background`, `text-foreground`, `bg-muted`,
`text-muted-foreground`, `border-border`, `bg-primary`, `bg-sidebar` and so
on. Screens never use raw colours, arbitrary values or `dark:` classes (lint:
`dev-hub/token-classes`).

Status tones (`text-status-<tone>` on `bg-status-<tone>-soft`), contrast
checked by `core/ui/tokens.test.ts`:

| Tone      | Means                                                                    |
| --------- | ------------------------------------------------------------------------ |
| `waiting` | needs you: a permission prompt, a question, a room stopped for your word |
| `info`    | running, in progress                                                     |
| `success` | done, passed                                                             |
| `warning` | a caution, not blocking: an API key billed, a looser permission mode     |
| `danger`  | failed, error                                                            |
| `neutral` | idle, stopped, no state                                                  |

`destructive` is for destructive buttons only, not status.

## Typography

The system sans stack (Tailwind's default) for UI; the mono stack for paths,
commands, code and ids. Sizes: `text-sm` (14px) for body and rows, `text-xs`
(12px) for secondary lines, labels and meta, `text-base` for pane titles. Weight
500 for titles and names; no display sizes anywhere. Text read at length on a
page of its own (a ticket's description and comments) is the exception: 16px
on 28px lines (`Markdown`'s `reading`), as wide as its column (T-88), under a
`text-xl` semibold page title. A page in a wide pane stands in `PAGE_COLUMN`.

Every centred column (the chat, a page, a tab's content, a form) is one width,
`max-w-content` (`--container-content` in `core/ui/theme.css`, 60rem; T-80);
code side by side takes `max-w-content-wide`. No view sets a `max-w-*` of its
own on a centred column (`tests/architecture.test.ts` catches one on an
`mx-auto` class string). A page's header,
tab bar and similar bars stand left, their rows at most `max-w-content-wide`
so actions stay near the content on a very wide pane: only the content below
them is centred.

## Layout

The shell (D15, `web/src/App.tsx`):

- **Left panel**: resizable (min 200px, max 40%) and collapsible, with the
  app name and Settings gear on top. First a top area without headers, in a
  fixed order: the search field (compact, with its `/` key cap), one New
  button (a menu of what the running features can make, or that one thing
  directly, with its shortcut), Needs you with its count while something
  waits, the lead's chat when the lead is on (its status beside
  the name; a line under it only while its wakes are paused or held), and
  last an account warning (an API key billed, no sign-in, a limit reached)
  only when there is one. Every row there and at the panel's foot is the
  kit's `SidebarButton`: full width, 28px, a 16px icon column under the
  tree's chevrons, the label after it, a trailing count or status; New
  alone is outlined, as the one thing to start. Then the feature sidebar sections with their
  headers (tickets, rooms, sessions grouped by project), which scroll on
  their own so every section header stays in view; a section lists its items
  and has no "New …" row. The entry for the view shown is marked like a
  selected row. The panel holds what is worked in; what is managed sits in
  Settings, the harness (skills, agents and rules) among it.
- **Center pane** and **right pane** (collapsible): one view each, with a
  header of title and pane actions. Both keep their content at least 420px
  wide (`PANE_MIN_WIDTH`, the phone width every view is checked at): the
  panels stop there, and a window too small for both scrolls the content
  sideways. Any view can move
  between them; Claude opens views on the right.
- **One scroller per view** (T-36): the pane frame scrolls sideways only,
  never down. It hands each view a box of exactly the pane's height
  (`data-pane-view`: `relative h-full overflow-y-clip`), and the view fills
  it (`h-full` or `size-full`, `min-h-0` down every flex column) and scrolls
  in one element of its own (`overflow-y-auto` on the region that grows, its
  fixed rows outside it). Regions side by side may each scroll (the board's
  columns, a list beside its detail); a scroller never sits inside another,
  except a piece of content capped well below the pane (`max-h-80` code, a
  diff), a sticky region beside the content that scrolls only when it is
  taller than the pane (a PR's file tree, T-72), or a text field. A view
  with no scroller of its own is cut off at the pane's foot. `pnpm shots` measures this in every pane and dialog with
  classic scrollbars drawn, as Firefox draws them.
- **Below `md`** (~420px phones): the left panel becomes a sheet behind a menu
  button and the right pane covers the center, with a "Hide right pane"
  button to uncover it.
- **Back and Forward** (T-76, `docs/specs/pane-history.md`): every pane has
  its own history, and its header the buttons for it. The keys and the
  browser's Back act on the focused pane, the one last clicked or focused:
  with both panes on screen its header has a 2px grey line at its foot and
  the other's title is muted.
- **Dialogs** (T-110): every dialog stays inside the window, at most its
  height less 1rem on each side, and scrolls itself when its content is
  longer (`DialogContent` and `AlertDialogContent` hold the rule). A dialog
  that keeps a header or footer in place passes `flex flex-col
  overflow-hidden` and scrolls one region inside, never two. It never
  scrolls sideways (T-121): a long line wraps (`wrap-anywhere` for names,
  paths and values), truncates, or scrolls in a box of its own (a diff),
  and the footer's buttons stay at the dialog's foot while the rest scrolls.
  `pnpm shots` lists a dialog wider than its box.
- **Settings** (`web/src/shell/Settings.tsx`): one floating page, the same
  size on every page: the window less 1rem on each side (1.5rem from `lg`),
  at most 96rem by 72rem. Its page area is a container: a page lays
  itself out by its own width (`@md:`, `@3xl:`…), never the window's
  breakpoints, which Settings' list shares; Project settings shows its parts
  beside the part only when the page is wide enough, else one level at a
  time as on a phone. A navigation column lists the pages in labelled groups (General,
  Work, Agents); the chosen page shows beside it under its title and one
  line, and only its content scrolls. The shell has Features, Projects and
  Agents; features add pages through `defineFeatureUi({ settings })`. An
  entry with an arrow out (Harness) is a working view too large for the
  page: choosing it closes Settings and opens the view in the center. On a
  phone it fills the screen: the navigation first, then the page with a back
  arrow.

Features plug in through `defineFeatureUi` and move views with `openView`,
`moveView` and `closeView`. Spacing follows Tailwind's 4px scale, mostly
`gap-1`–`gap-3`, `px-2`, `p-4`.

## Elevation & Depth

Flat. Panes and rows separate by `border-border` lines and the `bg-sidebar`
tint, cards by their border and `bg-card`. Shadows appear only on floating layers (menus, popovers,
dialogs, the command palette) from the stock shadcn components, and as
`shadow-sm` on the board's ticket cards, which are picked up and moved. Cards
sit on `bg-background`, never on `bg-sidebar`: a dark theme gives `card` and
`sidebar` the same colour.

## Shapes

One radius token, `--radius` (0.625rem by default, set in Settings →
Appearance), with `rounded-sm` to `rounded-xl` derived from it. Lucide icons at 16px in rows and buttons.

## Components

From `@dev-hub/core/ui` only (`core/ui/index.ts`): stock shadcn components
added through `node core/ui/add.ts <name>`, including the chat pieces
(`Message`, `Bubble`, `Trace`, `CodeBlock`, `Questionnaire`) for the session
view, plus capped custom pieces in `core/ui/custom/inventory.json` (cap 11;
listed with their reasons there). Features compose these and never fork them;
a new custom piece is a proposal naming the shadcn components checked.

- **Rows** (sessions, projects, files): one line, the name truncated with the
  full text on hover, a status icon plus label, actions in a `ContextMenu`
  and the same list behind a "…" `DropdownMenu`.
- **Status**: a label in its tone ("Needs you", "Running", "Error"), never
  colour alone. The one wordless mark is unread: a filled `status-info` dot on
  session and ticket rows, named on hover and in the row's screen-reader text.
- **States**: every view shows a `Skeleton` while loading, an `Empty` naming
  the next action, and an `Alert` with the message and a retry on error.
- **Destructive actions**: an `AlertDialog` to confirm, or undo; a Needs you card
  that asks the question, names what is lost and pins it counts as the confirmation.

## Do's and Don'ts

Do:

- Show directly what the user acts on or scans for (titles, status that needs
  them, the active model, the account); put lookup detail (full paths, exact
  times, ids, token counts) in tooltips; never put a decision only in a
  tooltip.
- Keep every action reachable by keyboard and at 420px.
- Use impeccable's calm commands (`layout`, `typeset`, `distill`, `harden`,
  `adapt`, `clarify`, sparing `polish`).

Don't:

- Rebuild guild's snapshot UI: one big state refetched and re-rendered on
  every change. Each component subscribes to its own item (D13).
- Run audit cycles: guild's audits produced 91 findings and more plans. One
  pass, then a list for the person.
- Add brand colour, gradients, decorative illustration, display type or
  motion for its own sake; the bold impeccable commands (`bolder`, `delight`,
  `overdrive`, `colorize`) are not used.
- Copy a custom piece into a feature, or add a theme editor or design linter
  (not planned).

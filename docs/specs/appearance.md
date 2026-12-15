# Appearance: theme tokens in Settings, settable by agents, applied live (spec)

**Status:** decided 2026-12-07 (T-33). The person approved revision 2 of
the plan and answered every open call as recommended (section 12). Board:
D27. ADR: `docs/adr/0010-appearance-tokens.md`. Built 2026-12-11 in eight
slices (section 10); "As built" at the end lists where it differs.

## 1. Today

- `core/ui/theme.css` holds stock shadcn neutral tokens plus six status tones:
  `--radius` and 30 colours in `:root`, the same 30 in `.dark`, plus 12 status
  tokens per mode. `@theme inline` maps them to Tailwind's `--color-*` and
  `--radius-sm…xl`. shadcn's `--chart-1…5` are not defined.
- Fonts, spacing, shadows and text size are Tailwind's defaults (`--font-sans`,
  `--font-mono`, `--spacing: 0.25rem`, `--shadow-*`, 16px root).
- Code highlighting (`core/ui/lib/highlighter.tsx`) uses shiki's fixed
  `github-light` and `github-dark` themes. Diffs (DiffView, PatchView) use the
  status success and danger tones.
- Hover and active shades are opacity classes on the token
  (`hover:bg-primary/80`, `ring-ring/50`, `ring-destructive/20`), so they
  already follow a token and need no token of their own.
- Light/dark follows `prefers-color-scheme` only (`web/src/main.tsx`).
- Pages (ADR 0003) read 22 colour tokens via `getComputedStyle` into the
  frame's `:root` through `safeValue`, and redraw when `.dark` changes. Their
  radius and fonts are fixed. The frame's CSP allows `font-src data:` only.
- `core/ui/tokens.test.ts` checks status contrast (WCAG AA) from theme.css.
- Settings pattern: a SQLite row, a read verb, a set verb emitting an event,
  and a live client store.

## 2. The token catalogue

Every token has a kind, a range and a default (theme.css, which stays the one
source; a test keeps the catalogue and theme.css equal). **Basic** tokens show
first in Settings; **advanced** ones sit in the folded "All tokens" section,
grouped and searchable. Every colour is per mode (light, dark). "Seed" marks
the tokens that drive derived ones (section 3).

### Colours (all settable)

| Group | Tokens | Today (light / dark) | Level |
| --- | --- | --- | --- |
| Accent | `primary` (seed), `primary-foreground`, `ring` | 0.205 / 0.922 grey; ring 0.708 / 0.556 | basic: primary; advanced: the rest |
| Surfaces | `background` (seed), `foreground` (seed), `card`, `card-foreground`, `popover`, `popover-foreground` | white / 0.145; card 1 / 0.205 | basic: background, foreground |
| Quiet | `secondary`, `secondary-foreground`, `muted`, `muted-foreground`, `accent`, `accent-foreground` | 0.97 / 0.269; muted text 0.556 / 0.708 | advanced |
| Lines | `border`, `input` | 0.922 / white 10%, 15% | advanced |
| Danger | `destructive` (seed) | red 27° | advanced |
| Sidebar | `sidebar` (seed), `sidebar-foreground`, `sidebar-primary`, `sidebar-primary-foreground`, `sidebar-accent`, `sidebar-accent-foreground`, `sidebar-border`, `sidebar-ring` | 0.985 / 0.205; dark sidebar-primary blue 264° | basic: sidebar; advanced: the rest |
| Status | `status-<tone>` (seed per tone), `status-<tone>-soft`, tones success, warning, danger, info, waiting, neutral | theme.css | advanced |
| Charts (new) | `chart-1` … `chart-5` | shadcn's defaults | advanced |
| Diff (new) | `diff-added`, `diff-added-foreground`, `diff-removed`, `diff-removed-foreground` | from status success and danger | advanced |
| Code syntax (new) | `code-background`, `code-foreground`, `code-keyword`, `code-string`, `code-comment`, `code-function`, `code-constant`, `code-number`, `code-parameter`, `code-punctuation`, `code-link` | github-light / github-dark values | basic: a "Code colours" choice (GitHub, From theme); advanced: each token |
| Selection (new) | `selection`, `selection-foreground` | browser default | advanced |
| Scrollbar (new) | `scrollbar-thumb`, `scrollbar-track` | browser default | advanced |
| Shadow colour (new) | `shadow-color` | Tailwind's black at low alpha | advanced |

That is 66 colour tokens per mode (30 today, 12 status, 5 chart, 4 diff, 11
code, 2 selection, 2 scrollbar).

### Other tokens

| Token | Kind | Today | Level | Notes |
| --- | --- | --- | --- | --- |
| `mode` | system / light / dark | system | basic | New |
| `radius` (seed) | length, 0–1.5rem | 0.625rem | basic | Drives sm…xl |
| `font-sans` | font (section 4) | Tailwind system stack | basic | UI font |
| `font-mono` | font | Tailwind mono stack | basic | Code font |
| `font-heading` | font, or "same as UI" | same as UI | advanced | Headings in views and pages |
| `heading-weight` | 500 / 600 / 700 | 600 | advanced | |
| `text-size` | 13–18px root, step 1 | 16px | basic | Scales every rem, like zoom |
| `density` | compact / default / comfortable (0.225 / 0.25 / 0.275rem) | 0.25rem | basic | Tailwind's `--spacing` |
| `border-width` | 1px / 1.5px / 2px | 1px | advanced | Needs theme.css to define the `border*` utilities on a variable; dropped from the list if slice 1 shows it needs component edits |
| `shadow` | none / subtle / default / strong | default | advanced | Scales Tailwind's `--shadow-sm…2xl` |
| `scrollbar-width` | thin / auto | auto | advanced | |

### Kept internal, with the reason

- Focus-ring width and opacity (`ring-3`, `/50`): written in stock shadcn
  classes, and changing them means forking components (D14). The ring colour
  is a token.
- Hover and active shades: opacity classes on their token, so they follow it.
- Breakpoints, z-indices, animation timing and keyframes, the cursor and
  pick-mode rules, the overlay scrim, fixed pixel sizes, line heights and
  letter spacing: layout or behaviour, not look; Tailwind ties line height to
  each text size.
- No free CSS text, no selectors, no variable names outside the catalogue.

## 3. Derivation: seeds drive the rest

Each seed sets a few values, and the rest follow from it by the rules below,
computed in OKLCH (L lightness, C chroma, H hue) the way shadcn's neutral
theme relates them today. Applied to today's seeds, the rules give today's
theme.css values to within ΔL 0.01. Where shadcn's value differs (for example
dark `border` is white at 10%, not the foreground's 0.985), the Neutral preset
pins it, so Neutral is exactly today's theme; a test checks that.

| Seed | Drives | Rule |
| --- | --- | --- |
| `primary` | `primary-foreground` | Near-white (L 0.985) or near-black (L 0.145), whichever has the higher contrast, at the seed's hue with C 0.01 or less |
| | `ring`, `sidebar-ring` | Neutral seed: shadcn's grey (L 0.708 light, 0.556 dark). Chromatic seed: same H, C × 0.6, L between the seed and the background |
| | `sidebar-primary` (+ foreground) | Equal to primary and its foreground |
| | `selection` (+ foreground) | Primary at 25% over background; foreground kept |
| | `chart-1…5` | H = seed H + 0, 72, 144, 216, 288; L 0.65 light / 0.7 dark; C = max(seed C, 0.12); a neutral seed keeps shadcn's chart defaults |
| | `code-keyword`, `code-link` (with "From theme") | Seed hue at a lightness that passes AA on `code-background` |
| `background` | `card`, `popover` | Light: equal to background. Dark: L + 0.06 |
| | `sidebar` | Light: L − 0.015. Dark: L + 0.06 |
| | `secondary`, `muted`, `accent`, `sidebar-accent` | Light: L − 0.03. Dark: L + 0.124. Background's H and C kept |
| | `border`, `input`, `sidebar-border` | Light: L − 0.078. Dark: foreground at 10% (border) and 15% (input) alpha |
| | `code-background` | Equal to muted |
| | `scrollbar-track` | Transparent |
| `foreground` | `card-`, `popover-`, `sidebar-foreground` | Equal to foreground |
| | `secondary-`, `accent-`, `sidebar-accent-foreground` | Primary's dark end (light mode) or foreground (dark mode), as shadcn |
| | `muted-foreground` | Foreground mixed 45% toward background, then moved until it reaches 4.5:1 on muted |
| | `scrollbar-thumb` | Muted-foreground at 40% |
| | `shadow-color` | Foreground's hue, L 0, alpha 10% light / 40% dark |
| | `code-foreground`, `code-punctuation`, `code-comment` | Foreground; foreground; muted-foreground |
| `status-<tone>` | `status-<tone>-soft` | Same H. Light: L 0.96, C 0.03. Dark: L 0.28, C 0.05 |
| | the tone's own text | L moved until it reaches 4.5:1 on background, card and soft (today's check, now a rule) |
| | `diff-added` (+ fg), `diff-removed` (+ fg) | From success and danger: soft and text |
| | `code-string`, `code-number`, `code-function`, `code-constant` ("From theme") | success, info, waiting and warning hues at AA lightness |
| `destructive` | `ring-destructive/…` classes | Opacity classes, so they follow automatically |
| `radius` | `radius-sm`, `-md`, `-lg`, `-xl` | −4px, −2px, equal, +4px (today's calc) |
| Light seeds | dark seeds left unset | Same H. Neutral (C < 0.03): L mirrored (dark L = 1.13 − light L, clamped). Chromatic: C kept, L clamped to 0.62–0.75. Surfaces use the preset's dark values unless set |

**Pins.** Setting a derived token pins it: the explicit value wins. Clearing
a pin (`null`) makes it derived again. Resolution order: preset → seeds →
derivation → pins. In the UI a derived token shows **auto** with its computed
value and a pin button; a pinned token shows its value with a per-token reset.

## 4. Fonts

**Options weighed**

| Approach | Good | Hard |
| --- | --- | --- |
| Installed fonts, by name | Any font the person has, no files to ship | Present only on that computer (the appearance is global); detecting it is imprecise (`document.fonts.check` answers true for unknown system fonts); pages get it by name, so it works in the sandbox |
| Bundled choices | Look the same on every computer; dev-hub's own files; pages can embed them as `data:` fonts (CSP allows `font-src data:`) | Package size (~60–120 KB per Latin woff2 variable font); licences (OFL) |
| A font file the person adds | Exactly the font they want | Storage and serving (`DEV_HUB_HOME/fonts`, `/api/fonts/<hash>`), validation of the file (woff2/ttf/otf, size cap, parsed header), licence is theirs, pages need it embedded too |

**Recommended: installed fonts by name plus a small bundled set**, with
adding font files left to a later ticket (section 11, call 6).

- A font value is `{ kind: "system" }` (today's stack), `{ kind: "bundled",
  id }` with id from a fixed list (e.g. Inter, IBM Plex Sans, Source Serif 4,
  JetBrains Mono, IBM Plex Mono; npm `@fontsource-variable/*` files, no
  native code), or `{ kind: "installed", family }` with `family` matching
  `^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$`. dev-hub always writes the CSS itself:
  the family quoted, then the right fallback stack. Text an agent wrote never
  goes in unquoted.
- Presence check in the browser: `queryLocalFonts()` where it exists
  (Chromium, after the person grants "local fonts") feeds a searchable picker;
  everywhere else a width test (the text measured in the family plus a
  fallback, against the fallback alone) says "Installed" or "Not on this
  computer: falls back to System UI". The server checks the name's shape only.
- Separate UI font, code font, and an optional heading font ("same as UI" by
  default).
- Pages: installed fonts go into the frame by name. Bundled fonts go in as a
  `data:` `@font-face` built once per font by the parent and reused across
  renders. Each page document grows by the font's size, which suits the
  handful of pages open at once.

## 5. The model and validation

- **One global appearance** for the instance, mode included (the lead's
  pick).
- **Document** (`Appearance`, zod, `core/appearance.ts`):
  ```ts
  { preset: PresetId,
    mode: "system" | "light" | "dark",
    light: Partial<Record<ColourToken, Colour>>,  // seeds and pins
    dark:  Partial<Record<ColourToken, Colour>>,
    codeColours?: "github" | "theme",
    radius?, fontSans?, fontMono?, fontHeading?, headingWeight?,
    textSize?, density?, borderWidth?, shadow?, scrollbarWidth? }
  ```
  Only what the person or an agent set is stored. Everything else comes from
  the preset and the derivation.
- **Colours**: `oklch()`, `oklab()`, `#rgb`, `#rgba`, `#rrggbb`,
  `#rrggbbaa`, `rgb()`/`rgba()`, `hsl()`/`hsla()` and `transparent`, alpha
  allowed. Each is parsed to numbers, converted to OKLCH, range-checked and
  stored re-written as `oklch(L C H / A)`. Wide-gamut values are kept;
  contrast maths clamps to sRGB as tokens.test.ts does.
- **Everything else**: enums are enums; lengths are numbers in range; the
  schema is `.strict()`, so an unknown token name is refused. The CSS
  generator writes only catalogue names, re-written colours and fixed strings.
  No value text is passed through.
- **Presets**: a fixed set in code, each a small set of seeds: Neutral
  (today), Slate, Blue, Green, Violet, Rose, Warm and High contrast. "Copy
  from preset" copies one group's values (e.g. status tones) into the current
  document as pins.
- **Contrast** (WCAG 2.2) for every pair that carries text or a focus
  indicator, both modes: each `*-foreground` on its surface, foreground and
  muted-foreground on background, card, popover, muted and sidebar, status on
  background, card and soft, diff text on diff fills, code tokens on the code
  background, and ring on background (3:1). Reported per pair. The person
  may save with warnings. An agent's change that leaves a pair below AA is
  refused, naming the pairs (the lead's pick).
- **Storage**: core tables `hub_appearance` (the current document and its
  revision) and `hub_appearance_revisions` (revision, document, `by` (person,
  or the agent's session id and label), time; the last 100).

## 6. Live apply

- **Event** `hub.appearance { revision, appearance, by }` on every change
  (D13), kept in one core/client observable.
- **Apply**: `core/client/appearance.ts` resolves the document (preset,
  seeds, derivation, pins), generates CSS (`:root {…} .dark {…}` plus root
  font size, `--spacing`, shadows, `::selection`, `scrollbar-color`,
  `@font-face` for bundled fonts served from `/api/fonts/bundled/<id>`) and
  writes one `<style id="dh-appearance">` after theme.css. The resolver and
  generator are one module, used by the server too.
- **Mode**: `.dark` on `<html>` from the mode; system keeps following the
  media query.
- **No flash**: index.html links `GET /api/appearance.css` (the current
  revision's CSS, public like the HTML) in `<head>`, so the first paint is
  already themed, the pairing screen included. The dev server gets it through
  the `/api` proxy.
- **Shiki**: switch to a CSS-variables theme reading the `code-*` tokens, so
  code follows the appearance without re-highlighting.
- **Pages**: PageFrame redraws on a new revision. `PAGE_TOKENS` widens to every
  colour token pages use (plus chart, diff, code), radius and heading weight.
  Fonts come from the resolved font value, never from DOM text. `safeValue`
  stays strict. `pages.guide` lists the new variables.

## 7. Verbs (core built-ins, `hub.*`)

| Verb | Risk | Agents | Scope | What |
| --- | --- | --- | --- | --- |
| `hub.appearance` | read | yes | free | Current document, revision, the resolved values with auto/pinned per token, the catalogue (kinds, ranges, levels, defaults, seed and what it drives), presets, bundled fonts, and the contrast report |
| `hub.setAppearance` | write | yes | free | Merge fields (`null` clears a pin), `{ preset }`, or `{ replace: Appearance }` (import). Returns the revision, the resolved values and the contrast report. Emits `hub.appearance` |
| `hub.undoAppearance` | write | yes | free | Back to the revision before the last change, or to a named one, saved as a new revision |
| `hub.appearanceHistory` | read | yes | free | The last revisions: who, when, what changed |

- An agent's change shows in every window as a toast, "<agent> changed the
  appearance", with **Undo** for 20 seconds, and in Settings as "Last changed
  by …" with history.
- Nothing is the person's alone beyond the contrast guard; every change is
  one Undo away.
- The lead and roles get these through their tool switches; ordinary sessions
  don't (the verbs have free scope).

## 8. Settings → Appearance (the design)

A shell page in the General group. It sits in Settings' fixed-size floating
page, so it is laid out as a two-column work area: controls on the left,
preview on the right; on a phone the preview folds above the controls.

1. **Header**: token search (Command; jumps to and highlights the row), draft
   Undo / Redo, Import and Export (JSON, validated by the same schema),
   History, and Reset to default (two steps).
2. **Presets** as visual cards: each a mini preview (sidebar strip, a
   button, a badge, text on card) drawn in its own values, light and dark
   halves. Picking one asks only when the draft has pins.
3. **Basics** (seeds first): Mode (ToggleGroup), Accent, Background, Text and
   Sidebar colours, Code colours (GitHub / From theme), Radius (Slider with
   a shape sample), UI font, Code font (font pickers with sample text and
   "Installed" / "Bundled" / "Not on this computer"), Text size, Density.
4. **All tokens** (Collapsible, folded): groups as in section 2. A row shows
   the swatch, the name, the value, **auto** or **pinned** with a pin or
   reset button, and the contrast ratio against its pair with an AA or AAA
   badge in words. A row edits light and dark in two columns.
5. **Colour picker** (Popover): an L/C/H picker (three Sliders on gradient
   tracks plus a swatch), an input that takes oklch, hex, rgb or hsl,
   swatches from the preset and the theme, the EyeDropper API where the
   browser has it, and the contrast against its pair live while dragging.
6. **Live preview**, light and dark side by side, scoped to the draft (`.dark`
   on one copy; tokens scoped to `[data-appearance-preview]`): real kit pieces
   (SidebarButton rows, a chat Bubble with code, Buttons in every variant,
   Badges in six tones, an input, a DiffView, a card). Features add their own
   tiles through `settingsParts` (a ticket card from tickets, a mini page from
   pages), because the shell can't import features.
7. **Contrast summary**: an Alert in the warning tone listing failing pairs,
   each with a "Fix" that moves the foreground until it passes.
8. **Save / Discard** at the foot (`useUnsavedSettings`), with "Last changed
   by …".

Every element is an export of `@dev-hub/core/ui`: Card, Tabs, ToggleGroup,
Slider, Input, Popover, Command, Collapsible, Badge, Tooltip, Alert,
AlertDialog, Field, Select, Button and SidebarButton. The picker and font
picker are compositions in `web/src/shell/appearance/`, used only there, so
there is **no new custom piece** (9 of 10 stays). ui-check runs at desktop
and phone width in both modes.

## 9. Architecture (D8)

- **Core** (the lead's pick): `core/appearance/` holds the catalogue,
  presets, derivation, colour parsing, contrast, CSS generation and fonts;
  `core/appearance-verbs.ts`; `hub_appearance*` tables in `core/tables.ts`;
  the routes `/api/appearance.css` and `/api/fonts/bundled/:id` in
  `core/server.ts`; `core/client/appearance.ts`; the page in
  `web/src/shell/appearance/`. No feature is named.
- `core/ui/theme.css` gains the new tokens with today's look (chart, diff,
  code, selection, scrollbar, shadow, border width, fonts); DiffView,
  PatchView and the highlighter move to them.
- `features/pages` follows the observable and the widened token list.
  `features/tickets` and `features/pages` may add preview tiles via
  `settingsParts`.
- **ADR 0010** (`appearance-tokens`): the typed catalogue is a contract with
  agents and stored documents. Widening it is easy; narrowing it or opening
  free CSS is not.
- The board: a decision entry moving "Theme editor" out of Not planned (the
  person's yes, 2026-12-07), and a DESIGN.md and dev-hub-ui update ("your
  mode, System by default"; the token list).

## 10. Slices

Each slice ships on its own with `vp check` and `vp test run` green and ui-check
on what it changes.

1. **Catalogue in theme.css**: add the new tokens with today's look; move
   DiffView, PatchView and shiki onto them; test that the catalogue equals
   theme.css; shots before and after are identical. Decide border width.
2. **Model, derivation and verbs**: schema, colour parsing for every format,
   derivation rules (test: today's seeds give today's theme.css), pins,
   presets, contrast for every pair, tables, the four verbs and the event.
   Hostile-value tests (`;}`, `url(`, `</style>`, unknown names).
3. **Live apply, no flash and mode**: `/api/appearance.css`, the applier,
   mode in place of main.tsx's logic. Live check: reload paints themed in
   daily and dev modes.
4. **Pages follow**: the widened tokens, radius and heading weight, redraw on
   revision; guide updated.
5. **Settings basics**: preset cards, seed controls, colour picker, the
   side-by-side preview, draft Save/Discard, Reset.
6. **All tokens**: the advanced groups, search, auto/pin, per-token reset,
   contrast per pair with Fix, eyedropper.
7. **Fonts**: bundled set and route, installed-font picker and presence
   check, heading font, pages' `data:` fonts.
8. **History and sharing**: history list, server undo, draft undo/redo,
   import/export, the agent toast with Undo; lead check ("a calm green dark
   theme", then Undo).

## 11. Risks

- **Derivation drifts from shadcn's look**: the rules must give back today's
  values exactly; a test pins it, and presets are checked by contrast.
- **A wide list is a lot of UI**: seeds first, advanced folded, search;
  ui-check on the advanced section at phone width.
- **Density, text size and border width break layouts**: narrow ranges and
  shots at both ends; border width may be dropped (slice 1).
- **Fonts differ between computers**: installed fonts show a fallback where
  they are missing; bundled fonts are the same everywhere.
- **Page size with embedded fonts**: Latin subsets only, built once per font.
- **CSS injection**: values are re-written from parsed numbers, enums map to
  fixed strings and families are quoted by dev-hub; hostile-string tests
  cover this.
- **Agent changes**: cosmetic, contrast-guarded, attributed, and one Undo
  away.
- **Scope creep**: the catalogue is the limit; anything more is a new ticket.
- **Shiki theme switch**: CSS-variables themes highlight slightly
  differently from github-light/dark; the default values are matched to
  them and checked in shots.

## 12. Decisions (the person, 2026-12-07)

1. Theme editor comes out of Not planned as a wide typed token list, no free
   CSS.
2. Core `hub.*` verbs, not a feature.
3. An agent's change applies at once with an Undo toast, and is refused
   below AA.
4. One appearance for the whole instance.
5. Editing is a draft with the side-by-side preview, applied on Save.
6. Fonts: installed by name plus a bundled set; the person's own font files
   come in a later ticket.

## As built

**Slice 1** (the catalogue in theme.css):

- `core/appearance/catalogue.ts` lists 65 colour tokens. The code tokens follow
  shiki's css-variables theme: `code-foreground`, `-keyword`, `-string`,
  `-string-expression` (quoted strings and tags), `-comment`, `-function`,
  `-constant`, `-parameter`, `-punctuation`, `-link`, `-inserted`, `-deleted`
  and `-changed`. There is no `code-number` (shiki colours numbers as
  constants) and no `code-background`: code blocks sit on the background,
  which their contrast is measured on. ANSI output keeps GitHub's themes.
- **Border width is dropped.** Overriding Tailwind's `border*` utilities
  emits rules after its `-0` ones, so `border border-0` would draw a border
  (found in review).
- Shadows are Tailwind's, on `--shadow-color` (black at 25%) mixed at 20, 40
  and 100% and scaled by `--shadow-strength`.
- Selection and scrollbar colours are the browser's own until set: theme.css
  doesn't declare them, and nothing derives them.

**Slice 2** (model, derivation, verbs):

- A derived token follows only when one of its sources was set or derived,
  so an appearance that sets nothing is theme.css exactly. Nothing is pinned
  in Neutral, and no ΔL tolerance is needed.
- When the background moves, GitHub's code colours keep at least the
  contrast they had on Neutral's background. A coloured accent's derived ring
  reaches 3:1.
- The agent guard measures each pair against a floor: the lower of its
  ratio on the default and on the person's latest revision. It never
  measures against the revision in force, so an agent can't lower a pair a
  step at a time (found in review). It refuses a change that makes a pair
  fail that passes at the floor, or that falls more than 0.1 below a failing
  floor. Undo and replace go through the same guard. Some defaults fail
  already: GitHub's comment colour in dark mode, and shadcn's ring (2.1:1 on
  white). Selected text is measured with the page's text colour until
  `selection-foreground` is set.
- A light seed the document sets carries to dark over the preset's dark
  value, unless the document sets dark too.
- Not derived, unlike section 3's table: a status tone's own text is a seed,
  so it is never moved (contrast flags it instead). Nothing derives
  `scrollbar-thumb`, `shadow-color` or selection.
- `hub.undoAppearance` takes `current`, the revision it expects in force, and
  refuses when another came since. Settings' Undo passes it. A second plain
  undo redoes the first.
- `by` holds the session only. Core doesn't hand a verb the agent's name;
  Settings names the session.
- `hub.setAppearance` returns the failing pairs, not the resolved values:
  every window resolves the document itself, with the same modules.
- History's `changed` is null for the oldest revision kept, once the one
  before it has been pruned.
- Storage is one table, `hub_appearance_revisions`. The latest revision is
  in force, and revision 0 is the default.
- A dev-hub agent reaches the verbs through its `hub` tool switches: the
  lead by default. Read-only roles get only verbs kept to projects, so they
  don't get these. `devhub mcp` and the CLI do.

**Slice 3** (live apply, no flash, mode):

- `core/appearance/css.ts` is the one CSS writer. Its selectors are
  `html:root` and `html.dark`, one type more than theme.css's, so the order
  the two load in doesn't matter. The mode is in the CSS: a forced mode
  puts its colours on `:root`, and system mode adds the dark colours under
  `prefers-color-scheme`. Before any script runs, the page is already in
  the right mode and colours. The mode reaches the browser as `--dh-mode`;
  `startAppearance` reads it to set the `dark` class before the first
  render.
- Text size is written only once it is set: unset, the person's own browser
  text size stays. System fonts leave Tailwind's stacks alone.
- Heading weight sets Tailwind's `--font-weight-semibold`. dev-hub's
  headings and titles use it; nothing else would reach them without editing
  components.
- `/api/appearance.css` runs `hub.appearance` and writes its document. It
  needs no pairing (it holds no secret), so the pairing screen is themed
  too. It refuses a load whose `Sec-Fetch-Site` isn't same-origin or none:
  another site's `<link>` could otherwise read the mode, fonts and colours
  (found in review). index.html links it with `vite-ignore`. The dev server
  proxies it.
- A window catches up once when it starts following (a change may have come
  while it sat on the pairing screen) and on each reconnect. A catch-up that
  changes nothing doesn't redraw pages.
- Known and accepted: in system mode on a dark computer, shadcn's `dark:`
  variants wait one script tick for the class; the colours are right from
  the first paint.
- Checked live (scratch instance, Chrome):
  - An agent's `hub.setAppearance` through the CLI turned an open window
    dark and blue with no reload; a value set in the page survived.
  - With the app's scripts blocked, a reload painted in it.
  - `hub.undoAppearance { revision: 0 }` put it back.
  - On the default appearance, shots match slice 1's pixel for pixel,
    except spinners.

**Slice 4** (pages follow):

- `PageFrame` draws the page again whenever this window applies an
  appearance (`appearanceVersion`), as it does on a dark switch.
- `PAGE_TOKENS` adds `chart-1…5`, the four diff tokens, `radius` and
  `font-weight-semibold`. Pages don't highlight code, so the code tokens
  aren't passed.
- Fonts (`font-sans`, `font-mono`, `font-heading`) reach the page through
  their own check, `safeFontStack`: double-quoted names or bare keywords
  only, anything else dropped whole. `safeValue` stays as strict as it was.
- The page's root text size is the app's, and the base's px sizes are now
  rem with the same values at 16px. Radii are `calc(var(--radius) − n)`
  with the same values at the default radius. With the default appearance,
  pages look as before.
- Checked live: the Warm preset with radius 0.25, 15px text and Georgia
  (an installed font) turned an open page warm, set in Georgia, with
  smaller corners.

**Slice 5** (Settings basics):

- Settings → Appearance is a shell page, in the General group after
  Features (`web/src/shell/appearance/`). Its parts: preset cards (each
  drawn in its own light and dark), mode, the four seeds (accent,
  background, text, sidebar) per mode, code colours, corner radius, text
  size, density and shadows.
- Edits stay a draft with undo and redo; a slider drag is one step. Save
  sends the whole document (`replace`) against the revision read, and a
  change saved elsewhere meanwhile is named. Discard and Reset to default
  (two steps) are at the foot. Leaving with unsaved edits asks first.
- The colour picker composes Popover, three Sliders (L, C, H) and an Input
  that takes any CSS colour form. It shows the contrast on the surface the
  colour sits on, in words (AA, AAA, below AA), and pinned or auto with
  "Back to auto". Nothing new went into core/ui.
- The preview draws the draft in kit pieces: sidebar rows, a chat bubble,
  status labels, the button variants, a field, a card, a diff. The light
  copy sits above the dark one, not beside it: Settings' fixed width leaves
  room for one column. It carries the draft's tokens as CSS variables on
  its own box. Two limits: `dark:` variants key on `<html>`'s class, so a
  light copy inside a dark app takes a few of them; and text size can't
  be previewed, which the page says.
- Contrast warnings list the pairs the draft makes fail that pass on the
  default, in words.
- From review: "dirty" means edited since the draft started, so a change
  saved elsewhere replaces an untouched draft (an edited one is told about
  it). Save's answer never moves the store back past a newer event. Each
  slider drag is its own undo step. Radius at its default is cleared.
  Text size stays the browser's own until picked, with a way back. The
  preview takes the fonts too.
- Not in slice 5: "Last changed by …" and the server-side undo come with
  history in slice 8.
- `scripts/shots.ts` now waits for the gear or the phone's menu before
  clicking, and matches "Settings" exactly. A demo chat's mention chip
  ("Settings → Projects → …") was taken for the gear, and phone shots of
  Settings opened Project settings.

**Slice 6** (All tokens):

- "All tokens" is a folded section under the basics. It lists all 65
  colour tokens in their groups, searched by name, label or group (every
  word must match), and says so when nothing matches.
- A row shows the label, the token's name (and "seed"), a picker per mode
  with auto or pinned, and a Reset back to auto once either mode is pinned.
- A text or ring token shows its ratio, in words, on the surface it reads
  worst on: muted text is measured on the background, on muted and on
  cards. Where that fails it offers Fix, which moves the colour's
  lightness until it reads on every one of them. The summary of pairs the
  draft makes fail has the same Fix.
- Known: shadcn's own muted text fails on muted by default (4.3:1), so its
  row offers Fix on Neutral. The summary leaves it out, since it compares
  with the default.
- The picker has "Pick from the screen" where the browser has an
  EyeDropper (Chromium).
- From review: Fix is offered only when a lightness reads on every surface.
  Otherwise the row says to change the surface instead. Reset clears both
  modes as one undo step. The section measures every token once per draft,
  only while open, and its cells are memoised. The picker's ratio is on
  the same surface as its row. Selected text is measured with the page's
  text, as the agent guard does.


**Slice 7** (fonts):

- Five bundled fonts from @fontsource (OFL-1.1), Latin only, 15–51 KB each:
  Inter, IBM Plex Sans and JetBrains Mono (variable), Source Serif 4
  (variable), and IBM Plex Mono (400 and 700). They are pinned dependencies
  of core. `GET /api/fonts/<key>.woff2` serves only the files in that fixed
  list (`BUNDLED_FACES`), for dev-hub's own pages only, as the stylesheet
  is.
- The stylesheet declares `@font-face` only for the bundled fonts in use.
  A heading font applies to `h1`–`h6`; Tailwind has no heading family, so
  the app's own headings follow wherever they are real heading elements.
- Settings has three font pickers (UI, code, and headings, which default to
  "Same as the UI font") and a heading weight. A picker offers the system
  font, the bundled fonts by kind, and "A font on this computer…". That
  option takes a family name (letters, digits, spaces, `.`, `_`, `-`), says
  whether this computer has it by measuring text against three fallbacks,
  and offers "Choose from this computer" where the browser has
  `queryLocalFonts`. Each picker shows a sample in its font. Settings
  declares every bundled font while open, so a draft can show one before
  it is saved.
- Pages: a page whose app uses a bundled font waits for it, fetched once
  from the route and embedded as a `data:` woff2 the template checks
  (dev-hub's family names, a weight or range, base64 only). It draws once
  instead of twice: a redraw under load showed a frame of height 0. Pages
  that use no bundled font draw at once, as before. An installed font
  reaches pages by name.
- From review: the heading rule sits in `@layer base`, so a heading's own
  utility class (`font-mono` on a file path) still wins. A page waits at
  most 2 s for a font, then draws without it. The picker shows "A font on
  this computer…" while its field is open, and closes an empty field.
- Known: switching from one bundled font to another draws an open page
  twice, once in the fallback and once in the new font.
- Checked live: Inter, Source Serif 4 for headings and Menlo installed,
  set by the CLI. The app's faces loaded, Settings said Menlo is installed,
  and a page's headings were in Source Serif 4.

**Slice 8** (history and sharing):

- Every window shows "An agent changed the appearance" for 20 seconds after
  an agent's change, with Undo, Open Appearance and Keep it. Undo is
  `hub.undoAppearance { current }`, so it undoes that change only if nothing
  came since, and says so when something did. It says nothing of the
  person's own changes. The shell mounts it once
  (`web/src/shell/appearance/AgentNotice.tsx`). It is built from the kit's
  Alert: the kit has no toast, and one user doesn't make a custom piece.
- Settings → Appearance says who changed it last and when, with "Undo that
  change". History, folded, lists the kept revisions: who, when, and what
  changed in words, with "Go back to this" on each older one. Both are
  off while a draft is open, since undo would be refused against it.
- Export downloads the draft as JSON. Import reads a file with the same
  schema the server uses, re-writes its colours as oklch and puts it in
  the draft, or says why it can't.
- From review:
  - Undo goes back to the revision from before the agent's run of changes,
    not just the one before its last change.
  - The notice draws inside Settings while it is open: a modal dialog
    hides and traps everything outside it.
  - A window that missed an agent's change while its socket was down
    shows the notice when it catches up.
  - An error in History no longer hides the list.
  - Import shows its focus.
- DESIGN.md now says the mode is the person's, and that screens follow any
  appearance through the semantic tokens.
- Checked live (scratch instance, an agent through the CLI):
  - Green and dark turned the open window dark, and the notice showed.
  - Its Undo put the light default back, as a revision the person made.
  - An agent's unreadable muted text was refused, naming the three pairs.
  - The demo's lead runs on a fake SDK, so "ask the lead in words" is left
    for the person to try in the daily instance.

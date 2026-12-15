---
name: ui-check
description: One-pass visual check of changed dev-hub screens before a UI change is called done. Use after changing web/ or a feature's ui/ folder.
---

# UI check

One pass: look, find at most 5 problems, fix the ones that matter, list the
rest, stop. guild's audits ran in cycles and produced 91 findings; this check
runs once.

## 1. List the changed screens

`git diff --name-only <base> -- web features` and map the UI files to the
screens that show them. Note which screens are new.

Done when you have the list of screens and, for each, the states it can show
(loading, empty, error, populated).

## 2. Run the app

`pnpm demo` in the background on a scratch home and a free port (e.g.
`DEV_HUB_HOME=/tmp/dh-check DEV_HUB_PORT=5470 pnpm demo`): it builds the UI
and seeds fake data (`app/demo.ts` lists it; `--empty` seeds none). Read the
pairing link (`http://localhost:5470/#pair=…`) from its output: dev-hub
answers only a paired browser (ADR 0006).

Done when the app's URL answers.

## 3. Screenshot

For each changed screen, capture four shots, ~1280px and ~420px wide, each in
light and dark: `pnpm shots '<pairing link>' <folder> <view>...` (view syntax
in `scripts/shots.ts`). A link works once: the scripted browser keeps its key
in a profile of its own, so later runs take the plain URL. Capture the loading, empty and error states you can
reach.

`pnpm shots` also checks that the page itself never scrolls (T-11): it
measures `document.scrollingElement` for each view at its shot sizes and at
900×600 and 1600×1000, lists any view where the page can scroll, and exits
with 1. Fill the view with data first (hundreds of tickets, a long session)
when the change can grow it. A listed view is a broken finding.

It checks that no pane scrolls one box inside another (T-36): the shots
draw classic scrollbars (as Firefox does; Playwright's own hiding is off, so
saved shots show them too), and in every pane and open dialog it lists an
element that scrolls down inside another, or a view taller than its pane
with nothing to scroll it. Shoot a view in both panes (`lead+<view>` puts
it on the right); `>Name` steps reach its tabs (`ticket:id=<id>>Work`) or a
sidebar row (`home>Needs you`).

It checks cursors too (T-31, `scripts/cursors.ts`): at 1280px light it reads
every visible element's computed cursor and lists a control without the
pointer, a text field without the text cursor, a splitter without a resize
cursor, or a pointer on something that isn't a control. Fix one in core/ui's
base styles or by making the element a real button, not with a one-off
`cursor-*` class. Open menus, dialogs and pick mode aren't in a shot: hover
a sample of those by hand when the change touches them.

Done when every changed screen has its four shots and shots reported no page
scroll, no nested scroller and no wrong cursor.

## 4. Look for problems

Check each shot against:

- the `dev-hub-ui` rules (layout rules 4–8 especially);
- each new element: did `@dev-hub/core/ui` or the shadcn registry already
  have it (D14)?
- impeccable (`.claude/skills/impeccable`): `critique` on new screens only,
  `audit` on changed ones.

Rank what you find and keep the top 5 at most.

Done when you hold a ranked list of 5 or fewer findings.

## 5. Fix what matters, list the rest

Fix a finding only when it is:

- **broken**: an action fails, content is clipped or overlaps, an element is
  unreachable at 420px;
- **misleading**: a wrong state, status tone or label;
- **a WCAG AA failure**: text contrast under 4.5:1, no visible focus, a
  control without a label, an action not reachable by keyboard.

Re-shoot only the screens you fixed, once, to confirm.

Done when each fix is confirmed by one screenshot.

## 6. Report and stop

Report: the screens checked, what you fixed, and the remaining findings as a
list for the user to pick from. The check ends here; the next pass is the
user's call.

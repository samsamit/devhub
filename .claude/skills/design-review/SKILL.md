---
name: design-review
description: One-pass design and UX review of dev-hub views on demo data, with screenshots, impeccable critique and audit, fixes and before/after pairs. Use when the person asks for a design or UX review of views; for the quick check before calling a change done, use ui-check; to rethink an area's whole flow and choose a direction first, use design-exploration.
---

# Design review

One pass over the views the person named: shoot, score, fix what matters,
re-shoot, hand back a list. Leftovers go to the person; the review never
starts a second round. guild's audits ran in cycles and produced 91 findings.

The bar is `DESIGN.md`, `PRODUCT.md` and the `dev-hub-ui` rules, in
impeccable's Operate mode: a calm, dense working tool. Fixes use the calm
commands `dev-hub-ui` lists (its step 4); restyling, new colour or new custom
pieces are proposals for the person.

Every step ends in a **done when** line. The report (or the run's
`flow.json`) marks each step done, or skipped with its reason. Naming a skill
doesn't run it; the files this skill names are the proof.

## 0. Load the bar

Load `design-review`, `dev-hub-ui` and `ui-check` with the Skill tool (not
`cat`), and read `PRODUCT.md` and `DESIGN.md` in full (no `head`).

Done when the three skills are loaded and both files are read whole.

## 1. Start the demo data

`pnpm demo` in the background on a scratch home and a free port (the brief's
port when it names one), e.g.
`DEV_HUB_HOME=/tmp/dh-review DEV_HUB_PORT=5470 pnpm demo`; `app/demo.ts`
lists what it seeds. For empty states, a second one on another home and port
with `pnpm demo --empty`. Inside a dev-hub session `DEV_HUB_URL` points at
the daily instance and wins over `DEV_HUB_PORT`: set
`DEV_HUB_URL=http://127.0.0.1:<port>` on every `node cli/main.ts` call to the
demo.

Done when the demo URL answers and `node cli/main.ts sessions.list` (with
`DEV_HUB_URL` set) lists the seeded sessions.

## 2. Shoot "before"

`pnpm shots '<pairing link>' <folder>/before <view>...` (the link from the
demo's output the first time; later runs take the plain URL) saves each view at 1280 and
420 wide, light and dark (`scripts/shots.ts` documents the view syntax:
`home`, `projects`, `lead`, `harness`, `session:id=<id>`, `center+right`).
Cover, for each target view, the states it can show:

- **populated**: the demo server; one session per status for the session view;
- **empty**: the `--empty` demo;
- **error**: the demo's failed session (`mobile-app`), and a view whose
  target is gone (`session:id=nope` shows the deleted-session state);
- **loading**: rarely visible long enough to shoot; read the view's code.

Open all four shots (1280 and 420, light and dark) of each target view in
each reachable state with the Read tool, and list every opened shot in
`<folder>/shots-opened.md`. That file also gives each view a line for its
loading state (has a `Skeleton` or not) and one for its error state (shot, or
unreachable and why).

Done when `shots-opened.md` lists four opened shots per view and reachable
state, and every view has its loading and error lines.

## 3. Critique and audit

impeccable's subagents aren't installed, so run its critique and audit in
this context: read `.claude/skills/impeccable/reference/critique.md`,
`reference/critique-rubric.md` and `reference/audit.md`, then for each view
judge the opened shots and its source. Write `<folder>/critique/<view>.md`
with:

- the heuristic score (Nielsen's 10, 0–4 each, the total over the applicable
  max) and the rubric lines behind each score;
- the audit result: a11y, contrast, focus, responsive, theming.

**A score is quoted only from such a file; without one, write "not
scored".** Skip critique's questions and its snapshot storage: one pass.

Write each finding as one line in `<folder>/findings.md`:

`severity · view · shot file · what is wrong · fix`

Severities: **blocker** (broken, unreachable, wrong state, WCAG AA failure),
**major** (misleads or slows a frequent task, breaks a dev-hub-ui rule or a
`PRODUCT.md` principle), **minor** (polish a user would notice), **nit**.
Anything that breaks a `PRODUCT.md` principle is at least major. Merge
duplicates across views into one finding.

Done when every target view has its `critique/<view>.md`, and every finding
has all five fields.

## 4. Fix

Fix every blocker and major, and the minors that take a few lines, by the
`dev-hub-ui` rules: components from `@dev-hub/core/ui`, semantic tokens, the
layout rules 4–8. A fix that needs a new component, a new token or a
restyle becomes a proposal in the report instead. `pnpm exec vp check` and
`pnpm exec vp test run` stay green.

Done when each blocker and major is fixed or written up as a proposal with
its reason.

## 5. Shoot "after"

Rebuild the UI (`pnpm --filter @dev-hub/web build`) with the demo still
running: it serves the new build on reload, and the session ids stay the
same. Shoot the fixed views into `<folder>/after` with the same view list, so
each fix has a before/after pair with the same file name. A fix in server code
needs a demo restart, which seeds new session ids: list them again and pair
those shots by state.

Done when every fixed finding has its pair.

## 6. Fresh eyes

Spawn one fresh-context reviewer subagent with this brief, filled in, and
nothing else:

> Review these dev-hub screenshots as a design director: `<folder>/after/*`
> (`<view>-<width>-<scheme>.png`, 1280 and 420 wide, light and dark). The
> bar: `DESIGN.md`, `PRODUCT.md` and `.claude/skills/dev-hub-ui/SKILL.md`;
> read them in full, then open every shot. Report at most 5 problems, each
> with the shot file, what is wrong, why against the bar, and a severity
> (blocker, major, minor, nit). Edit nothing.

No diff, no findings, no fix list. When the ticket also wants a code review,
that is a second, separate reviewer. Fix new blockers and majors; everything
else goes on the list.

Done when the reviewer's problems are each fixed or listed.

## 7. ui-check

Run `ui-check` on every view this review changed, light and dark. It adds no
second round: its fixes are confirmed with one shot each.

Done when `ui-check` reports its pass finished on every changed view.

## 8. Report and stop

Report to the person: views and states covered, critique scores (quoted from
`critique/` only), the fixes with their before/after pairs, the proposals,
the remaining findings as a list to pick from, and each step's done line
marked done or skipped with a reason. Stop the servers. The next pass is the
person's call.

Done when the report holds all of that, and `shots-opened.md` and the
`critique/` files exist.

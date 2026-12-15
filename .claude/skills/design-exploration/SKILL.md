---
name: design-exploration
description: Maps one dev-hub area's whole flow and proposes 3–5 directions as mock-ups on one page for the person to choose; builds nothing. Use when the person asks to rethink or redesign a dev-hub area; for a one-pass polish with fixes, use design-review.
---

# Design exploration

Judge an area as a **flow**, not as screens: the jobs a person comes to do,
where each job starts, the views and panes it passes through, the actions it
takes, and the **signals** (unread, Needs you, badges, chips, the PR attention
block, notices, statuses) that send them there. Then draw 3–5 **directions**,
each a different answer to the flow's problems, on one page, and stop for the
person's choice.

The rooms run (T-81, `docs/specs/room-one-chat.md`) is the model: five ways
drawn as clickable mock-ups, the person picked and mixed two, and the mix
became a spec and tickets. Its one costly miss: every direction assumed a
rule (members contact the person) the person didn't want. Step 1 surfaces
every rule, and no direction assumes an open one silently.

Impeccable is the method; `DESIGN.md` and `PRODUCT.md` are the bar.
Directions change dev-hub's organisation and keep its world: tokens, type
and components stay as `DESIGN.md` has them (impeccable SKILL.md, "Refinement
preserves"; a direction that needs a new token or custom piece names it as
cost).

Areas the person may name, one or two per run: sidebar and indicators,
session and lead chat, ticket page, board, PR page and review, Browse files,
Needs you, Settings, harness/library/hiring, pages, triggers and schedules.

Work in `/tmp/dx-<area>/`. Every step ends in a **done when** line, proved by
the files it names; the report marks each step done, or skipped with its
reason.

## 0. Load the bar and start the demo

Load `impeccable` and `dev-hub-ui` with the Skill tool (not `cat`); of
impeccable's Setup, follow step 1 only. Read in full `PRODUCT.md`,
`DESIGN.md`, and from `.claude/skills/impeccable/reference/`: `shape.md`,
`critique.md`, `critique-rubric.md`, `audit.md`, `distill.md` and
`mode-operate.md`. Read each spec in `docs/specs/` whose name or content
matches the area or one of its signals, the area's feature manifest (its
verbs are the actions a job can take) and its UI code.

Start the demo as `design-review` step 1 says (read its steps 1–2; its later
steps fix and re-shoot, which this skill doesn't): a populated one, and an
`--empty` one for empty states, with `DEV_HUB_URL` set on every CLI call to
them.

Done when each file named here is read whole, `/tmp/dx-<area>/specs-read.md`
lists the specs, manifests and UI files read, and both demos answer.

## 1. Map the flow

Uses `shape.md`'s brief fields (job and audience, outcome, states and
ranges).

1. **Jobs.** What the person comes to the area to do, each with how often
   (many times a day, daily, now and then) and what done looks like.
   Include what the lead does for them through verbs.
2. **Trace each job** end to end in the code and the demo: its entry points
   (sidebar row, Needs you card, chip, mention, browser notification, a
   session waking, the lead's message, a palette command, `g` keys), the
   views and panes it passes through (center, right, Settings, a dialog),
   each action, and where it ends. Count its steps: each click, typed
   command and pane switch is one.
3. **Signals.** For each job, what tells the person something changed or
   needs them, where it shows, where a click on it leads, and when it
   clears. Check every one dev-hub has: unread (`unread.md`), Needs you
   (`needs-you.md`), feature `badges` on other features' rows, status labels
   on sessions, tickets and rooms, mention chips (`mentions.md`), the PR
   attention block (`pr-attention.md`), notices and toasts, browser
   notifications, and each pane's history (`pane-history.md`) bringing the
   person back.
4. **Rules.** The behaviour the layout serves: who acts, who contacts whom,
   what raises and clears each signal, what only the person may do. Mark
   each rule settled (cite the spec or code) or open. An open rule that
   would change every direction is asked now, at most three in one round
   (`shape.md` Phase 1 cadence), and you wait for the answer. The other
   open rules go on the page as questions, and directions differ on them,
   each saying which answer it takes.

Write `flow.md`: a table per job (entry → views → actions → end, step
count, frequency), the signals table (signal · where shown · leads to ·
clears when), the rules list, and one diagram, jobs → entry points → views
→ actions → signals, as a mermaid `flowchart LR` or an indented tree.

Done when every job has an entry point, an end and a step count, every
signal in the area's views is in the signals table with where it leads, and
every rule is settled, answered by the person, or listed as a page question.

## 2. Shoot and measure as-is

`pnpm shots` into `/tmp/dx-<area>/shots` (`design-review` step 2 has the
syntax). Shoot every view `flow.md` passes through, the sidebar in the
states its signals show (`home` on the demo's waiting, failed and unread
sessions), and `center+right` where a job uses both panes. Add empty and
error states where the demo reaches them; where it can't, say why. Open
every shot with the Read tool and list it in `shots-opened.md`, by job step.

Measure what hurts, in numbers: pixels the main content gets at 1280 and
420, characters of a title that fit in its row, steps per job.

Done when every view and signal in `flow.md` has its opened shots listed (or
why it can't be shot), and `shots-opened.md` ends with the measurements.

## 3. Critique the flow

This is not impeccable's critique command. It borrows Assessment A's rubric
(Nielsen scores, the cognitive-load checklist, personas) and the audit's
a11y, responsive and theming checks, run in this context because they judge
`flow.md` and the shots together. Assessment B, the detector, design
specificity, the emotional journey, the audit score and snapshots are
`design-review`'s. `critique.md`'s first line says so:
`Method: flow critique on impeccable's rubric, single context (no Assessment B, no detector; see design-exploration step 3)`.

Walk every job in `flow.md` and hunt five kinds of finding:

- **dead end**: a view or state with no next action, or no way back;
- **stray signal**: a signal that leads nowhere, to the wrong place, or
  stays after its reason is gone;
- **double**: one thing shown or done differently in two places;
- **far action**: the action sits away from where the need appears;
- **extra step**: a step `distill.md`'s "Remove steps" would cut.

From `critique-rubric.md`, also run the cognitive-load checklist at each
decision point, and walk the most frequent job as Alex and Sam (its
"Dashboard / admin" row) and one persona from `PRODUCT.md`'s Users. From
`audit.md`, note what a direction must fix in a11y, 420 wide and theming.

Write `critique.md`:

- the Nielsen table for the flow: each heuristic 0–4 with the rubric line
  behind it, the total over the applicable max, and its band from
  `critique.md`'s "Scoring the report". **A score is quoted only from this
  file; without one, write "not scored".**
- findings ranked P0–P3 (critique.md's severity table), one line each:
  `F<n> · P? · kind · job · shot or file · what is wrong`;
- **fixed in all**: findings every direction fixes the same way, so the
  directions differ only where there is a real choice.

Done when every job in `flow.md` was walked, every finding has all six
fields, the table has a score and a rubric line per heuristic, and the
fixed-in-all list exists (empty is fine).

## 4. Draw the directions

Uses `mode-operate.md` ("Comps": variants differ in organisation, each
recognisable at a glance) and `shape.md` Phase 3, field 3 (selected
direction: thesis, sequence, focal moment).

Draw 3–5 directions. Each is a different answer to the top findings, not a
restyle: it changes the navigation model, how the work divides across
panes, which signal leads, which steps exist, or which answer an open rule
gets. Name each by what it puts first. Span the range: at least one small
step on today's layout and at least one bold one.

Read `pages.guide`, then write `/tmp/dx-<area>/page.html`. Its anatomy, top
to bottom:

1. **Summary**: a `nav` of the directions (name and one-line gist each),
   the recommendation, and the questions only the person can answer, each
   with its options. The lead reads this block alone.
2. **Today**: the findings table with the measurements, and the
   fixed-in-all list.
3. **One section per direction**:
   - its thesis, the findings it answers (`F2, F5`), the open rules' answers;
   - a mock-up of the main view and of the sidebar and indicator changes,
     in the app's chrome: the page's colour variables, the real type sizes
     (`DESIGN.md`), the same demo names in every mock, a Wide / Narrow
     (420) switch, and clicks in CSS only (radio tabs, `details`);
   - a state sheet: the area's item in every state its signals show
     (waiting, failed, unread, running, quiet), beyond the happy one;
   - each job's steps before → after, with counts;
   - Good, Weak and Build lines: size (S, M, L in tickets), new tokens or
     custom pieces (`dev-hub-ui` step 1), what it breaks or moves.
4. **Side by side**: a matrix of directions × jobs, with measured numbers
   marked measured and the rest marked judgement.
5. **Recommendation**: one direction or a named mix, with the reason, and
   "If you choose X": the build order, its first step useful on its own.

Keep it under 55 KB so the lead can read it: one `<style>` block and one set
of icon `<symbol>`s shared by every mock; about 6 KB per mock; a sidebar
trimmed to the target row and two neighbours; a menu drawn once, not per
row; screenshots cited by path, never embedded.

Preview it on the populated demo: `pages.create` there, then `pnpm shots`
of `pages.page:projectId=<id>,id=<id>` into `/tmp/dx-<area>/preview`. Open
the shots and fix overflow, invisible icons, and states that contradict
each other (an unread dot on the open item, an event before its cause).

Done when `page.html` has every part above for 3–5 directions, `wc -c` shows
it under 55 KB, and its preview shots are opened and clean.

## 5. Publish

Publish on the person's instance: `pages.create` with the devhub tools,
title and a stub body, linked to the area's ticket when there is one (the
session links itself). Then send the whole HTML from the file through the
CLI, which keeps 55 KB of HTML out of a tool call, with the session's own
`DEV_HUB_URL`:
`jq -n --arg p <project id> --arg id <page id> --rawfile html page.html '{projectId:$p,id:$id,html:$html}' | node cli/main.ts pages.update -`.
Open it with `hub.openView`.

Done when `pages.get` returns the full page and it is open in a pane.

## 6. Fresh eyes

Spawn one fresh-context reviewer subagent with this brief, filled in, and
nothing else:

> Read the dev-hub page `<page id>` in project `<project id>` with
> `pages_get`, open its shots in `/tmp/dx-<area>/preview/` (1280 and 420,
> light and dark), and read `/tmp/dx-<area>/flow.md` and `critique.md`. The
> bar: `PRODUCT.md`, `DESIGN.md` and `.claude/skills/dev-hub-ui/SKILL.md`.
> Report at most 5 problems: two directions that are the same answer, a job
> whose before → after doesn't match `flow.md`, a P0 or P1 finding no
> direction answers, an open rule a mock assumes silently, a mock that
> breaks the bar, a question the page could answer itself. Edit nothing.

Fix each problem with `pages.update`, or answer it in the report.

Done when every problem is fixed or answered.

## 7. Report and stop

Report in chat (the lead reads the page's summary block): the flow map
(jobs, entry points, open rules, the worst findings), the score quoted from
`critique.md`, the page as a mention link, the recommendation, the
questions, what wasn't checked (the person's browser, states the demo can't
reach), and each step's done line. Stop the demo servers by their PIDs.
Then stop: nothing is built or specified before the person chooses.

Done when the report holds all of that and the servers are stopped.

## 8. After the choice

When the person picks or mixes directions (a later turn):

1. Mark the page: "Chosen: X (date)" in its summary block. When the choice
   changes a rule the mocks show, redraw them or say on the page which
   mocks no longer hold.
2. A mix gets one page section drawn together, with the one decision still
   open asked there.
3. Write `docs/specs/<area>.md` in the other specs' shape, point the page's
   summary to it, and ask the person to approve it (`feature-flow` step 2).
4. When the choice isn't on the board's v0 or Next list, propose adding it
   (`feature-flow` step 1) and wait.
5. Make one ticket per part that lands on its own, with its verbs and the
   behaviours to test, by `tickets.create` naming the spec. When ticket
   writing is switched off, list them for the person. The spec stays
   uncommitted until the person asks for it to land.

Done when the spec is approved, the page names it, and every part is a
ticket or on the list.

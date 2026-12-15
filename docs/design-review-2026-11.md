# Design review, 2026-11 (LOCAL-12)

One pass over the views added in layers 3–4 and since: the Lead section and
chat, the lead's project checklist, the harness view's Library group, the New
file dialog with Library as a target, the copy dialog, and Settings. Judged
against `PRODUCT.md`, `DESIGN.md` and the `dev-hub-ui` rules on `pnpm demo`
data (populated and `--empty`), at 1280 and 420 wide, light and dark.

Shots: `/tmp/design-review-shots/{before,after}` (populated) and
`{before,after}-empty`, named `<view>-<width>-<scheme>.png`. Dialog and menu
states (`settings`, `settings-restart`, `row-menu`, `copy-dialog`,
`copy-success`, `copy-clash`, `copy-refused`, `new-library`) came from a
Playwright script driving the same demo.

## Findings

Severity · view · shot · what is wrong · fix. ✅ fixed in this pass.

### Settings

- ✅ **major** · Settings · `settings-1280-light` · Each row shows the manifest's
  description, written for the lead agent: long, technical, full of verb
  names, clamped to 3 lines; about 4 of 5 rows fit at 800px. · An optional
  one-line `summary` on the feature manifest (core: `Feature.summary`,
  passed through `hub.installedFeatures`, falling back to the description).
  Settings shows it clamped to 2 lines with the full text on hover; the
  description stays for agents. All five
  rows now fit, also with the restart notice showing.
- ✅ **major** · Settings · `settings-restart-1280-light` · The restart notice
  took a third of the dialog with two paragraphs of `pnpm` instructions. ·
  One short paragraph: what changes, then Ctrl+C, start again, reload.
- ✅ **major** · Settings · `settings-1280-light` · Rows were in installed
  (alphabetical) order, so the first rows were locked features and the one
  optional feature sat in the middle. · `hub.installedFeatures` lists the
  default set first, in its order (Projects, Sessions, Harness, Library),
  then the rest (Lead).
- ✅ **minor** · Settings · `settings-1280-light` · Labels were capitalized
  ("Harness") but the "Needs …", "Needed by …" and restart lines used
  lowercase names. · One `title()` for every place a feature is named.
- ✅ **minor** · Settings · `settings-420-dark` · The "Needed by" line used
  lowercase names and a semicolon. · "Needed by Library: turn that off
  first." It stays an instruction: the switch is disabled, so this line is the
  only way to learn how to unlock it.
- **nit** · Settings · `settings-420-dark` · Below `md` the Settings gear is
  inside the sidebar sheet only (plus the palette). Fine for a rare action;
  left as it is.

### The lead

- ✅ **major** · Lead chat · `lead-1280-light` · The chat opens with the
  internal greeting prompt shown as the user's own message ("Say hello to the
  user … (lead_visible)"), naming a tool the user never sees. · `OPENING` is
  now written as the user would say it: "Hi. What can you do for me here, and
  which projects can you see?"
- ✅ **major** · Lead, first run · `before-empty/lead-1280-light` · "It sees no
  projects yet: choose them under Projects it sees." named the next step
  without a way to take it (rule 8). · A "Choose projects" button beside
  "Start the lead", the primary one while the lead sees no projects; the line
  says only how many projects it sees.
- ✅ **minor** · Lead projects, no projects · `before-empty/lead-projects-420-dark`
  · "Add a project folder under Manage projects" with no button. · An "Add a
  project folder" button opening the projects view, as the harness view's
  empty state does.
- ✅ **minor** · Lead section · `home-1280-light` · The sidebar entry "Open" did
  not say what opens. · "Chat".
- **minor** · Lead chat · `lead-1280-light` · The composer offers the
  permission mode ("Ask before edits") for a session with no edit tools. ·
  Proposal (below); the session view is layer 1.
- **ok** · Lead projects, many and long names · `lead-projects-1280-dark`,
  `lead-projects-420-dark` · Names are short folder names; long paths
  truncate in one line with the full path on hover (rule 4).

### Harness: Library, New file, copy

- ✅ **minor** · Harness Library · `harness-1280-light` · Every library row
  repeated the `dev-hub:` prefix the section line already explains. · Rows
  show the item's own name; the section line keeps `dev-hub:<name>`.
- ✅ **minor** · Copy dialog · `copy-dialog-1280-light` · The title repeated
  the prefix ("Copy dev-hub:review-pr to a project"). · "Copy review-pr to a
  project".
- ✅ **minor** · Copy dialog · `copy-clash-420-light` · "Saved as …" broke
  mid-word ("folde r") from `break-all`. · `break-words`.
- ✅ **minor** · Copy dialog and New file · `copy-clash-420-light`,
  `copy-refused-1280-light` · Refusals showed as the verb wrote them, starting
  in lower case. · The harness UI's `errorText` starts the sentence with a
  capital.
- ✅ **minor** · New file · `new-library-420-dark` · Each "Where" option was
  "Label: hint", so at 420 the chosen one was cut off ("Library: dev-hub's
  library, offered in every sessi…"). · Options show the label; the chosen
  scope's hint shows under the select.
- **nit** · Copy dialog · `copy-clash-420-light` · The clash message carries
  the full absolute path, three lines at 420. Kept: it says where the file
  is, which the user needs to decide.
- **ok** · Row menu · `row-menu-420-light` · "…" shows on hover and focus and
  always on touch; the same action is in the right-click menu.
- **ok** · Copy success · `copy-success-1280-dark` · The copy opens beside the
  library in the right pane (over the center at 420), as its feedback.
- **unreachable** · Copy dialog with no projects · The harness view shows "No
  projects yet" before any library row, so the dialog can't open without a
  project.

### How they fit the shell

- **ok** · Sidebar order · `home-1280-light` · Lead first, then sessions,
  harness and projects, as `DESIGN.md` describes.
- **minor** · Sidebar · `home-1280-light` · With many sessions the Harness and
  Projects sections scroll below the fold. · Proposal (below).
- **minor** · Lead and its sessions · `home-1280-light` · Sessions the lead
  starts open on the right (`hub.openView`); getting back to the lead is the
  sidebar's "Chat". The sidebar doesn't show the lead's own status (running,
  waiting). · Proposal (below).
- **nit** · Sidebar · all · Sidebar entries show no "current" state for the
  view in the center. Shell-wide (layer 1), left as it is.

- ✅ **minor** · Library copy across views · `settings-1280-light`,
  `harness-1280-light`, `new-library-420-dark` · Settings, the Library group
  and the New dialog described the library three ways. · One phrasing: "Your
  skills and agents, offered in every session dev-hub starts" (and "Your
  library, …" as the scope hint).

## Fresh-eyes review

A reviewer subagent read the after-shots and the diff. Acted on:

- `vp check` red on formatting: fixed.
- A feature without `summary` would show its whole agent description
  unclamped: the Settings line clamps to 2 lines with the full text on hover.
- "Needed by …, so it stays on" didn't say how to unlock the switch: back to
  "turn that off first".
- The copy dialog's title used the frontmatter name while "Saved as" used the
  file name: the title uses the file name the verb copies.
- Refusals were capitalized in the harness only: the lead's `errorText`
  matches, and both end the sentence with a full stop.
- The Settings list cut the last row at 420 with the restart notice: the
  list's height cap went from `max-h-96` to `max-h-120`; the cut row now
  shows the list scrolls.
- Library copy inconsistent across views; the lead's "Start" primary while it
  sees no projects; "One Claude" vs "One Claude session": all aligned.
- The opening message read like a prompt: shortened to "Hi. What can you do
  for me here, and which projects can you see?"

Answered, not changed:

- "Copy" stays enabled after a refusal: a clash belongs to one project, so
  picking another one and copying again is a valid retry. (Round 3: Copy is
  off while the refusal shows; choosing another project clears it.)
- Library kind badges (Skill, Agent) look like scope badges: the same `Badge`
  in the same place on purpose; the group heading says which it is. Nit.
- "Add a project" (sidebar, layer 1) vs "Add a project folder" (harness and
  lead): the new views follow the harness; the sidebar is left as built.
  (Round 3: the sidebar says "Add a project folder" too.)

## Scores

Not scored: impeccable's critique and audit were not run in this review, so
the scores and the "no audit failures" line once written here had nothing
behind them (corrected in LOCAL-19).

## Proposals (not built)

1. The lead's composer hides the permission-mode picker (it has no edit
   tools), in the session view's composer by profile.
2. The Lead sidebar entry shows the lead's status (Needs you, Running) like a
   session row, so its waiting work is never missed.
3. Sessions in the sidebar get a height cap or collapse, so the Harness and
   Projects entries stay in view; or those two move above Sessions.

## Round 2 (LOCAL-15)

The issues left after LOCAL-12 was checked, all fixed in one pass. Shots:
`/tmp/design-polish-2-shots/{before,after}` (populated), `before-empty` and
`after-empty`, `after-lead-running` (the lead busy), named
`<view>-<width>-<scheme>.png`; `settings-*` and `sheet-420-*` come from a
Playwright script opening the dialog and the phone sheet.

- ✅ **blocker** · Sidebar · `home-1280-light` · With 8 sessions at 1280×800
  the Harness and Projects sections were below the fold, so their headers
  were unseen. · A sidebar section can be `fill` (`SidebarSection.fill`,
  core): it shrinks to the panel's spare height and scrolls on its own; the
  Sessions section is one. Chosen over moving Harness and Projects above
  Sessions: the shell order stays as D15 and `DESIGN.md` describe (the lead
  first, then sessions), sessions stay where the eye goes first, and the
  short sections keep their headers in view at any session count. The panel
  still scrolls as a whole when even the minimum doesn't fit. The list's last
  visible row is cut on purpose as a scroll cue; round 3 fades it out so it
  reads as one.
- ✅ **major** · Lead section · `after-lead-running/harness-1280-dark` · The
  Lead's "Chat" entry showed no status. · It shows "Needs you", "Running" or
  "Error" like a session row (a label in a status tone); `lead.visible` now
  gives the lead session's status and the entry follows `sessions.upserted`.
- ✅ **major** · Sidebar · `home-1280-light` · Nothing marked the view open in
  the center. · Entries set `aria-current="page"` while their view is shown
  (`useShownIn`, core); the shell's sidebar styles every such entry as a
  selected session row, so each section gets it.
- ✅ **major** · Settings · `settings-420-light` · The list's `max-h-120` cut the
  last row mid-line. · The dialog is a flex column capped at the window
  (`max-h-11/12`); the list takes `min-h-0 overflow-y-auto`.
- ✅ **minor** · Settings · `settings-1280-light` · Titled "Features" though the
  gear says "Settings". · Titled "Settings", with "Features" as the section
  label and its explanation under it.
- ✅ **minor** · Harness · `harness-420-light` · The toolbar's "Settings" didn't
  match its view, "Claude settings", and at 420 the select sat alone on a row.
  · "Claude settings"; the select grows into the row's spare width
  (`flex-1 min-w-0`, capped at `max-w-64`), sharing the row with the actions.
- ✅ **minor** · Lead chat · `home-1280-light` · The composer offered a
  permission mode to the lead, which has no edit tools. · A session started
  with a profile carries `hubToolsOnly` (sessions, from the stored profile);
  the composer hides the picker and Shift+Tab's mode cycle for it. Nothing
  names the lead.
- ✅ **minor** · Lead, first run · `after-empty/lead-1280-light` · The empty
  state sat at the top, and with no project at all "Choose projects" led to
  an empty checklist. · Centred like the harness's; with no projects, "Add a
  project folder" is the main action and "Choose projects" is left out.
- **answered** · Lead chat · The composer placeholder stays "Message
  Claude…": the lead is Claude, the pane title already says "Lead", and naming
  it would make the sessions view know the lead or grow a per-profile name for
  one line of copy.
- ✅ **nit** · Harness · `harness-420-light` · Badges sat in a wide gutter at
  420. · The row's room for its "…" menu is tighter below `@md`.
- ✅ **nit** · Settings · `settings-1280-light` · "Needs …" named features in
  manifest order ("Sessions, Harness, Projects"). · In the list's order.
- ✅ **nit** · Settings at 420 · `sheet-420-light` · The gear was an unlabelled
  icon in the phone sheet, the only way there besides the palette. · The
  sheet's button reads "Settings".
- ✅ **nit** · Copy dialog · The clash message carried the full absolute path.
  · Paths in the target project show from its name
  (`billing-api/.claude/skills/…`); the full message is on hover.
- ✅ **doc** · This file said Settings shows the summary unclamped and quoted an
  older opening message; both corrected above.

## Round 3 (LOCAL-16)

The final round: six leftovers found when LOCAL-15 was checked. Shots:
`/tmp/design-polish-3-shots/{before,after}` (populated) and `before-empty`,
`after-empty`, named `<view>-<width>-<scheme>.png`; `settings-*`, `sheet-420-*`
and `copy-clash-*` come from a Playwright script opening the dialog, the
phone sheet and a second copy of `review-pr` into `billing-api`.

- ✅ Sidebar · `home-1280-*` · The cut last row looked like a rendering bug. ·
  A fill section's edges fade while rows sit past them: core's `scroll-fade-y`,
  a scroll-driven alpha mask (no colour, at most 2.5rem); scrolled to the end
  the last row is whole. Browsers without scroll-driven animations (Firefox
  today) fade both edges always.
- ✅ Lead, first run · `after-empty/lead-*` · "Start the lead" showed with no
  projects. · Hidden like "Choose projects"; "Add a project folder" is the one
  action.
- ✅ Settings · `settings-*` · "Saved as you make them" over "applies when
  dev-hub restarts" read as a contradiction. · One visible line: "Each change
  is saved at once and applies when dev-hub restarts."; the dialog
  description is `sr-only`.
- ✅ Copy dialog · `copy-clash-*` · Copy repeated the same refusal. · Copy is
  off while the refusal shows; choosing another project clears it.
- ✅ Phone sheet · `sheet-420-*` · The labelled Settings button crowded the ×
  and sat higher. · It moved into the sheet's footer as a row like
  "Notifications off"; the header keeps the logo and the ×.
- ✅ Labels · `after-empty/home-*` · "Add a project" in the sidebar. · "Add a
  project folder" everywhere; the line above it reads "Sessions start in a
  project." so the two don't repeat.

## Round 4 (LOCAL-19): LOCAL-18's harness pages

The first pass with the tightened `design-review` skill, over the pages
LOCAL-18 redesigned: the harness view (skills, agents, rules, library), Claude
settings, the file view and the Markdown Preview / Code viewer. LOCAL-18's
asks were the bar: no cramped layouts, nothing cut off without a tooltip that
shows it in full, readable descriptions and formatted values, Preview / Code
wherever Markdown shows.

Shots: `/tmp/design-review-local19/{before,after}` (populated, port 11170) and
`before-empty` (`--empty`, port 11171), named `<view>-<width>-<scheme>.png`.
Dialogs, tooltips, Code and Edit modes and full-length pages came from a
throwaway Playwright script (`/tmp/l19-tools/extra.mjs`). Every shot opened is
listed in `shots-opened.md` there, with each view's loading and error state.
The critique and audit per view are in `critique/<view>.md`; impeccable ran in
this context (its sub-agents aren't installed) and its detector found
nothing.

### Scores

Quoted from `critique/`; heuristics before the fixes, audit in brackets.

- Harness view: 29/40 (13/16)
- Claude settings: 27/40 (14/16)
- File view: 26/40 (14/16)
- Markdown viewer: 22/28, three heuristics n/a (14/16)

No after scores: the review is one pass, and re-scoring would be a second.

### Findings

Severity · view · shot · what is wrong · fix. ✅ fixed in this pass.

- ✅ **blocker** · Harness, settings · `harness-tooltip-420-light` · The tooltip
  with a cut description's full text was `max-w-md` (448px), wider than a 420
  screen, so its own text ran off the edge. · `max-w-sm` with collision
  padding: it fits any 420 screen.
- ✅ **major** · Claude settings · `settings-1280-light` · The page never named
  its project; opened alone or restored after a restart, two projects'
  settings looked alike. · A line on top: "What Claude Code uses in
  billing-api, merged from the settings files below."
- ✅ **major** · Claude settings · `settings-full-1280-light` ·
  `permissions.defaultMode` showed the raw `acceptEdits`. · The mode's name as
  the composer shows it ("Accept edits"), with the raw value beside it in mono.
- ✅ **major** · File view · `file-error-420-light` · A file that is gone
  showed a message written for agents ("… (see harness.list)") with the whole
  absolute path, and only Retry. · `harness.read` and the edit verbs say the
  path "is not among this project's skills, agents and rules (harness.list
  lists them); it may have been moved or deleted"; the view drops the hint for
  agents, writes the path from the project's name and offers Close beside
  Retry.
- ✅ **minor** · Claude settings · `settings-error-1280-light` · A removed
  project showed `There is no project with id "nope"` and a Retry that can't
  help. · An empty state, "This project is no longer in dev-hub", with Close.
- ✅ **minor** · Harness · `harness-full-1280-light` · A rule's description
  kept its Markdown ("(`amount_cents`)"). · A rule's summary drops code ticks,
  emphasis marks and link syntax.
- ✅ **minor** · Markdown viewer · `split-harness-file-1280-light` · Stacked
  frontmatter (right pane, 420) put each key as near the value above as its
  own. · More room above each key than between key and value.
- ✅ **minor** · File view, editing · `file-skill-edit-1280-light` · The
  editor's text was bigger than the Code view's. · The same `text-xs`.
- ✅ **minor** · Setting dialog · `settings-edit-dialog-1280-light` · Editing a
  setting kept "Dotted, as the list names it" under a key that can't change,
  and dropped what the setting does. · The setting's description shows there.
- ✅ **minor** · Remove a setting · `settings-remove-1280-light` · "A lower
  file's value, if any, takes over" though the view knows it. · It names it
  as the list shows it ("claude-sonnet-5-5 from the project file takes
  over."), says the winning value stays when a lower file's goes, and names
  Claude Code's default when nothing is left.
- ✅ **minor** · Setting dialog · `settings-list-dialog-1280-light` · The file
  choice said "Personal: ~/.claude/settings.json" while the page listed the
  file Claude Code really reads (here a `CLAUDE_CONFIG_DIR`). · The options
  show each file's own path, written short as on the page.
- ✅ **minor** · Claude settings · `settings-row-hover-1280-light` · A value
  row's "…" showed only while its key line was hovered. · It shows while any
  of the row is hovered.
- **minor** · Claude settings · `settings-full-1280-light` ·
  `includeCoAuthoredBy` is deprecated and only its schema text says so. ·
  Proposal (below).
- **nit** · Harness · `harness-few-1280-light` · Library rows repeat a
  "Library" badge under the Library heading. Kept: the badge's tooltip
  explains the scope as on every other row.
- **nit** · Markdown viewer · `file-agent-1280-light` · `tools: Read, Grep,
  Glob` (a comma string) shows as text while a YAML list shows as chips. Kept:
  splitting strings would break `Bash(git add, commit)`.
- **nit** · Markdown viewer · `file-rule-1280-light` · h1 and h2 render the
  same size. Kept: `DESIGN.md` has no display sizes.
- **nit** · Claude settings · `settings-full-1280-light` · A hook's matcher
  shows as the regex `Edit|Write`. Kept: it is the value people type.
- **unreachable** · Harness error, settings empty · `projects.list` and
  `harness.list` don't fail on demo data and an unknown project falls back to
  the first; the user's own settings always give values. Read from the code:
  both show `LoadError` with Retry, and "No settings" names the next step.
- **ok** · Loading · every view shows a `Skeleton` (`RowsSkeleton`).

A regression caught in the after shots: the permission mode's wrapper was
`inline-flex`, which dropped the "Wins over" values' line-through; only a
value with a note gets the wrapper now.

### Fresh eyes

A reviewer subagent got the skill's fixed brief: the after shots,
`DESIGN.md`, `PRODUCT.md` and the `dev-hub-ui` rules, with no diff, no
findings and no fix list. Its five problems:

- ✅ Errors and the gone states used red text and a Retry that can't help: the
  removed project is an empty state with Close (above). The red `Alert` for
  load errors stays: it is the stock `destructive` alert every view uses;
  moving errors to the `danger` tone is a proposal (below).
- ✅ Row actions seemed missing: a value row's "…" now shows while any of the
  row is hovered (above); it already showed on focus and always on touch.
  Project files have no row actions (a click opens them), so their rows keep
  the "…" button's place to line the badges up.
- Setting rows show the key, then the description, then the value: a
  proposal (below); LOCAL-18 chose descriptions in view.
- ✅ The dialog named a different file than the page: fixed (above).
- Answered: the sidebar didn't mark the harness as shown in these shots
  because the shots opened it with a `projectId` the app never passes; opened
  from the sidebar or the palette, the entry is marked.

A second, separate reviewer read the code (core's `Markdown.tsx` changed).
Acted on: rule summaries stripped emphasis inside code spans
(`` `**/*.ts` `` became `/*.ts`) and cut links whose URL has parentheses;
the verb message dropped the agents' next step and claimed every unknown path
"was moved"; removal from a file that doesn't win said a lower value takes
over; the removal sentence used raw values; Retry on the gone project didn't
reload the project list. All fixed, each with a test.

### Proposals (not built)

1. Load errors in the `danger` status tone with an icon instead of the red
   `destructive` alert, in core so every view follows (`DESIGN.md` keeps
   `destructive` for buttons).
2. Setting rows lead with key and value on one line and keep the schema
   description below or on hover, for scanning what is in force.
3. A "Deprecated" badge on settings Claude's schema marks deprecated
   (`includeCoAuthoredBy`), passed through `harness.settings`.
4. `pnpm shots` learns dialog, tooltip, Code-mode and full-length states:
   this round needed a throwaway Playwright script again for 40 of its 92
   before shots.

### Before / after pairs

Same file name in `before/` and `after/`: `harness-tooltip-420-*`,
`settings-*`, `settings-full-*`, `settings-error-*` (populated demo),
`file-error-*`, `harness-full-*`, `split-harness-file-*`, `file-agent-420-*`,
`file-skill-edit-*`, `settings-edit-dialog-*`, `settings-list-dialog-*`,
`settings-remove-*`; `settings-row-hover-*` is after only.

## Round 5 (LOCAL-20): Claude settings made clear, a wider pane minimum

The Claude settings page was still confusing after LOCAL-18 and LOCAL-19, and
page contents got squeezed in narrow panes. One pass with the `design-review`
skill. Shots: `/tmp/l20-review/{before,after}` (port 10150) and
`before-empty`/`after-empty` (`--empty`, port 10151), named
`<view>-<width>-<scheme>.png`; `settings-full-*` are full-length (3200px),
`center-min-*`, `right-min-*`, `small-window-*` and `window-*` set the pane
sizes (`/tmp/l20-tools/sized.mjs`). `shots-opened.md`, `findings.md` and
`critique/{settings,shell-panes}.md` are there.

### What the page is for (the ticket's questions)

- **What people come for:** "why did that session ask (or not)?", "what may
  sessions do without asking, what is refused?", "which model?", "which hooks
  run?", "which MCP servers and plugins are on?", "which variables do sessions
  get?", "which file do I edit to change X?".
- **Order:** the page answered in the files' order (alphabetical dotted keys,
  grouped by their first part), so the most frequent question needed four
  scattered permission rows read together, with no summary.
- **What's in force and why:** each value had its file badge and a "Wins
  over" line, but the files' order was explained only at the bottom, lowest
  first.
- **Words:** Claude Code's keys and schema text written for the schema ("List
  of permission rules for allowed operations"), `PostToolUse` alone, "Read" as
  a file state beside the Read tool.
- **Noise:** 3-line schema descriptions on every row, "N items, joined from
  every file" on every list, repeated `env.`/`hooks.`/`permissions.` prefixes,
  a key count.
- Found by the code review: dev-hub passes each session its own permission
  mode (`features/sessions/host.ts`), so `permissions.defaultMode` only sets
  where `claude` in a terminal starts. The page now says so.

### Scores

Quoted from `critique/`, before the fixes: Claude settings 24/40 (audit
17/20); shell panes at their minimum 26/40 (17/20). Not re-scored: one pass.

### Changes

- ✅ **major** · Claude settings · `settings-full-1280-light` · A summary on top
  in two sentences: the model and its file, the permission rules every session
  follows, that a session's mode is picked in its composer and where `claude`
  in a terminal starts; then the files' order, highest first.
- ✅ **major** · Claude settings · `settings-full-1280-light` · Sections by
  question: Permissions (default mode, allow, ask, deny, additional
  directories), Model and other settings (model first), Hooks, MCP servers and
  plugins, Environment variables, then Settings files, highest first
  (`settings-words.ts`).
- ✅ **major** · Claude settings · `settings-1280-light` · Plain names for the
  common keys with Claude's key beside them in small mono, the value straight
  under the name, plain hints (the permission mode's meaning in the
  composer's words) and other schema text cut to 2 lines with the rest on
  hover; hook events named plainly ("After a tool runs", `PostToolUse`).
- ✅ **major** · Shell · `right-min-settings-1280-dark`,
  `center-min-harness-1280-light` · Panes could shrink to 320 / 280px, where
  views break keys mid-word, wrap toolbars and cut status. One minimum,
  `PANE_MIN_WIDTH = 420` in `web/src/shell/Pane.tsx`: the width of the
  phone shots every view is built and checked at. The panels can't be
  dragged below it, and the pane's content keeps it. Where the window can't
  fit the sidebar and two panes at 420, the library first takes the
  sidebar's room (`small-window-800-*`: it collapses), then the content
  scrolls sideways by the few pixels left (`window-1000-*`: 403px panes).
  Phones are unchanged: there the pane is the screen.
- ✅ **minor** · Repeated notes, prefixes and the key count dropped; each
  section says once that lists join. "Deprecated" badge from the schema text
  (LOCAL-19 proposal 3). File states: "No file" (neutral) and "Ignored"
  (danger); a file that is read gets no badge. The demo seeds an MCP server and
  a plugin so the section shows.

### Fresh eyes

The blind reviewer (shots, `DESIGN.md`, `PRODUCT.md`, the `dev-hub-ui` rules
only) said from the shots that the page shows "the settings Claude Code
sessions there actually run with, after combining all the settings files",
and that a value's file is the chip on its row, ordered by the summary's
sentence, with "Wins over" for what it overrides. Its problems:

- ✅ The chip's file was ~1500px away: the summary now names the four layers
  and says their paths are under Settings files; the chips' tooltips carry the
  path.
- ✅ Descriptions cut to one line, Deprecated guidance included: 2 lines.
- ✅ The summary's "Default" chip looked like a file and pills broke the
  prose: plain "(local file)", "(Claude Code's default)".
- ✅ "Found" in the success tone: dropped.
- **Answered** · The `--empty` shot (no project at all) says "This project is
  no longer in dev-hub": the settings view opens only from a project, so with
  none it is reached only by a stale view, which is the gone case.

### Code review

Acted on: the summary named `defaultMode` as the sessions' mode (wrong for
dev-hub sessions); auto and the other modes now use the composer's wording;
the summary's rule count and the row's count both count items in force; the
unused `attribution`/`statusLine` names removed (they are objects, split into
leaves); the MCP hint says the servers themselves are set elsewhere; the
additional-directories hint no longer promises edits; the filter matches
values and hints; section ids come from `useId` so two panes don't clash; the
raw link and the "hover" claim in the summary are gone; view tests cover the
sections, the filter and the Deprecated badge. Answered: the 1040px the three
minimums need was checked live (above); a saved layout under the old
minimums is clamped by the library on load; bypass mode keeps the composer's
"runs every tool call without asking".

### Left for the person

1. The MCP servers actually configured (`.mcp.json`, `~/.claude.json`) aren't
   listed: no verb reads them yet.
2. The badge column on settings rows stops short of the card edge (room for
   the "…" menu), as before.
3. When the window shrinks the sidebar collapses to make room and stays
   collapsed after the window grows again (the toggle brings it back).

# Settings: projects, project settings, and the card and page layouts (LOCAL-60)

Three changes to the Settings dialog (`web/src/shell/Settings.tsx`):

1. Picking which projects you have is kept apart from one project's settings.
   Each project gets its own page, with a list of the parts features add.
2. Every Settings page uses shadcn controls from `@dev-hub/core/ui`, never
   native ones.
3. Core's generic form lays out a customisation's `conditions` fields (the
   ticket card's slots, the ticket page's sections) on a board you edit
   directly. The board has a live preview that the feature draws.

Asked for by the owner, 2026-11-30. Scope: what exists now. Nothing here adds
a setting, and settings outside the dialog and themes stay as they are.
Choices marked **Decided by the builder** wait for the owner's review.

## 1. Projects and Project settings

Split into two pages of the navigation by T-18 (2026-12-03): one place for
the list of projects, one for changing a project's settings, starting from
choosing the project.

### What you see

```
Settings                │ Projects
GENERAL                 │ The folders you work in with Claude: add one, rename it, …
  Features              │ ─────────────────────────────────────────────────────────────
  …                     │ Add a folder  [ ~/code/my-repo        ] [Browse…] [Add]
WORK                    │ ┌───────────────────────────────────────────────────────────┐
  Projects  ◀           │ │ ▢ dev-hub   ~/code/dev-hub               Settings ›  ✎  🗑 │
  Project settings      │ │ ▢ guild     ~/code/guild                 Settings ›  ✎  🗑 │
  Schedules             │ └───────────────────────────────────────────────────────────┘
                        │ › Show 1 hidden project
```

```
Settings                │ Project settings
…                       │ Choose a project, then what each feature holds and shows there.
WORK                    │ ──────────────────────────────────────────────────────────────
  Projects              │ [ dev-hub ▾ ]   ~/code/dev-hub
  Project settings ◀    │ ──────────────────────────────────────────────────────────────
  …                     │ SESSIONS         │ Ticket card                     Default
                        │   Summaries      │ What a ticket's card shows …
                        │ TICKETS          │ ┌ Start ─────┐┌ Below ───────┐ │ Preview
                        │   Structure      │ │ key        ││ state        │ │ …
                        │   Card  ◀        │ └────────────┘└──────────────┘ │
```

- **Projects** (`SETTINGS_PROJECTS`) is the project list and nothing else,
  drawn by the projects feature as a `settingsParts` entry. You add a folder
  (typed or browsed), and each row has **Settings ›** (that project on
  Project settings), **Edit** and **Remove** (which asks first). Edit is a
  dialog for what belongs to the link: the name, the folder (`projects.update`,
  which keeps the project's id) and **Hidden** (`projects.setHidden`). Only a
  project with no sessions moves to another folder: Claude Code keeps a
  session's transcript by its folder, so a moved one couldn't resume. The
  verb asks `sessions.list` and refuses when it can't tell. Hidden
  projects, dev-hub's own folders such as the lead's among them, fold under
  "Show N hidden projects". The sidebar and the pickers leave them out.
- **Project settings** (`SETTINGS_PROJECT_SETTINGS`) starts with a **project
  picker** (a shadcn Select of the projects) and the project's folder. Under
  it, a second navigation lists the project's **parts** in groups, and the
  chosen part shows beside it. With one project the picker still shows, and
  names it.
- **Which project.** The item names it (`projectSettingsItem(project,
  part?)`). Without one (the navigation, the palette) it is the project chosen
  last, kept in localStorage (`dev-hub.settings.project`), or the first
  project when that one is gone. With no projects the page says so and offers
  "Add a project" (Projects, at its add field).
- **Switching project keeps the part.** You stay on "Card" when the other
  project has one, and otherwise go to the first part. Switching goes through
  `openSettings`, so a part with an unsaved draft (`useUnsavedSettings`) asks
  before it is left.
- **Deep links.** `openCustomisation` and
  `openSettings(SETTINGS_PROJECT_SETTINGS, projectSettingsItem(...))` open the
  page with the project picked, at the part. A project's item given to
  `SETTINGS_PROJECTS` (where project settings used to be) goes to Project
  settings, so older calls keep working.
- **On a phone** you go one level at a time: Settings' pages, the project's
  parts, then one part. A back control takes you up a level.

**Decided by the builder (LOCAL-60), kept:** a page per project with its own
navigation, rather than a project's parts as entries in the main navigation.
Five projects with five parts each would put 25 entries there, and the
entries would mean nothing until a project is picked. T-18 moved the list and
the project's page into separate entries: the main navigation still holds one
entry per page.

**The picker comes from the sidebar tree's roots.** The shell knows
projects only through the tree's root nodes (`kind: "project"`), the same ones
the sidebar's switcher shows. Core still names no feature. A hidden project
is not a root. It can still be opened by id, and its page shows the `label`
that `openCustomisation` was given.

**Not built (not in scope):** reordering the list.

### How a feature adds a part to a project's page

A feature's part reaches the page in one of two ways. Core merges both into
the page's navigation. Groups are named after the feature ("Tickets") unless
the part gives a `group`.

1. **A customisation (P8).** Every customisation a running feature registers
   is a part, `<feature>.<name>`, listed in registration order and edited by
   core's generic form. Nothing more is needed: tickets' structure, card and
   page and sessions' summaries appear this way.
2. **A part of its own:** `defineFeatureUi({ projectSettings: [...] })`, for
   per-project settings that are not a customisation. A connection to an
   outside tracker and its field mapping (LOCAL-61) are this kind of part:

   ```ts
   projectSettings: [
     {
       id: "linear.connection", // unique; the Settings item names it
       title: "Linear", // its entry in the page's navigation
       group: "Tickets", // optional; default: the feature's name
       order: 10, // optional; lower first within its group
       icon: TicketsIcon, // optional
       Part: ({ project }) => <ConnectionForm project={project} />,
     },
   ];
   ```

   The part draws only its content, with its own loading, empty and error
   states. The page draws the part's title and the project bar. A part with
   a draft calls `useUnsavedSettings`. Open a part from code with
   `openSettings(SETTINGS_PROJECT_SETTINGS, projectSettingsItem(project, "linear.connection"))`.

The projects feature added **General** this way until T-18. Its name, folder
and removal are link data, now edited on the Projects list.

## 2. shadcn controls everywhere

An audit of every Settings page, the shell's and each feature's, for native
or hand-made controls:

| Page (file)                                       | Was                                                                                     | Now                                                                                                                                  |
| ------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Projects: customisation form (`Customise.tsx`)    | `NativeSelect` for enum values, a record's enum, an entry's part, tone, condition parts | `Select`; tone a `ToggleGroup`; adding a part a `DropdownMenu`                                                                       |
| Agents (`Agents.tsx`)                             | `NativeSelect` for the agent                                                            | `Select`                                                                                                                             |
| Lead (`LeadSettings.tsx`)                         | `NativeSelect` for the number of notes                                                  | `Select`                                                                                                                             |
| Linear (`LinearSettings.tsx`)                     | `NativeSelect` for project, workspace, team                                             | `Select` (with a placeholder where nothing is chosen)                                                                                |
| Schedules (`SchedulesSettings.tsx`)               | `NativeSelect` for project, unit, permission mode                                       | `Select`                                                                                                                             |
| Notifications (`Notifications.tsx`)               | `NativeSelect` for when to notify                                                       | `Select`                                                                                                                             |
| Features, Account, Projects list, Agent make-up   | Already shadcn (`Switch`, `Input`, `Button`, `AlertDialog`, `Item`)                     | Unchanged                                                                                                                            |

**Kept, and why:**

- `Input type="time"` and `Input type="number"` (Schedules): these are
  shadcn's `Input`. shadcn has no time picker that isn't built on a date
  calendar, and the browser's time field is accessible and localised.
- `Input type="password"` (Account, Linear): shadcn's `Input`.
- The Agents page's tools table is `div`s with table roles (`role="table"`)
  holding shadcn `Switch`es. It is a layout, not a control. Moving it to
  shadcn's `Table` is a separate change.
- Native selects outside the dialog (ticket page, new room, new session,
  harness dialogs) are out of scope (the ticket: "settings outside the
  modal").

## 3. The ticket card and ticket page settings

### What the person is doing

They are not editing a list. They are deciding what a card or a page looks
like: which pieces show, where, in what order, and sometimes only when
something holds. The old form showed each slot as a list of native selects
(part, tone), with condition rows under each. You had to picture the result
yourself. guild had the same problem in a richer form: its audit found card
labels shown for empty values, rows that looked clickable but did nothing,
and a preview added late (LOCAL-41: about 6,600 lines for guild's
configurable views).

### The layout board (core's generic form)

When a customisation has `conditions` fields, the generic form draws them
together as one **layout board**:

- **One box per field**: the card's Start, End and Below; the page's single
  Sections. Each box shows the field's label and description, then its
  entries in order.
- **Each entry is a row** with a drag grip, the part's name (in its tone
  when it has one), and its rule in words: "Always", or "Only when State is
  done and Plan has a value". A part whose name is gone is marked.
- **Direct manipulation.** Drag a row to reorder it or to move it to another
  box. Drag a part from **Not shown** into a box, or drag a row out to Not
  shown. The same moves are in each row's "…" menu (Move up, Move down,
  Move to <box>, Remove), so the keyboard and touch can do everything.
- **Not shown** lists the offered parts that no box names. It uses the
  feature's words when it registers `unplaced` ("Fields left out fold under
  More fields"). Each part in it has an "Add to <box>" menu, and each box an
  "Add to <box>" menu of them. A part already placed isn't offered again: a
  second copy needs a rule on every copy, which a bare add would break. A
  document that already holds copies shows them as they are.
- **Dropping**: a row dropped on an earlier row goes before it; on a later
  row of its own box, after it (moving down); on a box's end strip, last.
  Letting go over nothing moves nothing.
- **Editing a row's rule and tone** opens under the row. The tone is a
  `ToggleGroup` of swatches, with no tone first. The conditions read as a
  sentence ("Only when [State] [is] [done]", "and …") built from shadcn
  `Select`s.
- **A live preview**, when the feature registers one, sits beside the board
  (below it when narrow). It draws the **draft**, so you see each change
  before saving.
- **Defaults stay the starting point.** A badge says "Default" while the
  project has set nothing. Save and Reset to default work as before (reset
  asks first). A draft changed elsewhere can't be saved until it is
  reloaded, as before.

Other kinds (`boolean`, `enum`, `text`, `records`) keep the form they had,
with shadcn `Select`s in place of native ones. A list of records with three
fields or more stacks one block per record when narrower than 520px (a
phone), instead of a grid that scrolls sideways. A registration's
description (written for the lead too) folds to two lines with "More about
this". The board's rows keep their keys while they move, so a keyboard
user's focus stays on the moved row's menu.

**Decided by the builder: improve core's generic form, with a feature
preview, rather than an editor in tickets.** P8 and the "Not planned" list
rule out per-section editors. The board knows only the schema: `conditions`
fields, their parts and subjects. Any feature that registers a layout gets
it. The one feature hook is the **preview**:

```ts
defineFeatureUi({
  customisationPreviews: [{ name: "card", Preview: CardPreview }],
});
// Preview: ComponentType<{ project: string; document: Record<string, unknown> }>
```

A preview only draws a document. It edits nothing and saves nothing, so
customisations stay data, edited in one form. Core finds a preview by
`<feature>.<name>`. A feature that registers none gets the board without a
preview.

**Decided by the builder: drag and drop with `@dnd-kit/core`.** The
workspace already uses this library (the tickets board, the sessions tree).
The shell now depends on it too. Every drag has a menu equivalent.

**Decided by the builder: tickets' previews.**

- **Card**: up to three of the project's tickets (open first, latest first),
  drawn by `TicketCard` with the draft at the sidebar's width and clipped to
  the preview's box, or an example ticket while the project has none (a
  skeleton while tickets load). Conditions are evaluated as on the real card, so you can watch
  a rule hold on one ticket and fail on another.
- **Page**: one of the project's tickets, chosen in a Select. It shows the
  page's sections in order, as they would show for that ticket, then the
  fields that fold under More fields. It is an outline rather than the whole
  ticket page, so the preview stays light.

**Decided by the builder: one small registration field, `unplaced`.** It is
an optional sentence for the board's Not shown box, served on the item. It
is a label for people, and it is not part of the document.

## Not done, for the owner

- The registrations' descriptions are also the lead's documentation, so
  they stay technical ("field.<name>", "per slot"). A short line for people
  per customisation (a registration field, e.g. `summary`) would read
  better. That needs the owner's yes.
- The project list's rows keep their inline "Settings ›", edit and remove
  buttons. Remove asks to confirm, as before. Moving them to the shared row
  menus (RowMenus) is a separate pass.
- On a phone a project's part sits under two back controls (Settings' own,
  then the project's).
- On a phone the preview comes after the board.

## Sizes

At landing (against `7064084`, lock file left out): 45 files, +2,680 −637
lines. Of those, tests +663 −153 and docs +246 −10. One new dependency of
`@dev-hub/web`: `@dnd-kit/core` (already in the workspace). The shell's
`Customise.tsx` is about 1,130 lines, up from 600; `Projects.tsx` about 390,
up from 170.

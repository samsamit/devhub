# Sidebar, pass 2: one tree per project (LOCAL-59)

The Tickets, Rooms and Sessions sections below the sidebar's top area become
one tree: project → its tickets → each ticket's rooms and sessions. Rooms and
sessions with no ticket sit under the project, or in one of the project's
groups. Search results show under the search field in the top area.

Owner's decisions (2026-11-30, LOCAL-59): the user picks one project at a
time or several at once, remembered, applied at once; groups are per project.

## What the user sees

```
[ Search sessions        / ]      top area (pass 1), results open here
[ New ]
Needs you · Lead
dev-hub ▾              ⊞  …       one project: the row is the switcher
  ▸ T-12 Fix the login     ●      a ticket; open: its rooms and sessions
      Room: review crew  3        one line; its members fold into it (T-81)
      ● linked session
  ▸ Done (4)
  Room: spike                     a room with no ticket
  ▸ Closed rooms (2)
  ▸ Group: experiments  3         one of the project's groups
  ● a session
  ▸ Elsewhere (5)
```

With several projects at once, each project is a collapsible row with the same
content under it.

- A ticket's children: its linked rooms (each one line, its members folded in:
  `docs/specs/room-one-chat.md` 4) and
  its directly linked sessions. LOCAL-40's "ticket's sessions" (linked ones,
  their subsessions, linked rooms' members) are all under it, at the place
  that says why.
- A subsession stays under its parent session, wherever that is.
- Tickets off: project → groups, rooms and sessions. Rooms off: room members
  show as plain sessions where they would be without a room.

## How it is put together (core names no feature)

Core gets one slot, `defineFeatureUi({ sidebarTree })`, with four parts:

- **sources**: each is a small external store (`subscribe`, `getSnapshot`,
  optional `start` to load while the tree is shown). A snapshot lists
  **nodes** (`kind`, `id`, its own `parent`, or `null` for a root) and
  **claims** (`child` → `parent`): a feature moving another feature's node
  under one of its own. Tickets claims its linked sessions and rooms; rooms
  claims its members. A source also says whether it is loading or failed.
- **rows**: the component that draws a node of a kind (`{ id, count,
  children }`); the row decides where its children go (inside its own
  collapsible). Kinds are strings, like badges' `on`: `project`, `ticket`,
  `room`, `session`, plus a feature's own (`sessions.group`, `tickets.done`).
- **rootActions**: entries for a root row's menu (New session, New group,
  New ticket, New room, Manage projects).
- **Wrap**: wraps the whole tree, for what spans rows (sessions' drag and
  drop, its delete dialog and its error line).

Core's `core/client/tree.ts` merges the snapshots into one tree: a node goes
where a claim puts it, else where it says itself; a claim whose parent is
missing, or that would make a loop, is ignored; a node whose parent is missing
doesn't show. A node may be `hidden`: it is in the tree for claims but never
shows, nor does what they move under it (T-16: a ticket the sidebar's filter
leaves out takes its sessions and rooms out with it). A node may `keep` its
`place` (no claim moves it: a session in the person's own group) or keep in
`view` (a claim moves it only to a node that shows: a session waiting for the
person, or counted in Needs you, stays in its project's list while its ticket
is left out). A root may be `outside` (T-65): it is drawn by its feature's
own row elsewhere (the lead's entry in the top area, through core's
`TreeBranch`), never among the projects; what claims move under it counts as
shown, rows drawn there know it (`useTreeBranch`: a session names its
project), and a project's counts leave it out (`useDrawnOutside`). A node may
`folds` (T-81): what is under it, its own children and what claims move there,
gets no row (its own row stands for it, and has no chevron), yet stays in the
tree, so one that keeps in view stays put under it; `TreeShape.folded` lists
those keys, `treeShows` is false for them and `revealInTree` won't open them.
A room folds in its members, and keeps in view while it needs the person
(a session of it waits, failed or is unread), so
a filtered-out ticket gives it up to the project with its members still in it
(keep-view nodes move back ancestors first). A ticket's row opens at first while one of its sessions runs or
waits for the person. A parent's children come in source `order`, then the order the
source lists them; a node may carry its own `order` (the Done and Closed
folders, Elsewhere, sink to the end). Each parent's list of children keeps its
identity while it doesn't change, so a row re-renders only when its own
children do, and each row reads its own item (D13).

The shell (`web/src/shell/SidebarTree.tsx`) draws the roots: a project's row
is core's own (its name, the project's badges, the root menu), so features
add to it through `badges` (`on: "project"`: tickets' board button) and
`rootActions`. Keyboard navigation (arrows, Home, End, left and right) moves
to the shell and works across every feature's rows; a row's own keys (F2,
mod+Enter, mod+Backspace on a session) stay with its feature. Expansion is
remembered per node in core.

A feature switched off drops its sources, rows and actions with the next
`hub.features`, so its nodes go at once and the nodes it claimed go back to
their own place.

## Search

The search field's results (sessions.search) show directly under it, in the
top area, in a list of at most half the panel's height that scrolls on its
own; the tree stays in place below. Escape or the clear button empties the
field and closes the list. The New group button beside the field goes (see
groups below).

## Groups per project

A group belongs to one project (`sessions_groups.project_id`) and shows inside
that project's part of the tree. `sessions.createGroup` takes a `projectId`;
`sessions.moveToGroup` refuses a group of another project; a group's order is
kept among its project's groups. Moving a session into a group, from the menu
or by dragging, offers only its own project's groups.

## Decided by the builder (for the owner to review)

1. **Where the one-project / several-projects switch lives: in the sidebar,
   with the palette as the second way. No Settings toggle.**
   - One project: the project row is the switcher (its name with ▾). Its menu
     lists the projects, then "Show all projects".
   - Several: each project row's menu has "Show only this project".
   - The palette has "Sidebar: show one project" and "Sidebar: show all
     projects".
   - The choice and the current project are kept in this browser, like the
     panel's layout and expanded rows. A project that is removed or hidden
     falls back to the first project.
   - Why: the switch acts on the sidebar and you see the result at once, so it
     sits where it acts; a Settings page would be one more thing to manage for
     one toggle. It adds no visible control: it is in menus that are already
     there.
   - The default is several projects at once. It is today's layout, so
     nobody's sidebar changes until they switch.
2. **How existing cross-project groups move to per-project groups: split, in
   one migration (`sessions` 015).**
   - A group whose sessions all come from one project goes to that project.
   - A mixed group stays, with its id, in the project that has most of its
     sessions (a tie goes to the project of its newest session). For each
     other project it touches, it gets a copy with the same name and place
     that holds that project's sessions.
   - An empty group goes to the project of the newest ordinary top-level
     session (not a dev-hub agent's, whose folder is hidden). When there is
     none, it is deleted, since it held nothing.
   - No session changes project or loses its group. A mixed group shows up in
     each of its projects under the same name.
3. **Rows that move:**
   - The project row's "New session…" stays. "New group…" moves into that
     menu, beside "New ticket…" and "New room…" for the project.
   - The board button sits on the project row (a badge).
   - Tickets fold their Done ones into "Done (n)" per project, and rooms
     their closed ones into "Closed rooms (n)", as the sections did.
4. **Default expansion:** projects are open. Tickets and rooms are folded,
   and their row shows the most urgent status of what is under it (the
   ticket card's own summary). Sessions open while they work or wait, as
   today. Everything is remembered once you change it.

## As built (2026-11-30)

- A session under its own ticket doesn't repeat the ticket's key badge; the
  ticket row above says it.
- A session a ticket or room has claimed doesn't take part in drag and drop
  (moving it to a group wouldn't show); its menu's "Move to group" still sets
  its group, which shows again once it leaves the ticket.
- "Closed rooms (n)" hides when all of a project's closed rooms sit under
  tickets.
- `sessions.createGroup` takes only a shown project (hidden folders never
  show in the tree).
- Rooms and tickets rebuild their nodes only when placement changes (a room's
  project, status or members; a ticket's state or links), not on a delivered
  message or a field edit; each list and row is memoised in the shell.

## Not in this pass

- Following the center's view into another project in one-project mode.
- Dragging a session onto a ticket to link it (the ticket menus link).
- Groups that span projects again.

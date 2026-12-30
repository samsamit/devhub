# A room is just a lead; the lead adds and removes members (T-67)

Supersedes the proposal and OK of `agent-teams.md` 5.2 and the "who starts
it" part of `room-lead.md` 1. Everything else there (delivery, the loop
guard, the usage limit, bound verbs, briefs, the room lead's profile and
scope) stays.

## Problem

Creating a room meant a proposal with its whole crew, waiting for the
person's OK (`rooms.propose`, `rooms.approve`). The crew was fixed at the OK:
when the work turned out to need another role, the lead stretched a member
or closed the room and proposed a new one. The person asked (2026-12-14):
"the room itself should be a trivial thing to set up: it's always a room
with its lead. Then the lead can add or suggest agents that would then be
added or removed from the room. I don't think there is a need to have a
separate approval of creating a room."

## Decisions

### 1. Creating a room: `rooms.create`

- A room is a project, a title and a goal, plus its own lead session
  (`lead.startRoomLead`), started at once. No proposal, no OK.
- `rooms.create` (write, scope project): `{ projectId, title, goal,
  members?, ticketId? }`. The person (New room), the main lead, or any agent
  whose `rooms` write switch is on may call it. Project sessions have rooms
  write off by default. `tickets.start` creates one too (T-97), and there
  tickets write is enough: the switches are read for the verb the agent calls.
- The room lead is started as the person (rooms already moves leads that
  way): `lead.startRoomLead` stays `agents: false`, since only rooms calls
  it. Refused while the lead is off or can't see the project ("tick it for
  the lead first"): a room always has its lead.
- `members` (optional, at most 8): initial members, each `{ name, role,
  part? }`, added exactly as `rooms.addMember` adds them (2), by the
  caller. A room may start with none: its lead adds them.
- `ticketId` ("work this ticket in a room"): rooms links the room with
  `tickets.link` (`roomId`) before any member starts, so the members start
  in the ticket's workspace with the ticket in their brief. Refused while
  tickets is off. Rooms still stores no link of its own (D8).
- Whole or nothing: when the lead or a member fails to start, what started
  stops and is archived, the room lead retires, the room row goes, and the
  call fails.
- The room lead's first turn is its join brief, sent once the initial
  members joined, so it lists them.

### 2. Members: `rooms.addMember`, `rooms.removeMember`

- **Who.** The person, the room's own lead (the call comes from its
  session), and the main lead (its current chat). Any other agent is
  refused: members don't recruit each other.
- **Add** (write, scope project): `{ projectId, roomId, name, role, part?,
  reason? }`. The role is a hired one (`rooms.roster`: dev-hub's library or
  the project's personal library), with no problems. The name is unique in
  the room for good (a removed member's name stays taken, so the log reads
  right) and not reserved. At most 8 members at a time besides the lead.
  The member starts as `rooms.approve` started members: its role's prompt,
  tools, model and effort, `rooms.post` bound to its own key, the room's
  steer key, the user's start mode, the ticket's workspace and brief when
  the room is linked to a ticket. Its first message is the join brief: the
  room's goal, **its own part** (new), the members, the contract and the
  last messages (T-63's brief). Its `part` is kept and shown in its session
  brief too.
- The member's session is started as the person on the caller's behalf
  (`ctx.as("user", { session })`, as tickets binds its verbs): its
  `startedBy` is the room lead when the room lead adds it, so the room lead
  steers it (`room-lead.md` 3). This changes D10's "a role session only on
  the person's OK" for rooms: the person's ask is that the room lead adds
  hired roles itself, "the same way the lead can start sessions". The
  limits that stay: only roles the person hired, in the person's start
  mode, kept to the room's project; the person sees each change and can
  undo it (remove).
- **Remove** (write, scope project): `{ projectId, roomId, name, reason? }`.
  The member's session stops (with the room's steer key; a session the
  person loosened past auto is theirs, so an agent's remove leaves it
  running and says so), its key stops working, and it gets no more
  deliveries (waiting ones become "not delivered"). Its transcript, its
  session and its messages stay; it shows as left. `lead` can't be removed:
  close the room instead.
- **Its session is archived** (T-96) once it stopped, and a closed room's
  members' and own lead's with it: rooms does it, never mid-turn (one left
  running goes when its turn ends, one a restart cut off after it resumed)
  and once each, so one brought back stays until the room closes. At start-up
  it archives what it missed, also members removed before T-96. An archived
  session is still found by search and opened from the room's crew; its
  messages stay in the log. Not archived, it sits under its room, folded in as
  the members are, never loose in the project: the room shows when it waits or
  is unread, and its requests.
- **The loop guard and the usage limit.** An agent's add starts a turn, so
  it counts once toward the loop guard like a delivered message, and is
  refused while the room is paused or Claude's usage limit holds (the
  default provider's). The person's add never is.
- **The log.** Every change is a line in the room's log (a message with a
  `change`: added or removed, the member, its role, the reason, and who did
  it as `from`). A change by the person or the main lead is delivered to
  `lead`, so the room lead knows its crew; one by the room lead is addressed
  to `user` (the person sees it, nothing is delivered).

### 3. Suggesting a new agent

When no hired role fits, the room lead asks the recruiter with
`hiring.request` (unchanged). The person hires as always (hiring stays the
person's). On the hire, hiring tells the requester (`tellDecided`): the room
lead hears "[hiring] The person hired … as dev-hub:x" and can add it.
`rooms.create` and `rooms.addMember` take no candidates: a member is always
a hired role.

### 4. Briefs and descriptions

- The room lead's brief (lead feature): it manages the crew. It reads
  `rooms_roster`, adds with `rooms_addMember` (a clear part each) and removes
  with `rooms_removeMember` (with a reason). It watches for work no
  member's role fits and then adds a fitting role or asks for a hire
  (`hiring_request`) instead of stretching a member. Every add costs turns:
  add for a real need, remove when a part is done.
- The main lead: starts rooms with `rooms.create`; nothing waits for an
  OK. The `rooms`, `tickets` and `hiring` manifest descriptions say so.

### 5. Proposals from before (migration)

Chosen: **proposed rooms stay listed for the person to start or decline**.
Nothing runs or changes by itself. They show as today (Needs you, the room
view's card, the ticket page), with Start and Decline. `rooms.approve`
(approve, the person's) stays only for them: it starts the room with its
lead (added when the proposal had none) and its members. A member that is
still a waiting candidate refuses Start ("hire it in Hirings first, or
decline the room"): hiring stays in Hirings. `rooms.propose` is removed;
the tool view under old `rooms_propose` calls stays, for old transcripts.
No new room is ever proposed.

Open rooms keep their members. An open room without a lead (the person
created it before, without one) stays without one: the person may add
members; nothing is delivered to a `lead` it doesn't have.

### 6. Ticket links

A member added later to a room linked to a ticket gets the ticket's brief at
its start (`tickets.sessionBrief` in `briefs`) and the bound ticket tools
(`tickets.get`, `tickets.setFields`, `tickets.comment`) when tickets hears
the room's `rooms.upserted`, as members started with the room do. A removed
member keeps its link (it's still the ticket's session, stopped).

### 7. UI

- **New room** (`rooms.new`): project, title, goal, optional members (each
  with its part). The "add the lead" box goes: the lead always comes. The
  form says when the lead can't see the project. It calls `rooms.create`
  and opens the room. Opened from a ticket's page (New room with members…), it
  carries the ticket: the goal starts as the ticket's brief.
- **Members panel**: an Add member button (role, name, part) and, per
  member but the lead, Remove in the row's menus (confirmed first, with an
  optional "Why" for the log). Removed members show under "Left", their
  session still a click away. A ticket's menus offer New room with
  members… (rooms' `itemActions` on "ticket"), which opens New room for it,
  while the ticket has no room that isn't closed; tickets' own Start in a
  room… starts one with only its lead at once (T-97).
- **Log**: a change shows as a one-line note ("lead added reviewer
  (dev-hub:reviewer): why"), not a message card.
- Proposals from before keep their card, its button now Start.

## Verbs

| Verb | Change |
| --- | --- |
| `rooms.create` | new (write) |
| `rooms.addMember` | new (write) |
| `rooms.removeMember` | new (write) |
| `rooms.propose` | removed |
| `rooms.approve` | kept for proposals from before only |
| `rooms.decline` | kept for proposals from before only |

## Storage

Migration `006-member-session-archived`: `rooms_members` gets
`session_archived` (rooms closed before it count as done).

Migration `005-room-members`: `rooms_members` gets `part`, `removed_at`;
`rooms_messages` gets `change` (JSON, null for a message).

## Tests (at the verb seam, app/rooms.test.ts)

- create starts the room open with its lead (and initial members), no OK;
  refused with the lead off or not seeing the project; whole or nothing.
- create with ticketId links first: members start in the ticket's brief.
- addMember by the room lead, the main lead and the person; refused for
  another agent, an unknown role, a taken or reserved name, a closed room,
  over 8 members; an agent's add counts toward the loop guard and is
  refused while paused.
- the added member starts as its role with its part in its join brief; its
  startedBy is the room lead.
- removeMember stops the session, refuses its key and posts to it, marks
  waiting deliveries not delivered; `lead` can't be removed.
- a removed member's session and a closed room's are archived once stopped,
  never mid-turn, once each; those removed before at the next start.
- the log carries each change; a change by the person reaches `lead`.
- a member added later to a linked room gets the ticket tools.
- a proposal from before starts with Start (rooms.approve), the lead added.

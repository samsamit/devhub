# Room leads (T-44)

> Since T-67 (`room-members.md`) every room has its own lead, started by
> `rooms.create` with no OK, and the room lead adds and removes members.
> Read "the person's OK" below as "the room's start".

Each room with the lead gets a lead session of its own as member `lead`.
Room traffic stays in the room; the main lead keeps oversight through the
room's log, its own posts and short wake reports. Supersedes the "lead as a
member" part of `agent-teams.md` 5.2 (the lead's one key, rebinding before
each delivery).

## 1. The room lead session

- **Who starts it.** `rooms.approve` (the person's OK) calls the lead
  feature's `lead.startRoomLead` (write, `agents: false`, scope: project). The
  lead feature owns everything about a lead's session: its prompt, profile,
  scope and notes. Rooms then binds `rooms.post` into it (`projectId`,
  `roomId`, `from: <member key>`, like any member), records the join, and
  sends the join brief from `dev-hub`. The room lead is an ordinary member
  from then on: it has its own key, and deliveries to `lead` go to its
  session.
- **Where it runs.** In the room's project (a profile session: no file, edit
  or shell tools, default mode), so it sits under the room in the sidebar
  like the other members and never among the lead's chats.
- **What it is.** The lead's profile (`agent: "lead"`, so the lead's tool
  switches apply; AskUserQuestion), with the lead's brief rewritten for one
  room: who it is, that its tools reach only the room's project, that the
  person's main lead runs elsewhere and hears from it only in reports, and
  that its notes are read-only. It starts with the lead's notes as of its
  launch. Title `lead · <room title>`.
- **Scope.** Its scope verb `lead.roomScope` (read, scope `beyond`, like
  `lead.visible`) answers by `ctx.session`: the room's project while the lead
  may see that project, else nothing. `lead.startRoomLead` refuses a project
  the lead doesn't see ("tick it for the lead first").
- **Requires.** A room can name `lead` while the lead feature runs
  (`lead.startRoomLead` exists); the main lead needn't have a session.

## 2. The main lead and a room

- It reads rooms with `rooms.list` / `rooms.messages`, as before.
- It posts as **`main-lead`** (decided: a distinct sender, so the log and
  members can tell the person's main lead from the room's own). `main-lead` is
  reserved; it is no member, can't be addressed, and never gets a delivery.
  `rooms.post` knows it by `ctx.session` being the lead's current chat (set
  only by dev-hub's own in-session tools), or by the old bound lead key
  (`rooms_lead`), which keeps a chat bound before this change working. It may
  post in any open room its tools reach (its visible projects). Its posts
  count toward the loop guard like any agent's.
- **Wake reports** (one batched turn, the lead's existing wake): a room
  lead's session reports to the main lead when
  - its turn ends (idle) after a message from `main-lead` reached it
    ("finished": what the main lead asked), with its last text;
  - it fails;
  - its room closes ("its room closed").

  Only while the room is the lead's (T-112): a room the person posts in
  (any message from `user`, an answer to the room lead's question included,
  or a message they write in the room lead's session; not adding or removing
  a member) is theirs, and its
  turns, failures and closing report nothing, until `main-lead` posts there
  again. A room the person started (`proposedBy: user`) is theirs from the
  start; one an agent proposed is the lead's. Kept in `lead_drivers` with the
  message's `seq`, so a `main-lead` post delivered after a later post of the
  person's doesn't take the room back; `lead.status` lists open rooms with
  `reportsToLead`. (Before T-112 the person's own messages made the reports,
  so the main lead relayed what the person had just read.)
  Nothing else: messages between members, and the room lead's turns on
  them, stay in the room. So do its questions and permission prompts (T-92):
  the room's chat and Needs you carry them, and the main lead would only ask
  them again. Reports use `lead_reports` (keyed by the room
  lead's session), so restarts neither repeat nor lose them, and the pause,
  usage-limit and visible-project rules apply unchanged.

## 3. Permissions

- The same limits as the lead: an agent caller (never approves), the lead's
  tool switches, can't loosen modes, kept to one project.
- **Sessions a room lead starts belong to its room** (decided): their
  `startedBy` is the room lead, which steers them (auto included); they are
  not in the main lead's `lead.status` and don't wake it. The room lead gets
  no wake for them either; its brief says to prefer the room's members and to
  follow any session it starts with `sessions_transcript`.
- `lead.status` called by a room lead lists only the sessions it started;
  `lead.chat` refuses it (the main lead's chats are not its).

## 4. Notes

Read-only for a room lead (decided): `lead.notes` works, `lead.setNotes`
refuses a room lead's session. Findings go to the room (`to: user`), where
the main lead reads them and the person decides what is worth keeping.

## 5. Open rooms from before (migration)

At rooms' start (dev-hub start-up; also when the person switches rooms back
on, which retries a room that couldn't move. The code arrives only with a
restart, so a running instance never moves anything), each open or paused room whose `lead` member
has no key (the main lead joined it) gets its own room lead:
`lead.startRoomLead`, a fresh key bound, the member's
session replaced, and a first message seeded from the room's log (its
messages, newest last, cut to fit; the messages to `lead` after its last
post marked as the ones to answer). Then the waiting messages are delivered
as at every start, now to the room lead. Once the room lead has joined, the
main lead gets one report (`lead.tookOverRoom`, kept under a key of its own
so a later report can't replace it): "now has its own lead session; you post
there as `main-lead`; leave the pending messages to it". A move that fails
before the join removes the half-made session and retires its row; the next
start tries again. A room
whose lead can't move (the lead feature off, the project not visible to the
lead) keeps its member, and messages to `lead` there are "not delivered",
never routed to the main lead's chat.

## 6. UI

- The room lead is a member like the others: its row opens its session
  ("room lead"), and the room claims its session in the sidebar tree. A
  `lead` that couldn't move shows no session ("the main lead, not moved"):
  the main lead's chat is never claimed under a room.
- `main-lead` is shown as "main lead" in the log, with the lead's look.
- The main lead chat gets no room messages; Needs you shows a room lead's
  question as any session's.

## 7. Hard to reverse

- The new `lead_room_leads` table and the `main-lead` reserved name (a post
  in a log keeps its sender).
- The migration replaces the `lead` member's session in open rooms; the old
  messages stay in the log and in the main lead's transcript.

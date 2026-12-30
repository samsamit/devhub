# Rooms: one chat with the lead (spec)

**Status:** approved by the person and built 2026-12-15 (T-81), in the five
slices of 6. The person decided the room view as one chat, the sidebar row as one line, the lead
as the only one who contacts them, and permission prompts as the one exception.
They also agreed to this spec's own calls: the build order (6), a message for
them making the room unread (3.3), the lead hearing about trouble (3.4),
answered cards leaving the room (5.4) and the old log under Show everything
(5.1). It joined the board's Next list when the work started.

Mocks (dev-hub pages): "Rooms: you talk to the lead" is the one to build
from. "Room view: five ways" (A) and "Rooms in the side panel: five ways" (1)
show the choices before the lead rule.

Replaces, once built: `room-view.md` 4 (members panel, step bar), 6 (composer
chips) and 8 (For you as a filter, the sidebar mark); the member rows of
`sidebar-tree.md`; the rooms part of `unread.md`. Delivery, the loop guard,
the usage limit and the crew rules stay (`agent-teams.md`, `room-lead.md`,
`room-members.md`).

## 1. Problem

- **Members contact the person directly.** The room contract tells each one
  to write to `user` "when your part is done or you need the person", and a
  member may ask with `AskUserQuestion`. The person wants one contact: "the
  room lead is the orchestrator that contacts the user when needed and the
  other members only respond to the user's messages when contacted."
- **The log gets too little room.** In the demo it has about 385 of 800px in
  a 1280px window and 180px in a 420px pane. The header, the step bar, the
  members and the composer take the rest.
- **The sidebar row hides the title.** A room title gets about 27px of the
  174px it needs, and an unfolded room takes six rows.

## 2. The rule

| What happens | Who hears it |
| --- | --- |
| A member has a question or finishes its part | the lead |
| The person writes to a member | that member answers the person |
| A member fails, or a message between agents isn't delivered | the lead |
| The lead has a question, a result or fails | the person |
| A member needs a permission | the person, through the room |

A permission is the exception because only the person can approve one (P4,
D17). The lead isn't asked about it and can't answer it. In plan mode the
request to leave the plan is a permission too.

Two things an agent's tool switches may allow stay as they are: a setting
proposal and a hire request wait in Needs you. Both are write verbs, off for a
role until the person turns them on.

## 3. Server

### 3.1 Posting to the person

`rooms.post` with `to: user` from a member is refused unless `replyTo` names a
message from the person that was addressed to that member (by name or `all`).

- The lead and the main lead are exempt. So are posts already in the log.
- The refusal says what to do: "only the lead writes to the user; post to
  `lead`. To answer the user's message to you, give its number in replyTo".
- Any number of answers to one message is fine. A member could misuse an old
  number to raise something new. The contract forbids it; dev-hub doesn't
  judge the text.

`ROOM_CONTRACT` ends instead with: report to the member who asked and to
`lead` when your part is done; take questions and problems to `lead`, who
decides whether the user is needed; write to `user` only to answer a message
the user sent you, with its `replyTo`. The verb's description and the join
brief's line about the person say the same.

The room lead's brief (`features/lead/brief.ts`) gains: you are the user's
only contact in this room. Answer members' questions yourself when the goal or
the log settles them; ask the user only what is theirs to decide, in your own
words, with `AskUserQuestion`. What you write as you end a turn reaches the user
(3.5); end a turn that brings them nothing without text. After an answer, post
what was decided to the members it concerns.

### 3.2 How a session may reach the person

Sessions gets one general field, `contact`, so it needs no knowledge of
rooms (D8):

| `contact` | Questions | Permissions | A finished turn is news | A failure is news |
| --- | --- | --- | --- | --- |
| `all` (default) | yes | yes | yes | yes |
| `asks` (a room's lead) | yes | yes | no | yes |
| `permissions` (a member) | no | yes | no | no |

- "Is news" means it makes the session unread, counts in the page title,
  Needs you and browser notifications, and ranks in a ticket's summary. The
  session's own view shows every status as today.
- With `permissions` the host adds `AskUserQuestion` to the disallowed tools
  at launch, whatever the role file lists.
- Stored on the session (migration), carried on `SessionSummary`, set by
  `sessions.start`'s `contact` (the person's alone, like `boundVerbs`) or the
  new `sessions.setContact({ id, contact })` (write, `agents: false`, scope
  session), like `sessions.setBrief`.
- Rooms starts members with `permissions` and sets `asks` on its lead. Its
  start hook sets both for rooms already open; a running session loses the
  question tool at its next launch.

### 3.3 A message for the person makes the room unread

The lead's turns on members' messages are no longer news, so a message to
`user` has to be. When one is posted (not a crew change), rooms marks the
lead's session unread through `sessions.markUnread`, with a new input
`unlessViewed: true` that does nothing while a focused window shows the
session. A room view already reports the sessions it shows, which reads it.

This reuses what exists: the mark is kept on the server, every browser agrees,
and the ticket's and the page title's counts follow. An answer from a member
marks the same session, since the lead's session stands for the room.
`Room.lastForYou` stays for "New" and the jump in the log, and no longer counts
crew changes (today the lead's own adds and removes move it).

A room from before T-67 may have no lead. Its row falls back to `lastForYou`.

### 3.4 The lead hears about trouble

Rooms listens to `sessions.upserted` and posts to the lead as a new reserved
sender, `dev-hub`:

- **a member's session failed:** "critic's session failed. Read its end with
  sessions_transcript, then send it on, replace it or tell the user."
- **a message between agents wasn't delivered:** who, to whom, its number, and
  that only the user's messages reach a member in a looser mode than auto.

It goes through the ordinary queue: it waits while the room is paused or a
usage limit holds, and counts toward the loop guard, which ends a loop of
failing and retrying. One change of status gives one message, and while one
about the same member waits, no second is added. A failure of the lead, and an
undelivered message to the lead or from the person, aren't posted: those show
to the person.

### 3.5 What the lead and the person say outside posts (T-95)

Asking the lead to post to `user` wasn't enough: it answers as in any chat, with
the text that ends its turn, and those answers stayed in its session, unseen. So
rooms listens to `sessions.item` and logs both sides itself:

- **The lead's words**, the last text of a turn that didn't fail and the last
  text before a question, as its message to `user`. It shows in full and makes
  the room unread (3.3). Not when its last call before that was its own post to
  `user`: the text then repeats it. An earlier post hides nothing, as a repeat
  beats a lost answer. This holds for every turn, also one on a member's message:
  the result of what the person asked often comes in that one. The brief keeps
  the rest quiet, and the person's messages to the lead say how to answer them.
- **The person's answer to the lead's question**, as their message to `lead`,
  with the question under it. It has no recipients and starts no turn: the lead
  has it from its question, and the main lead isn't woken for it. As any word of
  theirs, it resets the loop guard and resumes a paused room. A question they
  declined logs nothing.

An interrupted or failed turn logs nothing. Words typed in the lead's own session
stay there; the lead's answer to them is logged like any other.

### 3.6 Stopping a room (T-118)

The loop guard pauses a room only after many messages; Close room ends it. When
the person sees a room heading the wrong way, they need it to stop now and
listen. `rooms.stop` (the header's Stop, the row's Stop; agents and the CLI may
call it too, as it only quiets the room):

- **Pauses the room** and records `stoppedAt`. A stop is a pause, so everything
  that holds for a paused room holds (members may still post, nothing goes out,
  the crew can change); `stoppedAt` tells the two apart. Any status but paused
  clears it.
- **Interrupts** the current turn of each member and of the room's own lead
  at once (`sessions.interrupt`, Esc: the process stays, pending requests are
  denied); one starting in a crew change under way is interrupted once it has
  joined. The main lead's chat is never touched. An interrupt refused (an agent
  caller whose sessions write is off) is returned in `notInterrupted`.
- **Drops what waited**, once the interrupted turns have ended: each delivery
  still waiting turns "not delivered", so what those turns posted goes too. The
  messages stay in the log, and the person can pass one on by posting it. A
  delivery already under way ends with the member it is sending to.
- **The person's next post goes out first.** It resumes the room (as any word of
  theirs) and reaches its recipients ahead of what agents posted while it was
  stopped, opening with a notice (kept in the store as the room's `first_out`
  until it has gone out, so a usage limit or a delivery already queued doesn't
  undo it): the user stopped the room, turns were
  interrupted and waiting messages dropped, and this is the instruction to
  follow first. Members it doesn't address hear nothing until someone posts to
  them. Resume, with no message, also ends a stop.

## 4. The sidebar row

One line, 28px, always: icon, title, crew size. The icon is the room's most
urgent state:

| State | When | Icon |
| --- | --- | --- |
| Needs you | the lead asks, or a permission waits in any of its sessions or their subagents | hand, waiting |
| Error | the lead failed | circled x, danger |
| Stopped | the person stopped it (3.6); it waits for their message | octagon pause, waiting |
| For you | the room is unread (3.3), or the session of one who left is (T-96) | dot, info |
| Working | any session in the room runs | spinner, info |
| Paused | the loop guard paused it | pause, warning |
| Quiet, Closed | none of the above | people, muted |

- A proposal from before T-67 keeps its "Proposed" label.
- Colour is never the only signal: each icon has its own shape, a tooltip and
  a screen-reader label. The title is medium weight for the first four.
- A click opens the room in the center. It no longer opens the waiting
  member's session beside it: the request is in the room (5.4).
- The "…" menu and right-click keep today's actions and add the crew, each
  with its state, opening that member's session on the right.

**Members leave the tree.** They aren't rows, but they must not fall back to
plain sessions under the project. Core's tree gets a node flag, `folds`, set
on the room node (built 2026-12-15; the flag sits on the node its feature owns,
since rooms doesn't own its members' session nodes): what is under it isn't
drawn, but stays in the tree with it. So a waiting member stays with its room,
and one that left stays too (T-96).
A member that is also linked straight to the ticket keeps its row there: the
ticket's claim comes first. Neither existing flag fits: a
`hidden` node pushes a waiting session out to the project, and an `outside`
one drops it from the project's counts.

When the sidebar's filter hides a ticket, its room goes too, unless the room
needs the person: then the room row itself moves to the project, as a waiting
session does today (T-16).

## 5. The room view

One centred column that reads like a session.

### 5.1 Header

One 40px row: the room's state (the words of section 4), project, **Goal**
(popover), **Results** (popover), **Crew** (popover), **Stop** (while the room
runs and isn't stopped: one click, no confirmation, 3.6), "…". The pane's own bar
shows the title. In a narrow pane the buttons keep their icons and lose their
words.

- **Crew** holds what the members panel has: each member with role, state,
  current activity and turns, Add member, Remove, and those who left: below
  the crew, behind a "Left (N)" toggle, closed at first (T-115); none, no toggle. A click opens the session
  on the right. The step bar goes.
- **Results** lists, newest first, the members' titled reports (a message from
  a member with a Markdown heading) and the pages linked
  in the log. A report jumps to its message, opening the crew line around it;
  a page opens on the right. Hidden while there are none. Built: a page stands
  once, where it was linked last, under its live title. A report needs no length:
  asking for one hid the short "Verdict: ready" and left the long "not ready".
- **"…"** holds Show everything, the loop guard and Close room. Show
  everything is today's log with its Threads / Timeline and Show filters, kept
  for tracing who said what; Back to the chat leaves it.

### 5.2 The chat

- **In full:** the person's messages (bubbles on the right, with `@name` when
  to one member), the lead's and the main lead's to the person, and a member's
  answer to the person, marked "answers you", placed in time order.
- **Crew line:** every run of other messages is one line, as tool calls are in
  a session: who took part and how many messages, with the last verdict and any
  failed delivery. A click unfolds it. Crew changes and `dev-hub`'s messages
  belong to the run. While members work, the last line says so and what the
  latest one is doing ("Crew at work: edge-cases · Read policy.ts").
- An undelivered message between agents no longer shows in full; the lead has
  it. One from the person, or to the lead, does.
- Built: the goal stays the first bubble once messages follow, so the
  person's words don't vanish when the first one arrives. An unfolded run shows
  each message as one line (who to whom, its summary, its marks), which opens
  to the whole text. Messages carry their `#number`, which agents refer to.
- The view opens at its end, or at the first unread message for the person.
  "Jump to latest" and "Next for you" stay.
- A message to the person is never folded, however long (T-94). Their own long
  messages, the goal and a long message between others (the main lead's to the
  lead) still fold, and so does every long message in Show everything.
- A message to the person taller than the pane that arrives while they are at
  the end shows from its start, and stays unread until they reach its end. A
  request on screen still keeps its place (5.4).
- Messages members sent to `user` before this change show in full, as they
  are.

### 5.3 Composer

- It looks like a session's. The recipient is **the lead** by default, and
  goes back to it after each send.
- Typing `@` lists the room's members above the context results. Picking one
  sets the recipient. The recipient button offers the same list plus Everyone,
  which says how many turns it costs.
- Built: it has a session's keys (Enter sends, Shift+Enter makes a new line).
  "@critic " at the start, typed or pasted, asks that member, as a pick does,
  and "@everyone " everyone; a member picked mid-sentence stays in the text. The
  box is free as soon as a post leaves, and the recipient goes with it: a post
  that fails brings both back, with why, also to a view opened since. `@every…` offers Everyone, with its cost.
- Context attached in "changes" mode is recorded as sent for a post to the
  lead or to everyone, not only to everyone. Otherwise each message to the lead
  would carry every linked page again.
- Paused and usage-limit notices are one line above the composer, with Resume.
  "The lead's session failed", with a button that opens it, stands there too.

### 5.4 Requests in the room

Pending requests show at the end of the chat, oldest first:

- the lead's question, as the lead's;
- a permission: "critic needs a permission" above what it would run, and a link
  to the session. A subagent's request counts as its member's.

The same cards as in the session and Needs you, answered through
`sessions.answer`; an answer in one place clears the others. Core gets one
contribution for it, next to `badges` and `tabs`: `requests: { on: "session",
read, subscribe, Request }`. `read(id)` lists a session's pending requests with
its subagents' (a key, since when, and whether it wants an answer or a
permission), and `Request` draws one, so requests of several sessions stand in
one order. Sessions provides it and rooms renders it for each session in the
room.

- Built: they stand under the virtualized rows, so a half-typed answer survives
  scrolling. Scrolled up, the jump button reads "Needs you (n)" and brings the
  oldest one to the top. A request on screen never moves: neither a message
  above it nor another request below slides a different Allow under the pointer,
  and clicks rest for half a second once a card leaves. An answered card hands
  its focus to the next one, then to the chat. Show everything says when
  requests wait in the chat; a session that waits with no request here (it
  didn't load) is named, with a button that opens it.

An answered card leaves, and the answer takes its place in the chat as the
person's message (3.5).

In Needs you, a member's card keeps its heading (the session's title) and role,
and gains a chip that names the room and opens it: a rooms badge on `session`,
which the card already draws (a click closes the deck). The session view's bar
shows it too. Sessions still doesn't know rooms.

### 5.5 States

- A room with nothing in it yet: the goal as the first bubble, and "The lead is
  starting".
- Loading: a skeleton of the column. A failed load: the message and Retry.
- Closed: "Closed" in the header, no composer, the log readable.
- Stopped: "Stopped" in the header and, over the composer, "Stopped. Waiting
  messages were dropped; yours goes out first", with Resume.
- 420px wide: the same column, nothing scrolls sideways but code and tables.

### 5.6 Models and effort (T-103)

- The composer has the model and effort picker a session's has, for the lead's
  session, while the message goes to the lead. With another recipient it goes:
  beside "To critic" the lead's model would read as critic's.
- **Crew** shows the same picker on each member still in an open room, the lead
  included. A role's file gives a member's starting values; a change here stays
  with the session.
- It is `sessions.configure`, from the session's next turn, and it names what
  that turn runs on as Claude Code reports it (`sessions.applied`), a `/model`
  typed in the session's chat included; a turn under way keeps its model.
  The "Choose model" and "Choose effort" commands stay with a session's own view. Who may call the verb is as
  before: this adds the person's way to it, none for agents.
- Sessions draws it through a core contribution next to `requests`:
  `controls: { on: "session", Control }`, read with `useItemControl("session")`.
  With the `sessions` feature off there is no picker.

## 6. Build order

Each slice is usable alone. The whole is well over 300 lines, so each gets the
review of `feature-flow` 4.

1. **The rule** (server): 3.1 to 3.4, with no change to the views except that
   the row and Needs you read `contact`.
2. **The row:** section 4, with core's `folded`.
3. **The chat:** 5.1 to 5.3 and 5.5, without Results.
4. **Requests in the room:** 5.4. Until then a waiting room's row keeps
   opening the session that waits.
5. **Results.**

## 7. Tests

At the verb seam unless said.

- `rooms.post` to `user`: refused for a member without `replyTo`, with one that
  names another member's message, and with one from an agent; allowed for an
  answer to the person, to it or to `all`; the lead and main lead always.
- A member's session starts without `AskUserQuestion`, also when its role lists
  it. The lead's has it. Rooms open before the change get both at start.
- `contact`: `permissions` never becomes unread, and its failure isn't in the
  title count, Needs you or a ticket's summary, while its permission request
  is. `asks` surfaces a question and a failure but not a finished turn.
- `sessions.setContact` and `contact` on start are refused for agents.
- A message to `user` makes the lead's session unread, not while a window shows
  it, and not for a crew change.
- A failed member gives the lead one message, waits while paused and counts
  toward the guard. A failed lead gives none.
- `rooms.stop` (end to end): interrupts every member and the room's lead, drops
  waiting deliveries; the person's next post reaches its member first with the
  notice and clears the stop; resume clears it too; a closed room refuses it.
- Tree (pure): folded children draw no rows, count in the project, and stay
  put when waiting. A room that needs the person leaves a hidden ticket; its
  members stay with it.
- Row states in order (pure). Chat rows (pure): a member's answer in full, the
  rest in runs, crew changes and `dev-hub` inside them.
- Composer: defaults to the lead, returns to it, `@` picks a member, context is
  recorded for the lead.
- `ui-check` in Firefox, the person's browser: dark and light, 1280 and 420px,
  one scroller. `app/demo-room.ts` is rewritten to follow the rule.

## 8. Costs and known gaps

- A member's question costs a lead turn and arrives later. In return the lead
  answers what it can and sends one question instead of several.
- A stuck lead holds back its members' questions. The row therefore shows Error
  for the lead and Paused.
- Writing inside a member's own session, rather than in the room, works, but
  its answer there marks nothing as unread.
- A stop can't take back what a member's `claude` already holds: a room message
  sent to it mid-turn and not yet folded into that turn gets a turn of its own
  after the interrupt. A member that joins while the room is stopped starts on
  its join brief, as in a paused room.
- The room's log keeps an answered question as text (3.5), not its card or the
  options it offered; a declined one leaves no trace.

## 9. Not in this change

- The hand-off graph, and topics.
- Letting the lead answer permissions, or telling it that one waits.
- Any change to who adds members, to delivery or to the loop guard.

## 10. Other documents to change with it

`CLAUDE.md` (the sidebar and contribution lists), the specs named at the top,
`needs-you.md` (a member's card), `sidebar-tree.md` (`folded`), and the rooms
feature's description in its manifest.

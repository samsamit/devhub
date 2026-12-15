# Unread (T-56)

The calm "done, take a look" signal: a session's turn ended while the person
wasn't looking. It ranks below the stronger signals: needs you > error >
unread > running.

## 1. What is unread

- Only a **top-level session** is unread (a ticket's, a room member's, the
  lead's chat included). Its turn ending makes it unread: finished, failed, or
  stopped with output (an assistant reply since the last message to it).
- **Subagents never make anything unread**: a subagent ending, while its parent
  runs or after its turn, and a subsession's own turn (a message passed on to
  a subagent, and its follow-up) count for nothing, failed or stopped too. A
  turn Claude Code starts by itself (no message to it: a background subagent
  ended) counts as the subagent finishing, so it makes nothing unread either.
- A stop dev-hub makes itself (shutdown, recovery after a crash) is no news.
- Kept on the session's row (`sessions_sessions.unread`), so every window
  agrees and a restart keeps it. `sessions.list` and `sessions.upserted` carry
  `unread` (agents may read it).

## 1a. Only sessions the person follows (T-68)

- Only a session the person **follows** (`sessions_sessions.engaged`) becomes
  unread. Autonomous work they never opened (the lead's helpers, schedule and
  trigger runs, sessions the lead starts on tickets) never does, so it never
  counts in a project's, group's, ticket's, room's or the Lead row's rollup.
- The person starts following a top-level session (a subsession's marks its
  top-level session), and never stops, when they:
  - open it in a pane of their own (`sessions.viewing`): the browser opens a
    session the person starts from the New session form or a ticket, so their
    own start counts too;
  - write to it themselves (`sessions.send` by the person, without `from` or a
    room's `steerKey`);
  - mark it read or unread.
- A view an agent opened (`hub.openView`) isn't the person opening it: the
  window reports its sessions in `byAgent`, looked at (a turn ending there
  stays read) but not followed, until the person opens something in that pane
  and back, moves it, or opens it in their other pane.
  A view the page loads with (a reload, a new tab) counts as an agent's until
  the person opens something in that pane, and a view that hands its place
  over (the lead's and the recruiter's views open their chat with `replace`)
  passes the mark on.
- A room in the person's own pane follows its members, as their sessions show
  there. Answering a request (`sessions.answer`) doesn't follow a session:
  it surfaced as Needs you either way.
- Needs you and errors don't change: a waiting or failed session surfaces,
  followed or not. The opt-in "Also when a turn finishes" notice and its
  title count follow `unread`, so they come only from followed sessions.
- From before T-68: a top-level session that was read counts as followed; one
  left unread doesn't, and reads as read. The data can't tell "marked read"
  from "never unread", so sessions from before T-56 and ones read by Mark all
  as read count as followed too.
- Known gap: a room approved before steer keys existed delivers the person's
  posts without one, so posting there follows its members.

## 2. What counts as looking

- A window reports, through the person's own `sessions.viewing` (`agents:
  false`), the sessions it shows in a pane (center or right) while it is
  visible and has focus; none when it blurs, hides or closes. It renews the
  report every 30 seconds; a report holds 90 seconds.
- A report reads the top-level sessions it opens, those the window didn't
  show in its last report (a subsession in view reads its parent; viewing the
  parent covers its subagents' work). A renewal reads nothing, so Mark as
  unread holds while the session stays open; looking away and back reads it.
  A turn that ends while a report holds stays read. One window is enough.
- A room's view reports its members' sessions the same way (its own key per
  pane), so looking at the room reads what its members finished.
- The person's own message (`sessions.send` by the person, without `from`)
  reads the session once sent; dev-hub's own messages (a wake, a room brief,
  the recruiter's, all with `from`) don't.
- An agent's reading (`sessions.transcript`, `sessions.list`) never does.

## 3. Verbs (the person's alone, `agents: false`)

- `sessions.markRead { id }`, `sessions.markUnread { id }` (a subsession's id
  marks its top-level session), `sessions.markAllRead { projectId }`.
- `sessions.viewing { window, ids, byAgent? }`.

## 4. Where it shows

- Sidebar: a filled dot in the info tone on the session's row (top-level
  rows only, not while it waits or failed), the title in weight 500; a count
  on its group and on its project. Menus: Mark as read / Mark as unread on a
  session; Mark all as read on a group and a project.
- Tickets: the sessions part shows "Unread" (dot, chip, text, badge or icon)
  when no session needs you or failed, above running. Rule subject `unread`
  (enum `yes` / `no`) for the sidebar filter, board columns and rows; sort key
  `unread` ("Unread first"); the Needs you first preset has a "Ready for you"
  row after Needs you.
- Rooms (T-81, `room-one-chat.md` 3.2, 3.3): a member's finished turn is no
  news. A message to the person marks the room's lead unread, and its row says
  "For you" until a window shows the room.
- The lead: a dot on the Lead row when it replied while the person looked
  elsewhere.
- The page title counts each session needing you or unread once. Desktop
  notifications for finished turns stay the opt-in in Settings →
  Notifications ("Also when a turn finishes"), off by default.

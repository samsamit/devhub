# Room view: who said what to whom (spec)

**Status:** decided 2026-12-11 (T-39). The person chose the six improvements
in the ticket; the building session made the design calls below without
asking (the standing way of working). Feature: `features/rooms`.

**Since T-81** (`room-one-chat.md` 5) the room opens as one chat with its
lead. Sections 1–3 and 5 describe **Show everything**, the whole log behind
the header's "…"; 4, 6 and 8 are replaced and kept for their reasons.

## Problem

In a long room (five members, plans and tables in every message) the view is
one flat column of full-length messages with `from → to` in small grey
text. Nobody can tell at a glance who wrote what to whom, which messages
answer which, or where the work stands. The lead's own read of such a room
(`rooms.messages`) overflowed at 60k characters.

## Decisions

### 1. Members told apart

- Each member gets a **colour** by its place in `room.members` (not counting
  the lead): `chart-1` … `chart-5`, cycling after five. The chart tokens
  follow the appearance (T-33) but carry no contrast guarantee, so colour is
  never text: it fills an avatar's ring and a message's left edge only. Text
  stays `foreground` / `muted-foreground`.
- Each message shows an **avatar** (shadcn `Avatar`, added through
  `core/ui/add.ts`) with the member's initials (first letters of its
  dash-separated name parts, at most two), its **name** and its **role**
  (the library role's short name, `dev-hub:planner` → `planner`, left out
  when equal to the name). Colour is never the only signal.
- **The lead** has its own look: `bg-primary` avatar with a compass icon,
  role "lead". **The person** (`user`) shows as "You" with a user icon on a
  muted avatar, and their messages keep the muted card.

### 2. Who → whom, threaded

- The header line of every message reads `avatar name → chip chip`:
  recipient chips use the same avatar look at a small size, `all` and `you`
  are chips too. Each chip carries its delivery: delivered shows nothing
  extra, `waiting` and `not delivered` show the word in their status tone
  (never colour alone).
- **Reply-to.** `rooms.post` takes an optional `replyTo` (the seq of a
  message in the room). Stored in `rooms_messages.reply_to` (migration 004),
  carried on `Message.replyTo` (null when not given). A delivered turn's
  header names the seq (`[room "…" · #12 · from … · to …]`) and the answer
  line says `rooms_post with replyTo 12`, so members give it naturally; the
  room contract mentions it. A `replyTo` that isn't a seq in the room is
  refused.
- **Threads in the view** (pure `ui/thread.ts`): a message joins the thread
  of the message it answers, by `replyTo` when set; otherwise by the
  heuristic: a message from X addressed to Y answers Y's latest earlier
  message addressed to X (or to `all`) that nothing answered yet. Messages
  to or from `all` with no answer start their own thread. A thread shows its
  root, then its replies indented under it with a thin rule; threads are
  ordered by their latest message, so the newest message is always at the
  end (where the log follows). A **Threads / Timeline** toggle (shadcn
  `ToggleGroup`, saved per browser) switches to the flat seq order.

### 3. Long messages folded

- A message longer than 12 lines or 900 characters folds: its **summary
  line** (the first Markdown heading, else the first sentence, at most 160
  characters) in medium weight, then the first ~8 lines, then a
  "Show all (N lines)" button. Expanded state is per message and per view.
- Markdown renders with core's `Markdown` (headings, lists, tables, code,
  `devhub:` mention chips). Tables and code blocks scroll sideways inside
  their own box; a message never widens the pane (`min-w-0`, `break-words`).

### 4. Members panel and progress (replaced by the header's Crew, T-81)

- A side column beside the log that scrolls on its own (side by side, which
  T-36's rule allows; inside the log's scroller it ended below the fold), when the log's container is 48rem (768px)
  or wider (`@3xl`); below that it folds into a strip of member chips over
  the log, each opening a popover with the same details. They replace the
  header's member chips.
- Each member row: avatar, name, role; **status** from its session, in the
  sessions feature's words (Starting, Running, Needs you, Idle, Stopped,
  Error; `status.test.ts` pins them), with label and tone; a member the
  person put past auto says it takes only their messages; **now**: its latest tool line, taken live
  from `sessions.item` events for member sessions (a tool item's name and
  short input: file name, command, description; a Claude Code summary item's
  text), else "last posted 3 min ago to critic"; **turns**: messages
  delivered to it in this room. Click opens its session on the right.
- The room's **loop guard** shows once: `sincePerson / pauseAfter` messages
  since you last posted, as a `Progress` bar (hidden when pauseAfter is 0).
- **Step bar**: the members in their proposed order (lead left out), each a
  step that is **done** once that member has posted to `user`, to the lead or
  to `all` (it reported), **current** while it has received a message and not
  reported yet, else **to do**. Label plus icon per state. Goals don't carry
  machine-readable parts, so the bar follows the crew, which the proposal
  orders by the plan.

### 5. Filters and highlights

- A filter row: **Everyone** or one member (messages from or to it), plus
  **To lead** and **To you**. Filters apply in both layouts; a thread shows
  when any of its messages matches.
- **Highlights** (pure, in `ui/thread.ts`): a message to the lead or to you gets
  an "for you" / "for lead" mark; a **verdict** (`ready`, `not ready`,
  `approved`, `changes requested`, `LGTM` as a word in the summary line or a
  line of its own) shows a success or danger badge; a **blocker** (`blocked`,
  `blocker`) a warning badge; a message with a recipient `not delivered` a
  danger edge and badge.
- **Unread**: the browser keeps the last seq the person saw per room
  (localStorage, `dev-hub.rooms.seen.<roomId>`), updated when the log's end
  is on screen. Messages after what they had seen when the view opened carry
  a "New" badge (a divider would land mid-thread), and a "Jump to latest (N
  new)" button shows while the person is scrolled up.
- The filter is a `Show` select (Everyone, To the lead, To you, each member)
  next to the Threads / Timeline toggle, above the log.

### 6. Room actions (replaced by the new header and composer, T-81)

- Resume (banner) and Close and the loop guard (menu) stay where they are.
  The composer's To select becomes a row of member chips (`ToggleGroup`,
  single choice: `all` or one member) in the same look as the log.

### 7. `rooms.messages` for agents

- New input `full` (default **false**): each message's text is cut to its
  summary line plus the start, at most 400 characters, with `truncated: true`
  and `length` (the full length) on cut messages. `full: true` returns whole
  texts (the UI passes it).
- New input `seqs` (up to 20): exactly those messages, in full.
- The description tells agents to read summaries first and ask `seqs` for
  what they need. `Message` gains optional `truncated` and `length` (never in
  events).

### 8. The person's conversation first (T-45; replaced by the chat, T-81)

Even with "To you" on, a busy room showed a third of its log: in the Threads
layout a filter kept whole threads, and the reply heuristic chains threads,
so one message to the person pulled in every plan draft and review around
it; the Timeline left out the person's own messages.

- **For you** is the log's default (`Show` select, first option), kept per
  room in this browser (`dev-hub.rooms.show.<roomId>`); **Everything** and
  the member and "To the lead" filters stay, and a **Show all** link sits
  beside the "N of M" count while any filter is on.
- What is for the person (pure `forYou` in `ui/thread.ts`): messages to
  `user`; the person's own (their recipient chips show whom they went to);
  the main lead's (`main-lead` posts for the person); and a message with a
  recipient `not delivered` (only the person can pass it on). Not: member to
  member, the room's lead to a member, anything to `all` from someone else,
  and replies or thread parents that aren't addressed to the person.
- For you reads in seq order, never threaded (the Threads / Timeline toggle
  hides): each run of member traffic between the person's messages is one
  dashed line, "12 messages between planner, critic and investigator", with
  the three busiest who → whom pairs (`planner → critic ×4 · … · 2 more`)
  and "· N new" for what came after the person last looked. Clicking opens
  the run in place, indented under its line; clicking again folds it.
- Long messages fold as in 3.
- **Unread**: the view opens on the person's first message to them after
  what they had seen, and **Next for you (N)** jumps to the next one below
  the screen, above "Jump to latest". At the end of For you the whole log
  counts as seen (the lines sum the rest up).
- **Sidebar** (replaced by `room-one-chat.md` 4, T-81: one line whose state is
  the lead's, its members folded in; what follows is the earlier design):
  `Room.lastForYou` (the seq of the latest message to `user`,
  on `rooms.list` and on the `rooms.upserted` a message to `user` emits)
  against the seen seq marks a room's row "• For you" (`ui/seen.ts`, shared
  live with the log). The row shows its members' most urgent state (T-57,
  `ui/signal.ts`), as sessions rank it: **Needs you** while any member's
  session waits for the person (a permission request or a question; the
  room's own lead too; a subagent's request turns its member waiting), then
  **Error**, then "For you" (a message to `user` waits to be read, not
  answered: unread's level), then the unread dot, then a spinner while a
  member works. A closed room shows none. A click while a member waits opens
  the room and that member's session in the right pane, where its request is.
  A ticket linked to the room counts every member with a session, the room's
  lead included, so its sessions part and the `sessions` subject say
  needsYou.

## Not in this change

No per-member transcript reads for "now" (it is live only, so a view opened
mid-turn shows the last post until the next tool call), no server-side read
markers, no editable step names.

## Slices

1. **Server**: `replyTo` (migration, post, delivery header, contract),
   `rooms.messages` summaries and `seqs`. Tests in `app/rooms.test.ts`.
2. **Messages**: people (colours, avatars, roles), who→whom chips with
   delivery, folding, Markdown that never widens the pane. Demo room with a
   realistic five-member log.
3. **Threads, filters, highlights, unread, jump to latest.**
4. **Members panel, step bar, loop guard meter, composer chips.**

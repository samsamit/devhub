# Resume after a restart (spec)

**Status:** decided 2026-12-01 (T-5): the person answered the six open
questions in chat, each with the recommendation ("Decided" at the end), and
approved the plan. It builds on T-2's `sessions_settings` and Settings →
Permissions (`docs/specs/start-mode.md`).

## Goal

Restarting the daily instance (to pick up new code) stops every session's
work, and nothing continues it: each sits stopped until someone writes to it.
With one switch on, dev-hub remembers which sessions its shutdown cut off and
resumes them by itself on the next start, a few at a time, with a short notice
in each chat and one summary for the lead.

Today a turn cut off at shutdown is stored exactly like one the user stopped
(`status: stopped`, no reason), so the first half of this is shutdown
recording what it cut off.

## 1. The words

- **Cut off:** a session's turn was under way (starting or running) when
  shutdown stopped its query: the drain timed out, a second Ctrl+C ended it,
  or dev-hub died and start-up found the session still marked live.
- **Waiting at shutdown:** the session was waiting for the user (a question
  or a permission request) and shutdown denied the request.
- **Restart mark:** what shutdown records on such a session: which of the two
  it was, when, and the subagents stopped with it.
- **Resume after a restart:** the user's switch. On, start-up sends each
  marked session a notice from dev-hub, which starts its next turn.

## 2. The setting

- One switch, **Resume work after a restart**, kept in `sessions_settings`
  (column `resume_after_restart`, 0 or 1). **Off by default.**
- Verbs:
  - `sessions.restartResume` (read, scope free): `{ on }`.
  - `sessions.setRestartResume({ on })` (write, `agents: false`, like
    `sessions.setAutoSwitch`): the user's alone; core refuses agents. Emits
    `sessions.restartResume { on }`.
- Settings → Permissions shows it under the start mode, with one line: "When
  dev-hub restarts, sessions it cut off in the middle of a turn, or while they
  waited for you, go on by themselves, three at a time. Sessions you stopped
  stay stopped."
- It applies to sessions in every permission mode, auto, acceptEdits and
  bypass included: the switch is the user's, so that is their choice.

## 3. Marking (shutdown)

- New column `sessions_sessions.restart_mark` (JSON
  `{ kind: "cut-off" | "waiting", at, subagents: [{ id, title }] }`), never in
  a summary or an event.
- Only shutdown marks. The sessions feature's stop hook passes `mark` to
  `stopAll` when its reason is `shutdown`; switching the feature off in
  Settings stops sessions without marks.
- When the drain ends (every turn settled, the 10 minutes ran out, or a second
  Ctrl+C), `stopAll` marks each live session that runs its own query (a
  top-level session, or a forked subagent) whose status is `starting` or
  `running` (`cut-off`) or `waiting` (`waiting`), and lists its subagents
  still live then. Then it stops the queries as before.
- Shutdown always marks, whatever the switch says. That way the switch is
  read once, at the next start.
- After a crash, `recover()` marks each session it finds live in the same
  way, before it sets the session to stopped.
- A session cut off before Claude started (no Claude session yet, no fork
  seed) gets no mark: its prompt never reached Claude, so there is nothing to
  go on from.
- A forked subagent runs its own query, so it gets its own mark and is not
  listed in its parent's.
- A pending request that shutdown denies now tells Claude "dev-hub stopped
  for a restart." instead of "The user stopped the session.".
- A mark goes away when the session is resumed, and whenever the user or an
  agent acts on the session first: `sessions.send` (a message, a room
  delivery, a lead wake), `sessions.stop` and `sessions.remove`. A message to
  a subagent that resumes in place clears its owner's mark, since it restarts
  the owner's query. So a session is never resumed twice, and a session the user stopped never resumes.
  Members of a room closed with `rooms.close` were stopped that way, so they
  carry no mark.
- While a marked session waits for its resume (the switch on), `ifIdle`
  counts it as mid-turn: a trigger or a room doesn't archive it (T-96).

## 4. Resuming (start-up)

- The sessions start hook schedules one resume pass a few seconds
  (`RESUME_DELAY_MS`, 3 s) after start-up, so every feature is running and
  hearing events by then. It runs before the lead's first wake (5 s): a wake
  sent first would clear the mark of the lead's own chat.
- With the switch **off**, the pass clears every mark and resumes nothing.
  Turning the switch on later never resumes work that went stale meanwhile.
- With the switch **on**, the pass queues the marked sessions, oldest mark
  first, emits `sessions.resumed { sessions: [{ id, title, projectId }] }`
  once (not when none is left), and resumes them. The event lists sessions
  being resumed, some perhaps held for a usage limit.
- A resume is the host's own `send` with `from: "dev-hub"`, so the chat shows
  "From dev-hub". It switches provider before the turn as any send does
  (auto-switch), and resumes from the transcript as any send to a stopped
  session does. The text:
  - cut off: `[dev-hub restarted] Your turn was cut off when dev-hub stopped.
    Go on where you stopped.`
  - waiting: `[dev-hub restarted] Your question or permission request was
    denied when dev-hub stopped. Go on where you stopped; ask again if you
    still need it.`
  - with subagents, either adds: `These subagents stopped with it: "X"
    (session id). Run their work again if you still need it.`

### 4.1 Pacing

- At most **3** resumed turns run at once. A resumed session counts until its
  status leaves `starting` and `running` (idle, waiting, stopped or error).
  The next marked session starts then.
- A session whose provider is over a usage limit (a rejected window whose
  reset is ahead, in the provider's stored limits) is held: the pass sets one
  timer for the latest such reset plus 1 s (one timer, reset as the queue
  moves) and goes on with the others.
- The stop hook ends the pass and its timers. Marks not yet sent stay, so a
  restart in the middle of the queue loses nothing.
- A resume that fails (the project is gone, `claude` won't start) clears its
  mark, is logged, and adds a line to the session's chat: "dev-hub couldn't
  resume this session after the restart: <why>". The next one goes.

## 5. Subagents, rooms and the lead

- **Subagents:** only the session that runs the query resumes. A subagent
  runs inside its parent's query, so the parent was cut off too. The parent's
  notice names the subagents, and the parent decides whether to run their
  work again. Subagents aren't forked by themselves, which would run the work
  twice.
- **Rooms:** members are sessions. A member that was cut off resumes like any
  session, within the same limit of 3. What it posts follows the room's own
  rules (posts wait while the room is paused). The room's waiting messages go
  out at start-up as before. The sessions feature never names rooms.
- **The lead:** its chat is a session. If it was cut off, it resumes like any
  other. The lead feature hears `sessions.resumed`, keeps the list (its own
  chat and the projects it doesn't see left out) in `lead_wake.restart_note`,
  and wakes once through the usual path (settle window, usage-limit hold, the
  loop guard, the wake switch). The wake starts with `dev-hub restarted and
  is resuming N session(s) its shutdown cut off: "A" (session …, project …);
  …` and lists any reports waiting as usual. A second restart before that
  wake adds to the list. With wakes off (at the event or at the wake), the
  note is dropped; while wakes are paused it waits like the reports.

## 6. What the person sees

- In each resumed session, the notice "From dev-hub", then its turn.
- The lead's wake with the list.
- Settings → Permissions: the switch.
- The terminal: `dev-hub: resuming N session(s) cut off by the restart`.

## 7. Failure cases

- A marked session deleted before the pass: nothing to resume.
- A marked session the user wrote to first: the mark was cleared by that send.
- The usage limit holds every provider: the pass waits for the reset.
- dev-hub restarts again mid-pass: the remaining marks are resumed on the
  next start, or cleared if the switch was turned off.

## 8. Not in scope

- Resuming sessions idle at shutdown (nothing to continue).
- Re-asking a denied request automatically: the session asks again itself.
- Retrying a turn cut off by a usage limit (auto-switch's slice 2).
- Resuming after the sessions feature is switched off and on in Settings.

## Decided

The person chose every recommendation on 2026-12-01 (T-5).

1. **Which sessions:** cut-off turns and sessions waiting for the user at
   shutdown (or found live after a crash). Never idle sessions, never ones the
   user stopped.
2. **Pacing:** at most 3 at once, oldest first, held while the provider's
   usage limit holds.
3. **Subagents:** the parent only. Its notice names them.
4. **Rooms:** members resume like any session. The sessions feature doesn't
   name rooms.
5. **Lead:** its chat resumes like any session, plus one wake listing what was
   resumed (`sessions.resumed`).
6. **Switch:** off by default. Shutdown always marks. With the switch off at
   start-up, the marks are dropped.

## As built (2026-12-01)

As above. The fresh-context review's findings were fixed before landing:
forked subagents aren't listed in their parent's mark, a relayed message
clears the owner's mark, sessions cut off before Claude started aren't
marked, only a status change frees a pacing slot, one hold timer, a failed
resume says so in the chat, the lead's note merges and is dropped with wakes
off, and the pass runs at 3 s, before the lead's first wake. One finding was
left on purpose: `sessions.send` clears a mark before its query starts, so a
Ctrl+C landing in those milliseconds can lose that one resume. Clearing it
later would let a message and the pass both resume the session.

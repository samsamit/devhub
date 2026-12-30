# A durable lead: wakes on events, remembers across sessions (spec)

**Status:** decided 2026-11-24. The person answered the eight open questions
(section 8), the spike ran the same day (section 9), and section 10's last
points are decided. **Slice 1 is built** (LOCAL-32, 2026-11-24), and
**slice 2 (wakes) is built** (LOCAL-33, 2026-11-24; section 12). Board item: D11, the lead (`docs/plan.html`), whose new
wording (section 11) is applied.

On 2026-11-24 the person set the direction: the lead **wakes on events**, not
only when the person writes, and it **remembers across sessions** (when its
session is cleared, fills up or is restarted), **unless told otherwise**. This
spec says how.

Grounded in:

- `@anthropic-ai/claude-agent-sdk` 0.3.325 (`sdk.d.ts`, line numbers below)
  and the installed `claude` 2.1.331;
- the Claude Code memory docs (code.claude.com/docs/en/memory, read
  2026-11-24);
- dev-hub's `main` at `8698b1e` (agent teams slice 1, LOCAL-28, merged);
- the agent-teams spec (`docs/specs/agent-teams.md`);
- guild's assistant, read-only (D7).

## In short

- **Remember (slice 1).** Claude Code already keeps the conversation: a
  restart resumes the transcript, and a full context compacts in place. What
  is missing is a memory that outlives a **new chat**.
  - The lead keeps **notes**: one short Markdown text in the lead feature's
    own SQLite table in `DEV_HUB_HOME`. The lead writes them through verbs
    (`lead.notes`, `lead.setNotes`) as things happen.
  - The notes reach a chat **appended to the lead's system prompt** at every
    launch. The system prompt survives compaction, so they do too (spike a).
  - A new chat also learns which chat came before, and the lead can read that
    chat's transcript.
  - Not guild's memory system: no automatic notes, no handover written by a
    model, no lessons, no summarising call.
  - The person views and edits the notes in a small Notes view (the same
    verbs).
- **Ask with buttons (slice 1).** The lead gets `AskUserQuestion`. Sessions
  already show its questions with buttons and answer them through
  `sessions.answer`; the lead's view is that chat, so this is reused as is.
- **Wake (slice 2).** When a session the lead started finishes a turn, asks the
  person something or fails, dev-hub tells the lead in **one batched turn**
  once the lead is idle.
  - Delivery is `sessions.send` into the lead's session, the same path agent
    teams uses for messages to `lead`, so there is one wake path, not two.
  - **One switch**, wakes on or off, **on by default**.
  - A loop guard stops wakes after 20 in a row without the person (a setting,
    3.5).
  - Wakes **wait for Claude's usage limit to reset**, as rooms' deliveries do.
  - No budgets and no polling.
- **Unless told otherwise.**
  - "Forget X": the lead rewrites its notes without X.
  - "Don't keep this": the lead writes nothing about it.
  - "New chat, forget this one": the new chat starts without a pointer to the
    old one.
  - The person can edit the notes at any time.
- **Where the code goes:**
  - mostly in `features/lead`;
  - `features/sessions` gains generic pieces: `startedBy` on a session and a
    profile's `askUser` (slice 1), and `from` on a message (slice 2);
  - **core gains two small things** (section 5.1): a verb's context names the
    dev-hub session that called it (slice 1), and features may hear core
    events on the server (slice 2).

## 1. The problem, from the person's side

Today the lead acts only when the person writes. It starts sessions with
`sessions_start`, but learns how they went only when the person comes back
and asks. Its memory is its one session, and a fresh session starts with
nothing but its brief.

1. **Delegate and leave.** The person asks the lead to fix a flaky test in
   `api` and update the changelog in `web`, then goes to lunch.
   - The `api` session asks for permission to run the tests, and the `web`
     session finishes.
   - The lead wakes once with both reports. It tells the person: "`web` done;
     `api` waits for your OK to run `pnpm test`".
   - It sends `web` the follow-up step the person had already asked for.
   - When the person comes back, the lead's chat tells the story. The
     permission prompt waits in `api` as today.
2. **A new day.** In a new chat, the lead knows yesterday's decision (the auth
   rewrite waits for the release) from its notes in its system prompt. It
   knows the two sessions it left running from `lead.status`. It reads
   yesterday's chat if it needs the reasoning.
3. **A long day.** The lead's context fills up, and Claude Code compacts it in
   place. The notes stay in the system prompt, and the sessions it started are
   one `lead_status` call away.
4. **A question.** The lead needs to know which of two projects to use. It
   asks with buttons in its chat; the person clicks one, and the lead goes on.

## 2. dev-hub's lead and guild's assistant, today

guild's assistant (in guild: `docs/assistant.md`,
`src/chat/`): about 16k lines with its memory and web parts. dev-hub's lead is
`features/lead`: about 1.3k lines with UI and tests, on `sessions`' generic
profile session.

| Capability | dev-hub's lead (`main`) | guild's assistant |
| --- | --- | --- |
| Reading state | Every agent-callable read verb, kept to the projects the person ticks (`hub-tools.ts`) | ~15 read tools, plus the page and what the person picked |
| Delegating | `sessions_start` in a visible project (default or plan mode); rooms (LOCAL-28). **Not recorded as the lead's** | `delegate` and `start`, recorded in `delegations` |
| **Being woken** | **No**, except room messages `to: lead` (LOCAL-28) | Yes: one `<agents>` block when a delegation stops working, deferred while busy (`chats.ts` `follow`, `wake`, `wakeTurn`; `lifecycle.ts`) |
| Steering sessions | `sessions_send`, `_interrupt`, `_stop`, `_configure`; refused for a loosened session (D17) | Run controls; the person can step in |
| Settings | `harness_write` and `harness_create` in visible projects | guild's settings verbs |
| Opening views | `hub_openView`, in the right pane | Link lines only |
| Showing live items | None of its own | `show` draws live cards in the chat |
| Asking with buttons | **No**: `tools: []` removes AskUserQuestion | `ask`: options, yes/no, short forms |
| Reading its own docs | Its brief, with a line per enabled feature, whole descriptions through `hub_features { names }` (`brief.ts`) | `guide`, `source`, `release_notes` |
| Skills | None: a profile session loads no plugins (`host.ts`) | Reads, proposes and runs skills |
| Cross-project reach | Yes, to the projects the person opts in | None: one project per chat |
| Risk limits | No approve or `agents: false` verbs; start modes default or plan; scope re-read on every call | Auto or ask mode, tool groups |
| **Handover and memory** | **None** beyond resume and Claude Code's compaction | Rollover at 120k/250k tokens, with a handover written by a separate `claude -p`, plus a notes system (`memory/desk.ts`, 750 lines) |

_Note (2026-12-01, T-2): this table is the state of 2026-11-24. Since T-2 the lead's sessions start in the person's start mode (default, plan or auto), and the lead keeps steering, in auto too, the sessions it or an earlier lead chat started (`docs/specs/start-mode.md`)._

**The main gaps** are being woken, memory across a new chat, knowing which
sessions the lead started, and asking with buttons. Skills stay a smaller gap
(Later). In reach and risk limits, dev-hub already does more.

**What to take from guild:**

- tell-once reports;
- one batched block, deferred while busy;
- the wake line that holds the lead to what the person already asked;
- a pointer from the new session to the old one.

**What made guild grow, and should stay out:**

- its own rollover beside Claude Code's compaction;
- a 3-second poller;
- a summariser call, and a handover written by a model;
- automatic notes, lessons, notes with quote checks, drafts and promotion;
- element cards;
- about 60 tools.

guild's wake also had no limit beyond the busy deferral. Section 3.5 adds
one.

## 3. Wake on events (slice 2)

### 3.1 Which events wake the lead

A session the lead started (`startedBy`, 3.4) wakes the lead when its status
moves into one of these:

| Status reached | Report |
| --- | --- |
| `idle` (its turn ended) | "finished", with its last assistant text cut to 1,500 characters |
| `waiting` (a permission prompt or a question) | "asks the person (still waiting)", and what it asks, unless it is answered by the time the wake goes out (3.2). The lead can't answer (D17), but it can tell the person |
| `error` | "failed", with the error |

A turn cut short by Claude's usage limit ends `idle`, not `error`, with "You've
hit your 5-hour limit · resets …" as its last text (spike e). It reports as
"finished" with that text, which tells the lead what happened. The wake itself
waits for the reset (3.5).

These don't wake it:

- `stopped`, because the person stopped the session or dev-hub shut down. It
  would be noise, and at a shutdown a flood.
- `starting` and `running`.
- Subagents: their parent settles when they do.
- Sessions the lead didn't start.
- **Sessions the person took over (T-112).** Once the person writes in a
  session the lead started (a user message without `from` in the session
  itself, not its subagents, whose prompts are user items too; the start
  prompt, the session's first message, is the lead's), its turns are theirs: no
  report, not even a failure or a question, which reach the person where they
  are. An untold report of it is dropped then. A message the lead sends there
  again (labelled with a lead chat's title, 3.3) gives it back. Kept per
  session in `lead_drivers` (no row: the lead's); `lead.status` shows it as
  `reportsToLead`.

Room messages `to: lead` already arrive as turns, through rooms' own delivery
and loop guard (agent-teams 5.3). They stay as they are, and now carry `from`
(3.3). Since T-44 (`room-lead.md`) they go to the room's own lead session,
never the main lead's chat; the main lead is woken by a room lead only when
it finishes what the main lead asked it (a `main-lead` post) or fails, or its
room closes; its questions stay in the room (T-92). Since T-112 a room the
person posts in (or started) is theirs: no failure or closing reports until
the main lead posts there again (`room-lead.md` 2).

Later, not now:

- tickets or runs changing, once those features exist (D9): their feature
  emits events, and the lead's handler gains a case;
- scheduled wakes (section 7).

### 3.2 How a wake reaches the lead: one batched turn

- **Hearing it.** The lead subscribes on the server (core's `on` map, 5.1)
  to `sessions.upserted`, for the status moves, and to `sessions.item`, only
  to see the person write in the lead's own session (the loop guard, 3.5). It
  keeps one row per session it started in `lead_reports` (`session_id,
  last_status, text, at, told`).
  - `SessionSummary` carries only the status. The report's text (the last
    assistant text, the error) is read with `sessions.transcript` when the
    move is recorded.
  - **A question is read at delivery** (T-92), from `sessions.pending`: one
    answered, cancelled or stopped since is dropped, and when nothing else is
    left no wake goes out.
  - **A report** is a move from the stored `last_status` into a settling
    status. Settling emits the same status twice (spike c), so only a change
    counts.
  - **A newer status replaces an untold report.** Waiting, then idle, within
    one window gives one line.
  - **Restarts.** The row is in SQLite, so a restart neither repeats nor loses
    a report. A restart never emits a settling status (spike c): a shutdown
    moves `idle` and `waiting` sessions to `stopped`, a hard kill leaves `idle`
    as it was and moves `waiting` to `stopped`, and a start emits nothing for
    settled sessions. So restarts make no false wakes.
- **Batching.**
  - Nothing is sent while the lead's own session is `starting`, `running` or
    `waiting` (its own question or prompt is open).
  - Nothing is sent while Claude's usage limit holds (3.5).
  - Once the lead is idle or stopped, untold reports flush after a **5-second
    settle window**, so sessions finishing together make one turn.
  - The lead's turn ending triggers a flush too.
- **The turn.** One `sessions.send` into the lead's session, with `from:
  "dev-hub"` (3.3):

  ```
  [dev-hub · 2 sessions reported]

  - "Fix flaky retry test" (session 4f2c…, project api): asks the person (still waiting):
    permission to use Bash: {"command":"pnpm test"}
  - "Changelog for 1.4" (session 9a1e…, project web): finished:
    > Updated CHANGELOG.md with the three entries…

  Still working: none.

  No message from the person. Say in a line or two what this means for them.
  Go on only with what they already asked for; anything new waits for them.
  ```

  - The last line follows guild's `WAKE` (`src/chat/chats.ts:141`).
  - "Still working" keeps the lead from starting a duplicate.
- **A stopped lead.** `sessions.send` resumes it from its transcript, as it
  does for any session, so a wake after a restart needs nothing new.
- **Reports left over from a shutdown.** At Ctrl+C the drain lets running
  delegated sessions finish, so reports can arise while dev-hub closes, when
  `sessions.send` is refused. The lead feature's `start` hook flushes untold
  reports, so they reach the lead after the next start.
- **Only visible projects.** At a flush, a report from a session whose project
  the person has since un-ticked is dropped (marked told, not sent), as
  `lead.status` leaves such sessions out.
- **No polling.** Neither the server nor the lead's model polls.

**What a wake turn may do.**

- **Allowed:** continue only what the person already asked for. The lead may
  send the next step the person's request covered, or start the session the
  plan named next.
- **Not allowed:** new work, settings changes, wider scope.
- **What holds it.**
  - The rule itself lives in the prompt (the wake line and the brief), not in
    code. That is the honest limit.
  - Code enforces D17: no approve verbs, no loosening, only visible projects.
  - The loop guard bounds the rest.

**A woken lead that asks.** If a wake turn needs the person's choice, the lead
asks with `AskUserQuestion` (4.4) and its turn waits:

- the lead's status is `waiting`, so the sidebar's Lead row shows "Needs you"
  and the lead view shows the question with its buttons, as for any session;
- a session that waits already notifies the person (D17);
- further reports collect until the lead is idle again;
- the wait has no timeout in dev-hub (the spike answered after 90 seconds, and
  the lead went on). A dev-hub shutdown cancels the question, as it does in
  any session; the brief tells the lead to ask again when the person is back.

### 3.3 How a wake shows: `from` on a message

- **The label.** `sessions.send` gains an optional `from` label, which is
  generic and names no feature. It is stored on the transcript's `user` item.
  The chat shows such an item as a muted "From dev-hub" (or "From \<session
  title\>") row, collapsed to its first line, instead of the person's own
  bubble. Session ids in it link to the session on the right.
- **Every agent's send is labelled.** When the caller is an agent,
  `sessions` sets `from` itself: the calling session's title when
  `ctx.session` names one (5.1), else "an agent" (the CLI or `devhub mcp`
  inside a session, rooms' deliveries from its reset timer or at start-up,
  which post as `ctx.as("agent")` with no session). An agent's own `from` is
  ignored. So the lead's `sessions_send` and every room delivery are labelled
  without any change to rooms.
- **An explicit `from` only from the user's side.** A caller `"user"` (the
  person, or a feature acting for dev-hub, such as the lead's wake handler)
  may pass `from`.
- **The person's messages are the only unlabelled ones:** caller `"user"` and
  no `from`. The loop guard (3.5) resets only on those.
- **Notifications** are unchanged. A delegated session that waits already
  notifies the person (D17), so the wake doesn't notify again.

### 3.4 Who started a session: `startedBy`

`SessionSummary` gains `startedBy: string | null`, the dev-hub session whose
in-session tools called `sessions.start`.

- `sessions.start` sets it from `ctx.session` (5.1). It is never an input, so
  no caller can claim that another session started its work.
- The person's own starts, the CLI's and `devhub mcp`'s leave it null.
- `sessions` only records it and decides nothing about wakes.
- `startedDirectly` (T-65) says whether that session's own agent started it
  (an agent's call), or a schedule or trigger it made did (a call as the
  person, on its behalf). The latter report through the wakes too.

### 3.4a The lead's helpers in the sidebar (T-65)

A top-level session a lead chat's agent started itself (`startedDirectly`),
not on a ticket and not a room's member, is a **helper**: it shows nested
under the lead's entry in the sidebar's top area, naming its project, and not
in its project's list. It still runs in and belongs to its project (tools,
scopes, search). The lead's tree source claims it under an `outside` node
(`sidebar-tree.md`) after tickets and rooms claim theirs, so linking it to a
ticket moves it there; the person's own group keeps it. The lead's entry says
the most urgent state of its chat and helpers (needs you, error, at work,
unread), as a room's row does (T-57), and a project's unread count leaves
helpers out. The brief asks the lead to archive a helper (`sessions_archive`,
`ifIdle`) once it has read its report; archived, it leaves the entry and is
still found by search and in the archived view. The person's own sessions, and
those a schedule or trigger started, stay in their project.
Sessions started before T-65 carry no `startedDirectly` and stay in their
project. Rows under the entry are sessions' own (status, unread, menus); the
tree's arrow keys and sessions' keys (F2, delete) don't reach them, so they
promise none, and they don't drag.

### 3.5 The switch, the loop guard, Claude's usage limit

- **One switch.** `lead.setWake { on }` (write, `agents: false`) turns wakes
  on or off for the lead. **On by default** ("unless told otherwise").
  - Turned off, nothing is collected.
  - `lead.status` still shows the sessions, so the lead sees how they stand
    when the person next writes.
  - There are no per-kind switches and no per-delegation opt-out.
- **In chat.** "Stop telling me about the `web` session" maps to nothing in
  code. The lead answers that it will ignore those reports and keeps to that
  in its replies.
- **Loop guard.** Wakes pause after **20** wake turns in a row without a
  message from the person. It works like rooms' guard.
  - **A setting** (the person's call, 2026-11-24), like rooms' `pauseAfter`:
    kept in the lead feature's own storage (the one-row `lead_wake`, beside
    `on` and `count`), default 20, `0` = never pause. Read with
    `lead.wakeGuard` (read, `"free"`) and set with `lead.setWakeGuard {
    pauseAfter }` (write, `agents: false`); shown in the lead view's menu.
    Slice 2, with the rest of the wake.
  - An unlabelled user item in the lead's session (the person wrote, seen
    through `sessions.item`) resets it, and so does `lead.resumeWakes` (write, `agents: false`).
  - While paused, reports collect. The lead view shows "Wakes paused after 20
    without you" with **Resume**.
- **Claude's usage limit: wakes wait for the reset.** No budgets (D10).
  - **How, without importing rooms:** the lead reads `sessions.account`
    itself before a flush, as rooms does (`limitResets`, `rooms.ts`). When a
    window is `rejected` with a reset still ahead, it holds the reports and
    sets one timer to a second past the latest reset; the timer flushes. The
    lead feature's `stop` hook clears it. About 25 lines, copied in shape from
    rooms (features don't share code; D8).
  - **The other option, weighed:** moving the wait into `sessions.send`, so
    every sender waits. It changes what `sessions.send` means for every
    caller (a send that returns before its turn starts), needs a queue and
    timer inside `sessions`, and moves rooms' code. Bigger, so not chosen.
  - The wait is best effort (spike e). A wake sent just before the limit is
    seen ends as a short `idle` turn with the limit text and loses nothing;
    after the reset, the next turn sees the earlier text (agent-teams spike
    f).

## 4. Remember across sessions (slice 1)

### 4.1 What "across sessions" means

| Case | Today | After this spec |
| --- | --- | --- |
| **Restart** | The lead's session resumes from its transcript (`resume: claudeSessionId`, `host.ts`) | Unchanged. It relaunches with the current notes in its system prompt (4.2). Untold reports survive in `lead_reports` (slice 2) |
| **Full context** | Claude Code compacts in place, and dev-hub shows "Conversation compacted" (`mapping.ts`) | Unchanged. The system prompt isn't compacted, so the notes stay; changes made since launch survive in the summary (spike b). The brief says to call `lead_notes` and `lead_status` when unsure |
| **New chat** | Only by deleting the lead's session, and the next one starts blank | `lead.newChat`. The new chat starts with the notes and a line naming the previous chat, which the lead reads with `lead.chat` |

So the durable part is the **notes**. dev-hub adds no rollover and no
`rollAt`/`stopAt`: Claude Code's compaction is the rollover (P1). guild pushed
compaction out to 1M tokens and rolled over itself. That is the part not to
copy.

### 4.2 What carries over, and where

| What | Where | Written by |
| --- | --- | --- |
| Decisions, preferences, open items to keep | `lead_state.notes` in dev-hub's SQLite (`DEV_HUB_HOME`), with `notes_at` | The lead (`lead.setNotes`), or the person in the Notes view |
| Agents at work | Nowhere new: `lead.status` derives them from `startedBy` and `sessions.list` | Nobody: it's live state |
| The previous chat | Claude Code's own transcript (P1), with its id in `lead_state.previous_session_id` | Claude Code |

**Why dev-hub's SQLite (the person's choice).** The notes are dev-hub's own
data about its own lead, and CLAUDE.md puts that in SQLite. No `notes.md`, no
`CLAUDE.md` in the lead's folder, and not Claude Code's auto memory.

- **One text**, changed with `lead.setNotes` by find-and-replace `edits`
  (T-101: a small change doesn't resend the whole text) or rewritten whole.
  Forgetting is a change without the item.
- **A cap:** 200 lines or 25 KB. The notes ride in every request's system
  prompt, so the cap holds back the context cost. It borrows the amount Claude
  Code loads of auto memory's `MEMORY.md`.
- **Auto memory off for profile sessions.** Claude Code's preset prompt tells
  every session about a file-based memory "written with the Write tool"
  (spike f). The lead has no Write tool, and a second memory would compete
  with the notes. A profile session launches with `settings: {
  autoMemoryEnabled: false }` (`sdk.d.ts` L9894), which drops that section.

### 4.3 How the notes reach a chat: the system prompt

The lead's brief (`brief.ts`) ends with a **"Your notes"** part: the notes as
they were when this chat launched, their date, and, unless the person chose
"forget", a line naming the previous chat ("Your previous chat was session
\<id\>; read it with `lead_chat` if you need its reasoning").

- **Two options were weighed:**
  - **N-A, appended to the system prompt** (`systemPrompt.append`, which the
    lead's profile already uses).
  - **N-B, `SessionStart` `additionalContext`** from an SDK hook callback
    (`sdk.d.ts` L7145–7171).
- **Chosen: N-A.** Through the SDK, a `SessionStart` callback fired only for
  `compact`. It didn't fire at startup or on resume (spike a), so N-B can't
  carry the notes into a new chat alone. N-A needs no new hook code in
  `sessions`.
- **Keeping them current.** The system prompt is fixed for one launch of the
  `claude` process. So:
  - `lead.setNotes` stores the text and also refreshes the lead session's
    stored profile (`sessions.setProfile`), so **every later launch** (resume
    after a restart, a stop, a new chat) starts with the current notes.
    `lead.start` already rebuilds the profile on each call.
    `sessions.setProfile` is `agents: false` and `ctx.call` passes the
    caller on, so `lead.setNotes` makes that one call as the person
    (`ctx.as("user")`), as rooms posts with `ctx.as`. The profile is the lead
    feature's own brief and scope verb; only the notes text came from the
    agent, and it is capped.
  - **After compaction** the system prompt still holds the launch-time notes.
    Changes the lead made since then are in the compaction summary: in the
    spike, after `/compact` and after an auto-compaction, the lead listed a
    note it had added mid-chat (spike b). The brief adds: "your notes below
    are as of this chat's launch; after a compaction, or before you rely on a
    detail, call `lead_notes`".
  - **The person's edits** while the lead runs apply from its next launch.
    The brief tells the lead to call `lead_notes` before rewriting them, so it
    doesn't write over the person's edit with an old copy.

### 4.3a Notes per project (T-40)

The notes come at two levels: the **general notes** above (how the lead
works, what applies everywhere) and **one notes text per project** (that
project's conventions, rules, decisions, work in flight and what waits for
the person), in `lead_project_notes`, with the same cap each. Both record
when they changed and who changed them (`by`: the person or the lead).

- **Verbs:** `lead.projectNotes { projectId }` and `lead.setProjectNotes {
  projectId, text }` (replace whole; read first), scoped to one project.
- **Who writes:** the person (any registered project but the lead's own
  folder) and the lead's own chats (a project it sees). A room lead, another
  session and an agent with no session (the CLI) are refused, as for the
  general notes.
- **Who reads:** the person, any project's. An agent only a project the lead
  sees now (ticked and still listed, as `lead.visible` gives it; a room lead:
  only its room's project). Unticking, hiding or removing a project takes its
  notes out of the verbs' reach at once, and out of every prompt dev-hub
  renews from then on (a room lead's brief, renewed on a feature switch,
  checks again). A lead chat already running keeps the index it launched with
  until its next launch.
- **On demand, not inlined (decided by the builder).** The main lead's prompt
  carries the general notes plus an index of the projects it sees that have
  notes (name, id, last changed, first line). The brief and the verbs'
  descriptions tell it to read a project's notes before acting there. Reasons:
  inlining N projects of up to 25 KB each would make every request's prompt
  grow with the number of projects, a budget would cut some projects' notes
  without the lead knowing which, and a launch-time copy goes stale while a
  read on demand is current. A **room lead** works in one project, so its
  brief inlines that project's notes (bounded by the one cap).
- **Kept on removal:** removing a project from dev-hub keeps its notes, as
  the personal library is kept. They are keyed by the project's id, and a
  folder added again gets a new id, so for now they come back only by that id
  (`lead.projectNotes` as the person); carrying them over on re-add waits
  until it is missed.
- The person edits them in Settings → Lead (general) and in Project settings
  → Lead notes (per project).

### 4.4 Asking with buttons: `AskUserQuestion`

**How the SDK delivers it** (spike d). With `tools: ["AskUserQuestion"]`, the
tool is the lead's only built-in tool. When the lead calls it, the host's
`canUseTool` gets `toolName: "AskUserQuestion"` and `input.questions` (each
with `question`, `header`, `options` of `label` and `description`, and
`multiSelect`). The host answers with `{ behavior: "allow", updatedInput: {
...input, answers: { [question]: label } } }`. Claude receives "Your questions
have been answered: …" as the tool result and goes on in the same turn.

**What dev-hub already has.** `sessions`' host turns exactly that call into a
`question` item (`host.ts`, `canUseTool` and `Questions`), sets the session
`waiting`, and settles it from `sessions.answer` (risk approve: the person's
alone). The chat shows the question with clickable options, and the lead's
view is that chat. So nothing new is drawn.

**What changes:**

- `SessionProfile` gains `askUser: boolean` (default false). It is generic:
  a profile session with it launches with `tools: ["AskUserQuestion"]`
  instead of `tools: []`. No other built-in tool is offered.
  `AskUserQuestion` stays out of `allowedTools`: pre-allowed, it would skip
  `canUseTool` and return with no answers.
- `lead.start` sets `askUser: true` in the lead's profile.
- The brief says when to ask: a choice the person must make, with two to four
  options, rather than a guess. It never asks to approve something the person
  approves elsewhere.

## 5. Design options and the decisions

### 5.1 Core: hearing events, and who called

Both are decided (answer 1). No ADR: both can be removed, and no decision
changes.

**Who called (slice 1).** Core gains `ctx.session?: string`, the dev-hub
session whose in-process `devhub` tools made the call. `hub-tools.ts` sets it
alongside `ctx.as("agent")`. The CLI and `devhub mcp` leave it unset, because
`DEV_HUB_SESSION_ID` is an environment variable any process can fake.

- **Why it's needed.** Agent teams needed the same identity and worked around
  it with a random key per member (agent-teams 5.5: "`ctx` carries no calling
  session"). Here it backs three things:
  - `startedBy` (3.4);
  - `from` labels (3.3, slice 2);
  - `lead.setNotes` accepting only the person or the lead's own sessions
    (6.1).
- **Its size.** About 10 lines in core: a field that `ctx.call` passes on,
  set with `as("agent", { session })` (today's `as(caller)` takes only the
  caller).
- **The alternative** binds a hidden field into each session's
  `sessions.start` tool with LOCAL-28's bound verbs. That needs a secret per
  session, as rooms' member keys do, and is more code for the same guarantee.

**Hearing events (slice 2).** Only core can reach the bus: `VerbContext` has
`emit` and no `subscribe` (`core/context.ts`).

| | W-A: features subscribe; lead owns the wake | W-B: `sessions` reports to the starter | W-C: lead polls `sessions.list` on a timer |
| --- | --- | --- | --- |
| Core | +~25 lines: an optional `on: { [type]: handler }` in `defineFeature`, subscribed when the feature starts and dropped when it stops (`core/runtime.ts`) | none | none |
| `sessions` | `startedBy`, `from` | Those, plus batching, the guard and the wake text (~120 lines), in a feature that shouldn't know about leads | `startedBy` |
| D8 / D13 | Fits D8's wording ("talk through verbs and core events"). Events push | Generic, but the wake policy lives far from the lead | Polls, like guild's `follow` |

**Decided: W-A.**

- **A smaller variant was weighed:** a `subscribe` on the context the `start`
  hook gets, with the feature unsubscribing in `stop`. It is about the same
  size, but every feature must remember to unsubscribe. The `on` map lets core
  do it, including on a switch-off.
- **The handler runs as the person.** Its context has caller `"user"`, as a
  `start` hook's does, so it may send to the lead even when the person
  loosened it (a risk, section 7).

### 5.2 Memory

| | M-A: Claude Code's auto memory | M-B: notes file imported by `CLAUDE.md` | **M-D: notes in the lead's SQLite table** | M-C: guild's handover |
| --- | --- | --- | --- | --- |
| P1 | Purest | Claude Code's `CLAUDE.md` and `@import` | dev-hub's own data in SQLite, as CLAUDE.md says | dev-hub's own file and summariser |
| D11 (no built-in tools) | Breaks it: Write and Edit | Keeps it | Keeps it | Keeps it |
| Reaching a chat | Claude Code loads it | Claude Code loads it | The appended system prompt (4.3) | A handover message |
| Size | Small, plus path rules in `sessions` | ~150 lines in `lead` | ~150 lines in `lead` plus a small view | ~600+ (guild's `observe.ts`, `lifecycle.ts`, rollover) |
| Extra model calls | none | none | none | One per rollover |

**Decided: M-D** (answer 2). M-B's file and the `CLAUDE.md` it needed are
dropped. Because there is no file the person can open, the Notes view comes in
slice 1. Without it, the minimum would be `devhub lead.setNotes` from the CLI,
which the person would rarely use.

## 6. The design in D8's terms

### 6.1 Verbs (`features/lead` unless marked)

| Verb | Risk | Scope | Agents | Slice | What it does |
| --- | --- | --- | --- | --- | --- |
| `lead.status` | read | `"free"` | yes | 1 | The lead's current and previous chats, and the sessions they started that haven't finished, cut to the visible projects by the verb itself |
| `lead.chat` | read | `"free"` | yes | 1 | A lead chat's transcript (through `sessions.transcript`). Refuses any session outside the lead's own project, which is never visible to it, so `sessions_transcript` can't serve this |
| `lead.notes` | read | `"free"` | yes | 1 | The notes' text and when they last changed |
| `lead.setNotes` | write | `"free"` | only the lead's own sessions | 1 | Replaces the notes (at most 200 lines / 25 KB), refreshes the lead session's stored profile, and emits `lead.notesChanged`. Refuses an agent whose `ctx.session` isn't in the lead's project |
| `lead.newChat` | write | `"free"` | no (`agents: false`) | 1 | Starts a fresh, empty lead session. Sets `previous_session_id` unless `forget` |
| `lead.setWake` | write | `"free"` | no (`agents: false`) | 2 | The one switch: `{ on: boolean }` |
| `lead.resumeWakes` | write | `"free"` | no (`agents: false`) | 2 | Resets the guard and flushes untold reports |
| `lead.wakeGuard` | read | `"free"` | yes | 2 | The loop guard's `pauseAfter` (default 20, 0 = never pause) |
| `lead.setWakeGuard` | write | `"free"` | no (`agents: false`) | 2 | Sets `pauseAfter` (3.5) |
| `sessions.send` (+`from`) | write | unchanged | as today | 2 | Labels a message as not the person's; set by `sessions` for every agent caller, accepted from user callers |
| `sessions.startWithProfile`, `sessions.setProfile` (+`askUser`) | write | unchanged | no, as today | 1 | A profile may offer `AskUserQuestion`, its only built-in tool |

**Events:**

- `lead.notesChanged { text, at }`;
- `lead.wakeChanged { on, count, paused, pauseAfter }` (slice 2);
- wake turns arrive through the existing `sessions.item` and
  `sessions.upserted`.

**Storage:**

- `lead_state` gains `notes`, `notes_at` and `previous_session_id` (slice 1).
- `lead_reports` and a one-row `lead_wake` (`on`, `count`, `pause_after`)
  come in slice 2.
- `sessions` gains a `started_by` column. `from` lives in the transcript item;
  `askUser` lives in the stored profile JSON.

**Host (`features/sessions/host.ts`):**

- a profile session launches with `tools: profile.askUser ?
  ["AskUserQuestion"] : []` and `settings: { autoMemoryEnabled: false }`.

**Views (shadcn only):**

- The lead view's menu gets **New chat** and **New chat, forget this one**
  (slice 1). It also gets the wake switch and the guard setting (slice 2),
  with the paused banner and **Resume**.
- A **Notes** entry in the lead's sidebar section opens the `lead.notes` view:
  the text in a textarea with **Save** (`lead.setNotes`), its date, and the
  cap. It updates on `lead.notesChanged` (slice 1).
- `sessions`' chat gets the `from` row (slice 2). The lead's questions use the
  existing question item.

## 7. Slices, not planned, risks

**The spike ran first** (section 9). It changed slice 1: notes go in the
system prompt, not through `SessionStart`, and profile sessions turn auto
memory off.

**Slice 1: memory, and asking with buttons.** LOCAL-28 has merged, so nothing
waits.

- What it builds:
  - core's `ctx.session`;
  - `sessions`: `startedBy`, the profile's `askUser`, auto memory off
    for profile sessions;
  - `lead`: the notes column and the five slice-1 verbs, the "Your notes"
    part of the brief, the Notes view, and the New chat menu items;
  - brief rules: when to write notes, keep them short and dated, read them
    before rewriting them, "forget X", "don't keep this", call `lead_notes`
    and `lead_status` on a new chat or after a compaction, and when to ask with
    buttons.
- Tests at the verb seam:
  - `startedBy` comes only from `ctx.session`;
  - core: `hub-tools` sets `ctx.session`, `ctx.call` and `as()` carry it,
    and the CLI and `devhub mcp` leave it unset;
  - `lead.status` lists only lead-started sessions in visible projects;
  - `lead.chat` refuses sessions outside the lead's project;
  - `lead.notes` returns the text and its date;
  - `lead.setNotes` takes only the text (an agent can't change the profile's
    `scopeVerb` or `askUser` through it), emits `lead.notesChanged`, enforces
    the cap, refuses other agents, and refreshes the
    stored profile with the new notes;
  - `lead.start` and `lead.newChat` put the notes and the previous chat in the
    brief, and `forget` leaves the pointer out;
  - `lead.newChat` is refused to agents and starts empty;
  - host (fake SDK): a profile with `askUser` launches with
    `["AskUserQuestion"]`, one without it with `[]`, both with auto memory
    off, and `AskUserQuestion` is not in `allowedTools`; the lead's question becomes a question item answered by
    `sessions.answer`.

**Slice 2: wake.**

- What it builds:
  - core's `on` map;
  - `from` on `sessions.send` and its row in the chat;
  - `wake.ts`: reports, tell-once, the settle window, the flush, and the
    usage-limit wait;
  - `lead.setWake`, `lead.resumeWakes`, the guard and its setting
    (`lead.wakeGuard`, `lead.setWakeGuard`).
- Tests:
  - core: an `on` handler hears events while its feature runs, and not after
    `stop` or a switch-off;
  - idle, waiting and error make one report each; a repeated status, a stop
    and other sessions make none; a newer status replaces an untold one;
  - every agent's send gets a `from` (the session's title, else "an agent"),
    an agent's own `from` is ignored, and the person's sends have none;
  - reports within the window make one `sessions.send` with `from`;
  - a report from a project no longer visible is dropped;
  - the `start` hook flushes reports left from a shutdown;
  - nothing is sent while the lead is starting, running or waiting;
  - nothing is sent while a usage-limit window is rejected; the reset timer
    flushes, and `stop` clears it;
  - tell-once holds across a restart;
  - the guard pauses after 20, and the person or `lead.resumeWakes` resets it;
  - `lead.setWakeGuard` changes the count it pauses at, 0 never pauses, and
    it is refused to agents;
  - wakes are on by default, `lead.setWake { on: false }` collects nothing,
    `lead.setWake` emits `lead.wakeChanged`, and both setting verbs are
    refused to agents.

**Later, only when missed (P6):**

- a chat with no memory at all (answer 3: not yet);
- wakes on tickets or runs;
- refreshing the notes after a compaction with a `SessionStart` (`compact`)
  hook, if stale notes after a compaction are ever missed (4.3);
- "started by Lead" in the sidebar.

**Not planned:**

- per-kind wake switches, and per-delegation opt-out (answer 4);
- guild's memory system: automatic notes, a handover written by a model,
  lessons, recall, quote checks or promotion;
- summarising model calls, or a rollover of dev-hub's own;
- budgets or cost figures for wakes;
- polling;
- scheduled wakes or "remind me tomorrow" for the lead itself. Scheduled
  prompts are the `schedules` feature (D19, `docs/specs/schedules.md`): a
  schedule the lead makes starts sessions the wakes above report on;
- wakes for sessions the lead didn't start;
- live element cards;
- several leads.

**Risks:**

- **A wake loop.** The lead sends a step, the session finishes, and it goes
  again. The guard, the prompt rule and default-mode prompts in the delegated
  sessions bound it.
- **A wake the person wouldn't want.** The rule is in the prompt, but every
  wake turn and what followed shows in the chat, labelled. The switch turns
  wakes off.
- **Hostile output.** A wake carries up to 1,500 characters of a delegated
  session's output into the lead, and that text could ask it to do things or
  to write notes.
  - Notes accept only lead sessions, which doesn't stop a woken lead from
    writing them. `lead.notesChanged` makes each change visible, and the Notes
    view shows the text.
  - The handler runs as the person, so a wake reaches a lead the person
    loosened too. The lead has no tools a looser mode would free:
    `AskUserQuestion` only asks the person.
- **Notes drift or bloat.** The cap, dated items and the brief's "drop what's
  done" hold this back. The notes ride in every lead request.
- **Stale notes after a compaction.** The launch-time notes stay in the system
  prompt; later changes rely on the summary and the brief's "call
  `lead_notes`". The `SessionStart` (`compact`) hook is the fix if it's
  missed.
- **Core growth.** `ctx.session` is one field. `on` is the first server-side
  event hook; event shapes are already the browser's contract (D13), so the
  server reading them adds no new one.
- **Claude Code changes.** The spike's checks join the SDK-bump smoke test:
  notes in the system prompt after compaction, `SessionStart` callbacks
  (startup and resume may start firing), `AskUserQuestion` through
  `canUseTool`, `autoMemoryEnabled` in `settings`, a limited turn ending
  `idle`.

## 8. Decisions (the person's answers, 2026-11-24)

1. **Core: both additions, yes.** Features subscribe to events (W-A, core's
   `on` map), and `ctx.session`. No ADR.
2. **Memory lives in dev-hub's own SQLite**, the lead feature's own table in
   `DEV_HUB_HOME`. Not a `notes.md` imported by `CLAUDE.md`, and not Claude
   Code's auto memory. Not guild's memory system: the lead writes notes as
   things happen through verbs, and a new chat starts with them plus the
   pointer to the previous chat. How they reach a chat was left to this spec:
   the appended system prompt (4.3). The person views and edits them (verbs,
   and the Notes view, since there is no file to open).
3. **A chat with no memory: not yet.**
4. **One wake switch**, on or off for the lead. No per-kind switches, no
   per-delegation opt-out.
5. **Wakes wait for Claude's usage limit to reset**, sharing rooms' way of
   waiting. The lead reads `sessions.account` itself (3.5), the smaller of the
   two options.
6. **Wakes on by default.**
7. **Slice order: memory first, then wakes.** LOCAL-28 has merged.
8. **The lead asks with buttons in the first slice**, through
   `AskUserQuestion` and sessions' existing question item (4.4). A woken lead
   that asks waits, and the wait shows (3.2).

## 9. Spike results (2026-11-24)

**How it ran.** Throwaway scripts in `/tmp/durable-lead-spike/` (deleted
afterwards) drove the installed `claude` 2.1.331 through the Agent SDK
0.3.325, with the lead's options (`systemPrompt` preset with `append`, `tools:
[]`, `strictMcpConfig`, `settingSources` as the host sets them), on `haiku`.
`ANTHROPIC_BASE_URL` pointed at a local logging proxy that forwarded to the
API, so each request's system prompt, messages and tools could be read
directly. For (c) and (e) a scratch dev-hub ran on port 5470 with a scratch
`DEV_HUB_HOME` and a scratch project, its sessions going through the same
proxy; a WebSocket client logged every `sessions.upserted`. For (e) the proxy
answered with a fake 429.

| Check | Result |
| --- | --- |
| (a) notes into a new chat, through `/compact` and auto-compaction | **System prompt: pass. `SessionStart` callback: fires only for `compact`** |
| (b) what the lead recalls after compaction | **Pass**: launch notes and a mid-chat change |
| (c) statuses a restart emits | **No settling status**: no false wakes |
| (d) `AskUserQuestion` through the SDK | **Pass**, and the host's existing path fits |
| (e) usage-limit wait by reading `sessions.account` | **Pass, simulated**; a limited turn ends `idle` |
| (f) extra: auto memory in the lead's prompt | **Present; `settings.autoMemoryEnabled: false` removes it** |

- **(a) Getting the notes in.** Both ways ran at once, with different
  codewords: one in `systemPrompt.append`, one returned as
  `additionalContext` from an SDK `SessionStart` hook callback.
  - The appended text was in the system prompt of every main request: the
    first turn, after `/compact`, after an auto-compaction, and after a resume
    in a new process. The system prompt is not part of what compacts.
  - The hook callback fired **only with `source: "compact"`**. It didn't fire
    at startup (streaming input, as the host runs) or on resume. After
    `/compact` its context arrived in the first message and the lead quoted
    it. So the SDK callback can't start a new chat with the notes, and N-A is
    chosen (4.3).
  - Auto-compaction was forced with `CLAUDE_CODE_AUTO_COMPACT_WINDOW=40000`
    (`CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` alone didn't trigger it). It reported
    `trigger: "auto"` (41k → 18k tokens) and behaved like `/compact`.
- **(b) Recall after compaction.** A stand-in `lead_setNotes` tool (an
  in-process MCP server, as `devhub` is) received a mid-chat decision. After
  `/compact`, and separately after an auto-compaction, the lead was asked,
  without tools, what its notes held. Both times it listed the launch-time
  codeword and the mid-chat decision, from the summary. It said itself that it
  hadn't re-read them and offered to call `lead_notes`, which is what the brief
  will ask. A detail it never wrote down (a favourite colour) was also recalled
  after a small `/compact`, but nothing guarantees that for a long chat; the
  notes are what's meant to last.
- **(c) Restarts.** Three sessions were brought to `idle`, `waiting` (a Bash
  permission prompt) and `stopped`.
  - Each settled turn emitted its status twice (`idle`, `idle`).
  - **Ctrl+C (SIGINT):** the shutdown emitted `stopped` for the idle and the
    waiting session (the pending prompt is cancelled). The next start emitted
    no `sessions.upserted` at all.
  - **Hard kill (SIGKILL)** with one `idle` and one `waiting`: after the start,
    the idle one was still `idle`, with no event, and the waiting one was
    `stopped` (`recover()` at start-up).
  - So no restart emits `idle`, `waiting` or `error`, and the stored
    `last_status` plus "only a change counts" make no false wakes (3.2).
- **(d) `AskUserQuestion`.** With `tools: ["AskUserQuestion"]`, init listed it
  as the only tool, and the requests carried it (beside the SDK's
  `DeferredToolPlaceholder`). Asked to choose a project, the lead called it;
  `canUseTool` got `AskUserQuestion` with `questions[{ question, header,
  options[{ label, description }], multiSelect }]`. The answer, sent after a
  90-second wait as `updatedInput: { ...input, answers: { [question]: "web" }
  }`, came back to the lead as "Your questions have been answered: …="web"",
  and it went on in the same turn. This is the shape `host.ts` already builds
  for `sessions.answer`, so the host needs only the `askUser` switch.
- **(e) Usage limit.** The proxy returned 429 with the
  `anthropic-ratelimit-unified-*` headers (five-hour window rejected).
  - A `sessions.send` to a session ran a turn that ended at once. The session
    went `idle` (not `error`), with the assistant text "You've hit your 5-hour
    limit · resets 7:10pm" and a system line naming the reset time.
  - `sessions.account` then reported `fiveHour: { status: "rejected",
    resetsAt }`, and a copy of rooms' `limitResets` check, calling only
    `sessions.account` over HTTP, returned that reset time: what the lead's
    wait needs, without importing rooms.
  - With the proxy forwarding again, the next send ran a normal turn, and
    `sessions.account` reported `allowed`. A rejected window whose reset has
    passed is ignored by the check anyway.
- **(f) Auto memory.** The lead's logged system prompt held Claude Code's
  "# Memory" section: "a persistent file-based memory at
  `~/.claude/projects/<cwd>/memory/` … write to it directly with the Write
  tool", which the lead can't do. `autoMemoryEnabled` is a `Settings` field,
  not an `Options` field; passed as `settings: { autoMemoryEnabled: false }`
  it removed the section (9.9k → 7.8k characters of system prompt). Slice 1
  does this for every profile session (4.2).

**What the spike settled:**

- Notes reach a chat in the appended system prompt, refreshed in the stored
  profile on every change (4.3). No `SessionStart` hook in slice 1.
- Profile sessions launch with auto memory off.
- `AskUserQuestion` needs only `askUser` on the profile; the question item and
  `sessions.answer` are reused.
- Wakes count status changes, not repeats; restarts need no special case.
- The lead's usage-limit wait reads `sessions.account`, as rooms' does.

## 10. Decided last points (2026-11-24)

These were open with a recommendation; the person took each recommendation
(LOCAL-32).

1. **Board wording beside D11: applied.** Four board lines read against answer 2: D11's
   own "with its notes as plain files there", open question 6 ("with its notes
   as plain files there?"), the layer-3 risk line ("plain files it reads, not
   a store of its own") and the "Not planned" item "A memory store of
   dev-hub's own". The D11 wording (section 11) replaced the first; question
   6's answer points to it; the risk line reads "a short notes text the lead
   writes through verbs, not guild's memory system", and the Not planned item
   "A memory system like guild's (automatic notes, model-written handovers,
   lessons)".
2. **A long question wait: no timeout of dev-hub's own.** The spike answered
   after 90 seconds; hours were not tried. If Claude Code ever ends a long
   wait, the lead asks again (the brief's rule for a cancelled question).
3. **The person's edits while the lead runs apply from its next launch**, and
   rely on the lead reading before rewriting. If an overwrite is ever seen,
   `lead.setNotes` can take the `notes_at` it read and refuse a stale one.
4. **The loop guard becomes a setting** (slice 2; 3.5).

**Slice 1's own decisions, accepted:**

- auto memory off for every profile session (4.2);
- `lead.setNotes` refreshes the stored profile through `ctx.as("user")` (4.3);
- the Notes view comes in slice 1 (5.2).

**How slice 1 was built (LOCAL-32), where the spec left a choice:**

- `ctx.as(caller, { session })` sets the calling session; it is never carried
  over, so `ctx.as("user")` drops it. `ctx.call` passes it on.
- `lead.status` lists sessions started by **any** lead chat (any top-level
  session in the lead's project, not only the current and previous), in the
  visible projects, whose status isn't `stopped`.
- `lead.chat` returns the user's and the lead's messages only (no tool calls),
  so the tool answer's 60k cut keeps the reasoning; `id` defaults to the
  previous chat. **Forget holds in the verbs too:** `lead_state.forgot_at`
  records the last "New chat, forget this one", and `lead.chat` refuses any
  chat that started before it, so an old chat's id (e.g. a `startedBy` in
  `lead.status`) can't be read back.
- `lead.newChat` leaves the old chat as it is (not stopped); a running turn
  there finishes.
- The New chat items sit in the sidebar's Lead "Chat" row (its "…" and
  right-click menu) and the command palette: the lead's chat is the sessions
  view, which the lead feature can't add a menu to (D8).

## 11. D11 wording (applied to the board 2026-11-24)

> **D11 · The lead runs in its own folder, on opt-in projects, and lasts**
> (2026-11-18, amended 2026-11-24)
>
> The lead is a session in a dev-hub folder (`$DEV_HUB_HOME/lead`). It has no
> built-in tools except `AskUserQuestion`, only dev-hub's MCP verbs, so it can
> delegate, manage and ask the person, but never edit a project's code itself.
> Per P4 it has every verb the app has (never an approve verb), including
> harness edits in layer 2, and knows how dev-hub is built from the feature
> manifests and a short brief. It sees only projects you mark as visible to
> it. It is the `lead` feature, off by default; the user turns it on in
> Settings, where it applies at once (2026-11-23).
>
> **It lasts (2026-11-24).** It remembers across chats through short notes it
> writes as things happen, kept in dev-hub's SQLite and given to every chat in
> its system prompt; the person sees and edits them. A new chat knows the one
> before it, unless told to forget it. Claude Code's compaction is the only
> rollover. It **wakes** when a session it started finishes, asks the person
> or fails: one batched turn once it is idle, after Claude's usage limit
> resets, paused after 20 wakes without the person, and switched off with one
> switch (on by default). Not guild's memory system: no automatic notes, no
> handover written by a model, no lessons. Spec and spike results:
> `docs/specs/durable-lead.md`.

## 12. How slice 2 was built (LOCAL-33)

Where the spec left a choice, or the build differs:

- **Core's `on` map** (`core/feature.ts`, `core/runtime.ts`): handlers hear
  the bus from after `start`; on a switch-off they stop before `stop`. At
  shutdown they keep hearing until every feature has stopped, so a delegated
  turn that ends during the drain is still recorded and sent after the next
  start (3.2). Handlers run after the emit returns, and a failure is logged.
- **`lead.wakeGuard` returns the whole wake state** (`on`, `count`,
  `pauseAfter`, `paused`, `held`), the shape `lead.wakeChanged` carries, so
  the menu needs one read. `held` counts only reports from projects the lead
  still sees; a question answered since counts until the next flush drops it.
- **A wake is sent only when the lead is idle, stopped or failed** (`error`):
  `sessions.send` resumes a failed chat from its transcript, as it does a
  stopped one, so the next report recovers it (LOCAL-35). The lead failing
  doesn't flush by itself, so dev-hub never resends into a chat that just
  failed; reports held then wait for the next report, **Send now** or the
  person writing, and the sidebar says "Chat failed · N reports held".
- **The settings sit in the sidebar's Lead "Chat" row menu** ("…" and
  right-click), beside New chat, for the reason slice 1 gave (10): the lead's
  chat is the sessions view, which the lead feature can't add to (D8).
  **While paused**, a line under the Chat row says "Wakes paused after N
  without you · M waiting" with **Resume**; the row's own label stays the
  chat's session status, as session rows show it, so the pause is said once
  (LOCAL-35). In the
  chat itself, the last wake before a pause says so in its first line
  (`· wakes pause after this one`) and asks the lead to tell the person.
- **`from` labels:** an agent's label is its session's title, or "an agent"
  when no session is known or the title is empty or "dev-hub" (a session
  can't rename itself into dev-hub). The relay path to a subagent carries the
  label too. Session ids in a "From" row are plain text, not links (not yet
  missed).
- **Switching wakes off** drops the untold reports; statuses are still
  tracked, so turning them on again doesn't report an old move.


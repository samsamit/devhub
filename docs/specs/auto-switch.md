# Auto-switch: another provider when a usage limit is close (spec)

**Status:** decided 2026-12-01 (LOCAL-69): the owner accepted every
recommendation ("Decided" at the end). Slice 1 (the rule, between turns) and
slice 2 (the retry) are built; slice 2 skipped its spike at the owner's word,
and the owner checks it with real accounts ("As built (slice 2)"). It un-parks "Automatic fallback
to another Claude provider on a usage limit" (board, Next; D20, D22). It builds
on `docs/specs/providers.md` (LOCAL-63: providers, the folder rule, the switch
path) and on LOCAL-67's usage windows per provider (providers.md section 2,
"Usage windows"), which landed on `main` (`183de52`).

## Goal

When a session's provider gets close to a usage limit, dev-hub moves that
session to another provider by itself, at a turn boundary, through the
switch path that already exists, and says so in the chat. Ongoing sessions,
new ones, the lead, room members and scheduled runs all follow one rule. Work
keeps going on a second plan without the person watching the bars, and
nothing moves silently.

What it can't do (the folder rule, providers.md section 3): a session that
has started can move only to a provider on its **home folder**. So for an
ongoing session, auto-switch helps only between providers that **share
sessions**. Typically that is Claude's own login plus wrapper-script providers
(a `setup-token` token) on the same folder. A second login folder
(`~/.claude-work`) takes **new** sessions only. Settings says this plainly
(section 7).

## 1. The words (for `CONTEXT.md`)

**Auto-switch**:
dev-hub moving a session to another provider by itself because its provider
is closing on a limit. A hand switch (`sessions.setProvider`) is not one.

**Closing** (a provider, for a session):
A window that counts for the session is at or over the threshold, or is
`rejected`.

**Window that counts**:
The plan's five-hour and weekly windows always. A scoped window (weekly Opus,
weekly Sonnet, a `model:<name>` bucket) counts when the session's model is in
it (section 3.2).

**Fallback order**:
The person's ordered list of providers that auto-switch may use. A provider
not on the list is never used automatically.

## 2. The settings

Settings › Providers holds them, and they are stored with the providers in the
`sessions` feature's SQLite. They are not a customisation (P8): core's
customisations are per project and shape a feature's data and views, while
this is the person's own choice of whose plan is spent, one choice for all of
dev-hub, beside the default provider and with the same owner. No per-project
override (it isn't asked for, and a project doesn't own a plan).

| Setting   | Values                          | Default | Stored as                                      |
| --------- | ------------------------------- | ------- | ---------------------------------------------- |
| on        | on / off                        | off     | `sessions_auto_switch.on`                      |
| threshold | whole percent, 50 to 99         | 90      | `sessions_auto_switch.threshold`               |
| order     | providers in order; others never | empty  | `sessions_accounts.fallback_rank` (null = never) |

- `sessions_auto_switch` is a one-row table (migration `018-auto-switch`). The
  order is a column on each provider, so a removed provider leaves the order
  by itself and a new one starts outside it ("never").
- **The default provider is always first** in effect and is not ranked: new
  sessions try it first, and the order names where to go next.
- Turning it on with an empty order changes nothing. The page says "Add a
  provider to the order to use auto-switch".
- One threshold for every window. A per-window threshold isn't asked for.

**Verbs** (in `sessions`):

| Verb                     | Risk  | Agents | Does                                                                  |
| ------------------------ | ----- | ------ | --------------------------------------------------------------------- |
| `sessions.providers`     | read  | yes    | Also answers `autoSwitch: { on, threshold, order: [providerId] }`.    |
| `sessions.setAutoSwitch` | write | **no** | `{ on?, threshold?, order? }`; `order` is the whole list, checked against existing providers. Scope `free`. |

Event: `sessions.autoSwitch { settings }` when they change, so the Settings
page and the waits (section 5) look again.

**Agents.** Changing the setting is the user's alone (`agents: false`), for
the reason `sessions.setProvider` and `setDefaultProvider` are: it decides
whose plan is spent. Agents can read it (the lead can explain why a session
moved). An auto-switch is dev-hub's own act at a turn boundary, not a tool
call, so no agent's tool switches gate it and no agent can start one.
`sessions.start` still takes no provider (providers.md, "Decided by the
lead" 9).

## 3. Picking the target

One pure function in `features/sessions/auto-switch.ts`:

```ts
pickProvider(session, providers, settings, nowMs):
  | { stay: true }                                   // not closing, or off
  | { stay: true; why: NoTarget }                    // closing, nothing eligible
  | { to: ProviderSummary; model: string | null; because: Closing }
```

It reads `currentLimits(provider.limits, nowMs)` (LOCAL-67), so a window past
its reset has no figure and doesn't count.

### 3.1 When the session's provider is closing

Its provider is **closing** when any window that counts has
`utilization >= threshold`, or `status === "rejected"`. With no reading, it is
not closing.

### 3.2 Which windows count

- `fiveHour`, `sevenDay`: always.
- `seven_day_opus` / `seven_day_sonnet`: when the session's model (its own,
  else the provider's default as the probe resolved it) is that family, by
  the family word in the model id or alias (`opus`, `sonnet`).
- `model:<name>`: when the bucket's display name names the session's model
  family the same way. Display names are the server's and may change, so a
  bucket that matches no family counts for nobody.

### 3.3 The candidates, in order

The default provider, then the fallback order (skipping the session's own
provider and any provider already tried). The first that passes every check
wins:

1. **Folder rule.** For a started session the provider's folder must be the
   session's home folder (`switchRefusal` returns nothing). A session that
   hasn't started has no home folder and can take any provider.
2. **Usable.** No `problem` (`needsBinary`, `notSignedIn`) and signed in, as
   far as the last probe says.
3. **Room.** Not closing for this session by 3.1 and 3.2. **No reading counts
   as room** (the ticket's rule: dev-hub runs no probe turns). A reading
   marked `reset` counts as room.
4. **The model** (section 3.4).

### 3.4 The model

- The session has no model of its own (`null`): it runs on the target's
  default. No check.
- The target's probe listed no models (`null`): taken as offered, as
  `offers()` does today.
- The target offers it (`offers()`: the same `value` or `resolvedModel`): kept.
- Otherwise, **a close equivalent**: the target's choice whose value or
  resolved model is the same family (`opus`, `sonnet`, `haiku`), preferring
  the family alias (`opus`) over a pinned id. The switch line names it: "…
  runs Opus 4.6 there in place of opus-4-7".
- No same-family choice: the target is skipped ("Work doesn't offer an Opus
  model"). dev-hub never moves a session to another family by itself.

The effort setting is kept. A target whose model refuses it says so when the
turn starts, as a hand switch does today.

## 4. When the check runs, and the switch

**Before each turn starts, on the last reading.** The host runs `pickProvider`
in exactly one place: `send()` (and `relay()` for its owner) **before**
`liveFor`, when the session is between turns (`BETWEEN_TURNS`). It runs for
every message from the person, the lead's wakes, room delivery and a
schedule's first message, since all of those go through `sessions.send` or
`sessions.start`.

- A message sent **during** a turn folds into that turn (Claude Code does
  this), so no check runs and nothing moves.
- A turn Claude Code starts by itself (the follow-up of a background task or
  a relayed subagent) has no send to check at. It runs where the process is.
  The next send checks.
- A subagent inside its parent runs on its parent's provider. A forked
  subagent with its own query is checked like a session.

**The switch** is `setProvider`'s body without its `agents: false` gate, as
one host function `moveSession(id, target, model, reason)`, shared by the
verb and auto-switch so both write the same things. It does
`sessionOn(...)`, saves the model if it changed, puts the chat line
(section 6), and emits `sessions.account` for the target. Then `liveFor`
does what it does for a hand switch: `mustRestart` sees the new provider, the
idle process is stopped (fully, so two `claude` never write one transcript),
and the transcript resumes on the target. The message goes on the new
process.

- If the old process doesn't stop within `RESTART_WAIT_MS`, a hand switch
  fails with "hasn't stopped yet". An auto-switch instead **puts the stored
  provider back** and sends on the old process, with the line "Couldn't move
  to Work yet: the last `claude` process is still stopping. This turn runs on
  Claude." Auto-switch never makes a send fail.
- **No switching back.** Nothing moves a session back when its old provider
  resets (the ticket's rule: the first turn after any move re-reads the
  whole context uncached). A later move happens only when the provider it is
  on now is closing, and by the same rule its old provider is eligible again
  then.

### 4.1 A running turn, and a turn that hits the limit mid-way

A running turn always finishes where it is. dev-hub never interrupts it to
move.

What the installed SDK (0.3.332, `sdk.d.ts`) reports about a limit during a
turn:

- `rate_limit_event` (`SDKRateLimitInfo`): `status` `allowed` /
  `allowed_warning` / `rejected`, `rateLimitType` (`five_hour`, `seven_day`,
  `seven_day_opus`, `seven_day_sonnet`, `seven_day_overage_included`,
  `overage`), `utilization`, `resetsAt`, plus overage fields. It is sent
  "when rate limit info changes", during the turn. LOCAL-67 folds it into the
  provider's windows already (`noteRateLimit`), so a reading that crosses the
  threshold mid-turn is there for the **next** turn's check.
- An `assistant` message with `error: "rate_limit"` (`SDKAssistantMessageError`)
  is the synthetic API-error message the turn ends with.
- The `result` carries `is_error` and an optional `terminal_reason`. No
  `TerminalReason` or result subtype means "usage limit" by name.
  `blocking_limit` is not documented, and dev-hub shouldn't read it as the
  plan limit without a spike.
- `system/api_retry` carries `error: "rate_limit"` for retryable 429s, which
  Claude Code retries by itself. Those are not the plan limit.

So **a mid-turn limit can be caught**, but only after the turn is over. dev-hub
treats a turn as **stopped by a usage limit** when, for the provider it ran on,
a `rate_limit_event` with `status: "rejected"` for a window that counts arrived
during the turn, and the turn ended with `assistant.error === "rate_limit"` or
an error result. A `rate_limit` error with no `rejected` event (a server-side
429 after retries) is not one, and the turn fails as it does today.

**The retry, once per turn:** with auto-switch on, a turn stopped by a usage
limit runs `pickProvider` at once (the rejected window makes the provider
closing). If it finds a target, the session moves as above and dev-hub sends
one message on the new provider:

> dev-hub: the last turn stopped at Claude's usage limit and this session
> moved to Work. Carry on from where you stopped.

It is a dev-hub line in the transcript (shown as "From dev-hub", like the
lead's wakes), not a re-send of the person's message: that message and any
tool calls already made are in the transcript, and sending it again would
ask for the work twice. The retry turn is marked, so a second limit in it
does not retry again. It falls back to today's behaviour (section 8).

Two things the types don't settle, which slice 2's spike checks with a real
account near a limit. **First**, whether Claude Code drops its synthetic
API-error message on resume, or the model sees it. **Second**, whether the
turn's partial tool work reaches the transcript before the error. If the
spike shows the transcript can't be carried on cleanly, slice 2 ships without
the retry: the turn ends as today, and the next send moves.

## 5. New sessions, the lead, rooms and schedules

**New sessions** (`sessions.start` and the first start of any session, in
`providerOf` rule 1). With auto-switch on, a session that has no provider of
its own starts on the first candidate of 3.3 that isn't closing (the default
first), in place of always the default. No folder rule applies yet. Its home
folder becomes that provider's folder. The default provider doesn't change:
the person's choice stays, and once the default has room new sessions go back
to it. That is not "switching back", since nothing that exists moves.

**The lead** is a session like any. Its first start follows "New sessions",
and each later turn (a person's message, a wake) is checked before it starts.

**Room members** are sessions, each checked at its own delivery. A room can
end up with members on different providers. That is allowed already.

**Scheduled runs** start a new session, so they follow "New sessions".

**The waits** (providers.md section 6) need one change, made in the host and
not in each feature. `sessions.account { sessionId }` answers for the
provider **the session's next turn would run on**: `pickProvider`'s target
when it would move, else its own. `sessions.account {}` answers for the
provider a new session would start on. Each wait asks the same verb and holds
only on `rejected` as today. So with auto-switch on:

- the lead's wake held for Claude's limit is released as soon as a provider
  that shares the lead's folder has room, and the wake's send moves it;
- a room message held for a recipient goes out once each recipient's next
  provider has room;
- a held schedule starts when any provider in the order has room.

The waits already look again on every `sessions.account` event. They must
also look again on `sessions.autoSwitch`, which the host covers by emitting
`sessions.account` for the default when the settings change. Lead, rooms and
schedules stay unchanged; only their tests grow.

## 6. What the person sees

- **A line in the chat**, stored with the session's items (its record), once
  per move:
  "Switched to Work: Claude's 5-hour window is at 92% (resets 14:10). This
  turn reads the context again without the prompt cache." It adds the model
  when that changed (3.4), and "after the last turn stopped at the limit" for
  a retry. The time is local, like LOCAL-67's reset copy.
- **The provider picker** shows the new provider (the session's `accountId`
  changed and the summary is re-sent as for a hand switch).
- **An event** `sessions.autoSwitched { sessionId, from, to, window,
  utilization, resetsAt, model?, retry }`, so other features and the lead can
  hear it. Notifications are not added (the line is enough; decided 8).
- **New sessions** say nothing in the chat: they start where they start, and
  the picker shows it. The sidebar foot's card adds one line while the
  default is closing: "New sessions start on Work while Claude is at 92%."
- **No target**, said once per closing window and session (id
  `auto-switch:none:<window>:<resetsAt>`): "Claude's 5-hour window is at 93%
  and no other provider can take this session: Work keeps its history in
  ~/.claude-work, Token B is at 95%. It carries on here and waits for the
  reset at 14:10 if it reaches the limit."
- **Settings › Providers** gains an "Auto-switch" block over the list: the
  switch, the threshold (a number field with %), and the order (each
  provider with up/down and an "Use automatically" checkbox; the default shown
  first and fixed). Under it one line per folder group, from the same sharing
  data as the folder line: "Sessions on Claude's own folder can move between
  Claude and Token B. Work has its own folder: only new sessions go there."
  The UI is shadcn controls from `@dev-hub/core/ui` (D14), with no new custom
  piece.

## 7. Failure cases

| Case | What happens |
| --- | --- |
| Off, or empty order | Today's behaviour exactly. |
| Closing, nothing eligible | Stays, the "no target" line once, waits on `rejected` as today. |
| Target has no reading and is in fact full | The turn fails on its limit. With a retry left it moves again (3.3 skips tried providers), else it waits. |
| Target's sign-in refused at the turn (`authentication_failed`) | Marked `notSignedIn` as today, so it is no longer eligible. The turn's error shows. The next send picks again, and the old provider is a candidate again. |
| Target's launch fails (bad binary, `needsBinary`) | Not eligible by 3.3.2 when known. Otherwise the launch error shows, the provider gets its problem mark, and the next send picks again. |
| Old process won't stop in time | Puts the provider back and sends on the old one (section 4). |
| Stale reading on the session's own provider | Counts as is until its reset. LOCAL-67 reads usage after each turn (at most once a minute), so a provider in use is fresh. An idle provider may read old, which errs towards staying. |
| Readings swing around the threshold | No back-and-forth: a session moves only off a closing provider, and the one it left is closing too. |
| Model not on the target, no same family | Target skipped (3.4). |
| Person switches by hand to a closing provider | Pinned until that window resets (decided 7). |
| Session in a looser permission mode, or a schedule's unattended run | Moves the same way. The mode is stored per session and resumes. |
| A ticket's or a room's bound verbs | Kept: they are bound to the session, not the process. |
| Background commands of the old process | End with it, as the hand-switch line says. |
| Provider removed or its folder changed mid-way | `providerOf` rules 3 and 4 run first, as today, then auto-switch. |

## 8. Not in scope

Copying transcripts between config folders; probe turns to refresh readings;
switching back on a reset; interrupting a running turn; per-project or
per-window thresholds; choosing a provider in `sessions.start`; spending
"overage" (extra usage) as a window. Overage events are not windows
(LOCAL-67), so they change nothing here.

## 9. Estimate

Measured against earlier estimates, which ran two to three times low (D18),
read these as the floor.

| Part | Code | Tests |
| --- | --- | --- |
| Migration, settings store, `sessions.setAutoSwitch`, `providers` output, event | 90 | 90 |
| `auto-switch.ts`: `pickProvider`, windows that count, model equivalence | 160 | 260 (table tests) |
| Host: `moveSession` shared with `setProvider`, the check in `send`/`relay`, new-session pick, `sessions.account` answering the next provider, the put-back | 140 | 220 (fake SDK) |
| Limit-stopped turn and the one retry (slice 2) | 110 | 160 |
| Waits: no code, tests in lead, rooms, schedules | 0 | 120 |
| Settings block, foot line, chat copy | 220 | 150 |
| **Total** | **~720** | **~1,000** |

The fake SDK gains a limit-stopped turn (a rejected `rate_limit_event`, an
`assistant` with `error: "rate_limit"`, an error result), about 30 lines.

## 10. Slices

0. **LOCAL-67 lands** (done, `183de52`). Its readings (`readAt`, `reset`, scoped windows) are
   what the check reads.
1. **The rule, between turns.** Settings and verb, `pickProvider`, the check
   before a turn, `moveSession`, new sessions, `sessions.account` answering
   the next provider (the waits), the chat lines and the Settings block.
   Usable on its own: a session moves at its next message.
2. **The retry.** First a spike with a real account near a limit: capture the
   stream of a limit-stopped turn, and resume it on a second provider to see
   what the model sees. Then the detection and the one retry, or no retry if
   the spike says so (4.1).
3. **Only if missed:** a notification on a move, a count of moves in
   Settings.

Each slice gets a fresh-context review, and the UI goes through `ui-check`
on a scratch home. The real-account checks are the owner's, as in
providers.md.

## Decided

The owner accepted every recommendation on 2026-12-01.

1. **Default threshold: 90%.** It leaves about a tenth of a five-hour window
   for the turn under way, and LOCAL-67's bars turn amber at 80%, so a session
   moves only after the person has seen the warning.
2. **No switch back after a reset.** Each move costs one uncached read of the
   whole context. A session moves again only when its new provider closes. New
   sessions return to the default once it has room, because nothing that
   exists moves.
3. **Retry a turn that hits the limit mid-way: once, with a "carry on" line
   from dev-hub, not a re-send**, and only in slice 2, after its spike with a
   real account confirms a limit-stopped transcript resumes cleanly on another
   provider. Slice 1 has no retry: the next message moves the session.
4. **Model not offered on the fallback: the same family's equivalent** (the
   alias first, said in the line), **else that provider is skipped.** A session
   on Opus never quietly becomes a Sonnet session.
5. **Scheduled and room sessions follow the same rule** and the same
   settings. The check sits in the host.
6. **The board:** "Automatic fallback to another Claude provider on a usage
   limit" moves from Parked to Next as LOCAL-69 with this spec's link, noted
   in D22 and D20.
7. **A hand switch to a closing provider pins the session** (no auto move)
   until the window that made that provider closing resets. One nullable
   column, `auto_pinned_until`.
8. **The setting is the user's alone** (`agents: false`, like `setProvider`
   and `setDefaultProvider`). Agents read it through `sessions.providers`, and
   no agent can trigger a move. No notification on a move unless one is missed
   in use.

## As built (slice 1, 2026-12-01)

Built on `local-69` on the fake SDK; merged to `main` on 2026-12-01. The rule is
`features/sessions/auto-switch.ts` (`pickProvider`, the settings table, the
chat's words); the host calls it in `switchBeforeTurn` (before `liveFor` in
`send()`, and in `relay()` for an owner between turns), at a new session's
start, and in `sessions.account`. Settings › Providers has the block over the
list; the sidebar foot's card says where new sessions start.

Decided while building, each the owner's to overturn unless marked
confirmed:

- **The put-back isn't built** (confirmed by the owner). When the old
  `claude` doesn't stop within `RESTART_WAIT_MS`, `liveFor` has already
  closed it, so there is no old process left to send on. The send fails with
  the restart's own message, as a hand switch does, and the session stays
  moved: the next send runs on the target. Section 4's put-back line is dropped.
- **A hand switch to a closing provider** (confirmed by the owner) is kept
  until the reset of the window that triggered it, and only that window's:
  another window closing doesn't extend it. A window with no reset time keeps
  it for five hours. It is kept whether auto-switch is on or not, so
  switching it on later doesn't undo the choice. Any later move clears it.
- **The stored setting is `sessions_auto_switch.enabled`**, not `on` (an SQL
  keyword).
- **A session that hasn't started** (no history yet) moves without a chat
  line, as a new session starts without one; `sessions.autoSwitched` is still
  sent. The "no target" line is said only in sessions with history.
- **A session with no model of its own** is read as its provider's default
  model (the probe's `default` choice) for the family windows; unknown, no
  family window counts for it. A model with no family word that a target
  doesn't offer skips that target ("Work doesn't offer <model>").
- **The chat's copy** (from the reviews): reset times read as the usage bars
  do (the time today, else the weekday and time); the switch line adds the
  hand switch's "Commands left running in the background end with the old
  process"; the "no target" line is shorter and says the time once: "Claude's
  5-hour window is at 93% (resets 14:10). No other provider can take this
  session (Work keeps its history in ~/.claude-work; Token B is at 95%), so it
  stays on Claude." Its id rounds the reset to ten minutes (the two usage
  sources date one reset up to a minute apart) and, with no reset time, is
  one per day.
- **`sessions.account` takes `default: true`**: the default provider's state
  whatever auto-switch would do. The sidebar's account warning and the rooms
  page's limit line read it, as their events are the default's; `{}` answers
  for the provider a new session would start on, as section 5 says, for the
  waits.
- **The order editor** moves providers within the order as shown: a provider
  ranked before it became the default stays out of the list's moves.
- **The waits needed one change, in schedules.** Its `accountChanged` read
  the limits off the event and ignored every provider but the default's, so a
  held run stayed held while another provider had room. It now asks
  `sessions.account` again on every `sessions.account` event while runs wait.
  The lead's wakes and rooms already asked again; their tests stand.
- **`pnpm demo`** turns auto-switch on at 80% with Personal and Work in the
  order, after it seeds the sessions.

Tests: `auto-switch.test.ts` (the rule as tables), `auto-switch-host.test.ts`
(the verb seam on the fake SDK), `ui/auto-switch-ui.test.tsx`, and a schedules
test.

For the owner to check with real accounts: a session moving from Claude's own
login to a wrapper-script provider on the same folder resumes its transcript
there and the next turn's usage is filed under the new provider; the reset
times in the lines read right in your locale.

## As built (slice 2, 2026-12-03)

Built on `local-69-retry` on the fake SDK, **without the spike** of section
10: the owner asked for it to land on `main` and checks it there with real
accounts. Section 4.1 as written, in `retryOnLimit` (host.ts), run when a
root turn ends:

- **Stopped by a usage limit:** a `rate_limit_event` with `status: "rejected"`
  arrived during the turn, and the turn ended with the top-level
  `assistant.error === "rate_limit"` or an error result. The window must count
  for the session: the retry moves only when `pickProvider`'s closing window
  is a reached one (`because.rejected`), so a reached window that doesn't count
  (weekly Opus for a Sonnet session) or an `overage` event retries nothing.
- **The retry:** `moveSession` with `retry: true` (the line reads "Switched to
  Work after the last turn stopped at the limit: …", the event has
  `retry: true`), then one message through `send` from `"dev-hub"`:
  "[dev-hub] The last turn stopped at Claude's usage limit and this session
  moved to Work. Carry on from where you stopped." It goes out after the
  current SDK message is handled (the send stops this very process to resume
  on the target). If the send fails, the chat says so.
- **Once:** the session is marked while its retry turn runs; that turn's end
  clears the mark and never retries, whatever stopped it. The next message
  from anyone is checked as usual (slice 1).
- **Nowhere to go:** the "no target" line of slice 1 ("… limit is reached …
  so it waits here for the reset"), once per window; the session stays failed
  as today, and the waits hold on `rejected`.
- **The fake SDK** has `sdk.limitStopped(uuid, { window, resetsAt, rejected })`:
  a rejected event, Claude Code's synthetic `rate_limit` message and an error
  result; `rejected: false` is a 429 after retries.

Still open, the spike's two questions, now the owner's check on `main`:
whether Claude Code drops its synthetic API-error message on resume or the
model sees it, and whether a turn's partial tool work is in the transcript
before the error. If the model can't carry on cleanly, turn the retry off by
reverting this slice; the between-turns rule doesn't depend on it.


## As built (T-15, 2026-12-03)

- **The retry waits for the process to sit between turns.** On 2026-12-03 the
  T-13 session was moved to Claude2 after Claude's limit, but its carry-on
  went into the old process: a background subagent still ran there, so
  `mustRestart` kept it, the retry turn failed at the limit at once, and that
  used up the one retry. Now `retryOnLimit` only marks the process
  (`carryOn`). The move and the carry-on run once no turn, queued message or
  subagent holds it (checked on each status change). A message from anyone
  else first drops the mark, since that send is checked as usual. A
  subagent's answered permission no longer sets the root "running" when the
  root has no turn of its own open: it goes back to how its last turn ended,
  so the wait still ends. While dev-hub stops (shutdown or a switch), a
  waiting carry-on starts no turn: the session moves, the chat says it
  carries on after the restart, and its restart mark resumes it there.
- **A tight target off a reached limit.** When the session's provider has
  reached a limit and no provider has room, `pickProvider` takes the first
  candidate that is past the threshold but not at its limit (`tight`): work
  can still run there. Off a provider only past the threshold, it still
  stays. No back-and-forth: on the tight one, the next check finds nowhere
  with room and stays.
- **The sidebar's foot says where new sessions run** (`footStatus` in
  `ui/providers-view.ts`): the default, quietly; while auto-switch covers it,
  the provider new sessions go to, calm and marked "auto-switched, Claude
  back at 14:00" ("Claude weekly at 92%", the window by name, while Claude is only past the
  threshold);
  amber when that one is tight or the default is closing with nowhere to go;
  red only when new turns can't run (every provider at its limit, or the
  default full with auto-switch off or unable to move). The top warning's
  limit line is left out while auto-switch covers it. The card lists each
  provider's status and how many sessions are running there.
- **Each session shows its provider** once there are two: a dot on a working
  row and its name in the header. While that provider has reached a window
  that counts for the session, the dot is ringed amber when auto-switch
  moves it at its next turn and red when nothing can take it, and the header
  says the same.

## As built (T-70, 2026-12-14)

- **A subagent the limit cut off keeps its error, not its ticket's.** On
  2026-12-14 T-64's builder subagent failed at Claude's limit, its parent
  moved to Claude2 and finished the work, but the failed subagent kept the
  ticket red. The subagent's own row still says Error (its call failed, and
  it stays resumable: `stopped` would make it a fork), but a subsession's
  error no longer rolls up to its ticket (`tickets.md` 8.3).

# Triggers (spec)

**Status:** approved by the person 2026-12-14 (T-55), to be built in
seven slices under that ticket (section 17). Board item: D28 (`docs/plan.html`).
ADRs: 0014 (conditions on the server, pinned approval) and 0015 (automatic
workspace removal). The feature is `features/triggers`, off by default;
switch it on in Settings.

## 1. What a trigger is

A trigger is a rule the person writes: when an item (a ticket, a session, a
pull request or a workspace) comes to match some conditions, and has matched
for a set time, dev-hub does one or more actions on it: it stops the item's
sessions, archives them, comments, tells the person or tells the lead. It
answers "dev-hub cleans up nothing by itself" with one general tool.

| Part         | Meaning                                                                  |
| ------------ | ------------------------------------------------------------------------ |
| `name`       | What the person calls it, e.g. "Done cleanup". Comments carry it.        |
| `kind`       | The item kind: `ticket`, `session`, `pull` or `workspace` (section 2).   |
| `projectId`  | One project, or null for all projects (section 5).                       |
| `conditions` | Core's rule language over the kind's subjects; all of a list must hold.  |
| `heldFor`    | How long the conditions must keep holding, 0 to 30 days, in minutes.     |
| `actions`    | An ordered list (section 6).                                             |
| `state`      | `off`, `on` or `paused` (section 10).                                    |

Principles:

- **One model.** Conditions, a held-for time, actions. No flows, branches or
  variables (guild's workflow engine is the cautionary tale).
- **Time is "held for", not an operator.** "Done for a day" is `category is
done` held for 1 day. The rule language (P8) gains no time operators and no
  expressions.
- **Fires once** each time an item starts matching; again only after it has
  stopped matching.
- **Agents propose, the person switches on.** A trigger acts with the
  person's rights, so it runs only while what it is, and what its conditions
  mean in each project, equal what the person approved (section 10).
- **Off by default, nothing replayed.** Presets are created off.

## 2. Item kinds, subjects and feeds

Events carry only the item as it is now (`tickets.upserted {ticket}`,
`sessions.upserted {session}`, `pulls.pr {pr}`); none says what changed or who
changed it. Features that need a transition keep their own last-seen copy (the
enricher, the lead's wakes). Triggers does the same (section 4). Each kind
declares its subjects in core's `SubjectDeclaration` shape, so `checkWhen`
validates them and stale names behave as on the board: a gone subject or value
makes the condition fail, and the trigger doesn't fire.

| Kind        | Re-evaluated on                                                                                                            | Subjects                                                                                                                  |
| ----------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `ticket`    | `tickets.upserted`/`removed`; `sessions.upserted` of any of its `sessionIds`; `hub.customised` of its project              | The tickets feature's own subjects, read from `hub.customisations`: `state`, `category`, `sessions`, `field.<name>`, `previous.state`, `previous.category`. `sessions` is `needsYou`, `error`, `running`, `idle` or `none` |
| `session`   | `sessions.upserted`/`removed`; `tickets.upserted` of its ticket                                                            | `status` (starting, running, waiting, idle, stopped, error), `who` (project session, role, lead, room member), `mode`, `ticket` (presence), `ticket.category`, `archived`, `previous.status` |
| `pull`      | `pulls.pr`, `pulls.matches`; its ticket's upserts                                                                          | `state`, `checks`, `review`, `attention`, `ticket.category`, `previous.state`, `previous.checks`                          |
| `workspace` | `workspaces.upserted`/`removed`; its ticket's upserts; a `workspaces.list` check every 10 minutes (no event says a branch got merged) | `status`, `changes`, `merged`, `ready`, `ticket.category`                                                                 |

Cross-feeds: an item is also re-evaluated when a related item changes. A
session moving to `waiting` re-evaluates its ticket's triggers; a ticket's
`category` change re-evaluates its sessions, pull requests and workspaces.
Each cross-feed has a test. The ticket's `sessions` subject is built by
triggers with the same "most urgent" rule the tickets UI uses, and a test
checks it against the board's result.

Rooms, connectors' syncs and the clock are not item kinds.

**Declarations.** Every subject of every kind has a `SubjectDeclaration` (type
and values) that maps counts and booleans onto core's existing types, so no new
subject type is needed:

| Kind        | Subject                                  | Declaration                                                          |
| ----------- | ---------------------------------------- | -------------------------------------------------------------------- |
| `ticket`    | `state`, `category`, `sessions`, `field.<name>` | The tickets feature's own (`customisations.ts`): `state` an enum from the structure's states, `category` `open`/`done`, `sessions` the five values above, a field by its type |
| `ticket`    | `unread`                                 | Enum `yes`/`no`, as the board's `unread` subject (T-56)              |
| `ticket`    | `previous.state`, `previous.category`    | Same type and values as the fact they follow                         |
| `session`   | `status`                                 | Enum of the six statuses                                             |
| `session`   | `who`                                    | Enum `project session`, `role`, `lead`, `room member`                |
| `session`   | `mode`                                   | Enum of permission modes                                             |
| `session`   | `ticket`                                 | Presence (a linked ticket or none)                                   |
| `session`   | `ticket.category`                        | Enum `open`/`done`                                                   |
| `session`   | `archived`                               | Enum `yes`/`no`                                                      |
| `session`   | `previous.status`                        | As `status`                                                          |
| `pull`      | `state`, `checks`, `review`, `attention` | Enums of `pulls`' own values                                         |
| `pull`      | `ticket.category`, `previous.state`, `previous.checks` | As above                                               |
| `workspace` | `status`                                 | Enum `ok`/`missing`/`broken`                                         |
| `workspace` | `changes`                                | Enum `none`/`some` (a count of changed files is not a subject)       |
| `workspace` | `merged`                                 | Enum `yes`/`no`/`unknown` (a custom workspace's merge state is unknown) |
| `workspace` | `pull`                                   | Enum `merged`/`closed`/`open`/`draft`/`none` (its ticket's PR on the branch; left out with pulls off) |
| `workspace` | `ready`                                  | Enum `yes`/`no`                                                      |
| `workspace` | `ticket.category`                        | Enum `open`/`done`                                                   |

**Details per kind.**

- The `session` kind covers top-level sessions only (`kind: "session"`,
  `parentId` null). Subagents are never items.
- A session's ticket comes from the tickets' `sessionIds`, not from a field of
  the session.
- `who` is not a stored field. It is derived: `lead` when the session is the
  lead's, `room member` when a room lists it as a member's session, `role` when
  the session's `role` is set (it started as a role), otherwise `project
  session`. Triggers learns the lead's and rooms' sessions through those
  features' verbs (it imports only `core`). When a verb can't answer (its feature
  is off or the call fails), `who` is left out of the facts, so `who is project
  session` fails and the lead's or a room member's session is never taken for a
  project session.
- A pull request uses its single matched ticket for its `ticket.*` facts.
  With several matches or none, those facts are left out (a condition on them
  fails).

Slice 2 exports a server-usable check from core: `checkConditions(when,
subjects)`, over a plain list of subjects (name, type, values) with the
facts, so triggers does not build the board's per-project subject lists by
hand.

## 3. When a trigger fires

1. **Settle.** An event arrives; triggers waits 5 s after the project's last event
   (but at most 30 s after its first) for the items to settle (the same status is often emitted twice, as the lead's wakes find). It then
   refreshes the item's snapshot through the owning feature's verb.
2. **Match.** For each trigger that is `on`, approved, of that kind and in
   that scope, it checks whether the conditions hold now.
3. **Latch.** When the item starts matching, `matchedSince` is stored: the
   latest `since` among the facts the conditions name. When it stops matching,
   the latch is cleared. An upsert that keeps an item matching (a comment, a
   field write) never fires it again. At switch-on, and for an item first seen,
   `matchedSince` is computed the same way, so an item that has matched for
   longer than `heldFor` is due at once, and a backlog drains paced by the
   limits (section 8). The latch records the `definitionHash` it fired under.
   When a changed definition is approved, latches fired under the old hash are
   kept, so an item doesn't get a repeat action because the trigger was
   edited.
4. **Held for.** With 0 the trigger is due at once. Otherwise one timer
   (schedules' pattern, injected clock) wakes at the earliest `matchedSince +
heldFor`.
5. **Timer clamp.** The delay is clamped below `setTimeout`'s 24.8-day limit,
   as the wake code does; a clamped wake re-checks and sleeps again.
6. **Fire once.** Triggers reads the item again through its verb and checks
   the approval (section 10). If both pass, it records a run and marks the
   latch fired.
7. **Before every action.** Before each action runs, including a pending
   retry and a run that was `limited`, triggers checks that the trigger is
   `on`, that both hashes match, and that the item's conditions still hold.
   Switching the trigger off, pausing it or deleting it cancels its pending
   and limited work, recorded as `skipped`.
8. **Pending actions.** An action that can't run yet because a session is
   mid-turn becomes a pending action with its own retry (section 8),
   separate from the latch, so a retry is not blocked by it. A usage limit is
   not a retry: the run is `waiting` until the reset (section 8).

Snapshots only decide when to look. Every due check and every action reads
the item again through the owning feature's verb.

Examples:

| Trigger                           | Kind   | Conditions                                  | Held for |
| --------------------------------- | ------ | ------------------------------------------- | -------- |
| Stop a done ticket's sessions     | ticket | `category` is `done`                        | 30 min   |
| Only from Review to Done          | ticket | `previous.state` is Review, `state` is Done | 0        |
| Stop idle sessions                | session| `status` is `idle`, `who` is project session| 4 h      |
| Tell me when a ticket's session errors | ticket | `sessions` is `error`                  | 0        |

## 4. Per-fact `previous.*`

Triggers keeps, per item, a snapshot of facts. For each fact it stores the
value, the time it took that value (`since`) and the value it had before
(`previous`). `previous.<fact>` is the value that fact had before it last
changed: per fact, not per item. A write to another field leaves
`previous.state` as it was. Only the subjects section 2 lists have a
`previous.*`. When a fact has no earlier value (it has never changed since
triggers first saw the item), `previous.<fact>` is left out of the item's
facts. Core's `holds` fails every operator on a fact that is not there: `is`,
`not` and `empty` alike. So a condition on `previous.state` can only hold after
the state has changed, whichever operator it uses, and "only from Review to
Done" never fires on an item first seen already Done.

## 5. Scope and the all-projects opt-in

A trigger belongs to one project or to all projects. Scope is a setting on
each trigger.

- Only the person sets "all projects". An agent can neither create nor edit
  an all-projects trigger.
- An all-projects trigger uses only the shared subjects (`category`,
  `sessions`, a session's `status` and `who`), never a named state or field.
- Its actions are `safe` or `changes`. It may hold `yours` actions only if the
  person ticks "Allow my actions in every project" on it. The tick is part of
  the pinned approval (section 10).
- A project added later has no `meaningHash`. For a trigger with any action
  that isn't `safe` that project is `changed`: the trigger pauses with a notice
  naming the project, until the person switches it on again (section 10).
  `safe` actions go on there. Switching on stores a `meaningHash` for every
  project the trigger covers at that moment, and `get` and `test` return
  `meaningsHash`, a hash over that per-project map, which `setOn` takes beside
  `hash` and refuses on a mismatch.
- A removed project (`projects.removed`) takes its triggers and their rows
  with it.

## 6. Actions

Actions run in order through the owning feature's verbs, in one serial queue.
Each re-reads its item first and records its own outcome. Each action has a
class:

- `safe`: it tells someone.
- `changes`: it can be undone.
- `yours`: only the person may switch on a trigger that holds it; in an
  all-projects trigger only with the opt-in (section 5).

| Action                       | Through                                         | Class                                        | Slice |
| ---------------------------- | ----------------------------------------------- | -------------------------------------------- | ----- |
| Tell me (Needs you)          | triggers' own notices (server, slice 3a) and a client `needsYou` kind (3b) | safe                          | 3     |
| Tell the lead                | new `lead.report`                               | safe                                         | 3     |
| Comment on the ticket        | `tickets.comment` with `trigger` (the name)     | safe                                         | 3     |
| Stop sessions                | `sessions.stop`                                 | changes                                      | 3     |
| Archive sessions             | new `sessions.archive`                          | changes                                      | 4     |
| Move the ticket to a state   | `tickets.update`                                | changes                                      | 5     |
| Start a session with a prompt| `sessions.start` (and `sessions.setPermissionMode`) | changes in default or plan; yours in a looser mode | 5 |
| Remove the workspace         | `workspaces.remove {requireMerged}`             | yours                                        | 6     |
| Run my script                | `core/commands.ts` `runPersonCommand`           | yours                                        | 7     |

Deleting anything is not offered; it stays the person's.

**Tell me.** A card in Needs you with the trigger, the item and a Dismiss;
notices from one trigger fold into one card.

**Tell the lead.** `lead.report` (write, `agents: false`) stores a report of a
trigger kind, only for projects the lead sees. `lead_reports` is keyed by
`session_id TEXT`, so a trigger report uses the key `trigger:<runId>`; no
migration is needed, but the wake code must tell the prefix apart and word
the report as a trigger's, not a session's. It reads `- Trigger "<name>"
(project <project>): <text>` and the wake's head counts trigger reports apart
from sessions. It goes out in the lead's next wake, which batches over 5 s, so
a burst is one wake. Such wakes count toward the lead's 20-in-a-row pause. The
report is kept only while the lead's wakes are on and only for a project the
lead sees; `lead.report` answers `told: false` and why otherwise (the action is
`skipped`).

**Comment.** Signed "Trigger: <name>", a new author kind in tickets, so a
comment never reads as the person's. Comments are posted from the triggers
feature's own context (`ctx.from === "triggers"`), not through
`ctx.as("user")`, because `authorOf` would sign that as the person.
`tickets.comment` gains an optional `trigger` input (the trigger's name) that
it honours only when `ctx.from === "triggers"`, the way `tickets.provide`
checks `ctx.from`; any other caller's `trigger` is refused (also a call made
through `ctx.as("user")`, which drops `from`). On a ticket whose source owns
its thread, the comment goes to the source as the writer kind `trigger`, which
counts as a non-person (so a project that doesn't let agents write there refuses
it) and opens with a line saying a dev-hub trigger posted it. `trigger` is an
input of the comment tool every session with `tickets.comment` sees, with a
note to omit it.

**Stop sessions** (the item's session, or the ticket's). Resumable. A session
mid-turn becomes a pending action, so a turn is never cut off. The sessions that
can be stopped now are stopped at once; only the mid-turn ones wait, and a retry
reads the ticket's sessions again. An action that waits does not hold back the
actions after it: each action has its own retry (section 3.8). A session
waiting for the person is left alone unless the action's `includeWaiting` is
set. The lead's and rooms' sessions are never stopped.

**Archive sessions.** Sets `archived_at`: out of the sidebar, never deleted,
still found by search. A new message or Unarchive brings it back. A live
session is stopped first, with the same mid-turn skip.

**Move the ticket.** The likeliest loop, and it pushes to a live source
(Linear). It lands after the loop guards, and the editor warns.

**Start a session.** In `default` mode unless the action names another; the
person's start mode never loosens it. A looser mode (`acceptEdits`, `auto`, `dontAsk`, `bypassPermissions`, as schedules take)
may be chosen per action, by the person only (`agents: false`), and is part of
the pinned approval. It is set after the start, as schedules do. When the
prompt uses agent-writable placeholders (`{ticket.title}`, fields) in a looser
mode, the editor warns but does not block. A looser-mode job starts without the
creating session, so no agent may steer it (ADR 0002). One live job per
trigger and item, 3 per trigger; a usage-limit hold makes the run `waiting`
until the reset. An agent's `create` or `update` that sets a looser mode is
refused. If an agent changes a `startSession` action that has a looser mode,
that action's mode goes back to `default`.

**Remove the workspace.** Options on the action: `requireMerged` (on by
default) and `worktreeOnly` (on by default). Uncommitted changes don't skip it
and are never removed by the trigger: it calls `workspaces.remove` with `ask`,
which puts the removal to the person in Needs you (Remove anyway or Keep,
workspace-cleanup-ask.md 2.5); the action is `skipped` with "asked you in
Needs you: N files with uncommitted changes" (or the verb's "you chose to keep
…"), and the actions after it are skipped as for any removal that didn't happen.
The dry run says "Would ask you first: N files have uncommitted changes". The
branch stays. `requireMerged` is
checked inside `removeNow` under the workspaces feature's per-ticket lock
(`oneAtATime`), so there is no check-then-act race (ADR 0015). Under the lock
a branch with 0 commits ahead of its base passes, and so does one merged into
its base or whose ticket's PR on that branch is merged (`pulls.forTicket`,
ADR 0018; `removalPlan` reads the workspace's `mergeOk`); any other unknown
merge state refuses. A squash merge counts once its PR is merged; a local base
that is behind doesn't. A `custom` workspace (merged state unknown) is removed
only with "worktrees only" off, and with "require merged" on only when its PR
is merged. The report is the run's note, and the ticket comment if
the trigger also comments.

**Run my script.** Pinned, and keyed by the action's `id`. `triggers.setCommand` (`agents: false`) accepts
only absolute paths outside every project folder, for the executable and for
its script arguments, so an agent can't edit a pinned file in a project. It
warns that imports are not pinned. A changed fingerprint makes the outcome
`changed` until the person confirms it again (or re-pins it in Settings → Scripts;
a script lives in `$DEV_HUB_HOME/scripts` by default, `docs/specs/scripts.md`). No shell; a cut environment plus
`DEV_HUB_TRIGGER`; a folder of dev-hub's own as cwd; a 60 s limit (settable up to 10
min) and 8 MB of output. The item comes as JSON on stdin, never in the
arguments. The executable and script paths are checked again at fire time,
with symlinks resolved: a path that now resolves into a project folder, or
whose fingerprint differs, makes the run `changed`.

## 7. Placeholders

Comments, Tell me texts, the lead's report and job prompts may use a fixed set
of placeholders; `triggers.catalogue` lists them per kind. The ticket kind has
`{ticket.key}`, `{ticket.title}`, `{ticket.state}`, `{ticket.category}`,
`{ticket.field.<name>}` (a project's trigger only, a field its structure has;
empty when the ticket has no value), `{project.name}` and `{trigger.name}`. The
session kind adds `{session.title}` in slice 4. They are plain replacements: no expressions, no conditionals, no
defaults. An unknown name is refused when the trigger is saved.

This is an exception the D-entry approves: the board's Not-planned "templates"
was about customisations (P8), not triggers.

Scripts get no placeholders. They read `{ protocol: 1, trigger, item,
previous, project }` on stdin. Text an agent can write (titles, fields) lands
in comments, notices, reports and job prompts. In a looser-mode job that is
the person's choice, and the editor warns about it. It never reaches a
script's arguments.

## 8. Loop guards, pacing and run outcomes

| Guard             | Rule                                                                                                                                     |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Latch             | Once per item each time it starts matching.                                                                                              |
| Causes            | Before an action's verb is called, triggers writes a row in `triggers_causes` (item kind, item id, run id, trigger id, depth, `expires_at`) for every item the action touches: the target and any cross-fed item. The next settled evaluation of that item consumes the row; an unconsumed row expires after one settle window plus a margin (30 s). A firing run's depth is the consumed row's depth + 1; with no row it is 0. |
| Chain depth       | A run at depth 3 records `looped`, does nothing, tells the person and pauses the trigger. The depth travels on the cause row, so held for doesn't reset it. |
| Self-echo         | A trigger never fires on an item whose consumed cause row names that trigger. The person's own edit leaves no row and is a fresh start. |
| Pending actions   | An action that can't run because a session is mid-turn is stored with its next try. It is retried every 5 minutes, up to 12 times, then records `failed` with the reason. A usage limit does not use up tries: the run is `waiting` until the reset (as schedules' `limitResets` finds it), then goes on. |
| Pacing            | A rolling 60-minute window. Each trigger runs at most 20 times in it (its `maxPerHour` may lower that), and all triggers together do at most 100 actions. A run is let in only if all its actions fit both limits. Tell me and pending retries count when they run. Runs are let in first in, first out. A run over a limit is `limited` and stored in `triggers_pending` with reason `limited` and a `next_at`; it runs when the window has room, so a restart burst (50 done tickets) drains over a few hours. |
| Pausing           | A trigger is paused for a loop (depth 3), for 3 failed runs in a row, or when a run records `changed`. Being busy never pauses it. A `changed` run leaves the item's latch unfired, so switching the trigger on again lets that item through. |
| Settle            | 5 s after an event before evaluating; held for gives longer debouncing.                                                                   |

Pacing queues, it does not trip: nothing pauses a trigger for being busy.
Every pending or `limited` run passes the checks of section 3, step 7, before
its actions run.

A trigger keeps its latest 200 **runs**: the item, the outcome, and each
action's result.

| Outcome   | Meaning                                                                          |
| --------- | -------------------------------------------------------------------------------- |
| `done`    | Every action ran.                                                                |
| `partial` | Some actions ran and some did not (one failed or was skipped).                   |
| `pending` | An action waits for a retry (mid-turn, usage limit).                             |
| `limited` | Over a pacing limit; it runs in the next window.                                 |
| `skipped` | The item no longer matched or no longer existed when it came to act.             |
| `waiting` | Held by Claude's usage limit until its reset, or by a full set of job slots until one frees; no tries are used. |
| `failed`  | An action failed, or its retries ran out; the note says why.                     |
| `changed` | The approval no longer matches (section 10); nothing acted.                      |
| `looped`  | Chain depth reached 3; nothing acted.                                            |

## 9. Restarts and switching the feature off

Nothing is replayed, as with schedules. Snapshots and latches live in SQLite.

- At start-up triggers reads every item's current facts. A fact that changed
  while dev-hub was off takes `since` = start-up, so its held-for clock starts
  again; it never fires early.
- A latch that had fired stays fired.
- Switching the feature off and on works the same: latches and runs stay,
  nothing is replayed, and `start` reads the facts again.
- A burst of items that come due together after a restart is paced, not
  tripped (section 8).
- **Switching a trigger on acts on items that already match**, paced by the
  limits. `triggers.test` shows how many match now before the person confirms,
  and `triggers.setOn` answers with how many do. An item first seen when the
  feature starts takes its facts' `since` = start-up.

## 10. The pinned approval

A trigger acts through verbs as caller `user` (feature hooks, `core/context.ts`),
which passes `approve` and `agents: false`. So it acts with the person's
rights, and the guard sits at approving, which is checked again every time it
fires.

**States.** `off`, `on`, or `paused` (on but not running: it looped, kept
failing, or its approval no longer matches; `pausedReason` says which). Agents
edit only triggers that are `off`. There is no "on but edited by an agent"
state.

**What is pinned.**

- `definitionHash`: name, kind, scope, the all-projects opt-in, conditions, held
  for, every action with its options (a job's permission mode, removal's
  options) and each script's fingerprint.
- `meaningHash`, kept per project: what the conditions mean there. Each used
  subject's allowed values, the state-to-category map, and the definitions of
  the fields named. An agent can change a project's states or categories
  through `hub.customise`; without this, "done, then archive" could turn
  against tickets still in progress.

**Edits keep the baseline.** Only switching on sets the meaning baseline. A
person's edit of a trigger keeps it; if what the conditions mean now differs
from it, the trigger pauses ("what its conditions mean changed since you
approved it"), so a harmless edit never approves an agent's `hub.customise`
change. An edit of an `on` trigger re-reconciles at once. An edit that keeps it on records the meaning of the
new conditions at edit time (against the same baseline check), and it keeps it on
only if the trigger is still on with the definition it read; if it was switched
off or paused meanwhile, the edit is saved and the state stays. A run goes on
only with the definition it began with: if the trigger was edited between
two of its actions, the rest are skipped.

**Limits and protection.** A trigger holds at most 50 conditions; condition
strings and an action id are at most 200 characters; filled text is cut to the
destination's limit; the latest 50 undismissed notices per trigger are kept.
Room-lead and room-member sessions of every room are protected from the stop
and message actions, in every project. `triggers.dismiss` refuses an agent the
notices of an all-projects trigger. Pruning at 200 runs never drops a run that
still has a waiting row; at start a run left `pending` with no row becomes
`skipped` ("dev-hub stopped").

**Switching on.** `triggers.setOn {on: true, hash, meaningsHash}` takes the hash the UI
showed the person and refuses if the trigger changed since. It stores the
`definitionHash` and a `meaningHash` for every current project, and the
approved definition as JSON. The UI shows a diff against the last approved
definition, with who made each change (`updated_by`), before the person
confirms. When an agent changes a trigger that was approved, the approved JSON
stays, so the diff is against what the person last saw. A trigger the person edits while it is on is approved again only if it
was approved just before the edit.

**At fire time.** Both hashes are computed again. If either differs, the run
records `changed`, nothing acts, the trigger pauses, and the person gets a
notice that shows what changed. They confirm by switching it on again.

## 11. Rights per verb

| Verb                                           | Risk    | Agents                                       |
| ---------------------------------------------- | ------- | -------------------------------------------- |
| `triggers.catalogue`                           | read    | yes                                          |
| `triggers.list`, `get`, `runs`, `test`         | read    | yes, own project (`list` of a project holds the triggers made for it; the all-projects ones are listed with `projectId: null` or none, which is the person's) |
| `triggers.create`                              | write   | yes: always `off`, own project, never all-projects |
| `triggers.update`                              | write   | only while the trigger is `off`              |
| `triggers.setOn`                               | write   | off only; switching on is the person's alone (`approve` is not its risk: switching off is open to anyone) |
| `triggers.dismiss`                             | write   | yes                                          |
| `triggers.setCommand`                          | write   | no (`agents: false`)                         |
| `triggers.delete`                              | approve | no                                           |
| `sessions.archive`, `unarchive`                | write   | yes, in scope                                |
| `sessions.list {archived}`                     | read    | yes                                          |
| `lead.report`                                  | write   | no (`agents: false`)                         |

Only the person may: switch on, set a script's command, delete, change a
trigger's scope to or on all projects, tick its opt-in, and choose a job's
looser mode.

CLI and MCP agents have no project of their own. They pass the scope checks
like any agent caller (the project named in the call must be one they may
reach, as core's scope rules decide), and they never get `projectId: null` or
the `agents: false` verbs. The verbs use core's verb scope (`project:
"projectId"`) where it fits and add the checks below where it does not; none
is `scope: "beyond"` for a person.

**Scope is checked in the verbs themselves.** The in-session scope check does
not cover the `devhub` CLI or MCP. So:

- every triggers verb refuses `projectId: null` to `ctx.caller === "agent"`;
- every id-based verb checks that the stored trigger's `project_id` equals the
  input `projectId`, and fails as "no such trigger" otherwise. `dismiss`
  (a notice) and `runs` by item check the project the same way, through the
  trigger or notice they name.

Actions that change things (stop, later a job) run through `ctx.as("user", {
session: createdBy })` (schedules' precedent), so a later job's session records
`startedBy` and reports to the lead's wakes. Comment, Tell me and Tell the lead
run from the feature's own context (`ctx.from === "triggers"`), which `as` would
drop. A looser-mode job starts without that session (no `startedBy`),
so ADR 0002's steering is not handed to the agent that wrote the trigger.

## 12. Data model

SQLite, feature-owned; migrations in the manifest.

```
triggers_triggers  id, project_id (null = all), name, kind, conditions JSON,
                   held_for_min (0..43200), actions JSON,
                   state ('off'|'on'|'paused'), paused_reason,
                   approved_hash, approved_json, approved_at,   -- the definition hash is computed, never stored
                   max_per_hour (<= 20), allow_yours_all,
                   created_by (session|null), created_at, updated_by, updated_at
triggers_meaning   trigger_id, project_id, meaning_hash       -- per project, set on approval
triggers_seen      kind, item_id, project_id, facts JSON {name: {value, since, previous}}, updated_at
triggers_latches   trigger_id, item_id, matched_since, depth, fired_at, -- depth: the chain depth a run takes (section 8)
triggers_causes    item_kind, item_id, run_id, trigger_id, depth, expires_at
triggers_pending   id, run_id, action_index, item_id, next_at, tries, reason  -- reason 'limited', 'limited-total' (the total limit is the wait; later rows wait behind it) or the retry's wait
triggers_runs      id, trigger_id, project_id, at, item_kind, item_id, item_label, depth, outcome,
                   actions JSON [{type, outcome, note, sessionId?}], note   -- latest 200
triggers_notices   id, trigger_id, project_id, run_id, text, at, dismissed_at
triggers_usage     at, trigger_id, runs, actions       -- pacing's rolling hour
triggers_commands  action_id (uuid), trigger_id, command, args, pin        -- slice 7
```

Every action carries a stable `id` (a uuid) beside its `type`; commands are
keyed by it, so reordering actions keeps a script's pin. An action is a zod
discriminated union: `notify {text}`, `reportToLead
{text}`, `comment {text}`, `stopSessions {includeWaiting}`, `archiveSessions`;
later `moveTicket {state}`, `startSession {prompt, permissionMode, model?,
bindTicket, as?}`, `removeWorkspace {requireMerged, worktreeOnly}` and
`script {timeoutSec}`. Sessions gain `archived_at`.

## 13. Verbs and events

| Verb                   | Does                                                                                                                       |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `triggers.catalogue`   | Item kinds, subjects (per project), actions with their class, placeholders, presets.                                       |
| `triggers.list` / `get`| With the state, the last run, and what changed if paused. `list` also answers the notices not yet dismissed (the Needs you cards); `get` the approved definition and which parts differ from it. |
| `triggers.runs`        | A trigger's runs, or the runs that touched one item (for the marks).                                                       |
| `triggers.test`        | A dry run of a stored or draft trigger: the items that match now, how long each has matched, when each is due, and what each action would do (core's `TryResult`). Changes nothing. |
| `triggers.create`      | A new trigger, off.                                                                                                        |
| `triggers.update`      | Changes a trigger that is off.                                                                                             |
| `triggers.setOn`       | On: takes the shown hash and approves (section 10), and answers how many items match now. Off: anyone.                      |
| `triggers.dismiss`     | Dismisses a notice (`noticeId`), or all of a trigger's (`triggerId`; they fold into one card).                              |
| `triggers.delete`      | Deletes it with its runs; what it did stays. Approve risk.                                                                 |
| `triggers.setCommand`  | Sets or confirms a script and pins it (slice 7).                                                                           |
| `sessions.archive` / `unarchive`, `sessions.list {archived}` | New in sessions (slice 4).                                                   |
| `lead.report`          | New in lead: a report for the lead's next wake.                                                                            |

Scope is `{ project: "projectId" }`, plus the verb-level checks of section 11.
Events: `triggers.upserted {trigger}` (also after each run, with `lastRun`),
`triggers.removed {id, projectId}` and `triggers.notice {notice}`. The manifest
describes each verb well enough for the lead to use them (P4).

## 14. UI

**Settings → Triggers** (group Work, beside Schedules). Each trigger is a row
with its scope, a sentence ("When a ticket is done for 30 min, stop its
sessions"), its last run, and a switch; or "Paused: the state Done moved to
category open in dev-hub". The row menu has Open, Test, Switch on/off and
Delete. Above the list: New trigger and From a preset. Nothing is added to the
shell's New button, which is for work, not management.

**One trigger.** A sentence-shaped form: "When a [kind] in [scope] matches
[conditions] for [held for], do [actions]". Conditions use the board's
`ConditionRow`, moved into `core/ui/custom` (section 17, slice 2); it takes
the last of the 10 custom UI slots. The action picker shows each action's class
badge. Test lists the items that match now. Switching on shows what would be
approved and how many items already match. Runs come below. In a looser-mode
job the editor warns about agent-writable placeholders.

**Project settings → Triggers.** The same list for one project (a
`projectSettings` part).

**Marks.** A session badge such as "Stopped by trigger: Done cleanup" (passive
in the row with a tooltip; in the header it links to the run). A ticket badge
in `tickets.header` when a trigger acted on the ticket in the last 7 days. An
archived session shows "Archived by trigger X".

**Archived sessions.** An Archived view, opened from the project's session
menu in the sidebar, lists them with Unarchive.

**Needs you.** A "trigger" card for Tell me, looped, paused and changed, with
Open trigger and Dismiss.

## 15. Presets

A preset fills in the form and leaves the trigger off. The person tests it,
then switches it on, and it acts on the items that already match, paced.

| Preset                                           | Kind · conditions · held for                           | Actions                                                                                       | Slice |
| ------------------------------------------------ | ------------------------------------------------------ | --------------------------------------------------------------------------------------------- | ----- |
| 1. When a ticket is done, stop its sessions      | ticket · `category` is `done` · 30 min                 | Stop the ticket's sessions (leaving those waiting for the person), and tell me once.          | 3     |
| 2. Stop sessions that sit idle                   | session · `status` is `idle`, `who` is project session · 4 h | Stop the session.                                                                       | 4     |
| 3. Archive the sessions of done tickets          | ticket · `category` is `done` · 7 days                 | Archive the ticket's sessions.                                                                | 4     |
| 4b. Remove a ticket's workspace once its PR is merged | workspace · `pull` is merged · `ticket.category` is done · `session` is none · 10 min | Remove the workspace (`requireMerged` on, `worktreeOnly` off), and comment the report.        | 6     |
| 4. Remove a ticket's workspace once it's merged  | workspace · `ready` is yes · 10 min                    | Remove the workspace (`requireMerged` and `worktreeOnly` on), and comment the report.         | 6     |

## 16. Relation to schedules

Schedules stay as they are and separate. A trigger is about items, a schedule
about the clock: different editors, different guards, and nothing to migrate.
They share the rules the approval gives: looser modes are the person's alone,
runs are recorded, and nothing is replayed. The two Settings pages link to
each other. The `Clock` type, already copied in schedules, pulls and
connectors, moved to `core/clock.ts` with slice 5 (`Clock`, `systemClock`, exported from core). If use
shows one concept would do, merging is its own ticket.

## 17. Slices, and what is not built

| #   | Slice                                                       | Delivers                                                                                                                                                                                           |
| --- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Docs                                                        | This spec, ADRs 0014 and 0015, the board entry (D28).                                                                                                                                              |
| 2   | Core: `when.ts` and `ConditionRow` moved                    | `core/client/when.ts` to `core/when.ts` (the client re-exports it; its tests stay); `ConditionRow` to `core/ui/custom` with an inventory entry.                                                    |
| 3a  | Triggers v1 on tickets, server                              | The feature, tables, verbs (catalogue, list, get, create, update, setOn, test, runs, dismiss, delete) with scope checks, the engine, every loop guard and pacing rule, both hashes, Tell me (the notices and `triggers.notice`), comment, stop sessions, `lead.report`, placeholders, preset 1. Tests on a fake clock. No action carries a permission mode yet, so the looser-mode rules (sections 6, 11) arrive with `startSession` in slice 5. |
| 3b  | Triggers v1 on tickets, UI                                  | Settings → Triggers (the form, the switch-on diff, Test, runs), the Needs you card for notices, looped, paused and changed, and the client `needsYou` kind. |
| 4   | Sessions kind, archive and the Archived view                | `archived_at`, `sessions.archive`/`unarchive`/`list {archived}`, the session kind and cross-feeds, stop and archive actions, presets 2 and 3, the marks, the Project settings part, the Archived view. |
| 5   | Jobs (with looser modes) and move ticket                    | `startSession`, `moveTicket`, `core/clock.ts` (built).                                                                                                                                             |
| 6   | Pull requests and workspaces, removal, preset 4             | The two item kinds, the 10-minute check, `workspaces.remove {requireMerged}` under the lock (ADR 0015), the removal options.                                                                       |
| 7   | Scripts                                                     | `setCommand`, the pin, the `changed` outcome, stdin and the limits.                                                                                                                                |

**Slice 4 as built.**

- Sessions: `archived_at` (`archivedAt` on the session item and in `sessions.upserted`),
  `sessions.archive` and `sessions.unarchive` (write, scoped by the session; top-level
  sessions only, a subsession goes with its root; archiving clears the unread mark).
  `sessions.list` still lists every session, archived ones too, so every feature that reads
  it (tickets' sweep of deleted sessions, the lead, rooms, workspaces) sees them; `archived`
  is an explicit filter: `true` lists the archived top-level sessions, `false` leaves them
  and any depth of their subsessions out. `sessions.search` finds archived sessions.
  `sessions.send` unarchives the root once nothing refuses the message. The sidebar hides an
  archived session and its descendants on its own, and the project's session menu has
  "Archived sessions" (the `sessions.archived` view: Open and Unarchive per row, kept
  current by the sessions store).
- `sessions.stop` and `sessions.archive` take `ifIdle`: the host refuses, as mid-turn, a
  session that began a turn since it was read. The actions pass it, so a turn that started in
  that window is retried like any session mid-turn.
- The session kind reads the one list, so `archived` is a subject. A session's `ticket` is the
  linked ticket's key (presence) and `ticket.category` is empty without one. Every session of
  the lead's own project is `who` lead (older chats too); a hidden project's sessions (the
  recruiter's) are no session items. `comment` is refused on a session trigger (only a ticket
  has a thread); session texts have `{session.title}` and `{session.status}` in place of
  `{ticket.*}`. Any change in a project re-evaluates all its items, which covers every
  cross-feed in section 2. A session trigger's meaning hash pins the project's ticket states
  only when it names a `ticket.*` subject.
- `stopSessions` and `archiveSessions` share one classifier (`planOf`), which the dry run
  reads too: the lead's and rooms' sessions are never touched, an archived session is not
  archived again, a stopped one is archived without a stop, a mid-turn one waits. Both take
  `includeWaiting`. When the lead or the rooms can't be asked the action fails. Each action
  records the sessions it acted on (`sessionIds`, kept across retries). `triggers.runs` with
  an `itemId` finds a run by a session it stopped or archived too (with `projectId` null, the
  person's own screens look in any project), and with neither trigger nor item lists the
  project's latest runs.
- Marks, read lazily per item with `triggers.runs {itemId}`: a button "Stopped by trigger: X"
  or "Archived by trigger: X" in the session header and on the Archived view's rows (not in
  the sidebar's rows), and a note on the ticket page (`tickets.ticket` outlet), each for a
  week. The badge cannot see whether the person resumed the session since, so it simply ends
  after the week.

**Slice 5 as built.**

- `core/clock.ts` holds `Clock` and `systemClock`, exported from `@dev-hub/core`; schedules, pulls,
  connectors and triggers import it (their copies and the re-exports are gone).
- `moveTicket {state}`: `tickets.update` from triggers' own context, signed as the trigger (the
  internal `trigger` input, honoured only when `ctx.from === "triggers"`, as `tickets.comment`'s
  is), so a push to a live source is a non-person write and the link's `agentsWrite` applies.
  Class `changes`. The state must be one of the project's, checked when saved; an all-projects trigger
  can't have it (states differ per project). A ticket already there is `done` with a note and no
  cause row. It writes cause rows for the ticket (and the session item, on a session trigger), so
  the loop guard and the self-echo apply; two triggers moving a ticket back and forth stop at
  depth 3 (`looped`, paused). A session trigger with `moveTicket` pins the project's states in
  its meaning hash even with no `ticket.*` condition (`structureFor` reads the actions too).
- `startSession {prompt, permissionMode, model?, bindTicket}`: the prompt takes placeholders
  (cut at 6,000 characters). It starts through `sessions.start`, or `tickets.start` with
  `bindTicket` (the ticket block, its tools and workspace; default false in the verbs, ticked in
  the form on a ticket trigger), always naming `default` or `plan` outright. A looser mode is
  set after the start with `sessions.setPermissionMode`, as schedules do; if that fails the
  session runs in default and the note says so. In default or plan the call is made as the
  person for the maker's session (`startedBy`); in a looser mode without it, so no agent can
  steer the job (ADR 0002). Class is `changes`, `yours` in a looser mode (`classOfAction`): an
  all-projects trigger needs the opt-in for it, and `triggers.setOn` is the person's anyway.
  The mode is part of the definition hash like any option.
- `startSession` with `as: "room"` (T-97; only with `bindTicket`, no model and no mode) starts the
  ticket in a room through `tickets.start`.
  - Session or room is settled when the trigger is created and stored (only `room` is; none is a
    session), so the approval pins it (ADR 0014): the project's `start` customisation, which an
    agent may write, never changes an approved trigger. Left out, a new bound job in default mode
    with no model takes what the project's tickets start as then; in an all-projects trigger it is
    a session. `triggers.update` never reads the
    setting: a job that doesn't say stays what it was, a new one is a session, since the person's
    edit of a trigger that is on is approved with it. The form always says which, and notes when
    the project starts tickets in a room.
  - The room's members start in the person's start mode, which may be a looser one. So it is
    `yours`, as a looser mode is, and the sentence, the diff and the dry run say whose mode it is.
  - Its lead's session is the job. It is at work while anyone in the room is, for the cap and for
    one per item. A room member's session is no item of a trigger that starts sessions, when a
    trigger started the room. The action is `skipped` while the ticket has a room that isn't closed.
- Rights at the field level: `triggers.create` and `update` refuse an agent's looser mode. An
  agent's `update` that leaves `actions` out keeps no looser mode: it goes back to `default`
  (the trigger needs the person's approval again either way, and shows the diff).
- Live jobs are the sessions the trigger's kept runs started (`sessionId` on the action result;
  also `sessionIds`, so a session finds its run) that are `starting`, `running` or `waiting`.
  One for the same item makes the action `skipped`. A fourth in the trigger is held like a usage
  limit: `pending` with `heldUntil` (5 minutes on), the run `waiting`, no tries and no hourly budget
  used, and a `sessions.upserted` of a session that is no longer starting, running or waiting
  wakes it at once. After a day with no slot it is `skipped` ("no job slot freed"), so the cap
  never fails or pauses a trigger. Usage limit: `pending` with `heldUntil` = reset + 1 s, the run
  `waiting`; tries aren't used up. `limitResetAt` (core) reads the reset from `sessions.account`'s
  windows for schedules and triggers. A prompt that is empty once filled in is `skipped`.
- A session trigger that starts sessions never latches on a job any trigger started,
  so an idle job doesn't start the next one.
- Started jobs are kept 7 days in `triggers_jobs` (trigger, item, session), which the caps and this rule read, so a long-waiting job never drops out with the pruned runs; any trigger's job is skipped by a session trigger that starts sessions. A waiting row keeps the definition hash its run began with (migration 002). A retry goes on only
  with that definition and an action still of the same type at its place; after an edit it is
  `skipped` ("edited since this run began"). Start-up settles runs left `waiting` as well as
  `pending`.
- Warnings in the editor (not blocking): a looser-mode prompt that uses a placeholder the
  catalogue marks `agentWritable` (`ticket.title`, `ticket.field.<name>`, `session.title`); a
  looser-mode job with `bindTicket` on (the ticket's title, fields and comments reach it); and
  on every move that it can loop and reaches a linked source such as Linear. The catalogue also
  answers `states` for a project. The form shows the class badge (looser mode turns it to
  "Yours only"), the prompt, the mode, model and bind switch, the state select, and the sentence
  reads "start a session in auto mode as work on the ticket" and "move it to review" (mode, binding and model always show, also in the approval diff). The model field offers the values `sessions.commands` lists and takes any. The dry run says what it would
  start or move. A session started by a trigger shows "Started by trigger: X" like the other marks.

**Slice 6 as built.**

- `workspaces.remove` takes `requireMerged` and answers `report` (what was removed). The merge
  rule runs inside `removeNow` under the per-ticket lock, from the same `mergeState` that
  `workspaces.list` reads: passes when the branch's commits are all in its base or it has none
  of its own; a failed read, a missing base and a custom workspace refuse. Its risk and
  `agents` flags are as before; its description now says "automatic only through a trigger the
  person approved" (ADR 0015).
- Both kinds are data in the item machinery: `PULL_SUBJECTS` and `WORKSPACE_SUBJECTS` (the same
  in every project, so an all-projects trigger may name any of them), `pullValues` and
  `workspaceValues` in `facts.ts`, items from `itemsOf`. Values are copied from pulls' and
  workspaces' own types (a feature imports only core). A subject with no value (a PR's checks
  not read yet, a PR with no single ticket, a workspace whose ticket is gone) is left out of the
  facts, so a condition on it fails. A workspace's `changes` is `none` or `some`, `merged` is
  `yes`, `no` or `unknown`.
- A PR item's id is `owner/repo#number`; its items are the project's `pulls.forProject {open:
  false}` list (newest 50) and every PR a ticket shows. Its ticket is the one ticket that shows
  it. A workspace item's id is the workspace's.
- Feeds: `pulls.pr` and `pulls.matches` carry a repo, not a project, so they re-read every project
  an `on` pull trigger covers (settled together); `workspaces.upserted` and `removed` name their
  project. A project reads a kind's items only while an `on` trigger of the kind covers it. When
  pulls or workspaces can't be read, the kind is skipped for that read: what was known stays and
  no latch is dropped (a fired one never fires again); a fire that can't read them backs off 5
  minutes. A workspace trigger arms one timer on the injected clock that re-reads the project's
  workspaces every 10 minutes while some `on` trigger watches them.
- Actions on a PR or a workspace: the others work through the item's
  ticket (stop and archive its sessions, move it, start a bound job); `comment` goes to the ticket
  and is `skipped` ("no ticket") when the item has none (it is refused at save only on a session
  trigger); `removeWorkspace` only on a workspace trigger. Cause rows are written for the item,
  the ticket and its sessions as the action touches them.
- `removeWorkspace {requireMerged, worktreeOnly}` (class `yours`, both on by default, both in the
  definition hash) is called as the person for the maker's session. A custom workspace with
  `worktreeOnly` on is `skipped` without asking. Any refusal of the verb (changes, a session
  in it, not merged) is the action's `failed` with the verb's reason, and the workspace stays.
  When the removal does not succeed the actions after it are `skipped` ("the workspace wasn't
  removed"). When it does, the item is gone, so the later actions of the run go on with the
  item as it was and its `{workspace.report}` (the removal's report, also the action's note);
  they still pass every other check (on, hashes). A retry after a restart has no such item.
- Placeholders: `{pull.number}`, `{pull.title}`, `{pull.state}`, `{pull.url}`;
  `{workspace.path}`, `{workspace.branch}`, `{workspace.report}`; both kinds also have
  `{ticket.*}` (empty without a ticket). A looser-mode job's warning applies to `pull.title`.
- A pull or workspace trigger pins the project's ticket states in its meaning hash only when it
  names a `ticket.*` subject or moves a ticket (as a session trigger does).
- The dry run says "Remove worktree X (branch Y stays)", "Would skip it: ..." (a session, not
  merged), "Would ask you first: N files have uncommitted changes" (it can't tell changes the
  person kept: those it reads as an ask) or "Would leave it: a custom workspace ...". The form offers the kinds
  ("pull request", "workspace"), the action with its "Yours only" badge and its two options as
  switches; the sentence and the diff read both options. Preset 4
  (`merged-remove-workspace`: `ready is yes` and `session is none`) is in the catalogue.

Review fixes of slice 6:

- `workspaces.remove` also refuses, for every worktree removal, a HEAD that is detached with
  commits no branch has and a rebase or merge in progress; a session in a subfolder counts as in
  the workspace. `workspaces.list` gives each workspace its `session` (one `sessions.list` per
  call), which is the workspace subject `session` (`none` or `live`).
- Before calling the verb, `removeWorkspace` checks the fresh item with the dry run's one
  function (`removalPlan`: custom with worktrees only, a live session, not
  merged or unknown; uncommitted changes became an ask, ADR 0018). A refusal it can tell is `skipped` with the reason and counts toward no
  pause; a refusal from inside the lock, and any error, stays `failed`. A skipped removal is
  not retried until the item stops matching and matches again, so a trigger made by hand without
  `session is none` gets a non-blocking hint in the editor (preset 4 has the condition). The action's catalogue
  text, the dry run and the editor say that git deletes ignored files (`.env`) with the worktree.
- A `pulls.forProject` answer with no repo is no answer. A PR that left the newest-50 list is
  kept until its repo changes or 30 days after it was last in the list (a listed PR's row is
  refreshed about daily); `pulls.repo` re-reads. A
  kind no `on` trigger covers keeps no snapshots (dropped when the last one is switched off
  and when a project is read).
- A project's workspaces are read only on `workspaces.*`, `tickets.upserted`, a session turning
  live or not, the 10-minute timer, the gate and the dry run; other events keep their facts.
- After a removal, the later actions check the item's last facts with its ticket read afresh. The cause row
  is for the workspace only.

**Slice 7 as built.**

- `script {timeoutSec}` (class `yours`, 60 s by default, 1 to 600). The command is not in the
  action: `triggers.setCommand {projectId, triggerId, actionId, command, args}` (write,
  `agents: false`) sets it, keyed by the action's stable id, in `triggers_commands` (migration
  003). It answers the trigger, each script's `commands` state and a `warnings` line: imports and
  what a script loads are not pinned. `triggers.get` lists the same `commands`
  (`pinned`, `changed` with its reason, `notSet`).
- Accepted: an absolute executable file, and arguments that name nothing inside a project. What
  an argument names is the argument, the text after an `=` in it, and the tail after a `-X` flag
  (`-r/x`). Each is taken from the script's working folder if relative and from the home folder
  if it starts with `~/`, resolved with `realpath`, and refused when it lies in any project
  folder (hidden ones too), file or folder, existing or not (`../` out of the working folder into
  a project is refused; a bare word like `build` is only a word). An existing file is pinned,
  so `node run.mjs` with `run.mjs` in the working folder pins it. The executable's shebang is
  followed: its interpreter, and for `env` the program found on the PATH a script gets (its
  realpath, so an `npm link` into a project is caught), are kept out of the projects and
  pinned; absolute words after the interpreter go through the same check. The working folder
  itself must lie outside every project (`DEV_HUB_HOME` inside a project is refused, when set and
  again before each spawn). Text a shell runs from an argument (`sh -c '...'`) is not checked; the
  editor says so. The pin (`command.ts`) keeps each file's real path and a SHA-256 of its content
  (read as a stream; the executable first), and a fingerprint over them and the command line, so
  every named file is pinned, not only script-looking ones as in `core/commands.ts`'s
  `fingerprintCommand`. A file that can't be read is a refusal (when set) or `changed` (at fire
  time). Worktrees of a custom workspace that lie outside the project folder are not covered; the
  ones dev-hub makes are inside it.
- The `changed` reason names the files that differ: "<path> changed since you pinned it: read it
  before confirming"; the editor shows it beside Confirm. A named file the script itself writes will
  read as changed: pass an output folder. The editor and the answer say so, and not to put secrets
  in arguments.
- The all-projects opt-in has a switch in the form (all-projects scope with a yours-only action);
  the diff shows it as "In all projects"; `triggers.get` returns the `definition` the diff reads.
- Two actions with one id are refused; a pin is kept only for an action that is still a script.
- The pin is in the definition hash (`pin` on each script action in `definitionOf`; a script
  with none hashes `null`), so a new or changed command is a new definition. `setCommand` on an
  `on` trigger whose hash changed pauses it ("its command changed"); setting the same command
  again changes nothing. `setOn` refuses a trigger whose script has no command, or whose pin
  is `changed` (confirm it first): refusing beats letting a run fail. A person's edit of an `on`
  trigger that adds a script action with no command pauses it instead of approving.
- At fire time the gate (before every action of a run) re-resolves each pinned command and
  re-fingerprints it, in the item's project: a fingerprint that differs, a path that now leads
  into any project, or a file that is gone makes the run `changed`: nothing acts (the whole run, not
  only the script), the trigger pauses with a notice. The person confirms with `setCommand` (the
  same command re-pins what is there now) and switches it on, with the diff showing the
  command and the first 8 characters of the pin. The check and the spawn are not atomic: a swap
  in between is not caught, which is why the files must lie outside every project and are the
  person's own.
- Running: `runPersonCommand` (no shell, cut environment plus `DEV_HUB_TRIGGER=<trigger id>`,
  `DEV_HUB_HOME/triggers/<trigger id>` as cwd (created as needed; the project's path is on
  stdin), the action's timeout, 8 MB of output). The spawn uses the real path the gate has just
  checked. PATH is cut of relative entries and of any that resolve into a project (`cutEnv`'s
  `notUnder`, core), so a project's `node_modules/.bin` can't put a program ahead of a pinned one. Standard input is one JSON
  document `{protocol: 1, trigger: {id, name}, item: {kind, id, facts}, previous, project: {id,
  name, path}}`: `facts` are the item's subject values as the check read them, `previous` the
  value each had before where one is known. Nothing of the item is an argument and args take no
  placeholders. Exit 0 is `done` with up to the first 3 lines of standard output (500
  characters) as the note; a non-zero exit (with the first line of standard error), a timeout
  or too much output is `failed` with the reason; no command set is `failed` ("no command set").
  It counts in the pacing like any action.
- No cause rows: what a script changes is unknown, and a cause row left unconsumed would blame
  the person's next change. A script that changes its own item (through the `devhub` CLI, say)
  can therefore start a loop the depth guard doesn't see; the hourly pacing (20 runs, 100
  actions) bounds it.
- The dry run says "Run <command line> with the item as JSON on its standard input" or "Would
  not run: the pinned command no longer matches (<why>)" or "... no command is set"; it
  never runs it. The form shows the action with its "Yours only" badge, a time limit, and (once
  the trigger is saved) a command editor: path, arguments one per line, the pin state, the
  imports warning and the refusal's reason. The sentence reads "run my script".
- The demo seeds "Export finished tickets" with a pinned command in the scratch home.

Each slice is built test-first, reviewed, rebased on main, checked with the
full suite and `vp check`, and merged on its own. The feature stays under
about 3,500 lines without tests.

Not built, and not planned here: flows, branches or variables; time operators
or expressions in conditions; rooms, connectors' syncs and the clock as item
kinds; deleting anything as an action; merging triggers with schedules;
replaying what happened while dev-hub was off; pinning a script's imports.

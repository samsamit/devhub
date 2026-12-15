# Scheduled prompts (spec)

**Status:** asked for by the owner and built 2026-11-26 (LOCAL-49). Board
item: D19 (`docs/plan.html`). The feature is `features/schedules`, off by
default; switch it on in Settings.

A schedule is a name, a project, a prompt and a time rule. When it is due,
dev-hub starts a session in that project with that prompt, whether or not a
browser is open. Work starts before the person looks, so they review instead
of prompt.

## 1. What a schedule is

| Part             | Meaning                                                                 |
| ---------------- | ----------------------------------------------------------------------- |
| `name`           | What the person calls it, e.g. "Morning dependency check".              |
| `projectId`      | The one project its sessions run in. Fixed: delete and create to move.  |
| `prompt`         | The first message of each run's session, as in `sessions.start`.        |
| `rule`           | When it is due (section 2).                                             |
| `permissionMode` | The mode its sessions start in (section 4).                             |
| `on`             | Whether the timer starts it. Off keeps the schedule and its past runs.  |
| `nextAt`         | When it is next due; null while off.                                    |

Each schedule keeps its **runs** (the latest 100): when, the outcome, the
session and a note. Due times skipped in a row share one run, which keeps the
latest time, so a schedule whose session waits overnight doesn't fill its
history.

| Outcome   | Meaning                                                                  |
| --------- | ------------------------------------------------------------------------ |
| `started` | A session was started; the run links to it.                              |
| `skipped` | It came due while its previous run was still working.                    |
| `missed`  | It came due while dev-hub was stopped or the machine slept.              |
| `waiting` | It came due while Claude's usage limit held; it starts after the reset.  |
| `failed`  | The session could not be started; the note says why.                     |

## 2. Time rules

Two kinds, as data. No cron expressions and no dependency: a cron language
needs a parser, a describer for people and an editor, and the two kinds
below cover "keep checking" and "have it ready in the morning".

- `{ kind: "every", minutes }`: every N minutes, 5 to 10080 (a week). The UI
  offers minutes and hours. It keeps its cadence: the next time is counted
  from the last due time, not from when the run started.
- `{ kind: "daily", time: "HH:MM", weekdays? }`: at a time of day, on every
  day or on the chosen weekdays (0 Sunday to 6 Saturday).

Times are the local time of the machine dev-hub runs on. `rule.ts` holds one
pure function, `nextDue(rule, after, from?)`, built on the local `Date`
constructor, so daylight-saving changes follow the machine: a time that
doesn't exist that day runs an hour later, a time that comes twice runs once.

## 3. When a schedule is due

One timer (`scheduler.ts`) sleeps until the earliest `nextAt`. It starts in
the manifest's `start` hook and ends in `stop`; its clock is injected, so
tests move time by hand. When a schedule is due:

1. Its `nextAt` moves to the next time after now.
2. **Missed:** more than 5 minutes late (dev-hub was stopped, or the machine
   slept) records one `missed` run and starts nothing. Missed runs are never
   replayed.
3. **Skipped:** its last started run's session is still starting, running or
   waiting for the person. When that can't be checked, it counts as working:
   a second session beside one still working is the worse mistake.
4. **Waiting:** Claude's usage limit holds (`sessions.account`, the check
   rooms and the lead's wakes use). The run is recorded as `waiting` with the
   reset time, and the timer wakes a second after it to start the run; when
   the limit still holds then, it waits for the new reset. The reset time is
   stored, so a restart keeps the run waiting. While a run waits it stands
   for the due times that pass: nothing more is recorded or started.
5. Otherwise the session starts: `sessions.start`, naming default or plan
   outright, then `sessions.setPermissionMode` when the schedule's mode is
   looser. A failure is recorded as `failed`; a looser mode that can't be set
   leaves the session asking, and the run's note says so.

Each step reads the schedule anew, so one deleted, switched off or changed
while another schedule's session starts is not started as it was.

What is reused, not rebuilt:

- **Sessions.** A run's session is an ordinary session, in the Sessions tree,
  resumable in a terminal.
- **Notifications.** A session that needs the person notifies as any other.
- **The lead's wakes.** A schedule made from a session's own dev-hub tools
  remembers that session, and its runs' sessions record it as `startedBy`. A
  schedule the lead made therefore reports to the lead through its wakes.
- **The usage-limit wait.** As above.

Removing a project removes its schedules (`projects.removed`).

## 4. Unattended permissions

A schedule carries the permission mode its sessions start in. In `default`,
a run stops at the first edit or command that needs an OK and waits for the
person; `plan` only reads and plans. A looser mode (`acceptEdits`, `auto`,
`dontAsk`, `bypassPermissions`) lets a run work unattended, and is the
person's grant alone, as with `sessions.send`:

- an agent can't create a schedule in a looser mode, or change one into it;
- a schedule the person put in a looser mode takes changes from the person
  only: an agent can't change it, switch it or run it.

Deleting is an approve verb, as elsewhere (D17). The limit stands as D17
writes it: this is dev-hub's guarantee about its own tools, not a sandbox.

## 5. Verbs

All take `projectId` (their scope), and `scheduleId` where they act on one.

| Verb               | Risk    | Does                                                        |
| ------------------ | ------- | ----------------------------------------------------------- |
| `schedules.list`   | read    | The schedules, of one project or all, each with its last run. |
| `schedules.runs`   | read    | A schedule's past runs, newest first.                       |
| `schedules.create` | write   | Adds a schedule, on unless told otherwise.                  |
| `schedules.update` | write   | Changes name, prompt, rule or permission mode. A rule that differs counts from now. |
| `schedules.setOn`  | write   | Switches it on or off. On counts the next time from now.    |
| `schedules.run`    | write   | Starts a run now; refused while its last run still works.   |
| `schedules.delete` | approve | Deletes it with its runs; its sessions stay.                |

Events carry the item (D13): `schedules.upserted { schedule }` (also after
each run, with `lastRun`) and `schedules.removed { id, projectId }`.

Storage: `schedules_schedules` and `schedules_runs` in dev-hub's SQLite.

## 6. UI

Since 2026-11-27 (LOCAL-54) schedules are managed on a **Schedules** page in
Settings, not in the sidebar; their runs are sessions and show under Sessions.

- The page's list: each schedule with its project, its rule and when it is
  next due (or Off), its on switch, a row menu (Open, Run now, Switch on/off,
  Delete) and New schedule.
- One schedule on the page: the form to create and edit it (name, project,
  prompt, the rule, the permission mode with a warning for looser modes, the
  on switch, Run now) and, for an existing one, its past runs, each linked to
  its session (the link closes Settings and opens the session).

## 7. Not built

Not in scope (the ticket): catch-up of missed runs, budgets, one schedule
over several projects, triggers other than time.

Left until missed in use: a model or effort per schedule, moving a schedule
to another project, a time zone other than the machine's, cron expressions,
and live session status on a schedule's row (the Sessions tree shows it).

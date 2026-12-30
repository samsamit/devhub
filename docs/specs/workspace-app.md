# Workspace app: a workspace's app URL and live state (spec)

T-107, 2026-12-18. Extends `workspaces.md` (the custom command's `status`
verb, 3.2). Decisions in section 7.

## Goal

A ticket's workspace often runs its own copy of the project's app at its own
URL: a custom workspace command can bring up a stack per ticket. dev-hub
shows that app's state on the ticket (stopped, starting, running, failed,
with a short detail) and opens its URL in one click while it runs. dev-hub
never starts or stops the app; it only reads what the command says.

## 1. The words

- **App**: what a workspace serves for the person to open: one or more URLs
  and a state. _Avoid_: stack, environment, deployment.
- **App state**: `stopped`, `starting`, `running` or `failed`, plus an
  optional one-line `detail` ("deploying for 3m", "the api is gone").

## 2. The contract: `status` may answer `app`

The custom command's `status` answer (workspaces.md 3.2) takes one optional
field more; the protocol stays 1:

```json
{
  "status": "ok",
  "message": "workspace acme-12 ok",
  "app": {
    "state": "running",
    "detail": "up 2h",
    "urls": [{ "url": "https://acme-12.localhost", "label": "App" }]
  }
}
```

| Field | Rule |
| ----- | ---- |
| `app` | Optional. Left out or `null`: the command reports no app; no badge. |
| `app.state` | `stopped`, `starting`, `running` or `failed`. |
| `app.detail` | Optional text; control characters dropped, cut at 200. |
| `app.urls` | Optional, at most 5; each `url` an absolute `http:` or `https:` URL of at most 2000 characters with no user name or password in it (others dropped), `label` optional, cleaned and cut at 40. |

No secrets anywhere in a URL (a login, a token in its query): every browser
and every agent that reads them sees them.

A malformed `app` is dropped on its own (the workspace's `status` still
counts) and the badge says the command's answer couldn't be read. A failed
`status` run (an error, a timeout) leaves the last app state shown, marked
as not current, with the error as its detail.

The command answers `status` within its 30 s limit, so whatever it asks about
the app must be cheap; `status` also runs for `workspaces.list`, `ensure` and
`remove`, and each of those runs refreshes the app state as well (2.1).

### 2.1 Worktree projects

A `worktree` workspace has no app state: dev-hub starts nothing in it, and a
URL template without a state would be a link that often leads nowhere. A
project whose tickets run an app per workspace uses a custom command, which
can wrap `git worktree` and its own runner (8.2).

## 3. Refresh: only while someone looks

The server keeps each workspace's last app state in memory with when it was
read (`checkedAt`); nothing about it is stored.

- **`workspaces.app`** (read, agents yes, scope project, lists projects):
  `{ projectId?, ticketId?, refresh? }` →
  `{ projects: [{ id, apps: [{ projectId, workspaceId, ticketId, app,
  checkedAt, current, error }] }] }`, every project's without `projectId`
  (projects without custom workspaces left out). It answers from memory and
  runs `status` only for workspaces whose state is older than its freshness
  window, at most 3 at a time per project, one run per workspace at a time (a
  second caller waits for the first's answer: its own in-flight map, never
  `oneAtATime`, which queues behind a create of up to 10 minutes). The 3
  places are the project's, shared by every caller, and a run asks whether
  its reading is still stale once it has a place. A folder that is gone is
  recorded as not current ("the workspace's folder is gone").
- **Freshness**: 10 s while `starting`, 60 s otherwise; 10 min for a command
  that answered without `app` (it reports none; asked again rarely in case
  the person changed it). `refresh: true` (the person's click) ignores the
  window, but never within 5 s of the last run.
- **Which**: only `custom` workspaces whose folder exists. Without
  `ticketId`, workspaces of done tickets are not run (their last state is
  given as it is); with `ticketId`, the ticket's is.
- **Any `status` run** (list, ensure, remove) refreshes the memory too.
- **Event** `workspaces.app` `{ projectId, ticketId, workspaceId, app,
  checkedAt, current, error }` when the state, detail, URLs or `current`
  change, so every browser showing it updates without asking. It is flat and
  has no `workspace` key: the ticket page reloads `workspaces.list` on events
  carrying one, and that list runs `status`, which would emit again.
- **Lifecycle**: the memory goes on the feature's `stop`; a workspace's entry
  on `workspaces.removed`; a project's on `projects.removed` and on a
  `workspaces.setting` change. A run that ends after its workspace was
  removed, the feature stopped or the setting changed records nothing (each
  run captures a count of these forgettings when it starts). Recording never
  fails the `status` it rides on.

The browser keeps one store per ticket (`createItemStore`, one `apply` for
the verb's answer and the event; an item keeps its identity when only
`checkedAt` changed; every project's answer is the whole, so a ticket missing
from it goes) and one poller per tab while any chip is on screen: a
`workspaces.app` call for every project once, then every 15 s while any
shown app is `starting` and every 60 s otherwise, only while the page is
visible (once more when it becomes visible again, and on reconnect).
Many browsers and many chips cost one run per workspace per window.


## 4. The badge

One small chip, the same everywhere: a dot coloured by state and a word.

| State | Dot | Word |
| ----- | --- | ---- |
| running | `status-success` | App running |
| starting | `status-info`, pulsing (still under reduced motion) | App starting |
| stopped | `status-neutral` | App stopped |
| failed | `status-danger` | App failed |
| not current | the state's colour, hollow | its word, then "(last known)" |

Its tooltip: the state, the detail, why it isn't current, and the URLs.

- **The ticket page header** (`tickets.header`, beside the branch chip),
  which shows wherever the ticket page opens (center or side pane): running
  with a URL, the chip is a link opening the first URL in a new tab
  (`rel="noreferrer"`); otherwise a button that checks again now
  (`refresh: true`).
- **The Work tab** (`tickets.ticket`, the Workspace section): an "App" line
  with the chip, the detail, each URL as a link while running, and a
  Check again button. It reads the store, never reloads the list for it.
- **Board cards and sidebar rows**: the part `workspaces.app` that workspaces
  contributes to tickets' `card` and `row` customisations (ADR 0004, like
  pulls' `pulls.pr`) and draws at `tickets.part:workspaces.app`; the card's
  default gets it at its end, and a project places it where it likes. The
  dot and word (`words` form for the tooltip, a dot alone in `compact`);
  nothing while `stopped`, so a quiet board stays quiet. Running with a URL
  it is a link, as pulls' PR chip (T-111): a click or Enter opens the first
  URL in a new tab and never the ticket (the card is one button, so it is a
  `role="link"` span reached by Tab; Space does nothing there); a right-click
  reaches the row's menu, the ticket's, since the chip has no actions of its
  own. Starting or failed it stays passive: a click opens the ticket, whose
  header checks again. The ticket's menus (right-click and "…") offer
  "Open app (<URL>)" while it runs, since a screen reader hears the row or
  card as one button and never the link inside it.

Nothing shows for a ticket without a workspace or whose command reports no
app.

## 5. Safety

- Only `http:` and `https:` URLs are kept, so a link can't run script; the
  UI checks the protocol again before it draws a link.
- The command and its arguments stay the person's alone (workspaces.md 3.3);
  `workspaces.app` takes no command and runs only the pinned one, like
  `workspaces.list`.
- A changed command stops it as before ("The command changed since you set
  it"): the badge shows the last state as not current, with that reason.

## 6. Docs

`workspaces.md`: `app` in the `status` row of 3.2, and `workspaces.app` in
the verb table of section 2.

## 7. Tests

- contract: `app` parsed; left out → none; malformed `app` dropped while
  `status` counts; non-http URLs dropped; detail cut and cleaned.
- refresh: fresh state answered from memory without a run; stale state runs
  once for two callers; `refresh` within 5 s runs nothing; `starting` window;
  a command without `app` backs off; done tickets skipped without
  `ticketId`; a failed run keeps the last state as not current; a `list`
  run feeds the memory; the event only on change.
- UI: chip per state; running with a URL is a link, others a Check again
  button; card shows nothing for stopped; a running card chip opens its
  URL without reaching the card, right-click does; polling stops while hidden.

## 8. Decisions (2026-12-18, building agent)

1. **In `status`, not a new verb.** One run gives both, a command that
   doesn't know `app` is untouched, and nothing has to ask a command which
   verbs it has. `status` is already the cheap, often-run question.
2. **No app for `worktree`.** No state to read; a custom command covers it.
3. **In memory, on demand.** The state is live and worthless after a
   restart; runs happen only while someone looks, deduplicated across
   browsers, so no background loop calls the person's command.
4. **Read risk, agents allowed.** It reads what `list` already reads; the
   lead can tell the person where a ticket's app runs.
5. **Header first, cards quiet.** The header shows on every ticket page; on
   cards only states worth a glance show, so a board of stopped apps adds no
   noise. The card's chip is a contributed part, so where it shows is the
   project's to shape (P8).
6. **Reviewed** by the architecture reviewer (2026-12-18): the board needs
   the every-project form and a per-ticket store; the card chip is a part;
   the memory needs its lifecycle. All taken.

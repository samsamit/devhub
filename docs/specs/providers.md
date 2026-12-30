# Claude providers (spec)

**Status:** built 2026-11-30 (LOCAL-63), on the fake SDK. It supersedes
`docs/specs/accounts.md` (LOCAL-56): that spec's spike findings (its
section 2) still hold and are not repeated here; its token accounts, its one
active account and its "a switch moves every session that can follow" are
replaced by what follows. Open points were decided by the lead for the owner
to overturn ("Decided by the lead" at the end). What the owner still checks
with real accounts is under "For the owner to check".

## In short

- The person makes their Claude accounts, and how to run each one, outside
  dev-hub: a signed-in config folder (`CLAUDE_CONFIG_DIR=… claude auth
  login`), or a wrapper script that sets a token and `exec`s `claude`, or
  whatever they use in a terminal. Then they add each as a **provider**.
- **dev-hub stores no Claude credential.** A provider is a display name, a
  colour, a binary path, a config folder, launch arguments and environment
  values that aren't secret. Core's secret store stays (Linear uses it); the
  sessions feature no longer uses it.
- **Claude is the only provider type.** Every provider is a way to run
  `claude` (P1).
- **One default provider**: new sessions, scheduled runs, the lead's first
  start and room members start on it. The sidebar's foot line and the
  palette set it.
- **Each session has its own provider** and can switch, like the model: a
  picker beside the model picker. The switch takes effect at the next
  message; a turn under way finishes where it is.
- **The folder rule:** a session switches only between providers on its
  home folder, because a transcript can't be resumed under another folder
  (accounts.md, section 2).

## 1. The words (for `CONTEXT.md`)

**Provider**:
One way to run `claude` that dev-hub can start sessions on: a name, a
colour, a binary, a config folder, launch arguments and environment values.
It holds no credential: how it signs in is the person's own setup.
_Avoid_: account (what `claude` reports a provider is signed in as), profile, instance

**Default provider**:
The provider new sessions start on. Exactly one.
_Avoid_: active, current, main

**Claude's own folder**:
The config folder `claude` uses when dev-hub sets none: `CLAUDE_CONFIG_DIR`
as dev-hub got it, else `~/.claude`. A provider with no config folder runs
there; dev-hub never sets `CLAUDE_CONFIG_DIR` to it.

**Home folder** (of a session):
The config folder that holds its transcript, fixed when it first starts.

**Shares sessions** (providers):
Two providers on the same config folder: their sessions can switch between them.

**Wrapper script**:
An executable the person writes and names as a provider's binary, which
sets what it needs (a token from the keychain, say) and ends with
`exec claude "$@"`.

**Account** (narrowed):
What `claude` reports a provider is signed in as: email, organization, plan,
token source.

## 2. A provider

| Field          | What                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------ |
| name           | The person's name for it, unique.                                                                      |
| colour         | One of five tones (grey, blue, green, purple, amber), so a session's picker shows which one at a glance. |
| binary         | A full path (`~` allowed) or empty: the person's own `claude` (below). Passed as `pathToClaudeCodeExecutable`. |
| config folder  | A full path or empty: Claude's own folder. Set as `CLAUDE_CONFIG_DIR` only when not empty.            |
| arguments      | Launch flags (`--flag value`), passed as the SDK's `extraArgs`.                                        |
| environment    | `NAME=value` lines that aren't secret, passed to `claude`.                                             |

**Which `claude` (T-125):** core's `findClaude` (`core/claude.ts`) is the one place
that looks: DEV_HUB_CLAUDE_PATH, else the first on dev-hub's PATH
(`node_modules/.bin` skipped: a package's isn't the person's), else the first
on their login shell's PATH (asked at most every 30 s, for 3 s at most). It looks at every start, so an install needs no
restart. With none, the start fails and says so; dev-hub never runs the copy
the Agent SDK bundles, and `QueryFn` requires the path so that no launch can.
Settings → Providers shows the path and version of each provider.

**After a `claude update`:** `sessions.commands` asks `claude --version` (of the
program, so a wrapper script counts) and reads its cached commands and models
again when the version, or the default provider, changed. The models
come from that read, not from a running session, whose process stays the
version it started as (its list stands in only when the read fails). Choosing a model in such a session, the same one again included, starts `claude`
again with the next message, once it is between turns, and says so in it.

**The environment `claude` gets:** dev-hub's own, without `ANTHROPIC_API_KEY`
(an API key would be billed instead of the plan, D6) and `DEV_HUB_SECRETS`;
with a config folder, also without inherited `ANTHROPIC_AUTH_TOKEN` and
`CLAUDE_CODE_OAUTH_TOKEN` (another folder's sign-in must not be outranked by
the shell dev-hub started in); then the provider's own values.

**Guard rails on save:**

- Refused: an environment entry named `CLAUDE_CODE_OAUTH_TOKEN`,
  `ANTHROPIC_AUTH_TOKEN` or `ANTHROPIC_API_KEY`, a name ending in `_TOKEN`,
  `_SECRET`, `_PASSWORD` or `_API_KEY`, or a value shaped like a credential
  (`sk-ant-…`, or a long run of letters and digits). The message: "dev-hub
  keeps no Claude credential. Put it in a wrapper script and name the script
  as the binary: a script that reads the token (e.g. from your keychain),
  exports it and ends with `exec claude "$@"`."
- Refused: `CLAUDE_CONFIG_DIR` in the environment (it is the config folder).
- Refused: a config folder that is Claude's own folder spelled out (as the
  disk sees it: links followed, case folded on macOS and Windows). The
  message: "That is Claude's own folder: leave the config folder empty to use
  it. Set explicitly, `claude` reports not signed in there."
- Refused: a binary that isn't an executable file, a relative path.
- A config folder is stored as the disk names it (links followed), so equal
  folders are equal strings everywhere, the browser included.

**Status**, from the init-only probe (no model request) run with the
provider's binary, folder, arguments and environment in the home folder:
the `claude` version, "Authenticated as … · plan" (or the token source:
"Signed in with CLAUDE_CODE_OAUTH_TOKEN"), the models it offers, and when it
was checked. **Version in step:** SDK 0.3.N bundles Claude Code 2.1.N; a
provider whose `claude` reports another 2.1.M says "claude 2.1.M is out of
step with dev-hub's Agent SDK (made for 2.1.N)". Usage windows stay per
provider, as they were per account.

**Usage windows (LOCAL-67):** each provider keeps the last reading of every
window the Agent SDK reports, from its `rate_limit_event`s and its usage
request (after a turn, at most once a minute, and in the start-up check; no
probe turns): the plan's five-hour and weekly windows, plus scoped ones
(weekly Opus, weekly Sonnet, weekly OAuth apps, a model bucket by its name) in
`limits.scoped`. An event, sent when a figure moves, carries the plan's
windows on any subscription login (its `unifiedWindows`, T-89). Only the
event's own status says whether requests are refused, so a window over its
cap while they still go through holds nothing. The usage request answers null
for a login without profile scope, such as a setup-token: there the events
are the only source, and a model bucket, which they name only by an opaque
id, doesn't show. Each window carries its own `readAt`, and the newer reading
of a window wins whichever source it came from. A window past its
reset reads as `reset: true` with no figure until the next reading. Only the
plan's two windows hold the waits (section 6); a scoped window that is
reached shows, but holds nothing. They show as bars (amber with "near limit"
from 80%, red with "limit reached"), each with "resets in 2h 14m · Thu 9:00"
in the local time zone: all windows in the sidebar foot's hover card and in
Settings › Providers' rows, the 5-hour one in the foot's line, always (T-104),
and the fullest one, by its name, in the foot's menu and each option of the
composer's picker. How old the figures are ("as of 12 min
ago", from the oldest reading shown) appears once per provider, beside its
name in the card, the rows, the menu and the picker, not on each window. A
provider with no reading says "Usage not read yet" (or "No plan limits: billed per
use" for an API key or a cloud provider).

**Pace (T-89), in the hover card only:** under each bar, where the window
lands at its reset if use goes on as it has: "Pace: ~92% at reset", or
"Pace: ~170% at reset · runs out ~14:00" in amber. It is the share used over
the share of the window's time gone when that was read (`paceOf`,
`features/sessions/pace.ts`; five hours, or seven days for every other
window). "Last 45 min: ~210% at reset · runs out ~13:30" joins it when the last hour's
readings, at least half an hour apart, point ten points or more elsewhere, or only one of the two runs out.
Claude reports whole percents, so a pace measured over less than a tenth of
the time it projects across isn't shown: none in a five-hour window's first
27 minutes or a week's first 15 hours ("Pace: not enough data", as when the
reading is older than a tenth of the window), and a week's recent pace only
in its last hours. A reached or reset window has no pace. The host keeps an
hour of readings per provider in memory (`ProviderSummary.readings`), so the
recent pace starts over with dev-hub. Chips, waits and auto-switch don't use
it.

## 3. Which provider a session runs on (the rule)

A session stores its provider (`account_id`) and its home folder
(`home_directory`, null for Claude's own).

1. **Not started yet** (no transcript): its own provider if it names one
   that still exists, else the default. Its home folder becomes that
   provider's folder at the first start.
2. **Started:** its own provider, while that provider's folder is still its
   home folder.
3. Otherwise (its provider was removed, or moved to another folder): the
   default if the default is on its home folder, else the first provider on
   it. The session's stored provider follows at its next start.
4. No provider on its home folder: it can't continue. "This session's history
   is in ~/.claude-work, which no provider uses. Add a provider with that
   config folder in Settings → Providers to continue." Its stored messages
   stay readable.

A subagent runs in its parent's process, so on its parent's provider. A
running turn never changes provider; an idle process gives way to a new one
at the next message when the session's provider (or that provider's launch
settings) changed: the existing `liveFor`/`mustRestart` path.

## 4. The switch: `sessions.setProvider`

`{ id, providerId, model? }`, risk write, scope the session, the user's alone
(`agents: false`): it decides whose plan is spent.

- **Folder rule.** Refused when the target's folder isn't the session's home
  folder, with the message the picker shows: "Can't move this session to
  Work: its history is in ~/.claude and Work keeps sessions in
  ~/.claude-work. To use Work here, clear Work's config folder in Settings →
  Providers so it shares ~/.claude, or start a new session on Work." A
  session not started yet has no home folder and can take any provider.
- **Model.** When the session has a model of its own and the target's probe
  listed models without it, refused unless `model` is given: "Work doesn't
  offer the model opus-x. Choose one of: …, or null for Work's default." With
  `model`, both change together.
- **When.** Stored at once; the next message resumes the transcript on the
  new provider. A turn under way, or one waiting for an answer, finishes on
  the old one. The picker offers the switch only between turns.
- **Said once,** as a line in the session: "Moved to Work. The next turn
  starts `claude` again on Work: it reads this session's whole context
  without the prompt cache (the cache belongs to each account's
  organisation), and from then on the transcript goes to Work's account.
  Commands left running in the background end with the old process."
- **Grants.** dev-hub's permission answers are per call (no "allow for this
  session" grants), and the permission mode is stored and resumed, so a
  restart loses no grant. Nothing to reapply.
- A subagent inside its parent is refused, as for the model.

## 5. Verbs

All in `features/sessions`, scope `free` unless said.

| Verb                          | Risk    | Agents | Does                                                                                   |
| ----------------------------- | ------- | ------ | -------------------------------------------------------------------------------------- |
| `sessions.providers`          | read    | yes    | Every provider with its settings, status, windows and how many sessions it has. `refresh` probes again. |
| `sessions.account`            | read    | yes    | The account state of a session's provider (`sessionId`), else the default's, with its id, name, folder and `default`. |
| `sessions.addProvider`        | write   | no     | Adds a provider, checked as section 2 says, then probes it.                             |
| `sessions.updateProvider`     | write   | no     | Changes any field; idle processes on it restart at their next message.                  |
| `sessions.setDefaultProvider` | write   | no     | Makes a provider the default.                                                           |
| `sessions.removeProvider`     | approve | no     | Removes a provider (never the default). Its sessions follow the rule of section 3.     |
| `sessions.setProvider`        | write   | no     | Section 4; scope `{ session: "id" }`.                                                   |

Gone: `sessions.accounts`, `addAccount`, `updateAccount`, `useAccount`,
`removeAccount`, and their `secret: ["token"]`.

**Events:** `sessions.providerUpserted { provider }`,
`sessions.providerRemoved { id }`, and `sessions.account { state }`, now sent
for any provider whose account state changed (`state.id`, `state.default`
say which), and for the target of a switch.

## 6. The waits

The lead's wakes, rooms and schedules hold for the usage limit of the
provider of the session that waits:

- the lead's wakes ask `sessions.account { sessionId: <the lead's session> }`;
- rooms ask for each recipient's session and hold a message while any of
  its recipients' providers is at its limit;
- a scheduled run starts a new session, so it asks for the default provider
  (`sessions.account {}`).

Each looks again when it hears `sessions.account` (any provider's state, or
a switch): it asks again for its own session instead of reading the event.

## 7. The UI

**Settings → Providers** (the Account page's place, `sessions.account`):
two columns.

- **Left:** the providers, each a row with its colour, name, "Default", and
  one status line (the account, or what is wrong); "Add provider" under them.
- **Right:** the form of the chosen provider (or the new one): name, colour,
  binary (placeholder `claude`), config folder (placeholder "Claude's own
  folder"), arguments, environment (one `NAME=value` per line), then Save.
  Under the folder, live as it is typed, the sharing line:
  - empty: "Shares sessions with Claude, Second: sessions can switch between
    them." (or "Uses Claude's own folder." when no other does);
  - its own folder: "Own folder: sessions started on this provider can switch
    only to providers on ~/.claude-work. Leave the config folder empty to
    share sessions with Claude's own.";
  - Claude's own spelled out: the refusal of section 2, before Save.
  Changing the folder of a provider with sessions warns: "3 sessions keep
  their history in ~/.claude. They move to Claude (it uses that folder)" or
  "… No other provider uses that folder: they can't continue until one does."
  Under the binary: "To use a token, point this at a wrapper script that
  exports it and ends with `exec claude "$@"`; dev-hub keeps no credential."
  The status block: version (and its warning), account, checked … ago, Check
  again, Make default, Remove. A migrated token provider shows "Needs a binary
  path: it was a token account, and dev-hub no longer keeps tokens."
- **The composer:** a provider picker before the model picker, with the
  session's provider's colour and name, shown once there are two providers.
  Other-folder providers are listed disabled with the folder-rule message.
  While a turn runs the list is disabled ("Switch when this turn ends"). A
  provider whose models lack the session's model opens a list of its models
  to pick from. A new session starts on the default (its composer has no
  picker: "Decided by the lead", 9).
- **The sidebar's foot** names the default provider (once there are two),
  opening a menu to make another the default and "Manage providers…". The
  palette has "Provider: make … the default". Once another provider is in use
  (a session runs on it, or auto-switch sends new sessions there), the foot
  lists each in use compactly: the default first, each with its 5-hour window's
  bar and percent, the one new sessions start on marked "new" (T-61). The bar
  is the 5-hour window however full the others are (T-104): a weekly limit that
  is reached shows as words ("weekly limit reached, back at Thu 9:00") and, in
  the list, a red mark. One only near its limit stays in the hover card, unless
  auto-switch acts on it or has nowhere to go ("weekly at 92%, nowhere to
  switch"). One with no reading says "not read yet" (or "billed per use"), and
  the menu offers "Check …'s usage": the start-up check of that provider alone,
  no model request.
- The sidebar warning reads the default provider, as it read the active
  account. The "no provider uses this folder" line shows at the composer.

## 8. Migration (`017-providers`)

- Columns added to `sessions_accounts` (the table keeps its name): `binary`,
  `color`, `args`, `env`, `version`, `checked_at`. `active` now means default.
- Claude's own (`own`) stays as it is: no binary, no folder, and becomes the
  default; the old active account loses its mark.
- Login accounts keep their folder.
- Token accounts keep their name and become providers on Claude's own folder
  marked `needsBinary`. Their tokens are deleted from the secret store at the
  next start (ids listed in `sessions_token_cleanup` until done).
- Sessions on Claude's own folder that last ran on a token account move to
  `own`.
- A provider with `needsBinary` refuses to start a session until a binary is
  set: "Second needs a binary path: … Settings → Providers".

## 9. Not in scope

Other provider types; copying transcripts between folders; automatic fallback
on a usage limit (parked); Bedrock, Vertex or routers as switch targets
within a session; reading the expiry of a login; listing outside sessions
under another folder.

## Decided by the lead (2026-11-30)

For the owner to overturn:

1. **Claude's own provider can be removed** when it isn't the default, like
   any other; at least one provider always remains, since the default can't
   be removed.
2. **Sessions keep their provider**: a change of the default moves no
   session (the old "a switch moves every session that can follow" is gone).
   To move a session, use its picker. Carrying on after a limit is now a
   per-session act.
3. **Migrated token sessions go to Claude's own**, not to the token
   provider, so nothing stops at "needs a binary path" mid-work.
4. **Credential-shaped values** are refused by name (the three, plus names
   ending in `_TOKEN`, `_SECRET`, `_PASSWORD`, `_API_KEY`) and by shape
   (`sk-ant-`, or 32+ characters of letters and digits mixed). A false
   positive is moved into a wrapper script.
5. **Five colours** from the status tones, so the theme's light and dark
   values hold (D14). No free colour picker.
6. **Rooms hold a message while any recipient's provider is at its limit**
   rather than splitting a message per member.
7. **The picker shows from two providers on**, as the foot line does.
8. **The harness and the plans folder** follow the default provider's folder,
   as they followed the active login account.
9. **No provider picker on a new session.** It starts on the default; its
   picker appears once it exists. `sessions.start` takes no provider, so an
   agent starting a session can't choose whose plan it spends.
10. **`sessions.account { sessionId }` starts no probe**: it answers from what
    live sessions last reported, since the waits ask it often.
11. **A removed provider's sessions keep its id** and resolve by the rule at
    each start; nothing rewrites them.

## For the owner to check

With real accounts, on `pnpm start`:

1. After the upgrade, Settings → Providers lists Claude (default), your login
   folders, and your token account marked "needs a binary path". Write a
   wrapper (`#!/bin/sh`, `export CLAUDE_CODE_OAUTH_TOKEN=$(security
   find-generic-password -s my-claude-token -w)`, `exec claude "$@"`), name it
   as that provider's binary, Check again: it shows the token source. The
   old token is gone from the keychain (`security find-generic-password -s
   "dev-hub:$HOME/.dev-hub" -a sessions/account.<id>` finds nothing).
2. In a session on Claude, switch to the wrapper provider and ask what you
   said before: Claude remembers, and the line about the cache shows once.
3. A login-folder provider: the picker shows it disabled in a Claude session
   with the folder-rule message.
4. The waits: with the lead held by a limit, switch the lead's session to the
   other provider; the wake goes out at once.
5. The version line reads your `claude` version and no warning while it is
   in step with the SDK.

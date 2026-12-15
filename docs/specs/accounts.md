# Claude accounts (spec)

> **Superseded 2026-11-30 by `docs/specs/providers.md` (LOCAL-63).** Token
> accounts, the one active account and "a switch moves every session that can
> follow" are gone: dev-hub keeps no Claude credential, a default provider
> starts new sessions, and each session switches provider on its own. Section
> 2's spike findings still hold. The rest is kept as the record of LOCAL-56.

**Status:** built 2026-11-30 (LOCAL-56, D20 on the board), all three slices,
on the fake SDK; the real-token and real-login checks are the owner's ("For
the owner to check" at the end). The lead decided sections 15 and 16 on
2026-11-30 for the owner to overturn. The credential decision is
`docs/adr/0001-secrets.md`. The spike is `spikes/sdk-accounts/` with its
findings at the top of `main.ts`. What was built, and where it differs from
this text, is in "As built" at the end.

Parked on the board and still parked: "Several Claude accounts with fallback
on usage limit". This spec builds the accounts and a switch by hand, and
leaves the automatic fallback out without making it harder (section 6).

## In short

The person can have more than one Claude account in dev-hub and choose which
one new turns run on.

- **Two kinds.** A **login account** is a Claude config directory the person
  signed in to themselves in a terminal; dev-hub stores its path. A **token
  account** is a token the person made with `claude setup-token`; dev-hub
  keeps it in core's secret store (ADR 0001) and gives it to `claude` in its
  environment.
- **One active account**, for all of dev-hub. Switching is one click or one
  palette command, and it is the person's alone.
- **A switch moves every session that can follow.** A session's transcript
  lives in a config directory. Token accounts use Claude's own directory, so
  the default login and every token account share transcripts, settings,
  skills and plugins: after a switch, the next turn of any of their sessions
  runs on the new account. A login account on another directory is a second
  `claude`: its sessions stay on it, and say so.
- **Usage limits are kept per account.** The waits in the lead's wakes, rooms
  and schedules ask about the active account and look again after a switch.
- **Smallest first slice:** the secret store, token accounts beside Claude's
  own login, the switch, and the Account page as a list. It gives the owner
  two accounts without touching how sessions resume.

## 1. The words

For `CONTEXT.md` when this is built (a new "Accounts" group):

**Account**:
One way `claude` is signed in that dev-hub can run turns on: Claude's own, a
login account or a token account. It has the person's name for it.
_Avoid_: subscription (an account's plan), profile (Anthropic's `ant` profiles, and dev-hub's session profiles), user

**Claude's own account**:
The account `claude` uses when dev-hub adds nothing: the login in `~/.claude`,
or whatever the person's own environment gives it. It always exists and can't
be removed.
_Avoid_: default account, main account

**Login account**:
An account that is a Claude config directory other than Claude's own, signed
in by the person with `claude auth login` in a terminal.
_Avoid_: config-dir account, workspace

**Token account**:
An account that is a `claude setup-token` token, run on Claude's own
directory.
_Avoid_: API account (an API key is something else and is billed per token)

**Active account**:
The one account new turns run on. Exactly one is active.
_Avoid_: current, selected

**Home directory** (of a session):
The config directory that holds a session's transcript; fixed when the
session starts.

**Follows** (a session follows a switch):
Its home directory is the active account's directory, so its next turn runs
on the active account.

**Identity**:
What `claude` reports about an account: email, organization, plan. A token
account has none; its name stands in.

## 2. What the spike settled

Run on the real `claude` 2.1.331 through SDK 0.3.325 (details and the exact
answers: `spikes/sdk-accounts/main.ts`).

| Question                                                      | Answer                                                                                                                                 |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Is a config directory an account?                             | Yes. Another `CLAUDE_CONFIG_DIR` is a separately signed-in `claude` with its own Keychain entry, settings, plugins and transcripts.    |
| Can a session of directory A resume under directory B?        | No: "No conversation found with session ID". After copying its transcript folder into B the resume finds it.                           |
| Does a token need a directory of its own?                     | No. It runs on any directory, signed in or empty, and outranks that directory's login.                                                 |
| Can a token share `~/.claude`?                                | Yes. A resume of the login's session under a token found the transcript; only the fake token stopped the turn.                         |
| Which variable wins?                                          | Docs: `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, `apiKeyHelper`, `CLAUDE_CODE_OAUTH_TOKEN`, the login. Init names the sources.       |
| What does a token report as identity?                         | Nothing: `tokenSource: "CLAUDE_CODE_OAUTH_TOKEN"`, no email, organization or plan (with a fake token).                                 |
| What does "not signed in" look like?                          | Init: `tokenSource: "none"`. A turn: an assistant message with `error: "authentication_failed"`, "Not logged in · Please run /login".  |
| What does a rejected token look like?                         | Nothing at init. The first turn: `authentication_failed`, "401 OAuth access token is invalid". The stored login is untouched.          |
| Is `CLAUDE_CONFIG_DIR=~/.claude` the same as leaving it unset?| No. It reports not signed in and writes a stray `~/.claude/.claude.json`. Claude's own account runs with the variable unset.           |
| Can a session's hooks read the token from their environment?  | No. Claude Code keeps `CLAUDE_CODE_OAUTH_TOKEN` from them, with or without the scrub variable.                                         |

**Not run**, for want of a second account or a token (none was made, and a
variable named `SECOND_ACCOUNT_TOKEN` found in the environment was not used):

- a turn on a real token: that it answers, its rate-limit events, and whether
  init then names an identity;
- a session started on the login continued on a real token and back, with
  Claude remembering the earlier turn (expected to work: the lookup did, and
  guild ran this way daily);
- a second signed-in directory: its identity, its windows, a resume of a
  copied transcript there;
- whether a Bash command sees the token (hooks don't).

`SPIKE_OAUTH_TOKEN=<token> node main.ts login token` runs the first, second
and fourth: four small Haiku turns on that token's account. **This is step
zero of the build**: slice 1 rests on the second point. (Run on 2026-11-30
through dev-hub's own verbs instead of the spike: see "For the owner to
check", items 1 and 2.)

## 3. Credentials (decision 1)

`docs/adr/0001-secrets.md`, in short:

- **Login account:** D6 as it stands. dev-hub stores a path and shows the
  command to sign in.
- **Token account:** dev-hub holds a secret. Options were the macOS Keychain
  through `security`, a `0600` file in DEV_HUB_HOME, or never storing it (an
  environment variable's name, a file, a command).
- **Recommended:** one store in core, `ctx.secrets` with `set`, `has`,
  `delete` and `read`; the Keychain on macOS, a `0600` file elsewhere and for
  scratch homes; values wrapped so they print as `[secret]`; no verb that
  reads one. LOCAL-57's Linear key uses the same store under `linear.*`.
- **Why:** it is what Claude Code does with its own login on each platform,
  it needs no native dependency, and a pasted key in Settings is what both
  tickets ask for.
- **The limit, said plainly:** no option protects a secret from a session
  that runs shell commands (D17). The store guards dev-hub's own surfaces.

## 4. What a switch means for sessions (decision 2)

Options:

1. **The account sticks to the session.** Every session keeps the account it
   started on. Simple to explain, but a switch then does nothing for the
   sessions the person is in the middle of, which is when they switch: the
   limit was hit mid-work.
2. **A switch moves everything.** Only possible where transcripts are
   shared.
3. **A switch moves every session that can follow; the rest stay and say
   so.** (recommended)

The rule, once: **a turn runs on the active account when the session's home
directory is the active account's directory; otherwise on the account of its
home directory.**

- Claude's own account and all token accounts have the same directory, so
  among them a switch moves everything. This is the owner's case.
- A login account's sessions stay on it, and a session of Claude's own
  directory doesn't move to a login account. Such a session shows, at its
  composer, "Runs on Work: its history is in ~/.claude-work", only while that
  differs from the active account.
- If no account uses a session's home directory any more (the login account
  was removed), the session can't continue: "This session's history is in
  ~/.claude-work, which no account uses. Add that folder as a login account
  to continue." Its stored messages stay readable.
- **A running turn never changes account.** A session's `claude` process
  reads its credential when it starts. After a switch, an idle live process
  is closed and resumed from its transcript at its next message (what a
  dev-hub restart already does); a turn under way, or one waiting for an
  answer, finishes where it is.
- **Moving a session between directories** (copying its transcript folder,
  which the spike showed is enough for the lookup) is left out until missed:
  it writes into Claude's internal layout and could not be tried on a signed-in
  second directory.

Why not sticky everywhere: with one shared directory there is nothing to
stick to, and the person's reason to switch is to carry on.

Why not force login accounts to share transcripts (a symlinked `projects`
folder): it would have dev-hub rearrange Claude's own directories, and the
second directory still has its own settings, plugins and memory, so the
"same" session would run in a different harness.

## 5. One active account (decision 3)

Options: one active account for dev-hub; or also an account chosen when a
session starts.

**Recommended: one active account, nothing per session.** Everything that
starts or continues a turn uses the rule in section 4 at that moment:

| Who                         | Account                                                                 |
| --------------------------- | ----------------------------------------------------------------------- |
| A new session               | The active account; its home directory is that account's.               |
| A resumed or continued one  | The active account if it follows, else its home directory's account.    |
| A subsession                | Its parent's process, so its parent's account for that turn.            |
| A scheduled run             | The active account when it comes due.                                   |
| The lead                    | As any session: its home directory is fixed when it first starts.       |
| A room's members            | As any session. Members started under different accounts are possible after a switch between directories; the room doesn't care. |

Why: the need is "carry on when one account is used up", which a global
switch answers. Per-session choice means two accounts spending at once, a
picker in the composer, a rule for what a room or a schedule picks, and it is
half of the parked fallback. Nothing blocks it later: a session already
records the account it last ran on, and `sessions.start` can take an
`accountId` (the person's alone) when it is missed.

A consequence to accept: the lead started under Claude's own directory keeps
that home directory. If the person makes a login account active, the lead
stays on Claude's own account and says so.

## 6. Usage limits per account (decision 5)

- The host files each `rate_limit_event` under the account its process was
  started on, not under the active one. Today's single `limits` becomes one
  per account, stored with the account so the Account page shows the last
  known windows of the accounts not in use, with the time they were read. A
  window past its reset time shows as reset, not as its old reading (guild's
  lesson).
- `sessions.account` keeps its shape and answers for the **active** account,
  so the three waits (`limitResets` in `features/lead/wake.ts`,
  `features/rooms/rooms.ts`, `features/schedules/scheduler.ts`) keep working
  unchanged: they hold while the active account's limit holds.
- After a switch the host emits `sessions.account` for the new active
  account. The three features hear it (`on` in their manifests) and look
  again at once instead of sleeping to the old account's reset. This is the
  one change they need, and it is small.
- A session's "usage limit reached" notice names the account once there is
  more than one.
- **Fallback stays parked and gets no harder.** Everything it would need is
  here: every account's windows in `sessions.accounts`, and one function in
  the host that changes the active account. A later fallback is a policy on
  top ("when the active account is rejected and another has room, switch");
  it adds no storage.

## 7. The harness and the library (decision 6)

- **The library** is a plugin folder in DEV_HUB_HOME that the host passes to
  every session. It doesn't depend on the account. No change.
- **Token accounts** use Claude's own directory: the harness, the plans
  folder and sessions started outside dev-hub are all as today. Slice 1
  changes nothing here.
- **A login account on another directory** has its own user-level settings,
  skills, agents, rules, plugins, MCP servers and memory. Options: the harness
  always shows `~/.claude`; it shows the active account's directory; it shows
  every directory.
  **Recommended:** the harness's "user" place is the **active account's
  directory**, because the harness answers "what would a session started here
  now load", and it names the folder wherever it says `~/.claude` today.
  `features/harness/places.ts` asks `sessions.account` for the directory (a
  verb call, as it asks `library.plugins`) and falls back to today's answer
  when the sessions feature is off. `features/tickets/tickets.ts` (the plans
  folder) does the same.
- **Sessions started outside dev-hub** are listed with the SDK's session
  functions, which read the directory of dev-hub's own environment. With a
  login account active they keep listing Claude's own directory. Left as it
  is until missed.
- A user-level `apiKeyHelper` or an `env` block in a directory's
  `settings.json` can outrank a token. dev-hub doesn't police it: the account
  answer's `apiKeySource` already raises the "an API key is billed" warning.

## 8. Verbs and safety (decision 4)

All in `features/sessions`, scope `free` (they touch no project).

| Verb                     | Risk    | Agents | Does                                                                                         |
| ------------------------ | ------- | ------ | -------------------------------------------------------------------------------------------- |
| `sessions.account`       | read    | yes    | As today, for the active account, plus its `id`, `name`, `kind` and `directory`.             |
| `sessions.accounts`      | read    | yes    | Every account: id, name, kind, directory, active, identity, signed in, whether a token is set, problem, usage windows and when they were read. `refresh` asks `claude` again (init only, spends nothing). |
| `sessions.addAccount`    | write   | no     | Adds a login account (`name`, `directory`) or a token account (`name`, `token`). A token is tried with one small turn before it is kept. |
| `sessions.updateAccount` | write   | no     | Renames an account; replaces a token account's token (tried first).                         |
| `sessions.useAccount`    | write   | no     | Makes an account the active one.                                                             |
| `sessions.removeAccount` | approve | no     | Removes an account and deletes its token. Never touches a config directory and never signs anything out. Refused for Claude's own account and for the active one. |

- **Why `agents: false` and not `approve` for adding and switching.** As
  `lead.start` argues in its own file: `approve` means answering what a person
  must answer. Adding an account or switching grants an agent nothing; they
  are the person's own setting, like `hub.setFeature`. `agents: false` gives
  the same refusal to every agent caller, whatever its tool switches say.
- **Why removing is `approve`.** Deleting is approve everywhere else (D17).
- **Why agents can't switch.** An agent that switches when a limit is hit is
  the parked fallback by the back door, and it decides whose plan is spent.
  The lead can read `sessions.accounts` and tell the person to switch.
- **No secret leaves.** `token` is an input of two verbs and of nothing
  else; no output, event or log line has it. Outputs say `tokenSet: true`.
  The host reads it with `ctx.secrets.read(...)` when it starts a process and
  puts it in that process's environment only. A token is never part of a
  session's stored data.
- **Checks on add.** A directory that resolves to Claude's own, or to another
  account's, is refused ("that folder is already the account …"). A token is
  refused unless one Haiku turn with it answers (no tools, no stored
  transcript; it spends a few tokens of that account). A value shaped like
  an API key (`sk-ant-api…`) is refused before any request, with a line
  saying API keys are not accounts.
- **The CLI.** `devhub sessions.addAccount --token …` would put the token in
  shell history. The CLI's help for the verb says to pass the JSON on stdin;
  the UI is the usual way.

### The environment each kind gets

| Account          | What the host changes in the environment it passes to `claude`                                   |
| ---------------- | ------------------------------------------------------------------------------------------------ |
| Claude's own     | As today: `ANTHROPIC_API_KEY` cleared. `CLAUDE_CONFIG_DIR` is passed on as dev-hub got it and never set by dev-hub. |
| A login account  | `CLAUDE_CONFIG_DIR` set to its directory; `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` and `CLAUDE_CODE_OAUTH_TOKEN` cleared. |
| A token account  | `CLAUDE_CODE_OAUTH_TOKEN` set; `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` cleared; `CLAUDE_CONFIG_DIR` as for Claude's own. |

`CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` is not set: Claude Code already keeps the
token from hooks, and the scrub also removes variables a session's commands
may need (`NPM_TOKEN`, `DATABASE_URL`).

## 9. Sign-in rules (decision 7)

What Anthropic's docs say today (read 2026-11-27):

- Agent SDK overview: "Unless previously approved, Anthropic does not allow
  third party developers to offer claude.ai login or rate limits for their
  products, including agents built on the Claude Agent SDK."
- Authentication, "Log in with multiple accounts": one config directory per
  account with `CLAUDE_CONFIG_DIR` is the documented way to stay signed in to
  several. The login account is exactly this.
- Authentication, "Generate a long-lived token": `claude setup-token` is for
  "CI pipelines, scripts, or other environments where interactive browser
  login isn't available"; the token lasts one year, "can only make model
  requests", and is set as `CLAUDE_CODE_OAUTH_TOKEN`.

How each kind stands:

- **Login accounts** stay inside the board's sign-in note: the person signs
  in with their own `claude` in a terminal, dev-hub shows the command and
  never runs it, and stores a path.
- **Token accounts** go past the note's "stores no tokens". dev-hub still
  offers no login: the person makes the token in their own terminal. But
  dev-hub then holds a claude.ai subscription credential and runs a product
  on that subscription's rate limits, with a use (a desktop app the person
  sits at) that is not the CI case the docs name.

**Still open with Anthropic:**

1. That a third-party app may accept a `claude setup-token` token the user
   made and run their installed `claude` with it.
2. That switching between several subscriptions when one hits its usage
   limit is acceptable use, and whether automatic fallback (parked) would be.
3. The board's existing question: that running the user's own signed-in
   `claude` through the SDK is not "offering claude.ai login".

These do not hold back a release: the owner decided on 2026-11-30 that
token accounts are not gated on Anthropic's answer.

Also worth knowing: on a machine whose managed settings set `forceLoginOrgUUID`
or `forceLoginMethod`, Claude Code refuses sessions on environment
credentials, so a token account there fails at start with Claude Code's own
message, which dev-hub shows.

## 10. The UI (decision 8)

**Settings → Account** (the page the sessions feature registers today)
becomes the list of accounts.

- **Each account, one row:** its name; its kind ("Claude's own", "Login",
  "Token"); its identity (email, plan, organization; for a token account
  "Token" and the day it was added, since `claude` reports nothing); the
  five-hour and weekly windows (percent used, reset time, "as of" when not
  read in this run); its state; and "Use" unless it is active, which shows
  "In use".
- **Row menu:** Rename, Replace token (token accounts), Check again, Remove.
- **Add account** opens one dialog with the two kinds.
  - Login: a name and a folder (suggested `~/.claude-<name>`). On save the
    row appears as "Not signed in" with the command to copy,
    `CLAUDE_CONFIG_DIR=~/.claude-work claude auth login`, and "Check again".
    dev-hub never runs it.
  - Token: a name and a password field, with the line "Make one with `claude
    setup-token` in a terminal. dev-hub keeps it in your keychain and never
    shows it again." Save tries the token and says what `claude` answered
    when it fails.
- **States**, each a line on the row and, for the active account, the
  sidebar warning that exists today:
  - *Not signed in* (a login account, or Claude's own): the command, Check
    again.
  - *Token rejected* (a turn answered `authentication_failed` on a token
    account): "Claude refused this token. Tokens last a year: make a new one
    with `claude setup-token` and replace it." The account keeps the mark
    until a turn on it works or the token is replaced.
  - *Limit reached*: the window and its reset time. When another account has
    room the line ends with "Use Personal", a button, never automatic.
  - *An API key is billed instead*: today's warning, per account.
  - *Couldn't read*: today's, with Check again.

**The account in use, always visible.** LOCAL-54 and LOCAL-55 keep the
sidebar for what you work on and for warnings. With one account nothing new
shows. With two or more, one quiet line at the foot of the sidebar names the
active account (its name, and its fuller window as a percent); clicking it
opens a menu of the accounts, each with its windows, to switch, and "Manage
accounts…" which opens the page. Today's `AccountWarning` lines stay above
it and stay the only thing that draws the eye.

**Quick switch from the keyboard.** The palette gets one command per other
account, "Account: use Personal", beside "Settings: Account".

**What a switch says.** A toast: "New turns use Personal." and, when turns
are running, "2 running turns finish on Work." Sessions that don't follow
show their line at the composer (section 4).

**In a session.** Nothing, unless its turn would not run on the active
account (the composer line), or its account's state stops it (the existing
error and limit notices, now naming the account).

## 11. Events, storage, the host

**Events** (D13: the item, not "something changed"):

- `sessions.account { state }`: the active account, as today; also sent
  after a switch.
- `sessions.accountUpserted { account }`: an account was added or changed
  (name, identity, state, windows, active).
- `sessions.accountRemoved { id }`.

**Storage** (dev-hub's SQLite; no secret in it):

- `sessions_accounts`: `id`, `name`, `kind` (`own`, `login`, `token`),
  `directory` (null for Claude's own and for token accounts), `active`,
  `identity` (JSON, as last read), `problem`, `limits` (JSON), `limits_at`,
  `created_at`. The migration adds the row for Claude's own account, active.
- `sessions_sessions` gains `account_id` (the account it last ran on, for
  the composer line and the notices) and `home_directory` (null: Claude's
  own). Existing sessions get null and Claude's own account.
- A token: core's secret store under `sessions.account.<id>`.

**The host** (`features/sessions/host.ts`), the whole change in one place:

- one function `accountFor(session)` applies section 4's rule and returns
  the account, or the reason the session can't run;
- one function `envFor(account)` builds section 8's environment; `launch`
  and `probeInit` use it instead of their inline `env`;
- a live process remembers the account it started on; `liveFor` closes and
  resumes one whose account is no longer `accountFor(session)`;
- `noteAccount` and `noteRateLimit` take that account instead of writing the
  one shared state;
- `isSignedIn` (`usage.ts`) reads `tokenSource`: a token account is signed
  in though it has no email;
- an assistant message with `error: "authentication_failed"` marks the
  account's problem (rejected token, or not signed in).

## 12. Slices

**Step zero (minutes, the owner or the lead):** run the spike's token cases
with a real token (section 2). If a session doesn't carry over between the
login and a token, slice 1 still works but a switch no longer moves sessions,
and section 4 falls back to "sticks".

**Slice 1: two accounts and a switch** (the smallest that serves the owner)

- core: the secret store of ADR 0001 (`core/secrets.ts`, `ctx.secrets`, both
  backends, tests). LOCAL-57 needs the same piece; whichever ticket is built
  first builds it.
- sessions: `sessions_accounts`, Claude's own account plus token accounts,
  the five new verbs, `accountFor` and `envFor` (every account on Claude's
  own directory, so every session follows), limits per account,
  `sessions.account` for the active one, the rejected-token state.
- UI: the Account page as a list with Add (token), Use, Rename, Replace
  token, Remove; the sidebar line and the palette commands.
- Size: about 250 lines for the store with its tests, about 500 for the
  sessions server side with tests, about 400 for the UI. Three reviewed
  pieces: the store, the server side, the UI.

**Slice 2: the waits look again after a switch.** The lead's wakes, rooms and
schedules hear `sessions.account`. About 60 lines and three tests. It can
ride with slice 1 if the owner uses those features with two accounts from the
first day.

**Slice 3: login accounts on other directories.** `home_directory`, the
composer line, the "no account uses this folder" state, Add (login) with the
command, the harness and the plans folder reading the active account's
directory. About 400 lines. It needs a second signed-in directory to check
end to end, so it waits for the owner.

**Later, each only when missed:** an account chosen when starting a session;
moving a session to another directory; automatic fallback (parked on the
board).

## 13. Not planned

- Automatic fallback on a usage limit (parked on the board).
- An account per session, per project, per schedule or per room.
- API-key accounts (`ANTHROPIC_API_KEY`): billed per token, no usage
  windows. The person's own environment still works as D6 says.
- Running `claude auth login`, `claude auth logout` or `claude setup-token`
  from dev-hub, or any terminal inside dev-hub for them.
- Reading the expiry of a login or a token. (`claude auth status` shows a
  login's end date; a later, small addition.)
- Listing sessions started outside dev-hub under a login account's
  directory.
- Secret references (an environment variable's name, a command) in place of
  a stored token.

## 14. Risks

- **Carry-over is not proven on a real token.** Step zero settles it. A
  related unknown: a transcript with thinking blocks continued on another
  organisation's account. Try one turn with thinking in step zero. (Settled
  2026-11-30 on a real token, both ways, thinking included: "For the owner to
  check", item 2.)
- **A switch drops the prompt cache.** The cache belongs to the account's
  organisation, so the first turn of a long session after a switch reads its
  whole context uncached. On a nearly full context that is a large bite of
  the new account's window. The switch toast could say so; at least the
  owner should know.
- **A token says nothing about itself.** Two token accounts are told apart
  by the names the person gave them. A token pasted under the wrong name
  spends the wrong plan with nothing on screen to show it.
- **A rejected token shows late**, at the first turn, not when dev-hub
  starts. The check on add catches a bad paste; expiry a year later shows as
  the state on the row and a failed turn.
- **The secret is not safe from sessions** (ADR 0001, D17). dev-hub's own
  environment is also inherited by every session today: a token kept in a
  variable where dev-hub starts is readable by any session's commands. The
  store is better than that, not a vault.
- **Stray variables.** dev-hub started from a shell with
  `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_AUTH_TOKEN` set runs Claude's own
  account on them, as today. The Account page shows what `claude` reports
  (`tokenSource`), so it is visible; it is not cleared, because D6 lets the
  person's own environment decide.
- **Claude Code version drift.** The machine runs Claude Code 2.1.331 with
  SDK 0.3.325; the rule is to keep them in step. The findings are for that
  pair.
- **Anthropic's terms** (section 9).

## 15. For the lead to decide

Where the recommendation is not clear-cut:

1. **Keychain plus file, or a `0600` file only** (ADR 0001). Recommended:
   Keychain on macOS. The file alone is about 80 lines less and equal against
   sessions; it is worse only at rest.
2. **Who builds the secret store**, this ticket or LOCAL-57, and whether core
   also gets generic secret verbs and a Settings form. Recommended: no core
   verbs; each feature's own verb takes its secret, so each validates its
   own. Check this against LOCAL-57's plan before either starts.
3. **Token accounts first or login accounts first.** Recommended: tokens
   first. Sessions carry over, the harness is untouched, and the owner's
   environment already has a second token. Login accounts first would need
   no secret store and no ADR, but a switch would move no session.
4. **Whether slice 2 rides with slice 1.**
5. **May the lead switch accounts?** Recommended: no (section 8). The
   alternative is a plain write verb behind the lead's sessions write switch.
6. **Where the active account shows:** a line at the sidebar's foot
   (recommended), or in each session's composer, or only in Settings and the
   palette. LOCAL-55 just emptied the sidebar of management.
7. **Trying a token on add spends a little of that account.** Recommended:
   yes, once, on add and on replace. The alternative is to learn of a bad
   token at the first real turn.

## 16. For the owner only

1. Which two accounts: a second login in its own directory, or a token for
   the second subscription? (A `SECOND_ACCOUNT_TOKEN` variable is already set where
   dev-hub's agents run. Is that the second account, and may the spike's
   token cases be run with it?)
2. Is dev-hub keeping a `claude setup-token` token acceptable to you now,
   before Anthropic has confirmed it (section 9)? (Whether token accounts
   should stay out of a public release until then: no, the owner decided on
   2026-11-30; no gate.)
3. Is switching between your two subscriptions within their terms (two
   accounts)? Only you know what each plan and your organisation allow.
4. When you switch because a limit was hit, should the sessions you were in
   carry on under the other account (recommended, and what tokens give), or
   do you want each session to stay on the account it started on?
5. Do you want to run sessions on both accounts at the same time? If so, an
   account per session moves from "later" into the plan.
6. Should a login account be able to point at a directory set up for another
   provider (the design allows it: the account then shows its provider
   instead of an email)?

## Decided by the lead (2026-11-30)

The owner was away; these follow the recommendations above and are the
owner's to overturn.

- **Secrets:** ADR 0001 as proposed: Keychain on macOS, a `0600` file
  elsewhere and for scratch homes. The store is built first, as its own
  piece in core, because Linear (LOCAL-57) needs it too; it also covers
  Linear's needs (a feature's own name space, a verb input marked secret,
  an in-memory store for tests and the demo). No generic secret verbs.
- **Order:** token accounts first (slice 1), the waits re-checking after a
  switch with it (slice 2), then login accounts on other directories
  (slice 3). The owner asked for both kinds, so slice 3 is in scope.
- **The lead may not switch accounts.** Agents read which one is active.
- **The active account shows** at the sidebar's foot once there are two.
- **A token is tried once on add.**
- **`SECOND_ACCOUNT_TOKEN`** in the environment was not used by any agent: it is
  the owner's credential. The spike's token cases (step zero) wait for the
  owner to run them or allow it. (The owner allowed it on 2026-11-30; the
  results are under "For the owner to check".)

## As built (2026-11-30)

Three slices on branch `worktree-agent-a2982765e685ec1a8`, each with tests,
and two fresh-context reviews.

- **Slice 1, server:** `sessions_accounts` (migration 014), Claude's own
  account plus token accounts, the six verbs of section 8, `accountFor` and
  `envFor` in the host (`accountOf` and `accountEnv` in `accounts.ts`, pure),
  usage windows per account, the rejected-token and missing-token states, a
  token tried once on add and on replace. `envFor` also drops an inherited
  `DEV_HUB_SECRETS`.
- **Slice 1, UI:** Settings, Account is the list (`ui/AccountsPage.tsx`): each
  row's name, kind, identity, windows ("as of" for the accounts not in use),
  its state line (with the sign-in command, Check again, or "Use …" beside a
  reached limit), Use or In use, and a row menu (Rename, Replace token, Check
  again, Remove). The sidebar's foot line (`ui/AccountFoot.tsx`) needs a new
  core slot, `sidebarFoot` in `defineFeatureUi`, rendered by the shell under
  the sections. The palette's "Account: use …" items are a palette source,
  since commands are static. The sidebar warning names the account once there
  are two and shows a refused or missing token of the active one.
- **Slice 2:** the lead's wakes, rooms and schedules hear `sessions.account`
  and, while something waits for a limit's reset, look again at once when the
  event shows no rejected window ahead. Events with a limit still ahead, or
  while nothing waits, cost nothing.
- **Slice 3:** `sessions.addAccount` takes a `directory` in place of a
  `token` (exactly one): `~` expanded, a full path required, refused when it
  is Claude's own folder (`CLAUDE_CONFIG_DIR` as dev-hub got it, else
  `~/.claude`) or another account's; then an init-only probe there. The Add
  dialog has a "Login folder" kind with a suggested `~/.claude-<name>` and the
  exact `CLAUDE_CONFIG_DIR=… claude auth login` to copy. The composer line
  (`ui/AccountNote.tsx`) and the "no account uses this folder" state follow
  `accountOf`. The harness's user folder follows the active login account
  (`livePlaces` in `features/harness/places.ts`, reading `sessions.accounts`,
  which starts no `claude`).

**Differences from the text above:**

- No toast exists in core's UI kit, so a switch's message ("New turns use
  Personal. 1 running turn finishes on the account it started on (Work).")
  shows as a status line on the Account page and under the foot line, for ten
  seconds.
- The tickets feature's plans folder (`features/tickets/tickets.ts`) follows
  the active login account's folder through `sessions.accounts`, as the
  harness does (added on main after the merge).
- Trying a token refuses it only for credential errors
  (`authentication_failed`, `oauth_org_not_allowed`, `account_on_hold`,
  `verification_required`, `billing_error`); a `rate_limit` keeps the token
  with the window it reported; any other error says to try again. A try that
  `claude` answered on an API key or another token from the settings or the
  environment is refused, since the token would never be used.
- Removing an account ends the idle processes started on it at once, so its
  token stays in no process; a turn under way finishes first.
- A restart after a switch waits for the old process to exit (up to a
  minute, then the message is refused with "try again"), so two `claude`
  processes never write one transcript. A process mid-turn on a removed
  account ends once that turn ends.
- After a switch to an account that is held too, the waits hold to that
  account's reset, not the old one's.
- The harness's settings (read and set) follow the active login folder as
  its files do. `sessions.accounts` asks the secret store which tokens it
  holds at most every 30 seconds unless asked to check again.
- A login folder is compared as the disk sees it (links followed; case
  folded on macOS and Windows). The composer line shows the folder's full
  path, not `~`: the browser doesn't know the home folder.

## For the owner to check

On 2026-11-30 the owner allowed an agent to use `SECOND_ACCOUNT_TOKEN` (the second
account's `claude setup-token` token) for a few Haiku turns. The agent ran
items 1 to 4 on main (after f5a6a1d) through the verbs on a scratch instance
(`DEV_HUB_HOME` in `/tmp`, the file secret backend, port 5472, dev-hub
started without the variable so no session inherited it), with Claude Code
2.1.332 and SDK 0.3.325. Results are marked under each item: **Passed (real
token)**, or what is still the owner's. Four turns used the token: the try
on add and one session turn hit the second account's limit, and two turns
answered after a reset. No dev-hub bug was found. Nothing was signed in,
nothing was written to the Keychain, and the scratch transcripts were removed
afterwards. Items 5 (a second login), 6 (the waits, which a scratch instance
without the lead, rooms or schedules can't show) and 7 (the Keychain) remain
yours. With dev-hub running on your own data (`pnpm
start`):

1. **Step zero, a token:** make one with `claude setup-token` in a terminal.
   Settings, Account, Add account, Token: name it and paste it. It should
   save (one small Haiku turn). The row shows "Token added …".
   **Passed (real token), through `sessions.addAccount`:** init reported
   `tokenSource: "CLAUDE_CODE_OAUTH_TOKEN"`, `apiKeySource: null`, no email,
   organization or plan, so the "outranked" refusal accepts a real token. The
   second account was at a usage limit, so the try answered
   `rate_limit`: the token was kept with that window (`status: "rejected"`,
   `utilization: null`), as designed. The token sat only in the `0600`
   `secrets.json` under `sessions/account.<id>`; the database, the log and
   every answer were free of it. Left for you: the same in the UI's dialog.
2. **A session carries over:** in a session started on Claude's own account,
   send a message; Use the token account (the sidebar's foot or the palette's
   "Account: use …"); send again and ask what you said before. Claude should
   remember. Then switch back and check once more. Try one turn with
   thinking on, too (section 14).
   **Passed (real token):** a session started on Claude's own account
   ("remember PELICAN-42") was continued after `sessions.useAccount` to the
   token. While the second account was at its limit, the resume found the
   transcript and the request went out on the token's account ("Usage limit
   reached on Second"). Switched back, the session answered "PELICAN-42" on
   Claude's own account. After the second account's reset, switched to the token
   again, it answered "PELICAN-42" there too. **Thinking (section 14):** a
   session started on Claude's own account with effort high, whose transcript
   held a signed thinking block from that organisation, was continued on the
   token (the other organisation) and answered correctly from it, adding a
   thinking block of its own. The section 14 risk did not occur. A token
   reports no email, organization or plan even after real turns. Left for
   you: the same through the UI (foot line, palette).
3. **Usage per account:** after a turn on each, the Account page shows each
   one's windows; the one not in use says "as of …".
   **Passed (real token), in `sessions.accounts`:** each account kept its own
   five-hour window and the time it was read (Claude's own allowed; the
   token's rejected, with its own reset time). Left for you: the page's
   "as of …".
4. **A bad token:** Replace token with a wrong value: it is refused with
   Claude's words and the old token stays.
   **Passed:** `sessions.updateAccount` and `sessions.addAccount` with a
   token-shaped wrong value both answered "Claude refused this token: Failed
   to authenticate. API Error: 401 OAuth access token is invalid. Nothing was
   saved."; the stored token was untouched (the secrets file unchanged) and
   no account was added. An `sk-ant-api…` value was refused before any
   request.
5. **A login folder (if you have a second login):** Add account, Login folder,
   e.g. `~/.claude-work`; run the command it shows in a terminal; Check again.
   The row shows the account's email. Use it, start a session, then switch
   back: that session's composer says "Runs on Work: its history is in …".
   The harness's user files are the work folder's while it is active.
6. **The waits:** with the lead's wakes, a room or a schedule holding for a
   limit, switching to the other account should send or start what waited at
   once.
7. **Keychain:** `security find-generic-password -s "dev-hub:$HOME/.dev-hub"
   -a sessions/account.<id>` finds the token's entry without printing it (the
   id is in `sessions.accounts`); Remove deletes it.

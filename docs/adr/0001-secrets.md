---
status: accepted by the lead 2026-11-30, for the owner to review
---

# dev-hub keeps secrets the person made, in one core store backed by the OS keychain

D6 says dev-hub "has no login screen and stores no credentials". Two tickets
need a secret anyway: a token account (LOCAL-56) runs `claude` on a token the
person made with `claude setup-token`, and the Linear feature (LOCAL-57) calls
Linear with the person's API key. So core has one small secret store.
It keeps a value under a name: in the macOS Keychain through the `security`
command, and in a `0600` file in DEV_HUB_HOME on other platforms and for
scratch homes. Only server code can read a value back; no verb, event, log
line or agent tool carries one. This is hard to reverse because every feature
that needs a secret will build on the store's interface and on where the
values lie, and because it changes a promise D6 made to other developers.

## What D6 becomes

> dev-hub has no login screen and never signs anyone in: it runs each user's
> own installed `claude`, and a login is always the person's own `claude auth
> login` in a terminal. dev-hub creates no credentials. It keeps only secrets
> the person made themselves and gave it (a `claude setup-token` token, an
> integration's API key), in the operating system's keychain where there is
> one, hands each only to the process or request that needs it, and never
> shows it again.

A login account keeps the old wording in full: dev-hub stores a directory
path.

## The store

`core/secrets.ts`, reached by server code as `ctx.secrets`:

| Call                | Does                                                                                   |
| ------------------- | -------------------------------------------------------------------------------------- |
| `set(name, value)`  | Stores or replaces the value.                                                          |
| `has(name)`         | Whether a value is stored; reads no value.                                             |
| `delete(name)`      | Removes it; no error when absent.                                                      |
| `read(name)`        | A `Secret` or null. `secret.reveal()` gives the string.                                |

- **Names** are the feature's own, lowercase letters, digits, dots, hyphens
  and underscores: `account.<id>` in sessions, a workspace's id in linear.
  Core stores `<feature>/<name>` and decides the feature itself: a context is
  handed to a feature by core (its `start` hook and `on` handlers get one
  made from the manifest's name, a verb's `run` one made from the verb's
  name, which the registry checks), so a feature never says who it is and
  reaches only its own names.
- **Values** are printable ASCII, 1 to 1024 characters, as tokens and API
  keys are; the Keychain prints anything else back as hex, and `security -i`
  takes one line of about 4 KB.
- **A `Secret` doesn't print.** Its `toString`, `toJSON` and Node inspect
  form are `[secret]`, so a value that slips into a verb's output, an event,
  an error message or a log line arrives as that word. `reveal()` is the one
  way to the string, and a lint rule or test can list its callers.
- **No verb reads a value.** Core adds none for the store. A feature's own
  verb takes the value as input once (`sessions.addAccount`'s `token`), is
  the person's alone, and answers with whether a value is set. The verb names
  the field (`secret: ["token"]`): core then refuses it to every agent caller
  (no verb can opt out, since an agent's call would leave the value in its
  transcript), leaves it out of every agent tool listing, replaces the value
  by `[secret]` in the call's output, the events it emits, its error text and
  the server's log, and the CLI takes its input on stdin only. A test fails
  for an input field named like a credential that isn't marked.
- **What the replacing covers, and what it doesn't.** The value as given and
  as the schema left it (trimmed), in every event emitted while the verb runs
  (by any context, by a verb it calls, by work it started), in its output and
  in what it throws, which is rebuilt as a message and a stack only. Not a
  value the verb re-encoded, escaped or cut up, and not what a feature writes
  later from a value it read back: there the `Secret` wrapper and the rule
  "no verb reads a value" are the guard.
- **Backends**, chosen once at start-up, behind the same four calls:
  - macOS, dev-hub's own home (`~/.dev-hub` or `~/.dev-hub-dev`): the login
    Keychain, one generic password per name, service
    `dev-hub:<data folder>` (so the daily and the
    development instance keep apart, as Claude Code keys its own entry by
    config directory). Set through `security -i` with the command on stdin
    and the value as hex, so it is never on a command line; read with
    `find-generic-password -w` (spiked: `spikes/sdk-accounts/keychain.ts`).
  - Elsewhere, and for a scratch home (any data folder but `~/.dev-hub` and
    `~/.dev-hub-dev`, as live checks use): `secrets.json` in DEV_HUB_HOME,
    mode `0600`, written whole through a temp file.
  - In memory, gone at exit: tests, `pnpm demo` and the stress scenario, and
    any hub that isn't given a backend. Only `app/server.ts` opens one of the
    other two.
  - `DEV_HUB_SECRETS=keychain|file|memory` overrides the choice (a real home
    in another place sets `keychain`).

This is what Claude Code does with its own login: the Keychain on macOS, a
`0600` `.credentials.json` on Linux, the user profile's access rules on
Windows.

## Considered options

- **A `0600` file everywhere.** The least code, the same on every platform,
  and what guild did. Rejected as the default on macOS because DEV_HUB_HOME
  is a folder people back up, sync and send when something breaks, and it
  holds the database beside it; a year-long subscription token in plain text
  there is the kind of leak nobody notices. Kept as the backend where there
  is no keychain command. If the lead wants the smallest thing, this is it:
  the interface is the same and the Keychain backend can come later, at the
  cost of moving existing values once.
- **Never stored: a reference** (the name of an environment variable, a file
  path, a command such as `op read`). D6 stays as written. Rejected as the
  only way: the person must manage the variable in whatever starts dev-hub,
  a variable in dev-hub's environment is inherited by every session's shell
  today, and pasting a key in Settings is what the Linear ticket asks for.
  It can be added later as a second kind of name without changing callers.
- **A native keychain library** (`keytar` and its successors). Rejected: D12
  allows no native dependencies.
- **Linux Secret Service or Windows Credential Manager through their own
  commands.** Not now: D6 says build for one real setup first. The backend
  seam is where they would go.

## Consequences

- **This is not protection from a session.** A session that runs shell
  commands has the person's own power (D17's stated limit): it can run the
  same `security` command, read the `0600` file, or read another process's
  environment. The spike showed any process of the same user reads the
  Keychain item without a prompt. The store guarantees dev-hub's own
  surfaces: verbs, events, logs and agent tools. Claude Code itself keeps
  `CLAUDE_CODE_OAUTH_TOKEN` out of the hooks it starts (spiked).
- On a Mac reached over SSH or with a locked Keychain, `set` and `read` can
  fail. The store reports that as an error the feature shows; it does not
  fall back to the file silently, because where a secret lies should not
  depend on the moment.
- A scratch or demo home never touches the Keychain.
- Removing dev-hub's data folder leaves Keychain items behind. Removing an
  account or an integration deletes its item; an uninstall note names the
  `dev-hub` service.
- Token accounts make dev-hub handle a claude.ai subscription credential.
  The Agent SDK docs say third parties may not "offer claude.ai login or
  rate limits for their products" without approval. A token the person made
  in their own terminal is not a login dev-hub offers, but this reading
  is not yet confirmed by Anthropic (`docs/specs/accounts.md`, section 9);
  the owner decided on 2026-11-30 not to hold token accounts back from a
  release over it.

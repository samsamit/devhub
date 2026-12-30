# MCP servers in dev-hub (T-105)

List the MCP servers Claude Code sees, per project and user-wide, with their
scope and status, turn one on or off for a project, and sign in to or out of a
remote one, and add or remove a server. Running sessions follow where Claude Code
allows; an added or removed server reaches new sessions only.

## 1. What Claude Code and the Agent SDK give (SDK 0.3.332, claude 2.1.351)

All checked in a scratch `CLAUDE_CONFIG_DIR` with a scratch git repo
(`spikes/sdk-mcp/` repeats the check by hand).

- **List**: `Query.mcpServerStatus()` answers `{ name, status, scope, source,
  config, error, tools }` with no model turn and no sign-in, on a query whose
  input never yields. Servers start `pending` and settle within seconds. Status
  is connected, failed, needs-auth, pending or disabled. `source: "sdk"` is
  dev-hub's own in-process server (`devhub`).
- **Switch**: `toggleMcpServer(name, on)` saves into `<config>/.claude.json`,
  `projects[<main repo root>].disabledMcpServers`: per project, for user-scope
  servers too, shared by a repo's worktrees. Other running CLIs keep their own
  state until toggled. Switching a server **on** connects it, so one that can't
  start makes the request throw though the choice was saved.
- **Reconnect**: `reconnectMcpServer(name)` retries a failed or signed-out
  server and refuses a disabled one.
- A status check starts the servers it lists (stdio commands run, HTTP servers
  are dialled), as `claude mcp list` does. It creates no transcript.

## 2. Model

A list comes from a **config folder** (a provider's, or Claude's own) and a
**place**: a project's folder, or user-wide. Providers on the same folder share
lists.

- **One probe per list**: a short query like the sessions' own launch (the
  provider's binary, flags and `providerEnv`, `settingSources`
  user/project/local, the library plugins for a project) but with no prompt, no
  tools, no hooks and no transcript. Unlike the commands and provider probes it
  loads the user's MCP config instead of `strictMcpConfig`. User-wide it runs in
  an empty `$DEV_HUB_HOME/mcp-probe` folder, so only user-level servers show (no
  library plugins there). It polls `mcpServerStatus()` until none is pending or
  10 s passed, then closes; it joins the host's probes, so stop closes it too.
- **In memory, on demand**: the list is cached per (config folder, place) with
  `checkedAt`. A probe runs only when a list is read with no cache, on Refresh,
  and after a change. No background polling: a probe runs servers.
- **Live sessions** on the same config folder and project (user-wide: every
  project), not stopping and not on dev-hub's tools alone (a profile session
  runs `strictMcpConfig`, so the user's servers aren't its own) get each change
  too. A session's failure is logged by its id and never fails the verb.
- Hidden everywhere: `source: "sdk"`.

## 3. Verbs (sessions)

| Verb | Risk | Who | Does |
| --- | --- | --- | --- |
| `sessions.mcpServers {providerId?, projectId?, refresh?}` | read | agents too | `{ checkedAt, servers }` from the cache; probes first on `refresh` or with no cache. Only the person may refresh: an agent gets the cache alone, `servers: null` when there is none. Scope: the project when given; user-wide reaches past any project. |
| `sessions.mcpSetEnabled {providerId?, projectId, server, enabled}` | approve | the user's alone | Toggles in a probe (which saves it), reads the list there, then toggles the matching live sessions. Judges by the list afterwards, not by the request's outcome (see section 1). |
| `sessions.mcpReconnect {providerId?, projectId?, server}` | write | the user's alone | Reconnects in the matching live sessions, then reads the list afresh. |

The default provider is used when `providerId` is left out. Enabling a server
widens what agents can do, hence approve; no write is proposable in this ticket.

Event `sessions.mcpListed { providerId, projectId|null, list }`, once per
provider that shares the folder.

**Row**: `name, scope (source, else scope), status, error, transport, target,
toolCount, removable (user|project|local|null), signIn (http|sse|null)`.
`target` is a stdio command's file name, or a URL's origin. `error` has every
args, URL, env and header value of that server's config replaced by "…" (values
under three characters excepted), is cut to 300 characters and holds one line.
Config env, headers, args and URL queries are never in an output, event or log.

## 4. UI

Settings → MCP servers (group Agents) is the user-wide list; Project settings →
MCP servers is one project's, with an on/off switch per server. Both are one
list: name, scope and status badges (words), target in muted mono, the error
line, a Reconnect button on failed and needs-auth rows, "Checked … ago" and
Refresh, and a short line saying that off is per project and what reaches
running sessions. A provider picker shows only with two or more distinct config
folders. The store is per list, fed by `sessions.mcpListed`
(`features/sessions/ui/mcp-data.ts`).

`/mcp` at the start of a message in a session, a new session or a room opens
these pages instead of going to Claude Code (whose `/mcp` is an interactive
screen; T-106): the chat's project's MCP servers in Project settings, or
Settings → MCP servers when the chat has no listed project (the lead's; while
the project list still loads, the project's page). What follows `/mcp` stays in
the box, as do images and attached context. A session's / menu lists it first
as dev-hub's own `/mcp`, in place of Claude Code's
(`features/sessions/ui/hub-commands.ts`); a room has no / menu and only the
intercept.

## 5. Slices

1. **List and switch (built)**: the probe module (`features/sessions/mcp/`), the
   three verbs, the event, both UI places.
2. **Sign in (built)**: see section 7.
3. **Add and remove (built)**: see section 8.

## 7. Sign in and out (slice 2)

The SDK's `Query` has `mcpAuthenticate(name)`, `mcpSubmitOAuthCallbackUrl(name, url)`
and `mcpClearAuth(name)` in its runtime but not its types; dev-hub's `McpQuery` adds
them as optional (the adapter). `signInAvailable` in a list is true only when the
probe's query has them; otherwise a needs-auth row shows `claude mcp login <name>`
(with `CLAUDE_CONFIG_DIR=<folder>` for a provider's own folder), then Refresh.
Claude Code keeps the token in its own keychain entry for the config folder; dev-hub
never reads it.

- **A flow** is a probe held open for at most 10 minutes (the probe's own, longer
  deadline, counted from the start), one per (config folder, server; a project's or local
  server per project): a second sign-in replaces the first, and cancel or replace aborts
  the probe even mid-request. Sign-in is refused unless the server is needs-auth or
  failed, is remote, and is not a claude.ai connector. `mcpAuthenticate` gives the
  address to open (Claude Code opens no browser); dev-hub hands it out only if it is
  `https:` or `http:` on this machine (127.0.0.1, localhost, ::1), else the flow is
  `failed` with a fixed reason and no address. The flow polls the status every 2 s.
  When the server connects, the probe closes and a fresh list is read through the
  folder's change queue (the list from the flow's start is up to 10 minutes old), the
  live sessions that still see the server down are reconnected, and then the flow is
  `done`. `requiresUserAction: false` goes the same way at once. A server that turns
  failed with an error after a needs-auth start, or a status request that throws, ends
  the flow `failed`; timing out is `expired`; stop closes open flows. Sign-out aborts a
  waiting flow for the server first. Ended flows show until the next list is read.
- **State** is in the server's row (`flow: {id, state: waiting|done|failed|expired,
  reason}`) and in `sessions.mcpListed`. 
  The reason is a fixed sentence. The address is only in `mcpSignIn`'s answer: never
  in a row, event or log.
- **Verbs** (write, the user's alone, scope as `mcpReconnect`): `mcpSignIn
  {providerId?, projectId?, server}` returns `{flowId, authUrl, done}` and refuses a
  stdio server and a claude.ai connector; `mcpSignInCallback {flowId, url}`
  (`secret: ["url"]`, for a browser on another machine; the pasted address holds the
  code) hands the address on; `mcpSignInCancel {flowId}`; `mcpSignOut {providerId?,
  projectId?, server}` runs `mcpClearAuth` in a probe and reads the list.
- **UI**: a needs-auth http or sse row has Sign in where Reconnect would sit (Reconnect is left
  off such rows, and off claude.ai connectors). The click opens a blank tab at once
  (a click's own tab isn't blocked, and `window.open` with `noopener` always returns
  null) and points it at the address when `mcpSignIn` answers; with no tab, a link
  "Open the sign-in page" shows while it waits. Waiting shows a spinner, Cancel and a
  folded paste field (a password input, cleared on submit). Failed or expired shows its
  line and "Sign in again". A connected remote server has Sign out in its row menu, confirmed in a dialog. The
  client checks the address again before the tab goes there; the fallback link is
  `noopener noreferrer`. While a sign-in waits, the row's switch and Reconnect are held. A claude.ai
  connector says to connect it in claude.ai's connector settings.
- Check by hand: `node spikes/sdk-mcp/main.ts` (it names the scratch keychain entry the
  sign-in may leave on macOS, which it never deletes).

## 8. Add and remove (slice 3)

- **Verbs** (approve, the user's alone, scope as `mcpReconnect`): `mcpAdd {providerId?,
  projectId?, scope, name, config}` and `mcpRemove {providerId?, projectId?, scope,
  name}`; scope is user, project or local (project and local need a project). `config`
  is the server's JSON as one string and a secret (`secret: ["config"]`): a stdio server
  `{type?, command, args?, env?}` or an http or sse one `{type, url (http/https),
  headers?}`, no other keys, checked in `mcp/config.ts` and sent normalised. The name is
  `[A-Za-z0-9_-]{1,64}` and may not start with `-` (it is an argument).
- **How**: the provider's own binary through core's `runPersonCommand`: `claude mcp
  add-json -s <scope> <name> -` with the JSON on standard input only (never in argv), or
  `claude mcp remove -s <scope> <name>`, in the project's folder (user-wide: the empty
  probe folder), in core's cut environment plus `CLAUDE_CONFIG_DIR` (the provider's folder, else
  dev-hub's own, always named so the command writes where dev-hub reads) and the provider's
  values (not dev-hub's whole environment), 20 s at most. A failure is a fixed sentence
  ("Claude Code didn't add acme: a server of that name may already be in that scope"):
  the CLI's own words can echo the config and are never passed on. Remove refuses a row
  the list knows to be of another scope (a plugin's, claude.ai's), checked in its turn after
  the change before it. Both refuse dev-hub's own server `devhub`.
- **After**: one at a time per config folder. The generation of every list of the folder
  (read, or being read) is raised at the start and the end, so no probe that began before
  keeps its older list. The place asked about is read afresh before the verb answers; the
  folder's other cached places are read again in the background and each is emitted when
  done (they show the old list until then, never none). Running sessions load neither
  change.
- **UI**: Add server in the list header opens a dialog (name; scope, user alone on the
  user-wide page, else local by default, project shared through `.mcp.json`; transport;
  command and arguments one per line, or the URL; env or headers as rows with password
  values). It sends the JSON built from the fields; its values are cleared when it
  closes or is cancelled; it stays open while the call runs. A value with no name, or a
  name twice, is an error under the rows, not dropped. Remove is in a removable row's menu (on the user-wide page only for user servers),
  confirmed, and runs like the row's switch (busy, other rows locked, failure in the row): "Claude Code deletes it from
  {where}; running sessions keep it until they restart."
- Check by hand: `node spikes/sdk-mcp/main.ts` also adds and removes a server.

## 6. Decisions

- Home is sessions, in a module folder: a separate feature would copy the
  provider launch and its environment scrubbing.
- The list comes from Claude Code, not from files dev-hub parses; config writes
  (slice 3) go through `claude mcp`, not an edit of `.claude.json`, which running
  CLIs write at the same time.
- Enable and disable are per project only, as in Claude Code.
- Not now: a per-session MCP panel, MCP elicitation during a turn, project
  `.mcp.json` approval prompts, per-tool policies.

Manual check against the real `claude`: `node spikes/sdk-mcp/main.ts`.

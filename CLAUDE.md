# dev-hub

The one app a developer opens to work with Claude across all their projects.
It is a rewrite of guild, the earlier project, which grew to ~127k lines in 26 days. Every
rule below exists to keep dev-hub from repeating that.

Decisions (D1–D14), principles and scope live on the planning board:
`docs/plan.html`. Read it before starting work that adds a feature, changes the
architecture or touches anything listed under "Not planned".

## Skills

Project skills (`.claude/skills/`):

- `feature-flow`: any change meant to be merged, from scope check to land.
- `add-feature`: a new folder under `features/` or a new verb.
- `backend-architecture`: code in `core/` or a feature's server side.
- `live-data-ui`: client stores, events in the browser, streaming views, lists.
- `dev-hub-ui`: any UI work, starting with the component lookup.
- `ui-check`: before calling a UI change done.
- `design-review`: when the person asks for a design or UX review of views.
- `design-exploration`: when the person asks to rethink or redesign an area:
  maps its whole flow, proposes directions on a page, builds nothing.

Vendored: `hono`, `shadcn`, `vitest`, `react-best-practices`, and
`impeccable` (its calm commands only, as `dev-hub-ui` lists). Also: `tdd`,
`codebase-design`, `diagnosing-bugs`, `domain-modeling`.

## Architecture: a small core plus features (D8)

- **Core** (`core/`): the verb registry, the event bus, storage and the
  app shell; the Agent SDK session host lives in the `sessions` feature. The
  core knows features only through what they register; it never names one.
- **Feature** (`features/<name>/`): one folder holds everything a feature has:
  server code, UI, verbs, tests and a `manifest`. Deleting the folder removes
  the feature completely. `features/hello` is the template.
- A feature imports only `core`; features talk to each other through verbs and
  core events. Lint and `tests/architecture.test.ts` enforce this.
- Secrets (ADR 0001, `core/secrets.ts`): server code keeps a secret the person
  gave through `ctx.secrets` (`set`, `has`, `delete`, `read`), which core keeps
  to the feature it handed the context to, and a verb that takes one names the
  input field in `secret`, which makes the verb the user's alone and keeps the
  value out of outputs, events, errors and logs.
- Files (`core/files.ts`, `docs/specs/files.md`): server code keeps files for
  its own items (a page's video) through `ctx.files` (`put`, `list`, `read`,
  `remove`, `removeOwner`), kept to the feature like `ctx.secrets`, at
  `$DEV_HUB_HOME/files/<feature>/<owner>/<id>` (the name kept in `hub_files`); core's `GET /api/files/:id`
  serves the images and videos among them by their random id, with ranges. A
  copy an agent reads by path (a file attached to a chat) goes through
  `ctx.files.copies` instead: a readable name in
  `$DEV_HUB_HOME/files/_copies/<feature>/<owner>/`, never checked or served.
- Every feature is installed: a workspace dependency `@dev-hub/feature-<name>`
  of `app/`, the composition root, and the web build holds every feature's UI.
  What runs is the repo's `features.json` (the default set, every name in it
  installed) with each user's own choices applied: `{ "on": [], "off": [] }`
  in DEV_HUB_HOME's `features.json`, switched in the shell's Settings
  (`hub.installedFeatures`, `hub.setFeature`, the user's alone) and applied
  at once: core's runtime (`core/runtime.ts`) starts or stops the feature
  while dev-hub runs, and the browser adds or drops its UI on the
  `hub.features` event. No setting ever asks for a restart. A feature added
  to the default later runs for everyone who hasn't turned it off. `app/`
  loads every installed manifest and core runs the enabled ones; the browser
  registers the UI of those `hub.features` lists. A feature marked `internal`
  (`hello`) is left out of Settings. Manifests register verbs, migrations and
  optional `start`/`stop` hooks (run when the feature starts or stops: at
  start-up, on a switch, and on SIGINT/SIGTERM; `start` may run again after
  `stop`), plus an optional `on` map of handlers for core events heard on the
  server while the feature runs, and optional `contributes` (ADR 0004):
  records and default entries added to another feature's customisation while
  it runs, e.g. the read-only ticket fields `pulls` provides
  (`docs/specs/provided-fields.md`), written through `tickets.provide`, which
  only the providing feature's own context (`ctx.from`) may call.
- Run it, in one of two modes with separate data (DEV_HUB_HOME and
  DEV_HUB_PORT override the defaults):
  - **Daily** (the instance you work in): `pnpm start` on
    http://localhost:5280 with data in `~/.dev-hub`. It builds the UI once and
    one server process serves API, WebSocket and UI; no file watching, so
    code changes don't touch it. Ctrl+C refuses new turns and waits for
    running ones (up to 10 minutes, listing them every 15s; sessions waiting
    for you don't hold it up); a second Ctrl+C stops at once. Sessions resume
    on the next start: with Settings → Permissions' "Resume work after a
    restart" on, those it cut off mid-turn or waiting for you go on by
    themselves (`docs/specs/restart-resume.md`). Restart it to pick up changes.
    A new browser pairs once: its pairing screen asks dev-hub to print a
    one-time link in this terminal, and opening it pairs that browser for
    good.
  - **Development** (building dev-hub): `pnpm dev` starts the API
    (`node --watch app/server.ts --dev`, port 5274) and the web dev server
    (port 5273, proxying `/api` incl. the WebSocket) with data in
    `~/.dev-hub-dev`. Every change restarts the server and stops its sessions.
  - Live checks by agents use other ports (e.g. 5470) and a scratch
    DEV_HUB_HOME, never `~/.dev-hub`. `pnpm demo` seeds one with fake
    sessions; `pnpm shots` screenshots views from it. A scratch instance
    prints its own pairing link on its stdout; pass that link to `pnpm shots`. Stop an instance you
    started by its own PID (`kill <pid>`): the daily instance runs under the
    same command line, so a `pkill` or `killall` pattern stops it too.

## Verbs: the lead can do what the user can (P4)

Every action is a **verb**: written once with a zod schema, reached by the UI,
the CLI and the lead's MCP tools alike. The UI calls verbs and nothing else.
Transports: HTTP (`GET /api/verbs`, `POST /api/verbs/:name`) and the event
WebSocket (`/api/events`) in `core/server.ts`; the `devhub` CLI (`cli/`,
`node cli/main.ts verbs | help <verb> | <verb> [json | --key value]`, server
from `DEV_HUB_URL` or `DEV_HUB_PORT`, default 5280); and its stdio MCP server
for agents, added with `claude mcp add devhub -- node <dev-hub>/cli/main.ts mcp`.
Every verb declares `risk` (read, write, approve; a test enforces it): agents
(MCP clients, dev-hub sessions) never get approve verbs. A call is the
person's only when it carries a session a paired browser opened with its own
key (ADR 0006, `docs/specs/person-credential.md`): a browser pairs once with
a one-time link dev-hub prints only to its own terminal. Every other call carries
`ctx.caller: "agent"`: in-session tools, `devhub mcp`, every `devhub` CLI
call (the person's own too) and any unpaired HTTP or WebSocket call; core refuses them
approve verbs and verbs marked `agents: false` (the user's alone), and a verb
may refuse them more (e.g. `sessions.send` to a session in a looser mode; in
auto mode only the session's own agent, its `startedBy`, a successor of it or
its room, may steer it: ADR 0002, `docs/specs/start-mode.md`). New sessions
start in the user's start mode (Settings → Permissions: default, plan or
auto), agents' included.
A verb that sets something only the person may set can declare
`proposable` (ADR 0016, `docs/specs/setting-proposals.md`): an agent then
proposes the call with `settings.propose`, and the person's approval of the
exact revision and hash shown makes it as the person; an architecture test
pins the list.
Every other verb declares its `scope` (how a call relates to projects; a test
enforces it), which keeps a session's tools to their projects. Verbs that end
work set `whileClosing` so they run during shutdown. A verb whose output an
agent mostly sent itself (a page, a ticket, a room) declares `agentReply`: the
short answer in-session tools and `devhub mcp` give instead (ids, revision,
state, deliveries), which its description states ("Agents get back …"); the
UI, the CLI, `ctx.call` and events keep the whole output. A read whose output
can be more than an agent's tool output holds may declare one too (`pages.get`
gives a long page's outline, `docs/specs/pages.md` 3.1). Every dev-hub session gets
an in-process `devhub` MCP server (`features/sessions/hub-tools.ts`) with
core's built-in `hub.openView` (right pane for agents) and, kept to its
projects: what the session's agent's tool switches leave on, per feature,
read and write apart (`core/agent-tools.ts`, Settings' Agents tab; `ctx.call`
refuses a switched-off verb; the verbs a verb calls itself aren't switched, so
one that combines other features' data asks `ctx.switchedOff(verb)` and leaves
out what the agent may not read, as the dashboard does). A built-in agent
kept narrow in code names a ceiling (`AgentRef.only`, a profile's `tools`;
the recruiter, ADR 0011) that no switch widens. The agents are the lead, each role, and
"Project sessions" for every other session (reads, pages write and settings
proposals by default,
in its own project; `docs/specs/session-tools.md`). Verbs a feature binds narrowed to one item
(`sessions.start`'s `boundVerbs` or `sessions.bind`; a ticket's sessions get
`tickets.get`, `tickets.setFields` and `tickets.comment`) come on top, outside the
switches. A user's own
`devhub` MCP server has the same name: inside a dev-hub session the host's
PreToolUse hook refuses every `mcp__devhub__*` call it answers. A feature is done
when the lead can use it: its verbs are registered and its manifest describes
them well enough for the lead to understand.

## Branch sync: the one place dev-hub moves a person's branch (ADR 0020)

`features/sync` (`docs/specs/branch-sync.md`) keeps a project's main branch in
step with its remote while the person has it on for the project. It fetches and
moves the local branch only by a checked, prepared ref transaction
(`features/sync/move.ts`); it never pushes, stashes, resets or runs a checkout
or merge in the folder. Keep any new git step of it to that rule.

## Claude Code's pieces only (P1)

dev-hub maps every concept onto a Claude Code file or feature: projects are
folders, sessions are Agent SDK sessions with their `~/.claude` transcripts,
skills and agents are their `.md` files, the library is a plugin folder. Read
and write those files directly; Claude's files stay the source of truth.
dev-hub's own data (project list, session index, tickets) goes in SQLite.

Sign-in belongs to the user's own installed `claude` (D6). dev-hub runs it
through `pathToClaudeCodeExecutable` and shows the account the SDK reports. It
has no login screen and never signs anyone in: a login is always the person's
own `claude auth login` in a terminal. dev-hub creates no credentials and
holds no Claude credential: each extra account is a **provider**
(`docs/specs/providers.md`, D22), a way to run `claude` the person set up
themselves (a binary path such as a wrapper script, a `CLAUDE_CONFIG_DIR`,
launch arguments, environment values that aren't secrets). One provider is
the default for new sessions; a session switches provider like it switches
model, only to providers on its own config folder. The only secrets dev-hub
keeps are ones the person made and gave it for an integration (an API key),
in the operating system's keychain where there is one, handed only to the
request that needs it and never shown again (ADR 0001).

## Live updates and UI (D13, D14)

- The host pushes the changed item over the WebSocket; the browser stores data
  per item and each component subscribes to its own item. guild's slow UI came
  from one big snapshot refetched on every change.
- The shell (D15, `web/src/App.tsx`) is a resizable left panel (a top area,
  then feature sidebar sections) plus a center and a right pane, one view
  each. Features plug in through `defineFeatureUi` and move views with
  `openView`, `moveView` and `closeView` (`core/client/layout.ts`, saved in
  localStorage). A long sidebar section sets `fill` (`{ weight }` to take a
  bigger share of the spare height); a feature marks another feature's items
  through `badges` (`{ on: "session", Badge }`), which that feature's outlets
  render, and shows what waits for the person on its own items in another
  feature's view through `requests` (`{ on: "session", read, subscribe,
  Request }`, `useItemRequests`; a room's chat,
  `docs/specs/room-one-chat.md` 5.4), offers the control for what its items run
  on there through `controls` (`{ on: "session", Control }`, `useItemControl`;
  a session's model and effort in its room, 5.6), and adds a tab to another feature's view
  through `tabs` (`{ on: "ticket", id, Panel, useShown }`, `openItemTab`; the
  ticket page's Pull request tab, `docs/specs/ticket-page.md`), and adds what waits only for the
  person to Needs you through `needsYou` (a kind of item with its own card:
  room proposals, candidates; `docs/specs/needs-you.md` 11). A view scrolls
  in one place (T-36): the pane frame never scrolls down and gives the view a
  box of the pane's height; the view fills it and scrolls in one element of
  its own, never one scroller inside another (`DESIGN.md` Layout, checked by
  `pnpm shots`).
- The sidebar's top area has no headers: the rows features register as
  `sidebarTop` in `order` (search, Needs you, the lead's chat, a provider
  warning) with the shell's one New button among them at 0. The button offers
  the commands marked `create` (a session, a ticket, a room): a menu, or the
  one command directly. A feature adds no "New …" row of its own. Quiet
  rows pinned at the sidebar's foot (the default provider, once there are two)
  are `sidebarFoot`.
- A tree node with `folds` is one line: what is under it has no rows (a room
  and its members, `docs/specs/room-one-chat.md` 4).
- The sidebar holds what you work on; managing things lives in Settings, one
  floating page of a fixed size with a grouped navigation
  (`web/src/shell/Settings.tsx`). A feature adds pages for managing its own
  things through `defineFeatureUi({ settings })`, and a part of the shell's
  Projects page through `settingsParts`; `openSettings(page, item?)` opens one
  from code, and a page with a draft calls `useUnsavedSettings`. Projects
  is the project list (add, edit the link, hide, remove); Project settings
  picks a project and shows its customisations plus the parts features add
  with `projectSettings`, at `projectSettingsItem(project, part?)`
  (`docs/specs/settings-projects.md`). A settings
  entry with `view` in place of `Page` closes Settings and opens that view in
  the center (the harness). Customisations stay with core's generic form (P8).
- Liquid UI (P8): what a project may shape of a feature's data or views (its
  fields, states, which parts show where and when) is a customisation the
  manifest registers as data (`core/customisation.ts`). Core's one generic
  form in Settings edits it; a feature opens it with `openCustomisation` and
  never builds a settings editor of its own.
- shadcn components live in `core/ui/components/` and enter only through
  `node core/ui/add.ts <name>`. Features import UI from `@dev-hub/core/ui`
  only, style with semantic tokens, and add custom pieces (at most 11) only
  through `core/ui/custom/inventory.json`.

## Stack (D12) and its gotchas

TypeScript on Node 24 with type stripping, `node:sqlite`, Hono, the TypeScript
Agent SDK, a React single-page app, and Vite+ (`vp`). No native dependencies:
other developers install dev-hub with one command.

- Node runs `.ts` files directly, so use only erasable syntax (no `enum`,
  `namespace` or parameter properties) and write imports with the `.ts`
  extension. This holds even where Vite+'s own guidance says `vpx` handles
  enums.
- Vite+: `vp check` formats, lints (with dev-hub's rules) and type-checks;
  `vp test` runs Vitest. Run them as `pnpm exec vp check` and
  `pnpm exec vp test run`. Docs: `node_modules/vite-plus/docs`.
- Lint and format settings live in the root `vite.config.ts`; per-package
  differences go in its `overrides`.
- A Stop gate runs `vp check` and `vp test run` and blocks finishing while
  either is red.
- Agent SDK: read the installed types (`sdk.d.ts` in
  `@anthropic-ai/claude-agent-sdk`) and ask the `claude-code-guide` agent; the
  `claude-api` skill doesn't cover the SDK. The SDK version tracks the Claude
  Code version it bundles (SDK 0.3.N bundles Claude Code 2.1.N); keep them in
  step.

## Scope and process (P2, P6, P7)

- Build layer by layer: layer 1 (sessions) is in daily use before layer 2
  (the visible harness) starts.
- Build what the board's v0 or Next lists name. When something else looks
  worth adding, propose it and wait; a feature earns its place after it has
  been missed in real use.
- Keep one plan (the board), short commit messages, and ADRs in `docs/adr/`
  only for decisions that are hard to reverse.
- guild is a read-only reference (D7): read its version of a piece, then write
  dev-hub's to fit the core and feature rules.

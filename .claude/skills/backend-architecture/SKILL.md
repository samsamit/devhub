---
name: backend-architecture
description: "Rules for dev-hub server code: imports, verbs, events, SQLite storage, Claude's files and the Agent SDK host. Use when writing or reviewing code in core/ or a feature's server side."
---

# Backend architecture

Reference. Each rule names the decision on the board (`docs/plan.html`) that
it comes from. When designing a new module or reviewing a `core/` change, also
read [guild-antipatterns.md](guild-antipatterns.md).

## Imports (D8)

- A feature imports `@dev-hub/core` (and its subpaths) and its own files.
- Core imports no feature and names none, not even in a string.
- Cross-feature work goes through a verb or a core event.

Lint enforces the first two (`dev-hub/feature-imports`,
`dev-hub/core-imports`); `tests/architecture.test.ts` checks package
dependencies and feature names in core. A lint error here means the design
needs a verb or an event; reshaping the import to slip past the rule repeats
guild.

## Verbs are the only entry point (P4)

- Every action is a `defineVerb` in a feature's `verbs/` (see `add-feature`).
- A transport (Hono route, CLI command, MCP tool) is generic: look the verb up
  in the registry, parse the input with `verb.input`, call `verb.run`, return
  the output. It adds no behaviour of its own, so every Hono route maps to a
  verb. The exceptions are core's own byte routes, which a JSON verb can't
  carry: the bundled fonts and `GET /api/files/:id`, which serves the file
  store's images and videos by id with ranges (`docs/specs/files.md`).
- For Hono's API, use the `hono` skill.

Built: the HTTP transport in `core/server.ts` (`GET /api/verbs`,
`POST /api/verbs/:name`, `GET /api/events` WebSocket). `run` gets a
`VerbContext` (`createVerbContext` in `core/context.ts`) with `db`, `emit`,
optional `projectId`, and `call(name, input)`, which runs another verb by name:
how one feature uses another (`sessions` calls `projects.list`; declare it in
`requires`). `call` is optional in the type so hand-built test contexts can
leave it out. A manifest's optional `start(ctx)` runs after migrations and
`stop()` on shutdown (`app/server.ts` handles SIGINT/SIGTERM) and both when
the user switches the feature in Settings (`core/runtime.ts`): its verbs leave
the registry before `stop` and join before `start`, and `start` may run again
after `stop` in the same process, so `stop` must leave nothing behind.
Read verbs from the registry at each call, never a copy taken at start-up. Not built yet:
the CLI and the MCP server. Add them in `core/` when the first feature needs
them.

## Events carry the changed item (D13)

- An event says what changed and carries it:
  `{ type: "sessions.message", sessionId, message }`.
- Name events `<feature>.<what happened>`, past tense or noun.
- Subscribers apply the item they receive. An event that only says "something
  changed" forces a refetch, which is guild's slow path.

The bus is `core/events.ts`, in-process (no Redis, D12): a verb publishes
with `ctx.emit(event)`, and `core/server.ts` forwards every event to the
browser over `/api/events`. The browser side is `live-data-ui`.

## Storage: `node:sqlite` (D12)

`core/storage.ts`; a verb reaches the database as `ctx.db` (a
`DatabaseSync`).

- One database through `node:sqlite`, no native dependencies:
  `${DEV_HUB_HOME ?? ~/.dev-hub}/dev-hub.db` in WAL mode; tests use
  `openDatabase(":memory:")`.
- Each feature owns its tables, prefixed with its name: `sessions_index`.
  `migrate` rejects anything else. Another feature reads them through that
  feature's verbs.
- Migrations are forward-only, listed in the manifest as
  `migrations: [{ id, sql }]` and applied in order when the feature first runs, in one
  transaction; `_migrations(feature, id, applied_at)` records them. An applied
  migration stays as written; change the schema with a new one.

## Secrets: `ctx.secrets` (ADR 0001)

`core/secrets.ts`. A secret the person made and gave dev-hub (a token, an API
key) goes nowhere else: not in SQLite, a file of the feature's, an event or a
verb's output.

- `ctx.secrets` has `set(name, value)`, `has(name)`, `delete(name)` and
  `read(name)`, all async, all able to fail (a locked Keychain): show the
  error. `read` gives a `Secret` or null; `secret.reveal()` is the string, and
  the wrapper prints as `[secret]`. Call `reveal()` where the value is used
  and keep the result in no variable that outlives the use.
- Core scopes it: in a verb's `run` it is the verb's feature's, in `start` and
  `on` the manifest's. Keep the `start` context for timers. A name is
  lowercase letters, digits, `.`, `-`, `_` (`account.<id>`); a value is
  printable ASCII. It is unset in a context from `ctx.as(...)` and in core's
  own verbs.
- The verb that takes the value names the field: `secret: ["key"]`. Core then
  refuses the verb to agents and replaces the value by `[secret]` in its
  output, the events it emits, its error text and the server's log; the CLI
  takes its input on stdin only (`devhub <verb> -`). It answers with whether a
  value is held, never the value. No verb reads one back.
- Nothing is deleted for you: the verb that removes the account or the
  integration calls `ctx.secrets.delete`.
- Tests: a registry keeps secrets in memory unless given a backend, so
  `createVerbContext({ registry, db, bus }).call(...)` and the runtime share
  one store; a context made by hand takes `secrets: memorySecrets()`. Only
  `app/server.ts` opens the Keychain or the file.

## Claude Code's files are the source of truth (P1)

- Sessions are Agent SDK sessions with `~/.claude` transcripts; skills,
  agents, rules and settings are their `.md` and `.json` files. Read and write
  those files directly.
- SQLite holds only dev-hub's own data: the project list, the session index
  (ids, paths, titles), tickets later. Keep the contents of Claude's files in
  Claude's files.
- Transcript lines are an internal format (D4): read only the stable parts
  (folder, title, time, messages) in one small reader.

## TypeScript that Node runs directly (D12)

- Erasable syntax only (`erasableSyntaxOnly` is on): a union of string
  literals or an `as const` object in place of an enum; plain modules in place
  of namespaces; explicit fields in place of constructor parameter
  properties.
- Relative imports end in `.ts`; type-only imports use `import type`
  (`verbatimModuleSyntax`).

## The Agent SDK host (D3, D6)

- The session host is the `sessions` feature's `host.ts`: one `query` per
  live session in streaming-input mode, mapped to chat items by `mapping.ts`
  (the contract is `chat.ts`), stored by `store.ts`. `query` is injected;
  tests use `fake-sdk.ts`. Its `stop` hook closes every query so no `claude`
  outlives the server. New sessions leave `permissionMode` unset, so the
  user's own `defaultMode` setting applies (as in their terminal).
- The session host owns SDK sessions: one `claude` child process each,
  started with `pathToClaudeCodeExecutable` pointing at the user's installed
  `claude`, which only core's `findClaude` (`core/claude.ts`) looks for.
  dev-hub creates no credentials (a token the person gave is in
  core's secret store, below); it shows the account from
  `initializationResult()` and clears `ANTHROPIC_API_KEY` unless the user
  chose it.
- Keep the adapter thin and accept rough edges: t3code's Claude adapter alone
  is ~14.7k lines.
- For SDK facts, read the installed types first: `sdk.d.ts` in
  `@anthropic-ai/claude-agent-sdk` (in the `sessions` feature's
  `node_modules/`). For behaviour the types leave open, ask the
  `claude-code-guide` agent. The `claude-api` skill covers the Messages
  API, not the SDK.
- SDK 0.3.N bundles Claude Code 2.1.N: bump them together.

---
name: add-feature
description: Steps to add a dev-hub feature folder or a verb. Use when creating anything under features/ or adding a verb to a feature.
---

# Add a feature or a verb

`features/hello/` is the template: the smallest feature that passes every
architecture check. Copy its shape; read its four files before you start.

Adding a verb to an existing feature: do steps 3, 4 and 6.

## 1. Confirm scope

The feature is on the board's v0 or Next list (`feature-flow`, step 1).

Done when it is listed, or the proposal is sent and you have stopped.

## 2. Create the folder

`features/<name>/`, where `<name>` is the feature's name everywhere:

- `package.json`: named `@dev-hub/feature-<name>`, `exports` pointing `.` at
  `./manifest.ts`, dependencies `@dev-hub/core` (`workspace:*`) and `zod`
  (core's version). Add other npm packages only when the feature needs them;
  workspace packages other than core stay out (the architecture test checks).
- `manifest.ts`: `export default defineFeature({ name, description, verbs })`,
  with `requires: [...]` naming other features it needs enabled and
  `migrations: [{ id, sql }]` for its `<name>_` tables
  (`backend-architecture`, Storage), and `start`/`stop` when it runs
  something (processes, timers) that must end with the server.
- `verbs/<action>.ts`: one `defineVerb` per file, exported by name.

To install it, add `"@dev-hub/feature-<name>": "workspace:*"` to
`app/package.json`'s dependencies (the architecture test checks every folder
is there) and run `pnpm install` so the workspace links the package. It then
shows in Settings, off; add `<name>` to the root `features.json` only when it
should be on by default (it then runs for every home that hasn't turned it
off). Turn it on for yourself in Settings (or add it to `"on"` in
`features.json` in your DEV_HUB_HOME and restart). A switch in Settings
applies at once, so `start` and `stop` must cope with running again in the
same process.

Done when `pnpm exec vp test run tests/architecture.test.ts` loads the new
manifest.

## 3. Write each verb for the lead

A verb is `<feature>.<action>` (e.g. `sessions.start`); the name becomes the
CLI command and the MCP tool. The lead agent decides from the text alone
whether and how to call it (P4), so write:

- `description`: what it does, when to use it, what it returns, and any side
  effect (starts a process, writes a file).
- `input` and `output`: zod schemas with `.describe()` on every property,
  saying what the value means and its units or format.
- The feature's `description`: what the feature adds, for the same reader.
  Its `summary` is one plain line, shown in Settings and as the feature's line in the lead's brief; the lead reads the whole `description` through `hub.features` when it needs it.
- `risk` (read, write, approve) and, unless agents may never call it,
  `scope`: how a call relates to projects (`{ project: "projectId" }`,
  `{ session: "id" }`, `"free"` or `"beyond"`; see `VerbScope` in
  `core/verbs.ts`). A session's tools keep calls in by it and refuse a verb
  without one. A verb only the user calls, though it approves nothing, sets
  `agents: false`.

The verb's `run` is the feature's whole public surface. Storage, events and
SDK calls live behind it; read `backend-architecture` before writing them.

Done when the architecture test's "described well enough for the lead" and
"declares its scope" checks pass.

## 4. Test at the verb seam

Use `tdd`. Tests sit in the feature folder (`<action>.test.ts`), import from
`vite-plus/test`, and call `verb.run(input, ctx)` the way
`features/hello/greet.test.ts` does: one test per behaviour, through the verb
only. Build the context with `openDatabase(":memory:")`, `migrate(db,
[manifest])` when the feature has tables, and an `emit` that records events.

Done when every behaviour from your plan has a passing test.

## 5. UI (when the feature has screens)

UI lives in `features/<name>/ui/`, built per `dev-hub-ui`, with live data per
`live-data-ui`. It calls the feature's verbs and nothing else. To appear in
the shell, `ui/index.tsx` default-exports `defineFeatureUi({ sidebar, views })`
from `@dev-hub/core/client` (types in `core/client/feature-ui.ts`):
`sidebar` sections show in the left panel by `order`; `views` are kinds the
center and right panes can show. Open one with `openView({ kind, params },
pane?)`; the shell draws each pane's header (title, move, close).
A section lists the feature's items and has no "New …" row: mark the command
that makes one with `create: { label, icon?, order? }` and the sidebar's New
button offers it. A row for the sidebar's top area (one thing reached all
day, no header) is a `sidebarTop` entry; the New button sits at order 0.
A working view that belongs with the managed things (the harness) gets a
`settings` entry with `view` in place of `Page`.
`web/src/features.ts` registers the UI while the feature runs (`hub.features`).
Listen to events with `listenToHub`.

Done when `ui-check` has run on the new screens.

## 6. Finish

- The gate is green: `pnpm exec vp check` and `pnpm exec vp test run`.
- Deleting the folder (plus its `app/package.json` dependency and any
  `features.json` entry) removes the feature: searching the repo for `features/<name>`
  and `feature-<name>` finds hits only inside the folder, those two lines and
  `pnpm-lock.yaml`.

Done when both hold.

## Not built yet

Say so plainly when a task needs one of these; adding it is a `core/` change
to propose, and `feature-flow` reviews it.

- **Routes.** A feature has sidebar rows and sections, views and settings pages
  (`defineFeatureUi`'s `sidebarTop`, `sidebar`, `views` and `settings`; a settings page is
  for managing the feature's own things, opened with `openSettings`); URLs for
  views and pages don't exist yet.
- **The CLI and MCP transports.** HTTP exists (`core/server.ts`); the CLI and
  MCP server will read the same verb list (`GET /api/verbs`).

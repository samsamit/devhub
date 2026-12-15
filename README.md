# dev-hub

The one app a developer opens to work with Claude across all their projects.

dev-hub is a local web app around your own Claude Code. It runs Claude Code
sessions through the Agent SDK, shows every project's harness (skills, agents,
rules, settings) and adds an optional **lead**: one Claude session you talk to
first, which hands work to sessions in the projects you let it see. Everything
maps onto Claude Code's own files: projects are folders, sessions are Agent SDK
sessions with their usual `~/.claude` transcripts, and skills and agents are
their `.md` files.

Every action is a **verb**: written once, it reaches the UI, the `devhub` CLI
and the agents' MCP tools alike. Agents never get the verbs that only you may
call.

## Requirements

- **Node.js 24** or newer (dev-hub runs TypeScript through Node's type
  stripping and uses `node:sqlite`).
- **pnpm 10** (the repo pins `pnpm@10.28.0`; `corepack enable` picks it up).
- **Claude Code** (`claude`) installed and signed in with `claude auth login`.
  dev-hub has no login of its own and holds no Claude credential: it runs your
  installed `claude`.
- Optional: the GitHub CLI (`gh`), signed in, for pull request state on
  tickets and sessions.

dev-hub is built and used on macOS first. It has no native dependencies.

## Install and run

```sh
pnpm install
pnpm start
```

`pnpm start` builds the UI and serves dev-hub on http://localhost:5280, with
its data in `~/.dev-hub`. The first time a browser opens it, it asks dev-hub
to print a one-time pairing link in the terminal; open that link to pair the
browser.

Other modes:

- `pnpm dev`: development mode (API on port 5274, web dev server on 5273,
  data in `~/.dev-hub-dev`), restarting on every change.
- `pnpm demo`: a scratch instance seeded with fake sessions.
- `DEV_HUB_HOME` and `DEV_HUB_PORT` override the data folder and the port.

The CLI is `node cli/main.ts` (`verbs`, `help <verb>`, `<verb> [json]`). To give
Claude Code in a terminal the same tools, add its MCP server:

```sh
claude mcp add devhub -- node /path/to/dev-hub/cli/main.ts mcp
```

## Features

Each feature is one folder under `features/`; you switch them on or off in
Settings. Projects, Sessions, Harness, Library, Settings and Scripts are on by
default; the rest start off.

- **Sessions:** start, follow and answer Claude Code sessions in any project,
  with their permission prompts, questions and transcripts.
- **Projects** and **Settings:** the folders you work in and how dev-hub
  behaves, including permission modes, providers (several `claude` set-ups)
  and which tools each agent may use.
- **Harness** and **Library:** a project's skills, agents, rules and settings
  as Claude Code sees them, plus dev-hub's own plugin-folder libraries.
- **Lead:** the session you talk to first, which hands work to project
  sessions.
- **Tickets** and **Connectors:** a board per project, local or synced from
  Linear or a custom command.
- **Workspaces:** a git worktree, or a folder your own command makes, per
  ticket.
- **Pull requests:** PR and CI state from your own `gh`, on tickets and
  sessions.
- **Rooms** and **Hiring:** a team of agents on one goal, with roles you hire
  into your library.
- **Pages:** HTML documents agents write, shown live in a pane.
- **Schedules**, **Triggers** and **Scripts:** prompts on a time rule, rules
  that act on items by themselves, and the commands dev-hub runs for you.

## Project layout

- `core/`: the verb registry, event bus, storage and app shell.
- `features/<name>/`: one feature each: server code, UI, verbs, tests and a
  manifest. `features/hello` is the template.
- `app/`: the composition root. `web/`: the browser app. `cli/`: the `devhub`
  CLI and MCP server.
- `docs/`: the planning board (`plan.html`), specs and ADRs.
- `CLAUDE.md`: the architecture rules, for people and agents alike.

## Contributing and security

See `CONTRIBUTING.md` and `SECURITY.md`.

## Licence

Apache License 2.0. See `LICENSE` and `NOTICE`.

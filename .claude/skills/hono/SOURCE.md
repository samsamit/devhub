# Source

- Repo: https://github.com/honojs/skills
- Path: `skills/hono/` only (not `hono-jsx`, not `hono-void`)
- Commit: `e54ce51f6effaeb574ebd2629e89e086e14a2db3` (main)
- Fetched: 2026-11-18
- License: MIT (repo license)

## Local changes (all in `SKILL.md`)

- Added a dev-hub note at the top of the body: Hono runs on Node 24 via `@hono/node-server`, pnpm, Cloudflare-only guidance removed or marked not applicable.
- `npm install -D @hono/cli@next` changed to `pnpm add -D @hono/cli@next`; every `npx hono ...` changed to `pnpm exec hono ...` (the CLI is a local dev dependency, so `pnpm exec` rather than `pnpm dlx`).
- `npm create hono@next` changed to `pnpm create hono@next` (including inside the upstream TODO HTML comment).
- Hono CLI notes: the Cloudflare bindings / `cf` / wrangler / `--runtime workerd` bullet and the `cloudflare:workers` Durable Objects bullet replaced with "not applicable to dev-hub" lines.
- `hono init` example changed from `--template cloudflare-workers` to `--template nodejs`.
- App constructor example: `Bindings: Env` line replaced with a comment saying Bindings are Cloudflare-only and not applicable.
- Section "Environment (Cloudflare Workers)" body (cf CLI / `cloudflare.config.ts`, wrangler, `cf-typegen`, `c.env`/`c.executionCtx` example) removed and replaced with a not-applicable note pointing to `process.env` / `env()` from `hono/adapter`.
- Testing section: comment on the mock-env example reworded (no longer labelled Cloudflare Workers).
- Adapters section: Node.js example labelled as what dev-hub uses (Node 24).

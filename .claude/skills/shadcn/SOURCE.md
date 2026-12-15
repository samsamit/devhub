# Source

- Repo: https://github.com/shadcn-ui/ui
- Path: `skills/shadcn/` (all files, structure kept)
- Commit: `968d8cb9dc42ae5d52e8fd356cf84596ec832a26` (main)
- Fetched: 2026-11-18
- License: MIT (repo license)

## Local changes

- Every `npx shadcn@latest ...` and `pnpm dlx shadcn@latest ...` invocation changed to `pnpm dlx shadcn@4.23.0 ...` (latest `shadcn` on npm at fetch time, pinned) in `SKILL.md`, `cli.md`, `customization.md`, `design-system.md`, `mcp.md`, `registry.md`, `rules/chat.md`, `rules/base-vs-radix.md`.
- `SKILL.md` frontmatter `allowed-tools` narrowed from npx/pnpm dlx/bunx `@latest` to `Bash(pnpm dlx shadcn@4.23.0 *)`.
- `SKILL.md` and `cli.md`: the "use the project's package runner (npx / pnpm dlx / bunx)" notes replaced with "dev-hub uses pnpm; run `pnpm dlx shadcn@4.23.0`".
- `design-system.md`: `npm install @fontsource-variable/...` changed to `pnpm add @fontsource-variable/...`.
- Not changed: `npx tsc ...` lines in `design-system.md`; `evals/evals.json`; `scripts/showcase-coverage.mjs`.

## Note

`SKILL.md` contains a dynamic context injection (`` !`pnpm dlx shadcn@4.23.0 info --json` ``) that Claude Code executes when the skill loads. It downloads (first time) and runs the pinned shadcn CLI.

- Removed the load-time `!`pnpm dlx shadcn info --json`` block (it ran the CLI with network on every skill load); replaced with dev-hub paths and the `core/ui/add.ts` wrapper.

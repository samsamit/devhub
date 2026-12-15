# Source

- Repo: https://github.com/vercel-labs/agent-skills
- Path: `skills/react-best-practices/` (all files)
- Commit: `1a2c79d4e6c4a2283dc2c614b6538cbe1ed5ca62` (main)
- Fetched: 2026-11-18
- License: MIT (per repo README and `SKILL.md` frontmatter; GitHub reports no detected license file)

## Local changes

Trimmed for dev-hub's Vite React SPA (no Next.js, RSC, SSR/hydration or server actions).

- Removed rule files (14): all 10 `server-*` (`server-after-nonblocking`, `server-auth-actions`, `server-cache-lru`, `server-cache-react`, `server-dedup-props`, `server-hoist-static-io`, `server-no-shared-module-state`, `server-parallel-fetching`, `server-parallel-nested-fetching`, `server-serialization`), plus `async-suspense-boundaries` (async Server Component streaming), `rendering-hydration-no-flicker`, `rendering-hydration-suppress-warning` (SSR-only), `bundle-defer-third-party` (Next root layout + `next/dynamic` `ssr:false`).
- `rules/bundle-dynamic-imports.md`: `next/dynamic` example replaced with `React.lazy` + `<Suspense>`; tag `next-dynamic` -> `react-lazy`.
- `rules/bundle-barrel-imports.md`: removed the "Next.js 13.5+ `optimizePackageImports`" correct example; "Direct imports (non-Next.js projects)" heading -> "Direct imports"; TS warning no longer recommends `optimizePackageImports`.
- `rules/bundle-analyzable-paths.md`: removed the Next.js output-file-tracing paragraph.
- `rules/rendering-script-defer-async.md`: removed the `next/script` note and example.
- `rules/_sections.md`: removed section "3. Server-Side Performance"; renumbered later sections 3-7.
- `SKILL.md`: description and body note that it is trimmed for a Vite React SPA; rule count 70 -> 56, 8 -> 7 categories; removed Server-Side category row and Quick Reference section 3 and entries for the removed rules; renumbered; `bundle-dynamic-imports` blurb now says React.lazy; "When to Apply" no longer mentions Next.js pages / server-side fetching.
- `AGENTS.md` (compiled): same removals and edits applied by hand (the upstream build script is not in this folder and was not run); section 3 removed, sections and rules renumbered, Table of Contents regenerated; added dev-hub note under the header; abstract says 7 categories; dropped the `node-lru-cache` reference. Also fixed an upstream compile glitch where 6.8's "Correct" block showed the `next/script` example (now the plain `async`/`defer` example).
- Not changed: `README.md`, `metadata.json`, `rules/_template.md` (maintainer docs; still mention Next.js and the `server-` prefix). `async-api-routes` kept (applies to Hono handlers). Minor SSR mentions in `bundle-conditional`/`bundle-preload` left as-is.

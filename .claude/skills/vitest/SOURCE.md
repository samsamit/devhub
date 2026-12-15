# Source

- Repo: https://github.com/antfu/skills
- Path: `skills/vitest/` (all files)
- Commit: `4a6bb39e7b45e26402eb215393c51ccf5df1ca4c` (main)
- Fetched: 2026-11-18
- License: MIT (repo license); content generated from vitest-dev/vitest (MIT)

## Local changes

- `SKILL.md`: added a dev-hub note at the top of the body: run tests with `vp test` (Vite+ wraps Vitest 5) instead of `vitest` / `npx vitest` / `pnpm vitest`; check `vp test --help` if a subcommand's default differs.
- `references/core-cli.md`: added a one-line dev-hub note under the title.
- `references/*.md`: 101 command-line invocations of the `vitest` binary (in shell examples, inline code, CI YAML and comments) rewritten to `vp test` (e.g. `vitest run --coverage` -> `vp test run --coverage`) in core-cli, core-config, core-test-api, features-filtering, features-concurrency, features-coverage, features-reporters, features-snapshots, features-benchmarking, features-test-tags, advanced-projects, advanced-type-testing.
- `references/features-coverage.md`: CI example `run: npm run test:coverage` -> `run: vp test run --coverage`.
- API reference (imports from `'vitest'`, config, matchers, `vi` utilities) unchanged.

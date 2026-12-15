---
name: test-filtering
description: Filter tests by name, file patterns, and tags
---

# Test Filtering

## CLI Filtering

### By File Path

```bash
# Run files containing "user"
vp test user

# Multiple patterns
vp test user auth

# Specific file
vp test src/user.test.ts

# By line number
vp test src/user.test.ts:25
```

### By Test Name

```bash
# Tests matching pattern
vp test -t "login"
vp test --testNamePattern "should.*work"

# Regex patterns
vp test -t "/user|auth/"
```

## Changed Files

```bash
# Uncommitted changes
vp test --changed

# Since specific commit
vp test --changed HEAD~1
vp test --changed abc123

# Since branch
vp test --changed origin/main
```

## Since Last Run / Last Failed (5.1)

```bash
# Tests whose loaded files have a newer mtime than the test's last run (no Git needed)
vp test run --since-last-run

# Only tests that failed last time (read from the results cache; needs `cache` enabled)
vp test run --last-failed
vp test run --last-failed -t login   # combinable with other filters
```

`--since-last-run` enables `changed`, `experimental.recordDependencies` and the `mtime` VCS provider (`experimental.vcsProvider: 'mtime'`); the first run runs everything and records the loaded files (imports, mocks, setup files, snapshots) in `dependencies.json` in `cacheDir`. It cannot see files a test never loaded (new `.env`/`__mocks__` files) or mtimes set in the past by checkouts/archives. Good fit for agents: run `vp test run --since-last-run` after each edit and a full `vp test run` before finishing. Use `--changed <ref>` when the baseline must be shared (PR vs `origin/main`, CI).

## Related Files

Run tests that import specific files:

```bash
vp test related src/utils.ts src/api.ts --run
```

Useful with lint-staged:

```js
// .lintstagedrc.js
export default {
  '*.{ts,tsx}': 'vitest related --run',
}
```

## Focus Tests (.only)

```ts
test.only('only this runs', () => {})

describe.only('only this suite', () => {
  test('runs', () => {})
})
```

In CI, `.only` throws error unless configured:

```ts
defineConfig({
  test: {
    allowOnly: true, // Allow .only in CI
  },
})
```

## Skip Tests

```ts
test.skip('skipped', () => {})

// Conditional
test.skipIf(process.env.CI)('not in CI', () => {})
test.runIf(!process.env.CI)('local only', () => {})

// Dynamic skip
test('dynamic', ({ skip }) => {
  skip(someCondition, 'reason')
})
```

## Tags

Tags must be declared in config, then applied to tests/suites and filtered with a tag expression:

```ts
// vitest.config.ts
defineConfig({
  test: {
    tags: [{ name: 'db' }, { name: 'slow' }, { name: 'flaky' }],
  },
})

// test file
test('database test', { tags: ['db'] }, () => {})
```

```bash
vp test --tagsFilter "db && !flaky"
vp test --tagsFilter "unit || e2e"
vp test --list-tags            # show defined tags
```

Full syntax, priority, and per-tag options: see [features-test-tags](features-test-tags.md).

## Include/Exclude Patterns

```ts
defineConfig({
  test: {
    // Test file patterns
    include: ['**/*.{test,spec}.{ts,tsx}'],
    
    // Exclude patterns
    exclude: [
      '**/node_modules/**',
      '**/e2e/**',
      '**/*.skip.test.ts',
    ],
    
    // Include source for in-source testing
    includeSource: ['src/**/*.ts'],

    // Scope discovery to a directory (faster than broad excludes)
    dir: './src',
  },
})
```

> v4 simplified default `exclude` to only `node_modules`/`.git`. Prefer `test.dir` to limit where tests are found; spread `configDefaults.exclude` to restore the old excludes.

## Watch Mode Filtering

In watch mode, press:
- `p` - Filter by filename pattern
- `t` - Filter by test name pattern
- `a` - Run all tests
- `f` - Run only failed tests

## Projects Filtering

Run specific project:

```bash
vp test --project unit
vp test --project integration --project e2e
```

## Environment-based Filtering

```ts
const isDev = process.env.NODE_ENV === 'development'
const isCI = process.env.CI

describe.skipIf(isCI)('local only tests', () => {})
describe.runIf(isDev)('dev tests', () => {})
```

## Combining Filters

```bash
# File pattern + test name + changed
vp test user -t "login" --changed

# Related files + run mode
vp test related src/auth.ts --run
```

## List Tests Without Running

```bash
vp test list                 # Show all test names
vp test list -t "user"       # Filter by name
vp test list --filesOnly     # Show only file paths
vp test list --json          # JSON output
```

## Key Points

- Use `-t` for test name pattern filtering
- `--changed` runs only tests affected by changes
- `--related` runs tests importing specific files
- `--since-last-run` (5.1, experimental) / `--last-failed` (5.1) select by previous run state
- Tags provide semantic test grouping
- Use `.only` for debugging, but configure CI to reject it
- Watch mode has interactive filtering

<!-- 
Source references:
- https://vitest.dev/guide/filtering.html
- https://vitest.dev/guide/cli.html
-->

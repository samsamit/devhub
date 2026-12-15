import { tmpdir } from "node:os";
import { join } from "node:path";
import { configDefaults, defineConfig } from "vite-plus";

// One config for the whole workspace. Per-package lint or fmt settings go in
// `overrides` here, not in package configs.
export default defineConfig({
  lint: {
    // Vendored skills and the planning board are not dev-hub code.
    ignorePatterns: [
      "docs/**",
      ".claude/skills/**",
      ".claude/worktrees/**",
      // guild's ticket worktrees hold copies of this repo.
      ".worktrees/**",
    ],
    options: {
      // `vp check` also type-checks (TypeScript Go via tsgolint).
      typeAware: true,
      typeCheck: true,
    },
    overrides: [
      {
        // The board document's second split is a key named `then` (T-66); nothing awaits it.
        files: ["features/tickets/**"],
        rules: { "unicorn/no-thenable": "off" },
      },
    ],
    jsPlugins: ["./lint/dev-hub.js"],
    rules: {
      "dev-hub/feature-imports": "error",
      "dev-hub/core-imports": "error",
      "dev-hub/ui-from-core": "error",
      "dev-hub/token-classes": "error",
      "dev-hub/click-needs-role": "error",
      // Node runs .ts directly: relative imports need their extension.
      "import/extensions": ["error", "always", { ignorePackages: true }],
    },
  },
  // docs/ holds the planning board, which is published as an artifact as-is;
  // the harness's settings schema is schemastore's file, kept as fetched.
  fmt: {
    ignorePatterns: [
      "docs/**",
      ".claude/skills/**",
      ".claude/worktrees/**",
      ".worktrees/**",
      "features/harness/claude-settings.schema.json",
    ],
  },
  test: {
    exclude: [...configDefaults.exclude, ".claude/worktrees/**", ".worktrees/**"],
    // Tests check dev-hub's defaults, whatever the shell running them sets. A
    // dev-hub session's shell carries its instance's settings (its data home,
    // URL, shutdown wait): tests get a scratch home instead, never that data.
    env: {
      DEV_HUB_MODEL: "",
      DEV_HUB_PERMISSION_MODE: "",
      DEV_HUB_SESSION_ID: "",
      DEV_HUB_SHUTDOWN_WAIT_MS: "",
      DEV_HUB_URL: "",
      DEV_HUB_HOME: join(tmpdir(), "dev-hub-test-home"),
    },
  },
});

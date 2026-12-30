// Demo data for design reviews and screenshots: dev-hub on a scratch home
// with five projects plus a hidden one (one with a long path), sessions in
// every state, library skills and agents, a user skill, and the lead on
// (with notes, so its Settings page has content, as the schedules give theirs).
// Claude is the fake SDK, so nothing calls Claude and nothing is billed.
//
//   pnpm demo          builds the UI, then runs this file; Ctrl+C stops
//   pnpm demo --empty  the same with nothing seeded, for empty states
//
// The server reads web/dist on each request, so a UI rebuild
// (`pnpm --filter @dev-hub/web build`) shows on reload with the same data.
//
// Settings:
//   DEV_HUB_PORT   port (default 5470)
//   DEV_HUB_HOME   data folder (default: a new folder under the OS temp dir).
//                  It must be empty or an earlier demo's, which is wiped and
//                  seeded again (stop that demo first); never ~/.dev-hub.

import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import type { FakeRun } from "@dev-hub/feature-sessions/fake-sdk";
import { sdk } from "@dev-hub/feature-sessions/fake-sdk";
import { createVerbContext, joinContext } from "@dev-hub/core";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CART_DESIGN, DUNNING_PLAN, HOSTILE_PAGE } from "./demo-pages.ts";
import { PLANNING_LOG, PLANNING_ROLES, PLANNING_ROOM } from "./demo-room.ts";
import { PR405_FILES, PR412_FILES, PR412_ROUTE_HUNK, PR412_STORE_HUNK } from "./demo-patches.ts";
import { installedNames } from "./hub.ts";
import { FAKE_LINEAR_KEYS, fail, scratchHome, seedable, startScratchHub } from "./scratch.ts";

const port = Number(process.env.DEV_HUB_PORT ?? 5470);
/** Each demo project's git remotes (mobile-app has none). */
const DEMO_REMOTES: Record<string, Record<string, string>> = {
  "billing-api": { origin: "git@github.com:acme/billing-api.git" },
  "web-storefront": { origin: "https://github.com/acme/storefront.git" },
  "infra-terraform": { origin: "git@gitlab.com:acme/infra.git" },
  "clients/northwind-traders/2026-q4-replatforming/services/inventory-reconciliation": {
    northwind: "https://github.com/northwind/inventory.git",
    fork: "https://github.com/ann-example/inventory.git",
  },
};
const empty = process.argv.includes("--empty");
const home = scratchHome("demo");
const MARKER = ".dev-hub-demo";
const state = seedable(home, MARKER);
if (typeof state === "object") fail("demo", state.refuse);
if (state === "ours") rmSync(home, { recursive: true });
const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
write(join(home, MARKER), "Seeded by `pnpm demo`; the next run wipes this folder.\n");
// The user's choices: every installed feature on but the template, so the
// lead (off by default) runs.
const on = installedNames().filter((name) => name !== "hello");
write(join(home, "features.json"), `${JSON.stringify({ on, off: [] })}\n`);

const md = (path: string, name: string, description: string) =>
  write(path, `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`);
if (!empty) {
  // The library, in Claude Code's plugin format, and a skill of the user's own.
  const lib = join(home, "library");
  md(join(lib, "skills", "review-pr", "SKILL.md"), "review-pr", "Reviews a diff for bugs.");
  md(join(lib, "skills", "release-notes", "SKILL.md"), "release-notes", "Writes release notes.");
  md(join(lib, "agents", "test-writer.md"), "test-writer", "Writes focused unit tests.");
  md(join(lib, "agents", "migration-planner.md"), "migration-planner", "Plans DB migrations.");
  for (const [name, description] of PLANNING_ROLES) {
    md(join(lib, "agents", `${name}.md`), name, description);
  }
  md(join(home, "claude", "skills", "standup", "SKILL.md"), "standup", "Drafts a standup note.");
}

const { hub, pairing, fake, linear, github, branches, call, shutdown } = await startScratchHub(
  "demo",
  home,
  port,
);
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
if (empty) {
  console.log(`dev-hub demo (empty) on http://localhost:${port}\n  data: ${home}\n  Ctrl+C stops`);
} else {
  await seed();
}
// A browser (or `pnpm shots <link>`) pairs with the link this prints (ADR 0006).
pairing.showLink();

/** A repo whose main has local commits, one in conflict with what its remote got since. */
function seedConflict(folder: string, remote: string) {
  const as = ["-c", "user.name=Demo", "-c", "user.email=demo@example.com"];
  const git = (...args: string[]) => execFileSync("git", ["-C", folder, ...as, ...args]);
  const commit = (message: string, files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) write(join(folder, path), text);
    git("add", ".");
    git("commit", "-q", "-m", message);
  };
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  // The remote keeps its name and URL; git reads the folder in its place.
  git("config", `url.${remote}.insteadOf`, DEMO_REMOTES["infra-terraform"]!.origin!);
  commit("First commit", { "network.tf": 'cidr = "10.0.0.0/16"\n', "db.tf": "size = 2\n" });
  git("switch", "-q", "-c", "theirs");
  commit("Bigger database", { "db.tf": "size = 8\n" });
  commit("Second network", { "network-b.tf": 'cidr = "10.1.0.0/16"\n' });
  git("push", "-q", "origin", "theirs:main");
  git("switch", "-q", "main");
  commit("Note on the plan", { "PLAN.md": "Resize on Sunday.\n" });
  commit("Database for the launch", { "db.tf": "size = 4\n" });
  git("branch", "-q", "-D", "theirs");
}

async function seed() {
  // --- Projects -------------------------------------------------------------------

  const LONG = "clients/northwind-traders/2026-q4-replatforming/services/inventory-reconciliation";
  const projects: Record<string, string> = {};
  for (const name of [
    "billing-api",
    "web-storefront",
    "mobile-app",
    "infra-terraform",
    LONG,
    "old-auth-spike",
  ]) {
    const folder = join(home, "projects", name);
    write(join(folder, "README.md"), `# ${name.split("/").at(-1)}\n`);
    if (name === "billing-api") {
      write(
        join(folder, "src", "routes", "invoices.ts"),
        "// POST /invoices\nexport async function createInvoice(req) {\n" +
          "  const invoice = await db.insert(req.body);\n  return invoice;\n}\n",
      );
    }
    // Git remotes, one of each case the pulls feature reads (pr-state.md 3); mobile-app has none.
    const remotes = DEMO_REMOTES[name];
    if (remotes) {
      execFileSync("git", ["-C", folder, "init", "-q", "-b", "main"]);
      for (const [remote, url] of Object.entries(remotes)) {
        execFileSync("git", ["-C", folder, "remote", "add", remote, url]);
      }
    }
    // billing-api gives each ticket a git worktree (workspaces): it needs a first commit.
    if (name === "billing-api" && installedNames().includes("workspaces")) {
      write(join(folder, ".gitignore"), ".claude/worktrees/\n");
      const as = ["-c", "user.name=Demo", "-c", "user.email=demo@example.com"];
      execFileSync("git", ["-C", folder, "add", "."]);
      execFileSync("git", ["-C", folder, ...as, "commit", "-q", "-m", "First commit"]);
    }
    // Before the first project is added, when pulls first asks for its PRs.
    if (name === "billing-api" && github) {
      seedGitHub(github, installedNames().includes("workspaces") ? commitPr412(folder) : undefined);
    }
    const hidden = name === "old-auth-spike";
    const { project } = (await call("projects.add", { path: folder, hidden })) as {
      project: { id: string };
    };
    projects[name] = project.id;
  }
  // billing-api's tickets each get a git worktree (workspaces.md), so its ticket sessions run
  // in their own folder and the ticket shows its Workspace and Branch.
  if (installedNames().includes("workspaces")) {
    await call("workspaces.setSetting", { projectId: projects["billing-api"], kind: "worktree" });
    // web-storefront's tickets each get a stack of their own from a custom command, which says
    // in its status what the stack serves (workspace-app.md): the app chip on its tickets.
    const stack = join(home, "bin", "acme-stack");
    write(
      stack,
      [
        "#!/bin/sh",
        "# A demo workspace command: a folder per ticket; the app state is a file beside it.",
        'read input; key=$(printf "%s" "$input" | sed -n \'s/.*"key":"\\([^"]*\\)".*/\\1/p\')',
        'dir="$PWD/.stacks/$key"',
        'case "$1" in',
        '  create) mkdir -p "$dir"; printf \'{"path":"%s"}\\n\' "$dir" ;;',
        '  status) [ -d "$dir" ] || { echo \'{"status":"missing"}\'; exit 0; }',
        '    app=$(cat "$dir.app" 2>/dev/null || echo null)',
        '    printf \'{"status":"ok","app":%s}\\n\' "$app" ;;',
        '  remove) rm -rf "$dir" "$dir.app"; echo \'{}\' ;;',
        "esac",
      ].join("\n"),
    );
    chmodSync(stack, 0o755);
    await call("workspaces.setSetting", {
      projectId: projects["web-storefront"],
      kind: "custom",
      custom: [stack],
    });
  }
  // infra-terraform's main branch is kept in sync (branch-sync.md): its remote has a commit that
  // conflicts with a local one, which waits in Needs you.
  if (installedNames().includes("sync")) {
    const project = { projectId: projects["infra-terraform"] };
    seedConflict(join(home, "projects", "infra-terraform"), join(home, "remotes", "infra.git"));
    await call("sync.setSetting", { ...project, on: true });
    await call("sync.now", project);
  }
  // billing-api's personal library: an agent for this project only, and a
  // skill named like the library's, both loaded (personal:review-pr).
  for (const [kind, name, description] of [
    ["agent", "invoice-expert", "Knows billing-api's invoice model and its edge cases."],
    ["skill", "review-pr", "Reviews a billing-api diff against its money-handling rules."],
  ] as const) {
    await call("harness.create", {
      projectId: projects["billing-api"],
      kind,
      scope: "personal",
      name,
      content: `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`,
    });
  }
  // billing-api's harness: skills, an agent and rules with real-length
  // descriptions, plus settings in every file, for the harness views.
  const billing = join(home, "projects", "billing-api");
  md(
    join(billing, ".claude", "skills", "deploy", "SKILL.md"),
    "deploy",
    "Deploys billing-api to staging or production. Use when the person asks to ship, " +
      "release or roll back, or when a merged PR needs to reach staging; checks the " +
      "migrations and the feature flags first.",
  );
  write(
    join(billing, ".claude", "skills", "invoice-fixtures", "SKILL.md"),
    [
      "---",
      "name: invoice-fixtures",
      "description: Builds invoice test fixtures from anonymised production shapes. Use when a test needs a realistic invoice, credit note or dunning run.",
      "allowed-tools:",
      "  - Read",
      "  - Bash(pnpm test *)",
      "---",
      "",
      "# Invoice fixtures",
      "",
      "Build fixtures with `makeInvoice()` from `test/fixtures.ts`. Never copy a real",
      "customer's data; take the *shape* only.",
      "",
      "## Steps",
      "",
      "1. Find the closest existing fixture.",
      "2. Copy it and change only what the test is about.",
      "3. Run `pnpm test invoices` and check it passes.",
      "",
      "| Kind | Helper |",
      "| --- | --- |",
      "| Invoice | `makeInvoice()` |",
      "| Credit note | `makeCreditNote()` |",
      "",
    ].join("\n"),
  );
  write(
    join(billing, ".claude", "agents", "ledger-auditor.md"),
    [
      "---",
      "name: ledger-auditor",
      "description: Audits ledger entries against the payment provider's settlement reports and lists every mismatch with its invoice, amount and likely cause.",
      "tools: Read, Grep, Glob",
      "model: sonnet",
      "---",
      "",
      "You audit the ledger. Compare each settlement line with `ledger_entries` and report",
      "mismatches as a table: invoice, expected, booked, cause.",
      "",
    ].join("\n"),
  );
  write(
    join(billing, "CLAUDE.md"),
    [
      "# billing-api",
      "",
      "Invoices, payments and the ledger for every storefront. Money is stored in minor",
      "units (`amount_cents`), never floats.",
      "",
      "## Commands",
      "",
      "- `pnpm dev` starts the API on port 4010.",
      "- `pnpm test` runs the suite; `pnpm test:e2e` needs Docker.",
      "",
      "## Rules",
      "",
      "- Every migration is reversible.",
      "- Never log a card number or an IBAN, not even masked.",
      "",
    ].join("\n"),
  );
  write(
    join(billing, ".claude", "rules", "money-handling.md"),
    "# Money handling\n\nRound only at the edge, with banker's rounding. Currency codes are ISO 4217.\n",
  );
  write(
    join(billing, ".claude", "settings.json"),
    `${JSON.stringify(
      {
        model: "claude-sonnet-5-5",
        permissions: {
          defaultMode: "acceptEdits",
          allow: [
            "Bash(pnpm test *)",
            "Bash(pnpm lint)",
            "Read(./docs/**)",
            "WebFetch(domain:docs.stripe.com)",
          ],
          deny: ["Read(./.env)", "Read(./secrets/**)", "Bash(git push *)"],
          additionalDirectories: ["../shared-billing-schemas/contracts/v3/invoices"],
        },
        env: { STRIPE_API_VERSION: "2026-10-01", BILLING_REGION: "eu-north-1" },
        hooks: {
          PostToolUse: [
            {
              matcher: "Edit|Write",
              hooks: [
                { type: "command", command: 'pnpm exec prettier --write "$CLAUDE_FILE_PATHS"' },
              ],
            },
          ],
        },
        includeCoAuthoredBy: false,
        enabledMcpjsonServers: ["linear"],
      },
      null,
      2,
    )}\n`,
  );
  write(
    join(billing, ".claude", "settings.local.json"),
    `${JSON.stringify({ permissions: { allow: ["Bash(docker compose up -d postgres)"] }, model: "claude-opus-5-5" }, null, 2)}\n`,
  );
  write(
    join(home, "claude", "settings.json"),
    `${JSON.stringify({ model: "claude-sonnet-5-5", cleanupPeriodDays: 30, alwaysThinkingEnabled: true, enabledPlugins: { "commit-commands@claude-plugins-official": true }, permissions: { allow: ["Bash(git status)", "Bash(git diff *)"] } }, null, 2)}\n`,
  );

  // --- Sessions -------------------------------------------------------------------

  let claudeIds = 0;
  /** A turn's result with running totals, so sessions and rooms show a cost (T-102). */
  function demoResult(uuid = "result-1") {
    let n = 0;
    for (let i = 0; i < uuid.length; i++) n += uuid.charCodeAt(i);
    const input = 40 + (n % 60);
    const output = 4_000 + ((n * 37) % 20_000);
    const read = 300_000 + ((n * 911) % 2_000_000);
    const write = 60_000 + ((n * 131) % 200_000);
    // List price of an Opus 5.5 call: $4 in, $20 out, $0.20 cache reads, $8 1h writes per 1M.
    const costUSD = (4 * input + 20 * output + 0.2 * read + 8 * write) / 1e6;
    return sdk.result(uuid, false, {
      "claude-opus-5-5": {
        inputTokens: input,
        outputTokens: output,
        cacheReadInputTokens: read,
        cacheCreationInputTokens: write,
        cacheCreationEphemeral1hInputTokens: write,
        costUSD,
      },
    });
  }
  /** The fake run behind the next session dev-hub starts. */
  async function nextRun(start: () => Promise<unknown>): Promise<FakeRun> {
    const before = fake.runs.length;
    await start();
    for (let waited = 0; fake.runs.length === before; waited += 10) {
      if (waited > 5000) fail("demo", "a session didn't start within 5 s");
      await new Promise((r) => setTimeout(r, 10));
    }
    const run = fake.runs.at(-1)!;
    run.contextUsage = {
      totalTokens: 20_000 + ((claudeIds * 23_000) % 120_000),
      maxTokens: 200_000,
    };
    run.push(sdk.init(`demo-${++claudeIds}`));
    return run;
  }
  const session = (project: string, prompt: string) =>
    nextRun(() => call("sessions.start", { projectId: projects[project], prompt }));
  const say = (run: FakeRun, id: string, text: string) =>
    run.push(sdk.assistant(id, [sdk.text(text)]));
  const tool = (run: FakeRun, id: string, name: string, input: Record<string, unknown>) =>
    run.push(sdk.assistant(`${id}-call`, [sdk.toolUse(id, name, input)]));

  let fallbackOrder: string[] = [];
  // --- Two more Claude providers (docs/specs/providers.md): a wrapper script on Claude's
  // own folder (sessions can switch to it), and a login folder of its own. The fake SDK
  // signs both in; nothing runs the script.
  {
    const wrapper = join(home, "bin", "claude-personal");
    // Usage readings (LOCAL-67), as each provider's start-up check reads them: Claude's own
    // near its weekly limit with a weekly Opus window, Personal at its five-hour limit with
    // a weekly window that has reset since, and Work never read.
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    const HOUR = 3_600_000;
    fake.settings.usage = (options) => {
      if (options.env?.CLAUDE_CONFIG_DIR?.includes("claude-work")) return undefined;
      const rate_limits =
        options.pathToClaudeCodeExecutable === wrapper
          ? {
              five_hour: { utilization: 100, resets_at: at(0.8 * HOUR) },
              seven_day: { utilization: 64, resets_at: at(-HOUR) },
            }
          : {
              five_hour: { utilization: 42, resets_at: at(2.25 * HOUR) },
              seven_day: { utilization: 83, resets_at: at(52 * HOUR) },
              seven_day_opus: { utilization: 30, resets_at: at(52 * HOUR) },
            };
      return { rate_limits_available: true, rate_limits };
    };
    await call("sessions.providers", { refresh: true, id: "own" });
    write(wrapper, '#!/bin/sh\n# export CLAUDE_CODE_OAUTH_TOKEN=…\nexec claude "$@"\n');
    chmodSync(wrapper, 0o755);
    const personal = (await call("sessions.addProvider", {
      name: "Personal",
      color: "info",
      binary: wrapper,
    })) as { provider: { id: string } };
    const work = (await call("sessions.addProvider", {
      name: "Work",
      color: "success",
      directory: join(home, "claude-work"),
    })) as { provider: { id: string } };
    fallbackOrder = [personal.provider.id, work.provider.id];
  }

  // --- MCP servers (docs/specs/mcp-servers.md): what the fake Claude Code lists, with a
  // switched-off one in billing-api. Names are made up.
  fake.mcp.servers = [
    {
      name: "acme-docs",
      source: "user",
      scope: "user",
      config: { type: "stdio", command: "/usr/local/bin/acme-docs-mcp", args: ["--stdio"] },
      tools: ["search", "read_page", "list_spaces"].map((name) => ({ name })),
    },
    {
      name: "acme-tracker",
      source: "user",
      scope: "user",
      status: "needs-auth",
      config: { type: "http", url: "https://mcp.acme-tracker.example/v1" },
    },
    {
      name: "acme-connector",
      source: "claudeai",
      scope: "claudeai",
      status: "needs-auth",
      config: { type: "claudeai-proxy", url: "https://mcp.acme-connector.example/v1", id: "c1" },
    },
    {
      name: "acme-metrics",
      source: "local",
      scope: "local",
      status: "failed",
      error: "Connection closed before the server answered: spawn acme-metrics-mcp ENOENT",
      config: { type: "stdio", command: "acme-metrics-mcp" },
    },
    {
      name: "acme-staging",
      source: "project",
      scope: "project",
      config: { type: "sse", url: "https://staging.acme.example/sse" },
      tools: [{ name: "deploy_preview" }],
    },
    {
      name: "acme-reviewer",
      source: "plugin",
      scope: "dynamic",
      config: { type: "stdio", command: "node", args: ["reviewer.js"] },
      tools: [{ name: "review_diff" }, { name: "explain_diff" }],
    },
  ];
  // Keyed by the real path: the project list holds it (/tmp is a link on macOS).
  fake.mcp.disabled.set(
    realpathSync(join(home, "projects", "billing-api")),
    new Set(["acme-staging"]),
  );

  // Waiting on a permission: an edit with a diff.
  let run = await session("billing-api", "Add idempotency keys to POST /invoices");
  say(
    run,
    "b1",
    "For T-1: the handler in src/routes/invoices.ts:2 creates an invoice on every retry. " +
      "I'll key it on a header, as docs/plans/idempotency.md says.",
  );
  tool(run, "b-read", "Read", { file_path: "src/routes/invoices.ts" });
  run.push(sdk.toolResult("b-read", "export async function createInvoice(req) { … }"));
  void run.ask("Edit", {
    file_path: "src/routes/invoices.ts",
    old_string:
      "export async function createInvoice(req) {\n  const invoice = await db.insert(req.body);",
    new_string:
      'export async function createInvoice(req) {\n  const key = req.header("Idempotency-Key");\n' +
      "  const seen = key && (await db.findByKey(key));\n  if (seen) return seen;\n" +
      "  const invoice = await db.insert({ ...req.body, key });",
  });

  // Running: text streaming in, a command still running.
  run = await session("web-storefront", "Why does the cart badge lag after checkout?");
  say(run, "w1", "The badge reads the cart from a query that refetches only on focus.");
  tool(run, "w-test", "Bash", { command: "pnpm test cart", description: "Run the cart tests" });
  run.push(sdk.streamStart("w2"));
  run.push(sdk.blockStart(0, "text"));
  run.push(sdk.delta(0, "While the tests run: checkout invalidates `orders` but not `cart`, so "));

  // Done, with a subagent; on a branch with an approved PR (pulls).
  run = await session("web-storefront", "Upgrade React Router to v7");
  branches.set(`demo-${claudeIds}`, "react-router-v7");
  tool(run, "w-agent", "Agent", { description: "Find route loaders", prompt: "List every loader" });
  run.push(sdk.userText("List every route loader and its file", "w-agent"));
  run.push(
    sdk.assistant("w-sub", [sdk.text("Found 14 loaders in src/routes.")], {
      parent: "w-agent",
      agentId: "agent-1",
    }),
  );
  run.push(sdk.toolResult("w-agent", "14 loaders in src/routes"));
  say(run, "w3", "Upgraded to v7. All 14 loaders moved to the new `loader` export; tests pass.");
  run.push(demoResult("w-done"));

  // Running, with Claude Code's own summaries: tool calls folded under a
  // sentence (one batch with a failed call), and two subagents at work, one
  // with a written progress summary, one saying only what its last call does.
  run = await session("billing-api", "Audit the dunning job for double charges");
  // PR numbers in plain text (T-124): PR #330 and the known #412 and #405 are chips; #330 and #1 stay text.
  say(
    run,
    "d1",
    "I'll read the job and its tests first. PR #412 and #405 touch it; PR #330 changed it, " +
      "but #330 and #1 in the old notes are something else.",
  );
  tool(run, "d-read1", "Read", { file_path: "src/jobs/dunning.ts" });
  tool(run, "d-read2", "Read", { file_path: "src/jobs/dunning.test.ts" });
  tool(run, "d-grep", "Grep", { pattern: "chargeInvoice", path: "src" });
  run.push(sdk.toolResult("d-read1", "export async function runDunning() { … }"));
  run.push(sdk.toolResult("d-read2", 'describe("dunning", () => { … })'));
  run.push(sdk.toolResult("d-grep", "src/jobs/dunning.ts\nsrc/routes/invoices.ts"));
  say(run, "d2", "The job retries without a key. Running its tests before I change anything.");
  run.push(
    sdk.toolUseSummary(
      "Read the dunning job and its tests, and found where invoices are charged",
      ["d-read1", "d-read2", "d-grep"],
      "d-sum1",
    ),
  );
  tool(run, "d-test", "Bash", {
    command: "pnpm test dunning",
    description: "Run the dunning tests",
  });
  tool(run, "d-lint", "Bash", { command: "pnpm lint src/jobs", description: "Lint the jobs" });
  run.push(sdk.toolResult("d-test", "2 failed, 11 passed", { isError: true }));
  run.push(sdk.toolResult("d-lint", "No problems"));
  say(run, "d3", "Two tests fail on retries. Two subagents will trace the charges and the ledger.");
  run.push(
    sdk.toolUseSummary("Ran the dunning tests and the linter", ["d-test", "d-lint"], "d-sum2"),
  );
  tool(run, "d-agent1", "Agent", {
    description: "Trace retried charges",
    subagent_type: "Explore",
    prompt: "Find every path that calls chargeInvoice more than once for one invoice.",
  });
  tool(run, "d-agent2", "Agent", {
    description: "Compare ledger with settlements",
    subagent_type: "ledger-auditor",
    prompt: "Compare November's ledger entries with the provider's settlement report.",
  });
  run.push(sdk.taskStarted("agent-d1", "d-agent1", false));
  run.push(sdk.taskStarted("agent-d2", "d-agent2", false));
  run.push(
    sdk.taskProgress("agent-d1", "d-agent1", {
      description: "Searching for chargeInvoice in src",
      lastToolName: "Grep",
      usage: { total_tokens: 48_200, tool_uses: 14, duration_ms: 95_000 },
    }),
  );
  run.push(
    sdk.taskProgress("agent-d1", "d-agent1", {
      description: "Tracing the retry path from the dunning job into the payment client",
      summary: "Tracing the retry path from the dunning job into the payment client",
      usage: { total_tokens: 51_900, tool_uses: 14, duration_ms: 121_000 },
    }),
  );
  run.push(
    sdk.taskProgress("agent-d2", "d-agent2", {
      description: "Reading reports/settlement-2026-11.csv",
      lastToolName: "Read",
      usage: { total_tokens: 12_400, tool_uses: 3, duration_ms: 18_000 },
    }),
  );

  // Error: Claude Code exited mid-turn.
  run = await session("mobile-app", "Fix the flaky login E2E test on Android");
  say(run, "m1", "I'll start by running the login suite three times to catch the flake.");
  tool(run, "m-test", "Bash", { command: "pnpm e2e login --repeat 3" });
  run.fail(new Error("API Error: 529 Overloaded. Try again in a few minutes."));

  // Waiting on a question.
  run = await session("infra-terraform", "Plan the move of staging to eu-north-1");
  say(run, "i1", "Before I write the plan I need one decision from you.");
  void run.ask("AskUserQuestion", {
    questions: [
      {
        // A heading line, then Markdown context with links (T-114, docs/specs/questions.md).
        question:
          "Move the staging database with the cluster, or keep it in eu-west-1?\n\n" +
          "The cluster plan in `stacks/staging/main.tf` moves every node to eu-north-1. " +
          "The database is the one piece that needs a **write freeze** to move; left " +
          "behind, every query crosses regions. See the [region guide](https://example.com/acme/regions).",
        header: "Database",
        multiSelect: false,
        options: [
          {
            label: "Move it",
            description: "One region, a **short write freeze** (about 20 minutes)",
          },
          {
            label: "Keep it",
            description: "No freeze; adds [cross-region latency](https://example.com/acme/latency)",
          },
        ],
      },
    ],
  });

  // Waiting on a subagent's request: it shows once in the Needs you deck, under the subagent.
  run = await session("mobile-app", "Find why the release build is 40 MB larger");
  say(run, "s1", "I'll have a subagent measure each bundle while I read the build config.");
  tool(run, "s-agent", "Agent", {
    description: "Measure the bundles",
    subagent_type: "Explore",
    prompt: "Report the size of every bundle in the release build",
  });
  run.push(sdk.userText("Report the size of every bundle in the release build", "s-agent"));
  run.push(
    sdk.assistant("s-sub", [sdk.text("I need a release build to measure.")], {
      parent: "s-agent",
      agentId: "agent-2",
    }),
  );
  await new Promise((r) => setTimeout(r, 20));
  void run.ask(
    "Bash",
    {
      command: "pnpm build --release && du -sh dist/*",
      description: "Build the release and list bundle sizes",
    },
    { agentID: "agent-2" },
  );

  // Waiting on two questions at once, one with several answers.
  run = await session("web-storefront", "Add a newsletter sign-up to the footer");
  say(run, "n1", "Two choices decide the form before I build it.");
  void run.ask("AskUserQuestion", {
    questions: [
      {
        question: "Which fields does the sign-up form collect?",
        header: "Fields",
        multiSelect: true,
        options: [
          { label: "Email", description: "Required to subscribe" },
          { label: "First name", description: "For the greeting line" },
          { label: "Country", description: "To pick the language" },
        ],
      },
      {
        question: "Confirm the address with a second email?",
        header: "Opt-in",
        multiSelect: false,
        options: [
          { label: "Double opt-in", description: "A confirmation link first" },
          { label: "Single opt-in", description: "Subscribed at once" },
        ],
      },
    ],
  });

  // Done.
  run = await session(LONG, "Reconcile duplicate SKUs from the nightly import");
  say(run, "l1", "Found 37 duplicate SKUs from two suppliers. The merge script is ready to run.");
  run.push(demoResult("l-done"));
  run = await session("old-auth-spike", "Try passkeys for sign-in");
  run.push(demoResult("o-done"));

  if (installedNames().includes("tickets")) await seedTickets();
  if (installedNames().includes("pages")) await seedPages();
  if (installedNames().includes("schedules")) await seedSchedules();
  if (installedNames().includes("triggers") && installedNames().includes("tickets")) {
    await seedTriggers();
  }
  if (linear && installedNames().includes("tickets")) await seedLinear(linear);
  if (linear && installedNames().includes("tickets")) await seedCustom();
  if (linear && installedNames().includes("tickets")) await seedEnrichment();

  // --- The lead -------------------------------------------------------------------

  await call("lead.setVisible", {
    projectIds: [projects["billing-api"], projects["web-storefront"], projects["mobile-app"]],
  });
  // Its notes, for the lead's page in Settings (`pnpm shots <url> <folder> settings:lead`).
  await call("lead.setNotes", {
    text:
      "- Prefers small PRs, one concern each.\n" +
      "- Ask before starting more than two sessions at once.\n",
  });
  // Notes per project (T-40), for Project settings → Lead notes and the lead's index.
  await call("lead.setProjectNotes", {
    projectId: projects["billing-api"],
    text:
      "## Conventions\n\n- PRs go to `develop`; release branches are cut on Thursdays.\n\n" +
      "## In flight\n\n- 2026-12-09: idempotency keys; plan in docs/plans/idempotency.md.\n",
  });
  await call("lead.setProjectNotes", {
    projectId: projects["mobile-app"],
    text: "- The flaky checkout test is known; don't retry it more than twice.\n",
  });
  run = await nextRun(() => call("lead.start", { prompt: "What needs me this morning?" }));
  say(
    run,
    "lead1",
    "Morning. billing-api is waiting on your approval for an edit; mobile-app hit an API error.",
  );
  if (installedNames().includes("hiring")) await seedHiring(run);
  if (installedNames().includes("settings")) await seedProposals(run);
  if (installedNames().includes("pulls")) await seedPrProposal(run);
  await seedMentions(run);
  run.push(demoResult("lead-done"));
  if (installedNames().includes("rooms")) await seedPlanningRoom();

  /**
   * The long planning room (T-39, docs/specs/room-view.md): the lead created it with
   * its crew, and every member posts with its own bound rooms_post. Then the
   * person loosens edge-cases (the critic's question to it isn't delivered) and a
   * low loop guard pauses the room with the investigator's last note waiting.
   */
  async function seedPlanningRoom() {
    const asAgent = createVerbContext(hub).as!("agent").call!;
    const projectId = projects["billing-api"]!;
    const before = fake.runs.length;
    const { room: opened } = (await asAgent("rooms.create", { projectId, ...PLANNING_ROOM })) as {
      room: { id: string; members: { name: string; sessionId: string }[] };
    };
    const room = opened;
    // The room's own lead and its four members.
    for (let waited = 0; fake.runs.length < before + 5; waited += 10) {
      if (waited > 5000) fail("demo", "the planning room's members didn't start within 5 s");
      await new Promise((r) => setTimeout(r, 10));
    }
    const runOf = new Map<string, FakeRun>();
    for (const m of opened.members) {
      const memberRun = fake.runs.findLast(
        (r) => r.options.env?.DEV_HUB_SESSION_ID === m.sessionId,
      );
      if (memberRun) {
        memberRun.push(sdk.init(`demo-${++claudeIds}`));
        runOf.set(m.name, memberRun);
      }
    }
    const clients = new Map<string, Client>();
    const post = async (
      from: string,
      to: string,
      text: string,
      replyTo?: number,
      attach = false,
    ) => {
      if (from === "user") {
        const carried = attach
          ? {
              attachments: [
                {
                  name: "approvals-mockup.png",
                  mediaType: "image/png",
                  data: Buffer.from(demoPng(320, 200)).toString("base64"),
                },
              ],
              files: [
                {
                  name: "acme-approval-rules.md",
                  data: Buffer.from("# Approval rules\n\n- Over 10 000: two approvers\n").toString(
                    "base64",
                  ),
                },
              ],
            }
          : {};
        await call("rooms.post", { projectId, roomId: room.id, to, text, ...carried });
        return;
      }
      let client = clients.get(from);
      if (!client) {
        const memberRun = runOf.get(from)!;
        for (let waited = 0; !memberRun.mcpServers.devhub; waited += 10) {
          if (waited > 5000) fail("demo", `${from} has no dev-hub tools`);
          await new Promise((r) => setTimeout(r, 10));
        }
        const server = memberRun.mcpServers.devhub as McpSdkServerConfigWithInstance;
        client = new Client({ name: "demo", version: "1" });
        const [a, b] = InMemoryTransport.createLinkedPair();
        await Promise.all([server.instance.connect(a), client.connect(b)]);
        clients.set(from, client);
      }
      // Every member's tool, the room lead's too, already knows the room.
      const out = await client.callTool({
        name: "rooms_post",
        arguments: { to, text, ...(replyTo ? { replyTo } : {}) },
      });
      if (out.isError) fail("demo", `${from} couldn't post: ${JSON.stringify(out.content)}`);
    };
    // The plan as a page, linked in the lead's last message: one of the room's results.
    const plan = installedNames().includes("pages")
      ? ((await call("pages.create", {
          projectId,
          title: "Approval delegation: plan",
          html: "<h1>Approval delegation: plan</h1><p>Draft 2, with the critic's ready verdict.</p>",
        })) as { page: { id: string } })
      : null;
    for (const entry of PLANNING_LOG) {
      const link =
        plan && entry === PLANNING_LOG.at(-1)
          ? ` The plan as a page: [Approval delegation: plan](devhub:page/${plan.page.id}).`
          : "";
      await post(
        entry.from,
        entry.to,
        entry.text + link,
        entry.replyTo === undefined ? undefined : entry.replyTo + 1,
        entry.attach,
      );
    }
    // The person put edge-cases in acceptEdits: an agent's message to it isn't delivered.
    const edge = opened.members.find((m) => m.name === "edge-cases")!.sessionId;
    await call("sessions.setPermissionMode", { id: edge, mode: "acceptEdits" });
    await post(
      "critic",
      "edge-cases",
      "Does case 4 also hold for a deputy removed mid-delegation, or only the approver?",
    );
    // A low loop guard pauses the room; the investigator's note waits for the person.
    const { rooms } = (await call("rooms.list", { projectId })) as {
      rooms: { id: string; sincePerson: number }[];
    };
    const since = rooms.find((r) => r.id === room.id)!.sincePerson;
    await call("rooms.setPauseAfter", { pauseAfter: since + 1 });
    await post(
      "investigator",
      "planner",
      "FYI: the reminder job (remind-approvers.ts:12) mails only the approver; the plan's case 8 needs it changed.",
    );
    await post(
      "investigator",
      "lead",
      "Also flagged to planner: the reminder job needs a change for case 8.",
    );
    await call("rooms.setPauseAfter", { pauseAfter: 40 });
    for (const client of clients.values()) await client.close();
    // Where each member stands: two done for now, two at work (the panel's "now" line).
    for (const name of ["investigator", "edge-cases"]) runOf.get(name)!.push(demoResult());
    tool(runOf.get("planner")!, "pl-read", "Read", {
      file_path: join(home, "projects", "billing-api", "src", "users", "remove.ts"),
    });
    tool(runOf.get("critic")!, "cr-grep", "Grep", { pattern: "approval_delegations" });
    // The lead asks the person what is theirs to decide, and a member waits for a permission
    // (the one thing a member asks the person directly): the room's row says Needs you.
    const leadRun = runOf.get("lead")!;
    const asked = leadRun.ask("AskUserQuestion", {
      questions: [
        {
          question: "May an admin create a delegation for someone on sick leave?",
          header: "Sick leave",
          multiSelect: false,
          options: [
            { label: "Yes, admins may", description: "Logged as made by the admin" },
            { label: "No, only the approver", description: "Approvals wait until they return" },
          ],
        },
      ],
    });
    // Answered, it replies as any chat does, with the text that ends its turn: the room's chat
    // shows the answer and the reply (room-one-chat.md 3.5).
    void asked.then((result) => {
      if (result.behavior !== "allow") return;
      say(
        leadRun,
        "lead-answered",
        "Noted. I've told the planner; the plan gets one more step, and nothing else changes.",
      );
      leadRun.push(demoResult("lead-answered-result"));
    });
    void runOf.get("critic")!.ask("Bash", {
      command: "psql billing -c 'select count(*) from approval_delegations'",
      description: "Count existing delegations",
    });
  }

  /**
   * Live mentions (docs/specs/mentions.md): the lead's reply names tickets, a page, a
   * session, a project file, folders on this machine and a Settings page, in the link
   * form and as plain text; billing-api's idempotency session names its files plainly.
   */
  async function seedMentions(lead: FakeRun) {
    const shots = join(home, "shots", "t2-cart");
    write(join(shots, "cart-badge.png"), "");
    const { sessions } = (await call("sessions.list", {})) as {
      sessions: { id: string; title: string }[];
    };
    const audit = sessions.find((s) => s.title.startsWith("Audit the dunning job"))?.id ?? "";
    const pages = installedNames().includes("pages")
      ? (
          (await call("pages.list", { projectId: projects["billing-api"] })) as {
            pages: { id: string; title: string }[];
          }
        ).pages
      : [];
    const plan = pages.find((p) => p.title.startsWith("Dunning emails"));
    say(
      lead,
      "lead-mentions",
      [
        "Here is where things stand:",
        "",
        "- [T-1](devhub:ticket/T-1?project=billing-api) is waiting for you: it asks to edit " +
          "`src/routes/invoices.ts`.",
        `- [T-2](devhub:ticket/T-2?project=billing-api) has a plan: ${plan ? `[${plan.title}](devhub:page/${plan.id})` : "none yet"}.`,
        `- The [dunning audit](devhub:session/${audit}) is still running.`,
        `- The cart screenshots are in \`${shots}\`, and the library in ~/.dev-hub/library.`,
        `- The handler is [invoices.ts:2](devhub:file/src/routes/invoices.ts:2?project=billing-api).`,
        "- Turn the card's fields on in Settings → Projects → billing-api → Ticket card.",
        "",
        "```sh",
        "ls /tmp/t12-shots  # T-1 stays text in code",
        "```",
      ].join("\n"),
    );
  }

  /**
   * A proposed review of billing-api #412 (docs/specs/pr-proposals.md): the lead's call and its
   * card in its chat and in Needs you, with a line comment, a reply in the open thread and a
   * mention the card flags.
   */
  async function seedPrProposal(lead: FakeRun) {
    const session = lead.options.env?.DEV_HUB_SESSION_ID;
    const asLead = createVerbContext(hub).as!("agent", session ? { session } : {}).call!;
    const projectId = projects["billing-api"]!;
    try {
      await asLead("pulls.refresh", { projectId });
      const { threads } = (await asLead("pulls.pullRequest", { projectId, number: 412 })) as {
        threads: { id: string; resolved: boolean }[];
      };
      const open = threads.find((t) => !t.resolved);
      const input = {
        projectId,
        number: 412,
        reason:
          "The keys work, but a retry after the TTL creates a second invoice. Asking for a test " +
          "first; the route change looks right.",
        actions: [
          {
            kind: "review",
            event: "requestChanges",
            body:
              "Thanks for this. One gap before it goes in: a retry **after** the key expires " +
              "makes a second invoice. cc @dana",
            comments: [
              {
                path: "src/idempotency.ts",
                startLine: 2,
                line: 4,
                body: "What happens to a request that arrives just after `KEY_TTL_HOURS`?",
              },
            ],
          },
          ...(open
            ? [{ kind: "reply", threadId: open.id, body: "Agreed: the 409 reads better here." }]
            : []),
        ],
      };
      lead.push(
        sdk.assistant("lead-pr-propose-call", [
          sdk.toolUse("lead-pr-propose", "mcp__devhub__pulls_propose", input),
        ]),
      );
      const out = await asLead("pulls.propose", input);
      lead.push(sdk.toolResult("lead-pr-propose", JSON.stringify(out)));
    } catch (error) {
      console.error("demo: no PR proposal:", error instanceof Error ? error.message : error);
    }
  }

  /**
   * Setting proposals (docs/specs/setting-proposals.md): the lead proposes billing-api's
   * custom workspace command (its call and card in the lead's chat), Project sessions'
   * tickets write switch (a widening field), and a start mode the person declined.
   */
  async function seedProposals(lead: FakeRun) {
    const session = lead.options.env?.DEV_HUB_SESSION_ID;
    const asLead = createVerbContext(hub).as!("agent", session ? { session } : {}).call!;
    const billingId = projects["billing-api"]!;
    const script = join(home, "bin", "my-workspace");
    mkdirSync(dirname(script), { recursive: true });
    writeFileSync(script, "#!/bin/sh\necho '{}'\n");
    chmodSync(script, 0o755);
    const propose = async (calls: unknown[], reason: string) =>
      (
        (await asLead("settings.propose", { projectId: billingId, calls, reason })) as {
          proposal: { id: string };
        }
      ).proposal;
    const input = {
      projectId: billingId,
      calls: [
        {
          verb: "workspaces.setSetting",
          input: { kind: "custom", custom: [script, "workspace", "--base", "develop"] },
        },
      ],
      reason:
        "billing-api's tickets each need their own checkout on develop; your workspace script " +
        "makes one. With it, ticket sessions stop editing the main folder.",
    };
    lead.push(
      sdk.assistant("lead-propose-say", [
        sdk.text(
          "billing-api's tickets should get their own workspace. I can't set it; here's the change.",
        ),
      ]),
    );
    lead.push(
      sdk.assistant("lead-propose-call", [
        sdk.toolUse("lead-propose", "mcp__devhub__settings_propose", input),
      ]),
    );
    const first = await propose(input.calls, input.reason);
    lead.push(sdk.toolResult("lead-propose", JSON.stringify({ proposal: first })));
    lead.push(
      sdk.assistant("lead-propose-after", [
        sdk.text("It waits for your approval in this chat and in Needs you."),
      ]),
    );
    await propose(
      [
        {
          verb: "hub.setAgentTool",
          input: { agent: "project-sessions", feature: "tickets", risk: "write", on: true },
        },
      ],
      "Ticket sessions can't write their own ticket's notes: Project sessions' tickets write is off.",
    );
    const mode = await propose(
      [{ verb: "sessions.setStartMode", input: { mode: "auto" } }],
      "New sessions keep stopping to ask for routine edits.",
    );
    await call("settings.decline", {
      projectId: billingId,
      proposalId: mode.id,
      reason: "Not auto for everything. Ask me per session.",
    });
  }

  /**
   * Hiring (docs/specs/hiring.md): candidates the lead proposed, as an agent: a reviewer
   * asking for tools, hooks and an MCP server, its propose call shown in the lead's chat
   * with the hiring card; a change to the library's test-writer (a diff on the page); a
   * planner for billing-api's personal library; and one declined, with its reason.
   */
  async function seedHiring(lead: FakeRun) {
    const asAgent = createVerbContext(hub).as!("agent").call!;
    const billingId = projects["billing-api"]!;
    const propose = async (content: string, reason: string, to?: string) =>
      (
        (await asAgent("hiring.propose", {
          projectId: billingId,
          content,
          reason,
          ...(to ? { to } : {}),
        })) as { candidate: { id: string } }
      ).candidate;
    const reviewer =
      "---\nname: security-reviewer\ndescription: Reviews a finished change for security issues " +
      "before it lands (secrets, injection, permission checks).\nmodel: opus\neffort: high\n" +
      "tools: Read, Grep, Glob, Bash\npermissionMode: acceptEdits\nhooks:\n  Stop:\n    - hooks:\n" +
      "        - type: command\n          command: ./scripts/audit.sh\nmcpServers:\n  semgrep:\n" +
      "    command: semgrep-mcp\n---\n\nYou review a finished change for security issues.\n\n" +
      "## Your job\n\n1. Read the diff and the code around it.\n2. Report each finding with file, " +
      "line and a failure scenario.\n3. Edit nothing.\n";
    const reason =
      "billing-api handles card data and none of the library's agents reviews for security.";
    const input = { projectId: billingId, content: reviewer, reason };
    lead.push(
      sdk.assistant("lead-hire-say", [sdk.text("I'd like a security reviewer on the team.")]),
    );
    lead.push(
      sdk.assistant("lead-hire-call", [
        sdk.toolUse("lead-hire", "mcp__devhub__hiring_propose", input),
      ]),
    );
    const first = await propose(reviewer, reason);
    lead.push(sdk.toolResult("lead-hire", JSON.stringify({ candidate: first })));
    lead.push(
      sdk.assistant("lead-hire-after", [
        sdk.text("It waits in Hirings for you: hire it, or decline with a reason."),
      ]),
    );
    // A room the lead created on a ticket the sidebar's filter leaves out (todo): its lead
    // adds the security reviewer once the person hires the candidate (T-67).
    if (installedNames().includes("rooms")) {
      const room = {
        projectId: billingId,
        title: "Security review of card handling",
        goal:
          "PLANNING ONLY. Review how billing-api stores and logs card data.\n\n" +
          "security: list each finding with file, line and a failure scenario. " +
          "writer: a failing test per finding.",
      };
      lead.push(
        sdk.assistant("lead-room-call", [
          sdk.toolUse("lead-room", "mcp__devhub__rooms_create", room),
        ]),
      );
      const created = (await asAgent("rooms.create", room)) as { room: { id: string } };
      lead.push(sdk.toolResult("lead-room", JSON.stringify(created)));
      lead.push(
        sdk.assistant("lead-room-after", [
          sdk.text("The room is open; its lead adds the security reviewer once you hire it."),
        ]),
      );
      if (installedNames().includes("tickets")) {
        const { ticket } = (await call("tickets.create", {
          projectId: billingId,
          title: "Card data review",
          fields: { description: "Check card data never reaches the logs." },
        })) as { ticket: { id: string } };
        await call("tickets.link", {
          projectId: billingId,
          roomId: created.room.id,
          ticketId: ticket.id,
        });
      }
    }
    const testWriter =
      "---\nname: test-writer\ndescription: Writes focused unit tests, one behaviour each, at " +
      "the module's public seam.\nmodel: sonnet\n---\n\n# test-writer\n\nWrite one test per " +
      "behaviour, at the seam the project tests at. Name each test for the behaviour.\n";
    const writer = await propose(
      testWriter,
      "Its prompt is one line; this says where tests go and how they're named.",
    );
    // Its chat with the recruiter (T-54): the person asks with the candidate pinned, the
    // recruiter revises it, and the card under its call shows the revision and its diff.
    const { sessionId: recruiter } = (await call("hiring.startRecruiter", {})) as {
      sessionId: string;
    };
    const ids = { projectId: billingId, candidateId: writer.id };
    const chat = { kind: "session", id: recruiter };
    const pinned = (await call("hub.context", {
      items: [
        { kind: "candidate", target: writer.id, params: { project: billingId }, mode: "changes" },
      ],
      chat,
      sending: true,
    })) as { text: string };
    const recruiterRun = await nextRun(() =>
      call("sessions.send", {
        id: recruiter,
        text: joinContext(
          "Does it need anything but sonnet? And which tools will it use?",
          pinned.text,
        ),
      }),
    );
    say(
      recruiterRun,
      "rec-1",
      "Sonnet is enough for tests. I'll name its tools so it can't run Bash.",
    );
    const update = {
      ...ids,
      content: testWriter.replace(
        "model: sonnet\n",
        "model: sonnet\ntools: Read, Grep, Glob, Edit\n",
      ),
      note: "Named its tools: it reads the code and edits test files, no Bash.",
    };
    tool(recruiterRun, "rec-update", "mcp__devhub__hiring_update", update);
    const asRecruiter = createVerbContext(hub).as!("agent", { session: recruiter }).call!;
    const revised = await asRecruiter("hiring.update", update);
    recruiterRun.push(sdk.toolResult("rec-update", JSON.stringify(revised)));
    say(
      recruiterRun,
      "rec-2",
      "Revision 2 names Read, Grep, Glob and Edit. Hire it from the card above when it looks right.",
    );
    recruiterRun.push(demoResult("rec-done"));
    await propose(
      "---\nname: invoice-planner\ndescription: Plans changes to billing-api's invoice model.\n" +
        "model: opus\n---\n\nYou plan changes to the invoice model before they're built.\n",
      "Only billing-api needs it, so it belongs in its personal library.",
      "personal",
    );
    const declined = await propose(
      "---\nname: deployer\ndescription: Deploys billing-api.\ntools: Bash\n" +
        "permissionMode: bypassPermissions\n---\n\nDeploy when asked.\n",
      "Deploys take you ten minutes each.",
    );
    await call("hiring.decline", {
      projectId: billingId,
      candidateId: declined.id,
      reason: "Deploys stay with me.",
    });
  }

  // --- GitHub (fake) --------------------------------------------------------------

  /**
   * Pull requests for the pulls feature: billing-api's tickets T-1 to T-3 in each state,
   * storefront's React Router branch (its session and, by title, ticket T-2), and filler;
   * billing-api's T-4 and storefront's T-3 for the PR chip's last cases (T-24).
   */
  function seedGitHub(gh: NonNullable<typeof github>, head412: string | undefined) {
    const ago = (hours: number) => Date.now() - hours * 3_600_000;
    gh.repo("acme/billing-api", "main");
    for (let n = 300; n < 340; n++) {
      gh.open("acme/billing-api", {
        number: n,
        head: `chore-${n}`,
        title: `Chore ${n}`,
        at: ago(400 - n),
      });
      gh.merge("acme/billing-api", n, ago(399 - n));
    }
    gh.open("acme/billing-api", {
      number: 398,
      head: "t-1-idempotency-spike",
      title: "Spike: idempotency header",
      at: ago(70),
    });
    gh.close("acme/billing-api", 398, ago(68));
    gh.open("acme/billing-api", {
      number: 412,
      head: "t-1-idempotency-keys",
      title: "Idempotency keys for POST /invoices",
      at: ago(3),
    });
    gh.checks("acme/billing-api", 412, "FAILURE", { SUCCESS: 3, FAILURE: 1, IN_PROGRESS: 1 });
    gh.review("acme/billing-api", 412, "changesRequested");
    seedPr412(gh, ago, head412);
    // The head of #412 as a file, for the lines view (T-64): src/idempotency.ts is new in it.
    const store = PR412_FILES.find((f) => f.path === "src/idempotency.ts")!;
    gh.blob(
      "acme/billing-api",
      gh.headOid("acme/billing-api", 412),
      store.path,
      (store.patch ?? "")
        .split("\n")
        .filter((l) => l.startsWith("+"))
        .map((l) => l.slice(1))
        .join("\n"),
    );
    gh.open("acme/billing-api", {
      number: 405,
      head: "t-2-dunning-reminders",
      title: "Dunning reminders",
      draft: true,
      at: ago(0.2),
    });
    gh.checks("acme/billing-api", 405, "PENDING", { SUCCESS: 4, IN_PROGRESS: 2 });
    seedPr405(gh, ago);
    gh.open("acme/billing-api", {
      number: 377,
      head: "t-3-october-ledger-audit",
      title: "October ledger audit fixes",
      at: ago(60),
    });
    gh.merge("acme/billing-api", 377, ago(50));
    gh.repo("acme/storefront", "main");
    gh.open("acme/storefront", {
      number: 88,
      head: "react-router-v7",
      title: "Upgrade React Router to v7 (T-2)",
      at: ago(1),
    });
    gh.checks("acme/storefront", 88, "SUCCESS", { SUCCESS: 5 });
    gh.review("acme/storefront", 88, "approved");
    gh.open("acme/storefront", {
      number: 90,
      head: "t-1-cart-badge-refetch",
      title: "Refetch the cart after checkout",
      at: ago(2),
    });
    gh.checks("acme/storefront", 90, "SUCCESS", { SUCCESS: 5 });
    gh.review("acme/storefront", 90, "requested");
    // T-24's chip in every case: an open PR no checks ran on (billing-api's T-4), and a
    // closed one alone (storefront's T-3).
    gh.open("acme/billing-api", {
      number: 415,
      head: "t-4-webhook-retries",
      title: "Retry failed webhook deliveries",
      at: ago(0.5),
    });
    gh.open("acme/storefront", {
      number: 84,
      head: "t-3-checkout-labels",
      title: "Label the checkout fields",
      at: ago(30),
    });
    gh.close("acme/storefront", 84, ago(26));
    // What needs you (T-46): reviews asked of Ann or her team, and PRs no ticket shows.
    gh.joinTeam("billing");
    const theirs = (repo: string, number: number, head: string, title: string, at: number) => {
      gh.open(repo, { number, head, title, at: ago(at) });
      gh.detail(repo, number, { author: "dana-example" });
    };
    theirs("acme/billing-api", 420, "t-2-dunning-copy", "Dunning email copy (T-2)", 1.5);
    gh.requestReview("acme/billing-api", 420, "ann-example");
    theirs("acme/billing-api", 421, "nightly-tax-report", "Send the tax report nightly", 4);
    gh.requestReview("acme/billing-api", 421, "team:billing");
    gh.checks("acme/billing-api", 421, "SUCCESS", { SUCCESS: 3 });
    theirs("acme/billing-api", 423, "sec-grant-revoke", "Revoke grants on role change", 20);
    // T-48's cards: a base other than the default, a draft, a key no ticket has.
    gh.detail("acme/billing-api", 423, { base: "release/2026.12" });
    gh.review("acme/billing-api", 423, "approved");
    gh.open("acme/billing-api", {
      number: 425,
      head: "docs-api-errors",
      title: "Document the API's error codes",
      draft: true,
      at: ago(30),
    });
    gh.detail("acme/billing-api", 425, { author: "lee-ops" });
    gh.open("acme/billing-api", {
      number: 424,
      head: "eng-51-sanitise-chat-html",
      title: "Sanitise chat HTML before rendering it in the activity view",
      at: ago(6),
    });
    gh.checks("acme/billing-api", 424, "FAILURE", { SUCCESS: 2, FAILURE: 1 });
  }

  // --- Triggers -------------------------------------------------------------------

  /**
   * Triggers in each state: one on and waiting out its hold, one that fired (a run and a
   * notice, so Needs you has its card), one paused for all projects (its notice too) and
   * one still off. The pause is written straight into the table: reaching it for real takes
   * an agent changing a project's states.
   */
  async function seedTriggers() {
    const billing = projects["billing-api"];
    const make = async (project: string | null, input: Record<string, unknown>) =>
      (
        (await call("triggers.create", { projectId: project, ...input })) as {
          trigger: { id: string };
        }
      ).trigger.id;
    const approve = async (project: string | null, triggerId: string) => {
      const got = (await call("triggers.get", { projectId: project, triggerId })) as {
        trigger: { definitionHash: string };
        meaningsHash: string;
      };
      await call("triggers.setOn", {
        projectId: project,
        triggerId,
        on: true,
        hash: got.trigger.definitionHash,
        meaningsHash: got.meaningsHash,
      });
    };
    const done = [{ on: "category", is: "done" }];
    const cleanup = await make(billing, {
      name: "Done cleanup",
      kind: "ticket",
      conditions: done,
      // A week, so a running demo never stops its fake sessions.
      heldForMin: 10_080,
      actions: [
        { type: "stopSessions", includeWaiting: false },
        { type: "notify", text: "{ticket.key} {ticket.title} is done: its sessions were stopped." },
      ],
    });
    await approve(billing, cleanup);
    const told = await make(billing, {
      name: "Tell me when a ticket is done",
      kind: "ticket",
      conditions: done,
      heldForMin: 0,
      actions: [{ type: "notify", text: "{ticket.key} {ticket.title} is done." }],
    });
    await approve(billing, told);
    const stale = await make(null, {
      name: "Close out fortnight-old done tickets",
      kind: "ticket",
      conditions: done,
      heldForMin: 20_160,
      actions: [{ type: "comment", text: "{ticket.key} has been done for two weeks." }],
    });
    await approve(null, stale);
    await make(projects["web-storefront"], {
      name: "Stop sessions on done tickets",
      kind: "ticket",
      conditions: done,
      heldForMin: 60,
      actions: [{ type: "stopSessions", includeWaiting: true }],
      maxPerHour: 5,
    });
    // Jobs and a move, off: a looser-mode job whose prompt uses agent-written text (the editor
    // warns), and a ticket move.
    await make(projects["web-storefront"], {
      name: "Start a reviewer on tickets in progress",
      kind: "ticket",
      conditions: [{ on: "state", is: "doing" }],
      heldForMin: 0,
      actions: [
        {
          type: "startSession",
          prompt: "Review {ticket.key} {ticket.title} and list what is left.",
          permissionMode: "auto",
          bindTicket: true,
        },
        { type: "moveTicket", state: "done" },
      ],
    });
    // A session trigger, off like a preset; and two sessions a trigger already acted on: one
    // stopped, one archived (it shows in the project's Archived view).
    await make(billing, {
      name: "Stop sessions that sit idle",
      kind: "session",
      conditions: [
        { on: "status", is: "idle" },
        { on: "who", is: "project session" },
      ],
      heldForMin: 240,
      actions: [{ type: "stopSessions", includeWaiting: false }],
    });
    // Workspace and pull request triggers, off: preset 4, and one that tells when checks fail.
    await make(billing, {
      name: "Remove a ticket's workspace once it's merged",
      kind: "workspace",
      conditions: [{ on: "ready", is: "yes" }],
      heldForMin: 10,
      actions: [
        { type: "removeWorkspace", requireMerged: true, worktreeOnly: true },
        { type: "comment", text: "Workspace removed: {workspace.report}" },
      ],
    });
    await make(billing, {
      name: "Tell me when a pull request's checks fail",
      kind: "pull",
      conditions: [{ on: "checks", is: "failing" }],
      heldForMin: 10,
      actions: [{ type: "notify", text: "#{pull.number} {pull.title}: checks are failing." }],
    });
    // A script, off, with its command pinned (kept in the scratch home, outside every project).
    const tool = join(home, "tools", "export-done.sh");
    write(tool, "#!/bin/sh\ncat > /dev/null\necho exported\n");
    chmodSync(tool, 0o755);
    const script = await make(billing, {
      name: "Export finished tickets",
      kind: "ticket",
      conditions: done,
      heldForMin: 0,
      actions: [{ type: "script", timeoutSec: 120 }],
    });
    const made = (await call("triggers.get", { projectId: billing, triggerId: script })) as {
      trigger: { actions: { id: string }[] };
    };
    await call("triggers.setCommand", {
      projectId: billing,
      triggerId: script,
      actionId: made.trigger.actions[0]!.id,
      command: tool,
      args: ["--quiet"],
    });
    const { sessions } = (await call("sessions.list", { projectId: billing })) as {
      sessions: { id: string; title: string; parentId: string | null; status: string }[];
    };
    const [stoppedOne, archivedOne] = sessions.filter(
      (x) => x.parentId === null && (x.status === "idle" || x.status === "stopped"),
    );
    const acted = (type: string, session: NonNullable<typeof stoppedOne>, note: string) =>
      hub.db
        .prepare(
          `INSERT INTO triggers_runs (id, trigger_id, project_id, at, item_kind, item_id, item_label, depth, outcome, actions, note)
           VALUES (?, ?, ?, ?, 'session', ?, ?, 0, 'done', ?, '')`,
        )
        .run(
          `demo-run-${type}`,
          cleanup,
          billing,
          new Date(Date.now() - 3_600_000).toISOString(),
          session.id,
          session.title,
          JSON.stringify([{ type, outcome: "done", note, sessionIds: [session.id] }]),
        );
    if (stoppedOne) acted("stopSessions", stoppedOne, "stopped 1");
    if (archivedOne) {
      acted("archiveSessions", archivedOne, "archived 1; stopped 0");
      await call("sessions.archive", { id: archivedOne.id });
    }
    const reason = "what its conditions mean changed since you approved it";
    const at = new Date().toISOString();
    hub.db
      .prepare("UPDATE triggers_triggers SET state = 'paused', paused_reason = ? WHERE id = ?")
      .run(reason, stale);
    hub.db
      .prepare(
        "INSERT INTO triggers_notices (id, trigger_id, project_id, run_id, text, at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        "demo-notice",
        stale,
        billing,
        "demo",
        `"Close out fortnight-old done tickets" is paused: ${reason}`,
        at,
      );
  }

  // --- Schedules ------------------------------------------------------------------

  /** Schedules of each kind: one that ran (its session done), one off, one in a looser mode. */
  async function seedSchedules() {
    const schedule = async (project: string, name: string, prompt: string, extra: object) =>
      (
        (await call("schedules.create", {
          projectId: projects[project],
          name,
          prompt,
          ...extra,
        })) as { schedule: { id: string } }
      ).schedule.id;
    const deps = await schedule(
      "billing-api",
      "Morning dependency check",
      "Check for dependency updates. Open a branch with the safe ones and list the rest.",
      { rule: { kind: "daily", time: "07:00", weekdays: [1, 2, 3, 4, 5] } },
    );
    const ran = await nextRun(() =>
      call("schedules.run", { projectId: projects["billing-api"], scheduleId: deps }),
    );
    say(ran, "sch1", "Three safe updates are on the branch deps/2026-11-26; two majors need you.");
    ran.push(demoResult("sch-done"));
    await schedule(
      "web-storefront",
      "Watch the checkout error rate during the Black Friday campaign",
      "Read the last hour of checkout errors and say if anything is new.",
      { rule: { kind: "every", minutes: 120 }, permissionMode: "plan" },
    );
    await schedule("mobile-app", "Nightly flaky-test hunt", "Run the suite three times.", {
      rule: { kind: "daily", time: "02:30" },
      permissionMode: "acceptEdits",
      on: false,
    });
  }

  // --- Tickets --------------------------------------------------------------------

  /**
   * Tickets with linked sessions in every live status, one done, one started on its
   * ticket, and one project (mobile-app) with its own structure, card and page.
   */
  /**
   * Pages (docs/specs/pages.md): a plan on billing-api's T-2, linked to a session and to
   * the dunning room, and a note in web-storefront.
   */
  async function seedPages() {
    const tickets = installedNames().includes("tickets");
    const billing = projects["billing-api"];
    const { page: plan } = (await call("pages.create", {
      projectId: billing,
      title: "Dunning emails: plan",
      html: DUNNING_PLAN,
      ...(tickets ? { ticketId: "T-2" } : {}),
    })) as { page: { id: string } };
    // Linked to a session and to the room working it, so it stays in their context
    // (docs/specs/page-context.md).
    const { sessions } = (await call("sessions.list", { projectId: billing })) as {
      sessions: { id: string; title: string }[];
    };
    const session = sessions.find((s) => s.title === "Add idempotency keys to POST /invoices");
    if (session) {
      await call("pages.linkChat", {
        projectId: billing,
        id: plan.id,
        chat: { kind: "session", id: session.id },
        linked: true,
      });
    }
    if (installedNames().includes("rooms")) {
      const { rooms } = (await call("rooms.list", { projectId: billing })) as {
        rooms: { id: string; title: string }[];
      };
      const room = rooms.find((r) => r.title === "Dunning emails");
      if (room) {
        await call("pages.linkChat", {
          projectId: billing,
          id: plan.id,
          chat: { kind: "room", id: room.id },
          linked: true,
        });
      }
    }
    await call("pages.create", {
      projectId: projects["web-storefront"],
      title: "Cart badge: why it lags",
      html: CART_DESIGN,
    });
    if (process.env.DEMO_HOSTILE_PAGE === "1") {
      await call("pages.create", {
        projectId: projects["billing-api"],
        title: "Isolation probe",
        html: HOSTILE_PAGE,
      });
    }
  }

  async function seedTickets() {
    const { sessions } = (await call("sessions.list", {})) as {
      sessions: { id: string; title: string }[];
    };
    const sessionNamed = (title: string) => sessions.find((s) => s.title === title)!.id;
    const ticket = async (project: string, title: string, fields: Record<string, string> = {}) => {
      const out = (await call("tickets.create", {
        projectId: projects[project],
        title,
        fields,
      })) as { ticket: { id: string } };
      return out.ticket.id;
    };
    const link = (project: string, ticketId: string, title: string) =>
      call("tickets.link", {
        projectId: projects[project],
        sessionId: sessionNamed(title),
        ticketId,
      });
    const move = (project: string, ticketId: string, state: string) =>
      call("tickets.update", { projectId: projects[project], ticketId, state });

    write(
      join(home, "projects", "billing-api", "docs", "plans", "idempotency.md"),
      "# Idempotency keys\n\n1. Read the `Idempotency-Key` header.\n2. Store it with the invoice.\n",
    );
    // A plan in Claude Code's plans folder (CLAUDE_CONFIG_DIR is the demo's claude/).
    write(join(home, "claude", "plans", "october-ledger-audit.md"), "# October ledger audit\n");
    const idem = await ticket("billing-api", "Idempotent invoice creation", {
      description:
        "Retries of `POST /invoices` create a second invoice. Key each create on the " +
        "`Idempotency-Key` header and return the first invoice on a retry.\n\n" +
        "- Keys live 24 hours.\n- A retry with a different body is a 422.",
      plan: "docs/plans/idempotency.md",
    });
    await move("billing-api", idem, "doing");
    await link("billing-api", idem, "Add idempotency keys to POST /invoices");
    const dunning = await ticket("billing-api", "Dunning emails for failed payments", {
      description: "Send the first reminder three days after a failed charge.",
    });
    // Worked in a room (slice 3): the brief in its goal, the room linked, then the OK.
    if (installedNames().includes("rooms")) {
      const billingId = projects["billing-api"];
      await move("billing-api", dunning, "doing");
      const { brief } = (await call("tickets.get", {
        projectId: billingId,
        ticketId: dunning,
      })) as { brief: string };
      // A room always has its own lead, which works only where the lead sees.
      await call("lead.setVisible", { projectIds: [billingId] });
      const { room } = (await call("rooms.create", {
        projectId: billingId,
        title: "Dunning emails",
        goal: `${brief}\n\nplanner: plan the reminder table. writer: test the schedule.`,
        members: [{ name: "planner", role: "dev-hub:migration-planner" }],
        ticketId: dunning,
      })) as { room: { id: string; members: { name: string; sessionId: string }[] } };
      // The room's lead adds the writer as the plan needs it (T-67): the log shows the change.
      const roomLead = room.members.find((m) => m.name === "lead")!.sessionId;
      const { room: grown } = (await createVerbContext(hub).as!("agent", { session: roomLead })
        .call!("rooms.addMember", {
        projectId: billingId,
        roomId: room.id,
        name: "writer",
        role: "dev-hub:test-writer",
        part: "Test the reminder schedule once the planner's table is drafted.",
        reason: "The plan is ready for tests.",
      })) as { room: { members: { name: string; sessionId: string }[] } };
      const runFor = async (name: string) => {
        const id = grown.members.find((m) => m.name === name)!.sessionId;
        for (let waited = 0; ; waited += 10) {
          const found = fake.runs.findLast((r) => r.options.env?.DEV_HUB_SESSION_ID === id);
          if (found) return found;
          if (waited > 5000) fail("demo", `the room's ${name} didn't start within 5 s`);
          await new Promise((r) => setTimeout(r, 10));
        }
      };
      const planner = await runFor("planner");
      const writer = await runFor("writer");
      planner!.push(sdk.init(`demo-${++claudeIds}`));
      say(planner!, "d1", "A `dunning_reminders` table keyed on the charge; migration drafted.");
      planner!.push(demoResult("d-done"));
      writer!.push(sdk.init(`demo-${++claudeIds}`));
      say(writer!, "d2", "Writing the schedule tests for day 3, 7 and 14.");
      // A room member's request waits in the Needs you deck like any other.
      void writer!.ask("Write", {
        file_path: "test/dunning/schedule.test.ts",
        content:
          'import { reminderDays } from "../../src/dunning/schedule";\n\n' +
          'test("reminds on day 3, 7 and 14", () => {\n' +
          "  expect(reminderDays()).toEqual([3, 7, 14]);\n});\n",
      });
    }
    const audit = await ticket("billing-api", "Ledger audit for October", {
      description: "Every settlement line matched; two refunds were booked twice and are fixed.",
      plan: join(home, "claude", "plans", "october-ledger-audit.md"),
    });
    // Done tickets take their sessions with them in the sidebar (T-16): the audit's
    // finished session, and a done ticket whose session still asks for an OK.
    const auditRun = await nextRun(() =>
      call("tickets.start", { projectId: projects["billing-api"], ticketId: audit }),
    );
    say(auditRun, "l1", "Every settlement line matched; two refunds booked twice are fixed.");
    auditRun.push(demoResult("l-done"));
    await move("billing-api", audit, "done");
    const hooks = await ticket("billing-api", "Retry failed webhook deliveries", {
      description: "Retry a failed delivery after 1, 5 and 30 minutes, then park it.",
    });
    const hooksRun = await nextRun(() =>
      call("tickets.start", { projectId: projects["billing-api"], ticketId: hooks }),
    );
    say(hooksRun, "h1", "Retries are in and tested. One cleanup of the old dead letters is left.");
    void hooksRun.ask("Bash", {
      command: "rm -r tmp/webhook-dead-letters",
      description: "Remove the old dead letters",
    });
    await move("billing-api", hooks, "done");

    // Done, but its worktree has uncommitted changes: the cleanup asks in Needs you (T-84).
    if (installedNames().includes("workspaces")) {
      const vat = await ticket("billing-api", "Round VAT per invoice line", {
        description: "Round each line's VAT, then sum; the total must match the PDF.",
      });
      const billingId = projects["billing-api"];
      const { workspace } = (await call("workspaces.ensure", {
        projectId: billingId,
        ticketId: vat,
      })) as { workspace: { id: string; path: string } };
      write(
        join(workspace.path, "src", "routes", "invoices.ts"),
        "// POST /invoices\nexport async function createInvoice(req) {\n" +
          "  const invoice = await db.insert(roundLines(req.body));\n  return invoice;\n}\n",
      );
      write(join(workspace.path, "notes", "vat-cases.md"), "# VAT cases\n\n- 24% on 0.05\n");
      await move("billing-api", vat, "done");
      await call("workspaces.remove", {
        projectId: billingId,
        workspaceId: workspace.id,
        ask: true,
        askedBy: "Clean up merged worktrees",
      });
    }

    const cart = await ticket("web-storefront", "Cart badge lags after checkout", {
      description: "The badge shows the old count for up to a minute after an order.",
      plan: "https://example.com/storefront/issues/412",
    });
    await move("web-storefront", cart, "doing");
    await link("web-storefront", cart, "Why does the cart badge lag after checkout?");
    const router = await ticket("web-storefront", "Upgrade React Router to v7", {
      description: "Move every route loader to the v7 `loader` export.",
      plan: "docs/plans/router-v7.md",
    });
    await move("web-storefront", router, "doing");
    await link("web-storefront", router, "Upgrade React Router to v7");
    // Started on its ticket: the session's first message opens with the ticket block.
    const a11y = await ticket("web-storefront", "Accessibility pass on checkout", {
      description: "Labels on every field, focus order, and a visible focus ring.",
    });
    const started = await nextRun(() =>
      call("tickets.start", { projectId: projects["web-storefront"], ticketId: a11y }),
    );
    say(started, "a1", "Three fields have no label; the focus ring is hidden on the pay button.");
    started.push(demoResult("a-done"));
    // Their stacks (workspace-app.md): one running, one starting, one that failed.
    if (installedNames().includes("workspaces")) {
      const stacks = join(home, "projects", "web-storefront", ".stacks");
      const app = (key: string, state: object) =>
        write(join(stacks, `${key}.app`), JSON.stringify(state));
      for (const id of [cart, router]) {
        await call("workspaces.ensure", { projectId: projects["web-storefront"], ticketId: id });
      }
      const keyOf = async (id: string) =>
        (
          (await call("tickets.get", { projectId: projects["web-storefront"], ticketId: id })) as {
            ticket: { key: string };
          }
        ).ticket.key;
      app(await keyOf(cart), {
        state: "running",
        detail: "up 2h",
        urls: [
          { url: "https://cart-badge.storefront.localhost", label: "Storefront" },
          { url: "https://api.cart-badge.storefront.localhost", label: "API" },
        ],
      });
      app(await keyOf(router), { state: "starting", detail: "installing for 3m" });
      app(await keyOf(a11y), {
        state: "failed",
        detail: "stopped at seeding: the database didn't answer",
      });
    }

    // mobile-app shapes its tickets (slice 2): a status choice, a discussion thread, and a
    // card that shows "blocked" in the danger tone only while a ticket is blocked.
    const customise = (name: string, document: object) =>
      call("hub.customise", {
        project: projects["mobile-app"],
        feature: "tickets",
        name,
        document,
      });
    await customise("structure", {
      states: [
        { name: "todo", category: "open" },
        { name: "doing", category: "open" },
        { name: "review", category: "open" },
        { name: "done", category: "done" },
      ],
      fields: [
        { name: "description", label: "Description", type: "markdown", options: "" },
        { name: "status", label: "Status", type: "choice", options: "on track, blocked" },
        { name: "plan", label: "Plan", type: "link", options: "" },
        { name: "discussion", label: "Discussion", type: "comments", options: "" },
      ],
    });
    // Layouts (T-19): the key, then the title on two lines; under it, not at its end (at the
    // sidebar's width an end item squeezes the title), the state, "blocked" in the danger tone
    // only while a ticket is blocked, and its sessions.
    const key = { part: "key", element: "text", mono: true, tone: "muted" };
    const title = { part: "title", element: "text", lines: 2 };
    const state = { part: "state", element: "text" };
    const urgent = { part: "sessions", element: "icon", weight: "medium" };
    const blocked = {
      part: "field.status",
      element: "badge",
      tone: "danger",
      when: [{ on: "field.status", is: "blocked" }],
    };
    await customise("card", {
      rows: [
        { left: [key, title], center: [], right: [] },
        { left: [state, blocked, urgent], center: [], right: [] },
      ],
    });
    // Its sidebar row (T-12): the status beside the title, the state and sessions under it.
    await customise("row", {
      rows: [
        {
          left: [key, title],
          center: [],
          right: [
            blocked,
            {
              part: "field.status",
              element: "text",
              when: [
                { on: "field.status", empty: false },
                { on: "field.status", not: "blocked" },
              ],
            },
          ],
        },
        { left: [state, urgent], center: [], right: [] },
      ],
    });
    await customise("page", {
      sections: [
        { part: "field.status", when: [{ on: "field.status", empty: false }] },
        "field.description",
        "field.plan",
        "field.discussion",
        "sessions",
      ],
    });
    const flaky = await ticket(
      "mobile-app",
      "Flaky login E2E test on Android when the keyboard covers the sign-in button",
      {
        description: "Fails about one run in five on the emulator.",
        status: "on track",
      },
    );
    await move("mobile-app", flaky, "doing");
    await link("mobile-app", flaky, "Fix the flaky login E2E test on Android");
    for (const text of [
      "It only fails on the API 34 image; API 33 has passed 40 runs in a row.",
      "The keyboard covers the sign-in button on the small emulator, so the tap misses.",
      "Scrolling the button into view before the tap fixed it locally. Keep an eye on CI.",
    ]) {
      await call("tickets.comment", { projectId: projects["mobile-app"], ticketId: flaky, text });
    }
    const push = await ticket("mobile-app", "Push notification opt-in screen", {
      description: "Ask after the first order, not at launch.",
      status: "blocked",
    });
    await call("tickets.comment", {
      projectId: projects["mobile-app"],
      ticketId: push,
      text: "Blocked on the copy from marketing.",
    });
    await ticket("mobile-app", "Dark mode for the order history");
    const staging = await ticket("infra-terraform", "Move staging to eu-north-1");
    await link("infra-terraform", staging, "Plan the move of staging to eu-north-1");
  }

  // Linear (fake): web-storefront follows Acme's WEB team, with synced tickets and one
  // detached; mobile-app follows Side Co's APP team, whose key Linear refuses.
  async function seedLinear(fakes: NonNullable<typeof linear>) {
    const { acme, side } = fakes;
    const me = acme.addKey(FAKE_LINEAR_KEYS.acme, "Ann Example");
    const rui = acme.addUser("Rui Costa");
    acme.addTeam("WEB", "Web");
    acme.addTeam("OPS", "Operations");
    acme.addIssue("WEB", {
      title: "Checkout button misaligned on Safari",
      state: "In Progress",
      assignee: me,
      labels: ["bug", "checkout"],
      priority: 2,
      estimate: 2,
      description:
        "On Safari 18 the **Pay now** button sits 4px below the total.\n\n" +
        "- [ ] Reproduce on iOS and macOS\n- [ ] Check the flex gap fallback",
    });
    acme.addIssue("WEB", {
      title: "Add Apple Pay to checkout",
      assignee: me,
      priority: 3,
      estimate: 5,
      description: "Behind the `apple_pay` flag at first.",
    });
    acme.addIssue("WEB", {
      title: "Product images load slowly on 3G",
      state: "In Review",
      assignee: rui,
      labels: ["performance"],
      priority: 1,
    });
    const promo = acme.addIssue("WEB", { title: "Old Black Friday promo page", assignee: rui });
    acme.addIssue("WEB", { title: "Fix a typo on the about page", state: "Done" });
    const { connection, targets } = (await call("connectors.add", {
      kind: "linear",
      secret: FAKE_LINEAR_KEYS.acme,
    })) as {
      connection: { id: string };
      targets: { id: string; key: string; states: { slug: string; category: string }[] }[];
    };
    const web = targets.find((t) => t.key === "WEB")!;
    const projectId = projects["web-storefront"]!;
    await call("connectors.link", {
      projectId,
      connectionId: connection.id,
      target: web.id,
      rule: { whose: "anyone" },
    });
    // "Use WEB's states for this project", as the connect form's checkbox does.
    const { customisations } = (await call("hub.customisations", {
      project: projectId,
      feature: "tickets",
      name: "structure",
    })) as { customisations: { document: { states: { name: string; category: string }[] } }[] };
    const document = customisations[0]!.document;
    const teamNames = new Set(web.states.map((st) => st.slug));
    await call("hub.customise", {
      project: projectId,
      feature: "tickets",
      name: "structure",
      document: {
        ...document,
        states: [
          ...web.states.map((st) => ({ name: st.slug, category: st.category })),
          ...document.states.filter((st) => !teamNames.has(st.name)),
        ],
      },
    });
    // The field mapping (ticket-integrations.md): Labels and Priority come from Linear, with
    // Linear's priorities mapped onto the project's options; Owner stays dev-hub's. WEB-3's
    // Priority was set here first, so the save replaces it and the undo has a value to bring back.
    const structure = (await call("hub.customisations", {
      project: projectId,
      feature: "tickets",
      name: "structure",
    })) as { customisations: { document: { fields: object[] } & Record<string, unknown> }[] };
    const withStates = structure.customisations[0]!.document;
    await call("hub.customise", {
      project: projectId,
      feature: "tickets",
      name: "structure",
      document: {
        ...withStates,
        fields: [
          ...withStates.fields,
          { name: "labels", label: "Labels", type: "text", options: "" },
          { name: "priority", label: "Priority", type: "choice", options: "P1, P2, P3" },
          { name: "owner", label: "Owner", type: "text", options: "" },
          { name: "comments", label: "Comments", type: "comments", options: "" },
        ],
      },
    });
    await call("tickets.setFields", {
      projectId,
      ticketId: "WEB-3",
      fields: { priority: "P2", owner: "Rui" },
    });
    const link = (field: string, from: string) => ({ field, from, direction: "read", default: "" });
    await call("hub.customise", {
      project: projectId,
      feature: "connectors",
      name: "mapping",
      document: {
        links: [
          link("title", "title"),
          link("state", "state.name"),
          link("field.description", "description"),
          link("field.labels", "labels"),
          // Written back too (linear.md slice 2): a priority edited here goes to Linear.
          { ...link("field.priority", "priorityLabel"), direction: "both" },
        ],
        states: [],
        values: [
          { field: "field.priority", from: "Urgent", to: "P1" },
          { field: "field.priority", from: "High", to: "P2" },
        ],
      },
    });
    // A session on a synced ticket, and one issue deleted in Linear: its ticket detaches.
    const { sessions } = (await call("sessions.list", {})) as {
      sessions: { id: string; title: string }[];
    };
    const cart = sessions.find((x) => x.title === "Add a newsletter sign-up to the footer");
    if (cart) await call("tickets.link", { projectId, sessionId: cart.id, ticketId: "WEB-1" });
    acme.trash(promo.id);
    // Slice 2: comments both ways, the agents switch on, and two edits that didn't go out:
    // WEB-1's description changed in Linear meanwhile (a conflict), WEB-2's title met the
    // network (waiting; it goes out with the next sync).
    acme.addComment("WEB-1", "Seen on my iPad too, iPadOS 18.1.", { name: "Rui Costa" });
    await call("connectors.configure", { projectId, agentsWrite: true });
    await call("tickets.comment", {
      projectId,
      ticketId: "WEB-1",
      text: "I'll take this one after the Apple Pay flag.",
    });
    acme.edit("WEB-1", {
      description: "On Safari 18 the **Pay now** button sits 4px below the total. Rui: iPad too.",
    });
    await call("tickets.setFields", {
      projectId,
      ticketId: "WEB-1",
      fields: { description: "On Safari 18 and 17 the **Pay now** button sits 4px low." },
    }).catch(() => {});
    acme.fail("network");
    await call("tickets.update", {
      projectId,
      ticketId: "WEB-2",
      title: "Add Apple Pay and Google Pay to checkout",
    }).catch(() => {});

    // Side Co: connected, then its key is revoked in Linear.
    side.addKey(FAKE_LINEAR_KEYS.side, "Ann Example");
    side.addTeam("APP", "Mobile app");
    side.addIssue("APP", { title: "Crash on launch with VoiceOver on", priority: 1 });
    side.addIssue("APP", { title: "Push permission prompt shows twice", state: "In Progress" });
    const out = (await call("connectors.add", {
      kind: "linear",
      secret: FAKE_LINEAR_KEYS.side,
    })) as {
      connection: { id: string };
      targets: { id: string }[];
    };
    const mobile = projects["mobile-app"]!;
    await call("connectors.link", {
      projectId: mobile,
      connectionId: out.connection.id,
      target: out.targets[0]!.id,
      rule: { whose: "anyone" },
    });
    side.revoke(FAKE_LINEAR_KEYS.side);
    await call("connectors.configure", { projectId: mobile });

    // DEV_HUB_DEMO_LINEAR=live: a teammate changes WEB-2 every 90 seconds, for watching it arrive.
    if (process.env.DEV_HUB_DEMO_LINEAR === "live") {
      let turn = 0;
      setInterval(() => {
        turn += 1;
        acme.edit("WEB-2", {
          title:
            turn % 2 ? "Add Apple Pay and Google Pay to checkout" : "Add Apple Pay to checkout",
          state: turn % 2 ? "In Progress" : "Todo",
        });
      }, 90_000).unref();
    }
  }

  // A Custom connection (connectors.md 9, 12.3): the sample command over a tasks file in the
  // demo's home, followed by infra-terraform. Its tickets have no URL; the file is the source.
  async function seedCustom() {
    const dir = join(home, "tasks");
    mkdirSync(dir, { recursive: true });
    const command = join(dir, "tasks-source.mjs");
    const sample = createRequire(import.meta.url).resolve(
      "@dev-hub/feature-connectors/tasks-source",
    );
    copyFileSync(sample, command);
    chmodSync(command, 0o755);
    const file = join(dir, "infra.json");
    writeFileSync(
      file,
      JSON.stringify({
        tasks: [
          {
            n: 1,
            text: "Rotate the staging TLS certificates",
            done: false,
            tags: ["infra"],
            due: "2026-12-10",
          },
          {
            n: 2,
            text: "Pin the Terraform AWS provider",
            done: false,
            tags: ["infra"],
            notes: "5.x breaks the VPC module.",
          },
          { n: 3, text: "Drop the old NAT gateway", done: true, tags: ["infra"] },
        ],
      }),
    );
    const { connection, targets } = (await call("connectors.add", {
      kind: "custom",
      values: { command, args: ["--file", file], interval: "5" },
    })) as { connection: { id: string }; targets: { id: string }[] };
    await call("connectors.link", {
      projectId: projects["infra-terraform"]!,
      connectionId: connection.id,
      target: targets[0]!.id,
      rule: { tag: "infra" },
    });
  }

  // An enrichment (docs/specs/enrichment.md), a review tool's links on web-storefront's Linear
  // tickets: the sample pages command over a file saying which pages each ticket has published.
  // A fake: no real review tool is asked. WEB-1 has a triage and a plan, WEB-3 all three, WEB-2 none.
  async function seedEnrichment() {
    const projectId = projects["web-storefront"]!;
    const dir = join(home, "pages");
    mkdirSync(dir, { recursive: true });
    const command = join(dir, "pages-enrichment.mjs");
    const sample = createRequire(import.meta.url).resolve(
      "@dev-hub/feature-connectors/pages-enrichment",
    );
    copyFileSync(sample, command);
    chmodSync(command, 0o755);
    const file = join(dir, "published.json");
    writeFileSync(
      file,
      JSON.stringify({
        "WEB-1": { triage: true, approach: true },
        "WEB-3": { triage: true, approach: true, pr: true },
      }),
    );
    const structure = (await call("hub.customisations", {
      project: projectId,
      feature: "tickets",
      name: "structure",
    })) as { customisations: { document: { fields: object[] } & Record<string, unknown> }[] };
    const document = structure.customisations[0]!.document;
    await call("hub.customise", {
      project: projectId,
      feature: "tickets",
      name: "structure",
      document: {
        ...document,
        fields: [
          ...document.fields,
          { name: "triage", label: "Triage", type: "link", options: "" },
          { name: "reviewplan", label: "Review plan", type: "link", options: "" },
          { name: "pr", label: "PR", type: "link", options: "" },
        ],
      },
    });
    const shown = (field: string) => ({
      part: field,
      element: "link",
      when: [{ on: field, empty: false }],
    });
    await call("hub.customise", {
      project: projectId,
      feature: "tickets",
      name: "card",
      document: {
        rows: [
          {
            left: [
              { part: "key", element: "text", mono: true, tone: "muted" },
              { part: "title", element: "text", lines: 2 },
            ],
            center: [],
            right: [],
          },
          {
            left: [
              { part: "state", element: "text" },
              shown("field.triage"),
              shown("field.reviewplan"),
              shown("field.pr"),
              // Its stack's app (workspace-app.md 4): nothing while stopped.
              { part: "workspaces.app", element: "chip" },
              {
                part: "sessions",
                element: "icon",
                weight: "medium",
                when: [{ on: "sessions", not: "none" }],
              },
            ],
            center: [],
            right: [],
          },
        ],
      },
    });
    const { connection } = (await call("connectors.add", {
      kind: "custom",
      label: "Review pages",
      values: { command, args: ["--file", file, "--base", "https://review.example.app/p"] },
    })) as { connection: { id: string } };
    await call("connectors.enrich", {
      projectId,
      connectionId: connection.id,
      fields: { triage: "triage", plan: "reviewplan", pr: "pr" },
    });
  }

  // --- Dashboard history (T-116): two weeks of agents at work, estimated cost and tickets
  // done, written as sessions and tickets record them, so the dashboard's trends and timeline
  // have something to show. Deterministic: the same demo every run.
  {
    const { sessions } = (await call("sessions.list", { archived: false })) as {
      sessions: { id: string; projectId: string; parentId: string | null }[];
    };
    const { tickets } = (await call("tickets.list", { category: "all" })) as {
      tickets: { id: string; projectId: string; state: string; category: string }[];
    };
    seedDashboardHistory(hub.db, sessions, tickets);
  }

  // --- Auto-switch (docs/specs/auto-switch.md), on once the sessions are seeded so they stay
  // where they started: at 80%, Claude's weekly 83% is closing, Personal is at its limit and
  // Work (unread) has room, so new sessions start on Work and the foot card says so.
  await call("sessions.setAutoSwitch", { on: true, threshold: 80, order: fallbackOrder });

  console.log(
    `dev-hub demo: seeded ${Object.keys(projects).length} projects (1 hidden), ` +
      `${fake.runs.length} sessions, the lead on\n` +
      `  open the pairing link below (once; later visits are paired)\n  data: ${home}\n` +
      `  shots: pnpm shots '<pairing link>' <folder> home settings settings:hub.projects ` +
      `settings:schedules settings:triggers settings:lead settings:connectors\n` +
      `  setting proposals: settings:hub.projectSettings>Setting proposals, and Needs you\n` +
      `  Linear is fake: keys ${FAKE_LINEAR_KEYS.acme} (Acme) and ${FAKE_LINEAR_KEYS.side} (Side Co, refused)\n` +
      `  Ctrl+C stops`,
  );
}

/**
 * Spans of work over the last 14 days for each top-level session (with its subagents now and
 * then, and a few that end in an error), cost per 15 minutes while they run, and a done change
 * for each done ticket.
 */
function seedDashboardHistory(
  db: { prepare: (sql: string) => { run: (...args: (string | number | null)[]) => unknown } },
  sessions: { id: string; projectId: string; parentId: string | null }[],
  tickets: { id: string; projectId: string; state: string; category: string }[],
) {
  let seed = 116;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const span = db.prepare(
    "INSERT INTO sessions_activity (session_id, project_id, parent_id, status, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const cost = db.prepare(
    "INSERT OR IGNORE INTO sessions_cost (session_id, project_id, bucket, provider, usd) VALUES (?, ?, ?, 'own', ?)",
  );
  const iso = (t: number) => new Date(t).toISOString();
  const QUARTER = 15 * 60_000;
  const now = Date.now();
  // Recorded since two weeks ago, as the history below is, not since this demo started.
  db.prepare(
    `UPDATE _migrations SET applied_at = ? WHERE (feature = 'sessions' AND id = '031-activity')
       OR (feature = 'tickets' AND id = '009-history')`,
  ).run(iso(now - 14 * 86_400_000));
  const top = sessions.filter((s) => s.parentId === null);
  for (const s of top) {
    const children = sessions.filter((c) => c.parentId === s.id);
    const count = 2 + Math.floor(rand() * 6);
    for (let i = 0; i < count; i++) {
      const day = new Date(now - Math.floor(rand() * 14) * 86_400_000);
      // Weekends are quiet: most work lands on weekdays.
      if ((day.getDay() === 0 || day.getDay() === 6) && rand() < 0.8) continue;
      day.setHours(8 + Math.floor(rand() * 10), Math.floor(rand() * 60), 0, 0);
      const start = day.getTime();
      const end = Math.min(start + (20 + Math.floor(rand() * 130)) * 60_000, now - 60 * 60_000);
      if (end <= start) continue;
      span.run(s.id, s.projectId, null, "running", iso(start), iso(end));
      const failed = rand() < 0.08;
      span.run(s.id, s.projectId, null, failed ? "error" : "idle", iso(end), iso(end + 5 * 60_000));
      for (const c of children) {
        if (rand() < 0.5) continue;
        const cs = start + Math.floor(rand() * (end - start) * 0.5);
        span.run(c.id, s.projectId, s.id, "running", iso(cs), iso(Math.min(end, cs + 40 * 60_000)));
      }
      for (let t = start - (start % QUARTER); t < end; t += QUARTER) {
        cost.run(s.id, s.projectId, iso(t), Math.round((0.04 + rand() * 0.32) * 100) / 100);
      }
    }
  }
  const change = db.prepare(
    "INSERT INTO tickets_history (ticket_id, project_id, at, state, category, prev_state, prev_category) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  for (const t of tickets) {
    if (t.category !== "done") continue;
    const at = new Date(now - Math.floor(rand() * 13) * 86_400_000);
    at.setHours(9 + Math.floor(rand() * 9), Math.floor(rand() * 60), 0, 0);
    change.run(
      t.id,
      t.projectId,
      iso(Math.min(at.getTime(), now - 30 * 60_000)),
      t.state,
      "done",
      "In progress",
      "open",
    );
  }
}

/**
 * acme/billing-api #412 (T-1) in full for its Pull request tab (ticket-page.md 6): a
 * description, comments (one with HTML that must stay text), an approval and a changes
 * request with two threads, commits by two authors, a force-push, a label, and checks with
 * a failing step.
 */
/** A PNG of a few bands of colour, `w`×`h`: a stand-in screenshot for the demo's PR. */
function demoPng(w: number, h: number): Uint8Array {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), 8 + data.length);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const bands = [
    [226, 232, 240],
    [148, 163, 184],
    [59, 130, 246],
    [241, 245, 249],
  ];
  const rows = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const [r, g, b] = bands[Math.floor((y / h) * bands.length)]!;
    for (let x = 0; x < w; x++) rows.set([r!, g!, b!], y * (w * 3 + 1) + 1 + x * 3);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * #412's head as a real commit of billing-api, on no branch, so a session on it gets its code
 * (pr-session.md). Every other PR's commit is made up: starting one shows the refusal.
 */
function commitPr412(folder: string): string {
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", folder, ...args], { encoding: "utf8" }).trim();
  git("checkout", "-q", "--detach");
  for (const file of PR412_FILES) {
    const lines = (file.patch ?? "").split("\n").filter((l) => /^[+ ]/.test(l));
    write(join(folder, file.path), `${lines.map((l) => l.slice(1)).join("\n")}\n`);
  }
  git("add", ".");
  git(
    "-c",
    "user.name=Marta",
    "-c",
    "user.email=marta@example.com",
    "commit",
    "-q",
    "-m",
    "Take the key before inserting",
  );
  const head = git("rev-parse", "HEAD");
  git("checkout", "-q", "main");
  return head;
}

function seedPr412(
  gh: NonNullable<typeof github>,
  ago: (hours: number) => number,
  head: string | undefined,
) {
  const R = "acme/billing-api";
  const N = 412;
  const DEMO_UPLOAD = "7d1c3a52-6f0e-4b8e-9a51-2f4c8d9e0b13";
  gh.detail(R, N, {
    author: "ann-example",
    createdAt: ago(3),
    additions: 214,
    deletions: 37,
    changedFiles: PR412_FILES.length,
    mergeable: "MERGEABLE",
    mergeState: "UNSTABLE",
    body: [
      "## What",
      "",
      "`POST /invoices` takes an `Idempotency-Key` header. A retried request with the same key",
      "gets the first response back instead of a second invoice.",
      "",
      "## How",
      "",
      "- `src/idempotency.ts` stores key → response for 24 h (Postgres, `idempotency_keys`).",
      "- The route checks the key before inserting; a key reused with another body answers `422`.",
      "- Migration `0042_idempotency_keys.sql`.",
      "",
      "## Testing",
      "",
      "- [x] Unit tests for the store",
      "- [ ] Load test with retries (follow-up)",
      "",
      "## Screenshots",
      "",
      `<img width="640" alt="The invoice list after a retried request" src="https://github.com/user-attachments/assets/${DEMO_UPLOAD}" />`,
      "",
      "The retry, recorded: [retry.mp4](https://github.com/acme/billing-api/raw/pr-media/t-1/retry.mp4)",
      "",
      "Closes T-1.",
    ].join("\n"),
  });
  // Media in the description (T-71): an upload the fake serves, and a video it doesn't have.
  gh.upload(DEMO_UPLOAD, demoPng(640, 360));
  const ann = { name: "Ann Example", login: "ann-example" };
  const marta = { name: "Marta Kowalski", login: "marta-k" };
  gh.files(R, N, PR412_FILES);
  gh.label(R, N, { actor: "ann-example", at: ago(3), name: "payments", color: "0e8a16" });
  const first = gh.commit(R, N, {
    headline: "Add idempotency key store",
    body: "Keys live 24 h; the response is stored as JSON.",
    author: ann,
    at: ago(2.9),
    checks: "SUCCESS",
  });
  gh.commit(R, N, {
    headline: "Check Idempotency-Key in POST /invoices",
    author: ann,
    at: ago(2.8),
    checks: "SUCCESS",
  });
  gh.comment(R, N, {
    author: "lee-ops",
    at: ago(2.5),
    body:
      "Does this need a migration on the read replica too? Pasting what the old spike " +
      "rendered, for reference:\n\n<img src=x onerror=alert(1)>\n<script>alert(1)</script>\n\n" +
      "(that should show as text, not run)",
  });
  gh.reviewWithThreads(R, N, {
    author: "priya-s",
    state: "APPROVED",
    at: ago(2.2),
    body: "Store looks good to me.",
  });
  gh.reviewWithThreads(R, N, {
    author: "marta-k",
    state: "CHANGES_REQUESTED",
    at: ago(2),
    body: "Two things before this goes in: expiry and a race on concurrent retries.",
    threads: [
      {
        path: "src/idempotency.ts",
        line: 18,
        resolved: true,
        resolvedBy: "ann-example",
        diffHunk: PR412_STORE_HUNK,
        comments: [
          { body: "Nothing expires these rows. Add `expires_at` and a cleanup?", at: ago(2) },
          {
            author: "ann-example",
            body: "Added `expires_at` (24 h) and a nightly job.",
            at: ago(1.6),
          },
        ],
      },
      {
        path: "src/routes/invoices.ts",
        line: 9,
        diffHunk: PR412_ROUTE_HUNK,
        comments: [
          {
            body:
              "Two retries arriving together both miss `recall` and both insert. Take the key " +
              "with `insert … on conflict do nothing` first?",
            at: ago(2),
          },
          { author: "ann-example", body: "Good catch, on it.", at: ago(1.5) },
          { author: "lee-ops", body: "+1, we saw exactly this on the payments API.", at: ago(1.4) },
        ],
      },
    ],
  });
  gh.forcePush(R, N, {
    actor: "ann-example",
    at: ago(1.2),
    before: first.slice(0, 7),
    after: "9c1e0b4",
  });
  gh.commit(R, N, {
    headline: "Expire idempotency keys after 24 h",
    author: ann,
    at: ago(1.1),
    checks: "SUCCESS",
  });
  gh.commit(R, N, {
    headline: "Take the key before inserting",
    body: "insert … on conflict do nothing, so concurrent retries can't both insert.",
    author: marta,
    at: ago(0.8),
    checks: "FAILURE",
    ...(head ? { oid: head } : {}),
  });
  gh.comment(R, N, {
    author: "ann-example",
    at: ago(0.6),
    body: "Pushed the fix for the race. CI's `test (node 24)` fails on a fixture; looking.",
  });
  const run = (minutes: number) => ago(0.8) + minutes * 60_000;
  gh.checkRun(R, N, {
    name: "test (node 24)",
    workflow: "CI",
    conclusion: "FAILURE",
    startedAt: run(1),
    completedAt: run(4),
    title: "1 failing test",
    steps: [
      { name: "Set up job" },
      { name: "Checkout" },
      { name: "Install pnpm" },
      { name: "pnpm install" },
      { name: "Run pnpm test", conclusion: "FAILURE" },
      { name: "Upload coverage", conclusion: "SKIPPED" },
    ],
  });
  gh.checkRun(R, N, {
    name: "lint",
    workflow: "CI",
    startedAt: run(1),
    completedAt: run(2),
    steps: [{ name: "Set up job" }, { name: "pnpm lint" }],
  });
  gh.checkRun(R, N, {
    name: "typecheck",
    workflow: "CI",
    startedAt: run(1),
    completedAt: run(3),
    steps: [{ name: "Set up job" }, { name: "pnpm typecheck" }],
  });
  gh.checkRun(R, N, {
    name: "Deploy preview",
    app: "Vercel",
    status: "IN_PROGRESS",
    startedAt: run(2),
    url: "https://vercel.com/acme/billing-api/deployments",
  });
  gh.statusContext(R, N, {
    context: "codecov/patch",
    state: "SUCCESS",
    at: run(5),
    description: "92.4% of diff hit (target 80%)",
    url: "https://app.codecov.io/gh/acme/billing-api/pull/412",
  });
}

/** acme/billing-api #405 (T-2), a draft with checks running: a small detail. */
function seedPr405(gh: NonNullable<typeof github>, ago: (hours: number) => number) {
  const R = "acme/billing-api";
  const N = 405;
  gh.detail(R, N, {
    author: "ann-example",
    createdAt: ago(1),
    additions: 19,
    deletions: 1,
    changedFiles: PR405_FILES.length,
    mergeable: "UNKNOWN",
    mergeState: "DRAFT",
    body: "Draft: sends the first dunning reminder 3 days after an invoice is due.\n\nTodo: templates.",
  });
  gh.files(R, N, PR405_FILES);
  gh.commit(R, N, {
    headline: "Schedule dunning reminders",
    author: { name: "Ann Example", login: "ann-example" },
    at: ago(0.9),
    checks: "PENDING",
  });
  gh.comment(R, N, { author: "priya-s", at: ago(0.5), body: "Will the copy come from the CMS?" });
  gh.checkRun(R, N, { name: "lint", workflow: "CI", startedAt: ago(0.3), completedAt: ago(0.28) });
  gh.checkRun(R, N, {
    name: "test (node 24)",
    workflow: "CI",
    status: "IN_PROGRESS",
    startedAt: ago(0.25),
  });
}

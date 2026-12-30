// Manual end-to-end check of T-105's MCP listing (docs/specs/mcp-servers.md):
// does the installed `claude` list, switch and reconnect MCP servers through the
// Agent SDK the way dev-hub's mcp module expects, with no model turn and no
// sign-in? Runs the real `claude` on a scratch config folder and a scratch git
// repo (HOME stays yours, since the keychain lives there; Claude Code reads only the scratch
// config folder), with two made-up servers: "acme-remote" (a local OAuth-protected HTTP
// server, so needs-auth) and "acme-broken" (a command that doesn't exist, so
// failed). It never touches ~/.claude, ~/.claude.json or ~/.dev-hub, and it is
// no test: `vp test` doesn't run it.
//
//   node main.ts              (CLAUDE_BIN=/path/to/claude to name the binary)
//
// Other servers the machine's environment adds (a `dynamic` one) may show too.
//
// Then signs in to "acme-remote" through the SDK's untyped `mcpAuthenticate` the way
// dev-hub's sign-in does, following the address it gives with fetch as a browser would,
// checks the server is connected in a new query, and signs out with `mcpClearAuth`.
//
// Prints each server's name, status and scope only; never a config value or an address.
// On macOS the sign-in leaves a keychain entry for the scratch config folder, named at
// the end so you can delete it; this script never deletes a keychain entry.

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";

/** A port nothing listens on now (a leftover server may hold the default one). */
function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

const claude =
  process.env.CLAUDE_BIN ?? execFileSync("which", ["claude"], { encoding: "utf8" }).trim();
const port = await freePort();
const scratch = mkdtempSync(join(tmpdir(), "dh-mcp-spike-"));
const config = join(scratch, "config");
const repo = join(scratch, "repo");
mkdirSync(config);
mkdirSync(repo);
const env = {
  ...process.env,
  ANTHROPIC_API_KEY: undefined,
  CLAUDE_CONFIG_DIR: config,
};
const run = (...args: string[]) =>
  execFileSync("git", args, {
    cwd: repo,
    env: {
      ...env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
    },
  });
run("init", "-q");
run("commit", "-q", "--allow-empty", "-m", "init");

const server = spawn(
  process.execPath,
  [join(import.meta.dirname, "fake-oauth-mcp.ts"), String(port)],
  {
    stdio: process.env.FAKE_LOG ? "inherit" : "ignore",
  },
);
await new Promise((resolve) => setTimeout(resolve, 500));

const add = (name: string, json: unknown) =>
  execFileSync(claude, ["mcp", "add-json", "-s", "user", name, "-"], {
    input: JSON.stringify(json),
    env,
    cwd: repo,
  });
add("acme-remote", { type: "http", url: `http://127.0.0.1:${port}/mcp` });
add("acme-broken", { type: "stdio", command: "/nonexistent/acme-mcp", args: [] });

/** A prompt-less query: its input never yields, so no model turn happens. */
function open() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const never = {
    [Symbol.asyncIterator]: () => ({
      next: () => gate.then(() => ({ done: true as const, value: undefined })),
    }),
  };
  const q = query({
    prompt: never as never,
    options: {
      cwd: repo,
      env,
      pathToClaudeCodeExecutable: claude,
      settingSources: ["user", "project", "local"],
      persistSession: false,
      settings: { disableAllHooks: true },
      tools: [],
    },
  });
  /** Polls until no server is pending, or 10 s have passed. */
  const settled = async () => {
    const until = Date.now() + 10_000;
    for (;;) {
      const list = await q.mcpServerStatus();
      if (!list.some((s) => s.status === "pending") || Date.now() > until) return list;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  };
  const show = async (label: string) => {
    const list = await settled();
    console.log(label, list.map((s) => `${s.name}=${s.status}(${s.source ?? s.scope})`).join(" "));
    return list;
  };
  return {
    q,
    show,
    settled,
    close() {
      release();
      q.close();
    },
  };
}

let failed = false;
const expectStatus = (list: { name: string; status: string }[], name: string, status: string) => {
  const got = list.find((s) => s.name === name)?.status;
  if (got !== status) {
    failed = true;
    console.log(`  EXPECTED ${name} to be ${status}, got ${got}`);
  }
};

// Sign in first, on a query of its own: the methods are in the SDK's runtime, not its types.
const signer = open();
try {
  const auth = signer.q as unknown as {
    mcpAuthenticate(name: string): Promise<{ authUrl?: string; requiresUserAction?: boolean }>;
    mcpClearAuth(name: string): Promise<unknown>;
  };
  const started = await auth.mcpAuthenticate("acme-remote");
  console.log(
    "sign-in started; needs the person:",
    started.requiresUserAction,
    JSON.stringify(Object.keys(started)),
  );
  if (!started.authUrl) throw new Error("no sign-in address");
  // The browser's part: the fake server approves and redirects to where the CLI listens.
  const approved = await fetch(started.authUrl, { redirect: "manual" });
  const back = approved.headers.get("location");
  if (!back) throw new Error("the authorize step didn't redirect");
  const landed = await fetch(back);
  console.log(
    "the CLI's callback answered",
    landed.status,
    (await landed.text())
      .replace(/<style.*?<\/style>/gs, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .slice(0, 200),
  );
  // The code exchange takes a moment.
  for (let i = 0; i < 20; i++) {
    if (
      (await signer.q.mcpServerStatus()).find((x) => x.name === "acme-remote")?.status ===
      "connected"
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  expectStatus(await signer.show("signed in (same query):"), "acme-remote", "connected");
  const again = open();
  expectStatus(await again.show("signed in (new query):"), "acme-remote", "connected");
  again.close();
  await auth.mcpClearAuth("acme-remote");
  expectStatus(await signer.show("signed out:"), "acme-remote", "needs-auth");
  const after = open();
  expectStatus(await after.show("signed out (new query):"), "acme-remote", "needs-auth");
  after.close();
} finally {
  signer.close();
}

const main = open();
const q = main.q;
const show = main.show;
try {
  const first = await show("listed:     ");
  expectStatus(first, "acme-remote", "needs-auth");
  expectStatus(first, "acme-broken", "failed");
  await q.toggleMcpServer("acme-broken", false);
  expectStatus(await show("toggled off:"), "acme-broken", "disabled");
  await q.reconnectMcpServer("acme-broken").then(
    () => {
      failed = true;
      console.log("  EXPECTED reconnect of a disabled server to be refused");
    },
    () => console.log("reconnect of a disabled server refused, as expected"),
  );
  // Switching a server on connects it, so a server that can't start makes the request
  // fail even though the switch was saved: dev-hub reads the list after instead.
  await q
    .toggleMcpServer("acme-broken", true)
    .catch(() => console.log("switching it on threw, as a failing server does"));
  expectStatus(await show("back on:    "), "acme-broken", "failed");

  // Add and remove, as dev-hub does: `claude mcp add-json` with the JSON on standard input
  // (never in argv), then `claude mcp remove`. A running session loads neither; a new query
  // sees them.
  add("acme-added", { command: "/nonexistent/acme-added", args: ["--flag"] });
  const afterAdd = open();
  expectStatus(await afterAdd.show("after add:  "), "acme-added", "failed");
  afterAdd.close();
  execFileSync(claude, ["mcp", "remove", "-s", "user", "acme-added"], { env, cwd: repo });
  const afterRemove = open();
  const gone = await afterRemove.show("after remove:");
  afterRemove.close();
  if (gone.some((x) => x.name === "acme-added")) {
    failed = true;
    console.log("  EXPECTED acme-added to be gone after remove");
  }
} finally {
  main.close();
  server.kill();
  await new Promise((resolve) => setTimeout(resolve, 500));
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
// Claude Code names a config folder's keychain entry by the first 8 hex of its sha256.
const hashes = new Set(
  [config, realpathSync.native(tmpdir()) + config.slice(tmpdir().length)].map((dir) =>
    createHash("sha256").update(dir).digest("hex").slice(0, 8),
  ),
);
if (process.platform === "darwin") {
  console.log(
    "A keychain entry may remain; delete it yourself if you like (Keychain Access, or `security delete-generic-password -s <name>`):",
    [...hashes].map((h) => `Claude Code-credentials-${h}`).join(" or "),
  );
}
console.log(failed ? "FAILED" : "ok");
process.exit(failed ? 1 : 0);

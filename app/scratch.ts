// A dev-hub on a scratch home with Claude replaced by the fake SDK: no real
// sessions, no sign-in, no paid calls. The stress scenario (stress.ts) and the
// demo data (demo.ts) run on it. It never uses ~/.dev-hub or ~/.dev-hub-dev.

import { existsSync, mkdtempSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { createVerbContext } from "@dev-hub/core";
import { startServer } from "@dev-hub/core/server";
import { createFakeQuery } from "@dev-hub/feature-sessions/fake-sdk";
import { createSessionsFeature } from "@dev-hub/feature-sessions";
import { createHub, installedNames, loadFeatures } from "./hub.ts";
import { terminalPairing } from "./pairing.ts";

// The native form gives the folder's real letter case, so `~/.Dev-Hub` on a
// case-insensitive disk is caught too.
const real = (path: string) => (existsSync(path) ? realpathSync.native(path) : path);

/** The kept data folder (`.dev-hub` or `.dev-hub-dev`) that `home` is or sits in, if any. */
export function keptFolder(home: string, userHome: string = homedir()): string | undefined {
  return [".dev-hub", ".dev-hub-dev"].find((kept) => {
    const folder = real(join(userHome, kept));
    return real(home) === folder || real(home).startsWith(folder + sep);
  });
}

/**
 * DEV_HUB_HOME, or a new folder under the OS temp dir when it is unset or
 * empty. Exits when it is the daily or development data, or inside either.
 */
export function scratchHome(tool: string): string {
  const home = resolve(
    process.env.DEV_HUB_HOME || mkdtempSync(join(realpathSync(tmpdir()), `dev-hub-${tool}-`)),
  );
  const kept = keptFolder(home);
  if (kept) fail(tool, `refusing to use ~/${kept}; set a scratch DEV_HUB_HOME`);
  return home;
}

export function fail(tool: string, message: string): never {
  console.error(`dev-hub ${tool}: ${message}`);
  process.exit(1);
}

/**
 * Starts the server on `home` with every installed feature, the sessions
 * feature on the fake SDK. The user's enabled list in `home` decides what runs.
 */
export async function startScratchHub(tool: string, home: string, port: number) {
  process.env.DEV_HUB_HOME = home;
  // Claude's own config folder too, so the harness shows (and edits) the
  // scratch one, not the developer's ~/.claude.
  process.env.CLAUDE_CONFIG_DIR = join(home, "claude");
  process.env.DEV_HUB_SHUTDOWN_WAIT_MS = "0";
  const webDir = join(import.meta.dirname, "..", "web", "dist");
  if (!existsSync(join(webDir, "index.html"))) {
    fail(tool, `the UI isn't built; run \`pnpm ${tool}\` (it builds web/dist first)`);
  }
  const fake = createFakeQuery(undefined, {
    email: `${tool}@example.com`,
    subscriptionType: "max",
  } as Parameters<typeof createFakeQuery>[1]);
  // Connectors, when installed, with Linear on two fake workspaces: a scratch hub never
  // reaches the real one.
  const linear = installedNames().includes("connectors") ? await fakeLinear() : undefined;
  // GitHub, when pulls is installed, on the fake gh: never the person's own.
  const github = installedNames().includes("pulls") ? await fakeGitHubFeature() : undefined;
  // Sessions' git branches (sessions' gitBranch), by Claude session id, as transcripts would say.
  const branches = new Map<string, string>();
  const sessionInfo = async (id: string) =>
    branches.has(id) ? { gitBranch: branches.get(id) } : undefined;
  const installed = (await loadFeatures(installedNames())).map((f) =>
    f.name === "sessions"
      ? createSessionsFeature({ query: fake.query, claudePath: () => "claude (fake)", sessionInfo })
      : f.name === "connectors" && linear
        ? linear.feature
        : f.name === "pulls" && github
          ? github.feature
          : f,
  );
  const hub = await createHub({
    dbPath: join(home, "dev-hub.db"),
    installed,
    filesRoot: join(home, "files"),
  });
  if (!hub.registry.features.has("sessions")) {
    fail(tool, `the sessions feature isn't enabled (${home}/features.json, else the repo's)`);
  }
  // Its pairing link goes to stdout, to the agent or person that started this instance (ADR 0006).
  const pairing = terminalPairing({
    file: join(home, "paired-browsers.json"),
    base: `http://localhost:${port}`,
    toStdout: true,
  });
  const server = await startServer({ ...hub, port, pairing, webDir, liveUi: true });
  const call = createVerbContext(hub).call!;

  async function shutdown() {
    await hub.stop();
    await server.close();
    hub.db.close();
    process.exit(0);
  }
  return { hub, server, pairing, fake, linear, github: github?.fake, branches, call, shutdown };
}

/** The pulls feature on an in-memory GitHub; loaded by package name, as the composition root does. */
async function fakeGitHubFeature() {
  type Fake = { gh: unknown; [method: string]: any };
  const { fakeGitHub } = (await import("@dev-hub/feature-pulls/fake-gh" as string)) as {
    fakeGitHub: (o?: { login?: string }) => Fake;
  };
  const { createPullsFeature } = (await import("@dev-hub/feature-pulls" as string)) as {
    createPullsFeature: (o: {
      gh: unknown;
      fetch: unknown;
      fetchHead: () => Promise<void>;
    }) => Awaited<ReturnType<typeof loadFeatures>>[0];
  };
  const fake = fakeGitHub({ login: "ann-example" });
  // Nothing reaches the network: a PR's code is there only when the demo committed it.
  const fetchHead = async () => {};
  return { fake, feature: createPullsFeature({ gh: fake.gh, fetch: fake.fetch, fetchHead }) };
}

/** The keys the scratch hub's fake Linear accepts; fake, and printed for the demo's form. */
export const FAKE_LINEAR_KEYS = { acme: "lin_api_demo_acme", side: "lin_api_demo_side" };

/**
 * The connectors feature with Linear on two in-memory workspaces (Acme and Side Co),
 * each answering to its own fake key. Loaded by package name, as the
 * composition root loads features.
 */
async function fakeLinear() {
  type Fake = {
    fetch: (url: string, init: { headers: Record<string, string> }) => Promise<unknown>;
    addKey: (key: string, name?: string) => { id: string; name: string };
    [method: string]: any;
  };
  const { createFakeLinear } = (await import(
    "@dev-hub/feature-connectors/fake-linear" as string
  )) as {
    createFakeLinear: (o?: { org?: { id: string; name: string; urlKey: string } }) => Fake;
  };
  const { createConnectorsFeature } = (await import("@dev-hub/feature-connectors" as string)) as {
    createConnectorsFeature: (o: { fetch: unknown }) => Awaited<ReturnType<typeof loadFeatures>>[0];
  };
  const acme = createFakeLinear();
  const side = createFakeLinear({
    org: { id: "5d1c0b2a-9e8f-4c7d-a6b5-3e2f1a0b9c8d", name: "Side Co", urlKey: "side" },
  });
  const fetch = (url: string, init: { headers: Record<string, string> }) =>
    (init.headers.Authorization === FAKE_LINEAR_KEYS.side ? side : acme).fetch(url, init);
  return { acme, side, feature: createConnectorsFeature({ fetch }) };
}

/**
 * Whether `home` can be seeded: "empty" (missing or empty), "ours" (it holds
 * `marker`, left by an earlier run, so it may be wiped), or why not.
 */
export function seedable(home: string, marker: string): "empty" | "ours" | { refuse: string } {
  if (!existsSync(home)) return "empty";
  if (!statSync(home).isDirectory()) return { refuse: `${home} is not a folder` };
  if (readdirSync(home).length === 0) return "empty";
  if (existsSync(join(home, marker))) return "ours";
  return { refuse: `${home} has other data; use an empty folder` };
}

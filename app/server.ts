// Starts dev-hub in one of two modes:
//
//   daily  `pnpm start` = build the UI, then `node app/server.ts`. One process
//          serves the API and the built UI on DEV_HUB_PORT (default 5280),
//          with data in DEV_HUB_HOME (default ~/.dev-hub). No file watching;
//          stopping lets running turns finish first (up to 10 minutes).
//   dev    `pnpm dev` = `node --watch app/server.ts --dev` beside Vite's dev
//          server (5273). API only, on DEV_HUB_PORT (default 5274), with data
//          in DEV_HUB_HOME (default ~/.dev-hub-dev), so building dev-hub
//          never touches the daily instance's sessions. Stops at once.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_PORT, openSecretBackend, startServer } from "@dev-hub/core/server";
import { createHub, publishUrl } from "./hub.ts";
import { terminalPairing } from "./pairing.ts";

const DAILY_PORT = 5280;
const SHUTDOWN_WAIT_MS = 10 * 60_000;

const dev = process.argv.includes("--dev");
const webDir = join(import.meta.dirname, "..", "web", "dist");

// Every reader of DEV_HUB_HOME (database, attachments) sees the mode's folder.
const dataDir = (process.env.DEV_HUB_HOME ??= join(homedir(), dev ? ".dev-hub-dev" : ".dev-hub"));
// The sessions feature reads this when it stops (0: stop at once).
process.env.DEV_HUB_SHUTDOWN_WAIT_MS ??= String(dev ? 0 : SHUTDOWN_WAIT_MS);

if (!dev && !existsSync(join(webDir, "index.html"))) {
  console.error("dev-hub: the UI isn't built; run `pnpm start` (it builds web/dist first)");
  process.exit(1);
}

// Secrets (ADR 0001): the Keychain on macOS, `secrets.json` (0600) in the data folder elsewhere
// and for a scratch home, which is any folder but dev-hub's own two (a live check's; told by
// the folder, not by DEV_HUB_HOME being set, since a dev-hub started from a session inherits
// that). DEV_HUB_SECRETS=keychain|file|memory overrides.
const scratch = ![".dev-hub", ".dev-hub-dev"].some(
  (own) => resolve(dataDir) === join(homedir(), own),
);
const secrets = openSecretBackend({ home: dataDir, scratch, asked: process.env.DEV_HUB_SECRETS });
const hub = await createHub({ secrets, filesRoot: join(dataDir, "files") });
const port = Number(process.env.DEV_HUB_PORT ?? (dev ? DEFAULT_PORT : DAILY_PORT));
// Only a paired browser's calls are the person's (ADR 0006); its link goes to this terminal only.
const pairing = terminalPairing({
  file: join(dataDir, "paired-browsers.json"),
  base: `http://localhost:${dev ? 5273 : port}`,
  // Never stdout as such: on any home it may be piped to a log a session can read.
  toStdout: false,
});
const server = await startServer({ ...hub, port, pairing, webDir: dev ? undefined : webDir });
// Before any session launches (start-up leaves none running): they inherit it.
publishUrl(server.port);
const home = dataDir.replace(homedir(), "~");
console.log(
  dev
    ? `dev-hub (development) API on http://localhost:${server.port}, UI on http://localhost:5273\n` +
        `  data: ${home}`
    : `dev-hub (daily) on http://localhost:${server.port}\n  data: ${home}`,
);
console.log(`  features: ${hub.features.map((f) => f.name).join(", ")}`);
console.log(`  secrets: ${secrets.kind === "file" ? join(home, "secrets.json") : secrets.kind}`);
if (pairing.paired() === 0) pairing.showLink();
else
  console.log(`  browsers paired: ${pairing.paired()} (pair another from its own pairing screen)`);

// First signal: refuse new turns, let the features stop (sessions wait for
// running turns), then close. A second signal makes the features stop now
// (the sessions feature listens for it); a third exits at once.
let signals = 0;
async function shutdown() {
  signals += 1;
  if (signals === 2) console.log("dev-hub: stopping now");
  if (signals >= 3) process.exit(1);
  if (signals > 1) return;
  console.log("dev-hub: stopping (new turns are refused)");
  server.refuseChanges();
  await hub.stop();
  await server.close();
  hub.db.close();
  console.log("dev-hub: stopped");
  process.exit(0);
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

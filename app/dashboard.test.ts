// The dashboard (T-116) over the real features it reads, wired as the composition root
// wires them: its own tests use stand-ins, so a source verb whose output changed shape
// would pass them and show only at runtime, as "unavailable" on every row. Here every
// source runs for real (the Agent SDK and GitHub fake), and a row names no unavailable
// source. Runs only while the dashboard and its sources are installed.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createVerbContext, type Feature } from "@dev-hub/core";
import { createSessionsFeature } from "@dev-hub/feature-sessions";
import { createFakeQuery, fakeCatalog } from "@dev-hub/feature-sessions/fake-sdk";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { createHub, installedNames, loadFeatures } from "./hub.ts";

const SOURCES = ["tickets", "pulls", "hiring", "schedules", "triggers"];
const NEEDED = ["projects", "sessions", "harness", "library", "dashboard", ...SOURCES];
const installed = installedNames();
const all = NEEDED.every((n) => installed.includes(n));

const homes: string[] = [];
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  vi.unstubAllEnvs();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

async function dashboardHub() {
  const home = mkdtempSync(join(tmpdir(), "dev-hub-dashboard-"));
  homes.push(home);
  vi.stubEnv("DEV_HUB_HOME", home);
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(home, "claude-home"));
  const { fakeGitHub } = (await import("@dev-hub/feature-pulls/fake-gh" as string)) as {
    fakeGitHub: () => { gh: unknown };
  };
  const { createPullsFeature } = (await import("@dev-hub/feature-pulls" as string)) as {
    createPullsFeature: (o: { gh: unknown }) => Feature;
  };
  const others = await loadFeatures(
    NEEDED.filter((n) => n !== "sessions" && n !== "pulls" && installed.includes(n)),
  );
  const featuresFile = join(home, "default.json");
  writeFileSync(featuresFile, JSON.stringify({ enabled: NEEDED }));
  const h = await createHub({
    dbPath: ":memory:",
    featuresFile,
    enabledFile: join(home, "features.json"),
    installed: [
      ...others,
      createSessionsFeature({
        query: createFakeQuery(fakeCatalog, { email: "a@example.com" } as never).query,
        claudePath: () => "/bin/claude",
      }),
      createPullsFeature({ gh: fakeGitHub().gh }),
    ],
  });
  stops.push(h.stop);
  const ctx = createVerbContext({ registry: h.registry, db: h.db, bus: h.bus });
  const call = async <T = Record<string, any>>(name: string, input: unknown) =>
    (await ctx.call!(name, input)) as T;
  const work = join(home, "work");
  mkdirSync(work);
  const { project } = await call<{ project: { id: string } }>("projects.add", { path: work });
  return { call, projectId: project.id, running: h.features.map((f) => f.name) };
}

type Row = { id: string; unavailable: { source: string; reason: string }[] } & Record<
  string,
  unknown
>;

it.runIf(all)("reads every running source's real output, naming none unavailable", async () => {
  const h = await dashboardHub();
  expect(h.running).toEqual(expect.arrayContaining(NEEDED));
  await h.call("sessions.start", { projectId: h.projectId, prompt: "Look around" });
  // pulls learns of a project from projects.added, on its own time; the dashboard's live rows
  // re-read it after that event, so wait as they do.
  await vi.waitFor(() => h.call("pulls.forProject", { projectId: h.projectId }));

  const { ticket } = await h.call<{ ticket: { id: string } }>("tickets.create", {
    projectId: h.projectId,
    title: "Add search",
  });
  await h.call("tickets.update", { projectId: h.projectId, ticketId: ticket.id, state: "done" });

  const now = await h.call<{ projects: Row[]; sources: Record<string, string> }>(
    "dashboard.now",
    {},
  );
  for (const source of SOURCES) expect(now.sources[source]).toBe("on");
  const row = now.projects.find((p) => p.id === h.projectId)!;
  expect(row.unavailable).toEqual([]);
  expect(row).toMatchObject({
    sessions: expect.objectContaining({ open: 1 }),
    tickets: expect.objectContaining({ open: 0 }),
    // Its folder has no GitHub remote: no PRs to count, which isn't 0.
    pulls: null,
    hiring: expect.any(Object),
    schedules: expect.any(Object),
  });

  const to = new Date(Date.now() + 3_600_000).toISOString();
  const from = new Date(Date.now() - 86_400_000).toISOString();
  const series = await h.call<{ projects: Row[] }>("dashboard.series", { from, to });
  const history = series.projects.find((p) => p.id === h.projectId)!;
  expect(history.unavailable).toEqual([]);
  expect(history.sessionsStarted).toHaveLength(1);
  expect(history.ticketsDone).toHaveLength(1);
  expect(history.ticketsOpened).toHaveLength(1);
  expect((history.marks as { kind: string }[]).map((m) => m.kind)).toContain("ticket");
  expect(history.prsMerged).toBeNull();
  // Recording began as this hub's database was made.
  expect(Date.parse(history.sessionsSince as string)).toBeGreaterThan(Date.now() - 60_000);
  expect(Date.parse(history.ticketsSince as string)).toBeGreaterThan(Date.now() - 60_000);
});

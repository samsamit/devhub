// Schedules (D19) end to end, wired as the composition root wires them: real
// projects and sessions on a fake Agent SDK, the schedules feature on a clock
// the test moves. What the feature's own tests fake is real here: that
// sessions.start and sessions.setPermissionMode take what a run sends them.
// Runs only while `schedules` is installed, so removing the feature keeps the
// suite green.

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEventBus,
  createFeatureRuntime,
  createRegistry,
  createVerbContext,
  resolveEnabled,
  openDatabase,
  type Feature,
  type FeatureRuntime,
} from "@dev-hub/core";
import { createSessionsFeature } from "@dev-hub/feature-sessions";
import { createFakeQuery, fakeCatalog } from "@dev-hub/feature-sessions/fake-sdk";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { installedNames, loadFeatures } from "./hub.ts";

const installed = await loadFeatures(installedNames());
const schedulesInstalled = resolveEnabled(installed, ["schedules"]).features.some(
  (f) => f.name === "schedules",
);

type Session = {
  id: string;
  title: string;
  projectId: string;
  permissionMode: string;
  startedBy: string | null;
};
type Schedule = { id: string; projectId: string; lastRun: { sessionId: string | null } | null };

const homes: string[] = [];
const runtimes: FeatureRuntime[] = [];
afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.stop();
  vi.unstubAllEnvs();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

const MINUTE = 60_000;

async function schedulesHub() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-schedules-e2e-")));
  homes.push(home);
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(home, "claude-home"));
  vi.stubEnv("DEV_HUB_HOME", home);
  const fake = createFakeQuery(fakeCatalog, { email: "a@example.com" } as never);
  const sessions = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
  // A clock moved by hand: `pass` fires the timers that came due.
  let now = new Date(2026, 10, 26, 9, 0).getTime();
  const timers = new Map<number, { at: number; run: () => void }>();
  let seq = 0;
  const clock = {
    now: () => now,
    setTimer: (run: () => void, ms: number) => {
      timers.set(++seq, { at: now + ms, run });
      return seq;
    },
    clearTimer: (timer: unknown) => void timers.delete(timer as number),
  };
  // The schedules package is loaded by name, as the composition root does.
  const { createSchedulesFeature } = (await import("@dev-hub/feature-schedules" as string)) as {
    createSchedulesFeature: (o: { clock: typeof clock }) => Feature;
  };
  const wanted = ["projects", "sessions", "schedules"];
  const others = installed.filter((f) => f.name === "projects");
  const { features } = resolveEnabled(
    [...others, sessions, createSchedulesFeature({ clock })],
    wanted,
  );
  const registry = createRegistry([]);
  const db = openDatabase(":memory:");
  const bus = createEventBus();
  const runtime = createFeatureRuntime({ registry, db, bus });
  runtimes.push(runtime);
  await runtime.apply(features);
  const ctx = createVerbContext({ registry, db, bus });
  const call = async <T = Record<string, any>>(name: string, input: unknown) =>
    (await ctx.call!(name, input)) as T;
  mkdirSync(join(home, "work"));
  const { project } = await call<{ project: { id: string } }>("projects.add", {
    path: join(home, "work"),
  });
  const sessionsNow = async () =>
    (await call<{ sessions: Session[] }>("sessions.list", { projectId: project.id })).sessions;
  return {
    ctx,
    call,
    projectId: project.id,
    sessionsNow,
    pass(ms: number) {
      now += ms;
      for (const [id, timer] of timers) {
        if (timer.at > now) continue;
        timers.delete(id);
        timer.run();
      }
    },
  };
}

describe.skipIf(!schedulesInstalled)("schedules", () => {
  it("a due schedule starts a real session in its looser permission mode", async () => {
    const h = await schedulesHub();
    await h.call("schedules.create", {
      projectId: h.projectId,
      name: "Morning check",
      prompt: "Update the dependencies",
      rule: { kind: "every", minutes: 30 },
      permissionMode: "acceptEdits",
    });
    h.pass(30 * MINUTE);
    await vi.waitFor(async () => expect(await h.sessionsNow()).toHaveLength(1));
    await vi.waitFor(async () =>
      expect((await h.sessionsNow())[0]).toMatchObject({
        title: "Update the dependencies",
        permissionMode: "acceptEdits",
        startedBy: null,
      }),
    );
    const { schedules } = await h.call<{ schedules: Schedule[] }>("schedules.list", {});
    expect(schedules[0]!.lastRun?.sessionId).toBe((await h.sessionsNow())[0]!.id);
  });

  it("a schedule made from a session's tools starts sessions that record that session", async () => {
    const h = await schedulesHub();
    const { session: maker } = await h.call<{ session: Session }>("sessions.start", {
      projectId: h.projectId,
      prompt: "Set up a nightly check",
    });
    // As the session's own dev-hub tools call: an agent, on that session's behalf.
    const tools = h.ctx.as!("agent", { session: maker.id });
    const { schedule } = (await tools.call!("schedules.create", {
      projectId: h.projectId,
      name: "Nightly",
      prompt: "Run the checks",
      rule: { kind: "daily", time: "02:00" },
      permissionMode: "plan",
    })) as { schedule: Schedule };
    const { run } = await h.call<{ run: { sessionId: string } }>("schedules.run", {
      projectId: h.projectId,
      scheduleId: schedule.id,
    });
    const started = (await h.sessionsNow()).find((s) => s.id === run.sessionId)!;
    expect(started).toMatchObject({ startedBy: maker.id, permissionMode: "plan" });
  });
});

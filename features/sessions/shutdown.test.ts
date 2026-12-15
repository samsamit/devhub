// Stopping the sessions feature on shutdown: with DEV_HUB_SHUTDOWN_WAIT_MS set
// (the daily instance), a running turn may finish first; a waiting session
// doesn't hold shutdown up; a second signal stops at once.

import { migrate, openDatabase, type VerbContext } from "@dev-hub/core";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { SessionSummary } from "./chat.ts";
import { createFakeQuery, sdk, type FakeRun } from "./fake-sdk.ts";
import { createSessionsFeature } from "./manifest.ts";

const PROJECT = { id: "p1", name: "repo", path: "/work/repo", addedAt: "2026-01-01T00:00:00Z" };

let fake: ReturnType<typeof createFakeQuery>;
let feature: ReturnType<typeof createSessionsFeature>;
let ctx: VerbContext;

beforeEach(() => {
  const db = openDatabase(":memory:");
  migrate(db, [createSessionsFeature()]);
  fake = createFakeQuery();
  feature = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
  ctx = { db, emit: () => {}, call: async () => ({ projects: [PROJECT] }) };
  vi.stubEnv("DEV_HUB_SHUTDOWN_WAIT_MS", "60000");
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function verb(name: string, input: unknown) {
  const v = feature.verbs.find((x) => x.name === `sessions.${name}`)!;
  return v.output.parse(await v.run(v.input.parse(input), ctx)) as Record<string, unknown>;
}
const start = async () =>
  ((await verb("start", { projectId: "p1", prompt: "Fix the bug" })) as { session: SessionSummary })
    .session;
const status = async (id: string) =>
  ((await verb("transcript", { id })) as { session: SessionSummary }).session.status;
const lastRun = (): FakeRun => fake.runs.at(-1)!;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Starts stopping; `done` tells whether it has finished. */
function stop(reason: "shutdown" | "switch" = "shutdown") {
  let done = false;
  const stopped = Promise.resolve(feature.stop?.(reason)).then(() => void (done = true));
  return { stopped, done: () => done };
}

it("lets a running turn finish before stopping its query", async () => {
  const session = await start();
  lastRun().push(sdk.init("claude-1"));
  await wait(0);
  expect(await status(session.id)).toBe("running");

  const stopping = stop();
  await wait(300);
  expect(stopping.done()).toBe(false);
  expect(lastRun().closed).toBe(false);
  expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"Fix the bug"'));

  lastRun().push(sdk.assistant("m1", [sdk.text("Done")]));
  lastRun().push(sdk.result("r1"));
  await stopping.stopped;
  expect(lastRun().closed).toBe(true);
  expect(await status(session.id)).toBe("stopped");
});

it("stops at once on a second signal", async () => {
  await start();
  lastRun().push(sdk.init("claude-1"));
  await wait(0);
  const before = new Set(process.listeners("SIGINT"));

  const stopping = stop();
  await wait(300);
  expect(stopping.done()).toBe(false);
  const second = process.listeners("SIGINT").find((l) => !before.has(l));
  expect(second).toBeDefined();
  second!("SIGINT");
  await stopping.stopped;
  expect(lastRun().closed).toBe(true);
  // The listener is gone again once stopped.
  expect(process.listeners("SIGINT")).not.toContain(second);
});

it("doesn't wait for a session that waits for the user", async () => {
  const session = await start();
  lastRun().push(sdk.init("claude-1"));
  void lastRun().ask("Bash", { command: "ls" });
  await wait(0);
  expect(await status(session.id)).toBe("waiting");

  await stop().stopped;
  expect(lastRun().closed).toBe(true);
});

it("stops at once without DEV_HUB_SHUTDOWN_WAIT_MS", async () => {
  vi.stubEnv("DEV_HUB_SHUTDOWN_WAIT_MS", "");
  await start();
  lastRun().push(sdk.init("claude-1"));
  await wait(0);
  await stop().stopped;
  expect(lastRun().closed).toBe(true);
});

it("starts afresh when switched on again after stopping (Settings, while dev-hub runs)", async () => {
  vi.stubEnv("DEV_HUB_SHUTDOWN_WAIT_MS", "0");
  await start();
  lastRun().push(sdk.init("claude-1"));
  await wait(0);
  await stop().stopped;
  expect(lastRun().closed).toBe(true);

  await feature.start?.(ctx);
  const again = await start();
  lastRun().push(sdk.init("claude-2"));
  await wait(0);
  expect(await status(again.id)).toBe("running");
  await stop().stopped;
  expect(lastRun().closed).toBe(true);
});

it("lets a running turn finish when switched off, even where shutdown stops at once", async () => {
  vi.stubEnv("DEV_HUB_SHUTDOWN_WAIT_MS", "0");
  const session = await start();
  lastRun().push(sdk.init("claude-1"));
  await wait(0);

  const stopping = stop("switch");
  await wait(300);
  expect(stopping.done()).toBe(false);
  // The same host still answers meanwhile: the turn shows as running, not recovered as stopped.
  expect(await status(session.id)).toBe("running");

  lastRun().push(sdk.assistant("m1", [sdk.text("Done")]));
  lastRun().push(sdk.result("r1"));
  await stopping.stopped;
  expect(lastRun().closed).toBe(true);
});

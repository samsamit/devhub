// sessions.activity at the verb seam (T-116): status spans and cost per 15 minutes,
// recorded as the host saves sessions and hears results.

import { migrate, openDatabase, type DatabaseSync, type VerbContext } from "@dev-hub/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { SessionSummary } from "./chat.ts";
import { recordCost } from "./activity.ts";
import { createFakeQuery, sdk } from "./fake-sdk.ts";
import { createSessionsFeature } from "./manifest.ts";

const PROJECTS = [
  { id: "p1", name: "repo", path: "/work/repo", addedAt: "2026-01-01T00:00:00Z" },
  { id: "p2", name: "other", path: "/work/other", addedAt: "2026-01-01T00:00:00Z" },
];
const T0 = Date.parse("2026-12-01T10:07:00Z");
const WIDE = { from: "2026-01-01T00:00:00Z", to: "2027-01-01T00:00:00Z" };

let db: DatabaseSync;
let fake: ReturnType<typeof createFakeQuery>;
let feature: ReturnType<typeof createSessionsFeature>;
let ctx: VerbContext;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  db = openDatabase(":memory:");
  migrate(db, [createSessionsFeature()]);
  fake = createFakeQuery();
  feature = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
  ctx = { db, emit: () => {}, call: async () => ({ projects: PROJECTS }) };
});
afterEach(() => vi.useRealTimers());

async function verb<T = Record<string, unknown>>(name: string, input: unknown): Promise<T> {
  const v = feature.verbs.find((x) => x.name === `sessions.${name}`)!;
  return v.output.parse(await v.run(v.input.parse(input), ctx)) as T;
}
const activity = (input: object = WIDE) =>
  verb<{
    recordedSince: string;
    projects: {
      id: string;
      spans: {
        sessionId: string;
        parentId: string | null;
        title: string | null;
        status: string;
        from: string;
        to: string | null;
      }[];
      cost: { bucket: string; provider: string | null; usd: number }[];
    }[];
  }>("activity", input);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const start = async (projectId = "p1") =>
  (await verb<{ session: SessionSummary }>("start", { projectId, prompt: "Hi" })).session;
const result = (cost: number, uuid = "r") =>
  sdk.result(uuid, false, {
    "claude-opus-5-5": {
      inputTokens: 1,
      outputTokens: 1,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      costUSD: cost,
    },
  });
describe("status spans", () => {
  it("closes the open span and opens one at each status change", async () => {
    const session = await start();
    vi.setSystemTime(T0 + 60_000);
    fake.runs.at(-1)!.push(result(0));
    await settle();
    const { projects } = await activity();
    const spans = projects[0]!.spans.filter((s) => s.sessionId === session.id);
    expect(spans.length).toBe(2);
    expect(spans.at(-1)).toMatchObject({ status: "idle", to: null, parentId: null, title: "Hi" });
    const running = spans.find((s) => s.status === "starting")!;
    expect(running.to).toBe(new Date(T0 + 60_000).toISOString());
    // Each span ends where the next starts; only the last is open.
    spans.slice(0, -1).forEach((s, i) => expect(s.to).toBe(spans[i + 1]!.from));
  });

  it("writes nothing when a save leaves the status as it was", async () => {
    const session = await start();
    fake.runs.at(-1)!.push(result(0));
    await settle();
    const count = () =>
      db.prepare("SELECT COUNT(*) AS n FROM sessions_activity").get() as { n: number };
    const before = count().n;
    await verb("rename", { id: session.id, title: "Another" });
    await verb("rename", { id: session.id, title: "Third" });
    expect(count().n).toBe(before);
  });

  it("closes spans a crash left open, at the session's last update, when the host starts", async () => {
    db.prepare(
      `INSERT INTO sessions_sessions (id, project_id, kind, title, status, created_at, updated_at)
       VALUES ('old', 'p1', 'session', 'Old', 'running', '2026-11-30T09:00:00.000Z', '2026-11-30T09:30:00.000Z')`,
    ).run();
    db.prepare(
      `INSERT INTO sessions_activity (session_id, project_id, status, started_at)
       VALUES ('old', 'p1', 'running', '2026-11-30T09:00:00.000Z')`,
    ).run();
    await verb("list", {}); // makes the host, which recovers
    const spans = (await activity()).projects[0]!.spans.filter((s) => s.sessionId === "old");
    expect(spans[0]).toMatchObject({ status: "running", to: "2026-11-30T09:30:00.000Z" });
    expect(spans[1]).toMatchObject({ status: "stopped", to: null });
  });

  it("keeps a deleted session's history, its title gone", async () => {
    const session = await start();
    fake.runs.at(-1)!.push(result(0));
    await settle();
    await verb("remove", { id: session.id });
    const { projects } = await activity();
    const spans = projects[0]!.spans.filter((s) => s.sessionId === session.id);
    expect(spans.length).toBeGreaterThan(0);
    expect(spans.every((s) => s.title === null)).toBe(true);
  });

  it("ends a working session's spans when it is deleted, keeping the time it worked", async () => {
    const session = await start();
    await settle();
    await verb("remove", { id: session.id });
    const spans = (await activity()).projects[0]!.spans.filter((s) => s.sessionId === session.id);
    expect(spans.length).toBeGreaterThan(0);
    expect(spans.every((s) => s.to !== null)).toBe(true);
  });

  it("answers for the range and projects asked", async () => {
    const a = await start("p1");
    const b = await start("p2");
    expect((await activity()).projects.map((p) => p.id).sort()).toEqual(["p1", "p2"]);
    const only = await activity({ ...WIDE, projectIds: ["p2"] });
    expect(only.projects.map((p) => p.id)).toEqual(["p2"]);
    expect(only.projects[0]!.spans.every((s) => s.sessionId === b.id)).toBe(true);
    expect(a.id).not.toBe(b.id);
    const before = await activity({ from: "2026-01-01T00:00:00Z", to: "2026-06-01T00:00:00Z" });
    expect(before.projects).toEqual([]);
  });
});

describe("cost", () => {
  it("adds what a result cost to its 15-minute bucket, per result", async () => {
    await start();
    const run = fake.runs.at(-1)!;
    run.push(result(1.5));
    await settle();
    vi.setSystemTime(T0 + 20 * 60_000); // 10:27 -> the 10:15 bucket
    run.push(result(2, "r2"));
    await settle();
    const { cost } = (await activity()).projects[0]!;
    expect(cost).toEqual([
      { bucket: "2026-12-01T10:00:00.000Z", provider: "own", usd: 1.5 },
      { bucket: "2026-12-01T10:15:00.000Z", provider: "own", usd: 0.5 },
    ]);
    const inRange = await activity({ from: "2026-12-01T10:15:00Z", to: "2026-12-01T10:30:00Z" });
    expect(inRange.projects[0]!.cost).toHaveLength(1);
  });

  it("records the first result of a session from before recording as a rise from its old cost", async () => {
    const session = await start();
    db.prepare("UPDATE sessions_sessions SET token_cost = 9 WHERE id = ?").run(session.id);
    recordCost(db, session.id, 9);
    expect((await activity()).projects[0]!.cost).toEqual([]);
  });

  it("records no fall, rebases, and counts later rises from there", async () => {
    const session = await start();
    const set = (usd: number) => {
      db.prepare("UPDATE sessions_sessions SET token_cost = ? WHERE id = ?").run(usd, session.id);
      recordCost(db, session.id, null);
    };
    set(5);
    set(2); // a fork or rewind: nothing negative
    set(3);
    const { cost } = (await activity()).projects[0]!;
    expect(cost.map((c) => c.usd)).toEqual([6]); // 5 + (3 - 2)
  });

  it("counts no cost of a subsession of its own", async () => {
    const session = await start();
    db.prepare(
      `INSERT INTO sessions_sessions (id, project_id, parent_id, kind, title, status, created_at, updated_at, token_cost)
       VALUES ('sub', 'p1', ?, 'subagent', 'Sub', 'running', 'x', 'x', 4)`,
    ).run(session.id);
    recordCost(db, "sub", null);
    expect((await activity()).projects[0]!.cost).toEqual([]);
  });

  it("names the provider the session ran on", async () => {
    const session = await start();
    db.prepare("UPDATE sessions_sessions SET account_id = 'work', token_cost = 1 WHERE id = ?").run(
      session.id,
    );
    recordCost(db, session.id, null);
    expect((await activity()).projects[0]!.cost[0]).toMatchObject({ provider: "work", usd: 1 });
  });
});

describe("since when it is recorded", () => {
  it("says when recording began, then the 60 days it keeps", async () => {
    // The migration that made the tables was applied as this test began, at T0.
    expect((await activity()).recordedSince).toBe(new Date(T0).toISOString());
    vi.setSystemTime(T0 + 100 * 86_400_000);
    expect((await activity()).recordedSince).toBe(new Date(T0 + 40 * 86_400_000).toISOString());
  });
});

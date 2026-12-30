// Archive (T-55): a top-level session out of the sidebar, never deleted, still found by
// search; a new message or sessions.unarchive brings it back.

import {
  agentAnswer,
  migrate,
  openDatabase,
  type DatabaseSync,
  type HubEvent,
  type VerbContext,
} from "@dev-hub/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { SessionSummary } from "./chat.ts";
import { createFakeQuery, sdk, type FakeRun } from "./fake-sdk.ts";
import { createSessionsFeature } from "./manifest.ts";

const PROJECT = { id: "p1", name: "repo", path: "/work/repo", addedAt: "2026-01-01T00:00:00Z" };

let db: DatabaseSync;
let fake: ReturnType<typeof createFakeQuery>;
let feature: ReturnType<typeof createSessionsFeature>;
let ctx: VerbContext;
let events: HubEvent[];

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db, [createSessionsFeature()]);
  fake = createFakeQuery();
  feature = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
  events = [];
  ctx = {
    db,
    emit: (e) => events.push(e),
    call: async () => ({ projects: [PROJECT] }),
  };
  vi.stubEnv("DEV_HUB_SHUTDOWN_WAIT_MS", "");
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  await feature.stop?.("shutdown");
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function verb<T = Record<string, unknown>>(name: string, input: unknown): Promise<T> {
  const v = feature.verbs.find((x) => x.name === `sessions.${name}`)!;
  return v.output.parse(await v.run(v.input.parse(input), ctx)) as T;
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const ids = async (input: object = {}) =>
  (await verb<{ sessions: SessionSummary[] }>("list", input)).sessions.map((s) => s.id);

/** A session that finished its first turn. */
async function idle(prompt = "Fix the bug") {
  const { session } = await verb<{ session: SessionSummary }>("start", { projectId: "p1", prompt });
  const run: FakeRun = fake.runs.at(-1)!;
  run.push(sdk.init(`claude-${session.id}`));
  await settle();
  // The person follows it (T-68), so its turn ending unseen makes it unread.
  await verb("markRead", { id: session.id });
  run.push(sdk.assistant("m1", [sdk.text("Done.")]));
  run.push(sdk.result("r1", false));
  await settle();
  return { session, run };
}

describe("archiving", () => {
  it("sets archivedAt, says so, and leaves the session out of the default list", async () => {
    const { session } = await idle();
    const other = await idle("Other");
    events.length = 0;
    const { session: archived } = await verb<{ session: SessionSummary }>("archive", {
      id: session.id,
    });
    expect(archived.archivedAt).toEqual(expect.any(String));
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "sessions.upserted",
        session: expect.objectContaining({ id: session.id, archivedAt: archived.archivedAt }),
      }),
    );
    // Every session is listed, with archivedAt; archived filters.
    expect(await ids()).toEqual([session.id, other.session.id]);
    expect(await ids({ archived: false })).toEqual([other.session.id]);
    expect(await ids({ archived: true })).toEqual([session.id]);
    expect(await ids({ archived: true, projectId: "nope" })).toEqual([]);
  });

  it("clears its unread mark: nothing archived waits to be read", async () => {
    const { session } = await idle();
    expect((await verb<{ sessions: SessionSummary[] }>("list", {})).sessions[0]!.unread).toBe(true);
    await verb("archive", { id: session.id });
    expect((await verb<{ sessions: SessionSummary[] }>("list", {})).sessions[0]!.unread).toBe(
      false,
    );
  });

  it("never deletes: the transcript and search still find it", async () => {
    const { session } = await idle("Find the needle");
    await verb("archive", { id: session.id });
    const { results } = await verb<{ results: { session: SessionSummary }[] }>("search", {
      query: "needle",
    });
    expect(results.map((r) => r.session.id)).toEqual([session.id]);
    expect(
      (await verb<{ items: unknown[] }>("transcript", { id: session.id })).items.length,
    ).toBeGreaterThan(0);
  });

  it("unarchive brings it back, with the upsert", async () => {
    const { session } = await idle();
    await verb("archive", { id: session.id });
    events.length = 0;
    const { session: back } = await verb<{ session: SessionSummary }>("unarchive", {
      id: session.id,
    });
    expect(back.archivedAt).toBeNull();
    expect(events.some((e) => e.type === "sessions.upserted")).toBe(true);
    expect(await ids({ archived: true })).toEqual([]);
  });

  it("a new message unarchives it", async () => {
    const { session } = await idle();
    await verb("archive", { id: session.id });
    events.length = 0;
    await verb("send", { id: session.id, text: "one more thing" });
    expect(await ids({ archived: true })).toEqual([]);
    expect(
      events.some(
        (e) =>
          e.type === "sessions.upserted" &&
          (e.session as SessionSummary).id === session.id &&
          (e.session as SessionSummary).archivedAt === null,
      ),
    ).toBe(true);
  });

  it("archives top-level sessions only; any descendant is archived with its root", async () => {
    const { session } = await idle();
    const sub = (id: string, parent: string) =>
      db
        .prepare(
          "INSERT INTO sessions_sessions (id, project_id, parent_id, kind, title, status, created_at, updated_at) VALUES (?, 'p1', ?, 'subagent', 'sub', 'stopped', ?, ?)",
        )
        .run(id, parent, session.createdAt, session.createdAt);
    sub("sub1", session.id);
    sub("sub2", "sub1");
    await expect(verb("archive", { id: "sub1" })).rejects.toThrow(/top-level/);
    expect(await ids({ archived: false })).toEqual([session.id, "sub1", "sub2"]);
    await verb("archive", { id: session.id });
    expect(await ids({ archived: false })).toEqual([]);
    expect(await ids({ archived: true })).toEqual([session.id]);
    expect(await ids()).toEqual([session.id, "sub1", "sub2"]);
  });

  it("a message to a subsession unarchives its root", async () => {
    const { session } = await idle();
    db.prepare(
      "INSERT INTO sessions_sessions (id, project_id, parent_id, kind, title, status, created_at, updated_at) VALUES ('sub1', 'p1', ?, 'subagent', 'sub', 'stopped', ?, ?)",
    ).run(session.id, session.createdAt, session.createdAt);
    await verb("archive", { id: session.id });
    await verb("send", { id: "sub1", text: "go on" }).catch(() => {});
    expect(await ids({ archived: true })).toEqual([]);
  });

  it("a refused message leaves it archived", async () => {
    const { session } = await idle();
    await verb("archive", { id: session.id });
    // A real refusal on the archived session itself: an agent may not steer a session the
    // user put in acceptEdits.
    await verb("setPermissionMode", { id: session.id, mode: "acceptEdits" });
    const v = feature.verbs.find((x) => x.name === "sessions.send")!;
    const agent = { ...ctx, caller: "agent" as const, session: "someone-else" };
    await expect(v.run(v.input.parse({ id: session.id, text: "hi" }), agent)).rejects.toThrow(
      /looser|mode/,
    );
    expect(await ids({ archived: true })).toEqual([session.id]);
  });
});

describe("ifIdle: a trigger never cuts a turn off", () => {
  it("refuses stop and archive on a running session, and goes through once it is idle", async () => {
    const { session, run } = await idle();
    await verb("send", { id: session.id, text: "again" });
    run.push(sdk.init(`claude-${session.id}`));
    await settle();
    const status = async () =>
      (await verb<{ sessions: SessionSummary[] }>("list", {})).sessions[0]!.status;
    expect(await status()).toBe("running");
    const stop = feature.verbs.find((x) => x.name === "sessions.stop")!;
    const left = await verb("stop", { id: session.id, ifIdle: true });
    expect(left).toMatchObject({ refused: "mid-turn" });
    // An agent's short reply still says why nothing was done.
    expect(agentAnswer(stop, left, {})).toEqual({
      id: session.id,
      status: "running",
      refused: "mid-turn",
    });
    expect(await verb("archive", { id: session.id, ifIdle: true })).toMatchObject({
      refused: "mid-turn",
    });
    expect(await status()).toBe("running");
    expect(await ids({ archived: true })).toEqual([]);
    run.push(sdk.assistant("m2", [sdk.text("Done.")]));
    run.push(sdk.result("r2", false));
    await settle();
    expect(await verb("archive", { id: session.id, ifIdle: true })).not.toHaveProperty("refused");
    expect(await ids({ archived: true })).toEqual([session.id]);
    expect(await verb("stop", { id: session.id, ifIdle: true })).not.toHaveProperty("refused");
  });

  it("refuses a session waiting for the person unless includeWaiting is passed", async () => {
    const { session } = await idle();
    // The host's status is the truth the verb reads: put the session waiting.
    db.prepare("UPDATE sessions_sessions SET status = 'waiting' WHERE id = ?").run(session.id);
    expect(await verb("stop", { id: session.id, ifIdle: true })).toMatchObject({
      refused: "waiting",
    });
    expect(
      await verb("stop", { id: session.id, ifIdle: true, includeWaiting: true }),
    ).not.toHaveProperty("refused");
  });
});

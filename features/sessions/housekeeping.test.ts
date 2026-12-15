// Session housekeeping at the verb seam: rename, remove and groups (search: search-index.test.ts).

import {
  migrate,
  openDatabase,
  VerbFailure,
  type DatabaseSync,
  type HubEvent,
  type VerbContext,
} from "@dev-hub/core";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import type { SessionGroup, SessionSummary } from "./chat.ts";
import { createFakeQuery, sdk, type FakeRun } from "./fake-sdk.ts";
import { createSessionsFeature } from "./manifest.ts";

const PROJECT = { id: "p1", name: "repo", path: "/work/repo", addedAt: "2026-01-01T00:00:00Z" };
const OTHER = { id: "p2", name: "other", path: "/work/other", addedAt: "2026-01-01T00:00:00Z" };

let db: DatabaseSync;
let events: HubEvent[];
let fake: ReturnType<typeof createFakeQuery>;
let feature: ReturnType<typeof createSessionsFeature>;
let ctx: VerbContext;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db, [createSessionsFeature()]);
  events = [];
  fake = createFakeQuery();
  feature = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
  ctx = {
    db,
    emit: (e) => events.push(e),
    call: async () => ({ projects: [PROJECT, OTHER] }),
  };
});

async function verb<T = Record<string, unknown>>(name: string, input: unknown): Promise<T> {
  const v = feature.verbs.find((x) => x.name === `sessions.${name}`)!;
  return v.output.parse(await v.run(v.input.parse(input), ctx)) as T;
}

const start = async (prompt = "Fix the bug", projectId = "p1") =>
  (await verb<{ session: SessionSummary }>("start", { projectId, prompt })).session;
const list = async () => (await verb<{ sessions: SessionSummary[] }>("list", {})).sessions;
const get = async (id: string) => (await list()).find((s) => s.id === id);
const lastRun = (): FakeRun => fake.runs.at(-1)!;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
async function push(...messages: Parameters<FakeRun["push"]>[0][]) {
  for (const m of messages) lastRun().push(m);
  await settle();
}
const createGroup = async (name: string, projectId = "p1") =>
  (await verb<{ group: SessionGroup }>("createGroup", { name, projectId })).group;

async function withSubagent() {
  const session = await start();
  await push(
    sdk.init("claude-1"),
    sdk.assistant("m1", [sdk.toolUse("toolu_A", "Agent", { description: "Find config" })]),
    sdk.userText("Find the config file", "toolu_A"),
    sdk.assistant("m2", [sdk.text("It is in vite.config.ts")], {
      parent: "toolu_A",
      agentId: "agent-1",
    }),
  );
  const sub = (await list()).find((s) => s.kind === "subagent")!;
  return { session, sub };
}

describe("sessions.rename", () => {
  it("keeps the user's title over the automatic one, and announces it", async () => {
    const session = await start("Fix the bug");
    const { session: renamed } = await verb<{ session: SessionSummary }>("rename", {
      id: session.id,
      title: "  Parser   work ",
    });
    expect(renamed.title).toBe("Parser work");
    expect(events.at(-1)).toEqual({ type: "sessions.upserted", session: renamed });
    // Later changes from the running session keep the user's title.
    await push(sdk.init("claude-1"), sdk.result());
    expect((await get(session.id))?.title).toBe("Parser work");
  });

  it("goes back to the automatic title when cleared", async () => {
    const session = await start("Fix the bug");
    await verb("rename", { id: session.id, title: "Mine" });
    await push(sdk.init("claude-1"));
    await verb("rename", { id: session.id, title: " " });
    expect((await get(session.id))?.title).toBe("Fix the bug");
  });

  it("fails for an unknown session", async () => {
    await expect(verb("rename", { id: "nope", title: "x" })).rejects.toThrow(VerbFailure);
  });
});

describe("sessions.remove", () => {
  it("stops a live session, deletes it with its subsessions and announces each", async () => {
    const { session, sub } = await withSubagent();
    const { removed } = await verb<{ removed: string[] }>("remove", { id: session.id });
    expect(removed).toEqual([sub.id, session.id]);
    expect(lastRun().closed).toBe(true);
    expect(await list()).toEqual([]);
    expect(events.filter((e) => e.type === "sessions.removed")).toEqual([
      { type: "sessions.removed", id: sub.id },
      { type: "sessions.removed", id: session.id },
    ]);
    await expect(verb("transcript", { id: session.id })).rejects.toThrow(/no session/);
  });

  it("writes nothing more for a deleted session while its query winds down", async () => {
    const session = await start();
    await push(sdk.init("claude-1"));
    await verb("remove", { id: session.id });
    events = [];
    await push(sdk.assistant("m9", [sdk.text("late")]), sdk.result());
    expect(events).toEqual([]);
    expect(await list()).toEqual([]);
  });

  it("stops a subagent still running inside its parent, and the parent goes on", async () => {
    const { session, sub } = await withSubagent();
    await verb("remove", { id: sub.id });
    expect((await list()).map((s) => s.id)).toEqual([session.id]);
    expect(lastRun().closed).toBe(false);
    // The parent's later output for that subagent writes nothing.
    events = [];
    await push(sdk.assistant("m3", [sdk.text("more")], { parent: "toolu_A", agentId: "agent-1" }));
    expect(events.filter((e) => "sessionId" in e && e.sessionId === sub.id)).toEqual([]);
  });

  it("fails for an unknown session", async () => {
    await expect(verb("remove", { id: "nope" })).rejects.toThrow(/no session/);
  });

  it("deletes a subsession alone, leaving its parent", async () => {
    const { session, sub } = await withSubagent();
    await push(sdk.toolResult("toolu_A", "done"));
    await verb("remove", { id: sub.id });
    expect((await list()).map((s) => s.id)).toEqual([session.id]);
  });
});

describe("groups", () => {
  it("creates groups in order and lists them", async () => {
    const a = await createGroup(" Work ");
    const b = await createGroup("Later");
    expect(a).toMatchObject({ name: "Work", order: 0 });
    expect(b).toMatchObject({ name: "Later", order: 1 });
    expect(events).toContainEqual({ type: "sessions.groupUpserted", group: a });
    const { groups } = await verb<{ groups: SessionGroup[] }>("listGroups", {});
    expect(groups.map((g) => g.name)).toEqual(["Work", "Later"]);
  });

  it("puts a group in one project", async () => {
    const g = await createGroup("Work", "p2");
    expect(g.projectId).toBe("p2");
    await expect(verb("createGroup", { name: "Loose" })).rejects.toThrow();
    await expect(verb("createGroup", { name: "Nowhere", projectId: "p9" })).rejects.toThrow(
      /no project/,
    );
  });

  it("refuses to move a session into another project's group", async () => {
    const session = await start();
    const theirs = await createGroup("Theirs", "p2");
    await expect(verb("moveToGroup", { id: session.id, groupId: theirs.id })).rejects.toThrow(
      /another project/,
    );
    expect((await get(session.id))?.groupId).toBeNull();
  });

  it("renames a group", async () => {
    const g = await createGroup("Work");
    const { group } = await verb<{ group: SessionGroup }>("renameGroup", { id: g.id, name: "Ops" });
    expect(group).toEqual({ ...g, name: "Ops" });
    expect(events.at(-1)).toEqual({ type: "sessions.groupUpserted", group });
    await expect(verb("renameGroup", { id: g.id, name: " " })).rejects.toThrow();
  });

  it("moves top-level sessions in and out; subsessions stay with their parent", async () => {
    const g = await createGroup("Work");
    const { session, sub } = await withSubagent();
    const { session: moved } = await verb<{ session: SessionSummary }>("moveToGroup", {
      id: session.id,
      groupId: g.id,
    });
    expect(moved.groupId).toBe(g.id);
    expect(events.at(-1)).toEqual({ type: "sessions.upserted", session: moved });
    // Status changes keep the group.
    await push(sdk.result());
    expect((await get(session.id))?.groupId).toBe(g.id);
    await expect(verb("moveToGroup", { id: sub.id, groupId: g.id })).rejects.toThrow(/top-level/);
    await expect(verb("moveToGroup", { id: session.id, groupId: "nope" })).rejects.toThrow(
      /no group/,
    );
    await verb("moveToGroup", { id: session.id, groupId: null });
    expect((await get(session.id))?.groupId).toBeNull();
  });

  it("deleting a group sends its sessions back to their projects", async () => {
    const g = await createGroup("Work");
    const session = await start();
    await verb("moveToGroup", { id: session.id, groupId: g.id });
    events = [];
    const { sessions } = await verb<{ sessions: SessionSummary[] }>("removeGroup", { id: g.id });
    expect(sessions.map((s) => [s.id, s.groupId])).toEqual([[session.id, null]]);
    expect(events.map((e) => e.type)).toEqual(["sessions.upserted", "sessions.groupRemoved"]);
    expect((await get(session.id))?.groupId).toBeNull();
    expect((await verb<{ groups: SessionGroup[] }>("listGroups", {})).groups).toEqual([]);
  });

  it("reorders groups, announcing those that moved", async () => {
    const a = await createGroup("A");
    const b = await createGroup("B");
    const c = await createGroup("C");
    events = [];
    const { groups } = await verb<{ groups: SessionGroup[] }>("reorderGroups", {
      ids: [c.id, a.id, b.id],
    });
    expect(groups.map((g) => [g.name, g.order])).toEqual([
      ["C", 0],
      ["A", 1],
      ["B", 2],
    ]);
    expect(events).toHaveLength(3);
    await expect(verb("reorderGroups", { ids: [a.id, b.id] })).rejects.toThrow(/exactly once/);
    await expect(verb("reorderGroups", { ids: [a.id, a.id, b.id] })).rejects.toThrow(
      /exactly once/,
    );
  });
});

describe("groups per project (migration 015)", () => {
  it("splits a group across projects into one per project, keeping every session's group", () => {
    const all = createSessionsFeature();
    const old = openDatabase(":memory:");
    migrate(old, [{ ...all, migrations: all.migrations!.filter((m) => !m.id.startsWith("015")) }]);
    const group = old.prepare("INSERT INTO sessions_groups (id, name, position) VALUES (?, ?, ?)");
    group.run("mixed", "Mixed", 0);
    group.run("solo", "Solo", 1);
    group.run("empty", "Empty", 2);
    const session = old.prepare(
      `INSERT INTO sessions_sessions (id, project_id, kind, title, status, created_at, updated_at, group_id)
       VALUES (?, ?, 'session', ?, 'idle', ?, ?, ?)`,
    );
    session.run("a1", "p1", "a1", "2026-01-01", "2026-01-01", "mixed");
    session.run("a2", "p1", "a2", "2026-01-02", "2026-01-02", "mixed");
    session.run("b1", "p2", "b1", "2026-01-03", "2026-01-03", "mixed");
    session.run("s1", "p2", "s1", "2026-01-04", "2026-01-04", "solo");
    session.run("n1", "p3", "n1", "2026-01-05", "2026-01-05", null);

    migrate(old, [all]);

    const groups = old
      .prepare(
        "SELECT id, name, position, project_id FROM sessions_groups ORDER BY position, rowid",
      )
      .all();
    // The mixed group stays in p1 (most of its sessions) and gets a copy in p2.
    expect(groups).toEqual([
      { id: "mixed", name: "Mixed", position: 0, project_id: "p1" },
      { id: expect.any(String), name: "Mixed", position: 0, project_id: "p2" },
      { id: "solo", name: "Solo", position: 1, project_id: "p2" },
      // An empty group goes to the project of the newest session.
      { id: "empty", name: "Empty", position: 2, project_id: "p3" },
    ]);
    const copy = (groups[1] as { id: string }).id;
    const placed = old
      .prepare("SELECT id, group_id FROM sessions_sessions ORDER BY id")
      .all()
      .map((r) => [r.id, r.group_id]);
    expect(placed).toEqual([
      ["a1", "mixed"],
      ["a2", "mixed"],
      ["b1", copy],
      ["n1", null],
      ["s1", "solo"],
    ]);
  });

  it("places an empty group by ordinary sessions, not by a dev-hub agent's in its hidden folder", () => {
    const all = createSessionsFeature();
    const old = openDatabase(":memory:");
    migrate(old, [{ ...all, migrations: all.migrations!.filter((m) => !m.id.startsWith("015")) }]);
    old.prepare("INSERT INTO sessions_groups (id, name, position) VALUES ('g', 'G', 0)").run();
    const session = old.prepare(
      `INSERT INTO sessions_sessions (id, project_id, kind, title, status, created_at, updated_at, profile)
       VALUES (?, ?, 'session', 'x', 'idle', ?, ?, ?)`,
    );
    session.run("work", "p1", "2026-01-01", "2026-01-01", null);
    session.run("lead", "hidden", "2026-01-09", "2026-01-09", "{}");
    migrate(old, [all]);
    expect(old.prepare("SELECT project_id FROM sessions_groups").all()).toEqual([
      { project_id: "p1" },
    ]);
  });

  it("deletes an empty group when there are no sessions to place it by", () => {
    const all = createSessionsFeature();
    const old = openDatabase(":memory:");
    migrate(old, [{ ...all, migrations: all.migrations!.filter((m) => !m.id.startsWith("015")) }]);
    old.prepare("INSERT INTO sessions_groups (id, name, position) VALUES ('g', 'G', 0)").run();
    migrate(old, [all]);
    expect(old.prepare("SELECT id FROM sessions_groups").all()).toEqual([]);
  });
});

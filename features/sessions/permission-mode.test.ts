// A session's permission mode at the verb seam: who may set it, a live switch,
// keeping it, resuming in it and starting a session without escalating.

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  createRegistry,
  defineFeature,
  defineVerb,
  migrate,
  openDatabase,
  type DatabaseSync,
  type HubEvent,
  type VerbContext,
} from "@dev-hub/core";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import type { SessionSummary } from "./chat.ts";
import { createFakeQuery, sdk, type FakeRun } from "./fake-sdk.ts";
import { sessionToolVerbs } from "./hub-tools.ts";
import { createSessionsFeature } from "./manifest.ts";
import { createStore, migrations } from "./store.ts";

const PROJECT = { id: "p1", name: "repo", path: "/work/repo", addedAt: "2026-01-01T00:00:00Z" };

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
  ctx = { db, emit: (e) => events.push(e), call: async () => ({ projects: [PROJECT] }) };
});

async function verb<T = Record<string, unknown>>(name: string, input: unknown): Promise<T> {
  const v = feature.verbs.find((x) => x.name === `sessions.${name}`)!;
  return v.output.parse(await v.run(v.input.parse(input), ctx)) as T;
}

const start = async (extra: Record<string, unknown> = {}) =>
  (await verb<{ session: SessionSummary }>("start", { projectId: "p1", prompt: "Hi", ...extra }))
    .session;
const get = async (id: string) =>
  (await verb<{ session: SessionSummary }>("transcript", { id })).session;
const setMode = async (id: string, mode: string) =>
  (await verb<{ session: SessionSummary }>("setPermissionMode", { id, mode })).session;
const lastRun = (): FakeRun => fake.runs.at(-1)!;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
async function push(...messages: SDKMessage[]) {
  for (const m of messages) lastRun().push(m);
  await settle();
}

describe("sessions.setPermissionMode", () => {
  it("is an approve verb: the user's call, never an agent's", () => {
    const v = feature.verbs.find((x) => x.name === "sessions.setPermissionMode");
    expect(v?.risk).toBe("approve");
  });

  it("is not among a session's own devhub tools", () => {
    const projects = defineFeature({
      name: "projects",
      description: "Projects, faked.",
      verbs: [
        defineVerb({
          name: "projects.list",
          risk: "read",
          description: "Lists projects.",
          input: z.object({}),
          output: z.object({}),
          run: async () => ({}),
        }),
      ],
    });
    const registry = createRegistry([projects, feature]);
    const names = sessionToolVerbs([...registry.verbs.values()]).map((v) => v.name);
    expect(names).not.toContain("sessions.setPermissionMode");
    expect(names).not.toContain("sessions.start");
  });

  it("starts sessions in default and launches claude in the session's mode", async () => {
    const session = await start();
    expect(session.permissionMode).toBe("default");
    expect(lastRun().options).toMatchObject({
      permissionMode: "default",
      allowDangerouslySkipPermissions: true,
    });
  });

  it("switches a live session at once, keeps the mode and announces it", async () => {
    const session = await start();
    await push(sdk.init("c1"));
    const after = await setMode(session.id, "acceptEdits");
    expect(after.permissionMode).toBe("acceptEdits");
    expect(lastRun().controls).toEqual([{ name: "setPermissionMode", arg: "acceptEdits" }]);
    expect(events.at(-1)).toEqual({ type: "sessions.upserted", session: after });
    expect((await get(session.id)).permissionMode).toBe("acceptEdits");
    // The same mode again changes nothing.
    await setMode(session.id, "acceptEdits");
    expect(lastRun().controls).toHaveLength(1);
  });

  it("resumes a stopped session in its mode", async () => {
    const session = await start();
    await push(sdk.init("c1"), sdk.result());
    await verb("stop", { id: session.id });
    await setMode(session.id, "plan");
    expect(lastRun().controls).toEqual([]);
    await verb("send", { id: session.id, text: "Go on" });
    expect(fake.runs).toHaveLength(2);
    expect(lastRun().options).toMatchObject({ resume: "c1", permissionMode: "plan" });
  });

  it("keeps the old mode when Claude Code refuses the change", async () => {
    const session = await start();
    await push(sdk.init("c1"));
    lastRun().refuse.add("setPermissionMode");
    await expect(setMode(session.id, "bypassPermissions")).rejects.toThrow(/refused/);
    expect((await get(session.id)).permissionMode).toBe("default");
  });

  it("follows a mode Claude Code changed itself (leaving plan mode)", async () => {
    const session = await start({ permissionMode: "plan" });
    await push(sdk.init("c1"), {
      type: "system",
      subtype: "status",
      status: null,
      permissionMode: "default",
    } as SDKMessage);
    expect((await get(session.id)).permissionMode).toBe("default");
  });

  it("refuses a subagent that runs inside its parent", async () => {
    const session = await start();
    await push(
      sdk.init("c1"),
      sdk.assistant("m1", [sdk.toolUse("t1", "Agent", { description: "Look", prompt: "Look" })]),
    );
    const sub = (await verb<{ sessions: SessionSummary[] }>("list", {})).sessions.find(
      (s) => s.parentId === session.id,
    )!;
    expect(sub.permissionMode).toBe("default");
    await expect(setMode(sub.id, "acceptEdits")).rejects.toThrow(/runs inside its parent/);
  });
});

describe("sessions.start and the permission mode", () => {
  it("starts in plan when asked: stricter than default", async () => {
    const session = await start({ permissionMode: "plan" });
    expect(session.permissionMode).toBe("plan");
    expect(lastRun().options.permissionMode).toBe("plan");
  });

  it.each(["acceptEdits", "auto", "dontAsk", "bypassPermissions"])(
    "can't start a session in %s: loosening is sessions.setPermissionMode's",
    async (mode) => {
      await expect(start({ permissionMode: mode })).rejects.toThrow();
      expect(fake.runs).toHaveLength(0);
    },
  );
});

describe("agents driving a session", () => {
  const sendAs = async (caller: "user" | "agent", id: string) => {
    const v = feature.verbs.find((x) => x.name === "sessions.send")!;
    return await v.run(v.input.parse({ id, text: "Go on" }), { ...ctx, caller });
  };

  it.each(["acceptEdits", "auto", "dontAsk", "bypassPermissions"])(
    "can't send to a session the user put in %s",
    async (mode) => {
      const session = await start();
      await push(sdk.init("c1"), sdk.result());
      await setMode(session.id, mode);
      await expect(sendAs("agent", session.id)).rejects.toThrow(/permission mode/);
      // The user still can.
      await expect(sendAs("user", session.id)).resolves.toBeDefined();
    },
  );

  it.each(["default", "plan"])("may send to a session in %s", async (mode) => {
    const session = await start({ permissionMode: mode });
    await push(sdk.init("c1"), sdk.result());
    await expect(sendAs("agent", session.id)).resolves.toBeDefined();
  });
});

describe("agents stopping a subagent", () => {
  const stopAs = async (caller: "user" | "agent", id: string) => {
    const v = feature.verbs.find((x) => x.name === "sessions.stop")!;
    return (await v.run(v.input.parse({ id }), { ...ctx, caller })) as { session: SessionSummary };
  };
  async function withSubagent(mode?: string) {
    const session = await start();
    await push(
      sdk.init("c1"),
      sdk.assistant("m1", [sdk.toolUse("t1", "Agent", { description: "Look", prompt: "Look" })]),
      sdk.assistant("m2", [sdk.text("Looking")], { parent: "t1", agentId: "agent-1" }),
    );
    if (mode) await setMode(session.id, mode);
    const sub = (await verb<{ sessions: SessionSummary[] }>("list", {})).sessions.find(
      (s) => s.parentId === session.id,
    )!;
    return { session, sub };
  }

  it.each(["acceptEdits", "auto", "dontAsk", "bypassPermissions"])(
    "can't stop a subagent of a session the user put in %s; the user can",
    async (mode) => {
      const { session, sub } = await withSubagent(mode);
      await expect(stopAs("agent", sub.id)).rejects.toThrow(/permission mode/);
      await expect(stopAs("agent", session.id)).rejects.toThrow(/permission mode/);
      expect(lastRun().stoppedTasks).toEqual([]);
      expect((await get(sub.id)).status).toBe("running");

      const { session: stopped } = await stopAs("user", sub.id);
      expect(stopped.status).toBe("stopped");
      expect(lastRun().stoppedTasks).toEqual(["agent-1"]);
      expect((await get(session.id)).status).toBe("running");
    },
  );

  it.each(["default", "plan"])("may stop a subagent of a session in %s", async (mode) => {
    const { session, sub } = await withSubagent(mode === "plan" ? "plan" : undefined);
    const { session: stopped } = await stopAs("agent", sub.id);
    expect(stopped.status).toBe("stopped");
    expect(lastRun().stoppedTasks).toEqual(["agent-1"]);
    expect((await get(session.id)).status).toBe("running");
  });
});

describe("stored sessions", () => {
  it("reads rows from before the mode existed as default", () => {
    const old = openDatabase(":memory:");
    const before = defineFeature({
      name: "sessions",
      description: "Sessions before 007.",
      verbs: [],
      migrations: migrations.filter((m) => m.id < "007"),
    });
    migrate(old, [before]);
    old
      .prepare(
        `INSERT INTO sessions_sessions (id, project_id, kind, title, status, created_at, updated_at)
         VALUES ('s1', 'p1', 'session', 'Old', 'idle', 'x', 'x')`,
      )
      .run();
    migrate(old, [createSessionsFeature()]);
    expect(createStore(old).getSession("s1")?.permissionMode).toBe("default");
    // A mode this dev-hub doesn't know reads as default too.
    old.prepare("UPDATE sessions_sessions SET permission_mode = 'yolo' WHERE id = 's1'").run();
    expect(createStore(old).getSession("s1")?.permissionMode).toBe("default");
  });
});

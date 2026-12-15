// Unread (T-56): a top-level session whose turn ended while the person wasn't
// looking. Stored per instance, so every window agrees; the person's own
// viewing (sessions.viewing, a lease per window) and verbs clear or set it.
// Subagents and subsession turns never make anything unread.

import { migrate, openDatabase, type DatabaseSync, type VerbContext } from "@dev-hub/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { SessionSummary } from "./chat.ts";
import { createFakeQuery, sdk, type FakeRun } from "./fake-sdk.ts";
import { createSessionsFeature } from "./manifest.ts";

const PROJECT = { id: "p1", name: "repo", path: "/work/repo", addedAt: "2026-01-01T00:00:00Z" };
const OTHER = { id: "p2", name: "api", path: "/work/api", addedAt: "2026-01-01T00:00:00Z" };

let db: DatabaseSync;
let fake: ReturnType<typeof createFakeQuery>;
let feature: ReturnType<typeof createSessionsFeature>;
let ctx: VerbContext;

const make = () => createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db, [createSessionsFeature()]);
  fake = createFakeQuery();
  feature = make();
  ctx = { db, emit: () => {}, call: async () => ({ projects: [PROJECT, OTHER] }) };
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
const lastRun = (): FakeRun => fake.runs.at(-1)!;
const list = async () =>
  (await verb<{ sessions: SessionSummary[] }>("list", {})).sessions.map((s) => ({
    id: s.id,
    kind: s.kind,
    status: s.status,
    unread: s.unread,
  }));
const unread = async (id: string) => (await list()).find((s) => s.id === id)?.unread;
const view = (window: string, ids: string[], byAgent?: string[]) =>
  verb("viewing", { window, ids, ...(byAgent ? { byAgent } : {}) });

/**
 * A session whose first turn runs. Engaged (T-68) by default, as the person's
 * own start from the browser leaves it (the browser opens it, then they may
 * look away); `engaged: false` for one nobody opened (a lead's, a schedule's,
 * a trigger's).
 */
async function running(prompt = "Fix the bug", projectId = "p1", options = { engaged: true }) {
  const { session } = await verb<{ session: SessionSummary }>("start", { projectId, prompt });
  const run = lastRun();
  run.push(sdk.init(`claude-${session.id}`));
  await settle();
  if (options.engaged) {
    await view("opened", [session.id]);
    await view("opened", []);
  }
  return { session, run };
}
const unengaged = (prompt = "Background work") => running(prompt, "p1", { engaged: false });

async function endTurn(run: FakeRun, uuid = "r1", isError = false) {
  run.push(sdk.assistant(`m-${uuid}`, [sdk.text("Done.")]));
  run.push(sdk.result(uuid, isError));
  await settle();
}

describe("a turn ending", () => {
  it("makes a top-level session unread when nobody looks", async () => {
    const { session, run } = await running();
    expect(await unread(session.id)).toBe(false);
    await endTurn(run);
    expect(await unread(session.id)).toBe(true);
  });

  it("makes it unread when the turn failed", async () => {
    const { session, run } = await running();
    run.fail(new Error("boom"));
    await settle();
    expect((await list()).find((s) => s.id === session.id)).toMatchObject({
      status: "error",
      unread: true,
    });
  });

  it("leaves it read when a focused window shows it", async () => {
    const { session, run } = await running();
    await view("w1", [session.id]);
    await endTurn(run);
    expect(await unread(session.id)).toBe(false);
  });

  it("counts a window showing one of its subsessions as looking", async () => {
    const { session, run } = await running();
    run.push(sdk.assistant("m1", [sdk.toolUse("toolu_A", "Agent", { description: "Look" })]));
    run.push(sdk.assistant("m2", [sdk.text("Here")], { parent: "toolu_A", agentId: "agent-1" }));
    await settle();
    const sub = (await list()).find((s) => s.kind === "subagent")!;
    await view("w1", [sub.id]);
    run.push(sdk.toolResult("toolu_A", "done"));
    await endTurn(run);
    expect(await unread(session.id)).toBe(false);
  });

  it("stops counting a window once it looks away, or its lease runs out", async () => {
    const { session, run } = await running();
    await view("w1", [session.id]);
    await view("w1", []);
    await endTurn(run);
    expect(await unread(session.id)).toBe(true);

    await view("w2", [session.id]);
    await verb("send", { id: session.id, text: "Again" });
    await settle();
    // The window stopped renewing its lease (closed, crashed, slept).
    const at = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(at + 10 * 60_000);
    await endTurn(lastRun(), "r2");
    expect(await unread(session.id)).toBe(true);
  });

  it("agrees across windows: one looking is enough, another leaving changes nothing", async () => {
    const { session, run } = await running();
    await view("w1", [session.id]);
    await view("w2", []);
    await endTurn(run);
    expect(await unread(session.id)).toBe(false);
  });

  it("marks a stopped turn unread only when it had output", async () => {
    const quiet = await running("Quiet");
    await verb("stop", { id: quiet.session.id });
    await settle();
    expect(await unread(quiet.session.id)).toBe(false);

    const talky = await running("Talky");
    talky.run.push(sdk.assistant("m1", [sdk.text("Half way")]));
    await settle();
    await verb("stop", { id: talky.session.id });
    await settle();
    expect(await unread(talky.session.id)).toBe(true);
  });

  it("isn't unread for the person's own message, and their message reads it", async () => {
    const { session, run } = await running();
    await endTurn(run);
    expect(await unread(session.id)).toBe(true);
    await verb("send", { id: session.id, text: "Thanks, go on" });
    await settle();
    expect(await unread(session.id)).toBe(false);
  });

  it("isn't read by dev-hub's own message to it (a wake, a brief)", async () => {
    const { session, run } = await running();
    await endTurn(run);
    await verb("send", { id: session.id, text: "A session you started settled.", from: "dev-hub" });
    await settle();
    expect(await unread(session.id)).toBe(true);
  });

  it("isn't made by recovering from a crash", async () => {
    const { session, run } = await running();
    run.push(sdk.assistant("m1", [sdk.text("Half way")]));
    await settle();
    // A crash: no shutdown; the next start finds the session still running.
    feature = make();
    expect((await list()).find((s) => s.id === session.id)).toMatchObject({
      status: "stopped",
      unread: false,
    });
  });

  it("survives a restart", async () => {
    const { session, run } = await running();
    await endTurn(run);
    await feature.stop?.("shutdown");
    feature = make();
    expect(await unread(session.id)).toBe(true);
  });

  it("isn't made by shutdown cutting a turn off", async () => {
    const { session, run } = await running();
    run.push(sdk.assistant("m1", [sdk.text("Half way")]));
    await settle();
    await feature.stop?.("shutdown");
    feature = make();
    expect(await unread(session.id)).toBe(false);
  });
});

describe("subagents", () => {
  it("never make anything unread while the parent still runs", async () => {
    const { session, run } = await running();
    run.push(sdk.assistant("m1", [sdk.toolUse("toolu_A", "Agent", { description: "Look" })]));
    run.push(sdk.assistant("m2", [sdk.text("Found")], { parent: "toolu_A", agentId: "agent-1" }));
    run.push(sdk.toolResult("toolu_A", "done"));
    await settle();
    const sub = (await list()).find((s) => s.kind === "subagent")!;
    expect(sub.status).toBe("idle");
    expect(sub.unread).toBe(false);
    expect(await unread(session.id)).toBe(false);
  });

  it("never make anything unread when one ends after the parent's turn", async () => {
    const { session, run } = await running();
    run.push(sdk.assistant("m1", [sdk.toolUse("toolu_A", "Agent", { description: "Look" })]));
    run.push(sdk.taskStarted("agent-1", "toolu_A", true));
    run.push(
      sdk.toolResult("toolu_A", "Launched", { toolUseResult: { status: "async_launched" } }),
    );
    await endTurn(run);
    await verb("markRead", { id: session.id });
    run.push(sdk.taskNotification("agent-1", "toolu_A", "completed"));
    await settle();
    const all = await list();
    expect(all.find((s) => s.kind === "subagent")).toMatchObject({ status: "idle", unread: false });
    expect(await unread(session.id)).toBe(false);
    // The turn Claude Code then starts by itself to take in the subagent's work is the
    // subagent finishing, not news of the parent's own.
    run.push(sdk.assistant("m9", [sdk.text("The review found two things")]));
    run.push(sdk.result("r9"));
    await settle();
    expect(await unread(session.id)).toBe(false);
  });

  it("never make a subsession's turn unread when it fails or is stopped", async () => {
    const { run } = await running();
    run.push(sdk.assistant("m1", [sdk.toolUse("toolu_A", "Agent", { description: "Look" })]));
    run.push(sdk.assistant("m2", [sdk.text("Found")], { parent: "toolu_A", agentId: "agent-1" }));
    run.push(sdk.toolResult("toolu_A", "done"));
    await endTurn(run);
    const root = (await list()).find((s) => s.kind === "session")!;
    await verb("markRead", { id: root.id });
    const sub = (await list()).find((s) => s.kind === "subagent")!;
    await verb("send", { id: sub.id, text: "Look again" });
    await settle();
    run.push(sdk.assistant("m3", [sdk.toolUse("toolu_SEND", "SendMessage", { to: "agent-1" })]));
    run.push(sdk.assistant("m5", [sdk.text("Passed it on.")]));
    await settle();
    run.fail(new Error("Claude Code exited"));
    await settle();
    expect(await unread(root.id)).toBe(false);
  });

  it("never make a subsession's own turn unread", async () => {
    const { run } = await running();
    run.push(sdk.assistant("m1", [sdk.toolUse("toolu_A", "Agent", { description: "Look" })]));
    run.push(sdk.assistant("m2", [sdk.text("Found")], { parent: "toolu_A", agentId: "agent-1" }));
    run.push(sdk.toolResult("toolu_A", "done"));
    await endTurn(run);
    const root = (await list()).find((s) => s.kind === "session")!;
    await verb("markRead", { id: root.id });
    const sub = (await list()).find((s) => s.kind === "subagent")!;
    await verb("send", { id: sub.id, text: "Look again" });
    await settle();
    // The parent passes it on (Claude Code's SendMessage); the subagent answers.
    run.push(sdk.assistant("m3", [sdk.toolUse("toolu_SEND", "SendMessage", { to: "agent-1" })]));
    run.push(sdk.assistant("m4", [sdk.text("Again")], { parent: "toolu_A", agentId: "agent-1" }));
    run.push(sdk.assistant("m5", [sdk.text("Passed it on.")]));
    run.push(sdk.result("r2"));
    await settle();
    for (const s of await list()) expect(s.unread).toBe(false);
  });
});

describe("the person's verbs", () => {
  it("mark one read and unread; a subsession's id marks its root", async () => {
    const { session, run } = await running();
    await endTurn(run);
    await verb("markRead", { id: session.id });
    expect(await unread(session.id)).toBe(false);
    await verb("markUnread", { id: session.id });
    expect(await unread(session.id)).toBe(true);
    // Opening it reads it.
    await view("w1", [session.id]);
    expect(await unread(session.id)).toBe(false);
  });

  it("keep Mark as unread while a window goes on showing the session", async () => {
    const { session, run } = await running();
    await view("w1", [session.id]);
    await endTurn(run);
    await verb("markUnread", { id: session.id });
    // The window renews its report, or says again what it shows: still a reminder.
    await view("w1", [session.id]);
    expect(await unread(session.id)).toBe(true);
    // Looking away and back opens it again, which reads it.
    await view("w1", []);
    await view("w1", [session.id]);
    expect(await unread(session.id)).toBe(false);
  });

  it("read a session whose report a restart lost, once its window says it again", async () => {
    const { session, run } = await running();
    await endTurn(run);
    await feature.stop?.("shutdown");
    feature = make();
    await view("w1", [session.id]);
    expect(await unread(session.id)).toBe(false);
  });

  it("mark all of one project's sessions read", async () => {
    const a = await running("A");
    await endTurn(a.run);
    const b = await running("B", "p2");
    await endTurn(b.run, "r9");
    await verb("markAllRead", { projectId: "p1" });
    expect(await unread(a.session.id)).toBe(false);
    expect(await unread(b.session.id)).toBe(true);
  });

  it("are the person's alone, and an agent's reading changes nothing", async () => {
    for (const name of ["markRead", "markUnread", "markAllRead", "viewing"]) {
      expect(feature.verbs.find((v) => v.name === `sessions.${name}`)?.agents).toBe(false);
    }
    const { session, run } = await running();
    await endTurn(run);
    await verb("transcript", { id: session.id });
    expect(await unread(session.id)).toBe(true);
  });
});

describe("engaged sessions (T-68)", () => {
  /** A turn that ends unseen; whether that made the session unread. */
  async function endsUnread(id: string): Promise<boolean | undefined> {
    run(id).push(sdk.assistant(`m-${id}`, [sdk.text("Done.")]));
    run(id).push(sdk.result(`r-${id}`));
    await settle();
    return unread(id);
  }
  const runs = new Map<string, FakeRun>();
  const run = (id: string) => runs.get(id) ?? lastRun();
  async function startAs(as: Partial<VerbContext>) {
    const v = feature.verbs.find((x) => x.name === "sessions.start")!;
    const { session } = (await v.run(v.input.parse({ projectId: "p1", prompt: "Go" }), {
      ...ctx,
      ...as,
    })) as { session: SessionSummary };
    lastRun().push(sdk.init(`claude-${session.id}`));
    runs.set(session.id, lastRun());
    await settle();
    return session;
  }

  it("never makes a session nobody opened unread: a lead's, a schedule's or a trigger's", async () => {
    const lead = await unengaged("The lead");
    // The lead's own tools; a schedule the lead made (as the user, carrying its session);
    // a trigger's looser job (as the user, carrying nothing).
    const byLead = await startAs({ caller: "agent", session: lead.session.id });
    const bySchedule = await startAs({ caller: "user", session: lead.session.id });
    const byTrigger = await startAs({ caller: "user" });
    for (const s of [byLead, bySchedule, byTrigger]) expect(await endsUnread(s.id)).toBe(false);
    await endTurn(lead.run);
    expect(await unread(lead.session.id)).toBe(false);
  });

  it("engages a session the person opens in a pane, or one of its subsessions", async () => {
    const { session, run } = await unengaged();
    await view("w1", [session.id]);
    await view("w1", []);
    await endTurn(run);
    expect(await unread(session.id)).toBe(true);

    const other = await unengaged("Other");
    other.run.push(sdk.assistant("m1", [sdk.toolUse("toolu_A", "Agent", { description: "Look" })]));
    other.run.push(
      sdk.assistant("m2", [sdk.text("Here")], { parent: "toolu_A", agentId: "agent-1" }),
    );
    await settle();
    const sub = (await list()).find((s) => s.kind === "subagent")!;
    await view("w2", [sub.id]);
    await view("w2", []);
    other.run.push(sdk.toolResult("toolu_A", "done"));
    await endTurn(other.run, "r2");
    expect(await unread(other.session.id)).toBe(true);
  });

  it("isn't engaged by a view an agent opened (hub.openView), until the person opens it", async () => {
    const { session, run } = await unengaged();
    await view("w1", [session.id], [session.id]);
    await view("w1", []);
    await endTurn(run);
    expect(await unread(session.id)).toBe(false);
    // The same session in the person's own pane as well: theirs now.
    await view("w1", [session.id], [session.id]);
    await view("w1", [session.id], []);
    await view("w1", []);
    await verb("send", { id: session.id, text: "dev-hub's note", from: "dev-hub" });
    await settle();
    await endTurn(lastRun(), "r2");
    expect(await unread(session.id)).toBe(true);
  });

  it("engages a session the person writes to, not one dev-hub or a room writes to", async () => {
    const { session, run } = await unengaged();
    await endTurn(run);
    await verb("send", { id: session.id, text: "A session you started settled.", from: "dev-hub" });
    await settle();
    await endTurn(lastRun(), "r2");
    expect(await unread(session.id)).toBe(false);
    await verb("send", { id: session.id, text: "From the room", steerKey: "k".repeat(16) });
    await settle();
    await endTurn(lastRun(), "r3");
    expect(await unread(session.id)).toBe(false);

    await verb("send", { id: session.id, text: "Go on" });
    await settle();
    await endTurn(lastRun(), "r4");
    expect(await unread(session.id)).toBe(true);
  });

  it("engages a session the person marks read or unread", async () => {
    const a = await unengaged("A");
    await verb("markRead", { id: a.session.id });
    await endTurn(a.run);
    expect(await unread(a.session.id)).toBe(true);
    const b = await unengaged("B");
    await endTurn(b.run, "r2");
    await verb("markUnread", { id: b.session.id });
    expect(await unread(b.session.id)).toBe(true);
  });

  it("leaves the rollups to engaged sessions: Mark all as read names only those", async () => {
    const seen = await running("Seen");
    await endTurn(seen.run);
    const unseen = await unengaged("Unseen");
    await endTurn(unseen.run, "r2");
    expect(await verb("markAllRead", { projectId: "p1" })).toEqual({ ids: [seen.session.id] });
  });

  it("still surfaces a session nobody opened when it fails or waits for the person", async () => {
    const failed = await unengaged("Fails");
    failed.run.fail(new Error("boom"));
    await settle();
    expect((await list()).find((s) => s.id === failed.session.id)).toMatchObject({
      status: "error",
      unread: false,
    });
    const asks = await unengaged("Asks");
    void asks.run.ask("Bash", { command: "ls" });
    await settle();
    expect((await list()).find((s) => s.id === asks.session.id)).toMatchObject({
      status: "waiting",
      unread: false,
    });
  });
});

// Resume after a restart (docs/specs/restart-resume.md): shutdown marks the
// sessions it cut off or found waiting for the user; with the user's switch on,
// the next start sends each a notice from dev-hub, three at a time, holding
// those whose provider's usage limit holds.

import {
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
import { createProviderStore } from "./providers.ts";
import type { UsageLimits } from "./usage.ts";

const PROJECT = { id: "p1", name: "repo", path: "/work/repo", addedAt: "2026-01-01T00:00:00Z" };
const OTHER = { id: "p2", name: "api", path: "/work/api", addedAt: "2026-01-01T00:00:00Z" };
/** The projects projects.list answers. */
let projects: (typeof PROJECT)[];

let db: DatabaseSync;
let fake: ReturnType<typeof createFakeQuery>;
let feature: ReturnType<typeof createSessionsFeature>;
let ctx: VerbContext;
let events: HubEvent[];

const make = (resumeDelayMs = 0) =>
  createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude", resumeDelayMs });

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db, [createSessionsFeature()]);
  fake = createFakeQuery();
  feature = make();
  events = [];
  projects = [PROJECT, OTHER];
  ctx = { db, emit: (e) => void events.push(e), call: async () => ({ projects }) };
  // Shutdown stops at once (no drain): a running turn is cut off.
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
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = () => wait(20);
const start = async (prompt = "Fix the bug", projectId = "p1") =>
  (await verb<{ session: SessionSummary }>("start", { projectId, prompt })).session;
const status = async (id: string) =>
  (await verb<{ session: SessionSummary }>("transcript", { id })).session.status;
const lastRun = (): FakeRun => fake.runs.at(-1)!;
const texts = (run: FakeRun) => run.sent.map((m) => m.message.content as string);
const switchOn = () => verb("setRestartResume", { on: true });

/** A session whose first turn is under way. */
async function running(prompt = "Fix the bug", claudeId = "claude-1", projectId = "p1") {
  const session = await start(prompt, projectId);
  const run = lastRun();
  run.push(sdk.init(claudeId));
  await settle();
  return { session, run };
}

/** Shuts down, then starts a fresh sessions feature on the same database. */
async function restart(resumeDelayMs = 0) {
  await feature.stop?.("shutdown");
  feature = make(resumeDelayMs);
  events = [];
  await feature.start?.(ctx);
  await settle();
}

/** The runs started for resumes (a query resuming a Claude session), with their messages. */
const resumes = () => fake.runs.filter((r) => r.options.resume);

describe("the switch", () => {
  it("is off by default; the user turns it on, and it's the user's alone", async () => {
    expect(await verb("restartResume", {})).toEqual({ on: false });
    expect(await switchOn()).toEqual({ on: true });
    expect(events).toContainEqual({ type: "sessions.restartResume", on: true });
    expect(await verb("restartResume", {})).toEqual({ on: true });
    const set = feature.verbs.find((v) => v.name === "sessions.setRestartResume")!;
    expect(set.agents).toBe(false);
    expect(set.risk).toBe("write");
  });
});

describe("which sessions resume", () => {
  it("resumes a turn shutdown cut off, once, with a notice from dev-hub", async () => {
    await switchOn();
    const { session } = await running();
    await restart();

    expect(resumes()).toHaveLength(1);
    const run = resumes()[0]!;
    expect(run.options.resume).toBe("claude-1");
    expect(texts(run)).toEqual([
      expect.stringMatching(/^\[dev-hub restarted\] Your turn was cut off/),
    ]);
    const { items } = await verb<{ items: { kind: string; from?: string }[] }>("transcript", {
      id: session.id,
    });
    expect(items.at(-1)).toMatchObject({ kind: "user", from: "dev-hub" });
    expect(events).toContainEqual({
      type: "sessions.resumed",
      sessions: [{ id: session.id, title: session.title, projectId: "p1" }],
    });

    // Its next shutdown finds it idle: nothing more resumes.
    run.push(sdk.result("r1"));
    await settle();
    await restart();
    expect(resumes()).toHaveLength(1);
  });

  it("resumes a session that waited for the user, saying its request was denied", async () => {
    await switchOn();
    const { run } = await running();
    const asked = run.ask("Bash", { command: "ls" });
    await settle();
    await restart();

    expect(await asked).toEqual({ behavior: "deny", message: "dev-hub stopped for a restart." });
    expect(texts(resumes()[0]!)).toEqual([
      expect.stringMatching(/request was denied when dev-hub stopped.*ask again/),
    ]);
  });

  it("leaves idle sessions and the ones the user stopped", async () => {
    await switchOn();
    const idle = await running("Idle one", "claude-1");
    idle.run.push(sdk.result("r1"));
    const stopped = await running("Stopped one", "claude-2");
    await verb("stop", { id: stopped.session.id });
    await settle();
    expect(await status(idle.session.id)).toBe("idle");

    await restart();
    expect(resumes()).toHaveLength(0);
  });

  it("marks nothing when the sessions feature is switched off in Settings", async () => {
    await switchOn();
    const { run } = await running();
    void run.ask("Bash", { command: "ls" });
    await settle();
    await feature.stop?.("switch");
    feature = make();
    await feature.start?.(ctx);
    await settle();
    expect(resumes()).toHaveLength(0);
  });

  it("resumes the sessions a crash left live", async () => {
    await switchOn();
    const { session } = await running();
    // No stop hook ran: a new feature on the same database recovers it.
    feature = make();
    await feature.start?.(ctx);
    await settle();
    expect(resumes()).toHaveLength(1);
    expect(texts(resumes()[0]!)[0]).toMatch(/cut off/);
    expect(await status(session.id)).toBe("starting");
  });

  it("with the switch off, drops the marks: turning it on later resumes nothing", async () => {
    await running();
    await restart();
    expect(resumes()).toHaveLength(0);
    await switchOn();
    await restart();
    expect(resumes()).toHaveLength(0);
  });

  it("leaves a session cut off before Claude started: it has nothing to go on from", async () => {
    await switchOn();
    await start();
    const runs = fake.runs.length;
    await restart();
    expect(fake.runs).toHaveLength(runs);
  });

  it("doesn't resume a session the user stops (or deletes) before its turn came", async () => {
    await switchOn();
    const a = await running("Stop me", "claude-1");
    const b = await running("Delete me", "claude-2");
    await restart(50);
    await verb("stop", { id: a.session.id });
    await verb("remove", { id: b.session.id });
    await wait(100);
    expect(resumes()).toHaveLength(0);
  });

  it("counts as mid-turn for ifIdle until it resumed: an archive or stop waits (T-96)", async () => {
    await switchOn();
    const { session } = await running();
    await restart(10_000);
    expect(await status(session.id)).toBe("stopped");
    const archive = () => verb("archive", { id: session.id, ifIdle: true });
    expect(await archive()).toMatchObject({ refused: "mid-turn" });
    // With the switch off it won't resume: nothing to wait for.
    await verb("setRestartResume", { on: false });
    expect(await archive()).not.toHaveProperty("refused");
  });

  it("keeps the marks it hasn't sent when dev-hub stops again mid-pass", async () => {
    await switchOn();
    await running();
    await restart(10_000);
    expect(resumes()).toHaveLength(0);
    await restart();
    expect(resumes()).toHaveLength(1);
  });

  it("says in the chat when a resume fails, and goes on with the next", async () => {
    await switchOn();
    const gone = await running("In a removed project", "claude-1", "p2");
    for (let n = 2; n <= 4; n++) await running(`Task ${n}`, `claude-${n}`);
    projects = [PROJECT];
    await restart();
    await settle();
    expect(resumes().map((r) => r.options.resume)).toEqual(["claude-2", "claude-3", "claude-4"]);
    const { items } = await verb<{ items: { kind: string; text?: string }[] }>("transcript", {
      id: gone.session.id,
    });
    expect(items.at(-1)).toMatchObject({
      kind: "system",
      text: expect.stringMatching(/couldn't resume this session after the restart: .*no project/),
    });
  });

  it("doesn't resume a session written to before its turn came", async () => {
    await switchOn();
    const { session } = await running();
    await restart(50);
    await verb("send", { id: session.id, text: "Actually, stop and summarise" });
    await wait(100);
    expect(resumes()).toHaveLength(1);
    expect(texts(resumes()[0]!)).toEqual(["Actually, stop and summarise"]);
  });
});

describe("pacing", () => {
  it("runs three resumes at once; the next starts when one ends its turn", async () => {
    await switchOn();
    for (let n = 1; n <= 5; n++) await running(`Task ${n}`, `claude-${n}`);
    await restart();

    expect(resumes()).toHaveLength(3);
    expect(resumes().map((r) => r.options.resume)).toEqual(["claude-1", "claude-2", "claude-3"]);
    expect(events.find((e) => e.type === "sessions.resumed")).toMatchObject({
      sessions: expect.arrayContaining([expect.objectContaining({ title: "Task 5" })]),
    });

    resumes()[0]!.push(sdk.result("done-1"));
    await settle();
    expect(resumes()).toHaveLength(4);
    expect(resumes()[3]!.options.resume).toBe("claude-4");
  });

  it("holds a resume while its provider's usage limit holds, and sends it after the reset", async () => {
    await switchOn();
    await running();
    const limits: UsageLimits = {
      fiveHour: {
        utilization: 100,
        resetsAt: new Date(Date.now() + 200).toISOString(),
        status: "rejected",
        readAt: new Date().toISOString(),
        reset: false,
      },
      sevenDay: null,
      scoped: [],
    };
    createProviderStore(db).setLimits("own", limits, new Date().toISOString());
    await restart();
    expect(resumes()).toHaveLength(0);
    expect(console.log).toHaveBeenCalledWith(
      "dev-hub: resuming 1 session(s) cut off by the restart",
    );
    await wait(1400);
    expect(resumes()).toHaveLength(1);
  });
});

describe("subagents", () => {
  it("resumes only the parent, whose notice names the subagent cut off with it", async () => {
    await switchOn();
    const { run } = await running();
    run.push(
      sdk.assistant("m1", [
        sdk.toolUse("toolu_A", "Agent", { description: "Find config", subagent_type: "Explore" }),
      ]),
    );
    run.push(sdk.userText("Find the config file", "toolu_A"));
    run.push(sdk.assistant("m2", [sdk.text("Looking")], { parent: "toolu_A", agentId: "agent-1" }));
    await settle();
    const { sessions } = await verb<{ sessions: SessionSummary[] }>("list", { projectId: "p1" });
    const sub = sessions.find((s) => s.kind === "subagent")!;
    expect(sub.status).toBe("running");

    await restart();
    expect(resumes()).toHaveLength(1);
    expect(texts(resumes()[0]!)[0]).toContain(`"${sub.title}" (session ${sub.id})`);
    expect(await status(sub.id)).toBe("stopped");
  });
});

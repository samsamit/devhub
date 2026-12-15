// Auto-switch in the host, at the verb seam on the fake SDK
// (docs/specs/auto-switch.md, slice 1): the settings verb, the move before a
// turn and what it says, a turn under way left alone, the "no target" line
// once per window, new sessions on the first provider with room, the account
// the waits read, and a hand switch kept on a closing provider.

import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  migrate,
  openDatabase,
  type DatabaseSync,
  type HubEvent,
  type VerbContext,
} from "@dev-hub/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { AutoSwitchSettings } from "./auto-switch.ts";
import type { ChatItem, SessionSummary } from "./chat.ts";
import { createFakeQuery, fakeCatalog, sdk, type FakeRun } from "./fake-sdk.ts";
import { createSessionsFeature } from "./manifest.ts";
import {
  createProviderStore,
  type ProviderAccountState,
  type ProviderSummary,
} from "./providers.ts";
import type { UsageLimits } from "./usage.ts";

const PROJECT = { id: "p1", name: "repo", path: "/work/repo", addedAt: "2026-01-01T00:00:00Z" };
const SUBSCRIBER = {
  email: "dev@example.com",
  organization: "Example Oy",
  subscriptionType: "team",
  apiKeySource: "none",
  apiProvider: "firstParty",
} as const;
const RESET = "2099-01-01T14:10:00.000Z";

let db: DatabaseSync;
let events: HubEvent[];
let fake: ReturnType<typeof createFakeQuery>;
let feature: ReturnType<typeof createSessionsFeature>;
let ctx: VerbContext;
let wrapper: string;

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), "dh-auto-"));
  wrapper = join(dir, "claude-token");
  writeFileSync(wrapper, '#!/bin/sh\nexec claude "$@"\n');
  chmodSync(wrapper, 0o755);
  db = openDatabase(":memory:");
  migrate(db, [createSessionsFeature()]);
  events = [];
  fake = createFakeQuery({ ...fakeCatalog, claude_code_version: "2.1.332" } as never, SUBSCRIBER);
  feature = createSessionsFeature({
    query: fake.query,
    claudePath: () => "/bin/claude",
    sdkVersion: "0.3.332",
  });
  ctx = { db, emit: (e) => events.push(e), call: async () => ({ projects: [PROJECT] }) };
});

afterEach(() => {
  vi.useRealTimers();
});

async function verb<T>(name: string, input: unknown): Promise<T> {
  const v = feature.verbs.find((x) => x.name === `sessions.${name}`)!;
  return v.output.parse(await v.run(v.input.parse(input), ctx)) as T;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const lastRun = (): FakeRun => fake.runs.at(-1)!;
const turns = () => fake.runs.filter((r) => r.sent.length > 0);
const add = async (input: Record<string, unknown>) =>
  (await verb<{ provider: ProviderSummary }>("addProvider", input)).provider;
const token = () => add({ name: "Token B", binary: wrapper });
const work = () => add({ name: "Work", directory: "/home/u/.claude-work" });
const start = async (input: Record<string, unknown> = {}) =>
  (await verb<{ session: SessionSummary }>("start", { projectId: "p1", prompt: "Hi", ...input }))
    .session;
const send = (id: string, text: string) => verb<{ session: SessionSummary }>("send", { id, text });
const setAuto = (input: Partial<AutoSwitchSettings>) =>
  verb<{ autoSwitch: AutoSwitchSettings }>("setAutoSwitch", input);
const stored = async (id: string) =>
  (await verb<{ session: SessionSummary }>("transcript", { id })).session;
const notes = async (id: string) =>
  (await verb<{ items: ChatItem[] }>("transcript", { id })).items.filter(
    (i) => i.kind === "system",
  );
const account = (input: Record<string, unknown> = {}) =>
  verb<ProviderAccountState>("account", input);

/** A provider's five-hour window at `utilization` percent (or reached). */
function fiveHour(id: string, utilization: number, status = "allowed") {
  const limits: UsageLimits = {
    fiveHour: {
      utilization,
      resetsAt: RESET,
      status: status as "allowed",
      readAt: new Date().toISOString(),
      reset: false,
    },
    sevenDay: null,
    scoped: [],
  };
  createProviderStore(db).setLimits(id, limits, new Date().toISOString());
}

/** Ends a session's first turn so its process sits idle. */
async function idle(run: FakeRun, claudeId = "claude-1") {
  run.push(sdk.init(claudeId));
  run.push(sdk.result(`r-${claudeId}-${fake.runs.length}`));
  await settle();
}

describe("sessions.setAutoSwitch", () => {
  it("starts off at 90% with an empty order, and sessions.providers answers it", async () => {
    expect((await verb<{ autoSwitch: AutoSwitchSettings }>("providers", {})).autoSwitch).toEqual({
      on: false,
      threshold: 90,
      order: [],
    });
  });

  it("changes what it is given, keeps the rest, and tells the settings and the waits", async () => {
    const t = await token();
    events.length = 0;
    expect((await setAuto({ on: true, order: [t.id] })).autoSwitch).toEqual({
      on: true,
      threshold: 90,
      order: [t.id],
    });
    expect((await setAuto({ threshold: 80 })).autoSwitch).toEqual({
      on: true,
      threshold: 80,
      order: [t.id],
    });
    expect(events.filter((e) => e.type === "sessions.autoSwitch")).toHaveLength(2);
    // The waits look again: the default's state goes out with each change.
    const states = events.filter((e) => e.type === "sessions.account");
    expect(states.map((e) => (e.state as ProviderAccountState).id)).toEqual(["own", "own"]);
  });

  it("refuses an unknown provider, one named twice, and a threshold out of range", async () => {
    const t = await token();
    await expect(setAuto({ order: ["nope"] })).rejects.toThrow(/no provider/i);
    await expect(setAuto({ order: [t.id, t.id] })).rejects.toThrow(/once/);
    await expect(setAuto({ threshold: 40 })).rejects.toThrow();
    await expect(setAuto({ threshold: 100 })).rejects.toThrow();
  });

  it("a removed provider leaves the order", async () => {
    const t = await token();
    await setAuto({ on: true, order: [t.id] });
    await verb("removeProvider", { id: t.id });
    expect(
      (await verb<{ autoSwitch: AutoSwitchSettings }>("providers", {})).autoSwitch.order,
    ).toEqual([]);
  });

  it("is the user's alone; agents read it through sessions.providers", () => {
    const v = feature.verbs.find((x) => x.name === "sessions.setAutoSwitch")!;
    expect(v).toMatchObject({ risk: "write", agents: false, scope: "free" });
    expect(feature.verbs.find((x) => x.name === "sessions.providers")).toMatchObject({
      risk: "read",
    });
  });
});

describe("the move before a turn", () => {
  it("moves an idle session off a closing provider at its next message, and says so", async () => {
    const t = await token();
    await setAuto({ on: true, order: [t.id] });
    const session = await start();
    const first = lastRun();
    await idle(first);
    fiveHour("own", 92);
    events.length = 0;
    await send(session.id, "Carry on");
    await settle();
    // The old process ends; the transcript resumes on Token B with the message.
    expect(first.closed).toBe(true);
    const second = lastRun();
    expect(second).not.toBe(first);
    expect(second.options).toMatchObject({
      resume: "claude-1",
      pathToClaudeCodeExecutable: wrapper,
    });
    expect(second.sent.map((m) => m.message.content)).toEqual(["Carry on"]);
    expect(await stored(session.id)).toMatchObject({ accountId: t.id });
    expect(await notes(session.id)).toEqual([
      expect.objectContaining({
        text: expect.stringMatching(
          /^Switched to Token B: Claude's 5-hour window is at 92% \(resets .+\)\. This turn reads the context again without the prompt cache\. Commands left running in the background end with the old process\.$/,
        ),
      }),
    ]);
    expect(events).toContainEqual({
      type: "sessions.autoSwitched",
      sessionId: session.id,
      from: "own",
      to: t.id,
      window: "five_hour",
      utilization: 92,
      resetsAt: RESET,
      model: null,
      retry: false,
    });
    // The waits hear the provider it is on now.
    expect(
      events.some(
        (e) => e.type === "sessions.account" && (e.state as ProviderAccountState).id === t.id,
      ),
    ).toBe(true);
  });

  it("changes nothing while off, below the threshold, or with an empty order", async () => {
    const t = await token();
    const session = await start();
    await idle(lastRun());
    fiveHour("own", 95);
    await send(session.id, "Off");
    await setAuto({ on: true });
    await send(session.id, "Empty order");
    await setAuto({ order: [t.id] });
    fiveHour("own", 89);
    await send(session.id, "Below");
    await settle();
    expect(turns()).toHaveLength(1);
    expect(await stored(session.id)).toMatchObject({ accountId: "own" });
  });

  it("leaves a turn under way alone: a message sent during it folds in", async () => {
    const t = await token();
    await setAuto({ on: true, order: [t.id] });
    const session = await start();
    const first = lastRun();
    first.push(sdk.init("claude-1"));
    await settle();
    fiveHour("own", 97);
    await send(session.id, "While you work");
    await settle();
    expect(turns()).toEqual([first]);
    expect(first.closed).toBe(false);
    expect(await stored(session.id)).toMatchObject({ accountId: "own" });
  });

  it("leaves a session waiting for the user where it is", async () => {
    const t = await token();
    await setAuto({ on: true, order: [t.id] });
    const session = await start();
    const first = lastRun();
    first.push(sdk.init("claude-1"));
    void first.ask("Bash", { command: "ls" });
    await settle();
    fiveHour("own", 97);
    await send(session.id, "And this");
    await settle();
    expect(turns()).toEqual([first]);
    expect(await stored(session.id)).toMatchObject({ accountId: "own" });
  });

  it("moves the parent before it passes a message on to its subagent", async () => {
    const t = await token();
    await setAuto({ on: true, order: [t.id] });
    const session = await start();
    const first = lastRun();
    first.push(sdk.init("claude-1"));
    first.push(
      sdk.assistant("m1", [
        sdk.toolUse("toolu_A", "Agent", { description: "Find config", subagent_type: "Explore" }),
      ]),
    );
    first.push(sdk.userText("Find the config file", "toolu_A"));
    first.push(
      sdk.assistant("m2", [sdk.text("In vite.config.ts")], {
        parent: "toolu_A",
        agentId: "agent-1",
      }),
    );
    first.push(sdk.toolResult("toolu_A", "done"));
    first.push(sdk.result("r1"));
    await settle();
    const { sessions } = await verb<{ sessions: SessionSummary[] }>("list", { projectId: "p1" });
    const sub = sessions.find((x) => x.kind === "subagent")!;
    fiveHour("own", 94);
    await send(sub.id, "Check vite.config.ts too");
    await settle();
    expect(first.closed).toBe(true);
    expect(lastRun().options).toMatchObject({
      resume: "claude-1",
      pathToClaudeCodeExecutable: wrapper,
    });
    expect(await stored(session.id)).toMatchObject({ accountId: t.id });
  });

  it("doesn't move back when the old provider has room again", async () => {
    const t = await token();
    await setAuto({ on: true, order: [t.id] });
    const session = await start();
    await idle(lastRun());
    fiveHour("own", 92);
    await send(session.id, "Move");
    await settle();
    await idle(lastRun());
    fiveHour("own", 5);
    await send(session.id, "Stay");
    await settle();
    expect(await stored(session.id)).toMatchObject({ accountId: t.id });
    expect(turns()).toHaveLength(2);
  });

  it("keeps a session to its folder, and says once per window that nothing can take it", async () => {
    const w = await work();
    await setAuto({ on: true, order: [w.id] });
    const session = await start();
    await idle(lastRun());
    fiveHour("own", 93);
    await send(session.id, "One");
    await settle();
    await idle(lastRun());
    await send(session.id, "Two");
    await settle();
    expect(await stored(session.id)).toMatchObject({ accountId: "own" });
    expect((await notes(session.id)).map((n) => n.text)).toEqual([
      expect.stringMatching(
        /^Claude's 5-hour window is at 93% \(resets .+\)\. No other provider can take this session \(Work keeps its history in \/home\/u\/\.claude-work\), so it stays on Claude\.$/,
      ),
    ]);
  });

  it("runs the same family's model there when the target lacks the session's own", async () => {
    const t = await token();
    await setAuto({ on: true, order: [t.id] });
    const session = await start({ model: "claude-sonnet-4-5" });
    await idle(lastRun());
    // Both providers have been read: they offer sonnet (claude-sonnet-5-5) and haiku.
    fiveHour("own", 91);
    events.length = 0;
    await send(session.id, "Go");
    await settle();
    expect(await stored(session.id)).toMatchObject({ accountId: t.id, model: "sonnet" });
    expect((await notes(session.id)).at(-1)!.text).toMatch(
      /It runs Sonnet there in place of claude-sonnet-4-5\. Commands/,
    );
    expect(events.find((e) => e.type === "sessions.autoSwitched")).toMatchObject({
      model: "sonnet",
    });
  });
});

describe("new sessions", () => {
  it("start on the first provider with room while the default is closing; the default stays", async () => {
    const t = await token();
    await setAuto({ on: true, order: [t.id] });
    fiveHour("own", 99, "rejected");
    const session = await start();
    expect(session.accountId).toBe(t.id);
    expect(lastRun().options.pathToClaudeCodeExecutable).toBe(wrapper);
    expect(await notes(session.id)).toEqual([]);
    const providers = (await verb<{ providers: ProviderSummary[] }>("providers", {})).providers;
    expect(providers.find((p) => p.default)!.id).toBe("own");
    // Once the default has room, new sessions go back to it.
    fiveHour("own", 10);
    expect((await start()).accountId).toBe("own");
  });

  it("start on the default when every provider is closing", async () => {
    const t = await token();
    await setAuto({ on: true, order: [t.id] });
    fiveHour("own", 95);
    fiveHour(t.id, 96);
    expect((await start()).accountId).toBe("own");
  });
});

describe("sessions.account, which the waits read", () => {
  it("answers for the provider a session's next turn runs on, and a new session's", async () => {
    const t = await token();
    const session = await start();
    await idle(lastRun());
    fiveHour("own", 100, "rejected");
    expect(await account({ sessionId: session.id })).toMatchObject({ id: "own" });
    expect(await account()).toMatchObject({ id: "own" });
    await setAuto({ on: true, order: [t.id] });
    // Held for Claude's limit, the lead's wake or a room's message sees Token B's room.
    expect(await account({ sessionId: session.id })).toMatchObject({
      id: t.id,
      limits: { fiveHour: null },
    });
    expect(await account()).toMatchObject({ id: t.id });
    // The sidebar's warning reads the default's, whatever auto-switch would do.
    expect(await account({ default: true })).toMatchObject({ id: "own", default: true });
  });
});

describe("a turn a usage limit stopped (slice 2)", () => {
  const hit = (run: FakeRun, uuid: string, options?: Parameters<typeof sdk.limitStopped>[1]) => {
    for (const message of sdk.limitStopped(uuid, options)) run.push(message);
  };
  const userItems = async (id: string) =>
    (await verb<{ items: ChatItem[] }>("transcript", { id })).items.filter(
      (i) => i.kind === "user",
    );

  it("moves to a provider with room and asks it once to carry on", async () => {
    const t = await token();
    await setAuto({ on: true, order: [t.id] });
    const session = await start();
    const first = lastRun();
    first.push(sdk.init("claude-1"));
    await settle();
    events.length = 0;
    hit(first, "r1");
    await settle();
    await settle();
    // The old process ends; the transcript resumes on Token B with dev-hub's one line,
    // not the person's message again.
    expect(first.closed).toBe(true);
    const second = lastRun();
    expect(second).not.toBe(first);
    expect(second.options).toMatchObject({
      resume: "claude-1",
      pathToClaudeCodeExecutable: wrapper,
    });
    expect(second.sent.map((m) => m.message.content)).toEqual([
      "[dev-hub] The last turn stopped at Claude's usage limit and this session moved to " +
        "Token B. Carry on from where you stopped.",
    ]);
    expect((await userItems(session.id)).at(-1)).toMatchObject({ from: "dev-hub" });
    expect(await stored(session.id)).toMatchObject({ accountId: t.id, status: "starting" });
    expect((await notes(session.id)).map((n) => n.text)).toContainEqual(
      expect.stringMatching(
        /^Switched to Token B after the last turn stopped at the limit: Claude's 5-hour limit is reached \(resets .+\)\. This turn reads the context again without the prompt cache\./,
      ),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "sessions.autoSwitched",
        sessionId: session.id,
        from: "own",
        to: t.id,
        window: "five_hour",
        retry: true,
      }),
    );
  });

  it("off a reached limit, moves to a fallback past the threshold, and stays there next turn", async () => {
    const t = await token();
    await setAuto({ on: true, order: [t.id] });
    fiveHour(t.id, 93);
    const session = await start();
    const first = lastRun();
    first.push(sdk.init("claude-1"));
    hit(first, "r1");
    await settle();
    await settle();
    const second = lastRun();
    expect(second.options).toMatchObject({ pathToClaudeCodeExecutable: wrapper });
    expect(await stored(session.id)).toMatchObject({ accountId: t.id });
    second.push(sdk.init("claude-1"));
    second.push(sdk.result("r2"));
    await settle();
    // On Token B at 93% with Claude still out: nowhere has room, so it stays (no ping-pong).
    fiveHour("own", 100, "rejected");
    fiveHour(t.id, 93);
    await send(session.id, "Next");
    await settle();
    expect(lastRun()).toBe(second);
    expect(await stored(session.id)).toMatchObject({ accountId: t.id });
  });

  it("retries once: a limit in the retry's own turn waits as today", async () => {
    const t = await token();
    const c = await add({ name: "Token C", binary: wrapper });
    await setAuto({ on: true, order: [t.id, c.id] });
    const session = await start();
    const first = lastRun();
    first.push(sdk.init("claude-1"));
    hit(first, "r1");
    await settle();
    await settle();
    const second = lastRun();
    second.push(sdk.init("claude-1"));
    hit(second, "r2");
    await settle();
    await settle();
    expect(turns()).toHaveLength(2);
    expect(second.closed).toBe(false);
    expect(await stored(session.id)).toMatchObject({ accountId: t.id, status: "error" });
  });

  /** A first turn that launched a background subagent, still at work when the turn ends. */
  const withBackgroundAgent = (run: FakeRun) => {
    run.push(sdk.init("claude-1"));
    run.push(
      sdk.assistant("m1", [
        sdk.toolUse("toolu_A", "Agent", { description: "Review", subagent_type: "reviewer" }),
      ]),
    );
    run.push(sdk.taskStarted("agent-1", "toolu_A", true));
    run.push(
      sdk.toolResult("toolu_A", "Launched", { toolUseResult: { status: "async_launched" } }),
    );
  };

  it("waits for a background subagent in the stopped process before it moves and carries on", async () => {
    // T-13 on 2026-12-03: the carry-on went into the old process while its reviewer ran.
    const t = await token();
    await setAuto({ on: true, order: [t.id] });
    const session = await start();
    const first = lastRun();
    withBackgroundAgent(first);
    hit(first, "r1");
    await settle();
    await settle();
    expect(first.closed).toBe(false);
    expect(first.sent).toHaveLength(1);
    expect(turns()).toEqual([first]);
    // The subagent hits the same limit and ends: now the process can give way.
    first.push(sdk.taskNotification("agent-1", "toolu_A", "failed"));
    await settle();
    await settle();
    expect(first.closed).toBe(true);
    const second = lastRun();
    expect(second.options).toMatchObject({
      resume: "claude-1",
      pathToClaudeCodeExecutable: wrapper,
    });
    expect(second.sent.map((m) => m.message.content)).toEqual([
      "[dev-hub] The last turn stopped at Claude's usage limit and this session moved to " +
        "Token B. Carry on from where you stopped.",
    ]);
    expect(await stored(session.id)).toMatchObject({ accountId: t.id });
  });

  it("still carries on when the waiting subagent asked for a permission meanwhile", async () => {
    const t = await token();
    await setAuto({ on: true, order: [t.id] });
    const session = await start();
    const first = lastRun();
    withBackgroundAgent(first);
    hit(first, "r1");
    await settle();
    void first.ask("Bash", { command: "ls" }, { agentID: "agent-1" });
    await settle();
    const { sessions } = await verb<{ sessions: SessionSummary[] }>("list", { projectId: "p1" });
    const sub = sessions.find((x) => x.kind === "subagent")!;
    const asked = (await verb<{ items: ChatItem[] }>("transcript", { id: sub.id })).items.at(-1)!;
    const requestId = asked.kind === "permission" ? asked.requestId : "";
    await verb("answer", { id: sub.id, requestId, decision: "allow" });
    // Answered: the parent has no turn of its own open, so it isn't running.
    expect((await stored(session.id)).status).not.toBe("running");
    first.push(sdk.taskNotification("agent-1", "toolu_A", "failed"));
    await settle();
    await settle();
    expect(first.closed).toBe(true);
    expect(lastRun().options).toMatchObject({ pathToClaudeCodeExecutable: wrapper });
    expect(await stored(session.id)).toMatchObject({ accountId: t.id });
  });

  it("starts no turn while dev-hub stops: it moves, says so, and resumes after the restart", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubEnv("DEV_HUB_SHUTDOWN_WAIT_MS", "60000");
    const t = await token();
    await setAuto({ on: true, order: [t.id] });
    const session = await start();
    const first = lastRun();
    withBackgroundAgent(first);
    hit(first, "r1");
    await settle();
    // Another session's turn keeps the shutdown waiting meanwhile.
    await start({ prompt: "Other work" });
    const other = lastRun();
    other.push(sdk.init("claude-2"));
    await settle();
    const stopping = Promise.resolve(feature.stop?.("shutdown"));
    await settle();
    fiveHour("own", 100, "rejected");
    first.push(sdk.taskNotification("agent-1", "toolu_A", "failed"));
    await settle();
    await settle();
    expect(turns()).toEqual([first, other]);
    expect(await stored(session.id)).toMatchObject({ accountId: t.id });
    expect((await notes(session.id)).map((n) => n.text)).toContain(
      "dev-hub is stopping, so this session carries on on Token B after the restart.",
    );
    other.push(sdk.result("r-other"));
    await stopping;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("drops the waiting carry-on when someone sends a message first", async () => {
    const t = await token();
    await setAuto({ on: true, order: [t.id] });
    const session = await start();
    const first = lastRun();
    withBackgroundAgent(first);
    hit(first, "r1");
    await settle();
    await send(session.id, "Go on");
    // That turn ends on its own (the person's message, not dev-hub's), then the subagent ends.
    first.push(sdk.assistant("a2", [sdk.text("Going on")]));
    first.push(sdk.result("r2"));
    await settle();
    // Claude's limit still reached, so a carry-on left waiting would move it.
    fiveHour("own", 100, "rejected");
    first.push(sdk.taskNotification("agent-1", "toolu_A", "failed"));
    await settle();
    await settle();
    const carryOns = fake.runs
      .flatMap((r) => r.sent.map((m) => JSON.stringify(m.message.content)))
      .filter((text) => text.includes("[dev-hub]"));
    expect(carryOns).toEqual([]);
    expect(await stored(session.id)).toMatchObject({ accountId: "own" });
  });

  it("doesn't retry a rate_limit error with no window reached (a 429 after retries)", async () => {
    const t = await token();
    await setAuto({ on: true, order: [t.id] });
    const session = await start();
    const first = lastRun();
    first.push(sdk.init("claude-1"));
    hit(first, "r1", { rejected: false });
    await settle();
    await settle();
    expect(turns()).toEqual([first]);
    expect(await stored(session.id)).toMatchObject({ accountId: "own", status: "error" });
  });

  it("changes nothing while auto-switch is off", async () => {
    const t = await token();
    await setAuto({ order: [t.id] });
    const session = await start();
    const first = lastRun();
    first.push(sdk.init("claude-1"));
    hit(first, "r1");
    await settle();
    await settle();
    expect(turns()).toEqual([first]);
    expect(first.closed).toBe(false);
    expect(await stored(session.id)).toMatchObject({ accountId: "own", status: "error" });
  });

  it("with no provider that can take it, stays and says it waits for the reset", async () => {
    const w = await work();
    await setAuto({ on: true, order: [w.id] });
    const session = await start();
    const first = lastRun();
    first.push(sdk.init("claude-1"));
    hit(first, "r1");
    await settle();
    await settle();
    expect(turns()).toEqual([first]);
    expect(await stored(session.id)).toMatchObject({ accountId: "own", status: "error" });
    expect((await notes(session.id)).map((n) => n.text)).toContainEqual(
      expect.stringMatching(
        /^Claude's 5-hour limit is reached \(resets .+\)\. No other provider can take this session \(Work keeps its history in \/home\/u\/\.claude-work\), so it waits here for the reset\.$/,
      ),
    );
  });
});

describe("a hand switch to a closing provider", () => {
  it("stays there until that window resets", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse("2099-01-01T12:00:00Z"));
    const t = await token();
    await setAuto({ on: true, order: [t.id] });
    const session = await start();
    await idle(lastRun());
    fiveHour(t.id, 95);
    await verb("setProvider", { id: session.id, providerId: t.id });
    await send(session.id, "Stay here");
    await settle();
    expect(await stored(session.id)).toMatchObject({ accountId: t.id });
    await idle(lastRun());
    // Past the reset the pin is gone; a new reading closes Token B again and the session moves.
    vi.setSystemTime(Date.parse("2099-01-01T14:11:00Z"));
    createProviderStore(db).setLimits(
      t.id,
      {
        fiveHour: {
          utilization: 96,
          resetsAt: "2099-01-01T19:00:00.000Z",
          status: "allowed",
          readAt: null,
          reset: false,
        },
        sevenDay: null,
        scoped: [],
      },
      new Date().toISOString(),
    );
    await send(session.id, "Now move");
    await settle();
    expect(await stored(session.id)).toMatchObject({ accountId: "own" });
  });

  it("to a provider with room keeps nothing: the next closing moves it", async () => {
    const t = await token();
    await setAuto({ on: true, order: [t.id] });
    const session = await start();
    await idle(lastRun());
    await verb("setProvider", { id: session.id, providerId: t.id });
    fiveHour(t.id, 95);
    await send(session.id, "Move back");
    await settle();
    expect(await stored(session.id)).toMatchObject({ accountId: "own" });
  });
});

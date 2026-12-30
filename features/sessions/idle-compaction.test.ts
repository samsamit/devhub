// Idle compaction (T-100): an agent's live session that sits idle past the
// person's minutes, with a context past their tokens, gets `/compact` from
// dev-hub while its prompt cache is warm. It stays idle throughout (no turn
// for features to hear), messages sent meanwhile wait, and the chat says so.

import {
  migrate,
  openDatabase,
  type DatabaseSync,
  type HubEvent,
  type VerbContext,
} from "@dev-hub/core";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { ChatItem, SessionSummary } from "./chat.ts";
import { createFakeQuery, sdk, type FakeRun } from "./fake-sdk.ts";
import { createSessionsFeature } from "./manifest.ts";

const PROJECT = { id: "p1", name: "repo", path: "/work/repo", addedAt: "2026-01-01T00:00:00Z" };
const ROLE = { name: "builder", prompt: "You build." };
/** A test minute: the shortest idle time (5 minutes) is 100 ms, the cache's hour 1.2 s. */
const MINUTE_MS = 20;

let db: DatabaseSync;
let fake: ReturnType<typeof createFakeQuery>;
let feature: ReturnType<typeof createSessionsFeature>;
let ctx: VerbContext;
let events: HubEvent[];

beforeEach(async () => {
  db = openDatabase(":memory:");
  migrate(db, [createSessionsFeature()]);
  fake = createFakeQuery();
  feature = createSessionsFeature({
    query: fake.query,
    claudePath: () => "/bin/claude",
    minuteMs: MINUTE_MS,
  });
  events = [];
  ctx = { db, emit: (e) => void events.push(e), call: async () => ({ projects: [PROJECT] }) };
  vi.stubEnv("DEV_HUB_SHUTDOWN_WAIT_MS", "");
  await verb("setIdleCompaction", { idleMinutes: 5 });
});

afterEach(async () => {
  await feature.stop?.("shutdown");
  vi.unstubAllEnvs();
});

async function verb<T = Record<string, unknown>>(name: string, input: unknown): Promise<T> {
  const v = feature.verbs.find((x) => x.name === `sessions.${name}`)!;
  return v.output.parse(await v.run(v.input.parse(input), ctx)) as T;
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = () => wait(10);
/** Past the 5 test minutes of idle time. */
const idle = () => wait(6 * MINUTE_MS);
const items = async (id: string) => (await verb<{ items: ChatItem[] }>("transcript", { id })).items;
const texts = (run: FakeRun) => run.sent.map((m) => m.message.content);
/** Waits (up to a second) for dev-hub's `/compact` to reach the run. */
async function compactSent(run: FakeRun) {
  for (let i = 0; i < 100 && !texts(run).includes("/compact"); i++) await settle();
  expect(texts(run)).toContain("/compact");
}

/** A live session (a room member's, by default) whose first turn ended with `tokens` in context. */
async function afterTurn(tokens = 150_000, input: Record<string, unknown> = { role: ROLE }) {
  const { session } = await verb<{ session: SessionSummary }>("start", {
    projectId: "p1",
    prompt: "Build it",
    ...input,
  });
  const run = fake.runs.at(-1)!;
  run.contextUsage = { totalTokens: tokens, maxTokens: 1_000_000 };
  run.push(sdk.init("claude-1"));
  run.push(sdk.result("r1"));
  await settle();
  events = [];
  return { session, run };
}

/** What Claude Code streams for a `/compact` that worked. */
function compacted(run: FakeRun, pre = 150_000, post = 12_000) {
  const stream: SDKMessage[] = [
    msg({ type: "system", subtype: "status", status: "compacting" }),
    msg({ type: "system", subtype: "status", status: null, compact_result: "success" }),
    sdk.init("claude-1"),
    msg({
      type: "system",
      subtype: "compact_boundary",
      uuid: "boundary-1",
      compact_metadata: { trigger: "manual", pre_tokens: pre, post_tokens: post },
    }),
    sdk.userText("This session is being continued from a previous conversation…", null),
    sdk.result("r-compact"),
  ];
  run.contextUsage = { totalTokens: post, maxTokens: 1_000_000 };
  for (const m of stream) run.push(m);
}
const msg = (value: Record<string, unknown>) => value as unknown as SDKMessage;

const statuses = () =>
  events.flatMap((e) =>
    e.type === "sessions.upserted" ? [(e.session as SessionSummary).status] : [],
  );

describe("the settings", () => {
  it("are on at 50 minutes and 120k tokens by default, and only the user changes them", async () => {
    // A fresh hub: beforeEach shortened the idle time.
    migrate((db = openDatabase(":memory:")), [createSessionsFeature()]);
    ctx = { ...ctx, db };
    expect(await verb("idleCompaction", {})).toEqual({
      settings: { on: true, idleMinutes: 50, minTokens: 120_000 },
    });
    expect(await verb("setIdleCompaction", { on: false, minTokens: 200_000 })).toEqual({
      settings: { on: false, idleMinutes: 50, minTokens: 200_000 },
    });
    expect(events).toContainEqual({
      type: "sessions.idleCompaction",
      settings: { on: false, idleMinutes: 50, minTokens: 200_000 },
    });
    const set = feature.verbs.find((v) => v.name === "sessions.setIdleCompaction")!;
    expect(set.agents).toBe(false);
    // Past the cache's hour, compacting saves nothing.
    await expect(verb("setIdleCompaction", { idleMinutes: 60 })).rejects.toThrow();
  });
});

describe("compacting an idle session", () => {
  it("sends /compact once it sat idle, stays idle, and says so in the chat", async () => {
    const { session, run } = await afterTurn();
    await compactSent(run);
    expect(texts(run)).toEqual(["Build it", "/compact"]);

    compacted(run);
    await settle();
    expect(statuses()).not.toContain("running");
    const notice = (await items(session.id)).find((i) => i.id === "boundary-1");
    expect(notice).toMatchObject({
      kind: "system",
      text: "Compacted after 5 minutes idle, before the prompt cache expired: 150k tokens became a 12k summary.",
    });
    // The compaction's own result ends no turn of the session's.
    expect((await items(session.id)).map((i) => i.id)).not.toContain("r-compact");
    const after = await verb<{ session: SessionSummary }>("transcript", { id: session.id });
    expect(after.session).toMatchObject({ status: "idle", context: { usedTokens: 12_000 } });

    // Once per idle stretch.
    await idle();
    expect(texts(run)).toEqual(["Build it", "/compact"]);
  });

  it("holds a message sent meanwhile until the compaction ends", async () => {
    const { session, run } = await afterTurn();
    await compactSent(run);
    await verb("send", { id: session.id, text: "Next step" });
    await settle();
    expect(texts(run)).toEqual(["Build it", "/compact"]);

    compacted(run);
    await settle();
    expect(texts(run)).toEqual(["Build it", "/compact", "Next step"]);
    run.push(sdk.init("claude-1"));
    run.push(sdk.result("r2"));
    await settle();
    expect((await items(session.id)).map((i) => i.id)).toContain("r2");
    expect(statuses().at(-1)).toBe("idle");
  });

  it("drops a waiting message the person interrupts, and lets the compaction finish", async () => {
    const { session, run } = await afterTurn();
    await compactSent(run);
    await verb("send", { id: session.id, text: "Next step" });
    await verb("interrupt", { id: session.id });
    expect(run.controls.map((c) => c.name)).not.toContain("interrupt");
    compacted(run);
    await settle();
    expect(texts(run)).toEqual(["Build it", "/compact"]);
    const after = await verb<{ session: SessionSummary }>("transcript", { id: session.id });
    expect(after.session.status).toBe("idle");
    expect((await items(session.id)).map((i) => (i.kind === "system" ? i.text : i.kind))).toContain(
      "Interrupted.",
    );
  });

  it("tells the chat when the compaction failed", async () => {
    const { session, run } = await afterTurn();
    await compactSent(run);
    run.push(
      msg({
        type: "system",
        subtype: "status",
        status: null,
        compact_result: "failed",
        compact_error: "Not enough messages to compact.",
      }),
    );
    run.push(sdk.result("r-compact"));
    await settle();
    expect((await items(session.id)).at(-1)).toMatchObject({
      kind: "system",
      text: expect.stringContaining("couldn't compact this idle session: Not enough messages"),
    });
  });
});

describe("which sessions wait", () => {
  it("leaves the person's own sessions alone while an agent's is compacted", async () => {
    const own = await afterTurn(150_000, {});
    const member = await afterTurn();
    await compactSent(member.run);
    expect(texts(own.run)).toEqual(["Build it"]);
  });

  it("follows a settings change at once in sessions idle now", async () => {
    const { run } = await afterTurn();
    await verb("setIdleCompaction", { on: false });
    await idle();
    expect(texts(run)).toEqual(["Build it"]);
    await verb("setIdleCompaction", { on: true });
    await compactSent(run);
  });

  it("waits while a background subagent still works", async () => {
    const control = await afterTurn();
    const { session } = await verb<{ session: SessionSummary }>("start", {
      projectId: "p1",
      prompt: "Build it",
      role: ROLE,
    });
    const run = fake.runs.at(-1)!;
    run.contextUsage = { totalTokens: 150_000, maxTokens: 1_000_000 };
    run.push(sdk.init("claude-2"));
    run.push(
      sdk.assistant("m1", [
        sdk.toolUse("toolu_A", "Agent", { description: "Review", subagent_type: "reviewer" }),
      ]),
    );
    run.push(sdk.taskStarted("agent-1", "toolu_A", true));
    run.push(sdk.result("r1"));
    await compactSent(control.run);
    await idle();
    expect(texts(run)).toEqual(["Build it"]);
    expect(session.id).toBeTruthy();
  });

  it("lets the next turn through when the process ends mid-compaction", async () => {
    const { session, run } = await afterTurn();
    await compactSent(run);
    run.push(msg({ type: "system", subtype: "status", status: "compacting" }));
    await settle();
    run.fail(new Error("Claude Code exited."));
    await settle();
    await verb("send", { id: session.id, text: "Next step" });
    const next = fake.runs.at(-1)!;
    expect(next).not.toBe(run);
    next.push(sdk.init("claude-1"));
    next.push(sdk.result("r2"));
    await settle();
    expect(statuses()).toContain("running");
    const ids = (await items(session.id)).map((i) => i.id);
    expect(ids).toContain("r2");
    expect(await items(session.id)).toContainEqual(
      expect.objectContaining({ text: expect.stringContaining("its process ended") }),
    );
  });
});

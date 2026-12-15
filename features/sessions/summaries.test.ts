// Claude Code's own summaries through the host (LOCAL-51): a tool-call
// summary is a transcript item, a subagent's progress is on its subsession,
// and the project's setting turns tool-call summaries and written progress summaries on or off.

import {
  migrate,
  openDatabase,
  type DatabaseSync,
  type HubEvent,
  type Verb,
  type VerbContext,
} from "@dev-hub/core";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import type { ChatItem, SessionSummary } from "./chat.ts";
import { customisations } from "./customisations.ts";
import { createFakeQuery, sdk, type FakeRun } from "./fake-sdk.ts";
import { createSessionsFeature } from "./manifest.ts";

const PROJECT = { id: "p1", name: "repo", path: "/work/repo", addedAt: "2026-01-01T00:00:00Z" };

let db: DatabaseSync;
let events: HubEvent[];
let fake: ReturnType<typeof createFakeQuery>;
let feature: ReturnType<typeof createSessionsFeature>;
let ctx: VerbContext;
/** The project's `summaries` document, as core's hub.customisations would answer; undefined: core's verb isn't there. */
let subagents: Record<string, unknown> | undefined;
let asked: unknown[];

function boot() {
  fake = createFakeQuery();
  feature = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
  ctx = {
    db,
    emit: (e) => events.push(e),
    verb: (name) => (name === "hub.customisations" && subagents ? ({ name } as Verb) : undefined),
    call: async (name, input) => {
      if (name === "projects.list") return { projects: [PROJECT] };
      if (name === "hub.customisations" && subagents) {
        asked.push(input);
        return { customisations: [{ document: subagents }] };
      }
      throw new Error(`unexpected verb ${name}`);
    },
  };
}

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db, [createSessionsFeature()]);
  events = [];
  subagents = undefined;
  asked = [];
  boot();
});

async function verb<T = Record<string, unknown>>(name: string, input: unknown): Promise<T> {
  const v = feature.verbs.find((x) => x.name === `sessions.${name}`)!;
  return v.output.parse(await v.run(v.input.parse(input), ctx)) as T;
}
const start = async () =>
  (await verb<{ session: SessionSummary }>("start", { projectId: "p1", prompt: "Fix the bug" }))
    .session;
const transcript = async (id: string) =>
  await verb<{ session: SessionSummary; items: ChatItem[] }>("transcript", { id });
const lastRun = (): FakeRun => fake.runs.at(-1)!;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
async function push(...messages: Parameters<FakeRun["push"]>[0][]) {
  for (const m of messages) lastRun().push(m);
  await settle();
}
const kinds = async (id: string) => (await transcript(id)).items.map((i) => i.kind);

describe("a tool-call summary", () => {
  const twoReads = [
    sdk.init("claude-1"),
    sdk.assistant("m1", [sdk.toolUse("toolu_A", "Read", { file_path: "a.txt" })]),
    sdk.assistant("m1", [sdk.toolUse("toolu_B", "Read", { file_path: "b.txt" })], { uuid: "m1b" }),
    sdk.toolResult("toolu_A", "a"),
    sdk.toolResult("toolu_B", "b"),
  ];

  it("joins the transcript as an item and is pushed as that one item", async () => {
    const session = await start();
    await push(...twoReads);
    events = [];
    await push(sdk.toolUseSummary("Read a.txt and b.txt", ["toolu_A", "toolu_B"], "u1"));
    const item = {
      id: "summary:u1",
      at: expect.any(String),
      kind: "summary",
      text: "Read a.txt and b.txt",
      toolUseIds: ["toolu_A", "toolu_B"],
    };
    expect((await transcript(session.id)).items.at(-1)).toEqual(item);
    expect(events).toEqual([{ type: "sessions.item", sessionId: session.id, item }]);
  });

  it("survives a restart, and one that arrives after a resume covers the stored calls", async () => {
    const session = await start();
    await push(...twoReads, sdk.toolUseSummary("Read a.txt", ["toolu_A"], "u1"), sdk.result());

    boot(); // A new server process on the same database.
    await feature.start!(ctx);
    expect(await kinds(session.id)).toEqual(["user", "tool", "tool", "summary", "result"]);

    await verb("send", { id: session.id, text: "Continue" });
    await settle();
    expect(lastRun().options.resume).toBe("claude-1");
    // The resumed query never saw toolu_B's call; its summary still lands.
    await push(sdk.init("claude-1"), sdk.toolUseSummary("Read b.txt", ["toolu_B"], "u2"));
    expect((await transcript(session.id)).items.at(-1)).toMatchObject({
      kind: "summary",
      text: "Read b.txt",
      toolUseIds: ["toolu_B"],
    });
  });
});

describe("a subagent's progress", () => {
  async function withSubagent() {
    const session = await start();
    await push(
      sdk.init("claude-1"),
      sdk.assistant("m1", [
        sdk.toolUse("toolu_A", "Agent", { description: "Look around", prompt: "Look" }),
      ]),
      sdk.taskStarted("agent-1", "toolu_A", false),
    );
    const sub = events.findLast(
      (e) => e.type === "sessions.upserted" && (e.session as SessionSummary).parentId !== null,
    )?.session as SessionSummary;
    return { session, sub };
  }
  const reading = {
    summary: null,
    activity: "Reading a.txt",
    lastToolName: "Read",
    totalTokens: 6700,
    toolUses: 2,
    durationMs: 22875,
    latest: "activity",
  };
  const report = sdk.taskProgress("agent-1", "toolu_A", {
    description: "Reading a.txt",
    lastToolName: "Read",
    usage: { total_tokens: 6700, tool_uses: 2, duration_ms: 22875 },
  });

  it("is null until Claude Code reports, then on the subsession, pushed as that session alone", async () => {
    const { session, sub } = await withSubagent();
    expect(sub.progress ?? null).toBeNull();
    events = [];
    await push(report);
    expect((await transcript(sub.id)).session.progress).toEqual(reading);
    expect(events).toEqual([
      {
        type: "sessions.upserted",
        session: expect.objectContaining({ id: sub.id, progress: reading }),
      },
    ]);
    expect((await transcript(session.id)).session.progress ?? null).toBeNull();
  });

  it("carries Claude Code's written summary, and keeps both after a restart", async () => {
    const { sub } = await withSubagent();
    await push(
      report,
      sdk.taskProgress("agent-1", "toolu_A", {
        description: "Checking the auth module",
        summary: "Checking the auth module",
        usage: { total_tokens: 7000, tool_uses: 2, duration_ms: 31000 },
      }),
    );
    const written = {
      ...reading,
      summary: "Checking the auth module",
      totalTokens: 7000,
      durationMs: 31000,
      latest: "summary",
    };
    expect((await transcript(sub.id)).session.progress).toMatchObject(written);

    // Another change to the session keeps its progress.
    await push(sdk.toolResult("toolu_A", "done"));
    expect((await transcript(sub.id)).session).toMatchObject({ status: "idle", progress: written });

    boot();
    await feature.start!(ctx);
    expect((await transcript(sub.id)).session.progress).toMatchObject(written);
  });
});

describe("a subagent's progress, stored", () => {
  it("writes and announces nothing for a report that changes nothing, and keeps updatedAt", async () => {
    const session = await start();
    await push(
      sdk.init("claude-1"),
      sdk.assistant("m1", [
        sdk.toolUse("toolu_A", "Agent", { description: "Look", prompt: "Look" }),
      ]),
      sdk.taskStarted("agent-1", "toolu_A", false),
    );
    const sub = (await verb<{ sessions: SessionSummary[] }>("list", {})).sessions.find(
      (s) => s.parentId === session.id,
    )!;
    const report = sdk.taskProgress("agent-1", "toolu_A", { description: "Reading a.txt" });
    await push(report);
    const after = (await transcript(sub.id)).session;
    expect(after.updatedAt).toBe(sub.updatedAt);
    events = [];
    await push(report);
    expect(events).toEqual([]);
  });

  it("reads a stored report it can't parse as none", async () => {
    const session = await start();
    db.prepare("UPDATE sessions_sessions SET progress = ? WHERE id = ?").run(
      "{not json",
      session.id,
    );
    expect((await transcript(session.id)).session.progress).toBeNull();
  });
});

describe("the project's subagent progress summaries setting", () => {
  it("is off by default: Claude Code writes no summaries (they spend usage)", async () => {
    await start();
    expect(lastRun().options).not.toHaveProperty("agentProgressSummaries");

    subagents = { progressSummaries: false };
    await start();
    expect(lastRun().options).not.toHaveProperty("agentProgressSummaries");
    expect(asked).toEqual([{ project: "p1", feature: "sessions", name: "summaries" }]);
  });

  it("turned on, applies to the sessions started and resumed from then on, with no restart", async () => {
    const session = await start();
    await push(sdk.init("claude-1"), sdk.result());
    expect(lastRun().options).not.toHaveProperty("agentProgressSummaries");

    subagents = { progressSummaries: true }; // The user switches it in Settings.
    await start();
    expect(lastRun().options.agentProgressSummaries).toBe(true);

    await verb("stop", { id: session.id });
    await verb("send", { id: session.id, text: "Carry on" });
    await settle();
    expect(lastRun().options).toMatchObject({ resume: "claude-1", agentProgressSummaries: true });
  });
});

describe("the project's tool-call summaries setting", () => {
  const VAR = "CLAUDE_CODE_EMIT_TOOL_USE_SUMMARIES";
  const env = () => lastRun().options.env as Record<string, string | undefined>;

  it("turned on, has Claude Code send tool-call summaries: the launch sets its variable", async () => {
    subagents = { toolCalls: true };
    await start();
    expect(env()[VAR]).toBe("1");
    expect(lastRun().options).not.toHaveProperty("agentProgressSummaries");
  });

  it("turned off, clears the variable even when dev-hub's own environment has it", async () => {
    process.env[VAR] = "1";
    try {
      subagents = { toolCalls: false };
      await start();
      expect(env()[VAR]).toBeUndefined();
    } finally {
      delete process.env[VAR];
    }
  });

  it("applies to a session resumed after the switch, with no restart", async () => {
    subagents = { toolCalls: false };
    const session = await start();
    await push(sdk.init("claude-1"), sdk.result());
    expect(env()[VAR]).toBeUndefined();

    subagents = { toolCalls: true };
    await verb("stop", { id: session.id });
    await verb("send", { id: session.id, text: "Carry on" });
    await settle();
    expect(lastRun().options).toMatchObject({ resume: "claude-1" });
    expect(env()[VAR]).toBe("1");
  });

  it("is on in the registered default", () => {
    expect(customisations[0]).toMatchObject({
      name: "summaries",
      default: { toolCalls: true, progressSummaries: false },
    });
  });
});

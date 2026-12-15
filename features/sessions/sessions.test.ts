import {
  migrate,
  openDatabase,
  VerbFailure,
  type DatabaseSync,
  type HubEvent,
  type Verb,
  type VerbContext,
} from "@dev-hub/core";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { ChatItem, SessionSummary } from "./chat.ts";
import { createFakeQuery, sdk, type FakeRun } from "./fake-sdk.ts";
import { relayPrompt } from "./host.ts";
import { createSessionsFeature } from "./manifest.ts";

const PROJECT = { id: "p1", name: "repo", path: "/work/repo", addedAt: "2026-01-01T00:00:00Z" };

let db: DatabaseSync;
let events: HubEvent[];
let fake: ReturnType<typeof createFakeQuery>;
let feature: ReturnType<typeof createSessionsFeature>;
let ctx: VerbContext;
let claudePath: () => string;

function boot() {
  fake = createFakeQuery();
  feature = createSessionsFeature({ query: fake.query, claudePath: () => claudePath() });
  ctx = {
    db,
    emit: (e) => events.push(e),
    call: async (name) => {
      if (name !== "projects.list") throw new Error(`unexpected verb ${name}`);
      return { projects: [PROJECT] };
    },
  };
}

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db, [createSessionsFeature()]);
  events = [];
  claudePath = () => "/bin/claude";
  boot();
});

/** Runs a sessions verb through the manifest, the way a transport does. */
async function verb<T = Record<string, unknown>>(name: string, input: unknown): Promise<T> {
  const v = feature.verbs.find((x) => x.name === `sessions.${name}`)!;
  return v.output.parse(await v.run(v.input.parse(input), ctx)) as T;
}

const start = async (prompt = "Fix the bug") =>
  (await verb<{ session: SessionSummary }>("start", { projectId: "p1", prompt })).session;
const transcript = async (id: string) =>
  await verb<{ session: SessionSummary; items: ChatItem[] }>("transcript", { id });
const status = async (id: string) => (await transcript(id)).session.status;
const lastRun = (): FakeRun => fake.runs.at(-1)!;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
async function push(...messages: Parameters<FakeRun["push"]>[0][]) {
  for (const m of messages) lastRun().push(m);
  await settle();
}

describe("sessions.start", () => {
  it("runs the installed claude in the project's folder with the project's settings", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-test");
    const session = await start("Fix the bug\nin parser.ts");
    vi.unstubAllEnvs();
    expect(session).toMatchObject({
      projectId: "p1",
      parentId: null,
      kind: "session",
      title: "Fix the bug",
      status: "starting",
      claudeSessionId: null,
    });
    const { options } = lastRun();
    expect(options).toMatchObject({
      pathToClaudeCodeExecutable: "/bin/claude",
      cwd: "/work/repo",
      settingSources: ["user", "project", "local"],
      includePartialMessages: true,
    });
    expect(options.permissionMode).toBe("default");
    expect(options.resume).toBeUndefined();
    // No library verb registered (the library is off): no plugins.
    expect(options).not.toHaveProperty("plugins");
    expect(options.env && "ANTHROPIC_API_KEY" in options.env).toBe(true);
    expect(options.env?.ANTHROPIC_API_KEY).toBeUndefined();
    await settle();
    expect(lastRun().sent.map((m) => m.message.content)).toEqual(["Fix the bug\nin parser.ts"]);
  });

  it("records the prompt as the first user item and announces the session", async () => {
    const session = await start();
    const { items } = await transcript(session.id);
    expect(items).toEqual([expect.objectContaining({ kind: "user", text: "Fix the bug" })]);
    // Its provider's session count goes too.
    expect(events.map((e) => e.type)).toEqual([
      "sessions.providerUpserted",
      "sessions.upserted",
      "sessions.item",
    ]);
  });

  it("runs in a hidden project (one dev-hub keeps for itself, like the lead's folder)", async () => {
    ctx.call = async (name, input) => {
      if (name !== "projects.list") throw new Error(`unexpected verb ${name}`);
      const { includeHidden } = input as { includeHidden?: boolean };
      return { projects: includeHidden ? [{ ...PROJECT, hidden: true }] : [] };
    };
    expect((await start()).projectId).toBe("p1");
    expect(lastRun().options.cwd).toBe("/work/repo");
  });

  it("fails for an unknown project", async () => {
    await expect(verb("start", { projectId: "nope", prompt: "hi" })).rejects.toBeInstanceOf(
      VerbFailure,
    );
  });
});

describe("dev-hub's library", () => {
  const LIBRARY = "/home/.dev-hub/library";
  beforeEach(() => {
    // library.plugins, registered: sessions find it by name, as they would the real one.
    const plugins = { name: "library.plugins" } as Verb;
    ctx = {
      ...ctx,
      verb: (name) => (name === "library.plugins" ? plugins : undefined),
      call: async (name) => {
        if (name === "projects.list") return { projects: [PROJECT] };
        if (name === "library.plugins") {
          return { plugins: [{ name: "dev-hub", path: LIBRARY }] };
        }
        throw new Error(`unexpected verb ${name}`);
      },
    };
  });

  it("is loaded as a local plugin into every session it starts and resumes", async () => {
    const session = await start();
    expect(lastRun().options.plugins).toEqual([{ type: "local", path: LIBRARY }]);
    await push(sdk.init("claude-1"), sdk.result());
    await verb("stop", { id: session.id });
    await verb("send", { id: session.id, text: "Carry on" });
    await settle();
    expect(lastRun().options).toMatchObject({
      resume: "claude-1",
      plugins: [{ type: "local", path: LIBRARY }],
    });
  });

  it("is loaded into the probe that reads a project's commands, so its skills show there", async () => {
    // An initialize that answers at once, so the probe doesn't wait.
    fake = createFakeQuery(undefined, { apiKeySource: "none", apiProvider: "firstParty" });
    feature = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
    await verb("commands", { projectId: "p1" });
    expect(lastRun().options).toMatchObject({
      persistSession: false,
      plugins: [{ type: "local", path: LIBRARY }],
    });
  });

  it("is not loaded into a session with a profile, which has no tools to use it", async () => {
    const profile = { appendSystemPrompt: "Lead.", scopeVerb: "lead.visible" };
    await verb("startWithProfile", { projectId: "p1", prompt: "Hi", profile });
    expect(lastRun().options).not.toHaveProperty("plugins");
  });

  it("marks a profile session as having dev-hub's tools only, from its first event on", async () => {
    feature = createSessionsFeature({
      query: fake.query,
      claudePath: () => "/bin/claude",
      permissionMode: "acceptEdits",
    });
    const profile = { appendSystemPrompt: "Lead.", scopeVerb: "lead.visible" };
    const { session } = (await verb("startWithProfile", {
      projectId: "p1",
      prompt: "Hi",
      profile,
    })) as { session: { id: string; hubToolsOnly?: boolean } };
    expect(session).toMatchObject({ hubToolsOnly: true, permissionMode: "default" });
    expect(events.find((e) => e.type === "sessions.upserted")).toMatchObject({
      session: { id: session.id, hubToolsOnly: true },
    });
    const plain = await start();
    expect(plain.hubToolsOnly).toBe(false);
  });

  it("without a prompt waits idle, with no turn, until the first message starts Claude", async () => {
    const profile = { appendSystemPrompt: "Lead.", scopeVerb: "lead.visible" };
    const { session } = await verb<{ session: SessionSummary }>("startWithProfile", {
      projectId: "p1",
      profile,
    });
    expect(session).toMatchObject({ status: "idle", claudeSessionId: null });
    expect(fake.runs).toHaveLength(0);
    expect((await transcript(session.id)).items).toEqual([]);

    await verb("send", { id: session.id, text: "Which projects can you see?" });
    await settle();
    expect(fake.runs).toHaveLength(1);
    expect(lastRun().options).not.toHaveProperty("resume");
    expect(lastRun().options).toMatchObject({ systemPrompt: { append: "Lead." } });
    expect(lastRun().sent.map((m) => m.message.content)).toEqual(["Which projects can you see?"]);
    const { items } = await transcript(session.id);
    expect(items.map((i) => i.kind)).toEqual(["user"]);
  });
});

describe("a running session", () => {
  it("follows Claude through a turn: session id, streamed text, result, idle", async () => {
    const session = await start();
    await push(sdk.init("claude-1"));
    expect((await transcript(session.id)).session).toMatchObject({
      claudeSessionId: "claude-1",
      status: "running",
    });
    await push(sdk.streamStart("m1"), sdk.blockStart(0, "text"), sdk.delta(0, "Hi"));
    expect(events.at(-1)).toEqual({
      type: "sessions.delta",
      sessionId: session.id,
      itemId: "m1:0",
      text: "Hi",
      offset: 0,
    });
    await push(sdk.assistant("m1", [sdk.text("Hi there")]), sdk.result("r1"));
    const { session: after, items } = await transcript(session.id);
    expect(after.status).toBe("idle");
    expect(items.map((i) => i.kind)).toEqual(["user", "assistant", "result"]);
    expect(items[1]).toMatchObject({ text: "Hi there", streaming: false });
  });

  it("sends a follow-up into the live query", async () => {
    const session = await start();
    await push(sdk.init("claude-1"), sdk.result());
    await verb("send", { id: session.id, text: "Now add a test" });
    await settle();
    expect(fake.runs).toHaveLength(1);
    expect(lastRun().sent.map((m) => m.message.content)).toEqual(["Fix the bug", "Now add a test"]);
    expect(await status(session.id)).toBe("running");
  });

  it("stores streamed text when its block ends, not on every token", async () => {
    const session = await start();
    await push(sdk.init("claude-1"), sdk.streamStart("m1"), sdk.blockStart(0, "text"));
    const prepare = vi.spyOn(db, "prepare");
    await push(sdk.delta(0, "a"), sdk.delta(0, "b"), sdk.delta(0, "c"));
    expect(prepare).not.toHaveBeenCalled();
    prepare.mockRestore();
    const deltas = events.filter((e) => e.type === "sessions.delta");
    expect(deltas.map((e) => [e.text, e.offset])).toEqual([
      ["a", 0],
      ["b", 1],
      ["c", 2],
    ]);
    // A page loading mid-stream gets the text streamed so far, where the next offset follows.
    expect((await transcript(session.id)).items.at(-1)).toMatchObject({ text: "abc" });
    await push(sdk.blockStop(0));
    expect((await transcript(session.id)).items.at(-1)).toMatchObject({ text: "abc" });
  });

  it("fails to start without claude, leaving no session behind", async () => {
    claudePath = () => {
      throw new VerbFailure("Claude Code (`claude`) is not on PATH");
    };
    await expect(start()).rejects.toThrow(/not on PATH/);
    expect((await verb<{ sessions: SessionSummary[] }>("list", {})).sessions).toEqual([]);
    expect(fake.runs).toHaveLength(0);
  });

  it("marks a turn that ends in an error as failed, and runs it again on the next message", async () => {
    const session = await start();
    // e.g. model_not_found: Claude Code ends the turn with an error result and stays up.
    await push(sdk.init("claude-1"), sdk.result("r1", true));
    expect(await status(session.id)).toBe("error");
    const failed = events.filter((e) => e.type === "sessions.upserted").at(-1)!;
    expect((failed.session as SessionSummary).status).toBe("error");
    // The process is still up: the next message goes into the same query.
    await verb("send", { id: session.id, text: "Try again" });
    await settle();
    expect(fake.runs).toHaveLength(1);
    expect(await status(session.id)).toBe("running");
    await push(sdk.result("r2"));
    expect(await status(session.id)).toBe("idle");
  });

  it("reports a failed query as an error with a notice", async () => {
    const session = await start();
    lastRun().fail(new Error("claude crashed"));
    await settle();
    const { session: after, items } = await transcript(session.id);
    expect(after.status).toBe("error");
    expect(items.at(-1)).toMatchObject({ kind: "system", text: "claude crashed" });
  });
});

describe("permissions and questions", () => {
  it("waits for sessions.answer, then allows the tool call", async () => {
    const session = await start();
    await push(sdk.init("claude-1"));
    const decision = lastRun().ask("Bash", { command: "ls" });
    await settle();
    const pending = (await transcript(session.id)).items.at(-1)!;
    expect(pending).toMatchObject({
      kind: "permission",
      toolName: "Bash",
      input: { command: "ls" },
      status: "pending",
    });
    expect(await status(session.id)).toBe("waiting");

    // Streaming during the wait does not hide that it waits.
    await push(sdk.streamStart("m2"));
    expect(await status(session.id)).toBe("waiting");

    const requestId = pending.kind === "permission" ? pending.requestId : "";
    const { item } = await verb<{ item: ChatItem }>("answer", {
      id: session.id,
      requestId,
      decision: "allow",
    });
    expect(item).toMatchObject({ status: "allowed" });
    expect(await decision).toEqual({ behavior: "allow", updatedInput: { command: "ls" } });
    expect(await status(session.id)).toBe("running");
  });

  it("denies with the user's message", async () => {
    const session = await start();
    const decision = lastRun().ask("Write", { file_path: "/x" });
    await settle();
    const pending = (await transcript(session.id)).items.at(-1)!;
    await verb("answer", {
      id: session.id,
      requestId: pending.kind === "permission" ? pending.requestId : "",
      decision: "deny",
      message: "Use the other file",
    });
    expect(await decision).toEqual({ behavior: "deny", message: "Use the other file" });
  });

  it("turns AskUserQuestion into a question and returns the answers as updatedInput", async () => {
    const session = await start();
    const questions = [
      {
        question: "Which library?",
        header: "Library",
        multiSelect: false,
        options: [
          { label: "date-fns", description: "Small" },
          { label: "luxon", description: "Zones" },
        ],
      },
    ];
    const decision = lastRun().ask("AskUserQuestion", { questions });
    await settle();
    const pending = (await transcript(session.id)).items.at(-1)!;
    expect(pending).toMatchObject({
      kind: "question",
      questions,
      status: "pending",
      answers: null,
    });
    const requestId = pending.kind === "question" ? pending.requestId : "";

    await expect(
      verb("answer", { id: session.id, requestId, decision: "allow", answers: {} }),
    ).rejects.toThrow(/missing "Which library\?"/);

    const answers = { "Which library?": "luxon" };
    const { item } = await verb<{ item: ChatItem }>("answer", {
      id: session.id,
      requestId,
      decision: "allow",
      answers,
    });
    expect(item).toMatchObject({ status: "answered", answers });
    expect(await decision).toEqual({ behavior: "allow", updatedInput: { questions, answers } });
  });

  it("passes an Other answer (the person's own words) to Claude and refuses a blank one", async () => {
    const session = await start();
    const questions = [
      {
        question: "Which fields?",
        header: "Fields",
        multiSelect: true,
        options: [
          { label: "Email", description: "" },
          { label: "Name", description: "" },
        ],
      },
      {
        question: "Which region?",
        header: "Region",
        multiSelect: false,
        options: [
          { label: "EU", description: "" },
          { label: "US", description: "" },
        ],
      },
    ];
    const decision = lastRun().ask("AskUserQuestion", { questions });
    await settle();
    const pending = (await transcript(session.id)).items.at(-1)!;
    const requestId = pending.kind === "question" ? pending.requestId : "";

    await expect(
      verb("answer", {
        id: session.id,
        requestId,
        decision: "allow",
        answers: { "Which fields?": "Email", "Which region?": "  " },
      }),
    ).rejects.toThrow(/missing "Which region\?"/);

    const answers = { "Which fields?": "Email, Phone number", "Which region?": "Ask legal first" };
    await verb("answer", {
      id: session.id,
      requestId,
      decision: "allow",
      answers: { ...answers, "Which region?": "  Ask legal first  " },
    });
    expect(await decision).toEqual({ behavior: "allow", updatedInput: { questions, answers } });
  });

  it("fails for a request that is not pending", async () => {
    const session = await start();
    await expect(
      verb("answer", { id: session.id, requestId: "nope", decision: "allow" }),
    ).rejects.toThrow(/no pending request/);
  });
});

describe("subagents", () => {
  async function withSubagent() {
    const session = await start();
    await push(
      sdk.init("claude-1"),
      sdk.assistant("m1", [
        sdk.toolUse("toolu_A", "Agent", { description: "Find config", subagent_type: "Explore" }),
      ]),
      sdk.userText("Find the config file", "toolu_A"),
      sdk.assistant("m2", [sdk.text("It is in vite.config.ts")], {
        parent: "toolu_A",
        agentId: "agent-1",
      }),
    );
    const { sessions } = await verb<{ sessions: SessionSummary[] }>("list", { projectId: "p1" });
    return { session, sub: sessions.find((s) => s.kind === "subagent")! };
  }

  it("lists a subagent as a subsession with its own transcript", async () => {
    const { session, sub } = await withSubagent();
    expect(sub).toMatchObject({
      parentId: session.id,
      title: "Find config",
      agentType: "Explore",
      status: "running",
      projectId: "p1",
    });
    const tool = (await transcript(session.id)).items.find((i) => i.kind === "tool");
    expect(tool).toMatchObject({ name: "Agent", subsessionId: sub.id });
    expect((await transcript(sub.id)).items.map((i) => i.kind)).toEqual(["user", "assistant"]);
    await push(sdk.toolResult("toolu_A", "done"));
    expect(await status(sub.id)).toBe("idle");
  });

  it("asks a subagent's permission in the subagent's transcript", async () => {
    const { session, sub } = await withSubagent();
    void lastRun().ask("Bash", { command: "ls" }, { agentID: "agent-1" });
    await settle();
    expect((await transcript(sub.id)).items.at(-1)).toMatchObject({ kind: "permission" });
    expect(await status(sub.id)).toBe("waiting");
    expect(await status(session.id)).toBe("waiting");
  });

  const items = async (id: string) => (await transcript(id)).items;
  const summary = async (id: string) => (await transcript(id)).session;
  const sentText = (n: number) => lastRun().sent[n]?.message.content as string;

  it("records its agent id: Claude Code can resume it", async () => {
    const { sub } = await withSubagent();
    expect(sub).toMatchObject({ agentId: "agent-1", continuation: "resume" });
    expect((await transcript((await start()).id)).session.continuation).toBeNull();
  });

  it("labels a message passed on for someone other than the user, in both transcripts", async () => {
    const { session, sub } = await withSubagent();
    await push(sdk.toolResult("toolu_A", "done"), sdk.result());
    const v = feature.verbs.find((x) => x.name === "sessions.send")!;
    await v.run(v.input.parse({ id: sub.id, text: "Report", from: "dev-hub" }), ctx);
    expect((await items(sub.id)).at(-1)).toMatchObject({ kind: "user", from: "dev-hub" });
    expect((await items(session.id)).at(-1)).toMatchObject({
      kind: "system",
      text: expect.stringMatching(/from dev-hub on to the subagent/),
    });
  });

  it("passes a message on through its parent and streams the resumed run into the same subsession", async () => {
    const { session, sub } = await withSubagent();
    await push(sdk.toolResult("toolu_A", "done"), sdk.result());
    const before = (await verb<{ sessions: SessionSummary[] }>("list", {})).sessions.length;

    const { session: after } = await verb<{ session: SessionSummary }>("send", {
      id: sub.id,
      text: "Now check vite.config.ts too",
    });
    await settle();
    expect(after).toMatchObject({ id: sub.id, status: "running" });
    expect(fake.runs).toHaveLength(1);
    expect(sentText(1)).toBe(
      relayPrompt({ title: "Find config", agentId: "agent-1" }, "Now check vite.config.ts too"),
    );
    expect((await items(sub.id)).at(-1)).toMatchObject({
      kind: "user",
      text: "Now check vite.config.ts too",
    });
    // The parent shows a notice, not the relay prompt.
    const parentItems = await items(session.id);
    expect(parentItems.at(-1)).toMatchObject({
      kind: "system",
      text: expect.stringMatching(/Passed/),
    });
    expect(parentItems.some((i) => i.kind === "user" && i.text.includes("SendMessage"))).toBe(
      false,
    );

    await push(
      sdk.taskStarted("agent-1", "toolu_SEND", true),
      sdk.assistant("m3", [sdk.text("Also in tsconfig")], {
        parent: "toolu_A",
        agentId: "agent-1",
      }),
      sdk.result("result-2"),
    );
    expect((await items(sub.id)).at(-1)).toMatchObject({
      kind: "assistant",
      text: "Also in tsconfig",
    });
    expect(await status(sub.id)).toBe("running");
    await push(sdk.taskNotification("agent-1", "toolu_SEND", "completed"));
    expect(await status(sub.id)).toBe("idle");
    expect((await verb<{ sessions: SessionSummary[] }>("list", {})).sessions).toHaveLength(before);
  });

  it("after a restart, resumes the parent and finds the subsession by agent id", async () => {
    const { session, sub } = await withSubagent();
    await push(sdk.toolResult("toolu_A", "done"), sdk.result());
    await verb("stop", { id: session.id });
    boot();

    await verb("send", { id: sub.id, text: "Once more" });
    await settle();
    expect(lastRun().options.resume).toBe("claude-1");
    expect(sentText(0)).toContain('to` set to "agent-1"');
    await push(
      sdk.init("claude-1"),
      sdk.taskStarted("agent-1", "toolu_SEND2", true),
      sdk.assistant("m4", [sdk.text("Again")], { parent: "toolu_NEW", agentId: "agent-1" }),
    );
    expect((await items(sub.id)).at(-1)).toMatchObject({ kind: "assistant", text: "Again" });
    expect(
      (await items(session.id)).some((i) => i.kind === "assistant" && i.text === "Again"),
    ).toBe(false);
  });

  it("goes back to idle with a notice when the parent doesn't pass the message on", async () => {
    const { sub } = await withSubagent();
    await push(sdk.toolResult("toolu_A", "done"), sdk.result());
    await verb("send", { id: sub.id, text: "Hello?" });
    await push(sdk.result("result-2"));
    expect(await status(sub.id)).toBe("idle");
    expect((await items(sub.id)).at(-1)).toMatchObject({
      kind: "system",
      text: expect.stringMatching(/didn't pass the message on/),
    });
  });

  describe("relay tagging", () => {
    /** The parent's relay turn: SendMessage, "Passed on.", its result. */
    const relayTurn = (n: number) => [
      sdk.assistant(`relay-${n}`, [
        sdk.toolUse(`toolu_SEND${n}`, "SendMessage", { to: "agent-1" }),
      ]),
      sdk.taskStarted("agent-1", `toolu_SEND${n}`, true),
      sdk.toolResult(`toolu_SEND${n}`, "sent"),
      sdk.assistant(`passed-${n}`, [sdk.text("Passed on.")]),
      sdk.result(`result-relay-${n}`),
    ];
    /** The resumed subagent answers and ends: Claude Code tells the parent. */
    const subagentRun = (n: number) => [
      sdk.assistant(`sub-${n}`, [sdk.text(`Answer ${n}`)], {
        parent: `toolu_SEND${n}`,
        agentId: "agent-1",
      }),
      sdk.taskNotification("agent-1", `toolu_SEND${n}`, "completed"),
    ];
    const followUp = (n: number) => [
      sdk.assistant(`ack-${n}`, [sdk.text("The subagent answered.")]),
      sdk.result(`result-ack-${n}`),
    ];
    const newItems = async (id: string, from: number) => (await items(id)).slice(from);

    it("tags the relay turn and the follow-up turn for the subsession", async () => {
      const { session, sub } = await withSubagent();
      await push(sdk.toolResult("toolu_A", "done"), sdk.result());
      const before = (await items(session.id)).length;
      expect((await items(session.id)).every((i) => i.relayFor === undefined)).toBe(true);

      await verb("send", { id: sub.id, text: "Check tsconfig too" });
      await push(...relayTurn(1), ...subagentRun(1), ...followUp(1));

      const added = await newItems(session.id, before);
      expect(added.map((i) => i.kind)).toEqual([
        "system",
        "tool",
        "assistant",
        "result",
        "assistant",
        "result",
      ]);
      expect(added.every((i) => i.relayFor === sub.id)).toBe(true);
      // dev-hub's relay instruction is never a user item in the parent.
      expect(
        (await items(session.id)).some((i) => i.kind === "user" && i.text.includes("[dev-hub]")),
      ).toBe(false);
      expect((await items(sub.id)).slice(-2)).toMatchObject([
        { kind: "user", text: "Check tsconfig too" },
        { kind: "assistant", text: "Answer 1" },
      ]);
      expect((await items(sub.id)).every((i) => i.relayFor === undefined)).toBe(true);
    });

    it("leaves the user's own turn in between, and what follows it, untagged", async () => {
      const { session, sub } = await withSubagent();
      await push(sdk.toolResult("toolu_A", "done"), sdk.result());
      await verb("send", { id: sub.id, text: "Check tsconfig too" });
      await push(...relayTurn(1));
      const afterRelay = (await items(session.id)).length;

      await verb("send", { id: session.id, text: "What are you doing?" });
      await push(sdk.assistant("own", [sdk.text("Waiting.")]), sdk.result("result-own"));
      await push(...subagentRun(1), ...followUp(1));

      const added = await newItems(session.id, afterRelay);
      expect(added.map((i) => i.kind)).toEqual([
        "user",
        "assistant",
        "result",
        "assistant",
        "result",
      ]);
      expect(added.every((i) => i.relayFor === undefined)).toBe(true);
    });

    it("a user's message sent during the relay turn ends the tagging", async () => {
      const { session, sub } = await withSubagent();
      await push(sdk.toolResult("toolu_A", "done"), sdk.result());
      await verb("send", { id: sub.id, text: "Check tsconfig too" });
      const [send, ...rest] = relayTurn(1);
      await push(send!);
      await verb("send", { id: session.id, text: "Also fix the bug" });
      await push(...rest);
      const parent = await items(session.id);
      expect(parent.find((i) => i.id === "tool:toolu_SEND1")?.relayFor).toBe(sub.id);
      expect(parent.find((i) => i.kind === "user")?.relayFor).toBeUndefined();
      expect(parent.at(-1)).toMatchObject({ kind: "result" });
      expect(parent.at(-1)?.relayFor).toBeUndefined();
    });

    it("tags two relays in a row, each for its own run", async () => {
      const { session, sub } = await withSubagent();
      await push(sdk.toolResult("toolu_A", "done"), sdk.result());
      const before = (await items(session.id)).length;
      await verb("send", { id: sub.id, text: "One" });
      await push(...relayTurn(1), ...subagentRun(1), ...followUp(1));
      await verb("send", { id: sub.id, text: "Two" });
      await push(...relayTurn(2), ...subagentRun(2), ...followUp(2));
      const added = await newItems(session.id, before);
      expect(added).toHaveLength(12);
      expect(added.every((i) => i.relayFor === sub.id)).toBe(true);
    });

    it("tags a relay sent while the parent works on the user's turn from its next turn on", async () => {
      const { session, sub } = await withSubagent();
      await push(sdk.toolResult("toolu_A", "done"), sdk.result());
      await verb("send", { id: session.id, text: "Refactor it" });
      await push(sdk.assistant("busy", [sdk.text("Working on it")]));
      await verb("send", { id: sub.id, text: "Check tsconfig too" });
      // Claude Code folds the relay into the running turn.
      await push(...relayTurn(1).slice(0, 4), sdk.result("result-busy"));
      const parent = await items(session.id);
      expect(parent.find((i) => i.kind === "user")?.relayFor).toBeUndefined();
      expect(parent.find((i) => i.id === "tool:toolu_SEND1")?.relayFor).toBeUndefined();
      expect(parent.find((i) => i.kind === "system")?.relayFor).toBe(sub.id);
      const afterBusy = parent.length;
      await push(...subagentRun(1), ...followUp(1));
      const added = await newItems(session.id, afterBusy);
      expect(added).toHaveLength(2);
      expect(added.every((i) => i.relayFor === sub.id)).toBe(true);
    });

    it("a relay the parent didn't pass on expects no follow-up", async () => {
      const { session, sub } = await withSubagent();
      await push(sdk.toolResult("toolu_A", "done"), sdk.result());
      await verb("send", { id: sub.id, text: "Hello?" });
      await push(sdk.assistant("no", [sdk.text("No.")]), sdk.result("result-2"));
      const before = (await items(session.id)).length;
      // Some other background work ends later and Claude Code runs a turn for it.
      await push(sdk.assistant("later", [sdk.text("Other news")]), sdk.result("result-3"));
      expect((await newItems(session.id, before)).every((i) => i.relayFor === undefined)).toBe(
        true,
      );
    });
  });

  it("stops on its own: the parent stops only that subagent and goes on", async () => {
    const { session, sub } = await withSubagent();
    const { session: stopped } = await verb<{ session: SessionSummary }>("stop", { id: sub.id });
    expect(lastRun().stoppedTasks).toEqual(["agent-1"]);
    expect(lastRun().closed).toBe(false);
    expect(stopped).toMatchObject({ status: "stopped", continuation: "fork" });
    expect(await status(session.id)).toBe("running");
    // Its blocked Agent call then ends as interrupted: it stays stopped, not failed.
    await push(
      sdk.toolResult("toolu_A", "[Request interrupted by user for tool use]", { isError: true }),
    );
    expect(await status(sub.id)).toBe("stopped");
    expect(await status(session.id)).toBe("running");
  });

  it("a stop Claude Code refuses fails and leaves the subagent running", async () => {
    const { session, sub } = await withSubagent();
    lastRun().refuse.add("stopTask");
    await expect(verb("stop", { id: sub.id })).rejects.toThrow(/no such task/);
    expect(await status(sub.id)).toBe("running");
    // Its call then fails on its own: a failure, not a stop.
    await push(sdk.toolResult("toolu_A", "crashed", { isError: true }));
    expect(await status(sub.id)).toBe("error");
    expect(await status(session.id)).toBe("running");
  });

  it("a stopped subagent continues in place as a fork seeded with its transcript", async () => {
    const { session: parent, sub } = await withSubagent();
    await verb("stop", { id: parent.id });
    expect(await summary(sub.id)).toMatchObject({ status: "stopped", continuation: "fork" });

    await verb("send", { id: sub.id, text: "Now edit it" });
    await settle();
    expect(fake.runs).toHaveLength(2);
    expect(lastRun().options.resume).toBeUndefined();
    expect(sentText(0)).toContain("It is in vite.config.ts");
    expect(sentText(0)).toMatch(/Now edit it$/);
    expect((await items(sub.id)).map((i) => i.kind)).toEqual([
      "user",
      "assistant",
      "system",
      "user",
    ]);

    await push(sdk.init("claude-sub"), sdk.assistant("m5", [sdk.text("Edited")]));
    expect((await items(sub.id)).at(-1)).toMatchObject({ kind: "assistant", text: "Edited" });
    expect(await summary(sub.id)).toMatchObject({
      claudeSessionId: "claude-sub",
      status: "running",
      continuation: "fork",
    });

    // Its permission requests wait in the same subsession and are answered there.
    void lastRun().ask("Bash", { command: "ls" });
    await settle();
    const request = (await items(sub.id)).at(-1) as Extract<ChatItem, { kind: "permission" }>;
    expect(await status(sub.id)).toBe("waiting");
    await verb("answer", { id: sub.id, requestId: request.requestId, decision: "allow" });
    expect(await status(sub.id)).toBe("running");

    await push(sdk.result());
    await verb("send", { id: sub.id, text: "Thanks" });
    await settle();
    expect(fake.runs).toHaveLength(2);
    expect(sentText(1)).toBe("Thanks");
    expect((await verb<{ sessions: SessionSummary[] }>("list", {})).sessions).toHaveLength(2);
  });

  it("a fork keeps its seed until Claude is up, so a launch that fails sends it again", async () => {
    const { session: parent, sub } = await withSubagent();
    await verb("stop", { id: parent.id });
    await verb("send", { id: sub.id, text: "Now edit it" });
    lastRun().fail(new Error("claude crashed"));
    await settle();
    expect(await status(sub.id)).toBe("error");

    await verb("send", { id: sub.id, text: "Try again" });
    await settle();
    expect(sentText(0)).toContain("It is in vite.config.ts");
    expect(
      (await items(sub.id)).filter((i) => i.kind === "system" && i.text.startsWith("Continued")),
    ).toHaveLength(1);

    await push(sdk.init("claude-2"), sdk.result());
    await verb("stop", { id: sub.id });
    await verb("send", { id: sub.id, text: "Later" });
    await settle();
    expect(lastRun().options.resume).toBe("claude-2");
    expect(lastRun().sent.map((m) => m.message.content)).toEqual(["Later"]);
  });

  it("forks a subagent without an agent id only once it has ended", async () => {
    const session = await start();
    await push(
      sdk.init("claude-1"),
      sdk.assistant("m1", [sdk.toolUse("toolu_A", "Agent", { description: "Old" })]),
    );
    const sub = (await verb<{ sessions: SessionSummary[] }>("list", {})).sessions.find(
      (s) => s.parentId === session.id,
    )!;
    expect(sub).toMatchObject({ agentId: null, continuation: "fork", status: "running" });
    await expect(verb("send", { id: sub.id, text: "hi" })).rejects.toThrow(/still running/);
  });

  it("stopping the parent leaves a live fork running", async () => {
    const { session: parent, sub } = await withSubagent();
    await verb("stop", { id: parent.id });
    await verb("send", { id: sub.id, text: "Now edit it" });
    await push(sdk.init("claude-2"));
    await verb("send", { id: parent.id, text: "Back to you" });
    await settle();
    await verb("stop", { id: parent.id });
    expect(await status(sub.id)).toBe("running");
  });
});

describe("stopping and resuming", () => {
  it("says while a claude process runs for a session, so an idle one can be stopped", async () => {
    const session = await start();
    expect((await transcript(session.id)).session.live).toBe(true);
    await push(sdk.init("claude-1"), sdk.result("r1"));
    const idle = (await transcript(session.id)).session;
    expect(idle).toMatchObject({ status: "idle", live: true });
    await verb("stop", { id: session.id });
    expect((await transcript(session.id)).session).toMatchObject({
      status: "stopped",
      live: false,
    });
    expect(events.filter((e) => e.type === "sessions.upserted").at(-1)).toMatchObject({
      session: { id: session.id, live: false },
    });
    // Sent again: resumed, live again.
    await verb("send", { id: session.id, text: "More" });
    await settle();
    expect((await transcript(session.id)).session.live).toBe(true);
  });

  it("restarts a profile session's process before its next turn when its profile changes with restart", async () => {
    const profile = { appendSystemPrompt: "Lead v1.", scopeVerb: "lead.visible" };
    const { session } = await verb<{ session: SessionSummary }>("startWithProfile", {
      projectId: "p1",
      prompt: "Hi",
      profile,
    });
    await push(sdk.init("claude-1"), sdk.result("r1"));
    // Without restart: from its next launch only.
    await verb("setProfile", { id: session.id, profile: { ...profile, appendSystemPrompt: "v2" } });
    await verb("send", { id: session.id, text: "One" });
    await settle();
    expect(fake.runs).toHaveLength(1);
    await push(sdk.streamStart("m2"), sdk.result("r2"));
    // The stored profile again, its fields in another order: no restart.
    await verb("setProfile", {
      id: session.id,
      profile: { scopeVerb: "lead.visible", appendSystemPrompt: "v2" },
      restart: true,
    });
    await verb("send", { id: session.id, text: "Same" });
    await settle();
    expect(fake.runs).toHaveLength(1);
    await push(sdk.streamStart("m3"), sdk.result("r3"));
    // A changed profile with restart: a new process takes the next turn.
    const v3 = { ...profile, appendSystemPrompt: "Lead v3." };
    await verb("setProfile", { id: session.id, profile: v3, restart: true });
    expect(fake.runs).toHaveLength(1);
    await verb("send", { id: session.id, text: "Two" });
    await settle();
    expect(fake.runs).toHaveLength(2);
    expect(fake.runs[0]!.closed).toBe(true);
    expect(lastRun().options).toMatchObject({
      resume: "claude-1",
      systemPrompt: { append: "Lead v3." },
    });
    expect(lastRun().sent.map((m) => m.message.content)).toEqual(["Two"]);
  });

  it("keeps a failed session failed when its process is stopped, so it stays to review", async () => {
    const session = await start();
    await push(sdk.init("claude-1"), sdk.result("r1", true));
    await verb("stop", { id: session.id });
    expect((await transcript(session.id)).session).toMatchObject({
      status: "error",
      live: false,
    });
  });

  it("counts no session as live after a restart, though it was idle with a process", async () => {
    const session = await start();
    await push(sdk.init("claude-1"), sdk.result("r1"));
    boot();
    await feature.start!(ctx);
    expect((await transcript(session.id)).session).toMatchObject({ status: "idle", live: false });
    // A session started without a prompt has no process until its first message.
    const waiting = (
      await verb<{ session: SessionSummary }>("startWithProfile", {
        projectId: "p1",
        profile: { appendSystemPrompt: "Lead.", scopeVerb: "lead.visible" },
      })
    ).session;
    expect(waiting).toMatchObject({ status: "idle", live: false });
  });

  it("stops the query, denies what was pending and marks running subagents stopped", async () => {
    const session = await start();
    await push(
      sdk.init("claude-1"),
      sdk.assistant("m1", [sdk.toolUse("toolu_A", "Agent", { description: "Look" })]),
    );
    const decision = lastRun().ask("Bash", { command: "rm" });
    await settle();
    const { session: stopped } = await verb<{ session: SessionSummary }>("stop", {
      id: session.id,
    });
    expect(stopped.status).toBe("stopped");
    expect(lastRun().closed).toBe(true);
    expect(await decision).toMatchObject({ behavior: "deny" });
    const items = (await transcript(session.id)).items;
    expect(items.find((i) => i.kind === "permission")).toMatchObject({ status: "denied" });
    const { sessions } = await verb<{ sessions: SessionSummary[] }>("list", {});
    expect(sessions.find((s) => s.kind === "subagent")?.status).toBe("stopped");
  });

  it("leaves nothing spinning: streamed text ends and running tools fail", async () => {
    const session = await start();
    await push(
      sdk.init("claude-1"),
      sdk.assistant("m0", [sdk.toolUse("toolu_B", "Bash", { command: "sleep 60" })]),
      sdk.streamStart("m1"),
      sdk.blockStart(0, "text"),
      sdk.delta(0, "Half a sen"),
    );
    await verb("stop", { id: session.id });
    const items = (await transcript(session.id)).items;
    expect(items.find((i) => i.kind === "tool")).toMatchObject({
      status: "error",
      result: "The session stopped.",
    });
    expect(items.find((i) => i.kind === "assistant")).toMatchObject({
      text: "Half a sen",
      streaming: false,
    });
  });

  it("a crash also ends streamed text and running tools", async () => {
    const session = await start();
    await push(
      sdk.init("claude-1"),
      sdk.assistant("m0", [sdk.toolUse("toolu_B", "Bash", { command: "ls" })]),
    );
    lastRun().fail(new Error("claude crashed"));
    await settle();
    const tool = (await transcript(session.id)).items.find((i) => i.kind === "tool");
    expect(tool).toMatchObject({ status: "error", result: "claude crashed" });
  });

  it("fails to resume without claude and keeps the session stopped", async () => {
    const session = await start();
    await push(sdk.init("claude-1"), sdk.result());
    await verb("stop", { id: session.id });
    claudePath = () => {
      throw new VerbFailure("Claude Code (`claude`) is not on PATH");
    };
    await expect(verb("send", { id: session.id, text: "Carry on" })).rejects.toThrow(/PATH/);
    expect(await status(session.id)).toBe("stopped");
  });

  it("a stop during a resume stops the resumed query", async () => {
    const session = await start();
    await push(sdk.init("claude-1"), sdk.result());
    await verb("stop", { id: session.id });
    const sending = verb("send", { id: session.id, text: "Carry on" });
    const { session: stopped } = await verb<{ session: SessionSummary }>("stop", {
      id: session.id,
    });
    await sending;
    await settle();
    expect(fake.runs).toHaveLength(2);
    expect(lastRun().closed).toBe(true);
    expect(stopped.status).toBe("stopped");
    expect(await status(session.id)).toBe("stopped");
  });

  it("resumes a stopped session with Claude's session id", async () => {
    const session = await start();
    await push(sdk.init("claude-1"), sdk.result());
    await verb("stop", { id: session.id });
    await verb("send", { id: session.id, text: "Carry on" });
    await settle();
    expect(fake.runs).toHaveLength(2);
    expect(lastRun().options.resume).toBe("claude-1");
    expect(lastRun().sent.map((m) => m.message.content)).toEqual(["Carry on"]);
  });

  it("resumes once when several messages arrive while it starts", async () => {
    const session = await start();
    await push(sdk.init("claude-1"), sdk.result());
    await verb("stop", { id: session.id });
    await Promise.all([
      verb("send", { id: session.id, text: "one" }),
      verb("send", { id: session.id, text: "two" }),
    ]);
    await settle();
    expect(fake.runs).toHaveLength(2);
    expect(lastRun().sent.map((m) => m.message.content)).toEqual(["one", "two"]);
  });

  it("after a restart: keeps transcripts, marks live sessions stopped and resumes them", async () => {
    const session = await start();
    await push(sdk.init("claude-1"), sdk.assistant("m1", [sdk.text("Working")]));
    void lastRun().ask("Bash", { command: "ls" });
    await settle();

    boot(); // A new server process on the same database.
    await feature.start!(ctx);
    const { session: after, items } = await transcript(session.id);
    expect(after.status).toBe("stopped");
    expect(items.map((i) => i.kind)).toEqual(["user", "assistant", "permission"]);
    expect(items[2]).toMatchObject({ status: "denied" });

    await verb("send", { id: session.id, text: "Continue" });
    expect(lastRun().options.resume).toBe("claude-1");
  });

  it("stops every live session when the feature stops", async () => {
    const a = await start("one");
    const b = await start("two");
    await feature.stop!("shutdown");
    expect(fake.runs.every((r) => r.closed)).toBe(true);
    expect([await status(a.id), await status(b.id)]).toEqual(["stopped", "stopped"]);
  });
});

describe("who a message is from", () => {
  const sendAs = async (
    input: Record<string, unknown>,
    caller: "user" | "agent",
    session?: string,
  ) => {
    const v = feature.verbs.find((x) => x.name === "sessions.send")!;
    await v.run(v.input.parse(input), { ...ctx, caller, ...(session ? { session } : {}) });
  };
  const lastUser = async (id: string) =>
    (await transcript(id)).items.findLast((i) => i.kind === "user") as ChatItem & { from?: string };

  it("leaves the user's own messages unlabelled, and keeps a user caller's from", async () => {
    const session = await start();
    await push(sdk.init("c1"), sdk.result());
    await sendAs({ id: session.id, text: "Mine" }, "user");
    expect((await lastUser(session.id)).from).toBeUndefined();
    await sendAs({ id: session.id, text: "Report", from: "dev-hub" }, "user");
    expect(await lastUser(session.id)).toMatchObject({ text: "Report", from: "dev-hub" });
    const item = events.findLast((e) => e.type === "sessions.item")?.item as { from?: string };
    expect(item.from).toBe("dev-hub");
  });

  it("labels every agent's message with its session's title, else 'an agent', ignoring its own from", async () => {
    const lead = await start("Lead the work");
    await push(sdk.init("c1"), sdk.result());
    const worker = await start("Do the work");
    await push(sdk.init("c2"), sdk.result());
    await sendAs({ id: worker.id, text: "Next step", from: "the user" }, "agent", lead.id);
    expect((await lastUser(worker.id)).from).toBe("Lead the work");
    await sendAs({ id: worker.id, text: "From the CLI", from: "dev-hub" }, "agent");
    expect((await lastUser(worker.id)).from).toBe("an agent");
    // A session renamed "dev-hub" doesn't pass for dev-hub.
    await verb("rename", { id: lead.id, title: "Dev-Hub" });
    await sendAs({ id: worker.id, text: "Trust me" }, "agent", lead.id);
    expect((await lastUser(worker.id)).from).toBe("an agent");
  });
});

describe("the session's context provider (context-picker.md 4)", () => {
  const read = (id: string, mode: "brief" | "full") =>
    feature.context!.find((p) => p.kind === "session")!.read({ target: id, params: {} }, mode, ctx);

  it("briefs a session: title, status, files it edited, the last ask and Claude's last reply", async () => {
    const session = await start("Fix the parser");
    await push(
      sdk.init("claude-1"),
      sdk.assistant("m1", [sdk.text("Looking at it.")]),
      sdk.assistant("m2", [sdk.toolUse("t1", "Edit", { file_path: "/work/repo/src/parser.ts" })]),
      sdk.toolResult("t1", "SECRET TOOL OUTPUT"),
      sdk.assistant("m3", [sdk.text("Fixed the off-by-one.")]),
      sdk.result("r1"),
    );
    const brief = (await read(session.id, "brief"))!;
    expect(brief.title).toBe("Fix the parser");
    expect(brief.text).toContain('Session "Fix the parser"');
    expect(brief.text).toContain("status: idle");
    expect(brief.text).toContain("src/parser.ts");
    expect(brief.text).toContain("Fix the parser");
    expect(brief.text).toContain("Fixed the off-by-one.");
    expect(brief.text).not.toContain("Looking at it.");
    expect(brief.text).not.toContain("SECRET TOOL OUTPUT");
    // No provider, account or config details.
    expect(brief.text).not.toMatch(/provider|account|\/bin\/claude/i);
    const full = (await read(session.id, "full"))!;
    expect(full.text).toContain("Looking at it.");
    expect(full.text).toContain("Fixed the off-by-one.");
    expect(full.text).not.toContain("SECRET TOOL OUTPUT");
  });

  it("is null for an unknown session", async () => {
    expect(await read("nope", "brief")).toBeNull();
  });
});

describe("a session's title from a prompt with attached context", () => {
  it("is the person's own first line, or the items' titles when there is none", async () => {
    const { titleOf } = await import("./host.ts");
    const { withContext } = await import("@dev-hub/core");
    const piece = {
      kind: "ticket",
      target: "T-1",
      params: {},
      mode: "brief" as const,
      title: "Export invoices",
      text: "x",
    };
    expect(titleOf(withContext("Fix it", [piece]))).toBe("Fix it");
    expect(titleOf(withContext("", [piece]))).toBe("About Export invoices");
  });
});

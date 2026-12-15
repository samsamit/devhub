import { describe, expect, it } from "vite-plus/test";
import { sdk } from "./fake-sdk.ts";
import { createMapper, truncate, type Effect } from "./mapping.ts";

const AT = "2026-01-01T00:00:00.000Z";

function mapper() {
  let n = 0;
  return createMapper({ rootId: "root", newId: () => `sub-${++n}`, now: () => AT });
}

const items = (effects: Effect[]) =>
  effects.flatMap((e) => (e.type === "item" ? [[e.sessionId, e.item] as const] : []));
const statuses = (effects: Effect[]) =>
  effects.flatMap((e) => (e.type === "status" ? [[e.sessionId, e.status] as const] : []));

describe("assistant text", () => {
  it("streams deltas into one item, then finalizes it with streaming false", () => {
    const m = mapper();
    m.map(sdk.streamStart("msg_1"));
    const started = m.map(sdk.blockStart(0, "text"));
    expect(items(started)).toEqual([
      ["root", { id: "msg_1:0", at: AT, kind: "assistant", text: "", streaming: true }],
    ]);
    const delta = m.map(sdk.delta(0, "Hel"));
    expect(delta).toContainEqual({
      type: "delta",
      sessionId: "root",
      item: { id: "msg_1:0", at: AT, kind: "assistant", text: "Hel", streaming: true },
      text: "Hel",
    });
    m.map(sdk.delta(0, "lo"));
    const final = m.map(sdk.assistant("msg_1", [sdk.text("Hello")]));
    expect(items(final)).toEqual([
      ["root", { id: "msg_1:0", at: AT, kind: "assistant", text: "Hello", streaming: false }],
    ]);
    expect(statuses(final)).toEqual([["root", "running"]]);
  });

  it("reports running once per message, not per token, and stores a block when it ends", () => {
    const m = mapper();
    expect(statuses(m.map(sdk.streamStart("msg_1")))).toEqual([["root", "running"]]);
    m.map(sdk.blockStart(0, "text"));
    expect(m.map(sdk.delta(0, "Hi")).map((e) => e.type)).toEqual(["delta"]);
    expect(items(m.map(sdk.blockStop(0)))).toEqual([
      ["root", { id: "msg_1:0", at: AT, kind: "assistant", text: "Hi", streaming: true }],
    ]);
  });

  it("matches each complete block to its streamed item by kind", () => {
    const m = mapper();
    m.map(sdk.streamStart("msg_1"));
    m.map(sdk.blockStart(0, "thinking"));
    m.map(sdk.delta(0, "hmm", "thinking"));
    m.map(sdk.blockStart(1, "text"));
    const thinking = m.map(sdk.assistant("msg_1", [sdk.thinking("hmm.")]));
    const text = m.map(sdk.assistant("msg_1", [sdk.text("Done")]));
    expect(items(thinking)).toEqual([
      ["root", { id: "msg_1:0", at: AT, kind: "thinking", text: "hmm." }],
    ]);
    expect(items(text)[0]?.[1]).toMatchObject({ id: "msg_1:1", text: "Done", streaming: false });
  });

  it("shows a thinking block only once it has text", () => {
    const m = mapper();
    m.map(sdk.streamStart("msg_1"));
    expect(items(m.map(sdk.blockStart(0, "thinking")))).toEqual([]);
    expect(items(m.map(sdk.assistant("msg_1", [sdk.thinking("")])))).toEqual([]);
    m.map(sdk.streamStart("msg_2"));
    m.map(sdk.blockStart(0, "thinking"));
    expect(items(m.map(sdk.delta(0, "So", "thinking")))).toEqual([
      ["root", { id: "msg_2:0", at: AT, kind: "thinking", text: "So" }],
    ]);
    expect(m.map(sdk.delta(0, " then", "thinking"))).toContainEqual(
      expect.objectContaining({ type: "delta", text: " then" }),
    );
  });

  it("creates the item from the complete message when nothing was streamed", () => {
    const effects = mapper().map(sdk.assistant("msg_9", [sdk.text("Hi")], { uuid: "u9" }));
    expect(items(effects)).toEqual([
      ["root", { id: "u9:0", at: AT, kind: "assistant", text: "Hi", streaming: false }],
    ]);
  });
});

describe("tools", () => {
  it("shows a tool call as running, then done with its result", () => {
    const m = mapper();
    const call = m.map(
      sdk.assistant("msg_1", [sdk.toolUse("toolu_1", "Read", { file_path: "/a" })]),
    );
    expect(items(call)).toEqual([
      [
        "root",
        {
          id: "tool:toolu_1",
          at: AT,
          kind: "tool",
          toolUseId: "toolu_1",
          name: "Read",
          input: { file_path: "/a" },
          status: "running",
          result: null,
          subsessionId: null,
        },
      ],
    ]);
    const done = m.map(sdk.toolResult("toolu_1", [{ type: "text", text: "file body" }]));
    expect(items(done)[0]?.[1]).toMatchObject({ status: "done", result: "file body" });
  });

  it("marks a failed tool call as error and cuts long results", () => {
    const m = mapper();
    m.map(sdk.assistant("msg_1", [sdk.toolUse("toolu_1", "Bash", { command: "x" })]));
    const failed = m.map(sdk.toolResult("toolu_1", "e".repeat(5000), { isError: true }));
    const item = items(failed)[0]?.[1];
    expect(item).toMatchObject({ status: "error" });
    expect(item && "result" in item && item.result).toBe(truncate("e".repeat(5000)));
  });

  it("truncates to 4000 characters and says how much was cut", () => {
    expect(truncate("abc")).toBe("abc");
    expect(truncate("x".repeat(4010))).toBe(`${"x".repeat(4000)}\n… (10 more characters)`);
  });
});

describe("session lifecycle", () => {
  it("takes Claude's session id from init and ends the turn on result", () => {
    const m = mapper();
    expect(m.map(sdk.init("claude-1"))).toEqual([
      { type: "claudeSessionId", id: "claude-1" },
      { type: "status", sessionId: "root", status: "running" },
    ]);
    const end = m.map(sdk.result("r1"));
    expect(items(end)).toEqual([
      [
        "root",
        { id: "r1", at: AT, kind: "result", isError: false, durationMs: 1200, costUsd: 0.01 },
      ],
    ]);
    expect(statuses(end)).toEqual([["root", "idle"]]);
  });

  it("marks an error result as an error", () => {
    const end = mapper().map(sdk.result("r2", true));
    expect(items(end)[0]?.[1]).toMatchObject({ kind: "result", isError: true });
  });

  it("says why a turn failed that ended on an error result", () => {
    const m = mapper();
    const limit = { ...sdk.result("r3", true), subtype: "error_max_turns" };
    expect(items(m.map(limit as typeof limit & ReturnType<typeof sdk.result>))[1]).toEqual([
      "root",
      { id: "r3:failure", at: AT, kind: "system", text: "The turn stopped at its turn limit." },
    ]);
    const told = { ...sdk.result("r4", true), errors: ["Tool runner crashed"] };
    expect(items(m.map(told as typeof told & ReturnType<typeof sdk.result>))[1]?.[1]).toMatchObject(
      { kind: "system", text: "Tool runner crashed" },
    );
  });
});

describe("subagents", () => {
  const agentCall = sdk.assistant("msg_1", [
    sdk.toolUse("toolu_A", "Agent", {
      description: "Find the config",
      subagent_type: "Explore",
      prompt: "Look for it",
    }),
  ]);

  it("opens a subsession for an Agent call and links the tool item to it", () => {
    const effects = mapper().map(agentCall);
    expect(effects).toContainEqual({
      type: "subsession",
      session: { id: "sub-1", parentId: "root", title: "Find the config", agentType: "Explore" },
    });
    expect(items(effects).find(([id]) => id === "root")?.[1]).toMatchObject({
      name: "Agent",
      subsessionId: "sub-1",
    });
  });

  it("routes messages carrying parent_tool_use_id into the subsession", () => {
    const m = mapper();
    // The prompt shows from the Agent call (a background run never echoes it); the echo is skipped.
    expect(items(m.map(agentCall))[0]).toEqual([
      "sub-1",
      { id: "prompt:toolu_A", at: AT, kind: "user", text: "Look for it", attachments: [] },
    ]);
    expect(items(m.map(sdk.userText("Look for it", "toolu_A", "p1")))).toEqual([]);
    expect(items(m.map(sdk.userText("More", "toolu_A", "p2")))).toEqual([
      ["sub-1", { id: "p2", at: AT, kind: "user", text: "More", attachments: [] }],
    ]);
    const inner = m.map(
      sdk.assistant("msg_2", [sdk.text("Found it"), sdk.toolUse("toolu_B", "Grep", {})], {
        parent: "toolu_A",
        agentId: "agent-1",
      }),
    );
    expect(items(inner).map(([session]) => session)).toEqual(["sub-1", "sub-1"]);
    expect(statuses(inner)).toEqual([]);
    expect(m.subsessionForAgent("agent-1")).toBe("sub-1");
    const result = m.map(sdk.toolResult("toolu_B", "hit", { parent: "toolu_A" }));
    expect(items(result)[0]?.[0]).toBe("sub-1");
  });

  it("ends a foreground subagent with its tool result", () => {
    const m = mapper();
    m.map(agentCall);
    const done = m.map(sdk.toolResult("toolu_A", "summary"));
    expect(items(done)[0]).toEqual(["root", expect.objectContaining({ status: "done" })]);
    expect(statuses(done)).toEqual([["sub-1", "idle"]]);
  });

  it("keeps a background subagent running until its task notification", () => {
    const m = mapper();
    m.map(agentCall);
    m.map(sdk.taskStarted("agent-1", "toolu_A", true));
    const launched = m.map(
      sdk.toolResult("toolu_A", "Launched", { toolUseResult: { status: "async_launched" } }),
    );
    expect(statuses(launched)).toEqual([]);
    // The Agent call returned at once, but its subagent still works: the call runs on.
    expect(items(launched)).toEqual([
      [
        "root",
        expect.objectContaining({ toolUseId: "toolu_A", status: "running", result: "Launched" }),
      ],
    ]);
    expect(m.subsessionForAgent("agent-1")).toBe("sub-1");
    const ended = m.map(sdk.taskNotification("agent-1", "toolu_A", "completed"));
    expect(items(ended)).toEqual([
      [
        "root",
        expect.objectContaining({ toolUseId: "toolu_A", status: "done", result: "Launched" }),
      ],
    ]);
    expect(statuses(ended)).toEqual([["sub-1", "idle"]]);
  });

  it("ends a background subagent's call when its notification names no tool call", () => {
    const m = mapper();
    m.map(agentCall);
    m.map(sdk.taskStarted("agent-1", "toolu_A", true));
    m.map(sdk.toolResult("toolu_A", "Launched", { toolUseResult: { status: "async_launched" } }));
    const note = sdk.taskNotification("agent-1", "toolu_A", "completed") as unknown as Record<
      string,
      unknown
    >;
    delete note.tool_use_id;
    const ended = m.map(note as unknown as Parameters<typeof m.map>[0]);
    expect(items(ended)).toEqual([["root", expect.objectContaining({ status: "done" })]]);
  });

  it("ends a background subagent's call whose task ended before the call returned", () => {
    const m = mapper();
    m.map(agentCall);
    m.map(sdk.taskNotification("agent-1", "toolu_A", "completed"));
    const launched = m.map(
      sdk.toolResult("toolu_A", "Launched", { toolUseResult: { status: "async_launched" } }),
    );
    expect(items(launched)).toEqual([["root", expect.objectContaining({ status: "done" })]]);
  });

  it("ends a stopped background subagent's call as stopped, not failed", () => {
    const m = mapper();
    m.map(agentCall);
    m.map(sdk.toolResult("toolu_A", "Launched", { toolUseResult: { status: "async_launched" } }));
    const ended = m.map(sdk.taskNotification("agent-1", "toolu_A", "stopped"));
    expect(items(ended)).toEqual([
      ["root", expect.objectContaining({ status: "done", result: "Stopped." })],
    ]);
    expect(statuses(ended)).toEqual([["sub-1", "stopped"]]);
  });

  it("finishes a query: ends text still streaming and fails tools still running", () => {
    const m = mapper();
    m.map(sdk.assistant("msg_0", [sdk.toolUse("toolu_A", "Agent", { description: "Look" })]));
    m.map(
      sdk.assistant("msg_s", [sdk.toolUse("toolu_B", "Bash", { command: "ls" })], {
        parent: "toolu_A",
      }),
    );
    m.map(sdk.assistant("msg_d", [sdk.toolUse("toolu_C", "Read", {})]));
    m.map(sdk.toolResult("toolu_C", "ok"));
    m.map(sdk.streamStart("msg_1"));
    m.map(sdk.blockStart(0, "text"));
    m.map(sdk.delta(0, "Half"));
    expect(items(m.finish("The session stopped."))).toEqual([
      ["root", { id: "msg_1:0", at: AT, kind: "assistant", text: "Half", streaming: false }],
      [
        "root",
        expect.objectContaining({
          toolUseId: "toolu_A",
          status: "error",
          result: "The session stopped.",
        }),
      ],
      ["sub-1", expect.objectContaining({ toolUseId: "toolu_B", status: "error" })],
    ]);
    expect(m.finish("again")).toEqual([]);
  });

  it("records a subagent's agent id once, from task_started or its tool result", () => {
    const m = mapper();
    m.map(agentCall);
    expect(m.map(sdk.taskStarted("agent-1", "toolu_A", false))).toEqual([
      { type: "agentId", sessionId: "sub-1", agentId: "agent-1" },
    ]);
    const late = mapper();
    late.map(agentCall);
    const done = late.map(
      sdk.toolResult("toolu_A", "ALPHA", {
        toolUseResult: { status: "completed", agentId: "a-9" },
      }),
    );
    expect(done).toContainEqual({ type: "agentId", sessionId: "sub-1", agentId: "a-9" });
    expect(
      m.map(sdk.assistant("msg_2", [sdk.text("x")], { parent: "toolu_A", agentId: "agent-1" })),
    ).not.toContainEqual(expect.objectContaining({ type: "agentId" }));
  });

  it("routes a resumed subagent by its agent id into the same subsession, live again", () => {
    const m = mapper();
    m.map(agentCall);
    m.map(sdk.taskStarted("agent-1", "toolu_A", false));
    m.map(sdk.toolResult("toolu_A", "ALPHA"));
    // The parent's SendMessage resumes it: same task id, another tool call.
    expect(statuses(m.map(sdk.taskStarted("agent-1", "toolu_SEND", true)))).toEqual([
      ["sub-1", "running"],
    ]);
    const reply = m.map(
      sdk.assistant("msg_3", [sdk.text("BETA")], { parent: "toolu_A", agentId: "agent-1" }),
    );
    expect(items(reply)).toEqual([["sub-1", expect.objectContaining({ text: "BETA" })]]);
    expect(statuses(m.map(sdk.taskNotification("agent-1", "toolu_SEND", "completed")))).toEqual([
      ["sub-1", "idle"],
    ]);
  });

  it("in a later query, finds the subsession by agent id and binds the new parent_tool_use_id", () => {
    const m = createMapper({
      rootId: "root",
      newId: () => "unused",
      now: () => AT,
      knownAgent: (agentId) => (agentId === "agent-1" ? "sub-old" : undefined),
    });
    expect(statuses(m.map(sdk.taskStarted("agent-1", "toolu_SEND", true)))).toEqual([
      ["sub-old", "running"],
    ]);
    // Stream events carry no agent id: an unknown parent_tool_use_id is dropped, not shown in the root.
    expect(m.map(sdk.streamStart("msg_4", "toolu_NEW"))).toEqual([]);
    const reply = m.map(
      sdk.assistant("msg_4", [sdk.text("GAMMA")], { parent: "toolu_NEW", agentId: "agent-1" }),
    );
    expect(items(reply)).toEqual([["sub-old", expect.objectContaining({ text: "GAMMA" })]]);
    m.map(sdk.streamStart("msg_5", "toolu_NEW"));
    expect(items(m.map(sdk.blockStart(0, "text", "toolu_NEW")))[0]?.[0]).toBe("sub-old");
    expect(m.subsessionForAgent("agent-1")).toBe("sub-old");
  });

  it("keeps a stopped foreground subagent stopped when its tool result comes back as an error", () => {
    // Claude Code reports a stopTask as task_notification "stopped"; the
    // blocked Agent call then returns "[Request interrupted by user for tool use]".
    const m = mapper();
    m.map(agentCall);
    m.map(sdk.taskStarted("agent-1", "toolu_A", false));
    expect(statuses(m.map(sdk.taskNotification("agent-1", "toolu_A", "stopped")))).toEqual([
      ["sub-1", "stopped"],
    ]);
    const result = m.map(
      sdk.toolResult("toolu_A", "[Request interrupted by user for tool use]", { isError: true }),
    );
    expect(items(result)[0]).toEqual([
      "root",
      expect.objectContaining({ status: "done", result: "Stopped." }),
    ]);
    expect(statuses(result)).toEqual([["sub-1", "stopped"]]);

    // The host stopped it (stopTask) before any notification arrived.
    const host = mapper();
    host.map(agentCall);
    host.stopped("sub-1");
    expect(statuses(host.map(sdk.toolResult("toolu_A", "interrupted", { isError: true })))).toEqual(
      [["sub-1", "stopped"]],
    );
  });

  it("keeps a subagent's real answer when it finished as the stop went out", () => {
    const m = mapper();
    m.map(agentCall);
    m.stopped("sub-1");
    const done = m.map(sdk.toolResult("toolu_A", "summary"));
    expect(items(done)[0]).toEqual([
      "root",
      expect.objectContaining({ status: "done", result: "summary" }),
    ]);
    expect(statuses(done)).toEqual([["sub-1", "idle"]]);
  });

  it("marks a failed background subagent as error", () => {
    const m = mapper();
    m.map(agentCall);
    m.map(sdk.toolResult("toolu_A", "Launched", { toolUseResult: { status: "async_launched" } }));
    const ended = m.map(sdk.taskNotification("agent-1", "toolu_A", "failed"));
    expect(statuses(ended)).toEqual([["sub-1", "error"]]);
    expect(items(ended)).toEqual([["root", expect.objectContaining({ status: "error" })]]);
  });
});

describe("tool-call summaries (tool_use_summary)", () => {
  it("becomes a summary item naming the calls it covers", () => {
    const m = mapper();
    m.map(sdk.assistant("msg_1", [sdk.toolUse("toolu_A", "Read", {})]));
    m.map(sdk.assistant("msg_1", [sdk.toolUse("toolu_B", "Read", {})]));
    m.map(sdk.toolResult("toolu_A", "a"));
    m.map(sdk.toolResult("toolu_B", "b"));
    expect(m.map(sdk.toolUseSummary("Read a.txt and b.txt", ["toolu_A", "toolu_B"], "u1"))).toEqual(
      [
        {
          type: "item",
          sessionId: "root",
          item: {
            id: "summary:u1",
            at: AT,
            kind: "summary",
            text: "Read a.txt and b.txt",
            toolUseIds: ["toolu_A", "toolu_B"],
          },
        },
      ],
    );
  });

  it("goes to the root for calls of an earlier query (a resumed session)", () => {
    const summary = mapper().map(sdk.toolUseSummary("Listed the folder", ["toolu_OLD"], "u2"));
    expect(items(summary)).toEqual([
      ["root", expect.objectContaining({ kind: "summary", toolUseIds: ["toolu_OLD"] })],
    ]);
  });

  it("shows nothing for an empty sentence or one that names no call", () => {
    const m = mapper();
    expect(m.map(sdk.toolUseSummary("  ", ["toolu_A"]))).toEqual([]);
    expect(m.map(sdk.toolUseSummary("Did things", []))).toEqual([]);
  });
});

describe("subagent progress (task_progress)", () => {
  const agentCall = sdk.assistant("msg_0", [
    sdk.toolUse("toolu_A", "Agent", { description: "Look around", prompt: "Look" }),
  ]);
  const progress = (effects: Effect[]) =>
    effects.flatMap((e) => (e.type === "progress" ? [[e.sessionId, e.progress] as const] : []));

  it("reports what the subagent's last tool call does, with its usage", () => {
    const m = mapper();
    m.map(agentCall);
    m.map(sdk.taskStarted("agent-1", "toolu_A", false));
    const effects = m.map(
      sdk.taskProgress("agent-1", "toolu_A", {
        description: "Reading a.txt",
        lastToolName: "Read",
        usage: { total_tokens: 6700, tool_uses: 2, duration_ms: 22875 },
      }),
    );
    expect(effects).toEqual([
      {
        type: "progress",
        sessionId: "sub-1",
        progress: {
          summary: null,
          activity: "Reading a.txt",
          lastToolName: "Read",
          totalTokens: 6700,
          toolUses: 2,
          durationMs: 22875,
          latest: "activity",
        },
      },
    ]);
  });

  it("keeps Claude Code's written summary while later tool calls report", () => {
    const m = mapper();
    m.map(agentCall);
    m.map(
      sdk.taskProgress("agent-1", "toolu_A", {
        description: "Reading a.txt",
        lastToolName: "Read",
      }),
    );
    const written = m.map(
      sdk.taskProgress("agent-1", "toolu_A", {
        description: "Checking the auth module",
        summary: "Checking the auth module",
      }),
    );
    // A summary event describes no tool call: the activity stays the last call's.
    expect(progress(written)).toEqual([
      [
        "sub-1",
        expect.objectContaining({
          summary: "Checking the auth module",
          activity: "Reading a.txt",
          lastToolName: "Read",
          latest: "summary",
        }),
      ],
    ]);
    const next = m.map(
      sdk.taskProgress("agent-1", "toolu_A", { description: "Running the tests" }),
    );
    expect(progress(next)).toEqual([
      [
        "sub-1",
        expect.objectContaining({
          summary: "Checking the auth module",
          activity: "Running the tests",
          // The tool call is newer than the ~30 s old summary.
          latest: "activity",
        }),
      ],
    ]);
  });

  it("starts a resumed subagent's run with no progress: the last run's summary is the past", () => {
    const m = mapper();
    m.map(agentCall);
    m.map(sdk.taskStarted("agent-1", "toolu_A", false));
    m.map(sdk.taskProgress("agent-1", "toolu_A", { description: "Old line", summary: "Old line" }));
    m.map(sdk.toolResult("toolu_A", "done"));
    // Resumed (SendMessage): the same agent id under another tool call.
    expect(progress(m.map(sdk.taskStarted("agent-1", "toolu_SEND", true)))).toEqual([
      ["sub-1", null],
    ]);
    const next = m.map(sdk.taskProgress("agent-1", "toolu_SEND", { description: "Reading b.txt" }));
    expect(progress(next)).toEqual([
      ["sub-1", expect.objectContaining({ summary: null, activity: "Reading b.txt" })],
    ]);
  });

  it("takes a first report that is a written summary, with no activity yet", () => {
    const m = mapper();
    m.map(agentCall);
    const first = m.map(
      sdk.taskProgress("agent-1", "toolu_A", {
        description: "Starting up",
        summary: "Starting up",
      }),
    );
    expect(progress(first)).toEqual([
      ["sub-1", expect.objectContaining({ summary: "Starting up", activity: null })],
    ]);
  });

  it("finds a resumed subagent by its agent id", () => {
    const m = createMapper({
      rootId: "root",
      newId: () => "unused",
      now: () => AT,
      knownAgent: (agentId) => (agentId === "agent-1" ? "sub-old" : undefined),
    });
    const effects = m.map(sdk.taskProgress("agent-1", "toolu_SEND", { description: "Reading" }));
    expect(progress(effects)).toEqual([
      ["sub-old", expect.objectContaining({ activity: "Reading" })],
    ]);
  });

  it("ignores progress of a task that is no subsession (a subagent's shell command)", () => {
    const m = mapper();
    m.map(agentCall);
    expect(m.map(sdk.taskProgress("bash-task", "toolu_X", { description: "Sleeping" }))).toEqual(
      [],
    );
  });
});

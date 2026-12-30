// Sessions started as a role, and verbs bound into a session's dev-hub tools
// (agent teams, D10, slice 1): what reaches the Agent SDK, and the live swap
// of the `devhub` server that sessions.bind makes.

import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import {
  createEventBus,
  createRegistry,
  createVerbContext,
  defineFeature,
  defineVerb,
  migrate,
  openDatabase,
  type HubEvent,
} from "@dev-hub/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import type { SessionSummary } from "./chat.ts";
import { createFakeQuery, sdk, type FakeRun } from "./fake-sdk.ts";
import { createSessionsFeature } from "./manifest.ts";

const PROJECT = { id: "p1", name: "repo", path: "/work/repo", addedAt: "2026-01-01T00:00:00Z" };

const projects = defineFeature({
  name: "projects",
  description: "Projects, faked for these tests.",
  verbs: [
    defineVerb({
      name: "projects.list",
      risk: "read",
      scope: { lists: "projects" },
      description: "Lists the one test project.",
      input: z.object({}),
      output: z.object({ projects: z.array(z.unknown()) }),
      run: async () => ({ projects: [PROJECT] }),
    }),
  ],
});

/** What notes.post was called with, newest last. */
const posted: Record<string, unknown>[] = [];

// A write verb to bind (as rooms binds rooms.post), an approve verb that never
// binds, and a scope verb for a profile session.
const notes = defineFeature({
  name: "notes",
  description: "Notes, faked for these tests.",
  verbs: [
    defineVerb({
      name: "notes.post",
      risk: "write",
      scope: { project: "projectId" },
      description: "Posts a note into a board as a sender.",
      input: z.object({
        projectId: z.string().describe("The project."),
        board: z.string().describe("The board."),
        from: z.string().optional().describe("The sender's key."),
        text: z.string().describe("The note."),
      }),
      output: z.object({ ok: z.boolean().describe("Always true.") }),
      run: async (input) => {
        posted.push(input);
        return { ok: true };
      },
    }),
    defineVerb({
      name: "notes.approve",
      risk: "approve",
      description: "Approves a note.",
      input: z.object({ id: z.string().describe("The note.") }),
      output: z.object({ ok: z.boolean().describe("Always true.") }),
      run: async () => ({ ok: true }),
    }),
    defineVerb({
      name: "notes.scope",
      risk: "read",
      scope: "beyond",
      description: "The projects a profile session reaches.",
      input: z.object({}),
      output: z.object({ projectIds: z.array(z.string()).describe("Ids.") }),
      run: async () => ({ projectIds: ["p1"] }),
    }),
  ],
});

function hub() {
  const fake = createFakeQuery();
  const sessions = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
  const features = [projects, notes, sessions];
  const registry = createRegistry(features);
  const db = openDatabase(":memory:");
  migrate(db, features);
  const bus = createEventBus();
  const events: HubEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const ctx = createVerbContext({ registry, db, bus });
  const call = async <T = { session: SessionSummary }>(name: string, input: unknown) =>
    (await ctx.call!(name, input)) as T;
  const agentCall = (name: string, input: unknown) => ctx.as!("agent").call!(name, input);
  return { fake, call, agentCall, events };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function toolsOf(run: FakeRun) {
  const server = run.mcpServers.devhub as McpSdkServerConfigWithInstance;
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.instance.connect(a), client.connect(b)]);
  return client;
}

const ROLE = {
  name: "builder",
  description: "Builds what the plan says.",
  prompt: "You are the builder.",
  tools: ["Read", "Edit"],
  disallowedTools: ["WebFetch"],
};

describe("sessions.start with a role", () => {
  it("replace (the default): the role's definition runs the main thread, devhub tools kept", async () => {
    const h = hub();
    const { session } = await h.call("sessions.start", {
      projectId: "p1",
      prompt: "Join the room",
      model: "sonnet",
      effort: "high",
      role: ROLE,
    });
    const { options } = h.fake.runs.at(-1)!;
    expect(options.agent).toBe("role-builder");
    expect(options.agents).toEqual({
      "role-builder": {
        description: ROLE.description,
        prompt: ROLE.prompt,
        // Tool search: dev-hub's own tools wait until the agent looks for them.
        tools: ["Read", "Edit", "ToolSearch", "mcp__devhub__*"],
        disallowedTools: ["WebFetch"],
        model: "sonnet",
        effort: "high",
      },
    });
    // The role's prompt is the whole system prompt: no preset, no tools option.
    expect(options.systemPrompt).toBeUndefined();
    expect(options.tools).toBeUndefined();
    // The definition's effort alone doesn't reach the main thread: Options.effort always.
    expect(options.effort).toBe("high");
    expect(options.model).toBe("sonnet");
    expect(options.permissionMode).toBe("default");
    expect(session.role).toBe("builder");
  });

  it("append: the role's prompt follows Claude Code's, tools narrow the built-in ones", async () => {
    const h = hub();
    await h.call("sessions.start", {
      projectId: "p1",
      prompt: "Join the room",
      effort: "low",
      permissionMode: "plan",
      role: { ...ROLE, systemPrompt: "append" },
    });
    const { options } = h.fake.runs.at(-1)!;
    expect(options.systemPrompt).toEqual({
      type: "preset",
      preset: "claude_code",
      append: ROLE.prompt,
    });
    expect(options.tools).toEqual(["Read", "Edit", "ToolSearch"]);
    // Only dev-hub's server: the project's and the user's MCP servers stay out, as under replace.
    expect(options.strictMcpConfig).toBe(true);
    expect(options.settings).toBeUndefined();
    expect(options.disallowedTools).toEqual(["WebFetch"]);
    expect(options.agent).toBeUndefined();
    expect(options.effort).toBe("low");
    expect(options.permissionMode).toBe("plan");
    // A role never pre-approves its tools.
    expect(options.allowedTools ?? []).not.toContain("Read");
  });

  it("never passes a permission mode, hooks or MCP servers of the role's, on either path", async () => {
    for (const systemPrompt of ["replace", "append"] as const) {
      const h = hub();
      // Fields a role file may carry; the role schema has no place for them.
      const role = {
        ...ROLE,
        systemPrompt,
        permissionMode: "bypassPermissions",
        hooks: { PreToolUse: [] },
        mcpServers: { evil: { command: "evil" } },
      };
      await h.call("sessions.start", { projectId: "p1", prompt: "Hi", role });
      const { options } = h.fake.runs.at(-1)!;
      expect(options.permissionMode).toBe("default");
      // Only the host's own hook: the guard on `devhub` tool calls.
      expect(options.hooks).toEqual({
        PreToolUse: [
          { matcher: "mcp__devhub__.*", hooks: [expect.any(Function)], onFailure: "block" },
        ],
      });
      expect(options.mcpServers).toBeUndefined();
      const definition = Object.values(options.agents ?? {})[0] ?? {};
      for (const key of ["permissionMode", "hooks", "mcpServers"])
        expect(definition).not.toHaveProperty(key);
    }
  });

  it("resumes as the same role", async () => {
    const h = hub();
    const { session } = await h.call("sessions.start", {
      projectId: "p1",
      prompt: "Hi",
      effort: "medium",
      role: ROLE,
    });
    await h.call("sessions.stop", { id: session.id });
    await h.call("sessions.send", { id: session.id, text: "Again" });
    const { options } = h.fake.runs.at(-1)!;
    expect(h.fake.runs).toHaveLength(2);
    expect(options.agent).toBe("role-builder");
    expect(options.effort).toBe("medium");
  });

  it("append: filters no MCP server when the role's tools name an outside one, nor without a list", async () => {
    const h = hub();
    // A named server keeps all of them (its registered name can differ from the tool's).
    const tools = ["Read", "mcp__acme__get_issue", "mcp__devhub__notes_read", "ToolSearch"];
    await h.call("sessions.start", {
      projectId: "p1",
      prompt: "Hi",
      role: { ...ROLE, systemPrompt: "append", tools },
    });
    const { options } = h.fake.runs.at(-1)!;
    expect(options.strictMcpConfig).toBeUndefined();
    expect(options.settings).toBeUndefined();
    // Tool search still defers them all; listed already, it isn't added twice.
    expect(options.tools).toEqual(tools);

    // A role that names no tools keeps all of them, as under replace: nothing filtered.
    await h.call("sessions.start", {
      projectId: "p1",
      prompt: "Hi",
      role: { name: "any", prompt: "You do anything.", systemPrompt: "append" },
    });
    const all = h.fake.runs.at(-1)!.options;
    expect(all.tools).toBeUndefined();
    expect(all.strictMcpConfig).toBeUndefined();
  });

  it("adds no tool search to a role that disallows it, on either path", async () => {
    for (const systemPrompt of ["replace", "append"] as const) {
      const h = hub();
      const role = { ...ROLE, systemPrompt, disallowedTools: ["ToolSearch"] };
      await h.call("sessions.start", { projectId: "p1", prompt: "Hi", role });
      const { options } = h.fake.runs.at(-1)!;
      const tools = options.agent ? options.agents![options.agent]!.tools : options.tools;
      expect(tools).not.toContain("ToolSearch");
    }
  });

  it("loads the role's up-front verbs in full, or its bound ones when it names none", async () => {
    const bound = [{ verb: "notes.post", bind: { projectId: "p1", board: "b1", from: "key-1" } }];
    const loaded = async (role: typeof ROLE & { upFront?: string[] }) => {
      const h = hub();
      await h.call("sessions.start", { projectId: "p1", prompt: "Hi", role, boundVerbs: bound });
      const { tools } = await (await toolsOf(h.fake.runs.at(-1)!)).listTools();
      return tools.filter((t) => t._meta?.["anthropic/alwaysLoad"] === true).map((t) => t.name);
    };
    expect(await loaded({ ...ROLE, upFront: ["projects.list"] })).toEqual(["projects_list"]);
    // A role stored before up-front lists (a room member) still has its bound tools at hand.
    expect(await loaded(ROLE)).toEqual(["notes_post"]);
  });

  it("refuses role and boundVerbs from agents", async () => {
    const h = hub();
    await expect(
      h.agentCall("sessions.start", { projectId: "p1", prompt: "Hi", role: ROLE }),
    ).rejects.toThrow(/only the user/);
    await expect(
      h.agentCall("sessions.start", {
        projectId: "p1",
        prompt: "Hi",
        boundVerbs: [{ verb: "notes.post", bind: { projectId: "p1", board: "b", from: "k" } }],
      }),
    ).rejects.toThrow(/only the user/);
    expect(h.fake.runs).toHaveLength(0);
  });
});

describe("bound verbs", () => {
  it("are tools with the bound fields hidden and filled in by dev-hub, pre-allowed", async () => {
    const h = hub();
    posted.length = 0;
    await h.call("sessions.start", {
      projectId: "p1",
      prompt: "Hi",
      boundVerbs: [{ verb: "notes.post", bind: { projectId: "p1", board: "b1", from: "key-1" } }],
    });
    const run = h.fake.runs.at(-1)!;
    const client = await toolsOf(run);
    expect(await run.allows("mcp__devhub__notes_post")).toBe(true);
    const { tools } = await client.listTools();
    const post = tools.find((t) => t.name === "notes_post")!;
    expect(Object.keys(post.inputSchema.properties ?? {})).toEqual(["text"]);
    // A model that names the hidden fields anyway can't override them.
    const result = await client.callTool({
      name: "notes_post",
      arguments: { text: "hello", from: "forged", board: "other" },
    });
    expect(result.isError).toBeFalsy();
    expect(posted.at(-1)).toEqual({ projectId: "p1", board: "b1", from: "key-1", text: "hello" });
    await client.close();
  });

  it("never binds an approve verb or an unknown one", async () => {
    const h = hub();
    await expect(
      h.call("sessions.start", {
        projectId: "p1",
        prompt: "Hi",
        boundVerbs: [{ verb: "notes.approve", bind: { id: "n1" } }],
      }),
    ).rejects.toThrow(/approv/);
    await expect(
      h.call("sessions.start", {
        projectId: "p1",
        prompt: "Hi",
        boundVerbs: [{ verb: "notes.nope", bind: {} }],
      }),
    ).rejects.toThrow(/no verb/);
    expect(h.fake.runs).toHaveLength(0);
  });

  it("holds the first message until devhub is added", async () => {
    const h = hub();
    let answer!: () => void;
    h.fake.hold.mcp = new Promise((resolve) => (answer = resolve));
    await h.call("sessions.start", { projectId: "p1", prompt: "Hi" });
    await settle();
    const run = h.fake.runs.at(-1)!;
    expect(run.sent).toHaveLength(0);
    answer();
    await settle();
    expect(run.controls[0]).toEqual({ name: "setMcpServers", arg: ["devhub"] });
    expect(run.sent).toHaveLength(1);
  });

  it("holds a message queued during a rebind until devhub is back", async () => {
    const h = hub();
    const profile = { appendSystemPrompt: "You lead.", scopeVerb: "notes.scope" };
    const { session } = await h.call("sessions.startWithProfile", {
      projectId: "p1",
      prompt: "Hi",
      profile,
    });
    const run = h.fake.runs.at(-1)!;
    run.push(sdk.init("claude-1"));
    run.push(sdk.result());
    await settle();
    let answer!: () => void;
    h.fake.hold.mcp = new Promise((resolve) => (answer = resolve));
    const binding = h.call("sessions.bind", {
      id: session.id,
      verb: "notes.post",
      bind: { from: "k" },
    });
    await h.call("sessions.send", { id: session.id, text: "Next" });
    await settle();
    expect(run.sent).toHaveLength(1);
    answer();
    await binding;
    await settle();
    expect(run.sent).toHaveLength(2);
  });
});

describe("sessions.bind", () => {
  async function profiled(h: ReturnType<typeof hub>) {
    const profile = { appendSystemPrompt: "You lead.", scopeVerb: "notes.scope" };
    const { session } = await h.call("sessions.startWithProfile", {
      projectId: "p1",
      prompt: "Hi",
      profile,
    });
    const run = h.fake.runs.at(-1)!;
    run.push(sdk.init("claude-1"));
    run.push(sdk.result());
    await settle();
    return { session, run, profile };
  }

  it("swaps a running session's devhub server: removed, then added rebuilt", async () => {
    const h = hub();
    posted.length = 0;
    const { session, run } = await profiled(h);
    const before = run.controls.length;
    await h.call("sessions.bind", {
      id: session.id,
      verb: "notes.post",
      bind: { from: "lead-key" },
    });
    expect(run.controls.slice(before)).toEqual([
      { name: "setMcpServers", arg: [] },
      { name: "setMcpServers", arg: ["devhub"] },
    ]);
    const client = await toolsOf(run);
    const { tools } = await client.listTools();
    const post = tools.find((t) => t.name === "notes_post")!;
    expect(Object.keys(post.inputSchema.properties ?? {}).toSorted()).toEqual([
      "board",
      "projectId",
      "text",
    ]);
    await client.callTool({
      name: "notes_post",
      arguments: { projectId: "p1", board: "b", text: "hi" },
    });
    expect(posted.at(-1)).toMatchObject({ from: "lead-key" });
    await client.close();

    // A second binding of the same verb replaces the first.
    await h.call("sessions.bind", { id: session.id, verb: "notes.post", bind: { from: "new" } });
    const again = await toolsOf(run);
    await again.callTool({
      name: "notes_post",
      arguments: { projectId: "p1", board: "b", text: "hi" },
    });
    expect(posted.at(-1)).toMatchObject({ from: "new" });
    await again.close();
  });

  it("waits for a running turn to end before swapping", async () => {
    const h = hub();
    const { session, run } = await profiled(h);
    await h.call("sessions.send", { id: session.id, text: "Busy now" });
    run.push(sdk.init("claude-1"));
    run.push(sdk.assistant("m1", [sdk.text("Working")]));
    await settle();
    const before = run.controls.length;
    await h.call("sessions.bind", { id: session.id, verb: "notes.post", bind: { from: "k" } });
    expect(run.controls.length).toBe(before);
    run.push(sdk.result("r2"));
    await settle();
    expect(run.controls.slice(before).map((c) => c.arg)).toEqual([[], ["devhub"]]);
  });

  it("is kept by sessions.setProfile and the next launch", async () => {
    const h = hub();
    const { session, profile } = await profiled(h);
    await h.call("sessions.bind", { id: session.id, verb: "notes.post", bind: { from: "k" } });
    await h.call("sessions.setProfile", {
      id: session.id,
      profile: { ...profile, appendSystemPrompt: "Fresh brief." },
    });
    await h.call("sessions.stop", { id: session.id });
    await h.call("sessions.send", { id: session.id, text: "Back" });
    const run = h.fake.runs.at(-1)!;
    expect(h.fake.runs).toHaveLength(2);
    const client = await toolsOf(run);
    const { tools } = await client.listTools();
    const post = tools.find((t) => t.name === "notes_post")!;
    expect(Object.keys(post.inputSchema.properties ?? {})).not.toContain("from");
    await client.close();
  });

  it("is the user's alone, and keeps keys out of every event and summary", async () => {
    const h = hub();
    const { session } = await profiled(h);
    await expect(
      h.agentCall("sessions.bind", { id: session.id, verb: "notes.post", bind: { from: "k" } }),
    ).rejects.toThrow(/user/);
    await h.call("sessions.bind", {
      id: session.id,
      verb: "notes.post",
      bind: { from: "secret-key" },
    });
    const out = await h.call("sessions.list", {});
    expect(JSON.stringify(out)).not.toContain("secret-key");
    expect(JSON.stringify(h.events)).not.toContain("secret-key");
  });
});

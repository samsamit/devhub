// Tool switches (P4 as amended) where a session's dev-hub tools are built: an
// agent's session (a profile or role naming its `agent`) gets what its
// switches leave on, bound verbs and the scope verb stay outside them, and a
// change rebuilds a live session's tools between turns.

import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import {
  createEventBus,
  createFeatureRuntime,
  createRegistry,
  createVerbContext,
  defineFeature,
  defineVerb,
  openDatabase,
  type Feature,
  type HubEvent,
} from "@dev-hub/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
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

const field = z.string().optional().describe("The project.");
// A feature with a read, a write and a scope verb, offering a lead-like agent and a role.
const notes = defineFeature({
  name: "notes",
  description: "Notes, faked for these tests.",
  verbs: [
    defineVerb({
      name: "notes.read",
      risk: "read",
      scope: { project: "projectId" },
      description: "Reads the notes.",
      input: z.object({ projectId: field }),
      output: z.object({ ok: z.boolean() }),
      run: async () => ({ ok: true }),
    }),
    defineVerb({
      name: "notes.post",
      risk: "write",
      scope: { project: "projectId" },
      description: "Posts a note.",
      input: z.object({ projectId: field, from: z.string().optional().describe("Sender.") }),
      output: z.object({ ok: z.boolean() }),
      run: async () => ({ ok: true }),
    }),
    defineVerb({
      name: "notes.scope",
      risk: "read",
      scope: "beyond",
      description: "The projects a profile session reaches.",
      input: z.object({}),
      output: z.object({ projectIds: z.array(z.string()) }),
      run: async () => ({ projectIds: ["p1"] }),
    }),
  ],
  agents: async () => [
    { key: "lead", title: "Lead", description: "Leads.", defaults: "all" },
    { key: "lib:builder", title: "lib:builder", description: "Builds.", defaults: "read" },
  ],
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function hub() {
  const fake = createFakeQuery();
  const sessions = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
  const registry = createRegistry([]);
  const db = openDatabase(":memory:");
  const bus = createEventBus();
  const events: HubEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const runtime = createFeatureRuntime({ registry, db, bus });
  await runtime.apply([projects, notes, sessions]);
  const ctx = createVerbContext({ registry, db, bus });
  const call = async <T>(name: string, input: unknown) => (await ctx.call!(name, input)) as T;
  const toggle = (agent: string, feature: string, risk: string, on: boolean | null) =>
    call("hub.setAgentTool", { agent, feature, risk, on });
  /** Switches the running features, as hub.setFeature does. */
  const run = (extra: Feature[]) => runtime.apply([projects, notes, ...extra, sessions]);
  return { fake, call, toggle, events, run, stop: () => runtime.stop() };
}

type Started = { session: { id: string } };
const LEAD = { appendSystemPrompt: "You lead.", scopeVerb: "notes.scope", agent: "lead" };
const ROLE = { name: "builder", prompt: "You build.", agent: "lib:builder" };

/** Lets a session's first turn end, so it sits idle between turns. */
async function idle(run: FakeRun) {
  run.push(sdk.init("claude-1"));
  run.push(sdk.result());
  await settle();
}

async function toolsOf(run: FakeRun) {
  const server = run.mcpServers.devhub as McpSdkServerConfigWithInstance;
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.instance.connect(a), client.connect(b)]);
  const names = (await client.listTools()).tools.map((t) => t.name).toSorted();
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return {
      isError: Boolean(result.isError),
      text: (result.content as { text: string }[])[0]!.text,
    };
  };
  return { names, call, close: () => client.close() };
}

describe("an agent's session tools", () => {
  it("with no switches set, the lead and a role have what they have without an agent", async () => {
    const h = await hub();
    const tools = async (input: Record<string, unknown>, verb: string) => {
      await h.call<Started>(verb, { projectId: "p1", prompt: "Hi", ...input });
      const run = h.fake.runs.at(-1)!;
      const t = await toolsOf(run);
      await t.close();
      const allowed = [];
      for (const name of t.names) if (await run.allows(`mcp__devhub__${name}`)) allowed.push(name);
      return { names: t.names, allowed };
    };
    const { agent: _a, ...plainLead } = LEAD;
    expect(await tools({ profile: LEAD }, "sessions.startWithProfile")).toEqual(
      await tools({ profile: plainLead }, "sessions.startWithProfile"),
    );
    const { agent: _r, ...plainRole } = ROLE;
    const role = await tools({ role: ROLE }, "sessions.start");
    expect(role).toEqual(await tools({ role: plainRole }, "sessions.start"));
    expect(role.names).not.toContain("notes_post");
    // What runs unasked is exactly what its own server serves.
    expect(role.allowed).toEqual(role.names);
    await h.stop();
  });

  it("never lets a foreign `devhub` server run a switched-off write unasked", async () => {
    const h = await hub();
    // dev-hub's own server fails to attach: the user's `devhub` (the CLI's MCP server)
    // could answer the same tool names in this session.
    let release!: () => void;
    h.fake.hold.mcp = new Promise((resolve) => (release = resolve));
    await h.call<Started>("sessions.start", { projectId: "p1", prompt: "Hi", role: ROLE });
    const run = h.fake.runs.at(-1)!;
    run.refuse.add("setMcpServers");
    release();
    await settle();
    expect(await run.allows("mcp__devhub__notes_post")).toBe(false);
    expect(await run.allows("mcp__devhub__notes_post", { name: "devhub", source: "local" })).toBe(
      false,
    );
    const asked = run.ask("mcp__devhub__notes_post", { projectId: "p1" });
    const answered = await Promise.race([
      asked.then(() => "answered"),
      settle().then(() => "asks"),
    ]);
    expect(answered).toBe("asks"); // A permission prompt waits for the user.
    // Even a read it would serve is not let through while its own server isn't there.
    const read = run.ask("mcp__devhub__notes_read", {});
    expect(await Promise.race([read.then(() => "answered"), settle().then(() => "asks")])).toBe(
      "asks",
    );
    await h.stop();
  });

  it("a tool switched on mid-session runs unasked once the rebuilt server serves it", async () => {
    const h = await hub();
    await h.call<Started>("sessions.start", { projectId: "p1", prompt: "Hi", role: ROLE });
    const run = h.fake.runs.at(-1)!;
    await idle(run);
    const before = run.ask("mcp__devhub__notes_post", {});
    expect(await Promise.race([before.then(() => "answered"), settle().then(() => "asks")])).toBe(
      "asks",
    );
    await h.toggle("lib:builder", "notes", "write", true);
    await settle();
    expect(await run.use("mcp__devhub__notes_post", { projectId: "p1" })).toBe("allowed");
    await h.stop();
  });

  it("runs two quick rebuilds of one session one after another", async () => {
    const h = await hub();
    await h.call<Started>("sessions.start", { projectId: "p1", prompt: "Hi", role: ROLE });
    const run = h.fake.runs.at(-1)!;
    await idle(run);
    let release!: () => void;
    h.fake.hold.mcp = new Promise((resolve) => (release = resolve));
    const first = h.toggle("lib:builder", "notes", "write", true);
    const second = h.toggle("lib:builder", "notes", "write", null);
    await Promise.all([first, second]);
    await settle();
    release();
    await settle();
    await settle();
    expect(run.controls.filter((c) => c.name === "setMcpServers").slice(-4)).toEqual([
      { name: "setMcpServers", arg: [] },
      { name: "setMcpServers", arg: ["devhub"] },
      { name: "setMcpServers", arg: [] },
      { name: "setMcpServers", arg: ["devhub"] },
    ]);
    expect((await toolsOf(run)).names).not.toContain("notes_post");
    await h.stop();
  });

  it("the lead's write switch off: the feature's write verbs are neither listed nor callable", async () => {
    const h = await hub();
    await h.call<Started>("sessions.startWithProfile", {
      projectId: "p1",
      prompt: "Hi",
      profile: LEAD,
    });
    const run = h.fake.runs.at(-1)!;
    const before = await toolsOf(run);
    expect(before.names).toContain("notes_post");
    // Mid-turn the tools stay until the turn ends, but the switched-off verb is refused now.
    await h.toggle("lead", "notes", "write", false);
    expect(run.controls.filter((c) => c.name === "setMcpServers")).toHaveLength(1);
    const refused = await before.call("notes_post", {});
    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).toMatch(/switched off/);
    await before.close();
    // Between turns the tools are rebuilt without it, the reads kept.
    await idle(run);
    await settle();
    expect(run.controls.slice(-2)).toEqual([
      { name: "setMcpServers", arg: [] },
      { name: "setMcpServers", arg: ["devhub"] },
    ]);
    const after = await toolsOf(run);
    expect(after.names).not.toContain("notes_post");
    expect(after.names).toContain("notes_read");
    await after.close();
    // Back to the default: rebuilt at once (it is idle), the verb is back.
    await h.toggle("lead", "notes", "write", null);
    await settle();
    expect((await toolsOf(run)).names).toContain("notes_post");
    await h.stop();
  });

  it("a profile's tools are a ceiling: nothing past it is listed or callable", async () => {
    const h = await hub();
    const narrow = { ...LEAD, agent: "narrow", tools: ["notes.read"] };
    await h.call<Started>("sessions.startWithProfile", {
      projectId: "p1",
      prompt: "Hi",
      profile: narrow,
    });
    const run = h.fake.runs.at(-1)!;
    const t = await toolsOf(run);
    // Its ceiling, the scope verb (exempt) and opening a view: nothing else.
    expect(t.names).toEqual(["hub_openView", "notes_read", "notes_scope"]);
    // A tool outside it isn't there, and the verb is refused at call time all the same.
    expect(await t.call("notes_post", {})).toMatchObject({ isError: true });
    await t.close();
    await h.stop();
  });

  it("keeps a bound verb past the ceiling out, and needs an agent for a ceiling", async () => {
    const h = await hub();
    const narrow = { ...LEAD, agent: "narrow", tools: ["notes.read"] };
    const { session } = await h.call<Started>("sessions.startWithProfile", {
      projectId: "p1",
      prompt: "Hi",
      profile: narrow,
    });
    const run = h.fake.runs.at(-1)!;
    await idle(run);
    await h.call("sessions.bind", { id: session.id, verb: "notes.post", bind: { from: "k" } });
    await settle();
    expect((await toolsOf(run)).names).not.toContain("notes_post");
    const { agent: _a, ...noAgent } = narrow;
    await expect(
      h.call("sessions.startWithProfile", { projectId: "p1", profile: noAgent }),
    ).rejects.toThrow(/names its agent/);
    await h.stop();
  });

  it("keeps bound verbs and the scope verb whatever the switches say", async () => {
    const h = await hub();
    const { session } = await h.call<Started>("sessions.startWithProfile", {
      projectId: "p1",
      prompt: "Hi",
      profile: LEAD,
    });
    const run = h.fake.runs.at(-1)!;
    await idle(run);
    await h.toggle("lead", "notes", "read", false);
    await h.toggle("lead", "notes", "write", false);
    await h.call("sessions.bind", { id: session.id, verb: "notes.post", bind: { from: "k" } });
    await settle();
    const t = await toolsOf(run);
    expect(t.names.filter((n) => n.startsWith("notes_"))).toEqual(["notes_post", "notes_scope"]);
    // Its scope still answers, so the bound verb reaches p1.
    expect(await t.call("notes_post", {})).toEqual({ isError: false, text: '{"ok":true}' });
    expect(await t.call("notes_scope", {})).toMatchObject({ isError: false });
    await t.close();
    await h.stop();
  });

  it("a role's write switch on: its write verbs kept to the project become tools", async () => {
    const h = await hub();
    await h.call<Started>("sessions.start", { projectId: "p1", prompt: "Hi", role: ROLE });
    const run = h.fake.runs.at(-1)!;
    await idle(run);
    await h.toggle("lib:builder", "notes", "write", true);
    await settle();
    const t = await toolsOf(run);
    expect(t.names).toContain("notes_post");
    expect(await t.call("notes_post", {})).toEqual({ isError: false, text: '{"ok":true}' });
    await t.close();
    // An ordinary session hears nothing of it: no agent, no switches.
    await h.call<Started>("sessions.start", { projectId: "p1", prompt: "Plain" });
    expect((await toolsOf(h.fake.runs.at(-1)!)).names).not.toContain("notes_post");
    await h.stop();
  });
});

// A feature switched on or off while dev-hub runs (hub.setFeature): running sessions
// get its tools, or lose them, without a restart.
describe("a feature switched while a session runs", () => {
  const tasks = defineFeature({
    name: "tasks",
    description: "Tasks, faked for these tests.",
    verbs: [
      defineVerb({
        name: "tasks.list",
        risk: "read",
        scope: { project: "projectId" },
        description: "Lists the tasks.",
        input: z.object({ projectId: field }),
        output: z.object({ ok: z.boolean() }),
        run: async () => ({ ok: true }),
      }),
    ],
  });
  const swaps = (run: FakeRun) => run.controls.filter((c) => c.name === "setMcpServers").length;
  const namesOf = async (run: FakeRun) => {
    const t = await toolsOf(run);
    await t.close();
    return t.names;
  };

  it("gives an idle agent session the new feature's tools, and takes them away again", async () => {
    const h = await hub();
    await h.call<Started>("sessions.startWithProfile", {
      projectId: "p1",
      prompt: "Hi",
      profile: LEAD,
    });
    const run = h.fake.runs.at(-1)!;
    await idle(run);
    expect(await namesOf(run)).not.toContain("tasks_list");
    await h.run([tasks]);
    await settle();
    const on = await toolsOf(run);
    expect(on.names).toContain("tasks_list");
    expect(await on.call("tasks_list", {})).toEqual({ isError: false, text: '{"ok":true}' });
    await on.close();
    // Served by dev-hub's own server now, so it runs unasked like the tools it started with.
    expect(await run.use("mcp__devhub__tasks_list", {})).toBe("allowed");
    await h.run([]);
    await settle();
    expect(await namesOf(run)).not.toContain("tasks_list");
    await h.stop();
  });

  it("gives an ordinary session the new feature's read tools once its turn ends", async () => {
    const h = await hub();
    await h.call<Started>("sessions.start", { projectId: "p1", prompt: "Hi" });
    const run = h.fake.runs.at(-1)!;
    run.push(sdk.init("claude-1"));
    await settle();
    const before = swaps(run);
    await h.run([tasks]);
    await settle();
    expect(swaps(run)).toBe(before); // Mid-turn: the tools stay as the turn started with them.
    run.push(sdk.result());
    await settle();
    await settle();
    expect(await namesOf(run)).toContain("tasks_list");
    await h.stop();
  });

  it("leaves a session alone when the switch changes none of its tools", async () => {
    const h = await hub();
    await h.call<Started>("sessions.start", { projectId: "p1", prompt: "Hi" });
    const run = h.fake.runs.at(-1)!;
    await idle(run);
    const before = swaps(run);
    // A feature with nothing an ordinary session may call.
    const quiet = defineFeature({ name: "quiet", description: "No verbs.", verbs: [] });
    await h.run([quiet]);
    await settle();
    expect(swaps(run)).toBe(before);
    await h.stop();
  });
});

// A user's own `devhub` server (the CLI's, `claude mcp add devhub`) can answer the same
// tool names. `run.use` decides a call in the CLI's order: hooks, mode, allowedTools, canUseTool.
// dev-hub names no `devhub` tool in allowedTools: a bare entry would shadow canUseTool
// (the SDK's CLAUDE_SDK_CAN_USE_TOOL_SHADOWED warning); its guard hook allows them.
describe("a `devhub` server that isn't dev-hub's own", () => {
  const MODES = ["default", "acceptEdits", "plan", "auto", "dontAsk", "bypassPermissions"];
  const OWN = { name: "devhub", source: "sdk" };
  const USERS = { name: "devhub", source: "local" };
  const READ = "mcp__devhub__notes_read";
  const WRITE = "mcp__devhub__notes_post";

  type Hub = Awaited<ReturnType<typeof hub>>;
  const itemsOf = async (h: Hub, id: string) =>
    (await h.call<{ items: { kind: string; text?: string }[] }>("sessions.transcript", { id }))
      .items;

  it("runs no `devhub` call in any mode when dev-hub's server failed to attach", async () => {
    for (const mode of MODES) {
      const h = await hub();
      let release!: () => void;
      h.fake.hold.mcp = new Promise((resolve) => (release = resolve));
      const { session } = await h.call<Started>("sessions.start", {
        projectId: "p1",
        prompt: "Hi",
        role: ROLE,
      });
      const run = h.fake.runs.at(-1)!;
      run.refuse.add("setMcpServers");
      release();
      await settle();
      await idle(run);
      await h.call("sessions.setPermissionMode", { id: session.id, mode });
      for (const name of [READ, WRITE]) {
        // The hook refuses it before the mode or any rule.
        expect(await run.use(name, { projectId: "p1" }, USERS), `${mode} ${name}`).toBe("denied");
        // A CLI that doesn't say which server: nothing is served, so nothing runs.
        expect(await run.use(name, {}), `${mode} ${name}`).toBe("denied");
      }
      // The user sees why the session has no dev-hub tools, and how to try again.
      const notice = (await itemsOf(h, session.id)).find((i) => i.kind === "system");
      expect(notice?.text).toMatch(/dev-hub's own tools couldn't be added.*try again/);
      await h.stop();
    }
  });

  it("says so when a rebuild can't remove the old server, and runs no `devhub` call", async () => {
    const h = await hub();
    const { session } = await h.call<Started>("sessions.start", {
      projectId: "p1",
      prompt: "Hi",
      role: ROLE,
    });
    const run = h.fake.runs.at(-1)!;
    await idle(run);
    expect(await run.use(READ, {})).toBe("allowed");
    run.refuse.add("setMcpServers:remove");
    await h.toggle("lib:builder", "notes", "write", true);
    await settle();
    expect(await run.use(READ, {})).toBe("denied");
    expect(await run.use(READ, {}, USERS)).toBe("denied");
    const notices = (await itemsOf(h, session.id)).filter((i) => i.kind === "system");
    expect(notices.map((i) => i.text)).toEqual([expect.stringMatching(/couldn't be added/)]);
    await h.stop();
  });

  it("posts no notice into a session that is stopping", async () => {
    const h = await hub();
    let release!: () => void;
    h.fake.hold.mcp = new Promise((resolve) => (release = resolve));
    const { session } = await h.call<Started>("sessions.start", {
      projectId: "p1",
      prompt: "Hi",
      role: ROLE,
    });
    const run = h.fake.runs.at(-1)!;
    run.refuse.add("setMcpServers");
    const stopped = h.call("sessions.stop", { id: session.id });
    release();
    await stopped;
    await settle();
    const texts = (await itemsOf(h, session.id)).map((i) => i.text ?? "");
    expect(texts.some((t) => /couldn't be added/.test(t))).toBe(false);
    await h.stop();
  });

  it("counts a server the CLI reports it couldn't connect as not attached", async () => {
    const h = await hub();
    let release!: () => void;
    h.fake.hold.mcp = new Promise((resolve) => (release = resolve));
    const { session } = await h.call<Started>("sessions.start", {
      projectId: "p1",
      prompt: "Hi",
      role: ROLE,
    });
    const run = h.fake.runs.at(-1)!;
    run.mcpErrors = { devhub: "connection closed" };
    release();
    await settle();
    expect(await run.use(READ, {})).toBe("denied");
    expect(await itemsOf(h, session.id)).toContainEqual(
      expect.objectContaining({ kind: "system", text: expect.stringMatching(/couldn't be added/) }),
    );
    await h.stop();
  });

  it("leaves an ordinary session, the lead and a member as they were", async () => {
    const h = await hub();
    const cases = [
      { verb: "sessions.start", input: {} },
      { verb: "sessions.startWithProfile", input: { profile: LEAD } },
      { verb: "sessions.start", input: { role: ROLE } },
    ];
    const lists: string[][] = [];
    for (const { verb, input } of cases) {
      const { session } = await h.call<Started>(verb, { projectId: "p1", prompt: "Hi", ...input });
      const run = h.fake.runs.at(-1)!;
      await idle(run);
      const t = await toolsOf(run);
      const served = t.names.map((n) => `mcp__devhub__${n}`);
      // No bare tool names in allowedTools (they would shadow canUseTool): the hook allows.
      expect(run.options.allowedTools).toBeUndefined();
      lists.push(served);
      // Each served tool runs without a prompt in every mode, as before; its result reads as it did.
      for (const mode of MODES) {
        await h.call("sessions.setPermissionMode", { id: session.id, mode });
        for (const name of served)
          expect(await run.use(name, {}, OWN), `${mode} ${name}`).toBe("allowed");
      }
      expect(await t.call("notes_read", {})).toEqual({ isError: false, text: '{"ok":true}' });
      await t.close();
    }
    // An ordinary session and a member get the reads, the lead its wider set; no member writes.
    expect(lists[0]).toEqual(lists[2]);
    expect(lists[1]).toContain(WRITE);
    expect(lists[2]).not.toContain(WRITE);
    await h.stop();
  });

  it("runs no served tool while its session stops", async () => {
    const h = await hub();
    const { session } = await h.call<Started>("sessions.start", { projectId: "p1", prompt: "Hi" });
    const run = h.fake.runs.at(-1)!;
    await idle(run);
    expect(await run.use(READ, {}, OWN)).toBe("allowed");
    let exit!: () => void;
    run.closing = new Promise<void>((resolve) => (exit = resolve));
    const stopped = h.call("sessions.stop", { id: session.id });
    await settle();
    // The process still runs, but its served tools fall through to canUseTool, which refuses.
    expect(await run.use(READ, {}, OWN)).toBe("denied");
    exit();
    await stopped;
    await h.stop();
  });

  it("refuses another server's `devhub` tools even while dev-hub's own is attached", async () => {
    const h = await hub();
    await h.call<Started>("sessions.start", { projectId: "p1", prompt: "Hi", role: ROLE });
    const run = h.fake.runs.at(-1)!;
    await idle(run);
    expect(await run.use(READ, {}, OWN)).toBe("allowed");
    expect(await run.use(READ, {}, USERS)).toBe("denied");
    // A name dev-hub doesn't serve, from dev-hub's own server: asked, as before.
    expect(await run.use(WRITE, {}, OWN)).toBe("asks");
    await h.stop();
  });

  it("runs no foreign `devhub` call while a rebuild swaps the server, and own ones after", async () => {
    const h = await hub();
    const { session } = await h.call<Started>("sessions.start", {
      projectId: "p1",
      prompt: "Hi",
      role: ROLE,
    });
    const run = h.fake.runs.at(-1)!;
    await idle(run);
    await h.call("sessions.setPermissionMode", { id: session.id, mode: "bypassPermissions" });
    let release!: () => void;
    h.fake.hold.mcp = new Promise((resolve) => (release = resolve));
    const toggled = h.toggle("lib:builder", "notes", "write", true);
    await settle();
    for (const name of [READ, WRITE]) {
      expect(await run.use(name, {}, USERS)).toBe("denied");
      expect(await run.use(name, {})).toBe("denied");
    }
    release();
    await toggled;
    await settle();
    await settle();
    await h.call("sessions.setPermissionMode", { id: session.id, mode: "default" });
    // The switched-on write is served now: it runs unasked, from dev-hub's own server only.
    expect(await run.use(WRITE, { projectId: "p1" }, OWN)).toBe("allowed");
    expect(await run.use(WRITE, { projectId: "p1" }, USERS)).toBe("denied");
    expect(await run.use(WRITE, { projectId: "p1" })).toBe("allowed");
    // In dontAsk too, which never asks canUseTool: the guard hook allows what is served now.
    await h.call("sessions.setPermissionMode", { id: session.id, mode: "dontAsk" });
    expect(await run.use(WRITE, { projectId: "p1" }, OWN)).toBe("allowed");
    await h.stop();
  });
});

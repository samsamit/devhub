// sessions.makeup against a real launch: what it says a session is made of
// is what the host passes the Agent SDK and what the session's `devhub`
// server serves. The make-up page (hub.agentMakeup) rests on this.

import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import {
  createEventBus,
  createFeatureRuntime,
  createRegistry,
  createVerbContext,
  defineFeature,
  defineVerb,
  openDatabase,
  type AgentTool,
} from "@dev-hub/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { createFakeQuery, type FakeRun } from "./fake-sdk.ts";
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
const ok = z.object({ ok: z.boolean() });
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
      output: ok,
      run: async () => ({ ok: true }),
    }),
    defineVerb({
      name: "notes.post",
      risk: "write",
      scope: { project: "projectId" },
      description: "Posts a note.",
      input: z.object({
        projectId: field,
        from: z.string().optional().describe("Sender."),
        text: z.string().describe("The note."),
      }),
      output: ok,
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
    defineVerb({
      name: "notes.purge",
      risk: "approve",
      scope: { project: "projectId" },
      description: "Deletes every note: the user's OK.",
      input: z.object({ projectId: field }),
      output: ok,
      run: async () => ({ ok: true }),
    }),
    defineVerb({
      name: "notes.own",
      agents: false,
      description: "The user's alone.",
      input: z.object({}),
      output: ok,
      run: async () => ({ ok: true }),
    }),
  ],
  agents: async () => [
    { key: "lead", title: "Lead", description: "Leads.", defaults: "all" },
    { key: "lib:builder", title: "lib:builder", description: "Builds.", defaults: "read" },
  ],
});

type Makeup = {
  systemPrompt: { mode: string; text: string };
  tools: AgentTool[];
  builtIn: { only: string[] | null; except: string[] };
  model: string | null;
  effort: string | null;
};
type Started = { session: { id: string } };

async function hub(options: { model?: string } = {}) {
  const fake = createFakeQuery();
  const sessions = createSessionsFeature({
    query: fake.query,
    claudePath: () => "/bin/claude",
    ...options,
  });
  const registry = createRegistry([]);
  const db = openDatabase(":memory:");
  const bus = createEventBus();
  const runtime = createFeatureRuntime({ registry, db, bus });
  await runtime.apply([projects, notes, sessions]);
  const ctx = createVerbContext({ registry, db, bus });
  const call = async <T>(name: string, input: unknown) => (await ctx.call!(name, input)) as T;
  const makeup = (input: Record<string, unknown>) => call<Makeup>("sessions.makeup", input);
  const start = async (verb: string, input: Record<string, unknown>) => {
    const out = await call<Started>(verb, { projectId: "p1", prompt: "Hi", ...input });
    return { id: out.session.id, run: fake.runs.at(-1)! };
  };
  return { ctx, call, makeup, start, stop: () => runtime.stop() };
}

/** The tools a launched session's own `devhub` server serves, as an MCP client lists them. */
async function served(run: FakeRun) {
  const server = run.mcpServers.devhub as McpSdkServerConfigWithInstance;
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.instance.connect(a), client.connect(b)]);
  const { tools } = await client.listTools();
  await client.close();
  return tools.map((t) => ({
    name: `mcp__devhub__${t.name}`,
    description: t.description,
    // Each parameter whole: its type, description, enum and default, as the model reads them.
    properties: t.inputSchema.properties ?? {},
    required: t.inputSchema.required ?? [],
  }));
}

/** The same facts of each tool, as the make-up tells them. */
const told = (tools: AgentTool[]) =>
  tools.map((t) => ({
    name: t.name,
    description: t.description,
    properties: t.parameters.properties ?? {},
    required: (t.parameters.required ?? []) as string[],
  }));

const LEAD = {
  appendSystemPrompt: "You lead.\n\nYour notes: none.",
  scopeVerb: "notes.scope",
  askUser: true,
  agent: "lead",
};
const ROLE = {
  name: "builder",
  description: "Builds.",
  prompt: "You build.",
  tools: ["Read", "Edit"],
  disallowedTools: ["WebFetch"],
  agent: "lib:builder",
};
const BOUND = [{ verb: "notes.post", bind: { projectId: "p1", from: "key-1" } }];

describe("sessions.makeup", () => {
  it("tells a profile agent's prompt, built-in tools and dev-hub tools as its launch has them", async () => {
    const h = await hub();
    const { id, run } = await h.start("sessions.startWithProfile", { profile: LEAD });
    const made = await h.makeup({ sessionId: id });

    expect(run.options.systemPrompt).toMatchObject({ preset: "claude_code" });
    expect(made.systemPrompt).toEqual({
      mode: "append",
      text: (run.options.systemPrompt as { append: string }).append,
    });
    expect(made.systemPrompt.text).toBe(LEAD.appendSystemPrompt);
    expect(made.builtIn).toEqual({ only: run.options.tools, except: [] });
    expect(made.builtIn.only).toEqual(["AskUserQuestion"]);
    // Every tool the launch pre-allows and its server serves, in order, word for word.
    for (const t of made.tools) expect(await run.allows(t.name), t.name).toBe(true);
    expect(told(made.tools)).toEqual(await served(run));
    expect({ model: made.model, effort: made.effort }).toEqual({ model: null, effort: null });
    await h.stop();
  });

  it("names DEV_HUB_MODEL as the model of a session not started yet, as its launch would use", async () => {
    const h = await hub({ model: "haiku" });
    expect((await h.makeup({ profile: LEAD })).model).toBe("haiku");
    // Started: the same model, from the session's own settings.
    const { id, run } = await h.start("sessions.startWithProfile", { profile: LEAD });
    expect(run.options.model).toBe("haiku");
    expect((await h.makeup({ sessionId: id })).model).toBe("haiku");
    // Asked for the default by name: the default.
    expect((await h.makeup({ profile: LEAD, model: null })).model).toBeNull();
    await h.stop();
  });

  it("never lists an approve verb or one that is the user's alone", async () => {
    const h = await hub();
    const verbs = (await h.makeup({ profile: LEAD })).tools.map((t) => t.verb);
    expect(verbs).toEqual(expect.arrayContaining(["notes.read", "notes.post", "notes.scope"]));
    expect(verbs).not.toContain("notes.purge");
    expect(verbs).not.toContain("notes.own");
    expect(verbs).not.toContain("sessions.makeup");
    await h.stop();
  });

  it("tells a replacing role's prompt, tools, bound verbs, model and effort as its launch has them", async () => {
    const h = await hub();
    const { id, run } = await h.start("sessions.start", {
      role: ROLE,
      boundVerbs: BOUND,
      model: "sonnet",
      effort: "high",
    });
    const made = await h.makeup({ sessionId: id });

    const main = run.options.agents![run.options.agent!]!;
    expect(made.systemPrompt).toEqual({ mode: "replace", text: main.prompt });
    expect(made.systemPrompt.text).toBe("You build.");
    // Tool search comes with a listed set, so dev-hub's own tools load as they are looked up.
    expect(made.builtIn).toEqual({ only: ["Read", "Edit", "ToolSearch"], except: ["WebFetch"] });
    expect({ model: made.model, effort: made.effort }).toEqual({
      model: run.options.model,
      effort: run.options.effort,
    });
    expect(made.model).toBe("sonnet");
    for (const t of made.tools) expect(await run.allows(t.name), t.name).toBe(true);
    expect(told(made.tools)).toEqual(await served(run));
    // The bound write is its one write tool, with the fields dev-hub fills in left out.
    const post = made.tools.find((t) => t.verb === "notes.post")!;
    expect(post).toMatchObject({ risk: "write", bound: ["projectId", "from"] });
    expect(Object.keys(post.parameters.properties as object)).toEqual(["text"]);
    expect(made.tools.filter((t) => t.risk === "write").map((t) => t.verb)).toEqual([
      "hub.openView",
      "notes.post",
    ]);
    await h.stop();
  });

  it("tells an appending role's prompt as coming after Claude Code's, with every built-in tool", async () => {
    const h = await hub();
    const role = { name: "reviewer", prompt: "You review.", systemPrompt: "append" };
    const { id, run } = await h.start("sessions.start", { role });
    const made = await h.makeup({ sessionId: id });
    expect(made.systemPrompt).toEqual({
      mode: "append",
      text: (run.options.systemPrompt as { append: string }).append,
    });
    expect(run.options.tools).toBeUndefined();
    expect(made.builtIn).toEqual({ only: null, except: [] });
    await h.stop();
  });

  it("answers the same for a profile or role as given as for a session started with it", async () => {
    const h = await hub();
    const lead = await h.start("sessions.startWithProfile", { profile: LEAD });
    expect(await h.makeup({ profile: LEAD })).toEqual(await h.makeup({ sessionId: lead.id }));
    const input = { role: ROLE, boundVerbs: BOUND, model: "sonnet", effort: "high" };
    const member = await h.start("sessions.start", input);
    expect(await h.makeup(input)).toEqual(await h.makeup({ sessionId: member.id }));
    // What the call gives replaces what the session stores.
    const other = await h.makeup({ sessionId: lead.id, profile: { ...LEAD, askUser: false } });
    expect(other.builtIn.only).toEqual([]);
    expect(await h.makeup({ sessionId: member.id, model: null, effort: null })).toMatchObject({
      model: null,
      effort: null,
    });
    // A given role on a profile session (or a profile on a role session) replaces the stored kind.
    const asRole = await h.makeup({ sessionId: lead.id, role: ROLE });
    expect(asRole.systemPrompt).toEqual({ mode: "replace", text: "You build." });
    const asLead = await h.makeup({ sessionId: member.id, profile: LEAD });
    expect(asLead.systemPrompt.mode).toBe("append");
    // The session's own bound verbs stay: they are the session's, whatever it runs as.
    expect(asLead.tools.find((t) => t.verb === "notes.post")?.bound).toEqual(["projectId", "from"]);
    await h.stop();
  });

  it("leaves out a binding that can't be bound, as a launch does", async () => {
    const h = await hub();
    const made = await h.makeup({
      role: ROLE,
      boundVerbs: [
        { verb: "notes.purge", bind: { projectId: "p1" } },
        { verb: "notes.post", bind: { nope: 1 } },
      ],
    });
    expect(made.tools.map((t) => t.verb)).not.toContain("notes.purge");
    expect(made.tools.map((t) => t.verb)).not.toContain("notes.post");
    await h.stop();
  });

  it("follows the agent's tool switches", async () => {
    const h = await hub();
    const verbs = async (input: Record<string, unknown>) =>
      (await h.makeup(input)).tools.map((t) => t.verb);
    expect(await verbs({ profile: LEAD })).toContain("notes.post");
    expect(await verbs({ role: ROLE })).not.toContain("notes.post");
    await h.call("hub.setAgentTool", { agent: "lead", feature: "notes", risk: "write", on: false });
    await h.call("hub.setAgentTool", {
      agent: "lib:builder",
      feature: "notes",
      risk: "write",
      on: true,
    });
    expect(await verbs({ profile: LEAD })).not.toContain("notes.post");
    expect(await verbs({ role: ROLE })).toContain("notes.post");
    await h.stop();
  });

  it("refuses agents, an unknown session, and a profile together with a role", async () => {
    const h = await hub();
    await expect(h.ctx.as!("agent").call!("sessions.makeup", { profile: LEAD })).rejects.toThrow(
      /user's to call/,
    );
    await expect(h.makeup({ sessionId: "nope" })).rejects.toThrow();
    await expect(h.makeup({ profile: LEAD, role: ROLE })).rejects.toThrow(/not both/);
    await h.stop();
  });
});

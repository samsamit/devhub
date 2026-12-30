// Tool switches (P4 as amended) at the verb seam: what is stored, the
// defaults, the check in ctx.call and the user-only verbs.

import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import {
  createEventBus,
  createRegistry,
  createVerbContext,
  defineFeature,
  defineVerb,
  openDatabase,
  type AgentMakeup,
  type AgentTools,
  type HubEvent,
  type Verb,
} from "../index.ts";

const verb = (name: string, extra: Partial<Verb> = {}): Verb =>
  defineVerb({
    name,
    description: `${name}, for these tests.`,
    scope: { project: "projectId" },
    input: z.object({ projectId: z.string().optional() }),
    output: z.object({ ran: z.string() }),
    run: async () => ({ ran: name }),
    ...extra,
  });

// What tasks.add last saw of the calling agent's switches (`ctx.switchedOff`).
let seen: { notesWrite?: boolean; notesRead?: boolean } = {};

const notes = defineFeature({
  name: "notes",
  description: "Notes, with a read, a write, an approve and an unscoped verb.",
  verbs: [
    verb("notes.read", { risk: "read" }),
    verb("notes.write"),
    verb("notes.purge", { risk: "approve" }),
    verb("notes.global", { scope: "beyond" }),
  ],
  agents: async () => [
    { key: "boss", title: "Boss", description: "Like the lead.", defaults: "all" },
    {
      key: "lib:helper",
      title: "lib:helper",
      description: "A role.",
      defaults: "read",
      group: "A library",
    },
    {
      key: "x:worker",
      title: "Worker",
      description: "Read, and the tasks' writes.",
      defaults: "read",
      writes: ["tasks"],
    },
    {
      key: "narrow",
      title: "Narrow",
      description: "All on, but only within its ceiling.",
      defaults: "all",
      only: ["notes.read", "tasks.add", "notes.purge"],
    },
  ],
});
const tasks = defineFeature({
  name: "tasks",
  description: "Tasks; its write calls a notes write and a notes approve.",
  verbs: [
    verb("tasks.add", {
      run: async (_, ctx) => {
        seen = {
          notesWrite: ctx.switchedOff?.("notes.write"),
          notesRead: ctx.switchedOff?.("notes.read"),
        };
        await ctx.call!("notes.write", {});
        return { ran: "tasks.add" };
      },
    }),
    verb("tasks.grant", {
      run: async (_, ctx) => {
        await ctx.call!("notes.purge", {});
        return { ran: "tasks.grant" };
      },
    }),
  ],
});

function hub() {
  const db = openDatabase(":memory:");
  const bus = createEventBus();
  const events: HubEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const ctx = createVerbContext({ registry: createRegistry([notes, tasks]), db, bus });
  const set = async (agent: string, feature: string, risk: string, on: boolean | null) =>
    ((await ctx.call!("hub.setAgentTool", { agent, feature, risk, on })) as { agent: AgentTools })
      .agent;
  const tools = async (agent: string) =>
    ((await ctx.call!("hub.agentTools", { agent })) as { agent: AgentTools }).agent;
  const rows = () => db.prepare('SELECT agent, feature, risk, "on" FROM hub_agent_tools').all();
  return { ctx, db, events, set, tools, rows };
}

describe("hub.agentTools", () => {
  it("applies the defaults: all on for an all agent, read on and write off for a role", async () => {
    const h = hub();
    expect((await h.tools("boss")).features).toEqual([
      // notes.global can't be kept in scope, and notes.purge is approve: neither counts.
      { feature: "notes", read: true, write: true },
      { feature: "tasks", read: null, write: true },
      // Core's own verbs are a group too (hub.openView is fixed and never counted).
      { feature: "hub", read: true, write: true },
    ]);
    expect((await h.tools("lib:helper")).features).toEqual([
      { feature: "notes", read: true, write: false },
      { feature: "tasks", read: null, write: false },
      { feature: "hub", read: true, write: false },
    ]);
  });

  it("switches core's hub verbs as a group, but never hub.openView", async () => {
    const h = hub();
    const helper = h.ctx.as!("agent", { agent: { key: "lib:helper", defaults: "read" } });
    const doc = { project: "p1", feature: "notes", name: "x", document: null };
    await expect(helper.call!("hub.customise", doc)).rejects.toThrow(/switched off/);
    await h.set("lib:helper", "hub", "write", true);
    // Past the switch: the verb itself answers (no such customisation here).
    await expect(helper.call!("hub.customise", doc)).rejects.toThrow(/no running feature/);
    await h.set("lib:helper", "hub", "read", false);
    await h.set("lib:helper", "hub", "write", false);
    const view = { kind: "session", params: {} };
    expect(await helper.call!("hub.openView", view)).toMatchObject({ opened: { pane: "right" } });
  });

  it("stores only the user's differences: back to the default deletes the row", async () => {
    const h = hub();
    const off = await h.set("boss", "notes", "write", false);
    expect(off.features[0]?.write).toBe(false);
    expect(h.rows()).toEqual([{ agent: "boss", feature: "notes", risk: "write", on: 0 }]);
    await h.set("boss", "notes", "write", true);
    expect(h.rows()).toEqual([]);
    await h.set("lib:helper", "tasks", "write", true);
    await h.set("lib:helper", "tasks", "write", null);
    expect(h.rows()).toEqual([]);
    await h.set("lib:helper", "notes", "read", true);
    expect(h.rows()).toEqual([]);
  });

  it("publishes the one agent's item, and refuses an unknown agent or a switch with no verbs", async () => {
    const h = hub();
    const item = await h.set("lib:helper", "notes", "write", true);
    expect(h.events).toEqual([{ type: "hub.agentToolsChanged", agent: item }]);
    await expect(h.set("nobody", "notes", "read", false)).rejects.toThrow(/no agent "nobody"/);
    await expect(h.set("boss", "tasks", "read", false)).rejects.toThrow(/no read verbs/);
  });

  it("lists the agents the running features offer, the built-in ones first, with their group", async () => {
    const h = hub();
    const { agents } = (await h.ctx.call!("hub.agents", {})) as {
      agents: { key: string; group: string }[];
    };
    expect(agents.map((a) => [a.key, a.group])).toEqual([
      ["boss", "Built in"],
      ["x:worker", "Built in"],
      ["narrow", "Built in"],
      ["lib:helper", "A library"],
    ]);
  });

  it("is the user's alone: agents can call none of the three verbs", async () => {
    const agent = hub().ctx.as!("agent");
    await expect(agent.call!("hub.agents", {})).rejects.toThrow(/user's to call/);
    await expect(agent.call!("hub.agentTools", { agent: "boss" })).rejects.toThrow(/user's/);
    const input = { agent: "boss", feature: "notes", risk: "write", on: true };
    await expect(agent.call!("hub.setAgentTool", input)).rejects.toThrow(/user's to call/);
  });
});

describe("an agent with default writes", () => {
  const worker = { key: "x:worker", defaults: "read" as const, writes: ["tasks"] };

  it("has read on and only the named features' write on by default", async () => {
    const h = hub();
    const item = await h.tools("x:worker");
    expect(item.writes).toEqual(["tasks"]);
    expect(item.features).toEqual([
      { feature: "notes", read: true, write: false },
      { feature: "tasks", read: null, write: true },
      { feature: "hub", read: true, write: false },
    ]);
    const { agents } = (await h.ctx.call!("hub.agents", {})) as {
      agents: { key: string; writes?: string[] }[];
    };
    expect(agents.find((a) => a.key === "x:worker")?.writes).toEqual(["tasks"]);
  });

  it("lets ctx.call through a default write and refuses the others", async () => {
    const h = hub();
    const as = h.ctx.as!("agent", { agent: worker });
    expect(await as.call!("tasks.add", {})).toEqual({ ran: "tasks.add" });
    await expect(as.call!("notes.write", {})).rejects.toThrow(/switched off/);
    // Never past the floor, whatever the defaults say.
    await expect(as.call!("notes.purge", {})).rejects.toThrow(/approving is the user's call/);
  });

  it("stores a default write switched off, and deletes the row when it is set back", async () => {
    const h = hub();
    await h.set("x:worker", "tasks", "write", false);
    expect(h.rows()).toEqual([{ agent: "x:worker", feature: "tasks", risk: "write", on: 0 }]);
    const as = h.ctx.as!("agent", { agent: worker });
    await expect(as.call!("tasks.add", {})).rejects.toThrow(/switched off/);
    await h.set("x:worker", "tasks", "write", true);
    expect(h.rows()).toEqual([]);
    await h.set("x:worker", "notes", "write", true);
    expect(h.rows()).toEqual([{ agent: "x:worker", feature: "notes", risk: "write", on: 1 }]);
    await h.set("x:worker", "notes", "write", null);
    expect(h.rows()).toEqual([]);
  });

  it("never offers approve or user-only verbs, whatever writes names", async () => {
    const { offeredVerbs } = await import("../agent-tools.ts");
    const verbs = [...notes.verbs!, verb("notes.mine", { agents: false })];
    const names = offeredVerbs(verbs, "read").map((v) => v.name);
    expect(names).toEqual(["notes.read", "notes.write"]);
  });
});

describe("an agent with a ceiling (only)", () => {
  const narrow = {
    key: "narrow",
    defaults: "all" as const,
    only: ["notes.read", "tasks.add", "notes.purge"],
  };

  it("is offered only the verbs its ceiling names, never past the floor", async () => {
    const { offeredVerbs } = await import("../agent-tools.ts");
    const verbs = [...notes.verbs!, ...tasks.verbs!];
    const names = offeredVerbs(verbs, "all", narrow.only).map((v) => v.name);
    expect(names).toEqual(["notes.read", "tasks.add"]);
  });

  it("has switches only for what its ceiling holds, and a switch on can't widen it", async () => {
    const h = hub();
    expect((await h.tools("narrow")).features).toEqual([
      { feature: "notes", read: true, write: null },
      { feature: "tasks", read: null, write: true },
    ]);
    // On is its default, so nothing is stored; and nothing past the ceiling turns on.
    await h.set("narrow", "notes", "write", true);
    expect(h.rows()).toEqual([]);
    const as = h.ctx.as!("agent", { agent: narrow });
    await expect(as.call!("notes.write", {})).rejects.toThrow(/outside what this agent may use/);
    await expect(as.call!("hub.customise", {})).rejects.toThrow(/outside what this agent/);
    expect(await as.call!("tasks.add", {})).toEqual({ ran: "tasks.add" });
    // Every session may show the user a view, ceiling or not.
    const view = { kind: "session", params: {} };
    expect(await as.call!("hub.openView", view)).toMatchObject({ opened: { pane: "right" } });
  });

  it("narrows within the ceiling with a switch", async () => {
    const h = hub();
    await h.set("narrow", "tasks", "write", false);
    const as = h.ctx.as!("agent", { agent: narrow });
    await expect(as.call!("tasks.add", {})).rejects.toThrow(/switched off/);
  });
});

describe("ctx.call with an agent", () => {
  it("refuses a switched-off verb, and leaves the verbs a verb calls itself unswitched", async () => {
    const h = hub();
    await h.set("boss", "notes", "write", false);
    const boss = h.ctx.as!("agent", { agent: { key: "boss", defaults: "all" } });
    await expect(boss.call!("notes.write", {})).rejects.toThrow(/switched off for this agent/);
    expect(await boss.call!("notes.read", {})).toEqual({ ran: "notes.read" });
    // tasks.add is on and calls notes.write: not checked against the switches.
    expect(await boss.call!("tasks.add", {})).toEqual({ ran: "tasks.add" });
    // The floor still holds for the verbs it calls.
    await expect(boss.call!("tasks.grant", {})).rejects.toThrow(/approving is the user's call/);
  });

  it("lets a verb ask which verbs the calling agent has off, for that call alone", async () => {
    const h = hub();
    await h.set("boss", "notes", "write", false);
    const boss = h.ctx.as!("agent", { agent: { key: "boss", defaults: "all" } });
    await boss.call!("tasks.add", {});
    expect(seen).toEqual({ notesWrite: true, notesRead: false });
    // No agent, no switches: the person's own call can't ask.
    await h.ctx.call!("tasks.add", {});
    expect(seen).toEqual({ notesWrite: undefined, notesRead: undefined });
  });

  it("refuses a role its write verbs until the user switches them on", async () => {
    const h = hub();
    const helper = h.ctx.as!("agent", { agent: { key: "lib:helper", defaults: "read" } });
    await expect(helper.call!("tasks.add", {})).rejects.toThrow(/switched off/);
    await h.set("lib:helper", "tasks", "write", true);
    expect(await helper.call!("tasks.add", {})).toEqual({ ran: "tasks.add" });
  });

  it("never carries the agent over to another context", async () => {
    const h = hub();
    const boss = h.ctx.as!("agent", { agent: { key: "boss", defaults: "all" } });
    expect(boss.agent?.key).toBe("boss");
    expect(boss.as!("agent").agent).toBeUndefined();
    expect(boss.as!("agent", { session: "s1" }).agent).toBeUndefined();
  });
});

describe("hub.agentMakeup", () => {
  const made = (mode: "append" | "replace"): AgentMakeup => ({
    prompt: { mode, parts: [{ title: "Brief", source: null, text: "You are the boss." }] },
    // What the feature writes into the agent's first message is passed on as it is.
    firstMessage: [
      { title: "The job", source: "Written per job", text: null },
      { title: "House rules", source: null, text: "Report when done." },
    ],
    tools: [
      {
        name: "mcp__devhub__notes_read",
        verb: "notes.read",
        description: "Reads.",
        parameters: { type: "object", properties: {} },
        risk: "read",
        bound: [],
      },
    ],
    builtIn: { only: [], except: [] },
    model: "opus",
    effort: null,
    notes: [],
  });
  const crew = defineFeature({
    name: "crew",
    description: "Agents with and without a make-up.",
    verbs: [],
    agents: async () => [
      {
        key: "boss",
        title: "Boss",
        description: "Appends.",
        defaults: "all",
        makeup: async () => made("append"),
      },
      {
        key: "lib:helper",
        title: "Helper",
        description: "Replaces.",
        defaults: "read",
        makeup: async () => made("replace"),
      },
      { key: "bare", title: "Bare", description: "Shows nothing.", defaults: "read" },
    ],
  });
  const ctx = () =>
    createVerbContext({
      registry: createRegistry([crew]),
      db: openDatabase(":memory:"),
      bus: createEventBus(),
    });
  const makeup = async (agent: string) =>
    ((await ctx().call!("hub.agentMakeup", { agent })) as { makeup: AgentMakeup }).makeup;

  it("answers what the agent's feature registered, with Claude Code's prompt first when appended", async () => {
    const boss = await makeup("boss");
    expect(boss.prompt.parts).toEqual([
      {
        title: "Claude Code's system prompt",
        source: "Claude Code's own text; dev-hub doesn't hold it",
        text: null,
      },
      { title: "Brief", source: null, text: "You are the boss." },
    ]);
    expect({ ...boss, prompt: made("append").prompt }).toEqual(made("append"));
  });

  it("leaves a replacing prompt's parts as they are", async () => {
    expect(await makeup("lib:helper")).toEqual(made("replace"));
  });

  it("refuses an unknown agent and one whose feature registered no make-up", async () => {
    await expect(makeup("nobody")).rejects.toThrow(/no agent "nobody"/);
    await expect(makeup("bare")).rejects.toThrow(/Bare has no make-up to show/);
  });

  it("is the user's alone", async () => {
    const agent = ctx().as!("agent");
    await expect(agent.call!("hub.agentMakeup", { agent: "boss" })).rejects.toThrow(/user's/);
  });

  it("lists each agent with whether it has a make-up, never the hook itself", async () => {
    const { agents } = (await ctx().call!("hub.agents", {})) as { agents: object[] };
    expect(agents).toEqual([
      {
        key: "boss",
        title: "Boss",
        description: "Appends.",
        group: "Built in",
        defaults: "all",
        writes: [],
        hasMakeup: true,
      },
      {
        key: "lib:helper",
        title: "Helper",
        description: "Replaces.",
        group: "Built in",
        defaults: "read",
        writes: [],
        hasMakeup: true,
      },
      {
        key: "bare",
        title: "Bare",
        description: "Shows nothing.",
        group: "Built in",
        defaults: "read",
        writes: [],
        hasMakeup: false,
      },
    ]);
  });
});

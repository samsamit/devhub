// Project sessions' tool switches (docs/specs/session-tools.md): a session
// with no profile and no role runs as the "Project sessions" agent, whose
// switches decide its dev-hub tools. Security first: whatever the switches
// say, no approve or user-only verb, nothing outside its own project, the
// verbs' own guards hold, and its ticket's bound tools stay bound.

import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import {
  createEventBus,
  createFeatureRuntime,
  createRegistry,
  createVerbContext,
  defineFeature,
  defineVerb,
  openDatabase,
} from "@dev-hub/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { createFakeQuery, sdk, type FakeRun } from "./fake-sdk.ts";
import { PROJECT_SESSIONS } from "./hub-tools.ts";
import { createSessionsFeature } from "./manifest.ts";

const at = "2026-01-01T00:00:00Z";
const PROJECTS = [
  { id: "p1", name: "repo", path: "/work/repo", addedAt: at },
  { id: "p2", name: "other", path: "/work/other", addedAt: at },
];

const projects = defineFeature({
  name: "projects",
  description: "Projects, faked for these tests.",
  verbs: [
    defineVerb({
      name: "projects.list",
      risk: "read",
      scope: { lists: "projects" },
      description: "Lists the test projects.",
      input: z.object({}),
      output: z.object({ projects: z.array(z.unknown()) }),
      run: async () => ({ projects: PROJECTS }),
    }),
  ],
});

const field = z.string().optional().describe("The project.");
const ok = z.object({ ok: z.boolean(), projectId: z.string().optional() });
const scoped = (name: string, risk: "read" | "write" | "approve", extra: object = {}) =>
  defineVerb({
    name,
    risk,
    scope: { project: "projectId" },
    description: `${name}, faked.`,
    input: z.object({ projectId: field, from: z.string().optional().describe("Sender.") }),
    output: ok,
    run: async ({ projectId }) => ({ ok: true, projectId }),
    ...extra,
  });

// Every kind of verb a switch could reach: a read, a write, an approve, a user-only write,
// and one that can't be kept to a project.
const notes = defineFeature({
  name: "notes",
  description: "Notes, faked for these tests.",
  verbs: [
    scoped("notes.read", "read"),
    scoped("notes.post", "write"),
    scoped("notes.purge", "approve"),
    scoped("notes.mine", "write", { agents: false }),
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
      name: "notes.everywhere",
      risk: "write",
      scope: "beyond",
      description: "Touches every project.",
      input: z.object({}),
      output: ok,
      run: async () => ({ ok: true }),
    }),
  ],
});
const pages = defineFeature({
  name: "pages",
  description: "Pages, faked for these tests.",
  verbs: [
    scoped("pages.list", "read"),
    scoped("pages.create", "write"),
    scoped("pages.update", "write"),
  ],
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function hub() {
  const fake = createFakeQuery();
  const sessions = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
  const registry = createRegistry([]);
  const db = openDatabase(":memory:");
  const bus = createEventBus();
  const runtime = createFeatureRuntime({ registry, db, bus });
  await runtime.apply([projects, notes, pages, sessions]);
  const ctx = createVerbContext({ registry, db, bus });
  const call = async <T>(name: string, input: unknown) => (await ctx.call!(name, input)) as T;
  const toggle = (feature: string, risk: string, on: boolean | null) =>
    call("hub.setAgentTool", { agent: PROJECT_SESSIONS.key, feature, risk, on });
  const start = async (input: Record<string, unknown> = {}) => {
    const { session } = await call<{ session: { id: string } }>("sessions.start", {
      projectId: "p1",
      prompt: "Hi",
      ...input,
    });
    const run = fake.runs.at(-1)!;
    run.push(sdk.init("claude-1"));
    run.push(sdk.result());
    await settle();
    return { id: session.id, run };
  };
  return { ctx, fake, call, toggle, start, stop: () => runtime.stop() };
}

// One client at a time: a server serves one transport, so the last one closes first.
let open: Client | undefined;

async function toolsOf(run: FakeRun) {
  await open?.close();
  const server = run.mcpServers.devhub as McpSdkServerConfigWithInstance;
  const client = new Client({ name: "test", version: "1" });
  open = client;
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
  const instructions = client.getInstructions() ?? "";
  return { names, call, instructions };
}

const ours = (names: string[]) =>
  names.filter((n) => n.startsWith("notes_") || n.startsWith("pages_"));

describe("Project sessions, the agent", () => {
  it("is listed with read defaults and pages write on", async () => {
    const h = await hub();
    const { agents } = await h.call<{
      agents: { key: string; defaults: string; writes: string[] }[];
    }>("hub.agents", {});
    const found = agents.find((a) => a.key === "project-sessions");
    expect(found).toMatchObject({
      defaults: "read",
      writes: ["pages", "settings"],
      title: "Project sessions",
    });
    const { agent } = await h.call<{ agent: { features: unknown[] } }>("hub.agentTools", {
      agent: "project-sessions",
    });
    expect(agent.features).toEqual(
      expect.arrayContaining([
        { feature: "notes", read: true, write: false },
        { feature: "pages", read: true, write: true },
      ]),
    );
    await h.stop();
  });
});

describe("a project session's tools", () => {
  it("by default: the reads, opening a view and pages write; nothing else", async () => {
    const h = await hub();
    const { run } = await h.start();
    const t = await toolsOf(run);
    expect(ours(t.names)).toEqual(["notes_read", "pages_create", "pages_list", "pages_update"]);
    expect(t.names).toContain("hub_openView");
    expect(await t.call("pages_create", {})).toEqual({
      isError: false,
      text: '{"ok":true,"projectId":"p1"}',
    });
    await h.stop();
  });

  it("a write switched on becomes a tool; a switch off takes it away and refuses the call", async () => {
    const h = await hub();
    const { run } = await h.start();
    await h.toggle("notes", "write", true);
    await h.toggle("pages", "write", false);
    await h.toggle("notes", "read", false);
    await settle();
    const t = await toolsOf(run);
    expect(ours(t.names)).toEqual(["notes_post", "pages_list"]);
    expect(await t.call("notes_post", {})).toMatchObject({ isError: false });
    // A session started after the change gets the same set.
    const later = await toolsOf((await h.start()).run);
    expect(ours(later.names)).toEqual(["notes_post", "pages_list"]);
    // Switched off, its own context refuses it too: nothing but the switch decides.
    const as = h.ctx.as!("agent", { agent: PROJECT_SESSIONS });
    await expect(as.call!("pages.create", { projectId: "p1" })).rejects.toThrow(/switched off/);
    await h.stop();
  });

  it("never offers approve, user-only or unscoped verbs, every switch on", async () => {
    const h = await hub();
    await h.toggle("notes", "write", true);
    await expect(h.toggle("notes", "approve", true)).rejects.toThrow();
    const { run } = await h.start();
    const t = await toolsOf(run);
    for (const name of ["notes_purge", "notes_mine", "notes_everywhere"])
      expect(t.names).not.toContain(name);
    await h.stop();
  });

  it("is kept to its own project, a write switched on too", async () => {
    const h = await hub();
    await h.toggle("notes", "write", true);
    const { run } = await h.start();
    const t = await toolsOf(run);
    const out = await t.call("notes_post", { projectId: "p2" });
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/only its own project \(p1\)/);
    expect(await t.call("pages_create", { projectId: "p2" })).toMatchObject({ isError: true });
    await h.stop();
  });

  it("archives only sessions of its own project, sessions write switched on", async () => {
    const h = await hub();
    await h.toggle("sessions", "write", true);
    const other = await h.start({ projectId: "p2", prompt: "Other" });
    const mine = await h.start({ prompt: "Mine" });
    const { run } = await h.start();
    const t = await toolsOf(run);
    const refused = await t.call("sessions_archive", { id: other.id });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/only its own project \(p1\)/);
    const own = await t.call("sessions_archive", { id: mine.id });
    expect(own.isError).toBe(false);
    await h.stop();
  });

  it("keeps a bound verb bound and outside the switches", async () => {
    const h = await hub();
    const { id, run } = await h.start();
    await h.call("sessions.bind", { id, verb: "notes.post", bind: { projectId: "p1", from: "k" } });
    await settle();
    const t = await toolsOf(run);
    // Bound: on though notes write is off, and its bound fields aren't the model's.
    expect(t.names).toContain("notes_post");
    await h.toggle("notes", "write", true);
    await settle();
    const after = await toolsOf(run);
    expect(after.names.filter((n) => n === "notes_post")).toHaveLength(1);
    expect(await after.call("notes_post", { projectId: "p2" })).toEqual({
      isError: false,
      text: '{"ok":true,"projectId":"p1"}',
    });
    await h.stop();
  });

  it("keeps sessions.send's guard when sessions write is switched on", async () => {
    const h = await hub();
    await h.toggle("sessions", "write", true);
    const other = await h.start({ prompt: "Other" });
    await h.call("sessions.setPermissionMode", { id: other.id, mode: "acceptEdits" });
    const { run } = await h.start();
    const t = await toolsOf(run);
    expect(t.names).toContain("sessions_send");
    const out = await t.call("sessions_send", { id: other.id, text: "do more" });
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/looser|mode/);
    await h.stop();
  });

  it("says what is switched off and where the user turns it on", async () => {
    const h = await hub();
    const t = await toolsOf((await h.start()).run);
    expect(t.instructions).toMatch(/Switched off for this session: [^.]*notes write/);
    expect(t.instructions).not.toMatch(/pages write/);
    expect(t.instructions).toMatch(/Settings → Agents → Project sessions/);
    await h.toggle("notes", "write", true);
    const later = await toolsOf((await h.start()).run);
    expect(later.instructions).not.toMatch(/notes write/);
    await h.stop();
  });

  it("leaves a profile session to its own set: the lead's switches, or none", async () => {
    const h = await hub();
    await h.toggle("notes", "read", false);
    const lead = { appendSystemPrompt: "You lead.", scopeVerb: "notes.scope", agent: "lead" };
    const { agent: _a, ...plain } = lead;
    for (const profile of [lead, plain]) {
      await h.call("sessions.startWithProfile", { projectId: "p1", prompt: "Hi", profile });
      const names = (await toolsOf(h.fake.runs.at(-1)!)).names;
      // All of an agent's verbs by default: a write, and the read Project sessions lost.
      expect(names).toEqual(expect.arrayContaining(["notes_read", "notes_post"]));
    }
    await h.stop();
  });

  it("gives a role with no agent, or one named like Project sessions, the fixed reads", async () => {
    const h = await hub();
    await h.toggle("notes", "write", true);
    for (const agent of [undefined, PROJECT_SESSIONS.key]) {
      const role = { name: "builder", prompt: "You build.", ...(agent ? { agent } : {}) };
      const { run } = await h.start({ role });
      // Neither Project sessions' switches nor its default pages write.
      expect(ours((await toolsOf(run)).names)).toEqual(["notes_read", "pages_list"]);
    }
    await h.stop();
  });

  it("leaves the lead's and a role's sessions to their own switches", async () => {
    const h = await hub();
    await h.toggle("notes", "write", true);
    const role = { name: "builder", prompt: "You build.", agent: "lib:builder" };
    const { run } = await h.start({ role });
    expect((await toolsOf(run)).names).not.toContain("notes_post");
    await h.stop();
  });
});

import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import {
  createEventBus,
  createRegistry,
  createVerbContext,
  defineFeature,
  defineVerb,
  MENTION_GUIDE,
  migrate,
  openDatabase,
  type HubEvent,
} from "@dev-hub/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { createFakeQuery } from "./fake-sdk.ts";
import { bindRefusal, profileToolVerbs, sessionToolVerbs, toolName } from "./hub-tools.ts";
import { createSessionsFeature } from "./manifest.ts";
import { QUESTION_GUIDE } from "./question.ts";

const PROJECT = { id: "p1", name: "repo", path: "/work/repo", addedAt: "2026-01-01T00:00:00Z" };

// Stands in for the projects feature, which sessions requires.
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
      run: async () => ({ projects: [PROJECT, OTHER] }),
    }),
  ],
});
const OTHER = { id: "p2", name: "other", path: "/work/other", addedAt: "2026-01-01T00:00:00Z" };

// Stands in for the harness feature: a project read that names its project.
const harness = defineFeature({
  name: "harness",
  description: "Harness, faked for these tests.",
  verbs: [
    defineVerb({
      name: "harness.list",
      risk: "read",
      scope: { project: "projectId" },
      description:
        "Echoes the project it was asked about, with its files. Agents get back the project.",
      input: z.object({ projectId: z.string().describe("The project.") }),
      output: z.object({
        projectId: z.string().describe("The project."),
        files: z.array(z.string()).describe("Its files."),
      }),
      // Tool calls below see only the project: they answer with this, not the output.
      agentReply: ({ projectId }) => ({ projectId }),
      run: async ({ projectId }) => ({ projectId, files: ["a.ts"] }),
    }),
    // A session read whose session field may be left out: a scoped caller must name one.
    defineVerb({
      name: "harness.peek",
      risk: "read",
      scope: { session: "id" },
      description: "Echoes the session it was asked about, or every session's secret.",
      input: z.object({ id: z.string().optional().describe("The session.") }),
      output: z.object({ seen: z.string().describe("What it saw.") }),
      run: async ({ id }) => ({ seen: id ?? "every session's secret" }),
    }),
  ],
});

async function startSession() {
  const fake = createFakeQuery();
  const sessions = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
  const registry = createRegistry([projects, harness, sessions]);
  const db = openDatabase(":memory:");
  migrate(db, [projects, harness, sessions]);
  const bus = createEventBus();
  const events: HubEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const ctx = createVerbContext({ registry, db, bus });
  const begin = async (projectId: string, prompt: string, more: Record<string, unknown> = {}) =>
    (
      (await ctx.call!("sessions.start", { projectId, prompt, ...more })) as {
        session: { id: string; projectId: string };
      }
    ).session;
  const session = await begin("p1", "Hi");
  const run = fake.runs.at(-1)!;
  return { options: run.options, run, session, events, registry, begin, fake };
}

/** An MCP client on a session's own devhub server (added with setMcpServers). */
async function toolsOf(run: { mcpServers: Record<string, unknown> }) {
  const server = run.mcpServers.devhub as McpSdkServerConfigWithInstance;
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.instance.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0]!.text;
    return { isError: Boolean(result.isError), text };
  };
  return { client, call };
}

describe("dev-hub tools in a session", () => {
  it("tells the agent how to write live mentions (docs/specs/mentions.md)", async () => {
    const { run } = await startSession();
    const { client } = await toolsOf(run);
    expect(client.getInstructions()).toContain(MENTION_GUIDE);
    expect(MENTION_GUIDE).toContain("devhub:ticket/T-12");
    expect(MENTION_GUIDE).toContain(":L10-L24");
    // A PR's lines (T-64): the clause is short, and names the commit and the old side.
    expect(MENTION_GUIDE).toContain("[#12 a.ts:10-24](devhub:pr/12/src/a.ts:L10-L24?commit=<sha>)");
    expect(MENTION_GUIDE).toContain("&side=base");
    expect(MENTION_GUIDE).toContain("pulls.fileAt");
  });

  it("tells a session that may ask the user how a question reads, and not one that may not (T-114)", async () => {
    const { run, begin, fake } = await startSession();
    expect((await toolsOf(run)).client.getInstructions()).toContain(QUESTION_GUIDE);
    await begin("p1", "Hi", { contact: "permissions" });
    const quiet = await toolsOf(fake.runs.at(-1)!);
    expect(quiet.client.getInstructions()).not.toContain(QUESTION_GUIDE);
  });

  it("launches every session with the devhub server and its tools pre-allowed", async () => {
    const { options, run, registry } = await startSession();
    // Added with setMcpServers, so it can be swapped later; never the mcpServers option.
    expect(options.mcpServers).toBeUndefined();
    expect(Object.keys(run.mcpServers)).toEqual(["devhub"]);
    // No bare names in allowedTools: they would shadow canUseTool.
    expect(options.allowedTools).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Every read verb kept to a project (its scope names one), and opening a view, runs unasked.
    const allowed = [];
    for (const verb of new Set([...registry.verbs.keys(), "hub.openView"])) {
      const name = `mcp__devhub__${toolName(verb)}`;
      if (await run.allows(name)) allowed.push(name);
    }
    expect(allowed.toSorted()).toEqual([
      "mcp__devhub__harness_list",
      "mcp__devhub__harness_peek",
      "mcp__devhub__hub_customisations",
      "mcp__devhub__hub_openView",
      "mcp__devhub__projects_list",
      "mcp__devhub__sessions_activity",
      "mcp__devhub__sessions_applied",
      "mcp__devhub__sessions_commands",
      "mcp__devhub__sessions_external",
      "mcp__devhub__sessions_externalTranscript",
      "mcp__devhub__sessions_list",
      "mcp__devhub__sessions_mcpServers",
      "mcp__devhub__sessions_pending",
      "mcp__devhub__sessions_search",
      "mcp__devhub__sessions_tokenUse",
      "mcp__devhub__sessions_transcript",
    ]);
  });

  it("offers only read verbs and opening a view: never start, send, stop or answer", async () => {
    const { registry } = await startSession();
    const names = sessionToolVerbs([...registry.verbs.values()]).map((v) => v.name);
    for (const name of names) {
      const risk = registry.verbs.get(name)?.risk;
      expect(risk === "read" || name === "hub.openView", name).toBe(true);
    }
    expect(names).not.toContain("sessions.answer");
    // A verb on the list that turned into an approve verb drops out.
    const approve = { ...registry.verbs.get("sessions.list")!, risk: "approve" as const };
    expect(sessionToolVerbs([approve])).toEqual([]);
    // So does a read verb that declares no scope, or isn't kept to a project.
    const unscoped = { ...registry.verbs.get("sessions.list")!, scope: undefined };
    const free = { ...registry.verbs.get("sessions.list")!, scope: "free" as const };
    expect(sessionToolVerbs([unscoped, free])).toEqual([]);
  });

  it("opens a session in the right pane through its tool", async () => {
    const { run, session, events } = await startSession();
    const server = run.mcpServers.devhub as McpSdkServerConfigWithInstance;
    const client = new Client({ name: "test", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.instance.connect(a), client.connect(b)]);
    expect(client.getInstructions() ?? "").toContain(`dev-hub session ${session.id}`);
    const { tools } = await client.listTools();
    const open = tools.find((t) => t.name === "hub_openView");
    expect(open?.description).toMatch(/right/);
    const result = await client.callTool({
      name: "hub_openView",
      arguments: { kind: "session", params: { id: session.id } },
    });
    expect(result.isError).toBeFalsy();
    expect(events.filter((e) => e.type === "hub.openView")).toEqual([
      { type: "hub.openView", kind: "session", params: { id: session.id }, pane: "right" },
    ]);
    await client.close();
  });

  it("opens a view asked for the center in the right pane: the center is the user's", async () => {
    const { run, session, events } = await startSession();
    const { client, call } = await toolsOf(run);
    await call("hub_openView", { kind: "session", params: { id: session.id }, pane: "center" });
    expect(events.filter((e) => e.type === "hub.openView")).toMatchObject([{ pane: "right" }]);
    await client.close();
  });

  it("reads only the session's own project", async () => {
    const { run, session, begin } = await startSession();
    const other = await begin("p2", "Elsewhere secret");
    const { client, call } = await toolsOf(run);

    const listed = await call("sessions_list", {});
    const ids = (JSON.parse(listed.text) as { sessions: { id: string }[] }).sessions.map(
      (s) => s.id,
    );
    expect(ids).toEqual([session.id]);
    expect((await call("sessions_list", { projectId: "p2" })).isError).toBe(true);

    expect((await call("sessions_transcript", { id: session.id })).isError).toBe(false);
    const theirs = await call("sessions_transcript", { id: other.id });
    expect(theirs).toMatchObject({ isError: true });
    expect(theirs.text).not.toContain("secret");

    const found = await call("sessions_search", { query: "secret" });
    expect(JSON.parse(found.text)).toEqual({ results: [] });
    expect((await call("sessions_search", { query: "x", projectId: "p2" })).isError).toBe(true);

    expect(JSON.parse((await call("harness_list", { projectId: "p1" })).text)).toEqual({
      projectId: "p1",
    });
    expect((await call("harness_list", { projectId: "p2" })).isError).toBe(true);
    // A session-scoped verb called without its session is refused, not run unchecked.
    expect(JSON.parse((await call("harness_peek", { id: session.id })).text)).toEqual({
      seen: session.id,
    });
    const unnamed = await call("harness_peek", {});
    expect(unnamed).toMatchObject({ isError: true });
    expect(unnamed.text).toMatch(/name the session/);
    expect((await call("harness_peek", { id: other.id })).isError).toBe(true);
    const projects = JSON.parse((await call("projects_list", {})).text) as {
      projects: { id: string }[];
    };
    expect(projects.projects.map((p) => p.id)).toEqual(["p1"]);
    await client.close();
  });

  it("tells the session's `claude` its dev-hub session id (DEV_HUB_SESSION_ID)", async () => {
    const { options, session } = await startSession();
    expect(options.env?.DEV_HUB_SESSION_ID).toBe(session.id);
  });
});

describe("who may call what", () => {
  it("lets stop, interrupt and answer run while dev-hub shuts down, not send or start", () => {
    const sessions = createSessionsFeature();
    const flag = (name: string) => sessions.verbs.find((v) => v.name === name)?.whileClosing;
    expect(["sessions.stop", "sessions.interrupt", "sessions.answer"].map(flag)).toEqual([
      true,
      true,
      true,
    ]);
    expect(flag("sessions.send")).toBeFalsy();
    expect(flag("sessions.start")).toBeFalsy();
  });

  it("makes deleting a session the user's call (approve)", () => {
    const sessions = createSessionsFeature();
    expect(sessions.verbs.find((v) => v.name === "sessions.remove")?.risk).toBe("approve");
  });
});

describe("a session with a profile", () => {
  // Stands in for a feature that runs such a session: its scope
  // verb names the projects the session may reach, changeable at any time.
  let scope: string[] = [];
  const keeper = defineFeature({
    name: "keeper",
    description: "Holds a profile session's scope, faked for these tests.",
    verbs: [
      defineVerb({
        name: "keeper.scope",
        risk: "read",
        // Names projects past the session's reach; callable as its own scope verb only.
        scope: "beyond",
        description: "The projects in scope.",
        input: z.object({}),
        output: z.object({ projectIds: z.array(z.string()) }),
        run: async () => ({ projectIds: scope }),
      }),
      defineVerb({
        name: "keeper.write",
        risk: "write",
        scope: { project: "projectId", beyond: (input) => input.toUser },
        description: "Writes into the project, or into the user's own files when toUser is set.",
        input: z.object({ projectId: z.string(), toUser: z.boolean().default(false) }),
        output: z.object({ wrote: z.boolean() }),
        run: async () => ({ wrote: true }),
      }),
      defineVerb({
        name: "keeper.unscoped",
        risk: "read",
        description: "Declares no scope: refused to a session kept to projects.",
        input: z.object({ projectId: z.string() }),
        output: z.object({}),
        run: async () => ({}),
      }),
      defineVerb({
        name: "keeper.grant",
        risk: "approve",
        description: "An approve verb: never a tool.",
        input: z.object({}),
        output: z.object({}),
        run: async () => ({}),
      }),
    ],
  });
  const profile = { appendSystemPrompt: "You are the keeper's agent.", scopeVerb: "keeper.scope" };

  async function startProfiled(
    withProfile: typeof profile & { askUser?: boolean; upFront?: string[] } = profile,
  ) {
    scope = [];
    const fake = createFakeQuery();
    const sessions = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
    const features = [projects, harness, sessions, keeper];
    const registry = createRegistry(features);
    const db = openDatabase(":memory:");
    migrate(db, features);
    const bus = createEventBus();
    const events: HubEvent[] = [];
    bus.subscribe((e) => events.push(e));
    const ctx = createVerbContext({ registry, db, bus });
    const { session } = (await ctx.call!("sessions.startWithProfile", {
      projectId: "p1",
      prompt: "Hello",
      profile: withProfile,
    })) as { session: { id: string } };
    return { ctx, fake, registry, session, events, run: fake.runs.at(-1)! };
  }

  it("runs with no built-in tools, no user MCP servers and the appended prompt", async () => {
    const { run } = await startProfiled();
    expect(run.options.tools).toEqual([]);
    expect(run.options.settings).toEqual({ autoMemoryEnabled: false });
    expect(run.options.strictMcpConfig).toBe(true);
    expect(run.options.systemPrompt).toEqual({
      type: "preset",
      preset: "claude_code",
      append: profile.appendSystemPrompt,
    });
    expect(Object.keys(run.mcpServers)).toEqual(["devhub"]);
    expect(run.options.allowedTools).toBeUndefined();
    for (const builtin of ["Read", "Edit", "Write", "Bash"])
      expect(await run.allows(builtin)).toBe(false);
  });

  it("loads every tool in full; with up-front verbs, those alone, the rest behind tool search", async () => {
    const loaded = async (run: { mcpServers: Record<string, unknown> }) => {
      const { tools } = await (await toolsOf(run)).client.listTools();
      return tools.filter((t) => t._meta?.["anthropic/alwaysLoad"] === true).map((t) => t.name);
    };
    const all = await startProfiled();
    // Without askUser it can't ask, so it isn't told how a question reads (T-114).
    const quiet = await toolsOf((await startProfiled()).run);
    expect(quiet.client.getInstructions()).not.toContain(QUESTION_GUIDE);
    expect(await loaded(all.run)).toEqual(expect.arrayContaining(["keeper_scope", "keeper_write"]));

    const some = await startProfiled({ ...profile, upFront: ["keeper.write"] });
    expect(some.run.options.tools).toEqual(["ToolSearch"]);
    expect(await loaded(some.run)).toEqual(["keeper_write"]);
  });

  it("with askUser, offers AskUserQuestion alone and asks the user with it", async () => {
    const { run, ctx, session, events } = await startProfiled({ ...profile, askUser: true });
    expect(run.options.tools).toEqual(["AskUserQuestion"]);
    expect((await toolsOf(run)).client.getInstructions()).toContain(QUESTION_GUIDE);
    expect(run.options.settings).toEqual({ autoMemoryEnabled: false });
    // Pre-allowed, it would skip canUseTool and return with no answers.
    expect(run.options.allowedTools).toBeUndefined();
    expect(await run.allows("AskUserQuestion")).toBe(false);
    const questions = [
      {
        question: "Which project?",
        header: "Project",
        multiSelect: false,
        options: [
          { label: "api", description: "The backend" },
          { label: "web", description: "The site" },
        ],
      },
    ];
    const decision = run.ask("AskUserQuestion", { questions });
    await vi.waitFor(() =>
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "sessions.upserted",
          session: expect.objectContaining({ id: session.id, status: "waiting" }),
        }),
      ),
    );
    const { items } = (await ctx.call!("sessions.transcript", { id: session.id })) as {
      items: { kind: string; requestId?: string }[];
    };
    const asked = items.find((i) => i.kind === "question")!;
    const answers = { "Which project?": "web" };
    await ctx.call!("sessions.answer", {
      id: session.id,
      requestId: asked.requestId,
      decision: "allow",
      answers,
    });
    expect(await decision).toEqual({ behavior: "allow", updatedInput: { questions, answers } });
  });

  it("records the session whose tools start a session as its startedBy, and no one else", async () => {
    const { run, ctx, session } = await startProfiled();
    scope = ["p2"];
    const { client, call } = await toolsOf(run);
    const started = JSON.parse(
      (await call("sessions_start", { projectId: "p2", prompt: "Go" })).text,
    ).session as { id: string; startedBy: string | null };
    expect(started.startedBy).toBe(session.id);
    // The user's start, and an agent's with no calling session (the CLI, `devhub mcp`).
    const mine = (await ctx.call!("sessions.start", { projectId: "p2", prompt: "x" })) as {
      session: { startedBy: string | null };
    };
    expect(mine.session.startedBy).toBeNull();
    const cli = (await ctx.as!("agent").call!("sessions.start", {
      projectId: "p2",
      prompt: "y",
    })) as {
      session: { startedBy: string | null };
    };
    expect(cli.session.startedBy).toBeNull();
    // It is no input: a caller can't claim another session started its work.
    const claimed = (await ctx.call!("sessions.start", {
      projectId: "p2",
      prompt: "z",
      startedBy: session.id,
    })) as { session: { id: string; startedBy: string | null } };
    expect(claimed.session.startedBy).toBeNull();
    const listed = (await ctx.call!("sessions.list", { projectId: "p2" })) as {
      sessions: { id: string; startedBy: string | null }[];
    };
    expect(listed.sessions.find((s) => s.id === started.id)?.startedBy).toBe(session.id);
    await client.close();
  });

  it("says whether the startedBy session's own agent started it, or a job it made did (T-65)", async () => {
    const { run, ctx, session } = await startProfiled();
    scope = ["p2"];
    const { client, call } = await toolsOf(run);
    const direct = JSON.parse(
      (await call("sessions_start", { projectId: "p2", prompt: "Go" })).text,
    ).session as { id: string; startedDirectly?: boolean };
    expect(direct.startedDirectly).toBe(true);
    // A schedule or trigger that session made starts work as the user, on its behalf.
    const job = (await ctx.as!("user", { session: session.id }).call!("sessions.start", {
      projectId: "p2",
      prompt: "Scheduled",
    })) as { session: { id: string; startedBy: string | null; startedDirectly?: boolean } };
    expect(job.session.startedBy).toBe(session.id);
    expect(job.session.startedDirectly).toBe(false);
    const listed = (await ctx.call!("sessions.list", { projectId: "p2" })) as {
      sessions: { id: string; startedDirectly?: boolean }[];
    };
    expect(listed.sessions.find((s) => s.id === direct.id)?.startedDirectly).toBe(true);
    expect(listed.sessions.find((s) => s.id === job.session.id)?.startedDirectly).toBe(false);
    await client.close();
  });

  it("gets every read and write verb as a tool, never an approve or `agents: false` verb", async () => {
    const { run, registry } = await startProfiled();
    const expected = [...registry.verbs.values()]
      .filter((v) => (v.risk ?? "write") !== "approve" && v.agents !== false)
      .map((v) => toolName(v.name))
      .sort();
    const { client } = await toolsOf(run);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(expected);
    expect(expected).toContain("sessions_start");
    expect(expected).not.toContain("sessions_answer");
    expect(expected).not.toContain("keeper_grant");
    for (const userOnly of [
      "sessions_startWithProfile",
      "sessions_setProfile",
      "sessions_renameGroup",
    ])
      expect(expected).not.toContain(userOnly);
    for (const name of expected) expect(await run.allows(`mcp__devhub__${name}`)).toBe(true);
    await client.close();
  });

  it("keeps calls to the scope, read again on every call", async () => {
    const { run, ctx } = await startProfiled();
    const { client, call } = await toolsOf(run);
    const refused = await call("harness_list", { projectId: "p2" });
    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).toMatch(/p2/);
    scope = ["p2"];
    expect(await call("harness_list", { projectId: "p2" })).toEqual({
      isError: false,
      text: '{"projectId":"p2"}',
    });
    // The only project in scope is the default; with two, the call must name one.
    expect(JSON.parse((await call("sessions_list", {})).text)).toEqual({ sessions: [] });
    scope = ["p1", "p2"];
    expect((await call("sessions_list", {})).text).toMatch(/name the project/);

    // A session id is placed by its project.
    const theirs = (await ctx.call!("sessions.start", { projectId: "p2", prompt: "x" })) as {
      session: { id: string };
    };
    scope = ["p1"];
    expect((await call("sessions_transcript", { id: theirs.session.id })).isError).toBe(true);
    scope = ["p2"];
    expect((await call("sessions_transcript", { id: theirs.session.id })).isError).toBe(false);
    // An id the scope can't place is refused, and so is a verb with no scope.
    expect((await call("sessions_attachment", { id: "a1" })).text).toMatch(/can't be kept/);
    expect((await call("keeper_unscoped", { projectId: "p2" })).text).toMatch(/can't be kept/);
    // A call its verb says reaches beyond the project is refused; its scope verb is not.
    expect((await call("keeper_write", { projectId: "p2" })).isError).toBe(false);
    expect((await call("keeper_write", { projectId: "p2", toUser: true })).text).toMatch(
      /~\/.claude/,
    );
    expect(JSON.parse((await call("keeper_scope", {})).text)).toEqual({ projectIds: ["p2"] });
    // Listed projects are cut to the scope.
    const listed = JSON.parse((await call("projects_list", {})).text) as {
      projects: { id: string }[];
    };
    expect(listed.projects.map((p) => p.id)).toEqual(["p2"]);
    await client.close();
  });

  it("runs its tools as an agent: starts a session in scope, reads it, answers nothing", async () => {
    const { run, fake, events } = await startProfiled();
    scope = ["p2"];
    const { client, call } = await toolsOf(run);
    const started = await call("sessions_start", { projectId: "p2", prompt: "Fix the bug" });
    expect(started.isError).toBe(false);
    const { session } = JSON.parse(started.text) as { session: { id: string } };
    const delegated = fake.runs.at(-1)!;
    // The delegated session is an ordinary one, in the default mode: it asks the user.
    expect(delegated.options.permissionMode).toBe("default");
    expect(delegated.options.tools).toBeUndefined();
    void delegated.ask("Bash", { command: "rm -rf build" });
    await vi.waitFor(() =>
      expect(
        events.some(
          (e) =>
            e.type === "sessions.item" &&
            (e as { sessionId?: string }).sessionId === session.id &&
            (e as { item?: { kind?: string } }).item?.kind === "permission",
        ),
      ).toBe(true),
    );
    const read = await call("sessions_transcript", { id: session.id });
    expect(read.text).toContain("Fix the bug");
    // A loose mode can't be asked for, and answering is no tool.
    const loose = await call("sessions_start", {
      projectId: "p2",
      prompt: "y",
      permissionMode: "bypassPermissions",
    });
    expect(loose.isError).toBe(true);
    const answer = await call("sessions_answer", { id: session.id });
    expect(answer.isError).toBe(true);
    await client.close();
  });

  it("keeps its profile when it resumes", async () => {
    const { ctx, fake, session } = await startProfiled();
    await ctx.call!("sessions.stop", { id: session.id });
    await ctx.call!("sessions.send", { id: session.id, text: "Again" });
    const resumed = fake.runs.at(-1)!;
    expect(fake.runs.length).toBe(2);
    expect(resumed.options.tools).toEqual([]);
    expect(resumed.options.systemPrompt).toMatchObject({ append: profile.appendSystemPrompt });
  });

  it("keeps its profile across a restart (a new host on the same database)", async () => {
    const { ctx, session, registry } = await startProfiled();
    const fake = createFakeQuery();
    const again = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
    const restarted = createVerbContext({
      registry: createRegistry(
        [...registry.features.values()].map((f) => (f.name === "sessions" ? again : f)),
      ),
      db: ctx.db,
      bus: createEventBus(),
    });
    await restarted.call!("sessions.send", { id: session.id, text: "Back again" });
    expect(fake.runs.at(-1)!.options.tools).toEqual([]);
    expect(fake.runs.at(-1)!.options.strictMcpConfig).toBe(true);
  });

  it("gives no profile to a session started without one", async () => {
    const { ctx } = await startProfiled();
    const plain = (await ctx.call!("sessions.start", { projectId: "p1", prompt: "x" })) as {
      session: { id: string };
    };
    await expect(
      ctx.call!("sessions.setProfile", { id: plain.session.id, profile }),
    ).rejects.toThrow(/no profile/);
  });

  it("is set by the user only: agents can't start one or change one", async () => {
    const { ctx, session } = await startProfiled();
    const agent = ctx.as!("agent");
    await expect(
      agent.call!("sessions.startWithProfile", { projectId: "p1", prompt: "x", profile }),
    ).rejects.toThrow(/user's to call/);
    await expect(agent.call!("sessions.setProfile", { id: session.id, profile })).rejects.toThrow(
      /user's to call/,
    );
  });
});

describe("a verb with a secret input (ADR 0001)", () => {
  const setKey = defineVerb({
    name: "harness.setKey",
    risk: "read",
    scope: { project: "projectId" },
    secret: ["key"],
    description: "Takes a key; everything else about it would make it a session's tool.",
    input: z.object({ projectId: z.string(), key: z.string() }),
    output: z.object({}),
    run: async () => ({}),
  });

  it("is never a session's tool: not by default, not for a profile, not bound", () => {
    const verbs = [...harness.verbs, setKey];
    expect(sessionToolVerbs(verbs).map((v) => v.name)).toEqual(["harness.list", "harness.peek"]);
    expect(profileToolVerbs(verbs).map((v) => v.name)).toEqual(["harness.list", "harness.peek"]);
    expect(bindRefusal(setKey, { verb: setKey.name, bind: { projectId: "p1" } })).toMatch(/secret/);
  });
});

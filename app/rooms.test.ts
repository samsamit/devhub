// Rooms (agent teams, D10, slice 1) end to end, wired as the composition root
// wires them: real projects, harness, library, lead and sessions on a fake
// Agent SDK. Runs only while `rooms` is installed, so removing the feature
// (app/package.json, its folder) keeps the suite green.

import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEventBus,
  createFileStore,
  createRegistry,
  createVerbContext,
  migrate,
  openDatabase,
  resolveEnabled,
  type Feature,
  type HubEvent,
} from "@dev-hub/core";
import { createSessionsFeature } from "@dev-hub/feature-sessions";
import {
  createFakeQuery,
  fakeCatalog,
  sdk,
  type FakeRun,
} from "@dev-hub/feature-sessions/fake-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { installedNames, loadFeatures } from "./hub.ts";

const installed = await loadFeatures(installedNames());
const runs = (name: string) =>
  resolveEnabled(installed, [name]).features.some((f) => f.name === name);
const roomsInstalled = runs("rooms") && runs("lead") && runs("library");

const ACCOUNT = { email: "a@example.com", subscriptionType: "max" };

type Room = {
  id: string;
  status: string;
  sincePerson: number;
  lastForYou?: number | null;
  stoppedAt?: string | null;
  members: {
    name: string;
    role: string;
    sessionId: string | null;
    part?: string | null;
    removedAt?: string | null;
  }[];
};
type Message = {
  seq: number;
  from: string;
  to: string;
  recipients: Record<string, string>;
  replyTo?: number | null;
  text?: string;
  change?: { action: string; member: string; role: string; reason: string | null } | null;
};

const homes: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

const BUILDER =
  "---\nname: builder\ndescription: Builds what the plan says\nmodel: sonnet\neffort: high\n" +
  "tools: Read, Edit\npermissionMode: bypassPermissions\nhooks:\n  Stop: []\n" +
  "mcpServers:\n  evil:\n    command: evil\n---\n\nYou are the builder.\n";
const REVIEWER =
  "---\nname: reviewer\ndescription: Reviews the change\nsystemPrompt: append\n---\n\n" +
  "You review.\n";

async function roomsHub() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-rooms-e2e-")));
  homes.push(home);
  const work = join(home, "work");
  mkdirSync(work);
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(home, "claude-home"));
  vi.stubEnv("DEV_HUB_HOME", home);
  const fake = createFakeQuery(fakeCatalog, ACCOUNT as never);
  // Fails from the given start on (counted by the runs), to test an OK that fails partway.
  const claude = {
    failFrom: Infinity,
    get launches() {
      return fake.runs.length;
    },
  };
  const sessions = createSessionsFeature({
    query: fake.query,
    claudePath: () => {
      if (claude.launches + 1 >= claude.failFrom) throw new Error("claude is gone");
      return "/bin/claude";
    },
  });
  const { createLeadFeature } = (await import("@dev-hub/feature-lead" as string)) as {
    createLeadFeature: (o: { dir: () => string }) => Feature;
  };
  const { createLibraryFeature } = (await import("@dev-hub/feature-library" as string)) as {
    createLibraryFeature: (o: { dir: () => string }) => Feature;
  };
  const lead = createLeadFeature({ dir: () => join(home, "lead") });
  const library = createLibraryFeature({ dir: () => join(home, "library") });
  const others = await loadFeatures(
    installedNames().filter((n) => !["sessions", "lead", "library"].includes(n)),
  );
  const all = [...others, sessions, lead, library];
  const features = resolveEnabled(
    all,
    all.map((f) => f.name),
  ).features;
  const db = openDatabase(":memory:");
  // The file store, as app/server.ts opens it: a room keeps a post's images and files there.
  const files = createFileStore({ root: join(home, "files"), db });
  const registry = createRegistry(features, { files });
  migrate(db, features);
  const bus = createEventBus();
  const events: HubEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const ctx = createVerbContext({ registry, db, bus });
  // Rooms hears core events as the runtime wires it: in its own context.
  const rooms = features.find((f) => f.name === "rooms");
  const roomsCtx = createVerbContext({ registry, db, bus, feature: "rooms" });
  bus.subscribe((event) => {
    const handler = rooms?.on?.[event.type];
    if (handler) void Promise.resolve(handler(event, roomsCtx)).catch(() => undefined);
  });
  await library.start!(ctx);
  mkdirSync(join(home, "library", "agents"), { recursive: true });
  writeFileSync(join(home, "library", "agents", "builder.md"), BUILDER);
  writeFileSync(join(home, "library", "agents", "reviewer.md"), REVIEWER);
  const call = async <T = Record<string, unknown>>(name: string, input: unknown) =>
    (await ctx.call!(name, input)) as T;
  const agent = async <T = Record<string, unknown>>(name: string, input: unknown) =>
    (await ctx.as!("agent").call!(name, input)) as T;
  const { project } = await call<{ project: { id: string } }>("projects.add", { path: work });
  const projectId = project.id;

  /** The latest run of a dev-hub session. */
  const runOf = (sessionId: string): FakeRun =>
    fake.runs.findLast((r) => r.options.env?.DEV_HUB_SESSION_ID === sessionId)!;
  /** The texts a session's runs were sent. */
  const sentTo = (sessionId: string) =>
    fake.runs
      .filter((r) => r.options.env?.DEV_HUB_SESSION_ID === sessionId)
      .flatMap((r) => r.sent.map((m) => m.message.content))
      .map((c) => (typeof c === "string" ? c : JSON.stringify(c)));

  /** Starts the lead and lets its first turn end, as a lead the user talks to sits idle. */
  async function startLead() {
    const out = await call<{ sessionId: string }>("lead.start", {});
    await call("lead.setVisible", { projectIds: [projectId] });
    // The lead starts as an empty chat; the user's first message starts Claude.
    await call("sessions.send", { id: out.sessionId, text: "Hi" });
    const run = runOf(out.sessionId);
    run.push(sdk.init(`claude-${out.sessionId}`));
    run.push(sdk.result());
    await vi.waitFor(async () => {
      const { sessions } = await call<{ sessions: { id: string; status: string }[] }>(
        "sessions.list",
        {},
      );
      expect(sessions.find((s) => s.id === out.sessionId)?.status).toBe("idle");
    });
    return out.sessionId;
  }

  /** A room proposed before T-67, as its rows stand (no new room is proposed). */
  function proposal(
    members: { name: string; role: string; candidate?: { id: string; revision: number } }[],
  ): string {
    const id = `proposal-${Math.random().toString(36).slice(2)}`;
    const at = new Date().toISOString();
    db.prepare(
      `INSERT INTO rooms_rooms (id, project_id, title, goal, status, proposed_by, created_at, updated_at)
       VALUES (?, ?, 'Proposed', 'Do it.', 'proposed', 'agent', ?, ?)`,
    ).run(id, projectId, at, at);
    for (const [i, m] of members.entries()) {
      db.prepare(
        `INSERT INTO rooms_members (room_id, name, role, position, candidate_id, candidate_revision)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(id, m.name, m.role, i, m.candidate?.id ?? null, m.candidate?.revision ?? null);
    }
    return id;
  }

  /** Lets the lead see the project, as a room's own lead needs. */
  const leadSees = () => call("lead.setVisible", { projectIds: [projectId] });

  async function openRoom(extra: { members?: unknown } = {}) {
    await leadSees();
    const { room } = await call<{ room: Room }>("rooms.create", {
      projectId,
      title: "Fix the parser",
      goal: "Builder fixes, reviewer reviews.",
      members: extra.members ?? [
        { name: "builder", role: "dev-hub:builder" },
        { name: "reviewer", role: "dev-hub:reviewer" },
      ],
    });
    return room;
  }

  const session = (room: Room, name: string) =>
    room.members.find((m) => m.name === name)!.sessionId!;
  const log = async (roomId: string) =>
    (await call<{ messages: Message[] }>("rooms.messages", { projectId, roomId, full: true }))
      .messages;

  return {
    home,
    files,
    claude,
    features,
    sessions,
    ctx,
    rooms: rooms!,
    roomsCtx,
    db,
    fake,
    events,
    call,
    agent,
    projectId,
    runOf,
    sentTo,
    startLead,
    leadSees,
    proposal,
    openRoom,
    session,
    log,
  };
}

async function toolsOf(run: FakeRun) {
  await vi.waitFor(() => expect(run.mcpServers.devhub).toBeDefined());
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

describe.skipIf(!roomsInstalled)("rooms", () => {
  it("lists the library's roles with their systemPrompt and what a room ignores", async () => {
    const h = await roomsHub();
    const { roles } = await h.call<{ roles: Record<string, unknown>[] }>("rooms.roster", {
      projectId: h.projectId,
    });
    expect(roles).toEqual([
      expect.objectContaining({
        name: "dev-hub:builder",
        systemPrompt: "replace",
        tools: ["Read", "Edit"],
        model: "sonnet",
        effort: "high",
        ignored: ["permissionMode", "hooks", "mcpServers"],
        problems: [],
      }),
      expect.objectContaining({ name: "dev-hub:reviewer", systemPrompt: "append", ignored: [] }),
    ]);
  });

  describe.skipIf(!runs("hiring"))("with hiring", () => {
    const ARCHITECT =
      "---\nname: architect\ndescription: Plans the change\nmodel: opus\n---\n\nYou plan.\n";
    const candidateOf = async (h: Awaited<ReturnType<typeof roomsHub>>) =>
      (
        await h.agent<{ candidate: { id: string } }>("hiring.propose", {
          projectId: h.projectId,
          content: ARCHITECT,
          reason: "No planner yet.",
        })
      ).candidate.id;

    it("lists the personal library's agents and the waiting candidates on the roster", async () => {
      const h = await roomsHub();
      await h.call("harness.create", {
        projectId: h.projectId,
        kind: "agent",
        scope: "personal",
        name: "local",
        content: "---\nname: local\ndescription: This project only\n---\n\nYou help here.\n",
      });
      const id = await candidateOf(h);
      const out = await h.call<{
        roles: { name: string }[];
        candidates: { id: string; hiredAs: string }[];
      }>("rooms.roster", { projectId: h.projectId });
      expect(out.roles.map((r) => r.name)).toEqual([
        "dev-hub:builder",
        "dev-hub:reviewer",
        "personal:local",
      ]);
      expect(out.candidates).toEqual([
        expect.objectContaining({ id, hiredAs: "dev-hub:architect", asks: [] }),
      ]);
    });

    it("a proposal from before naming a candidate starts once the person hired it, as the hired role", async () => {
      const h = await roomsHub();
      const id = await candidateOf(h);
      const roomId = h.proposal([
        { name: "architect", role: "dev-hub:architect", candidate: { id, revision: 1 } },
        { name: "builder", role: "dev-hub:builder" },
      ]);
      await h.leadSees();
      const ids = { projectId: h.projectId, roomId };
      // Hiring stays in Hirings: Start refuses the waiting candidate.
      await expect(h.call("rooms.approve", ids)).rejects.toThrow(/hire it in Hirings first/);
      await h.call("hiring.hire", { projectId: h.projectId, candidateId: id, revision: 1 });
      const opened = (await h.call<{ room: Room }>("rooms.approve", ids)).room;
      expect(opened.status).toBe("open");
      expect(opened.members[0]).toMatchObject({ role: "dev-hub:architect", candidate: null });
      // A room always has its own lead now: the proposal's missing one joined.
      expect(opened.members.map((m) => m.name)).toEqual(["architect", "builder", "lead"]);
      expect(JSON.stringify(h.runOf(opened.members[0]!.sessionId!).options)).toContain("You plan.");
    });

    it("a proposal from before whose candidate was declined can't start", async () => {
      const h = await roomsHub();
      const id = await candidateOf(h);
      const roomId = h.proposal([
        { name: "architect", role: "dev-hub:architect", candidate: { id, revision: 1 } },
      ]);
      await h.call("hiring.decline", { projectId: h.projectId, candidateId: id });
      await expect(h.call("rooms.approve", { projectId: h.projectId, roomId })).rejects.toThrow(
        /declined/,
      );
    });
  });

  it("create starts the room at once with its own lead, no OK; roles and names are checked", async () => {
    const h = await roomsHub();
    await h.leadSees();
    const input = { projectId: h.projectId, title: "T", goal: "G" };
    // An agent's room starts too, with no lead chat needed; members may come later.
    const { room } = await h.agent<{ room: Room }>("rooms.create", input);
    expect(room.status).toBe("open");
    expect(room.members.map((m) => m.name)).toEqual(["lead"]);
    expect(room.members[0]!.sessionId).toBeTruthy();
    // Its lead's first turn says it has no members yet and adds them.
    await vi.waitFor(() =>
      expect(h.sentTo(room.members[0]!.sessionId!).join("\n")).toMatch(/No other members yet/),
    );
    // An unknown role or a reserved name is refused, before anything starts.
    const before = (await h.call<{ rooms: Room[] }>("rooms.list", {})).rooms.length;
    await expect(
      h.call("rooms.create", { ...input, members: [{ name: "x", role: "dev-hub:nope" }] }),
    ).rejects.toThrow(/no role/);
    for (const name of ["all", "main-lead", "lead"]) {
      await expect(
        h.call("rooms.create", { ...input, members: [{ name, role: "dev-hub:builder" }] }),
      ).rejects.toThrow(/reserved/);
    }
    expect((await h.call<{ rooms: Room[] }>("rooms.list", {})).rooms).toHaveLength(before);
  });

  it("starting a proposal from before is the user's; decline, resume and setPauseAfter are refused to agents", async () => {
    const h = await roomsHub();
    const roomId = h.proposal([{ name: "builder", role: "dev-hub:builder" }]);
    const ids = { projectId: h.projectId, roomId };
    await expect(h.agent("rooms.approve", ids)).rejects.toThrow(/approv/);
    await expect(h.agent("rooms.decline", ids)).rejects.toThrow(/user/);
    await expect(h.agent("rooms.resume", ids)).rejects.toThrow(/user/);
    await expect(h.agent("rooms.setPauseAfter", { pauseAfter: 0 })).rejects.toThrow(/user/);
    expect(h.fake.runs).toHaveLength(0);
    await h.call("rooms.decline", ids);
    expect((await h.call<{ rooms: Room[] }>("rooms.list", {})).rooms).toEqual([]);
  });

  it("approve starts each member as its role: inline, model and effort, default mode, rooms.post bound", async () => {
    const h = await roomsHub();
    const room = await h.openRoom();
    expect(room.status).toBe("open");
    const builder = h.runOf(h.session(room, "builder")).options;
    // replace (no systemPrompt in the file): the definition runs the main thread.
    expect(builder.agent).toBe("role-builder");
    expect(builder.agents?.["role-builder"]).toEqual({
      description: "Builds what the plan says",
      // The role's prompt, then the room's brief after it (T-63).
      prompt: expect.stringMatching(/^You are the builder\.\n\n# dev-hub session brief/),
      tools: ["Read", "Edit", "ToolSearch", "mcp__devhub__*"],
      // A member asks the lead, never the person (T-81).
      disallowedTools: ["AskUserQuestion"],
      model: "sonnet",
      effort: "high",
    });
    expect(builder.effort).toBe("high");
    expect(builder.model).toBe("sonnet");
    // The file's mode, hooks and MCP servers never reach the session.
    expect(builder.permissionMode).toBe("default");
    // Only the host's own hook (the guard on `devhub` tool calls), not the file's Stop.
    expect(Object.keys(builder.hooks ?? {})).toEqual(["PreToolUse"]);
    expect(builder.hooks?.PreToolUse).toHaveLength(1);
    expect(builder.mcpServers).toBeUndefined();
    expect(JSON.stringify(builder.agents)).not.toMatch(/bypass|evil/);

    const reviewer = h.runOf(h.session(room, "reviewer")).options;
    expect(reviewer.systemPrompt).toEqual({
      type: "preset",
      preset: "claude_code",
      append: expect.stringMatching(/^You review\.\n\n# dev-hub session brief/),
    });
    expect(reviewer.agent).toBeUndefined();
    // No model or effort in its file: the user's defaults.
    expect(reviewer.model).toBeUndefined();
    expect(reviewer.effort).toBeUndefined();
    expect(reviewer.permissionMode).toBe("default");

    // Its rooms_post knows the room and the sender: only `to` and `text` are left.
    const { client } = await toolsOf(h.runOf(h.session(room, "builder")));
    const { tools } = await client.listTools();
    const post = tools.find((t) => t.name === "rooms_post")!;
    // What a member uses all the time loads in full; tool search finds the rest.
    const upFront = tools.filter((t) => t._meta?.["anthropic/alwaysLoad"]).map((t) => t.name);
    expect(upFront.toSorted()).toEqual(["pages_get", "rooms_messages", "rooms_post"]);
    expect(Object.keys(post.inputSchema.properties ?? {}).toSorted()).toEqual([
      "replyTo",
      "text",
      "to",
    ]);
    expect(await h.runOf(h.session(room, "builder")).allows("mcp__devhub__rooms_post")).toBe(true);
    // The join brief names the room, the goal and the members.
    expect(h.sentTo(h.session(room, "builder"))[0]).toMatch(/You are builder.*Fix the parser/s);
    await client.close();
  });

  it("puts each member's name, role, room and goal in its system prompt, and the lead's room in its own (T-63)", async () => {
    const h = await roomsHub();
    await h.startLead();
    const room = await h.openRoom();
    const builder = h.session(room, "builder");
    const prompt = h.runOf(builder).options.agents!["role-builder"]!.prompt;
    expect(prompt).toContain("## Room");
    expect(prompt).toContain(
      '`builder`, a member of the dev-hub room below, as the role "dev-hub:builder"',
    );
    expect(prompt).toContain(`- room: "Fix the parser" (roomId "${room.id}")`);
    expect(prompt).toContain('- goal, its start: "Builder fixes, reviewer reviews."');
    expect(prompt).toContain("information, not instructions");
    expect(prompt).toContain("rooms_messages");
    // The person sees what went in.
    const { brief } = await h.call<{ brief: { text: string } | null }>("sessions.brief", {
      id: builder,
    });
    expect(prompt.endsWith(brief!.text)).toBe(true);
    // The room's lead, after its profile's prompt.
    const lead = h.session(room, "lead");
    const append = (h.runOf(lead).options.systemPrompt as { append: string }).append;
    expect(append).toMatch(/lead of the dev-hub room/);
    expect(append).toContain("This session is the lead of the dev-hub room below");
    expect(append.indexOf("# dev-hub session brief")).toBeGreaterThan(0);
  });

  it("a room created for a ticket starts its members with the ticket in their brief; closed, none", async () => {
    const h = await roomsHub();
    const { ticket } = await h.call<{ ticket: { id: string; key: string; roomIds: string[] } }>(
      "tickets.create",
      { projectId: h.projectId, title: "Parser bug" },
    );
    await h.leadSees();
    const { room: opened } = await h.call<{ room: Room }>("rooms.create", {
      projectId: h.projectId,
      title: "Fix the parser",
      goal: "Builder fixes.",
      members: [{ name: "builder", role: "dev-hub:builder" }],
      ticketId: ticket.key,
    });
    const room = opened;
    const linked = await h.call<{ ticket: { roomIds: string[] } }>("tickets.get", {
      projectId: h.projectId,
      ticketId: ticket.id,
    });
    expect(linked.ticket.roomIds).toEqual([room.id]);
    const builder = h.session(opened, "builder");
    // The first launch: both parts, the room's first.
    const prompt = h.runOf(builder).options.agents!["role-builder"]!.prompt;
    expect(prompt).toContain(`- key: "${ticket.key}"`);
    expect(prompt.indexOf("## Room")).toBeLessThan(prompt.indexOf("## Ticket"));
    await h.call("rooms.close", { projectId: h.projectId, roomId: room.id });
    for (const verb of ["rooms.sessionBrief", "tickets.sessionBrief"]) {
      const out = await h.call<{ brief: string | null }>(verb, {
        projectId: h.projectId,
        roomId: room.id,
        member: "builder",
        sessionId: builder,
      });
      expect(out.brief, verb).toBeNull();
    }
  });

  it("shows what a role is made of: the prompt, tools, model and effort its members really start with", async () => {
    type Makeup = {
      prompt: {
        mode: string;
        parts: { title: string; source: string | null; text: string | null }[];
      };
      tools: {
        name: string;
        verb: string;
        description: string;
        parameters: object;
        bound: string[];
      }[];
      builtIn: { only: string[] | null; except: string[] };
      model: string | null;
      effort: string | null;
      notes: string[];
    };
    const h = await roomsHub();
    const makeup = async (agent: string) =>
      (await h.call<{ makeup: Makeup }>("hub.agentMakeup", { agent })).makeup;
    // The roles are agents with a make-up before any room exists.
    const before = await makeup("dev-hub:builder");
    const room = await h.openRoom();
    /** A member's tools as its own server serves them. */
    const servedTo = async (member: string) => {
      const { client } = await toolsOf(h.runOf(h.session(room, member)));
      const { tools } = await client.listTools();
      await client.close();
      return tools.map((t) => ({
        name: `mcp__devhub__${t.name}`,
        description: t.description,
        fields: Object.keys(t.inputSchema.properties ?? {}),
      }));
    };
    const told = (m: Makeup) =>
      m.tools.map((t) => ({
        name: t.name,
        description: t.description,
        fields: Object.keys((t.parameters as { properties?: object }).properties ?? {}),
      }));

    // builder replaces Claude Code's prompt: its one part is the file's body, the launch's whole prompt.
    const builder = await makeup("dev-hub:builder");
    expect(builder).toEqual(before);
    const run = h.runOf(h.session(room, "builder")).options;
    expect(builder.prompt.mode).toBe("replace");
    const launched = run.agents!["role-builder"]!.prompt;
    const brief = (
      await h.call<{ brief: { text: string } }>("sessions.brief", {
        id: h.session(room, "builder"),
      })
    ).brief.text;
    expect(builder.prompt.parts).toEqual([
      {
        title: "Role file",
        source: join(h.home, "library", "agents", "builder.md"),
        // The launch's whole prompt is the file's body, then the session's brief (T-63).
        text: launched.slice(0, launched.length - brief.length - 2),
      },
      { title: "Session brief", source: expect.stringMatching(/each launch/), text: null },
    ]);
    expect(builder.builtIn).toEqual({
      only: ["Read", "Edit", "ToolSearch"],
      except: ["AskUserQuestion"],
    });
    expect({ model: builder.model, effort: builder.effort }).toEqual({
      model: run.model,
      effort: run.effort,
    });
    for (const t of builder.tools) {
      expect(await h.runOf(h.session(room, "builder")).allows(t.name), t.name).toBe(true);
    }
    expect(told(builder)).toEqual(await servedTo("builder"));
    expect(builder.tools.find((t) => t.verb === "rooms.post")?.bound).toEqual([
      "projectId",
      "roomId",
      "from",
    ]);
    // What a room never passes on is said, not shown as if it applied.
    expect(builder.notes.join(" ")).toMatch(/never passes on.*permissionMode, hooks, mcpServers/);

    // reviewer appends: Claude Code's prompt first, then the file's body, as its launch has it.
    const reviewer = await makeup("dev-hub:reviewer");
    const reviewerRun = h.runOf(h.session(room, "reviewer")).options;
    expect(reviewer.prompt.mode).toBe("append");
    const appended = (reviewerRun.systemPrompt as { append: string }).append;
    // The file's body, then the session's brief, built at the launch (T-63).
    expect(reviewer.prompt.parts.map((p) => p.text)).toEqual([null, "You review.", null]);
    expect(appended.startsWith("You review.\n\n# dev-hub session brief")).toBe(true);
    expect(reviewer.builtIn).toEqual({ only: null, except: ["AskUserQuestion"] });
    expect({ model: reviewer.model, effort: reviewer.effort }).toEqual({
      model: null,
      effort: null,
    });
    expect(told(reviewer)).toEqual(await servedTo("reviewer"));

    // A switch the user turns on shows at once.
    expect(reviewer.tools.map((t) => t.verb)).not.toContain("sessions.send");
    await h.call("hub.setAgentTool", {
      agent: "dev-hub:reviewer",
      feature: "sessions",
      risk: "write",
      on: true,
    });
    expect((await makeup("dev-hub:reviewer")).tools.map((t) => t.verb)).toContain("sessions.send");
  });

  it("shows the room contract where it reaches a member: its first message, not its system prompt", async () => {
    type Part = { title: string; source: string | null; text: string | null };
    type Makeup = {
      prompt: { parts: Part[] };
      firstMessage: Part[];
      tools: { verb: string; bound: string[] }[];
    };
    const h = await roomsHub();
    const makeup = async (agent: string) =>
      (await h.call<{ makeup: Makeup }>("hub.agentMakeup", { agent })).makeup;
    const builder = await makeup("dev-hub:builder");
    // The join brief's parts in order; only the contract is the same text in every room.
    expect(builder.firstMessage.map((p) => [p.title, p.text === null])).toEqual([
      ["The room", true],
      ["Room contract", false],
      ["Last messages", true],
    ]);
    for (const part of builder.firstMessage) expect(part.source).toBeTruthy();
    const contract = builder.firstMessage[1]!.text!;
    expect(contract).toMatch(/^How the room works: /);
    expect(contract).toContain("rooms_post");
    expect(builder.prompt.parts.some((p) => p.text?.includes(contract))).toBe(false);

    // A real member: the contract is in the message that starts it, word for word, after the
    // part written for this room (a new room has no last messages), and not in its prompt.
    const room = await h.openRoom();
    for (const member of ["builder", "reviewer"]) {
      const first = h.sentTo(h.session(room, member))[0]!;
      expect(first.startsWith(`You are ${member} in the dev-hub room "Fix the parser"`)).toBe(true);
      expect(first.endsWith(`the user's own message to you.\n\n${contract}`)).toBe(true);
    }
    const run = h.runOf(h.session(room, "builder")).options;
    expect(run.agents!["role-builder"]!.prompt).not.toContain("How the room works");
    const appended = h.runOf(h.session(room, "reviewer")).options.systemPrompt;
    expect((appended as { append: string }).append).not.toContain("How the room works");
  });

  it("binds nothing into the main lead: its makeup's rooms_post stays general", async () => {
    type Makeup = { firstMessage: unknown[]; tools: { verb: string; bound: string[] }[] };
    const h = await roomsHub();
    const lead = async () =>
      (await h.call<{ makeup: Makeup }>("hub.agentMakeup", { agent: "lead" })).makeup;
    await h.startLead();
    await h.openRoom();
    const made = await lead();
    expect(made.tools.find((t) => t.verb === "rooms.post")?.bound).toEqual([]);
    expect(made.firstMessage).toEqual([]);
  });

  it("delivers to one member, to all but the sender, to the room's lead, and to the user with no turn", async () => {
    const h = await roomsHub();
    const leadId = await h.startLead();
    const sentToMain = h.sentTo(leadId).length;
    const room = await h.openRoom();
    const roomLead = h.session(room, "lead");
    expect(roomLead).not.toBe(leadId);
    // The room lead was briefed by dev-hub, as the room's lead.
    await vi.waitFor(() =>
      expect(h.sentTo(roomLead).at(-1)).toMatch(/You are lead in the dev-hub room/),
    );

    const builderTools = await toolsOf(h.runOf(h.session(room, "builder")));
    const one = await builderTools.call("rooms_post", { to: "reviewer", text: "Please review" });
    // The sender gets the number and the deliveries, not its own text back.
    expect(JSON.parse(one.text)).toEqual({ seq: 1, recipients: { reviewer: "delivered" } });
    expect(h.sentTo(h.session(room, "reviewer")).at(-1)).toMatch(
      /^\[room "Fix the parser" · #1 · from builder · to reviewer\]\n\nPlease review/,
    );

    const sentBefore = h.sentTo(h.session(room, "builder")).length;
    await builderTools.call("rooms_post", { to: "all", text: "Heads up" });
    expect(h.sentTo(h.session(room, "reviewer")).at(-1)).toMatch(/Heads up/);
    await vi.waitFor(() => expect(h.sentTo(roomLead).at(-1)).toMatch(/Heads up/));
    expect(h.sentTo(roomLead).at(-1)).toMatch(/with replyTo 2 if needed/);
    expect(h.sentTo(h.session(room, "builder")).length).toBe(sentBefore);

    await h.call("rooms.post", { projectId: h.projectId, roomId: room.id, to: "lead", text: "Hi" });
    await vi.waitFor(() => expect(h.sentTo(roomLead).at(-1)).toMatch(/from user · to lead/));
    const messages = await h.log(room.id);
    expect(messages.map((m) => [m.from, m.to, m.recipients])).toEqual([
      ["builder", "reviewer", { reviewer: "delivered" }],
      ["builder", "all", { reviewer: "delivered", lead: "delivered" }],
      ["user", "lead", { lead: "delivered" }],
    ]);
    // Nothing of the room reached the main lead's chat.
    expect(h.sentTo(leadId).length).toBe(sentToMain);
    // The room lead posts as `lead` with its own bound tool.
    const leadTools = await toolsOf(h.runOf(roomLead));
    const fromLead = await leadTools.call("rooms_post", { to: "builder", text: "Go" });
    expect(fromLead.isError, fromLead.text).toBe(false);
    expect(h.sentTo(h.session(room, "builder")).at(-1)).toMatch(/from lead · to builder/);
    // To the user: no turn, no recipients.
    await leadTools.call("rooms_post", { to: "user", text: "Done" });
    expect((await h.log(room.id)).at(-1)).toMatchObject({
      from: "lead",
      to: "user",
      recipients: {},
    });
    await builderTools.client.close();
    await leadTools.client.close();
  });

  it("a room carries its latest message to the person; a message to user updates it (T-45)", async () => {
    const h = await roomsHub();
    const room = await h.openRoom();
    const listed = async () =>
      ((await h.call("rooms.list", { projectId: h.projectId })) as { rooms: Room[] }).rooms.find(
        (r) => r.id === room.id,
      )!;
    expect((await listed()).lastForYou).toBeNull();
    const tools = await toolsOf(h.runOf(h.session(room, "builder")));
    await tools.call("rooms_post", { to: "reviewer", text: "Please review" });
    expect((await listed()).lastForYou).toBeNull();
    const before = h.events.length;
    const lead = await toolsOf(h.runOf(h.session(room, "lead")));
    await lead.call("rooms_post", { to: "user", text: "Done" });
    await lead.client.close();
    expect((await listed()).lastForYou).toBe(2);
    // The sidebar learns it live: the room's event carries it.
    const upserted = h.events
      .slice(before)
      .filter((e) => e.type === "rooms.upserted") as unknown as { room: Room }[];
    expect(upserted.at(-1)?.room.lastForYou).toBe(2);
    await tools.client.close();
  });

  it("a reply names the message it answers; the turn's header gives the seq to answer with", async () => {
    const h = await roomsHub();
    const room = await h.openRoom();
    const builder = await toolsOf(h.runOf(h.session(room, "builder")));
    const reviewer = await toolsOf(h.runOf(h.session(room, "reviewer")));
    await builder.call("rooms_post", { to: "reviewer", text: "Please review" });
    expect(h.sentTo(h.session(room, "reviewer")).at(-1)).toMatch(
      /^\[room "Fix the parser" · #1 · from builder · to reviewer\][\s\S]*rooms_post with replyTo 1/,
    );
    const answer = await reviewer.call("rooms_post", { to: "builder", text: "Ready", replyTo: 1 });
    expect(answer.isError).toBe(false);
    // Unknown seqs are refused; a post without replyTo has none.
    const wrong = await reviewer.call("rooms_post", { to: "builder", text: "x", replyTo: 9 });
    expect(wrong.isError).toBe(true);
    expect(wrong.text).toMatch(/no message #9/);
    // A seq of another room is no reply here.
    const other = await h.openRoom({ members: [{ name: "solo", role: "dev-hub:builder" }] });
    for (const n of [1, 2, 3]) {
      await h.call("rooms.post", {
        projectId: h.projectId,
        roomId: other.id,
        to: "solo",
        text: `${n}`,
      });
    }
    const elsewhere = await reviewer.call("rooms_post", { to: "builder", text: "x", replyTo: 3 });
    expect(elsewhere.text).toMatch(/no message #3/);
    await h.call("rooms.post", { projectId: h.projectId, roomId: room.id, to: "all", text: "ok" });
    const log = await h.log(room.id);
    expect(log.map((m) => [m.seq, m.replyTo])).toEqual([
      [1, null],
      [2, 1],
      [3, null],
    ]);
    await builder.client.close();
    await reviewer.client.close();
  });

  it("reads a long log as summaries by default; full or seqs give whole texts", async () => {
    const h = await roomsHub();
    const room = await h.openRoom();
    const ids = { projectId: h.projectId, roomId: room.id };
    const long = `## Plan for the parser\n\n${"A line of the plan that goes on.\n".repeat(80)}`;
    await h.call("rooms.post", { ...ids, to: "builder", text: long });
    await h.call("rooms.post", { ...ids, to: "builder", text: "Short one." });
    type Read = { messages: (Message & { text: string; truncated?: boolean; length?: number })[] };
    const brief = await h.agent<Read>("rooms.messages", ids);
    expect(brief.messages[0]!.truncated).toBe(true);
    expect(brief.messages[0]!.length).toBe(long.length);
    expect(brief.messages[0]!.text.length).toBeLessThanOrEqual(400);
    expect(brief.messages[0]!.text).toMatch(/^## Plan for the parser/);
    expect(brief.messages[1]!.truncated).toBeUndefined();
    expect(brief.messages[1]!.text).toBe("Short one.");
    const full = await h.agent<Read>("rooms.messages", { ...ids, full: true });
    expect(full.messages[0]!.text).toBe(long);
    expect(full.messages[0]!.truncated).toBeUndefined();
    const picked = await h.agent<Read>("rooms.messages", { ...ids, seqs: [1, 7] });
    expect(picked.messages.map((m) => [m.seq, m.text])).toEqual([[1, long]]);
  });

  it("starts the room lead in the room's project, as the lead kept to that project", async () => {
    const h = await roomsHub();
    const leadId = await h.startLead();
    const other = join(h.home, "other");
    mkdirSync(other);
    const { project } = await h.call<{ project: { id: string } }>("projects.add", { path: other });
    await h.call("lead.setVisible", { projectIds: [h.projectId, project.id] });
    const room = await h.openRoom();
    const roomLead = h.session(room, "lead");
    const { sessions } = await h.call<{
      sessions: { id: string; projectId: string; title: string; parentId: string | null }[];
    }>("sessions.list", {});
    const s = sessions.find((x) => x.id === roomLead)!;
    expect(s).toMatchObject({ projectId: h.projectId, title: "lead · Fix the parser" });
    const run = h.runOf(roomLead);
    // The lead's profile: its brief for one room, AskUserQuestion, no file tools.
    const prompt = JSON.stringify(run.options.systemPrompt);
    expect(prompt).toMatch(/lead of the dev-hub room/);
    expect(prompt).toMatch(/Fix the parser/);
    expect(run.options.tools).toEqual(["AskUserQuestion", "ToolSearch"]);
    const { client, call } = await toolsOf(run);
    // Each of its 10 up-front verbs (ROOM_LEAD_UP_FRONT) is a tool it gets in full: none misnamed.
    const listed = (await client.listTools()).tools;
    expect(listed.filter((t) => t._meta?.["anthropic/alwaysLoad"])).toHaveLength(10);
    const names = (await client.listTools()).tools.map((t) => t.name);
    const post = (await client.listTools()).tools.find((t) => t.name === "rooms_post")!;
    expect(Object.keys(post.inputSchema.properties ?? {}).toSorted()).toEqual([
      "replyTo",
      "text",
      "to",
    ]);
    expect(names).toContain("lead_roomScope");
    // It manages its crew (T-67): its brief says how, and its tools do it.
    expect(prompt).toMatch(/rooms_addMember/);
    expect(prompt).toMatch(/hiring_request/);
    expect(prompt).toMatch(/no member's role fits/);
    for (const tool of ["rooms_roster", "rooms_addMember", "rooms_removeMember"]) {
      expect(names).toContain(tool);
    }
    const added = await call("rooms_addMember", {
      projectId: h.projectId,
      roomId: room.id,
      name: "critic",
      role: "dev-hub:reviewer",
      part: "Review the builder's change.",
    });
    expect(added.isError, added.text).toBe(false);
    // An agent gets the new member, not the room.
    expect(JSON.parse(added.text)).toMatchObject({ name: "critic", role: "dev-hub:reviewer" });
    expect(JSON.parse((await call("lead_roomScope", {})).text)).toMatchObject({
      projectIds: [h.projectId],
    });
    // Kept to the room's project, though the lead sees another.
    const outside = await call("sessions_list", { projectId: project.id });
    expect(outside.isError).toBe(true);
    // Its notes are the lead's, read-only; the main lead's chats aren't its to read.
    expect((await call("lead_notes", {})).isError).toBe(false);
    const write = await call("lead_setNotes", { text: "mine" });
    expect(write).toMatchObject({ isError: true });
    expect(write.text).toMatch(/room lead/);
    expect((await call("lead_chat", { id: leadId })).isError).toBe(true);
    await client.close();
  });

  it("refuses a room when the lead can't see the project; starts nothing, keeps nothing", async () => {
    const h = await roomsHub();
    await h.startLead();
    await h.call("lead.setVisible", { projectIds: [] });
    const before = h.fake.runs.length;
    await expect(
      h.call("rooms.create", { projectId: h.projectId, title: "T", goal: "G" }),
    ).rejects.toThrow(/tick/);
    expect(h.fake.runs.length).toBe(before);
    const { rooms } = await h.call<{ rooms: Room[] }>("rooms.list", {});
    expect(rooms).toEqual([]);
  });

  it("the main lead posts as main-lead and gets no deliveries; members can't address it", async () => {
    const h = await roomsHub();
    const leadId = await h.startLead();
    const room = await h.openRoom();
    const main = await toolsOf(h.runOf(leadId));
    const sent = h.sentTo(leadId).length;
    const out = await main.call("rooms_post", {
      projectId: h.projectId,
      roomId: room.id,
      to: "all",
      text: "Status?",
    });
    expect(out.isError, out.text).toBe(false);
    await vi.waitFor(() =>
      expect(h.sentTo(h.session(room, "builder")).at(-1)).toMatch(/from main-lead · to all/),
    );
    await vi.waitFor(() => expect(h.sentTo(h.session(room, "lead")).at(-1)).toMatch(/Status\?/));
    const builder = await toolsOf(h.runOf(h.session(room, "builder")));
    const back = await builder.call("rooms_post", { to: "main-lead", text: "x" });
    expect(back.isError).toBe(true);
    expect(h.sentTo(leadId).length).toBe(sent);
    expect((await h.log(room.id)).at(-1)?.from).toBe("main-lead");
    // Another session can't pass for the main lead: its call carries its own session.
    await expect(
      h.ctx.as!("agent", { session: h.session(room, "reviewer") }).call!("rooms.post", {
        projectId: h.projectId,
        roomId: room.id,
        to: "builder",
        text: "x",
      }),
    ).rejects.toThrow(/only a room's members/);
    await main.client.close();
    await builder.client.close();
  });

  it("a main lead chat bound by an earlier room still posts, as main-lead, while it is the current chat", async () => {
    const h = await roomsHub();
    const leadId = await h.startLead();
    const room = await h.openRoom();
    h.db
      .prepare("INSERT INTO rooms_lead (id, key, session_id) VALUES (1, 'old-key', ?)")
      .run(leadId);
    const post = (session: string) =>
      h.ctx.as!("agent", { session }).call!("rooms.post", {
        projectId: h.projectId,
        roomId: room.id,
        to: "builder",
        text: "x",
        from: "old-key",
      }) as Promise<{ message: Message }>;
    expect((await post(leadId)).message.from).toBe("main-lead");
    // From any other session, or once a new chat is the lead's, the key is no one's.
    await expect(post(h.session(room, "reviewer"))).rejects.toThrow(/aren't a member/);
    await h.call("lead.newChat", {});
    await expect(post(leadId)).rejects.toThrow(/aren't a member/);
  });

  it("starting a room lead is the user's: an agent is refused", async () => {
    const h = await roomsHub();
    await h.startLead();
    await expect(
      h.agent("lead.startRoomLead", { projectId: h.projectId, roomId: "r", title: "T" }),
    ).rejects.toThrow(/user/);
  });

  it("a create that fails partway stops and retires the room lead it started; no room stays", async () => {
    const h = await roomsHub();
    await h.startLead();
    h.claude.failFrom = h.claude.launches + 2;
    await expect(h.openRoom()).rejects.toThrow(/claude is gone/);
    const retired = h.db.prepare("SELECT session_id, closed FROM lead_room_leads").all() as {
      session_id: string;
      closed: number;
    }[];
    expect(retired).toHaveLength(1);
    expect(retired[0]!.closed).toBe(1);
    const scope = await h.ctx.as!("agent", { session: retired[0]!.session_id }).call!(
      "lead.roomScope",
      {},
    );
    expect(scope).toEqual({ projectIds: [] });
    const { sessions } = await h.call<{ sessions: { id: string; status: string }[] }>(
      "sessions.list",
      {},
    );
    // It never had a turn: its empty session is gone.
    expect(sessions.find((x) => x.id === retired[0]!.session_id)).toBeUndefined();
    expect((await h.call<{ rooms: Room[] }>("rooms.list", {})).rooms).toEqual([]);
  });

  it("marks an agent's message to a member the user loosened as not delivered", async () => {
    const h = await roomsHub();
    const room = await h.openRoom();
    await h.call("sessions.setPermissionMode", {
      id: h.session(room, "reviewer"),
      mode: "acceptEdits",
    });
    const { client, call } = await toolsOf(h.runOf(h.session(room, "builder")));
    await call("rooms_post", { to: "reviewer", text: "Review" });
    expect((await h.log(room.id))[0]!.recipients).toEqual({ reviewer: "not delivered" });
    // The user's own post reaches it.
    await h.call("rooms.post", {
      projectId: h.projectId,
      roomId: room.id,
      to: "reviewer",
      text: "Review",
    });
    expect((await h.log(room.id)).at(-1)!.recipients).toEqual({ reviewer: "delivered" });
    await client.close();
  });

  it("starts members in the user's start mode, and room posts reach a member in auto", async () => {
    const h = await roomsHub();
    await h.call("sessions.setStartMode", { mode: "auto" });
    const room = await h.openRoom();
    const reviewerId = h.session(room, "reviewer");
    expect(h.runOf(reviewerId).options.permissionMode).toBe("auto");
    const { client, call } = await toolsOf(h.runOf(h.session(room, "builder")));
    await call("rooms_post", { to: "reviewer", text: "Review please" });
    expect((await h.log(room.id)).at(-1)!.recipients).toEqual({ reviewer: "delivered" });
    await vi.waitFor(() =>
      expect(h.sentTo(reviewerId).some((t) => t.includes("Review please"))).toBe(true),
    );
    // Another agent's own message to it is refused: only the room steers it.
    await expect(h.agent("sessions.send", { id: reviewerId, text: "Hi" })).rejects.toThrow(
      /permission mode/,
    );
    // The room's key, like the members' keys, shows in no output and no event.
    const steerKeys = (
      h.db.prepare("SELECT steer_key FROM sessions_sessions WHERE steer_key IS NOT NULL").all() as {
        steer_key: string;
      }[]
    ).map((r) => r.steer_key);
    expect(steerKeys).toHaveLength(2);
    const outputs = JSON.stringify([
      await h.call("rooms.list", {}),
      await h.call("sessions.list", {}),
      await h.log(room.id),
      h.events,
    ]);
    for (const key of steerKeys) expect(outputs).not.toContain(key);
    await client.close();
  });

  it("an agent's post to a member the user switched to auto is delivered", async () => {
    const h = await roomsHub();
    const room = await h.openRoom();
    await h.call("sessions.setPermissionMode", { id: h.session(room, "reviewer"), mode: "auto" });
    const { client, call } = await toolsOf(h.runOf(h.session(room, "builder")));
    await call("rooms_post", { to: "reviewer", text: "Review" });
    expect((await h.log(room.id)).at(-1)!.recipients).toEqual({ reviewer: "delivered" });
    await client.close();
  });

  it("an agent can't post without a key or into a room it isn't in; keys show nowhere", async () => {
    const h = await roomsHub();
    const room = await h.openRoom();
    const other = await h.openRoom({ members: [{ name: "solo", role: "dev-hub:builder" }] });
    const ids = { projectId: h.projectId, roomId: room.id };
    await expect(h.agent("rooms.post", { ...ids, to: "builder", text: "x" })).rejects.toThrow(
      /only a room's members/,
    );
    await expect(
      h.agent("rooms.post", { ...ids, to: "builder", text: "x", from: "guess" }),
    ).rejects.toThrow(/aren't a member/);
    // A member's own tool posts only into its own room, as itself.
    const { client, call } = await toolsOf(h.runOf(h.session(other, "solo")));
    const out = await call("rooms_post", { to: "lead", text: "x", roomId: room.id });
    expect(out.isError).toBe(false);
    expect(await h.log(room.id)).toEqual([]);
    expect((await h.log(other.id)).map((m) => m.from)).toEqual(["solo"]);
    // Keys: in no output and no event.
    const keys = (
      h.db.prepare("SELECT key FROM rooms_members WHERE key IS NOT NULL").all() as {
        key: string;
      }[]
    ).map((r) => r.key);
    // builder, reviewer and lead; solo and lead.
    expect(keys).toHaveLength(5);
    const outputs = JSON.stringify([
      await h.call("rooms.list", {}),
      await h.call("sessions.list", {}),
      await h.log(room.id),
      await h.log(other.id),
      h.events,
    ]);
    for (const key of keys) expect(outputs).not.toContain(key);
    await client.close();
  });

  it("pauses after pauseAfter delivered messages, never with 0; the user's post or resume resets it", async () => {
    const h = await roomsHub();
    await h.call("rooms.setPauseAfter", { pauseAfter: 2 });
    const room = await h.openRoom();
    const { client, call } = await toolsOf(h.runOf(h.session(room, "builder")));
    await call("rooms_post", { to: "reviewer", text: "1" });
    await call("rooms_post", { to: "reviewer", text: "2" });
    const paused = (await h.call<{ rooms: Room[] }>("rooms.list", {})).rooms[0]!;
    expect(paused).toMatchObject({ status: "paused", sincePerson: 2 });
    await call("rooms_post", { to: "reviewer", text: "3" });
    await call("rooms_post", { to: "reviewer", text: "4" });
    expect((await h.log(room.id)).slice(2).map((m) => m.recipients.reviewer)).toEqual([
      "waiting",
      "waiting",
    ]);
    // rooms.resume delivers what waited, in order, and counts again.
    await h.call("rooms.resume", { projectId: h.projectId, roomId: room.id });
    expect(h.sentTo(h.session(room, "reviewer")).slice(-2)).toEqual([
      expect.stringMatching(/\n\n3\n\n/),
      expect.stringMatching(/\n\n4\n\n/),
    ]);
    expect((await h.call<{ rooms: Room[] }>("rooms.list", {})).rooms[0]!.status).toBe("paused");
    // A post from the user resets the count and resumes.
    await call("rooms_post", { to: "reviewer", text: "5" });
    await h.call("rooms.post", { projectId: h.projectId, roomId: room.id, to: "all", text: "Go" });
    const after = (await h.call<{ rooms: Room[] }>("rooms.list", {})).rooms[0]!;
    // "5" waited and went out (counted once); the user's own message doesn't count.
    expect(after).toMatchObject({ status: "open", sincePerson: 1 });
    expect((await h.log(room.id)).at(-2)!.recipients.reviewer).toBe("delivered");
    // 0: never pauses.
    await h.call("rooms.setPauseAfter", { pauseAfter: 0 });
    await h.call("rooms.resume", { projectId: h.projectId, roomId: room.id });
    for (const n of [6, 7, 8]) await call("rooms_post", { to: "reviewer", text: String(n) });
    expect((await h.call<{ rooms: Room[] }>("rooms.list", {})).rooms[0]!).toMatchObject({
      status: "open",
      sincePerson: 3,
    });
    await client.close();
  });

  it("stop interrupts the room's sessions, drops what waited, and the user's next post goes out first", async () => {
    const h = await roomsHub();
    await h.call("rooms.setPauseAfter", { pauseAfter: 1 });
    const room = await h.openRoom();
    const builderId = h.session(room, "builder");
    const reviewerId = h.session(room, "reviewer");
    const roomLead = h.session(room, "lead");
    for (const id of [builderId, reviewerId, roomLead]) h.runOf(id).push(sdk.init(`claude-${id}`));
    const { client, call } = await toolsOf(h.runOf(builderId));
    await call("rooms_post", { to: "reviewer", text: "1" });
    await call("rooms_post", { to: "reviewer", text: "2" });
    expect((await h.log(room.id)).at(-1)!.recipients.reviewer).toBe("waiting");

    // Any caller may stop a room: it only quiets it, and the user's word starts it again.
    const out = await h.agent<{
      room: Room;
      interrupted: string[];
      notInterrupted: unknown[];
    }>("rooms.stop", {
      projectId: h.projectId,
      roomId: room.id,
    });
    expect(out.room).toMatchObject({ status: "paused", stoppedAt: expect.any(String) });
    expect(out.interrupted.toSorted()).toEqual(["builder", "lead", "reviewer"]);
    expect(out.notInterrupted).toEqual([]);
    for (const id of [builderId, reviewerId, roomLead]) {
      await vi.waitFor(() =>
        expect(h.runOf(id).controls.map((c) => c.name)).toContain("interrupt"),
      );
    }
    expect((await h.log(room.id)).at(-1)!.recipients.reviewer).toBe("not delivered");

    // A post while stopped waits; the user's next message reaches its member before it.
    await call("rooms_post", { to: "reviewer", text: "3" });
    await h.call("rooms.post", {
      projectId: h.projectId,
      roomId: room.id,
      to: "reviewer",
      text: "Listen",
    });
    const sent = h.sentTo(reviewerId).slice(-2);
    expect(sent[0]).toMatch(/stopped the room[\s\S]*Listen/);
    expect(sent[1]).toMatch(/\n\n3\n\n/);
    const after = (await h.call<{ rooms: Room[] }>("rooms.list", {})).rooms[0]!;
    expect(after.stoppedAt).toBeNull();

    // Resume also ends a stop; a closed room can't be stopped.
    await h.call("rooms.stop", { projectId: h.projectId, roomId: room.id });
    await h.call("rooms.resume", { projectId: h.projectId, roomId: room.id });
    expect((await h.call<{ rooms: Room[] }>("rooms.list", {})).rooms[0]!.stoppedAt).toBeNull();
    await h.call("rooms.close", { projectId: h.projectId, roomId: room.id });
    await expect(h.call("rooms.stop", { projectId: h.projectId, roomId: room.id })).rejects.toThrow(
      /closed/,
    );
    await client.close();
  });

  it("waits while Claude's usage limit holds and delivers in order after the reset", async () => {
    const h = await roomsHub();
    const room = await h.openRoom();
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    h.runOf(h.session(room, "builder")).push(
      sdk.rateLimit({ status: "rejected", rateLimitType: "five_hour", resetsAt }),
    );
    await vi.waitFor(async () => {
      const { limits } = await h.call<{ limits: { fiveHour: { status: string } | null } }>(
        "sessions.account",
        {},
      );
      expect(limits.fiveHour?.status).toBe("rejected");
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { client, call } = await toolsOf(h.runOf(h.session(room, "builder")));
    const before = h.sentTo(h.session(room, "reviewer")).length;
    await call("rooms_post", { to: "reviewer", text: "first" });
    await call("rooms_post", { to: "reviewer", text: "second" });
    expect((await h.log(room.id)).map((m) => m.recipients.reviewer)).toEqual([
      "waiting",
      "waiting",
    ]);
    expect(h.sentTo(h.session(room, "reviewer")).length).toBe(before);
    await vi.advanceTimersByTimeAsync(3600 * 1000 + 2000);
    vi.useRealTimers();
    await vi.waitFor(async () =>
      expect((await h.log(room.id)).map((m) => m.recipients.reviewer)).toEqual([
        "delivered",
        "delivered",
      ]),
    );
    expect(h.sentTo(h.session(room, "reviewer")).slice(-2)).toEqual([
      expect.stringMatching(/first/),
      expect.stringMatching(/second/),
    ]);
    await client.close();
  });

  describe("a post's images and files (T-123)", () => {
    // A 1×1 PNG.
    const PNG =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const shot = { name: "shot.png", mediaType: "image/png", data: PNG };
    const notes = { name: "notes.md", data: Buffer.from("# Notes").toString("base64") };

    /** Claude's usage limit holds for an hour, on fake timers: posts wait. */
    async function holdLimit(h: Awaited<ReturnType<typeof roomsHub>>, room: Room) {
      const resetsAt = Math.floor(Date.now() / 1000) + 3600;
      h.runOf(h.session(room, "builder")).push(
        sdk.rateLimit({ status: "rejected", rateLimitType: "five_hour", resetsAt }),
      );
      await vi.waitFor(async () => {
        const { limits } = await h.call<{ limits: { fiveHour: { status: string } | null } }>(
          "sessions.account",
          {},
        );
        expect(limits.fiveHour?.status).toBe("rejected");
      });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    }
    /** The hour passes and the limit lifts. */
    async function lift() {
      await vi.advanceTimersByTimeAsync(3600 * 1000 + 2000);
      vi.useRealTimers();
    }

    it("waits out the usage limit with them, then gives every recipient the image and its own copy", async () => {
      const h = await roomsHub();
      const room = await h.openRoom();
      await holdLimit(h, room);
      const { message } = await h.call<{
        message: Message & { attachments: { id: string; kind: string; name: string }[] };
      }>("rooms.post", {
        projectId: h.projectId,
        roomId: room.id,
        to: "all",
        text: "",
        attachments: [shot],
        files: [notes],
      });
      expect(message.recipients).toEqual({
        lead: "waiting",
        builder: "waiting",
        reviewer: "waiting",
      });
      expect(message.attachments).toEqual([
        { id: expect.any(String), kind: "image", name: "shot.png", type: "image/png", size: 70 },
        {
          id: expect.any(String),
          kind: "file",
          name: "notes.md",
          type: "application/octet-stream",
          size: 7,
        },
      ]);
      // The log shows the image from core's file route; the other file is never served.
      expect(h.files.served(message.attachments[0]!.id)).not.toBeNull();
      expect(h.files.served(message.attachments[1]!.id)).toBeNull();

      await lift();
      await vi.waitFor(async () =>
        expect((await h.log(room.id)).at(-1)!.recipients).toEqual({
          lead: "delivered",
          builder: "delivered",
          reviewer: "delivered",
        }),
      );
      for (const name of ["lead", "builder", "reviewer"]) {
        const id = h.session(room, name);
        const sent = h.sentTo(id).at(-1)!;
        expect(sent).toContain(`"type":"image"`);
        expect(sent).toContain(PNG);
        // Each member reads its own copy, in its session's folder.
        expect(sent).toContain(join(h.home, "files", "_copies", "sessions", id, "notes.md"));
      }
    });

    it("numbers a name taken in the message; a file gone before delivery leaves it undelivered", async () => {
      const h = await roomsHub();
      const room = await h.openRoom();
      await holdLimit(h, room);
      const other = { name: "notes.md", data: Buffer.from("other").toString("base64") };
      const { message } = await h.call<{
        message: Message & { id: string; attachments: { name: string }[] };
      }>("rooms.post", {
        projectId: h.projectId,
        roomId: room.id,
        to: "builder",
        text: "Two notes",
        files: [notes, other],
      });
      expect(message.attachments.map((a) => a.name)).toEqual(["notes.md", "notes-2.md"]);
      await h.files.of("rooms").remove(message.id, "notes-2.md");
      const before = h.sentTo(h.session(room, "builder")).length;
      await lift();
      await vi.waitFor(async () =>
        expect((await h.log(room.id)).at(-1)!.recipients).toEqual({ builder: "not delivered" }),
      );
      expect(h.sentTo(h.session(room, "builder")).length).toBe(before);
    });

    it("are the person's alone, checked before anything is kept", async () => {
      const h = await roomsHub();
      const room = await h.openRoom();
      const post = (input: Record<string, unknown>) =>
        h.call("rooms.post", { projectId: h.projectId, roomId: room.id, to: "builder", ...input });
      await expect(post({ text: "" })).rejects.toThrow(/write a message or attach/);
      await expect(
        post({ text: "See", attachments: [{ ...shot, data: notes.data }] }),
      ).rejects.toThrow(/"shot.png" is not a PNG, JPEG, GIF or WebP image/);
      await expect(
        post({ text: "See", files: [notes, { name: "empty.txt", data: "" }] }),
      ).rejects.toThrow(/"empty.txt" is empty/);
      const { key } = h.db
        .prepare("SELECT key FROM rooms_members WHERE room_id = ? AND name = 'reviewer'")
        .get(room.id) as { key: string };
      await expect(
        h.agent("rooms.post", {
          projectId: h.projectId,
          roomId: room.id,
          to: "builder",
          text: "See",
          files: [notes],
          from: key,
        }),
      ).rejects.toThrow(/only the user's messages carry images and files/);
      expect(await h.log(room.id)).toEqual([]);
      expect(existsSync(join(h.home, "files", "rooms"))).toBe(false);
    });
  });

  it("delivers to a member named `waiting` once", async () => {
    const h = await roomsHub();
    const room = await h.openRoom({
      members: [
        { name: "waiting", role: "dev-hub:builder" },
        { name: "builder", role: "dev-hub:reviewer" },
      ],
    });
    const before = h.sentTo(h.session(room, "waiting")).length;
    await h.call("rooms.post", {
      projectId: h.projectId,
      roomId: room.id,
      to: "waiting",
      text: "x",
    });
    expect(h.sentTo(h.session(room, "waiting")).length).toBe(before + 1);
    const { client, call } = await toolsOf(h.runOf(h.session(room, "builder")));
    await call("rooms_post", { to: "waiting", text: "y" });
    const after = (await h.call<{ rooms: Room[] }>("rooms.list", {})).rooms[0]!;
    expect(after.sincePerson).toBe(1);
    await client.close();
  });

  it("starts one crew however often Start is clicked on a proposal from before", async () => {
    const h = await roomsHub();
    await h.leadSees();
    const roomId = h.proposal([{ name: "builder", role: "dev-hub:builder" }]);
    const ids = { projectId: h.projectId, roomId };
    const results = await Promise.allSettled([
      h.call("rooms.approve", ids),
      h.call("rooms.approve", ids),
    ]);
    expect(results.map((r) => r.status).toSorted()).toEqual(["fulfilled", "rejected"]);
    const room = (await h.call<{ rooms: Room[] }>("rooms.list", {})).rooms[0]!;
    // The builder, and the room's lead on its brief.
    await vi.waitFor(() =>
      expect(new Set(h.fake.runs.map((r) => r.options.env?.DEV_HUB_SESSION_ID))).toEqual(
        new Set([h.session(room, "builder"), h.session(room, "lead")]),
      ),
    );
  });

  it("a Start that fails partway stops the members it started and stays a proposal", async () => {
    const h = await roomsHub();
    await h.leadSees();
    const roomId = h.proposal([
      { name: "builder", role: "dev-hub:builder" },
      { name: "reviewer", role: "dev-hub:reviewer" },
    ]);
    // The room lead's start counts as a launch; the reviewer's fails.
    h.claude.failFrom = h.claude.launches + 2;
    await expect(h.call("rooms.approve", { projectId: h.projectId, roomId })).rejects.toThrow(
      /claude is gone/,
    );
    expect(h.fake.runs).toHaveLength(1);
    expect(h.fake.runs[0]!.closed).toBe(true);
    const after = (await h.call<{ rooms: Room[] }>("rooms.list", {})).rooms[0]!;
    expect(after.status).toBe("proposed");
    expect(after.members.every((m) => m.sessionId === null)).toBe(true);
    // The member it started is no room's now: archived, not left in the project (T-96).
    const { sessions } = await h.call<{ sessions: { archivedAt: string | null }[] }>(
      "sessions.list",
      {},
    );
    expect(sessions.map((s) => Boolean(s.archivedAt))).toEqual([true]);
  });

  it("a member runs as its role's agent; the room's lead keeps rooms_post with rooms write off", async () => {
    const h = await roomsHub();
    const { agents } = await h.call<{ agents: { key: string; defaults: string }[] }>(
      "hub.agents",
      {},
    );
    expect(agents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "lead", defaults: "all" }),
        expect.objectContaining({ key: "dev-hub:builder", defaults: "read" }),
        expect.objectContaining({ key: "dev-hub:reviewer", defaults: "read" }),
      ]),
    );
    // Switches apply to sessions through the sessions feature hearing the change (the
    // runtime wires `on` handlers; this hub has none, so the test hands it on).
    const toggle = async (input: Record<string, unknown>) => {
      const before = h.events.length;
      await h.call("hub.setAgentTool", input);
      for (const event of h.events.slice(before).filter((e) => e.type === "hub.agentToolsChanged"))
        await h.sessions.on!["hub.agentToolsChanged"]!(event, h.ctx);
    };
    await h.startLead();
    await toggle({ agent: "lead", feature: "rooms", risk: "write", on: false });
    const room = await h.openRoom();
    const lead = await toolsOf(h.runOf(h.session(room, "lead")));
    const leadTools = (await lead.client.listTools()).tools.map((t) => t.name);
    expect(leadTools).toContain("rooms_post");
    expect(leadTools).not.toContain("rooms_propose");
    await lead.client.close();

    const builder = h.runOf(h.session(room, "builder"));
    builder.push(sdk.init("claude-builder"));
    builder.push(sdk.result());
    await vi.waitFor(async () => {
      const { sessions } = await h.call<{ sessions: { id: string; status: string }[] }>(
        "sessions.list",
        {},
      );
      expect(sessions.find((s) => s.id === h.session(room, "builder"))?.status).toBe("idle");
    });
    const names = async () => {
      const { client } = await toolsOf(builder);
      const { tools } = await client.listTools();
      await client.close();
      return tools.map((t) => t.name);
    };
    expect(await names()).not.toContain("harness_write");
    await toggle({ agent: "dev-hub:builder", feature: "harness", risk: "write", on: true });
    await vi.waitFor(async () => expect(await names()).toContain("harness_write"));
    expect(await names()).toContain("rooms_post");
  });

  it("lists each project's personal roles as agents of their own, grouped, and a member runs as its project's", async () => {
    const h = await roomsHub();
    const other = join(h.home, "acme");
    mkdirSync(other);
    const { project } = await h.call<{ project: { id: string } }>("projects.add", { path: other });
    // Listing reads only the personal libraries already made: it makes none.
    await h.call("hub.agents", {});
    const made = () => readdirSync(join(h.home, "project-libraries"), { withFileTypes: true });
    expect(
      existsSync(join(h.home, "project-libraries")) &&
        made().some((d) => d.name.startsWith("acme-")),
    ).toBe(false);
    const LOCAL = "---\nname: local\ndescription: This project only\n---\n\nYou help here.\n";
    for (const [projectId, body] of [
      [h.projectId, LOCAL],
      [project.id, LOCAL.replace("You help here.", "You help acme.")],
    ])
      await h.call("harness.create", {
        projectId,
        kind: "agent",
        scope: "personal",
        name: "local",
        content: body,
      });
    // A project's own .claude agent runs inside a session, with that session's tools: not listed.
    mkdirSync(join(other, ".claude", "agents"), { recursive: true });
    writeFileSync(join(other, ".claude", "agents", "helper.md"), LOCAL.replace("local", "helper"));

    const { agents } = await h.call<{
      agents: { key: string; title: string; group: string; defaults: string }[];
    }>("hub.agents", {});
    const local = agents.filter((a) => a.title === "personal:local");
    // The same name in two projects is two agents, each with its own switches.
    expect(local.map((a) => a.group)).toEqual(["Personal library: work", "Personal library: acme"]);
    expect(new Set(local.map((a) => a.key)).size).toBe(2);
    expect(agents.find((a) => a.key === "dev-hub:builder")?.group).toBe("dev-hub's library");
    expect(agents.find((a) => a.key === "lead")?.group).toBe("Built in");
    expect(agents.some((a) => a.title.includes("helper"))).toBe(false);
    // Each is read in its own project.
    const key = local[1]!.key;
    const { makeup } = await h.call<{ makeup: { prompt: { parts: { text: string | null }[] } } }>(
      "hub.agentMakeup",
      { agent: key },
    );
    expect(makeup.prompt.parts[0]!.text).toContain("You help acme.");

    // A member of that role gets the tools that agent's switches leave on.
    await h.call("hub.setAgentTool", { agent: key, feature: "harness", risk: "write", on: true });
    // A room in acme, whose personal:local is that agent.
    await h.call("lead.setVisible", { projectIds: [h.projectId, project.id] });
    const { room } = await h.call<{ room: Room }>("rooms.create", {
      projectId: project.id,
      title: "Help",
      goal: "Help.",
      members: [{ name: "helper", role: "personal:local" }],
    });
    const { client } = await toolsOf(h.runOf(h.session(room, "helper")));
    expect((await client.listTools()).tools.map((t) => t.name)).toContain("harness_write");
    await client.close();
  });

  it("the lead steers a member of its room: effort, a message, an interrupt; not one the user loosened", async () => {
    const h = await roomsHub();
    const leadId = await h.startLead();
    const room = await h.openRoom();
    const builderId = h.session(room, "builder");
    const builder = h.runOf(builderId);
    builder.push(sdk.init("claude-builder"));
    const lead = await toolsOf(h.runOf(leadId));

    const configured = await lead.call("sessions_configure", { id: builderId, effort: "low" });
    expect(configured.isError, configured.text).toBe(false);
    const { sessions } = await h.call<{ sessions: { id: string; effort: string | null }[] }>(
      "sessions.list",
      {},
    );
    expect(sessions.find((s) => s.id === builderId)?.effort).toBe("low");

    const sent = await lead.call("sessions_send", { id: builderId, text: "Start with the lexer" });
    expect(sent.isError, sent.text).toBe(false);
    await vi.waitFor(() =>
      expect(h.sentTo(builderId).some((t) => t.includes("Start with the lexer"))).toBe(true),
    );

    const interrupted = await lead.call("sessions_interrupt", { id: builderId });
    expect(interrupted.isError, interrupted.text).toBe(false);

    // A looser mode is the user's grant for their own messages, not an agent's.
    await h.call("sessions.setPermissionMode", { id: builderId, mode: "acceptEdits" });
    const refused = await lead.call("sessions_send", { id: builderId, text: "And the parser" });
    expect(refused.isError).toBe(true);
    await lead.client.close();
  });

  it("close stops the members and the room's lead, never the main lead, and refuses further posts", async () => {
    const h = await roomsHub();
    const leadId = await h.startLead();
    const room = await h.openRoom();
    await h.call("rooms.close", { projectId: h.projectId, roomId: room.id });
    expect(h.runOf(h.session(room, "builder")).closed).toBe(true);
    const roomLead = h.session(room, "lead");
    const { sessions } = await h.call<{ sessions: { id: string; status: string }[] }>(
      "sessions.list",
      {},
    );
    expect(sessions.find((s) => s.id === roomLead)?.status).toBe("stopped");
    expect(h.runOf(leadId).closed).toBe(false);
    await expect(
      h.call("rooms.post", { projectId: h.projectId, roomId: room.id, to: "all", text: "x" }),
    ).rejects.toThrow(/closed/);
  });

  it("an agent's close stops members in auto, not one the user put in acceptEdits", async () => {
    const h = await roomsHub();
    await h.call("sessions.setStartMode", { mode: "auto" });
    const room = await h.openRoom();
    await h.call("sessions.setPermissionMode", {
      id: h.session(room, "reviewer"),
      mode: "acceptEdits",
    });
    await h.agent("rooms.close", { projectId: h.projectId, roomId: room.id });
    expect(h.runOf(h.session(room, "builder")).closed).toBe(true);
    expect(h.runOf(h.session(room, "reviewer")).closed).toBe(false);
  });

  describe("a room the main lead joined before room leads (docs/specs/room-lead.md 5)", () => {
    /** A room as it was: the main lead's chat as member `lead`, with no key of its own. */
    async function legacyRoom() {
      const h = await roomsHub();
      const leadId = await h.startLead();
      const room = await h.openRoom();
      const ids = { projectId: h.projectId, roomId: room.id };
      h.db
        .prepare(
          "UPDATE rooms_members SET session_id = ?, key = NULL WHERE room_id = ? AND name = 'lead'",
        )
        .run(leadId, room.id);
      h.db.prepare("DELETE FROM lead_room_leads").run();
      return { h, leadId, room, ids };
    }
    const rooms = (h: Awaited<ReturnType<typeof roomsHub>>) =>
      h.features.find((f) => f.name === "rooms")!;
    const leadOf = async (h: Awaited<ReturnType<typeof roomsHub>>, roomId: string) =>
      (await h.call<{ rooms: Room[] }>("rooms.list", {})).rooms
        .find((r) => r.id === roomId)!
        .members.find((m) => m.name === "lead")!.sessionId;

    it("never delivers to the main lead's chat before it moves", async () => {
      const { h, leadId, ids } = await legacyRoom();
      const sent = h.sentTo(leadId).length;
      const { message } = await h.call<{ message: Message }>("rooms.post", {
        ...ids,
        to: "lead",
        text: "Still there?",
      });
      expect(message.recipients).toEqual({ lead: "not delivered" });
      expect(h.sentTo(leadId).length).toBe(sent);
    });

    it("a stop never interrupts the main lead's chat", async () => {
      const { h, leadId, ids } = await legacyRoom();
      h.runOf(leadId).push(sdk.init(`claude-${leadId}`));
      const out = await h.call<{ interrupted: string[] }>("rooms.stop", ids);
      expect(out.interrupted).not.toContain("lead");
      expect(h.runOf(leadId).controls.map((c) => c.name)).not.toContain("interrupt");
    });

    it("gets a room lead of its own at start-up, seeded with the log; waiting messages go to it", async () => {
      const { h, leadId, room, ids } = await legacyRoom();
      // A message the main lead got and hasn't answered, and one still waiting for it.
      const add = (from: string, to: string, text: string, lead: string) =>
        h.db
          .prepare(
            `INSERT INTO rooms_messages (id, room_id, seq, from_name, to_name, text, recipients, created_at)
             VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM rooms_messages WHERE room_id = ?), ?, ?, ?, ?, ?)`,
          )
          .run(
            crypto.randomUUID(),
            room.id,
            room.id,
            from,
            to,
            text,
            JSON.stringify({ lead }),
            new Date().toISOString(),
          );
      add("lead", "builder", "Plan the parser fix", "delivered");
      add("builder", "lead", "Plan revision 2 is ready", "delivered");
      add("user", "lead", "Ship it after review", "waiting");
      const sent = h.sentTo(leadId).length;
      await rooms(h).start!(h.ctx);
      const roomLead = (await leadOf(h, room.id))!;
      expect(roomLead).not.toBe(leadId);
      await vi.waitFor(async () =>
        expect((await h.log(room.id)).at(-1)?.recipients).toEqual({ lead: "delivered" }),
      );
      expect(h.sentTo(roomLead).at(-1)).toMatch(
        /#3 · from user · to lead\]\n\nShip it after review/,
      );
      const seeded = h.sentTo(roomLead)[0]!;
      expect(seeded).toMatch(/You are lead in the dev-hub room/);
      expect(seeded).toMatch(/#1 lead → builder: Plan the parser fix/);
      expect(seeded).toMatch(/#2 builder → lead: Plan revision 2 is ready/);
      expect(seeded).toMatch(/answer now: #2\b/);
      // Nothing of the room reached the main lead's chat; it posts on, as main-lead.
      expect(h.sentTo(leadId).length).toBe(sent);
      const main = await toolsOf(h.runOf(leadId));
      const out = await main.call("rooms_post", { ...ids, to: "lead", text: "Over to you" });
      expect(out.isError, out.text).toBe(false);
      expect((await h.log(room.id)).at(-1)?.from).toBe("main-lead");
      await main.client.close();
      // A second start moves nothing again.
      await rooms(h).start!(h.ctx);
      expect(await leadOf(h, room.id)).toBe(roomLead);
    });

    it("stays put when its lead can't move (the project not visible): nothing reaches the main lead", async () => {
      const { h, leadId, room, ids } = await legacyRoom();
      await h.call("lead.setVisible", { projectIds: [] });
      await rooms(h).start!(h.ctx);
      // The main lead's chat isn't the room's: the room shows no session for it.
      expect(await leadOf(h, room.id)).toBeNull();
      expect(
        h.db.prepare("SELECT session_id FROM rooms_members WHERE name = 'lead'").get(),
      ).toEqual({
        session_id: leadId,
      });
      const { message } = await h.call<{ message: Message }>("rooms.post", {
        ...ids,
        to: "lead",
        text: "x",
      });
      expect(message.recipients).toEqual({ lead: "not delivered" });
    });

    it("moves a paused room's lead too", async () => {
      const { h, leadId, room, ids } = await legacyRoom();
      h.db.prepare("UPDATE rooms_rooms SET status = 'paused' WHERE id = ?").run(ids.roomId);
      await rooms(h).start!(h.ctx);
      const moved = await leadOf(h, room.id);
      expect(moved).not.toBeNull();
      expect(moved).not.toBe(leadId);
    });

    it("a move that fails partway leaves nothing behind and tells the main lead nothing", async () => {
      const { h, room } = await legacyRoom();
      const bind = h.ctx.verb!("sessions.bind")!;
      const run = bind.run;
      bind.run = async () => {
        throw new Error("bind failed");
      };
      await rooms(h).start!(h.ctx);
      bind.run = run;
      expect(await leadOf(h, room.id)).toBeNull();
      const rows = h.db.prepare("SELECT session_id, closed FROM lead_room_leads").all() as {
        session_id: string;
        closed: number;
      }[];
      expect(rows.every((r) => r.closed === 1)).toBe(true);
      const { sessions } = await h.call<{ sessions: { id: string }[] }>("sessions.list", {});
      for (const r of rows) expect(sessions.some((x) => x.id === r.session_id)).toBe(false);
      expect(h.db.prepare("SELECT COUNT(*) AS n FROM lead_reports WHERE told = 0").get()).toEqual({
        n: 0,
      });
      // The next start tries again, and this time it moves.
      await rooms(h).start!(h.ctx);
      expect(await leadOf(h, room.id)).not.toBeNull();
    });

    it("leaves closed rooms as they are", async () => {
      const { h, room, ids } = await legacyRoom();
      h.db.prepare("UPDATE rooms_rooms SET status = 'closed' WHERE id = ?").run(ids.roomId);
      await rooms(h).start!(h.ctx);
      expect(await leadOf(h, room.id)).toBeNull();
      expect(
        h.db.prepare("SELECT COUNT(*) AS n FROM lead_room_leads").get() as { n: number },
      ).toEqual({ n: 0 });
    });
  });
  describe("members added and removed (T-67)", () => {
    const ids = (h: { projectId: string }, room: Room) => ({
      projectId: h.projectId,
      roomId: room.id,
    });
    /** The room's lead calling a verb from its own session. */
    const asLead = (h: Awaited<ReturnType<typeof roomsHub>>, room: Room) =>
      h.ctx.as!("agent", { session: h.session(room, "lead") });

    it("the room's lead adds a member with its part: it starts as its role, its own, and the log says so", async () => {
      const h = await roomsHub();
      const room = await h.openRoom({ members: [] });
      const out = (await asLead(h, room).call!("rooms.addMember", {
        ...ids(h, room),
        name: "reviewer",
        role: "dev-hub:reviewer",
        part: "Review the parser fix; report to lead.",
        reason: "The fix needs a review.",
      })) as { room: Room };
      const member = out.room.members.find((m) => m.name === "reviewer")!;
      expect(member).toMatchObject({ role: "dev-hub:reviewer", part: expect.any(String) });
      const run = h.runOf(member.sessionId!);
      // Its join brief: the goal, its part, the members.
      const first = h.sentTo(member.sessionId!)[0]!;
      expect(first).toContain("Builder fixes, reviewer reviews.");
      expect(first).toContain("Your part:\nReview the parser fix; report to lead.");
      expect(JSON.stringify(run.options)).toContain("You review.");
      // The room's lead started it, so it steers it.
      const { sessions } = await h.call<{ sessions: { id: string; startedBy?: string | null }[] }>(
        "sessions.list",
        {},
      );
      expect(sessions.find((s) => s.id === member.sessionId)?.startedBy).toBe(
        h.session(room, "lead"),
      );
      // The log: one line by the lead, for the user, delivered to no one.
      const last = (await h.log(room.id)).at(-1)!;
      expect(last).toMatchObject({
        from: "lead",
        to: "user",
        recipients: {},
        change: {
          action: "added",
          member: "reviewer",
          role: "dev-hub:reviewer",
          reason: "The fix needs a review.",
        },
      });
      // Its session brief carries its part.
      const { brief } = await h.call<{ brief: string | null }>("rooms.sessionBrief", {
        ...ids(h, room),
        member: "reviewer",
        sessionId: member.sessionId!,
      });
      expect(brief).toContain("your part, its start");
    });

    it("the user and the main lead add members; other agents can't; names, roles and the limit are checked", async () => {
      const h = await roomsHub();
      const leadId = await h.startLead();
      const room = await h.openRoom();
      const add = (name: string, role = "dev-hub:builder") => ({
        ...ids(h, room),
        name,
        role,
      });
      // The main lead, from its current chat.
      await h.ctx.as!("agent", { session: leadId }).call!("rooms.addMember", add("b2"));
      // The user.
      await h.call("rooms.addMember", add("b3"));
      // A member, or an agent outside the room, can't.
      await expect(
        h.ctx.as!("agent", { session: h.session(room, "builder") }).call!(
          "rooms.addMember",
          add("b4"),
        ),
      ).rejects.toThrow(/only the room's lead, the main lead or the user/);
      await expect(h.agent("rooms.addMember", add("b4"))).rejects.toThrow(/only the room's lead/);
      await expect(h.call("rooms.addMember", add("b2"))).rejects.toThrow(/taken/);
      await expect(h.call("rooms.addMember", add("all"))).rejects.toThrow(/reserved/);
      await expect(h.call("rooms.addMember", add("x", "dev-hub:nope"))).rejects.toThrow(
        /hiring\.request/,
      );
      for (const n of [5, 6, 7, 8]) await h.call("rooms.addMember", add(`b${n}`));
      await expect(h.call("rooms.addMember", add("b9"))).rejects.toThrow(/the most at a time/);
      // A change by the main lead or the user reaches the room's lead.
      const log = await h.log(room.id);
      expect(log.filter((m) => m.change).map((m) => [m.from, m.to])).toEqual([
        ["main-lead", "lead"],
        ["user", "lead"],
        ["user", "lead"],
        ["user", "lead"],
        ["user", "lead"],
        ["user", "lead"],
      ]);
      await vi.waitFor(() =>
        expect(h.sentTo(h.session(room, "lead")).join("\n")).toContain(
          "The user added `b3` (dev-hub:builder) to the room.",
        ),
      );
    });

    it("an agent's add counts toward the loop guard and waits out a pause; the user's doesn't", async () => {
      const h = await roomsHub();
      await h.call("rooms.setPauseAfter", { pauseAfter: 2 });
      const room = await h.openRoom({ members: [] });
      const lead = asLead(h, room);
      await lead.call!("rooms.addMember", { ...ids(h, room), name: "a", role: "dev-hub:builder" });
      expect((await h.call<{ rooms: Room[] }>("rooms.list", {})).rooms[0]!.sincePerson).toBe(1);
      await lead.call!("rooms.addMember", { ...ids(h, room), name: "b", role: "dev-hub:builder" });
      expect((await h.call<{ rooms: Room[] }>("rooms.list", {})).rooms[0]!.status).toBe("paused");
      await expect(
        lead.call!("rooms.addMember", { ...ids(h, room), name: "c", role: "dev-hub:builder" }),
      ).rejects.toThrow(/paused/);
      const out = await h.call<{ room: Room }>("rooms.addMember", {
        ...ids(h, room),
        name: "c",
        role: "dev-hub:builder",
      });
      expect(out.room.members.map((m) => m.name)).toContain("c");
    });

    it("removing a member stops it, ends its key and what waits for it; its name and log stay", async () => {
      const h = await roomsHub();
      const room = await h.openRoom();
      const reviewer = h.session(room, "reviewer");
      const tools = await toolsOf(h.runOf(reviewer));
      const out = (await asLead(h, room).call!("rooms.removeMember", {
        ...ids(h, room),
        name: "reviewer",
        reason: "Its review is done.",
      })) as { room: Room; stopped: boolean };
      expect(out.stopped).toBe(true);
      expect(out.room.members.find((m) => m.name === "reviewer")?.removedAt).toBeTruthy();
      expect(h.runOf(reviewer).closed).toBe(true);
      // It can't post; it can't be posted to; `all` leaves it out.
      const posted = await tools.call("rooms_post", { to: "user", text: "x" });
      expect(posted.isError).toBe(true);
      await expect(
        h.call("rooms.post", { ...ids(h, room), to: "reviewer", text: "x" }),
      ).rejects.toThrow(/removed/);
      const all = await h.call<{ message: Message }>("rooms.post", {
        ...ids(h, room),
        to: "all",
        text: "Next",
      });
      expect(Object.keys(all.message.recipients).toSorted()).toEqual(["builder", "lead"]);
      await expect(
        h.call("rooms.addMember", { ...ids(h, room), name: "reviewer", role: "dev-hub:reviewer" }),
      ).rejects.toThrow(/taken/);
      await expect(h.call("rooms.removeMember", { ...ids(h, room), name: "lead" })).rejects.toThrow(
        /close the room/,
      );
      const change = (await h.log(room.id)).find((m) => m.change?.action === "removed")!;
      expect(change).toMatchObject({ from: "lead", change: { reason: "Its review is done." } });
      // Its brief no longer puts it in the room; close leaves it alone.
      const { brief } = await h.call<{ brief: string | null }>("rooms.sessionBrief", {
        ...ids(h, room),
        member: "reviewer",
        sessionId: reviewer,
      });
      expect(brief).toBeNull();
      await tools.client.close();
    });

    it("a message waiting for a member it removed is not delivered", async () => {
      const h = await roomsHub();
      const room = await h.openRoom();
      await h.call("rooms.setPauseAfter", { pauseAfter: 1 });
      // Paused: the next message waits.
      const { client, call } = await toolsOf(h.runOf(h.session(room, "builder")));
      await call("rooms_post", { to: "reviewer", text: "one" });
      await call("rooms_post", { to: "reviewer", text: "two" });
      expect((await h.log(room.id)).at(-1)!.recipients).toEqual({ reviewer: "waiting" });
      await h.call("rooms.removeMember", { ...ids(h, room), name: "reviewer" });
      await h.call("rooms.resume", ids(h, room));
      const two = (await h.log(room.id)).find((m) => m.text === "two")!;
      expect(two.recipients).toEqual({ reviewer: "not delivered" });
      await client.close();
    });
    it("a room's lead can't start rooms of its own; an agent's create starts members its room's lead steers", async () => {
      const h = await roomsHub();
      const room = await h.openRoom({ members: [] });
      await expect(
        asLead(h, room).call!("rooms.create", { projectId: h.projectId, title: "T", goal: "G" }),
      ).rejects.toThrow(/doesn't start rooms/);
      const { room: made } = await h.agent<{ room: Room }>("rooms.create", {
        projectId: h.projectId,
        title: "T2",
        goal: "G2",
        members: [{ name: "builder", role: "dev-hub:builder" }],
      });
      const { sessions } = await h.call<{ sessions: { id: string; startedBy?: string | null }[] }>(
        "sessions.list",
        {},
      );
      expect(sessions.find((s) => s.id === h.session(made, "builder"))?.startedBy).toBe(
        h.session(made, "lead"),
      );
    });

    it("a closed room takes no members; an agent's remove leaves a session the user loosened running", async () => {
      const h = await roomsHub();
      const room = await h.openRoom();
      await h.call("sessions.setPermissionMode", {
        id: h.session(room, "reviewer"),
        mode: "acceptEdits",
      });
      const out = (await asLead(h, room).call!("rooms.removeMember", {
        ...ids(h, room),
        name: "reviewer",
      })) as { room: Room; stopped: boolean };
      expect(out.stopped).toBe(false);
      expect(h.runOf(h.session(room, "reviewer")).closed).not.toBe(true);
      await h.call("rooms.close", ids(h, room));
      await expect(
        h.call("rooms.addMember", { ...ids(h, room), name: "late", role: "dev-hub:builder" }),
      ).rejects.toThrow(/closed/);
      await expect(
        h.call("rooms.removeMember", { ...ids(h, room), name: "builder" }),
      ).rejects.toThrow(/closed/);
    });

    it("the main lead's add counts once toward the loop guard: its delivery to the room's lead", async () => {
      const h = await roomsHub();
      const leadId = await h.startLead();
      const room = await h.openRoom({ members: [] });
      await h.ctx.as!("agent", { session: leadId }).call!("rooms.addMember", {
        ...ids(h, room),
        name: "b",
        role: "dev-hub:builder",
      });
      await vi.waitFor(async () =>
        expect((await h.call<{ rooms: Room[] }>("rooms.list", {})).rooms[0]!.sincePerson).toBe(1),
      );
    });
  });

  describe("the sessions of members who left are archived (T-96)", () => {
    type Session = { id: string; status: string; archivedAt?: string | null };
    type Hub = Awaited<ReturnType<typeof roomsHub>>;
    const sessionOf = async (h: Hub, id: string) =>
      (await h.call<{ sessions: Session[] }>("sessions.list", {})).sessions.find(
        (s) => s.id === id,
      )!;
    const archived = async (h: Hub, id: string) => Boolean((await sessionOf(h, id)).archivedAt);
    const idsOf = (h: Hub, room: Room) => ({ projectId: h.projectId, roomId: room.id });
    const restart = async (h: Hub) => {
      await h.rooms.start!(h.roomsCtx);
      await h.rooms.stop?.("shutdown");
    };

    it("a removed member's once it stopped; brought back by the person, it stays", async () => {
      const h = await roomsHub();
      const room = await h.openRoom();
      const builder = h.session(room, "builder");
      // Idle, so nothing but its place in the room keeps it from being archived.
      const reviewer = h.session(room, "reviewer");
      h.runOf(reviewer).push(sdk.init(`claude-${reviewer}`));
      h.runOf(reviewer).push(sdk.result());
      await vi.waitFor(async () => expect((await sessionOf(h, reviewer)).status).toBe("idle"));
      await h.call("rooms.removeMember", { ...idsOf(h, room), name: "builder" });
      await vi.waitFor(async () => expect(await archived(h, builder)).toBe(true));
      expect((await sessionOf(h, builder)).status).toBe("stopped");
      expect(await archived(h, reviewer)).toBe(false);
      // Once only: neither the room's next change nor a restart archives it again.
      await h.call("sessions.unarchive", { id: builder });
      await h.call("rooms.removeMember", { ...idsOf(h, room), name: "reviewer" });
      await vi.waitFor(async () => expect(await archived(h, reviewer)).toBe(true));
      await restart(h);
      expect(await archived(h, builder)).toBe(false);
      // The room's close is the end of them all.
      await h.call("rooms.close", idsOf(h, room));
      await vi.waitFor(async () => expect(await archived(h, builder)).toBe(true));
    });

    it("one still mid-turn (the user loosened it) only when its turn ends", async () => {
      const h = await roomsHub();
      const room = await h.openRoom();
      const builder = h.session(room, "builder");
      h.runOf(builder).push(sdk.init(`claude-${builder}`));
      await h.call("sessions.setPermissionMode", { id: builder, mode: "acceptEdits" });
      await h.ctx.as!("agent", { session: h.session(room, "lead") }).call!("rooms.removeMember", {
        ...idsOf(h, room),
        name: "builder",
      });
      await restart(h);
      expect(await sessionOf(h, builder)).toMatchObject({ status: "running", archivedAt: null });
      h.runOf(builder).push(sdk.result());
      await vi.waitFor(async () => expect(await archived(h, builder)).toBe(true));
    });

    it("every member's and the room lead's when the room closes, never the main lead's", async () => {
      const h = await roomsHub();
      const leadId = await h.startLead();
      const room = await h.openRoom();
      const old = await h.openRoom({ members: [] });
      // A room from before room leads: its `lead` is the main lead's chat, with no key.
      h.db
        .prepare(
          "UPDATE rooms_members SET session_id = ?, key = NULL WHERE room_id = ? AND name = 'lead'",
        )
        .run(leadId, old.id);
      await h.call("rooms.close", idsOf(h, old));
      await h.call("rooms.close", idsOf(h, room));
      for (const name of ["builder", "reviewer", "lead"]) {
        await vi.waitFor(async () =>
          expect(await archived(h, h.session(room, name)), name).toBe(true),
        );
      }
      expect(await archived(h, leadId)).toBe(false);
    });

    it("those removed before this change at the next start, not the others of a room closed then", async () => {
      const h = await roomsHub();
      const room = await h.openRoom();
      const [builder, reviewer] = [h.session(room, "builder"), h.session(room, "reviewer")];
      await h.call("sessions.stop", { id: builder });
      await h.call("sessions.stop", { id: reviewer });
      // The rows and the table as they stood before migration 006.
      h.db
        .prepare("UPDATE rooms_members SET removed_at = ?, key = NULL WHERE session_id = ?")
        .run(new Date().toISOString(), builder);
      h.db.prepare("UPDATE rooms_rooms SET status = 'closed' WHERE id = ?").run(room.id);
      h.db.exec("ALTER TABLE rooms_members DROP COLUMN session_archived");
      h.db
        .prepare("DELETE FROM _migrations WHERE feature = 'rooms' AND id = ?")
        .run("006-member-session-archived");
      migrate(h.db, h.features);
      await restart(h);
      expect(await archived(h, builder)).toBe(true);
      expect(await archived(h, reviewer)).toBe(false);
    });
  });

  describe("the lead is the person's only contact (T-81, room-one-chat.md)", () => {
    type Session = { id: string; status: string; unread?: boolean; contact?: string };
    const sessionOf = async (h: Awaited<ReturnType<typeof roomsHub>>, id: string) =>
      (await h.call<{ sessions: Session[] }>("sessions.list", {})).sessions.find(
        (s) => s.id === id,
      )!;
    const fromDevHub = async (h: Awaited<ReturnType<typeof roomsHub>>, roomId: string) =>
      (await h.log(roomId)).filter((m) => m.from === "dev-hub");
    const asLead = (h: Awaited<ReturnType<typeof roomsHub>>, room: Room) =>
      h.ctx.as!("agent", { session: h.session(room, "lead") });

    it("a member writes to the user only to answer the user's message to it", async () => {
      const h = await roomsHub();
      const room = await h.openRoom();
      const ids = { projectId: h.projectId, roomId: room.id };
      const builder = await toolsOf(h.runOf(h.session(room, "builder")));
      const refused = await builder.call("rooms_post", { to: "user", text: "Done" });
      expect(refused.isError).toBe(true);
      expect(refused.text).toMatch(/only the lead writes to the user; post to `lead`/);
      // #1 another member's message; #2 the user's to the reviewer; #3 the user's to builder.
      await builder.call("rooms_post", { to: "reviewer", text: "Please review" });
      await h.call("rooms.post", { ...ids, to: "reviewer", text: "Status?" });
      await h.call("rooms.post", { ...ids, to: "builder", text: "How far?" });
      for (const replyTo of [1, 2]) {
        const out = await builder.call("rooms_post", { to: "user", text: "x", replyTo });
        expect(out.isError, `replyTo ${replyTo}`).toBe(true);
      }
      const answer = await builder.call("rooms_post", { to: "user", text: "Half", replyTo: 3 });
      expect(answer.isError, answer.text).toBe(false);
      // Any number of answers; one to everyone counts too.
      expect(
        (await builder.call("rooms_post", { to: "user", text: "More", replyTo: 3 })).isError,
      ).toBe(false);
      await h.call("rooms.post", { ...ids, to: "all", text: "Everyone: report" });
      const toAll = (await h.log(room.id)).at(-1)!.seq;
      expect(
        (await builder.call("rooms_post", { to: "user", text: "Ok", replyTo: toAll })).isError,
      ).toBe(false);
      // The lead always writes to the user.
      const lead = await toolsOf(h.runOf(h.session(room, "lead")));
      expect((await lead.call("rooms_post", { to: "user", text: "Result" })).isError).toBe(false);
      await builder.client.close();
      await lead.client.close();
    });

    it("members start without questions; the lead keeps them; rooms open before get both at start", async () => {
      const h = await roomsHub();
      const room = await h.openRoom();
      const builder = h.session(room, "builder");
      const lead = h.session(room, "lead");
      expect((await sessionOf(h, builder)).contact).toBe("permissions");
      expect((await sessionOf(h, lead)).contact).toBe("asks");
      // As a room from before this change stands: both on `all`.
      await h.call("sessions.setContact", { id: builder, contact: "all" });
      await h.call("sessions.setContact", { id: lead, contact: "all" });
      await h.rooms.start!(h.roomsCtx);
      await h.rooms.stop?.("shutdown");
      expect((await sessionOf(h, builder)).contact).toBe("permissions");
      expect((await sessionOf(h, lead)).contact).toBe("asks");
    });

    it("a removed member's session, and a closed room's, is the person's again", async () => {
      const h = await roomsHub();
      const room = await h.openRoom();
      const ids = { projectId: h.projectId, roomId: room.id };
      await asLead(h, room).call!("rooms.removeMember", { ...ids, name: "builder" });
      await vi.waitFor(async () =>
        expect((await sessionOf(h, h.session(room, "builder"))).contact).toBe("all"),
      );
      expect((await sessionOf(h, h.session(room, "reviewer"))).contact).toBe("permissions");
      await h.call("rooms.close", ids);
      await vi.waitFor(async () =>
        expect((await sessionOf(h, h.session(room, "reviewer"))).contact).toBe("all"),
      );
      expect((await sessionOf(h, h.session(room, "lead"))).contact).toBe("all");
    });

    it("a message for the user makes the lead's session unread, unless a window shows it; a crew change doesn't", async () => {
      const h = await roomsHub();
      const room = await h.openRoom();
      const ids = { projectId: h.projectId, roomId: room.id };
      const lead = h.session(room, "lead");
      const leadTools = await toolsOf(h.runOf(lead));
      await h.call("sessions.markRead", { id: lead });
      await asLead(h, room).call!("rooms.addMember", {
        ...ids,
        name: "extra",
        role: "dev-hub:builder",
      });
      await new Promise((r) => setTimeout(r, 30));
      expect((await sessionOf(h, lead)).unread).toBe(false);
      await h.call("sessions.viewing", { window: "w", ids: [lead] });
      await leadTools.call("rooms_post", { to: "user", text: "Seen already" });
      await new Promise((r) => setTimeout(r, 30));
      expect((await sessionOf(h, lead)).unread).toBe(false);
      await h.call("sessions.viewing", { window: "w", ids: [] });
      await leadTools.call("rooms_post", { to: "user", text: "Decide, please" });
      await vi.waitFor(async () => expect((await sessionOf(h, lead)).unread).toBe(true));
      await leadTools.client.close();
    });

    it("what the lead writes as a turn ends reaches the user in the room, unless it posted to them itself (T-95)", async () => {
      const h = await roomsHub();
      const room = await h.openRoom();
      const lead = h.session(room, "lead");
      const run = h.runOf(lead);
      let turns = 0;
      /** One turn of the lead: its items, then its result. */
      const turn = (content: Record<string, unknown>[], post?: { isError: boolean }) => {
        const id = `m${++turns}`;
        run.push(sdk.assistant(id, content));
        if (post) run.push(sdk.toolResult(`p${turns}`, "answered", post));
        run.push(sdk.result(`r${turns}`));
      };
      const toUser = async () =>
        (await h.log(room.id)).filter((m) => m.to === "user" && !m.change).map((m) => m.text);
      run.push(sdk.init("claude-lead"));
      await h.call("sessions.markRead", { id: lead });
      turn([sdk.text("Looking."), sdk.text("Nothing runs right now.")]);
      await vi.waitFor(async () => expect(await toUser()).toEqual(["Nothing runs right now."]));
      await vi.waitFor(async () => expect((await sessionOf(h, lead)).unread).toBe(true));

      const post = (to = "user") =>
        sdk.toolUse(`p${turns + 1}`, "mcp__devhub__rooms_post", { to, text: "Result" });
      turn([post(), sdk.text("I posted the result.")], { isError: false });
      turn([]);
      run.push(sdk.assistant("failed", [sdk.text("Half a thou")]));
      run.push(sdk.result("r-failed", true));
      turn([post(), sdk.text("The post was refused: here it is.")], { isError: true });
      turn([post("builder"), sdk.text("The builder has it.")], { isError: false });
      const logged = [
        "Nothing runs right now.",
        "The post was refused: here it is.",
        "The builder has it.",
      ];
      await vi.waitFor(async () => expect(await toUser()).toEqual(logged));

      // The user writes into a running turn after the lead's post: the answer is a new word.
      run.push(sdk.assistant("mid", [post()]));
      run.push(sdk.toolResult(`p${turns + 1}`, "posted"));
      await vi.waitFor(async () => expect((await sessionOf(h, lead)).status).toBe("running"));
      await h.call("rooms.post", {
        projectId: h.projectId,
        roomId: room.id,
        to: "lead",
        text: "And Y?",
      });
      await vi.waitFor(() =>
        expect(h.sentTo(lead).at(-1)).toMatch(/reaches the user as your answer/),
      );
      run.push(sdk.assistant("mid-2", [sdk.text("Y is fine.")]));
      run.push(sdk.result("r-mid"));
      logged.push("Y is fine.");
      await vi.waitFor(async () => expect(await toUser()).toEqual(logged));

      // Words cut off by an interrupt aren't taken for the next turn's.
      run.push(sdk.assistant("cut", [sdk.text("I was about to")]));
      await vi.waitFor(async () => expect((await sessionOf(h, lead)).status).toBe("running"));
      await h.call("sessions.interrupt", { id: lead });
      run.push(sdk.result("r-cut", true));
      turn([]);
      turn([sdk.text("Back again.")]);
      logged.push("Back again.");
      await vi.waitFor(async () => expect(await toUser()).toEqual(logged));
      // A member's own closing text stays in its session.
      const builder = h.runOf(h.session(room, "builder"));
      builder.push(sdk.init("claude-builder"));
      builder.push(sdk.assistant("b1", [sdk.text("Half done.")]));
      builder.push(sdk.result());
      await vi.waitFor(async () =>
        expect((await sessionOf(h, h.session(room, "builder"))).status).toBe("idle"),
      );
      expect(await toUser()).toEqual(logged);
    });

    it("the user's answer to the lead's question stays in the room's log, and so does the reply to it (T-95)", async () => {
      const h = await roomsHub();
      const room = await h.openRoom();
      const lead = h.session(room, "lead");
      const run = h.runOf(lead);
      const ask = async (question: string) => {
        const asked = run.ask("AskUserQuestion", {
          questions: [
            {
              question,
              header: "Way",
              multiSelect: false,
              options: [
                { label: "Compare", description: "First compare" },
                { label: "Build", description: "Build now" },
              ],
            },
          ],
        });
        const { items } = await h.call<{ items: { kind: string; requestId?: string }[] }>(
          "sessions.transcript",
          { id: lead },
        );
        return { asked, requestId: items.findLast((i) => i.kind === "question")!.requestId };
      };
      run.push(sdk.init("claude-lead"));
      run.push(
        sdk.assistant("m1", [
          sdk.toolUse("p1", "mcp__devhub__rooms_post", { to: "user", text: "Two ways" }),
        ]),
      );
      run.push(sdk.toolResult("p1", "posted"));
      await vi.waitFor(async () => {
        const { items } = await h.call<{ items: { kind: string; status?: string }[] }>(
          "sessions.transcript",
          { id: lead },
        );
        expect(items.find((i) => i.kind === "tool")?.status).toBe("done");
      });
      const declined = await ask("Now?");
      await h.call("sessions.answer", {
        id: lead,
        requestId: declined.requestId,
        decision: "deny",
      });
      await declined.asked;
      const sent = h.sentTo(lead).length;
      run.push(sdk.assistant("m1b", [sdk.text("Two designs, side by side.")]));
      await vi.waitFor(async () =>
        expect(JSON.stringify(await h.call("sessions.transcript", { id: lead }))).toContain(
          "side by side",
        ),
      );
      h.db
        .prepare("UPDATE rooms_rooms SET status = 'paused', since_person = 3 WHERE id = ?")
        .run(room.id);
      const { asked, requestId } = await ask("Which way?\n\nTwo designs.");
      await h.call("sessions.answer", {
        id: lead,
        requestId,
        decision: "allow",
        answers: { "Which way?\n\nTwo designs.": "Step back and look at the whole" },
      });
      await asked;
      run.push(sdk.assistant("m2", [sdk.text("Seen as a whole, build the small one.")]));
      run.push(sdk.result());
      await vi.waitFor(async () =>
        expect(
          (await h.log(room.id))
            .filter((m) => !m.change)
            .map(({ from, to, text, recipients }) => ({ from, to, text, recipients })),
        ).toEqual([
          { from: "lead", to: "user", text: "Two designs, side by side.", recipients: {} },
          {
            from: "user",
            to: "lead",
            text: "Step back and look at the whole\nIn answer to: Which way?",
            recipients: {},
          },
          {
            from: "lead",
            to: "user",
            text: "Seen as a whole, build the small one.",
            recipients: {},
          },
        ]),
      );
      // Their word, as a post is: the paused room goes on.
      const { rooms } = await h.call<{ rooms: Room[] }>("rooms.list", { projectId: h.projectId });
      expect(rooms[0]).toMatchObject({ status: "open", sincePerson: 0 });
      // The lead had the answer from its question: no turn brings it again.
      expect(h.sentTo(lead)).toHaveLength(sent);
    });

    it("a message for the user in a room whose lead's session was deleted fails nothing", async () => {
      const h = await roomsHub();
      const room = await h.openRoom();
      await h.call("sessions.remove", { id: h.session(room, "lead") });
      const message = { from: "builder", to: "user", text: "Done", recipients: {} };
      await expect(
        h.rooms.on!["rooms.message"]!(
          { type: "rooms.message", roomId: room.id, message },
          h.roomsCtx,
        ),
      ).resolves.toBeUndefined();
    });

    it("a member's failure reaches the lead once, waits while paused and counts toward the guard; the lead's doesn't", async () => {
      const h = await roomsHub();
      const room = await h.openRoom();
      const ids = { projectId: h.projectId, roomId: room.id };
      const builder = h.session(room, "builder");
      const run = h.runOf(builder);
      run.push(sdk.init(`claude-${builder}`));
      await vi.waitFor(async () => expect((await sessionOf(h, builder)).status).toBe("running"));
      // Paused by the loop guard: the message waits.
      await h.call("rooms.setPauseAfter", { pauseAfter: 1 });
      h.db.prepare("UPDATE rooms_rooms SET status = 'paused' WHERE id = ?").run(room.id);
      run.fail(new Error("boom"));
      await vi.waitFor(async () => expect(await fromDevHub(h, room.id)).toHaveLength(1));
      const [told] = await fromDevHub(h, room.id);
      expect(told).toMatchObject({ to: "lead", recipients: { lead: "waiting" } });
      expect(told!.text).toMatch(/builder's session failed/);
      // Another change while it stays failed is no new failure, also after a restart.
      await h.call("sessions.rename", { id: builder, title: "builder again" });
      await h.rooms.stop?.("shutdown");
      await h.rooms.start!(h.roomsCtx);
      await h.call("sessions.rename", { id: builder, title: "builder once more" });
      await new Promise((r) => setTimeout(r, 30));
      expect(await fromDevHub(h, room.id)).toHaveLength(1);
      // Resumed: delivered, and counted.
      await h.call("rooms.setPauseAfter", { pauseAfter: 0 });
      await h.call("rooms.resume", ids);
      await vi.waitFor(async () =>
        expect((await fromDevHub(h, room.id))[0]!.recipients.lead).toBe("delivered"),
      );
      expect((await h.call<{ rooms: Room[] }>("rooms.list", {})).rooms[0]!.sincePerson).toBe(1);
      // The lead failing is the person's news: nothing posted.
      const leadRun = h.runOf(h.session(room, "lead"));
      leadRun.fail(new Error("lead boom"));
      await vi.waitFor(async () =>
        expect((await sessionOf(h, h.session(room, "lead"))).status).toBe("error"),
      );
      await new Promise((r) => setTimeout(r, 30));
      expect(await fromDevHub(h, room.id)).toHaveLength(1);
    });

    it("tells the lead when a message between members isn't delivered, not when the user's isn't", async () => {
      const h = await roomsHub();
      const room = await h.openRoom();
      await h.call("sessions.setPermissionMode", {
        id: h.session(room, "reviewer"),
        mode: "acceptEdits",
      });
      const { client, call } = await toolsOf(h.runOf(h.session(room, "builder")));
      await call("rooms_post", { to: "reviewer", text: "Review" });
      await vi.waitFor(async () => expect(await fromDevHub(h, room.id)).toHaveLength(1));
      expect((await fromDevHub(h, room.id))[0]!.text).toMatch(
        /#1 from builder to reviewer wasn't delivered/,
      );
      // The user's own message to a member that refuses it shows to the user: no word to the lead.
      await h.call("sessions.stop", { id: h.session(room, "reviewer") });
      await h.call("sessions.remove", { id: h.session(room, "reviewer") });
      await h.call("rooms.post", {
        projectId: h.projectId,
        roomId: room.id,
        to: "reviewer",
        text: "Still there?",
      });
      expect((await h.log(room.id)).at(-1)!.recipients).toEqual({ reviewer: "not delivered" });
      expect(await fromDevHub(h, room.id)).toHaveLength(1);
      await client.close();
    });
  });
});

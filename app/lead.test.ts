// The lead end to end, wired as the composition root wires it: real projects
// and sessions on a fake Agent SDK. Runs only while `lead` is installed, so
// removing the feature (app/package.json, its folder) keeps the suite green.

import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  agentRefusal,
  createEventBus,
  createFeatureSwitches,
  createRegistry,
  createVerbContext,
  migrate,
  resolveEnabled,
  openDatabase,
  type Feature,
  type HubEvent,
  type Verb,
} from "@dev-hub/core";
import { createApp } from "@dev-hub/core/server";
import { createSessionsFeature } from "@dev-hub/feature-sessions";
import { createFakeQuery } from "@dev-hub/feature-sessions/fake-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { installedNames, loadFeatures } from "./hub.ts";

/** The user's alone (not approve): core refuses it to agents for `agents: false` or a `secret`. */
const usersAlone = (v: Verb) => v.risk !== "approve" && agentRefusal(v) !== undefined;

// Runs only when the feature and everything it requires are installed.
const installed = await loadFeatures(installedNames());
const runs = (name: string) =>
  resolveEnabled(installed, [name]).features.some((f) => f.name === name);
const leadInstalled = runs("lead");

afterEach(() => vi.unstubAllEnvs());

async function leadHub() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-lead-e2e-")));
  const work = join(home, "work");
  mkdirSync(work);
  // Every feature's data (the library's folder too) stays in the scratch home.
  vi.stubEnv("DEV_HUB_HOME", home);
  const fake = createFakeQuery();
  const sessions = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
  // The lead's package is loaded by name, as the composition root does.
  const { createLeadFeature } = (await import("@dev-hub/feature-lead" as string)) as {
    createLeadFeature: (o: { dir: () => string }) => Feature;
  };
  const lead = createLeadFeature({ dir: () => join(home, "lead") });
  const others = await loadFeatures(
    installedNames().filter((n) => n !== "sessions" && n !== "lead"),
  );
  // What can run of them, as start-up resolves it (a feature missing a requirement is left out).
  const all = [...others, sessions, lead];
  const features = resolveEnabled(
    all,
    all.map((f) => f.name),
  ).features;
  // With the user's switches, as the composition root wires them.
  const file = join(home, "features.json");
  const switches = createFeatureSwitches({
    installed: features,
    defaults: features.map((f) => f.name),
    file,
  });
  const registry = createRegistry(features, { switches });
  const db = openDatabase(":memory:");
  migrate(db, features);
  const bus = createEventBus();
  const events: HubEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const ctx = createVerbContext({ registry, db, bus });
  const call = ctx.call!;
  const { project } = (await call("projects.add", { path: work })) as {
    project: { id: string };
  };
  return { home, fake, registry, db, bus, events, call, lead, work: project.id };
}

/** Starts the lead (an empty chat, no turn) and writes its first message, which starts Claude. */
async function talkToLead(h: Awaited<ReturnType<typeof leadHub>>) {
  const out = (await h.call("lead.start", {})) as { sessionId: string; folder: string };
  await h.call("sessions.send", { id: out.sessionId, text: "Hi" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  return out;
}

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

describe.skipIf(!leadInstalled)("the lead", () => {
  it("runs in its own folder with no built-in tools, strict MCP and the brief", async () => {
    const h = await leadHub();
    const out = await talkToLead(h);
    expect(out.folder).toBe(join(h.home, "lead"));
    expect(h.fake.runs).toHaveLength(1);
    const { options } = h.fake.runs.at(-1)!;
    expect(options.cwd).toBe(join(h.home, "lead"));
    // It asks the user with buttons and finds the tools it seldom needs with tool search;
    // auto memory is off (its notes are dev-hub's).
    expect(options.tools).toEqual(["AskUserQuestion", "ToolSearch"]);
    // Each of its 16 up-front verbs (LEAD_UP_FRONT) is a tool it gets in full: none misnamed.
    const { tools } = await (await toolsOf(h.fake.runs.at(-1)!)).client.listTools();
    expect(tools.filter((t) => t._meta?.["anthropic/alwaysLoad"])).toHaveLength(16);
    // Pre-allowed, it would skip canUseTool and return with no answers.
    expect(options.allowedTools).toBeUndefined();
    expect(await h.fake.runs.at(-1)!.allows("AskUserQuestion")).toBe(false);
    expect(options.settings).toEqual({ autoMemoryEnabled: false });
    expect(options.strictMcpConfig).toBe(true);
    expect((options.systemPrompt as { append: string }).append).toMatch(/# You are the lead/);
    for (const builtin of ["Read", "Edit", "Write", "Bash"])
      expect(await h.fake.runs.at(-1)!.allows(builtin)).toBe(false);
  });

  it("starts with an empty chat, no turn, until the user writes; resumes with nothing added", async () => {
    const h = await leadHub();
    const { sessionId } = (await h.call("lead.start", {})) as { sessionId: string };
    const read = async () =>
      (await h.call("sessions.transcript", { id: sessionId })) as {
        session: { status: string; title: string };
        items: { kind: string; text?: string }[];
      };
    expect(h.fake.runs).toHaveLength(0);
    expect(await read()).toMatchObject({ session: { status: "idle", title: "Lead" }, items: [] });

    await h.call("sessions.send", { id: sessionId, text: "Which projects can you see?" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.fake.runs).toHaveLength(1);
    expect(h.fake.runs[0]!.sent.map((m) => m.message.content)).toEqual([
      "Which projects can you see?",
    ]);
    const history = (await read()).items;
    expect(history.map((i) => i.kind)).toEqual(["user"]);

    expect(await h.call("lead.start", {})).toMatchObject({ sessionId, started: false });
    expect((await read()).items).toEqual(history);
    expect(h.fake.runs[0]!.sent).toHaveLength(1);
  });

  it("hides its folder from project lists, also one registered before projects could be hidden", async () => {
    const h = await leadHub();
    const ids = async (input: object) =>
      ((await h.call("projects.list", input)) as { projects: { id: string }[] }).projects.map(
        (p) => p.id,
      );
    // A lead folder already in the list, as a database from before this change has it.
    mkdirSync(join(h.home, "lead"));
    await h.call("projects.add", { path: join(h.home, "lead") });
    expect(await ids({})).toHaveLength(2);
    const { projectId } = (await h.call("lead.start", {})) as { projectId: string };
    expect(await ids({})).toEqual([h.work]);
    expect(await ids({ includeHidden: true })).toEqual([h.work, projectId]);
    expect(h.events).toContainEqual({
      type: "projects.updated",
      project: expect.objectContaining({ id: projectId, hidden: true }),
    });
  });

  it("has the registry's read and write verbs but the user's own (`agents: false`, a `secret`) as tools, no approve verb", async () => {
    const h = await leadHub();
    await talkToLead(h);
    const { client } = await toolsOf(h.fake.runs.at(-1)!);
    const { tools } = await client.listTools();
    const verbs = [...h.registry.verbs.values()];
    const expected = verbs
      .filter((v) => (v.risk === "read" || v.risk === "write") && !usersAlone(v))
      .map((v) => v.name.replace(/\./g, "_"));
    expect(tools.map((t) => t.name).sort()).toEqual(expected.sort());
    for (const v of verbs.filter((v) => v.risk === "approve" || usersAlone(v)))
      expect(tools.map((t) => t.name)).not.toContain(v.name.replace(/\./g, "_"));
    // A verb that takes a secret is the user's even if it forgot `agents: false`.
    expect(usersAlone({ name: "x.y", risk: "write", secret: ["key"] } as unknown as Verb)).toBe(
      true,
    );
    // Switching features is the user's: the lead's session never gets it.
    expect(h.registry.verbs.has("hub.setFeature")).toBe(true);
    expect(tools.map((t) => t.name)).not.toContain("hub_setFeature");
    await client.close();
  });

  it("reaches a project only once the user makes it visible, without a restart", async () => {
    const h = await leadHub();
    await talkToLead(h);
    const runs = h.fake.runs.length;
    const { client, call } = await toolsOf(h.fake.runs.at(-1)!);
    const before = await call("sessions_list", { projectId: h.work });
    expect(before.isError).toBe(true);
    await h.call("lead.setVisible", { projectIds: [h.work] });
    expect(await call("sessions_list", { projectId: h.work })).toEqual({
      isError: false,
      text: '{"sessions":[]}',
    });
    expect(h.fake.runs.length).toBe(runs);
    await client.close();
  });

  it("delegates: starts a session in a visible project, reads it, and can't answer its prompt", async () => {
    const h = await leadHub();
    await talkToLead(h);
    await h.call("lead.setVisible", { projectIds: [h.work] });
    const { client, call } = await toolsOf(h.fake.runs.at(-1)!);

    const started = await call("sessions_start", { projectId: h.work, prompt: "Add a README" });
    expect(started.isError).toBe(false);
    const { session } = JSON.parse(started.text) as { session: { id: string } };
    const worker = h.fake.runs.at(-1)!;
    expect(worker.options.cwd).toBe(join(h.home, "work"));
    expect(worker.options.permissionMode).toBe("default");
    expect(JSON.parse((await call("sessions_transcript", { id: session.id })).text)).toMatchObject({
      session: { id: session.id },
    });

    // Its permission prompt reaches the UI as an item of that session.
    void worker.ask("Write", { file_path: "README.md", content: "# hi" });
    await vi.waitFor(() =>
      expect(h.events).toContainEqual(
        expect.objectContaining({
          type: "sessions.item",
          sessionId: session.id,
          item: expect.objectContaining({ kind: "permission" }),
        }),
      ),
    );
    // The lead has no answer tool, and the server refuses an agent's answer.
    expect((await call("sessions_answer", { id: session.id })).isError).toBe(true);
    const { app } = createApp({ registry: h.registry, db: h.db, bus: h.bus });
    const res = await app.request("/api/verbs/sessions.answer", {
      method: "POST",
      body: JSON.stringify({ id: session.id }),
      headers: { "content-type": "application/json" },
    });
    expect(res.status).toBe(403);
    await client.close();
  });

  it("remembers: notes it writes reach a new chat's prompt, and forget drops the old chat", async () => {
    const h = await leadHub();
    const { sessionId: first } = await talkToLead(h);
    const { client, call } = await toolsOf(h.fake.runs.at(-1)!);
    const wrote = await call("lead_setNotes", { text: "- 2026-11-24: auth waits for 1.4" });
    expect(wrote.isError).toBe(false);
    expect(JSON.parse((await call("lead_notes", {})).text)).toMatchObject({
      text: "- 2026-11-24: auth waits for 1.4",
    });
    await client.close();

    const { sessionId: second } = (await h.call("lead.newChat", {})) as { sessionId: string };
    expect(second).not.toBe(first);
    await h.call("sessions.send", { id: second, text: "Morning" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const brief = (h.fake.runs.at(-1)!.options.systemPrompt as { append: string }).append;
    expect(brief).toContain("auth waits for 1.4");
    expect(brief).toContain(`Your previous chat was session ${first}`);
    const tools = await toolsOf(h.fake.runs.at(-1)!);
    expect(JSON.parse((await tools.call("lead_chat", {})).text)).toMatchObject({
      sessionId: first,
      messages: [{ from: "user", text: "Hi" }],
    });
    await tools.client.close();

    const { sessionId: third } = (await h.call("lead.newChat", { forget: true })) as {
      sessionId: string;
    };
    await h.call("sessions.send", { id: third, text: "Again" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const forgot = (h.fake.runs.at(-1)!.options.systemPrompt as { append: string }).append;
    expect(forgot).toContain("auth waits for 1.4");
    expect(forgot).not.toMatch(/previous chat was/);
  });

  it("knows the sessions it started (startedBy), and a session it didn't start can't write its notes", async () => {
    const h = await leadHub();
    const { sessionId: lead } = await talkToLead(h);
    await h.call("lead.setVisible", { projectIds: [h.work] });
    // The lead hears sessions' events, as core's runtime has it.
    const heard = createVerbContext({
      registry: h.registry,
      db: h.db,
      bus: h.bus,
      feature: "lead",
    });
    h.bus.subscribe((e) => void h.lead.on?.[e.type]?.(e, heard));
    const { client, call } = await toolsOf(h.fake.runs.at(-1)!);
    const started = await call("sessions_start", { projectId: h.work, prompt: "Add a README" });
    const { session } = JSON.parse(started.text) as { session: { id: string; startedBy: string } };
    expect(session.startedBy).toBe(lead);
    await h.call("sessions.start", { projectId: h.work, prompt: "The user's own" });
    const status = JSON.parse((await call("lead_status", {})).text) as {
      sessions: { id: string }[];
    };
    expect(status.sessions.map((s) => s.id)).toEqual([session.id]);
    // Its start prompt is the lead's; the person writing in it takes it over, until the lead
    // sends there again (T-112), its message labelled with the lead chat's title.
    const reports = async () =>
      (
        JSON.parse((await call("lead_status", {})).text) as {
          sessions: { reportsToLead: boolean }[];
        }
      ).sessions[0]!.reportsToLead;
    expect(await reports()).toBe(true);
    await h.call("sessions.send", { id: session.id, text: "I'll take it from here" });
    await vi.waitFor(async () => expect(await reports()).toBe(false));
    expect((await call("sessions_send", { id: session.id, text: "Go on" })).isError).toBe(false);
    await vi.waitFor(async () => expect(await reports()).toBe(true));
    await client.close();
    // The delegated session's own tools (a normal session) don't even offer lead_setNotes.
    const worker = await toolsOf(h.fake.runs.at(-2)!);
    expect((await worker.call("lead_setNotes", { text: "x" })).isError).toBe(true);
    await worker.client.close();
    expect(await h.call("lead.notes", {})).toMatchObject({ text: "" });
  });

  it("asks with buttons: waits for the user (Needs you) and goes on with the answer", async () => {
    const h = await leadHub();
    const { sessionId } = await talkToLead(h);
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
    const decision = h.fake.runs.at(-1)!.ask("AskUserQuestion", { questions });
    await vi.waitFor(async () =>
      expect(await h.call("lead.visible", {})).toMatchObject({
        lead: { sessionId, status: "waiting" },
      }),
    );
    const { items } = (await h.call("sessions.transcript", { id: sessionId })) as {
      items: { kind: string; requestId?: string }[];
    };
    const asked = items.find((i) => i.kind === "question")!;
    await h.call("sessions.answer", {
      id: sessionId,
      requestId: asked.requestId,
      decision: "allow",
      answers: { "Which project?": "web" },
    });
    expect(await decision).toMatchObject({
      behavior: "allow",
      updatedInput: { answers: { "Which project?": "web" } },
    });
  });

  it("can't delegate to its own folder", async () => {
    const h = await leadHub();
    const { projectId } = (await h.call("lead.start", {})) as { projectId: string };
    await expect(h.call("lead.setVisible", { projectIds: [projectId] })).rejects.toThrow(
      /own folder/,
    );
  });

  it.skipIf(!runs("library"))(
    "copies a library item into a visible project, not into one it can't see",
    async () => {
      const h = await leadHub();
      const hidden = join(h.home, "hidden");
      mkdirSync(hidden);
      const { project } = (await h.call("projects.add", { path: hidden })) as {
        project: { id: string };
      };
      const lib = join(h.home, "library");
      mkdirSync(join(lib, ".claude-plugin"), { recursive: true });
      writeFileSync(join(lib, ".claude-plugin", "plugin.json"), '{"name":"dev-hub"}');
      mkdirSync(join(lib, "agents"));
      writeFileSync(join(lib, "agents", "scout.md"), "---\nname: scout\ndescription: S\n---\n");
      await talkToLead(h);
      await h.call("lead.setVisible", { projectIds: [h.work] });
      const { client, call } = await toolsOf(h.fake.runs.at(-1)!);

      const input = { kind: "agent", name: "scout" };
      const refused = await call("library_copy", { ...input, projectId: project.id });
      expect(refused).toMatchObject({ isError: true, text: expect.stringMatching(/may reach/) });
      expect(existsSync(join(hidden, ".claude"))).toBe(false);
      const copied = await call("library_copy", { ...input, projectId: h.work });
      expect(copied.isError).toBe(false);
      expect(existsSync(join(h.home, "work", ".claude", "agents", "scout.md"))).toBe(true);
      // The visible project's personal library is the project's own: the lead may add to it.
      const front = "---\nname: front\ndescription: F\n---\n";
      const personal = { kind: "agent", scope: "personal", name: "front", content: front };
      const created = await call("harness_create", { ...personal, projectId: h.work });
      expect(created.isError).toBe(false);
      expect(created.text).toMatch(/personal:front/);
      const elsewhere = await call("harness_create", { ...personal, projectId: project.id });
      expect(elsewhere.text).toMatch(/may reach/);
      await client.close();
    },
  );

  it("keeps to the visible projects: other projects, ~/.claude and project-free verbs refused", async () => {
    const h = await leadHub();
    // Should a check fail, writes land in a scratch ~/.claude, not the user's.
    vi.stubEnv("CLAUDE_CONFIG_DIR", join(h.home, "claude-home"));
    mkdirSync(join(h.home, "claude-home"));
    const hidden = join(h.home, "hidden");
    mkdirSync(hidden);
    await h.call("projects.add", { path: hidden });
    await talkToLead(h);
    await h.call("lead.setVisible", { projectIds: [h.work] });
    const { client, call } = await toolsOf(h.fake.runs.at(-1)!);

    const listed = JSON.parse((await call("projects_list", {})).text) as {
      projects: { id: string }[];
    };
    expect(listed.projects.map((p) => p.id)).toEqual([h.work]);
    expect((await call("projects_add", { path: h.home })).text).toMatch(/isn't about one project/);

    if (h.registry.verbs.has("harness.create")) {
      const rule = { projectId: h.work, kind: "rule", name: "CLAUDE.md", content: "# x\n" };
      const user = await call("harness_create", { ...rule, scope: "user" });
      expect(user.text).toMatch(/~\/.claude/);
      expect((await call("harness_create", { ...rule, scope: "project" })).isError).toBe(false);
      const outside = await call("harness_write", {
        projectId: h.work,
        path: join(h.home, "claude-home", "CLAUDE.md"),
        content: "# y\n",
      });
      expect(outside.text).toMatch(/~\/.claude/);
      if (h.registry.verbs.has("library.plugins")) {
        // Every project loads the library: out of reach like ~/.claude.
        const skill = "---\nname: x\ndescription: X\n---\n";
        const lib = await call("harness_create", {
          projectId: h.work,
          kind: "skill",
          scope: "library",
          name: "x",
          content: skill,
        });
        expect(lib).toMatchObject({ isError: true });
        expect(lib.text).toMatch(/library/);
        const libraryFile = join(h.home, "library", "skills", "x", "SKILL.md");
        mkdirSync(dirname(libraryFile), { recursive: true });
        mkdirSync(join(h.home, "library", ".claude-plugin"));
        writeFileSync(
          join(h.home, "library", ".claude-plugin", "plugin.json"),
          '{"name":"dev-hub"}',
        );
        writeFileSync(libraryFile, skill);
        // Listed, so only its place keeps the write out.
        const listed = await h.call("harness.list", { projectId: h.work });
        expect(JSON.stringify(listed)).toContain("dev-hub:x");
        const edited = await call("harness_write", {
          projectId: h.work,
          path: libraryFile,
          content: skill.replace("X", "Y"),
        });
        expect(edited).toMatchObject({ isError: true });
        expect(readFileSync(libraryFile, "utf8")).toBe(skill);
      }
    }
    vi.unstubAllEnvs();
    await client.close();
  });

  type Makeup = {
    prompt: { mode: string; parts: { title: string; text: string | null }[] };
    firstMessage: unknown[];
    notes: string[];
    tools: { name: string; verb: string; description: string; parameters: object }[];
    builtIn: { only: string[] | null; except: string[] };
    model: string | null;
    effort: string | null;
  };
  const leadMakeup = async (h: Awaited<ReturnType<typeof leadHub>>) =>
    ((await h.call("hub.agentMakeup", { agent: "lead" })) as { makeup: Makeup }).makeup;
  /** The parts dev-hub wrote, joined as the agent gets them. */
  const told = (m: Makeup) =>
    m.prompt.parts.flatMap((p) => (p.text === null ? [] : [p.text])).join("\n\n");

  it("shows what it is made of: the prompt, tools, model and effort its chat really launches with", async () => {
    const h = await leadHub();
    // Before it has a chat: what its first one starts with.
    const before = await leadMakeup(h);
    expect(before.prompt.parts.map((p) => p.title)).toEqual([
      "Claude Code's system prompt",
      "Brief",
      "Notes",
      "Project notes index",
    ]);
    expect(before.notes.join(" ")).toMatch(/has no chat yet/);
    const { sessionId } = await talkToLead(h);
    const run = h.fake.runs.at(-1)!;
    const made = await leadMakeup(h);
    expect(made.notes.join(" ")).not.toMatch(/has no chat yet/);
    // dev-hub writes the lead no first message: its chat starts empty.
    expect(made.firstMessage).toEqual([]);

    // The parts in order are, word for word, the text the launch appended to Claude Code's prompt.
    expect(made.prompt.mode).toBe("append");
    expect(made.prompt.parts[0]).toMatchObject({
      title: "Claude Code's system prompt",
      text: null,
    });
    expect(told(made)).toBe((run.options.systemPrompt as { append: string }).append);
    expect(told(before)).toBe(told(made));
    // Its built-in tools, model and effort are the launch's.
    expect(made.builtIn).toEqual({ only: run.options.tools, except: [] });
    expect(made.model).toBe(run.options.model ?? null);
    expect(made.effort).toBe(run.options.effort ?? null);
    // Its tools are the ones its own server serves, with the same descriptions and fields.
    const { client } = await toolsOf(run);
    const { tools } = await client.listTools();
    await client.close();
    // Each runs unasked (dev-hub's guard hook allows what its server serves).
    for (const t of made.tools) expect(await run.allows(t.name), t.name).toBe(true);
    expect(
      made.tools.map((t) => ({
        name: t.name,
        description: t.description,
        fields: Object.keys((t.parameters as { properties?: object }).properties ?? {}),
      })),
    ).toEqual(
      tools.map((t) => ({
        name: `mcp__devhub__${t.name}`,
        description: t.description,
        fields: Object.keys(t.inputSchema.properties ?? {}),
      })),
    );
    // The floor: no approve verb, none that is the user's alone.
    for (const v of h.registry.verbs.values())
      if (v.risk === "approve" || v.agents === false)
        expect(made.tools.map((t) => t.verb)).not.toContain(v.name);

    // Model and effort follow the chat's own.
    await h.call("sessions.configure", { id: sessionId, model: "opus", effort: "high" });
    expect(await leadMakeup(h)).toMatchObject({ model: "opus", effort: "high" });
  });

  it("shows the notes and the previous chat as parts, and tools as the switches leave them", async () => {
    const h = await leadHub();
    const { sessionId: first } = await talkToLead(h);
    await h.call("lead.setNotes", { text: "- 2026-11-26: ship the make-up page" });
    await h.call("lead.newChat", {});
    const made = await leadMakeup(h);
    expect(made.prompt.parts.map((p) => p.title)).toEqual([
      "Claude Code's system prompt",
      "Brief",
      "Notes",
      "Project notes index",
      "Previous chat",
    ]);
    expect(made.prompt.parts[2]!.text).toContain("ship the make-up page");
    expect(made.prompt.parts[4]!.text).toContain(first);

    expect(made.tools.map((t) => t.verb)).toContain("sessions.start");
    await h.call("hub.setAgentTool", {
      agent: "lead",
      feature: "sessions",
      risk: "write",
      on: false,
    });
    const after = (await leadMakeup(h)).tools.map((t) => t.verb);
    expect(after).not.toContain("sessions.start");
    expect(after).toContain("sessions.list");
    // Its scope verb stays whatever the switches say.
    await h.call("hub.setAgentTool", { agent: "lead", feature: "lead", risk: "read", on: false });
    expect((await leadMakeup(h)).tools.map((t) => t.verb)).toContain("lead.visible");
  });
});

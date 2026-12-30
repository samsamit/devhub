import { existsSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agentAnswer,
  createEventBus,
  createRegistry,
  createVerbContext,
  defineFeature,
  defineVerb,
  migrate,
  openDatabase,
  type Feature,
  type HubEvent,
} from "@dev-hub/core";
import { createApp } from "@dev-hub/core/server";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { createLeadFeature } from "./manifest.ts";

type Call = { name: string; input: Record<string, unknown> };

/** Stand-ins for projects and sessions (lead reaches them only through verbs). */
function fakes() {
  const projects: { id: string; name: string; path: string; hidden: boolean }[] = [
    { id: "p1", name: "app", path: "/work/app", hidden: false },
    { id: "p2", name: "api", path: "/work/api", hidden: false },
  ];
  type FakeSession = {
    id: string;
    projectId: string;
    status: string;
    parentId: string | null;
    title: string;
    startedBy: string | null;
    updatedAt: string;
    createdAt: string;
  };
  const sessions = new Map<string, FakeSession>();
  /** Transcript items per session, for lead.chat. */
  const items = new Map<string, { kind: string; text?: string; at: string }[]>();
  const calls: Call[] = [];
  const verb = (
    name: string,
    run: (input: Record<string, unknown>) => unknown,
    risk: "read" | "write" = "write",
  ) =>
    defineVerb({
      name,
      risk,
      description: `${name}, faked for the lead's tests.`,
      input: z.record(z.string(), z.unknown()),
      output: z.unknown(),
      run: async (input) => {
        calls.push({ name, input });
        return run(input);
      },
    });
  const projectsFeature = defineFeature({
    name: "projects",
    description: "Projects, faked for the lead's tests.",
    verbs: [
      verb(
        "projects.list",
        ({ includeHidden }) => ({ projects: projects.filter((p) => includeHidden || !p.hidden) }),
        "read",
      ),
      verb("projects.add", ({ path, hidden }) => {
        const id = `p${projects.length + 1}`;
        const project = { id, name: "lead", path: String(path), hidden: hidden === true };
        projects.push(project);
        return { project };
      }),
      verb("projects.setHidden", ({ id, hidden }) => {
        const project = projects.find((p) => p.id === id)!;
        project.hidden = hidden === true;
        return { project };
      }),
    ],
  });
  const sessionsFeature = defineFeature({
    name: "sessions",
    description: "Sessions, faked for the lead's tests.",
    verbs: [
      verb("sessions.startWithProfile", ({ projectId }) => {
        const session: FakeSession = {
          id: `s${sessions.size + 1}`,
          projectId: String(projectId),
          status: "starting",
          parentId: null,
          title: "Lead",
          startedBy: null,
          updatedAt: "2026-11-24T10:00:00.000Z",
          createdAt: new Date().toISOString(),
        };
        sessions.set(session.id, session);
        return { session };
      }),
      verb("sessions.setProfile", ({ id }) => ({ session: sessions.get(String(id)) })),
      verb("sessions.send", ({ id }) => ({ session: sessions.get(String(id)) })),
      verb("sessions.rename", ({ id }) => ({ session: sessions.get(String(id)) })),
      verb("sessions.setPredecessor", ({ id }) => ({ session: sessions.get(String(id)) })),
      verb(
        "sessions.list",
        ({ projectId }) => ({
          sessions: [...sessions.values()].filter(
            (x) => projectId === undefined || x.projectId === projectId,
          ),
        }),
        "read",
      ),
      verb(
        "sessions.transcript",
        ({ id }) => ({
          session: { ...sessions.get(String(id))!, createdAt: "2026-11-23T09:00:00.000Z" },
          items: items.get(String(id)) ?? [],
        }),
        "read",
      ),
    ],
  });
  /** A session a lead chat (or no one) started in a project, as sessions_start makes it. */
  const delegate = (projectId: string, startedBy: string | null, status = "running") => {
    const id = `d${sessions.size + 1}`;
    sessions.set(id, {
      id,
      projectId,
      status,
      parentId: null,
      title: `Work ${id}`,
      startedBy,
      updatedAt: "2026-11-24T11:00:00.000Z",
      createdAt: new Date().toISOString(),
    });
    return id;
  };
  return { projects, sessions, items, calls, delegate, projectsFeature, sessionsFeature };
}

function hub(options: { extra?: Feature[] } = {}) {
  const f = fakes();
  const dir = join(realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-lead-"))), "lead");
  const lead = createLeadFeature({ dir: () => dir });
  const features = [f.projectsFeature, f.sessionsFeature, ...(options.extra ?? []), lead];
  const registry = createRegistry(features);
  const db = openDatabase(":memory:");
  migrate(db, features);
  const bus = createEventBus();
  const events: HubEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const ctx = createVerbContext({ registry, db, bus });
  return { ...f, dir, lead, ctx, registry, db, bus, events, call: ctx.call! };
}

const profileOf = (calls: Call[], name: string) =>
  calls.findLast((c) => c.name === name)?.input.profile as {
    appendSystemPrompt: string;
    scopeVerb: string;
    askUser?: boolean;
  };

describe("lead.start", () => {
  it("creates the lead's folder, registers it as a project and starts its session there", async () => {
    const h = hub();
    const out = await h.call("lead.start", {});
    expect(existsSync(h.dir)).toBe(true);
    expect(out).toEqual({ sessionId: "s1", projectId: "p3", folder: h.dir, started: true });
    expect(h.projects.at(-1)).toMatchObject({ id: "p3", path: h.dir, hidden: true });
    const start = h.calls.find((c) => c.name === "sessions.startWithProfile")!;
    // No first turn: the chat stays empty until the user writes.
    expect(start.input).toMatchObject({ projectId: "p3" });
    expect(start.input).not.toHaveProperty("prompt");
    expect(h.calls.filter((c) => c.name === "sessions.send")).toHaveLength(0);
    expect(profileOf(h.calls, "sessions.startWithProfile").scopeVerb).toBe("lead.visible");
    expect(h.calls.find((c) => c.name === "sessions.rename")?.input).toEqual({
      id: "s1",
      title: "Lead",
    });
  });

  it("names the lead as its agent, and renews a running lead's profile at start-up", async () => {
    const h = hub();
    await h.call("lead.start", {});
    expect(profileOf(h.calls, "sessions.startWithProfile")).toMatchObject({ agent: "lead" });
    // dev-hub restarts: the current lead session's stored profile gets the key again,
    // so a lead launched before tool switches follows them.
    await h.lead.start!(h.ctx);
    expect(h.calls.findLast((c) => c.name === "sessions.setProfile")?.input).toMatchObject({
      id: "s1",
      profile: { agent: "lead", scopeVerb: "lead.visible" },
    });
  });

  it("hides its folder from project lists, listed only with includeHidden", async () => {
    const h = hub();
    await h.call("lead.start", {});
    const ids = async (input: object) =>
      ((await h.call("projects.list", input)) as { projects: { id: string }[] }).projects.map(
        (p) => p.id,
      );
    expect(await ids({})).toEqual(["p1", "p2"]);
    expect(await ids({ includeHidden: true })).toEqual(["p1", "p2", "p3"]);
  });

  it("hides a lead project registered before projects could be hidden", async () => {
    const h = hub();
    await h.call("lead.start", {});
    h.projects[2]!.hidden = false; // As a database from before this change has it.
    expect(await h.call("lead.start", {})).toMatchObject({ projectId: "p3", started: false });
    expect(h.projects[2]).toMatchObject({ id: "p3", hidden: true });
    expect(h.calls.filter((c) => c.name === "projects.add")).toHaveLength(1);
  });

  it("hides an older lead folder at start-up, before the lead is opened again", async () => {
    const h = hub();
    const lead = h.registry.features.get("lead")!;
    await lead.start?.(h.ctx); // The lead never ran: nothing to hide, nothing added.
    expect(h.calls.map((c) => c.name)).toEqual([]);
    await h.call("lead.start", {});
    h.projects[2]!.hidden = false; // As a database from before this change has it.
    const sessionsStarted = h.calls.filter((c) => c.name.startsWith("sessions.start")).length;
    await lead.start?.(h.ctx);
    expect(h.projects[2]).toMatchObject({ id: "p3", hidden: true });
    expect(h.calls.filter((c) => c.name.startsWith("sessions.start"))).toHaveLength(
      sessionsStarted,
    );
  });

  it("resumes the same session later: refreshes its brief and sends the prompt", async () => {
    const h = hub();
    await h.call("lead.start", {});
    const again = await h.call("lead.start", { prompt: "What's up?" });
    expect(again).toMatchObject({ sessionId: "s1", started: false });
    expect(h.calls.filter((c) => c.name === "sessions.startWithProfile")).toHaveLength(1);
    expect(h.calls.filter((c) => c.name === "projects.add")).toHaveLength(1);
    expect(h.calls.find((c) => c.name === "sessions.setProfile")?.input.id).toBe("s1");
    expect(h.calls.find((c) => c.name === "sessions.send")?.input).toEqual({
      id: "s1",
      text: "What's up?",
    });
  });

  it("resumes a lead with history without sending anything new", async () => {
    const h = hub();
    await h.call("lead.start", {});
    h.calls.length = 0;
    expect(await h.call("lead.start", {})).toMatchObject({ sessionId: "s1", started: false });
    const names = h.calls.map((c) => c.name);
    expect(names).not.toContain("sessions.send");
    expect(names.filter((n) => n.startsWith("sessions.start"))).toEqual([]);
  });

  it("starts a new session when the old one was deleted", async () => {
    const h = hub();
    await h.call("lead.start", {});
    h.sessions.clear();
    const { sessionId, started } = (await h.call("lead.start", { prompt: "Hi" })) as {
      sessionId: string;
      started: boolean;
    };
    expect(started).toBe(true);
    // It continues the deleted chat: it steers the work that one started. (The fake's ids
    // count the sessions it holds, so the new chat reuses the deleted chat's id here.)
    expect(h.calls.findLast((c) => c.name === "sessions.setPredecessor")?.input).toEqual({
      id: sessionId,
      predecessor: "s1",
    });
  });

  it("sums up every enabled feature in a line of its brief and leaves a disabled one out", async () => {
    const extra = defineFeature({
      name: "tickets",
      description: "Tickets the user tracks, with a distinctive description.",
      summary: "Tickets, in short.",
      verbs: [],
    });
    const on = hub({ extra: [extra] });
    await on.call("lead.start", {});
    const brief = profileOf(on.calls, "sessions.startWithProfile").appendSystemPrompt;
    expect(brief).toContain("- **tickets**: Tickets, in short.");
    // The whole description waits for hub_features, the tools for tool search.
    expect(brief).not.toContain(extra.description);
    expect(brief).toMatch(/hub_features/);
    expect(brief).toMatch(/ToolSearch/);
    expect(brief).toMatch(/can't do/);

    const off = hub();
    await off.call("lead.start", {});
    const without = profileOf(off.calls, "sessions.startWithProfile").appendSystemPrompt;
    expect(without).not.toContain(extra.description);
    expect(without).not.toContain("**tickets**");
  });
});

describe("which projects the lead sees", () => {
  it("is none at first, then what lead.setVisible sets, with names and folders", async () => {
    const h = hub();
    expect(await h.call("lead.visible", {})).toEqual({ projectIds: [], projects: [], lead: null });
    await h.call("lead.start", {});
    expect(await h.call("lead.setVisible", { projectIds: ["p2", "p2"] })).toEqual({
      projectIds: ["p2"],
    });
    expect(await h.call("lead.visible", {})).toEqual({
      projectIds: ["p2"],
      projects: [{ id: "p2", name: "api", path: "/work/api" }],
      lead: { projectId: "p3", sessionId: "s1", status: "starting", unread: false },
    });
    expect(h.events).toContainEqual({ type: "lead.visibleChanged", projectIds: ["p2"] });
  });

  it("forgets a deleted lead session", async () => {
    const h = hub();
    await h.call("lead.start", {});
    h.sessions.clear();
    expect(await h.call("lead.visible", {})).toMatchObject({
      lead: { projectId: "p3", sessionId: null, status: null },
    });
  });

  it("gives the lead session's status, for the sidebar's Lead entry", async () => {
    const h = hub();
    await h.call("lead.start", {});
    h.sessions.get("s1")!.status = "waiting";
    expect(await h.call("lead.visible", {})).toMatchObject({
      lead: { sessionId: "s1", status: "waiting" },
    });
  });

  it("never sees its own folder, even one ticked before it became the lead's", async () => {
    const h = hub();
    h.projects.push({ id: "p9", name: "lead", path: h.dir, hidden: false });
    await h.call("lead.setVisible", { projectIds: ["p1", "p9"] });
    mkdirSync(h.dir, { recursive: true });
    expect(await h.call("lead.start", {})).toMatchObject({ projectId: "p9" });
    expect(h.projects.at(-1)).toMatchObject({ id: "p9", hidden: true });
    expect(await h.call("lead.visible", {})).toMatchObject({ projectIds: ["p1"] });
  });

  it("drops a project removed from dev-hub", async () => {
    const h = hub();
    await h.call("lead.setVisible", { projectIds: ["p1", "p2"] });
    h.projects.splice(0, 1);
    expect(await h.call("lead.visible", {})).toMatchObject({ projectIds: ["p2"] });
  });

  it("refuses an unknown project and the lead's own folder", async () => {
    const h = hub();
    await h.call("lead.start", {});
    await expect(h.call("lead.setVisible", { projectIds: ["nope"] })).rejects.toThrow(/no project/);
    await expect(h.call("lead.setVisible", { projectIds: ["p3"] })).rejects.toThrow(/own folder/);
  });
});

describe("only the user starts the lead and chooses what it sees", () => {
  it("is an approve verb to set the projects and `agents: false` to start: agents are refused", async () => {
    const h = hub();
    expect(h.registry.verbs.get("lead.setVisible")?.risk).toBe("approve");
    expect(h.registry.verbs.get("lead.start")).toMatchObject({ risk: "write", agents: false });
    const agent = h.ctx.as!("agent");
    await expect(agent.call!("lead.setVisible", { projectIds: ["p1"] })).rejects.toThrow(
      /user's call/,
    );
    await expect(agent.call!("lead.start", {})).rejects.toThrow(/user's to call/);
    expect(h.calls.some((c) => c.name === "sessions.startWithProfile")).toBe(false);
  });

  it("refuses both from agents over HTTP (devhub mcp, devhub inside a session)", async () => {
    const h = hub();
    const { app } = createApp({ registry: h.registry, db: h.db, bus: h.bus });
    const post = (name: string, body: unknown) =>
      app.request(`/api/verbs/${name}`, {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
      });
    expect((await post("lead.setVisible", { projectIds: ["p1"] })).status).toBe(403);
    const start = await post("lead.start", {});
    expect(start.status).toBe(403);
    expect(await start.json()).toMatchObject({
      ok: false,
      error: expect.stringMatching(/user.s to call/),
    });
  });
});

/** The lead's chat calling, as its in-session tools do: an agent, as that session. */
const asSession = (h: ReturnType<typeof hub>, session: string) =>
  h.ctx.as!("agent", { session }).call!;

describe("the lead asks with buttons", () => {
  it("starts with AskUserQuestion in its profile, and keeps it on every refresh", async () => {
    const h = hub();
    await h.call("lead.start", {});
    expect(profileOf(h.calls, "sessions.startWithProfile").askUser).toBe(true);
    await h.call("lead.start", {});
    expect(profileOf(h.calls, "sessions.setProfile").askUser).toBe(true);
    const brief = profileOf(h.calls, "sessions.setProfile").appendSystemPrompt;
    expect(brief).toContain("AskUserQuestion");
    expect(brief).toMatch(/ask again when the user is back/);
  });
});

describe("the lead's notes", () => {
  it("are empty at first, then the text lead.setNotes wrote and its date", async () => {
    const h = hub();
    expect(await h.call("lead.notes", {})).toEqual({ text: "", at: null, by: null });
    const out = (await h.call("lead.setNotes", { text: "- 2026-11-24: auth waits" })) as {
      at: string;
    };
    expect(await h.call("lead.notes", {})).toEqual({
      text: "- 2026-11-24: auth waits",
      at: out.at,
      by: "user",
    });
    expect(h.events).toContainEqual({
      type: "lead.notesChanged",
      text: "- 2026-11-24: auth waits",
      at: out.at,
      by: "user",
    });
  });

  it("refresh the stored profile, as the user, with only the text changed", async () => {
    const h = hub();
    await h.call("lead.start", {});
    h.calls.length = 0;
    // The lead's own chat writes them; sessions.setProfile is the user's alone.
    await asSession(h, "s1")("lead.setNotes", { text: "Prefers small PRs" });
    const profile = profileOf(h.calls, "sessions.setProfile");
    expect(h.calls.find((c) => c.name === "sessions.setProfile")?.input.id).toBe("s1");
    expect(profile.appendSystemPrompt).toContain("Prefers small PRs");
    expect(profile).toMatchObject({ scopeVerb: "lead.visible", askUser: true });
  });

  it("can't change the profile's scope verb or askUser: the input is the text alone", async () => {
    const h = hub();
    await h.call("lead.start", {});
    await asSession(h, "s1")("lead.setNotes", {
      text: "x",
      scopeVerb: "evil.scope",
      askUser: false,
      profile: { scopeVerb: "evil.scope" },
    });
    expect(profileOf(h.calls, "sessions.setProfile")).toMatchObject({
      scopeVerb: "lead.visible",
      askUser: true,
    });
  });

  it("hold at most 200 lines and 25 KB", async () => {
    const h = hub();
    await expect(
      h.call("lead.setNotes", { text: Array(201).fill("- item").join("\n") }),
    ).rejects.toThrow(/201 lines, more than 200/);
    await expect(h.call("lead.setNotes", { text: "x".repeat(25 * 1024 + 1) })).rejects.toThrow(
      /more than 25 KB/,
    );
    await h.call("lead.setNotes", { text: Array(200).fill("- item").join("\n") });
    expect(((await h.call("lead.notes", {})) as { text: string }).text.split("\n")).toHaveLength(
      200,
    );
  });

  it("refuse agents other than the lead's own sessions", async () => {
    const h = hub();
    await h.call("lead.start", {});
    const other = h.delegate("p1", null);
    await expect(asSession(h, other)("lead.setNotes", { text: "x" })).rejects.toThrow(
      /only the lead's own sessions/,
    );
    // An agent with no calling session (the CLI or `devhub mcp` inside a session).
    await expect(h.ctx.as!("agent").call!("lead.setNotes", { text: "x" })).rejects.toThrow(
      /only the lead's own sessions/,
    );
    expect(await h.call("lead.notes", {})).toEqual({ text: "", at: null, by: null });
  });

  it("change by find-and-replace edits, all or none, and give agents a short reply", async () => {
    const h = hub();
    await h.call("lead.setNotes", { text: "- auth waits\n- small PRs" });
    await h.call("lead.setNotes", { edits: [{ find: "auth waits", replace: "auth done" }] });
    expect(await h.call("lead.notes", {})).toMatchObject({ text: "- auth done\n- small PRs" });
    await expect(
      h.call("lead.setNotes", {
        edits: [
          { find: "small", replace: "tiny" },
          { find: "gone", replace: "x" },
        ],
      }),
    ).rejects.toThrow("edit 2 of 2: its find text isn't in the notes");
    await expect(
      h.call("lead.setNotes", { text: "x", edits: [{ find: "a", replace: "b" }] }),
    ).rejects.toThrow(/not both/);
    await expect(h.call("lead.setNotes", {})).rejects.toThrow(/text or edits/);
    expect(await h.call("lead.notes", {})).toMatchObject({ text: "- auth done\n- small PRs" });
    const verb = h.ctx.verb!("lead.setNotes")!;
    const out = await h.call("lead.setNotes", { text: "a\nbc" });
    expect(agentAnswer(verb, out, {})).toEqual({
      saved: true,
      at: (out as { at: string }).at,
      chars: 4,
      lines: 2,
    });
  });

  it("say the lead changed them when one of its chats wrote them", async () => {
    const h = hub();
    await h.call("lead.start", {});
    await asSession(h, "s1")("lead.setNotes", { text: "Prefers small PRs" });
    expect(await h.call("lead.notes", {})).toMatchObject({ by: "lead" });
  });

  it("reach the brief of lead.start, with their date", async () => {
    const h = hub();
    const { at } = (await h.call("lead.setNotes", { text: "Auth rewrite waits" })) as {
      at: string;
    };
    await h.call("lead.start", {});
    const brief = profileOf(h.calls, "sessions.startWithProfile").appendSystemPrompt;
    expect(brief).toContain(`Last changed ${at}:\n\nAuth rewrite waits`);
    expect(brief).toMatch(/call `lead_notes`/);
    expect(brief).not.toMatch(/previous chat was/);
  });
});

describe("the lead's project notes (T-40)", () => {
  /** The lead started (s1), seeing p1 only. */
  async function started() {
    const h = hub();
    await h.call("lead.start", {});
    await h.call("lead.setVisible", { projectIds: ["p1"] });
    return h;
  }

  it("are empty at first, then what was written, when and by whom, per project", async () => {
    const h = await started();
    expect(await h.call("lead.projectNotes", { projectId: "p1" })).toEqual({
      projectId: "p1",
      text: "",
      at: null,
      by: null,
    });
    const out = (await asSession(h, "s1")("lead.setProjectNotes", {
      projectId: "p1",
      text: "- PRs go to dev",
    })) as { at: string };
    expect(await h.call("lead.projectNotes", { projectId: "p1" })).toEqual({
      projectId: "p1",
      text: "- PRs go to dev",
      at: out.at,
      by: "lead",
    });
    expect(h.events).toContainEqual({
      type: "lead.projectNotesChanged",
      projectId: "p1",
      text: "- PRs go to dev",
      at: out.at,
      by: "lead",
    });
    // The user writes any project's, one the lead doesn't see included.
    await h.call("lead.setProjectNotes", { projectId: "p2", text: "api: frozen" });
    expect(await h.call("lead.projectNotes", { projectId: "p2" })).toMatchObject({
      text: "api: frozen",
      by: "user",
    });
    // Each project's apart, and apart from the general notes.
    expect(await h.call("lead.projectNotes", { projectId: "p1" })).toMatchObject({
      text: "- PRs go to dev",
    });
    expect(await h.call("lead.notes", {})).toMatchObject({ text: "" });
    // A small change by edits.
    await asSession(h, "s1")("lead.setProjectNotes", {
      projectId: "p1",
      edits: [{ find: "dev", replace: "main" }],
    });
    expect(await h.call("lead.projectNotes", { projectId: "p1" })).toMatchObject({
      text: "- PRs go to main",
    });
  });

  it("aren't readable or writable by any agent for a project the lead doesn't see", async () => {
    const h = await started();
    await h.call("lead.setProjectNotes", { projectId: "p2", text: "secret plans" });
    await expect(asSession(h, "s1")("lead.projectNotes", { projectId: "p2" })).rejects.toThrow(
      /doesn't see project p2/,
    );
    await expect(
      asSession(h, "s1")("lead.setProjectNotes", { projectId: "p2", text: "x" }),
    ).rejects.toThrow(/doesn't see project p2/);
    // A session in p2 and an agent with no session (the CLI) neither.
    const there = h.delegate("p2", null);
    await expect(asSession(h, there)("lead.projectNotes", { projectId: "p2" })).rejects.toThrow(
      /doesn't see project p2/,
    );
    await expect(
      h.ctx.as!("agent").call!("lead.projectNotes", { projectId: "p2" }),
    ).rejects.toThrow(/doesn't see project p2/);
    // Unticking a project takes its notes out of the lead's reach at once.
    await asSession(h, "s1")("lead.projectNotes", { projectId: "p1" });
    await h.call("lead.setVisible", { projectIds: [] });
    await expect(asSession(h, "s1")("lead.projectNotes", { projectId: "p1" })).rejects.toThrow(
      /doesn't see project p1/,
    );
    expect(await h.call("lead.projectNotes", { projectId: "p2" })).toMatchObject({
      text: "secret plans",
    });
  });

  it("are written only by the user and the lead's own chats", async () => {
    const h = await started();
    const other = h.delegate("p1", "s1");
    await expect(
      asSession(h, other)("lead.setProjectNotes", { projectId: "p1", text: "x" }),
    ).rejects.toThrow(/only the lead's own sessions/);
    await expect(
      h.ctx.as!("agent").call!("lead.setProjectNotes", { projectId: "p1", text: "x" }),
    ).rejects.toThrow(/only the lead's own sessions/);
    // Another session may read them while the lead sees its project.
    expect(await asSession(h, other)("lead.projectNotes", { projectId: "p1" })).toMatchObject({
      text: "",
    });
  });

  it("aren't written by a subsession of a lead chat", async () => {
    const h = await started();
    h.sessions.set("sub", { ...h.sessions.get("s1")!, id: "sub", parentId: "s1" });
    await expect(
      asSession(h, "sub")("lead.setProjectNotes", { projectId: "p1", text: "x" }),
    ).rejects.toThrow(/only the lead's own sessions/);
    await expect(asSession(h, "sub")("lead.setNotes", { text: "x" })).rejects.toThrow(
      /only the lead's own sessions/,
    );
  });

  it("of a project still ticked but removed or hidden aren't readable by agents", async () => {
    const h = await started();
    await h.call("lead.setProjectNotes", { projectId: "p1", text: "kept" });
    h.projects[0]!.hidden = true;
    await expect(
      h.ctx.as!("agent").call!("lead.projectNotes", { projectId: "p1" }),
    ).rejects.toThrow(/doesn't see project p1/);
    expect(await h.call("lead.projectNotes", { projectId: "p1" })).toMatchObject({
      text: "kept",
    });
  });

  it("refuse an unknown project and the lead's own folder, and hold the same caps", async () => {
    const h = await started();
    await expect(h.call("lead.setProjectNotes", { projectId: "nope", text: "x" })).rejects.toThrow(
      /no project with id "nope"/,
    );
    await expect(h.call("lead.setProjectNotes", { projectId: "p3", text: "x" })).rejects.toThrow(
      /no project with id "p3"/,
    );
    await expect(
      h.call("lead.setProjectNotes", {
        projectId: "p1",
        text: Array(201).fill("- item").join("\n"),
      }),
    ).rejects.toThrow(/201 lines, more than 200/);
    await expect(
      h.call("lead.setProjectNotes", { projectId: "p1", text: "x".repeat(25 * 1024 + 1) }),
    ).rejects.toThrow(/more than 25 KB/);
  });

  it("stay when the project is removed from dev-hub", async () => {
    const h = await started();
    await h.call("lead.setProjectNotes", { projectId: "p2", text: "api: frozen" });
    h.projects.splice(1, 1);
    expect(await h.call("lead.projectNotes", { projectId: "p2" })).toMatchObject({
      text: "api: frozen",
    });
  });

  it("are indexed in the lead's prompt (the projects it sees with notes), not inlined", async () => {
    const h = await started();
    await h.call("lead.setProjectNotes", {
      projectId: "p1",
      text: "## Conventions\n\n- PRs go to dev\n- never touch the release branch",
    });
    await h.call("lead.setProjectNotes", { projectId: "p2", text: "api: frozen" });
    // Writing them renews the lead's stored profile, as the general notes do.
    const brief = profileOf(h.calls, "sessions.setProfile").appendSystemPrompt;
    const { at } = (await h.call("lead.projectNotes", { projectId: "p1" })) as { at: string };
    expect(brief).toContain("## Projects with notes, as of this chat's launch");
    expect(brief).toContain(`- app (p1), changed ${at}: Conventions`);
    expect(brief).not.toContain("never touch the release branch");
    // A project the lead doesn't see isn't named in it.
    expect(brief).not.toContain("api");
    expect(brief).toMatch(/read its notes with `lead_projectNotes`/);
    // Unticked, a project drops out of the index the lead's next launch gets.
    await h.call("lead.setVisible", { projectIds: [] });
    expect(profileOf(h.calls, "sessions.setProfile").appendSystemPrompt).toContain(
      "(no project you see has notes yet)",
    );
  });

  it("are verbs kept to one project", async () => {
    const h = hub();
    expect(h.registry.verbs.get("lead.projectNotes")).toMatchObject({
      risk: "read",
      scope: { project: "projectId" },
    });
    expect(h.registry.verbs.get("lead.setProjectNotes")).toMatchObject({
      risk: "write",
      scope: { project: "projectId" },
    });
  });
});

describe("lead.newChat", () => {
  it("starts an empty chat that has the notes and names the chat before it", async () => {
    const h = hub();
    await h.call("lead.start", {});
    await h.call("lead.setNotes", { text: "Keep PRs small" });
    h.calls.length = 0;
    const out = await h.call("lead.newChat", {});
    expect(out).toMatchObject({ sessionId: "s2", started: true });
    const start = h.calls.find((c) => c.name === "sessions.startWithProfile")!;
    expect(start.input).not.toHaveProperty("prompt");
    expect(h.calls.some((c) => c.name === "sessions.send")).toBe(false);
    const brief = profileOf(h.calls, "sessions.startWithProfile").appendSystemPrompt;
    expect(brief).toContain("Keep PRs small");
    expect(brief).toContain("Your previous chat was session s1");
    // It continues the old chat: it steers the work that one started.
    expect(h.calls.find((c) => c.name === "sessions.setPredecessor")?.input).toEqual({
      id: "s2",
      predecessor: "s1",
    });
    expect(await h.call("lead.visible", {})).toMatchObject({ lead: { sessionId: "s2" } });
    expect(await h.call("lead.status", {})).toMatchObject({
      chat: { sessionId: "s2" },
      previousChat: "s1",
    });
    // Later refreshes keep the pointer.
    await h.call("lead.start", {});
    expect(profileOf(h.calls, "sessions.setProfile").appendSystemPrompt).toContain(
      "Your previous chat was session s1",
    );
  });

  it("with forget, keeps the notes but leaves the old chat out", async () => {
    const h = hub();
    await h.call("lead.start", {});
    await h.call("lead.setNotes", { text: "Keep PRs small" });
    await h.call("lead.newChat", { forget: true });
    const brief = profileOf(h.calls, "sessions.startWithProfile").appendSystemPrompt;
    expect(brief).toContain("Keep PRs small");
    expect(brief).not.toMatch(/previous chat was/);
    expect(await h.call("lead.status", {})).toMatchObject({ previousChat: null });
    await expect(h.call("lead.chat", {})).rejects.toThrow(/no previous lead chat/);
    // Forgetting is about memory: the new chat still steers the work the old one started.
    expect(h.calls.findLast((c) => c.name === "sessions.setPredecessor")?.input).toEqual({
      id: "s2",
      predecessor: "s1",
    });
  });

  it("is the user's alone", async () => {
    const h = hub();
    expect(h.registry.verbs.get("lead.newChat")).toMatchObject({ risk: "write", agents: false });
    await h.call("lead.start", {});
    await expect(asSession(h, "s1")("lead.newChat", {})).rejects.toThrow(/user's to call/);
    expect(h.calls.filter((c) => c.name === "sessions.startWithProfile")).toHaveLength(1);
  });
});

describe("lead.status", () => {
  it("lists only sessions lead chats started, in visible projects, not stopped", async () => {
    const h = hub();
    await h.call("lead.start", {});
    await h.call("lead.setVisible", { projectIds: ["p1"] });
    const mine = h.delegate("p1", "s1");
    h.delegate("p1", null); // The user's own.
    h.delegate("p2", "s1"); // A project the lead no longer sees.
    h.delegate("p1", "s1", "stopped");
    // An archived one is out of the lead's list, like a stopped one.
    const archived = h.delegate("p1", "s1");
    Object.assign(h.sessions.get(archived)!, { archivedAt: "2026-12-01T00:00:00.000Z" });
    h.delegate("p1", "elsewhere"); // Another session's.
    const { sessionId: next } = (await h.call("lead.newChat", {})) as { sessionId: string };
    const fromNew = h.delegate("p1", next, "waiting");
    const out = (await h.call("lead.status", {})) as { sessions: { id: string }[] };
    expect(out).toMatchObject({ chat: { sessionId: next }, previousChat: "s1" });
    expect(out.sessions.map((s) => s.id)).toEqual([mine, fromNew]);
    expect(out.sessions[1]).toMatchObject({ status: "waiting", startedBy: next, projectId: "p1" });
  });

  it("is a free-scoped read, callable by the lead", async () => {
    const h = hub();
    for (const name of ["lead.status", "lead.chat", "lead.notes"])
      expect(h.registry.verbs.get(name)).toMatchObject({ risk: "read", scope: "free" });
    expect(h.registry.verbs.get("lead.setNotes")).toMatchObject({ risk: "write", scope: "free" });
    await h.call("lead.start", {});
    expect(await asSession(h, "s1")("lead.status", {})).toMatchObject({
      chat: { sessionId: "s1" },
    });
  });
});

describe("lead.chat", () => {
  it("reads the previous chat's messages, and any lead chat by id", async () => {
    const h = hub();
    await h.call("lead.start", {});
    h.items.set("s1", [
      { kind: "user", text: "Which project for auth?", at: "2026-11-23T09:01:00.000Z" },
      { kind: "tool", at: "2026-11-23T09:01:30.000Z" },
      { kind: "assistant", text: "api, after the release.", at: "2026-11-23T09:02:00.000Z" },
    ]);
    await h.call("lead.newChat", {});
    const expected = {
      sessionId: "s1",
      createdAt: "2026-11-23T09:00:00.000Z",
      messages: [
        { from: "user", text: "Which project for auth?", at: "2026-11-23T09:01:00.000Z" },
        { from: "lead", text: "api, after the release.", at: "2026-11-23T09:02:00.000Z" },
      ],
    };
    expect(await asSession(h, "s2")("lead.chat", {})).toEqual(expected);
    expect(await h.call("lead.chat", { id: "s1" })).toEqual(expected);
  });

  it("reads no chat from before the user's last forget, the old pointer from status neither", async () => {
    const h = hub();
    await h.call("lead.start", {});
    h.delegate("p1", "s1"); // lead.status names s1 as this session's starter.
    await new Promise((resolve) => setTimeout(resolve, 2));
    const { sessionId: next } = (await h.call("lead.newChat", { forget: true })) as {
      sessionId: string;
    };
    await expect(asSession(h, next)("lead.chat", { id: "s1" })).rejects.toThrow(
      /asked you to forget chat s1/,
    );
    await new Promise((resolve) => setTimeout(resolve, 2));
    // A chat after the forget is readable again, and points to the one before it.
    await h.call("lead.newChat", {});
    expect(await h.call("lead.chat", {})).toMatchObject({ sessionId: next });
  });

  it("refuses a session outside the lead's project", async () => {
    const h = hub();
    await h.call("lead.start", {});
    const other = h.delegate("p1", "s1");
    await expect(h.call("lead.chat", { id: other })).rejects.toThrow(
      /isn't one of the lead's chats/,
    );
    await expect(h.call("lead.chat", { id: "nope" })).rejects.toThrow(/isn't one/);
    expect(h.calls.some((c) => c.name === "sessions.transcript")).toBe(false);
  });
});

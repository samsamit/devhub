// The lead's wake at the verb seam (durable-lead spec, 3): projects and
// sessions are stand-ins that emit sessions' events on the bus; the lead runs
// in core's feature runtime, so its `on` handlers hear them as in dev-hub.

import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEventBus,
  createFeatureRuntime,
  createRegistry,
  createVerbContext,
  defineFeature,
  defineVerb,
  openDatabase,
  type DatabaseSync,
  type HubEvent,
} from "@dev-hub/core";
import { createApp } from "@dev-hub/core/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { createLeadFeature } from "./manifest.ts";
import { roomLeadProfile } from "./room-lead.ts";
import { SETTLE_MS } from "./wake.ts";

type Session = {
  id: string;
  projectId: string;
  status: string;
  parentId: string | null;
  title: string;
  startedBy: string | null;
  updatedAt: string;
  createdAt: string;
};
type Item = Record<string, unknown> & { kind: string };
type Limits = Record<string, { status: string; resetsAt: string | null } | null>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(new Date("2026-11-24T12:00:00.000Z"));
});
afterEach(() => vi.useRealTimers());

/** Lets queued handlers and verb calls run (no timers pass). */
const drain = async () => {
  for (let i = 0; i < 100; i++) await Promise.resolve();
};
/** The settle window passes, and what it started runs. */
const settle = async () => {
  await vi.advanceTimersByTimeAsync(SETTLE_MS);
  await drain();
};

async function hub(db: DatabaseSync = openDatabase(":memory:"), dir?: string) {
  const projects = [
    { id: "p1", name: "app", path: "/work/app", hidden: false },
    { id: "p2", name: "api", path: "/work/api", hidden: false },
  ];
  const sessions = new Map<string, Session>();
  const items = new Map<string, Item[]>();
  const sends: { id: string; text: string; from?: string }[] = [];
  /** What sessions.setProfile was called with, in order. */
  const profiles: Record<string, unknown>[] = [];
  /** The usage limits sessions.account answers, and what it was asked. */
  const state = { limits: {} as Limits, asked: [] as Record<string, unknown>[] };
  const control = { fail: false };
  const bus = createEventBus();
  const events: HubEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const verb = (
    name: string,
    run: (input: Record<string, unknown>) => unknown,
    risk: "read" | "write" = "write",
  ) =>
    defineVerb({
      name,
      risk,
      scope: "free",
      description: `${name}, faked for the wake's tests.`,
      input: z.record(z.string(), z.unknown()),
      output: z.unknown(),
      run: async (input) => run(input),
    });
  const move = (id: string, status: string) => {
    const s = sessions.get(id)!;
    s.status = status;
    bus.emit({ type: "sessions.upserted", session: { ...s } });
  };
  const projectsFeature = defineFeature({
    name: "projects",
    description: "Projects, faked.",
    verbs: [
      verb(
        "projects.list",
        ({ includeHidden }) => ({ projects: projects.filter((p) => includeHidden || !p.hidden) }),
        "read",
      ),
      verb("projects.add", ({ path, hidden }) => {
        const project = { id: `p${projects.length + 1}`, name: "lead", path: String(path) };
        projects.push({ ...project, hidden: hidden === true });
        return { project };
      }),
      verb("projects.setHidden", ({ id }) => ({ project: projects.find((p) => p.id === id) })),
    ],
  });
  const newSession = (
    projectId: string,
    title: string,
    startedBy: string | null,
    status: string,
  ) => {
    const id = `s${sessions.size + 1}`;
    sessions.set(id, {
      id,
      projectId,
      status,
      parentId: null,
      title,
      startedBy,
      updatedAt: "2026-11-24T11:00:00.000Z",
      createdAt: "2026-11-24T11:00:00.000Z",
    });
    return id;
  };
  const sessionsFeature = defineFeature({
    name: "sessions",
    description: "Sessions, faked.",
    verbs: [
      verb("sessions.startWithProfile", ({ projectId }) => ({
        session: sessions.get(newSession(String(projectId), "Lead", null, "idle")),
      })),
      verb("sessions.setProfile", (input) => {
        profiles.push(input);
        return { session: sessions.get(String(input.id)) };
      }),
      verb("sessions.rename", ({ id }) => ({ session: sessions.get(String(id)) })),
      verb("sessions.send", ({ id, text, from }) => {
        if (control.fail) throw new Error("refused: dev-hub is shutting down");
        const label = typeof from === "string" ? from : undefined;
        sends.push({ id: String(id), text: String(text), ...(label ? { from: label } : {}) });
        const item = { id: `u${sends.length}`, kind: "user", text, ...(from ? { from } : {}) };
        bus.emit({ type: "sessions.item", sessionId: id, item });
        move(String(id), "running");
        return { session: sessions.get(String(id)) };
      }),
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
        ({ id }) => ({ session: sessions.get(String(id)), items: items.get(String(id)) ?? [] }),
        "read",
      ),
      verb(
        "sessions.pending",
        () => ({
          requests: [...items].flatMap(([sessionId, list]) =>
            list.filter((i) => i.status === "pending").map((item) => ({ sessionId, item })),
          ),
        }),
        "read",
      ),
      verb(
        "sessions.account",
        (input) => {
          state.asked.push(input);
          return { limits: state.limits };
        },
        "read",
      ),
    ],
  });
  const leadDir = dir ?? join(realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-wake-"))), "lead");
  const lead = createLeadFeature({ dir: () => leadDir });
  const registry = createRegistry([]);
  const runtime = createFeatureRuntime({ registry, db, bus });
  await runtime.apply([projectsFeature, sessionsFeature, lead]);
  const ctx = createVerbContext({ registry, db, bus });
  const call = (name: string, input: object = {}) => ctx.call!(name, input);
  return {
    db,
    dir: leadDir,
    bus,
    events,
    sessions,
    items,
    sends,
    profiles,
    state,
    runtime,
    registry,
    call,
    move,
    newSession,
    wakes: () => sends.filter((s) => s.from === "dev-hub"),
    get fail() {
      return control.fail;
    },
    set fail(on: boolean) {
      control.fail = on;
    },
    /** The lead, started, seeing app and api; returns its session id. */
    async lead() {
      const { sessionId } = (await call("lead.start")) as { sessionId: string };
      await call("lead.setVisible", { projectIds: ["p1", "p2"] });
      return sessionId;
    },
    /** A session the lead (or `by`) started in `projectId`, running. */
    delegate(by: string | null, projectId = "p1", title = "Fix the test") {
      return newSession(projectId, title, by, "running");
    },
    /** The person writes in a session. */
    personWrites: (id: string) => call("sessions.send", { id, text: "Hi" }),
  };
}

describe("a feature switched while the lead's chat runs", () => {
  it("renews its brief at once, and has its chat take it before its next turn", async () => {
    const h = await hub();
    const id = await h.lead();
    const before = h.profiles.length;
    const tasks = defineFeature({
      name: "tasks",
      description: "Tasks: a list per project.",
      verbs: [],
    });
    await h.runtime.apply([...h.registry.features.values(), tasks]);
    await drain();
    const renewed = h.profiles.slice(before);
    expect(renewed).toEqual([
      {
        id,
        profile: expect.objectContaining({
          appendSystemPrompt: expect.stringContaining("Tasks: a list per project."),
        }),
        restart: true,
      },
    ]);
  });
});

describe("which status changes make a report", () => {
  it("idle, waiting and error each make one, with what the session said", async () => {
    const h = await hub();
    const lead = await h.lead();
    const a = h.delegate(lead, "p1", "Finish");
    const b = h.delegate(lead, "p2", "Ask");
    const c = h.delegate(lead, "p1", "Fail");
    h.items.set(a, [{ kind: "assistant", text: "Updated the changelog." }]);
    // A report gives a question's heading, its first line (T-114).
    h.items.set(b, [
      { kind: "question", status: "pending", questions: [{ question: "Which?\n\nTwo ways." }] },
    ]);
    h.items.set(c, [{ kind: "system", text: "Claude Code exited." }]);
    h.move(a, "idle");
    h.move(b, "waiting");
    h.move(c, "error");
    await settle();
    expect(h.wakes()).toHaveLength(1);
    const text = h.wakes()[0]!.text;
    expect(text).toMatch(/^\[dev-hub · 3 sessions reported\]/);
    expect(text).toContain(
      `"Finish" (session ${a}, project app): finished:\n    > Updated the changelog.`,
    );
    expect(text).toContain(
      `"Ask" (session ${b}, project api): asks the person (still waiting): Which?`,
    );
    expect(text).not.toContain("Two ways.");
    expect(text).toContain(`"Fail" (session ${c}, project app): failed: Claude Code exited.`);
    expect(text).toContain("Go on only with what they already asked for");
    expect(h.wakes()[0]!.id).toBe(lead);
  });

  it("makes none for a repeated status, a stop, running, a subagent or a session the lead didn't start", async () => {
    const h = await hub();
    const lead = await h.lead();
    const mine = h.delegate(lead);
    h.move(mine, "idle");
    await settle();
    expect(h.wakes()).toHaveLength(1);
    h.move(lead, "idle");
    // The same status again (each settled turn emits it twice): no new report.
    h.move(mine, "idle");
    const stopped = h.delegate(lead);
    h.move(stopped, "stopped");
    const theirs = h.delegate(null);
    h.move(theirs, "idle");
    const sub = h.delegate(lead);
    h.sessions.get(sub)!.parentId = mine;
    h.move(sub, "idle");
    await settle();
    expect(h.wakes()).toHaveLength(1);
  });

  it("lets a newer status replace an untold report: waiting, then idle, is one line", async () => {
    const h = await hub();
    const lead = await h.lead();
    const a = h.delegate(lead);
    h.move(a, "waiting");
    h.move(a, "running");
    h.move(a, "idle");
    await settle();
    expect(h.wakes()).toHaveLength(1);
    expect(h.wakes()[0]!.text).toMatch(/1 session reported/);
    expect(h.wakes()[0]!.text).toContain(": finished");
  });
});

describe("the person steps in (T-112)", () => {
  /** The lead sends into a session as its in-session tools do: labelled with its chat's title. */
  const leadSends = (h: Awaited<ReturnType<typeof hub>>, id: string) =>
    h.call("sessions.send", { id, text: "Go on", from: "Lead" });
  const reports = async (h: Awaited<ReturnType<typeof hub>>) =>
    ((await h.call("lead.status")) as { sessions: { id: string; reportsToLead: boolean }[] })
      .sessions;

  it("a session the person wrote in wakes the lead no more, until the lead sends there again", async () => {
    const h = await hub();
    const lead = await h.lead();
    const a = h.delegate(lead);
    // A report not yet told when the person steps in: they read it where they are.
    h.move(lead, "running");
    h.move(a, "idle");
    await h.personWrites(a);
    // Only a lead chat's own message takes it back: not dev-hub's, not another agent's.
    await h.call("sessions.send", { id: a, text: "go on", from: "dev-hub" });
    await h.call("sessions.send", { id: a, text: "a note", from: "Review" });
    await drain();
    expect(await reports(h)).toEqual([expect.objectContaining({ id: a, reportsToLead: false })]);
    h.move(a, "waiting");
    h.move(a, "error");
    h.move(lead, "idle");
    await settle();
    expect(h.wakes().filter((w) => w.id === lead)).toHaveLength(0);
    expect(h.events.findLast((e) => e.type === "lead.wakeChanged")).toMatchObject({ held: 0 });
    // The lead sends there again: its next turn ending reports.
    await leadSends(h, a);
    await drain();
    expect(await reports(h)).toEqual([expect.objectContaining({ id: a, reportsToLead: true })]);
    h.move(a, "idle");
    await settle();
    expect(h.wakes().filter((w) => w.id === lead)).toHaveLength(1);
  });

  it("the session's start prompt and dev-hub's or another agent's messages aren't the person stepping in", async () => {
    const h = await hub();
    const lead = await h.lead();
    const a = h.delegate(lead);
    const prompt = { id: "p0", kind: "user", text: "Fix the test" };
    h.items.set(a, [prompt]);
    h.bus.emit({ type: "sessions.item", sessionId: a, item: prompt });
    await h.call("sessions.send", { id: a, text: "go on", from: "dev-hub" });
    await h.call("sessions.send", { id: a, text: "a note", from: "Review" });
    h.move(a, "idle");
    await settle();
    expect(h.wakes().filter((w) => w.id === lead)).toHaveLength(1);
  });

  it("a message in its subagent (the session's own prompt to it) doesn't take it over", async () => {
    const h = await hub();
    const lead = await h.lead();
    const a = h.delegate(lead);
    const sub = h.delegate(null);
    h.sessions.get(sub)!.parentId = a;
    h.bus.emit({ type: "sessions.item", sessionId: sub, item: { id: "u9", kind: "user" } });
    h.move(a, "idle");
    await settle();
    expect(h.wakes().filter((w) => w.id === lead)).toHaveLength(1);
  });
});

describe("the batched turn", () => {
  it("leaves out a question answered before delivery, and keeps one still pending", async () => {
    const h = await hub();
    const lead = await h.lead();
    const question = (text: string, status: string) => [
      { kind: "question", status, questions: [{ question: text }] },
    ];
    const answered = h.delegate(lead, "p1", "Answered");
    h.move(lead, "running");
    h.items.set(answered, question("Tabs?", "pending"));
    h.move(answered, "waiting");
    await settle();
    h.items.set(answered, question("Tabs?", "answered"));
    h.move(answered, "running");
    h.move(lead, "idle");
    await settle();
    // Nothing else to tell: no wake at all, and none held.
    expect(h.wakes()).toHaveLength(0);
    expect(await h.call("lead.wakeGuard")).toMatchObject({ held: 0, count: 0 });

    h.items.set(answered, question("Spaces?", "pending"));
    h.move(answered, "waiting");
    // This one asks twice: itself, and through its subagent, which holds that request.
    const open = h.delegate(lead, "p1", "Open");
    const sub = h.delegate(null);
    h.sessions.get(sub)!.parentId = open;
    h.items.set(open, question("Which port?", "pending"));
    h.items.set(sub, [
      { kind: "permission", status: "pending", toolName: "Bash", input: { command: "pnpm test" } },
    ]);
    h.move(open, "waiting");
    await drain();
    h.items.set(answered, question("Spaces?", "answered"));
    h.move(answered, "running");
    // A forked subagent's own request leaves its parent running: not the parent's question.
    const fork = h.delegate(null);
    h.sessions.get(fork)!.parentId = answered;
    h.items.set(fork, question("Fork?", "pending"));
    await settle();
    expect(h.wakes()).toHaveLength(1);
    const text = h.wakes()[0]!.text;
    expect(text).toMatch(/1 session reported/);
    expect(text).toContain(
      `"Open" (session ${open}, project app): asks the person (still waiting): Which port?; permission to use Bash: {"command":"pnpm test"}`,
    );
    expect(text).not.toContain("Spaces?");
    expect(text).toContain(`Still working: "Answered" (session ${answered}, project app): running`);
  });

  it("waits the settle window, so sessions finishing together make one turn", async () => {
    const h = await hub();
    const lead = await h.lead();
    const a = h.delegate(lead);
    const b = h.delegate(lead);
    h.move(a, "idle");
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 1000);
    expect(h.wakes()).toHaveLength(0);
    h.move(b, "idle");
    await settle();
    expect(h.wakes()).toHaveLength(1);
    expect(h.wakes()[0]!.text).toMatch(/2 sessions reported/);
  });

  it("tells each report once", async () => {
    const h = await hub();
    const lead = await h.lead();
    h.move(h.delegate(lead), "idle");
    await settle();
    h.move(lead, "idle");
    await settle();
    expect(h.wakes()).toHaveLength(1);
  });

  it("names the sessions still working", async () => {
    const h = await hub();
    const lead = await h.lead();
    const busy = h.delegate(lead, "p2", "Still going");
    h.move(h.delegate(lead), "idle");
    await settle();
    expect(h.wakes()[0]!.text).toContain(
      `Still working: "Still going" (session ${busy}, project api): running.`,
    );
  });

  it("sends nothing while the lead is starting, running or waiting; its turn ending flushes", async () => {
    for (const busy of ["starting", "running", "waiting"]) {
      const h = await hub();
      const lead = await h.lead();
      h.move(lead, busy);
      h.move(h.delegate(lead), "idle");
      await settle();
      expect(h.wakes()).toHaveLength(0);
      h.move(lead, "idle");
      await settle();
      expect(h.wakes()).toHaveLength(1);
    }
  });

  it("wakes a lead whose chat failed with the next report: sessions.send resumes it", async () => {
    const h = await hub();
    const lead = await h.lead();
    h.move(lead, "error");
    h.move(h.delegate(lead), "idle");
    await settle();
    expect(h.wakes()).toHaveLength(1);
    expect(h.wakes()[0]!.id).toBe(lead);
  });

  it("holds reports when the lead's chat fails mid-turn; the next report or lead.resumeWakes sends them", async () => {
    for (const via of ["report", "resume"]) {
      const h = await hub();
      const lead = await h.lead();
      h.move(lead, "running");
      h.move(h.delegate(lead, "p1", "First"), "idle");
      await settle(); // held: the lead is working
      h.move(lead, "error");
      await settle();
      // The failure itself resends nothing: dev-hub doesn't retry into a chat that just failed.
      expect(h.wakes()).toHaveLength(0);
      expect(await h.call("lead.wakeGuard")).toMatchObject({ held: 1, paused: false });
      if (via === "report") {
        h.move(h.delegate(lead, "p1", "Second"), "idle");
        await settle();
      } else {
        await h.call("lead.resumeWakes");
      }
      expect(h.wakes()).toHaveLength(1);
      expect(h.wakes()[0]!.text).toContain('"First"');
      expect(await h.call("lead.wakeGuard")).toMatchObject({ held: 0 });
    }
  });

  it("drops a report from a project the lead no longer sees", async () => {
    const h = await hub();
    const lead = await h.lead();
    h.move(h.delegate(lead, "p2"), "idle");
    await h.call("lead.setVisible", { projectIds: ["p1"] });
    await settle();
    expect(h.wakes()).toHaveLength(0);
    // Dropped, not held: ticking it again sends nothing either.
    await h.call("lead.setVisible", { projectIds: ["p1", "p2"] });
    h.move(lead, "idle");
    await settle();
    expect(h.wakes()).toHaveLength(0);
  });
});

describe("restarts", () => {
  it("tell-once holds across a restart, and a restart wakes no one by itself", async () => {
    const db = openDatabase(":memory:");
    const first = await hub(db);
    const lead = await first.lead();
    const a = first.delegate(lead);
    first.move(a, "idle");
    await settle();
    expect(first.wakes()).toHaveLength(1);
    await first.runtime.stop();

    const second = await hub(db, first.dir);
    // The same sessions, as sessions' store would give them after a restart.
    for (const s of first.sessions.values()) second.sessions.set(s.id, { ...s });
    await settle();
    second.move(lead, "idle");
    second.move(a, "idle");
    await settle();
    expect(second.wakes()).toHaveLength(0);
  });

  it("the start hook sends reports left from a shutdown", async () => {
    const db = openDatabase(":memory:");
    const first = await hub(db);
    const lead = await first.lead();
    const a = first.delegate(lead);
    // A delegated turn ends while dev-hub closes: recorded, not sent.
    const stopping = first.runtime.stop();
    first.move(a, "idle");
    await stopping;
    await settle();
    expect(first.wakes()).toHaveLength(0);

    const second = await hub(db, first.dir);
    for (const s of first.sessions.values()) second.sessions.set(s.id, { ...s });
    await settle();
    expect(second.wakes()).toHaveLength(1);
    expect(second.wakes()[0]!.text).toContain(`session ${a}`);
  });
});

describe("after a restart that resumed sessions (docs/specs/restart-resume.md 5)", () => {
  const resumed = (h: Awaited<ReturnType<typeof hub>>, ids: string[]) =>
    h.bus.emit({
      type: "sessions.resumed",
      sessions: ids.map((id) => {
        const s = h.sessions.get(id)!;
        return { id, title: s.title, projectId: s.projectId };
      }),
    });

  it("wakes the lead once with the sessions it can see, leaving out its own chat", async () => {
    const h = await hub();
    const lead = await h.lead();
    await h.call("lead.setVisible", { projectIds: ["p1"] });
    const a = h.delegate(lead, "p1", "Fix the test");
    const b = h.newSession("p1", "Write the docs", null, "stopped");
    const hidden = h.newSession("p2", "Hidden work", null, "stopped");
    resumed(h, [lead, a, b, hidden]);
    await settle();
    expect(h.wakes()).toHaveLength(1);
    const text = h.wakes()[0]!.text;
    expect(text).toMatch(/^\[dev-hub · restarted/);
    expect(text).toContain(
      `dev-hub restarted and is resuming 2 sessions its shutdown cut off: "Fix the test" (session ${a}, project app); "Write the docs" (session ${b}, project app).`,
    );
    expect(text).not.toContain(hidden);
    expect(text).not.toContain(`session ${lead}`);
    h.move(lead, "idle");
    await settle();
    expect(h.wakes()).toHaveLength(1);
  });

  it("waits for the lead's own resumed turn to end, and tells its reports in the same wake", async () => {
    const h = await hub();
    const lead = await h.lead();
    const a = h.delegate(lead);
    h.move(lead, "running");
    resumed(h, [lead, a]);
    h.move(a, "idle");
    await settle();
    expect(h.wakes()).toHaveLength(0);
    h.move(lead, "idle");
    await settle();
    expect(h.wakes()).toHaveLength(1);
    expect(h.wakes()[0]!.text).toContain("is resuming 1 session its shutdown cut off:");
    expect(h.wakes()[0]!.text).toMatch(/"Fix the test" \(session \w+, project app\): finished/);
  });

  it("adds a second restart's sessions to a note not yet told; wakes switched off drop it", async () => {
    const h = await hub();
    const lead = await h.lead();
    h.move(lead, "running");
    const a = h.delegate(lead, "p1", "First");
    const b = h.delegate(lead, "p1", "Second");
    resumed(h, [a]);
    resumed(h, [b]);
    h.move(lead, "idle");
    await settle();
    expect(h.wakes()).toHaveLength(1);
    expect(h.wakes()[0]!.text).toContain("is resuming 2 sessions");

    h.move(lead, "running");
    resumed(h, [a]);
    await drain();
    await h.call("lead.setWake", { on: false });
    h.move(lead, "idle");
    await settle();
    await h.call("lead.setWake", { on: true });
    h.move(h.delegate(lead, "p1", "Third"), "idle");
    await settle();
    expect(h.wakes()).toHaveLength(2);
    expect(h.wakes()[1]!.text).not.toContain("restarted");
  });

  it("sends nothing with wakes off, and nothing when only its own chat resumed", async () => {
    const h = await hub();
    const lead = await h.lead();
    resumed(h, [lead]);
    await settle();
    expect(h.wakes()).toHaveLength(0);
    await h.call("lead.setWake", { on: false });
    resumed(h, [h.delegate(lead)]);
    await settle();
    expect(h.wakes()).toHaveLength(0);
  });
});

describe("Claude's usage limit", () => {
  it("holds reports while a window is rejected; one timer after the reset sends them", async () => {
    const h = await hub();
    const lead = await h.lead();
    const resetsAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    h.state.limits = { fiveHour: { status: "rejected", resetsAt }, sevenDay: null };
    h.move(h.delegate(lead), "idle");
    await settle();
    expect(h.wakes()).toHaveLength(0);
    h.state.limits = { fiveHour: { status: "allowed", resetsAt: null } };
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 - SETTLE_MS);
    await drain();
    expect(h.wakes()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1000);
    await drain();
    expect(h.wakes()).toHaveLength(1);
  });

  it("looks again at once when the lead's session moves to a provider with room", async () => {
    const h = await hub();
    const lead = await h.lead();
    const resetsAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    h.state.limits = { fiveHour: { status: "rejected", resetsAt }, sevenDay: null };
    h.move(h.delegate(lead), "idle");
    await settle();
    expect(h.wakes()).toHaveLength(0);
    // It holds for the lead's own session's provider, not the default's.
    expect(h.state.asked).toContainEqual({ sessionId: lead });
    // The person moved it (sessions.setProvider): the host sends that provider's state, and
    // the wake asks again about its own session.
    h.state.asked.length = 0;
    h.state.limits = { fiveHour: { status: "allowed", resetsAt: null } };
    h.bus.emit({ type: "sessions.account", state: { id: "t1", limits: h.state.limits } });
    await settle();
    expect(h.state.asked[0]).toEqual({ sessionId: lead });
    expect(h.wakes()).toHaveLength(1);
    // The old reset's timer is gone: nothing more at that time.
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    await drain();
    expect(h.wakes()).toHaveLength(1);
  });

  it("keeps waiting when the provider it moved to is held too", async () => {
    const h = await hub();
    const lead = await h.lead();
    const resetsAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    h.state.limits = { fiveHour: { status: "rejected", resetsAt }, sevenDay: null };
    h.move(h.delegate(lead), "idle");
    await settle();
    h.bus.emit({ type: "sessions.account", state: { id: "t1", limits: h.state.limits } });
    await settle();
    expect(h.wakes()).toHaveLength(0);
  });

  it("waits for the reset of the provider moved to when it is held too, not the old one's", async () => {
    const h = await hub();
    const lead = await h.lead();
    const late = new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString();
    const soon = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    h.state.limits = { sevenDay: { status: "rejected", resetsAt: late } };
    h.move(h.delegate(lead), "idle");
    await settle();
    h.state.limits = { fiveHour: { status: "rejected", resetsAt: soon } };
    h.bus.emit({ type: "sessions.account", state: { id: "t1", limits: h.state.limits } });
    await settle();
    expect(h.wakes()).toHaveLength(0);
    h.state.limits = {};
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 1000);
    await drain();
    expect(h.wakes()).toHaveLength(1);
  });

  it("ignores a rejected window whose reset has passed", async () => {
    const h = await hub();
    const lead = await h.lead();
    const resetsAt = new Date(Date.now() - 1000).toISOString();
    h.state.limits = { fiveHour: { status: "rejected", resetsAt } };
    h.move(h.delegate(lead), "idle");
    await settle();
    expect(h.wakes()).toHaveLength(1);
  });

  it("the stop hook clears the reset timer", async () => {
    const h = await hub();
    const lead = await h.lead();
    const resetsAt = new Date(Date.now() + 60 * 1000).toISOString();
    h.state.limits = { fiveHour: { status: "rejected", resetsAt } };
    h.move(h.delegate(lead), "idle");
    await settle();
    await h.runtime.apply([...h.registry.features.values()].filter((f) => f.name !== "lead"));
    h.state.limits = {};
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
    await drain();
    expect(h.wakes()).toHaveLength(0);
  });
});

describe("the loop guard", () => {
  /** One wake turn: a delegated session finishes, the lead is woken and its turn ends. */
  async function oneWake(h: Awaited<ReturnType<typeof hub>>, lead: string) {
    h.move(h.delegate(lead), "idle");
    await settle();
    h.move(lead, "idle");
  }
  const guard = (h: Awaited<ReturnType<typeof hub>>) =>
    h.call("lead.wakeGuard") as Promise<{
      on: boolean;
      count: number;
      paused: boolean;
      pauseAfter: number;
      held: number;
    }>;

  it("pauses after 20 wakes in a row without the person, says so in the last, and holds what follows", async () => {
    const h = await hub();
    const lead = await h.lead();
    expect(await guard(h)).toMatchObject({ pauseAfter: 20, count: 0, paused: false });
    for (let i = 0; i < 20; i++) await oneWake(h, lead);
    expect(h.wakes()).toHaveLength(20);
    expect(h.wakes()[18]!.text).not.toContain("wakes pause");
    expect(h.wakes()[19]!.text).toContain("wakes pause after this one");
    expect(await guard(h)).toMatchObject({ count: 20, paused: true });
    expect(h.events.findLast((e) => e.type === "lead.wakeChanged")).toMatchObject({
      paused: true,
      count: 20,
    });
    await oneWake(h, lead);
    await settle();
    expect(h.wakes()).toHaveLength(20);
    expect(await guard(h)).toMatchObject({ held: 1 });
  });

  it("starts over when the person writes in the lead's chat, not on dev-hub's own message", async () => {
    const h = await hub();
    const lead = await h.lead();
    await h.call("lead.setWakeGuard", { pauseAfter: 2 });
    await oneWake(h, lead);
    expect(await guard(h)).toMatchObject({ count: 1 });
    await h.personWrites(lead);
    await drain();
    expect(await guard(h)).toMatchObject({ count: 0 });
    h.move(lead, "idle"); // The lead answered the person.
    await oneWake(h, lead);
    await oneWake(h, lead);
    expect(await guard(h)).toMatchObject({ count: 2, paused: true });
  });

  it("lead.resumeWakes starts over and sends what waited", async () => {
    const h = await hub();
    const lead = await h.lead();
    await h.call("lead.setWakeGuard", { pauseAfter: 1 });
    await oneWake(h, lead);
    await oneWake(h, lead);
    await settle();
    expect(h.wakes()).toHaveLength(1);
    expect(await h.call("lead.resumeWakes")).toMatchObject({ count: 1, paused: true });
    expect(h.wakes()).toHaveLength(2);
  });

  it("lead.resumeWakes says so when the wake couldn't be sent, and keeps the reports", async () => {
    const h = await hub();
    const lead = await h.lead();
    await h.call("lead.setWakeGuard", { pauseAfter: 1 });
    await oneWake(h, lead);
    await oneWake(h, lead);
    await settle();
    h.fail = true; // e.g. dev-hub began to close

    await expect(h.call("lead.resumeWakes")).rejects.toThrow(/refused/);
    expect(await guard(h)).toMatchObject({ held: 1 });
  });

  it("lead.setWakeGuard changes the count it pauses at; 0 never pauses", async () => {
    const h = await hub();
    const lead = await h.lead();
    expect(await h.call("lead.setWakeGuard", { pauseAfter: 0 })).toMatchObject({ pauseAfter: 0 });
    for (let i = 0; i < 25; i++) await oneWake(h, lead);
    expect(h.wakes()).toHaveLength(25);
    expect(await guard(h)).toMatchObject({ count: 25, paused: false });
    expect(await h.call("lead.setWakeGuard", { pauseAfter: 10 })).toMatchObject({ paused: true });
  });
});

describe("the switch", () => {
  it("is on by default; off collects nothing, and emits lead.wakeChanged", async () => {
    const h = await hub();
    const lead = await h.lead();
    expect(await h.call("lead.wakeGuard")).toMatchObject({ on: true });
    const held = h.delegate(lead);
    h.move(held, "waiting");
    await drain();
    expect(await h.call("lead.setWake", { on: false })).toMatchObject({ on: false, held: 0 });
    expect(h.events.findLast((e) => e.type === "lead.wakeChanged")).toMatchObject({ on: false });
    h.move(h.delegate(lead), "idle");
    await settle();
    expect(h.wakes()).toHaveLength(0);
    expect(await h.call("lead.wakeGuard")).toMatchObject({ held: 0 });
    // On again: the session that changed while off doesn't report its old status.
    await h.call("lead.setWake", { on: true });
    h.move(held, "idle");
    await settle();
    expect(h.wakes()).toHaveLength(1);
    expect(h.wakes()[0]!.text).toMatch(/1 session reported/);
  });
});

describe("the wake's settings are the user's", () => {
  it("refuses agents the switch, the guard and resume; lets them read the guard", async () => {
    const h = await hub();
    const { app } = createApp({ registry: h.registry, db: h.db, bus: h.bus });
    const post = (name: string, body: object) =>
      app.request(`/api/verbs/${name}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    for (const [name, body] of [
      ["lead.setWake", { on: false }],
      ["lead.setWakeGuard", { pauseAfter: 0 }],
      ["lead.resumeWakes", {}],
    ] as const) {
      expect((await post(name, body)).status).toBe(403);
    }
    expect((await post("lead.wakeGuard", {})).status).toBe(200);
  });
});

describe("room leads (docs/specs/room-lead.md)", () => {
  let seq = 0;
  const roomMessage = (from: string, lead: string, at = ++seq) => ({
    type: "rooms.message",
    roomId: "r1",
    projectId: "p1",
    message: { seq: at, from, to: "lead", recipients: { lead } },
  });
  const roomOpened = (proposedBy: string) => ({
    type: "rooms.upserted",
    room: { id: "r1", projectId: "p1", status: "open", proposedBy },
  });

  async function withRoomLead(takesOver = false) {
    const h = await hub();
    const lead = await h.lead();
    const { sessionId: rl } = (await h.call("lead.startRoomLead", {
      projectId: "p1",
      roomId: "r1",
      title: "Fix the parser",
    })) as { sessionId: string };
    if (takesOver) await h.call("lead.tookOverRoom", { sessionId: rl });
    await settle();
    return { h, lead, rl };
  }

  it("reports when its turn on the main lead's message ends and when the room closes, not its questions or other turns", async () => {
    const { h, lead, rl } = await withRoomLead();
    // Its turns on members' messages stay in the room.
    h.bus.emit(roomMessage("builder", "delivered"));
    h.move(rl, "running");
    h.move(rl, "idle");
    await settle();
    expect(h.wakes()).toHaveLength(0);
    // The main lead's message reached it, still waiting: not yet asked.
    h.bus.emit(roomMessage("main-lead", "waiting"));
    h.bus.emit(roomMessage("main-lead", "delivered"));
    h.items.set(rl, [{ kind: "assistant", text: "Done: the parser is fixed." }]);
    h.move(rl, "running");
    h.move(rl, "idle");
    await settle();
    expect(h.wakes()).toHaveLength(1);
    expect(h.wakes()[0]!.id).toBe(lead);
    expect(h.wakes()[0]!.text).toContain(
      `"lead · Fix the parser" (session ${rl}, project app): finished:\n    > Done: the parser is fixed.`,
    );
    // Its next turn, on a member's message, makes no report.
    h.move(lead, "idle");
    h.move(rl, "running");
    h.move(rl, "idle");
    await settle();
    expect(h.wakes()).toHaveLength(1);
    // A turn on the main lead's message that ends without words doesn't quote the one before.
    h.items.get(rl)!.push({ kind: "result" }, { kind: "user", text: "Use v2" }, { kind: "result" });
    h.bus.emit(roomMessage("main-lead", "delivered"));
    h.move(rl, "running");
    h.move(rl, "idle");
    await settle();
    expect(h.wakes()).toHaveLength(2);
    expect(h.wakes()[1]!.text).not.toContain("the parser is fixed");
    h.move(lead, "idle");
    // It asks the person: the room's chat and Needs you carry that.
    h.items.set(rl, [{ kind: "question", status: "pending", questions: [{ question: "Ship?" }] }]);
    h.move(rl, "waiting");
    await settle();
    expect(h.wakes()).toHaveLength(2);
    // The room closes.
    h.bus.emit({ type: "rooms.upserted", room: { id: "r1", projectId: "p1", status: "closed" } });
    await settle();
    expect(h.wakes()).toHaveLength(3);
    expect(h.wakes()[2]!.text).toContain(
      `"lead · Fix the parser" (session ${rl}, project app): its room closed`,
    );
  });

  it("sessions a room lead starts belong to its room: no report, not in the main lead's lead.status", async () => {
    const { h, rl } = await withRoomLead();
    const mine = h.delegate(rl, "p1", "Its own");
    h.move(mine, "idle");
    await settle();
    expect(h.wakes()).toHaveLength(0);
    const status = (await h.call("lead.status")) as { sessions: { id: string }[] };
    expect(status.sessions.map((s) => s.id)).not.toContain(mine);
  });

  it("a room lead's lead.status lists only its own sessions, and lead.chat refuses it", async () => {
    const { h, lead, rl } = await withRoomLead();
    const its = h.delegate(rl, "p1", "Its own");
    const leads = h.delegate(lead, "p1", "The lead's");
    const ctx = createVerbContext({ registry: h.registry, db: h.db, bus: h.bus }).as!("agent", {
      session: rl,
    });
    const status = (await ctx.call!("lead.status", {})) as {
      chat: unknown;
      sessions: { id: string }[];
    };
    expect(status).toMatchObject({ chat: null, rooms: [] });
    expect(status.sessions.map((s) => s.id)).toEqual([its]);
    expect(status.sessions.map((s) => s.id)).not.toContain(leads);
    await expect(ctx.call!("lead.chat", { id: lead })).rejects.toThrow(/room lead/);
    await expect(ctx.call!("lead.setNotes", { text: "x" })).rejects.toThrow(/room lead/);
    expect(await ctx.call!("lead.roomScope", {})).toEqual({ projectIds: ["p1"] });
    await h.call("lead.setVisible", { projectIds: ["p2"] });
    expect(await ctx.call!("lead.roomScope", {})).toEqual({ projectIds: [] });
    // Unticked for the lead: its own sessions there aren't listed either.
    expect(((await ctx.call!("lead.status", {})) as { sessions: unknown[] }).sessions).toEqual([]);
  });

  it("a room lead reads its room's project notes, inlined in its brief, and writes none", async () => {
    const { h, rl } = await withRoomLead();
    await h.call("lead.setProjectNotes", { projectId: "p1", text: "app: PRs go to dev" });
    await h.call("lead.setProjectNotes", { projectId: "p2", text: "api: frozen" });
    const ctx = createVerbContext({ registry: h.registry, db: h.db, bus: h.bus }).as!("agent", {
      session: rl,
    });
    expect(await ctx.call!("lead.projectNotes", { projectId: "p1" })).toMatchObject({
      text: "app: PRs go to dev",
    });
    // Another project the lead sees is still outside its room.
    await expect(ctx.call!("lead.projectNotes", { projectId: "p2" })).rejects.toThrow(
      /doesn't see project p2/,
    );
    await expect(ctx.call!("lead.setProjectNotes", { projectId: "p1", text: "x" })).rejects.toThrow(
      /room lead/,
    );
    const profile = await roomLeadProfile(ctx.as!("user"), {
      id: "r1",
      title: "Fix the parser",
      projectId: "p1",
    });
    expect(profile.appendSystemPrompt).toContain("app: PRs go to dev");
    expect(profile.appendSystemPrompt).not.toContain("api: frozen");
  });

  it("a room lead's renewed brief has no notes of a project the lead no longer sees", async () => {
    const { h, rl } = await withRoomLead();
    await h.call("lead.setVisible", { projectIds: ["p2"] });
    await h.call("lead.setProjectNotes", { projectId: "p1", text: "SECRET-AFTER-UNTICK" });
    // A feature switch renews every open room lead's profile.
    h.bus.emit({ type: "hub.features", features: [] });
    await settle();
    const renewed = h.profiles.filter((p) => p.id === rl);
    expect(renewed.length).toBeGreaterThan(0);
    expect(JSON.stringify(renewed)).not.toContain("SECRET-AFTER-UNTICK");
  });

  it("a room lead taking over from the main lead tells it once; a resumed room lead isn't in its restart note", async () => {
    const { h, rl } = await withRoomLead(true);
    expect(h.wakes()).toHaveLength(1);
    expect(h.wakes()[0]!.text).toContain(`"lead · Fix the parser" (session ${rl}, project app)`);
    expect(h.wakes()[0]!.text).toMatch(/has its own lead session now/);
    expect(h.wakes()[0]!.text).toMatch(/main-lead/);
    h.move(h.wakes()[0]!.id, "idle");
    h.bus.emit({
      type: "sessions.resumed",
      sessions: [{ id: rl, title: "lead · Fix the parser", projectId: "p1" }],
    });
    await settle();
    expect(h.wakes()).toHaveLength(1);
  });

  it("keeps the took-over notice when a report of the room lead follows before the wake", async () => {
    const h = await hub();
    const lead = await h.lead();
    h.move(lead, "running");
    const { sessionId: rl } = (await h.call("lead.startRoomLead", {
      projectId: "p1",
      roomId: "r1",
      title: "Fix the parser",
    })) as { sessionId: string };
    await h.call("lead.tookOverRoom", { sessionId: rl });
    h.items.set(rl, [{ kind: "system", text: "Claude Code exited." }]);
    h.move(rl, "error");
    await settle();
    expect(h.wakes()).toHaveLength(0);
    h.move(lead, "idle");
    await settle();
    expect(h.wakes()).toHaveLength(1);
    const text = h.wakes()[0]!.text;
    expect(text).toMatch(/2 sessions reported/);
    expect(text).toContain(`(session ${rl}, project app): took over`);
    expect(text).toContain(`(session ${rl}, project app): failed: Claude Code exited.`);
    expect(text).not.toContain("#took-over");
  });

  it("reports a failed turn on the main lead's message once; its next turn on a member's stays in the room", async () => {
    const { h, lead, rl } = await withRoomLead();
    h.bus.emit(roomMessage("main-lead", "delivered"));
    h.items.set(rl, [{ kind: "system", text: "Claude Code exited." }]);
    h.move(rl, "running");
    h.move(rl, "error");
    await settle();
    expect(h.wakes()).toHaveLength(1);
    expect(h.wakes()[0]!.text).toContain("failed: Claude Code exited.");
    h.move(lead, "idle");
    h.move(rl, "running");
    h.move(rl, "idle");
    await settle();
    expect(h.wakes()).toHaveLength(1);
  });

  it("a room the person posts in reports nothing more, until the main lead posts there again", async () => {
    const { h, lead, rl } = await withRoomLead();
    h.bus.emit(roomOpened("agent"));
    // The person adding a member isn't a post.
    const added = roomMessage("user", "delivered");
    h.bus.emit({ ...added, message: { ...added.message, change: { kind: "added" } } });
    const status = async () => ((await h.call("lead.status")) as { rooms: unknown[] }).rooms;
    expect(await status()).toEqual([
      { roomId: "r1", title: "Fix the parser", sessionId: rl, reportsToLead: true },
    ]);
    // The main lead's message waits while the person posts after it.
    h.bus.emit(roomMessage("main-lead", "waiting", 1));
    h.bus.emit(roomMessage("user", "delivered", 2));
    // Delivered only now: the person spoke after it, so the room stays theirs.
    h.bus.emit(roomMessage("main-lead", "delivered", 1));
    await drain();
    expect(await status()).toEqual([expect.objectContaining({ reportsToLead: false })]);
    h.move(rl, "running");
    h.move(rl, "idle");
    h.move(rl, "running");
    h.move(rl, "error");
    await settle();
    expect(h.wakes()).toHaveLength(0);
    // The main lead posts again: its turn on that reports.
    h.bus.emit(roomMessage("main-lead", "delivered", 3));
    h.items.set(rl, [{ kind: "assistant", text: "On it." }]);
    h.move(rl, "running");
    h.move(rl, "idle");
    await settle();
    expect(h.wakes()).toHaveLength(1);
    expect(h.wakes()[0]!.id).toBe(lead);
  });

  it("a room the person started neither fails nor closes into the main lead's wake", async () => {
    const { h, rl } = await withRoomLead();
    h.bus.emit(roomOpened("user"));
    h.move(rl, "running");
    h.move(rl, "error");
    h.bus.emit({ type: "rooms.upserted", room: { id: "r1", projectId: "p1", status: "closed" } });
    await settle();
    expect(h.wakes()).toHaveLength(0);
  });

  it("the person writing in the room lead's own session takes the room over; the main lead's next post takes it back for good", async () => {
    const { h, lead, rl } = await withRoomLead();
    h.bus.emit(roomOpened("user"));
    h.bus.emit(roomMessage("main-lead", "delivered", 5));
    // The room moving again doesn't hand it back to the person who started it.
    h.bus.emit(roomOpened("user"));
    h.move(rl, "running");
    h.move(rl, "idle");
    await settle();
    expect(h.wakes()).toHaveLength(1);
    h.move(lead, "idle");
    // A main-lead post still waiting when the person writes in the session stays behind them.
    h.bus.emit(roomMessage("main-lead", "waiting", 6));
    await h.personWrites(rl);
    h.bus.emit(roomMessage("main-lead", "delivered", 6));
    h.move(rl, "idle");
    h.move(rl, "error");
    await settle();
    expect(h.wakes()).toHaveLength(1);
    // A post after the person wrote takes the room back.
    h.bus.emit(roomMessage("main-lead", "delivered", 7));
    h.move(rl, "running");
    h.move(rl, "idle");
    await settle();
    expect(h.wakes()).toHaveLength(2);
    // Rooms in projects the lead no longer sees aren't listed.
    await h.call("lead.setVisible", { projectIds: ["p2"] });
    expect(((await h.call("lead.status")) as { rooms: unknown[] }).rooms).toEqual([]);
  });

  it("a closed room's lead reports nothing more", async () => {
    const { h, lead, rl } = await withRoomLead();
    h.bus.emit({ type: "rooms.upserted", room: { id: "r1", projectId: "p1", status: "closed" } });
    await settle();
    expect(h.wakes()).toHaveLength(1);
    h.move(lead, "idle");
    h.move(rl, "error");
    await settle();
    expect(h.wakes()).toHaveLength(1);
  });
});

describe("a trigger's report (lead.report, T-55)", () => {
  const report = (h: Awaited<ReturnType<typeof hub>>, input: Record<string, unknown> = {}) =>
    h.call("lead.report", {
      projectId: "p1",
      runId: "run-1",
      trigger: "Done cleanup",
      text: "T-3 is done: its sessions were stopped.",
      ...input,
    }) as Promise<{ told: boolean; reason?: string }>;

  it("goes out in the lead's next wake, worded as a trigger's report, not a session's", async () => {
    const h = await hub();
    await h.lead();
    expect(await report(h)).toEqual({ told: true });
    expect(h.wakes()).toHaveLength(0);
    await settle();
    expect(h.wakes()).toHaveLength(1);
    const text = h.wakes()[0]!.text;
    expect(text).toContain("1 trigger report");
    expect(text).toContain('- Trigger "Done cleanup" (project app): T-3 is done');
    expect(text).not.toContain("1 session reported");
    expect(text).not.toContain("(session ");
    // Told once.
    await settle();
    expect(h.wakes()).toHaveLength(1);
  });

  it("batches a burst over the settle window, with sessions' reports in the same wake", async () => {
    const h = await hub();
    const lead = await h.lead();
    await report(h, { runId: "run-1" });
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 1000);
    await report(h, { runId: "run-2", text: "T-4 is done too." });
    h.move(h.delegate(lead), "idle");
    await settle();
    expect(h.wakes()).toHaveLength(1);
    expect(h.wakes()[0]!.text).toMatch(/1 session reported · 2 trigger reports/);
  });

  it("is kept for the lead's next turn end while the lead works, and for projects it sees only", async () => {
    const h = await hub();
    const lead = await h.lead();
    h.move(lead, "running");
    await report(h);
    await settle();
    expect(h.wakes()).toHaveLength(0);
    h.move(lead, "idle");
    await settle();
    expect(h.wakes()).toHaveLength(1);
    await h.call("lead.setVisible", { projectIds: ["p2"] });
    expect(await report(h, { runId: "run-2" })).toMatchObject({ told: false });
    await settle();
    expect(h.wakes()).toHaveLength(1);
  });

  it("counts toward the 20 wakes in a row without the person", async () => {
    const h = await hub();
    const lead = await h.lead();
    for (let i = 0; i < 20; i++) {
      await report(h, { runId: `run-${i}` });
      await settle();
      h.move(lead, "idle");
    }
    expect(h.wakes()).toHaveLength(20);
    expect(h.wakes()[19]!.text).toContain("wakes pause after this one");
    await report(h, { runId: "run-x" });
    await settle();
    expect(h.wakes()).toHaveLength(20);
    expect(await h.call("lead.wakeGuard")).toMatchObject({ paused: true, held: 1 });
  });

  it("is stored nowhere while wakes are off, and is the person's own to call: an agent is refused", async () => {
    const h = await hub();
    await h.lead();
    await h.call("lead.setWake", { on: false });
    expect(await report(h)).toMatchObject({ told: false });
    await h.call("lead.setWake", { on: true });
    const ctx = createVerbContext({ registry: h.registry, db: h.db, bus: h.bus });
    await expect(
      ctx.as!("agent").call!("lead.report", {
        projectId: "p1",
        runId: "r",
        trigger: "x",
        text: "hello there",
      }),
    ).rejects.toThrow(/user's to call/);
  });
});

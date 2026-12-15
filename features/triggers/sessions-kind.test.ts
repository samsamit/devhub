// The session item kind, the archive action and the presets that use them
// (docs/specs/triggers.md 2, 6, 15; slice 4). The stand-ins are in harness.ts.

import { describe, expect, it } from "vite-plus/test";
import { boot, HOUR, MIN } from "./harness.ts";

const IDLE_STOP = {
  kind: "session",
  name: "Idle sessions",
  conditions: [
    { on: "status", is: "idle" },
    { on: "who", is: "project session" },
  ],
  heldForMin: 240,
  actions: [{ type: "stopSessions" }],
};

describe("the session kind", () => {
  it("stops a project session that has sat idle for the held-for time", async () => {
    const h = await boot({ lead: true, rooms: true });
    const s = h.session({ status: "idle" });
    const t = await h.running(IDLE_STOP);
    await h.time.advance(4 * HOUR - MIN);
    expect(h.w.stops).toEqual([]);
    await h.time.advance(MIN);
    expect(h.w.stops).toEqual([{ id: s.id, caller: "user" }]);
    expect(await h.runs(t)).toMatchObject([
      {
        outcome: "done",
        itemKind: "session",
        itemId: s.id,
        itemLabel: s.title,
        actions: [{ type: "stopSessions", outcome: "done" }],
      },
    ]);
  });

  it("starts the clock again when the session goes busy meanwhile", async () => {
    const h = await boot({});
    const s = h.session({ status: "idle" });
    await h.running(IDLE_STOP);
    await h.time.advance(3 * HOUR);
    h.setStatus(s, "running");
    await h.settle();
    h.setStatus(s, "idle");
    await h.settle();
    await h.time.advance(3 * HOUR);
    expect(h.w.stops).toEqual([]);
    await h.time.advance(HOUR + MIN);
    expect(h.w.stops).toHaveLength(1);
  });

  it("is never a subsession, a role session, the lead's or a room member's", async () => {
    const h = await boot({ lead: true, rooms: true });
    const parent = h.session({ status: "running" });
    h.session({ status: "idle", parentId: parent.id });
    h.session({ status: "idle", role: "builder" });
    const lead = h.session({ status: "idle" });
    h.w.lead.sessionId = lead.id;
    const member = h.session({ status: "idle" });
    h.w.rooms.push({
      id: "r1",
      projectId: "p1",
      status: "open",
      members: [{ sessionId: member.id }],
    });
    const plain = h.session({ status: "idle" });
    await h.running(IDLE_STOP);
    await h.time.advance(5 * HOUR);
    expect(h.w.stops.map((x) => x.id)).toEqual([plain.id]);
  });

  it("leaves `who` out when the lead can't be asked, so nothing is taken for a project session", async () => {
    const h = await boot({ lead: true });
    h.session({ status: "idle" });
    h.w.failLead = true;
    await h.running(IDLE_STOP);
    await h.time.advance(5 * HOUR);
    expect(h.w.stops).toEqual([]);
  });

  it("follows the session's ticket: ticket.category and presence", async () => {
    const h = await boot({});
    const { ticket, session } = h.work("idle");
    const alone = h.session({ status: "idle" });
    await h.running({
      kind: "session",
      name: "Done tickets' sessions",
      conditions: [{ on: "ticket.category", is: "done" }],
      heldForMin: 10,
      actions: [{ type: "stopSessions" }],
    });
    await h.time.advance(HOUR);
    expect(h.w.stops).toEqual([]);
    h.done(ticket);
    await h.settle();
    await h.time.advance(10 * MIN);
    expect(h.w.stops.map((x) => x.id)).toEqual([session.id]);
    expect(h.w.stops.map((x) => x.id)).not.toContain(alone.id);
    const noTicket = await h.running({
      kind: "session",
      name: "No ticket",
      conditions: [
        { on: "ticket", empty: true },
        { on: "status", is: "idle" },
      ],
      heldForMin: 0,
      actions: [{ type: "notify", text: "{session.title} has no ticket" }],
    });
    await h.settle();
    expect((await h.runs(noTicket)).map((r) => r.itemId)).toEqual([alone.id]);
  });

  it("knows previous.status", async () => {
    const h = await boot({});
    const s = h.session({ status: "running" });
    await h.running({
      kind: "session",
      name: "Just finished",
      conditions: [
        { on: "previous.status", is: "running" },
        { on: "status", is: "idle" },
      ],
      heldForMin: 0,
      actions: [{ type: "notify", text: "{session.title} finished" }],
    });
    h.setStatus(s, "idle");
    await h.settle();
    const { notices } = await h.call<{ notices: any[] }>("triggers.list", { projectId: "p1" });
    expect(notices).toHaveLength(1);
  });

  it("re-evaluates on the session's own upsert and forgets it when it is removed", async () => {
    const h = await boot({});
    const s = h.session({ status: "idle" });
    const t = await h.running({ ...IDLE_STOP, heldForMin: 0 });
    expect(await h.runs(t)).toHaveLength(1);
    h.w.sessions.splice(h.w.sessions.indexOf(s), 1);
    h.bus.emit({ type: "sessions.removed", id: s.id });
    await h.settle();
    const { seen } = h.db
      .prepare("SELECT COUNT(*) AS seen FROM triggers_seen WHERE kind = 'session'")
      .get() as { seen: number };
    expect(seen).toBe(0);
  });
});

const ARCHIVE_DONE = {
  name: "Archive done",
  conditions: [{ on: "category", is: "done" }],
  heldForMin: 7 * 24 * 60,
  actions: [{ type: "archiveSessions" }],
};

describe("archiveSessions", () => {
  it("stops an idle session of a ticket, then archives it, and says so per session", async () => {
    const h = await boot({});
    const { ticket, session } = h.work("idle");
    const stopped = h.session({ status: "stopped" });
    ticket.sessionIds.push(stopped.id);
    const t = await h.running(ARCHIVE_DONE);
    h.done(ticket);
    await h.settle();
    await h.time.advance(7 * 24 * HOUR);
    expect(h.w.stops.map((x) => x.id)).toEqual([session.id]);
    expect(h.w.archives.map((x) => x.id).toSorted()).toEqual([session.id, stopped.id].toSorted());
    const [run] = await h.runs(t);
    expect(run).toMatchObject({
      outcome: "done",
      actions: [{ type: "archiveSessions", outcome: "done" }],
    });
    expect(run.actions[0].note).toMatch(/archived 2/);
  });

  it("leaves a session mid-turn for a retry, as stop does, and never the lead's or a room's", async () => {
    const h = await boot({ lead: true });
    const { ticket, session } = h.work("running");
    const lead = h.session({ status: "idle" });
    h.w.lead.sessionId = lead.id;
    ticket.sessionIds.push(lead.id);
    const t = await h.running({ ...ARCHIVE_DONE, heldForMin: 0 });
    h.done(ticket);
    await h.settle();
    expect(h.w.archives).toEqual([]);
    expect(await h.runs(t)).toMatchObject([{ outcome: "pending" }]);
    h.setStatus(session, "idle");
    await h.time.advance(5 * MIN);
    expect(h.w.stops.map((x) => x.id)).toEqual([session.id]);
    expect(h.w.archives.map((x) => x.id)).toEqual([session.id]);
    expect(await h.runs(t)).toMatchObject([{ outcome: "done" }]);
  });

  it("leaves a waiting session alone unless includeWaiting", async () => {
    const h = await boot({});
    const { ticket } = h.work("waiting");
    await h.running({ ...ARCHIVE_DONE, heldForMin: 0 });
    h.done(ticket);
    await h.settle();
    expect(h.w.archives).toEqual([]);
  });

  it("archives the session itself for a session item, and an archived session is archived: yes", async () => {
    const h = await boot({});
    const s = h.session({ status: "stopped" });
    const t = await h.running({
      kind: "session",
      name: "Archive stopped",
      conditions: [
        { on: "status", is: "stopped" },
        { on: "archived", is: "no" },
      ],
      heldForMin: 0,
      actions: [{ type: "archiveSessions" }],
    });
    expect(h.w.archives.map((x) => x.id)).toEqual([s.id]);
    expect(await h.runs(t)).toHaveLength(1);
    // The archive upsert is its own echo, and the session stays archived: no second run.
    await h.settle();
    expect(await h.runs(t)).toHaveLength(1);
    expect(h.w.archives).toHaveLength(1);
  });

  it("a session item stopped by trigger is left to its retry while mid-turn", async () => {
    const h = await boot({});
    const s = h.session({ status: "running" });
    const t = await h.running({
      kind: "session",
      name: "Stop running",
      conditions: [{ on: "status", is: "running" }],
      heldForMin: 0,
      actions: [{ type: "stopSessions" }],
    });
    expect(h.w.stops).toEqual([]);
    expect(await h.runs(t)).toMatchObject([{ outcome: "pending", itemId: s.id }]);
  });
});

describe("the catalogue, test and presets", () => {
  it("offers the session kind and archiveSessions with its class, and presets 2 and 3", async () => {
    const h = await boot({});
    const c = await h.call<any>("triggers.catalogue", { projectId: "p1" });
    const session = c.kinds.find((k: any) => k.kind === "session");
    expect(session.subjects.map((s: any) => s.name)).toEqual([
      "status",
      "who",
      "mode",
      "ticket",
      "ticket.category",
      "archived",
      "previous.status",
    ]);
    expect(c.actions.find((a: any) => a.type === "archiveSessions")).toMatchObject({
      class: "changes",
    });
    const idle = c.presets.find((p: any) => p.id === "idle-stop-sessions");
    expect(idle.draft).toMatchObject({ kind: "session", heldForMin: 240 });
    const arch = c.presets.find((p: any) => p.id === "done-archive-sessions");
    expect(arch.draft).toMatchObject({
      kind: "ticket",
      heldForMin: 7 * 24 * 60,
      actions: [{ type: "archiveSessions" }],
    });
    for (const p of [idle, arch]) {
      const made = await h.create({ ...p.draft, name: p.name });
      expect(made.state).toBe("off");
    }
    // An all-projects session trigger offers the same subjects.
    const all = await h.call<any>("triggers.catalogue", { projectId: null });
    expect(all.kinds.find((k: any) => k.kind === "session").subjects).toHaveLength(7);
  });

  it("tests a session trigger: which sessions match now and what would be done", async () => {
    const h = await boot({});
    const s = h.session({ status: "idle" });
    h.session({ status: "running" });
    const r = await h.call<any>("triggers.test", {
      projectId: "p1",
      draft: { ...IDLE_STOP, actions: [{ type: "archiveSessions" }] },
    });
    expect(r.matching).toBe(1);
    expect(r.items[0]).toMatchObject({ itemId: s.id, label: s.title });
    expect(r.items[0].wouldDo[0]).toMatch(/Stop 1 session and archive/);
  });

  it("refuses an action that needs a ticket on a kind that has none", async () => {
    const h = await boot({});
    await expect(
      h.create({ ...IDLE_STOP, actions: [{ type: "comment", text: "x" }] }),
    ).rejects.toThrow(/ticket/);
  });
});

describe("marks: which runs touched a session or a ticket", () => {
  it("records the sessions an action acted on, and finds the run by any of them", async () => {
    const h = await boot({});
    const { ticket, session } = h.work("running");
    const other = h.session({ status: "idle" });
    ticket.sessionIds.push(other.id);
    const t = await h.running({ ...ARCHIVE_DONE, heldForMin: 0 });
    h.done(ticket);
    await h.settle();
    // The idle one is archived now; the running one waits for its retry, and is added then.
    let [run] = await h.runs(t);
    expect(run.actions[0].sessionIds).toEqual([other.id]);
    h.setStatus(session, "idle");
    await h.time.advance(5 * MIN);
    [run] = await h.runs(t);
    expect(run.actions[0].sessionIds.toSorted()).toEqual([other.id, session.id].toSorted());
    for (const id of [session.id, other.id, ticket.id]) {
      const { runs } = await h.call<any>("triggers.runs", { projectId: "p1", itemId: id });
      expect(runs.map((r: any) => r.id)).toEqual([run.id]);
    }
    const none = await h.call<any>("triggers.runs", { projectId: "p1", itemId: "nobody" });
    expect(none.runs).toEqual([]);
  });

  it("lists a project's latest runs across its triggers when no trigger or item is named", async () => {
    const h = await boot({});
    h.session({ status: "idle" });
    await h.running({ ...IDLE_STOP, heldForMin: 0 });
    const { runs } = await h.call<any>("triggers.runs", { projectId: "p1" });
    expect(runs).toHaveLength(1);
    await expect(h.call("triggers.runs", { projectId: null })).rejects.toThrow();
    // The person's own screens look an item up in any project; an agent names one.
    const [one] = runs;
    const any = await h.call<any>("triggers.runs", { projectId: null, itemId: one.itemId });
    expect(any.runs.map((r: any) => r.id)).toEqual([one.id]);
    await expect(
      h.call("triggers.runs", { projectId: null, itemId: one.itemId }, h.agent()),
    ).rejects.toThrow(/name a project/);
  });
});

describe("what a trigger never touches", () => {
  it("takes every session of the lead's project for the lead's, an older chat too", async () => {
    const h = await boot({ lead: true });
    h.w.lead.projectId = "p1";
    const older = h.session({ status: "idle" });
    const t = await h.running({
      ...IDLE_STOP,
      heldForMin: 0,
      conditions: [{ on: "status", is: "idle" }],
    });
    await h.time.advance(HOUR);
    expect(h.w.stops).toEqual([]);
    const lead = await h.running({
      ...IDLE_STOP,
      name: "Leads",
      heldForMin: 0,
      conditions: [{ on: "who", is: "lead" }],
      actions: [{ type: "notify", text: "{session.title}" }],
    });
    expect((await h.runs(lead)).map((r) => r.itemId)).toEqual([older.id]);
    expect(await h.runs(t)).toMatchObject([{ outcome: "done" }]);
  });

  it("leaves a hidden project's sessions (the recruiter's) out of session items", async () => {
    const h = await boot({});
    h.w.projects.push({ id: "ph", name: "hidden", path: "/work/hidden", hidden: true });
    h.session({ status: "idle", projectId: "ph" });
    const t = await h.running({
      ...IDLE_STOP,
      projectId: null,
      heldForMin: 0,
      conditions: [{ on: "status", is: "idle" }],
    });
    await h.time.advance(HOUR);
    expect(h.w.stops).toEqual([]);
    expect(await h.runs(t)).toEqual([]);
  });

  it("never stops or archives a ticket's lead or room session, and says what the dry run would do", async () => {
    const h = await boot({ lead: true, rooms: true });
    const { ticket, session } = h.work("idle");
    const member = h.session({ status: "idle" });
    h.w.rooms.push({
      id: "r1",
      projectId: "p1",
      status: "open",
      members: [{ sessionId: member.id }],
    });
    ticket.sessionIds.push(member.id);
    const r = await h.call<any>("triggers.test", {
      projectId: "p1",
      draft: {
        kind: "ticket",
        ...ARCHIVE_DONE,
        conditions: [{ on: "category", is: "open" }],
        actions: [{ type: "archiveSessions" }],
      },
    });
    expect(r.items[0].wouldDo[0]).toMatch(/Stop 1 session and archive 1/);
    await h.running({ ...ARCHIVE_DONE, heldForMin: 0 });
    h.done(ticket);
    await h.settle();
    expect(h.w.archives.map((x) => x.id)).toEqual([session.id]);
  });

  it("fails an action when the lead can't be asked, rather than guess", async () => {
    const h = await boot({ lead: true });
    const { ticket } = h.work("idle");
    const t = await h.running({ ...ARCHIVE_DONE, heldForMin: 0 });
    h.w.failLead = true;
    h.done(ticket);
    await h.settle();
    expect(h.w.archives).toEqual([]);
    expect(await h.runs(t)).toMatchObject([{ outcome: "failed" }]);
  });

  it("an archived session is found by the dry run and left alone by the action", async () => {
    const h = await boot({});
    const { ticket, session } = h.work("stopped");
    session.archivedAt = "2026-12-01T00:00:00Z";
    const r = await h.call<any>("triggers.test", {
      projectId: "p1",
      draft: { kind: "ticket", ...ARCHIVE_DONE, conditions: [{ on: "category", is: "open" }] },
    });
    expect(r.items[0].wouldDo[0]).toMatch(/Stop 0 sessions and archive 0/);
    await h.running({ ...ARCHIVE_DONE, heldForMin: 0 });
    h.done(ticket);
    await h.settle();
    expect(h.w.archives).toEqual([]);
  });

  it("re-checks that the session is idle right before stopping it: a turn that began meanwhile waits", async () => {
    const h = await boot({});
    const { ticket, session } = h.work("idle");
    const t = await h.running({ ...ARCHIVE_DONE, heldForMin: 0 });
    h.w.hooks.stop = () => {
      session.status = "running";
      h.w.hooks.stop = undefined;
    };
    h.done(ticket);
    await h.settle();
    expect(h.w.stops).toEqual([]);
    expect(h.w.archives).toEqual([]);
    expect(await h.runs(t)).toMatchObject([{ outcome: "pending" }]);
    h.setStatus(session, "idle");
    await h.time.advance(5 * MIN);
    expect(h.w.archives.map((x) => x.id)).toEqual([session.id]);
  });
});

describe("cross-kind chains", () => {
  it("a ticket trigger stops a session, which fires a session trigger one step deeper, and three is cut", async () => {
    const h = await boot({});
    const { ticket, session } = h.work("idle");
    // The session trigger fires when a session stops; it reopens nothing, so the chain ends in
    // the depth it carries: the run it makes is at depth 1.
    const second = await h.running({
      kind: "session",
      name: "Told when stopped",
      conditions: [{ on: "status", is: "stopped" }],
      heldForMin: 0,
      actions: [{ type: "notify", text: "{session.title} stopped" }],
    });
    const first = await h.running({
      ...ARCHIVE_DONE,
      name: "Stop done",
      heldForMin: 0,
      actions: [{ type: "stopSessions" }],
    });
    h.done(ticket);
    await h.settle();
    await h.settle();
    expect(h.w.stops.map((x) => x.id)).toEqual([session.id]);
    expect(await h.runs(first)).toMatchObject([{ outcome: "done" }]);
    expect(await h.runs(second)).toMatchObject([
      { depth: 1, itemKind: "session", itemId: session.id },
    ]);
  });
});

describe("the meaning of a session trigger", () => {
  async function states(h: Awaited<ReturnType<typeof boot>>) {
    const structure = await h.call<any>("hub.customisations", {
      project: "p1",
      feature: "tickets",
      name: "structure",
    });
    const document = structuredClone(structure.customisations[0]!.document);
    document.states.push({ name: "shipped", category: "done" });
    await h.call("hub.customise", {
      project: "p1",
      feature: "tickets",
      name: "structure",
      document,
    });
  }
  const meaning = async (h: Awaited<ReturnType<typeof boot>>, t: any) =>
    (await h.call<any>("triggers.get", { projectId: "p1", triggerId: t.id })).meaningsHash;

  it("pins the project's ticket states only when it names a ticket subject", async () => {
    const h = await boot({});
    const plain = await h.create(IDLE_STOP);
    const tied = await h.create({
      ...IDLE_STOP,
      name: "Tied",
      conditions: [{ on: "ticket.category", is: "done" }],
    });
    const [a, b] = [await meaning(h, plain), await meaning(h, tied)];
    await states(h);
    expect(await meaning(h, plain)).toBe(a);
    expect(await meaning(h, tied)).not.toBe(b);
  });
});

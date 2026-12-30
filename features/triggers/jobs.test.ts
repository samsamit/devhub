// startSession and moveTicket (docs/specs/triggers.md 6, 7, 8, 11; slice 5). The
// stand-ins are in harness.ts.

import { describe, expect, it } from "vite-plus/test";
import { boot, HOUR, MIN, type Hub } from "./harness.ts";
import { createStore } from "./store.ts";

const JOB = (over: Record<string, unknown> = {}) => ({
  type: "startSession",
  prompt: "Review {ticket.key}",
  ...over,
});
const ON_REVIEW = { kind: "ticket", name: "Review", conditions: [{ on: "state", is: "review" }] };

/** A trigger with the given actions on tickets that reach review, switched on by the person. */
const job = (h: Hub, actions: unknown[], over: Record<string, unknown> = {}) =>
  h.running({ ...ON_REVIEW, heldForMin: 0, actions, ...over });

describe("startSession", () => {
  it("starts a default-mode session as the person, for the session whose tools made the trigger", async () => {
    const h = await boot({});
    const t = await h.create({ ...ON_REVIEW, heldForMin: 0, actions: [JOB()] }, h.agent("maker"));
    await h.switchOn(t);
    const ticket = h.ticket();
    h.change(ticket, { state: "review" });
    await h.settle();
    expect(h.w.starts).toMatchObject([
      {
        verb: "sessions.start",
        caller: "user",
        session: "maker",
        input: { projectId: "p1", prompt: `Review ${ticket.key}`, permissionMode: "default" },
      },
    ]);
    expect(h.w.modes).toEqual([]);
    expect(await h.runs(t)).toMatchObject([
      { outcome: "done", actions: [{ type: "startSession", sessionId: "job1" }] },
    ]);
  });

  it("names plan outright and passes the model", async () => {
    const h = await boot({});
    await job(h, [JOB({ permissionMode: "plan", model: "opus" })]);
    h.change(h.ticket(), { state: "review" });
    await h.settle();
    expect(h.w.starts[0]!.input).toMatchObject({ permissionMode: "plan", model: "opus" });
  });

  it("starts a looser-mode job without the maker's session, then sets the mode as the person", async () => {
    const h = await boot({});
    const t = await h.create(
      { ...ON_REVIEW, heldForMin: 0, actions: [JOB({ permissionMode: "auto" })] },
      h.ctx,
    );
    // The person's own trigger, made from a session of theirs: still no startedBy for a looser job.
    expect(t.actions[0].permissionMode).toBe("auto");
    await h.switchOn(t);
    h.change(h.ticket(), { state: "review" });
    await h.settle();
    expect(h.w.starts[0]).toMatchObject({ caller: "user", input: { permissionMode: "default" } });
    expect(h.w.starts[0]!.session).toBeUndefined();
    expect(h.w.modes).toEqual([{ id: "job1", mode: "auto", caller: "user" }]);
  });

  it("leaves a looser job's session out even when an agent session made the trigger", async () => {
    const h = await boot({});
    const made = await h.create(
      { ...ON_REVIEW, heldForMin: 0, actions: [JOB()] },
      h.agent("maker"),
    );
    // The person edits it to a looser mode (the UI is always the person).
    const { trigger: t } = await h.call("triggers.update", {
      projectId: "p1",
      triggerId: made.id,
      actions: [JOB({ id: made.actions[0].id, permissionMode: "acceptEdits" })],
    });
    await h.switchOn(t);
    h.change(h.ticket(), { state: "review" });
    await h.settle();
    expect(h.w.starts[0]!.session).toBeUndefined();
  });

  it("notes a mode that couldn't be set: the session runs in default", async () => {
    const h = await boot({});
    h.w.failModes = true;
    const t = await job(h, [JOB({ permissionMode: "auto" })]);
    h.change(h.ticket(), { state: "review" });
    await h.settle();
    expect((await h.runs(t))[0].actions[0].note).toContain("runs in the default mode");
  });

  it("is refused to an agent with a looser mode, and the person's looser mode goes back to default on an agent's edit", async () => {
    const h = await boot({});
    await expect(
      h.create({ ...ON_REVIEW, actions: [JOB({ permissionMode: "auto" })] }, h.agent()),
    ).rejects.toThrow(/only the user chooses a looser permission mode/);
    const mine = await h.create({ ...ON_REVIEW, actions: [JOB({ permissionMode: "auto" })] });
    await expect(
      h.call(
        "triggers.update",
        {
          projectId: "p1",
          triggerId: mine.id,
          actions: [JOB({ permissionMode: "bypassPermissions" })],
        },
        h.agent(),
      ),
    ).rejects.toThrow(/only the user chooses/);
    const { trigger } = await h.call(
      "triggers.update",
      { projectId: "p1", triggerId: mine.id, name: "Renamed" },
      h.agent(),
    );
    expect(trigger.actions[0].permissionMode).toBe("default");
    expect(trigger.approved).toBe(false);
  });

  it("pins the mode in the definition hash and calls a looser mode the person's own", async () => {
    const h = await boot({});
    const t = await job(h, [JOB()]);
    const loose = await h.call("triggers.update", {
      projectId: "p1",
      triggerId: t.id,
      actions: [JOB({ id: t.actions[0].id, permissionMode: "auto" })],
    });
    expect(loose.trigger.definitionHash).not.toBe(t.definitionHash);
    const { actions } = await h.call("triggers.catalogue", { projectId: "p1" });
    expect(actions.find((a: any) => a.type === "startSession")).toMatchObject({ class: "changes" });
  });

  it("in every project needs the opt-in for a looser mode, not for default", async () => {
    const h = await boot({});
    const body = {
      projectId: null,
      kind: "ticket",
      name: "All",
      conditions: [{ on: "category", is: "done" }],
      heldForMin: 0,
    };
    await h.create({ ...body, actions: [JOB()] });
    await expect(h.create({ ...body, actions: [JOB({ permissionMode: "auto" })] })).rejects.toThrow(
      /Allow my actions in every project/,
    );
    await h.create({ ...body, actions: [JOB({ permissionMode: "auto" })], allowYoursAll: true });
  });

  it("refuses an unknown placeholder in the prompt", async () => {
    const h = await boot({});
    await expect(h.create({ ...ON_REVIEW, actions: [JOB({ prompt: "{nope}" })] })).rejects.toThrow(
      /isn't a placeholder/,
    );
  });

  it("lists which placeholders an agent can write", async () => {
    const h = await boot({});
    const { kinds } = await h.call("triggers.catalogue", { projectId: "p1" });
    const names = (kind: string) =>
      kinds
        .find((k: any) => k.kind === kind)
        .placeholders.filter((p: any) => p.agentWritable)
        .map((p: any) => p.name);
    expect(names("ticket")).toEqual(["ticket.title", "ticket.field.<name>"]);
    expect(names("session")).toEqual(["session.title"]);
  });

  it("binds the ticket through tickets.start when asked, also from a session", async () => {
    const h = await boot({});
    await job(h, [JOB({ bindTicket: true })]);
    const ticket = h.ticket();
    h.change(ticket, { state: "review" });
    await h.settle();
    expect(h.w.starts[0]).toMatchObject({
      verb: "tickets.start",
      input: { ticketId: ticket.id, projectId: "p1" },
    });
    expect(ticket.sessionIds).toEqual(["job1"]);
  });

  describe("in a room (T-97)", () => {
    const startsIn = (h: Hub, as: "session" | "room") =>
      h.call("hub.customise", {
        project: "p1",
        feature: "tickets",
        name: "start",
        document: { as },
      });
    const asOf = (t: any) => t.actions[0].as ?? "session";
    const edit = async (h: Hub, t: any, over: object) =>
      (await h.call("triggers.update", { projectId: "p1", triggerId: t.id, ...over })).trigger;

    it("settles session or room when it's created: the project's setting changed later moves no trigger", async () => {
      const h = await boot({});
      const before = await job(h, [JOB({ bindTicket: true })]);
      await startsIn(h, "room");
      const after = await h.create({ ...ON_REVIEW, actions: [JOB({ bindTicket: true })] });
      expect([before, after].map(asOf)).toEqual(["session", "room"]);
      // The approval pins it, and an edit that doesn't name it keeps it.
      expect(
        (await h.call("triggers.get", { projectId: "p1", triggerId: before.id })).trigger,
      ).toMatchObject({
        approved: true,
        definitionHash: before.definitionHash,
      });
      expect(asOf(await edit(h, before, { name: "Renamed" }))).toBe("session");
      const again = [JOB({ id: before.actions[0].id, bindTicket: true, prompt: "Edited" })];
      expect(asOf(await edit(h, before, { actions: again }))).toBe("session");
      // Nor does one it adds: the person's edit of a trigger that is on is approved with it.
      const added = await edit(h, before, { actions: [JOB({ bindTicket: true })] });
      expect([asOf(added), added.approved]).toEqual(["session", true]);
      await startsIn(h, "session");
      expect(asOf(await edit(h, after, { name: "Renamed" }))).toBe("room");
      const room = [{ ...again[0], as: "room" }];
      const changed = await edit(h, before, { actions: room });
      expect(changed.definitionHash).not.toBe(before.definitionHash);
    });

    it("stays a session with a model or a mode of its own, unbound or in every project, and refuses a room there", async () => {
      const h = await boot({});
      await startsIn(h, "room");
      const made = async (over: Record<string, unknown>, body: object = {}) =>
        asOf(await h.create({ ...ON_REVIEW, actions: [JOB({ ...over })], ...body }));
      const everywhere = {
        projectId: null,
        conditions: [{ on: "category", is: "done" }],
      };
      expect(await made({ bindTicket: true, model: "opus" })).toBe("session");
      expect(await made({ bindTicket: true, permissionMode: "plan" })).toBe("session");
      expect(await made({})).toBe("session");
      expect(await made({ bindTicket: true }, everywhere)).toBe("session");
      for (const own of [
        { as: "room" },
        { as: "room", bindTicket: true, model: "opus" },
        { as: "room", bindTicket: true, permissionMode: "plan" },
      ]) {
        await expect(made(own)).rejects.toThrow(/a room starts only on/);
      }
      // Its members start in the person's start mode, which may be a looser one.
      await expect(made({ as: "room", bindTicket: true }, everywhere)).rejects.toThrow(
        /Allow my actions in every project/,
      );
    });

    it("is at work while anyone in the room is, then skips a ticket whose room is open", async () => {
      const h = await boot({ rooms: true });
      const t = await job(h, [JOB({ bindTicket: true, as: "room" })]);
      const ticket = h.ticket();
      const review = async () => {
        h.change(ticket, { state: "todo" });
        await h.settle();
        h.change(ticket, { state: "review" });
        await h.settle();
        return (await h.runs(t))[0];
      };
      expect(await review()).toMatchObject({
        outcome: "done",
        actions: [{ note: "started room r1", sessionId: "job1" }],
      });
      const { input } = h.w.starts[0]!;
      expect(input).toMatchObject({ as: "room", prompt: "Review T-1" });
      expect(input).not.toHaveProperty("permissionMode");
      // Its lead rests while a member works: one live job per item still.
      const member = h.session({ status: "running" });
      h.w.rooms[0]!.members.push({ sessionId: member.id });
      h.setStatus(
        h.w.sessions.find((s) => s.id === "job1")!,
        "idle",
      );
      expect(await review()).toMatchObject({
        actions: [{ outcome: "skipped", note: expect.stringContaining("still at work") }],
      });
      // Everyone rests and the room is open: skipped, so three of these never pause the trigger.
      h.setStatus(member, "idle");
      h.w.openRoom = true;
      expect(await review()).toMatchObject({
        actions: [
          { outcome: "skipped", note: expect.stringContaining("already has an open room") },
        ],
      });
    });

    it("starts no job for a member of a room a trigger started", async () => {
      const h = await boot({ rooms: true });
      await job(h, [JOB({ bindTicket: true, as: "room" })]);
      h.change(h.ticket(), { state: "review" });
      await h.settle();
      const member = h.session({ status: "running" });
      h.w.rooms[0]!.members.push({ sessionId: member.id });
      await h.running({
        kind: "session",
        name: "Idle",
        conditions: [{ on: "status", is: "idle" }],
        heldForMin: 0,
        actions: [{ type: "startSession", prompt: "Go on" }],
      });
      h.setStatus(member, "idle");
      await h.settle();
      expect(h.w.starts).toHaveLength(1);
    });
  });

  it("skips binding for a session without a ticket", async () => {
    const h = await boot({});
    const t = await h.running({
      kind: "session",
      name: "Idle",
      conditions: [
        { on: "status", is: "idle" },
        { on: "who", is: "project session" },
      ],
      heldForMin: 0,
      actions: [{ type: "startSession", prompt: "Go on", bindTicket: true }],
    });
    h.setStatus(h.session({ status: "running" }), "idle");
    await h.settle();
    expect((await h.runs(t))[0]).toMatchObject({
      outcome: "skipped",
      actions: [{ outcome: "skipped", note: expect.stringContaining("no ticket") }],
    });
  });

  it("keeps one live job per item and three per trigger", async () => {
    const h = await boot({});
    const t = await job(h, [JOB()]);
    const a = h.ticket();
    h.change(a, { state: "review" });
    await h.settle();
    expect(h.w.starts).toHaveLength(1);
    // The same item matches again while its job still works.
    h.change(a, { state: "todo" });
    await h.settle();
    h.change(a, { state: "review" });
    await h.settle();
    expect(h.w.starts).toHaveLength(1);
    expect((await h.runs(t))[0]).toMatchObject({
      outcome: "skipped",
      actions: [{ note: expect.stringContaining("still at work") }],
    });
    // Three live jobs; a fourth is held without using tries, and a freed slot wakes it.
    for (const n of [1, 2]) h.change(h.ticket(), { state: "review", title: `T${n}` });
    await h.settle();
    expect(h.w.starts).toHaveLength(3);
    h.change(h.ticket(), { state: "review" });
    await h.settle();
    expect(h.w.starts).toHaveLength(3);
    expect((await h.runs(t))[0]).toMatchObject({ outcome: "waiting" });
    // Far longer than 12 tries of 5 minutes: it neither fails nor pauses the trigger.
    await h.time.advance(2 * HOUR);
    expect(h.w.starts).toHaveLength(3);
    expect((await h.runs(t))[0]).toMatchObject({ outcome: "waiting" });
    expect((await h.get(t)).state).toBe("on");
    h.setStatus(
      h.w.sessions.find((s) => s.id === "job1")!,
      "idle",
    );
    await h.settle();
    expect(h.w.starts).toHaveLength(4);
    expect((await h.runs(t))[0]).toMatchObject({ outcome: "done" });
  });

  it("gives up waiting for a job slot after a day, skipped, never failed", async () => {
    const h = await boot({});
    const t = await job(h, [JOB()]);
    for (let n = 0; n < 4; n++) h.change(h.ticket(), { state: "review" });
    await h.settle();
    expect(h.w.starts).toHaveLength(3);
    await h.time.advance(25 * HOUR);
    expect(h.w.starts).toHaveLength(3);
    expect((await h.runs(t))[0]).toMatchObject({
      outcome: "skipped",
      actions: [{ outcome: "skipped", note: expect.stringContaining("no job slot freed") }],
    });
    expect((await h.get(t)).state).toBe("on");
  });

  it("settles a run left waiting with nothing to wait for, at start-up", async () => {
    const h = await boot({});
    const t = await job(h, [JOB()]);
    h.w.resets = "2026-12-14T11:00:00.000Z";
    h.change(h.ticket(), { state: "review" });
    await h.settle();
    h.db.prepare("DELETE FROM triggers_pending").run();
    createStore(h.db).skipOrphans();
    expect((await h.runs(t))[0]).toMatchObject({ outcome: "skipped", note: "dev-hub stopped" });
  });

  it("starts nothing when the prompt is empty once filled in", async () => {
    const h = await boot({});
    const t = await job(h, [JOB({ prompt: "{ticket.field.area}" })]);
    h.change(h.ticket(), { state: "review" });
    await h.settle();
    expect(h.w.starts).toEqual([]);
    expect((await h.runs(t))[0]).toMatchObject({
      outcome: "skipped",
      actions: [{ note: expect.stringContaining("prompt is empty") }],
    });
  });

  it("never latches on a session its own trigger started: an idle job doesn't start the next", async () => {
    const h = await boot({});
    const t = await h.running({
      kind: "session",
      name: "Idle follow-up",
      conditions: [
        { on: "status", is: "idle" },
        { on: "who", is: "project session" },
      ],
      heldForMin: 0,
      actions: [{ type: "startSession", prompt: "Go on" }],
    });
    h.setStatus(h.session({ status: "running" }), "idle");
    await h.settle();
    expect(h.w.starts).toHaveLength(1);
    const jobSession = h.w.sessions.find((s) => s.id === "job1")!;
    h.setStatus(jobSession, "running");
    await h.settle();
    h.setStatus(jobSession, "idle");
    await h.settle();
    await h.time.advance(HOUR);
    expect(h.w.starts).toHaveLength(1);
    expect(await h.runs(t)).toHaveLength(1);
  });

  it("doesn't start a job the person edited while the run waited", async () => {
    const h = await boot({});
    const t = await job(h, [JOB({ prompt: "Original" })]);
    h.w.resets = "2026-12-14T11:00:00.000Z";
    h.change(h.ticket(), { state: "review" });
    await h.settle();
    await h.call("triggers.update", {
      projectId: "p1",
      triggerId: t.id,
      actions: [JOB({ prompt: "Edited", id: t.actions[0].id })],
    });
    h.w.resets = null;
    await h.time.advance(2 * HOUR);
    expect(h.w.starts).toEqual([]);
    expect((await h.runs(t))[0].actions[0].note).toContain("edited since this run began");
  });

  it("never latches on another trigger's job either", async () => {
    const h = await boot({});
    const idle = (name: string) => ({
      kind: "session",
      name,
      conditions: [
        { on: "status", is: "idle" },
        { on: "who", is: "project session" },
      ],
      heldForMin: 0,
      actions: [{ type: "startSession", prompt: name }],
    });
    await h.running(idle("A"));
    await h.running(idle("B"));
    h.setStatus(h.session({ status: "running" }), "idle");
    await h.settle();
    // Both started a job for the first session; neither job starts another, even after the cause rows expire.
    expect(h.w.starts).toHaveLength(2);
    for (const job of h.w.sessions.filter((s) => s.id.startsWith("job"))) {
      h.setStatus(job, "running");
      await h.settle();
      h.setStatus(job, "idle");
      await h.settle();
    }
    await h.time.advance(HOUR);
    expect(h.w.starts).toHaveLength(2);
  });

  it("counts a job however many runs came after it", async () => {
    const h = await boot({});
    const t = await job(h, [JOB()]);
    const a = h.ticket();
    h.change(a, { state: "review" });
    await h.settle();
    h.db.prepare("DELETE FROM triggers_runs").run();
    h.change(a, { state: "todo" });
    await h.settle();
    h.change(a, { state: "review" });
    await h.settle();
    expect(h.w.starts).toHaveLength(1);
    expect((await h.runs(t))[0].actions[0].note).toContain("still at work");
  });

  it("refreshes why a held retry waits, so a freed slot wakes it", async () => {
    const h = await boot({});
    const t = await job(h, [JOB()]);
    // First held by the usage limit, with no job at work...
    h.w.resets = "2026-12-14T11:00:00.000Z";
    h.change(h.ticket(), { state: "review" });
    await h.settle();
    h.w.resets = null;
    // ...then three other jobs fill the slots meanwhile.
    for (let n = 0; n < 3; n++) h.change(h.ticket(), { state: "review" });
    await h.settle();
    expect(h.w.starts).toHaveLength(3);
    // Past the reset the retry finds the slots full: held for a slot now, not for the limit.
    await h.time.advance(2 * HOUR);
    expect(h.w.starts).toHaveLength(3);
    h.setStatus(
      h.w.sessions.find((s) => s.id === "job1")!,
      "idle",
    );
    await h.settleQueue(); // no clock moves: only the wake can start it
    expect(h.w.starts).toHaveLength(4);
    expect((await h.runs(t))[0]).toMatchObject({ outcome: "done" });
  });

  it("goes on after an edit only with the definition its run began with", async () => {
    const h = await boot({});
    const t = await job(h, [JOB(), { type: "notify", text: "started" }]);
    h.w.resets = "2026-12-14T11:00:00.000Z";
    h.change(h.ticket(), { state: "review" });
    await h.settle();
    expect((await h.runs(t))[0]).toMatchObject({ outcome: "waiting" });
    // The person's edit while it waits: the notify first, the job gone (approved with the edit).
    await h.call("triggers.update", {
      projectId: "p1",
      triggerId: t.id,
      actions: [{ type: "notify", text: "now only this" }],
    });
    h.w.resets = null;
    await h.time.advance(2 * HOUR);
    expect(h.w.starts).toEqual([]);
    expect((await h.runs(t))[0].actions[0]).toMatchObject({
      outcome: "skipped",
      note: expect.stringContaining("edited since this run began"),
    });
  });

  it("waits for the usage limit's reset, then starts", async () => {
    const h = await boot({});
    const t = await job(h, [JOB()]);
    h.w.resets = new Date(Date.parse("2026-12-14T11:00:00.000Z")).toISOString();
    h.change(h.ticket(), { state: "review" });
    await h.settle();
    expect(h.w.starts).toEqual([]);
    expect((await h.runs(t))[0]).toMatchObject({
      outcome: "waiting",
      actions: [{ outcome: "pending", heldUntil: "2026-12-14T11:00:01.000Z" }],
    });
    // Tries are not used up while it waits: the reset keeps moving past 12 x 5 minutes.
    for (let i = 0; i < 14; i++) {
      h.w.resets = new Date(h.time.clock.now() + 10 * MIN).toISOString();
      await h.time.advance(10 * MIN);
    }
    expect(h.w.starts).toEqual([]);
    expect((await h.runs(t))[0].actions[0].outcome).toBe("pending");
    h.w.resets = null;
    await h.time.advance(2 * HOUR);
    expect(h.w.starts).toHaveLength(1);
    expect((await h.runs(t))[0]).toMatchObject({ outcome: "done" });
  });

  it("says in the dry run what it would start", async () => {
    const h = await boot({});
    h.change(h.ticket(), { state: "review" });
    const preview = async (over: Record<string, unknown>) => {
      const draft = { ...ON_REVIEW, heldForMin: 0, actions: [JOB(over)] };
      const { result } = await h.call("triggers.test", { projectId: "p1", draft });
      return JSON.stringify(result.preview);
    };
    expect(await preview({ permissionMode: "plan" })).toContain(
      "Start a session in plan mode: Review T-1",
    );
    expect(await preview({ bindTicket: true, as: "room" })).toContain(
      "Start a room on the ticket, its members in your start mode: Review T-1",
    );
  });
});

describe("moveTicket", () => {
  const MOVE = (state: string) => ({ type: "moveTicket", state });

  it("moves the ticket through tickets.update as the person", async () => {
    const h = await boot({});
    const t = await job(h, [MOVE("done")]);
    const ticket = h.ticket();
    h.change(ticket, { state: "review" });
    await h.settle();
    // From the feature's own context, signed as the trigger: a live source's agentsWrite applies.
    expect(h.w.moves).toEqual([
      { ticketId: ticket.id, state: "done", from: "triggers", trigger: "Review" },
    ]);
    expect(await h.runs(t)).toMatchObject([{ outcome: "done" }]);
  });

  it("refuses a state the project doesn't have, and an all-projects trigger", async () => {
    const h = await boot({});
    await expect(h.create({ ...ON_REVIEW, actions: [MOVE("nowhere")] })).rejects.toThrow(
      /no state "nowhere"/,
    );
    await expect(
      h.create({
        projectId: null,
        kind: "ticket",
        name: "All",
        conditions: [{ on: "category", is: "done" }],
        actions: [MOVE("done")],
      }),
    ).rejects.toThrow(/all projects can't move a ticket/);
  });

  it("is a changes action and works from a session's ticket", async () => {
    const h = await boot({});
    const { ticket, session } = h.work("idle");
    const t = await h.running({
      kind: "session",
      name: "Idle moves",
      conditions: [
        { on: "status", is: "idle" },
        { on: "who", is: "project session" },
      ],
      heldForMin: 0,
      actions: [MOVE("review")],
    });
    await h.settle();
    expect(session.status).toBe("idle");
    expect(h.w.moves).toMatchObject([{ ticketId: ticket.id, state: "review" }]);
    expect(await h.runs(t)).toMatchObject([{ outcome: "done" }]);
  });

  it("is a no-op for a ticket already there", async () => {
    const h = await boot({});
    const t = await job(h, [MOVE("review")]);
    h.change(h.ticket(), { state: "review" });
    await h.settle();
    expect(h.w.moves).toEqual([]);
    expect((await h.runs(t))[0].actions[0].note).toContain("already in review");
  });

  it("doesn't fire again on its own move when the item still matches", async () => {
    const h = await boot({});
    const t = await h.running({
      kind: "ticket",
      name: "Self",
      conditions: [{ on: "state", not: "done" }],
      heldForMin: 0,
      actions: [MOVE("review")],
    });
    h.change(h.ticket(), {});
    await h.settle();
    expect(h.w.moves).toHaveLength(1);
    await h.time.advance(HOUR);
    expect(h.w.moves).toHaveLength(1);
    expect(await h.runs(t)).toHaveLength(1);
  });

  it("cuts a loop between two triggers that move a ticket back and forth", async () => {
    const h = await boot({});
    const a = await h.running({
      kind: "ticket",
      name: "To review",
      conditions: [{ on: "state", is: "todo" }],
      heldForMin: 0,
      actions: [MOVE("review")],
    });
    const b = await h.running({
      kind: "ticket",
      name: "Back to todo",
      conditions: [{ on: "state", is: "review" }],
      heldForMin: 0,
      actions: [MOVE("todo")],
    });
    h.change(h.ticket(), {});
    for (let i = 0; i < 8; i++) await h.settle();
    const moves = h.w.moves.length;
    // Depth 0, 1, 2 act; the run at depth 3 is `looped` and pauses its trigger.
    expect(moves).toBe(3);
    const outcomes = [...(await h.runs(a)), ...(await h.runs(b))].map((r) => r.outcome);
    expect(outcomes).toContain("looped");
    const states = [(await h.get(a)).state, (await h.get(b)).state];
    expect(states).toContain("paused");
    for (let i = 0; i < 4; i++) await h.settle();
    expect(h.w.moves).toHaveLength(moves);
  });

  it("pins the project's states for a session trigger that moves a ticket", async () => {
    const h = await boot({});
    const t = await h.create({
      kind: "session",
      name: "Idle moves",
      conditions: [{ on: "status", is: "idle" }],
      heldForMin: 0,
      actions: [MOVE("review")],
    });
    const plain = await h.create({
      kind: "session",
      name: "Idle stops",
      conditions: [{ on: "status", is: "idle" }],
      heldForMin: 0,
      actions: [{ type: "stopSessions" }],
    });
    const { meaningsHash: moving } = await h.call("triggers.get", {
      projectId: "p1",
      triggerId: t.id,
    });
    const { meaningsHash: stopping } = await h.call("triggers.get", {
      projectId: "p1",
      triggerId: plain.id,
    });
    expect(moving).not.toBe(stopping);
  });
});

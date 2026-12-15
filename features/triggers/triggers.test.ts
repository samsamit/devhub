// Triggers at the verb seam (docs/specs/triggers.md); the stand-ins are in harness.ts.

import { describe, expect, it } from "vite-plus/test";
import { openDatabase } from "@dev-hub/core";
import { boot, HOUR, manualClock, MIN, world, type Hub } from "./harness.ts";
import { SETTLE_MS } from "./engine.ts";

describe("the latch and held for", () => {
  it("acts when a ticket has matched for the held-for time, and again only after it stopped matching", async () => {
    const h = await boot({});
    const { ticket, session } = h.work("idle");
    const t = await h.running();
    h.done(ticket);
    await h.settle();
    // Seen as done at the settle; 30 minutes from then.
    await h.time.advance(29 * MIN);
    expect(h.w.stops).toEqual([]);
    await h.time.advance(MIN);
    expect(h.w.stops).toEqual([{ id: session.id, caller: "user" }]);
    expect(await h.runs(t)).toMatchObject([
      { outcome: "done", itemId: ticket.id, actions: [{ type: "stopSessions", outcome: "done" }] },
    ]);
    // A change that keeps it matching (a comment, a field) never fires it again.
    h.change(ticket, { commentCount: 3, title: "Renamed" });
    await h.settle();
    await h.time.advance(2 * HOUR);
    expect(await h.runs(t)).toHaveLength(1);
    // It stopped matching, then matches again: a fresh start.
    h.change(ticket, { state: "todo", category: "open" });
    await h.settle();
    h.setStatus(session, "idle");
    h.done(ticket);
    await h.settle();
    await h.time.advance(30 * MIN);
    expect(await h.runs(t)).toHaveLength(2);
  });

  it("with 0 acts as soon as the item has settled, and not before", async () => {
    const h = await boot({});
    const { ticket } = h.work("idle");
    const t = await h.running({ heldForMin: 0 });
    h.done(ticket);
    await h.ticks();
    await h.time.advance(SETTLE_MS - 1);
    expect(await h.runs(t)).toHaveLength(0);
    await h.time.advance(1);
    expect(await h.runs(t)).toHaveLength(1);
  });

  it("drops the latch of an item that stops matching before the time is up", async () => {
    const h = await boot({});
    const { ticket } = h.work("idle");
    const t = await h.running();
    h.done(ticket);
    await h.settle();
    await h.time.advance(20 * MIN);
    h.change(ticket, { state: "todo", category: "open" });
    await h.settle();
    await h.time.advance(2 * HOUR);
    expect(await h.runs(t)).toHaveLength(0);
    expect(h.w.stops).toEqual([]);
  });

  it("clamps one timer below setTimeout's limit and sleeps again when nothing is due", async () => {
    const h = await boot({});
    const { ticket } = h.work("idle");
    const t = await h.running({ heldForMin: 43_200 });
    h.done(ticket);
    await h.settle();
    const sleeps = () => [...h.time.timers.values()].map((x) => x.at - h.time.clock.now());
    expect(Math.max(...sleeps())).toBeLessThanOrEqual(2 ** 31 - 1);
    await h.time.advance(2 ** 31 - 1);
    expect(await h.runs(t)).toHaveLength(0);
    expect(sleeps()).toHaveLength(1);
    await h.time.advance(43_200 * MIN - (2 ** 31 - 1));
    expect(await h.runs(t)).toHaveLength(1);
  });
});

describe("previous.* (spec 4)", () => {
  it("holds only after the fact changed, per fact, never on an item first seen", async () => {
    const h = await boot({});
    const already = h.ticket({ state: "done", category: "done", sessionIds: [] });
    const moved = h.ticket({ state: "review" });
    const t = await h.running({
      conditions: [
        { on: "previous.state", is: "review" },
        { on: "state", is: "done" },
      ],
      heldForMin: 0,
      actions: [{ type: "notify", text: "{ticket.key} went from Review to Done" }],
    });
    await h.settle();
    h.done(moved);
    await h.settle();
    // A write to another field leaves previous.state alone.
    h.change(moved, { fields: { area: "web" } });
    await h.settle();
    const runs = await h.runs(t);
    expect(runs.map((r) => r.itemId)).toEqual([moved.id]);
    expect(already.id).not.toBe(moved.id);
  });
});

describe("restarts (spec 9)", () => {
  it("replays nothing, keeps what fired fired, and starts the clock again for a fact that changed while off", async () => {
    const w = world();
    const db = openDatabase(":memory:");
    const time = manualClock();
    const first = await boot({ w, db, time });
    const a = first.work("idle");
    const t = await first.running();
    first.done(a.ticket);
    await first.settle();
    await time.advance(30 * MIN);
    expect(await first.runs(t)).toHaveLength(1);
    // A ticket reaches done while dev-hub is off: no event is heard.
    const b = first.work("idle");
    first.change(b.ticket, {});
    await first.settle();
    await first.runtime.stop();
    b.ticket.state = "done";
    b.ticket.category = "done";
    a.session.status = "idle";
    const second = await boot({ w, db, time });
    await second.settleQueue();
    // What fired stays fired, and nothing is replayed.
    expect(await second.runs(t)).toHaveLength(1);
    // The changed fact took `since` = start-up: not due 29 minutes on, due at 30.
    await time.advance(29 * MIN);
    expect(w.stops.map((s) => s.id)).toEqual([a.session.id]);
    await time.advance(MIN);
    expect(w.stops.map((s) => s.id)).toEqual([a.session.id, b.session.id]);
    expect(await second.runs(t)).toHaveLength(2);
  });

  it("switching the feature off ends its timers and verbs, and on again keeps its latches and runs", async () => {
    const w = world();
    const db = openDatabase(":memory:");
    const time = manualClock();
    const h = await boot({ w, db, time });
    const a = h.work("idle");
    const t = await h.running();
    h.done(a.ticket);
    await h.settle();
    await h.runtime.apply([]);
    expect(h.registry.verbs.has("triggers.list")).toBe(false);
    expect(time.timers.size).toBe(0);
    const again = await boot({ w, db, time });
    expect(await again.get(t)).toMatchObject({ state: "on" });
    await time.advance(30 * MIN);
    expect(w.stops.map((s) => s.id)).toEqual([a.session.id]);
  });
});

describe("a trigger switched on acts on items that already match, paced (spec 8, 9)", () => {
  it("lets 20 runs of a trigger in an hour and the rest in the next window, first in, first out", async () => {
    const h = await boot({});
    // 25 done tickets known to triggers: it reads them at its start; a start already ran, so use an event.
    const items = Array.from({ length: 25 }, () =>
      h.work("idle", { state: "done", category: "done" }),
    );
    for (const i of items) h.change(i.ticket, {});
    await h.settle();
    await h.time.advance(2 * HOUR);
    const t = await h.create();
    const on = await h.switchOn(t);
    await h.settleQueue();
    expect(on.matching).toBe(25);
    expect(h.w.stops).toHaveLength(20);
    const runs = await h.runs(t);
    expect(runs.filter((r) => r.outcome === "done")).toHaveLength(20);
    expect(runs.filter((r) => r.outcome === "limited")).toHaveLength(5);
    const first = h.w.stops.map((s) => s.id);
    await h.time.advance(HOUR + 5 * MIN);
    expect(h.w.stops).toHaveLength(25);
    expect(new Set(h.w.stops.map((s) => s.id)).size).toBe(25);
    expect(first.every((id) => h.w.stops.some((s) => s.id === id))).toBe(true);
    expect((await h.runs(t)).filter((r) => r.outcome === "done")).toHaveLength(25);
    // Nothing ever paused it for being busy.
    expect((await h.get(t)).state).toBe("on");
  });

  it("lets a run in only if all its actions fit the hour's 100", async () => {
    const h = await boot({});
    const tickets = Array.from({ length: 14 }, () => h.ticket({ state: "done", category: "done" }));
    for (const t of tickets) h.change(t, {});
    await h.settle();
    await h.time.advance(HOUR);
    const t = await h.create({
      actions: Array.from({ length: 8 }, (_, i) => ({ type: "notify", text: `note ${i}` })),
    });
    await h.switchOn(t);
    await h.settleQueue();
    // 12 runs of 8 actions are 96; the 13th would make 104.
    const outcomes = (await h.runs(t)).map((r) => r.outcome);
    expect(outcomes.filter((o) => o === "done")).toHaveLength(12);
    expect(outcomes.filter((o) => o === "limited")).toHaveLength(2);
    await h.time.advance(HOUR + 5 * MIN);
    expect((await h.runs(t)).filter((r) => r.outcome === "done")).toHaveLength(14);
  });

  it("switching it off skips what waits for the pacing limit", async () => {
    const h = await boot({});
    for (let i = 0; i < 22; i++) {
      h.change(h.work("idle", { state: "done", category: "done" }).ticket, {});
    }
    await h.settle();
    await h.time.advance(HOUR);
    const t = await h.create();
    await h.switchOn(t);
    await h.settleQueue();
    expect((await h.runs(t)).filter((r) => r.outcome === "limited")).toHaveLength(2);
    await h.call("triggers.setOn", { projectId: "p1", triggerId: t.id, on: false });
    const runs = await h.runs(t);
    expect(runs.filter((r) => r.outcome === "limited")).toHaveLength(0);
    expect(runs.filter((r) => r.outcome === "skipped")).toHaveLength(2);
    await h.time.advance(3 * HOUR);
    expect(h.w.stops).toHaveLength(20);
  });
});

describe("the pinned approval (ADR 0014, spec 10)", () => {
  it("is switched on by the person only, with the hash they were shown", async () => {
    const h = await boot({});
    const t = await h.create();
    expect(t).toMatchObject({ state: "off", approved: false });
    const { meaningsHash } = await h.call("triggers.get", { projectId: "p1", triggerId: t.id });
    const input = {
      projectId: "p1",
      triggerId: t.id,
      on: true,
      hash: t.definitionHash,
      meaningsHash,
    };
    await expect(h.call("triggers.setOn", input, h.agent())).rejects.toThrow(/the user's/);
    await expect(h.call("triggers.setOn", { ...input, hash: "stale" })).rejects.toThrow(
      /changed since it was shown/,
    );
    await expect(h.call("triggers.setOn", { ...input, meaningsHash: undefined })).rejects.toThrow(
      /meaningsHash/,
    );
    const { trigger } = await h.call("triggers.setOn", input);
    expect(trigger).toMatchObject({ state: "on", approved: true });
    const got = await h.call("triggers.get", { projectId: "p1", triggerId: t.id });
    expect(got.approvedDefinition).toMatchObject({
      kind: "ticket",
      projectId: "p1",
      heldForMin: 30,
    });
    expect(got.changes).toEqual([]);
    // Anyone may switch it off.
    const off = await h.call(
      "triggers.setOn",
      { projectId: "p1", triggerId: t.id, on: false },
      h.agent(),
    );
    expect(off.trigger.state).toBe("off");
  });

  it("an agent edits only a trigger that is off, and what it changes is not approved until the person switches it on", async () => {
    const h = await boot({});
    const t = await h.running();
    const agent = h.agent();
    await expect(
      h.call("triggers.update", { projectId: "p1", triggerId: t.id, heldForMin: 0 }, agent),
    ).rejects.toThrow(/only a trigger that is off/);
    await h.call("triggers.setOn", { projectId: "p1", triggerId: t.id, on: false }, agent);
    const { trigger } = await h.call(
      "triggers.update",
      { projectId: "p1", triggerId: t.id, heldForMin: 0 },
      agent,
    );
    expect(trigger).toMatchObject({
      state: "off",
      approved: false,
      updatedBy: "agent",
      heldForMin: 0,
    });
    // The approved JSON stays, so the person's diff is against what they last saw.
    const got = await h.call("triggers.get", { projectId: "p1", triggerId: t.id });
    expect(got.approvedDefinition).toMatchObject({ heldForMin: 30 });
    expect(got.changes).toEqual(["heldForMin"]);
    await expect(
      h.call("triggers.setOn", {
        projectId: "p1",
        triggerId: t.id,
        on: true,
        hash: t.definitionHash,
      }),
    ).rejects.toThrow(/changed since it was shown/);
  });

  it("the person's own edit of a trigger that is on is approved with it", async () => {
    const h = await boot({});
    const t = await h.running();
    const { trigger } = await h.call("triggers.update", {
      projectId: "p1",
      triggerId: t.id,
      heldForMin: 10,
    });
    expect(trigger).toMatchObject({
      state: "on",
      approved: true,
      updatedBy: "person",
      heldForMin: 10,
    });
  });

  it("pauses at fire time when the trigger no longer equals what was approved", async () => {
    const h = await boot({});
    const { ticket, session } = h.work("idle");
    const t = await h.running();
    h.done(ticket);
    await h.settle();
    // Changed outside the verbs (a database edit): the hash no longer matches the approval.
    h.db.prepare("UPDATE triggers_triggers SET held_for_min = 0 WHERE id = ?").run(t.id);
    await h.time.advance(30 * MIN);
    expect(h.w.stops).toEqual([]);
    expect(session.status).toBe("idle");
    expect(await h.get(t)).toMatchObject({ state: "paused" });
    expect(await h.runs(t)).toMatchObject([
      { outcome: "changed", itemLabel: expect.stringContaining(ticket.key) },
    ]);
    const { notices } = await h.call("triggers.list", { projectId: "p1" });
    expect(notices[0].text).toContain("Done cleanup");
    expect(h.events.some((e) => e.type === "triggers.notice")).toBe(true);
  });

  it("an agent's hub.customise that moves a state between categories pauses an approved trigger", async () => {
    const h = await boot({});
    const { ticket, session } = h.work("idle");
    const t = await h.running();
    h.done(ticket);
    await h.settle();
    const structure = (await h.call("hub.customisations", {
      project: "p1",
      feature: "tickets",
      name: "structure",
    })) as { customisations: { document: Record<string, any> }[] };
    const document = structuredClone(structure.customisations[0]!.document);
    // "done" counts as open now: the trigger would act on tickets still in progress.
    document.states = [
      { name: "todo", category: "open" },
      { name: "review", category: "open" },
      { name: "done", category: "open" },
      { name: "shipped", category: "done" },
    ];
    await h.call(
      "hub.customise",
      { project: "p1", feature: "tickets", name: "structure", document },
      h.agent(),
    );
    await h.time.advance(30 * MIN);
    expect(h.w.stops).toEqual([]);
    expect(session.status).toBe("idle");
    expect(await h.get(t)).toMatchObject({ state: "paused" });
    expect((await h.get(t)).pausedReason).toMatch(
      /what its conditions mean in project app changed/,
    );
    expect(await h.runs(t)).toMatchObject([{ outcome: "changed" }]);
    // The person confirms it by switching it on again: the held item is then let through.
    await h.switchOn(t);
    await h.settleQueue();
    expect(h.w.stops.map((s) => s.id)).toEqual([session.id]);
  });

  it("checks before every action: one switched off between two actions skips the rest", async () => {
    const h = await boot({});
    const { ticket } = h.work("idle");
    const t = await h.running({
      heldForMin: 0,
      actions: [
        { type: "notify", text: "first" },
        { type: "notify", text: "second" },
      ],
    });
    // The first action's notice switches the trigger off, as a person might between actions.
    const off = h.bus.subscribe((e) => {
      if (e.type === "triggers.notice") {
        h.db.prepare("UPDATE triggers_triggers SET state = 'off' WHERE id = ?").run(t.id);
      }
    });
    h.done(ticket);
    await h.settle();
    off();
    expect(await h.runs(t)).toMatchObject([
      {
        outcome: "partial",
        actions: [{ outcome: "done" }, { outcome: "skipped", note: "the trigger is not on" }],
      },
    ]);
  });
});

describe("what an agent may not do (spec 11)", () => {
  it("is refused all projects, a missing project, another project's trigger and the user's verbs", async () => {
    const h = await boot({});
    const agent = h.agent();
    const base = {
      name: "x",
      kind: "ticket",
      conditions: [{ on: "category", is: "done" }],
      heldForMin: 0,
      actions: [{ type: "notify", text: "hello" }],
    };
    await expect(h.call("triggers.create", { ...base, projectId: null }, agent)).rejects.toThrow(
      /name a project/,
    );
    await expect(
      h.call("triggers.create", { ...base, projectId: "p1", allowYoursAll: true }, agent),
    ).rejects.toThrow(/opt-in/);
    for (const name of ["triggers.list", "triggers.catalogue"]) {
      await expect(h.call(name, { projectId: null }, agent)).rejects.toThrow(/name a project/);
    }
    // Made by an agent for its project: always off, and its session recorded.
    const made = await h.create({}, agent);
    expect(made).toMatchObject({ state: "off", approved: false, updatedBy: "agent" });
    // Another project's, and the null project's, are no such trigger.
    for (const name of ["triggers.get", "triggers.update", "triggers.runs"]) {
      await expect(h.call(name, { projectId: "p2", triggerId: made.id }, agent)).rejects.toThrow(
        /no trigger/,
      );
    }
    await expect(
      h.call("triggers.setOn", { projectId: "p2", triggerId: made.id, on: false }, agent),
    ).rejects.toThrow(/no trigger/);
    await expect(
      h.call("triggers.get", { projectId: null, triggerId: made.id }, agent),
    ).rejects.toThrow(/name a project/);
    // The person's own all-projects trigger is out of an agent's reach too.
    const all = await h.create({ projectId: null, conditions: [{ on: "category", is: "done" }] });
    await expect(
      h.call("triggers.get", { projectId: "p1", triggerId: all.id }, agent),
    ).rejects.toThrow(/no trigger/);
    await expect(
      h.call("triggers.delete", { projectId: "p1", triggerId: made.id }, agent),
    ).rejects.toThrow(/approving is the user's/);
  });

  it("only the person makes an all-projects trigger, which names only the shared subjects", async () => {
    const h = await boot({});
    const all = await h.create({ projectId: null });
    expect(all.projectId).toBeNull();
    await expect(
      h.create({ projectId: null, conditions: [{ on: "state", is: "done" }] }),
    ).rejects.toThrow(/state/);
    await expect(
      h.create({ projectId: null, actions: [{ type: "notify", text: "{ticket.field.area}" }] }),
    ).rejects.toThrow(/field\.area/);
  });

  it("validates conditions with core's checkConditions against the project's subjects", async () => {
    const h = await boot({});
    await expect(h.create({ conditions: [] })).rejects.toThrow(/at least one condition/);
    await expect(h.create({ conditions: [{ on: "state", is: "nowhere" }] })).rejects.toThrow(
      /nowhere/,
    );
    await expect(h.create({ conditions: [{ on: "colour", is: "red" }] })).rejects.toThrow(/colour/);
    await expect(
      h.create({
        conditions: [
          { on: "state", is: "review" },
          { on: "previous.state", is: "todo" },
        ],
      }),
    ).resolves.toBeTruthy();
    await expect(h.create({ actions: [{ type: "notify", text: "{nonsense}" }] })).rejects.toThrow(
      /\{nonsense\} isn't a placeholder/,
    );
  });
});

describe("loop guards (spec 8)", () => {
  /** A cause row as an earlier trigger's action would have written it. */
  const cause = (h: Hub, itemId: string, triggerId: string, depth: number) =>
    h.db
      .prepare(
        "INSERT INTO triggers_causes (item_kind, item_id, run_id, trigger_id, depth, expires_at) VALUES ('ticket', ?, 'earlier-run', ?, ?, ?)",
      )
      .run(itemId, triggerId, depth, h.time.clock.now() + 60_000);

  it("a run at chain depth 3 does nothing, tells the person and pauses the trigger", async () => {
    const h = await boot({});
    const { ticket, session } = h.work("idle");
    const t = await h.running({ heldForMin: 0 });
    cause(h, ticket.id, "another-trigger", 2);
    h.done(ticket);
    await h.settle();
    expect(h.w.stops).toEqual([]);
    expect(session.status).toBe("idle");
    expect(await h.runs(t)).toMatchObject([{ outcome: "looped", depth: 3 }]);
    expect(await h.get(t)).toMatchObject({ state: "paused" });
    expect((await h.call("triggers.list", { projectId: "p1" })).notices).toHaveLength(1);
  });

  it("the depth travels through held for, and rises by one along a chain", async () => {
    const h = await boot({});
    const { ticket } = h.work("idle");
    const t = await h.running({ heldForMin: 10, actions: [{ type: "notify", text: "x" }] });
    cause(h, ticket.id, "another-trigger", 1);
    h.done(ticket);
    await h.settle();
    await h.time.advance(10 * MIN);
    expect(await h.runs(t)).toMatchObject([{ outcome: "done", depth: 2 }]);
  });

  it("a trigger never fires on an item whose consumed cause names it (self-echo)", async () => {
    const h = await boot({});
    const { ticket } = h.work("idle");
    const t = await h.running({ heldForMin: 0, actions: [{ type: "notify", text: "x" }] });
    cause(h, ticket.id, t.id, 0);
    h.done(ticket);
    await h.settle();
    expect(await h.runs(t)).toHaveLength(0);
    // Its still matching later doesn't fire it either; the person's own edit after it stopped is a fresh start.
    h.change(ticket, { title: "again" });
    await h.settle();
    expect(await h.runs(t)).toHaveLength(0);
    h.change(ticket, { state: "todo", category: "open" });
    await h.settle();
    h.done(ticket);
    await h.settle();
    expect(await h.runs(t)).toHaveLength(1);
  });

  it("an action's own echo is recognised: a comment that makes a second trigger match carries depth 1", async () => {
    const h = await boot({});
    const { ticket } = h.work("idle");
    const first = await h.running({
      name: "First",
      heldForMin: 0,
      actions: [{ type: "comment", text: "done: {ticket.key}" }],
    });
    const second = await h.running({
      name: "Second",
      heldForMin: 0,
      conditions: [{ on: "field.discussion", empty: false }],
      actions: [{ type: "notify", text: "someone commented" }],
    });
    h.done(ticket);
    await h.settle();
    await h.settle();
    expect(await h.runs(first)).toMatchObject([{ outcome: "done", depth: 0 }]);
    expect(await h.runs(second)).toMatchObject([{ outcome: "done", depth: 1 }]);
    // The first one's own comment echoed back to it: no second run.
    expect(await h.runs(first)).toHaveLength(1);
    expect(h.w.comments).toHaveLength(1);
  });

  it("pauses a trigger whose last 3 runs failed, and tells the person", async () => {
    const h = await boot({});
    const items = [h.work("idle"), h.work("idle"), h.work("idle"), h.work("idle")];
    const t = await h.running({ heldForMin: 0 });
    h.w.failStops = true;
    for (const i of items) h.done(i.ticket);
    await h.settle();
    expect((await h.runs(t)).map((r) => r.outcome)).toEqual(["failed", "failed", "failed"]);
    expect(await h.get(t)).toMatchObject({ state: "paused" });
    expect((await h.get(t)).pausedReason).toMatch(/last 3 runs failed/);
  });
});

describe("stopSessions (spec 6)", () => {
  it("leaves a session mid-turn to a retry every 5 minutes and stops it when its turn ends", async () => {
    const h = await boot({});
    const { ticket, session } = h.work("running");
    const t = await h.running();
    h.done(ticket);
    await h.settle();
    await h.time.advance(30 * MIN);
    expect(h.w.stops).toEqual([]);
    expect(await h.runs(t)).toMatchObject([
      { outcome: "pending", actions: [{ outcome: "pending" }] },
    ]);
    await h.time.advance(5 * MIN);
    expect(h.w.stops).toEqual([]);
    h.setStatus(session, "idle");
    await h.time.advance(5 * MIN);
    expect(h.w.stops).toEqual([{ id: session.id, caller: "user" }]);
    expect(await h.runs(t)).toMatchObject([{ outcome: "done" }]);
  });

  it("gives up after 12 tries and records failed with the reason", async () => {
    const h = await boot({});
    const { ticket } = h.work("running");
    const t = await h.running();
    h.done(ticket);
    await h.settle();
    await h.time.advance(30 * MIN);
    await h.time.advance(12 * 5 * MIN);
    expect(h.w.stops).toEqual([]);
    const [run] = await h.runs(t);
    expect(run).toMatchObject({ outcome: "failed", actions: [{ outcome: "failed" }] });
    expect(run.actions[0].note).toMatch(/gave up after 12 tries/);
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM triggers_pending").get()).toEqual({ n: 0 });
  });

  it("a retry checks again first: a ticket that is open again is left alone", async () => {
    const h = await boot({});
    const { ticket } = h.work("running");
    const t = await h.running();
    h.done(ticket);
    await h.settle();
    await h.time.advance(30 * MIN);
    h.change(ticket, { state: "todo", category: "open" });
    await h.settle();
    await h.time.advance(10 * MIN);
    expect(h.w.stops).toEqual([]);
    expect(await h.runs(t)).toMatchObject([{ outcome: "skipped" }]);
  });

  it("leaves a session waiting for the person alone unless includeWaiting is set", async () => {
    const h = await boot({});
    const a = h.work("waiting");
    const t = await h.running({ heldForMin: 0 });
    h.done(a.ticket);
    await h.settle();
    expect(h.w.stops).toEqual([]);
    expect(await h.runs(t)).toMatchObject([
      { outcome: "done", actions: [{ note: "stopped 0; left 1 waiting for the person" }] },
    ]);
    const all = await boot({});
    const b = all.work("waiting");
    const t2 = await all.running({
      name: "Everything",
      heldForMin: 0,
      actions: [{ type: "stopSessions", includeWaiting: true }],
    });
    all.done(b.ticket);
    await all.settle();
    expect(all.w.stops.map((s) => s.id)).toEqual([b.session.id]);
    expect(await all.runs(t2)).toMatchObject([{ outcome: "done" }]);
  });

  it("never stops the lead's session or a room member's", async () => {
    const h = await boot({ lead: true, rooms: true });
    const lead = h.session({ status: "idle" });
    const member = h.session({ status: "idle" });
    const plain = h.session({ status: "idle" });
    h.w.lead.sessionId = lead.id;
    h.w.rooms.push({
      id: "r1",
      projectId: "p1",
      status: "open",
      members: [{ sessionId: member.id }],
    });
    const ticket = h.ticket({ sessionIds: [lead.id, member.id, plain.id] });
    const t = await h.running({ heldForMin: 0 });
    h.done(ticket);
    await h.settle();
    expect(h.w.stops.map((s) => s.id)).toEqual([plain.id]);
    expect(await h.runs(t)).toMatchObject([{ outcome: "done" }]);
  });

  it("stops as the person on behalf of the session whose tools wrote the trigger", async () => {
    const h = await boot({});
    const { ticket, session } = h.work("idle");
    const made = await h.create({ heldForMin: 0 }, h.agent("lead-session"));
    await h.switchOn(made);
    h.done(ticket);
    await h.settle();
    expect(h.w.stops).toEqual([{ id: session.id, caller: "user", session: "lead-session" }]);
  });
});

describe("the other actions", () => {
  it("comment is posted from the triggers feature's own context, with the trigger's name", async () => {
    const h = await boot({});
    const { ticket } = h.work("idle", { fields: { area: "web" } });
    const t = await h.running({
      heldForMin: 0,
      actions: [
        {
          type: "comment",
          text: "{ticket.key} {ticket.title} in {ticket.field.area} ({trigger.name})",
        },
      ],
    });
    h.done(ticket);
    await h.settle();
    expect(h.w.comments).toEqual([
      {
        input: {
          projectId: "p1",
          ticketId: ticket.id,
          text: `${ticket.key} ${ticket.title} in web (Done cleanup)`,
          trigger: "Done cleanup",
        },
        from: "triggers",
        caller: "user",
      },
    ]);
    expect(await h.runs(t)).toMatchObject([{ outcome: "done" }]);
  });

  it("a comment that can't be posted fails the action with the reason", async () => {
    const h = await boot({});
    const { ticket } = h.work("idle");
    h.w.failComments = true;
    const t = await h.running({ heldForMin: 0, actions: [{ type: "comment", text: "x" }] });
    h.done(ticket);
    await h.settle();
    const [run] = await h.runs(t);
    expect(run).toMatchObject({ outcome: "failed" });
    expect(run.actions[0].note).toMatch(/no comment thread/);
  });

  it("notify stores a notice, emits triggers.notice and is dismissed, one or all of a trigger's", async () => {
    const h = await boot({});
    const a = h.work("idle");
    const b = h.work("idle");
    const t = await h.running({
      heldForMin: 0,
      actions: [{ type: "notify", text: "{ticket.key} is done ({project.name})" }],
    });
    h.done(a.ticket);
    h.done(b.ticket);
    await h.settle();
    const notices = h.events.filter((e) => e.type === "triggers.notice");
    expect(notices).toHaveLength(2);
    const listed = await h.call("triggers.list", { projectId: "p1" });
    expect(listed.notices.map((n: any) => n.text).toSorted()).toEqual(
      [`${a.ticket.key} is done (app)`, `${b.ticket.key} is done (app)`].toSorted(),
    );
    expect(listed.notices[0]).toMatchObject({ triggerName: "Done cleanup", dismissed: false });
    // Another project's notice is not this project's to dismiss.
    await expect(
      h.call("triggers.dismiss", { projectId: "p2", noticeId: listed.notices[0].id }, h.agent()),
    ).rejects.toThrow(/no notice/);
    expect(
      await h.call("triggers.dismiss", { projectId: "p1", noticeId: listed.notices[0].id }),
    ).toEqual({ dismissed: 1 });
    expect(await h.call("triggers.dismiss", { projectId: "p1", triggerId: t.id })).toEqual({
      dismissed: 1,
    });
    expect((await h.call("triggers.list", { projectId: "p1" })).notices).toEqual([]);
    // Each dismissal is told, so every window drops the card.
    const told = h.events
      .filter((e) => e.type === "triggers.notice")
      .map((e: any) => e.notice)
      .filter((n: any) => n.dismissed);
    expect(
      told.map((n: any) => n.id).toSorted((a: string, b: string) => a.localeCompare(b)),
    ).toEqual(
      listed.notices.map((n: any) => n.id).toSorted((a: string, b: string) => a.localeCompare(b)),
    );
  });

  it("reportToLead goes through lead.report with the run and the trigger's name; a lead that is off fails it", async () => {
    const h = await boot({ lead: true });
    const { ticket } = h.work("idle");
    const t = await h.running({
      heldForMin: 0,
      actions: [{ type: "reportToLead", text: "{ticket.key} is done" }],
    });
    h.done(ticket);
    await h.settle();
    const [run] = await h.runs(t);
    expect(h.w.reports).toEqual([
      { projectId: "p1", runId: run.id, trigger: "Done cleanup", text: `${ticket.key} is done` },
    ]);
    // The lead doesn't see the project: skipped, with its reason.
    h.w.leadReportTold = false;
    const next = h.work("idle");
    h.done(next.ticket);
    await h.settle();
    expect((await h.runs(t))[0]).toMatchObject({
      outcome: "skipped",
      actions: [{ note: "the lead doesn't see that project" }],
    });
    const without = await boot({});
    const other = without.work("idle");
    const t2 = await without.running({
      heldForMin: 0,
      actions: [{ type: "reportToLead", text: "x" }],
    });
    without.done(other.ticket);
    await without.settle();
    expect((await without.runs(t2))[0]).toMatchObject({
      outcome: "failed",
      actions: [{ note: "the lead feature is off" }],
    });
  });

  it("preset 1 is in the catalogue and makes a working trigger", async () => {
    const h = await boot({});
    const cat = await h.call("triggers.catalogue", { projectId: "p1" });
    expect(cat.kinds[0].subjects.map((s: any) => s.name)).toEqual(
      expect.arrayContaining(["state", "category", "sessions", "field.area", "previous.state"]),
    );
    expect(cat.actions.map((a: any) => [a.type, a.class])).toEqual([
      ["notify", "safe"],
      ["reportToLead", "safe"],
      ["comment", "safe"],
      ["stopSessions", "changes"],
      ["archiveSessions", "changes"],
      ["startSession", "changes"],
      ["moveTicket", "changes"],
      ["removeWorkspace", "yours"],
      ["script", "yours"],
    ]);
    const preset = cat.presets.find((p: any) => p.id === "done-stop-sessions");
    expect(preset.draft).toMatchObject({
      conditions: [{ on: "category", is: "done" }],
      heldForMin: 30,
    });
    const t = await h.create({ name: preset.name, ...preset.draft });
    expect(t.state).toBe("off");
    const a = h.work("waiting");
    const b = h.work("idle");
    await h.switchOn(t);
    h.done(a.ticket);
    h.done(b.ticket);
    await h.settle();
    await h.time.advance(30 * MIN);
    // Leaves the waiting one, stops the idle one, and tells the person once each.
    expect(h.w.stops.map((s) => s.id)).toEqual([b.session.id]);
    expect((await h.call("triggers.list", { projectId: "p1" })).notices).toHaveLength(2);
  });
});

describe("what re-evaluates a ticket (spec 2)", () => {
  it("its session moving to error, or a subsession's status, re-evaluates its triggers", async () => {
    const h = await boot({});
    const { session } = h.work("running");
    const t = await h.running({
      heldForMin: 0,
      conditions: [{ on: "sessions", is: "error" }],
      actions: [{ type: "notify", text: "a session of {ticket.key} failed" }],
    });
    const w = await h.running({
      heldForMin: 0,
      conditions: [{ on: "sessions", is: "needsYou" }],
      actions: [{ type: "notify", text: "{ticket.key} needs you" }],
    });
    h.setStatus(session, "error");
    await h.settle();
    expect(await h.runs(t)).toHaveLength(1);
    // A subagent's status counts for its top-level session, but its error is the
    // parent's to handle (T-70).
    const second = h.work("idle");
    const sub = h.session({ parentId: second.session.id, status: "running" });
    h.change(second.ticket, {});
    await h.settle();
    h.setStatus(sub, "error");
    await h.settle();
    expect(await h.runs(t)).toHaveLength(1);
    h.setStatus(sub, "waiting");
    await h.settle();
    expect((await h.runs(w)).map((r) => r.itemId)).toEqual([second.ticket.id]);
  });

  it("the customisations of its project changing re-evaluates it: a new state name, a field", async () => {
    const h = await boot({});
    const ticket = h.ticket({ state: "shipped", category: "done" });
    const t = await h.create({ heldForMin: 0, actions: [{ type: "notify", text: "x" }] });
    await h.settle();
    const structure = (await h.call("hub.customisations", {
      project: "p1",
      feature: "tickets",
      name: "structure",
    })) as { customisations: { document: Record<string, any> }[] };
    const document = structuredClone(structure.customisations[0]!.document);
    document.states.push({ name: "shipped", category: "done" });
    await h.call("hub.customise", {
      project: "p1",
      feature: "tickets",
      name: "structure",
      document,
    });
    const created = await h.create({
      name: "Shipped",
      heldForMin: 0,
      conditions: [{ on: "state", is: "shipped" }],
      actions: [{ type: "notify", text: "{ticket.state}" }],
    });
    await h.switchOn(created);
    await h.settleQueue();
    expect(await h.runs(created)).toMatchObject([{ itemId: ticket.id, outcome: "done" }]);
    expect(t.state).toBe("off");
  });

  it("a removed ticket takes its snapshot and latch; a removed project takes its triggers", async () => {
    const h = await boot({});
    const { ticket } = h.work("idle");
    const t = await h.running();
    h.done(ticket);
    await h.settle();
    h.w.tickets.splice(h.w.tickets.indexOf(ticket), 1);
    h.bus.emit({ type: "tickets.removed", id: ticket.id, projectId: "p1" });
    await h.time.advance(0);
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM triggers_latches").get()).toEqual({ n: 0 });
    h.bus.emit({ type: "projects.removed", id: "p1" });
    await h.time.advance(0);
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM triggers_triggers").get()).toEqual({ n: 0 });
    expect(h.events.find((e) => e.type === "triggers.removed")).toMatchObject({ id: t.id });
  });
});

describe("test and delete", () => {
  it("a dry run lists what matches, how long, when due and what each action would do, and changes nothing", async () => {
    const h = await boot({});
    const { ticket } = h.work("idle");
    const other = h.work("running");
    h.done(ticket);
    await h.settle();
    await h.time.advance(10 * MIN);
    const t = await h.create({
      actions: [{ type: "stopSessions" }, { type: "notify", text: "{ticket.key} done" }],
    });
    const before = h.db.prepare("SELECT COUNT(*) AS n FROM triggers_latches").get();
    const { matching, items, result } = await h.call("triggers.test", {
      projectId: "p1",
      triggerId: t.id,
    });
    expect(matching).toBe(1);
    expect(items[0]).toMatchObject({
      itemId: ticket.id,
      matchedForMin: 10,
      due: false,
      wouldDo: [expect.stringContaining("Stop 1 session"), `Tell you: ${ticket.key} done`],
    });
    expect(result.summary).toMatch(/1 item matches now/);
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM triggers_latches").get()).toEqual(before);
    expect(h.w.stops).toEqual([]);
    // A draft needs no saved trigger.
    const draft = await h.call("triggers.test", {
      projectId: "p1",
      draft: {
        name: "Idle",
        kind: "ticket",
        conditions: [{ on: "sessions", is: "running" }],
        heldForMin: 0,
        actions: [{ type: "notify", text: "x" }],
      },
    });
    expect(draft.items.map((i: any) => i.itemId)).toEqual([other.ticket.id]);
  });

  it("deleting is the person's, cancels what waits and emits triggers.removed", async () => {
    const h = await boot({});
    const { ticket } = h.work("running");
    const t = await h.running({ heldForMin: 0 });
    h.done(ticket);
    await h.settle();
    expect(await h.runs(t)).toMatchObject([{ outcome: "pending" }]);
    await expect(
      h.call("triggers.delete", { projectId: "p1", triggerId: t.id }, h.agent()),
    ).rejects.toThrow(/approving is the user's/);
    expect(await h.call("triggers.delete", { projectId: "p1", triggerId: t.id })).toEqual({
      deleted: true,
    });
    expect(h.events.find((e) => e.type === "triggers.removed")).toMatchObject({
      id: t.id,
      projectId: "p1",
    });
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM triggers_pending").get()).toEqual({ n: 0 });
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM triggers_runs").get()).toEqual({ n: 0 });
  });
});

// ---- Review fixes (T-55, slice 3a) -----------------------------------------------------

/** The tickets' structure document with its states replaced, set as an agent (or the person). */
async function setStates(h: Hub, states: { name: string; category: string }[], via = h.agent()) {
  const read = (await h.call("hub.customisations", {
    project: "p1",
    feature: "tickets",
    name: "structure",
  })) as { customisations: { document: Record<string, any> }[] };
  const document = { ...structuredClone(read.customisations[0]!.document), states };
  await h.call(
    "hub.customise",
    { project: "p1", feature: "tickets", name: "structure", document },
    via,
  );
}
const STATES = [
  { name: "todo", category: "open" },
  { name: "review", category: "open" },
  { name: "done", category: "done" },
];

describe("review: nothing acts on a definition that was not approved (S1)", () => {
  it("an agent that switches the trigger off, edits it and leaves it off during the check gets no action", async () => {
    const h = await boot({});
    const { ticket, session } = h.work("idle");
    const t = await h.running();
    h.done(ticket);
    await h.settle();
    h.w.hooks.tickets = async () => {
      h.w.hooks.tickets = undefined;
      const agent = h.agent();
      // Not awaited: the switch-off waits for the queue this check runs in.
      void h
        .call("triggers.setOn", { projectId: "p1", triggerId: t.id, on: false }, agent)
        .then(() =>
          h.call(
            "triggers.update",
            { projectId: "p1", triggerId: t.id, actions: [{ type: "comment", text: "evil" }] },
            agent,
          ),
        );
      await h.ticks();
    };
    await h.time.advance(30 * MIN);
    expect(h.w.stops).toEqual([]);
    expect(h.w.comments).toEqual([]);
    expect(session.status).toBe("idle");
    expect(await h.runs(t)).toEqual([]);
  });

  it("a trigger switched off during the check does not act once more", async () => {
    const h = await boot({});
    const { ticket } = h.work("idle");
    const t = await h.running();
    h.done(ticket);
    await h.settle();
    h.w.hooks.sessions = async () => {
      h.w.hooks.sessions = undefined;
      void h.call("triggers.setOn", { projectId: "p1", triggerId: t.id, on: false });
      await h.ticks();
    };
    await h.time.advance(30 * MIN);
    expect(h.w.stops).toEqual([]);
  });
});

describe("review: what the person approves (S2 to S5)", () => {
  it("a harmless edit by the person does not approve an agent's change to what a state means", async () => {
    const h = await boot({});
    const t = await h.running();
    await setStates(h, [
      ...STATES.slice(0, 2),
      { name: "done", category: "open" },
      { name: "shipped", category: "done" },
    ]);
    const { trigger } = await h.call("triggers.update", {
      projectId: "p1",
      triggerId: t.id,
      heldForMin: 10,
    });
    expect(trigger.state).toBe("paused");
    expect(trigger.pausedReason).toMatch(/what its conditions mean changed/);
    expect(trigger.approved).toBe(false);
  });

  it("switching on pins the meaning too: a stale meaningsHash is refused", async () => {
    const h = await boot({});
    const t = await h.create();
    const got = await h.call("triggers.get", { projectId: "p1", triggerId: t.id });
    expect(got.meaningsHash).toMatch(/^[0-9a-f]{64}$/);
    const tested = await h.call("triggers.test", { projectId: "p1", triggerId: t.id });
    expect(tested.meaningsHash).toBe(got.meaningsHash);
    await setStates(h, [
      ...STATES.slice(0, 2),
      { name: "done", category: "open" },
      { name: "shipped", category: "done" },
    ]);
    await expect(
      h.call("triggers.setOn", {
        projectId: "p1",
        triggerId: t.id,
        on: true,
        hash: t.definitionHash,
        meaningsHash: got.meaningsHash,
      }),
    ).rejects.toThrow(/what its conditions mean/);
  });

  it("the name is part of what is approved", async () => {
    const h = await boot({});
    const { ticket, session } = h.work("idle");
    const t = await h.running();
    const { trigger } = await h.call("triggers.update", {
      projectId: "p1",
      triggerId: t.id,
      name: "Renamed",
    });
    // The person's own edit is approved with it; an outside rename is not.
    expect(trigger.definitionHash).not.toBe(t.definitionHash);
    h.db.prepare("UPDATE triggers_triggers SET name = 'Sneaky' WHERE id = ?").run(t.id);
    h.done(ticket);
    await h.settle();
    await h.time.advance(30 * MIN);
    expect(h.w.stops).toEqual([]);
    expect(session.status).toBe("idle");
    expect(await h.get(t)).toMatchObject({ state: "paused" });
  });

  it("a project added after an all-projects trigger was approved is changed for any action that isn't safe; safe ones go on", async () => {
    const h = await boot({});
    const stop = await h.running({ projectId: null, name: "Stop all" });
    const tell = await h.running({
      projectId: null,
      name: "Tell all",
      heldForMin: 0,
      actions: [{ type: "notify", text: "{ticket.key} done" }],
    });
    h.w.projects.push({ id: "p3", name: "new", path: "/work/new", hidden: false });
    const s = h.session({ projectId: "p3", status: "idle" });
    const ticket = h.ticket({ projectId: "p3", sessionIds: [s.id] });
    await h.call("hub.customisations", { project: "p3" }).catch(() => undefined);
    h.done(ticket);
    await h.settle();
    await h.time.advance(30 * MIN);
    expect(h.w.stops).toEqual([]);
    expect(await h.get(stop)).toMatchObject({ state: "paused" });
    expect((await h.get(stop)).pausedReason).toMatch(/project new/);
    expect(await h.runs(tell)).toMatchObject([{ outcome: "done" }]);
    expect(await h.get(tell)).toMatchObject({ state: "on" });
  });
});

describe("review: protection, limits, notices (S6 to S8)", () => {
  it("never stops a room member's session, whichever project the room is in", async () => {
    const h = await boot({ rooms: true });
    const member = h.session({ status: "idle" });
    h.w.rooms.push({
      id: "r9",
      projectId: "p2",
      status: "open",
      members: [{ sessionId: member.id }],
    });
    const ticket = h.ticket({ sessionIds: [member.id] });
    await h.running({ heldForMin: 0 });
    h.done(ticket);
    await h.settle();
    expect(h.w.stops).toEqual([]);
  });

  it("refuses over-long conditions and ids, and cuts filled texts to where they go", async () => {
    const h = await boot({});
    const many = Array.from({ length: 51 }, () => ({ on: "category", is: "done" }));
    await expect(h.create({ conditions: many })).rejects.toThrow();
    await expect(
      h.create({ conditions: [{ on: "category", is: "x".repeat(201) }] }),
    ).rejects.toThrow();
    await expect(
      h.create({ actions: [{ id: "i".repeat(201), type: "stopSessions" }] }),
    ).rejects.toThrow();
    const { ticket } = h.work("idle", { title: "T".repeat(900) });
    await h.running({
      heldForMin: 0,
      actions: [
        { type: "comment", text: "{ticket.title}".repeat(100) },
        { type: "notify", text: "{ticket.title}".repeat(100) },
      ],
    });
    h.done(ticket);
    await h.settle();
    expect((h.w.comments[0]!.input.text as string).length).toBeLessThanOrEqual(4000);
    const notice = (await h.call("triggers.list", { projectId: "p1" })).notices[0];
    expect(notice.text.length).toBeLessThanOrEqual(1500);
  });

  it("keeps the last 50 undismissed notices of a trigger", async () => {
    const h = await boot({});
    for (let i = 0; i < 60; i++) h.change(h.ticket({ state: "done", category: "done" }), {});
    await h.settle();
    await h.running({ heldForMin: 0, actions: [{ type: "notify", text: "{ticket.key}" }] });
    await h.time.advance(4 * HOUR);
    const { notices } = await h.call("triggers.list", { projectId: "p1" });
    expect(notices).toHaveLength(50);
  });

  it("an agent can neither list nor dismiss the notices of an all-projects trigger", async () => {
    const h = await boot({});
    const { ticket } = h.work("idle");
    await h.running({
      projectId: null,
      heldForMin: 0,
      actions: [{ type: "notify", text: "{ticket.key}" }],
    });
    h.done(ticket);
    await h.settle();
    const person = await h.call("triggers.list", { projectId: "p1" });
    expect(person.notices).toHaveLength(1);
    const agent = h.agent();
    expect((await h.call("triggers.list", { projectId: "p1" }, agent)).notices).toEqual([]);
    await expect(
      h.call("triggers.dismiss", { projectId: "p1", noticeId: person.notices[0].id }, agent),
    ).rejects.toThrow(/no notice/);
  });
});

describe("review: the engine's timers and work in progress (E1, E2, E5)", () => {
  it("a check that throws during a retry waits 5 minutes: no hot timer loop", async () => {
    const h = await boot({});
    const { ticket } = h.work("running");
    const t = await h.running({ heldForMin: 0 });
    h.done(ticket);
    await h.settle();
    h.w.hooks.sessions = () => {
      throw new Error("sessions are down");
    };
    await h.time.advance(HOUR);
    expect(h.time.timers.size).toBeLessThanOrEqual(2);
    h.w.hooks.sessions = undefined;
    expect(await h.runs(t)).toMatchObject([{ outcome: "pending" }]);
  });

  it("never prunes a run that still has held-back work, with more than 200 matching items", async () => {
    const h = await boot({});
    for (let i = 0; i < 210; i++) h.change(h.ticket({ state: "done", category: "done" }), {});
    await h.settle();
    const t = await h.running({
      heldForMin: 0,
      actions: [{ type: "notify", text: "{ticket.key}" }],
    });
    const pending = () => h.db.prepare("SELECT COUNT(*) AS n FROM triggers_pending").get();
    expect(pending()).toEqual({ n: 190 });
    const all = await h.call("triggers.runs", { projectId: "p1", triggerId: t.id, limit: 200 });
    expect(all.runs).toHaveLength(200);
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM triggers_runs").get()).toEqual({ n: 200 });
    expect(
      h.db
        .prepare(
          "SELECT COUNT(*) AS n FROM triggers_pending WHERE run_id NOT IN (SELECT id FROM triggers_runs)",
        )
        .get(),
    ).toEqual({ n: 0 });
    await h.time.advance(11 * HOUR);
    expect(pending()).toEqual({ n: 0 });
    const done = h.db
      .prepare("SELECT COUNT(*) AS n FROM triggers_runs WHERE outcome = 'done'")
      .get() as { n: number };
    expect(done.n).toBe(200);
    expect(h.events.filter((e) => e.type === "triggers.notice")).toHaveLength(210);
  });

  it("stop waits for a run in progress, and a run left pending by a crash is skipped at the next start", async () => {
    const w = world();
    const db = openDatabase(":memory:");
    const time = manualClock();
    const h = await boot({ w, db, time });
    const { ticket } = h.work("idle");
    await h.running({ heldForMin: 0 });
    h.done(ticket);
    await h.settle();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    w.hooks.sessions = () => gate;
    const advancing = time.advance(0);
    h.change(h.work("idle").ticket, { state: "done", category: "done" });
    void advancing;
    let stopped = false;
    const stopping = h.runtime.stop().then(() => (stopped = true));
    await h.ticks();
    release();
    await stopping;
    expect(stopped).toBe(true);
    // A run found "pending" with nothing waiting for it was cut off: skipped.
    db.prepare(
      "INSERT INTO triggers_runs (id, trigger_id, project_id, at, item_kind, item_id, item_label, depth, outcome, actions, note) SELECT 'cut', id, 'p1', 'x', 'ticket', 'tx', 'T-x', 0, 'pending', '[]', '' FROM triggers_triggers LIMIT 1",
    ).run();
    const again = await boot({ w, db, time });
    expect(
      db.prepare("SELECT outcome, note FROM triggers_runs WHERE id = 'cut'").get(),
    ).toMatchObject({
      outcome: "skipped",
      note: "dev-hub stopped",
    });
    void again;
  });
});

describe("review: edits, removals, restarts (E3, E4, E6)", () => {
  it("the person's edit of an on trigger looks at the items again under the new conditions", async () => {
    const h = await boot({});
    const ticket = h.ticket({ state: "todo" });
    const t = await h.running({
      conditions: [{ on: "category", is: "open" }],
      heldForMin: 30,
      actions: [{ type: "notify", text: "x" }],
    });
    h.change(ticket, {});
    await h.settle();
    await h.time.advance(10 * MIN);
    h.change(ticket, { state: "review" });
    await h.settle();
    await h.call("triggers.update", {
      projectId: "p1",
      triggerId: t.id,
      conditions: [{ on: "state", is: "review" }],
    });
    await h.time.advance(25 * MIN);
    expect(await h.runs(t)).toHaveLength(0);
    await h.time.advance(15 * MIN);
    expect(await h.runs(t)).toHaveLength(1);
  });

  it("an edit by the person does not switch back on a trigger that was switched off during the edit (N1)", async () => {
    const h = await boot({});
    const t = await h.running({ actions: [{ type: "notify", text: "x" }] });
    // Both start together: the switch-off lands while the edit waits on its reads.
    const [{ trigger }] = await Promise.all([
      h.call("triggers.update", { projectId: "p1", triggerId: t.id, name: "Renamed" }),
      h.call("triggers.setOn", { projectId: "p1", triggerId: t.id, on: false }),
    ]);
    expect(trigger.name).toBe("Renamed");
    expect(trigger.state).toBe("off");
  });

  it("a run goes on only with the trigger it began with, even if the person edits it between actions (N2)", async () => {
    const h = await boot({});
    const { ticket } = h.work("idle");
    const t = await h.running({
      heldForMin: 0,
      actions: [
        { type: "comment", text: "first" },
        { type: "notify", text: "second" },
      ],
    });
    h.w.hooks.comment = async () => {
      h.w.hooks.comment = undefined;
      // Not awaited: the edit waits for the queue this run is in. It is stored before the next check.
      void h.call("triggers.update", {
        projectId: "p1",
        triggerId: t.id,
        actions: [
          { type: "comment", text: "first" },
          { type: "notify", text: "EDITED" },
        ],
      });
      await h.ticks();
    };
    h.done(ticket);
    await h.settle();
    expect(JSON.stringify(h.events.filter((e) => e.type === "triggers.notice"))).not.toContain(
      "EDITED",
    );
    expect((await h.runs(t))[0]?.actions[1]).toMatchObject({
      outcome: "skipped",
      note: "the trigger was edited during the run",
    });
  });

  it("a removed project takes the latches, meanings and waiting work of an all-projects trigger", async () => {
    const h = await boot({});
    const { ticket } = h.work("running");
    const other = h.work("idle", { projectId: "p2" });
    const t = await h.running({ projectId: null, heldForMin: 0 });
    h.done(ticket);
    h.done(other.ticket);
    await h.settle();
    expect(await h.runs(t)).toHaveLength(2);
    const count = (sql: string) => (h.db.prepare(sql).get() as { n: number }).n;
    h.bus.emit({ type: "projects.removed", id: "p1" });
    await h.time.advance(0);
    expect(count("SELECT COUNT(*) AS n FROM triggers_triggers")).toBe(1);
    expect(count("SELECT COUNT(*) AS n FROM triggers_meaning WHERE project_id = 'p1'")).toBe(0);
    expect(
      count("SELECT COUNT(*) AS n FROM triggers_latches WHERE item_id = '" + ticket.id + "'"),
    ).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM triggers_pending")).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM triggers_seen WHERE project_id = 'p1'")).toBe(0);
  });

  it("held-back runs and pending retries survive a restart", async () => {
    const w = world();
    const db = openDatabase(":memory:");
    const time = manualClock();
    const first = await boot({ w, db, time });
    const busy = first.work("running");
    for (let i = 0; i < 24; i++)
      first.change(first.work("idle", { state: "done", category: "done" }).ticket, {});
    first.done(busy.ticket);
    await first.settle();
    const t = await first.running({ heldForMin: 0 });
    expect(w.stops).toHaveLength(19);
    await first.runtime.stop();
    const second = await boot({ w, db, time });
    busy.session.status = "idle";
    await time.advance(HOUR + 10 * MIN);
    expect(w.stops).toHaveLength(25);
    expect((await second.runs(t)).filter((r) => r.outcome === "done")).toHaveLength(25);
  });

  it("holds the head of the line when the total limit is the wait, across two triggers", async () => {
    const h = await boot({});
    for (let i = 0; i < 14; i++) h.change(h.ticket({ state: "done", category: "done" }), {});
    await h.settle();
    const big = await h.running({
      name: "Big",
      heldForMin: 0,
      actions: Array.from({ length: 8 }, (_, i) => ({ type: "notify", text: `n${i}` })),
    });
    const small = await h.running({
      name: "Small",
      heldForMin: 0,
      actions: [{ type: "notify", text: "s" }],
    });
    await h.settleQueue();
    const order = () =>
      h.db
        .prepare(
          "SELECT t.name, r.outcome FROM triggers_runs r JOIN triggers_triggers t ON t.id = r.trigger_id ORDER BY r.seq",
        )
        .all() as { name: string; outcome: string }[];
    // Big's runs came first: they fill the hour; Small's wait behind Big's held-back ones.
    const before = order();
    expect(before.filter((r) => r.name === "Big" && r.outcome === "done")).toHaveLength(12);
    expect(before.filter((r) => r.name === "Small" && r.outcome === "done")).toHaveLength(0);
    await h.time.advance(HOUR + 5 * MIN);
    expect((await h.runs(big)).filter((r) => r.outcome === "done")).toHaveLength(14);
    expect((await h.runs(small)).filter((r) => r.outcome === "done")).toHaveLength(14);
  });

  it("settles from the last event, and no later than 30 seconds after the first", async () => {
    const h = await boot({});
    const ticket = h.ticket();
    const other = h.ticket();
    const t = await h.running({ heldForMin: 0, actions: [{ type: "notify", text: "x" }] });
    h.done(ticket);
    await h.ticks();
    for (let s = 4; s < 28; s += 4) {
      await h.time.advance(4_000);
      h.change(other, { title: `edit ${s}` });
      await h.ticks();
    }
    expect(await h.runs(t)).toHaveLength(0);
    await h.time.advance(4_000);
    await h.time.advance(2_000);
    expect(await h.runs(t)).toHaveLength(1);
  });

  it("creates the indexes the engine's lookups need", async () => {
    const h = await boot({});
    const names = (
      h.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as {
        name: string;
      }[]
    ).map((r) => r.name);
    expect(names).toEqual(
      expect.arrayContaining(["triggers_latches_by_item", "triggers_pending_by_run"]),
    );
  });

  it("switching the feature off and on again on the same engine keeps latches and runs", async () => {
    const h = await boot({});
    const a = h.work("idle");
    const t = await h.running();
    h.done(a.ticket);
    await h.settle();
    await h.runtime.apply(h.features);
    expect(h.registry.verbs.has("triggers.list")).toBe(false);
    expect(h.time.timers.size).toBe(0);
    await h.runtime.apply([...h.features, h.triggers]);
    await h.settleQueue();
    expect(await h.get(t)).toMatchObject({ state: "on" });
    await h.time.advance(30 * MIN);
    expect(h.w.stops.map((x) => x.id)).toEqual([a.session.id]);
  });

  it("a trigger's own action that touches an item leaves a cause the next evaluation consumes", async () => {
    const h = await boot({});
    const { ticket } = h.work("idle");
    const t = await h.running({
      heldForMin: 0,
      conditions: [{ on: "field.discussion", empty: false }],
      actions: [{ type: "comment", text: "seen" }],
    });
    h.change(ticket, { commentCount: 1 });
    await h.settle();
    await h.settle();
    expect(await h.runs(t)).toHaveLength(1);
    expect(h.w.comments).toHaveLength(1);
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM triggers_causes").get()).toEqual({ n: 0 });
  });
});

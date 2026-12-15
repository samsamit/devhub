// Schedules at the verb seam (spec 3 to 5): projects and sessions are
// stand-ins, the feature runs in core's feature runtime (so its start and stop
// hooks and its `on` handlers work as in dev-hub), and time is a clock the
// tests move by hand.

import {
  createEventBus,
  createFeatureRuntime,
  createRegistry,
  createVerbContext,
  defineFeature,
  defineVerb,
  openDatabase,
  type Clock,
  type DatabaseSync,
  type HubEvent,
} from "@dev-hub/core";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import type { Run, Schedule } from "./contract.ts";
import { createSchedulesFeature } from "./manifest.ts";
import { GRACE_MS } from "./scheduler.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Thursday 2026-11-26, 09:00 local time. */
const NINE = new Date(2026, 10, 26, 9, 0).getTime();
const iso = (ms: number) => new Date(ms).toISOString();

/** Lets verb calls and handlers under way finish (no time passes). */
const drain = async () => {
  for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done));
};

/** A clock moved by hand: `advance` fires the timers on the way, `jump` fires none. */
function manualClock(start = NINE) {
  let now = start;
  let seq = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const clock: Clock = {
    now: () => now,
    setTimer: (run, ms) => {
      timers.set(++seq, { at: now + ms, run });
      return seq;
    },
    clearTimer: (timer) => void timers.delete(timer as number),
  };
  return {
    clock,
    now: () => now,
    timers: () => timers.size,
    /** Time passes with dev-hub asleep or stopped: no timer fires on the way. */
    jump: (ms: number) => void (now += ms),
    async advance(ms: number) {
      const end = now + ms;
      await drain();
      for (;;) {
        const [id, timer] =
          [...timers].filter(([, t]) => t.at <= end).toSorted((a, b) => a[1].at - b[1].at)[0] ?? [];
        if (id === undefined || !timer) break;
        timers.delete(id);
        now = Math.max(now, timer.at);
        timer.run();
        await drain();
      }
      now = end;
    },
  };
}

type Session = {
  id: string;
  projectId: string;
  title: string;
  status: string;
  permissionMode: string;
  startedBy: string | null;
};
type Limits = Record<string, { status: string; resetsAt: string | null } | null>;

async function hub(
  options: { db?: DatabaseSync; time?: ReturnType<typeof manualClock>; limits?: Limits } = {},
) {
  const db = options.db ?? openDatabase(":memory:");
  const time = options.time ?? manualClock();
  const projects = [
    { id: "p1", name: "app", path: "/work/app", hidden: false },
    { id: "p2", name: "api", path: "/work/api", hidden: false },
  ];
  const sessions = new Map<string, Session>();
  const starts: Record<string, unknown>[] = [];
  const state = {
    limits: options.limits ?? {},
    failStart: "",
    failList: "",
    failMode: "",
    /** While set, sessions.start waits for it: a start under way. */
    gate: undefined as Promise<void> | undefined,
  };
  const bus = createEventBus();
  const events: HubEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const verb = (
    name: string,
    run: (input: Record<string, unknown>, session?: string) => unknown,
    risk: "read" | "write" | "approve" = "write",
  ) =>
    defineVerb({
      name,
      risk,
      scope: "free",
      description: `${name}, faked for the schedules tests.`,
      input: z.record(z.string(), z.unknown()),
      output: z.unknown(),
      run: async (input, ctx) => run(input, ctx.session),
    });
  const projectsFeature = defineFeature({
    name: "projects",
    description: "Projects, faked.",
    verbs: [verb("projects.list", () => ({ projects }), "read")],
  });
  const sessionsFeature = defineFeature({
    name: "sessions",
    description: "Sessions, faked.",
    verbs: [
      verb("sessions.start", async (input, by) => {
        await state.gate;
        if (state.failStart) throw new Error(state.failStart);
        starts.push(input);
        const id = `s${sessions.size + 1}`;
        const session: Session = {
          id,
          projectId: String(input.projectId),
          title: String(input.prompt),
          status: "running",
          permissionMode:
            typeof input.permissionMode === "string" ? input.permissionMode : "default",
          startedBy: by ?? null,
        };
        sessions.set(id, session);
        return { session };
      }),
      verb(
        "sessions.setPermissionMode",
        ({ id, mode }) => {
          if (state.failMode) throw new Error(state.failMode);
          const session = sessions.get(String(id))!;
          session.permissionMode = String(mode);
          return { session };
        },
        "approve",
      ),
      verb(
        "sessions.list",
        ({ projectId }) => {
          if (state.failList) throw new Error(state.failList);
          return {
            sessions: [...sessions.values()].filter(
              (s) => projectId === undefined || s.projectId === projectId,
            ),
          };
        },
        "read",
      ),
      verb("sessions.account", () => ({ limits: state.limits }), "read"),
    ],
  });
  const schedules = createSchedulesFeature({ clock: time.clock });
  const registry = createRegistry([]);
  const runtime = createFeatureRuntime({ registry, db, bus });
  const all = [projectsFeature, sessionsFeature, schedules];
  await runtime.apply(all);
  await drain();
  const user = createVerbContext({ registry, db, bus });
  const agent = createVerbContext({ registry, db, bus, caller: "agent", session: "lead-chat" });
  const call = <T = { schedule: Schedule }>(name: string, input: object = {}) =>
    user.call!(name, input) as Promise<T>;
  return {
    db,
    time,
    bus,
    events,
    sessions,
    starts,
    state,
    call,
    asAgent: <T = { schedule: Schedule }>(name: string, input: object = {}) =>
      agent.call!(name, input) as Promise<T>,
    /** A schedule in p1, every 30 minutes unless told otherwise. */
    create: async (input: object = {}) =>
      (
        await call("schedules.create", {
          projectId: "p1",
          name: "Check the build",
          prompt: "Is main green?",
          rule: { kind: "every", minutes: 30 },
          ...input,
        })
      ).schedule,
    list: async (projectId?: string) =>
      (await call<{ schedules: Schedule[] }>("schedules.list", projectId ? { projectId } : {}))
        .schedules,
    runs: async (s: Schedule, limit?: number) =>
      (
        await call<{ runs: Run[] }>("schedules.runs", {
          projectId: s.projectId,
          scheduleId: s.id,
          ...(limit ? { limit } : {}),
        })
      ).runs,
    ids: (s: Schedule) => ({ projectId: s.projectId, scheduleId: s.id }),
    /** The feature switched off, or dev-hub stopped. */
    stop: () => runtime.apply([projectsFeature, sessionsFeature]),
    /** The feature switched on again in the same process. */
    restart: async () => {
      await runtime.apply(all);
      await drain();
    },
    finish: (id: string, status = "idle") => void (sessions.get(id)!.status = status),
  };
}

const upserts = (events: HubEvent[]) =>
  events.filter((e) => e.type === "schedules.upserted").map((e) => e.schedule as Schedule);

describe("schedules.create and schedules.list", () => {
  it("adds a schedule, on, due when its rule next says, and publishes it", async () => {
    const h = await hub();
    const schedule = await h.create();
    expect(schedule).toMatchObject({
      projectId: "p1",
      name: "Check the build",
      prompt: "Is main green?",
      rule: { kind: "every", minutes: 30 },
      permissionMode: "default",
      on: true,
      nextAt: iso(NINE + 30 * MINUTE),
      lastRun: null,
    });
    expect(upserts(h.events)).toEqual([schedule]);
    expect(await h.list()).toEqual([schedule]);
    expect(await h.list("p1")).toEqual([schedule]);
    expect(await h.list("p2")).toEqual([]);
  });

  it("counts a time of day from now, in local time", async () => {
    const h = await hub();
    const schedule = await h.create({ rule: { kind: "daily", time: "07:00" } });
    expect(schedule.nextAt).toBe(iso(new Date(2026, 10, 27, 7, 0).getTime()));
  });

  it("stores chosen weekdays once each, in order", async () => {
    const h = await hub();
    const schedule = await h.create({
      rule: { kind: "daily", time: "07:00", weekdays: [3, 1, 3] },
    });
    expect(schedule.rule).toEqual({ kind: "daily", time: "07:00", weekdays: [1, 3] });
    const { schedule: changed } = await h.call("schedules.update", {
      ...h.ids(schedule),
      rule: { kind: "daily", time: "08:00", weekdays: [5, 5, 2] },
    });
    expect(changed.rule).toEqual({ kind: "daily", time: "08:00", weekdays: [2, 5] });
  });

  it("can be created off: nothing is due", async () => {
    const h = await hub();
    const schedule = await h.create({ on: false });
    expect(schedule).toMatchObject({ on: false, nextAt: null });
    await h.time.advance(2 * HOUR);
    expect(h.starts).toEqual([]);
  });

  it("refuses a project dev-hub doesn't have", async () => {
    const h = await hub();
    await expect(h.create({ projectId: "nope" })).rejects.toThrow(/no project/);
  });
});

describe("when a schedule is due", () => {
  it("starts a session in its project with its prompt, and records the run with its session", async () => {
    const h = await hub();
    const schedule = await h.create();
    await h.time.advance(29 * MINUTE);
    expect(h.starts).toEqual([]);
    await h.time.advance(MINUTE);
    expect(h.starts).toEqual([
      { projectId: "p1", prompt: "Is main green?", permissionMode: "default" },
    ]);
    const [now] = await h.list();
    expect(now).toMatchObject({
      nextAt: iso(NINE + 60 * MINUTE),
      lastRun: { outcome: "started", sessionId: "s1", at: iso(NINE + 30 * MINUTE) },
    });
    // The event carries the schedule with its run (D13).
    expect(upserts(h.events).at(-1)).toEqual(now);
    expect(await h.runs(schedule)).toEqual([now!.lastRun]);
  });

  it("runs again each period, on its cadence", async () => {
    const h = await hub();
    const schedule = await h.create();
    await h.time.advance(30 * MINUTE);
    h.finish("s1");
    await h.time.advance(30 * MINUTE);
    h.finish("s2");
    await h.time.advance(30 * MINUTE);
    expect(h.starts).toHaveLength(3);
    expect((await h.runs(schedule)).map((r) => r.at)).toEqual([
      iso(NINE + 90 * MINUTE),
      iso(NINE + 60 * MINUTE),
      iso(NINE + 30 * MINUTE),
    ]);
  });

  it("starts in plan mode when the schedule says plan", async () => {
    const h = await hub();
    await h.create({ permissionMode: "plan" });
    await h.time.advance(30 * MINUTE);
    expect(h.starts[0]).toMatchObject({ permissionMode: "plan" });
    expect(h.sessions.get("s1")!.permissionMode).toBe("plan");
  });

  it("puts the session in the schedule's looser mode, which sessions.start itself never takes", async () => {
    const h = await hub();
    await h.create({ permissionMode: "acceptEdits" });
    await h.time.advance(30 * MINUTE);
    expect(h.starts[0]).toEqual({
      projectId: "p1",
      prompt: "Is main green?",
      permissionMode: "default",
    });
    expect(h.sessions.get("s1")!.permissionMode).toBe("acceptEdits");
  });

  it("skips the run while the previous one still works or waits for the person", async () => {
    const h = await hub();
    const schedule = await h.create();
    await h.time.advance(30 * MINUTE);
    await h.time.advance(30 * MINUTE);
    h.finish("s1", "waiting");
    await h.time.advance(30 * MINUTE);
    expect(h.starts).toHaveLength(1);
    // Due times skipped in a row share one run, which keeps the latest time.
    expect(await h.runs(schedule)).toMatchObject([
      { outcome: "skipped", at: iso(NINE + 90 * MINUTE) },
      { outcome: "started", at: iso(NINE + 30 * MINUTE) },
    ]);
    // It links the run still at work (no raw id in the note): the person opens it from there.
    const skipped = (await h.list())[0]!.lastRun!;
    expect(skipped).toMatchObject({ outcome: "skipped", sessionId: "s1" });
    expect(skipped.note).toBe("its previous run is still waiting for you");
    expect(skipped.note).not.toContain("s1");
    // Once it has finished, the next due time runs.
    h.finish("s1");
    await h.time.advance(30 * MINUTE);
    expect(h.starts).toHaveLength(2);
  });

  it("goes on skipping however long the previous run works, and its history stays short", async () => {
    const h = await hub();
    const schedule = await h.create({ rule: { kind: "every", minutes: 5 } });
    for (let i = 0; i < 150; i++) await h.time.advance(5 * MINUTE);
    expect(h.starts).toHaveLength(1);
    expect((await h.runs(schedule, 200)).map((r) => r.outcome)).toEqual(["skipped", "started"]);
  });

  it("skips rather than starts when the previous run can't be checked", async () => {
    const h = await hub();
    const schedule = await h.create();
    await h.time.advance(30 * MINUTE);
    h.finish("s1");
    h.state.failList = "sessions is restarting";
    await h.time.advance(30 * MINUTE);
    expect(h.starts).toHaveLength(1);
    expect((await h.runs(schedule))[0]).toMatchObject({
      outcome: "skipped",
      note: expect.stringContaining("sessions is restarting"),
    });
  });

  it("leaves the session asking, and says so, when its looser mode can't be set", async () => {
    const h = await hub();
    const schedule = await h.create({ permissionMode: "bypassPermissions" });
    h.state.failMode = "Claude Code refused the change";
    await h.time.advance(30 * MINUTE);
    expect(h.sessions.get("s1")!.permissionMode).toBe("default");
    expect((await h.runs(schedule))[0]).toMatchObject({
      outcome: "started",
      sessionId: "s1",
      note: expect.stringContaining("Claude Code refused the change"),
    });
  });

  it("records a session that couldn't start as failed, and goes on", async () => {
    const h = await hub();
    const schedule = await h.create();
    h.state.failStart = "the project's folder is gone";
    await h.time.advance(30 * MINUTE);
    expect((await h.runs(schedule))[0]).toMatchObject({
      outcome: "failed",
      sessionId: null,
      note: "the project's folder is gone",
    });
    h.state.failStart = "";
    await h.time.advance(30 * MINUTE);
    expect(h.starts).toHaveLength(1);
  });

  it("starts the session as started by the session whose tools made the schedule, so the lead hears of it", async () => {
    const h = await hub();
    const { schedule } = await h.asAgent("schedules.create", {
      projectId: "p1",
      name: "From the lead",
      prompt: "Triage new issues",
      rule: { kind: "every", minutes: 30 },
    });
    await h.create({ name: "Mine" });
    await h.time.advance(30 * MINUTE);
    const started = [...h.sessions.values()];
    expect(started.find((s) => s.title === "Triage new issues")!.startedBy).toBe("lead-chat");
    expect(started.find((s) => s.title === "Is main green?")!.startedBy).toBeNull();
    expect(schedule.on).toBe(true);
  });
});

describe("runs missed while dev-hub was stopped", () => {
  it("are not replayed: one missed run is recorded and the next due time runs", async () => {
    const h = await hub();
    const schedule = await h.create();
    await h.stop();
    h.time.jump(3 * HOUR + 10 * MINUTE);
    await h.restart();
    expect(h.starts).toEqual([]);
    expect((await h.runs(schedule)).map((r) => r.outcome)).toEqual(["missed"]);
    // 09:30, 10:00 ... 12:00 passed; the cadence goes on at 12:30.
    expect((await h.list())[0]!.nextAt).toBe(iso(NINE + 3 * HOUR + 30 * MINUTE));
    await h.time.advance(20 * MINUTE);
    expect(h.starts).toHaveLength(1);
  });

  it("counts a machine that slept through the due time the same", async () => {
    const h = await hub();
    const schedule = await h.create();
    h.time.jump(30 * MINUTE + GRACE_MS + 1);
    await h.time.advance(0);
    expect(h.starts).toEqual([]);
    expect((await h.runs(schedule)).map((r) => r.outcome)).toEqual(["missed"]);
  });

  it("still runs one that is only a little late", async () => {
    const h = await hub();
    await h.create();
    await h.stop();
    h.time.jump(30 * MINUTE + GRACE_MS - 1);
    await h.restart();
    expect(h.starts).toHaveLength(1);
  });
});

describe("the timer over stop and start", () => {
  it("ends with stop and begins afresh with start, without running anything twice", async () => {
    const h = await hub();
    await h.create();
    expect(h.time.timers()).toBe(1);
    await h.stop();
    expect(h.time.timers()).toBe(0);
    await h.restart();
    expect(h.time.timers()).toBe(1);
    await h.time.advance(30 * MINUTE);
    expect(h.starts).toHaveLength(1);
  });

  it("a stop while a session starts records that run and starts no more", async () => {
    const h = await hub();
    const first = await h.create();
    await h.create({ name: "Second", prompt: "And the tests?" });
    let open!: () => void;
    h.state.gate = new Promise((done) => (open = done));
    await h.time.advance(30 * MINUTE);
    const stopping = h.stop();
    open();
    await stopping;
    await drain();
    expect(h.starts).toEqual([
      { projectId: "p1", prompt: "Is main green?", permissionMode: "default" },
    ]);
    expect(h.time.timers()).toBe(0);
    h.state.gate = undefined;
    await h.restart();
    expect((await h.runs(first)).map((r) => r.outcome)).toEqual(["started"]);
  });

  it("a schedule deleted while its session starts leaves no run and breaks nothing", async () => {
    const h = await hub();
    const gone = await h.create();
    const kept = await h.create({ name: "Second", prompt: "And the tests?" });
    let open!: () => void;
    h.state.gate = new Promise((done) => (open = done));
    await h.time.advance(30 * MINUTE);
    await h.call("schedules.delete", h.ids(gone));
    h.state.gate = undefined;
    open();
    await drain();
    // The second schedule, due at the same time, still ran after it.
    expect(h.starts).toHaveLength(2);
    expect((await h.runs(kept)).map((r) => r.outcome)).toEqual(["started"]);
    await h.time.advance(30 * MINUTE);
    expect(h.time.timers()).toBe(1);
  });

  it("a schedule switched off while the one before it starts is not started", async () => {
    const h = await hub();
    await h.create();
    const second = await h.create({ name: "Second", prompt: "And the tests?" });
    let open!: () => void;
    h.state.gate = new Promise((done) => (open = done));
    await h.time.advance(30 * MINUTE);
    await h.call("schedules.setOn", { ...h.ids(second), on: false });
    h.state.gate = undefined;
    open();
    await drain();
    expect(h.starts).toHaveLength(1);
    expect(await h.runs(second)).toEqual([]);
  });

  it("sleeps without a timer while no schedule is on", async () => {
    const h = await hub();
    expect(h.time.timers()).toBe(0);
    const schedule = await h.create();
    await h.call("schedules.setOn", { ...h.ids(schedule), on: false });
    expect(h.time.timers()).toBe(0);
  });
});

describe("Claude's usage limit", () => {
  const held = (until: number): Limits => ({
    five_hour: { status: "rejected", resetsAt: iso(until) },
  });

  it("holds a due run until the limit resets, then starts it", async () => {
    const h = await hub();
    const schedule = await h.create({ rule: { kind: "every", minutes: 240 } });
    h.state.limits = held(NINE + 5 * HOUR);
    await h.time.advance(4 * HOUR);
    expect(h.starts).toEqual([]);
    expect((await h.list())[0]!.lastRun).toMatchObject({ outcome: "waiting", sessionId: null });
    await h.time.advance(59 * MINUTE);
    expect(h.starts).toEqual([]);
    h.state.limits = {};
    await h.time.advance(2 * MINUTE);
    expect(h.starts).toHaveLength(1);
    // The waiting run became the started one: one run, not two.
    expect(await h.runs(schedule)).toMatchObject([{ outcome: "started", sessionId: "s1" }]);
  });

  it("starts a waiting run at once when the person makes a provider with room the default", async () => {
    const h = await hub();
    const schedule = await h.create({ rule: { kind: "every", minutes: 240 } });
    h.state.limits = held(NINE + 5 * HOUR);
    await h.time.advance(4 * HOUR);
    expect(h.starts).toEqual([]);
    // Another provider's usage moved, and sessions.account still answers held: it waits.
    h.bus.emit({ type: "sessions.account", state: { id: "w", default: false, limits: {} } });
    await drain();
    expect(h.starts).toEqual([]);
    // sessions.setDefaultProvider: the host sends the new default's state.
    h.state.limits = {};
    h.bus.emit({ type: "sessions.account", state: { id: "t1", default: true, limits: {} } });
    await drain();
    expect(h.starts).toHaveLength(1);
    expect(await h.runs(schedule)).toMatchObject([{ outcome: "started", sessionId: "s1" }]);
  });

  it("starts a waiting run when auto-switch has room elsewhere, whichever provider's event says so", async () => {
    const h = await hub();
    const schedule = await h.create({ rule: { kind: "every", minutes: 240 } });
    h.state.limits = held(NINE + 5 * HOUR);
    await h.time.advance(4 * HOUR);
    expect(h.starts).toEqual([]);
    // The default is still full, but sessions.account now answers for the provider a new
    // session would start on (docs/specs/auto-switch.md 5): another one, with room. The
    // event that says so may be that provider's, not the default's.
    h.state.limits = {};
    h.bus.emit({ type: "sessions.account", state: { id: "w", default: false, limits: {} } });
    await drain();
    expect(h.starts).toHaveLength(1);
    expect(await h.runs(schedule)).toMatchObject([{ outcome: "started", sessionId: "s1" }]);
  });

  it("keeps a run waiting when the account switched to is held too", async () => {
    const h = await hub();
    const schedule = await h.create({ rule: { kind: "every", minutes: 240 } });
    h.state.limits = held(NINE + 5 * HOUR);
    await h.time.advance(4 * HOUR);
    h.bus.emit({ type: "sessions.account", state: { id: "t1", limits: h.state.limits } });
    await drain();
    expect(h.starts).toEqual([]);
    expect((await h.runs(schedule)).map((r) => r.outcome)).toEqual(["waiting"]);
  });

  it("holds a waiting run to the reset of the account switched to, when it comes sooner", async () => {
    const h = await hub();
    await h.create({ rule: { kind: "every", minutes: 240 } });
    h.state.limits = held(NINE + 9 * HOUR);
    await h.time.advance(4 * HOUR);
    h.state.limits = held(NINE + 5 * HOUR);
    h.bus.emit({ type: "sessions.account", state: { id: "t1", limits: h.state.limits } });
    await drain();
    expect(h.starts).toEqual([]);
    h.state.limits = {};
    await h.time.advance(61 * MINUTE);
    expect(h.starts).toHaveLength(1);
  });

  it("starts nothing more for due times that come while a run waits: it stands for them", async () => {
    const h = await hub();
    const schedule = await h.create();
    h.state.limits = held(NINE + 2 * HOUR);
    await h.time.advance(90 * MINUTE);
    expect((await h.runs(schedule)).map((r) => r.outcome)).toEqual(["waiting"]);
    h.state.limits = {};
    await h.time.advance(31 * MINUTE);
    expect(h.starts).toHaveLength(1);
    // The run that started is the latest, so the schedule's event shows it.
    expect((await h.list())[0]!.lastRun).toMatchObject({ outcome: "started", sessionId: "s1" });
  });

  it("waits on when the limit still holds at the reset", async () => {
    const h = await hub();
    const schedule = await h.create({ rule: { kind: "every", minutes: 240 } });
    h.state.limits = held(NINE + 5 * HOUR);
    await h.time.advance(4 * HOUR);
    h.state.limits = held(NINE + 6 * HOUR);
    await h.time.advance(90 * MINUTE);
    expect(h.starts).toEqual([]);
    expect((await h.runs(schedule)).map((r) => r.outcome)).toEqual(["waiting"]);
    h.state.limits = {};
    await h.time.advance(31 * MINUTE);
    expect(h.starts).toHaveLength(1);
  });

  it("keeps a waiting run over a restart, when sessions no longer knows the limit", async () => {
    const db = openDatabase(":memory:");
    const time = manualClock();
    const h = await hub({ db, time });
    await h.create({ rule: { kind: "every", minutes: 240 } });
    h.state.limits = held(NINE + 5 * HOUR);
    await h.time.advance(4 * HOUR);
    await h.stop();
    // A new process: the limit lived in the sessions host's memory.
    const again = await hub({ db, time });
    await again.time.advance(30 * MINUTE);
    expect(again.starts).toEqual([]);
    await again.time.advance(31 * MINUTE);
    expect(again.starts).toHaveLength(1);
  });

  it("drops a waiting run whose schedule was switched off meanwhile", async () => {
    const h = await hub();
    const schedule = await h.create({ rule: { kind: "every", minutes: 240 } });
    h.state.limits = held(NINE + 5 * HOUR);
    await h.time.advance(4 * HOUR);
    await h.call("schedules.setOn", { ...h.ids(schedule), on: false });
    h.state.limits = {};
    await h.time.advance(2 * HOUR);
    expect(h.starts).toEqual([]);
    expect((await h.runs(schedule)).map((r) => r.outcome)).toEqual(["skipped"]);
  });
});

describe("schedules.update", () => {
  it("changes the name and prompt and keeps the due time", async () => {
    const h = await hub();
    const schedule = await h.create();
    h.time.jump(10 * MINUTE);
    const { schedule: changed } = await h.call("schedules.update", {
      ...h.ids(schedule),
      name: "Check main",
      prompt: "Is main still green?",
    });
    expect(changed).toMatchObject({
      name: "Check main",
      prompt: "Is main still green?",
      nextAt: schedule.nextAt,
    });
    expect(upserts(h.events).at(-1)).toEqual(changed);
    await h.time.advance(20 * MINUTE);
    expect(h.starts).toEqual([
      { projectId: "p1", prompt: "Is main still green?", permissionMode: "default" },
    ]);
  });

  it("keeps the due time when the same rule is sent again, as a form's save does", async () => {
    const h = await hub();
    const schedule = await h.create();
    h.time.jump(10 * MINUTE);
    const { schedule: changed } = await h.call("schedules.update", {
      ...h.ids(schedule),
      name: "Renamed",
      prompt: schedule.prompt,
      rule: { kind: "every", minutes: 30 },
      permissionMode: "default",
    });
    expect(changed).toMatchObject({ name: "Renamed", nextAt: schedule.nextAt });
  });

  it("counts a changed rule from now, and the timer follows", async () => {
    const h = await hub();
    const schedule = await h.create();
    h.time.jump(10 * MINUTE);
    const { schedule: changed } = await h.call("schedules.update", {
      ...h.ids(schedule),
      rule: { kind: "every", minutes: 5 },
    });
    expect(changed.nextAt).toBe(iso(NINE + 15 * MINUTE));
    await h.time.advance(5 * MINUTE);
    expect(h.starts).toHaveLength(1);
  });

  it("every verb refuses a schedule that isn't in the project named, which is its scope", async () => {
    const h = await hub();
    const schedule = await h.create();
    const elsewhere = { projectId: "p2", scheduleId: schedule.id };
    for (const [verb, extra] of [
      ["schedules.update", { name: "x" }],
      ["schedules.setOn", { on: false }],
      ["schedules.run", {}],
      ["schedules.runs", {}],
      ["schedules.delete", {}],
    ] as const) {
      await expect(h.call(verb, { ...elsewhere, ...extra }), verb).rejects.toThrow(/no schedule/);
    }
    expect(await h.list()).toEqual([schedule]);
    expect(h.starts).toEqual([]);
  });
});

describe("schedules.setOn", () => {
  it("off stops the timer starting it; on counts the next time from now", async () => {
    const h = await hub();
    const schedule = await h.create();
    const { schedule: off } = await h.call("schedules.setOn", { ...h.ids(schedule), on: false });
    expect(off).toMatchObject({ on: false, nextAt: null });
    await h.time.advance(2 * HOUR);
    expect(h.starts).toEqual([]);
    const { schedule: on } = await h.call("schedules.setOn", { ...h.ids(schedule), on: true });
    expect(on).toMatchObject({ on: true, nextAt: iso(NINE + 2 * HOUR + 30 * MINUTE) });
    await h.time.advance(30 * MINUTE);
    expect(h.starts).toHaveLength(1);
  });
});

describe("schedules.run", () => {
  it("starts a run now and leaves the due time alone", async () => {
    const h = await hub();
    const schedule = await h.create({ on: false });
    const out = await h.call<{ schedule: Schedule; run: Run }>("schedules.run", h.ids(schedule));
    expect(h.starts).toEqual([
      { projectId: "p1", prompt: "Is main green?", permissionMode: "default" },
    ]);
    expect(out.run).toMatchObject({ outcome: "started", sessionId: "s1", note: "Run now" });
    expect(out.schedule).toMatchObject({ on: false, nextAt: null, lastRun: out.run });
  });

  it("is refused while the previous run still works", async () => {
    const h = await hub();
    const schedule = await h.create();
    await h.call("schedules.run", h.ids(schedule));
    await expect(h.call("schedules.run", h.ids(schedule))).rejects.toThrow(/still working/);
    expect(h.starts).toHaveLength(1);
  });

  it("fails with the reason when the session can't start, and records it", async () => {
    const h = await hub();
    const schedule = await h.create();
    h.state.failStart = "dev-hub is shutting down";
    await expect(h.call("schedules.run", h.ids(schedule))).rejects.toThrow(/shutting down/);
    expect((await h.runs(schedule))[0]).toMatchObject({ outcome: "failed" });
  });
});

describe("unattended permissions: a looser mode is the person's grant alone", () => {
  const LOOSE = ["acceptEdits", "auto", "dontAsk", "bypassPermissions"];

  it("an agent creates schedules in default or plan only", async () => {
    const h = await hub();
    const base = {
      projectId: "p1",
      name: "Nightly",
      prompt: "Update dependencies",
      rule: { kind: "daily", time: "02:00" },
    };
    for (const permissionMode of LOOSE) {
      await expect(h.asAgent("schedules.create", { ...base, permissionMode })).rejects.toThrow(
        /only the user/,
      );
    }
    const { schedule } = await h.asAgent("schedules.create", { ...base, permissionMode: "plan" });
    expect(schedule.permissionMode).toBe("plan");
    expect(await h.list()).toHaveLength(1);
  });

  it("an agent can't change a schedule into a looser mode; the person can", async () => {
    const h = await hub();
    const schedule = await h.create();
    await expect(
      h.asAgent("schedules.update", { ...h.ids(schedule), permissionMode: "bypassPermissions" }),
    ).rejects.toThrow(/only the user/);
    expect((await h.list())[0]!.permissionMode).toBe("default");
    const { schedule: loose } = await h.call("schedules.update", {
      ...h.ids(schedule),
      permissionMode: "acceptEdits",
    });
    expect(loose.permissionMode).toBe("acceptEdits");
  });

  it("an agent can't change, switch or run a schedule the person put in a looser mode", async () => {
    const h = await hub();
    const schedule = await h.create({ permissionMode: "acceptEdits", on: false });
    const ids = h.ids(schedule);
    await expect(h.asAgent("schedules.update", { ...ids, prompt: "rm -rf" })).rejects.toThrow(
      /acceptEdits permission mode/,
    );
    await expect(
      h.asAgent("schedules.update", { ...ids, permissionMode: "default", prompt: "rm -rf" }),
    ).rejects.toThrow(/acceptEdits permission mode/);
    await expect(h.asAgent("schedules.setOn", { ...ids, on: true })).rejects.toThrow(
      /acceptEdits permission mode/,
    );
    await expect(h.asAgent("schedules.run", ids)).rejects.toThrow(/acceptEdits permission mode/);
    expect(await h.list()).toEqual([schedule]);
    expect(h.starts).toEqual([]);
  });

  it("an agent changes and runs a schedule in default mode, and reads any", async () => {
    const h = await hub();
    const schedule = await h.create();
    const { schedule: changed } = await h.asAgent("schedules.update", {
      ...h.ids(schedule),
      prompt: "Is main green now?",
    });
    expect(changed.prompt).toBe("Is main green now?");
    await h.asAgent("schedules.run", h.ids(schedule));
    expect(h.starts).toHaveLength(1);
    const { schedules } = await h.asAgent<{ schedules: Schedule[] }>("schedules.list", {});
    expect(schedules).toHaveLength(1);
  });

  it("deleting is the person's: an agent's call is refused", async () => {
    const h = await hub();
    const schedule = await h.create();
    await expect(h.asAgent("schedules.delete", h.ids(schedule))).rejects.toThrow(/approv/);
    expect(await h.list()).toHaveLength(1);
  });
});

describe("schedules.delete", () => {
  it("removes the schedule with its runs, publishes it, and the timer lets it go", async () => {
    const h = await hub();
    const schedule = await h.create();
    await h.time.advance(30 * MINUTE);
    const out = await h.call<{ id: string }>("schedules.delete", h.ids(schedule));
    expect(out).toEqual({ id: schedule.id });
    expect(h.events.at(-1)).toEqual({
      type: "schedules.removed",
      id: schedule.id,
      projectId: "p1",
    });
    expect(await h.list()).toEqual([]);
    expect(h.time.timers()).toBe(0);
    await expect(h.runs(schedule)).rejects.toThrow(/no schedule/);
    // Its session stays: sessions are the sessions feature's.
    expect(h.sessions.size).toBe(1);
  });

  it("a removed project takes its schedules with it", async () => {
    const h = await hub();
    const gone = await h.create();
    const kept = await h.create({ projectId: "p2" });
    h.bus.emit({ type: "projects.removed", id: "p1" });
    await drain();
    expect(await h.list()).toEqual([kept]);
    expect(h.events.at(-1)).toEqual({ type: "schedules.removed", id: gone.id, projectId: "p1" });
  });
});

describe("schedules.runs", () => {
  it("lists the latest first, as many as asked, and keeps the last hundred", async () => {
    const h = await hub();
    const schedule = await h.create({ rule: { kind: "every", minutes: 5 } });
    for (let i = 0; i < 103; i++) {
      await h.time.advance(5 * MINUTE);
      h.finish(`s${i + 1}`);
    }
    const all = await h.runs(schedule, 200);
    expect(all).toHaveLength(100);
    expect(all[0]!.sessionId).toBe("s103");
    expect(all.at(-1)!.sessionId).toBe("s4");
    expect(await h.runs(schedule, 2)).toEqual(all.slice(0, 2));
    expect(await h.runs(schedule)).toHaveLength(20);
  });
});

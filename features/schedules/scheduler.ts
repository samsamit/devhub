// The timer (spec 3): one timer to the earliest due time, on an injected
// clock. When a schedule is due it moves the due time on, then records the run
// as missed (too late), skipped (the previous run still works), waiting
// (Claude's usage limit holds; started after the reset) or starts its session
// through the sessions feature's verbs (D8). All work runs one step at a time,
// so a run asked by hand waits for a tick under way, and each step reads the
// schedule anew: one deleted, switched off or changed meanwhile is not started
// as it was.

import {
  limitResetAt,
  systemClock,
  VerbFailure,
  type Clock,
  type VerbContext,
} from "@dev-hub/core";
import { isLoose, type Run } from "./contract.ts";
import { nextDue } from "./rule.ts";
import { call, messageOf, upserted } from "./schedules.ts";
import { createStore, type RunFacts, type Store, type Stored } from "./store.ts";

/** A run this late was missed (dev-hub was stopped, the machine slept), not delayed. */
export const GRACE_MS = 5 * 60_000;
/** setTimeout holds about 24 days; a longer sleep wakes early, finds nothing due and sleeps again. */
const MAX_TIMER_MS = 2 ** 31 - 1;
/** A held run starts this long after the reset, so the usage window has turned over. */
const RESET_MARGIN_MS = 1000;
/** A session in one of these is still at work, or waits for the person. */
const BUSY = new Set(["starting", "running", "waiting"]);
/** What a busy run is still doing, as a skipped run's note says it. */
const STILL: Record<string, string> = {
  starting: "starting",
  running: "working",
  waiting: "waiting for you",
};

const iso = (ms: number) => new Date(ms).toISOString();

type SessionLite = { id: string; title: string; status: string };

export function createScheduler(clock: Clock = systemClock) {
  let running = false;
  let base: VerbContext | undefined;
  let timer: unknown;
  let queue: Promise<unknown> = Promise.resolve();

  /** Runs after the work before it; the caller hears this work's failure, the queue goes on. */
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const done = queue.then(work);
    queue = done.catch(() => {});
    return done;
  };
  const asUser = (ctx: VerbContext) => ctx.as?.("user") ?? ctx;

  /** The latest reset ahead of a rejected usage-limit window, or null (as rooms and the lead's wakes ask). */
  async function limitResets(ctx: VerbContext): Promise<number | null> {
    if (!ctx.verb?.("sessions.account")) return null;
    try {
      const { limits } = await call<{
        limits: Record<string, { status: string; resetsAt: string | null } | null>;
      }>(ctx, "sessions.account", {});
      return limitResetAt(limits, clock.now());
    } catch {
      return null;
    }
  }

  /**
   * Why the schedule can't run now: an earlier run still waits or works (its
   * session, when one is at work). A check that fails counts as busy: a second
   * session beside one still working is the worse mistake.
   */
  async function busy(
    ctx: VerbContext,
    store: Store,
    s: Stored,
  ): Promise<{ why: string; sessionId?: string } | undefined> {
    if (store.waiting(s.id).length > 0) {
      return { why: "an earlier run still waits for Claude's usage limit" };
    }
    const last = store.lastSession(s.id);
    if (!last) return undefined;
    try {
      const { sessions } = await call<{ sessions: SessionLite[] }>(ctx, "sessions.list", {
        projectId: s.projectId,
      });
      const session = sessions.find((x) => x.id === last);
      return session && BUSY.has(session.status)
        ? { why: `its previous run is still ${STILL[session.status]}`, sessionId: session.id }
        : undefined;
    } catch (error) {
      return { why: `its previous run couldn't be checked: ${messageOf(error)}` };
    }
  }

  /**
   * Records how a run went and publishes the schedule; undefined when the
   * schedule was deleted meanwhile. Due times skipped in a row share one run,
   * which keeps the latest time, so a busy schedule doesn't fill its history.
   */
  function record(ctx: VerbContext, store: Store, id: string, facts: RunFacts): Run | undefined {
    const s = store.get(id);
    if (!s) return undefined;
    const at = iso(clock.now());
    const run =
      facts.outcome === "skipped" && s.lastRun?.outcome === "skipped"
        ? store.changeRun(s.lastRun.id, at, facts)
        : store.addRun(id, at, facts);
    upserted(ctx, store.get(id)!);
    return run;
  }

  /**
   * Starts the schedule's session: sessions.start, which takes default or
   * plan (named outright, so no server-wide default loosens an unattended
   * run), then the schedule's looser mode (the person's grant, made when they
   * set it). The session records the session whose tools made the schedule
   * as its startedBy, so a schedule the lead made reports through its wakes.
   */
  async function launch(ctx: VerbContext, s: Stored): Promise<RunFacts> {
    try {
      const starter = s.createdBy ? (ctx.as?.("user", { session: s.createdBy }) ?? ctx) : ctx;
      const { session } = await call<{ session: { id: string } }>(starter, "sessions.start", {
        projectId: s.projectId,
        prompt: s.prompt,
        permissionMode: s.permissionMode === "plan" ? "plan" : "default",
      });
      if (!isLoose(s.permissionMode)) return { outcome: "started", sessionId: session.id };
      try {
        await call(ctx, "sessions.setPermissionMode", { id: session.id, mode: s.permissionMode });
        return { outcome: "started", sessionId: session.id };
      } catch (error) {
        // The session runs, asking as in default mode: the safe side.
        return {
          outcome: "started",
          sessionId: session.id,
          note: `it runs in the default mode: ${messageOf(error)}`,
        };
      }
    } catch (error) {
      return { outcome: "failed", note: messageOf(error) };
    }
  }

  /** A schedule came due on time. */
  async function fire(ctx: VerbContext, store: Store, id: string): Promise<void> {
    const due = store.get(id);
    if (!due) return;
    const held = await busy(ctx, store, due);
    if (held) {
      // While a run waits for the usage limit it stands for the due times that pass. A
      // skipped run links the earlier run's session still at work.
      if (store.waiting(id).length === 0) {
        record(ctx, store, id, {
          outcome: "skipped",
          note: held.why,
          sessionId: held.sessionId ?? null,
        });
      }
      return;
    }
    const resets = await limitResets(ctx);
    if (resets !== null) {
      return void record(ctx, store, id, {
        outcome: "waiting",
        heldUntil: iso(resets + RESET_MARGIN_MS),
        note: `Claude's usage limit holds until ${iso(resets)}`,
      });
    }
    // Read anew after the checks: switched off or deleted meanwhile, it doesn't start.
    const s = store.get(id);
    if (!running || !s?.on) return;
    record(ctx, store, id, await launch(ctx, s));
  }

  /** The active account changed to one with room: held runs look again at the next tick. */
  let recheck = false;

  /** Starts the runs held for the usage limit whose reset has passed, unless it holds again. */
  async function startWaiting(ctx: VerbContext, store: Store): Promise<void> {
    const all = recheck;
    recheck = false;
    const ready = store.waiting().filter((r) => all || Date.parse(r.heldUntil) <= clock.now());
    if (ready.length === 0) return;
    const resets = await limitResets(ctx);
    for (const held of ready) {
      if (!running) return;
      const s = store.get(held.scheduleId);
      // Still waiting, and its schedule still on (switching off drops it): read anew.
      if (!s?.on || !store.waiting(s.id).some((r) => r.id === held.id)) continue;
      if (resets !== null) {
        store.holdUntil(held.id, iso(resets + RESET_MARGIN_MS));
        continue;
      }
      const facts = await launch(ctx, s);
      // The held run gives way to the one that started: the latest run is the latest row.
      store.removeRun(held.id);
      record(ctx, store, s.id, facts);
    }
  }

  /** Sleeps until the earliest due time, or the earliest reset a run waits for. */
  function arm(): void {
    clock.clearTimer(timer);
    timer = undefined;
    if (!running || !base) return;
    const store = createStore(base.db);
    const next = store.earliest();
    const held = store.waiting().map((r) => Date.parse(r.heldUntil));
    const times = [...(next ? [Date.parse(next)] : []), ...held];
    if (times.length === 0) return;
    const ms = Math.min(Math.max(Math.min(...times) - clock.now(), 0), MAX_TIMER_MS);
    timer = clock.setTimer(() => {
      timer = undefined;
      void tick().catch((error: unknown) =>
        console.error("dev-hub: the schedules timer failed", error),
      );
    }, ms);
  }

  const tick = () =>
    serial(async () => {
      if (!running || !base) return;
      const ctx = base;
      const store = createStore(ctx.db);
      try {
        // Held runs first, so a due time that follows sees the session they started.
        await startWaiting(ctx, store);
        for (const { id } of store.due(iso(clock.now()))) {
          if (!running) return;
          const now = clock.now();
          // Read anew: a verb may have changed it while an earlier schedule started.
          const s = store.get(id);
          if (!s?.on || !s.nextAt || Date.parse(s.nextAt) > now) continue;
          const dueAt = Date.parse(s.nextAt);
          store.setNext(id, iso(nextDue(s.rule, now, dueAt)));
          if (now - dueAt > GRACE_MS) {
            record(ctx, store, id, {
              outcome: "missed",
              note: "dev-hub wasn't running, or the machine slept, when it was due",
            });
          } else {
            await fire(ctx, store, id);
          }
        }
      } finally {
        arm();
      }
    });

  return {
    /** The start hook: what came due while dev-hub was stopped is settled, then the timer sleeps. */
    start(ctx: VerbContext): void {
      running = true;
      base = asUser(ctx);
      void tick().catch((error: unknown) =>
        console.error("dev-hub: the schedules timer failed to start", error),
      );
    },
    /** The stop hook: ends the timer and starts nothing more; a later `start` begins afresh. */
    stop(): void {
      running = false;
      clock.clearTimer(timer);
      timer = undefined;
      base = undefined;
    },
    /** After a verb changed a schedule: the timer sleeps until what is now the earliest. */
    arm,
    /**
     * `sessions.account`: a provider's usage moved, the default changed, or
     * auto-switch's settings did. While runs wait for a limit's reset they
     * look again now, asking `sessions.account` for the provider a new
     * session would start on (with auto-switch, another one with room): they
     * start if it has room, or wait for its reset. The event's own state isn't
     * enough: it may be another provider's.
     */
    accountChanged(): void {
      if (!running || !base) return;
      if (createStore(base.db).waiting().length === 0) return;
      recheck = true;
      void tick().catch((error: unknown) =>
        console.error("dev-hub: the schedules timer failed", error),
      );
    },
    /** Now by the timer's clock, in epoch milliseconds. */
    now: () => clock.now(),
    /**
     * schedules.run: starts a run now, whatever the due time; refused while
     * the last still works. `allowed` throws when this caller may not run the
     * schedule as it is once its turn comes.
     */
    runNow: (raw: VerbContext, id: string, allowed: (s: Stored) => void): Promise<Run> =>
      serial(async () => {
        const ctx = asUser(raw);
        const store = createStore(ctx.db);
        const gone = () => new VerbFailure(`the schedule ${id} was deleted`);
        const s = store.get(id);
        if (!s) throw gone();
        allowed(s);
        const held = await busy(ctx, store, s);
        if (held) {
          const which = held.sessionId ? ` (session ${held.sessionId})` : "";
          throw new VerbFailure(`not started: ${held.why}${which}`);
        }
        const now = store.get(id);
        if (!now) throw gone();
        allowed(now);
        const run = record(ctx, store, id, { note: "Run now", ...(await launch(ctx, now)) });
        if (!run) throw gone();
        if (run.outcome === "failed") {
          throw new VerbFailure(`the session didn't start: ${run.note}`);
        }
        return run;
      }),
  };
}

export type Scheduler = ReturnType<typeof createScheduler>;

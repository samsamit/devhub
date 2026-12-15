// The engine (spec 3, 8, 9): it keeps a snapshot of every ticket's facts, settles
// events, latches an item that starts matching a trigger, waits for the held-for
// time on one timer, and then does the actions one run at a time in one serial
// queue. Before every action it checks that the trigger is on, that both hashes are
// what the person approved and that the item still matches, and it runs the action
// from the trigger it checked. Pacing, the cause table and the retries of a session
// mid-turn keep it from running away. All of it on an injected clock; nothing is
// replayed after a restart.

import { systemClock, type Clock, type HubEvent, type VerbContext } from "@dev-hub/core";
import { pinProblem, workDir } from "./command.ts";
import { runAction, type ActionEnv } from "./actions.ts";
import {
  ACTIONS_PER_HOUR,
  classOfAction,
  KINDS,
  RUNS_PER_HOUR,
  type ActionResult,
  type RunOutcome,
  type Kind,
  type TriggersEvent,
} from "./contract.ts";
import {
  itemsOf,
  projectEnv,
  projectsOf,
  readProject,
  structureFor,
  subjectsOf,
  valuesOfItem,
  type Item,
} from "./env.ts";
import { advance, matches, matchedSinceOf, type Subject } from "./facts.ts";
import { canonical, definitionHash, definitionOf, meaningHash } from "./hash.ts";
import { publicOf } from "./triggers.ts";
import { createStore, type Pending, type Store, type Stored, type StoredFact } from "./store.ts";

/** A project settles this long after its last event (spec 3.1), but at most SETTLE_MAX_MS after its first. */
export const SETTLE_MS = 5_000;
export const SETTLE_MAX_MS = 30_000;
/** A session mid-turn is tried again every 5 minutes, 12 times (spec 8). */
export const RETRY_MS = 5 * 60_000;
export const RETRIES = 12;
const HOUR = 60 * 60_000;
/** A cause row lives for one settle window plus 30 s (spec 8). */
export const CAUSE_MS = SETTLE_MS + 30_000;
/** A run at this depth loops (spec 8). */
export const LOOP_DEPTH = 3;
/** No event says a branch got merged: a workspace trigger has them read this often (spec 2). */
export const WORKSPACE_CHECK_MS = 10 * 60_000;
/** A pull request that left pulls' list is forgotten once it hasn't changed for this long. */
const DAY_MS = 24 * 60 * 60_000;
const UNSEEN_PR_MS = 30 * 24 * 60 * 60_000;
/** setTimeout holds about 24 days; a longer sleep wakes early, finds nothing due and sleeps again. */
const MAX_TIMER_MS = 2 ** 31 - 1;

const iso = (ms: number) => new Date(ms).toISOString();
const log = (what: string) => (error: unknown) => console.error(`dev-hub: triggers ${what}`, error);

type Gate =
  | {
      ok: true;
      /** The trigger as the checks last saw it: what runs is this, never a later read. */
      trigger: Stored;
      item: Item;
      projectName: string;
      projectPath: string;
      /** Every project's folder (hidden ones too), for what a script's PATH must not use. */
      folders: string[];
      /** The item's facts as this check read them (a script gets them, with `previous`). */
      facts: Record<string, StoredFact>;
    }
  | {
      ok: false;
      reason: "off" | "gone" | "nomatch" | "changed";
      detail: string;
      /** What people call the item, when it was read. */
      label?: string;
    };

/** Why not, in words: what of the definition differs from what the person approved. */
function definitionChange(t: Stored): string {
  const now = definitionOf(t) as Record<string, unknown>;
  const approved = t.approvedJson ? (JSON.parse(t.approvedJson) as Record<string, unknown>) : {};
  const keys = Object.keys(now).filter((k) => canonical(now[k]) !== canonical(approved[k]));
  return keys.length > 0
    ? `the trigger itself changed since you approved it (${keys.join(", ")})`
    : "the trigger changed since you approved it";
}

/** The outcome of a run from its actions' results. */
export function outcomeOf(results: readonly ActionResult[]): RunOutcome {
  const pending = results.filter((r) => r.outcome === "pending");
  // Held by Claude's usage limit until its reset: the run waits (spec 8).
  if (pending.length > 0) return pending.every((r) => r.heldUntil) ? "waiting" : "pending";
  const n = (o: string) => results.filter((r) => r.outcome === o).length;
  if (n("done") === results.length) return "done";
  if (n("done") > 0) return "partial";
  return n("failed") > 0 ? "failed" : "skipped";
}

export function createEngine(clock: Clock = systemClock) {
  let running = false;
  let base: VerbContext | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  let settleTimer: unknown;
  let dueTimer: unknown;
  let checkTimer: unknown;
  /** Projects with events waiting to settle: the first and the last event's time. */
  const dirty = new Map<string, { first: number; last: number; ws: boolean }>();
  /** Whether each session was live when last heard: only a change of that reads workspaces again. */
  const liveSeen = new Map<string, boolean>();
  /** A latch whose firing threw waits this long before the next try (not a hot loop). */
  const backoff = new Map<string, number>();

  /** Runs after the work before it; the caller hears this work's failure, the queue goes on. */
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const done = queue.then(work);
    queue = done.catch(() => {});
    return done;
  };

  const publish = (ctx: VerbContext, store: Store, id: string) => {
    const t = store.get(id);
    if (t)
      ctx.emit({ type: "triggers.upserted", trigger: publicOf(store, t) } satisfies TriggersEvent);
  };

  // --- Events: which project to look at again (spec 2) ----------------------------------

  const settleAt = (d: { first: number; last: number }) =>
    Math.min(d.last + SETTLE_MS, d.first + SETTLE_MAX_MS);

  function settleSoon(): void {
    clock.clearTimer(settleTimer);
    settleTimer = undefined;
    if (!running || dirty.size === 0) return;
    const at = Math.min(...[...dirty.values()].map(settleAt));
    settleTimer = clock.setTimer(
      () => {
        settleTimer = undefined;
        void serial(processDirty).catch(log("couldn't settle"));
      },
      Math.max(0, at - clock.now()),
    );
  }
  /** `ws`: what changed can change a workspace, so its list is read again (spec 2). */
  function mark(projectId: string, ws = false): void {
    if (!running) return;
    const now = clock.now();
    const was = dirty.get(projectId);
    dirty.set(projectId, { first: was?.first ?? now, last: now, ws: ws || !!was?.ws });
    settleSoon();
  }
  const project =
    (path: string, ws = false) =>
    (event: HubEvent) => {
      const p = path.split(".").reduce<any>((o, k) => o?.[k], event);
      if (typeof p === "string") mark(p, ws);
    };

  /** A removed item takes its snapshot and latches with it. */
  const forgetting = (kind: Kind) => (event: HubEvent) => {
    const ctx = base;
    if (!ctx || typeof event.id !== "string") return;
    const id = event.id;
    void serial(async () => createStore(ctx.db).forget(kind, id)).catch(log("couldn't forget"));
  };

  /** Marks every project an `on` trigger of the kind covers: the events of pulls name a repo, not a project. */
  function markKind(kind: Kind, ws = false): void {
    const ctx = base;
    if (!running || !ctx) return;
    const on = createStore(ctx.db).onOfKind(kind);
    if (on.length === 0) return;
    if (on.some((t) => t.projectId === null)) {
      void projectsOf(ctx)
        .then((ps) => ps.forEach((p) => mark(p.id, ws)))
        .catch(log("couldn't list the projects"));
    } else on.forEach((t) => mark(t.projectId!, ws));
  }

  const events = {
    "pulls.pr": () => markKind("pull"),
    "pulls.matches": () => markKind("pull"),
    "pulls.repo": () => markKind("pull"),
    "workspaces.upserted": project("workspace.projectId", true),
    "workspaces.removed": project("projectId", true),
    "tickets.upserted": project("ticket.projectId", true),
    "sessions.upserted": (event: HubEvent) => {
      const s = event.session as { id?: string; status?: string } | undefined;
      const live = ["starting", "running", "waiting"].includes(s?.status ?? "");
      const turned = s?.id !== undefined && (liveSeen.get(s.id) ?? false) !== live;
      if (s?.id !== undefined) liveSeen.set(s.id, live);
      project("session.projectId", turned)(event);
      // A job ended or paused: an action waiting for a free slot looks again at once.
      const status = (event.session as { status?: string } | undefined)?.status;
      if (status && !["starting", "running", "waiting"].includes(status)) {
        const ctx = base;
        if (ctx) {
          void serial(async () => {
            if (createStore(ctx.db).wakeSlots(clock.now()) > 0) await runDue(ctx);
          }).catch(log("couldn't wake the waiting jobs"));
        }
      }
    },
    "rooms.upserted": project("room.projectId"),
    "hub.customised": (event: HubEvent) => {
      const c = event.customisation as { feature: string; project: string } | undefined;
      if (c?.feature === "tickets") mark(c.project);
    },
    "tickets.removed": forgetting("ticket"),
    "sessions.removed": (event: HubEvent) => {
      if (typeof event.id === "string" && liveSeen.delete(event.id)) markKind("workspace", true);
      forgetting("session")(event);
    },
    "projects.removed": (event: HubEvent) => {
      const ctx = base;
      if (!ctx || typeof event.id !== "string") return;
      const id = event.id;
      void serial(async () => {
        for (const removed of createStore(ctx.db).removeProject(id)) {
          ctx.emit({
            type: "triggers.removed",
            id: removed,
            projectId: id,
          } satisfies TriggersEvent);
        }
        dirty.delete(id);
        arm();
      }).catch(log("couldn't clean up a removed project"));
    },
  };

  // --- Reading a project and latching what matches ---------------------------------------

  /** The latches of every `on` trigger of the item's kind and scope, from the facts it has now. */
  function evaluate(
    store: Store,
    item: Item,
    subjects: Subject[],
    facts: Record<string, StoredFact>,
    causes: { triggerId: string; depth: number }[],
    now: number,
  ): void {
    for (const t of store.onOfKind(item.kind)) {
      if (t.projectId !== null && t.projectId !== item.projectId) continue;
      // A session any trigger started is never the item of a trigger that starts sessions: jobs would start jobs.
      if (
        item.kind === "session" &&
        t.actions.some((a) => a.type === "startSession") &&
        store.isJob(item.id)
      ) {
        continue;
      }
      const latch = store.latch(t.id, item.id);
      if (!matches(t.conditions, subjects, facts)) {
        if (latch) store.clearLatch(t.id, item.id);
        continue;
      }
      const since = matchedSinceOf(t.conditions, facts) ?? now;
      if (!latch) {
        // An item that is its own echo (a cause row names the trigger) is marked fired at once (spec 8).
        const echo = causes.some((c) => c.triggerId === t.id);
        store.setLatch({
          triggerId: t.id,
          itemId: item.id,
          matchedSince: since,
          depth: causes.length > 0 ? Math.max(...causes.map((c) => c.depth)) + 1 : 0,
          firedAt: echo ? now : null,
        });
      } else if (latch.firedAt === null && latch.matchedSince !== since) {
        store.setLatch({ ...latch, matchedSince: since });
      }
    }
  }

  /** Reads a project again, brings every item's snapshot up to date and settles each against the triggers. */
  async function reconcile(ctx: VerbContext, projectId: string, readWorkspaces = true) {
    const store = createStore(ctx.db);
    const covered = (k: Kind) =>
      store.onOfKind(k).some((t) => t.projectId === null || t.projectId === projectId);
    // A kind no trigger covers keeps no snapshot: switching one on starts from what is read then.
    for (const k of ["pull", "workspace"] as const) {
      if (!covered(k)) for (const { id } of store.seenIn(k, projectId)) store.forget(k, id);
    }
    // Workspaces cost git calls: read only when something that changes them happened.
    const wanted = KINDS.filter(
      (k) =>
        (k !== "pull" && k !== "workspace") || (covered(k) && (k === "pull" || readWorkspaces)),
    );
    const data = await readProject(ctx, projectId, wanted);
    const env = await projectEnv(ctx, projectId);
    const now = clock.now();
    for (const kind of wanted) {
      // Unreadable now: what was known stays, so a latch that fired doesn't fire again.
      if ((kind === "pull" && !data.pulls) || (kind === "workspace" && !data.workspaces)) continue;
      const subjects = subjectsOf(kind, env);
      const items = itemsOf(kind, projectId, data);
      for (const item of items) {
        const old = store.seen(kind, item.id);
        const facts = advance(old?.facts, valuesOfItem(item, data, env), now);
        // A cause is for the evaluation that sees the change an action made: one that sees none leaves it.
        const changed =
          !old ||
          Object.keys(facts).length !== Object.keys(old.facts).length ||
          Object.keys(facts).some((k) => facts[k] !== old.facts[k]);
        // Most upserts change none of an item's facts: nothing is written for them.
        // A pull request still listed is refreshed about daily, so its 30 days run from when it was last seen.
        const stale = kind === "pull" && now - (old?.at ?? 0) > DAY_MS;
        if (changed || old.projectId !== projectId || stale) {
          store.setSeen(kind, item.id, { projectId, facts }, now);
        }
        evaluate(
          store,
          item,
          subjects,
          facts,
          changed ? store.consumeCauses(kind, item.id, now) : [],
          now,
        );
      }
      // An item the project no longer has takes its snapshot and latches with it.
      // A pull request that left the newest-50 list is kept (it would fire again if it came
      // back) until its repo changes or it has been unchanged for a long time.
      const present = new Set(items.map((i) => i.id));
      for (const { id, at } of store.seenIn(kind, projectId)) {
        const kept =
          kind === "pull" && id.startsWith(`${data.pulls!.repo}#`) && now - at < UNSEEN_PR_MS;
        if (!present.has(id) && !kept) store.forget(kind, id);
      }
    }
  }

  async function processDirty(): Promise<void> {
    const ctx = base;
    if (!running || !ctx) return;
    const now = clock.now();
    const ready = [...dirty].filter(([, d]) => settleAt(d) <= now);
    for (const [projectId] of ready) dirty.delete(projectId);
    for (const [projectId, d] of ready) {
      if (!running) return;
      try {
        await reconcile(ctx, projectId, d.ws);
      } catch (error) {
        log(`couldn't read project ${projectId}`)(error);
      }
    }
    settleSoon();
    await runDue(ctx);
  }

  // --- The checks before every action (spec 3.7) ----------------------------------------

  /**
   * Whether the trigger may act on the item now: it is on, its definition and the
   * meaning of its conditions in the item's project are what the person approved,
   * the item exists and still matches. Everything is read anew. After its last
   * await it reads the trigger once more and checks, with no await after, that it
   * is still on and still the definition it checked: what acts is `trigger`.
   */
  async function gate(
    ctx: VerbContext,
    id: string,
    itemId: string,
    projectId: string,
    /** The item as an earlier action of this run left it, when that action removed it. */
    removed?: Item,
  ): Promise<Gate> {
    const store = createStore(ctx.db);
    const t = store.get(id);
    if (!t || t.state !== "on")
      return { ok: false, reason: "off", detail: "the trigger is not on" };
    const data = await readProject(ctx, projectId, [t.kind]);
    if ((t.kind === "pull" && !data.pulls) || (t.kind === "workspace" && !data.workspaces)) {
      throw new Error(`the ${t.kind}s of project ${projectId} can't be read now`);
    }
    const found = itemsOf(t.kind, projectId, data).find((i) => i.id === itemId);
    const item = found ?? removed;
    if (!item) return { ok: false, reason: "gone", detail: `the ${t.kind} no longer exists` };
    const label = item.label;
    const hash = definitionHash(t);
    const changed = (detail: string): Gate => ({ ok: false, reason: "changed", detail, label });
    if (hash !== t.approvedHash) return changed(definitionChange(t));
    const env = await projectEnv(ctx, projectId);
    const meaning = meaningHash(t.conditions, subjectsOf(t.kind, env), structureFor(t, env));
    const approved = store.meaning(t.id, projectId);
    const projects = await projectsOf(ctx);
    const project = projects.find((p) => p.id === projectId);
    const projectName = project?.name ?? projectId;
    if (approved === undefined) {
      // A project added after the approval (spec 5): only a safe action goes on without the person.
      if (t.actions.some((a) => classOfAction(a) !== "safe")) {
        return changed(
          `project ${projectName} was added after you approved the trigger; switch it on again to confirm it there`,
        );
      }
      store.addMeaning(t.id, projectId, meaning);
    } else if (approved !== meaning) {
      return changed(
        `what its conditions mean in project ${projectName} changed (its states, categories or fields)`,
      );
    }
    // A script's files must still be what the person pinned, and still outside every project (spec 6).
    for (const a of t.actions) {
      const pin = a.type === "script" ? t.commands[a.id] : undefined;
      const why =
        pin &&
        (await pinProblem(
          pin,
          projects.map((p) => p.path),
          workDir(t.id),
        ));
      if (why)
        return changed(`a script's command: ${why}; confirm it again and switch the trigger on`);
    }
    // The last await is behind us: still on, still what was checked (what an agent can change meanwhile).
    const fresh = store.get(id);
    if (
      !fresh ||
      fresh.state !== "on" ||
      definitionHash(fresh) !== hash ||
      fresh.approvedHash !== hash
    ) {
      return {
        ok: false,
        reason: "off",
        detail: "the trigger changed while it was checked",
        label,
      };
    }
    const now = clock.now();
    const old = store.seen(t.kind, itemId)?.facts;
    let facts: Record<string, StoredFact>;
    if (found) {
      facts = advance(old, valuesOfItem(found, data, env), now);
      store.setSeen(t.kind, itemId, { projectId, facts }, now);
    } else {
      // The item this run removed: its last facts, with its ticket's read afresh.
      const ticket = data.tickets.find((x) => x.id === item.ticket?.id);
      const last = Object.fromEntries(Object.entries(old ?? {}).map(([k, f]) => [k, f.value]));
      facts = advance(
        old,
        { ...last, ...(ticket ? { "ticket.category": ticket.category } : {}) },
        now,
      );
    }
    if (!matches(t.conditions, subjectsOf(t.kind, env), facts)) {
      return { ok: false, reason: "nomatch", detail: "the item no longer matches", label };
    }
    return {
      ok: true,
      trigger: fresh,
      item,
      projectName,
      projectPath: project?.path ?? "",
      folders: projects.map((p) => p.path),
      facts,
    };
  }

  // --- Pausing, notices ------------------------------------------------------------------

  /** Pauses a trigger that is on (spec 10), drops its waiting work and tells the person. */
  function pause(ctx: VerbContext, t: Stored, reason: string, projectId: string, runId: string) {
    const store = createStore(ctx.db);
    store.update(t.id, { state: "paused", pausedReason: reason }, iso(clock.now()));
    cancelWork(ctx, store, t.id, `the trigger is paused: ${reason}`);
    const notice = store.addNotice(
      { triggerId: t.id, projectId, runId, text: `"${t.name}" is paused: ${reason}` },
      iso(clock.now()),
    );
    ctx.emit({ type: "triggers.notice", notice } satisfies TriggersEvent);
    publish(ctx, store, t.id);
  }

  /** Switching off, pausing or deleting ends what waits: each action is skipped, with the reason. */
  function cancelWork(ctx: VerbContext, store: Store, triggerId: string, reason: string) {
    for (const p of store.pendingOf(triggerId)) skipWaiting(ctx, store, p, reason);
  }

  function skipWaiting(ctx: VerbContext, store: Store, p: Pending, reason: string) {
    store.removePending(p.id);
    const run = store.run(p.runId);
    if (!run) return;
    const actions = run.actions.map((a, i) =>
      p.reason.startsWith("limited") || i === p.actionIndex
        ? ({ ...a, outcome: "skipped", note: reason } as ActionResult)
        : a,
    );
    store.setRun(run.id, {
      actions,
      outcome: run.outcome === "changed" ? "changed" : outcomeOf(actions),
    });
    publish(ctx, store, run.triggerId);
  }

  // --- Doing the actions -------------------------------------------------------------------

  /** Whether `runs` runs of `actions` actions fit the rolling hour, or when they will (spec 8). */
  function admit(store: Store, t: Stored, runs: number, actions: number, now: number) {
    const usage = store.usage(now - HOUR);
    const cap = Math.min(RUNS_PER_HOUR, t.maxPerHour);
    let mine = usage.filter((u) => u.triggerId === t.id).reduce((n, u) => n + u.runs, 0);
    let total = usage.reduce((n, u) => n + u.actions, 0);
    const fits = () => mine + runs <= cap && total + actions <= ACTIONS_PER_HOUR;
    if (fits()) return { ok: true as const };
    const reason = mine + runs > cap ? ("trigger" as const) : ("total" as const);
    for (const u of usage) {
      if (u.triggerId === t.id) mine -= u.runs;
      total -= u.actions;
      if (fits()) return { ok: false as const, nextAt: u.at + HOUR + 1000, reason };
    }
    return { ok: false as const, nextAt: now + HOUR, reason };
  }

  function actionEnv(
    ctx: VerbContext,
    store: Store,
    runId: string,
    g: Extract<Gate, { ok: true }>,
    depth: number,
  ): ActionEnv {
    return {
      ctx,
      store,
      trigger: g.trigger,
      runId,
      item: g.item,
      projectName: g.projectName,
      projectPath: g.projectPath,
      folders: g.folders,
      facts: g.facts,
      willTouch: (items) => {
        for (const item of items) {
          const cause = { runId, triggerId: g.trigger.id, depth };
          store.addCause(item.kind, item.id, cause, clock.now() + CAUSE_MS);
        }
      },
      told: (notice) => ctx.emit({ type: "triggers.notice", notice } satisfies TriggersEvent),
      now: () => iso(clock.now()),
      runAt: store.run(runId)?.at ?? iso(clock.now()),
    };
  }

  /** The run's actions from `start`, each after the checks; records each result as it comes. */
  async function executeRun(
    ctx: VerbContext,
    runId: string,
    first: Extract<Gate, { ok: true }>,
    start = 0,
  ): Promise<void> {
    const store = createStore(ctx.db);
    const run = store.run(runId);
    if (!run) return;
    const results = run.actions.slice();
    const actions = first.trigger.actions;
    let g: Gate = first;
    let changedNote: string | undefined;
    /** The workspace this run removed: the actions after it go on with it as it was, and its report. */
    let removed: Item | undefined;
    for (let i = start; i < actions.length; i++) {
      if (!running) g = { ok: false, reason: "off", detail: "dev-hub stopped" };
      else if (i > start) {
        g = await gate(ctx, first.trigger.id, run.itemId, run.projectId, removed);
      }
      // The run goes on only with the trigger it began with: a later definition's actions are not its.
      if (g.ok && definitionHash(g.trigger) !== definitionHash(first.trigger)) {
        g = { ok: false, reason: "off", detail: "the trigger was edited during the run" };
      }
      if (!g.ok) {
        for (let j = i; j < actions.length; j++) {
          results[j] = { type: actions[j]!.type, outcome: "skipped", note: g.detail };
        }
        if (g.reason === "changed") changedNote = g.detail;
        break;
      }
      const action = g.trigger.actions[i]!;
      const result = await runAction(actionEnv(ctx, store, runId, g, run.depth), action);
      results[i] = result;
      if (action.type === "removeWorkspace") {
        if (result.outcome === "done") removed = { ...g.item, report: result.note };
        else {
          // What follows (a comment of the report) is about a removal that didn't happen.
          for (let j = i + 1; j < actions.length; j++) {
            results[j] = {
              type: actions[j]!.type,
              outcome: "skipped",
              note: "the workspace wasn't removed",
            };
          }
          store.setRun(runId, { actions: results, outcome: "pending" });
          break;
        }
      }
      store.setRun(runId, { actions: results, outcome: "pending" });
      if (result.outcome === "pending") {
        const nextAt = result.heldUntil ? Date.parse(result.heldUntil) : clock.now() + RETRY_MS;
        store.addPending({
          runId,
          actionIndex: i,
          itemId: run.itemId,
          nextAt,
          tries: 0,
          reason: result.note,
          defHash: definitionHash(first.trigger),
        });
      }
    }
    store.setRun(runId, {
      actions: results,
      outcome: changedNote ? "changed" : outcomeOf(results),
      ...(changedNote ? { note: changedNote } : {}),
    });
    const t = store.get(first.trigger.id);
    if (changedNote && t) pause(ctx, t, changedNote, run.projectId, runId);
    finished(ctx, store, first.trigger.id, runId);
  }

  /** A run's end: published, and the third failed run in a row pauses its trigger (spec 8). */
  function finished(ctx: VerbContext, store: Store, triggerId: string, runId: string) {
    publish(ctx, store, triggerId);
    const t = store.get(triggerId);
    const run = store.run(runId);
    if (!t || !run || run.outcome !== "failed" || t.state !== "on") return;
    const last = store.recentOutcomes(triggerId, 3);
    if (last.length === 3 && last.every((o) => o === "failed")) {
      const why = run.actions.find((a) => a.outcome === "failed")?.note ?? "";
      const reason = `its last 3 runs failed${why ? ` (latest: ${why})` : ""}`;
      pause(ctx, t, reason, run.projectId, runId);
    }
  }

  /** The item's latch is due: check, record a run, and do it (spec 3.6). */
  async function fire(ctx: VerbContext, triggerId: string, itemId: string): Promise<void> {
    const store = createStore(ctx.db);
    const before = store.get(triggerId);
    const latch = store.latch(triggerId, itemId);
    if (!running || before?.state !== "on" || !latch || latch.firedAt !== null) return;
    const projectId = store.seen(before.kind, itemId)?.projectId;
    if (!projectId) return store.clearLatch(triggerId, itemId);
    const g = await gate(ctx, triggerId, itemId, projectId);
    if (!g.ok) return failedGate(ctx, store, before, itemId, projectId, g, latch.depth);
    // No await from here to the first action: the run is recorded, paced and started together.
    const t = g.trigger;
    const now = clock.now();
    const looped = latch.depth >= LOOP_DEPTH;
    const slot = admit(store, t, 1, t.actions.length, now);
    const held = !looped && (!slot.ok || store.limitedAhead(t.id));
    const note = looped
      ? `triggers led to triggers ${LOOP_DEPTH} steps deep on ${g.item.label}`
      : held
        ? "over a pacing limit; it runs when the hour has room"
        : "";
    const run = store.tx(() => {
      const r = store.addRun({
        triggerId,
        projectId,
        at: iso(now),
        itemKind: t.kind,
        itemId,
        itemLabel: g.item.label,
        depth: latch.depth,
        outcome: looped ? "looped" : held ? "limited" : "pending",
        note,
        actions: t.actions.map((a) => ({
          type: a.type,
          outcome: looped ? "skipped" : "pending",
          note: looped ? note : held ? "waits for the pacing limit" : "not run yet",
        })),
      });
      store.setLatch({ ...latch, firedAt: now });
      if (held) {
        const reason = !slot.ok && slot.reason === "total" ? "limited-total" : "limited";
        store.addPending({
          runId: r.id,
          actionIndex: 0,
          itemId,
          nextAt: slot.ok ? now : slot.nextAt,
          tries: 0,
          reason,
          defHash: definitionHash(t),
        });
      } else if (!looped) store.addUsage(now, triggerId, 1, t.actions.length);
      return r;
    });
    if (looped) return pause(ctx, t, note, projectId, run.id);
    if (held) return publish(ctx, store, triggerId);
    await executeRun(ctx, run.id, g);
  }

  /** The checks failed: what each way of failing does (spec 3.7, 10). */
  function failedGate(
    ctx: VerbContext,
    store: Store,
    t: Stored,
    itemId: string,
    projectId: string,
    g: Extract<Gate, { ok: false }>,
    depth: number,
  ): void {
    if (g.reason === "gone") return store.forget(t.kind, itemId);
    if (g.reason === "nomatch") return store.clearLatch(t.id, itemId);
    if (g.reason !== "changed") return;
    // Nothing acts; the latch stays unfired, so the person's confirming it lets the item through.
    const run = store.addRun({
      triggerId: t.id,
      projectId,
      at: iso(clock.now()),
      itemKind: t.kind,
      itemId,
      itemLabel: g.label ?? itemId,
      depth,
      outcome: "changed",
      note: g.detail,
      actions: t.actions.map((a) => ({ type: a.type, outcome: "skipped", note: g.detail })),
    });
    pause(ctx, t, g.detail, projectId, run.id);
  }

  /**
   * One waiting row that is due: a run held back by a pacing limit goes in as a
   * whole, an action waiting for a session mid-turn is tried again (spec 8). Both
   * pass the checks first.
   */
  async function step(ctx: VerbContext, store: Store, p: Pending): Promise<void> {
    const run = store.run(p.runId);
    const t = run && store.get(run.triggerId);
    if (!run || !t) return void store.removePending(p.id);
    const limited = p.reason.startsWith("limited");
    const g = await gate(ctx, t.id, p.itemId, run.projectId);
    if (!g.ok) {
      if (g.reason === "changed") {
        store.setRun(run.id, { outcome: "changed", note: g.detail });
        pause(ctx, t, g.detail, run.projectId, run.id);
      } else skipWaiting(ctx, store, p, g.detail);
      return;
    }
    // A retry goes on only with the definition its run began with (spec 10), and only an action that is still there.
    const was = run.actions[p.actionIndex]?.type;
    if (
      (p.defHash !== null && p.defHash !== definitionHash(g.trigger)) ||
      (!limited && g.trigger.actions[p.actionIndex]?.type !== was)
    ) {
      skipWaiting(ctx, store, p, "the trigger was edited since this run began");
      return;
    }
    const now = clock.now();
    const slot = admit(
      store,
      g.trigger,
      limited ? 1 : 0,
      limited ? g.trigger.actions.length : 1,
      now,
    );
    if (!slot.ok) {
      store.setPending(p.id, {
        nextAt: slot.nextAt,
        ...(limited ? { reason: `limited${slot.reason === "total" ? "-total" : ""}` } : {}),
      });
      return;
    }
    if (limited) {
      store.tx(() => {
        store.removePending(p.id);
        store.addUsage(now, t.id, 1, g.trigger.actions.length);
        store.setRun(run.id, { outcome: "pending", note: "" });
      });
      await executeRun(ctx, run.id, g);
      return;
    }
    const action = g.trigger.actions[p.actionIndex]!;
    const result = await runAction(actionEnv(ctx, store, run.id, g, run.depth), action);
    // A held action (usage limit, no free slot) has done nothing yet: no budget used.
    if (!result.heldUntil) store.addUsage(now, t.id, 0, 1);
    // What an earlier try already stopped or archived stays named on the action.
    const earlier = run.actions[p.actionIndex]?.sessionIds ?? [];
    const merged = result.sessionIds
      ? { ...result, sessionIds: [...earlier, ...result.sessionIds] }
      : result;
    const actions = run.actions.map((a, i) => (i === p.actionIndex ? merged : a));
    if (result.outcome !== "pending") store.removePending(p.id);
    else if (result.heldUntil) {
      // A usage limit doesn't use up tries: it goes on after the reset.
      store.setPending(p.id, { nextAt: Date.parse(result.heldUntil), reason: result.note });
    } else if (p.tries + 1 >= RETRIES) {
      store.removePending(p.id);
      const note = `gave up after ${RETRIES} tries: ${result.note}`;
      actions[p.actionIndex] = { type: action.type, outcome: "failed", note };
    } else store.setPending(p.id, { tries: p.tries + 1, nextAt: now + RETRY_MS });
    store.setRun(run.id, { actions, outcome: outcomeOf(actions) });
    finished(ctx, store, t.id, run.id);
  }

  async function drainPending(ctx: VerbContext): Promise<void> {
    const store = createStore(ctx.db);
    for (const p of store.pendingDue(clock.now())) {
      if (!running) return;
      // The head of the line waits for the total limit: the runs behind it wait too, though not its retries.
      if (p.reason.startsWith("limited") && store.totalBefore(p.id)) continue;
      try {
        await step(ctx, store, p);
      } catch (error) {
        // A check that throws is tried again in 5 minutes, not on the next tick.
        store.setPending(p.id, { nextAt: clock.now() + RETRY_MS });
        log("couldn't check a waiting action")(error);
      }
    }
  }

  // --- The timer -----------------------------------------------------------------------------

  function dueTimes(store: Store): { triggerId: string; itemId: string; at: number }[] {
    return store.unfired().map((u) => ({
      ...u,
      at: Math.max(u.dueAt, backoff.get(`${u.triggerId}/${u.itemId}`) ?? 0),
    }));
  }

  /** While an `on` trigger watches workspaces, one timer has them read every 10 minutes. */
  function armChecks(store: Store): void {
    if (checkTimer !== undefined || store.onOfKind("workspace").length === 0) return;
    checkTimer = clock.setTimer(() => {
      checkTimer = undefined;
      markKind("workspace", true);
      if (base) armChecks(createStore(base.db));
    }, WORKSPACE_CHECK_MS);
  }

  /** Sleeps until the earliest latch, or retry, comes due: one timer, clamped (spec 3.4, 3.5). */
  function arm(): void {
    clock.clearTimer(dueTimer);
    dueTimer = undefined;
    if (!running || !base) return;
    const store = createStore(base.db);
    armChecks(store);
    const next = store.nextPending();
    const times = [...dueTimes(store).map((d) => d.at), ...(next == null ? [] : [next])];
    if (times.length === 0) return;
    const ms = Math.min(Math.max(Math.min(...times) - clock.now(), 0), MAX_TIMER_MS);
    dueTimer = clock.setTimer(() => {
      dueTimer = undefined;
      void serial(() => (base ? runDue(base) : Promise.resolve())).catch(log("timer failed"));
    }, ms);
  }

  /** Everything that is due: latches first, then waiting rows; then sleeps. */
  async function runDue(ctx: VerbContext): Promise<void> {
    try {
      const store = createStore(ctx.db);
      store.sweepCauses(clock.now());
      const due = dueTimes(store)
        .filter((d) => d.at <= clock.now())
        .toSorted((a, b) => a.at - b.at);
      for (const d of due) {
        if (!running) return;
        try {
          await fire(ctx, d.triggerId, d.itemId);
        } catch (error) {
          backoff.set(`${d.triggerId}/${d.itemId}`, clock.now() + RETRY_MS);
          log("couldn't fire")(error);
        }
      }
      await drainPending(ctx);
    } finally {
      arm();
    }
  }

  // --- What the verbs and the manifest call ----------------------------------------------------

  return {
    /** Reads every project's tickets as they are now; a fact that changed while off starts its clock again (spec 9). */
    start(ctx: VerbContext): void {
      running = true;
      base = ctx;
      void serial(async () => {
        const store = createStore(ctx.db);
        store.skipOrphans();
        store.sweepCauses(clock.now());
        for (const project of await projectsOf(ctx)) {
          try {
            await reconcile(ctx, project.id);
          } catch (error) {
            log(`couldn't read project ${project.id}`)(error);
          }
        }
        await runDue(ctx);
      }).catch(log("couldn't start"));
    },
    /** Ends the timers; resolves once the run in progress has ended. A later `start` begins afresh. */
    async stop(): Promise<void> {
      running = false;
      clock.clearTimer(settleTimer);
      clock.clearTimer(dueTimer);
      clock.clearTimer(checkTimer);
      settleTimer = dueTimer = checkTimer = undefined;
      dirty.clear();
      backoff.clear();
      await queue;
      base = undefined;
    },
    on: events,
    now: () => clock.now(),
    arm,
    /**
     * A trigger was switched on, or the person edited one that is on: every item
     * is looked at again, so what has matched for long enough is due at once (and
     * paced) and `matchedSince` follows the conditions it has now. Returns how many
     * items are latched to it.
     */
    switchedOn: (id: string): Promise<number> =>
      serial(async () => {
        const ctx = base;
        if (!running || !ctx) return 0;
        const store = createStore(ctx.db);
        const t = store.get(id);
        if (!t || t.state !== "on") return 0;
        const projects = t.projectId ? [t.projectId] : (await projectsOf(ctx)).map((p) => p.id);
        for (const projectId of projects) await reconcile(ctx, projectId);
        await runDue(ctx);
        return store.latchesOf(id);
      }),
    /** Switching off, pausing or deleting: what waits is skipped, with the reason. */
    cancel: (id: string, reason: string): Promise<void> =>
      serial(async () => {
        if (!base) return;
        const store = createStore(base.db);
        cancelWork(base, store, id, reason);
        for (const k of ["pull", "workspace"] as const) {
          if (store.onOfKind(k).length === 0) store.forgetKind(k);
        }
        arm();
      }),
    /** Resolves when the work queued so far has run (tests wait on it). */
    idle: () => queue,
  };
}

export type Engine = ReturnType<typeof createEngine>;

// When sync runs and what it keeps (docs/specs/branch-sync.md 5): a timer per project that is on,
// the sessions it waits for, one sync at a time per repo, and each result stored and published.

import {
  systemClock,
  VerbFailure,
  type Clock,
  type HubEvent,
  type VerbContext,
} from "@dev-hub/core";
import { NEVER, type Setting, type Status, type SyncEvent, type SyncProject } from "./contract.ts";
import { busy, plain, repoOf, Stop, type Repo } from "./git.ts";
import { pass, type Outcome } from "./pass.ts";
import { atWork, look, settle, worksStill, type Desk } from "./problems.ts";
import { projectsIn, type Project } from "./projects.ts";
import { createStore, type Row, type Store } from "./store.ts";

const MINUTE = 60_000;
export const RHYTHM = {
  /** After start-up: sessions are back by then. */
  start: 10_000,
  /** Another git held a lock. */
  busy: MINUTE,
  /** That often in a row is no accident. */
  busyMax: 5,
  /** While something blocks it. */
  blocked: 15 * MINUTE,
  /** After a session it waited for stopped, and at most once in `again`. */
  freed: 2_000,
  again: MINUTE,
  /** A remote that hasn't answered for this long is a problem. */
  unreachable: 24 * 60 * MINUTE,
} as const;

type SessionLite = {
  id: string;
  projectId: string;
  parentId: string | null;
  title: string;
  directory?: string | null;
  status: string;
};

/** What is kept per project while dev-hub runs. */
type Live = {
  timer: unknown;
  nextAt: number | null;
  running: Promise<Status> | null;
  /** The sessions whose end brings the next sync. */
  heldBy: string | null;
  busyRuns: number;
  ranAt: number;
  /** Sessions that stopped working while a sync ran: it may have seen them at work. */
  ended: Set<string>;
};

const commits = (n: number) => `${n} commit${n === 1 ? "" : "s"}`;

/** The result of a sync in a sentence. */
function noteOf(outcome: Outcome, { remote, branch }: Setting): string {
  if (outcome.stop) return outcome.stop.message;
  const local = outcome.ahead ? `, ${commits(outcome.ahead)} not on ${plain(remote!)}` : "";
  const theirs = plain(`${remote}/${branch}`);
  return outcome.moved
    ? `Took in ${commits(outcome.moved.commits)} from ${theirs}${local}`
    : `Up to date with ${theirs}${local}`;
}

export function createEngine(options: { clock?: Clock } = {}) {
  const clock = options.clock ?? systemClock;
  let base: VerbContext | undefined;
  let started = false;
  /** Each start has its own: work of an earlier one ends without effect. */
  let era = 0;
  const live = new Map<string, Live>();
  /** Per repo (its shared git folder), the last sync in line. */
  const lines = new Map<string, Promise<unknown>>();
  /** The syncs that came to their move, to their end: `stop` waits for them. */
  const moves = new Set<Promise<unknown>>();
  /** See Desk. */
  const starting = new Set<string>();
  const last = new Map<string, string>();
  const iso = (ms: number) => new Date(ms).toISOString();

  const ctx = (): VerbContext => {
    if (!base) throw new VerbFailure("the sync feature isn't running");
    return base;
  };
  const store = (): Store => createStore(ctx().db);
  const desk = (): Desk => ({ ctx: ctx(), store: store(), starting, last });
  const liveOf = (projectId: string): Live => {
    let l = live.get(projectId);
    if (!l) {
      l = {
        timer: undefined,
        nextAt: null,
        running: null,
        heldBy: null,
        busyRuns: 0,
        ranAt: 0,
        ended: new Set(),
      };
      live.set(projectId, l);
    }
    return l;
  };

  const viewOf = (project: Project, row: Row): SyncProject => {
    const l = live.get(project.id);
    return {
      id: project.id,
      name: project.name,
      setting: row.setting,
      status: {
        ...row.status,
        running: !!l?.running,
        nextAt: l?.nextAt ? iso(l.nextAt) : null,
      },
      problem: store().problem(project.id),
    };
  };
  const emit = (event: SyncEvent) => ctx().emit(event as unknown as HubEvent);
  const publish = (project: Project) =>
    emit({ type: "sync.status", project: viewOf(project, store().get(project.id)) });

  function schedule(projectId: string, at: number) {
    const l = liveOf(projectId);
    clock.clearTimer(l.timer);
    l.nextAt = at;
    const mine = era;
    l.timer = clock.setTimer(
      () => {
        if (mine !== era) return;
        void run(projectId).catch((error: unknown) => {
          console.error(`dev-hub: the sync of project ${projectId} failed`, error);
          // It failed before it began: no other timer is set.
          if (mine === era && l.nextAt === at) scheduleUsual(projectId);
        });
      },
      Math.max(0, at - clock.now()),
    );
  }

  function scheduleUsual(projectId: string) {
    const { on, everyMinutes } = store().get(projectId).setting;
    if (on) schedule(projectId, clock.now() + everyMinutes * MINUTE);
  }

  function unschedule(projectId: string) {
    const l = live.get(projectId);
    if (!l) return;
    clock.clearTimer(l.timer);
    l.nextAt = null;
    l.heldBy = null;
  }

  async function alone<T>(repo: Repo, work: () => Promise<T>): Promise<T> {
    const before = lines.get(repo.common) ?? Promise.resolve();
    const next = before.catch(() => undefined).then(work);
    const held = next.catch(() => undefined);
    lines.set(repo.common, held);
    void held.then(() => lines.get(repo.common) === held && lines.delete(repo.common));
    return next;
  }

  /** Throws when a dev-hub session is at work in this very work tree (4.5). */
  async function sessionsIn(repo: Repo): Promise<void> {
    const c = ctx();
    if (!c.verb?.("sessions.list")) return;
    const { sessions } = (await c.call!("sessions.list", {})) as { sessions: SessionLite[] };
    const working = sessions.filter(atWork);
    if (working.length === 0) return;
    const byId = new Map(sessions.map((s) => [s.id, s]));
    const paths = new Map((await projectsIn(c)).map((p) => [p.id, p.path]));
    const tops = new Map<string, string | null>();
    for (const session of working) {
      let first = session;
      while (first.parentId && byId.has(first.parentId)) first = byId.get(first.parentId)!;
      const folder = first.directory ?? paths.get(first.projectId);
      if (!folder) continue;
      if (!tops.has(folder)) tops.set(folder, (await repoOf(folder))?.top ?? null);
      if (tops.get(folder) !== repo.top) continue;
      throw new Stop("waiting", `Waiting for the session "${session.title}" to stop working`, {
        session: session.id,
      });
    }
  }

  async function runNow(project: Project, mine: number): Promise<Status> {
    const l = liveOf(project.id);
    const row = store().get(project.id);
    l.ranAt = clock.now();
    l.ended.clear();
    /** Set anew or removed since it began: what it finds is about another setting. */
    const setAnew = () => {
      const now = store().get(project.id);
      return (
        !store().has(project.id) ||
        now.pin !== row.pin ||
        JSON.stringify(now.setting) !== JSON.stringify(row.setting)
      );
    };
    const outcome = await pass({
      folder: project.path,
      row,
      sessions: sessionsIn,
      alone,
      moving: (work) => {
        const whole = l.running!.catch(() => undefined);
        moves.add(whole);
        void whole.then(() => moves.delete(whole));
        return work();
      },
      alive: () => {
        if (mine !== era || setAnew()) throw busy("sync was stopped");
      },
    });
    const at = clock.now();
    const lastMove = outcome.moved ? { at: iso(at), ...outcome.moved } : row.status.lastMove;
    const tellMove = () => {
      if (!outcome.moved) return;
      emit({
        type: "sync.moved",
        projectId: project.id,
        remote: row.setting.remote!,
        branch: row.setting.branch!,
        ...lastMove!,
      });
    };
    // Stopped, set anew or removed too late to keep the branch from moving: that is still told.
    if (mine !== era || setAnew()) {
      const now = store().get(project.id);
      if (store().has(project.id)) {
        if (outcome.moved) store().put({ ...now, status: { ...now.status, lastMove } });
        // The timer its setting started found this sync under way.
        if (mine === era && now.setting.on) schedule(project.id, at);
      }
      tellMove();
      return store().get(project.id).status;
    }
    const { stop } = outcome;
    l.heldBy = stop?.session ?? null;
    l.busyRuns = stop?.state === "busy" ? l.busyRuns + 1 : 0;
    const unreachableSince =
      stop?.state === "unreachable" ? (row.status.unreachableSince ?? iso(at)) : null;
    let blocker = stop?.blocker ?? null;
    if (stop && l.busyRuns >= RHYTHM.busyMax) {
      blocker = { kind: "failed", message: stop.message, files: [], count: 0, reason: null };
    }
    if (unreachableSince && at - Date.parse(unreachableSince) >= RHYTHM.unreachable) {
      blocker = {
        kind: "unreachable",
        message: stop!.message,
        files: [],
        count: 0,
        reason: null,
      };
    }
    const was = row.status.blocker;
    const status: Status = {
      state: blocker ? "blocked" : (stop?.state ?? "ok"),
      note: noteOf(outcome, row.setting),
      // Not fetched this time: what was known last still is the best there is.
      ahead: outcome.ahead ?? row.status.ahead,
      behind: outcome.behind ?? row.status.behind,
      checkedAt: iso(at),
      nextAt: null,
      running: false,
      lastMove,
      blocker: blocker && {
        ...blocker,
        since: was?.kind === blocker.kind ? was.since : iso(at),
      },
      unreachableSince,
    };
    store().put({ ...row, remoteTip: outcome.remoteTip ?? row.remoteTip, status });
    tellMove();
    const current = () => mine === era && !setAnew();
    await settle(desk(), project, status, at, current);
    if (!current()) {
      if (mine === era && store().get(project.id).setting.on) schedule(project.id, clock.now());
      return status;
    }
    // It stopped working while this sync ran, so nothing else brings the next one.
    const problem = store().problem(project.id);
    const held = [l.heldBy, problem?.state === "looking" ? problem.session : null];
    if (held.some((id) => id && l.ended.has(id))) {
      l.heldBy = null;
      schedule(project.id, l.ranAt + RHYTHM.again);
      return status;
    }
    const every = row.setting.everyMinutes * MINUTE;
    schedule(
      project.id,
      at +
        (blocker || status.state === "waiting"
          ? Math.min(every, RHYTHM.blocked)
          : status.state === "busy"
            ? RHYTHM.busy
            : every),
    );
    return status;
  }

  /** Syncs a project now, or joins the sync of it under way. */
  async function run(projectId: string): Promise<Status> {
    if (!started) throw new VerbFailure("the sync feature isn't running");
    const l = liveOf(projectId);
    if (l.running) return l.running;
    const mine = era;
    const project = (await projectsIn(ctx())).find((p) => p.id === projectId);
    if (mine !== era) throw new VerbFailure("the sync feature isn't running");
    if (!project) {
      // Removed while the feature was off.
      removed(projectId);
      throw new VerbFailure(`there is no project with id "${projectId}"`);
    }
    if (l.running) return l.running;
    if (!store().get(projectId).setting.on) {
      throw new VerbFailure("sync is off for this project (Project settings, Branch sync)");
    }
    clock.clearTimer(l.timer);
    l.nextAt = null;
    const going = runNow(project, mine).finally(() => {
      l.running = null;
    });
    l.running = going;
    publish(project);
    try {
      return await going;
    } catch (error) {
      // A bug, not git's answer: it is tried again at the usual time.
      if (mine === era) scheduleUsual(projectId);
      throw error;
    } finally {
      if (mine === era && store().has(projectId)) publish(project);
    }
  }

  function removed(projectId: string) {
    unschedule(projectId);
    live.delete(projectId);
    store().remove(projectId);
  }

  /** A session stopped working: the sync it held comes soon, never lost. */
  function freed(sessionId: string) {
    for (const [projectId, l] of live) {
      if (l.running) {
        l.ended.add(sessionId);
        continue;
      }
      const looked = store().problem(projectId);
      const ours = looked?.state === "looking" && looked.session === sessionId;
      if (l.heldBy !== sessionId && !ours) continue;
      l.heldBy = null;
      schedule(projectId, Math.max(clock.now() + RHYTHM.freed, l.ranAt + RHYTHM.again));
    }
  }

  /** The project's problem, when it is still the one the person saw. */
  function seenProblem(projectId: string, key: string) {
    const problem = store().problem(projectId);
    if (!problem) throw new VerbFailure("the problem is gone: the sync went through meanwhile");
    if (problem.key !== key) {
      throw new VerbFailure("something else blocks the sync now; look at it again");
    }
    return problem;
  }

  return {
    start(c: VerbContext): void {
      base = c;
      started = true;
      era++;
      for (const row of store().all()) {
        if (!row.setting.on) continue;
        const { state, checkedAt } = row.status;
        // Whatever held it may be over.
        const due =
          state === "ok" && checkedAt
            ? Date.parse(checkedAt) + row.setting.everyMinutes * MINUTE
            : 0;
        schedule(row.projectId, Math.max(clock.now() + RHYTHM.start, due));
      }
    },
    /** Ends the timers and waits for a move under way; a fetch under way comes to nothing. */
    async stop(): Promise<void> {
      era++;
      started = false;
      for (const projectId of live.keys()) unschedule(projectId);
      await Promise.all(moves);
      live.clear();
      lines.clear();
    },
    run,
    view: (project: Project): SyncProject => viewOf(project, store().get(project.id)),
    isSet: (projectId: string): boolean => store().has(projectId),
    stored: (projectId: string): Row => store().get(projectId),
    /** Keeps a new setting; on, it syncs at once, in the background. */
    set(project: Project, setting: Setting, pin: string | null): SyncProject {
      const was = store().get(project.id);
      const same = was.setting.remote === setting.remote && was.setting.branch === setting.branch;
      const { blocker, ...status } = was.status;
      void blocker;
      store().put({
        projectId: project.id,
        setting,
        pin,
        remoteTip: same ? was.remoteTip : null,
        started: was.started,
        status: same
          ? { ...status, blocker: null, state: "never", note: "Not synced since it was set" }
          : NEVER,
      });
      // What the repo connects to is what they just accepted.
      const answered = store().problem(project.id)?.kind === "connection";
      if (!setting.on || !same || answered) store().removeProblem(project.id);
      unschedule(project.id);
      if (setting.on) schedule(project.id, clock.now());
      publish(project);
      return viewOf(project, store().get(project.id));
    },
    removed,
    sessionSeen(session: { id: string; status: string }): void {
      if (!atWork(session)) freed(session.id);
    },
    sessionGone: freed,
    /** The person's answer to the problem they saw: no more of it until something else blocks. */
    skip(project: Project, key: string): SyncProject {
      const problem = seenProblem(project.id, key);
      const skipped = [...new Set([...problem.skipped, key])];
      store().putProblem({ ...problem, state: "skipped", skipped });
      publish(project);
      return viewOf(project, store().get(project.id));
    },
    /** The person starts a session on the problem they saw. */
    async investigate(project: Project, key: string): Promise<SyncProject> {
      const problem = seenProblem(project.id, key);
      if (problem.state === "looking" || starting.has(project.id)) {
        throw new VerbFailure("a session looks into it already");
      }
      try {
        // Their question now, also when they had skipped it.
        const skipped = problem.skipped.filter((k) => k !== key);
        const going = look(desk(), project, { ...problem, skipped });
        publish(project);
        await going;
        // It may have stopped before its start was answered: nothing was waiting for it yet.
        const session = store().problem(project.id)?.session;
        if (session && !(await worksStill(ctx(), session))) freed(session);
      } finally {
        publish(project);
      }
      return viewOf(project, store().get(project.id));
    },
  };
}

export type Engine = ReturnType<typeof createEngine>;

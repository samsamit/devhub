// A project's open problem (docs/specs/branch-sync.md 6): when a blocked sync becomes one, what
// keeps it from being asked twice, and the one session that may look into it first.

import type { VerbContext } from "@dev-hub/core";
import type { Blocker, Problem, Status } from "./contract.ts";
import { promptFor } from "./prompt.ts";
import type { Project } from "./projects.ts";
import type { Row, Store } from "./store.ts";

const MINUTE = 60_000;
/** Often someone at work: a problem once it has stood this long. */
export const GRACE = 15 * MINUTE;
const PASSING = new Set<Blocker["kind"]>(["dirty", "inProgress", "elsewhere"]);
/** The person's to fix: no session can. */
const PERSONS = new Set<Blocker["kind"]>(["signIn", "connection", "missing", "unreachable"]);
/** Sessions dev-hub starts by itself in one project, at most, within `DAY`. */
const MOST = 3;
const DAY = 24 * 60 * MINUTE;

const AT_WORK = new Set(["starting", "running", "waiting"]);
export const atWork = (session: { status: string }) => AT_WORK.has(session.status);

/** What blocks it, the same while that is the same: not how many commits, nor who edits what. */
const keyOf = (b: Pick<Blocker, "kind" | "reason" | "files">) =>
  JSON.stringify([
    b.kind,
    b.reason ?? null,
    b.kind === "conflict" || b.kind === "inTheWay" ? b.files : [],
  ]);

export async function worksStill(ctx: VerbContext, sessionId: string): Promise<boolean> {
  if (!ctx.verb?.("sessions.list")) return false;
  const { sessions } = (await ctx.call!("sessions.list", {})) as {
    sessions: { id: string; status: string }[];
  };
  return sessions.some((s) => s.id === sessionId && atWork(s));
}

/** Starts a session on the problem, as the person; answers its id. */
async function startSession(
  ctx: VerbContext,
  project: Project,
  row: Row,
  problem: Pick<Problem, "kind" | "message" | "files" | "count">,
): Promise<string> {
  const { session } = (await (ctx.as?.("user") ?? ctx).call!("sessions.start", {
    projectId: project.id,
    prompt: promptFor({
      folder: project.path,
      setting: row.setting,
      status: row.status,
      problem,
    }),
    // Named outright, so the person's start mode never loosens it.
    permissionMode: "default",
  })) as { session: { id: string } };
  return session.id;
}

/** What problems need of the engine: the same for a sync's result and the person's click. */
export type Desk = {
  ctx: VerbContext;
  store: Store;
  /** Projects a session is being started for. */
  starting: Set<string>;
  /** The last session started per project: while it works, no other is started by itself. */
  last: Map<string, string>;
};

/**
 * Starts a session on a problem and keeps it as being looked into from before the start on, so
 * nothing starts another meanwhile. A failed start leaves the problem as it was, and throws.
 */
export async function look(desk: Desk, project: Project, problem: Problem): Promise<void> {
  const { store, starting, last } = desk;
  starting.add(project.id);
  store.putProblem({ ...problem, state: "looking", session: null, note: null });
  try {
    const session = await startSession(desk.ctx, project, store.get(project.id), problem);
    last.set(project.id, session);
    // Gone when sync was switched off or went through meanwhile: it stays gone.
    const now = store.problem(project.id);
    if (now) store.putProblem({ ...now, session });
  } catch (error) {
    const now = store.problem(project.id);
    if (now?.state === "looking") {
      store.putProblem({ ...now, state: problem.state, session: problem.session });
    }
    throw error;
  } finally {
    starting.delete(project.id);
  }
}

/** Brings the project's problem in line with how its sync went; starts a session where it may. */
export async function settle(
  desk: Desk,
  project: Project,
  status: Status,
  now: number,
  /** Whether the sync is still about the setting there is. */
  current: () => boolean,
): Promise<void> {
  const { ctx, store } = desk;
  if (status.state === "ok") return store.removeProblem(project.id);
  const before = store.problem(project.id);
  const working =
    desk.starting.has(project.id) ||
    (before?.session ? await worksStill(ctx, before.session) : false);
  if (!current()) return;
  // The person may have answered it meanwhile.
  const old = store.problem(project.id);
  // Its session stopped: back to the person, or to how they had answered.
  const left =
    old?.state === "looking" && !working
      ? ({ state: old.skipped.includes(old.key) ? "skipped" : "asking" } as const)
      : null;
  const { blocker } = status;
  if (!blocker) {
    // Waiting, busy or out of reach says nothing of what was in the way, only who looks at it.
    if (old && left) store.putProblem({ ...old, ...left });
    return;
  }
  const key = keyOf(blocker);
  const { kind, message, files, count } = blocker;
  const seen = { projectId: project.id, key, kind, message, files, count };
  if (old?.key === key) return store.putProblem({ ...old, ...seen, ...left });
  const fresh = !old || old.state === "skipped";
  if (fresh && PASSING.has(kind) && now - Date.parse(blocker.since) < GRACE) return;
  // Another thing than the one skipped is a problem of its own, unless it was skipped too.
  const same = fresh ? null : old;
  const skipped = old?.skipped ?? [];
  const problem: Problem = {
    ...seen,
    since: same?.since ?? new Date(now).toISOString(),
    state: working && same ? "looking" : skipped.includes(key) ? "skipped" : "asking",
    session: same?.session ?? null,
    skipped,
    note: null,
  };
  store.putProblem(problem);
  const row = store.get(project.id);
  if (
    row.setting.onProblem !== "agent" ||
    problem.state !== "asking" ||
    problem.session ||
    PERSONS.has(kind)
  ) {
    return;
  }
  // One is being started already, for a problem that went with the setting meanwhile.
  if (desk.starting.has(project.id)) return store.putProblem({ ...problem, state: "looking" });
  const last = desk.last.get(project.id);
  if (last && (await worksStill(ctx, last))) {
    const still = store.problem(project.id);
    if (still?.state === "asking") {
      store.putProblem({ ...still, state: "looking", session: last });
    }
    return;
  }
  // Answered or started by the person meanwhile.
  if (!current() || store.problem(project.id)?.state !== "asking") return;
  const recent = row.started.filter((at) => now - Date.parse(at) < DAY);
  if (recent.length >= MOST) {
    return store.putProblem({
      ...problem,
      note: `${MOST} sessions looked into this project's sync in a day already, so none was started`,
    });
  }
  store.setStarted(project.id, [...recent, new Date(now).toISOString()]);
  try {
    await look(desk, project, problem);
  } catch (error) {
    store.setStarted(project.id, recent);
    const open = store.problem(project.id);
    const note = `No session could be started: ${(error as Error).message.slice(0, 200)}`;
    if (open) store.putProblem({ ...open, note });
  }
}

// How the dashboard reads the other features (D8): only through their read
// verbs, each output parsed here with a local schema of the fields it uses, so
// a change in a source fails these tests rather than the view. A feature that
// is switched off has no verbs (`ctx.verb` is undefined): its part of a row is
// null, never 0. One that runs but fails is named in `unavailable`.

import { VerbFailure, type VerbContext } from "@dev-hub/core";
import { z } from "zod";
import type { Account, Mark, NowRow, SeriesRow, Source, Sources } from "./contract.ts";
import { SOURCES } from "./contract.ts";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

const SOURCE_VERB: Record<Source, string> = {
  tickets: "tickets.list",
  pulls: "pulls.forProject",
  hiring: "hiring.list",
  schedules: "schedules.list",
  triggers: "triggers.runs",
};

/**
 * Whether a verb runs and the caller may read it: an agent whose tool switches turn a
 * feature's reads off gets no number of it through the dashboard either (`ctx.switchedOff`).
 */
export const readable = (ctx: VerbContext, verb: string) =>
  ctx.verb?.(verb) !== undefined && ctx.switchedOff?.(verb) !== true;

/** The dashboard is sessions' numbers first: an agent with sessions' reads off gets none of it. */
export function mustReadSessions(ctx: VerbContext): void {
  if (!readable(ctx, "sessions.list"))
    throw new VerbFailure(
      "the dashboard reads sessions, and sessions' reads are switched off for this agent",
    );
}

/** Which sources the caller gets: off when the feature doesn't run, or its reads are off for the calling agent. */
export function sourcesOf(ctx: VerbContext): Sources {
  return Object.fromEntries(
    SOURCES.map((s) => [s, readable(ctx, SOURCE_VERB[s]) ? "on" : "off"]),
  ) as Sources;
}

async function call<T extends z.ZodType>(
  ctx: VerbContext,
  verb: string,
  input: unknown,
  schema: T,
): Promise<z.infer<T>> {
  if (!ctx.call) throw new Error("the dashboard needs ctx.call");
  return schema.parse(await ctx.call(verb, input));
}

const Project = z.object({ id: z.string(), name: z.string(), hidden: z.boolean() }).loose();
type Project = z.infer<typeof Project>;

/** The projects asked for: those ids (hidden ones too), or every visible project. */
export async function projectsFor(ctx: VerbContext, ids?: readonly string[]): Promise<Project[]> {
  const { projects } = await call(
    ctx,
    "projects.list",
    { includeHidden: true },
    z.object({ projects: z.array(Project) }),
  );
  if (!ids) return projects.filter((p) => !p.hidden);
  const wanted = new Set(ids);
  return projects.filter((p) => wanted.has(p.id));
}

const Session = z
  .object({
    id: z.string(),
    projectId: z.string(),
    parentId: z.string().nullable(),
    title: z.string(),
    status: z.string(),
    unread: z.boolean().optional(),
    archivedAt: z.string().nullable().optional(),
    createdAt: z.string(),
  })
  .loose();
type Session = z.infer<typeof Session>;
const Sessions = z.object({ sessions: z.array(Session) });

const working = (s: Session) => s.status === "running" || s.status === "starting";

/**
 * Sessions waiting for the person, as Needs you counts them: a waiting session
 * counts once along a subagent's chain (its waiting ancestors don't).
 */
export function needsYouCount(sessions: readonly Session[]): number {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const above = new Set<string>();
  for (const s of sessions) {
    if (s.status !== "waiting") continue;
    let parent = s.parentId ? byId.get(s.parentId) : undefined;
    while (parent && !above.has(parent.id)) {
      above.add(parent.id);
      parent = parent.parentId ? byId.get(parent.parentId) : undefined;
    }
  }
  return sessions.filter((s) => s.status === "waiting" && !above.has(s.id)).length;
}

/** Whether a session's row shows its unread dot: waiting and failed ones show that instead. */
const unread = (s: Session) =>
  s.parentId === null && s.unread === true && s.status !== "waiting" && s.status !== "error";

const Tickets = z.object({
  tickets: z.array(
    z.object({ projectId: z.string(), state: z.string(), createdAt: z.string() }).loose(),
  ),
});
const notRead = (repo: string) => `${repo}'s PRs aren't all read yet`;
const PullsForProject = z.object({
  status: z
    .object({
      repo: z.string().nullable(),
      state: z.string(),
      message: z.string().nullable(),
      checkedAt: z.string().nullable(),
      watched: z.boolean(),
      indexed: z.boolean(),
    })
    .loose(),
  counts: z.object({
    open: z.number(),
    draft: z.number(),
    failing: z.number(),
    checksUnread: z.number(),
  }),
});
const PullsMerged = z.object({
  projects: z.array(
    z.object({
      id: z.string(),
      repo: z.string().nullable(),
      indexed: z.boolean(),
      current: z.boolean(),
      readTo: z.string().nullable(),
      prs: z.array(
        z.object({
          number: z.number(),
          title: z.string(),
          url: z.string(),
          mergedAt: z.string(),
        }),
      ),
    }),
  ),
});
const PullsNeedsYou = z.object({
  projects: z.array(z.object({ id: z.string(), prs: z.array(z.unknown()) }).loose()),
});
const Candidates = z.object({ candidates: z.array(z.object({ id: z.string() }).loose()) });
const Schedule = z
  .object({ id: z.string(), name: z.string(), on: z.boolean(), nextAt: z.string().nullable() })
  .loose();
const Schedules = z.object({ schedules: z.array(Schedule) });

type Part<T> = { value: T | null; failed?: { source: Source; reason: string } };

async function part<T>(ctx: VerbContext, source: Source, read: () => Promise<T>): Promise<Part<T>> {
  if (!readable(ctx, SOURCE_VERB[source])) return { value: null };
  try {
    return { value: await read() };
  } catch (error) {
    return { value: null, failed: { source, reason: errorText(error) } };
  }
}

/** The PRs needing the person per project, read in one pass; null when that can't be read. */
export async function sharedNow(ctx: VerbContext): Promise<ReadonlyMap<string, number> | null> {
  if (!readable(ctx, "pulls.needsYou")) return null;
  try {
    const out = await call(ctx, "pulls.needsYou", {}, PullsNeedsYou);
    return new Map(out.projects.map((p) => [p.id, p.prs.length]));
  } catch {
    return null;
  }
}

/** One project's row now. */
export async function nowRow(
  ctx: VerbContext,
  project: { id: string; name: string; hidden: boolean },
  toReview: ReadonlyMap<string, number> | null,
): Promise<NowRow> {
  const projectId = project.id;
  const { sessions } = await call(ctx, "sessions.list", { projectId, archived: false }, Sessions);
  const top = sessions.filter((s) => s.parentId === null);

  const [tickets, pulls, hiring, schedules] = await Promise.all([
    part(ctx, "tickets", async () => {
      const out = await call(ctx, "tickets.list", { projectId }, Tickets);
      const counts = new Map<string, number>();
      for (const t of out.tickets) counts.set(t.state, (counts.get(t.state) ?? 0) + 1);
      return {
        open: out.tickets.length,
        byState: [...counts]
          .map(([state, count]) => ({ state, count }))
          .sort((a, b) => b.count - a.count || a.state.localeCompare(b.state)),
      };
    }),
    part(ctx, "pulls", async () => {
      const out = await call(ctx, "pulls.forProject", { projectId }, PullsForProject);
      // No GitHub repo: there are no PRs to count, which isn't the same as none open.
      if (out.status.repo === null) return null;
      // Never read in full (gh signed out, the first read under way): a count would be of a part.
      if (!out.status.indexed) throw new Error(out.status.message ?? notRead(out.status.repo));
      return {
        repo: out.status.repo,
        ...out.counts,
        // pulls.needsYou leaves hidden projects out.
        toReview: toReview === null || project.hidden ? null : (toReview.get(projectId) ?? 0),
        checkedAt: out.status.checkedAt,
        current: out.status.watched && out.status.state === "ok",
      };
    }),
    part(ctx, "hiring", async () => {
      const out = await call(ctx, "hiring.list", { projectId, status: "waiting" }, Candidates);
      return { waiting: out.candidates.length };
    }),
    part(ctx, "schedules", async () => {
      const out = await call(ctx, "schedules.list", { projectId }, Schedules);
      const on = out.schedules.filter((s) => s.on);
      const next = on
        .filter((s) => s.nextAt !== null)
        .toSorted((a, b) => a.nextAt!.localeCompare(b.nextAt!))[0];
      return { on: on.length, next: next ? { name: next.name, at: next.nextAt! } : null };
    }),
  ]);

  return {
    id: projectId,
    name: project.name,
    sessions: {
      running: top.filter(working).length,
      subagents: sessions.filter((s) => s.parentId !== null && working(s)).length,
      needsYou: needsYouCount(sessions),
      unread: top.filter(unread).length,
      failed: top.filter((s) => s.status === "error").length,
      open: top.length,
    },
    tickets: tickets.value,
    pulls: pulls.value,
    hiring: hiring.value,
    schedules: schedules.value,
    unavailable: [tickets, pulls, hiring, schedules].flatMap((p) => (p.failed ? [p.failed] : [])),
  };
}

const Window = z
  .object({ utilization: z.number().nullable(), resetsAt: z.string().nullable() })
  .loose();
const Providers = z.object({
  providers: z.array(
    z
      .object({
        id: z.string(),
        name: z.string().optional(),
        default: z.boolean(),
        limits: z
          .object({
            fiveHour: Window.nullable(),
            sevenDay: Window.nullable(),
            scoped: z.array(Window.extend({ label: z.string() })).optional(),
          })
          .loose(),
      })
      .loose(),
  ),
});

/** Each provider's usage windows: account data, about no project. */
export async function accounts(ctx: VerbContext): Promise<Account[]> {
  const { providers } = await call(ctx, "sessions.providers", {}, Providers);
  return providers.map((p) => ({
    id: p.id,
    name: p.name ?? "Claude",
    default: p.default,
    windows: [
      ...(p.limits.fiveHour ? [{ label: "5-hour", ...pick(p.limits.fiveHour) }] : []),
      ...(p.limits.sevenDay ? [{ label: "Weekly", ...pick(p.limits.sevenDay) }] : []),
      ...(p.limits.scoped ?? []).map((w) => ({ label: w.label, ...pick(w) })),
    ],
  }));
}
const pick = (w: z.infer<typeof Window>) => ({ utilization: w.utilization, resetsAt: w.resetsAt });

// ---- History over a range ----

const Activity = z.object({
  recordedSince: z.string(),
  projects: z.array(
    z
      .object({
        id: z.string(),
        spans: z.array(
          z
            .object({
              sessionId: z.string(),
              parentId: z.string().nullable(),
              title: z.string().nullable(),
              status: z.string(),
              from: z.string(),
              to: z.string().nullable(),
            })
            .loose(),
        ),
        cost: z.array(
          z
            .object({ bucket: z.string(), provider: z.string().nullable(), usd: z.number() })
            .loose(),
        ),
      })
      .loose(),
  ),
});
const History = z.object({
  recordedSince: z.string(),
  projects: z.array(
    z
      .object({
        id: z.string(),
        changes: z.array(
          z
            .object({
              ticketId: z.string(),
              key: z.string().nullable(),
              title: z.string().nullable(),
              at: z.string(),
              category: z.string(),
              prevCategory: z.string().nullable(),
            })
            .loose(),
        ),
      })
      .loose(),
  ),
});
const Runs = z.object({
  runs: z.array(z.object({ at: z.string(), outcome: z.string() }).loose()),
});

type Change = z.infer<typeof History>["projects"][number]["changes"][number];

/**
 * The tickets done in these changes (oldest first), each once, at its last move into done from
 * another category: one reopened since isn't done, nor is one made or adopted already done.
 */
function doneIn(changes: readonly Change[]): Change[] {
  const done = new Map<string, Change>();
  for (const c of changes) {
    if (c.category !== "done") done.delete(c.ticketId);
    else if (c.prevCategory !== null && c.prevCategory !== "done") done.set(c.ticketId, c);
  }
  return [...done.values()];
}

/** The most runs schedules and triggers keep and give in one read. */
const SCHEDULE_RUNS = 100;
const TRIGGER_RUNS = 200;

const inRange = (at: string, from: string, to: string) => at >= from && at < to;

/** Every asked project's history in [from, to), one row each. */
export async function seriesRows(
  ctx: VerbContext,
  projects: readonly { id: string; name: string }[],
  from: string,
  to: string,
): Promise<SeriesRow[]> {
  const projectIds = projects.map((p) => p.id);
  const activity = await call(ctx, "sessions.activity", { from, to, projectIds }, Activity);
  const history = await part(ctx, "tickets", () =>
    call(ctx, "tickets.history", { from, to, projectIds }, History),
  );
  const merged = await part(ctx, "pulls", () =>
    call(ctx, "pulls.merged", { from, to, projectIds }, PullsMerged),
  );

  return Promise.all(
    projects.map(async (project) => {
      const projectId = project.id;
      const act = activity.projects.find((p) => p.id === projectId);
      const spans = act?.spans ?? [];
      const { sessions } = await call(ctx, "sessions.list", { projectId }, Sessions);
      const marks: Mark[] = [];
      for (const s of spans) {
        if (s.status === "error" && inRange(s.from, from, to))
          marks.push({
            kind: "failed",
            at: s.from,
            label: s.title ?? "A deleted session",
            ok: false,
            ref: s.title === null ? null : { kind: "session", id: s.sessionId },
          });
      }

      const done = doneIn(history.value?.projects.find((p) => p.id === projectId)?.changes ?? []);
      for (const c of done)
        marks.push({
          kind: "ticket",
          at: c.at,
          label: [c.key, c.title].filter(Boolean).join(" ") || "A deleted ticket",
          ok: true,
          ref: c.key === null ? null : { kind: "ticket", id: c.ticketId },
        });
      const opened = await part(ctx, "tickets", async () => {
        const out = await call(ctx, "tickets.list", { projectId, category: "all" }, Tickets);
        return out.tickets.map((t) => t.createdAt).filter((at) => inRange(at, from, to));
      });

      const repo = merged.value?.projects.find((p) => p.id === projectId);
      const pulls: Part<NonNullable<typeof repo>> = { value: null };
      if (merged.failed) pulls.failed = merged.failed;
      else if (merged.value && !repo)
        pulls.failed = { source: "pulls", reason: "the project's repo isn't read yet" };
      else if (repo && repo.repo !== null) {
        // Not kept up to date, and no telling since when: nothing honest to count.
        if (repo.indexed && (repo.current || repo.readTo !== null)) pulls.value = repo;
        else pulls.failed = { source: "pulls", reason: notRead(repo.repo) };
      }
      for (const pr of pulls.value?.prs ?? [])
        marks.push({
          kind: "pr",
          at: pr.mergedAt,
          label: `#${pr.number} ${pr.title}`,
          ok: true,
          ref: { kind: "pr", id: pr.url },
        });

      // A read that comes back full may have left older runs out: from its oldest on it is whole.
      const cut: string[] = [];
      const noteCut = (list: readonly { at: string }[], limit: number) => {
        const oldest = list.map((run) => run.at).sort()[0];
        if (list.length >= limit && oldest !== undefined && oldest > from) cut.push(oldest);
      };
      const runs = await part(ctx, "schedules", async () => {
        const out = await call(ctx, "schedules.list", { projectId }, Schedules);
        const each = await Promise.all(
          out.schedules.map(async (s) => {
            const r = await call(
              ctx,
              "schedules.runs",
              { projectId, scheduleId: s.id, limit: SCHEDULE_RUNS },
              Runs,
            );
            noteCut(r.runs, SCHEDULE_RUNS);
            return r.runs
              .filter((run) => inRange(run.at, from, to) && run.outcome !== "skipped")
              .map((run): Mark => ({
                kind: "run",
                at: run.at,
                label: s.name,
                ok: run.outcome === "started" || run.outcome === "waiting",
                ref: { kind: "schedule", id: s.id },
              }));
          }),
        );
        return each.flat();
      });
      marks.push(...(runs.value ?? []));
      const triggered = await part(ctx, "triggers", async () => {
        const out = await call(ctx, "triggers.runs", { projectId, limit: TRIGGER_RUNS }, Runs);
        noteCut(out.runs, TRIGGER_RUNS);
        return out.runs
          .filter((run) => inRange(run.at, from, to))
          .map((run): Mark => ({
            kind: "run",
            at: run.at,
            label: typeof run.itemLabel === "string" ? `Trigger: ${run.itemLabel}` : "Trigger",
            ok: run.outcome !== "failed",
            ref: typeof run.triggerId === "string" ? { kind: "trigger", id: run.triggerId } : null,
          }));
      });
      marks.push(...(triggered.value ?? []));

      return {
        id: projectId,
        name: project.name,
        spans,
        sessionsSince: activity.recordedSince,
        cost: act?.cost ?? [],
        sessionsStarted: sessions
          .filter((s) => s.parentId === null && inRange(s.createdAt, from, to))
          .map((s) => s.createdAt),
        ticketsOpened: opened.value,
        ticketsDone: history.value === null ? null : done.map((c) => c.at),
        ticketsSince: history.value?.recordedSince ?? null,
        prsMerged:
          pulls.value?.prs.map((p) => ({
            key: `${pulls.value!.repo}#${p.number}`,
            at: p.mergedAt,
          })) ?? null,
        prsReadTo: pulls.value && !pulls.value.current ? pulls.value.readTo : null,
        marks: marks.toSorted((a, b) => a.at.localeCompare(b.at)),
        runsSince: cut.sort().at(-1) ?? null,
        unavailable: [history, opened, pulls, runs, triggered]
          .flatMap((p) => (p.failed ? [p.failed] : []))
          .filter((f, i, all) => all.findIndex((o) => o.source === f.source) === i),
      };
    }),
  );
}

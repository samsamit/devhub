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
 * Sessions needing the person, as the sidebar's count reads them: a waiting
 * session counts once along a subagent's chain (its waiting ancestors don't),
 * and a top-level session with an unread finished turn counts too.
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
  let n = 0;
  for (const s of sessions) {
    if (s.status === "waiting" && !above.has(s.id)) n++;
    else if (
      s.parentId === null &&
      !s.archivedAt &&
      s.unread === true &&
      s.status !== "waiting" &&
      s.status !== "error"
    )
      n++;
  }
  return n;
}

const Tickets = z.object({
  tickets: z.array(
    z.object({ projectId: z.string(), state: z.string(), createdAt: z.string() }).loose(),
  ),
});
const Pr = z
  .object({
    repo: z.string(),
    number: z.number(),
    title: z.string(),
    url: z.string(),
    state: z.string(),
    mergedAt: z.string().nullable(),
    checks: z.object({ state: z.string() }).loose().nullable(),
  })
  .loose();
const PullsForProject = z.object({
  status: z.object({ state: z.string(), checkedAt: z.string().nullable() }).loose(),
  prs: z.array(Pr),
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

/** What waits now, per project, read in one pass: the PRs needing the person. */
export async function sharedNow(ctx: VerbContext): Promise<Map<string, number>> {
  const toReview = new Map<string, number>();
  if (!readable(ctx, "pulls.needsYou")) return toReview;
  try {
    const out = await call(ctx, "pulls.needsYou", {}, PullsNeedsYou);
    for (const p of out.projects) toReview.set(p.id, p.prs.length);
  } catch {
    // pulls.forProject below names the failure on the row.
  }
  return toReview;
}

/** One project's row now. */
export async function nowRow(
  ctx: VerbContext,
  project: { id: string; name: string },
  toReview: ReadonlyMap<string, number>,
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
      const open = out.prs.filter((p) => p.state === "open" || p.state === "draft");
      return {
        open: open.length,
        draft: open.filter((p) => p.state === "draft").length,
        failing: open.filter((p) => p.checks?.state === "failing").length,
        toReview: toReview.get(projectId) ?? 0,
        checkedAt: out.status.checkedAt,
        watched: out.status.state === "ok",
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

const inRange = (at: string, from: string, to: string) => at >= from && at < to;

/** Every asked project's history in [from, to), one row each. */
export async function seriesRows(
  ctx: VerbContext,
  projects: readonly { id: string; name: string }[],
  from: string,
  to: string,
): Promise<SeriesRow[]> {
  const projectIds = projects.map((p) => p.id);
  const activity = readable(ctx, "sessions.activity")
    ? await call(ctx, "sessions.activity", { from, to, projectIds }, Activity)
    : { projects: [] };
  const history = await part(ctx, "tickets", () =>
    ctx.verb?.("tickets.history")
      ? call(ctx, "tickets.history", { from, to, projectIds }, History)
      : Promise.resolve({ projects: [] }),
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

      const changes = history.value?.projects.find((p) => p.id === projectId)?.changes ?? [];
      // Moved into done from another category; a ticket made or adopted already done isn't work done here.
      const done = changes.filter(
        (c) => c.category === "done" && c.prevCategory !== null && c.prevCategory !== "done",
      );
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

      const pulls = await part(ctx, "pulls", async () => {
        const out = await call(
          ctx,
          "pulls.forProject",
          { projectId, open: false },
          PullsForProject,
        );
        return out.prs.filter((p) => p.mergedAt !== null && inRange(p.mergedAt, from, to));
      });
      for (const pr of pulls.value ?? [])
        marks.push({
          kind: "pr",
          at: pr.mergedAt!,
          label: `#${pr.number} ${pr.title}`,
          ok: true,
          ref: { kind: "pr", id: pr.url },
        });

      const runs = await part(ctx, "schedules", async () => {
        const out = await call(ctx, "schedules.list", { projectId }, Schedules);
        const each = await Promise.all(
          out.schedules.map(async (s) => {
            const r = await call(
              ctx,
              "schedules.runs",
              { projectId, scheduleId: s.id, limit: 100 },
              Runs,
            );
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
        const out = await call(ctx, "triggers.runs", { projectId, limit: 200 }, Runs);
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
        cost: act?.cost ?? [],
        sessionsStarted: sessions
          .filter((s) => s.parentId === null && inRange(s.createdAt, from, to))
          .map((s) => s.createdAt),
        ticketsOpened: opened.value,
        ticketsDone: history.value === null ? null : done.map((c) => c.at),
        prsMerged:
          pulls.value?.map((p) => ({ key: `${p.repo}#${p.number}`, at: p.mergedAt! })) ?? null,
        marks: marks.toSorted((a, b) => a.at.localeCompare(b.at)),
        unavailable: [history, opened, pulls, runs, triggered]
          .flatMap((p) => (p.failed ? [p.failed] : []))
          .filter((f, i, all) => all.findIndex((o) => o.source === f.source) === i),
      };
    }),
  );
}

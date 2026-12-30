// Stand-ins for the features the dashboard reads, as verbs with the names and
// output shapes the real ones have. Each test picks which features "run".

import {
  createEventBus,
  createRegistry,
  createVerbContext,
  defineFeature,
  defineVerb,
  openDatabase,
  type Clock,
  type Feature,
  type HubEvent,
} from "@dev-hub/core";
import { z } from "zod";
import { createDashboardFeature } from "./manifest.ts";

export type World = {
  projects: { id: string; name: string; hidden?: boolean }[];
  sessions: {
    id: string;
    projectId: string;
    parentId?: string | null;
    status: string;
    unread?: boolean;
    title?: string;
    createdAt?: string;
  }[];
  tickets?: { projectId: string; state: string; createdAt?: string; category?: "open" | "done" }[];
  prs?: Record<
    string,
    { number: number; state: string; failing?: boolean; mergedAt?: string | null }[]
  >;
  toReview?: Record<string, number>;
  pullsFails?: string;
  candidates?: Record<string, number>;
  schedules?: { projectId: string; id: string; name: string; on: boolean; nextAt: string | null }[];
  runs?: Record<string, { at: string; outcome: string }[]>;
  activity?: {
    id: string;
    spans: {
      sessionId: string;
      parentId: string | null;
      title: string | null;
      status: string;
      from: string;
      to: string | null;
    }[];
    cost: { bucket: string; provider: string | null; usd: number }[];
  }[];
  history?: {
    id: string;
    changes: {
      ticketId: string;
      key: string | null;
      title: string | null;
      at: string;
      state: string;
      category: string;
      prevState: string | null;
      prevCategory: string | null;
    }[];
  }[];
};

const any = z.any();
const verb = (name: string, run: (input: any) => unknown) =>
  defineVerb({
    name,
    risk: "read",
    scope: "free",
    description: `A stand-in for ${name}.`,
    input: any,
    output: any,
    run: async (input) => run(input),
  });

export function fakeFeatures(world: World, on: readonly string[]): Feature[] {
  const all: Record<string, Feature> = {
    projects: defineFeature({
      name: "projects",
      description: "Stand-in.",
      verbs: [
        verb("projects.list", ({ includeHidden }) => ({
          projects: world.projects
            .map((p) => ({ hidden: false, ...p }))
            .filter((p) => includeHidden || !p.hidden),
        })),
      ],
    }),
    sessions: defineFeature({
      name: "sessions",
      description: "Stand-in.",
      verbs: [
        verb("sessions.list", ({ projectId }) => ({
          sessions: world.sessions
            .filter((s) => s.projectId === projectId)
            .map((s) => ({
              parentId: null,
              title: s.id,
              createdAt: "2026-12-20T10:00:00.000Z",
              archivedAt: null,
              ...s,
            })),
        })),
        verb("sessions.providers", () => ({
          providers: [
            {
              id: "p1",
              name: "Main",
              default: true,
              limits: {
                fiveHour: { utilization: 62, resetsAt: "2026-12-21T16:00:00.000Z" },
                sevenDay: null,
                scoped: [],
              },
            },
          ],
        })),
        verb("sessions.activity", ({ projectIds }) => ({
          projects: (world.activity ?? []).filter((p) => !projectIds || projectIds.includes(p.id)),
        })),
      ],
    }),
    tickets: defineFeature({
      name: "tickets",
      description: "Stand-in.",
      verbs: [
        verb("tickets.list", ({ projectId, category }) => ({
          tickets: (world.tickets ?? [])
            .filter((t) => t.projectId === projectId)
            .filter((t) => category === "all" || (t.category ?? "open") === "open")
            .map((t) => ({ createdAt: "2026-12-20T09:00:00.000Z", ...t })),
        })),
        verb("tickets.history", ({ projectIds }) => ({
          projects: (world.history ?? []).filter((p) => !projectIds || projectIds.includes(p.id)),
        })),
      ],
    }),
    pulls: defineFeature({
      name: "pulls",
      description: "Stand-in.",
      verbs: [
        verb("pulls.forProject", ({ projectId, open }) => {
          if (world.pullsFails) throw new Error(world.pullsFails);
          const prs = (world.prs?.[projectId] ?? [])
            .filter((p) => open === false || p.state === "open" || p.state === "draft")
            .map((p) => ({
              repo: "acme/web",
              title: `PR ${p.number}`,
              url: `https://example.test/acme/web/pull/${p.number}`,
              mergedAt: null,
              checks: { state: p.failing ? "failing" : "passing" },
              ...p,
            }));
          return { status: { state: "ok", checkedAt: "2026-12-21T10:00:00.000Z" }, prs };
        }),
        verb("pulls.needsYou", () => ({
          projects: Object.entries(world.toReview ?? {}).map(([id, n]) => ({
            id,
            prs: Array.from({ length: n }, () => ({})),
          })),
        })),
      ],
    }),
    hiring: defineFeature({
      name: "hiring",
      description: "Stand-in.",
      verbs: [
        verb("hiring.list", ({ projectId }) => ({
          candidates: Array.from({ length: world.candidates?.[projectId] ?? 0 }, (_, i) => ({
            id: `c${i}`,
          })),
        })),
      ],
    }),
    schedules: defineFeature({
      name: "schedules",
      description: "Stand-in.",
      verbs: [
        verb("schedules.list", ({ projectId }) => ({
          schedules: (world.schedules ?? []).filter((s) => s.projectId === projectId),
        })),
        verb("schedules.runs", ({ scheduleId }) => ({ runs: world.runs?.[scheduleId] ?? [] })),
      ],
    }),
  };
  return on.map((name) => {
    const feature = all[name];
    if (!feature) throw new Error(`no stand-in for ${name}`);
    return feature;
  });
}

/** A clock whose timers run when the test moves time on. */
export function manualClock(start = Date.parse("2026-12-21T12:00:00.000Z")) {
  let now = start;
  let timers: { at: number; run: () => void; id: number }[] = [];
  let next = 0;
  const clock: Clock = {
    now: () => now,
    setTimer: (run, ms) => {
      const id = next++;
      timers.push({ at: now + ms, run, id });
      return id;
    },
    clearTimer: (id) => {
      timers = timers.filter((t) => t.id !== id);
    },
  };
  return {
    clock,
    advance(ms: number) {
      now += ms;
      const due = timers.filter((t) => t.at <= now);
      timers = timers.filter((t) => t.at > now);
      for (const t of due) t.run();
    },
  };
}

export async function hub(world: World, on: readonly string[], clock?: Clock) {
  const dashboard = createDashboardFeature({ clock });
  const features = [...fakeFeatures(world, on), dashboard];
  const registry = createRegistry(features);
  const db = openDatabase(":memory:");
  const bus = createEventBus();
  const events: HubEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const ctx = createVerbContext({ registry, db, bus });
  await dashboard.start?.(ctx);
  const call = <T>(name: string, input: unknown) => ctx.call!(name, input) as Promise<T>;
  return {
    ctx,
    call,
    events,
    dashboard,
    emitted: (type: string) => events.filter((e) => e.type === type),
  };
}

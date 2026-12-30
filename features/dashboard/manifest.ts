// The dashboard (T-116): an at-a-glance view of how dev-hub's projects stand
// and what happened over a range, read from the other features through their
// verbs. It owns no tables: the history it shows is recorded by the features
// that own it (sessions.activity, tickets.history).

import { defineFeature, systemClock, type Clock } from "@dev-hub/core";
import { createLive } from "./live.ts";
import { nowVerb } from "./verbs/now.ts";
import { seriesVerb } from "./verbs/series.ts";

/** Events that may change a row or the accounts; the rest of the bus is ignored. */
export const HEARD = [
  "projects.added",
  "projects.updated",
  "projects.removed",
  "sessions.upserted",
  "sessions.removed",
  "sessions.account",
  "sessions.providerUpserted",
  "sessions.providerRemoved",
  "tickets.upserted",
  "tickets.removed",
  "tickets.restructured",
  "pulls.pr",
  "pulls.repo",
  "pulls.needsYou",
  "hiring.upserted",
  "schedules.upserted",
  "schedules.removed",
  "hub.features",
] as const;

export function createDashboardFeature(options: { clock?: Clock } = {}) {
  const live = createLive(options.clock ?? systemClock);
  const heard = (event: { type: string; [key: string]: unknown }) => live.heard(event);
  return defineFeature({
    name: "dashboard",
    summary: "How your projects stand at a glance: agents at work, cost, PRs, tickets, a timeline.",
    description:
      "A view of how dev-hub's projects stand now and what happened over a range (today, 7 or " +
      "30 days, or dates of the person's choosing), for all projects, several or one: agents " +
      "at work and failed, what waits for the person, estimated cost, PRs merged and failing, " +
      "tickets opened and done, and a timeline of agents at work with what happened. It reads " +
      "the other features through their verbs and shows only what the features that run can " +
      "give. dashboard.now answers how things stand now; dashboard.series what happened over " +
      "a range; both answer per project, never with totals across projects. The person opens " +
      "it from the sidebar, the command palette or a project's menu; an agent can show it with " +
      'hub.openView { kind: "dashboard", params: { projects: "all" or ids joined by commas, ' +
      'range: "today" | "7d" | "30d" } }.',
    requires: ["projects", "sessions"],
    verbs: [nowVerb(live), seriesVerb],
    start: (ctx) => live.start(ctx),
    stop: () => live.stop(),
    on: Object.fromEntries(HEARD.map((type) => [type, heard])),
  });
}

export default createDashboardFeature();

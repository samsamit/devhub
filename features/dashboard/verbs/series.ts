import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { SeriesRow, Sources } from "../contract.ts";
import { MAX_RANGE_DAYS, MAX_RANGE_MS, totals } from "../aggregate.ts";
import { mustReadSessions, projectsFor, seriesRows, sourcesOf } from "../sources.ts";

export const seriesVerb = defineVerb({
  name: "dashboard.series",
  risk: "read",
  scope: { lists: "projects" },
  description:
    "What happened in dev-hub's projects over a time range, one row per project: session " +
    "status spans (agents at work over time), estimated cost per 15 minutes, sessions " +
    "started, tickets opened and done, PRs merged, and marks for a timeline (PR merged, " +
    "ticket done, session failed, schedule or trigger ran). A part whose feature is off, or " +
    "whose reads your tool switches turn off, is null. Session spans and cost exist only from when dev-hub began recording them, and " +
    "sessions run outside dev-hub aren't in them; PRs merged come from the 50 newest PRs pulls " +
    "keeps per repo. Rows only, never a total across projects. Ranges up to 62 days. Agents " +
    "get back each project's totals (peak agents at once, agent hours, estimated cost, " +
    "sessions started, tickets opened and done, PRs merged, failed sessions), not the spans " +
    "and marks. Reads only.",
  input: z.object({
    from: z
      .string()
      .datetime({ offset: true })
      .describe("Start of the range (ISO 8601), included."),
    to: z.string().datetime({ offset: true }).describe("End of the range (ISO 8601), left out."),
    projectIds: z
      .array(z.string())
      .optional()
      .describe(
        "Only these projects (ids from projects.list), hidden ones too; omit for every visible project.",
      ),
  }),
  output: z.object({
    projects: z.array(SeriesRow).describe("One row per project, in the order projects.list gives."),
    sources: Sources,
    from: z.string().describe("The range's start, as ISO 8601 in UTC."),
    to: z.string().describe("The range's end, as ISO 8601 in UTC."),
  }),
  agentReply: (out) => ({
    from: out.from,
    to: out.to,
    sources: out.sources,
    projects: out.projects.map((row) => {
      const t = totals([row], Date.parse(out.from), Date.parse(out.to), Date.now());
      return {
        id: row.id,
        name: row.name,
        peakAgents: t.peak?.count ?? 0,
        agentHours: Math.round(t.agentHours * 10) / 10,
        costUsd: Math.round(t.costUsd * 100) / 100,
        sessionsStarted: t.sessionsStarted,
        ticketsOpened: t.ticketsOpened,
        ticketsDone: t.ticketsDone,
        prsMerged: t.prsMerged,
        failed: t.failed,
        unavailable: row.unavailable,
      };
    }),
  }),
  run: async ({ from, to, projectIds }, ctx) => {
    mustReadSessions(ctx);
    const start = new Date(from);
    const end = new Date(to);
    if (!(start < end)) throw new VerbFailure("from must be before to");
    if (end.getTime() - start.getTime() > MAX_RANGE_MS)
      throw new VerbFailure(`a range is at most ${MAX_RANGE_DAYS} days`);
    const iso = { from: start.toISOString(), to: end.toISOString() };
    const projects = await projectsFor(ctx, projectIds);
    return {
      projects: await seriesRows(ctx, projects, iso.from, iso.to),
      sources: sourcesOf(ctx),
      ...iso,
    };
  },
});

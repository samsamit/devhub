import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { SeriesRow, Sources } from "../contract.ts";
import { covered, MAX_RANGE_DAYS, MAX_RANGE_MS, totals } from "../aggregate.ts";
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
    "whose reads your tool switches turn off, is null. Agents at work, agent hours, cost, " +
    "failures and tickets done exist only from when dev-hub began recording them: the row's " +
    "sessionsSince and ticketsSince say since when, and nothing before that means not recorded, " +
    "not none. A turn's cost is added when it ends. Sessions run outside dev-hub aren't in it, " +
    "and the lead's own session counts under its hidden project, in no other project's row (a " +
    "room's lead and members count in the room's project). ticketsOpened are tickets added to " +
    "dev-hub, by a tracker's sync too. PRs merged are by GitHub's merge time; null when the " +
    "project has no GitHub repo, and prsReadTo is set when merges after it may be missing. Run marks " +
    "are the newest 100 runs of each schedule and 200 of a project's triggers (runsSince). Rows " +
    "only, never a total across projects. Ranges up to 62 days. Agents get back each project's " +
    "totals (peak agents at once, agent hours, estimated cost, sessions started, tickets opened " +
    "and done, PRs merged, failed sessions; null for what wasn't recorded at all in the range, " +
    "and counted from sessionsSince or ticketsSince when that falls inside it), not the spans and " +
    "marks. Reads only.",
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
  agentReply: (out) => {
    const from = Date.parse(out.from);
    const to = Date.parse(out.to);
    const now = Date.now();
    return {
      from: out.from,
      to: out.to,
      sources: out.sources,
      projects: out.projects.map((row) => {
        const t = totals([row], from, to, now);
        // Not recorded at all in the range: null, since 0 would say nothing happened.
        const recorded = covered(from, Math.min(to, now), t.sessionsSince) !== "none";
        const ticketsRecorded = covered(from, Math.min(to, now), t.ticketsSince) !== "none";
        return {
          id: row.id,
          name: row.name,
          sessionsSince: row.sessionsSince,
          peakAgents: recorded ? (t.peak?.count ?? 0) : null,
          agentHours: recorded ? Math.round(t.agentHours * 10) / 10 : null,
          costUsd: recorded ? Math.round(t.costUsd * 100) / 100 : null,
          failed: recorded ? t.failed : null,
          sessionsStarted: t.sessionsStarted,
          ticketsOpened: t.ticketsOpened,
          ticketsSince: row.ticketsSince,
          ticketsDone: ticketsRecorded ? t.ticketsDone : null,
          prsMerged: t.prsMerged,
          prsReadTo: row.prsReadTo,
          unavailable: row.unavailable,
        };
      }),
    };
  },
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

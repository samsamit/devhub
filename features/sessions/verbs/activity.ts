import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { activitySince, readActivity } from "../activity.ts";

const Iso = z.string().refine((s) => !Number.isNaN(Date.parse(s)), "Not a date and time.");
const iso = (s: string) => new Date(s).toISOString();

export const activity = defineVerb({
  name: "sessions.activity",
  scope: { lists: "projects" },
  risk: "read",
  description:
    "What the sessions did over a time range, per project: the spans each session spent in a " +
    "status (running, waiting for the person, error, idle, stopped, starting), which shows how " +
    "many agents worked at once and when, and the estimated cost per 15-minute bucket and " +
    "provider, added when a turn ends. Feeds the dashboard's charts. Limits: history exists only " +
    "from `recordedSince` (when this dev-hub began recording; kept 60 days), so nothing before it " +
    "means not recorded, not no work; sessions run outside dev-hub are not in it; a session " +
    "deleted from dev-hub keeps its history (its title is then null); costs are Claude " +
    "Code's estimates at list price (a subscription shows proportions, not a bill), counted " +
    "once per root session, a subagent's inside its session's. Spans are whole, not clipped " +
    "to the range. Reads only. Agents get back each project's span count per status, its " +
    "sessions and its estimated cost in all, not the spans (dashboard.series has totals).",
  input: z.object({
    from: Iso.describe("Start of the range, an ISO 8601 time (inclusive)."),
    to: Iso.describe("End of the range, an ISO 8601 time (exclusive)."),
    projectIds: z
      .array(z.string())
      .optional()
      .describe(
        "Only these projects (projects.list ids); left out: every project with history in the range.",
      ),
  }),
  output: z.object({
    recordedSince: z
      .string()
      .describe("Since when the history is whole, ISO 8601; before it nothing is recorded."),
    projects: z
      .array(
        z.object({
          id: z.string().describe("The project's id."),
          spans: z
            .array(
              z.object({
                sessionId: z.string().describe("The session (or subsession) the span belongs to."),
                parentId: z
                  .string()
                  .nullable()
                  .describe("Its parent session when it is a subsession, else null."),
                title: z
                  .string()
                  .nullable()
                  .describe("The session's title now; null when it was deleted."),
                status: z
                  .string()
                  .describe("starting, running, waiting (for the person), idle, stopped or error."),
                from: z.string().describe("When the session entered the status, ISO 8601 (UTC)."),
                to: z
                  .string()
                  .nullable()
                  .describe("When it left it, ISO 8601; null while it is still in it."),
              }),
            )
            .describe("Spans overlapping the range, oldest first. Not clipped to it."),
          cost: z
            .array(
              z.object({
                bucket: z
                  .string()
                  .describe("Start of the 15-minute UTC bucket, ISO 8601, inside the range."),
                provider: z
                  .string()
                  .nullable()
                  .describe("The provider id the sessions ran on; null when unknown."),
                usd: z.number().describe("Estimated cost in USD added in that bucket."),
              }),
            )
            .describe("Estimated cost per bucket and provider, oldest first."),
        }),
      )
      .describe("Projects with spans or cost in the range."),
  }),
  agentReply: (output) => ({
    recordedSince: output.recordedSince,
    projects: output.projects.map((p) => {
      const statuses: Record<string, number> = {};
      for (const span of p.spans) statuses[span.status] = (statuses[span.status] ?? 0) + 1;
      return {
        id: p.id,
        sessions: new Set(p.spans.map((span) => span.sessionId)).size,
        spansPerStatus: statuses,
        costUsd: Math.round(p.cost.reduce((n, c) => n + c.usd, 0) * 100) / 100,
      };
    }),
  }),
  run: async ({ from, to, projectIds }, ctx) => ({
    recordedSince: activitySince(ctx.db),
    projects: readActivity(ctx.db, iso(from), iso(to), projectIds),
  }),
});

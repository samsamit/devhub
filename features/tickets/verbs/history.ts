import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { historySince, readHistory } from "../history.ts";

const Iso = z.string().refine((s) => !Number.isNaN(Date.parse(s)), "Not a date and time.");
const iso = (s: string) => new Date(s).toISOString();

/** How many of a project's latest changes an agent gets back; the rest are counted. */
const AGENT_CHANGES = 30;

export const history = defineVerb({
  name: "tickets.history",
  scope: { lists: "projects" },
  risk: "read",
  description:
    "Every change of a ticket's state in a time range, per project, oldest first: a ticket " +
    "made (no previous state), moved by the person, an agent or a trigger, or changed in its " +
    "source (a tracker). Each change carries the state and its category (open or done) as " +
    "they were then, so tickets opened and closed over time can be counted even after the " +
    "project's states were renamed. Feeds the dashboard's charts. Limits: only from " +
    "`recordedSince` (when this dev-hub began recording; kept 60 days), so nothing before it " +
    "means not recorded, not no change; a ticket deleted since has a null key and title. " +
    "Reads only. Agents get back each project's number of changes and its latest " +
    `${AGENT_CHANGES} changes.`,
  input: z.object({
    from: Iso.describe("Start of the range, an ISO 8601 time (inclusive)."),
    to: Iso.describe("End of the range, an ISO 8601 time (exclusive)."),
    projectIds: z
      .array(z.string())
      .optional()
      .describe(
        "Only these projects (projects.list ids); left out: every project with changes in the range.",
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
          changes: z
            .array(
              z.object({
                ticketId: z.string().describe("The ticket's id."),
                key: z
                  .string()
                  .nullable()
                  .describe("The ticket's key now (T-12, or its source's); null when deleted."),
                title: z.string().nullable().describe("Its title now; null when deleted."),
                at: z.string().describe("When the state changed, ISO 8601 (UTC)."),
                state: z.string().describe("The state it moved to."),
                category: z.string().describe("That state's category then: open or done."),
                prevState: z
                  .string()
                  .nullable()
                  .describe("The state it left; null for a new ticket."),
                prevCategory: z
                  .string()
                  .nullable()
                  .describe("The left state's category then; null for a new ticket."),
              }),
            )
            .describe("The state changes in the range, oldest first."),
        }),
      )
      .describe("Projects with state changes in the range."),
  }),
  agentReply: (output) => ({
    recordedSince: output.recordedSince,
    projects: output.projects.map((p) => ({
      id: p.id,
      count: p.changes.length,
      latest: p.changes.slice(-AGENT_CHANGES),
    })),
  }),
  run: async ({ from, to, projectIds }, ctx) => ({
    recordedSince: historySince(ctx.db),
    projects: readHistory(ctx.db, iso(from), iso(to), projectIds),
  }),
});

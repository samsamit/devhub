import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { Account, NowRow, Sources } from "../contract.ts";
import type { Live } from "../live.ts";
import { mustReadSessions, nowRow, projectsFor, sharedNow, sourcesOf } from "../sources.ts";

export const nowVerb = (live: Live) =>
  defineVerb({
    name: "dashboard.now",
    risk: "read",
    scope: { lists: "projects" },
    description:
      "How dev-hub's projects stand right now, one row per project: sessions working, " +
      "subagents, sessions waiting for the person, unread and failed ones; and, from the features that run, " +
      "open tickets by state, open PRs (drafts, checks failing among those read, PRs needing the " +
      "person; null for a project with no GitHub repo), " +
      "candidates waiting and the next schedule due. A part whose feature is switched off is " +
      "null (sources says which run), never 0, and so is one whose reads your tool switches " +
      "turn off; one that failed is named in the row's " +
      "unavailable. The lead's own session counts under its hidden project, not in the project it " +
      "works on. Also every provider's usage windows (account data, about no project). " +
      "Rows only, never a total across projects: add them up for the projects you can see. " +
      "Omit projectIds for every visible project. The event dashboard.changed carries a row " +
      "whenever it changes. Use it to answer how things stand now; dashboard.series answers " +
      "what happened over a range. Agents get back the same rows. Reads only.",
    input: z.object({
      projectIds: z
        .array(z.string())
        .optional()
        .describe(
          "Only these projects (ids from projects.list), hidden ones too; omit for every visible project.",
        ),
    }),
    output: z.object({
      projects: z.array(NowRow).describe("One row per project, in the order projects.list gives."),
      sources: Sources,
      accounts: z.array(Account).describe("Every provider's usage windows."),
      at: z.string().describe("When this was read (ISO 8601)."),
    }),
    run: async ({ projectIds }, ctx) => {
      mustReadSessions(ctx);
      const projects = await projectsFor(ctx, projectIds);
      const toReview = await sharedNow(ctx);
      const rows = await Promise.all(projects.map((p) => nowRow(ctx, p, toReview)));
      // Rows narrowed to an agent's switches aren't what the live rows send the browser.
      if (!ctx.switchedOff) live.keep(rows);
      return {
        projects: rows,
        sources: sourcesOf(ctx),
        accounts: await live.refreshAccounts(ctx),
        at: new Date().toISOString(),
      };
    },
  });

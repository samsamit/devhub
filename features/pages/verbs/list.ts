import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { PageSummary, projectId, summaryOf } from "../contract.ts";
import { ticketOf } from "../pages.ts";
import { pagesStore } from "../store.ts";

export const list = defineVerb({
  name: "pages.list",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "A project's pages, the latest change first, without their HTML (pages.get reads one): " +
    "title, revision, linked ticket, who wrote and changed it and when. With ticketId, only " +
    "that ticket's pages. Reads only.",
  input: z.object({
    projectId,
    ticketId: z
      .string()
      .min(1)
      .optional()
      .describe("Only the pages linked to this ticket: its id or key (T-12)."),
  }),
  output: z.object({ pages: z.array(PageSummary).describe("The pages, the latest change first.") }),
  run: async ({ projectId, ticketId }, ctx) => {
    const ticket =
      ticketId === undefined ? undefined : (await ticketOf(ctx, projectId, ticketId)).id;
    return { pages: pagesStore(ctx.db).list(projectId, ticket).map(summaryOf) };
  },
});

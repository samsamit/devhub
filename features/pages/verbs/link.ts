import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { Page, pageId, projectId } from "../contract.ts";
import { pageIn, saveRevision, ticketOf, type Deps } from "../pages.ts";

export const linkVerb = (deps: Deps) =>
  defineVerb({
    name: "pages.link",
    scope: { project: "projectId" },
    risk: "write",
    description:
      "Links a page to a ticket of its project (its id or key), or unlinks it with null; a " +
      "page has at most one ticket, and the ticket's page lists its pages. Needs the tickets " +
      "feature. Adds one to the revision and emits pages.saved. Agents get back { id, revision, ticket }; the UI and the CLI get the page.",
    input: z.object({
      projectId,
      id: pageId,
      ticketId: z
        .string()
        .min(1)
        .nullable()
        .describe("The ticket: its id or key (T-12); null unlinks the page."),
    }),
    output: z.object({ page: Page }),
    agentReply: ({ page }) => ({
      id: page.id,
      revision: page.revision,
      ticket: page.ticket?.key ?? null,
    }),
    run: async ({ projectId, id, ticketId }, ctx) => {
      pageIn(ctx, projectId, id);
      const ticket = ticketId === null ? null : await ticketOf(ctx, projectId, ticketId);
      // Read again: the page may have changed while the ticket was looked up.
      return { page: saveRevision(ctx, deps, pageIn(ctx, projectId, id), { ticket }) };
    },
  });

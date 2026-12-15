// A project's enrichments (docs/specs/enrichment.md): a Custom command the
// person set, asked about each open ticket, its values in the fields the
// person named. Adding, changing and removing one are the user's alone
// (`agents: false`), as setting the command is: no agent can point a command's
// output at a field. Listing, a ticket's answers and Refresh are open to agents.

import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { EnrichedStatus, Enrichment } from "../contract.ts";
import type { Enricher } from "../engine/enrich.ts";
import { connectionId } from "./connections.ts";
import { projectId } from "./links.ts";

const ticketId = z
  .string()
  .min(1)
  .describe("The ticket: its id or key (T-12, or its source's key such as ENG-123).");

export const addEnrichment = (enricher: Enricher) =>
  defineVerb({
    name: "connectors.enrich",
    scope: { project: "projectId" },
    risk: "write",
    agents: false,
    description:
      "The user's alone: makes or changes the project's enrichment from a Custom connection " +
      "whose command fills fields (connectors.connections lists its values as `enriches`): " +
      "which of the command's values goes into which of the project's fields. The command is " +
      "asked about every open ticket at once and then at the connection's interval, and about " +
      "one ticket when its state changes or one of its sessions ends; the fields it fills are " +
      "read-only to everyone else. A field it no longer fills becomes an ordinary one, its " +
      "value kept. Emits connectors.enrichments. Returns the enrichment.",
    input: z.object({
      projectId,
      connectionId,
      fields: z
        .record(
          z.string(),
          z
            .string()
            .regex(/^[a-z][a-z0-9_]*$/)
            .nullable(),
        )
        .describe("The command's value names → the project's field each goes into; null: unused."),
    }),
    output: z.object({ enrichment: Enrichment.describe("The enrichment as stored.") }),
    run: async (input, ctx) => ({
      enrichment: await enricher.add(ctx, input.projectId, input.connectionId, input.fields),
    }),
  });

export const removeEnrichment = (enricher: Enricher) =>
  defineVerb({
    name: "connectors.unenrich",
    scope: { project: "projectId" },
    risk: "write",
    agents: false,
    description:
      "The user's alone: removes the project's enrichment from a connection. Its fields " +
      "become ordinary ones, their values kept; the command isn't asked again. Emits " +
      "connectors.enrichments.",
    input: z.object({ projectId, connectionId }),
    output: z.object({ removed: z.boolean().describe("Whether the project had it.") }),
    run: async (input, ctx) => ({
      removed: await enricher.remove(ctx, input.projectId, input.connectionId),
    }),
  });

export const enrichments = (enricher: Enricher) =>
  defineVerb({
    name: "connectors.enrichments",
    scope: { project: "projectId" },
    risk: "read",
    description:
      "A project's enrichments: each connection whose command fills some of its tickets' " +
      "fields, which value goes where, when its last round ended, how many tickets it " +
      "answered for and how many failed, and why it stopped when it did. Reads only.",
    input: z.object({ projectId }),
    output: z.object({ enrichments: z.array(Enrichment).describe("In the order they were made.") }),
    run: async (input, ctx) => ({ enrichments: enricher.items(ctx, input.projectId) }),
  });

export const enriched = (enricher: Enricher) =>
  defineVerb({
    name: "connectors.enriched",
    scope: { project: "projectId" },
    risk: "read",
    description:
      "Tickets' enrichment answers: per ticket, and per enrichment of its project, when its " +
      "command last answered for the ticket and why that failed, if it did. One ticket's " +
      "with ticketId, else every ticket's of the project that has an answer. Reads only.",
    input: z.object({ projectId, ticketId: ticketId.optional() }),
    output: z.object({
      tickets: z
        .array(
          z.object({
            ticketId: z.string().describe("The ticket's id."),
            statuses: z.array(EnrichedStatus).describe("One per enrichment."),
          }),
        )
        .describe("One per ticket."),
    }),
    run: async (input, ctx) => {
      if (input.ticketId === undefined) return { tickets: enricher.answered(ctx, input.projectId) };
      const { ticket } = (await ctx.call!("tickets.get", input)) as { ticket: { id: string } };
      return {
        tickets: [
          { ticketId: ticket.id, statuses: enricher.statusesOf(ctx, input.projectId, ticket.id) },
        ],
      };
    },
  });

export const refreshTicket = (enricher: Enricher) =>
  defineVerb({
    name: "connectors.refreshTicket",
    scope: { project: "projectId" },
    risk: "write",
    description:
      "Asks every enrichment of the ticket's project about the ticket now, instead of at the " +
      "next round, and waits for the answers: the fields they fill change as tickets.upserted. " +
      "A failure is in the returned statuses, not thrown. Returns the ticket's statuses.",
    input: z.object({ projectId, ticketId }),
    output: z.object({ statuses: z.array(EnrichedStatus).describe("One per enrichment.") }),
    run: async (input, ctx) => ({
      statuses: await enricher.refresh(ctx, input.projectId, input.ticketId),
    }),
  });

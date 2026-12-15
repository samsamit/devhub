import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { roomBrief } from "../block.ts";
import { LinkInfo, Ticket } from "../contract.ts";
import { briefOf, projectId, projectStore, ticketIn, ticketRef } from "../tickets.ts";

export const get = defineVerb({
  name: "tickets.get",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "One ticket by id or key (T-12, or its source's key such as ENG-123): its title, state, field values, comment count and " +
    "linked sessions and rooms, plus `brief`, the text a room's goal starts with to work the " +
    "ticket in a room: the ticket block a session started on it reads first (with a comment " +
    "thread, its last 3 comments), then a note that room members get the ticket tools from " +
    "their second turn and may leave findings in their room message instead; and how " +
    "each link field resolves now (a file that is gone shows as not found). Use it for one " +
    "ticket rather than tickets.list. A ticket's session leaves ticketId out to read its own " +
    "ticket, and names another ticket of its project to read that one. Reads only.",
  input: z.object({
    projectId,
    ticketId: ticketRef
      .optional()
      .describe(
        "The ticket: its id, or its key in the project (T-12, or its source's key such as " +
          "ENG-123), in any case. A ticket's session may leave it out to read its own ticket.",
      ),
    ownTicketId: z
      .string()
      .min(1)
      .optional()
      .describe(
        "A ticket's session's own ticket, read when ticketId is left out; dev-hub fills it in " +
          "for that session. Omit it.",
      ),
  }),
  output: z.object({
    ticket: Ticket.describe("The ticket."),
    brief: z
      .string()
      .describe(
        "The ticket block (its key, title, state and every field with a value) and the note " +
          "for room members: put it at the start of a room's goal.",
      ),
    links: z
      .record(z.string(), LinkInfo)
      .describe("For each link field with a value: what it points to and whether it exists."),
  }),
  run: async ({ projectId, ticketId, ownTicketId }, ctx) => {
    const ref = ticketId ?? ownTicketId;
    if (ref === undefined) throw new VerbFailure("name the ticket: ticketId (an id or a key)");
    const { store, structure } = await projectStore(ctx, projectId);
    const ticket = ticketIn(store, projectId, ref);
    const { brief, links } = await briefOf(ctx, store, structure, ticket);
    return { ticket, brief: roomBrief(brief), links };
  },
});

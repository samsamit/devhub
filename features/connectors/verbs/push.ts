// The way out (connectors.md 7; linear.md, slice 2): `connectors.push`, which
// tickets calls as the user for a synced ticket's source parts, and the
// unsent edits it keeps when an edit didn't go out: listed for anyone, sent or
// dropped by the user alone.

import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { Unsent } from "../contract.ts";
import type { Sync } from "../engine/sync.ts";

const projectId = z.string().min(1).describe("The dev-hub project's id (projects.list).");
const ticketId = z.string().min(1).describe("The ticket's id (tickets.get).");
const unsentId = z.string().min(1).describe("The unsent edit's id (connectors.unsent).");

const values = z.object({
  title: z.string(),
  state: z.string(),
  fields: z.record(z.string(), z.string().nullable()),
});

export const push = (sync: Sync) =>
  defineVerb({
    name: "connectors.push",
    scope: { project: "projectId" },
    risk: "write",
    // tickets' call, made as the user with who writes; no agent calls it itself.
    agents: false,
    description:
      "tickets' way out, the user's and features' alone: makes one edit of a synced " +
      "ticket in its source (a title, a state, the source's fields, or a comment), then " +
      "adopts the source's answer, so the ticket shows the source's values. Called by " +
      "tickets.update, tickets.setFields and tickets.comment; change a synced ticket with " +
      "those. It reads the record first: a part the source changed since `before` isn't " +
      "sent (the source's last write stands). An edit that didn't go out (the source " +
      "unreachable or refusing, or that conflict) is kept as an unsent edit and this fails " +
      "saying so. An agent's edit is refused while the link's agentsWrite is off. Returns, " +
      "for a comment, the source's id for it and its text.",
    input: z.object({
      projectId,
      ticketId,
      change: z
        .object({
          title: z.string().optional(),
          state: z.string().optional(),
          fields: z.record(z.string(), z.string().nullable()).optional(),
          comment: z.string().min(1).optional(),
        })
        .describe("What changes: title, state, field values (null clears), or a comment."),
      before: values.describe("What the ticket showed when the edit was made."),
      author: z
        .object({
          kind: z.string(),
          title: z.string().optional(),
          sessionId: z.string().optional(),
        })
        .passthrough()
        .describe("Who writes, as tickets' comment author says it."),
    }),
    output: z.object({
      comment: z
        .object({
          externalId: z.string().describe("The source's id for the comment."),
          text: z.string().describe("The comment as the source holds it."),
        })
        .optional()
        .describe("For a comment: how the source holds it."),
    }),
    run: async (input) => sync.push(input),
  });

export const unsent = (sync: Sync) =>
  defineVerb({
    name: "connectors.unsent",
    scope: { project: "projectId" },
    risk: "read",
    description:
      "A project's unsent edits, or one ticket's, oldest first: edits of synced tickets " +
      "that didn't go to their source, with what each changes, who made it, why it didn't " +
      "go out (waiting: the source couldn't be reached, it goes out with the next sync; " +
      "refused: the source refused it; conflict: the source changed the same part since, or " +
      "it was edited here while detached) and when. The user sends one (connectors.send) or " +
      "drops it (connectors.drop). Reads only.",
    input: z.object({ projectId, ticketId: ticketId.optional().describe("Only this ticket's.") }),
    output: z.object({ unsent: z.array(Unsent).describe("Oldest first.") }),
    run: async (input, ctx) => ({ unsent: sync.unsent(ctx, input.projectId, input.ticketId) }),
  });

export const send = (sync: Sync) =>
  defineVerb({
    name: "connectors.send",
    scope: { project: "projectId" },
    risk: "write",
    agents: false,
    description:
      "The user's alone: sends one unsent edit to its source now. A conflict is sent " +
      "anyway, over the source's change (no compare); a waiting or refused one is compared " +
      "as at first. When it goes out the ticket shows the source's answer and the edit " +
      "leaves the list; when it doesn't, it stays with the new reason and this fails saying " +
      "why. Emits connectors.unsent and tickets.upserted.",
    input: z.object({ projectId, id: unsentId }),
    output: z.object({ sent: z.boolean().describe("Always true: a failure throws.") }),
    run: async (input) => {
      await sync.sendUnsent(input.projectId, input.id);
      return { sent: true };
    },
  });

export const drop = (sync: Sync) =>
  defineVerb({
    name: "connectors.drop",
    scope: { project: "projectId" },
    risk: "write",
    agents: false,
    description:
      "The user's alone: drops one unsent edit; it never goes to the source, and the " +
      "ticket keeps the source's values. Emits connectors.unsent.",
    input: z.object({ projectId, id: unsentId }),
    output: z.object({ dropped: z.boolean().describe("Whether there was such an edit.") }),
    run: async (input, ctx) => {
      const dropped = await sync.dropUnsent(ctx, input.projectId, input.id);
      if (!dropped) throw new VerbFailure(`there is no unsent edit ${input.id} in this project`);
      return { dropped };
    },
  });

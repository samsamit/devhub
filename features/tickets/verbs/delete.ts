import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { emit, projectId, projectStore, ticketIn, ticketRef } from "../tickets.ts";

export const remove = defineVerb({
  name: "tickets.delete",
  scope: { project: "projectId" },
  // A ticket has no history and no undo, as with deleting a session or a project (D17).
  risk: "approve",
  description:
    "Deletes a ticket with its links and its comments. Its sessions keep running and stay " +
    "in the Sessions tree; their ticket tools refuse from then on. Its number is never " +
    "given again. A ticket kept in step with a tracker loses only dev-hub's copy: nothing " +
    "is deleted or changed in the tracker, and the item doesn't come back on its own. Not " +
    "undoable; the user's alone (agents can't call it). Emits tickets.removed.",
  input: z.object({ projectId, ticketId: ticketRef }),
  output: z.object({ id: z.string().describe("The deleted ticket's id.") }),
  run: async (input, ctx) => {
    const { store } = await projectStore(ctx, input.projectId);
    const { id, projectId: project } = ticketIn(store, input.projectId, input.ticketId);
    if (store.remove(id)) emit(ctx, { type: "tickets.removed", id, projectId: project });
    return { id };
  },
});

import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { emit, roomIn } from "../rooms.ts";
import { createRoomsStore } from "../store.ts";

export const decline = defineVerb({
  name: "rooms.decline",
  scope: { project: "projectId" },
  risk: "write",
  // Deciding on a proposal is the user's, though declining grants nothing.
  agents: false,
  description:
    "Drops a room proposed before rooms were created at once (T-67) that the user doesn't " +
    "want; nothing ran, so nothing stops. Only the user may call it.",
  input: z.object({
    projectId: z.string().min(1).describe("The room's project."),
    roomId: z.string().min(1).describe("The proposal to drop."),
  }),
  output: z.object({ roomId: z.string().describe("The dropped proposal's id.") }),
  run: async ({ projectId, roomId }, ctx) => {
    const store = createRoomsStore(ctx.db);
    const room = roomIn(store, projectId, roomId);
    if (room.status !== "proposed") {
      throw new VerbFailure(`the room is ${room.status}; close it instead`);
    }
    store.remove(roomId);
    emit(ctx, { type: "rooms.removed", roomId, projectId });
    return { roomId };
  },
});

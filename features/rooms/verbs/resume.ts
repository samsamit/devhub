import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { Room } from "../contract.ts";
import { emit, flush, roomIn } from "../rooms.ts";
import { createRoomsStore } from "../store.ts";

export const resume = defineVerb({
  name: "rooms.resume",
  scope: { project: "projectId" },
  risk: "write",
  // Letting a room run on without a word is the user's call: the loop guard exists for it.
  agents: false,
  description:
    "Resumes a room the loop guard paused or rooms.stop stopped: resets its count of messages delivered without " +
    "the user and delivers the waiting messages in order. Only the user may call it.",
  input: z.object({
    projectId: z.string().min(1).describe("The room's project."),
    roomId: z.string().min(1).describe("The room."),
  }),
  output: z.object({ room: Room.describe("The room.") }),
  run: async ({ projectId, roomId }, ctx) => {
    const store = createRoomsStore(ctx.db);
    const room = roomIn(store, projectId, roomId);
    if (room.status !== "open" && room.status !== "paused") {
      throw new VerbFailure(`the room is ${room.status}`);
    }
    emit(ctx, {
      type: "rooms.upserted",
      room: store.update(roomId, { sincePerson: 0, status: "open" }),
    });
    await flush(ctx, roomId);
    return { room: store.get(roomId)! };
  },
});

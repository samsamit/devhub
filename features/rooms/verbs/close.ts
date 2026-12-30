import { defineVerb, VerbFailure, type VerbContext } from "@dev-hub/core";
import { z } from "zod";
import { LEAD, Room } from "../contract.ts";
import { oneAtATime } from "../crew.ts";
import { call, emit, roomIn } from "../rooms.ts";
import { createRoomsStore } from "../store.ts";

export const close = defineVerb({
  name: "rooms.close",
  scope: { project: "projectId" },
  risk: "write",
  whileClosing: true,
  description:
    "Closes a room: stops the sessions of its members and its own lead (never the main " +
    "lead's), archives them (one still mid-turn once its turn ends; sessions.unarchive brings " +
    "one back) and refuses further posts. The transcripts and the room's log stay. A proposal " +
    "closes without " +
    "starting anything. Returns the room.",
  input: z.object({
    projectId: z.string().min(1).describe("The room's project."),
    roomId: z.string().min(1).describe("The room."),
  }),
  output: z.object({ room: Room.describe("The room, now closed.") }),
  // After a crew change under way, so a member that is starting is stopped too.
  run: ({ projectId, roomId }, ctx) => oneAtATime(roomId, () => closeRoom(ctx, projectId, roomId)),
});

async function closeRoom(ctx: VerbContext, projectId: string, roomId: string) {
  const store = createRoomsStore(ctx.db);
  const room = roomIn(store, projectId, roomId);
  if (room.status === "closed") throw new VerbFailure("the room is closed already");
  const closed = store.update(roomId, { status: "closed" });
  store.archiveAll(roomId);
  for (const m of room.members) {
    // A `lead` without a key is the main lead, joined before room leads: never stopped.
    if (!m.sessionId || m.removedAt || (m.name === LEAD && !store.hasKey(roomId, LEAD))) continue;
    // A session the user loosened past auto is theirs to stop (sessions.stop refuses an agent).
    const steerKey = store.steerKeyIfAny(roomId);
    await call(ctx, "sessions.stop", {
      id: m.sessionId,
      ...(steerKey ? { steerKey } : {}),
    }).catch(() => undefined);
  }
  emit(ctx, { type: "rooms.upserted", room: closed });
  return { room: closed };
}

import { defineVerb, VerbFailure, type VerbContext } from "@dev-hub/core";
import { z } from "zod";
import { LEAD, Room, type Member } from "../contract.ts";
import { oneAtATime } from "../crew.ts";
import { call, emit, flush, roomIn } from "../rooms.ts";
import { createRoomsStore, type RoomsStore } from "../store.ts";

export const stop = defineVerb({
  name: "rooms.stop",
  scope: { project: "projectId" },
  risk: "write",
  description:
    "Stops a room so the user can redirect it (docs/specs/room-one-chat.md 3.6): pauses it, " +
    "interrupts the current turn of each member and of the room's own lead (Esc; their " +
    "sessions stay live) and drops every delivery still waiting (not delivered, kept in the " +
    "log). Members' posts wait until the user's next post, which goes out first, with a " +
    "notice that the user stopped the room, and resumes it; rooms.resume resumes it without " +
    "a message. Returns the room, the members interrupted and those whose interrupt was refused.",
  input: z.object({
    projectId: z.string().min(1).describe("The room's project."),
    roomId: z.string().min(1).describe("The room."),
  }),
  output: z.object({
    room: Room.describe("The room, now stopped."),
    interrupted: z
      .array(z.string())
      .describe(
        "The members whose sessions got the interrupt (one with no turn running is left as it is).",
      ),
    notInterrupted: z
      .array(z.object({ member: z.string(), reason: z.string() }))
      .describe(
        "The members whose interrupt was refused or failed, with why (e.g. sessions write is " +
          "off for the caller): they may still be at work.",
      ),
  }),
  run: ({ projectId, roomId }, ctx) => stopRoom(ctx, projectId, roomId),
});

type Out = { interrupted: string[]; notInterrupted: { member: string; reason: string }[] };

/** Interrupts these members' sessions at once, adding each outcome to `out`. */
async function interrupt(ctx: VerbContext, members: Member[], out: Out): Promise<void> {
  await Promise.all(
    members.map((m) =>
      call(ctx, "sessions.interrupt", { id: m.sessionId }).then(
        () => void out.interrupted.push(m.name),
        (error: unknown) =>
          void out.notInterrupted.push({
            member: m.name,
            reason: error instanceof Error ? error.message : String(error),
          }),
      ),
    ),
  );
}

/** The members whose sessions a stop interrupts; never a `lead` without a key (the main lead). */
function live(store: RoomsStore, roomId: string): Member[] {
  return (store.get(roomId)?.members ?? []).filter(
    (m) => m.sessionId && !m.removedAt && (m.name !== LEAD || store.hasKey(roomId, LEAD)),
  );
}

async function stopRoom(ctx: VerbContext, projectId: string, roomId: string) {
  const store = createRoomsStore(ctx.db);
  const room = roomIn(store, projectId, roomId);
  if (room.status !== "open" && room.status !== "paused") {
    throw new VerbFailure(`the room is ${room.status}`);
  }
  emit(ctx, {
    type: "rooms.upserted",
    room: store.update(roomId, { status: "paused", stoppedAt: new Date().toISOString() }),
  });
  const out: Out = { interrupted: [], notInterrupted: [] };
  // The interrupts go out at once; a delivery under way meanwhile ends with the recipient it
  // is sending to. What the stopped turns posted until they ended is dropped with the rest.
  const first = live(store, roomId);
  await Promise.all([interrupt(ctx, first, out), flush(ctx, roomId)]);
  // A member starting in a crew change under way is interrupted once it has joined.
  await oneAtATime(roomId, async () => {
    const tried = new Set(first.map((m) => m.name));
    await interrupt(
      ctx,
      live(store, roomId).filter((m) => !tried.has(m.name)),
      out,
    );
  });
  for (const message of store.dropWaiting(roomId)) {
    emit(ctx, { type: "rooms.message", roomId, projectId, message });
  }
  return { room: store.get(roomId)!, ...out };
}

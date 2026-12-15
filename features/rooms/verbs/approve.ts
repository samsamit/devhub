import { defineVerb, VerbFailure, type VerbContext } from "@dev-hub/core";
import { z } from "zod";
import { LEAD, Room } from "../contract.ts";
import { checkLead, roleFor, rosterOf, startCrew } from "../crew.ts";
import { emit, readCandidate, roomIn } from "../rooms.ts";
import { createRoomsStore } from "../store.ts";

export const approve = defineVerb({
  name: "rooms.approve",
  scope: { project: "projectId" },
  // Starting a crew an agent proposed is the user's OK (D17).
  risk: "approve",
  description:
    "Starts a room proposed before rooms were created at once (T-67; a new room starts with " +
    "rooms.create): starts its own lead (added when the proposal had none) and one session " +
    "per member as its role, in the user's start mode, and opens it. A member that is a " +
    "candidate still waiting is refused: the user hires it in Hirings first. Agents can't call it.",
  input: z.object({
    projectId: z.string().min(1).describe("The room's project."),
    roomId: z.string().min(1).describe("The proposal to start."),
  }),
  output: z.object({ room: Room.describe("The room, now open.") }),
  run: async ({ projectId, roomId }, ctx) => {
    // One start at a time per proposal: a second click would start a second crew.
    if (approving.has(roomId)) throw new VerbFailure("the room is being started already");
    approving.add(roomId);
    try {
      return { room: await openProposal(ctx, projectId, roomId) };
    } finally {
      approving.delete(roomId);
    }
  },
});

/** Proposals whose start is under way. */
const approving = new Set<string>();

async function openProposal(ctx: VerbContext, projectId: string, roomId: string): Promise<Room> {
  const store = createRoomsStore(ctx.db);
  const proposal = roomIn(store, projectId, roomId);
  if (proposal.status !== "proposed") {
    throw new VerbFailure(`the room is ${proposal.status} already`);
  }
  // Hiring stays in Hirings: a candidate member joins once hired, as its hired role.
  for (const m of proposal.members.filter((m) => m.candidate)) {
    const c = await readCandidate(ctx, projectId, m.candidate!.id);
    if (c.status !== "hired") {
      throw new VerbFailure(
        `member ${m.name} is the candidate ${c.name}, ${c.status === "declined" ? "declined" : "not hired yet"}: ` +
          (c.status === "declined"
            ? "decline the room"
            : "hire it in Hirings first, or decline the room"),
      );
    }
    store.hired(roomId, m.name, c.hiredAs!);
  }
  const roster = await rosterOf(ctx, projectId);
  const names = proposal.members.filter((m) => m.name !== LEAD).map((m) => m.name);
  const room = store.get(roomId)!;
  for (const name of names) roleFor(roster, room.members.find((m) => m.name === name)!.role);
  // A room always has its own lead now: one the proposal didn't name joins.
  await checkLead(ctx, projectId);
  if (!room.members.some((m) => m.name === LEAD)) {
    store.addMember(roomId, { name: LEAD, role: LEAD, part: null });
  }
  // Open before the crew starts, so a member's first post is taken; a failure goes back.
  store.update(roomId, { status: "open" });
  try {
    await startCrew(ctx, store, roomId, names, roster, true);
  } catch (error) {
    store.update(roomId, { status: "proposed" });
    throw error;
  }
  const open = store.get(roomId)!;
  emit(ctx, { type: "rooms.upserted", room: open });
  return open;
}

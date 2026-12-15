import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { LEAD, MemberName, Room } from "../contract.ts";
import {
  checkAgentAdd,
  checkLead,
  checkName,
  MAX_MEMBERS,
  roleFor,
  rosterOf,
  startCrew,
} from "../crew.ts";
import { call, emit } from "../rooms.ts";
import { createRoomsStore } from "../store.ts";

/** The verb that links a room to a ticket (tickets feature); absent while tickets is off. */
const LINK_VERB = "tickets.link";

export const create = defineVerb({
  name: "rooms.create",
  scope: { project: "projectId" },
  risk: "write",
  description:
    "Creates a room and starts it at once, with no proposal and no OK: a goal in one " +
    "project, led by a lead session of its own (member `lead`, the lead's profile kept to the " +
    "project). The room's lead then adds and removes members (library roles from " +
    "rooms.roster, each its own session) as the work needs them; you may name the first " +
    "members here, each with its own part of the goal. Use a room when the work splits " +
    "into parts that narrower agents do better than one session. To work a ticket in a " +
    "room, give ticketId: the room is linked to it before any member starts (its workspace " +
    "and brief), and put the ticket's brief (tickets.get) in the goal. Refused while the " +
    "lead is off or can't see the project. Whole or nothing: when a session fails to start, " +
    "nothing of the room stays. Returns the room (status open).",
  input: z.object({
    projectId: z.string().min(1).describe("The project the room works in."),
    title: z.string().min(1).max(120).describe("A short title for the room."),
    goal: z.string().min(1).describe("What the room is for: its lead's and every member's brief."),
    members: z
      .array(
        z.object({
          name: MemberName,
          role: z.string().min(1).describe("A role's name from rooms.roster (<plugin>:<agent>)."),
          part: z
            .string()
            .min(1)
            .max(4000)
            .optional()
            .describe("Its own part of the goal, in its first message and its brief."),
        }),
      )
      .max(MAX_MEMBERS)
      .optional()
      .describe("The first members besides the lead; left out, the room's lead adds them."),
    ticketId: z
      .string()
      .min(1)
      .optional()
      .describe("A ticket of the project to work in the room: linked before members start."),
  }),
  output: z.object({ room: Room.describe("The room, open.") }),
  run: async ({ projectId, title, goal, members = [], ticketId }, ctx) => {
    const store = createRoomsStore(ctx.db);
    // A room's lead grows its own room (rooms.addMember); a room of its own would escape its
    // room's loop guard.
    if (ctx.caller === "agent" && ctx.session && store.isRoomLead(ctx.session)) {
      throw new VerbFailure(
        "a room's lead doesn't start rooms; add the members your room needs with rooms.addMember",
      );
    }
    checkName(
      store,
      null,
      members.map((m) => m.name),
    );
    const roster = await rosterOf(ctx, projectId);
    for (const m of members) roleFor(roster, m.role);
    await checkLead(ctx, projectId);
    // An agent's members start turns at once: not while Claude's usage limit holds.
    if (ctx.caller === "agent" && members.length > 0) {
      await checkAgentAdd(ctx, "open", "agent");
    }
    if (ticketId !== undefined && !ctx.verb?.(LINK_VERB)) {
      throw new VerbFailure("tickets is off, so a room can't be linked to a ticket");
    }
    // Open from the start, so a member's first post is taken; told of only once it is whole.
    const room = store.create({
      projectId,
      title,
      goal,
      status: "open",
      proposedBy: ctx.caller === "agent" ? "agent" : "user",
      members: [
        ...members.map((m) => ({ name: m.name, role: m.role, part: m.part ?? null })),
        { name: LEAD, role: LEAD },
      ],
    });
    let linked = false;
    try {
      if (ticketId !== undefined) {
        await call(ctx, LINK_VERB, { projectId, ticketId, roomId: room.id });
        linked = true;
      }
      await startCrew(
        ctx,
        store,
        room.id,
        members.map((m) => m.name),
        roster,
        true,
      );
    } catch (error) {
      store.remove(room.id);
      // A link made goes with the room (tickets drops it on rooms.removed).
      if (linked) emit(ctx, { type: "rooms.removed", roomId: room.id, projectId });
      throw error;
    }
    const open = store.get(room.id)!;
    emit(ctx, { type: "rooms.upserted", room: open });
    return { room: open };
  },
});

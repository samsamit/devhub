import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { call, createLeadStore } from "../lead.ts";
import { createRoomLeadStore, ROOM_SCOPE_VERB, roomLeadOf, roomLeadProfile } from "../room-lead.ts";
import type { Wake } from "../wake.ts";

/**
 * A room's own lead session (docs/specs/room-lead.md). A write verb with
 * `agents: false`, as lead.start is: the rooms feature calls it as a room
 * starts, and nothing else should.
 */
export const startRoomLead = defineVerb({
  name: "lead.startRoomLead",
  agents: false,
  risk: "write",
  scope: { project: "projectId" },
  description:
    "Starts the lead of one room: a session of its own in the room's project with the lead's " +
    "profile (its tool switches, AskUserQuestion, no file, edit or shell tools), the lead's " +
    "notes read-only, and a brief for that room; its tools reach only the room's project. " +
    "It starts with an empty chat (the rooms feature binds rooms.post and sends its brief). " +
    "Refused when the lead may not see the project. The rooms feature calls it as a room " +
    "starts (rooms.create); only the user may call it, not an agent.",
  input: z.object({
    projectId: z.string().min(1).describe("The room's project."),
    roomId: z.string().min(1).describe("The room."),
    title: z.string().min(1).describe("The room's title."),
  }),
  output: z.object({ sessionId: z.string().describe("The room lead's session.") }),
  run: async ({ projectId, roomId, title }, ctx) => {
    if (!createLeadStore(ctx.db).visible().includes(projectId)) {
      throw new VerbFailure(
        `the lead can't see project ${projectId}: tick it for the lead (Settings → Lead) first`,
      );
    }
    const profile = await roomLeadProfile(ctx, { id: roomId, title, projectId });
    const { session } = await call<{ session: { id: string } }>(ctx, "sessions.startWithProfile", {
      projectId,
      profile,
    });
    const leads = createRoomLeadStore(ctx.db);
    try {
      leads.add({ sessionId: session.id, roomId, projectId, title });
      await call(ctx, "sessions.rename", { id: session.id, title: `lead · ${title}` }).catch(
        () => undefined,
      );
    } catch (error) {
      // Nothing half-made stays: the session stops and the row retires.
      leads.setClosed(session.id);
      await call(ctx, "sessions.stop", { id: session.id }).catch(() => undefined);
      throw error;
    }
    return { sessionId: session.id };
  },
});

/** Tells the main lead a room lead took its place in a room (the rooms feature's move, spec 5). */
export const tookOverRoom = (wake: Wake) =>
  defineVerb({
    name: "lead.tookOverRoom",
    agents: false,
    risk: "write",
    scope: { session: "sessionId" },
    description:
      "Tells the main lead, once in its next wake, that this room lead now leads a room the " +
      "main lead was a member of, and that it posts there as `main-lead`. The rooms feature " +
      "calls it once the room lead has joined; only the user may call it, not an agent.",
    input: z.object({ sessionId: z.string().min(1).describe("The room lead's session.") }),
    output: z.object({ told: z.boolean().describe("False when it isn't an open room lead.") }),
    run: async ({ sessionId }, ctx) => {
      const lead = createRoomLeadStore(ctx.db).bySession(sessionId);
      if (!lead || lead.closed) return { told: false };
      await wake.tookOver(ctx, lead);
      return { told: true };
    },
  });

/** Retires a room lead whose room failed to open (rooms.create's rollback). */
export const endRoomLead = defineVerb({
  name: "lead.endRoomLead",
  agents: false,
  risk: "write",
  scope: { session: "sessionId" },
  description:
    "Retires a room lead (lead.startRoomLead) whose room didn't open: its tools reach " +
    "nothing from now on and its profile is no longer renewed. The rooms feature calls it " +
    "when an OK or a move fails partway; a room that closes retires its lead by itself. Only the user " +
    "may call it, not an agent.",
  input: z.object({ sessionId: z.string().min(1).describe("The room lead's session.") }),
  output: z.object({ retired: z.boolean().describe("False when it wasn't a room lead.") }),
  run: async ({ sessionId }, ctx) => {
    const leads = createRoomLeadStore(ctx.db);
    if (!leads.bySession(sessionId)) return { retired: false };
    leads.setClosed(sessionId);
    return { retired: true };
  },
});

export const roomScope = defineVerb({
  name: ROOM_SCOPE_VERB,
  // Like lead.visible: a room lead's tools call it as their scope verb, no one else's.
  scope: "beyond",
  risk: "read",
  description:
    "The projects a room lead's tools may reach: its room's project while the lead may see " +
    "it, else none. Asked by the calling session; empty for any session that isn't a room lead.",
  input: z.object({}),
  output: z.object({
    projectIds: z.array(z.string()).describe("The room's project, or nothing."),
  }),
  run: async (_input, ctx) => {
    const lead = roomLeadOf(ctx);
    if (!lead || lead.closed) return { projectIds: [] };
    const visible = createLeadStore(ctx.db).visible().includes(lead.projectId);
    return { projectIds: visible ? [lead.projectId] : [] };
  },
});

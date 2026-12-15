import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { roomBrief } from "../session-brief.ts";
import { createRoomsStore } from "../store.ts";

export const sessionBrief = defineVerb({
  name: "rooms.sessionBrief",
  scope: { project: "projectId" },
  risk: "read",
  // Sessions calls it to build a session's system prompt; an agent has the text already.
  agents: false,
  description:
    "The room part of a session's brief (sessions.setBrief), from current data: who the " +
    "session is in the room (a member's name and role, or the room's lead), the room's " +
    "title and members, the start of its goal quoted as data, and where to read the " +
    "rest (rooms_messages). Null when the session isn't that member of that room, or the room is closed. Sessions calls " +
    "it at every launch and resume.",
  input: z.object({
    projectId: z.string().min(1).describe("The room's project."),
    roomId: z.string().min(1).describe("The room."),
    member: z.string().min(1).describe("The session's name in the room."),
    sessionId: z.string().min(1).describe("The session whose brief is built."),
  }),
  output: z.object({
    brief: z.string().nullable().describe("The room's part of the brief, or null."),
  }),
  run: async ({ projectId, roomId, member: name, sessionId }, ctx) => {
    const room = createRoomsStore(ctx.db).get(roomId);
    // The member's session, or none yet: a member's first launch comes before the room
    // records it. A member now run by another session (a moved lead) gives this one none.
    const member = room?.members.find(
      (m) => m.name === name && (m.sessionId === null || m.sessionId === sessionId),
    );
    // A closed room's members are done: a resumed one isn't told it is in the room.
    // A removed member has left: the same.
    if (
      !room ||
      room.projectId !== projectId ||
      room.status === "closed" ||
      !member ||
      member.removedAt
    ) {
      return { brief: null };
    }
    return { brief: roomBrief(room, member.name) };
  },
});

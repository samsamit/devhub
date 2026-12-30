import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { LEAD, MemberName, Room } from "../contract.ts";
import {
  addMember as add,
  checkAgentAdd,
  checkName,
  countAdd,
  current,
  logChange,
  managerOf,
  oneAtATime,
  MAX_MEMBERS,
  rosterOf,
} from "../crew.ts";
import { call, emit, roomIn } from "../rooms.ts";
import { createRoomsStore } from "../store.ts";

const reason = z
  .string()
  .min(1)
  .max(1000)
  .optional()
  .describe("Why, in a line: the room's log shows it to the user.");

export const addMember = defineVerb({
  name: "rooms.addMember",
  scope: { project: "projectId" },
  risk: "write",
  description:
    "Adds a member to a running room and starts it: a hired role (rooms.roster) as its own " +
    "session in the room's project, in the user's start mode, with rooms.post bound. Its " +
    "first message gives it the room's goal, its own part, the members and the last " +
    "messages. The room's lead calls it when the work needs a role no member has; the main " +
    "lead and the user may too; other agents can't. No role fits: ask the recruiter " +
    "(hiring.request); once the user hires the agent, add it. The room's log shows who added " +
    "whom and why. An agent's add costs turns: it counts toward the loop guard, and is " +
    "refused while the room is paused or Claude's usage limit holds. At most " +
    `${MAX_MEMBERS} members at a time besides the lead. Agents get back { name, role, ` +
    "sessionId } of the new member, not the room; the UI and the CLI get the room.",
  input: z.object({
    projectId: z.string().min(1).describe("The room's project."),
    roomId: z.string().min(1).describe("The room."),
    name: MemberName,
    role: z.string().min(1).describe("A role's name from rooms.roster (<plugin>:<agent>)."),
    part: z
      .string()
      .min(1)
      .max(4000)
      .optional()
      .describe(
        "Its own part of the goal: the outcome it owns, what to do for it, and whom it reports to.",
      ),
    reason,
  }),
  output: z.object({ room: Room.describe("The room, with the new member.") }),
  agentReply: ({ room }, { name }) => {
    const member = room.members.find((m) => m.name === name);
    return { name, role: member?.role ?? null, sessionId: member?.sessionId ?? null };
  },
  run: ({ projectId, roomId, name, role, part, reason: why }, ctx) =>
    oneAtATime(roomId, async () => {
      const store = createRoomsStore(ctx.db);
      const room = roomIn(store, projectId, roomId);
      const by = await managerOf(ctx, store, room);
      if (room.status !== "open" && room.status !== "paused") {
        throw new VerbFailure(`the room is ${room.status}; members join an open room`);
      }
      checkName(store, roomId, [name]);
      if (current(room).filter((m) => m.name !== LEAD).length >= MAX_MEMBERS) {
        throw new VerbFailure(
          `the room has ${MAX_MEMBERS} members, the most at a time; remove one whose part is done first`,
        );
      }
      await checkAgentAdd(ctx, room.status, by);
      const roster = await rosterOf(ctx, projectId);
      await add(ctx, store, room, { name, role, part: part ?? null }, roster);
      countAdd(ctx, store, roomId, by);
      const now = store.get(roomId)!;
      emit(ctx, { type: "rooms.upserted", room: now });
      await logChange(ctx, store, now, by, {
        action: "added",
        member: name,
        role,
        reason: why ?? null,
      });
      return { room: store.get(roomId)! };
    }),
});

export const removeMember = defineVerb({
  name: "rooms.removeMember",
  scope: { project: "projectId" },
  risk: "write",
  whileClosing: true,
  description:
    "Removes a member from a room: its session stops and is archived, it gets no more messages (those " +
    "waiting for it are not delivered) and it can't post. Its transcript, its session and " +
    "its messages stay, and its name stays taken. The room's lead calls it when a member's " +
    "part is done or it isn't the right role; the main lead and the user may too; other " +
    "agents can't. `lead` can't be removed: close the room instead. A session the user put " +
    "in a looser mode than auto is theirs: an agent's remove leaves it running (stopped: " +
    "false), and it is archived once its turn ends. The room's log shows who removed whom and why. Agents get back " +
    "{ name, stopped }, not the room; the UI and the CLI get the room.",
  input: z.object({
    projectId: z.string().min(1).describe("The room's project."),
    roomId: z.string().min(1).describe("The room."),
    name: z.string().min(1).describe("The member's name in the room."),
    reason,
  }),
  output: z.object({
    room: Room.describe("The room; the member has removedAt."),
    stopped: z.boolean().describe("Whether its session was stopped (or wasn't running)."),
  }),
  agentReply: ({ stopped }, { name }) => ({ name, stopped }),
  run: ({ projectId, roomId, name, reason: why }, ctx) =>
    oneAtATime(roomId, async () => {
      const store = createRoomsStore(ctx.db);
      const room = roomIn(store, projectId, roomId);
      const by = await managerOf(ctx, store, room);
      if (name === LEAD) {
        throw new VerbFailure("the room's lead can't be removed; close the room instead");
      }
      const member = room.members.find((m) => m.name === name);
      if (!member) throw new VerbFailure(`no member "${name}" in this room`);
      if (member.removedAt) throw new VerbFailure(`${name} was removed already`);
      if (room.status !== "open" && room.status !== "paused") {
        throw new VerbFailure(`the room is ${room.status}; members leave a room that runs`);
      }
      store.removeMember(roomId, name);
      let stopped = true;
      if (member.sessionId) {
        const steerKey = store.steerKeyIfAny(roomId);
        stopped = await call(ctx, "sessions.stop", {
          id: member.sessionId,
          ...(steerKey ? { steerKey } : {}),
        }).then(
          () => true,
          () => false,
        );
      }
      const now = store.get(roomId)!;
      emit(ctx, { type: "rooms.upserted", room: now });
      await logChange(ctx, store, now, by, {
        action: "removed",
        member: name,
        role: member.role,
        reason: why ?? null,
      });
      return { room: store.get(roomId)!, stopped };
    }),
});

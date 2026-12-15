import { randomUUID } from "node:crypto";
import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { Ticket } from "../contract.ts";
import { bindMembers, linkRoom, onThroughRoom, roomOf, roomsIn } from "../rooms.ts";
import { nameBrief } from "../session-brief.ts";
import {
  asUser,
  bindingsOf,
  call,
  projectId,
  projectStore,
  ticketIn,
  ticketRef,
  upserted,
} from "../tickets.ts";

type SessionRow = { id: string; parentId: string | null };

export const link = defineVerb({
  name: "tickets.link",
  scope: { project: "projectId" },
  risk: "write",
  description:
    "Links a top-level session of the project, running or stopped, or a room of the " +
    "project (rooms.list, any status, a proposal too) to a ticket, or unlinks it with " +
    "ticketId null; give sessionId or roomId. A session is on one ticket at most, directly " +
    "or as a member of a linked room: unlink it before linking it to another, and a room " +
    "whose member is on another ticket can't be linked. A linked session, and every member " +
    "of a linked room but the lead (also those started later), gets tickets_setFields and " +
    "tickets_comment for that ticket, and tickets_get reading it with no ids (and the " +
    "project's other tickets by key), from its next turn (nothing is sent to it now; a member " +
    "started with the room gets them from its second turn, as the brief says) and may " +
    "rewrite the ticket's fields and post to its thread, nothing more; once unlinked both " +
    "tools refuse. To work a ticket in a room, put tickets.get's brief in the room's goal " +
    "and create it with the ticket named (rooms.create's ticketId), which links it here. " +
    "Sessions keep running either way. Emits " +
    "tickets.upserted. Returns the ticket the session or room is on now, or null.",
  input: z.object({
    projectId,
    sessionId: z
      .string()
      .min(1)
      .optional()
      .describe("A top-level session of the project (sessions.list); or give roomId."),
    roomId: z
      .string()
      .min(1)
      .optional()
      .describe("A room of the project (rooms.list); or give sessionId."),
    ticketId: ticketRef.nullable().describe("The ticket (id or key, e.g. T-12); null unlinks."),
    move: z
      .boolean()
      .optional()
      .describe(
        "True moves a session directly on another ticket of the project here, unlinking it " +
          "there; without it such a session is refused. Sessions only.",
      ),
  }),
  output: z.object({
    ticket: Ticket.nullable().describe(
      "The ticket the session or room is linked to now; null if none.",
    ),
  }),
  run: async ({ sessionId, roomId, move = false, ...rest }, ctx) => {
    if ((sessionId === undefined) === (roomId === undefined)) {
      throw new VerbFailure("give either sessionId or roomId");
    }
    const { store } = await projectStore(ctx, rest.projectId);
    if (roomId !== undefined) return linkRoom(ctx, store, { ...rest, roomId });
    const input = { ...rest, sessionId: sessionId! };
    if (input.ticketId === null) {
      // No session lookup: a link to a session that is gone can be dropped too.
      const current = store.linkOf(input.sessionId);
      if (!current || store.projectOf(current.ticketId) !== input.projectId)
        return { ticket: null };
      store.unlink(input.sessionId);
      upserted(ctx, store.get(current.ticketId)!);
      // A member of a linked room goes back to the room's ticket, under the room's key.
      const room = roomOf(store, (await roomsIn(ctx, input.projectId)) ?? [], input.sessionId);
      if (room) await bindMembers(ctx, store, room);
      return { ticket: null };
    }

    const { sessions } = await call<{ sessions: SessionRow[] }>(ctx, "sessions.list", {
      projectId: input.projectId,
    });
    const rooms = (await roomsIn(ctx, input.projectId)) ?? [];
    // Every await is done: from here the checks and the claim are one synchronous step.
    const session = sessions.find((s) => s.id === input.sessionId);
    if (!session) {
      throw new VerbFailure(
        `there is no session "${input.sessionId}" in project ${input.projectId}`,
      );
    }
    if (session.parentId !== null) {
      throw new VerbFailure(
        "only a top-level session is linked; a subsession is on its parent's ticket",
      );
    }

    // One ticket per session: a member of a linked room is on that room's ticket.
    const viaRoom = roomOf(store, rooms, session.id);
    const ticket = ticketIn(store, input.projectId, input.ticketId);
    const roomTicket = viaRoom && store.roomLink(viaRoom.id)!.ticketId;
    if (roomTicket === ticket.id) return { ticket };
    if (viaRoom) throw onThroughRoom(store, input.projectId, roomTicket!, viaRoom.title);
    const current = store.linkOf(session.id);
    if (current?.ticketId === ticket.id) return { ticket };
    // Another ticket of this project (a session is linked only in its own).
    const other =
      current && store.projectOf(current.ticketId) === input.projectId
        ? store.get(current.ticketId)
        : undefined;
    if (current && !(move && other)) {
      throw new VerbFailure(
        `the session is on ticket ${other ? other.key : current.ticketId} already; ` +
          "unlink it first (ticketId null), or move: true moves it here",
      );
    }
    // Claim the session in one synchronous step, then bind: a second link meanwhile is refused.
    if (other) store.unlink(session.id);
    const key = randomUUID();
    if (!store.link(session.id, ticket.id, key)) {
      if (other) upserted(ctx, store.get(other.id) ?? other);
      throw new VerbFailure("the session was linked meanwhile, or the ticket was deleted");
    }
    // The ticket it left reads without it at once, whatever the binding does.
    if (other) upserted(ctx, store.get(other.id)!);
    try {
      for (const binding of bindingsOf(input.projectId, ticket.id, key)) {
        await call(asUser(ctx), "sessions.bind", { id: session.id, ...binding });
      }
    } catch (error) {
      // Only the link this call made: it may have been unlinked and linked again meanwhile.
      store.unlinkKey(session.id, key);
      if (other) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new VerbFailure(`${reason}; it is on no ticket now (it left ${other.key})`);
      }
      throw error;
    }
    // The ticket in its system prompt from its next launch or resume (T-63).
    await nameBrief(ctx, session.id, input.projectId);
    const linked = store.get(ticket.id);
    if (!linked) throw new VerbFailure(`the ticket ${ticket.key} was deleted`);
    upserted(ctx, linked);
    return { ticket: linked };
  },
});

// Rooms on tickets (slice 3, spec 4.3): a room is one way to work a ticket.
// Tickets stores the link from ticket to room (tickets_rooms) and rooms never
// learns of it. Rooms is reached only through rooms.list and its events (D8):
// while it is off, room links stay stored, nothing here asks it, and a session
// link skips the room check. A linked room's members (all but the lead, whose
// session is its own) count as the ticket's sessions and get its bound verbs
// under the room's one link key. Every check runs after the last await, with
// the claim it guards.

import { randomUUID } from "node:crypto";
import { VerbFailure, type VerbContext } from "@dev-hub/core";
import type { Ticket } from "./contract.ts";
import type { TicketsStore } from "./store.ts";
import { mainLeadSession, nameBrief } from "./session-brief.ts";
import { asUser, bindingsOf, call, ticketIn, upserted } from "./tickets.ts";

/** What tickets reads of a room: rooms.list's item, in part. */
export type RoomLite = {
  id: string;
  projectId: string;
  title: string;
  /** proposed, open, paused or closed. */
  status?: string;
  members: { name: string; sessionId: string | null }[];
};

/** Rooms' member name for the lead, which joins with its own session (rooms' contract). */
const LEAD = "lead";
export const LEAD_NAME = LEAD;

/**
 * The room sessions whose brief tickets has named in this run, per hub:
 * named once per process (sessions.setBrief is idempotent), so a restart
 * names them again and rooms linked before T-63 get theirs too.
 */
const named = new WeakMap<object, Set<string>>();

/** The members' sessions found deleted in this run, per hub: not looked up on every room event. */
const deleted = new WeakMap<object, Set<string>>();

/** A room's member sessions that count as a ticket's: every started member but the lead. */
export const memberSessions = (room: Pick<RoomLite, "members">): string[] =>
  room.members.flatMap((m) => (m.name !== LEAD && m.sessionId ? [m.sessionId] : []));

/** The rooms, a project's or all; null while rooms is off. */
export async function roomsIn(ctx: VerbContext, projectId?: string): Promise<RoomLite[] | null> {
  if (!ctx.verb?.("rooms.list")) return null;
  const { rooms } = await call<{ rooms: RoomLite[] }>(
    ctx,
    "rooms.list",
    projectId ? { projectId } : {},
  );
  return rooms;
}

/** Every session there is, archived ones too, asked as the user: no project left out. */
export async function sessionIds(ctx: VerbContext): Promise<Set<string>> {
  const { sessions } = await call<{ sessions: { id: string }[] }>(asUser(ctx), "sessions.list", {});
  return new Set(sessions.map((s) => s.id));
}

/** A ticket's key for a refusal; its id if it is in another project (never, by the checks). */
const keyFor = (store: TicketsStore, projectId: string, ticketId: string) => {
  const ticket = store.projectOf(ticketId) === projectId ? store.get(ticketId) : undefined;
  return ticket ? ticket.key : ticketId;
};

/**
 * Gives a linked room's members the bound verbs under the room's key: those
 * not bound yet and not linked to a ticket directly (one ticket per session).
 * Each is marked before its bind, so a second event meanwhile skips it; a
 * failed bind unmarks it, to be tried on the next event. A member gets the
 * tools from its next turn (sessions.bind). Members whose session was deleted
 * are skipped; `known`: the sessions there are, when the caller asked already.
 */
export async function bindMembers(
  ctx: VerbContext,
  store: TicketsStore,
  room: RoomLite,
  known?: ReadonlySet<string>,
): Promise<void> {
  const done = named.get(ctx.db) ?? new Set<string>();
  named.set(ctx.db, done);
  const gone = deleted.get(ctx.db) ?? new Set<string>();
  deleted.set(ctx.db, gone);
  const before = store.roomLink(room.id);
  if (!before) return;
  const unbound = memberSessions(room).some(
    (id) => !gone.has(id) && !before.bound.includes(id) && !store.linkOf(id),
  );
  if (!unbound && !room.members.some((m) => m.sessionId && !done.has(m.sessionId))) return;
  const there = known ?? (await sessionIds(ctx));
  // Read after the await: the room may have been unlinked, or linked elsewhere, meanwhile.
  const link = store.roomLink(room.id);
  if (!link) return;
  for (const sessionId of memberSessions(room)) {
    if (!there.has(sessionId)) {
      gone.add(sessionId);
      continue;
    }
    if (store.linkOf(sessionId) || !store.markBound(room.id, link.key, sessionId, true)) continue;
    try {
      for (const binding of bindingsOf(room.projectId, link.ticketId, link.key)) {
        await call(asUser(ctx), "sessions.bind", { id: sessionId, ...binding });
      }
    } catch (error) {
      store.markBound(room.id, link.key, sessionId, false);
      console.error(`dev-hub: tickets couldn't bind room ${room.id}'s member ${sessionId}`, error);
    }
  }
  // Every started member and the lead get the ticket's part of their brief (T-63), from
  // their next launch; the brief itself reads the room's link then.
  // Tried once per run: a session that refuses (deleted meanwhile) isn't asked again
  // on every room event. The main lead, still a room's `lead` member, gets none.
  const pending = room.members.filter((m) => m.sessionId && !done.has(m.sessionId));
  if (pending.length === 0) return;
  const main = pending.some((m) => m.name === LEAD) ? await mainLeadSession(ctx) : null;
  for (const m of pending) {
    const sessionId = m.sessionId!;
    if (done.has(sessionId)) continue;
    done.add(sessionId);
    if (!there.has(sessionId)) continue;
    if (m.name === LEAD && sessionId === main) continue;
    await nameBrief(ctx, sessionId, room.projectId);
  }
}

/**
 * The linked room a session is a member of, among rooms read before (no
 * await here, so a caller checks and claims in the same synchronous step);
 * undefined when none is, or while rooms is off (an empty list: no check).
 */
export const roomOf = (store: TicketsStore, rooms: readonly RoomLite[], sessionId: string) =>
  rooms.find((room) => store.roomLink(room.id) && memberSessions(room).includes(sessionId));

/** A refusal naming the ticket a session is on through a room. */
export const onThroughRoom = (
  store: TicketsStore,
  projectId: string,
  ticketId: string,
  title: string,
) =>
  new VerbFailure(
    `the session is on ticket ${keyFor(store, projectId, ticketId)} already, as a member ` +
      `of the room "${title}"; unlink the room first (ticketId null)`,
  );

/** tickets.link for a room: links it (any status) or, with ticketId null, unlinks it. */
export async function linkRoom(
  ctx: VerbContext,
  store: TicketsStore,
  input: { projectId: string; roomId: string; ticketId: string | null },
): Promise<{ ticket: Ticket | null }> {
  const { projectId, roomId } = input;
  if (input.ticketId === null) {
    // No room lookup: a link to a room that is gone, or while rooms is off, can be dropped too.
    const current = store.roomLink(roomId);
    if (!current || store.projectOf(current.ticketId) !== projectId) return { ticket: null };
    store.unlinkRoom(roomId);
    upserted(ctx, store.get(current.ticketId)!);
    return { ticket: null };
  }
  const rooms = await roomsIn(ctx, projectId);
  if (!rooms) {
    throw new VerbFailure("the rooms feature is off; the user turns it on in Settings");
  }
  // Before the claim, so a failure links nothing; after the rooms, so no member is missing from it.
  const known = await sessionIds(ctx);
  const room = rooms.find((r) => r.id === roomId);
  if (!room) throw new VerbFailure(`there is no room "${roomId}" in project ${projectId}`);
  // After the await, every check and the claim in one synchronous step.
  const ticket = ticketIn(store, projectId, input.ticketId);
  const current = store.roomLink(room.id);
  if (current?.ticketId === ticket.id) return { ticket };
  if (current) {
    throw new VerbFailure(
      `the room is on ticket ${keyFor(store, projectId, current.ticketId)} already; ` +
        "unlink it first (ticketId null)",
    );
  }
  // One ticket per session: no member may be on another ticket directly.
  for (const m of room.members) {
    const on = m.name !== LEAD && m.sessionId ? store.linkOf(m.sessionId) : undefined;
    if (on && on.ticketId !== ticket.id) {
      throw new VerbFailure(
        `the room's member ${m.name} is on ticket ${keyFor(store, projectId, on.ticketId)} ` +
          "already; unlink that session first",
      );
    }
  }
  if (!store.linkRoom(room.id, ticket.id, randomUUID())) {
    throw new VerbFailure("the room was linked meanwhile, or the ticket was deleted");
  }
  await bindMembers(ctx, store, room, known);
  const linked = store.get(ticket.id);
  if (!linked) throw new VerbFailure(`the ticket ${ticket.key} was deleted`);
  upserted(ctx, linked);
  return { ticket: linked };
}

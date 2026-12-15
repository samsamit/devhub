// What rooms hears and tells (docs/specs/room-one-chat.md 3.3, 3.4). The
// lead is the person's one contact, so its plain turns are no news; a
// message for the person makes the lead's session unread instead. And the
// lead, not the person, hears when a member fails. Both run in rooms' own
// context, as the runtime hands it to the `on` handlers: rooms' doing, not
// the agent's whose post or failure set it off.

import type { HubEvent, VerbContext } from "@dev-hub/core";
import { LEAD, USER, type Message, type Room } from "./contract.ts";
import { call, flush, tellLead } from "./rooms.ts";
import { createRoomsStore } from "./store.ts";

/** A message for the person (not a crew change) marks the room's lead session unread. */
export async function messagePosted(event: HubEvent, ctx: VerbContext): Promise<void> {
  const { roomId, message } = event as unknown as { roomId: string; message: Message };
  if (message.to !== USER || message.change) return;
  // Only when it is new: the same message comes again only with a delivery, which it has none of.
  if (Object.keys(message.recipients).length > 0) return;
  if (!ctx.verb?.("sessions.markUnread")) return;
  const store = createRoomsStore(ctx.db);
  const room = store.get(roomId);
  // A room from before T-67 has no lead of its own: its row reads lastForYou instead.
  const lead = room?.members.find((m) => m.name === LEAD && !m.removedAt)?.sessionId;
  if (!room || !lead || !store.hasKey(roomId, LEAD)) return;
  // A lead whose session was deleted has nothing to mark.
  await call(ctx, "sessions.markUnread", { id: lead, unlessViewed: true }).catch(() => undefined);
}

/** The last status rooms saw of each member's session: one change of status, one message. */
const seen = new Map<string, string>();

/** Forgets the statuses seen (rooms' stop hook): the next start sees each session anew. */
export const forgetStatuses = () => seen.clear();

/** A member's session failed: its lead hears it once, through the room's queue. */
export async function sessionChanged(event: HubEvent, ctx: VerbContext): Promise<void> {
  const { session } = event as unknown as {
    session?: { id: string; parentId: string | null; status: string };
  };
  if (!session || session.parentId !== null) return;
  const before = seen.get(session.id);
  const store = createRoomsStore(ctx.db);
  const member = store.memberOfSession(session.id);
  if (!member) {
    seen.delete(session.id);
    return;
  }
  seen.set(session.id, session.status);
  // A failure of the lead shows to the person; one seen already is no new failure, nor is
  // the first sight of a session (after a restart: it failed before, and the lead was told).
  if (member.name === LEAD || session.status !== "error" || before === undefined) return;
  if (before === "error") return;
  const room = store.get(member.roomId)!;
  const about = `${member.name}'s session failed`;
  const told = tellLead(
    ctx,
    store,
    room,
    `${about}. Read its end with sessions_transcript, then send it on, replace it or tell ` +
      "the user.",
    about,
  );
  if (told) await flush(ctx, room.id);
}

/**
 * A member left the room, or the room closed: its session is the person's
 * again, so it may ask and its turns are news (`contact` all). In rooms' own
 * context: the room's lead may remove a member, but giving the session back
 * is rooms' doing, never the agent's call. Unchanged contacts change nothing.
 */
export async function roomChanged(event: HubEvent, ctx: VerbContext): Promise<void> {
  const { room } = event as unknown as { room: Room };
  if (!ctx.verb?.("sessions.setContact")) return;
  const store = createRoomsStore(ctx.db);
  const gone = room.members.filter(
    (m) =>
      m.sessionId &&
      (room.status === "closed" || m.removedAt) &&
      // The main lead joined before room leads isn't rooms' to change.
      (m.name !== LEAD || store.hasKey(room.id, LEAD)),
  );
  for (const m of gone) {
    await call(ctx, "sessions.setContact", { id: m.sessionId, contact: "all" }).catch(
      () => undefined,
    );
  }
}

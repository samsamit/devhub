// The rooms UI's pure state changes (D13, `live-data-ui`): one `apply` per
// store, fed hub events. Unchanged items keep their identity.

import { remove, upsert, type HubEvent, type ItemState } from "@dev-hub/core/client";
import type { Message, Room, RoomsEvent } from "../contract.ts";

/** Rooms by id, oldest first, from rooms.upserted and rooms.removed. */
export function applyRoomsEvent(state: ItemState<Room>, event: HubEvent): ItemState<Room> {
  const e = event as RoomsEvent;
  switch (e.type) {
    case "rooms.upserted":
      return upsert(state, e.room.id, e.room);
    case "rooms.removed":
      return remove(state, e.roomId);
    default:
      return state;
  }
}

/** One room's log by message id, in seq order, from rooms.message events for that room. */
export function applyMessageEvent(roomId: string) {
  return (state: ItemState<Message>, event: HubEvent): ItemState<Message> => {
    const e = event as RoomsEvent;
    if (e.type !== "rooms.message" || e.roomId !== roomId) return state;
    const next = upsert(state, e.message.id, e.message);
    if (next.ids === state.ids) return next;
    // A message that arrives out of order still takes its place by seq.
    const ids = [...next.ids].sort(
      (a, b) => (next.items.get(a)?.seq ?? 0) - (next.items.get(b)?.seq ?? 0),
    );
    return { ...next, ids };
  };
}

/** A session's status as rooms shows it on a member chip. */
export type MemberSession = {
  id: string;
  status: string;
  permissionMode: string;
  /** Its turn ended unseen (sessions' `unread`, T-56). */
  unread?: boolean;
  /** How it may reach the person (sessions' `contact`); set only when not `all`. */
  contact?: "asks" | "permissions";
  /** Its estimated cost so far (sessions' `estimatedCostUsd`): the room's cost re-reads on a change. */
  cost?: number;
};

type SessionsEvent =
  | {
      type: "sessions.upserted";
      session: Omit<MemberSession, "contact" | "cost"> & {
        parentId: string | null;
        contact?: "all" | "asks" | "permissions";
        estimatedCostUsd?: number | null;
      };
    }
  | { type: "sessions.removed"; id: string };

/** Top-level sessions' status, mode and unread, from sessions.upserted and sessions.removed. */
export function applySessionEvent(
  state: ItemState<MemberSession>,
  event: HubEvent,
): ItemState<MemberSession> {
  const e = event as SessionsEvent;
  if (e.type === "sessions.removed") return remove(state, e.id);
  if (e.type !== "sessions.upserted" || e.session.parentId !== null) return state;
  const { id, status, permissionMode } = e.session;
  const unread = e.session.unread === true;
  const contact = e.session.contact === "all" ? undefined : e.session.contact;
  const cost = e.session.estimatedCostUsd ?? undefined;
  const old = state.items.get(id);
  if (
    old?.status === status &&
    old.permissionMode === permissionMode &&
    (old.unread ?? false) === unread &&
    old.contact === contact &&
    old.cost === cost
  ) {
    return state;
  }
  return upsert(state, id, {
    id,
    status,
    permissionMode,
    ...(unread ? { unread } : {}),
    ...(contact ? { contact } : {}),
    ...(cost !== undefined ? { cost } : {}),
  });
}

/** A subsession and the session it is under. */
export type SessionParent = { id: string; parentId: string };

/** Each subsession's parent, so a subagent's request finds its member's room. */
export function applyParentEvent(
  state: ItemState<SessionParent>,
  event: HubEvent,
): ItemState<SessionParent> {
  const e = event as SessionsEvent;
  if (e.type === "sessions.removed") return remove(state, e.id);
  if (e.type !== "sessions.upserted" || e.session.parentId === null) return state;
  const { id, parentId } = e.session;
  return state.items.get(id)?.parentId === parentId ? state : upsert(state, id, { id, parentId });
}

/** Whether a room has messages waiting while it is open: Claude's usage limit holds them. */
export const waitsForLimit = (room: Room, messages: readonly Message[]) =>
  room.status === "open" && messages.some((m) => Object.values(m.recipients).includes("waiting"));

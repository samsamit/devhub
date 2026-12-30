// A room's state on its one-line sidebar row (docs/specs/room-one-chat.md 4),
// most urgent first: Needs you (the lead asks, or a permission waits in any of
// the room's sessions; a subagent's request turns its member waiting), Error
// (the lead failed: a member's failure is the lead's news), For you (the room
// is unread: the lead's session, which a message for the person marks), Working
// (any session runs), Paused (the loop guard), then quiet. A room the person
// stopped (T-118) reads Stopped after Needs you and Error: it waits for their message. A proposal from
// before T-67 keeps "Proposed". The session of a member who left has no other
// place in the sidebar (T-96): it waiting or unread shows here, its work doesn't.

import { useItemState } from "@dev-hub/core/client";
import { LEAD, type Room } from "../contract.ts";
import type { MemberSession } from "./apply.ts";
import { memberSessions } from "./data.ts";

export type RoomState = {
  kind:
    | "stopped"
    | "waiting"
    | "error"
    | "forYou"
    | "working"
    | "paused"
    | "proposed"
    | "quiet"
    | "closed";
};

/** The room's own lead session, when it has one. */
export const leadSessionOf = (room: Room): string | null =>
  room.members.find((m) => m.name === LEAD && !m.removedAt)?.sessionId ?? null;

/**
 * The room's state. `forYouFallback`: a message for the person waits unseen
 * (`Room.lastForYou`), read only for a room with no lead of its own (before T-67).
 */
export function roomState(
  room: Room,
  sessions: ReadonlyMap<string, MemberSession>,
  forYouFallback = false,
): RoomState {
  if (room.status === "closed") return { kind: "closed" };
  if (room.status === "proposed") return { kind: "proposed" };
  const leadId = leadSessionOf(room);
  const ids = [
    ...(leadId ? [leadId] : []),
    ...room.members.flatMap((m) =>
      m.sessionId && m.sessionId !== leadId && !m.removedAt ? [m.sessionId] : [],
    ),
  ];
  const live = ids.flatMap((id) => {
    const s = sessions.get(id);
    return s ? [s] : [];
  });
  const left = room.members.flatMap((m) => {
    const s = m.removedAt && m.sessionId ? sessions.get(m.sessionId) : undefined;
    return s ? [s] : [];
  });
  if ([...live, ...left].some((s) => s.status === "waiting")) return { kind: "waiting" };
  const lead = leadId ? sessions.get(leadId) : undefined;
  // A room with no lead of its own (before T-67) has no one else to hear of a member's failure.
  if (leadId ? lead?.status === "error" : live.some((s) => s.status === "error")) {
    return { kind: "error" };
  }
  if (room.status === "paused" && room.stoppedAt) return { kind: "stopped" };
  if ((leadId ? lead?.unread === true : forYouFallback) || left.some((s) => s.unread)) {
    return { kind: "forYou" };
  }
  if (live.some((s) => s.status === "running" || s.status === "starting")) {
    return { kind: "working" };
  }
  if (room.status === "paused") return { kind: "paused" };
  return { kind: "quiet" };
}

export function useRoomState(room: Room | undefined, forYouFallback: boolean): RoomState | null {
  const state = useItemState(memberSessions);
  return room ? roomState(room, state.items, forYouFallback) : null;
}

// Rooms in the sidebar's one tree: each proposed, open or paused room under
// its project (newest first), the closed ones folded into "Closed rooms (n)"
// at the project's end, and each room's member sessions claimed under it (its
// own lead's too) and folded in: they get no rows, the room's one line stands
// for them (docs/specs/room-one-chat.md 4). A ticket may claim a room in turn;
// a room that needs the person stays in view when its ticket is filtered out.

import type {
  ItemState,
  TreeClaim,
  TreeNode,
  TreeSnapshot,
  TreeSource,
} from "@dev-hub/core/client";
import type { Room } from "../contract.ts";
import type { MemberSession } from "./apply.ts";
import {
  memberSessions,
  retryRooms,
  roomsLoadState,
  roomsStore,
  startLoading,
  type Load,
} from "./data.ts";
import { roomState } from "./signal.ts";

/**
 * Whether the room needs the person now: they stopped it, a session of it waits, failed or
 * is unread, or it is a proposal. Those sessions keep in view themselves: a room that went with a hidden
 * ticket would leave them loose in the project (T-96).
 */
const needsPerson = (room: Room, sessions: ReadonlyMap<string, MemberSession>) => {
  const kind = roomState(room, sessions).kind;
  return (
    kind === "stopped" ||
    kind === "waiting" ||
    kind === "proposed" ||
    kind === "error" ||
    kind === "forYou"
  );
};

export const CLOSED = "rooms.closed";

/** The rooms' nodes and their members' claims. */
export function roomNodes(
  rooms: ItemState<Room>,
  sessions: ReadonlyMap<string, MemberSession> = new Map(),
): { nodes: TreeNode[]; claims: TreeClaim[] } {
  const nodes: TreeNode[] = [];
  const claims: TreeClaim[] = [];
  const closedIn = new Set<string>();
  for (const id of rooms.ids.toReversed()) {
    const room = rooms.items.get(id);
    if (!room) continue;
    const closed = room.status === "closed";
    if (closed) closedIn.add(room.projectId);
    nodes.push({
      kind: "room",
      id,
      parent: closed
        ? { kind: CLOSED, id: room.projectId }
        : { kind: "project", id: room.projectId },
      folds: true,
      ...(needsPerson(room, sessions) ? { keep: "view" as const } : {}),
    });
    for (const member of room.members) {
      // The room's lead too: its session is the room's own (docs/specs/room-lead.md).
      // One that left keeps its place here, never loose in the project (T-96).
      if (member.sessionId) {
        claims.push({
          child: { kind: "session", id: member.sessionId },
          parent: { kind: "room", id },
        });
      }
    }
  }
  for (const projectId of closedIn) {
    nodes.push({
      kind: CLOSED,
      id: projectId,
      parent: { kind: "project", id: projectId },
      order: 91,
    });
  }
  return { nodes, claims };
}

/**
 * What the nodes depend on: each room's project, whether it is closed and its
 * members' sessions. A delivered message changes a room but not this, so the
 * tree isn't rebuilt for it (D13).
 */
export function placementOf(
  rooms: ItemState<Room>,
  sessions: ReadonlyMap<string, MemberSession> = new Map(),
): string {
  return rooms.ids
    .map((id) => {
      const r = rooms.items.get(id);
      if (!r) return id;
      const members = r.members.map((m) => m.sessionId ?? "");
      return `${id}:${r.projectId}:${r.status}:${needsPerson(r, sessions)}:${members.join(",")}`;
    })
    .join("|");
}

let last:
  | {
      rooms: ItemState<Room>;
      sessions: ReadonlyMap<string, MemberSession>;
      placement: string;
      load: Load;
      snapshot: TreeSnapshot;
    }
  | undefined;

export const roomsSource: TreeSource = {
  id: "rooms.nodes",
  order: 20,
  subscribe: (listener) => {
    const offs = [
      roomsStore.subscribe(listener),
      roomsLoadState.subscribe(listener),
      memberSessions.subscribe(listener),
    ];
    return () => offs.forEach((off) => off());
  },
  getSnapshot: () => {
    const rooms = roomsStore.getState();
    const sessions = memberSessions.getState().items;
    const load = roomsLoadState.get();
    // Nothing it reads changed: no placement to work out (every session event asks).
    if (last?.rooms === rooms && last.sessions === sessions && last.load === load) {
      return last.snapshot;
    }
    const placement = placementOf(rooms, sessions);
    if (last?.placement === placement && last.load === load) {
      last = { ...last, rooms, sessions };
    } else {
      last = {
        rooms,
        sessions,
        placement,
        load,
        snapshot: {
          ...roomNodes(rooms, sessions),
          load: load.state === "error" ? { ...load, retry: retryRooms } : { state: load.state },
        },
      };
    }
    return last.snapshot;
  },
  start: startLoading,
};

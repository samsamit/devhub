// The room badge on sessions (docs/specs/room-one-chat.md 5.4): a room's
// session, or a subsession of one, names its room where a session shows on its
// own (Needs you's card, the session view's bar) and opens it. In the sidebar
// it shows nothing: the room folds its sessions in.

import {
  openView,
  useItem,
  useShownIn,
  type BadgeComponent,
  type ItemState,
} from "@dev-hub/core/client";
import { Button } from "@dev-hub/core/ui";
import { UsersIcon } from "lucide-react";
import { useCallback, useSyncExternalStore } from "react";
import type { Room } from "../contract.ts";
import type { SessionParent } from "./apply.ts";
import { roomsStore, sessionParents, useLoader } from "./data.ts";

/** The room this session works in, or worked in before it left, itself or through the session it is under; "" for none. */
export function roomOfSession(
  sessionId: string,
  rooms: ItemState<Room>,
  parents: ItemState<SessionParent>,
): string {
  const line = new Set<string>();
  for (let id = sessionId; id && !line.has(id); id = parents.items.get(id)?.parentId ?? "") {
    line.add(id);
  }
  for (const room of rooms.items.values()) {
    if (room.members.some((m) => m.sessionId && line.has(m.sessionId))) {
      return room.id;
    }
  }
  return "";
}

const subscribe = (listener: () => void) => {
  const offs = [roomsStore.subscribe(listener), sessionParents.subscribe(listener)];
  return () => offs.forEach((off) => off());
};

export const SessionRoomBadge: BadgeComponent = ({ id, passive }) =>
  passive ? null : <OpenRoom sessionId={id} />;

/** Opens the room beside the session, or in the center when the session isn't on screen. */
function OpenRoom({ sessionId }: { sessionId: string }) {
  useLoader();
  const read = useCallback(
    () => roomOfSession(sessionId, roomsStore.getState(), sessionParents.getState()),
    [sessionId],
  );
  const roomId = useSyncExternalStore(subscribe, read);
  const title = useItem(roomsStore, roomId, (r) => r?.title);
  const left = useItem(roomsStore, roomId, (r) =>
    Boolean(r?.members.some((m) => m.sessionId === sessionId && m.removedAt)),
  );
  const pane = useShownIn({ kind: "session", params: { id: sessionId } });
  if (!title) return null;
  return (
    <Button
      variant="outline"
      size="xs"
      className="max-w-48 font-normal"
      aria-label={`Open room ${title}${left ? ", which this session left" : ""}`}
      title={left ? `${title} (this session left the room)` : title}
      onClick={() =>
        openView({ kind: "room", params: { id: roomId } }, pane === "center" ? "right" : "center")
      }
    >
      <UsersIcon aria-hidden />
      <span className="truncate">{title}</span>
    </Button>
  );
}

// A room's actions on its sidebar row (T-43): one list for the right-click
// menu and the "…", and the dialogs they open, drawn once in the shell's
// background (not inside the row, whose tree would hear the dialog's keys).

import { errorText, observable, openView, useItem } from "@dev-hub/core/client";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  type RowAction,
} from "@dev-hub/core/ui";
import {
  CircleStopIcon,
  PanelRightIcon,
  PlayIcon,
  SquareArrowOutUpRightIcon,
  UsersIcon,
} from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import { LEAD, type Room } from "../contract.ts";
import type { MemberSession } from "./apply.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { closeRoom, resumeRoom, roomsStore } from "./data.ts";
import { SESSION_STATUS } from "./status.ts";

type RoomDialog = { kind: "close"; roomId: string } | { kind: "error"; message: string };

const dialog = observable<RoomDialog | null>(null);
const closeDialog = () => dialog.set(null);

/**
 * The room's crew, each with its session's state, opening that session on the
 * right (docs/specs/room-one-chat.md 4): its members aren't rows of their own.
 */
function crewActions(room: Room, sessions: ReadonlyMap<string, MemberSession>): RowAction[] {
  const items = (list: Room["members"]): RowAction[] =>
    list.flatMap((m) => {
      if (m.removedAt || !m.sessionId) return [];
      const sessionId = m.sessionId;
      const status = sessions.get(sessionId)?.status;
      const state = status ? SESSION_STATUS[status]?.label : undefined;
      const name = m.name === LEAD ? "Lead" : m.name;
      return [
        {
          type: "item" as const,
          label: state ? `${name} · ${state}` : name,
          onSelect: () => openView({ kind: "session", params: { id: sessionId } }, "right"),
        },
      ];
    });
  // The lead first, apart from the crew the row counts.
  const lead = items(room.members.filter((m) => m.name === LEAD));
  const crew = items(room.members.filter((m) => m.name !== LEAD));
  return lead.length > 0 && crew.length > 0
    ? [...lead, { type: "separator" }, ...crew]
    : [...lead, ...crew];
}

/** The room's own entries, with `others` (other features' entries) before Close room…. */
export function roomActions(
  room: Room,
  others: readonly RowAction[],
  sessions: ReadonlyMap<string, MemberSession> = new Map(),
): RowAction[] {
  const view = { kind: "room", params: { id: room.id } };
  const actions: RowAction[] = [
    {
      type: "item",
      label: "Open",
      icon: SquareArrowOutUpRightIcon,
      onSelect: () => openView(view, "center"),
    },
    {
      type: "item",
      label: "Open on the right",
      icon: PanelRightIcon,
      onSelect: () => openView(view, "right"),
    },
  ];
  if (room.status === "paused") {
    actions.push({
      type: "item",
      label: "Resume",
      icon: PlayIcon,
      onSelect: () =>
        void resumeRoom(room).catch((error: unknown) =>
          dialog.set({ kind: "error", message: errorText(error) }),
        ),
    });
  }
  const crew = crewActions(room, sessions);
  if (crew.length > 0) actions.push({ type: "sub", label: "Crew", icon: UsersIcon, items: crew });
  actions.push(...others);
  // A proposal is declined in Needs you; a closed room has nothing to close.
  if (room.status === "open" || room.status === "paused") {
    actions.push(
      { type: "separator" },
      {
        type: "item",
        label: "Close room…",
        icon: CircleStopIcon,
        destructive: true,
        afterClose: true,
        onSelect: () => dialog.set({ kind: "close", roomId: room.id }),
      },
    );
  }
  return actions;
}

/** The dialogs the rows' menus open; in the feature's `background`. */
export function RoomMenuDialogs() {
  const open = useSyncExternalStore(dialog.subscribe, dialog.get);
  const room = useItem(roomsStore, open?.kind === "close" ? open.roomId : "");
  // Switched off, the feature's UI goes: no dialog comes back when it is switched on.
  useEffect(() => () => dialog.set(null), []);
  if (open?.kind === "error") {
    return (
      <AlertDialog open onOpenChange={(o) => !o && closeDialog()}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>The room didn't change</AlertDialogTitle>
            <AlertDialogDescription>{open.message}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction>OK</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  }
  // Keyed and drawn only while open: each opening starts with no old refusal.
  if (!open || !room) return null;
  return (
    <ConfirmDialog
      key={room.id}
      open
      title={`Close the room “${room.title}”?`}
      description="Its members' sessions stop (never the lead's). Their transcripts and the room's log stay."
      action="Close room"
      run={() => closeRoom(room)}
      onClose={closeDialog}
    />
  );
}

// Rooms in the shell: its rooms in the sidebar's one tree (tree.ts, each with
// its members under it), the `room` view (a room or a proposal) and the
// `rooms.new` form, plus the New room command (in the palette, the sidebar's
// New button and a project's menu). Every proposal from before T-67 waiting
// for the person is a card in Needs you; a room the lead creates shows under
// its rooms.create call.

import { roomsContext } from "./context.ts";
import { defineFeatureUi, focusPane, openView, useItem } from "@dev-hub/core/client";
import type { RowAction } from "@dev-hub/core/ui";
import { PlusIcon, UsersIcon } from "lucide-react";
import { roomsStore } from "./data.ts";
import { proposalsKind } from "./needs-you.ts";
import { NewRoomView } from "./NewRoomView.tsx";
import { ProposeCall } from "./ProposalCard.tsx";
import { RoomMenuDialogs } from "./RoomMenus.tsx";
import { ClosedRoomsRow, NEW_ROOM, RoomRow } from "./RoomRows.tsx";
import { RoomView } from "./RoomView.tsx";
import { SessionRoomBadge } from "./SessionRoom.tsx";
import { CLOSED, roomsSource } from "./tree.ts";

const roomTitle = (title: string | undefined) => title ?? "Room";

/**
 * A ticket's New room with members…: the New room form, carrying the ticket.
 * Tickets' own Start in a room… starts one with only its lead at once. Left
 * out while the ticket has a room that isn't closed: one at a time (T-97).
 */
function ticketRoomActions(ticketId: string, item?: unknown): RowAction[] {
  const projectId = (item as { projectId?: unknown } | undefined)?.projectId;
  if (typeof projectId !== "string") return [];
  const { roomIds = [] } = item as { roomIds?: readonly string[] };
  const { items } = roomsStore.getState();
  if (roomIds.some((id) => (items.get(id)?.status ?? "closed") !== "closed")) return [];
  return [
    {
      type: "item",
      label: "New room with members…",
      icon: UsersIcon,
      onSelect: () => {
        openView({ ...NEW_ROOM, params: { projectId, ticketId } }, "center");
        focusPane("center");
      },
    },
  ];
}

export default defineFeatureUi({
  context: [roomsContext],
  needsYou: [proposalsKind],
  // A room's session names its room where it shows on its own (Needs you, its view).
  badges: [{ on: "session", Badge: SessionRoomBadge }],
  // New room with members… in a ticket's menus (docs/specs/room-members.md 7).
  itemActions: [{ on: "ticket", actions: ticketRoomActions }],
  background: [RoomMenuDialogs],
  toolViews: [
    { verb: "rooms.create", View: ProposeCall },
    // Old transcripts' proposals (before T-67).
    { verb: "rooms.propose", View: ProposeCall },
  ],
  sidebarTree: {
    sources: [roomsSource],
    rows: [
      { kind: "room", Row: RoomRow },
      { kind: CLOSED, Row: ClosedRoomsRow },
    ],
    rootActions: [
      {
        on: "project",
        order: 20,
        actions: (projectId) => [
          {
            type: "item",
            label: "New room…",
            icon: PlusIcon,
            onSelect: () => {
              openView({ ...NEW_ROOM, params: { projectId } }, "center");
              focusPane("center");
            },
          },
        ],
      },
    ],
  },
  views: [
    {
      kind: "room",
      title: (p) => roomTitle(roomsStore.getState().items.get(p.id ?? "")?.title),
      useTitle: (p) => roomTitle(useItem(roomsStore, p.id ?? "", (r) => r?.title)),
      View: RoomView,
    },
    { kind: "rooms.new", title: () => "New room", View: NewRoomView },
  ],
  commands: [
    {
      id: "rooms.new",
      title: "New room",
      group: "Rooms",
      order: 5,
      keywords: ["team", "agents", "crew"],
      // In the sidebar's New menu, after a session and a ticket.
      create: { label: "Room", icon: UsersIcon, order: 20 },
      run: () => {
        openView(NEW_ROOM, "center");
        focusPane("center");
      },
    },
  ],
});

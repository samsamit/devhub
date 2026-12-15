// Tickets in the shell: its tickets in the sidebar's one tree (tree.ts, each
// with its rooms and sessions under it; the board button on a project's row),
// the `ticket` view (the ticket page), the `tickets.board` view (a project's
// board), the dialogs (hosted once, in the background), the New ticket
// command (in the palette, the sidebar's New button and a project's menu),
// the ticket's key as a badge on its sessions, and Link to ticket… in a
// session's menus.

import { ticketsContext } from "./context.ts";
import { defineFeatureUi, openView, useItem } from "@dev-hub/core/client";
import { PlusIcon, SquareKanbanIcon, TicketIcon } from "lucide-react";
import { RoomTicketBadge, TicketBadge } from "./badge.tsx";
import { BoardView } from "./BoardView.tsx";
import { projectsStore, ticketsStore } from "./data.ts";
import { boardView, openDialog, TicketDialogs } from "./dialogs.tsx";
import { BoardPreview } from "./board-preview.tsx";
import { CardPreview, PagePreview, RowPreview } from "./previews.tsx";
import { DoneRow, ProjectBoard, TicketRow } from "./TicketRows.tsx";
import { DONE, ticketsSource } from "./tree.ts";
import { TicketView } from "./TicketView.tsx";
import { ticketsMentions } from "./mentions.tsx";
import { pageTicketActions, roomTicketActions, sessionTicketActions } from "./link.ts";

const titleOf = (t: { key: string; title: string } | undefined) =>
  t ? `${t.key} ${t.title}` : "Ticket";
const boardTitle = (name: string | undefined) => (name ? `${name} · Board` : "Board");

export default defineFeatureUi({
  // Live mentions (docs/specs/mentions.md): a ticket's key in a chat is its chip.
  mentions: ticketsMentions,
  context: [ticketsContext],
  // Settings draws these beside the card, row, page and board forms, from the unsaved draft.
  customisationPreviews: [
    { name: "card", Preview: CardPreview },
    { name: "row", Preview: RowPreview },
    { name: "page", Preview: PagePreview },
    { name: "board", Preview: BoardPreview },
  ],
  sidebarTree: {
    sources: [ticketsSource],
    rows: [
      { kind: "ticket", Row: TicketRow },
      { kind: DONE, Row: DoneRow },
    ],
    rootActions: [
      {
        on: "project",
        order: 10,
        actions: (projectId) => [
          {
            type: "item",
            label: "New ticket…",
            icon: PlusIcon,
            afterClose: true,
            onSelect: () => openDialog({ kind: "new", projectId }),
          },
          {
            type: "item",
            label: "Open board",
            icon: SquareKanbanIcon,
            onSelect: () => openView(boardView(projectId)),
          },
        ],
      },
    ],
  },
  views: [
    {
      kind: "ticket",
      title: (p) => titleOf(ticketsStore.getState().items.get(p.id ?? "")),
      useTitle: (p) => titleOf(useItem(ticketsStore, p.id ?? "")),
      View: TicketView,
    },
    {
      kind: "tickets.board",
      title: (p) => boardTitle(projectsStore.getState().items.get(p.projectId ?? "")?.name),
      useTitle: (p) => boardTitle(useItem(projectsStore, p.projectId ?? "", (x) => x?.name)),
      View: BoardView,
    },
  ],
  commands: [
    {
      id: "tickets.new",
      title: "New ticket",
      group: "Tickets",
      order: 0,
      keywords: ["task", "issue", "work"],
      // In the sidebar's New menu, after a session.
      create: { label: "Ticket", icon: TicketIcon, order: 10 },
      run: () => openDialog({ kind: "new" }),
    },
  ],
  background: [TicketDialogs],
  // Link to ticket… in a session's menus (T-38).
  itemActions: [
    { on: "session", actions: sessionTicketActions },
    { on: "room", actions: roomTicketActions },
    { on: "page", actions: pageTicketActions },
  ],
  badges: [
    { on: "session", Badge: TicketBadge },
    { on: "room", Badge: RoomTicketBadge },
    { on: "project", Badge: ProjectBoard },
  ],
});

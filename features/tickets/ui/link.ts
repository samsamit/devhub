// The menu entries for linking a session (T-38), a room or a page (T-43) to a
// ticket, added to their features' menus through `itemActions` on "session",
// "room" and "page" (the sidebar rows' "…" and right-click, the session view's
// header). They open the ticket picker in dialogs.tsx; where a session stands
// is `sessionLink` (data.ts), a room's ticket is the one listing it, and a
// page carries its own.

import { errorText } from "@dev-hub/core/client";
import type { RowAction } from "@dev-hub/core/ui";
import { LinkIcon, TicketIcon, UnlinkIcon } from "lucide-react";
import {
  linkPage,
  roomsStore,
  sessionLink,
  sessionsStore,
  ticketsStore,
  unlinkRoom,
  unlinkSession,
} from "./data.ts";
import { openDialog } from "./dialogs.tsx";

/**
 * The session's menu entries: Link to ticket… on a top-level session (Move to
 * another ticket… and Unlink once it is on one); none on a subsession, which
 * is on its parent's ticket. Whether it is top-level is read from the
 * owner's summary when the menu passes it, else from the tickets' copy; a
 * session neither knows gets nothing.
 */
export function sessionTicketActions(sessionId: string, item?: unknown): RowAction[] {
  const own = item as { parentId?: string | null } | undefined;
  const parentId =
    own && "parentId" in own
      ? own.parentId
      : sessionsStore.getState().items.get(sessionId)?.parentId;
  if (parentId !== null) return [];
  const link = sessionLink(sessionId);
  const pick: RowAction = {
    type: "item",
    label: link.kind === "direct" ? "Move to another ticket…" : "Link to ticket…",
    icon: link.kind === "direct" ? TicketIcon : LinkIcon,
    afterClose: true,
    onSelect: () => openDialog({ kind: "pick", sessionId }),
  };
  if (link.kind !== "direct") return [pick];
  const { ticket } = link;
  return [
    pick,
    {
      type: "item",
      label: `Unlink from ${ticket.key}`,
      icon: UnlinkIcon,
      // A refusal opens the picker with its reason (a menu has nowhere to say it).
      onSelect: () =>
        void unlinkSession(ticket, sessionId).catch((error: unknown) =>
          openDialog({ kind: "pick", sessionId, error: errorText(error) }),
        ),
    },
  ];
}

/** What a room's or a page's owner passes: enough to name it and find its project. */
type Owned = { projectId?: string; title?: string };

/**
 * A room's entries: Link to ticket… while it is on none, else Unlink from it
 * (a linked room moves only by unlinking first). Its project and title are
 * read from the rooms feature's item when the menu passes it, else from the
 * tickets' copy; a room neither knows gets nothing.
 */
export function roomTicketActions(roomId: string, item?: unknown): RowAction[] {
  const own = item as Owned | undefined;
  const lite = roomsStore.getState().items.get(roomId);
  const projectId = own?.projectId ?? lite?.projectId;
  const title = own?.title ?? lite?.title ?? "the room";
  if (!projectId) return [];
  const ticket = [...ticketsStore.getState().items.values()].find((t) =>
    t.roomIds.includes(roomId),
  );
  const target = { kind: "room" as const, id: roomId, projectId, title };
  if (!ticket) {
    return [
      {
        type: "item",
        label: "Link to ticket…",
        icon: LinkIcon,
        afterClose: true,
        onSelect: () => openDialog({ kind: "pickFor", target }),
      },
    ];
  }
  return [
    {
      type: "item",
      label: `Unlink from ${ticket.key}`,
      icon: UnlinkIcon,
      onSelect: () =>
        void unlinkRoom(ticket, roomId).catch((error: unknown) =>
          openDialog({ kind: "pickFor", target, error: errorText(error) }),
        ),
    },
  ];
}

/**
 * A page's entries, from the pages feature's item (a page links through
 * pages.link): Link to ticket… while it is on none, else Move to another
 * ticket… and Unlink from it. Nothing without the item.
 */
export function pageTicketActions(pageId: string, item?: unknown): RowAction[] {
  const page = item as (Owned & { ticket?: { id: string; key: string } | null }) | undefined;
  if (!page?.projectId) return [];
  const { projectId } = page;
  const ticket = page.ticket ?? null;
  const target = {
    kind: "page" as const,
    id: pageId,
    projectId,
    title: page.title ?? "the page",
    ticketId: ticket?.id ?? null,
  };
  const pick: RowAction = {
    type: "item",
    label: ticket ? "Move to another ticket…" : "Link to ticket…",
    icon: ticket ? TicketIcon : LinkIcon,
    afterClose: true,
    onSelect: () => openDialog({ kind: "pickFor", target }),
  };
  if (!ticket) return [pick];
  return [
    pick,
    {
      type: "item",
      label: `Unlink from ${ticket.key}`,
      icon: UnlinkIcon,
      onSelect: () =>
        void linkPage(projectId, pageId, null).catch((error: unknown) =>
          openDialog({ kind: "pickFor", target, error: errorText(error) }),
        ),
    },
  ];
}

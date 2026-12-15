// The session badge (spec 8.5): a session with a ticket, or a subsession of
// one, shows the ticket's key wherever sessions show. Passive in the Sessions
// tree (it sits inside the row's button, so it is a plain span); a button in
// the session view's info bar, opening the ticket page beside the session.
// It starts the tickets loader itself and reads only its own session's entry
// of the session-to-ticket index, which changes only when a link does (D13).
// Under its own ticket in the sidebar's tree it shows nothing: the ticket row
// above already says it, and the row's title needs the room.

import {
  openView,
  useItem,
  useShownIn,
  type BadgeComponent,
  type ItemState,
} from "@dev-hub/core/client";
import type { Ticket } from "../contract.ts";
import { Button } from "@dev-hub/core/ui";
import { createContext, useContext, useSyncExternalStore } from "react";
import { sessionTicketsStore, ticketsStore, useLoader } from "./data.ts";
import { ticketView } from "./dialogs.tsx";

/** The ticket whose rows of work a tree row sits under (TicketRow provides it). */
export const UnderTicket = createContext<string | null>(null);

export const TicketBadge: BadgeComponent = ({ id, passive }) => {
  useLoader();
  const ticketId = useItem(sessionTicketsStore, id, (s) => s?.ticketId ?? "");
  const key = useItem(ticketsStore, ticketId, (t) => t?.key);
  const title = useItem(ticketsStore, ticketId, (t) => t?.title);
  const under = useContext(UnderTicket);
  if (!key || (passive && under === ticketId)) return null;
  // Plain muted text, as a group row shows its project: a pill's border and padding
  // cost the session's title most of its few letters in the sidebar.
  if (passive) {
    return (
      <span
        className="shrink-0 font-mono text-xs font-normal text-muted-foreground tabular-nums"
        title={title}
      >
        {key}
      </span>
    );
  }
  return <OpenTicket sessionId={id} ticketId={ticketId} label={key} title={title} />;
};

/** The info bar's badge: opens the ticket beside the session (Alt-click: in its place). */
function OpenTicket(props: { sessionId: string; ticketId: string; label: string; title?: string }) {
  const { sessionId, ticketId, label, title } = props;
  const pane = useShownIn({ kind: "session", params: { id: sessionId } });
  const beside = pane === "right" ? "center" : "right";
  return (
    <Button
      variant="outline"
      size="xs"
      aria-label={`Open ticket ${label}`}
      title={`${label} ${title ?? ""}\nAlt-click opens it in place of the session.`}
      onClick={(e) => openView(ticketView(ticketId), e.altKey ? (pane ?? "center") : beside)}
      className="font-mono font-normal"
    >
      {label}
    </Button>
  );
}

/** The ticket a room is linked to, or "" for none. */
export function ticketOfRoom(tickets: ItemState<Ticket>, roomId: string): string {
  for (const t of tickets.items.values()) if (t.roomIds.includes(roomId)) return t.id;
  return "";
}

/**
 * The room badge (T-37): a room linked to a ticket shows its key where rooms
 * show one, e.g. a proposal's card in Needs you; a button opening the ticket
 * in the right pane. It re-renders only when the room's ticket changes.
 */
export const RoomTicketBadge: BadgeComponent = ({ id, passive }) => {
  useLoader();
  const ticketId = useSyncExternalStore(ticketsStore.subscribe, () =>
    ticketOfRoom(ticketsStore.getState(), id),
  );
  const key = useItem(ticketsStore, ticketId, (t) => t?.key);
  const title = useItem(ticketsStore, ticketId, (t) => t?.title);
  if (!key) return null;
  if (passive) {
    return (
      <span className="shrink-0 font-mono text-xs text-muted-foreground" title={title}>
        {key}
      </span>
    );
  }
  return (
    <Button
      variant="outline"
      size="xs"
      aria-label={`Open ticket ${key}`}
      title={`${key} ${title ?? ""}`}
      onClick={() => openView(ticketView(ticketId), "right")}
      className="font-mono font-normal"
    >
      {key}
    </Button>
  );
};

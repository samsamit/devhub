// A ticket's row in the sidebar (T-12, T-19): the project's `tickets/row`
// layout (its card's until set, `useRowDoc`) drawn by the one ticket renderer
// (layout.tsx), which fits it to the row's own width.

import type { Button } from "@dev-hub/core/ui";
import type { ComponentProps } from "react";
import type { Ticket } from "../contract.ts";
import { TicketLayout } from "./layout.tsx";
import { useRowDoc, type RowDoc } from "./views.ts";

/**
 * A ticket's sidebar row. `doc` draws a draft instead of the project's
 * (Settings' preview); the rest of the props go to the Button.
 */
export function SidebarTicket({
  ticket,
  doc: draft,
  ...button
}: { ticket: Ticket; doc?: RowDoc } & ComponentProps<typeof Button>) {
  const stored = useRowDoc(ticket.projectId);
  return <TicketLayout ticket={ticket} doc={draft ?? stored} place="row" {...button} />;
}

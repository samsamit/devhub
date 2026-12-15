// A ticket's card (spec 8.3, T-19): the project's card layout drawn by the
// one ticket renderer (layout.tsx). Every part is display-only, so nothing
// interactive nests in the clickable element. Also the ticket's one action
// list, for its row menus and the page's "…" menu.

import { nameLabel, openCustomisation, openView, useItem, type PaneId } from "@dev-hub/core/client";
import { cn, type RowAction } from "@dev-hub/core/ui";
import {
  ArrowRightLeftIcon,
  LinkIcon,
  PanelRightIcon,
  PencilIcon,
  PlusIcon,
  Settings2Icon,
  SquareArrowOutUpRightIcon,
  Trash2Icon,
} from "lucide-react";
import type { ComponentProps } from "react";
import type { Ticket } from "../contract.ts";
import { moveTicket, projectsStore, ticketsStore } from "./data.ts";
import { openDialog, ticketView } from "./dialogs.tsx";
import { liveSource, TicketLayout } from "./layout.tsx";
import { structureNow, useCardDoc, type CardDoc } from "./views.ts";

export {
  CARD_BADGES,
  CardMarks,
  itemText,
  liveSource,
  Part,
  sourceTitle,
  TONE_CLASS,
} from "./layout.tsx";

/**
 * Whether dev-hub may change this part of the ticket (title, state, a field):
 * always on a local or detached ticket; on a synced one when the source owns
 * it and lets dev-hub write it there first (`source.writes`), or doesn't own it.
 */
export function canChange(ticket: Ticket, part: string): boolean {
  // A field an enrichment fills is its command's alone (enrichment.md 5).
  if (fillerOf(ticket, part)) return false;
  const source = liveSource(ticket);
  if (!source) return true;
  const owned = part === "title" || part === "state" || source.owns.fields.includes(part);
  return !owned || source.writes.includes(part);
}

/** The enrichment that fills this field of the ticket, if one does. */
export const fillerOf = (ticket: Ticket, field: string) =>
  ticket.enriched?.find((e) => e.fields.includes(field));

/**
 * The card's box, around the card and its "…": solid, a little above the column behind it.
 * It takes the hover fill too, so the whole card lights up, not only its button.
 */
export const CARD_BOX =
  "rounded-lg border bg-card pe-1 text-card-foreground shadow-sm transition-colors hover:bg-muted";

/**
 * A ticket's card on the board (and in Settings' preview): the project's card
 * layout (`doc` draws a draft instead), drawn by the one ticket renderer
 * (layout.tsx). It reads its own ticket's facts, so a condition re-renders
 * only its own card, and listens to the ticket's sessions only while a
 * condition tests them. `compact` is the board's density. The rest of the
 * props go to the Button (the board's drag listeners, the click).
 */
export function TicketCard({
  doc: draft,
  compact = false,
  className,
  ...props
}: { doc?: CardDoc; compact?: boolean } & Omit<
  ComponentProps<typeof TicketLayout>,
  "doc" | "place" | "rowGap"
>) {
  const stored = useCardDoc(props.ticket.projectId);
  // The gaps name Item's own size, or its gap-0 wins. Less padding at the end: the
  // "…" button's room is there already.
  return (
    <TicketLayout
      {...props}
      doc={draft ?? stored}
      place="card"
      rowGap={compact ? "group-data-[size=xs]/item:gap-1" : "group-data-[size=xs]/item:gap-1.5"}
      className={cn(compact ? "py-2 ps-2.5 pe-1" : "py-3 ps-3 pe-1.5", className)}
    />
  );
}

/** Subscribes to its own ticket only. */
export const useTicket = (id: string) => useItem(ticketsStore, id);

/**
 * What can be done to a ticket. `open` adds opening it (the section's rows);
 * `pane` is where a new session opens. Items that open a dialog run once the
 * menu has closed, so the dialog keeps the focus.
 */
export function ticketActions(
  ticket: Ticket,
  options: {
    open: boolean;
    run: (action: Promise<unknown>) => void;
    pane: PaneId;
    /** Adds "Customise tickets…" for the ticket's project (the page's menu). */
    customise?: boolean;
    /** Other features' entries for the ticket (`itemActions` on "ticket"), e.g. Work in a room…. */
    extra?: readonly RowAction[];
  },
): RowAction[] {
  type Item = Extract<RowAction, { type: "item" }>;
  const dialog = (label: string, icon: Item["icon"], open: () => void): Item => ({
    type: "item",
    label,
    icon,
    afterClose: true,
    onSelect: open,
  });
  const opening: RowAction[] = [
    {
      type: "item",
      label: "Open",
      icon: SquareArrowOutUpRightIcon,
      onSelect: () => openView(ticketView(ticket.id)),
    },
    {
      type: "item",
      label: "Open on the right",
      icon: PanelRightIcon,
      onSelect: () => openView(ticketView(ticket.id), "right"),
    },
    { type: "separator" },
  ];
  return [
    ...(options.open ? opening : []),
    dialog("New session…", PlusIcon, () =>
      openDialog({ kind: "session", ticketId: ticket.id, pane: options.pane }),
    ),
    dialog("Link session…", LinkIcon, () => openDialog({ kind: "link", ticketId: ticket.id })),
    ...(options.extra ?? []),
    // A synced ticket's title and state are its source's: changed here only where it writes them.
    ...(canChange(ticket, "state") ? [moveTo(ticket, options.run)] : []),
    ...(canChange(ticket, "title")
      ? [dialog("Rename…", PencilIcon, () => openDialog({ kind: "rename", ticketId: ticket.id }))]
      : []),
    ...(options.customise ? [customiseAction(ticket.projectId)] : []),
    { type: "separator" },
    {
      ...dialog("Delete…", Trash2Icon, () => openDialog({ kind: "delete", ticketId: ticket.id })),
      destructive: true,
    },
  ];
}

function moveTo(ticket: Ticket, run: (action: Promise<unknown>) => void): RowAction {
  return {
    type: "sub",
    label: "Move to",
    icon: ArrowRightLeftIcon,
    items: structureNow(ticket.projectId).states.map((s) => ({
      type: "item" as const,
      label: s.name === ticket.state ? `${nameLabel(s.name)} (here)` : nameLabel(s.name),
      disabled: s.name === ticket.state,
      onSelect: () => run(moveTicket(ticket, s.name)),
    })),
  };
}

/**
 * "Customise tickets…": the project's ticket structure, card and page in
 * core's generic form (Settings, Project settings), scrolled to the structure.
 */
export function customiseAction(projectId: string): RowAction {
  return {
    type: "item",
    label: "Customise tickets…",
    icon: Settings2Icon,
    afterClose: true,
    onSelect: () =>
      openCustomisation({
        project: projectId,
        label: projectsStore.getState().items.get(projectId)?.name,
        feature: "tickets",
        name: "structure",
      }),
  };
}

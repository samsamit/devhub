// Tickets' rows in the sidebar's one tree: a ticket (its row, T-12, opening the
// ticket page; its rooms and sessions under it), a project's "Done (n)"
// folder, and on each project's row its board button (the way to every
// ticket the sidebar leaves out) and the marks other
// features give a project's tickets (a Linear team). Each row subscribes to
// its own ticket (D13).

import {
  errorText,
  openView,
  TREE_ITEM,
  useIds,
  useItem,
  useShownIn,
  useTreeExpanded,
  type TreeRowProps,
  itemActionsFor,
  useItemActions,
} from "@dev-hub/core/client";
import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  RowMenus,
  cn,
} from "@dev-hub/core/ui";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import { UnderTicket } from "./badge.tsx";
import { BoardButton, ProjectMarks } from "./BoardView.tsx";
import { ticketActions, useTicket } from "./card.tsx";
import { projectsStore, projectTicketsStore, summariesStore, useLoader } from "./data.ts";
import { ticketView } from "./dialogs.tsx";
import { SidebarTicket } from "./row.tsx";
import { DONE } from "./tree.ts";
import { useFollowSidebar } from "./views.ts";

export function TicketRow({ id, count, children }: TreeRowProps) {
  // Other features' entries for a ticket (rooms: New room with members…).
  const others = useItemActions("ticket");
  const ticket = useTicket(id);
  const shown = useShownIn(ticketView(id)) !== null;
  // Folded at first, the card's summary saying how its sessions stand, unless
  // one of them runs or needs the person (T-16).
  const busy = useItem(summariesStore, id, (s) => s?.active === true);
  const [open, setOpen] = useTreeExpanded(`ticket:${id}`, busy);
  const [error, setError] = useState<string>();
  if (!ticket) return null;
  const run = (action: Promise<unknown>) => {
    setError(undefined);
    action.catch((e: unknown) => setError(errorText(e)));
  };
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <RowMenus
        label={`${ticket.key} ${ticket.title}`}
        overlay
        // The chevron and "…" stay on the title's line while the card runs to two or three.
        className="items-start"
        actions={() =>
          ticketActions(ticket, {
            open: true,
            run,
            pane: "center",
            extra: itemActionsFor(others, ticket.id, ticket),
          })
        }
      >
        {count > 0 ? (
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              className="shrink-0 text-muted-foreground aria-expanded:bg-transparent aria-expanded:hover:bg-muted"
              aria-label={
                open ? `Hide the work on ${ticket.key}` : `Show the work on ${ticket.key}`
              }
            >
              <ChevronRightIcon className={cn("transition-transform", open && "rotate-90")} />
            </Button>
          </CollapsibleTrigger>
        ) : (
          <span className="size-6 shrink-0" />
        )}
        <SidebarTicket
          {...{ [TREE_ITEM]: "" }}
          data-expanded={count > 0 ? open : undefined}
          ticket={ticket}
          aria-current={shown ? "page" : undefined}
          onClick={(e) => openView(ticketView(id), e.altKey ? "right" : "center")}
        />
      </RowMenus>
      {error && (
        <p role="alert" className="ps-7 text-xs text-status-danger">
          {error}
        </p>
      )}
      {children ? (
        <CollapsibleContent>
          {/* Its sessions' ticket badges stay quiet here: this row says it. */}
          <UnderTicket.Provider value={id}>{children}</UnderTicket.Provider>
        </CollapsibleContent>
      ) : null}
    </Collapsible>
  );
}

export function DoneRow({ id, count, children }: TreeRowProps) {
  const [open, setOpen] = useTreeExpanded(`${DONE}:${id}`, false);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <Button
          {...{ [TREE_ITEM]: "" }}
          data-expanded={open}
          variant="ghost"
          size="sm"
          className="h-7 w-full justify-start gap-1 px-1 text-xs font-normal text-muted-foreground aria-expanded:bg-transparent aria-expanded:hover:bg-muted"
        >
          <ChevronRightIcon className={cn("transition-transform", open && "rotate-90")} />
          Done ({count})
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  );
}

/** On a project's row: the marks of its tickets and, once it has tickets, its board. */
export function ProjectBoard({ id }: { id: string; passive: boolean }) {
  useLoader();
  const withTickets = useIds(projectTicketsStore).includes(id);
  const name = useItem(projectsStore, id, (p) => p?.name);
  if (!withTickets) return null;
  return (
    <>
      <FollowSidebar projectId={id} />
      <ProjectMarks projectId={id} passive={false} />
      <BoardButton projectId={id} name={name ?? "the project"} />
    </>
  );
}

/** Keeps what decides which of the project's tickets the tree lists loaded and live. */
function FollowSidebar({ projectId }: { projectId: string }) {
  useFollowSidebar(projectId);
  return null;
}

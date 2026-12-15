// A ticket's Pages tab (docs/specs/ticket-page.md 5, through core's tab outlet):
// its pages, the latest change first, each opening beside the ticket's page.
// The tab shows while the ticket has a page; its mark is the count.

import { openView, useItem, type PaneId } from "@dev-hub/core/client";
import { Button, cn, PAGE_COLUMN } from "@dev-hub/core/ui";
import { FileTextIcon } from "lucide-react";
import { usePagesLoad, pagesStore, useTicketPageIds } from "./data.ts";
import { pageView } from "./rows.tsx";
import { ago, exactTime } from "./time.ts";

/** The tab's hook: whether the ticket has a page. */
export function useHasPages(ticketId: string): boolean {
  usePagesLoad();
  return useTicketPageIds(ticketId).length > 0;
}

/** The tab's mark: how many pages. */
export function PagesCount({ id }: { id: string; passive: boolean }) {
  const n = useTicketPageIds(id).length;
  return n > 0 ? <span className="text-xs text-muted-foreground tabular-nums">{n}</span> : null;
}

export function TicketPages({ id, pane }: { id: string; pane: PaneId }) {
  usePagesLoad();
  const ids = useTicketPageIds(id);
  const beside: PaneId = pane === "center" ? "right" : "center";
  return (
    <section aria-label="Pages" className={cn(PAGE_COLUMN, "flex flex-col gap-1 px-4 py-6")}>
      {ids.length === 0 ? (
        <p className="text-sm text-muted-foreground">No pages yet.</p>
      ) : (
        // The rows' icons line up with the column; their hover goes a little past it.
        <ul className="-mx-1.5 flex min-w-0 flex-col gap-1">
          {ids.map((pageId) => (
            <PageLine key={pageId} id={pageId} pane={beside} />
          ))}
        </ul>
      )}
    </section>
  );
}

function PageLine({ id, pane }: { id: string; pane: PaneId }) {
  const page = useItem(pagesStore, id);
  if (!page) return null;
  return (
    <li className="flex min-w-0">
      <Button
        variant="ghost"
        size="sm"
        className="h-8 w-full min-w-0 justify-start gap-2 px-1.5 font-normal"
        title={`${page.title}\nOpens beside the ticket.`}
        onClick={() => openView(pageView(page.projectId, id), pane)}
      >
        <FileTextIcon className="text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-start">{page.title}</span>
        <span className="shrink-0 text-xs text-muted-foreground" title={exactTime(page.updatedAt)}>
          {ago(page.updatedAt, Date.now())}
        </span>
      </Button>
    </li>
  );
}

// Pages' rows in the sidebar's one tree: a page (opening its view, its
// actions on right-click and behind "…") and a project's "Pages (n)" folder.

import {
  openView,
  itemActionsFor,
  TREE_ITEM,
  useItem,
  useItemActions,
  useShownIn,
  useTreeExpanded,
  type TreeRowProps,
} from "@dev-hub/core/client";
import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  RowMenus,
  cn,
} from "@dev-hub/core/ui";
import { ChevronRightIcon, FileTextIcon } from "lucide-react";
import { pagesStore } from "./data.ts";
import { pageActions } from "./PageMenus.tsx";
import { FOLDER, PAGE } from "./tree.ts";

export const pageView = (projectId: string, id: string) => ({
  kind: PAGE,
  params: { projectId, id },
});

export function PageRow({ id }: TreeRowProps) {
  const page = useItem(pagesStore, id);
  const shown = useShownIn(pageView(page?.projectId ?? "", id)) !== null;
  const others = useItemActions("page");
  if (!page) return null;
  return (
    <RowMenus
      label={page.title}
      overlay
      actions={() => {
        // Read at the moment the menu opens.
        const now = pagesStore.getState().items.get(id) ?? page;
        return pageActions(now, itemActionsFor(others, id, now));
      }}
    >
      <span className="size-6 shrink-0" />
      <Button
        {...{ [TREE_ITEM]: "" }}
        variant="ghost"
        size="sm"
        className="h-7 min-w-0 flex-1 justify-start gap-2 px-1.5 font-normal"
        aria-current={shown ? "page" : undefined}
        title={`${page.title}\nAlt-click opens it in the right pane.`}
        onClick={(e) => openView(pageView(page.projectId, id), e.altKey ? "right" : "center")}
      >
        <FileTextIcon className="text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-start">{page.title}</span>
      </Button>
    </RowMenus>
  );
}

export function PagesFolderRow({ id, count, children }: TreeRowProps) {
  const [open, setOpen] = useTreeExpanded(`${FOLDER}:${id}`, false);
  // Its pages may all sit under their tickets.
  if (count === 0) return null;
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
          Pages ({count})
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  );
}

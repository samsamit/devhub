// A project's "Elsewhere" node in the sidebar tree: Claude Code sessions in
// its folder that dev-hub didn't start. Collapsed at first; its list loads
// when it opens, and again each time it opens.

import { openView, TREE_ITEM, useItem, useShownIn, useTreeExpanded } from "@dev-hub/core/client";
import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Skeleton,
  cn,
} from "@dev-hub/core/ui";
import { ChevronRightIcon, TerminalIcon } from "lucide-react";
import { useEffect } from "react";
import {
  externalStore,
  fullTime,
  refreshExternal,
  relativeTime,
  useExternalList,
} from "./external-data.ts";
import { openTrigger, paneOf } from "./section-state.ts";
import { ELSEWHERE } from "./sidebar.ts";

export function ElsewhereNode({ projectId }: { projectId: string }) {
  const [open, setOpen] = useTreeExpanded(`${ELSEWHERE}:${projectId}`, false);
  const list = useExternalList(projectId);
  const count = list.ids?.length;
  // Asked again each time it opens, from a click or the tree's keys.
  useEffect(() => {
    if (open) refreshExternal(projectId);
  }, [open, projectId]);

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="flex min-w-0 items-center">
        <CollapsibleTrigger asChild>
          <Button
            {...{ [TREE_ITEM]: "" }}
            data-expanded={open}
            variant="ghost"
            size="sm"
            title="Claude Code sessions in this folder that dev-hub didn't start: the terminal, the desktop app or another tool."
            className={cn(
              openTrigger,
              "h-7 min-w-0 flex-1 justify-start gap-1 px-1 text-xs font-normal text-muted-foreground",
            )}
          >
            <ChevronRightIcon
              className={cn("shrink-0 transition-transform", open && "rotate-90")}
            />
            <span className="truncate">Elsewhere</span>
            {count !== undefined ? (
              <span className="tabular-nums" aria-label={`${count} sessions`}>
                ({count})
              </span>
            ) : null}
          </Button>
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent>
        <ElsewhereList projectId={projectId} list={list} />
      </CollapsibleContent>
    </Collapsible>
  );
}

function ElsewhereList({
  projectId,
  list,
}: {
  projectId: string;
  list: ReturnType<typeof useExternalList>;
}) {
  if (list.state === "error" && !list.ids) {
    return (
      <div className="flex flex-col items-start gap-1 py-1 ps-7 pe-2">
        <p role="alert" className="text-xs text-destructive">
          Couldn't read the sessions: {list.message}
        </p>
        <Button variant="outline" size="xs" onClick={() => refreshExternal(projectId)}>
          Retry
        </Button>
      </div>
    );
  }
  if (!list.ids) {
    return (
      <div className="flex flex-col gap-1 py-1 ps-7 pe-2" aria-busy="true">
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="h-4 w-1/2" />
      </div>
    );
  }
  if (list.ids.length === 0) {
    return (
      <p className="py-1 ps-7 pe-2 text-xs text-muted-foreground">
        No other Claude Code sessions in this folder.
      </p>
    );
  }
  return (
    <ul className="flex flex-col">
      {list.ids.map((id) => (
        <ElsewhereRow key={id} id={id} projectId={projectId} />
      ))}
    </ul>
  );
}

function ElsewhereRow({ id, projectId }: { id: string; projectId: string }) {
  const session = useItem(externalStore, id);
  const ref = { kind: "sessions.external", params: { claudeSessionId: id, projectId } };
  const shown = useShownIn(ref) !== null;
  if (!session) return null;
  const detail = [
    session.title,
    `Last active ${fullTime(session.updatedAt)}`,
    session.gitBranch ? `Branch ${session.gitBranch}` : null,
    "Read-only. Alt-click opens it in the right pane.",
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <li className="flex min-w-0">
      <span className="size-6 shrink-0" />
      <Button
        variant="ghost"
        size="sm"
        aria-current={shown ? "page" : undefined}
        title={detail}
        onClick={(e) => openView(ref, paneOf(e))}
        className="h-7 min-w-0 flex-1 justify-start gap-2 px-1.5 font-normal"
      >
        <TerminalIcon className="shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-start">{session.title}</span>
        <span className="shrink-0 text-xs text-muted-foreground">
          {relativeTime(session.updatedAt)}
        </span>
      </Button>
    </li>
  );
}

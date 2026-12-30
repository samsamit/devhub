// The `pages.page` view (docs/specs/pages.md 4): a line saying who wrote the
// page, when it changed and its ticket, then the page in its frame, as tall as
// its content so the pane scrolls it and keeps the reader's place on each save.

import {
  callVerb,
  errorText,
  itemActionsFor,
  openView,
  useItem,
  useItemActions,
  type PaneId,
} from "@dev-hub/core/client";
import {
  ActionsMenu,
  Alert,
  AlertAction,
  AlertDescription,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertTitle,
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Skeleton,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@dev-hub/core/ui";
import { LinkIcon, Trash2Icon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { revealAction } from "./reveal.ts";
import type { PageItem } from "./apply.ts";
import { deletePage, loadPage, pagesStore, retryPages, usePagesLoad } from "./data.ts";
import { LinkChatDialog, PageChats } from "./PageChats.tsx";
import { PageFrame } from "./PageFrame.tsx";
import { SectionTargets } from "./SectionTargets.tsx";
import type { SectionBox } from "../template.ts";
import { ago, exactTime } from "./time.ts";

export function PageView({ params }: { params: Record<string, string>; pane: PaneId }) {
  const id = params.id ?? "";
  const projectId = params.projectId ?? "";
  const list = usePagesLoad();
  const page = useItem(pagesStore, id);
  const [failed, setFailed] = useState<string | null>(null);
  const missing = page === undefined;
  const needsHtml = !missing && page.html === null;
  const fetchPage = useCallback(() => {
    setFailed(null);
    loadPage(projectId, id).catch((error) => setFailed(errorText(error)));
  }, [projectId, id]);
  // The list brings pages without HTML; a page opened by id may not be listed yet.
  useEffect(() => {
    if (needsHtml || (missing && list.state === "ready")) fetchPage();
  }, [needsHtml, missing, list.state, fetchPage]);

  if (failed !== null && !page) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>No such page</EmptyTitle>
          <EmptyDescription>
            {/^no page/i.test(failed) ? "It was deleted, or it is in another project." : failed}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" size="sm" onClick={fetchPage}>
            Retry
          </Button>
        </EmptyContent>
      </Empty>
    );
  }
  if (!page) {
    if (list.state === "error") {
      return (
        <Alert className="m-4 w-auto">
          <AlertTitle>Pages didn't load</AlertTitle>
          <AlertDescription>{list.message}</AlertDescription>
          <AlertAction>
            <Button size="sm" variant="outline" onClick={retryPages}>
              Retry
            </Button>
          </AlertAction>
        </Alert>
      );
    }
    return <Skeleton className="m-4 h-40" />;
  }
  return <PageBody page={page} failed={failed} retry={fetchPage} />;
}

const LINK_ERROR = "The link didn't change";

function PageBody({
  page,
  failed,
  retry,
}: {
  page: PageItem;
  failed: string | null;
  retry: () => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [escaped, setEscaped] = useState<"back" | "stopped" | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [linking, setLinking] = useState(false);
  // What the header's actions couldn't do: change a link, show the page's file.
  const [actionError, setActionError] = useState<{ title: string; message: string } | null>(null);
  // A link that went through clears only a link's error, never the reveal's.
  const onLinkError = (message: string | null) =>
    setActionError((shown) =>
      message !== null
        ? { title: LINK_ERROR, message }
        : shown?.title === LINK_ERROR
          ? null
          : shown,
    );
  const [boxes, setBoxes] = useState<readonly SectionBox[]>([]);
  const onAnchor = useCallback((top: number) => {
    scroller.current?.scrollTo({ top, behavior: "smooth" });
  }, []);
  const onEscape = useCallback((stopped: boolean) => setEscaped(stopped ? "stopped" : "back"), []);
  return (
    <div className="flex size-full min-h-0 flex-col">
      <PageMeta
        page={page}
        onDelete={() => setConfirm(true)}
        onLink={() => setLinking(true)}
        onLinkError={onLinkError}
        onRevealError={(message) =>
          setActionError({ title: "The page's file couldn't be shown", message })
        }
      />
      {actionError && (
        <Alert className="mx-4 mt-3 w-auto">
          <AlertTitle>{actionError.title}</AlertTitle>
          <AlertDescription>{actionError.message}</AlertDescription>
          <AlertAction>
            <Button size="sm" variant="outline" onClick={() => setActionError(null)}>
              Dismiss
            </Button>
          </AlertAction>
        </Alert>
      )}
      {escaped && (
        <Alert className="mx-4 mt-3 w-auto">
          <AlertTitle>
            {escaped === "stopped"
              ? "This page keeps trying to open another address, so dev-hub stopped showing it."
              : "This page tried to open another address; dev-hub stopped it."}
          </AlertTitle>
          <AlertDescription>
            Pages run no scripts and load nothing; links open in a new tab. Ask the agent to fix the
            page.
          </AlertDescription>
          {escaped === "back" && (
            <AlertAction>
              <Button size="sm" variant="outline" onClick={() => setEscaped(null)}>
                Dismiss
              </Button>
            </AlertAction>
          )}
        </Alert>
      )}
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
        {page.html === null ? (
          failed !== null ? (
            <Alert className="m-4 w-auto">
              <AlertTitle>The page didn't load</AlertTitle>
              <AlertDescription>{failed}</AlertDescription>
              <AlertAction>
                <Button size="sm" variant="outline" onClick={retry}>
                  Retry
                </Button>
              </AlertAction>
            </Alert>
          ) : (
            <Skeleton className="m-4 h-40" />
          )
        ) : (
          <div className="relative">
            <PageFrame
              html={page.html}
              title={page.title}
              files={page.files}
              onAnchor={onAnchor}
              onEscape={onEscape}
              onSections={setBoxes}
            />
            <SectionTargets page={page} html={page.html} boxes={boxes} />
          </div>
        )}
      </div>
      <DeletePage page={page} open={confirm} onOpenChange={setConfirm} />
      <LinkChatDialog page={page} open={linking} onOpenChange={setLinking} onError={onLinkError} />
    </div>
  );
}

function useSessionTitle(id: string | null): string | null {
  const [title, setTitle] = useState<string | null>(null);
  useEffect(() => {
    if (!id) return;
    let live = true;
    callVerb<{ sessions: { id: string; title: string }[] }>("sessions.list", {})
      .then(({ sessions }) => live && setTitle(sessions.find((s) => s.id === id)?.title ?? null))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [id]);
  return title;
}

function PageMeta({
  page,
  onDelete,
  onLink,
  onLinkError,
  onRevealError,
}: {
  page: PageItem;
  onDelete: () => void;
  onLink: () => void;
  onLinkError: (message: string | null) => void;
  onRevealError: (message: string) => void;
}) {
  const by = useSessionTitle(page.updatedBy);
  const others = useItemActions("page");
  // A minute's tick keeps "2 minutes ago" true while the page sits open.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => setNow(Date.now()), [page.updatedAt]);
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-4 py-2 text-xs text-muted-foreground">
      <span className="min-w-0 truncate">
        {"An agent's page"}
        {page.updatedBy && by ? (
          <>
            {" · by "}
            <Button
              variant="link"
              size="xs"
              className="h-auto px-0 text-xs text-muted-foreground"
              onClick={() =>
                openView({ kind: "session", params: { id: page.updatedBy! } }, "right")
              }
            >
              {by}
            </Button>
          </>
        ) : null}
      </span>
      <span aria-hidden>·</span>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="shrink-0">Updated {ago(page.updatedAt, now)}</span>
        </TooltipTrigger>
        <TooltipContent>
          {exactTime(page.updatedAt)}, revision {page.revision}
        </TooltipContent>
      </Tooltip>
      {page.ticket && (
        <>
          <span aria-hidden>·</span>
          <Button
            variant="link"
            size="xs"
            className="h-auto px-0 text-xs text-muted-foreground"
            title={`Open ticket ${page.ticket.key}`}
            onClick={() => openView({ kind: "ticket", params: { id: page.ticket!.id } }, "center")}
          >
            {page.ticket.key}
          </Button>
        </>
      )}
      {page.chats.length > 0 && (
        <>
          <span aria-hidden>·</span>
          <PageChats page={page} onError={onLinkError} />
        </>
      )}
      <span className="flex-1" />
      <ActionsMenu
        label="Page actions"
        actions={() => [
          revealAction(page, onRevealError),
          { type: "separator" },
          {
            type: "item",
            label: "Link to a chat…",
            icon: LinkIcon,
            afterClose: true,
            onSelect: onLink,
          },
          // Other features' entries (Link to ticket…), then Delete last.
          ...itemActionsFor(others, page.id, page),
          { type: "separator" },
          {
            type: "item",
            label: "Delete page…",
            icon: Trash2Icon,
            destructive: true,
            afterClose: true,
            onSelect: onDelete,
          },
        ]}
      />
    </div>
  );
}

export function DeletePage({
  page,
  open,
  onOpenChange,
}: {
  page: PageItem;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete the page “{page.title}”?</AlertDialogTitle>
          <AlertDialogDescription>
            The page and its link to {page.ticket ? page.ticket.key : "any ticket"} go. Agents can't
            bring it back. This can't be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p className="text-sm text-status-danger">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={busy}
            onClick={(e) => {
              e.preventDefault();
              setBusy(true);
              setError(null);
              deletePage(page.projectId, page.id)
                .then(() => onOpenChange(false))
                .catch((err) => setError(errorText(err)))
                .finally(() => setBusy(false));
            }}
          >
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

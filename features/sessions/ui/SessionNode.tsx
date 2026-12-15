// One session row in the sidebar tree, with its subsessions nested below and
// its actions on right-click and behind "…". A top-level row drags into and
// out of its project's groups. Drawn outside the tree (under the lead's entry,
// T-65), a top-level row names its project.

import { useDraggable } from "@dnd-kit/core";
import {
  TREE_NODE,
  itemActionsFor,
  useBadges,
  useItem,
  useItemActions,
  useShownIn,
  useTreeBranch,
  useTreeExpanded,
  type ItemActions,
} from "@dev-hub/core/client";
import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  RowMenus,
  cn,
  type RowAction,
} from "@dev-hub/core/ui";
import {
  ChevronRightIcon,
  CircleStopIcon,
  FolderIcon,
  FolderInputIcon,
  FolderMinusIcon,
  MailIcon,
  MailOpenIcon,
  FolderPlusIcon,
  PanelRightIcon,
  PencilIcon,
  SquareArrowOutUpRightIcon,
  Trash2Icon,
  UserPenIcon,
} from "lucide-react";
import { useState } from "react";
import type { SessionSummary } from "../chat.ts";
import type { SessionTree } from "./apply.ts";
import {
  groupsStore,
  moveToGroup,
  projectNamesStore,
  renameSession,
  requestJumpIn,
  sessionsStore,
  stopSession,
} from "./data.ts";
import { progressDetail, progressLine } from "./progress.tsx";
import { SessionProviderDot } from "./ProviderNote.tsx";
import { RenameField } from "./RenameField.tsx";
import { shortcutText } from "./shortcut-text.ts";
import {
  confirming,
  newGroup,
  openSession,
  openTrigger,
  paneOf,
  renaming,
  run,
  useIsRenaming,
} from "./section-state.ts";
import { nodeId } from "./sidebar.ts";
import { StatusIcon, UnreadDot, canStopSession, isWorking, statusLabel } from "./status.tsx";
import { markRead, markUnread } from "./unread-data.ts";
import { showsUnread } from "./unread.ts";
import { TREE_KEYS } from "./tree-nav.ts";

/**
 * The row's menu; `keys`: the tree's keys reach the row, so the menu names
 * them (not under the lead's entry, outside the tree, T-65).
 */
function sessionActions(
  session: SessionSummary,
  others: readonly ItemActions[],
  keys: boolean,
): RowAction[] {
  const key = (k: string) => (keys ? { shortcut: k } : {});
  const { id } = session;
  const node = nodeId("session", id);
  const actions: RowAction[] = [
    {
      type: "item",
      label: "Open",
      icon: SquareArrowOutUpRightIcon,
      ...key(TREE_KEYS.open),
      onSelect: () => openSession(id),
    },
    {
      type: "item",
      label: "Open on the right",
      icon: PanelRightIcon,
      ...key(TREE_KEYS.openRight),
      onSelect: () => openSession(id, "right"),
    },
    { type: "separator" },
    {
      type: "item",
      label: "Rename…",
      icon: PencilIcon,
      ...key(TREE_KEYS.rename),
      afterClose: true,
      onSelect: () => renaming.set(node),
    },
  ];
  if (session.parentId === null) {
    const groups = groupsStore.getState();
    // Only its own project's groups: a group holds one project's sessions.
    const own = groups.ids.filter((gid) => groups.items.get(gid)?.projectId === session.projectId);
    actions.push({
      type: "sub",
      label: "Move to group",
      icon: FolderInputIcon,
      items: [
        ...own.flatMap((gid): RowAction[] => {
          const group = groups.items.get(gid);
          if (!group) return [];
          return [
            {
              type: "item",
              label: gid === session.groupId ? `${group.name} (here)` : group.name,
              icon: FolderIcon,
              disabled: gid === session.groupId,
              onSelect: () => run(moveToGroup(id, gid)),
            },
          ];
        }),
        ...(own.length > 0 ? [{ type: "separator" } as const] : []),
        {
          type: "item",
          label: "New group…",
          icon: FolderPlusIcon,
          onSelect: () => newGroup(session.projectId, id),
        },
      ],
    });
    if (session.groupId !== null) {
      actions.push({
        type: "item",
        label: "Remove from group",
        icon: FolderMinusIcon,
        onSelect: () => run(moveToGroup(id, null)),
      });
    }
  }
  if (session.parentId === null) {
    // Unread is a top-level session's alone (T-56).
    actions.push(
      session.unread
        ? {
            type: "item",
            label: "Mark as read",
            icon: MailOpenIcon,
            onSelect: () => run(markRead(id)),
          }
        : {
            type: "item",
            label: "Mark as unread",
            icon: MailIcon,
            onSelect: () => run(markUnread(id)),
          },
    );
  }
  if (session.kind === "subagent") {
    actions.push({
      type: "item",
      label: "Jump in",
      icon: UserPenIcon,
      onSelect: () => {
        requestJumpIn(id);
        openSession(id);
      },
    });
  }
  if (canStopSession(session)) {
    actions.push({
      type: "item",
      label: "Stop",
      icon: CircleStopIcon,
      onSelect: () => run(stopSession(id)),
    });
  }
  // Other features' entries (Link to ticket…), then Delete last.
  actions.push(
    ...itemActionsFor(others, id, session),
    { type: "separator" },
    {
      type: "item",
      label: "Delete…",
      icon: Trash2Icon,
      ...key(TREE_KEYS.delete),
      destructive: true,
      afterClose: true,
      onSelect: () => confirming.set({ kind: "session", id }),
    },
  );
  return actions;
}

/** A session's row and its subsessions; the element around it carries its tree node. */
export function SessionNode({ id, tree }: { id: string; tree: SessionTree }) {
  const session = useItem(sessionsStore, id);
  const shownIn = useShownIn({ kind: "session", params: { id } });
  const kids = tree.children.get(id) ?? [];
  const node = nodeId("session", id);
  const [initiallyOpen] = useState(
    () => session !== undefined && (isWorking(session.status) || session.status === "waiting"),
  );
  const [open, setOpen] = useTreeExpanded(node, initiallyOpen);
  const isRenaming = useIsRenaming(node);
  const drag = useDraggable({ id: node, disabled: !session || session.parentId !== null });
  const badges = useBadges("session");
  const others = useItemActions("session");
  // Under the lead's entry (T-65): the tree's keys don't reach it, and a top-level row names its project.
  const inBranch = useTreeBranch() !== null;
  const outside = inBranch && session?.parentId === null;
  const projectName = useItem(
    projectNamesStore,
    outside ? (session?.projectId ?? "") : "",
    (p) => p?.name,
  );
  if (!session) return null;

  const stands = session.status === "waiting" || isWorking(session.status);
  const unread = showsUnread(session);
  const status = statusLabel(session.status);
  const subagent = session.kind === "subagent";
  // A running subagent says what it is doing, under its title.
  const doing = subagent ? progressLine(session) : null;

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <RowMenus
        label={session.title}
        overlay
        actions={() =>
          sessionActions(sessionsStore.getState().items.get(id) ?? session, others, !inBranch)
        }
      >
        {kids.length > 0 ? (
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              className={openTrigger}
              aria-label={
                open
                  ? `Hide subsessions of ${session.title}`
                  : `Show subsessions of ${session.title}`
              }
            >
              <ChevronRightIcon className={cn("transition-transform", open && "rotate-90")} />
            </Button>
          </CollapsibleTrigger>
        ) : (
          <span className="size-6 shrink-0" />
        )}
        {isRenaming ? (
          <RenameField
            initial={session.title}
            label="Rename session"
            onDone={(title) => {
              renaming.set(null);
              if (title !== null) run(renameSession(id, title));
            }}
          />
        ) : (
          <Button
            ref={drag.setNodeRef}
            {...drag.listeners}
            data-tree-item
            data-expanded={kids.length > 0 ? open : undefined}
            variant="ghost"
            size="sm"
            aria-current={shownIn ? "page" : undefined}
            title={`${session.title}${projectName ? ` · ${projectName}` : ""}\n${status}. Alt-click${inBranch ? "" : ` or ${shortcutText(TREE_KEYS.openRight)}`} opens it in the right pane.`}
            onClick={(e) => openSession(id, paneOf(e))}
            className={cn(
              "h-7 min-w-0 flex-1 justify-start gap-2 px-1.5 font-normal",
              drag.isDragging && "opacity-50",
            )}
          >
            <StatusIcon status={session.status} />
            <span className="sr-only">{status}:</span>
            {subagent && session.agentType ? (
              <span className="shrink-0 text-xs text-muted-foreground">{session.agentType}</span>
            ) : null}
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-start",
                (stands || unread) && "font-medium",
              )}
            >
              {session.title}
            </span>
            {/* Yields to the title, and to "Needs you" on a narrow sidebar: the tooltip names it too. */}
            {projectName && session.status !== "waiting" ? (
              <span className="max-w-2/5 min-w-6 shrink truncate text-xs text-muted-foreground">
                {projectName}
              </span>
            ) : null}
            {/* Where a session at work runs, once there are two providers (T-15). */}
            {stands ? <SessionProviderDot session={session} /> : null}
            {/* Other features' badges: passive, as they sit inside the row's button. */}
            {badges.map((ItemBadge, i) => (
              <ItemBadge key={i} id={id} passive />
            ))}
            {unread ? <UnreadDot /> : null}
            {session.status === "waiting" ? (
              <span className="shrink-0 text-xs font-medium text-status-waiting">{status}</span>
            ) : null}
          </Button>
        )}
      </RowMenus>
      {doing ? (
        <p
          className="-mt-0.5 mb-0.5 truncate ps-13 pe-2 text-xs text-muted-foreground"
          title={`${doing}\n${progressDetail(session)}`}
        >
          {doing}
        </p>
      ) : null}
      {kids.length > 0 ? (
        <CollapsibleContent>
          <ul className="ms-3 flex flex-col border-s ps-1">
            {kids.map((kid) => (
              <li key={kid} {...{ [TREE_NODE]: nodeId("session", kid) }}>
                <SessionNode id={kid} tree={tree} />
              </li>
            ))}
          </ul>
        </CollapsibleContent>
      ) : null}
    </Collapsible>
  );
}

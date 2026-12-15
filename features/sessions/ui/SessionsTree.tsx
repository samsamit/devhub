// Sessions' rows in the sidebar's one tree: a group (one project's folder of
// sessions), a top-level session (with its subsessions), and a project's
// "Elsewhere". The wrap around the whole tree holds what spans rows: drag
// and drop (sessions into and out of groups, groups to reorder, both within
// a project; the row menus do the same from the keyboard), the last failed
// action, the delete confirmation and sessions' own keys (tree-keys.ts).

import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  openView,
  TREE_ITEM,
  useItem,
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
  type RowAction,
} from "@dev-hub/core/ui";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  FolderIcon,
  MailOpenIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from "react";
import { buildTree, placementKey, type SessionTree } from "./apply.ts";
import { ConfirmDelete } from "./ConfirmDelete.tsx";
import { groupsStore, moveToGroup, renameGroup, reorderGroups, sessionsStore } from "./data.ts";
import { ElsewhereNode } from "./ElsewhereNode.tsx";
import { RenameField } from "./RenameField.tsx";
import {
  confirming,
  failure,
  openTrigger,
  renaming,
  run,
  useIsRenaming,
  useValue,
} from "./section-state.ts";
import { SessionNode } from "./SessionNode.tsx";
import { dropAction, GROUP, nodeId, parseNodeId, placedOwn, stepGroup } from "./sidebar.ts";
import { StatusIcon, UnreadCount } from "./status.tsx";
import { markGroupRead, unreadIn, useUnreadCount } from "./unread-data.ts";
import { onTreeKeyDown } from "./tree-keys.ts";
import { TREE_KEYS } from "./tree-nav.ts";

// --- The subsession tree ---------------------------------------------------------

let built: { key: string; tree: SessionTree } | undefined;

/** Sessions' own tree (subsessions under their parents), rebuilt only when a session moves. */
function readTree(): SessionTree {
  const state = sessionsStore.getState();
  const key = placementKey(state);
  if (built?.key !== key) built = { key, tree: buildTree(state) };
  return built.tree;
}

const useSessionTree = () => useSyncExternalStore(sessionsStore.subscribe, readTree, readTree);

// --- Drag and drop -------------------------------------------------------------------

/** What is being dragged, for the drop targets' highlight. */
const DraggingContext = createContext<string | null>(null);

/** Whether dropping what's being dragged on `target` would do something. */
function useCanDrop(target: string): boolean {
  const dragging = useContext(DraggingContext);
  if (!dragging) return false;
  return (
    dropAction(
      dragging,
      target,
      sessionsStore.getState().items,
      groupsStore.getState(),
      placedOwn,
    ) !== null
  );
}

function DragLabel({ node }: { node: string }) {
  const parsed = parseNodeId(node);
  const session = useItem(sessionsStore, parsed?.kind === "session" ? parsed.id : "");
  const group = useItem(groupsStore, parsed?.kind === GROUP ? parsed.id : "");
  const label = session?.title ?? group?.name ?? "";
  return (
    <div className="flex max-w-60 items-center gap-2 rounded-md border bg-popover px-2 py-1 text-sm text-popover-foreground shadow-md">
      {group ? <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" /> : null}
      {session ? <StatusIcon status={session.status} /> : null}
      <span className="truncate">{label}</span>
    </div>
  );
}

/** Around the whole tree: drag and drop, the last failed action, the delete dialog and sessions' keys. */
export function SessionsWrap({ children }: { children: ReactNode }) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const [dragging, setDragging] = useState<string | null>(null);
  const error = useValue(failure);

  const onDragStart = (event: DragStartEvent) => setDragging(String(event.active.id));
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setDragging(null);
    const action = dropAction(
      active.id,
      over?.id,
      sessionsStore.getState().items,
      groupsStore.getState(),
      placedOwn,
    );
    if (action?.verb === "moveToGroup") run(moveToGroup(action.id, action.groupId));
    if (action?.verb === "reorderGroups") run(reorderGroups(action.ids));
  };

  return (
    <>
      {error ? (
        <div className="flex min-w-0 items-start gap-1 px-2">
          <p role="alert" className="min-w-0 flex-1 text-xs break-words text-destructive">
            {error}
          </p>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Dismiss"
            title="Dismiss"
            onClick={() => failure.set(null)}
          >
            <XIcon />
          </Button>
        </div>
      ) : null}
      <DndContext
        sensors={sensors}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragCancel={() => setDragging(null)}
      >
        <DraggingContext.Provider value={dragging}>
          {/* Keys pressed on sessions' rows bubble here first; not an interactive element itself. */}
          <div onKeyDown={onTreeKeyDown}>{children}</div>
        </DraggingContext.Provider>
        <DragOverlay dropAnimation={null} className="cursor-grabbing **:cursor-grabbing">
          {dragging ? <DragLabel node={dragging} /> : null}
        </DragOverlay>
      </DndContext>
      <ConfirmDelete />
    </>
  );
}

// --- Rows ------------------------------------------------------------------------------

/** A top-level session: drags into its project's groups, and takes drops (into its group). */
export function SessionRow({ id }: TreeRowProps) {
  const tree = useSessionTree();
  const node = nodeId("session", id);
  const drop = useDroppable({ id: node });
  const canDrop = useCanDrop(node);
  return (
    <div
      ref={drop.setNodeRef}
      className={cn("rounded-md", drop.isOver && canDrop && "bg-sidebar-accent ring-1 ring-ring")}
    >
      <SessionNode id={id} tree={tree} />
    </div>
  );
}

/** A project's sessions from outside dev-hub. */
export function ElsewhereRow({ id }: TreeRowProps) {
  return <ElsewhereNode projectId={id} />;
}

/** One of a project's groups, with its sessions (the tree's children) under it. */
export function GroupRow({ id, count, children }: TreeRowProps) {
  const group = useItem(groupsStore, id);
  const node = nodeId(GROUP, id);
  const [open, setOpen] = useTreeExpanded(node, true);
  const isRenaming = useIsRenaming(node);
  const drop = useDroppable({ id: node });
  const drag = useDraggable({ id: node });
  const canDrop = useCanDrop(node);
  const unread = useUnreadCount(group?.projectId ?? "", id);
  if (!group) return null;

  const actions = (): RowAction[] => {
    const groups = groupsStore.getState();
    const up = stepGroup(groups, id, -1);
    const down = stepGroup(groups, id, 1);
    return [
      {
        type: "item",
        label: "Rename…",
        icon: PencilIcon,
        shortcut: TREE_KEYS.rename,
        afterClose: true,
        onSelect: () => renaming.set(node),
      },
      ...(unreadIn(groupsStore.getState().items.get(id)?.projectId ?? "", id) > 0
        ? [
            {
              type: "item",
              label: "Mark all as read",
              icon: MailOpenIcon,
              onSelect: () => run(markGroupRead(id)),
            } as const,
          ]
        : []),
      {
        type: "item",
        label: "New session…",
        icon: PlusIcon,
        onSelect: () =>
          openView({
            kind: "sessions.new",
            params: { projectId: group.projectId, groupId: id },
          }),
      },
      { type: "separator" },
      {
        type: "item",
        label: "Move up",
        icon: ArrowUpIcon,
        disabled: !up,
        onSelect: () => up && run(reorderGroups(up)),
      },
      {
        type: "item",
        label: "Move down",
        icon: ArrowDownIcon,
        disabled: !down,
        onSelect: () => down && run(reorderGroups(down)),
      },
      { type: "separator" },
      {
        type: "item",
        label: "Delete group…",
        icon: Trash2Icon,
        shortcut: TREE_KEYS.delete,
        destructive: true,
        afterClose: true,
        onSelect: () => confirming.set({ kind: "group", id }),
      },
    ];
  };

  return (
    <div
      ref={drop.setNodeRef}
      className={cn(
        "flex flex-col rounded-md",
        drop.isOver && canDrop && "bg-sidebar-accent ring-1 ring-ring",
      )}
    >
      <Collapsible open={open} onOpenChange={setOpen}>
        <RowMenus label={`group ${group.name}`} actions={actions} overlay>
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              className={openTrigger}
              aria-label={open ? `Collapse group ${group.name}` : `Expand group ${group.name}`}
            >
              <ChevronRightIcon className={cn("transition-transform", open && "rotate-90")} />
            </Button>
          </CollapsibleTrigger>
          {isRenaming ? (
            <RenameField
              initial={group.name}
              label="Rename group"
              onDone={(name) => {
                renaming.set(null);
                if (name) run(renameGroup(id, name));
              }}
            />
          ) : (
            <Button
              ref={drag.setNodeRef}
              {...drag.listeners}
              {...{ [TREE_ITEM]: "" }}
              data-expanded={open}
              variant="ghost"
              size="sm"
              title={`${group.name}: drag to reorder groups`}
              onClick={() => setOpen(!open)}
              className={cn(
                "h-7 min-w-0 flex-1 justify-start gap-1.5 px-1 text-xs font-medium text-muted-foreground",
                drag.isDragging && "opacity-50",
              )}
            >
              <FolderIcon className="shrink-0" />
              <span className="min-w-0 flex-1 truncate text-start">{group.name}</span>
              {unread > 0 ? <UnreadCount count={unread} /> : null}
              <span className="shrink-0 tabular-nums" aria-label={`${count} sessions`}>
                {count}
              </span>
            </Button>
          )}
        </RowMenus>
        <CollapsibleContent>
          {children ?? (
            <p className="py-1 ps-7 pe-2 text-xs text-muted-foreground">
              Drag sessions here, or use a session's “Move to group”.
            </p>
          )}
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

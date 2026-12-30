// The `tickets.board` view (spec 8.2, T-51, T-66): one project's tickets laid
// out as a tree of containers (board-tree.ts), placed by board-tree-layout.ts.
// A group lays its containers side by side (row) or stacked (column); a card
// list lays its cards the same way, side by side wrapping them in a grid. A
// container has a header (a name, a colour, a count, a WIP limit that warns in
// words) and folds when its collapse allows: a stacked list inside a side by
// side parent into a narrow strip, anything else into its header line. A
// folded container mounts no card and still takes a drop. The person's folds
// are remembered per project under `dev-hub.tickets.board.v2`, by container key.
//
// A card moves by dragging it to a list whose rule pins one state, or by "Move
// to" in its menu; it changes list only when `tickets.upserted` arrives, so a
// failed move leaves it where it was and the error shows above the board. A
// list with another rule takes no drop and says why, in words, while a card is
// over it. The target is the smallest list under the pointer: a refusing list
// never hands the card to the container around it.
//
// The board is its own scroll container, and never a scroller in a scroller
// (T-36). Side by side, the board scrolls sideways only and each top-level
// container scrolls down on its own under its header (a stacked list at the
// top mounts only the cards near its scroll position). Stacked, the board
// scrolls both ways in one place, the top-level headers stuck to its left.
// Below the top, a list mounts its first cards and "Show n more".
//
// D13: the layout keeps every container and every list's ids while they don't
// change (stableTree), and a component per list is memoized on them, so a
// ticket changing re-renders its own card and the lists whose ids changed; a
// change that moves no ticket between lists draws nothing again. A group's
// shell reads the tree and draws again with any change to it.

import {
  refocus,
  type Run,
  type Look,
  LookContext,
  type Tree,
  noIds,
  noKids,
  type Target,
  TOP_LEVEL,
  foldableOf,
  frameOf,
  TopStripe,
  Header,
  headingId,
} from "./board-frame.tsx";
import { ListNode } from "./board-list.tsx";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  errorText,
  nameLabel,
  openCustomisation,
  openView,
  useBadges,
  useItem,
  useShownIn,
  type PaneId,
} from "@dev-hub/core/client";
import {
  ActionsMenu,
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Skeleton,
  cn,
  type RowAction,
} from "@dev-hub/core/ui";
import {
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  LayoutGridIcon,
  PlusIcon,
  SquareKanbanIcon,
} from "lucide-react";
import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { Direction } from "../board-tree.ts";
import type { PlacedContainer } from "./board-tree-layout.ts";
import type { Ticket } from "../contract.ts";
import { customiseAction, useTicket } from "./card.tsx";
import {
  boardDocNow,
  kidsOf,
  layoutOf,
  setOpen,
  shownAt,
  useBoardLayout,
  useBoardDoc,
  useOpen,
  type Kids,
  type Shown,
} from "./board-data.ts";
import { deepestUnderPointer, dropOutcome, showsWords } from "./board-drop.ts";
import {
  moveTicket,
  projectsStore,
  retryTickets,
  summariesStore,
  ticketsStore,
  useTicketsLoad,
  type Project,
} from "./data.ts";
import { boardView, openDialog, ticketView } from "./dialogs.tsx";
import { FilterBar } from "./filter-bar.tsx";
import { NO_FILTERS, filtersOf, keepOf, setFilters, useFilters } from "./filters.ts";
import { sidebarFacts, structureNow, useRowDoc, useStructure } from "./views.ts";

const clearFilters = (projectId: string) => setFilters(projectId, NO_FILTERS);

// ---- Moves: focus and what a screen reader hears ------------------------------------

const keyOf = (id: unknown) => ticketsStore.getState().items.get(String(id))?.key ?? "The ticket";
const targetOf = (over: { data: { current?: Record<string, unknown> } } | null) =>
  over?.data.current as Target | undefined;
const stateOf = (over: { data: { current?: Record<string, unknown> } } | null) =>
  targetOf(over)?.state ?? null;
const labelOf = (t: Target) => t.label ?? (t.state ? nameLabel(t.state) : "Unknown");

/** dnd-kit's announcements, worded with the ticket's key and the lists' labels, not ids. */
const announcements: Announcements = {
  onDragStart: ({ active }) => `Picked up ${keyOf(active.id)}.`,
  onDragOver: ({ active, over }) => {
    const t = targetOf(over);
    if (!t) return `${keyOf(active.id)} is over no list.`;
    return t.state
      ? `${keyOf(active.id)} is over ${labelOf(t)}.`
      : `${keyOf(active.id)} is over ${labelOf(t)}, which takes no drop.`;
  },
  onDragEnd: ({ active, over }) => {
    const t = targetOf(over);
    return t?.state
      ? `${keyOf(active.id)} dropped on ${labelOf(t)}.`
      : `${keyOf(active.id)} not moved.`;
  },
  onDragCancel: ({ active }) => `${keyOf(active.id)} not moved.`,
};

// ---- The view -------------------------------------------------------------------

/** Opens a project's board in `pane`; Alt-click opens it in the other one. */
export function BoardButton(props: {
  projectId: string;
  name: string;
  pane?: PaneId;
  withText?: boolean;
}) {
  const { projectId, name, pane = "center", withText = false } = props;
  const shown = useShownIn(boardView(projectId)) !== null;
  const other: PaneId = pane === "center" ? "right" : "center";
  return (
    <Button
      variant="ghost"
      size={withText ? "xs" : "icon-xs"}
      aria-label={withText ? undefined : `Board of ${name}`}
      aria-current={shown ? "page" : undefined}
      title={`The board of ${name}. Alt-click opens it in the ${other} pane.`}
      onClick={(e) => openView(boardView(projectId), e.altKey ? other : pane)}
      className="shrink-0 text-muted-foreground"
    >
      <SquareKanbanIcon />
      {withText && "Board"}
    </Button>
  );
}

export function BoardView({ params }: { params: Record<string, string>; pane: PaneId }) {
  const projectId = params.projectId ?? "";
  const load = useTicketsLoad();
  const project = useItem(projectsStore, projectId);
  if (project) return <Board key={project.id} project={project} />;
  if (load.state === "loading") return <Skeleton className="m-4 h-24" />;
  const failed = load.state === "error";
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{failed ? "Tickets didn't load" : "No such project"}</EmptyTitle>
        <EmptyDescription>
          {failed ? load.message : "It was removed from dev-hub."}
        </EmptyDescription>
      </EmptyHeader>
      {failed && (
        <EmptyContent>
          <Button variant="outline" size="sm" onClick={retryTickets}>
            Retry
          </Button>
        </EmptyContent>
      )}
    </Empty>
  );
}

const DRAG = { activationConstraint: { distance: 6 } };

/**
 * Where a ticket shows on this board: its list and the containers around it;
 * false when no list takes it, "filtered" when the person's filters hide it.
 */
function whereNow(projectId: string, ticket: Ticket): Shown | false | "filtered" {
  const structure = structureNow(projectId);
  const keep = keepOf(filtersOf(projectId), structure);
  const summary = summariesStore.getState().items.get(ticket.id);
  if (keep && !keep(ticket, sidebarFacts(ticket, structure, summary))) return "filtered";
  const tree = boardDocNow(projectId);
  const tickets = { items: new Map([[ticket.id, ticket]]), ids: [ticket.id] };
  return shownAt(
    layoutOf(projectId, tree, structure, tickets, summariesStore.getState()),
    ticket.id,
  );
}

/** `ticket` as a drop on `state` would leave it, for asking where it would show. */
function movedTo(projectId: string, ticket: Ticket, state: string): Ticket {
  const category = structureNow(projectId).states.find((s) => s.name === state)?.category;
  return { ...ticket, state, category: category ?? ticket.category };
}

function Board({ project }: { project: Project }) {
  const structure = useStructure(project.id);
  const doc = useBoardDoc(project.id);
  const filters = useFilters(project.id);
  const { layout, total, shown } = useBoardLayout(project.id, doc, structure, filters);
  // A move the filters hide, said where it shows, not only to a screen reader.
  const [hidden, setHidden] = useState("");
  const rowDoc = useRowDoc(project.id);
  const kidsRef = useRef<Kids | undefined>(undefined);
  const kids = useMemo(() => kidsOf(layout.containers, kidsRef.current), [layout.containers]);
  kidsRef.current = kids;
  const tree = useMemo<Tree>(() => ({ kids, lists: layout.lists }), [kids, layout.lists]);
  const [error, setError] = useState<string>();
  const [moved, setMoved] = useState("");
  // Every action on the board is a move (tickets.update): a refusal shows above the
  // board, a success is read out in one polite line, with where the card shows now when
  // the board's rules put it in another list than the state's.
  // The list a card was dropped on, for the move it starts (a "Move to" has none).
  const droppedOn = useRef<string | null>(null);
  const run = useCallback<Run>(
    (action) => {
      setError(undefined);
      setHidden("");
      const key = droppedOn.current;
      droppedOn.current = null;
      action.then(
        (out) => {
          const t = (out as { ticket?: Ticket } | undefined)?.ticket;
          if (!t) return;
          const target = nameLabel(t.state);
          const where = whereNow(project.id, t);
          const words = showsWords(where, { key, label: target });
          const line = `${t.key} moved to ${target}${words ? `; ${words}` : ""}.`;
          setMoved(line);
          if (where === "filtered") setHidden(line);
        },
        (e: unknown) => setError(errorText(e)),
      );
    },
    [project.id],
  );
  const look = useMemo<Look>(
    () => ({
      project: project.id,
      run,
      compact: doc.density === "compact",
      rowDoc,
      direction: doc.direction,
    }),
    [project.id, run, doc.density, doc.direction, rowDoc],
  );
  const sensors = useSensors(useSensor(PointerSensor, DRAG));
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<Target | null>(null);
  const dragged = useTicket(dragging ?? "");
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setDragging(null);
    setOver(null);
    const ticket = ticketsStore.getState().items.get(String(active.id));
    const state = stateOf(over);
    if (ticket && state && state !== ticket.state) {
      droppedOn.current = targetOf(over)?.key ?? null;
      run(moveTicket(ticket, state));
    }
  };
  // What the drop would do, in words, while the card is over a list.
  const outcome = useMemo(
    () =>
      dragged && over
        ? dropOutcome(
            over,
            () =>
              over.state ? whereNow(project.id, movedTo(project.id, dragged, over.state)) : false,
            nameLabel,
          )
        : null,
    [dragged, over, project.id],
  );
  const foldable = layout.containers.filter((c) => c.collapse !== "never" && c.label !== "");
  const boardActions = (): RowAction[] => [
    {
      type: "item",
      label: "Board settings…",
      icon: LayoutGridIcon,
      afterClose: true,
      onSelect: () => openBoardSettings(project),
    },
    customiseAction(project.id),
    ...(foldable.length > 0
      ? ([
          { type: "separator" },
          {
            type: "item",
            label: "Expand all",
            icon: ChevronsUpDownIcon,
            onSelect: () =>
              setOpen(
                project.id,
                foldable.map((c) => c.key),
                true,
                layout.containers.map((c) => c.key),
              ),
          },
          {
            type: "item",
            label: "Collapse all",
            icon: ChevronsDownUpIcon,
            onSelect: () =>
              setOpen(
                project.id,
                foldable.map((c) => c.key),
                false,
                layout.containers.map((c) => c.key),
              ),
          },
        ] satisfies RowAction[])
      : []),
  ];
  return (
    <LookContext.Provider value={look}>
      <div className="@container/board flex size-full min-h-0 flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
          <h2 className="min-w-0 flex-1 truncate text-base font-medium" title={project.path}>
            {project.name}
          </h2>
          {layout.leftOff.count > 0 && <LeftOff project={project} ids={layout.leftOff.ids} />}
          <ProjectMarks projectId={project.id} passive={false} />
          <Button
            variant="outline"
            size="sm"
            onClick={() => openDialog({ kind: "new", projectId: project.id })}
          >
            <PlusIcon />
            New ticket
          </Button>
          <ActionsMenu label="Board actions" actions={boardActions} />
        </div>
        <FilterBar
          projectId={project.id}
          structure={structure}
          filters={filters}
          count={shown === null ? null : { shown, total }}
        />
        {hidden && shown !== null && (
          <p className="flex items-center gap-2 border-b px-4 py-2 text-sm text-muted-foreground">
            <span className="min-w-0 flex-1">{hidden}</span>
            <Button variant="outline" size="xs" onClick={() => clearFilters(project.id)}>
              Clear filters
            </Button>
          </p>
        )}
        {error && (
          <p role="alert" className="border-b px-4 py-2 text-sm text-status-danger">
            {error}
          </p>
        )}
        <p aria-live="polite" className="sr-only" data-moves>
          {moved}
        </p>
        <DndContext
          accessibility={{ announcements }}
          sensors={sensors}
          collisionDetection={deepestUnderPointer}
          onDragStart={({ active }) => setDragging(String(active.id))}
          onDragOver={({ over }) => setOver(targetOf(over) ?? null)}
          onDragEnd={onDragEnd}
          onDragCancel={() => {
            setDragging(null);
            setOver(null);
          }}
        >
          {shown === 0 ? (
            <NoneMatch projectId={project.id} />
          ) : layout.containers.length === 0 ? (
            <NothingToShow project={project} />
          ) : doc.direction === "row" ? (
            <SideBySide tree={tree} />
          ) : (
            <Stacked tree={tree} />
          )}
          <DragOverlay
            dropAnimation={null}
            className={cn(
              outcome?.refused
                ? "cursor-no-drop **:cursor-no-drop"
                : "cursor-grabbing **:cursor-grabbing",
            )}
          >
            {dragged ? (
              <div
                className={cn(
                  "flex flex-col gap-1 rounded-lg border bg-popover text-sm text-popover-foreground shadow-lg",
                  look.compact ? "w-64 px-2.5 py-2" : "w-72 p-3",
                )}
              >
                <span className="flex items-center gap-2">
                  <span className="font-mono text-xs text-muted-foreground tabular-nums">
                    {dragged.key}
                  </span>
                  <span className="truncate">{dragged.title}</span>
                </span>
                {outcome && (
                  <span
                    className={cn(
                      "text-xs",
                      outcome.refused ? "text-status-warning" : "text-muted-foreground",
                    )}
                  >
                    {outcome.text}
                  </span>
                )}
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
      </div>
    </LookContext.Provider>
  );
}

const openBoardSettings = (project: Project) =>
  openCustomisation({
    project: project.id,
    label: project.name,
    feature: "tickets",
    name: "board",
  });

/** The filters keep none of the project's tickets. */
function NoneMatch({ projectId }: { projectId: string }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>No tickets match</EmptyTitle>
        <EmptyDescription>
          No ticket of this project matches the search and filters.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" size="sm" onClick={() => clearFilters(projectId)}>
          Clear filters
        </Button>
      </EmptyContent>
    </Empty>
  );
}

/** A board that draws nothing: no containers, or every one hidden while empty. */
function NothingToShow({ project }: { project: Project }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>Nothing on this board</EmptyTitle>
        <EmptyDescription>
          The board has no containers to show: none is set up, or every one hides while it has no
          tickets.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" size="sm" onClick={() => openBoardSettings(project)}>
          Board settings
        </Button>
      </EmptyContent>
    </Empty>
  );
}

/** "N not on the board": a button opening the tickets no list takes, each opening its ticket. */
function LeftOff({ project, ids }: { project: Project; ids: readonly string[] }) {
  const shown = ids.slice(0, LEFT_OFF_SHOWN);
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="xs"
          className="text-muted-foreground"
          title="No list of the board takes these tickets."
        >
          {ids.length} not on the board
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="flex max-h-80 w-80 flex-col gap-0.5 overflow-y-auto p-1"
      >
        <div className="flex items-center gap-2 px-2 py-1 text-xs text-muted-foreground">
          <p className="min-w-0 flex-1">No list takes these tickets.</p>
          <Button
            variant="outline"
            size="xs"
            onClick={() => {
              setOpen(false);
              openBoardSettings(project);
            }}
          >
            Board settings
          </Button>
        </div>
        {shown.map((id) => (
          <LeftOffRow key={id} id={id} close={() => setOpen(false)} />
        ))}
        {ids.length > shown.length && (
          <p className="px-2 py-1 text-xs text-muted-foreground">
            and {ids.length - shown.length} more
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** How many of the tickets left off the board its list names. */
const LEFT_OFF_SHOWN = 50;

function LeftOffRow({ id, close }: { id: string; close: () => void }) {
  const ticket = useTicket(id);
  if (!ticket) return null;
  return (
    <Button
      variant="ghost"
      size="sm"
      className="justify-start gap-2 px-2 font-normal"
      title={`${ticket.key} ${ticket.title}`}
      onClick={(e) => {
        close();
        openView(ticketView(id), e.altKey ? "right" : "center");
      }}
    >
      <span className="font-mono text-xs text-muted-foreground tabular-nums">{ticket.key}</span>
      <span className="truncate">{ticket.title}</span>
    </Button>
  );
}

/** A side-by-side board: it scrolls sideways only; each top-level container scrolls down on its own. */
function SideBySide({ tree }: { tree: Tree }) {
  const tops = tree.kids.get(null) ?? noKids;
  return (
    <div
      className={cn(
        "relative flex min-h-0 flex-1 gap-3 overflow-x-auto overscroll-x-contain p-4",
        // A narrow pane: one container at a time, snapping, with the next one peeking in.
        "@max-lg/board:snap-x @max-lg/board:snap-mandatory @max-lg/board:scroll-px-4",
      )}
    >
      {tops.map((c) => (
        <Node key={c.key} c={c} pd="row" tree={tree} level={TOP_LEVEL} />
      ))}
    </div>
  );
}

/** A stacked board: one scroller both ways; the top-level headers stick to its left. */
function Stacked({ tree }: { tree: Tree }) {
  const tops = tree.kids.get(null) ?? noKids;
  return (
    <div className="relative min-h-0 flex-1 overflow-auto overscroll-contain">
      <div className="flex w-max min-w-full flex-col gap-3 p-4">
        {tops.map((c) => (
          <Node key={c.key} c={c} pd="column" tree={tree} level={TOP_LEVEL} />
        ))}
      </div>
    </div>
  );
}

// ---- Containers -------------------------------------------------------------------------

/** One container: a group draws its children, a list its own ids. */
function Node(props: { c: PlacedContainer; pd: Direction; tree: Tree; level: number }) {
  const { c, pd, tree, level } = props;
  return c.kind === "group" || c.kind === "splitGroup" ? (
    <GroupNode c={c} pd={pd} tree={tree} level={level} />
  ) : (
    <ListNode c={c} pd={pd} ids={tree.lists[c.key] ?? noIds} level={level} />
  );
}

/** Whether `id` is held by a list at or below the container `key`. */
function holds(tree: Tree, key: string, id: string): boolean {
  return (
    tree.lists[key]?.includes(id) === true ||
    (tree.kids.get(key) ?? noKids).some((k) => holds(tree, k.key, id))
  );
}

/**
 * What a drop on a folded group does: it sets a state when every list inside
 * pins the same one, and otherwise says to open the group.
 */
function groupDrop(
  tree: Tree,
  c: PlacedContainer,
): { state: string | null; refuse: string | null } {
  const lists: PlacedContainer[] = [];
  const walk = (key: string) => {
    for (const k of tree.kids.get(key) ?? noKids) {
      if (k.kind === "list" || k.kind === "copy") lists.push(k);
      else walk(k.key);
    }
  };
  walk(c.key);
  const first = lists[0]?.drop ?? null;
  if (first !== null && lists.every((l) => l.drop === first)) return { state: first, refuse: null };
  return { state: null, refuse: `Open ${c.label} to drop into one of its lists.` };
}

/** A group: pure layout, its children side by side or stacked; folded, its header line, still a drop target. */
const GroupNode = memo(function GroupNode(props: {
  c: PlacedContainer;
  pd: Direction;
  tree: Tree;
  level: number;
}) {
  const { c, pd, tree, level } = props;
  const { project, compact, direction } = useContext(LookContext);
  const kids = tree.kids.get(c.key) ?? noKids;
  const foldable = foldableOf(c);
  const stored = useOpen(project, c.key, c.collapse !== "closed");
  const open = !foldable || stored;
  const top = c.parent === null;
  const wide = kids.some((k) => (k.kind === "list" || k.kind === "copy") && k.direction === "row");
  const labelled = c.label !== "";
  const taking = useMemo(() => (open ? null : groupDrop(tree, c)), [open, tree, c]);
  const drop = useDroppable({
    id: `group:${c.key}`,
    disabled: open,
    data: {
      state: taking?.state ?? null,
      label: c.label,
      refuse: taking?.refuse ?? null,
      key: c.key,
    } satisfies Target,
  });
  const ring = drop.isOver && (taking?.state ? "ring-2 ring-ring" : "ring-2 ring-status-warning");
  const node = useRef<HTMLElement | null>(null);
  const ref = useCallback(
    (el: HTMLElement | null) => {
      node.current = el;
      drop.setNodeRef(el);
    },
    [drop.setNodeRef],
  );
  // A card moved into a list of a folded group doesn't show: the group's fold button takes its focus.
  useEffect(() => {
    if (open || refocus.id === null || !holds(tree, c.key, refocus.id)) return;
    refocus.id = null;
    node.current?.querySelector<HTMLElement>("button[aria-expanded]")?.focus();
  }, [open, tree, c.key]);
  const inner = labelled && c.tone && top && direction === "column";
  return (
    <section
      ref={ref}
      aria-labelledby={labelled ? headingId(project, c.key) : undefined}
      className={cn(
        frameOf(c, pd, direction, compact),
        top && direction === "row" && !open && "self-start",
        c.direction === "column" && wide && "min-w-144",
        ring,
      )}
    >
      {inner && <TopStripe c={c} />}
      {labelled && (
        <Header
          c={c}
          open={open}
          level={level}
          sticky={top ? (direction === "row" ? "top" : "left") : undefined}
        />
      )}
      {open && (
        <div
          className={cn(
            "flex gap-3",
            c.direction === "row" ? "flex-row items-start" : "flex-col",
            top && "px-2 pb-2",
          )}
        >
          {kids.map((k) => (
            <Node
              key={k.key}
              c={k}
              pd={c.direction}
              tree={tree}
              level={labelled ? level + 1 : level}
            />
          ))}
        </div>
      )}
    </section>
  );
});

/**
 * The outlet for other features' marks on a project's tickets (`tickets.project`):
 * the board's header and the project's header in the Tickets section. Each
 * badge renders nothing for a project it doesn't mark.
 */
export function ProjectMarks({ projectId, passive }: { projectId: string; passive: boolean }) {
  const badges = useBadges(PROJECT_BADGES);
  return badges.map((Badge, i) => <Badge key={i} id={projectId} passive={passive} />);
}

/** The item kind other features badge a project's tickets with. */
export const PROJECT_BADGES = "tickets.project";

/**
 * The outlet for other features' parts on one ticket's page (`tickets.ticket`),
 * in its Work tab: e.g. the edits that didn't reach the source. Each
 * renders nothing for a ticket it has nothing to say about.
 */
export function TicketMarks({ ticketId }: { ticketId: string }) {
  const badges = useBadges(TICKET_BADGES);
  return badges.map((Badge, i) => <Badge key={i} id={ticketId} passive={false} />);
}

/** The item kind other features add parts to a ticket's page with. */
export const TICKET_BADGES = "tickets.ticket";

// The board's preview beside core's generic form (T-51, T-66): the draft board
// drawn on the project's own tickets, small, through the same placement as the
// board itself (placeTree over migrate): nested boxes, each with its stripe,
// name and count (with its WIP limit) and up to three keys and titles a list;
// a dashed box for a container with no name. Then what the draft does that may
// surprise (a list an earlier one starves, no rule, tickets left off, the draw
// cap), where a card may drop, and how the board scrolls. It scrolls sideways
// only, never down inside Settings' page. Display only.

import { useCustomisation, type CustomisationPreviewProps } from "@dev-hub/core/client";
import { cn, Skeleton } from "@dev-hub/core/ui";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { DEFAULT_BOARD, type BoardDoc } from "../board.ts";
import type { Direction } from "../board-tree.ts";
import { type PlacedContainer } from "./board-tree-layout.ts";
import { kidsOf, layoutOf, readsSessions, STRIPE, useSummariesIf } from "./board-data.ts";
import { COLUMN } from "./board-frame.tsx";
import { ticketsStore, useTicketsLoad } from "./data.ts";
import { useStructure } from "./views.ts";

/** How many drop targets the preview names before "and n more". */
const DROPS_NAMED = 3;

/** How many tickets a list of the preview names. */
const SHOWN = 3;

/** The draft as a board document: anything missing reads as the default's. */
const asBoard = (document: Record<string, unknown>): BoardDoc => ({
  ...DEFAULT_BOARD,
  ...(document as Partial<BoardDoc>),
});

/** How the board scrolls, in words. */
const SCROLLING: Record<Direction, string> = {
  row: "Side by side: the board scrolls sideways only, and each top-level container scrolls down on its own.",
  column:
    "Stacked: the board scrolls both ways in one place, and the top-level headers stay at its left.",
};

export function BoardPreview({ project, document, selected, onSelect }: CustomisationPreviewProps) {
  const load = useTicketsLoad();
  const structure = useStructure(project);
  // Read so the structure's provided fields are in force here as on the board.
  useCustomisation(project, "tickets", "structure");
  const draft = useMemo(() => asBoard(document), [document]);
  const tree = draft;
  const tickets = useSyncExternalStore(ticketsStore.subscribe, ticketsStore.getState);
  // Sessions' summaries only when the draft reads them: no redraw per session change otherwise.
  const summaries = useSummariesIf(readsSessions(tree));
  const layout = useMemo(
    () => layoutOf(project, tree, structure, tickets, summaries),
    [project, tree, structure, tickets, summaries],
  );
  const kids = useMemo(() => kidsOf(layout.containers), [layout.containers]);
  // The form's tree editor and this preview pick the same node, by its path in the document.
  const picking = useMemo(() => ({ selected, onSelect }), [selected, onSelect]);
  if (load.state === "loading" && tickets.items.size === 0)
    return <Skeleton className="h-24" aria-label="Loading the project's tickets" />;
  const takesDrops = layout.containers.filter((c) => c.drop);
  const labelled = (c: PlacedContainer) => c.label || "the unnamed list";
  const names = [...new Set(takesDrops.map(labelled))];
  const top = kids.get(null) ?? [];
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="overflow-x-auto overflow-y-hidden overscroll-x-contain">
        <div
          className={cn(
            "flex w-max gap-1 text-xs",
            tree.direction === "row" ? "flex-row" : "flex-col",
          )}
        >
          {top.map((c) => (
            <Box
              key={c.key}
              c={c}
              pd={tree.direction}
              kids={kids}
              lists={layout.lists}
              tickets={tickets.items}
              picking={picking}
            />
          ))}
          {top.length === 0 && (
            <span className="rounded-md border border-dashed px-2 py-1 text-muted-foreground">
              Nothing to draw
            </span>
          )}
        </div>
      </div>
      <ul className="flex flex-col gap-0.5 text-xs text-muted-foreground">
        {layout.notes.map((n) => (
          <li key={n} className="text-status-warning">
            {n}
          </li>
        ))}
        {layout.leftOff.count > 0 && (
          <li className="text-status-warning">
            {layout.leftOff.count} {layout.leftOff.count === 1 ? "ticket is" : "tickets are"} not on
            the board: no list takes {layout.leftOff.count === 1 ? "it" : "them"}.
          </li>
        )}
        <li>
          {takesDrops.length === 0
            ? "No list takes a dropped card: none has a rule of one state."
            : `A card dropped on ${names.slice(0, DROPS_NAMED).join(", ")}${names.length > DROPS_NAMED ? ` and ${names.length - DROPS_NAMED} more` : ""} takes that list's state; other lists take no drop.`}
        </li>
        <li>{SCROLLING[tree.direction]}</li>
      </ul>
    </div>
  );
}

/**
 * A container as the board draws it, small: a box at the top only, the levels
 * below it a left border with a muted header. A closed one is its header line,
 * and a stacked list that is closed or empty in a side-by-side parent a strip.
 */
function Box(props: {
  c: PlacedContainer;
  pd: Direction;
  kids: ReturnType<typeof kidsOf>;
  lists: Record<string, readonly string[]>;
  tickets: ReadonlyMap<string, { key: string; title: string }>;
  picking: {
    selected: readonly number[] | null | undefined;
    onSelect: ((path: readonly number[] | null) => void) | undefined;
  } | null;
}) {
  const { c, pd, kids, lists, tickets, picking } = props;
  // A click on a box picks its line in the form's outline (the outline is the keyboard's way).
  const path = picking ? c.at : undefined;
  const chosen =
    path !== undefined &&
    !!picking?.selected &&
    path.length === picking.selected.length &&
    path.every((v, i) => v === picking.selected![i]);
  const box = useRef<HTMLDivElement>(null);
  // The picked box comes into view, in a preview that scrolls.
  useEffect(() => {
    if (chosen) box.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [chosen]);
  const pick =
    path !== undefined && picking?.onSelect
      ? {
          role: "presentation" as const,
          onClick: (e: { stopPropagation: () => void }) => {
            e.stopPropagation();
            picking.onSelect!(path);
          },
        }
      : {};
  const top = c.parent === null;
  const inside = kids.get(c.key) ?? [];
  const ids = lists[c.key];
  const closed = c.collapse === "closed" && c.label !== "";
  if (ids && c.direction === "column" && pd === "row" && (c.count === 0 || closed)) {
    return (
      <div
        title={`${c.label || "List"}: ${c.count}`}
        className={cn(
          "flex w-6 shrink-0 flex-col items-center gap-1 self-stretch rounded-md py-1 text-muted-foreground",
          COLUMN,
          chosen && "ring-2 ring-ring",
        )}
        ref={box}
        data-selected={chosen || undefined}
        {...pick}
      >
        <span className="max-h-16 truncate [writing-mode:vertical-rl]">{c.label}</span>
        <span className="tabular-nums">{c.count}</span>
      </div>
    );
  }
  const over = c.wip > 0 && c.count > c.wip;
  const named = c.label !== "";
  return (
    <div
      className={cn(
        "flex shrink-0 flex-col",
        top && cn("rounded-md", COLUMN),
        !top && named && "border-s-2 ps-2",
        !named && "rounded-md border border-dashed",
        chosen && "ring-2 ring-ring",
      )}
      ref={box}
      data-selected={chosen || undefined}
      {...pick}
    >
      {top && c.tone && (
        <span aria-hidden className={cn("block h-1 rounded-t-md", STRIPE[c.tone])} />
      )}
      {named && (
        <span className={cn("flex items-center gap-1.5 py-1", top && "px-2")}>
          {!top && c.tone && (
            <span aria-hidden className={cn("h-3 w-1 shrink-0 rounded-full", STRIPE[c.tone])} />
          )}
          <span
            className={cn("min-w-0 flex-1 truncate", top ? "font-medium" : "text-muted-foreground")}
            title={c.label}
          >
            {c.label}
          </span>
          <span
            className={cn("tabular-nums", over ? "text-status-warning" : "text-muted-foreground")}
          >
            {c.wip > 0 ? `${c.count}/${c.wip}` : c.count}
            {over && " over"}
          </span>
        </span>
      )}
      {closed ? null : ids ? (
        // Inert: a preview's cards open nothing and take no focus.
        <ul inert className="flex w-40 flex-col gap-0.5 p-1">
          {ids.slice(0, SHOWN).map((id) => {
            const t = tickets.get(id);
            return (
              <li key={id} className="flex min-w-0 gap-1 rounded-sm border bg-card px-1 py-0.5">
                <span className="shrink-0 font-mono text-muted-foreground">{t?.key}</span>
                <span className="truncate">{t?.title}</span>
              </li>
            );
          })}
          {ids.length > SHOWN && (
            <li className="px-1 text-muted-foreground">+{ids.length - SHOWN} more</li>
          )}
          {ids.length === 0 && <li className="px-1 text-muted-foreground">No tickets</li>}
        </ul>
      ) : (
        <div
          className={cn(
            "flex gap-1 p-1",
            c.direction === "row" ? "flex-row items-start" : "flex-col",
          )}
        >
          {inside.map((k) => (
            <Box
              key={k.key}
              c={k}
              pd={c.direction}
              kids={kids}
              lists={lists}
              tickets={tickets}
              picking={picking}
            />
          ))}
        </div>
      )}
    </div>
  );
}

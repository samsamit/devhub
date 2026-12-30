// A card list on the board (spec 8.2, T-66): its drop look, its strip, its
// cards (the top-level stacked list is virtualised, the rest show a few and
// "Show more") and each card. Split out of BoardView.tsx.

import {
  refocus,
  type Run,
  COLUMN,
  LookContext,
  toggle,
  takeToggleFocus,
  type Target,
  foldableOf,
  frameOf,
  frameStyle,
  TopStripe,
  Header,
  headingId,
  dropHint,
} from "./board-frame.tsx";
import { useDraggable, useDroppable, type DraggableSyntheticListeners } from "@dnd-kit/core";
import {
  openView,
  useItem,
  useShownIn,
  itemActionsFor,
  pickable,
  useItemActions,
  type ToneChoice,
} from "@dev-hub/core/client";
import { Button, RowMenus, cn } from "@dev-hub/core/ui";
import { useVirtualizer } from "@tanstack/react-virtual";
import { memo, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { Direction } from "../board-tree.ts";
import type { PlacedContainer } from "./board-tree-layout.ts";
import type { Ticket } from "../contract.ts";
import { ticketOption } from "./context.ts";
import { CARD_BOX, TicketCard, ticketActions, useTicket } from "./card.tsx";
import { STRIPE, useOpen } from "./board-data.ts";
import { ticketsStore } from "./data.ts";
import { ticketView } from "./dialogs.tsx";

/** A drop target's look: a ring while a card is over it. */
function useListDrop(c: PlacedContainer) {
  const drop = useDroppable({
    id: `list:${c.key}`,
    data: {
      state: c.drop,
      label: c.label || "the list",
      refuse: c.refuse,
      key: c.key,
    } satisfies Target,
  });
  const ring = drop.isOver && (c.drop ? "ring-2 ring-ring" : "ring-2 ring-status-warning");
  return { setNodeRef: drop.setNodeRef, ring };
}

/** A folded or empty stacked list in a side-by-side parent: a narrow strip with the label, written down, and its count. */
const STRIP = cn(
  "w-10 shrink-0 snap-start flex-col items-center justify-start gap-2 self-stretch rounded-lg py-3",
  COLUMN,
);

function StripText(props: { label: string; count: number; tone: ToneChoice; level?: number }) {
  const { label, count, tone, level } = props;
  return (
    <>
      {tone && <span aria-hidden className={cn("-mt-1 h-1 w-5 rounded-full", STRIPE[tone])} />}
      <span
        role={level ? "heading" : undefined}
        aria-level={level}
        className="max-h-40 truncate text-xs font-medium tracking-wide text-muted-foreground uppercase [writing-mode:vertical-rl]"
      >
        {label}
      </span>
      <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
    </>
  );
}

/** A card list (or one copy of a split): its cards; a strip or a header line while folded. */
export const ListNode = memo(function ListNode(props: {
  c: PlacedContainer;
  pd: Direction;
  ids: readonly string[];
  level: number;
}) {
  const { c, pd, ids, level } = props;
  const { project, run, compact, direction } = useContext(LookContext);
  const foldable = foldableOf(c);
  const stored = useOpen(project, c.key, c.collapse !== "closed");
  const open = !foldable || stored;
  const top = c.parent === null;
  const stacked = c.direction === "column";
  const sideways = stacked && pd === "row";
  const empty = c.count === 0;
  const strip = sideways && (empty || !open);
  const drop = useListDrop(c);
  const { setNodeRef } = drop;
  const node = useRef<HTMLElement | null>(null);
  const button = useRef<HTMLElement | null>(null);
  const ref = useCallback(
    (el: HTMLElement | null) => {
      node.current = el;
      setNodeRef(el);
    },
    [setNodeRef],
  );
  const stripButton = useCallback(
    (el: HTMLElement | null) => {
      button.current = el;
      takeToggleFocus(el, c.key);
    },
    [c.key],
  );
  const folded = strip || !open;
  // A card moved here from its menu doesn't show: the strip, or the fold button, takes its focus.
  useEffect(() => {
    if (!folded || refocus.id === null || !ids.includes(refocus.id)) return;
    const el = strip
      ? button.current
      : node.current?.querySelector<HTMLElement>("button[aria-expanded]");
    refocus.id = null;
    el?.focus();
  }, [ids, folded, strip]);
  if (strip) {
    return empty ? (
      <section
        ref={ref}
        aria-label={`${c.label || "List"}, no tickets`}
        title={[`${c.label}: no tickets`, dropHint(c)].filter(Boolean).join(". ")}
        className={cn("flex", STRIP, drop.ring)}
      >
        <StripText label={c.label} count={0} tone={c.tone} level={level} />
      </section>
    ) : (
      <div
        ref={ref}
        role="heading"
        aria-level={level}
        className={cn("flex", STRIP, "p-0", drop.ring)}
      >
        <Button
          ref={stripButton}
          variant="ghost"
          aria-expanded={false}
          aria-label={`Show ${c.label} (${c.count})`}
          title={`Show ${c.label}`}
          onClick={() => toggle(project, c.key, true)}
          className="h-full w-full flex-col items-center justify-start gap-2 py-3"
        >
          <StripText label={c.label} count={c.count} tone={c.tone} />
        </Button>
      </div>
    );
  }
  const labelled = c.label !== "";
  // A stacked list at the top of a side-by-side board scrolls its cards under its header.
  const virtual = top && direction === "row" && stacked;
  return (
    <section
      ref={ref}
      aria-labelledby={labelled ? headingId(project, c.key) : undefined}
      style={frameStyle(c, direction)}
      className={cn(
        frameOf(c, pd, direction, compact),
        virtual && "overflow-visible",
        top && direction === "row" && !open && "self-start",
        drop.ring,
      )}
    >
      {labelled && top && direction === "column" && <TopStripe c={c} />}
      {labelled && (
        <Header
          c={c}
          open={open}
          sideways={sideways}
          level={level}
          sticky={top ? (direction === "row" ? (virtual ? undefined : "top") : "left") : undefined}
        />
      )}
      {open &&
        (virtual ? (
          <Cards ids={ids} run={run} showState={c.drop === null} cards={c.cards} />
        ) : (
          <ListCards c={c} ids={ids} top={top} />
        ))}
    </section>
  );
});

/** Side by side cards wrap in a grid of columns at least this wide. */
const WRAP = { gridTemplateColumns: "repeat(auto-fill, minmax(16rem, 1fr))" };

/** How many cards a list below the top mounts before "Show n more". */
export const LIST_CARDS = 12;
/** How many more each press of "Show n more" mounts. */
const MORE_CARDS = 50;

/**
 * A list's first cards, side by side wrapping in a grid or stacked, then "Show
 * n more", which mounts 50 more and focuses the first new card. A card moved
 * here from its menu mounts however far down, so it takes the focus.
 */
function ListCards(props: { c: PlacedContainer; ids: readonly string[]; top: boolean }) {
  const { c, ids, top } = props;
  const { run, compact } = useContext(LookContext);
  const [more, setMore] = useState(LIST_CARDS);
  const at = refocus.id === null ? -1 : ids.indexOf(refocus.id);
  const shown = Math.max(more, at + 1);
  const gap = compact ? "gap-1.5" : "gap-2";
  if (ids.length === 0)
    return (
      <p className={cn("text-xs text-muted-foreground", top ? "px-3 pb-2" : "py-1")}>No tickets</p>
    );
  const rest = ids.length - shown;
  return (
    <div className={cn("flex flex-col", top && "px-2 pb-2")}>
      <ul
        className={cn(c.direction === "row" ? "grid" : "flex flex-col", gap)}
        style={c.direction === "row" ? WRAP : undefined}
      >
        {ids.slice(0, shown).map((id) => (
          <li key={id} className="min-w-0">
            <BoardCard id={id} run={run} showState={c.drop === null} cards={c.cards} />
          </li>
        ))}
      </ul>
      {rest > 0 && (
        <Button
          variant="ghost"
          size="xs"
          className="mt-1 self-start text-muted-foreground"
          onClick={() => {
            refocus.id = ids[shown] ?? null;
            setMore(shown + MORE_CARDS);
          }}
        >
          Show {Math.min(MORE_CARDS, rest)} more of {rest}
        </Button>
      )}
    </div>
  );
}

/** A card's height before it is measured: one line of title, no parts. */
const CARD_ESTIMATE = { comfortable: 46, compact: 38 };
/** The space under each card (the list's gap, kept inside each measured row). */
const CARD_GAP = { comfortable: 8, compact: 6 };

/**
 * A column's cards, scrolling on their own under its header. Only the cards
 * near the scroll position mount, each measured as it renders. A ticket moved
 * here from its menu is scrolled into the window, so its card mounts and takes
 * the focus.
 */
export function Cards(props: {
  ids: readonly string[];
  run: Run;
  showState: boolean;
  cards: "card" | "row";
}) {
  const { ids, run, showState, cards } = props;
  const { compact } = useContext(LookContext);
  const gap = CARD_GAP[compact ? "compact" : "comfortable"];
  const scroller = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: ids.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => CARD_ESTIMATE[compact ? "compact" : "comfortable"] + gap,
    overscan: 8,
    getItemKey: (index) => ids[index] ?? index,
  });
  useEffect(() => {
    const index = refocus.id === null ? -1 : ids.indexOf(refocus.id);
    if (index >= 0) virtualizer.scrollToIndex(index, { align: "auto" });
  }, [ids, virtualizer]);
  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-2 pb-2">
      <ul className="relative" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((row) => (
          <li
            key={row.key}
            data-index={row.index}
            ref={virtualizer.measureElement}
            className="absolute inset-x-0 top-0"
            style={{ transform: `translateY(${row.start}px)`, paddingBottom: gap }}
          >
            <BoardCard id={ids[row.index]!} run={run} showState={showState} cards={cards} />
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---- Cards ------------------------------------------------------------------------

/** The drag source; the card itself is memoized, so a drag re-renders only this shell. */
function BoardCard(props: { id: string; run: Run; showState: boolean; cards: "card" | "row" }) {
  const { id, run, showState, cards } = props;
  // A synced ticket's state is its source's: it moves on the board only where the source writes it.
  const fixed = useItem(
    ticketsStore,
    id,
    (t) => t?.source?.live === true && !t.source.writes.includes("state"),
  );
  const drag = useDraggable({ id, disabled: fixed });
  return (
    <CardBody
      id={id}
      run={run}
      showState={showState}
      cards={cards}
      fixed={fixed}
      setNodeRef={drag.setNodeRef}
      listeners={drag.listeners}
      isDragging={drag.isDragging}
    />
  );
}

/** On the board a state column says the state, so a card there leaves it out (8.2). */
const withoutState: readonly string[] = ["state"];

const CardBody = memo(function CardBody(props: {
  id: string;
  run: Run;
  showState: boolean;
  cards: "card" | "row";
  fixed: boolean;
  setNodeRef: (node: HTMLElement | null) => void;
  listeners: DraggableSyntheticListeners;
  isDragging: boolean;
}) {
  // Other features' entries for a ticket (rooms: New room with members…).
  const others = useItemActions("ticket");
  const { id, run, showState, cards, fixed, setNodeRef, listeners, isDragging } = props;
  const { compact, rowDoc } = useContext(LookContext);
  const doc = cards === "row" ? rowDoc : undefined;
  const ticket = useTicket(id);
  const shown = useShownIn(ticketView(id)) !== null;
  const node = useRef<HTMLElement | null>(null);
  const ref = useCallback(
    (el: HTMLElement | null) => {
      node.current = el;
      setNodeRef(el);
    },
    [setNodeRef],
  );
  // A card moved from its menu mounts again in its new column: focus follows it there.
  useEffect(() => {
    if (refocus.id !== id) return;
    refocus.id = null;
    node.current?.focus();
  }, [id]);
  // The ticket this card moved from its menu, until it changes. When it changes and this
  // card is still mounted, the board kept the card where it was (a row that spans, or a
  // column whose rule still takes it): no new card will take the focus, so let it go.
  const moved = useRef<Ticket | null>(null);
  useEffect(() => {
    if (!moved.current || moved.current === ticket) return;
    moved.current = null;
    if (refocus.id === id) refocus.id = null;
  }, [id, ticket]);
  if (!ticket) return null;
  const move: Run = (action) => {
    refocus.id = id;
    moved.current = ticket;
    run(
      action.catch((e: unknown) => {
        refocus.id = null;
        throw e;
      }),
    );
  };
  return (
    <RowMenus
      label={`${ticket.key} ${ticket.title}`}
      actions={() =>
        ticketActions(ticket, {
          open: true,
          run: move,
          pane: "center",
          extra: itemActionsFor(others, ticket.id, ticket),
        })
      }
      className={cn(CARD_BOX, isDragging && "opacity-50")}
    >
      <TicketCard
        ticket={ticket}
        doc={doc}
        compact={compact}
        omit={showState ? undefined : withoutState}
        ref={ref}
        {...listeners}
        {...pickable(ticketOption(ticket))}
        aria-current={shown ? "page" : undefined}
        title={
          fixed
            ? `${ticket.key}: its state is its tracker's, so it moves there, not here.`
            : undefined
        }
        onClick={(e) => openView(ticketView(id), e.altKey ? "right" : "center")}
      />
    </RowMenus>
  );
});

// What the board's containers share (spec 8.2, T-66): the look every card and
// container reads, the heading levels, a container's frame and header, its count,
// and the focus a fold keeps. Split out of BoardView.tsx.

import { nameLabel } from "@dev-hub/core/client";
import { Button, cn } from "@dev-hub/core/ui";
import { ChevronDownIcon, ChevronRightIcon, ChevronsRightLeftIcon } from "lucide-react";
import { createContext, useCallback, useContext } from "react";
import type { Direction } from "../board-tree.ts";
import type { PlacedContainer } from "./board-tree-layout.ts";
import type { CardDoc } from "../customisations.ts";
import { STRIPE, setOpen, type Kids } from "./board-data.ts";

/**
 * The ticket moved by "Move to", whose focus waits for it to show again: its
 * card in its new list, or the folded strip or header it went into. Whichever
 * takes it clears it, so a stale id never grabs focus later.
 */
export const refocus: { id: string | null } = { id: null };

export type Run = (action: Promise<unknown>) => void;

/** What every card and container on one board shares. */
export type Look = {
  project: string;
  run: Run;
  compact: boolean;
  /** The row layout of a card a list draws as a row. */
  rowDoc: CardDoc | undefined;
  /** How the board lays out its top level. */
  direction: Direction;
};
export const LookContext = createContext<Look>({
  project: "",
  run: () => {},
  compact: false,
  rowDoc: undefined,
  direction: "row",
});

/** What a container reads to draw what it holds: the children of each, and each list's ids. */
export type Tree = { kids: Kids; lists: Readonly<Record<string, readonly string[]>> };

export const noIds: readonly string[] = [];
export const noKids: readonly PlacedContainer[] = [];

/** The container just folded or unfolded: its new strip or fold button takes the focus. */
let toggled: string | null = null;

export function toggle(projectId: string, key: string, open: boolean) {
  toggled = key;
  setOpen(projectId, [key], open);
}

export function takeToggleFocus(el: HTMLElement | null, key: string) {
  if (!el || toggled !== key) return;
  toggled = null;
  el.focus();
}

/** What a drop target carries: the state a drop sets (null: none), its label, and why not. */
export type Target = { state: string | null; label?: string; refuse?: string | null; key?: string };

/** The heading level of a container's header: 3 at the top, one more for each named container around it. */
export const TOP_LEVEL = 3;

/** Whether a container can fold: it has a header to fold by, and its collapse allows it. */
export const foldableOf = (c: PlacedContainer) => c.collapse !== "never" && c.label !== "";

/**
 * The box behind the cards: the page's own background in a border. Never `bg-sidebar`: a dark
 * theme derives `sidebar` and `card` alike, and the cards would vanish into it (T-73).
 */
export const COLUMN = "border bg-background";

/** How a container sits in its parent: its width, and its box at the top. */
export function frameOf(c: PlacedContainer, pd: Direction, board: Direction, compact: boolean) {
  const top = c.parent === null;
  const cards = c.kind === "list" || c.kind === "copy";
  const stacked = cards && c.direction === "column";
  const width = compact ? "w-64" : "w-72";
  if (top && board === "row") {
    return cn(
      "flex shrink-0 snap-start flex-col self-stretch overflow-y-auto overscroll-y-contain rounded-lg",
      COLUMN,
      cards
        ? stacked
          ? cn(width, "@max-lg/board:w-5/6")
          : "w-144 @max-lg/board:w-5/6"
        : "w-max min-w-72",
    );
  }
  if (top) {
    return cn(
      "flex flex-col rounded-lg",
      COLUMN,
      // Cards wrapped across the board: as wide as the scroller shows, kept at its left.
      cards ? (stacked ? width : "sticky left-4 self-start") : "w-max min-w-full",
    );
  }
  const indent = c.label !== "" ? "border-s-2 ps-2.5" : "";
  if (!cards) return cn("flex w-max min-w-72 flex-col gap-1.5", indent);
  if (stacked) return cn("flex shrink-0 flex-col gap-1.5", width, indent);
  return cn("flex flex-col gap-1.5", pd === "row" ? "w-144 shrink-0" : "w-0 min-w-full", indent);
}

/** A top-level wrapped list on a stacked board is as wide as the board's scroller shows. */
export const WRAPPED_TOP = { width: "calc(100cqw - 3rem)" };
export const frameStyle = (c: PlacedContainer, board: Direction) =>
  board === "column" && c.parent === null && c.direction === "row" && c.kind !== "group"
    ? WRAPPED_TOP
    : undefined;

/** The tone stripe across the top of a top-level container, when its header only sticks to the left. */
export function TopStripe({ c }: { c: PlacedContainer }) {
  return c.tone ? (
    <span aria-hidden className={cn("block h-1 rounded-t-lg", STRIPE[c.tone])} />
  ) : null;
}

/** A container's header: a stripe, its name, its count, and when it folds, the button that does. */
export function Header(props: {
  c: PlacedContainer;
  open: boolean;
  sideways?: boolean;
  sticky?: "top" | "left";
  level: number;
}) {
  const { c, open, sideways, sticky, level } = props;
  const { project } = useContext(LookContext);
  const top = c.parent === null;
  const fold = useCallback((el: HTMLElement | null) => takeToggleFocus(el, c.key), [c.key]);
  const Icon = sideways ? ChevronsRightLeftIcon : open ? ChevronDownIcon : ChevronRightIcon;
  const name = c.label;
  return (
    <div
      className={cn(
        sticky === "top" && "sticky top-0 z-10 rounded-t-lg bg-background",
        sticky === "left" && "sticky left-4 w-fit max-w-full",
      )}
    >
      {top && sticky !== "left" && <TopStripe c={c} />}
      <div
        title={dropHint(c)}
        className={cn("flex items-center gap-2", top ? "min-h-9 ps-2 pe-1.5" : "min-h-6")}
      >
        {!top && c.tone && (
          <span aria-hidden className={cn("h-3 w-1 shrink-0 rounded-full", STRIPE[c.tone])} />
        )}
        <div
          role="heading"
          aria-level={level}
          id={headingId(project, c.key)}
          className={cn(
            "min-w-0 truncate",
            // A header stuck to the left takes the room its name needs, up to a limit.
            sticky === "left" ? "max-w-80 shrink-0" : "flex-1",
            top ? "text-sm font-medium" : "text-xs text-muted-foreground",
          )}
        >
          {foldableOf(c) ? (
            <Button
              ref={fold}
              variant="ghost"
              size="xs"
              aria-expanded={open}
              title={open ? `Fold ${name}` : `Show ${name}`}
              onClick={() => toggle(project, c.key, !open)}
              className={cn(
                "max-w-full min-w-0 justify-start gap-1 px-1 aria-expanded:bg-transparent",
                top ? "text-sm font-medium" : "text-xs font-normal text-muted-foreground",
              )}
            >
              <Icon className="shrink-0" />
              <span className="truncate">{name}</span>
            </Button>
          ) : (
            name
          )}
        </div>
        <Count count={c.count} wip={c.wip} />
      </div>
    </div>
  );
}

/** A container's heading id: unique to the board (a key holds no space: its parts are encoded). */
export const headingId = (project: string, key: string) => `board-${project}-${key}`;

/** What a header says about drops at rest: the state a drop sets, or why it takes none. */
export const dropHint = (c: PlacedContainer) =>
  c.drop ? `Drop a card here to set its state to ${nameLabel(c.drop)}.` : (c.refuse ?? undefined);

/** A count, with its WIP limit when it has one: over it reads as a warning, in words too. */
export function Count({ count, wip }: { count: number; wip: number }) {
  if (wip === 0) return <span className="text-xs text-muted-foreground tabular-nums">{count}</span>;
  const over = count > wip;
  return (
    <span
      className={cn(
        "text-xs tabular-nums",
        over ? "font-medium text-status-warning" : "text-muted-foreground",
      )}
      title={over ? `Over its WIP limit of ${wip}` : `WIP limit ${wip}`}
    >
      <span aria-hidden>
        {count}/{wip}
        {over && " over"}
      </span>
      <span className="sr-only">
        {over ? `${count}, over the WIP limit of ${wip}` : `${count} of ${wip}`}
      </span>
    </span>
  );
}

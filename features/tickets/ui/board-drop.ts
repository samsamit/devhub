// Where a card dropped on the board lands (T-66): the one list under the
// pointer. Among the targets under the pointer the smallest is the deepest,
// each one measured as far as its scrollers show it (a list taller than the
// box that scrolls it isn't under the pointer where it is cut off). A list that
// refuses a drop is still the one chosen: it never falls through to the
// container around it, nor to a neighbour (no nearest-target guessing).

import { pointerWithin, type CollisionDetection } from "@dnd-kit/core";
import type { Shown } from "./board-data.ts";

type Box = { left: number; top: number; right: number; bottom: number };

/** `rect` cut to the boxes of the scrollers around `el` (none known: as it is). */
function visible(el: Element | null | undefined, rect: Box): Box {
  const r = { ...rect };
  for (let p = el?.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p);
    if (!/(auto|scroll|hidden|clip)/.test(`${o.overflow}${o.overflowX}${o.overflowY}`)) continue;
    const b = p.getBoundingClientRect();
    r.left = Math.max(r.left, b.left);
    r.top = Math.max(r.top, b.top);
    r.right = Math.min(r.right, b.right);
    r.bottom = Math.min(r.bottom, b.bottom);
  }
  return r;
}

export const deepestUnderPointer: CollisionDetection = (args) => {
  const at = args.pointerCoordinates;
  const seen = pointerWithin(args)
    .map((hit) => {
      const rect = args.droppableRects.get(hit.id);
      const node = args.droppableContainers.find((c) => c.id === hit.id)?.node?.current;
      const box = rect ? visible(node, rect) : null;
      return { hit, box };
    })
    .filter(
      ({ box }) =>
        !box ||
        !at ||
        (at.x >= box.left && at.x <= box.right && at.y >= box.top && at.y <= box.bottom),
    );
  const area = (b: Box | null) => (b ? (b.right - b.left) * (b.bottom - b.top) : Infinity);
  if (seen.length < 2) return seen.map((s) => s.hit);
  return [seen.toSorted((a, b) => area(a.box) - area(b.box))[0]!.hit];
};

/**
 * "it shows under X" or "it's off the board" for where a ticket would show;
 * null when it shows in the list it goes to (`key`: the list the card was
 * dropped on; without one, when the container names read as the state's label).
 */
export function showsWords(
  shows: Shown | false | "filtered",
  target: { key?: string | null; label: string },
): string | null {
  if (shows === "filtered") return "your filters hide it";
  if (shows === false) return "it's off the board";
  if (shows.under === null) return null;
  if (target.key != null) return shows.key === target.key ? null : `it shows under ${shows.under}`;
  return shows.under === target.label ? null : `it shows under ${shows.under}`;
}

/**
 * What a drop on the list under the pointer would do, in words, for the card
 * being dragged: the state it sets (and where it would show then), or why the
 * list takes none. `shows` is only asked for when the drop sets a state.
 */
export function dropOutcome(
  over: { state: string | null; key?: string; label?: string; refuse?: string | null },
  shows: () => Shown | false | "filtered",
  stateLabel: (state: string) => string,
): { refused: boolean; text: string } {
  if (!over.state) return { refused: true, text: over.refuse ?? "This list takes no drop." };
  const target = stateLabel(over.state);
  const words = showsWords(shows(), { key: over.key, label: over.label ?? target });
  return { refused: false, text: `Sets ${target}${words ? `; ${words}` : ""}` };
}

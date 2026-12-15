// The layout editor's moves, pure (core's `layout` kind, ADR 0005,
// docs/specs/ticket-layouts.md 4): each returns new rows. A spot is a place
// in one row's slot; the title is never removed, nor its row.

import {
  elementsFor,
  supports,
  type Element,
  type Layout,
  type LayoutItem,
  type LayoutKind,
  type LayoutOption,
  type Slot,
} from "@dev-hub/core/client";

export type ItemSpot = { row: number; slot: Slot; index: number };

const copy = (rows: Layout): Layout =>
  rows.map((r) => ({ ...r, left: [...r.left], center: [...r.center], right: [...r.right] }));

/** Whether a row holds the title. */
export const holdsTitle = (rows: Layout, row: number, title: string) =>
  [...(rows[row]?.left ?? []), ...(rows[row]?.center ?? []), ...(rows[row]?.right ?? [])].some(
    (i) => i.part === title,
  );

/** Puts `item` at `to`: before the item at `to.index` (the slot's length: its end). */
export function placeItem(rows: Layout, item: LayoutItem, to: ItemSpot): Layout {
  const next = copy(rows);
  const list = next[to.row]?.[to.slot];
  if (!list) return rows;
  list.splice(Math.min(Math.max(to.index, 0), list.length), 0, item);
  return next;
}

/** Moves the item at `from` to `to`, as the slots show now; null takes it out (never the title). */
export function moveItem(rows: Layout, from: ItemSpot, to: ItemSpot | null, title: string): Layout {
  const item = rows[from.row]?.[from.slot][from.index];
  if (!item || (to === null && item.part === title)) return rows;
  const next = copy(rows);
  next[from.row]![from.slot].splice(from.index, 1);
  if (!to) return next;
  // Dropped below its own place: the slot it lands in has lost it above.
  const same = to.row === from.row && to.slot === from.slot;
  const index = same && to.index > from.index ? to.index - 1 : to.index;
  const moved = placeItem(next, item, { ...to, index });
  // A row only the title may hold no `when`: moving the title in drops the row's.
  const row = moved[to.row]!;
  if (item.part === title && row.when) {
    const { when: _, ...rest } = row;
    moved[to.row] = rest;
  }
  return moved;
}

/**
 * Where a drop on `over` (an item's spot or a slot's end) puts an item dragged
 * from `from`: on a later item of its own slot it goes after it (moving down),
 * on any other before it.
 */
export function dropSpot(from: ItemSpot | null, over: ItemSpot): ItemSpot {
  const same = from && from.row === over.row && from.slot === over.slot;
  return same && over.index > from.index ? { ...over, index: over.index + 1 } : over;
}

export function setItem(rows: Layout, at: ItemSpot, item: LayoutItem): Layout {
  const next = copy(rows);
  const list = next[at.row]?.[at.slot];
  if (!list?.[at.index]) return rows;
  list[at.index] = item;
  return next;
}

export const addRow = (rows: Layout): Layout => [...rows, { left: [], center: [], right: [] }];

/** Removes a row and what it holds; never the title's. */
export const removeRow = (rows: Layout, row: number, title: string): Layout =>
  holdsTitle(rows, row, title) ? rows : rows.filter((_, i) => i !== row);

export function moveRow(rows: Layout, row: number, by: -1 | 1): Layout {
  const to = row + by;
  if (to < 0 || to >= rows.length) return rows;
  const next = [...rows];
  [next[row], next[to]] = [next[to]!, next[row]!];
  return next;
}

/**
 * Whether `item` may go into the slot at `to`: not when that slot already
 * holds the same part and either copy shows always (a slot shows a part once,
 * so every copy needs a `when`). Its own place doesn't count.
 */
export function fitsIn(rows: Layout, item: LayoutItem, to: ItemSpot, from?: ItemSpot): boolean {
  const has = (i: LayoutItem) => (i.when ?? []).length > 0;
  return (rows[to.row]?.[to.slot] ?? []).every(
    (other, j) =>
      (from && from.row === to.row && from.slot === to.slot && from.index === j) ||
      other.part !== item.part ||
      (has(other) && has(item)),
  );
}

/** Items whose element their part no longer allows (a field made a choice since) drawn by its first. */
export function normalised(
  rows: Layout,
  kind: Pick<LayoutKind, "title" | "elements">,
  partTypes: Readonly<Record<string, string>> | undefined,
): Layout {
  let changed = false;
  const next = rows.map((r) => {
    const fix = (items: LayoutItem[]) =>
      items.map((i) => {
        const allowed = elementsFor(kind, i.part, partTypes);
        if (allowed.includes(i.element)) return i;
        changed = true;
        return withElement(i, allowed[0]!, kind);
      });
    return { ...r, left: fix(r.left), center: fix(r.center), right: fix(r.right) };
  });
  return changed ? next : rows;
}

/** The offered parts no row names, in the offered order. */
export function unplacedParts(rows: Layout, parts: readonly string[]): string[] {
  const placed = new Set(
    rows.flatMap((r) => [...r.left, ...r.center, ...r.right]).map((i) => i.part),
  );
  return parts.filter((p) => !placed.has(p));
}

/** A part newly placed: its first element, every option at its default. */
export const newItem = (
  part: string,
  kind: Pick<LayoutKind, "elements">,
  partTypes: Readonly<Record<string, string>> | undefined,
): LayoutItem => ({ part, element: elementsFor(kind, part, partTypes)[0]! });

/** The item drawn by another element: the options that one doesn't support go. */
export function withElement(
  item: LayoutItem,
  element: Element,
  kind: Pick<LayoutKind, "title">,
): LayoutItem {
  const next: Record<string, unknown> = { part: item.part, element };
  for (const [key, value] of Object.entries(item)) {
    if (key === "part" || key === "element") continue;
    const kept = key === "when" || key === "priority";
    if (kept || supports(kind, item.part, element, key as LayoutOption)) next[key] = value;
  }
  return next as LayoutItem;
}

/** Sets one option, or leaves it out (its default) when `value` is undefined. */
export function withOption(item: LayoutItem, option: string, value: unknown): LayoutItem {
  const next: Record<string, unknown> = { ...item };
  if (value === undefined) delete next[option];
  else next[option] = value;
  return next as LayoutItem;
}

// The ticket card's and the sidebar row's layouts (T-19,
// docs/specs/ticket-layouts.md): core's `layout` kind with the title as its
// one required part. Old `{ start, end, below }` documents (slice 1's card,
// T-12's row) read as layouts that draw as they did (`reshapeSlots`), and the
// unset row follows the card as T-12 had it (`rowFromCard`). Data only and
// browser-safe.

import type { Element, Entry, Layout, LayoutItem, LayoutRow } from "@dev-hub/core";
import { structureFrom, type Structure } from "./structure.ts";

/** The card's and the row's document: its rows. */
export type CardDoc = { rows: Layout };
export type RowDoc = CardDoc;

/** The part every layout holds once. */
export const TITLE = "title";

/** The type of a part another feature adds to the card and row and draws itself (T-24). */
export const DRAWN = "drawn";

/** The parts tickets draws itself; any other part a layout names is drawn by the feature that adds it. */
const OWN_PARTS = new Set([TITLE, "key", "state", "sessions"]);
export const isDrawnPart = (part: string) => !OWN_PARTS.has(part) && !part.startsWith("field.");

/** The title as the old card and row drew it: up to two lines. */
export const TITLE_ITEM: LayoutItem = { part: TITLE, element: "text", lines: 2 };

/**
 * The elements each part may use, by a fixed part's name or a field's type;
 * the first is what a newly placed part gets and what an old entry drew as.
 */
export const TICKET_ELEMENTS: Readonly<Record<string, readonly Element[]>> = {
  title: ["text"],
  // link: the key opens the ticket's source (T-23); a local ticket's draws as text.
  key: ["text", "badge", "link"],
  state: ["text", "badge", "chip", "dot"],
  sessions: ["icon", "dot", "chip", "text", "badge"],
  text: ["text", "badge", "icon"],
  choice: ["text", "badge", "chip", "dot", "icon"],
  link: ["link", "badge", "text", "icon"],
  // A part another feature adds and draws itself (T-24, `Contribution.parts`): a chip.
  [DRAWN]: ["chip"],
};

/** How each fixed part drew before T-19, as an item's element and options. */
const NATURAL: Readonly<Record<string, Omit<LayoutItem, "part">>> = {
  key: { element: "text", mono: true, tone: "muted" },
  state: { element: "text" },
  sessions: { element: "icon", weight: "medium" },
};

/** An old slot entry as the item that draws it as before: a toned one is a soft badge. */
function itemOf(entry: Entry, structure: Structure): LayoutItem {
  const { part, when, tone } = typeof entry === "string" ? { part: entry } : entry;
  const field = structure.fields.find((f) => `field.${f.name}` === part);
  const natural: Omit<LayoutItem, "part"> = NATURAL[part] ?? {
    element: field?.type === "link" ? "link" : "text",
  };
  return {
    part,
    ...natural,
    ...(tone ? { element: "badge", tone } : {}),
    ...(when && when.length > 0 ? { when } : {}),
  };
}

type Slots = { start?: unknown; end?: unknown; below?: unknown };
/** A slot's entries; anything else (never written by a check) is left out. */
const entries = (value: unknown): Entry[] =>
  Array.isArray(value)
    ? (value as unknown[]).filter(
        (e): e is Entry =>
          typeof e === "string" ||
          (typeof e === "object" &&
            e !== null &&
            typeof (e as { part?: unknown }).part === "string"),
      )
    : [];

/**
 * An old document as rows: start's entries then the title on the left, end's
 * on the right, and below's on a row under it (none when below is empty).
 */
export function layoutFromSlots(doc: Slots, structure: Structure): Layout {
  const items = (value: unknown) => entries(value).map((e) => itemOf(e, structure));
  const below = items(doc.below);
  return [
    { left: [...items(doc.start), TITLE_ITEM], center: [], right: items(doc.end) },
    ...(below.length > 0 ? [{ left: below, center: [], right: [] }] : []),
  ];
}

const isOld = (doc: Record<string, unknown>) =>
  !("rows" in doc) && ["start", "end", "below"].some((k) => k in doc);

/** The card's and the row's `reshape`: an old document read as rows; a current one as it is. */
export function reshapeSlots(
  doc: Record<string, unknown>,
  sources: Readonly<Record<string, Record<string, unknown>>>,
): Record<string, unknown> {
  if (!isOld(doc)) return doc;
  return { rows: layoutFromSlots(doc, structureFrom(sources.structure)) };
}

/** Where the title sits: its row and slot, and its place in that slot. */
export function titleSpot(rows: Layout): { row: number; slot: keyof LayoutRow; index: number } {
  for (const [row, r] of rows.entries()) {
    for (const slot of ["left", "center", "right"] as const) {
      const index = (r[slot] ?? []).findIndex((i) => i.part === TITLE);
      if (index >= 0) return { row, slot, index };
    }
  }
  return { row: 0, slot: "left", index: -1 };
}

/**
 * A card's layout as the sidebar row draws it until the project sets its own
 * (T-12): the title row's right items (after the title, when it is on the
 * right) go to the end of the row under it, or a new row there when that one
 * has a `when` or there is none.
 */
export function rowFromCard(card: CardDoc): RowDoc {
  const rows = card.rows;
  const at = titleSpot(rows);
  const titleRow = rows[at.row];
  if (!titleRow) return card;
  const keep = at.slot === "right" ? titleRow.right.slice(0, at.index + 1) : [];
  const trail = titleRow.right.slice(keep.length);
  if (trail.length === 0) return card;
  const next = rows[at.row + 1];
  const under: LayoutRow[] =
    next && !(next.when && next.when.length > 0)
      ? [appendTo(next, trail)]
      : [{ left: trail, center: [], right: [] }, ...(next ? [next] : [])];
  return {
    rows: [
      ...rows.slice(0, at.row),
      { ...titleRow, right: keep },
      ...under,
      ...rows.slice(at.row + 2),
    ],
  };
}

/** Items added at a row's end: after its last slot that holds something (left when none does). */
function appendTo(row: LayoutRow, items: LayoutItem[]): LayoutRow {
  const slot = row.right.length > 0 ? "right" : row.center.length > 0 ? "center" : "left";
  return { ...row, [slot]: [...row[slot], ...items] };
}

/** Spec 8.3 drew `sessions` at the end; in the sidebar's width it cut titles short, so it sits below (slice 1a). */
export const DEFAULT_CARD: CardDoc = {
  rows: layoutFromSlots({ start: ["key"], below: ["state", "sessions"] }, structureFrom(undefined)),
};

export const DEFAULT_ROW: RowDoc = rowFromCard(DEFAULT_CARD);

// Where a ticket layout's shown rows go (T-19, docs/specs/ticket-layouts.md 3,
// pure): the title's row sets three places as Item's do. The lead is
// that row's left items before the title (all of them when the title isn't on
// the left), the trail its right items after the title (all of them when it
// isn't on the right), drawn at the end of the title's line (T-113), and the
// main column holds the title with the row's other items; every other row
// sits in the main column, above or below.

import type { ShownItem, ShownRow } from "@dev-hub/core/client";
import { TITLE } from "../layouts.ts";

export type Frame = {
  lead: ShownItem[];
  /** The title's row in the main column: the items before the title, the title, those after it. */
  before: ShownItem[];
  title: ShownItem | null;
  after: ShownItem[];
  trail: ShownItem[];
  above: ShownRow[];
  below: ShownRow[];
};

export function frameOf(rows: readonly ShownRow[]): Frame {
  const at = rows.findIndex((r) => [...r.left, ...r.center, ...r.right].some(isTitle));
  // No title among what shows (a stale document): the title leads, every row under it.
  if (at < 0)
    return { lead: [], before: [], title: null, after: [], trail: [], above: [], below: [...rows] };
  const row = rows[at]!;
  const split = (items: ShownItem[]) => {
    const i = items.findIndex(isTitle);
    return { before: items.slice(0, i), title: items[i]!, after: items.slice(i + 1) };
  };
  const frame = (f: Omit<Frame, "above" | "below">): Frame => ({
    ...f,
    above: rows.slice(0, at),
    below: rows.slice(at + 1),
  });
  if (row.left.some(isTitle)) {
    const { before, title, after } = split(row.left);
    return frame({
      lead: before,
      before: [],
      title,
      after: [...after, ...row.center],
      trail: row.right,
    });
  }
  if (row.center.some(isTitle)) {
    const { before, title, after } = split(row.center);
    return frame({ lead: row.left, before, title, after, trail: row.right });
  }
  const { before, title, after } = split(row.right);
  return frame({
    lead: row.left,
    before: [...row.center, ...before],
    title,
    after: [],
    trail: after,
  });
}

const isTitle = (item: ShownItem) => item.part === TITLE;

/** The items the title's row holds besides the title, in fit's order: lead, main, trail. */
export const beside = (f: Frame): ShownItem[] => [...f.lead, ...f.before, ...f.after, ...f.trail];

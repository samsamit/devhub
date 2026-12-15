// A pane's own history (T-60): the views it showed, newest last, and where it
// stands. Pure functions; the layout store keeps one per pane, and the browser's
// timeline follows them (browser-history.ts, docs/specs/pane-history.md).
//
// A closed pane's `null` is only ever the last entry: a view opening there
// takes its place, and a step away from it drops it, so back and forward
// always lead to a view.

import type { ViewRef } from "./feature-ui.ts";
import { isViewRef, sameView } from "./view-ref.ts";

export type PaneHistory = { readonly entries: readonly (ViewRef | null)[]; readonly index: number };

/** Entries kept per pane; the oldest go first. */
export const HISTORY_LIMIT = 50;

export const historyOf = (view: ViewRef | null): PaneHistory => ({ entries: [view], index: 0 });

const current = (h: PaneHistory) => h.entries[h.index] ?? null;

/** `view` opened in the pane: pushed, dropping what was ahead. */
export function record(h: PaneHistory, view: ViewRef | null): PaneHistory {
  const now = current(h);
  if (sameView(now, view)) return h;
  const kept = h.entries.slice(0, now === null ? h.index : h.index + 1);
  if (view === null && kept.length === 0) return historyOf(null);
  const entries = [...kept, view].slice(-HISTORY_LIMIT);
  return { entries, index: entries.length - 1 };
}

/** `view` takes the current entry's place: an update of the same view, not a step. */
export function replace(h: PaneHistory, view: ViewRef | null): PaneHistory {
  if (sameView(current(h), view)) return h;
  // A closed state is only ever the last entry: it drops what was ahead.
  const entries = view === null ? h.entries.slice(0, h.index + 1) : [...h.entries];
  entries[h.index] = view;
  return { entries, index: h.index };
}

/** Moves `by` entries (negative is back), within the ends. */
export function step(h: PaneHistory, by: number): PaneHistory {
  // Leaving a closed state drops it (it is the last entry).
  const entries = current(h) === null && h.index > 0 ? h.entries.slice(0, h.index) : h.entries;
  const index = Math.max(0, Math.min(entries.length - 1, h.index + by));
  if (index === h.index && entries === h.entries) return h;
  return { entries, index };
}

export type HistoryEntry = { index: number; view: ViewRef };

/**
 * What each step back leads to, newest first. `taken` is the view the other
 * pane shows: a view never shows twice, so a step passes its entries while it
 * does, and those of the view the pane shows already.
 */
export const backEntries = (h: PaneHistory, taken: ViewRef | null = null): HistoryEntry[] =>
  walk(h, -1, taken);

/** What each step forward leads to, nearest first; `taken` as in `backEntries`. */
export const forwardEntries = (h: PaneHistory, taken: ViewRef | null = null): HistoryEntry[] =>
  walk(h, 1, taken);

function walk(h: PaneHistory, by: 1 | -1, taken: ViewRef | null): HistoryEntry[] {
  const out: HistoryEntry[] = [];
  let shown = current(h);
  for (let index = h.index + by; index >= 0 && index < h.entries.length; index += by) {
    const view = h.entries[index] ?? null;
    if (!view || sameView(view, taken) || sameView(view, shown)) continue;
    out.push({ index, view });
    shown = view;
  }
  return out;
}

const isHistory = (v: unknown): v is PaneHistory => {
  if (typeof v !== "object" || v === null) return false;
  const h = v as PaneHistory;
  return (
    Array.isArray(h.entries) &&
    h.entries.length > 0 &&
    h.entries.every((e) => e === null || isViewRef(e)) &&
    Number.isInteger(h.index) &&
    h.index >= 0 &&
    h.index < h.entries.length
  );
};

/** Both panes' histories as a browser entry keeps them, null for each one missing or invalid. */
export function readHistories(value: unknown): Record<"center" | "right", PaneHistory | null> {
  const raw = value as { center?: unknown; right?: unknown } | null | undefined;
  return {
    center: isHistory(raw?.center) ? raw.center : null,
    right: isHistory(raw?.right) ? raw.right : null,
  };
}

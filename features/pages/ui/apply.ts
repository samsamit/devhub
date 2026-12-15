// Pages in the browser's store (D13): one item per page, its HTML when the
// view or an event brought it, the latest change first.

import { remove, type HubEvent, type ItemState } from "@dev-hub/core/client";
import { summaryOf, type Page, type PageSummary, type PagesEvent } from "../contract.ts";

/** A page as the store holds it: its HTML is null until a view loaded it or an event carried it. */
export type PageItem = PageSummary & { html: string | null };

export const itemOf = (page: Page): PageItem => ({ ...summaryOf(page), html: page.html });

const newestFirst = (items: ReadonlyMap<string, PageItem>) =>
  [...items.values()]
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
    .map((p) => p.id);

/** One page in, from an event or a verb; an older revision than the store's is ignored. */
export function putPage(state: ItemState<PageItem>, item: PageItem): ItemState<PageItem> {
  const had = state.items.get(item.id);
  if (had && had.revision > item.revision) return state;
  if (had && had.revision === item.revision && (item.html === null || had.html === item.html)) {
    return state;
  }
  const next =
    item.html === null && had?.revision === item.revision ? { ...item, html: had.html } : item;
  const items = new Map(state.items).set(item.id, next);
  return { items, ids: newestFirst(items) };
}

export function applyPagesEvent(state: ItemState<PageItem>, event: HubEvent): ItemState<PageItem> {
  const e = event as PagesEvent;
  if (e.type === "pages.saved") return putPage(state, itemOf(e.page));
  if (e.type === "pages.removed") return remove(state, e.id);
  return state;
}

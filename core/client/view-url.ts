// Both panes' views in a URL's query (T-60): `?c=<kind>&c.<param>=…&r=…`.

import type { PaneId, ViewRef } from "./feature-ui.ts";

/** A browser entry's position in the tab (browser-history.ts); null for one dev-hub didn't write. */
export const positionOf = (state: unknown): number | null => {
  const at = (state as { at?: unknown } | null)?.at;
  return typeof at === "number" && Number.isInteger(at) ? at : null;
};

type PaneViews = { center: ViewRef | null; right: ViewRef | null };

const PREFIX: Record<PaneId, string> = { center: "c", right: "r" };

const ours = (key: string) => /^[cr](\.|$)/.test(key);

/** The query string holding `views`, keeping `search`'s other keys. */
export function urlOf(views: PaneViews, search: string): string {
  const query = new URLSearchParams(search);
  for (const key of Array.from(query.keys())) if (ours(key)) query.delete(key);
  for (const pane of ["center", "right"] as const) {
    const view = views[pane];
    if (!view) continue;
    const p = PREFIX[pane];
    query.append(p, view.kind);
    for (const [key, value] of Object.entries(view.params)) query.append(`${p}.${key}`, value);
  }
  const text = query.toString();
  return text ? `?${text}` : "";
}

/** The views a query string names; null when it names none. */
export function viewsOfUrl(search: string): PaneViews | null {
  const query = new URLSearchParams(search);
  const of = (pane: PaneId): ViewRef | null => {
    const p = PREFIX[pane];
    const kind = query.get(p);
    if (!kind) return null;
    const params: Record<string, string> = {};
    for (const [key, value] of query) {
      if (key.startsWith(`${p}.`)) params[key.slice(p.length + 1)] = value;
    }
    return { kind, params };
  };
  const views = { center: of("center"), right: of("right") };
  return views.center || views.right ? views : null;
}

// Views opened from outside the page (D15, D17): the `hub.openView` verb,
// called by Claude, the CLI or an MCP client, publishes a `hub.openView` event
// and every open window shows that view. `applyViewRequest` is the pure part;
// the shell calls `useViewRequests` once. `openedByAgent` tells a view an
// agent opened from one the person opened (T-68: only the person's own
// opening makes them follow a session).

import { useEffect } from "react";
import type { HubEvent } from "../events.ts";
import type { PaneId, ViewRef } from "./feature-ui.ts";
import { layoutStore, open, sameView, type LayoutState, type LayoutStore } from "./layout.ts";
import { listenToHub, type HubListener } from "./shared-events.ts";

/** The view a `hub.openView` event asks for; null for any other or a malformed event. */
export function viewRequestOf(event: HubEvent): { ref: ViewRef; pane: PaneId } | null {
  if (event.type !== "hub.openView" || typeof event.kind !== "string" || !event.kind) return null;
  const raw = event.params ?? {};
  if (typeof raw !== "object" || raw === null) return null;
  const params: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== "string") return null;
    params[key] = value;
  }
  const pane: PaneId = event.pane === "center" ? "center" : "right";
  return { ref: { kind: event.kind, params }, pane };
}

/** The layout after `event`: unchanged unless it is a `hub.openView`. */
export function applyViewRequest(state: LayoutState, event: HubEvent): LayoutState {
  const request = viewRequestOf(event);
  return request ? open(state, request.ref, request.pane) : state;
}

/** Per layout store, the view each pane shows because an agent opened it there. */
const byAgent = new WeakMap<LayoutStore, Record<PaneId, ViewRef | null>>();

/**
 * Whether `pane` shows a view an agent opened (hub.openView) and the person
 * hasn't opened anything there since: they didn't choose to look at it.
 */
export function openedByAgent(pane: PaneId, store: LayoutStore = layoutStore): boolean {
  const ref = byAgent.get(store)?.[pane];
  const shown = store.getState().views[pane];
  return !!ref && !!shown && sameView(ref, shown);
}

/** Applies every `hub.openView` to `store`; returns the function that stops. */
export function followViewRequests(
  listen: (listener: HubListener) => () => void = listenToHub,
  store: LayoutStore = layoutStore,
): () => void {
  // What the panes show as the page loads (a reload, a new tab) may be an agent's: it counts
  // as one until the person opens something there. A view the person opened was theirs
  // when they first saw it, and following a session never ends, so this loses nothing.
  const { views: loaded } = store.getState();
  const marks: Record<PaneId, ViewRef | null> = { center: loaded.center, right: loaded.right };
  byAgent.set(store, marks);
  // Anything else in the pane since (the person's opening, moving, going back) ends the mark;
  // a view that hands its place over to another (a redirect, `replace`) passes it on.
  const unsubscribe = store.subscribe(() => {
    const { views } = store.getState();
    for (const pane of ["center", "right"] as const) {
      const ref = marks[pane];
      const shown = views[pane];
      if (!ref || (shown && sameView(ref, shown))) continue;
      marks[pane] = shown && store.getChange() === "replace" ? shown : null;
    }
  });
  const unlisten = listen({
    onEvent: (event) => {
      const request = viewRequestOf(event);
      if (!request) return;
      const shown = store.getState().views[request.pane];
      // The person's own view already there stays theirs.
      if (!shown || !sameView(shown, request.ref)) marks[request.pane] = request.ref;
      store.openView(request.ref, request.pane, { byAgent: true });
    },
  });
  return () => {
    unlisten();
    unsubscribe();
    if (byAgent.get(store) === marks) byAgent.delete(store);
  };
}

/** For the shell: show the views Claude, the CLI or an MCP client open. */
export function useViewRequests(): void {
  useEffect(() => followViewRequests(), []);
}

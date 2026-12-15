// The shell's layout (D15): which view each pane shows and how wide the side
// panels are. Features call `openView`, `moveView` and `closeView`; the shell
// reads `useLayout` and `usePanelSizes`. State persists in localStorage.
//
// The state changes are pure functions (`open`, `move`, `close`,
// `applyPanelLayout`), the test seam; the store around them only notifies and
// saves.

import { useMemo, useSyncExternalStore } from "react";
import type { PaneId, ViewRef } from "./feature-ui.ts";
import {
  backEntries,
  forwardEntries,
  historyOf,
  record,
  replace,
  step,
  type HistoryEntry,
  type PaneHistory,
} from "./pane-history.ts";
import { isViewRef, sameView } from "./view-ref.ts";
import { positionOf, viewsOfUrl } from "./view-url.ts";

export type PaneViews = { center: ViewRef | null; right: ViewRef | null };

/** Side panel widths as percentages of the window; `left` is kept while collapsed. */
export type PanelSizes = { left: number; right: number; leftCollapsed: boolean };

export type LayoutState = { views: PaneViews; sizes: PanelSizes };

export const defaultLayout: LayoutState = {
  views: { center: null, right: null },
  sizes: { left: 20, right: 35, leftCollapsed: false },
};

const other = (pane: PaneId): PaneId => (pane === "center" ? "right" : "center");

export { sameView };

/** The pane showing `ref`, or null; the center when both would. */
export function shownIn(views: PaneViews, ref: ViewRef): PaneId | null {
  if (sameView(views.center, ref)) return "center";
  if (sameView(views.right, ref)) return "right";
  return null;
}

/**
 * Shows `ref` in `pane`, replacing what it showed. A view already open in the
 * other pane moves here instead of showing twice.
 */
export function open(state: LayoutState, ref: ViewRef, pane: PaneId): LayoutState {
  const { views } = state;
  if (sameView(views[pane], ref)) return state;
  const next: PaneViews = { ...views, [pane]: ref };
  if (sameView(views[other(pane)], ref)) next[other(pane)] = null;
  return { ...state, views: next };
}

/** Moves the view in `from` to `to`; swaps the two when `to` is occupied. */
export function move(state: LayoutState, from: PaneId, to: PaneId): LayoutState {
  const { views } = state;
  if (from === to || !views[from]) return state;
  return { ...state, views: { ...views, [to]: views[from], [from]: views[to] } };
}

export function close(state: LayoutState, pane: PaneId): LayoutState {
  if (!state.views[pane]) return state;
  return { ...state, views: { ...state.views, [pane]: null } };
}

/**
 * Takes the resizable group's layout (panel id to percentage) after a change.
 * A left size of 0 means collapsed (its last width is kept to expand to); a
 * right size of 0 is ignored, since the right panel is empty then.
 */
export function applyPanelLayout(
  state: LayoutState,
  layout: { left?: number; right?: number },
): LayoutState {
  const { sizes } = state;
  const next: PanelSizes = { ...sizes };
  if (layout.left !== undefined) {
    next.leftCollapsed = layout.left < 1;
    if (!next.leftCollapsed) next.left = round(layout.left);
  }
  if (layout.right !== undefined && layout.right >= 1) next.right = round(layout.right);
  if (
    next.left === sizes.left &&
    next.right === sizes.right &&
    next.leftCollapsed === sizes.leftCollapsed
  ) {
    return state;
  }
  return { ...state, sizes: next };
}

const round = (n: number) => Math.round(n * 10) / 10;

export function setLeftCollapsed(state: LayoutState, leftCollapsed: boolean): LayoutState {
  if (state.sizes.leftCollapsed === leftCollapsed) return state;
  return { ...state, sizes: { ...state.sizes, leftCollapsed } };
}

const isRef = isViewRef;
const isPercent = (v: unknown): v is number => typeof v === "number" && v > 0 && v < 100;

/** Reads saved state, keeping each valid part and defaulting the rest. */
export function parseLayout(text: string | null): LayoutState {
  if (!text) return defaultLayout;
  let raw: { views?: Partial<PaneViews>; sizes?: Partial<PanelSizes> };
  try {
    raw = JSON.parse(text);
  } catch {
    return defaultLayout;
  }
  const d = defaultLayout;
  const views = raw?.views ?? {};
  const sizes = raw?.sizes ?? {};
  return {
    views: {
      center: isRef(views.center) ? views.center : null,
      right: isRef(views.right) ? views.right : null,
    },
    sizes: {
      left: isPercent(sizes.left) ? sizes.left : d.sizes.left,
      right: isPercent(sizes.right) ? sizes.right : d.sizes.right,
      leftCollapsed:
        typeof sizes.leftCollapsed === "boolean" ? sizes.leftCollapsed : d.sizes.leftCollapsed,
    },
  };
}

const STORAGE_KEY = "dev-hub.layout";

/**
 * What the last change to the views was, for the browser's timeline and the
 * panes: `open` a new view (a navigation), `replace` the same place's view
 * (no step of its own), `step` through a pane's history.
 */
export type ViewChange = "open" | "replace" | "step";

export type PaneHistories = Readonly<Record<PaneId, PaneHistory>>;
export type Arrival = { seq: number; how: ViewChange };
/** Where back and forward lead in a pane now, nearest first. */
export type PaneSteps = { back: HistoryEntry[]; forward: HistoryEntry[] };

/**
 * The views the page's URL names; the center's when a hand-made link names one
 * twice. An entry dev-hub wrote (a reload) that names none has both panes
 * empty; null for any other address without views.
 */
function linkedViews(): PaneViews | null {
  try {
    if (typeof location === "undefined") return null;
    const views = viewsOfUrl(location.search);
    if (!views && positionOf(history.state) !== null) return { center: null, right: null };
    return views && sameView(views.center, views.right) ? { ...views, right: null } : views;
  } catch {
    return null;
  }
}

const stepsOf = (history: PaneHistory, taken: ViewRef | null): PaneSteps => ({
  back: backEntries(history, taken),
  forward: forwardEntries(history, taken),
});

type Storage2 = Pick<Storage, "getItem" | "setItem">;

export type LayoutStore = ReturnType<typeof createLayoutStore>;

/** `storage` defaults to localStorage; every access is guarded (private mode, blocked storage). */
export function createLayoutStore(storage?: Storage2 | null) {
  const store = storage === undefined ? browserStorage() : storage;
  let state = load();
  // A reload's come from the browser's entry (browser-history.ts).
  let histories: PaneHistories = {
    center: historyOf(state.views.center),
    right: historyOf(state.views.right),
  };
  let change: ViewChange = "replace";
  // How each pane came to show its view, numbered so a pane acts on each arrival once.
  let seq = 0;
  const arrivals: Record<PaneId, Arrival> = {
    center: { seq: 0, how: "replace" },
    right: { seq: 0, how: "replace" },
  };
  const listeners = new Set<() => void>();
  const openListeners = new Set<(pane: PaneId) => void>();
  let covered: PaneId | null = null;
  let uncover = () => {};

  // This tab's views are its URL's (localStorage is every tab's); else the saved layout's.
  function load(): LayoutState {
    let saved = defaultLayout;
    try {
      saved = parseLayout(store?.getItem(STORAGE_KEY) ?? null);
    } catch {
      // The default layout.
    }
    const views = linkedViews();
    return views ? { ...saved, views } : saved;
  }

  const save = () => {
    try {
      store?.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Not saved; the layout still works for this page.
    }
  };
  const notify = () => {
    for (const l of listeners) l();
  };

  const update = (next: LayoutState) => {
    if (next === state) return;
    state = next;
    save();
    notify();
  };

  /**
   * Shows `next`'s views: each pane whose view changed records it (or, with
   * `how` replace, puts it in place of its current entry), except the panes in
   * `moved`, whose history the caller already moved.
   */
  const navigate = (next: LayoutState, how: ViewChange, moved: Partial<PaneHistories> = {}) => {
    if (next === state && Object.keys(moved).length === 0) return;
    const before = state.views;
    const nextHistories = { ...histories, ...moved };
    for (const pane of ["center", "right"] as const) {
      if (!sameView(before[pane], next.views[pane])) arrivals[pane] = { seq: ++seq, how };
      if (moved[pane] || sameView(before[pane], next.views[pane])) continue;
      const view = next.views[pane];
      nextHistories[pane] =
        how === "replace" ? replace(histories[pane], view) : record(histories[pane], view);
    }
    histories = nextHistories;
    change = how;
    if (next === state) notify();
    else update(next);
  };

  const getSteps = (pane: PaneId) => stepsOf(histories[pane], state.views[other(pane)]);

  /** Moves `pane` to `entry` of its history; nothing at an end. The other pane stays as it is. */
  const stepTo = (pane: PaneId, entry: HistoryEntry | undefined) => {
    if (!entry) return;
    const h = histories[pane];
    navigate(open(state, entry.view, pane), "step", { [pane]: step(h, entry.index - h.index) });
  };

  return {
    getState: () => state,
    /** The last change to the views. */
    getChange: () => change,
    getHistory: (pane: PaneId): PaneHistory => histories[pane],
    /** Where back and forward lead in `pane` now; empty at an end. */
    getSteps,
    getHistories: () => histories,
    /**
     * How many steps back there are in the panes on screen, both together: a
     * closed right pane or a covered one has none, since it can't be focused.
     * Over a covered center, one more uncovers it (`back`).
     */
    getBackCount: () =>
      (covered === "center" ? 1 : getSteps("center").back.length) +
      (covered === "right" || !state.views.right ? 0 : getSteps("right").back.length),
    /** The pane that isn't on screen though it has a view (a phone shows one at a time). */
    getCovered: () => covered,
    setCovered: (pane: PaneId | null, show: () => void = () => {}) => {
      uncover = show;
      if (pane === covered) return;
      covered = pane;
      change = "step";
      notify();
    },
    /** A reloaded tab's histories, each kept only if it stands at the view its pane shows. */
    restoreHistories: (saved: Record<PaneId, PaneHistory | null>) => {
      const of = (pane: PaneId) => {
        const h = saved[pane];
        return h && sameView(h.entries[h.index] ?? null, state.views[pane]) ? h : histories[pane];
      };
      histories = { center: of("center"), right: of("right") };
      notify();
    },
    /** How `pane` came to show its view: the change that put it there, numbered. */
    getArrival: (pane: PaneId): Arrival => arrivals[pane],
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /**
     * `replace`: an update of what the pane shows, not a step back can undo.
     * `byAgent`: nobody here asked for it.
     */
    openView: (
      ref: ViewRef,
      pane: PaneId = "center",
      options: { replace?: boolean; byAgent?: boolean } = {},
    ) => {
      navigate(open(state, ref, pane), options.replace ? "replace" : "open");
      if (!options.replace && !options.byAgent) for (const l of openListeners) l(pane);
    },
    /** Hears each view the person opens, also one the pane shows already; returns the function that stops. */
    onPersonOpen: (listener: (pane: PaneId) => void) => {
      openListeners.add(listener);
      return () => void openListeners.delete(listener);
    },
    /** Shows a feature's start view (e.g. the lead) in the center when the center is empty. */
    openStartView: (ref: ViewRef | undefined) => {
      if (ref && !state.views.center) navigate(open(state, ref, "center"), "replace");
    },
    moveView: (from: PaneId, to: PaneId) => navigate(move(state, from, to), "open"),
    closeView: (pane: PaneId, options: { replace?: boolean } = {}) =>
      navigate(close(state, pane), options.replace ? "replace" : "open"),
    /** One step back in `pane`'s own history. */
    back: (pane: PaneId) => {
      const [before] = getSteps(pane).back;
      if (!before && pane === "right" && covered === "center") uncover();
      else stepTo(pane, before);
    },
    forward: (pane: PaneId) => stepTo(pane, getSteps(pane).forward[0]),
    /** To entry `index` of `pane`'s history (from its list of recent views). */
    go: (pane: PaneId, index: number) => {
      const { back, forward } = getSteps(pane);
      stepTo(
        pane,
        [...back, ...forward].find((e) => e.index === index),
      );
    },
    /**
     * Back to `ref` in `pane`: a step back when that is where back leads, else
     * opened (an in-view "back to the list" link that agrees with the history).
     */
    backTo: (ref: ViewRef, pane: PaneId) => {
      const [before] = getSteps(pane).back;
      if (before && sameView(before.view, ref)) stepTo(pane, before);
      else navigate(open(state, ref, pane), "open");
    },
    applyPanelLayout: (layout: { left?: number; right?: number }) =>
      update(applyPanelLayout(state, layout)),
    setLeftCollapsed: (collapsed: boolean) => update(setLeftCollapsed(state, collapsed)),
  };
}

function browserStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** The page's layout. */
export const layoutStore = createLayoutStore();

/**
 * Shows `ref` in `pane` (default center). `replace`: it takes the place of
 * what the pane showed in its history (a view that hands over to another,
 * e.g. a form to what it made), so back doesn't lead to it again.
 */
export const openView = (ref: ViewRef, pane: PaneId = "center", options?: { replace?: boolean }) =>
  layoutStore.openView(ref, pane, options);
/** Moves a pane's view to the other pane, swapping when that one is occupied. */
export const moveView = (from: PaneId, to: PaneId) => layoutStore.moveView(from, to);
/** Empties a pane; back reopens the view. `replace` when what it showed is gone: back skips it. */
export const closeView = (pane: PaneId, options?: { replace?: boolean }) =>
  layoutStore.closeView(pane, options);
/** One step back or forward in a pane's own history (T-60). */
export const paneBack = (pane: PaneId) => layoutStore.back(pane);
export const paneForward = (pane: PaneId) => layoutStore.forward(pane);
/**
 * An in-view "back to …" link: a step back in the pane's history when `ref`
 * is what it showed before, else `ref` opened, so the link and the pane's
 * back button agree.
 */
export const backToView = (ref: ViewRef, pane: PaneId) => layoutStore.backTo(ref, pane);

/** Where back and forward lead in a pane; re-renders when that changes. */
export function usePaneSteps(pane: PaneId, store: LayoutStore = layoutStore): PaneSteps {
  const read = () => store.getHistory(pane);
  const history = useSyncExternalStore(store.subscribe, read, read);
  const taken = useLayout(store)[other(pane)];
  return useMemo(() => stepsOf(history, taken), [history, taken]);
}

/** What each pane shows. */
export function useLayout(store: LayoutStore = layoutStore): PaneViews {
  const read = () => store.getState().views;
  return useSyncExternalStore(store.subscribe, read, read);
}

/**
 * The pane showing `ref`, or null; re-renders only when that changes. A
 * sidebar entry sets `aria-current="page"` while its view is shown, and the
 * shell's sidebar styles every such entry alike.
 */
export function useShownIn(ref: ViewRef, store: LayoutStore = layoutStore): PaneId | null {
  const read = () => shownIn(store.getState().views, ref);
  return useSyncExternalStore(store.subscribe, read, read);
}

/** The side panels' saved sizes; for the shell. */
export function usePanelSizes(store: LayoutStore = layoutStore): PanelSizes {
  const read = () => store.getState().sizes;
  return useSyncExternalStore(store.subscribe, read, read);
}

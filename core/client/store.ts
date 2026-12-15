// A per-item store for live data (D13, `live-data-ui`). State is keyed by
// id; a component subscribes to one item or to the id list, so an event for
// item X wakes only X's components.
//
// Every change goes through the store's one pure `apply(state, event)`, the
// test seam: unchanged items keep their object identity, a changed item gets
// a new object. Events queue and apply at most once per animation frame.

import { useCallback, useSyncExternalStore } from "react";
import type { HubEvent } from "../events.ts";

export type ItemState<T> = {
  items: ReadonlyMap<string, T>;
  /** Display order. */
  ids: readonly string[];
};

export type Apply<T, E extends HubEvent = HubEvent> = (
  state: ItemState<T>,
  event: E,
) => ItemState<T>;

export const emptyState: ItemState<never> = { items: new Map<string, never>(), ids: [] };

/** State holding `items` in the given order. */
export function fromItems<T>(items: readonly T[], idOf: (item: T) => string): ItemState<T> {
  return { items: new Map(items.map((item) => [idOf(item), item])), ids: items.map(idOf) };
}

/** Adds or replaces one item; a new id goes to the end. */
export function upsert<T>(state: ItemState<T>, id: string, item: T): ItemState<T> {
  const items = new Map(state.items).set(id, item);
  return { items, ids: state.items.has(id) ? state.ids : [...state.ids, id] };
}

export function remove<T>(state: ItemState<T>, id: string): ItemState<T> {
  if (!state.items.has(id)) return state;
  const items = new Map(state.items);
  items.delete(id);
  return { items, ids: state.ids.filter((x) => x !== id) };
}

export type ItemStore<T, E extends HubEvent = HubEvent> = {
  getState: () => ItemState<T>;
  /** Queues an event; it applies on the next flush (next animation frame). */
  dispatch: (event: E) => void;
  /** Applies queued events now and notifies the keys that changed. */
  flush: () => void;
  /**
   * Replaces the whole state, e.g. after loading through a verb; events still
   * queued apply on top. Events already applied before the load answered are
   * replaced by the loaded data, so call it with the freshest load.
   */
  reset: (state: ItemState<T>) => void;
  subscribeItem: (id: string, listener: () => void) => () => void;
  subscribeIds: (listener: () => void) => () => void;
  /** Wakes on every change; for a component that shows the whole collection (e.g. a transcript). */
  subscribe: (listener: () => void) => () => void;
};

const nextFrame = (run: () => void) => {
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
  else setTimeout(run, 16);
};

export function createItemStore<T, E extends HubEvent = HubEvent>(options: {
  apply: Apply<T, E>;
  initial?: ItemState<T>;
  /** How to wait before a flush. Defaults to the next animation frame. */
  schedule?: (flush: () => void) => void;
}): ItemStore<T, E> {
  const schedule = options.schedule ?? nextFrame;
  let state: ItemState<T> = options.initial ?? emptyState;
  let queue: E[] = [];
  let scheduled = false;
  const itemListeners = new Map<string, Set<() => void>>();
  const idsListeners = new Set<() => void>();
  const allListeners = new Set<() => void>();

  const commit = (next: ItemState<T>) => {
    const prev = state;
    if (next === prev) return;
    state = next;
    const woken = new Set<() => void>();
    for (const [id, listeners] of itemListeners) {
      if (prev.items.get(id) !== next.items.get(id)) for (const l of listeners) woken.add(l);
    }
    if (prev.ids !== next.ids) for (const l of idsListeners) woken.add(l);
    for (const l of allListeners) woken.add(l);
    for (const l of woken) l();
  };

  const flush = () => {
    scheduled = false;
    if (queue.length === 0) return;
    const events = queue;
    queue = [];
    commit(events.reduce(options.apply, state));
  };

  const listen = (set: Set<() => void>, listener: () => void) => {
    set.add(listener);
    return () => set.delete(listener);
  };

  return {
    getState: () => state,
    dispatch(event) {
      queue.push(event);
      if (!scheduled) {
        scheduled = true;
        schedule(flush);
      }
    },
    flush,
    reset(next) {
      const events = queue;
      queue = [];
      commit(events.reduce(options.apply, next));
    },
    subscribeItem(id, listener) {
      let set = itemListeners.get(id);
      if (!set) itemListeners.set(id, (set = new Set()));
      const off = listen(set, listener);
      return () => {
        off();
        if (set.size === 0 && itemListeners.get(id) === set) itemListeners.delete(id);
      };
    },
    subscribeIds: (listener) => listen(idsListeners, listener),
    subscribe: (listener) => listen(allListeners, listener),
  };
}

/**
 * One item, or a value selected from it. `select` must return the item, a
 * part of it or a primitive, never a freshly built object (that re-renders
 * on every notify).
 */
export function useItem<T, R = T | undefined>(
  store: ItemStore<T, never>,
  id: string,
  select: (item: T | undefined) => R = (item) => item as R,
): R {
  const subscribe = useCallback((l: () => void) => store.subscribeItem(id, l), [store, id]);
  const read = () => select(store.getState().items.get(id));
  return useSyncExternalStore(subscribe, read, read);
}

/** The id list; a list component renders one row per id. */
export function useIds<T>(store: ItemStore<T, never>): readonly string[] {
  const read = () => store.getState().ids;
  return useSyncExternalStore(store.subscribeIds, read, read);
}

/**
 * The whole state, for a component that shows every item (a transcript).
 * It re-renders on any change; rows still skip work by item identity.
 */
export function useItemState<T>(store: ItemStore<T, never>): ItemState<T> {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}

/** One value for useSyncExternalStore, e.g. a load state; setting the same value wakes no one. */
export function observable<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next: T) => {
      if (next === value) return;
      value = next;
      for (const l of listeners) l();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

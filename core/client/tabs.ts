// Tabs one feature adds to another feature's view of items (`FeatureUi.tabs`,
// docs/specs/ticket-page.md 3). The shell publishes the running features' tabs
// on every registration; a view reads those for its item kind with `useTabs`,
// so a feature switched on or off adds or drops its tab at once. Which tab an
// item's view shows is kept here per item, in memory, so any feature can open
// one (`openItemTab`). Core never names a feature.

import { useSyncExternalStore } from "react";
import type { ItemTab } from "./feature-ui.ts";

const none: readonly ItemTab[] = [];
let byKind: ReadonlyMap<string, readonly ItemTab[]> = new Map();
const open = new Map<string, string>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const notify = () => {
  for (const listener of listeners) listener();
};

const same = (a: readonly ItemTab[] = none, b: readonly ItemTab[]) =>
  a.length === b.length && a.every((tab, i) => tab === b[i]);

/** For the shell: the running features' tabs, by item kind, each list in order. */
export function setTabs(next: ReadonlyMap<string, readonly ItemTab[]>): void {
  const prev = byKind;
  byKind = new Map(
    [...next].map(([on, tabs]) => [on, same(prev.get(on), tabs) ? prev.get(on)! : tabs]),
  );
  notify();
}

/** The tabs running features add to views of this item kind, by `order`; empty when none. */
export function useTabs(on: string): readonly ItemTab[] {
  return useSyncExternalStore(subscribe, () => byKind.get(on) ?? none);
}

const key = (on: string, id: string) => `${on}\n${id}`;

/** Shows this tab in the view of this item (wherever it is open, and when it opens next). */
export function openItemTab(on: string, id: string, tab: string): void {
  if (open.get(key(on, id)) === tab) return;
  open.set(key(on, id), tab);
  notify();
}

/** The tab the view of this item shows, or undefined for its first. */
export function useItemTab(on: string, id: string): string | undefined {
  return useSyncExternalStore(subscribe, () => open.get(key(on, id)));
}

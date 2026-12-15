// Menu entries one feature adds to another feature's items
// (`FeatureUi.itemActions`). The shell publishes the running features' entries
// on every registration; an owner's menu reads those for its item kind with
// `useItemActions` and draws `itemActionsFor`'s list after its own, so a
// feature switched on or off adds or drops its entries at once. Core never
// names a feature.

import { useSyncExternalStore } from "react";
import type { RowAction } from "../ui/custom/RowMenus.tsx";
import type { ItemActions } from "./feature-ui.ts";

const none: readonly ItemActions[] = [];
let byKind: ReadonlyMap<string, readonly ItemActions[]> = new Map();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** For the shell: the running features' item menu entries, by item kind (`ShellUi.itemActions`). */
export function setItemActions(next: ReadonlyMap<string, readonly ItemActions[]>): void {
  byKind = next;
  for (const listener of listeners) listener();
}

/** The entries registered for items of this kind, e.g. "session"; empty when none. */
export function useItemActions(on: string): readonly ItemActions[] {
  return useSyncExternalStore(subscribe, () => byKind.get(on) ?? none);
}

/**
 * One item's entries from these registrations, as they read now: each
 * feature's list in turn with a separator before it, empty when none adds any.
 */
export function itemActionsFor(
  entries: readonly ItemActions[],
  id: string,
  item?: unknown,
): RowAction[] {
  return entries
    .map((entry) => entry.actions(id, item))
    .filter((list) => list.length > 0)
    .flatMap((list) => [{ type: "separator" } as const, ...list]);
}

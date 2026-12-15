// Badges one feature adds to another feature's items (`FeatureUi.badges`).
// The shell publishes the running features' badges on every registration; an
// outlet reads those for its item kind with `useBadges`, so a feature switched
// on or off adds or drops its badges at once. Core never names a feature.

import { useSyncExternalStore } from "react";
import type { BadgeComponent } from "./feature-ui.ts";

const none: readonly BadgeComponent[] = [];
let byKind: ReadonlyMap<string, readonly BadgeComponent[]> = new Map();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

const same = (a: readonly BadgeComponent[] = none, b: readonly BadgeComponent[]) =>
  a.length === b.length && a.every((badge, i) => badge === b[i]);

/**
 * For the shell: the running features' badges, by item kind (`ShellUi.badges`).
 * A kind whose badges are unchanged keeps its array, so its outlets don't re-render.
 */
export function setBadges(next: ReadonlyMap<string, readonly BadgeComponent[]>): void {
  const prev = byKind;
  byKind = new Map(
    [...next].map(([on, badges]) => [on, same(prev.get(on), badges) ? prev.get(on)! : badges]),
  );
  for (const listener of listeners) listener();
}

/** The badges registered for items of this kind, e.g. "session"; empty when none. */
export function useBadges(on: string): readonly BadgeComponent[] {
  return useSyncExternalStore(subscribe, () => byKind.get(on) ?? none);
}

// Views one feature shows under tool calls of its verbs in a chat
// (`FeatureUi.toolViews`). The shell publishes the running features' views on
// every registration; the chat reads them with `useToolViews`, so a feature
// switched on or off adds or drops its views at once. Core never names a feature.

import { useSyncExternalStore, type ComponentType } from "react";
import type { ToolViewProps } from "./feature-ui.ts";

type Views = ReadonlyMap<string, ComponentType<ToolViewProps>>;

let byVerb: Views = new Map();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

const same = (a: Views, b: Views) =>
  a.size === b.size && [...a].every(([verb, View]) => b.get(verb) === View);

/** For the shell: the running features' tool views, by verb (`ShellUi.toolViews`). */
export function setToolViews(next: Views): void {
  if (same(byVerb, next)) return;
  byVerb = next;
  for (const listener of listeners) listener();
}

/** The registered tool views, by verb name (e.g. "hiring.propose"); empty when none. */
export function useToolViews(): Views {
  return useSyncExternalStore(subscribe, () => byVerb);
}

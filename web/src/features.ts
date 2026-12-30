// Finds the feature UIs (D8, D15): each installed feature may default-export a
// `FeatureUi` from `features/<name>/ui/index.tsx`. The build holds every one;
// only the features the server runs (`hub.features`) register, so a feature
// switched off in Settings shows nothing. The user switches features while
// dev-hub runs: core publishes each change as a `hub.features` event, and the
// shell registers the running features' UIs anew, without a reload.

import {
  callVerb,
  collectFeatureUis,
  layoutStore,
  listenToHub,
  setBadges,
  setItemActions,
  setContextKinds,
  setMentions,
  setNeedsYouKinds,
  setProposalEditors,
  setControls,
  setRequests,
  setTabs,
  setToolViews,
  type FeatureUi,
  type HubListener,
  type LayoutStore,
  type PaneId,
  type ShellUi,
} from "@dev-hub/core/client";
import { useSyncExternalStore } from "react";
import { shellMentions } from "./shell/settings-mention.tsx";

/** Every installed feature's UI, by path. */
export const installedUis = import.meta.glob<FeatureUi>("../../features/*/ui/index.tsx", {
  eager: true,
  import: "default",
});

/**
 * The running features' UIs; empty until `loadShellUi` runs, before the app
 * renders. Replaced on each change: components read it with `useShellUi`.
 */
export let shellUi: ShellUi = collectFeatureUis({}, []);

const listeners = new Set<() => void>();
/** Counts registrations, so a list read before a newer change isn't applied over it. */
let changes = 0;
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The running features' UIs; re-renders when a feature is switched on or off. */
export function useShellUi(): ShellUi {
  return useSyncExternalStore(subscribe, () => shellUi);
}

/** Registers the UIs of these features (the ones running), in their order. */
export function registerFeatureUis(running: readonly string[]): void {
  changes += 1;
  shellUi = collectFeatureUis(installedUis, running);
  setBadges(shellUi.badges);
  setRequests(shellUi.requests);
  setControls(shellUi.controls);
  setItemActions(shellUi.itemActions);
  setTabs(shellUi.tabs);
  setToolViews(shellUi.toolViews);
  setProposalEditors(shellUi.proposalEditors);
  setNeedsYouKinds(shellUi.needsYou);
  setMentions([...shellUi.mentions, ...shellMentions]);
  setContextKinds(shellUi.context);
  for (const listener of listeners) listener();
}

const runningNames = async () => {
  const { features } = await callVerb<{ features: { name: string }[] }>("hub.features", {});
  return features.map((f) => f.name);
};

/** Asks the server which features run and registers their UIs. */
export async function loadShellUi(): Promise<void> {
  registerFeatureUis(await runningNames());
}

/**
 * Registers the UIs of the features now running, closing the views of those
 * that stopped (a kind no feature had stays, shown as not available); a
 * center emptied that way shows the start view.
 */
export function applyRunningFeatures(
  running: readonly string[],
  store: LayoutStore = layoutStore,
): void {
  const before = shellUi.views;
  registerFeatureUis(running);
  const { views } = store.getState();
  const gone = (["center", "right"] as PaneId[]).filter((pane) => {
    const kind = views[pane]?.kind;
    return kind !== undefined && before.has(kind) && !shellUi.views.has(kind);
  });
  for (const pane of gone) store.closeView(pane, { replace: true });
  if (gone.includes("center")) store.openStartView(shellUi.startView);
}

/**
 * At start-up: closes the saved layout's views of a kind this build no
 * longer has (a view that moved into Settings, e.g. the project list), so an
 * old layout opens clean instead of on "not available". A kind an installed
 * feature has stays, running or not (switched off, it says so), as do the
 * shell's own `hub.` kinds.
 */
export function dropRemovedViews(
  store: LayoutStore = layoutStore,
  installed: Record<string, FeatureUi> = installedUis,
): void {
  const known = new Set(
    Object.values(installed).flatMap((ui) => (ui.views ?? []).map((v) => v.kind)),
  );
  const { views } = store.getState();
  for (const pane of ["center", "right"] as PaneId[]) {
    const kind = views[pane]?.kind;
    if (kind !== undefined && !kind.startsWith("hub.") && !known.has(kind))
      store.closeView(pane, { replace: true });
  }
}

const namesOf = (features: unknown): string[] | null =>
  Array.isArray(features) &&
  features.every((f) => typeof (f as { name?: unknown } | null)?.name === "string")
    ? features.map((f: { name: string }) => f.name)
    : null;

/**
 * Follows the running features: each `hub.features` event, and after a lost
 * connection (dev-hub restarted) the list read anew. Returns the function that stops.
 */
export function followFeatureUis(
  listen: (listener: HubListener) => () => void = listenToHub,
  store: LayoutStore = layoutStore,
): () => void {
  return listen({
    onEvent: (event) => {
      if (event.type !== "hub.features") return;
      const names = namesOf(event.features);
      if (names) applyRunningFeatures(names, store);
    },
    onReconnect: () => {
      const asked = changes;
      runningNames().then(
        // An event that arrived meanwhile is newer than this answer.
        (names) => asked === changes && applyRunningFeatures(names, store),
        (error: unknown) => console.warn("dev-hub: couldn't reload the running features", error),
      );
    },
  });
}

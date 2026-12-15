// Customisations in the browser (P8, D13): one store item per project,
// feature and name, filled by `hub.customisations` on first use and kept live
// by `hub.customised`, so a component subscribes to its own document only.
// `openCustomisation` asks the shell to show the editing form: Settings opens
// on its Project settings page, at that project.

import { useCallback, useSyncExternalStore } from "react";
import type { CustomisationItem } from "../customisation.ts";
import type { HubEvent } from "../events.ts";
import { callVerb } from "./call-verb.ts";
import { openSettings, projectSettingsItem, SETTINGS_PROJECT_SETTINGS } from "./settings.ts";
import { listenToHub } from "./shared-events.ts";
import { createItemStore, upsert, type ItemState, type ItemStore } from "./store.ts";

/** The store key of one customisation in one project. */
export const customisationKey = (project: string, feature: string, name: string) =>
  `${project}\u0000${feature}\u0000${name}`;

const keyOf = (item: CustomisationItem) => customisationKey(item.project, item.feature, item.name);

/** Applies `hub.customised`: the item it carries replaces the one held. */
export function applyCustomised(
  state: ItemState<CustomisationItem>,
  event: HubEvent,
): ItemState<CustomisationItem> {
  if (event.type !== "hub.customised") return state;
  const item = event.customisation as CustomisationItem;
  return upsert(state, keyOf(item), item);
}

export const customisationStore: ItemStore<CustomisationItem> = createItemStore({
  apply: applyCustomised,
});

const store = customisationStore;
const loading = new Set<string>();
let users = 0;
let stopListening: (() => void) | undefined;
/** Events heard so far, and per key the count when its last event came: a load started before it is older. */
let heard = 0;
const heardAt = new Map<string, number>();

/** Asks `hub.customisations`; each answer replaces its item unless an event for it came since the ask. */
async function fetchItems(input: object): Promise<CustomisationItem[]> {
  const asked = heard;
  const { customisations } = await callVerb<{ customisations: CustomisationItem[] }>(
    "hub.customisations",
    input,
  );
  for (const customisation of customisations) {
    if ((heardAt.get(keyOf(customisation)) ?? 0) <= asked)
      store.dispatch({ type: "hub.customised", customisation });
  }
  store.flush();
  return customisations;
}

/** Asks again for every item held (a reconnect, or features started or stopped). */
function reloadHeld() {
  for (const item of store.getState().items.values()) {
    loading.delete(keyOf(item));
    load(item.project, item.feature, item.name);
  }
}

/**
 * Feeds an event to the store, noting when its item last changed. Features
 * starting or stopping (`hub.features`) change what others add to an item
 * (ADR 0004) with no `hub.customised`, so every item held is asked again.
 */
export function hear(event: HubEvent) {
  if (event.type === "hub.features") return reloadHeld();
  if (event.type !== "hub.customised") return;
  heardAt.set(keyOf(event.customisation as CustomisationItem), ++heard);
  store.dispatch(event);
}

function load(project: string, feature: string, name: string) {
  const key = customisationKey(project, feature, name);
  if (loading.has(key)) return;
  loading.add(key);
  fetchItems({ project, feature, name })
    // Not running, or unreachable: the item stays absent and the view keeps its default.
    .catch(() => {})
    .finally(() => loading.delete(key));
}

/** Lists a project's customisations (the running features') into the store, and resolves to them. */
export const loadCustomisations = (project: string) => fetchItems({ project });

/** Listens to the hub while any component uses a customisation; reloads what it holds on reconnect. */
function use(): () => void {
  if (users++ === 0) {
    stopListening = listenToHub({
      onEvent: hear,
      onReconnect: reloadHeld,
    });
  }
  return () => {
    if (--users === 0) stopListening?.();
  };
}

/**
 * One customisation in one project, live: undefined until it loads, or when
 * no running feature registers it (show the feature's own default then).
 * The item's `document` is the one in force; `stale` lists gone names.
 */
export function useCustomisation(
  project: string,
  feature: string,
  name: string,
): CustomisationItem | undefined {
  const key = customisationKey(project, feature, name);
  const subscribe = useCallback(
    (listener: () => void) => {
      const stop = use();
      const off = store.subscribeItem(key, listener);
      if (!store.getState().items.has(key)) load(project, feature, name);
      return () => {
        off();
        stop();
      };
    },
    [key, project, feature, name],
  );
  const read = () => store.getState().items.get(key);
  return useSyncExternalStore(subscribe, read, read);
}

/** What `openCustomisation` asks for: a project, and optionally one customisation. */
export type CustomiseRequest = {
  project: string;
  /** The project's name, for a project the shell can't name from the tree (core can't look it up). */
  label?: string;
  feature?: string;
  name?: string;
};

const labels = new Map<string, string>();

/** The name `openCustomisation` was given for a project, if any. */
export const projectLabel = (project: string): string | undefined => labels.get(project);

/** Opens a project's settings (Settings, Project settings), at one customisation when named. */
export function openCustomisation(next: CustomiseRequest): void {
  if (next.label) labels.set(next.project, next.label);
  else labels.delete(next.project);
  const part = next.feature && next.name ? `${next.feature}.${next.name}` : undefined;
  openSettings(SETTINGS_PROJECT_SETTINGS, projectSettingsItem(next.project, part));
}

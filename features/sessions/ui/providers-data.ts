// The Claude providers in the browser (D13): a per-item store loaded through
// sessions.providers while something shows them (the Providers page, the
// composer's picker, the sidebar's foot line, the palette), kept live by
// `sessions.providerUpserted` and `sessions.providerRemoved`. Every action
// is a verb (P4).

import {
  callVerb,
  createItemStore,
  errorText,
  fromItems,
  listenToHub,
  observable,
  useIds,
  useItem,
  useItemState,
  type HubEvent,
} from "@dev-hub/core/client";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { AUTO_SWITCH_THRESHOLD, type AutoSwitchSettings } from "../auto-switch.ts";
import type { SessionSummary } from "../chat.ts";
import type { ProviderSettings, ProviderSummary } from "../providers.ts";
import { applyProvidersEvent } from "./providers-view.ts";

export type ProvidersLoad =
  | { state: "loading" }
  | { state: "ready" }
  | { state: "error"; message: string };

export const providersStore = createItemStore<ProviderSummary>({ apply: applyProvidersEvent });
const load = observable<ProvidersLoad>({ state: "loading" });
/** Auto-switch's settings, read with the providers and kept by `sessions.autoSwitch`. */
const autoSwitch = observable<AutoSwitchSettings>({
  on: false,
  threshold: AUTO_SWITCH_THRESHOLD,
  order: [],
});

let loads = 0;

/**
 * Reads every provider; `refresh` asks `claude` again (no model request), `id`
 * only that one. A refresh is someone's own check: its failure is thrown to
 * them (the list stays as it was); a plain read's goes to the load state.
 */
export async function loadProviders(refresh = false, id?: string): Promise<void> {
  const mine = ++loads;
  try {
    const { providers, autoSwitch: settings } = await callVerb<{
      providers: ProviderSummary[];
      autoSwitch: AutoSwitchSettings;
    }>("sessions.providers", refresh ? { refresh, ...(id ? { id } : {}) } : {});
    if (mine !== loads) return;
    providersStore.reset(fromItems(providers, (p) => p.id));
    autoSwitch.set(settings);
    load.set({ state: "ready" });
  } catch (error) {
    if (refresh) throw error;
    if (mine === loads) load.set({ state: "error", message: errorText(error) });
  }
}

function onEvent(event: HubEvent) {
  if (event.type === "sessions.providerUpserted" || event.type === "sessions.providerRemoved") {
    providersStore.dispatch(event);
  } else if (event.type === "sessions.autoSwitch") {
    autoSwitch.set((event as unknown as { settings: AutoSwitchSettings }).settings);
  }
}

let users = 0;
let stopListening: (() => void) | undefined;

function startLoading(): () => void {
  if (users++ === 0) {
    stopListening = listenToHub({ onEvent, onReconnect: () => void loadProviders() });
    void loadProviders();
  }
  return () => {
    if (--users === 0) {
      stopListening?.();
      stopListening = undefined;
    }
  };
}

/** The providers' load state; the first user starts loading and listening, the last stops. */
export function useProvidersLoad(): ProvidersLoad {
  useEffect(startLoading, []);
  return useSyncExternalStore(load.subscribe, load.get, load.get);
}

export const useProviderIds = () => useIds(providersStore);
export const useProvider = (id: string) => useItem(providersStore, id);
/** Every provider, for what compares them (the forms' sharing line, the picker, the foot). */
export function useAllProviders(): ProviderSummary[] {
  const state = useItemState(providersStore);
  return useMemo(() => state.ids.flatMap((id) => state.items.get(id) ?? []), [state]);
}

/** Auto-switch's settings, live (load them with `useProvidersLoad`). */
export function useAutoSwitch(): AutoSwitchSettings {
  return useSyncExternalStore(autoSwitch.subscribe, autoSwitch.get, autoSwitch.get);
}

/** Changes auto-switch's settings; the answer is kept at once, the event confirms it. */
export async function setAutoSwitch(patch: Partial<AutoSwitchSettings>): Promise<void> {
  const { autoSwitch: settings } = await callVerb<{ autoSwitch: AutoSwitchSettings }>(
    "sessions.setAutoSwitch",
    patch,
  );
  autoSwitch.set(settings);
}

/** Now, ticking each minute: a window past its reset reads as reset without a reload. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const upserted = (provider: ProviderSummary) => {
  providersStore.dispatch({ type: "sessions.providerUpserted", provider });
  return provider;
};

export const addProvider = async (settings: ProviderSettings) =>
  upserted(
    (await callVerb<{ provider: ProviderSummary }>("sessions.addProvider", settings)).provider,
  );

export const updateProvider = async (id: string, settings: Partial<ProviderSettings>) =>
  upserted(
    (await callVerb<{ provider: ProviderSummary }>("sessions.updateProvider", { id, ...settings }))
      .provider,
  );

export const makeDefault = async (id: string) =>
  upserted(
    (await callVerb<{ provider: ProviderSummary }>("sessions.setDefaultProvider", { id })).provider,
  );

export async function removeProvider(id: string): Promise<void> {
  await callVerb("sessions.removeProvider", { id });
  providersStore.dispatch({ type: "sessions.providerRemoved", id });
}

/** Moves a session to a provider (and a model it offers, when asked). */
export const moveSession = (id: string, providerId: string, model?: string | null) =>
  callVerb<{ session: SessionSummary }>("sessions.setProvider", {
    id,
    providerId,
    ...(model !== undefined ? { model } : {}),
  });

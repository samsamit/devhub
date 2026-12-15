// The default provider's account and usage limits in the browser (D13):
// loaded through sessions.account while something shows it (the sidebar's
// warning), then kept current by the default's `sessions.account` events.

import { callVerb, listenToHub, type HubEvent } from "@dev-hub/core/client";
import { useSyncExternalStore } from "react";
import type { AccountState } from "../usage.ts";
import { errorText } from "./data.ts";

export type AccountView =
  | { state: "loading" }
  | { state: "ready"; account: AccountState }
  | { state: "error"; message: string };

let current: AccountView = { state: "loading" };
const listeners = new Set<() => void>();
let stopHub: (() => void) | undefined;
let loads = 0;

function set(next: AccountView) {
  current = next;
  for (const l of listeners) l();
}

/** Asks the host; `refresh` makes it ask `claude` again. */
export function loadAccount(refresh = false) {
  const load = ++loads;
  if (refresh || current.state === "error") set({ state: "loading" });
  callVerb<AccountState>(
    "sessions.account",
    refresh ? { refresh, default: true } : { default: true },
  )
    .then((account) => load === loads && set({ state: "ready", account }))
    .catch(
      (error: unknown) => load === loads && set({ state: "error", message: errorText(error) }),
    );
}

function onEvent(event: HubEvent) {
  // Sent for any provider: this view is the default's.
  if (event.type !== "sessions.account") return;
  if ((event.state as { default?: boolean } | undefined)?.default === false) return;
  ++loads; // An answer still on its way is older than this.
  set({ state: "ready", account: event.state as AccountState });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    stopHub = listenToHub({ onEvent, onReconnect: () => loadAccount() });
    loadAccount();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopHub?.();
      stopHub = undefined;
    }
  };
}

const get = () => current;

export function useAccount(): AccountView {
  return useSyncExternalStore(subscribe, get, get);
}

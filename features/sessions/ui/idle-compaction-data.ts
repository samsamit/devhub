// Idle compaction's settings in the browser (T-100): read through
// sessions.idleCompaction while Settings → Compaction shows them, kept live by
// `sessions.idleCompaction`, changed only through sessions.setIdleCompaction (P4).

import { callVerb, errorText, listenToHub, observable, type HubEvent } from "@dev-hub/core/client";
import { useEffect, useSyncExternalStore } from "react";
import type { IdleCompactionSettings } from "../idle-compaction.ts";

export type IdleCompactionState =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; settings: IdleCompactionSettings };

const current = observable<IdleCompactionState>({ state: "loading" });
let loads = 0;

export async function loadIdleCompaction(): Promise<void> {
  const mine = ++loads;
  try {
    const { settings } = await callVerb<{ settings: IdleCompactionSettings }>(
      "sessions.idleCompaction",
      {},
    );
    if (mine === loads) current.set({ state: "ready", settings });
  } catch (error) {
    if (mine === loads) current.set({ state: "error", message: errorText(error) });
  }
}

function onEvent(event: HubEvent) {
  if (event.type !== "sessions.idleCompaction") return;
  const { settings } = event as unknown as { settings: IdleCompactionSettings };
  current.set({ state: "ready", settings });
}

let users = 0;
let stopListening: (() => void) | undefined;

function startLoading(): () => void {
  if (users++ === 0) {
    stopListening = listenToHub({ onEvent, onReconnect: () => void loadIdleCompaction() });
    void loadIdleCompaction();
  }
  return () => {
    if (--users === 0) {
      stopListening?.();
      stopListening = undefined;
    }
  };
}

/** The settings, live; the first user starts loading and listening, the last stops. */
export function useIdleCompaction(): IdleCompactionState {
  useEffect(startLoading, []);
  return useSyncExternalStore(current.subscribe, current.get, current.get);
}

/** Changes some of them (the user's call; agents can't). */
export async function setIdleCompaction(patch: Partial<IdleCompactionSettings>): Promise<void> {
  const { settings } = await callVerb<{ settings: IdleCompactionSettings }>(
    "sessions.setIdleCompaction",
    patch,
  );
  current.set({ state: "ready", settings });
}

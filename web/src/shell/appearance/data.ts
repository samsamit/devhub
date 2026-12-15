// The appearance as Settings → Appearance holds it (docs/specs/appearance.md
// 8): read through hub.appearance while the page shows, kept live by
// `hub.appearance` events (whoever made the change), changed only through
// hub.setAppearance and hub.undoAppearance (P4).

import {
  callVerb,
  errorText,
  listenToHub,
  observable,
  type Appearance,
  type AppearanceBy,
  type AppearanceEvent,
  type HubEvent,
} from "@dev-hub/core/client";
import { useEffect, useSyncExternalStore } from "react";

export type Saved = {
  revision: number;
  appearance: Appearance;
  by: AppearanceBy | null;
  at: string | null;
};

export type AppearanceState =
  | { state: "loading" }
  | { state: "error"; message: string }
  | ({ state: "ready" } & Saved);

const current = observable<AppearanceState>({ state: "loading" });
let loads = 0;

export async function loadAppearance(): Promise<void> {
  const mine = ++loads;
  try {
    const out = await callVerb<Saved>("hub.appearance", {});
    if (mine === loads) {
      current.set({
        state: "ready",
        revision: out.revision,
        appearance: out.appearance,
        by: out.by,
        at: out.at,
      });
    }
  } catch (error) {
    if (mine === loads) current.set({ state: "error", message: errorText(error) });
  }
}

function onEvent(event: HubEvent) {
  if (event.type !== "hub.appearance") return;
  const { revision, appearance, by, at } = event as unknown as AppearanceEvent;
  loads++;
  current.set({ state: "ready", revision, appearance, by, at });
}

let users = 0;
let stop: (() => void) | undefined;

function start(): () => void {
  if (users++ === 0) {
    stop = listenToHub({ onEvent, onReconnect: () => void loadAppearance() });
    void loadAppearance();
  }
  return () => {
    if (--users === 0) {
      stop?.();
      stop = undefined;
    }
  };
}

/** The saved appearance, live; the first user starts loading and listening, the last stops. */
export function useSavedAppearance(): AppearanceState {
  useEffect(start, []);
  return useSyncExternalStore(current.subscribe, current.get, current.get);
}

type Changed = { revision: number; appearance: Appearance; changed: boolean };

/** Saves a whole draft, refused if the appearance changed since `revision`. */
export async function saveAppearance(draft: Appearance, revision: number): Promise<Changed> {
  const out = await callVerb<Changed>("hub.setAppearance", { replace: draft, revision });
  // In force now; the event that follows says the same, with who and when.
  const now = current.get();
  if (now.state !== "ready" || now.revision < out.revision) {
    loads++;
    current.set({
      state: "ready",
      revision: out.revision,
      appearance: out.appearance,
      by: { kind: "person" },
      at: new Date().toISOString(),
    });
  }
  return out;
}

/** Undoes the change at `current` (back to the revision before it). */
export async function undoAppearance(current: number): Promise<Changed> {
  return callVerb<Changed>("hub.undoAppearance", { current });
}

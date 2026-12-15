// Resume after a restart in the browser (docs/specs/restart-resume.md 2): read
// through sessions.restartResume while Settings → Permissions shows it, kept
// live by `sessions.restartResume`, changed only through
// sessions.setRestartResume (P4).

import { callVerb, errorText, listenToHub, observable, type HubEvent } from "@dev-hub/core/client";
import { useEffect, useSyncExternalStore } from "react";

export type RestartResumeState =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; on: boolean };

const current = observable<RestartResumeState>({ state: "loading" });
let loads = 0;

export async function loadRestartResume(): Promise<void> {
  const mine = ++loads;
  try {
    const { on } = await callVerb<{ on: boolean }>("sessions.restartResume", {});
    if (mine === loads) current.set({ state: "ready", on });
  } catch (error) {
    if (mine === loads) current.set({ state: "error", message: errorText(error) });
  }
}

function onEvent(event: HubEvent) {
  if (event.type !== "sessions.restartResume") return;
  current.set({ state: "ready", on: (event as unknown as { on: boolean }).on });
}

let users = 0;
let stopListening: (() => void) | undefined;

function startLoading(): () => void {
  if (users++ === 0) {
    stopListening = listenToHub({ onEvent, onReconnect: () => void loadRestartResume() });
    void loadRestartResume();
  }
  return () => {
    if (--users === 0) {
      stopListening?.();
      stopListening = undefined;
    }
  };
}

/** The switch, live; the first user starts loading and listening, the last stops. */
export function useRestartResume(): RestartResumeState {
  useEffect(startLoading, []);
  return useSyncExternalStore(current.subscribe, current.get, current.get);
}

/** Turns it on or off (the user's call; agents can't). */
export async function setRestartResume(on: boolean): Promise<void> {
  const out = await callVerb<{ on: boolean }>("sessions.setRestartResume", { on });
  current.set({ state: "ready", on: out.on });
}

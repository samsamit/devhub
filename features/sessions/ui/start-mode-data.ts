// The start mode in the browser (docs/specs/start-mode.md): read through
// sessions.startMode while something shows it (Settings' Permissions page, the
// New session view), kept live by `sessions.startMode`, changed only through
// sessions.setStartMode (P4).

import { callVerb, errorText, listenToHub, observable, type HubEvent } from "@dev-hub/core/client";
import { useEffect, useSyncExternalStore } from "react";
import type { PermissionMode, StartMode } from "../chat.ts";

export type StartModeState =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; mode: StartMode; claudeDefault: PermissionMode | null };

const current = observable<StartModeState>({ state: "loading" });
let loads = 0;

/** Reads the start mode and Claude Code's own default. */
export async function loadStartMode(): Promise<void> {
  const mine = ++loads;
  try {
    const out = await callVerb<{ mode: StartMode; claudeDefault: PermissionMode | null }>(
      "sessions.startMode",
      {},
    );
    if (mine === loads) current.set({ state: "ready", ...out });
  } catch (error) {
    if (mine === loads) current.set({ state: "error", message: errorText(error) });
  }
}

function onEvent(event: HubEvent) {
  if (event.type !== "sessions.startMode") return;
  const { mode } = event as unknown as { mode: StartMode };
  const now = current.get();
  current.set({
    state: "ready",
    mode,
    claudeDefault: now.state === "ready" ? now.claudeDefault : null,
  });
}

let users = 0;
let stopListening: (() => void) | undefined;

function startLoading(): () => void {
  if (users++ === 0) {
    stopListening = listenToHub({ onEvent, onReconnect: () => void loadStartMode() });
    void loadStartMode();
  }
  return () => {
    if (--users === 0) {
      stopListening?.();
      stopListening = undefined;
    }
  };
}

/** The start mode, live; the first user starts loading and listening, the last stops. */
export function useStartMode(): StartModeState {
  useEffect(startLoading, []);
  return useSyncExternalStore(current.subscribe, current.get, current.get);
}

/** Sets the start mode (the user's call; sessions.setStartMode is an approve verb). */
export async function setStartMode(mode: StartMode): Promise<void> {
  const out = await callVerb<{ mode: StartMode }>("sessions.setStartMode", { mode });
  const now = current.get();
  current.set({
    state: "ready",
    mode: out.mode,
    claudeDefault: now.state === "ready" ? now.claudeDefault : null,
  });
}

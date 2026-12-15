// The Scripts page's data: scripts.list, loaded while the page is open and again when a setting
// that names a command changes (its feature's event) or the folder changes through scripts.

import { callVerb, listenToHub, observable, type HubEvent } from "@dev-hub/core/client";
import { useEffect, useSyncExternalStore } from "react";
import type { Use } from "../uses.ts";

export type FolderFile = { name: string; path: string; executable: boolean };
export type ScriptsList = {
  folder: string;
  files: FolderFile[];
  projects: { id: string; name: string; uses: Use[] }[];
  shared: Use[];
};
export type { Use };
export type ScriptsState =
  | { state: "loading" }
  | { state: "error"; message: string }
  | ({ state: "ready" } & ScriptsList);

export const scripts = observable<ScriptsState>({ state: "loading" });

/** Events after which what uses a command may read otherwise. */
const RELOAD = new Set([
  "scripts.changed",
  "workspaces.setting",
  "triggers.upserted",
  "triggers.removed",
  "projects.editor",
  "projects.added",
  "projects.removed",
  "connectors.connection",
  "connectors.removed",
  "hub.features",
]);

let loads = 0;
export async function loadScripts(): Promise<void> {
  const mine = ++loads;
  try {
    const out = await callVerb<ScriptsList>("scripts.list", {});
    if (mine === loads) scripts.set({ state: "ready", ...out });
  } catch (error) {
    if (mine === loads && scripts.get().state !== "ready") {
      scripts.set({ state: "error", message: (error as Error).message });
    }
  }
}

/** The list, loaded and kept current while a component uses it. */
export function useScripts(): ScriptsState {
  useEffect(() => {
    void loadScripts();
    return listenToHub({
      onEvent: (event: HubEvent) => {
        if (RELOAD.has(event.type)) void loadScripts();
      },
      onReconnect: () => void loadScripts(),
    });
  }, []);
  return useSyncExternalStore(scripts.subscribe, scripts.get, scripts.get);
}

export const repin = (id: string) => callVerb("scripts.repin", { id });
export const moveHere = (id: string) => callVerb<{ path: string }>("scripts.moveHere", { id });
export const openFile = (name: string) => callVerb("scripts.openInEditor", { name });
export const reveal = (name?: string) =>
  callVerb("scripts.reveal", name === undefined ? {} : { name });
export const createScript = (kind: string, name: string) =>
  callVerb<{ path: string }>("scripts.create", { kind, name });

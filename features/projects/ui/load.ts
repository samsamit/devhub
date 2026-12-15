// Loading the projects list for its part of Settings and the sidebar's tree:
// the first one on screen loads through `projects.list` and listens to the hub;
// the last one to leave stops listening.

import { callVerb, fromItems, listenToHub } from "@dev-hub/core/client";
import { useSyncExternalStore } from "react";
import type { Project } from "../project.ts";
import { projectsStore as store } from "./store.ts";

export type Load = { state: "loading" } | { state: "ready" } | { state: "error"; message: string };

export const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

let load: Load = { state: "loading" };
const listeners = new Set<() => void>();
let users = 0;
let stopListening: (() => void) | undefined;

const set = (next: Load) => {
  load = next;
  for (const l of listeners) l();
};

function reload() {
  // Hidden ones too, for Settings' list; the tree leaves them out.
  callVerb<{ projects: Project[] }>("projects.list", { includeHidden: true })
    .then(({ projects }) => {
      store.reset(fromItems(projects, (p) => p.id));
      set({ state: "ready" });
    })
    .catch((error: unknown) => set({ state: "error", message: errorText(error) }));
}

export function retryProjects() {
  set({ state: "loading" });
  reload();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (users++ === 0) {
    reload();
    // Load again after a dropped socket reconnects.
    stopListening = listenToHub({ onEvent: store.dispatch, onReconnect: reload });
  }
  return () => {
    listeners.delete(listener);
    if (--users === 0) stopListening?.();
  };
}

const read = () => load;

/** Keeps the list loaded and live until the returned function runs (the sidebar's tree). */
export const holdProjects = () => subscribe(() => {});

/** The load's state, and a subscription to its changes that doesn't load by itself. */
export const projectsLoad = {
  get: read,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};

export function useProjectsLoad(): Load {
  return useSyncExternalStore(subscribe, read, read);
}

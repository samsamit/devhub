// The projects' syncs in the browser (docs/specs/branch-sync.md 7): loaded through sync.status and
// kept live per project by `sync.status` events (D13).

import {
  callVerb,
  createItemStore,
  errorText,
  fromItems,
  listenToHub,
  observable,
  remove,
  upsert,
  type HubEvent,
} from "@dev-hub/core/client";
import { useEffect, useSyncExternalStore } from "react";
import type { SyncProject } from "../contract.ts";

/** Each project's sync, by the project's id. */
export const syncStore = createItemStore<SyncProject>({
  apply: (state, event: HubEvent) => {
    const e = event as { type: string; project?: SyncProject; id?: string };
    if (e.type === "sync.status" && e.project) return upsert(state, e.project.id, e.project);
    if (e.type === "projects.removed" && e.id) return remove(state, e.id);
    return state;
  },
});

export type Load = { state: "loading" | "ready" } | { state: "error"; message: string };
export const load = observable<Load>({ state: "loading" });

let users = 0;
let stop: (() => void) | undefined;
/** Events heard: a read answered after one is older than it, and read again. */
let heard = 0;
/** Reads begun: only the last one fills the store. */
let reads = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

async function read(wait = 2_000): Promise<void> {
  const mine = ++reads;
  const before = heard;
  clearTimeout(retryTimer);
  try {
    const { projects } = await callVerb<{ projects: SyncProject[] }>("sync.status", {});
    if (mine !== reads) return;
    if (heard !== before) return await read();
    syncStore.flush();
    syncStore.reset(fromItems(projects, (p) => p.id));
    load.set({ state: "ready" });
  } catch (error) {
    if (mine !== reads || users === 0) return;
    load.set({ state: "error", message: errorText(error) });
    retryTimer = setTimeout(() => void read(Math.min(wait * 2, 60_000)), wait);
  }
}

export const retry = () => void read();

/** Keeps the syncs loaded and live while something shows them. */
export function startLoading(): () => void {
  if (users++ === 0) {
    void read();
    stop = listenToHub({
      onEvent: (event) => {
        if (event.type !== "sync.status" && event.type !== "projects.removed") return;
        heard++;
        syncStore.dispatch(event);
      },
      onReconnect: () => void read(),
    });
  }
  return () => {
    if (--users > 0) return;
    stop?.();
    reads++;
    clearTimeout(retryTimer);
    load.set({ state: "loading" });
  };
}

export function useSyncLoad(): Load {
  useEffect(startLoading, []);
  return useSyncExternalStore(load.subscribe, load.get);
}

const commits = (n: number, kind = "") => `${n} ${kind}commit${n === 1 ? "" : "s"}`;

/** "main is 2 commits behind origin, with 1 local commit"; "" when level. */
export function countsOf({ setting, status }: SyncProject): string {
  const { behind, ahead } = status;
  const local = ahead ? commits(ahead, "local ") : "";
  if (!behind) return local && `${setting.branch} has ${local}`;
  const text = `${setting.branch} is ${commits(behind)} behind ${setting.remote}`;
  return local ? `${text}, with ${local}` : text;
}

export function ago(iso: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / (24 * 60))} days ago`;
}

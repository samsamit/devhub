// What needs the person, in the browser (pr-attention.md 3, D13): pulls.needsYou's list, loaded
// once by the first component that shows it and replaced by each `pulls.needsYou` event, which
// carries the whole (short) list. A reconnect loads it again.

import { callVerb, errorText, listenToHub, observable, type HubEvent } from "@dev-hub/core/client";
import { useEffect, useSyncExternalStore } from "react";
import type { NeedsYouList, NeedsYouPr } from "../poller.ts";

export type NeedsYouState =
  | { state: "loading" }
  | { state: "ready"; projects: NeedsYouList }
  | { state: "error"; message: string };

export const needsYouStore = observable<NeedsYouState>({ state: "loading" });

/** Counts the events heard: a read answered after one is older than it, and left. */
let heard = 0;

async function reload() {
  const before = heard;
  try {
    const { projects } = await callVerb<{ projects: NeedsYouList }>("pulls.needsYou", {});
    if (heard === before) needsYouStore.set({ state: "ready", projects });
  } catch (error) {
    if (heard === before) needsYouStore.set({ state: "error", message: errorText(error) });
  }
}

function onEvent(event: HubEvent) {
  if (event.type !== "pulls.needsYou") return;
  heard++;
  needsYouStore.set({
    state: "ready",
    projects: (event as unknown as { projects: NeedsYouList }).projects,
  });
}

let users = 0;
let stop: (() => void) | undefined;

function start(): () => void {
  if (users++ === 0) {
    void reload();
    stop = listenToHub({ onEvent, onReconnect: () => void reload() });
  }
  return () => {
    if (--users === 0) {
      stop?.();
      needsYouStore.set({ state: "loading" });
    }
  };
}

/** Keeps the list loaded and live while a component shows it; gives its state. */
export function useNeedsYou(): NeedsYouState {
  useEffect(start, []);
  return useSyncExternalStore(needsYouStore.subscribe, needsYouStore.get);
}

export function retryNeedsYou() {
  needsYouStore.set({ state: "loading" });
  void reload();
}

/** A PR that needs the person, with its project. */
export type NeedsYouRow = NeedsYouPr & { projectId: string; projectName: string };

/** Every row, most urgent first, then newest, across projects. */
export function rowsOf(projects: NeedsYouList, rank: (pr: NeedsYouPr) => number): NeedsYouRow[] {
  return projects
    .flatMap((p) => p.prs.map((pr) => ({ ...pr, projectId: p.id, projectName: p.name })))
    .sort((a, b) => rank(a) - rank(b) || b.updatedAt.localeCompare(a.updatedAt));
}

// A workspace's app in the browser (workspace-app.md 3): one item per ticket,
// fed by workspaces.app (every project's at once) and its event, through one
// pure apply. One poller per tab while any chip is on screen: every 15 s while
// a shown app is starting, every 60 s otherwise, only while the page is
// visible; once more when it becomes visible again and on reconnect. The
// server answers from memory, so polling costs a command run only when stale.

import { callVerb, listenToHub, type HubEvent } from "@dev-hub/core/client";
import { createItemStore, remove, upsert, useItem, type ItemState } from "@dev-hub/core/client";
import { useEffect } from "react";
import type { AppReading } from "../contract.ts";

export const POLL_MS = { starting: 15_000, other: 60_000 };

/** The same reading but for when it was checked: the item keeps its identity. */
const same = (a: AppReading | undefined, b: AppReading) =>
  !!a &&
  a.workspaceId === b.workspaceId &&
  a.current === b.current &&
  a.error === b.error &&
  JSON.stringify(a.app) === JSON.stringify(b.app);

/**
 * Readings into the state, keyed by ticket; an unchanged one keeps its object. `whole`: they are
 * every reading there is (every project's answer), so a ticket missing from them goes (an event
 * missed while no chip listened, or during a disconnect).
 */
export function mergeReadings(
  state: ItemState<AppReading>,
  readings: readonly AppReading[],
  whole = false,
): ItemState<AppReading> {
  let next = state;
  if (whole) {
    const kept = new Set(readings.map((r) => r.ticketId));
    next = dropWhere(next, (r) => !kept.has(r.ticketId));
  }
  for (const r of readings) {
    if (!same(next.items.get(r.ticketId), r)) next = upsert(next, r.ticketId, r);
  }
  return next;
}

function dropWhere(state: ItemState<AppReading>, gone: (r: AppReading) => boolean) {
  let next = state;
  for (const [id, r] of state.items) if (gone(r)) next = remove(next, id);
  return next;
}

export function applyApp(state: ItemState<AppReading>, event: HubEvent): ItemState<AppReading> {
  const e = event as unknown as {
    type: string;
    projectId?: string;
    ticketId?: string;
    id?: string;
  };
  if (e.type === "workspaces.app") return mergeReadings(state, [event as unknown as AppReading]);
  if (e.type === "workspaces.removed") return e.ticketId ? remove(state, e.ticketId) : state;
  if (e.type === "workspaces.setting") return dropWhere(state, (r) => r.projectId === e.projectId);
  if (e.type === "projects.removed") return dropWhere(state, (r) => r.projectId === e.id);
  return state;
}

export const appStore = createItemStore<AppReading>({ apply: applyApp });

const take = (r: { projects: { apps: AppReading[] }[] }, whole = false) =>
  appStore.reset(
    mergeReadings(
      appStore.getState(),
      r.projects.flatMap((p) => p.apps),
      whole,
    ),
  );

let users = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let stopListening: (() => void) | undefined;
let loading = false;

const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";

function schedule() {
  clearTimeout(timer);
  if (users === 0) return;
  // Only a starting app the server still checks: a done ticket's last reading isn't asked again.
  const recent = Date.now() - 2 * POLL_MS.other;
  const starting = [...appStore.getState().items.values()].some(
    (r) =>
      r.current &&
      r.app?.state === "starting" &&
      r.checkedAt !== null &&
      Date.parse(r.checkedAt) > recent,
  );
  timer = setTimeout(tick, starting ? POLL_MS.starting : POLL_MS.other);
}

async function tick() {
  if (users === 0) return;
  if (hidden() || loading) return schedule();
  loading = true;
  try {
    take(await callVerb<{ projects: { apps: AppReading[] }[] }>("workspaces.app", {}), true);
  } catch {
    // The chips keep what they showed; the next tick tries again.
  } finally {
    loading = false;
    schedule();
  }
}

const onVisible = () => {
  if (!hidden()) void tick();
};

function startPolling(): () => void {
  if (users++ === 0) {
    void tick();
    stopListening = listenToHub({
      onEvent: (e) => appStore.dispatch(e),
      onReconnect: () => void tick(),
    });
    document.addEventListener("visibilitychange", onVisible);
  }
  return () => {
    if (--users === 0) {
      clearTimeout(timer);
      stopListening?.();
      document.removeEventListener("visibilitychange", onVisible);
    }
  };
}

/** The ticket's app reading while the component is on screen (the poller runs meanwhile). */
export function useApp(ticketId: string): AppReading | undefined {
  useEffect(startPolling, []);
  return useItem(appStore, ticketId);
}

/** The person's Check again: asks the ticket's command now (never twice within 5 s, server side). */
export async function checkApp(r: AppReading): Promise<void> {
  take(
    await callVerb<{ projects: { apps: AppReading[] }[] }>("workspaces.app", {
      projectId: r.projectId,
      ticketId: r.ticketId,
      refresh: true,
    }),
  );
}

// The dashboard in the browser (D13): one store entry per project row,
// loaded through dashboard.now and kept live by dashboard.changed, which
// carries the changed row; each tile reads the rows it shows. The project list
// (for the filter) comes from projects.list and its events. A range's series
// loads per view through dashboard.series, again when the range changes and,
// at most every SERIES_REFRESH_MS, when a shown project's row changes.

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
  type ItemState,
} from "@dev-hub/core/client";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { comparedTo } from "../aggregate.ts";
import type { Account, NowRow, SeriesRow, Sources } from "../contract.ts";
import type { Selection } from "./params.ts";

export type Load = { state: "loading" } | { state: "ready" } | { state: "error"; message: string };

export type Project = { id: string; name: string; hidden: boolean };

/** Applies one hub event to the rows. Pure: the store's test seam. */
export function applyRowEvent(state: ItemState<NowRow>, event: HubEvent): ItemState<NowRow> {
  if (event.type === "dashboard.changed") {
    const row = event.row as NowRow;
    return upsert(state, row.id, row);
  }
  if (event.type === "dashboard.removed" || event.type === "projects.removed") {
    return remove(state, event.id as string);
  }
  return state;
}

export function applyProjectEvent(state: ItemState<Project>, event: HubEvent): ItemState<Project> {
  if (event.type === "projects.added" || event.type === "projects.updated") {
    const p = event.project as Project;
    return upsert(state, p.id, { id: p.id, name: p.name, hidden: p.hidden });
  }
  if (event.type === "projects.removed") return remove(state, event.id as string);
  return state;
}

export const rowsStore = createItemStore<NowRow>({ apply: applyRowEvent });
export const projectsStore = createItemStore<Project>({ apply: applyProjectEvent });
export const loadState = observable<Load>({ state: "loading" });
const NO_SOURCES: Sources = {
  tickets: "off",
  pulls: "off",
  hiring: "off",
  schedules: "off",
  triggers: "off",
};
export const sourcesState = observable<Sources>(NO_SOURCES);
export const accountsState = observable<readonly Account[]>([]);
/** Bumped when a row changes, so open views know to read their series again. */
const changes = observable(0);

type Now = { projects: NowRow[]; sources: Sources; accounts: Account[] };

async function reload() {
  try {
    const [now, { projects }] = await Promise.all([
      callVerb<Now>("dashboard.now", {}),
      callVerb<{ projects: Project[] }>("projects.list", { includeHidden: true }),
    ]);
    projectsStore.reset(
      fromItems(
        projects.map(({ id, name, hidden }) => ({ id, name, hidden })),
        (p) => p.id,
      ),
    );
    rowsStore.reset(fromItems(now.projects, (r) => r.id));
    sourcesState.set(now.sources);
    accountsState.set(now.accounts);
    loadState.set({ state: "ready" });
    void ensureRows(wantedHidden);
  } catch (error) {
    loadState.set({ state: "error", message: errorText(error) });
  }
}

/** Hidden projects a view selected: dashboard.now leaves them out unless named. */
let wantedHidden: readonly string[] = [];

async function ensureRows(ids: readonly string[]) {
  const missing = ids.filter((id) => !rowsStore.getState().items.has(id));
  if (missing.length === 0) return;
  try {
    const now = await callVerb<Now>("dashboard.now", { projectIds: missing });
    for (const row of now.projects) rowsStore.dispatch({ type: "dashboard.changed", row });
  } catch {
    // The view shows the projects it has; the next reload tries again.
  }
}

function onEvent(event: HubEvent) {
  if (event.type === "dashboard.changed" || event.type === "dashboard.removed") {
    rowsStore.dispatch(event);
    changes.set(changes.get() + 1);
  } else if (event.type === "dashboard.sources") {
    sourcesState.set(event.sources as Sources);
    changes.set(changes.get() + 1);
  } else if (event.type === "dashboard.accounts") {
    accountsState.set(event.accounts as Account[]);
  } else if (event.type.startsWith("projects.")) {
    projectsStore.dispatch(event);
    rowsStore.dispatch(event);
    // A new project has no row yet: read it.
    if (event.type === "projects.added") void ensureRows([(event.project as Project).id]);
  }
}

let users = 0;
let stopListening: (() => void) | undefined;

function startLoading(): () => void {
  if (users++ === 0) {
    void reload();
    stopListening = listenToHub({ onEvent, onReconnect: () => void reload() });
  }
  return () => {
    if (--users === 0) stopListening?.();
  };
}

/** Keeps the rows loaded and live while a dashboard is on screen; returns the load state. */
export function useDashboardLoad(): Load {
  useEffect(startLoading, []);
  return useSyncExternalStore(loadState.subscribe, loadState.get);
}

export function retryDashboard() {
  loadState.set({ state: "loading" });
  void reload();
}

export const useSources = () => useSyncExternalStore(sourcesState.subscribe, sourcesState.get);
export const useAccounts = () => useSyncExternalStore(accountsState.subscribe, accountsState.get);

/** The projects in the list's order, visible ones and, apart, hidden ones. */
export function useProjects(): { visible: Project[]; hidden: Project[] } {
  const state = useSyncExternalStore(projectsStore.subscribe, projectsStore.getState);
  return useMemo(() => {
    const all = state.ids.map((id) => state.items.get(id)!).filter(Boolean);
    return { visible: all.filter((p) => !p.hidden), hidden: all.filter((p) => p.hidden) };
  }, [state]);
}

/** The ids a selection means now: every visible project, or those chosen that still exist. */
export function useSelectedIds(selection: Selection): string[] {
  const { visible, hidden } = useProjects();
  const key = selection === "all" ? "all" : selection.join(",");
  return useMemo(() => {
    if (selection === "all") return visible.map((p) => p.id);
    const known = new Set([...visible, ...hidden].map((p) => p.id));
    // In the list's order, so a project keeps its colour wherever it is shown.
    const order = [...visible, ...hidden].map((p) => p.id);
    const picked = order.filter((id) => known.has(id) && selection.includes(id));
    // None of the named projects exists (removed, or a stale link): show all, as the filter's label says.
    return picked.length > 0 || known.size === 0 ? picked : visible.map((p) => p.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, visible, hidden]);
}

/** The rows of these projects, a new array only when one of them changed. */
export function useRows(ids: readonly string[]): NowRow[] {
  const key = ids.join(",");
  useEffect(() => {
    const hiddenIds = ids.filter((id) => projectsStore.getState().items.get(id)?.hidden);
    wantedHidden = hiddenIds;
    void ensureRows(hiddenIds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const last = useRef<NowRow[]>([]);
  const read = () => {
    const items = rowsStore.getState().items;
    const next = ids.map((id) => items.get(id)).filter((r): r is NowRow => r !== undefined);
    const prev = last.current;
    if (next.length === prev.length && next.every((r, i) => r === prev[i])) return prev;
    last.current = next;
    return next;
  };
  return useSyncExternalStore(rowsStore.subscribe, read, read);
}

export type SeriesLoad =
  | { state: "loading" }
  | { state: "ready"; rows: SeriesRow[]; previous: SeriesRow[] | null; at: number }
  | { state: "error"; message: string };

export const SERIES_REFRESH_MS = 30_000;

/**
 * The projects' series over [from, to) and the period before it (up to `at`'s moment), read
 * again when the range or the projects change, and at most every 30 seconds
 * while rows change (the last bucket fills as work goes on).
 */
export function useSeries(
  ids: readonly string[],
  range: { from: number; to: number },
  previous: { from: number; to: number } | null,
): { load: SeriesLoad; retry: () => void } {
  const [load, setLoad] = useState<SeriesLoad>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  const tick = useSyncExternalStore(changes.subscribe, changes.get);
  const [refresh, setRefresh] = useState(0);
  const lastRead = useRef(0);
  const key = `${ids.join(",")}|${range.from}|${range.to}|${previous?.from ?? ""}`;

  // A row changed: read again, but not more than once every SERIES_REFRESH_MS.
  useEffect(() => {
    if (tick === 0) return;
    const wait = Math.max(0, lastRead.current + SERIES_REFRESH_MS - Date.now());
    const timer = setTimeout(() => setRefresh((n) => n + 1), wait);
    return () => clearTimeout(timer);
  }, [tick]);

  useEffect(() => {
    let live = true;
    if (ids.length === 0) {
      setLoad({ state: "ready", rows: [], previous: null, at: Date.now() });
      return;
    }
    setLoad((l) => (l.state === "ready" && refresh > 0 ? l : { state: "loading" }));
    const read = (r: { from: number; to: number }) =>
      callVerb<{ projects: SeriesRow[] }>("dashboard.series", {
        from: new Date(r.from).toISOString(),
        to: new Date(r.to).toISOString(),
        projectIds: ids,
      }).then((o) => o.projects);
    // The period before is read up to the moment it is compared to, so what happened later in
    // it (a done ticket reopened) doesn't change it.
    const at = Date.now();
    const until = comparedTo(range, at);
    Promise.all([
      read(range),
      previous && until > previous.from
        ? read({ from: previous.from, to: until })
        : Promise.resolve(null),
    ]).then(
      ([rows, prev]) => {
        lastRead.current = Date.now();
        if (live) setLoad({ state: "ready", rows, previous: prev, at });
      },
      (error: unknown) => live && setLoad({ state: "error", message: errorText(error) }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, attempt, refresh]);

  return { load, retry: () => setAttempt((n) => n + 1) };
}

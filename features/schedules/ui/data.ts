// Schedules in the browser (D13): a per-item store of schedules and one of
// project names, loaded through verbs (schedules.list, projects.list) and
// kept live by hub events. One shared loader starts with the first component
// that needs it and stops with the last. A schedule's runs load per view
// (schedules.runs) and follow the schedule's `lastRun`.

import {
  callVerb,
  createItemStore,
  errorText,
  fromItems,
  listenToHub,
  observable,
  remove,
  upsert,
  useItem,
  type HubEvent,
  type ItemState,
} from "@dev-hub/core/client";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { Run, Schedule } from "../contract.ts";
import { applyScheduleEvent, runsWith, type ScheduleInput } from "./apply.ts";

export type Load = { state: "loading" } | { state: "ready" } | { state: "error"; message: string };

export type Project = { id: string; name: string; path: string; hidden: boolean };

type ProjectsEvent =
  | { type: "projects.added" | "projects.updated"; project: Project }
  | { type: "projects.removed"; id: string };

function applyProjectEvent(state: ItemState<Project>, event: HubEvent): ItemState<Project> {
  const e = event as ProjectsEvent;
  if (e.type === "projects.added" || e.type === "projects.updated") {
    return upsert(state, e.project.id, e.project);
  }
  if (e.type === "projects.removed") return remove(state, e.id);
  return state;
}

export const schedulesStore = createItemStore<Schedule>({ apply: applyScheduleEvent });
export const projectsStore = createItemStore<Project>({ apply: applyProjectEvent });
export const loadState = observable<Load>({ state: "loading" });

/** Schedules and projects together, so a row never shows before its project's name. */
async function reload() {
  try {
    const [{ schedules }, { projects }] = await Promise.all([
      callVerb<{ schedules: Schedule[] }>("schedules.list", {}),
      // Hidden ones too: a schedule can sit in one, and its row names the project.
      callVerb<{ projects: Project[] }>("projects.list", { includeHidden: true }),
    ]);
    projectsStore.reset(fromItems(projects, (p) => p.id));
    schedulesStore.reset(fromItems(schedules, (s) => s.id));
    loadState.set({ state: "ready" });
  } catch (error) {
    loadState.set({ state: "error", message: errorText(error) });
  }
}

function onEvent(event: HubEvent) {
  if (event.type.startsWith("schedules.")) schedulesStore.dispatch(event);
  if (event.type.startsWith("projects.")) projectsStore.dispatch(event);
}

/** Counts reconnects: events were lost meanwhile, so open views load their runs again. */
const reconnects = observable(0);

let users = 0;
let stopListening: (() => void) | undefined;

/** One more user of the shared loader: the first loads and listens. Returns its release. */
function startLoading(): () => void {
  if (users++ === 0) {
    void reload();
    stopListening = listenToHub({
      onEvent,
      onReconnect: () => {
        void reload();
        reconnects.set(reconnects.get() + 1);
      },
    });
  }
  return () => {
    if (--users === 0) stopListening?.();
  };
}

/** Keeps the shared loader running while a schedules component is on screen; returns its state. */
export function useSchedulesLoad(): Load {
  useEffect(startLoading, []);
  return useSyncExternalStore(loadState.subscribe, loadState.get);
}

export function retrySchedules() {
  loadState.set({ state: "loading" });
  void reload();
}

export const useSchedule = (id: string) => useItem(schedulesStore, id);

/** The projects a new schedule may be put in (hidden ones left out), in the list's order. */
export function useProjectChoices(): string[] {
  const key = useSyncExternalStore(projectsStore.subscribe, () => {
    const { ids, items } = projectsStore.getState();
    return ids.filter((id) => !items.get(id)?.hidden).join("\n");
  });
  return useMemo(() => (key ? key.split("\n") : []), [key]);
}
export const useProjectName = (id: string) => useItem(projectsStore, id, (p) => p?.name);

/** How many runs a schedule's view loads. */
const RUNS_SHOWN = 30;

export type RunsLoad =
  | { state: "loading" }
  | { state: "ready"; runs: readonly Run[] }
  | { state: "error"; message: string };

/**
 * A schedule's past runs, newest first: loaded once per view (and again when
 * `retry` is called), then kept current by the schedule's `lastRun`, which
 * every run's event carries.
 */
export function useRuns(schedule: Schedule): { load: RunsLoad; retry: () => void } {
  const [load, setLoad] = useState<RunsLoad>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  const reconnect = useSyncExternalStore(reconnects.subscribe, reconnects.get);
  const { id, projectId, lastRun } = schedule;
  useEffect(() => {
    let live = true;
    setLoad({ state: "loading" });
    callVerb<{ runs: Run[] }>("schedules.runs", {
      projectId,
      scheduleId: id,
      limit: RUNS_SHOWN,
    }).then(
      ({ runs }) => live && setLoad({ state: "ready", runs }),
      (error: unknown) => live && setLoad({ state: "error", message: errorText(error) }),
    );
    return () => {
      live = false;
    };
  }, [id, projectId, attempt, reconnect]);
  useEffect(() => {
    if (load.state !== "ready" || !lastRun) return;
    // A held run gives way to the run that starts in its place: a new latest run beside a
    // held one may be that, and only a reload shows which rows remain.
    const isNew = !load.runs.some((r) => r.id === lastRun.id);
    if (isNew && load.runs.some((r) => r.outcome === "waiting")) return setAttempt((n) => n + 1);
    const runs = runsWith(load.runs, lastRun);
    if (runs !== load.runs) setLoad({ state: "ready", runs });
  }, [lastRun, load]);
  return { load, retry: () => setAttempt((n) => n + 1) };
}

const nowClock = observable(Date.now());
let nowUsers = 0;
let nowTimer: ReturnType<typeof setInterval> | undefined;

/** The time, refreshed every half minute while something shows it, so "in 20 min" stays true. */
export function useNow(): number {
  useEffect(() => {
    if (nowUsers++ === 0) {
      nowClock.set(Date.now());
      nowTimer = setInterval(() => nowClock.set(Date.now()), 30_000);
    }
    return () => {
      if (--nowUsers === 0) clearInterval(nowTimer);
    };
  }, []);
  return useSyncExternalStore(nowClock.subscribe, nowClock.get);
}

// ---- Actions --------------------------------------------------------------------

const ids = (s: Schedule) => ({ projectId: s.projectId, scheduleId: s.id });

/** Puts a new schedule in the store at once, so its view finds it; its event brings the same. */
function stored<T extends { schedule: Schedule }>(out: T): T {
  schedulesStore.dispatch({ type: "schedules.upserted", schedule: out.schedule });
  schedulesStore.flush();
  return out;
}

export const createSchedule = async (input: ScheduleInput) =>
  stored(await callVerb<{ schedule: Schedule }>("schedules.create", input)).schedule;
export const updateSchedule = (s: Schedule, input: Omit<ScheduleInput, "projectId">) =>
  callVerb<{ schedule: Schedule }>("schedules.update", { ...ids(s), ...input });
export const switchSchedule = (s: Schedule, on: boolean) =>
  callVerb<{ schedule: Schedule }>("schedules.setOn", { ...ids(s), on });
export const runSchedule = (s: Schedule) =>
  callVerb<{ schedule: Schedule; run: Run }>("schedules.run", ids(s));
export const deleteSchedule = (s: Schedule) => callVerb<{ id: string }>("schedules.delete", ids(s));

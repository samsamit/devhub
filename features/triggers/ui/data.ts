// Triggers in the browser (D13): a per-item store of triggers, one of the
// notices not yet dismissed (the Needs you cards) and one of project names,
// loaded through verbs (triggers.list, projects.list) and kept live by hub
// events. One shared loader starts with the first component that needs it
// (the Settings page, or the deck listening for cards) and stops with the
// last. A trigger's runs load per view (triggers.runs) and follow its `lastRun`.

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
  type Subject,
} from "@dev-hub/core/client";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { CommandState, Kind, Notice, Run, Trigger } from "../contract.ts";
import {
  applyNoticeEvent,
  applyTriggerEvent,
  noticesOf,
  runsWith,
  type TriggerFields,
} from "./apply.ts";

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

export const triggersStore = createItemStore<Trigger>({ apply: applyTriggerEvent });
export const noticesStore = createItemStore<Notice>({ apply: applyNoticeEvent });
export const projectsStore = createItemStore<Project>({ apply: applyProjectEvent });
export const loadState = observable<Load>({ state: "loading" });

/** Triggers, notices and projects together, so a row never shows before its project's name. */
async function reload() {
  try {
    const [{ triggers, notices }, { projects }] = await Promise.all([
      callVerb<{ triggers: Trigger[]; notices: Notice[] }>("triggers.list", {}),
      // Hidden ones too: a trigger can sit in one, and its row names the project.
      callVerb<{ projects: Project[] }>("projects.list", { includeHidden: true }),
    ]);
    projectsStore.reset(fromItems(projects, (p) => p.id));
    triggersStore.reset(fromItems(triggers, (t) => t.id));
    noticesStore.reset(fromItems(notices, (n) => n.id));
    loadState.set({ state: "ready" });
  } catch (error) {
    loadState.set({ state: "error", message: errorText(error) });
  }
}

function onEvent(event: HubEvent) {
  if (event.type.startsWith("triggers.")) {
    triggersStore.dispatch(event);
    noticesStore.dispatch(event);
  }
  if (event.type.startsWith("projects.")) projectsStore.dispatch(event);
}

/** Counts reconnects: events were lost meanwhile, so open views load their runs again. */
const reconnects = observable(0);

let users = 0;
let stopListening: (() => void) | undefined;

/** One more user of the shared loader: the first loads and listens. Returns its release. */
export function startLoading(): () => void {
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

/** Keeps the shared loader running while a triggers component is on screen; returns its state. */
export function useTriggersLoad(): Load {
  useEffect(startLoading, []);
  return useSyncExternalStore(loadState.subscribe, loadState.get);
}

export function retryTriggers() {
  loadState.set({ state: "loading" });
  void reload();
}

export const useTrigger = (id: string) => useItem(triggersStore, id);

/** The projects a new trigger may be put in (hidden ones left out), in the list's order. */
export function useProjectChoices(): string[] {
  const key = useSyncExternalStore(projectsStore.subscribe, () => {
    const { ids, items } = projectsStore.getState();
    return ids.filter((id) => !items.get(id)?.hidden).join("\n");
  });
  return useMemo(() => (key ? key.split("\n") : []), [key]);
}
export const useProjectName = (id: string) => useItem(projectsStore, id, (p) => p?.name);
export const projectNameOf = (id: string | null): string =>
  id === null
    ? "All projects"
    : (projectsStore.getState().items.get(id)?.name ?? "A removed project");

export type Loaded<T> =
  | { state: "loading" }
  | { state: "ready"; value: T }
  | { state: "error"; message: string };

/**
 * Runs `fn` when the component opens and whenever `deps` change (back to
 * loading each time, so nothing shows an answer for another input); `retry`
 * runs it again and `set` replaces the answer, for one that follows events.
 */
export function useVerbLoad<T>(fn: () => Promise<T>, deps: readonly unknown[]) {
  const [load, setLoad] = useState<Loaded<T>>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setLoad({ state: "loading" });
    fn().then(
      (value) => live && setLoad({ state: "ready", value }),
      (error: unknown) => live && setLoad({ state: "error", message: errorText(error) }),
    );
    return () => {
      live = false;
    };
    // `fn` is the caller's closure over `deps`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, attempt]);
  return {
    load,
    retry: () => setAttempt((n) => n + 1),
    set: (value: T) => setLoad({ state: "ready", value }),
  };
}

/** How many runs a trigger's view loads. */
const RUNS_SHOWN = 30;

/**
 * A trigger's past runs, newest first: loaded once per view (and again after a
 * reconnect), then kept current by the trigger's `lastRun`, which every run's
 * event carries.
 */
export function useRuns(trigger: Trigger) {
  const reconnect = useSyncExternalStore(reconnects.subscribe, reconnects.get);
  const { id, projectId, lastRun } = trigger;
  const { load, retry, set } = useVerbLoad(
    async () =>
      (
        await callVerb<{ runs: Run[] }>("triggers.runs", {
          projectId,
          triggerId: id,
          limit: RUNS_SHOWN,
        })
      ).runs as readonly Run[],
    [id, projectId, reconnect],
  );
  useEffect(() => {
    if (load.state !== "ready" || !lastRun) return;
    const runs = runsWith(load.value, lastRun);
    if (runs !== load.value) set(runs);
  }, [lastRun, load]);
  return { load, retry };
}

const nowClock = observable(Date.now());
let nowUsers = 0;
let nowTimer: ReturnType<typeof setInterval> | undefined;

/** The time, refreshed every half minute while something shows it, so "5 min ago" stays true. */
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

// ---- The catalogue ---------------------------------------------------------------------

export type KindInfo = {
  kind: Kind;
  label: string;
  subjects: Subject[];
  placeholders: { name: string; description: string; agentWritable?: boolean }[];
};
export type Catalogue = {
  kinds: KindInfo[];
  actions: {
    type: string;
    label: string;
    class: "safe" | "changes" | "yours";
    description: string;
  }[];
  /** The project's ticket states, for moveTicket. */
  states: string[];
  presets: { id: string; name: string; description: string; draft: Record<string, unknown> }[];
};

/** What a trigger of a project (null: all projects) can be made of, read when the form opens. */
export async function loadCatalogue(projectId: string | null): Promise<Catalogue> {
  return callVerb<Catalogue>("triggers.catalogue", { projectId });
}

/** What one kind offers; none until the catalogue is read. */
export const kindOf = (catalogue: Catalogue | null, kind: Kind): KindInfo | undefined =>
  catalogue?.kinds.find((k) => k.kind === kind);

/** The catalogue for a scope (null: all projects); loading again whenever the scope changes. */
export const useCatalogue = (projectId: string | null) =>
  useVerbLoad(() => loadCatalogue(projectId), [projectId]).load;

/** The model values a project's sessions can use (sessions.commands), for the job's model field; none when unread. */
export function useModels(projectId: string | null, enabled: boolean): string[] {
  const [models, setModels] = useState<string[]>([]);
  useEffect(() => {
    if (!projectId || !enabled) return;
    let live = true;
    callVerb<{ models?: { value: string }[] }>("sessions.commands", { projectId }).then(
      (out) => live && setModels((out.models ?? []).map((m) => m.value)),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [projectId, enabled]);
  return models;
}

// ---- Actions --------------------------------------------------------------------------

const ids = (t: Trigger) => ({ projectId: t.projectId, triggerId: t.id });

/** Puts a new trigger in the store at once, so its view finds it; its event brings the same. */
function stored(trigger: Trigger): Trigger {
  triggersStore.dispatch({ type: "triggers.upserted", trigger });
  triggersStore.flush();
  return trigger;
}

export async function createTrigger(projectId: string | null, input: TriggerFields) {
  const out = await callVerb<{ trigger: Trigger }>("triggers.create", { projectId, ...input });
  return stored(out.trigger);
}
export const updateTrigger = (t: Trigger, input: Partial<TriggerFields>) =>
  callVerb<{ trigger: Trigger }>("triggers.update", { ...ids(t), ...input });
export const switchOff = (t: Trigger) =>
  callVerb<{ trigger: Trigger }>("triggers.setOn", { ...ids(t), on: false });
export const deleteTrigger = (t: Trigger) =>
  callVerb<{ deleted: boolean }>("triggers.delete", ids(t));

export type TestItem = {
  itemId: string;
  projectId: string;
  label: string;
  matchedSince: string;
  matchedForMin: number;
  dueAt: string;
  due: boolean;
  wouldDo: string[];
};
export type TestOut = { matching: number; meaningsHash: string; items: TestItem[] };

export const testTrigger = (t: Trigger) => callVerb<TestOut>("triggers.test", ids(t));

export type GetOut = {
  trigger: Trigger;
  meaningsHash: string;
  approvedDefinition: Record<string, unknown> | null;
  definition: Record<string, unknown>;
  changes: string[];
  commands: CommandState[];
};
export const getTrigger = (t: Trigger) => callVerb<GetOut>("triggers.get", ids(t));

export const setCommand = (t: Trigger, actionId: string, command: string, args: string[]) =>
  callVerb<{ commands: CommandState[]; warnings: string[] }>("triggers.setCommand", {
    ...ids(t),
    actionId,
    command,
    args,
  });

/** Approves exactly what the person was shown (the hashes of `triggers.get`). */
export const switchOn = (t: Trigger, shown: { hash: string; meaningsHash: string }) =>
  callVerb<{ trigger: Trigger; matching: number }>("triggers.setOn", {
    ...ids(t),
    on: true,
    hash: shown.hash,
    meaningsHash: shown.meaningsHash,
  });

export const dismissCard = (triggerId: string, projectId: string | null) =>
  callVerb<{ dismissed: number }>("triggers.dismiss", { projectId, triggerId });

/** The ids of the triggers made for one project (all-projects ones are not), or of every trigger. */
export function useTriggerIds(project?: string): readonly string[] {
  const key = useSyncExternalStore(triggersStore.subscribe, () => {
    const { ids, items } = triggersStore.getState();
    return (
      project === undefined ? ids : ids.filter((id) => items.get(id)?.projectId === project)
    ).join("\n");
  });
  return useMemo(() => (key ? key.split("\n") : []), [key]);
}

/** One trigger's undismissed notices, newest first; the component wakes only when its own change. */
export function useNoticesOf(triggerId: string): Notice[] {
  const key = useSyncExternalStore(noticesStore.subscribe, () =>
    noticesOf(noticesStore.getState(), triggerId)
      .map((n) => n.id)
      .join("\n"),
  );
  // Notices don't change once told, so their ids are the whole of what a card shows.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => noticesOf(noticesStore.getState(), triggerId), [key, triggerId]);
}

/** A dry run of a form that is not saved (or has unsaved edits), in its scope. */
export const testDraft = (projectId: string | null, draft: TriggerFields) =>
  callVerb<TestOut>("triggers.test", { projectId, draft });

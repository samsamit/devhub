// Candidates in the browser (D13): one store entry per candidate, loaded with
// hiring.list and kept live by `hiring.upserted`. One shared loader starts with
// the first component that needs it and stops with the last; a reconnect loads
// again. The person's actions call the verbs; their events update the store.

import {
  callVerb,
  createItemStore,
  errorText,
  fromItems,
  listenToHub,
  observable,
  upsert,
  useItem,
  useItemState,
  type HubEvent,
  type ItemState,
} from "@dev-hub/core/client";
import { useEffect, useSyncExternalStore } from "react";
import type { Candidate, Destination, HiringEvent, Request, ThreadEntry } from "../contract.ts";

export type Load = { state: "loading" } | { state: "ready" } | { state: "error"; message: string };

export function applyCandidate(state: ItemState<Candidate>, event: HubEvent): ItemState<Candidate> {
  const e = event as unknown as HiringEvent;
  return e.type === "hiring.upserted" ? upsert(state, e.candidate.id, e.candidate) : state;
}

export const candidateStore = createItemStore<Candidate>({ apply: applyCandidate });

export function applyEntry(state: ItemState<ThreadEntry>, event: HubEvent): ItemState<ThreadEntry> {
  const e = event as unknown as HiringEvent;
  return e.type === "hiring.threadAdded" ? upsert(state, e.entry.id, e.entry) : state;
}

/** Thread entries of every candidate looked at, by id (hiring.thread, hiring.threadAdded). */
export const entryStore = createItemStore<ThreadEntry>({ apply: applyEntry });

export function applyRequest(state: ItemState<Request>, event: HubEvent): ItemState<Request> {
  const e = event as unknown as HiringEvent;
  return e.type === "hiring.requestUpserted" ? upsert(state, e.request.id, e.request) : state;
}

/** Briefs for the recruiter (hiring.requests, hiring.requestUpserted). */
export const requestStore = createItemStore<Request>({ apply: applyRequest });

/** The recruiter's session; undefined until asked. */
export const recruiterState = observable<{ sessionId: string | null } | undefined>(undefined);
export const loadState = observable<Load>({ state: "loading" });

async function reload() {
  try {
    const [{ candidates }, { requests }] = await Promise.all([
      callVerb<{ candidates: Candidate[] }>("hiring.list", {}),
      callVerb<{ requests: Request[] }>("hiring.requests", {}).catch(() => ({ requests: [] })),
    ]);
    candidateStore.reset(fromItems(candidates, (c) => c.id));
    requestStore.reset(fromItems(requests, (r) => r.id));
    loadState.set({ state: "ready" });
    // Threads open on screen load again after a reconnect.
    for (const id of threadsLoaded) void loadThread(id);
  } catch (error) {
    loadState.set({ state: "error", message: errorText(error) });
  }
}

function onEvent(event: HubEvent) {
  // A project renamed or added (projects.update, projects.add): its name here follows.
  const named = (event as { project?: { id: string; name: string } }).project;
  if ((event.type === "projects.updated" || event.type === "projects.added") && named) {
    projectNames.set(new Map(projectNames.get()).set(named.id, named.name));
  }
  if (event.type === "hiring.upserted") candidateStore.dispatch(event);
  if (event.type === "hiring.threadAdded") entryStore.dispatch(event);
  if (event.type === "hiring.requestUpserted") requestStore.dispatch(event);
  if (event.type === "hiring.recruiterChanged") {
    recruiterState.set({ sessionId: (event as { sessionId?: string | null }).sessionId ?? null });
  }
}

const threadsLoaded = new Set<string>();

/** Loads a candidate's thread into the store. */
export async function loadThread(c: Pick<Candidate, "projectId" | "id"> | string): Promise<void> {
  const candidate = typeof c === "string" ? candidateStore.getState().items.get(c) : c;
  if (!candidate) return;
  threadsLoaded.add(candidate.id);
  const { entries } = await callVerb<{ entries: ThreadEntry[] }>("hiring.thread", {
    projectId: candidate.projectId,
    candidateId: candidate.id,
  });
  let state = entryStore.getState();
  for (const e of entries) state = upsert(state, e.id, e);
  entryStore.reset(state);
}

/** A candidate's thread, oldest first. */
export function useThread(candidateId: string): ThreadEntry[] {
  const state = useItemState(entryStore);
  return [...state.items.values()]
    .filter((e) => e.candidateId === candidateId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/** The brief a candidate answers, if any. */
export const useRequest = (id: string | null) => useItem(requestStore, id ?? "");

export type Changes = {
  since: { revision: number; content: string } | null;
  now: { revision: number; content: string };
  widened: Widened[];
};
export type Widened = { field: string; before: string | null; after: string | null };

/** What changed up to revision `to` (default: the current) from `since` (default: the one before). */
export const getChanges = (
  c: Pick<Candidate, "projectId" | "id">,
  range: { since?: number; to?: number } = {},
) => callVerb<Changes>("hiring.changes", { projectId: c.projectId, candidateId: c.id, ...range });

export type Revision = {
  revision: number;
  note: string | null;
  createdAt: string;
  widened: Widened[];
};

export const getRevisions = (c: Pick<Candidate, "projectId" | "id">) =>
  callVerb<{ revisions: Revision[] }>("hiring.revisions", {
    projectId: c.projectId,
    candidateId: c.id,
  }).then((o) => o.revisions);

/** The recruiter's session, asked once per page life and kept live by its event. */
export function useRecruiter(): { sessionId: string | null } | undefined {
  useEffect(knowRecruiter, []);
  return useSyncExternalStore(recruiterState.subscribe, recruiterState.get);
}

export async function startRecruiter(): Promise<string> {
  const { sessionId } = await callVerb<{ sessionId: string }>("hiring.startRecruiter", {});
  recruiterState.set({ sessionId });
  return sessionId;
}

/** Asks for the recruiter's session once, when nothing has yet. */
export function knowRecruiter(): void {
  if (recruiterState.get() !== undefined) return;
  callVerb<{ sessionId: string | null }>("hiring.recruiter", {}).then(
    (out) => recruiterState.set(out),
    () => recruiterState.set({ sessionId: null }),
  );
}

let users = 0;
let stopListening: (() => void) | undefined;

export function startLoading(): () => void {
  if (users++ === 0) {
    void reload();
    stopListening = listenToHub({ onEvent, onReconnect: () => void reload() });
  }
  return () => {
    if (--users === 0) {
      stopListening?.();
      loadState.set({ state: "loading" });
    }
  };
}

/** Keeps the shared loader running while a hiring component is on screen; gives its state. */
export function useHiringLoad(): Load {
  useEffect(startLoading, []);
  return useSyncExternalStore(loadState.subscribe, loadState.get);
}

export function retryHiring() {
  loadState.set({ state: "loading" });
  void reload();
}

export const useCandidate = (id: string) => useItem(candidateStore, id);

/** Every candidate, newest first, for the list. */
export function useCandidates(): Candidate[] {
  const state = useItemState(candidateStore);
  return sortCandidates([...state.items.values()]);
}

export const sortCandidates = (list: Candidate[]) =>
  list.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));

/** How many candidates wait for the person. */
export function useWaitingCount(): number {
  const state = useItemState(candidateStore);
  let n = 0;
  for (const c of state.items.values()) if (c.status === "waiting") n += 1;
  return n;
}

/** Puts a verb's answer in the store at once, before its event arrives. */
const keep = (candidate: Candidate) => {
  candidateStore.reset(upsert(candidateStore.getState(), candidate.id, candidate));
  return candidate;
};

export type Current = { path: string; content: string } | null;

export async function getCandidate(
  c: Pick<Candidate, "projectId" | "id">,
  to?: Destination,
): Promise<{ candidate: Candidate; current: Current; problem: string | null }> {
  return callVerb("hiring.get", {
    projectId: c.projectId,
    candidateId: c.id,
    ...(to ? { to } : {}),
  });
}

export async function hireCandidate(
  c: Pick<Candidate, "projectId" | "id" | "revision">,
  options: { to: Destination; content?: string; drop?: string[]; replacing?: string },
): Promise<Candidate> {
  const { candidate } = await callVerb<{ candidate: Candidate }>("hiring.hire", {
    projectId: c.projectId,
    candidateId: c.id,
    revision: c.revision,
    ...options,
  });
  return keep(candidate);
}

export async function declineCandidate(
  c: Pick<Candidate, "projectId" | "id">,
  reason: string,
): Promise<Candidate> {
  const { candidate } = await callVerb<{ candidate: Candidate }>("hiring.decline", {
    projectId: c.projectId,
    candidateId: c.id,
    ...(reason.trim() ? { reason } : {}),
  });
  return keep(candidate);
}

export const DESTINATIONS: { value: Destination; label: string; detail: string }[] = [
  { value: "library", label: "dev-hub's library", detail: "Every project's sessions get it." },
  {
    value: "personal",
    label: "This project's personal library",
    detail: "Only this project's sessions; kept out of the repo.",
  },
];

const projectNames = observable<Map<string, string>>(new Map());
let namesAsked = false;

/** Project names by id, for the list; asked once, kept for the page's life. */
export function useProjectNames(): Map<string, string> {
  useEffect(() => {
    if (namesAsked) return;
    namesAsked = true;
    callVerb<{ projects: { id: string; name: string }[] }>("projects.list", {
      includeHidden: true,
    }).then(
      ({ projects }) => projectNames.set(new Map(projects.map((p) => [p.id, p.name]))),
      () => {
        namesAsked = false;
      },
    );
  }, []);
  return useSyncExternalStore(projectNames.subscribe, projectNames.get);
}

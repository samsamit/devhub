// Setting proposals in the browser (D13): a per-item store of proposals and
// one of project names, loaded through verbs (settings.proposals,
// projects.list) and kept live by `settings.proposalUpserted` and projects'
// events. One shared loader starts with the first component that needs it
// (a chat's card, the project's part, the deck listening) and stops with the last.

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
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { Proposal, ProposalEvent } from "../contract.ts";

export type Load = { state: "loading" } | { state: "ready" } | { state: "error"; message: string };

type Project = { id: string; name: string };
type ProjectsEvent =
  | { type: "projects.added" | "projects.updated"; project: Project }
  | { type: "projects.removed"; id: string };

/** A proposal event applied: the proposal as it is now. */
export function applyProposalEvent(
  state: ItemState<Proposal>,
  event: HubEvent,
): ItemState<Proposal> {
  const e = event as ProposalEvent;
  if (e.type !== "settings.proposalUpserted") return state;
  // An event older than what the store holds (it crossed a snapshot) changes nothing.
  const have = state.items.get(e.proposal.id);
  if (have && have.updatedAt > e.proposal.updatedAt) return state;
  return upsert(state, e.proposal.id, e.proposal);
}

function applyProjectEvent(state: ItemState<Project>, event: HubEvent): ItemState<Project> {
  const e = event as ProjectsEvent;
  if (e.type === "projects.added" || e.type === "projects.updated") {
    return upsert(state, e.project.id, e.project);
  }
  if (e.type === "projects.removed") return remove(state, e.id);
  return state;
}

export const proposalStore = createItemStore<Proposal>({ apply: applyProposalEvent });
export const projectsStore = createItemStore<Project>({ apply: applyProjectEvent });
export const loadState = observable<Load>({ state: "loading" });

/** Events that arrive while a snapshot loads; they apply on top of it (null: none loading). */
let buffer: HubEvent[] | null = null;
/** The latest reload: an older one that answers late changes nothing. */
let loads = 0;

async function reload() {
  const load = ++loads;
  buffer = [];
  try {
    const [{ proposals }, { projects }] = await Promise.all([
      callVerb<{ proposals: Proposal[] }>("settings.proposals", {}),
      callVerb<{ projects: Project[] }>("projects.list", { includeHidden: true }),
    ]);
    if (load !== loads) return;
    const arrived = buffer ?? [];
    buffer = null;
    projectsStore.reset(fromItems(projects, (p) => p.id));
    proposalStore.reset(fromItems(proposals, (p) => p.id));
    for (const event of arrived) onEvent(event);
    projectsStore.flush();
    proposalStore.flush();
    loadState.set({ state: "ready" });
  } catch (error) {
    if (load !== loads) return;
    buffer = null;
    loadState.set({ state: "error", message: errorText(error) });
  }
}

function onEvent(event: HubEvent) {
  if (event.type.startsWith("settings.")) proposalStore.dispatch(event);
  if (event.type.startsWith("projects.")) projectsStore.dispatch(event);
}

/** What the listener hears: applied now, and kept for the snapshot still loading. */
function onHubEvent(event: HubEvent) {
  buffer?.push(event);
  onEvent(event);
}

let users = 0;
let stopListening: (() => void) | undefined;

/** One more user of the shared loader: the first loads and listens. Returns its release. */
export function startLoading(): () => void {
  if (users++ === 0) {
    void reload();
    stopListening = listenToHub({ onEvent: onHubEvent, onReconnect: () => void reload() });
  }
  return () => {
    if (--users === 0) stopListening?.();
  };
}

/** Keeps the shared loader running while a proposals component is on screen; returns its state. */
export function useProposalsLoad(): Load {
  useEffect(startLoading, []);
  return useSyncExternalStore(loadState.subscribe, loadState.get);
}

export function retryProposals() {
  loadState.set({ state: "loading" });
  void reload();
}

export const useProposal = (id: string) => useItem(proposalStore, id);
export const useProjectName = (id: string) => useItem(projectsStore, id, (p) => p?.name);

/** One project's proposals: waiting first (oldest first), then the rest, newest first. */
export function proposalsOf(state: ItemState<Proposal>, projectId: string): Proposal[] {
  const mine = [...state.items.values()].filter((p) => p.projectId === projectId);
  const waiting = mine
    .filter((p) => p.status === "waiting")
    .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
  const rest = mine
    .filter((p) => p.status !== "waiting")
    .toSorted((a, b) => (b.decidedAt ?? b.updatedAt).localeCompare(a.decidedAt ?? a.updatedAt));
  return [...waiting, ...rest];
}

export function useProjectProposals(projectId: string): Proposal[] {
  const state = useSyncExternalStore(proposalStore.subscribe, proposalStore.getState);
  return useMemo(() => proposalsOf(state, projectId), [state, projectId]);
}

/** The person's approval of the revision and hash the card shows. */
export const approveProposal = (p: Proposal) =>
  callVerb<{ proposal: Proposal }>("settings.approve", {
    projectId: p.projectId,
    proposalId: p.id,
    revision: p.revision,
    hash: p.hash,
  });

export const declineProposal = (p: Proposal, reason: string) =>
  callVerb<{ proposal: Proposal }>("settings.decline", {
    projectId: p.projectId,
    proposalId: p.id,
    ...(reason.trim() ? { reason: reason.trim() } : {}),
  });

// Proposed GitHub actions in the browser (pr-proposals.md 4, D13): a per-item store of
// proposals, loaded through pulls.proposals and kept live by `pulls.proposalUpserted`. One
// shared loader starts with the first component that needs it (a chat's card, the PR page,
// the deck listening) and stops with the last.

import {
  callVerb,
  createItemStore,
  errorText,
  fromItems,
  listenToHub,
  observable,
  upsert,
  useItem,
  type HubEvent,
  type ItemState,
} from "@dev-hub/core/client";
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { Approved, Proposal, ProposalEvent } from "../proposal-contract.ts";

export type Load = { state: "loading" } | { state: "ready" } | { state: "error"; message: string };

/** A proposal event applied: the proposal as it is now; an older copy changes nothing. */
export function applyProposalEvent(
  state: ItemState<Proposal>,
  event: HubEvent,
): ItemState<Proposal> {
  const e = event as ProposalEvent;
  if (e.type !== "pulls.proposalUpserted") return state;
  const have = state.items.get(e.proposal.id);
  if (have && have.updatedAt > e.proposal.updatedAt) return state;
  return upsert(state, e.proposal.id, e.proposal);
}

export const proposalStore = createItemStore<Proposal>({ apply: applyProposalEvent });
export const proposalsLoad = observable<Load>({ state: "loading" });

/** Events that arrive while a snapshot loads apply on top of it (null: none loading). */
let buffer: HubEvent[] | null = null;
let loads = 0;

export async function reloadProposals() {
  const load = ++loads;
  buffer = [];
  try {
    const { proposals } = await callVerb<{ proposals: Proposal[] }>("pulls.proposals", {});
    if (load !== loads) return;
    const arrived = buffer ?? [];
    buffer = null;
    proposalStore.reset(fromItems(proposals, (p) => p.id));
    for (const event of arrived) proposalStore.dispatch(event);
    proposalStore.flush();
    proposalsLoad.set({ state: "ready" });
  } catch (error) {
    if (load !== loads) return;
    buffer = null;
    proposalsLoad.set({ state: "error", message: errorText(error) });
  }
}

function onHubEvent(event: HubEvent) {
  if (event.type !== "pulls.proposalUpserted") return;
  buffer?.push(event);
  proposalStore.dispatch(event);
}

let users = 0;
let stopListening: (() => void) | undefined;

/** One more user of the shared loader: the first loads and listens. Returns its release. */
export function startProposals(): () => void {
  if (users++ === 0) {
    void reloadProposals();
    stopListening = listenToHub({ onEvent: onHubEvent, onReconnect: () => void reloadProposals() });
  }
  return () => {
    if (--users === 0) stopListening?.();
  };
}

/** Keeps the shared loader running while a proposals component shows; returns its state. */
export function useProposalsLoad(): Load {
  useEffect(startProposals, []);
  return useSyncExternalStore(proposalsLoad.subscribe, proposalsLoad.get);
}

export const useProposal = (id: string) => useItem(proposalStore, id);

/** One PR's proposals: waiting first (oldest first), then the rest, newest first. */
export function proposalsOn(state: ItemState<Proposal>, repo: string, number: number): Proposal[] {
  const mine = [...state.items.values()].filter((p) => p.repo === repo && p.number === number);
  const open = (p: Proposal) => p.status === "waiting" || p.status === "sending";
  return [
    ...mine.filter(open).toSorted((a, b) => a.createdAt.localeCompare(b.createdAt)),
    ...mine
      .filter((p) => !open(p))
      .toSorted((a, b) => (b.decidedAt ?? b.updatedAt).localeCompare(a.decidedAt ?? a.updatedAt)),
  ];
}

/** One PR's proposals, the same array while none of them changed. */
export function usePrProposals(repo: string, number: number): Proposal[] {
  const last = useRef<Proposal[]>([]);
  const read = () => {
    const next = proposalsOn(proposalStore.getState(), repo, number);
    const same = next.length === last.current.length && next.every((p, i) => p === last.current[i]);
    if (!same) last.current = next;
    return last.current;
  };
  return useSyncExternalStore(proposalStore.subscribe, read);
}

/** The person's approval of the revision, hash and head the card shows, with their edits. */
export const approveProposal = (p: Proposal, head: string, actions: Approved[]) =>
  callVerb<{ proposal: Proposal }>("pulls.approveProposal", {
    projectId: p.projectId,
    number: p.number,
    proposalId: p.id,
    revision: p.revision,
    hash: p.hash,
    head,
    actions,
  });

export const declineProposal = (p: Proposal, reason: string) =>
  callVerb<{ proposal: Proposal }>("pulls.declineProposal", {
    projectId: p.projectId,
    number: p.number,
    proposalId: p.id,
    ...(reason.trim() ? { reason: reason.trim() } : {}),
  });

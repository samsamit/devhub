// Setting proposals in Needs you (core's needs-you.ts): every waiting
// proposal, in every project, by when it was proposed, as the chat's card.
// Approving or declining takes a click; nothing answers it by drag or key.

import {
  useItem,
  type ItemState,
  type NeedsYouCardProps,
  type NeedsYouEntry,
  type NeedsYouKind,
} from "@dev-hub/core/client";
import { useState } from "react";
import type { Proposal } from "../contract.ts";
import { proposalStore, startLoading, useProposalsLoad } from "./data.ts";
import { ProposalBody } from "./ProposalBody.tsx";

/** The proposals waiting for the person, oldest first; `prev` back when the same. */
export function waitingOf(
  state: ItemState<Proposal>,
  prev: readonly NeedsYouEntry[] = [],
): readonly NeedsYouEntry[] {
  const next: NeedsYouEntry[] = [];
  for (const p of state.items.values()) {
    if (p.status === "waiting") next.push({ id: p.id, since: p.createdAt });
  }
  next.sort((a, b) => a.since.localeCompare(b.since) || a.id.localeCompare(b.id));
  const same =
    next.length === prev.length &&
    next.every((e, i) => e.id === prev[i]!.id && e.since === prev[i]!.since);
  return same ? prev : next;
}

/** The proposal while it is in the store, else the last one seen (a card leaves as it was). */
function useLastProposal(id: string): Proposal | undefined {
  const now = useItem(proposalStore, id);
  const [last, setLast] = useState(now);
  if (now && now !== last) setLast(now);
  return now ?? last;
}

export function DeckProposal({ id, gone, onAnswering, onFailed }: NeedsYouCardProps) {
  useProposalsLoad();
  const proposal = useLastProposal(id);
  if (!proposal) return null;
  return (
    <ProposalBody
      proposal={proposal}
      decided={gone !== null}
      onAnswering={onAnswering}
      onFailed={onFailed}
    />
  );
}

let last: { state: ItemState<Proposal> | null; items: readonly NeedsYouEntry[] } = {
  state: null,
  items: [],
};

export const proposalsKind: NeedsYouKind = {
  kind: "setting-proposal",
  read: () => {
    const state = proposalStore.getState();
    if (state !== last.state) last = { state, items: waitingOf(state, last.items) };
    return last.items;
  },
  subscribe: (listener) => {
    const stop = startLoading();
    const off = proposalStore.subscribe(listener);
    return () => {
      off();
      stop();
    };
  },
  // Approved, declined, or "obsolete" (the person's own Approve when nothing
  // changes) is the person's answer; withdrawn, expired or replaced otherwise.
  gone: (id) => {
    const status = proposalStore.getState().items.get(id)?.status;
    return status === "approved" || status === "declined" || status === "obsolete"
      ? "answered"
      : "withdrawn";
  },
  Card: DeckProposal,
};

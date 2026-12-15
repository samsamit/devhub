// Proposed GitHub actions in Needs you (core's needs-you.ts, pr-proposals.md 4): every waiting
// proposal, in every project, oldest first, as the chat's card. Approving or declining takes a
// click; nothing answers it by drag or key.

import {
  observable,
  useItem,
  type ItemState,
  type NeedsYouCardProps,
  type NeedsYouEntry,
  type NeedsYouKind,
} from "@dev-hub/core/client";
import { Button } from "@dev-hub/core/ui";
import { useState, useSyncExternalStore } from "react";
import type { Proposal } from "../proposal-contract.ts";
import { ProposalBody } from "./proposal.tsx";
import { proposalStore, startProposals, useProposalsLoad } from "./proposals-data.ts";

/**
 * Proposals approved from the deck: one that didn't go whole stays there, with its results,
 * until the person is done with it. A success leaves by itself. A call that failed stays
 * noted: dev-hub may have stopped mid-send, and the proposal then says what isn't known.
 */
const approvedHere = observable<ReadonlySet<string>>(new Set());
const setHere = (id: string, here: boolean) => {
  const next = new Set(approvedHere.get());
  if (here) next.add(id);
  else next.delete(id);
  approvedHere.set(next);
};
const wentWhole = (p: Proposal) => p.results?.every((r) => r.status === "sent") ?? false;

/** The proposals waiting for the person, oldest first; `prev` back when the same. */
export function waitingOf(
  state: ItemState<Proposal>,
  here: ReadonlySet<string> = new Set(),
  prev: readonly NeedsYouEntry[] = [],
): readonly NeedsYouEntry[] {
  const next: NeedsYouEntry[] = [];
  for (const p of state.items.values()) {
    const inHand = p.status === "sending" || (p.status === "approved" && !wentWhole(p));
    if (p.status === "waiting" || (here.has(p.id) && inHand))
      next.push({ id: p.id, since: p.createdAt });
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

function DeckProposal({ id, gone, onAnswering, onFailed, onOpen }: NeedsYouCardProps) {
  useProposalsLoad();
  const here = useSyncExternalStore(approvedHere.subscribe, approvedHere.get).has(id);
  const proposal = useLastProposal(id);
  if (!proposal) return null;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <ProposalBody
        proposal={proposal}
        place="deck"
        decided={gone !== null}
        onOpen={onOpen}
        onAnswering={(motion) => {
          if (motion === "right") setHere(id, true);
          onAnswering(motion);
        }}
        onFailed={onFailed}
      />
      {here && proposal.status === "approved" && !wentWhole(proposal) && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            onClick={() => {
              onAnswering("right");
              setHere(id, false);
            }}
          >
            Done
          </Button>
          <span role="alert" className="text-xs text-status-danger">
            Not everything was sent.
          </span>
        </div>
      )}
    </div>
  );
}

let last: {
  state: ItemState<Proposal> | null;
  here: ReadonlySet<string>;
  items: readonly NeedsYouEntry[];
} = { state: null, here: new Set(), items: [] };

export const prProposalsKind: NeedsYouKind = {
  kind: "pr-proposal",
  read: () => {
    const state = proposalStore.getState();
    const here = approvedHere.get();
    if (state !== last.state || here !== last.here) {
      last = { state, here, items: waitingOf(state, here, last.items) };
    }
    return last.items;
  },
  subscribe: (listener) => {
    const stop = startProposals();
    const offs = [proposalStore.subscribe(listener), approvedHere.subscribe(listener)];
    return () => {
      for (const off of offs) off();
      stop();
    };
  },
  // Sending, approved or declined is the person's answer; withdrawn or expired otherwise.
  gone: (id) => {
    const status = proposalStore.getState().items.get(id)?.status;
    return status === "sending" || status === "approved" || status === "declined"
      ? "answered"
      : "withdrawn";
  },
  Card: DeckProposal,
};

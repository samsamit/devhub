// Hiring's part of Needs you (core's needs-you.ts, T-37): every candidate
// waiting for the person, in every project, as a card with the chat's own
// summary and Hire, Review, Chat with recruiter and Decline. Review opens the
// Hirings view beside; the chat opens the recruiter's session on the candidate.

import {
  useItem,
  type ItemState,
  type NeedsYouCardProps,
  type NeedsYouEntry,
  type NeedsYouKind,
} from "@dev-hub/core/client";
import { useState } from "react";
import type { Candidate } from "../contract.ts";
import { CandidateBody } from "./CandidateCard.tsx";
import { candidateStore, startLoading, useHiringLoad, useProjectNames } from "./data.ts";

/** The candidates waiting for the person, by when each was proposed; `prev` back when the same. */
export function waitingOf(
  state: ItemState<Candidate>,
  prev: readonly NeedsYouEntry[] = [],
): readonly NeedsYouEntry[] {
  const next: NeedsYouEntry[] = [];
  for (const c of state.items.values()) {
    if (c.status === "waiting") next.push({ id: c.id, since: c.createdAt });
  }
  next.sort((a, b) => a.since.localeCompare(b.since) || a.id.localeCompare(b.id));
  const same =
    next.length === prev.length &&
    next.every((e, i) => e.id === prev[i]!.id && e.since === prev[i]!.since);
  return same ? prev : next;
}

/** The candidate while it is in the store, else the last one seen (a card leaves as it was). */
function useLastCandidate(id: string): Candidate | undefined {
  const now = useItem(candidateStore, id);
  const [last, setLast] = useState(now);
  if (now && now !== last) setLast(now);
  return now ?? last;
}

export function DeckCandidate({ id, gone, onAnswering, onFailed, onOpen }: NeedsYouCardProps) {
  useHiringLoad();
  const candidate = useLastCandidate(id);
  const project = useProjectNames().get(candidate?.projectId ?? "");
  if (!candidate) return null;
  return (
    <div className="flex min-w-0 flex-col gap-2 text-sm" data-candidate={id}>
      <CandidateBody
        candidate={candidate}
        onReview={() => onOpen({ kind: "hiring", params: { id } })}
        onAnswering={onAnswering}
        onFailed={onFailed}
        decided={gone !== null}
      />
      {project ? <p className="text-xs text-muted-foreground">Proposed in {project}</p> : null}
    </div>
  );
}

let last: { state: ItemState<Candidate> | null; items: readonly NeedsYouEntry[] } = {
  state: null,
  items: [],
};

export const candidatesKind: NeedsYouKind = {
  kind: "candidate",
  read: () => {
    const state = candidateStore.getState();
    if (state !== last.state) last = { state, items: waitingOf(state, last.items) };
    return last.items;
  },
  // Listening keeps the candidates loaded and live, whatever else is on screen.
  subscribe: (listener) => {
    const stop = startLoading();
    const off = candidateStore.subscribe(listener);
    return () => {
      off();
      stop();
    };
  },
  // Hired or declined: either is the person's own decision.
  gone: () => "answered",
  Card: DeckCandidate,
};

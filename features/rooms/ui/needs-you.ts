// Rooms' part of Needs you (core's needs-you.ts, T-37): every room proposal
// waiting for the person's OK, in every project, whatever the sidebar's
// filter or open panes show. The deck draws each with ProposalCard.

import type { ItemState, NeedsYouEntry, NeedsYouGone, NeedsYouKind } from "@dev-hub/core/client";
import type { Room } from "../contract.ts";
import { roomsStore, startLoading } from "./data.ts";
import { DeckProposal } from "./ProposalCard.tsx";

/** The proposals waiting for the person, by when each was proposed; `prev` back when the same. */
export function proposalsOf(
  state: ItemState<Room>,
  prev: readonly NeedsYouEntry[] = [],
): readonly NeedsYouEntry[] {
  const next: NeedsYouEntry[] = [];
  for (const room of state.items.values()) {
    if (room.status === "proposed") next.push({ id: room.id, since: room.createdAt });
  }
  next.sort((a, b) => a.since.localeCompare(b.since) || a.id.localeCompare(b.id));
  const same =
    next.length === prev.length &&
    next.every((e, i) => e.id === prev[i]!.id && e.since === prev[i]!.since);
  return same ? prev : next;
}

/** How a proposal that left went: OKed (open) or declined (gone) is the person's; closed isn't. */
export function proposalGone(room: Room | undefined): NeedsYouGone {
  return room?.status === "closed" ? "withdrawn" : "answered";
}

let last: { state: ItemState<Room> | null; items: readonly NeedsYouEntry[] } = {
  state: null,
  items: [],
};

export const proposalsKind: NeedsYouKind = {
  kind: "room",
  read: () => {
    const state = roomsStore.getState();
    if (state !== last.state) last = { state, items: proposalsOf(state, last.items) };
    return last.items;
  },
  // Listening keeps the rooms loaded and live, whatever else is on screen.
  subscribe: (listener) => {
    const stop = startLoading();
    const off = roomsStore.subscribe(listener);
    return () => {
      off();
      stop();
    };
  },
  gone: (id) => proposalGone(roomsStore.getState().items.get(id)),
  Card: DeckProposal,
};

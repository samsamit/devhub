// Workspaces' part of Needs you (core's needs-you.ts, workspace-cleanup-ask.md 2.6): every
// workspace a trigger would remove but for its uncommitted changes, in every project.

import type { ItemState, NeedsYouEntry, NeedsYouKind } from "@dev-hub/core/client";
import type { Ask } from "../contract.ts";
import { AskCard } from "./AskCard.tsx";
import { asksStore, startLoading, went } from "./asks.ts";

const entriesOf = (state: ItemState<Ask>): readonly NeedsYouEntry[] =>
  [...state.items.values()].map((a) => ({ id: a.workspaceId, since: a.askedAt }));

let last: { state: ItemState<Ask> | null; items: readonly NeedsYouEntry[] } = {
  state: null,
  items: [],
};

export const asksKind: NeedsYouKind = {
  kind: "workspace",
  read: () => {
    const state = asksStore.getState();
    if (state !== last.state) last = { state, items: entriesOf(state) };
    return last.items;
  },
  subscribe: (listener) => {
    const end = startLoading();
    const off = asksStore.subscribe(listener);
    return () => {
      off();
      end();
    };
  },
  gone: (id) => went.get(id) ?? "answered",
  Card: AskCard,
};

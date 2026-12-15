// What features other than the deck's own add to Needs you (`FeatureUi.needsYou`,
// docs/specs/needs-you.md 11): things that wait only for the person, such as a
// room proposal to OK or a candidate to hire. The shell publishes the running
// features' kinds on every registration; the deck (the sessions feature) reads
// their items here and draws each with its kind's own card. Core never names
// a feature, and the deck never imports the features that add to it.

import { useSyncExternalStore, type ComponentType } from "react";
import type { ViewRef } from "./feature-ui.ts";

/** One thing waiting for the person; `since` (ISO time) orders it among the deck's cards. */
export type NeedsYouEntry = { id: string; since: string };

/** How an item that left while its card was in front went. */
export type NeedsYouGone = "answered" | "withdrawn";

/** What a kind's card is given in the deck. */
export type NeedsYouCardProps = {
  /** The item's id. */
  id: string;
  /**
   * It went elsewhere while its card stays in front: the card puts its decisions
   * (OK, decline, hire) out of use; a way to open the item stays.
   */
  gone: NeedsYouGone | null;
  /** The person is acting on it here: the card leaves that way once the item goes. */
  onAnswering: (motion: "left" | "right") => void;
  /** That action failed: the card stays, and says so itself. */
  onFailed: (message: string) => void;
  /** Closes the deck and opens this view in the right pane (the item's full view). */
  onOpen: (view: ViewRef) => void;
};

/**
 * A kind of item a feature adds to Needs you. `read` gives the items waiting
 * now, the same array while nothing changed; `subscribe` keeps them loaded and
 * live while the deck or its count listens.
 */
export type NeedsYouKind = {
  /** Unique among the kinds, e.g. "room"; it keys the cards. */
  kind: string;
  read: () => readonly NeedsYouEntry[];
  subscribe: (listener: () => void) => () => void;
  /** How an item that left went; "answered" when left out. */
  gone?: (id: string) => NeedsYouGone;
  Card: ComponentType<NeedsYouCardProps>;
};

/** An item with its kind, as the deck orders them. */
export type NeedsYouItem = NeedsYouEntry & { kind: string };

const noItems: readonly NeedsYouItem[] = [];
let kinds: readonly NeedsYouKind[] = [];
const kindListeners = new Set<() => void>();

/** For the shell: the running features' kinds, in the enabled list's order; kinds unique. */
export function setNeedsYouKinds(next: readonly NeedsYouKind[]): void {
  const unique = next.filter((k, i) => next.findIndex((o) => o.kind === k.kind) === i);
  if (unique.length === kinds.length && unique.every((k, i) => k === kinds[i])) return;
  kinds = unique;
  for (const listener of kindListeners) listener();
}

/** The registered kind of this name, if a running feature adds it. */
export const needsYouKind = (kind: string): NeedsYouKind | undefined =>
  kinds.find((k) => k.kind === kind);

/**
 * Listens to the kinds and to every kind's items (which keeps them loaded);
 * a feature switched on or off is followed at once.
 */
export function subscribeNeedsYou(listener: () => void): () => void {
  let offs: (() => void)[] = [];
  const attach = () => {
    for (const off of offs) off();
    offs = kinds.map((k) => k.subscribe(listener));
  };
  const onKinds = () => {
    attach();
    listener();
  };
  kindListeners.add(onKinds);
  attach();
  return () => {
    kindListeners.delete(onKinds);
    for (const off of offs) off();
    offs = [];
  };
}

let last: { reads: readonly (readonly NeedsYouEntry[])[]; kinds: readonly NeedsYouKind[] } = {
  reads: [],
  kinds: [],
};
let lastItems = noItems;

/** Every kind's items, oldest first; the same array while none changed. */
export function needsYouNow(): readonly NeedsYouItem[] {
  const reads = kinds.map((k) => k.read());
  if (last.kinds === kinds && reads.every((r, i) => r === last.reads[i])) return lastItems;
  last = { reads, kinds };
  const items = kinds.flatMap((k, i) => reads[i]!.map((e) => ({ ...e, kind: k.kind })));
  lastItems =
    items.length === 0
      ? noItems
      : items.toSorted((a, b) => a.since.localeCompare(b.since) || a.id.localeCompare(b.id));
  return lastItems;
}

/** How many things the features' kinds hold now. */
export function useNeedsYouCount(): number {
  return useSyncExternalStore(subscribeNeedsYou, () => needsYouNow().length);
}

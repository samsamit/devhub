// What waits for the person on an item, drawn in another feature's view of it
// (`FeatureUi.requests`, docs/specs/room-one-chat.md 5.4): a session's
// permission requests and questions, in the room the session works in. The
// feature that owns the items lists and draws them; the view that shows them
// orders them among the rest. Core never names a feature.

import { useSyncExternalStore, type ComponentType, type ReactNode } from "react";

/** One request waiting on an item; `since` (ISO time) orders it among others. */
export type RequestEntry = {
  key: string;
  since: string;
  /** What it wants: an answer in words or a choice, or leave to do something. */
  wants: "answer" | "permission";
};

export type RequestProps = {
  /** The item it waits on, as the view asked for it. */
  id: string;
  /** Which request (`RequestEntry.key`). */
  request: string;
  /** What the view says above it, e.g. who asks; the item's own marks join it. */
  heading?: ReactNode;
};

/** How a feature shows what waits on its items of kind `on` (the view refs' kind, e.g. "session"). */
export type ItemRequests = {
  on: string;
  /**
   * What waits on the item now, with everything under it, oldest first: the
   * same array while nothing changed.
   */
  read: (id: string) => readonly RequestEntry[];
  /** Keeps them loaded and live while someone listens. */
  subscribe: (listener: () => void) => () => void;
  /** One request with its answer; it goes once the request is answered, here or elsewhere. */
  Request: ComponentType<RequestProps>;
};

let byKind: ReadonlyMap<string, ItemRequests> = new Map();
const kindListeners = new Set<() => void>();

/** For the shell: the running features' requests, by item kind (`ShellUi.requests`). */
export function setRequests(next: ReadonlyMap<string, ItemRequests>): void {
  if (next.size === byKind.size && [...next].every(([on, r]) => byKind.get(on) === r)) return;
  byKind = next;
  for (const listener of kindListeners) listener();
}

/** How items of this kind show what waits on them; undefined while no running feature does. */
export function useItemRequests(on: string): ItemRequests | undefined {
  return useSyncExternalStore(
    (listener) => {
      kindListeners.add(listener);
      return () => void kindListeners.delete(listener);
    },
    () => byKind.get(on),
  );
}

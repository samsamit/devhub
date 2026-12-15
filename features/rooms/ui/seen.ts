// What the person last saw of each room (docs/specs/room-view.md 5, 8): the
// seq kept in this browser's localStorage, shared live between the room's log
// (which moves it) and its sidebar row (which marks a message for the person
// that came after it).

import { useSyncExternalStore } from "react";

const keyOf = (roomId: string) => `dev-hub.rooms.seen.${roomId}`;
const listeners = new Set<() => void>();

/** The last seq the person saw in the room; null before they first looked. */
export function seenOf(roomId: string): number | null {
  const raw = localStorage.getItem(keyOf(roomId));
  const n = raw === null ? NaN : Number(raw);
  return Number.isFinite(n) ? n : null;
}

export function markSeen(roomId: string, seq: number): void {
  if (seenOf(roomId) === seq) return;
  localStorage.setItem(keyOf(roomId), String(seq));
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Another tab of the same browser moves it too.
  const onStorage = (e: StorageEvent) => {
    if (e.key?.startsWith("dev-hub.rooms.seen.")) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useSeen(roomId: string): number | null {
  return useSyncExternalStore(subscribe, () => seenOf(roomId));
}

/**
 * Whether a message for the person came after what they saw. A room they never opened
 * counts too, once something is addressed to them.
 */
export const unreadForYou = (lastForYou: number | null, seen: number | null): boolean =>
  lastForYou !== null && (seen === null || lastForYou > seen);

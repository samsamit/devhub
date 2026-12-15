// The Archived view's list (T-55): what sessions.list {archived: true} returned when the
// view opened, kept current by the sessions store, which hears every archive, unarchive
// and delete once it has loaded.

import type { SessionSummary } from "../chat.ts";

/**
 * The ids of the project's archived top-level sessions, most recently changed first. Once the
 * store has loaded (`ready`) it is the truth for a session it has: one gone from it was deleted.
 */
export function archivedIds(
  loaded: readonly SessionSummary[],
  live: ReadonlyMap<string, SessionSummary>,
  projectId: string,
  ready: boolean,
): string[] {
  const merged = new Map(loaded.filter((s) => !ready || live.has(s.id)).map((s) => [s.id, s]));
  for (const s of live.values()) {
    if (s.projectId !== projectId || s.parentId !== null) continue;
    if (s.archivedAt) merged.set(s.id, s);
    else merged.delete(s.id);
  }
  return [...merged.values()]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
    .map((s) => s.id);
}

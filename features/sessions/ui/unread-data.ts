// The unread counts and read marks of the sessions the page holds (unread.ts).

import {
  callVerb,
  drawnOutsideNow,
  treeKey,
  useDrawnOutside,
  useItemState,
} from "@dev-hub/core/client";
import type { SessionSummary } from "../chat.ts";
import { sessionsStore } from "./data.ts";
import { unreadCount } from "./unread.ts";

/**
 * The project's (or one of its groups') sessions, but not one drawn outside
 * the tree (under the lead's entry, T-65): that row counts it.
 */
const inPlace =
  (outside: ReadonlySet<string>, projectId: string, groupId?: string) => (s: SessionSummary) =>
    s.projectId === projectId &&
    (groupId === undefined || s.groupId === groupId) &&
    !outside.has(treeKey({ kind: "session", id: s.id }));

/** Unread sessions of a project, or of one of its groups. */
export function useUnreadCount(projectId: string, groupId?: string): number {
  const state = useItemState(sessionsStore);
  const outside = useDrawnOutside();
  return unreadCount(state.items.values(), inPlace(outside, projectId, groupId));
}

/** The same count, read now (for a menu as it opens). */
export const unreadIn = (projectId: string, groupId?: string) =>
  unreadCount(
    sessionsStore.getState().items.values(),
    inPlace(drawnOutsideNow(), projectId, groupId),
  );

/** Reads every unread session of a group. */
export function markGroupRead(groupId: string): Promise<unknown> {
  const ids = [...sessionsStore.getState().items.values()]
    .filter((s) => s.groupId === groupId && s.unread)
    .map((s) => s.id);
  return Promise.all(ids.map(markRead));
}

export const markRead = (id: string) => callVerb("sessions.markRead", { id });
export const markUnread = (id: string) => callVerb("sessions.markUnread", { id });
export const markAllRead = (projectId: string) => callVerb("sessions.markAllRead", { projectId });

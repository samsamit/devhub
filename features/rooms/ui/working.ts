// Who is at work in a room (docs/specs/room-one-chat.md 5.2): the member that
// did something last and what it does, for the chat's last line. The lead is
// named only when no member works.

import { useItemState } from "@dev-hub/core/client";
import { useSyncExternalStore } from "react";
import { LEAD, type Room } from "../contract.ts";
import type { MemberSession } from "./apply.ts";
import { memberActivity, memberSessions } from "./data.ts";
import type { Activity } from "./members.ts";

/** `line`: its latest tool call or summary; null before the view heard of one. */
export type AtWork = { name: string; line: string | null };

const working = (room: Room, sessions: ReadonlyMap<string, MemberSession>) =>
  room.members.filter((m) => {
    if (m.removedAt || !m.sessionId) return false;
    const status = sessions.get(m.sessionId)?.status;
    return status === "running" || status === "starting";
  });

export function atWork(
  room: Room,
  sessions: ReadonlyMap<string, MemberSession>,
  activity: ReadonlyMap<string, Activity>,
): AtWork | null {
  const all = working(room, sessions);
  const crew = all.filter((m) => m.name !== LEAD);
  const did = (crew.length > 0 ? crew : all).map((m) => ({
    name: m.name,
    last: activity.get(m.sessionId!),
  }));
  const latest = did.reduce<(typeof did)[number] | undefined>(
    (best, m) => (!best || (m.last?.at ?? "") > (best.last?.at ?? "") ? m : best),
    undefined,
  );
  return latest ? { name: latest.name, line: latest.last?.line ?? null } : null;
}

/** Live: it follows every member's tool calls, so only the one line that says so uses it. */
export function useAtWork(room: Room): AtWork | null {
  const sessions = useItemState(memberSessions);
  const activity = useItemState(memberActivity);
  return atWork(room, sessions.items, activity.items);
}

/** Whether anyone works; wakes its component only when that changes. */
export function useWorking(room: Room): boolean {
  const read = () => working(room, memberSessions.getState().items).length > 0;
  return useSyncExternalStore(memberSessions.subscribe, read, read);
}

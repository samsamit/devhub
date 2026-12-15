// Unread in rooms (T-56): a room is unread while one of its members' sessions
// finished a turn the person hasn't looked at (sessions' `unread`), beside its
// own "For you" (a message to the person, seen.ts). Looking at the room reads
// its members: while its view shows in a pane of the focused page, it tells
// dev-hub so through the person's own sessions.viewing, which also keeps turns
// ending in view read.

import { callVerb, openedByAgent, useItemState, type PaneId } from "@dev-hub/core/client";
import { useEffect, useRef } from "react";
import type { Room } from "../contract.ts";
import type { MemberSession } from "./apply.ts";
import { memberSessions } from "./data.ts";

/** The room's members' sessions, in member order. */
export const memberIds = (room: Room): string[] =>
  room.members.flatMap((m) => (m.sessionId ? [m.sessionId] : []));

/** How many members finished unseen; one waiting for the person or failed shows that instead. */
export function unreadMembers(room: Room, sessions: ReadonlyMap<string, MemberSession>): number {
  let n = 0;
  for (const id of memberIds(room)) {
    const s = sessions.get(id);
    if (s?.unread && s.status !== "waiting" && s.status !== "error") n++;
  }
  return n;
}

export function useUnreadMembers(room: Room | undefined): number {
  const state = useItemState(memberSessions);
  return room ? unreadMembers(room, state.items) : 0;
}

/** Each page's own id; a room's report is its pane's, apart from the session views'. */
const PAGE =
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `p-${Math.random().toString(36).slice(2)}`;
/** Well within dev-hub's 90-second lease. */
const RENEW_MS = 30_000;

const pageActive = () =>
  typeof document !== "undefined" && document.visibilityState === "visible" && document.hasFocus();

/**
 * While the room shows in `pane` and the page has focus, its members count as
 * looked at. `unread`: how many members show unread now; when it grows while
 * in view (dev-hub restarted and lost the report), the room says so again.
 */
export function useMembersInView(ids: readonly string[], pane: PaneId, unread = 0) {
  const key = ids.join(",");
  const again = useRef<() => void>(() => {});
  useEffect(() => {
    if (unread > 0) again.current();
  }, [unread]);
  useEffect(() => {
    if (typeof window === "undefined" || key === "") return;
    const window_ = `${PAGE}:room:${pane}`;
    const shown = key.split(",");
    let last = "";
    const report = (force = false) => {
      // A room an agent opened (hub.openView): its members are looked at, not opened (T-68).
      const byAgent = openedByAgent(pane);
      const now = pageActive() ? `${key}${byAgent ? "|agent" : ""}` : "";
      if (!force && now === last) return;
      last = now;
      void callVerb("sessions.viewing", {
        window: window_,
        ids: now === "" ? [] : shown,
        ...(now !== "" && byAgent ? { byAgent: shown } : {}),
      }).catch(() => undefined);
    };
    const look = () => report();
    const leave = () => {
      last = "";
      void callVerb("sessions.viewing", { window: window_, ids: [] }).catch(() => undefined);
    };
    again.current = () => report(true);
    report(true);
    window.addEventListener("focus", look);
    window.addEventListener("blur", look);
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", look);
    const timer = setInterval(() => last !== "" && report(true), RENEW_MS);
    return () => {
      window.removeEventListener("focus", look);
      window.removeEventListener("blur", look);
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", look);
      clearInterval(timer);
      again.current = () => {};
      leave();
    };
  }, [key, pane]);
}

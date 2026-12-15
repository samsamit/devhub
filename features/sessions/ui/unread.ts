// Unread in the browser (T-56): the server keeps each top-level session's
// `unread` flag; this shows it and reports what the person looks at.
//
// The visual order is needs you > error > unread > running: a session waiting
// for the person or failed shows that, never its unread dot. Subsessions
// never show unread (their work shows on their top-level session).

import type { SessionSummary } from "../chat.ts";

type Unreadable = Pick<SessionSummary, "parentId" | "status" | "archivedAt"> & { unread?: boolean };

/** Whether the session's row shows its unread dot. */
export const showsUnread = (s: Unreadable): boolean =>
  s.parentId === null &&
  !s.archivedAt &&
  s.unread === true &&
  s.status !== "waiting" &&
  s.status !== "error";

/** How many of `sessions` show unread, of those `where` keeps. */
export function unreadCount<S extends Unreadable>(
  sessions: Iterable<S>,
  where: (s: S) => boolean = () => true,
): number {
  let n = 0;
  for (const s of sessions) if (showsUnread(s) && where(s)) n++;
  return n;
}

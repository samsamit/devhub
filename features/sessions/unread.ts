// Unread (T-56): a top-level session whose turn ended after the person last
// looked at it. The flag lives on the session's row (store.ts `unread`), so
// every window agrees and a restart keeps it.
//
// Looking is the browser's to report: each window names, through the
// person's own sessions.viewing, the sessions it shows in a pane while it has
// focus, and renews that every so often. A turn that ends while some window's
// lease names the session (or one of its subsessions, which the window maps
// to it) is seen as it happens. Agents never look: their reading changes
// nothing.
//
// Only a session the person follows (T-68, store.ts `engaged`) becomes
// unread: one they opened in a pane of their own (not a view an agent opened),
// wrote to, or marked. Autonomous work nobody opened never does.
//
// Subagents never make anything unread on their own: only a top-level
// session's turn ends count, and viewing the session counts as seeing its
// subagents' work.

import type { SessionSummary } from "./chat.ts";

/** How long a window's report holds without being renewed (the browser renews well within it). */
export const VIEW_LEASE_MS = 90_000;
/** Windows remembered at once; the oldest report goes first. */
const MAX_WINDOWS = 64;

/** The sessions the person's windows show, each window's report with its lease. */
export function createViewers(now: () => number = () => Date.now()) {
  const windows = new Map<string, { ids: ReadonlySet<string>; until: number }>();
  return {
    /**
     * `window` now shows `ids` (top-level session ids); none: it looks at no
     * session. Returns those it didn't show before (its last report, while it
     * held): only opening a session reads it, so a renewal never undoes the
     * person's Mark as unread.
     */
    set(window: string, ids: Iterable<string>): string[] {
      const before = windows.get(window);
      const held = before && before.until >= now() ? before.ids : new Set<string>();
      windows.delete(window);
      const shown = new Set(ids);
      const opened = [...shown].filter((id) => !held.has(id));
      if (shown.size === 0) return opened;
      windows.set(window, { ids: shown, until: now() + VIEW_LEASE_MS });
      for (const key of windows.keys()) {
        if (windows.size <= MAX_WINDOWS) break;
        windows.delete(key);
      }
      return opened;
    },
    /** Whether a window with a live lease shows the session now. */
    sees(id: string): boolean {
      const at = now();
      for (const [key, w] of windows) {
        if (w.until < at) windows.delete(key);
        else if (w.ids.has(id)) return true;
      }
      return false;
    },
  };
}

const TURNING: readonly SessionSummary["status"][] = ["starting", "running", "waiting"];

/**
 * Whether the change from `prev` to `next` ends a turn that should be unread
 * unless the person looks: a top-level session's turn finishing or failing,
 * or stopping with output. A stop dev-hub made itself (shutdown, recovery
 * after a crash) is no news, nor a turn the parent ran for a subagent: a
 * subagent finishing never makes anything unread on its own.
 */
export function endsTurn(
  prev: SessionSummary,
  next: SessionSummary,
  context: {
    /** dev-hub stopped it itself: shutdown, or recovery after a crash. */
    ownStop: boolean;
    /**
     * The turn was a subagent's: a message passed on to its subagent, its
     * follow-up, or a turn Claude Code started by itself as a background
     * subagent ended.
     */
    subsessionTurn: boolean;
    hadOutput: () => boolean;
  },
): boolean {
  if (next.parentId !== null || next.kind !== "session" || context.subsessionTurn) return false;
  if (!TURNING.includes(prev.status) || TURNING.includes(next.status)) return false;
  if (next.status === "stopped") return !context.ownStop && context.hadOutput();
  return true;
}

// How live status shows in the tickets UI: a session's icon and label, a
// session's row (in the section and on the page) with every level of
// subsession under it, and a ticket's sessions part (its most urgent session
// status, 8.3). A label always goes with the tone; colour is never the only
// signal (dev-hub-ui rule 5).

import { openView, useItem, useShownIn, type PaneId } from "@dev-hub/core/client";
import { Button, Spinner, cn } from "@dev-hub/core/ui";
import { CircleIcon, CircleStopIcon, CircleXIcon, HandIcon } from "lucide-react";
import { useSyncExternalStore } from "react";
import type { RoomLite, SessionStatus, Summary } from "./apply.ts";
import { sessionsStore, summariesStore } from "./data.ts";

export const SESSION_LABEL: Record<SessionStatus, string> = {
  starting: "Starting",
  running: "Running",
  waiting: "Needs you",
  idle: "Idle",
  stopped: "Stopped",
  error: "Error",
};

export const SESSION_TONE: Record<SessionStatus, string> = {
  starting: "text-status-info",
  running: "text-status-info",
  waiting: "text-status-waiting",
  idle: "text-muted-foreground",
  stopped: "text-muted-foreground",
  error: "text-status-danger",
};

/** A linked room's status in rooms' own words (spec 4.3: a closed room stays linked). */
export const ROOM_STATUS: Record<RoomLite["status"], { label: string; tone: string }> = {
  proposed: { label: "Needs your OK", tone: "text-status-waiting" },
  open: { label: "Open", tone: "text-status-success" },
  paused: { label: "Paused", tone: "text-status-warning" },
  closed: { label: "Closed", tone: "text-muted-foreground" },
};

export function StatusIcon({ status }: { status: SessionStatus }) {
  const className = cn("size-3.5 shrink-0", SESSION_TONE[status]);
  switch (status) {
    case "starting":
    case "running":
      return <Spinner className={className} aria-hidden />;
    case "waiting":
      return <HandIcon className={className} aria-hidden />;
    case "error":
      return <CircleXIcon className={className} aria-hidden />;
    case "stopped":
      return <CircleStopIcon className={className} aria-hidden />;
    default:
      return <CircleIcon className={className} aria-hidden />;
  }
}

/**
 * What a ticket's sessions part shows, strongest first: needs you, an error,
 * unread (a session finished unseen, T-56), running; null for nothing.
 */
export type Signal = "waiting" | "error" | "unread" | "running";
export function signalOf(summary: Summary | undefined): Signal | null {
  if (!summary) return null;
  if (summary.urgent === "waiting" || summary.urgent === "error") return summary.urgent;
  if ((summary.unread ?? 0) > 0) return "unread";
  return summary.urgent;
}

/** Each signal's text tone. */
export const SIGNAL_TONE: Record<Signal, string> = {
  waiting: SESSION_TONE.waiting,
  error: SESSION_TONE.error,
  unread: "text-status-info",
  running: SESSION_TONE.running,
};

/** "Needs you", "2 running", "Error", "Unread": the summary's words; empty when no session needs a look. */
export function summaryLabel(summary: Summary | undefined): string {
  const signal = signalOf(summary);
  if (!summary || !signal) return "";
  const n = summary.count;
  if (signal === "waiting") return n > 1 ? `${n} need you` : "Needs you";
  if (signal === "error") return n > 1 ? `${n} errors` : "Error";
  if (signal === "unread") return (summary.unread ?? 0) > 1 ? `${summary.unread} unread` : "Unread";
  return n > 1 ? `${n} running` : "Running";
}

/** A signal's icon: the session status's, or a filled dot for unread. */
export function SignalIcon({ signal }: { signal: Signal }) {
  if (signal !== "unread") return <StatusIcon status={signal} />;
  return (
    <span aria-hidden className="flex size-3.5 shrink-0 items-center justify-center">
      <span className="size-2 rounded-full bg-status-info" />
    </span>
  );
}

/** A summary as icon and words; nothing while every session is idle or stopped and read. */
export function SummaryMark({ summary, toned }: { summary: Summary | undefined; toned?: string }) {
  const signal = signalOf(summary);
  if (!signal) return null;
  return (
    <span
      className={cn(
        "flex shrink-0 items-center gap-1 text-xs font-medium",
        toned || SIGNAL_TONE[signal],
      )}
    >
      <SignalIcon signal={signal} />
      {summaryLabel(summary)}
    </span>
  );
}

/** A summary as a dot in its tone, labelled for screen readers and the tooltip; a narrow row's form. */
export function SummaryDot({ summary, toned }: { summary: Summary | undefined; toned?: string }) {
  const signal = signalOf(summary);
  if (!signal) return null;
  const label = summaryLabel(summary);
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      // A tone's soft fill and padding give way: the dot is its text colour.
      className={cn(
        "size-2 shrink-0",
        toned || SIGNAL_TONE[signal],
        "rounded-full bg-current px-0",
      )}
    />
  );
}

/** The card's sessions part: its own ticket's summary only; `compact`, as a dot. */
export function SessionsPart(props: { ticketId: string; toned?: string; compact?: boolean }) {
  const summary = useItem(summariesStore, props.ticketId);
  const Mark = props.compact ? SummaryDot : SummaryMark;
  return <Mark summary={summary} toned={props.toned} />;
}

/** A session's row: its status, its title, and the label while it isn't idle; opens the session. */
export function SessionLine({ id, pane, other }: { id: string; pane: PaneId; other: PaneId }) {
  const session = useItem(sessionsStore, id);
  const shown = useShownIn({ kind: "session", params: { id } }) !== null;
  const label = session ? SESSION_LABEL[session.status] : "";
  const loud = session && session.status !== "idle" && session.status !== "stopped";
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-current={shown ? "page" : undefined}
      title={session ? `${session.title}\n${label}. Alt-click opens it in the other pane.` : id}
      onClick={(e) => openView({ kind: "session", params: { id } }, e.altKey ? other : pane)}
      className="h-7 w-full min-w-0 flex-1 justify-start gap-2 px-1.5 font-normal"
    >
      {session && <StatusIcon status={session.status} />}
      {session && <span className="sr-only">{label}:</span>}
      <span className="min-w-0 flex-1 truncate text-start">{session?.title ?? "Session"}</span>
      {loud && (
        <span className={cn("ms-auto shrink-0 text-xs font-medium", SESSION_TONE[session.status])}>
          {label}
        </span>
      )}
    </Button>
  );
}

/** A session's subsessions, as one string so the list re-renders only when it changes. */
function useKids(id: string): string[] {
  const key = useSyncExternalStore(sessionsStore.subscribe, () => {
    const { ids, items } = sessionsStore.getState();
    return ids.filter((x) => items.get(x)?.parentId === id).join("\n");
  });
  return key ? key.split("\n") : [];
}

/** How deep subsessions nest before the list stops: a cycle in parentId ends here. */
const MAX_DEPTH = 50;

/** Every level of subsession under a session, as the ticket's summary counts them. */
export function Subsessions(props: {
  parent: string;
  pane: PaneId;
  other: PaneId;
  depth?: number;
}) {
  const { parent, pane, other, depth = 0 } = props;
  const kids = useKids(parent);
  if (kids.length === 0 || depth >= MAX_DEPTH) return null;
  return (
    <ul className="ms-3 flex flex-col border-s ps-1">
      {kids.map((kid) => (
        <li key={kid}>
          <SessionLine id={kid} pane={pane} other={other} />
          <Subsessions parent={kid} pane={pane} other={other} depth={depth + 1} />
        </li>
      ))}
    </ul>
  );
}

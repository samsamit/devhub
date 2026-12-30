// How a session's status shows: a label with a status tone, and in the
// sidebar an icon whose shape differs per status (colour is never the only
// signal; dev-hub-ui rule 5).

import { Badge, Spinner, cn } from "@dev-hub/core/ui";
import { CircleAlertIcon, CircleIcon, CircleStopIcon, CircleXIcon, HandIcon } from "lucide-react";
import type { SessionSummary } from "../chat.ts";

type Status = SessionSummary["status"];

const label: Record<Status, string> = {
  starting: "Starting",
  running: "Running",
  waiting: "Needs you",
  idle: "Idle",
  stopped: "Stopped",
  error: "Error",
};

const badgeTone: Record<Status, string> = {
  starting: "bg-status-info-soft text-status-info",
  running: "bg-status-info-soft text-status-info",
  waiting: "bg-status-waiting-soft text-status-waiting",
  idle: "bg-status-neutral-soft text-status-neutral",
  stopped: "bg-status-neutral-soft text-status-neutral",
  error: "bg-status-danger-soft text-status-danger",
};

export const statusLabel = (status: Status) => label[status];

/** True while Claude works on a turn. */
export const isWorking = (status: Status) => status === "running" || status === "starting";

/** True while a session's turn can be stopped: working, or waiting for the user. */
export const canStop = (status: Status) => isWorking(status) || status === "waiting";

/** True while a session can be stopped: its turn can, or it sits idle (or failed) with its process up. */
export const canStopSession = (session: { status: Status; live?: boolean }) =>
  canStop(session.status) ||
  (session.live === true && (session.status === "idle" || session.status === "error"));

/** Whether it has a query of its own to configure or interrupt: not a subagent inside its parent. */
export const hasOwnQuery = (session: { kind: string; claudeSessionId: string | null }) =>
  session.kind === "session" || session.claudeSessionId !== null;

export function StatusBadge({ status, className }: { status: Status; className?: string }) {
  return <Badge className={cn(badgeTone[status], className)}>{label[status]}</Badge>;
}

/** The sidebar's compact marker; its label is announced and shown on hover. */
export function StatusIcon({ status }: { status: Status }) {
  const props = { "aria-hidden": true, className: "size-3.5 shrink-0" } as const;
  switch (status) {
    case "starting":
    case "running":
      return <Spinner className="size-3.5 shrink-0 text-status-info" aria-hidden />;
    case "waiting":
      return <HandIcon {...props} className="size-3.5 shrink-0 text-status-waiting" />;
    case "error":
      return <CircleXIcon {...props} className="size-3.5 shrink-0 text-status-danger" />;
    case "stopped":
      return <CircleStopIcon {...props} className="size-3.5 shrink-0 text-muted-foreground" />;
    case "idle":
      return <CircleIcon {...props} className="size-3.5 shrink-0 text-muted-foreground" />;
    default:
      return <CircleAlertIcon {...props} />;
  }
}

/**
 * The calm "done, take a look" mark (T-56): a filled dot in the info tone,
 * announced as "Unread". It never stands in for needs you or an error.
 */
export function UnreadDot({ label = "Unread" }: { label?: string }) {
  return (
    <span className="flex size-3.5 shrink-0 items-center justify-center" title={label}>
      <span aria-hidden className="size-2 rounded-full bg-status-info" />
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** A group's or project's count of unread sessions: the dot and the number. */
export function UnreadCount({ count }: { count: number }) {
  const label = count === 1 ? "1 unread session" : `${count} unread sessions`;
  return (
    <span
      className="flex shrink-0 items-center gap-1 text-xs font-medium text-status-info tabular-nums"
      title={label}
    >
      <span aria-hidden className="size-1.5 rounded-full bg-status-info" />
      <span aria-hidden>{count}</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

// What a running subagent is doing, as one line on its row: in the sidebar
// tree and under its call in its parent's transcript. Claude Code's written
// summary when the project has them on (they spend usage) and what its
// last tool call does, whichever came last. The counts are on hover. Each line reads its own
// session from the store as two strings, so a report for one subagent
// re-renders that subagent's lines alone (D13).

import { useItem } from "@dev-hub/core/client";
import { cn } from "@dev-hub/core/ui";
import type { SessionSummary } from "../chat.ts";
import { formatDuration } from "./chat/messages.tsx";
import { sessionsStore } from "./data.ts";
import { isWorking } from "./status.tsx";

/** The line to show, or null: only while the subagent works (its last report is the past otherwise). */
export function progressLine(session: SessionSummary | undefined): string | null {
  const progress = session?.progress;
  if (!session || !progress || !isWorking(session.status)) return null;
  if (progress.latest === "activity") return progress.activity || progress.summary || null;
  return progress.summary || progress.activity || null;
}

const tokens = (n: number) => (n < 1000 ? `${n}` : `${(n / 1000).toFixed(1)}k`);

/** The detail behind the line, for hover: the last tool call (under a written summary) and the counts. */
export function progressDetail(session: SessionSummary | undefined): string {
  const progress = session?.progress;
  if (!progress) return "";
  const counts =
    `${progress.toolUses} ${progress.toolUses === 1 ? "tool call" : "tool calls"} · ` +
    `${tokens(progress.totalTokens)} tokens · ${formatDuration(progress.durationMs)}`;
  if (!progress.summary || !progress.activity) return counts;
  // The line shows the fresher of the two; hover gives the other.
  return progress.latest === "activity"
    ? `Summary: ${progress.summary}\n${counts}`
    : `Now: ${progress.activity}\n${counts}`;
}

/** A subagent's progress line, live; nothing while it has none. */
export function SubagentProgressLine({ id, className }: { id: string; className?: string }) {
  const line = useItem(sessionsStore, id, progressLine);
  const detail = useItem(sessionsStore, id, progressDetail);
  if (!line) return null;
  return (
    <p
      className={cn("min-w-0 truncate text-xs text-muted-foreground", className)}
      title={`${line}\n${detail}`}
    >
      {line}
    </p>
  );
}

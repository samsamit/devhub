// The Checks sub-tab (docs/specs/ticket-page.md 6.2): the head commit's check runs and status
// contexts as pulls.pullRequest orders them (failing first, then running, pending, passing,
// skipped), each with its workflow, outcome, duration, a failed run's failing step and a
// link to its log on GitHub.

import { cn } from "@dev-hub/core/ui";
import {
  CircleCheckIcon,
  CircleDashedIcon,
  CircleMinusIcon,
  CircleXIcon,
  ExternalLinkIcon,
  LoaderCircleIcon,
} from "lucide-react";
import type { PrCheck, PrDetail } from "../detail-types.ts";
import { COLUMN, safeUrl } from "./parts.tsx";

const OUTCOME: Record<
  PrCheck["outcome"],
  { label: string; tone: string; Icon: typeof CircleCheckIcon }
> = {
  failing: { label: "Failed", tone: "text-status-danger", Icon: CircleXIcon },
  running: { label: "Running", tone: "text-status-warning", Icon: LoaderCircleIcon },
  pending: { label: "Waiting", tone: "text-status-waiting", Icon: CircleDashedIcon },
  passing: { label: "Passed", tone: "text-status-success", Icon: CircleCheckIcon },
  skipped: { label: "Skipped", tone: "text-muted-foreground", Icon: CircleMinusIcon },
};

/** The count the sub-tab shows: every check. */
export const checksCount = (checks: readonly PrCheck[]) => checks.length;

/** "1m 12s" between two times; null without both. */
export function duration(from: string | null, to: string | null): string | null {
  if (!from || !to) return null;
  const s = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function Checks({ detail }: { detail: PrDetail }) {
  if (detail.checks.length === 0) {
    return (
      <p className={cn(COLUMN, "px-4 py-4 text-sm text-muted-foreground")}>
        No checks ran on the latest commit.
      </p>
    );
  }
  const counts = (["failing", "running", "pending", "passing", "skipped"] as const)
    .map((o) => [o, detail.checks.filter((c) => c.outcome === o).length] as const)
    .filter(([, n]) => n > 0)
    .map(([o, n]) => `${n} ${OUTCOME[o].label.toLowerCase()}`);
  return (
    <div className={cn(COLUMN, "flex flex-col gap-2 px-4 py-3")}>
      <p className="text-xs text-muted-foreground">
        {counts.join(", ")}
        {detail.capped.includes("checks") && " (the first 100)"}
      </p>
      <ul className="flex flex-col divide-y rounded-lg border">
        {detail.checks.map((c) => (
          <CheckLine key={c.id} check={c} />
        ))}
      </ul>
    </div>
  );
}

function CheckLine({ check: c }: { check: PrCheck }) {
  const look = OUTCOME[c.outcome];
  const url = safeUrl(c.url);
  const took = duration(c.startedAt, c.completedAt);
  return (
    <li className="flex min-w-0 items-start gap-2 px-3 py-2">
      <look.Icon
        className={cn(
          "mt-0.5 size-4 shrink-0",
          look.tone,
          c.outcome === "running" && "animate-spin",
        )}
        aria-hidden
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="min-w-0 text-sm break-words">
          {c.workflow && <span className="text-muted-foreground">{c.workflow} / </span>}
          {c.name}
        </span>
        <span className="text-xs text-muted-foreground">
          <span className={look.tone}>{look.label}</span>
          {c.conclusion && c.outcome === "failing" && c.conclusion !== "failure"
            ? ` (${c.conclusion.replace(/_/g, " ")})`
            : ""}
          {took && ` in ${took}`}
          {c.description && ` · ${c.description}`}
        </span>
        {c.failedStep && (
          <span className="text-xs">
            <span className="text-muted-foreground">Failed at step {c.failedStep.number}: </span>
            <span className="font-mono">{c.failedStep.name}</span>
          </span>
        )}
      </div>
      {url && (
        <a
          href={url}
          target="_blank"
          rel="noreferrer noopener"
          className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          aria-label={`${c.name}: open its log on GitHub`}
        >
          Log
          <ExternalLinkIcon className="size-3" aria-hidden />
        </a>
      )}
    </li>
  );
}

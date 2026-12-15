// The Commits sub-tab (docs/specs/ticket-page.md 6.2): oldest first as on GitHub, each with
// its headline, author, time, short sha (a link to it) and its checks' state.

import { cn } from "@dev-hub/core/ui";
import type { ChecksRollup, PrDetail } from "../detail-types.ts";
import { COLUMN, Time, safeUrl } from "./parts.tsx";

export const ROLLUP = {
  passing: { label: "Checks passing", dot: "bg-status-success" },
  failing: { label: "Checks failing", dot: "bg-status-danger" },
  running: { label: "Checks running", dot: "bg-status-warning" },
  none: { label: "No checks", dot: null },
} as const satisfies Record<ChecksRollup, { label: string; dot: string | null }>;

export function Commits({ detail }: { detail: PrDetail }) {
  if (detail.commits.length === 0) {
    return <p className={cn(COLUMN, "px-4 py-4 text-sm text-muted-foreground")}>No commits.</p>;
  }
  return (
    <div className={cn(COLUMN, "flex flex-col px-4 py-3")}>
      {detail.capped.includes("commits") && (
        <p className="pb-2 text-xs text-muted-foreground">
          The latest {detail.commits.length} of {detail.pr.commitCount} commits.
        </p>
      )}
      <ol className="flex flex-col divide-y rounded-lg border">
        {detail.commits.map((c) => {
          const url = safeUrl(c.url);
          const look = ROLLUP[c.checks];
          return (
            <li key={c.oid} className="flex min-w-0 items-start gap-3 px-3 py-2">
              <span
                role="img"
                aria-label={look.label}
                title={look.label}
                className={cn(
                  "mt-1.5 size-2 shrink-0 rounded-full",
                  look.dot ?? "border border-muted-foreground",
                )}
              />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="min-w-0 text-sm break-words" title={c.body || undefined}>
                  {c.headline}
                </span>
                <span className="text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">
                    {c.author.login ?? c.author.name}
                  </span>{" "}
                  committed <Time iso={c.at} />
                </span>
              </div>
              {url ? (
                <a
                  href={url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="shrink-0 font-mono text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                  title={`${c.oid}\nOpen on GitHub`}
                >
                  {c.short}
                </a>
              ) : (
                <code className="shrink-0 font-mono text-xs text-muted-foreground">{c.short}</code>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

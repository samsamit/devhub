// A provider's usage windows as bars (LOCAL-67): the sidebar foot's hover
// card, the Providers page and the composer's provider picker share them.
// Each bar says its state in words beside the colour (amber near the limit,
// red once reached), with its reset time in the local time zone. How old the
// figures are shows once per provider, beside its name (`UsageAge`). The rows
// come from `usageRows` (providers-view.ts). Only the hover card asks for the
// pace under each bar (`pace`, T-89).

import { Progress, cn } from "@dev-hub/core/ui";
import { TriangleAlertIcon } from "lucide-react";
import type { ProviderSummary } from "../providers.ts";
import {
  meterText,
  paceTexts,
  usageAge,
  usageEmpty,
  usageRows,
  type PaceText,
  type UsageRow,
} from "./providers-view.ts";

/** The bar's fill and the note's text per state, from the status tones (D14). */
const FILL: Record<UsageRow["state"], string> = {
  // Quiet while all is well, so amber and red stand out (as the context ring).
  ok: "*:data-[slot=progress-indicator]:bg-muted-foreground",
  near: "*:data-[slot=progress-indicator]:bg-status-warning",
  reached: "*:data-[slot=progress-indicator]:bg-status-danger",
  reset: "",
};
const NOTE: Record<UsageRow["state"], string> = {
  ok: "",
  near: "text-status-warning",
  reached: "text-status-danger",
  reset: "text-muted-foreground",
};

/** The bar's value: a reached window with no figure reads full; unknown reads empty. */
export const barValue = (row: UsageRow) => row.percent ?? (row.state === "reached" ? 100 : 0);

/** A thin bar for one window, coloured by its state; `className` sizes it. */
export function UsageMeter({ row, className }: { row: UsageRow; className?: string }) {
  return (
    <Progress
      value={Math.min(barValue(row), 100)}
      aria-label={`${row.label} usage`}
      aria-valuetext={meterText(row)}
      className={cn(FILL[row.state], className)}
    />
  );
}

/**
 * "as of 12 min ago" for a provider's figures, beside its name; nothing when
 * unknown. By default it fills the line's end with only the room the name
 * leaves, so it gives way before the name does; `className` replaces that.
 */
export function UsageAge({
  provider,
  now,
  className,
}: {
  provider: ProviderSummary;
  now: number;
  className?: string;
}) {
  const age = usageAge(provider, now);
  return age ? (
    <span
      title={age}
      className={cn(
        "truncate text-xs font-normal text-muted-foreground tabular-nums",
        className ?? "min-w-0 flex-1 basis-0 text-end",
      )}
    >
      {age}
    </span>
  ) : null;
}

/** One window: its name, state and percent; the bar; its reset time. */
export function UsageBar({ row }: { row: UsageRow }) {
  const warn = row.state === "near" || row.state === "reached";
  // A reset window has no figure: what it says is that none came since.
  const detail = row.state === "reset" ? "no new reading yet" : row.reset;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 items-center gap-1.5 text-xs">
        <span className="truncate font-medium" title={row.label}>
          {row.label}
        </span>
        {row.note ? (
          <span className={cn("flex shrink-0 items-center gap-1", NOTE[row.state])}>
            {warn ? <TriangleAlertIcon className="size-3" aria-hidden /> : null}
            {row.note}
          </span>
        ) : null}
        <span className="ml-auto shrink-0 tabular-nums">
          {row.state === "reset" ? "" : row.percent === null ? "—" : `${row.percent}%`}
        </span>
      </div>
      <UsageMeter row={row} />
      {detail ? <p className="text-xs text-muted-foreground tabular-nums">{detail}</p> : null}
    </div>
  );
}

/** The pace's tone by its margin; amber at most: red means turns can't run. */
const PACE: Record<PaceText["margin"], string> = {
  under: "text-muted-foreground",
  close: "text-foreground",
  over: "text-status-warning",
  unknown: "text-muted-foreground",
};

/** Every window of a provider, or why there is none; with `pace`, where each is heading. */
export function UsageBars({
  provider,
  now,
  pace = false,
  className,
}: {
  provider: ProviderSummary;
  now: number;
  pace?: boolean;
  className?: string;
}) {
  const rows = usageRows(provider, now);
  if (rows.length === 0) {
    return <p className={cn("text-xs text-muted-foreground", className)}>{usageEmpty(provider)}</p>;
  }
  return (
    <ul
      aria-label={`${provider.name}'s usage limits`}
      className={cn("flex flex-col gap-2.5", className)}
    >
      {rows.map((row) => (
        <li key={row.key}>
          <UsageBar row={row} />
          {pace
            ? paceTexts(provider, row.key, now).map(({ text, margin }) => (
                <p key={text} className={cn("pt-0.5 text-xs tabular-nums", PACE[margin])}>
                  {text}
                </p>
              ))
            : null}
        </li>
      ))}
    </ul>
  );
}

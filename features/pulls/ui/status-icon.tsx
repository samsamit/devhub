// The PR chip's icon (T-69): what its colour says, so colour is never the only signal.

import { cn } from "@dev-hub/core/ui";
import {
  CircleCheckIcon,
  CircleXIcon,
  ClockIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  type LucideIcon,
} from "lucide-react";
import type { PrStatus } from "../match.ts";

type Mark = PrStatus | "merged" | "closed";

/** The icon per status, and merged's and closed's own. */
const ICON: Record<Mark, LucideIcon> = {
  failing: CircleXIcon,
  waiting: ClockIcon,
  ok: CircleCheckIcon,
  merged: GitMergeIcon,
  closed: GitPullRequestClosedIcon,
};

/** Each status's colour, for the icon on its own (the hover card): the chip colours its text. */
const TONE: Record<Mark, string> = {
  failing: "text-status-danger",
  waiting: "text-status-warning",
  ok: "text-status-success",
  merged: "text-status-success",
  closed: "text-muted-foreground",
};

/** The icon, `data-icon` naming what it shows; `tone` colours it itself. */
export function ChipIcon({ mark, tone = false }: { mark: Mark | null; tone?: boolean }) {
  if (!mark) return null;
  const Icon = ICON[mark];
  return (
    <Icon data-icon={mark} aria-hidden className={cn("size-3 shrink-0", tone && TONE[mark])} />
  );
}

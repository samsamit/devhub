// The PR chip (T-24): the part `pulls.pr` that pulls adds to tickets' card and row and
// draws itself, through tickets' outlet `tickets.part:pulls.pr`. One clickable piece:
// the first PR's number and state (and +n for more). An open or draft PR takes one
// combined colour for its checks and review (T-69, `statusOf`): red failing, yellow
// waiting, green all good, a draft outlined; merged and closed keep their own. An icon
// says the same, so colour is never the only signal. Hovering or focusing it (Tab reaches
// it) opens the PR's hover card (pr-hover.tsx), which says why. A click or Enter opens
// the PR in a new tab and stops there, so the card (a button) doesn't open the ticket.

import { cn } from "@dev-hub/core/ui";
import type { KeyboardEvent, MouseEvent } from "react";
import { statusOf, statusWhy, type PrStatus, type PrView } from "../match.ts";
import { lineOf, useFirst } from "./marks.tsx";
import { PrHover } from "./pr-hover.tsx";
import { ReviewMenu } from "./review.tsx";
import { ChipIcon } from "./status-icon.tsx";

/**
 * What tickets passes a part it doesn't draw itself (its `DrawnPartProps`); pulls
 * never imports tickets, so the shape is repeated here.
 */
export type PrChipProps = {
  /** The ticket's id. */
  id: string;
  passive: boolean;
  /** words: the chip as plain text, for the card's tooltip and screen readers. */
  form?: "full" | "compact" | "words";
  size?: "xs" | "sm" | "base";
  tone?: "auto" | "neutral" | "info" | "success" | "warning" | "danger" | "waiting" | "muted";
};

/** Each state's look before the status is read, and merged's and closed's for good. */
const STATE_LOOK: Record<PrView["state"], string> = {
  draft: "border border-status-neutral text-status-neutral",
  open: "bg-status-info-soft text-status-info",
  merged: "bg-status-success-soft text-status-success",
  closed: "bg-muted text-muted-foreground",
};

/** An open PR's look per status; a draft's is the same colour as an outline. */
const STATUS_LOOK: Record<PrStatus, { open: string; draft: string }> = {
  failing: {
    open: "bg-status-danger-soft text-status-danger",
    draft: "border border-status-danger text-status-danger",
  },
  waiting: {
    open: "bg-status-warning-soft text-status-warning",
    draft: "border border-status-warning text-status-warning",
  },
  ok: {
    open: "bg-status-success-soft text-status-success",
    draft: "border border-status-success text-status-success",
  },
};

/** The same look kept on hover, for the header's ghost button, which greys on hover. */
const HOVER_LOOK: Record<PrStatus, { open: string; draft: string }> = {
  failing: {
    open: "hover:bg-status-danger-soft hover:text-status-danger",
    draft: "hover:bg-transparent hover:text-status-danger",
  },
  waiting: {
    open: "hover:bg-status-warning-soft hover:text-status-warning",
    draft: "hover:bg-transparent hover:text-status-warning",
  },
  ok: {
    open: "hover:bg-status-success-soft hover:text-status-success",
    draft: "hover:bg-transparent hover:text-status-success",
  },
};
const STATE_HOVER: Record<PrView["state"], string> = {
  draft: "hover:bg-transparent hover:text-status-neutral",
  open: "hover:bg-status-info-soft hover:text-status-info",
  merged: "hover:bg-status-success-soft hover:text-status-success",
  closed: "hover:bg-muted hover:text-muted-foreground",
};

/** The status in words, for screen readers: what the colour says. */
const STATUS_WORDS: Record<PrStatus, string> = {
  failing: "failing",
  waiting: "waiting",
  ok: "all good",
};

/**
 * How a PR's chip looks and reads, on the card and in the ticket page's header: its colour,
 * its icon (none for a PR not read yet) and the status in words.
 */
export function chipLook(pr: PrView) {
  const status = statusOf(pr);
  const live = pr.state === "open" || pr.state === "draft";
  const mark = status ?? (live ? null : (pr.state as "merged" | "closed"));
  return {
    look: status && live ? STATUS_LOOK[status][pr.state as "open" | "draft"] : STATE_LOOK[pr.state],
    hover:
      status && live ? HOVER_LOOK[status][pr.state as "open" | "draft"] : STATE_HOVER[pr.state],
    mark,
    words: status ? STATUS_WORDS[status] : null,
  };
}

/**
 * The chip as a screen reader says it: the line, then the status and why, read on focus
 * (the hover card opens later, so it can't be relied on for this).
 */
export function spoken(pr: PrView, line: string, words: string | null): string {
  if (!words || !pr.checks || !pr.review) return line;
  return `${line}, ${words}: ${statusWhy({ checks: pr.checks, review: pr.review })}`;
}

/** A tone the layout picks in place of the state's (core's status tokens only). */
const TONE_LOOK: Record<Exclude<NonNullable<PrChipProps["tone"]>, "auto">, string> = {
  neutral: "bg-status-neutral-soft text-status-neutral",
  info: "bg-status-info-soft text-status-info",
  success: "bg-status-success-soft text-status-success",
  warning: "bg-status-warning-soft text-status-warning",
  danger: "bg-status-danger-soft text-status-danger",
  waiting: "bg-status-waiting-soft text-status-waiting",
  muted: "bg-muted text-muted-foreground",
};

const SIZE = { xs: "text-xs", sm: "text-sm", base: "text-base" } as const;

export function PrChip({ id, form = "full", size = "xs", tone = "auto" }: PrChipProps) {
  const first = useFirst("ticket", id);
  if (!first) return null;
  const { pr, more, projectId } = first;
  // Only a web address opens (as tickets' links): GitHub's own, never another scheme.
  if (!/^https:\/\//i.test(pr.url)) return null;
  const line = lineOf(pr, more);
  const { look, mark, words } = chipLook(pr);
  const said = spoken(pr, line, words);
  if (form === "words") return <>{`Pull request ${said}`}</>;
  const open = (e: MouseEvent | KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
    window.open(pr.url, "_blank", "noopener,noreferrer");
  };
  // The card is a button, so this is no nested <a>: a click or Enter opens it (as T-23's
  // links). No key reaches the card: Space and Enter there open or drag the ticket.
  return (
    <ReviewMenu pr={{ repo: pr.repo, number: pr.number, projectId, pane: "center" }}>
      <PrHover pr={pr}>
        <span
          role="link"
          tabIndex={0}
          aria-label={`Open pull request ${said}, on GitHub`}
          onClick={open}
          onKeyDown={(e) => {
            if (e.key === "Enter") open(e);
            else if (e.key === " ") {
              // Space neither scrolls the board nor reaches the card (dragging starts on it).
              e.preventDefault();
              e.stopPropagation();
            }
          }}
          className={cn(
            "inline-flex min-w-0 shrink-0 items-center gap-1 rounded-full px-1.5 leading-4 tabular-nums whitespace-nowrap outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring",
            SIZE[size],
            tone === "auto" ? look : TONE_LOOK[tone],
          )}
        >
          <ChipIcon mark={mark} />
          <span>{form === "full" ? `#${pr.number} ${pr.state}` : `#${pr.number}`}</span>
          {form === "full" && more > 0 && <span className="opacity-70">{` +${more}`}</span>}
        </span>
      </PrHover>
    </ReviewMenu>
  );
}

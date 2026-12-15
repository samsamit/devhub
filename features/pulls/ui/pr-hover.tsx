// The PR chip's hover card (T-69): hovering or focusing the chip (on a card, a row or the
// ticket page's header) opens a card with more of the PR. What dev-hub's poll keeps shows
// at once (number, title, state, author, branches, last update, check counts, why the chip
// has its colour); who reviewed and which checks fail are read on opening through
// pulls.pullRequest (cached 30 s on the server), with a loading line until they come.
// Everything from GitHub is plain text: no Markdown, no markup.

import { HoverCard, HoverCardContent, HoverCardTrigger, Spinner, cn } from "@dev-hub/core/ui";
import {
  createContext,
  useContext,
  useId,
  useState,
  type ReactElement,
  type SyntheticEvent,
} from "react";
import type { PrCheck, Reviewer } from "../detail-types.ts";
import { ago, statusOf, statusWhy, type PrView } from "../match.ts";
import { ChipIcon } from "./status-icon.tsx";
import { usePrDetail } from "./detail-data.ts";

const STATE_WORDS: Record<PrView["state"], string> = {
  open: "Open",
  draft: "Draft",
  merged: "Merged",
  closed: "Closed",
};

const REVIEWER_WORDS: Record<Reviewer["state"], string> = {
  approved: "approved",
  changesRequested: "changes requested",
  commented: "commented",
  dismissed: "dismissed",
  pending: "pending",
  requested: "review requested",
};

const REVIEWER_TONE: Partial<Record<Reviewer["state"], string>> = {
  approved: "text-status-success",
  changesRequested: "text-status-danger",
  requested: "text-status-warning",
};

/** The card's own events stay in it: its portal would hand them to the ticket's card. */
const stop = (e: SyntheticEvent) => e.stopPropagation();

/** Whether the chip's right-click menu is open: the card would cover it. */
export const ChipMenuOpen = createContext(false);

/**
 * Wraps a chip (a focusable element) with the PR's hover card; while open, the chip is
 * described by it, so a screen reader reads it on focus.
 */
export function PrHover({ pr, children }: { pr: PrView; children: ReactElement }) {
  const menu = useContext(ChipMenuOpen);
  const [wanted, setOpen] = useState(false);
  const open = wanted && !menu;
  const id = useId();
  return (
    <HoverCard
      open={open}
      onOpenChange={(next) => setOpen(next && !menu)}
      openDelay={300}
      closeDelay={150}
    >
      <HoverCardTrigger asChild aria-describedby={open ? id : undefined}>
        {children}
      </HoverCardTrigger>
      <HoverCardContent
        id={id}
        data-pr-card=""
        align="start"
        className="flex w-80 flex-col gap-2 text-xs"
        onClick={stop}
        onPointerDown={stop}
        onKeyDown={stop}
        onContextMenu={stop}
        onDoubleClick={stop}
      >
        <PrSummary pr={pr} />
      </HoverCardContent>
    </HoverCard>
  );
}

function PrSummary({ pr }: { pr: PrView }) {
  const status = statusOf(pr);
  const when =
    pr.state === "merged"
      ? `Merged ${ago(pr.mergedAt ?? pr.updatedAt, Date.now())}`
      : pr.state === "closed"
        ? `Closed ${ago(pr.closedAt ?? pr.updatedAt, Date.now())}`
        : `Updated ${ago(pr.updatedAt, Date.now())}`;
  return (
    <>
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="text-sm font-medium wrap-break-word">
          <span className="text-muted-foreground tabular-nums">{`#${pr.number}`}</span> {pr.title}
        </p>
        <p className="text-muted-foreground">
          {pr.author ? `${STATE_WORDS[pr.state]} · by ${pr.author}` : STATE_WORDS[pr.state]}
        </p>
      </div>
      {status && pr.checks && pr.review && (
        <p className="flex items-start gap-1.5 font-medium">
          <span className="mt-0.5">
            <ChipIcon mark={status} tone />
          </span>
          {statusWhy({ checks: pr.checks, review: pr.review })}
        </p>
      )}
      <p className="min-w-0 wrap-break-word text-muted-foreground">
        <span className="font-mono">{`${pr.baseBranch ?? "?"} ← ${pr.headBranch}`}</span>
        {` · ${when}`}
      </p>
      <Fetched pr={pr} />
    </>
  );
}

/** Counts of the checks as the poll kept them: `1 failing · 3 in all`. */
function cachedCounts(checks: NonNullable<PrView["checks"]>): string {
  if (checks.state === "none") return "No checks";
  const parts = [
    checks.failing > 0 && `${checks.failing} failing`,
    checks.running > 0 && `${checks.running} running`,
    checks.total > 0 ? `${checks.total} in all` : checks.state,
  ];
  return parts.filter(Boolean).join(" · ");
}

/** Counts per outcome from the read checks: `2 failing · 1 running · 1 passing · 1 skipped`. */
function readCounts(checks: PrCheck[]): string {
  if (checks.length === 0) return "No checks";
  const n = (...outcomes: PrCheck["outcome"][]) =>
    checks.filter((c) => outcomes.includes(c.outcome)).length;
  const parts: [number, string][] = [
    [n("failing"), "failing"],
    [n("running", "pending"), "running"],
    [n("passing"), "passing"],
    [n("skipped"), "skipped"],
  ];
  return parts
    .filter(([count]) => count > 0)
    .map(([count, word]) => `${count} ${word}`)
    .join(" · ");
}

/** What is read on opening: the checks by name and the reviewers. */
function Fetched({ pr }: { pr: PrView }) {
  const read = usePrDetail(pr.repo, pr.number);
  const detail = read.state === "ready" ? read.value : null;
  const failing = detail?.checks.filter((c) => c.outcome === "failing") ?? [];
  const counts = detail ? readCounts(detail.checks) : pr.checks ? cachedCounts(pr.checks) : null;
  return (
    <>
      {counts && (
        <Section label="Checks">
          <p>{counts}</p>
          {failing.length > 0 && (
            <p className="wrap-break-word text-status-danger">
              {`Failing: ${failing.map((c) => c.name).join(", ")}`}
            </p>
          )}
        </Section>
      )}
      <Section label="Reviewers">
        {read.state === "loading" && (
          <p className="flex items-center gap-1.5 text-muted-foreground">
            <Spinner className="size-3" aria-hidden role={undefined} />
            Reading reviewers and checks…
          </p>
        )}
        {read.state === "error" && <ReadError message={read.message} />}
        {read.state === "ready" && read.error && <ReadError message={read.error} />}
        {detail && detail.pr.reviewers.length === 0 && (
          <p className="text-muted-foreground">No reviewers yet</p>
        )}
        {detail && detail.pr.reviewers.length > 0 && (
          <ul className="flex flex-col gap-0.5">
            {detail.pr.reviewers.map((r) => (
              <li
                key={`${r.team ? "team" : "user"}:${r.name}`}
                data-reviewer=""
                className="flex min-w-0 items-baseline justify-between gap-2"
              >
                <span className="min-w-0 truncate">{r.team ? `${r.name} (team)` : r.name}</span>
                <span className={cn("shrink-0", REVIEWER_TONE[r.state] ?? "text-muted-foreground")}>
                  {REVIEWER_WORDS[r.state] +
                    (r.asked && r.state !== "requested" ? ", asked again" : "")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}

/** A failed read: what went wrong, and that opening the card again reads again. */
function ReadError({ message }: { message: string }) {
  return (
    <p className="text-status-danger">
      {message} <span className="text-muted-foreground">Open this card again to retry.</span>
    </p>
  );
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section aria-label={label} className="flex flex-col gap-0.5 border-t pt-2">
      <h3 className="font-medium text-muted-foreground">{label}</h3>
      {children}
    </section>
  );
}

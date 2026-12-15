// What a PR shows (pr-state.md 5.2, 5.3): a mark (one glyph in the state's tone, with a dot
// when checks fail or run) plus one line. Badges on sessions' outlets (a ticket's page has its
// Pull request tab, tab.tsx); nothing
// for an item no PR matches, and nothing while GitHub can't be read (the project's part
// says why). Details open in GitHub, in a new tab.

import { cn } from "@dev-hub/core/ui";
import {
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
} from "lucide-react";
import { line, type PrView } from "../match.ts";
import { useMatch, usePr, usePullsLoad } from "./data.ts";

const LOOK = {
  open: { Icon: GitPullRequestIcon, tone: "text-status-success" },
  draft: { Icon: GitPullRequestDraftIcon, tone: "text-status-neutral" },
  merged: { Icon: GitMergeIcon, tone: "text-status-info" },
  closed: { Icon: GitPullRequestClosedIcon, tone: "text-status-danger" },
} as const;

/** The glyph, in the state's tone, with a dot for failing (danger) or running (warning) checks. */
export function PrGlyph({ pr }: { pr: PrView }) {
  const { Icon, tone } = LOOK[pr.state];
  const open = pr.state === "open" || pr.state === "draft";
  const dot =
    open && pr.checks?.state === "failing"
      ? "bg-status-danger"
      : open && pr.checks?.state === "running"
        ? "bg-status-warning"
        : null;
  return (
    <span className={cn("relative inline-flex shrink-0", tone)}>
      <Icon className="size-3.5" aria-hidden />
      {dot && (
        <span
          className={cn(
            "absolute -top-0.5 -right-0.5 size-1.5 rounded-full ring-1 ring-background",
            dot,
          )}
          aria-hidden
        />
      )}
    </span>
  );
}

/** The line, with "+2 more" when the item has more PRs. */
export const lineOf = (pr: PrView, more: number) =>
  line(pr, Date.now()) + (more > 0 ? ` · +${more} more` : "");

/** The first of an item's PRs (5.1's order) and how many more there are. */
export function useFirst(on: "ticket" | "session", id: string) {
  usePullsLoad();
  const match = useMatch(on, id);
  const pr = usePr(match?.repo, match?.prs[0]);
  return pr ? { pr, more: match!.prs.length - 1, projectId: match!.projectId } : null;
}

/**
 * On a session (`badges { on: "session" }`): in the sidebar's row (passive) the mark with the
 * line as its tooltip; in the session header the mark and `#2731` as a link.
 */
export function SessionPrBadge({ id, passive }: { id: string; passive: boolean }) {
  const first = useFirst("session", id);
  if (!first) return null;
  const text = lineOf(first.pr, first.more);
  if (passive) {
    return (
      <span
        role="img"
        aria-label={`Pull request ${text}`}
        title={text}
        className="flex shrink-0 items-center px-0.5"
      >
        <PrGlyph pr={first.pr} />
      </span>
    );
  }
  return <PrLink pr={first.pr} text={text} label={`#${first.pr.number}`} />;
}

function PrLink({ pr, text, label }: { pr: PrView; text: string; label: string }) {
  return (
    <a
      href={pr.url}
      target="_blank"
      rel="noreferrer noopener"
      title={`${text}\n${pr.title}`}
      aria-label={`Open pull request ${text} on GitHub`}
      className="flex min-w-0 shrink-0 items-center gap-1 rounded-sm text-xs text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
    >
      <PrGlyph pr={pr} />
      <span>{label}</span>
    </a>
  );
}

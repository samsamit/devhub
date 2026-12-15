// One PR as a card in a list (T-48): a project's PRs without a ticket and the full "Needs you
// · PRs" list. It shows the situation at a glance: the number and title with the key it names,
// then badges for who must act, its state, checks and review, each in its tone, then who
// opened it, head → base and the last update. The whole card opens the PR (or its ticket);
// actions sit beside it, outside the button.

import { Badge, Button, RowMenus, cn } from "@dev-hub/core/ui";
import { GitPullRequestIcon } from "lucide-react";
import { useRef, type ReactNode } from "react";
import {
  ATTENTION_LABELS,
  ago,
  checksWords,
  line,
  REVIEW_WORDS,
  type Attention,
  type PrView,
} from "../match.ts";

import { reviewActions } from "./review.tsx";

/** Each state's words and tone (the PR view's header uses them too). */
export const STATE_WORDS: Record<PrView["state"], { label: string; tone: string; icon: string }> = {
  open: {
    label: "Open",
    tone: "bg-status-success-soft text-status-success",
    icon: "text-status-success",
  },
  draft: {
    label: "Draft",
    tone: "bg-status-neutral-soft text-status-neutral",
    icon: "text-status-neutral",
  },
  merged: {
    label: "Merged",
    tone: "bg-status-info-soft text-status-info",
    icon: "text-status-info",
  },
  closed: {
    label: "Closed",
    tone: "bg-status-danger-soft text-status-danger",
    icon: "text-status-danger",
  },
};

/** Each value's tone: the label's soft background and text, and the icon's colour. */
export const ATTENTION_LOOK: Record<Exclude<Attention, "none">, { badge: string; icon: string }> = {
  reviewRequested: {
    badge: "bg-status-waiting-soft text-status-waiting",
    icon: "text-status-waiting",
  },
  changesRequested: {
    badge: "bg-status-danger-soft text-status-danger",
    icon: "text-status-danger",
  },
  checksFailing: { badge: "bg-status-danger-soft text-status-danger", icon: "text-status-danger" },
  readyToMerge: {
    badge: "bg-status-success-soft text-status-success",
    icon: "text-status-success",
  },
};

/** Who must act, as a label in its tone; nothing for none. */
export function AttentionLabel({ attention }: { attention: Attention }) {
  if (attention === "none") return null;
  return (
    <Badge
      variant="outline"
      className={cn("border-transparent px-1.5", ATTENTION_LOOK[attention].badge)}
    >
      {ATTENTION_LABELS[attention]}
    </Badge>
  );
}

const CHECKS_TONE = {
  passing: "bg-status-success-soft text-status-success",
  failing: "bg-status-danger-soft text-status-danger",
  running: "bg-status-warning-soft text-status-warning",
  none: "",
} as const;

const REVIEW_TONE = {
  approved: "bg-status-success-soft text-status-success",
  changesRequested: "bg-status-danger-soft text-status-danger",
  reviewRequested: "bg-status-waiting-soft text-status-waiting",
} as const;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Key-shaped words that are no key: encodings and branch prefixes (fix-123). */
const NOT_KEYS = new Set(["utf", "iso", "fix", "feat", "chore", "bump", "release", "hotfix"]);

/**
 * The keys a PR's title or branch names, upper case, title first: the matcher's key shape,
 * leaving out version numbers (lodash-4.17.21, node-24.x) and the words in NOT_KEYS.
 */
export function namedKeys(pr: Pick<PrView, "title" | "headBranch">): string[] {
  const keys = [pr.title, pr.headBranch].flatMap((text) =>
    [...text.matchAll(/(?<![A-Za-z0-9.])([A-Za-z][A-Za-z0-9]*)-(\d+)(?![A-Za-z0-9]|\.[0-9x])/g)]
      .filter((m) => !NOT_KEYS.has(m[1]!.toLowerCase()))
      .map((m) => `${m[1]}-${m[2]}`.toUpperCase()),
  );
  return [...new Set(keys)];
}

function Tone({ tone, children }: { tone: string; children: ReactNode }) {
  return (
    <Badge variant="outline" className={cn("border-transparent px-1.5", tone)}>
      {children}
    </Badge>
  );
}

/** The badges: who must act, state, checks, review; a value who must act already says is left out. */
function Badges({ pr, attention }: { pr: PrView; attention: boolean }) {
  // Who must act already says it, as a badge here or as the list's group heading.
  const said = pr.attention;
  const ready = said === "readyToMerge";
  const checks = pr.checks && pr.checks.state !== "none" ? pr.checks : null;
  const review = pr.review && pr.review !== "none" ? pr.review : null;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1">
      {attention && <AttentionLabel attention={pr.attention} />}
      <Tone tone={STATE_WORDS[pr.state].tone}>{STATE_WORDS[pr.state].label}</Tone>
      {checks &&
        !(said === "checksFailing" && checks.state === "failing") &&
        !(ready && checks.state === "passing") && (
          <Tone tone={CHECKS_TONE[checks.state]}>{cap(checksWords(checks))}</Tone>
        )}
      {review && said !== review && !(ready && review === "approved") && (
        <Tone tone={REVIEW_TONE[review]}>{cap(REVIEW_WORDS[review])}</Tone>
      )}
    </span>
  );
}

const exact = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** Joins the parts that are there with " · ". */
function Dotted({ parts }: { parts: ReactNode[] }) {
  const shown = parts.filter(Boolean);
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5 text-xs text-muted-foreground">
      {/* Each separator ends the part before it, so a wrapped line never starts with one. */}
      {shown.map((part, i) => (
        <span key={i} className="flex min-w-0 items-center gap-1">
          {part}
          {i < shown.length - 1 && <span aria-hidden>·</span>}
        </span>
      ))}
    </span>
  );
}

const branch = (name: string) => (
  <code className="max-w-48 min-w-0 truncate rounded bg-muted px-1 font-mono" title={name}>
    {name}
  </code>
);

export function PrCard(props: {
  pr: PrView;
  onOpen: () => void;
  /** Where it shows, first on the meta line (the ticket's key or "No ticket", the project). */
  place?: ReactNode[];
  /** Shows the key the PR names; off where a ticket shows it. Default on. */
  namesKey?: boolean;
  /** Shows who must act; off where the list's group says it. Default on. */
  attention?: boolean;
  /** Buttons beside the card. */
  actions?: ReactNode;
  /** The project it is listed for: a session started from its menu runs there. */
  projectId: string;
  /** Lines added to the hover text. */
  hover?: string[];
}) {
  const {
    pr,
    onOpen,
    place = [],
    namesKey = true,
    attention = true,
    actions,
    projectId,
    hover = [],
  } = props;
  const card = useRef<HTMLButtonElement>(null);
  const key = namesKey ? namedKeys(pr)[0] : undefined;
  const title = [
    `#${pr.number} ${pr.title}`,
    `${pr.author ? `${pr.author} · ` : ""}${pr.headBranch}${pr.baseBranch ? ` → ${pr.baseBranch}` : ""}`,
    line(pr, Date.now()),
    ...hover,
  ].join("\n");
  return (
    <RowMenus
      label={`#${pr.number}`}
      actions={() => reviewActions({ repo: pr.repo, number: pr.number, projectId }, card.current)}
      className="items-start gap-2 py-1.5 [&>[data-row-more]]:mt-1.5"
    >
      <Button
        ref={card}
        variant="ghost"
        title={title}
        onClick={onOpen}
        className="h-auto min-w-0 flex-1 items-start justify-start gap-2.5 px-2 py-1.5 text-start font-normal whitespace-normal"
      >
        <GitPullRequestIcon className={cn("mt-0.5", STATE_WORDS[pr.state].icon)} />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate">
              <span className="text-muted-foreground tabular-nums">#{pr.number}</span> {pr.title}
            </span>
            {key && (
              <Badge
                variant="outline"
                className="font-mono"
                title={`Names ${key}; no ticket of this project shows this pull request`}
              >
                {key}
              </Badge>
            )}
          </span>
          <Badges pr={pr} attention={attention} />
          <Dotted
            parts={[
              ...place,
              pr.author && (
                <span
                  className="max-w-40 truncate font-medium text-foreground"
                  title={`Opened by ${pr.author}`}
                >
                  {pr.author}
                </span>
              ),
              <span className="flex min-w-0 items-center gap-1">
                {branch(pr.headBranch)}
                {pr.baseBranch && (
                  <>
                    <span aria-hidden>→</span>
                    <span className="sr-only">into</span>
                    {branch(pr.baseBranch)}
                  </>
                )}
              </span>,
              <time dateTime={pr.updatedAt} title={exact(pr.updatedAt)}>
                updated {ago(pr.updatedAt, Date.now())}
              </time>,
            ]}
          />
        </span>
      </Button>
      {actions && <span className="flex shrink-0 items-center gap-1 pt-1">{actions}</span>}
    </RowMenus>
  );
}

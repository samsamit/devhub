// Matching and what a PR shows (pr-state.md 5). Fixed rules, no language: a ticket's key in a
// PR's head branch or title, any case, touching no letter or digit; a session's branch equal
// to the PR's head branch, the head in the same repo, never the repo's default branch. Pure,
// so the browser shows the same line the verbs give.

/** What a PR shows (5.2), as verbs and events carry it. */
export type PrView = {
  repo: string;
  number: number;
  title: string;
  url: string;
  state: "open" | "draft" | "merged" | "closed";
  headBranch: string;
  /** The branch it merges into; null until the poll reads it again (T-48). */
  baseBranch: string | null;
  /** Who opened it, by login; null for a deleted account or one not read yet. */
  author: string | null;
  updatedAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  /** Null until dev-hub has read them (only matched PRs are read). */
  checks: {
    state: "passing" | "failing" | "running" | "none";
    failing: number;
    running: number;
    total: number;
  } | null;
  review: "approved" | "changesRequested" | "reviewRequested" | "none" | null;
  /** Who must act, relative to gh's account (pr-attention.md 1). */
  attention: Attention;
};

/** pr-attention.md 1's values, most urgent first. */
export const ATTENTIONS = [
  "reviewRequested",
  "changesRequested",
  "checksFailing",
  "readyToMerge",
  "none",
] as const;
export type Attention = (typeof ATTENTIONS)[number];

/** The words a person reads for each value. */
export const ATTENTION_LABELS: Record<Exclude<Attention, "none">, string> = {
  reviewRequested: "Review requested",
  changesRequested: "Changes requested",
  checksFailing: "Checks failing",
  readyToMerge: "Ready to merge",
};

/**
 * Who must act on a PR (pr-attention.md 1): `mine` is the viewer's PR, `asked` a review asked
 * of the viewer or a team they're in. Only an open or draft PR needs anyone.
 */
export function attentionOf(pr: {
  state: PrView["state"];
  mine: boolean;
  asked: boolean;
  checks: "passing" | "failing" | "running" | "none" | null;
  review: PrView["review"];
}): Attention {
  if (pr.state !== "open" && pr.state !== "draft") return "none";
  if (pr.asked && pr.state === "open") return "reviewRequested";
  if (!pr.mine) return "none";
  if (pr.review === "changesRequested") return "changesRequested";
  if (pr.checks === "failing") return "checksFailing";
  if (
    pr.state === "open" &&
    pr.review === "approved" &&
    (pr.checks === "passing" || pr.checks === "none")
  )
    return "readyToMerge";
  return "none";
}

/**
 * A live PR's checks and review in one word (T-69): failing (a check failing, or changes
 * requested), waiting (checks running, or no approval yet), ok (checks passing or none, and
 * approved: one approval is enough, as `review` reads it). Null for a merged or closed PR, and
 * for one dev-hub hasn't read yet.
 */
export function statusOf(pr: Pick<PrView, "state" | "checks" | "review">): PrStatus | null {
  if (pr.state !== "open" && pr.state !== "draft") return null;
  if (!pr.checks || !pr.review) return null;
  if (pr.checks.state === "failing" || pr.review === "changesRequested") return "failing";
  if (pr.checks.state === "running" || pr.review !== "approved") return "waiting";
  return "ok";
}
export type PrStatus = "failing" | "waiting" | "ok";

/** Why a PR has its status: `Checks: 1 failing · Review: changes requested`. */
export function statusWhy(pr: {
  checks: NonNullable<PrView["checks"]>;
  review: NonNullable<PrView["review"]>;
}): string {
  const { state, failing, running } = pr.checks;
  const checks =
    state === "failing"
      ? failing > 0
        ? `${failing} failing`
        : "failing"
      : state === "running"
        ? running > 0
          ? `${running} running`
          : "running"
        : state;
  const review = {
    approved: "approved",
    changesRequested: "changes requested",
    reviewRequested: "requested, not approved yet",
    none: "not approved yet",
  }[pr.review];
  return `Checks: ${checks} · Review: ${review}`;
}

/** The most urgent of several values; none for none. */
export const mostUrgent = (values: Iterable<Attention>): Attention =>
  [...values].reduce<Attention>(
    (a, b) => (ATTENTIONS.indexOf(b) < ATTENTIONS.indexOf(a) ? b : a),
    "none",
  );

/** How pulls.startSession's refusal starts when only the PR's code failed (the dialog reads it). */
export const CODE_FAILED = "The pull request's code couldn't be checked out";

/** On a session started on a PR (pulls.startSession): the head commit then, and when. */
export type Review = { commit: string; startedAt: string };

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether a ticket's key names this PR: in its head branch or title, touching no letter or digit. */
export function keyMatches(key: string, pr: { head: string; title: string }): boolean {
  if (!key.trim()) return false;
  const rule = new RegExp(`(?<![A-Za-z0-9])${escape(key)}(?![A-Za-z0-9])`, "i");
  return rule.test(pr.head) || rule.test(pr.title);
}

/** The key-shaped words of a branch or title, lower case: how the index finds candidates fast. */
export function keyWords(text: string): string[] {
  return [...text.matchAll(/(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]*-\d+)(?![A-Za-z0-9])/g)].map((m) =>
    m[1]!.toLowerCase(),
  );
}

/** Whether a key has the shape keyWords finds; other keys are matched by a full scan. */
export const wordShaped = (key: string) => /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(key);

/** Whether a session on `branch` shows this PR. */
export function branchMatches(
  branch: string | null | undefined,
  defaultBranch: string | null,
  pr: { head: string; cross: boolean },
): boolean {
  return !!branch && branch !== defaultBranch && !pr.cross && pr.head === branch;
}

const RANK = { open: 0, draft: 1, merged: 2, closed: 3 } as const;

/** 5.1's order: open (ready before draft), then merged, then closed; newest first in each. */
export function byShownOrder(a: PrView, b: PrView): number {
  return RANK[a.state] - RANK[b.state] || b.updatedAt.localeCompare(a.updatedAt);
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "3 hours ago", for the merged and closed lines. */
export function ago(iso: string, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${plural(Math.floor(s / 60), "minute")} ago`;
  if (s < 86_400) return `${plural(Math.floor(s / 3600), "hour")} ago`;
  return `${plural(Math.floor(s / 86_400), "day")} ago`;
}

export const REVIEW_WORDS = {
  approved: "approved",
  changesRequested: "changes requested",
  reviewRequested: "review requested",
} as const;

/** The checks part of the line: "checks failing (1 of 3)"; empty for none or unread. */
export function checksWords(checks: PrView["checks"]): string {
  if (!checks || checks.state === "none") return "";
  const count = (n: number) => (checks.total > 0 ? ` (${n} of ${checks.total})` : "");
  if (checks.state === "failing") return `checks failing${count(checks.failing)}`;
  if (checks.state === "running") return `checks running${count(checks.running)}`;
  return "checks passing";
}

/** The one line (5.2): `#2731 · open · checks failing (1 of 3) · changes requested`. */
export function line(pr: PrView, now: number): string {
  if (pr.state === "merged")
    return `#${pr.number} · merged ${ago(pr.mergedAt ?? pr.updatedAt, now)}`;
  if (pr.state === "closed")
    return `#${pr.number} · closed ${ago(pr.closedAt ?? pr.updatedAt, now)}`;
  const parts = [`#${pr.number}`, pr.state, checksWords(pr.checks)];
  if (pr.review && pr.review !== "none") parts.push(REVIEW_WORDS[pr.review]);
  return parts.filter(Boolean).join(" · ");
}

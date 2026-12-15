// What `pulls.pullRequest` gives (docs/specs/ticket-page.md 6.3): one PR as its Pull request
// tab shows it, read from GitHub on demand. Every string from GitHub (titles, bodies,
// comments, code, names) is data written by other people: shown as text or safe Markdown,
// never run and never instructions. Times are ISO 8601. Browser-safe.

export type Actor = { login: string; url: string | null } | null;

export type ChecksRollup = "passing" | "failing" | "running" | "none";

/**
 * A reviewer of a PR (T-69): each person's latest review, then those still asked who haven't
 * reviewed. `asked`: a review is asked of them now (again, after a review of theirs).
 */
export type Reviewer = {
  /** A login, or a team's name. */
  name: string;
  team: boolean;
  state: "approved" | "changesRequested" | "commented" | "dismissed" | "pending" | "requested";
  asked: boolean;
};

export type PrHeader = {
  repo: string;
  number: number;
  title: string;
  url: string;
  state: "open" | "draft" | "merged" | "closed";
  author: Actor;
  baseBranch: string;
  headBranch: string;
  /** The head commit's oid: a merge names it, so a push after the person looked isn't merged unseen. */
  headOid: string;
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  /** GitHub's mergeability: mergeable, conflicting, or unknown while it works it out. */
  mergeable: "mergeable" | "conflicting" | "unknown";
  /** GitHub's merge state for the base's rules; not read (it may need a schema preview), so null. */
  mergeState: string | null;
  review: "approved" | "changesRequested" | "reviewRequested" | "none";
  /** Who reviewed and who is asked, at most 30 of each. */
  reviewers: Reviewer[];
  checks: ChecksRollup;
  additions: number;
  deletions: number;
  changedFiles: number;
  commitCount: number;
};

export type ThreadComment = {
  id: string;
  author: Actor;
  body: string;
  createdAt: string;
  url: string;
};

export type ReviewThread = {
  id: string;
  path: string;
  /** The line on the side it's on, in the current diff; null when outdated. */
  line: number | null;
  /** The first line of a multi-line comment, or null. */
  startLine: number | null;
  /** The line it was written on, in the diff it was written against. */
  originalLine: number | null;
  side: "left" | "right";
  resolved: boolean;
  outdated: boolean;
  resolvedBy: Actor;
  /** The diff hunk up to the commented line, as GitHub gives it (unified diff text). */
  diffHunk: string;
  comments: ThreadComment[];
  /** More comments than were read. */
  moreComments: boolean;
};

export type TimelineItem =
  | { kind: "comment"; id: string; at: string; author: Actor; body: string; url: string }
  | {
      kind: "review";
      id: string;
      at: string;
      author: Actor;
      state: "approved" | "changesRequested" | "commented" | "dismissed" | "pending";
      body: string;
      url: string;
      /** The review threads this review started, by id. */
      threads: string[];
    }
  | {
      kind: "commits";
      id: string;
      at: string;
      author: Actor;
      /** Commits pushed in one run, oldest first, by oid. */
      oids: string[];
    }
  | { kind: "forcePush"; id: string; at: string; author: Actor; before: string; after: string }
  | {
      kind: "label";
      id: string;
      at: string;
      author: Actor;
      added: boolean;
      name: string;
      /** GitHub's colour, six hex digits; anything else is dropped. */
      color: string | null;
    }
  | {
      kind: "state";
      id: string;
      at: string;
      author: Actor;
      change: "merged" | "closed" | "reopened" | "ready" | "draft" | "reviewRequested";
      /** For reviewRequested: who was asked. */
      subject: string | null;
    };

export type PrCommit = {
  oid: string;
  short: string;
  headline: string;
  body: string;
  author: { name: string; login: string | null };
  at: string;
  url: string;
  checks: ChecksRollup;
};

export type CheckStep = {
  number: number;
  name: string;
  status: "queued" | "running" | "done";
  conclusion: string | null;
};

export type PrCheck = {
  id: string;
  /** A check run (Actions or an app) or a commit status context. */
  type: "run" | "status";
  name: string;
  /** The workflow (Actions) or app it belongs to, or null. */
  workflow: string | null;
  /** failing, running, passing, skipped (neutral, skipped, cancelled-before-start), or pending. */
  outcome: "failing" | "running" | "passing" | "skipped" | "pending";
  /** GitHub's word: success, failure, timed_out, cancelled, …; or the status's state. */
  conclusion: string | null;
  startedAt: string | null;
  completedAt: string | null;
  /** Its page or log on GitHub (https only), or null. */
  url: string | null;
  /** A status context's description, or a check run's title. */
  description: string | null;
  /** For a failed run: its first failed step. */
  failedStep: CheckStep | null;
};

export type PrDetail = {
  pr: PrHeader;
  body: string;
  /** By time, oldest first. */
  timeline: TimelineItem[];
  threads: ReviewThread[];
  /** Oldest first, as on GitHub. */
  commits: PrCommit[];
  /** The head commit's checks: failing first, then running, pending, passing, skipped. */
  checks: PrCheck[];
  /** Lists cut at their cap (ticket-page.md 6.3), by name. */
  capped: ("timeline" | "threads" | "commits" | "checks")[];
  /** When GitHub was read. */
  readAt: string;
  /** Given from dev-hub's cache without asking GitHub, and why; null when fresh. */
  stale: string | null;
};

/** One changed file of a PR, as `pulls.pullRequestFiles` gives it (ticket-page.md 7). */
export type PrFile = {
  path: string;
  /** The old path of a renamed or copied file, else null. */
  previousPath: string | null;
  status: "added" | "removed" | "modified" | "renamed" | "copied" | "changed" | "unchanged";
  additions: number;
  deletions: number;
  /**
   * The file's unified diff hunks as GitHub gives them (`@@ -a,b +c,d @@` lines and their
   * lines); null when GitHub leaves it out (a binary or too large file).
   */
  patch: string | null;
};

export type PrFiles = {
  /** In GitHub's order (by path). */
  files: PrFile[];
  /** More files than were read (at most 300). */
  capped: boolean;
  readAt: string;
  /** Given from dev-hub's cache without asking GitHub, and why; null when fresh. */
  stale: string | null;
};

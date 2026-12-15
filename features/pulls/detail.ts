// One PR as its Pull request tab shows it (ticket-page.md 6.1, 6.3): one read-only GraphQL
// query through the person's own gh, and the pure mapping from GitHub's answer to PrDetail.
// Not polled: pulls.pullRequest reads it on demand. Every string from GitHub is data written
// by other people; it passes through as text (rendering it safely is the UI's job), and only
// https links are kept.

import { graphql, type Budget, type Runner } from "./gh.ts";
import type {
  Actor,
  CheckStep,
  ChecksRollup,
  PrCheck,
  PrCommit,
  PrDetail,
  PrHeader,
  Reviewer,
  ReviewThread,
  TimelineItem,
} from "./detail-types.ts";
import { reviewOf, rollupOf } from "./queries.ts";

const ACTOR = "{ login url }";
const TIMELINE_TYPES = [
  "ISSUE_COMMENT",
  "PULL_REQUEST_REVIEW",
  "PULL_REQUEST_COMMIT",
  "HEAD_REF_FORCE_PUSHED_EVENT",
  "LABELED_EVENT",
  "UNLABELED_EVENT",
  "MERGED_EVENT",
  "CLOSED_EVENT",
  "REOPENED_EVENT",
  "READY_FOR_REVIEW_EVENT",
  "CONVERT_TO_DRAFT_EVENT",
  "REVIEW_REQUESTED_EVENT",
];
const EVENT = `id createdAt actor ${ACTOR}`;
const REVIEWER =
  "__typename ... on User { login } ... on Bot { login } ... on Mannequin { login } ... on Team { name }";

/** The one query of a detail read: about 2 to 6 points (pr-state.md 2.3). Exported for tests. */
export const DETAIL_QUERY = `query PullsDetail($owner: String!, $name: String!, $number: Int!) {
  rateLimit { cost remaining resetAt }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      title url state isDraft body createdAt updatedAt mergedAt closedAt
      author ${ACTOR} baseRefName headRefName headRefOid
      mergeable reviewDecision
      reviewRequests(first: 30) { totalCount nodes { requestedReviewer { ${REVIEWER} } } }
      latestOpinionatedReviews(first: 30) { nodes { state author { login } } }
      latestReviews(first: 30) { nodes { state author { login } } }
      additions deletions changedFiles
      timelineItems(last: 100, itemTypes: [${TIMELINE_TYPES.join(", ")}]) {
        pageInfo { hasPreviousPage }
        nodes {
          __typename
          ... on IssueComment { id createdAt author ${ACTOR} body url }
          ... on PullRequestReview { id createdAt submittedAt author ${ACTOR} state body url }
          ... on PullRequestCommit { id commit { oid committedDate author { name user { login url } } } }
          ... on HeadRefForcePushedEvent { ${EVENT} beforeCommit { oid } afterCommit { oid } }
          ... on LabeledEvent { ${EVENT} label { name color } }
          ... on UnlabeledEvent { ${EVENT} label { name color } }
          ... on MergedEvent { ${EVENT} }
          ... on ClosedEvent { ${EVENT} }
          ... on ReopenedEvent { ${EVENT} }
          ... on ReadyForReviewEvent { ${EVENT} }
          ... on ConvertToDraftEvent { ${EVENT} }
          ... on ReviewRequestedEvent { ${EVENT} requestedReviewer { __typename ... on User { login } ... on Bot { login } ... on Mannequin { login } ... on Team { name } } }
        }
      }
      reviewThreads(first: 100) {
        pageInfo { hasNextPage }
        nodes {
          id path line startLine originalLine diffSide isResolved isOutdated resolvedBy ${ACTOR}
          comments(first: 30) {
            totalCount
            nodes { id createdAt author ${ACTOR} body url diffHunk pullRequestReview { id } }
          }
        }
      }
      commits(last: 100) {
        totalCount
        nodes { commit { oid abbreviatedOid messageHeadline messageBody committedDate url author { name user { login } } statusCheckRollup { state } } }
      }
      statusCheckRollup {
        state
        contexts(first: 100) {
          pageInfo { hasNextPage }
          nodes {
            __typename
            ... on CheckRun { id name status conclusion startedAt completedAt detailsUrl title checkSuite { app { name } workflowRun { workflow { name } } } steps(first: 30) { nodes { number name status conclusion } } }
            ... on StatusContext { id context state description targetUrl createdAt }
          }
        }
      }
    }
  }
}`;

// --- GitHub's answer, as far as the query asks ---

type RawReviewer = { __typename: string; login?: string; name?: string };

type RawActor = { login: string; url?: string | null } | null;
type Typed<T extends string, F> = { __typename: T } & F;
type RawEvent = { id: string; createdAt: string; actor: RawActor };
type RawLabel = RawEvent & { label: { name: string; color: string } };

export type RawTimelineNode =
  | Typed<
      "IssueComment",
      { id: string; createdAt: string; author: RawActor; body: string; url: string }
    >
  | Typed<
      "PullRequestReview",
      {
        id: string;
        createdAt: string;
        submittedAt: string | null;
        author: RawActor;
        state: string;
        body: string;
        url: string;
      }
    >
  | Typed<
      "PullRequestCommit",
      {
        id: string;
        commit: {
          oid: string;
          committedDate: string;
          author: { name: string | null; user: RawActor } | null;
        };
      }
    >
  | Typed<
      "HeadRefForcePushedEvent",
      RawEvent & { beforeCommit: { oid: string } | null; afterCommit: { oid: string } | null }
    >
  | Typed<"LabeledEvent" | "UnlabeledEvent", RawLabel>
  | Typed<
      | "MergedEvent"
      | "ClosedEvent"
      | "ReopenedEvent"
      | "ReadyForReviewEvent"
      | "ConvertToDraftEvent",
      RawEvent
    >
  | Typed<
      "ReviewRequestedEvent",
      RawEvent & { requestedReviewer: { __typename: string; login?: string; name?: string } | null }
    >;

type RawComment = {
  id: string;
  createdAt: string;
  author: RawActor;
  body: string;
  url: string;
  diffHunk: string;
  pullRequestReview: { id: string } | null;
};

type RawThread = {
  id: string;
  path: string;
  line: number | null;
  startLine: number | null;
  originalLine: number | null;
  diffSide: "LEFT" | "RIGHT";
  isResolved: boolean;
  isOutdated: boolean;
  resolvedBy: RawActor;
  comments: { totalCount: number; nodes: (RawComment | null)[] };
};

type RawCommit = {
  oid: string;
  abbreviatedOid: string;
  messageHeadline: string;
  messageBody: string;
  committedDate: string;
  url: string;
  author: { name: string | null; user: { login: string } | null } | null;
  statusCheckRollup: { state: string } | null;
};

type RawStep = { number: number; name: string; status: string; conclusion: string | null };

export type RawContext =
  | Typed<
      "CheckRun",
      {
        id: string;
        name: string;
        status: string;
        conclusion: string | null;
        startedAt: string | null;
        completedAt: string | null;
        detailsUrl: string | null;
        title: string | null;
        checkSuite: {
          app: { name: string } | null;
          workflowRun: { workflow: { name: string } | null } | null;
        } | null;
        steps: { nodes: (RawStep | null)[] } | null;
      }
    >
  | Typed<
      "StatusContext",
      {
        id: string;
        context: string;
        state: string;
        description: string | null;
        targetUrl: string | null;
        createdAt: string;
      }
    >;

export type RawDetailPr = {
  title: string;
  url: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  body: string;
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  author: RawActor;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  mergeable: string;
  reviewDecision: string | null;
  reviewRequests: {
    totalCount: number;
    nodes?: ({ requestedReviewer: RawReviewer | null } | null)[] | null;
  } | null;
  latestOpinionatedReviews: {
    nodes: ({ state: string; author?: { login: string } | null } | null)[];
  } | null;
  latestReviews?: { nodes: ({ state: string; author: { login: string } | null } | null)[] } | null;
  additions: number;
  deletions: number;
  changedFiles: number;
  /** The latest 100: recent activity is what the tab is for. */
  timelineItems: { pageInfo: { hasPreviousPage: boolean }; nodes: (RawTimelineNode | null)[] };
  reviewThreads: { pageInfo: { hasNextPage: boolean }; nodes: (RawThread | null)[] };
  commits: { totalCount: number; nodes: ({ commit: RawCommit } | null)[] };
  statusCheckRollup: {
    state: string;
    contexts: { pageInfo: { hasNextPage: boolean }; nodes: (RawContext | null)[] };
  } | null;
};

type DetailData = {
  rateLimit?: { cost: number; remaining: number; resetAt: string };
  repository: { pullRequest: RawDetailPr | null } | null;
};

// --- Mapping ---

/** A link from GitHub, kept only when it is https; anything else (javascript:, http:) is null. */
export function safeUrl(url: string | null | undefined): string | null {
  return typeof url === "string" && /^https:\/\//i.test(url) ? url : null;
}

const actorOf = (raw: RawActor | undefined): Actor =>
  raw ? { login: raw.login, url: safeUrl(raw.url) } : null;

const lower = (s: string | null | undefined) => (s ? s.toLowerCase() : null);

const FAILED = new Set(["FAILURE", "TIMED_OUT", "STARTUP_FAILURE", "ACTION_REQUIRED", "CANCELLED"]);

function stepOf(raw: RawStep): CheckStep {
  return {
    number: raw.number,
    name: raw.name,
    status:
      raw.status === "COMPLETED" ? "done" : raw.status === "IN_PROGRESS" ? "running" : "queued",
    conclusion: lower(raw.conclusion),
  };
}

function checkOf(raw: RawContext): PrCheck {
  if (raw.__typename === "StatusContext") {
    return {
      id: raw.id,
      type: "status",
      name: raw.context,
      workflow: null,
      outcome:
        raw.state === "SUCCESS"
          ? "passing"
          : raw.state === "FAILURE" || raw.state === "ERROR"
            ? "failing"
            : raw.state === "PENDING"
              ? "running"
              : "pending",
      conclusion: lower(raw.state),
      startedAt: raw.createdAt,
      completedAt: null,
      url: safeUrl(raw.targetUrl),
      description: raw.description,
      failedStep: null,
    };
  }
  let outcome: PrCheck["outcome"];
  if (raw.status !== "COMPLETED") outcome = raw.status === "IN_PROGRESS" ? "running" : "pending";
  else if (raw.conclusion === "SUCCESS") outcome = "passing";
  // Cancelled before it started counts as skipped, as GitHub greys it out.
  else if (raw.conclusion === "CANCELLED" && !raw.startedAt) outcome = "skipped";
  else if (FAILED.has(raw.conclusion ?? "")) outcome = "failing";
  else outcome = "skipped"; // NEUTRAL, SKIPPED, STALE
  const steps = (raw.steps?.nodes ?? []).filter((s): s is RawStep => !!s);
  const failed = outcome === "failing" ? steps.find((s) => FAILED.has(s.conclusion ?? "")) : null;
  const suite = raw.checkSuite;
  return {
    id: raw.id,
    type: "run",
    name: raw.name,
    workflow: suite?.workflowRun?.workflow?.name ?? suite?.app?.name ?? null,
    outcome,
    conclusion: lower(raw.conclusion),
    startedAt: raw.startedAt,
    completedAt: raw.completedAt,
    url: safeUrl(raw.detailsUrl),
    description: raw.title,
    failedStep: failed ? stepOf(failed) : null,
  };
}

const OUTCOME_ORDER: PrCheck["outcome"][] = ["failing", "running", "pending", "passing", "skipped"];

/** Failing first, then running, pending, passing, skipped; by name within each. */
export function byCheckOrder(a: PrCheck, b: PrCheck): number {
  return (
    OUTCOME_ORDER.indexOf(a.outcome) - OUTCOME_ORDER.indexOf(b.outcome) ||
    a.name.localeCompare(b.name)
  );
}

const REVIEW_STATES: Record<string, Extract<TimelineItem, { kind: "review" }>["state"]> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changesRequested",
  COMMENTED: "commented",
  DISMISSED: "dismissed",
  PENDING: "pending",
};

const STATE_CHANGES = {
  MergedEvent: "merged",
  ClosedEvent: "closed",
  ReopenedEvent: "reopened",
  ReadyForReviewEvent: "ready",
  ConvertToDraftEvent: "draft",
  ReviewRequestedEvent: "reviewRequested",
} as const;

/** The timeline in GitHub's order, consecutive commits by one author folded into one run. */
function timelineOf(nodes: RawTimelineNode[], threadsByReview: Map<string, string[]>) {
  const out: TimelineItem[] = [];
  let run: { item: Extract<TimelineItem, { kind: "commits" }>; who: string } | null = null;
  for (const node of nodes) {
    if (node.__typename !== "PullRequestCommit") run = null;
    switch (node.__typename) {
      case "IssueComment":
        out.push({
          kind: "comment",
          id: node.id,
          at: node.createdAt,
          author: actorOf(node.author),
          body: node.body,
          url: safeUrl(node.url) ?? "",
        });
        break;
      case "PullRequestReview":
        // A reply in a thread makes an empty review of its own; GitHub doesn't show those.
        if (
          node.state === "COMMENTED" &&
          !node.body.trim() &&
          (threadsByReview.get(node.id) ?? []).length === 0
        ) {
          break;
        }
        out.push({
          kind: "review",
          id: node.id,
          at: node.submittedAt ?? node.createdAt,
          author: actorOf(node.author),
          state: REVIEW_STATES[node.state] ?? "commented",
          body: node.body,
          url: safeUrl(node.url) ?? "",
          threads: threadsByReview.get(node.id) ?? [],
        });
        break;
      case "PullRequestCommit": {
        const c = node.commit;
        const user = c.author?.user ?? null;
        const who = user?.login ?? c.author?.name ?? "";
        if (run && run.who === who) {
          run.item.oids.push(c.oid);
          if (c.committedDate > run.item.at) run.item.at = c.committedDate;
        } else {
          const item: Extract<TimelineItem, { kind: "commits" }> = {
            kind: "commits",
            id: node.id,
            at: c.committedDate,
            author: user
              ? actorOf(user)
              : c.author?.name
                ? { login: c.author.name, url: null }
                : null,
            oids: [c.oid],
          };
          out.push(item);
          run = { item, who };
        }
        break;
      }
      case "HeadRefForcePushedEvent":
        out.push({
          kind: "forcePush",
          id: node.id,
          at: node.createdAt,
          author: actorOf(node.actor),
          before: node.beforeCommit?.oid ?? "",
          after: node.afterCommit?.oid ?? "",
        });
        break;
      case "LabeledEvent":
      case "UnlabeledEvent":
        out.push({
          kind: "label",
          id: node.id,
          at: node.createdAt,
          author: actorOf(node.actor),
          added: node.__typename === "LabeledEvent",
          name: node.label.name,
          color: /^[0-9a-f]{6}$/i.test(node.label.color) ? node.label.color : null,
        });
        break;
      default: {
        const change = STATE_CHANGES[node.__typename];
        if (!change) break; // a type the query didn't ask for
        const reviewer = node.__typename === "ReviewRequestedEvent" ? node.requestedReviewer : null;
        out.push({
          kind: "state",
          id: node.id,
          at: node.createdAt,
          author: actorOf(node.actor),
          change,
          subject: reviewer ? (reviewer.login ?? reviewer.name ?? null) : null,
        });
      }
    }
  }
  return out;
}

function threadOf(raw: RawThread): ReviewThread {
  const comments = raw.comments.nodes.filter((c): c is RawComment => !!c);
  const first = comments[0];
  return {
    id: raw.id,
    path: raw.path,
    line: raw.line,
    startLine: raw.startLine,
    originalLine: raw.originalLine,
    side: raw.diffSide === "LEFT" ? "left" : "right",
    resolved: raw.isResolved,
    outdated: raw.isOutdated,
    resolvedBy: actorOf(raw.resolvedBy),
    diffHunk: first?.diffHunk ?? "",
    comments: comments.map((c) => ({
      id: c.id,
      author: actorOf(c.author),
      body: c.body,
      createdAt: c.createdAt,
      url: safeUrl(c.url) ?? "",
    })),
    moreComments: raw.comments.totalCount > comments.length,
  };
}

function commitOf(raw: RawCommit): PrCommit {
  return {
    oid: raw.oid,
    short: raw.abbreviatedOid,
    headline: raw.messageHeadline,
    body: raw.messageBody,
    author: { name: raw.author?.name ?? "", login: raw.author?.user?.login ?? null },
    at: raw.committedDate,
    url: safeUrl(raw.url) ?? "",
    checks: rollupOf(raw.statusCheckRollup?.state),
  };
}

/** GitHub's answer for one PR, in dev-hub's words (ticket-page.md 6.3). Pure. */
export function mapDetail(
  repo: string,
  number: number,
  raw: RawDetailPr,
  readAt: string,
): PrDetail {
  const threadNodes = raw.reviewThreads.nodes.filter((t): t is RawThread => !!t);
  const threads = threadNodes.map(threadOf);
  // A review lists the threads whose first comment it holds: the threads it started.
  const threadsByReview = new Map<string, string[]>();
  for (const t of threadNodes) {
    const review = t.comments.nodes.find((c) => !!c)?.pullRequestReview?.id;
    if (!review) continue;
    threadsByReview.set(review, [...(threadsByReview.get(review) ?? []), t.id]);
  }
  const commitNodes = raw.commits.nodes.flatMap((n) => (n ? [n.commit] : []));
  const rollup = raw.statusCheckRollup;
  const contexts = (rollup?.contexts.nodes ?? []).filter((c): c is RawContext => !!c);
  const mergeable = raw.mergeable === "MERGEABLE" || raw.mergeable === "CONFLICTING";
  const pr: PrHeader = {
    repo,
    number,
    title: raw.title,
    url: safeUrl(raw.url) ?? "",
    state:
      raw.state === "MERGED"
        ? "merged"
        : raw.state === "CLOSED"
          ? "closed"
          : raw.isDraft
            ? "draft"
            : "open",
    author: actorOf(raw.author),
    baseBranch: raw.baseRefName,
    headBranch: raw.headRefName,
    headOid: raw.headRefOid,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    mergedAt: raw.mergedAt,
    closedAt: raw.closedAt,
    mergeable: mergeable ? (raw.mergeable.toLowerCase() as "mergeable" | "conflicting") : "unknown",
    // Not read: mergeStateStatus may need a schema preview; mergeable says enough.
    mergeState: null,
    review: reviewOf(raw),
    reviewers: reviewersOf(raw),
    checks: rollupOf(rollup?.state) as ChecksRollup,
    additions: raw.additions,
    deletions: raw.deletions,
    changedFiles: raw.changedFiles,
    commitCount: raw.commits.totalCount,
  };
  const capped: PrDetail["capped"] = [];
  if (raw.timelineItems.pageInfo.hasPreviousPage) capped.push("timeline");
  if (raw.reviewThreads.pageInfo.hasNextPage) capped.push("threads");
  if (raw.commits.totalCount > commitNodes.length) capped.push("commits");
  if (rollup?.contexts.pageInfo.hasNextPage) capped.push("checks");
  return {
    pr,
    body: raw.body,
    timeline: timelineOf(
      raw.timelineItems.nodes.filter((n): n is RawTimelineNode => !!n),
      threadsByReview,
    ),
    threads,
    commits: commitNodes.map(commitOf),
    checks: contexts.map(checkOf).sort(byCheckOrder),
    capped,
    readAt,
    stale: null,
  };
}

const REVIEWER_STATES: Record<string, Reviewer["state"]> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changesRequested",
  COMMENTED: "commented",
  DISMISSED: "dismissed",
  PENDING: "pending",
};

/**
 * Each reviewer's latest review in GitHub's order, then those asked who haven't reviewed. A
 * comment after an approval or a request for changes doesn't hide it (as the chip's colour,
 * which reads the opinionated reviews), and the PR's author, replying in threads, is no reviewer.
 */
function reviewersOf(raw: RawDetailPr): Reviewer[] {
  const opinion = new Map<string, string>();
  for (const n of raw.latestOpinionatedReviews?.nodes ?? []) {
    if (n?.author?.login) opinion.set(n.author.login, n.state);
  }
  const asked = (raw.reviewRequests?.nodes ?? []).flatMap((n) => {
    const r = n?.requestedReviewer;
    const name = r?.__typename === "Team" ? r.name : r?.login;
    return r && name ? [{ name, team: r.__typename === "Team" }] : [];
  });
  const isAsked = (name: string, team: boolean) =>
    asked.some((a) => a.name === name && a.team === team);
  const reviewed: Reviewer[] = (raw.latestReviews?.nodes ?? []).flatMap((n) => {
    const name = n?.author?.login;
    if (!n || !name || name === raw.author?.login) return [];
    const said = n.state === "COMMENTED" ? (opinion.get(name) ?? n.state) : n.state;
    const state = REVIEWER_STATES[said];
    return state ? [{ name, team: false, state, asked: isAsked(name, false) }] : [];
  });
  const waiting = asked
    .filter((a) => a.team || !reviewed.some((r) => r.name === a.name))
    .map((a): Reviewer => ({ ...a, state: "requested", asked: true }));
  return [...reviewed, ...waiting];
}

/**
 * Reads one PR from GitHub: its detail, or null when the repo has no such PR, and the budget
 * left. Throws GhError when GitHub can't be read.
 */
export async function readDetail(
  gh: Runner,
  repo: string,
  number: number,
  now: number,
): Promise<{ detail: PrDetail | null; budget: Budget | null }> {
  const [owner, name] = repo.split("/") as [string, string];
  const { data, budget } = await graphql<DetailData>(
    gh,
    DETAIL_QUERY,
    { owner, name, number },
    now,
  );
  const raw = data.repository?.pullRequest ?? null;
  return {
    detail: raw ? mapDetail(repo, number, raw, new Date(now).toISOString()) : null,
    budget,
  };
}

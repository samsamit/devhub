// The GraphQL dev-hub sends (pr-state.md 2.2, 6.2): one query per poll, with the light list
// of PRs changed lately and, by id, the checks and review of the PRs something matches. Read
// only: every query here is a `query`; a test checks none is a mutation.

import { graphql, type Budget, type Runner } from "./gh.ts";

/** A PR as the index keeps it (6.1). Times are ISO 8601. */
export type LightPr = {
  nodeId: string;
  number: number;
  title: string;
  url: string;
  /** GitHub's state, with draft apart. */
  state: "OPEN" | "CLOSED" | "MERGED";
  draft: boolean;
  head: string;
  /** The branch it merges into. */
  base: string;
  /** Who opened it; null for a deleted account. */
  author: string | null;
  /** The head is in a fork. */
  cross: boolean;
  updatedAt: string;
  mergedAt: string | null;
  closedAt: string | null;
};

export type ChecksState = "passing" | "failing" | "running" | "none";
export type ReviewState = "approved" | "changesRequested" | "reviewRequested" | "none";

/** Checks and review, read only for matched PRs. */
export type Detail = {
  checks: ChecksState;
  failing: number;
  running: number;
  total: number;
  review: ReviewState;
  /** The state the detail was read in: a PR that changed state since is read once more. */
  readState: LightPr["state"];
};

// author and baseRefName are fields of the PR node itself: they add no points (T-48).
const LIGHT =
  "id number title url state isDraft updatedAt mergedAt closedAt headRefName baseRefName " +
  "author { login } isCrossRepository";
const DETAIL =
  `${LIGHT} reviewDecision reviewRequests { totalCount } ` +
  "latestOpinionatedReviews(first: 20) { nodes { state } } " +
  "statusCheckRollup { state contexts(first: 1) { " +
  "checkRunCountsByState { state count } statusContextCountsByState { state count } } }";

type RawPr = {
  id: string;
  number: number;
  title: string;
  url: string;
  state: LightPr["state"];
  isDraft: boolean;
  updatedAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  headRefName: string;
  baseRefName: string;
  author: { login: string } | null;
  isCrossRepository: boolean;
  reviewDecision?: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
  reviewRequests?: { totalCount: number } | null;
  latestOpinionatedReviews?: { nodes: ({ state: string } | null)[] } | null;
  statusCheckRollup?: {
    state: string;
    contexts?: {
      checkRunCountsByState?: { state: string; count: number }[] | null;
      statusContextCountsByState?: { state: string; count: number }[] | null;
    } | null;
  } | null;
};

type TickData = {
  viewer: { login: string };
  rateLimit?: { cost: number; remaining: number; resetAt: string };
  repository?: {
    defaultBranchRef: { name: string } | null;
    pullRequests: {
      pageInfo: { hasNextPage: boolean; endCursor: string | null };
      nodes: (RawPr | null)[];
    };
  } | null;
  nodes?: (RawPr | Record<string, never> | null)[];
  mine?: { nodes: (RawPr | Record<string, never> | null)[] } | null;
  asked?: { nodes: (RawPr | Record<string, never> | null)[] } | null;
};

export type TickAnswer = {
  login: string;
  budget: Budget | null;
  defaultBranch: string | null;
  /** The page of PRs, newest update first; empty when no list was asked. */
  prs: LightPr[];
  hasNextPage: boolean;
  endCursor: string | null;
  /** The PRs read by id, each with its detail. */
  details: { pr: LightPr; detail: Detail }[];
  /** Node ids asked for that GitHub no longer resolves to a PR (deleted). */
  gone: string[];
  /**
   * The viewer's searches, when asked and answered: the numbers of the repo's open PRs they
   * opened, and of those with a review asked of them or a team they're in. Their PRs are in
   * `details` too.
   */
  viewer: { mine: number[]; asked: number[] } | null;
};

/** How many PRs each of the viewer's searches reads (pr-attention.md 1.1). */
export const SEARCH_FIRST = 50;

/** The viewer's two searches of a repo, as GitHub's search words (pr-attention.md 1.1). */
export const searchWords = (repo: string) => ({
  mine: `repo:${repo} is:pr is:open author:@me sort:updated-desc`,
  asked: `repo:${repo} is:pr is:open draft:false review-requested:@me sort:updated-desc`,
});

/**
 * Builds the one query of a poll: a page of the list and/or PRs by id, and with `viewer`
 * the viewer's two searches (only beside the list). Exported for tests.
 */
export function tickQuery(options: {
  list: boolean;
  ids: readonly string[];
  viewer?: boolean;
}): string {
  const parts = ["viewer { login }", "rateLimit { cost remaining resetAt }"];
  const viewer = options.list && !!options.viewer;
  if (viewer) {
    for (const alias of ["mine", "asked"]) {
      parts.push(
        `${alias}: search(query: $${alias}, type: ISSUE, first: ${SEARCH_FIRST}) ` +
          `{ nodes { ... on PullRequest { ${DETAIL} } } }`,
      );
    }
  }
  if (options.list) {
    parts.push(
      "repository(owner: $owner, name: $name) { defaultBranchRef { name } " +
        "pullRequests(orderBy: { field: UPDATED_AT, direction: DESC }, first: $first, after: $after) " +
        `{ pageInfo { hasNextPage endCursor } nodes { ${LIGHT} } } }`,
    );
  }
  if (options.ids.length > 0) {
    // Node ids are GitHub's own (letters, digits, _ and -); JSON quotes them safely.
    parts.push(`nodes(ids: ${JSON.stringify(options.ids)}) { ... on PullRequest { ${DETAIL} } }`);
  }
  const vars = options.list
    ? `($owner: String!, $name: String!, $first: Int!, $after: String${
        viewer ? ", $mine: String!, $asked: String!" : ""
      })`
    : "";
  return `query PullsTick${vars} { ${parts.join(" ")} }`;
}

const light = (raw: RawPr): LightPr => ({
  nodeId: raw.id,
  number: raw.number,
  title: raw.title,
  url: raw.url,
  state: raw.state,
  draft: raw.isDraft,
  head: raw.headRefName,
  base: raw.baseRefName,
  author: raw.author?.login ?? null,
  cross: raw.isCrossRepository,
  updatedAt: raw.updatedAt,
  mergedAt: raw.mergedAt,
  closedAt: raw.closedAt,
});

const FAILING = new Set([
  "FAILURE",
  "ERROR",
  "TIMED_OUT",
  "STARTUP_FAILURE",
  "ACTION_REQUIRED",
  "CANCELLED",
]);
const RUNNING = new Set(["PENDING", "EXPECTED", "QUEUED", "IN_PROGRESS", "WAITING", "REQUESTED"]);

/** Checks and review in dev-hub's words (5.2), with section 2.2's review fallback. */
export function detailOf(raw: RawPr): Detail {
  const rollup = raw.statusCheckRollup ?? null;
  const counts = [
    ...(rollup?.contexts?.checkRunCountsByState ?? []),
    ...(rollup?.contexts?.statusContextCountsByState ?? []),
  ];
  const sum = (set?: Set<string>) =>
    counts.filter((c) => !set || set.has(c.state)).reduce((n, c) => n + c.count, 0);
  return {
    checks: rollupOf(rollup?.state ?? null),
    failing: sum(FAILING),
    running: sum(RUNNING),
    total: sum(),
    review: reviewOf(raw),
    readState: raw.state,
  };
}

/** GitHub's roll-up of a commit's checks (`statusCheckRollup.state`, or null) in dev-hub's word. */
export function rollupOf(state: string | null | undefined): ChecksState {
  if (!state) return "none";
  if (state === "SUCCESS") return "passing";
  return state === "FAILURE" || state === "ERROR" ? "failing" : "running";
}

/** The review word (2.2): GitHub's decision, else the latest opinions, else review requests. */
export function reviewOf(raw: {
  reviewDecision?: string | null;
  reviewRequests?: { totalCount: number } | null;
  latestOpinionatedReviews?: { nodes: ({ state: string } | null)[] } | null;
}): ReviewState {
  const opinions = (raw.latestOpinionatedReviews?.nodes ?? []).map((n) => n?.state);
  return raw.reviewDecision === "CHANGES_REQUESTED" || opinions.includes("CHANGES_REQUESTED")
    ? "changesRequested"
    : raw.reviewDecision === "APPROVED" || opinions.includes("APPROVED")
      ? "approved"
      : raw.reviewDecision === "REVIEW_REQUIRED" || (raw.reviewRequests?.totalCount ?? 0) > 0
        ? "reviewRequested"
        : "none";
}

/** Sends one poll's query. Throws GhError when GitHub can't be read. */
export async function ask(
  gh: Runner,
  repo: string,
  options: {
    list?: { first: number; after: string | null };
    ids: readonly string[];
    /** Also the viewer's two searches (pr-attention.md 1.1); only beside the list. */
    viewer?: boolean;
  },
  now: number,
): Promise<TickAnswer> {
  const [owner, name] = repo.split("/") as [string, string];
  const variables: Record<string, string | number> = {};
  const viewer = !!options.list && !!options.viewer;
  if (options.list) {
    Object.assign(variables, { owner, name, first: options.list.first });
    if (options.list.after) variables.after = options.list.after;
    if (viewer) Object.assign(variables, searchWords(repo));
  }
  const query = tickQuery({ list: !!options.list, ids: options.ids, viewer });
  const { data, budget } = await graphql<TickData>(
    gh,
    query,
    variables,
    now,
    viewer ? ["mine", "asked"] : [],
  );
  const page = data.repository?.pullRequests;
  const nodes = data.nodes ?? [];
  const prsOf = (list: (RawPr | Record<string, never> | null)[] | undefined) =>
    (list ?? []).filter((n): n is RawPr => !!n && "number" in n);
  const mine = prsOf(data.mine?.nodes);
  const asked = prsOf(data.asked?.nodes);
  // A search GitHub didn't answer (null) leaves the flags as they were.
  const searched = viewer && !!data.mine && !!data.asked;
  const detailed = new Map<number, RawPr>();
  for (const raw of [...prsOf(nodes), ...(searched ? [...mine, ...asked] : [])])
    detailed.set(raw.number, raw);
  return {
    login: data.viewer.login,
    budget,
    defaultBranch: data.repository?.defaultBranchRef?.name ?? null,
    prs: (page?.nodes ?? []).filter((n): n is RawPr => !!n).map(light),
    hasNextPage: page?.pageInfo.hasNextPage ?? false,
    endCursor: page?.pageInfo.endCursor ?? null,
    details: [...detailed.values()].map((raw) => ({ pr: light(raw), detail: detailOf(raw) })),
    gone: data.nodes
      ? options.ids.filter((_, i) => {
          const n = nodes[i];
          return !n || !("number" in n);
        })
      : [],
    viewer: searched
      ? { mine: mine.map((p) => p.number), asked: asked.map((p) => p.number) }
      : null,
  };
}

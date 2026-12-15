// An in-memory GitHub behind a fake `gh` (pr-state.md 8), for tests and `pnpm demo`. It
// answers the query shapes pulls sends (the paged list, `nodes(ids:)`, `viewer`,
// `rateLimit`, one PR's detail by number, its uploads' `bodyHTML`), the two REST GETs (a PR's
// files, a page at a time; a file's contents with a download link), a `fetch` serving media
// (pr-media.md 3) and recording every request, `gh auth status` and exactly write.ts's mutations (ADR 0009), which it records in
// `mutations` and applies to its PRs as GitHub would, and refuses any other mutation, any
// other REST path or method and any other subcommand. Changes bump a PR's updatedAt as GitHub does, except checks finishing,
// which don't (2.1). Seeding a PR's detail (comments, reviews, commits, checks) doesn't move
// updatedAt: tests and the demo set the times they mean.

import { createHash } from "node:crypto";
import type { PrFile } from "./detail-types.ts";
import type { RunResult, Runner } from "./gh.ts";
import { patchLines } from "./lines.ts";
import { MUTATIONS, type DraftThread, type MutationName } from "./write.ts";

type Rollup = "SUCCESS" | "FAILURE" | "ERROR" | "PENDING" | "EXPECTED";
type ReviewKind = "approved" | "changesRequested" | "requested" | "none";

/** GitHub's word for a check run's or a step's status, and for its conclusion. */
type CheckStatus = "QUEUED" | "IN_PROGRESS" | "COMPLETED" | "WAITING" | "PENDING" | "REQUESTED";
type Conclusion =
  | "SUCCESS"
  | "FAILURE"
  | "NEUTRAL"
  | "CANCELLED"
  | "SKIPPED"
  | "TIMED_OUT"
  | "ACTION_REQUIRED"
  | "STARTUP_FAILURE"
  | "STALE";

export type FakeComment = { id: string; author: string; body: string; at: number; url?: string };
export type FakeThread = {
  id: string;
  reviewId: string;
  path: string;
  line: number | null;
  startLine: number | null;
  originalLine: number | null;
  side: "LEFT" | "RIGHT";
  resolved: boolean;
  outdated: boolean;
  resolvedBy: string | null;
  diffHunk: string;
  comments: FakeComment[];
};
export type FakeCommit = {
  oid: string;
  headline: string;
  body: string;
  author: { name: string; login: string | null };
  at: number;
  checks: Rollup | null;
  url?: string;
};
export type FakeStep = { name: string; status: CheckStatus; conclusion: Conclusion | null };
export type FakeCheck =
  | {
      type: "run";
      id: string;
      name: string;
      workflow: string | null;
      app: string | null;
      status: CheckStatus;
      conclusion: Conclusion | null;
      startedAt: number | null;
      completedAt: number | null;
      url: string | null;
      title: string | null;
      steps: FakeStep[];
    }
  | {
      type: "status";
      id: string;
      context: string;
      state: Rollup;
      description: string | null;
      url: string | null;
      at: number;
    };
type StateChange = "merged" | "closed" | "reopened" | "ready" | "draft" | "reviewRequested";
export type FakeEvent =
  | ({ kind: "comment" } & FakeComment)
  | {
      kind: "review";
      id: string;
      author: string;
      state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED" | "PENDING";
      body: string;
      at: number;
    }
  | { kind: "commit"; id: string; oid: string }
  | { kind: "forcePush"; id: string; actor: string; at: number; before: string; after: string }
  | {
      kind: "label";
      id: string;
      actor: string;
      at: number;
      added: boolean;
      name: string;
      color: string;
    }
  | {
      kind: "state";
      id: string;
      actor: string;
      at: number;
      change: StateChange;
      subject: string | null;
    };

/** What a PR's Pull request tab reads (ticket-page.md 6.3), beyond the polled fields. */
export type FakeDetail = {
  body: string;
  /** Null: a deleted account (GitHub's ghost). */
  author: string | null;
  base: string;
  createdAt: number;
  additions: number;
  deletions: number;
  changedFiles: number;
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  mergeState: string | null;
  /** The conversation in order, as GitHub lists it. */
  timeline: FakeEvent[];
  threads: FakeThread[];
  commits: FakeCommit[];
  /** The head commit's check runs and status contexts. */
  checks: FakeCheck[];
};

/** A changed file as a test or the demo seeds it; counts default to the patch's lines. */
export type FakeFile = {
  path: string;
  previousPath?: string | null;
  /** Default: "renamed" with a previousPath, else "modified". */
  status?: PrFile["status"];
  additions?: number;
  deletions?: number;
  /** GitHub's hunks (`@@ -a,b +c,d @@` and lines); null or left out: none (a binary file). */
  patch?: string | null;
};

export type FakePr = {
  id: string;
  number: number;
  title: string;
  head: string;
  /** The head commit's oid: the last commit seeded or pushed. */
  headOid: string;
  cross: boolean;
  state: "OPEN" | "CLOSED" | "MERGED";
  draft: boolean;
  updatedAt: number;
  mergedAt: number | null;
  closedAt: number | null;
  rollup: Rollup | null;
  counts: { state: string; count: number }[];
  decision: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
  opinions: string[];
  requests: number;
  /** Who a review is requested from: a login, or `team:<slug>` (T-46's searches read these). */
  asked: string[];
  detail: FakeDetail;
  /** Its changed files, in GitHub's order (by path). */
  files: PrFile[];
};

/**
 * Each author's latest review, in the order of their first, as GitHub's latestReviews; with
 * `opinionated`, only approvals, changes requested and dismissals, as latestOpinionatedReviews.
 */
function latestReviews(timeline: FakeEvent[], opinionated = false) {
  const kept = new Set(["APPROVED", "CHANGES_REQUESTED", "DISMISSED"]);
  const latest = new Map<string, string>();
  for (const e of timeline) {
    if (e.kind === "review" && (!opinionated || kept.has(e.state))) latest.set(e.author, e.state);
  }
  return [...latest].map(([login, state]) => ({ state, author: { login } }));
}

/** GitHub's roll-up of a commit's checks, worked out from them as GitHub does. */
function checksRollup(checks: FakeCheck[]): Rollup {
  const bad = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"]);
  const failing = checks.some((c) =>
    c.type === "run" ? bad.has(c.conclusion ?? "") : c.state === "FAILURE" || c.state === "ERROR",
  );
  if (failing) return "FAILURE";
  const running = checks.some((c) =>
    c.type === "run" ? c.status !== "COMPLETED" : c.state === "PENDING" || c.state === "EXPECTED",
  );
  return running ? "PENDING" : "SUCCESS";
}

type Mode =
  | { kind: "ok" }
  | { kind: "missing" }
  | { kind: "signedOut" }
  | { kind: "noAccess" }
  | { kind: "sso" }
  | { kind: "rateLimited"; resetAt: number; retryAfter?: number }
  | { kind: "networkDown" };

export function fakeGitHub(options: { now?: () => number; login?: string; source?: string } = {}) {
  const now = options.now ?? (() => Date.now());
  const repos = new Map<string, { defaultBranch: string; prs: Map<number, FakePr> }>();
  let mode: Mode = { kind: "ok" };
  let remaining = 5000;
  /** REST's own limit, a pool apart from GraphQL's points. */
  let restRemaining = 5000;
  let login = options.login ?? "octo-dev";
  /** The teams the signed-in account is in, by slug. */
  const teams = new Set<string>();
  /** The viewer's searches fail (failSearches). */
  let searchesFail = false;
  let source = options.source ?? null;
  /** The next mutation is refused with these words (refuseNext). */
  let refusing: string | null = null;
  /** The next mutation gets no answer, as when the network drops mid-call (dropNext). */
  let dropping = false;
  /** Every `gh` call, as its arguments. */
  const calls: string[][] = [];
  /** Every GraphQL query sent, with its variables. */
  const queries: { query: string; variables: Record<string, string> }[] = [];
  /** Files at commits, as `repo@sha:path`: what `object(expression:)` finds. */
  const blobs = new Map<string, { text: string | null; binary: boolean; size: number }>();
  /** Media `fetch` serves, by URL (no query for a signed upload): bytes, or a redirect. */
  const served = new Map<string, { bytes: Uint8Array; lie?: boolean } | { location: string }>();
  /** Uploads by id: their signed path on private-user-images. */
  const uploads = new Map<string, string>();
  /** Files of a repo at a ref for the contents GET, as `repo@ref:path`. */
  const contents = new Map<string, { size: number }>();
  /** Every media request `fetch` saw, with its options. */
  const fetches: { url: string; init: RequestInit }[] = [];
  /** Every mutation sent (one of write.ts's), by its name in MUTATIONS, with its variables. */
  const mutations: { name: MutationName; variables: Record<string, unknown> }[] = [];
  /** What each `--input -` call sent on stdin, parsed. */
  const stdins: unknown[] = [];
  const mutationNames = new Map(
    Object.entries(MUTATIONS).map(([name, doc]) => [doc as string, name as MutationName]),
  );

  const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
  const answer = (
    status: string,
    headers: Record<string, string>,
    body: unknown,
    code = 0,
  ): RunResult => ({
    code,
    stdout:
      `HTTP/2.0 ${status}\n` +
      Object.entries({ "Content-Type": "application/json; charset=utf-8", ...headers })
        .map(([k, v]) => `${k}: ${v}`)
        .join("\n") +
      `\n\n${JSON.stringify(body)}`,
    stderr: code ? "gh: request failed\n" : "",
  });

  function repoOf(name: string) {
    const repo = repos.get(name);
    if (!repo) throw new Error(`the fake GitHub has no repo ${name}`);
    return repo;
  }
  function prOf(name: string, number: number) {
    const pr = repoOf(name).prs.get(number);
    if (!pr) throw new Error(`the fake GitHub has no PR ${name}#${number}`);
    return pr;
  }
  const touch = (pr: FakePr) => {
    pr.updatedAt = Math.max(now(), pr.updatedAt + 1);
  };

  const raw = (repo: string, pr: FakePr, full: boolean) => ({
    id: pr.id,
    number: pr.number,
    title: pr.title,
    url: `https://github.com/${repo}/pull/${pr.number}`,
    state: pr.state,
    isDraft: pr.draft,
    updatedAt: iso(pr.updatedAt),
    mergedAt: iso(pr.mergedAt),
    closedAt: iso(pr.closedAt),
    headRefName: pr.head,
    baseRefName: pr.detail.base,
    author: pr.detail.author ? { login: pr.detail.author } : null,
    isCrossRepository: pr.cross,
    ...(full
      ? {
          reviewDecision: pr.decision,
          reviewRequests: { totalCount: pr.requests },
          latestOpinionatedReviews: { nodes: pr.opinions.map((state) => ({ state })) },
          statusCheckRollup: pr.rollup
            ? {
                state: pr.rollup,
                contexts: { checkRunCountsByState: pr.counts, statusContextCountsByState: [] },
              }
            : null,
        }
      : {}),
  });

  const actor = (login: string | null) =>
    login ? { login, url: `https://github.com/${login}` } : null;
  const page = <T>(list: T[], cap: number) => ({
    pageInfo: { hasNextPage: list.length > cap },
    nodes: list.slice(0, cap),
  });

  /** One PR as GitHub answers pulls' detail query (detail.ts). */
  function detailOf(repo: string, pr: FakePr) {
    const d = pr.detail;
    const prUrl = `https://github.com/${repo}/pull/${pr.number}`;
    const commitByOid = new Map(d.commits.map((c) => [c.oid, c]));
    const gitAuthor = (c: FakeCommit) => ({ name: c.author.name, user: actor(c.author.login) });
    const commitUrl = (c: FakeCommit) => c.url ?? `https://github.com/${repo}/commit/${c.oid}`;
    const typename: Record<StateChange, string> = {
      merged: "MergedEvent",
      closed: "ClosedEvent",
      reopened: "ReopenedEvent",
      ready: "ReadyForReviewEvent",
      draft: "ConvertToDraftEvent",
      reviewRequested: "ReviewRequestedEvent",
    };
    const timeline = d.timeline.map((e) => {
      switch (e.kind) {
        case "comment":
          return {
            __typename: "IssueComment",
            id: e.id,
            createdAt: iso(e.at),
            author: actor(e.author),
            body: e.body,
            url: e.url ?? `${prUrl}#issuecomment-${e.id}`,
          };
        case "review":
          return {
            __typename: "PullRequestReview",
            id: e.id,
            createdAt: iso(e.at),
            submittedAt: e.state === "PENDING" ? null : iso(e.at),
            author: actor(e.author),
            state: e.state,
            body: e.body,
            url: `${prUrl}#pullrequestreview-${e.id}`,
          };
        case "commit": {
          const c = commitByOid.get(e.oid)!;
          return {
            __typename: "PullRequestCommit",
            id: e.id,
            commit: { oid: c.oid, committedDate: iso(c.at), author: gitAuthor(c) },
          };
        }
        case "forcePush":
          return {
            __typename: "HeadRefForcePushedEvent",
            id: e.id,
            createdAt: iso(e.at),
            actor: actor(e.actor),
            beforeCommit: { oid: e.before },
            afterCommit: { oid: e.after },
          };
        case "label":
          return {
            __typename: e.added ? "LabeledEvent" : "UnlabeledEvent",
            id: e.id,
            createdAt: iso(e.at),
            actor: actor(e.actor),
            label: { name: e.name, color: e.color },
          };
        case "state":
          return {
            __typename: typename[e.change],
            id: e.id,
            createdAt: iso(e.at),
            actor: actor(e.actor),
            ...(e.change === "reviewRequested"
              ? {
                  requestedReviewer: e.subject ? { __typename: "User", login: e.subject } : null,
                }
              : {}),
          };
      }
    });
    const derived: Rollup | null = d.checks.length === 0 ? null : checksRollup(d.checks);
    const rollup = pr.rollup ?? derived;
    return {
      title: pr.title,
      url: prUrl,
      state: pr.state,
      isDraft: pr.draft,
      body: d.body,
      createdAt: iso(d.createdAt),
      updatedAt: iso(pr.updatedAt),
      mergedAt: iso(pr.mergedAt),
      closedAt: iso(pr.closedAt),
      author: actor(d.author),
      baseRefName: d.base,
      headRefName: pr.head,
      headRefOid: pr.headOid,
      mergeable: d.mergeable,
      mergeStateStatus: d.mergeState,
      reviewDecision: pr.decision,
      reviewRequests: {
        totalCount: pr.requests,
        nodes: pr.asked.map((who) => ({
          requestedReviewer: who.startsWith("team:")
            ? { __typename: "Team", name: who.slice(5) }
            : { __typename: "User", login: who },
        })),
      },
      latestOpinionatedReviews: {
        nodes: [...pr.opinions.map((state) => ({ state })), ...latestReviews(d.timeline, true)],
      },
      latestReviews: { nodes: latestReviews(d.timeline) },
      additions: d.additions,
      deletions: d.deletions,
      changedFiles: d.changedFiles,
      timelineItems: {
        pageInfo: { hasPreviousPage: timeline.length > 100 },
        nodes: timeline.slice(-100),
      },
      reviewThreads: page(
        d.threads.map((t) => ({
          id: t.id,
          path: t.path,
          line: t.line,
          startLine: t.startLine,
          originalLine: t.originalLine,
          diffSide: t.side,
          isResolved: t.resolved,
          isOutdated: t.outdated,
          resolvedBy: actor(t.resolvedBy),
          comments: {
            totalCount: t.comments.length,
            nodes: t.comments.slice(0, 30).map((c) => ({
              id: c.id,
              createdAt: iso(c.at),
              author: actor(c.author),
              body: c.body,
              url: c.url ?? `${prUrl}#discussion_r${c.id}`,
              diffHunk: t.diffHunk,
              pullRequestReview: { id: t.reviewId },
            })),
          },
        })),
        100,
      ),
      commits: {
        totalCount: d.commits.length,
        nodes: d.commits.slice(-100).map((c) => ({
          commit: {
            oid: c.oid,
            abbreviatedOid: c.oid.slice(0, 7),
            messageHeadline: c.headline,
            messageBody: c.body,
            committedDate: iso(c.at),
            url: commitUrl(c),
            author: {
              name: c.author.name,
              user: c.author.login ? { login: c.author.login } : null,
            },
            statusCheckRollup: c.checks ? { state: c.checks } : null,
          },
        })),
      },
      statusCheckRollup: rollup
        ? {
            state: rollup,
            contexts: page(
              d.checks.map((c) =>
                c.type === "status"
                  ? {
                      __typename: "StatusContext",
                      id: c.id,
                      context: c.context,
                      state: c.state,
                      description: c.description,
                      targetUrl: c.url,
                      createdAt: iso(c.at),
                    }
                  : {
                      __typename: "CheckRun",
                      id: c.id,
                      name: c.name,
                      status: c.status,
                      conclusion: c.conclusion,
                      startedAt: iso(c.startedAt),
                      completedAt: iso(c.completedAt),
                      detailsUrl: c.url,
                      title: c.title,
                      checkSuite: {
                        app: c.app ? { name: c.app } : null,
                        workflowRun: c.workflow ? { workflow: { name: c.workflow } } : null,
                      },
                      steps: {
                        nodes: c.steps.slice(0, 30).map((s, i) => ({
                          number: i + 1,
                          name: s.name,
                          status: s.status,
                          conclusion: s.conclusion,
                        })),
                      },
                    },
              ),
              100,
            ),
          }
        : null,
    };
  }

  function graphql(args: string[], stdin: string | undefined): RunResult {
    let variables: Record<string, any> = {};
    let query = "";
    if (args.includes("--input")) {
      // Only write.ts's stdin mutations: `api graphql -i --input -`, the body on stdin, no field.
      if (args.join(" ") !== "api graphql -i --input -" || stdin === undefined) {
        throw new Error("the fake gh takes --input only as `api graphql -i --input -` with stdin");
      }
      const body = JSON.parse(stdin) as { query: string; variables: Record<string, unknown> };
      stdins.push(body);
      query = body.query;
      variables = body.variables;
      if (!mutationNames.has(query)) {
        throw new Error("the fake GitHub takes only write.ts's mutations on stdin");
      }
    } else if (stdin !== undefined) throw new Error("the fake gh takes stdin only with --input -");
    for (let i = 2; i < args.length && !args.includes("--input"); i++) {
      const flag = args[i];
      if (flag === "-i") continue;
      if (flag !== "-f" && flag !== "-F") throw new Error(`the fake gh doesn't know ${flag}`);
      const pair = args[++i]!;
      const eq = pair.indexOf("=");
      const [name, value] = [pair.slice(0, eq), pair.slice(eq + 1)];
      if (name === "query") query = value;
      else variables[name] = value;
    }
    const mutation = mutationNames.get(query);
    if (mutation) mutations.push({ name: mutation, variables });
    else if (!/^\s*query\b/.test(query) || /\bmutation\b/.test(query)) {
      throw new Error(
        "the fake GitHub refuses anything but a query or one of write.ts's mutations",
      );
    } else queries.push({ query, variables });
    switch (mode.kind) {
      case "networkDown":
        return { code: 1, stdout: "", stderr: "error connecting to api.github.com\n" };
      case "sso":
        return answer(
          "403 Forbidden",
          { "X-Github-Sso": "required; url=https://github.com/orgs/x/sso" },
          { message: "Resource protected by organization SAML enforcement." },
          1,
        );
      case "rateLimited":
        return answer(
          mode.retryAfter ? "429 Too Many Requests" : "403 Forbidden",
          {
            "X-Ratelimit-Remaining": "0",
            "X-Ratelimit-Reset": String(Math.floor(mode.resetAt / 1000)),
            ...(mode.retryAfter ? { "Retry-After": String(mode.retryAfter) } : {}),
          },
          { message: "API rate limit exceeded" },
          1,
        );
      default:
    }
    if (mutation) return mutate(mutation, variables);
    const ids = /nodes\(ids: (\[[^\]]*\])\)/.exec(query);
    const listed = query.includes("pullRequests(");
    const detailed = query.includes("pullRequest(number:");
    const searched = query.includes(": search(");
    const blobbed = query.includes("object(expression:");
    const cost = blobbed ? 1 : detailed ? 3 : 1 + (ids && listed ? 1 : 0) + (searched ? 1 : 0);
    remaining = Math.max(0, remaining - cost);
    const data: Record<string, unknown> = {
      viewer: { login },
      rateLimit: { cost, remaining, resetAt: new Date(now() + 3_600_000).toISOString() },
    };
    const name = `${variables.owner}/${variables.name}`;
    if (listed || detailed || blobbed) {
      const repo = repos.get(name);
      if (!repo || mode.kind === "noAccess") {
        return answer(
          "200 OK",
          {},
          {
            data: { ...data, repository: null },
            errors: [
              {
                type: "NOT_FOUND",
                path: ["repository"],
                message: `Could not resolve to a Repository with the name '${name}'.`,
              },
            ],
          },
          1,
        );
      }
      if (blobbed) {
        const found = blobs.get(`${name}@${variables.expression}`);
        data.repository = {
          object: found
            ? {
                text: found.binary ? null : found.text,
                isBinary: found.binary,
                byteSize: found.size,
                isTruncated: false,
              }
            : null,
        };
        return answer("200 OK", {}, { data });
      }
      if (detailed && query.includes("bodyHTML")) {
        const pr = repo.prs.get(Number(variables.number));
        data.repository = { pullRequest: pr ? uploadsHtml(pr) : null };
        return answer("200 OK", {}, { data });
      }
      if (detailed) {
        const pr = repo.prs.get(Number(variables.number));
        if (!pr) {
          return answer(
            "200 OK",
            {},
            {
              data: { ...data, repository: { pullRequest: null } },
              errors: [
                {
                  type: "NOT_FOUND",
                  path: ["repository", "pullRequest"],
                  message: `Could not resolve to a PullRequest with the number of ${variables.number}.`,
                },
              ],
            },
          );
        }
        data.repository = { pullRequest: detailOf(name, pr) };
        return answer("200 OK", {}, { data });
      }
      const sorted = [...repo.prs.values()].sort(
        (a, b) => b.updatedAt - a.updatedAt || b.number - a.number,
      );
      const from = variables.after ? Number(variables.after) : 0;
      const first = Number(variables.first);
      const page = sorted.slice(from, from + first);
      data.repository = {
        defaultBranchRef: { name: repo.defaultBranch },
        pullRequests: {
          pageInfo: {
            hasNextPage: from + first < sorted.length,
            endCursor: String(from + page.length),
          },
          nodes: page.map((pr) => raw(name, pr, false)),
        },
      };
    }
    // pulls' searches (pr-attention.md 1.1): `$mine` and `$asked`, the open PRs of a repo by
    // the viewer, or with a review asked of them or a team they're in.
    // While `failSearches` holds, each answers null with an error at its place, as a search
    // GitHub times out on does.
    const searchErrors: { type: string; path: unknown[]; message: string }[] = [];
    for (const alias of ["mine", "asked"] as const) {
      if (!query.includes(`${alias}: search(query: $${alias},`)) continue;
      if (searchesFail) {
        data[alias] = null;
        searchErrors.push({ type: "SERVICE_UNAVAILABLE", path: [alias], message: "timed out" });
      } else data[alias] = { nodes: search(variables[alias] ?? "").slice(0, 50) };
    }
    if (ids) {
      const wanted = JSON.parse(ids[1]!) as string[];
      if (wanted.length > 100) {
        return answer(
          "200 OK",
          {},
          { errors: [{ type: "EXCESSIVE_PAGINATION", message: "nodes takes at most 100 ids" }] },
          1,
        );
      }
      // An id GitHub can't resolve (the PR deleted) answers null, with an error naming it.
      const errors: { type: string; path: unknown[]; message: string }[] = [];
      data.nodes = wanted.map((id, i) => {
        for (const [repoName, repo] of repos) {
          for (const pr of repo.prs.values()) if (pr.id === id) return raw(repoName, pr, true);
        }
        errors.push({
          type: "NOT_FOUND",
          path: ["nodes", i],
          message: `Could not resolve to a node with the global id of '${id}'`,
        });
        return null;
      });
      if (errors.length > 0)
        return answer("200 OK", {}, { data, errors: [...searchErrors, ...errors] });
    }
    return answer("200 OK", {}, searchErrors.length ? { data, errors: searchErrors } : { data });
  }

  /** GitHub's search for the qualifiers pulls sends: repo, is:pr, is:open, author, review-requested, draft. */
  function search(text: string) {
    const words = text.split(/\s+/).filter(Boolean);
    const value = (key: string) =>
      words.find((w) => w.startsWith(`${key}:`))?.slice(key.length + 1);
    const name = value("repo");
    const repo = name ? repos.get(name) : undefined;
    if (!name || !repo || mode.kind === "noAccess") return [];
    const me = (who: string | undefined) => (who === "@me" ? login : who);
    return [...repo.prs.values()]
      .filter((pr) => !words.includes("is:open") || pr.state === "OPEN")
      .filter((pr) => value("draft") !== "false" || !pr.draft)
      .filter((pr) => !value("author") || pr.detail.author === me(value("author")))
      .filter((pr) => {
        const who = me(value("review-requested"));
        if (!who) return true;
        return pr.asked.some((a) => a === who || (a.startsWith("team:") && teams.has(a.slice(5))));
      })
      .sort((a, b) => b.updatedAt - a.updatedAt || b.number - a.number)
      .map((pr) => raw(name, pr, true));
  }

  /** A PR by its node id, and its repo's name. */
  function byNode(id: string | undefined) {
    for (const [name, repo] of repos)
      for (const pr of repo.prs.values()) if (pr.id === id) return { name, pr };
    return null;
  }
  /** A review thread by its id, with its PR. */
  function byThread(id: string | undefined) {
    for (const [name, repo] of repos)
      for (const pr of repo.prs.values()) {
        const thread = pr.detail.threads.find((t) => t.id === id);
        if (thread) return { name, pr, thread };
      }
    return null;
  }

  /** One of write.ts's mutations, applied as GitHub would; GitHub's error shape when refused. */
  function mutate(name: MutationName, v: Record<string, any>): RunResult {
    const field = {
      comment: "addComment",
      reply: "addPullRequestReviewThreadReply",
      resolve: "resolveReviewThread",
      unresolve: "unresolveReviewThread",
      review: "addPullRequestReview",
      merge: "mergePullRequest",
    }[name];
    const refused = (type: string, message: string) =>
      answer(
        "200 OK",
        {},
        {
          data: { [field]: null },
          errors: [{ type, path: [field], locations: [{ line: 2, column: 3 }], message }],
        },
        1,
      );
    const notFound = (id: string | undefined) =>
      refused("NOT_FOUND", `Could not resolve to a node with the global id of '${id}'`);
    if (mode.kind === "noAccess") return notFound(v.id ?? v.thread);
    if (dropping) {
      dropping = false;
      return { code: 1, stdout: "", stderr: "error connecting to api.github.com\n" };
    }
    if (refusing !== null) {
      const message = refusing;
      refusing = null;
      return refused("UNPROCESSABLE", message);
    }
    remaining = Math.max(0, remaining - 1);
    const ok = (payload: unknown) => answer("200 OK", {}, { data: { [field]: payload } });
    const prUrl = (repo: string, pr: FakePr) => `https://github.com/${repo}/pull/${pr.number}`;
    switch (name) {
      case "comment": {
        const found = byNode(v.id);
        if (!found) return notFound(v.id);
        const id = `IC_fake${nextId++}`;
        const url = `${prUrl(found.name, found.pr)}#issuecomment-${id}`;
        found.pr.detail.timeline.push({
          kind: "comment",
          id,
          author: login,
          body: v.body ?? "",
          at: now(),
          url,
        });
        touch(found.pr);
        return ok({ commentEdge: { node: { url } } });
      }
      case "reply": {
        const found = byThread(v.thread);
        if (!found) return notFound(v.thread);
        const id = `PRRC_fake${nextId++}`;
        const url = `${prUrl(found.name, found.pr)}#discussion_r${id}`;
        found.thread.comments.push({ id, author: login, body: v.body ?? "", at: now(), url });
        touch(found.pr);
        return ok({ comment: { url } });
      }
      case "resolve":
      case "unresolve": {
        const found = byThread(v.thread);
        if (!found) return notFound(v.thread);
        found.thread.resolved = name === "resolve";
        found.thread.resolvedBy = name === "resolve" ? login : null;
        return ok({ thread: { id: found.thread.id, isResolved: found.thread.resolved } });
      }
      case "review": {
        const found = byNode(v.id);
        if (!found) return notFound(v.id);
        const { pr } = found;
        const event = v.event as "APPROVE" | "REQUEST_CHANGES" | "COMMENT";
        if (event !== "COMMENT" && pr.detail.author === login) {
          return refused(
            "UNPROCESSABLE",
            event === "APPROVE"
              ? "Can not approve your own pull request"
              : "Can not request changes on your own pull request",
          );
        }
        if (event !== "APPROVE" && !(v.body ?? "").trim()) {
          return refused("UNPROCESSABLE", "Review body is required for this event");
        }
        // Line comments, as GitHub checks them: on a line the PR's diff holds, on that side.
        const drafts = (v.threads ?? []) as DraftThread[];
        for (const t of drafts) {
          const patch = pr.files.find((f) => f.path === t.path)?.patch ?? null;
          const lines = patch ? patchLines(patch) : null;
          const side = t.side === "LEFT" ? lines?.base : lines?.head;
          const wanted = Array.from(
            { length: t.line - (t.startLine ?? t.line) + 1 },
            (_, i) => (t.startLine ?? t.line) + i,
          );
          if (!side || !wanted.every((n) => side.some((l) => l.line === n))) {
            return refused(
              "UNPROCESSABLE",
              "Pull request review thread line must be part of the diff",
            );
          }
        }
        const state = (
          {
            APPROVE: "APPROVED",
            REQUEST_CHANGES: "CHANGES_REQUESTED",
            COMMENT: "COMMENTED",
          } as const
        )[event];
        const id = `PRR_fake${nextId++}`;
        pr.detail.timeline.push({
          kind: "review",
          id,
          author: login,
          state,
          body: v.body ?? "",
          at: now(),
        });
        for (const t of drafts) {
          pr.detail.threads.push({
            id: `PRRT_fake${nextId++}`,
            reviewId: id,
            path: t.path,
            line: t.line,
            startLine: t.startLine ?? null,
            originalLine: t.line,
            side: t.side,
            resolved: false,
            outdated: false,
            resolvedBy: null,
            diffHunk: "",
            comments: [{ id: `PRRC_fake${nextId++}`, author: login, body: t.body, at: now() }],
          });
        }
        if (event !== "COMMENT") {
          pr.decision = state as "APPROVED" | "CHANGES_REQUESTED";
          pr.opinions = [state];
          pr.requests = 0;
        }
        touch(pr);
        return ok({
          pullRequestReview: { url: `${prUrl(found.name, pr)}#pullrequestreview-${id}`, state },
        });
      }
      case "merge": {
        const found = byNode(v.id);
        if (!found) return notFound(v.id);
        const { pr } = found;
        if (pr.state !== "OPEN") return refused("UNPROCESSABLE", "Pull request is not open");
        if (v.head !== pr.headOid) {
          return refused(
            "UNPROCESSABLE",
            "Head branch was modified. Review and try the merge again.",
          );
        }
        if (pr.draft || pr.detail.mergeable !== "MERGEABLE") {
          return refused("UNPROCESSABLE", "Pull Request is not mergeable");
        }
        touch(pr);
        pr.state = "MERGED";
        pr.mergedAt = pr.closedAt = pr.updatedAt;
        pr.detail.timeline.push({
          kind: "state",
          id: `EV_fake${nextId++}`,
          actor: login,
          at: pr.updatedAt,
          change: "merged",
          subject: null,
        });
        return ok({
          pullRequest: { state: "MERGED", mergedAt: iso(pr.mergedAt), url: prUrl(found.name, pr) },
        });
      }
    }
  }

  /** The one REST path pulls reads: a page of a PR's files. */
  const FILES_PATH = /^repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)\/files\?per_page=(\d+)&page=(\d+)$/;

  /** A file's contents: its JSON with a download link fetch serves, as GitHub answers. */
  const CONTENTS_PATH = /^repos\/([^/]+\/[^/]+)\/contents\/([^?]+)\?ref=(.+)$/;

  function rest(path: string): RunResult {
    const c = CONTENTS_PATH.exec(path);
    if (c && (mode.kind === "ok" || mode.kind === "noAccess")) {
      const [name, rawPath, rawRef] = c.slice(1) as [string, string, string];
      const [file, ref] = [decodeURIComponent(rawPath), decodeURIComponent(rawRef)];
      const found = mode.kind === "ok" ? contents.get(`${name}@${ref}:${file}`) : undefined;
      restRemaining = Math.max(0, restRemaining - 1);
      if (!found) return answer("404 Not Found", {}, { message: "Not Found", status: "404" }, 1);
      return answer(
        "200 OK",
        {},
        {
          type: "file",
          name: file.split("/").at(-1),
          path: file,
          size: found.size,
          content: "",
          encoding: "none",
          download_url: `${rawUrl(name, ref, file)}?token=FAKETOKEN`,
        },
      );
    }
    const m = FILES_PATH.exec(path);
    if (!m && !c) throw new Error(`the fake GitHub refuses the REST path ${path}`);
    switch (mode.kind) {
      case "networkDown":
        return { code: 1, stdout: "", stderr: "error connecting to api.github.com\n" };
      case "sso":
        return answer(
          "403 Forbidden",
          { "X-Github-Sso": "required; url=https://github.com/orgs/x/sso" },
          { message: "Resource protected by organization SAML enforcement." },
          1,
        );
      case "rateLimited":
        return answer(
          mode.retryAfter ? "429 Too Many Requests" : "403 Forbidden",
          {
            "X-Ratelimit-Limit": "5000",
            "X-Ratelimit-Remaining": "0",
            "X-Ratelimit-Reset": String(Math.floor(mode.resetAt / 1000)),
            "X-Ratelimit-Resource": "core",
            ...(mode.retryAfter ? { "Retry-After": String(mode.retryAfter) } : {}),
          },
          {
            message: "API rate limit exceeded for user ID 1.",
            documentation_url: "https://docs.github.com/rest/overview/rate-limits-for-the-rest-api",
          },
          1,
        );
      default:
    }
    const [owner, repoName, number, perPage, pageNo] = m!.slice(1) as [
      string,
      string,
      string,
      string,
      string,
    ];
    const name = `${owner}/${repoName}`;
    const pr = mode.kind === "noAccess" ? undefined : repos.get(name)?.prs.get(Number(number));
    if (!pr) {
      return answer(
        "404 Not Found",
        {},
        {
          message: "Not Found",
          documentation_url: "https://docs.github.com/rest/pulls/pulls#list-pull-requests-files",
          status: "404",
        },
        1,
      );
    }
    restRemaining = Math.max(0, restRemaining - 1);
    const size = Math.min(100, Number(perPage));
    const page = Number(pageNo);
    const last = Math.max(1, Math.ceil(pr.files.length / size));
    const link = (k: number) =>
      `<https://api.github.com/repositories/1/pulls/${number}/files?per_page=${size}&page=${k}>`;
    const links = [
      ...(page < last ? [`${link(page + 1)}; rel="next"`, `${link(last)}; rel="last"`] : []),
      ...(page > 1 ? [`${link(1)}; rel="first"`, `${link(page - 1)}; rel="prev"`] : []),
    ];
    const prUrl = `https://github.com/${name}/blob/${pr.head}`;
    return answer(
      "200 OK",
      {
        "X-Ratelimit-Limit": "5000",
        "X-Ratelimit-Remaining": String(restRemaining),
        "X-Ratelimit-Reset": String(Math.floor((now() + 3_600_000) / 1000)),
        "X-Ratelimit-Resource": "core",
        "X-Ratelimit-Used": String(5000 - restRemaining),
        ...(links.length ? { Link: links.join(", ") } : {}),
      },
      pr.files.slice((page - 1) * size, page * size).map((f) => ({
        sha: createHash("sha1").update(`${f.path}:${f.patch}`).digest("hex"),
        filename: f.path,
        status: f.status,
        additions: f.additions,
        deletions: f.deletions,
        changes: f.additions + f.deletions,
        blob_url: `${prUrl}/${f.path}`,
        raw_url: `${prUrl.replace("/blob/", "/raw/")}/${f.path}`,
        contents_url: `https://api.github.com/repos/${name}/contents/${f.path}?ref=${pr.head}`,
        ...(f.patch === null ? {} : { patch: f.patch }),
        ...(f.previousPath === null ? {} : { previous_filename: f.previousPath }),
      })),
    );
  }

  const rawUrl = (name: string, ref: string, file: string) =>
    `https://raw.githubusercontent.com/${name}/${ref}/${file}`;

  /** A PR's text as GitHub renders it for the uploads query: each known upload, signed. */
  function uploadsHtml(pr: FakePr) {
    const html = (markdown: string) =>
      [...markdown.matchAll(/user-attachments\/assets\/([0-9a-f-]{36})/g)]
        .flatMap((m) => {
          const signed = uploads.get(m[1]!);
          return signed ? [`<img src="https://${signed}?jwt=FAKE&amp;x=1" alt="">`] : [];
        })
        .join("\n");
    const t = pr.detail.timeline;
    return {
      bodyHTML: html(pr.detail.body),
      comments: {
        nodes: t.flatMap((e) => (e.kind === "comment" ? [{ bodyHTML: html(e.body) }] : [])),
      },
      reviews: {
        nodes: t.flatMap((e) => (e.kind === "review" ? [{ bodyHTML: html(e.body) }] : [])),
      },
      reviewThreads: {
        nodes: pr.detail.threads.map((th) => ({
          comments: { nodes: th.comments.map((c) => ({ bodyHTML: html(c.body) })) },
        })),
      },
    };
  }

  /** Media as GitHub's hosts serve it; a signed upload only with its jwt. */
  const fetchMedia = async (url: string, init: RequestInit): Promise<Response> => {
    fetches.push({ url, init });
    const u = new URL(url);
    const signedUpload = u.hostname === "private-user-images.githubusercontent.com";
    // A signed link works only whole: `&amp;` left in it loses `x`.
    if (signedUpload && (u.searchParams.get("jwt") !== "FAKE" || u.searchParams.get("x") !== "1"))
      return new Response(null, { status: 404 });
    const found = served.get(
      signedUpload ? `${u.origin}${u.pathname}` : url.replace(/\?token=FAKETOKEN$/, ""),
    );
    if (!found) return new Response(null, { status: 404 });
    if ("location" in found)
      return new Response(null, { status: 302, headers: { location: found.location } });
    const headers: Record<string, string> = found.lie
      ? {}
      : { "content-length": String(found.bytes.length) };
    return new Response(new Blob([found.bytes as Uint8Array<ArrayBuffer>]).stream(), {
      status: 200,
      headers,
    });
  };

  const gh: Runner = async (args, options) => {
    calls.push(args);
    if (mode.kind === "missing") {
      throw Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" });
    }
    if (args[0] === "auth" && args[1] === "status") {
      if (mode.kind === "signedOut") {
        return { code: 1, stdout: "", stderr: "You are not logged into any GitHub hosts.\n" };
      }
      const how = source ? ` (${source})` : ` (keyring)`;
      return {
        code: 0,
        stdout: `github.com\n  ✓ Logged in to github.com account ${login}${how}\n`,
        stderr: "",
      };
    }
    // REST: exactly `api -i --method GET <path>`; any field (-f, -F, --input) would be a POST.
    const isRest =
      args.length === 5 && args[0] === "api" && args.slice(1, 4).join(" ") === "-i --method GET";
    if (!isRest && (args[0] !== "api" || args[1] !== "graphql")) {
      throw new Error(`the fake gh refuses \`gh ${args.slice(0, 2).join(" ")}\``);
    }
    if (mode.kind === "signedOut") {
      return {
        code: 4,
        stdout: "",
        stderr: "To get started with GitHub CLI, please run:  gh auth login\n",
      };
    }
    if (isRest && options?.stdin !== undefined) throw new Error("the fake gh's GETs take no stdin");
    return isRest ? rest(args[4]!) : graphql(args, options?.stdin);
  };

  let nextId = 1;
  return {
    gh,
    calls,
    /** Media as GitHub's hosts serve it (pr-media.md 3). */
    fetch: fetchMedia,
    fetches,
    /** An upload (`user-attachments/assets/<id>`), served at its signed URL. */
    upload(id: string, bytes: Uint8Array, ext = "png") {
      const path = `private-user-images.githubusercontent.com/1/${1000 + uploads.size}-${id}.${ext}`;
      uploads.set(id, path);
      served.set(`https://${path}`, { bytes });
    },
    /** A file of a repo at a ref, for the contents GET; `size` defaults to its bytes. */
    file(name: string, ref: string, path: string, bytes: Uint8Array, o: { size?: number } = {}) {
      contents.set(`${name}@${ref}:${path}`, { size: o.size ?? bytes.length });
      served.set(rawUrl(name, ref, path), { bytes });
    },
    /** Bytes at a URL; `lie`: no content-length, as a server that doesn't say. */
    serve(url: string, bytes: Uint8Array, o: { lie?: boolean } = {}) {
      served.set(url, { bytes, lie: o.lie });
    },
    /** A URL answering 302 to `location`. */
    redirect(url: string, location: string) {
      served.set(url, { location });
    },
    queries,
    mutations,
    stdins,
    /** The next mutation is refused, in GitHub's error shape, with this message. */
    refuseNext: (message: string) => void (refusing = message),
    /** The next mutation gets no answer (whether it happened isn't known). */
    dropNext: () => void (dropping = true),
    /**
     * A file at a commit, for `object(expression: "<sha>:<path>")`: its text, or `{ binary:
     * true }`; `size` defaults to the text's bytes.
     */
    blob(
      name: string,
      sha: string,
      path: string,
      content: string | { binary: true; size?: number },
    ) {
      blobs.set(
        `${name}@${sha}:${path}`,
        typeof content === "string"
          ? { text: content, binary: false, size: Buffer.byteLength(content) }
          : { text: null, binary: true, size: content.size ?? 1 },
      );
    },
    /** A PR's head commit oid, as pulls.merge must name it. */
    headOid: (name: string, number: number) => prOf(name, number).headOid,
    /** REST calls left in its own limit. */
    get restRemaining() {
      return restRemaining;
    },
    /** GraphQL points left. */
    get remaining() {
      return remaining;
    },
    set remaining(value: number) {
      remaining = value;
    },
    repo(name: string, defaultBranch = "main") {
      repos.set(name, { defaultBranch, prs: new Map() });
    },
    /** Opens a PR; gives its number. */
    open(
      name: string,
      pr: {
        head: string;
        title: string;
        number?: number;
        draft?: boolean;
        cross?: boolean;
        at?: number;
      },
    ): number {
      const repo = repoOf(name);
      const number = pr.number ?? Math.max(0, ...repo.prs.keys()) + 1;
      const id = `PR_fake${nextId++}`;
      repo.prs.set(number, {
        id,
        number,
        title: pr.title,
        head: pr.head,
        headOid: createHash("sha1").update(`${name}#${number}:${id}`).digest("hex"),
        cross: pr.cross ?? false,
        state: "OPEN",
        draft: pr.draft ?? false,
        updatedAt: pr.at ?? now(),
        mergedAt: null,
        closedAt: null,
        rollup: null,
        counts: [],
        decision: null,
        opinions: [],
        requests: 0,
        asked: [],
        detail: {
          body: "",
          author: login,
          base: repo.defaultBranch,
          createdAt: pr.at ?? now(),
          additions: 0,
          deletions: 0,
          changedFiles: 0,
          mergeable: "MERGEABLE",
          mergeState: "CLEAN",
          timeline: [],
          threads: [],
          commits: [],
          checks: [],
        },
        files: [],
      });
      return number;
    },

    // --- A PR's detail (ticket-page.md 6.3); none of these moves updatedAt ---

    /** Sets a PR's header and description fields for its detail. */
    detail(
      name: string,
      number: number,
      partial: Partial<
        Pick<
          FakeDetail,
          | "body"
          | "author"
          | "base"
          | "createdAt"
          | "additions"
          | "deletions"
          | "changedFiles"
          | "mergeable"
          | "mergeState"
        >
      >,
    ) {
      Object.assign(prOf(name, number).detail, partial);
    },
    /**
     * The PR's changed files, replacing any before, in GitHub's order (sorted by path).
     * Counts left out are the patch's `+` and `-` lines.
     */
    files(name: string, number: number, list: FakeFile[]) {
      const count = (patch: string | null, sign: "+" | "-") =>
        (patch ?? "").split("\n").filter((l) => l.startsWith(sign)).length;
      prOf(name, number).files = list
        .map((f): PrFile => {
          const patch = f.patch ?? null;
          const previousPath = f.previousPath ?? null;
          return {
            path: f.path,
            previousPath,
            status: f.status ?? (previousPath ? "renamed" : "modified"),
            additions: f.additions ?? count(patch, "+"),
            deletions: f.deletions ?? count(patch, "-"),
            patch,
          };
        })
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    },
    /** A comment on the conversation; gives its id. */
    comment(
      name: string,
      number: number,
      c: { author: string; body: string; at: number; url?: string },
    ): string {
      const id = `IC_fake${nextId++}`;
      prOf(name, number).detail.timeline.push({ kind: "comment", id, ...c });
      return id;
    },
    /** A review, with the code threads it starts (each with its comments); gives their ids. */
    reviewWithThreads(
      name: string,
      number: number,
      r: {
        author: string;
        state: Extract<FakeEvent, { kind: "review" }>["state"];
        body?: string;
        at: number;
        threads?: {
          path: string;
          line?: number | null;
          startLine?: number | null;
          originalLine?: number | null;
          side?: "LEFT" | "RIGHT";
          resolved?: boolean;
          outdated?: boolean;
          resolvedBy?: string | null;
          diffHunk: string;
          comments: { author?: string; body: string; at: number; url?: string }[];
        }[];
      },
    ): { review: string; threads: string[] } {
      const d = prOf(name, number).detail;
      const review = `PRR_fake${nextId++}`;
      d.timeline.push({
        kind: "review",
        id: review,
        author: r.author,
        state: r.state,
        body: r.body ?? "",
        at: r.at,
      });
      const threads = (r.threads ?? []).map((t) => {
        const id = `PRRT_fake${nextId++}`;
        const outdated = t.outdated ?? false;
        d.threads.push({
          id,
          reviewId: review,
          path: t.path,
          line: outdated ? null : (t.line ?? null),
          startLine: t.startLine ?? null,
          originalLine: t.originalLine ?? t.line ?? null,
          side: t.side ?? "RIGHT",
          resolved: t.resolved ?? false,
          outdated,
          resolvedBy: t.resolved ? (t.resolvedBy ?? r.author) : null,
          diffHunk: t.diffHunk,
          comments: t.comments.map((c) => ({
            id: `PRRC_fake${nextId++}`,
            author: c.author ?? r.author,
            body: c.body,
            at: c.at,
            url: c.url,
          })),
        });
        return id;
      });
      return { review, threads };
    },
    /** A commit pushed to the PR, on its timeline too; gives its oid. */
    commit(
      name: string,
      number: number,
      c: {
        headline: string;
        author: { name: string; login?: string | null };
        at: number;
        body?: string;
        oid?: string;
        checks?: Rollup | null;
        url?: string;
      },
    ): string {
      const d = prOf(name, number).detail;
      const oid =
        c.oid ??
        createHash("sha1").update(`${name}#${number}:${c.headline}:${nextId++}`).digest("hex");
      d.commits.push({
        oid,
        headline: c.headline,
        body: c.body ?? "",
        author: { name: c.author.name, login: c.author.login ?? null },
        at: c.at,
        checks: c.checks ?? null,
        url: c.url,
      });
      d.timeline.push({ kind: "commit", id: `PRC_fake${nextId++}`, oid });
      prOf(name, number).headOid = oid;
      return oid;
    },
    /** A check run on the head commit. Steps get their numbers in order. */
    checkRun(
      name: string,
      number: number,
      c: {
        name: string;
        workflow?: string | null;
        app?: string | null;
        status?: CheckStatus;
        conclusion?: Conclusion | null;
        startedAt?: number | null;
        completedAt?: number | null;
        url?: string | null;
        title?: string | null;
        steps?: { name: string; status?: CheckStatus; conclusion?: Conclusion | null }[];
      },
    ): string {
      const id = `CR_fake${nextId++}`;
      const status = c.status ?? "COMPLETED";
      prOf(name, number).detail.checks.push({
        type: "run",
        id,
        name: c.name,
        workflow: c.workflow ?? null,
        app: c.app ?? (c.workflow ? "GitHub Actions" : null),
        status,
        conclusion: c.conclusion ?? (status === "COMPLETED" ? "SUCCESS" : null),
        startedAt: c.startedAt ?? null,
        completedAt: c.completedAt ?? null,
        url: c.url === undefined ? `https://github.com/${name}/actions/runs/${id}` : c.url,
        title: c.title ?? null,
        steps: (c.steps ?? []).map((s) => ({
          name: s.name,
          status: s.status ?? "COMPLETED",
          conclusion:
            s.conclusion ?? ((s.status ?? "COMPLETED") === "COMPLETED" ? "SUCCESS" : null),
        })),
      });
      return id;
    },
    /** A commit status (an external CI's context) on the head commit. */
    statusContext(
      name: string,
      number: number,
      c: { context: string; state: Rollup; at: number; description?: string; url?: string | null },
    ): string {
      const id = `SC_fake${nextId++}`;
      prOf(name, number).detail.checks.push({
        type: "status",
        id,
        context: c.context,
        state: c.state,
        description: c.description ?? null,
        url: c.url ?? null,
        at: c.at,
      });
      return id;
    },
    forcePush(
      name: string,
      number: number,
      e: { actor: string; at: number; before: string; after: string },
    ) {
      prOf(name, number).detail.timeline.push({
        kind: "forcePush",
        id: `HRFP_fake${nextId++}`,
        ...e,
      });
    },
    label(
      name: string,
      number: number,
      e: { actor: string; at: number; name: string; color: string; added?: boolean },
    ) {
      prOf(name, number).detail.timeline.push({
        kind: "label",
        id: `LE_fake${nextId++}`,
        actor: e.actor,
        at: e.at,
        name: e.name,
        color: e.color,
        added: e.added ?? true,
      });
    },
    /** A state change on the timeline (merged, closed, reopened, ready, draft, reviewRequested). */
    event(
      name: string,
      number: number,
      e: { actor: string; at: number; change: StateChange; subject?: string },
    ) {
      prOf(name, number).detail.timeline.push({
        kind: "state",
        id: `EV_fake${nextId++}`,
        actor: e.actor,
        at: e.at,
        change: e.change,
        subject: e.subject ?? null,
      });
    },
    /** A new commit: updatedAt moves and the checks start again. */
    push(name: string, number: number) {
      const pr = prOf(name, number);
      touch(pr);
      pr.headOid = createHash("sha1").update(`${pr.headOid}:push:${nextId++}`).digest("hex");
      pr.rollup = "PENDING";
      pr.counts = [
        {
          state: "IN_PROGRESS",
          count: Math.max(
            1,
            pr.counts.reduce((n, c) => n + c.count, 0),
          ),
        },
      ];
    },
    /** Checks change; updatedAt stays, as on GitHub. */
    checks(name: string, number: number, rollup: Rollup | null, counts?: Record<string, number>) {
      const pr = prOf(name, number);
      pr.rollup = rollup;
      pr.counts = Object.entries(counts ?? {}).map(([state, count]) => ({ state, count }));
    },
    review(name: string, number: number, kind: ReviewKind, decision: FakePr["decision"] = null) {
      const pr = prOf(name, number);
      touch(pr);
      pr.decision = decision;
      pr.opinions =
        kind === "approved"
          ? ["APPROVED"]
          : kind === "changesRequested"
            ? ["CHANGES_REQUESTED"]
            : [];
      pr.requests = kind === "requested" ? 1 : 0;
    },
    /** A review is asked of `who` (a login, or `team:<slug>`); updatedAt moves, as on GitHub. */
    requestReview(name: string, number: number, who: string) {
      const pr = prOf(name, number);
      touch(pr);
      if (!pr.asked.includes(who)) pr.asked.push(who);
    },
    /** `who` gave their review (or the request was taken back): no longer asked. */
    dropRequest(name: string, number: number, who: string) {
      const pr = prOf(name, number);
      touch(pr);
      pr.asked = pr.asked.filter((a) => a !== who);
    },
    /** pulls' searches answer null with an error (true), or answer again (false). */
    failSearches(on: boolean) {
      searchesFail = on;
    },
    /** The signed-in account is in this team. */
    joinTeam(slug: string) {
      teams.add(slug);
    },
    retitle(name: string, number: number, title: string) {
      const pr = prOf(name, number);
      touch(pr);
      pr.title = title;
    },
    ready(name: string, number: number) {
      const pr = prOf(name, number);
      touch(pr);
      pr.draft = false;
    },
    merge(name: string, number: number, at?: number) {
      const pr = prOf(name, number);
      if (at === undefined) touch(pr);
      else pr.updatedAt = at;
      pr.state = "MERGED";
      pr.mergedAt = pr.closedAt = pr.updatedAt;
    },
    close(name: string, number: number, at?: number) {
      const pr = prOf(name, number);
      if (at === undefined) touch(pr);
      else pr.updatedAt = at;
      pr.state = "CLOSED";
      pr.closedAt = pr.updatedAt;
    },
    /** The PR is gone from GitHub (deleted): neither listed nor found by id. */
    remove(name: string, number: number) {
      prOf(name, number);
      repoOf(name).prs.delete(number);
    },
    /** The account gh reads with, and where its sign-in comes from (e.g. "GITHUB_TOKEN"). */
    signIn(as: string, from: string | null = null) {
      login = as;
      source = from;
    },
    missing: () => void (mode = { kind: "missing" }),
    signedOut: () => void (mode = { kind: "signedOut" }),
    noAccess: () => void (mode = { kind: "noAccess" }),
    sso: () => void (mode = { kind: "sso" }),
    rateLimited: (resetAt: number, retryAfter?: number) =>
      void (mode = { kind: "rateLimited", resetAt, retryAfter }),
    networkDown: () => void (mode = { kind: "networkDown" }),
    /** Everything answers again. */
    restore: () => void (mode = { kind: "ok" }),
  };
}

export type FakeGitHub = ReturnType<typeof fakeGitHub>;

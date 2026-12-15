// The only place pulls writes to GitHub (ADR 0009, ticket-page.md 8): a fixed list of GraphQL
// mutations, sent through the person's own `gh` as `gh api graphql -i -f query=<document>`
// with every value a `-f` variable, never written into the document. The read path
// (gh.ts's graphql()) keeps refusing any mutation. The verbs that call these are the
// person's alone (`agents: false`, verbs/write.ts).

import {
  answerOf,
  callGh,
  errorsRefusal,
  GhError,
  refusal,
  type GraphQLError,
  type Runner,
} from "./gh.ts";

/** Every mutation pulls may send, by name. Nothing else is ever sent as a mutation. */
export const MUTATIONS = {
  comment: `mutation PullsComment($id: ID!, $body: String!) {
  addComment(input: { subjectId: $id, body: $body }) { commentEdge { node { url } } }
}`,
  reply: `mutation PullsReply($thread: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $thread, body: $body }) { comment { url } }
}`,
  resolve: `mutation PullsResolve($thread: ID!) {
  resolveReviewThread(input: { threadId: $thread }) { thread { id isResolved } }
}`,
  unresolve: `mutation PullsUnresolve($thread: ID!) {
  unresolveReviewThread(input: { threadId: $thread }) { thread { id isResolved } }
}`,
  review: `mutation PullsReview($id: ID!, $event: PullRequestReviewEvent!, $body: String!, $commit: GitObjectID, $threads: [DraftPullRequestReviewThread]) {
  addPullRequestReview(input: { pullRequestId: $id, event: $event, body: $body, commitOID: $commit, threads: $threads }) { pullRequestReview { url state } }
}`,
  merge: `mutation PullsMerge($id: ID!, $method: PullRequestMergeMethod!, $head: GitObjectID!) {
  mergePullRequest(input: { pullRequestId: $id, mergeMethod: $method, expectedHeadOid: $head }) { pullRequest { state mergedAt url } }
}`,
} as const;

export type MutationName = keyof typeof MUTATIONS;

/** Each mutation's variables. */
export type MutationVariables = {
  comment: { id: string; body: string };
  reply: { thread: string; body: string };
  resolve: { thread: string };
  unresolve: { thread: string };
  review: {
    id: string;
    event: "APPROVE" | "REQUEST_CHANGES" | "COMMENT";
    body: string;
    /** The commit its line comments are on; null: the head. */
    commit: string | null;
    threads: DraftThread[];
  };
  merge: { id: string; method: "MERGE" | "SQUASH" | "REBASE"; head: string };
};

/** A line comment of a review, as GitHub's DraftPullRequestReviewThread takes it. */
export type DraftThread = {
  path: string;
  line: number;
  side: "LEFT" | "RIGHT";
  startLine?: number;
  startSide?: "LEFT" | "RIGHT";
  body: string;
};

/**
 * Mutations whose variables go as one JSON body on gh's standard input (`--input -`), not as
 * `-f` fields: a review's line comments are objects, and can overflow an argument's limit.
 */
const ON_STDIN: ReadonlySet<MutationName> = new Set(["review"]);

type Thread = { thread: { id: string; isResolved: boolean } | null } | null;
/** What GitHub answers to each, under `data`. */
export type MutationAnswers = {
  comment: { addComment: { commentEdge: { node: { url: string } | null } | null } | null };
  reply: { addPullRequestReviewThreadReply: { comment: { url: string } | null } | null };
  resolve: { resolveReviewThread: Thread };
  unresolve: { unresolveReviewThread: Thread };
  review: {
    addPullRequestReview: { pullRequestReview: { url: string; state: string } | null } | null;
  };
  merge: {
    mergePullRequest: {
      pullRequest: { state: string; mergedAt: string | null; url: string } | null;
    } | null;
  };
};

/** The variable names each document declares, in order: nothing else is passed. */
const NAMES: { [K in MutationName]: readonly (keyof MutationVariables[K])[] } = {
  comment: ["id", "body"],
  reply: ["thread", "body"],
  resolve: ["thread"],
  unresolve: ["thread"],
  review: ["id", "event", "body", "commit", "threads"],
  merge: ["id", "method", "head"],
};

/** GitHub answered and refused the write (e.g. "Head branch was modified"): its own words. */
export class GitHubRefused extends Error {}

/**
 * Sends the one mutation `name` with its variables through `gh api graphql`, and gives
 * GitHub's answer. Throws a GhError when GitHub can't be reached or refuses the call as a
 * whole (signed out, rate limited, SSO), and GitHubRefused with GitHub's message when the
 * mutation itself was refused. `now` is epoch ms.
 */
export async function mutate<K extends MutationName>(
  gh: Runner,
  name: K,
  variables: MutationVariables[K],
  now: number,
): Promise<MutationAnswers[K]> {
  const document = MUTATIONS[name];
  if (!document) throw new Error(`pulls has no mutation ${String(name)}`);
  let result;
  if (ON_STDIN.has(name)) {
    // `--input -`: the whole request body from stdin; gh would move any -f field to the URL.
    const picked = Object.fromEntries(NAMES[name].map((key) => [key, variables[key]]));
    const body = JSON.stringify({ query: document, variables: picked });
    result = await callGh(gh, ["api", "graphql", "-i", "--input", "-"], body);
  } else {
    const args = ["api", "graphql", "-i", "-f", `query=${document}`];
    for (const key of NAMES[name]) {
      const value = variables[key];
      if (typeof value !== "string") throw new Error(`${String(name)} needs ${String(key)}`);
      // -f: a string as typed; -F would read `@file` and turn `true` or `12` into JSON.
      args.push("-f", `${String(key)}=${value}`);
    }
    result = await callGh(gh, args);
  }
  const { status, headers, json } = answerOf<{
    data?: MutationAnswers[K] | null;
    errors?: GraphQLError[];
    message?: string;
  }>(result);
  refusal(status, headers, json?.message, now);
  const errors = json?.errors ?? [];
  errorsRefusal(errors, headers, now);
  // GitHub failing on its side (a 5xx, or its timeout answer) may have stored the write
  // anyway: never "refused", so the person reads the PR again rather than posting twice.
  const timedOut = errors.some(
    (e) => !e.type && /timeout|something went wrong/i.test(e.message ?? ""),
  );
  if ((status !== null && status >= 500) || timedOut) {
    const detail = timedOut ? "GitHub timed out" : `HTTP ${status}`;
    throw new GhError({ kind: "network", detail });
  }
  // An error beside the mutation's own answer: it may well have happened, so never "refused".
  if (errors.length > 0 && Object.values(json?.data ?? {}).some((v) => v !== null)) {
    throw new GhError({ kind: "network", detail: errors[0]?.message ?? "an unclear answer" });
  }
  if (errors.length > 0) {
    throw new GitHubRefused(errors[0]?.message || "GitHub refused it without saying why.");
  }
  // GitHub answered with an error status: it refused, and said why (or at least the status).
  if (status !== null && status >= 400) {
    throw new GitHubRefused(json?.message || `HTTP ${status}`);
  }
  // No answer that can be read: whether the write happened isn't known.
  if (status === null || !json?.data) {
    const detail = json?.message ?? (status ? `HTTP ${status}` : result.stderr.trim());
    throw new GhError({ kind: "network", detail: detail || `gh exited with ${result.code}` });
  }
  return json.data;
}

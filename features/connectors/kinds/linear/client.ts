// The Linear client (docs/specs/linear.md 5, 9, 13): the fixed set of GraphQL
// documents linear sends, over an injected `fetch`. Queries read; slice 2 adds
// two mutations, `issueUpdate` and `commentCreate` (write-back), which only
// the Linear kind's `push` and `comments.create` send.
//
// The key: it arrives wrapped (`reveal()`), is put in the Authorization
// header (bare, no `Bearer`: a personal API key) and nowhere else. Nothing
// this module throws or returns holds it: what `fetch` throws is replaced by
// a fixed sentence, and text that came from Linear is scrubbed of the key.

import { z } from "zod";
import { ConnectorError, type Fetch, type Secret as Key } from "../../engine/kind.ts";

export const ENDPOINT = "https://api.linear.app/graphql";

export type { Fetch, Key };

/** What the rate-limit headers of an answer said; null where a header was absent. */
export type Rate = {
  limit: number | null;
  remaining: number | null;
  /** When the hour's allowance resets (epoch ms). */
  resetAt: number | null;
  complexity: number | null;
};

// The values a mapping may read (catalogue.ts) are these leaves; adding one is a line here
// and one there (docs/specs/ticket-integrations.md 3.2).
const ISSUE_FIELDS = `id identifier title description url priority priorityLabel estimate
  createdAt updatedAt archivedAt trashed dueDate branchName
  assignee { id name }
  creator { name }
  labels(first: 10) { nodes { name } }
  state { id name type }
  team { id key name }
  project { name }
  cycle { name number }
  parent { identifier }`;

const COMMENT_FIELDS = `id body createdAt updatedAt issue { id }
  user { name } externalUser { name } botActor { name }`;

/** The documents linear sends, by operation name. */
export const QUERIES = {
  Viewer: `query Viewer { viewer { id name } organization { id name urlKey } }`,
  Teams: `query Teams {
  teams(first: 100) { nodes { id key name states(first: 50) { nodes { id name type position } } } }
}`,
  Issues: `query Issues($filter: IssueFilter, $first: Int!, $after: String, $includeArchived: Boolean, $orderBy: PaginationOrderBy) {
  issues(filter: $filter, first: $first, after: $after, includeArchived: $includeArchived, orderBy: $orderBy) {
    nodes { ${ISSUE_FIELDS} }
    pageInfo { hasNextPage endCursor }
  }
}`,
  Comments: `query Comments($filter: CommentFilter, $first: Int!, $after: String) {
  comments(filter: $filter, first: $first, after: $after) {
    nodes { ${COMMENT_FIELDS} }
    pageInfo { hasNextPage endCursor }
  }
}`,
  IssueUpdate: `mutation IssueUpdate($id: String!, $input: IssueUpdateInput!) {
  issueUpdate(id: $id, input: $input) { success issue { ${ISSUE_FIELDS} } }
}`,
  CommentCreate: `mutation CommentCreate($input: CommentCreateInput!) {
  commentCreate(input: $input) { success comment { ${COMMENT_FIELDS} } }
}`,
} as const;
/** The documents that write; the check script sends none of them. */
export const MUTATIONS = ["IssueUpdate", "CommentCreate"] as const;
export type Operation = keyof typeof QUERIES;

const State = z.object({
  id: z.string(),
  name: z.string(),
  // A plain string in Linear's schema: a type not known here must not break anything.
  type: z.string(),
  position: z.number().nullish(),
});
export type LinearState = z.infer<typeof State>;

export const Issue = z.object({
  id: z.string(),
  identifier: z.string(),
  title: z.string(),
  description: z.string().nullish(),
  url: z.string(),
  priority: z.number().nullish(),
  priorityLabel: z.string().nullish(),
  estimate: z.number().nullish(),
  createdAt: z.string().nullish(),
  updatedAt: z.string(),
  archivedAt: z.string().nullish(),
  trashed: z.boolean().nullish(),
  dueDate: z.string().nullish(),
  branchName: z.string().nullish(),
  assignee: z.object({ id: z.string(), name: z.string() }).nullish(),
  creator: z.object({ name: z.string() }).nullish(),
  labels: z.object({ nodes: z.array(z.object({ name: z.string() })) }).nullish(),
  state: State.omit({ position: true }),
  team: z.object({ id: z.string(), key: z.string(), name: z.string().nullish() }),
  project: z.object({ name: z.string() }).nullish(),
  cycle: z.object({ name: z.string().nullish(), number: z.number().nullish() }).nullish(),
  parent: z.object({ identifier: z.string() }).nullish(),
});
export type Issue = z.infer<typeof Issue>;

const Name = z.object({ name: z.string() }).nullish();
export const LinearComment = z.object({
  id: z.string(),
  body: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  issue: z.object({ id: z.string() }).nullish(),
  user: Name,
  externalUser: Name,
  botActor: Name,
});
export type LinearComment = z.infer<typeof LinearComment>;

/** The shape each operation's `data` must have; the check script prints where one differs. */
export const SHAPES = {
  Viewer: z.object({
    viewer: z.object({ id: z.string(), name: z.string() }),
    organization: z.object({ id: z.string(), name: z.string(), urlKey: z.string() }),
  }),
  Teams: z.object({
    teams: z.object({
      nodes: z.array(
        z.object({
          id: z.string(),
          key: z.string(),
          name: z.string(),
          states: z.object({ nodes: z.array(State) }),
        }),
      ),
    }),
  }),
  Issues: z.object({
    issues: z.object({
      nodes: z.array(Issue),
      pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullish() }),
    }),
  }),
  Comments: z.object({
    comments: z.object({
      nodes: z.array(LinearComment),
      pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullish() }),
    }),
  }),
  IssueUpdate: z.object({
    issueUpdate: z.object({ success: z.boolean(), issue: Issue.nullish() }),
  }),
  CommentCreate: z.object({
    commentCreate: z.object({ success: z.boolean(), comment: LinearComment.nullish() }),
  }),
} satisfies Record<Operation, z.ZodType>;

export type Data<O extends Operation> = z.infer<(typeof SHAPES)[O]>;

const num = (value: string | null): number | null => {
  if (value === null || value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

type GraphQLError = { message?: unknown; extensions?: { code?: unknown; type?: unknown } };

const codeOf = (e: GraphQLError) =>
  [e.extensions?.code, e.extensions?.type].filter((c) => typeof c === "string").join(" ");

/**
 * Sends one query. Resolves with the checked data and the rate headers;
 * rejects with a ConnectorError whose message holds no part of the key.
 * `raw` skips the shape check (the check script reports shapes itself).
 */
export async function request<O extends Operation>(
  fetch: Fetch,
  key: Key,
  operation: O,
  variables: Record<string, unknown>,
  now: () => number,
  raw = false,
): Promise<{ data: Data<O>; rate: Rate }> {
  // Linear's own words, never holding the key (it would only be there if Linear echoed it).
  const scrub = (text: string) => text.replaceAll(key.reveal(), "[secret]").slice(0, 200);
  let response: Awaited<ReturnType<Fetch>>;
  let text: string;
  try {
    response = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: key.reveal() },
      body: JSON.stringify({ query: QUERIES[operation], variables, operationName: operation }),
    });
    text = await response.text();
  } catch {
    // What fetch throws is dropped whole: its text is not ours to vouch for.
    throw new ConnectorError("network", "Linear can't be reached");
  }
  const rate: Rate = {
    limit: num(response.headers.get("X-RateLimit-Requests-Limit")),
    remaining: num(response.headers.get("X-RateLimit-Requests-Remaining")),
    resetAt: num(response.headers.get("X-RateLimit-Requests-Reset")),
    complexity: num(response.headers.get("X-Complexity")),
  };
  let body: { data?: unknown; errors?: GraphQLError[] } | undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null) body = parsed;
  } catch {
    // Not JSON: judged by the status below.
  }
  const errors = Array.isArray(body?.errors) ? body.errors : [];
  const codes = errors.map(codeOf).join(" ").toUpperCase();

  if (response.status === 401 || codes.includes("AUTHENTICATION")) {
    throw new ConnectorError("key", "Linear refused the key");
  }
  if (response.status === 429 || codes.includes("RATELIMITED")) {
    const after = num(response.headers.get("Retry-After"));
    const retryAt = after !== null ? now() + after * 1000 : (rate.resetAt ?? undefined);
    throw new ConnectorError("rate", "Linear's rate limit", retryAt);
  }
  if (response.status >= 500) {
    throw new ConnectorError("network", `Linear answered with an error (HTTP ${response.status})`);
  }
  if (errors.length > 0) {
    const first = errors[0]?.message;
    throw new ConnectorError(
      "source",
      `Linear answered with an error: ${typeof first === "string" ? scrub(first) : "no message"}`,
    );
  }
  if (response.status !== 200 || !body || body.data === undefined || body.data === null) {
    throw new ConnectorError(
      "source",
      `Linear's answer couldn't be read (HTTP ${response.status})`,
    );
  }
  if (raw) return { data: body.data as Data<O>, rate };
  const checked = SHAPES[operation].safeParse(body.data);
  if (!checked.success) {
    throw new ConnectorError(
      "source",
      `Linear's answer to ${operation} isn't what dev-hub expects ` +
        `(${checked.error.issues[0]?.path.join(".") ?? "its shape"})`,
    );
  }
  return { data: checked.data as Data<O>, rate };
}

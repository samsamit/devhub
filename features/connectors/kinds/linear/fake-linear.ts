// An in-memory Linear behind the `fetch` signature the client takes
// (docs/specs/linear.md 12.1), so tests and `pnpm demo` run with no network.
// It is not a GraphQL engine: it answers the fixed operations linear sends
// (client.ts `QUERIES`), by operation name and variables, over the teams,
// states and issues it holds, on its own clock. It models what the design
// depends on: the bare `Authorization` header (a `Bearer` key is refused),
// `updatedAt` moving on every change, paging by `first` and `after`,
// `includeArchived`, archive, trash, restore, a move to another team, an
// issue removed for good, the rate-limit headers, and each failure the poller
// handles. Slice 2 adds comments (and their changed-since query), the two
// mutations write-back sends (`issueUpdate`, `commentCreate`), and a key
// that may read but not write. Where Linear's documentation is silent it encodes the spec's guess
// (section 13), which the owner's checklist (12.3) checks on a real workspace.

import type { Fetch } from "./client.ts";

type User = { id: string; name: string };
type State = { id: string; name: string; type: string; position: number };
type Team = { id: string; key: string; name: string; states: State[]; seq: number };
export type FakeIssue = {
  id: string;
  identifier: string;
  title: string;
  description: string | null;
  teamId: string;
  stateId: string;
  assigneeId: string | null;
  labels: string[];
  priority: number;
  estimate: number | null;
  creatorId: string | null;
  project: string | null;
  cycle: number | null;
  parent: string | null;
  dueDate: string | null;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
  trashed: boolean;
};

export type FakeComment = {
  id: string;
  issueId: string;
  body: string;
  /** Who wrote it: a user's name, or an integration's (`botActor`). */
  author: { kind: "user" | "external" | "bot"; name: string };
  createdAt: number;
  updatedAt: number;
};

/** A failure the next requests meet, for the poller's backoff (spec 5.2). */
export type FakeFailure =
  | "network" // fetch throws, as with no connection
  | "server" // HTTP 503
  | "rate" // HTTP 429 with Retry-After
  | "errors" // HTTP 200 with an `errors` array
  | "refused"; // HTTP 400 with AUTHENTICATION_ERROR, as for a revoked key

const PRIORITY = ["No priority", "Urgent", "High", "Medium", "Low"];

/** A team's default workflow, with the types Linear uses (spec 13 lists them as a guess). */
const DEFAULT_STATES: Omit<State, "id">[] = [
  { name: "Triage", type: "triage", position: 0 },
  { name: "Backlog", type: "backlog", position: 0 },
  { name: "Todo", type: "unstarted", position: 0 },
  { name: "In Progress", type: "started", position: 0 },
  { name: "In Review", type: "started", position: 1 },
  { name: "Done", type: "completed", position: 0 },
  { name: "Canceled", type: "canceled", position: 0 },
  { name: "Duplicate", type: "duplicate", position: 1 },
];

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => {
  const all = new Map(Object.entries({ "content-type": "application/json", ...headers }));
  return {
    status,
    headers: { get: (name: string) => all.get(name.toLowerCase()) ?? all.get(name) ?? null },
    text: async () => JSON.stringify(body),
  };
};

export function createFakeLinear(
  options: {
    /** Linear's clock (epoch ms); tests pass the one the poller runs on. */
    now?: () => number;
    org?: { id: string; name: string; urlKey: string };
  } = {},
) {
  const now = options.now ?? (() => Date.now());
  const org = options.org ?? {
    id: "0f6b6c1e-7a3d-4a52-9d1e-5b0c2a9e4f01",
    name: "Acme",
    urlKey: "acme",
  };
  let seq = 0;
  const uuid = () => {
    seq += 1;
    return `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`;
  };
  /** Keys Linear accepts, each acting as its user. */
  const keys = new Map<string, User>();
  const users = new Map<string, User>();
  const teams = new Map<string, Team>();
  const issues = new Map<string, FakeIssue>();
  const comments = new Map<string, FakeComment>();
  /** Keys that may read but not write (a key limited to Read). */
  const readOnly = new Set<string>();
  let lastChange = 0;
  /** The next requests' failures in order; null lets one through. */
  const failures: (FakeFailure | null)[] = [];
  /** What the next answers' rate headers say. */
  const rate = { limit: 2_500, remaining: 2_500, resetAt: 0 };
  /** Teams the key can no longer see (a key narrowed to other teams). */
  const hidden = new Set<string>();
  /** Requests under way at once, and the most there ever were; `latency` holds each answer back. */
  const load = { inFlight: 0, most: 0, latency: 0 };
  /** Every request, as linear sent it (no key: only whether one was sent bare). */
  const requests: { operation: string; variables: Record<string, any>; bare: boolean }[] = [];

  /** A change's time: Linear's clock, always after the last change. */
  const stamp = () => {
    lastChange = Math.max(now(), lastChange + 1);
    return lastChange;
  };

  const teamOf = (keyOrId: string) => {
    const team = teams.get(keyOrId) ?? [...teams.values()].find((t) => t.key === keyOrId);
    if (!team) throw new Error(`the fake Linear has no team ${keyOrId}`);
    return team;
  };
  const issueOf = (idOrIdentifier: string) => {
    const issue =
      issues.get(idOrIdentifier) ??
      [...issues.values()].find((i) => i.identifier === idOrIdentifier);
    if (!issue) throw new Error(`the fake Linear has no issue ${idOrIdentifier}`);
    return issue;
  };
  const stateOf = (team: Team, name: string) => {
    const state = team.states.find((s) => s.name === name);
    if (!state) throw new Error(`team ${team.key} has no state ${name}`);
    return state;
  };

  function issueNode(issue: FakeIssue) {
    const team = teams.get(issue.teamId)!;
    const state = team.states.find((s) => s.id === issue.stateId)!;
    const assignee = issue.assigneeId ? users.get(issue.assigneeId)! : null;
    return {
      id: issue.id,
      identifier: issue.identifier,
      title: issue.title,
      description: issue.description,
      url: `https://linear.app/${org.urlKey}/issue/${issue.identifier}`,
      priority: issue.priority,
      priorityLabel: PRIORITY[issue.priority] ?? "No priority",
      estimate: issue.estimate,
      createdAt: new Date(issue.createdAt).toISOString(),
      updatedAt: new Date(issue.updatedAt).toISOString(),
      dueDate: issue.dueDate,
      branchName: `${(assignee?.name.split(" ")[0] ?? "dev").toLowerCase()}/${issue.identifier.toLowerCase()}`,
      creator: issue.creatorId ? { name: users.get(issue.creatorId)!.name } : null,
      project: issue.project ? { name: issue.project } : null,
      cycle: issue.cycle === null ? null : { name: null, number: issue.cycle },
      parent: issue.parent ? { identifier: issue.parent } : null,
      archivedAt: issue.archivedAt === null ? null : new Date(issue.archivedAt).toISOString(),
      trashed: issue.trashed ? true : null,
      assignee: assignee ? { id: assignee.id, name: assignee.name } : null,
      labels: { nodes: issue.labels.slice(0, 10).map((name) => ({ name })) },
      state: { id: state.id, name: state.name, type: state.type },
      team: { id: team.id, key: team.key, name: team.name },
    };
  }

  function commentNode(c: FakeComment) {
    const name = { name: c.author.name };
    return {
      id: c.id,
      body: c.body,
      createdAt: new Date(c.createdAt).toISOString(),
      updatedAt: new Date(c.updatedAt).toISOString(),
      issue: { id: c.issueId },
      user: c.author.kind === "user" ? name : null,
      externalUser: c.author.kind === "external" ? name : null,
      botActor: c.author.kind === "bot" ? name : null,
    };
  }

  /** The CommentFilter parts linear sends: changed since, and the issue by team or by id. */
  function commentMatches(c: FakeComment, filter: Record<string, any>): boolean {
    const issue = issues.get(c.issueId);
    if (!issue || hidden.has(issue.teamId)) return false;
    for (const [field, cond] of Object.entries(filter ?? {})) {
      const f = cond as Record<string, any>;
      switch (field) {
        case "updatedAt":
          if (f.gt !== undefined && !(c.updatedAt > Date.parse(f.gt))) return false;
          break;
        case "issue":
          if (f.team?.id?.eq !== undefined && issue.teamId !== f.team.id.eq) return false;
          if (f.id?.in !== undefined && !(f.id.in as string[]).includes(issue.id)) return false;
          break;
        default:
          throw new Error(`the fake Linear doesn't know the comment filter ${field}`);
      }
    }
    return true;
  }

  /** A page of a list, by `first` and `after` (the offset as a string). */
  function page<T, N>(all: T[], variables: Record<string, any>, node: (t: T) => N) {
    const first = Math.min(Number(variables.first ?? 50), 250);
    const start = variables.after ? Number(variables.after) : 0;
    const items = all.slice(start, start + first);
    const end = start + items.length;
    return {
      nodes: items.map(node),
      pageInfo: { hasNextPage: end < all.length, endCursor: items.length ? String(end) : null },
    };
  }

  /** What Linear answers a mutation with an error; thrown, answered as `errors`. */
  class Refusal extends Error {}

  function updateIssue(id: string, input: Record<string, any>) {
    const issue = issues.get(id) ?? [...issues.values()].find((i) => i.identifier === id);
    if (!issue || hidden.has(issue.teamId)) throw new Refusal("Entity not found: Issue");
    const team = teams.get(issue.teamId)!;
    for (const [field, value] of Object.entries(input)) {
      switch (field) {
        case "title":
          if (typeof value !== "string" || value.trim() === "") {
            throw new Refusal("title must not be empty");
          }
          issue.title = value;
          break;
        case "description":
          issue.description = value === "" ? null : (value as string | null);
          break;
        case "stateId": {
          const state = team.states.find((s) => s.id === value);
          if (!state) throw new Refusal("Entity not found: WorkflowState");
          issue.stateId = state.id;
          break;
        }
        case "priority":
          if (![0, 1, 2, 3, 4].includes(value as number)) throw new Refusal("invalid priority");
          issue.priority = value as number;
          break;
        case "estimate":
          issue.estimate = value as number | null;
          break;
        case "dueDate":
          issue.dueDate = value as string | null;
          break;
        default:
          throw new Error(`the fake Linear doesn't take ${field} in IssueUpdateInput`);
      }
    }
    issue.updatedAt = stamp();
    return { issueUpdate: { success: true, issue: issueNode(issue) } };
  }

  function createComment(input: Record<string, any>, viewer: User) {
    const issue = issues.get(String(input.issueId));
    if (!issue || hidden.has(issue.teamId)) throw new Refusal("Entity not found: Issue");
    const body = String(input.body ?? "");
    if (body.trim() === "") throw new Refusal("body must not be empty");
    // A repeated id answers with the comment it made (spec 13 lists this as a guess).
    const known = input.id ? comments.get(String(input.id)) : undefined;
    if (known) return { commentCreate: { success: true, comment: commentNode(known) } };
    const at = stamp();
    const comment: FakeComment = {
      id: input.id ? String(input.id) : uuid(),
      issueId: issue.id,
      body,
      author: { kind: "user", name: viewer.name },
      createdAt: at,
      updatedAt: at,
    };
    comments.set(comment.id, comment);
    return { commentCreate: { success: true, comment: commentNode(comment) } };
  }

  /** The IssueFilter parts linear sends (sync.ts); anything else is refused loudly. */
  function matches(issue: FakeIssue, filter: Record<string, any>, viewer: User): boolean {
    for (const [field, cond] of Object.entries(filter ?? {})) {
      const c = cond as Record<string, any>;
      switch (field) {
        case "team":
          if (c.id?.eq !== undefined && issue.teamId !== c.id.eq) return false;
          break;
        case "id":
          if (c.eq !== undefined && issue.id !== c.eq) return false;
          if (c.in !== undefined && !(c.in as string[]).includes(issue.id)) return false;
          break;
        case "updatedAt":
          if (c.gt !== undefined && !(issue.updatedAt > Date.parse(c.gt))) return false;
          break;
        case "state": {
          const type = teams.get(issue.teamId)!.states.find((s) => s.id === issue.stateId)!.type;
          if (c.type?.nin !== undefined && (c.type.nin as string[]).includes(type)) return false;
          if (c.type?.eq !== undefined && type !== c.type.eq) return false;
          break;
        }
        case "assignee":
          if (c.isMe?.eq === true && issue.assigneeId !== viewer.id) return false;
          break;
        case "labels": {
          const wanted = String(c.some?.name?.eqIgnoreCase ?? "").toLowerCase();
          if (!issue.labels.some((l) => l.toLowerCase() === wanted)) return false;
          break;
        }
        default:
          throw new Error(`the fake Linear doesn't know the filter ${field}`);
      }
    }
    return true;
  }

  function answer(operation: string, variables: Record<string, any>, viewer: User) {
    switch (operation) {
      case "Viewer":
        return { viewer: { id: viewer.id, name: viewer.name }, organization: org };
      case "Teams":
        return {
          teams: {
            nodes: [...teams.values()]
              .filter((t) => !hidden.has(t.id))
              .map((t) => ({
                id: t.id,
                key: t.key,
                name: t.name,
                states: { nodes: t.states.map((s) => ({ ...s })) },
              })),
          },
        };
      case "Issues": {
        const all = [...issues.values()]
          .filter((i) => !hidden.has(i.teamId))
          .filter((i) => variables.includeArchived === true || (!i.archivedAt && !i.trashed))
          .filter((i) => matches(i, variables.filter, viewer))
          .toSorted((a, b) => a.updatedAt - b.updatedAt || a.id.localeCompare(b.id));
        // Linear's `orderBy: updatedAt` puts the latest first; without it the fake keeps the oldest first.
        if (variables.orderBy === "updatedAt") all.reverse();
        const first = Math.min(Number(variables.first ?? 50), 250);
        const start = variables.after ? Number(variables.after) : 0;
        const page = all.slice(start, start + first);
        const end = start + page.length;
        return {
          issues: {
            nodes: page.map(issueNode),
            pageInfo: {
              hasNextPage: end < all.length,
              endCursor: page.length ? String(end) : null,
            },
          },
        };
      }
      case "Comments": {
        const all = [...comments.values()]
          .filter((c) => commentMatches(c, variables.filter))
          .toSorted((a, b) => a.updatedAt - b.updatedAt || a.id.localeCompare(b.id));
        return { comments: page(all, variables, commentNode) };
      }
      case "IssueUpdate":
        return updateIssue(String(variables.id), variables.input ?? {});
      case "CommentCreate":
        return createComment(variables.input ?? {}, viewer);
      default:
        throw new Error(`the fake Linear doesn't answer ${operation}`);
    }
  }

  const fetch: Fetch = async (url, init) => {
    load.most = Math.max(load.most, ++load.inFlight);
    try {
      if (load.latency > 0) await new Promise((r) => setTimeout(r, load.latency));
      return await answerRequest(url, init);
    } finally {
      load.inFlight--;
    }
  };

  const answerRequest: Fetch = async (url, init) => {
    if (url !== "https://api.linear.app/graphql") throw new Error(`unexpected URL ${url}`);
    const body = JSON.parse(init.body) as {
      operationName: string;
      query: string;
      variables: Record<string, any>;
    };
    const mutation = /^\s*mutation\b/.test(body.query);
    const auth = init.headers.Authorization ?? "";
    requests.push({
      operation: body.operationName,
      variables: body.variables,
      bare: !auth.startsWith("Bearer "),
    });
    const failure = failures.shift();
    if (failure === "network") throw new TypeError(`fetch failed (${auth})`);
    const headers = {
      "x-ratelimit-requests-limit": String(rate.limit),
      "x-ratelimit-requests-remaining": String(rate.remaining),
      "x-ratelimit-requests-reset": String(rate.resetAt || now() + 3_600_000),
      "x-complexity": "120",
    };
    if (failure === "server") return json(503, { message: "unavailable" }, headers);
    if (failure === "rate") {
      return json(
        429,
        { errors: [{ message: "Rate limit exceeded", extensions: { code: "RATELIMITED" } }] },
        { ...headers, "retry-after": "120" },
      );
    }
    if (failure === "errors") {
      return json(
        200,
        { data: null, errors: [{ message: `Something broke for ${auth}` }] },
        headers,
      );
    }
    const viewer = keys.get(auth);
    if (failure === "refused" || !viewer) {
      return json(
        400,
        {
          errors: [
            {
              message: "Authentication required, not authenticated",
              extensions: { type: "authentication error", code: "AUTHENTICATION_ERROR" },
            },
          ],
        },
        headers,
      );
    }
    rate.remaining = Math.max(rate.remaining - 1, 0);
    if (mutation && readOnly.has(auth)) {
      return json(
        200,
        {
          data: null,
          errors: [
            {
              message: "Forbidden: this API key has read-only access",
              extensions: { code: "FORBIDDEN", type: "forbidden" },
            },
          ],
        },
        headers,
      );
    }
    try {
      return json(200, { data: answer(body.operationName, body.variables ?? {}, viewer) }, headers);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return json(
        200,
        { data: null, errors: [{ message: error.message, extensions: { code: "INVALID_INPUT" } }] },
        headers,
      );
    }
  };

  return {
    fetch,
    org,
    load,
    /** The key no longer sees this team: Teams leaves it out, and its issues aren't returned. */
    hideTeam: (key: string) => void hidden.add(teamOf(key).id),
    requests,
    rate,
    /** Linear accepts this key from now on, acting as the user named. Returns the user. */
    addKey(key: string, name = "Ann Example"): User {
      const user = [...users.values()].find((u) => u.name === name) ?? { id: uuid(), name };
      users.set(user.id, user);
      keys.set(key, user);
      return user;
    },
    /** The key may read but no longer write (limited to Read). */
    readOnly: (key: string) => void readOnly.add(key),
    /** A comment written in Linear: by a user's name, or an integration's. */
    addComment(
      issue: string,
      body: string,
      author: { kind?: FakeComment["author"]["kind"]; name: string } = { name: "Bob Builder" },
    ): FakeComment {
      const at = stamp();
      const comment: FakeComment = {
        id: uuid(),
        issueId: issueOf(issue).id,
        body,
        author: { kind: author.kind ?? "user", name: author.name },
        createdAt: at,
        updatedAt: at,
      };
      comments.set(comment.id, comment);
      return comment;
    },
    editComment(id: string, body: string): void {
      const found = comments.get(id);
      if (!found) throw new Error(`the fake Linear has no comment ${id}`);
      found.body = body;
      found.updatedAt = stamp();
    },
    /** An issue's comments, oldest first. */
    commentsOf: (issue: string) =>
      [...comments.values()]
        .filter((c) => c.issueId === issueOf(issue).id)
        .toSorted((a, b) => a.createdAt - b.createdAt),
    /** The key is revoked: Linear refuses it from now on. */
    revoke: (key: string) => void keys.delete(key),
    addUser(name: string): User {
      const user = { id: uuid(), name };
      users.set(user.id, user);
      return user;
    },
    addTeam(key: string, name: string, states: Omit<State, "id">[] = DEFAULT_STATES): Team {
      const team: Team = {
        id: uuid(),
        key,
        name,
        states: states.map((s) => ({ ...s, id: uuid() })),
        seq: 0,
      };
      teams.set(team.id, team);
      return team;
    },
    /** A state added to a team's workflow; no issue's `updatedAt` moves. */
    addState(teamKey: string, state: Omit<State, "id">): void {
      teamOf(teamKey).states.push({ ...state, id: uuid() });
    },
    renameState(teamKey: string, from: string, to: string): void {
      stateOf(teamOf(teamKey), from).name = to;
    },
    addIssue(
      teamKey: string,
      fields: {
        title: string;
        state?: string;
        description?: string | null;
        assignee?: User | null;
        labels?: string[];
        priority?: number;
        estimate?: number | null;
        creator?: User | null;
        project?: string | null;
        cycle?: number | null;
        parent?: string | null;
        dueDate?: string | null;
      },
    ): FakeIssue {
      const team = teamOf(teamKey);
      team.seq += 1;
      const issue: FakeIssue = {
        id: uuid(),
        identifier: `${team.key}-${team.seq}`,
        title: fields.title,
        description: fields.description ?? null,
        teamId: team.id,
        stateId: stateOf(team, fields.state ?? "Todo").id,
        assigneeId: fields.assignee?.id ?? null,
        labels: fields.labels ?? [],
        priority: fields.priority ?? 0,
        estimate: fields.estimate ?? null,
        creatorId: fields.creator?.id ?? null,
        project: fields.project ?? null,
        cycle: fields.cycle ?? null,
        parent: fields.parent ?? null,
        dueDate: fields.dueDate ?? null,
        createdAt: now(),
        updatedAt: stamp(),
        archivedAt: null,
        trashed: false,
      };
      issues.set(issue.id, issue);
      return issue;
    },
    /** A teammate's edit in Linear: `updatedAt` moves. */
    edit(
      issue: string,
      patch: Partial<{
        title: string;
        state: string;
        description: string | null;
        assignee: User | null;
        labels: string[];
        priority: number;
        project: string | null;
      }>,
    ): void {
      const found = issueOf(issue);
      const team = teams.get(found.teamId)!;
      if (patch.title !== undefined) found.title = patch.title;
      if (patch.state !== undefined) found.stateId = stateOf(team, patch.state).id;
      if (patch.description !== undefined) found.description = patch.description;
      if (patch.assignee !== undefined) found.assigneeId = patch.assignee?.id ?? null;
      if (patch.labels !== undefined) found.labels = patch.labels;
      if (patch.priority !== undefined) found.priority = patch.priority;
      if (patch.project !== undefined) found.project = patch.project;
      found.updatedAt = stamp();
    },
    /** Deleted: in Linear's trash (spec 13's guess: it moves `updatedAt`, returned with includeArchived). */
    trash(issue: string): void {
      const found = issueOf(issue);
      found.trashed = true;
      found.updatedAt = stamp();
    },
    restore(issue: string): void {
      const found = issueOf(issue);
      found.trashed = false;
      found.updatedAt = stamp();
    },
    archive(issue: string): void {
      const found = issueOf(issue);
      found.archivedAt = now();
      found.updatedAt = stamp();
    },
    /** Moved to another team: a new identifier, and the old team's query no longer has it. */
    move(issue: string, teamKey: string): void {
      const found = issueOf(issue);
      const team = teamOf(teamKey);
      team.seq += 1;
      found.teamId = team.id;
      found.identifier = `${team.key}-${team.seq}`;
      found.stateId = team.states.find((s) => s.type === "unstarted")?.id ?? team.states[0]!.id;
      found.updatedAt = stamp();
    },
    /** Removed for good (30 days after the trash): Linear returns nothing for it. */
    purge: (issue: string) => void issues.delete(issueOf(issue).id),
    issue: issueOf,
    team: teamOf,
    /** The next requests meet these failures, one each, in order; null lets one through. */
    fail(...next: (FakeFailure | null)[]): void {
      failures.push(...next);
    },
  };
}

export type FakeLinear = ReturnType<typeof createFakeLinear>;

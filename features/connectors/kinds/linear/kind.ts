// Linear as a kind (connectors.md 3, 5; linear.md): a workspace's personal API
// key is the connection, a team is the target, an issue is a record. What
// Linear's own queries say (the entry rule in the first read, the cursor as
// Linear's `updatedAt`, the trash, team moves, state types, rate headers)
// stays in here; the engine sees records.

import {
  ConnectorError,
  type Conn,
  type Connector,
  type KindState,
  type Link,
  type SourceComment,
  type SourceRecord,
} from "../../engine/kind.ts";
import { CATALOGUE } from "./catalogue.ts";
import { request, type Data, type Issue, type LinearComment, type Operation } from "./client.ts";

const MINUTE = 60_000;
/** How often a link polls; the one constant to change if Linear objects (linear.md 17). */
export const POLL_MS = MINUTE;
/** While under a fifth of the hour's requests are left. */
export const SLOW_MS = 5 * MINUTE;
/** The cursor stays this far behind the latest change seen; re-reading it is harmless. */
const CURSOR_BACK_MS = 2_000;
/**
 * After the first sync the cursor starts no earlier than this far before the
 * machine's clock, so the first changed-since poll doesn't read the team's
 * whole history when the issues that entered are old.
 */
const FIRST_CURSOR_MS = 60 * MINUTE;
const ENTRY_PAGE = 25;
const PAGE = 50;
/** An issue that enters, or a thread first added, brings this many of its comments (linear.md 3.3). */
const ENTRY_COMMENTS = 20;

/** Linear's state types that close an issue; every other type, known or not, is open. */
export const DONE_TYPES = ["completed", "canceled", "duplicate"];
const categoryOf = (type: string) => (DONE_TYPES.includes(type) ? "done" : "open");
/** Workflow order by type (linear.md 3.1); a type not listed sorts after them. */
const TYPE_ORDER = ["triage", "backlog", "unstarted", "started", "completed", "canceled"];
const typeRank = (type: string) => {
  const rank = TYPE_ORDER.indexOf(type);
  return rank === -1 ? TYPE_ORDER.length : rank;
};

/** Linear's priority labels by number (0 is none). */
export const PRIORITY_LABELS = ["No priority", "Urgent", "High", "Medium", "Low"];

const iso = (ms: number) => new Date(ms).toISOString();
const oneLine = (text: string) => text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").trim();

/** The latest of these times, minus the margin; undefined for none. */
const cursorAfter = (stamps: readonly string[]): string | undefined => {
  const times = stamps.map((t) => Date.parse(t)).filter((t) => Number.isFinite(t));
  return times.length > 0 ? iso(Math.max(...times) - CURSOR_BACK_MS) : undefined;
};

/** A first cursor: the latest change seen, but no earlier than an hour before `started`. */
const firstCursor = (latest: string | undefined, started: number) => {
  const floor = iso(started - FIRST_CURSOR_MS);
  return latest && latest > floor ? latest : floor;
};

/** A team's states in workflow order (by type, then Linear's position). */
function orderStates(
  states: readonly { id: string; name: string; type: string; position?: number | null }[],
) {
  return states
    .map((s) => ({ ...s, position: s.position ?? 0 }))
    .toSorted((a, b) => typeRank(a.type) - typeRank(b.type) || a.position - b.position)
    .map((s): KindState => ({
      id: s.id,
      name: s.name,
      category: categoryOf(s.type),
      position: s.position,
    }));
}

export function createLinearKind(): Connector {
  /** Per connection: until when its key is short of requests (epoch ms). */
  const slowUntil = new Map<string, number>();

  /** One query, noting how much of the hour's allowance the key has left (linear.md 5.2). */
  async function ask<O extends Operation>(
    conn: Conn,
    operation: O,
    variables: Record<string, unknown> = {},
  ): Promise<Data<O>> {
    const key = await conn.secret();
    if (!key) throw new ConnectorError("key", "dev-hub holds no key for this connection");
    const { data, rate } = await request(conn.fetch, key, operation, variables, conn.now);
    if (rate.limit !== null && rate.remaining !== null) {
      if (rate.remaining < rate.limit / 5) {
        slowUntil.set(conn.id, rate.resetAt ?? conn.now() + 60 * MINUTE);
      } else slowUntil.delete(conn.id);
    }
    return data;
  }

  /** One page of an issues query, or every page of it when `after` is undefined. */
  async function issues(conn: Conn, filter: object, first: number, includeArchived: boolean) {
    const all: Issue[] = [];
    let after: string | null = null;
    for (let page = 0; page < 200; page++) {
      const data: Data<"Issues"> = await ask(conn, "Issues", {
        filter,
        first,
        after,
        includeArchived,
      });
      all.push(...data.issues.nodes);
      const info = data.issues.pageInfo;
      if (!info.hasNextPage || !info.endCursor) return all;
      after = info.endCursor;
    }
    throw new ConnectorError("source", "Linear returned too many pages");
  }

  async function commentsOf(conn: Conn, filter: object) {
    const all: LinearComment[] = [];
    let after: string | null = null;
    for (let page = 0; page < 200; page++) {
      const data: Data<"Comments"> = await ask(conn, "Comments", { filter, first: PAGE, after });
      all.push(...data.comments.nodes);
      const info = data.comments.pageInfo;
      if (!info.hasNextPage || !info.endCursor) return all;
      after = info.endCursor;
    }
    throw new ConnectorError("source", "Linear returned too many pages");
  }

  const ruleFilter = (link: Link) => ({
    ...(link.rule.whose === "me" ? { assignee: { isMe: { eq: true } } } : {}),
    ...(typeof link.rule.label === "string" && link.rule.label !== ""
      ? { labels: { some: { name: { eqIgnoreCase: link.rule.label } } } }
      : {}),
  });
  const openIn = (link: Link) => ({
    team: { id: { eq: link.target } },
    state: { type: { nin: DONE_TYPES } },
  });

  /** An issue as a record: the entry rule worked out, the trash and team moves as `gone`. */
  function record(conn: Conn, link: Link, issue: Issue): SourceRecord {
    const wanted = typeof link.rule.label === "string" ? link.rule.label.toLowerCase() : "";
    const matches =
      issue.trashed !== true &&
      !issue.archivedAt &&
      (link.rule.whose !== "me" || issue.assignee?.id === conn.learned.userId) &&
      (wanted === "" || (issue.labels?.nodes ?? []).some((l) => l.name.toLowerCase() === wanted));
    const gone: SourceRecord["gone"] =
      issue.team.id !== link.target
        ? { why: "moved", note: `Moved to ${issue.team.key} as ${issue.identifier}` }
        : issue.trashed === true
          ? { why: "deleted", note: "Deleted in Linear" }
          : undefined;
    const details: { label: string; value: string }[] = [];
    const add = (label: string, value: string | null | undefined) => {
      if (value && oneLine(value)) details.push({ label, value });
    };
    add("Assignee", issue.assignee?.name);
    // Priority 0 is "No priority".
    if (issue.priority) add("Priority", issue.priorityLabel ?? String(issue.priority));
    add("Labels", (issue.labels?.nodes ?? []).map((l) => oneLine(l.name)).join(", "));
    if (issue.estimate !== null && issue.estimate !== undefined)
      add("Estimate", String(issue.estimate));
    return {
      id: issue.id,
      version: issue.updatedAt,
      key: issue.identifier,
      url: issue.url,
      title: issue.title,
      state: { name: issue.state.name, category: categoryOf(issue.state.type) },
      matches,
      ...(gone ? { gone } : {}),
      // Flat, by catalogue name: the mapping reads each value as the catalogue says.
      data: Object.fromEntries(CATALOGUE.map((e) => [e.name, e.read(issue)])),
      details,
    };
  }

  const comment = (c: LinearComment): SourceComment => ({
    id: c.id,
    record: c.issue?.id ?? "",
    author: c.user?.name ?? c.externalUser?.name ?? c.botActor?.name ?? "Linear",
    at: c.createdAt,
    body: c.body,
  });

  /** A page token: Linear's own `after`, the latest `updatedAt` so far, and when the read began. */
  type Token = { after: string; latest?: string; started: number };

  return {
    kind: "linear",
    label: "Linear",
    noun: { one: "issue", many: "issues" },
    setup: [
      {
        name: "key",
        label: "Personal API key",
        type: "secret",
        required: true,
        help: "Made in Linear under Settings, Account, Security & Access; shown once.",
      },
    ],
    interval: (conn) => ((slowUntil.get(conn.id) ?? 0) > conn.now() ? SLOW_MS : POLL_MS),
    rule: () => [
      {
        name: "whose",
        label: "Whose issues",
        type: "choice",
        required: true,
        choices: [
          { value: "me", label: "Assigned to me" },
          { value: "anyone", label: "Anyone's" },
        ],
      },
      { name: "label", label: "Only issues with the label", type: "text" },
    ],
    writes: () => [
      "title",
      "state",
      "description",
      "priorityLabel",
      "priority",
      "estimate",
      "dueDate",
      "comments",
    ],

    async check(conn) {
      const { viewer, organization } = await ask(conn, "Viewer");
      return {
        account: viewer.name,
        canWrite: null,
        id: organization.id,
        name: organization.name,
        learned: { userId: viewer.id, urlKey: organization.urlKey },
      };
    },

    async targets(conn) {
      const data = await ask(conn, "Teams");
      return data.teams.nodes.map((t) => ({
        id: t.id,
        key: t.key,
        name: t.name,
        states: orderStates(t.states.nodes),
      }));
    },

    /**
     * No cursor: the open issues the entry rule takes, asked with the rule in
     * the query so a large team isn't pulled whole (linear.md 5.1). A cursor:
     * the team's issues changed since, archived ones too, whatever the rule.
     */
    async changed(conn, link, cursor, page) {
      const token = page ? (JSON.parse(page) as Token) : { after: "", started: conn.now() };
      const filter =
        cursor === null
          ? { ...openIn(link), ...ruleFilter(link) }
          : { team: { id: { eq: link.target } }, updatedAt: { gt: cursor } };
      const data = await ask(conn, "Issues", {
        filter,
        first: cursor === null ? ENTRY_PAGE : PAGE,
        after: token.after || null,
        includeArchived: cursor !== null,
      });
      const found = data.issues.nodes;
      const latest = [token.latest, cursorAfter(found.map((i) => i.updatedAt))]
        .filter((t): t is string => t !== undefined)
        .toSorted()
        .at(-1);
      const info = data.issues.pageInfo;
      const next =
        info.hasNextPage && info.endCursor
          ? JSON.stringify({
              after: info.endCursor,
              ...(latest ? { latest } : {}),
              started: token.started,
            })
          : null;
      return {
        records: found.map((i) => record(conn, link, i)),
        next,
        cursor:
          cursor === null
            ? firstCursor(latest, token.started)
            : latest && latest > cursor
              ? latest
              : cursor,
      };
    },

    async get(conn, link, ids) {
      const found =
        ids.length === 1
          ? await issues(conn, { id: { eq: ids[0] } }, 1, true)
          : await issues(conn, { id: { in: ids } }, PAGE, true);
      const seen = new Set(found.map((i) => i.id));
      return {
        records: found.map((i) => record(conn, link, i)),
        missing: ids.filter((id) => !seen.has(id)),
      };
    },

    /** The latest open issues the rule takes, or the team's latest open ones when none match. */
    async samples(conn, link, count) {
      const latest = async (filter: object) =>
        (
          await ask(conn, "Issues", {
            filter,
            first: count,
            after: null,
            includeArchived: false,
            orderBy: "updatedAt",
          })
        ).issues.nodes;
      let found = await latest({ ...openIn(link), ...ruleFilter(link) });
      let fallback = false;
      if (found.length === 0) {
        found = await latest(openIn(link));
        fallback = found.length > 0;
      }
      return { records: found.map((i) => record(conn, link, i)), fallback };
    },

    catalogue: () =>
      CATALOGUE.map(({ name, label, type, words }) => ({ name, label, type, words: [...words] })),

    /** One issueUpdate with what changed; a value Linear can never take is a `value` error. */
    async push(conn, link, id, change) {
      const input: Record<string, unknown> = {};
      if (change.title !== undefined) input.title = change.title;
      if (change.state !== undefined) {
        const state = link.states.find((s) => s.name === change.state);
        if (!state?.id)
          throw new ConnectorError("value", `Linear's team has no state ${change.state}`);
        input.stateId = state.id;
      }
      for (const [name, value] of Object.entries(change.values ?? {})) {
        const v = value?.trim() ?? "";
        switch (name) {
          case "description":
            input.description = value ?? "";
            break;
          case "priorityLabel": {
            const n =
              v === "" ? 0 : PRIORITY_LABELS.findIndex((l) => l.toLowerCase() === v.toLowerCase());
            if (n === -1) {
              throw new ConnectorError(
                "value",
                `Linear's priority takes ${PRIORITY_LABELS.slice(1).join(", ")} or none, not "${v}"`,
              );
            }
            input.priority = n;
            break;
          }
          case "priority": {
            const n = v === "" ? 0 : Number(v);
            if (!Number.isInteger(n) || n < 0 || n > 4)
              throw new ConnectorError("value", `Linear's priority number is 0 to 4, not "${v}"`);
            input.priority = n;
            break;
          }
          case "estimate": {
            const n = v === "" ? null : Number(v);
            if (n !== null && !Number.isFinite(n))
              throw new ConnectorError("value", `Linear's estimate is a number, not "${v}"`);
            input.estimate = n;
            break;
          }
          case "dueDate":
            if (v !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(v))
              throw new ConnectorError(
                "value",
                `Linear's due date is written 2026-12-31, not "${v}"`,
              );
            input.dueDate = v === "" ? null : v;
            break;
          default:
            throw new ConnectorError("value", `dev-hub can't write Linear's ${name}`);
        }
      }
      const data = await ask(conn, "IssueUpdate", { id, input });
      if (!data.issueUpdate.success || !data.issueUpdate.issue)
        throw new ConnectorError("source", "Linear didn't take the change");
      return record(conn, link, data.issueUpdate.issue);
    },

    comments: {
      idempotent: true,
      async changed(conn, link, cursor) {
        const found = await commentsOf(conn, {
          updatedAt: { gt: cursor },
          issue: { team: { id: { eq: link.target } } },
        });
        const next = cursorAfter(found.map((c) => c.updatedAt));
        return {
          comments: found.map(comment),
          next: null,
          cursor: next && next > cursor ? next : cursor,
        };
      },
      async of(conn, _link, ids) {
        const started = conn.now();
        const found: LinearComment[] = [];
        for (let i = 0; i < ids.length; i += PAGE) {
          const chunk = ids.slice(i, i + PAGE);
          const all = await commentsOf(conn, { issue: { id: { in: chunk } } });
          for (const id of chunk) {
            found.push(
              ...all
                .filter((c) => c.issue?.id === id)
                .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
                .slice(0, ENTRY_COMMENTS),
            );
          }
        }
        return {
          comments: found.map(comment),
          cursor: firstCursor(cursorAfter(found.map((c) => c.updatedAt)), started),
        };
      },
      async create(conn, _link, id, body, commentId) {
        const data = await ask(conn, "CommentCreate", {
          input: { id: commentId, issueId: id, body },
        });
        const made = data.commentCreate.comment;
        if (!data.commentCreate.success || !made)
          throw new ConnectorError("source", "Linear didn't take the comment");
        return comment(made);
      },
    },
  };
}

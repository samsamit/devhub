// The ticket kind's facts (spec 2 to 4): the value of each subject now, with
// the time it took that value and the one before it. Pure; the engine reads
// the tickets, sessions and rooms through their verbs and gives them here.

import { holds, type Condition, type Fact, type Facts, type SubjectType } from "@dev-hub/core";
import type { StoredFact } from "./store.ts";

/** The values of the `sessions` subject, as the tickets feature declares them. */
export type SessionsValue = "needsYou" | "error" | "running" | "idle" | "none";

export type TicketLite = {
  id: string;
  projectId: string;
  key: string;
  title: string;
  state: string;
  category: string;
  sessionIds: readonly string[];
  roomIds: readonly string[];
  fields: Readonly<Record<string, string>>;
  commentCount: number;
};
export type SessionLite = {
  id: string;
  projectId: string;
  parentId: string | null;
  title: string;
  status: string;
  role: string | null;
  mode: string;
  archivedAt?: string | null;
  unread?: boolean;
};
/** The lead's session and its project, and every room member's (spec 2: `who`). */
export type Who = {
  lead: ReadonlySet<string>;
  leadProject: string | undefined;
  rooms: ReadonlySet<string>;
};

/**
 * What a session is, as `who` says it: every session of the lead's own project is the lead's
 * (its older chats too), a room's member is one, a role's session has a role.
 */
export function whoOf(
  session: Pick<SessionLite, "id" | "projectId" | "role">,
  who: Who,
): "lead" | "room member" | "role" | "project session" {
  if (who.lead.has(session.id) || session.projectId === who.leadProject) return "lead";
  if (who.rooms.has(session.id)) return "room member";
  return session.role ? "role" : "project session";
}
export type RoomLite = {
  id: string;
  status: string;
  members: readonly { sessionId: string | null }[];
};

/** A subject as the project offers it (core's `Subject`). */
export type Subject = { name: string; type: SubjectType; label?: string; values?: string[] };
export type FieldInfo = { name: string; type: string };

const STATUSES = ["starting", "running", "waiting", "idle", "stopped", "error"];
const MODES = ["default", "acceptEdits", "plan", "auto", "dontAsk", "bypassPermissions"];
/** The session kind's subjects (spec 2): the same in every project, so triggers declares them. */
export const SESSION_SUBJECTS: Subject[] = [
  { name: "status", type: "enum", label: "Status", values: STATUSES },
  {
    name: "who",
    type: "enum",
    label: "Who",
    values: ["project session", "role", "lead", "room member"],
  },
  { name: "mode", type: "enum", label: "Permission mode", values: MODES },
  { name: "ticket", type: "presence", label: "Ticket" },
  { name: "ticket.category", type: "enum", label: "Ticket category", values: ["open", "done"] },
  { name: "archived", type: "enum", label: "Archived", values: ["yes", "no"] },
  { name: "previous.status", type: "enum", label: "Previous Status", values: STATUSES },
];

const enumOf = (name: string, label: string, values: string[]): Subject => ({
  name,
  type: "enum",
  label,
  values,
});
const PR_STATES = ["open", "draft", "merged", "closed"];
const PR_CHECKS = ["passing", "failing", "running", "none"];
const TICKET_CATEGORY = enumOf("ticket.category", "Ticket category", ["open", "done"]);
/** The pull request kind's subjects: pulls' own values (its `PrSchema`). */
export const PULL_SUBJECTS: Subject[] = [
  enumOf("state", "State", PR_STATES),
  enumOf("checks", "Checks", PR_CHECKS),
  enumOf("review", "Review", ["approved", "changesRequested", "reviewRequested", "none"]),
  enumOf("attention", "Attention", [
    "reviewRequested",
    "changesRequested",
    "checksFailing",
    "readyToMerge",
    "none",
  ]),
  TICKET_CATEGORY,
  enumOf("previous.state", "Previous State", PR_STATES),
  enumOf("previous.checks", "Previous Checks", PR_CHECKS),
];
/** The workspace kind's subjects: workspaces' own values (its `CheckedWorkspace`). */
export const WORKSPACE_SUBJECTS: Subject[] = [
  enumOf("status", "Status", ["ok", "missing", "broken"]),
  enumOf("changes", "Changes", ["none", "some"]),
  enumOf("merged", "Merged", ["yes", "no", "unknown"]),
  enumOf("pull", "Ticket's pull request", ["merged", "closed", "open", "draft", "none"]),
  enumOf("ready", "Ready to remove", ["yes", "no"]),
  enumOf("session", "Session", ["none", "live"]),
  TICKET_CATEGORY,
];
/** The subjects of the kinds that are the same in every project. */
export const FIXED_SUBJECTS = {
  session: SESSION_SUBJECTS,
  pull: PULL_SUBJECTS,
  workspace: WORKSPACE_SUBJECTS,
};

/** A project's pull request as pulls shows it (the parts triggers reads). */
export type PullLite = {
  repo: string;
  number: number;
  title: string;
  url: string;
  state: string;
  checks: { state: string } | null;
  review: string | null;
  attention: string;
};
/** A workspace with its checks, as workspaces.list gives it (the parts triggers reads). */
export type WorkspaceLite = {
  id: string;
  ticketId: string;
  ticketKey: string;
  kind: "worktree" | "custom";
  path: string;
  branch: string | null;
  status: string;
  changes: number | null;
  commits: number | null;
  merged: boolean | null;
  /** Its ticket's pull request (workspaces' `pull`); null when pulls is off. */
  pull: string | null;
  /** What `requireMerged` accepts (workspaces' `mergeOk`). */
  mergeOk: boolean;
  session: { id: string; title: string } | null;
  ready: boolean;
  ticket: { category: string } | null;
};

/** A subject with no value is left out, so a condition on it fails (spec 2). */
const present = (values: Record<string, string | null | undefined>) =>
  Object.fromEntries(Object.entries(values).filter(([, v]) => v != null)) as Record<string, string>;

export const pullValues = (pr: PullLite, ticket: Pick<TicketLite, "category"> | undefined) =>
  present({
    state: pr.state,
    checks: pr.checks?.state,
    review: pr.review,
    attention: pr.attention,
    "ticket.category": ticket?.category,
  });

export const workspaceValues = (w: WorkspaceLite) =>
  present({
    status: w.status,
    changes: w.changes === null ? null : w.changes > 0 ? "some" : "none",
    merged: w.merged === null ? "unknown" : w.merged ? "yes" : "no",
    pull: w.pull,
    ready: w.ready ? "yes" : "no",
    session: w.session ? "live" : "none",
    "ticket.category": w.ticket?.category,
  });

/** The ticket subjects that keep their previous value (spec 4). */
export const PREVIOUS = ["state", "category"] as const;

const RANK: Record<string, number> = {
  waiting: 3,
  error: 2,
  running: 1,
  starting: 1,
  idle: 0,
  stopped: 0,
};
const URGENT: SessionsValue[] = ["idle", "running", "error", "needsYou"];

/**
 * A ticket's `sessions` and `unread` subjects, by the rule the board's
 * summaries use (tickets/ui/apply.ts `deriveSummaries`): its top-level
 * sessions are those linked and its rooms' members; each counts as the most
 * urgent of itself and its subsessions, a subsession's error left out (its
 * parent's to handle, T-70); a room proposal waits for the person
 * like a waiting session. none without any; idle when none is busy.
 * `unread` is yes while a session finished a turn unseen, unless one waits
 * for the person or failed.
 */
export function sessionsOf(
  ticket: Pick<TicketLite, "sessionIds" | "roomIds">,
  sessions: readonly SessionLite[],
  rooms: readonly RoomLite[],
): { sessions: SessionsValue; unread: "yes" | "no" } {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const kids = new Map<string, string[]>();
  for (const s of sessions)
    if (s.parentId) kids.set(s.parentId, [...(kids.get(s.parentId) ?? []), s.id]);
  const roomsById = new Map(rooms.map((r) => [r.id, r]));
  const linked = ticket.roomIds.flatMap((id) => roomsById.get(id) ?? []);
  const members = linked.flatMap((r) =>
    r.members.flatMap((m) => (m.sessionId ? [m.sessionId] : [])),
  );
  const ids = [...new Set([...ticket.sessionIds, ...members])];
  const rank = (id: string) => {
    let top = 0;
    const seen = new Set<string>();
    for (const stack = [id]; stack.length > 0;) {
      const at = stack.pop()!;
      if (seen.has(at)) continue;
      seen.add(at);
      const status = byId.get(at)?.status ?? "stopped";
      if (at === id || status !== "error") top = Math.max(top, RANK[status] ?? 0);
      stack.push(...(kids.get(at) ?? []));
    }
    return top;
  };
  const proposals = linked.filter((r) => r.status === "proposed").length;
  const ranks = [...ids.map(rank), ...Array<number>(proposals).fill(RANK.waiting!)];
  const top = Math.max(0, ...ranks);
  const unread = ids.some((id) => {
    const s = byId.get(id);
    return s?.unread === true && s.status !== "waiting" && s.status !== "error";
  });
  return {
    sessions: ranks.length === 0 ? "none" : URGENT[top]!,
    unread: unread && top < RANK.error! ? "yes" : "no",
  };
}

/** Each offered subject's value for a ticket now; a subject with no value reads as null. */
export function valuesOf(
  ticket: TicketLite,
  subjects: readonly Subject[],
  fields: readonly FieldInfo[],
  derived: { sessions: SessionsValue; unread: "yes" | "no" },
): Record<string, string | number | null> {
  const thread = fields.find((f) => f.type === "comments")?.name;
  const out: Record<string, string | number | null> = {};
  for (const { name, type } of subjects) {
    if (name.startsWith("previous.")) continue;
    if (name === "state") out[name] = ticket.state;
    else if (name === "category") out[name] = ticket.category;
    else if (name === "sessions") out[name] = derived.sessions;
    else if (name === "unread") out[name] = derived.unread;
    else if (name.startsWith("field.")) {
      const field = name.slice("field.".length);
      const kind = fields.find((f) => f.name === field)?.type;
      out[name] =
        kind === "comments" || (type === "presence" && field === thread)
          ? field === thread
            ? ticket.commentCount
            : 0
          : (ticket.fields[field] ?? null);
    }
  }
  return out;
}

/**
 * A top-level session's subjects. `who` is derived (lead, room member, role, else project
 * session) and left out when the lead or the rooms couldn't be asked, so such a session is
 * never taken for a project session. `ticket` is the linked ticket's key.
 */
export function sessionValues(
  session: SessionLite,
  archived: boolean,
  ticket: Pick<TicketLite, "key" | "category"> | undefined,
  who: Who | undefined,
): Record<string, string | null> {
  return {
    status: session.status,
    mode: session.mode,
    archived: archived ? "yes" : "no",
    ticket: ticket?.key ?? null,
    "ticket.category": ticket?.category ?? null,
    ...(who ? { who: whoOf(session, who) } : {}),
  };
}

/**
 * The snapshot after the item was read again: a fact that kept its value keeps
 * its `since` and `previous`; one that changed takes `now` and the old value as
 * `previous`; a new one takes `now` and has no `previous`.
 */
export function advance(
  old: Readonly<Record<string, StoredFact>> | undefined,
  values: Readonly<Record<string, string | number | null>>,
  now: number,
): Record<string, StoredFact> {
  const next: Record<string, StoredFact> = {};
  for (const [name, value] of Object.entries(values)) {
    const was = old?.[name];
    if (!was) next[name] = { value, since: now };
    else if (was.value === value) next[name] = was;
    else next[name] = { value, since: now, previous: was.value };
  }
  return next;
}

/** The facts conditions are tested against: each subject with its type, values and value; previous.* only where there is one. */
export function factsFor(
  subjects: readonly Subject[],
  stored: Readonly<Record<string, StoredFact>>,
): Facts {
  const facts: Record<string, Fact> = {};
  for (const s of subjects) {
    const prev = s.name.startsWith("previous.");
    const f = stored[prev ? s.name.slice("previous.".length) : s.name];
    if (!f) continue;
    if (prev && !("previous" in f)) continue;
    facts[s.name] = {
      type: s.type,
      value: prev ? f.previous : f.value,
      ...(s.values ? { values: s.values } : {}),
    };
  }
  return facts;
}

/** The subjects of a project as triggers offers them: its own, with `previous.*` for state and category. */
export function withPrevious(subjects: readonly Subject[]): Subject[] {
  const own = subjects.filter((s) => !s.name.startsWith("previous."));
  return [
    ...own,
    ...PREVIOUS.flatMap((name) => {
      const s = own.find((x) => x.name === name);
      return s ? [{ ...s, name: `previous.${name}`, label: `Previous ${s.label ?? name}` }] : [];
    }),
  ];
}

/** The latest `since` among the facts the conditions name (spec 3.3); undefined when one is missing. */
export function matchedSinceOf(
  conditions: readonly Condition[],
  stored: Readonly<Record<string, StoredFact>>,
): number | undefined {
  let latest = 0;
  for (const c of conditions) {
    const name = c.on.startsWith("previous.") ? c.on.slice("previous.".length) : c.on;
    const f = stored[name];
    if (!f) return undefined;
    latest = Math.max(latest, f.since);
  }
  return latest;
}

/** Whether the conditions hold for these facts. */
export const matches = (
  conditions: readonly Condition[],
  subjects: readonly Subject[],
  stored: Readonly<Record<string, StoredFact>>,
) => conditions.length > 0 && holds(conditions as Condition[], factsFor(subjects, stored));

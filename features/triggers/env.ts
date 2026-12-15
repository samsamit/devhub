// What the engine reads of other features, always through their verbs (D8):
// a project's tickets, sessions and rooms, what its customisations offer, and
// which sessions are never a trigger's to stop.

import { limitResetAt, VerbFailure, type VerbContext } from "@dev-hub/core";
import type { StructureInfo } from "./hash.ts";
import type { Kind } from "./contract.ts";
import {
  FIXED_SUBJECTS,
  pullValues,
  sessionsOf,
  sessionValues,
  valuesOf,
  withPrevious,
  workspaceValues,
  type FieldInfo,
  type PullLite,
  type RoomLite,
  type SessionLite,
  type Subject,
  type TicketLite,
  type Who,
  type WorkspaceLite,
} from "./facts.ts";

export async function call<T>(ctx: VerbContext, name: string, input: unknown): Promise<T> {
  if (!ctx.call) throw new Error("triggers needs ctx.call to reach other features");
  return (await ctx.call(name, input)) as T;
}

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** What a project's ticket customisations offer: the subjects, the fields and the structure. */
export type Env = { subjects: Subject[]; fields: FieldInfo[]; structure: StructureInfo };

type Customised = {
  feature: string;
  name: string;
  document: Record<string, unknown>;
  subjects: Subject[];
  added?: { list: string; record: Record<string, string> }[];
};

const records = (value: unknown): Record<string, string>[] =>
  Array.isArray(value) ? (value as Record<string, string>[]) : [];

/** Read anew each time: a meaning hash must see what is stored now, not a copy. */
export async function projectEnv(ctx: VerbContext, projectId: string): Promise<Env> {
  const { customisations } = await call<{ customisations: Customised[] }>(
    ctx,
    "hub.customisations",
    {
      project: projectId,
      feature: "tickets",
    },
  );
  const sidebar = customisations.find((c) => c.name === "sidebar");
  const structure = customisations.find((c) => c.name === "structure");
  if (!sidebar || !structure) {
    throw new VerbFailure(`project ${projectId}'s tickets offer no subjects to test conditions on`);
  }
  const fields = [
    ...records(structure.document.fields),
    ...(structure.added ?? []).filter((a) => a.list === "fields").map((a) => a.record),
  ];
  return {
    subjects: withPrevious(sidebar.subjects),
    fields: fields.map((f) => ({ name: String(f.name), type: String(f.type) })),
    structure: {
      states: records(structure.document.states).map((s) => ({
        name: String(s.name),
        category: String(s.category),
      })),
      fields,
    },
  };
}

type TicketOut = {
  id: string;
  projectId: string;
  key: string;
  title: string;
  state: string;
  category: string;
  sessionIds: string[];
  roomIds: string[];
  fields: Record<string, string>;
  commentCount: number;
};
export const liteOf = (t: TicketOut): TicketLite => ({
  id: t.id,
  projectId: t.projectId,
  key: t.key,
  title: t.title,
  state: t.state,
  category: t.category,
  sessionIds: t.sessionIds,
  roomIds: t.roomIds,
  fields: t.fields,
  commentCount: t.commentCount,
});

export type ProjectData = {
  tickets: TicketLite[];
  /** Every session and subsession, archived ones too (`archivedAt`). */
  sessions: SessionLite[];
  /** A hidden project's sessions (the recruiter's, the lead's) are no session items. */
  hidden: boolean;
  rooms: RoomLite[];
  /** Undefined when the lead or the rooms couldn't be asked. */
  who: Who | undefined;
  /** The project's pull requests and the tickets each is shown on; undefined when not read or unreadable. */
  pulls?: { repo: string; prs: PullLite[]; tickets: Map<number, string[]> };
  /** The project's workspaces with their checks; undefined when not read or unreadable. */
  workspaces?: WorkspaceLite[];
};

type SessionOut = SessionLite & { permissionMode: string };
const lite = (s: SessionOut): SessionLite => ({
  id: s.id,
  projectId: s.projectId,
  parentId: s.parentId,
  title: s.title,
  status: s.status,
  role: s.role ?? null,
  mode: s.permissionMode,
  archivedAt: s.archivedAt ?? null,
  ...(s.unread ? { unread: true } : {}),
});

/** The sessions and rooms of a project, as the `sessions` subject reads them, and who the protected sessions are. */
export async function readSessions(
  ctx: VerbContext,
  projectId: string,
): Promise<Pick<ProjectData, "sessions" | "rooms" | "who">> {
  const { sessions } = await call<{ sessions: SessionOut[] }>(ctx, "sessions.list", {
    projectId,
  });
  const rooms = ctx.verb?.("rooms.list")
    ? (await call<{ rooms: RoomLite[] }>(ctx, "rooms.list", { projectId })).rooms
    : [];
  const who = await readWho(ctx).catch(() => undefined);
  return {
    sessions: sessions.map(lite),
    rooms: rooms.map((r) => ({ id: r.id, status: r.status, members: r.members })),
    who,
  };
}

/** What a kind's conditions may name in a project. */
export const subjectsOf = (kind: Kind, env: Env): Subject[] =>
  kind === "ticket" ? env.subjects : FIXED_SUBJECTS[kind];

/**
 * The ticket structure a trigger's meaning hash covers: any other kind depends on the
 * project's states only through a `ticket.*` subject or a `moveTicket` (whose state is one of
 * them), so one that has neither pins nothing of them.
 */
export const structureFor = (
  t: { kind: Kind; conditions: readonly { on: string }[]; actions: readonly { type: string }[] },
  env: Env,
): Env["structure"] =>
  t.kind !== "ticket" &&
  !t.conditions.some((c) => c.on.startsWith("ticket.")) &&
  !t.actions.some((a) => a.type === "moveTicket")
    ? { states: [], fields: [] }
    : env.structure;

/** An item of a kind: a ticket, or a top-level session with the ticket that links it. */
export type Item = {
  kind: Kind;
  id: string;
  projectId: string;
  /** What people call it: a ticket's key and title, a session's title. */
  label: string;
  ticket?: TicketLite;
  session?: SessionLite;
  pull?: PullLite;
  workspace?: WorkspaceLite;
  /** For a workspace removed by this run: what the removal reported, for the actions after it. */
  report?: string;
};

/** A pull request's id: its repo and number. */
export const pullId = (pr: Pick<PullLite, "repo" | "number">) => `${pr.repo}#${pr.number}`;

/** Every item of the kind in the project, from what was read of it. */
export function itemsOf(kind: Kind, projectId: string, data: ProjectData): Item[] {
  if (kind === "ticket") {
    return data.tickets.map((ticket) => ({
      kind,
      id: ticket.id,
      projectId,
      label: `${ticket.key} ${ticket.title}`,
      ticket,
    }));
  }
  if (kind === "pull") {
    const { prs, tickets } = data.pulls ?? { prs: [], tickets: new Map<number, string[]>() };
    return prs.map((pull) => {
      // Only a single matched ticket speaks for the PR (spec 2).
      const ids = tickets.get(pull.number) ?? [];
      const ticket = ids.length === 1 ? data.tickets.find((t) => t.id === ids[0]) : undefined;
      return {
        kind,
        id: pullId(pull),
        projectId,
        label: `#${pull.number} ${pull.title}`,
        pull,
        ...(ticket ? { ticket } : {}),
      };
    });
  }
  if (kind === "workspace") {
    return (data.workspaces ?? []).map((workspace) => {
      const ticket = data.tickets.find((t) => t.id === workspace.ticketId);
      return {
        kind,
        id: workspace.id,
        projectId,
        label: `${workspace.ticketKey} workspace ${workspace.branch ?? workspace.path}`,
        workspace,
        ...(ticket ? { ticket } : {}),
      };
    });
  }
  if (data.hidden) return [];
  return data.sessions
    .filter((s) => s.parentId === null)
    .map((session): Item => {
      const ticket = data.tickets.find((t) => t.sessionIds.includes(session.id));
      return {
        kind,
        id: session.id,
        projectId,
        label: session.title,
        session,
        ...(ticket ? { ticket } : {}),
      };
    });
}

/** The item's subjects' values now (spec 2). */
export const valuesOfItem = (item: Item, data: ProjectData, env: Env) =>
  item.pull
    ? pullValues(item.pull, item.ticket)
    : item.workspace
      ? workspaceValues(item.workspace)
      : item.session
        ? sessionValues(item.session, !!item.session.archivedAt, item.ticket, data.who)
        : valuesOf(
            item.ticket!,
            env.subjects,
            env.fields,
            sessionsOf(item.ticket!, data.sessions, data.rooms),
          );

/**
 * Every ticket of a project, with its sessions and rooms; and, for the kinds asked, its pull
 * requests and workspaces (left undefined when their feature is off or can't be read).
 */
export async function readProject(
  ctx: VerbContext,
  projectId: string,
  kinds: readonly Kind[] = [],
): Promise<ProjectData> {
  const { tickets } = await call<{ tickets: TicketOut[] }>(ctx, "tickets.list", {
    projectId,
    category: "all",
  });
  const hidden = (await projectsOf(ctx)).find((p) => p.id === projectId)?.hidden ?? false;
  const data: ProjectData = {
    tickets: tickets.map(liteOf),
    hidden,
    ...(await readSessions(ctx, projectId)),
  };
  const read = async (verb: string, input: unknown) => {
    if (!ctx.verb?.(verb)) return undefined;
    try {
      return await call<any>(ctx, verb, input);
    } catch {
      return undefined;
    }
  };
  if (kinds.includes("pull")) {
    const out = await read("pulls.forProject", { projectId, open: false });
    // No repo (not a GitHub project, or not read yet) is no answer: nothing is forgotten for it.
    if (out?.status?.repo) {
      const all = new Map<number, PullLite>();
      for (const pr of [...out.prs, ...out.matched] as PullLite[]) all.set(pr.number, pr);
      const shown = new Map<number, string[]>();
      for (const m of out.matches as { on: string; id: string; prs: number[] }[]) {
        if (m.on === "ticket") for (const n of m.prs) shown.set(n, [...(shown.get(n) ?? []), m.id]);
      }
      data.pulls = { repo: out.status.repo, prs: [...all.values()], tickets: shown };
    }
  }
  if (kinds.includes("workspace")) {
    const out = await read("workspaces.list", { projectId });
    if (out) data.workspaces = out.workspaces;
  }
  return data;
}

export async function projectsOf(
  ctx: VerbContext,
): Promise<{ id: string; name: string; path: string; hidden?: boolean }[]> {
  const { projects } = await call<{
    projects: { id: string; name: string; path: string; hidden?: boolean }[];
  }>(ctx, "projects.list", { includeHidden: true });
  return projects;
}

/** The lead's session and every room's members' (a room's lead included), in any project. */
export async function readWho(ctx: VerbContext): Promise<Who> {
  const lead = new Set<string>();
  const rooms = new Set<string>();
  let leadProject: string | undefined;
  if (ctx.verb?.("lead.visible")) {
    const { lead: l } = await call<{
      lead: { projectId: string; sessionId: string | null } | null;
    }>(ctx, "lead.visible", {});
    if (l?.sessionId) lead.add(l.sessionId);
    leadProject = l?.projectId;
  }
  if (ctx.verb?.("rooms.list")) {
    // Every project's rooms: a member of a room elsewhere is no ordinary session either.
    const all = await call<{ rooms: RoomLite[] }>(ctx, "rooms.list", {});
    for (const room of all.rooms) {
      for (const m of room.members) if (m.sessionId) rooms.add(m.sessionId);
    }
  }
  return { lead, leadProject, rooms };
}

/** The latest reset ahead of a rejected usage-limit window, or null (as schedules, rooms and the lead's wakes ask). */
export async function limitResets(ctx: VerbContext, now: number): Promise<number | null> {
  if (!ctx.verb?.("sessions.account")) return null;
  try {
    const { limits } = await call<{
      limits: Record<string, { status: string; resetsAt: string | null } | null>;
    }>(ctx, "sessions.account", {});
    return limitResetAt(limits, now);
  } catch {
    return null;
  }
}

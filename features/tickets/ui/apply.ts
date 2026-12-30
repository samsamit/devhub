// The tickets UI's pure state (D13, `live-data-ui`, spec 8.6). Two stores
// follow events: tickets (tickets.upserted, tickets.removed) and sessions
// (sessions.upserted, sessions.removed, kept to the few fields shown). Three
// more are derived from them: a summary per ticket (its sessions' most urgent
// live status), an index from session to ticket, and each project's ticket ids
// by state. Every function keeps unchanged items' identity, so a component
// subscribed to one item wakes only when that item changes: a streaming
// session changes no summary until its status does.

import {
  emptyState,
  nameLabel,
  remove,
  upsert,
  type HubEvent,
  type ItemState,
} from "@dev-hub/core/client";
import type { Comment, Ticket, TicketsEvent } from "../contract.ts";
import type { Category, Structure } from "../structure.ts";

export type SessionStatus = "starting" | "running" | "waiting" | "idle" | "stopped" | "error";

/** What the tickets UI shows of a session. */
export type SessionLite = {
  id: string;
  projectId: string;
  parentId: string | null;
  title: string;
  status: SessionStatus;
  /** A top-level session's turn ended unseen (sessions' `unread`, T-56). */
  unread?: boolean;
  /** Out of the sidebar; its Claude may still be up (archiving stops nothing). */
  archivedAt?: string | null;
  /** How it may reach the person (sessions' `contact`): a room member's failure is its lead's. */
  contact?: "all" | "asks" | "permissions";
};

/** A ticket's live status: how many sessions it has, and the most urgent status among them. */
export type Summary = {
  total: number;
  /** waiting (needs you), then error, then running; null when none is in one of them. */
  urgent: "waiting" | "error" | "running" | null;
  /** How many of its sessions are in the urgent status. */
  count: number;
  /** One of its sessions (or their subsessions) runs or waits for the person, whatever else failed. */
  active?: boolean;
  /** How many of its top-level sessions are unread and neither wait for the person nor failed (T-56). */
  unread?: number;
};

/** The ticket a session is linked to, or its top-level session is. */
export type SessionTicket = { ticketId: string };

/** A project's ticket ids per state name, each in key order. */
export type ProjectTickets = { byState: Readonly<Record<string, readonly string[]>> };

type SessionsEvent =
  | { type: "sessions.upserted"; session: SessionLite }
  | { type: "sessions.removed"; id: string };

/** What the tickets UI shows of a room (spec 4.3): its member sessions, its own lead's too. */
export type RoomLite = {
  id: string;
  projectId: string;
  title: string;
  status: "proposed" | "open" | "paused" | "closed";
  sessionIds: readonly string[];
};

/** A room as rooms.list and rooms.upserted carry it, in part. */
export type RoomItem = Omit<RoomLite, "sessionIds"> & {
  members: { name: string; sessionId: string | null }[];
};

type RoomsEvent =
  | { type: "rooms.upserted"; room: RoomItem }
  | { type: "rooms.removed"; roomId: string };

/**
 * Every member with a session counts, the room's own lead included (T-57):
 * rooms gives the main lead's chat no session here (room-lead.md 5).
 */
export const roomLiteOf = (r: RoomItem): RoomLite => ({
  id: r.id,
  projectId: r.projectId,
  title: r.title,
  status: r.status,
  sessionIds: r.members.flatMap((m) => (m.sessionId ? [m.sessionId] : [])),
});

/** Rooms by id, changed only when a shown field does (a room is upserted on every message). */
export function applyRoomEvent(state: ItemState<RoomLite>, event: HubEvent): ItemState<RoomLite> {
  const e = event as RoomsEvent;
  if (e.type === "rooms.removed")
    return state.items.has(e.roomId) ? remove(state, e.roomId) : state;
  if (e.type !== "rooms.upserted") return state;
  const lite = roomLiteOf(e.room);
  const old = state.items.get(lite.id);
  const same =
    old &&
    old.title === lite.title &&
    old.status === lite.status &&
    old.projectId === lite.projectId &&
    sameIds(old.sessionIds, lite.sessionIds);
  return same ? state : upsert(state, lite.id, lite);
}

/** A ticket's top-level sessions, each once: those linked directly, then its linked rooms' members. */
export function ticketSessions(ticket: Ticket, rooms: ItemState<RoomLite>): readonly string[] {
  if (ticket.roomIds.length === 0) return ticket.sessionIds;
  const members = ticket.roomIds.flatMap((id) => rooms.items.get(id)?.sessionIds ?? []);
  return [...new Set([...ticket.sessionIds, ...members])];
}

/** Where work on a ticket goes on: a live session of its own, or a room that isn't closed. */
export type LiveWork = { kind: "session" | "room"; id: string };

const LIVE: ReadonlySet<SessionStatus> = new Set(["starting", "running", "waiting", "idle"]);

/** The ticket's room that isn't closed, the latest linked. */
export const openRoomOf = (ticket: Ticket, rooms: ItemState<RoomLite>): string | undefined =>
  ticket.roomIds.findLast((id) => (rooms.items.get(id)?.status ?? "closed") !== "closed");

/**
 * The work Start goes to instead of starting more (T-97): the most urgent of
 * the ticket's live sessions and its rooms not closed, as the summary beside
 * the button ranks them; then sessions before rooms, the latest linked first.
 */
export function liveWork(
  ticket: Ticket,
  sessions: ItemState<SessionLite>,
  rooms: ItemState<RoomLite>,
): LiveWork | null {
  const kids = kidsOf(sessions);
  const rank = (id: string) => effectiveRank(id, sessions, kids);
  const live = [
    ...ticket.sessionIds
      .filter((id) => {
        const s = sessions.items.get(id);
        return s && !s.archivedAt && LIVE.has(s.status);
      })
      .toReversed()
      .map((id) => ({ work: { kind: "session" as const, id }, rank: rank(id) })),
    ...ticket.roomIds.toReversed().flatMap((id) => {
      const room = rooms.items.get(id);
      if (!room || room.status === "closed") return [];
      const own = room.status === "proposed" ? RANK.waiting : 0;
      return [
        { work: { kind: "room" as const, id }, rank: Math.max(own, ...room.sessionIds.map(rank)) },
      ];
    }),
  ];
  // A stable sort: equals keep the order above.
  return live.toSorted((x, y) => y.rank - x.rank)[0]?.work ?? null;
}

export function applyTicketEvent(state: ItemState<Ticket>, event: HubEvent): ItemState<Ticket> {
  const e = event as TicketsEvent;
  if (e.type === "tickets.upserted") return upsert(state, e.ticket.id, e.ticket);
  if (e.type === "tickets.removed") return remove(state, e.id);
  return state;
}

/** Sessions by id, changed only when a shown field does. */
export function applySessionEvent(
  state: ItemState<SessionLite>,
  event: HubEvent,
): ItemState<SessionLite> {
  const e = event as SessionsEvent;
  if (e.type === "sessions.removed") return remove(state, e.id);
  if (e.type !== "sessions.upserted") return state;
  const lite = liteOf(e.session);
  const old = state.items.get(lite.id);
  return old && sameSession(old, lite) ? state : upsert(state, lite.id, lite);
}

export const liteOf = (s: SessionLite): SessionLite => ({
  id: s.id,
  projectId: s.projectId,
  parentId: s.parentId,
  title: s.title,
  status: s.status,
  ...(s.unread ? { unread: true } : {}),
  ...(s.archivedAt ? { archivedAt: s.archivedAt } : {}),
  ...(s.contact === "permissions" ? { contact: s.contact } : {}),
});

const sameSession = (a: SessionLite, b: SessionLite) =>
  a.status === b.status &&
  (a.unread ?? false) === (b.unread ?? false) &&
  (a.archivedAt ?? null) === (b.archivedAt ?? null) &&
  a.contact === b.contact &&
  a.title === b.title &&
  a.parentId === b.parentId &&
  a.projectId === b.projectId;

/** `next` as state, keeping `prev`'s objects (and `prev` itself) where nothing changed. */
function keep<T>(
  prev: ItemState<T>,
  next: ReadonlyMap<string, T>,
  same: (a: T, b: T) => boolean,
): ItemState<T> {
  let changed = prev.items.size !== next.size;
  const items = new Map<string, T>();
  for (const [id, item] of next) {
    const old = prev.items.get(id);
    if (old !== undefined && same(old, item)) items.set(id, old);
    else {
      items.set(id, item);
      changed = true;
    }
  }
  return changed ? { items, ids: [...items.keys()] } : prev;
}

const RANK: Record<SessionStatus, number> = {
  waiting: 3,
  error: 2,
  running: 1,
  starting: 1,
  idle: 0,
  stopped: 0,
};
const URGENT = [null, "running", "error", "waiting"] as const;
/** Running or waiting: the ticket's row opens for it (T-16). */
const ACTIVE: Record<SessionStatus, number> = { ...RANK, error: 0, waiting: 1 };

/**
 * A top-level session's status as its ticket reads it: the most urgent of it and its
 * subsessions. A subsession's error is its parent's to handle, so only a running or
 * waiting one counts (T-70): a failed subagent's parent went on, or failed itself.
 */
function effectiveRank(
  id: string,
  sessions: ItemState<SessionLite>,
  kids: Map<string, string[]>,
  ranks: Record<SessionStatus, number> = RANK,
) {
  let rank = 0;
  const stack = [id];
  // Each session once, so a cycle in parentId ends.
  const seen = new Set<string>();
  for (let at = stack.pop(); at !== undefined; at = stack.pop()) {
    if (seen.has(at)) continue;
    seen.add(at);
    const session = sessions.items.get(at);
    // A room member's error is its lead's to handle (contact permissions, room-one-chat.md 3.2).
    const counts = session?.status !== "error" || (at === id && session.contact !== "permissions");
    if (session && counts) rank = Math.max(rank, ranks[session.status]);
    stack.push(...(kids.get(at) ?? []));
  }
  return rank;
}

/** Its top-level sessions unread and neither waiting nor failed (T-56): `{ unread: n }`, or nothing for none. */
function unreadOf(ids: readonly string[], sessions: ItemState<SessionLite>): { unread?: number } {
  const n = ids.filter((id) => {
    const s = sessions.items.get(id);
    return s?.unread === true && s.status !== "waiting" && s.status !== "error";
  }).length;
  return n > 0 ? { unread: n } : {};
}

/** Each session's subsessions, by its id. */
function kidsOf(sessions: ItemState<SessionLite>): Map<string, string[]> {
  const kids = new Map<string, string[]>();
  for (const s of sessions.items.values()) {
    if (s.parentId) kids.set(s.parentId, [...(kids.get(s.parentId) ?? []), s.id]);
  }
  return kids;
}

/** One summary per ticket, from its linked sessions, its rooms' members and their subsessions. */
export function deriveSummaries(
  prev: ItemState<Summary>,
  tickets: ItemState<Ticket>,
  sessions: ItemState<SessionLite>,
  rooms: ItemState<RoomLite> = emptyState,
): ItemState<Summary> {
  const kids = kidsOf(sessions);
  const next = new Map<string, Summary>();
  for (const ticket of tickets.items.values()) {
    const ids = ticketSessions(ticket, rooms);
    // A room proposal waits for the person's OK: it needs you like a waiting session (T-37).
    const proposals = ticket.roomIds.filter(
      (id) => rooms.items.get(id)?.status === "proposed",
    ).length;
    const ranks = [
      ...ids.map((id) => effectiveRank(id, sessions, kids)),
      ...Array<number>(proposals).fill(RANK.waiting),
    ];
    const top = Math.max(0, ...ranks);
    next.set(ticket.id, {
      total: ranks.length,
      urgent: URGENT[top]!,
      count: top === 0 ? 0 : ranks.filter((r) => r === top).length,
      active: proposals > 0 || ids.some((id) => effectiveRank(id, sessions, kids, ACTIVE) > 0),
      ...unreadOf(ids, sessions),
    });
  }
  return keep(
    prev,
    next,
    (a, b) =>
      a.total === b.total &&
      a.urgent === b.urgent &&
      a.count === b.count &&
      a.active === b.active &&
      (a.unread ?? 0) === (b.unread ?? 0),
  );
}

/**
 * Each linked session's ticket, a linked room's members' too, and their
 * subsessions' at every level (the badge's index, 8.5); changes only when a
 * link, a room's members or a session's parent does.
 */
export function deriveSessionTickets(
  prev: ItemState<SessionTicket>,
  tickets: ItemState<Ticket>,
  sessions: ItemState<SessionLite> = emptyState,
  rooms: ItemState<RoomLite> = emptyState,
): ItemState<SessionTicket> {
  const next = new Map<string, SessionTicket>();
  for (const ticket of tickets.items.values()) {
    for (const id of ticketSessions(ticket, rooms)) next.set(id, { ticketId: ticket.id });
  }
  const ticketOf = (id: string, depth = 0): SessionTicket | undefined => {
    const known = next.get(id);
    const parent = sessions.items.get(id)?.parentId;
    if (known || !parent || depth > 50) return known;
    const found = ticketOf(parent, depth + 1);
    if (found) next.set(id, found);
    return found;
  };
  for (const id of sessions.items.keys()) ticketOf(id);
  return keep(prev, next, (a, b) => a.ticketId === b.ticketId);
}

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/** Each project's ticket ids by state, in key order; changes only when a ticket is added, removed or moved. */
export function deriveProjectTickets(
  prev: ItemState<ProjectTickets>,
  tickets: ItemState<Ticket>,
): ItemState<ProjectTickets> {
  const sorted = [...tickets.items.values()].toSorted((a, b) => a.number - b.number);
  const lists = new Map<string, Record<string, string[]>>();
  for (const t of sorted) {
    const byState = lists.get(t.projectId) ?? {};
    (byState[t.state] ??= []).push(t.id);
    lists.set(t.projectId, byState);
  }
  const next = new Map<string, ProjectTickets>();
  for (const [projectId, byState] of lists) {
    const old = prev.items.get(projectId)?.byState ?? {};
    // A list that didn't change keeps its identity, so a column re-renders only when its own does.
    const kept = Object.fromEntries(
      Object.entries(byState).map(([s, ids]) => [s, old[s] && sameIds(old[s], ids) ? old[s] : ids]),
    );
    next.set(projectId, { byState: kept });
  }
  return keep(prev, next, (a, b) => {
    const keys = Object.keys(b.byState);
    return (
      keys.length === Object.keys(a.byState).length &&
      keys.every((k) => a.byState[k] === b.byState[k])
    );
  });
}

// ---- Comment threads (spec 3.1) --------------------------------------------------

/** One ticket's thread as an open page holds it: the comments loaded so far, oldest first. */
export type Thread = {
  comments: readonly Comment[];
  /** Older comments exist before the first one held. */
  more: boolean;
};

/** A page of a thread the page loaded: local to the browser, never sent by the hub. */
export type ThreadPage = {
  type: "tickets.threadPage";
  ticketId: string;
  comments: readonly Comment[];
  /** Whether older ones exist before this page; kept from the held thread when the page is newer. */
  more: boolean;
  /** An older page ("Earlier"), whose `more` replaces the held one. */
  older: boolean;
};

/** The last page showing a thread closed: the store lets it go. Local, like ThreadPage. */
export type ThreadClosed = { type: "tickets.threadClosed"; ticketId: string };

/** Comments by seq, each once, oldest first. */
function merged(a: readonly Comment[], b: readonly Comment[]): readonly Comment[] {
  const bySeq = new Map<number, Comment>();
  for (const c of [...a, ...b]) bySeq.set(c.seq, c);
  return [...bySeq.values()].toSorted((x, y) => x.seq - y.seq);
}

/**
 * Threads by ticket id. A loaded page merges with what is held (a comment
 * heard while the page loaded stays); `tickets.commented` appends to a thread
 * that is held, and is ignored for one that isn't (it loads when opened).
 */
export function applyThreadEvent(
  state: ItemState<Thread>,
  event: HubEvent | ThreadPage | ThreadClosed,
): ItemState<Thread> {
  const e = event as TicketsEvent | ThreadPage | ThreadClosed;
  if (e.type === "tickets.removed") return state.items.has(e.id) ? remove(state, e.id) : state;
  if (e.type === "tickets.threadClosed") {
    return state.items.has(e.ticketId) ? remove(state, e.ticketId) : state;
  }
  if (e.type === "tickets.threadPage") {
    const held = state.items.get(e.ticketId);
    return upsert(state, e.ticketId, {
      comments: merged(held?.comments ?? [], e.comments),
      more: e.older || !held ? e.more : held.more,
    });
  }
  if (e.type !== "tickets.commented") return state;
  const held = state.items.get(e.ticketId);
  if (!held || held.comments.some((c) => c.seq === e.comment.seq)) return state;
  return upsert(state, e.ticketId, { ...held, comments: merged(held.comments, [e.comment]) });
}

// ---- What the board shows ----------------------------------------------------------

/** A board column: a state of the structure, or "Unknown" for states it no longer lists. */
export type BoardColumn = {
  /** The state a card dropped here moves to; null for the Unknown column, which takes none. */
  state: string | null;
  label: string;
  done: boolean;
  /** In key order; a column whose tickets didn't change keeps its array. */
  ids: readonly string[];
};

const noIds: readonly string[] = [];

/** One column per state, in the structure's order, then "Unknown" when a ticket's state isn't listed. */
export function boardColumns(
  lists: ProjectTickets | undefined,
  structure: Structure,
): BoardColumn[] {
  const byState = lists?.byState ?? {};
  const known = new Set(structure.states.map((s) => s.name));
  const columns: BoardColumn[] = structure.states.map((s) => ({
    state: s.name,
    label: nameLabel(s.name),
    done: s.category === "done",
    ids: byState[s.name] ?? noIds,
  }));
  const unknown = Object.entries(byState).filter(([name]) => !known.has(name));
  if (unknown.length > 0) {
    columns.push({
      state: null,
      label: "Unknown",
      done: false,
      ids: unknown.flatMap(([, ids]) => ids),
    });
  }
  return columns;
}

// ---- What the sidebar's tree shows ------------------------------------------------

/**
 * A project's open tickets, work under way first (the later open states, then
 * the earlier; a state no longer listed counts as open), and its done ones.
 */
export function projectLists(
  lists: ProjectTickets,
  structure: Structure,
): { open: string[]; done: string[] } {
  const known = new Set(structure.states.map((s) => s.name));
  const of = (category: Category) =>
    structure.states
      .filter((s) => s.category === category)
      .flatMap((s) => lists.byState[s.name] ?? []);
  const unknown = Object.entries(lists.byState)
    .filter(([name]) => !known.has(name))
    .flatMap(([, ids]) => ids);
  const open = structure.states
    .filter((s) => s.category === "open")
    .toReversed()
    .flatMap((s) => lists.byState[s.name] ?? []);
  return { open: [...open, ...unknown], done: of("done") };
}

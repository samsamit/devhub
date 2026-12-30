// Tickets in the browser (D13, spec 8.6): per-item stores loaded through verbs
// and kept live by hub events. Tickets (tickets.list, every category) and
// projects (projects.list) load together; sessions (sessions.list) and, while
// the rooms feature runs, rooms (rooms.list: linked rooms' members) follow. The
// summaries, the session-to-ticket index and the ids by state are derived
// from them (apply.ts). One shared loader starts with the first component that
// needs it (section, page, board, dialog or session badge) and stops with the
// last.

import {
  callVerb,
  createItemStore,
  emptyState,
  errorText,
  fromItems,
  listenToHub,
  observable,
  remove,
  upsert,
  type HubEvent,
  type ItemState,
} from "@dev-hub/core/client";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { Comment, LinkInfo, Ticket } from "../contract.ts";
import type { StartAs } from "../customisations.ts";
import {
  applyRoomEvent,
  applySessionEvent,
  applyThreadEvent,
  applyTicketEvent,
  deriveProjectTickets,
  deriveSessionTickets,
  deriveSummaries,
  liteOf,
  roomLiteOf,
  type ProjectTickets,
  type RoomItem,
  type RoomLite,
  type SessionLite,
  type SessionTicket,
  type Summary,
  type Thread,
  type ThreadClosed,
  type ThreadPage,
} from "./apply.ts";

/**
 * Where a session stands with the tickets (T-38): on one directly, on its
 * room's as a member (it moves only with its room), or on none.
 */
export type SessionLink =
  | { kind: "none" }
  | { kind: "direct"; ticket: Ticket }
  | { kind: "room"; ticket: Ticket; room: RoomLite };

export type Load = { state: "loading" } | { state: "ready" } | { state: "error"; message: string };

export type Project = { id: string; name: string; path: string; hidden: boolean };

type ProjectsEvent =
  | { type: "projects.added" | "projects.updated"; project: Project }
  | { type: "projects.removed"; id: string };

function applyProjectEvent(state: ItemState<Project>, event: HubEvent): ItemState<Project> {
  const e = event as ProjectsEvent;
  if (e.type === "projects.added" || e.type === "projects.updated") {
    return upsert(state, e.project.id, e.project);
  }
  if (e.type === "projects.removed") return remove(state, e.id);
  return state;
}

const noEvents = <T>(state: ItemState<T>) => state;

export const ticketsStore = createItemStore<Ticket>({ apply: applyTicketEvent });
export const sessionsStore = createItemStore<SessionLite>({ apply: applySessionEvent });
export const projectsStore = createItemStore<Project>({ apply: applyProjectEvent });
export const summariesStore = createItemStore<Summary>({ apply: noEvents });
export const sessionTicketsStore = createItemStore<SessionTicket>({ apply: noEvents });
export const projectTicketsStore = createItemStore<ProjectTickets>({ apply: noEvents });
/** Comment threads, held only for tickets whose page loaded one (spec 3.1). */
export const threadsStore = createItemStore<Thread, HubEvent | ThreadPage | ThreadClosed>({
  apply: applyThreadEvent,
});

/** Linked rooms' members (spec 4.3), from rooms.list; empty while rooms is off, so none show. */
export const roomsStore = createItemStore<RoomLite>({ apply: applyRoomEvent });

const resummarise = () => {
  const [tickets, sessions, rooms] = [
    ticketsStore.getState(),
    sessionsStore.getState(),
    roomsStore.getState(),
  ];
  summariesStore.reset(deriveSummaries(summariesStore.getState(), tickets, sessions, rooms));
  sessionTicketsStore.reset(
    deriveSessionTickets(sessionTicketsStore.getState(), tickets, sessions, rooms),
  );
};
roomsStore.subscribe(resummarise);

/** Whether the rooms feature runs, so a ticket can start in a room. */
export const roomsOn = observable(false);
/** Whether sessions and rooms came in once: before, a ticket's live work can't be told. */
export const workLoaded = observable(false);

/** The rooms, loaded only while the rooms feature runs (tickets doesn't require it). */
function reloadRooms(on: boolean) {
  roomsOn.set(on);
  if (!on) return roomsStore.reset(emptyState);
  return callVerb<{ rooms: RoomItem[] }>("rooms.list")
    .then(({ rooms }) => roomsStore.reset(fromItems(rooms.map(roomLiteOf), (r) => r.id)))
    .catch(() => roomsStore.reset(emptyState));
}
ticketsStore.subscribe(() => {
  resummarise();
  projectTicketsStore.reset(
    deriveProjectTickets(projectTicketsStore.getState(), ticketsStore.getState()),
  );
});
sessionsStore.subscribe(resummarise);

export const loadState = observable<Load>({ state: "loading" });

/**
 * Loads tickets and projects together, so the section never says "No tickets
 * yet." before the projects arrive; either failing is the load's error.
 * Sessions' live status follows; its failure leaves it out.
 */
export async function reload() {
  try {
    const [{ tickets }, { projects }] = await Promise.all([
      callVerb<{ tickets: Ticket[] }>("tickets.list", { category: "all" }),
      callVerb<{ projects: Project[] }>("projects.list", { includeHidden: true }),
    ]);
    projectsStore.reset(fromItems(projects, (p) => p.id));
    ticketsStore.reset(fromItems(tickets, (t) => t.id));
    loadState.set({ state: "ready" });
  } catch (error) {
    loadState.set({ state: "error", message: errorText(error) });
  }
  const sessions = callVerb<{ sessions: SessionLite[] }>("sessions.list")
    .then(({ sessions }) => sessionsStore.reset(fromItems(sessions.map(liteOf), (s) => s.id)))
    .catch(() => undefined);
  // Rooms only while it runs: core's list of running features says (no failing call).
  const rooms = callVerb<{ features: { name: string }[] }>("hub.features")
    .then(({ features }) => reloadRooms(runsRooms(features)))
    .catch(() => undefined);
  void Promise.all([sessions, rooms]).then(() => workLoaded.set(true));
}

const runsRooms = (features: unknown) =>
  Array.isArray(features) && features.some((f: { name?: string }) => f?.name === "rooms");

/**
 * Reloads one project's tickets (after `tickets.restructured`): its items are
 * replaced by the answer, the other projects' kept as they are.
 */
export async function reloadProject(projectId: string): Promise<void> {
  try {
    const { tickets } = await callVerb<{ tickets: Ticket[] }>("tickets.list", {
      projectId,
      category: "all",
    });
    const kept = [...ticketsStore.getState().items.values()].filter(
      (t) => t.projectId !== projectId,
    );
    ticketsStore.reset(fromItems([...kept, ...tickets], (t) => t.id));
  } catch {
    // The next reconnect reloads everything.
  }
}

function onEvent(event: HubEvent) {
  if (event.type === "tickets.restructured") void reloadProject(String(event.projectId));
  ticketsStore.dispatch(event);
  if (event.type === "tickets.commented" || event.type === "tickets.removed") {
    threadsStore.dispatch(event);
  }
  if (event.type.startsWith("sessions.")) sessionsStore.dispatch(event);
  if (event.type.startsWith("projects.")) projectsStore.dispatch(event);
  if (event.type.startsWith("rooms.")) roomsStore.dispatch(event);
  // Rooms switched on or off: its rooms show, or drop out, at once.
  if (event.type === "hub.features") void reloadRooms(runsRooms(event.features));
}

let users = 0;
let stopListening: (() => void) | undefined;

/** One more user of the shared loader: the first loads and listens. Returns its release. */
export function startLoading(): () => void {
  if (users++ === 0) {
    void reload();
    stopListening = listenToHub({
      onEvent,
      onReconnect: () => {
        void reload();
        reloadThreads();
      },
    });
  }
  return () => {
    if (--users === 0) stopListening?.();
  };
}

/** Keeps the shared loader running while any tickets component is on screen. */
export const useLoader = () => useEffect(startLoading, []);

export function useTicketsLoad(): Load {
  useLoader();
  return useSyncExternalStore(loadState.subscribe, loadState.get);
}

export function retryTickets() {
  loadState.set({ state: "loading" });
  void reload();
}

/**
 * How one page's ticket's link fields resolve (tickets.get), asked again
 * whenever the ticket changes; undefined while it loads. Kept per page, so
 * pages open side by side keep their own. dev-hub doesn't watch files.
 */
export function useLinks(ticket: Ticket): Record<string, LinkInfo> | undefined {
  const [links, setLinks] = useState<Record<string, LinkInfo>>();
  const { projectId, id, updatedAt } = ticket;
  useEffect(() => {
    let live = true;
    callVerb<{ links: Record<string, LinkInfo> }>("tickets.get", { projectId, ticketId: id }).then(
      (out) => live && setLinks(out.links),
      () => live && setLinks({}),
    );
    return () => {
      live = false;
    };
  }, [projectId, id, updatedAt]);
  return links;
}

/** How many comments a page loads at a time (spec 3.1). */
export const THREAD_PAGE = 50;

/**
 * Loads a page of a ticket's thread into the thread store: the latest, or
 * the one before the oldest held ("Earlier"). Comments heard meanwhile stay.
 */
export async function loadThread(
  ticket: Pick<Ticket, "projectId" | "id">,
  older = false,
): Promise<void> {
  const held = threadsStore.getState().items.get(ticket.id);
  const before = older ? held?.comments[0]?.seq : undefined;
  const page = await callVerb<{ comments: Comment[]; more: boolean }>("tickets.comments", {
    projectId: ticket.projectId,
    ticketId: ticket.id,
    limit: THREAD_PAGE,
    ...(before !== undefined ? { before } : {}),
  });
  // A page that closed meanwhile wants it no more.
  if (!heldThreads.has(ticket.id)) return;
  threadsStore.dispatch({ type: "tickets.threadPage", ticketId: ticket.id, ...page, older });
  threadsStore.flush();
}

/** The threads open pages hold: per ticket, its project and how many pages show it. */
const heldThreads = new Map<string, { projectId: string; pages: number }>();

/**
 * Holds a ticket's thread while a page shows it, and loads its latest page;
 * the last page to let go drops it from the store, so a closed thread doesn't
 * linger or miss comments unseen. Returns the release and the load.
 */
export function holdThread(ticket: Pick<Ticket, "projectId" | "id">): {
  release: () => void;
  loaded: Promise<void>;
} {
  const held = heldThreads.get(ticket.id);
  heldThreads.set(ticket.id, { projectId: ticket.projectId, pages: (held?.pages ?? 0) + 1 });
  return {
    loaded: loadThread(ticket),
    release: () => {
      const now = heldThreads.get(ticket.id);
      if (now && now.pages > 1)
        return void heldThreads.set(ticket.id, { ...now, pages: now.pages - 1 });
      heldThreads.delete(ticket.id);
      threadsStore.dispatch({ type: "tickets.threadClosed", ticketId: ticket.id });
      threadsStore.flush();
    },
  };
}

/** After a reconnect: every held thread's latest page again, merged with what is held. */
function reloadThreads() {
  for (const [id, { projectId }] of heldThreads) void loadThread({ id, projectId }).catch(() => {});
}

/** The session's link as the stores hold it now. */
export function sessionLink(sessionId: string): SessionLink {
  const rooms = roomsStore.getState().items;
  for (const ticket of ticketsStore.getState().items.values()) {
    if (ticket.sessionIds.includes(sessionId)) return { kind: "direct", ticket };
    for (const id of ticket.roomIds) {
      const room = rooms.get(id);
      if (room?.sessionIds.includes(sessionId)) return { kind: "room", ticket, room };
    }
  }
  return { kind: "none" };
}

// ---- Actions --------------------------------------------------------------------

const ids = (t: Ticket) => ({ projectId: t.projectId, ticketId: t.id });

export const createTicket = (projectId: string, title: string, fields: Record<string, string>) =>
  callVerb<{ ticket: Ticket }>("tickets.create", { projectId, title, fields });
export const moveTicket = (t: Ticket, state: string) =>
  callVerb("tickets.update", { ...ids(t), state });
export const renameTicket = (t: Ticket, title: string) =>
  callVerb("tickets.update", { ...ids(t), title });
export const setField = (t: Ticket, name: string, value: string | null) =>
  callVerb("tickets.setFields", { ...ids(t), fields: { [name]: value } });
export const deleteTicket = (t: Ticket) => callVerb("tickets.delete", ids(t));
export const postComment = (t: Ticket, text: string) =>
  callVerb<{ comment: Comment }>("tickets.comment", { ...ids(t), text });
export const linkSession = (t: Ticket, sessionId: string) =>
  callVerb("tickets.link", { projectId: t.projectId, sessionId, ticketId: t.id });
/** Links a session on another of the project's tickets here, unlinking it there (T-38). */
export const moveSession = (t: Ticket, sessionId: string) =>
  callVerb("tickets.link", { projectId: t.projectId, sessionId, ticketId: t.id, move: true });
export const unlinkSession = (t: Ticket, sessionId: string) =>
  callVerb("tickets.link", { projectId: t.projectId, sessionId, ticketId: null });
export const linkRoom = (t: Ticket, roomId: string) =>
  callVerb("tickets.link", { projectId: t.projectId, roomId, ticketId: t.id });
export const unlinkRoom = (t: Ticket, roomId: string) =>
  callVerb("tickets.link", { projectId: t.projectId, roomId, ticketId: null });
/** A page is linked by its own feature's verb; null unlinks it. */
export const linkPage = (projectId: string, id: string, ticketId: string | null) =>
  callVerb("pages.link", { projectId, id, ticketId });
/** Starts the ticket in a session or a room; a room it already has open comes back as it is. */
export const startTicket = (t: Ticket, as: StartAs, prompt: string) =>
  callVerb<{ session?: { id: string }; room?: { id: string }; existing?: true }>("tickets.start", {
    ...ids(t),
    as,
    ...(prompt.trim() ? { prompt } : {}),
  });

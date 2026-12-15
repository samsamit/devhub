// Pages in the browser (D13): one item store loaded through pages.list per
// project and kept live by pages.saved and pages.removed; a view loads its
// page's HTML with pages.get. A shared loader starts with the first component
// that needs it and stops with the last.

import {
  callVerb,
  createItemStore,
  errorText,
  fromItems,
  listenToHub,
  observable,
  upsert,
  type HubEvent,
  type ItemState,
} from "@dev-hub/core/client";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { Page, PageSummary } from "../contract.ts";
import { applyPagesEvent, itemOf, putPage, type PageItem } from "./apply.ts";

export type Load = { state: "loading" } | { state: "ready" } | { state: "error"; message: string };

export const pagesStore = createItemStore<PageItem>({ apply: applyPagesEvent });
const load = observable<Load>({ state: "loading" });
const projectNames = observable<ReadonlyMap<string, string>>(new Map());

async function reload() {
  try {
    const { projects } = await callVerb<{ projects: { id: string; name: string }[] }>(
      "projects.list",
      { includeHidden: true },
    );
    projectNames.set(new Map(projects.map((p) => [p.id, p.name])));
    const lists = await Promise.all(
      projects.map((p) =>
        callVerb<{ pages: PageSummary[] }>("pages.list", { projectId: p.id }).then((r) => r.pages),
      ),
    );
    const before = pagesStore.getState();
    let state = fromItems<PageItem>([], (p) => p.id);
    for (const summary of lists.flat()) {
      const had = before.items.get(summary.id);
      state = putPage(state, had?.revision === summary.revision ? had : { ...summary, html: null });
    }
    pagesStore.reset(state);
    load.set({ state: "ready" });
  } catch (error) {
    load.set({ state: "error", message: errorText(error) });
  }
}

/** A ticket's chats as `session:<id>` and `room:<id>`, the order as the ticket holds them. */
type TicketChats = { chats: readonly string[] };
type TicketLike = { id: string; sessionIds?: string[]; roomIds?: string[] };
const chatsOf = (t: TicketLike): TicketChats => ({
  chats: [
    ...(t.sessionIds ?? []).map((id) => `session:${id}`),
    ...(t.roomIds ?? []).map((id) => `room:${id}`),
  ],
});

/** Kept current by tickets.upserted for the tickets a Pages tab has asked about. */
export function applyTicketChats(state: ItemState<TicketChats>, event: HubEvent) {
  const e = event as { type: string; ticket?: TicketLike };
  if (e.type !== "tickets.upserted" || !e.ticket || !state.items.has(e.ticket.id)) return state;
  const next = chatsOf(e.ticket);
  return next.chats.join() === state.items.get(e.ticket.id)!.chats.join()
    ? state
    : upsert(state, e.ticket.id, next);
}

/** Tickets' chats (their sessions and rooms), read through tickets.get: pages never imports tickets. */
export const ticketChatsStore = createItemStore<TicketChats>({ apply: applyTicketChats });
const asked = new Set<string>();

function onEvent(event: HubEvent) {
  pagesStore.dispatch(event);
  ticketChatsStore.dispatch(event);
  const e = event as { type: string; project?: { id: string; name: string } };
  if (e.type.startsWith("projects.") && e.project) {
    if (projectNames.get().get(e.project.id) !== e.project.name) {
      projectNames.set(new Map(projectNames.get()).set(e.project.id, e.project.name));
    }
  }
}

let users = 0;
let stopListening: (() => void) | undefined;

/** One more user of the shared loader: the first loads and listens. Returns its release. */
export function startLoading(): () => void {
  if (users++ === 0) {
    void reload();
    stopListening = listenToHub({ onEvent, onReconnect: () => void reload() });
  }
  return () => {
    if (--users === 0) stopListening?.();
  };
}

export function retryPages() {
  load.set({ state: "loading" });
  void reload();
}

/** The pages' load state, without loading by itself (the sidebar's tree starts the loader). */
export const pagesLoadState = { get: load.get, subscribe: load.subscribe };

export function usePagesLoad(): Load {
  useEffect(startLoading, []);
  return useSyncExternalStore(load.subscribe, load.get);
}

export function useProjectName(projectId: string): string | undefined {
  return useSyncExternalStore(projectNames.subscribe, () => projectNames.get().get(projectId));
}

/** Reads one page with its HTML (pages.get) into the store. */
export async function loadPage(projectId: string, id: string): Promise<void> {
  const { page } = await callVerb<{ page: Page }>("pages.get", { projectId, id });
  pagesStore.reset(putPage(pagesStore.getState(), itemOf(page)));
}

export async function deletePage(projectId: string, id: string): Promise<void> {
  await callVerb("pages.delete", { projectId, id });
}

/** A ticket's sessions and rooms, read once with tickets.get and kept live by its events. */
function useTicketChats(ticketId: string): readonly string[] {
  useEffect(() => {
    if (asked.has(ticketId)) return;
    asked.add(ticketId);
    // Held from the ask on, so a tickets.upserted meanwhile lands; the answer then fills it
    // only if no event did.
    const pending: TicketChats = { chats: [] };
    ticketChatsStore.reset(upsert(ticketChatsStore.getState(), ticketId, pending));
    callVerb<{ ticket: TicketLike }>("tickets.get", { ticketId }).then(
      ({ ticket }) => {
        const state = ticketChatsStore.getState();
        if (state.items.get(ticketId) === pending) {
          ticketChatsStore.reset(upsert(state, ticketId, chatsOf(ticket)));
        }
      },
      // Without tickets (or the ticket gone) only the ticket's own pages show.
      () => asked.delete(ticketId),
    );
  }, [ticketId]);
  return useSyncExternalStore(
    ticketChatsStore.subscribe,
    () => ticketChatsStore.getState().items.get(ticketId)?.chats ?? NO_CHATS,
  );
}
const NO_CHATS: readonly string[] = [];

/**
 * The ids of a ticket's pages, the latest change first: those linked to it and, after
 * T-28, those linked to one of its sessions or rooms. The same array until they change.
 */
export function useTicketPageIds(ticketId: string): readonly string[] {
  const chats = useTicketChats(ticketId);
  const joined = useSyncExternalStore(pagesStore.subscribe, () => {
    const { ids, items } = pagesStore.getState();
    return ids
      .filter((id) => {
        const page = items.get(id);
        return (
          page?.ticket?.id === ticketId ||
          (page?.chats ?? []).some((c) => chats.includes(`${c.kind}:${c.id}`))
        );
      })
      .join("\n");
  });
  return useMemo(() => (joined === "" ? [] : joined.split("\n")), [joined]);
}

/** For tests: forgets which tickets' chats were read. */
export function forgetTicketChats() {
  asked.clear();
  ticketChatsStore.reset(fromItems<TicketChats>([], () => ""));
}

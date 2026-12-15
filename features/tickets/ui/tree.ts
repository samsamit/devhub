// Tickets in the sidebar's one tree: those the project's `sidebar` filter
// lists (T-13; by default the open tickets dev-hub works on, those with a
// linked session or room), in its order, the listed ones in a done state
// folded into "Done (n)" at the project's end. A ticket comes and goes live as
// its state, links, fields or sessions change. Whether a ticket is done is the
// server's word (`ticket.category`, from the project's real structure): the
// browser's copy of the structure may not have loaded yet, and its default
// would read a state such as `dropped` or `canceled` as open. Under each
// ticket the rooms and sessions linked to it (claims: they move there from the
// project). A linked room brings its members with it (rooms claims them).
// A ticket the filter leaves out stays in the tree as a hidden node, so what it
// claims leaves the sidebar with it (T-16), except what keeps its place (a
// session in the person's own group) or keeps in view (one needing the person).
// With rooms off, a room's claim falls away (core ignores a claim on a node
// that isn't there).

import {
  customisationStore,
  passes,
  type ItemState,
  type TreeClaim,
  type TreeNode,
  type TreeSnapshot,
  type TreeSource,
} from "@dev-hub/core/client";
import type { Ticket } from "../contract.ts";
import type { SidebarDoc } from "../customisations.ts";
import { projectLists, type ProjectTickets, type Summary } from "./apply.ts";
import {
  loadState,
  projectTicketsStore,
  retryTickets,
  startLoading,
  summariesStore,
  ticketsStore,
  type Load,
} from "./data.ts";
import { sidebarDocNow, sidebarFacts, structureNow } from "./views.ts";

export const DONE = "tickets.done";

/** What a project's sidebar filter makes of a ticket: whether it is listed, and the order. */
export type Listing = { listed: (ticket: Ticket) => boolean; sort: SidebarDoc["sort"] };

const SORTS: Record<SidebarDoc["sort"], ((a: Ticket, b: Ticket) => number) | null> = {
  state: null,
  key: (a, b) => a.number - b.number,
  activity: (a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0),
};

/** The tickets' nodes, by project, and the claims of their linked rooms and sessions. */
export function ticketNodes(
  tickets: ItemState<Ticket>,
  lists: ItemState<ProjectTickets>,
  order: (projectId: string, lists: ProjectTickets) => { open: string[]; done: string[] },
  listing: (projectId: string) => Listing,
): { nodes: TreeNode[]; claims: TreeClaim[] } {
  const nodes: TreeNode[] = [];
  const claims: TreeClaim[] = [];
  for (const projectId of lists.ids) {
    const { open, done } = order(projectId, lists.items.get(projectId)!);
    const { listed, sort } = listing(projectId);
    const all = [...open, ...done]
      .map((id) => tickets.items.get(id))
      .filter((t): t is Ticket => !!t);
    const shown = all.filter(listed);
    const by = SORTS[sort];
    const sorted = by ? shown.toSorted(by) : shown;
    const project = { kind: "project", id: projectId };
    let folded = 0;
    for (const t of sorted) {
      if (t.category === "open") nodes.push({ kind: "ticket", id: t.id, parent: project });
    }
    for (const t of sorted) {
      if (t.category !== "done") continue;
      nodes.push({ kind: "ticket", id: t.id, parent: { kind: DONE, id: projectId } });
      folded++;
    }
    if (folded > 0) nodes.push({ kind: DONE, id: projectId, parent: project, order: 90 });
    // Left out: its claimed sessions and rooms leave the tree with it (T-16).
    const listedNow = new Set(shown);
    for (const t of all) {
      if ((t.sessionIds.length > 0 || t.roomIds.length > 0) && !listedNow.has(t)) {
        nodes.push({ kind: "ticket", id: t.id, parent: project, hidden: true });
      }
    }
  }
  for (const ticket of tickets.items.values()) {
    const parent = { kind: "ticket", id: ticket.id };
    for (const id of ticket.roomIds) claims.push({ child: { kind: "room", id }, parent });
    for (const id of ticket.sessionIds) claims.push({ child: { kind: "session", id }, parent });
  }
  return { nodes, claims };
}

/** What a snapshot shows: its nodes and claims, so an unchanged result keeps its identity. */
const shape = (s: { nodes: TreeNode[]; claims: TreeClaim[] }) =>
  JSON.stringify([s.nodes, s.claims]);

let last:
  | {
      tickets: ItemState<Ticket>;
      lists: ItemState<ProjectTickets>;
      summaries: ItemState<Summary>;
      customisations: unknown;
      load: Load;
      shape: string;
      snapshot: TreeSnapshot;
    }
  | undefined;

const byStructure = (projectId: string, lists: ProjectTickets) =>
  projectLists(lists, structureNow(projectId));

const listingNow =
  (summaries: ItemState<Summary>) =>
  (projectId: string): Listing => {
    const doc = sidebarDocNow(projectId);
    const structure = structureNow(projectId);
    return {
      listed: (t) => passes(doc.show, sidebarFacts(t, structure, summaries.items.get(t.id))),
      sort: doc.sort,
    };
  };

export const ticketsSource: TreeSource = {
  id: "tickets.nodes",
  order: 10,
  subscribe: (listener) => {
    const offs = [
      ticketsStore.subscribe(listener),
      projectTicketsStore.subscribe(listener),
      // The filter may test a ticket's sessions' status.
      summariesStore.subscribe(listener),
      // A project's sidebar filter, and its structure (the states' order and names).
      customisationStore.subscribe(listener),
      loadState.subscribe(listener),
    ];
    return () => offs.forEach((off) => off());
  },
  getSnapshot: () => {
    const tickets = ticketsStore.getState();
    const lists = projectTicketsStore.getState();
    const summaries = summariesStore.getState();
    const customisations = customisationStore.getState();
    const load = loadState.get();
    if (
      last?.tickets === tickets &&
      last.lists === lists &&
      last.summaries === summaries &&
      last.customisations === customisations &&
      last.load === load
    )
      return last.snapshot;
    const tree = ticketNodes(tickets, lists, byStructure, listingNow(summaries));
    const now = shape(tree);
    const snapshot =
      last && last.shape === now && last.load === load
        ? last.snapshot
        : {
            ...tree,
            load: load.state === "error" ? { ...load, retry: retryTickets } : { state: load.state },
          };
    last = { tickets, lists, summaries, customisations, load, shape: now, snapshot };
    return snapshot;
  },
  start: startLoading,
};

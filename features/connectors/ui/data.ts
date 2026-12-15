// Connectors in the browser (D13): stores of link items keyed by project, of
// connections keyed by id, of kinds keyed by name and of unsent edits keyed
// by ticket, each loaded through the connectors verbs and kept live by its
// events; project names come from projects.list and its events. One shared
// loader starts with the first component that needs it and stops with the
// last. Ticket data stays in tickets' own stores.

import {
  callVerb,
  createItemStore,
  errorText,
  fromItems,
  listenToHub,
  observable,
  remove,
  upsert,
  useItem,
  type HubEvent,
  type ItemState,
  type TryResult,
} from "@dev-hub/core/client";
import { useEffect, useSyncExternalStore } from "react";
import type {
  Connection,
  ConnectorsEvent,
  EnrichedStatus,
  Enrichment,
  Kind,
  Link,
  Target,
  TargetState,
  Unsent,
} from "../contract.ts";

export type Load = { state: "loading" } | { state: "ready" } | { state: "error"; message: string };
export type Project = { id: string; name: string; path: string; hidden: boolean };
/** A connection's setup values, by field name: what connectors.add and connectors.edit take. */
export type Values = Record<string, string | boolean | string[]>;
/** A link's entry rule, by the connection's rule fields. */
export type Rule = Record<string, string | boolean>;

type ProjectRemoved = { type: "projects.removed"; id: string };

/** The pure step for link events: an unchanged item keeps its identity. */
export function applyLink(state: ItemState<Link>, event: HubEvent) {
  const e = event as ConnectorsEvent | ProjectRemoved;
  if (e.type === "connectors.link") return upsert(state, e.link.projectId, e.link);
  if (e.type === "connectors.unlinked") return remove(state, e.projectId);
  if (e.type === "projects.removed") return remove(state, e.id);
  return state;
}

export function applyConnection(state: ItemState<Connection>, event: HubEvent) {
  const e = event as ConnectorsEvent;
  if (e.type === "connectors.connection") return upsert(state, e.connection.id, e.connection);
  if (e.type === "connectors.connectionRemoved") return remove(state, e.id);
  return state;
}

function applyProject(state: ItemState<Project>, event: HubEvent) {
  const e = event as
    | { type: "projects.added" | "projects.updated"; project: Project }
    | ProjectRemoved;
  if (e.type === "projects.added" || e.type === "projects.updated") {
    return upsert(state, e.project.id, e.project);
  }
  if (e.type === "projects.removed") return remove(state, e.id);
  return state;
}

/** One ticket's unsent edits, keyed by ticket; a ticket with none has no entry. */
export function applyUnsent(state: ItemState<Unsent[]>, event: HubEvent) {
  const e = event as ConnectorsEvent;
  if (e.type !== "connectors.unsent") return state;
  return e.unsent.length > 0 ? upsert(state, e.ticketId, e.unsent) : remove(state, e.ticketId);
}

/** Every project's unsent edits, grouped by ticket. */
export function unsentByTicket(all: readonly Unsent[]): Map<string, Unsent[]> {
  const out = new Map<string, Unsent[]>();
  for (const u of all) out.set(u.ticketId, [...(out.get(u.ticketId) ?? []), u]);
  return out;
}

/** A project's enrichments, keyed by project; a project with none has no entry. */
export function applyEnrichments(state: ItemState<Enrichment[]>, event: HubEvent) {
  const e = event as ConnectorsEvent | ProjectRemoved;
  if (e.type === "projects.removed") return remove(state, e.id);
  if (e.type !== "connectors.enrichments") return state;
  return e.enrichments.length > 0
    ? upsert(state, e.projectId, e.enrichments)
    : remove(state, e.projectId);
}

/** One ticket's enrichment answers, keyed by ticket, with its project (for Refresh). */
export type TicketAnswers = { projectId: string; statuses: EnrichedStatus[] };
export function applyEnriched(state: ItemState<TicketAnswers>, event: HubEvent) {
  const e = event as ConnectorsEvent;
  if (e.type !== "connectors.enriched") return state;
  return e.statuses.length > 0
    ? upsert(state, e.ticketId, { projectId: e.projectId, statuses: e.statuses })
    : remove(state, e.ticketId);
}

export const linksStore = createItemStore<Link>({ apply: applyLink });
export const enrichmentsStore = createItemStore<Enrichment[]>({ apply: applyEnrichments });
export const enrichedStore = createItemStore<TicketAnswers>({ apply: applyEnriched });
export const connectionsStore = createItemStore<Connection>({ apply: applyConnection });
/** The kinds don't change while dev-hub runs: loaded with the rest, no events. */
export const kindsStore = createItemStore<Kind>({ apply: (state) => state });
export const unsentStore = createItemStore<Unsent[]>({ apply: applyUnsent });
export const projectsStore = createItemStore<Project>({ apply: applyProject });
export const loadState = observable<Load>({ state: "loading" });

async function reload() {
  try {
    const [{ links }, { connections }, { kinds }, { projects }] = await Promise.all([
      callVerb<{ links: Link[] }>("connectors.links", {}),
      callVerb<{ connections: Connection[] }>("connectors.connections", {}),
      callVerb<{ kinds: Kind[] }>("connectors.kinds", {}),
      callVerb<{ projects: Project[] }>("projects.list", { includeHidden: true }),
    ]);
    // The unsent edits are few: every project's, an unlinked one's too (they stay to drop).
    const unsent = (
      await Promise.all(
        projects.map(({ id }) =>
          callVerb<{ unsent: Unsent[] }>("connectors.unsent", { projectId: id }),
        ),
      )
    ).flatMap((r) => r.unsent);
    // Enrichments are few, and their answers one per open ticket: read per project that has one.
    const enriching = (
      await Promise.all(
        projects.map(async ({ id }) => ({
          id,
          enrichments: (
            await callVerb<{ enrichments: Enrichment[] }>("connectors.enrichments", {
              projectId: id,
            })
          ).enrichments,
        })),
      )
    ).filter((p) => p.enrichments.length > 0);
    const answers = (
      await Promise.all(
        enriching.map(async ({ id }) =>
          (
            await callVerb<{ tickets: { ticketId: string; statuses: EnrichedStatus[] }[] }>(
              "connectors.enriched",
              { projectId: id },
            )
          ).tickets.map((t) => ({ ...t, projectId: id })),
        ),
      )
    ).flat();
    enrichmentsStore.reset({
      items: new Map(enriching.map((p) => [p.id, p.enrichments])),
      ids: enriching.map((p) => p.id),
    });
    enrichedStore.reset({
      items: new Map(
        answers.map((a) => [a.ticketId, { projectId: a.projectId, statuses: a.statuses }]),
      ),
      ids: answers.map((a) => a.ticketId),
    });
    projectsStore.reset(fromItems(projects, (p) => p.id));
    kindsStore.reset(fromItems(kinds, (k) => k.kind));
    connectionsStore.reset(fromItems(connections, (c) => c.id));
    linksStore.reset(fromItems(links, (l) => l.projectId));
    const byTicket = unsentByTicket(unsent);
    unsentStore.reset({ items: byTicket, ids: [...byTicket.keys()] });
    loadState.set({ state: "ready" });
  } catch (error) {
    loadState.set({ state: "error", message: errorText(error) });
  }
}

function onEvent(event: HubEvent) {
  if (event.type.startsWith("connectors.")) {
    linksStore.dispatch(event);
    connectionsStore.dispatch(event);
    unsentStore.dispatch(event);
    enrichmentsStore.dispatch(event);
    enrichedStore.dispatch(event);
  }
  if (event.type.startsWith("projects.")) {
    projectsStore.dispatch(event);
    enrichmentsStore.dispatch(event);
    linksStore.dispatch(event);
  }
}

let users = 0;
let stopListening: (() => void) | undefined;

function startLoading(): () => void {
  if (users++ === 0) {
    void reload();
    stopListening = listenToHub({ onEvent, onReconnect: () => void reload() });
  }
  return () => {
    if (--users === 0) {
      stopListening?.();
      loadState.set({ state: "loading" });
    }
  };
}

/** Keeps the shared loader running while a connectors component is on screen; returns its state. */
export function useConnectorsLoad(): Load {
  useEffect(startLoading, []);
  return useSyncExternalStore(loadState.subscribe, loadState.get);
}

export function retryConnectors() {
  loadState.set({ state: "loading" });
  void reload();
}

export const useLink = (projectId: string) => useItem(linksStore, projectId);
export const useConnection = (id: string) => useItem(connectionsStore, id);
export const useKind = (kind: string) => useItem(kindsStore, kind);
export const useUnsent = (ticketId: string) => useItem(unsentStore, ticketId);
export const useEnrichments = (projectId: string) => useItem(enrichmentsStore, projectId);
export const useEnriched = (ticketId: string) => useItem(enrichedStore, ticketId);
export const useProjectName = (id: string) => useItem(projectsStore, id, (p) => p?.name);
/** What a project's tickets call their source ("Linear", a Custom name); undefined when unlinked. */
export const useSourceLabel = (projectId: string) =>
  useItem(linksStore, projectId, (l) => l?.label);

// ---- Actions ---------------------------------------------------------------------

/** Puts a verb's item in its store at once; its event brings the same. */
function storedLink(link: Link) {
  linksStore.dispatch({ type: "connectors.link", link });
  linksStore.flush();
  return link;
}

function storedConnection(connection: Connection) {
  connectionsStore.dispatch({ type: "connectors.connection", connection });
  connectionsStore.flush();
  return connection;
}

export const addConnection = async (input: {
  kind: string;
  label?: string;
  values: Values;
  secret?: string;
}) => {
  const out = await callVerb<{ connection: Connection; targets: Target[] }>(
    "connectors.add",
    input,
  );
  storedConnection(out.connection);
  return out;
};
/** Changes a connection's name or values; with neither, confirms a changed Custom command. */
export const editConnection = async (id: string, change: { label?: string; values?: Values }) =>
  storedConnection(
    (await callVerb<{ connection: Connection }>("connectors.edit", { id, ...change })).connection,
  );
export const setSecret = async (id: string, secret: string) =>
  storedConnection(
    (await callVerb<{ connection: Connection }>("connectors.setSecret", { id, secret })).connection,
  );
export const removeConnection = async (id: string) => {
  await callVerb("connectors.remove", { id });
  connectionsStore.dispatch({ type: "connectors.connectionRemoved", id });
  connectionsStore.flush();
};
export const targetsOf = async (connectionId: string) =>
  (await callVerb<{ targets: Target[] }>("connectors.targets", { connectionId })).targets;

export const linkProject = async (input: {
  projectId: string;
  connectionId: string;
  target: string;
  rule: Rule;
  agentsWrite: boolean;
}) => storedLink((await callVerb<{ link: Link }>("connectors.link", input)).link);
export const configure = async (
  projectId: string,
  change: { rule?: Rule; agentsWrite?: boolean },
) =>
  storedLink(
    (await callVerb<{ link: Link }>("connectors.configure", { projectId, ...change })).link,
  );
export const syncNow = async (projectId: string) =>
  storedLink((await callVerb<{ link: Link }>("connectors.sync", { projectId })).link);
export const unlink = async (projectId: string) => {
  await callVerb("connectors.unlink", { projectId });
  linksStore.dispatch({ type: "connectors.unlinked", projectId });
  linksStore.flush();
};
/** Sends one unsent edit now (a conflict: anyway); its event updates the list. */
export const sendUnsent = (u: Unsent) =>
  callVerb("connectors.send", { projectId: u.projectId, id: u.id });
export const dropUnsent = (u: Unsent) =>
  callVerb("connectors.drop", { projectId: u.projectId, id: u.id });

/** Makes or changes a project's enrichment: the command's values → the project's fields. */
export const saveEnrichment = async (input: {
  projectId: string;
  connectionId: string;
  fields: Record<string, string | null>;
}) => (await callVerb<{ enrichment: Enrichment }>("connectors.enrich", input)).enrichment;
export const removeEnrichment = (projectId: string, connectionId: string) =>
  callVerb("connectors.unenrich", { projectId, connectionId });
/** Refresh: the ticket asked about now; its event brings the answers too. */
export const refreshTicket = async (projectId: string, ticketId: string) => {
  const { statuses } = await callVerb<{ statuses: EnrichedStatus[] }>("connectors.refreshTicket", {
    projectId,
    ticketId,
  });
  enrichedStore.dispatch({ type: "connectors.enriched", projectId, ticketId, statuses });
  enrichedStore.flush();
  return statuses;
};

/** The project's fields a command's value may go into (not a comment thread). */
export async function fieldsOf(projectId: string) {
  const { customisations } = await callVerb<{
    customisations: { document: { fields: { name: string; label: string; type: string }[] } }[];
  }>("hub.customisations", { project: projectId, feature: "tickets", name: "structure" });
  return (customisations[0]?.document.fields ?? []).filter((f) => f.type !== "comments");
}

/** The link's Test: a few records read now, or why they can't be. */
export const testLink = (projectId: string) =>
  callVerb<TryResult>("connectors.test", { project: projectId, refresh: true });

export const undoMapping = (projectId: string) =>
  callVerb<{ restored: number; skipped: number }>("connectors.undoMapping", { projectId });

/** Per target key, the project's detached tickets a link to it would bring back. */
export const detachedOf = async (projectId: string) =>
  (await callVerb<{ targets: Record<string, number> }>("connectors.detached", { projectId }))
    .targets;

type StateDef = { name: string; category: "open" | "done" };

/**
 * The project's states as "Use the target's states" makes them: the target's,
 * in workflow order, then the project's own other states that still hold
 * tickets.
 */
export function statesWith(
  target: readonly TargetState[],
  own: readonly StateDef[],
  held: ReadonlySet<string>,
): StateDef[] {
  const names = new Set(target.map((s) => s.slug));
  return [
    ...target.map((s) => ({ name: s.slug, category: s.category })),
    ...own.filter((s) => !names.has(s.name) && held.has(s.name)),
  ];
}

/** "Use the target's states for this project": an ordinary hub.customise, the person's click. */
export async function adoptTargetStates(projectId: string, target: readonly TargetState[]) {
  const [{ customisations }, { tickets }] = await Promise.all([
    callVerb<{ customisations: { document: { states: StateDef[] } & Record<string, unknown> }[] }>(
      "hub.customisations",
      { project: projectId, feature: "tickets", name: "structure" },
    ),
    callVerb<{ tickets: { state: string }[] }>("tickets.list", { projectId, category: "all" }),
  ]);
  const document = customisations[0]?.document;
  if (!document) throw new Error("the tickets feature isn't running");
  const held = new Set(tickets.map((t) => t.state));
  await callVerb("hub.customise", {
    project: projectId,
    feature: "tickets",
    name: "structure",
    document: { ...document, states: statesWith(target, document.states, held) },
  });
}

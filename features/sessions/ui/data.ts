// The sessions UI's live data (D13, `live-data-ui`): the sessions and project
// names for the sidebar, and one transcript store per open session. While any
// of it is on screen the page listens to the hub; after a reconnect it reloads
// the list and every open transcript. Actions go through verbs only (P4).

import {
  callVerb,
  clearChatDraft,
  closeView,
  createItemStore,
  fromItems,
  layoutStore,
  listenToHub,
  observable,
  treeExpansion,
  type HubEvent,
  type ItemStore,
} from "@dev-hub/core/client";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { ChatItem, SessionGroup, SessionSummary } from "../chat.ts";
import { MODE_INFO, startsWith, type PermissionMode } from "./permission-mode.ts";
import {
  applyGroupsEvent,
  applyProjectsEvent,
  applySessionsEvent,
  applyTranscriptEvent,
  mergeTranscript,
  sortGroups,
  type ProjectName,
} from "./apply.ts";
import type { CommandOption, FileOption } from "./composer.ts";
import {
  requestsChanged,
  sessionChanged,
  sessionForgotten,
  sessionsLoaded,
} from "./notifications.ts";
import { applyRequestEvent, fromRequests, touchesRequests, type Asking } from "./queue.ts";
import { nodeId } from "./sidebar.ts";

export type Load = { state: "loading" } | { state: "ready" } | { state: "error"; message: string };

export const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export const sessionsStore = createItemStore<SessionSummary>({ apply: applySessionsEvent });
export const projectNamesStore = createItemStore<ProjectName>({ apply: applyProjectsEvent });
export const groupsStore = createItemStore<SessionGroup>({ apply: applyGroupsEvent });
/** Per session, the requests waiting for the user (queue.ts); loaded and kept with the list. */
export const askingStore = createItemStore<Asking>({ apply: applyRequestEvent });

// --- The hub connection, shared by the list and the transcripts ------------

type Transcript = {
  store: ItemStore<ChatItem>;
  load: ReturnType<typeof observable<Load>>;
  users: number;
  /** Events received since the latest load was asked for; null when none is in flight. */
  buffer: HubEvent[] | null;
  /** Counts loads, so only the latest one's answer is used. */
  loads: number;
  /** Items a gap in their stream reloaded the transcript for; each reloads once. */
  gapped: Set<string>;
};
const transcripts = new Map<string, Transcript>();

let hubUsers = 0;
let stopHub: (() => void) | undefined;

// --- Sessions appearing ------------------------------------------------------

const appearedListeners = new Set<(session: SessionSummary) => void>();
const announced = new Set<string>();

/**
 * Calls `listener` with each session the hub reports for the first time while
 * the list is loaded (e.g. a subagent that just started). Returns the unsubscribe.
 */
export function onSessionAppeared(listener: (session: SessionSummary) => void): () => void {
  appearedListeners.add(listener);
  return () => void appearedListeners.delete(listener);
}

function noticeAppeared(event: HubEvent) {
  const e = event as { type: string; session?: SessionSummary };
  if (e.type !== "sessions.upserted" || !e.session || listLoad.get().state !== "ready") return;
  const { id } = e.session;
  if (sessionsStore.getState().items.has(id) || announced.has(id)) return;
  announced.add(id);
  for (const l of appearedListeners) l(e.session);
}

/**
 * A session left dev-hub, deleted in this tab, another one or by the lead:
 * it leaves the list, the panes showing it close, its expansion is forgotten.
 */
function sessionRemoved(id: string) {
  sessionsStore.dispatch({ type: "sessions.removed", id });
  clearChatDraft({ kind: "session", id });
  const { views } = layoutStore.getState();
  for (const pane of ["center", "right"] as const) {
    const view = views[pane];
    if (view?.kind === "session" && view.params.id === id) closeView(pane, { replace: true });
  }
  treeExpansion.forget([nodeId("session", id)]);
  sessionForgotten(id);
}

function onEvent(event: HubEvent) {
  noticeAppeared(event);
  const upserted = event as { type: string; session?: SessionSummary };
  if (upserted.type === "sessions.upserted" && upserted.session) sessionChanged(upserted.session);
  const removed = event as { type: string; id?: unknown };
  if (removed.type === "sessions.removed" && typeof removed.id === "string") {
    sessionRemoved(removed.id);
  }
  if (touchesRequests(event)) requestEvent(event);
  sessionsStore.dispatch(event);
  projectNamesStore.dispatch(event);
  groupsStore.dispatch(event);
  const sessionId = (event as { sessionId?: unknown }).sessionId;
  const t = typeof sessionId === "string" ? transcripts.get(sessionId) : undefined;
  if (t && t.users > 0) {
    t.store.dispatch(event);
    t.buffer?.push(event);
  }
}

function onReconnect() {
  if (listUsers > 0) reloadList();
  for (const [id, t] of transcripts) if (t.users > 0) reloadTranscript(id, t);
}

function retainHub(): () => void {
  if (hubUsers++ === 0) stopHub = listenToHub({ onEvent, onReconnect });
  return () => {
    if (--hubUsers === 0) {
      stopHub?.();
      stopHub = undefined;
    }
  };
}

// --- The list: sessions and project names ----------------------------------

const listLoad = observable<Load>({ state: "loading" });
/** Whether the session list (and with it the projects dev-hub lists) has loaded. */
export const listReady = () => listLoad.get().state === "ready";
let listUsers = 0;
let releaseListHub: (() => void) | undefined;

// --- The requests waiting for the user, loaded with the list ------------------

/** Events received since the latest load was asked for; null when none is in flight. */
let requestsBuffer: HubEvent[] | null = null;
let requestsLoads = 0;
const requestsFailed = observable<string | null>(null);

/** Tells notifications which sessions ask, so each counts itself (once). */
const requestsSettled = () => requestsChanged(new Set(askingStore.getState().ids));

/**
 * Requests are few and change the count, so they apply at once: the title,
 * the sidebar's count and the queue's rows move together.
 */
function requestEvent(event: HubEvent) {
  requestsBuffer?.push(event);
  const before = askingStore.getState();
  askingStore.dispatch(event);
  askingStore.flush();
  if (askingStore.getState() !== before) requestsSettled();
}

/** Loads the pending requests; events arriving meanwhile apply on top of the answer. */
function reloadRequests() {
  const load = ++requestsLoads;
  requestsBuffer = [];
  callVerb<{ requests: { sessionId: string; item: ChatItem }[] }>("sessions.pending", {})
    .then(({ requests }) => {
      if (load !== requestsLoads) return;
      const buffered = requestsBuffer ?? [];
      requestsBuffer = null;
      askingStore.reset(buffered.reduce(applyRequestEvent, fromRequests(requests)));
      requestsFailed.set(null);
      requestsSettled();
    })
    .catch((error: unknown) => {
      if (load !== requestsLoads) return;
      requestsBuffer = null;
      requestsFailed.set(errorText(error));
    });
}

/** Why the requests couldn't be loaded, or null; `retryList` asks again. */
export const useRequestsError = () =>
  useSyncExternalStore(requestsFailed.subscribe, requestsFailed.get, requestsFailed.get);

function reloadList() {
  reloadRequests();
  Promise.all([
    callVerb<{ sessions: SessionSummary[] }>("sessions.list", {}),
    callVerb<{ projects: ProjectName[] }>("projects.list"),
    callVerb<{ groups: SessionGroup[] }>("sessions.listGroups", {}),
  ])
    .then(([{ sessions }, { projects }, { groups }]) => {
      sessionsStore.reset(fromItems(sessions, (s) => s.id));
      sessionsLoaded(sessions);
      groupsStore.reset(sortGroups(fromItems(groups, (g) => g.id)));
      projectNamesStore.reset(
        fromItems(
          projects.map(({ id, name, path }) => ({ id, name, path })),
          (p) => p.id,
        ),
      );
      listLoad.set({ state: "ready" });
    })
    .catch((error: unknown) => listLoad.set({ state: "error", message: errorText(error) }));
}

export function retryList() {
  listLoad.set({ state: "loading" });
  reloadList();
}

function subscribeList(listener: () => void) {
  const off = listLoad.subscribe(listener);
  if (listUsers++ === 0) {
    releaseListHub = retainHub();
    reloadList();
  }
  return () => {
    off();
    if (--listUsers === 0) releaseListHub?.();
  };
}

/** Keeps the session list loaded and live for the page's lifetime (notifications need it). */
let listKept = false;
export function keepSessionsList() {
  if (listKept) return;
  listKept = true;
  subscribeList(() => {});
}

/** Keeps the list loaded and live until the returned function runs (the sidebar's tree). */
export const holdSessionsList = () => subscribeList(() => {});

/** The list's load state, without loading by itself. */
export const sessionsListLoad = { get: () => listLoad.get(), subscribe: listLoad.subscribe };

/** Loads the sessions, groups and project names while a component using it is mounted. */
export function useSessionsList(): Load {
  return useSyncExternalStore(subscribeList, listLoad.get, listLoad.get);
}

// --- Transcripts -------------------------------------------------------------

function transcriptOf(id: string): Transcript {
  let t = transcripts.get(id);
  if (!t) {
    const transcript: Transcript = {
      store: createItemStore<ChatItem>({
        apply: applyTranscriptEvent(id, (itemId) => onGap(id, transcript, itemId)),
      }),
      load: observable<Load>({ state: "loading" }),
      users: 0,
      buffer: null,
      loads: 0,
      gapped: new Set(),
    };
    t = transcript;
    transcripts.set(id, t);
  }
  return t;
}

/**
 * A delta started past its item's end: text is missing in between. Reloads
 * the transcript, once per item (a load in flight settles it anyway).
 */
function onGap(id: string, t: Transcript, itemId: string) {
  if (t.buffer !== null || t.users === 0 || t.gapped.has(itemId)) return;
  t.gapped.add(itemId);
  queueMicrotask(() => reloadTranscript(id, t));
}

/**
 * Loads a transcript. Events that arrive while the load is in flight are
 * applied live and also buffered, then merged into the loaded copy
 * (`mergeTranscript`), so a reload neither drops nor repeats text streamed
 * meanwhile.
 */
function reloadTranscript(id: string, t: Transcript) {
  const load = ++t.loads;
  t.buffer = [];
  callVerb<{ session: SessionSummary; items: ChatItem[] }>("sessions.transcript", { id })
    .then(({ session, items }) => {
      if (load !== t.loads) return; // A newer load is on its way.
      const buffered = t.buffer ?? [];
      sessionsStore.dispatch({ type: "sessions.upserted", session });
      // Queued events are in the buffer too; apply them now so the reset doesn't
      // again (their gaps on the old copy don't count: the buffer is still set).
      t.store.flush();
      t.buffer = null;
      t.store.reset(mergeTranscript(id, items, buffered, (itemId) => onGap(id, t, itemId)));
      t.load.set({ state: "ready" });
    })
    .catch((error: unknown) => {
      if (load !== t.loads) return;
      t.buffer = null;
      t.load.set({ state: "error", message: errorText(error) });
    });
}

export function retryTranscript(id: string) {
  const t = transcriptOf(id);
  t.load.set({ state: "loading" });
  reloadTranscript(id, t);
}

/**
 * The transcript store of session `id`, loaded when the first component using
 * it mounts and kept live by the hub while one is mounted.
 */
export function useTranscript(id: string): { store: ItemStore<ChatItem>; load: Load } {
  const t = transcriptOf(id);
  useEffect(() => {
    const t = transcriptOf(id);
    const release = retainHub();
    if (t.users++ === 0) reloadTranscript(id, t);
    return () => {
      release();
      // The store stays (cheap) so a remount reuses it; events stop reaching
      // it, and the next mount reloads it.
      t.users--;
    };
  }, [id]);
  const load = useSyncExternalStore(t.load.subscribe, t.load.get, t.load.get);
  return { store: t.store, load };
}

// --- Actions -----------------------------------------------------------------

const upserted = (session: SessionSummary) => {
  sessionsStore.dispatch({ type: "sessions.upserted", session });
  return session;
};

/** An image as sessions.start and sessions.send take it. */
export type OutgoingImage = { name: string; mediaType: string; data: string };
/** Any other file, as they take it: its name and bytes (base64); Claude gets a copy's path. */
export type OutgoingFile = { name: string; data: string };

export type Effort = NonNullable<SessionSummary["effort"]>;

/** Errors from starting a session that its own view shows once, by session id. */
const startErrors = new Map<string, string>();

/** The error left from starting this session, if any. */
export const startError = (id: string) => startErrors.get(id);

/** The session's view has shown its start error. */
export const forgetStartError = (id: string) => void startErrors.delete(id);

/**
 * Starts a session. sessions.start (an agent's verb too) only takes modes that
 * ask at least as much as default; a looser mode the user picked is then set
 * with sessions.setPermissionMode, the user's own verb. The session exists
 * once sessions.start succeeds: if setting the mode then fails, it still
 * resolves, and the session's view shows the error (`startError`), so a
 * retry can't start it twice.
 */
export async function startSession(
  projectId: string,
  prompt: string,
  extra: {
    model?: string | null;
    effort?: Effort | null;
    permissionMode?: PermissionMode;
    attachments?: OutgoingImage[];
    files?: OutgoingFile[];
  } = {},
): Promise<SessionSummary> {
  const { permissionMode, files, ...rest } = extra;
  const later = permissionMode && !startsWith(permissionMode) ? permissionMode : undefined;
  const { session } = await callVerb<{ session: SessionSummary }>("sessions.start", {
    projectId,
    prompt,
    ...rest,
    ...(files?.length ? { files } : {}),
    // A mode to switch to after starts in default, never in the user's start mode (perhaps
    // auto); unpicked, sessions.start applies the start mode itself.
    ...(later ? { permissionMode: "default" } : permissionMode ? { permissionMode } : {}),
  });
  upserted(session);
  if (!later) return session;
  try {
    return await setPermissionMode(session.id, later);
  } catch (e) {
    startErrors.set(
      session.id,
      `Couldn't switch to ${MODE_INFO[later].label}: ${errorText(e)}. The session runs in ${MODE_INFO[session.permissionMode].label}.`,
    );
    return session;
  }
}

export const setPermissionMode = (id: string, mode: PermissionMode) =>
  callVerb<{ session: SessionSummary }>("sessions.setPermissionMode", { id, mode }).then((r) =>
    upserted(r.session),
  );

export const sendMessage = (
  id: string,
  text: string,
  attachments: OutgoingImage[] = [],
  files: OutgoingFile[] = [],
) =>
  callVerb<{ session: SessionSummary }>("sessions.send", {
    id,
    text,
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(files.length > 0 ? { files } : {}),
  }).then((r) => upserted(r.session));

export const stopSession = (id: string) =>
  callVerb<{ session: SessionSummary }>("sessions.stop", { id }).then((r) => upserted(r.session));

export const interruptSession = (id: string) =>
  callVerb<{ session: SessionSummary }>("sessions.interrupt", { id }).then((r) =>
    upserted(r.session),
  );

export const configureSession = (
  id: string,
  patch: { model?: string | null; effort?: Effort | null },
) =>
  callVerb<{ session: SessionSummary }>("sessions.configure", { id, ...patch }).then((r) =>
    upserted(r.session),
  );

// --- The composer's catalogs: commands, models, files, images ---------------

export type ModelOption = {
  value: string;
  displayName: string;
  description: string;
  /** The canonical id the value stands for, e.g. claude-opus-5-5. */
  resolvedModel: string | null;
  efforts: Effort[];
};
/** What Claude Code applies to a session that sets no model or effort; null: not reported. */
export type CatalogDefaults = { model: string | null; effort: Effort | null };
export type Catalog = {
  commands: CommandOption[];
  models: ModelOption[];
  defaults: CatalogDefaults;
};
type CatalogLoad =
  | { state: "loading" }
  | { state: "ready"; catalog: Catalog }
  | { state: "error"; message: string };

/** A project's catalog older than this is asked for again when the / menu opens. */
const CATALOG_FRESH_MS = 30_000;
const catalogs = new Map<
  string,
  { load: ReturnType<typeof observable<CatalogLoad>>; at: number }
>();

function catalogOf(projectId: string) {
  let entry = catalogs.get(projectId);
  if (!entry) {
    entry = { load: observable<CatalogLoad>({ state: "loading" }), at: 0 };
    catalogs.set(projectId, entry);
  }
  return entry;
}

/**
 * Loads a project's commands and models (sessions.commands), at most once
 * while fresh; `refresh` asks Claude Code again. Resolves with the catalog.
 */
export function loadCatalog(projectId: string, refresh = false): Promise<Catalog> {
  const entry = catalogOf(projectId);
  const current = entry.load.get();
  if (!refresh && current.state === "ready" && Date.now() - entry.at < CATALOG_FRESH_MS) {
    return Promise.resolve(current.catalog);
  }
  entry.at = Date.now();
  return callVerb<Catalog>("sessions.commands", { projectId, ...(refresh ? { refresh } : {}) })
    .then((catalog) => {
      entry.load.set({ state: "ready", catalog });
      return catalog;
    })
    .catch((error: unknown) => {
      entry.at = 0;
      // A list already shown stays; only a first load shows the error.
      if (entry.load.get().state !== "ready") {
        entry.load.set({ state: "error", message: errorText(error) });
      }
      throw error;
    });
}

/** A project's commands and models, loaded on first use. */
export function useCatalog(projectId: string): CatalogLoad {
  const entry = catalogOf(projectId);
  useEffect(() => {
    if (projectId && catalogOf(projectId).at === 0) loadCatalog(projectId).catch(() => {});
  }, [projectId]);
  return useSyncExternalStore(entry.load.subscribe, entry.load.get, entry.load.get);
}

type RunsOn = Pick<SessionSummary, "id" | "model" | "effort" | "status" | "live">;

/**
 * What a running session reports its next turn runs on (sessions.applied), asked
 * again whenever its model, effort, status or process changes; null until it
 * answers, and for a session that isn't running.
 */
export function useApplied(session: RunsOn | undefined): CatalogDefaults | null {
  const sessionId = session?.id;
  const choice = `${sessionId}|${session?.model}|${session?.effort}`;
  const asked = `${choice}|${session?.status}|${session?.live === true}`;
  const [answer, setAnswer] = useState<{
    choice: string;
    applied: CatalogDefaults | null;
  }>();
  useEffect(() => {
    if (!sessionId) return;
    let live = true;
    callVerb<{ applied: CatalogDefaults | null }>("sessions.applied", { id: sessionId }).then(
      (r) => live && setAnswer({ choice, applied: r.applied }),
      () => live && setAnswer({ choice, applied: null }),
    );
    return () => {
      live = false;
    };
  }, [sessionId, choice, asked]);
  // An answer from before a change of model or effort may name what was just changed; one from
  // before a change of status stands until the next is in.
  return answer?.choice === choice ? answer.applied : null;
}

/** Files and folders in a project matching `query` (projects.files), for @-mentions. */
export const searchFiles = (projectId: string, query: string) =>
  callVerb<{ files: FileOption[] }>("projects.files", { id: projectId, query, limit: 30 }).then(
    (r) => r.files,
  );

const attachmentUrls = new Map<string, Promise<string>>();

/** An attachment's image as a data URL (sessions.attachment), fetched once. */
export function loadAttachment(id: string): Promise<string> {
  let url = attachmentUrls.get(id);
  if (!url) {
    url = callVerb<{ dataUrl: string }>("sessions.attachment", { id }).then((r) => r.dataUrl);
    url.catch(() => attachmentUrls.delete(id));
    attachmentUrls.set(id, url);
  }
  return url;
}

export function answer(
  sessionId: string,
  input: {
    requestId: string;
    /** For a question, deny declines to answer. */
    decision: "allow" | "deny";
    answers?: Record<string, string>;
  },
) {
  return callVerb<{ item: ChatItem }>("sessions.answer", { id: sessionId, ...input }).then(
    ({ item }) => {
      const event = { type: "sessions.item", sessionId, item } as HubEvent;
      transcripts.get(sessionId)?.store.dispatch(event);
      requestEvent(event);
    },
  );
}

// --- Housekeeping: titles, deleting, search, groups ----------------------------

export const renameSession = (id: string, title: string) =>
  callVerb<{ session: SessionSummary }>("sessions.rename", { id, title }).then((r) =>
    upserted(r.session),
  );

/** Deletes a session and its subsessions from dev-hub (Claude Code's transcript stays). */
export const removeSession = (id: string) =>
  callVerb<{ removed: string[] }>("sessions.remove", { id }).then(({ removed }) => {
    for (const sid of removed) sessionRemoved(sid);
    return removed;
  });

export type SearchHit = { session: SessionSummary; snippet: string | null };

export const searchSessions = (query: string) =>
  callVerb<{ results: SearchHit[] }>("sessions.search", { query }).then((r) => r.results);

const groupUpserted = (group: SessionGroup) => {
  groupsStore.dispatch({ type: "sessions.groupUpserted", group });
  return group;
};

export const createGroup = (name: string, projectId: string) =>
  callVerb<{ group: SessionGroup }>("sessions.createGroup", { name, projectId }).then((r) =>
    groupUpserted(r.group),
  );

export const renameGroup = (id: string, name: string) =>
  callVerb<{ group: SessionGroup }>("sessions.renameGroup", { id, name }).then((r) =>
    groupUpserted(r.group),
  );

export const removeGroup = (id: string) =>
  callVerb<{ sessions: SessionSummary[] }>("sessions.removeGroup", { id }).then((r) => {
    r.sessions.forEach(upserted);
    groupsStore.dispatch({ type: "sessions.groupRemoved", id });
  });

export const reorderGroups = (ids: string[]) =>
  callVerb<{ groups: SessionGroup[] }>("sessions.reorderGroups", { ids }).then((r) =>
    r.groups.forEach(groupUpserted),
  );

export const moveToGroup = (id: string, groupId: string | null) =>
  callVerb<{ session: SessionSummary }>("sessions.moveToGroup", { id, groupId }).then((r) =>
    upserted(r.session),
  );

// --- "Jump in" asked from a menu -----------------------------------------------

const jumpIns = observable<ReadonlySet<string>>(new Set());

/** Turns the composer on for a subagent's view, as its "Jump in" button does. */
export function requestJumpIn(id: string) {
  if (!jumpIns.get().has(id)) jumpIns.set(new Set([...jumpIns.get(), id]));
}

/** Whether "Jump in" was chosen for subagent `id` from a menu. */
export function useJumpInRequested(id: string): boolean {
  const read = () => jumpIns.get().has(id);
  return useSyncExternalStore(jumpIns.subscribe, read, read);
}

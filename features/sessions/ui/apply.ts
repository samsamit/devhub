// The sessions UI's pure state changes (D13, `live-data-ui`): one `apply` per
// store, plus the sidebar's tree. Unchanged items keep their identity.

import { fromItems, remove, upsert, type HubEvent, type ItemState } from "@dev-hub/core/client";
import type { ChatItem, SessionGroup, SessionSummary, SessionsEvent } from "../chat.ts";

/** A project as the sidebar needs it; read from `projects.list` and its events. */
export type ProjectName = { id: string; name: string; path: string };

export function applySessionsEvent(
  state: ItemState<SessionSummary>,
  event: HubEvent,
): ItemState<SessionSummary> {
  const e = event as SessionsEvent;
  switch (e.type) {
    case "sessions.upserted": {
      const old = state.items.get(e.session.id);
      // A late event must not roll back a newer copy (a verb's answer may arrive first).
      if (old && old.updatedAt > e.session.updatedAt) return state;
      return upsert(state, e.session.id, e.session);
    }
    case "sessions.removed":
      return remove(state, e.id);
    default:
      return state;
  }
}

/** The user's sidebar groups; the id list is kept in group order. */
export function applyGroupsEvent(
  state: ItemState<SessionGroup>,
  event: HubEvent,
): ItemState<SessionGroup> {
  const e = event as SessionsEvent;
  switch (e.type) {
    case "sessions.groupUpserted": {
      const old = state.items.get(e.group.id);
      if (old && old.name === e.group.name && old.order === e.group.order) return state;
      return sortGroups(upsert(state, e.group.id, e.group));
    }
    case "sessions.groupRemoved":
      return remove(state, e.id);
    default:
      return state;
  }
}

/** Groups in their order (ties by id), as `listGroups` returns them. */
export function sortGroups(state: ItemState<SessionGroup>): ItemState<SessionGroup> {
  const order = (id: string) => state.items.get(id)?.order ?? 0;
  const ids = [...state.ids].sort((a, b) => order(a) - order(b) || a.localeCompare(b));
  return ids.every((id, i) => id === state.ids[i]) ? state : { ...state, ids };
}

/** The projects feature's events, read by type name only: features never import each other (D8). */
type ProjectsEvent =
  | { type: "projects.added" | "projects.updated"; project: ProjectName & { hidden?: boolean } }
  | { type: "projects.removed"; id: string };

export function applyProjectsEvent(
  state: ItemState<ProjectName>,
  event: HubEvent,
): ItemState<ProjectName> {
  const e = event as ProjectsEvent;
  switch (e.type) {
    case "projects.added":
    case "projects.updated": {
      const { id, name, path, hidden } = e.project;
      // A hidden project stays out of the sidebar, as projects.list leaves it out.
      if (hidden) return remove(state, id);
      const old = state.items.get(id);
      if (old && old.name === name && old.path === path) return state;
      return upsert(state, id, { id, name, path });
    }
    case "projects.removed":
      return remove(state, e.id);
    default:
      return state;
  }
}

/**
 * Where a streamed delta fits an item's text (`offset`: the text's length
 * before the delta, as the server sends it):
 * - append: the text to add (the whole delta, or the tail the item lacks);
 * - skip: the item already holds all of it;
 * - gap: text between the item's end and the delta is missing.
 * A delta without an offset (an older server) is appended whole.
 */
export type DeltaFit = { kind: "append"; text: string } | { kind: "skip" } | { kind: "gap" };

export function fitDelta(current: string, text: string, offset?: number): DeltaFit {
  if (offset === undefined) return { kind: "append", text };
  if (offset > current.length) return { kind: "gap" };
  const tail = text.slice(current.length - offset);
  return tail ? { kind: "append", text: tail } : { kind: "skip" };
}

/**
 * One session's transcript. `sessions.item` adds or replaces an item;
 * `sessions.delta` appends streamed text to an assistant or thinking item
 * where its offset says it fits (`fitDelta`). A delta that starts past the
 * item's end changes nothing and calls `onGap` with the item id, so the
 * caller can reload. Events for other sessions, and deltas for items not
 * loaded, change nothing.
 */
export const applyTranscriptEvent =
  (sessionId: string, onGap?: (itemId: string) => void) =>
  (state: ItemState<ChatItem>, event: HubEvent): ItemState<ChatItem> => {
    const e = event as SessionsEvent;
    if (e.type === "sessions.item" && e.sessionId === sessionId) {
      return upsert(state, e.item.id, e.item);
    }
    if (e.type === "sessions.delta" && e.sessionId === sessionId) {
      const item = state.items.get(e.itemId);
      if (!item || (item.kind !== "assistant" && item.kind !== "thinking")) return state;
      const fit = fitDelta(item.text, e.text, e.offset);
      if (fit.kind === "gap") onGap?.(item.id);
      if (fit.kind !== "append") return state;
      return upsert(state, item.id, { ...item, text: item.text + fit.text });
    }
    return state;
  };

/** The items in display order, as ChatTranscript takes them. */
export const itemsInOrder = (state: ItemState<ChatItem>): ChatItem[] =>
  state.ids.flatMap((id) => {
    const item = state.items.get(id);
    return item ? [item] : [];
  });

export type SessionTree = {
  /** Top-level session ids per project id, newest first; sessions in a group aren't here. */
  roots: ReadonlyMap<string, readonly string[]>;
  /** Top-level session ids per group id, newest first. */
  grouped: ReadonlyMap<string, readonly string[]>;
  /** Subsession ids per parent id, oldest first (the order they ran in). */
  children: ReadonlyMap<string, readonly string[]>;
};

/**
 * Where each session sits in the sidebar: its id, group and whether it is archived (out of the tree), for every session.
 * The tree changes only when this does (`buildTree` reads nothing else that
 * changes), so the sidebar rebuilds it on this key rather than on every status.
 */
const placements = new WeakMap<ItemState<SessionSummary>, string>();
export function placementKey(state: ItemState<SessionSummary>): string {
  let key = placements.get(state);
  if (key === undefined) {
    key = state.ids
      .map(
        (id) =>
          `${id}:${state.items.get(id)?.groupId ?? ""}${state.items.get(id)?.archivedAt ? ":archived" : ""}`,
      )
      .join("|");
    placements.set(state, key);
  }
  return key;
}

/**
 * The sidebar's tree. Reads only the group and fields a session never changes
 * (project, parent, created time), so it needs rebuilding only when
 * `placementKey` does. A subsession whose parent is unknown shows as a root;
 * a session in a group not in `groupIds` shows under its project.
 */
export function buildTree(
  state: ItemState<SessionSummary>,
  groupIds: ReadonlySet<string> = new Set(),
): SessionTree {
  const roots = new Map<string, SessionSummary[]>();
  const grouped = new Map<string, SessionSummary[]>();
  const children = new Map<string, SessionSummary[]>();
  for (const id of state.ids) {
    const s = state.items.get(id);
    if (!s) continue;
    const [map, key] =
      s.parentId && state.items.has(s.parentId)
        ? [children, s.parentId]
        : s.groupId && groupIds.has(s.groupId)
          ? [grouped, s.groupId]
          : [roots, s.projectId];
    const list = map.get(key) ?? [];
    list.push(s);
    map.set(key, list);
  }
  const ids = (list: SessionSummary[], newestFirst: boolean) =>
    list
      .sort((a, b) => (newestFirst ? -1 : 1) * a.createdAt.localeCompare(b.createdAt))
      .map((s) => s.id);
  return {
    roots: new Map([...roots].map(([k, v]) => [k, ids(v, true)])),
    grouped: new Map([...grouped].map(([k, v]) => [k, ids(v, true)])),
    children: new Map([...children].map(([k, v]) => [k, ids(v, false)])),
  };
}

/**
 * A transcript loaded through `sessions.transcript`, merged with the events
 * that arrived while the load was in flight (`buffered`, in arrival order),
 * so text streamed meanwhile is neither lost nor repeated. The server may
 * have taken its copy before or after any of those events: an item event
 * replaces the item, and each delta's offset says which part of it the item
 * already holds (`fitDelta`). `onGap` hears of a delta that starts past an
 * item's end (text missing in between).
 */
export function mergeTranscript(
  sessionId: string,
  loaded: readonly ChatItem[],
  buffered: readonly HubEvent[],
  onGap?: (itemId: string) => void,
): ItemState<ChatItem> {
  const apply = applyTranscriptEvent(sessionId, onGap);
  return buffered.reduce(
    apply,
    fromItems(loaded, (i) => i.id),
  );
}

/** The ids of `id`'s parent chain, nearest first, stopping at unknown or repeated ids. */
function ancestors(state: ItemState<SessionSummary>, id: string): string[] {
  const chain: string[] = [];
  let parent = state.items.get(id)?.parentId;
  while (parent && state.items.has(parent) && !chain.includes(parent)) {
    chain.push(parent);
    parent = state.items.get(parent)?.parentId;
  }
  return chain;
}

/** The top of `id`'s tree: itself when it has no known parent. */
export const rootOf = (state: ItemState<SessionSummary>, id: string): string =>
  ancestors(state, id).at(-1) ?? id;

/** Whether a session is `id` or below it (at any depth). */
export const isWithin = (state: ItemState<SessionSummary>, sid: string, id: string): boolean =>
  sid === id || ancestors(state, sid).includes(id);

/** Subsessions below `id` (at any depth) that wait for the user, in list order. */
export function waitingDescendants(state: ItemState<SessionSummary>, id: string): string[] {
  return state.ids.filter(
    (sid) => state.items.get(sid)?.status === "waiting" && ancestors(state, sid).includes(id),
  );
}

/**
 * Whether a session that just appeared should open in the right pane: it is a
 * running subsession in the tree of the session shown in the center, and the
 * right pane is empty (an occupied pane is never taken over).
 */
export function opensBeside(
  state: ItemState<SessionSummary>,
  started: SessionSummary,
  centerSessionId: string,
  rightEmpty: boolean,
): boolean {
  if (!rightEmpty || !started.parentId) return false;
  if (started.status !== "running" && started.status !== "starting") return false;
  if (!state.items.has(started.parentId) || !state.items.has(centerSessionId)) return false;
  return rootOf(state, started.parentId) === rootOf(state, centerSessionId);
}

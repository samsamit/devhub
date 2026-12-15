// The open asks in the browser (workspace-cleanup-ask.md 2.6), in every project: loaded through
// workspaces.asks and kept live per ask by workspaces.ask and workspaces.askGone (D13).

import {
  callVerb,
  createItemStore,
  fromItems,
  listenToHub,
  observable,
  remove,
  upsert,
  type HubEvent,
  type NeedsYouGone,
} from "@dev-hub/core/client";
import type { Ask, WorkspacesEvent } from "../contract.ts";

/** The open asks by their workspace's id. */
export const asksStore = createItemStore<Ask>({
  apply: (state, event: HubEvent) => {
    const e = event as WorkspacesEvent;
    if (e.type === "workspaces.ask") return upsert(state, e.ask.workspaceId, e.ask);
    if (e.type === "workspaces.askGone") return remove(state, e.workspaceId);
    return state;
  },
});
export const projectNames = observable<ReadonlyMap<string, string>>(new Map());

/** How each ask that left went, for a card still in front. */
export const went = new Map<string, NeedsYouGone>();
/**
 * What the person has been shown of an ask's changes, kept while they step to other cards:
 * `ask` is the ask's fingerprint it is about, `seen` the fingerprint Remove anyway may send (null
 * until the changes are on screen), `changed` that they came to differ since the card was first
 * drawn, and `files` what the changes on screen hold when read later than the ask.
 */
export type Look = {
  ask: string;
  seen: string | null;
  changed: boolean;
  files: Pick<Ask, "files" | "count"> | null;
};
export const looks = new Map<string, Look>();

/** Counts the asks' events heard: a read answered after one is older than it, and read again. */
let heard = 0;
/** Counts the reads: only the last one started may fill the store. */
let reads = 0;
let retry: ReturnType<typeof setTimeout> | undefined;

async function reload(wait = 2_000): Promise<void> {
  const read = ++reads;
  const before = heard;
  clearTimeout(retry);
  callVerb<{ projects: { id: string; name: string }[] }>("projects.list", {
    includeHidden: true,
  }).then(
    ({ projects }) => projectNames.set(new Map(projects.map((p) => [p.id, p.name]))),
    () => undefined,
  );
  try {
    const { projects } = await callVerb<{ projects: { asks: Ask[] }[] }>("workspaces.asks", {});
    if (read !== reads) return;
    if (heard !== before) return await reload();
    // Events still queued were heard before this read: applied now, not over it.
    asksStore.flush();
    asksStore.reset(
      fromItems(
        projects.flatMap((p) => p.asks),
        (a) => a.workspaceId,
      ),
    );
  } catch {
    // The deck has no place for a feature's failed read: it is read again, less and less often.
    if (read === reads && users > 0) {
      retry = setTimeout(() => void reload(Math.min(wait * 2, 60_000)), wait);
    }
  }
}

function onEvent(event: HubEvent) {
  const e = event as WorkspacesEvent;
  if (e.type !== "workspaces.ask" && e.type !== "workspaces.askGone") return;
  heard++;
  if (e.type === "workspaces.askGone") {
    went.set(e.workspaceId, e.how);
    looks.delete(e.workspaceId);
  } else went.delete(e.ask.workspaceId);
  asksStore.dispatch(event);
}

let users = 0;
let stop: (() => void) | undefined;

/** Keeps the asks loaded and live while something listens. */
export function startLoading(): () => void {
  if (users++ === 0) {
    void reload();
    stop = listenToHub({ onEvent, onReconnect: () => void reload() });
  }
  return () => {
    if (--users > 0) return;
    stop?.();
    // A read under way is no one's any more, and nothing keeps what was read true.
    reads++;
    clearTimeout(retry);
    asksStore.reset(fromItems([], (a: Ask) => a.workspaceId));
  };
}

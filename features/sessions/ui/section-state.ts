// Sessions' sidebar UI state, shared by its parts in the tree and the top
// area: the row being renamed, the deletion waiting for confirmation, the
// last failed action, the search query, and how a row opens its session.

import { observable, openView, revealInTree, treeExpansion, treeShows } from "@dev-hub/core/client";
import { useSyncExternalStore, type MouseEvent } from "react";
import { createGroup, errorText, moveToGroup, sessionsStore } from "./data.ts";
import { GROUP, nodeId } from "./sidebar.ts";

/** The tree node being renamed inline. */
export const renaming = observable<string | null>(null);
/** The deletion waiting for the user's confirmation. */
export const confirming = observable<{ kind: "session" | "group"; id: string } | null>(null);
/** The last failed action's message. */
export const failure = observable<string | null>(null);
/** What the search field holds (SearchRow.tsx), whose results show under it. */
export const searchQuery = observable("");

export const useValue = <T>(value: ReturnType<typeof observable<T>>) =>
  useSyncExternalStore(value.subscribe, value.get, value.get);

export function useIsRenaming(node: string): boolean {
  const read = () => renaming.get() === node;
  return useSyncExternalStore(renaming.subscribe, read, read);
}

/** Runs a sidebar action; a failure shows above the tree. */
export function run(action: Promise<unknown>) {
  failure.set(null);
  action.catch((e: unknown) => failure.set(errorText(e)));
}

/** Makes a group in the project (and moves session `thenMove` into it), then starts renaming it. */
export function newGroup(projectId: string, thenMove?: string) {
  run(
    createGroup("New group", projectId).then(async (group) => {
      if (thenMove) await moveToGroup(thenMove, group.id);
      const node = nodeId(GROUP, group.id);
      treeExpansion.set(nodeId("project", projectId), true);
      treeExpansion.set(node, true);
      revealInTree(node);
      renaming.set(node);
    }),
  );
}

/** An expand/collapse trigger shows its state by its chevron, not a filled background. */
export const openTrigger = "aria-expanded:bg-transparent aria-expanded:hover:bg-muted";

export const openSession = (id: string, pane: "center" | "right" = "center") =>
  openView({ kind: "session", params: { id } }, pane);

export const paneOf = (event: MouseEvent) =>
  event.altKey || event.shiftKey || event.metaKey ? "right" : "center";

/**
 * Whether session `id`'s row can show in the sidebar: false when its top-level
 * session left the tree with a filtered-out ticket (T-16), so inline rename
 * has no row. True when no tree is on screen yet (the sidebar opens first).
 */
export function sessionRowShows(id: string): boolean {
  const { items } = sessionsStore.getState();
  let session = items.get(id);
  const visited = new Set<string>();
  while (session?.parentId && items.has(session.parentId) && !visited.has(session.id)) {
    visited.add(session.id);
    session = items.get(session.parentId);
  }
  return session ? treeShows(nodeId("session", session.id)) !== false : false;
}

/** Opens the tree down to session `id`, so its row shows (for rename and delete from a command). */
export function revealSession(id: string) {
  const { items } = sessionsStore.getState();
  let session = items.get(id);
  while (session?.parentId) {
    treeExpansion.set(nodeId("session", session.parentId), true);
    session = items.get(session.parentId);
  }
  if (session) revealInTree(nodeId("session", session.id));
}

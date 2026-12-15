// Pages in the sidebar's one tree: a project's pages in its "Pages (n)"
// folder, the latest change first, and a ticket's pages claimed under the
// ticket when the tree shows it (else they stay in the folder).

import type {
  ItemState,
  TreeClaim,
  TreeNode,
  TreeSnapshot,
  TreeSource,
} from "@dev-hub/core/client";
import type { PageItem } from "./apply.ts";
import { pagesLoadState, pagesStore, retryPages, startLoading, type Load } from "./data.ts";

export const FOLDER = "pages.folder";
export const PAGE = "pages.page";

export function pageNodes(pages: ItemState<PageItem>): { nodes: TreeNode[]; claims: TreeClaim[] } {
  const nodes: TreeNode[] = [];
  const claims: TreeClaim[] = [];
  const projects = new Set<string>();
  for (const id of pages.ids) {
    const page = pages.items.get(id);
    if (!page) continue;
    projects.add(page.projectId);
    nodes.push({ kind: PAGE, id, parent: { kind: FOLDER, id: page.projectId } });
    if (page.ticket) {
      claims.push({ child: { kind: PAGE, id }, parent: { kind: "ticket", id: page.ticket.id } });
    }
  }
  for (const projectId of projects) {
    nodes.push({
      kind: FOLDER,
      id: projectId,
      parent: { kind: "project", id: projectId },
      order: 85,
    });
  }
  return { nodes, claims };
}

/** What the nodes depend on: each page's place, project and ticket; a save of the same page doesn't move it. */
export function placementOf(pages: ItemState<PageItem>): string {
  return pages.ids
    .map((id) => {
      const p = pages.items.get(id);
      return `${id}:${p?.projectId}:${p?.ticket?.id ?? ""}`;
    })
    .join("|");
}

let last: { placement: string; load: Load; snapshot: TreeSnapshot } | undefined;

export const pagesSource: TreeSource = {
  id: "pages.nodes",
  order: 40,
  subscribe: (listener) => {
    const offs = [pagesStore.subscribe(listener), pagesLoadState.subscribe(listener)];
    return () => offs.forEach((off) => off());
  },
  getSnapshot: () => {
    const pages = pagesStore.getState();
    const load = pagesLoadState.get();
    const placement = placementOf(pages);
    if (last?.placement !== placement || last.load !== load) {
      last = {
        placement,
        load,
        snapshot: {
          ...pageNodes(pages),
          load: load.state === "error" ? { ...load, retry: retryPages } : { state: load.state },
        },
      };
    }
    return last.snapshot;
  },
  start: startLoading,
};

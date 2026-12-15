// A project's tree in the browser (docs/specs/file-view.md 5): each folder loaded through
// projects.folder when it is first opened, and kept, with which are open, while dev-hub is open in
// this browser, so every file of a pane's history finds the tree as it was left. Each row of a
// folder subscribes to that folder alone (D13). Nothing watches the disk: opening the view and
// Refresh read again.

import { callVerb, errorText, observable } from "@dev-hub/core/client";
import { useSyncExternalStore } from "react";
import type { TreeEntry } from "../tree.ts";

export type FolderNode = {
  open: boolean;
  /** What is in it; undefined until it was first read. */
  entries?: readonly TreeEntry[];
  truncated?: boolean;
  /** Why the last read failed. */
  error?: string;
};

const projects = new Map<string, Map<string, ReturnType<typeof observable<FolderNode>>>>();
/** The newest read of each folder, so an older answer doesn't replace a newer one. */
const reads = new WeakMap<object, number>();

function nodeOf(project: string, path: string) {
  let folders = projects.get(project);
  if (!folders) projects.set(project, (folders = new Map()));
  let node = folders.get(path);
  if (!node) folders.set(path, (node = observable<FolderNode>({ open: path === "" })));
  return node;
}

/** For tests: forgets every tree. */
export const forgetTrees = () => projects.clear();

export function useFolder(project: string, path: string): FolderNode {
  const node = nodeOf(project, path);
  return useSyncExternalStore(node.subscribe, node.get);
}

/** Reads a folder; what it held stays on screen until the answer is here. */
export async function loadFolder(project: string, path: string, fresh = false): Promise<void> {
  const node = nodeOf(project, path);
  const mine = (reads.get(node) ?? 0) + 1;
  reads.set(node, mine);
  const done = (next: Omit<FolderNode, "open">) => {
    if (reads.get(node) === mine) node.set({ open: node.get().open, ...next });
  };
  try {
    done(
      await callVerb<{ entries: TreeEntry[]; truncated: boolean }>("projects.folder", {
        id: project,
        path,
        ...(fresh ? { fresh } : {}),
      }),
    );
  } catch (error) {
    // What it held stays, with the reason above it.
    const { entries, truncated } = node.get();
    done({ entries, truncated, error: errorText(error) });
  }
}

export function setFolderOpen(project: string, path: string, open: boolean): void {
  const node = nodeOf(project, path);
  const was = node.get();
  if (was.open !== open) node.set({ ...was, open });
  if (open && !was.entries) void loadFolder(project, path);
}

/**
 * Reads the open folders again, a closed one when it is next opened; done once all are read.
 * `fresh` (Refresh) has git asked again too.
 */
export async function refreshTree(project: string, fresh = false): Promise<void> {
  nodeOf(project, "");
  const loads: Promise<void>[] = [];
  for (const [path, node] of projects.get(project)!) {
    if (node.get().open) {
      loads.push(loadFolder(project, path, fresh));
      continue;
    }
    // A read still on its way is out of date too.
    reads.set(node, (reads.get(node) ?? 0) + 1);
    node.set({ open: false });
  }
  await Promise.all(loads);
}

/** Opens the folders above a file, so its row shows. */
export function revealInTree(project: string, path: string): void {
  const parts = path.split("/").slice(0, -1);
  parts.forEach((_, i) => setFolderOpen(project, parts.slice(0, i + 1).join("/"), true));
}

// "Browse files" on a file opens the files view at it with the tree in sight, also where a narrow
// pane shows one side at a time. In memory: a view's params go into the URL.
let treeFirst = false;
export const askTreeFirst = () => void (treeFirst = true);
export const takeTreeFirst = (): boolean => {
  const was = treeFirst;
  treeFirst = false;
  return was;
};

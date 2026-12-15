// The width of a file tree beside what it opens, and whether it is collapsed (T-75): one choice
// per browser, in localStorage, for each place that has such a tree (a PR's Files changed, a
// project's files). The place makes its state once, under its own key; `FileTreeSplit` draws it.

import { observable } from "./store.ts";

export type FileTreeState = { width: number; collapsed: boolean };

/** The tree's width in px: what it starts at and resets to, and how far it resizes. */
export const TREE_WIDTH = { default: 224, min: 160, max: 480 } as const;

const clamped = (width: number) =>
  Math.round(Math.min(TREE_WIDTH.max, Math.max(TREE_WIDTH.min, width)));

function read(key: string): FileTreeState {
  let saved: Partial<Record<keyof FileTreeState, unknown>> | null = null;
  try {
    saved = JSON.parse(globalThis.localStorage?.getItem(key) ?? "null");
  } catch {
    // Unreadable: the defaults.
  }
  return {
    width: typeof saved?.width === "number" ? clamped(saved.width) : TREE_WIDTH.default,
    collapsed: saved?.collapsed === true,
  };
}

export type FileTreeStore = {
  get: () => FileTreeState;
  subscribe: (listener: () => void) => () => void;
  /** Changes the width, the collapse or both, remembered in this browser. */
  change: (change: Partial<FileTreeState>) => void;
};

/** The state kept under `key` in localStorage; make it once, at module level. */
export function createFileTreeStore(key: string): FileTreeStore {
  const state = observable(read(key));
  // Another window's change, so the two don't write over each other.
  if (typeof window !== "undefined") {
    window.addEventListener("storage", (e) => {
      if (e.key === key) state.set(read(key));
    });
  }
  return {
    get: state.get,
    subscribe: state.subscribe,
    change: (change) => {
      const was = state.get();
      const next = { ...was, ...change };
      next.width = clamped(next.width);
      if (next.width === was.width && next.collapsed === was.collapsed) return;
      state.set(next);
      try {
        globalThis.localStorage?.setItem(key, JSON.stringify(next));
      } catch {
        // Not saved; it still holds for this page.
      }
    },
  };
}

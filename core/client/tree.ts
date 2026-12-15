// The sidebar's one tree (LOCAL-59, docs/specs/sidebar-tree.md): features
// contribute nodes through `defineFeatureUi({ sidebarTree })` and core merges
// them. Core never names a feature: kinds are strings, like badges' `on`.
//
// - A source is a small external store. Its snapshot lists nodes (each with
//   its own parent, null for a root) and claims (one feature moving another
//   feature's node under one of its own: a ticket claims its linked sessions).
// - `mergeTree` is the pure part: a node goes where a claim puts it, else
//   where it says; a claim to a missing parent, or one making a loop, is
//   ignored; a node whose parent is missing doesn't show. A hidden node is in
//   the tree for claims but never shows, nor does what they move under it (a
//   ticket the filter leaves out takes its sessions with it); a node may keep
//   its place against claims, or keep in view (it goes only where it shows).
//   A node that folds draws no rows under it, yet what is under it stays in
//   the tree (a room folds in its members, T-81).
//   Each parent's list
//   of children keeps its identity while unchanged, so a row re-renders only
//   when its own children change (D13).
// - Expansion per node and the projects mode (one at a time, or all) are the
//   user's, kept in this browser.

import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from "react";

/** An item in the tree: its kind (`project`, `ticket`, `session`, a feature's own) and id. */
export type TreeRef = { kind: string; id: string };

/** A node's key in the tree, `kind:id`. */
export const treeKey = (ref: TreeRef): string => `${ref.kind}:${ref.id}`;

/** The key's kind and id; null for a malformed key. */
export function parseTreeKey(key: string): TreeRef | null {
  const at = key.indexOf(":");
  return at < 1 ? null : { kind: key.slice(0, at), id: key.slice(at + 1) };
}

export type TreeNode = TreeRef & {
  /** Where it goes unless a claim moves it; null makes it a root (a project). */
  parent: TreeRef | null;
  /**
   * Its place among its parent's children, instead of its source's `order`:
   * a folder of done items sinks to the end with a high one.
   */
  order?: number;
  /** A root's name: its row and the project switcher show it. */
  label?: string;
  /** A root's tooltip, e.g. the project's folder. */
  detail?: string;
  /**
   * In the tree for claims but never shown, nor what claims move under it: a
   * ticket the sidebar's filter leaves out takes its sessions out with it.
   */
  hidden?: boolean;
  /**
   * What claims may do with it: `place`, nothing (the person put it there, in
   * their own group); `view`, move it only under a node that shows (it needs
   * the person, so it never leaves the tree with a hidden claimer).
   */
  keep?: "place" | "view";
  /**
   * A root drawn outside the tree, by its feature's own row elsewhere (the
   * lead's entry in the top area draws the sessions it claims, T-65): never
   * among the roots, but what claims move under it counts as shown, so a node
   * that keeps in view stays there. `TreeBranch` draws its children.
   */
  outside?: boolean;
  /**
   * Its children, its own and those claims move under it, get no rows: the
   * node's own row stands for them (a room folds in its members, T-81). They
   * stay in the tree, so one that keeps in view stays put under it, and a
   * project still counts them; `treeShows` is false for them.
   */
  folds?: boolean;
};

/** A source moving a node (any feature's) under one of its own. */
export type TreeClaim = { child: TreeRef; parent: TreeRef };

export type TreeLoad =
  | { state: "loading" }
  | { state: "ready" }
  | { state: "error"; message: string; retry: () => void };

export type TreeSnapshot = {
  nodes: readonly TreeNode[];
  claims?: readonly TreeClaim[];
  /** Whether the source's data is loading or failed; ready when absent. */
  load?: TreeLoad;
};

export type TreeSource = {
  /** Unique across features, usually `<feature>.<thing>`. */
  id: string;
  /** Lower comes first among a parent's children. */
  order?: number;
  subscribe: (listener: () => void) => () => void;
  /** The same object until something in it changes. */
  getSnapshot: () => TreeSnapshot;
  /** Starts loading while the tree is shown; returns the function that stops. */
  start?: () => () => void;
};

export type TreeShape = {
  /** Root keys, in source order. */
  roots: readonly string[];
  nodes: ReadonlyMap<string, TreeNode>;
  /** Each shown node's children, in order; absent for a node with none. */
  children: ReadonlyMap<string, readonly string[]>;
  /** Each shown node's parent (null for a root), folded ones included. */
  parents: ReadonlyMap<string, string | null>;
  /** Shown nodes with no row: under a node that folds (`TreeNode.folds`). */
  folded: ReadonlySet<string>;
  /** Sources that are loading or failed. */
  loads: readonly { source: string; load: Exclude<TreeLoad, { state: "ready" }> }[];
};

export const emptyTree: TreeShape = {
  roots: [],
  nodes: new Map(),
  children: new Map(),
  parents: new Map(),
  folded: new Set(),
  loads: [],
};

const none: readonly string[] = [];

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * One tree from the sources' snapshots (given in source order). `prev` lends
 * its arrays to lists that didn't change.
 */
export function mergeTree(
  snapshots: readonly { source: string; order?: number; snapshot: TreeSnapshot }[],
  prev: TreeShape = emptyTree,
): TreeShape {
  const sorted = snapshots
    .map((s, at) => ({ ...s, at }))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.at - b.at);
  const nodes = new Map<string, TreeNode>();
  const rank = new Map<string, [number, number]>();
  let seq = 0;
  for (const { order = 0, snapshot } of sorted) {
    for (const node of snapshot.nodes) {
      const key = treeKey(node);
      if (nodes.has(key)) continue;
      nodes.set(key, node);
      rank.set(key, [node.order ?? order, seq++]);
    }
  }
  // The first claim on a node wins (sources in order).
  const claimed = new Map<string, string>();
  for (const { snapshot } of sorted) {
    for (const claim of snapshot.claims ?? []) {
      const child = treeKey(claim.child);
      const parent = treeKey(claim.parent);
      if (
        !claimed.has(child) &&
        nodes.has(child) &&
        nodes.get(child)!.keep !== "place" &&
        nodes.has(parent) &&
        child !== parent
      ) {
        claimed.set(child, parent);
      }
    }
  }
  const own = (key: string): string | null => {
    const parent = nodes.get(key)!.parent;
    return parent ? treeKey(parent) : null;
  };
  const parentOf = new Map<string, string | null>();
  for (const key of nodes.keys()) parentOf.set(key, claimed.get(key) ?? own(key));
  // A claim that makes a loop gives way to the node's own parent.
  for (const key of nodes.keys()) {
    const seen = new Set([key]);
    for (let at = parentOf.get(key); at; at = parentOf.get(at) ?? null) {
      if (seen.has(at)) {
        parentOf.set(key, own(key));
        break;
      }
      seen.add(at);
    }
  }
  // Shown: a root, or a node whose parent is shown; never a hidden one.
  let shown = new Map<string, boolean>();
  const isShown = (key: string, depth = 0): boolean => {
    const known = shown.get(key);
    if (known !== undefined) return known;
    const parent = parentOf.get(key);
    const value =
      !nodes.get(key)?.hidden &&
      (parent === null ? true : parent !== undefined && depth < 64 && isShown(parent, depth + 1));
    shown.set(key, value);
    return value;
  };
  // One that keeps in view and isn't shown where a claim puts it goes back to its own place.
  // Ancestors first: one under another that goes back may show again where it is (a room
  // that needs the person leaves a hidden ticket, and its waiting members stay with it).
  const back = new Set(
    [...claimed.keys()].filter(
      (key) => nodes.get(key)!.keep === "view" && parentOf.get(key) === claimed.get(key),
    ),
  );
  for (const key of back) if (isShown(key)) back.delete(key);
  const backAbove = (key: string): boolean => {
    for (let at = parentOf.get(key), n = 0; at && n < 64; at = parentOf.get(at), n++) {
      if (back.has(at)) return true;
    }
    return false;
  };
  // Each round moves at least one, so it ends; the bound is a guard.
  for (let round = 0, max = back.size; round <= max; round++) {
    const going = [...back].filter((key) => !isShown(key) && !backAbove(key));
    if (going.length === 0) break;
    for (const key of going) {
      parentOf.set(key, own(key));
      back.delete(key);
    }
    shown = new Map();
    // Those still waiting whose place shows now stay there.
    for (const key of back) if (isShown(key)) back.delete(key);
  }
  // Folded: under a node that folds, at any depth.
  const foldedMemo = new Map<string, boolean>();
  const isFolded = (key: string, depth = 0): boolean => {
    const known = foldedMemo.get(key);
    if (known !== undefined) return known;
    const parent = parentOf.get(key);
    const value =
      parent !== null &&
      parent !== undefined &&
      depth < 64 &&
      (nodes.get(parent)?.folds === true || isFolded(parent, depth + 1));
    foldedMemo.set(key, value);
    return value;
  };
  const lists = new Map<string, string[]>();
  const roots: string[] = [];
  const parents = new Map<string, string | null>();
  const folded = new Set<string>();
  for (const key of nodes.keys()) {
    if (!isShown(key)) continue;
    const parent = parentOf.get(key)!;
    parents.set(key, parent);
    if (isFolded(key)) {
      folded.add(key);
      continue;
    }
    if (parent === null) {
      if (!nodes.get(key)!.outside) roots.push(key);
    } else {
      const list = lists.get(parent);
      if (list) list.push(key);
      else lists.set(parent, [key]);
    }
  }
  const byRank = (a: string, b: string) => {
    const [ra, sa] = rank.get(a)!;
    const [rb, sb] = rank.get(b)!;
    return ra - rb || sa - sb;
  };
  roots.sort(byRank);
  const children = new Map<string, readonly string[]>();
  for (const [parent, list] of lists) {
    list.sort(byRank);
    const old = prev.children.get(parent);
    children.set(parent, old && sameList(old, list) ? old : list);
  }
  const loads = sorted.flatMap(({ source, snapshot }) =>
    snapshot.load && snapshot.load.state !== "ready" ? [{ source, load: snapshot.load }] : [],
  );
  return {
    roots: sameList(prev.roots, roots) ? prev.roots : roots,
    nodes,
    children,
    parents,
    folded: sameSet(prev.folded, folded) ? prev.folded : folded,
    loads: sameLoads(prev.loads, loads) ? prev.loads : loads,
  };
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((x) => b.has(x));

/** Same sources in the same state: a source rebuilding its snapshot makes a new load object. */
function sameLoads(a: TreeShape["loads"], b: TreeShape["loads"]): boolean {
  return (
    a.length === b.length &&
    a.every((x, i) => {
      const y = b[i]!;
      if (x.source !== y.source || x.load.state !== y.load.state) return false;
      return x.load.state !== "error" || x.load.message === (y.load as { message: string }).message;
    })
  );
}

export type TreeStore = {
  getState: () => TreeShape;
  subscribe: (listener: () => void) => () => void;
  /** Starts every source's loading; returns the function that stops them. */
  start: () => () => void;
};

/** The merged tree of these sources, rebuilt when a source's snapshot changes. */
export function createTreeStore(sources: readonly TreeSource[]): TreeStore {
  let snapshots: TreeSnapshot[] | null = null;
  let shape = emptyTree;
  const read = () => {
    const next = sources.map((s) => s.getSnapshot());
    if (snapshots && next.every((s, i) => s === snapshots![i])) return shape;
    snapshots = next;
    shape = mergeTree(
      sources.map((s, i) => ({ source: s.id, order: s.order, snapshot: next[i]! })),
      shape,
    );
    return shape;
  };
  return {
    getState: read,
    subscribe: (listener) => {
      const offs = sources.map((s) => s.subscribe(listener));
      return () => offs.forEach((off) => off());
    },
    start: () => {
      const stops = sources.flatMap((s) => (s.start ? [s.start()] : []));
      return () => stops.forEach((stop) => stop());
    },
  };
}

let shownTree: TreeStore | null = null;
/** The shell's drawing of a node's children, for `TreeBranch` (rows outside the tree). */
let shownBranch: ComponentType<{ node: string }> | null = null;
/** Who follows which tree is on screen (it is set after the first render). */
const swapListeners = new Set<() => void>();

/**
 * For the shell: the tree on screen, which `revealInTree` opens, and how it
 * draws a node's children (`Branch`) for `TreeBranch`. Returns the function
 * that clears it.
 */
export function showTree(store: TreeStore, Branch?: ComponentType<{ node: string }>): () => void {
  shownTree = store;
  shownBranch = Branch ?? null;
  for (const l of swapListeners) l();
  return () => {
    if (shownTree !== store) return;
    shownTree = null;
    shownBranch = null;
    for (const l of swapListeners) l();
  };
}

/** Follows the tree on screen: its changes, and another tree taking its place. */
function subscribeShown(listener: () => void): () => void {
  let off = shownTree?.subscribe(listener);
  const swapped = () => {
    off?.();
    off = shownTree?.subscribe(listener);
    listener();
  };
  swapListeners.add(swapped);
  return () => {
    swapListeners.delete(swapped);
    off?.();
  };
}

/**
 * The children of node `key` in the tree on screen (the same array while
 * unchanged; empty when none or no tree is shown). For a row outside the tree
 * that draws an `outside` node's children (T-65).
 */
export function useShownChildren(key: string): readonly string[] {
  const read = () => shownTree?.getState().children.get(key) ?? none;
  return useSyncExternalStore(subscribeShown, read, read);
}

const outsideMemo = new WeakMap<TreeShape, ReadonlySet<string>>();
const noKeys: ReadonlySet<string> = new Set();

/** The nodes an `outside` node holds in this tree, drawn by a row outside it. */
function drawnOutside(shape: TreeShape): ReadonlySet<string> {
  let keys = outsideMemo.get(shape);
  if (!keys) {
    const found = new Set<string>();
    for (const [key, parent] of shape.parents) {
      if (parent && shape.nodes.get(parent)?.outside) found.add(key);
    }
    keys = found;
    outsideMemo.set(shape, keys);
  }
  return keys;
}

const readOutside = () => (shownTree ? drawnOutside(shownTree.getState()) : noKeys);

/**
 * The keys of the nodes drawn outside the tree on screen (claimed by an
 * `outside` node), read now: a project's counts leave them out (T-65).
 */
export const drawnOutsideNow = readOutside;

/** The same, following the tree on screen. */
export const useDrawnOutside = (): ReadonlySet<string> =>
  useSyncExternalStore(subscribeShown, readOutside, readOutside);

const BranchContext = createContext<string | null>(null);

/**
 * The `outside` node a row is drawn under, by `TreeBranch`; null in the tree.
 * A row there may say more (a session names its project, T-65).
 */
export const useTreeBranch = (): string | null => useContext(BranchContext);

/**
 * Draws the children of `outside` node `node` as the tree draws them (each
 * kind's row, their own children nested), for a row outside the tree; nothing
 * while no tree is on screen.
 */
export function TreeBranch({ node }: { node: string }): ReactNode {
  const Branch = useSyncExternalStore(subscribeShown, readBranch, readBranch);
  return Branch
    ? createElement(BranchContext.Provider, { value: node }, createElement(Branch, { node }))
    : null;
}
const readBranch = () => shownBranch;

/**
 * Opens every node above `key` in the tree on screen, and in one-project
 * mode shows its project, so its row is there (e.g. before an inline rename
 * from a command). False when the node isn't in the tree.
 */
export function revealInTree(key: string): boolean {
  const shape = shownTree?.getState();
  // A folded node has no row to show: its drawn parent stands for it.
  if (!shape?.parents.has(key) || shape.folded.has(key)) return false;
  let root = key;
  for (let at = shape.parents.get(key) ?? null; at; at = shape.parents.get(at) ?? null) {
    treeExpansion.set(at, true);
    root = at;
  }
  // A node drawn outside the tree (under a top-area row) needs no project shown.
  if (projectsMode.get().mode === "one" && !shape.nodes.get(root)?.outside) {
    projectsMode.set({ current: root });
  }
  return true;
}

/**
 * Where node `key` sits in the tree on screen: its parent's key, null for a
 * root, undefined when it isn't shown (or no tree is). A claim may have moved
 * it from the place it gives itself.
 */
export function shownParentOf(key: string): string | null | undefined {
  return shownTree?.getState().parents.get(key);
}

/**
 * Whether node `key` shows in the tree on screen; undefined when no tree is
 * on screen. False for a node a hidden one took out (a filtered-out ticket's),
 * and for one folded into its parent, which has no row of its own.
 */
export function treeShows(key: string): boolean | undefined {
  if (!shownTree) return undefined;
  const shape = shownTree.getState();
  return shape.parents.has(key) && !shape.folded.has(key);
}

/** A node's children in the tree (the same array while unchanged); empty when none. */
export function useTreeChildren(store: TreeStore, key: string): readonly string[] {
  const read = () => store.getState().children.get(key) ?? none;
  return useSyncExternalStore(store.subscribe, read, read);
}

// --- Remembered state ----------------------------------------------------------

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

function browserStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function readJson(storage: Storage | null, key: string): unknown {
  try {
    const text = storage?.getItem(key);
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

function writeJson(storage: Storage | null, key: string, value: unknown) {
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    // Not saved; it still holds for this page.
  }
}

const EXPANDED_KEY = "dev-hub.sidebar.expanded";

/** The user's expand or collapse choice per node; `storage` defaults to localStorage (guarded). */
export function createExpansionStore(storage: Storage | null = browserStorage()) {
  const raw = readJson(storage, EXPANDED_KEY);
  let state: Record<string, boolean> =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? Object.fromEntries(
          Object.entries(raw).filter((e): e is [string, boolean] => typeof e[1] === "boolean"),
        )
      : {};
  const listeners = new Set<() => void>();
  const save = () => {
    writeJson(storage, EXPANDED_KEY, state);
    for (const l of listeners) l();
  };
  return {
    get: (key: string): boolean | undefined => state[key],
    set(key: string, open: boolean) {
      if (state[key] === open) return;
      state = { ...state, [key]: open };
      save();
    },
    /** Drops the choice for nodes that are gone. */
    forget(keys: readonly string[]) {
      if (!keys.some((k) => k in state)) return;
      state = Object.fromEntries(Object.entries(state).filter(([k]) => !keys.includes(k)));
      save();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export const treeExpansion = createExpansionStore();

/** Whether node `key` is open: the user's saved choice, else `fallback`. */
export function useTreeExpanded(
  key: string,
  fallback: boolean,
): [boolean, (open: boolean) => void] {
  const read = () => treeExpansion.get(key) ?? fallback;
  const open = useSyncExternalStore(treeExpansion.subscribe, read, read);
  const set = useCallback((next: boolean) => treeExpansion.set(key, next), [key]);
  return [open, set];
}

/** How the tree shows projects: one at a time (with the one shown), or all at once. */
export type ProjectsMode = { mode: "one" | "all"; current: string | null };

const MODE_KEY = "dev-hub.sidebar.projects";

export function createProjectsModeStore(storage: Storage | null = browserStorage()) {
  const raw = readJson(storage, MODE_KEY) as Partial<ProjectsMode> | null;
  let state: ProjectsMode = {
    mode: raw?.mode === "one" ? "one" : "all",
    current: typeof raw?.current === "string" ? raw.current : null,
  };
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(next: Partial<ProjectsMode>) {
      const merged = { ...state, ...next };
      if (merged.mode === state.mode && merged.current === state.current) return;
      state = merged;
      writeJson(storage, MODE_KEY, state);
      for (const l of listeners) l();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export const projectsMode = createProjectsModeStore();

export function useProjectsMode(): ProjectsMode {
  return useSyncExternalStore(projectsMode.subscribe, projectsMode.get, projectsMode.get);
}

/** The root one-project mode shows: the chosen one while it is there, else the first. */
export function currentRoot(roots: readonly string[], current: string | null): string | null {
  return current !== null && roots.includes(current) ? current : (roots[0] ?? null);
}

// --- Keyboard ------------------------------------------------------------------

/**
 * The attribute on the element holding one node's row and children, and the
 * one on its row's main control (with `data-expanded` when it opens). The
 * shell's key handler reads these from the DOM; a feature's row sets them.
 */
export const TREE_NODE = "data-tree-node";
export const TREE_ITEM = "data-tree-item";

/** A visible row: its node, how deep it sits, and whether it is open (null: nothing to open). */
export type TreeRow = { node: string; level: number; expanded: boolean | null };

export type TreeNavAction =
  | { type: "focus"; node: string }
  | { type: "expand"; node: string }
  | { type: "collapse"; node: string };

/** What an arrow, Home or End key does on row `current`; null leaves the key alone. */
export function treeNavKey(
  rows: readonly TreeRow[],
  current: string,
  key: string,
): TreeNavAction | null {
  const at = rows.findIndex((r) => r.node === current);
  const row = rows[at];
  if (!row) return null;
  const focus = (r: TreeRow | undefined) => (r ? { type: "focus" as const, node: r.node } : null);
  switch (key) {
    case "ArrowDown":
      return focus(rows[at + 1]);
    case "ArrowUp":
      return focus(rows[at - 1]);
    case "Home":
      return focus(rows[0]);
    case "End":
      return focus(rows.at(-1));
    case "ArrowRight":
      if (row.expanded === false) return { type: "expand", node: row.node };
      if (row.expanded === true && rows[at + 1] && rows[at + 1]!.level > row.level) {
        return focus(rows[at + 1]);
      }
      return null;
    case "ArrowLeft":
      if (row.expanded === true) return { type: "collapse", node: row.node };
      for (let i = at - 1; i >= 0; i--) {
        if (rows[i]!.level < row.level) return focus(rows[i]);
      }
      return null;
    default:
      return null;
  }
}

/** The tree on screen, or null when none is: the context picker shows it with checkboxes. */
export const shownTreeStore = (): TreeStore | null => shownTree;

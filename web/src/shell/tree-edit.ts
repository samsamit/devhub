// What core's form does to a `tree` field's nodes (ADR 0017): paths into the
// tree, where an added or moved node goes, what the limits allow, and the
// problem a check message names. Pure; the editor (TreeEditor.tsx) draws it.

import { type NodeField, type TreeKind } from "@dev-hub/core/client";

export type Node = Record<string, unknown>;
/** Indexes down from the top: [1, 0] is the first child of the second node. */
export type Path = readonly number[];

/** Where a node goes, by the node it goes in, before or after (resolved before anything moves). */
export type Target = { inside: Path } | { before: Path } | { after: Path };

export const isBranch = (n: Node): boolean => Array.isArray(n.children);
export const kidsOf = (n: Node): Node[] => (isBranch(n) ? (n.children as Node[]) : []);

export const samePath = (a: Path, b: Path) =>
  a.length === b.length && a.every((v, i) => v === b[i]);
export const startsWith = (path: Path, prefix: Path) =>
  prefix.length <= path.length && prefix.every((v, i) => v === path[i]);
export const pathKey = (p: Path) => p.join(".");

export function nodeAt(roots: readonly Node[], path: Path): Node | undefined {
  let list: readonly Node[] = roots;
  let node: Node | undefined;
  for (const i of path) {
    node = list[i];
    if (!node) return undefined;
    list = kidsOf(node);
  }
  return node;
}

/** The nodes in one list: the top, or a node's children. */
export function listAt(roots: readonly Node[], parent: Path): Node[] | undefined {
  if (parent.length === 0) return roots as Node[];
  const node = nodeAt(roots, parent);
  return node && isBranch(node) ? kidsOf(node) : undefined;
}

export const countNodes = (nodes: readonly Node[]): number =>
  nodes.reduce((n, node) => n + 1 + countNodes(kidsOf(node)), 0);

/** Levels the node takes with all below it: 1 for a leaf. */
export const heightOf = (node: Node): number => 1 + Math.max(0, ...kidsOf(node).map(heightOf));

/** The fields a node holds: all nodes', then a branch's or a leaf's. */
export const fieldsOf = (kind: TreeKind, node: Node): Record<string, NodeField> => ({
  ...kind.fields,
  ...(isBranch(node) ? kind.branch : kind.leaf),
});

/** The node's name (trimmed), "" when it has none. */
export const nameOf = (kind: TreeKind, node: Node): string => {
  const v = kind.key !== undefined ? node[kind.key] : undefined;
  return typeof v === "string" ? v.trim() : "";
};

export const rulesKeyOf = (kind: TreeKind, node: Node): string | undefined =>
  Object.entries(fieldsOf(kind, node)).find(([, f]) => f.kind === "rules")?.[0];

/** A node whose first rules field is [[]]: it takes everything that reaches it (`lastTakesRest`). */
export function isCatchAll(kind: TreeKind, node: Node): boolean {
  const key = rulesKeyOf(kind, node);
  const rules = key !== undefined ? node[key] : undefined;
  return (
    Array.isArray(rules) && rules.length === 1 && Array.isArray(rules[0]) && rules[0].length === 0
  );
}

/** What the node was named, the problem text's words aside: its name or `unnamed`. */
export const labelOf = (kind: TreeKind, node: Node): string =>
  nameOf(kind, node) || (kind.unnamed ?? "No name");

/** A copy of the node, named so it doesn't repeat a sibling's name. */
export function renamed(kind: TreeKind, siblings: readonly Node[], node: Node): Node {
  const key = kind.key;
  const own = nameOf(kind, node);
  if (key === undefined || own === "") return node;
  const taken = new Set(siblings.map((s) => nameOf(kind, s)));
  if (!taken.has(own)) return node;
  // "X 2" becomes "X 3", not "X 2 2".
  const base = own.replace(/ \d+$/, "");
  let n = 2;
  while (taken.has(`${base} ${n}`)) n++;
  return { ...node, [key]: `${base} ${n}` };
}

/** What the kind calls its nodes, in the plural ("entries"). */
export const plural = (kind: TreeKind): string => {
  const noun = kind.noun ?? "entry";
  return /[^aeiou]y$/.test(noun) ? `${noun.slice(0, -1)}ies` : `${noun}s`;
};

/** `node` and everything below it, copied (so editing the copy never touches the first). */
export const cloneNode = (node: Node): Node => structuredClone(node);

// ---- Where things go ------------------------------------------------------------------

type Place = { list: Node[]; at: number; parent: Path };

/** Resolves a target against `roots` (all in place): the list and the index in it. */
function resolve(roots: Node[], target: Target): Place | undefined {
  if ("inside" in target) {
    const list = listAt(roots, target.inside);
    return list && { list, at: list.length, parent: target.inside };
  }
  const path = "before" in target ? target.before : target.after;
  const parent = path.slice(0, -1);
  const list = listAt(roots, parent);
  const i = path[path.length - 1]!;
  return list && { list, at: "before" in target ? i : i + 1, parent };
}

/** Level the target's node sits at (1 at the top). */
const levelOf = (target: Target): number =>
  "inside" in target
    ? target.inside.length + 1
    : ("before" in target ? target.before : target.after).length;

/** Why a node of `height` levels can't go there, or null. */
export function limitReason(
  kind: TreeKind,
  roots: readonly Node[],
  target: Target,
  node: Node,
  /** Nodes the move takes out first (a move keeps the count). */
  moving = false,
): string | null {
  if (levelOf(target) - 1 + heightOf(node) > kind.depth)
    return `Nests at most ${kind.depth} ${kind.depth === 1 ? "level" : "levels"} deep.`;
  if (!moving && countNodes(roots) + countNodes([node]) > kind.max)
    return `At most ${kind.max} ${kind.max === 1 ? (kind.noun ?? "entry") : plural(kind)} in all.`;
  return null;
}

/**
 * Puts `node` at `target`. With `keepBeforeCatchAll` (an add, in a kind that
 * says `lastTakesRest`) a node going in last place stays before a last
 * sibling that takes everything; a move goes where it is asked. `from` names
 * a node to take out first, found by identity so the target is never shifted.
 */
export function place(
  kind: TreeKind,
  roots: readonly Node[],
  node: Node,
  target: Target,
  options: { from?: Path; keepBeforeCatchAll?: boolean } = {},
): { roots: Node[]; path: Path } {
  const copy = structuredClone(roots) as Node[];
  let moved = node;
  const where = resolve(copy, target);
  if (!where) return { roots: copy, path: [] };
  if (options.from) {
    const parent = options.from.slice(0, -1);
    const list = listAt(copy, parent)!;
    // Resolved before the node leaves, so its removal can't shift the target.
    moved = list[options.from[options.from.length - 1]!]!;
    const index = where.list === list ? list.indexOf(moved) : -1;
    list.splice(list.indexOf(moved), 1);
    if (index >= 0 && index < where.at) where.at -= 1;
  }
  let at = where.at;
  const last = where.list[where.list.length - 1];
  if (
    options.keepBeforeCatchAll === true &&
    at >= where.list.length &&
    last !== undefined &&
    last !== moved &&
    isCatchAll(kind, last)
  )
    at = where.list.length - 1;
  where.list.splice(at, 0, moved);
  return { roots: copy, path: find(copy, moved) ?? [] };
}

/** The path of this very node object. */
function find(nodes: readonly Node[], node: Node, at: Path = []): Path | undefined {
  for (const [i, n] of nodes.entries()) {
    if (n === node) return [...at, i];
    const inner = find(kidsOf(n), node, [...at, i]);
    if (inner) return inner;
  }
  return undefined;
}

export const removeAt = (roots: readonly Node[], path: Path): Node[] => {
  const copy = structuredClone(roots) as Node[];
  const list = listAt(copy, path.slice(0, -1));
  list?.splice(path[path.length - 1]!, 1);
  return copy;
};

export const replaceAt = (roots: readonly Node[], path: Path, node: Node): Node[] => {
  const copy = [...roots];
  const walk = (list: Node[], depth: number): Node[] => {
    const i = path[depth]!;
    const next = [...list];
    if (depth === path.length - 1) next[i] = node;
    else {
      const here = next[i]!;
      next[i] = { ...here, children: walk(kidsOf(here), depth + 1) };
    }
    return next;
  };
  return path.length === 0 ? copy : walk(copy, 0);
};

// ---- A line's moves ---------------------------------------------------------------------

export type MoveKind = "up" | "down" | "into" | "out";
export type Move = {
  target: Target | null;
  /** Why it can't be done, when target is null. */
  reason: string | null;
  /** Names the node it goes into or out of. */
  by?: string;
  /** What the menu says. */
  label: string;
};

/** Why `node` can't join the list at `target`: a sibling there has its name; null when it can. */
function clash(
  kind: TreeKind,
  roots: readonly Node[],
  target: Target,
  node: Node,
  from: Path,
): string | null {
  const name = nameOf(kind, node);
  if (kind.key === undefined || name === "") return null;
  const parent =
    "inside" in target
      ? target.inside
      : ("before" in target ? target.before : target.after).slice(0, -1);
  if (samePath(parent, from.slice(0, -1))) return null;
  const list = listAt(roots, parent) ?? [];
  if (!list.some((s) => s !== node && nameOf(kind, s) === name)) return null;
  const holder = parent.length > 0 ? labelOf(kind, nodeAt(roots, parent)!) : "The top level";
  return `${holder} already holds ${name}`;
}

/** The four moves of the node at `path`, each with its target or why it can't be done. */
export function movesOf(
  kind: TreeKind,
  roots: readonly Node[],
  path: Path,
): Record<MoveKind, Move> {
  const node = nodeAt(roots, path)!;
  const i = path[path.length - 1]!;
  const parent = path.slice(0, -1);
  const siblings = listAt(roots, parent) ?? [];
  const check = (target: Target): Move["reason"] =>
    limitReason(kind, roots, target, node, true) ?? clash(kind, roots, target, node, path);
  const up: Move =
    i === 0
      ? { target: null, reason: "It is already first.", label: "Move up" }
      : {
          target: { before: [...parent, i - 1] },
          reason: null,
          label: `Move up, before ${labelOf(kind, siblings[i - 1]!)}`,
        };
  const down: Move =
    i >= siblings.length - 1
      ? { target: null, reason: "It is already last.", label: "Move down" }
      : {
          target: { after: [...parent, i + 1] },
          reason: null,
          label: `Move down, after ${labelOf(kind, siblings[i + 1]!)}`,
        };
  const prev = i > 0 ? siblings[i - 1] : undefined;
  let into: Move;
  if (!prev) into = { target: null, reason: "Nothing before it to move into.", label: "Move into" };
  else if (!isBranch(prev))
    into = {
      target: null,
      reason: `${labelOf(kind, prev)} holds no entries, so it can't take one.`,
      label: "Move into",
    };
  else {
    const target: Target = { inside: [...parent, i - 1] };
    const reason = check(target);
    into = {
      target: reason ? null : target,
      reason,
      by: labelOf(kind, prev),
      label: `Move into ${labelOf(kind, prev)}`,
    };
  }
  let out: Move;
  if (parent.length === 0)
    out = { target: null, reason: "It is not inside anything.", label: "Move out" };
  else {
    const holder = labelOf(kind, nodeAt(roots, parent)!);
    const target: Target = { after: parent };
    const reason = check(target);
    out = {
      target: reason ? null : target,
      reason,
      by: holder,
      label: `Move out of ${holder}`,
    };
  }
  return { up, down, into, out };
}

/** Why a dragged node can't go to `target`, or null. */
export function dropReason(
  kind: TreeKind,
  roots: readonly Node[],
  from: Path,
  target: Target,
): string | null {
  const node = nodeAt(roots, from);
  if (!node) return "Nothing to move.";
  const where =
    "inside" in target ? target.inside : "before" in target ? target.before : target.after;
  if (startsWith(where, from) && ("inside" in target || where.length > from.length))
    return "It can't go into itself.";
  if ("inside" in target) {
    const holder = nodeAt(roots, target.inside);
    if (target.inside.length > 0 && holder && !isBranch(holder))
      return `${labelOf(kind, holder)} holds no entries.`;
  }
  return limitReason(kind, roots, target, node, true) ?? clash(kind, roots, target, node, from);
}

// ---- Paths after a change -------------------------------------------------------------------

/** Where a path goes once a node is inserted at `at`; paths below it are untouched. */
export function afterInsert(p: Path, at: Path): Path {
  const d = at.length - 1;
  if (p.length > d && samePath(p.slice(0, d), at.slice(0, d)) && p[d]! >= at[d]!) {
    const next = [...p];
    next[d] = p[d]! + 1;
    return next;
  }
  return p;
}

/** Where a path goes once the node at `at` is removed; null when it was in it. */
export function afterRemove(p: Path, at: Path): Path | null {
  if (startsWith(p, at)) return null;
  const d = at.length - 1;
  if (p.length > d && samePath(p.slice(0, d), at.slice(0, d)) && p[d]! > at[d]!) {
    const next = [...p];
    next[d] = p[d]! - 1;
    return next;
  }
  return p;
}

// ---- The words of a line ------------------------------------------------------------------

/** "Move" announcement's place: "2 of 3". */
export const positionText = (path: Path, size: number) =>
  `${path[path.length - 1]! + 1} of ${size}`;

// ---- Problems ---------------------------------------------------------------------------------

export type TreeProblem = {
  /** The node the check names; null when it names the whole field. */
  path: Path | null;
  /** The node field it names (`name`, `when`), when it does. */
  key: string | null;
  /** The rule and condition inside a rules field, from 0. */
  rule: number | null;
  condition: number | null;
  /** The node in words: `the 2nd container (no name) in Other`. */
  where: string;
  /** What is wrong, without where. */
  why: string;
};

/** A tree's problem as the form shows it: where, and the words. */
export type TreeEditorProblem = TreeProblem & { text: string };

/**
 * Reads a check message for a tree field: `field[0].children[1].when[0][2]: …
 * (in Containers › "Other" › 2nd container (no name))`. The machine path leads
 * (slice 1); the words in the brackets at the end say where in the tree.
 */
export function treeProblem(reason: string, field: string): TreeProblem | null {
  const m = /^([A-Za-z0-9_]+)((?:\[\d+\]|\.[A-Za-z0-9_]+)*): (.*)$/s.exec(reason);
  if (!m || m[1] !== field) return null;
  const [, , steps, rest] = m as unknown as [string, string, string, string];
  const path: number[] = [];
  let tail = steps;
  for (;;) {
    const step = /^\[(\d+)\](?:\.children)?/.exec(tail);
    if (!step) break;
    path.push(Number(step[1]));
    tail = tail.slice(step[0].length);
  }
  const key = /^\.([A-Za-z0-9_]+)/.exec(tail)?.[1] ?? null;
  const inner = [...tail.matchAll(/\[(\d+)\]/g)].map((x) => Number(x[1]));
  const cut = rest.lastIndexOf(" (in ");
  const words = cut >= 0 && rest.endsWith(")") ? rest.slice(cut + 5, -1) : null;
  const why = words !== null ? rest.slice(0, cut) : rest;
  const trail = words !== null ? words.split(" › ").slice(1) : [];
  const last = trail[trail.length - 1];
  const where = last ? (trail.length > 1 ? `${last} in ${trail[trail.length - 2]}` : last) : "";
  // Core quotes names in its messages; the form's words go without.
  const plain = (text: string) => text.replace(/"([^"]*)"/g, "$1");
  return {
    path: path.length > 0 ? path : null,
    key,
    rule: inner[0] ?? null,
    condition: inner[1] ?? null,
    where: plain(where),
    why: plain(why),
  };
}

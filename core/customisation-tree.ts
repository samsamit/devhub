// A tree kind's checks (ADR 0017): its registration (shape of the kind) and a
// document's nodes (depth, count, sibling names, fields, children). Split out
// of customisation.ts, whose checking primitives it uses.

import {
  exactKeys,
  fail,
  isObject,
  list,
  checkFlat,
  checkRules,
  Misfit,
  treeFields,
  type Scope,
  type TreeKind,
} from "./customisation.ts";

export function checkTreeRegistration(where: string, field: string, kind: TreeKind): void {
  const all = treeFields(kind);
  for (const name of Object.keys(all)) {
    if (name === "children") throw new Error(`${where}: "${field}" has a field named "children"`);
  }
  for (const name of Object.keys(kind.fields)) {
    if (kind.branch && name in kind.branch)
      throw new Error(`${where}: "${field}" has "${name}" in fields and branch`);
    if (kind.leaf && name in kind.leaf)
      throw new Error(`${where}: "${field}" has "${name}" in fields and leaf`);
  }
  for (const name of Object.keys(kind.branch ?? {})) {
    const a = kind.branch![name]!;
    const b = kind.leaf?.[name];
    if (b && (a.kind === "pick" || b.kind === "pick"))
      throw new Error(`${where}: "${field}" has the pick "${name}" in branch and leaf`);
  }
  if (kind.key !== undefined && kind.fields[kind.key]?.kind !== "text")
    throw new Error(`${where}: "${field}" key "${kind.key}" must be a text field of fields`);
  for (const name of kind.outline ?? []) {
    if (!(name in all)) throw new Error(`${where}: "${field}" outline names "${name}", no field`);
  }
  for (const [name, f] of Object.entries(all)) {
    const dep = "disabledWhile" in f ? f.disabledWhile : undefined;
    if (dep && !(dep.field in all))
      throw new Error(`${where}: "${field}" ${name} is disabled while "${dep.field}", no field`);
  }
  const labels = new Set<string>();
  for (const [i, add] of kind.add.entries()) {
    const label = typeof add.label === "string" ? add.label.trim() : "";
    if (label === "") throw new Error(`${where}: "${field}" add ${i + 1} needs a label`);
    if (labels.has(label))
      throw new Error(`${where}: "${field}" add label "${label}" is used twice`);
    labels.add(label);
  }
  if (
    !Number.isInteger(kind.depth) ||
    kind.depth < 1 ||
    !Number.isInteger(kind.max) ||
    kind.max < 1
  )
    throw new Error(`${where}: "${field}" needs a depth and a max of at least 1`);
}

const ordinal = (n: number) => {
  const tail =
    n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[n % 10] ?? "th");
  return `${n}${tail}`;
};

/** A tree's nodes: depth checked as each is entered, then count, keys, fields and children. */
export function checkTree(s: Scope, kind: TreeKind, value: unknown, field: string): void {
  let count = 0;
  const walk = (nodes: unknown[], at: string, level: number, words: string[]) => {
    const seen = new Set<unknown>();
    for (const [i, n] of nodes.entries()) {
      const here = `${at}[${i}]`;
      const raw = isObject(n) && kind.key !== undefined ? n[kind.key] : undefined;
      // Trimmed, unlike records' keys: a name is what a person reads, and " a" beside "a" would look alike.
      const named = typeof raw === "string" && raw.trim() !== "";
      const label = named
        ? `"${(raw as string).trim()}"`
        : `${ordinal(i + 1)} ${kind.noun ?? "entry"} (no name)`;
      const path = [...words, label];
      const e: Scope = { ...s, at: here };
      try {
        if (level > kind.depth) fail(e, `nested more than ${kind.depth} levels deep`);
        if (++count > kind.max) fail(e, `at most ${kind.max} entries in all`);
        if (!isObject(n)) fail(e, "must be an object");
        const node = n as Record<string, unknown>;
        const branch = "children" in node;
        const fields = { ...kind.fields, ...(branch ? kind.branch : kind.leaf) };
        exactKeys(e, node, branch ? [...Object.keys(fields), "children"] : Object.keys(fields));
        for (const [key, f] of Object.entries(fields)) {
          if (!(key in node)) fail(e, `needs "${key}"`);
          const fs = { ...e, at: `${here}.${key}` };
          if (f.kind === "rules") checkRules(fs, node[key]);
          else checkFlat(fs, f, node[key], `${field}.${key}`);
        }
        if (kind.key !== undefined && named) {
          const k = (raw as string).trim();
          if (seen.has(k)) fail(e, `"${kind.key}" "${k}" is used twice among its siblings`);
          seen.add(k);
        }
        if (branch) {
          const kids = list({ ...e, at: `${here}.children` }, node.children);
          walk(kids, `${here}.children`, level + 1, path);
        }
      } catch (error) {
        if (error instanceof Misfit && !error.worded) {
          const wrapped = new Misfit(`${error.message} (in ${path.join(" › ")})`);
          wrapped.worded = true;
          throw wrapped;
        }
        throw error;
      }
    }
  };
  walk(list(s, value), s.at, 1, [field]);
}

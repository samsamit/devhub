// The layout board's moves, pure (the generic form's `conditions` fields,
// docs/specs/settings-projects.md, section 3): each returns a new document.
// A spot is a place in one field's list; null is Not shown (no field).

import type { Condition, Subject } from "@dev-hub/core/client";

type Doc = Record<string, unknown>;
export type Spot = { field: string; index: number };

const listOf = (doc: Doc, field: string): unknown[] =>
  Array.isArray(doc[field]) ? [...(doc[field] as unknown[])] : [];

/** The part an entry names: the name itself, or its `part`. */
export function partOf(entry: unknown): string {
  if (typeof entry === "string") return entry;
  const part = (entry as { part?: unknown } | null)?.part;
  return typeof part === "string" ? part : "";
}

/**
 * Moves the entry at `from` to `to`: before the entry at `to.index` as the
 * list shows now (its length: the end), or out of every field when `to` is null.
 */
export function moveEntry(doc: Doc, from: Spot, to: Spot | null): Doc {
  const source = listOf(doc, from.field);
  const [entry] = source.splice(from.index, 1);
  if (entry === undefined) return doc;
  const next: Doc = { ...doc, [from.field]: source };
  if (!to) return next;
  const target = to.field === from.field ? source : listOf(doc, to.field);
  // Dropped below its own place: the list it lands in has lost it above.
  const at = to.field === from.field && to.index > from.index ? to.index - 1 : to.index;
  target.splice(Math.min(Math.max(at, 0), target.length), 0, entry);
  return { ...next, [to.field]: target };
}

/**
 * Where a drop on `over` (a row's spot, a list's end, or Not shown: null)
 * puts an entry dragged from `from`: a row dropped on a later row of its own
 * list goes after it (moving down), on any other row before it.
 */
export function dropSpot(from: Spot | null, over: Spot | null): Spot | null {
  if (!over || !from || from.field !== over.field || over.index <= from.index) return over;
  return { field: over.field, index: over.index + 1 };
}

/** Puts a part, shown always, at `to`. */
export function placePart(doc: Doc, part: string, to: Spot): Doc {
  const target = listOf(doc, to.field);
  target.splice(Math.min(Math.max(to.index, 0), target.length), 0, part);
  return { ...doc, [to.field]: target };
}

/** The offered parts no field names, in the offered order. */
export function unplacedParts(
  doc: Doc,
  fields: readonly string[],
  parts: readonly string[],
): string[] {
  const placed = new Set(fields.flatMap((f) => listOf(doc, f).map(partOf)));
  return parts.filter((p) => !placed.has(p));
}

const conditionText = (c: Condition, name: string) =>
  "is" in c
    ? `${name} is ${c.is}`
    : "not" in c
      ? `${name} is not ${c.not}`
      : c.empty
        ? `${name} is empty`
        : `${name} has a value`;

/** An entry's rule for people: "Always", or "Only when … and …". */
export function ruleText(
  when: readonly Condition[],
  subjects: readonly Subject[],
  labels: Readonly<Record<string, string>>,
): string {
  if (when.length === 0) return "Always";
  const name = (on: string) => subjects.find((s) => s.name === on)?.label ?? labels[on] ?? on;
  return `Only when ${when.map((c) => conditionText(c, name(c.on))).join(" and ")}`;
}

/** A rules field in words: its always and never, or each rule's conditions. */
export function rulesText(
  rules: readonly (readonly Condition[])[],
  subjects: readonly Subject[],
  labels: Readonly<Record<string, string>>,
  words: { always?: string; never?: string } = {},
): string {
  if (rules.length === 0) return words.never ?? "No rules";
  return rules
    .map((r) =>
      r.length === 0
        ? (words.always ?? "Always")
        : ruleText(r, subjects, labels).replace(/^Only when /, ""),
    )
    .join(" or ");
}

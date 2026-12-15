// A project's ticket structure (spec 2.2): its ordered states, each open or
// done, and its typed fields. It is the `structure` customisation (P8,
// customisations.ts), read on the server through `hub.customisations` and in
// the browser through `useCustomisation`; `structureFrom` turns the document
// in force into this shape. Writes are checked against the structure in
// force, reads accept whatever is stored (spec 2.4): `shownFields` hides the
// values of fields that are gone or no longer fit their type, and keeps them
// stored. Browser-safe.

export type Category = "open" | "done";

export const FIELD_TYPES = ["markdown", "link", "text", "choice", "comments"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export type StateDef = { name: string; category: Category };

export type FieldDef = {
  name: string;
  label: string;
  type: FieldType;
  options: string;
  /**
   * The running feature that provides this field to every project
   * (docs/specs/provided-fields.md): only it writes the field's values. Absent
   * for the project's own fields.
   */
  provider?: string;
};

/** A record another feature adds to the structure (core's `added`, ADR 0004). */
export type AddedField = { feature: string; list: string; record: Record<string, string> };

export type Structure = { states: readonly StateDef[]; fields: readonly FieldDef[] };

export const DEFAULT_STRUCTURE: Structure = {
  states: [
    { name: "todo", category: "open" },
    { name: "doing", category: "open" },
    { name: "done", category: "done" },
  ],
  fields: [
    { name: "description", label: "Description", type: "markdown", options: "" },
    { name: "plan", label: "Plan", type: "link", options: "" },
  ],
};

const cache = new WeakMap<object, WeakMap<object, Structure>>();
const NONE: readonly AddedField[] = [];

/**
 * The structure a `structure` document in force describes, with the fields
 * running features provide (core's `added` records, their `provider` set)
 * after the project's own. Core has checked the document against the schema
 * (a stored one that no longer fits is set aside for the default), so it is
 * taken as it is; no document (not loaded yet, a context without core) reads
 * as the default. A blank label reads as the field's name. The same document
 * and added list give the same object, so views can memoize on it.
 */
export function structureFrom(document: unknown, added: readonly AddedField[] = NONE): Structure {
  const base =
    typeof document === "object" && document !== null ? (document as Structure) : DEFAULT_STRUCTURE;
  let known = cache.get(base);
  if (!known) cache.set(base, (known = new WeakMap()));
  const hit = known.get(added);
  if (hit) return hit;
  const provided = added
    .filter((a) => a.list === "fields" && FIELD_TYPES.includes(a.record.type as FieldType))
    .map((a): FieldDef => ({
      name: a.record.name ?? "",
      label: a.record.label?.trim() || (a.record.name ?? ""),
      type: a.record.type as FieldType,
      options: a.record.options ?? "",
      provider: a.feature,
    }))
    // A provided field is never the comment thread.
    .filter((f) => f.name !== "" && f.type !== "comments");
  const structure: Structure =
    base === DEFAULT_STRUCTURE && provided.length === 0
      ? DEFAULT_STRUCTURE
      : {
          states: base.states,
          fields: [
            ...base.fields.map((f) => (f.label.trim() ? f : { ...f, label: f.name })),
            ...provided,
          ],
        };
  known.set(added, structure);
  return structure;
}

/** The structure of a `tickets/structure` item (the document in force and what is added to it). */
export const structureOfItem = (
  item: { document?: unknown; added?: readonly AddedField[] } | undefined,
): Structure => structureFrom(item?.document, item?.added);

/**
 * A field's value by name, own properties only: a field may be named like an
 * inherited property (`constructor`, `toString`), which must read as unset.
 */
export function fieldValue(
  fields: Readonly<Record<string, unknown>>,
  name: string,
): string | undefined {
  const value = Object.hasOwn(fields, name) ? fields[name] : undefined;
  return typeof value === "string" ? value : undefined;
}

/**
 * Stored field values as an object with no prototype, so a key such as
 * `__proto__` stays an ordinary key when read or written.
 */
export const valuesFrom = (json: string): Record<string, unknown> =>
  Object.assign(Object.create(null) as Record<string, unknown>, JSON.parse(json));

/** A choice field's options: one text split on commas, trimmed, blanks left out (core's rule). */
export const optionsOf = (field: FieldDef): string[] =>
  field.options
    .split(",")
    .map((o) => o.trim())
    .filter((o) => o !== "");

/**
 * The comment thread: the structure's first `comments` field (spec 2.2). A
 * structure may list more (the schema can't say "at most one"); those are
 * unused, and the page says so.
 */
export const threadOf = (structure: Structure): FieldDef | undefined =>
  structure.fields.find((f) => f.type === "comments");

/** Whether a stored value still fits its field (spec 2.4); a misfit is hidden and kept. */
export function fits(field: FieldDef, value: unknown): value is string {
  if (typeof value !== "string" || value.trim() === "") return false;
  switch (field.type) {
    case "markdown":
      return true;
    case "link":
    case "text":
      return !/[\n\r]/.test(value);
    case "choice":
      return optionsOf(field).includes(value.trim());
    case "comments":
      // A thread's comments live in their own table, never in the values.
      return false;
  }
}

/** The stored values a ticket shows: only fields in force, only values that fit. */
export function shownFields(
  structure: Structure,
  stored: Readonly<Record<string, unknown>>,
): Record<string, string> {
  const shown = Object.create(null) as Record<string, string>;
  for (const field of structure.fields) {
    const value = fieldValue(stored, field.name);
    if (fits(field, value)) shown[field.name] = value;
  }
  return shown;
}

/** How a stored state name reads in a structure: its category, and whether it is listed. */
export function stateIn(
  structure: Structure,
  name: string,
): { category: Category; stateKnown: boolean } {
  const state = structure.states.find((s) => s.name === name);
  // A state no longer listed counts as open (spec 2.4).
  return state
    ? { category: state.category, stateKnown: true }
    : { category: "open", stateKnown: false };
}

/** The key a ticket shows: `T-` and its number. */
export const keyOf = (number: number) => `T-${number}`;

/** The number in a key such as `T-12` (any case), or undefined for anything else. */
export function numberOfKey(key: string): number | undefined {
  const match = /^t-(\d+)$/i.exec(key.trim());
  return match ? Number(match[1]) : undefined;
}

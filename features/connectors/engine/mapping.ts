// From a record to a ticket and back (connectors.md 6, ticket-integrations.md
// 3): the project's `connectors.mapping` says which catalogue value feeds the
// title, the state and each linked field, with a default, a state map and
// value maps for choice fields; with nothing set, the default (title, state
// by name, the description). The catalogue is the link's (6.2): the names a
// mapping may read, kept per link. No expressions: one rule per value (3.3).
// Browser-safe.

import type { Customisation, OfferedName } from "@dev-hub/core";
import type {
  CatalogueEntry,
  Change as KindChange,
  Json,
  KindState,
  SourceRecord,
} from "./kind.ts";

/**
 * A source's state name as a dev-hub state name: lowercased, every run of
 * other characters as `_`. "In Review" is `in_review`. A dev-hub name starts
 * with a letter, so one that wouldn't gets `s_`.
 */
export function slug(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (base === "") return "state";
  return /^[a-z]/.test(base) ? base : `s_${base}`;
}

export type MappedState = {
  name: string;
  category: "open" | "done";
  slug: string;
  id: string | null;
};

/** A target's states in its order, each with its dev-hub name; a clash gets `_2` (then `_3`). */
export function mapStates(states: readonly KindState[]): MappedState[] {
  const used = new Set<string>();
  return states.map((s) => {
    const base = slug(s.name);
    let name = base;
    for (let n = 2; used.has(name); n++) name = `${base}_${n}`;
    used.add(name);
    return { name: s.name, category: s.category, slug: name, id: s.id ?? null };
  });
}

/** dev-hub's limits (tickets): a title's length, a markdown value measured as JSON. */
export const TITLE_MAX = 180;
export const MARKDOWN_MAX = 30_000;
export const cutNote = (label: string) => `\n\n*(Cut here: the rest is in ${label}.)*`;
const CUT_MARK = "*(Cut here: the rest is in ";

// oxlint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
export const oneLine = (text: string) => text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").trim();
export const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** A markdown value as dev-hub can hold it: no control characters, cut with a note past the limit. */
export function markdown(text: string | null | undefined, label: string): string | null {
  const clean = (text ?? "").replace(CONTROL, "");
  if (clean.trim() === "") return null;
  if (JSON.stringify(clean).length <= MARKDOWN_MAX) return clean;
  const note = cutNote(label);
  // Measured as JSON (escapes count), so cut until it fits with the note.
  let keep = clean.slice(0, MARKDOWN_MAX - note.length - 2);
  while (JSON.stringify(keep + note).length > MARKDOWN_MAX) keep = keep.slice(0, -200);
  return keep + note;
}

// ---- Reading a record (6.2) -----------------------------------------------------------

/** The entries every link's catalogue has: the record's own title and state. */
export const BASE_CATALOGUE: CatalogueEntry[] = [
  { name: "title", label: "Title", type: "text", words: ["header", "name", "summary"] },
  { name: "state.name", label: "State", type: "text", words: ["status"] },
];

const asText = (v: Json | undefined): string | null => {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v.trim() ? v : null;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) {
    const items = v
      .map((x) =>
        x !== null && typeof x === "object" && !Array.isArray(x) ? asText(x.name) : asText(x),
      )
      .filter((x): x is string => x !== null);
    return items.length > 0 ? items.join(", ") : null;
  }
  return null;
};

/**
 * A record's value for a catalogue name, as text: the title and state are the
 * record's own; any other name is a key of `data` (a kind may store flat
 * names like `state.type`), else a path one object deep (`a.b`). A list of
 * scalars is joined with ", ", a list of objects by their `name`.
 */
export function readValue(record: SourceRecord, name: string): string | null {
  if (name === "title") return asText(record.title);
  if (name === "state.name") return asText(record.state.name);
  if (Object.hasOwn(record.data, name)) return asText(record.data[name]);
  const [head, ...rest] = name.split(".");
  let value: Json | undefined = record.data[head!];
  for (const part of rest) {
    value =
      value !== null && typeof value === "object" && !Array.isArray(value)
        ? value[part]
        : undefined;
  }
  return asText(value);
}

/** Custom's catalogue when `describe` declares none: the leaves of the samples' data (6.2). */
export function catalogueFromSamples(samples: readonly SourceRecord[]): CatalogueEntry[] {
  const out = new Map<string, CatalogueEntry>();
  const add = (name: string, value: Json) => {
    if (out.has(name) || !/^[A-Za-z0-9_.-]{1,80}$/.test(name)) return;
    const type: CatalogueEntry["type"] = Array.isArray(value)
      ? "list"
      : typeof value === "number"
        ? "number"
        : typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)
          ? "date"
          : typeof value === "string" && value.includes("\n")
            ? "markdown"
            : "text";
    out.set(name, { name, label: name, type, words: [] });
  };
  for (const r of samples) {
    for (const [key, value] of Object.entries(r.data)) {
      if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        for (const [inner, v] of Object.entries(value))
          if (v === null || typeof v !== "object" || Array.isArray(v)) add(`${key}.${inner}`, v);
      } else add(key, value);
    }
  }
  return [...out.values()].slice(0, 100);
}

// ---- The mapping document (ticket-integrations.md 3.1) -------------------------------

export type Direction = "read" | "both";
export type LinkDoc = { field: string; from: string; direction: Direction; default: string };
export type MappingDoc = {
  links: LinkDoc[];
  states: { from: string; to: string }[];
  values: { field: string; from: string; to: string }[];
};

/** The field types a link may fill: one value each (comments are the thread's). */
export const LINKABLE_TYPES = ["markdown", "text", "link", "choice"] as const;
export const DIRECTIONS = ["read", "both"] as const;

const linkOf = (field: string, from: string): LinkDoc => ({
  field,
  from,
  direction: "read",
  default: "",
});

/** The default, in force where a project sets none: a kind's catalogue without `description` leaves it out. */
export const DEFAULT_MAPPING: MappingDoc = {
  links: [
    linkOf("title", "title"),
    linkOf("state", "state.name"),
    linkOf("field.description", "description"),
  ],
  states: [],
  values: [],
};

const structureFields = {
  feature: "tickets",
  customisation: "structure",
  list: "fields",
  name: "name",
  label: "label",
  prefix: "field.",
  type: "type",
};

/** The mapping as a customisation; `catalogue` offers each link's names (6.3). */
export const mappingCustomisation = (
  catalogue: (project: string) => readonly OfferedName[],
): Customisation => ({
  name: "mapping",
  label: "Field mapping",
  group: "Tickets",
  order: 11,
  try: { verb: "connectors.test" },
  description:
    "Which value of the project's ticket source feeds the title, the state and each of this " +
    "project's fields, with a state map and value maps for choice fields. A field a link fills " +
    "is the source's: an edit to it goes to the source first where it can (the title, the " +
    "state, the description, and a link set to both), and is read-only otherwise. Saving " +
    "re-reads the synced tickets at once, and the last change can be undone " +
    "(connectors.undoMapping); connectors.test tries a draft first, and with refresh reads " +
    "the source's values again.",
  schema: {
    links: {
      kind: "records",
      label: "Links",
      description:
        "Which of the source's values feeds each ticket field; title and state need one each.",
      key: "field",
      needs: { key: "field", values: ["title", "state"] },
      fields: {
        field: {
          kind: "pick",
          label: "Ticket field",
          values: {
            fixed: ["title", "state"],
            labels: { title: "Title", state: "State" },
            fromRecords: { ...structureFields, onlyTypes: LINKABLE_TYPES },
          },
        },
        from: {
          kind: "pick",
          label: "From the source",
          values: {
            fixed: ["title", "state.name", "description"],
            labels: { title: "Title", "state.name": "State", description: "Description" },
            offered: "catalogue",
          },
        },
        direction: {
          kind: "enum",
          label: "Direction",
          description:
            "read: the source's value comes in. both: an edit here goes back to the source too, " +
            "where it takes that value. The title, the state and the description always go back.",
          values: DIRECTIONS,
        },
        default: { kind: "text", label: "Default" },
      },
    },
    states: {
      kind: "records",
      label: "State map",
      description: "Source states that become another project state. Others go by name.",
      key: "from",
      fields: {
        from: { kind: "text", label: "Source's value" },
        to: {
          kind: "pick",
          label: "Project state",
          values: {
            fromRecords: {
              feature: "tickets",
              customisation: "structure",
              list: "states",
              name: "name",
            },
          },
        },
      },
    },
    values: {
      kind: "records",
      label: "Value maps",
      description: "For a choice field: a source value and the option it becomes.",
      fields: {
        field: {
          kind: "pick",
          label: "Field",
          values: { fromRecords: { ...structureFields, onlyTypes: ["choice"] } },
        },
        from: { kind: "text", label: "Source's value" },
        to: { kind: "text", label: "Option" },
      },
    },
  },
  default: DEFAULT_MAPPING,
  offers: { catalogue },
});

/** What the project's structure says that a mapping is worked out against. */
export type StructureInfo = {
  states: string[];
  fields: { name: string; label: string; type: string; options: string[] }[];
};

/** A link to one of the project's fields, as it applies. */
export type FieldLink = {
  /** The field's name (no `field.`). */
  name: string;
  label: string;
  type: string;
  options: string[];
  from: string;
  default: string;
  direction: Direction;
  /** For a choice field: the source's value → the option. */
  values: Record<string, string>;
};

/** A mapping worked out against a structure and a catalogue: only what applies. */
export type Resolved = {
  title: { from: string; default: string };
  state: { from: string; default: string };
  /** The source's value (what the state link reads) → the project state. */
  states: Record<string, string>;
  fields: FieldLink[];
};

const str = (v: unknown) => (typeof v === "string" ? v : "");
const recs = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v)
    ? v.filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null)
    : [];

/**
 * A document (a draft may be half-made) worked out against the structure and
 * the link's catalogue: links whose field and source exist, the first of two
 * for one field, title and state from the default when missing. With no
 * structure known, every linked field counts, as text (markdown for a
 * markdown value).
 */
export function resolve(
  doc: unknown,
  structure: StructureInfo | null,
  catalogue: readonly CatalogueEntry[],
): Resolved {
  const d = (typeof doc === "object" && doc !== null ? doc : DEFAULT_MAPPING) as Record<
    string,
    unknown
  >;
  const entryOf = (name: string) => catalogue.find((e) => e.name === name);
  const links = recs(d.links)
    .map((r) => ({
      field: str(r.field),
      from: str(r.from),
      default: str(r.default).trim(),
      direction: (r.direction === "both" ? "both" : "read") as Direction,
    }))
    .filter((l) => l.field !== "" && entryOf(l.from) !== undefined);
  const first = (field: string) => links.find((l) => l.field === field);
  const fallback = (field: string) => DEFAULT_MAPPING.links.find((l) => l.field === field)!;
  const pick = (field: string) => {
    const l = first(field) ?? fallback(field);
    return { from: l.from, default: l.default };
  };
  const states: Record<string, string> = {};
  for (const r of recs(d.states)) {
    const from = str(r.from).trim();
    const to = str(r.to);
    if (from && to && !(from in states)) states[from] = to;
  }
  const values: Record<string, Record<string, string>> = {};
  for (const r of recs(d.values)) {
    const field = str(r.field).replace(/^field\./, "");
    const from = str(r.from).trim();
    const to = str(r.to).trim();
    if (!field || !from || !to) continue;
    values[field] ??= {};
    values[field][from] ??= to;
  }
  const fields: FieldLink[] = [];
  const seen = new Set<string>();
  for (const l of links) {
    if (!l.field.startsWith("field.") || seen.has(l.field)) continue;
    seen.add(l.field);
    const name = l.field.slice("field.".length);
    const known = structure
      ? structure.fields.find(
          (f) => f.name === name && (LINKABLE_TYPES as readonly string[]).includes(f.type),
        )
      : {
          name,
          label: name,
          type: entryOf(l.from)!.type === "markdown" ? "markdown" : "text",
          options: [],
        };
    if (!known) continue;
    fields.push({
      name,
      label: known.label || name,
      type: known.type,
      options: known.options,
      from: l.from,
      default: l.default,
      direction: l.direction,
      values: known.type === "choice" ? (values[name] ?? {}) : {},
    });
  }
  return { title: pick("title"), state: pick("state"), states, fields };
}

/** The fields a mapping makes the source's, by name. */
export const ownedFields = (r: Resolved) => r.fields.map((f) => f.name);

/**
 * The project state a record's state value gives: the state map's when it
 * lists it, else the value as a dev-hub name, where `named` (the target's
 * states as last read) gives the name for a state read by name.
 */
export function stateOf(r: Resolved, value: string, named?: string): string {
  const mapped = r.states[value.trim()];
  if (mapped) return mapped;
  if (r.state.from === "state.name" && named) return named;
  return slug(value);
}

/** The project state each of a target's states gives under `r`; null when the state link reads something else. */
export function targetStateNames(r: Resolved, states: readonly MappedState[]): string[] | null {
  if (r.state.from !== "state.name") return null;
  return states.map((s) => stateOf(r, s.name, s.slug));
}

/** One value fitted to its field (3.3): markdown kept whole up to the limit, one line for the rest. */
export function fit(type: string, value: string | null, label: string): string | null {
  if (value === null || value.trim() === "") return null;
  if (type === "markdown") return markdown(value, label);
  return cut(oneLine(value), 200) || null;
}

/** A field's value for a record under its link: the value or the default, through the value map. */
export function fieldValue(record: SourceRecord, f: FieldLink, label: string): string | null {
  const raw = readValue(record, f.from) ?? (f.default || null);
  if (raw === null) return null;
  const mapped = f.type === "choice" ? (f.values[raw.trim()] ?? raw) : raw;
  return fit(f.type, mapped, label);
}

/** What tickets.adopt takes for one record. */
export type AdoptItem = {
  sourceId: string;
  key: string;
  url?: string;
  title: string;
  state: string;
  fields: Record<string, string | null>;
  details: { label: string; value: string }[];
  writes?: string[];
  agents?: boolean;
  ownsComments?: boolean;
};

/** The ticket key a record shows: its own, or `<prefix>-<id>`. */
export const keyOf = (record: SourceRecord, prefix: string) =>
  cut(oneLine(record.key ?? `${prefix}-${record.id}`), 40);

/**
 * The record as a tickets.adopt item under the mapping `r`; `stateName` is
 * the dev-hub name the target's states as last read give its state by name.
 */
export function toItem(
  record: SourceRecord,
  sourceId: string,
  stateName: string,
  r: Resolved,
  label: string,
  prefix: string,
): AdoptItem {
  const details = (record.details ?? [])
    .map((d) => ({ label: cut(oneLine(d.label), 40), value: cut(oneLine(d.value), 200) }))
    .filter((d) => d.label && d.value)
    .slice(0, 10);
  const key = keyOf(record, prefix);
  const url = record.url && /^https?:\/\/\S+$/.test(record.url) ? record.url.slice(0, 2_000) : null;
  const title = readValue(record, r.title.from) ?? (r.title.default || "");
  const state = readValue(record, r.state.from) ?? r.state.default;
  return {
    sourceId,
    key,
    ...(url ? { url } : {}),
    title: cut(oneLine(title), TITLE_MAX) || key,
    state: stateOf(r, state, stateName),
    fields: Object.fromEntries(r.fields.map((f) => [f.name, fieldValue(record, f, label)])),
    details,
  };
}

// ---- Write-back (linear.md, slice 2; connectors.md 7) ---------------------------------

/** A change the source can't take, said in the person's words; nothing is kept. */
export class Unwritable extends Error {}

/**
 * The parts of a synced ticket an edit in dev-hub may change in the source
 * under `r`, given what the kind writes: the title when it reads the title,
 * the state when it reads the state's name, a field that reads the
 * description, and a field set to `both` that reads a value the kind writes.
 * One field per source value: the first link wins. Comments are the
 * thread's, added by the caller.
 */
export function writableParts(r: Resolved, writes: readonly string[]): string[] {
  const out: string[] = [];
  if (r.title.from === "title" && writes.includes("title")) out.push("title");
  if (r.state.from === "state.name" && writes.includes("state")) out.push("state");
  const used = new Set<string>();
  for (const f of r.fields) {
    const goes = writes.includes(f.from) && (f.direction === "both" || f.from === "description");
    if (!goes || used.has(f.from)) continue;
    used.add(f.from);
    out.push(f.name);
  }
  return out;
}

/** A link set to `both` the kind can't write: its field stays read-only (connectors.test names it). */
export const unwritableBoth = (r: Resolved, writes: readonly string[]) =>
  r.fields.filter((f) => f.direction === "both" && !writableParts(r, writes).includes(f.name));

const same = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? "").trim() === (b ?? "").trim();

/** The parts whose value in `a` differs from `b`'s: what changed between two readings. */
export function differingParts(
  parts: readonly string[],
  a: { title: string; state: string; fields: Record<string, string | null> },
  b: { title: string; state: string; fields: Record<string, string | null> },
): string[] {
  return parts.filter((p) =>
    p === "title"
      ? !same(a.title, b.title)
      : p === "state"
        ? a.state !== b.state
        : p === "comments"
          ? false
          : !same(a.fields[p], b.fields[p]),
  );
}

/**
 * An edit of a synced ticket as the kind's change (the mapping run
 * backwards): the title as it is, the project state as the target's state
 * that gives it (the state map's, then by name), a field through its value
 * map backwards into the value its link reads. Throws Unwritable.
 */
export function toChange(
  r: Resolved,
  states: readonly MappedState[],
  change: { title?: string; state?: string; fields?: Record<string, string | null> },
  label: string,
): KindChange {
  const out: KindChange = {};
  if (change.title !== undefined) {
    const title = oneLine(change.title);
    if (title === "") throw new Unwritable(`a title can't be empty in ${label}`);
    out.title = title;
  }
  if (change.state !== undefined) {
    const named = states.filter((s) => stateOf(r, s.name, s.slug) === change.state);
    const state = named.find((s) => s.slug === change.state) ?? named[0];
    if (!state) {
      const takes = [...new Set(states.map((s) => stateOf(r, s.name, s.slug)))];
      throw new Unwritable(
        `${label} has no state that is ${change.state} here; a synced ticket takes ` +
          (takes.length > 0 ? takes.join(", ") : "none of this project's states"),
      );
    }
    out.state = state.name;
  }
  for (const [name, value] of Object.entries(change.fields ?? {})) {
    const f = r.fields.find((x) => x.name === name);
    if (!f) throw new Unwritable(`${name} isn't linked to a ${label} value`);
    if (f.type === "markdown" && value?.includes(CUT_MARK)) {
      throw new Unwritable(
        `${f.label || f.name} is cut here (longer than dev-hub holds); edit it in ${label}, or ` +
          `saving it would cut ${label}'s`,
      );
    }
    // A choice option back to the source value it came from.
    const back =
      value === null
        ? null
        : (Object.entries(f.values).find(([, to]) => to === value.trim())?.[0] ??
          (f.type === "markdown" ? value : value.trim()));
    out.values = { ...out.values, [f.from]: back === "" ? null : back };
  }
  return out;
}

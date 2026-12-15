// What `connectors.test` makes of a few real records under a draft mapping
// (docs/specs/ticket-integrations.md 5 to 9): the hints beside each source
// value, the suggestions for free text, a suggested first mapping, the
// preview, the problems and the warning a save needs. Pure: the verb reads
// the source and tickets, this works the answer out.

import type { TryResult } from "@dev-hub/core";
import type { CatalogueEntry, SourceRecord } from "./kind.ts";
import {
  fieldValue,
  keyOf,
  LINKABLE_TYPES,
  ownedFields,
  readValue,
  resolve,
  stateOf,
  targetStateNames,
  TITLE_MAX,
  unwritableBoth,
  type FieldLink,
  type MappedState,
  type MappingDoc,
  type Resolved,
  type StructureInfo,
} from "./mapping.ts";

/** A ticket as the preview and the warning read it. */
export type TicketNow = {
  id: string;
  title: string;
  state: string;
  fields: Record<string, string>;
};

export type TryInput = {
  records: readonly SourceRecord[];
  /** No record matched the entry rule: these are the target's latest. */
  fallback: boolean;
  /** What the source is called (Linear), and one record and many ("issue"). */
  label: string;
  noun: { one: string; many: string };
  catalogue: readonly CatalogueEntry[];
  /** What the kind writes back, by catalogue name. */
  writes: readonly string[];
  targetKey: string;
  targetStates: readonly MappedState[];
  structure: StructureInfo;
  /** The draft (or the document in force, when none is given). */
  draft: unknown;
  /** The document in force, and whether the project set it. */
  inForce: unknown;
  set: boolean;
  /** The project's synced tickets (live), and which ticket each sample is. */
  synced: readonly TicketNow[];
  ticketOf: (recordId: string) => string | undefined;
};

const norm = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
const short = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (items: readonly string[]) =>
  items.length <= 1
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

/** What a link's field is called for people. */
function fieldLabel(field: string, structure: StructureInfo): string {
  if (field === "title") return "Title";
  if (field === "state") return "State";
  const name = field.replace(/^field\./, "");
  return structure.fields.find((f) => f.name === name)?.label || name;
}

const asDoc = (doc: unknown): MappingDoc => {
  const d = (typeof doc === "object" && doc !== null ? doc : {}) as Partial<MappingDoc>;
  return {
    links: Array.isArray(d.links) ? d.links : [],
    states: Array.isArray(d.states) ? d.states : [],
    values: Array.isArray(d.values) ? d.values : [],
  };
};

/** Up to three distinct values the samples hold for a catalogue name. */
function examples(
  records: readonly SourceRecord[],
  name: string,
): { values: string[]; count: number } {
  const all = records.map((r) => readValue(r, name)).filter((v): v is string => v !== null);
  const values = [...new Set(all.map((v) => short(v.replace(/\s+/g, " ").trim(), 40)))];
  return { values: values.slice(0, 3), count: all.length };
}

/** Each catalogue name's examples and what it feeds under the draft (5.2). */
function hints(input: TryInput, draft: MappingDoc) {
  const out: Record<string, { text: string; muted?: boolean }> = {};
  for (const entry of input.catalogue) {
    const { values } = examples(input.records, entry.name);
    const feeds = draft.links
      .filter((l) => l.from === entry.name && l.field)
      .map((l) => fieldLabel(l.field, input.structure));
    const fed = feeds.length > 0 ? ` · feeds ${list(feeds)}` : "";
    out[entry.name] =
      values.length > 0
        ? { text: `${values.join(", ")}${fed}` }
        : { text: `empty in these samples${fed}`, muted: true };
  }
  return out;
}

/** The suggested first mapping (section 6): from the document in force, adding, never changing. */
export function propose(input: TryInput): { summary: string; document: MappingDoc } | undefined {
  const base = asDoc(input.inForce);
  const doc: MappingDoc = {
    links: [...base.links],
    states: [...base.states],
    values: [...base.values],
  };
  const said: string[] = [];
  const linked = new Set(doc.links.map((l) => l.field));
  const used = new Set(doc.links.map((l) => l.from));
  for (const field of input.structure.fields) {
    if (!(LINKABLE_TYPES as readonly string[]).includes(field.type)) continue;
    if (linked.has(`field.${field.name}`)) continue;
    const names = new Set([norm(field.name), norm(field.label)].filter((n) => n !== ""));
    const entry = input.catalogue.find((e) => {
      if (used.has(e.name) || examples(input.records, e.name).count === 0) return false;
      const words = [norm(e.label), norm(e.name.split(".")[0]!), ...e.words.map(norm)];
      return words.some((w) => names.has(w));
    });
    if (!entry) continue;
    doc.links.push({
      field: `field.${field.name}`,
      from: entry.name,
      direction: "read",
      default: "",
    });
    linked.add(`field.${field.name}`);
    used.add(entry.name);
    said.push(`${field.label || field.name} to ${input.label}'s ${entry.label.toLowerCase()}`);
  }
  // States: only an equal name once case, spacing and punctuation are set aside.
  const resolved = resolve(doc, input.structure, input.catalogue);
  const mapped: string[] = [];
  if (resolved.state.from === "state.name") {
    for (const s of input.targetStates) {
      if (input.structure.states.includes(stateOf(resolved, s.name, s.slug))) continue;
      const same = input.structure.states.filter((p) => norm(p) === norm(s.name));
      if (same.length !== 1) continue;
      doc.states.push({ from: s.name, to: same[0]! });
      mapped.push(`${s.name} to ${same[0]}`);
    }
  }
  // Choice fields: a sample value equal to one option once normalised, but not exactly.
  for (const f of resolve(doc, input.structure, input.catalogue).fields) {
    if (f.type !== "choice") continue;
    for (const record of input.records) {
      const value = readValue(record, f.from)?.trim();
      if (!value || f.options.includes(value) || f.values[value]) continue;
      if (doc.values.some((v) => v.field === `field.${f.name}` && v.from === value)) continue;
      const same = f.options.filter((o) => norm(o) === norm(value));
      if (same.length !== 1) continue;
      doc.values.push({ field: `field.${f.name}`, from: value, to: same[0]! });
      mapped.push(`${f.label}'s ${value} to ${same[0]}`);
    }
  }
  if (said.length === 0 && mapped.length === 0) return undefined;
  const parts = [
    ...(said.length > 0 ? [`link ${list(said)}`] : []),
    ...(mapped.length > 0 ? [`map ${list(mapped)}`] : []),
  ];
  return { summary: `Suggested: ${parts.join("; ")}.`, document: doc };
}

const NONE = "(empty)";

/** One block per sample under the draft (section 7). */
function preview(input: TryInput, r: Resolved): NonNullable<TryResult["preview"]> {
  const linked = new Set(r.fields.map((f) => f.name));
  const theirs = input.structure.fields
    .filter((f) => !linked.has(f.name))
    .map((f) => f.label || f.name);
  const note =
    theirs.length > 0
      ? `${list(theirs)} ${theirs.length === 1 ? "stays" : "stay"} dev-hub's.`
      : undefined;
  return input.records.map((record) => {
    const key = keyOf(record, input.targetKey);
    const ticketId = input.ticketOf(record.id);
    const now = ticketId ? input.synced.find((t) => t.id === ticketId) : undefined;
    const rawTitle = readValue(record, r.title.from) ?? (r.title.default || "");
    const title = short(rawTitle.replace(/\s+/g, " ").trim(), TITLE_MAX) || key;
    const known = input.targetStates.find((s) => s.name === record.state.name);
    const state = stateOf(r, readValue(record, r.state.from) ?? r.state.default, known?.slug);
    const stateKnown = input.structure.states.includes(state);
    const rows: NonNullable<TryResult["preview"]>[number]["rows"] = [
      {
        label: "Title",
        value: title,
        ...(now && now.title !== title ? { now: now.title } : {}),
        ...(rawTitle.trim() === "" ? { tone: "warning" as const } : {}),
      },
      {
        label: "State",
        value: stateKnown ? state : `${state} (Unknown: no such state)`,
        ...(now && now.state !== state ? { now: now.state } : {}),
        ...(!stateKnown ? { tone: "warning" as const } : {}),
      },
    ];
    for (const f of r.fields) {
      const value = fieldValue(record, f, input.label);
      const hidden = f.type === "choice" && value !== null && !f.options.includes(value);
      const was = now?.fields[f.name] ?? "";
      const shown = value === null ? NONE : short(value, f.type === "markdown" ? 120 : 200);
      rows.push({
        label: f.label,
        value: hidden ? `${shown} (not an option, hidden)` : shown,
        ...(now && was !== (value ?? "") ? { now: was === "" ? NONE : short(was, 120) } : {}),
        ...(hidden ? { tone: "warning" as const } : {}),
      });
    }
    return { title: `${key} · ${title}`, rows, ...(note ? { note } : {}) };
  });
}

type Problem = NonNullable<TryResult["problems"]>[number];

/** What the draft would do wrong (section 8); they warn, core's checks block. */
function problems(input: TryInput, draft: MappingDoc, r: Resolved, inForce: Resolved): Problem[] {
  const out: Problem[] = [];
  const { structure, records, label, noun } = input;
  const entryOf = (name: string) => input.catalogue.find((e) => e.name === name);
  draft.links.forEach((l, i) => {
    if (!l.field || !entryOf(l.from))
      out.push({ tone: "info", message: `Link ${i + 1} isn't complete yet; it feeds nothing.` });
    else if (l.field.startsWith("field.") && !r.fields.some((f) => `field.${f.name}` === l.field))
      out.push({
        tone: "warning",
        message: `${l.field} isn't a field of this project (or can't be linked); it feeds nothing.`,
      });
  });
  const goBack = input.writes
    .filter((w) => !["title", "state", "comments"].includes(w))
    .map((w) => entryOf(w)?.label.toLowerCase() ?? w);
  for (const f of unwritableBoth(r, input.writes)) {
    out.push({
      tone: "warning",
      message:
        `${f.label || f.name} is set to both, but dev-hub can't write ${label}'s ${f.from}; it stays read-only.` +
        (goBack.length > 0
          ? ` Only ${list(goBack).replace(/ and ([^ ]+)$/, " or $1")} go back.`
          : ""),
    });
  }
  for (const record of records) {
    if ((readValue(record, r.title.from) ?? r.title.default).trim() === "")
      out.push({
        tone: "warning",
        message: `Title is empty in ${keyOf(record, input.targetKey)}; its ticket would show its key.`,
      });
  }
  const names = targetStateNames(r, input.targetStates);
  if (names) {
    const missing = input.targetStates
      .map((s, i) => [s, names[i]!] as const)
      .filter(([, name]) => !structure.states.includes(name));
    for (const [s, name] of missing) {
      out.push({
        tone: "warning",
        message: `${input.targetKey}'s ${s.name} becomes ${name}: this project has no such state, so its tickets would show as Unknown. Add the state, or map it in the state map.`,
      });
    }
  } else {
    for (const record of records) {
      const known = input.targetStates.find((s) => s.name === record.state.name);
      const state = stateOf(r, readValue(record, r.state.from) ?? r.state.default, known?.slug);
      if (!structure.states.includes(state))
        out.push({
          tone: "warning",
          message: `${keyOf(record, input.targetKey)}'s state would be ${state}, which this project lacks; it would show as Unknown.`,
        });
    }
  }
  for (const f of r.fields) {
    if (examples(records, f.from).count === 0 && !f.default)
      out.push({
        tone: "info",
        message: `No sample has ${entryOf(f.from)?.label ?? f.from}; ${f.label} would stay empty.`,
      });
    if (f.type !== "choice") continue;
    const off = [
      ...new Set(
        records
          .map((x) => fieldValue(x, f, label))
          .filter((v): v is string => v !== null && !f.options.includes(v)),
      ),
    ];
    for (const v of off)
      out.push({
        tone: "warning",
        message: `${f.label}: ${v} isn't one of ${f.options.join(", ") || "its options"}; it would be hidden. Map it in the value maps.`,
      });
  }
  for (const v of draft.values) {
    const name = (v.field ?? "").replace(/^field\./, "");
    const field = structure.fields.find((f) => f.name === name && f.type === "choice");
    if (field && v.to && !field.options.includes(v.to.trim()))
      out.push({
        tone: "warning",
        message: `The value map's ${v.to} isn't one of ${field.label || name}'s options.`,
      });
  }
  const before = ownedFields(inForce);
  for (const f of r.fields.filter((f) => !before.includes(f.name))) {
    out.push({
      tone: f.name === "plan" ? "warning" : "info",
      message:
        f.name === "plan"
          ? `${f.label} would be ${label}'s: sessions could no longer write their handoff there.`
          : `${f.label} would be ${label}'s: read-only on synced tickets.`,
    });
  }
  if (input.fallback)
    out.push({
      tone: "info",
      message: `No ${noun.one} matches the entry rule now; these are ${input.targetKey}'s latest open ${noun.many}.`,
    });
  return out;
}

const same = (a: Resolved, b: Resolved) => JSON.stringify(a) === JSON.stringify(b);

/** The warning a save of the draft needs (9.2), or none. */
function confirm(input: TryInput, r: Resolved, inForce: Resolved): TryResult["confirm"] {
  const count = input.synced.length;
  if (count === 0 || same(r, inForce)) return undefined;
  const before = ownedFields(inForce);
  const after = ownedFields(r);
  const gained: FieldLink[] = r.fields.filter((f) => !before.includes(f.name));
  const lost = inForce.fields.filter((f) => !after.includes(f.name));
  const label = input.label;
  const lines = [`Saving re-reads ${input.targetKey}'s ${plural(count, "synced ticket")} now.`];
  for (const f of gained) {
    const held = input.synced.filter((t) => (t.fields[f.name] ?? "") !== "").length;
    const from = input.catalogue.find((e) => e.name === f.from)?.label.toLowerCase() ?? f.from;
    lines.push(
      held > 0
        ? `${f.label} will be ${label}'s ${from}: ${plural(held, "ticket has", "tickets have")} a dev-hub value there, which ${label}'s will replace.`
        : `${f.label} will be ${label}'s ${from}.`,
    );
  }
  if (lost.length > 0)
    lines.push(
      `${list(lost.map((f) => f.label))} ${lost.length === 1 ? "stops" : "stop"} being ${label}'s and ${lost.length === 1 ? "becomes" : "become"} yours to edit.`,
    );
  lines.push("You can undo this from the project's ticket source settings.");
  return {
    title: `Re-read ${input.targetKey}'s synced tickets?`,
    description: lines.join(" "),
    action: "Save and re-read",
  };
}

/** The suggestions for free text (5.2): state names for the state map, sample values for value maps. */
function suggestions(input: TryInput, r: Resolved): Record<string, string[]> {
  const states = input.targetStates.map((s) => s.name);
  const values = new Set<string>();
  for (const f of r.fields.filter((f) => f.type === "choice"))
    for (const record of input.records) {
      const v = readValue(record, f.from)?.trim();
      if (v) values.add(short(v, 200));
    }
  return { "states.from": states, "values.from": [...values].slice(0, 100) };
}

/** The whole answer but `error`, `summary` and `readAt`, which the verb fills. */
export function tryMapping(input: TryInput): TryResult {
  const draftDoc = asDoc(input.draft);
  const r = resolve(input.draft, input.structure, input.catalogue);
  const inForce = resolve(input.inForce, input.structure, input.catalogue);
  const proposed = input.set ? undefined : propose(input);
  const changed = !same(r, inForce);
  return {
    hints: { "links.from": hints(input, draftDoc) },
    suggestions: suggestions(input, r),
    ...(proposed ? { proposed } : {}),
    previewTitle: changed
      ? `What these ${input.noun.many} become`
      : `What these ${input.noun.many} are now`,
    preview: preview(input, r),
    problems: problems(input, draftDoc, r, inForce),
    ...(confirm(input, r, inForce) ? { confirm: confirm(input, r, inForce)! } : {}),
  };
}

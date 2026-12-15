// A board from before the tree (T-51, T-53) read as the tree that puts every
// ticket where it went (T-66). The old shape lives here only, as `Legacy`: a
// later one-time rewrite of the stored rows lets this file and the frozen
// fixture go (ADR 0017). Pure; server and browser alike.

import {
  MAX_RULES,
  MAX_WHEN,
  type Condition,
  type Rule,
  type ToneChoice,
} from "@dev-hub/core/pure";
import {
  newGroup,
  newList,
  otherLabel,
  SESSIONS_ORDER,
  splitValues,
  valueLabel,
  type BoardGroup,
  type BoardList,
  type BoardNode,
  type BoardTreeDoc,
  type CARD_LAYOUTS,
  type DENSITIES,
  type SortKey,
} from "./board-tree.ts";
import { optionsOf, structureFrom, type Structure } from "./structure.ts";

// ---- The board before the tree (T-51, T-53) ------------------------------------------------

/** What `migrate` reads: a board stored as fixed columns, rule rows or group rows. */
export type Legacy = {
  columns: {
    name: string;
    when: Rule[];
    tone: ToneChoice;
    /** Starts folded to a strip. */
    folded: boolean;
    wip: number;
    /** "board" or a sort key. */
    sort: string;
    desc: boolean;
  }[];
  other: boolean;
  rows: "none" | "rules" | "field";
  lanes: {
    name: string;
    when: Rule[];
    tone: ToneChoice;
    collapsible: boolean;
    collapsed: boolean;
    /** Whole width, no columns. */
    span: boolean;
  }[];
  groupBy: string;
  groupCollapsed: boolean;
  groupTone: ToneChoice;
  sort: SortKey[];
  hideEmptyColumns: boolean;
  hideEmptyRows: boolean;
  density: (typeof DENSITIES)[number];
  card: (typeof CARD_LAYOUTS)[number];
};

export const isTreeDoc = (d: Legacy | BoardTreeDoc): d is BoardTreeDoc => "containers" in d;

// ---- Rules: the product and the negation ------------------------------------------------

const op = (c: Condition) => ("is" in c ? "is" : "not" in c ? "not" : "empty");
const text = (c: Condition) =>
  "is" in c ? c.is.trim() : "not" in c ? c.not.trim() : String(c.empty);
const keyOf = (c: Condition) => `${c.on}\n${op(c)}\n${text(c)}`;

/** Whether no ticket can meet both: two different `is`, `is` and `not` of one value, empty and not empty. */
function contradicts(a: Condition, b: Condition): boolean {
  if (a.on !== b.on) return false;
  const [x, y] = [op(a), op(b)];
  if (x === "is" && y === "is") return text(a) !== text(b);
  if (x === "is" && y === "not") return text(a) === text(b);
  if (x === "not" && y === "is") return text(a) === text(b);
  if (x === "empty" && y === "empty") return text(a) !== text(b);
  const [is, empty] =
    x === "is" && y === "empty" ? [a, b] : y === "is" && x === "empty" ? [b, a] : [];
  return is !== undefined && empty !== undefined && text(is) !== "" && text(empty) === "true";
}

const tooBig = (what: string) =>
  new Error(`The board can't be converted: ${what}, over core's limit.`);

/** Two rules met: their conditions together, once each; null when they can't both hold. */
function meet(a: Rule, b: Rule): Rule | null {
  const out: Rule = [];
  const seen = new Set<string>();
  for (const c of [...a, ...b]) {
    const k = keyOf(c);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(c);
  }
  for (const [i, c] of out.entries())
    for (const d of out.slice(i + 1)) if (contradicts(c, d)) return null;
  if (out.length > MAX_WHEN) throw tooBig(`a rule of ${out.length} conditions`);
  return out;
}

/** Rules `a` and rules `b` both holding, rule by rule; contradictory and repeated rules dropped. */
export function cross(a: readonly Rule[], b: readonly Rule[]): Rule[] {
  const out: Rule[] = [];
  const seen = new Set<string>();
  for (const x of a)
    for (const y of b) {
      const r = meet(x, y);
      if (!r) continue;
      const k = r.map(keyOf).join("\n\n");
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(r);
      if (out.length > MAX_RULES) throw tooBig(`${out.length} rules`);
    }
  return out;
}

const negated = (c: Condition): Condition =>
  "is" in c
    ? { on: c.on, not: c.is }
    : "not" in c
      ? { on: c.on, is: c.not }
      : { on: c.on, empty: !c.empty };

/** Whether a condition can hold at all against the structure (a gone name never does). */
function live(c: Condition, structure: Structure | undefined): boolean {
  if (!structure) return true;
  const o = op(c);
  const v = text(c);
  if (c.on === "state") return o !== "empty" && structure.states.some((s) => s.name === v);
  if (c.on === "category") return o !== "empty" && (v === "open" || v === "done");
  if (c.on === "sessions") return o !== "empty" && SESSIONS_ORDER.includes(v);
  if (c.on === "unread") return o !== "empty" && (v === "yes" || v === "no");
  if (c.on.startsWith("field.")) {
    const f = structure.fields.find((x) => `field.${x.name}` === c.on);
    if (!f) return false;
    // Markdown and comments are presence subjects: only `empty` fits them.
    if (f.type === "markdown" || f.type === "comments") return o === "empty";
    return f.type !== "choice" || o === "empty" || optionsOf(f).includes(v);
  }
  return true;
}

/**
 * `span` with the tickets of `earlier` rule lists left out, as rules, or null
 * when that doesn't fit core's limits. The negation of a rule list is every
 * rule failing: one condition of each turned round (is and not, empty and not
 * empty), so it is met rule by rule.
 */
function without(
  span: readonly Rule[],
  earlier: readonly (readonly Rule[])[],
  structure: Structure | undefined,
): Rule[] | null {
  try {
    let acc: readonly Rule[] = span;
    for (const rules of earlier) {
      if (rules.some((r) => r.length === 0)) return [];
      for (const r of rules) {
        // A rule that can never hold leaves everything.
        if (r.some((c) => !live(c, structure))) continue;
        acc = cross(
          acc,
          r.map((c) => [negated(c)]),
        );
      }
    }
    return [...acc];
  } catch {
    return null;
  }
}

// ---- migrate ---------------------------------------------------------------------------

/** What a reshape knows of the rest: the documents in force by source name, or the structure itself. */
export type Sources = Readonly<Record<string, Record<string, unknown>>> | Structure;

function structureOf(source: Sources | undefined): Structure | undefined {
  if (!source) return undefined;
  if ("states" in source && Array.isArray(source.states)) return source as Structure;
  const doc = (source as Readonly<Record<string, Record<string, unknown>>>).structure;
  return doc ? structureFrom(doc) : undefined;
}

/** `name`, or `name (2)` and on while a sibling has it. */
function unique(name: string, taken: readonly string[]): string {
  if (!taken.includes(name)) return name;
  let n = 2;
  while (taken.includes(`${name} (${n})`)) n += 1;
  return `${name} (${n})`;
}

/**
 * A board from before the tree (T-51, T-53) as a tree that puts every ticket
 * where it went (the one exception: a ticket a non-spanning row takes but no
 * column does, with Other off and a spanning row after it, when the negation
 * doesn't fit core's limits). `source` is the structure or the documents in
 * force of the sources, for the values rows by a subject are frozen from.
 * Throws when a product goes over core's limits. A tree comes back unchanged.
 */
export function migrate(old: Legacy | BoardTreeDoc, source?: Sources): BoardTreeDoc {
  if (isTreeDoc(old)) return old;
  const structure = structureOf(source);
  const keep = { sort: old.sort, density: old.density, card: old.card };
  const subject = old.groupBy;
  // Rows by a subject: live while it still exists. Without a structure the values of a state or
  // a field can't be frozen (columns given), and the subject is taken to exist (none given).
  const known =
    subject === "category" || subject === "sessions"
      ? splitValues(subject, NO_STRUCTURE)
      : structure
        ? splitValues(subject, structure)
        : null;
  // Rows by a text (or other non-choice) field give no rows: its values aren't a bounded set.
  const grouped =
    old.rows === "field" &&
    (known !== null || (structure === undefined && old.columns.length === 0));
  const inRows = old.rows === "rules" || grouped;
  const hideColumns = old.hideEmptyColumns && !inRows;

  // The column set C.
  const templates: BoardList[] = [];
  if (old.columns.length === 0) {
    templates.push(
      newList({ name: "", when: [[]], each: "state", collapse: "done", hideEmpty: hideColumns }),
    );
  } else {
    for (const col of old.columns) {
      templates.push(
        newList({
          name: col.name,
          when: col.when,
          tone: col.tone,
          hideEmpty: hideColumns,
          collapse: col.folded ? "closed" : "never",
          sort: col.sort === "board" ? "inherit" : col.sort,
          desc: col.desc,
          wip: col.wip,
        }),
      );
    }
    if (old.other) {
      const name = unique(
        "Other",
        old.columns.map((c) => c.name),
      );
      templates.push(newList({ name, when: [[]], hideEmpty: true }));
    }
  }

  /** C, each list's rules met with `extra`; a list no ticket of `extra` can reach is left out. */
  const columnsWith = (extra?: Rule[]): BoardList[] => {
    if (!extra) return templates.map((t) => ({ ...t }));
    const lists = templates.flatMap((t) => {
      const when = cross(t.when, extra);
      return when.length === 0 && t.when.length > 0 ? [] : [{ ...t, when }];
    });
    // Never none: a row's header stays, taking no ticket.
    return lists.length > 0 ? lists : [{ ...templates[0]!, when: [] }];
  };

  if (!inRows) return { direction: "row", containers: columnsWith(), ...keep };

  if (old.rows === "field") {
    const collapse = old.groupCollapsed ? "closed" : "open";
    if (old.columns.length === 0) {
      return {
        direction: "column",
        containers: [
          newList({
            name: "",
            when: [[]],
            tone: old.groupTone,
            hideEmpty: old.hideEmptyRows,
            collapse: "done",
            each: subject,
            then: "state",
          }),
        ],
        ...keep,
      };
    }
    // Explicit columns: a group per value, frozen from the structure, then the rest.
    const groups: BoardGroup[] = (known ?? []).map((v) =>
      newGroup({
        name: valueLabel(subject, v),
        tone: old.groupTone,
        hideEmpty: old.hideEmptyRows,
        collapse,
        children: columnsWith([[{ on: subject, is: v }]]),
      }),
    );
    groups.push(
      newGroup({
        name: unique(
          otherLabel(subject, structure ?? NO_STRUCTURE),
          groups.map((g) => g.name),
        ),
        tone: old.groupTone,
        hideEmpty: true,
        collapse,
        children: columnsWith(),
      }),
    );
    return { direction: "column", containers: groups, ...keep };
  }

  // Rule rows, in order; a spanning row is a list of its own, a row of columns a group of lists.
  const containers: BoardNode[] = [];
  const before: Rule[][] = [];
  for (const lane of old.lanes) {
    const collapse = lane.collapsible ? (lane.collapsed ? "closed" : "open") : "never";
    if (lane.span) {
      // With Other off a ticket an earlier row takes and no column does is off, not here.
      const when =
        !old.other && old.columns.length > 0 && before.length > 0
          ? (without(lane.when, before, structure) ?? lane.when)
          : lane.when;
      containers.push(
        newList({
          name: lane.name,
          direction: "row",
          tone: lane.tone,
          hideEmpty: old.hideEmptyRows,
          collapse,
          when,
        }),
      );
    } else {
      containers.push(
        newGroup({
          name: lane.name,
          tone: lane.tone,
          hideEmpty: old.hideEmptyRows,
          collapse,
          children: columnsWith(lane.when),
        }),
      );
      before.push(lane.when);
    }
  }
  containers.push(
    newGroup({
      name: unique(
        "Other",
        containers.map((c) => c.name),
      ),
      hideEmpty: true,
      collapse: "open",
      children: columnsWith(),
    }),
  );
  return { direction: "column", containers, ...keep };
}

/** Subjects whose values need no structure. */
const NO_STRUCTURE: Structure = { states: [], fields: [] };

// The board's filters (T-109): the person's own narrowing of one project's
// board, kept per project in this browser (`dev-hub.tickets.filters.v1`), like
// the board's folds. A filter is words and picks. The words must all appear,
// in any case, in a ticket's key, its title or a one-line field's value (long
// text is left out: it would match nearly everything and cost the most on a
// large synced project). The picks test the same facts the sidebar's rules and
// the board's lists do (`sidebarFacts`) through core's conditions: any picked
// value of a subject, every subject picked. A subject is a ticket's state, its
// linked sessions, or a field of the project's structure, those features
// provide (a PR's state, a workspace) included, so a synced project's fields
// filter like any other. A pick whose subject, or (for a state, the sessions
// or a choice) whose option, is gone filters nothing and is dropped at the
// next change, so a changed structure never narrows the board without a chip.
// A text field's pick stays while no ticket holds it: its chip shows it.

import { observable, passes, type Condition, type Facts } from "@dev-hub/core/client";
import { useSyncExternalStore } from "react";
import type { Ticket } from "../contract.ts";
import { valueLabel } from "../board-tree.ts";
import { SESSIONS_VALUES } from "../customisations.ts";
import { fieldValue, optionsOf, type FieldType, type Structure } from "../structure.ts";

/** A pick for no value. */
export const NONE = "";
/** A pick for any value. */
export const SET = "*";

export type Filters = {
  /** Words, as typed. */
  q: string;
  /** Picked values by subject (`state`, `sessions`, `field.<name>`). */
  picks: Readonly<Record<string, readonly string[]>>;
};

export type FacetValue = { value: string; label: string };

/** One subject the board can be filtered on, with the values it offers. */
export type Facet = {
  on: string;
  label: string;
  /** `text`: values are read from the tickets (`textValues`). */
  kind: "enum" | "choice" | "text" | "link";
  values: readonly FacetValue[];
};

const none: FacetValue = { value: NONE, label: "Empty" };
const set: FacetValue = { value: SET, label: "Has a value" };

/** Field types a filter offers; markdown and comments are long text, not something to pick. */
const PICKED: Partial<Record<FieldType, Facet["kind"]>> = {
  choice: "choice",
  text: "text",
  link: "link",
};

const facetCache = new WeakMap<Structure, Facet[]>();

/** What the board can be filtered on in this structure, in the menu's order. */
export function facetsOf(structure: Structure): Facet[] {
  const hit = facetCache.get(structure);
  if (hit) return hit;
  const facets: Facet[] = [
    {
      on: "state",
      label: "State",
      kind: "enum",
      values: structure.states.map((s) => ({ value: s.name, label: valueLabel("state", s.name) })),
    },
    {
      on: "sessions",
      label: "Sessions",
      kind: "enum",
      values: SESSIONS_VALUES.map((v) => ({ value: v, label: valueLabel("sessions", v) })),
    },
  ];
  const seen = new Set(facets.map((x) => x.on));
  for (const field of structure.fields) {
    const kind = PICKED[field.type];
    const on = `field.${field.name}`;
    if (!kind || seen.has(on)) continue;
    seen.add(on);
    facets.push({
      on,
      label: field.label,
      kind,
      values:
        kind === "choice"
          ? [...optionsOf(field).map((o) => ({ value: o, label: o })), none]
          : [set, none],
    });
  }
  facetCache.set(structure, facets);
  return facets;
}

/** A text field's values offered at most: more (a branch per ticket) offer only any and none. */
const MAX_TEXT_VALUES = 40;

const partsOf = (value: string) =>
  value
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p !== "");

/**
 * A text field's values as the tickets hold them, each comma-separated part on
 * its own (labels), most used first, then any and none.
 */
export function textValues(facet: Facet, tickets: Iterable<Ticket>): FacetValue[] {
  const name = facet.on.slice("field.".length);
  const counts = new Map<string, number>();
  for (const t of tickets) {
    for (const p of partsOf(fieldValue(t.fields, name) ?? ""))
      counts.set(p, (counts.get(p) ?? 0) + 1);
  }
  if (counts.size > MAX_TEXT_VALUES) return [set, none];
  const values = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return [...values.map(([value]) => ({ value, label: value })), set, none];
}

/** The words of a filter, lower case. */
const wordsOf = (q: string) => q.toLowerCase().split(/\s+/).filter(Boolean);

/** Whether a filter narrows anything. */
export const isFiltering = (filters: Filters) =>
  wordsOf(filters.q).length > 0 || Object.values(filters.picks).some((v) => v.length > 0);

/** The picks that still filter in this structure, by facet, in the menu's order: a gone subject or option is dropped. */
export function livePicks(filters: Filters, structure: Structure): [Facet, readonly string[]][] {
  const live: [Facet, readonly string[]][] = [];
  for (const facet of facetsOf(structure)) {
    const picked = Object.hasOwn(filters.picks, facet.on) ? filters.picks[facet.on]! : [];
    const kept =
      facet.kind === "text"
        ? picked
        : picked.filter((p) => facet.values.some((v) => v.value === p));
    if (kept.length > 0) live.push([facet, kept]);
  }
  return live;
}

const ruleOf = (on: string, pick: string): Condition[] => [
  pick === NONE ? { on, empty: true } : pick === SET ? { on, empty: false } : { on, is: pick },
];

/**
 * Which tickets a filter keeps, given each ticket's facts; null when it keeps
 * every ticket, so an unfiltered board does no work for it.
 */
export function keepOf(
  filters: Filters,
  structure: Structure,
): ((t: Ticket, facts: Facts) => boolean) | null {
  const words = wordsOf(filters.q);
  const picks = livePicks(filters, structure);
  if (words.length === 0 && picks.length === 0) return null;
  const searched = facetsOf(structure)
    .filter((x) => x.on.startsWith("field."))
    .map((x) => x.on.slice("field.".length));
  const tests = picks.map(([facet, values]) => {
    if (facet.kind === "text") {
      const name = facet.on.slice("field.".length);
      return (t: Ticket) => {
        const parts = partsOf(fieldValue(t.fields, name) ?? "");
        return values.some((v) =>
          v === NONE ? parts.length === 0 : v === SET ? parts.length > 0 : parts.includes(v),
        );
      };
    }
    const rules = values.map((v) => ruleOf(facet.on, v));
    return (_t: Ticket, facts: Facts) => passes(rules, facts);
  });
  return (t, facts) => {
    if (words.length > 0) {
      const text = [t.key, t.title, ...searched.map((n) => fieldValue(t.fields, n) ?? "")]
        .join("\n")
        .toLowerCase();
      if (!words.every((w) => text.includes(w))) return false;
    }
    return tests.every((test) => test(t, facts));
  };
}

// ---- Kept per project, in this browser ----------------------------------------------

const KEY = "dev-hub.tickets.filters.v1";
export const NO_FILTERS: Filters = { q: "", picks: {} };

const isFilters = (v: unknown): v is Filters => {
  if (typeof v !== "object" || v === null) return false;
  const { q, picks } = v as Record<string, unknown>;
  return (
    typeof q === "string" &&
    typeof picks === "object" &&
    picks !== null &&
    !Array.isArray(picks) &&
    Object.values(picks).every((p) => Array.isArray(p) && p.every((x) => typeof x === "string"))
  );
};

function read(): Record<string, Filters> {
  try {
    const saved: unknown = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? "{}");
    if (typeof saved !== "object" || saved === null) return {};
    return Object.fromEntries(Object.entries(saved).filter(([, f]) => isFilters(f)));
  } catch {
    return {};
  }
}

const store = observable(read());

/** A project's filters now. */
export const filtersOf = (projectId: string): Filters =>
  Object.hasOwn(store.get(), projectId) ? store.get()[projectId]! : NO_FILTERS;

/**
 * Sets a project's filters, kept in this browser; empty picks are left out. Other
 * projects' filters are read from storage first, so another tab's aren't lost.
 */
export function setFilters(projectId: string, filters: Filters): void {
  const picks = Object.fromEntries(Object.entries(filters.picks).filter(([, v]) => v.length > 0));
  const next: Filters = { q: filters.q, picks };
  const all = { ...store.get(), ...read() };
  if (next.q !== "" || Object.keys(picks).length > 0) all[projectId] = next;
  else delete all[projectId];
  store.set(all);
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(all));
  } catch {
    // Not kept; the filter still holds on this page.
  }
}

/** Forgets every project's filters here (a test starts from none), or reads storage again. */
export function forgetFilters(options: { reread?: boolean } = {}): void {
  store.set(options.reread ? read() : {});
}

/** A project's filters, live. */
export const useFilters = (projectId: string): Filters =>
  useSyncExternalStore(store.subscribe, () => filtersOf(projectId));

/** `filters` with only its live picks, for writing: what is gone is forgotten. */
export function pruned(filters: Filters, structure: Structure): Filters {
  return {
    q: filters.q,
    picks: Object.fromEntries(livePicks(filters, structure).map(([f, v]) => [f.on, v])),
  };
}

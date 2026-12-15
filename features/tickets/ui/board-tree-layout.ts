// What the board draws of a project's tickets, from the tree (T-66): the
// document (../board-tree.ts) placed. The walk is depth first and each ticket
// goes to the first card list whose own rule holds; nothing is ANDed down the
// tree and nothing falls through. A list that splits sends the ticket to the
// copy for its value (or the copy of the other values); a split by two
// subjects does it at both levels, the first level's copies being header
// groups. In a list the list's own sort key, else the board's, then the key.
// Pure; the view and the Settings preview draw what it returns. Browser
// code: it takes the condition evaluator from core's client.

import {
  nameLabel,
  passes,
  type Condition,
  type Facts,
  type Rule,
  type ToneChoice,
} from "@dev-hub/core/client";
import {
  isGroup,
  otherLabel,
  splitValues,
  valueLabel,
  type BoardList,
  type BoardNode,
  type BoardTreeDoc,
  type Direction,
  type SortKey,
} from "../board-tree.ts";
import type { Ticket } from "../contract.ts";
import type { Structure } from "../structure.ts";
import { compareBy, comparer } from "./board-sort.ts";

/** A split makes this many copies; the values after them go to the copy of the other values. */
export const MAX_COPIES = 50;
/** The most containers drawn after splits; the rest are left out, with a note. */
export const MAX_DRAWN = 400;

// ---- What the board draws -------------------------------------------------------------

/**
 * group: lays out its children. list: a card list that doesn't split. copy: one
 * value of a list's split, holding cards. splitGroup: one value of a list that
 * splits by two subjects, a header holding a copy per value of the second.
 */
export type ContainerKind = "group" | "list" | "copy" | "splitGroup";

export type PlacedContainer = {
  /**
   * A path of names, `#<index>` for an unnamed container, joined with `/`.
   * A copy adds `=<value>`, a copy by two subjects `=<value>=<value>`; the
   * copy of the other values has an empty value (`Board/List=`, `Board/List=todo=`),
   * the first level's other values `Board/List==todo`. The fold key too.
   */
  key: string;
  /** The key of the container holding it; null at the top. */
  parent: string | null;
  /** 0 at the top, below the board. */
  depth: number;
  kind: ContainerKind;
  /** The key of the document's node it comes from (the same for all copies of a list). */
  source: string;
  /** That node's place in the document: indexes down from the top (the same for all copies). */
  at: number[];
  /** Its header: a copy's value in words; empty for none. */
  label: string;
  tone: ToneChoice;
  /** How it lays out its children, or its cards (side by side wraps them). */
  direction: Direction;
  /** Its default; the person's toggle wins. `never` can't collapse. */
  collapse: "never" | "open" | "closed";
  hideEmpty: boolean;
  /** The copy of values no copy has: hidden while empty. */
  other: boolean;
  /** Tickets in it, with everything below. */
  count: number;
  /** Warn when a list holds more; 0: no limit. */
  wip: number;
  /** The state a drop sets; null: it takes no drop. */
  drop: string | null;
  /** Why it takes no drop, for its tooltip and while a card is over it; null for a group. */
  refuse: string | null;
  /** How its cards are drawn. */
  cards: "card" | "row";
};

export type TreeLayout = {
  /** What is drawn, in order (a container before what it holds). */
  containers: PlacedContainer[];
  /** Ticket ids by the key of the list or copy that holds them, in order. */
  lists: Record<string, readonly string[]>;
  /** Tickets no list takes, and those whose container the draw cap leaves out. */
  leftOff: { count: number; ids: readonly string[] };
  /** What the preview says about the document. */
  notes: string[];
};

// ---- Drops ------------------------------------------------------------------------------

const NO_DROP_RULE =
  "Cards drop only on a list whose rule allows one state (State is …): a drop sets that state.";

/** A split in effect on a container: its subject and the value of this copy (null: the other values). */
export type SplitValue = { subject: string; value: string | null };

/**
 * What a drop on a list does: the states its own rule allows (State is and
 * State is not; a rule with none allows all; any rule is enough), met with
 * the value of each split by state or category it is a copy of. Exactly one
 * state still in the structure: a drop sets it. Other conditions don't block.
 */
export function dropOf(
  when: readonly Rule[],
  splits: readonly SplitValue[],
  structure: Structure,
): { drop: string | null; refuse: string | null } {
  const refuse = (why: string) => ({ drop: null, refuse: why });
  if (when.length === 0) return refuse("It takes no tickets, so nothing drops here.");
  const states = structure.states.map((s) => s.name);
  let allowed = new Set<string>();
  for (const rule of when) {
    const is = (c: Condition): c is { on: string; is: string } => c.on === "state" && "is" in c;
    const not = (c: Condition): c is { on: string; not: string } => c.on === "state" && "not" in c;
    let some = new Set([...states, ...rule.filter(is).map((c) => c.is.trim())]);
    for (const c of rule) {
      if (is(c)) some = new Set([...some].filter((s) => s === c.is.trim()));
      else if (not(c)) some = new Set([...some].filter((s) => s !== c.not.trim()));
    }
    allowed = new Set([...allowed, ...some]);
  }
  for (const { subject, value } of splits) {
    if (subject === "state") {
      if (value === null)
        return refuse(
          "Unknown takes no drop: it holds tickets in a state the project no longer has.",
        );
      allowed = new Set([...allowed].filter((s) => s === value));
    } else if (subject === "category") {
      if (value === null) return refuse("It takes no drop: it holds what no category copy takes.");
      const inCategory = (s: string) =>
        structure.states.find((d) => d.name === s)?.category === value;
      allowed = new Set([...allowed].filter(inCategory));
    }
  }
  const known = [...allowed].filter((s) => states.includes(s));
  if (known.length === 1) return { drop: known[0]!, refuse: null };
  if (known.length === 0) {
    const gone = [...allowed][0];
    return refuse(
      gone !== undefined
        ? `${nameLabel(gone)} isn't one of the project's states, so nothing drops here.`
        : "No state fits its rule, so nothing drops here.",
    );
  }
  return refuse(NO_DROP_RULE);
}

// ---- Placement -------------------------------------------------------------------------

type Plan = {
  c: PlacedContainer;
  kids: Plan[];
  tickets: Ticket[];
  /** The list's own sort; null: the board's. */
  sort: SortKey[] | null;
};

/** One card list, in document order, with how a ticket it takes finds its copy. */
type ListRoute = {
  node: BoardList;
  label: string;
  taken: number;
  /** The plan a ticket the list takes goes to; undefined when it isn't drawn. */
  route: (f: Facts) => Plan | undefined;
};

/** A name or value as a key's part: `/`, `=` and `#` can't be taken for the key's own. */
const part = encodeURIComponent;

const flip = (d: Direction): Direction => (d === "row" ? "column" : "row");

/** Where each of a project's tickets goes on the board `doc` describes. */
export function placeTree(input: {
  doc: BoardTreeDoc;
  structure: Structure;
  tickets: readonly Ticket[];
  facts: (t: Ticket) => Facts;
}): TreeLayout {
  const { doc, structure, tickets } = input;
  const memo = new Map<Ticket, Facts>();
  const facts = (t: Ticket) => {
    let f = memo.get(t);
    if (!f) memo.set(t, (f = input.facts(t)));
    return f;
  };
  const notes: string[] = [];
  const top: Plan[] = [];
  const lists: ListRoute[] = [];
  let drawn = 0;
  let skipped = 0;

  const make = (parent: Plan | undefined, c: PlacedContainer, sort: SortKey[] | null = null) => {
    if (drawn >= MAX_DRAWN) {
      skipped += 1;
      return undefined;
    }
    drawn += 1;
    const plan: Plan = { c, kids: [], tickets: [], sort };
    (parent ? parent.kids : top).push(plan);
    return plan;
  };

  const base = (
    over: Partial<PlacedContainer> &
      Pick<PlacedContainer, "key" | "parent" | "depth" | "kind" | "source" | "at" | "label">,
  ): PlacedContainer => ({
    tone: "",
    direction: "column",
    collapse: "open",
    hideEmpty: false,
    other: false,
    count: 0,
    wip: 0,
    drop: null,
    refuse: null,
    cards: doc.card,
    ...over,
  });

  const walk = (
    nodes: readonly BoardNode[],
    parent: Plan | undefined,
    parentDirection: Direction,
    depth: number,
    prefix: string,
    above: number[],
  ) => {
    for (const [i, node] of nodes.entries()) {
      const at = [...above, i];
      const segment = node.name !== "" ? part(node.name) : `#${i}`;
      const path = prefix === "" ? segment : `${prefix}/${segment}`;
      const parentKey = parent?.c.key ?? null;
      if (isGroup(node)) {
        const plan = make(
          parent,
          base({
            key: path,
            parent: parentKey,
            depth,
            kind: "group",
            source: path,
            at,
            label: node.name,
            tone: node.tone,
            direction: node.direction,
            collapse: node.collapse,
            hideEmpty: node.hideEmpty,
          }),
        );
        walk(node.children, plan, node.direction, depth + 1, path, at);
      } else {
        lists.push(listRoute(node, parent, parentDirection, depth, path, at));
      }
    }
  };

  const listRoute = (
    node: BoardList,
    parent: Plan | undefined,
    parentDirection: Direction,
    depth: number,
    path: string,
    at: number[],
  ): ListRoute => {
    const label = node.name !== "" ? node.name : `The list ${path}`;
    const parentKey = parent?.c.key ?? null;
    // A sort key naming something gone falls back to the board's.
    const own = { by: node.sort, desc: node.desc };
    const sort =
      node.sort === "inherit" || compareBy(own, structure, () => ({})) === null ? null : [own];
    const cards = node.cards === "board" ? doc.card : node.cards;
    const eachValues = node.each !== "" ? splitValues(node.each, structure) : null;
    if (node.each !== "" && !eachValues)
      notes.push(`${label} splits by ${node.each}, which is gone, so it isn't split.`);
    const thenValues = eachValues && node.then !== "" ? splitValues(node.then, structure) : null;
    if (eachValues && node.then !== "" && !thenValues)
      notes.push(`${label} then splits by ${node.then}, which is gone, so it isn't split by it.`);
    const done = (subject: string, value: string | null) =>
      value !== null &&
      ((subject === "state" &&
        structure.states.find((s) => s.name === value)?.category === "done") ||
        (subject === "category" && value === "done"));
    const collapseOf = (subject: string, value: string | null) =>
      node.collapse === "done" ? (done(subject, value) ? "closed" : "open") : node.collapse;
    const rule = (splits: SplitValue[]) => dropOf(node.when, splits, structure);
    const common = { source: path, at, direction: node.direction, wip: node.wip, cards } as const;

    if (!eachValues) {
      const plan = make(
        parent,
        base({
          ...common,
          key: path,
          parent: parentKey,
          depth,
          kind: "list",
          label: node.name,
          tone: node.tone,
          collapse: node.collapse === "done" ? "open" : node.collapse,
          hideEmpty: node.hideEmpty,
          ...rule([]),
        }),
        sort,
      );
      return { node, label, taken: 0, route: () => plan };
    }

    const listed = eachValues.slice(0, MAX_COPIES);
    if (eachValues.length > MAX_COPIES)
      notes.push(
        `${label} splits by ${node.each} into ${eachValues.length} values: the first ${MAX_COPIES} ` +
          `get a copy, the rest are in ${otherLabel(node.each, structure)}.`,
      );
    const valueOf = (f: Facts, subject: string) => {
      const v = f[subject]?.value;
      return typeof v === "string" ? v.trim() : "";
    };

    if (!thenValues) {
      const copies = new Map<string, Plan | undefined>();
      for (const v of listed)
        copies.set(
          v,
          make(
            parent,
            base({
              ...common,
              key: `${path}=${part(v)}`,
              parent: parentKey,
              depth,
              kind: "copy",
              label: valueLabel(node.each, v),
              tone: node.tone,
              collapse: collapseOf(node.each, v),
              hideEmpty: node.hideEmpty,
              ...rule([{ subject: node.each, value: v }]),
            }),
            sort,
          ),
        );
      const rest = make(
        parent,
        base({
          ...common,
          key: `${path}=`,
          parent: parentKey,
          depth,
          kind: "copy",
          label: otherLabel(node.each, structure),
          tone: node.tone,
          collapse: collapseOf(node.each, null),
          hideEmpty: true,
          other: true,
          ...rule([{ subject: node.each, value: null }]),
        }),
        sort,
      );
      return {
        node,
        label,
        taken: 0,
        route: (f) => {
          const v = valueOf(f, node.each);
          return copies.has(v) ? copies.get(v) : rest;
        },
      };
    }

    // Two subjects: a header group per value of the first, a copy per value of the second in it.
    const headers = new Map<string, Map<string, Plan | undefined> & { rest?: Plan }>();
    const header = (v: string | null) => {
      const h = make(
        parent,
        base({
          source: path,
          at,
          key: `${path}=${v === null ? "" : part(v)}`,
          parent: parentKey,
          depth,
          kind: "splitGroup",
          label: v === null ? otherLabel(node.each, structure) : valueLabel(node.each, v),
          tone: node.tone,
          direction: flip(parentDirection),
          collapse:
            node.collapse === "done"
              ? collapseOf(node.each, v)
              : node.collapse === "never"
                ? "never"
                : "open",
          hideEmpty: v === null ? true : node.hideEmpty,
          other: v === null,
        }),
      );
      const kids: Map<string, Plan | undefined> & { rest?: Plan } = new Map();
      for (const w of thenValues.slice(0, MAX_COPIES))
        kids.set(
          w,
          make(
            h,
            base({
              ...common,
              key: `${path}=${v === null ? "" : part(v)}=${part(w)}`,
              parent: h?.c.key ?? null,
              depth: depth + 1,
              kind: "copy",
              label: valueLabel(node.then, w),
              collapse: collapseOf(node.then, w),
              ...rule([
                { subject: node.each, value: v },
                { subject: node.then, value: w },
              ]),
            }),
            sort,
          ),
        );
      kids.rest = make(
        h,
        base({
          ...common,
          key: `${path}=${v === null ? "" : part(v)}=`,
          parent: h?.c.key ?? null,
          depth: depth + 1,
          kind: "copy",
          label: otherLabel(node.then, structure),
          collapse: collapseOf(node.then, null),
          hideEmpty: true,
          other: true,
          ...rule([
            { subject: node.each, value: v },
            { subject: node.then, value: null },
          ]),
        }),
        sort,
      );
      return kids;
    };
    if (thenValues.length > MAX_COPIES)
      notes.push(
        `${label} then splits by ${node.then} into ${thenValues.length} values: the first ` +
          `${MAX_COPIES} get a copy, the rest are in ${otherLabel(node.then, structure)}.`,
      );
    for (const v of listed) headers.set(v, header(v));
    const otherHeader = header(null);
    return {
      node,
      label,
      taken: 0,
      route: (f) => {
        const v = valueOf(f, node.each);
        const w = valueOf(f, node.then);
        const kids = headers.get(v) ?? otherHeader;
        return kids.has(w) ? kids.get(w) : kids.rest;
      },
    };
  };

  walk(doc.containers, undefined, doc.direction, 0, "", []);

  // Each ticket goes to the first list whose rule holds.
  const winners = new Map<Ticket, number>();
  const leftOff: Ticket[] = [];
  let undrawn = 0;
  for (const t of tickets) {
    const f = facts(t);
    const at = lists.findIndex((l) => passes(l.node.when, f));
    if (at < 0) {
      leftOff.push(t);
      continue;
    }
    const list = lists[at]!;
    list.taken += 1;
    winners.set(t, at);
    const plan = list.route(f);
    if (plan) plan.tickets.push(t);
    else {
      undrawn += 1;
      leftOff.push(t);
    }
  }

  // Counts, then what hides while empty.
  const count = (p: Plan): number => {
    p.c.count = p.tickets.length + p.kids.reduce((n, k) => n + count(k), 0);
    return p.c.count;
  };
  for (const p of top) count(p);
  const boardOrder = comparer(doc.sort, structure, facts);
  const containers: PlacedContainer[] = [];
  const byKey: Record<string, readonly string[]> = {};
  const emit = (p: Plan) => {
    if (p.c.hideEmpty && p.c.count === 0) return;
    containers.push(p.c);
    if (p.c.kind === "list" || p.c.kind === "copy") {
      const order = p.sort ? comparer(p.sort, structure, facts) : boardOrder;
      byKey[p.c.key] = p.tickets.toSorted(order).map((t) => t.id);
    }
    for (const k of p.kids) emit(k);
  };
  for (const p of top) emit(p);

  // Notes: what the document does that may surprise.
  const labelOf = (i: number) => lists[i]!.label;
  const byTicket = [...winners];
  for (const [i, l] of lists.entries()) {
    if (l.node.when.length === 0) notes.push(`${l.label} has no rule, so it takes no ticket.`);
    else if (l.taken === 0) {
      const first = byTicket.find(([t, at]) => at !== i && passes(l.node.when, facts(t)));
      if (first) notes.push(`${l.label} gets no ticket: ${labelOf(first[1])} takes them first.`);
    }
  }
  if (skipped > 0)
    notes.push(
      `Only the first ${MAX_DRAWN} containers are drawn; ${skipped} aren't` +
        (undrawn > 0
          ? `, and ${undrawn} ${undrawn === 1 ? "ticket" : "tickets"} with them (listed as not on the board).`
          : "."),
    );

  return {
    containers,
    lists: byKey,
    leftOff: {
      count: leftOff.length,
      ids: leftOff.toSorted(boardOrder).map((t) => t.id),
    },
    notes,
  };
}

// ---- Identity (D13) ---------------------------------------------------------------------

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

const sameValue = (x: unknown, y: unknown) =>
  x === y ||
  (Array.isArray(x) && Array.isArray(y) && x.length === y.length && x.every((v, i) => v === y[i]));

const shallowSame = (a: object, b: object) => {
  const ka = Object.keys(a);
  return (
    ka.length === Object.keys(b).length &&
    ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  );
};

/**
 * `next` keeping `prev`'s objects where nothing changed (D13): each list's
 * array while its ids are the same, each container while it reads the same,
 * the list of containers and the left-off ids while all of them are kept;
 * the whole layout when all of it is kept.
 */
export function stableTree(prev: TreeLayout | undefined, next: TreeLayout): TreeLayout {
  if (!prev) return next;
  let same = true;
  const lists: Record<string, readonly string[]> = {};
  for (const [key, ids] of Object.entries(next.lists)) {
    const was = prev.lists[key];
    if (was && sameIds(was, ids)) lists[key] = was;
    else {
      lists[key] = ids;
      same = false;
    }
  }
  if (Object.keys(prev.lists).length !== Object.keys(lists).length) same = false;
  const was = new Map(prev.containers.map((c) => [c.key, c]));
  const containers = next.containers.map((c) => {
    const old = was.get(c.key);
    return old && shallowSame(old, c) ? old : c;
  });
  const sameContainers =
    containers.length === prev.containers.length &&
    containers.every((c, i) => c === prev.containers[i]);
  if (!sameContainers) same = false;
  const sameOff = sameIds(prev.leftOff.ids, next.leftOff.ids);
  if (!sameOff) same = false;
  const sameNotes = sameIds(prev.notes, next.notes);
  if (same && sameNotes) return prev;
  return {
    containers: sameContainers ? prev.containers : containers,
    lists,
    leftOff: sameOff ? prev.leftOff : next.leftOff,
    notes: sameNotes ? prev.notes : next.notes,
  };
}

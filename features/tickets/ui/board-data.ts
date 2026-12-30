// What the board view reads (T-51, T-66): the project's board document, live,
// (a tree: board-tree.ts), its layout over the project's
// tickets (board-tree-layout.ts), and the person's fold toggles.
//
// The layout is worked out in one pass per change of the tickets, the
// structure or the document, and of the sessions' summaries only when the
// document reads sessions (a rule, a sort key or a split). Each list keeps its
// array and each container its object while they don't change, so a
// component per container re-renders only for its own (D13).
//
// Fold toggles are this browser's, per project, in localStorage under
// `dev-hub.tickets.board.v2`: a list of container keys, `<key>` opened and
// `!<key>` closed against the document's default.

import {
  customisationKey,
  customisationStore,
  observable,
  useCustomisation,
  type Facts,
  type ItemState,
  type ToneChoice,
} from "@dev-hub/core/client";
import { useDeferredValue, useMemo, useRef, useSyncExternalStore } from "react";
import { DEFAULT_BOARD, type BoardDoc } from "../board.ts";
import { isGroup, type BoardNode, type BoardTreeDoc } from "../board-tree.ts";
import {
  placeTree,
  stableTree,
  type PlacedContainer,
  type TreeLayout,
} from "./board-tree-layout.ts";
import type { Ticket } from "../contract.ts";
import type { Structure } from "../structure.ts";
import type { Summary } from "./apply.ts";
import { summariesStore, ticketsStore } from "./data.ts";
import { keepOf, livePicks, type Filters } from "./filters.ts";
import { SUMMARY_SUBJECTS, sidebarFacts } from "./views.ts";

const FEATURE = "tickets";

/** A colour as a stripe: core's status tones and the accent, following the theme (T-33). */
export const STRIPE: Record<ToneChoice, string> = {
  "": "",
  neutral: "bg-status-neutral",
  info: "bg-status-info",
  success: "bg-status-success",
  warning: "bg-status-warning",
  danger: "bg-status-danger",
  waiting: "bg-status-waiting",
  accent: "bg-primary",
};

/** The board document in force, live; the default (today's board) until set. */
export function useBoardDoc(projectId: string): BoardDoc {
  return (useCustomisation(projectId, FEATURE, "board")?.document as BoardDoc) ?? DEFAULT_BOARD;
}

/** The board document as the store holds it now, for code outside render. */
export function boardDocNow(projectId: string): BoardDoc {
  const key = customisationKey(projectId, FEATURE, "board");
  return (customisationStore.getState().items.get(key)?.document as BoardDoc) ?? DEFAULT_BOARD;
}

const fromSummary = (name: string | undefined) => SUMMARY_SUBJECTS.includes(name ?? "");
const tests = (rules: readonly (readonly { on: string }[])[]) =>
  rules.some((r) => r.some((c) => fromSummary(c.on)));

const nodeReads = (n: BoardNode): boolean =>
  isGroup(n)
    ? n.children.some(nodeReads)
    : tests(n.when) || fromSummary(n.sort) || fromSummary(n.each) || fromSummary(n.then);

/**
 * Whether the board reads a ticket's sessions (their status or unread): in a
 * rule, a sort key or a split. Only then does the board listen to them.
 */
export function readsSessions(doc: BoardTreeDoc): boolean {
  return doc.sort.some((k) => fromSummary(k.by)) || doc.containers.some(nodeReads);
}

const noSummaries: ItemState<Summary> = { items: new Map(), ids: [] };
const nothing = () => () => {};
const none = () => noSummaries;

/**
 * A project's tickets as `doc` lays them out, lists keeping their arrays while
 * unchanged; with `keep` (the person's filters, T-109), only the tickets it
 * keeps, each ticket's facts worked out once for both.
 */
export function layoutOf(
  projectId: string,
  doc: BoardTreeDoc,
  structure: Structure,
  tickets: ItemState<Ticket>,
  summaries: ItemState<Summary>,
  prev?: TreeLayout,
  keep?: ((t: Ticket, facts: Facts) => boolean) | null,
): TreeLayout {
  const memo = new Map<Ticket, Facts>();
  const facts = (t: Ticket) => {
    let f = memo.get(t);
    if (!f) memo.set(t, (f = sidebarFacts(t, structure, summaries.items.get(t.id))));
    return f;
  };
  const mine: Ticket[] = [];
  for (const t of tickets.items.values()) {
    if (t.projectId === projectId && (!keep || keep(t, facts(t)))) mine.push(t);
  }
  const next = placeTree({ doc, structure, tickets: mine, facts });
  return stableTree(prev, next);
}

/** How many of a project's tickets there are, for "n of m" while filtering. */
export function countOf(projectId: string, tickets: ItemState<Ticket>): number {
  let n = 0;
  for (const t of tickets.items.values()) if (t.projectId === projectId) n += 1;
  return n;
}

/** The sessions' summaries, followed only while `listen`: no redraw per session change otherwise. */
export function useSummariesIf(listen: boolean): ItemState<Summary> {
  return useSyncExternalStore(
    listen ? summariesStore.subscribe : nothing,
    listen ? summariesStore.getState : none,
  );
}

/**
 * The live layout of a project's board, narrowed by the person's filters. The
 * words are deferred: typing stays quick on a large project while the board
 * catches up.
 */
export function useBoardLayout(
  projectId: string,
  doc: BoardTreeDoc,
  structure: Structure,
  filters: Filters,
) {
  const tickets = useSyncExternalStore(ticketsStore.subscribe, ticketsStore.getState);
  const deferred = useDeferredValue(filters);
  const keep = useMemo(() => keepOf(deferred, structure), [deferred, structure]);
  const picksSessions = useMemo(
    () => livePicks(deferred, structure).some(([f]) => f.on === "sessions"),
    [deferred, structure],
  );
  const summaries = useSummariesIf(readsSessions(doc) || picksSessions);
  const prev = useRef<TreeLayout | undefined>(undefined);
  const layout = useMemo(
    () => layoutOf(projectId, doc, structure, tickets, summaries, prev.current, keep),
    [projectId, doc, structure, tickets, summaries, keep],
  );
  prev.current = layout;
  const total = useMemo(() => (keep ? countOf(projectId, tickets) : 0), [keep, projectId, tickets]);
  const shown = useMemo(() => (keep ? countShown(layout) : null), [keep, layout]);
  return { layout, total, shown, keep };
}

/** How many tickets a layout's lists show, each once (copy lists repeat some). */
export function countShown(layout: Pick<TreeLayout, "lists">): number {
  const ids = new Set<string>();
  for (const list of Object.values(layout.lists)) for (const id of list) ids.add(id);
  return ids.size;
}

// ---- The tree's shape -----------------------------------------------------------------

/** Containers by the key of the one holding them (null: the top), each list kept while it reads the same. */
export type Kids = ReadonlyMap<string | null, readonly PlacedContainer[]>;

/** `containers` (a container before what it holds) as children by parent, keeping `prev`'s arrays. */
export function kidsOf(containers: readonly PlacedContainer[], prev?: Kids): Kids {
  const next = new Map<string | null, PlacedContainer[]>();
  for (const c of containers) {
    const at = next.get(c.parent);
    if (at) at.push(c);
    else next.set(c.parent, [c]);
  }
  if (!prev) return next;
  const kept = new Map<string | null, readonly PlacedContainer[]>();
  for (const [parent, list] of next) {
    const was = prev.get(parent);
    kept.set(
      parent,
      was && was.length === list.length && was.every((c, i) => c === list[i]) ? was : list,
    );
  }
  return kept;
}

/** Where a ticket shows: the key of its list, and the names of the containers around it. */
export type Shown = {
  key: string;
  /** Outermost first ("Triage / Doing"); null when none of them is named. */
  under: string | null;
};

/** Where a ticket shows in `layout`; false when no list holds it. */
export function shownAt(layout: TreeLayout, ticketId: string): Shown | false {
  const key = Object.keys(layout.lists).find((k) => layout.lists[k]!.includes(ticketId));
  if (key === undefined) return false;
  const byKey = new Map(layout.containers.map((c) => [c.key, c]));
  const names: string[] = [];
  for (let c = byKey.get(key); c; c = c.parent === null ? undefined : byKey.get(c.parent))
    if (c.label !== "") names.unshift(c.label);
  return { key, under: names.length > 0 ? names.join(" / ") : null };
}

// ---- Fold toggles ---------------------------------------------------------------------

const FOLDS_KEY = "dev-hub.tickets.board.v2";
const empty: readonly string[] = [];

function readFolds(): Record<string, readonly string[]> {
  try {
    const saved: unknown = JSON.parse(globalThis.localStorage?.getItem(FOLDS_KEY) ?? "{}");
    return saved && typeof saved === "object" ? (saved as Record<string, string[]>) : {};
  } catch {
    return {};
  }
}

/** The person's toggles, by project. */
const folds = observable(readFolds());

/** Whether a section is open: the person's toggle, else the document's default. */
export function isOpen(toggles: readonly string[], key: string, openByDefault: boolean): boolean {
  if (toggles.includes(key)) return true;
  if (toggles.includes(`!${key}`)) return false;
  return openByDefault;
}

/** Opens or closes sections for this project, remembered in this browser. */
export function setOpen(
  projectId: string,
  keys: readonly string[],
  open: boolean,
  /** The containers that exist: toggles of any other are forgotten while writing. */
  exist?: readonly string[],
): void {
  const drop = new Set(keys.flatMap((k) => [k, `!${k}`]));
  const known = exist && new Set(exist);
  const was = (folds.get()[projectId] ?? empty).filter(
    (k) => !drop.has(k) && (!known || known.has(k.replace(/^!/, ""))),
  );
  const next = [...was, ...keys.map((k) => (open ? k : `!${k}`))];
  folds.set({ ...folds.get(), [projectId]: next });
  try {
    globalThis.localStorage?.setItem(FOLDS_KEY, JSON.stringify(folds.get()));
  } catch {
    // Not saved; the board still folds for this page.
  }
}

/** Forgets every toggle, here and in storage (a test starts from none). */
export function forgetFolds(): void {
  folds.set({});
  try {
    globalThis.localStorage?.removeItem(FOLDS_KEY);
  } catch {
    // Nothing saved to forget.
  }
}

/** Whether a container is open, live: only a change to its own toggle re-renders its reader. */
export const useOpen = (projectId: string, key: string, openByDefault: boolean) =>
  useSyncExternalStore(folds.subscribe, () =>
    isOpen(folds.get()[projectId] ?? empty, key, openByDefault),
  );

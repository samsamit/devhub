// The board as a tree of containers (T-66, ADR 0017): the document, its
// default and the subjects a list splits by. A board from before the tree is
// read by board-migrate.ts. Pure; server and browser alike.
//
// A group holds containers only and lays them out (name, direction, colour,
// collapse, hide when empty). A card list holds the ticket settings: its own
// rule, a split (`each`, then `then`), sort, WIP limit and card layout. A
// ticket goes to the first list in document order whose own rule holds;
// nothing is ANDed down the tree and nothing falls through. What the tree
// makes of tickets is ui/board-tree-layout.ts.

import { nameLabel, type Rule, type ToneChoice } from "@dev-hub/core/pure";
import { optionsOf, type Structure } from "./structure.ts";

export type SortKey = { by: string; desc: boolean };
export const DENSITIES = ["comfortable", "compact"] as const;
export const CARD_LAYOUTS = ["card", "row"] as const;

export type Direction = "row" | "column";

type Common = { name: string; direction: Direction; tone: ToneChoice; hideEmpty: boolean };

/** Pure layout: holds containers, takes no ticket. */
export type BoardGroup = Common & {
  collapse: "never" | "open" | "closed";
  children: BoardNode[];
};

/** Holds cards: the tickets its own rule takes. Has no `children` key. */
export type BoardList = Common & {
  /** `done` closes the copies of a done state (or category); elsewhere it reads open. */
  collapse: "never" | "open" | "closed" | "done";
  /** [[]] every ticket, [] none. */
  when: Rule[];
  /** Split by: "" | state | category | sessions | field.<choice>. */
  each: string;
  /** And then by the same subjects; only with `each`. */
  then: string;
  /** "inherit" (the board's) or a sort key. */
  sort: string;
  desc: boolean;
  /** 0: no limit. */
  wip: number;
  cards: "board" | "card" | "row";
};

export type BoardNode = BoardGroup | BoardList;

/** The board's document: the `board` customisation's shape. */
export type BoardTreeDoc = {
  direction: Direction;
  containers: BoardNode[];
  sort: SortKey[];
  density: (typeof DENSITIES)[number];
  card: (typeof CARD_LAYOUTS)[number];
};

export const isGroup = (n: BoardNode): n is BoardGroup => "children" in n;

/** Today's board in the tree: a side-by-side board of one list split by state, done ones closed. */
export const DEFAULT_BOARD_TREE: BoardTreeDoc = {
  direction: "row",
  containers: [
    {
      name: "",
      direction: "column",
      tone: "",
      hideEmpty: false,
      collapse: "done",
      when: [[]],
      each: "state",
      then: "",
      sort: "inherit",
      desc: false,
      wip: 0,
      cards: "board",
    },
  ],
  sort: [],
  density: "comfortable",
  card: "card",
};

// ---- Subjects a list splits by -------------------------------------------------------

/** Words for the sessions subject's values. */
const SESSIONS_WORDS: Record<string, string> = {
  needsYou: "Needs you",
  error: "Error",
  running: "Running",
  idle: "Idle",
  none: "No sessions",
};

/** The sessions subject's values, most urgent first. */
export const SESSIONS_ORDER = ["needsYou", "error", "running", "idle", "none"];

/** The label of a subject's value as a heading. */
export function valueLabel(subject: string, value: string): string {
  if (subject === "state") return nameLabel(value);
  if (subject === "sessions") return SESSIONS_WORDS[value] ?? value;
  if (subject === "category") return value === "open" ? "Open" : "Done";
  return value;
}

/** The values a split by `subject` makes a copy for, in order; null when the subject is gone or can't split. */
export function splitValues(subject: string, structure: Structure): string[] | null {
  if (subject === "state") return structure.states.map((s) => s.name);
  if (subject === "category") return ["open", "done"];
  if (subject === "sessions") return SESSIONS_ORDER;
  const field = structure.fields.find((f) => `field.${f.name}` === subject);
  return field?.type === "choice" ? optionsOf(field) : null;
}

/** The heading of the copy for the values no copy has (empty, removed since). */
export function otherLabel(subject: string, structure: Structure): string {
  if (subject === "state") return "Unknown";
  const field = structure.fields.find((f) => `field.${f.name}` === subject);
  if (subject === "category" || subject === "sessions")
    return `No ${nameLabel(subject).toLowerCase()}`;
  return `No ${(field?.label ?? nameLabel(subject.replace(/^field\./, ""))).toLowerCase()}`;
}

/** A list with the defaults a new one starts with. */
export const newList = (
  over: Partial<BoardList> & Pick<BoardList, "name" | "when">,
): BoardList => ({
  direction: "column",
  tone: "",
  hideEmpty: false,
  collapse: "never",
  each: "",
  then: "",
  sort: "inherit",
  desc: false,
  wip: 0,
  cards: "board",
  ...over,
});

/** A side-by-side group with the defaults a new one starts with. */
export const newGroup = (
  over: Partial<BoardGroup> & Pick<BoardGroup, "name" | "children">,
): BoardGroup => ({
  direction: "row",
  tone: "",
  hideEmpty: false,
  collapse: "open",
  ...over,
});

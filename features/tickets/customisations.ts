// What a project may shape of its tickets (P8, spec 8.7 and 9.1): the
// `structure` (states and fields), the `card` (its layout: rows of aligned
// items, T-19), the `row` (the same for the sidebar's ticket row, T-12) and
// the `page` (the ticket page's sections), and how work on one starts (`start`).
// Data only: core checks and serves them, the server reads the structure,
// the views read all three. The defaults are slice 1's fixed ones, so a
// project that sets nothing sees tickets exactly as before. Browser-safe.

import type { Customisation, Entry, Kind, Rule, SubjectDeclaration } from "@dev-hub/core";
import { DEFAULT_CARD, DEFAULT_ROW, reshapeSlots, TICKET_ELEMENTS, TITLE } from "./layouts.ts";
import { DEFAULT_STRUCTURE, FIELD_TYPES } from "./structure.ts";
import { DEFAULT_BOARD, reshapeBoard, SORT_KEYS, SORT_LABELS } from "./board.ts";
import { CARD_LAYOUTS, DENSITIES } from "./board-tree.ts";

export { DEFAULT_BOARD, type BoardDoc } from "./board.ts";
export { DEFAULT_CARD, DEFAULT_ROW, rowFromCard, type CardDoc, type RowDoc } from "./layouts.ts";

/**
 * Where the views' `field.<name>` parts and subjects come from: the
 * structure's fields, with those running features provide (provided-fields.md).
 */
const fromFields = {
  customisation: "structure",
  list: "fields",
  name: "name",
  label: "label",
  prefix: "field.",
  type: "type",
  options: "options",
  added: true as const,
};

/** The values of the `sessions` subject: a ticket's most urgent session status, or none. */
export const SESSIONS_VALUES = ["needsYou", "error", "running", "idle", "none"] as const;
export type SessionsValue = (typeof SESSIONS_VALUES)[number];

/**
 * The values of the `unread` subject (T-56): yes when one of a ticket's
 * sessions finished a turn the person hasn't looked at, and none of the
 * ticket's sessions needs them or failed (those signals come first).
 */
export const UNREAD_VALUES = ["yes", "no"] as const;
export type UnreadValue = (typeof UNREAD_VALUES)[number];

/** How each field type reads as a condition subject (spec 9.1). */
export const SUBJECT_TYPES = {
  text: "text",
  choice: "choice",
  link: "link",
  markdown: "presence",
  comments: "presence",
} as const;

const fixedSubjects: SubjectDeclaration[] = [
  {
    name: "state",
    type: "enum",
    label: "State",
    values: { fromRecords: { customisation: "structure", list: "states", name: "name" } },
  },
  { name: "category", type: "enum", label: "Category", values: ["open", "done"] },
  { name: "sessions", type: "enum", label: "Sessions", values: SESSIONS_VALUES },
  { name: "unread", type: "enum", label: "Unread", values: UNREAD_VALUES },
];

const subjects = {
  fixed: fixedSubjects,
  fromRecords: { ...fromFields, types: SUBJECT_TYPES },
};

/** The parts a card's layout may name besides the title: field parts only for one-line values. */
export const CARD_FIELD_TYPES = ["text", "choice", "link"] as const;

/** The ticket page's sections, in order (8.4). */
export type PageDoc = { sections: readonly Entry[] };

/** The Overview's sections; the Work tab shows the sessions (ticket-page.md 5). */
export const DEFAULT_PAGE: PageDoc = {
  sections: ["field.description", "field.plan"],
};

/**
 * Which tickets the sidebar lists (T-8, T-13): a filter, any of whose rules
 * holding lists a ticket (each rule's conditions must all hold), and their
 * order. Listed tickets in a done state fold under "Done (n)".
 */
export const SIDEBAR_SORTS = ["state", "activity", "key"] as const;
export type SidebarDoc = { show: readonly Rule[]; sort: (typeof SIDEBAR_SORTS)[number] };

/** T-8's worked-on: open, with a linked session or room. */
export const WORKED_ON: Rule = [
  { on: "category", is: "open" },
  { on: "sessions", not: "none" },
];

export const DEFAULT_SIDEBAR: SidebarDoc = { show: [WORKED_ON], sort: "state" };

/** The card's and the row's one field: core's layout kind, the title held once. */
const LAYOUT_FIELD = {
  kind: "layout",
  label: "Rows",
  description: "In order, top to bottom. The title's row sets the card's columns.",
  title: TITLE,
  elements: TICKET_ELEMENTS,
} as const;

/** How a project's tickets start (T-97): in a session of their own, or in a room with its lead. */
export const START_KINDS = ["session", "room"] as const;
export type StartAs = (typeof START_KINDS)[number];
export type StartDoc = { as: StartAs };
export const DEFAULT_START: StartDoc = { as: "session" };

const LAYOUT_PARTS = {
  fixed: [TITLE, "key", "state", "sessions"],
  fromRecords: { ...fromFields, onlyTypes: CARD_FIELD_TYPES },
};

/** A sort key: the fixed ones, then a one-line field (`field.<name>`), provided ones too. */
const sortKeys = (fixed: readonly string[]) => ({
  fixed,
  labels: SORT_LABELS,
  fromRecords: { ...fromFields, onlyTypes: CARD_FIELD_TYPES },
});

/** A subject a list splits by (state, category, sessions or a choice field), or none (""). */
const SPLITS = {
  fixed: ["", "state", "category", "sessions"],
  labels: { "": "None", state: "State", category: "Category", sessions: "Sessions" },
  fromRecords: { ...fromFields, onlyTypes: ["choice"] },
};

/** A list that holds the cards of the tickets its rule takes, as an add offers it. */
const NEW_LIST = {
  name: "",
  direction: "column",
  tone: "",
  hideEmpty: false,
  collapse: "never",
  when: [[]],
  each: "",
  then: "",
  sort: "inherit",
  desc: false,
  wip: 0,
  cards: "board",
};

/** A group that lays out containers, as an add offers it. */
const NEW_GROUP = {
  name: "",
  direction: "row",
  tone: "",
  hideEmpty: false,
  collapse: "never",
  children: [],
};

/**
 * The board's containers as a core `tree` (T-66, ADR 0017): a group (has
 * `children`) lays out, a list (has none) takes tickets.
 */
export const BOARD_TREE_FIELD: Kind = {
  kind: "tree",
  label: "Containers",
  description:
    "Rows and columns, in order. A group holds more containers and only lays them out; a " +
    "list holds cards. A ticket goes to the first list, top to bottom, whose rule it meets. " +
    "To nest, add a group, then add lists inside it from its ⋯ menu.",
  key: "name",
  noun: "container",
  unnamed: "No header",
  lastTakesRest: true,
  depth: 5,
  max: 100,
  fields: {
    name: {
      kind: "text",
      label: "Name",
      description: "The header. Blank: no header, so no count and nothing to collapse.",
    },
    direction: {
      kind: "enum",
      values: ["row", "column"],
      valueLabels: { row: "Side by side", column: "Stacked" },
      label: "Lays out",
      description: "How what it holds sits: side by side, or stacked. Cards wrap side by side.",
    },
    tone: { kind: "tone", label: "Colour", description: "The header's stripe." },
    hideEmpty: {
      kind: "boolean",
      label: "Hide when empty",
      description: "Leaves it off the board while no ticket is in it.",
    },
  },
  branch: {
    collapse: {
      kind: "enum",
      values: ["never", "open", "closed"],
      valueLabels: { never: "No", open: "Starts open", closed: "Starts closed" },
      label: "Can collapse",
      description: "Whether its header closes it, and how it starts.",
    },
  },
  leaf: {
    collapse: {
      kind: "enum",
      values: ["never", "open", "closed", "done"],
      valueLabels: {
        never: "No",
        open: "Starts open",
        closed: "Starts closed",
        done: "Closed for done states",
      },
      label: "Can collapse",
      description:
        "Whether its header closes it, and how it starts. Closed for done states: " +
        "the copies of a done state start closed (with a split by state or category).",
    },
    when: {
      kind: "rules",
      label: "Takes a ticket when",
      description:
        "Any rule is enough; each rule's conditions must all hold. A ticket goes to the " +
        "first list that takes it.",
      always: "Every ticket no list above takes",
      never: "No tickets",
    },
    each: {
      kind: "pick",
      label: "Split by",
      description: "One copy of the list per value, then one for the other values.",
      values: SPLITS,
    },
    then: {
      kind: "pick",
      label: "And then by",
      description: "Each copy splits again, across the other way.",
      values: SPLITS,
      disabledWhile: { field: "each", is: [""], why: "Pick what to split by first." },
    },
    sort: {
      kind: "pick",
      label: "Sort",
      description: "The order of its cards: the parent's, or a key of its own.",
      values: sortKeys(["inherit", ...SORT_KEYS]),
    },
    desc: {
      kind: "boolean",
      label: "Descending",
      disabledWhile: { field: "sort", is: ["inherit"], why: "It follows the board's order." },
    },
    wip: {
      kind: "number",
      min: 0,
      max: 999,
      label: "WIP limit",
      description: "Warns above it; 0: no limit.",
    },
    cards: {
      kind: "enum",
      values: ["board", "card", "row"],
      valueLabels: { board: "The board's", card: "Card", row: "One line" },
      label: "Cards",
      description: "Which layout draws its cards.",
    },
  },
  outline: ["when", "each", "wip"],
  add: [
    { label: "Cards, stacked (a column)", node: NEW_LIST },
    { label: "Cards, side by side (a row)", node: { ...NEW_LIST, direction: "row" } },
    {
      label: "Group, side by side (a row)",
      node: { ...NEW_GROUP, direction: "row" },
    },
    {
      label: "Group, stacked (a column)",
      node: { ...NEW_GROUP, direction: "column" },
    },
    { label: "Other (the rest)", node: { ...NEW_LIST, name: "Other", hideEmpty: true } },
  ],
};

export const customisations: Customisation[] = [
  {
    name: "structure",
    label: "Ticket structure",
    description:
      "A project's ticket states, in order (each open or done; a new ticket takes the first), " +
      "and its fields: a name (lowercase), a label, a type (markdown: long text; link: a URL, " +
      "a path in the project or a plan file; text: one line; choice: one of its options, " +
      "separated by commas; comments: a comment thread, the first one only) and options. " +
      "A removed field's values stay stored, hidden, and return with the field.",
    schema: {
      states: {
        kind: "records",
        label: "States",
        description: "In order; a new ticket takes the first. At least one open and one done.",
        key: "name",
        covers: "category",
        fields: {
          name: { kind: "text", format: "name", label: "Name" },
          category: { kind: "enum", values: ["open", "done"], label: "Category" },
        },
      },
      fields: {
        kind: "records",
        label: "Fields",
        description: "In order: the ticket page and the first prompt follow it.",
        key: "name",
        fields: {
          name: { kind: "text", format: "name", label: "Name" },
          label: { kind: "text", label: "Label" },
          type: { kind: "enum", values: FIELD_TYPES, label: "Type" },
          options: {
            kind: "text",
            label: "Options",
            description: "For a choice: its options, separated by commas.",
          },
        },
      },
    },
    default: DEFAULT_STRUCTURE,
  },
  {
    name: "card",
    label: "Ticket card",
    description:
      "How a ticket's card on the board is laid out (and its row in the sidebar, until the " +
      "project sets its Ticket in the sidebar): rows, each with left, center and right items. " +
      "An item names a part (title, exactly once; key; state; sessions, its sessions' most " +
      "urgent status; field.<name> for text, choice and link fields; and parts running " +
      "features add and draw themselves, named <feature>.<part>, typed drawn in partTypes " +
      "and drawn as a chip, e.g. pulls.pr), the element drawing it " +
      "and that element's options, and shows always or only when its conditions hold. When " +
      "the card is narrow, items shrink to a compact form (sessions to a dot, the state to a " +
      "short label, a choice to a one-letter chip), then hide, lowest priority first; the " +
      "tooltip lists them all.",
    schema: { rows: LAYOUT_FIELD },
    default: DEFAULT_CARD,
    unplaced: "The card leaves these out.",
    parts: LAYOUT_PARTS,
    subjects,
    reshape: reshapeSlots,
  },
  {
    name: "row",
    label: "Ticket in the sidebar",
    description:
      "How a ticket's row in the sidebar is laid out, as the ticket card is: rows of left, " +
      "center and right items, each a part (title exactly once; key, state, sessions, " +
      "field.<name> for text, choice and link fields, and parts running features add, such as " +
      "pulls.pr) drawn by an element with its options, " +
      "shown always or only when its conditions hold. Items beside the title take at most " +
      "40% of the row: keep them small. When the panel is narrow, items shrink to a compact " +
      "form, then hide, lowest priority first; the tooltip lists them all. Until it is set " +
      "the row follows the ticket card, with the right items of the title's row moved under it.",
    schema: { rows: LAYOUT_FIELD },
    default: DEFAULT_ROW,
    unplaced: "The row leaves these out.",
    parts: LAYOUT_PARTS,
    subjects,
    reshape: reshapeSlots,
  },
  {
    name: "page",
    label: "Ticket page",
    description:
      "The sections of the ticket page's Overview tab, in order: field.<name> (a comments " +
      "field shows as the thread) and sessions (the Work tab always shows them; place " +
      "sessions here to see them on the Overview too), each shown always or only when its " +
      "conditions hold. Fields left out, or hidden by a condition, fold under More fields.",
    schema: { sections: { kind: "conditions", label: "Sections" } },
    default: DEFAULT_PAGE,
    unplaced: "Fields left out fold under More fields at the page's end.",
    parts: { fixed: ["sessions"], fromRecords: fromFields },
    subjects,
  },
  {
    name: "sidebar",
    label: "Sidebar filter",
    description:
      "Which of a project's tickets the sidebar lists under it, and in what order. A ticket " +
      "is listed when any rule holds (each rule's conditions must all hold); listed tickets " +
      "in a done state fold under Done at the project's end. By default: open tickets with " +
      "a linked session or room. The board always shows every ticket.",
    schema: {
      show: {
        kind: "rules",
        label: "Show a ticket when",
        description:
          "Any rule is enough. A rule with no conditions lists every ticket. Here a ticket " +
          "with a linked room counts as having sessions (idle) before its members join.",
      },
      sort: {
        kind: "enum",
        values: SIDEBAR_SORTS,
        label: "Order",
        description:
          "state: the board's state order, work under way first; activity: the latest " +
          "changed first; key: by number.",
      },
    },
    default: DEFAULT_SIDEBAR,
    subjects,
    // T-8 stored a switch: each value reads as the filter it meant. all-open is every
    // ticket, the open ones listed and the done ones folded, as it showed them.
    upgrade: { show: { "worked-on": [WORKED_ON], "all-open": [[]] } },
  },
  {
    name: "board",
    label: "Board",
    description:
      "Build the board from groups, which lay things out, and card lists, which take " +
      "tickets by a rule. A ticket goes to the first list that takes it. " +
      // The same, key by key, for the lead.
      "The document: the board is side by side (direction row) or stacked (column), and holds " +
      "containers. A group holds more containers (children) and only lays them out: name " +
      "(the header, blank for none; unique among its siblings), direction (row: children side " +
      'by side; column: stacked), tone (a colour: "", a tone or accent), hideEmpty (leave it ' +
      "off while empty), collapse (never, open, closed) and children. A list has no children " +
      "key and shows cards: the same name, direction (row: cards wrap side by side; column: " +
      "stacked), tone, hideEmpty, plus collapse (never, open, closed, done: the copies of a " +
      "done state start closed), when (its own rule: rules over the subjects, as the sidebar " +
      "filter, any rule enough, each rule's conditions all holding; [[]] takes every ticket " +
      'no list above takes, [] none), each ("" or state, category, sessions or ' +
      "field.<name> of a choice field: one copy of the list per value, then one for the other " +
      'values; the copies\' header is the value; at most 50 copies), then ("" or the same: ' +
      "each copy splits again across the other way, only with each), sort (inherit: the " +
      "board's, or a key) and desc (only with a sort of its own), wip (0 for no limit; it " +
      "warns) and cards (board, card or row: which layout draws a card). Every key of a node " +
      "is required. A ticket goes to the first list in document order, depth first, whose own " +
      "rule holds: nothing is combined down the tree and nothing falls through, so put a list " +
      "with when [[]] last to catch the rest; a ticket no list takes is left off the board. A " +
      "card dropped on a list, or on a copy of a split by state, whose rule is one state " +
      "(State is …) moves to that state. Subjects in a rule: state, category, sessions, " +
      "unread, and field.<name> of a text, choice or link field. Top level: direction, " +
      "containers, sort (records: by, a key: state, key, activity, created, sessions, unread " +
      "or field.<name> of a text, choice or link field; desc; ties by key), density " +
      "(comfortable, compact) and card (card or row). At most 5 levels, 100 containers and " +
      "400 drawn after splits. The default is a column per state, done ones closed. " +
      "tickets.boardPresets gives whole boards to start from.",
    schema: {
      containers: BOARD_TREE_FIELD,
      direction: {
        kind: "enum",
        values: ["row", "column"],
        valueLabels: { row: "Side by side", column: "Stacked" },
        label: "Board lays out",
        description: "How the board's containers sit: side by side, or stacked.",
      },
      sort: {
        kind: "records",
        label: "Sort",
        description:
          "In each list without a sort of its own, by these keys in turn, then the key. " +
          "None: key order.",
        fields: {
          by: { kind: "pick", label: "By", values: sortKeys(SORT_KEYS) },
          desc: { kind: "boolean", label: "Descending" },
        },
      },
      density: {
        kind: "enum",
        values: DENSITIES,
        label: "Density",
        description: "How much room a card takes.",
      },
      card: {
        kind: "enum",
        values: CARD_LAYOUTS,
        valueLabels: { card: "Ticket card", row: "Ticket in the sidebar" },
        label: "Card layout",
        description: "Which layout draws a card, for lists that follow the board's.",
      },
    },
    default: DEFAULT_BOARD,
    subjects,
    presets: { verb: "tickets.boardPresets" },
    reshape: reshapeBoard,
  },
  {
    name: "start",
    label: "Starting tickets",
    description:
      "How work on a ticket starts: in a session, or in a room whose own lead adds members as " +
      "the work needs them. Start work does this, and the menu beside it offers the other. The " +
      "lead follows it too, unless it asks for one of the two or for what only a session has (a " +
      "model, a permission mode). A trigger says for itself which of the two it starts.",
    schema: {
      as: {
        kind: "enum",
        values: START_KINDS,
        valueLabels: { session: "In a session", room: "In a room" },
        label: "Start a ticket",
        description:
          "A room needs the rooms and lead features on, and a lead that sees the project.",
      },
    },
    default: DEFAULT_START,
  },
];

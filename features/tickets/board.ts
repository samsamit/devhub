// The board's document (T-51, T-66): its alias and default, how a board
// stored before the tree is read (`reshapeBoard`) and the presets the form
// offers. The tree itself is board-tree.ts; what the board makes of a
// project's tickets is ui/board-tree-layout.ts. Server and browser alike.

import type { Rule, ToneChoice } from "@dev-hub/core";
import {
  DEFAULT_BOARD_TREE,
  newGroup,
  newList,
  type BoardList,
  type BoardNode,
  type BoardTreeDoc,
} from "./board-tree.ts";
import { migrate, type Legacy } from "./board-migrate.ts";
import { optionsOf, type Structure } from "./structure.ts";

export type BoardDoc = BoardTreeDoc;
export const DEFAULT_BOARD = DEFAULT_BOARD_TREE;

/**
 * A board stored before the tree (T-51, T-53) read as the tree that places every
 * ticket where it went: today's reshape first (`hideEmpty` stands for both
 * hideEmptyColumns and hideEmptyRows, a row without `span` doesn't span), then
 * `migrate`, with the structure from `sources`. A document with `containers`
 * comes back unchanged; one with none of the old board's fields is left for the
 * check to refuse. Throws when a product of the old board's rules goes over core's limits.
 */
export function reshapeBoard(
  stored: Record<string, unknown>,
  sources: Readonly<Record<string, Record<string, unknown>>> = {},
): Record<string, unknown> {
  // A tree is current; a document with none of the old board's fields is left for the check to refuse.
  if ("containers" in stored || !["columns", "rows", "lanes", "groupBy"].some((k) => k in stored))
    return stored;
  let doc = stored;
  if ("hideEmpty" in doc) {
    const { hideEmpty, ...rest } = doc;
    doc = {
      ...rest,
      hideEmptyColumns: rest.hideEmptyColumns ?? hideEmpty,
      hideEmptyRows: rest.hideEmptyRows ?? hideEmpty,
    };
  }
  const lanes = doc.lanes;
  if (Array.isArray(lanes) && lanes.some((l) => isRecord(l) && !("span" in l)))
    doc = {
      ...doc,
      lanes: lanes.map((l) => (isRecord(l) && !("span" in l) ? { ...l, span: false } : l)),
    };
  return { ...migrate({ ...LEGACY_DEFAULTS, ...doc } as Legacy, sources) };
}

/** What a board stored before the tree may leave out (the fields later changes added). */
const LEGACY_DEFAULTS = {
  columns: [],
  other: true,
  rows: "none",
  lanes: [],
  groupBy: "state",
  groupCollapsed: false,
  groupTone: "",
  sort: [],
  hideEmptyColumns: false,
  hideEmptyRows: false,
  density: "comfortable",
  card: "card",
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The sort keys besides `field.<name>`. */
export const SORT_KEYS = ["state", "key", "activity", "created", "sessions", "unread"] as const;
export const SORT_LABELS: Record<string, string> = {
  inherit: "The board's",
  state: "State order",
  key: "Key",
  activity: "Last change",
  created: "Created",
  sessions: "Sessions (needs you first)",
  unread: "Unread first",
};

// ---- Presets ---------------------------------------------------------------------------

export type BoardPreset = { name: string; label: string; description: string; document: BoardDoc };

const choiceField = (structure: Structure, test: RegExp) =>
  structure.fields.find((f) => f.type === "choice" && (test.test(f.name) || test.test(f.label)));

/** A list split by state, done ones closed: a column per state under `when`. */
const byState = (when: Rule[]): BoardList =>
  newList({ name: "", when, each: "state", collapse: "done" });

/** A group of one list split by state: a lane of the board (rows by rule), hidden while empty. */
const lane = (name: string, when: Rule[], tone: ToneChoice): BoardNode =>
  newGroup({ name, tone, hideEmpty: true, collapse: "open", children: [byState(when)] });

/** A column of the board: a list taking the tickets `when` holds for. */
const column = (name: string, when: Rule[], tone: ToneChoice = ""): BoardList =>
  newList({ name, when, tone });

/** A side-by-side board of columns, then Other for the rest. */
const columns = (lists: BoardList[]): BoardDoc => ({
  ...DEFAULT_BOARD,
  containers: [...lists, newList({ name: "Other", when: [[]], hideEmpty: true })],
});

/** Whole boards to start from, built from the project's structure (tickets.boardPresets). */
export function boardPresets(structure: Structure): BoardPreset[] {
  const attention = structure.fields.find((f) => f.name === "pulls.attention");
  const prNeedsYou: BoardNode[] = attention
    ? [
        lane(
          "PR needs you",
          // `not: "none"` alone would hold for an empty value too.
          [
            [
              { on: "field.pulls.attention", empty: false },
              { on: "field.pulls.attention", not: "none" },
            ],
          ],
          "warning",
        ),
      ]
    : [];
  const presets: BoardPreset[] = [
    {
      name: "byState",
      label: "By state",
      description: "A column per state, done ones closed: the default board.",
      document: DEFAULT_BOARD,
    },
    {
      name: "needsYouFirst",
      label: "Needs you first",
      description:
        "A column per state, in rows: tickets whose sessions need you on top, then those " +
        "ready for you (a session finished unseen), running ones next, the rest below; the " +
        "latest change first.",
      document: {
        ...DEFAULT_BOARD,
        direction: "column",
        containers: [
          lane("Needs you", [[{ on: "sessions", is: "needsYou" }]], "waiting"),
          ...prNeedsYou,
          // Done, for the person to take a look (T-56).
          lane("Ready for you", [[{ on: "unread", is: "yes" }]], "info"),
          lane("Running", [[{ on: "sessions", is: "running" }]], "info"),
          newGroup({
            name: "Other",
            hideEmpty: true,
            collapse: "open",
            children: [byState([[]])],
          }),
        ],
        sort: [{ by: "activity", desc: true }],
      },
    },
  ];
  const priority = choiceField(structure, /priority/i);
  if (priority) {
    presets.push({
      name: "byPriority",
      label: `By ${priority.label.toLowerCase()}`,
      description: `A column per state, with a row per ${priority.label.toLowerCase()} in its options' order.`,
      document: {
        ...DEFAULT_BOARD,
        direction: "column",
        containers: [
          newList({
            name: "",
            when: [[]],
            each: `field.${priority.name}`,
            then: "state",
            collapse: "done",
          }),
        ],
      },
    });
  }
  const stage = choiceField(structure, /stage/i);
  if (stage) {
    presets.push({
      name: "byStage",
      label: `By ${stage.label.toLowerCase()}`,
      description: `A column per ${stage.label.toLowerCase()}, in its options' order, then Other.`,
      document: columns(
        optionsOf(stage).map((option) =>
          column(option, [[{ on: `field.${stage.name}`, is: option }]]),
        ),
      ),
    });
  } else {
    // The review tool's stages read from the links a ticket has gathered: furthest first, first match wins.
    // Each stage's link: the review tool's own field when the project has it (an enrichment's), else the usual one.
    const link = (names: readonly string[]) =>
      names.find((n) => structure.fields.some((f) => f.name === n && f.type === "link"));
    const steps: [string | undefined, string, ToneChoice][] = [
      [link(["pulls.pr", "pr"]), "PR", "info"],
      [link(["reviewplan", "plan"]), "Planned", "waiting"],
      [link(["triage"]), "Triaged", "neutral"],
    ];
    const present = steps.filter((s): s is [string, string, ToneChoice] => s[0] !== undefined);
    if (present.length >= 2) {
      presets.push({
        name: "byStage",
        label: "By review stage",
        description:
          "Done, then a column per stage a ticket has reached, furthest stage first: " +
          `${present.map(([, label]) => label).join(", ")}; the rest in Other.`,
        document: columns([
          column("Done", [[{ on: "category", is: "done" }]], "success"),
          ...present.map(([name, label, tone]) =>
            column(label, [[{ on: `field.${name}`, empty: false }]], tone),
          ),
        ]),
      });
    }
  }
  return presets;
}

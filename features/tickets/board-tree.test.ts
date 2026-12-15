// The board's tree document (T-66): the schema's field fits core's check, and
// migrate reads a board from before the tree as the tree that places every
// ticket where it went (the placements: ui/board-tree.frozen.test.ts).

import { describe, expect, it } from "vite-plus/test";
import { checkDocument, MAX_WHEN, offered, type Customisation } from "@dev-hub/core";
import { LEGACY_DEFAULT } from "./board-tree.frozen.fixture.ts";
import {
  DEFAULT_BOARD_TREE,
  isGroup,
  type BoardGroup,
  type BoardList,
  type BoardNode,
} from "./board-tree.ts";
import { migrate, type Legacy } from "./board-migrate.ts";
import { BOARD_TREE_FIELD, customisations } from "./customisations.ts";
import type { Structure } from "./structure.ts";

const structure: Structure = {
  states: [
    { name: "todo", category: "open" },
    { name: "doing", category: "open" },
    { name: "review", category: "open" },
    { name: "done", category: "done" },
  ],
  fields: [
    { name: "priority", label: "Priority", type: "choice", options: "high, medium, low" },
    { name: "stage", label: "Stage", type: "choice", options: "plan, build" },
  ],
};

const column = (
  name: string,
  when: Legacy["columns"][number]["when"],
  over: Partial<Legacy["columns"][number]> = {},
) =>
  ({ name, when, tone: "", folded: false, wip: 0, sort: "board", desc: false, ...over }) as const;
const lane = (
  name: string,
  when: Legacy["lanes"][number]["when"],
  over: Partial<Legacy["lanes"][number]> = {},
) => ({ name, when, tone: "", collapsible: true, collapsed: false, span: false, ...over }) as const;
const old = (over: Partial<Legacy>): Legacy => ({ ...LEGACY_DEFAULT, ...over });
const is = (on: string, v: string) => ({ on, is: v });
const state = (v: string) => [[is("state", v)]];

const named = (nodes: BoardNode[]): unknown[] =>
  nodes.map((n) => (isGroup(n) ? { [n.name]: named(n.children) } : n.name));

describe("the tree field fits core's check", () => {
  const structureDoc = {
    states: structure.states,
    fields: structure.fields.map((f) => ({ ...f })),
  };
  const board = customisations.find((c) => c.name === "board")!;
  const treeBoard: Customisation = {
    ...board,
    schema: {
      direction: { kind: "enum", values: ["row", "column"] },
      containers: BOARD_TREE_FIELD,
      sort: board.schema.sort!,
      density: board.schema.density!,
      card: board.schema.card!,
    },
    default: DEFAULT_BOARD_TREE,
    reshape: undefined,
  };
  const check = (doc: unknown) =>
    checkDocument(
      treeBoard,
      doc,
      offered(treeBoard, { structure: structureDoc as Record<string, unknown> }),
      "write",
    );

  it("every add node fits (what registration checks)", () => {
    expect(BOARD_TREE_FIELD).toMatchObject({ kind: "tree" });
    const adds = BOARD_TREE_FIELD.kind === "tree" ? BOARD_TREE_FIELD.add : [];
    expect(adds.map((a) => a.label)).toEqual([
      "Cards, stacked (a column)",
      "Cards, side by side (a row)",
      "Group, side by side (a row)",
      "Group, stacked (a column)",
      "Other (the rest)",
    ]);
    for (const add of adds)
      expect([add.label, check({ ...DEFAULT_BOARD_TREE, containers: [add.node] })]).toEqual([
        add.label,
        { ok: true, stale: [] },
      ]);
  });

  it("takes the default", () => {
    expect(check(DEFAULT_BOARD_TREE)).toMatchObject({ ok: true });
  });

  it("refuses a node that isn't a group or a list, and a name used twice", () => {
    const [list] = DEFAULT_BOARD_TREE.containers as [BoardList];
    expect(check({ ...DEFAULT_BOARD_TREE, containers: [{ ...list, children: [] }] })).toMatchObject(
      {
        ok: false,
      },
    );
    expect(
      check({
        ...DEFAULT_BOARD_TREE,
        containers: [
          { ...list, name: "A" },
          { ...list, name: "A" },
        ],
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining("used twice") });
  });

  it("limits are core's", () => {
    expect(BOARD_TREE_FIELD).toMatchObject({ kind: "tree", depth: 5, max: 100, noun: "container" });
  });
});

describe("migrate", () => {
  it("leaves a tree alone, and reads the default as the default tree", () => {
    expect(migrate(DEFAULT_BOARD_TREE)).toBe(DEFAULT_BOARD_TREE);
    expect(migrate(LEGACY_DEFAULT)).toEqual(DEFAULT_BOARD_TREE);
    expect(migrate(LEGACY_DEFAULT, structure)).toEqual(DEFAULT_BOARD_TREE);
  });

  it("columns: a stacked list each, sort board is inherit, folded is closed, Other last", () => {
    const tree = migrate(
      old({
        columns: [
          column("Todo", state("todo"), { tone: "info", wip: 3, sort: "key", desc: true }),
          column("Doing", state("doing"), { folded: true }),
        ],
        other: true,
        hideEmptyColumns: true,
      }),
    );
    expect(tree.direction).toBe("row");
    expect(tree.containers).toEqual([
      expect.objectContaining({
        name: "Todo",
        direction: "column",
        tone: "info",
        wip: 3,
        sort: "key",
        desc: true,
        collapse: "never",
        hideEmpty: true,
        when: state("todo"),
        each: "",
        then: "",
        cards: "board",
      }),
      expect.objectContaining({
        name: "Doing",
        collapse: "closed",
        sort: "inherit",
        hideEmpty: true,
      }),
      expect.objectContaining({ name: "Other", when: [[]], collapse: "never", hideEmpty: true }),
    ]);
  });

  it("keeps a column with no rules as no rules, and names an Other clash Other (2)", () => {
    const tree = migrate(
      old({ columns: [column("Nothing", []), column("Other", state("todo"))], other: true }),
    );
    expect(tree.containers.map((c) => c.name)).toEqual(["Nothing", "Other", "Other (2)"]);
    expect((tree.containers[0] as BoardList).when).toEqual([]);
  });

  it("no columns: one list split by state, hideEmptyColumns on its copies", () => {
    const tree = migrate(old({ hideEmptyColumns: true }));
    expect(tree.containers).toEqual([{ ...DEFAULT_BOARD_TREE.containers[0], hideEmpty: true }]);
  });

  describe("acme", () => {
    const acme = JSON.parse(
      `{"columns":[{"name":"To do","when":[[{"on":"state","is":"todo"}]],"tone":"neutral","folded":false,"wip":0,"sort":"board","desc":false},{"name":"In progress","when":[[{"on":"state","is":"in_progress"}]],"tone":"info","folded":false,"wip":3,"sort":"board","desc":false},{"name":"In review","when":[[{"on":"state","is":"in_review"}],[{"on":"state","is":"validation"}]],"tone":"waiting","folded":false,"wip":0,"sort":"board","desc":false}],"other":false,"rows":"rules","lanes":[{"name":"Triage","when":[[{"on":"state","is":"triage"}]],"tone":"danger","collapsible":true,"collapsed":false,"span":true},{"name":"Validation","when":[[{"on":"state","is":"validation"}]],"tone":"warning","collapsible":true,"collapsed":true,"span":false}],"groupBy":"state","groupCollapsed":false,"groupTone":"","sort":[{"by":"sessions","desc":false},{"by":"field.priority","desc":false},{"by":"activity","desc":true}],"hideEmptyColumns":false,"hideEmptyRows":true,"density":"compact","card":"card"}`,
    ) as Legacy;
    const rest = { each: "", then: "", sort: "inherit", desc: false, cards: "board" };
    const col = (name: string, tone: string, when: unknown, wip = 0) => ({
      name,
      direction: "column",
      tone,
      hideEmpty: false,
      collapse: "never",
      when,
      wip,
      ...rest,
    });

    it("converts to the plan's JSON, the elided lists filled in", () => {
      expect(migrate(acme)).toEqual({
        direction: "column",
        containers: [
          {
            name: "Triage",
            direction: "row",
            tone: "danger",
            hideEmpty: true,
            collapse: "open",
            when: [[{ on: "state", is: "triage" }]],
            wip: 0,
            ...rest,
          },
          {
            name: "Validation",
            direction: "row",
            tone: "warning",
            hideEmpty: true,
            collapse: "closed",
            children: [col("In review", "waiting", [[{ on: "state", is: "validation" }]])],
          },
          {
            name: "Other",
            direction: "row",
            tone: "",
            hideEmpty: true,
            collapse: "open",
            children: [
              col("To do", "neutral", [[{ on: "state", is: "todo" }]]),
              col("In progress", "info", [[{ on: "state", is: "in_progress" }]], 3),
              col("In review", "waiting", [
                [{ on: "state", is: "in_review" }],
                [{ on: "state", is: "validation" }],
              ]),
            ],
          },
        ],
        sort: acme.sort,
        density: "compact",
        card: "card",
      });
    });

    it("converts the same with the structure's source", () => {
      const doc = { states: [{ name: "triage", category: "open" }], fields: [] };
      expect(migrate(acme, { structure: doc })).toEqual(migrate(acme));
    });
  });

  describe("rule rows", () => {
    it("a row of columns is a group of lane-and-column lists, impossible ones pruned by state", () => {
      const tree = migrate(
        old({
          columns: [
            column("Todo", state("todo")),
            column("Doing", [[is("state", "doing")], [is("state", "review")]]),
          ],
          other: false,
          rows: "rules",
          lanes: [lane("Review", state("review"), { tone: "warning", collapsed: true })],
        }),
      );
      const [row, other] = tree.containers as BoardGroup[];
      expect(row).toMatchObject({
        name: "Review",
        direction: "row",
        collapse: "closed",
        hideEmpty: false,
      });
      expect(row!.children.map((c) => [c.name, (c as BoardList).when])).toEqual([
        ["Doing", state("review")],
      ]);
      expect(other).toMatchObject({ name: "Other", hideEmpty: true, collapse: "open" });
      expect(named(other!.children)).toEqual(["Todo", "Doing"]);
    });

    it("hideEmptyRows is on the rows, and never on the copies inside them", () => {
      const tree = migrate(
        old({
          columns: [column("Todo", state("todo"))],
          other: true,
          rows: "rules",
          lanes: [lane("Mine", [[is("sessions", "running")]])],
          hideEmptyRows: true,
          hideEmptyColumns: true,
        }),
      );
      const [row] = tree.containers as BoardGroup[];
      expect(row!.hideEmpty).toBe(true);
      const copies = row!.children as BoardList[];
      expect(copies.map((c) => [c.name, c.hideEmpty])).toEqual([
        ["Todo", false],
        ["Other", true],
      ]);
      // The Other column of a row takes the row's tickets: the lane's rule alone.
      expect(copies[1]!.when).toEqual([[is("sessions", "running")]]);
    });

    it("a lane without columns holds one list with its rule, split by state", () => {
      const tree = migrate(
        old({ rows: "rules", lanes: [lane("Mine", [[is("sessions", "running")]])] }),
      );
      const [row, other] = tree.containers as BoardGroup[];
      expect(row!.children).toEqual([
        {
          ...DEFAULT_BOARD_TREE.containers[0],
          when: [[is("sessions", "running")]],
        },
      ]);
      expect((other!.children[0] as BoardList).when).toEqual([[]]);
    });

    it("drops duplicate conditions, contradictory pairs and rules over the limit throw", () => {
      const tree = migrate(
        old({
          columns: [
            column("A", [[is("state", "todo"), is("priority", "x")], [is("state", "doing")]]),
          ],
          other: false,
          rows: "rules",
          lanes: [lane("L", [[is("state", "todo")]])],
        }),
      );
      const [row] = tree.containers as BoardGroup[];
      expect((row!.children[0] as BoardList).when).toEqual([
        [is("state", "todo"), is("priority", "x")],
      ]);
      const wide = (n: number, tag: string) =>
        Array.from({ length: n }, (_, i) => is(`field.${tag}${i}`, "x"));
      expect(() =>
        migrate(
          old({
            columns: [column("A", [wide(MAX_WHEN - 1, "a")])],
            rows: "rules",
            lanes: [lane("L", [wide(2, "b")])],
          }),
        ),
      ).toThrow(/over core's limit/);
    });

    it("an empty row is kept, taking nothing, when every column is pruned", () => {
      const tree = migrate(
        old({
          columns: [column("Todo", state("todo"))],
          other: false,
          rows: "rules",
          lanes: [lane("Done", state("done"))],
        }),
      );
      const [row] = tree.containers as BoardGroup[];
      expect(row!.children.map((c) => [c.name, (c as BoardList).when])).toEqual([["Todo", []]]);
    });
  });

  describe("a spanning row after a row of columns, Other off", () => {
    const base = {
      columns: [column("Doing", state("doing"))],
      other: false,
      rows: "rules" as const,
    };

    it("leaves out what the earlier rows took, as rules", () => {
      const tree = migrate(
        old({
          ...base,
          lanes: [
            lane("Mine", [[is("sessions", "running"), is("priority", "high")]]),
            lane("All", [[]], { span: true }),
          ],
        }),
      );
      const span = tree.containers[1] as BoardList;
      expect(span.when).toEqual([
        [{ on: "sessions", not: "running" }],
        [{ on: "priority", not: "high" }],
      ]);
    });

    it("turns empty round, and a rule that can never hold leaves everything", () => {
      const tree = migrate(
        old({
          ...base,
          lanes: [
            lane("Has", [[{ on: "field.priority", empty: false }]]),
            lane("All", [[]], { span: true }),
          ],
        }),
        structure,
      );
      expect((tree.containers[1] as BoardList).when).toEqual([
        [{ on: "field.priority", empty: true }],
      ]);
      const gone = migrate(
        old({
          ...base,
          lanes: [lane("Gone", [[is("state", "removed")]]), lane("All", [[]], { span: true })],
        }),
        structure,
      );
      expect((gone.containers[1] as BoardList).when).toEqual([[]]);
    });

    it("with Other on, or a span first, adds nothing", () => {
      const lanes = [
        lane("Mine", [[is("sessions", "running")]]),
        lane("All", [[]], { span: true }),
      ];
      expect(
        (migrate(old({ ...base, other: true, lanes })).containers[1] as BoardList).when,
      ).toEqual([[]]);
      const first = migrate(old({ ...base, lanes: [lanes[1]!, lanes[0]!] }));
      expect((first.containers[0] as BoardList).when).toEqual([[]]);
    });
  });

  describe("group rows", () => {
    it("default columns: one list, each the subject and then the state", () => {
      const tree = migrate(
        old({ rows: "field", groupBy: "field.priority", groupTone: "info", hideEmptyRows: true }),
        structure,
      );
      expect(tree.direction).toBe("column");
      expect(tree.containers).toEqual([
        {
          ...DEFAULT_BOARD_TREE.containers[0],
          tone: "info",
          hideEmpty: true,
          each: "field.priority",
          then: "state",
        },
      ]);
    });

    it("explicit columns: a group per value frozen from the structure, then the columns alone", () => {
      const tree = migrate(
        old({
          columns: [
            column("Open", [[is("state", "todo")], [is("state", "doing")]]),
            column("Rest", [[]]),
          ],
          other: false,
          rows: "field",
          groupBy: "field.priority",
          groupCollapsed: true,
          groupTone: "info",
          hideEmptyRows: true,
        }),
        structure,
      );
      const groups = tree.containers as BoardGroup[];
      expect(groups.map((g) => g.name)).toEqual(["high", "medium", "low", "No priority"]);
      expect(groups[0]).toMatchObject({ tone: "info", collapse: "closed", hideEmpty: true });
      expect(groups[3]).toMatchObject({ hideEmpty: true });
      expect(groups[0]!.children.map((c) => (c as BoardList).when)).toEqual([
        [
          [is("state", "todo"), is("field.priority", "high")],
          [is("state", "doing"), is("field.priority", "high")],
        ],
        [[is("field.priority", "high")]],
      ]);
      expect(groups[3]!.children.map((c) => (c as BoardList).when)).toEqual([
        [[is("state", "todo")], [is("state", "doing")]],
        [[]],
      ]);
    });

    it("by a state, the columns the row's state excludes are pruned", () => {
      const tree = migrate(
        old({
          columns: [column("Early", [[is("state", "todo")]]), column("Late", state("review"))],
          other: false,
          rows: "field",
          groupBy: "state",
        }),
        structure,
      );
      const groups = tree.containers as BoardGroup[];
      expect(groups.map((g) => g.name)).toEqual(["Todo", "Doing", "Review", "Done", "Unknown"]);
      expect(named(groups[0]!.children)).toEqual(["Early"]);
      // Doing holds no column: kept, taking nothing.
      expect(groups[1]!.children.map((c) => (c as BoardList).when)).toEqual([[]]);
      expect(named(groups[4]!.children)).toEqual(["Early", "Late"]);
    });

    it("a gone subject gives the columns once, as a board with no rows", () => {
      const tree = migrate(
        old({ rows: "field", groupBy: "field.sprint", hideEmptyColumns: true }),
        structure,
      );
      expect(tree).toEqual({
        ...DEFAULT_BOARD_TREE,
        containers: [{ ...DEFAULT_BOARD_TREE.containers[0], hideEmpty: true }],
      });
      const withColumns = migrate(
        old({
          columns: [column("A", state("todo"))],
          other: false,
          rows: "field",
          groupBy: "field.sprint",
        }),
        structure,
      );
      expect(withColumns.direction).toBe("row");
      expect(named(withColumns.containers)).toEqual(["A"]);
    });
  });
});

describe("group rows and what they need", () => {
  it("by a state or a field, explicit columns need the structure to freeze values: without it, the columns once", () => {
    const doc = old({
      columns: [column("A", state("todo"))],
      other: false,
      rows: "field",
      groupBy: "field.priority",
    });
    expect(migrate(doc).direction).toBe("row");
    expect(migrate(doc, structure).direction).toBe("column");
    const byState = old({ ...doc, groupBy: "state" });
    expect(migrate(byState).direction).toBe("row");
    expect(
      migrate(byState, { structure: { states: structure.states, fields: [] } }).direction,
    ).toBe("column");
    // Category and sessions need none.
    expect(migrate(old({ ...doc, groupBy: "category" })).direction).toBe("column");
  });

  it("by a text field gives no rows", () => {
    const text: Structure = {
      ...structure,
      fields: [...structure.fields, { name: "owner", label: "Owner", type: "text", options: "" }],
    };
    const tree = migrate(old({ rows: "field", groupBy: "field.owner" }), text);
    expect(tree).toEqual(DEFAULT_BOARD_TREE);
  });

  it("rows starting collapsed are dropped with the default columns: one list has one collapse", () => {
    const tree = migrate(
      old({ rows: "field", groupBy: "field.priority", groupCollapsed: true }),
      structure,
    );
    expect(tree.containers).toEqual([
      expect.objectContaining({ collapse: "done", each: "field.priority", then: "state" }),
    ]);
  });

  it("a condition an operator doesn't fit never holds, so negating its lane leaves everything", () => {
    const md: Structure = {
      ...structure,
      fields: [
        ...structure.fields,
        { name: "notes", label: "Notes", type: "markdown", options: "" },
      ],
    };
    const tree = migrate(
      old({
        columns: [column("Doing", state("doing"))],
        other: false,
        rows: "rules",
        lanes: [lane("Notes", [[is("field.notes", "x")]]), lane("All", [[]], { span: true })],
      }),
      md,
    );
    expect((tree.containers[1] as BoardList).when).toEqual([[]]);
  });
});

// The board's document (T-66): the default, how a board stored before the tree
// is read, the presets, and the unread subject. Where tickets go is
// ui/board-tree-layout.test.ts; the frozen placements are
// ui/board-tree.frozen.test.ts.

import { describe, expect, it } from "vite-plus/test";
import { checkDocument, offered } from "@dev-hub/core";
import { boardPresets, DEFAULT_BOARD, reshapeBoard } from "./board.ts";
import { DEFAULT_BOARD_TREE, isGroup } from "./board-tree.ts";
import { customisations } from "./customisations.ts";
import { DEFAULT_STRUCTURE, type Structure } from "./structure.ts";
import { LEGACY_DEFAULT } from "./board-tree.frozen.fixture.ts";
import { factsOf, unreadValue } from "./ui/views.ts";
import { readsSessions } from "./ui/board-data.ts";
import type { Ticket } from "./contract.ts";
import type { SessionsValue } from "./customisations.ts";

const structure: Structure = {
  states: [
    { name: "todo", category: "open" },
    { name: "doing", category: "open" },
    { name: "review", category: "open" },
    { name: "done", category: "done" },
  ],
  fields: [
    { name: "description", label: "Description", type: "markdown", options: "" },
    { name: "priority", label: "Priority", type: "choice", options: "high, medium, low" },
    { name: "owner", label: "Owner", type: "text", options: "" },
  ],
};

const registration = customisations.find((c) => c.name === "board")!;
const structureDoc = customisations.find((c) => c.name === "structure")!.default;
const namesFor = (s: unknown) => offered(registration, { structure: s as Record<string, unknown> });

describe("the default board is today's", () => {
  it("fits the registration's schema", () => {
    expect(
      checkDocument(registration, DEFAULT_BOARD, namesFor(structureDoc), "write"),
    ).toMatchObject({ ok: true });
    expect(registration.default).toEqual(DEFAULT_BOARD);
  });
});

describe("the form's labels", () => {
  it("a sort key and a split of the same name keep their own words", () => {
    const names = namesFor(structureDoc);
    expect(names.pickLabels?.["sort.by"]?.state).toBe("State order");
    expect(names.pickLabels?.["containers.sort"]).toMatchObject({
      inherit: "The board's",
      state: "State order",
    });
    expect(names.pickLabels?.["containers.each"]?.state).toBe("State");
    expect(names.pickLabels?.["containers.then"]?.state).toBe("State");
  });
});

describe("stored boards from before the tree", () => {
  const upgraded = (doc: Record<string, unknown>) => registration.reshape!(doc, {});
  const { hideEmptyColumns: _c, hideEmptyRows: _r, ...rest } = LEGACY_DEFAULT;
  const old = (hideEmpty: boolean) => ({
    ...rest,
    rows: "rules",
    lanes: [{ name: "Linked", when: [], tone: "", collapsible: true, collapsed: false }],
    hideEmpty,
  });

  it("read as the tree: hideEmpty (T-53) and a row without span first, then migrate", () => {
    for (const hide of [true, false]) {
      const doc = upgraded(old(hide)) as Record<string, unknown>;
      expect(doc).not.toHaveProperty("hideEmpty");
      expect(doc).not.toHaveProperty("lanes");
      // The one row of columns, hidden while empty as the old board hid it, collapsing as it did.
      expect(doc).toMatchObject({
        direction: "column",
        containers: [
          { name: "Linked", hideEmpty: hide, collapse: "open", children: [{ each: "state" }] },
          { name: "Other", hideEmpty: true },
        ],
      });
      expect(checkDocument(registration, doc, namesFor(structureDoc), "read")).toMatchObject({
        ok: true,
      });
    }
  });

  it("freezes rows by a field from the structure in the sources", () => {
    const doc = reshapeBoard(
      {
        ...LEGACY_DEFAULT,
        rows: "field",
        groupBy: "field.priority",
        columns: [
          { name: "All", when: [[]], tone: "", folded: false, wip: 0, sort: "board", desc: false },
        ],
      },
      { structure: structure as unknown as Record<string, unknown> },
    ) as typeof DEFAULT_BOARD;
    expect(doc.containers.map((c) => c.name)).toEqual(["high", "medium", "low", "No priority"]);
  });

  it("leave a tree as it is, and a document of no shape for the check to refuse", () => {
    const tree = { ...DEFAULT_BOARD_TREE, density: "compact" };
    expect(upgraded(tree)).toBe(tree);
    const odd = { nothing: 1 };
    expect(upgraded(odd)).toBe(odd);
  });
});

describe("presets", () => {
  const withFields = (...fields: Structure["fields"]): Structure => ({
    ...structure,
    fields: [...structure.fields, ...fields],
  });

  it("offers by state and needs you first always, by priority and stage when such fields exist", () => {
    expect(boardPresets(DEFAULT_STRUCTURE).map((p) => p.name)).toEqual([
      "byState",
      "needsYouFirst",
    ]);
    const presets = boardPresets(
      withFields({
        name: "review_stage",
        label: "Review stage",
        type: "choice",
        options: "plan, build, ship",
      }),
    );
    expect(presets.map((p) => p.name)).toEqual([
      "byState",
      "needsYouFirst",
      "byPriority",
      "byStage",
    ]);
    expect(presets[0]!.document).toEqual(DEFAULT_BOARD);
    // One list split by priority, then by state, on a stacked board.
    expect(presets[2]!.document).toMatchObject({
      direction: "column",
      containers: [{ each: "field.priority", then: "state", when: [[]] }],
    });
    const stage = presets[3]!.document;
    expect(stage.direction).toBe("row");
    expect(stage.containers.map((c) => [c.name, isGroup(c) ? null : c.when])).toEqual([
      ["plan", [[{ on: "field.review_stage", is: "plan" }]]],
      ["build", [[{ on: "field.review_stage", is: "build" }]]],
      ["ship", [[{ on: "field.review_stage", is: "ship" }]]],
      ["Other", [[]]],
    ]);
  });

  it("reads the review tool's stages from its links when there's no stage field: furthest first", () => {
    const review = boardPresets(
      withFields(
        { name: "plan", label: "Plan", type: "link", options: "" },
        { name: "pulls.pr", label: "PR", type: "link", options: "", provider: "pulls" },
      ),
    ).find((p) => p.name === "byStage")!;
    expect(review.label).toBe("By review stage");
    expect(review.document.containers.map((c) => c.name)).toEqual([
      "Done",
      "PR",
      "Planned",
      "Other",
    ]);
    // An enrichment's own links win: reviewplan over plan, pr when pulls is off.
    const reviews = boardPresets(
      withFields(
        { name: "plan", label: "Plan", type: "link", options: "" },
        { name: "reviewplan", label: "Review plan", type: "link", options: "" },
        { name: "pr", label: "PR", type: "link", options: "" },
        { name: "triage", label: "Triage", type: "link", options: "" },
      ),
    ).find((p) => p.name === "byStage")!;
    expect(reviews.document.containers.map((c) => (isGroup(c) ? null : c.when))).toEqual([
      [[{ on: "category", is: "done" }]],
      [[{ on: "field.pr", empty: false }]],
      [[{ on: "field.reviewplan", empty: false }]],
      [[{ on: "field.triage", empty: false }]],
      [[]],
    ]);
  });

  it("needs you first is a group per lane, each a list split by state, then Other (T-56)", () => {
    const doc = boardPresets(structure).find((p) => p.name === "needsYouFirst")!.document;
    expect(doc.direction).toBe("column");
    expect(doc.containers.map((c) => c.name)).toEqual([
      "Needs you",
      "Ready for you",
      "Running",
      "Other",
    ]);
    for (const c of doc.containers) {
      expect(isGroup(c)).toBe(true);
      expect(isGroup(c) ? c.children : []).toMatchObject([{ each: "state" }]);
    }
  });

  it("needs you first holds PRs that need you while pulls provides attention", () => {
    const s = withFields({
      name: "pulls.attention",
      label: "PR needs you",
      type: "choice",
      options: "review requested, none",
      provider: "pulls",
    });
    const doc = boardPresets(s).find((p) => p.name === "needsYouFirst")!.document;
    expect(doc.containers.map((c) => c.name)).toEqual([
      "Needs you",
      "PR needs you",
      "Ready for you",
      "Running",
      "Other",
    ]);
  });

  it("each preset fits the schema in its structure", () => {
    const s = withFields(
      { name: "review_stage", label: "Review stage", type: "choice", options: "plan, build" },
      { name: "plan", label: "Plan", type: "link", options: "" },
      {
        name: "pulls.attention",
        label: "PR",
        type: "choice",
        options: "none, x",
        provider: "pulls",
      },
    );
    const names = namesFor(s);
    for (const p of boardPresets(s))
      expect(checkDocument(registration, p.document, names, "write"), p.name).toMatchObject({
        ok: true,
      });
  });
});

let n = 0;
const ticket = (over: Partial<Ticket> & { unread?: boolean } = {}) => {
  n += 1;
  return {
    id: `t${n}`,
    projectId: "p1",
    number: n,
    key: `T-${n}`,
    title: `Ticket ${n}`,
    state: "todo",
    category: "open",
    stateKnown: true,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    sessionIds: [],
    roomIds: [],
    fields: {},
    commentCount: 0,
    source: null,
    sessions: "none" as SessionsValue,
    ...over,
  };
};
const factsFor = (s: Structure) => (t: ReturnType<typeof ticket>) =>
  factsOf(t as Ticket, s, t.sessions, t.unread ? "yes" : "no");

describe("the unread subject (T-56)", () => {
  it("reads yes while a session is unread and none needs you or failed", () => {
    const summary = (urgent: "waiting" | "error" | "running" | null, unread?: number) => ({
      total: 2,
      urgent,
      count: 1,
      ...(unread ? { unread } : {}),
    });
    expect(unreadValue(summary(null, 1))).toBe("yes");
    expect(unreadValue(summary("running", 2))).toBe("yes");
    expect(unreadValue(summary("waiting", 1))).toBe("no");
    expect(unreadValue(summary("error", 1))).toBe("no");
    expect(unreadValue(summary(null))).toBe("no");
    expect(unreadValue(undefined)).toBe("no");
  });

  it("is a rule subject a board, a sidebar filter or a sort can test, and makes the board listen", () => {
    const subjects = customisations.find((c) => c.name === "card")!.subjects!;
    expect(JSON.stringify(subjects)).toContain('"name":"unread"');
    const t = ticket({ unread: true });
    expect(factsFor(structure)(t).unread).toEqual({
      type: "enum",
      value: "yes",
      values: ["yes", "no"],
    });
    expect(readsSessions(DEFAULT_BOARD)).toBe(false);
    expect(readsSessions({ ...DEFAULT_BOARD, sort: [{ by: "unread", desc: false }] })).toBe(true);
    const [list] = DEFAULT_BOARD.containers as [(typeof DEFAULT_BOARD.containers)[0]];
    expect(
      readsSessions({
        ...DEFAULT_BOARD,
        containers: [{ ...list, when: [[{ on: "unread", is: "yes" }]] }],
      }),
    ).toBe(true);
  });
});

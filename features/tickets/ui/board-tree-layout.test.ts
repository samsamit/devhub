// What the tree makes of tickets (T-66, A3 and A4): the first list whose own
// rule holds takes a ticket, depth first; splits and their other-values
// copies; keys; the limits; the state a drop sets; identity (D13).

import { describe, expect, it } from "vite-plus/test";
import type { Rule } from "@dev-hub/core/client";
import {
  DEFAULT_BOARD_TREE,
  type BoardGroup,
  type BoardList,
  type BoardNode,
  type BoardTreeDoc,
} from "../board-tree.ts";
import type { Ticket } from "../contract.ts";
import type { SessionsValue } from "../customisations.ts";
import type { Structure } from "../structure.ts";
import {
  dropOf,
  MAX_COPIES,
  MAX_DRAWN,
  placeTree,
  stableTree,
  type PlacedContainer,
  type TreeLayout,
} from "./board-tree-layout.ts";
import { factsOf } from "./views.ts";

const structure: Structure = {
  states: [
    { name: "todo", category: "open" },
    { name: "doing", category: "open" },
    { name: "review", category: "open" },
    { name: "done", category: "done" },
  ],
  fields: [
    { name: "priority", label: "Priority", type: "choice", options: "high, medium, low" },
    { name: "owner", label: "Owner", type: "text", options: "" },
  ],
};

type T = Ticket & { sessions?: SessionsValue };
let n = 0;
function ticket(over: Partial<Ticket> & { sessions?: SessionsValue } = {}): T {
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
    createdAt: `2026-12-01T00:00:${String(n % 60).padStart(2, "0")}Z`,
    updatedAt: `2026-12-01T00:00:${String(n % 60).padStart(2, "0")}Z`,
    sessionIds: [],
    roomIds: [],
    fields: {},
    commentCount: 0,
    source: null,
    ...over,
  };
}
const done = (over: Partial<Ticket> = {}) => ticket({ state: "done", category: "done", ...over });

const list = (name: string, when: Rule[], over: Partial<BoardList> = {}): BoardList => ({
  name,
  direction: "column",
  tone: "",
  hideEmpty: false,
  collapse: "never",
  when,
  each: "",
  then: "",
  sort: "inherit",
  desc: false,
  wip: 0,
  cards: "board",
  ...over,
});
const group = (
  name: string,
  children: BoardNode[],
  over: Partial<BoardGroup> = {},
): BoardGroup => ({
  name,
  direction: "row",
  tone: "",
  hideEmpty: false,
  collapse: "open",
  children,
  ...over,
});
const tree = (containers: BoardNode[], over: Partial<BoardTreeDoc> = {}): BoardTreeDoc => ({
  ...DEFAULT_BOARD_TREE,
  containers,
  ...over,
});
const is = (on: string, v: string) => ({ on, is: v });
const not = (on: string, v: string) => ({ on, not: v });
const state = (v: string): Rule[] => [[is("state", v)]];

const place = (doc: BoardTreeDoc, tickets: T[], s: Structure = structure) =>
  placeTree({
    doc,
    structure: s,
    tickets,
    facts: (t) => factsOf(t, s, (t as T).sessions ?? "none"),
  });
const ids = (l: TreeLayout, key: string) => l.lists[key] ?? [];
const keys = (l: TreeLayout) => l.containers.map((c) => c.key);
const at = (l: TreeLayout, key: string) => l.containers.find((c) => c.key === key)!;

describe("depth first, the first list whose rule holds", () => {
  it("takes tickets in document order, through groups, and counts what's inside", () => {
    const a = ticket({ state: "todo" });
    const b = ticket({ state: "doing" });
    const c = ticket({ state: "review" });
    const doc = tree([
      group("Left", [list("Todo", state("todo")), list("Doing", state("doing"))]),
      group("Right", [group("Deep", [list("Review", state("review"))])]),
    ]);
    const l = place(doc, [a, b, c]);
    expect(keys(l)).toEqual([
      "Left",
      "Left/Todo",
      "Left/Doing",
      "Right",
      "Right/Deep",
      "Right/Deep/Review",
    ]);
    expect(ids(l, "Left/Todo")).toEqual([a.id]);
    expect(ids(l, "Right/Deep/Review")).toEqual([c.id]);
    expect(at(l, "Left")).toMatchObject({ count: 2, kind: "group", parent: null, depth: 0 });
    expect(at(l, "Right/Deep/Review")).toMatchObject({
      parent: "Right/Deep",
      depth: 2,
      kind: "list",
      label: "Review",
    });
    expect(l.leftOff).toEqual({ count: 0, ids: [] });
  });

  it("a ticket two lists would take goes to the earlier one; the later is starved, with a note", () => {
    const a = ticket({ state: "todo" });
    const l = place(tree([list("First", state("todo")), list("Second", state("todo"))]), [a]);
    expect(ids(l, "First")).toEqual([a.id]);
    expect(ids(l, "Second")).toEqual([]);
    expect(l.notes).toEqual(["Second gets no ticket: First takes them first."]);
  });

  it("a rule isn't ANDed with a group's: groups have none, and nothing falls through", () => {
    // The first list takes the ticket by its rule; the later one never sees it.
    const a = ticket({ state: "todo", fields: { priority: "high" } });
    const l = place(
      tree([
        group("A", [list("High", [[is("field.priority", "high")]])]),
        group("B", [list("Todo", state("todo"))]),
      ]),
      [a],
    );
    expect(ids(l, "A/High")).toEqual([a.id]);
    expect(ids(l, "B/Todo")).toEqual([]);
  });

  it("a catch-all last takes the rest; without one the rest is left off, counted", () => {
    const a = ticket({ state: "todo" });
    const b = ticket({ state: "doing" });
    const c = ticket({ state: "review" });
    const withRest = place(tree([list("Todo", state("todo")), list("Other", [[]])]), [a, b, c]);
    expect(ids(withRest, "Other")).toEqual([b.id, c.id]);
    expect(withRest.leftOff.count).toBe(0);
    const without = place(tree([list("Todo", state("todo"))]), [a, b, c]);
    expect(without.leftOff).toEqual({ count: 2, ids: [b.id, c.id] });
  });

  it("a catch-all in front starves what follows", () => {
    const l = place(tree([list("All", [[]]), list("Todo", state("todo"))]), [ticket()]);
    expect(l.notes).toEqual(["Todo gets no ticket: All takes them first."]);
  });

  it("a list with no rules takes none, and says so", () => {
    const a = ticket();
    const l = place(tree([list("Nothing", []), list("All", [[]])]), [a]);
    expect(ids(l, "All")).toEqual([a.id]);
    expect(l.notes).toEqual(["Nothing has no rule, so it takes no ticket."]);
  });

  it("no containers leaves every ticket off", () => {
    const l = place(tree([]), [ticket(), ticket()]);
    expect(l.leftOff.count).toBe(2);
    expect(l.containers).toEqual([]);
  });

  it("orders a list by its own sort, else the board's, ties by key", () => {
    const a = ticket({ fields: { priority: "low" } });
    const b = ticket({ fields: { priority: "high" } });
    const c = ticket({ fields: { priority: "high" } });
    const doc = tree(
      [
        list("Board", state("todo")),
        list("Own", [[is("state", "doing")]], { sort: "key", desc: true }),
      ],
      { sort: [{ by: "field.priority", desc: false }] },
    );
    const d = ticket({ state: "doing" });
    const e = ticket({ state: "doing" });
    const l = place(doc, [a, b, c, d, e]);
    expect(ids(l, "Board")).toEqual([b.id, c.id, a.id]);
    expect(ids(l, "Own")).toEqual([e.id, d.id]);
  });

  it("hideEmpty removes empty containers, and a group with it when it holds nothing", () => {
    const a = ticket({ state: "todo" });
    const doc = tree([
      group("Full", [
        list("Todo", state("todo"), { hideEmpty: true }),
        list("Doing", state("doing")),
      ]),
      group("Empty", [list("Review", state("review"))], { hideEmpty: true }),
      group("Kept", [], {}),
    ]);
    expect(keys(place(doc, [a]))).toEqual(["Full", "Full/Todo", "Full/Doing", "Kept"]);
    expect(keys(place(doc, []))).toEqual(["Full", "Full/Doing", "Kept"]);
  });

  it("settings come through: label, tone, direction, wip, resolved cards, collapse", () => {
    const l = place(
      tree(
        [
          list("Todo", state("todo"), {
            tone: "info",
            direction: "row",
            wip: 3,
            cards: "board",
            collapse: "closed",
          }),
          list("Doing", state("doing"), { cards: "row", collapse: "done" }),
        ],
        { card: "row" },
      ),
      [],
    );
    expect(at(l, "Todo")).toMatchObject({
      label: "Todo",
      tone: "info",
      direction: "row",
      wip: 3,
      cards: "row",
      collapse: "closed",
      hideEmpty: false,
    });
    // done reads open on a list that doesn't split.
    expect(at(l, "Doing")).toMatchObject({ collapse: "open", cards: "row" });
  });

  it("an unnamed container's key is its index", () => {
    const l = place(tree([group("", [list("", state("todo")), list("", [[]])])]), [ticket()]);
    expect(keys(l)).toEqual(["#0", "#0/#0", "#0/#1"]);
  });
});

describe("splits", () => {
  it("one copy per state and one for the other states, hidden while empty", () => {
    const a = ticket({ state: "doing" });
    const gone = ticket({ state: "gone", stateKnown: false });
    const d = done();
    const l = place(tree([list("", [[]], { each: "state", collapse: "done" })]), [a, gone, d]);
    expect(keys(l)).toEqual(["#0=todo", "#0=doing", "#0=review", "#0=done", "#0="]);
    expect(ids(l, "#0=doing")).toEqual([a.id]);
    expect(ids(l, "#0=")).toEqual([gone.id]);
    expect(at(l, "#0=")).toMatchObject({ label: "Unknown", other: true, kind: "copy" });
    expect(at(l, "#0=done")).toMatchObject({ collapse: "closed", label: "Done" });
    expect(at(l, "#0=todo")).toMatchObject({ collapse: "open", label: "Todo", source: "#0" });
    expect(keys(place(tree([list("", [[]], { each: "state" })]), []))).toEqual([
      "#0=todo",
      "#0=doing",
      "#0=review",
      "#0=done",
    ]);
  });

  it("hideEmpty hides the copies with no ticket", () => {
    const l = place(tree([list("S", [[]], { each: "state", hideEmpty: true })]), [ticket()]);
    expect(keys(l)).toEqual(["S=todo"]);
  });

  it("collapse done reads open when the split isn't by state or category", () => {
    const l = place(tree([list("P", [[]], { each: "field.priority", collapse: "done" })]), []);
    expect(l.containers.map((c) => c.collapse)).toEqual(["open", "open", "open"]);
    const c = place(tree([list("C", [[]], { each: "category", collapse: "done" })]), []);
    expect(c.containers.map((x) => [x.label, x.collapse])).toEqual([
      ["Open", "open"],
      ["Done", "closed"],
    ]);
  });

  it("splits by a choice field, with a copy for the empty and removed values", () => {
    const hi = ticket({ fields: { priority: "high" } });
    const none = ticket();
    const old = ticket({ fields: { priority: "urgent" } });
    const l = place(tree([list("P", [[]], { each: "field.priority" })]), [hi, none, old]);
    expect(keys(l)).toEqual(["P=high", "P=medium", "P=low", "P="]);
    expect(at(l, "P=").label).toBe("No priority");
    expect(ids(l, "P=")).toEqual([none.id, old.id]);
  });

  it("splits by sessions", () => {
    const a = ticket({ sessions: "needsYou" });
    const b = ticket();
    const l = place(tree([list("S", [[]], { each: "sessions", hideEmpty: true })]), [a, b]);
    expect(keys(l)).toEqual(["S=needsYou", "S=none"]);
    expect(at(l, "S=needsYou").label).toBe("Needs you");
  });

  it("a split list takes only the tickets its own rule holds for", () => {
    const a = ticket({ state: "todo", fields: { priority: "high" } });
    const b = ticket({ state: "todo" });
    const l = place(
      tree([list("S", [[is("field.priority", "high")]], { each: "state", hideEmpty: true })]),
      [a, b],
    );
    expect(ids(l, "S=todo")).toEqual([a.id]);
    expect(l.leftOff.ids).toEqual([b.id]);
  });

  it("two sibling splits keep their copies' keys apart", () => {
    const l = place(
      tree([
        list("A", state("todo"), { each: "state" }),
        list("B", state("doing"), { each: "state" }),
      ]),
      [],
    );
    expect(keys(l).filter((k) => k.endsWith("=todo"))).toEqual(["A=todo", "B=todo"]);
  });

  it("two keys: a header group per first value holding a copy per second, keys =v=w", () => {
    const a = ticket({ state: "doing", fields: { priority: "high" } });
    const b = done({ fields: { priority: "high" } });
    const gone = ticket({ state: "gone", stateKnown: false, fields: { priority: "high" } });
    const noPriority = ticket({ state: "review" });
    const doc = tree(
      [
        list("", [[]], {
          each: "field.priority",
          then: "state",
          collapse: "done",
          tone: "info",
          hideEmpty: true,
        }),
      ],
      { direction: "column" },
    );
    const l = place(doc, [a, b, gone, noPriority]);
    expect(keys(l)).toEqual([
      "#0=high",
      "#0=high=todo",
      "#0=high=doing",
      "#0=high=review",
      "#0=high=done",
      "#0=high=",
      "#0=",
      "#0==todo",
      "#0==doing",
      "#0==review",
      "#0==done",
    ]);
    expect(at(l, "#0=high")).toMatchObject({
      kind: "splitGroup",
      label: "high",
      tone: "info",
      direction: "row",
      collapse: "open",
      count: 3,
      parent: null,
      depth: 0,
    });
    expect(at(l, "#0=high=done")).toMatchObject({
      kind: "copy",
      label: "Done",
      parent: "#0=high",
      depth: 1,
      collapse: "closed",
    });
    expect(ids(l, "#0=high=doing")).toEqual([a.id]);
    expect(ids(l, "#0=high=done")).toEqual([b.id]);
    // A state the project hasn't: the second level's other values.
    expect(ids(l, "#0=high=")).toEqual([gone.id]);
    expect(at(l, "#0=high=")).toMatchObject({ label: "Unknown", other: true });
    // No priority: the first level's other values, hidden while empty.
    expect(at(l, "#0=")).toMatchObject({ kind: "splitGroup", label: "No priority", other: true });
    expect(ids(l, "#0==review")).toEqual([noPriority.id]);
    expect(l.leftOff.count).toBe(0);
  });

  it("a split along a stacked board lays its header groups across, and the reverse", () => {
    const doc = (direction: "row" | "column") =>
      tree([list("L", [[]], { each: "field.priority", then: "state", hideEmpty: true })], {
        direction,
      });
    const t = [ticket({ fields: { priority: "low" } })];
    expect(at(place(doc("column"), t), "L=low").direction).toBe("row");
    expect(at(place(doc("row"), t), "L=low").direction).toBe("column");
  });

  it("a split by a gone subject doesn't split, with a note", () => {
    const a = ticket();
    const l = place(tree([list("L", [[]], { each: "field.sprint" })]), [a]);
    expect(keys(l)).toEqual(["L"]);
    expect(ids(l, "L")).toEqual([a.id]);
    expect(l.notes).toEqual(["L splits by field.sprint, which is gone, so it isn't split."]);
    const text = place(tree([list("L", [[]], { each: "field.owner" })]), []);
    expect(keys(text)).toEqual(["L"]);
    const then = place(tree([list("L", [[]], { each: "state", then: "field.sprint" })]), [a]);
    expect(keys(then)).toEqual(["L=todo", "L=doing", "L=review", "L=done"]);
    expect(then.notes).toEqual([
      "L then splits by field.sprint, which is gone, so it isn't split by it.",
    ]);
  });

  it("50 copies a split, the rest in the other values' copy", () => {
    const many: Structure = {
      states: structure.states,
      fields: [
        {
          name: "team",
          label: "Team",
          type: "choice",
          options: Array.from({ length: 60 }, (_, i) => `t${i}`).join(", "),
        },
      ],
    };
    const inFirst = ticket({ fields: { team: "t49" } });
    const beyond = ticket({ fields: { team: "t50" } });
    const l = place(tree([list("T", [[]], { each: "field.team" })]), [inFirst, beyond], many);
    const copies = keys(l);
    expect(copies).toHaveLength(MAX_COPIES + 1);
    expect(copies.at(-2)).toBe("T=t49");
    expect(ids(l, "T=t49")).toEqual([inFirst.id]);
    expect(ids(l, "T=")).toEqual([beyond.id]);
    expect(l.notes[0]).toContain("60 values");
  });

  describe("the draw cap", () => {
    const many: Structure = {
      states: structure.states,
      fields: [
        {
          name: "team",
          label: "Team",
          type: "choice",
          options: Array.from({ length: 60 }, (_, i) => `t${i}`).join(", "),
        },
      ],
    };
    // 50 header groups of 51 copies each: far over 400 together.
    const doc = tree([
      list("T", [[]], { each: "field.team", then: "field.team", hideEmpty: true }),
    ]);

    it("draws at most 400 containers, in order, and says how many it left out", () => {
      const a = ticket({ fields: { team: "t0" } });
      const l = place(doc, [a], many);
      expect(l.containers.length).toBeLessThanOrEqual(MAX_DRAWN);
      expect(
        l.notes.some((x) => /^Only the first 400 containers are drawn; \d+ aren't\.$/.test(x)),
      ).toBe(true);
      expect(ids(l, "T=t0=t0")).toEqual([a.id]);
    });

    it("a ticket whose copy isn't drawn is left off, so the board can list it", () => {
      const t = ticket({ fields: { team: "t49" } });
      const cut = place(doc, [t], many);
      expect(cut.leftOff).toEqual({ count: 1, ids: [t.id] });
      expect(Object.values(cut.lists).flat()).toEqual([]);
      expect(cut.notes.some((x) => x.includes(", and 1 ticket with them"))).toBe(true);
    });
  });
});

describe("keys, sorts and collapse details", () => {
  it("names and values with / = # can't collide with the key's own marks", () => {
    const l = place(
      tree([
        group("a/b", [list("c=d", [[]], { each: "state" }), list("#0", [[]])]),
        list("", [[]]),
      ]),
      [],
    );
    expect(keys(l)).toContain("a%2Fb/c%3Dd=todo");
    expect(keys(l)).toContain("a%2Fb/%230");
    expect(keys(l)).toContain("#1");
    expect(new Set(keys(l)).size).toBe(l.containers.length);
  });

  it("a list's own sort on a gone key falls back to the board's", () => {
    const a = ticket({ fields: { priority: "low" } });
    const b = ticket({ fields: { priority: "high" } });
    const l = place(
      tree([list("L", [[]], { sort: "field.gone", desc: true })], {
        sort: [{ by: "field.priority", desc: false }],
      }),
      [a, b],
    );
    expect(ids(l, "L")).toEqual([b.id, a.id]);
  });

  it("with collapse done, the headers of a two-key split close for a done first key too", () => {
    const l = place(
      tree([list("L", [[]], { each: "state", then: "field.priority", collapse: "done" })]),
      [],
    );
    expect(at(l, "L=done").collapse).toBe("closed");
    expect(at(l, "L=todo").collapse).toBe("open");
    expect(at(l, "L=done=high").collapse).toBe("open");
  });
});

describe("what a drop sets", () => {
  const drop = (when: Rule[], splits: Parameters<typeof dropOf>[1] = []) =>
    dropOf(when, splits, structure);

  it("exactly one state: a rule State is X", () => {
    expect(drop(state("doing"))).toEqual({ drop: "doing", refuse: null });
  });

  it("State is not leaves the others, and one left is one state", () => {
    const three = { ...structure, states: structure.states.slice(0, 2) };
    expect(dropOf([[not("state", "todo")]], [], three)).toEqual({ drop: "doing", refuse: null });
    expect(drop([[not("state", "todo")]]).drop).toBeNull();
  });

  it("two states refuse with the reason in words; or rules join", () => {
    const two = drop([[is("state", "todo")], [is("state", "doing")]]);
    expect(two.drop).toBeNull();
    expect(two.refuse).toMatch(/allows one state/);
    expect(drop([[is("state", "todo")], [is("state", "todo")]]).drop).toBe("todo");
  });

  it("a rule with no state allows all, so it refuses; every rule joins", () => {
    expect(drop([[]]).drop).toBeNull();
    expect(drop([[is("field.priority", "high")]]).drop).toBeNull();
    expect(drop([[is("state", "todo")], [is("field.priority", "high")]]).drop).toBeNull();
  });

  it("other conditions beside the one state don't block, sessions alongside included", () => {
    expect(drop([[is("state", "review"), is("sessions", "needsYou")]]).drop).toBe("review");
    expect(drop([[is("state", "review"), not("field.priority", "low")]]).drop).toBe("review");
  });

  it("two different is in one rule allow nothing", () => {
    const r = drop([[is("state", "todo"), is("state", "doing")]]);
    expect(r).toEqual({ drop: null, refuse: "No state fits its rule, so nothing drops here." });
  });

  it("no rules take nothing", () => {
    expect(drop([]).refuse).toMatch(/takes no tickets/);
  });

  it("a state removed since refuses, naming it", () => {
    expect(drop(state("removed"))).toEqual({
      drop: null,
      refuse: "Removed isn't one of the project's states, so nothing drops here.",
    });
    // Still one state in the structure beside a removed one.
    expect(drop([[is("state", "todo")], [is("state", "removed")]]).drop).toBe("todo");
  });

  it("a copy of a split by state meets the value", () => {
    expect(drop([[]], [{ subject: "state", value: "review" }])).toEqual({
      drop: "review",
      refuse: null,
    });
    expect(
      drop([[not("state", "review")]], [{ subject: "state", value: "review" }]).drop,
    ).toBeNull();
    expect(drop([[]], [{ subject: "state", value: null }]).refuse).toMatch(/Unknown takes no drop/);
    expect(drop(state("todo"), [{ subject: "field.priority", value: "high" }]).drop).toBe("todo");
  });

  it("a copy by category holds the category's states", () => {
    expect(drop([[]], [{ subject: "category", value: "done" }]).drop).toBe("done");
    expect(drop([[]], [{ subject: "category", value: "open" }]).drop).toBeNull();
    expect(drop([[]], [{ subject: "category", value: null }]).drop).toBeNull();
  });

  it("two keys: the state key sits at either level", () => {
    expect(
      drop(
        [[]],
        [
          { subject: "field.priority", value: "high" },
          { subject: "state", value: "doing" },
        ],
      ).drop,
    ).toBe("doing");
  });

  it("the layout carries it on lists and copies, and none on a group", () => {
    const l = place(
      tree([
        group("G", [list("Doing", state("doing")), list("All", [[]])]),
        list("S", [[]], { each: "state" }),
      ]),
      [],
    );
    expect(at(l, "G")).toMatchObject({ drop: null, refuse: null });
    expect(at(l, "G/Doing")).toMatchObject({ drop: "doing", refuse: null });
    expect(at(l, "G/All")).toMatchObject({
      drop: null,
      refuse: expect.stringMatching(/one state/),
    });
    expect(at(l, "S=review").drop).toBe("review");
  });
});

describe("identity (D13)", () => {
  const doc = tree([
    group("G", [list("Todo", state("todo")), list("Doing", state("doing"))]),
    list("Other", [[]]),
  ]);

  it("returns prev when nothing changed, a fresh layout of the same tickets included", () => {
    const tickets = [ticket(), ticket({ state: "doing" }), done()];
    const first = place(doc, tickets);
    expect(stableTree(first, place(doc, tickets))).toBe(first);
    expect(stableTree(undefined, first)).toBe(first);
  });

  it("keeps the arrays and containers that didn't change", () => {
    const a = ticket();
    const b = ticket({ state: "doing" });
    const first = place(doc, [a, b]);
    const c = ticket({ state: "doing" });
    const next = stableTree(first, place(doc, [a, b, c]));
    expect(next).not.toBe(first);
    expect(next.lists["G/Todo"]).toBe(first.lists["G/Todo"]);
    expect(next.lists["G/Doing"]).not.toBe(first.lists["G/Doing"]);
    expect(next.lists["G/Doing"]).toEqual([b.id, c.id]);
    const byKey = (l: TreeLayout, k: string): PlacedContainer => at(l, k);
    expect(byKey(next, "G/Todo")).toBe(byKey(first, "G/Todo"));
    expect(byKey(next, "G/Doing")).not.toBe(byKey(first, "G/Doing"));
    expect(byKey(next, "G")).not.toBe(byKey(first, "G"));
  });

  it("sees a changed document, a changed left-off and a changed note", () => {
    const a = ticket();
    const first = place(doc, [a]);
    const fewer = stableTree(
      first,
      place(tree([list("Todo", state("todo"))]), [a, ticket({ state: "doing" })]),
    );
    expect(fewer.leftOff.count).toBe(1);
    expect(fewer.containers).toHaveLength(1);
    const noted = stableTree(first, place(tree([list("Nothing", [])]), [a]));
    expect(noted.notes).toHaveLength(1);
  });
});

describe("a container's place in the document", () => {
  it("says the path of indexes of the node it comes from, the same for all its copies", () => {
    const l = (name: string): BoardList => ({
      ...(DEFAULT_BOARD_TREE.containers[0] as BoardList),
      name,
    });
    const nodes: BoardNode[] = [
      l("A"),
      {
        name: "",
        direction: "row",
        tone: "",
        hideEmpty: false,
        collapse: "never",
        children: [l("B/C"), { ...l(""), each: "state" }],
      },
    ];
    const placed = placeTree({
      doc: { ...DEFAULT_BOARD_TREE, containers: nodes },
      structure,
      tickets: [],
      facts: () => ({}),
    });
    const at = (source: string) => [
      ...new Set(placed.containers.filter((c) => c.source === source).map((c) => c.at.join("."))),
    ];
    expect(at("A")).toEqual(["0"]);
    expect(at("#1")).toEqual(["1"]);
    expect(at("#1/B%2FC")).toEqual(["1.0"]);
    // The copies of a split list share its path.
    expect(at("#1/#1")).toEqual(["1.1"]);
    expect(placed.containers.filter((c) => c.source === "#1/#1").length).toBeGreaterThan(1);
  });
});

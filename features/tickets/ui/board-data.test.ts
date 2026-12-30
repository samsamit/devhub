// @vitest-environment happy-dom
import { describe, expect, it } from "vite-plus/test";
import type { BoardTreeDoc } from "../board-tree.ts";
import { DEFAULT_BOARD_TREE } from "../board-tree.ts";
import { countShown, kidsOf, readsSessions, setOpen, shownAt } from "./board-data.ts";
import { placeTree } from "./board-tree-layout.ts";
import { structureFrom } from "../structure.ts";
import { sidebarFacts } from "./views.ts";
import type { Ticket } from "../contract.ts";

const structure = structureFrom({
  states: [
    { name: "todo", category: "open" },
    { name: "done", category: "done" },
  ],
  fields: [],
});

const list = (name: string, when: unknown[], extra: object = {}) => ({
  name,
  direction: "column" as const,
  tone: "" as const,
  hideEmpty: false,
  collapse: "open" as const,
  when,
  each: "",
  then: "",
  sort: "inherit",
  desc: false,
  wip: 0,
  cards: "board" as const,
  ...extra,
});
const group = (name: string, children: unknown[]) => ({
  name,
  direction: "row" as const,
  tone: "" as const,
  hideEmpty: false,
  collapse: "open" as const,
  children,
});
const tree = (containers: unknown[], extra: object = {}) =>
  ({ ...DEFAULT_BOARD_TREE, containers, ...extra }) as BoardTreeDoc;

const ticket = (id: string, state: string): Ticket =>
  ({
    id,
    projectId: "p1",
    number: 1,
    key: id,
    title: id,
    state,
    category: "open",
    stateKnown: true,
    createdAt: "",
    updatedAt: "",
    sessionIds: [],
    roomIds: [],
    commentCount: 0,
    source: null,
    fields: {},
  }) as Ticket;

describe("readsSessions", () => {
  it("reads sessions in a rule, a split, a sort of a list or the board, nested in a group", () => {
    expect(readsSessions(DEFAULT_BOARD_TREE)).toBe(false);
    const rule = [[{ on: "sessions", not: "none" }]];
    expect(readsSessions(tree([group("g", [list("a", rule)])]))).toBe(true);
    expect(readsSessions(tree([list("a", [[]], { each: "sessions" })]))).toBe(true);
    expect(readsSessions(tree([list("a", [[]], { each: "state", then: "sessions" })]))).toBe(true);
    expect(readsSessions(tree([list("a", [[]], { sort: "unread" })]))).toBe(true);
    expect(
      readsSessions(tree([list("a", [[]])], { sort: [{ by: "sessions", desc: false }] })),
    ).toBe(true);
    expect(readsSessions(tree([group("g", [list("a", [[{ on: "state", is: "todo" }]])])]))).toBe(
      false,
    );
  });
});

describe("kidsOf", () => {
  it("groups by parent and keeps an unchanged list's array", () => {
    const doc = tree([group("g", [list("a", [[{ on: "state", is: "todo" }]]), list("b", [[]])])]);
    const l1 = placeTree({
      doc,
      structure,
      tickets: [ticket("t", "todo")],
      facts: (t) => sidebarFacts(t, structure, undefined),
    });
    const k1 = kidsOf(l1.containers);
    expect(k1.get(null)!.map((c) => c.key)).toEqual(["g"]);
    expect(k1.get("g")!.map((c) => c.key)).toEqual(["g/a", "g/b"]);
    const k2 = kidsOf([...l1.containers], k1);
    expect(k2.get("g")).toBe(k1.get("g"));
    expect(k2.get(null)).toBe(k1.get(null));
    const k3 = kidsOf(l1.containers.slice(0, 2), k1);
    expect(k3.get("g")).not.toBe(k1.get("g"));
  });
});

describe("shownAt", () => {
  const doc = tree([
    group("Triage", [list("", [[{ on: "state", is: "todo" }]]), list("Rest", [[]])]),
  ]);
  const place = (...tickets: Ticket[]) =>
    placeTree({ doc, structure, tickets, facts: (t) => sidebarFacts(t, structure, undefined) });

  it("names the containers around the list, skipping unnamed ones", () => {
    const layout = place(ticket("a", "todo"), ticket("b", "done"));
    expect(shownAt(layout, "a")).toEqual({ key: "Triage/#0", under: "Triage" });
    expect(shownAt(layout, "b")).toEqual({ key: "Triage/Rest", under: "Triage / Rest" });
  });

  it("is false when no list holds the ticket", () => {
    expect(shownAt(place(), "zz")).toBe(false);
  });

  it("is null when nothing around it is named", () => {
    const bare = placeTree({
      doc: tree([list("", [[]])]),
      structure,
      tickets: [ticket("a", "todo")],
      facts: (t) => sidebarFacts(t, structure, undefined),
    });
    expect(shownAt(bare, "a")).toEqual({ key: "#0", under: null });
  });
});

describe("setOpen", () => {
  it("forgets the toggles of containers that no longer exist when it writes", () => {
    setOpen("pp", ["Old", "Gone"], false);
    expect(JSON.parse(localStorage.getItem("dev-hub.tickets.board.v2")!).pp).toEqual([
      "!Old",
      "!Gone",
    ]);
    setOpen("pp", ["A"], true, ["A", "Old"]);
    expect(JSON.parse(localStorage.getItem("dev-hub.tickets.board.v2")!).pp).toEqual(["!Old", "A"]);
  });
});

describe("countShown (T-109)", () => {
  it("counts a ticket its copies show in several lists once", () => {
    expect(countShown({ lists: { a: ["t1", "t2"], b: ["t1"], c: [] } })).toBe(2);
  });
});

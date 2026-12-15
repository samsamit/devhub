// Pure moves, limits and problem parsing of the tree editor.

import type { TreeKind } from "@dev-hub/core/client";
import { describe, expect, it } from "vite-plus/test";
import {
  cloneNode,
  countNodes,
  afterInsert,
  afterRemove,
  dropReason,
  isCatchAll,
  limitReason,
  movesOf,
  nodeAt,
  place,
  removeAt,
  renamed,
  replaceAt,
  treeProblem,
  type Node,
} from "./tree-edit.ts";

const kind: TreeKind = {
  kind: "tree",
  key: "name",
  noun: "container",
  unnamed: "No header",
  lastTakesRest: true,
  depth: 3,
  max: 6,
  fields: { name: { kind: "text" } },
  branch: {},
  leaf: { when: { kind: "rules" } },
  add: [],
};
const list = (name: string, when: unknown = [[{ on: "state", is: name }]]): Node => ({
  name,
  when,
});
const group = (name: string, children: Node[]): Node => ({ name, children });
const names = (nodes: Node[]): unknown[] =>
  nodes.map((n) => (n.children ? { [n.name as string]: names(n.children as Node[]) } : n.name));

describe("placing nodes", () => {
  const roots = [list("a"), list("b"), list("rest", [[]])];

  it("puts an added node before a last node that takes everything", () => {
    expect(isCatchAll(kind, roots[2]!)).toBe(true);
    const r = place(kind, roots, list("n"), { inside: [] }, { keepBeforeCatchAll: true });
    expect(names(r.roots)).toEqual(["a", "b", "n", "rest"]);
    expect(r.path).toEqual([2]);
    // After the catch-all itself is also before it.
    expect(
      names(place(kind, roots, list("n"), { after: [2] }, { keepBeforeCatchAll: true }).roots),
    ).toEqual(["a", "b", "n", "rest"]);
    // Elsewhere it goes where asked.
    expect(
      names(place(kind, roots, list("n"), { after: [0] }, { keepBeforeCatchAll: true }).roots),
    ).toEqual(["a", "n", "b", "rest"]);
  });

  it("moves a node past a last one that takes everything, as asked", () => {
    const down = place(kind, roots, roots[1]!, { after: [2] }, { from: [1] });
    expect(names(down.roots)).toEqual(["a", "rest", "b"]);
    expect(down.path).toEqual([2]);
    const drag = place(kind, roots, roots[0]!, { after: [2] }, { from: [0] });
    expect(names(drag.roots)).toEqual(["b", "rest", "a"]);
  });

  it("puts a node before another when asked", () => {
    const r = place(kind, roots, roots[1]!, { before: [0] }, { from: [1] });
    expect(names(r.roots)).toEqual(["b", "a", "rest"]);
    expect(r.path).toEqual([0]);
    expect(names(place(kind, roots, list("n"), { before: [2] }).roots)).toEqual([
      "a",
      "b",
      "n",
      "rest",
    ]);
  });

  it("knows a node that takes everything from one that doesn't", () => {
    expect(isCatchAll(kind, list("x"))).toBe(false);
    expect(isCatchAll(kind, list("x", []))).toBe(false);
    expect(isCatchAll(kind, list("x", [[], [{ on: "state", is: "a" }]]))).toBe(false);
    expect(isCatchAll(kind, list("x", [[{ on: "state", is: "a" }]]))).toBe(false);
    // A group has no rules field.
    expect(isCatchAll(kind, group("g", []))).toBe(false);
  });

  it("moves a node by identity, whatever the removal shifts", () => {
    const tree = [list("a"), group("g", [list("x")]), list("b")];
    const down = place(kind, tree, tree[0]!, { after: [1, 0] }, { from: [0] });
    expect(names(down.roots)).toEqual([{ g: ["x", "a"] }, "b"]);
    expect(down.path).toEqual([0, 1]);
    const out = place(
      kind,
      tree,
      (tree[1]!.children as Node[])[0]!,
      { after: [1] },
      { from: [1, 0] },
    );
    expect(names(out.roots)).toEqual(["a", { g: [] }, "x", "b"]);
  });

  it("leaves the original alone", () => {
    const tree = [list("a"), list("b")];
    const before = JSON.stringify(tree);
    place(kind, tree, tree[0]!, { after: [1] }, { from: [0] });
    removeAt(tree, [0]);
    replaceAt(tree, [0], list("z"));
    expect(JSON.stringify(tree)).toBe(before);
  });

  it("replaces a node deep in the tree", () => {
    const tree = [group("g", [list("x"), list("y")])];
    expect(names(replaceAt(tree, [0, 1], list("z")))).toEqual([{ g: ["x", "z"] }]);
    expect(nodeAt(tree, [0, 1])?.name).toBe("y");
  });

  it("names a copy so no sibling shares its name", () => {
    expect(renamed(kind, roots, list("a")).name).toBe("a 2");
    expect(renamed(kind, [list("a"), list("a 2")], list("a")).name).toBe("a 3");
    expect(renamed(kind, [list("a"), list("a 2")], list("a 2")).name).toBe("a 3");
    expect(renamed(kind, roots, list("")).name).toBe("");
    expect(cloneNode(roots[0]!)).not.toBe(roots[0]);
  });
});

describe("limits", () => {
  it("counts entries and levels", () => {
    const tree = [group("g", [group("h", [list("x")])]), list("y")];
    expect(countNodes(tree)).toBe(4);
    expect(limitReason(kind, tree, { inside: [0, 0, 0] }, list("n"))).toMatch(/at most 3 levels/i);
    expect(limitReason(kind, tree, { inside: [0] }, list("n"))).toBeNull();
    expect(
      limitReason(kind, tree, { inside: [] }, group("n", [list("a"), list("b"), list("c")])),
    ).toMatch(/at most 6 containers/i);
  });
});

describe("names that would clash", () => {
  it("refuses a move into a list that already holds the name", () => {
    const tree = [
      group("g", [list("a")]),
      list("a"),
      group("h", [group("g2", [list("z")]), list("a")]),
    ];
    const into = movesOf(kind, tree, [1]).into;
    expect(into.target).toBeNull();
    expect(into.reason).toBe("g already holds a");
    expect(movesOf(kind, tree, [0, 0]).out.reason).toBe("The top level already holds a");
    expect(dropReason(kind, tree, [1], { inside: [0] })).toBe("g already holds a");
    expect(dropReason(kind, tree, [2, 1], { after: [0, 0] })).toBe("g already holds a");
    expect(dropReason(kind, tree, [0, 0], { after: [2, 0] })).toBe("h already holds a");
    expect(dropReason(kind, tree, [2, 1], { inside: [2, 0] })).toBeNull();
    // Within its own list it is no clash.
    expect(dropReason(kind, tree, [1], { after: [2] })).toBeNull();
  });
});

describe("paths after a change", () => {
  it("shifts paths past an insert and drops those under a removal", () => {
    expect(afterInsert([2, 1], [1])).toEqual([3, 1]);
    expect(afterInsert([0, 1], [1])).toEqual([0, 1]);
    expect(afterInsert([1, 0], [1, 0])).toEqual([1, 1]);
    expect(afterRemove([2, 1], [1])).toEqual([1, 1]);
    expect(afterRemove([1, 1], [1])).toBeNull();
    expect(afterRemove([1], [1, 0])).toEqual([1]);
  });
});

describe("a line's moves", () => {
  const tree = [list("a"), group("g", [list("x")]), list("b")];

  it("says why a move can't be done", () => {
    const first = movesOf(kind, tree, [0]);
    expect(first.up.target).toBeNull();
    expect(first.up.reason).toMatch(/first/);
    expect(first.out.reason).toMatch(/not inside/);
    expect(first.into.reason).toBeTruthy();
    expect(movesOf(kind, tree, [2]).down.reason).toMatch(/last/);
  });

  it("names the group a node moves into and out of", () => {
    const b = movesOf(kind, tree, [2]);
    expect(b.into.label).toBe("Move into g");
    expect(b.into.target).toEqual({ inside: [1] });
    const x = movesOf(kind, tree, [1, 0]);
    expect(x.out.label).toBe("Move out of g");
    expect(x.out.target).toEqual({ after: [1] });
  });

  it("refuses to nest past the depth, and says so", () => {
    const deep = [group("g", [group("h", [list("x")])]), group("k", [])];
    const moves = movesOf(kind, deep, [1]);
    // k (one level) fits into g; g with h and x below it (three levels) does not fit into k.
    expect(moves.into.target).toEqual({ inside: [0] });
    const g = [group("k", []), group("g", [group("h", [list("x")])])];
    const into = movesOf(kind, g, [1]).into;
    expect(into.target).toBeNull();
    expect(into.reason).toMatch(/3 levels/);
  });

  it("refuses a drop into itself", () => {
    expect(dropReason(kind, tree, [1], { inside: [1] })).toMatch(/itself/);
    expect(dropReason(kind, tree, [1], { inside: [1, 0] })).toMatch(/itself/);
    expect(dropReason(kind, tree, [0], { inside: [2] })).toMatch(/holds no entries/);
    expect(dropReason(kind, tree, [0], { inside: [1] })).toBeNull();
  });
});

describe("a check message's problem", () => {
  it("reads the machine path and the words after it", () => {
    const p = treeProblem(
      'containers[1].children[0].when[0][2]: needs a value (in Containers › "Other" › 1st container (no name))',
      "containers",
    );
    expect(p).toMatchObject({
      path: [1, 0],
      key: "when",
      rule: 0,
      condition: 2,
      where: "1st container (no name) in Other",
      why: "needs a value",
    });
  });

  it("reads a top node and a node field", () => {
    const p = treeProblem(
      'containers[0].name: "name" "A" is used twice among its siblings (in Containers › "A")',
      "containers",
    );
    expect(p).toMatchObject({ path: [0], key: "name", where: "A" });
  });

  it("reads one about the whole field, and ignores another field's", () => {
    expect(treeProblem("containers: must be a list", "containers")).toMatchObject({
      path: null,
      why: "must be a list",
    });
    expect(treeProblem("other[0]: x", "containers")).toBeNull();
  });
});

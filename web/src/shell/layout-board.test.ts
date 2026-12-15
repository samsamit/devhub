// The layout board's moves (core's generic form, `conditions` fields): an
// entry moved within a field or to another, a part placed from Not shown or
// taken back there, and a rule read in words.

import { describe, expect, it } from "vite-plus/test";
import { dropSpot, moveEntry, placePart, ruleText, unplacedParts } from "./layout-board.ts";

const doc = {
  start: ["key"],
  end: [] as unknown[],
  below: ["state", { part: "sessions", when: [{ on: "state", is: "done" }] }],
  dense: false,
};
const fields = ["start", "end", "below"];

describe("moves", () => {
  it("reorders within a field: before the row it is dropped on", () => {
    expect(
      moveEntry(doc, { field: "below", index: 1 }, { field: "below", index: 0 }).below,
    ).toEqual([{ part: "sessions", when: [{ on: "state", is: "done" }] }, "state"]);
    // Down past the next row: dropped on the end of the list.
    expect(
      moveEntry(doc, { field: "below", index: 0 }, { field: "below", index: 2 }).below,
    ).toEqual([{ part: "sessions", when: [{ on: "state", is: "done" }] }, "state"]);
  });

  it("moves an entry to another field, keeping its rule and the rest of the document", () => {
    const next = moveEntry(doc, { field: "below", index: 1 }, { field: "end", index: 0 });
    expect(next).toEqual({
      ...doc,
      below: ["state"],
      end: [{ part: "sessions", when: [{ on: "state", is: "done" }] }],
    });
  });

  it("takes an entry out when it goes to Not shown (no field)", () => {
    expect(moveEntry(doc, { field: "start", index: 0 }, null).start).toEqual([]);
  });

  it("drops a row on a later row of its own list after it, and anywhere else before it", () => {
    const from = { field: "below", index: 0 };
    // Down onto the next row: it goes after it, so the two swap.
    const down = dropSpot(from, { field: "below", index: 1 });
    expect(moveEntry(doc, from, down).below).toEqual([doc.below[1], "state"]);
    // Up, onto another list, or a list's end: before the row (or at the end) as given.
    expect(dropSpot({ field: "below", index: 1 }, { field: "below", index: 0 })).toEqual({
      field: "below",
      index: 0,
    });
    expect(dropSpot(from, { field: "end", index: 0 })).toEqual({ field: "end", index: 0 });
    expect(dropSpot(from, null)).toBeNull();
    // A part from Not shown has no place of its own.
    expect(dropSpot(null, { field: "below", index: 1 })).toEqual({ field: "below", index: 1 });
  });

  it("places a part from Not shown at a spot", () => {
    expect(placePart(doc, "field.plan", { field: "start", index: 0 }).start).toEqual([
      "field.plan",
      "key",
    ]);
    expect(placePart(doc, "field.plan", { field: "end", index: 99 }).end).toEqual(["field.plan"]);
  });

  it("lists the offered parts no field names, in the offered order", () => {
    expect(
      unplacedParts(doc, fields, ["key", "field.plan", "state", "sessions", "field.x"]),
    ).toEqual(["field.plan", "field.x"]);
  });
});

describe("a rule in words", () => {
  const subjects = [
    { name: "state", type: "enum" as const, label: "State", values: ["todo", "done"] },
    { name: "field.plan", type: "link" as const },
    { name: "field.notes", type: "presence" as const },
  ];
  const labels = { "field.plan": "Plan" };

  it("reads Always without conditions", () => {
    expect(ruleText([], subjects, labels)).toBe("Always");
  });

  it("joins every condition with and, naming subjects by their labels", () => {
    expect(
      ruleText(
        [
          { on: "state", not: "done" },
          { on: "field.plan", empty: false },
          { on: "field.notes", empty: true },
        ],
        subjects,
        labels,
      ),
    ).toBe("Only when State is not done and Plan has a value and field.notes is empty");
  });
});

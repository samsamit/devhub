import type { Layout, LayoutItem } from "@dev-hub/core/client";
import { describe, expect, it } from "vite-plus/test";
import {
  addRow,
  dropSpot,
  fitsIn,
  moveItem,
  moveRow,
  newItem,
  normalised,
  removeRow,
  unplacedParts,
  withElement,
  withOption,
} from "./layout-moves.ts";

const title: LayoutItem = { part: "title", element: "text" };
const key: LayoutItem = { part: "key", element: "text", mono: true };
const state: LayoutItem = { part: "state", element: "chip", tone: "info" };
const rows = (): Layout => [
  { left: [key, title], center: [], right: [] },
  { left: [state], center: [], right: [], when: [{ on: "state", is: "todo" }] },
];

describe("the layout editor's moves", () => {
  it("moves an item to another slot or row, and within its slot past its neighbour", () => {
    expect(
      moveItem(
        rows(),
        { row: 1, slot: "left", index: 0 },
        { row: 0, slot: "right", index: 0 },
        "title",
      )[0]!.right,
    ).toEqual([state]);
    const within = moveItem(
      rows(),
      { row: 0, slot: "left", index: 0 },
      dropSpot({ row: 0, slot: "left", index: 0 }, { row: 0, slot: "left", index: 1 }),
      "title",
    );
    expect(within[0]!.left).toEqual([title, key]);
  });

  it("takes an item out, never the title", () => {
    expect(moveItem(rows(), { row: 0, slot: "left", index: 0 }, null, "title")[0]!.left).toEqual([
      title,
    ]);
    expect(moveItem(rows(), { row: 0, slot: "left", index: 1 }, null, "title")).toEqual(rows());
  });

  it("drops a row's when as the title moves into it", () => {
    const moved = moveItem(
      rows(),
      { row: 0, slot: "left", index: 1 },
      { row: 1, slot: "center", index: 0 },
      "title",
    );
    expect(moved[1]).toEqual({ left: [state], center: [title], right: [] });
  });

  it("adds, moves and removes rows, never the title's", () => {
    expect(addRow(rows())).toHaveLength(3);
    expect(moveRow(rows(), 1, -1)[0]!.left).toEqual([state]);
    expect(moveRow(rows(), 1, 1)).toEqual(rows());
    expect(removeRow(rows(), 0, "title")).toEqual(rows());
    expect(removeRow(rows(), 1, "title")).toHaveLength(1);
  });

  it("lets a slot take a second copy of a part only when both copies have a when", () => {
    const when = [{ on: "state", is: "todo" }];
    const layout: Layout = [{ left: [title, key], center: [], right: [{ ...state, when }] }];
    expect(fitsIn(layout, key, { row: 0, slot: "left", index: 0 })).toBe(false);
    expect(
      fitsIn(layout, key, { row: 0, slot: "left", index: 0 }, { row: 0, slot: "left", index: 1 }),
    ).toBe(true);
    expect(fitsIn(layout, key, { row: 0, slot: "right", index: 0 })).toBe(true);
    expect(fitsIn(layout, state, { row: 0, slot: "right", index: 0 })).toBe(false);
    expect(fitsIn(layout, { ...state, when }, { row: 0, slot: "right", index: 0 })).toBe(true);
  });

  it("draws an element its part no longer allows as the part's first, so a save fits", () => {
    const kind = { title: "title", elements: { link: ["link", "text"] as const } };
    const layout: Layout = [
      {
        left: [title, { part: "field.pr", element: "badge", style: "soft", weight: "medium" }],
        center: [],
        right: [],
      },
    ];
    expect(normalised(layout, kind, { "field.pr": "link" })[0]!.left[1]).toEqual({
      part: "field.pr",
      element: "link",
      weight: "medium",
    });
    const fine: Layout = [{ left: [title, key], center: [], right: [] }];
    expect(normalised(fine, kind, {})).toBe(fine);
  });

  it("lists the parts no row names", () => {
    expect(unplacedParts(rows(), ["title", "key", "state", "sessions", "field.pr"])).toEqual([
      "sessions",
      "field.pr",
    ]);
  });

  it("places a part in its first element, and changing element drops options it lacks", () => {
    const kind = {
      title: "title",
      elements: { sessions: ["icon", "dot"] as const, link: ["link", "badge"] as const },
    };
    expect(newItem("sessions", kind, undefined)).toEqual({ part: "sessions", element: "icon" });
    expect(newItem("field.pr", kind, { "field.pr": "link" })).toEqual({
      part: "field.pr",
      element: "link",
    });
    expect(newItem("key", kind, undefined)).toEqual({ part: "key", element: "text" });
    const rich: LayoutItem = { ...key, weight: "medium", tone: "info", priority: "low", when: [] };
    expect(withElement(rich, "dot", kind)).toEqual({
      part: "key",
      element: "dot",
      tone: "info",
      priority: "low",
      when: [],
    });
    expect(withOption(rich, "tone", undefined)).not.toHaveProperty("tone");
    expect(withOption(key, "size", "sm")).toEqual({ ...key, size: "sm" });
  });
});

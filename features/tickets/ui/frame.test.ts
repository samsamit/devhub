// Where a layout's shown rows go (T-19): the title's row sets the lead, main
// and trail (the end of the title's line, T-113); every other row sits in the main column.

import type { ShownItem, ShownRow } from "@dev-hub/core/client";
import { describe, expect, it } from "vite-plus/test";
import { beside, frameOf } from "./frame.ts";

const at = (part: string, key = part): ShownItem => ({ part, element: "text", key });
const row = (n: number, left: string[], center: string[] = [], right: string[] = []): ShownRow => ({
  row: n,
  left: left.map((p) => at(p)),
  center: center.map((p) => at(p)),
  right: right.map((p) => at(p)),
});
const parts = (items: ShownItem[]) => items.map((i) => i.part);

describe("frameOf", () => {
  it("takes the left items before the title as the lead and the right ones as the trail", () => {
    const f = frameOf([row(0, ["key", "title", "size"], ["state"], ["pr"]), row(1, ["sessions"])]);
    expect([parts(f.lead), parts(f.before), f.title?.part, parts(f.after), parts(f.trail)]).toEqual(
      [["key"], [], "title", ["size", "state"], ["pr"]],
    );
    expect(f.below.map((r) => r.row)).toEqual([1]);
    expect(parts(beside(f))).toEqual(["key", "size", "state", "pr"]);
  });

  it("puts rows before the title's above it, and a centered title between its slot's items", () => {
    const f = frameOf([row(0, ["state"]), row(1, ["key"], ["a", "title", "b"], ["pr"])]);
    expect(f.above.map((r) => r.row)).toEqual([0]);
    expect([parts(f.lead), parts(f.before), parts(f.after), parts(f.trail)]).toEqual([
      ["key"],
      ["a"],
      ["b"],
      ["pr"],
    ]);
  });

  it("takes the right items after a title on the right as the trail", () => {
    const f = frameOf([row(0, ["key"], ["state"], ["a", "title", "pr"])]);
    expect([parts(f.lead), parts(f.before), parts(f.after), parts(f.trail)]).toEqual([
      ["key"],
      ["state", "a"],
      [],
      ["pr"],
    ]);
  });

  it("leads with the title and puts every row under it when none holds it", () => {
    const f = frameOf([row(0, ["key"])]);
    expect(f.title).toBeNull();
    expect(f.below.map((r) => r.row)).toEqual([0]);
  });
});

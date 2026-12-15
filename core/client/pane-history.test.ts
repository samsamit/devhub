import { describe, expect, it } from "vite-plus/test";
import type { ViewRef } from "./feature-ui.ts";
import {
  HISTORY_LIMIT,
  backEntries,
  forwardEntries,
  historyOf,
  readHistories,
  record,
  replace,
  step,
  type PaneHistory,
} from "./pane-history.ts";

const v = (id: string): ViewRef => ({ kind: "session", params: { id } });
const ids = (h: PaneHistory) => h.entries.map((e) => e?.params.id ?? null);

describe("pane history", () => {
  it("pushes each new view and ignores the one it already shows", () => {
    let h = historyOf(v("a"));
    h = record(h, v("b"));
    expect(ids(h)).toEqual(["a", "b"]);
    expect(h.index).toBe(1);
    expect(record(h, v("b"))).toBe(h);
  });

  it("starts empty with no entries to go back to", () => {
    const h = historyOf(null);
    expect(backEntries(h)).toEqual([]);
    expect(ids(record(h, v("a")))).toEqual(["a"]);
  });

  it("drops the forward entries when a new view opens after going back", () => {
    let h = record(record(historyOf(v("a")), v("b")), v("c"));
    h = step(h, -1);
    expect(h.entries[h.index]).toEqual(v("b"));
    h = record(h, v("d"));
    expect(ids(h)).toEqual(["a", "b", "d"]);
  });

  it("keeps the history when the pane closes; back reopens what it showed", () => {
    let h = record(record(historyOf(v("a")), v("b")), null);
    expect(ids(h)).toEqual(["a", "b", null]);
    h = step(h, -1);
    expect(ids(h)).toEqual(["a", "b"]);
    expect(h.index).toBe(1);
  });

  it("replaces the closed state when a view opens there, so back skips it", () => {
    const h = record(record(record(historyOf(v("a")), v("b")), null), v("c"));
    expect(ids(h)).toEqual(["a", "b", "c"]);
  });

  it("replaces the current entry without pushing", () => {
    const h = replace(record(historyOf(v("a")), v("b")), v("c"));
    expect(ids(h)).toEqual(["a", "c"]);
  });

  it("a closed state replacing the current entry drops what was ahead", () => {
    const h = step(record(historyOf(v("a")), v("b")), -1);
    expect(ids(replace(h, null))).toEqual([null]);
  });

  it(`keeps the last ${HISTORY_LIMIT} entries`, () => {
    let h = historyOf(v("0"));
    for (let i = 1; i < 70; i++) h = record(h, v(String(i)));
    expect(h.entries).toHaveLength(HISTORY_LIMIT);
    expect(h.entries[0]).toEqual(v("20"));
    expect(h.index).toBe(HISTORY_LIMIT - 1);
  });

  it("steps within the ends only", () => {
    const h = record(historyOf(v("a")), v("b"));
    expect(step(h, 1)).toBe(h);
    expect(step(step(h, -1), -1).index).toBe(0);
    expect(step(h, -5).index).toBe(0);
  });

  it("lists back entries newest first and forward entries nearest first", () => {
    let h = historyOf(v("a"));
    for (const id of ["b", "c", "d"]) h = record(h, v(id));
    h = step(h, -2);
    expect(backEntries(h).map((e) => [e.index, e.view.params.id])).toEqual([[0, "a"]]);
    expect(forwardEntries(h).map((e) => [e.index, e.view.params.id])).toEqual([
      [2, "c"],
      [3, "d"],
    ]);
  });

  it("leaves out what the other pane shows and what it shows itself", () => {
    let h = historyOf(v("a"));
    for (const id of ["b", "c", "b", "d"]) h = record(h, v(id));
    h = step(h, -1);
    const seen = (other: ViewRef | null) => [
      backEntries(h, other).map((e) => e.index),
      forwardEntries(h, other).map((e) => e.index),
    ];
    expect(seen(null)).toEqual([[2, 1, 0], [4]]);
    // Past c, b is what it shows already.
    expect(seen(v("c"))).toEqual([[0], [4]]);
    expect(seen(v("d"))).toEqual([[2, 1, 0], []]);
  });

  it("reads saved histories, dropping invalid ones", () => {
    const h = record(historyOf(v("a")), v("b"));
    expect(readHistories({ center: h, right: "x" })).toEqual({ center: h, right: null });
    expect(readHistories(undefined)).toEqual({ center: null, right: null });
    expect(readHistories({ center: { entries: [], index: 3 } }).center).toBe(null);
  });
});

import { describe, expect, it, vi } from "vite-plus/test";
import type { ViewRef } from "./feature-ui.ts";
import {
  applyPanelLayout,
  close,
  createLayoutStore,
  defaultLayout,
  move,
  open,
  parseLayout,
  sameView,
  shownIn,
  type LayoutState,
} from "./layout.ts";

const a: ViewRef = { kind: "session", params: { id: "a" } };
const b: ViewRef = { kind: "session", params: { id: "b" } };
const withViews = (center: ViewRef | null, right: ViewRef | null): LayoutState => ({
  ...defaultLayout,
  views: { center, right },
});

describe("views", () => {
  it("opens in center by default target and replaces what the pane showed", () => {
    const s1 = open(defaultLayout, a, "center");
    expect(s1.views).toEqual({ center: a, right: null });
    expect(open(s1, b, "center").views).toEqual({ center: b, right: null });
  });

  it("returns the same state when the pane already shows that view", () => {
    const s = withViews(a, null);
    expect(open(s, { kind: "session", params: { id: "a" } }, "center")).toBe(s);
  });

  it("moves a view open in the other pane instead of showing it twice", () => {
    expect(open(withViews(a, b), b, "center").views).toEqual({ center: b, right: null });
  });

  it("moves to an empty pane, and swaps with an occupied one", () => {
    expect(move(withViews(a, null), "center", "right").views).toEqual({ center: null, right: a });
    expect(move(withViews(a, b), "right", "center").views).toEqual({ center: b, right: a });
  });

  it("ignores moving an empty pane or onto itself", () => {
    const s = withViews(null, b);
    expect(move(s, "center", "right")).toBe(s);
    expect(move(s, "right", "right")).toBe(s);
  });

  it("closes one pane", () => {
    expect(close(withViews(a, b), "right").views).toEqual({ center: a, right: null });
    const s = withViews(a, null);
    expect(close(s, "right")).toBe(s);
  });

  it("compares views by kind and params", () => {
    expect(sameView(a, { kind: "session", params: { id: "a" } })).toBe(true);
    expect(sameView(a, b)).toBe(false);
    expect(sameView(a, { kind: "session", params: { id: "a", x: "1" } })).toBe(false);
    expect(sameView(a, null)).toBe(false);
  });

  it("says which pane shows a view, for the sidebar's current entry", () => {
    const views = withViews(a, b).views;
    expect(shownIn(views, { kind: "session", params: { id: "a" } })).toBe("center");
    expect(shownIn(views, b)).toBe("right");
    expect(shownIn(views, { kind: "harness", params: {} })).toBeNull();
  });
});

describe("panel sizes", () => {
  it("keeps the left width while collapsed and ignores an empty right panel's 0", () => {
    const s1 = applyPanelLayout(defaultLayout, { left: 25, right: 0 });
    expect(s1.sizes).toEqual({ left: 25, right: 35, leftCollapsed: false });
    const s2 = applyPanelLayout(s1, { left: 0, right: 30 });
    expect(s2.sizes).toEqual({ left: 25, right: 30, leftCollapsed: true });
  });

  it("returns the same state when nothing changed", () => {
    expect(applyPanelLayout(defaultLayout, { left: 20, right: 35 })).toBe(defaultLayout);
  });
});

describe("parseLayout", () => {
  it("falls back to defaults for missing, corrupt or invalid parts", () => {
    expect(parseLayout(null)).toBe(defaultLayout);
    expect(parseLayout("{oops")).toBe(defaultLayout);
    const s = parseLayout(
      JSON.stringify({ views: { center: a, right: { kind: 1 } }, sizes: { left: 30, right: 400 } }),
    );
    expect(s.views).toEqual({ center: a, right: null });
    expect(s.sizes).toEqual({ left: 30, right: 35, leftCollapsed: false });
  });
});

describe("createLayoutStore", () => {
  it("saves each change, notifies, and loads it back", () => {
    const saved = new Map<string, string>();
    const storage = {
      getItem: (k: string) => saved.get(k) ?? null,
      setItem: (k: string, v: string) => void saved.set(k, v),
    };
    const store = createLayoutStore(storage);
    const listener = vi.fn();
    store.subscribe(listener);
    store.openView(a);
    store.openView(b, "right");
    store.moveView("right", "center");
    expect(listener).toHaveBeenCalledTimes(3);
    expect(createLayoutStore(storage).getState().views).toEqual({ center: b, right: a });
  });

  it("doesn't bring back a closed view on reload (e.g. one whose session is gone)", () => {
    const saved = new Map<string, string>();
    const storage = {
      getItem: (k: string) => saved.get(k) ?? null,
      setItem: (k: string, v: string) => void saved.set(k, v),
    };
    const gone = { kind: "session", params: { id: "deleted" } };
    const store = createLayoutStore(storage);
    store.openView(a);
    store.openView(gone, "right");
    expect(createLayoutStore(storage).getState().views.right).toEqual(gone);
    store.closeView("right");
    expect(createLayoutStore(storage).getState().views).toEqual({ center: a, right: null });
  });

  it("works when storage throws", () => {
    const storage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    const store = createLayoutStore(storage);
    expect(store.getState()).toBe(defaultLayout);
    store.openView(a);
    expect(store.getState().views.center).toBe(a);
  });

  it("opens the start view whenever the center is empty, a saved layout included", () => {
    const saved = new Map<string, string>();
    const storage = {
      getItem: (k: string) => saved.get(k) ?? null,
      setItem: (k: string, v: string) => void saved.set(k, v),
    };
    const fresh = createLayoutStore(storage);
    fresh.openStartView(a);
    expect(fresh.getState().views.center).toEqual(a);
    fresh.closeView("center");
    // A saved layout with an empty center gets the start view too.
    const again = createLayoutStore(storage);
    again.openStartView(a);
    expect(again.getState().views.center).toEqual(a);
    // A saved layout whose center shows a view keeps it.
    again.openView(b);
    const kept = createLayoutStore(storage);
    kept.openStartView(a);
    expect(kept.getState().views.center).toEqual(b);
  });

  it("leaves the default layout alone without a start view", () => {
    const store = createLayoutStore(null);
    store.openStartView(undefined);
    expect(store.getState()).toBe(defaultLayout);
  });
});

describe("pane history in the store (T-60)", () => {
  const c: ViewRef = { kind: "ticket", params: { id: "c" } };
  const fresh = () => createLayoutStore(null);

  it("records each pane's changes and steps back and forward in that pane alone", () => {
    const store = fresh();
    store.openView(a);
    store.openView(c, "right");
    store.openView(b);
    expect(store.getChange()).toBe("open");
    store.back("center");
    expect(store.getChange()).toBe("step");
    expect(store.getState().views).toEqual({ center: a, right: c });
    expect(store.getHistory("center").index).toBe(0);
    store.forward("center");
    expect(store.getState().views).toEqual({ center: b, right: c });
    // The right pane started empty: nothing before c to go back to.
    store.back("right");
    expect(store.getState().views).toEqual({ center: b, right: c });
  });

  it("jumps to an entry from the list", () => {
    const store = fresh();
    for (const v of [a, b, c]) store.openView(v);
    store.go("center", 0);
    expect(store.getState().views.center).toEqual(a);
    expect(store.getHistory("center").index).toBe(0);
  });

  it("keeps a closed pane's history: back reopens what it showed", () => {
    const store = fresh();
    store.openView(a, "right");
    store.closeView("right");
    store.back("right");
    expect(store.getState().views.right).toEqual(a);
  });

  it("records a move in both panes; back skips the view the other pane shows", () => {
    const store = fresh();
    store.openView(c);
    store.openView(a);
    store.openView(b, "right");
    store.moveView("right", "center");
    expect(store.getHistory("center").entries).toEqual([c, a, b]);
    expect(store.getHistory("right").entries).toEqual([b, a]);
    store.back("center");
    expect(store.getState().views).toEqual({ center: c, right: a });
    // Nothing else on the right: b was all it showed, and the center is free to show it again.
    store.forward("center");
    store.back("right");
    expect(store.getState().views).toEqual({ center: b, right: a });
  });

  it("steps past a view that moved over, and to it once the other pane has moved on", () => {
    const store = fresh();
    store.openView(a);
    store.openView(b);
    store.openView(b, "right");
    expect(store.getState().views).toEqual({ center: null, right: b });
    expect(store.getSteps("center").back.map((e) => e.view)).toEqual([a]);
    store.back("center");
    expect(store.getState().views).toEqual({ center: a, right: b });
    store.openView(c, "right");
    store.forward("center");
    expect(store.getState().views).toEqual({ center: b, right: c });
  });

  it("replaces for the start view and a replacing open", () => {
    const store = fresh();
    store.openStartView(a);
    expect(store.getChange()).toBe("replace");
    store.openView(b, "center", { replace: true });
    expect(store.getHistory("center").entries).toEqual([b]);
  });

  it("a view that hands over to another on mount (replace) doesn't trap back", () => {
    const store = fresh();
    const lead: ViewRef = { kind: "lead", params: {} };
    store.openView(a);
    store.openView(lead);
    store.openView(b, "center", { replace: true });
    expect(store.getHistory("center").entries).toEqual([a, b]);
    store.back("center");
    expect(store.getState().views.center).toEqual(a);
  });

  it("numbers each pane's arrivals and says how the view came", () => {
    const store = fresh();
    store.openView(a);
    const first = store.getArrival("center");
    expect(first.how).toBe("open");
    store.openView(b);
    store.back("center");
    expect(store.getArrival("center").how).toBe("step");
    expect(store.getArrival("center").seq).toBeGreaterThan(first.seq);
    expect(store.getArrival("right").seq).toBe(0);
  });

  it("goes back to a view when it is the entry before, else opens it", () => {
    const store = fresh();
    store.openView(a);
    store.openView(b);
    store.backTo(a, "center");
    expect(store.getHistory("center").entries).toEqual([a, b]);
    expect(store.getState().views.center).toEqual(a);
    store.backTo(c, "center");
    expect(store.getHistory("center").entries).toEqual([a, c]);
  });
});

import { describe, expect, it, vi } from "vite-plus/test";
import type { HubEvent } from "../events.ts";
import {
  createItemStore,
  emptyState,
  fromItems,
  observable,
  remove,
  upsert,
  type ItemState,
} from "./store.ts";

type Item = { id: string; title: string };
type DemoEvent =
  | { type: "demo.added"; item: Item }
  | { type: "demo.removed"; id: string }
  | { type: "other.thing" };

// The kind of apply a feature writes: pure, one case per event type.
function apply(state: ItemState<Item>, event: DemoEvent): ItemState<Item> {
  switch (event.type) {
    case "demo.added":
      return upsert(state, event.item.id, event.item);
    case "demo.removed":
      return remove(state, event.id);
    default:
      return state;
  }
}

const a = { id: "a", title: "A" };
const b = { id: "b", title: "B" };

describe("apply helpers", () => {
  it("adds new items at the end and keeps unchanged items' identity", () => {
    const s1 = apply(
      fromItems([a], (i) => i.id),
      { type: "demo.added", item: b },
    );
    expect(s1.ids).toEqual(["a", "b"]);
    expect(s1.items.get("a")).toBe(a);
  });

  it("replaces an item in place without touching the id list", () => {
    const s0 = fromItems([a, b], (i) => i.id);
    const a2 = { id: "a", title: "A2" };
    const s1 = apply(s0, { type: "demo.added", item: a2 });
    expect(s1.ids).toBe(s0.ids);
    expect(s1.items.get("a")).toBe(a2);
    expect(s1.items.get("b")).toBe(b);
  });

  it("removes an item, and returns the same state for an unknown id or event", () => {
    const s0 = fromItems([a, b], (i) => i.id);
    expect(apply(s0, { type: "demo.removed", id: "a" }).ids).toEqual(["b"]);
    expect(apply(s0, { type: "demo.removed", id: "zz" })).toBe(s0);
    expect(apply(s0, { type: "other.thing" })).toBe(s0);
  });
});

describe("createItemStore", () => {
  function setup() {
    let pending: (() => void) | undefined;
    const store = createItemStore<Item, DemoEvent>({
      apply,
      initial: fromItems([a, b], (i) => i.id),
      schedule: (flush) => (pending = flush),
    });
    return { store, frame: () => pending?.() };
  }

  it("applies queued events once per frame and wakes only the changed item", () => {
    const { store, frame } = setup();
    const onA = vi.fn();
    const onB = vi.fn();
    const onIds = vi.fn();
    store.subscribeItem("a", onA);
    store.subscribeItem("b", onB);
    store.subscribeIds(onIds);

    store.dispatch({ type: "demo.added", item: { id: "a", title: "A2" } });
    store.dispatch({ type: "demo.added", item: { id: "a", title: "A3" } });
    expect(store.getState().items.get("a")).toBe(a);

    frame();
    expect(store.getState().items.get("a")?.title).toBe("A3");
    expect(onA).toHaveBeenCalledTimes(1);
    expect(onB).not.toHaveBeenCalled();
    expect(onIds).not.toHaveBeenCalled();
  });

  it("wakes id-list subscribers when the list changes", () => {
    const { store, frame } = setup();
    const onIds = vi.fn();
    store.subscribeIds(onIds);
    store.dispatch({ type: "demo.removed", id: "b" });
    frame();
    expect(onIds).toHaveBeenCalledTimes(1);
    expect(store.getState().ids).toEqual(["a"]);
  });

  it("wakes whole-state subscribers once per frame with changes, and not without", () => {
    const { store, frame } = setup();
    const onAll = vi.fn();
    store.subscribe(onAll);
    store.dispatch({ type: "demo.added", item: { id: "a", title: "A2" } });
    store.dispatch({ type: "demo.added", item: { id: "c", title: "C" } });
    frame();
    expect(onAll).toHaveBeenCalledTimes(1);
    store.dispatch({ type: "other.thing" });
    frame();
    expect(onAll).toHaveBeenCalledTimes(1);
  });

  it("reset replaces the state and applies queued events on top", () => {
    const { store, frame } = setup();
    const onA = vi.fn();
    store.subscribeItem("a", onA);
    store.dispatch({ type: "demo.added", item: b });
    store.reset(emptyState);
    frame();
    expect(store.getState().ids).toEqual(["b"]);
    expect(onA).toHaveBeenCalledTimes(1);
  });

  it("an extra unsubscribe call leaves a later subscriber to the same id alone", () => {
    const { store, frame } = setup();
    const off = store.subscribeItem("a", () => {});
    off();
    const later = vi.fn();
    store.subscribeItem("a", later);
    off();
    store.dispatch({ type: "demo.added", item: { id: "a", title: "A2" } });
    frame();
    expect(later).toHaveBeenCalledTimes(1);
  });

  it("accepts the general event type from the socket", () => {
    const store = createItemStore<Item>({
      apply: (s, e: HubEvent) => (e.type === "demo.added" ? upsert(s, "x", e.item as Item) : s),
      schedule: () => {},
    });
    store.dispatch({ type: "demo.added", item: a });
    store.flush();
    expect(store.getState().ids).toEqual(["x"]);
  });
});

describe("observable", () => {
  it("wakes its listeners on a new value only, until they unsubscribe", () => {
    const value = observable(1);
    const listener = vi.fn();
    const off = value.subscribe(listener);
    value.set(1);
    value.set(2);
    expect([value.get(), listener.mock.calls.length]).toEqual([2, 1]);
    off();
    value.set(3);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

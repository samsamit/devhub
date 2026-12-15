import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  needsYouKind,
  needsYouNow,
  setNeedsYouKinds,
  subscribeNeedsYou,
  type NeedsYouEntry,
  type NeedsYouKind,
} from "./needs-you.ts";

/** A kind whose items the test sets, counting its listeners. */
function fakeKind(kind: string, items: NeedsYouEntry[] = []) {
  let current: readonly NeedsYouEntry[] = items;
  const listeners = new Set<() => void>();
  const k: NeedsYouKind & { set: (next: NeedsYouEntry[]) => void; listening: () => number } = {
    kind,
    read: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    Card: () => null,
    set: (next) => {
      current = next;
      for (const l of listeners) l();
    },
    listening: () => listeners.size,
  };
  return k;
}

afterEach(() => setNeedsYouKinds([]));

describe("Needs you's kinds from features", () => {
  it("merges every kind's items oldest first and keeps the array while none changed", () => {
    const rooms = fakeKind("room", [{ id: "r1", since: "2026-12-07T08:36:00Z" }]);
    const hiring = fakeKind("candidate", [
      { id: "c1", since: "2026-12-07T08:35:00Z" },
      { id: "c2", since: "2026-12-07T08:37:00Z" },
    ]);
    setNeedsYouKinds([rooms, hiring]);
    const first = needsYouNow();
    expect(first.map((i) => `${i.kind}:${i.id}`)).toEqual([
      "candidate:c1",
      "room:r1",
      "candidate:c2",
    ]);
    expect(needsYouNow()).toBe(first);
    rooms.set([]);
    expect(needsYouNow().map((i) => i.id)).toEqual(["c1", "c2"]);
  });

  it("follows a kind's items and a feature switched on or off, and lets go when unsubscribed", () => {
    const rooms = fakeKind("room");
    setNeedsYouKinds([rooms]);
    const listener = vi.fn();
    const off = subscribeNeedsYou(listener);
    expect(rooms.listening()).toBe(1);
    rooms.set([{ id: "r1", since: "t" }]);
    expect(listener).toHaveBeenCalledTimes(1);
    const hiring = fakeKind("candidate", [{ id: "c1", since: "s" }]);
    setNeedsYouKinds([rooms, hiring]);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(hiring.listening()).toBe(1);
    expect(needsYouNow().map((i) => i.id)).toEqual(["c1", "r1"]);
    setNeedsYouKinds([hiring]);
    expect(rooms.listening()).toBe(0);
    expect(needsYouKind("room")).toBeUndefined();
    off();
    expect(hiring.listening()).toBe(0);
  });

  it("takes the first feature's kind when two name the same", () => {
    const a = fakeKind("room", [{ id: "a", since: "1" }]);
    const b = fakeKind("room", [{ id: "b", since: "0" }]);
    setNeedsYouKinds([a, b]);
    expect(needsYouKind("room")).toBe(a);
    expect(needsYouNow().map((i) => i.id)).toEqual(["a"]);
  });
});

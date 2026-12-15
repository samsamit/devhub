// The order of cards in a list (T-51, T-56): the keys in turn, each up or
// down, empty values last, then the key.

import { describe, expect, it } from "vite-plus/test";
import type { Ticket } from "../contract.ts";
import type { SessionsValue } from "../customisations.ts";
import type { Structure } from "../structure.ts";
import { comparer } from "./board-sort.ts";
import { factsOf } from "./views.ts";

const structure: Structure = {
  states: [
    { name: "todo", category: "open" },
    { name: "review", category: "open" },
    { name: "done", category: "done" },
  ],
  fields: [
    { name: "priority", label: "Priority", type: "choice", options: "high, medium, low" },
    { name: "owner", label: "Owner", type: "text", options: "" },
  ],
};

type T = Ticket & { sessions: SessionsValue; unread: boolean };
let n = 0;
const ticket = (over: Partial<T> = {}): T => {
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
    createdAt: `2026-12-01T00:00:${String(n).padStart(2, "0")}Z`,
    updatedAt: `2026-12-01T00:00:${String(n).padStart(2, "0")}Z`,
    sessionIds: [],
    roomIds: [],
    fields: {},
    commentCount: 0,
    source: null,
    sessions: "none",
    unread: false,
    ...over,
  };
};
const order = (keys: { by: string; desc: boolean }[], tickets: T[]) =>
  tickets
    .toSorted(
      comparer(keys, structure, (t) =>
        factsOf(t, structure, (t as T).sessions, (t as T).unread ? "yes" : "no"),
      ),
    )
    .map((t) => t.id);

describe("comparer", () => {
  it("is by key without sort keys", () => {
    const [a, b, c] = [ticket(), ticket(), ticket()];
    expect(order([], [c, a, b])).toEqual([a.id, b.id, c.id]);
  });

  it("follows the keys in turn, each up or down; a choice by its options, empty last", () => {
    const a = ticket({ fields: { priority: "low" }, updatedAt: "2026-12-03T00:00:00Z" });
    const b = ticket({ fields: { priority: "high" }, updatedAt: "2026-12-01T00:00:00Z" });
    const c = ticket({ fields: { priority: "high" }, updatedAt: "2026-12-02T00:00:00Z" });
    const d = ticket();
    const keys = [
      { by: "field.priority", desc: false },
      { by: "activity", desc: true },
    ];
    expect(order(keys, [a, b, c, d])).toEqual([c.id, b.id, a.id, d.id]);
    expect(order([{ by: "field.priority", desc: true }], [a, b, c, d])).toEqual([
      a.id,
      b.id,
      c.id,
      d.id,
    ]);
  });

  it("sorts by state order, created, sessions, text, key and unread", () => {
    const a = ticket({ state: "review", sessions: "running", fields: { owner: "bo" } });
    const b = ticket({
      state: "todo",
      sessions: "needsYou",
      unread: true,
      fields: { owner: "al" },
    });
    expect(order([{ by: "state", desc: false }], [a, b])).toEqual([b.id, a.id]);
    expect(order([{ by: "created", desc: true }], [a, b])).toEqual([b.id, a.id]);
    expect(order([{ by: "sessions", desc: false }], [a, b])).toEqual([b.id, a.id]);
    expect(order([{ by: "field.owner", desc: false }], [a, b])).toEqual([b.id, a.id]);
    expect(order([{ by: "key", desc: true }], [a, b])).toEqual([b.id, a.id]);
    expect(order([{ by: "unread", desc: false }], [a, b])).toEqual([b.id, a.id]);
    expect(order([{ by: "unread", desc: true }], [a, b])).toEqual([a.id, b.id]);
  });

  it("skips a key naming a field that is gone", () => {
    const [a, b] = [ticket(), ticket()];
    expect(order([{ by: "field.nope", desc: true }], [b, a])).toEqual([a.id, b.id]);
  });
});

// @vitest-environment happy-dom
// The board's filters (T-109): what a project's tickets can be filtered on (its
// states, linked sessions and every field of its structure, provided ones too),
// how picks combine (any within a subject, all across them, and the words), and
// that they are kept per project in this browser.

import { beforeEach, describe, expect, it } from "vite-plus/test";
import type { Ticket } from "../contract.ts";
import type { Structure } from "../structure.ts";
import {
  NONE,
  SET,
  facetsOf,
  filtersOf,
  forgetFilters,
  isFiltering,
  keepOf,
  pruned,
  setFilters,
  textValues,
  type Filters,
} from "./filters.ts";
import { sidebarFacts } from "./views.ts";

const structure: Structure = {
  states: [
    { name: "todo", category: "open" },
    { name: "doing", category: "open" },
    { name: "done", category: "done" },
  ],
  fields: [
    { name: "description", label: "Description", type: "markdown", options: "" },
    { name: "priority", label: "Priority", type: "choice", options: "high, low" },
    { name: "labels", label: "Labels", type: "text", options: "" },
    { name: "plan", label: "Plan", type: "link", options: "" },
    { name: "notes", label: "Notes", type: "comments", options: "" },
    // A field pulls provides, as core adds it.
    {
      name: "pulls.state",
      label: "PR state",
      type: "choice",
      options: "open, merged",
      provider: "pulls",
    },
  ],
};

const ticket = (number: number, extra: Partial<Ticket> = {}): Ticket => ({
  id: `t${number}`,
  projectId: "p1",
  number,
  key: `ACME-${number}`,
  title: `Ticket ${number}`,
  state: "todo",
  category: "open",
  stateKnown: true,
  createdAt: "",
  updatedAt: "",
  sessionIds: [],
  roomIds: [],
  commentCount: 0,
  source: null,
  fields: {},
  ...extra,
});

const tickets = [
  ticket(1, { title: "Fix the login form", fields: { priority: "high", labels: "bug, ui" } }),
  ticket(2, { state: "doing", fields: { priority: "low", labels: "ui" }, sessionIds: ["s1"] }),
  ticket(3, { fields: { "pulls.state": "merged", plan: "https://acme.test/plan" } }),
  ticket(4, { state: "done", fields: { description: "the login page is slow" } }),
];

/** The numbers of the tickets `filters` keeps. */
function kept(filters: Filters): number[] {
  const keep = keepOf(filters, structure);
  if (!keep) return tickets.map((t) => t.number);
  return tickets.filter((t) => keep(t, sidebarFacts(t, structure, undefined))).map((t) => t.number);
}

const f = (picks: Filters["picks"], q = ""): Filters => ({ q, picks });

describe("facets", () => {
  it("offers state, sessions and every field but markdown and comments, provided ones too", () => {
    const facets = facetsOf(structure);
    expect(facets.map((x) => [x.on, x.label])).toEqual([
      ["state", "State"],
      ["sessions", "Sessions"],
      ["field.priority", "Priority"],
      ["field.labels", "Labels"],
      ["field.plan", "Plan"],
      ["field.pulls.state", "PR state"],
    ]);
    const priority = facets.find((x) => x.on === "field.priority")!;
    expect(priority.values.map((v) => v.value)).toEqual(["high", "low", NONE]);
    const plan = facets.find((x) => x.on === "field.plan")!;
    expect(plan.values.map((v) => v.value)).toEqual([SET, NONE]);
  });

  it("offers a text field's values as the tickets hold them, split on commas, most used first", () => {
    const labels = facetsOf(structure).find((x) => x.on === "field.labels")!;
    expect(textValues(labels, tickets).map((v) => v.value)).toEqual(["ui", "bug", SET, NONE]);
  });

  it("offers only set and none for a text field with too many values to list (a branch)", () => {
    const many = Array.from({ length: 60 }, (_, i) => ticket(i, { fields: { labels: `b${i}` } }));
    const labels = facetsOf(structure).find((x) => x.on === "field.labels")!;
    expect(textValues(labels, many).map((v) => v.value)).toEqual([SET, NONE]);
  });
});

describe("matching", () => {
  it("filters nothing without picks or words", () => {
    expect(isFiltering(f({}))).toBe(false);
    expect(keepOf(f({ state: [] }, "  "), structure)).toBeNull();
  });

  it("keeps any picked value within a subject and needs every subject", () => {
    expect(kept(f({ state: ["todo", "doing"] }))).toEqual([1, 2, 3]);
    expect(kept(f({ state: ["todo", "doing"], "field.priority": ["low"] }))).toEqual([2]);
  });

  it("reads none as empty and set as any value, on provided fields too", () => {
    expect(kept(f({ "field.priority": [NONE] }))).toEqual([3, 4]);
    expect(kept(f({ "field.plan": [SET] }))).toEqual([3]);
    expect(kept(f({ "field.pulls.state": ["merged"] }))).toEqual([3]);
  });

  it("matches one of a text field's comma-separated values", () => {
    expect(kept(f({ "field.labels": ["bug"] }))).toEqual([1]);
    expect(kept(f({ "field.labels": ["ui"] }))).toEqual([1, 2]);
  });

  it("filters on linked sessions", () => {
    expect(kept(f({ sessions: ["none"] }))).toEqual([1, 3, 4]);
    expect(kept(f({ sessions: ["idle"] }))).toEqual([2]);
  });

  it("finds every word, in any case, in the key, title or a field's value, not long text", () => {
    expect(kept(f({}, "LOGIN"))).toEqual([1]);
    expect(kept(f({}, "acme-2"))).toEqual([2]);
    expect(kept(f({}, "ui bug"))).toEqual([1]);
    expect(kept(f({}, "merged"))).toEqual([3]);
    expect(kept(f({ state: ["doing"] }, "login"))).toEqual([]);
  });

  it("ignores a pick whose subject or option is gone, so a stale filter hides nothing", () => {
    expect(keepOf(f({ "field.gone": ["x"], "field.priority": ["medium"] }), structure)).toBeNull();
    expect(kept(f({ "field.gone": ["x"], state: ["done"] }))).toEqual([4]);
  });
});

describe("keeping", () => {
  beforeEach(() => {
    localStorage.clear();
    forgetFilters();
  });

  it("keeps filters per project in this browser and forgets an emptied one", () => {
    setFilters("p1", f({ state: ["todo"] }, "login"));
    expect(filtersOf("p1")).toEqual(f({ state: ["todo"] }, "login"));
    expect(filtersOf("p2")).toEqual(f({}));
    expect(JSON.parse(localStorage.getItem("dev-hub.tickets.filters.v1")!)).toEqual({
      p1: f({ state: ["todo"] }, "login"),
    });
    setFilters("p1", f({ state: [] }));
    expect(JSON.parse(localStorage.getItem("dev-hub.tickets.filters.v1")!)).toEqual({});
  });

  it("reads kept filters back from storage, and takes another tab's projects in when writing", () => {
    const kept = { p1: f({ state: ["todo"] }, "login") };
    localStorage.setItem("dev-hub.tickets.filters.v1", JSON.stringify(kept));
    forgetFilters({ reread: true });
    expect(filtersOf("p1")).toEqual(kept.p1);
    // Another tab sets p2's after this one read storage; p1's change keeps it.
    const other = { ...kept, p2: f({}, "acme") };
    localStorage.setItem("dev-hub.tickets.filters.v1", JSON.stringify(other));
    setFilters("p1", f({}, "invoice"));
    expect(filtersOf("p2")).toEqual(f({}, "acme"));
  });

  it("forgets a gone pick at the next change", () => {
    expect(
      pruned(f({ "field.gone": ["x"], "field.priority": ["medium", "high"] }), structure),
    ).toEqual(f({ "field.priority": ["high"] }));
  });

  it("reads unreadable storage as no filters", () => {
    localStorage.setItem("dev-hub.tickets.filters.v1", "{nope");
    forgetFilters({ reread: true });
    expect(filtersOf("p1")).toEqual(f({}));
    localStorage.setItem("dev-hub.tickets.filters.v1", JSON.stringify({ p1: { q: 3, picks: [] } }));
    forgetFilters({ reread: true });
    expect(filtersOf("p1")).toEqual(f({}));
  });
});

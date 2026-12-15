// The engine's mapping below the verbs (connectors.md 6, ticket-integrations.md
// 3.3): state names, cutting, records into tickets under a document, and the
// catalogue read from samples. The verbs are tested end to end in
// app/connectors*.test.ts.

import { describe, expect, it } from "vite-plus/test";
import type { CatalogueEntry, SourceRecord } from "./kind.ts";
import {
  BASE_CATALOGUE,
  catalogueFromSamples,
  mapStates,
  markdown,
  MARKDOWN_MAX,
  readValue,
  resolve,
  slug,
  targetStateNames,
  toChange,
  toItem,
  Unwritable,
  type StructureInfo,
} from "./mapping.ts";

const record = (over: Partial<SourceRecord> = {}): SourceRecord => ({
  id: "1",
  version: "v1",
  key: "ENG-1",
  url: "https://linear.app/acme/issue/ENG-1",
  title: "Fix it",
  state: { name: "In Review", category: "open" },
  matches: true,
  data: {
    description: "Body",
    dueDate: "2026-12-24",
    "project.name": "Two\nlines " + "x".repeat(300),
    priorityLabel: null,
    tags: ["a", "b"],
    owner: { name: "Ann" },
  },
  ...over,
});
const catalogue: CatalogueEntry[] = [
  ...BASE_CATALOGUE,
  ...["description", "dueDate", "project.name", "priorityLabel", "tags", "owner.name"].map(
    (name): CatalogueEntry => ({
      name,
      label: name,
      type: name === "description" ? "markdown" : "text",
      words: [],
    }),
  ),
];

describe("states and text", () => {
  it("names a source state as a dev-hub state", () => {
    expect(slug("In Review")).toBe("in_review");
    expect(slug("  QA / Ready!! ")).toBe("qa_ready");
    expect(slug("1st pass")).toBe("s_1st_pass");
    expect(slug("✓")).toBe("state");
  });

  it("keeps the target's order and numbers clashing names", () => {
    const states = mapStates([
      { name: "In Review", category: "open" },
      { name: "In-Review", category: "open" },
      { name: "Done", category: "done", id: "d" },
    ]);
    expect(states.map((s) => [s.slug, s.id])).toEqual([
      ["in_review", null],
      ["in_review_2", null],
      ["done", "d"],
    ]);
  });

  it("cuts markdown past dev-hub's limit with a note naming the source, and keeps a short one", () => {
    expect(markdown("short", "Tasks")).toBe("short");
    expect(markdown("  \n", "Tasks")).toBeNull();
    const long = markdown("x".repeat(40_000), "Tasks")!;
    expect(JSON.stringify(long).length).toBeLessThanOrEqual(MARKDOWN_MAX);
    expect(long).toMatch(/the rest is in Tasks/);
  });

  it("reads flat names, one level of nesting, and lists joined", () => {
    expect(readValue(record(), "project.name")).toMatch(/^Two/);
    expect(readValue(record(), "owner.name")).toBe("Ann");
    expect(readValue(record(), "tags")).toBe("a, b");
    expect(readValue(record(), "missing.name")).toBeNull();
  });

  it("works a catalogue out of samples' data: leaves, one level deep, lists", () => {
    const names = catalogueFromSamples([record()]).map((e) => [e.name, e.type]);
    expect(names).toEqual([
      ["description", "text"],
      ["dueDate", "date"],
      ["project.name", "markdown"],
      ["priorityLabel", "text"],
      ["tags", "list"],
      ["owner.name", "text"],
    ]);
  });
});

describe("a record under a mapping (ticket-integrations.md 3.3)", () => {
  const structure: StructureInfo = {
    states: ["todo", "review"],
    fields: [
      { name: "description", label: "Description", type: "markdown", options: [] },
      { name: "due", label: "Due", type: "text", options: [] },
      { name: "area", label: "Area", type: "text", options: [] },
      { name: "prio", label: "Prio", type: "choice", options: ["P1"] },
      { name: "thread", label: "Thread", type: "comments", options: [] },
    ],
  };
  const doc = (links: object[], states: object[] = []) => ({
    links: [
      { field: "title", from: "title", direction: "read", default: "" },
      { field: "state", from: "state.name", direction: "read", default: "" },
      ...links,
    ],
    states,
    values: [],
  });
  const linkTo = (field: string, from: string, fallback = "") => ({
    field,
    from,
    direction: "read",
    default: fallback,
  });
  const item = (r: ReturnType<typeof resolve>, over: Partial<SourceRecord> = {}) =>
    toItem(record(over), "c:1", "in_review", r, "Linear", "ENG");

  it("writes dates as text, fits one line to 200 characters, and clears an empty value", () => {
    const r = resolve(
      doc([
        linkTo("field.due", "dueDate"),
        linkTo("field.area", "project.name"),
        linkTo("field.prio", "priorityLabel"),
      ]),
      structure,
      catalogue,
    );
    const { fields } = item(r);
    expect(fields.due).toBe("2026-12-24");
    expect(fields.area).toHaveLength(200);
    expect(fields.area).toMatch(/^Two lines x+…$/);
    expect(fields).toHaveProperty("prio", null);
  });

  it("puts the state map before the name rule, and the default in for an empty value", () => {
    const r = resolve(
      doc([linkTo("field.prio", "priorityLabel", "P1")], [{ from: "In Review", to: "review" }]),
      structure,
      catalogue,
    );
    expect(item(r)).toMatchObject({ state: "review", fields: { prio: "P1" } });
    expect(targetStateNames(r, mapStates([{ name: "In Review", category: "open" }]))).toEqual([
      "review",
    ]);
  });

  it("feeds nothing through a link to a field the project lacks, or from a name not in the catalogue", () => {
    const r = resolve(
      doc([
        linkTo("field.gone", "tags"),
        linkTo("field.thread", "tags"),
        linkTo("field.due", "nope"),
      ]),
      structure,
      catalogue,
    );
    expect(r.fields).toEqual([]);
  });

  it("keeps a title to one line, leaves out a URL that isn't http(s), and keys by prefix without one", () => {
    const r = resolve(null, null, catalogue);
    expect(
      item(r, { title: "Two\nlines", url: "javascript:alert(1)", key: undefined }),
    ).toMatchObject({
      key: "ENG-1",
      title: "Two lines",
      details: [],
    });
    expect(item(r, { url: "file:///x" })).not.toHaveProperty("url");
  });

  it("runs backwards: a state by the target's name, a choice through its value map, a cut description refused", () => {
    const r = resolve(
      { ...doc([linkTo("field.description", "description")]), values: [] },
      structure,
      catalogue,
    );
    const states = mapStates([{ name: "In Review", category: "open" }]);
    expect(toChange(r, states, { title: " New ", state: "in_review" }, "Linear")).toEqual({
      title: "New",
      state: "In Review",
    });
    expect(() => toChange(r, states, { state: "done" }, "Linear")).toThrow(Unwritable);
    expect(() =>
      toChange(
        r,
        states,
        { fields: { description: "x *(Cut here: the rest is in Linear.)*" } },
        "Linear",
      ),
    ).toThrow(/cut here/);
  });
});

import { describe, expect, it } from "vite-plus/test";
import type { Subject } from "./customisation.ts";
import { MAX_WHEN, checkConditions } from "./customisation.ts";
import { holds, passes, shownEntries, shownLayout, type FactValue, type Facts } from "./when.ts";

// The two lines a feature writes to build its facts.
const factsFrom = (subjects: Subject[], values: Record<string, FactValue>): Facts =>
  Object.fromEntries(subjects.map((s) => [s.name, { ...s, value: values[s.name] }]));

const subjects: Subject[] = [
  { name: "state", type: "enum", values: ["todo", "doing", "done"] },
  { name: "field.size", type: "choice", values: ["s", "m"] },
  { name: "field.owner", type: "text" },
  { name: "field.plan", type: "link" },
  { name: "field.notes", type: "presence" },
  { name: "field.thread", type: "presence" },
];

const facts: Facts = factsFrom(subjects, {
  state: "doing",
  "field.size": " m ",
  "field.owner": "Ann",
  "field.plan": "",
  "field.notes": "Some notes",
  "field.thread": 0,
});

describe("holds", () => {
  it("holds for no conditions, and only when every condition holds", () => {
    expect(holds(undefined, facts)).toBe(true);
    expect(holds([], facts)).toBe(true);
    expect(
      holds(
        [
          { on: "state", is: "doing" },
          { on: "field.owner", is: "Ann" },
        ],
        facts,
      ),
    ).toBe(true);
    expect(
      holds(
        [
          { on: "state", is: "doing" },
          { on: "field.owner", is: "Bo" },
        ],
        facts,
      ),
    ).toBe(false);
  });

  it("enum: is and not, never empty", () => {
    expect(holds([{ on: "state", is: "doing" }], facts)).toBe(true);
    expect(holds([{ on: "state", is: "todo" }], facts)).toBe(false);
    expect(holds([{ on: "state", not: "todo" }], facts)).toBe(true);
    expect(holds([{ on: "state", not: "doing" }], facts)).toBe(false);
    expect(holds([{ on: "state", empty: false }], facts)).toBe(false);
    expect(holds([{ on: "state", empty: true }], facts)).toBe(false);
  });

  it("choice: is, not and empty, matching after trimming both sides", () => {
    expect(holds([{ on: "field.size", is: "m" }], facts)).toBe(true);
    expect(holds([{ on: "field.size", is: " m" }], facts)).toBe(true);
    expect(holds([{ on: "field.size", not: "s" }], facts)).toBe(true);
    expect(holds([{ on: "field.size", empty: false }], facts)).toBe(true);
    expect(holds([{ on: "field.size", empty: true }], facts)).toBe(false);
  });

  it("text: exact and case-sensitive, never by part of a value", () => {
    expect(holds([{ on: "field.owner", is: "Ann" }], facts)).toBe(true);
    expect(holds([{ on: "field.owner", is: "ann" }], facts)).toBe(false);
    expect(holds([{ on: "field.owner", is: "An" }], facts)).toBe(false);
    expect(holds([{ on: "field.owner", not: "ann" }], facts)).toBe(true);
    expect(holds([{ on: "field.owner", empty: false }], facts)).toBe(true);
  });

  it("link: an empty string is empty, and is not any value", () => {
    expect(holds([{ on: "field.plan", empty: true }], facts)).toBe(true);
    expect(holds([{ on: "field.plan", is: "" }], facts)).toBe(false);
    expect(holds([{ on: "field.plan", not: "docs/plan.md" }], facts)).toBe(true);
    const blank = factsFrom(subjects, { "field.plan": "   " });
    expect(holds([{ on: "field.plan", empty: true }], blank)).toBe(true);
    const unset = factsFrom(subjects, {});
    expect(holds([{ on: "field.plan", empty: true }], unset)).toBe(true);
  });

  it("presence: empty only; a thread with no comments is empty", () => {
    expect(holds([{ on: "field.notes", empty: false }], facts)).toBe(true);
    expect(holds([{ on: "field.thread", empty: true }], facts)).toBe(true);
    expect(
      holds([{ on: "field.thread", empty: true }], factsFrom(subjects, { "field.thread": 2 })),
    ).toBe(false);
    expect(holds([{ on: "field.notes", is: "Some notes" }], facts)).toBe(false);
    expect(holds([{ on: "field.notes", not: "x" }], facts)).toBe(false);
  });

  it("a gone subject, or a value its subject no longer offers, never holds (stale names)", () => {
    expect(holds([{ on: "field.gone", empty: true }], facts)).toBe(false);
    expect(holds([{ on: "field.gone", not: "x" }], facts)).toBe(false);
    expect(holds([{ on: "state", not: "review" }], facts)).toBe(false);
    expect(holds([{ on: "field.size", not: "xl" }], facts)).toBe(false);
    expect(holds([{ on: "toString", empty: true }], facts)).toBe(false);
  });
});

describe("passes", () => {
  it("passes when any rule holds: an empty rule always, no rules never", () => {
    const todo = [{ on: "state", is: "todo" }];
    const ann = [
      { on: "state", is: "doing" },
      { on: "field.owner", is: "Ann" },
    ];
    expect(passes([], facts)).toBe(false);
    expect(passes([[]], facts)).toBe(true);
    expect(passes([todo], facts)).toBe(false);
    expect(passes([todo, ann], facts)).toBe(true);
    // A rule on a gone subject never holds; another rule still may.
    expect(passes([[{ on: "gone", is: "x" }]], facts)).toBe(false);
  });
});

describe("shownEntries", () => {
  const parts = ["key", "state", "field.size"];

  it("shows names and records in order, with their tones, and skips gone parts", () => {
    expect(
      shownEntries(["key", { part: "state", tone: "info" }, "field.gone"], facts, parts),
    ).toEqual([{ part: "key" }, { part: "state", tone: "info" }]);
  });

  it("drops an entry whose when doesn't hold", () => {
    expect(
      shownEntries([{ part: "state", when: [{ on: "state", is: "done" }] }, "key"], facts, parts),
    ).toEqual([{ part: "key" }]);
  });

  it("shows a repeated part once, as its first copy that holds (a tone per state)", () => {
    const entries = [
      { part: "state", when: [{ on: "state", is: "done" }], tone: "success" as const },
      { part: "state", when: [{ on: "state", not: "done" }], tone: "warning" as const },
      { part: "state", when: [{ on: "field.size", is: "m" }], tone: "danger" as const },
    ];
    expect(shownEntries(entries, facts, parts)).toEqual([{ part: "state", tone: "warning" }]);
    const done = factsFrom(subjects, { state: "done" });
    expect(shownEntries(entries, done, parts)).toEqual([{ part: "state", tone: "success" }]);
  });
});

describe("shownLayout", () => {
  const open = [{ on: "state", is: "doing" }];
  const closed = [{ on: "state", is: "done" }];
  const item = (part: string, when?: typeof open) => ({
    part,
    element: "text" as const,
    ...(when ? { when } : {}),
  });

  it("keeps the rows and items whose conditions hold, each keyed by where it sits", () => {
    const rows = [
      { left: [item("key"), item("title")], center: [], right: [item("field.size", closed)] },
      { left: [item("state")], center: [], right: [], when: closed },
      { left: [item("field.owner", open)], center: [item("gone")], right: [] },
    ];
    const shown = shownLayout(rows, facts, ["key", "title", "state", "field.size", "field.owner"]);
    expect(shown).toEqual([
      {
        row: 0,
        left: [
          { ...item("key"), key: "0.left.0" },
          { ...item("title"), key: "0.left.1" },
        ],
        center: [],
        right: [],
      },
      { row: 2, left: [{ ...item("field.owner", open), key: "2.left.0" }], center: [], right: [] },
    ]);
  });

  it("shows a part once in a slot, as its first copy that holds, and leaves out a row left empty", () => {
    const rows = [
      { left: [item("title"), item("state", closed)], center: [], right: [] },
      { left: [], center: [item("state", open), item("state", open)], right: [item("state")] },
      { left: [item("key", closed)], center: [], right: [] },
    ];
    const shown = shownLayout(rows, facts, ["title", "state", "key"]);
    expect(
      shown.map((r) => [r.row, r.left.length, r.center.map((i) => i.key), r.right.length]),
    ).toEqual([
      [0, 1, [], 0],
      [1, 0, ["1.center.0"], 1],
    ]);
  });
});

describe("checkConditions", () => {
  const offered: Subject[] = [
    { name: "state", type: "enum", values: ["todo", "done"] },
    { name: "title", type: "text" },
    { name: "notes", type: "presence" },
  ];

  it("accepts conditions on known subjects, operators and values; none is fine", () => {
    expect(checkConditions([], offered)).toEqual({ ok: true, when: [] });
    expect(
      checkConditions(
        [
          { on: "state", is: "done" },
          { on: "title", not: "x" },
          { on: "notes", empty: false },
        ],
        offered,
      ),
    ).toMatchObject({ ok: true });
  });

  it("refuses an unknown subject, a disallowed operator and an unknown value, with a reason", () => {
    const bad = (when: unknown) => checkConditions(when, offered);
    expect(bad([{ on: "nope", is: "x" }])).toMatchObject({
      ok: false,
      reason: expect.stringContaining('"nope" is no subject'),
    });
    expect(bad([{ on: "notes", is: "x" }])).toMatchObject({
      ok: false,
      reason: expect.stringContaining('"notes" allows'),
    });
    expect(bad([{ on: "state", is: "later" }])).toMatchObject({
      ok: false,
      reason: expect.stringContaining('value of "state"'),
    });
    expect(bad([{ on: "state", is: "todo", empty: true }])).toMatchObject({ ok: false });
    expect(bad("x")).toMatchObject({ ok: false });
  });

  it("refuses an unknown extra key, and text over the limits", () => {
    expect(checkConditions([{ on: "title", is: "a", extra: 1 }], offered)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("unknown key"),
    });
    expect(checkConditions([{ on: "title", is: "a\nb" }], offered)).toMatchObject({ ok: false });
    expect(checkConditions([{ on: "title", is: "a".repeat(201) }], offered)).toMatchObject({
      ok: false,
    });
  });

  it("trims a value before comparing it with the offered ones, and returns the list", () => {
    const when = [{ on: "state", is: " done " }];
    expect(checkConditions(when, offered)).toEqual({ ok: true, when });
  });

  it("allows at most MAX_WHEN conditions", () => {
    const one = { on: "title", is: "a" };
    expect(checkConditions(Array(MAX_WHEN).fill(one), offered)).toMatchObject({ ok: true });
    expect(checkConditions(Array(MAX_WHEN + 1).fill(one), offered)).toMatchObject({
      ok: false,
      reason: expect.stringContaining(`at most ${MAX_WHEN}`),
    });
  });
});
